// 后台叫醒（常驻服务的一部分）：交给后台的直连会话（/任务 后台，见 src/background.ts），有事时用 omp 的 RPC 模式续上它跑一轮，跑完关掉。
// 叫不叫、什么时候叫由这里定：用户答了它的提问、到了要马上看的外部消息、等别人的事项到了催办日期。
// 会话被占着（用户 omp -r 开着它，或上一轮还没结束）就不叫；同一时刻最多跑 max_running 轮；当天花费到了 daily_usd 就停，健康文件里报出来。
// 每轮最后的回复记成任务汇报（插件和看板照常把汇报推给用户），花费和结果记进任务表。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { type Registration, backgroundConfig, readRegistrations, recordCost, removeRegistration, sessionIdOf, spentToday, wakeReasons, writeRegistration } from "../src/background";
import { unbindTask } from "../src/binding";
import type { InboxFile } from "../src/excerpt";
import { HOME, INBOX_CLAIMED, INBOX_NEW } from "../src/paths";
import { interrupts, taskOfEvent } from "../src/routing";
import { readConfig } from "../src/setup";
import { append, isDone, logError, readTable } from "../src/table";
import { fileInbox } from "../src/views";
import { writeHealth } from "./config";

const TICK_S = 30;
const TURN_TIMEOUT_MS = Number(process.env.DISPATCH_DESK_TURN_TIMEOUT_MS ?? 60 * 60_000); // 一轮最长一小时：到了先 abort，再不退就结束进程
const omp = () => process.env.DISPATCH_DESK_OMP ?? "omp";
const running = new Map<string, Promise<void>>(); // 任务 → 正在跑的那一轮
// 正在跑的轮次都结束（测试和退出时用）
export const idle = () => Promise.all(running.values()).then(() => undefined);

export interface TurnResult {
	status: string; // completed / aborted / error / timeout / exited
	usd: number;
	reply: string;
	error?: string;
}

// 用户 omp -r 开着这个会话，或者别的进程在写它：omp 的租约查得到。查不了按占着处理，宁可晚叫
export function leaseHeld(session: string): boolean {
	const id = sessionIdOf(session);
	const r = spawnSync(omp(), ["session", "lease", "--json", "--", id], { encoding: "utf8", timeout: 20_000 });
	try {
		const out: unknown = JSON.parse(r.stdout);
		const held = out && typeof out === "object" && "held" in out && Array.isArray(out.held) ? out.held : undefined;
		return !held || held.includes(id);
	} catch {
		return true;
	}
}

// 本任务刚到 inbox/new 的消息（叫醒级别的和没分拣的都在这里）：认领、记进任务收件箱和任务表，和直连会话自己认领的做法一样
export function claimInbox(task: string, sid: string): void {
	if (!existsSync(INBOX_NEW)) return;
	const l = readTable();
	for (const f of readdirSync(INBOX_NEW).filter(n => n.endsWith(".json")).sort()) {
		let ev: InboxFile;
		try {
			ev = JSON.parse(readFileSync(join(INBOX_NEW, f), "utf8"));
			if (!ev || typeof ev !== "object" || taskOfEvent(l, ev).task !== task) continue;
			mkdirSync(INBOX_CLAIMED, { recursive: true });
			renameSync(join(INBOX_NEW, f), join(INBOX_CLAIMED, f)); // 只有一个进程能改名成功
		} catch {
			continue;
		}
		try {
			fileInbox(task, ev);
		} catch (err) {
			logError(`background inbox ${task}`, err);
			try {
				renameSync(join(INBOX_CLAIMED, f), join(INBOX_NEW, f));
			} catch {}
			continue;
		}
		append({ sid, kind: "inbox", line: task, source: ev.source, who: ev.who, where: ev.where, link: ev.link, urgent: interrupts(ev), filed: true });
	}
}

const field = (o: unknown, k: string): unknown => (o && typeof o === "object" && k in o ? Reflect.get(o, k) : undefined);
const textOf = (message: unknown): string => {
	const content = field(message, "content");
	if (!Array.isArray(content)) return "";
	return content.filter(c => field(c, "type") === "text").map(c => String(field(c, "text") ?? "")).join("").trim();
};

// 续上会话跑一轮：发一条说明叫醒原因的消息，等这一轮让出（prompt_result）且会话空闲（session_settled）后关掉 stdin，进程自己退出
export function runTurn(r: Registration, message: string, timeoutMs = TURN_TIMEOUT_MS): Promise<TurnResult> {
	const { promise, resolve } = Promise.withResolvers<TurnResult>();
	const child = spawn(omp(), ["--mode", "rpc", "--no-ui", "--resume", r.session], { cwd: r.cwd, env: { ...process.env, DISPATCH_DESK_HOME: HOME }, stdio: ["pipe", "pipe", "pipe"] });
	child.stderr.resume(); // 不进日志：可能有认证诊断
	child.stdin.on("error", () => {});
	let usd = 0;
	let reply = "";
	let status = "exited";
	let error: string | undefined;
	let yielded = false;
	const close = () => child.stdin.end();
	const timer = setTimeout(() => {
		status = "timeout";
		child.stdin.write(`${JSON.stringify({ type: "abort" })}\n`);
		close();
		setTimeout(() => child.kill("SIGTERM"), 30_000).unref();
	}, timeoutMs);
	createInterface({ input: child.stdout }).on("line", line => {
		let f: unknown;
		try {
			f = JSON.parse(line);
		} catch {
			return;
		}
		const type = field(f, "type");
		if (type === "ready") child.stdin.write(`${JSON.stringify({ id: "wake", type: "prompt", message })}\n`);
		else if (type === "message_end" && field(field(f, "message"), "role") === "assistant") {
			const m = field(f, "message");
			const cost = Number(field(field(field(m, "usage"), "cost"), "total") ?? 0);
			if (Number.isFinite(cost)) usd += cost;
			const text = textOf(m);
			if (text) reply = text;
		} else if (type === "prompt_result" && field(f, "id") === "wake") {
			yielded = true;
			if (status !== "timeout") status = String(field(f, "status") ?? "completed");
			const e = field(f, "error");
			if (e) error = String(field(e, "message") ?? e).slice(0, 300);
			if (field(f, "sessionSettled") === true) close();
		} else if (type === "session_settled" && yielded) close();
		else if (type === "response" && field(f, "id") === "wake" && field(f, "success") === false) {
			status = "error";
			error = String(field(f, "error") ?? "prompt refused").slice(0, 300);
			close();
		}
	});
	child.on("error", err => {
		status = "error";
		error = String(err.message);
	});
	child.on("close", code => {
		clearTimeout(timer);
		if (!yielded && status === "exited" && code) error ??= `omp exited ${code}`;
		resolve({ status, usd, reply, ...(error ? { error } : {}) });
	});
	return promise;
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

async function wake(r: Registration, reasons: string[], chased: Record<string, string>): Promise<void> {
	const started = Date.now();
	writeRegistration({ ...r, lastWake: new Date(started).toISOString(), chased });
	const sid = basename(r.session, ".jsonl");
	const message = `[调度台] 后台叫醒（${new Date(started).toLocaleString("sv-SE").slice(0, 16)}）。原因：\n${reasons.map(x => `- ${x}`).join("\n")}`;
	append({ sid, kind: "background_wake", line: r.task, reasons });
	const res = await runTurn(r, message);
	recordCost(r.task, res.usd);
	if (res.reply) {
		const rel = join("lines", r.task.replace(/[\\/:*?"<>|\s]+/g, "_"), "reports", `background-${stamp(started)}.md`);
		mkdirSync(join(HOME, rel, ".."), { recursive: true });
		writeFileSync(join(HOME, rel), `${res.reply}\n\n---\n后台一轮（${new Date(started).toLocaleString("sv-SE").slice(0, 16)}）。叫醒原因：\n${reasons.map(x => `- ${x}`).join("\n")}\n`);
		append({ sid, kind: "task", line: r.task, report: rel });
	}
	append({ sid, kind: "background_turn", line: r.task, status: res.status, usd: Math.round(res.usd * 10000) / 10000, ...(res.error ? { error: res.error } : {}) });
}

export function tick(): void {
	const cfg = backgroundConfig(readConfig().background);
	const problems: string[] = [];
	const spent = spentToday();
	const capped = spent >= cfg.daily_usd;
	if (capped) problems.push(`今天后台已花 $${spent.toFixed(2)}，到了上限 $${cfg.daily_usd}，不再叫醒（config.json 的 background.daily_usd）`);
	let l = readTable();
	for (const r of readRegistrations()) {
		const t = l.tasks.get(r.task);
		const sid = basename(r.session, ".jsonl");
		if (!t || isDone(t.status)) {
			// 任务关了：后台不再管它，解绑会话
			removeRegistration(r.task);
			unbindTask(sid);
			append({ sid, kind: "background_off", line: r.task, reason: t ? `任务已记成「${t.status}」` : "任务表里没有这个任务" });
			continue;
		}
		if (!existsSync(r.session)) {
			problems.push(`${r.task}：会话文件不在了（${r.session}）`);
			continue;
		}
		if (running.has(r.task) || leaseHeld(r.session)) continue;
		claimInbox(r.task, sid);
		l = readTable();
		const w = wakeReasons(l, r);
		if (!w.reasons.length || capped || running.size >= cfg.max_running) continue;
		running.set(
			r.task,
			wake(r, w.reasons, w.chased)
				.catch(err => logError(`background ${r.task}`, err))
				.finally(() => running.delete(r.task)),
		);
	}
	writeHealth("background", "后台任务", TICK_S * 4, problems.length ? problems.join("；") : undefined);
}

export function runBackground(): void {
	const safe = () => {
		try {
			tick();
		} catch (err) {
			logError("background tick", err);
		}
	};
	safe();
	setInterval(safe, TICK_S * 1000);
}
