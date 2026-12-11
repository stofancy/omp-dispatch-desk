// 外部消息分三档：马上送（叫醒主会话）、私信成批送、攒着跟下一次一起送。bot 私信、分拣判无关的由消息源自己丢，到不了这里。
// 马上送：@你、提醒（消息源标了 urgent）、带「紧急」等字样的私信，和未完成任务相关的（任务登记盯的地方、消息源标的任务）。
// 私信（Slack DM/群私信、飞书私聊）：攒着，最早一条等满 inbox_dm_minutes 成批送。
// 其余（分拣判相关或拿不准的、和已完成任务相关的、没归到任何任务的）攒着。
import { type Table, openTasks } from "./table";
import { type Message, matchTask } from "./watch";

export type Tier = "high" | "dm" | "held";
export interface Timing { quietMs: number; maxMs: number; digestMs: number; dmMs: number }

// 消息源给私信起的地点名：Slack「DM 某人」「group DM」，飞书「私聊 某人」
export const isDmPlace = (where: string | undefined): boolean => /\b(?:DM|group DM)\b|^私聊 /i.test(where ?? "");
// 私信里写了这些字样的照旧马上送
const URGENT_WORDS = /紧急|急事|马上|尽快|urgent|asap|p0|prod(uction)? (is )?down|宕机|事故|incident/i;

export function tierOf(l: Table, ev: Message & { line?: string; urgent?: boolean; text?: string; triage?: string }): Tier {
	// 分拣器已经判过要叫醒的（带 triage 理由）：不再二次扣押，马上送
	if (ev.triage) return "high";
	// 先看是不是未完成任务盯着的（包括登记成盯办的私信）：是就马上送
	const open = openTasks(l);
	const m = matchTask(ev, open.map(t => ({ name: t.name, watch: t.watch })));
	if (m.task || m.candidates.length || open.some(t => t.name === ev.line)) return "high";
	// 私信按地点认，不看 urgent（Slack 补读写的群私信 urgent 是 false）
	if (isDmPlace(ev.where)) return URGENT_WORDS.test(ev.text ?? "") ? "high" : "dm";
	return ev.urgent ? "high" : "held";
}

// 这一拍该不该送。at 是消息进收件箱的时间（ms）。有马上送的：对方停了 quiet 没再来，或最早那条已等了 max，就连同攒着的一起送；
// 私信：最早那条等满 dm 就连同攒着的一起送；只有攒着的：最早那条等满 digest 才单独送
export function due(pending: Array<{ tier: Tier; at: number }>, now: number, t: Timing): boolean {
	const high = pending.filter(p => p.tier === "high").map(p => p.at);
	if (high.length && (now - Math.max(...high) >= t.quietMs || now - Math.min(...high) >= t.maxMs)) return true;
	const dm = pending.filter(p => p.tier === "dm").map(p => p.at);
	if (dm.length && now - Math.min(...dm) >= t.dmMs) return true;
	return !high.length && pending.length > 0 && now - Math.min(...pending.map(p => p.at)) >= t.digestMs;
}
