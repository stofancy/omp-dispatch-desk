import { expect, test } from "bun:test";
import { clipAnsi, clipHead, fillSurface, kindBadge, padAnsi, renderMdLines, resolveTheme, stripAnsi, visibleWidth, wrapText } from "./tui";

const ESC = "\x1b";
const fallback = resolveTheme();
// 每个 ESC 都必须是一段完整转义码的开头
const escapesIntact = (s: string) => (s.match(/\x1b/g)?.length ?? 0) === (s.match(/\x1b\[[0-9;]*m/g)?.length ?? 0);

// 照 omp v19.4.9 的 Theme 写的替身：fg / bg / bgFill 遇到主题里没有的色抛错，bgFill 在重置码后续底色
function mockTheme(dark: boolean, missing: string[] = []) {
	const fgTokens = ["accent", "border", "borderAccent", "borderMuted", "success", "error", "warning", "muted", "dim", "text", "customMessageLabel", "mdHeading", "mdCode", "mdQuote", "mdQuoteBorder", "mdHr", "mdListBullet"];
	const bgTokens = ["toolPendingBg", "customMessageBg", "selectedBg", "statusLineBg", "userMessageBg", "toolErrorBg"];
	const fgs = new Map(fgTokens.filter(t => !missing.includes(t)).map((t, i) => [t, `${ESC}[38;2;${dark ? 200 : 40};${i};${i}m`]));
	const bgs = new Map(bgTokens.filter(t => !missing.includes(t)).map((t, i) => [t, `${ESC}[48;2;${dark ? 30 : 240};${i};${i}m`]));
	const sgr = (map: Map<string, string>, token: string) => {
		const open = map.get(token);
		if (!open) throw new Error(`Unknown theme color: ${token}`);
		return open;
	};
	return {
		dark,
		bgs,
		fg: (t: string, s: string) => `${sgr(fgs, t)}${s.replace(/\x1b\[(?:0|39)m/g, m => m + sgr(fgs, t))}${ESC}[39m`,
		bg: (t: string, s: string) => `${sgr(bgs, t)}${s}${ESC}[49m`,
		bgFill: (t: string, s: string) => `${sgr(bgs, t)}${s.replace(/\x1b\[(?:0|49)m/g, m => m + sgr(bgs, t))}${ESC}[49m`,
		bold: (s: string) => `${ESC}[1m${s}${ESC}[22m`,
		italic: (s: string) => `${ESC}[3m${s}${ESC}[23m`,
		symbols: { box: { topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", horizontal: "─", vertical: "│" }, sharp: { teeRight: "├", teeLeft: "┤", teeDown: "┬", teeUp: "┴", cross: "┼" } },
	};
}

test("宽度按屏幕上看得见的列算：转义码不占列，中文 2 列；Bun.stringWidth 自己就忽略转义码", () => {
	expect(Bun.stringWidth(`${ESC}[1;31m中文${ESC}[0m ab`)).toBe(7);
	expect(visibleWidth(`${ESC}[38;5;245m中文${ESC}[39m ab`)).toBe(7);
	expect(visibleWidth("")).toBe(0);
	expect(stripAnsi(`${ESC}[1m粗${ESC}[22m${ESC}[48;5;235m底${ESC}[49m`)).toBe("粗底");
});

test("clipAnsi：按列截断，转义码整段保留，截断处补省略号并用重置码收口", () => {
	const s = `${ESC}[31m中文abc${ESC}[39m测试${ESC}[1m尾巴${ESC}[22m`;
	for (let max = 1; max <= 16; max++) {
		const out = clipAnsi(s, max);
		expect(visibleWidth(out)).toBeLessThanOrEqual(max);
		expect(escapesIntact(out)).toBe(true);
	}
	const cut = clipAnsi(s, 6);
	expect(stripAnsi(cut)).toBe("中文a…");
	expect(cut.startsWith(`${ESC}[31m`)).toBe(true);
	expect(cut.endsWith(`${ESC}[0m`)).toBe(true);
	expect(clipAnsi(s, 40)).toBe(s); // 放得下原样返回
	expect(clipAnsi("没有颜色的一行字", 7)).toBe("没有颜…");
	expect(clipAnsi("中文", 3, "")).toBe("中"); // 宽字符放不下半个：少一列也不切开
	expect(clipAnsi("abc", 0)).toBe("");
	expect(clipHead("/data/lines/PROJ-1/reports/T1.md", 16)).toBe("…1/reports/T1.md"); // 截开头、留文件名
	expect(clipHead("r.md", 16)).toBe("r.md");
});

test("padAnsi：不足补空格、超出截断，结果正好是目标列数", () => {
	expect(padAnsi("中文", 7)).toBe("中文   ");
	for (const s of ["", "a", "中文中文中文", `${ESC}[33m黄色的字${ESC}[39m很长很长`]) for (const n of [1, 4, 5, 9, 20]) expect(visibleWidth(padAnsi(s, n))).toBe(n);
	expect(stripAnsi(padAnsi("中文中", 5))).toBe("中文 "); // 截在宽字符前，再补一列
});

test("wrapText：中文按 2 列折，英文尽量整词换行，每行都不超宽", () => {
	expect(wrapText("你好世界你好", 6)).toEqual(["你好世", "界你好"]);
	expect(wrapText("hello world 你好世界 foo", 7)).toEqual(["hello", "world", "你好世", "界 foo"]);
	expect(wrapText("第一行\n第二行", 20)).toEqual(["第一行", "第二行"]);
	for (const max of [2, 3, 5, 9, 17]) for (const l of wrapText("a verylongwordwithoutspaces 和中文 mixed 的一行 text", max)) expect(visibleWidth(l)).toBeLessThanOrEqual(max);
});

test("fillSurface：对齐到正好目标列，行内的重置码后面续上同一底色，行尾先收底色再整体重置", () => {
	const bg = `${ESC}[48;5;235m`;
	const line = fillSurface(fallback, "toolPendingBg", `甲${ESC}[0m乙${ESC}[49m丙`, 12);
	expect(visibleWidth(line)).toBe(12);
	expect(line.startsWith(bg)).toBe(true);
	expect(line).toContain(`${ESC}[0m${bg}`);
	expect(line).toContain(`${ESC}[49m${bg}`);
	expect(line.endsWith(`${ESC}[49m${ESC}[0m`)).toBe(true);
	// 行里每一个重置码后面都跟着底色（最后收口的那两个除外）
	const body = line.slice(0, -`${ESC}[49m${ESC}[0m`.length);
	for (const m of body.matchAll(/\x1b\[(?:0|49)m/g)) expect(body.slice((m.index ?? 0) + m[0].length).startsWith(bg)).toBe(true);
	// 短行补满、长行截断，都是正好那么宽
	expect(stripAnsi(fillSurface(fallback, "customMessageBg", "短", 6))).toBe("短    ");
	for (const text of ["", "x", "中文中文中文中文", `${ESC}[1m粗体${ESC}[22m后面还有很多字`]) for (const n of [1, 5, 8, 30]) expect(visibleWidth(fillSurface(fallback, "statusLineBg", text, n))).toBe(n);
	expect(fillSurface(fallback, "toolPendingBg", "x", 0)).toBe("");
});

test("兜底主题：前景只复位前景、粗体斜体反白各用自己的关闭码，不动外层底色；聚焦按钮是粗体反白", () => {
	expect(fallback.native).toBe(false);
	expect(fallback.fg("accent", "字")).toBe(`${ESC}[36m字${ESC}[39m`);
	expect(fallback.bold("字")).toBe(`${ESC}[1m字${ESC}[22m`);
	expect(fallback.italic("字")).toBe(`${ESC}[3m字${ESC}[23m`);
	expect(fallback.inverse("字")).toBe(`${ESC}[7m字${ESC}[27m`);
	expect(fallback.focus("[ 1 做 ]")).toBe(`${ESC}[1;7m[ 1 做 ]${ESC}[22;27m`);
	expect(fallback.focus("x")).not.toContain("1;30;46");
	expect(fallback.fg("warning", "")).toBe("");
	// 嵌套：里层结束后外层的颜色续上
	expect(fallback.fg("muted", `前${fallback.fg("accent", "中")}后`)).toBe(`${ESC}[38;5;245m前${ESC}[36m中${ESC}[39m${ESC}[38;5;245m后${ESC}[39m`);
	// 底色用柔和的 256 色暗色阶
	const codes = { toolPendingBg: "48;5;235", customMessageBg: "48;5;236", statusLineBg: "48;5;233", selectedBg: "48;5;238" } as const;
	for (const [token, code] of Object.entries(codes)) expect(fallback.bgFill(token as keyof typeof codes, "x").startsWith(`${ESC}[${code}m`)).toBe(true);
	expect(fallback.bg("selectedBg", "x").endsWith(`${ESC}[49m`)).toBe(true);
});

test("omp 传来的 theme：颜色、底色、盒框都用它的；缺某个色不抛错，换相近的色", () => {
	for (const dark of [true, false]) {
		const raw = mockTheme(dark);
		const theme = resolveTheme(raw);
		expect(theme.native).toBe(true);
		expect(theme.dark).toBe(dark);
		expect(theme.fg("accent", "字")).toBe(raw.fg("accent", "字"));
		expect(theme.bgFill("toolPendingBg", `a${ESC}[0mb`)).toBe(raw.bgFill("toolPendingBg", `a${ESC}[0mb`));
		expect(theme.bold("字")).toBe(`${ESC}[1m字${ESC}[22m`);
		expect(theme.symbols.box.topLeft).toBe("╭");
		expect(theme.symbols.box.cross).toBe("┼");
		const line = fillSurface(theme, "customMessageBg", `x${ESC}[0my`, 9);
		expect(visibleWidth(line)).toBe(9);
		expect(line).toContain(`${ESC}[0m${raw.bgs.get("customMessageBg")}`);
		expect(line).not.toContain("48;5;");
		expect(theme.focus("按钮")).toContain(raw.bgs.get("selectedBg")!);
	}
	const partial = mockTheme(true, ["borderAccent", "mdListBullet", "selectedBg", "customMessageLabel"]);
	const theme = resolveTheme(partial);
	expect(theme.fg("borderAccent", "字")).toBe(partial.fg("accent", "字"));
	expect(theme.bgFill("selectedBg", "字")).toBe(partial.bgFill("userMessageBg", "字"));
	expect(() => kindBadge("send", theme)).not.toThrow();
	// 只有 fg、别的都没有的旧 theme：底色原样放行，粗体用 ANSI，聚焦退回反白
	const bare = resolveTheme({ fg: (_t: string, s: string) => `<${s}>` });
	expect(bare.fg("accent", "字")).toBe("<字>");
	expect(bare.bgFill("toolPendingBg", "字")).toBe("字");
	expect(bare.bold("字")).toBe(`${ESC}[1m字${ESC}[22m`);
	expect(bare.focus("字")).toContain(`${ESC}[7m`);
	// 没有颜色方法的东西当成没传
	expect(resolveTheme({}).native).toBe(false);
	expect(resolveTheme(null).native).toBe(false);
	expect(resolveTheme(theme)).toBe(theme); // 已经适配过的原样用
	// omp 传来的 symbols.symbol(key)：单列符号透传，宽于 1 列或缺失时回退默认值
	const withSym = resolveTheme({ fg: (_t: string, s: string) => s, symbols: { symbol: (k: string) => (k === "nav.cursor" ? "➤" : k === "wide" ? "中文" : "") } });
	expect(withSym.symbols.glyph("nav.cursor", "❯")).toBe("➤");
	expect(withSym.symbols.glyph("wide", "❯")).toBe("❯");
	expect(withSym.symbols.glyph("missing", "▎")).toBe("▎");
});

test("renderMdLines：标题、粗体、行内代码去掉标记并上色；列表续行悬挂缩进；每行都不超宽", () => {
	const md = [
		"# 一级标题",
		"### 三级标题带 `代码`",
		"",
		"正文里有 **粗体** 和 `bun test` 两种标记。",
		"",
		"- 第一项很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长",
		"* 第二项",
		"1. 编号项也很长很长很长很长很长很长很长很长很长很长很长很长很长很长",
		"> 引用的话很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长",
		"---",
		"```ts",
		"const a = **星号原样**;",
		"```",
		"***",
	].join("\n");
	const lines = renderMdLines(md, 40, fallback);
	const plain = lines.map(stripAnsi);
	// 标题：没有井号，粗体加标题色
	expect(plain[0]).toBe("一级标题");
	expect(lines[0]).toBe(`${ESC}[1m${ESC}[36m一级标题${ESC}[39m${ESC}[22m`);
	expect(plain[1]).toBe("三级标题带 代码");
	// 行内：星号和反引号都去掉，换成样式
	const para = lines.find(l => stripAnsi(l).startsWith("正文里有"))!;
	expect(stripAnsi(para)).toBe("正文里有 粗体 和 bun test 两种标记。");
	expect(para).toContain(`${ESC}[1m粗体${ESC}[22m`);
	expect(para).toContain(`${ESC}[33mbun test${ESC}[39m`);
	// 列表：标记统一成圆点并上色，续行对齐首行正文列
	const first = plain.findIndex(l => l.startsWith("• 第一项"));
	expect(first).toBeGreaterThan(0);
	expect(lines[first].startsWith(`${ESC}[36m• ${ESC}[39m`)).toBe(true);
	expect(plain[first + 1]).toMatch(/^ {2}很长/);
	expect(plain).toContain("• 第二项");
	const numbered = plain.findIndex(l => l.startsWith("1. 编号项"));
	expect(plain[numbered + 1]).toMatch(/^ {3}很长/);
	// 引用：每一行都带左边的竖条
	const quoted = plain.filter(l => l.startsWith("▎ "));
	expect(quoted.length).toBeGreaterThan(1);
	expect(quoted.join("")).toContain("引用的话");
	// 分隔线画成横线；代码块逐行带竖线，里面的星号原样保留，围栏行不显示
	expect(plain.filter(l => l === "─".repeat(40)).length).toBe(2);
	expect(plain).toContain("│ const a = **星号原样**;");
	expect(plain.join("\n")).not.toContain("```");
	expect(plain.join("\n")).not.toContain("#");
	// 任何宽度下都不超宽，转义码完整
	for (const width of [1, 2, 7, 12, 23, 40, 80]) {
		for (const l of renderMdLines(md, width, fallback)) {
			expect(visibleWidth(l)).toBeLessThanOrEqual(width);
			expect(escapesIntact(l)).toBe(true);
		}
	}
});

test("renderMdLines：没配对的星号和反引号原样保留；连续空行并成一行，首尾空行去掉；缩进的列表保留层级", () => {
	expect(renderMdLines("a * b ** c `d", 40, fallback).map(stripAnsi)).toEqual(["a * b ** c `d"]);
	expect(renderMdLines("\n\n第一段\n\n\n\n第二段\n\n", 40, fallback).map(stripAnsi)).toEqual(["第一段", "", "第二段"]);
	expect(renderMdLines("- 外层\n  - 内层", 40, fallback).map(stripAnsi)).toEqual(["• 外层", "  • 内层"]);
	expect(renderMdLines("", 40, fallback)).toEqual([]);
	// omp 的 theme 路径：用它的 md 色
	const raw = mockTheme(false);
	expect(renderMdLines("`x`", 40, resolveTheme(raw))[0]).toBe(raw.fg("mdCode", "x"));
});

test("类型徽章：拍板、动手、放行都是 6 列，各用各的语义色", () => {
	const kinds = ["decide", "do", "send"] as const;
	expect(kinds.map(k => stripAnsi(kindBadge(k, fallback)))).toEqual(["[拍板]", "[动手]", "[放行]"]);
	for (const theme of [fallback, resolveTheme(mockTheme(true)), resolveTheme(mockTheme(false))]) for (const k of kinds) expect(visibleWidth(kindBadge(k, theme))).toBe(6);
	expect(new Set(kinds.map(k => kindBadge(k, fallback).slice(0, 5))).size).toBe(3);
});
