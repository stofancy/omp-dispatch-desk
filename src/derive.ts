import { type PrStatus, isFinal, prLabel, prRefs, readPrStatus, taskPrs } from "./prs";
import { type Ask, type Item, type State, type Table, type Task, GENERAL, askItems, TIDY_KINDS, blankTask, isDone, itemRef, localDay, isFinished, openTasks, stateOf, taskAsks, tidyItems } from "./table";

// 认不出的旧写法按字面粗分，分不出的算进行中，账面仍会提醒整理。
export type Kind = "you" | "blocked" | "waiting" | "active" | "parked" | "done" | "cancelled" | "notours";
const KIND_OF_STATE: Record<State, Kind> = { 进行中: "active", 等你: "you", 等别人: "waiting", 卡住: "blocked", 搁置: "parked", 完成: "done", 取消: "cancelled", 不归我们: "notours" };
export const isClosedKind = (k: Kind) => k === "done" || k === "cancelled" || k === "notours";
export function kindOf(status: string, state?: string): Kind {
	const st = stateOf(status, state);
	if (st) return KIND_OF_STATE[st];
	const s = status.trim();
	if (/^cancelled/i.test(s)) return "cancelled";
	if (isDone(s)) return "done";
	if (/blocked/i.test(s)) return "blocked";
	if (/要用户定|待你|等 ?Parker/i.test(s)) return "you";
	if (/待验收|做完|审查/.test(s)) return "active";
	if (/等待|waiting/i.test(s)) return "waiting";
	return "active";
}
const itemKind = (i: Item) => kindOf(i.status, i.state);
// 事项还要用户亲自定或动手（批示台、常驻区和看板计数共用这一个判断）：
// - 用户答掉以后，进度、证据、下一步的更新都不重开；只有汇报开头换了新块（新问题、新动手项）才重新等你
// - 调度模式下的「要你定」只经编号提问拍板，事项本身不出卡
// - 「要你做」块的「在哪」指向的 PR 都已合并或关闭：这个动作就在那个 PR 上，外部状态已满足，不再等用户。
//   只看块本身绑定的 PR：事项字段 pr 挂着已合并的 PR、块里是别的动作（如合并后到本机切回 main）时照常等你
export function waitsOnOperator(l: Table, i: Item, prs: Map<string, PrStatus> = readPrStatus()): boolean {
	if (itemKind(i) !== "you" || i.viaAsk) return false;
	const key = `${i.line}/${i.id}`;
	if (l.answered.has(key) && l.answered.get(key) === (i.blockHash ?? "")) return false;
	const refs = prRefs(i.blockWhere ?? "");
	return !(refs.length && refs.every(r => isFinal(prs.get(r.key))));
}

export function mineOf(l: Table, task: string, prs: Map<string, PrStatus> = readPrStatus()): { asks: Ask[]; items: Item[]; n: number } {
	const asks = taskAsks(l, task);
	const linked = new Set(asks.flatMap(askItems));
	const items: Item[] = [];
	for (const i of l.items.get(task)?.values() ?? []) if (!linked.has(i.id) && waitsOnOperator(l, i, prs)) items.push(i);
	return { asks, items, n: asks.length + items.length };
}

type Ball = "you" | "us" | "them" | "none";
export function ballOf(l: Table, task: string): Ball {
	return mineOf(l, task).n ? "you" : ballWithoutMine(l, task);
}

function ballWithoutMine(l: Table, task: string): Exclude<Ball, "you"> {
	let waiting = false;
	for (const i of l.items.get(task)?.values() ?? []) {
		const kind = itemKind(i);
		if (kind === "blocked" || kind === "active") return "us";
		if (kind === "waiting") waiting = true;
	}
	return waiting ? "them" : "none";
}

export function liveTasks(l: Table): Task[] {
	const tasks = openTasks(l);
	if (taskAsks(l, GENERAL).length || [...(l.items.get(GENERAL)?.values() ?? [])].some(i => !isClosedKind(itemKind(i)))) tasks.push(l.tasks.get(GENERAL) ?? blankTask(GENERAL));
	return tasks;
}

export interface PendingGroup { task: string; title: string; asks: Ask[]; items: Item[] }
const oldestOf = (group: PendingGroup) => {
	let at: string | undefined;
	for (const a of group.asks) if (!at || Date.parse(a.opened) < Date.parse(at)) at = a.opened;
	for (const i of group.items) if (!at || Date.parse(i.updated) < Date.parse(at)) at = i.updated;
	return at!;
};
export function pendingByTask(l: Table): PendingGroup[] {
	const names = new Set(l.tasks.keys());
	for (const a of l.asks.values()) names.add(a.line);
	const groups: PendingGroup[] = [];
	for (const task of names) {
		const { asks, items, n } = mineOf(l, task);
		if (n) groups.push({ task, title: l.tasks.get(task)?.title ?? "", asks, items });
	}
	return groups.sort((a, b) => Date.parse(oldestOf(a)) - Date.parse(oldestOf(b)));
}

const YOU = "你", BLOCKED = "卡住", UNKNOWN = "没写清等谁";
export interface ItemHold { d: string[]; v: string[] }
function directHold(l: Table, i: Item, kind: Kind): string[] {
	for (const a of l.asks.values()) if (a.line === i.line && askItems(a).includes(i.id)) return [YOU];
	if (waitsOnOperator(l, i)) return [YOU];
	if (kind === "waiting") return i.waiting_who?.length ? [...new Set(i.waiting_who)] : [UNKNOWN];
	return kind === "blocked" ? [BLOCKED] : [];
}
function collectHeldItem(l: Table, i: Item, names: Set<string>, seenItems: Set<Item>, seenTasks: Set<string>): void {
	const kind = itemKind(i);
	if (isClosedKind(kind) || seenItems.has(i)) return;
	seenItems.add(i);
	const direct = directHold(l, i, kind);
	for (const name of direct) names.add(name);
	if (!direct.length && kind === "parked") {
		for (const ref of i.after ?? []) {
			const pred = itemRef(l, i.line, ref);
			if (pred) collectHeldItem(l, pred, names, seenItems, seenTasks);
		}
		for (const name of l.tasks.get(i.line)?.after ?? []) {
			const pred = l.tasks.get(name);
			if (pred) collectHeldTask(l, pred, names, seenTasks, seenItems);
		}
	}
}

function collectHeldTask(l: Table, t: Task, names: Set<string>, seenTasks: Set<string>, seenItems: Set<Item>): void {
	if (isDone(t.status) || seenTasks.has(t.name)) return;
	seenTasks.add(t.name);
	const items = l.items.get(t.name);
	if (taskAsks(l, t.name).some(a => !askItems(a).some(id => items?.has(id)))) names.add(YOU);
	if (items?.size) {
		for (const i of items.values()) collectHeldItem(l, i, names, seenItems, seenTasks);
	} else {
		for (const name of t.after) {
			const pred = l.tasks.get(name);
			if (pred) collectHeldTask(l, pred, names, seenTasks, seenItems);
		}
	}
}

export function holdOfItem(l: Table, task: string, item: Item): ItemHold {
	const kind = itemKind(item);
	if (isClosedKind(kind)) return { d: [], v: [] };
	const d = directHold(l, item, kind);
	const taskAfter = l.tasks.get(task)?.after ?? [];
	if (d.length || kind !== "parked" || (!item.after?.length && !taskAfter.length)) return { d, v: [] };
	const via = new Set<string>(), seenItems = new Set([item]), seenTasks = new Set([task]);
	for (const ref of item.after ?? []) {
		const pred = itemRef(l, task, ref);
		if (pred) collectHeldItem(l, pred, via, seenItems, seenTasks);
	}
	for (const name of taskAfter) {
		const pred = l.tasks.get(name);
		if (pred) collectHeldTask(l, pred, via, seenTasks, seenItems);
	}
	return { d, v: [...via] };
}

export function holdOfTask(l: Table, task: Task): string[] {
	const names = new Set<string>();
	collectHeldTask(l, task, names, new Set(), new Set());
	return [...names];
}

export function itemIdle(l: Table, task: string, i: Item): boolean {
	if (itemKind(i) !== "parked") return false;
	const itemsClear = (i.after ?? []).every(ref => {
		const pred = itemRef(l, task, ref);
		return !pred || isClosedKind(itemKind(pred));
	});
	const tasksClear = (l.tasks.get(task)?.after ?? []).every(name => {
		const pred = l.tasks.get(name);
		return !pred || isDone(pred.status);
	});
	return itemsClear && tasksClear;
}
export function taskIdle(l: Table, t: Task): boolean {
	return t.name !== GENERAL && !isDone(t.status) && !l.items.get(t.name)?.size && t.after.every(name => {
		const pred = l.tasks.get(name);
		return !pred || isDone(pred.status);
	});
}

type HoldCount = { d: number; v: number };
function countHolds(l: Table, live: Task[], youCount: number): { you?: HoldCount; others: Array<{ name: string } & HoldCount>; idle: number } {
	const counts = new Map<string, HoldCount>();
	const bump = (name: string, field: keyof HoldCount) => {
		let count = counts.get(name);
		if (!count) counts.set(name, (count = { d: 0, v: 0 }));
		count[field]++;
	};
	let idle = 0;
	for (const t of live) {
		const items = l.items.get(t.name);
		if (items?.size) for (const i of items.values()) {
			const h = holdOfItem(l, t.name, i);
			for (const name of h.d) if (name !== YOU) bump(name, "d");
			for (const name of h.v) bump(name, "v");
			if (itemIdle(l, t.name, i)) idle++;
		}
		else if (t.name !== GENERAL) {
			// 本任务的提问本身有一条线，不能再算作压在这条任务线上。
			const via = new Set<string>();
			for (const name of t.after) {
				const pred = l.tasks.get(name);
				if (pred) for (const held of holdOfTask(l, pred)) via.add(held);
			}
			for (const name of via) bump(name, "v");
			if (taskIdle(l, t)) idle++;
		}
	}
	const youIndirect = counts.get(YOU)?.v ?? 0;
	counts.delete(YOU);
	return {
		you: youCount || youIndirect ? { d: youCount, v: youIndirect } : undefined,
		others: [...counts].map(([name, count]) => ({ name, ...count })).sort((a, b) => b.d - a.d || b.v - a.v),
		idle,
	};
}
export function holdStats(l: Table) {
	return countHolds(l, liveTasks(l), pendingByTask(l).reduce((n, g) => n + g.asks.length + g.items.length, 0));
}

export const lacksOutput = (t: Task, outputsSince = "") => !t.outputs.length && isFinished(t.status) && (!outputsSince || !!t.closedAt && localDay(t.closedAt) >= outputsSince);
export interface Ref { task: string; id: string; url?: string }
// 在途 PR：任务挂着、轮询记下的状态还是 open 的（没读到状态的不算在途，结束时会现查）。
// items 为空 = 只在 watch / 产出里，没有事项在追：最后动静超过 PR_CHASE_DAYS 天就算催办到期
export const PR_CHASE_DAYS = 2;
export interface OpenPr { task: string; url: string; label: string; items: string[]; closed: boolean; due: boolean }
export function openPrs(l: Table, prStatus: Map<string, PrStatus>, day: string): OpenPr[] {
	const out: OpenPr[] = [];
	const cutoff = Date.parse(`${day}T23:59:59`) - PR_CHASE_DAYS * 864e5;
	for (const t of l.tasks.values()) {
		for (const pr of taskPrs(l, t.name)) {
			const st = prStatus.get(pr.key);
			if (st?.state !== "open") continue;
			const items = pr.from.filter(f => f !== "watch" && f !== "产出");
			const closed = isDone(t.status);
			const last = Date.parse(st.updated ?? st.since ?? "");
			out.push({ task: t.name, url: pr.url, label: prLabel(pr), items, closed, due: !closed && !items.length && !Number.isNaN(last) && last <= cutoff });
		}
	}
	return out;
}
// 用户自己开着、哪个任务都没挂的 PR
export function unattachedPrs(l: Table, prStatus: Map<string, PrStatus>): string[] {
	const attached = new Set<string>();
	for (const t of l.tasks.values()) for (const pr of taskPrs(l, t.name)) attached.add(pr.key);
	return [...prStatus.entries()].filter(([k, s]) => s.state === "open" && s.mine && !attached.has(k)).map(([k, s]) => s.url ?? k);
}

export function stats(l: Table, day: string, outputsSince = "", prStatus: Map<string, PrStatus> = new Map()) {
	const live = liveTasks(l), groups = pendingByTask(l);
	const you = {
		n: 0, asks: 0, items: 0, oldest: groups.length ? oldestOf(groups[0]) : undefined,
		tasks: groups.map(g => ({ task: g.task, asks: g.asks.map(a => a.n), items: g.items.map(i => i.id) })),
	};
	for (const g of groups) {
		you.asks += g.asks.length;
		you.items += g.items.length;
	}
	you.n = you.asks + you.items;
	const balls: Record<Ball, string[]> = { you: groups.map(g => g.task), us: [], them: [], none: [] };
	const waitingTasks = new Set(balls.you);
	const blocked: Ref[] = [], chase: Ref[] = [];
	for (const { name: task } of live) {
		if (!waitingTasks.has(task)) balls[ballWithoutMine(l, task)].push(task);
		for (const i of l.items.get(task)?.values() ?? []) {
			const kind = itemKind(i);
			if (isClosedKind(kind)) continue;
			if (kind === "blocked") blocked.push({ task, id: i.id });
			if (i.chase && i.chase <= day) chase.push({ task, id: i.id });
		}
	}
	const odd: Array<{ task: string; text: string }> = [], closedToday: Task[] = [];
	const prs = openPrs(l, prStatus, day);
	for (const p of prs) {
		if (p.closed) odd.push({ task: p.task, text: `任务已关闭，但挂着的 PR 还没合并：${p.url}（处理办法等你定）` });
		else if (!p.items.length) odd.push({ task: p.task, text: `PR 只登记在 watch 或产出里，没有事项在追：${p.url}；建一个事项记等别人、等谁和催办日期` });
		if (p.due) chase.push({ task: p.task, id: p.label, url: p.url }); // 没有事项：id 是 PR 短名，看板按 url 显示
	}
	for (const url of unattachedPrs(l, prStatus)) odd.push({ task: GENERAL, text: `PR 没挂任何任务：${url}；挂到对应任务的事项 pr 字段` });
	let shut = 0;
	const liveNames = new Set(live.map(t => t.name));
	for (const t of l.tasks.values()) {
		const task = t.name;
		if (task !== GENERAL && isDone(t.status)) {
			shut++;
			if (isFinished(t.status) && t.closedAt && localDay(t.closedAt) === day) closedToday.push(t);
			const asks = taskAsks(l, task).length;
			let items = 0;
			for (const i of l.items.get(task)?.values() ?? []) if (!isClosedKind(itemKind(i))) items++;
			if (asks || items) odd.push({ task, text: `${isFinished(t.status) ? "已记完成" : "任务已关闭"}，但还有 ${asks} 个提问、${items} 个事项没关` });
			if (lacksOutput(t, outputsSince)) odd.push({ task, text: "已记完成，还没登记正式产出" });
		} else if (liveNames.has(task) && task !== GENERAL) {
			const missed = l.unrecorded.get(task);
			if (missed) odd.push({ task, text: `${missed.agent} ${new Date(missed.ts).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" })} 交回「${missed.handback}」后没更新任务表，这里显示的可能是旧状态` });
		}
		// 事项本身没关就仍要整理，所在任务是否已经关闭不改变这一点。
		for (const { item, kind, reasons } of tidyItems(l, task, day)) odd.push({ task, text: `${item.id} ${item.title}：${TIDY_KINDS[kind]}（${reasons.join("；")}）` });
	}
	return {
		you, blocked, chase, balls, prs,
		open: balls.you.length + balls.us.length + balls.them.length + balls.none.length,
		shut, today: closedToday.sort((a, b) => Date.parse(b.closedAt!) - Date.parse(a.closedAt!)).map(t => t.name),
		odd, holds: countHolds(l, live, you.n),
	};
}
