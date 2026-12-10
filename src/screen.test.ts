import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeStamp, messageRow } from "./screen";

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


test("长中文结论按分屏宽度折行，折叠限高并明确标出展开入口", () => {
	const end = "仅在核验完成后发布";
	const message = { customType: "dispatch-desk-report", content: `汇报 · 试运行\n${"这是必须读完的条件。".repeat(20)}${end}\n[REPORT · task A] Model-only` };
	const brief = messageRow(message).render(52);
	expect(brief.length).toBe(6);
	expect(brief.at(-1)).toContain("Ctrl+O");
	expect(brief.every(l => Bun.stringWidth(l) <= 52)).toBe(true);
	const shown = messageRow(message, { expanded: true }).render(52).join("").replaceAll(" ", "");
	expect(shown).toContain(end);
	expect(shown).not.toContain("Model-only");
});
