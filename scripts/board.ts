// 任务表的只读看板：每次请求从 tasks/events.jsonl 现折叠出 JSON，页面在 scripts/board/ 里渲染。
// 用法：bun scripts/board.ts [端口]，默认 127.0.0.1:8768。只读，不写数据目录。
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Ask, EVENTS, type Ev, GENERAL, type Output, TIDY_KINDS, askFromEvent, blankTask, completionGate, foldEvents, isDone, moveAsk, tidyItems, today, waitingOn } from "../src/table";
import { type Health, type HealthState, LATE, healthState, readHealth } from "../src/health";
import { HOME, PLUGIN_ROOT } from "../src/paths";
import { settings } from "../src/rules";
import { sources } from "../src/setup";
import { type Sources, type Target, type WatchPlan, matchTask, observed, targetOf } from "../src/watch";
import { type ItemHold, type Kind, ballOf, holdOfItem, holdOfTask, isClosedKind, itemIdle, kindOf, lacksOutput, liveTasks, stats, taskIdle } from "../src/derive";
import { buildCostOverview } from "../src/cost";
import { prLabel, readPrStatus, taskPrs } from "../src/prs";
import { pendingList } from "../src/pending";
import { statusOf } from "../src/panel";

export { type Kind, isClosedKind, kindOf } from "../src/derive";

// 提问的白话说明：<数据目录>/lines/<任务>/asks/<编号>.md，负责 agent 写给 Parker 看；没有就只显示问题本身
const LINES = join(HOME, "lines");
export const askDetail = (line: string, n: number, root: string = LINES): string | undefined => {
	const f = join(root, line, "asks", `${n}.md`);
	return existsSync(f) ? readFileSync(f, "utf8") : undefined;
};

// ---------- 任务的相关文件 ----------
// 看板只开任务材料（数据目录的 lines/<任务>/ 下）：绝对路径、~/ 开头、相对数据目录（lines/…）都认；解开符号链接后必须还在那里，
// 路径上不能有点开头的段（.git、.env 之类），必须是普通文件。不满足返回 undefined
export function dataPath(p: string, root: string = HOME): string | undefined {
	let s = p.trim().replace(/^file:\/\//, "");
	if (!s) return undefined;
	if (s.startsWith("~/")) s = join(homedir(), s.slice(2));
	try {
		const base = realpathSync(root);
		const real = realpathSync(isAbsolute(s) ? resolve(s) : resolve(base, s));
		const rel = relative(base, real);
		const parts = rel.split(sep);
		// 只认任务材料：lines/<任务>/ 下面的文件；收件箱、状态、配置这些内部运行数据不给开
		if (rel.startsWith("..") || isAbsolute(rel) || parts.length < 3 || parts[0] !== "lines" || parts.some(x => x.startsWith("."))) return undefined;
		return statSync(real).isFile() ? real : undefined;
	} catch {
		return undefined;
	}
}
const relOf = (abs: string, root: string) => relative(realpathSync(root), abs).split(sep).join("/");

// 事项的 source、next 里写到的本地路径（数据目录里的才算）：ref 是原文里的写法，path 是相对数据目录的路径
const PATH_TOKEN = /(?:~\/|\/|(?<![\w./-])lines\/)[^\s"'`，,；;。、（()）」<>|]+/g;
export function mentionedFiles(text: string | undefined, root: string = HOME): Array<{ ref: string; path: string }> {
	const out: Array<{ ref: string; path: string }> = [];
	for (const m of (text ?? "").matchAll(PATH_TOKEN)) {
		const ref = m[0].replace(/[.:]+$/, "");
		const abs = dataPath(ref, root);
		if (abs && !out.some(f => f.ref === ref)) out.push({ ref, path: relOf(abs, root) });
	}
	return out;
}

export interface BoardFile { path: string; name: string; size: number; mtime: string; items: string[] }
const FILES_MAX = 200;
const FILES_DEPTH = 3;
// 旧版本和生成物不列：备份（.bak、.orig、~ 结尾）、Python 缓存
const STALE = /(^__pycache__$|\.pyc$|\.bak([.-]|$)|\.orig$|~$)/;
// 一个任务的相关文件：lines/<任务>/ 下的文件（往下三层；asks/ 是提问说明，已在提问里显示，不重复列；备份和缓存不列），
// 再加事项里写到的、放在数据目录别处的文件。事项提到的排前面，其余按修改时间新的在前
export function taskFiles(task: string, items: Array<{ id: string; artifacts: Artifact[] }>, root: string = HOME): BoardFile[] {
	const files = new Map<string, BoardFile>();
	const add = (abs: string) => {
		const path = relOf(abs, root);
		if (files.has(path) || files.size >= FILES_MAX) return files.get(path);
		const st = statSync(abs);
		const f = { path, name: path.split("/").slice(2).join("/") || path, size: st.size, mtime: st.mtime.toISOString(), items: [] };
		files.set(path, f);
		return f;
	};
	const walk = (dir: string, depth: number) => {
		let names: string[];
		try {
			names = readdirSync(dir).filter(n => !n.startsWith(".")).sort();
		} catch {
			return;
		}
		for (const n of names) {
			const abs = join(dir, n);
			if ((depth === 0 && n === "asks") || STALE.test(n)) continue;
			const real = dataPath(abs, root);
			if (real) add(real);
			else if (depth < FILES_DEPTH - 1 && statSync(abs, { throwIfNoEntry: false })?.isDirectory()) walk(abs, depth + 1);
		}
	};
	if (/^[^/\\.][^/\\]*$/.test(task)) walk(join(root, "lines", task), 0);
	for (const i of items)
		for (const a of i.artifacts) {
			const abs = a.path && dataPath(a.path, root);
			const f = abs && (files.get(a.path as string) ?? add(abs));
			if (f && !f.items.includes(i.id)) f.items.push(i.id);
		}
	return [...files.values()].sort((a, b) => Number(!a.items.length) - Number(!b.items.length) || b.mtime.localeCompare(a.mtime));
}

// 任务材料目录的指纹：各文件的路径、大小、修改时间（和文件区一样往下三层）
export function linesStamp(root: string = LINES): string {
	const h = new Bun.CryptoHasher("sha1");
	const walk = (dir: string, depth: number) => {
		let names: string[];
		try {
			names = readdirSync(dir).sort();
		} catch {
			return;
		}
		for (const n of names) {
			const st = statSync(join(dir, n), { throwIfNoEntry: false });
			if (!st) continue;
			h.update(`${depth}/${n}:${st.size}:${st.mtimeMs}\n`);
			if (st.isDirectory() && depth <= FILES_DEPTH) walk(join(dir, n), depth + 1);
		}
	};
	walk(root, 0);
	return h.digest("hex").slice(0, 16);
}

// 只在明确请求下载时发附件。未知后缀按纯文本传输，预览端再判断是否能显示。
const RAW_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".pdf": "application/pdf", ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".svg": "image/svg+xml" };
export function fileMetadata(rel: string, root: string = HOME): Response {
	const abs = dataPath(rel, root);
	const st = abs && statSync(abs, { throwIfNoEntry: false });
	const headers = { "cache-control": "no-store" };
	return st ? Response.json({ version: `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`, size: st.size }, { headers }) : new Response("not found", { status: 404, headers });
}
export function fileResponse(rel: string, download: boolean, root: string = HOME): Response {
	const abs = dataPath(rel, root);
	if (!abs) return new Response("not found", { status: 404 });
	const ext = extname(abs).toLowerCase();
	const name = encodeURIComponent(abs.split(sep).pop() ?? "file");
	const headers: Record<string, string> = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
	if (download) {
		headers["content-type"] = "application/octet-stream";
		headers["content-disposition"] = `attachment; filename*=UTF-8''${name}`;
	} else headers["content-type"] = RAW_TYPES[ext] ?? "text/plain; charset=utf-8";
	if (ext === ".html" || ext === ".htm" || ext === ".svg") headers["content-security-policy"] = "sandbox; default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline' 'self'; font-src data:";
	return new Response(readFileSync(abs), { headers });
}

const TIMELINE_KINDS: Record<string, true> = { task: true, item: true, decision: true, ask: true, ask_move: true, ask_close: true, action: true, correction: true, inbox: true, unrecorded: true };
const TIMELINE_MAX = 60;
const ACTIONS_MAX = 30;
const HISTORY_MAX = 50;

type Segment = [string, Kind];
export interface BoardItem {
	id: string; title: string; status: string; state?: string; kind: Kind; waitingOn: string; next?: string; chase?: string; pr?: string; source?: string; artifacts: Artifact[]; by?: string; updated: string;
	segs: Segment[]; after: string[]; who: string[]; hold: ItemHold; idle: boolean; pend?: BoardPend;
}
interface BoardOutput extends Output { path?: string; url?: string }
interface BoardLink extends Artifact { item: string }
interface ProcessArtifact {
	name: string; path?: string; url?: string; items: string[]; mtime?: string;
	kind: "文档与其他" | "冷读答卷" | "图" | "草稿" | "备份与补丁";
}
interface BoardTidy extends BoardItem { task: string; tidyKind: string; tidyLabel: string; reasons: string[]; fix: string }
export interface BoardTaskPr { key: string; url: string; label: string; from: string[]; state?: "open" | "merged" | "closed"; updated?: string; seen?: string; since?: string }
export interface BoardTask {
	name: string; title: string; agent: string; goal: string; doneWhen: string; status: string; watch: string[];
	items: BoardItem[]; counts: Record<string, number>; progress: { done: number; closed: number; total: number }; chaseDue: number; updated: string;
	askLog: BoardAsk[]; decisions: Array<{ date: string; text: string }>; timeline: Ev[]; history: Record<string, Ev[]>; tidy: BoardTidy[];
	files: BoardFile[]; links: BoardLink[]; closed: boolean; daily: boolean; unrecorded?: { at: string; agent: string; handback: string };
	live: boolean; ball: "you" | "us" | "them" | "none"; mine: { asks: number[]; items: string[]; n: number }; born: string; closedAt?: string; reopens: number;
	outputs: BoardOutput[]; lacksOutput: boolean; after: string[]; hold: string[]; idle: boolean; proc: ProcessArtifact[];
	gate: { asks: number[]; items: string[]; outputs: number };
	prs: BoardTaskPr[];
}
// 事项的产物：artifacts 字段挂的，加上旧事项 source、next 里写到的数据目录文件（兼容旧写法，和挂的合成同一份，不另开入口）。
// path 有值 = 看板能打开的任务材料；url = 外链；都没有 = 只显示原文（文件已不在或不在任务材料里）
export interface Artifact { ref: string; name: string; path?: string; url?: string; legacy?: boolean; output?: true }
export function artifactsOf(i: { artifacts?: string[]; source?: string; next?: string }, root: string = HOME): Artifact[] {
	const out: Artifact[] = [];
	const add = (a: Artifact) => {
		if (!out.some(x => (x.path && x.path === a.path) || x.ref === a.ref)) out.push(a);
	};
	for (const ref of i.artifacts ?? []) {
		const abs = /^https?:\/\//.test(ref) ? undefined : dataPath(ref, root);
		if (abs) add({ ref, path: relOf(abs, root), name: relOf(abs, root).split("/").slice(2).join("/") });
		else if (/^https?:\/\//.test(ref)) add({ ref, url: ref, name: ref.replace(/^https?:\/\/(www\.)?/, "") });
		else add({ ref, name: ref.split("/").pop() || ref });
	}
	for (const m of [...mentionedFiles(i.source, root), ...mentionedFiles(i.next, root)]) add({ ref: m.ref, path: m.path, name: m.path.split("/").slice(2).join("/") || m.path, legacy: true });
	return out;
}

function processKind(name: string): ProcessArtifact["kind"] {
	if (/\.(png|jpe?g|gif|svg|webp)$/i.test(name)) return "图";
	if (/coldread|冷读/i.test(name)) return "冷读答卷";
	if (/draft|草稿/i.test(name)) return "草稿";
	if (/备份|backup|\.(patch|diff)$/i.test(name)) return "备份与补丁";
	return "文档与其他";
}

function processArtifacts(files: BoardFile[], links: BoardLink[], formal: Set<string>): ProcessArtifact[] {
	const out: ProcessArtifact[] = [], byUrl = new Map<string, ProcessArtifact>();
	for (const { name, path, items, mtime } of files) {
		if (!formal.has(path)) out.push({ name, path, items, mtime, kind: processKind(name.split("/").at(-1)!) });
	}
	for (const { url, name, item } of links) {
		if (!url || formal.has(url)) continue;
		let entry = byUrl.get(url);
		if (!entry) {
			const filename = URL.parse(url)?.pathname.split("/").filter(Boolean).at(-1) ?? name;
			entry = { name, url, items: [], kind: processKind(filename) };
			byUrl.set(url, entry);
			out.push(entry);
		}
		if (!entry.items.includes(item)) entry.items.push(item);
	}
	return out;
}

// 已关闭的也保留答复和对应事项；by=operator 表示由用户作答。
export interface BoardPend { status: string; path?: string; title: string }
export interface BoardAsk extends Ask { pend?: BoardPend; state: "open" | "closed"; itemTitle?: string; closed?: string; outcome?: string; by?: string; detail?: string }
const RECENT_ASKS = 8;

function parse(lines: string[]): Ev[] {
	const out: Ev[] = [];
	for (const raw of lines) {
		if (!raw.trim()) continue;
		try {
			out.push(JSON.parse(raw));
		} catch {} // 并发追加时可能读到半行
	}
	return out;
}

function itemSegments(events: Ev[]): Segment[] {
	const segs: Segment[] = [];
	let status = "", state: string | undefined;
	for (const e of events) {
		if (typeof e.state === "string") state = e.state;
		if (typeof e.status === "string") status = e.status;
		else if (typeof e.state === "string") status = e.state;
		const kind = kindOf(status, state);
		if (segs.at(-1)?.[1] !== kind) segs.push([e.ts, kind]);
	}
	return segs;
}

// prs：PR 状态，默认读本机 state/pr.json；测试传空的，不受宿主机数据影响
export function buildBoard(lines: string[], day: string = today(), outputsSince = "", prs = readPrStatus()) {
	const l = foldEvents(lines);
	const events = parse(lines);
	const byTask = new Map<string, Ev[]>();
	const askLog = new Map<number, BoardAsk>();
	const askOrigins = new Map<number, string>();
	for (const e of events) {
		if (e.line) {
			let list = byTask.get(e.line);
			if (!list) byTask.set(e.line, list = []);
			list.push(e);
		}
		if (e.kind === "ask" && e.line) {
			const a = askFromEvent(e, e.line);
			askLog.set(a.n, { ...a, state: "open" });
			askOrigins.set(a.n, e.line);
		} else if (e.kind === "ask_move" || e.kind === "ask_close") {
			const a = askLog.get(Number(e.n));
			if (a?.state !== "open") continue;
			if (e.kind === "ask_move") moveAsk(a, e.line ?? "", e.item);
			else Object.assign(a, { state: "closed", closed: e.ts, outcome: String(e.outcome ?? ""), by: String(e.by ?? "") });
		}
	}
	const allAsks = [...askLog.values()].sort((a, b) => b.n - a.n);
	// 待定的每一件和面板、常驻区是同一个对象：问题取自汇报开头的「要你定」块，带核对或放行状态和汇报文件
	const pends = new Map(pendingList(l).map(p => [p.key, { status: statusOf(p), title: p.title, ...(p.path ? { path: p.path } : {}) }]));
	const asksByTask = new Map<string, BoardAsk[]>();
	for (const a of allAsks) {
		const it = a.item ? l.items.get(a.line)?.get(a.item) : undefined;
		if (it) a.itemTitle = it.title;
		const pend = a.state === "open" ? pends.get(`#${a.n}`) : undefined;
		if (pend) a.pend = pend;
		const origin = askOrigins.get(a.n)!;
		a.detail = askDetail(a.line, a.n) ?? (origin !== a.line ? askDetail(origin, a.n) : undefined);
		let asks = asksByTask.get(a.line);
		if (!asks) asksByTask.set(a.line, asks = []);
		asks.push(a);
	}
	const summary = stats(l, day, outputsSince, prs);
	const mines = new Map(summary.you.tasks.map(g => [g.task, g]));
	const live = new Set(liveTasks(l).map(t => t.name));
	const names = new Set(live);
	for (const t of l.tasks.values()) if (isDone(t.status)) names.add(t.name);
	// 提问允许先挂到还没立项的任务，日常也可能只有提问；要能从待办打开详情。
	for (const name of mines.keys()) names.add(name);
	if (byTask.has(GENERAL)) names.add(GENERAL);

	const tasks: BoardTask[] = [];
	for (const name of names) {
		const t = l.tasks.get(name) ?? blankTask(name);
		const log = byTask.get(name) ?? [];
		const history: Record<string, Ev[]> = Object.create(null);
		for (const e of log) if (e.kind === "item") (history[String(e.id)] ??= []).push(e);
		const formal = new Set<string>();
		const outputs = t.outputs.map((o): BoardOutput => {
			const a = o.ref && artifactsOf({ artifacts: [o.ref] })[0];
			if (a && a.path) {
				formal.add(a.path);
				return { ...o, path: a.path };
			}
			if (a && a.url) {
				formal.add(a.url);
				return { ...o, url: a.url };
			}
			return o;
		});
		const items: BoardItem[] = [], links: BoardLink[] = [];
		const counts: Record<string, number> = {};
		let closedItems = 0, chaseDue = 0;
		for (const i of l.items.get(name)?.values() ?? []) {
			const kind = kindOf(i.status, i.state);
			counts[kind] = (counts[kind] ?? 0) + 1;
			if (isClosedKind(kind)) closedItems++;
			else if (i.chase && i.chase <= day) chaseDue++;
			const artifacts = artifactsOf(i);
			for (const a of artifacts) {
				if (formal.has(a.path ?? a.url ?? "")) a.output = true;
				if (a.url) links.push({ ...a, item: i.id });
			}
			items.push({
				artifacts, id: i.id, title: i.title, status: i.status, state: i.state, kind, waitingOn: waitingOn(i),
				next: i.next, chase: i.chase, pr: i.pr, source: i.source, by: i.by, updated: i.updated,
				segs: itemSegments(history[i.id]), after: i.after ?? [], who: i.waiting_who ?? [],
				hold: holdOfItem(l, name, i), idle: itemIdle(l, name, i),
				...(pends.has(`${name}/${i.id}`) ? { pend: pends.get(`${name}/${i.id}`) } : {}),
			});
		}
		const itemById = new Map(items.map(i => [i.id, i]));
		const tidy = tidyItems(l, name, day).map(x => ({ ...itemById.get(x.item.id)!, task: name, tidyKind: x.kind, tidyLabel: TIDY_KINDS[x.kind], reasons: x.reasons, fix: x.fix }));
		for (const id in history) history[id] = history[id].slice(-HISTORY_MAX).reverse();
		const missed = l.unrecorded.get(name);
		const asks = asksByTask.get(name) ?? [];
		const files = taskFiles(name, items);
		const mine = mines.get(name);
		const taskPrList: BoardTaskPr[] = taskPrs(l, name).map(pr => {
			const st = prs.get(pr.key);
			return { key: pr.key, url: pr.url, label: prLabel(pr), from: pr.from, ...(st ? { state: st.state, ...(st.updated ? { updated: st.updated } : {}), ...(st.seen ? { seen: st.seen } : {}), ...(st.since ? { since: st.since } : {}) } : {}) };
		});
		const born = log.find(e => e.kind === "task")?.ts ?? log[0]?.ts ?? "";
		tasks.push({
			name, title: t.title, agent: t.agent, goal: t.goal, doneWhen: t.doneWhen, status: t.status || "进行中", watch: t.watch,
			items, counts, progress: { done: counts.done ?? 0, closed: closedItems, total: items.length }, chaseDue,
			updated: log.at(-1)?.ts ?? "",
			askLog: asks,
			decisions: l.decisions.filter(d => d.line === name).map(d => ({ date: String(d.date ?? d.ts.slice(0, 10)), text: String(d.text ?? "") })),
			timeline: log.filter(e => TIMELINE_KINDS[e.kind]).slice(-TIMELINE_MAX).reverse(),
			history, tidy, files, links, closed: isDone(t.status), daily: name === GENERAL,
			unrecorded: missed ? { at: missed.ts, agent: String(missed.agent ?? ""), handback: String(missed.handback ?? "") } : undefined,
			live: live.has(name), ball: ballOf(l, name),
			mine: mine ? { asks: mine.asks, items: mine.items, n: mine.asks.length + mine.items.length } : { asks: [], items: [], n: 0 },
			born, closedAt: t.closedAt, reopens: t.reopens ?? 0, outputs, lacksOutput: lacksOutput(t, outputsSince),
			after: t.after, hold: holdOfTask(l, t), idle: taskIdle(l, t),
			gate: completionGate(l, name), proc: processArtifacts(files, links, formal),
			prs: taskPrList,
		});
	}
	tasks.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
	return {
		generated: new Date().toISOString(),
		today: day,
		stats: summary,
		tasks,
		answered: allAsks.filter(a => a.state === "closed").sort((a, b) => Date.parse(b.closed!) - Date.parse(a.closed!)).slice(0, RECENT_ASKS),
		actions: l.actions.filter(a => a.kind === "action").slice(-ACTIONS_MAX).reverse(),
	};
}

// ---------- 接收与分拣：盯着什么、接收程序是否健康、分拣器拦下了什么 ----------
// 只读：state/health/*.json、state/watch.json、state/triage.jsonl（只读文件尾）、inbox/claimed/（只读最新一批）、任务表里的 inbox 事件。
// 给浏览器的链接都先清洗；外部原文只在本机看板显示

// 链接清洗：去掉用户名密码；Slack 链接的查询参数只留 thread_ts，其他链接只留飞书定位用的 openChatId、position；
// 片段只留纯标识符（#discussion_r123）。不是 http(s) 链接返回 undefined
const KEEP_PARAMS: Record<string, true> = { openChatId: true, position: true };
export function cleanLink(raw: string): string | undefined {
	let u: URL;
	try {
		u = new URL(raw.trim());
	} catch {
		return undefined;
	}
	if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
	u.username = "";
	u.password = "";
	const slack = /(^|\.)slack\.com$/i.test(u.hostname);
	for (const k of [...new Set(u.searchParams.keys())]) if (!(slack ? k === "thread_ts" : KEEP_PARAMS[k])) u.searchParams.delete(k);
	if (!/^#[\w-]*$/.test(u.hash)) u.hash = "";
	return u.toString();
}
// 外部文字（分拣摘要、消息原文、接收程序的错）给浏览器前洗一遍：Slack 标记 <链接|文字> 只留文字（文字里带查询参数就换成洗过的链接），
// <@U…>、<!subteam^…> 换成 @；其余链接一律清洗，不是 http(s) 的换成 [链接]。先洗再截断，免得截断的半个链接漏过去
const scrubUrl = (m: string) => {
	const url = m.replace(/[.,;:!?]+$/, "");
	return (cleanLink(url) ?? "[链接]") + m.slice(url.length);
};
export const scrubText = (s: string) =>
	s
		.replace(/<([a-z][a-z0-9+.-]*:\/\/[^|>\s]+)(?:\|([^>]*))?>/gi, (_, url: string, label?: string) => (label && !/[?=&]|:\/\//.test(label) ? label : scrubUrl(url)))
		.replace(/<!subteam\^[^>|]+(?:\|([^>]*))?>/g, (_, name?: string) => name ?? "@团队")
		.replace(/<!(here|channel|everyone)>/g, "@$1")
		.replace(/<@[A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => `@${name ?? "某人"}`)
		.replace(/\b[a-z][a-z0-9+.-]*:\/\/[\w\-.~:/?#[\]@!$&*+,;=%]+/gi, scrubUrl);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// 链接显示成的短文本：Slack 用频道名（从收到过的消息里认出来），PR 用 仓库#编号，Jira 用卡号
const JIRA = /^https?:\/\/[^/]+\.atlassian\.net\/browse\/([A-Z][A-Z0-9]+-\d+)/i;
export function linkText(url: string, names: ReadonlyMap<string, string> = new Map()): string {
	const t = targetOf(url);
	if (t.kind === "slack") return `${names.get(t.channel) ?? (/^D/.test(t.channel) ? "私信" : t.channel)}${t.thread ? " · thread" : ""}`;
	if (t.kind === "github") return `${t.repo.split("/")[1]}#${t.number}`;
	if (t.kind === "ado") return `${t.repo}!${t.id}`;
	if (t.kind === "feishu") return "飞书会话";
	const jira = JIRA.exec(url)?.[1];
	if (jira) return jira;
	try {
		const u = new URL(url);
		return clip(`${u.hostname.replace(/^www\./, "")}${u.pathname}`.replace(/\/$/, ""), 48);
	} catch {
		return clip(url, 48);
	}
}

// 收到过的 Slack 消息里「频道 ID → 名字」：where 写的是 #频道、DM 某人，去掉「(thread reply)」
export function channelNames(msgs: Array<{ link?: unknown; where?: unknown }>): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of msgs) {
		if (typeof m.link !== "string" || typeof m.where !== "string") continue;
		const t = targetOf(m.link);
		if (t.kind === "slack" && m.where) out.set(t.channel, m.where.replace(/\s*\(thread reply\)$/, ""));
	}
	return out;
}

// 一条消息（收件事件）：时间、谁、在哪、一句摘要、清洗过的链接
export interface Received { at: string; who: string; where: string; text?: string; href?: string; link?: string; task?: string }

// 任务登记的一项外部输入：有没有接收程序在读（observed，和 omp 里给模型的说法同一套判定）、没有的原因、最近一条消息
export interface WatchEntry { kind: string; text: string; href?: string; observed: boolean; why?: string; thread?: string; last?: Received }
const SLACK_KIND: Record<string, string> = { C: "Slack 频道", D: "Slack 私信", G: "Slack 群聊" };
function inPlan(t: Target, plan: WatchPlan): boolean {
	const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
	if (t.kind === "slack") return plan.slack.some(p => p.channel === t.channel && (p.thread ?? "") === (t.thread ?? ""));
	if (t.kind === "github") return plan.github.some(p => same(p.repo, t.repo) && p.number === t.number);
	if (t.kind === "ado") return plan.ado.some(p => same(p.project, t.project) && same(p.repo, t.repo) && p.id === t.id);
	if (t.kind === "feishu") return plan.feishu.some(p => p.chat === t.chat);
	return false;
}
export function watchEntry(raw: string, src: Sources, plan?: WatchPlan, names?: ReadonlyMap<string, string>): WatchEntry {
	const t = targetOf(raw);
	const link = /^https?:\/\//i.test(raw.trim()) ? cleanLink(raw) : undefined;
	const kind =
		t.kind === "slack" ? (t.thread ? "Slack thread" : (SLACK_KIND[t.channel[0]] ?? "Slack"))
		: t.kind === "feishu" ? "飞书"
		: t.kind === "github" ? "GitHub PR"
		: t.kind === "ado" ? "ADO PR"
		: JIRA.test(raw.trim()) ? "Jira"
		: /\/_workitems\/edit\/\d+/.test(raw) ? "ADO 工作项"
		: link ? "链接" : "标识";
	const e: WatchEntry = { kind, text: link ? linkText(link, names) : raw.trim(), href: link, observed: observed(raw, src), ...(t.kind === "slack" && t.thread ? { thread: t.thread } : {}) };
	if (e.observed) {
		if (plan && !inPlan(t, plan)) e.why = "接收清单（state/watch.json）里还没有它：主会话开着调度器模式时会重写清单";
	} else if (t.kind === "slack") e.why = "本机没配 Slack 接收";
	else if (t.kind === "feishu") e.why = "本机没配飞书接收";
	else if (t.kind === "ado") e.why = src.ado ? `ADO 接收只读 ${src.ado} 组织的 PR` : "本机没配 ADO 接收";
	else if (link) e.why = `${kind === "链接" ? "这类链接" : `${kind} `}没有接收程序，只能靠负责 agent 自己去看`;
	else e.why = "不是链接：只用来把别处进来的消息归到这个任务";
	return e;
}

// 从文件尾读 n 条符合条件的行（跳过最新的 skip 条），从旧到新；more = 前面还有
export function tailLines(file: string, n: number, skip = 0, include?: (line: string) => boolean): { lines: string[]; more: boolean } {
	let fd: number;
	try {
		fd = openSync(file, "r");
	} catch {
		return { lines: [], more: false };
	}
	try {
		const want = n + skip;
		let pos = fstatSync(fd).size;
		let buf = Buffer.alloc(0);
		let lines: string[] = [];
		while (pos > 0) {
			const len = Math.min(65536, pos);
			pos -= len;
			const chunk = Buffer.alloc(len);
			readSync(fd, chunk, 0, len, pos);
			buf = Buffer.concat([chunk, buf]);
			// 读到的块不一定从行首开始：前一个字节不是换行，第一段就是半行，丢掉
			let start = 0;
			if (pos > 0) {
				const prev = Buffer.alloc(1);
				readSync(fd, prev, 0, 1, pos - 1);
				if (prev[0] !== 10) start = buf.indexOf(10) + 1 || buf.length;
			}
			lines = buf.subarray(start).toString("utf8").split("\n").filter(l => l.trim() && (!include || include(l)));
			if (lines.length > want) break;
		}
		const end = Math.max(0, lines.length - skip);
		return { lines: lines.slice(Math.max(0, end - n), end), more: end > n || pos > 0 };
	} finally {
		closeSync(fd);
	}
}

function isTriageEvent(line: string): boolean {
	try {
		const r = JSON.parse(line);
		return !!r && r.kind !== "triage_run" && r.kind !== "triage_batch";
	} catch {
		return false;
	}
}

// 分拣记录：drop = 丢掉（只记在这里）；task = 记进任务（lines/<任务>/inbox.jsonl，不叫醒谁）；wake = 叫醒主会话。旧记录里还有 irrelevant/relevant/unsure
export type TriageCategory = "drop" | "task" | "wake" | "irrelevant" | "unsure" | "relevant" | "unsorted";
export interface TriageRow { at: string; category: TriageCategory; task?: string; who: string; where: string; summary: string; reason: string; href?: string; link?: string }
const CATEGORIES: Record<string, true> = { drop: true, wake: true, irrelevant: true, unsure: true, relevant: true, task: true, unsorted: true };
// records：triage.jsonl 的行（已解析），从旧到新；返回新的在前
export function triageRows(records: Array<Record<string, unknown>>, names: ReadonlyMap<string, string> = new Map()): TriageRow[] {
	const out: TriageRow[] = [];
	for (const r of records) {
		const str = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
		const href = str("link") ? cleanLink(str("link")) : undefined;
		out.push({
			at: str("at"),
			category: (CATEGORIES[str("category")] ? str("category") : "unsure") as TriageCategory,
			...(str("task") ? { task: str("task") } : {}),
			who: str("who"),
			where: str("where"),
			summary: clip(scrubText(str("summary")), 240),
			reason: clip(scrubText(str("reason")), 200),
			...(href ? { href, link: linkText(href, names) } : {}),
		});
	}
	return out.reverse();
}
export const TRIAGE_PAGE = 100;
const TRIAGE_SCAN = 600; // 任务页「分拣器认为可能归它」从这么多条里找
const CLAIMED_SCAN = 300;
const INBOX_SCAN = 600; // 某项「最近一条」从最近这么多条收件里找
const TASK_RECENT = 10;

// 已送达消息的原文和 note（inbox/claimed/ 下最新一批），按链接找
function claimedByLink(dir: string): Map<string, { text?: string; note?: string }> {
	const out = new Map<string, { text?: string; note?: string }>();
	let names: string[];
	try {
		names = readdirSync(dir).filter(n => n.endsWith(".json")).sort().slice(-CLAIMED_SCAN);
	} catch {
		return out;
	}
	for (const n of names) {
		try {
			const m = JSON.parse(readFileSync(join(dir, n), "utf8"));
			if (typeof m.link === "string") out.set(m.link, { text: typeof m.text === "string" ? m.text : undefined, note: typeof m.note === "string" ? m.note : undefined });
		} catch {}
	}
	return out;
}

export interface Monitors {
	now: string;
	late: number;
	sources: Sources;
	planAt?: string;
	health: Array<Health & { key: string; state: HealthState }>;
	tasks: Record<string, { watch: WatchEntry[]; inbox: Received[]; triage: TriageRow[] }>;
	triage: { rows: TriageRow[]; more: boolean };
}
export function buildMonitors(events: Ev[], tasks: Array<{ name: string; watch: string[] }>, root: string = HOME, now: number = Date.now(), src: Sources = sources(join(root, "config.json"))): Monitors {
	const state = join(root, "state");
	let plan: WatchPlan | undefined;
	let planAt: string | undefined;
	try {
		const f = join(state, "watch.json");
		plan = JSON.parse(readFileSync(f, "utf8"));
		planAt = statSync(f).mtime.toISOString();
	} catch {}
	const inbox = events.filter(e => e.kind === "inbox");
	const scan = tailLines(join(state, "triage.jsonl"), TRIAGE_SCAN, 0, isTriageEvent);
	const triageRaw = parse(scan.lines) as Array<Record<string, unknown>>;
	const names = channelNames([...inbox, ...triageRaw]);
	const triageAll = triageRows(triageRaw, names);
	// 一条收件的一句摘要：分拣摘要（一句话）优先，其次已送达消息的原文、note
	const summaries = new Map<string, string>();
	for (const [link, m] of claimedByLink(join(root, "inbox/claimed"))) {
		const s = (m.text ?? "").replace(/\s+/g, " ").trim() || m.note;
		if (s) summaries.set(link, clip(scrubText(s), 140));
	}
	for (const r of triageRaw) if (typeof r.link === "string" && typeof r.summary === "string" && r.summary) summaries.set(r.link, clip(scrubText(r.summary), 140));
	const received = (e: Ev): Received => {
		const raw = typeof e.link === "string" ? e.link : "";
		const href = raw ? cleanLink(raw) : undefined;
		const text = summaries.get(raw);
		return { at: e.ts, who: String(e.who ?? ""), where: String(e.where ?? ""), ...(text ? { text } : {}), ...(href ? { href, link: linkText(href, names) } : {}), ...(e.line ? { task: e.line } : {}) };
	};
	const recentInbox = inbox.slice(-INBOX_SCAN).reverse();
	const out: Monitors["tasks"] = {};
	for (const t of tasks) {
		const watch = t.watch.map(w => {
			const e = watchEntry(w, src, plan, names);
			const hit = recentInbox.find(m => matchTask({ link: typeof m.link === "string" ? m.link : undefined, where: String(m.where ?? "") }, [{ name: t.name, watch: [w] }]).task);
			return hit ? { ...e, last: received(hit) } : e;
		});
		// 排序：清单还没下发的（该盯却没盯上）在前，其次没程序盯、要负责 agent 自己看的，正常在盯的最后
		const rank = (w: WatchEntry) => (w.observed ? (w.why ? 0 : 2) : 1);
		watch.sort((a, b) => rank(a) - rank(b));
		out[t.name] = {
			watch,
			inbox: recentInbox.filter(m => m.line === t.name).slice(0, TASK_RECENT).map(received),
			triage: triageAll.filter(r => r.task === t.name).slice(0, TASK_RECENT),
		};
	}
	const health = [...readHealth(join(state, "health"))].map(([key, h]) => ({ ...h, ...(h.error ? { error: clip(scrubText(h.error), 300) } : {}), key, state: healthState(key, h, now) }));
	return { now: new Date(now).toISOString(), late: LATE, sources: src, planAt, health, tasks: out, triage: { rows: triageAll.slice(0, TRIAGE_PAGE), more: triageAll.length > TRIAGE_PAGE || scan.more } };
}

// 分拣记录往前翻：/triage.json?skip=100
export function triagePage(skip: number, root: string = HOME): { rows: TriageRow[]; more: boolean } {
	const { lines, more } = tailLines(join(root, "state/triage.jsonl"), TRIAGE_PAGE, Math.max(0, Math.floor(skip) || 0), isTriageEvent);
	const records = parse(lines) as Array<Record<string, unknown>>;
	return { rows: triageRows(records, channelNames(records)), more };
}

// 服务启动时记下实际加载的版本；轮询仍读磁盘上的内容，替换同大小的文件也能发现。
function codeStamp(): string {
	const h = new Bun.CryptoHasher("sha1");
	const src = readdirSync(join(PLUGIN_ROOT, "src")).filter(n => n.endsWith(".ts") && !n.endsWith(".test.ts")).sort();
	for (const path of [...src.map(n => `src/${n}`), "scripts/board.ts"]) {
		h.update(`\0${path}\0`);
		try {
			h.update(readFileSync(join(PLUGIN_ROOT, path)));
		} catch {} // 更新时文件可能刚被移走，下次请求会重新读
	}
	return h.digest("hex");
}
const LOADED_CODE = codeStamp();

// 页面轮询的版本号：任务表、任务材料，加上接收程序健康、分拣记录、接收清单、收件、PR 状态、配置，任一变了就重画
export function versionStamp(root: string = HOME): string {
	const h = new Bun.CryptoHasher("sha1");
	const stamp = (p: string) => {
		const st = statSync(p, { throwIfNoEntry: false });
		h.update(`${p}:${st ? `${st.size}:${st.mtimeMs}` : "-"}\n`);
	};
	for (const p of ["tasks/events.jsonl", "state/triage.jsonl", "state/watch.json", "state/pr.json", "inbox/claimed", "config.json"]) stamp(join(root, p));
	try {
		for (const n of readdirSync(join(root, "state/health")).sort()) stamp(join(root, "state/health", n));
	} catch {}
	h.update(linesStamp(join(root, "lines")));
	h.update(codeStamp());
	return h.digest("hex").slice(0, 16);
}

const STATIC = join(import.meta.dir, "board");
// 页面用到的第三方文件（mermaid）随仓库放在 board/vendor/，断网也能开；只认这个目录下的一层文件名
const VENDOR_FILE = /^[\w.\-]+\.(js|css|woff2)$/;
export function vendorPath(name: string, root: string = join(STATIC, "vendor")): string | undefined {
	if (!VENDOR_FILE.test(name) || name.startsWith(".") || name.includes("..")) return undefined;
	const f = join(root, name);
	return existsSync(f) ? f : undefined;
}
const FILES: Record<string, string> = { "/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/preview": "preview.html", "/preview.js": "preview.js", "/style.css": "style.css" };
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", woff2: "font/woff2" };

// 看板的路由：常驻服务（sources/service.ts）和单独运行共用。不认识的路径返回 undefined
export function boardResponse(req: Request): Response | undefined {
	const path = new URL(req.url).pathname;
	// 页面轮询它：任务表、任务材料、接收程序健康、分拣记录等一变就重画
	if (path === "/version") return new Response(versionStamp(), { headers: { "cache-control": "no-store" } });
	if (path === "/data.json") {
		const lines = existsSync(EVENTS) ? readFileSync(EVENTS, "utf8").split("\n") : [];
		const board = buildBoard(lines, today(), settings(false).outputs_since);
		return Response.json({ ...board, stale: codeStamp() !== LOADED_CODE, monitors: buildMonitors(parse(lines), board.tasks.filter(t => t.live)) }, { headers: { "cache-control": "no-store" } });
	}
	if (path === "/cost.json") {
		const lines = existsSync(EVENTS) ? readFileSync(EVENTS, "utf8").split("\n") : [];
		return Response.json(buildCostOverview(parse(lines) as Ev[]), { headers: { "cache-control": "no-store" } });
	}
	if (path === "/triage.json") return Response.json(triagePage(Number(new URL(req.url).searchParams.get("skip"))), { headers: { "cache-control": "no-store" } });
	if (path === "/file") {
		const q = new URL(req.url).searchParams;
		const rel = q.get("path") ?? "";
		return q.has("meta") ? fileMetadata(rel) : fileResponse(rel, q.has("download"));
	}
	if (path.startsWith("/vendor/")) {
		const f = vendorPath(path.slice("/vendor/".length));
		if (!f) return new Response("not found", { status: 404 });
		return new Response(readFileSync(f), { headers: { "content-type": TYPES[f.split(".").pop() as string], "cache-control": "max-age=3600" } });
	}
	const file = FILES[path];
	if (!file) return undefined;
	return new Response(readFileSync(join(STATIC, file)), { headers: { "content-type": TYPES[file.split(".").pop() as string], "cache-control": "no-store" } });
}

// 开发时单独跑；平时看板挂在常驻服务里
if (import.meta.main) {
	const port = Number(process.argv[2] ?? 8768);
	const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: req => boardResponse(req) ?? new Response("not found", { status: 404 }) });
	console.log(`任务看板：http://${server.hostname}:${server.port}/ （数据 ${EVENTS}）`);
}
