// 子代理现在在做什么：从它的会话文件读最近一步。
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Step {
	what: string; // 最近一次工具调用的意图（模型自己写的一句话），没有就是工具名；这一轮已经结束时为空
	since: number; // 这一步开始的时间
	ended: boolean; // 最近一条是不带工具调用的回复：这一轮已经写完
}

const TAIL_BYTES = 256 * 1024;

// 读会话文件的末尾，找最近在做的那一步。读不到返回 undefined。
// sinceOffset：可选字节偏移，只看该偏移之后新追加的内容（用于按当前回合划界，避免上轮中断遗留的工具调用泄露到新回合）
export function lastStep(file: string, opts?: { sinceOffset?: number }): Step | undefined {
	const sinceOffset = Math.max(0, opts?.sinceOffset ?? 0);
	let tail: string;
	try {
		const fd = openSync(file, "r");
		try {
			const size = fstatSync(fd).size;
			if (sinceOffset >= size) return undefined;
			const start = Math.max(sinceOffset, size - TAIL_BYTES);
			const buf = Buffer.alloc(size - start);
			readSync(fd, buf, 0, buf.length, start);
			tail = buf.toString("utf8");
		} finally {
			closeSync(fd);
		}
	} catch {
		return undefined;
	}
	const lines = tail.split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		if (!lines[i].includes('"assistant"')) continue;
		let entry: { type?: string; timestamp?: string; message?: { role?: string; content?: Array<{ type?: string; name?: string; arguments?: { i?: unknown } }> } };
		try {
			entry = JSON.parse(lines[i]);
		} catch {
			continue; // 末尾截出来的半行
		}
		if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
		const since = Date.parse(entry.timestamp ?? "");
		if (Number.isNaN(since)) continue;
		const call = entry.message.content.filter(b => b.type === "toolCall").at(-1);
		if (!call) return { what: "", since, ended: true };
		return { what: typeof call.arguments?.i === "string" && call.arguments.i ? call.arguments.i : (call.name ?? ""), since, ended: false };
	}
	return undefined;
}

// ---------- 被压着的交回：每个主会话一个目录，每个子代理一个文件，里面是还没送达的几条 ----------


