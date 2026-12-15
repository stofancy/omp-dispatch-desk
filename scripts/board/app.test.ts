import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("./app.js", import.meta.url), "utf8");
const loadApp = (entry: string, extra: Record<string, unknown> = {}) => runInNewContext(`${script}\n;${entry}`, {
	document: { addEventListener() {}, querySelector: () => ({ addEventListener() {} }) },
	window: { addEventListener() {} },
	location: { hash: "#/" },
	setInterval() {},
	fetch: () => new Promise(() => {}),
	...extra,
});
const captureScroll = loadApp("captureScroll");
const renderTaskCost = loadApp(`tc => {
	costData = { available: true, tasks: [tc] };
	return taskCostTab({ name: tc.task });
}`);

test("总览分布按任务数画色带，不把同一任务的多个提问算成多个任务", () => {
	const render = loadApp(`(snapshot, filter) => {
		data = snapshot;
		tasks = new Map(snapshot.tasks.map(t => [t.name, t]));
		flt = filter;
		return pageNow();
	}`);
	const task = (name: string, ball: string) => ({
		name, ball, updated: "", items: [], outputs: [], counts: {}, progress: { closed: 0 },
		mine: { n: 0, asks: [], items: [] },
	});
	const snapshot = {
		today: "2026-12-03", generated: "2026-12-03T00:00:00Z", answered: [], actions: [],
		monitors: { tasks: {} },
		tasks: [
			{
				...task("A", "you"), mine: { n: 2, asks: [1, 2], items: [] },
				askLog: [{ n: 1, text: "先核对材料？" }, { n: 2, text: "今天发布？" }],
			},
			task("B", "none"), task("C", "none"),
		],
		stats: {
			open: 3, shut: 0, today: [], blocked: [], chase: [], review: [], odd: [],
			balls: { you: ["A"], us: [], them: [], none: ["B", "C"] },
			you: { n: 2, asks: 2, items: 0, tasks: [{ task: "A", asks: [1, 2], items: [] }] },
			holds: { you: { d: 2, v: 1 }, others: [], idle: 0 },
		},
	};
	const all = render(snapshot, null);
	expect(all).toContain('没关的任务 <b class="tot">3</b> 个');
	expect(all).toContain('data-flt="you" aria-pressed="false">有事等你<b>1</b>个');
	expect(all).toContain('data-flt="them" aria-pressed="false">等别人<b>0</b>个');
	expect(all.match(/class="s-\w+" style="flex:\d+"/g)).toEqual(['class="s-you" style="flex:1"', 'class="s-none" style="flex:2"']);
	expect(all).toContain('data-holdgo="你"');
	const filtered = render(snapshot, "none");
	expect(filtered).toContain('data-flt="none" aria-pressed="true">没人推<b>2</b>个');
	expect(filtered).toContain('class="band b-none"');
	expect(filtered).not.toContain('class="band b-you"');
});

test("没有等你事项、只有到期 watch PR 的任务，在催办到期筛选下直接显示 PR 链接", () => {
	const render = loadApp(`(snapshot, filter) => {
		data = snapshot;
		tasks = new Map(snapshot.tasks.map(t => [t.name, t]));
		flt = filter;
		return pageNow();
	}`);
	const prUrl = "https://github.com/o/r/pull/7";
	const snapshot = {
		today: "2026-12-03", generated: "2026-12-03T00:00:00Z", answered: [], actions: [],
		monitors: { tasks: {} },
		tasks: [{
			name: "P", ball: "none", updated: "", born: "2026-12-01T00:00:00Z",
			items: [], outputs: [], counts: {}, progress: { closed: 0 },
			mine: { n: 0, asks: [], items: [] },
		}],
		stats: {
			open: 1, shut: 0, today: [], blocked: [], review: [], odd: [],
			chase: [{ task: "P", id: "o/r#7", url: prUrl }],
			balls: { you: [], us: [], them: [], none: ["P"] },
			you: { n: 0, asks: 0, items: 0, tasks: [] },
			holds: { you: { d: 0, v: 0 }, others: [], idle: 0 },
		},
	};
	const html = render(snapshot, "chase");
	expect(html).toContain(`href="${prUrl}"`);
	expect(html).toContain(">o/r#7</a>");
});

type Card = { open?: string; scrollAsk?: string; y: number; hidden?: boolean };
function scrollBody(scrollTop: number, cards: Card[]) {
	const body = {
		scrollTop,
		clientHeight: 200,
		getBoundingClientRect: () => ({ top: 100 }),
		querySelectorAll: () => cards.map(({ y, hidden, ...dataset }) => ({
			dataset,
			getBoundingClientRect: () => {
				const top = 100 + y - body.scrollTop;
				return { top, bottom: top + (hidden ? 0 : 80), height: hidden ? 0 : 80 };
			},
		})),
	};
	return body;
}

test("多张提问卡关联同一事项时，刷新保留正在读的提问卡", () => {
	const cards = [{ scrollAsk: "1", y: 20 }, { scrollAsk: "2", y: 260 }, { scrollAsk: "3", y: 450 }]
		.map(card => ({ ...card, open: "P/T1" }));
	const restore = captureScroll(scrollBody(280, cards));
	const sameLayout = scrollBody(0, cards);
	restore(sameLayout);
	expect(sameLayout.scrollTop).toBe(280);
	const insertedAbove = scrollBody(0, cards.map(card => ({ ...card, y: card.y + 60 })));
	restore(insertedAbove);
	expect(insertedAbove.scrollTop).toBe(340);
});

test("唯一事项移位时跟随；消失、折叠或有重复时保留像素位置", () => {
	const row = { open: "P/T1", y: 260 };
	const restore = captureScroll(scrollBody(280, [row]));
	const moved = scrollBody(0, [{ ...row, y: 410 }]);
	restore(moved);
	expect(moved.scrollTop).toBe(430);
	for (const cards of [[], [{ ...row, y: 410, hidden: true }], [row, { ...row, y: 410 }]]) {
		const updated = scrollBody(0, cards);
		restore(updated);
		expect(updated.scrollTop).toBe(280);
	}
});

test("任务开销按页面精度显示分摊后的次数、金额、时长和 Token", () => {
	const tokens = { input: 38.400000000000006, output: 0, cacheRead: 0, cacheWrite: 0 };
	const bucket = { usd: 1.9200000000000002, sideUsd: 0.1, calls: 5.399999999999999, sideCalls: 0.3999999999999999, failed429: 0, genSec: 38.400000000000006, tokens };
	const html = renderTaskCost({
		task: "A", total: bucket, byRole: { owner: bucket, helpers: bucket, reviewers: bucket, mainShare: bucket },
		wallSec: 120, byModel: [], timing: { modelSec: bucket.genSec, toolSec: 0, userSec: 0 },
	});
	expect(html).toContain("含附带 $0.10（0.4 次）");
	expect(html).toContain("5.4 次 · 生成 38s");
	expect(html).toContain("输入 38.4");
	expect(html).toContain("$1.92");
	expect(html).not.toContain("5.399999999999999");
	expect(html).not.toContain("38.400000000000006");
});

test("事项没有审查轮次字段时，任务详情页、交付行和事项抽屉照常渲染", () => {
	const item = {
		id: "T1", title: "整理分支", status: "进行中", kind: "active", waitingOn: "", artifacts: [], updated: "2026-12-14T00:00:00Z",
		segs: [], after: [], who: [], hold: { d: [], v: [] }, idle: false,
	};
	const task = {
		name: "P", title: "父仓整理", agent: "P", goal: "", doneWhen: "", status: "进行中", watch: [], ball: "us", updated: "2026-12-14T00:00:00Z",
		born: "2026-12-13T00:00:00Z", reopens: 0, items: [item], outputs: [], askLog: [], proc: [], timeline: [], decisions: [], history: {},
		counts: {}, progress: { closed: 0 }, mine: { n: 0, asks: [], items: [] }, hold: [], tidy: [], gate: { asks: [], items: [], outputs: 0 },
	};
	const render = loadApp(`(snapshot) => {
		data = snapshot;
		tasks = new Map(snapshot.tasks.map(t => [t.name, t]));
		const drawerEl = { hidden: true, scrollTop: 0, innerHTML: "" };
		document.querySelector = s => (s === "#drawer" ? drawerEl : { addEventListener() {} });
		sel = "P/T1";
		drawer();
		return { page: pageTask("P", "items"), ship: shipRow({ ...snapshot.tasks[0], closed: true, status: "完成" }), drawerShown: !drawerEl.hidden };
	}`);
	const out = render({ today: "2026-12-14", generated: "2026-12-14T00:00:00Z", tasks: [task], stats: { chase: [] } });
	expect(out.page).toContain('data-item="P/T1"');
	expect(out.ship).toContain("过程产物 0");
	expect(out.drawerShown).toBe(true);
});

test("总览先拍板后动手，推荐选项有明确标记，且不显示无汇报文件的噪音", () => {
	const render = loadApp(`(snapshot) => {
		data = snapshot;
		tasks = new Map(snapshot.tasks.map(t => [t.name, t]));
		return pageNow();
	}`);
	const opened = "2026-12-14T10:00:00Z", updated = "2026-12-14T12:00:00Z";
	const base = { counts: {}, progress: { closed: 0, total: 1 }, outputs: [], proc: [], timeline: [], history: {}, hold: [], tidy: [], gate: { asks: [], items: [], outputs: 0 }, born: opened, reopens: 0 };
	const askTask = { ...base, name: "Release", title: "生产切换", status: "进行中", agent: "A", goal: "", doneWhen: "", watch: [], ball: "you", updated, closed: false, daily: false,
		items: [{ id: "T1", title: "确认灰度窗口", status: "等你", kind: "you", waitingOn: "", artifacts: [], updated, segs: [], after: [], who: [], hold: { d: [], v: [] }, idle: false }],
		askLog: [{ n: 101, text: "灰度窗口选哪个？", opened, item: "T1", options: [{ option: "今晚", consequence: "按时上线" }, { option: "明早", consequence: "顺延 12 小时" }], recommend: "明早", why: "不增加风险", state: "open", pend: { status: "汇报缺「要你定」块" } }],
		mine: { n: 1, asks: [101], items: [] } };
	const itemTask = { ...base, name: "Renew", title: "域名续费", status: "进行中", agent: "B", goal: "", doneWhen: "", watch: [], ball: "you", updated, closed: false, daily: false,
		items: [{ id: "T2", title: "核对续费清单", status: "等你", kind: "you", waitingOn: "", next: "核对后付款", artifacts: [], updated, segs: [], after: [], who: [], hold: { d: [], v: [] }, idle: false, pend: { status: "汇报缺「要你定」块" } }],
		askLog: [], mine: { n: 1, asks: [], items: ["T2"] } };
	const snapshot = { today: "2026-12-15", generated: "2026-12-15T01:00:00Z", answered: [], actions: [], monitors: { tasks: {} }, tasks: [askTask, itemTask],
		stats: { open: 2, shut: 0, today: [], blocked: [], chase: [], review: [], odd: [], balls: { you: ["Release", "Renew"], us: [], them: [], none: [] },
			you: { n: 2, asks: 1, items: 1, oldest: opened, tasks: [{ task: "Renew", asks: [], items: ["T2"] }, { task: "Release", asks: [101], items: [] }] },
			holds: { you: { d: 2, v: 0 }, others: [], idle: 0 } } };
	const html = render(snapshot);
	const decision = html.indexOf("灰度窗口选哪个？"), chore = html.indexOf("核对续费清单");
	expect(decision).toBeGreaterThan(-1);
	expect(chore).toBeGreaterThan(decision);
	expect(html).toContain('class="tk-kind">需要你拍板</span>');
	expect(html).toContain('class="opt-badge">推荐</span>');
	expect(html).toContain('data-copy="101 明早"');
	expect(html).toContain('data-act="focus-open"');
	expect(html).toContain('data-tray-key="ask:Release:101"');
	expect(html).toContain('tk-kind">需要你动手</span>');
	expect(html).not.toContain("没有汇报文件");
	expect(html).not.toMatch(/等了 \d+ (分钟|小时|天)前/);
});

test("专注队列按拍板先于动手排列，展示选项与只读边界提示", () => {
	const render = loadApp(`(snapshot) => {
		data = snapshot;
		tasks = new Map(snapshot.tasks.map(t => [t.name, t]));
		const list = pendingTickets().map(x => [x.type, x.key]);
		const first = focusHtml();
		focusKey = "item:Renew:T2";
		return { list, first, second: focusHtml() };
	}`);
	const opened = "2026-12-14T10:00:00Z", updated = "2026-12-14T12:00:00Z";
	const askTask = { name: "Release", title: "生产切换", ball: "you", updated, askLog: [{ n: 101, text: "灰度窗口选哪个？", opened, item: "T1", options: [{ option: "今晚", consequence: "按时上线" }, { option: "明早", consequence: "顺延 12 小时" }], recommend: "明早", why: "不增加风险", state: "open" }], items: [{ id: "T1", title: "确认灰度窗口", status: "等你", kind: "you", artifacts: [], updated }], mine: { n: 1, asks: [101], items: [] } };
	const itemTask = { name: "Renew", title: "域名续费", ball: "you", updated, askLog: [], items: [{ id: "T2", title: "核对续费清单", status: "等你", kind: "you", artifacts: [], next: "核对后付款", updated }], mine: { n: 1, asks: [], items: ["T2"] } };
	const snapshot = { today: "2026-12-15", generated: "2026-12-15T01:00:00Z", tasks: [askTask, itemTask], stats: { you: { n: 2, asks: 1, items: 1, oldest: opened, tasks: [{ task: "Renew", asks: [], items: ["T2"] }, { task: "Release", asks: [101], items: [] }] } } };
	const out = render(snapshot);
	expect(out.list).toEqual([["ask", "ask:Release:101"], ["item", "item:Renew:T2"]]);
	expect(out.first).toContain("灰度窗口选哪个？");
	expect(out.first).toContain("data-focus-copy=\"101 明早\"");
	expect(out.first).toContain("data-focus-advance=\"1\"");
	expect(out.first).toContain("推荐");
	expect(out.first).toContain("复制不会提交");
	expect(out.second).toContain("需要你动手");
	expect(out.second).toContain("data-focus-open=\"Renew/T2\"");
	expect(out.second).toContain("核对后付款");
});

test("离开后的回顾只统计真实变化", () => {
	const diff = loadApp("recapDiff");
	const prev = { ts: 1000, pending: ["ask:A:1", "item:A:T1"], closed: ["Old"], blocked: [] };
	const now = { ts: 1000 + 6 * 3600e3, pending: ["ask:A:1", "ask:B:2"], closed: ["Old", "New"], blocked: ["C/T1"] };
	expect(diff(prev, now)).toEqual({ gapMs: 6 * 3600e3, newPending: 1, cleared: 1, newClosed: 1, newBlocked: 1 });
	expect(diff(prev, { ...prev, ts: now.ts })).toEqual({ gapMs: 6 * 3600e3, newPending: 0, cleared: 0, newClosed: 0, newBlocked: 0 });
});

test("待发送托盘记住复制过的回复，待办离开后自动清理", () => {
	const store = new Map<string, string>();
	const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) };
	const run = loadApp(`(withAsk) => {
		const task = { name: "A", title: "任务 A", ball: "you", updated: "2026-12-14T12:00:00Z", askLog: [{ n: 101, text: "选哪个？", opened: "2026-12-14T10:00:00Z", state: "open", options: [{ option: "明早", consequence: "顺延" }, { option: "今晚", consequence: "按时" }], recommend: "明早" }], items: [], mine: { n: 1, asks: [101], items: [] } };
		const snap = (open) => ({ today: "2026-12-15", generated: "2026-12-15T01:00:00Z", tasks: [{ ...task, askLog: open ? task.askLog : [] }], stats: { you: { n: open ? 1 : 0, asks: open ? 1 : 0, items: 0, tasks: open ? [{ task: "A", asks: [101], items: [] }] : [] } } });
		replyTray = [];
		data = snap(true); tasks = new Map(data.tasks.map(t => [t.name, t]));
		addReply("ask:A:101", "A", "任务 A", 101, "选哪个？", "101 明早");
		const added = JSON.parse(localStorage.getItem(TRAY_KEY) || "[]");
		data = snap(false); tasks = new Map(data.tasks.map(t => [t.name, t]));
		reconcileTray();
		return { added, left: replyTray.length, stored: localStorage.getItem(TRAY_KEY), saved: added.length === 1 && added[0].reply === "101 明早" && added[0].no === 101 };
	}`, { localStorage });
	const out = run(true);
	expect(out.saved).toBe(true);
	expect(out.added[0].key).toBe("ask:A:101");
	expect(out.left).toBe(0);
	expect(out.stored).toBeNull();
});
