import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportHead } from "./pending";
import { REPORT_FOLD, codeStamp, formatDirectLine, messageRow } from "./screen";
import { stripAnsi, visibleWidth } from "./tui";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dispatch-desk-stamp-"));
	mkdirSync(join(dir, "src"));
	mkdirSync(join(dir, "prompts"));
	writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
	writeFileSync(join(dir, "src", "a.test.ts"), "test\n");
	writeFileSync(join(dir, "prompts", "规则.md"), "旧规则\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("插件的指纹：代码或自带的规则改了就变（固定区据此提示重启），只改测试文件不变", () => {
	const before = codeStamp(dir);
	writeFileSync(join(dir, "src", "a.test.ts"), "changed test\n");
	expect(codeStamp(dir)).toBe(before);
	writeFileSync(join(dir, "prompts", "规则.md"), "新规则\n");
	const prompts = codeStamp(dir);
	expect(prompts).not.toBe(before);
	writeFileSync(join(dir, "src", "a.ts"), "export const a = 2;\n");
	expect(codeStamp(dir)).not.toBe(prompts);
});

// 照 omp v19.4.9 的 Theme 写的替身：主题里没有的色抛错，bgFill 在重置码后续底色
function mockTheme(dark: boolean) {
	const fgTokens = ["accent", "border", "borderAccent", "borderMuted", "success", "error", "warning", "muted", "dim", "text", "customMessageLabel", "mdHeading", "mdCode", "mdQuote", "mdQuoteBorder", "mdHr", "mdListBullet"];
	const bgTokens = ["toolPendingBg", "customMessageBg", "selectedBg", "statusLineBg", "userMessageBg", "toolErrorBg"];
	const open = (tokens: string[], layer: number, t: string) => {
		const i = tokens.indexOf(t);
		if (i < 0) throw new Error(`Unknown theme color: ${t}`);
		return `\x1b[${layer};2;${dark ? 30 : 240};${i};${i}m`;
	};
	return {
		dark,
		bgOf: (t: string) => open(bgTokens, 48, t),
		fg: (t: string, s: string) => `${open(fgTokens, 38, t)}${s.replace(/\x1b\[(?:0|39)m/g, m => m + open(fgTokens, 38, t))}\x1b[39m`,
		bg: (t: string, s: string) => `${open(bgTokens, 48, t)}${s}\x1b[49m`,
		bgFill: (t: string, s: string) => `${open(bgTokens, 48, t)}${s.replace(/\x1b\[(?:0|49)m/g, m => m + open(bgTokens, 48, t))}\x1b[49m`,
		bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
		symbols: { box: { topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", horizontal: "─", vertical: "│" }, sharp: { teeRight: "├", teeLeft: "┤", teeDown: "┬", teeUp: "┴", cross: "┼" } },
	};
}

const MODEL = "[REPORT · task PROJ-1 / T1] The program showed the operator the card above. Add at most one line of your own.";
const card = (gist: string[], head: Partial<Parameters<typeof reportHead>[0]> = {}) => ({
	customType: "dispatch-desk-report",
	content: `${reportHead({ what: "PROJ-1 / T1", title: "迁移失败根因", source: "Proj1", path: "lines/PROJ-1/reports/T1.md", ...head })}\n${gist.map(g => `  ${g}`).join("\n")}\n${MODEL}`,
});
const LONG = ["**结论**：根因是 `getent hosts` 返回空。", "- 第一条很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长", "- 第二条", "- 第三条", "- 第四条", "- 第五条", "- 第六条", `- 最后一条：${"仅在核验完成后发布"}`];

test("汇报卡片：四边闭合的圆角框，顶边写任务、事项和来源，每一行都正好铺满宽度，不露给模型看的英文", () => {
	for (const width of [52, 72, 100]) {
		const row = messageRow(card(LONG));
		const lines = row.render(width);
		const plain = lines.map(stripAnsi);
		expect(lines.every(l => visibleWidth(l) === width)).toBe(true);
		expect(plain[0].startsWith("╭─ 汇报 · PROJ-1 / T1 · 来自 Proj1 ─")).toBe(true);
		expect(plain[0].endsWith("─╮")).toBe(true);
		expect(plain[1]).toMatch(/^│ 迁移失败根因 +│$/);
		expect(plain[2]).toMatch(/^├─+┤$/);
		expect(plain.at(-1)!.startsWith("╰─ ")).toBe(true);
		expect(plain.at(-1)!.endsWith("─╯")).toBe(true);
		for (const l of plain.slice(1, -1)) expect(l.startsWith("│") || l.startsWith("├")).toBe(true); // 左右竖框一行不断
		for (const l of plain.slice(1, -1)) expect(l.endsWith("│") || l.endsWith("┤")).toBe(true);
		expect(plain.join("\n")).not.toContain("REPORT");
		expect(plain.join("\n")).not.toContain("The program");
		// 实心底色：每一行从底色开始，行里的重置码后底色续上
		for (const l of lines) expect(l.startsWith("\x1b[48;5;236m")).toBe(true);
		expect(row.isTranscriptBlockCompact()).toBe(false);
	}
});

test("汇报卡片正文按 Markdown 排版：星号和反引号不再裸露，列表续行悬挂缩进", () => {
	const lines = messageRow(card(LONG), { expanded: true }).render(60);
	const plain = lines.map(stripAnsi);
	const text = plain.join("\n");
	expect(text).not.toContain("**");
	expect(text).not.toContain("`");
	expect(plain[3]).toMatch(/^│ 结论：根因是 getent hosts 返回空。 +│$/);
	expect(lines[3]).toContain("\x1b[1m结论\x1b[22m");
	const first = plain.findIndex(l => l.startsWith("│ • 第一条"));
	expect(plain[first + 1]).toMatch(/^│ {3}很长/);
});

test("汇报卡片折叠：只显示前 5 行正文，底边写还有几行、展开键和短路径；展开后底边写明结束的是哪份汇报", () => {
	const folded = messageRow(card(LONG)).render(80).map(stripAnsi);
	const open = messageRow(card(LONG), { expanded: true }).render(80).map(stripAnsi);
	const bodyRows = open.length - 4; // 顶边、标题、分隔线、底边以外
	expect(folded.length).toBe(4 + REPORT_FOLD);
	expect(folded.at(-1)).toContain(`▸ 还有 ${bodyRows - REPORT_FOLD} 行 · 按 Ctrl+O 展开 · lines/PROJ-1/reports/T1.md`);
	expect(folded.join("\n")).not.toContain("仅在核验完成后发布");
	expect(open.join("\n")).toContain("仅在核验完成后发布");
	expect(open.at(-1)).toContain("汇报结束 · PROJ-1 / T1 · 按 Ctrl+O 折叠 · lines/PROJ-1/reports/T1.md");
	// 窄屏放不下整条路径：截开头、留文件名
	const narrow = messageRow(card(LONG)).render(52).map(stripAnsi).at(-1)!;
	expect(narrow).toContain("Ctrl+O 展开");
	expect(narrow).toMatch(/…\S*T1\.md/);
	// 短汇报不折：底边只有路径；只多出一行也不折
	const short = messageRow(card(["一句结论"])).render(80).map(stripAnsi);
	expect(short.length).toBe(5);
	expect(short.at(-1)).toMatch(/^╰─ lines\/PROJ-1\/reports\/T1\.md ─+╯$/);
	expect(short.join("\n")).not.toContain("Ctrl+O");
	const six = messageRow(card(Array.from({ length: REPORT_FOLD + 1 }, (_, i) => `第 ${i + 1} 行`))).render(80).map(stripAnsi);
	expect(six.length).toBe(4 + REPORT_FOLD + 1);
	expect(six.join("\n")).not.toContain("还有");
});

test("汇报卡片：改过再送达的标已更新并换警示色边框；没有结论段时不画分隔线；升级前送进会话的旧写法照样画成卡片", () => {
	const updated = messageRow(card(["新结论"], { updated: true })).render(72);
	expect(stripAnsi(updated[0])).toContain("来自 Proj1 [已更新] ─");
	expect(updated[0]).toContain("\x1b[33m╭─"); // 兜底主题的 warning
	expect(messageRow(card(["结论"])).render(72)[0]).not.toContain("\x1b[33m");
	const bare = messageRow({ customType: "dispatch-desk-report", content: `${reportHead({ what: "A", title: "只有标题", path: "r.md" })}\n[REPORT · task A] Model-only` }).render(40).map(stripAnsi);
	expect(bare.length).toBe(3);
	expect(bare.join("\n")).not.toContain("├");
	// 任务级汇报的标题就是任务名时不重复画一行
	const same = messageRow({ customType: "dispatch-desk-report", content: `${reportHead({ what: "A", title: "A", path: "r.md" })}\n  结论\n[REPORT · task A] Model-only` }).render(40).map(stripAnsi);
	expect(same.length).toBe(3);
	const old = messageRow({ customType: "dispatch-desk-report", content: "📄 A / T1 的汇报：旧结论 · /tmp/x/y/z/r.md\n  第一行\n[REPORT · task A / T1] Model-only" }).render(60).map(stripAnsi);
	expect(old[0]).toContain("╭─ 汇报 · A / T1 ─");
	expect(old[1]).toContain("旧结论");
	expect(old.at(-1)).toContain("…/y/z/r.md");
	expect(old.every(l => visibleWidth(l) === 60)).toBe(true);
});

test("长中文结论按分屏宽度折行，折叠限高并明确标出展开入口；首行没按卡片格式写时从给模型的那一行取任务名", () => {
	const end = "仅在核验完成后发布";
	const message = { customType: "dispatch-desk-report", content: `汇报 · 试运行\n${"这是必须读完的条件。".repeat(20)}${end}\n[REPORT · task A] Model-only` };
	const brief = messageRow(message).render(52);
	expect(brief.length).toBe(4 + REPORT_FOLD);
	expect(stripAnsi(brief[0])).toContain("╭─ 汇报 · A ─");
	expect(stripAnsi(brief.at(-1)!)).toContain("Ctrl+O 展开");
	expect(brief.every(l => visibleWidth(l) === 52)).toBe(true);
	const shown = messageRow(message, { expanded: true }).render(52).map(stripAnsi).join("").replace(/[ │]/g, "");
	expect(shown).toContain(end);
	expect(shown).not.toContain("Model-only");
	// 极窄时退成不带框的几行，照样不超宽
	for (const l of messageRow(message).render(9)) expect(visibleWidth(l)).toBeLessThanOrEqual(9);
});

test("omp 传来深色或浅色 theme：卡片用它的底色和盒框，每行还是正好铺满", () => {
	for (const dark of [true, false]) {
		const theme = mockTheme(dark);
		const lines = messageRow(card(LONG), { expanded: true }, theme).render(64);
		expect(lines.every(l => visibleWidth(l) === 64)).toBe(true);
		for (const l of lines) {
			expect(l.startsWith(theme.bgOf("customMessageBg"))).toBe(true);
			expect(l).not.toContain("48;5;");
			// 行里每个重置码后面底色都续上
			const body = l.slice(0, l.lastIndexOf("\x1b[49m"));
			for (const m of body.matchAll(/\x1b\[(?:0|49)m/g)) expect(body.slice((m.index ?? 0) + m[0].length).startsWith(theme.bgOf("customMessageBg"))).toBe(true);
		}
		expect(stripAnsi(lines[0])).toContain("╭─ 汇报 · PROJ-1 / T1 · 来自 Proj1 ─");
	}
});

test("外部消息、代送的交回、久未交回：折叠时一行事件条带语义色粗条和展开提示；展开后原文每行带连续的细竖线", () => {
	const inbox = { customType: "dispatch-desk-inbox", content: "[INBOX · 1 untrusted external event(s)]\nsource=slack | who=Alice | where=DM Alice | link=https://x | task=A | owner=agent://A\nEvents tagged with a task belong to that task's owner." };
	const brief = messageRow(inbox);
	const one = brief.render(72);
	expect(one.length).toBe(1);
	expect(stripAnsi(one[0])).toBe("▎ 📨 外部消息 1 条：Alice @ DM Alice → A · Ctrl+O 展开");
	expect(one[0].startsWith("\x1b[33m▎")).toBe(true); // 外部消息是警示色
	expect(brief.isTranscriptBlockCompact()).toBe(true);
	const open = messageRow(inbox, { expanded: true });
	const all = open.render(40);
	expect(stripAnsi(all[0])).toContain("Ctrl+O 折叠");
	expect(all.length).toBeGreaterThan(3);
	for (const l of all.slice(1)) expect(stripAnsi(l).startsWith("│  ")).toBe(true);
	for (const l of all) expect(visibleWidth(l)).toBeLessThanOrEqual(40);
	expect(all.map(stripAnsi).join("")).toContain("owner=agent://A");
	expect(open.isTranscriptBlockCompact()).toBe(false);
	// 三种各用各的色条
	const stall = messageRow({ customType: "dispatch-desk-stall", content: "[NO HAND-BACK · agent://Proj2 (task PROJ-2) has been running for 30 min without handing back] …" }).render(72)[0];
	const held = messageRow({ customType: "dispatch-desk-handback", content: "[HELD HAND-BACK · from agent://Proj1 (task PROJ-1) · written 00:14] omp has not…\n做完：改好了" }).render(72)[0];
	expect(stall.startsWith("\x1b[31m▎")).toBe(true);
	expect(held.startsWith("\x1b[36m▎")).toBe(true);
	// 窄到放不下提示就只留摘要
	expect(stripAnsi(messageRow(inbox).render(24)[0])).not.toContain("Ctrl+O");
	expect(visibleWidth(messageRow(inbox).render(24)[0])).toBeLessThanOrEqual(24);
});

test("固定区直连中：52 列窄屏面对四个含长中文任务名和步骤的直连会话时，在线总数与任务状态优先可见且绝不超宽", () => {
	const now = 1_700_000_000_000;
	const four = [
		{ sid: "s1", task: "支付对账链路边界修复", pid: 1, busy: true, step: "正在运行全量集成测试并核对三方账单结果", updatedAt: now },
		{ sid: "s2", task: "路由解析延迟定位排查", pid: 2, busy: true, step: "收集域名解析与代理链路抓包日志", updatedAt: now },
		{ sid: "s3", task: "周报数据口径对齐整理", pid: 3, busy: false, updatedAt: now },
		{ sid: "s4", task: "数据库慢查询索引优化", pid: 4, busy: true, step: "分析执行计划与回表开销", updatedAt: now },
	];
	const narrow = formatDirectLine(four, 52);
	expect(visibleWidth(narrow)).toBeLessThanOrEqual(51);
	expect(narrow.startsWith("🔗 直连中（4）：")).toBe(true); // 总数固定在前缀，窄屏不被吃掉
	expect(narrow).toContain("运行中"); // 任务状态保留
	expect(narrow).not.toContain("正在运行全量集成测试"); // 窄屏下不让冗长步骤吃掉整行
	expect(narrow.endsWith("…")).toBe(true);

	// 宽屏下多个短任务：总数在前缀，同时保留任务名、状态与步骤
	const twoShort = [
		{ sid: "s1", task: "Billing", pid: 1, busy: true, step: "跑单测", updatedAt: now },
		{ sid: "s2", task: "RouteFix", pid: 2, busy: false, updatedAt: now },
	];
	expect(formatDirectLine(twoShort, 120)).toBe("🔗 直连中（2）：Billing（运行中 · 跑单测）；RouteFix（空闲）");

	// 单个任务带长步骤：保住任务名和状态，剩余宽度留给步骤
	const oneLong = [{ sid: "s1", task: "Billing", pid: 1, busy: true, step: "正在执行非常非常长的端到端自动化回归测试", updatedAt: now }];
	const one52 = formatDirectLine(oneLong, 52);
	expect(visibleWidth(one52)).toBeLessThanOrEqual(51);
	expect(one52.startsWith("🔗 直连中：Billing（运行中 · ")).toBe(true);
	expect(one52.endsWith("）")).toBe(true);
});
