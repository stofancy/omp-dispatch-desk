// 派活和转交的简报：主会话交给负责 agent 的每一段文字都要写清「交付物」「验收条件」「汇报格式」。
// 负责 agent 自己对照验收条件核对，不再另派审查者；缺哪项程序拒收，主会话补上再发
export const BRIEF_FIELDS = ["交付物", "验收条件", "汇报格式"] as const;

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
	"Every dispatch or hand-over to a task owner must state, each on its own line: 「交付物：」 what to hand back, 「验收条件：」 how the owner checks it is done (the owner verifies against these itself; no reviewer follows), 「汇报格式：」 the shape of the hand-back. Keep the operator's words verbatim; add these three lines and send again.";

// 主会话这次调用要交给哪些负责 agent、交的文字是什么。task：每个派给登记负责 agent 的子任务；write：写 agent://<负责 agent>
export function briefsOf(toolName: string, input: Record<string, unknown> | undefined, isOwner: (name: string) => boolean): Array<{ to: string; text: string }> {
	if (!input) return [];
	if (toolName === "write") {
		const to = /^agent:\/\/([^/?#]+)$/.exec(String(input.path ?? ""))?.[1];
		return to && isOwner(to) ? [{ to, text: String(input.content ?? "") }] : [];
	}
	if (toolName !== "task") return [];
	const context = typeof input.context === "string" ? `${input.context}\n` : "";
	const items = Array.isArray(input.tasks) ? (input.tasks as Array<Record<string, unknown>>) : [input];
	return items.filter(t => typeof t?.name === "string" && isOwner(t.name)).map(t => ({ to: String(t.name), text: `${context}${String(t.task ?? "")}` }));
}
