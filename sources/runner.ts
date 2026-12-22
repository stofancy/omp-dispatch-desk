// 后台叫醒（常驻服务的一部分）：交给后台的直连会话（/任务 后台，见 src/background.ts），有事时用 omp 的 RPC 模式续上它跑一轮，跑完关掉。
// 叫不叫、什么时候叫由这里定：用户答了它的提问、到了要马上看的外部消息、等别人的事项到了催办日期。
// 会话被占着（用户 omp -r 开着它，或上一轮还没结束）就不叫；同一时刻最多跑 max_running 轮；当天花费到了 daily_usd 就停，健康文件里报出来。
// 每轮最后的回复记成任务汇报（插件和看板照常把汇报推给用户），花费和结果记进任务表。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { MAX_ROLLBACKS, type Registration, WAKE_MARKER, attemptEvidence, backgroundConfig, claimKey, cutover, isDispatched, ownerTranscript, readRegistrations, registrationOf, writeCutover, recordCost, removeRegistration, sessionIdOf, spentToday, wakeReasons, waitingEntries, writeRegistration } from "../src/background";
import { boundTask, directSessionOf, unbindTask } from "../src/binding";
import type { InboxFile } from "../src/excerpt";
import { HOME, INBOX_CLAIMED, INBOX_NEW } from "../src/paths";
import { interrupts, taskOfEvent } from "../src/routing";
import { readConfig } from "../src/setup";
import { type Ev, GENERAL, append, isDone, logError, openTasks, readTable, withTableLock } from "../src/table";
import { workMessage } from "../src/work";
import { fileInbox } from "../src/views";
import { writeHealth } from "./config";

const TICK_S = 30;
const TURN_TIMEOUT_MS = Number(process.env.DISPATCH_DESK_TURN_TIMEOUT_MS ?? 60 * 60_000); // 一轮最长一小时：到了先 abort，再不退就结束进程
const CONTROL_MS = Number(process.env.DISPATCH_DESK_CONTROL_MS ?? 1000); // 一轮在跑时，多久查一次要不要收回/提前队列里的决定
const RECOVER_GRACE_MS = Number(process.env.DISPATCH_DESK_RECOVER_GRACE_MS ?? 60_000); // 决定进入提交后多久还没动静、会话又没人占着，才当作中断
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
		return !held || held.includes(id) || (Array.isArray(field(out, "unknown")) && (field(out, "unknown") as unknown[]).includes(id));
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
		append({ sid, kind: "inbox", line: task, source: ev.source, who: ev.who, where: ev.where, link: ev.link, urgent: !!ev.urgent, ...(interrupts(ev) ? { wake: true } : {}), filed: true });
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
// （DISPATCH_DESK_BACKGROUND，见 src/index.ts）。等 /任务 跑完（它的 prompt_result，不是只说收到了的 response），
// 核对登记里的会话确实绑着这个任务才发叫醒消息；
// 前台抢先直连了，/任务 会被拒，登记里没有会话，就不发、退出，前台仍是唯一负责的会话
export interface RpcReply { success: boolean; data?: unknown; error?: string }
export type Rpc = (cmd: Record<string, unknown>) => Promise<RpcReply>;
export function runTurn(r: Registration, message: string, timeoutMs = TURN_TIMEOUT_MS, poll?: (rpc: Rpc, session: string) => Promise<void>): Promise<TurnResult> {
	const { promise, resolve } = Promise.withResolvers<TurnResult>();
	const fresh = !r.session;
	const env = { ...process.env, DISPATCH_DESK_HOME: HOME, DISPATCH_DESK_RPC: "1", ...(fresh ? { DISPATCH_DESK_BACKGROUND: r.task } : {}) };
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
	const calls = new Map<string, (r: RpcReply) => void>();
	let seq = 0;
	const rpc: Rpc = cmd =>
		new Promise(res => {
			const id = `ctl-${++seq}`;
			const t = setTimeout(() => {
				calls.delete(id);
				res({ success: false, error: "rpc timeout" });
			}, 10_000);
			calls.set(id, rep => {
				clearTimeout(t);
				res(rep);
			});
			send({ id, ...cmd });
		});
	let poller: ReturnType<typeof setInterval> | undefined;
	let polling = false;
	const startPolling = () => {
		if (!poll || poller) return;
		poller = setInterval(() => {
			const file = session ?? r.session;
			if (polling || !file) return;
			polling = true;
			poll(rpc, file).catch(err => logError(`background control ${r.task}`, err)).finally(() => (polling = false));
		}, CONTROL_MS);
	};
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
		const callId = String(field(f, "id") ?? "");
		if (type === "response" && calls.has(callId)) {
			const done = calls.get(callId);
			calls.delete(callId);
			done?.({ success: field(f, "success") === true, data: field(f, "data"), ...(field(f, "error") ? { error: String(field(f, "error")) } : {}) });
			return;
		}
		if (type === "ready") send(fresh ? { id: "bind", type: "prompt", message: `/任务 ${r.task}` } : { id: "wake", type: "prompt", message });
		else if (type === "response" && field(f, "id") === "bind" && field(f, "success") === false) {
			status = "error";
			error = String(field(f, "error") ?? "/任务 refused").slice(0, 300);
			close();
		} else if (type === "prompt_result" && field(f, "id") === "bind") {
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
		} else if (type === "response" && field(f, "id") === "wake" && field(f, "success") === true) {
			admitted = true;
			startPolling();
		}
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
		clearInterval(poller);
		for (const done of calls.values()) done({ success: false, error: "omp exited" });
		calls.clear();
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

// 写回登记：以磁盘上现在的为准（新开的会话直连时插件写了会话文件），去掉一轮之内的临时字段
const saveRegistration = (r: Registration, patch: Partial<Registration>, drop: Array<keyof Registration> = []) => {
	const next: Registration = { ...(registrationOf(r.task) ?? r), ...patch };
	for (const k of ["inflight", "wakeClaims", ...drop] as Array<keyof Registration>) delete next[k];
	writeRegistration(next);
};
// 会话文件还没落盘（omp 等到第一条 assistant 消息才写）：这个会话什么都没做过，解绑、清掉，下次新开一个
function forgetSession(r: Registration, why: string): void {
	const sid = basename(r.session, ".jsonl");
	if (boundTask(sid) === r.task) unbindTask(sid);
	saveRegistration(r, { session: "" });
	append({ sid, kind: "background_session_lost", line: r.task, session: r.session, reason: why });
}

async function wake(r: Registration, reasons: string[], chased: Record<string, string>, claims: string[]): Promise<void> {
	const started = Date.now();
	const sid = basename(r.session, ".jsonl");
	// 迁过来的任务第一次叫醒：原因前面加一句交接
	if (r.from && !r.lastWake) {
		const transcript = ownerTranscript(r.from)?.path;
		reasons = [`这个任务原来由调度会话派出的子代理 ${r.from} 负责，从这一轮起由本会话负责${transcript ? `；它的会话记录在 ${transcript}（JSONL，只作参考）` : ""}`, ...reasons];
	}
	const message = `${WAKE_MARKER}（${new Date(started).toLocaleString("sv-SE").slice(0, 16)}）。原因：\n${reasons.map(x => `- ${x}`).join("\n")}`;
	append({ sid, kind: "background_wake", line: r.task, reasons });
	writeRegistration({ ...(registrationOf(r.task) ?? r), inflight: new Date(started).toISOString(), wakeClaims: claims });
	const res = await runTurn(r, message, TURN_TIMEOUT_MS, (rpc, session) => applyControls(r.task, basename(session, ".jsonl"), rpc));
	recordCost(r.task, res.usd);
	const now = registrationOf(r.task) ?? r;
	const session = now.session || res.session || "";
	const nothingRan = res.admitted && session && !existsSync(session); // 送进去了，但一条 assistant 消息都没落盘
	if (!res.admitted || nothingRan) {
		// 叫醒消息没送进去，或送进去了什么都没做：原因都还没处理，lastWake 不动，退避后再叫
		const failures = (r.failures ?? 0) + 1;
		saveRegistration(r, { failures, retryAt: new Date(Date.now() + RETRY_MS(failures)).toISOString() });
		if (nothingRan) forgetSession({ ...now, session }, "会话文件没落盘");
		failed.set(r.task, `${r.task}：后台没能续上会话（${res.error ?? res.status}），${Math.round(RETRY_MS(failures) / 60_000)} 分钟后再试`);
		append({ sid, kind: "background_turn", line: r.task, status: "not_started", usd: Math.round(res.usd * 10000) / 10000, ...(res.error ? { error: res.error } : {}) });
		return;
	}
	// 送进去了：这些原因算交给了这一轮。结果不明（超时、中途退出、出错）也不重放，可能已经做了外部动作，报出来让人核对
	// 叫醒时等着领取的决定，这一轮结束还在等：会话没领，不再自动重叫，报出来
	const left = new Set(waitingEntries(readTable(), r.task).map(claimKey));
	const unclaimed = claims.filter(c => left.has(c));
	saveRegistration(r, { session, lastWake: new Date(started).toISOString(), chased, ...(unclaimed.length ? { unclaimed: [...new Set([...(registrationOf(r.task)?.unclaimed ?? []), ...unclaimed])] } : {}) }, ["failures", "retryAt", "start"]);
	if (unclaimed.length) {
		append({ sid, kind: "background_unclaimed", line: r.task, keys: unclaimed.map(c => c.split("@")[0]), status: res.status });
		tickProblems = [...tickProblems, unclaimedProblem(r.task, unclaimed.length)];
	}
	if (!r.lastWake) append({ sid: basename(session, ".jsonl"), kind: "background_session", line: r.task, session, ...(r.from ? { from: r.from } : {}) });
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

const unclaimedProblem = (task: string, n: number) => `${task}：后台叫醒过了，会话也正常让出，但还有 ${n} 条决定没被领取，不会自动重叫；先看会话再决定`;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const controlOf = (u: Ev): string => (typeof u.control === "string" ? u.control : str(field(u.control, "action")));
const queueOf = (u: Ev): "steering" | "followUp" | undefined => (u.dispatch === "followUp" ? "followUp" : u.dispatch === "steer" ? "steering" : undefined);

// 本进程自己续上的会话（RPC 子进程）里排着的决定消息：按表里记的 control 收回或提前。
// 只认精确的那条消息（workMessage，带尝试号，唯一）；omp 说已不在队列里（已被模型读走）就不动，也不用 steer 等补发。
// 处理完写 work_control control:null 清掉指令；收回成功记 work withdrawn
export async function applyControls(task: string, sid: string, rpc: Rpc): Promise<void> {
	for (const u of readTable().undelivered.get(task) ?? []) {
		const action = controlOf(u);
		const attempt = str(u.attempt);
		if (!isDispatched(u) || !action || u.owner !== sid || !attempt) continue;
		const key = str(u.key);
		const clear = (result: string) => append({ sid, kind: "work_control", line: task, key, attempt, control: null, result });
		if (u.status === "submitting") continue; // 还没排进队列，下一拍再看
		if (u.status !== "queued") {
			clear("not_queued"); // 已被模型接手，来不及了
			continue;
		}
		const queue = queueOf(u);
		if (action === "withdraw") {
			if (!queue) {
				clear("unsupported");
				continue;
			}
			const rep = await rpc({ type: "remove_queued_message", message: workMessage(u), queue });
			if (!rep.success) continue; // 没成功就保留指令，下一拍再试；不降级成别的做法
			if (field(rep.data, "removed") === true) append({ sid, kind: "work", line: task, key, attempt, status: "withdrawn" });
			clear(field(rep.data, "removed") === true ? "removed" : "already_delivered");
		} else if (action === "promote") {
			if (u.dispatch !== "followUp") {
				clear("not_applicable");
				continue;
			}
			const rep = await rpc({ type: "promote_queued_message", message: workMessage(u) });
			if (!rep.success) continue;
			clear(field(rep.data, "promoted") === true ? "promoted" : "already_delivered");
		} else clear("unknown_action");
	}
}

// 提交到一半的决定（submitting/queued/running）而 owner 会话已经没人占着（租约查得到没有）：
// 会话记录里有 [desk:<尝试号>]＝消息已进过会话，不重发，记 unresolved 让人核对；
// 确认没有（会话文件在、没有这条，或登记里的新会话文件根本没落盘）＝消息只在内存队列里，随进程丢了，退回 waiting 重新领取（尝试号不复用）；
// 找不到 owner 会话的记录、或 running 却没有证据：不明，记 unresolved。有未处理的 withdraw 指令且确认没送进去的，直接撤回。查租约失败按占着处理
export function recoverWork(l: ReturnType<typeof readTable>, problems: string[]): void {
	const leases = new Map<string, boolean>();
	for (const [task, list] of l.undelivered) {
		for (const u of list) {
			if (!isDispatched(u)) continue;
			const key = str(u.key);
			if (u.status === "unresolved" || u.status === "failed") {
				problems.push(`${task}：决定 ${key} ${u.status === "failed" ? "没送成" : "送出后结果不明"}${u.error ? `（${String(u.error).slice(0, 120)}）` : ""}，等人核对`);
				continue;
			}
			if (u.status !== "submitting" && u.status !== "queued" && u.status !== "running") continue;
			const owner = str(u.owner);
			const attempt = str(u.attempt);
			if (!owner || !attempt) continue;
			if (Date.now() - Date.parse(String(u.attemptAt ?? u.ts)) < RECOVER_GRACE_MS) continue;
			if (running.has(task) && basename(registrationOf(task)?.session ?? "", ".jsonl") === owner) continue;
			let held = leases.get(owner);
			if (held === undefined) {
				held = leaseHeld(owner);
				leases.set(owner, held);
			}
			if (held) continue;
			const hint = registrationOf(task)?.session;
			const evidence = attemptEvidence(owner, attempt, hint);
			const control = controlOf(u);
			const write = (status: string, error: string) =>
				withTableLock(() => {
					const cur = readTable().undelivered.get(task)?.find(x => x.key === key && x.dispatch !== undefined);
					if (cur?.status !== u.status || cur.attempt !== attempt) return; // 这期间有人动过
					append({ sid: owner, kind: "work", line: task, key, attempt, status, error });
					if (control) append({ sid: owner, kind: "work_control", line: task, key, attempt, control: null, result: status });
				});
			if (evidence === "absent" && u.status !== "running") {
				if (control === "withdraw") write("withdrawn", "owner 会话中断，消息没送进会话，按撤回处理");
				else {
					write("waiting", "owner 会话中断，消息没送进会话，退回重新领取");
					const reg = registrationOf(task);
					const ck = claimKey(u);
					if (reg) writeRegistration({ ...reg, rollbacks: { ...reg.rollbacks, [ck]: (reg.rollbacks?.[ck] ?? 0) + 1 } });
					if ((reg?.rollbacks?.[ck] ?? 0) + 1 >= MAX_ROLLBACKS) problems.push(`${task}：决定 ${key} 反复提交中断，不再自动叫醒`);
				}
			} else write("unresolved", evidence === "found" ? `会话记录里已有 ${attempt} 的消息，不重发；处理结果不明` : `没法确认 ${attempt} 送没送进会话（${evidence === "unknown" ? "找不到会话记录" : "已在运行却没有记录"}）`);
		}
	}
}

export function tick(): void {
	const cfg = backgroundConfig(readConfig().background);
	const problems: string[] = [];
	const spent = spentToday();
	const capped = spent >= cfg.daily_usd;
	if (capped) problems.push(`今天后台已花 $${spent.toFixed(2)}，到了上限 $${cfg.daily_usd}，不再叫醒（config.json 的 background.daily_usd）`);
	adopt(problems);
	let l = readTable();
	recoverWork(l, problems);
	l = readTable();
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
			// 常驻服务自己新开、还没跑成过一轮的会话：文件没落盘就是什么都没做过，解绑重开。
			// 跑过的、或用户交给后台的前台会话，文件不见了只报出来，不替用户换会话
			if (!r.lastWake && (r.start || r.from) && !leaseHeld(r.session)) forgetSession(r, "会话文件没落盘");
			else problems.push(`${r.task}：会话文件不在了（${r.session}）`);
			continue;
		}
		if (r.inflight && !r.session) {
			// 上一轮还没直连上常驻服务就没了：任务消息只在直连核实之后才发，什么都没做过
			saveRegistration(r, {});
			continue;
		}
		if (r.inflight) {
			// 上一轮跑到一半常驻服务没了：结果不明，那一轮的原因算交出去了，不重放
			const left = new Set(waitingEntries(l, r.task).map(claimKey));
			const lost = (r.wakeClaims ?? []).filter(c => left.has(c));
			saveRegistration(r, { lastWake: r.inflight, ...(lost.length ? { unclaimed: [...new Set([...(r.unclaimed ?? []), ...lost])] } : {}) }, ["failures", "retryAt", "start"]);
			failed.set(r.task, `${r.task}：上一轮后台在跑时常驻服务中断了，结果不明，不会自动重跑；先看会话 omp -r ${sessionIdOf(r.session)} 再决定`);
			append({ sid, kind: "background_turn", line: r.task, status: "interrupted", usd: 0 });
			continue;
		}
		// 没领取的记录：已经不在等了的清掉；还在等的每拍都报出来（重启后也在）
		const stillWaiting = new Set(waitingEntries(l, r.task).map(claimKey));
		const unclaimed = (r.unclaimed ?? []).filter(c => stillWaiting.has(c));
		if (unclaimed.length !== (r.unclaimed ?? []).length) saveRegistration(r, unclaimed.length ? { unclaimed } : {}, unclaimed.length ? [] : ["unclaimed"]);
		if (unclaimed.length) problems.push(unclaimedProblem(r.task, unclaimed.length));
		if ((r.retryAt && Date.parse(r.retryAt) > Date.now()) || (r.session && leaseHeld(r.session))) continue;
		claimInbox(r.task, sid);
		l = readTable();
		const w = wakeReasons(l, r);
		if (!w.reasons.length || capped || running.size >= cfg.max_running) continue;
		running.set(
			r.task,
			wake(r, w.reasons, w.chased, w.claims)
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

// 原来由调度会话派出的子代理负责的任务（接管那一刻记下的名单，见 cutover）：有了叫醒原因就登记一个新的后台会话来接手。
// 新会话收到的第一条消息写明原来是谁负责、它的会话记录在哪，任务卡照常带上已定的事和收件箱。
// 原子代理的会话记录最近一小时还在变：它可能还活在没重启的调度会话里（旧插件照旧给它转话），先不接手，免得同一个任务两边一起做
const LIVE_OWNER_MS = 60 * 60_000;
export function adopt(problems: string[] = []): void {
	let l = readTable();
	const registered = new Set(readRegistrations().map(r => r.task));
	const cut = cutover(() => openTasks(l).filter(t => t.name !== GENERAL && t.agent && !registered.has(t.name) && !directSessionOf(t.name)).map(t => t.name));
	const cfg = backgroundConfig(readConfig().background);
	const left: string[] = [];
	for (const name of cut.tasks) {
		const t = l.tasks.get(name);
		if (!t || isDone(t.status) || !t.agent || registered.has(name) || directSessionOf(name)) continue; // 关了、已有会话负责：划掉
		left.push(name);
		const seen = ownerTranscript(t.agent);
		if (seen && Date.now() - seen.at < LIVE_OWNER_MS) {
			problems.push(`${name}：原来的子代理 ${t.agent} 一小时内还在动，先不接手（重启调度会话后它就停了）`);
			continue;
		}
		claimInbox(name, "");
		l = readTable();
		const probe: Registration = { task: name, session: "", cwd: cfg.cwd, since: cut.at, from: t.agent };
		if (!wakeReasons(l, probe).reasons.length) continue;
		writeRegistration(probe);
		left.pop();
		append({ sid: "", kind: "background_adopt", line: name, from: t.agent });
	}
	if (left.length !== cut.tasks.length) writeCutover({ ...cut, tasks: left });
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
