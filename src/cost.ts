// 开销统计：按文件标识、修改时间和大小缓存各层会话 JSONL，从 stats.db 补充未扫描到的文件。
// 提供任务级、角色级（负责 agent / 帮手 / 审查者）、模型级精确统计，以及事项级开销（单事项与独立审查精确，多事项按时间段归属并标估）。
import { Database } from "bun:sqlite";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { TRIAGE_LOG } from "./paths";
import { type Ev, GENERAL, foldEvents, isDone, squash } from "./table";
import { clearSessionTimingCache, overlaps, readSessionTiming, recordedWaits, type SessionTiming, type Span, timestampMs, type Turn, unionMs } from "./cost-session";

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

export interface ItemCost {
	usd: number;
	calls: number;
	failed429: number;
	genSec: number;
	reviewUsd: number;
	estimated: boolean;
	topModel: string;
	tokens: TokenStats;
}

export interface TaskCost {
	task: string;
	title: string;
	agent: string;
	closed: boolean;
	wallSec: number;
	timing: { modelSec: number; toolSec: number; userSec: number; othersSec: number; helperSec: number; quotaSec: number; firstTokenSec: number };
	total: CostBucket;
	byRole: {
		owner: CostBucket;
		helpers: CostBucket;
		reviewers: CostBucket;
		mainShare: CostBucket;
	};
	byModel: ModelCost[];
	items: Record<string, ItemCost>;
	helperFiles: number;
	reviewerFiles: number;
}

export interface CostOverview {
	available: boolean;
	generated: string;
	scanMs: number;
	unrecognized: number;
	missingCostCalls: number;
	dedupedCalls: number;
	dedupedUsd: number;
	triageEvents: number; // 仅统计当前 state/triage.jsonl 中的消息结果行，不包含轮转归档
	triageCalls: number | undefined; // 当前日志完整覆盖时的模型批次启动数
	triageBatchAttempts?: number;
	triageBatchCoveredEvents?: number;
	triageBatchSince?: string;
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
	triageLog?: string;
	now?: number;
}

interface CallRow {
	sessionFile: string;
	entryId: string;
	ts: number; // ms
	model: string;
	provider: string;
	isSide: boolean;
	is429: boolean;
	isError: boolean;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	usd: number | undefined;
	costUnpriced?: boolean;
	durMs: number;
}

interface SessionCalls {
	rows: CallRow[];
	firstTs: number;
	startedAt?: number;
	parentSession?: string;
	unrecognized: number;
}

const sessionCache = new Map<string, SessionCalls & { ino: number; birthtimeMs: number; mtimeMs: number; size: number }>();

export function emptyBucket(): CostBucket {
	return { calls: 0, sideCalls: 0, failed429: 0, errors: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0, sideUsd: 0, genSec: 0, maxReqSec: 0 };
}

function addCall(b: CostBucket, r: CallRow, fraction = 1): void {
	const usd = (r.usd ?? 0) * fraction;
	b.calls += fraction;
	if (r.isSide) {
		b.sideCalls += fraction;
		b.sideUsd += usd;
	}
	if (r.is429) b.failed429 += fraction;
	if (r.isError) b.errors += fraction;
	b.tokens.input += r.input * fraction;
	b.tokens.output += r.output * fraction;
	b.tokens.cacheRead += r.cacheRead * fraction;
	b.tokens.cacheWrite += r.cacheWrite * fraction;
	b.usd += usd;
	const sec = r.durMs / 1000;
	b.genSec += sec * fraction;
	if (sec > b.maxReqSec) b.maxReqSec = sec;
}

function roundBucket(b: CostBucket): CostBucket {
	b.genSec = Math.round(b.genSec * 10) / 10;
	b.maxReqSec = Math.round(b.maxReqSec * 10) / 10;
	return b;
}

function addModel(map: Map<string, ModelCost>, r: CallRow, fraction = 1): void {
	const key = `${r.provider}\0${r.model}`;
	let m = map.get(key);
	if (!m) map.set(key, (m = { ...emptyBucket(), model: r.model, provider: r.provider }));
	addCall(m, r, fraction);
}

const sortModels = (map: Map<string, ModelCost>): ModelCost[] =>
	[...map.values()].map(m => ({ ...roundBucket(m), model: m.model, provider: m.provider })).sort((a, b) => b.usd - a.usd || b.calls - a.calls);

const is429Err = (stopReason: unknown, errMsg: unknown): boolean =>
	stopReason === "error" && typeof errMsg === "string" && /\b429\b|rate_limit/i.test(errMsg);
const finiteCost = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

function defaultStatsDb(): string {
	return process.env.OMP_STATS_DB ?? join(homedir(), ".omp", "stats.db");
}

function defaultSessionsDir(): string {
	return process.env.OMP_SESSIONS_DIR ?? join(homedir(), ".omp", "agent", "sessions");
}

function queryStatsDb(dbPath: string, sids: string[]): CallRow[] {
	if (!sids.length || !existsSync(dbPath)) return [];
	let db: Database | undefined;
	try {
		db = new Database(dbPath, { readonly: true });
		const columns = db.query("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
		const costUnpriced = columns.some(c => c.name === "cost_unpriced") ? "cost_unpriced" : "0";
		const conds = sids.map(() => "session_file LIKE ?").join(" OR ");
		const params = sids.map(s => `%${s}%`);
		const sql = `
			SELECT
				session_file AS sessionFile,
				entry_id AS entryId,
				timestamp AS ts,
				model,
				provider,
				purpose,
				stop_reason AS stopReason,
				error_message AS errorMessage,
				COALESCE(input_tokens, 0) AS input,
				COALESCE(output_tokens, 0) AS output,
				COALESCE(cache_read_tokens, 0) AS cacheRead,
				COALESCE(cache_write_tokens, 0) AS cacheWrite,
				cost_total AS usd,
				${costUnpriced} AS costUnpriced,
				COALESCE(duration, 0) AS durMs
			FROM messages
			WHERE ${conds}
		`;
		const rows = db.query(sql).all(...params) as Array<Record<string, unknown>>;
		return rows.map(r => {
			const tsRaw = Number(r.ts ?? 0);
			// stats.db timestamp 可能是秒或毫秒
			const ts = tsRaw > 0 && tsRaw < 1e12 ? tsRaw * 1000 : tsRaw;
			const stopReason = r.stopReason;
			return {
				sessionFile: String(r.sessionFile ?? ""),
				entryId: String(r.entryId ?? ""),
				ts,
				model: String(r.model ?? "unknown"),
				provider: String(r.provider ?? ""),
				isSide: r.purpose !== null && r.purpose !== undefined && String(r.purpose) !== "",
				is429: is429Err(stopReason, r.errorMessage),
				isError: stopReason === "error",
				input: Number(r.input ?? 0),
				output: Number(r.output ?? 0),
				cacheRead: Number(r.cacheRead ?? 0),
				cacheWrite: Number(r.cacheWrite ?? 0),
				usd: finiteCost(r.usd),
				costUnpriced: Boolean(r.costUnpriced),
				durMs: Number(r.durMs ?? 0),
			};
		});
	} catch {
		return [];
	} finally {
		db?.close();
	}
}

function parseSessionFile(filePath: string): SessionCalls | undefined {
	const cached = sessionCache.get(filePath);
	let fd: number | undefined;
	let st: Stats;
	let raw: string;
	try {
		fd = openSync(filePath, "r");
		st = fstatSync(fd);
		if (!st.isFile()) return;
		if (cached?.ino === st.ino && cached.birthtimeMs === st.birthtimeMs && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
		raw = readFileSync(fd, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
	const rows: CallRow[] = [];
	let firstTs = Infinity;
	let startedAt: number | undefined;
	let parentSession: string | undefined;
	let unrecognized = 0;
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let e: Record<string, unknown> | null;
		try {
			e = JSON.parse(line);
		} catch {
			continue;
		}
		if (!e) continue;
		const typ = e.type;
		const msg = typ === "message" ? e.message as Record<string, unknown> | undefined : undefined;
		const assistant = msg?.role === "assistant" ? msg : undefined;
		const ts = timestampMs(assistant?.timestamp) ?? timestampMs(e.timestamp);
		if (ts !== undefined) {
			firstTs = Math.min(firstTs, ts);
			if (typ === "session") startedAt ??= ts;
		}
		if (typ === "session" && typeof e.parentSession === "string") parentSession ??= e.parentSession;
		const isSide = typ === "model_usage";
		const src = isSide ? e : assistant;
		if (!src) continue;
		const usage = src.usage as Record<string, unknown> | undefined;
		const stopReason = src.stopReason;
		if (!usage && stopReason !== "error") unrecognized++;
		rows.push({
			sessionFile: filePath,
			entryId: String(e.id ?? ""),
			ts: ts ?? 0,
			model: String(src.model ?? "unknown"),
			provider: String(src.provider ?? ""),
			isSide,
			is429: is429Err(stopReason, src.errorMessage),
			isError: stopReason === "error",
			input: Number(usage?.input ?? 0),
			output: Number(usage?.output ?? 0),
			cacheRead: Number(usage?.cacheRead ?? 0),
			cacheWrite: Number(usage?.cacheWrite ?? 0),
			usd: finiteCost((usage?.cost as Record<string, unknown> | undefined)?.total),
			durMs: Number(src.duration ?? 0),
		});
	}
	const { ino, birthtimeMs, mtimeMs, size } = st;
	const parsed = { ino, birthtimeMs, mtimeMs, size, rows, firstTs, startedAt, parentSession, unrecognized };
	sessionCache.set(filePath, parsed);
	return parsed;
}

function directoryEntries(path: string) {
	try {
		return readdirSync(path);
	} catch {
		return [];
	}
}

function sessionStat(path: string) {
	try {
		return statSync(path, { throwIfNoEntry: false });
	} catch {
		return undefined;
	}
}

function normalizePath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function scanSessionFiles(sessionsDir: string, sids: string[]): Map<string, SessionCalls> {
	const files = new Map<string, SessionCalls>();
	if (!sids.length) return files;
	const add = (path: string) => {
		const parsed = parseSessionFile(path);
		if (parsed) files.set(path, parsed);
	};
	const visited = new Set([normalizePath(sessionsDir)]);
	const walk = (dir: string) => {
		const real = normalizePath(dir);
		if (visited.has(real)) return;
		visited.add(real);
		for (const name of directoryEntries(dir)) {
			if (name.startsWith(".")) continue;
			const path = join(dir, name);
			const st = sessionStat(path);
			if (st?.isDirectory() && !["blobs", "local", "url-search"].includes(name)) walk(path);
			else if (st?.isFile() && name.endsWith(".jsonl")) add(path);
		}
	};
	for (const proj of directoryEntries(sessionsDir)) {
		if (proj.startsWith(".")) continue;
		const projDir = join(sessionsDir, proj);
		if (!sessionStat(projDir)?.isDirectory()) continue;
		const real = normalizePath(projDir);
		if (visited.has(real)) continue;
		visited.add(real);
		for (const sid of sids) {
			const main = join(projDir, `${sid}.jsonl`);
			if (sessionStat(main)?.isFile()) add(main);
			const sidDir = join(projDir, sid);
			if (sessionStat(sidDir)?.isDirectory()) walk(sidDir);
		}
	}
	return files;
}

function mergeSessionCalls(files: Map<string, SessionCalls>, dbRows: CallRow[], sessionsDir: string) {
	const scannedFiles = new Set<string>();
	const ordered: [string, SessionCalls][] = [];
	for (const [path, file] of files) {
		const normFile = normalizePath(path);
		if (scannedFiles.has(normFile)) continue;
		scannedFiles.add(normFile);
		// 行内保留扫描路径，链接的文件名和目录仍可用于归属任务。
		ordered.push([normFile, file]);
	}
	const legacy = new Map<string, SessionCalls>();
	const dbPaths = new Map<string, string>();
	for (const row of dbRows) {
		let normDbFile = dbPaths.get(row.sessionFile);
		if (normDbFile === undefined) {
			const path = row.sessionFile.replace(/\\/g, "/");
			normDbFile = normalizePath(resolve(sessionsDir, path));
			if (!isAbsolute(path) && !scannedFiles.has(normDbFile)) {
				const fromCwd = normalizePath(path);
				if (scannedFiles.has(fromCwd)) normDbFile = fromCwd;
			}
			dbPaths.set(row.sessionFile, normDbFile);
		}
		if (scannedFiles.has(normDbFile)) continue;
		let file = legacy.get(normDbFile);
		if (!file) {
			file = { rows: [], firstTs: Infinity, unrecognized: 0 };
			legacy.set(normDbFile, file);
			ordered.push([normDbFile, file]);
		}
		file.rows.push(row);
		if (row.ts) file.firstTs = Math.min(file.firstTs, row.ts);
	}
	// Fork 可以保留原会话的最早记录。依次比较最早时间、创建时间、父会话标记和路径。
	ordered.sort(([a, x], [b, y]) => x.firstTs - y.firstTs
		|| (x.startedAt ?? x.firstTs) - (y.startedAt ?? y.firstTs)
		|| Number(x.parentSession !== undefined) - Number(y.parentSession !== undefined)
		|| (a < b ? -1 : a > b ? 1 : 0));
	const seen = new Map<string, { path: string; index: number }>();
	const rows: CallRow[] = [];
	let unrecognized = 0, dedupedCalls = 0, dedupedUsd = 0;
	for (const [path, file] of ordered) {
		unrecognized += file.unrecognized;
		for (const r of file.rows) {
			if (r.entryId) {
				const dedupKey = JSON.stringify([r.entryId, r.ts, r.model, r.provider, r.input, r.output, r.cacheRead, r.cacheWrite]);
				const original = seen.get(dedupKey);
				if (original && original.path !== path) {
					const kept = rows[original.index];
					const dupUsd = r.usd;
					if (dupUsd !== undefined && !r.costUnpriced) {
						if (dupUsd > 0 && (kept.usd === undefined || kept.costUnpriced || kept.usd === 0)) {
							// 只更新本次汇总的行，避免把补价写进会话解析缓存。
							rows[original.index] = { ...kept, usd: dupUsd, costUnpriced: false };
						} else if (kept.usd !== undefined && !kept.costUnpriced) {
							dedupedUsd += dupUsd;
						}
					}
					dedupedCalls++;
					continue;
				}
				if (!original) seen.set(dedupKey, { path, index: rows.length });
			}
			rows.push(r);
		}
	}
	const missingCostCalls = rows.filter(r => (r.usd === undefined || r.costUnpriced) && r.input + r.output + r.cacheRead + r.cacheWrite > 0).length;
	return { rows, unrecognized, missingCostCalls, dedupedCalls, dedupedUsd };
}

function countTriage(path: string): Pick<CostOverview, "triageEvents" | "triageCalls" | "triageBatchAttempts" | "triageBatchCoveredEvents" | "triageBatchSince"> {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return { triageEvents: 0, triageCalls: undefined };
	}
	let eventCount = 0, uncoveredEvents = 0, recordedBatches = 0;
	let sawMarker = false;
	let firstMarkerAt: string | undefined;
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		try {
			const r = JSON.parse(line);
			if (r?.kind === "triage_run" || r?.kind === "triage_batch") {
				if (!sawMarker) {
					sawMarker = true;
					firstMarkerAt = typeof r.at === "string" && r.at ? r.at : undefined;
				}
				if (r.kind === "triage_batch") recordedBatches++;
				else if (typeof r.batches === "number" && Number.isFinite(r.batches) && r.batches >= 0) recordedBatches += Math.floor(r.batches);
			} else {
				eventCount++;
				if (!sawMarker) uncoveredEvents++;
			}
		} catch {} // 并发追加时可能读到半行
	}
	if (!sawMarker) return { triageEvents: eventCount, triageCalls: undefined };
	return {
		triageEvents: eventCount,
		triageCalls: uncoveredEvents === 0 ? recordedBatches : undefined,
		triageBatchAttempts: recordedBatches,
		triageBatchCoveredEvents: eventCount - uncoveredEvents,
		...(firstMarkerAt ? { triageBatchSince: firstMarkerAt } : {}),
	};
}

type AgentSpan = { task: string; startTs: number; endTs?: number };
type AgentRole = { role: "owner" | "helper" | "reviewer"; fileBase: string };
type RoleMatch =
	| { kind: "main" }
	| ({ kind: "task"; task: string } & AgentRole)
	| ({ kind: "collided"; sid: string; agentName: string } & AgentRole)
	| { kind: "unassigned" };

function classifyFile(
	filePath: string,
	sids: string[],
	collidedAgents: ReadonlySet<string>,
	resolveSessionAgent: (sid: string, rawName: string, callTs?: number) => string | undefined,
	directSessionTask: Map<string, string> = new Map(),
): RoleMatch {
	const norm = filePath.replace(/\\/g, "/");
	const matchAgent = (sid: string, agentName: string, role: AgentRole["role"], fileBase: string): RoleMatch | undefined => {
		if (collidedAgents.has(`${sid}\0${squash(agentName)}`)) return { kind: "collided", sid, agentName, role, fileBase };
		const task = resolveSessionAgent(sid, agentName);
		if (task) return { kind: "task", task, role, fileBase };
	};
	for (const sid of sids) {
		if (norm.endsWith(`/${sid}.jsonl`) || norm === `${sid}.jsonl`) {
			const task = directSessionTask.get(sid); // 直连会话的顶层文件：算它那个任务负责人的花费
			return task ? { kind: "task", task, role: "owner", fileBase: sid } : { kind: "main" };
		}
		const marker = `/${sid}/`;
		const idx = norm.indexOf(marker);
		if (idx < 0) continue;
		const rel = norm.slice(idx + marker.length);
		const parts = rel.split("/");
		if (parts.at(-1)!.endsWith(".jsonl")) {
			const nested = parts.length > 1;
			const fileBase = nested ? parts[0] : parts[0].slice(0, -6);
			const rev = /^(.+?)Review\d*$/i.exec(fileBase);
			if (rev) {
				const match = matchAgent(sid, rev[1], "reviewer", fileBase);
				if (match) return match;
			}
			return matchAgent(sid, fileBase, nested ? "helper" : "owner", fileBase) ?? { kind: "unassigned" };
		}
	}
	return { kind: "unassigned" };
}

// 按时间戳将一次调用归属到某任务的对应事项：找到其后最近一次被更新的事项；无后续更新则归最后更新的事项
function assignItemByTime(ts: number, timeline: Array<{ ts: number; id: string }>): string | undefined {
	if (!timeline.length) return undefined;
	if (!ts) return timeline.at(-1)!.id;
	for (const pt of timeline) {
		if (pt.ts >= ts) return pt.id;
	}
	return timeline.at(-1)!.id;
}

export function clearHelperCache(): void {
	sessionCache.clear();
	clearSessionTimingCache();
}

export function buildCostOverview(events: Ev[], options: CostOptions = {}): CostOverview {
	const t0 = performance.now();
	const now = options.now ?? Date.now();
	const dbPath = options.statsDb ?? defaultStatsDb();
	const sessionsDir = resolve(options.sessionsDir ?? defaultSessionsDir());

	const sids = [...new Set(events.map(e => String(e.sid ?? "").trim()).filter(Boolean))];
	const table = foldEvents(events.map(e => JSON.stringify(e)));

	const bornOf = new Map<string, string>();
	const sessionAgentSpans = new Map<string, AgentSpan[]>();
	const activeSpansByTask = new Map<string, Array<{ sid: string; agentKey: string; span: AgentSpan }>>();
	const agentTaskSet = new Map<string, Set<string>>();
	const recordAgent = (k: string, taskName: string) => {
		if (!k) return;
		let set = agentTaskSet.get(k);
		if (!set) agentTaskSet.set(k, (set = new Set()));
		set.add(taskName);
	};
	const itemTimeline = new Map<string, Array<{ ts: number; id: string }>>();
	const reviewerToItem = new Map<string, string>(); // `${task}\0${squash(reviewer)}` -> itemId
	// 直连会话（/任务 绑定时记 direct_bind）：只绑过一个任务、又没当过调度主会话（没记过发话）的，整份会话文件归这个任务
	const directBinds = new Map<string, Set<string>>();
	const dispatchSids = new Set<string>();
	const taskEvents: Array<{ ev: Ev; sid: string; line: string; ts: number }> = [];
	for (const ev of events) {
		const line = String(ev.line ?? "");
		const sid = String(ev.sid ?? "").trim();
		if (ev.kind === "input") dispatchSids.add(sid);
		if (!line || line === GENERAL) continue;
		if (ev.kind === "direct_bind" && sid) directBinds.set(sid, (directBinds.get(sid) ?? new Set()).add(line));
		if (ev.ts && !bornOf.has(line)) bornOf.set(line, ev.ts);
		if (ev.kind === "task") taskEvents.push({ ev, sid, line, ts: Date.parse(ev.ts) || 0 });
		if (ev.kind === "item" && typeof ev.id === "string" && ev.id) {
			const ts = Date.parse(ev.ts) || 0;
			let tl = itemTimeline.get(line);
			if (!tl) itemTimeline.set(line, (tl = []));
			tl.push({ ts, id: ev.id });
		}
		if (ev.kind === "review" && typeof ev.by === "string" && ev.by && typeof ev.item === "string" && ev.item) {
			reviewerToItem.set(`${line}\0${squash(ev.by)}`, ev.item);
		}
	}
	for (const { ev, sid, line, ts } of taskEvents.sort((a, b) => a.ts - b.ts)) {
		const agentKey = typeof ev.agent === "string" ? squash(ev.agent.trim()) : "";
		recordAgent(agentKey, line);
		const list = activeSpansByTask.get(line) ?? [];
		if (agentKey) {
			const kept: typeof list = [];
			let hasCurrent = false;
			for (const item of list) {
				if (item.sid === sid && item.agentKey === agentKey) {
					hasCurrent = true;
					kept.push(item);
				} else {
					item.span.endTs ??= ts;
				}
			}
			if (sid && !hasCurrent) {
				const key = `${sid}\0${agentKey}`;
				const span: AgentSpan = { task: line, startTs: ts };
				let spans = sessionAgentSpans.get(key);
				if (!spans) sessionAgentSpans.set(key, spans = []);
				spans.push(span);
				kept.push({ sid, agentKey, span });
			}
			activeSpansByTask.set(line, kept);
		}
		if (typeof ev.status === "string" && isDone(ev.status)) {
			for (const item of activeSpansByTask.get(line) ?? []) item.span.endTs ??= ts;
			activeSpansByTask.delete(line);
		}
	}
	for (const tl of itemTimeline.values()) tl.sort((a, b) => a.ts - b.ts);
	for (const t of table.tasks.values()) {
		if (t.name === GENERAL) continue;
		if (t.agent) recordAgent(squash(t.agent), t.name);
		if (!agentTaskSet.has(squash(t.name))) recordAgent(squash(t.name), t.name);
	}
	const fallbackAgentToTask = new Map<string, string>();
	for (const [k, set] of agentTaskSet) {
		if (set.size === 1) fallbackAgentToTask.set(k, [...set][0]);
	}
	const collidedAgents = new Set<string>();
	for (const [key, spans] of sessionAgentSpans) {
		if (spans.some(span => span.task !== spans[0].task)) collidedAgents.add(key);
	}
	const resolveSessionAgent = (sid: string, rawName: string, callTs?: number): string | undefined => {
		const k = squash(rawName);
		if (!k) return;
		const key = `${sid}\0${k}`;
		const spans = sessionAgentSpans.get(key);
		if (!spans) return fallbackAgentToTask.get(k);
		if (!collidedAgents.has(key)) return spans[0].task;
		if (callTs === undefined || !Number.isFinite(callTs) || callTs <= 0) return;
		let matched: string | undefined;
		for (const { task, startTs, endTs } of spans) {
			if (startTs > callTs) break;
			if (endTs !== undefined && callTs > endTs) continue;
			if (matched !== undefined && matched !== task) return;
			matched = task;
		}
		return matched;
	};

	const directSessionTask = new Map([...directBinds].filter(([sid, tasks]) => tasks.size === 1 && !dispatchSids.has(sid)).map(([sid, tasks]) => [sid, [...tasks][0]]));

	const sessionFiles = scanSessionFiles(sessionsDir, sids);
	const { rows: allRows, ...metadataCounts } = mergeSessionCalls(sessionFiles, queryStatsDb(dbPath, sids), sessionsDir);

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
		items: Map<string, ItemCost & { modelUsd: Map<string, number> }>;
		helperFiles: Set<string>;
		reviewerFiles: Set<string>;
		mainShare: CostBucket;
		toolMs: number;
		helperMs: number;
		stallMs: number;
		quota: Span[];
	}>();
	const accOf = (name: string) => {
		let a = taskAcc.get(name);
		if (!a) {
			a = { total: emptyBucket(), owner: emptyBucket(), helpers: emptyBucket(), reviewers: emptyBucket(), models: new Map(), items: new Map(), helperFiles: new Set(), reviewerFiles: new Set(), mainShare: emptyBucket(), toolMs: 0, helperMs: 0, stallMs: 0, quota: [] };
			taskAcc.set(name, a);
		}
		return a;
	};
	const itemAccOf = (acc: ReturnType<typeof accOf>, id: string) => {
		let ic = acc.items.get(id);
		if (!ic) {
			ic = { usd: 0, calls: 0, failed429: 0, genSec: 0, reviewUsd: 0, estimated: false, topModel: "", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, modelUsd: new Map() };
			acc.items.set(id, ic);
		}
		return ic;
	};
	const addItemCall = (ic: ReturnType<typeof itemAccOf>, r: CallRow, isReviewer: boolean) => {
		const usd = r.usd ?? 0;
		ic.usd += usd;
		ic.calls += 1;
		if (r.is429) ic.failed429 += 1;
		ic.genSec += r.durMs / 1000;
		ic.tokens.input += r.input;
		ic.tokens.output += r.output;
		ic.tokens.cacheRead += r.cacheRead;
		ic.tokens.cacheWrite += r.cacheWrite;
		if (isReviewer) ic.reviewUsd += usd;
		ic.modelUsd.set(r.model, (ic.modelUsd.get(r.model) ?? 0) + usd + 1e-9);
	};

	const files = new Map<string, RoleMatch>();
	const metadata = new Map<string, SessionTiming>();
	const turns = new Map<string, Map<string, Turn>>();
	const mainQuota: Span[] = [];
	const waits = recordedWaits(events, now);
	for (const path of new Set(allRows.map(r => r.sessionFile))) {
		const match = classifyFile(path, sids, collidedAgents, resolveSessionAgent, directSessionTask);
		files.set(path, match);
		if (match.kind === "unassigned") continue;
		const data = readSessionTiming(path, match.kind === "main");
		if (!data) continue;
		metadata.set(path, data);
		if (match.kind === "main") {
			turns.set(path, new Map(data.turns.flatMap(t => t.ids.map(id => [id, t] as const))));
			mainQuota.push(...data.quota.values());
		} else if (match.kind === "task") {
			const a = accOf(match.task);
			a.toolMs += unionMs(data.turns.flatMap(t => t.tool));
			a.helperMs += unionMs(data.turns.flatMap(t => t.wait));
			a.quota.push(...data.quota.values());
		} else {
			const byTask = new Map<string, { tool: Span[]; wait: Span[] }>();
			for (const turn of data.turns) {
				const task = resolveSessionAgent(match.sid, match.agentName, turn.startTs);
				if (!task) continue;
				let spans = byTask.get(task);
				if (!spans) byTask.set(task, spans = { tool: [], wait: [] });
				spans.tool.push(...turn.tool);
				spans.wait.push(...turn.wait);
			}
			for (const [task, spans] of byTask) {
				const a = accOf(task);
				a.toolMs += unionMs(spans.tool);
				a.helperMs += unionMs(spans.wait);
			}
			for (const quota of data.quota.values()) {
				const task = resolveSessionAgent(match.sid, match.agentName, quota[0]);
				if (task) accOf(task).quota.push(quota);
			}
		}
	}
	const shares = new Map<Turn, string[]>();
	const tasksInTurn = (path: string, turn: Turn): string[] => {
		const existing = shares.get(turn);
		if (existing) return existing;
		const sid = basename(path, ".jsonl");
		const result = [...new Set([...turn.targets].map(name => {
			if (table.tasks.has(name) && name !== GENERAL) return name;
			const agent = name.replace(/^agent:\/\//, "").split(".")[0].replace(/Review\d*$/i, "");
			return resolveSessionAgent(sid, agent, turn.startTs);
		}).filter((name): name is string => !!name))];
		for (const task of result) {
			const acc = accOf(task);
			acc.toolMs += unionMs(turn.tool) / result.length;
			acc.helperMs += unionMs(turn.wait) / result.length;
		}
		shares.set(turn, result);
		return result;
	};
	for (const r of allRows) {
		addCall(total, r);
		addModel(globalModels, r);
		const m = files.get(r.sessionFile)!;
		const stall = metadata.get(r.sessionFile)?.stalls.get(r.entryId) ?? 0;
		if (m.kind === "main") {
			const turn = turns.get(r.sessionFile)?.get(r.entryId);
			const targets = turn ? tasksInTurn(r.sessionFile, turn) : [];
			if (!targets.length) addCall(main, r);
			for (const task of targets) {
				const a = accOf(task), fraction = 1 / targets.length;
				addCall(a.total, r, fraction);
				addCall(a.mainShare, r, fraction);
				addModel(a.models, r, fraction);
				a.stallMs += stall * fraction;
				const quota = metadata.get(r.sessionFile)?.quota.get(r.entryId);
				if (quota) a.quota.push(quota);
			}
		} else if (m.kind === "task" || m.kind === "collided") {
			const task = m.kind === "task" ? m.task : resolveSessionAgent(m.sid, m.agentName, r.ts);
			if (!task) {
				addCall(unassigned, r);
				continue;
			}
			const acc = accOf(task);
			acc.stallMs += stall;
			addCall(acc.total, r);
			addModel(acc.models, r);
			if (m.role === "owner") addCall(acc.owner, r);
			else if (m.role === "helper") {
				addCall(acc.helpers, r);
				acc.helperFiles.add(basename(r.sessionFile));
			} else {
				addCall(acc.reviewers, r);
				acc.reviewerFiles.add(basename(r.sessionFile));
			}

			// 事项级归属：单事项任务或审查者绑定到具体事项时精确；多事项任务的负责/帮手按时间戳归属并标估
			const taskItems = table.items.get(task);
			const itemCount = taskItems?.size ?? 0;
			if (itemCount === 1) {
				const onlyId = [...taskItems!.keys()][0];
				addItemCall(itemAccOf(acc, onlyId), r, m.role === "reviewer");
			} else if (itemCount > 1) {
				let targetId: string | undefined;
				let exact = false;
				if (m.role === "reviewer") {
					targetId = reviewerToItem.get(`${task}\0${squash(m.fileBase)}`);
					exact = !!targetId;
				}
				if (!targetId && m.role !== "reviewer") {
					targetId = assignItemByTime(r.ts, itemTimeline.get(task) ?? []);
				}
				if (targetId) {
					const ic = itemAccOf(acc, targetId);
					addItemCall(ic, r, m.role === "reviewer");
					if (!exact) ic.estimated = true;
				}
			}
		} else {
			addCall(unassigned, r);
		}
	}

	const tasks: TaskCost[] = [];
	for (const t of table.tasks.values()) {
		if (t.name === GENERAL) continue;
		const acc = taskAcc.get(t.name);
		const bornTs = Date.parse(bornOf.get(t.name) ?? "");
		const endTs = t.closedAt ? Date.parse(t.closedAt) : now;
		const wallSec = Number.isFinite(bornTs) ? Math.max(0, Math.round((endTs - bornTs) / 1000)) : 0;
		const w = waits.get(t.name);
		const user = w?.user ?? [];
		const quota = [...(acc?.quota ?? []), ...overlaps(mainQuota, w?.beforeAsk ?? [])];
		const timing = {
			modelSec: Math.max(0, (acc?.total.genSec ?? 0) - (acc?.stallMs ?? 0) / 1000),
			toolSec: (acc?.toolMs ?? 0) / 1000,
			userSec: unionMs(user) / 1000,
			othersSec: unionMs(w?.others ?? []) / 1000,
			helperSec: (acc?.helperMs ?? 0) / 1000,
			quotaSec: unionMs(quota) / 1000,
			firstTokenSec: (acc?.stallMs ?? 0) / 1000,
		};
		const itemsObj: Record<string, ItemCost> = {};
		if (acc) {
			for (const [id, ic] of acc.items) {
				const topModel = [...ic.modelUsd.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
				itemsObj[id] = {
					usd: Math.round(ic.usd * 10000) / 10000,
					calls: ic.calls,
					failed429: ic.failed429,
					genSec: Math.round(ic.genSec * 10) / 10,
					reviewUsd: Math.round(ic.reviewUsd * 10000) / 10000,
					estimated: ic.estimated,
					topModel,
					tokens: ic.tokens,
				};
			}
		}
		tasks.push({
			task: t.name,
			title: t.title || t.name,
			agent: t.agent || "",
			closed: isDone(t.status),
			wallSec,
			timing,
			total: roundBucket(acc ? acc.total : emptyBucket()),
			byRole: {
				owner: roundBucket(acc ? acc.owner : emptyBucket()),
				helpers: roundBucket(acc ? acc.helpers : emptyBucket()),
				reviewers: roundBucket(acc ? acc.reviewers : emptyBucket()),
				mainShare: roundBucket(acc ? acc.mainShare : emptyBucket()),
			},
			byModel: acc ? sortModels(acc.models) : [],
			items: itemsObj,
			helperFiles: acc ? acc.helperFiles.size : 0,
			reviewerFiles: acc ? acc.reviewerFiles.size : 0,
		});
	}
	tasks.sort((a, b) => b.total.usd - a.total.usd || b.total.calls - a.total.calls || a.task.localeCompare(b.task));

	return {
		available: allRows.length > 0,
		generated: new Date(now).toISOString(),
		scanMs: Math.round((performance.now() - t0) * 10) / 10,
		...metadataCounts,
		...countTriage(options.triageLog ?? TRIAGE_LOG),
		sessions: sids.length,
		total: roundBucket(total),
		main: roundBucket(main),
		unassigned: roundBucket(unassigned),
		byModel: sortModels(globalModels),
		tasks,
	};
}
