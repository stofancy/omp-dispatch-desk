// 终端渲染底座：主题适配、实心表面填充、ANSI 安全的宽度工具、轻量 Markdown 排版、等宽类型徽章。
// 汇报卡片（screen.ts）、常驻待定条和 Alt+J 批示台（panel.ts）都从这里取颜色和排版，自己不写转义码。
// omp 传了 theme 就用它的颜色（深浅主题跟着走）；没传（离线测试、旧版 omp）用下面的 ANSI 兜底色。

export type FgToken =
	| "accent" | "border" | "borderAccent" | "borderMuted" | "success" | "error" | "warning" | "muted" | "dim" | "text"
	| "customMessageLabel" | "mdHeading" | "mdCode" | "mdQuote" | "mdQuoteBorder" | "mdHr" | "mdListBullet";
export type BgToken = "toolPendingBg" | "customMessageBg" | "selectedBg" | "statusLineBg" | "userMessageBg" | "toolErrorBg";

export interface BoxSymbols {
	topLeft: string; topRight: string; bottomLeft: string; bottomRight: string; horizontal: string; vertical: string;
	teeRight: string; // ├
	teeLeft: string; // ┤
	teeDown: string; // ┬
	teeUp: string; // ┴
	cross: string; // ┼
}
export interface UiTheme {
	native: boolean; // true：颜色来自 omp 的主题；false：ANSI 兜底
	dark: boolean;
	fg(token: FgToken, text: string): string;
	bg(token: BgToken, text: string): string;
	bgFill(token: BgToken, text: string): string; // 铺底色：行内遇到重置码后自动续上同一底色
	bold(text: string): string;
	italic(text: string): string;
	inverse(text: string): string;
	focus(text: string): string; // 当前聚焦的按钮：主题的选中底色 + 强调色粗体；兜底用粗体反白
	symbols: { box: BoxSymbols; glyph(key: string, fallback: string): string };
}

// ---------- 宽度、截断、折行 ----------
const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const BG_END = `${ESC}[49m`;
// CSI（含颜色）、OSC（含超链接）、其余双字符转义
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\^_]/g;
export const stripAnsi = (s: string): string => s.replace(ANSI, "");

// 没有 Bun 时按码点估宽：中日韩和表情 2 列，组合符 0 列
function codeWidth(cp: number): number {
	if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
	if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) return 0;
	if (
		(cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0x33ff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) ||
		(cp >= 0xa000 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)
	) return 2;
	return 1;
}
const bunWidth = (globalThis as { Bun?: { stringWidth?(s: string): number } }).Bun?.stringWidth;
// 字符串在终端里占的列数；转义码不占列
export function visibleWidth(s: string): number {
	if (!s) return 0;
	if (bunWidth) return bunWidth(s);
	let n = 0;
	for (const ch of stripAnsi(s)) n += codeWidth(ch.codePointAt(0) ?? 0);
	return n;
}

type Segmenter = new (locale?: string, options?: { granularity: "grapheme" }) => { segment(s: string): Iterable<{ segment: string }> };
const SegmenterCtor = typeof Intl !== "undefined" ? (Intl as unknown as { Segmenter?: Segmenter }).Segmenter : undefined;
const segmenter = SegmenterCtor ? new SegmenterCtor(undefined, { granularity: "grapheme" }) : undefined;
// 按用户看到的「一个字」切：表情组合、带变体符的字符不会被从中间切开
const graphemes = (s: string): string[] => (segmenter ? Array.from(segmenter.segment(s), g => g.segment) : Array.from(s));

interface Token { ansi: boolean; text: string }
function tokenize(s: string): Token[] {
	const out: Token[] = [];
	let last = 0;
	for (const m of s.matchAll(ANSI)) {
		const at = m.index ?? 0;
		if (at > last) for (const g of graphemes(s.slice(last, at))) out.push({ ansi: false, text: g });
		out.push({ ansi: true, text: m[0] });
		last = at + m[0].length;
	}
	if (last < s.length) for (const g of graphemes(s.slice(last))) out.push({ ansi: false, text: g });
	return out;
}

// 截到最多 max 列：截断点之前的转义码整段保留，截断处补省略号并用重置码收口；转义码不会被切碎
export function clipAnsi(s: string, max: number, ellipsis = "…"): string {
	if (max <= 0) return "";
	if (visibleWidth(s) <= max) return s;
	const tail = visibleWidth(ellipsis) <= max ? ellipsis : "";
	const room = max - visibleWidth(tail);
	let out = "";
	let used = 0;
	let styled = false;
	for (const t of tokenize(s)) {
		if (t.ansi) {
			out += t.text;
			styled = true;
			continue;
		}
		const w = visibleWidth(t.text);
		if (used + w > room) break;
		out += t.text;
		used += w;
	}
	return `${out}${tail}${styled ? RESET : ""}`;
}

// 对齐到正好 target 列：超出就截断，不足在末尾补空格
export function padAnsi(s: string, target: number, ellipsis = ""): string {
	if (target <= 0) return "";
	const out = visibleWidth(s) > target ? clipAnsi(s, target, ellipsis) : s;
	const gap = target - visibleWidth(out);
	return gap > 0 ? out + " ".repeat(gap) : out;
}

// 截掉开头、留下结尾（路径的结尾信息量最大）
export function clipHead(s: string, max: number): string {
	if (max <= 0) return "";
	if (visibleWidth(s) <= max) return s;
	const parts = graphemes(stripAnsi(s));
	let out = "";
	let used = 1;
	for (let i = parts.length - 1; i >= 0; i--) {
		const w = visibleWidth(parts[i]);
		if (used + w > max) break;
		out = parts[i] + out;
		used += w;
	}
	return `…${out}`;
}

const isWordChar = (g: string) => g !== " " && visibleWidth(g) === 1 && (g.codePointAt(0) ?? 0) < 0x2e80;
// 一行纯文本按显示宽度折成几段，返回每段在原字符串里的起止位置。
// 英文单词尽量整词换行，行尾的空格丢掉；hard = true 时逐字硬折（代码块用，空格原样保留）
function wrapRanges(s: string, max: number, hard = false): Array<[number, number]> {
	const room = Math.max(1, max);
	const out: Array<[number, number]> = [];
	let start = 0;
	let pos = 0;
	let used = 0;
	let lastSpace = -1;
	let prevWord = false;
	for (const g of graphemes(s)) {
		const w = visibleWidth(g);
		if (used + w > room && pos > start) {
			if (!hard && g === " ") {
				out.push([start, pos]);
				pos += g.length;
				start = pos;
				used = 0;
				lastSpace = -1;
				prevWord = false;
				continue;
			}
			if (!hard && lastSpace > start && prevWord && isWordChar(g)) {
				out.push([start, lastSpace]);
				start = lastSpace + 1;
				used = visibleWidth(s.slice(start, pos));
				lastSpace = -1;
			}
			if (used + w > room && pos > start) {
				let end = pos;
				while (!hard && end > start && s[end - 1] === " ") end--;
				out.push([start, end]);
				start = pos;
				used = 0;
				lastSpace = -1;
			}
		}
		if (g === " ") lastSpace = pos;
		prevWord = isWordChar(g);
		used += w;
		pos += g.length;
	}
	out.push([start, s.length]);
	return out;
}

// 纯文本按显示宽度折行（中文 2 列）；原文里的换行照旧分行
export function wrapText(s: string, max: number): string[] {
	return s.split("\n").flatMap(line => wrapRanges(line, max).map(([a, b]) => line.slice(a, b)));
}

// ---------- 主题 ----------
const FALLBACK_BOX: BoxSymbols = { topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", horizontal: "─", vertical: "│", teeRight: "├", teeLeft: "┤", teeDown: "┬", teeUp: "┴", cross: "┼" };
// 兜底前景：色相用终端自己的 16 色（跟着终端配色走），灰阶用 256 色的中灰（深浅底上都看得清）
const FALLBACK_FG: Record<FgToken, string> = {
	accent: "36", border: "38;5;245", borderAccent: "36", borderMuted: "38;5;241", success: "32", error: "31", warning: "33", muted: "38;5;245", dim: "38;5;243", text: "39",
	customMessageLabel: "35", mdHeading: "36", mdCode: "33", mdQuote: "38;5;245", mdQuoteBorder: "38;5;245", mdHr: "38;5;241", mdListBullet: "36",
};
// 兜底底色：256 色的暗色阶。铺底时同时把默认前景设成浅灰，浅色终端里也读得清
const FALLBACK_BG: Record<BgToken, string> = { toolPendingBg: "48;5;235", customMessageBg: "48;5;236", selectedBg: "48;5;238", statusLineBg: "48;5;233", userMessageBg: "48;5;237", toolErrorBg: "48;5;52" };
const FALLBACK_SURFACE_FG = "38;5;252";
// 自定义主题缺某个色时依次改用的相近色
const FG_ALT: Record<FgToken, FgToken[]> = {
	accent: ["text"], border: ["borderMuted", "muted"], borderAccent: ["accent", "border"], borderMuted: ["border", "muted", "dim"], success: ["accent"], error: ["warning"], warning: ["accent"], muted: ["dim", "text"], dim: ["muted", "text"], text: [],
	customMessageLabel: ["accent"], mdHeading: ["accent"], mdCode: ["accent"], mdQuote: ["muted", "dim"], mdQuoteBorder: ["borderMuted", "border", "muted"], mdHr: ["borderMuted", "border", "muted"], mdListBullet: ["accent"],
};
const BG_ALT: Record<BgToken, BgToken[]> = {
	toolPendingBg: ["customMessageBg", "userMessageBg"], customMessageBg: ["toolPendingBg", "userMessageBg"], selectedBg: ["userMessageBg"], statusLineBg: ["toolPendingBg", "customMessageBg"], userMessageBg: ["customMessageBg"], toolErrorBg: ["toolPendingBg"],
};

// 成对的开关码：文字里已经有同一个关闭码时，在它后面重新打开，外层样式不会被里层提前关掉
const pair = (open: string, close: string) => (text: string) => (text === "" ? "" : `${open}${text.includes(close) ? text.split(close).join(close + open) : text}${close}`);
const ansiBold = pair(`${ESC}[1m`, `${ESC}[22m`);
const ansiItalic = pair(`${ESC}[3m`, `${ESC}[23m`);
const ansiInverse = pair(`${ESC}[7m`, `${ESC}[27m`);
const FG_RESETS = /\x1b\[(?:0|39)m/g;
const BG_RESETS = /\x1b\[(?:0|49)m/g;
const refill = (open: string, text: string) => `${open}${text.replace(BG_RESETS, `$&${open}`)}${BG_END}`;

function fallbackTheme(): UiTheme {
	const fg = (token: FgToken, text: string) => {
		if (text === "") return "";
		const open = `${ESC}[${FALLBACK_FG[token]}m`;
		return `${open}${text.includes(ESC) ? text.replace(FG_RESETS, `$&${open}`) : text}${ESC}[39m`; // 结束只复位前景，外层底色不动
	};
	const bgOpen = (token: BgToken) => `${ESC}[${FALLBACK_BG[token]}m`;
	const baseFg = `${ESC}[${FALLBACK_SURFACE_FG}m`;
	return {
		native: false,
		dark: true,
		fg,
		bg: (token, text) => `${bgOpen(token)}${text}${BG_END}`,
		// 底色和浅灰默认前景一起铺：全部重置后两样都续上，只复位前景后续前景，只复位底色后续底色
		bgFill: (token, text) => {
			const open = bgOpen(token);
			const body = text.replace(/\x1b\[(0|39|49)m/g, (m, code: string) => `${m}${code === "0" ? open + baseFg : code === "39" ? baseFg : open}`);
			return `${open}${baseFg}${body}${ESC}[39m${BG_END}`;
		},
		bold: ansiBold,
		italic: ansiItalic,
		inverse: ansiInverse,
		focus: text => (text === "" ? "" : `${ESC}[1;7m${text}${ESC}[22;27m`),
		symbols: { box: FALLBACK_BOX, glyph: (_key, fallback) => fallback },
	};
}

interface RawTheme {
	dark?: unknown;
	italics?: unknown;
	fg?(token: string, text: string): unknown;
	bg?(token: string, text: string): unknown;
	bgFill?(token: string, text: string): unknown;
	bold?(text: string): unknown;
	italic?(text: string): unknown;
	inverse?(text: string): unknown;
	symbols?: { box?: Record<string, unknown>; sharp?: Record<string, unknown>; symbol?(key: string): unknown };
}

// omp 的 theme 遇到主题里没有的色会抛错：每次调用都接住，缺的色换相近色
function attempt(fn: () => unknown): string | undefined {
	try {
		const out = fn();
		return typeof out === "string" ? out : undefined;
	} catch {
		return undefined;
	}
}

function nativeTheme(raw: RawTheme): UiTheme {
	const fg = (token: FgToken, text: string): string => {
		if (text === "") return "";
		for (const t of [token, ...FG_ALT[token]]) {
			const out = attempt(() => raw.fg?.(t, text));
			if (out !== undefined) return out;
		}
		return text;
	};
	const tryBg = (token: BgToken, call: (t: BgToken) => string | undefined): string | undefined => {
		for (const t of [token, ...BG_ALT[token]]) {
			const out = call(t);
			if (out !== undefined) return out;
		}
		return undefined;
	};
	const bg = (token: BgToken, text: string): string => (typeof raw.bg === "function" ? tryBg(token, t => attempt(() => raw.bg?.(t, text))) : undefined) ?? text;
	const bgFill = (token: BgToken, text: string): string => {
		if (typeof raw.bgFill === "function") {
			const out = tryBg(token, t => attempt(() => raw.bgFill?.(t, text)));
			if (out !== undefined) return out;
		}
		if (typeof raw.bg !== "function") return text;
		// 只有 bg 没有 bgFill 的旧版：从 bg 的输出里取出底色的开码，自己续
		const mark = "\u0001";
		const open = tryBg(token, t => {
			const probe = attempt(() => raw.bg?.(t, mark));
			const at = probe?.indexOf(mark) ?? -1;
			return probe !== undefined && at > 0 ? probe.slice(0, at) : undefined;
		});
		return open ? refill(open, text) : text;
	};
	const styled = (own: ((text: string) => unknown) | undefined, ansi: (text: string) => string) => (text: string): string =>
		text === "" ? "" : ((typeof own === "function" ? attempt(() => own.call(raw, text)) : undefined) ?? ansi(text));
	const bold = styled(raw.bold, ansiBold);
	const glyph = (value: unknown, fallback: string) => (typeof value === "string" && visibleWidth(value) === 1 ? value : fallback);
	const round = raw.symbols?.box ?? {};
	const sharp = raw.symbols?.sharp ?? {};
	return {
		native: true,
		dark: raw.dark !== false,
		fg,
		bg,
		bgFill,
		bold,
		italic: raw.italics === false ? text => text : styled(raw.italic, ansiItalic),
		inverse: styled(raw.inverse, ansiInverse),
		focus: text => {
			if (text === "") return "";
			const inner = fg("accent", bold(text));
			const filled = bgFill("selectedBg", inner);
			return filled === inner ? ansiInverse(ansiBold(text)) : filled; // 主题没有底色可用时退回反白
		},
		symbols: {
			box: {
				topLeft: glyph(round.topLeft, FALLBACK_BOX.topLeft), topRight: glyph(round.topRight, FALLBACK_BOX.topRight), bottomLeft: glyph(round.bottomLeft, FALLBACK_BOX.bottomLeft), bottomRight: glyph(round.bottomRight, FALLBACK_BOX.bottomRight),
				horizontal: glyph(round.horizontal, FALLBACK_BOX.horizontal), vertical: glyph(round.vertical, FALLBACK_BOX.vertical),
				teeRight: glyph(round.teeRight ?? sharp.teeRight, FALLBACK_BOX.teeRight), teeLeft: glyph(round.teeLeft ?? sharp.teeLeft, FALLBACK_BOX.teeLeft), teeDown: glyph(round.teeDown ?? sharp.teeDown, FALLBACK_BOX.teeDown),
				teeUp: glyph(round.teeUp ?? sharp.teeUp, FALLBACK_BOX.teeUp), cross: glyph(round.cross ?? sharp.cross, FALLBACK_BOX.cross),
			},
			glyph: (key, fallback) => glyph(typeof raw.symbols?.symbol === "function" ? attempt(() => raw.symbols?.symbol?.(key)) : undefined, fallback),
		},
	};
}

// omp 传给 registerMessageRenderer、setWidget、ctx.ui.custom 的 theme → 这里统一的接口；没传或没有颜色方法就用兜底
export function resolveTheme(raw?: unknown): UiTheme {
	if (raw && typeof raw === "object") {
		if ((raw as { __uiTheme?: unknown }).__uiTheme === true) return raw as UiTheme;
		if (typeof (raw as RawTheme).fg === "function") return Object.assign(nativeTheme(raw as RawTheme), { __uiTheme: true });
	}
	return Object.assign(fallbackTheme(), { __uiTheme: true });
}

// 实心表面的一行：先对齐到正好 width 列，再整行铺底色。
// 短行右侧也有底色，浮层盖在对话流上时不会从短行后面露出底下的字；行内的重置码后底色自动续上
export function fillSurface(theme: UiTheme, bg: BgToken, line: string, width: number): string {
	if (width <= 0) return "";
	const padded = padAnsi(line.replace(/\t/g, "  ").replace(/[\r\n]+/g, " "), width);
	return `${theme.bgFill(bg, padded)}${RESET}`; // 最外层收口：这一行的样式不带到下一行
}

// ---------- Markdown ----------
interface Seg { text: string; bold?: boolean; code?: boolean }
const CODE_SPAN = /`([^`\n]+)`/g;
const BOLD_SPAN = /\*\*(?=\S)([^\n]*?\S)\*\*/g;
function splitBy(text: string, re: RegExp, hit: (inner: string) => Seg[], miss: (plain: string) => Seg[]): Seg[] {
	const out: Seg[] = [];
	let last = 0;
	for (const m of text.matchAll(re)) {
		const at = m.index ?? 0;
		if (at > last) out.push(...miss(text.slice(last, at)));
		out.push(...hit(m[1]));
		last = at + m[0].length;
	}
	if (last < text.length) out.push(...miss(text.slice(last)));
	return out;
}
// 行内的 `代码` 和 **粗体**：去掉标记，记下每一段的样式。代码优先，代码里的星号原样保留
function inlineSegs(text: string): Seg[] {
	return splitBy(
		text,
		CODE_SPAN,
		inner => [{ text: inner, code: true }],
		plain => splitBy(plain, BOLD_SPAN, inner => [{ text: inner, bold: true }], rest => [{ text: rest }]),
	).filter(s => s.text !== "");
}
// 先按纯文字折行，再把每一行切回各段样式上色：折行位置不受转义码影响
function styledWrap(segs: Seg[], room: number, paint: (seg: Seg, piece: string) => string): string[] {
	const plain = segs.map(s => s.text).join("");
	return wrapRanges(plain, room).map(([a, b]) => {
		let out = "";
		let off = 0;
		for (const s of segs) {
			const from = Math.max(a, off);
			const to = Math.min(b, off + s.text.length);
			if (to > from) out += paint(s, plain.slice(from, to));
			off += s.text.length;
		}
		return out;
	});
}

const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const FENCE = /^\s*(```|~~~)/;
const QUOTE = /^\s*>\s?(.*)$/;
const LIST = /^(\s*)(?:([-*•+])|(\d{1,3}[.)、]))\s+(.*)$/;

// 汇报正文和面板详情共用的 Markdown 排版：标题、分隔线、代码块、引用、列表（续行悬挂缩进）、行内粗体和代码。
// 返回的每一行都不超过 width 列
export function renderMdLines(text: string, width: number, theme: UiTheme): string[] {
	const room = Math.max(1, Math.floor(width));
	const out: string[] = [];
	const paint = (base?: FgToken) => (seg: Seg, piece: string) => {
		const colored = seg.code ? theme.fg("mdCode", piece) : base ? theme.fg(base, piece) : piece;
		return seg.bold ? theme.bold(colored) : colored;
	};
	const blank = () => {
		if (out.length && out[out.length - 1] !== "") out.push("");
	};
	let fenced = false;
	for (const raw of text.replace(/\r/g, "").split("\n")) {
		const line = raw.replace(/\t/g, "  ").trimEnd();
		if (FENCE.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) {
			const bar = theme.fg("mdQuoteBorder", "│ ");
			for (const [a, b] of wrapRanges(line, Math.max(1, room - 2), true)) out.push(`${bar}${theme.fg("mdCode", line.slice(a, b))}`);
			continue;
		}
		if (!line.trim()) {
			blank();
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) {
			out.push(...styledWrap(inlineSegs(heading[2]), room, (seg, piece) => theme.bold(theme.fg(seg.code ? "mdCode" : "mdHeading", piece))));
			continue;
		}
		if (RULE.test(line)) {
			out.push(theme.fg("mdHr", "─".repeat(room)));
			continue;
		}
		const quote = QUOTE.exec(line);
		if (quote) {
			const bar = theme.fg("mdQuoteBorder", "▎ ");
			out.push(...styledWrap(inlineSegs(quote[1]), Math.max(1, room - 2), paint("mdQuote")).map(l => `${bar}${l}`));
			continue;
		}
		const list = LIST.exec(line);
		if (list) {
			const marker = list[2] ? "• " : `${list[3]} `;
			const markerWidth = visibleWidth(marker);
			const indent = room - markerWidth - Math.min(visibleWidth(list[1]), 6) >= 8 ? Math.min(visibleWidth(list[1]), 6) : 0;
			const rows = styledWrap(inlineSegs(list[4]), Math.max(1, room - indent - markerWidth), paint());
			rows.forEach((l, i) => out.push(i === 0 ? `${" ".repeat(indent)}${theme.fg("mdListBullet", marker)}${l}` : `${" ".repeat(indent + markerWidth)}${l}`)); // 续行对齐首行正文列
			continue;
		}
		out.push(...styledWrap(inlineSegs(line.trimStart()), room, paint()));
	}
	while (out.length && out[out.length - 1] === "") out.pop();
	return out.map(l => (visibleWidth(l) > room ? clipAnsi(l, room, "") : l));
}

// ---------- 类型徽章 ----------
export type PendingKind = "decide" | "do" | "send";
const BADGE: Record<PendingKind, { label: string; color: FgToken }> = {
	decide: { label: "[拍板]", color: "borderAccent" },
	do: { label: "[动手]", color: "warning" },
	send: { label: "[放行]", color: "customMessageLabel" },
};
export const BADGE_WIDTH = 6;
// 三种待定各一个 6 列宽的徽章：列表里上下对齐
export function kindBadge(kind: PendingKind, theme: UiTheme): string {
	const b = BADGE[kind] ?? BADGE.decide;
	return theme.fg(b.color, b.label);
}
