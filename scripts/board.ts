// 任务表的只读看板：每次请求从 tasks/events.jsonl 现折叠出 JSON，页面在 scripts/board/ 里渲染。
// 用法：bun scripts/board.ts [端口]，默认 127.0.0.1:8768。只读，不写数据目录。
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AskOption, EVENTS, type Ev, GENERAL, type Item, type Review, type State, TIDY_KINDS, type Task, foldEvents, isDone, openTasks, pendingByTask, stateOf, tidyItems, today, waitingOn } from "../src/table";
import { HOME } from "../src/paths";

// 提问的白话说明：<数据目录>/lines/<任务>/asks/<编号>.md，负责 agent 写给 Parker 看；没有就只显示问题本身
const LINES = join(HOME, "lines");
export const askDetail = (line: string, n: number, root: string = LINES): string | undefined => {
	const f = join(root, line, "asks", `${n}.md`);
	return existsSync(f) ? readFileSync(f, "utf8") : undefined;
};
// 说明里链到的任务材料：只认 lines/<任务>/ 下一层的 .md，防止读到别处
const SAFE = /^[\w.\-\u4e00-\u9fff]+$/;
export function docPath(task: string, file: string, root: string = LINES): string | undefined {
	if (!SAFE.test(task) || !SAFE.test(file) || !file.endsWith(".md") || task.startsWith(".") || file.startsWith(".")) return undefined;
	const f = join(root, task, file);
	return existsSync(f) ? f : undefined;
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
export interface BoardItem { id: string; title: string; status: string; state?: string; kind: Kind; waitingOn: string; next?: string; chase?: string; pr?: string; source?: string; by?: string; updated: string; review?: Review }
const itemOf = (i: Item): BoardItem => ({ id: i.id, title: i.title, status: i.status, state: i.state, kind: kindOf(i.status, i.state), waitingOn: waitingOn(i), next: i.next, chase: i.chase, pr: i.pr, source: i.source, by: i.by, updated: i.updated, review: reviewOf(i.review) });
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
			unrecorded: missed ? { at: missed.ts, agent: String(missed.agent ?? ""), handback: String(missed.handback ?? "") } : undefined,
		};
	};

	const general = l.tasks.get(GENERAL);
	const generalOpen = general && [...(l.items.get(GENERAL)?.values() ?? [])].some(i => !isDone(i.status));
	const tasks = [...openTasks(l), ...(generalOpen ? [general] : [])].map(taskOf).sort((a, b) => b.updated.localeCompare(a.updated));
	const openItems = tasks.flatMap(t => t.items.filter(i => !isClosedKind(i.kind)).map(i => ({ ...i, task: t.name })));
	const count = (k: Kind) => openItems.filter(i => i.kind === k).length;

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
		},
		asks: [...l.asks.values()].sort((a, b) => a.n - b.n).map(a => ({ ...(askLog.get(a.n) ?? { ...a, state: "open" as const }), detail: askDetail(a.line, a.n) })),
		// 待定栏：和 omp 输入框上方的卡片同源（pendingByTask），按任务合并
		pending: pendingByTask(l).map(g => ({ ...g, asks: g.asks.map(a => ({ ...(askLog.get(a.n) ?? { ...a, state: "open" as const }), detail: askDetail(a.line, a.n) })) })),
		answered: allAsks.filter(a => a.state === "closed").sort((a, b) => (b.closed ?? "").localeCompare(a.closed ?? "")).slice(0, RECENT_ASKS),
		attention: openItems.filter(i => i.kind === "you" || i.kind === "blocked" || (i.chase && i.chase <= day)),
		tidy: tasks.flatMap(t => t.tidy),
		tasks,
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
const FILES: Record<string, string> = { "/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/style.css": "style.css" };
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", woff2: "font/woff2" };

// 看板的路由：常驻服务（sources/service.ts）和单独运行共用。不认识的路径返回 undefined
export function boardResponse(req: Request): Response | undefined {
	const path = new URL(req.url).pathname;
	if (path === "/version") return new Response(existsSync(EVENTS) ? String(statSync(EVENTS).mtimeMs) : "0", { headers: { "cache-control": "no-store" } }); // 页面轮询它，任务表一变就重画
	if (path === "/data.json") {
		const lines = existsSync(EVENTS) ? readFileSync(EVENTS, "utf8").split("\n") : [];
		return Response.json(buildBoard(lines), { headers: { "cache-control": "no-store" } });
	}
	if (path === "/doc") {
		const q = new URL(req.url).searchParams;
		const f = docPath(q.get("task") ?? "", q.get("file") ?? "");
		if (!f) return new Response("not found", { status: 404 });
		return new Response(readFileSync(f), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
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
