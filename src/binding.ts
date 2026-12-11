// 顶层直连任务：一个普通会话用 /任务 <任务名> 绑定到任务表里的一个任务，之后本会话就是这个任务的负责人，
// 绑定在 state/bindings/ 下按会话各存一份，omp -r / omp -c 续上时仍然有效。
// 一个任务同一时刻最多绑一个直连会话：它是这个任务的用户决定的唯一接收方（见 index.ts 的 deliverDecision）。
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TASK_BINDINGS } from "./paths";
import { writeAtomic } from "./table";

const file = (sid: string, dir: string) => join(dir, `${encodeURIComponent(sid)}.txt`);
const heartbeatFile = (sid: string, dir: string) => join(dir, `${encodeURIComponent(sid)}.heartbeat.json`);

export const DIRECT_STALE_MS = 30_000; // 直连会话每 5 秒续一次心跳；超过 30 秒未刷新视为离线
export interface DirectHeartbeat {
	sid: string;
	task: string;
	pid: number;
	busy: boolean;
	step?: string;
	updatedAt: number;
}

export function boundTask(sid: string | undefined, dir: string = TASK_BINDINGS): string | undefined {
	if (!sid) return undefined;
	try {
		return readFileSync(file(sid, dir), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

// 绑着这个任务的全部会话，按会话 ID 排序。正常只有一个；多于一个是本规则生效前留下的旧绑定
function sessionsOf(task: string, dir: string): string[] {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	const sids: string[] = [];
	for (const name of names.filter(n => n.endsWith(".txt")).sort()) {
		try {
			const sid = decodeURIComponent(name.slice(0, -4));
			if (boundTask(sid, dir) === task) sids.push(sid);
		} catch {} // 文件名不是本模块写的：跳过
	}
	return sids;
}

// 这个任务当前绑定的直连会话；没有返回 undefined
export function directSessionOf(task: string, dir: string = TASK_BINDINGS): string | undefined {
	return sessionsOf(task, dir)[0];
}

// 任务已被另一个会话绑定时不写，返回那个会话的 ID；绑定成功返回 undefined。
// 检查和写入之间没有锁：跨进程并发绑定时，调用方用 withTableLock 包住本函数
export function bindTask(sid: string, task: string, dir: string = TASK_BINDINGS): string | undefined {
	const holder = sessionsOf(task, dir).find(other => other !== sid);
	if (holder) return holder;
	writeAtomic(file(sid, dir), `${task}\n`);
	return undefined;
}

export function touchDirectHeartbeat(
	sid: string | undefined,
	task: string,
	info: { busy: boolean; step?: string; pid?: number; now?: number },
	dir: string = TASK_BINDINGS,
): void {
	if (!sid || !task) return;
	const payload: DirectHeartbeat = {
		sid,
		task,
		pid: info.pid ?? process.pid,
		busy: info.busy,
		...(info.step?.trim() ? { step: info.step.trim().slice(0, 60) } : {}),
		updatedAt: info.now ?? Date.now(),
	};
	writeAtomic(heartbeatFile(sid, dir), `${JSON.stringify(payload)}\n`);
}

export function clearDirectHeartbeat(sid: string | undefined, dir: string = TASK_BINDINGS): void {
	if (!sid) return;
	rmSync(heartbeatFile(sid, dir), { force: true });
}

export function pidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

// 读取当前在线的直连会话（纯只读展示用）：自动忽略过期、已退出进程或绑定已变更的陈旧心跳
export function activeDirectSessions(
	opts: { dir?: string; now?: number; staleMs?: number; checkPid?: (pid: number) => boolean } = {},
): DirectHeartbeat[] {
	const dir = opts.dir ?? TASK_BINDINGS;
	const now = opts.now ?? Date.now();
	const staleMs = opts.staleMs ?? DIRECT_STALE_MS;
	const alive = opts.checkPid ?? pidAlive;
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	const byTask = new Map<string, DirectHeartbeat>();
	for (const name of names.filter(n => n.endsWith(".heartbeat.json")).sort()) {
		try {
			const data = JSON.parse(readFileSync(join(dir, name), "utf8")) as Partial<DirectHeartbeat>;
			if (typeof data.sid !== "string" || typeof data.task !== "string" || typeof data.updatedAt !== "number" || typeof data.pid !== "number") continue;
			if (now - data.updatedAt > staleMs) continue;
			if (!alive(data.pid)) continue;
			if (boundTask(data.sid, dir) !== data.task) continue;
			const hb: DirectHeartbeat = {
				sid: data.sid,
				task: data.task,
				pid: data.pid,
				busy: !!data.busy,
				...(typeof data.step === "string" && data.step.trim() ? { step: data.step.trim() } : {}),
				updatedAt: data.updatedAt,
			};
			const prev = byTask.get(hb.task);
			if (!prev || hb.updatedAt >= prev.updatedAt) byTask.set(hb.task, hb);
		} catch {}
	}
	return [...byTask.values()].sort((a, b) => a.task.localeCompare(b.task));
}

export function unbindTask(sid: string, dir: string = TASK_BINDINGS): void {
	rmSync(file(sid, dir), { force: true });
	clearDirectHeartbeat(sid, dir);
}
