import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { foldEvents, reviewStall, reviewerNameHint, type Task } from "./table";
import { taskCard } from "./views";

const at = (m: number) => new Date(Date.UTC(2026, 11, 10, 0, m)).toISOString();
const ev = (m: number, kind: string, line: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: at(m), sid: "s", kind, line, ...extra });
const base = [ev(0, "task", "A", { agent: "TaskA", done_when: "x" }), ev(1, "item", "A", { id: "T1", title: "对账", contract: "Q1-Q7 全进 ❔" })];
const fail = (m: number, by: string, cls?: string, findings = `发现 ${by}`) => ev(m, "review", "A", { item: "T1", verdict: "fail", by, evidence: "e", findings, ...(cls ? { blocker_class: cls } : {}) });

test("(a) 事项的合同写进任务卡", () => {
	const l = foldEvents(base);
	expect(taskCard(l.tasks.get("A") as Task, l, "reviewer")).toContain("事项 T1 的合同（审查只对它判，合同外的发现记可改进）：Q1-Q7 全进 ❔");
});

test("(b) 并行审查：每个审查者的不通过发现各留一份；之后有人审通过，更早的不再带", () => {
	const l = foldEvents([...base, fail(2, "ARev5"), fail(3, "ARev7")]);
	const card = taskCard(l.tasks.get("A") as Task, l, "owner");
	expect(card).toContain("发现 ARev5");
	expect(card).toContain("发现 ARev7");
	const passed = foldEvents([...base, fail(2, "ARev5"), ev(3, "review", "A", { item: "T1", verdict: "pass", by: "ARev8", evidence: "e" })]);
	expect(taskCard(passed.tasks.get("A") as Task, passed, "owner")).not.toContain("发现 ARev5");
});

test("(d) 同一类阻断连续 2 轮：拒派第 3 次；换类、通过、改合同后重新数", () => {
	expect(reviewStall(foldEvents([...base, fail(2, "R1", "receipt")]), "A")).toBeUndefined();
	const two = foldEvents([...base, fail(2, "R1", "receipt"), fail(3, "R2", "receipt")]);
	expect(reviewStall(two, "A")).toContain("Do not dispatch a third review");
	expect(reviewStall(foldEvents([...base, fail(2, "R1", "receipt"), fail(3, "R2", "panel")]), "A")).toBeUndefined();
	expect(reviewStall(foldEvents([...base, fail(2, "R1", "receipt"), ev(3, "review", "A", { item: "T1", verdict: "pass", by: "R2", evidence: "e" }), fail(4, "R3", "receipt")]), "A")).toBeUndefined();
	expect(reviewStall(foldEvents([...base, fail(2, "R1", "receipt"), fail(3, "R2", "receipt"), ev(4, "item", "A", { id: "T1", contract: "新合同" })]), "A")).toBeUndefined();
	expect(reviewStall(foldEvents([...base, fail(2, "R1"), fail(3, "R2")]), "A")).toBeUndefined(); // 没标类别不数
});

test("(e) 审查者名字认不出：给出正确格式", () => {
	const l = foldEvents(base);
	expect(reviewerNameHint(l, "TaskACodeReview", "A")).toContain("TaskAReview");
	expect(reviewerNameHint(l, "TaskACodeReview", "A")).toContain('prefix "TaskACode"');
});

test("(c) 审查规则按后果判阻断", () => {
	const rules = readFileSync(new URL("../prompts/审查规则.md", import.meta.url), "utf8");
	expect(rules).toContain("按后果判阻断");
	expect(rules).toContain("blocker_class");
});
