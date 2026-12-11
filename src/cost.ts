// 开销统计：直接读 omp 会话文件（主会话、子代理、孙代理/帮手），按 mtime+size 缓存、文件只追加时增量解析。
// 不读 stats.db：它会停更（停了就静默少算），续跑/分叉的会话会把旧会话的调用原样复制一份，按调用去重才不多算。
// 提供任务级、角色级（负责 agent / 帮手 / 审查者）、模型级精确统计，以及事项级开销（单事项与独立审查精确，多事项按时间段归属并标估）。
import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { type Ev, GENERAL, foldEvents, isDone, squash } from "./table";
import { overlaps, readSessionTiming, recordedWaits, type SessionTiming, type Span, type Turn, unionMs } from "./cost-session";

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
	sessions: number;
	total: CostBucket;
	main: CostBucket;
	unassigned: CostBucket;
	byModel: ModelCost[];
	tasks: TaskCost[];
}

export interface CostOptions {
	sessionsDir?: string;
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
	usd: number;
	durMs: number;
}

interface FileCacheEntry {
	dev: number;
	ino: number; // 同一路径被原子替换（omp 迁移会话时会整份重写）后是另一个文件：整份重读
	mtimeMs: number;
	size: number;
	offset: number; // 已解析到的字节位置（最后一个完整行之后）：文件只追加时从这里接着读
	tail: Buffer; // offset 之前的最后一段字节：接着读之前核对，对不上说明文件被就地改写，整份重读
	rows: CallRow[];
	unrecognized: number;
}

const fileCache = new Map<string, FileCacheEntry>();

export function emptyBucket(): CostBucket {
	return { calls: 0, sideCalls: 0, failed429: 0, errors: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0, sideUsd: 0, genSec: 0, maxReqSec: 0 };
}

function addCall(b: CostBucket, r: CallRow, fraction = 1): void {
	b.calls += fraction;
	if (r.isSide) {
		b.sideCalls += fraction;
		b.sideUsd += r.usd * fraction;
	}
	if (r.is429) b.failed429 += fraction;
	if (r.isError) b.errors += fraction;
	b.tokens.input += r.input * fraction;
	b.tokens.output += r.output * fraction;
	b.tokens.cacheRead += r.cacheRead * fraction;
	b.tokens.cacheWrite += r.cacheWrite * fraction;
	b.usd += r.usd * fraction;
	const sec = r.durMs / 1000;
	b.genSec += sec * fraction;
	if (sec > b.maxReqSec) b.maxReqSec = sec;
}

function roundBucket(b: CostBucket): CostBucket {
	b.usd = Math.round(b.usd * 10000) / 10000;
	b.sideUsd = Math.round(b.sideUsd * 10000) / 10000;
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

function defaultSessionsDir(): string {
	return process.env.OMP_SESSIONS_DIR ?? join(homedir(), ".omp", "agent", "sessions");
}

function parseLines(text: string, filePath: string, rows: CallRow[]): number {
	let unrecognized = 0;
	for (const line of text.split("\n")) {
		// 只解析可能带用量的行：会话文件大头是工具结果和用户消息
		if (!line.includes('"assistant"') && !line.includes('"model_usage"')) continue;
		let e: Record<string, unknown>;
		try {
			e = JSON.parse(line);
		} catch {
			continue;
		}
		let src: Record<string, unknown> | undefined;
		let isSide = false;
		if (e.type === "message") {
			const msg = e.message as Record<string, unknown> | undefined;
			if (msg?.role === "assistant") src = msg;
		} else if (e.type === "model_usage") {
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
		rows.push({
			sessionFile: filePath,
			entryId: String(e.id ?? ""),
			ts: typeof e.timestamp === "string" ? Date.parse(e.timestamp) || 0 : 0,
			model: String(src.model ?? "unknown"),
			provider: String(src.provider ?? ""),
			isSide,
			is429: is429Err(stopReason, src.errorMessage),
			isError: stopReason === "error",
			input: Number(usage?.input ?? 0),
			output: Number(usage?.output ?? 0),
			cacheRead: Number(usage?.cacheRead ?? 0),
			cacheWrite: Number(usage?.cacheWrite ?? 0),
			usd: Number((usage?.cost as Record<string, unknown> | undefined)?.total ?? 0),
			durMs: Number(src.duration ?? 0),
		});
	}
	return unrecognized;
}

function parseSessionFile(filePath: string): FileCacheEntry | undefined {
	let fd: number;
	try {
		fd = openSync(filePath, "r");
	} catch {
		return undefined;
	}
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) return undefined;
		const cached = fileCache.get(filePath);
		const same = cached && cached.dev === st.dev && cached.ino === st.ino;
		if (same && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
		// 只追加：从上次的位置接着读；换了文件、变短了或已读部分对不上，就整份重读
		let base = same && st.size >= cached.size ? cached : undefined;
		if (base?.tail.length) {
			const check = Buffer.alloc(base.tail.length);
			readSync(fd, check, 0, check.length, base.offset - check.length);
			if (!check.equals(base.tail)) base = undefined;
		}
		const offset = base?.offset ?? 0;
		const buf = Buffer.alloc(st.size - offset);
		readSync(fd, buf, 0, buf.length, offset);
		const end = buf.lastIndexOf(0x0a) + 1; // 最后一行可能还没写完，留到下次
		const rows = [...(base?.rows ?? [])];
		const unrecognized = (base?.unrecognized ?? 0) + parseLines(buf.subarray(0, end).toString("utf8"), filePath, rows);
		const tail = end ? Buffer.from(buf.subarray(Math.max(0, end - 64), end)) : (base?.tail ?? Buffer.alloc(0));
		const entry = { dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, offset: offset + end, tail, rows, unrecognized };
		fileCache.set(filePath, entry);
		return entry;
	} finally {
		closeSync(fd);
	}
}

function listJsonl(dir: string): string[] {
	try {
		return readdirSync(dir).filter(f => f.endsWith(".jsonl") && !f.startsWith(".")).map(f => join(dir, f));
	} catch {
		return [];
	}
}

// 这些会话的全部文件：主会话 <sid>.jsonl、子代理 <sid>/*.jsonl、孙代理 <sid>/<子代理>/*.jsonl
function sessionFiles(sessionsDir: string, sids: string[]): string[] {
	let projects: string[];
	try {
		projects = readdirSync(sessionsDir);
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const sid of [...sids].sort()) {
		for (const proj of projects) {
			const projDir = join(sessionsDir, proj);
			const main = join(projDir, `${sid}.jsonl`);
			if (existsSync(main)) out.push(main);
			const sidDir = join(projDir, sid);
			if (!existsSync(sidDir)) continue;
			out.push(...listJsonl(sidDir));
			let entries: string[];
			try {
				entries = readdirSync(sidDir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith(".") && !["blobs", "local", "url-search"].includes(d.name)).map(d => d.name);
			} catch {
				continue;
			}
			for (const sub of entries) out.push(...listJsonl(join(sidDir, sub)));
		}
	}
	return out;
}

// 读全部文件并按调用去重：续跑/分叉出来的会话文件带着旧会话调用的原样副本（同 id、同时间、同费用）。
// 会话按 sid（以开始时间开头）从早到晚读，副本归最早出现它的那个文件
function scanSessions(sessionsDir: string, sids: string[]): { rows: CallRow[]; unrecognized: number } {
	const rows: CallRow[] = [];
	const seen = new Set<string>();
	let unrecognized = 0;
	for (const file of sessionFiles(sessionsDir, sids)) {
		const parsed = parseSessionFile(file);
		if (!parsed) continue;
		unrecognized += parsed.unrecognized;
		for (const r of parsed.rows) {
			if (r.entryId) {
				const key = `${r.entryId}\0${r.ts}\0${r.usd}\0${r.output}`;
				if (seen.has(key)) continue;
				seen.add(key);
			}
			rows.push(r);
		}
	}
	return { rows, unrecognized };
}

type RoleMatch =
	| { kind: "main" }
	| { kind: "task"; task: string; role: "owner" | "helper" | "reviewer"; fileBase: string }
	| { kind: "unassigned" };

function classifyFile(
	filePath: string,
	sids: string[],
	sessionAgentToTask: Map<string, string>,
	fallbackAgentToTask: Map<string, string>,
): RoleMatch {
	const norm = filePath.replace(/\\/g, "/");
	const resolve = (sid: string, rawName: string): string | undefined => {
		const k = squash(rawName);
		return sessionAgentToTask.get(`${sid}\0${k}`) ?? fallbackAgentToTask.get(k);
	};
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
				const task = resolve(sid, rev[1]);
				if (task) return { kind: "task", task, role: "reviewer", fileBase: name };
			}
			const task = resolve(sid, name);
			if (task) return { kind: "task", task, role: "owner", fileBase: name };
			return { kind: "unassigned" };
		}
		if (parts.length >= 2 && parts.at(-1)!.endsWith(".jsonl")) {
			const parent = parts[0];
			const rev = /^(.+?)Review\d*$/i.exec(parent);
			if (rev) {
				const task = resolve(sid, rev[1]);
				if (task) return { kind: "task", task, role: "reviewer", fileBase: parent };
			}
			const task = resolve(sid, parent);
			if (task) return { kind: "task", task, role: "helper", fileBase: parent };
			return { kind: "unassigned" };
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

export function clearFileCache(): void {
	fileCache.clear();
}

export function buildCostOverview(events: Ev[], options: CostOptions = {}): CostOverview {
	const t0 = performance.now();
	const now = options.now ?? Date.now();
	const sessionsDir = options.sessionsDir ?? defaultSessionsDir();
	const hasSource = existsSync(sessionsDir);

	const sids = [...new Set(events.map(e => String(e.sid ?? "").trim()).filter(Boolean))];
	const table = foldEvents(events.map(e => JSON.stringify(e)));

	const bornOf = new Map<string, string>();
	// 按「会话 + agent」精确记录归属；若同名 agent 在不同会话归属不同任务，不互相覆盖，全局兜底仅保留无歧义的唯一映射
	const sessionAgentToTask = new Map<string, string>();
	const agentTaskSet = new Map<string, Set<string>>();
	const recordAgent = (sid: string, agentName: string, taskName: string) => {
		const k = squash(agentName);
		if (!k) return;
		if (sid) sessionAgentToTask.set(`${sid}\0${k}`, taskName);
		let set = agentTaskSet.get(k);
		if (!set) agentTaskSet.set(k, (set = new Set()));
		set.add(taskName);
	};
	const itemTimeline = new Map<string, Array<{ ts: number; id: string }>>();
	const reviewerToItem = new Map<string, string>(); // `${task}\0${squash(reviewer)}` -> itemId
	for (const ev of events) {
		const line = String(ev.line ?? "");
		if (!line || line === GENERAL) continue;
		const sid = String(ev.sid ?? "").trim();
		if (ev.ts && !bornOf.has(line)) bornOf.set(line, ev.ts);
		if (ev.kind === "task" && typeof ev.agent === "string" && ev.agent.trim()) {
			recordAgent(sid, ev.agent.trim(), line);
		}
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
	for (const tl of itemTimeline.values()) tl.sort((a, b) => a.ts - b.ts);
	for (const t of table.tasks.values()) {
		if (t.name === GENERAL) continue;
		if (t.agent) recordAgent("", t.agent, t.name);
		if (!agentTaskSet.has(squash(t.name))) recordAgent("", t.name, t.name);
	}
	const fallbackAgentToTask = new Map<string, string>();
	for (const [k, set] of agentTaskSet) {
		if (set.size === 1) fallbackAgentToTask.set(k, [...set][0]);
	}

	const scanned = scanSessions(sessionsDir, sids);
	const allRows = scanned.rows;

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
		ic.usd += r.usd;
		ic.calls += 1;
		if (r.is429) ic.failed429 += 1;
		ic.genSec += r.durMs / 1000;
		ic.tokens.input += r.input;
		ic.tokens.output += r.output;
		ic.tokens.cacheRead += r.cacheRead;
		ic.tokens.cacheWrite += r.cacheWrite;
		if (isReviewer) ic.reviewUsd += r.usd;
		ic.modelUsd.set(r.model, (ic.modelUsd.get(r.model) ?? 0) + r.usd + 1e-9);
	};

	const files = new Map<string, RoleMatch>();
	const metadata = new Map<string, SessionTiming>();
	const turns = new Map<string, Map<string, Turn>>();
	const mainQuota: Span[] = [];
	const waits = recordedWaits(events, now);
	for (const path of new Set(allRows.map(r => r.sessionFile))) {
		const match = classifyFile(path, sids, sessionAgentToTask, fallbackAgentToTask);
		files.set(path, match);
		if (match.kind === "unassigned") continue;
		const data = readSessionTiming(path, match.kind === "main");
		if (!data) continue;
		metadata.set(path, data);
		if (match.kind === "main") {
			turns.set(path, new Map(data.turns.flatMap(t => t.ids.map(id => [id, t] as const))));
			mainQuota.push(...data.quota.values());
		} else {
			const a = accOf(match.task);
			a.toolMs += unionMs(data.turns.flatMap(t => t.tool));
			a.helperMs += unionMs(data.turns.flatMap(t => t.wait));
			a.quota.push(...data.quota.values());
		}
	}
	const shares = new Map<Turn, string[]>();
	const tasksInTurn = (path: string, turn: Turn): string[] => {
		const existing = shares.get(turn);
		if (existing) return existing;
		const sid = basename(path, ".jsonl");
		const result = [...new Set([...turn.targets].map(name => {
			if (table.tasks.has(name) && name !== GENERAL) return name;
			const agent = squash(name.replace(/Review\d*$/i, "").split(".")[0]);
			return sessionAgentToTask.get(`${sid}\0${agent}`) ?? fallbackAgentToTask.get(agent);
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
		} else if (m.kind === "task") {
			const acc = accOf(m.task);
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
			const taskItems = table.items.get(m.task);
			const itemCount = taskItems?.size ?? 0;
			if (itemCount === 1) {
				const onlyId = [...taskItems!.keys()][0];
				addItemCall(itemAccOf(acc, onlyId), r, m.role === "reviewer");
			} else if (itemCount > 1) {
				let targetId: string | undefined;
				let exact = false;
				if (m.role === "reviewer") {
					targetId = reviewerToItem.get(`${m.task}\0${squash(m.fileBase)}`);
					exact = !!targetId;
				}
				if (!targetId && m.role !== "reviewer") {
					targetId = assignItemByTime(r.ts, itemTimeline.get(m.task) ?? []);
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
		available: hasSource && allRows.length > 0,
		generated: new Date(now).toISOString(),
		scanMs: Math.round((performance.now() - t0) * 10) / 10,
		unrecognized: scanned.unrecognized,
		sessions: sids.length,
		total: roundBucket(total),
		main: roundBucket(main),
		unassigned: roundBucket(unassigned),
		byModel: sortModels(globalModels),
		tasks,
	};
}
