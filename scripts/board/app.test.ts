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
		return { page: pageTask("P", "items"), ship: shipRow({ ...snapshot.tasks[0], closed: true, status: "完成" }), drawerShown: !drawerEl.hidden, drawerHtml: drawerEl.innerHTML };
	}`);
	const out = render({ today: "2026-12-14", generated: "2026-12-14T00:00:00Z", tasks: [task], stats: { chase: [] } });
	expect(out.page).toContain('data-item="P/T1"');
	expect(out.ship).toContain("过程产物 0");
	expect(out.drawerShown).toBe(true);
	expect(out.drawerHtml).toContain('id="drawer-title"');
	expect(out.drawerHtml).not.toContain('role="dialog"');
});

test("事项抽屉的 dialog 语义在外层，包住整份内容", () => {
	const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
	expect(html).toContain('id="drawer" hidden role="dialog" aria-modal="true" aria-labelledby="drawer-title"');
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

test("回顾分开统计完成交付、取消、不归我们、仅关闭，并统一首页与交付页口径", () => {
	const run = loadApp(`(openSnap, closedSnap) => {
		const set = s => { data = s; tasks = new Map(s.tasks.map(t => [t.name, t])); };
		set(openSnap); const prev = deskSnapshot(); prev.ts -= 3600000;
		set(closedSnap); const diff = recapBetween(prev, collectDeskFacts());
		recap = diff;
		return { diff, banner: recapBanner(), today: todayDelivered().map(t => t.name), delivered: shut().map(t => t.name), all: closedAll().map(t => t.name), page: pageDone(), overview: pageNow(), shipClosed: shipRow(data.tasks.find(t => t.status === "closed")), shipCancelled: shipRow(data.tasks.find(t => t.status === "取消")) };
	}`);
	const mk = (name: string, status: string) => ({ name, title: name, status, closed: status !== "进行中", closedAt: "2026-12-15T01:00:00Z", updated: "2026-12-15T01:00:00Z", born: "2026-12-14T00:00:00Z", daily: false, ball: "you", items: [], askLog: [], outputs: [], prs: [], links: [], watch: [], proc: [], lacksOutput: false, counts: {}, progress: { closed: 0 }, mine: { n: 0, asks: [], items: [] }, hold: [], tidy: [], gate: { asks: [], items: [], outputs: 0 }, files: [], history: {}, timeline: [] });
	const open = { today: "2026-12-15", generated: "2026-12-15T01:00:00Z", answered: [], actions: [], monitors: { tasks: {}, health: [] }, tasks: [mk("Open", "进行中")], stats: { open: 1, shut: 0, today: [], blocked: [], chase: [], odd: [], prs: [], balls: { you: ["Open"], us: [], them: [], none: [] }, you: { n: 0, asks: 0, items: 0, tasks: [] }, holds: { you: { d: 0, v: 0 }, others: [], idle: 0 } } };
	const tasks = [mk("Done", "完成"), mk("Cancel", "取消"), mk("Else", "不归我们"), mk("Shut", "closed")];
	const closed = { ...open, tasks, stats: { ...open.stats, open: 0, shut: 4, today: tasks.map(t => t.name), balls: { you: [], us: [], them: [], none: [] }, holds: open.stats.holds } };
	const out = run(open, closed);
	expect(out.diff.delivered.map((x: any) => x.name)).toEqual(["Done"]);
	expect(out.diff.otherClosed.map((x: any) => x.kind).sort()).toEqual(["cancelled", "closed", "notours"]);
	expect(out.banner).toContain("<b>+1</b> 个交付");
	expect(out.banner).toContain("3</b> 个其他关闭");
	expect(out.banner).toContain("仅关闭");
	expect(out.banner).not.toContain("+4");
	expect(out.today).toEqual(["Done"]);
	expect(out.delivered).toEqual(["Done"]);
	expect(out.all.length).toBe(4);
	expect(out.overview).toContain("已交付 1 个");
	expect(out.overview).not.toContain("已交付 4 个");
	expect(out.page).toContain("已关闭 4 个任务");
	expect(out.page).toContain("只有明确“完成”的 1 个计入交付");
	expect(out.page).toContain("取消、不归我们和仅关闭共 3 个");
	expect(out.shipClosed).toContain("仅关闭");
	expect(out.shipCancelled).toContain("取消");
});

test("回顾以任务和标题识别正式产出，PR 区分状态变化、updated 动态和实际合并", () => {
	const make = (status: string, outputRef: string, pr: any[], seen = "2026-12-14T01:00:00Z") => ({
		name: "Live", title: "进行中的任务", status, closed: false, daily: false, updated: "2026-12-15T01:00:00Z", born: "2026-12-14T00:00:00Z", ball: "us",
		items: [], askLog: [], links: [], watch: [], proc: [], outputs: [{ kind: "文档", title: "方案", ref: outputRef }],
		prs: [{ url: "https://github.com/o/r/pull/7", label: "o/r#7", from: ["T1"], state: "open", updated: "2026-12-14T02:00:00Z", seen, ...pr[0] }],
		counts: {}, progress: { closed: 0 }, mine: { n: 0, asks: [], items: [] },
	});
	const snap = (task: any) => ({ today: "2026-12-15", generated: "2026-12-15T01:00:00Z", answered: [], actions: [], monitors: { tasks: {} }, tasks: [task], stats: { open: 1, shut: 0, today: [], blocked: [], chase: [], odd: [], prs: [], balls: { you: [], us: ["Live"], them: [], none: [] }, you: { n: 0, asks: 0, items: 0, tasks: [] }, holds: { you: { d: 0, v: 0 }, others: [], idle: 0 } } });
	const run = loadApp(`(seq) => {
		const set = s => { data = s; tasks = new Map(s.tasks.map(t => [t.name, t])); };
		set(seq[0]); const base = deskSnapshot(); base.ts -= 3600000;
		const out = [];
		for (let i = 1; i < seq.length; i++) { set(seq[i]); out.push(recapBetween(base, collectDeskFacts())); }
		// seen 单独变化：与当前状态相同的快照比较必须无变化
		set(seq[1]); const baseline2 = deskSnapshot(); baseline2.ts -= 3600000;
		set(seq[2]); out.push({ seenOnly: recapBetween(baseline2, collectDeskFacts()) });
		// 消失不推断合并：拔掉 PR 行，其余不变
		const removed = JSON.parse(JSON.stringify(seq[1])); removed.tasks[0].prs = [];
		const keep = deskSnapshot(); keep.ts -= 3600000; set(removed); out.push({ disappeared: recapBetween(keep, collectDeskFacts()) });
		return { out, storage: JSON.stringify(base) };
	}`);
	const liveOpen = snap(make("进行中", "lines/Live/v1.md", []));
	const liveRefUpdated = snap(make("进行中", "lines/Live/v2.md", [{ updated: "2026-12-14T03:00:00Z" }], "2026-12-14T09:00:00Z"));
	const liveClosed = snap(make("进行中", "lines/Live/v2.md", [{ state: "closed", updated: "2026-12-14T03:00:00Z" }]));
	const liveMerged = snap(make("进行中", "lines/Live/v2.md", [{ state: "merged", updated: "2026-12-14T03:00:00Z" }]));
	const liveSeenOnly = snap(make("进行中", "lines/Live/v2.md", [{ updated: "2026-12-14T03:00:00Z" }], "2026-12-15T08:00:00Z"));
	const out = run([liveOpen, liveRefUpdated, liveSeenOnly, liveClosed, liveMerged]);
	// 同标题换 ref 是更新，不是新增；PR updated 变化给「有动态」
	expect(out.out[0].outputs.map((x: any) => [x.title, x.change])).toEqual([["方案", "updated"]]);
	expect(out.out[0].prs.map((x: any) => [x.change, x.detail])).toEqual([["activity", "PR 更新时间有变化（不等于新提交）"]]);
	// seen 变化不算变化；状态变为 closed 是状态变化，不是合并
	expect(out.out[4].seenOnly).toBeNull();
	expect(out.out[0].outputs.some((x: any) => x.change === "added")).toBe(false);
	expect(out.out[2].prs.map((x: any) => x.change)).toEqual(["state"]);
	// 只有 state=merged 才叫实际合并
	expect(out.out[3].prs.map((x: any) => [x.change, x.label])).toEqual([["merged", "o/r#7"]]);
	expect(out.out[5].disappeared).toBeNull();
	// 本机快照不含标题、ref 或 PR URL
	expect(out.storage).not.toContain("github.com");
	expect(out.storage).not.toContain("方案");
	expect(out.storage).not.toContain("lines/Live");
	expect(JSON.parse(out.storage).v).toBe(3);
});

test("旧快照与坏行兼容：不崩溃，也不把旧快照里的当前 PR 猜成新增或合并", () => {
	const prev = { ts: Date.now() - 3600e3, pending: ["ask:A:1"], closed: ["OldDone"], blocked: [] };
	const facts = {
		ts: Date.now(), pending: [{ key: "ask:A:1" }, { key: "item:B:T1" }], blocked: [],
		ended: [{ name: "OldDone", kind: "done" }, { name: "NewCancel", kind: "cancelled" }, { name: "NewDone", kind: "done" }],
		prs: [{ url: "https://github.com/o/r/pull/1", hash: "h", task: "T", taskName: "任务", title: "PR", label: "o/r#1", sources: [], state: "merged", updated: "", fp: "x" }],
		outputs: [],
	};
	const diff = loadApp("recapBetween")(prev, facts);
	expect(diff.limited).toBe(true);
	expect(diff.newPending.length).toBe(1);
	expect(diff.delivered.map((x: any) => x.name)).toEqual(["NewDone"]);
	expect(diff.otherClosed.map((x: any) => x.name)).toEqual(["NewCancel"]);
	expect(diff.prs).toEqual([]);
	expect(diff.legacyPrs.map((x: any) => [x.label, x.change])).toEqual([["o/r#1", "merged"]]);
	const run = loadApp(`(bad) => {
		data = { today: "2026-12-15", generated: "2026-12-15T00:00:00Z", tasks: [], stats: { blocked: [], prs: [], you: { n: 0, tasks: [] } }, answered: [], actions: [] };
		tasks = new Map(); replyTray = [];
		const prev = { v: 3, ts: "bad", pending: [null, 7, "x"], blocked: "bad", ended: [null, ["x"], ["Good", "done"], "junk"], prs: [null, ["only"], ["T", "h", "open", "u", "fp"], "x"], outputs: [null, ["T"]] };
		const d = recapBetween(prev, collectDeskFacts());
		return { ok: !!d || d === null, bad };
	}`, {});
	expect(() => run("x")).not.toThrow();
});

test("总览与专注队列都先跨任务列拍板，再列动手，且归属与筛选不变", () => {
	const opened = "2026-12-14T10:00:00Z", updated = "2026-12-14T12:00:00Z";
	const item = { id: "T1", title: "A 的动手项", status: "等你", kind: "you", waitingOn: "", artifacts: [], updated, segs: [], after: [], who: [], hold: { d: [], v: [] }, idle: false };
	const a = { name: "A", title: "任务 A", status: "进行中", closed: false, daily: false, ball: "you", updated, born: opened, items: [item], askLog: [{ n: 101, text: "A 要拍板", opened, item: "T1", options: [{ option: "行", consequence: "继续" }], recommend: "行", state: "open" }], outputs: [], proc: [], counts: {}, progress: { closed: 0 }, mine: { n: 2, asks: [101], items: ["T1"] } };
	const b = { name: "B", title: "任务 B", status: "进行中", closed: false, daily: false, ball: "you", updated, born: opened, items: [], askLog: [{ n: 102, text: "B 要拍板", opened: "2026-12-14T11:00:00Z", options: [{ option: "好", consequence: "继续" }], recommend: "好", state: "open" }], outputs: [], proc: [], counts: {}, progress: { closed: 0 }, mine: { n: 1, asks: [102], items: [] } };
	const snapshot = { today: "2026-12-15", generated: "2026-12-15T01:00:00Z", answered: [], actions: [], monitors: { tasks: {} }, tasks: [a, b], stats: { open: 2, shut: 0, today: [], blocked: [], chase: [], odd: [], prs: [], balls: { you: ["A", "B"], us: [], them: [], none: [] }, you: { n: 3, asks: 2, items: 1, oldest: opened, tasks: [{ task: "A", asks: [101], items: ["T1"] }, { task: "B", asks: [102], items: [] }] }, holds: { you: { d: 3, v: 0 }, others: [], idle: 0 } } };
	const run = loadApp(`(snap, filter) => { data = snap; tasks = new Map(snap.tasks.map(t => [t.name, t])); flt = filter; return { html: pageNow(), list: pendingTickets().map(x => x.key) }; }`);
	const all = run(snapshot, null);
	const pos = (s: string) => all.html.indexOf(s);
	expect(pos('data-scroll-ask="101"')).toBeGreaterThan(-1);
	expect(pos('data-scroll-ask="102"')).toBeGreaterThan(pos('data-scroll-ask="101"'));
	expect(pos('data-scroll-item="A/T1"')).toBeGreaterThan(pos('data-scroll-ask="102"'));
	expect(all.html).toContain("3<span class=\"u\">件</span>");
	expect(all.html).toContain("2 个任务");
	expect(all.html.indexOf("先拍板 · 2")).toBeLessThan(all.html.indexOf("再动手 · 1"));
	expect(all.html).toContain("data-scroll-item=\"A/T1\"");
	expect(all.list).toEqual(["ask:A:101", "ask:B:102", "item:A:T1"]);
	const none = run(snapshot, "none");
	expect(none.html).not.toContain('data-scroll-ask="101"');
	expect(none.html).not.toContain("先拍板 · 2");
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

test("两条复制路径都失败时不亮「已复制」、不进待发送托盘，并展示可手动选中的完整回复", async () => {
	const els = new Map<string, any>();
	const el = (id: string): any => {
		if (!els.has(id)) {
			const cls = new Set<string>();
			els.set(id, { hidden: true, innerHTML: "", value: "", textContent: "", style: {}, dataset: {}, classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c), contains: (c: string) => cls.has(c), has: (c: string) => cls.has(c) }, focus() {}, select() {}, setSelectionRange() {}, addEventListener() {}, closest: () => null, setAttribute() {}, append() {}, remove() {} });
		}
		return els.get(id);
	};
	let clickHandler: (e: unknown) => Promise<unknown> = async () => {};
	const makeDoc = (execResult: boolean) => ({
		addEventListener: (type: string, fn: any) => { if (type === "click") clickHandler = fn; },
		querySelector: (s: string) => el(s),
		querySelectorAll: () => [],
		getElementById: (id: string) => el(`#${id}`),
		createElement: () => ({ ...el("textarea"), style: {}, remove() {} }),
		execCommand: () => execResult,
		body: el("body"),
		activeElement: null,
	});
	const reply = "101 明早，并附上较长的补充说明，确保弹层里是完整回复而不是被截断的提示";
	const run = async (execResult: boolean, clipboard: unknown) => {
		els.clear();
		const tray = loadApp(`(() => {
			replyTray = [];
			data = { stats: { you: { tasks: [] } }, tasks: [] };
			tasks = new Map();
			return () => replyTray.map(e => e.key);
		})()`, { document: makeDoc(execResult), navigator: { clipboard }, clearTimeout, setTimeout });
		const btn = el("#btn");
		btn.dataset = { copy: reply, trayKey: "ask:A:101", trayTask: "A", trayName: "任务 A", trayNo: "101", trayTitle: "选哪个？" };
		btn.closest = (s: string) => (s.includes("[data-copy]") ? btn : null);
		const ev = { target: { id: "btn", closest: btn.closest } };
		await clickHandler(ev);
		return { btn, pop: el("#pop"), toast: el("#toast"), tray: tray() };
	};
	// 非安全上下文：没有 navigator.clipboard，execCommand 也返回 false
	const failed = await run(false, undefined);
	expect(failed.btn.classList.contains("copied")).toBe(false);
	expect(failed.toast.textContent).toBe("复制失败：请手动复制");
	expect(failed.pop.hidden).toBe(false);
	expect(failed.pop.innerHTML).toContain(reply);
	expect(failed.tray).toEqual([]);
	// 剪贴板 API 拒绝，execCommand 也失败：同样不算复制成功
	const rejected = await run(false, { writeText: async () => { throw new Error("denied"); } });
	expect(rejected.btn.classList.contains("copied")).toBe(false);
	expect(rejected.toast.textContent).toBe("复制失败：请手动复制");
	expect(rejected.tray).toEqual([]);
	// 降级路径成功：亮起成功态
	const fallback = await run(true, undefined);
	expect(fallback.btn.classList.contains("copied")).toBe(true);
	expect(fallback.toast.textContent).toContain("已复制");
	expect(fallback.tray).toEqual(["ask:A:101"]);
});
