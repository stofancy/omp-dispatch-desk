import { expect, test } from "bun:test";
import { askMissing } from "./index";
import { pendingCards } from "./panel";
import { stripAnsi } from "./tui";

const opts = [{ option: "做", consequence: "今天上线，影响全部用户" }, { option: "不做", consequence: "推到下周" }];

test("登记提问缺结构化字段就拒收，写明缺什么；推荐必须是选项之一", () => {
	expect(askMissing({ background: "b", options: opts, recommend: "做", why: "w" })).toBeUndefined();
	expect(askMissing({})).toMatch(/background.*options.*recommend.*why/);
	expect(askMissing({ background: "b", options: [opts[0]], recommend: "做", why: "w" })).toMatch(/at least two/);
	expect(askMissing({ background: "b", options: [opts[0], { option: "不做", consequence: " " }], recommend: "做", why: "w" })).toMatch(/consequence for every option/);
	expect(askMissing({ background: "b", options: opts, recommend: "再说", why: "w" })).toMatch(/one of the options/);
});

test("常驻区每件一行：最多 6 件，等宽徽章上下对齐，标题来自块，提示 Alt+J 和编号回复，不超宽", () => {
	const base = { task: "A", options: [], staleBody: false, opened: "" };
	const items = [
		{ ...base, key: "#1", kind: "decide" as const, n: 1, title: "今天上线吗", options: opts, recommend: "做" },
		...Array.from({ length: 6 }, (_, k) => ({ ...base, key: `A/T${k + 1}`, kind: "do" as const, item: `T${k + 1}`, title: "核对" })),
	];
	const lines = pendingCards(items, 60);
	const plain = lines.map(stripAnsi);
	expect(plain[0]).toContain("等你 7 件 · Alt+J 开批示台 · 或回「1 做」");
	expect(plain[1]).toBe("  [拍板] #1 A · 今天上线吗 · 推荐 做");
	expect(plain[2]).toBe("  [动手] T1 A · 核对");
	expect(lines.length).toBe(1 + 6 + 1);
	expect(plain.at(-1)).toContain("还有 1 件");
	for (const l of lines) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(60);
	expect(plain.join("\n")).not.toMatch(/[?◆✉] /); // 宽窄不一的旧图标不再出现
	expect(pendingCards([], 80)).toEqual([]);
});

test("常驻区：编号长短不一时补齐，任务名从同一列开始；标题太长先截标题，状态和推荐留着；omp 的 theme 传进来就用它的颜色", () => {
	const base = { staleBody: false, opened: "" };
	const items = [
		{ ...base, key: "#453", kind: "decide" as const, n: 453, task: "Billing-Monitor", title: "这个标题非常非常非常非常非常非常非常非常非常非常非常非常长", options: opts, recommend: "做" },
		{ ...base, key: "M/T2", kind: "do" as const, item: "T2", task: "RouteFix", title: "排查路由", options: [] },
		{ ...base, key: "#7", kind: "send" as const, n: 7, task: "Weekly", title: "发周报", options: [{ option: "放行", consequence: "发出" }, { option: "不发", consequence: "不发" }], send: { to: "DM Alice", as: "Operator", path: "/nonexistent/draft.md", hash: "h" }, release: "waiting" as const },
	];
	const plain = pendingCards(items, 72).map(stripAnsi);
	expect(plain.slice(1).map(l => l.slice(0, 6))).toEqual(["  [拍板]", "  [动手]", "  [放行]"]);
	expect(plain.slice(1).map(l => Bun.stringWidth(l.slice(0, l.search(/Billing|RouteFix|Weekly/))))).toEqual([14, 14, 14]);
	expect(plain[1]).toContain("…");
	expect(plain[1].endsWith(" · 推荐 做")).toBe(true);
	expect(plain[3]).toContain("待放行");
	for (const l of plain) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(71);
	const seen: string[] = [];
	const theme = { fg: (t: string, s: string) => (seen.push(t), `<${s}>`), bold: (s: string) => s };
	expect(pendingCards(items, 72, theme)[1]).toContain("<[拍板]>");
	expect(seen).toEqual(expect.arrayContaining(["warning", "accent", "muted", "borderAccent", "customMessageLabel"]));
});

test("askMissing：问题、背景、选项、推荐、理由里引用正文就拒收，允许自带说明的术语", async () => {
	const { askMissing } = await import("./index");
	const base = { text: "先修掉档吗", background: "负责 agent 续上后从 opus 掉到 sonnet", options: [{ option: "修", consequence: "续上后还是 opus" }, { option: "不修", consequence: "继续掉档" }], recommend: "修", why: "影响所有任务" };
	expect(askMissing(base)).toBeUndefined();
	expect(askMissing({ ...base, why: "M1 影响最大，见正文" })).toContain("「见正文」");
	expect(askMissing({ ...base, options: [{ option: "准备 A4 打印版", consequence: "x" }, { option: "不做", consequence: "y" }], recommend: "不做" })).toBeUndefined();
});
