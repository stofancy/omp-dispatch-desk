import { expect, test } from "bun:test";
import { actionTarget, countsAsRead, buttonsOf, hitAt, keyAction, paintPanel, reportChanged, type PanelState } from "./panel";
import type { Pending } from "./pending";
import { foldEvents } from "./table";

const opts = [{ option: "甲", consequence: "a" }, { option: "乙", consequence: "b" }];
const base = { task: "A", staleBody: false, opened: "" };
const items: Pending[] = [
	{ ...base, key: "#1", kind: "decide", n: 1, title: "第一件", options: opts, recommend: "甲" },
	{ ...base, key: "A/T2", kind: "do", item: "T2", title: "第二件", options: [] },
];
const step = (st: PanelState, id: string) => {
	const r = keyAction(id, items, st, 5);
	return r && !("t" in r) ? { ...st, ...r } : st;
};

test("按 Down 选中第二件后重画：▶ 落在第二件，按钮换成做完了；数字键在动手项上不拍板", () => {
	const st0: PanelState = { sel: 0, scroll: 0, full: false };
	expect(paintPanel(items, st0, 100, 14).lines.find(l => l.includes("▶"))).toContain("第一件");
	const st1 = step(st0, "down");
	const p1 = paintPanel(items, st1, 100, 14);
	expect(p1.lines.find(l => l.includes("▶"))).toContain("第二件");
	expect(p1.lines.at(-1)).toContain("d 做完了");
	expect(keyAction("1", items, st1, 5)).toBeUndefined();
	expect(keyAction("d", items, st1, 5)).toEqual({ t: "done" });
	expect(keyAction("1", items, st0, 5)).toEqual({ t: "pick", option: "甲" });
});

test("f 交给外层重开全屏；点按钮和列表落到对应动作", () => {
	const st: PanelState = { sel: 0, scroll: 0, full: false };
	expect(keyAction("f", items, st, 5)).toEqual({ t: "full" });
	const p = paintPanel(items, st, 100, 14);
	const row = p.lines.length - 1;
	const col = p.lines[row].replace(/\x1b\[[0-9;]*m/g, "").indexOf("[ 2 乙"); // 点击的列按屏幕上看得见的字算，不含颜色码
	expect(hitAt(p, row, col + 1)).toEqual({ t: "pick", option: "乙" });
	const listRow = p.lines.findIndex(l => l.includes("第二件"));
	expect(hitAt(p, listRow, 1)).toEqual({ t: "sel", i: 1 });
	expect(buttonsOf(items[0]).map(b => b.label)).toEqual(["1 甲★", "2 乙", "e 自己写", "o 全文"]);
});

test("动作前按现在的任务表确认：提问已关就不记账，也不落到事项分支", () => {
	const ev = (m: number, kind: string, extra: Record<string, unknown>) => JSON.stringify({ ts: new Date(Date.UTC(2026, 11, 10, 1, m)).toISOString(), sid: "s", kind, line: "A", ...extra });
	const open = [ev(0, "ask", { n: 1, text: "第一件", options: opts, recommend: "甲" })];
	expect(actionTarget(foldEvents(open), items[0])?.ask?.n).toBe(1);
	expect(actionTarget(foldEvents([...open, ev(1, "ask_close", { n: 1, by: "main" })]), items[0])).toBeUndefined();
});

test("已读只算打开时的第一件和用户自己换到的那件；拍板后自动落到下一件不算", () => {
	expect(countsAsRead("open", 0, 0)).toBe(true);
	expect(countsAsRead("user", 0, 1)).toBe(true);
	expect(countsAsRead("user", 1, 1)).toBe(false);
	expect(countsAsRead("after-action", 0, 1)).toBe(false);
});

test("只有左键按下才触发按钮：右键、中键、松开都不算", async () => {
	const { isLeftPress } = await import("./panel");
	expect(isLeftPress({ action: "press", button: "left" })).toBe(true);
	expect(isLeftPress({ action: "press", button: "right" })).toBe(false);
	expect(isLeftPress({ action: "press", button: "middle" })).toBe(false);
	expect(isLeftPress({ action: "release", button: "left" })).toBe(false);
});

test("mouseAction：右键、中键、松开不动作；左键按下才命中按钮；滚轮滚正文", async () => {
	const { mouseAction } = await import("./panel");
	const painted = { lines: [], maxScroll: 9, hits: [{ row: 3, from: 0, to: 10, act: { t: "pick", option: "放行" } }] } as never;
	const at = { row: 3, col: 2 };
	expect(mouseAction({ ...at, button: "left", action: "press" }, painted, 0)).toEqual({ t: "pick", option: "放行" });
	for (const button of ["right", "middle"]) expect(mouseAction({ ...at, button, action: "press" }, painted, 0)).toBeUndefined();
	expect(mouseAction({ ...at, button: "left", action: "release" }, painted, 0)).toBeUndefined();
	expect(mouseAction({ ...at, button: "wheel-down", action: "press" }, painted, 0)).toEqual({ scroll: 3 });
});

test("右栏分区：要你定、选项和后果、推荐和理由、背景依次出现，在汇报原文之前；推荐的按钮上色", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "先修掉档吗", options: opts, recommend: "甲", why: "影响最大", background: "续上后掉到 sonnet" };
	const plain = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 40).lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, "").split(" │ ")[1] ?? ""); // 只看右栏，左栏列表里也有标题
	const at = (s: string) => plain.findIndex(l => l.includes(s));
	const order = ["── 要你定", "先修掉档吗", "── 选项和后果", "→ a", "── 推荐和理由", "理由：影响最大", "── 背景", "续上后掉到 sonnet", "── 汇报原文"].map(at);
	expect(order.every(i => i >= 0)).toBe(true);
	expect([...order].sort((a, b) => a - b)).toEqual(order);
	const raw = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 40).lines.at(-1)!;
	expect(raw).toContain("\x1b[1;30;46m[ 1 甲★ ]");
});


test("52×16 分屏把宽度留给决定，并保留可点的操作栏", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "先核验打印稿再发送吗", options: opts };
	const painted = paintPanel([p], { sel: 0, scroll: 0, full: false }, 52, 10);
	expect(painted.lines.length).toBe(10);
	expect(painted.lines.every(l => Bun.stringWidth(l) <= 52)).toBe(true);
	expect(painted.lines.join("\n")).toContain("先核验打印稿再发送吗");
	expect(painted.lines.join("\n")).not.toContain(" │ ");
	const hit = painted.hits.find(h => h.act.t === "pick")!;
	expect(hitAt(painted, hit.row, hit.from)).toEqual({ t: "pick", option: opts[0].option });
});

test("顶栏：宽屏点「全屏」切换；窄屏全屏时写「退出全屏」，主会话有新回复照样提示", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "t", options: opts };
	const wide = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 20, "会话有新回复");
	const col = Bun.stringWidth(wide.lines[0].split("f 全屏")[0]);
	expect(hitAt(wide, 0, col + 1)).toEqual({ t: "full" });
	const narrow = paintPanel([p], { sel: 0, scroll: 0, full: true }, 70, 20, "会话有新回复").lines[0];
	expect(narrow).toContain("f 退出全屏");
	expect(narrow).toContain("会话有新回复");
});

test("发件箱：终稿原文紧跟在发到谁之后，在选项和后果之前", () => {
	const dir = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "panel-send-"));
	const f = `${dir}/draft.md`;
	require("node:fs").writeFileSync(f, "Hi Kyle，PR 可以合并了。");
	const p: Pending = { ...base, key: "#4", kind: "send", n: 4, title: "发给 Kyle", options: [{ option: "放行", consequence: "发出" }, { option: "不发", consequence: "不发" }], path: f, send: { to: "DM Kyle", as: "Parker", path: f, hash: "h", check: "none" } };
	const plain = paintPanel([p], { sel: 0, scroll: 0, full: false }, 52, 30).lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, ""));
	const at = (s: string) => plain.findIndex(l => l.includes(s));
	expect(at("发到 DM Kyle")).toBeLessThan(at("PR 可以合并了"));
	expect(at("PR 可以合并了")).toBeLessThan(at("── 选项和后果"));
	expect(at("── 汇报原文")).toBe(-1);
});

test("面板拍板前汇报被改了：reportChanged 为真，不按旧画面记账", () => {
	const fs = require("node:fs");
	const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "panel-drift-"));
	const f = `${dir}/r.md`;
	fs.writeFileSync(f, "v1");
	const p: Pending = { ...base, key: "#5", kind: "decide", n: 5, title: "t", options: opts, path: f };
	const painted = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 20);
	expect(reportChanged(painted, p)).toBe(false);
	fs.writeFileSync(f, "v2");
	expect(reportChanged(painted, p)).toBe(true);
});

test("打开 A 版后文件改成 B 版再滚动重绘：快照哈希和正文不被覆写，reportChanged 仍为真", async () => {
	const fs = require("node:fs");
	const { pendingList } = await import("./pending");
	const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "panel-scroll-drift-"));
	const f = `${dir}/r.md`;
	const doc = (consequence: string, body: string) => [
		"要你定：今天上线吗",
		`- 做 → ${consequence}`,
		"- 不做 → 下周再发",
		"推荐：做（窗口今天关闭）",
		"",
		...Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 行：${body}`),
	].join("\n");
	fs.writeFileSync(f, doc("A 版后果", "A 版正文"));
	const ev = (kind: string, extra: Record<string, unknown>) => JSON.stringify({ ts: "2026-12-10T01:00:00.000Z", sid: "s", kind, line: "A", ...extra });
	const items = pendingList(foldEvents([ev("ask", { n: 6, text: "今天上线吗", report: f })]));
	const p = items[0];
	const first = paintPanel(items, { sel: 0, scroll: 0, full: false }, 100, 12);
	expect(reportChanged(first, p)).toBe(false);
	// 同名选项「做」保留，但后果和正文改成 B 版；随后滚动重绘
	fs.writeFileSync(f, doc("B 版高风险后果", "B 版正文"));
	const scrolled = paintPanel(items, { sel: 0, scroll: 3, full: false }, 100, 12);
	expect(scrolled.shown).toBe(first.shown);
	expect(scrolled.lines.join("\n")).toContain("A 版后果");
	expect(scrolled.lines.join("\n")).not.toContain("B 版正文");
	expect(reportChanged(scrolled, p)).toBe(true);
});

test("提问迁移 A→B 且汇报文件未改：actionTarget 核对 task/item/path 后拒收旧快照", async () => {
	const fs = require("node:fs");
	const { pendingList } = await import("./pending");
	const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "panel-move-"));
	const f = `${dir}/r.md`;
	fs.writeFileSync(f, "要你定：今天上线吗\n- 做 → 上线\n- 不做 → 延后\n推荐：做（窗口关闭）\n\n正文\n");
	const ev = (m: number, kind: string, line: string, extra: Record<string, unknown>) =>
		JSON.stringify({ ts: new Date(Date.UTC(2026, 11, 10, 1, m)).toISOString(), sid: "s", kind, line, ...extra });
	const before = [ev(0, "task", "A", { agent: "OwnerA", done_when: "x" }), ev(1, "task", "B", { agent: "OwnerB", done_when: "x" }), ev(2, "ask", "A", { n: 5, text: "今天上线吗", report: f })];
	const oldItem = pendingList(foldEvents(before))[0];
	expect(actionTarget(foldEvents(before), oldItem)?.ask?.line).toBe("A");
	const moved = [...before, ev(3, "ask_move", "B", { n: 5 })];
	expect(actionTarget(foldEvents(moved), oldItem)).toBeUndefined();
});
