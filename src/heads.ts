// 回复上方的标头：这一条回复是回答用户、把活交出去了，还是谁交回来了。只改显示，不进会话历史和模型上下文。
//
// 为什么由程序画：工具活动被隐藏时，派出和交回在屏幕上都看不见，几条回复连在一起分不清哪条是派出的确认、哪条是结果。
// 是谁叫醒了这一轮、这一轮把活交给了谁，程序都知道，不用模型自己写。
import { type Table, isDone } from "./table";

// 叫醒这一轮的东西
export type Trigger =
	| { kind: "job"; agent?: string; first: string; durationMs?: number } // 后台任务结束：子代理交回（agent 有值），或后台命令结束
	| { kind: "mail"; agent: string; first: string } // 子代理发来的消息
	| { kind: "stall"; agent: string; minutes: number } // 子代理很久没交回。旧版本为它送过一条消息叫醒主会话；现在只提示用户（screen.ts），这里留着画旧会话里的记录
	| { kind: "inbox"; reminders: number; others: number; who: string[] } // 外部消息
	| { kind: "report"; what: string }; // 程序贴进会话的汇报卡片：what 是「任务」或「任务 / 事项」

interface Custom { role?: string; customType?: string; content?: unknown; timestamp?: number; details?: { jobs?: Array<{ agentId?: string; type?: string; durationMs?: number }> } }

const textOf = (content: unknown): string =>
	typeof content === "string" ? content : Array.isArray(content) ? content.map(b => (b && typeof b === "object" && "text" in b ? String((b as { text?: unknown }).text ?? "") : "")).join("\n") : "";

// 交回内容的第一行：跳过 omp 包在外面的标签和说明
function firstLine(body: string): string {
	for (const raw of body.split("\n")) {
		const line = raw.replace(/[*`#>]/g, "").trim();
		if (line && !line.startsWith("<") && !/^(Background job|Resume your work|Incoming IRC message)/.test(line)) return line;
	}
	return "";
}

// 一条消息是不是叫醒这一轮的：是就返回它带来的触发（一条后台结果里可能有几个任务）
export function triggersOf(message: unknown): Trigger[] {
	const m = message as Custom;
	if (m?.role !== "custom") return [];
	const body = textOf(m.content);
	if (m.customType === "async-result") {
		const jobs = m.details?.jobs ?? [];
		// 几个任务合在一条里时，各自的第一行按 <task-result id> 找；只有一个时整段的第一行就是它的
		const sectionOf = (id?: string) => (id && jobs.length > 1 ? (new RegExp(`<task-result id="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>([\\s\\S]*?)</task-result>`).exec(body)?.[1] ?? "") : body);
		if (!jobs.length) return [{ kind: "job", first: firstLine(body) }];
		return jobs.map(j => ({ kind: "job", agent: j.type === "task" ? j.agentId : undefined, first: firstLine(sectionOf(j.agentId)), durationMs: j.durationMs }));
	}
	if (m.customType === "irc:incoming") {
		const agent = /from agent `([^`]+)`/.exec(body)?.[1];
		return agent ? [{ kind: "mail", agent, first: firstLine(body.replace(/^[\s\S]*?:\n\n/, "")) }] : [];
	}
	if (m.customType === "dispatch-desk-inbox") {
		const lines = body.split("\n").filter(l => l.startsWith("source="));
		const reminders = lines.filter(l => l.startsWith("source=reminder")).length;
		const who = [...new Set(lines.filter(l => !l.startsWith("source=reminder")).map(l => /\| who=([^|]+)/.exec(l)?.[1]?.trim() ?? "").filter(Boolean))];
		return [{ kind: "inbox", reminders, others: lines.length - reminders, who }];
	}
	// 插件自己送达的：被 omp 压着的交回（正文格式见 screen.ts）；久未交回的提醒只有旧版本送过，旧会话里还有
	if (m.customType === "dispatch-desk-handback") {
		const agent = /agent:\/\/([^\s·)\]]+)/.exec(body)?.[1];
		return agent ? [{ kind: "job", agent, first: firstLine(body.slice(body.indexOf("\n") + 1)) }] : [];
	}
	if (m.customType === "dispatch-desk-stall") {
		const hit = /agent:\/\/([^\s·)\]]+)[^\n]*?(\d+) min/.exec(body);
		return hit ? [{ kind: "stall", agent: hit[1], minutes: Number(hit[2]) }] : [];
	}
	// 程序贴的汇报卡片：这一轮是主会话看完汇报后加的备注，标头写明是哪份汇报
	if (m.customType === "dispatch-desk-report") {
		const what = reportWhat(body);
		return what ? [{ kind: "report", what }] : [];
	}
	return [];
}

// 汇报卡片里给模型看的那一行：[REPORT · task <任务或任务 / 事项>]，旧写法后面还带「 · 审查结论」
export function reportWhat(body: string): string | undefined {
	return /^\[REPORT · task ([^\]\n]+?)(?: · [^\]\n]*)?\]/m.exec(body)?.[1]?.trim() || undefined;
}

// 从请求的消息末尾往回找到上一条助手消息为止：中间的就是叫醒这一轮（或这一轮中途到）的消息
export function tailTriggers(messages: unknown[]): Array<{ at: number; triggers: Trigger[] }> {
	const out: Array<{ at: number; triggers: Trigger[] }> = [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as Custom;
		if (m?.role === "assistant") break;
		const triggers = triggersOf(m);
		if (triggers.length && typeof m.timestamp === "number") out.unshift({ at: m.timestamp, triggers });
	}
	return out;
}

// 负责 agent 交回时第一行写明的种类（见负责人规则）
const KIND = /^(进展|等别人|要用户定|做完|卡住|不归我)/;

// 一段回复是不是一条交回，是的话是哪一种。「进展」不算：没人等的进展不值得为它叫醒主会话
// 调了任务表工具（任何一个 tasktable_*）就算这一轮记过账；帮手代记的算到它所属的负责 agent 名下
export const recorderOf = (agentId: string, toolName: string): string | undefined => (agentId && toolName.startsWith("tasktable_") ? agentId.split(".")[0] : undefined);
// 被中止或出错的回合不算交回
export const completedTurn = (stopReason?: string): boolean => stopReason !== "aborted" && stopReason !== "error";

export function handbackKind(text: string): string | undefined {
	const kind = KIND.exec(firstLine(text))?.[1];
	return kind === "进展" ? undefined : kind;
}

function duration(ms?: number): string {
	if (!ms || ms < 60_000) return "";
	const min = Math.round(ms / 60_000);
	return ` · 用时 ${min < 60 ? `${min} 分钟` : `${Math.floor(min / 60)} 小时${min % 60 ? ` ${min % 60} 分` : ""}`}`;
}

// 子代理是哪个任务的负责 agent。关闭的任务也认：任务常在这一轮里刚被记成完成
function taskOfRole(l: Table, agent: string): string | undefined {
	const top = agent.split(".")[0];
	return [...l.tasks.values()].filter(t => t.agent === top).sort((a, b) => Number(isDone(a.status)) - Number(isDone(b.status)))[0]?.name;
}

// 一个触发 → 标头里的一段
function part(l: Table, t: Trigger): string {
	if (t.kind === "inbox") {
		const bits: string[] = [];
		if (t.others) bits.push(`📨 外部消息${t.who.length ? ` · ${t.who.slice(0, 2).join("、")}${t.who.length > 2 ? " 等" : ""}` : ` ${t.others} 条`}`);
		if (t.reminders) bits.push(`⏰ 提醒 ${t.reminders} 条`);
		return bits.join(SEP);
	}
	if (t.kind === "report") return `📄 汇报备注 · ${t.what}`;
	if (!t.agent) return "📥 后台命令结束";
	const task = taskOfRole(l, t.agent);
	if (t.kind === "stall") return `⏱ 久未交回 · ${task ?? t.agent} · ${t.minutes} 分钟`;
	const kind = KIND.exec(t.first)?.[1];
	const what = t.kind === "mail" ? "来信" : "交回";
	return `📥 ${what} · ${task ?? t.agent}${kind ? ` · ${kind}` : ""}${t.kind === "job" ? duration(t.durationMs) : ""}`;
}

const SEP = "  ｜  ";

// 这一轮把活交给了谁 → 标头里的一段；没交出去返回空
function handed(l: Table, out: string[]): string {
	const owners = new Set(out.map(agent => taskOfRole(l, agent) ?? agent));
	return owners.size ? `📤 交出 · ${[...owners].join("、")}` : "";
}

// 标头的文字。user：这一轮是用户发话引起的；out：这一轮里主会话派出或发过消息的子代理
export function headLabel(l: Table, user: boolean, triggers: Trigger[], out: string[]): string {
	const parts = [...new Set(triggers.map(t => part(l, t)).filter(Boolean))];
	const gave = handed(l, out);
	if (user) parts.unshift(gave || "💬 回答");
	else if (gave) parts.push(gave);
	return parts.length ? parts.join(SEP) : "🔔 被叫醒";
}

// 画成一行分割线：━━━ 标头 ━━━━━━（填到屏幕宽度）。width 是字符串在终端里占的列数
export function headLine(label: string, cols: number, width: (s: string) => number): string {
	const room = Math.max(40, Math.min(cols - 4, 120));
	let text = label;
	while (width(text) > room - 12 && text.length > 1) text = text.slice(0, -1);
	if (text !== label) text += "…";
	return `━━━ **${text}** ${"━".repeat(Math.max(3, room - width(text) - 5))}`;
}

// 插件自己送进会话的消息在屏幕上的摘要：外部消息、代送的交回、久未交回各一行，汇报是卡片首行加结论段。
// 正文里给模型看的英文说明不在这里出现
export function rowFor(l: Table, customType: string, content: string): string | undefined {
	if (customType === "dispatch-desk-inbox") {
		const field = (line: string, key: string) => new RegExp(`(?:^|\\| )${key}=([^|]+)`).exec(line)?.[1]?.trim();
		const lines = content.split("\n").filter(s => s.startsWith("source="));
		const reminders = lines.filter(s => field(s, "source") === "reminder").map(s => field(s, "where") ?? "?");
		const others = lines
			.filter(s => field(s, "source") !== "reminder")
			.map(s => {
				const task = field(s, "task");
				return `${field(s, "who") ?? "?"} @ ${field(s, "where") ?? "?"}${task && !task.startsWith("?") ? ` → ${task}` : ""}`;
			});
		if (!others.length) return `⏰ 提醒 ${reminders.length} 条：${reminders.join("；")}`;
		return `📨 外部消息 ${lines.length} 条：${[...others, ...reminders.map(r => `提醒 ${r}`)].join("；")}`;
	}
	if (customType === "dispatch-desk-report") {
		// 给用户看的几行（汇报那一行加结论段原文）：到给模型的那一行（方括号开头）为止
		const lines = content.split("\n");
		const end = lines.findIndex((s, i) => i > 0 && /^\[[A-Z ]+·/.test(s));
		return lines.slice(0, end < 0 ? 1 : end).join("\n");
	}
	const t = triggersOf({ role: "custom", customType, content })[0];
	if (!t || t.kind === "inbox" || t.kind === "report" || !t.agent) return undefined;
	const who = taskOfRole(l, t.agent) ?? t.agent;
	if (customType === "dispatch-desk-handback") return `📥 ${who} 写好了交回，omp 还压着没送，程序代送`;
	if (t.kind === "stall") return `⏱ ${who} 已经 ${t.minutes} 分钟没交回，叫主会话去看一眼`;
	return undefined;
}

// 这一轮跟哪些任务有关：叫醒它的负责 agent 或审查者交回、来信、久未交回，带 task=<名字> 的外部消息，程序贴来的汇报。
// 主会话这一轮据此附上这些任务的任务卡（和负责 agent 看到的同一份）
export function turnTasks(l: Table, messages: unknown[]): string[] {
	const out = new Set<string>();
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i] as Custom;
		if (m?.role === "assistant") break;
		if (m?.role !== "custom") continue;
		if (m.customType === "dispatch-desk-inbox" || m.customType === "dispatch-desk-report") {
			// 按程序自己写的完整标记逐个任务名精确比对：任务名可以含空格，也不会被同前缀的任务名截走
			const body = textOf(m.content);
			for (const name of l.tasks.keys()) if (body.includes(`task=${name} | owner=`) || body.includes(`[REPORT · task ${name}]`) || body.includes(`[REPORT · task ${name} · `) || body.includes(`[REPORT · task ${name} / `)) out.add(name);
			continue;
		}
		for (const t of triggersOf(m)) {
			if (t.kind === "inbox" || t.kind === "report" || !t.agent) continue;
			const task = taskOfRole(l, t.agent);
			if (task) out.add(task);
		}
	}
	return [...out];
}
