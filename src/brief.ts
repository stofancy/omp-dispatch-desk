// 新派任务的简报必须有交付物和验收条件。后续消息沿用任务已有约定。
export const BRIEF_FIELDS = ["交付物", "验收条件"] as const;

// 字段要写成一行的开头「交付物：…」（前面可以有列表符号或标题符号），冒号后要有内容或下一行接着写
export function briefMissing(text: string): string[] {
	const lines = text.split("\n");
	const head = (f: string) => new RegExp(`^\\s*(?:[-*·#]+\\s*)?\\**${f}\\**\\s*[:：]`);
	const isField = (l: string) => BRIEF_FIELDS.some(f => head(f).test(l));
	return BRIEF_FIELDS.filter(f => {
		const i = lines.findIndex(l => head(f).test(l));
		if (i < 0) return true;
		const rest = lines[i].replace(/^[^:：]*[:：]/, "").trim();
		// 冒号后空着时，下一行接着写也算；下一行是另一个字段就算没写
		const next = lines[i + 1] ?? "";
		return !rest && (!next.trim() || isField(next));
	});
}

export const BRIEF_HINT =
	"A new assignment to a task owner needs separate 「交付物：」 and 「验收条件：」 lines. Keep the operator's words verbatim. The owner checks those conditions and uses the standard hand-back format unless specified.";

export function briefsOf(toolName: string, input: Record<string, unknown> | undefined, isOwner: (name: string) => boolean): Array<{ to: string; text: string }> {
	if (!input) return [];
	if (toolName !== "task") return [];
	const context = typeof input.context === "string" ? `${input.context}\n` : "";
	const items = Array.isArray(input.tasks) ? (input.tasks as Array<Record<string, unknown>>) : [input];
	return items.filter(t => typeof t?.name === "string" && isOwner(t.name)).map(t => ({ to: String(t.name), text: `${context}${String(t.task ?? "")}` }));
}
