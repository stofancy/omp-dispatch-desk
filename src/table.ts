// 任务表：全局一份只追加的事件日志 tasks/events.jsonl。所有状态都从事件折叠出来。
// 事件里的字段名 line 就是任务名（沿用旧数据的字段名）。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ERRLOG, TASKS } from "./paths";

export const GENERAL = "日常"; // 不属于任何任务的事

export type Ev = { ts: string; sid: string; kind: string; line?: string; [k: string]: unknown };
export interface Review { verdict: "pass" | "fail"; by: string; at: string; evidence: string; findings: string; report?: string; reportHash?: string } // report/reportHash：审查通过时登记的汇报文件和它当时内容的哈希
export const OUTPUT_KINDS = ["文档", "PR", "消息", "结论"] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
export interface Output { kind: OutputKind; title: string; ref?: string }
export interface OutputChange { add?: Output[]; remove?: string[] }
// 事项的固定状态；status 是可选的补充说明，写成「状态（说明）」。搁置 = 有意放着、不在等谁；不归我们 = 别人在跟，我们不做（关闭，不用审查）
export const STATES = ["进行中", "等你", "等别人", "卡住", "待审查", "搁置", "完成", "取消", "不归我们"] as const;
export type State = (typeof STATES)[number];
export interface Item { line: string; id: string; title: string; status: string; state?: string; waiting_on?: string; waiting_who?: string[]; after?: string[]; next?: string; chase?: string; pr?: string; source?: string; artifacts?: string[]; by?: string; updated: string; review?: Review; report?: string; reportAt?: string; contract?: string; reviews?: Record<string, Review> } // reportAt：登记汇报文件的时间；contract：这个事项的合同，审查只对它判；reviews：每个审查者最近一次的结论
// 提问的结构化字段：背景（读者不看会话也懂）、选项（每项带后果）、推荐和理由。旧数据没有，只有问题本身
export interface AskOption { option: string; consequence: string }
export interface Ask { n: number; line: string; text: string; opened: string; item?: string; background?: string; options?: AskOption[]; recommend?: string; why?: string; watchPending?: { task: string; entries: string[] }; report?: string; send?: Send } // report：这件事的汇报文件（开头是「要你定」块）；send：发件箱里的一件
export interface Send { to: string; as: string; path: string; hash: string; check: "pass" | "unfixed" | "none" | "dictated"; unfixed?: number; changes?: string; class?: string }
export interface Correction extends Ask { rule?: string; ask?: number } // ask：规则提议登记成的那个提问的编号
export interface Task {
	name: string;
	recorded: boolean; // 有 task 事件；false = 只有事项的旧任务
	title: string;
	agent: string; // 负责 agent 的名字：主会话用这个名字派出子代理，之后用 agent://<名字> 找它
	goal: string;
	doneWhen: string;
	status: string; // 空 = 进行中
	watch: string[]; // 要盯的外部输入：链接或标识
	outputs: Output[];
	after: string[];
	closedAt?: string;
	reopens?: number;
	review?: Review; // 最近一次审查的结论：只显示，不拦记完成
	reviews?: Record<string, Review>; // 每个审查者最近一次的结论：并行审查互不覆盖
	report?: string; // 负责 agent 登记的汇报文件（整个任务的）：登记后程序在会话里报一行，标未核对
	reportAt?: string; // 登记汇报文件的时间
}
export interface Table {
	tasks: Map<string, Task>;
	items: Map<string, Map<string, Item>>; // 任务 → 事项号 → 事项
	asks: Map<number, Ask>; // 待用户决定
	answered: Map<string, string>; // 任务/事项 → 用户答掉指向它的提问的最近时间
	lastAsk: number; // 编号只增不复用：迟到的「1 做」不会落到别的问题上
	corrections: Map<number, Correction>; // 用户的纠正，还没决定要不要写成规则
	lastCorrection: number;
	decisions: Ev[];
	actions: Ev[];
	lastInput?: string; // 用户最近一次发话的时间
	lastInputSid?: string; // 那次发话所在的会话：开着几个会话时，外部消息只交给它
	lastReply?: string; // 最近一次给用户最终回复的时间：「离开多久」从发话和回复里较晚的那个算
	decidedBlocks: Map<string, { ts: string; n?: number; text: string }>; // 拍过板的「要你定」块哈希 → 那次决定
	decidedBodies: Map<string, { blockHash: string; bodyHash: string }>; // 汇报文件 → 最近一次拍板时块和正文的哈希
	releases: Map<number, { at: string; hash: string }>; // 发件箱编号 → 用户放行时终稿的哈希
	classReleases: Map<string, { at: string; to: string }>; // 「任务\0类别」→ 用户整类预先放行的时间和那一类的发送目标（定时简报、每日刷新）
	reportsRead: Map<string, string>; // 汇报文件 → 用户在面板里看过时内容的哈希
	notified: Map<string, string>; // 待定或汇报的键 → 程序在会话里报过一行时的内容哈希：同一版只报一次
	sent: Set<number>; // 发件箱里按目标对上了一次外发回执的编号（只对了目标，没核对内容）
	sends: Map<number, { line: string; send: Send }>; // 发件箱登记过的每一件（提问关了也留着：放行、发出要对账）
	unreleased: Ev[]; // 回执对上了发件箱里还没放行的那件：抢先发了，马上报给用户
	unmatched: Ev[]; // 回执没有标识或对不上发件箱任何一件：要人看一眼，不算没放行
	noticeFrom?: string; // 程序从这时起在会话里报新汇报；之前登记的汇报不补报
	reviewRuns: Map<string, { streak: number; fresh: boolean }>; // 「任务/事项」→ 同一类阻断连续不通过的轮数；通过、改合同后清掉
	unrecorded: Map<string, Ev>; // 任务 → 负责 agent 交回了却没记任务表的那一次；之后这个任务有事项更新就清掉
}

export const localDay = (date: string | Date) => (typeof date === "string" ? new Date(date) : date).toLocaleDateString("sv-SE");
export const today = () => localDay(new Date()); // YYYY-MM-DD，本地时区
export const isDone = (s: string) => /^(完成|done|closed|已完成|取消|cancelled|merged|不归我们)/i.test(s.trim());
// 记成这些状态要先有通过的审查；「取消」「不归我们」不用
export const isFinished = (s: string) => isDone(s) && !/^(取消|cancelled|不归我们)/i.test(s.trim());

// 事项现在是哪个固定状态：结构化 state 优先；只有 status 的旧数据认开头的固定写法。认不出返回 undefined
export function stateOf(status: string, state?: string): State | undefined {
	if (state && (STATES as readonly string[]).includes(state)) return state as State;
	const s = status.trim();
	return STATES.find(x => s.startsWith(x));
}
// 等谁（不归我们：谁在跟）：waiting_on，旧数据从「等别人（某某）」的括号里取
export const waitingOn = (i: { status: string; waiting_on?: string }) => i.waiting_on || /^(?:等别人|不归我们)（([^）]+)）/.exec(i.status)?.[1] || "";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HINT = `Fixed states: ${STATES.join(" / ")}. Pass state; put any note in status as 「状态（说明）」, e.g. state="搁置" status="搁置（等 #369 合并）". 搁置 = parked on purpose, not waiting on anyone (低优先级 → 搁置); 不归我们 = someone else owns it, say who in waiting_on; 审查通过/知会 → 完成; 待验收 → 待审查.`;
// 记事项时的校验（tasktable_update）：状态只收固定写法，只给 status 时从开头认出 state 一并记下；两个都给时 status 要以 state 开头；
// 等别人要写等谁的名字、回复来源和催办日期；不归我们要写谁在跟。
// 旧事项括号里的回复来源仍可用；chase 为空表示清掉，但等别人不能清。
// 返回要覆盖记下的字段，或给模型看的错误（英文，带正确写法）
export type ItemFix = { state?: State; waiting_on?: string; waiting_who?: string[]; chase?: string; error?: string };
export function checkItemState(p: { state?: string; status?: string; waiting_on?: string; waiting_who?: string[]; chase?: string }, old?: Item): ItemFix {
	const out: ItemFix = {};
	if (p.chase !== undefined) {
		out.chase = p.chase.trim();
		if (out.chase && !DATE.test(out.chase)) return { error: `chase must be a date YYYY-MM-DD (or "" to clear it), got "${p.chase}"` };
	}
	let state: State | undefined;
	if (p.state !== undefined || p.status !== undefined) {
		if (p.state !== undefined && p.status !== undefined && !p.status.trim().startsWith(p.state)) return { error: `status "${p.status}" must start with state "${p.state}", e.g. status="${p.state}（说明）". ${HINT}` };
		state = stateOf(p.status ?? "", p.state);
		if (!state) return { error: `status "${p.status}" does not start with a fixed state. ${HINT}` };
		out.state = state;
	} else if (old) state = stateOf(old.status, old.state);
	if (p.waiting_who !== undefined) {
		if (state !== "等别人") return { error: "waiting_who is only for state 等别人" };
		out.waiting_who = strings(p.waiting_who);
	}
	if ((out.state || out.chase !== undefined || p.waiting_on !== undefined || out.waiting_who !== undefined) && (state === "等别人" || state === "不归我们")) {
		const who = p.waiting_on !== undefined ? p.waiting_on.trim() : (p.status ? waitingOn({ status: p.status }) : "") || (old ? waitingOn(old).trim() : "");
		if (!who) return { error: `state ${state} needs waiting_on: ${state === "等别人" ? "who, and where the reply will come from" : 'who owns it now, e.g. waiting_on="Andy 和 Booking.com 在跟"'}. ${HINT}` };
		out.waiting_on = who;
		if (state === "等别人" && !(out.chase ?? old?.chase?.trim())) return { error: "state 等别人 needs chase: a YYYY-MM-DD date to check again (it cannot be cleared while waiting)" };
	}
	const wasWaiting = !!old && stateOf(old.status, old.state) === "等别人";
	const needWho = state === "等别人" && (!wasWaiting || p.waiting_who !== undefined);
	if (needWho && !(out.waiting_who ?? old?.waiting_who)?.length) return { error: 'state 等别人 needs waiting_who: the names of the people you are waiting for, e.g. waiting_who=["Bo"]' };
	return out;
}

// 需要整理：只收要负责 agent 动手补的三类，每条带怎么处理。等你、催办已过各在看板的「等我」「今天该催」里，不重复列
export type TidyKind = "badState" | "waitingGap" | "idle";
export const TIDY_KINDS: Record<TidyKind, string> = { badState: "状态写法不规范", waitingGap: "等别人缺催办日期或等谁", idle: "进行中没动静" };
export interface Tidy { item: Item; kind: TidyKind; reasons: string[]; fix: string }
const STALE_DAYS = 3;
const ALIASES: Array<[RegExp, State]> = [[/^(低优先级|暂缓|搁)/, "搁置"], [/^(待验收|待审)/, "待审查"], [/^(审查通过|知会|已知会)/, "完成"], [/^不归/, "不归我们"], [/^(等待|waiting)/i, "等别人"], [/^blocked/i, "卡住"]];
export function tidyOf(i: Item, day: string): Omit<Tidy, "item"> | undefined {
	const state = stateOf(i.status, i.state);
	if (!state) {
		const to = ALIASES.find(([re]) => re.test(i.status.trim()))?.[1];
		return { kind: "badState", reasons: [`「${i.status}」不是固定写法`], fix: to ? `改成 ${to}，原话放进括号说明` : `改成 ${STATES.join("、")} 之一` };
	}
	if (state === "等别人") {
		const r = [...(i.chase ? [] : ["没写催办日期"]), ...(waitingOn(i) ? [] : ["没写等谁"]), ...(i.waiting_who?.length ? [] : ["没登记等的是谁"])];
		if (r.length) return { kind: "waitingGap", reasons: r, fix: "补上等谁、回复从哪来和哪天再看；其实不在等人就改状态" };
	}
	if (state === "进行中") {
		const idle = Math.floor((Date.parse(`${day}T23:59:59`) - Date.parse(i.updated)) / 864e5);
		if (idle >= STALE_DAYS) return { kind: "idle", reasons: [`${idle} 天没更新`], fix: "更新下一步；在等人就改等别人，暂时不做改搁置，不做了记取消" };
	}
	return undefined;
}

export function tidyItems(l: Table, task: string, day: string): Tidy[] {
	return [...(l.items.get(task)?.values() ?? [])]
		.filter(i => !isDone(i.status))
		.flatMap(item => {
			const t = tidyOf(item, day);
			return t ? [{ item, ...t }] : [];
		});
}
export const EVENTS = join(TASKS, "events.jsonl");

let cache: { key: string; table: Table } | undefined;

export function foldEvents(rawLines: Iterable<string>): Table {
	const table: Table = { tasks: new Map(), items: new Map(), asks: new Map(), answered: new Map(), lastAsk: 0, corrections: new Map(), lastCorrection: 0, decisions: [], actions: [], decidedBlocks: new Map(), decidedBodies: new Map(), releases: new Map(), classReleases: new Map(), reportsRead: new Map(), notified: new Map(), sent: new Set(), sends: new Map(), unreleased: [], unmatched: [], reviewRuns: new Map(), unrecorded: new Map() };
	for (const raw of rawLines) {
		if (!raw.trim()) continue;
		try {
			fold(table, JSON.parse(raw));
		} catch {
			// 并发追加时可能读到半行，下次再读
		}
	}
	return table;
}

export function readTable(): Table {
	const st = existsSync(EVENTS) ? statSync(EVENTS) : undefined;
	const key = st ? `${st.mtimeMs}:${st.size}` : "none";
	if (cache?.key === key) return cache.table;
	const table = foldEvents((st ? readFileSync(EVENTS, "utf8") : "").split("\n"));
	cache = { key, table };
	return table;
}

// 只有事项、没有任务记录的旧任务也要在 tasks 里
export const blankTask = (name: string): Task => ({ name, recorded: false, title: "", agent: "", goal: "", doneWhen: "", status: "", watch: [], outputs: [], after: [] });
function taskOf(l: Table, name: string): Task {
	let t = l.tasks.get(name);
	if (!t) l.tasks.set(name, (t = blankTask(name)));
	return t;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map(x => x.trim()) : []);
const changedRefs = (before: string[], add: unknown, remove: unknown): string[] => {
	const gone = new Set(strings(remove));
	return [...new Set([...before, ...strings(add)])].filter(ref => !gone.has(ref));
};

// 完成校验和折叠用同一顺序：先撤下，再登记；同名的登记覆盖旧值。
export function changedOutputs(before: Output[], { add, remove }: OutputChange): Output[] {
	if (!add?.length && !remove?.length) return before;
	const outputs = new Map(before.map(o => [o.title, o]));
	for (const title of strings(remove)) outputs.delete(title);
	if (Array.isArray(add)) for (const o of add) {
		if (!OUTPUT_KINDS.includes(o?.kind) || typeof o.title !== "string" || !o.title.trim()) continue;
		const title = o.title.trim(), ref = typeof o.ref === "string" ? o.ref.trim() : "";
		outputs.set(title, { kind: o.kind, title, ...(ref ? { ref } : {}) });
	}
	return [...outputs.values()];
}

export function askFromEvent(ev: Ev, line: string): Ask {
	const options = Array.isArray(ev.options) ? (ev.options as AskOption[]).filter(o => o && typeof o.option === "string").map(o => ({ option: o.option, consequence: String(o.consequence ?? "") })) : undefined;
	return {
		n: Number(ev.n), line, text: String(ev.text), opened: ev.ts,
		...(typeof ev.item === "string" && ev.item ? { item: ev.item } : {}),
		...(typeof ev.background === "string" ? { background: ev.background } : {}),
		...(options?.length ? { options } : {}),
		...(typeof ev.recommend === "string" ? { recommend: ev.recommend } : {}),
		...(typeof ev.why === "string" ? { why: ev.why } : {}),
		...(Array.isArray(ev.watch_pending) && ev.watch_pending.length ? { watchPending: { task: line, entries: strings(ev.watch_pending) } } : {}),
		...(typeof ev.report === "string" && ev.report ? { report: ev.report } : {}),
		...(ev.send && typeof ev.send === "object" ? { send: ev.send as Send } : {}),
	};
}

export function moveAsk(ask: Ask, line: string, item: unknown): void {
	ask.line = line;
	if (typeof item === "string") {
		if (item) ask.item = item;
		else delete ask.item;
	}
}

function fold(l: Table, ev: Ev): void {
	const line = String(ev.line ?? "");
	switch (ev.kind) {
		case "task": {
			const t = taskOf(l, line);
			t.recorded = true;
			const wasDone = isDone(t.status);
			for (const [field, key] of [["title", "title"], ["agent", "agent"], ["goal", "goal"], ["doneWhen", "done_when"], ["status", "status"], ["report", "report"]] as const) {
				const v = ev[key];
				if (typeof v === "string") t[field] = v;
			}
			if (typeof ev.report === "string") t.reportAt = ev.ts;
			if (typeof ev.done_when === "string") for (const k of [...l.reviewRuns.keys()]) if (k.startsWith(`${line}/`)) l.reviewRuns.delete(k); // 改了任务的完成判据 = 改了合同，该任务所有事项重新数
			const done = isDone(t.status);
			if (wasDone && !done) {
				t.review = undefined; // 重新打开的任务：之前的审查结论不再显示
				delete t.closedAt;
				t.reopens = (t.reopens ?? 0) + 1;
			} else if (!wasDone && done) t.closedAt = ev.ts;
			const removed = new Set(strings(ev.watch_remove));
			t.watch = [...new Set([...t.watch, ...strings(ev.watch_add)])].filter(w => !removed.has(w));
			if (ev.after_add !== undefined || ev.after_remove !== undefined) t.after = changedRefs(t.after, ev.after_add, ev.after_remove);
			if (Array.isArray(ev.output_add) || Array.isArray(ev.output_remove)) t.outputs = changedOutputs(t.outputs, { add: ev.output_add as Output[] | undefined, remove: ev.output_remove as string[] | undefined });
			break;
		}
		case "review": {
			// 带事项号的是这个事项的审查，不带的是整个任务的审查
			const review: Review = { verdict: ev.verdict === "pass" ? "pass" : "fail", by: String(ev.by ?? ""),  at: ev.ts, evidence: String(ev.evidence ?? ""), findings: String(ev.findings ?? ""), ...(typeof ev.report === "string" ? { report: ev.report } : {}), ...(typeof ev.report_hash === "string" ? { reportHash: ev.report_hash } : {}) };
			if (typeof ev.item === "string" && ev.item) {
				const item = l.items.get(line)?.get(ev.item);
				if (item) {
					item.review = review;
					(item.reviews ??= {})[review.by] = review;
				}
			} else {
				const t = taskOf(l, line);
				t.review = review;
				(t.reviews ??= {})[review.by] = review;
			}
			// 同一事项同一类阻断连续不通过：数轮数；通过就清
			const key = `${line}/${typeof ev.item === "string" ? ev.item : ""}`;
			const prev = l.reviewRuns.get(key);
			if (review.verdict === "pass") l.reviewRuns.delete(key);
			// 再挂一次，且负责 agent 在两次之间更新过：才算第 2 轮（不看类别）（并行两个审查者审同一版报同类，只算一轮）
			else l.reviewRuns.set(key, { streak: prev ? prev.streak + (prev.fresh ? 1 : 0) : 1, fresh: false });
			break;
		}
		case "item": {
			const id = String(ev.id);
			taskOf(l, line);
			let byTask = l.items.get(line);
			if (!byTask) l.items.set(line, (byTask = new Map()));
			const next: Item = { ...(byTask.get(id) ?? { line, id, title: id, status: "" }), updated: ev.ts };
			const wasDone = isDone(next.status);
			if (typeof ev.contract === "string" && ev.contract !== next.contract) l.reviewRuns.delete(`${line}/${id}`); // 改了合同：重新数
			const run = l.reviewRuns.get(`${line}/${id}`);
			if (run) run.fresh = true; // 负责 agent 动过这个事项
			for (const f of ["title", "status", "state", "waiting_on", "next", "chase", "pr", "source", "by", "report", "contract"] as const) {
				const v = ev[f];
				if (typeof v === "string") next[f] = v;
			}
			if (typeof ev.report === "string") next.reportAt = ev.ts;
			if (ev.artifacts_add !== undefined || ev.artifacts_remove !== undefined) {
				const gone = new Set(strings(ev.artifacts_remove));
				next.artifacts = [...new Set([...(next.artifacts ?? []), ...strings(ev.artifacts_add)])].filter(a => !gone.has(a));
			}
			if (typeof ev.state === "string" && typeof ev.status !== "string") next.status = ev.state; // 只给了 state：status 跟着变，isDone 等老逻辑照常工作
			if (stateOf(next.status, next.state) !== "等别人") delete next.waiting_who;
			else if (Array.isArray(ev.waiting_who)) next.waiting_who = strings(ev.waiting_who);
			if (ev.after_add !== undefined || ev.after_remove !== undefined) next.after = changedRefs(next.after ?? [], ev.after_add, ev.after_remove);
			if (wasDone && !isDone(next.status)) next.review = undefined; // 重新打开的事项：之前的审查不算数
			byTask.set(id, next);
			// 只有负责 agent 本人（或它的帮手）记账才清掉漏记提示；主会话或别人改事项不算
			if (String(ev.by ?? "").split(".")[0] === l.unrecorded.get(line)?.agent) l.unrecorded.delete(line);
			break;
		}
		case "ask": {
			const ask = askFromEvent(ev, line);
			l.asks.set(ask.n, ask);
			l.lastAsk = Math.max(l.lastAsk, ask.n);
			if (ask.send) l.sends.set(ask.n, { line, send: ask.send });
			break;
		}
		case "ask_move": {
			const ask = l.asks.get(Number(ev.n));
			if (ask) moveAsk(ask, line, ev.item);
			break;
		}
		case "ask_close": {
			const n = Number(ev.n), ask = l.asks.get(n);
			if (ev.by === "operator" && ask?.item) l.answered.set(`${ask.line}/${ask.item}`, ev.ts);
			l.asks.delete(n);
			break;
		}
		case "decision":
			l.decisions.push(ev);
			if (typeof ev.block_hash === "string") l.decidedBlocks.set(ev.block_hash, { ts: ev.ts, ...(typeof ev.n === "number" ? { n: ev.n } : {}), text: String(ev.text ?? "") });
			if (typeof ev.report === "string" && typeof ev.block_hash === "string" && typeof ev.body_hash === "string") l.decidedBodies.set(ev.report, { blockHash: ev.block_hash, bodyHash: ev.body_hash });
			if (typeof ev.release_hash === "string" && typeof ev.n === "number") l.releases.set(ev.n, { at: ev.ts, hash: ev.release_hash });
			if (typeof ev.release_class === "string") l.classReleases.set(`${line}\0${ev.release_class}`, { at: ev.ts, to: String(ev.release_to ?? "") });
			// 在面板里对「等你」事项拍板：算答掉了，事项要再更新一次才重新等你
			if (ev.by === "operator" && typeof ev.item === "string") l.answered.set(`${line}/${ev.item}`, ev.ts);
			break;
		case "input":
			l.lastInput = ev.ts;
			l.lastInputSid = ev.sid;
			break;
		case "reply":
			l.lastReply = ev.ts;
			break;
		case "correction":
			l.corrections.set(Number(ev.n), { n: Number(ev.n), line, text: String(ev.text), opened: ev.ts, ...(typeof ev.rule === "string" ? { rule: ev.rule } : {}), ...(typeof ev.ask === "number" ? { ask: ev.ask } : {}) });
			l.lastCorrection = Math.max(l.lastCorrection, Number(ev.n));
			break;
		case "notice":
			l.noticeFrom ??= ev.ts;
			if (typeof ev.key === "string") l.notified.set(ev.key, String(ev.hash ?? ""));
			break;
		case "matched":
		case "sent":
			l.sent.add(Number(ev.n));
			break;
		case "unreleased":
			l.unreleased.push(ev);
			break;
		case "unmatched":
			l.unmatched.push(ev);
			break;
		case "report_read":
			// 用户在面板里看过这份汇报：记下当时内容的哈希，之后改了又算没看过
			if (typeof ev.path === "string" && typeof ev.hash === "string") l.reportsRead.set(ev.path, ev.hash);
			break;
		case "correction_close":
			l.corrections.delete(Number(ev.n));
			break;
		case "action":
		case "inbox":
			l.actions.push(ev);
			break;
		case "unrecorded":
			l.unrecorded.set(line, ev);
			break;
	}
}

export function append(ev: Omit<Ev, "ts">): void {
	mkdirSync(dirname(EVENTS), { recursive: true });
	appendFileSync(EVENTS, `${JSON.stringify({ ts: new Date().toISOString(), ...ev })}\n`);
}

export function writeAtomic(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, content);
	renameSync(tmp, path);
}

export function openItems(l: Table): Item[] {
	return [...l.items.values()]
		.flatMap(byTask => [...byTask.values()])
		.filter(i => !isDone(i.status))
		.sort((a, b) => (a.chase ?? "9999").localeCompare(b.chase ?? "9999"));
}

// 未完成的任务：没写完成状态，并且登记过或还有未完成的事项（日常不算任务）
export function openTasks(l: Table): Task[] {
	return [...l.tasks.values()].filter(t => t.name !== GENERAL && !isDone(t.status) && (t.recorded || [...(l.items.get(t.name)?.values() ?? [])].some(i => !isDone(i.status))));
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// 子代理的名字对应哪个未完成任务：比较任务登记的负责 agent；旧任务没登记的，按名字比较任务名（PROJ-123 ↔ Proj123）。
// 都对不上时去掉 omp 同名重派加的 -N 后缀再比一次（Proj123-2 → Proj123）：万一还是派出了带后缀的，规矩和任务卡照样给它。
// 对不上或有歧义返回 undefined
export const baseName = (name: string) => name.replace(/-\d+$/, "");
// 带 -N 后缀新派的负责 agent 记账成功后要改登记名的任务：登记的是原名、它自己不是别的未完成任务的负责 agent
export function takeover(l: Table, recorder: string): Task | undefined {
	const task = taskOfAgent(l, recorder);
	return task?.agent && task.agent !== recorder && !openTasks(l).some(t => t.agent === recorder) ? task : undefined;
}
export function taskOfAgent(l: Table, name: string): Task | undefined {
	if (!name) return undefined;
	const open = openTasks(l);
	const exact = open.filter(t => t.agent === name);
	if (exact.length) return exact.length === 1 ? exact[0] : undefined;
	const legacy = open.filter(t => !t.agent && squash(t.name) === squash(name));
	if (legacy.length) return legacy.length === 1 ? legacy[0] : undefined;
	const base = baseName(name);
	return base !== name ? taskOfAgent(l, base) : undefined;
}

// 审查者的名字是「负责 agent 的名字 + Review」，再审时后面加序号（Proj123Review、Proj123Review2；同名重派时 omp 会加成 Proj123Review-2）。
// 所以负责 agent 的名字不能长成这样
const REVIEWER_NAME = /^(.+)Review\d*(?:-\d+)?$/;
export const ownerOfReviewer = (name: string): string | undefined => REVIEWER_NAME.exec(name)?.[1];
export const isReviewerName = (name: string) => REVIEWER_NAME.test(name);

// (d) 同一事项连续 2 轮不通过（不看类别）：不再派第 3 次审查，要主会话先改合同（改了 done_when 或事项的 contract 就重新数）
export function reviewStall(l: Table, task: string): string | undefined {
	// 派发时只知道任务名：只有卡住的是整个任务、或是任务里唯一没关的事项才拦；别的事项卡住不拦这次审查
	const open = [...(l.items.get(task)?.values() ?? [])].filter(i => !isDone(i.status));
	for (const [key, r] of l.reviewRuns) {
		if (!key.startsWith(`${task}/`) || r.streak < 2) continue;
		const item = key.slice(task.length + 1);
		if (item && !(open.length === 1 && open[0].id === item)) continue;
		return `${task}${item ? `/${item}` : ""} failed review twice in a row (with the owner updating it in between). Do not dispatch a third review. Change the contract first: tasktable_${item ? `update ${item} contract=…` : "task done_when=…"} says what counts as a blocker and what is only an improvement; then dispatch the reviewer again.`;
	}
	return undefined;
}

// (e) 审查者名字认不出时给出正确写法，不直接拒收
export function reviewerNameHint(l: Table, id: string, task: string): string {
	const owner = l.tasks.get(task)?.agent || "<owner agent>";
	const m = /^(.*?)review/i.exec(id);
	return `the name "${id}" is not recognised as ${task}'s reviewer. A reviewer is a subagent the main session spawned under the name ${owner}Review (${owner}Review2 for the next round); ${m && m[1] && m[1] !== owner ? `its prefix "${m[1]}" is not the owner agent ${owner}` : "check spelling and capitalisation (Review)"}. Respawn it under that name.`;
}

// 这个子代理是哪个未完成任务的审查者：主会话派出的（一层，名字里没有点）、名字对得上、自己又不是哪个任务的负责 agent
export function taskOfReviewer(l: Table, id: string): Task | undefined {
	if (!id || id.includes(".") || taskOfAgent(l, id)) return undefined;
	const owner = REVIEWER_NAME.exec(id)?.[1];
	return owner ? taskOfAgent(l, owner) : undefined;
}


export function taskAsks(l: Table, name: string): Ask[] {
	return [...l.asks.values()].filter(a => a.line === name).sort((a, b) => a.n - b.n);
}

// 任务记完成的机械条件：提问关了、事项关了、有正式产出（PR 合并另查）。审查不再是条件，审过没审过只在看板上显示
export function completionGate(l: Table, name: string) {
	const t = l.tasks.get(name);
	const asks = taskAsks(l, name).map(a => a.n);
	const items: string[] = [];
	for (const i of l.items.get(name)?.values() ?? []) if (!isDone(i.status)) items.push(i.id);
	return { asks, items, outputs: t?.outputs.length ?? 0 };
}

export function doneBlocker(l: Table, name: string, agent?: string, doneWhen?: string, change?: OutputChange): string | undefined {
	const t = l.tasks.get(name);
	const owner = agent || t?.agent;
	if (!owner || !(doneWhen?.trim() || t?.doneWhen)) return `${name} has no owner agent or no done_when; register both before closing it as 完成, or close it as 取消`;
	const gate = completionGate(l, name);
	const missing: string[] = [];
	if (gate.asks.length) missing.push(`unanswered questions: ${gate.asks.map(n => `#${n}`).join(", ")}`);
	if (gate.items.length) missing.push(`open items: ${gate.items.join(", ")}`);
	if (!(change ? changedOutputs(t?.outputs ?? [], change).length : gate.outputs)) missing.push("no formal output; register at least one with output_add");
	if (missing.length) return `${name} cannot close as 完成: ${missing.join("; ")}.`;
}

export function closeBlocker(l: Table, name: string): string | undefined {
	const asks = taskAsks(l, name);
	if (asks.length) return `${name} still has unanswered questions: ${asks.map(a => `#${a.n}`).join(", ")}. Use tasktable_ask action=close or action=move before closing the task.`;
}

export function askBlocker(l: Table, task: string): string | undefined {
	const t = l.tasks.get(task);
	if (task !== GENERAL && t && isDone(t.status)) return `${task} is closed. Attach the question to an open task, a new task, or ${GENERAL}.`;
}

export function itemRef(l: Table, task: string, ref: string): Item | undefined {
	const i = ref.lastIndexOf("/");
	return i < 0 ? l.items.get(task)?.get(ref) : l.items.get(ref.slice(0, i))?.get(ref.slice(i + 1));
}

export function afterError(l: Table, task: string, id: string | undefined, add: string[]): string | undefined {
	const taskKey = (name: string) => `${name}\0`;
	const itemKey = (name: string, item: string) => `${name}\0${item}`;
	const source = id === undefined ? taskKey(task) : itemKey(task, id);
	const targets: string[] = [];
	for (const ref of strings(add)) {
		const item = id === undefined ? undefined : itemRef(l, task, ref);
		const key = id === undefined ? taskKey(ref) : item ? itemKey(item.line, item.id) : undefined;
		if (source === key || (id !== undefined && (ref === id || ref === `${task}/${id}`))) return `after_add cannot refer to itself: ${ref}`;
		if (key === undefined || (id === undefined && !l.tasks.get(ref)?.recorded)) return `after_add refers to a ${id === undefined ? "task that is not registered" : "nonexistent item"}: ${ref}`;
		targets.push(key);
	}
	if (!targets.length) return;
	// 新增任务边也让本任务的每个事项等前置任务；只需找能绕回这些新边起点的路径。
	const sources = new Set([source]);
	if (id === undefined) for (const item of l.items.get(task)?.keys() ?? []) sources.add(itemKey(task, item));
	const seen = new Set<string>();
	while (targets.length) {
		const key = targets.pop()!;
		if (sources.has(key)) return "after_add would create a cycle between tasks or items. Remove a dependency before adding it.";
		if (seen.has(key)) continue;
		seen.add(key);
		const split = key.indexOf("\0"), name = key.slice(0, split), item = key.slice(split + 1);
		for (const ref of l.tasks.get(name)?.after ?? []) targets.push(taskKey(ref));
		if (item) {
			for (const ref of l.items.get(name)?.get(item)?.after ?? []) {
				const dep = itemRef(l, name, ref);
				if (dep) targets.push(itemKey(dep.line, dep.id));
			}
		} else {
			for (const dep of l.items.get(name)?.keys() ?? []) targets.push(itemKey(name, dep));
			if (name === task && id !== undefined) targets.push(source);
		}
	}
}

export function afterHint(l: Table, task: string, id: string, text: string): string | undefined {
	const items = l.items.get(task);
	if (!items) return;
	const after = items.get(id)?.after ?? [];
	const missing = new Set<string>();
	for (const [ref] of text.matchAll(/T\d+/g)) {
		if (ref !== id && items.has(ref) && !after.includes(ref) && !after.includes(`${task}/${ref}`)) missing.add(ref);
	}
	if (missing.size) return `This update mentions ${[...missing].join(", ")}. If this item goes after them, register them with after_add; otherwise ignore this hint.`;
}

// 负责 agent 的名字在未完成的任务里不能重复：程序靠名字把子代理对到任务
export const agentTaken = (l: Table, agent: string, exceptTask: string): boolean => openTasks(l).some(t => t.name !== exceptTask && t.agent === agent);

export function logError(where: string, err: unknown): void {
	try {
		mkdirSync(dirname(ERRLOG), { recursive: true });
		appendFileSync(ERRLOG, `${new Date().toISOString()} ${where}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
	} catch {}
}

// 事项关了，它挂着的盯办跟着撤：任务登记的盯办里，只被已关闭事项（pr、source、artifacts 写着同一个链接）引用、没有未关闭事项引用的，不再交给接收程序
export function liveWatch(l: Table, task: string, watch: string[]): string[] {
	const items = [...(l.items.get(task)?.values() ?? [])];
	// 整条链接精确比对：频道不因其下某条 thread 被关而撤，pull/3 不因 pull/30 被关而撤
	const refs = (xs: Item[]) => new Set(xs.flatMap(i => [i.pr, i.source, ...(i.artifacts ?? [])]).filter((x): x is string => !!x).map(x => x.trim()));
	const closed = refs(items.filter(i => isDone(i.status)));
	const open = refs(items.filter(i => !isDone(i.status)));
	return watch.filter(w => !(closed.has(w.trim()) && !open.has(w.trim())));
}

