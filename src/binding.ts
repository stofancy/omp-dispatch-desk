// 顶层直连任务：一个普通会话用 /任务 <任务名> 绑定到任务表里的一个任务，之后本会话就是这个任务的负责人，
// 绑定在 state/bindings/ 下按会话各存一份，omp -r / omp -c 续上时仍然有效。
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TASK_BINDINGS } from "./paths";
import { writeAtomic } from "./table";

const file = (sid: string, dir: string) => join(dir, `${encodeURIComponent(sid)}.txt`);

export function boundTask(sid: string | undefined, dir: string = TASK_BINDINGS): string | undefined {
	if (!sid) return undefined;
	try {
		return readFileSync(file(sid, dir), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

export function bindTask(sid: string, task: string, dir: string = TASK_BINDINGS): void {
	writeAtomic(file(sid, dir), `${task}\n`);
}

export function unbindTask(sid: string, dir: string = TASK_BINDINGS): void {
	rmSync(file(sid, dir), { force: true });
}
