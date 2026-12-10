// 待定面板（Alt+J 或 /待定）：左边是等你的每一件，右边是它的汇报原文，下面是可点的选项。
// 画成 pi-tui 的 canvas 节点并以 mouse:"click" 打开：面板自己收鼠标，不依赖 tui.mouse 设置；主会话在跑也能打开。
// 这里只管画和把按键、点击翻成动作；记账由 index.ts 做
import { type Pending, pendingList, readReport } from "./pending";
import type { Ask, Table } from "./table";
import { clipTo, width, wrap } from "./screen";

export type PanelAction = { t: "pick"; option: string } | { t: "done" } | { t: "text" } | { t: "open" } | { t: "close" } | { t: "full" };
export type Hit = { row: number; from: number; to: number; act: PanelAction | { t: "sel"; i: number } | { t: "full" } };
export interface PanelState { sel: number; scroll: number; full: boolean }
export interface Painted { lines: string[]; hits: Hit[]; maxScroll: number; shown?: string } // shown：画面上那份汇报的哈希，拍板时核对没被换掉

const LIST_MAX = 34;
export const statusOf = (p: Pending): string => {
	if (p.kind === "send" && p.send) {
		const hash = p.reportHash !== undefined ? (p.reportHash || undefined) : (p.path ? readReport(p.path)?.hash : undefined);
		const differs = p.path && hash !== p.send.hash; // 登记后终稿被改过：放行绑的是登记的那一版，先提醒
		return `${p.release === "released" ? "已放行" : p.release === "changed" ? "放行后终稿改过" : "待放行"}${differs && p.release !== "changed" ? " · ⚠ 终稿和登记版不同，放行的是登记版" : ""}`;
	}
	return [p.staleBody ? "正文未更新" : "", p.missing ? "汇报缺「要你定」块" : ""].filter(Boolean).join(" · ");
};
export const keyLabel = (p: Pending) => (p.n !== undefined ? `#${p.n}` : `${p.item ?? ""}`);
// 选中这一件时下面的按钮：拍板和发件是块里的选项，动手是「做完了」；都能自己写
export function buttonsOf(p: Pending): Array<{ label: string; act: PanelAction }> {
	const out: Array<{ label: string; act: PanelAction }> =
		p.kind === "do" ? [{ label: "d 做完了", act: { t: "done" } }] : p.options.map((o, i) => ({ label: `${i + 1} ${o.option}${o.option === p.recommend ? "★" : ""}`, act: { t: "pick", option: o.option } }));
	out.push({ label: "e 自己写", act: { t: "text" } }, { label: "o 全文", act: { t: "open" } });
	return out;
}

// 右栏分区：标题 → 问题 → 选项和后果 → 推荐和理由 → 背景 → 汇报正文。前五区不看正文就能拍板
const B = "\x1b[1m", D = "\x1b[2m", C = "\x1b[36m", Y = "\x1b[33m", R = "\x1b[0m";
const section = (name: string, room: number) => `${D}── ${name} ${"─".repeat(Math.max(0, Math.min(room, 48) - width(name) - 4))}${R}`;
export function reportLines(p: Pending, room: number): string[] {
	const out: string[] = [];
	const add = (s: string, style = "") => out.push(...wrap(s.replace(/\t/g, "  "), room).map(l => (style ? `${style}${l}${R}` : l)));
	add(`${p.task}${p.item ? ` / ${p.item}` : ""}${p.n !== undefined ? ` · #${p.n}` : ""}${statusOf(p) ? ` · ${statusOf(p)}` : ""}`, D);
	out.push(section(p.kind === "do" ? "要你做" : p.kind === "send" ? "要你放行" : "要你定", room));
	add(p.title, B);
	if (p.send) add(`发到 ${p.send.to} · 以 ${p.send.as} 的名义`);
	if (p.missing) add(`（${p.missing}）`, Y);
	// 发件箱要审的是终稿本身：紧跟在发到谁后面，选项（放行/不发）放到后面和底部按钮
	const text = p.path ? (p.reportText ?? (p.reportHash !== undefined ? undefined : readReport(p.path)?.text) ?? `（读不到 ${p.path}）`) : "（没有汇报文件）";
	if (p.kind === "send") {
		out.push(section("终稿原文", room));
		for (const l of text.split("\n")) add(l);
	}
	if (p.options.length) {
		out.push(section("选项和后果", room));
		p.options.forEach((o, i) => {
			const star = o.option === p.recommend;
			add(`${star ? "★" : " "} ${i + 1} ${o.option}`, star ? `${B}${C}` : B);
			add(`    → ${o.consequence}`);
		});
	}
	if (p.recommend || p.why) {
		out.push(section(p.kind === "do" ? "在哪、不做会怎样" : "推荐和理由", room));
		if (p.recommend) add(`推荐：${p.recommend}`, `${B}${C}`);
		for (const l of (p.why ?? "").split("\n").filter(Boolean)) add(p.kind === "do" ? l : `理由：${l}`);
	}
	if (p.background) {
		out.push(section("背景", room));
		add(p.background);
	}
	if (p.kind !== "send") {
		out.push(section("汇报原文", room));
		for (const l of text.split("\n")) add(l);
	}
	return out;
}

export function paintPanel(items: Pending[], st: PanelState, w: number, h: number, extra = ""): Painted {
	const hits: Hit[] = [];
	const lines: string[] = [];
	const cols = Math.max(8, w);
	const narrow = cols < 72;
	const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - width(s)));
	const fullKey = `f ${st.full ? "退出全屏" : "全屏"}`;
	const head = narrow ? `待定 ${Math.min(st.sel + 1, items.length)}/${items.length} · ↑↓ 换项 · PgUp/PgDn 翻 · ` : `待定 ${items.length} 件 · ↑↓ 选 · 数字或点按钮拍板 · PgUp/PgDn 翻 · `;
	const header = `${head}${fullKey}${narrow ? "" : " · Esc 关"}${extra ? ` · ${extra}` : ""}`;
	lines.push(clipTo(header, cols));
	if (width(head) < cols) hits.push({ row: 0, from: width(head), to: Math.min(cols, width(head) + width(fullKey)), act: { t: "full" } }); // 点顶栏的「全屏」切换

	if (!items.length) {
		lines.push("没有等你的事。");
		return { lines, hits, maxScroll: 0 };
	}
	const p = items[Math.min(st.sel, items.length - 1)];
	const buttons = buttonsOf(p);
	const bottom: string[] = [];
	let row = "";
	const btnRows: Array<Array<{ from: number; to: number; act: PanelAction }>> = [[]];
	for (const b of [...buttons, { label: "Esc 关", act: { t: "close" } as PanelAction }]) {
		const cell = `[ ${clipTo(b.label, cols - 4)} ]`; // 宽度按纯文字算；上色在拼好后做
		if (row && width(row) + 1 + width(cell) > cols) {
			bottom.push(row);
			row = "";
			btnRows.push([]);
		}
		const from = row ? width(row) + 1 : 0;
		row = row ? `${row} ${cell}` : cell;
		btnRows[btnRows.length - 1].push({ from, to: from + width(cell), act: b.act });
	}
	bottom.push(row);
	const styled = (r: string) => r.replace(/\[ (\d [^\]]*?) \]/g, (_m, l: string) => `${l.endsWith("★") ? "\x1b[1;30;46m" : "\x1b[1;7m"}[ ${l} ]\x1b[0m`); // 推荐的选项青底，其余选项反白
	const fallback = bottom.length > h - 4;
	const menu = fallback ? [clipTo("数字 选 · PgDn 翻 · e 写 · o 全文 · Esc", cols)] : bottom;
	const body = Math.max(1, h - 2 - menu.length);
	const left = narrow ? 0 : Math.min(LIST_MAX, Math.floor(cols / 3));
	const right = narrow ? cols : cols - left - 3;
	const shown = p.reportHash !== undefined ? (p.reportHash || undefined) : (p.path ? readReport(p.path)?.hash : undefined);
	const report = reportLines(p, right);
	const maxScroll = Math.max(0, report.length - body);
	const scroll = Math.min(st.scroll, maxScroll);
	const first = Math.max(0, Math.min(st.sel - Math.floor(body / 2), items.length - body));
	for (let r = 0; r < body; r++) {
		const i = first + r;
		const it = narrow ? undefined : items[i];
		const mark = i === st.sel ? "▶" : " ";
		const cell = it ? clipTo(`${mark}${it.kind === "send" ? "✉" : it.kind === "do" ? "◆" : "?"} ${keyLabel(it)} ${it.title}`, left) : "";
		if (it) hits.push({ row: lines.length, from: 0, to: left, act: { t: "sel", i } });
		const detail = report[scroll + r] ?? "";
		lines.push(`${narrow ? "" : `${pad(cell, left)} │ `}${detail}\x1b[0m`);
	}
	lines.push("─".repeat(cols));
	menu.forEach((b, k) => {
		for (const c of fallback ? [] : btnRows[k]) hits.push({ row: lines.length, ...c });
		lines.push(styled(b));
	});
	return { lines, hits, maxScroll, shown };
}

// 动作要落到的那件，按现在的任务表确认：已经不在待定里、带编号的提问已关、或归属（任务/事项/汇报路径/类型）刚变更过，返回 undefined（不记账）
export function actionTarget(l: Table, p: Pending): { ask?: Ask } | undefined {
	const current = pendingList(l).find(x => x.key === p.key);
	if (!current) return undefined;
	if (current.task !== p.task || (current.item ?? "") !== (p.item ?? "") || (current.path ?? "") !== (p.path ?? "") || current.kind !== p.kind) return undefined;
	if (p.n === undefined) return {};
	const ask = l.asks.get(p.n);
	return ask && ask.line === p.task && (ask.item ?? "") === (p.item ?? "") && (ask.report ?? "") === (p.path ?? "") ? { ask } : undefined;
}

// 用户看到的那版汇报在拍板前被负责 agent 改了：不记账，刷新让他看新版再定。
// 优先比对构造待定项时锁定的快照哈希，避免滚动重绘把基线覆写成新版。
export const reportChanged = (painted: Painted | undefined, p: Pending): boolean => {
	if (!p.path) return false;
	const baseline = p.reportHash !== undefined ? (p.reportHash || undefined) : painted?.shown;
	return baseline !== readReport(p.path)?.hash;
};

// 只有左键按下才触发按钮：右键、中键不拍板
export const isLeftPress = (e: { button?: string; action?: string }) => e.action === "press" && e.button === "left";
// 鼠标事件翻成面板动作：滚轮滚正文，左键按下点到哪算哪，其余（右键、中键、松开）不动作
export function mouseAction(e: { row: number; col: number; button?: string; action?: string }, painted: Painted | undefined, scroll: number): { scroll: number } | PanelAction | { t: "sel"; i: number } | { t: "full" } | undefined {
	if (e.button === "wheel-down") return { scroll: scroll + 3 };
	if (e.button === "wheel-up") return { scroll: Math.max(0, scroll - 3) };
	if (!isLeftPress(e) || !painted) return undefined;
	return hitAt(painted, e.row, e.col);
}

// 什么时候算用户看过选中的那份汇报：打开面板时的第一件，或用户用按键、点击换到的那件；拍完板自动落到下一件不算
export type ReadCause = "open" | "user" | "after-action";
export const countsAsRead = (cause: ReadCause, before: number, after: number) => cause === "open" || (cause === "user" && before !== after);

// 点击落在哪个区域；行列按面板左上角从 0 算
export function hitAt(p: Painted, row: number, col: number): Hit["act"] | undefined {
	return p.hits.find(h => h.row === row && col >= h.from && col < h.to)?.act;
}

// 按键 → 动作；返回 undefined 表示不处理
export function keyAction(id: string, items: Pending[], st: PanelState, page: number): Partial<PanelState> | PanelAction | undefined {
	const p = items[st.sel];
	if (id === "escape" || id === "q") return { t: "close" };
	if (id === "up" || id === "k") return { sel: Math.max(0, st.sel - 1), scroll: 0 };
	if (id === "down" || id === "j") return { sel: Math.min(items.length - 1, st.sel + 1), scroll: 0 };
	if (id === "pageDown" || id === "space") return { scroll: st.scroll + page };
	if (id === "pageUp") return { scroll: Math.max(0, st.scroll - page) };
	if (id === "f") return { t: "full" };
	if (!p) return undefined;
	if (id === "e") return { t: "text" };
	if (id === "o") return { t: "open" };
	if (id === "d" && p.kind === "do") return { t: "done" };
	if (/^[1-9]$/.test(id) && p.kind !== "do") {
		const o = p.options[Number(id) - 1];
		return o ? { t: "pick", option: o.option } : undefined;
	}
	return undefined;
}

// 输入框上方的常驻区：每件一行，最多 6 行
export const CARD_MAX = 6;
export function pendingCards(items: Pending[], cols: number): string[] {
	if (!items.length) return [];
	const w = Math.max(20, cols - 1);
	const first = items.find(p => p.kind !== "do" && p.n !== undefined);
	const reply = first ? ` · 或回「${first.n} ${first.recommend ?? first.options[0]?.option ?? "做"}」` : "";
	const out = [clipTo(`⏳ 等你 ${items.length} 件 · Alt+J 打开${reply}`, w)];
	for (const p of items.slice(0, CARD_MAX)) {
		const icon = p.kind === "send" ? "✉" : p.kind === "do" ? "◆" : "?";
		const tail = p.kind === "do" ? "动手" : p.recommend ? `推荐 ${p.recommend}` : "";
		out.push(clipTo(`  ${icon} ${keyLabel(p)} ${p.task} · ${p.title} · ${[statusOf(p), tail].filter(Boolean).join(" · ")}`, w));
	}
	if (items.length > CARD_MAX) out.push(clipTo(`  … 还有 ${items.length - CARD_MAX} 件，Alt+J 看全部`, w));
	return out;
}
