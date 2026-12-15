// 外部消息归到哪个任务、要不要马上有人看。插件的各个会话和常驻服务的后台叫醒共用这一份判断。
import type { InboxFile } from "./excerpt";
import { type Table, openTasks } from "./table";
import { isDmPlace } from "./tiers";
import { matchTask } from "./watch";

// 先按任务登记的「要盯的外部输入」；没命中再用消息源自带的归属（频道配置、PR 标题里的卡号），但只认任务表里未完成的任务。
// 命中多个任务时不归任何一个，交给调度会话判断
export function taskOfEvent(l: Table, ev: InboxFile): { task?: string; candidates: string[] } {
	const open = openTasks(l);
	const m = matchTask(ev, open.map(t => ({ name: t.name, watch: t.watch })));
	if (m.candidates.length) return { candidates: m.candidates };
	const task = m.task ?? (open.some(t => t.name === ev.line) ? ev.line : undefined);
	return { ...(task ? { task } : {}), candidates: [] };
}

// 要马上有人看的外部消息：私信、@你、到期提醒（消息源标 urgent），和分拣判了「叫醒」的。
// 分拣只给叫醒的那一档写 triage（一句理由，见 sources/inbox.py 的 drain），所以带这个字段就是判了叫醒
export const interrupts = (ev: InboxFile) => !!ev.urgent || !!ev.triage || isDmPlace(ev.where);
