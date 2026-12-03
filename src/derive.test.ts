import { expect, test } from "bun:test";
import { ballOf, holdOfItem, holdStats, liveTasks, mineOf, pendingByTask, stats } from "./derive";
import { foldEvents } from "./table";

const fixture = (...events: [kind: string, line: string, fields?: Record<string, unknown>][]) => foldEvents(events.map(([kind, line, fields], n) => JSON.stringify({ ts: new Date(Date.UTC(2026, 11, 3, 12, 0, n)).toISOString(), sid: "s", kind, line, ...fields })));

test("等你的事项：未答提问代算；用户答后要等事项再更新；撤回不代算", () => {
	const l = fixture(
		["task", "A", { status: "完成" }],
		["item", "A", { id: "T1", state: "等你" }], ["ask", "A", { n: 1, item: "T1" }],
		["item", "A", { id: "T2", state: "等你" }], ["ask", "A", { n: 2, item: "T2" }], ["ask_close", "A", { n: 2, by: "operator" }],
		["item", "A", { id: "T3", state: "等你" }], ["ask", "A", { n: 3, item: "T3" }], ["ask_close", "A", { n: 3, by: "operator" }], ["item", "A", { id: "T3", next: "请再确认" }],
		["item", "A", { id: "T4", state: "等你" }], ["ask", "A", { n: 4, item: "T4" }], ["ask_close", "A", { n: 4, by: "model" }],
	);
	const m = mineOf(l, "A");
	expect([m.n, m.asks.map(a => a.n), m.items.map(i => i.id)]).toEqual([3, [1], ["T3", "T4"]]);
});

test("分组按最早的事项或提问排；只有提问的日常也算没关", () => {
	const l = fixture(["task", "B"], ["item", "A", { id: "T1", state: "等你" }], ["ask", "日常", { n: 2 }], ["ask", "B", { n: 1 }]);
	expect(pendingByTask(l).map(g => g.task)).toEqual(["A", "日常", "B"]);
	expect(liveTasks(l).map(t => t.name)).toContain("日常");
});

test("轮到谁按等你、在做、等别人、没人推的优先级分段", () => {
	const l = fixture(
		["ask", "A", { n: 1 }], ["item", "A", { id: "T1", state: "卡住" }],
		["item", "B", { id: "T1", state: "等别人" }], ["item", "B", { id: "T2", state: "待审查" }],
		["item", "C", { id: "T1", state: "等别人" }], ["item", "C", { id: "T2", state: "搁置" }],
		["item", "D", { id: "T1", state: "搁置" }],
	);
	expect(["A", "B", "C", "D"].map(t => ballOf(l, t))).toEqual(["you", "us", "them", "none"]);
});

test("搁置事项沿前置事项找卡点，等多人分别归属；前置进行中不归人", () => {
	const l = fixture(
		["item", "A", { id: "T1", state: "等别人", waiting_who: ["Bo", "Li"] }],
		["item", "B", { id: "T1", state: "搁置", after_add: ["A/T1"] }],
		["item", "B", { id: "T2", state: "进行中", after_add: ["A/T1"] }],
		["item", "B", { id: "T3", state: "搁置", after_add: ["T1"] }],
		["item", "B", { id: "T4", state: "搁置", after_add: ["T2"] }],
	);
	const items = l.items.get("B")!;
	expect(holdOfItem(l, "B", items.get("T3")!)).toEqual({ d: [], v: ["Bo", "Li"] });
	expect(holdOfItem(l, "B", items.get("T4")!)).toEqual({ d: [], v: [] });
});

test("归属汇总：同人的多条依赖对同一线只算一次；前置全关闭才算没人挡", () => {
	const l = fixture(
		["task", "A"], ["task", "Unstarted", { after_add: ["A"] }], ["task", "Closed", { status: "取消" }], ["task", "Ready", { after_add: ["Closed"] }],
		["item", "A", { id: "T1", state: "等别人", waiting_who: ["Bo"] }], ["item", "A", { id: "T2", state: "等别人", waiting_who: ["Bo"] }],
		["item", "A", { id: "T3", state: "搁置", after_add: ["T1", "T2"] }], ["item", "A", { id: "T4", state: "完成" }],
		["item", "A", { id: "T5", state: "搁置", after_add: ["T4"] }],
	);
	expect(holdStats(l)).toMatchObject({ others: [{ name: "Bo", d: 2, v: 2 }], idle: 2 });
});

test("账面整理：漏记进展、关闭后残留、完成但缺产出各算一次，再列事项理由", () => {
	const l = fixture(
		["task", "Open"], ["unrecorded", "Open", { agent: "Owner", handback: "有进展" }], ["item", "Open", { id: "T1", title: "等回复", state: "等别人" }],
		["task", "Shut", { status: "完成" }], ["ask", "Shut", { n: 1 }], ["item", "Shut", { id: "T1", state: "卡住" }],
		["task", "Cancelled", { status: "取消" }],
	);
	const s = stats(l, "2026-12-03");
	expect(s.odd).toEqual(expect.arrayContaining([
		{ task: "Open", text: expect.stringContaining("有进展」后没更新任务表") },
		{ task: "Open", text: expect.stringContaining("没登记等的是谁") },
		{ task: "Shut", text: "已记完成，但还有 1 个提问、1 个事项没关" },
		{ task: "Shut", text: "已记完成，还没登记正式产出" },
	]));
	expect(s.odd).toHaveLength(4);
	expect(s.blocked).toEqual([]);
	expect(s.today).toEqual(["Shut"]);
});

test("任务建了搁置事项后仍继承任务级硬依赖，不误计入没人推", () => {
	const l = fixture(
		["task", "A"], ["item", "A", { id: "T1", state: "等别人", waiting_who: ["Bo"] }],
		["task", "B", { after_add: ["A"] }], ["item", "B", { id: "T1", state: "搁置" }],
	);
	expect(holdOfItem(l, "B", l.items.get("B")!.get("T1")!)).toEqual({ d: [], v: ["Bo"] });
	expect(holdStats(l)).toMatchObject({ others: [{ name: "Bo", d: 1, v: 1 }], idle: 0 });
});
