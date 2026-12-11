import { closeSync, fstatSync, openSync, readFileSync, type Stats } from "node:fs";
import { type Ev, isDone } from "./table";

export type Span = [number, number];
export type Turn = { ids: string[]; targets: Set<string>; tool: Span[]; wait: Span[]; startTs?: number };
export type SessionTiming = { turns: Turn[]; stalls: Map<string, number>; quota: Map<string, Span> };
const cache = new Map<string, { ino: number; birthtimeMs: number; mtimeMs: number; size: number; main: boolean; value: SessionTiming }>();

export function clearSessionTimingCache(): void {
	cache.clear();
}

export function timestampMs(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : undefined;
	if (typeof value !== "string") return;
	const ts = Date.parse(value);
	return Number.isFinite(ts) ? ts : undefined;
}

export function readSessionTiming(path: string, main: boolean): SessionTiming | undefined {
	let fd: number | undefined;
	let st: Stats;
	let raw: string;
	try {
		fd = openSync(path, "r");
		st = fstatSync(fd);
		if (!st.isFile()) return;
		const hit = cache.get(path);
		if (hit?.ino === st.ino && hit.birthtimeMs === st.birthtimeMs && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.main === main) return hit.value;
		raw = readFileSync(fd, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
	const value: SessionTiming = { turns: [], stalls: new Map(), quota: new Map() };
	const toolStarts = new Map<string, { at: number; turn: Turn; waits: boolean }>();
	let turn: Turn | undefined;
	let finished = false;
	let limited: { id: string; at: number } | undefined;
	for (const line of raw.split("\n")) {
		let e;
		try { e = JSON.parse(line); } catch { continue; }
		if (!e) continue;
		const at = timestampMs(e.timestamp);
		const m = e.message;
		if (m?.role === "user" && !m.steering || e.type === "custom_message" && e.customType?.startsWith("irc:incoming")) {
			turn = undefined;
			finished = false;
		}
		const assistant = e.type === "message" && m?.role === "assistant";
		const call = assistant ? m : e.type === "model_usage" ? e : undefined;
		if (call) {
			if (finished && assistant) { turn = undefined; finished = false; }
			if (!turn) value.turns.push(turn = { ids: [], targets: new Set(), tool: [], wait: [] });
			const messageTs = assistant ? timestampMs(m.timestamp) : undefined;
			const callTs = messageTs ?? at;
			if (callTs !== undefined) turn.startTs = Math.min(turn.startTs ?? callTs, callTs);
			if (main) {
				turn.ids.push(e.id);
				for (const block of call.content ?? []) if (block.type === "toolCall") addTargets(turn.targets, block.name, block.arguments);
			}
			if (call.ttft >= 300_000) value.stalls.set(e.id, Math.min(call.ttft, call.duration ?? 0));
			const completedAt = at ?? callTs;
			if (assistant && completedAt !== undefined) {
				if (call.stopReason === "error" && /\b429\b|rate_limit/i.test(call.errorMessage ?? "")) limited ??= { id: e.id, at: completedAt };
				else if (limited && !["error", "aborted"].includes(call.stopReason)) {
					const started = messageTs ?? completedAt - (call.duration ?? 0);
					if (started > limited.at) value.quota.set(limited.id, [limited.at, started]);
					limited = undefined;
				}
			}
			// Auxiliary calls after the reply stay with its turn until the next input.
			if (assistant && ["stop", "length", "aborted"].includes(call.stopReason)) finished = true;
		}
		if (at === undefined) continue;
		if (e.customType === "tool_execution_start" && turn && e.data?.toolCallId) {
			const name = e.data.toolName;
			toolStarts.set(e.data.toolCallId, { at, turn, waits: name === "wait" });
		} else if (m?.role === "toolResult") {
			const start = toolStarts.get(m.toolCallId);
			if (!start) continue;
			toolStarts.delete(m.toolCallId);
			if (at >= start.at) {
				(start.waits ? start.turn.wait : start.turn.tool).push([start.at, at]);
				start.turn.startTs = Math.min(start.turn.startTs ?? start.at, start.at);
			}
		}
	}
	const { ino, birthtimeMs, mtimeMs, size } = st;
	cache.set(path, { ino, birthtimeMs, mtimeMs, size, main, value });
	return value;
}

function addTargets(out: Set<string>, tool: string, args?: Record<string, unknown>) {
	if (!args) return;
	const scan = (s: string) => {
		for (const m of s.matchAll(/(agent:\/\/[\w.-]+)|--task(?:\s+|=)["']?([^\s"'`;]+)|\btasktable_task\s+["']?([^\s"'`;-]+)|"(?:task|line)"\s*:\s*"([^"\n]+)"/g)) out.add(m[1] ?? m[2] ?? m[3] ?? m[4]);
	};
	if (typeof args.task === "string" && tool.startsWith("tasktable_")) out.add(args.task);
	if (typeof args.path === "string") scan(args.path);
	if (typeof args.command === "string") scan(args.command);
	if (tool === "task" && Array.isArray(args.tasks)) for (const t of args.tasks) if (typeof t?.name === "string") out.add(t.name);
}

export function unionMs(spans: Span[]): number {
	let end = -Infinity, ms = 0;
	for (const [a, b] of spans.sort((a, b) => a[0] - b[0])) {
		if (b > end) { ms += Math.max(0, b - Math.max(a, end)); end = b; }
	}
	return ms;
}

export function overlaps(a: Span[], b: Span[]): Span[] {
	return a.flatMap(([start, end]) => b.flatMap(([x, y]): Span[] => x < end && y > start ? [[Math.max(x, start), Math.min(y, end)]] : []));
}

export function recordedWaits(events: Ev[], now: number) {
	const result = new Map<string, { user: Span[]; others: Span[]; beforeAsk: Span[] }>();
	const asks = new Map<number, { at: number; line: string }>();
	const items = new Map<string, { at: number; line: string; type: "beforeAsk" | "others" }>();
	const record = (r: { at: number; line: string }, type: "user" | "beforeAsk" | "others", end: number) => {
		if (end <= r.at) return;
		let entry = result.get(r.line);
		if (!entry) result.set(r.line, entry = { user: [], others: [], beforeAsk: [] });
		entry[type].push([r.at, end]);
	};
	for (const e of events) {
		const at = Date.parse(e.ts), n = Number(e.n);
		if (!Number.isFinite(at)) continue;
		if (e.kind === "ask" && e.line) {
			const key = `${e.line}\0${e.item}`, old = items.get(key);
			if (old?.type === "beforeAsk") { record(old, old.type, at); items.delete(key); }
			asks.set(n, { at, line: e.line });
		}
		else if (e.kind === "decision" || e.kind === "ask_close" || e.kind === "ask_move") {
			const old = asks.get(n);
			if (!old) continue;
			record(old, "user", at);
			asks.delete(n);
			if (e.kind === "ask_move" && e.line) asks.set(n, { at, line: e.line });
		} else if (e.kind === "item" && e.line && (e.state || e.status)) {
			const key = `${e.line}\0${e.id}`, state = String(e.state ?? e.status);
			const old = items.get(key);
			if (old) record(old, old.type, at);
			items.delete(key);
			// An approval starts when its question is posted, not when an agent records it needs one.
			if (state.startsWith("等别人")) items.set(key, { at, line: e.line, type: "others" });
			else if (state.startsWith("等你")) items.set(key, { at, line: e.line, type: "beforeAsk" });
		} else if (e.kind === "task" && isDone(String(e.status ?? ""))) {
			for (const [key, old] of items) if (old.line === e.line) { record(old, old.type, at); items.delete(key); }
		}
	}
	for (const r of asks.values()) record(r, "user", now);
	for (const r of items.values()) record(r, r.type, now);
	return result;
}
