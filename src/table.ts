// 任务表：全局一份只追加的事件日志 tasks/events.jsonl。所有状态都从事件折叠出来。
// 事件里的字段名 line 就是任务名（沿用旧数据的字段名）。
import { type Stats, appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ERRLOG, TASKS } from "./paths";

export const GENERAL = "日常"; // 不属于任何任务的事

export type Ev = { ts: string; sid: string; kind: string; line?: string; [k: string]: unknown };
export const OUTPUT_KINDS = ["文档", "PR", "消息", "结论"] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
export interface Output { kind: OutputKind; title: string; ref?: string }
export interface OutputChange { add?: Output[]; remove?: string[] }
// 事项的固定状态；status 是可选的补充说明，写成「状态（说明）」。搁置 = 有意放着、不在等谁；不归我们 = 别人在跟，我们不做（关闭）
export const STATES = ["进行中", "等你", "等别人", "卡住", "搁置", "完成", "取消", "不归我们"] as const;
export type State = (typeof STATES)[number];
export interface Item { line: string; id: string; title: string; status: string; state?: string; waiting_on?: string; waiting_who?: string[]; after?: string[]; next?: string; chase?: string; pr?: string; source?: string; artifacts?: string[]; by?: string; updated: string; report?: string; reportAt?: string; blockHash?: string; blockWhere?: string; viaAsk?: boolean } // reportAt：登记汇报文件的时间；blockHash/blockWhere：最近一次记成等你时汇报开头块的哈希和「在哪」；viaAsk：调度模式下的「要你定」，只经编号提问拍板，事项本身不出卡
// 提问的结构化字段：背景（读者不看会话也懂）、选项（每项带后果）、推荐和理由。旧数据没有，只有问题本身
export interface AskOption { option: string; consequence: string }
export interface Ask { n: number; line: string; text: string; opened: string; item?: string; items?: string[]; background?: string; options?: AskOption[]; recommend?: string; why?: string; watchPending?: { task: string; entries: string[] }; report?: string; send?: Send } // report：这件事的汇报文件（开头是「要你定」块）；send：发件箱里的一件
export interface Send { to: string; as: string; path: string; hash: string; class?: string; replaces?: string; source?: string } // path：程序冻结的副本；source：模型给的源文件（同一源文件发到同一处的新版视为改稿）
export interface Correction extends Ask { rule?: string; ask?: number } // ask：规则提议登记成的那个提问的编号
export interface Task {
	name: string;
	recorded: boolean; // 有 task 事件；false = 只有事项的旧任务
	title: string;
	agent: string; // 负责 agent 的名字：主会话用这个名字派出子代理，之后用 agent://<名字> 找它
	usedAgents: string[]; // 此任务登记过的所有负责 agent 名
	goal: string;
	doneWhen: string;
	status: string; // 空 = 进行中
	watch: string[]; // 要盯的外部输入：链接或标识
	outputs: Output[];
	after: string[];
	closedAt?: string;
	reopens?: number;
	report?: string; // 负责 agent 登记的汇报文件（整个任务的）：登记后程序在会话里报一行，标未核对
	reportAt?: string; // 登记汇报文件的时间
}
export interface Table {
	tasks: Map<string, Task>;
	items: Map<string, Map<string, Item>>; // 任务 → 事项号 → 事项
	asks: Map<number, Ask>; // 待用户决定
	answered: Map<string, string>; // 任务/事项 → 用户答掉它时事项登记的块哈希（没有块记空串）：块换成新问题才重新等你
	lastAsk: number; // 编号只增不复用：迟到的「1 做」不会落到别的问题上
	corrections: Map<number, Correction>; // 已记录且尚未关闭的用户纠正
	lastCorrection: number;
	decisions: Ev[];
	actions: Ev[];
	lastInput?: string; // 用户最近一次发话的时间
	lastInputSid?: string; // 那次发话所在的会话：开着几个会话时，外部消息只交给它
	lastReply?: string; // 最近一次给用户最终回复的时间：「离开多久」从发话和回复里较晚的那个算
	decidedBlocks: Map<string, { ts: string; n?: number; text: string }>; // 拍过板的「要你定」块哈希 → 那次决定
	decidedBodies: Map<string, { blockHash: string; bodyHash: string }>; // 汇报文件 → 最近一次拍板时块和正文的哈希
	releases: Map<number, { at: string; hash: string }>; // 发件箱编号 → 用户放行时终稿的哈希
	classReleases: Map<string, { at: string; to: string; as: string }>; // 「任务\0类别」→ 用户整类预先放行的时间和那一类的发送目标（定时简报、每日刷新）
	reportsRead: Map<string, string>; // 汇报文件 → 用户在面板里看过时内容的哈希
	notified: Map<string, string>; // 待定或汇报的键 → 程序在会话里报过一行时的内容哈希：同一版只报一次
	sends: Map<number, { line: string; send: Send }>; // 发件箱登记过的每一件（提问关了也留着：放行绑的那一版终稿）
	sent: Map<number, string>; // 发件箱编号 → 程序发出后的链接：同一编号只发一次
	sendUnknown: Set<number>; // 程序代发结果未知的编号（可能已到）：同一处同一正文重新登记前要先核对
	noticeFrom?: string; // 程序从这时起在会话里报新汇报；之前登记的汇报不补报
	unrecorded: Map<string, Ev>; // 任务 → 负责 agent 交回了却没记任务表的那一次；之后这个任务有事项更新就清掉
	undelivered: Map<string, Ev[]>; // 尚未核销的决定，按任务和决定键追踪；带 dispatch 的是新决定（状态机见 DISPATCH_NEXT），其余是旧记录
	dispatched: Set<string>; // 「任务\0决定键」：新决定记过一次就永远在，核销、撤回后重放旧事件不会让它复活
	attempts: Map<string, Set<string>>; // 「任务\0决定键」→ 用过的尝试号：每次尝试号唯一，迟到的旧尝试不能改新状态
}

export const localDay = (date: string | Date) => (typeof date === "string" ? new Date(date) : date).toLocaleDateString("sv-SE");
export const today = () => localDay(new Date()); // YYYY-MM-DD，本地时区
export const isDone = (s: string) => /^(完成|done|closed|已完成|取消|cancelled|merged|不归我们)/i.test(s.trim());
// 「取消」「不归我们」是关掉，不算做成
export const isFinished = (s: string) => isDone(s) && !/^(取消|cancelled|不归我们)/i.test(s.trim());

// 事项现在是哪个固定状态：结构化 state 优先；只有 status 的旧数据认开头的固定写法。认不出返回 undefined
// 旧数据里的「待审查」（审查这一步已经去掉）按「进行中」算：事项还没做完、球在我们这边
export function stateOf(status: string, state?: string): State | undefined {
	if (state && (STATES as readonly string[]).includes(state)) return state as State;
	const s = status.trim();
	if (state === "待审查" || (!state && s.startsWith("待审查"))) return "进行中";
	return STATES.find(x => s.startsWith(x));
}
// 等谁（不归我们：谁在跟）：waiting_on，旧数据从「等别人（某某）」的括号里取
export const waitingOn = (i: { status: string; waiting_on?: string }) => i.waiting_on || /^(?:等别人|不归我们)（([^）]+)）/.exec(i.status)?.[1] || "";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HINT = `Fixed states: ${STATES.join(" / ")}. Pass state; put any note in status as 「状态（说明）」, e.g. state="搁置" status="搁置（等 #369 合并）". 搁置 = parked on purpose, not waiting on anyone (低优先级 → 搁置); 不归我们 = someone else owns it, say who in waiting_on; 知会 → 完成.`;
// 记事项时的校验（tasktable_update）：状态只收固定写法，只给 status 时从开头认出 state 一并记下；两个都给时 status 要以 state 开头；
// 等别人要写等谁的名字、回复来源和催办日期；不归我们要写谁在跟。
// 旧事项括号里的回复来源仍可用；chase 为空表示清掉，但等别人不能清。
// 返回要覆盖记下的字段，或给模型看的错误（英文，带正确写法）
export type ItemFix = { state?: State; waiting_on?: string; waiting_who?: string[]; chase?: string; error?: string };
export function checkItemState(p: { state?: string; status?: string; waiting_on?: string; waiting_who?: string[]; chase?: string }, old?: Item): ItemFix {
	const out: ItemFix = {};
	if (p.state === "待审查" || p.status?.trim().startsWith("待审查")) return { error: `待审查 is no longer a state: there is no review step. Use 进行中 until the item is done. ${HINT}` };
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
const ALIASES: Array<[RegExp, State]> = [[/^(低优先级|暂缓|搁)/, "搁置"], [/^(待验收|待审)/, "进行中"], [/^(审查通过|知会|已知会)/, "完成"], [/^不归/, "不归我们"], [/^(等待|waiting)/i, "等别人"], [/^blocked/i, "卡住"]];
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
	const table: Table = { tasks: new Map(), items: new Map(), asks: new Map(), answered: new Map(), lastAsk: 0, corrections: new Map(), lastCorrection: 0, decisions: [], actions: [], decidedBlocks: new Map(), decidedBodies: new Map(), releases: new Map(), classReleases: new Map(), reportsRead: new Map(), notified: new Map(), sends: new Map(), sent: new Map(), sendUnknown: new Set(), unrecorded: new Map(), undelivered: new Map(), dispatched: new Set(), attempts: new Map() };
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
export const blankTask = (name: string): Task => ({ name, recorded: false, title: "", agent: "", usedAgents: [], goal: "", doneWhen: "", status: "", watch: [], outputs: [], after: [] });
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
		...(Array.isArray(ev.items) && ev.items.length ? { items: strings(ev.items) } : {}),
		...(typeof ev.background === "string" ? { background: ev.background } : {}),
		...(options?.length ? { options } : {}),
		...(typeof ev.recommend === "string" ? { recommend: ev.recommend } : {}),
		...(typeof ev.why === "string" ? { why: ev.why } : {}),
		...(Array.isArray(ev.watch_pending) && ev.watch_pending.length ? { watchPending: { task: line, entries: strings(ev.watch_pending) } } : {}),
		...(typeof ev.report === "string" && ev.report ? { report: ev.report } : {}),
		...(ev.send && typeof ev.send === "object" ? { send: ev.send as Send } : {}),
	};
}

// 用户答掉事项：记下它当时登记的块。之后的进度更新不重开，只有换了新块（新问题、新动手项）才重新等你
function markAnswered(l: Table, line: string, id: string): void {
	l.answered.set(`${line}/${id}`, l.items.get(line)?.get(id)?.blockHash ?? "");
}

// 一个提问覆盖的全部事项：item 加上同一决定覆盖的其余事项
export const askItems = (a: Ask): string[] => [...(a.item ? [a.item] : []), ...(a.items ?? [])];

export function moveAsk(ask: Ask, line: string, item: unknown): void {
	ask.line = line;
	if (typeof item === "string") {
		if (item) ask.item = item;
		else delete ask.item;
	}
}

// 新决定（kind=decision 带 dispatch）：一条事件同时是决定和送达记录，直接进 waiting，此时没有 owner；
// waiting → submitting（新的尝试号，发这条事件的会话成为 owner）→ queued → running → unresolved，之后只有 owner 在同一尝试号内推进；
// waiting 还可以直接 failed（没有会话能叫醒，谁都能记）或 withdrawn；submitting/queued 查实没送出去可退回 waiting（再换新尝试号）。
// running/unresolved 的由 owner 带实质内容用 addresses 核销（owner 会话异常退出后，unresolved 的也可由主会话核销），不能靠 ack_decisions。
// 旧记录（delivery/undelivered/delivery_received）只读兼容：照旧折叠，但碰不到新决定。
export const DISPATCH_MODES = ["followUp", "steer", "aside"] as const;
export const DISPATCH_STATES = ["waiting", "submitting", "queued", "running", "unresolved", "failed"] as const;
const DISPATCH_NEXT: Record<string, readonly string[]> = {
	waiting: ["submitting", "failed"],
	submitting: ["queued", "running", "unresolved", "failed", "waiting"],
	queued: ["running", "unresolved", "failed", "waiting"],
	running: ["unresolved", "failed"],
	unresolved: ["running", "failed"],
	failed: [],
};
const RETRY_FROM = new Set(["failed", "unresolved"]); // 这两种可以换新的尝试号再来一次
const dispatchId = (line: string, key: string) => `${line}\0${key}`;
const dispatchOf = (l: Table, line: string, key: string): Ev | undefined => l.undelivered.get(line)?.find(u => u.dispatch !== undefined && u.key === key);
function replaceDelivery(l: Table, line: string, next: Ev): void {
	const list = l.undelivered.get(line) ?? [];
	l.undelivered.set(line, list.map(u => (u.dispatch !== undefined && u.key === next.key ? next : u)));
}
function foldDispatch(l: Table, line: string, ev: Ev): void {
	const key = typeof ev.decision_id === "string" ? ev.decision_id : "";
	if (!line || !key || !(DISPATCH_MODES as readonly unknown[]).includes(ev.dispatch) || l.dispatched.has(dispatchId(line, key))) return;
	l.dispatched.add(dispatchId(line, key));
	const { owner: _owner, attempt: _attempt, ...rest } = ev;
	const list = l.undelivered.get(line) ?? [];
	list.push({ ...rest, key, status: "waiting" });
	l.undelivered.set(line, list);
}
function foldWork(l: Table, line: string, ev: Ev): void {
	const key = typeof ev.key === "string" ? ev.key : "";
	const cur = dispatchOf(l, line, key);
	const attempt = typeof ev.attempt === "string" ? ev.attempt : "";
	const status = typeof ev.status === "string" ? ev.status : "";
	if (!cur) return;
	const used = l.attempts.get(dispatchId(line, key)) ?? new Set<string>();
	const isOwner = ev.sid === cur.owner;
	if (status === "withdrawn") {
		// 撤回只给还没被模型接手的：等待中（没有 owner，谁都能撤）、失败，或 owner 本次尝试还没跑起来
		if (cur.status === "waiting" || (cur.status === "failed" && !cur.owner)) clearDelivery(l, line, key, true);
		else if (isOwner && (cur.status === "failed" || ((cur.status === "submitting" || cur.status === "queued") && attempt === cur.attempt))) clearDelivery(l, line, key, true);
		return;
	}
	if (status === "failed" && cur.status === "waiting") {
		// 没有会话能叫醒：不需要 owner 和尝试号
		const next: Ev = { ...cur, status };
		if (typeof ev.error === "string") next.error = ev.error;
		replaceDelivery(l, line, next);
		return;
	}
	if (!attempt) return;
	if (status === "submitting") {
		const rebind = cur.status === "waiting" || cur.owner === undefined;
		if ((cur.status !== "waiting" && !RETRY_FROM.has(String(cur.status))) || used.has(attempt) || (!rebind && !isOwner)) return;
		used.add(attempt);
		l.attempts.set(dispatchId(line, key), used);
		const { error: _drop, control: _control, ...rest } = cur;
		replaceDelivery(l, line, { ...rest, status, attempt, owner: ev.sid, rpc: ev.rpc === true, attemptAt: ev.ts });
		return;
	}
	// owner 会话异常退出后没人能记 unresolved：主会话的工具可以代记
	if (!isOwner && !(status === "unresolved" && ev.by === "main")) return;
	if (attempt !== cur.attempt || !DISPATCH_NEXT[String(cur.status)]?.includes(status)) return;
	const next: Ev = { ...cur, status };
	if (typeof ev.error === "string") next.error = ev.error;
	else delete next.error;
	replaceDelivery(l, line, next);
}

const hasText = (v: unknown) => typeof v === "string" && !!v.trim();
const hasList = (v: unknown) => Array.isArray(v) && v.some(hasText);
// 核销要有实质内容：汇报、正式产出、下一步，或卡住/等人时说清卡在哪、等谁。只改标题或只给一个状态词不算
function hasEvidence(f: Record<string, unknown>): boolean {
	if (hasText(f.report) || (Array.isArray(f.output_add) && f.output_add.length > 0) || hasList(f.artifacts_add) || hasText(f.next)) return true;
	const state = stateOf(typeof f.status === "string" ? f.status : "", typeof f.state === "string" ? f.state : undefined);
	if (state === "卡住") return hasText(f.waiting_on) || (typeof f.status === "string" && /^\S+?[（((]\s*\S/.test(f.status.trim()));
	return (state === "等你" || state === "等别人") && hasText(f.waiting_on);
}
// 记事项/任务时的 addresses 校验：只有本决定的 owner 会话，且决定已在 running 或 unresolved，并带实质内容；
// ack_decisions 只给旧决定用，指到新决定上要报错。返回给模型看的英文错误
export function addressError(l: Table, line: string, sid: string, fields: Record<string, unknown>): string | undefined {
	for (const k of strings(fields.ack_decisions)) if (dispatchOf(l, line, k)) return `ack_decisions cannot clear ${k}: it is a dispatched decision; use addresses with a report, output, next step or blocked reason.`;
	if (fields.addresses === undefined) return;
	if (!Array.isArray(fields.addresses) || fields.addresses.some(k => typeof k !== "string" || !k.trim())) return "addresses must be an array of decision keys.";
	const keys = strings(fields.addresses);
	for (const k of keys) {
		const d = dispatchOf(l, line, k);
		if (!d) return `addresses: ${k} is not a dispatched decision on ${line}.`;
		if (d.owner !== sid && !(fields.by === "main" && d.status === "unresolved")) return `addresses: ${k} can only be addressed by its owner session (the main session may only address an unresolved one).`;
		if (d.status !== "running" && d.status !== "unresolved") return `addresses: ${k} is ${String(d.status)}; only a running or unresolved decision can be addressed.`;
	}
	if (keys.length && !hasEvidence(fields)) return "addresses needs substantive evidence in the same call: report, output_add/artifacts_add, next, or a blocked state with the reason.";
}
function applyAddresses(l: Table, line: string, ev: Ev): void {
	if (ev.addresses === undefined || addressError(l, line, ev.sid, ev)) return;
	for (const k of strings(ev.addresses)) clearDelivery(l, line, k, true);
}

// 跨会话 queued → received → 显式核销；本会话 pending → sent / failed。
const deliveryKey = (ev: Ev) => (typeof ev.key === "string" && ev.key) || (typeof ev.decision_id === "string" && ev.decision_id) || String(ev.label ?? ev.ts);
function upsertDelivery(l: Table, line: string, ev: Ev): void {
	const key = deliveryKey(ev);
	if (l.dispatched.has(dispatchId(line, key))) return; // 旧事件碰不到新决定
	const list = (l.undelivered.get(line) ?? []).filter(u => deliveryKey(u) !== key);
	const queued = ev.status === "queued" || (ev.status === "failed" && ev.agent === "direct" && ev.error === "在任务会话之外答的");
	list.push({ ...ev, key, status: queued ? "queued" : ev.status === "pending" ? "pending" : "failed" });
	l.undelivered.set(line, list);
}
// 旧事件（sent/ack）只清旧记录，新决定只由 withdrawn 和 addresses 清
function clearDelivery(l: Table, line: string, key: string, dispatch = false): void {
	const cur = l.undelivered.get(line);
	if (!cur) return;
	const next = cur.filter(u => !(deliveryKey(u) === key && (u.dispatch !== undefined) === dispatch));
	if (next.length) l.undelivered.set(line, next);
	else l.undelivered.delete(line);
}
function canAckDelivery(l: Table, line: string, u: Ev, by: string): boolean {
	if (by === "direct:other") return false;
	if (!by) return true;
	if (by === "main" || by === "operator") return true;
	return by === String(u.agent ?? "") || by === (l.tasks.get(line)?.agent ?? "");
}
function ackDeliveries(l: Table, line: string, raw: unknown, by: string): void {
	const keys = new Set(strings(raw));
	if (!keys.size) return;
	const cur = l.undelivered.get(line);
	if (!cur) return;
	const next = cur.filter(u => !(u.dispatch === undefined && keys.has(deliveryKey(u)) && canAckDelivery(l, line, u, by)));
	if (next.length) l.undelivered.set(line, next);
	else l.undelivered.delete(line);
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
			const agent = typeof ev.agent === "string" ? ev.agent.trim() : "";
			if (agent && !t.usedAgents.includes(agent)) t.usedAgents.push(agent);
			if (typeof ev.report === "string") t.reportAt = ev.ts;
			const done = isDone(t.status);
			if (wasDone && !done) {
				delete t.closedAt;
				t.reopens = (t.reopens ?? 0) + 1;
			} else if (!wasDone && done) t.closedAt = ev.ts;
			const removed = new Set(strings(ev.watch_remove));
			t.watch = [...new Set([...t.watch, ...strings(ev.watch_add)])].filter(w => !removed.has(w));
			if (ev.after_add !== undefined || ev.after_remove !== undefined) t.after = changedRefs(t.after, ev.after_add, ev.after_remove);
			if (Array.isArray(ev.output_add) || Array.isArray(ev.output_remove)) t.outputs = changedOutputs(t.outputs, { add: ev.output_add as Output[] | undefined, remove: ev.output_remove as string[] | undefined });
			if (ev.ack_decisions !== undefined) ackDeliveries(l, line, ev.ack_decisions, String(ev.by ?? ""));
			applyAddresses(l, line, ev);
			break;
		}
		case "item": {
			const id = String(ev.id);
			taskOf(l, line);
			let byTask = l.items.get(line);
			if (!byTask) l.items.set(line, (byTask = new Map()));
			const next: Item = { ...(byTask.get(id) ?? { line, id, title: id, status: "" }), updated: ev.ts };
			for (const f of ["title", "status", "state", "waiting_on", "next", "chase", "pr", "source", "by", "report"] as const) {
				const v = ev[f];
				if (typeof v === "string") next[f] = v;
			}
			if (typeof ev.report === "string") next.reportAt = ev.ts;
			if (typeof ev.block_hash === "string") next.blockHash = ev.block_hash;
			if (typeof ev.block_hash === "string") {
				if (typeof ev.block_where === "string") next.blockWhere = ev.block_where;
				else delete next.blockWhere;
				if (ev.via_ask === true) next.viaAsk = true;
				else delete next.viaAsk;
			}
			if (ev.artifacts_add !== undefined || ev.artifacts_remove !== undefined) {
				const gone = new Set(strings(ev.artifacts_remove));
				next.artifacts = [...new Set([...(next.artifacts ?? []), ...strings(ev.artifacts_add)])].filter(a => !gone.has(a));
			}
			if (typeof ev.state === "string" && typeof ev.status !== "string") next.status = ev.state; // 只给了 state：status 跟着变，isDone 等老逻辑照常工作
			if (stateOf(next.status, next.state) !== "等别人") delete next.waiting_who;
			else if (Array.isArray(ev.waiting_who)) next.waiting_who = strings(ev.waiting_who);
			if (ev.after_add !== undefined || ev.after_remove !== undefined) next.after = changedRefs(next.after ?? [], ev.after_add, ev.after_remove);
			byTask.set(id, next);
			// 只有负责 agent 本人（或它的帮手）记账才清掉漏记提示；主会话或别人改事项不算
			if (String(ev.by ?? "").split(".")[0] === l.unrecorded.get(line)?.agent) l.unrecorded.delete(line);
			// 未送达/待核对的决定不随任意事项更新整任务清空，只在显式 ack_decisions 中按条核销
			if (ev.ack_decisions !== undefined) ackDeliveries(l, line, ev.ack_decisions, String(ev.by ?? ""));
			applyAddresses(l, line, ev);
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
		case "ask_link": {
			// 已有提问再覆盖一个事项：多个事项引用同一个提问编号，用户只答一次
			const ask = l.asks.get(Number(ev.n));
			if (ask && typeof ev.item === "string" && ev.item && !askItems(ask).includes(ev.item)) ask.items = [...(ask.items ?? []), ev.item];
			break;
		}
		case "ask_close": {
			const n = Number(ev.n), ask = l.asks.get(n);
			if (ev.by === "operator" && ask) for (const id of askItems(ask)) markAnswered(l, ask.line, id);
			l.asks.delete(n);
			break;
		}
		case "send_unknown":
			if (typeof ev.n === "number") l.sendUnknown.add(ev.n);
			break;
		case "decision":
			if (ev.dispatch !== undefined) foldDispatch(l, line, ev);
			if (ev.by === "dispatcher") break;
			l.decisions.push(ev);
			if (typeof ev.block_hash === "string") l.decidedBlocks.set(ev.block_hash, { ts: ev.ts, ...(typeof ev.n === "number" ? { n: ev.n } : {}), text: String(ev.text ?? "") });
			if (typeof ev.report === "string" && typeof ev.block_hash === "string" && typeof ev.body_hash === "string") l.decidedBodies.set(ev.report, { blockHash: ev.block_hash, bodyHash: ev.body_hash });
			if (typeof ev.release_hash === "string" && typeof ev.n === "number") l.releases.set(ev.n, { at: ev.ts, hash: ev.release_hash });
			if (typeof ev.release_class === "string") {
				// 旧日志没记 release_as：从原编号的发件箱记录恢复发送身份；恢复不了记空串，登记时不当成任何身份
				const as = typeof ev.release_as === "string" ? ev.release_as : (typeof ev.n === "number" ? l.sends.get(ev.n)?.send.as : undefined) ?? "";
				l.classReleases.set(`${line}\0${ev.release_class}`, { at: ev.ts, to: String(ev.release_to ?? ""), as });
			}
			// 在面板里对「等你」事项拍板：算答掉了，事项要再更新一次才重新等你
			if (ev.by === "operator" && typeof ev.item === "string") markAnswered(l, line, ev.item);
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
			if (ev.kind === "action" && typeof ev.n === "number") l.sent.set(ev.n, String(ev.link ?? ""));
			break;
		case "unrecorded":
			l.unrecorded.set(line, ev);
			break;
		case "undelivered":
			upsertDelivery(l, line, { ...ev, status: "failed" });
			break;
		case "delivery_received": {
			const keys = new Set(strings(ev.keys));
			for (const u of l.undelivered.get(line) ?? []) {
				if (u.dispatch === undefined && u.status === "queued" && keys.has(deliveryKey(u))) u.status = "received";
			}
			break;
		}
		case "work":
			foldWork(l, line, ev);
			break;
		case "work_control": {
			// 给 runner 的控制指令：挂在决定记录上（u.control），尝试号给了就必须是当前这次
			const d = dispatchOf(l, line, String(ev.key ?? ""));
			if (d && (typeof ev.attempt !== "string" || ev.attempt === d.attempt)) {
				const { control: _old, ...rest } = d;
				if (ev.result === "promoted") rest.dispatch = "steer";
				replaceDelivery(l, line, ev.control == null ? rest : { ...rest, control: ev.control });
			}
			break;
		}
		case "delivery":
			if (ev.status === "sent" || ev.status === "ack") clearDelivery(l, line, deliveryKey(ev));
			else upsertDelivery(l, line, ev);
			break;
	}
}

export function append(ev: Omit<Ev, "ts">): void {
	mkdirSync(dirname(EVENTS), { recursive: true });
	appendFileSync(EVENTS, `${JSON.stringify({ ts: new Date().toISOString(), ...ev })}\n`);
}

// 任务表的跨进程锁：几个 omp 进程和各自的定时器都会「读表 → 判断 → 记一笔」，排队做才不会各自读到旧表后做两遍。
// fn 要同步跑完。未指定 waitMs 时一直等待直到拿到锁（用于编号分配与拍板提交）；指定 waitMs 时超时返回 undefined（用于定时器轮询）。
// 持锁的进程崩了留下的锁文件，超过 LOCK_STALE_MS 后清掉；释放时核对 inode 避免误删新锁
const LOCK_STALE_MS = 10_000;
let lockDepth = 0;
const sameFile = (a: Stats, b: Stats | undefined) => !!b && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
const pause = (ms: number) => {
	try {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
	} catch {
		// 环境不支持同步等待：立刻重试
	}
};
export function withTableLock<T>(fn: () => T, opts?: { path?: string; waitMs?: undefined }): T;
export function withTableLock<T>(fn: () => T, opts: { path?: string; waitMs: number }): T | undefined;
export function withTableLock<T>(fn: () => T, opts: { path?: string; waitMs?: number } = {}): T | undefined {
	if (lockDepth > 0) return fn(); // 同一进程里嵌套调用：外层已经拿着锁
	const lock = opts.path ?? `${EVENTS}.lock`;
	const deadline = opts.waitMs === undefined ? undefined : Date.now() + opts.waitMs;
	mkdirSync(dirname(lock), { recursive: true });
	let held: Stats | undefined;
	for (;;) {
		try {
			writeFileSync(lock, `${process.pid} ${Date.now()}\n`, { flag: "wx" });
			held = statSync(lock, { throwIfNoEntry: false });
			break;
		} catch (err) {
			if ((err as { code?: string }).code !== "EEXIST") throw err;
			const cur = statSync(lock, { throwIfNoEntry: false });
			if (!cur) continue; // 刚好被释放：马上再拿
			if (Date.now() - cur.mtimeMs > LOCK_STALE_MS) {
				try {
					if (sameFile(cur, statSync(lock, { throwIfNoEntry: false }))) unlinkSync(lock);
				} catch {
					// 别的进程先清掉了
				}
				continue;
			}
			if (deadline !== undefined && Date.now() >= deadline) return undefined;
			pause(10 + Math.random() * 10);
		}
	}
	lockDepth++;
	try {
		return fn();
	} finally {
		lockDepth--;
		try {
			if (!held || sameFile(held, statSync(lock, { throwIfNoEntry: false }))) unlinkSync(lock);
		} catch {
			// 锁文件已经不在
		}
	}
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

export const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// 子代理的名字对应哪个未完成任务：比较任务登记的负责 agent；旧任务没登记的，按名字比较任务名（PROJ-123 ↔ Proj123）。
// 都对不上时去掉 omp 同名重派加的 -N 后缀再比一次（Proj123-2 → Proj123）：万一还是派出了带后缀的，规矩和任务卡照样给它。
// 对不上或有歧义返回 undefined
export const baseName = (name: string) => name.replace(/-\d+$/, "");
// 带 -N 后缀新派的负责 agent 记账成功后可改登记名，前提是新名字未被其他任务占用。
export function takeover(l: Table, recorder: string): Task | undefined {
	const task = taskOfAgent(l, recorder);
	return task?.agent && task.agent !== recorder && !agentTaken(l, recorder, task.name) ? task : undefined;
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
	const open = unaddressed(l, name);
	if (open.length) missing.push(`unaddressed operator decisions: ${open.join(", ")}`);
	if (!(change ? changedOutputs(t?.outputs ?? [], change).length : gate.outputs)) missing.push("no formal output; register at least one with output_add");
	if (missing.length) return `${name} cannot close as 完成: ${missing.join("; ")}.`;
}

export function closeBlocker(l: Table, name: string): string | undefined {
	const asks = taskAsks(l, name);
	if (asks.length) return `${name} still has unanswered questions: ${asks.map(a => `#${a.n}`).join(", ")}. Use tasktable_ask action=close or action=move before closing the task.`;
	const open = unaddressed(l, name);
	if (open.length) return `${name} still has unaddressed operator decisions: ${open.join(", ")}. Address each with addresses (from the owner session) or withdraw it before closing the task.`;
}

// 新决定没核销完（任何状态，包括失败）就不能关任务：用户的话还没落地
export function unaddressed(l: Table, name: string): string[] {
	return (l.undelivered.get(name) ?? []).filter(u => u.dispatch !== undefined).map(u => `${String(u.key)} (${String(u.status)})`);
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

// 任务换名或关闭后继续占用曾用名，保护会话历史和费用归属。
export const agentTaken = (l: Table, agent: string, exceptTask: string): boolean => {
	const key = squash(agent);
	if (!key) return false;
	return [...l.tasks.values()].some(t => t.name !== exceptTask && (squash(t.agent) === key || t.usedAgents.some(name => squash(name) === key)));
};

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

