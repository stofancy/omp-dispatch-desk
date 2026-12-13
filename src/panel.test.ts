import { expect, test } from "bun:test";
import { actionTarget, allButtonsOf, countsAsRead, buttonsOf, defaultButton, hitAt, keyAction, paintPanel, reportChanged, stripDecisionBlock, type Hit, type PanelState } from "./panel";
import type { Pending } from "./pending";
import { foldEvents } from "./table";
import { stripAnsi, visibleWidth } from "./tui";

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
const plainOf = (lines: string[]) => lines.map(stripAnsi);
// 一行里第 from 列到第 to 列（不含）看得见的字：点击热区按列算，中文占两列
const colsOf = (plain: string, from: number, to: number) => {
	let out = "";
	let col = 0;
	for (const ch of plain) {
		const w = Bun.stringWidth(ch);
		if (col >= from && col + w <= to) out += ch;
		col += w;
	}
	return out;
};
// 双栏时只看右栏：外框（│ 或选中高亮 ┃）、左列、中缝之后的部分
const rightPane = (lines: string[]) => plainOf(lines).map(l => l.split(/[│┃]/)[2] ?? "");

// 照 omp v19.4.9 的 Theme 写的替身（dark.json / light.json 各一套色）：主题里没有的色抛错，bgFill 在重置码后续底色
function mockTheme(dark: boolean, missing: string[] = []) {
	const fgTokens = ["accent", "border", "borderAccent", "borderMuted", "success", "error", "warning", "muted", "dim", "text", "customMessageLabel", "mdHeading", "mdCode", "mdQuote", "mdQuoteBorder", "mdHr", "mdListBullet"];
	const bgTokens = ["toolPendingBg", "customMessageBg", "selectedBg", "statusLineBg", "userMessageBg", "toolErrorBg"];
	const used = new Set<string>();
	const open = (tokens: string[], layer: number, t: string) => {
		const i = tokens.indexOf(t);
		if (i < 0 || missing.includes(t)) throw new Error(`Unknown theme color: ${t}`);
		used.add(t);
		return `\x1b[${layer};2;${dark ? 30 : 240};${i};${i}m`;
	};
	return {
		dark,
		used,
		fgOf: (t: string) => `\x1b[38;2;${dark ? 30 : 240};${fgTokens.indexOf(t)};${fgTokens.indexOf(t)}m`,
		bgOf: (t: string) => `\x1b[48;2;${dark ? 30 : 240};${bgTokens.indexOf(t)};${bgTokens.indexOf(t)}m`,
		fg: (t: string, s: string) => `${open(fgTokens, 38, t)}${s.replace(/\x1b\[(?:0|39)m/g, m => m + open(fgTokens, 38, t))}\x1b[39m`,
		bg: (t: string, s: string) => `${open(bgTokens, 48, t)}${s}\x1b[49m`,
		bgFill: (t: string, s: string) => `${open(bgTokens, 48, t)}${s.replace(/\x1b\[(?:0|49)m/g, m => m + open(bgTokens, 48, t))}\x1b[49m`,
		bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
		italic: (s: string) => `\x1b[3m${s}\x1b[23m`,
		symbols: { box: { topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", horizontal: "─", vertical: "│" }, sharp: { teeRight: "├", teeLeft: "┤", teeDown: "┬", teeUp: "┴", cross: "┼" } },
	};
}

test("按 Down 选中第二件后重画：选中标记落在第二件，按钮换成已完成；数字键在动手项上不拍板", () => {
	const st0: PanelState = { sel: 0, scroll: 0, full: false };
	const marked = (st: PanelState) => plainOf(paintPanel(items, st, 100, 14).lines).filter(l => l.startsWith("┃"));
	expect(marked(st0).join("\n")).toContain("第一件");
	expect(marked(st0).join("\n")).not.toContain("第二件");
	const st1 = step(st0, "down");
	const p1 = paintPanel(items, st1, 100, 14);
	expect(marked(st1).join("\n")).toContain("第二件");
	expect(marked(st1)[0]).toContain("❯ T2 [动手]");
	expect(plainOf(p1.lines).join("\n")).toContain("❯ (D)已完成");
	expect(plainOf(p1.lines).join("\n")).not.toContain("[ ("); // 无双重括号
	expect(keyAction("1", items, st1, 5)).toBeUndefined();
	expect(keyAction("d", items, st1, 5)).toEqual({ t: "done" });
	expect(keyAction("D", items, st1, 5)).toEqual({ t: "done" });
	expect(keyAction("1", items, st0, 5)).toEqual({ t: "pick", option: "甲" });
});

test("f 交给外层重开全屏；点操作栏、底栏工具和列表落到对应动作", () => {
	const st: PanelState = { sel: 0, scroll: 0, full: false };
	expect(keyAction("f", items, st, 5)).toEqual({ t: "full" });
	expect(keyAction("F", items, st, 5)).toEqual({ t: "full" });
	const p = paintPanel(items, st, 100, 14);
	const plain = plainOf(p.lines);
	const row = plain.findLastIndex(l => l.includes("(2)乙"));
	const col = Bun.stringWidth(plain[row].split("(2)乙")[0]); // 点击的列按屏幕上看得见的字算，不含颜色码
	expect(hitAt(p, row, col + 1)).toEqual({ t: "pick", option: "乙" });
	// 底栏的 (O)原文 与 (Esc)关闭 也可点击
	const footRow = plain.findIndex(l => l.includes("(O)原文"));
	expect(hitAt(p, footRow, Bun.stringWidth(plain[footRow].split("(O)原文")[0]) + 1)).toEqual({ t: "open" });
	expect(hitAt(p, footRow, Bun.stringWidth(plain[footRow].split("(Esc)关闭")[0]) + 1)).toEqual({ t: "close" });
	const listRow = plain.findIndex(l => l.includes("第二件"));
	expect(hitAt(p, listRow, 1)).toEqual({ t: "sel", i: 1 });
	expect(hitAt(p, listRow - 1, 5)).toEqual({ t: "sel", i: 1 }); // 一件占两行，两行都点得到
	expect(hitAt(p, listRow - 2, 5)).toBeUndefined(); // 两项之间的呼吸空行不响应点击
	expect(buttonsOf(items[0]).map(b => b.label)).toEqual(["(1)甲★", "(2)乙", "(E)自定义批复", "(C)会话追问"]);
	expect(allButtonsOf(items[0]).map(b => b.act)).toEqual([{ t: "pick", option: "甲" }, { t: "pick", option: "乙" }, { t: "text" }, { t: "chat" }]);
});

test("方向键：左右只在核心决策操作里移动，到头就停不绕去关闭；Enter 或 Return 执行聚焦的操作", () => {
	const st: PanelState = { sel: 0, scroll: 0, full: false, btn: 0, focus: "nav" };
	expect(keyAction("right", items, st, 5)).toEqual({ btn: 1, focus: "nav" });
	expect(keyAction("l", items, st, 5)).toEqual({ btn: 1, focus: "nav" });
	expect(keyAction("left", items, st, 5)).toEqual({ btn: 0, focus: "nav" });
	expect(keyAction("h", items, { ...st, btn: 2 }, 5)).toEqual({ btn: 1, focus: "nav" });
	const last = allButtonsOf(items[0]).length - 1;
	expect(keyAction("right", items, { ...st, btn: last }, 5)).toEqual({ btn: last, focus: "nav" });
	expect(keyAction("enter", items, st, 5)).toEqual({ t: "pick", option: "甲" });
	expect(keyAction("return", items, { ...st, btn: 1 }, 5)).toEqual({ t: "pick", option: "乙" });
	expect(keyAction("enter", items, { ...st, btn: 2 }, 5)).toEqual({ t: "text" });
	expect(keyAction("enter", items, { ...st, btn: 3 }, 5)).toEqual({ t: "chat" });
	expect(keyAction("enter", items, { ...st, sel: 1, btn: 0 }, 5)).toEqual({ t: "done" });
	// 没记过聚焦哪个按钮：按推荐的那个算
	const rec: Pending[] = [{ ...base, key: "#9", kind: "decide", n: 9, title: "t", options: opts, recommend: "乙" }];
	expect(keyAction("enter", rec, { sel: 0, scroll: 0, full: false }, 5)).toEqual({ t: "pick", option: "乙" });
	expect(keyAction("left", rec, { sel: 0, scroll: 0, full: false }, 5)).toEqual({ btn: 0, focus: "nav" });
	// 画面上聚焦的按钮带 ❯，底栏收拢导航与工具键
	const painted = plainOf(paintPanel(items, { ...st, btn: 1 }, 100, 14).lines).join("\n");
	expect(painted).toContain("❯ (2)乙");
	expect(painted).not.toContain("❯ (1)甲★");
	expect(painted).toContain("↑↓ 切项  ←→ 选操作  Enter 确认  Tab 滚正文");
	expect(painted).toContain("(O)原文  (Esc)关闭");
});

test("切到另一件自动聚焦它推荐的选项、回到操作栏；已经在头或尾时什么都不动", () => {
	const list: Pending[] = [
		{ ...base, key: "#1", kind: "decide", n: 1, title: "一", options: opts, recommend: "甲" },
		{ ...base, key: "#2", kind: "decide", n: 2, title: "二", options: opts, recommend: "乙" },
		{ ...base, key: "A/T3", kind: "do", item: "T3", title: "三", options: [] },
	];
	expect(defaultButton(list[0])).toBe(0);
	expect(defaultButton(list[1])).toBe(1);
	expect(defaultButton(list[2])).toBe(0);
	expect(defaultButton(undefined)).toBe(0);
	const st: PanelState = { sel: 0, scroll: 7, full: false, btn: 3, focus: "nav" };
	expect(keyAction("down", list, st, 5)).toEqual({ sel: 1, scroll: 0, btn: 1, focus: "nav" });
	expect(keyAction("j", list, { ...st, sel: 1 }, 5)).toEqual({ sel: 2, scroll: 0, btn: 0, focus: "nav" });
	expect(keyAction("up", list, { ...st, sel: 2 }, 5)).toEqual({ sel: 1, scroll: 0, btn: 1, focus: "nav" });
	expect(keyAction("k", list, { ...st, sel: 1 }, 5)).toEqual({ sel: 0, scroll: 0, btn: 0, focus: "nav" });
	expect(keyAction("up", list, st, 5)).toEqual({ focus: "nav" });
	expect(keyAction("down", list, { ...st, sel: 2 }, 5)).toEqual({ focus: "nav" });
	// 新选中的那件画出来时 ❯ 在它推荐的按钮上
	const next = { ...st, ...(keyAction("down", list, st, 5) as Partial<PanelState>) };
	expect(plainOf(paintPanel(list, next, 100, 16).lines).join("\n")).toContain("❯ (2)乙★");
});

test("Tab 把方向键交给正文：上下逐行滚，Enter 只回到操作栏不拍板；翻页、首尾键照常", () => {
	const nav: PanelState = { sel: 0, scroll: 4, full: false, btn: 0, focus: "nav" };
	expect(keyAction("tab", items, nav, 5)).toEqual({ focus: "body" });
	const body: PanelState = { ...nav, focus: "body" };
	expect(keyAction("down", items, body, 5)).toEqual({ scroll: 5 });
	expect(keyAction("j", items, body, 5)).toEqual({ scroll: 5 });
	expect(keyAction("up", items, body, 5)).toEqual({ scroll: 3 });
	expect(keyAction("k", items, { ...body, scroll: 0 }, 5)).toEqual({ scroll: 0 });
	expect(keyAction("enter", items, body, 5)).toEqual({ focus: "nav" });
	expect(keyAction("return", items, body, 5)).toEqual({ focus: "nav" });
	expect(keyAction("tab", items, body, 5)).toEqual({ focus: "nav" });
	expect(keyAction("shift+tab", items, body, 5)).toEqual({ focus: "nav" });
	expect(keyAction("shift+tab", items, nav, 5)).toEqual({ focus: "body" });
	// 左右随时回到操作栏
	expect(keyAction("right", items, body, 5)).toEqual({ btn: 1, focus: "nav" });
	// 翻页和首尾不看焦点
	for (const st of [nav, body]) {
		expect(keyAction("pageDown", items, st, 5)).toEqual({ scroll: 9 });
		expect(keyAction("space", items, st, 5)).toEqual({ scroll: 9 });
		expect(keyAction("pageUp", items, st, 5)).toEqual({ scroll: 0 });
		expect(keyAction("home", items, st, 5)).toEqual({ scroll: 0 });
		expect(keyAction("end", items, st, 5)).toEqual({ scroll: 1_000_000 });
	}
	// 直达键在正文焦点下照旧（不区分大小写）
	expect(keyAction("2", items, body, 5)).toEqual({ t: "pick", option: "乙" });
	expect(keyAction("e", items, body, 5)).toEqual({ t: "text" });
	expect(keyAction("E", items, body, 5)).toEqual({ t: "text" });
	expect(keyAction("c", items, body, 5)).toEqual({ t: "chat" });
	expect(keyAction("C", items, body, 5)).toEqual({ t: "chat" });
	expect(keyAction("o", items, body, 5)).toEqual({ t: "open" });
	expect(keyAction("O", items, body, 5)).toEqual({ t: "open" });
	expect(keyAction("q", items, body, 5)).toEqual({ t: "close" });
	expect(keyAction("Q", items, body, 5)).toEqual({ t: "close" });
	expect(keyAction("escape", items, body, 5)).toEqual({ t: "close" });
	// 没有待定项：只剩关闭和全屏
	const empty: PanelState = { sel: 0, scroll: 0, full: false };
	for (const id of ["up", "down", "left", "right", "enter", "tab", "pageDown", "1", "e", "c"]) expect(keyAction(id, [], empty, 5)).toBeUndefined();
	expect(keyAction("escape", [], empty, 5)).toEqual({ t: "close" });
	// 焦点在正文时：顶栏标「正文滚动」，中缝换成强调色，没有按钮带 ❯，底栏换成滚动说明
	const painted = paintPanel(items, body, 100, 14);
	const plain = plainOf(painted.lines).join("\n");
	expect(plain).toContain("正文滚动");
	expect(plain).not.toContain("❯ (");
	expect(plain).toContain("↑↓ 滚动  PgUp/PgDn 翻页  Tab/Enter 回操作栏");
	expect(painted.lines[4]).toContain("\x1b[36m│"); // 兜底主题的 borderAccent
	expect(paintPanel(items, nav, 100, 14).lines[4]).not.toContain("\x1b[36m│");
	expect(plainOf(paintPanel(items, nav, 100, 14).lines).join("\n")).toContain("↑↓ 切项  ←→ 选操作  Enter 确认  Tab 滚正文");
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

test("右栏分区：主标题、选项、推荐理由、背景依次出现，在汇报原文之前；按钮键帽与加粗选项双色分层", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "先修掉档吗", options: opts, recommend: "甲", why: "影响最大", background: "续上后掉到 **sonnet**" };
	const painted = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 40);
	const plain = rightPane(painted.lines);
	const at = (s: string) => plain.findIndex(l => l.includes(s));
	const order = ["先修掉档吗", "▎ 选项", "(1)甲★", "(2)乙", "▎ 推荐理由", "影响最大", "▎ 背景", "续上后掉到 sonnet", "▎ 汇报原文"].map(at);
	expect(order.every(i => i >= 0)).toBe(true);
	expect([...order].sort((a, b) => a - b)).toEqual(order);
	// 右栏不同选项之间留一空行，与项内后果行拉开层次
	expect(plain[at("(2)乙") - 1].trim()).toBe("");
	const raw = painted.lines.join("\n");
	expect(raw).toContain("\x1b[1;7m ❯ (1)甲★ \x1b[22;27m"); // 兜底主题：粗体反白整块胶囊，无外围方括号
	expect(raw).not.toContain("\x1b[1;30;46m");
	// 没聚焦时：主选项键帽警示色、文字粗体、紧凑星标警示色，次要操作键帽强调色+文字粗体
	const other = paintPanel([p], { sel: 0, scroll: 0, full: false, btn: 1 }, 120, 40).lines.join("\n");
	expect(other).toContain("\x1b[33m(1)");
	expect(other).toContain("\x1b[33m★");
	expect(other).toContain("\x1b[1;7m ❯ (2)乙 \x1b[22;27m");
	expect(other).toContain("\x1b[36m(E)");
	expect(other).toContain("\x1b[1m");
	expect(other).toContain("自定义批复");
	expect(other).toContain("\x1b[36m(C)");
	expect(other).toContain("会话追问");
});

test("52×10 分屏把宽度留给决定，并保留可点的操作栏", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "先核验打印稿再发送吗", options: opts };
	const painted = paintPanel([p], { sel: 0, scroll: 0, full: false }, 52, 10);
	expect(painted.lines.length).toBe(10);
	expect(painted.lines.every(l => visibleWidth(l) === 52)).toBe(true);
	const plain = plainOf(painted.lines).join("\n");
	expect(plain).toContain("先核验打印稿再发送吗");
	expect(plain).not.toContain("┼"); // 单栏：没有中缝
	expect(plain).not.toContain("待批列表");
	const hit = painted.hits.find(h => h.act.t === "pick")!;
	expect(hitAt(painted, hit.row, hit.from)).toEqual({ t: "pick", option: opts[0].option });
});

test("顶栏：宽屏点「全屏」切换；窄屏全屏时写「退出全屏」，主会话有新回复照样提示", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "t", options: opts };
	const wide = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 20, "会话有新回复");
	const top = stripAnsi(wide.lines[0]);
	expect(top.startsWith("╭─ 批示台 · 1 件 (1/1) · ● 会话有新回复 ─")).toBe(true);
	expect(top.endsWith(" (F)全屏 ─╮")).toBe(true);
	const col = Bun.stringWidth(top.split("(F)全屏")[0]);
	expect(hitAt(wide, 0, col + 1)).toEqual({ t: "full" });
	expect(hitAt(wide, 0, col - 1)).toBeUndefined();
	expect(wide.lines[0]).toContain("\x1b[1m\x1b[33m● 会话有新回复"); // 警示色粗体 + 圆点符号
	expect(wide.lines[0].startsWith("\x1b[48;5;233m")).toBe(true); // 顶栏自己的底色
	const narrow = stripAnsi(paintPanel([p], { sel: 0, scroll: 0, full: true }, 70, 20, "会话有新回复").lines[0]);
	expect(narrow).toContain("(F)退出全屏");
	expect(narrow).toContain("会话有新回复");
	expect(Bun.stringWidth(narrow)).toBe(70);
	// 更窄：次要的几段让位，全屏键和新回复留着
	const tiny = paintPanel([p], { sel: 0, scroll: 0, full: false }, 44, 20, "会话有新回复");
	expect(stripAnsi(tiny.lines[0])).toContain("会话有新回复");
	expect(stripAnsi(tiny.lines[0])).toContain("(F)全屏");
	expect(stripAnsi(tiny.lines[0])).not.toContain("Esc");
	const hit = tiny.hits.find(h => h.act.t === "full")!;
	expect(colsOf(stripAnsi(tiny.lines[0]), hit.from, hit.to)).toBe("(F)全屏");
});

test("发件箱：终稿原文紧跟在发到谁之后，操作栏 (E) 显示为「退回修改」", () => {
	const dir = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "panel-send-"));
	const f = `${dir}/draft.md`;
	require("node:fs").writeFileSync(f, "Hi Kyle，**PR** 可以合并了。");
	const p: Pending = { ...base, key: "#4", kind: "send", n: 4, title: "发给 Kyle", options: [{ option: "放行", consequence: "发出" }, { option: "不发", consequence: "不发" }], path: f, send: { to: "DM Kyle", as: "Parker", path: f, hash: "h", check: "none" } as never };
	const plain = plainOf(paintPanel([p], { sel: 0, scroll: 0, full: false }, 52, 30).lines);
	const at = (s: string) => plain.findIndex(l => l.includes(s));
	expect(at("发给 Kyle")).toBeGreaterThan(0);
	expect(at("发给 DM Kyle")).toBeLessThan(at("**PR** 可以合并了")); // 发出去的每个字符都看得到
	expect(at("**PR** 可以合并了")).toBeLessThan(at("选项"));
	expect(at("汇报原文")).toBe(-1);
	expect(at("补充正文")).toBe(-1);
	expect(plain[1]).toContain("[放行] A · #4");
	expect(buttonsOf(p).map(b => b.label)).toEqual(["(1)放行", "(2)不发", "(E)退回修改", "(C)会话追问"]);
});

test("汇报开头的要你定块上面已经分区画过：正文里剥掉不重复，只留块以外的补充正文", async () => {
	const fs = require("node:fs");
	const { pendingList, writeAskFile } = await import("./pending");
	const dir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "panel-strip-"));
	const ev = (kind: string, extra: Record<string, unknown>) => JSON.stringify({ ts: "2026-12-10T01:00:00.000Z", sid: "s", kind, line: "A", ...extra });
	try {
		const f = `${dir}/r.md`;
		const head = "# 上线评估\n\n要你定：今天上线吗\n- 做 → 今天全量上线\n- 不做 → 推到下周再发\n推荐：做（窗口今天关闭）\n";
		fs.writeFileSync(f, `${head}\n## 现状\n测试 **全部通过**，\`bun test\` 0 fail。\n- 回滚脚本已备好\n`);
		expect(stripDecisionBlock(fs.readFileSync(f, "utf8"))).toBe("# 上线评估\n\n## 现状\n测试 **全部通过**，`bun test` 0 fail。\n- 回滚脚本已备好\n");
		const [p] = pendingList(foldEvents([ev("ask", { n: 6, text: "今天上线吗", report: f })]));
		const plain = rightPane(paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 40).lines);
		const count = (s: string) => plain.filter(l => l.includes(s)).length;
		expect(count("今天全量上线")).toBe(1); // 只在「选项和后果」里出现一次
		expect(count("推到下周再发")).toBe(1);
		expect(count("窗口今天关闭")).toBe(1);
		expect(plain.join("\n")).not.toContain("要你定：");
		const at = (s: string) => plain.findIndex(l => l.includes(s));
		expect(at("推荐理由")).toBeLessThan(at("补充正文"));
		expect(at("补充正文")).toBeLessThan(at("上线评估"));
		expect(at("汇报原文")).toBe(-1);
		// 补充正文按 Markdown 排版
		expect(plain[at("测试")]).toContain("测试 全部通过，bun test 0 fail。");
		expect(plain[at("回滚脚本")]).toContain("• 回滚脚本已备好");
		// 整份汇报只有这个块：写一句说明
		fs.writeFileSync(f, "要你定：今天上线吗\n- 做 → 今天全量上线\n- 不做 → 推到下周再发\n推荐：做（窗口今天关闭）\n");
		const [only] = pendingList(foldEvents([ev("ask", { n: 6, text: "今天上线吗", report: f })]));
		expect(rightPane(paintPanel([only], { sel: 0, scroll: 0, full: false }, 120, 40).lines).join("\n")).toContain("(以上已含全部要点，按(O)可查原文)");
		// 程序代写的提问文件里还有一行背景：上面的「背景」区画过，正文里也不重复
		const g = `${dir}/ask.md`;
		writeAskFile(g, { text: "先修掉档吗", background: "续上后掉到 sonnet", options: [{ option: "修", consequence: "续上后还是 opus" }, { option: "不修", consequence: "继续掉档" }], recommend: "修", why: "影响所有任务", body: "更多细节在这里" });
		const [asked] = pendingList(foldEvents([ev("ask", { n: 7, text: "先修掉档吗", report: g, background: "续上后掉到 sonnet", options: [{ option: "修", consequence: "续上后还是 opus" }, { option: "不修", consequence: "继续掉档" }], recommend: "修", why: "影响所有任务" })]));
		const askPlain = rightPane(paintPanel([asked], { sel: 0, scroll: 0, full: false }, 120, 40).lines);
		expect(askPlain.filter(l => l.includes("续上后掉到 sonnet")).length).toBe(1);
		expect(askPlain.join("\n")).toContain("更多细节在这里");
		// 块解析不出来时不剥：整份原文照给，标出缺块
		fs.writeFileSync(f, "要你定：今天上线吗\n- 做 → 今天全量上线\n\n正文");
		const [broken] = pendingList(foldEvents([ev("ask", { n: 6, text: "今天上线吗", report: f })]));
		const brokenPlain = rightPane(paintPanel([broken], { sel: 0, scroll: 0, full: false }, 120, 40).lines).join("\n");
		expect(brokenPlain).toContain("汇报原文");
		expect(brokenPlain).toContain("要你定：今天上线吗");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

const longItem = (n = 30): Pending => ({ ...base, key: "#8", kind: "decide", n: 8, title: "长汇报", options: opts, recommend: "甲", why: "w", path: "/nonexistent/long.md", reportHash: "h", reportText: Array.from({ length: n }, (_, i) => `正文第 ${i + 1} 行`).join("\n\n") });

test("正文超出一屏：右边缘画按比例的滚动条，列标题行写第几到第几行；滚到底箭头消失；放得下就不画", () => {
	const p = longItem();
	const at = (scroll: number) => paintPanel([p], { sel: 0, scroll, full: false, focus: "body" }, 100, 20);
	const top = at(0);
	expect(top.maxScroll).toBeGreaterThan(0);
	const page = top.page!;
	expect(page).toBe(13); // 20 行里去掉顶栏、列标题两行、分隔线、按钮、提示行、底边
	const total = top.maxScroll + page;
	const head = (painted: ReturnType<typeof at>) => stripAnsi(painted.lines[1]);
	expect(head(top)).toContain(`1-${page}/${total}`);
	const mid = at(15);
	expect(head(mid)).toContain(`16-${15 + page}/${total}`);
	const end = at(1_000_000); // End 键：夹到最后一屏
	expect(head(end)).toContain(`${total - page + 1}-${total}/${total}`);
	// 滑块 ┃ 融入右外框，随滚动往下走；其余正文行右外框保持 │
	const thumbRows = (painted: ReturnType<typeof at>) => plainOf(painted.lines).map((l, i) => (l.endsWith("┃") ? i : -1)).filter(i => i >= 0);
	const bodyRows = (painted: ReturnType<typeof at>) => painted.page!;
	expect(bodyRows(top)).toBe(page);
	expect(thumbRows(top)[0]).toBe(3);
	expect(thumbRows(mid)[0]).toBeGreaterThan(thumbRows(top)[0]);
	expect(thumbRows(end).at(-1)).toBe(3 + page - 1);
	expect(thumbRows(top).length).toBe(thumbRows(end).length);
	expect(thumbRows(top).length).toBeLessThan(page);
	expect(top.lines[3]).toContain("\x1b[36m┃"); // 滑块用强调色
	// 一屏放得下：右外框没有滑块，也不写行号
	const short = paintPanel([longItem(1)], { sel: 0, scroll: 0, full: false }, 100, 30);
	expect(short.maxScroll).toBe(0);
	expect(plainOf(short.lines).some(l => l.endsWith("┃"))).toBe(false);
	expect(stripAnsi(short.lines[1])).not.toContain("/");
});

test("宽屏、标准屏、窄屏：行数正好、每一行正好铺满宽度，四边闭合，鼠标热区和画出来的字对得上", () => {
	const list: Pending[] = [
		{ ...longItem(), key: "#453", n: 453, task: "Billing-Monitor", title: "TASK-101 上还没做完的第 6、7、8 条现在做吗" },
		{ ...base, key: "M/T20", kind: "do", item: "T20", task: "Route-Fix", title: "在 WSL 里跑 getent hosts 排查路由", options: [], why: "在哪：终端\n不做会怎样：排查一直阻塞" },
		{ ...base, key: "#454", kind: "send", n: 454, task: "Weekly", title: "发周报给 Alice", options: [{ option: "放行", consequence: "发出" }, { option: "不发", consequence: "不发" }], recommend: "放行", reportHash: "h", reportText: "周报终稿", path: "/nonexistent/weekly.md", send: { to: "DM Alice", as: "Operator", path: "/nonexistent/weekly.md", hash: "h" }, release: "waiting" },
	];
	for (const [cols, rows] of [[120, 26], [80, 20], [52, 12]] as const) {
		for (let sel = 0; sel < list.length; sel++) {
			for (const focus of ["nav", "body"] as const) {
				const st: PanelState = { sel, scroll: sel === 0 ? 5 : 0, full: false, btn: defaultButton(list[sel]), focus };
				const painted = paintPanel(list, st, cols, rows, "会话有新回复");
				const plain = plainOf(painted.lines);
				expect(painted.lines.length).toBe(rows);
				for (const l of painted.lines) expect(visibleWidth(l)).toBe(cols);
				expect(plain[0].startsWith("╭")).toBe(true);
				expect(plain[0].endsWith("╮")).toBe(true);
				expect(plain.at(-1)).toBe(`╰${"─".repeat(cols - 2)}╯`);
				for (const l of plain.slice(1, -1)) expect(/^[│┃├].*[│┃┤]$/.test(l)).toBe(true);
				expect(painted.lines.join("")).not.toContain("\x1b[1;30;46m");
				// 每一行都从实心底色开始
				for (const l of painted.lines) expect(/^\x1b\[48;5;23[35]m/.test(l)).toBe(true);
				// 决策操作栏热区：那几列上画的正是这个决策按钮（胶囊内边距与聚焦标记）
				const buttons = allButtonsOf(list[sel]);
				const btnHits = painted.hits.filter(h => h.act.t !== "sel" && h.act.t !== "full" && h.act.t !== "open" && h.act.t !== "copy" && h.act.t !== "close");
				expect(btnHits.map(h => h.act)).toEqual(buttons.map(b => b.act));
				btnHits.forEach((h, i) => {
					const focused = focus === "nav" && i === st.btn;
					expect(colsOf(plain[h.row], h.from, h.to)).toBe(`${focused ? " ❯ " : "   "}${buttons[i].label} `);
					expect(hitAt(painted, h.row, h.from)).toEqual(buttons[i].act);
					expect(hitAt(painted, h.row, h.to - 1)).toEqual(buttons[i].act);
					expect(hitAt(painted, h.row, h.to)).not.toEqual(buttons[i].act);
				});
				// 底栏工具热区：(O)原文 与 (Esc)关闭
				const openHit = painted.hits.find(h => h.act.t === "open")!;
				const closeHit = painted.hits.find(h => h.act.t === "close")!;
				expect(colsOf(plain[openHit.row], openHit.from, openHit.to)).toBe("(O)原文");
				expect(colsOf(plain[closeHit.row], closeHit.from, closeHit.to)).toBe("(Esc)关闭");
				// 顶栏的全屏键
				const full = painted.hits.find(h => h.act.t === "full")!;
				expect(colsOf(plain[0], full.from, full.to)).toBe("(F)全屏");
				// 左列热区：双栏空间充裕时每件 2 行 + 项间 1 空行（空行无热区），落在外框之后、中缝之前；窄屏单栏没有左列
				const selHits = painted.hits.filter((h): h is Hit & { act: { t: "sel"; i: number } } => h.act.t === "sel");
				if (cols < 72) expect(selHits.length).toBe(0);
				else {
					expect(selHits.map(h => h.act.i)).toEqual([0, 0, 1, 1, 2, 2]);
					// 项 0 与项 1 之间、项 1 与项 2 之间各留 1 空行，且空行没有点击热区
					expect(selHits[2].row - selHits[1].row).toBe(2);
					expect(selHits[4].row - selHits[3].row).toBe(2);
					expect(hitAt(painted, selHits[1].row + 1, 2)).toBeUndefined();
					expect(colsOf(plain[selHits[1].row + 1], 1, selHits[1].to).trim()).toBe("");
					for (const h of selHits) {
						expect(h.from).toBe(1);
						expect(/^[│┃]$/.test(plain[h.row][0])).toBe(true);
						expect(colsOf(plain[h.row], h.to, h.to + 1)).toBe("│");
						expect(colsOf(plain[h.row], h.from, h.to).trim().length).toBeGreaterThan(0);
					}
					const chosen = selHits.filter(h => h.act.i === sel).map(h => plain[h.row]);
					expect(chosen[0]).toContain(`┃ ❯ ${sel === 1 ? "T20 " : `#45${sel === 0 ? 3 : 4}`} ${["[拍板]", "[动手]", "[放行]"][sel]} ${list[sel].task.slice(0, 6)}`);
					expect(chosen[1].startsWith("┃   ")).toBe(true);
					// 没选中的行：徽章和选中行的徽章在同一列
					const badgeCol = (l: string) => Bun.stringWidth(l.slice(0, l.search(/\[(拍板|动手|放行)\]/)));
					expect(new Set(selHits.filter((_, k) => k % 2 === 0).map(h => badgeCol(plain[h.row]))).size).toBe(1);
				}
			}
		}
	}
});

test("左列地方不够每件两行时退成每件一行，选中的那件留在可见范围里", () => {
	const many: Pending[] = Array.from({ length: 9 }, (_, k) => ({ ...base, key: `#${k + 1}`, kind: "decide" as const, n: k + 1, title: `第 ${k + 1} 件的标题`, options: opts, recommend: "甲" }));
	const painted = paintPanel(many, { sel: 7, scroll: 0, full: false }, 100, 14);
	const plain = plainOf(painted.lines);
	const selHits = painted.hits.filter(h => h.act.t === "sel");
	expect(new Set(selHits.map(h => h.row)).size).toBe(selHits.length); // 一行一件
	expect(selHits.length).toBe(painted.page);
	const chosen = plain.filter(l => l.startsWith("┃"));
	expect(chosen.length).toBe(1);
	expect(chosen[0]).toContain("┃ ❯ #8 [拍板] 第 8 件的标题");
	for (const l of painted.lines) expect(visibleWidth(l)).toBe(100);
	// 选中行整行铺选中底色
	const raw = painted.lines[plain.findIndex(l => l.startsWith("┃"))];
	expect(raw).toContain("\x1b[48;5;238m");
});

test("高度很小时从次要的行省起，按钮太多挤不下时换成一行文字提示；没有待定项时是一个闭合的小框", () => {
	const p: Pending = { ...base, key: "#3", kind: "decide", n: 3, title: "选哪个", options: Array.from({ length: 8 }, (_, k) => ({ option: `方案${k + 1}很长很长的名字`, consequence: "x" })), recommend: "方案1很长很长的名字" };
	for (const rows of [4, 5, 6, 8, 9, 11]) {
		const painted = paintPanel([p], { sel: 0, scroll: 0, full: false }, 60, rows);
		expect(painted.lines.length).toBe(rows);
		for (const l of painted.lines) expect(visibleWidth(l)).toBe(60);
		expect(stripAnsi(painted.lines.at(-1)!)).toBe(`╰${"─".repeat(58)}╯`);
	}
	const squeezed = paintPanel([p], { sel: 0, scroll: 0, full: false }, 60, 8);
	expect(squeezed.canEnter).toBe(false);
	expect(plainOf(squeezed.lines).join("\n")).toContain("按钮折叠：(F)全屏 · 1-9/E/C 直达");
	expect(squeezed.hits.filter(h => h.act.t === "pick")).toEqual([]);
	const roomy = paintPanel([p], { sel: 0, scroll: 0, full: false }, 60, 24);
	expect(roomy.canEnter).toBe(true);
	expect(roomy.hits.filter(h => h.act.t === "pick").length).toBe(8);
	const empty = paintPanel([], { sel: 0, scroll: 0, full: false }, 60, 20);
	expect(empty.canEnter).toBe(false);
	expect(plainOf(empty.lines)).toEqual([expect.stringContaining("╭─ 批示台 · 0 件"), expect.stringContaining("没有等你的事。"), `╰${"─".repeat(58)}╯`]);
	for (const l of empty.lines) expect(visibleWidth(l)).toBe(60);
});

test("窄屏按钮折叠时禁止左右移动隐藏焦点与 Enter 盲确认，提示按 (F) 全屏，直达键照常生效", () => {
	const sendItem: Pending = {
		...base,
		key: "#45",
		kind: "send",
		n: 45,
		title: "发版通知终稿",
		options: [
			{ option: "放行并立即发送全员通知", consequence: "立即发出" },
			{ option: "暂缓并等待二次复核确认", consequence: "暂不发出" },
			{ option: "改发到内部灰度观察频道", consequence: "灰度发送" },
			{ option: "取消本次外发并归档草稿", consequence: "直接归档" },
		],
		recommend: "放行并立即发送全员通知",
		path: "/nonexistent/send.md",
		reportHash: "h",
		reportText: "终稿正文",
		send: { to: "DM Alice", as: "Operator", path: "/nonexistent/send.md", hash: "h" },
		release: "waiting",
	};
	const st: PanelState = { sel: 0, scroll: 0, full: false, btn: 0, focus: "nav" };
	const painted = paintPanel([sendItem], st, 38, 12);
	const plain = plainOf(painted.lines).join("\n");
	expect(painted.canEnter).toBe(false);
	expect(plain).toContain("按钮折叠：(F)全屏 · 1-9/E/C 直达");
	expect(plain).not.toContain("Enter 确认");
	for (const key of ["left", "h", "right", "l", "enter", "return"]) {
		expect(keyAction(key, [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toBeUndefined();
	}
	// 在正文焦点下按 Enter 仍可安全回到 nav，不触发拍板
	expect(keyAction("enter", [sendItem], { ...st, focus: "body" }, painted.page!, { canEnter: painted.canEnter })).toEqual({ focus: "nav" });
	// 直达键与全屏键照常生效
	expect(keyAction("f", [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toEqual({ t: "full" });
	expect(keyAction("1", [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toEqual({ t: "pick", option: "放行并立即发送全员通知" });
	expect(keyAction("e", [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toEqual({ t: "text" });
	expect(keyAction("c", [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toEqual({ t: "chat" });
	expect(keyAction("o", [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toEqual({ t: "open" });
	expect(keyAction("escape", [sendItem], st, painted.page!, { canEnter: painted.canEnter })).toEqual({ t: "close" });
});

test("omp 传来深色或浅色 theme：底色、强调色、盒框都走它的，每行照样正好铺满；主题缺色也不抛错", () => {
	const list: Pending[] = [{ ...longItem(), background: "背景里有 `代码`" }, { ...base, key: "A/T2", kind: "do", item: "T2", title: "第二件", options: [] }];
	for (const dark of [true, false]) {
		for (const [cols, rows] of [[120, 26], [80, 20], [52, 12]] as const) {
			const theme = mockTheme(dark);
			const painted = paintPanel(list, { sel: 0, scroll: 3, full: false, btn: 0, focus: "nav" }, cols, rows, "会话有新回复", theme);
			expect(painted.lines.length).toBe(rows);
			for (const l of painted.lines) expect(visibleWidth(l)).toBe(cols);
			const raw = painted.lines.join("\n");
			expect(raw).not.toContain("48;5;"); // 没有兜底的 256 色底
			expect(raw).not.toContain("\x1b[1;7m"); // 聚焦按钮用主题的选中底色，不用反白
			expect(raw).not.toContain("\x1b[1;30;46m");
			expect(painted.lines[0].startsWith(theme.bgOf("statusLineBg"))).toBe(true);
			for (const l of painted.lines.slice(1, rows >= 11 ? -2 : -1)) expect(l.startsWith(theme.bgOf("toolPendingBg"))).toBe(true);
			// 每一行里的重置码后面，这一行的底色都续上
			for (const l of painted.lines) {
				const own = l.slice(0, l.indexOf("m") + 1);
				const body = l.slice(0, l.lastIndexOf("\x1b[49m"));
				for (const m of body.matchAll(/\x1b\[(?:0|49)m/g)) expect(body.slice((m.index ?? 0) + m[0].length).startsWith(own)).toBe(true);
			}
			// 聚焦按钮：选中底色胶囊内保持双色键帽（警示色）+ 选项文字（主色粗体）+ 紧凑星标（警示色）
			const btnRow = painted.lines.find(l => stripAnsi(l).includes("❯ (1)甲★"))!;
			expect(btnRow).toContain(`${theme.bgOf("selectedBg")}`);
			expect(btnRow).toContain(`${theme.fgOf("warning")}(1)`);
			expect(btnRow).toContain(`${theme.fgOf("text")}甲`);
			expect(btnRow).toContain(`${theme.fgOf("warning")}★`);
			expect([...theme.used]).toEqual(expect.arrayContaining(["statusLineBg", "toolPendingBg", "selectedBg", "border", "borderMuted", "borderAccent", "accent", "muted", "warning"]));
			if (cols >= 72) expect(raw).toContain(theme.fgOf("mdCode")); // 背景区按 Markdown 上色
		}
	}
	// 自定义主题缺几个色：换相近的色，照样画完
	const partial = mockTheme(true, ["selectedBg", "borderAccent", "statusLineBg", "customMessageLabel", "mdCode"]);
	const painted = paintPanel(list, { sel: 0, scroll: 0, full: false, focus: "body" }, 100, 20, "", partial);
	expect(painted.lines.length).toBe(20);
	for (const l of painted.lines) expect(visibleWidth(l)).toBe(100);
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

test("复制：Y 键和底栏 (Y)复制 都给出 copy 动作", () => {
	const p = { key: "#1", kind: "decide", n: 1, task: "A", title: "跑这条命令吗", options: [{ option: "跑", consequence: "执行 lark-cli auth login" }], staleBody: false, opened: "" } as never;
	expect(keyAction("y", [p], { sel: 0, scroll: 0, full: false }, 10)).toEqual({ t: "copy" });
	const painted = paintPanel([p], { sel: 0, scroll: 0, full: false }, 120, 30);
	const hit = painted.hits.find(h => h.act.t === "copy")!;
	expect(painted.lines[hit.row]).toBeDefined();
	expect(hitAt(painted, hit.row, hit.from)).toEqual({ t: "copy" });
});
