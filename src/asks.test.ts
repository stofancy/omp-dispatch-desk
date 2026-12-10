import { expect, test } from "bun:test";
import { askMissing } from "./index";
import { pendingCards } from "./panel";

const opts = [{ option: "做", consequence: "今天上线，影响全部用户" }, { option: "不做", consequence: "推到下周" }];

test("登记提问缺结构化字段就拒收，写明缺什么；推荐必须是选项之一", () => {
	expect(askMissing({ background: "b", options: opts, recommend: "做", why: "w" })).toBeUndefined();
	expect(askMissing({})).toMatch(/background.*options.*recommend.*why/);
	expect(askMissing({ background: "b", options: [opts[0]], recommend: "做", why: "w" })).toMatch(/at least two/);
	expect(askMissing({ background: "b", options: [opts[0], { option: "不做", consequence: " " }], recommend: "做", why: "w" })).toMatch(/consequence for every option/);
	expect(askMissing({ background: "b", options: opts, recommend: "再说", why: "w" })).toMatch(/one of the options/);
});

test("常驻区每件一行：最多 6 件，标题来自块，提示 Alt+J 和编号回复，不超宽", () => {
	const base = { task: "A", options: [], check: "未核对" as const, staleBody: false, opened: "" };
	const items = [
		{ ...base, key: "#1", kind: "decide" as const, n: 1, title: "今天上线吗", options: opts, recommend: "做" },
		...Array.from({ length: 6 }, (_, k) => ({ ...base, key: `A/T${k + 1}`, kind: "do" as const, item: `T${k + 1}`, title: "核对" })),
	];
	const lines = pendingCards(items, 60);
	expect(lines[0]).toContain("等你 7 件 · Alt+J 打开 · 或回「1 做」");
	expect(lines[1]).toContain("? #1 A · 今天上线吗 · 未核对 · 推荐 做");
	expect(lines.length).toBe(1 + 6 + 1);
	expect(lines.at(-1)).toContain("还有 1 件");
	for (const l of lines) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(60);
	expect(pendingCards([], 80)).toEqual([]);
});
