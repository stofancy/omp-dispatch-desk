// 后台叫醒：用假 omp（RPC 协议的最小子集 + session lease）跑 tick，看叫不叫、叫醒后记了什么。每个用例一个独立数据目录
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 假 omp：session lease 看数据目录里有没有 held 文件；RPC 模式收到 prompt 就回一条带花费的回复，再报让出、空闲。收到的消息记进 prompts.log
const FAKE = `#!/usr/bin/env bun
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const home = process.env.DISPATCH_DESK_HOME;
const args = process.argv.slice(2);
if (args[0] === "session") {
	const id = args.at(-1);
	console.log(JSON.stringify({ held: existsSync(home + "/held") ? [id] : [], unknown: [] }));
	process.exit(0);
}
appendFileSync(home + "/argv.log", JSON.stringify({ args, cwd: process.cwd(), rpc: process.env.DISPATCH_DESK_RPC }) + "\\n");
const { rmSync } = await import("node:fs");
// fail-once：还没就绪就退出（只这一次）；die-mid：收下叫醒消息、说一句过程话后进程退出；
// die-silent：收下叫醒消息就退出，一条 assistant 消息都没有
if (existsSync(home + "/fail-once")) { rmSync(home + "/fail-once"); process.exit(1); }
const write = o => process.stdout.write(JSON.stringify(o) + "\\n");
// 像 omp 一样：新开的会话（没有 --resume）到第一条 assistant 消息才把会话文件写到磁盘
const out = o => {
	if (o.type === "message_end" && !args.includes("--resume")) {
		mkdirSync(home + "/sessions", { recursive: true });
		writeFileSync(home + "/sessions/new.jsonl", "{}\\n");
	}
	write(o);
};
out({ type: "ready" });
let heldId = null;
const finish = id => {
	out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "收尾" }], usage: { cost: { total: 0.01 } } } });
	out({ type: "prompt_result", id, status: "completed", agentInvoked: true, sessionSettled: false });
	out({ type: "session_settled" });
};
for await (const line of console) {
	const f = JSON.parse(line);
	// 新开的会话（没有 --resume）：会话文件在数据目录的 sessions/new.jsonl
	if (f.type === "get_state") {
		out({ type: "response", id: f.id, command: "get_state", success: true, data: { sessionFile: args.includes("--resume") ? args.at(-1) : home + "/sessions/new.jsonl" } });
		continue;
	}
	// 排队消息的收回/提前：control-miss 时回「已不在队列」；hold 模式下收到控制命令才让出这一轮
	if (f.type === "remove_queued_message" || f.type === "promote_queued_message") {
		appendFileSync(home + "/controls.log", JSON.stringify(f) + "\\n");
		const ok = !existsSync(home + "/control-miss");
		out({ type: "response", id: f.id, command: f.type, success: true, data: f.type === "remove_queued_message" ? { removed: ok } : { promoted: ok } });
		if (heldId) { finish(heldId); heldId = null; }
		continue;
	}
	if (f.type !== "prompt") continue;
	if (f.message.startsWith("/")) {
		appendFileSync(home + "/commands.log", f.message + "\\n");
		// 代替插件的 /任务：没被前台抢先（bind-refuse）就直连，并像插件那样把会话文件写回后台登记
		const task = f.message.replace(/^\\/任务 /, "");
		if (!existsSync(home + "/bind-refuse") && process.env.DISPATCH_DESK_BACKGROUND === task) {
			const { bindTask } = await import(process.env.DD_SRC + "/binding.ts");
			const bg = await import(process.env.DD_SRC + "/background.ts");
			const file = home + "/sessions/new.jsonl";
			bindTask("new", task);
			bg.writeRegistration({ ...bg.registrationOf(task), session: file });
		}
		out({ type: "response", id: f.id, command: "prompt", success: true, data: { agentInvoked: false } });
		out({ type: "prompt_result", id: f.id, status: "completed", agentInvoked: false, sessionSettled: true });
		continue;
	}
	appendFileSync(home + "/prompts.log", f.message + "\\n=====\\n");
	out({ type: "response", id: f.id, command: "prompt", success: true, data: { agentInvoked: true } });
	// claim：像 owner 扩展那样领取决定：submitting → queued，可选再挂一条控制指令
	if (existsSync(home + "/claim")) {
		const c = JSON.parse(readFileSync(home + "/claim", "utf8"));
		const sid = (args.includes("--resume") ? args.at(-1) : "new").split("/").pop().replace(/\\.jsonl$/, "");
		const ev = o => appendFileSync(home + "/tasks/events.jsonl", JSON.stringify({ ts: new Date().toISOString(), sid, line: c.line, key: c.key, attempt: c.attempt, ...o }) + "\\n");
		ev({ kind: "work", status: "submitting" });
		ev({ kind: "work", status: "queued" });
		if (c.control) ev({ kind: "work_control", control: c.control });
	}
	if (existsSync(home + "/hold")) { heldId = f.id; continue; }
	if (existsSync(home + "/die-silent")) process.exit(1);
	if (existsSync(home + "/die-after-result")) {
		out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "做完了" }], usage: { cost: { total: 0.05 } } } });
		out({ type: "prompt_result", id: f.id, status: "completed", agentInvoked: true, sessionSettled: false });
		process.exit(1);
	}
	if (existsSync(home + "/die-mid")) {
		out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "我先检查一下" }], usage: { cost: { total: 0.05 } } } });
		process.exit(1);
	}
	out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "中间一句" }], usage: { cost: { total: 0.1 } } } });
	out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "已按决定写好文件。" }], usage: { cost: { total: 0.15 } } } });
	out({ type: "prompt_result", id: f.id, status: "completed", agentInvoked: true, sessionSettled: false });
	out({ type: "session_settled" });
}
`;

function run(body: string): void {
	const root = mkdtempSync(join(tmpdir(), "dd-runner-"));
	try {
		writeFileSync(join(root, "config.json"), "{}");
		const omp = join(root, "omp");
		writeFileSync(omp, FAKE);
		chmodSync(omp, 0o755);
		const session = join(root, "sessions", "2026-12-15T00-00-00-000Z_11111111-2222-3333-4444-555555555555.jsonl");
		const script = `
			import assert from "node:assert/strict";
			import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
			import { dirname, join } from "node:path";
			const HOME = process.env.DISPATCH_DESK_HOME;
			const SESSION = ${JSON.stringify(session)};
			mkdirSync(dirname(SESSION), { recursive: true });
			writeFileSync(SESSION, "{}\\n");
			const { append, readTable } = await import("../src/table");
			const { bindTask, boundTask } = await import("../src/binding");
			const bg = await import("../src/background");
			const runner = await import("./runner");
			const SID = "2026-12-15T00-00-00-000Z_11111111-2222-3333-4444-555555555555";
			append({ sid: "setup", kind: "task", line: "A", agent: "A", done_when: "x" });
			bindTask(SID, "A");
			bg.writeRegistration({ task: "A", session: SESSION, cwd: HOME, since: new Date(Date.now() - 60_000).toISOString() });
			const events = kind => readFileSync(HOME + "/tasks/events.jsonl", "utf8").trim().split("\\n").map(l => JSON.parse(l)).filter(e => e.kind === kind);
			const prompts = () => (existsSync(HOME + "/prompts.log") ? readFileSync(HOME + "/prompts.log", "utf8").split("=====").length - 1 : 0);
			const decide = n => append({ sid: "x", kind: "delivery", key: "#" + n, line: "A", agent: "A", label: "#" + n + "（用英文还是中文）", status: "failed", answer: "英文" });
			const dec = (k, dispatch = "followUp") => append({ sid: "x", kind: "decision", line: "A", dispatch, decision_id: k, answer: "绝密答案文本", label: k, by: "operator" });
			const wk = (k, status, attempt, sid = SID) => append({ sid, kind: "work", line: "A", key: k, status, attempt });
			const entry = k => (readTable().undelivered.get("A") ?? []).find(u => u.key === k);
			${body}
		`;
		const r = Bun.spawnSync(["bun", "-e", script], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root, DISPATCH_DESK_OMP: omp, DISPATCH_DESK_SESSIONS: join(root, "omp-sessions"), DISPATCH_DESK_RECOVER_GRACE_MS: "0", DISPATCH_DESK_CONTROL_MS: "50", DD_SRC: join(import.meta.dir, "..", "src") } });
		expect(r.stderr.toString()).toBe("");
		expect(r.exitCode).toBe(0);
	} finally {
		rmSync(root, { recursive: true });
	}
}

test("没有新原因不叫醒；用户答了提问就续上会话跑一轮：带原因的消息、--resume 同一会话和工作目录、回复记成任务汇报、花费进账", () => {
	run(`
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0, "没有原因不叫醒");
	decide(1);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1);
	assert.match(readFileSync(HOME + "/prompts.log", "utf8"), /用户的决定 #1（用英文还是中文）：英文/);
	const argv = JSON.parse(readFileSync(HOME + "/argv.log", "utf8").trim());
	assert.deepEqual(argv.args, ["--mode", "rpc", "--no-ui", "--resume", SESSION]);
	assert.equal(argv.cwd, HOME);
	const turn = events("background_turn")[0];
	assert.equal(turn.status, "completed");
	assert.equal(turn.usd, 0.25);
	const t = readTable().tasks.get("A");
	assert.ok(t.report && t.report.startsWith("lines/A/reports/background-"));
	assert.match(readFileSync(join(HOME, t.report), "utf8"), /^已按决定写好文件。\\n/);
	assert.equal(bg.spentToday(), 0.25);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1, "同一个决定不再叫第二次");
	`);
});

test("会话被占着（用户开着它）不叫醒、不认领消息；到了当天花费上限不叫醒并在健康文件报出", () => {
	run(`
	writeFileSync(HOME + "/held", "");
	decide(1);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0);
	const { rmSync } = await import("node:fs");
	rmSync(HOME + "/held");
	writeFileSync(HOME + "/config.json", JSON.stringify({ background: { daily_usd: 1 } }));
	bg.recordCost("B", 1.2);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0);
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /上限 \\$1/);
	`);
});

test("要马上看的外部消息：后台认领进任务收件箱并叫醒；常规消息留在 inbox/new 不叫醒；任务关了就撤登记、解绑", () => {
	run(`
	mkdirSync(HOME + "/inbox/new", { recursive: true });
	append({ sid: "setup", kind: "task", line: "A", watch_add: ["https://acme.slack.com/archives/C0123456789/p1700000000000100"] });
	writeFileSync(HOME + "/inbox/new/0001-slack-a.json", JSON.stringify({ source: "slack", who: "Kim", where: "DM Kim", text: "能看下吗", link: "https://acme.slack.com/archives/D0123456789/p1700000000000200", line: "A" }));
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1);
	assert.match(readFileSync(HOME + "/prompts.log", "utf8"), /要马上看的外部消息：Kim @ DM Kim/);
	assert.deepEqual([events("inbox")[0].urgent, events("inbox")[0].wake], [false, true]);
	append({ sid: "x", kind: "task", line: "A", status: "完成" });
	runner.tick();
	assert.equal(bg.registrationOf("A"), undefined);
	assert.equal(boundTask(SID), undefined);
	assert.equal(events("background_off").length, 1);
	`);
});

test("等别人的事项到了催办日期叫醒一次，同一日期不再叫", () => {
	run(`
	const { today } = await import("../src/table");
	append({ sid: "x", kind: "item", line: "A", id: "T1", title: "等对方回复", status: "等别人", state: "等别人", waiting_on: "对方确认", chase: today() });
	runner.tick();
	await runner.idle();
	assert.match(readFileSync(HOME + "/prompts.log", "utf8"), /事项 T1（等对方回复）到了催办日期/);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1);
	`);
});

test("叫醒消息没送进去：不算叫醒过，原因留着，退避期内不再试，过了再叫同一个决定；送进去后中途退出：不记成汇报、不重跑、健康文件报出", () => {
	run(`
	writeFileSync(HOME + "/fail-once", "");
	decide(1);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0);
	assert.equal(events("background_turn")[0].status, "not_started");
	let reg = bg.registrationOf("A");
	assert.equal(reg.lastWake, undefined);
	assert.equal(reg.failures, 1);
	assert.ok(Date.parse(reg.retryAt) > Date.now());
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /没能续上会话/);
	runner.tick();
	await runner.idle();
	assert.equal(events("background_turn").length, 1, "退避期内不试");
	bg.writeRegistration({ ...reg, retryAt: new Date(Date.now() - 1000).toISOString() });
	writeFileSync(HOME + "/die-mid", "");
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1);
	assert.match(readFileSync(HOME + "/prompts.log", "utf8"), /用户的决定 #1/);
	const turn = events("background_turn").at(-1);
	assert.notEqual(turn.status, "completed");
	assert.equal(readTable().tasks.get("A").report, undefined, "过程话不记成汇报");
	reg = bg.registrationOf("A");
	assert.ok(reg.lastWake);
	assert.equal(reg.failures, undefined);
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /没有正常结束.*不会自动重跑/);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1, "送进去过的不重跑");
	`);
});

test("新登记的任务：开一个新会话，先 /任务 直连它再发「任务开始」，会话文件记回登记；之后有事续上这个会话", () => {
	run(`
	append({ sid: "desk", kind: "task", line: "B", agent: "B", done_when: "y" });
	bg.writeRegistration({ task: "B", session: "", cwd: HOME, since: new Date().toISOString(), start: true });
	runner.tick();
	await runner.idle();
	assert.equal(readFileSync(HOME + "/commands.log", "utf8"), "/任务 B\\n");
	assert.match(readFileSync(HOME + "/prompts.log", "utf8"), /任务刚登记/);
	const argv = readFileSync(HOME + "/argv.log", "utf8").trim().split("\\n").map(l => JSON.parse(l).args);
	assert.deepEqual(argv, [["--mode", "rpc", "--no-ui"]]);
	const reg = bg.registrationOf("B");
	assert.equal(reg.session, HOME + "/sessions/new.jsonl");
	assert.equal(reg.start, undefined);
	assert.deepEqual(events("background_session").map(e => [e.line, e.session]), [["B", reg.session]]);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1, "「任务开始」只叫一次");
	`);
});

test("原来由子代理负责的任务：接管时记下名单；还没核销的决定马上迁，接管前的旧消息不算，之后有新决定才迁；子代理一小时内还在动的先不接；接管后才放下的任务不捡", () => {
	run(`
	const { setTimeout: sleep } = await import("node:timers/promises");
	const { utimesSync } = await import("node:fs");
	const transcript = agent => {
		const path = join(process.env.DISPATCH_DESK_SESSIONS, "-proj", "main", agent + ".jsonl");
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "{}\\n");
		const old = new Date(Date.now() - 3 * 3600_000);
		utimesSync(path, old, old);
		return path;
	};
	for (const [task, agent] of [["C", "OwnerC"], ["D", "OwnerD"], ["E", "OwnerE"], ["F", "OwnerF"]]) append({ sid: "desk", kind: "task", line: task, agent, done_when: "y" });
	const pathC = transcript("OwnerC");
	transcript("OwnerD");
	transcript("OwnerE");
	writeFileSync(join(process.env.DISPATCH_DESK_SESSIONS, "-proj", "main", "OwnerF.jsonl"), "{}\\n"); // 刚刚还在写：可能还活着
	append({ sid: "x", kind: "inbox", line: "D", source: "slack", who: "Bo", urgent: true }); // 接管之前的私信：旧噪音
	append({ sid: "x", kind: "delivery", key: "#7", line: "E", agent: "OwnerE", label: "#7", status: "failed", answer: "部署前答的" });
	append({ sid: "x", kind: "delivery", key: "#6", line: "F", agent: "OwnerF", label: "#6", status: "failed", answer: "活着的" });
	await sleep(5);
	runner.tick();
	await runner.idle();
	assert.deepEqual(JSON.parse(readFileSync(HOME + "/state/background/cutover.json", "utf8")).tasks.sort(), ["D", "F", "C"].concat().sort(), "E 接管了就划掉");
	assert.equal(bg.registrationOf("C"), undefined);
	assert.equal(bg.registrationOf("D"), undefined, "接管之前的消息不叫醒");
	assert.equal(bg.registrationOf("F"), undefined, "原子代理还在动：先不接");
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /F：原来的子代理 OwnerF 一小时内还在动/);
	assert.match(readFileSync(HOME + "/prompts.log", "utf8"), /OwnerE 负责[\\s\\S]*用户的决定 #7：部署前答的/, "还没核销的决定接管时就迁");
	const { rmSync } = await import("node:fs");
	rmSync(HOME + "/prompts.log");
	rmSync(HOME + "/commands.log");
	rmSync(HOME + "/sessions/new.jsonl");
	// 接管之后才出现、又没人负责的任务（比如 /任务 off 放下的）：不在名单里，不捡
	append({ sid: "desk", kind: "task", line: "G", agent: "OwnerG", done_when: "y" });
	append({ sid: "x", kind: "delivery", key: "#9", line: "G", agent: "OwnerG", label: "#9", status: "failed", answer: "放下之后答的" });
	await sleep(5);
	append({ sid: "x", kind: "delivery", key: "#8", line: "C", agent: "OwnerC", label: "#8", status: "failed", answer: "合并" });
	runner.tick();
	await runner.idle();
	assert.equal(bg.registrationOf("G"), undefined);
	assert.deepEqual(events("background_adopt").map(e => [e.line, e.from]), [["E", "OwnerE"], ["C", "OwnerC"]]);
	const log = readFileSync(HOME + "/prompts.log", "utf8");
	assert.ok(log.includes("原来由调度会话派出的子代理 OwnerC 负责"));
	assert.ok(log.includes(pathC));
	assert.match(log, /用户的决定 #8：合并/);
	assert.equal(readFileSync(HOME + "/commands.log", "utf8"), "/任务 C\\n");
	assert.equal(bg.registrationOf("C").session, HOME + "/sessions/new.jsonl");
	`);
});

test("新会话没能直连（前台抢先）：不发叫醒消息、不做任务；前台直连在登记里看得到后撤掉后台登记", () => {
	run(`
	append({ sid: "desk", kind: "task", line: "B", agent: "B", done_when: "y" });
	bg.writeRegistration({ task: "B", session: "", cwd: HOME, since: new Date().toISOString(), start: true });
	writeFileSync(HOME + "/bind-refuse", "");
	runner.tick();
	await runner.idle();
	assert.equal(readFileSync(HOME + "/commands.log", "utf8"), "/任务 B\\n");
	assert.equal(prompts(), 0, "没直连上就不发任务");
	assert.equal(events("background_turn")[0].status, "not_started");
	const reg = bg.registrationOf("B");
	assert.equal(reg.session, "");
	bg.writeRegistration({ ...reg, retryAt: new Date(Date.now() - 1000).toISOString() });
	bindTask("fg", "B");
	runner.tick();
	await runner.idle();
	assert.equal(bg.registrationOf("B"), undefined);
	assert.equal(boundTask("fg"), "B");
	assert.equal(prompts(), 0);
	`);
});

test("新会话收下任务后进程中途没了：会话文件已在登记里，不重跑，健康文件给出接手命令", () => {
	run(`
	append({ sid: "desk", kind: "task", line: "B", agent: "B", done_when: "y" });
	bg.writeRegistration({ task: "B", session: "", cwd: HOME, since: new Date().toISOString(), start: true });
	writeFileSync(HOME + "/die-mid", "");
	runner.tick();
	await runner.idle();
	assert.equal(bg.registrationOf("B").session, HOME + "/sessions/new.jsonl");
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /B：后台一轮没有正常结束[\\s\\S]*omp -r new/);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1, "不重跑");
	`);
});

test("让出了但会话没空闲进程就退出：不算正常完成，不记汇报", () => {
	run(`
	writeFileSync(HOME + "/die-after-result", "");
	decide(1);
	runner.tick();
	await runner.idle();
	assert.equal(events("background_turn")[0].status, "unsettled");
	assert.equal(readTable().tasks.get("A").report, undefined);
	`);
});

test("分拣判了叫醒、没标 urgent 的消息（调度会话认领时记 wake）也叫醒后台会话", () => {
	run(`
	append({ sid: "desk", kind: "inbox", line: "A", source: "slack", who: "Bo", where: "#proj", urgent: false, wake: true, filed: true });
	append({ sid: "desk", kind: "inbox", line: "A", source: "slack", who: "Ann", where: "#proj", urgent: false, filed: true });
	runner.tick();
	await runner.idle();
	const log = readFileSync(HOME + "/prompts.log", "utf8");
	assert.match(log, /要马上看的外部消息：Bo @ #proj/);
	assert.doesNotMatch(log, /Ann/);
	`);
});

test("新会话收下任务、一条回复都没落盘就没了：什么都没做过，解绑、清掉会话，退避后新开一个、同样的原因再送", () => {
	run(`
	append({ sid: "desk", kind: "task", line: "B", agent: "B", done_when: "y" });
	bg.writeRegistration({ task: "B", session: "", cwd: HOME, since: new Date().toISOString(), start: true });
	writeFileSync(HOME + "/die-silent", "");
	runner.tick();
	await runner.idle();
	assert.equal(events("background_turn")[0].status, "not_started");
	let reg = bg.registrationOf("B");
	assert.equal(reg.session, "");
	assert.equal(reg.lastWake, undefined);
	assert.equal(boundTask("new"), undefined, "解绑：前台可以直接接手");
	const { rmSync } = await import("node:fs");
	rmSync(HOME + "/die-silent");
	bg.writeRegistration({ ...reg, retryAt: new Date(Date.now() - 1000).toISOString() });
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 2);
	assert.match(readFileSync(HOME + "/prompts.log", "utf8").split("=====")[1], /任务刚登记/);
	assert.equal(bg.registrationOf("B").session, HOME + "/sessions/new.jsonl");
	`);
});

test("常驻服务在一轮中途没了：重启后那一轮算结果不明，不重放，健康文件报出", () => {
	run(`
	decide(1);
	const reg = bg.registrationOf("A");
	bg.writeRegistration({ ...reg, inflight: new Date().toISOString() });
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0);
	assert.equal(events("background_turn")[0].status, "interrupted");
	assert.ok(bg.registrationOf("A").lastWake);
	assert.equal(bg.registrationOf("A").inflight, undefined);
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /常驻服务中断了，结果不明/);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0, "同一个决定不再送");
	`);
});

test("跑过的会话文件不见了：不解绑、不换新会话，只在健康文件报出", () => {
	run(`
	const { rmSync } = await import("node:fs");
	bg.writeRegistration({ ...bg.registrationOf("A"), lastWake: new Date(Date.now() - 1000).toISOString() });
	rmSync(SESSION);
	decide(1);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 0);
	assert.equal(bg.registrationOf("A").session, SESSION);
	assert.equal(boundTask(SID), "A");
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /A：会话文件不在了/);
	`);
});

test("新式决定等领取：不论上次叫醒时间都叫，叫醒消息只有开头、不带正文，子进程带 DISPATCH_DESK_RPC；会话没领就不重叫、健康文件报出，新决定再叫", () => {
	run(`
	bg.writeRegistration({ ...bg.registrationOf("A"), lastWake: new Date(Date.now() + 60_000).toISOString() });
	dec("d1");
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1);
	const text = readFileSync(HOME + "/prompts.log", "utf8");
	assert.ok(text.startsWith("[调度台] 后台叫醒"));
	assert.ok(!text.includes("绝密答案文本"), "叫醒消息不带决定正文");
	assert.equal(JSON.parse(readFileSync(HOME + "/argv.log", "utf8").trim()).rpc, "1");
	assert.equal(entry("d1").status, "waiting");
	assert.equal(bg.registrationOf("A").unclaimed.length, 1);
	assert.equal(events("background_unclaimed").length, 1);
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 1, "没领取的不重叫");
	assert.match(JSON.parse(readFileSync(HOME + "/state/health/background.json", "utf8")).error, /1 条决定没被领取/);
	dec("d2");
	runner.tick();
	await runner.idle();
	assert.equal(prompts(), 2, "新决定照样叫");
	`);
});

test("会话领取了：决定进 queued，没有未领取记录", () => {
	run(`
	writeFileSync(HOME + "/claim", JSON.stringify({ line: "A", key: "d1", attempt: "00000000-0000-4000-8000-000000000001" }));
	dec("d1");
	runner.tick();
	await runner.idle();
	assert.equal(entry("d1").status, "queued");
	assert.equal(entry("d1").owner, SID);
	assert.equal(bg.registrationOf("A").unclaimed, undefined);
	assert.equal(events("background_unclaimed").length, 0);
	`);
});

test("中断的提交：owner 没人占着时，会话记录有 [desk:尝试号] 记 unresolved 不重发；确认没有则退回 waiting；找不到会话记录记 unresolved；有人占着不动；没送进去的撤回指令直接撤回", () => {
	run(`
	const A1 = "00000000-0000-4000-8000-0000000000a1", A2 = "00000000-0000-4000-8000-0000000000a2", A3 = "00000000-0000-4000-8000-0000000000a3", A4 = "00000000-0000-4000-8000-0000000000a4";
	for (const k of ["d1", "d2", "d3", "d4"]) dec(k);
	wk("d1", "submitting", A1); wk("d1", "queued", A1);
	wk("d2", "submitting", A2);
	wk("d3", "submitting", A3, "other-sid"); wk("d3", "queued", A3, "other-sid");
	wk("d4", "submitting", A4); wk("d4", "queued", A4);
	const beforeWithdraw = readTable();
	append({ sid: "x", kind: "work_control", line: "A", key: "d4", attempt: A4, control: { action: "withdraw" } });
	writeFileSync(SESSION, JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: "[desk:" + A1 + "] 用户决定" }] } }) + "\\n");
	writeFileSync(HOME + "/held", "");
	runner.recoverWork(readTable(), []);
	assert.equal(entry("d1").status, "queued", "有人占着不动");
	require("node:fs").rmSync(HOME + "/held");
	const problems = [];
	runner.recoverWork(beforeWithdraw, problems);
	runner.recoverWork(beforeWithdraw, problems);
	assert.equal(entry("d1").status, "unresolved");
	assert.match(entry("d1").error, /不重发/);
	assert.equal(entry("d3").status, "unresolved", "找不到会话记录");
	assert.equal(entry("d4"), undefined, "撤回指令 + 确认没送进去 = 撤回");
	writeFileSync(SESSION, "{}\\n");
	runner.recoverWork(readTable(), []);
	assert.equal(entry("d2").status, "waiting");
	assert.equal(bg.registrationOf("A").rollbacks[bg.claimKey(entry("d2"))], 1);
	assert.equal(prompts(), 0, "恢复只改记录，不发消息");
	`);
});

test("RPC 子进程里排着的决定：撤回按精确消息 remove_queued_message，成功记 withdrawn；已被读走则不动；提前用 promote_queued_message；指令处理一次就清掉", () => {
	run(`
	const { workMessage } = await import("../src/work");
	const A1 = "00000000-0000-4000-8000-0000000000b1";
	writeFileSync(HOME + "/hold", "");
	writeFileSync(HOME + "/claim", JSON.stringify({ line: "A", key: "d1", attempt: A1, control: { action: "withdraw" } }));
	dec("d1");
	const msg = workMessage({ ...entry("d1"), attempt: A1 });
	runner.tick();
	await runner.idle();
	let sent = readFileSync(HOME + "/controls.log", "utf8").trim().split("\\n").map(l => JSON.parse(l));
	assert.deepEqual(sent, [{ id: sent[0].id, type: "remove_queued_message", message: msg, queue: "followUp" }]);
	assert.equal(entry("d1"), undefined, "收回成功：撤回");
	// 已被读走：omp 说 removed:false，保持原状，指令清掉，不再发
	require("node:fs").rmSync(HOME + "/controls.log");
	writeFileSync(HOME + "/control-miss", "");
	writeFileSync(HOME + "/claim", JSON.stringify({ line: "A", key: "d2", attempt: "00000000-0000-4000-8000-0000000000b2", control: { action: "withdraw" } }));
	dec("d2");
	bg.writeRegistration({ ...bg.registrationOf("A"), unclaimed: undefined });
	runner.tick();
	await runner.idle();
	assert.equal(entry("d2").status, "queued");
	assert.ok(!entry("d2").control);
	// 提前
	require("node:fs").rmSync(HOME + "/control-miss");
	require("node:fs").rmSync(HOME + "/controls.log");
	writeFileSync(HOME + "/claim", JSON.stringify({ line: "A", key: "d3", attempt: "00000000-0000-4000-8000-0000000000b3", control: { action: "promote" } }));
	dec("d3");
	runner.tick();
	await runner.idle();
	sent = readFileSync(HOME + "/controls.log", "utf8").trim().split("\\n").map(l => JSON.parse(l));
	assert.equal(sent.length, 1);
	assert.equal(sent[0].type, "promote_queued_message");
	assert.ok(!entry("d3").control);
	`);
});
