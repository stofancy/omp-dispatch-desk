// 开销统计：主会话与一层子代理直接只读查 omp 的 stats.db，孙代理/帮手子目录（*/*.jsonl）按 mtime+size 轻量增量解析。
// 聚焦任务级、角色级（负责 agent / 帮手 / 审查者）与模型级的精确统计（token、429 次数、omp 折算美元、墙钟与模型生成耗时）。
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Ev, GENERAL, foldEvents, isDone } from "./table";

export interface TokenStats {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export interface CostBucket {
	calls: number;
	sideCalls: number;
	failed429: number;
	errors: number;
	tokens: TokenStats;
	usd: number;
	sideUsd: number;
	genSec: number;
	maxReqSec: number;
}

export interface ModelCost extends CostBucket {
	model: string;
	provider: string;
}

export interface TaskCost {
	task: string;
	title: string;
	agent: string;
	closed: boolean;
	wallSec: number;
	total: CostBucket;
	byRole: {
		owner: CostBucket;
		helpers: CostBucket;
		reviewers: CostBucket;
	};
	byModel: ModelCost[];
	helperFiles: number;
	reviewerFiles: number;
}

export interface CostOverview {
	available: boolean;
	generated: string;
	scanMs: number;
	unrecognized: number;
	sessions: number;
	total: CostBucket;
	main: CostBucket;
	unassigned: CostBucket;
	byModel: ModelCost[];
	tasks: TaskCost[];
}

export interface CostOptions {
	statsDb?: string;
	sessionsDir?: string;
	now?: number;
}

interface AggRow {
	sessionFile: string;
	model: string;
	provider: string;
	calls: number;
	sideCalls: number;
	failed429: number;
	errors: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	usd: number;
	sideUsd: number;
	genMs: number;
	maxReqMs: number;
}

interface HelperCacheEntry {
	mtimeMs: number;
	size: number;
	rows: AggRow[];
	unrecognized: number;
}

const helperCache = new Map<string, HelperCacheEntry>();

export function emptyBucket(): CostBucket {
	return { calls: 0, sideCalls: 0, failed429: 0, errors: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0, sideUsd: 0, genSec: 0, maxReqSec: 0 };
}

function addRow(b: CostBucket, r: AggRow): void {
	b.calls += r.calls;
	b.sideCalls += r.sideCalls;
	b.failed429 += r.failed429;
	b.errors += r.errors;
	b.tokens.input += r.input;
	b.tokens.output += r.output;
	b.tokens.cacheRead += r.cacheRead;
	b.tokens.cacheWrite += r.cacheWrite;
	b.usd += r.usd;
	b.sideUsd += r.sideUsd;
	b.genSec += r.genMs / 1000;
	const maxSec = r.maxReqMs / 1000;
	if (maxSec > b.maxReqSec) b.maxReqSec = maxSec;
}

function roundBucket(b: CostBucket): CostBucket {
	b.usd = Math.round(b.usd * 10000) / 10000;
	b.sideUsd = Math.round(b.sideUsd * 10000) / 10000;
	b.genSec = Math.round(b.genSec * 10) / 10;
	b.maxReqSec = Math.round(b.maxReqSec * 10) / 10;
	return b;
}

function addModel(map: Map<string, ModelCost>, r: AggRow): void {
	const key = `${r.provider}\0${r.model}`;
	let m = map.get(key);
	if (!m) map.set(key, (m = { ...emptyBucket(), model: r.model, provider: r.provider }));
	addRow(m, r);
}

const sortModels = (map: Map<string, ModelCost>): ModelCost[] =>
	[...map.values()].map(m => ({ ...roundBucket(m), model: m.model, provider: m.provider })).sort((a, b) => b.usd - a.usd || b.calls - a.calls);

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const is429 = (stopReason: unknown, errMsg: unknown): boolean =>
	stopReason === "error" && typeof errMsg === "string" && /\b429\b|rate_limit/i.test(errMsg);

function defaultStatsDb(): string {
	return process.env.OMP_STATS_DB ?? join(homedir(), ".omp", "stats.db");
}

function defaultSessionsDir(): string {
	return process.env.OMP_SESSIONS_DIR ?? join(homedir(), ".omp", "agent", "sessions");
}

// 从 stats.db 一次性聚合读取所有调度主会话及其一层子代理的开销
function queryStatsDb(dbPath: string, sids: string[]): AggRow[] {
	if (!sids.length || !existsSync(dbPath)) return [];
	let db: Database | undefined;
	try {
		db = new Database(dbPath, { readonly: true });
		const conds = sids.map(() => "session_file LIKE ?").join(" OR ");
		const params = sids.map(s => `%${s}%`);
		const sql = `
			SELECT
				session_file AS sessionFile,
				model,
				provider,
				COUNT(*) AS calls,
				SUM(CASE WHEN purpose IS NOT NULL THEN 1 ELSE 0 END) AS sideCalls,
				SUM(CASE WHEN stop_reason = 'error' AND (error_message LIKE '%429%' OR LOWER(COALESCE(error_message, '')) LIKE '%rate_limit%') THEN 1 ELSE 0 END) AS failed429,
				SUM(CASE WHEN stop_reason = 'error' THEN 1 ELSE 0 END) AS errors,
				SUM(COALESCE(input_tokens, 0)) AS input,
				SUM(COALESCE(output_tokens, 0)) AS output,
				SUM(COALESCE(cache_read_tokens, 0)) AS cacheRead,
				SUM(COALESCE(cache_write_tokens, 0)) AS cacheWrite,
				SUM(COALESCE(cost_total, 0)) AS usd,
				SUM(CASE WHEN purpose IS NOT NULL THEN COALESCE(cost_total, 0) ELSE 0 END) AS sideUsd,
				SUM(COALESCE(duration, 0)) AS genMs,
				MAX(COALESCE(duration, 0)) AS maxReqMs
			FROM messages
			WHERE ${conds}
			GROUP BY session_file, model, provider
		`;
		const rows = db.query(sql).all(...params) as Array<Record<string, unknown>>;
		return rows.map(r => ({
			sessionFile: String(r.sessionFile ?? ""),
			model: String(r.model ?? "unknown"),
			provider: String(r.provider ?? ""),
			calls: Number(r.calls ?? 0),
			sideCalls: Number(r.sideCalls ?? 0),
			failed429: Number(r.failed429 ?? 0),
			errors: Number(r.errors ?? 0),
			input: Number(r.input ?? 0),
			output: Number(r.output ?? 0),
			cacheRead: Number(r.cacheRead ?? 0),
			cacheWrite: Number(r.cacheWrite ?? 0),
			usd: Number(r.usd ?? 0),
			sideUsd: Number(r.sideUsd ?? 0),
			genMs: Number(r.genMs ?? 0),
			maxReqMs: Number(r.maxReqMs ?? 0),
		}));
	} catch {
		return [];
	} finally {
		db?.close();
	}
}

// 仅解析孙代理/帮手子目录（<sessionDir>/<parent>/*.jsonl），带 mtime+size 内存缓存
function parseHelperFile(filePath: string): { rows: AggRow[]; unrecognized: number } {
	const st = statSync(filePath, { throwIfNoEntry: false });
	if (!st || !st.isFile()) return { rows: [], unrecognized: 0 };
	const cached = helperCache.get(filePath);
	if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
		return { rows: cached.rows, unrecognized: cached.unrecognized };
	}
	const byKey = new Map<string, AggRow>();
	let unrecognized = 0;
	const raw = readFileSync(filePath, "utf8");
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let e: Record<string, unknown>;
		try {
			e = JSON.parse(line);
		} catch {
			continue;
		}
		const typ = e.type;
		let src: Record<string, unknown> | undefined;
		let isSide = false;
		if (typ === "message") {
			const msg = e.message as Record<string, unknown> | undefined;
			if (msg?.role === "assistant") src = msg;
		} else if (typ === "model_usage") {
			src = e;
			isSide = true;
		}
		if (!src) continue;
		const usage = src.usage as Record<string, unknown> | undefined;
		const stopReason = src.stopReason;
		if (!usage && stopReason !== "error") {
			unrecognized++;
			continue;
		}
		const model = String(src.model ?? "unknown");
		const provider = String(src.provider ?? "");
		const key = `${provider}\0${model}`;
		let r = byKey.get(key);
		if (!r) {
			r = { sessionFile: filePath, model, provider, calls: 0, sideCalls: 0, failed429: 0, errors: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, sideUsd: 0, genMs: 0, maxReqMs: 0 };
			byKey.set(key, r);
		}
		const costTotal = Number((usage?.cost as Record<string, unknown> | undefined)?.total ?? 0);
		const dur = Number(src.duration ?? 0);
		r.calls += 1;
		if (isSide) {
			r.sideCalls += 1;
			r.sideUsd += costTotal;
		}
		if (stopReason === "error") {
			r.errors += 1;
			if (is429(stopReason, src.errorMessage)) r.failed429 += 1;
		}
		r.input += Number(usage?.input ?? 0);
		r.output += Number(usage?.output ?? 0);
		r.cacheRead += Number(usage?.cacheRead ?? 0);
		r.cacheWrite += Number(usage?.cacheWrite ?? 0);
		r.usd += costTotal;
		r.genMs += dur;
		if (dur > r.maxReqMs) r.maxReqMs = dur;
	}
	const rows = [...byKey.values()];
	helperCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, rows, unrecognized });
	return { rows, unrecognized };
}

function scanHelperFiles(sessionsDir: string, sids: string[]): { rows: AggRow[]; unrecognized: number } {
	if (!sids.length || !existsSync(sessionsDir)) return { rows: [], unrecognized: 0 };
	const rows: AggRow[] = [];
	let unrecognized = 0;
	let projects: string[];
	try {
		projects = readdirSync(sessionsDir);
	} catch {
		return { rows, unrecognized };
	}
	for (const proj of projects) {
		const projDir = join(sessionsDir, proj);
		for (const sid of sids) {
			const sidDir = join(projDir, sid);
			if (!existsSync(sidDir)) continue;
			let entries: string[];
			try {
				entries = readdirSync(sidDir);
			} catch {
				continue;
			}
			for (const entry of entries) {
				if (entry.startsWith(".") || entry.endsWith(".jsonl") || entry.endsWith(".md") || entry === "blobs" || entry === "local" || entry === "url-search") continue;
				const subDir = join(sidDir, entry);
				let files: string[];
				try {
					files = readdirSync(subDir);
				} catch {
					continue;
				}
				for (const f of files) {
					if (!f.endsWith(".jsonl") || f.startsWith(".")) continue;
					const parsed = parseHelperFile(join(subDir, f));
					rows.push(...parsed.rows);
					unrecognized += parsed.unrecognized;
				}
			}
		}
	}
	return { rows, unrecognized };
}

type RoleMatch = { kind: "main" } | { kind: "task"; task: string; role: "owner" | "helper" | "reviewer" } | { kind: "unassigned" };

// 根据 session_file 相对调度主会话目录的层级与文件名归属到任务和角色
function classifyFile(filePath: string, sids: string[], agentToTask: Map<string, string>): RoleMatch {
	const norm = filePath.replace(/\\/g, "/");
	for (const sid of sids) {
		if (norm.endsWith(`/${sid}.jsonl`) || norm === `${sid}.jsonl`) return { kind: "main" };
		const marker = `/${sid}/`;
		const idx = norm.indexOf(marker);
		if (idx < 0) continue;
		const rel = norm.slice(idx + marker.length);
		const parts = rel.split("/");
		if (parts.length === 1 && parts[0].endsWith(".jsonl")) {
			const name = parts[0].slice(0, -6);
			const rev = /^(.+?)Review\d*$/i.exec(name);
			if (rev) {
				const task = agentToTask.get(squash(rev[1]));
				if (task) return { kind: "task", task, role: "reviewer" };
			}
			const task = agentToTask.get(squash(name));
			if (task) return { kind: "task", task, role: "owner" };
			return { kind: "unassigned" };
		}
		if (parts.length >= 2 && parts.at(-1)!.endsWith(".jsonl")) {
			const parent = parts[0];
			const rev = /^(.+?)Review\d*$/i.exec(parent);
			if (rev) {
				const task = agentToTask.get(squash(rev[1]));
				if (task) return { kind: "task", task, role: "reviewer" };
			}
			const task = agentToTask.get(squash(parent));
			if (task) return { kind: "task", task, role: "helper" };
			return { kind: "unassigned" };
		}
	}
	return { kind: "unassigned" };
}

export function clearHelperCache(): void {
	helperCache.clear();
}

export function buildCostOverview(events: Ev[], options: CostOptions = {}): CostOverview {
	const t0 = performance.now();
	const now = options.now ?? Date.now();
	const dbPath = options.statsDb ?? defaultStatsDb();
	const sessionsDir = options.sessionsDir ?? defaultSessionsDir();
	const hasSource = existsSync(dbPath) || existsSync(sessionsDir);

	const sids = [...new Set(events.map(e => String(e.sid ?? "").trim()).filter(Boolean))];
	const table = foldEvents(events.map(e => JSON.stringify(e)));

	// 收集每个任务的立项时间、关闭时间和历史上登记过的全部 agent 名
	const bornOf = new Map<string, string>();
	const agentToTask = new Map<string, string>();
	for (const ev of events) {
		const line = String(ev.line ?? "");
		if (!line || line === GENERAL) continue;
		if (ev.ts && !bornOf.has(line)) bornOf.set(line, ev.ts);
		if (ev.kind === "task" && typeof ev.agent === "string" && ev.agent.trim()) {
			agentToTask.set(squash(ev.agent.trim()), line);
		}
	}
	for (const t of table.tasks.values()) {
		if (t.name === GENERAL) continue;
		if (t.agent) agentToTask.set(squash(t.agent), t.name);
		if (!agentToTask.has(squash(t.name))) agentToTask.set(squash(t.name), t.name);
	}

	const dbRows = queryStatsDb(dbPath, sids);
	const helpers = scanHelperFiles(sessionsDir, sids);
	// 防止未来 omp stats.db 也索引孙代理目录导致重复计费：按 session_file 去重（stats.db 优先）
	const dbFiles = new Set(dbRows.map(r => r.sessionFile));
	const allRows = [...dbRows, ...helpers.rows.filter(r => !dbFiles.has(r.sessionFile))];

	const total = emptyBucket();
	const main = emptyBucket();
	const unassigned = emptyBucket();
	const globalModels = new Map<string, ModelCost>();

	const taskAcc = new Map<string, {
		total: CostBucket;
		owner: CostBucket;
		helpers: CostBucket;
		reviewers: CostBucket;
		models: Map<string, ModelCost>;
		helperFiles: Set<string>;
		reviewerFiles: Set<string>;
	}>();
	const accOf = (name: string) => {
		let a = taskAcc.get(name);
		if (!a) {
			a = { total: emptyBucket(), owner: emptyBucket(), helpers: emptyBucket(), reviewers: emptyBucket(), models: new Map(), helperFiles: new Set(), reviewerFiles: new Set() };
			taskAcc.set(name, a);
		}
		return a;
	};

	for (const r of allRows) {
		addRow(total, r);
		addModel(globalModels, r);
		const m = classifyFile(r.sessionFile, sids, agentToTask);
		if (m.kind === "main") {
			addRow(main, r);
		} else if (m.kind === "task") {
			const acc = accOf(m.task);
			addRow(acc.total, r);
			addModel(acc.models, r);
			if (m.role === "owner") addRow(acc.owner, r);
			else if (m.role === "helper") {
				addRow(acc.helpers, r);
				acc.helperFiles.add(basename(r.sessionFile));
			} else {
				addRow(acc.reviewers, r);
				acc.reviewerFiles.add(basename(r.sessionFile));
			}
		} else {
			addRow(unassigned, r);
		}
	}

	const tasks: TaskCost[] = [];
	for (const t of table.tasks.values()) {
		if (t.name === GENERAL) continue;
		const acc = taskAcc.get(t.name);
		const bornTs = Date.parse(bornOf.get(t.name) ?? "");
		const endTs = t.closedAt ? Date.parse(t.closedAt) : now;
		const wallSec = Number.isFinite(bornTs) ? Math.max(0, Math.round((endTs - bornTs) / 1000)) : 0;
		tasks.push({
			task: t.name,
			title: t.title || t.name,
			agent: t.agent || "",
			closed: isDone(t.status),
			wallSec,
			total: roundBucket(acc ? acc.total : emptyBucket()),
			byRole: {
				owner: roundBucket(acc ? acc.owner : emptyBucket()),
				helpers: roundBucket(acc ? acc.helpers : emptyBucket()),
				reviewers: roundBucket(acc ? acc.reviewers : emptyBucket()),
			},
			byModel: acc ? sortModels(acc.models) : [],
			helperFiles: acc ? acc.helperFiles.size : 0,
			reviewerFiles: acc ? acc.reviewerFiles.size : 0,
		});
	}
	tasks.sort((a, b) => b.total.usd - a.total.usd || b.total.calls - a.total.calls || a.task.localeCompare(b.task));

	return {
		available: hasSource && allRows.length > 0,
		generated: new Date(now).toISOString(),
		scanMs: Math.round((performance.now() - t0) * 10) / 10,
		unrecognized: helpers.unrecognized,
		sessions: sids.length,
		total: roundBucket(total),
		main: roundBucket(main),
		unassigned: roundBucket(unassigned),
		byModel: sortModels(globalModels),
		tasks,
	};
}
