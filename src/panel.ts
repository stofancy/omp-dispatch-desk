// 批示台（Alt+J、/批示 或 /待定）：左边是等你的每一件，右边是它的详情，下面是可点、可用方向键选的操作。
// 画成 pi-tui 的 canvas 节点并以 mouse:"click" 打开：批示台自己收鼠标，不依赖 tui.mouse 设置；主会话在跑也能打开。
// 整个批示台是四边闭合的圆角窗框，每一行都铺满宽度的实心底色：盖在对话流上时底下的字不会透出来。
// 这里只管画和把按键、点击翻成动作；记账由 index.ts 做
import { type Pending, pendingList, readReport, stripDecisionBlock } from "./pending";
import type { Ask, Table } from "./table";
import { type BgToken, type FgToken, clipAnsi, fillSurface, kindBadge, padAnsi, renderMdLines, resolveTheme, visibleWidth, wrapText } from "./tui";

export { stripDecisionBlock };
export type PanelAction = { t: "pick"; option: string } | { t: "done" } | { t: "text" } | { t: "chat" } | { t: "open" } | { t: "copy" } | { t: "close" } | { t: "full" };
export type Hit = { row: number; from: number; to: number; act: PanelAction | { t: "sel"; i: number } | { t: "full" } };
// focus：方向键现在管哪一块。nav = 上下切待定项、左右选底部操作；body = 上下逐行滚右侧正文
export type PanelFocus = "nav" | "body";
export interface PanelState { sel: number; scroll: number; full: boolean; btn?: number; focus?: PanelFocus }
// shown：画面上那份汇报的哈希，拍板时核对没被换掉；page：正文区的行数，翻页按它走；canEnter：当前画面画出了可确认按钮，未折叠成压缩提示时才允许 Enter 执行
export interface Painted { lines: string[]; hits: Hit[]; maxScroll: number; shown?: string; page?: number; canEnter?: boolean }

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
export interface PanelButton { key: string; text: string; label: string; act: PanelAction; recommended?: boolean }
// 选中这一件时操作栏里的核心决策动作（方向键 ←→ 与 Enter 只管这一排；查看原文、全屏和关闭放在底栏和顶栏）
export function buttonsOf(p: Pending): PanelButton[] {
	const mk = (key: string, text: string, act: PanelAction, recommended = false): PanelButton => ({
		key,
		text,
		label: `(${key})${text}${recommended ? "★" : ""}`,
		act,
		...(recommended ? { recommended } : {}),
	});
	const out: PanelButton[] =
		p.kind === "do"
			? [mk("D", "已完成", { t: "done" })]
			: p.options.map((o, i) => mk(String(i + 1), o.option, { t: "pick", option: o.option }, o.option === p.recommend));
	out.push(
		mk("E", p.kind === "send" ? "退回修改" : "自定义批复", { t: "text" }),
		mk("C", "会话追问", { t: "chat" }),
	);
	return out;
}
// 底部操作栏供方向键 ←→ 遍历的全部按钮（只含决策动作，不混入原文/关闭）
export function allButtonsOf(p: Pending): PanelButton[] {
	return buttonsOf(p);
}
// 切到一件待定项时默认聚焦的按钮：推荐的那个选项；没有推荐就是第一个
export function defaultButton(p: Pending | undefined): number {
	if (!p?.recommend) return 0;
	const i = buttonsOf(p).findIndex(b => b.act.t === "pick" && b.act.option === p.recommend);
	return i >= 0 ? i : 0;
}

// 右栏详情：直接呈现主问题标题，再用轻盈小节标题与留白分段（选项 → 推荐理由 → 背景 → 补充正文），
// 不画满屏拖尾横线，也不重复贴汇报开头的「要你定」块。
// context：第一行写任务、事项和编号（批示台有列标题行时由列标题行写，这里省掉）
export function reportLines(p: Pending, room: number, rawTheme?: unknown, opts: { context?: boolean } = {}): string[] {
	const theme = resolveTheme(rawTheme);
	const width = Math.max(4, Math.floor(room));
	const out: string[] = [];
	const add = (s: string, paint?: (t: string) => string) => out.push(...wrapText(s.replace(/\t/g, "  "), width).map(l => (paint ? paint(l) : l)));
	// 首行带前缀、续行缩进到前缀之后
	const hang = (prefix: string, s: string, paint?: (t: string) => string) => {
		const indent = visibleWidth(prefix);
		wrapText(s.replace(/\t/g, "  "), Math.max(4, width - indent)).forEach((l, i) => out.push(`${i === 0 ? prefix : " ".repeat(indent)}${paint ? paint(l) : l}`));
	};
	const rail = theme.symbols.glyph("advisor.rail", "▎");
	const heading = (name: string) => {
		if (out.length && out[out.length - 1] !== "") out.push("");
		out.push(`${theme.fg("borderAccent", rail)} ${theme.fg("muted", name)}`);
	};
	const dim = (t: string) => theme.fg("dim", t);
	const muted = (t: string) => theme.fg("muted", t);
	const warn = (t: string) => theme.fg("warning", t);
	const strong = (t: string) => theme.bold(theme.fg("text", t));

	const status = statusOf(p);
	if (opts.context !== false) add(`${p.task}${p.item ? ` / ${p.item}` : ""}${p.n !== undefined ? ` · #${p.n}` : ""}${status ? ` · ${status}` : ""}`, dim);
	else if (status) {
		add(status, warn);
		out.push("");
	}
	add(p.title, strong);
	if (p.send) add(`发给 ${p.send.to} · 以 ${p.send.as} 的名义`, muted);
	if (p.missing) add(`(${p.missing})`, warn);
	const read = p.path ? (p.reportText ?? (p.reportHash !== undefined ? undefined : readReport(p.path)?.text)) : undefined;
	const text = read ?? (p.path ? `(读不到 ${p.path})` : "(没有汇报文件)");
	// 发件箱要审的是终稿本身：用 OMP 原生细竖条 ▎ 框出原文（不做 Markdown 排版，发出去的每个字符都看得到）
	if (p.kind === "send") {
		heading("终稿原文");
		const bar = `${theme.fg("borderAccent", rail)} `;
		for (const l of text.split("\n")) hang(bar, l);
	}
	if (p.options.length) {
		heading("选项");
		p.options.forEach((o, i) => {
			if (i > 0) out.push(""); // 选项之间留一空行，与项内折行及后果行拉开分组间距
			const rec = o.option === p.recommend;
			const keyRaw = `(${i + 1})`;
			const keyW = visibleWidth(keyRaw);
			const keyTag = theme.fg("warning", keyRaw);
			const indent = " ".repeat(keyW);
			const optWidth = Math.max(4, width - keyW - (rec ? 1 : 0));
			const optLines = wrapText(o.option.replace(/\t/g, "  "), optWidth);
			optLines.forEach((l, idx) => {
				const star = rec && idx === optLines.length - 1 ? theme.fg("warning", "★") : "";
				out.push(`${idx === 0 ? keyTag : indent}${strong(l)}${star}`);
			});
			hang(indent, o.consequence, muted);
		});
	}
	if (p.kind === "do" && p.why) {
		heading("说明");
		for (const l of p.why.split("\n").filter(Boolean)) add(l, muted);
	} else if (p.why) {
		heading("推荐理由");
		for (const l of p.why.split("\n").filter(Boolean)) add(l);
	}
	if (p.background) {
		heading("背景");
		out.push(...renderMdLines(p.background, width, theme));
	}
	if (p.kind !== "send") {
		if (read === undefined) {
			heading("汇报原文");
			add(text, dim);
			return out;
		}
		// 汇报开头的块解析成功时，上面几区已经是它的全部内容：正文只留块以外的部分
		let body = p.missing ? read : stripDecisionBlock(read);
		const stripped = body !== read;
		const lead = /^\s*背景[:：][ \t]*(.*)(?:\n|$)/.exec(body);
		if (stripped && p.background && lead && lead[1].trim() === p.background.trim()) body = body.slice(lead[0].length);
		heading(stripped ? "补充正文" : "汇报原文");
		const rows = renderMdLines(body, width, theme);
		if (rows.length) out.push(...rows);
		else add(stripped ? "(以上已含全部要点，按(O)可查原文)" : "(汇报是空的)", dim);
	}
	return out;
}

export function paintPanel(items: Pending[], st: PanelState, w: number, h: number, extra = "", rawTheme?: unknown): Painted {
	const theme = resolveTheme(rawTheme);
	const box = theme.symbols.box;
	const cols = Math.max(8, Math.floor(w));
	const rows = Math.max(4, Math.floor(h));
	const hits: Hit[] = [];
	const lines: string[] = [];
	const frame = (t: string) => theme.fg("border", t);
	const surface = (bg: BgToken, row: string) => fillSurface(theme, bg, row, cols);
	// 外框里的一行：左外框 + 正好 cols - 2 列的内容 + 右外框（左右外框可单独高亮作选中条与滚动滑块）
	const framed = (bg: BgToken, inner: string, leftEdge = frame(box.vertical), rightEdge = frame(box.vertical)) =>
		surface(bg, `${leftEdge}${padAnsi(inner, cols - 2)}${rightEdge}`);
	const narrow = cols < 72;
	const sel = items.length ? Math.min(Math.max(0, st.sel), items.length - 1) : 0;
	const focus: PanelFocus = st.focus === "body" && items.length ? "body" : "nav";

	// ---------- 顶栏：╭─ 批示台 · N 件 (i/N) [· 正文滚动] [· ● 会话有新回复] ─── (F)全屏 ─╮ ----------
	const cursorGlyph = theme.symbols.glyph("nav.cursor", "❯");
	const dotGlyph = theme.symbols.glyph("status.enabled", "●");
	const downGlyph = theme.symbols.glyph("nav.collapse", "▾");
	interface Seg { text: string; tone: FgToken; bold?: boolean }
	const fullKeyPart = "(F)";
	const fullTextPart = st.full ? "退出全屏" : "全屏";
	const fullLabel = `${fullKeyPart}${fullTextPart}`;
	const fullStyled = `${theme.fg("accent", fullKeyPart)}${theme.fg("text", fullTextPart)}`;
	const fullWidth = visibleWidth(fullLabel);
	const count = (short: boolean): Seg => ({ text: items.length ? (short ? `批示台 ${sel + 1}/${items.length}` : `批示台 · ${items.length} 件 (${sel + 1}/${items.length})`) : "批示台 · 0 件", tone: "text", bold: true });
	const bodyTag: Seg[] = focus === "body" ? [{ text: "正文滚动", tone: "borderAccent", bold: true }] : [];
	const news: Seg[] = extra ? [{ text: `${dotGlyph} ${extra}`, tone: "warning", bold: true }] : [];
	const SEP = " · ";
	const segsWidth = (segs: Seg[]) => segs.reduce((n, s) => n + visibleWidth(s.text), 0) + visibleWidth(SEP) * Math.max(0, segs.length - 1);
	const paintSegs = (segs: Seg[]) => segs.map((s, i) => `${i ? theme.fg("muted", SEP) : ""}${s.bold ? theme.bold(theme.fg(s.tone, s.text)) : theme.fg(s.tone, s.text)}`).join("");
	// 右侧保留 (F)全屏 贴边可点；左侧放不下时依次缩略
	const leftBudget = Math.max(4, cols - 6 - fullWidth - 3);
	const leftPlans: Seg[][] = [
		[count(false), ...bodyTag, ...news],
		[count(false), ...news],
		[count(true), ...news],
		[count(true)],
	];
	const leftSegs = leftPlans.find(segs => segsWidth(segs) <= leftBudget) ?? leftPlans[leftPlans.length - 1];
	const leftTitle = clipAnsi(paintSegs(leftSegs), leftBudget);
	const leftW = visibleWidth(leftTitle);
	const showFull = cols >= leftW + fullWidth + 9;
	if (showFull) {
		const fill = Math.max(1, cols - 8 - leftW - fullWidth);
		const fullFrom = 3 + leftW + 1 + fill + 1;
		hits.push({ row: 0, from: fullFrom, to: Math.min(cols - 1, fullFrom + fullWidth), act: { t: "full" } });
		lines.push(surface("statusLineBg", `${frame(`${box.topLeft}${box.horizontal}`)} ${leftTitle} ${frame(box.horizontal.repeat(fill))} ${fullStyled} ${frame(`${box.horizontal}${box.topRight}`)}`));
	} else {
		const clipped = clipAnsi(leftTitle, cols - 6);
		const fill = Math.max(1, cols - 5 - visibleWidth(clipped));
		lines.push(surface("statusLineBg", `${frame(`${box.topLeft}${box.horizontal}`)} ${clipped} ${frame(`${box.horizontal.repeat(fill)}${box.topRight}`)}`));
	}
	const bottomEdge = () => surface("toolPendingBg", frame(`${box.bottomLeft}${box.horizontal.repeat(cols - 2)}${box.bottomRight}`));

	if (!items.length) {
		lines.push(framed("toolPendingBg", ` ${theme.fg("muted", "没有等你的事。")}`));
		lines.push(bottomEdge());
		return { lines, hits, maxScroll: 0, page: 1, canEnter: false };
	}
	const p = items[sel];

	// ---------- 底部决策操作栏：双色英文键帽 + 加粗选项文字 + 紧凑星标★；聚焦项铺选中底色胶囊并用 OMP ❯ 指示 ----------
	const btns = allButtonsOf(p);
	const curBtn = Math.min(Math.max(0, st.btn ?? defaultButton(p)), btns.length - 1);
	interface Cell { from: number; to: number; key: string; text: string; rec: boolean; label: string; act: PanelAction; i: number }
	const btnRows: Cell[][] = [[]];
	let x = 2; // 外框 1 列 + 左侧 1 列留白
	const maxLabelW = Math.max(4, cols - 10);
	btns.forEach((b, i) => {
		const keyPrefix = `(${b.key})`;
		const recSuffix = b.recommended ? "★" : "";
		const clippedText = clipAnsi(b.text, Math.max(1, maxLabelW - visibleWidth(keyPrefix) - visibleWidth(recSuffix)));
		const label = `${keyPrefix}${clippedText}${recSuffix}`;
		const width = 4 + visibleWidth(label); // 左侧「 ❯ 」或「   」(3 列) + 标签 + 右侧留白(1 列)
		if (x > 2 && x + width > cols - 1) {
			btnRows.push([]);
			x = 2;
		}
		btnRows[btnRows.length - 1].push({ from: x, to: x + width, key: b.key, text: clippedText, rec: !!b.recommended, label, act: b.act, i });
		x += width;
	});
	const paintCell = (c: Cell): string => {
		const keyTone: FgToken = c.act.t === "done" ? "success" : c.act.t === "pick" ? "warning" : "accent";
		const star = c.rec ? theme.fg("warning", "★") : "";
		if (focus === "nav" && c.i === curBtn) {
			if (!theme.native) return theme.focus(` ${cursorGlyph} ${c.label} `);
			const inner = ` ${theme.bold(theme.fg("accent", cursorGlyph))} ${theme.bold(theme.fg(keyTone, `(${c.key})`))}${theme.bold(theme.fg("text", c.text))}${star} `;
			return theme.bgFill("selectedBg", inner);
		}
		return `   ${theme.fg(keyTone, `(${c.key})`)}${theme.bold(theme.fg("text", c.text))}${star} `;
	};

	// ---------- 竖向分配：顶栏 + 列标题两行 + 正文 + 分隔线 + 按钮 + 提示行 + 底边；高度不够时从次要的行省起 ----------
	const hintRow = rows >= 11;
	const headRows = rows >= 9 ? 2 : 0;
	const sepRow = rows >= 5 ? 1 : 0;
	const fixed = 1 + headRows + sepRow + (hintRow ? 1 : 0) + 1;
	const fallback = btnRows.length > Math.max(1, rows - fixed - 2); // 按钮行太多挤掉正文：改成一行文字提示
	const menuRows = fallback ? 1 : btnRows.length;
	const body = Math.max(1, rows - fixed - menuRows);
	const left = narrow ? 0 : Math.min(LIST_MAX, Math.floor(cols / 3));
	const right = narrow ? cols - 4 : cols - left - 5; // 右栏文字的列数：再往右 1 列是滚动条，然后是外框
	const shown = p.reportHash !== undefined ? (p.reportHash || undefined) : (p.path ? readReport(p.path)?.hash : undefined);
	const report = reportLines(p, right, theme, { context: !headRows });
	const maxScroll = Math.max(0, report.length - body);
	const scroll = Math.min(Math.max(0, st.scroll), maxScroll);
	const divTone: FgToken = focus === "body" ? "borderAccent" : "borderMuted"; // 中缝的颜色标出方向键现在管哪一边
	const divider = theme.fg(divTone, box.vertical);
	const rule = (n: number) => theme.fg("borderMuted", box.horizontal.repeat(Math.max(0, n)));

	// ---------- 列标题行和它下面的横线 ----------
	if (headRows) {
		const pos = maxScroll > 0 ? `${scroll + 1}-${Math.min(report.length, scroll + body)}/${report.length}${scroll < maxScroll ? ` ${downGlyph}` : ""}` : "";
		const room = right + 1;
		const context = `${p.task}${p.item ? ` / ${p.item}` : ""}${p.n !== undefined ? ` · #${p.n}` : ""}`;
		const headLeft = `${kindBadge(p.kind, theme)} ${theme.bold(clipAnsi(context, Math.max(1, room - 7 - (pos ? visibleWidth(pos) + 2 : 0))))}`;
		const gap = Math.max(1, room - visibleWidth(headLeft) - visibleWidth(pos));
		const headRight = padAnsi(`${headLeft}${" ".repeat(gap)}${theme.fg(scroll > 0 ? "accent" : "muted", pos)}`, room);
		if (narrow) lines.push(framed("toolPendingBg", ` ${headRight}`));
		else lines.push(framed("toolPendingBg", `${padAnsi(` ${theme.bold(theme.fg(focus === "nav" ? "accent" : "muted", "待批列表"))}`, left)}${divider} ${headRight}`));
		lines.push(surface("toolPendingBg", narrow ? `${frame(box.teeRight)}${rule(cols - 2)}${frame(box.teeLeft)}` : `${frame(box.teeRight)}${rule(left)}${theme.fg(divTone, box.cross)}${rule(right + 2)}${frame(box.teeLeft)}`));
	}

	// ---------- 左列：空间充裕每件 2 行 + 项间 1 空行（明确区分项内折行与不同事项）；放不下全部则退成每件 1 行 ----------
	const spaced = body >= items.length * 3 - 1 && body >= 4;
	const per = spaced ? 3 : 1;
	const first = spaced ? 0 : Math.max(0, Math.min(sel - Math.floor(body / 2), items.length - body));
	const keyWidth = Math.min(8, Math.max(...items.map(it => visibleWidth(keyLabel(it)))));
	const listCell = (r: number): { text: string; chosen: boolean } => {
		if (spaced && r % 3 === 2) return { text: " ".repeat(left), chosen: false };
		const i = first + Math.floor(r / per);
		const it = items[i];
		if (!it) return { text: " ".repeat(left), chosen: false };
		const chosen = i === sel;
		const second = spaced && r % 3 === 1;
		const room = Math.max(1, left - 4); // 左侧 3 列标记/缩进，右侧留 1 列呼吸空隙
		let cell: string;
		if (second) cell = `   ${theme.fg(chosen ? "text" : "muted", clipAnsi(it.title, room))}`;
		else {
			const key = padAnsi(clipAnsi(keyLabel(it), keyWidth), keyWidth);
			const name = clipAnsi(spaced ? it.task : it.title, Math.max(1, room - keyWidth - 8));
			cell = `${chosen ? ` ${theme.bold(theme.fg("accent", cursorGlyph))} ` : "   "}${chosen ? theme.bold(key) : theme.fg("muted", key)} ${kindBadge(it.kind, theme)} ${chosen ? theme.bold(name) : name}`;
		}
		hits.push({ row: lines.length, from: 1, to: 1 + left, act: { t: "sel", i } });
		return { text: chosen ? theme.bgFill("selectedBg", padAnsi(cell, left)) : padAnsi(cell, left), chosen };
	};

	// ---------- 正文区：滚动滑块融入右外框 ┃，左侧选中条融入左外框 ┃，正文左右保留 1 列内边距 ----------
	const thumb = maxScroll > 0 ? Math.max(1, Math.round((body * body) / report.length)) : 0;
	const thumbAt = maxScroll > 0 ? Math.round((scroll / maxScroll) * (body - thumb)) : 0;
	for (let r = 0; r < body; r++) {
		const rightEdge = maxScroll > 0 && r >= thumbAt && r < thumbAt + thumb ? theme.fg("borderAccent", "┃") : frame(box.vertical);
		const detail = `${padAnsi(report[scroll + r] ?? "", right)} `;
		if (narrow) {
			lines.push(framed("toolPendingBg", ` ${detail}`, frame(box.vertical), rightEdge));
		} else {
			const cell = listCell(r);
			const leftEdge = cell.chosen ? theme.fg("borderAccent", "┃") : frame(box.vertical);
			lines.push(framed("toolPendingBg", `${cell.text}${divider} ${detail}`, leftEdge, rightEdge));
		}
	}

	// ---------- 分隔线、决策操作栏、底栏工具条、底边 ----------
	if (sepRow) lines.push(surface("toolPendingBg", narrow ? `${frame(box.teeRight)}${rule(cols - 2)}${frame(box.teeLeft)}` : `${frame(box.teeRight)}${rule(left)}${theme.fg(divTone, box.teeUp)}${rule(right + 2)}${frame(box.teeLeft)}`));
	if (fallback) lines.push(framed("toolPendingBg", ` ${theme.fg("warning", clipAnsi(p.kind === "do" ? "按钮折叠：(F)全屏 · D/E/C 直达" : "按钮折叠：(F)全屏 · 1-9/E/C 直达", cols - 4))}`));
	else {
		for (const cells of btnRows) {
			for (const c of cells) hits.push({ row: lines.length, from: c.from, to: c.to, act: c.act });
			lines.push(framed("toolPendingBg", ` ${cells.map(paintCell).join("")}`));
		}
	}
	if (hintRow) {
		const innerW = cols - 4;
		const footRow = lines.length;
		const pair = (k: string, label: string, tone: FgToken = "accent") => {
			const sep = k.endsWith(")") ? "" : " ";
			return {
				plain: `${k}${sep}${label}`,
				styled: `${theme.fg(tone, k)}${sep}${theme.fg("muted", label)}`,
			};
		};
		// 批示台收鼠标点击，终端原生拖选被占用（要按住 Shift 拖）：(Y)复制 把右栏全文（问题、选项、命令、正文）放进剪贴板
		const copySeg = { ...pair("(Y)", "复制"), act: { t: "copy" } as PanelAction };
		const openSeg = { ...pair("(O)", "原文"), act: { t: "open" } as PanelAction };
		const closeSeg = { ...pair("(Esc)", "关闭"), act: { t: "close" } as PanelAction };
		const toolsPlain = `${copySeg.plain}  ${openSeg.plain}  ${closeSeg.plain}`;
		const toolsStyled = `${copySeg.styled}  ${openSeg.styled}  ${closeSeg.styled}`;
		const toolsW = visibleWidth(toolsPlain);
		const joinPairs = (ps: Array<{ plain: string; styled: string }>) => ({
			plain: ps.map(x => x.plain).join("  "),
			styled: ps.map(x => x.styled).join("  "),
		});
		const navOptions = focus === "body"
			? [
				joinPairs([pair("↑↓", "滚动", "text"), pair("PgUp/PgDn", "翻页", "text"), pair("Tab/Enter", "回操作栏", "text")]),
				joinPairs([pair("↑↓", "滚动", "text"), pair("Tab", "回操作栏", "text")]),
				joinPairs([pair("Tab", "回操作栏", "text")]),
			]
			: fallback
				? [
					joinPairs([pair("↑↓", "切项", "text"), pair("(F)", "全屏展开操作栏", "accent")]),
					joinPairs([pair("↑↓", "切项", "text"), pair("(F)", "全屏", "accent")]),
				]
				: [
					joinPairs([pair("↑↓", "切项", "text"), pair("←→", "选操作", "text"), pair("Enter", "确认", "text"), pair("Tab", "滚正文", "text")]),
					joinPairs([pair("↑↓", "切项", "text"), pair("←→", "选操作", "text"), pair("Enter", "确认", "text")]),
					joinPairs([pair("←→", "选", "text"), pair("Enter", "确认", "text")]),
				];
		const chosenNav = navOptions.find(o => visibleWidth(o.plain) + 2 + toolsW <= innerW);
		const gap = chosenNav ? Math.max(2, innerW - visibleWidth(chosenNav.plain) - toolsW) : 0;
		const footText = chosenNav
			? `${chosenNav.styled}${" ".repeat(gap)}${toolsStyled}`
			: clipAnsi(toolsStyled, innerW);
		const copyFrom = 2 + (chosenNav ? visibleWidth(chosenNav.plain) + gap : 0);
		if (copyFrom + visibleWidth(copySeg.plain) <= cols - 1) hits.push({ row: footRow, from: copyFrom, to: copyFrom + visibleWidth(copySeg.plain), act: copySeg.act });
		const toolsFrom = copyFrom + visibleWidth(copySeg.plain) + 2;
		if (toolsFrom + visibleWidth(openSeg.plain) <= cols - 1) hits.push({ row: footRow, from: toolsFrom, to: toolsFrom + visibleWidth(openSeg.plain), act: openSeg.act });
		const closeFrom = toolsFrom + visibleWidth(openSeg.plain) + 2;
		if (closeFrom + visibleWidth(closeSeg.plain) <= cols - 1) hits.push({ row: footRow, from: closeFrom, to: closeFrom + visibleWidth(closeSeg.plain), act: closeSeg.act });
		lines.push(framed("statusLineBg", ` ${footText}`));
	}
	lines.push(bottomEdge());
	return { lines, hits, maxScroll, shown, page: body, canEnter: !fallback };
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

// 按键 → 动作或状态变化；返回 undefined 表示不处理。
// 方向键：上下在 nav 焦点切待定项、在 body 焦点逐行滚正文；左右在底部操作栏里移动；Enter 执行聚焦的那个操作；Tab 换焦点。
// 字母和数字直达键照旧：1-9 选选项、D 做完了、E 自定义批复、C 发会话追问、O 全文、F 全屏、Q 或 Esc 关（不区分大小写）
export function keyAction(id: string, items: Pending[], st: PanelState, page: number, opts?: { canEnter?: boolean }): Partial<PanelState> | PanelAction | undefined {
	const key = id.toLowerCase();
	const p = items[st.sel];
	const focus: PanelFocus = st.focus === "body" ? "body" : "nav";
	if (key === "escape" || key === "esc" || key === "q") return { t: "close" };
	if (key === "f") return { t: "full" };
	if (!items.length) return undefined;
	if (key === "tab" || key === "shift+tab") return { focus: focus === "nav" ? "body" : "nav" };
	if (key === "up" || key === "k" || key === "down" || key === "j") {
		const step = key === "up" || key === "k" ? -1 : 1;
		if (focus === "body") return { scroll: Math.max(0, st.scroll + step) };
		const next = Math.min(items.length - 1, Math.max(0, st.sel + step));
		if (next === st.sel) return { focus: "nav" }; // 已经在头或尾：留在原处，选中的按钮和阅读位置都不动
		return { sel: next, scroll: 0, btn: defaultButton(items[next]), focus: "nav" };
	}
	if (key === "pagedown" || key === "space" || id === " ") return { scroll: st.scroll + page };
	if (key === "pageup") return { scroll: Math.max(0, st.scroll - page) };
	if (key === "home") return { scroll: 0 };
	if (key === "end") return { scroll: 1_000_000 }; // 外层按实际行数夹到最后一屏
	if (!p) return undefined;
	const canEnter = opts?.canEnter !== false;
	const btns = allButtonsOf(p);
	const cur = Math.min(Math.max(0, st.btn ?? defaultButton(p)), btns.length - 1);
	if (key === "left" || key === "h") return canEnter ? { btn: Math.max(0, cur - 1), focus: "nav" } : undefined; // 按钮被折叠不可见时不移动隐藏焦点
	if (key === "right" || key === "l") return canEnter ? { btn: Math.min(btns.length - 1, cur + 1), focus: "nav" } : undefined;
	if (key === "enter" || key === "return") return focus === "body" ? { focus: "nav" } : canEnter ? btns[cur].act : undefined; // 按钮不可见时禁止 Enter 盲确认
	if (key === "e") return { t: "text" };
	if (key === "c") return { t: "chat" };
	if (key === "o") return { t: "open" };
	if (key === "y") return { t: "copy" };
	if (key === "d" && p.kind === "do") return { t: "done" };
	if (/^[1-9]$/.test(key) && p.kind !== "do") {
		const o = p.options[Number(key) - 1];
		return o ? { t: "pick", option: o.option } : undefined;
	}
	return undefined;
}

// 输入框上方的常驻区：每件一行，最多 6 行。徽章等宽、编号列对齐；标题放不下时先截标题，状态和推荐留着
export const CARD_MAX = 6;
export function pendingCards(items: Pending[], cols: number, rawTheme?: unknown): string[] {
	if (!items.length) return [];
	const theme = resolveTheme(rawTheme);
	const w = Math.max(20, cols - 1);
	const first = items.find(p => p.kind !== "do" && p.n !== undefined);
	const reply = first ? ` · 或回「${first.n} ${first.recommend ?? first.options[0]?.option ?? "做"}」` : "";
	const out = [clipAnsi(`${theme.bold(theme.fg("warning", `⏳ 等你 ${items.length} 件`))}${theme.fg("muted", " · ")}${theme.fg("accent", "Alt+J")}${theme.fg("muted", ` 开批示台${reply}`)}`, w)];
	const shown = items.slice(0, CARD_MAX);
	const keyWidth = Math.min(8, Math.max(...shown.map(p => visibleWidth(keyLabel(p)))));
	for (const p of shown) {
		const status = statusOf(p);
		const tail = p.kind !== "do" && p.recommend ? ` · 推荐 ${p.recommend}` : "";
		const lead = `  ${kindBadge(p.kind, theme)} ${theme.fg("muted", padAnsi(clipAnsi(keyLabel(p), keyWidth), keyWidth))} ${theme.bold(p.task)} · `;
		const end = `${status ? theme.fg("warning", ` · ${status}`) : ""}${tail ? theme.fg("accent", tail) : ""}`;
		const room = w - visibleWidth(lead) - visibleWidth(end);
		out.push(clipAnsi(`${lead}${room >= 8 ? clipAnsi(p.title, room) : p.title}${end}`, w));
	}
	if (items.length > CARD_MAX) out.push(theme.fg("muted", clipAnsi(`  … 还有 ${items.length - CARD_MAX} 件，Alt+J 开批示台`, w)));
	return out;
}
