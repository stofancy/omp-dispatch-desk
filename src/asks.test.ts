import { expect, test } from "bun:test";
import { askMissing } from "./index";
import { askCards } from "./screen";

const opts = [{ option: "做", consequence: "今天上线，影响全部用户" }, { option: "不做", consequence: "推到下周" }];

test("登记提问缺结构化字段就拒收，写明缺什么；推荐必须是选项之一", () => {
	expect(askMissing({ background: "b", options: opts, recommend: "做", why: "w" })).toBeUndefined();
	expect(askMissing({})).toMatch(/background.*options.*recommend.*why/);
	expect(askMissing({ background: "b", options: [opts[0]], recommend: "做", why: "w" })).toMatch(/at least two/);
	expect(askMissing({ background: "b", options: [opts[0], { option: "不做", consequence: " " }], recommend: "做", why: "w" })).toMatch(/consequence for every option/);
	expect(askMissing({ background: "b", options: opts, recommend: "再说", why: "w" })).toMatch(/one of the options/);
});

test("待定卡片：按任务一组，问题、背景、每个选项的后果、推荐和理由都在，推荐项打星；窄屏折行不超宽", () => {
	const ask = { n: 7, line: "PROJ-1", text: "今天上线吗", opened: "", background: "支付改动已审过，等发布窗口", options: opts, recommend: "做", why: "窗口今天关" };
	const lines = askCards([{ task: "PROJ-1", title: "支付", asks: [ask] }], 40);
	const all = lines.join("\n");
	for (const s of ["PROJ-1 支付", "#7", "今天上线吗", "背景：", "★ 做 → ", "· 不做 → 推到下周", "推荐：做（窗口今天关）"]) expect(all).toContain(s);
	for (const l of lines) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(40);
	expect(askCards([], 80)).toEqual([]);
});
