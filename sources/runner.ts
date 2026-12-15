// 后台叫醒（常驻服务的一部分）：交给后台的直连会话（/任务 后台，见 src/background.ts），有事时用 omp 的 RPC 模式续上它跑一轮，跑完关掉。
// 叫不叫、什么时候叫由这里定：用户答了它的提问、到了要马上看的外部消息、等别人的事项到了催办日期。
// 会话被占着（用户 omp -r 开着它，或上一轮还没结束）就不叫；同一时刻最多跑 max_running 轮；当天花费到了 daily_usd 就停，健康文件里报出来。
// 每轮最后的回复记成任务汇报（插件和看板照常把汇报推给用户），花费和结果记进任务表。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { type Registration, backgroundConfig, cutover, ownerTranscript, readRegistrations, registrationOf, recordCost, removeRegistration, sessionIdOf, spentToday, wakeReasons, writeRegistration } from "../src/background";
import { boundTask, directSessionOf, unbindTask } from "../src/binding";
import type { InboxFile } from "../src/excerpt";
import { HOME, INBOX_CLAIMED, INBOX_NEW } from "../src/paths";
import { interrupts, taskOfEvent } from "../src/routing";
import { readConfig } from "../src/setup";
import { GENERAL, append, isDone, logError, openTasks, readTable } from "../src/table";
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
	admitted: boolean; // omp 收下了叫醒消息：之后的结果不论好坏都不重放，没收下的下一拍退避后再叫
	usd: number;
	reply: string; // 最后一条 assistant 消息的文字（以工具调用结尾的就是空的）
	session?: string; // 新开的会话：插件直连时写回登记的会话文件
	error?: string;
}
// 没能把叫醒消息送进去（omp 起不来、ready 前退出、prompt 被拒）：退避后再叫，原因留着。5 分钟起翻倍，最多一小时
const RETRY_MS = (failures: number) => Math.min(5 * 60_000 * 2 ** Math.max(0, failures - 1), 60 * 60_000);
const failed = new Map<string, string>(); // 任务 → 上一轮出的问题；下一轮正常完成前一直报在健康文件里
let tickProblems: string[] = []; // 上一拍发现的问题（花费到顶、会话文件不在）
const health = () => {
	const all = [...tickProblems, ...failed.values()];
	writeHealth("background", "后台任务", TICK_S * 4, all.length ? all.join("；") : undefined);
};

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

// 续上会话跑一轮：发一条说明叫醒原因的消息，等这一轮让出（prompt_result）且会话空闲（session_settled）后关掉 stdin，进程自己退出。
// 让出了但没等到空闲进程就没了：不算正常完成（unsettled）。
// 还没有会话（新任务、刚迁过来的）：新开一个，先用 /任务 直连这个任务。插件在直连成功的那一刻把会话文件写回后台登记
// （DISPATCH_DESK_BACKGROUND，见 src/index.ts），这里核对登记里的会话确实绑着这个任务才发叫醒消息；
// 前台抢先直连了，/任务 会被拒，登记里没有会话，就不发、退出，前台仍是唯一负责的会话
export function runTurn(r: Registration, message: string, timeoutMs = TURN_TIMEOUT_MS): Promise<TurnResult> {
	const { promise, resolve } = Promise.withResolvers<TurnResult>();
	const fresh = !r.session;
	const env = { ...process.env, DISPATCH_DESK_HOME: HOME, ...(fresh ? { DISPATCH_DESK_BACKGROUND: r.task } : {}) };
	const child = spawn(omp(), ["--mode", "rpc", "--no-ui", ...(fresh ? [] : ["--resume", r.session])], { cwd: r.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
	let session: string | undefined;
	child.stderr.resume(); // 不进日志：可能有认证诊断
	child.stdin.on("error", () => {});
	let usd = 0;
	let reply = "";
	let status = "exited";
	let error: string | undefined;
	let yielded = false;
	let settled = false;
	let admitted = false;
	const send = (o: object) => child.stdin.write(`${JSON.stringify(o)}\n`);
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
		if (type === "ready") send(fresh ? { id: "bind", type: "prompt", message: `/任务 ${r.task}` } : { id: "wake", type: "prompt", message });
		else if (type === "response" && field(f, "id") === "bind") {
			const file = registrationOf(r.task)?.session;
			if (file && boundTask(basename(file, ".jsonl")) === r.task) {
				session = file;
				send({ id: "wake", type: "prompt", message });
			} else {
				status = "error";
				error = "新会话没能直连这个任务（可能已由别的会话直连）";
				close();
			}
		} else if (type === "message_end" && field(field(f, "message"), "role") === "assistant") {
			const m = field(f, "message");
			const cost = Number(field(field(field(m, "usage"), "cost"), "total") ?? 0);
			if (Number.isFinite(cost)) usd += cost;
			reply = textOf(m);
		} else if (type === "response" && field(f, "id") === "wake" && field(f, "success") === true) admitted = true;
		else if (type === "prompt_result" && field(f, "id") === "wake") {
			yielded = true;
			admitted = true;
			if (status !== "timeout") status = String(field(f, "status") ?? "completed");
			const e = field(f, "error");
			if (e) error = String(field(e, "message") ?? e).slice(0, 300);
			if (field(f, "sessionSettled") === true) {
				settled = true;
				close();
			}
		} else if (type === "session_settled" && yielded) {
			settled = true;
			close();
		}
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
		if (!yielded && status === "exited") error ??= `omp exited ${code}${admitted ? "" : " before taking the wake message"}`;
		if (yielded && !settled && status === "completed") {
			status = "unsettled";
			error ??= `omp exited ${code} before the session settled`;
		}
		resolve({ status, admitted, usd, reply, ...(session ? { session } : {}), ...(error ? { error } : {}) });
	});
	return promise;
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

async function wake(r: Registration, reasons: string[], chased: Record<string, string>): Promise<void> {
	const started = Date.now();
	const sid = basename(r.session, ".jsonl");
	// 迁过来的任务：原因前面加一句交接
	if (r.from && !r.session) {
		const transcript = ownerTranscript(r.from);
		reasons = [`这个任务原来由调度会话派出的子代理 ${r.from} 负责，从这一轮起由本会话负责${transcript ? `；它的会话记录在 ${transcript}（JSONL，只作参考）` : ""}`, ...reasons];
	}
	const message = `[调度台] 后台叫醒（${new Date(started).toLocaleString("sv-SE").slice(0, 16)}）。原因：\n${reasons.map(x => `- ${x}`).join("\n")}`;
	append({ sid, kind: "background_wake", line: r.task, reasons });
	const res = await runTurn(r, message);
	recordCost(r.task, res.usd);
	if (!res.admitted) {
		// 叫醒消息没送进去：原因都还没处理，lastWake 不动，退避后再叫
		const failures = (r.failures ?? 0) + 1;
		// 新开的会话可能已经直连上、会话文件写回了登记：以登记里现在的为准
		writeRegistration({ ...(registrationOf(r.task) ?? r), failures, retryAt: new Date(Date.now() + RETRY_MS(failures)).toISOString() });
		failed.set(r.task, `${r.task}：后台没能续上会话（${res.error ?? res.status}），${Math.round(RETRY_MS(failures) / 60_000)} 分钟后再试`);
		append({ sid, kind: "background_turn", line: r.task, status: "not_started", usd: 0, ...(res.error ? { error: res.error } : {}) });
		return;
	}
	// 送进去了：这些原因算交给了这一轮。结果不明（超时、中途退出、出错）也不重放，可能已经做了外部动作，报出来让人核对
	const { failures: _f, retryAt: _r, start: _s, ...rest } = r;
	const session = r.session || res.session || "";
	writeRegistration({ ...rest, session, lastWake: new Date(started).toISOString(), chased });
	if (!r.session) append({ sid: basename(session, ".jsonl"), kind: "background_session", line: r.task, session, ...(r.from ? { from: r.from } : {}) });
	if (res.status !== "completed") {
		failed.set(r.task, `${r.task}：后台一轮没有正常结束（${res.status}${res.error ? `：${res.error}` : ""}），不会自动重跑；先看会话 omp -r ${sessionIdOf(session)} 再决定`);
		append({ sid, kind: "background_turn", line: r.task, status: res.status, usd: Math.round(res.usd * 10000) / 10000, ...(res.error ? { error: res.error } : {}) });
		return;
	}
	failed.delete(r.task);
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
	adopt();
	let l = readTable();
	for (const r of readRegistrations()) {
		if (running.has(r.task)) continue; // 正在跑：结束时 wake 自己写回登记
		const t = l.tasks.get(r.task);
		const sid = basename(r.session, ".jsonl");
		if (!t || isDone(t.status)) {
			// 任务关了：后台不再管它，解绑会话
			removeRegistration(r.task);
			if (r.session) unbindTask(sid);
			append({ sid, kind: "background_off", line: r.task, reason: t ? `任务已记成「${t.status}」` : "任务表里没有这个任务" });
			continue;
		}
		if (!r.session && directSessionOf(r.task)) {
			// 还没开出后台会话，任务已经在别的会话直连：交给那个会话
			removeRegistration(r.task);
			append({ sid: "", kind: "background_off", line: r.task, reason: "任务已由别的会话直连" });
			continue;
		}
		if (r.session && !existsSync(r.session)) {
			problems.push(`${r.task}：会话文件不在了（${r.session}）`);
			continue;
		}
		if ((r.retryAt && Date.parse(r.retryAt) > Date.now()) || (r.session && leaseHeld(r.session))) continue;
		claimInbox(r.task, sid);
		l = readTable();
		const w = wakeReasons(l, r);
		if (!w.reasons.length || capped || running.size >= cfg.max_running) continue;
		running.set(
			r.task,
			wake(r, w.reasons, w.chased)
				.catch(err => logError(`background ${r.task}`, err))
				.finally(() => {
					running.delete(r.task);
					health();
				}),
		);
	}
	tickProblems = problems;
	health();
}

// 原来由调度会话派出的子代理负责、没有直连会话也没交给后台的任务：有了新原因（接管那一刻以后的）就登记一个新的后台会话来接手。
// 新会话收到的第一条消息写明原来是谁负责、它的会话记录在哪，任务卡照常带上已定的事和收件箱
export function adopt(): void {
	let l = readTable();
	const since = cutover();
	const registered = new Set(readRegistrations().map(r => r.task));
	const cfg = backgroundConfig(readConfig().background);
	for (const t of openTasks(l)) {
		if (t.name === GENERAL || !t.agent || registered.has(t.name) || directSessionOf(t.name)) continue;
		claimInbox(t.name, "");
		l = readTable();
		const probe: Registration = { task: t.name, session: "", cwd: cfg.cwd, since, from: t.agent };
		if (!wakeReasons(l, probe).reasons.length) continue;
		writeRegistration(probe);
		append({ sid: "", kind: "background_adopt", line: t.name, from: t.agent });
	}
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
