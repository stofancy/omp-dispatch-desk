import { expect, test } from "bun:test";
import { pendingByTask } from "./derive";
import { addressError, afterError, afterHint, agentTaken, askBlocker, checkItemState, closeBlocker, doneBlocker, foldEvents, isDone, isFinished, liveWatch, openTasks, stateOf, takeover, taskOfAgent, tidyItems, withTableLock } from "./table";

let n = 0;
const ev = (kind: string, line: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: new Date(Date.UTC(2026, 10, 18, 0, 0, n++)).toISOString(), sid: "s", kind, line, ...extra });

test("任务记录：后写的字段覆盖先写的，没传的保留；盯的外部输入可加可减", () => {
	const l = foldEvents([
		ev("task", "PROJ-1", { agent: "Proj1", goal: "修登录", done_when: "bun test 通过", watch_add: ["https://x.slack.com/archives/C1/p1700000000000100", "PROJ-1"] }),
		ev("task", "PROJ-1", { goal: "修登录和登出", watch_add: ["https://github.com/o/r/pull/7"], watch_remove: ["PROJ-1"] }),
	]);
	expect(l.tasks.get("PROJ-1")).toMatchObject({
		recorded: true,
		agent: "Proj1",
		goal: "修登录和登出",
		doneWhen: "bun test 通过",
		watch: ["https://x.slack.com/archives/C1/p1700000000000100", "https://github.com/o/r/pull/7"],
	});
});

test("未完成的任务：登记过的算；只有事项的旧任务有未完成事项才算；日常和已完成的不算", () => {
	const l = foldEvents([
		ev("task", "A", { agent: "TaskA", done_when: "x" }),
		ev("task", "B", { agent: "TaskB", done_when: "x" }),
		ev("task", "B", { status: "完成" }),
		ev("item", "OLD-1", { id: "T1", status: "进行中" }),
		ev("item", "OLD-2", { id: "T1", status: "完成" }),
		ev("item", "日常", { id: "T1", status: "进行中" }),
	]);
	expect(openTasks(l).map(t => t.name).sort()).toEqual(["A", "OLD-1"]);
	expect(l.tasks.get("OLD-1")?.recorded).toBe(false);
});

test("子代理的名字对到任务：登记的名字精确比较；旧任务按任务名比较；已完成的任务对不上", () => {
	const l = foldEvents([
		ev("task", "注意力统计", { agent: "AttnStats", done_when: "x" }),
		ev("item", "OLD-12", { id: "T1", status: "进行中" }),
		ev("task", "DONE", { agent: "DoneOne", done_when: "x", status: "完成" }),
	]);
	expect(taskOfAgent(l, "AttnStats")?.name).toBe("注意力统计");
	expect(taskOfAgent(l, "attnstats")).toBeUndefined();
	expect(taskOfAgent(l, "Old12")?.name).toBe("OLD-12");
	expect(taskOfAgent(l, "DoneOne")).toBeUndefined();
	expect(taskOfAgent(l, "Stranger")).toBeUndefined();
});

test("所有任务继续占用已登记的负责 agent 名，按成本归属口径匹配并排除当前任务", () => {
	const l = foldEvents([
		ev("task", "A", { agent: "ProjA", done_when: "x" }),
		ev("task", "A", { agent: "ProjA-2" }),
		ev("task", "B", { agent: "DoneOwner", status: "完成" }),
		ev("task", "C", { agent: "CancelledOwner", status: "取消" }),
		ev("task", "D", { agent: "ClosedOwner", status: "不归我们" }),
	]);
	expect(l.tasks.get("A")).toMatchObject({ agent: "ProjA-2", usedAgents: ["ProjA", "ProjA-2"] });
	expect(agentTaken(l, "ProjA", "C")).toBe(true);
	expect(agentTaken(l, "proj-a", "C")).toBe(true);
	expect(agentTaken(l, "ProjA-2", "C")).toBe(true);
	expect(agentTaken(l, "Proj-A", "A")).toBe(false);
	expect(agentTaken(l, "ProjA-2", "A")).toBe(false);
	for (const agent of ["DoneOwner", "CancelledOwner", "ClosedOwner"]) expect(agentTaken(l, agent, "E")).toBe(true);
	expect(agentTaken(l, "DoneOwner", "B")).toBe(false);
	expect(agentTaken(l, "DoneOwner-2", "E")).toBe(false);
});

test("同一任务表拒绝把 ParsePDF 的大小写变体登记给另一任务", () => {
	const l = foldEvents([ev("task", "A", { agent: "ParsePDF" }), ev("task", "B", { agent: "Writer" })]);
	expect(agentTaken(l, "ParsePdf", "B")).toBe(true);
	expect(agentTaken(l, "ParsePdf", "A")).toBe(false);
});

test("旧数据里的「待审查」按进行中算：状态认得出、不进需要整理；新记的待审查拒收", () => {
	const l = foldEvents([ev("task", "A", { agent: "TaskA", done_when: "x" }), ev("item", "A", { id: "T1", state: "待审查", status: "待审查" }), ev("item", "A", { id: "T2", status: "待审查（等复审）" })]);
	for (const id of ["T1", "T2"]) expect(stateOf(l.items.get("A")!.get(id)!.status, l.items.get("A")!.get(id)!.state)).toBe("进行中");
	expect(tidyItems(l, "A", "2026-11-18").filter(x => x.kind === "badState")).toEqual([]);
	expect(checkItemState({ state: "待审查" }).error).toContain("Fixed states");
});

test("记成完成之前：没登记负责 agent 或判据的不行；审查不再是条件", () => {
	const base = ev("task", "A", { agent: "TaskA", done_when: "x", output_add: [{ kind: "结论", title: "处理完毕" }] });
	const fail = ev("review", "A", { verdict: "fail", by: "TaskAReview2", evidence: "e", findings: "f" });
	const blocker = (events: string[], name = "A") => doneBlocker(foldEvents(events), name);
	expect(blocker([ev("item", "OLD", { id: "T1", status: "进行中" })], "OLD")).toContain("no owner agent or no done_when");
	expect(blocker([base])).toBeUndefined();
	expect(blocker([base, fail])).toBeUndefined();
});

test("旧数据里的审查事件不再折叠：事项、任务上都没有审查结论，也不影响记完成", () => {
	const events = [
		ev("task", "A", { agent: "TaskA", done_when: "x", output_add: [{ kind: "结论", title: "t" }] }),
		ev("item", "A", { id: "T1", status: "完成" }),
		ev("review", "A", { item: "T1", verdict: "fail", by: "TaskAReview", evidence: "e", findings: "f" }),
	];
	const l = foldEvents(events);
	expect("review" in (l.items.get("A")?.get("T1") ?? {})).toBe(false);
	expect(doneBlocker(l, "A")).toBeUndefined();
});

test("事项都关闭、有正式产出就能记完成：事项审没审过、任务重开过都不影响", () => {
	const output_add = [{ kind: "结论", title: "处理完毕" }];
	const events = [
		ev("task", "A", { agent: "TaskA", done_when: "x", output_add }),
		ev("item", "A", { id: "T1", status: "完成" }),
		ev("item", "A", { id: "T2", status: "进行中" }),
	];
	expect(doneBlocker(foldEvents(events), "A")).toContain("open items: T2");
	const closed = [...events, ev("item", "A", { id: "T2", status: "取消" })];
	expect(doneBlocker(foldEvents(closed), "A")).toBeUndefined();
	const reopened = [...closed, ev("task", "A", { status: "完成" }), ev("task", "A", { status: "进行中" })];
	expect(doneBlocker(foldEvents(reopened), "A")).toBeUndefined();
});

test("哪些状态算做完：完成类的算，取消和进行中的不算", () => {
	expect(["完成", "done", "已完成", "merged"].map(isFinished)).toEqual([true, true, true, true]);
	expect(["取消", "cancelled", "进行中", ""].map(isFinished)).toEqual([false, false, false, false]);
});

test("事项的 state、waiting_on、by 折叠进事项；只给 state 时 status 跟着变", () => {
	const l = foldEvents([
		ev("item", "PROJ-9", { id: "T1", title: "等审", status: "进行中" }),
		ev("item", "PROJ-9", { id: "T1", state: "完成", by: "Proj9" }),
		ev("item", "PROJ-9", { id: "T2", state: "等别人", status: "待 Bo 审 ADR", waiting_on: "Bo" }),
	]);
	expect(l.items.get("PROJ-9")?.get("T1")).toMatchObject({ state: "完成", status: "完成", by: "Proj9" });
	expect(l.items.get("PROJ-9")?.get("T2")).toMatchObject({ state: "等别人", status: "待 Bo 审 ADR", waiting_on: "Bo" });
});

test("交回没记任务表：记下；之后这个任务有事项更新就清掉。需要整理按原因列出", () => {
	const l = foldEvents([
		ev("item", "PROJ-8", { id: "T1", title: "等审", state: "等别人", status: "等别人" }),
		ev("unrecorded", "PROJ-8", { agent: "Proj8", handback: "做完" }),
	]);
	expect(l.unrecorded.get("PROJ-8")).toMatchObject({ agent: "Proj8", handback: "做完" });
	expect(tidyItems(l, "PROJ-8", "2026-11-30")[0].reasons).toEqual(["没写催办日期", "没写等谁", "没登记等的是谁"]);
	const l2 = foldEvents([ev("unrecorded", "PROJ-8", { agent: "Proj8", handback: "做完" }), ev("item", "PROJ-8", { id: "T1", next: "x", by: "main" })]);
	expect(l2.unrecorded.has("PROJ-8")).toBe(true);
	const l3 = foldEvents([ev("unrecorded", "PROJ-8", { agent: "Proj8", handback: "做完" }), ev("item", "PROJ-8", { id: "T1", next: "x", by: "Proj8.Helper" })]);
	expect(l3.unrecorded.has("PROJ-8")).toBe(false);
});

test("记事项的状态校验：只收固定写法，等别人要等谁和催办日期，不归我们要写谁在跟", () => {
	expect(checkItemState({ status: "低优先级" }).error).toContain("搁置");
	expect(checkItemState({ status: "搁置（等 #369 合并）" }).state).toBe("搁置");
	expect(checkItemState({ status: "不归我们（Andy 和 Booking.com 在跟）" }).state).toBe("不归我们");
	expect(checkItemState({ state: "不归我们" }).error).toContain("waiting_on");
	expect(checkItemState({ state: "等别人", waiting_on: "Bo" }).error).toContain("chase");
	expect(checkItemState({ status: "等别人（Bo）", chase: "2026-12-03", waiting_who: ["Bo"] }).state).toBe("等别人");
	expect(checkItemState({ state: "等别人", chase: "12-03", waiting_on: "Bo" }).error).toContain("YYYY-MM-DD");
	expect(checkItemState({ next: "x" } as never)).toEqual({});
	const old = foldEvents([ev("item", "P", { id: "T1", state: "等别人", waiting_on: "Bo", chase: "2026-12-03", waiting_who: ["Bo"] })]).items.get("P")?.get("T1");
	expect(checkItemState({ state: "等别人" }, old).state).toBe("等别人");
	expect(isDone("不归我们（Andy 在跟）")).toBe(true);
	expect(isFinished("不归我们（Andy 在跟）")).toBe(false);
});

test("需要整理只收三类：写法不规范、等别人缺项、进行中没动静；等你和催办已过不算", () => {
	const l = foldEvents([
		ev("item", "P", { id: "A", status: "知会" }),
		ev("item", "P", { id: "B", status: "等别人" }),
		ev("item", "P", { id: "C", status: "进行中" }),
		ev("item", "P", { id: "D", status: "等你" }),
		ev("item", "P", { id: "E", state: "等别人", waiting_on: "Bo", chase: "2026-11-01", waiting_who: ["Bo"] }),
		ev("item", "P", { id: "F", status: "搁置（等合并）" }),
	]);
	const got = Object.fromEntries(tidyItems(l, "P", "2026-12-01").map(x => [x.item.id, x.kind]));
	expect(got).toEqual({ A: "badState", B: "waitingGap", C: "idle" });
	expect(tidyItems(l, "P", "2026-12-01").find(x => x.item.id === "A")?.fix).toContain("完成");
});

test("state 和 status 说法要一致；旧事项括号里的等谁可保留，空 chase 清掉催办日期", () => {
	expect(checkItemState({ state: "完成", status: "等别人（x）" }).error).toContain("must start with state");
	expect(checkItemState({ state: "完成", status: "完成（审查通过）" }).state).toBe("完成");
	const old = foldEvents([ev("item", "P", { id: "T10", status: "等别人（Cloud）" })]).items.get("P")?.get("T10");
	expect(checkItemState({ state: "等别人", chase: "2026-12-05", waiting_who: ["Cloud"] }, old)).toEqual({ state: "等别人", waiting_on: "Cloud", chase: "2026-12-05", waiting_who: ["Cloud"] });
	expect(checkItemState({ chase: "" })).toEqual({ chase: "" });
	const withChase = foldEvents([ev("item", "P", { id: "T1", state: "进行中", chase: "2026-12-05" }), ev("item", "P", { id: "T1", chase: "" })]).items.get("P")?.get("T1");
	expect(withChase?.chase).toBe("");
	expect(checkItemState({ state: "等别人", chase: "" }, old).error).toContain("chase");
});

test("补催办日期时把括号里的等谁记进 waiting_on；只改 chase 也按原状态校验；空白 chase 当清空", () => {
	const old = foldEvents([ev("item", "P", { id: "T10", status: "等别人（Cloud）" })]).items.get("P")?.get("T10");
	const fix = checkItemState({ state: "等别人", chase: "2026-12-05", waiting_who: ["Cloud"] }, old);
	expect(fix).toEqual({ state: "等别人", waiting_on: "Cloud", chase: "2026-12-05", waiting_who: ["Cloud"] });
	const after = foldEvents([ev("item", "P", { id: "T10", status: "等别人（Cloud）" }), ev("item", "P", { id: "T10", ...fix })]);
	const item = after.items.get("P")?.get("T10");
	expect(item).toMatchObject({ status: "等别人", waiting_on: "Cloud", chase: "2026-12-05" });
	expect(tidyItems(after, "P", "2026-12-01")).toEqual([]);
	expect(checkItemState({ state: "等别人" }, item).error).toBeUndefined();
	expect(checkItemState({ chase: "" }, item).error).toContain("chase");
	expect(checkItemState({ chase: "   " }, item).error).toContain("chase");
	expect(checkItemState({ waiting_on: " " }, item).error).toContain("waiting_on");
	const doing = foldEvents([ev("item", "P", { id: "T1", state: "进行中", chase: "2026-12-05" })]).items.get("P")?.get("T1");
	expect(checkItemState({ chase: "  " }, doing)).toEqual({ chase: "" });
	expect(checkItemState({ chase: " 2026-12-09 " }, item)).toMatchObject({ chase: "2026-12-09" });
});

test("负责 agent 名字带 omp 同名重派的 -N 后缀：精确对不上时去掉后缀再认；登记名本身带后缀的照样精确认", () => {
	const l = foldEvents([ev("task", "A", { agent: "Cnp1168Owner", done_when: "x" }), ev("task", "B", { agent: "Fix-2", done_when: "x" })]);
	expect(taskOfAgent(l, "Cnp1168Owner-2")?.name).toBe("A");
	expect(taskOfAgent(l, "Cnp1168Owner-13")?.name).toBe("A");
	expect(taskOfAgent(l, "Fix-2")?.name).toBe("B");
	expect(taskOfAgent(l, "Other-2")).toBeUndefined();
});

test("待定按任务合并：任务按最早一件提问排，任务内按编号；结构化字段折进提问，关掉的不在", () => {
	const opts = [{ option: "做", consequence: "上线" }, { option: "不做", consequence: "不上线" }];
	const l = foldEvents([
		ev("task", "A", { agent: "TaskA", title: "甲", done_when: "x" }),
		ev("ask", "B", { n: 1, text: "b1" }),
		ev("ask", "A", { n: 2, text: "a2", background: "背景", options: opts, recommend: "做", why: "快" }),
		ev("ask", "B", { n: 3, text: "b3" }),
		ev("ask", "A", { n: 4, text: "a4" }),
		ev("ask_close", "A", { n: 4 }),
	]);
	const g = pendingByTask(l);
	expect(g.map(x => [x.task, x.title, x.asks.map(a => a.n)])).toEqual([["B", "", [1, 3]], ["A", "甲", [2]]]);
	expect(g[1].asks[0]).toMatchObject({ background: "背景", options: opts, recommend: "做", why: "快" });
});

test("接手：带 -N 后缀的新负责 agent 记账成功后才改登记名，已关闭任务的名字仍保留", () => {
	const ev = (kind: string, line: string, extra: Record<string, unknown>) => JSON.stringify({ ts: "2026-12-01T00:00:00.000Z", sid: "s", kind, line, ...extra });
	const l = foldEvents([ev("task", "P-1", { agent: "Owner", done_when: "x" }), ev("task", "P-2", { agent: "Other-2", done_when: "x" }), ev("task", "P-3", { agent: "Other", done_when: "x" })]);
	expect(takeover(l, "Owner-2")?.name).toBe("P-1");
	expect(takeover(l, "Owner")).toBeUndefined();
	expect(takeover(l, "Other-2")).toBeUndefined();
	expect(takeover(l, "Nobody-2")).toBeUndefined();
	const closed = foldEvents([ev("task", "P-1", { agent: "Owner" }), ev("task", "P-2", { agent: "Owner-2", status: "取消" })]);
	expect(takeover(closed, "Owner-2")).toBeUndefined();
});

test("事项产物：artifacts_add 累加去重，artifacts_remove 撤下，其他更新不影响", () => {
	const ev = (extra: Record<string, unknown>) => JSON.stringify({ ts: "2026-12-01T00:00:00.000Z", sid: "s", kind: "item", line: "P-1", id: "T1", ...extra });
	const l = foldEvents([ev({ title: "x", artifacts_add: ["lines/P-1/a.md", "lines/P-1/b.md"] }), ev({ artifacts_add: ["lines/P-1/a.md", "https://x.io/p"] }), ev({ next: "n" }), ev({ artifacts_remove: ["lines/P-1/b.md"] })]);
	expect(l.items.get("P-1")?.get("T1")?.artifacts).toEqual(["lines/P-1/a.md", "https://x.io/p"]);
});

test("记完成一次列出三条缺口；任务审查通过也不跳过，产出可以随本次登记", () => {
	const task = ev("task", "A", { agent: "Owner", done_when: "x" });
	const pass = ev("review", "A", { verdict: "pass" });
	const open = [ev("item", "A", { id: "T1", state: "搁置" }), ev("ask", "A", { n: 1, text: "?" })];
	for (const events of [[task, ...open], [task, ...open, pass]]) {
		expect(doneBlocker(foldEvents(events), "A")).toMatch(/unanswered questions: #1; open items: T1; no formal output/);
	}
	expect(doneBlocker(foldEvents([task, pass]), "A", undefined, undefined, { add: [{ kind: "结论", title: "结果" }] })).toBeUndefined();
});

test("记完成时撤下最后一份产出要拒收，同名重新登记则保留", () => {
	const l = foldEvents([
		ev("task", "A", { agent: "Owner", done_when: "x", output_add: [{ kind: "结论", title: "结果" }] }),
		ev("review", "A", { verdict: "pass" }),
	]);
	const remove = ["结果"], add = [{ kind: "文档" as const, title: "结果", ref: "lines/A/result.md" }];
	expect(doneBlocker(l, "A", undefined, undefined, { remove })).toContain("no formal output");
	expect(doneBlocker(l, "A", undefined, undefined, { remove, add })).toBeUndefined();
	expect(foldEvents([ev("task", "A", { output_remove: remove, output_add: add })]).tasks.get("A")?.outputs).toEqual(add);
});

test("取消只拦没答的提问；关闭任务不能开提问，日常始终可以", () => {
	const item = ev("item", "A", { id: "T1", state: "进行中" });
	const ask = ev("ask", "A", { n: 9, text: "?" });
	expect(closeBlocker(foldEvents([item, ask]), "A")).toMatch(/#9.*tasktable_ask action=close or action=move/);
	expect(closeBlocker(foldEvents([item, ask, ev("ask_close", "A", { n: 9 })]), "A")).toBeUndefined();
	const l = foldEvents([ev("task", "A", { status: "取消" }), ev("task", "日常", { status: "取消" })]);
	expect(askBlocker(l, "A")).toMatch(/closed.*open task, a new task, or 日常/);
	expect(askBlocker(l, "日常")).toBeUndefined();
});

test("等别人必须登记名字；整组替换，离开等别人时清空", () => {
	const waiting = { id: "T1", state: "等别人", waiting_on: "等答复", chase: "2026-12-05" };
	const p = ev("item", "A", { ...waiting, waiting_who: ["旧人"] });
	const before = foldEvents([p]).items.get("A")!.get("T1");
	expect(checkItemState(waiting).error).toContain("needs waiting_who");
	const legacy = foldEvents([ev("item", "A", waiting)]).items.get("A")!.get("T1");
	expect(checkItemState({}, legacy).error).toBeUndefined();
	expect(checkItemState({ chase: "2026-12-06" }, legacy).error).toBeUndefined();
	expect(checkItemState({ waiting_who: [" "] }, legacy).error).toContain("needs waiting_who");
	expect(checkItemState({ waiting_who: [" "] }, before).error).toContain("needs waiting_who");
	expect(checkItemState({ state: "进行中", waiting_who: [] }, before).error).toContain("only for state 等别人");
	const fix = checkItemState({ waiting_who: [" ", " Bo ", " Li"] }, before);
	const events = [p, ev("item", "A", { id: "T1", ...fix })];
	expect(foldEvents(events).items.get("A")!.get("T1")?.waiting_who).toEqual(["Bo", "Li"]);
	expect(foldEvents([...events, ev("item", "A", { id: "T1", state: "进行中" })]).items.get("A")!.get("T1")?.waiting_who).toBeUndefined();
});

test("先后校验拒收没登记的目标和自指", () => {
	const l = foldEvents([ev("task", "A"), ev("item", "Old", { id: "T1" })]);
	expect(afterError(l, "A", undefined, ["Old"])).toContain("not registered");
	expect(afterError(l, "A", "T1", ["Old/T2"])).toContain("nonexistent item");
	expect(afterError(l, "A", undefined, ["A"])).toContain("itself");
	expect(afterError(l, "A", "T1", ["A/T1"])).toContain("itself");
});

test("先后校验拒收事项环、任务环和任务与事项合起来的环", () => {
	const l = foldEvents([
		ev("task", "A", { after_add: ["B"] }), ev("task", "B"),
		ev("item", "A", { id: "T1" }), ev("item", "A", { id: "T2", after_add: ["T1"] }),
		ev("item", "B", { id: "T1" }),
	]);
	expect(afterError(l, "A", "T1", ["T2"])).toContain("cycle");
	expect(afterError(l, "B", undefined, ["A"])).toContain("cycle");
	expect(afterError(l, "B", "T1", ["A/T1"])).toContain("cycle");
});

test("先后校验：两任务的事项交错但不绕回不是环", () => {
	const l = foldEvents([
		ev("item", "A", { id: "T1", after_add: ["B/T1"] }), ev("item", "A", { id: "T2" }),
		ev("item", "B", { id: "T1" }), ev("item", "B", { id: "T2" }),
	]);
	expect(afterError(l, "B", "T2", ["A/T2"])).toBeUndefined();
});

test("先后提示只列没登记、确实存在的同任务事项", () => {
	const l = foldEvents([
		ev("item", "A", { id: "T1", after_add: ["A/T3"] }), ev("item", "A", { id: "T2" }), ev("item", "A", { id: "T3" }),
	]);
	expect(afterHint(l, "A", "T1", "T1 在 T2、T3、T4 之后")).toMatch(/mentions T2\..*after_add/);
	expect(afterHint(l, "A", "T1", "跟进 T3")).toBeUndefined();
});

test("正式产出同名覆盖，任务和事项的先后都能撤下", () => {
	const l = foldEvents([
		ev("task", "A", { output_add: [{ kind: "文档", title: "方案", ref: "a.md" }, { kind: "消息", title: "通知" }], after_add: ["B", "C"] }),
		ev("task", "A", { output_add: [{ kind: "结论", title: "方案" }], output_remove: ["通知"], after_add: ["B"], after_remove: ["C"] }),
		ev("item", "A", { id: "T3", after_add: ["T1", "T2"] }), ev("item", "A", { id: "T3", after_remove: ["T1"] }),
	]);
	expect(l.tasks.get("A")).toMatchObject({ outputs: [{ kind: "结论", title: "方案" }], after: ["B"] });
	expect(l.items.get("A")!.get("T3")?.after).toEqual(["T2"]);
});

test("任务关闭时间只在每轮首次关闭时记，重开清掉关闭时间", () => {
	const close = ev("task", "A", { status: "完成" });
	const closed = [ev("task", "A"), close, ev("task", "A", { title: "新标题" })];
	expect(foldEvents(closed).tasks.get("A")?.closedAt).toBe(JSON.parse(close).ts);
	const reopen = [...closed, ev("task", "A", { status: "进行中" })];
	expect(foldEvents(reopen).tasks.get("A")?.closedAt).toBeUndefined();
	const cancel = ev("task", "A", { status: "取消" });
	expect(foldEvents([...reopen, cancel]).tasks.get("A")).toMatchObject({ closedAt: JSON.parse(cancel).ts, reopens: 1 });
});

test("liveWatch：事项关了，只挂在它身上的盯办撤掉；还有未关事项引用、或没有事项引用的照旧盯", () => {
	const at = (n: number) => new Date(Date.UTC(2026, 11, 10, 0, 0, n)).toISOString();
	const l = foldEvents([
		JSON.stringify({ ts: at(0), sid: "s", kind: "task", line: "T", agent: "A", done_when: "x" }),
		JSON.stringify({ ts: at(1), sid: "s", kind: "item", line: "T", id: "T1", status: "完成", pr: "https://pr/1", source: "https://slack/a" }),
		JSON.stringify({ ts: at(2), sid: "s", kind: "item", line: "T", id: "T2", status: "进行中", source: "https://slack/a" }),
		JSON.stringify({ ts: at(3), sid: "s", kind: "item", line: "T", id: "T3", status: "取消", artifacts_add: ["https://slack/b"] }),
	]);
	expect(liveWatch(l, "T", ["https://pr/1", "https://slack/a", "https://slack/b", "https://other"])).toEqual(["https://slack/a", "https://other"]);
	// 子串不算引用：关掉的事项挂的是频道下的 thread、pull/30，频道和 pull/3 照旧盯
	const sub = foldEvents([JSON.stringify({ ts: at(0), sid: "s", kind: "task", line: "U", agent: "B", done_when: "x" }), JSON.stringify({ ts: at(1), sid: "s", kind: "item", line: "U", id: "T1", status: "完成", pr: "https://g/pull/30", source: "https://s/archives/C1/p17" })]);
	expect(liveWatch(sub, "U", ["https://g/pull/3", "https://s/archives/C1"])).toEqual(["https://g/pull/3", "https://s/archives/C1"]);
});

test("未送达决定按条追踪：更新无关事项不误清；帮手不能核销；显式 ack_decisions 只清指定条目", () => {
	const base = [
		ev("task", "A", { agent: "OwnerA", done_when: "x" }),
		ev("delivery", "A", { status: "failed", key: "#1", agent: "OwnerA", label: "#1（发版吗）", answer: "做", error: "offline" }),
		ev("delivery", "A", { status: "failed", key: "#2", agent: "OwnerA", label: "#2（合 PR 吗）", answer: "先不", error: "offline" }),
	];
	// 负责人本人和帮手更新无关事项，两条未送达决定均保留
	const afterUnrelated = foldEvents([
		...base,
		ev("item", "A", { id: "T9", title: "无关事项", state: "进行中", by: "OwnerA" }),
		ev("item", "A", { id: "T10", title: "帮手事项", state: "进行中", by: "OwnerA.Helper" }),
	]);
	expect(afterUnrelated.undelivered.get("A")?.map(u => u.key)).toEqual(["#1", "#2"]);
	// 帮手传 ack_decisions 不能核销
	const afterHelperAck = foldEvents([
		...base,
		ev("item", "A", { id: "T10", title: "帮手事项", state: "进行中", by: "OwnerA.Helper", ack_decisions: ["#1"] }),
	]);
	expect(afterHelperAck.undelivered.get("A")?.map(u => u.key)).toEqual(["#1", "#2"]);
	// 负责人本人显式确认 #1：只清 #1，保留 #2
	const afterOwnerAck = foldEvents([
		...base,
		ev("item", "A", { id: "T1", title: "发版", state: "进行中", by: "OwnerA", ack_decisions: ["#1"] }),
	]);
	expect(afterOwnerAck.undelivered.get("A")?.map(u => u.key)).toEqual(["#2"]);
	// 主会话通过 task 事件确认 #2 后整表清空
	const afterMainAck = foldEvents([
		...base,
		ev("item", "A", { id: "T1", title: "发版", state: "进行中", by: "OwnerA", ack_decisions: ["#1"] }),
		ev("task", "A", { by: "main", ack_decisions: ["#2"] }),
	]);
	expect(afterMainAck.undelivered.get("A")).toBeUndefined();
});

test("投递崩溃窗口：ask_close 后仅落 delivery(pending) 无 sent/failed 时重启后仍可见待核对；sent 或旧 undelivered 折叠正常", () => {
	const pendingOnly = foldEvents([
		ev("task", "A", { agent: "OwnerA", done_when: "x" }),
		ev("ask", "A", { n: 3, text: "上线吗" }),
		ev("decision", "A", { n: 3, text: "上线吗 → 做", by: "operator" }),
		ev("ask_close", "A", { n: 3, outcome: "做", by: "operator" }),
		ev("delivery", "A", { status: "pending", key: "#3", agent: "OwnerA", label: "#3（上线吗）", answer: "做" }),
	]);
	expect(pendingOnly.asks.size).toBe(0);
	expect(pendingOnly.undelivered.get("A")).toHaveLength(1);
	expect(pendingOnly.undelivered.get("A")?.[0]).toMatchObject({ key: "#3", status: "pending" });
	// 收到 sent 回执后精确清除
	const sent = foldEvents([
		ev("task", "A", { agent: "OwnerA", done_when: "x" }),
		ev("delivery", "A", { status: "pending", key: "#3", agent: "OwnerA", label: "#3（上线吗）", answer: "做" }),
		ev("delivery", "A", { status: "sent", key: "#3", agent: "OwnerA", label: "#3（上线吗）" }),
	]);
	expect(sent.undelivered.get("A")).toBeUndefined();
	// 兼容旧 kind=undelivered 记录
	const legacy = foldEvents([
		ev("task", "A", { agent: "OwnerA", done_when: "x" }),
		ev("undelivered", "A", { agent: "OwnerA", label: "#1（旧提问）", answer: "做" }),
	]);
	expect(legacy.undelivered.get("A")?.[0]).toMatchObject({ key: "#1（旧提问）", status: "failed" });
});

test("任务表的锁：拿到才执行，执行完释放；别的进程拿着时等不到就跳过；崩掉留下的旧锁会被清掉；抛错也释放", () => {
	const fs = require("node:fs");
	const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "table-lock-"));
	try {
		const path = `${dir}/events.jsonl.lock`;
		let held = false;
		expect(withTableLock(() => {
			held = fs.existsSync(path);
			// 同一进程里嵌套调用直接执行，外层的锁还在
			expect(withTableLock(() => "inner", { path })).toBe("inner");
			expect(fs.existsSync(path)).toBe(true);
			return 1;
		}, { path })).toBe(1);
		expect(held).toBe(true);
		expect(fs.existsSync(path)).toBe(false);
		// 别的进程刚拿到锁：等一小会儿还拿不到，这一轮不执行
		fs.writeFileSync(path, "99999 0\n");
		let ran = false;
		expect(withTableLock(() => (ran = true), { path, waitMs: 40 })).toBeUndefined();
		expect(ran).toBe(false);
		expect(fs.existsSync(path)).toBe(true); // 别人的锁不动
		// 持锁的进程崩了：锁文件很旧，清掉重拿
		const old = new Date(Date.now() - 60_000);
		fs.utimesSync(path, old, old);
		expect(withTableLock(() => "took over", { path, waitMs: 40 })).toBe("took over");
		expect(fs.existsSync(path)).toBe(false);
		expect(() => withTableLock(() => { throw new Error("boom"); }, { path })).toThrow("boom");
		expect(fs.existsSync(path)).toBe(false);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

const dispatchBase = (extra: string[] = []) => [
	ev("task", "A", { agent: "OwnerA", done_when: "x" }),
	ev("decision", "A", { dispatch: "followUp", decision_id: "A/T1#d1", answer: "做", text: "发版吗 → 做", by: "operator" }),
	...extra,
];
const work = (status: string, attempt: string, extra: Record<string, unknown> = {}) => ev("work", "A", { key: "A/T1#d1", status, attempt, sid: "owner", ...extra });
const rec = (events: string[]) => foldEvents(events).undelivered.get("A")?.find(u => u.key === "A/T1#d1");

test("新决定一条事件直接进 waiting（没有 owner）；重复事件不重复登记", () => {
	const l = foldEvents([...dispatchBase(), dispatchBase()[1]]);
	expect(l.undelivered.get("A")).toHaveLength(1);
	expect(l.undelivered.get("A")?.[0]).toMatchObject({ key: "A/T1#d1", status: "waiting", dispatch: "followUp", answer: "做" });
	expect(l.undelivered.get("A")?.[0].owner).toBeUndefined();
	expect(l.decisions).toHaveLength(2);
});

test("送达状态机：尝试号唯一，之后只有 owner 在同一尝试号内推进，迟到和乱序的事件不生效", () => {
	const sub = work("submitting", "a1");
	expect(rec(dispatchBase([sub]))).toMatchObject({ status: "submitting", attempt: "a1", owner: "owner" });
	// 跳过 submitting、别人推进、旧尝试号、倒退都不生效
	expect(rec(dispatchBase([work("running", "a1")]))?.status).toBe("waiting");
	expect(rec(dispatchBase([sub, work("queued", "a1", { sid: "other" })]))?.status).toBe("submitting");
	expect(rec(dispatchBase([sub, work("queued", "zzz")]))?.status).toBe("submitting");
	const running = dispatchBase([sub, work("queued", "a1"), work("running", "a1")]);
	expect(rec(running)?.status).toBe("running");
	expect(rec([...running, work("queued", "a1")])?.status).toBe("running");
	expect(rec([...running, work("waiting", "a1")])?.status).toBe("running");
	// submitting 不必等 queued 回执就可 running
	expect(rec(dispatchBase([sub, work("running", "a1")]))?.status).toBe("running");
	// 同一尝试号不能重复 submitting；换新尝试号要先 failed/unresolved 或退回 waiting
	expect(rec(dispatchBase([sub, work("failed", "a1", { error: "boom" }), work("submitting", "a1")]))).toMatchObject({ status: "failed", error: "boom" });
	expect(rec(dispatchBase([sub, work("failed", "a1"), work("submitting", "a2")]))).toMatchObject({ status: "submitting", attempt: "a2" });
	expect(rec(dispatchBase([sub, work("queued", "a1"), work("waiting", "a1"), work("submitting", "a1")]))?.attempt).toBe("a1");
	expect(rec(dispatchBase([sub, work("queued", "a1"), work("waiting", "a1"), work("submitting", "a2", { sid: "owner2" })]))).toMatchObject({ status: "submitting", attempt: "a2", owner: "owner2" });
	// 运行中的不能被另一个会话抢走
	expect(rec([...running, work("unresolved", "a1"), work("submitting", "a2", { sid: "owner2" })])).toMatchObject({ status: "unresolved", owner: "owner" });
});

test("waiting 可直接 failed 或 withdrawn；运行中的不能撤回；主会话可代记 unresolved", () => {
	expect(rec(dispatchBase([work("failed", "", { sid: "runner", error: "no session" })]))).toMatchObject({ status: "failed", error: "no session" });
	expect(rec(dispatchBase([work("withdrawn", "", { sid: "anyone" })]))).toBeUndefined();
	expect(foldEvents(dispatchBase([work("withdrawn", "")])).undelivered.get("A")).toBeUndefined();
	const sub = work("submitting", "a1");
	expect(rec(dispatchBase([sub, work("withdrawn", "a1")]))).toBeUndefined();
	expect(rec(dispatchBase([sub, work("running", "a1"), work("withdrawn", "a1")]))?.status).toBe("running");
	expect(rec(dispatchBase([sub, work("running", "a1"), work("unresolved", "a1", { sid: "main-sid", by: "main" })]))?.status).toBe("unresolved");
	expect(rec(dispatchBase([sub, work("running", "a1"), work("failed", "a1", { sid: "main-sid", by: "main" })]))?.status).toBe("running");
});

test("撤回或核销后重放旧决定、旧 delivery 事件不会复活；旧事件碰不到新决定", () => {
	const withdrawn = dispatchBase([work("withdrawn", "")]);
	expect(foldEvents([...withdrawn, withdrawn[1]]).undelivered.get("A")).toBeUndefined();
	const sub = work("submitting", "a1");
	// 旧的 sent/ack/failed/received 事件用同一个键，不清也不改新决定
	const legacy = [
		ev("delivery", "A", { status: "sent", key: "A/T1#d1" }),
		ev("delivery", "A", { status: "failed", key: "A/T1#d1", answer: "旧" }),
		ev("delivery_received", "A", { keys: ["A/T1#d1"] }),
		ev("task", "A", { by: "main", ack_decisions: ["A/T1#d1"] }),
	];
	expect(rec(dispatchBase([sub, work("queued", "a1"), ...legacy]))).toMatchObject({ status: "queued", dispatch: "followUp" });
	const done = dispatchBase([sub, work("running", "a1"), ev("item", "A", { id: "T1", state: "进行中", report: "/r.md", addresses: ["A/T1#d1"], sid: "owner" })]);
	expect(foldEvents(done).undelivered.get("A")).toBeUndefined();
	expect(foldEvents([...done, done[1], ...legacy]).undelivered.get("A")).toBeUndefined();
});

test("旧 delivery_received 只把旧 queued 记录标成 received", () => {
	const l = foldEvents([
		ev("delivery", "A", { status: "queued", key: "#1", answer: "做" }),
		ev("delivery_received", "A", { keys: ["#1"] }),
	]);
	expect(l.undelivered.get("A")?.[0]).toMatchObject({ key: "#1", status: "received" });
});

test("work_control 挂到当前决定记录的 control 上，旧尝试号的不生效", () => {
	const sub = work("submitting", "a1");
	const ctl = (attempt: string | undefined, control: string) => ev("work_control", "A", { key: "A/T1#d1", control, ...(attempt ? { attempt } : {}) });
	expect(rec(dispatchBase([sub, ctl("a1", "abort")]))?.control).toBe("abort");
	expect(rec(dispatchBase([sub, ctl("old", "abort")]))?.control).toBeUndefined();
	expect(rec(dispatchBase([ctl(undefined, "abort")]))?.control).toBe("abort");
});

test("addresses：只有 owner 会话、决定在 running/unresolved、带实质内容才核销；ack_decisions 不能清新决定", () => {
	const sub = work("submitting", "a1");
	const running = foldEvents(dispatchBase([sub, work("running", "a1")]));
	const ok = { addresses: ["A/T1#d1"], report: "/r.md" };
	expect(addressError(running, "A", "owner", ok)).toBeUndefined();
	expect(addressError(running, "A", "owner", { addresses: ["A/T1#d1"], next: "合并后发布" })).toBeUndefined();
	expect(addressError(running, "A", "owner", { addresses: ["A/T1#d1"], state: "卡住", status: "卡住（等审批）" })).toBeUndefined();
	expect(addressError(running, "A", "owner", { addresses: ["A/T1#d1"], output_add: [{ kind: "结论", title: "t" }] })).toBeUndefined();
	expect(addressError(running, "A", "owner", { addresses: ["A/T1#d1"], title: "改标题", state: "进行中" })).toMatch(/substantive/);
	expect(addressError(running, "A", "owner", { addresses: ["A/T1#d1"], state: "卡住", status: "卡住" })).toMatch(/substantive/);
	expect(addressError(running, "A", "other", ok)).toMatch(/owner session/);
	expect(addressError(running, "A", "owner", { addresses: ["A/T9#nope"], report: "/r.md" })).toMatch(/not a dispatched/);
	expect(addressError(running, "A", "owner", { addresses: "A/T1#d1", report: "/r.md" })).toMatch(/array/);
	expect(addressError(running, "A", "owner", { ack_decisions: ["A/T1#d1"] })).toMatch(/use addresses/);
	expect(addressError(running, "A", "owner", { ack_decisions: ["#old"] })).toBeUndefined();
	// 还没跑起来的不能核销
	const queued = foldEvents(dispatchBase([sub, work("queued", "a1")]));
	expect(addressError(queued, "A", "owner", ok)).toMatch(/queued/);
	expect(addressError(foldEvents(dispatchBase()), "A", "owner", ok)).toMatch(/owner session|waiting/);
	// owner 会话异常退出：主会话只能核销 unresolved
	const unresolved = foldEvents(dispatchBase([sub, work("running", "a1"), work("unresolved", "a1")]));
	expect(addressError(unresolved, "A", "main-sid", { ...ok, by: "main" })).toBeUndefined();
	expect(addressError(running, "A", "main-sid", { ...ok, by: "main" })).toMatch(/owner session/);
});

test("addresses 折叠：别的会话或没证据的更新不核销；任务和事项事件都能核销；ack_decisions 对新决定无效", () => {
	const run = dispatchBase([work("submitting", "a1"), work("running", "a1")]);
	const still = (e: string) => foldEvents([...run, e]).undelivered.get("A")?.length;
	expect(still(ev("item", "A", { id: "T1", state: "进行中", report: "/r.md", addresses: ["A/T1#d1"], sid: "other" }))).toBe(1);
	expect(still(ev("item", "A", { id: "T1", state: "进行中", addresses: ["A/T1#d1"], sid: "owner" }))).toBe(1);
	expect(still(ev("task", "A", { by: "main", ack_decisions: ["A/T1#d1"], sid: "owner" }))).toBe(1);
	expect(still(ev("task", "A", { report: "/r.md", addresses: ["A/T1#d1"], sid: "owner" }))).toBeUndefined();
	expect(still(ev("item", "A", { id: "T1", state: "进行中", next: "发布", addresses: ["A/T1#d1"], sid: "owner" }))).toBeUndefined();
});

test("未核销的新决定挡住关任务和记完成", () => {
	const l = foldEvents([...dispatchBase(), ev("item", "A", { id: "T1", state: "完成" }), ev("task", "A", { output_add: [{ kind: "结论", title: "t" }] })]);
	expect(closeBlocker(l, "A")).toMatch(/unaddressed operator decisions: A\/T1#d1 \(waiting\)/);
	expect(doneBlocker(l, "A")).toMatch(/unaddressed operator decisions: A\/T1#d1 \(waiting\)/);
	const failed = foldEvents([...dispatchBase([work("failed", "", { sid: "runner" })])]);
	expect(closeBlocker(failed, "A")).toContain("(failed)");
	const addressed = foldEvents([...dispatchBase([work("submitting", "a1"), work("running", "a1"), ev("task", "A", { report: "/r.md", addresses: ["A/T1#d1"], sid: "owner" })])]);
	expect(closeBlocker(addressed, "A")).toBeUndefined();
	// 旧记录不挡
	expect(closeBlocker(foldEvents([ev("delivery", "A", { status: "failed", key: "#1", answer: "x" })]), "A")).toBeUndefined();
});

test("work_control 的 control 为 null 时清掉；owner 带同一尝试号可从 submitting/queued 直接撤回", () => {
	const sub = work("submitting", "a1");
	const ctl = (control: unknown) => ev("work_control", "A", { key: "A/T1#d1", attempt: "a1", control });
	expect(rec(dispatchBase([sub, ctl({ action: "promote" })]))?.control).toEqual({ action: "promote" });
	expect(rec(dispatchBase([work("failed", ""), work("withdrawn", "")]))).toBeUndefined();
	expect(rec(dispatchBase([sub, ctl({ action: "withdraw" }), work("waiting", "a1"), work("submitting", "a2")]))?.control).toBeUndefined();
	expect(rec(dispatchBase([sub, ctl({ action: "promote" }), ctl(null)]))?.control).toBeUndefined();
	expect(rec(dispatchBase([sub, work("queued", "a1"), work("withdrawn", "a1")]))).toBeUndefined();
	expect(rec(dispatchBase([sub, work("queued", "a1"), work("withdrawn", "a2")]))?.status).toBe("queued");
});
