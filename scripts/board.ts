// 任务表的只读看板：每次请求从 tasks/events.jsonl 现折叠出 JSON，页面在 scripts/board/ 里渲染。
// 用法：bun scripts/board.ts [端口]，默认 127.0.0.1:8768。只读，不写数据目录。
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type AskOption, EVENTS, type Ev, GENERAL, type Item, type Review, type State, TIDY_KINDS, type Task, foldEvents, isDone, openTasks, pendingByTask, stateOf, tidyItems, today, waitingOn } from "../src/table";
import { HOME } from "../src/paths";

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

// 照固定状态分类（state 优先，旧数据认 status 开头）；认不出的旧写法按字面粗分，分不出的算进行中（这些会列进「需要整理」）
export type Kind = "you" | "blocked" | "waiting" | "review" | "active" | "parked" | "done" | "cancelled" | "notours";
const KIND_OF_STATE: Record<State, Kind> = { 进行中: "active", 等你: "you", 等别人: "waiting", 卡住: "blocked", 待审查: "review", 搁置: "parked", 完成: "done", 取消: "cancelled", 不归我们: "notours" };
export const isClosedKind = (k: Kind) => k === "done" || k === "cancelled" || k === "notours";
export function kindOf(status: string, state?: string): Kind {
	const st = stateOf(status, state);
	if (st) return KIND_OF_STATE[st];
	const s = status.trim();
	if (/^cancelled/i.test(s)) return "cancelled";
	if (isDone(s)) return "done";
	if (/blocked/i.test(s)) return "blocked";
	if (/要用户定|待你|等 ?Parker/i.test(s)) return "you";
	if (/待验收|做完|审查/.test(s)) return "review";
	if (/等待|waiting/i.test(s)) return "waiting";
	return "active";
}

const TIMELINE_KINDS: Record<string, true> = { task: true, item: true, decision: true, review: true, ask: true, ask_close: true, action: true, correction: true, inbox: true, unrecorded: true };
const TIMELINE_MAX = 60;
const ACTIONS_MAX = 30;
const HISTORY_MAX = 50;

const reviewOf = (r?: Review) => (r ? { verdict: r.verdict, by: r.by, at: r.at, evidence: r.evidence, findings: r.findings } : undefined);
export interface BoardItem { id: string; title: string; status: string; state?: string; kind: Kind; waitingOn: string; next?: string; chase?: string; pr?: string; source?: string; artifacts: Artifact[]; by?: string; updated: string; review?: Review }
// 事项的产物：artifacts 字段挂的，加上旧事项 source、next 里写到的数据目录文件（兼容旧写法，和挂的合成同一份，不另开入口）。
// path 有值 = 看板能打开的任务材料；url = 外链；都没有 = 只显示原文（文件已不在或不在任务材料里）
export interface Artifact { ref: string; name: string; path?: string; url?: string; legacy?: boolean }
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
const itemOf = (i: Item): BoardItem => ({ artifacts: artifactsOf(i), id: i.id, title: i.title, status: i.status, state: i.state, kind: kindOf(i.status, i.state), waitingOn: waitingOn(i), next: i.next, chase: i.chase, pr: i.pr, source: i.source, by: i.by, updated: i.updated, review: reviewOf(i.review) });
// 提问：open 未答；closed 已答或撤回（by=operator 是 Parker 答的）。item 是提问登记时指明的对应事项
export interface BoardAsk { n: number; line: string; text: string; opened: string; state: "open" | "closed"; item?: string; itemTitle?: string; closed?: string; outcome?: string; by?: string; detail?: string; background?: string; options?: AskOption[]; recommend?: string; why?: string }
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

export function buildBoard(lines: string[], day: string = today()) {
	const l = foldEvents(lines);
	const events = parse(lines);
	const last = new Map<string, string>(); // 任务 → 最后一次有事件的时间
	for (const e of events) if (e.line) last.set(e.line, e.ts);

	// 提问全记录（含已关闭）：关了的也要能在任务里找到，带答复和对应事项
	const askLog = new Map<number, BoardAsk>();
	for (const e of events) {
		const n = Number(e.n);
		if (e.kind === "ask" && e.line) {
			const a = l.asks.get(n);
			const fields = a && a.line === e.line ? { background: a.background, options: a.options, recommend: a.recommend, why: a.why } : {};
			askLog.set(n, { n, line: e.line, text: String(e.text ?? ""), opened: e.ts, state: "open", ...(typeof e.item === "string" && e.item ? { item: e.item } : {}), ...fields });
		}
		else if (e.kind === "ask_close" && askLog.has(n)) Object.assign(askLog.get(n) as BoardAsk, { state: "closed", closed: e.ts, outcome: String(e.outcome ?? ""), by: String(e.by ?? "") });
	}
	for (const a of askLog.values()) {
		const it = a.item ? l.items.get(a.line)?.get(a.item) : undefined;
		if (it) a.itemTitle = it.title;
	}
	const allAsks = [...askLog.values()];

	const taskOf = (t: Task) => {
		const items = [...(l.items.get(t.name)?.values() ?? [])].map(itemOf);
		const open = items.filter(i => !isClosedKind(i.kind));
		const counts: Record<string, number> = {};
		for (const i of items) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
		const history: Record<string, Ev[]> = {};
		for (const e of events) if (e.kind === "item" && e.line === t.name) (history[String(e.id)] ??= []).push(e);
		for (const id in history) history[id] = history[id].slice(-HISTORY_MAX).reverse();
		const tidy = tidyItems(l, t.name, day).map(x => ({ ...itemOf(x.item), task: t.name, tidyKind: x.kind, tidyLabel: TIDY_KINDS[x.kind], reasons: x.reasons, fix: x.fix }));
		const missed = l.unrecorded.get(t.name);
		return {
			name: t.name,
			title: t.title,
			agent: t.agent,
			goal: t.goal,
			doneWhen: t.doneWhen,
			status: t.status || "进行中",
			watch: t.watch,
			review: reviewOf(t.review),
			items,
			counts,
			progress: { done: counts.done ?? 0, closed: items.length - open.length, total: items.length },
			chaseDue: open.filter(i => i.chase && i.chase <= day).length,
			updated: last.get(t.name) ?? "",
			asks: [...l.asks.values()].filter(a => a.line === t.name).map(a => a.n),
			askLog: allAsks.filter(a => a.line === t.name).sort((a, b) => b.n - a.n).map(a => ({ ...a, detail: askDetail(a.line, a.n) })),
			decisions: l.decisions.filter(d => d.line === t.name).map(d => ({ date: String(d.date ?? d.ts.slice(0, 10)), text: String(d.text ?? "") })),
			timeline: events.filter(e => e.line === t.name && TIMELINE_KINDS[e.kind]).slice(-TIMELINE_MAX).reverse(),
			history,
			tidy,
			files: taskFiles(t.name, items),
			links: items.flatMap(i => i.artifacts.filter(a => a.url).map(a => ({ ...a, item: i.id }))),
			closed: isDone(t.status),
			daily: t.name === GENERAL,
			unrecorded: missed ? { at: missed.ts, agent: String(missed.agent ?? ""), handback: String(missed.handback ?? "") } : undefined,
		};
	};

	const general = l.tasks.get(GENERAL);
	const generalOpen = general && [...(l.items.get(GENERAL)?.values() ?? [])].some(i => !isDone(i.status));
	const tasks = [...openTasks(l), ...(generalOpen ? [general] : [])].map(taskOf).sort((a, b) => b.updated.localeCompare(a.updated));
	const openItems = tasks.flatMap(t => t.items.filter(i => !isClosedKind(i.kind)).map(i => ({ ...i, task: t.name })));
	const count = (k: Kind) => openItems.filter(i => i.kind === k).length;
	// 总览卡片「x 个任务的 x 个事项」：每张卡的事项数和它们分属的任务数，客户端直接用，不再自己数
	const cardOf = (list: Array<{ task?: string; line?: string }>) => ({ tasks: new Set(list.map(i => i.task ?? i.line)).size, items: list.length });

	const archive = [...l.tasks.values()].filter(t => (t.name === GENERAL ? !generalOpen && !!l.items.get(GENERAL)?.size : isDone(t.status))).map(taskOf).sort((a, b) => b.updated.localeCompare(a.updated));

	return {
		generated: new Date().toISOString(),
		today: day,
		summary: {
			tasks: tasks.filter(t => t.name !== GENERAL).length,
			items: openItems.length,
			you: count("you"),
			blocked: count("blocked"),
			waiting: count("waiting"),
			review: count("review"),
			chaseDue: openItems.filter(i => i.chase && i.chase <= day).length,
			asks: l.asks.size,
			cards: {
				ask: cardOf([...l.asks.values()]),
				you: cardOf(openItems.filter(i => i.kind === "you")),
				blocked: cardOf(openItems.filter(i => i.kind === "blocked")),
				chase: cardOf(openItems.filter(i => i.chase && i.chase <= day)),
				done: cardOf([...tasks, ...archive].flatMap(t => t.items.filter(i => isClosedKind(i.kind)).map(i => ({ task: t.name })))),
			},
		},
		asks: [...l.asks.values()].sort((a, b) => a.n - b.n).map(a => ({ ...(askLog.get(a.n) ?? { ...a, state: "open" as const }), detail: askDetail(a.line, a.n) })),
		// 待定栏：和 omp 输入框上方的卡片同源（pendingByTask），按任务合并
		pending: pendingByTask(l).map(g => ({ ...g, asks: g.asks.map(a => ({ ...(askLog.get(a.n) ?? { ...a, state: "open" as const }), detail: askDetail(a.line, a.n) })) })),
		answered: allAsks.filter(a => a.state === "closed").sort((a, b) => (b.closed ?? "").localeCompare(a.closed ?? "")).slice(0, RECENT_ASKS),
		attention: openItems.filter(i => i.kind === "you" || i.kind === "blocked" || (i.chase && i.chase <= day)),
		tidy: tasks.flatMap(t => t.tidy),
		tasks,
		// 已完成、已取消的任务整份带上：总览「已完成」卡片从这里进，详情页和进行中的任务同一个
		archive,
		closed: [...l.tasks.values()].filter(t => t.name !== GENERAL && isDone(t.status)).map(t => ({ name: t.name, title: t.title, status: t.status, updated: last.get(t.name) ?? "" })).sort((a, b) => b.updated.localeCompare(a.updated)),
		actions: l.actions.filter(a => a.kind === "action").slice(-ACTIONS_MAX).reverse(),
	};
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
	// 页面轮询它：任务表或任务材料（新增、改名、删除、改内容）一变就重画
	if (path === "/version") return new Response(`${existsSync(EVENTS) ? statSync(EVENTS).mtimeMs : 0}-${linesStamp()}`, { headers: { "cache-control": "no-store" } });
	if (path === "/data.json") {
		const lines = existsSync(EVENTS) ? readFileSync(EVENTS, "utf8").split("\n") : [];
		return Response.json(buildBoard(lines), { headers: { "cache-control": "no-store" } });
	}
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
