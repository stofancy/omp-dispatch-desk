import { boundTask } from "./binding";
import { type Ev, append, isDone, readTable, withTableLock } from "./table";
import { renderViews } from "./views";

export function workMessage(u: Ev): string {
	return `[desk:${u.attempt}] ${u.by === "operator" ? "用户决定" : "调度会话转交（不新增授权）"} ${u.key} ${u.label ?? u.line}：\n${u.answer}`;
}

// Only the bound process claims work. Never hold the table lock while calling omp.
function claim(line: string, sid: string, key?: string) {
	return withTableLock(() => {
		const l = readTable();
		if (boundTask(sid) !== line || isDone(l.tasks.get(line)?.status ?? "")) return [];
		const requests = (l.undelivered.get(line) ?? []).filter(u => u.dispatch && u.status === "waiting" && (!key || key === u.key));
		return requests.map(u => {
			const attempt = crypto.randomUUID();
			append({ kind: "work", line, sid, key: u.key, attempt, status: "submitting", rpc: process.env.DISPATCH_DESK_RPC === "1" });
			return { ...u, attempt, owner: sid };
		});
	});
}

function transition(u: Ev, status: string, error?: string) {
	append({ kind: "work", line: u.line, sid: String(u.owner), key: u.key, attempt: u.attempt, status, error });
}

export type Mode = "followUp" | "steer" | "aside";
export async function pump(line: string, sid: string, send: (text: string, mode: Mode) => unknown, key?: string) {
	if (!readTable().undelivered.get(line)?.some(u => u.dispatch && u.status === "waiting")) return;
	const batch = claim(line, sid, key);
	for (const u of batch) {
		if (boundTask(sid) !== line) {
			transition(u, "waiting");
			continue;
		}
		try {
			await send(workMessage(u), u.dispatch as Mode);
		} catch (e) {
			transition(u, "failed", String(e instanceof Error ? e.message : e).slice(0, 200));
			continue;
		}
		transition(u, "queued");
	}
	if (batch.length) renderViews();
}

export function beginWork(line: string, sid: string, prompt: string, wake: boolean) {
	const batch = wake ? claim(line, sid) : [];
	const pending = readTable().undelivered.get(line) ?? [];
	for (const u of pending) {
		if (u.owner !== sid || !["submitting", "queued"].includes(String(u.status))) continue;
		if (batch.some(b => b.attempt === u.attempt) || prompt.split("\n\n").some(part => part.startsWith(`[desk:${u.attempt}] `))) transition(u, "running");
	}
	if (batch.length) return { customType: "dispatch-work", content: batch.map(workMessage).join("\n\n"), display: true };
}

export function finishWork(line: string, sid: string, allowContinuation: boolean) {
	const open = readTable().undelivered.get(line)?.filter(u => u.owner === sid && u.status === "running");
	if (!open?.length) return;
	if (allowContinuation) return { continue: true, additionalContext: `No outcome linked for ${open.map(u => u.key).join(", ")}. The tasktable_update/task addresses field links a report, output, next step or blocker to these keys. Do not repeat external actions.` };
	for (const u of open) transition(u, "unresolved", "执行结束，未关联结果或下一步");
	renderViews();
}
