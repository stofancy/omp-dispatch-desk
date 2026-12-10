import { expect, test } from "bun:test";
import { actionTarget, countsAsRead, buttonsOf, hitAt, keyAction, paintPanel, type PanelState } from "./panel";
import type { Pending } from "./pending";
import { foldEvents } from "./table";

const opts = [{ option: "甲", consequence: "a" }, { option: "乙", consequence: "b" }];
const base = { task: "A", check: "未核对" as const, staleBody: false, opened: "" };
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
	const col = p.lines[row].indexOf("[ 2 乙");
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
