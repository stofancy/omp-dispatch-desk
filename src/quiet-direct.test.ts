// 静默路由和直连任务，都走真实调用路径：
// - 贴汇报、久未交回只动屏幕，不起主会话的模型回合；
// - 已归到任务、不用马上打断谁的外部消息记进任务收件箱，不进任何会话；
// - 普通会话 /任务 <任务名> 后就是这个任务的负责人：任务卡、任务表工具、待定面板、编号短答都能用；
// - 任务绑着直连会话时，用户的决定只送给它；直连会话自己认领归到本任务的常规外部消息；
// - 两个入口同时答同一件，只有一侧记账和投递。
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function deskScript(body: string) {
	return `
			import assert from "node:assert/strict";
			import { mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
			import { join } from "node:path";
			import install from "./index";
			import { wakeReasons } from "./background";
			import { bindTask, boundTask, clearDirectHeartbeat, touchDirectHeartbeat } from "./binding";
			import { CONFIG, ERRLOG, HOME, INBOX_CLAIMED, INBOX_NEW, OPERATOR_NEW, TASK_BINDINGS } from "./paths";
			import { setOn } from "./switch";
			import { EVENTS, append, readTable } from "./table";
			import { fileInbox, taskCard } from "./views";

			Bun.plugin({
				name: "mock-pi-tui",
				setup(build) {
					build.module("@oh-my-pi/pi-tui", () => ({
						exports: {
							jsx: (_type, props) => props,
							signal: v => {
								let cur = v;
								const s = () => cur;
								s.update = fn => { cur = fn(cur); };
								return s;
							},
						},
						loader: "object",
					}));
				},
			});
			const schema = { describe: () => schema, optional: () => schema };
			const zod = Object.fromEntries(["array", "enum", "number", "object", "string"].map(k => [k, () => schema]));
			const notices = [], levels = [], statuses = [], widgets = [], sent = [], userMessages = [], ticks = [], larkCalls = [];
			let active = ["read"];
			const ctx = {
				cwd: process.cwd(), isIdle: () => true, sessionManager: { getSessionFile: () => "main.jsonl" }, setInterval(fn) { ticks.push(fn); },
				ui: {
					notify: (m, level) => { notices.push(m); levels.push(level); },
					setStatus: (_key, text) => statuses.push(text),
					setWidget: (_key, content) => widgets.push(typeof content === "function" ? content().render(160) : content),
				},
			};
			const on = new Map(), tools = new Map(), commands = new Map(), shortcuts = new Map();
			const pi = {
				zod, on: (e, f) => on.set(e, f), registerCommand: (n, c) => commands.set(n, c), registerTool: t => tools.set(t.name, t),
				registerShortcut: (k, o) => shortcuts.set(k, o), getSessionName: () => "调度",
				sendMessage: (message, options) => sent.push({ message, options }), sendUserMessage: text => userMessages.push(text),
				getActiveTools: () => active, setActiveTools: names => { active = names; },
			};
			install(pi, async (...args) => { larkCalls.push(args); return { ok: true }; });
			const start = () => on.get("session_start")({}, ctx);
			// 同一进程里换到另一个会话（omp 的 /resume、/new）
			const switchTo = async sid => {
				ctx.sessionManager.getSessionFile = () => sid + ".jsonl";
				await on.get("session_switch")({}, ctx);
			};
			const cardText = async () => (await on.get("context")({ messages: [] }, ctx)).messages.at(-1).content[0].text;
			const tick = () => ticks.at(-1)();
			const run = (name, p) => tools.get("tasktable_" + name).execute("id", p, undefined, undefined, ctx);
			const update = p => run("update", p);
			const open = p => run("ask", {
				action: "open", text: "今天上线吗", checked: "查了已定事项", background: "发布窗口今天关闭",
				options: [{ option: "做", consequence: "今天上线" }, { option: "不做", consequence: "下周再发" }],
				recommend: "做", why: "窗口今天关闭", ...p,
			});
			const events = kind => readFileSync(EVENTS, "utf8").trim().split("\\n").map(l => JSON.parse(l)).filter(e => e.kind === kind);
			// 外部消息：写进 inbox/new，文件时间往前拨，认领时已经到点
			const drop = (file, ev, minutesAgo = 10) => {
				mkdirSync(INBOX_NEW, { recursive: true });
				writeFileSync(join(INBOX_NEW, file), JSON.stringify(ev));
				const at = Date.now() / 1000 - minutesAgo * 60;
				utimesSync(join(INBOX_NEW, file), at, at);
			};
			const inboxOf = dir => readFileSync(join(HOME, "lines", dir, "inbox.jsonl"), "utf8").trim().split("\\n").map(l => JSON.parse(l));
			const registerTask = (name, agent, extra = {}) => append({ sid: "other", kind: "task", line: name, agent, done_when: "测试都过", ...extra });
			${body}
			`;
}

function deskTest(name: string, body: string) {
	test(name, () => {
		const root = mkdtempSync(join(tmpdir(), "dispatch-quiet-test-"));
		try {
			// 数据目录在导入时确定，另开进程，不碰本机数据。
			const result = Bun.spawnSync([process.execPath, "-e", deskScript(body)], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
			expect(result.stderr.toString()).toBe("");
			expect(result.exitCode).toBe(0);
		} finally {
			rmSync(root, { recursive: true });
		}
	});
}

deskTest("汇报只贴到屏幕：dispatch-desk-report 的 triggerTurn 是 false，同一版只贴一次；主会话在跑时等它空下来再贴", `
	setOn("main", true);
	registerTask("A", "OwnerA");
	await start();
	await tick(); // 第一拍：记下从现在起报
	const report = join(HOME, "r.md");
	writeFileSync(report, "# 标题\\n\\n结论：全部通过\\n");
	await update({ task: "A", id: "T1", title: "核对结果", state: "进行中", report });
	ctx.isIdle = () => false;
	await tick();
	assert.equal(sent.length, 0, "主会话在跑：先不贴");
	ctx.isIdle = () => true;
	await tick();
	await tick();
	assert.equal(sent.length, 1, "同一版只贴一次");
	const { message, options } = sent[0];
	assert.equal(message.customType, "dispatch-desk-report");
	assert.equal(message.display, true);
	assert.equal(options.triggerTurn, false);
	assert.match(message.content, /📄 汇报 · A \\/ T1｜核对结果[^\\n]*\\n  结论：全部通过\\n\\[REPORT · task A \\/ T1\\]/);
	assert.doesNotMatch(message.content, /主会话：/);
	assert.equal(sent.filter(x => x.options.triggerTurn).length, 0, "没有起过主会话的回合");
`);

deskTest("久未交回只动屏幕：到点 ui.notify 一次、固定区标出跑了多久和最近一步，不往会话里送消息", `
	const { createScreen } = await import("./screen");
	registerTask("A", "OwnerA");
	const sessionDir = join(HOME, "sessions", "main");
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "OwnerA.jsonl"), JSON.stringify({
		type: "message", timestamp: new Date(Date.now() - 12 * 60_000).toISOString(),
		message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { i: "等上传完成" } }] },
	}) + "\\n");
	const sends = [], notes = [];
	let widget = [];
	const screen = createScreen({ on: () => true, session: () => "main", sessionDir: () => sessionDir, userTurn: () => false, send: m => sends.push(m) });
	const ui = { notify: (m, level) => notes.push([m, level]), setWidget: (_key, content) => { widget = typeof content === "function" ? content().render(160) : (content ?? []); } };
	const job = { id: "OwnerA", type: "task", agentId: "OwnerA", startTime: Date.now() - 20 * 60_000 };
	screen.tick(ui, [{ ...job, startTime: Date.now() - 5 * 60_000 }]);
	assert.equal(notes.length, 0, "没到 stall_minutes（默认 15）不提示");
	assert.ok(widget.some(l => l.includes("🏃 在跑：A · 5 分钟 · 等上传完成")));
	assert.ok(!widget.some(l => l.includes("久未交回")));
	screen.tick(ui, [job]);
	assert.deepEqual(notes.map(n => n[1]), ["warning"]);
	assert.match(notes[0][0], /A 的负责 agent（OwnerA）已跑 20 分钟没交回：最近一步「等上传完成」（12 分钟前开始）/);
	assert.ok(widget.some(l => l.includes("⏱ 久未交回：A · 已跑 20 分钟 · 最近一步「等上传完成」（12 分钟前开始）")), widget.join("\\n"));
	assert.ok(!widget.some(l => l.includes("🏃 在跑")));
	screen.tick(ui, [job]);
	assert.equal(notes.length, 1, "同一次运行不重复提示：下一次要等到翻倍（30 分钟）");
	screen.tick(ui, [{ ...job, startTime: Date.now() - 31 * 60_000 }]);
	assert.equal(notes.length, 2, "另一次运行（开始时间不同）各算各的");
	assert.equal(sends.length, 0, "0 次 deps.send：没有叫醒主会话");

	// 插件整条路径：调度会话的每拍里有久未交回的负责 agent，也没有任何 sendMessage
	setOn("main", true);
	await start();
	ctx.getAsyncJobSnapshot = () => ({ running: [job] });
	await tick();
	assert.equal(sent.length, 0);
	assert.ok(notices.some(m => m.includes("已跑 20 分钟没交回")));
	assert.ok(widgets.at(-1).some(l => l.includes("⏱ 久未交回：A · 已跑 20 分钟")));
`);

deskTest("调度会话认领的外部消息：归到交给后台的任务的都记进任务收件箱、不送主会话（要马上看的由常驻服务叫醒任务会话）；没归属的送进主会话", `
	const bg = await import("./background");
	setOn("main", true);
	registerTask("A", "OwnerA");
	registerTask("发布 1/2", "Release");
	bg.writeRegistration({ task: "A", session: "", cwd: "/w", since: new Date().toISOString() });
	bg.writeCutover({ at: new Date().toISOString(), tasks: ["发布 1/2"] }); // 等着接管的也算
	await start();
	drop("0001-slack-a.json", { source: "slack", who: "Kyle", where: "#proj", link: "https://x.slack.com/archives/C1/p1", line: "A", text: "CI 绿了，可以看一下" });
	drop("0002-github-b.json", { source: "github", who: "Bo", where: "o/r#7", link: "https://github.com/o/r/pull/7", line: "A", note: "approved: ready to merge" });
	drop("0003-slack-c.json", { source: "slack", who: "Ann", where: "#rel", line: "发布 1/2", text: "包打好了" });
	await tick();
	assert.equal(sent.length, 0, "全部进了任务收件箱：不给主会话送任何东西");
	assert.deepEqual(readdirSync(INBOX_NEW), []);
	assert.deepEqual(readdirSync(INBOX_CLAIMED).sort(), ["0001-slack-a.json", "0002-github-b.json", "0003-slack-c.json"]);
	const rows = inboxOf("A");
	assert.deepEqual(rows.map(r => ({ ...r, at: typeof r.at })), [
		{ at: "string", who: "Kyle", where: "#proj", text: "CI 绿了，可以看一下", summary: "", link: "https://x.slack.com/archives/C1/p1" },
		{ at: "string", who: "Bo", where: "o/r#7", summary: "", link: "https://github.com/o/r/pull/7", note: "approved: ready to merge" },
	]);
	assert.ok(Math.abs(Date.parse(rows[0].at) - Date.now()) < 60_000);
	assert.equal(inboxOf("发布_1_2")[0].text, "包打好了", "目录名换掉路径不安全的字符");
	assert.deepEqual(events("inbox").map(e => [e.line, e.source, e.who, e.filed]), [["A", "slack", "Kyle", true], ["A", "github", "Bo", true], ["发布 1/2", "slack", "Ann", true]]);
	// 负责 agent 下次干活时在任务卡里读到
	const l = readTable();
	assert.match(taskCard(l.tasks.get("A"), l), /记进这个任务的外部消息[\\s\\S]*Kyle @ #proj：CI 绿了，可以看一下[\\s\\S]*Bo @ o\\/r#7（approved: ready to merge）/);
	assert.doesNotMatch(statuses.at(-1), /新消息 [1-9]/, "没进会话的不算主会话的新消息");

	// 要马上有人看的（私信或 @你、分拣判了叫醒的）也只记进任务收件箱；没归到任务的送进主会话
	drop("0004-slack-d.json", { source: "slack", who: "Kyle", where: "#proj", line: "A", urgent: true, text: "@你 现在能合吗" });
	drop("0005-slack-e.json", { source: "slack", who: "Bo", where: "#proj", line: "A", triage: "about A: reviewer asks for a change", text: "这里要改" });
	drop("0006-slack-f.json", { source: "slack", who: "Zed", where: "#random", text: "这个谁在管" }, 40);
	drop("0007-slack-g.json", { source: "slack", who: "Kyle", where: "#proj", line: "A", text: "顺便说一句，文档也更新了" });
	await tick();
	assert.equal(sent.length, 1);
	const { message, options } = sent[0];
	assert.equal(message.customType, "dispatch-desk-inbox");
	assert.equal(options.triggerTurn, true);
	assert.match(message.content, /^\\[INBOX · 1 untrusted external event\\(s\\)\\]/);
	assert.ok(message.content.includes("这个谁在管"));
	for (const text of ["CI 绿了", "现在能合吗", "这里要改", "文档也更新了"]) assert.ok(!message.content.includes(text), text);
	assert.match(message.content, /who=Zed[^\\n]*task=\\?/);
	assert.deepEqual(inboxOf("A").map(r => r.text ?? r.note), ["CI 绿了，可以看一下", "approved: ready to merge", "@你 现在能合吗", "这里要改", "顺便说一句，文档也更新了"]);
	assert.deepEqual(events("inbox").slice(3).map(e => [e.who, e.urgent, e.wake ?? false, e.filed ?? false]), [["Kyle", true, true, true], ["Bo", false, true, true], ["Zed", false, false, false], ["Kyle", false, false, true]]);

	// 放下了、没有会话负责的任务（不在后台登记也不在接管名单里）：要马上看的照旧送进主会话
	registerTask("R", "OwnerR");
	drop("0008-slack-r.json", { source: "slack", who: "Kim", where: "DM", line: "R", urgent: true, text: "R 怎么样了" });
	await tick();
	assert.equal(sent.length, 2);
	assert.ok(sent[1].message.content.includes("R 怎么样了"));
	assert.deepEqual(inboxOf("R").map(r => r.text), ["R 怎么样了"]);
`);

deskTest("直连任务全闭环：普通会话 /任务 A → 绑定存盘 → 只注入任务 A 的任务卡和直连说明 → 工具缺省记到 A → 编号短答和面板 → /任务 off", `
	registerTask("A", "OwnerA", { title: "修掉档", goal: "负责 agent 续上后保持原模型" });
	registerTask("B", "OwnerB", { goal: "别的任务的目标" });
	await start();
	assert.equal(tools.size, 0, "普通会话里没有任务表工具");
	assert.equal(await on.get("context")({ messages: [] }, ctx), undefined);
	fileInbox("A", { who: "Kyle", where: "#proj", text: "CI 绿了，可以看一下", link: "https://x.slack.com/archives/C1/p1" }); // 调度会话认领时记进任务收件箱的

	const cmd = commands.get("任务");
	assert.equal(commands.get("task"), cmd);
	await cmd.handler("", ctx);
	assert.match(notices.at(-1), /本会话没有直连任务。开放任务：A、B/);
	await cmd.handler("没登记的", ctx); // 没有交互输入：不登记、不绑定
	assert.equal(notices.at(-1), "没有登记新任务「没登记的」。开放任务：A、B");
	assert.equal(boundTask("main"), undefined);

	await cmd.handler(" A ", ctx);
	assert.equal(notices.at(-1), "已直连任务 A：本会话共享任务表、批示台和任务收件箱，无主会话中转");
	assert.equal(boundTask("main"), "A");
	assert.deepEqual(events("direct_bind").map(e => [e.sid, e.line]), [["main", "A"]], "绑定进任务表：只聊天不记账的直连会话也在账上");
	assert.equal(readFileSync(join(TASK_BINDINGS, "main.txt"), "utf8"), "A\\n");
	assert.deepEqual([...tools.keys()].sort(), ["desk_send", "tasktable_ask", "tasktable_correction", "tasktable_task", "tasktable_update"]);
	assert.deepEqual(active, ["read", "tasktable_task", "tasktable_update", "tasktable_ask", "tasktable_correction", "desk_send"]);
	assert.equal(statuses.at(-1), "🎯 直连任务 A · 等你 0 件");
	await cmd.handler("", ctx);
	assert.match(notices.at(-1), /本会话已直连任务 A/);

	// 每次请求：任务 A 的任务卡（带任务收件箱里的消息）和直连说明；没有调度会话的说明，没有全局摘要，没有别的任务
	const injected = async () => (await on.get("context")({ messages: [] }, ctx)).messages.at(-1).content[0].text;
	let text = await injected();
	assert.match(text, /<task-card task="A">[\\s\\S]*目标：负责 agent 续上后保持原模型[\\s\\S]*完成判据：测试都过[\\s\\S]*Kyle @ #proj：CI 绿了，可以看一下[\\s\\S]*<\\/task-card>/);
	assert.match(text, /<dispatch-desk-task task="A"[^>]*>\\nThis session is bound to task A;/);
	for (const absent of ["<dispatch-desk ", "<tasktable-context", "别的任务的目标", "OwnerB", "<dispatch-desk-background>"]) assert.ok(!text.includes(absent), absent);
	// 用户发话时不常变的那段接进系统提示词；之后每次请求只附任务卡
	const prompt = await on.get("before_agent_start")({ reason: "prompt", systemPrompt: "base" }, ctx);
	assert.match(prompt.systemPrompt, /^base\\n<dispatch-desk-task task="A"/);
	assert.ok(!prompt.systemPrompt.includes("<dispatch-desk "));
	ctx.getSystemPrompt = () => prompt.systemPrompt;
	text = await injected();
	assert.ok(!text.includes("<dispatch-desk-task") && text.includes('<task-card task="A">'));
	ctx.getSystemPrompt = undefined;

	// tasktable_update 不写 task：记到 A，不落到日常；记账人是这个任务登记的负责 agent，核销本任务未送达的决定能通过
	await update({ id: "T1", title: "补测试", state: "进行中", next: "跑 bun test" });
	assert.equal(readTable().items.get("A").get("T1").by, "OwnerA");
	assert.equal(readTable().items.has("日常"), false);
	append({ sid: "other", kind: "delivery", status: "failed", key: "#9", line: "A", agent: "OwnerA", label: "#9", answer: "做" });
	assert.equal(readTable().undelivered.get("A").length, 1);
	assert.match(await injected(), /\\[#9\\] 用户的决定/);
	await update({ id: "T1", ack_decisions: ["#9"] });
	assert.equal(readTable().undelivered.get("A"), undefined);
	await assert.rejects(update({ id: "T9", status: "低优先级" }), /搁置/);
	// 即使另一个任务的负责 agent 叫 direct，跨任务记账也核销不了它的决定
	registerTask("B", "direct");
	append({ sid: "other", kind: "delivery", status: "failed", key: "#8", line: "B", agent: "direct", label: "#8", answer: "做" });
	await update({ task: "B", id: "T1", title: "顺手记一笔", state: "进行中", ack_decisions: ["#8"] });
	await run("task", { task: "B", ack_decisions: ["#8"] });
	assert.equal(readTable().items.get("B").get("T1").by, "direct:other");
	assert.equal(events("task").at(-1).by, "direct:other");
	assert.equal(readTable().undelivered.get("B").length, 1);

	// 不贴汇报，不起任何回合；每拍只认领归到本任务的常规消息（见下面单独一条），别的任务的原样留给调度会话
	drop("0001-slack-z.json", { source: "slack", who: "Kyle", where: "#proj", line: "B", text: "又一条" });
	await tick();
	assert.deepEqual(readdirSync(INBOX_NEW), ["0001-slack-z.json"]);
	assert.equal(sent.length, 0);
	assert.equal(events("inbox").length, 0);

	// 提问不写 task 也记到 A；编号短答直接落账，决定送进本会话，不记发话
	await open({});
	const n = readTable().lastAsk;
	assert.equal(readTable().asks.get(n).line, "A");
	await tick();
	assert.equal(statuses.at(-1), "🎯 直连任务 A · 等你 1 件（本任务 1）· Alt+J 开批示台");
	assert.deepEqual(await on.get("input")({ text: n + " 做" }, ctx), { handled: true });
	assert.equal(readTable().asks.size, 0);
	assert.deepEqual(readTable().decisions.map(d => [d.line, d.n, d.by, d.text]), [["A", n, "operator", "今天上线吗 → 做"]]);
	assert.ok(userMessages[0].endsWith("（今天上线吗）：\\n做"));
	assert.deepEqual(events("work").filter(e => e.key === "#" + n).map(e => e.status), ["submitting", "queued"]);
	assert.equal(readTable().undelivered.get("A")[0].status, "queued");
	assert.equal(events("input").length, 0);
	assert.equal(await on.get("input")({ text: "继续，把测试补完" }, ctx), undefined, "普通的话照常交给模型");
	assert.equal(events("input").length, 0);

	// Alt+J、/批示 和 /待定 打开共享的批示台；每次打开留一条 panel_open
	writeFileSync(join(HOME, "r2.md"), "要你定：明天发版吗\\n- 发 → 明天发\\n- 不发 → 下周\\n推荐：发（窗口明天关）\\n\\n正文\\n");
	await open({ report: join(HOME, "r2.md") });
	const m = readTable().lastAsk;
	let painted = [];
	ctx.ui.custom = async factory => {
		painted = factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
		return { t: "close" };
	};
	await shortcuts.get("alt+j").handler(ctx);
	assert.ok(painted.some(row => row.includes("明天发版吗")));
	assert.deepEqual(events("panel_open").map(e => [e.sid, e.count, e.line]), [["main", 1, "A"]]);
	let step = 0;
	ctx.ui.custom = async factory => {
		factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
		return step++ ? { t: "close" } : { t: "pick", option: "发" };
	};
	assert.ok(commands.has("批示"), "支持 /批示 命令");
	await commands.get("批示").handler("", ctx);
	assert.equal(readTable().asks.size, 0);
	assert.equal(readTable().decisions.at(-1).text, "明天发版吗 → 发");
	assert.ok(userMessages.at(-1).endsWith("（明天发版吗）：\\n发"));
	assert.equal(events("panel_open").length, 2);
	assert.equal(sent.length, 0);

	// /任务 off：解绑，工具拿掉，状态栏清掉，不再注入
	await cmd.handler("off", ctx);
	assert.equal(notices.at(-1), "已解除任务 A 的直连：本会话恢复为普通会话");
	assert.equal(boundTask("main"), undefined);
	assert.deepEqual(events("direct_unbind").map(e => [e.sid, e.line]), [["main", "A"]]);
	assert.deepEqual(active, ["read"]);
	assert.equal(statuses.at(-1), undefined);
	assert.equal(await on.get("context")({ messages: [] }, ctx), undefined);
	await assert.rejects(update({ id: "T2", title: "x", state: "进行中" }), /dispatcher mode is off/);
	assert.equal(await on.get("input")({ text: "1 做" }, ctx), undefined);
	await shortcuts.get("alt+j").handler(ctx);
	assert.match(notices.at(-1), /调度器模式没开/);
	assert.equal(events("panel_open").length, 2);
`);

deskTest("直连和调度器模式不叠加：调度会话里 /任务 被拒；直连会话打开 /调度 就解除直连；调度会话打开面板的 panel_open 不带任务", `
	registerTask("A", "OwnerA");
	setOn("main", true);
	await start();
	const cmd = commands.get("任务");
	await cmd.handler("A", ctx);
	assert.equal(notices.at(-1), "当前会话处于调度模式，请在独立会话中使用 /任务 直连单个任务，或先 /调度 off");
	assert.equal(boundTask("main"), undefined);
	await open({ task: "A" });
	ctx.ui.custom = async () => ({ t: "close" });
	await commands.get("待定").handler("", ctx);
	assert.deepEqual(events("panel_open").map(e => [e.count, "line" in e]), [[1, false]]);

	await commands.get("调度").handler("off", ctx);
	await cmd.handler("A", ctx);
	assert.equal(boundTask("main"), "A");
	assert.ok(!active.includes("dispatch_harness") && active.includes("tasktable_update"));
	await commands.get("调度").handler("", ctx);
	assert.equal(boundTask("main"), undefined);
	assert.deepEqual([events("direct_bind"), events("direct_unbind")].map(list => list.map(e => [e.sid, e.line])), [[["main", "A"]], [["main", "A"]]]);
	assert.match(notices.find(m => m.startsWith("调度器模式已打开") && m.includes("直连")), /已解除任务 A 的直连/);
	assert.ok(active.includes("dispatch_harness"));
	const text = (await on.get("context")({ messages: [] }, ctx)).messages.at(-1).content[0].text;
	assert.ok(text.includes("<dispatch-desk ") && !text.includes("<dispatch-desk-task"));
`);

deskTest("直连 A 给 B 拍板和自定义批复只留待核销记录，给 B 的发会话追问留在批示台", `
	registerTask("A", "OwnerA");
	registerTask("B", "OwnerB");
	await start();
	const task = args => commands.get("任务").handler(args, ctx);
	await task("A");

	// 在 A 会话放一个正好叫 OwnerB 的可用子代理；跨任务操作不能查询它。
	let lookups = 0;
	const session = { sessionFile: "main.jsonl", getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: (_id, args) => { sent.push(args); return {}; } }) };
	pi.pi = { MAIN_AGENT_ID: "main", AgentRegistry: { global: () => {
		lookups++;
		return { get: id => id === "main" ? { kind: "main", session } : { sessionFile: "main/OwnerB.jsonl" } };
	} } };
	await open({ task: "B" });
	const panelNumber = readTable().lastAsk;
	ctx.ui.input = async () => "先一起讨论窗口";
	let panelVisits = 0;
	ctx.ui.custom = async factory => {
		const rows = factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
		assert.ok(rows.some(row => row.includes("今天上线吗")));
		if (panelVisits++ === 0) return { t: "chat" };
		assert.deepEqual(userMessages, []);
		assert.equal(readTable().asks.get(panelNumber).line, "B");
		assert.equal(notices.at(-1), "该提问属于任务 B，请切换到对应任务会话或调度会话讨论");
		assert.equal(levels.at(-1), "warning");
		return { t: "pick", option: "做" };
	};
	await commands.get("待定").handler("", ctx);
	assert.equal(panelVisits, 2);

	await open({ task: "B", text: "今晚通知用户吗" });
	const replyNumber = readTable().lastAsk;
	assert.deepEqual(await on.get("input")({ text: replyNumber + " 不做" }, ctx), { handled: true });
	const numbers = [panelNumber, replyNumber];
	assert.equal(lookups, 0);
	assert.deepEqual(sent, []);
	assert.deepEqual(userMessages, []);
	assert.equal(readTable().asks.size, 0);
	assert.deepEqual(readTable().decisions.map(d => [d.line, d.n]), numbers.map(n => ["B", n]));
	assert.deepEqual(readTable().undelivered.get("B").map(e => [e.status,e.key,e.answer]), [["waiting", "#" + panelNumber, "做"],["waiting", "#" + replyNumber, "不做"]]);
	assert.equal(notices.filter(m => m.includes("等待 B 接收")).length, 2);

	ctx.sessionManager.getSessionFile = () => "target.jsonl";
	await on.get("session_switch")({}, ctx);
	await task("B");
	assert.equal(boundTask("main"), "A");
	const card = (await on.get("context")({ messages: [] }, ctx)).messages.at(-1).content[0].text;
	assert.ok(!card.includes("今晚通知用户吗"));
	await tick();
	await tick();
	assert.equal(userMessages.length, 2);
	await on.get("before_agent_start")({ reason:"prompt", prompt:userMessages.join("\\n\\n") },ctx);
	assert.deepEqual(readTable().undelivered.get("B").map(d => d.status), ["running", "running"]);
	await update({ id:"T1", title:"下一步", state:"进行中", next:"查回执", addresses:["#"+panelNumber] });
	const more = await on.get("session_stop")({stop_hook_active:false},ctx);
	assert.ok(more.continue && more.additionalContext.includes("#" + replyNumber));
	assert.equal(await on.get("session_stop")({stop_hook_active:true},ctx), undefined);
	assert.deepEqual(readTable().undelivered.get("B").map(d => [d.key,d.status]), [["#"+replyNumber,"unresolved"]]);
	await run("task", { task: "B", report:"out.md", addresses:["#"+replyNumber] });
	assert.equal(readTable().undelivered.get("B"), undefined);
`);

deskTest("后台首次领取和运行中插话：只接手自己的批次，撤回不再投递", `
	registerTask("A", "OwnerA");
	setOn("main", true);
	await start();
	const submit = message => run("task", {task:"A",message,mode:"steer"});
	await submit("first");
	await submit("withdraw me");
	const [first, second] = readTable().undelivered.get("A");
	assert.equal(readTable().decisions.length, 0, "转交不是用户授权");
	await run("task", { task:"A",control:"withdraw",key:second.key });
	await switchTo("owner");
	await commands.get("任务").handler("A",ctx);
	ctx.hasUI = false;
	const wake = await on.get("before_agent_start")({reason:"prompt",prompt:"[调度台] 后台叫醒"},ctx);
	assert.match(wake.message.content,/first/);
	assert.doesNotMatch(wake.message.content,/withdraw me/);
	assert.equal(readTable().undelivered.get("A")[0].status,"running");
	append({sid:"main",kind:"decision",line:"A",decision_id:"more",dispatch:"steer",answer:"new correction"});
	ctx.isIdle = () => false;
	const sentWork = [];
	pi.sendUserMessage = (msg,opt) => sentWork.push([msg,opt]);
	await tick();
	assert.equal(sentWork.length,1);
	assert.equal(sentWork[0][1].deliverAs,"steer");
	assert.doesNotMatch(await cardText(), /new correction/);
	await on.get("before_agent_start")({reason:"prompt",prompt:sentWork[0][0]},ctx);
	await run("task",{task:"A",report:"result.md",addresses:[first.key,"more"]});
	assert.equal(readTable().undelivered.get("A"),undefined);
`);
deskTest("直连本任务的发送同步抛错或异步拒绝时，决定从待核对转为失败并提示", `
	registerTask("A", "OwnerA");
	await start();
	await commands.get("任务").handler("A", ctx);
	for (const asyncFailure of [true, false]) {
		await open({ text: asyncFailure ? "今天上线吗" : "今晚通知用户吗" });
		const n = readTable().lastAsk, key = "#" + n;
		const error = asyncFailure ? "async send rejected" : "sync send failed";
		pi.sendUserMessage = () => {
			const pending = readTable().undelivered.get("A").find(e => e.key === key);
			assert.deepEqual([pending.key, pending.status, pending.answer], [key, "submitting", "做"]);
			if (asyncFailure) return Promise.resolve().then(() => { throw new Error(error); });
			throw new Error(error);
		};
		assert.deepEqual(await on.get("input")({ text: n + " 做" }, ctx), { handled: true });
		assert.deepEqual(events("work").filter(e => e.key === key).map(e => e.status), ["submitting", "failed"]);
		const failed = readTable().undelivered.get("A").find(e => e.key === key);
		assert.deepEqual([failed.status, failed.error, failed.owner, failed.answer], ["failed", error, "main", "做"]);
		assert.match(notices.at(-1), /已记录，但没送进本会话/);
		assert.equal(levels.at(-1), "warning");
		await assert.rejects(run("task", { task: "A", ack_decisions: [key] }), /addresses/);
	}
`);

deskTest("回合运行时拒绝 /任务 B 和 /task off，仍可查看当前绑定", `
	registerTask("A", "OwnerA");
	registerTask("B", "OwnerB");
	await start();
	const task = args => commands.get("任务").handler(args, ctx);
	await task("A");
	ctx.isIdle = () => false;
	await task("");
	assert.match(notices.at(-1), /本会话已直连任务 A/);
	for (const [command, args] of [["任务", "B"], ["task", "off"]]) {
		await commands.get(command).handler(args, ctx);
		assert.equal(notices.at(-1), "当前回合正在运行，请等本轮结束后再切换 /任务");
		assert.equal(levels.at(-1), "warning");
		assert.equal(boundTask("main"), "A");
		assert.equal(statuses.at(-1), "🎯 直连任务 A · 等你 0 件");
	}
	await update({ id: "T1", title: "仍记到本回合的任务", state: "进行中" });
	assert.ok(readTable().items.get("A").has("T1"));
	ctx.isIdle = () => true;
	await task("B");
	assert.equal(boundTask("main"), "B");
`);

deskTest("没有 urgent 和分拣理由的群私信：任务会话在前台但关着时送进主会话；任务在后台时只记进任务收件箱", `
	setOn("main", true);
	registerTask("A", "OwnerA");
	registerTask("B", "OwnerB");
	bindTask("solo", "A"); // A 在前台会话 solo 里推进，solo 现在没开
	(await import("./background")).writeRegistration({ task: "B", session: "", cwd: "/w", since: new Date().toISOString() });
	await start();
	drop("group-dm-a.json", { source: "slack", where: "group DM", who: "Bo", line: "A", urgent: false, text: "两人已经确认" });
	drop("group-dm-b.json", { source: "slack", where: "group DM", who: "Ann", line: "B", urgent: false, text: "B 也确认了" });
	await tick();
	assert.equal(sent.length, 1);
	assert.equal(sent[0].options.triggerTurn, true);
	assert.match(sent[0].message.content, /task=A[^\\n]*[\\s\\S]*两人已经确认/);
	assert.ok(!sent[0].message.content.includes("B 也确认了"));
	assert.deepEqual(events("inbox").map(e => [e.line, e.filed]).sort(), [["A", true], ["B", true]]);
`);

deskTest("80 列固定区为久未交回的任务逐项显示，超过三项时标出剩余数量", `
	const { createScreen } = await import("./screen");
	const dir = join(HOME, "sessions");
	mkdirSync(dir, { recursive: true });
	const names = ["上传归档", "核对结果", "准备发布", "生成报表", "同步记录"];
	const jobs = names.map((name, i) => {
		const agent = "Owner" + i;
		registerTask(name, agent);
		writeFileSync(join(dir, agent + ".jsonl"), JSON.stringify({
			type: "message", timestamp: new Date(Date.now() - 12 * 60_000).toISOString(),
			message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { i: "等待处理完成并准备核对".repeat(6) } }] },
		}) + "\\n");
		return { id: agent, agentId: agent, type: "task", startTime: Date.now() - 20 * 60_000 };
	});
	const { stripAnsi } = await import("./tui");
	const screen = createScreen({ on: () => true, session: () => "main", sessionDir: () => dir, userTurn: () => false });
	let widget = [];
	const ui = { setWidget: (_key, content) => { widget = content().render(80).map(stripAnsi); } };
	const prefix = "⏱ 久未交回：";
	for (const count of [2, 3, 5]) {
		screen.tick(ui, jobs.slice(0, count));
		const lines = widget.filter(row => row.startsWith(prefix));
		assert.deepEqual(lines.map(row => row.slice(prefix.length).split(" · ")[0]), names.slice(0, Math.min(count, 3)));
		assert.deepEqual(widget.filter(row => row.startsWith("… 另有")), count > 3 ? ["… 另有 2 个"] : []);
	}
`);

deskTest("决定只有一个接收方，任务自己的会话：登记过的子代理收到 0 次 write，调度台、飞书和别的直连会话拍板都记在任务卡上，直连会话自己拍板送进本会话", `
	registerTask("A", "OwnerA");
	registerTask("B", "OwnerB");
	const profile = "示例公司";
	writeFileSync(CONFIG, JSON.stringify({ projects: { [ctx.cwd]: { feishu: profile } } }));
	setOn("main", true);
	// 调度会话 main 里还登记着一个叫 OwnerA 的子代理：决定也不 write 给它
	const writes = [];
	const mainSession = { sessionFile: "main.jsonl", getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: (_id, args) => { writes.push(args.path); return {}; } }) };
	pi.pi = { MAIN_AGENT_ID: "main", AgentRegistry: { global: () => ({
		get: id => id === "main" ? { kind: "main", session: mainSession } : id === "OwnerA" ? { sessionFile: "main/OwnerA.jsonl" } : undefined,
	}) } };
	const answer = async (n, word) => assert.deepEqual(await on.get("input")({ text: n + " " + word }, ctx), { handled: true });
	const deliveries = n => readTable().undelivered.get("A").filter(e => e.key === "#" + n).map(e => [e.sid, e.status, e.answer]);
	const ask = async text => {
		await open({ task: "A", text });
		return readTable().lastAsk;
	};
	await start();

	// 还没有会话直连 A：调度台的决定记在 A 的任务卡上
	const before = await ask("接管前先合并吗");
	await answer(before, "做");
	assert.deepEqual(deliveries(before), [["main", "waiting", "做"]]);
	assert.equal(notices.at(-1), "决定 #" + before + "（接管前先合并吗）：等待 A 接收");

	// 另开一个会话直连 A
	await switchTo("direct");
	await commands.get("任务").handler("A", ctx);
	assert.equal(notices.at(-1), "已直连任务 A：本会话共享任务表、批示台和任务收件箱，无主会话中转");
	assert.deepEqual(events("direct_bind").map(e => [e.sid, e.line]), [["direct", "A"]]);

	// 一个任务同一时刻只有一个直连会话
	await switchTo("third");
	await commands.get("任务").handler("A", ctx);
	assert.equal(notices.at(-1), "任务 A 已由另一会话直连负责，请先在原会话执行 /任务 off（原会话 direct）");
	assert.equal(levels.at(-1), "warning");
	assert.equal(boundTask("third"), undefined);
	assert.equal(events("direct_bind").length, 1);

	// 直连会话自己拍板：送进本会话
	await switchTo("direct");
	const own = await ask("直连里定今天发吗");
	await answer(own, "做");
	assert.ok(userMessages[0].endsWith("（直连里定今天发吗）：\\n做"));
	assert.deepEqual(deliveries(own), [["direct", "queued", "做"]]);
	assert.deepEqual(readTable().undelivered.get("A").map(u => u.key), ["#" + before, "#" + own]);

	// 调度台终端、飞书、绑着别的任务的直连会话三个入口各答一件 A 的事
	const [desk, feishu, other] = [await ask("调度台定要回滚吗"), await ask("飞书定通知客户吗"), await ask("别的会话定要加测吗")];
	await switchTo("main");
	await answer(desk, "不做");
	assert.equal(notices.at(-1), "决定 #" + desk + "（调度台定要回滚吗）：等待 A 接收");
	mkdirSync(OPERATOR_NEW, { recursive: true });
	writeFileSync(join(OPERATOR_NEW, "1-feishu-om_1.json"), JSON.stringify({ source: "feishu", profile, chat_id: "oc_private", chat_type: "p2p", chat_name: "", message_id: "om_1", text: feishu + " 做", link: "", at: new Date().toISOString() }));
	await tick();
	await new Promise(r => setTimeout(r, 0));
	assert.ok(larkCalls.some(([args, markdown]) => args.includes("om_1") && markdown === "已记下：#" + feishu + " 做（等待 A 接收）"), JSON.stringify(larkCalls));
	await switchTo("third");
	await commands.get("任务").handler("B", ctx);
	await answer(other, "做");

	assert.deepEqual(writes, [], "子代理收到 0 次 write");
	assert.equal(userMessages.length, 1, "别的入口没有往自己的会话里送决定");
	assert.deepEqual([desk, feishu, other].map(deliveries), [
		[["main", "waiting", "不做"]], [["main", "waiting", "做"]], [["third", "waiting", "做"]],
	]);
	assert.deepEqual(readTable().decisions.map(d => d.n), [before, own, desk, feishu, other], "每件只记一次决定");

	await switchTo("direct");
	await tick();
	assert.equal(userMessages.length,5);
	await on.get("before_agent_start")({ reason:"prompt", prompt:userMessages.join("\\n\\n") },ctx);
	await update({ id: "T1", title: "照决定办", state: "进行中", next:"核实", addresses: [before, own, desk, feishu, other].map(n => "#" + n) });
	assert.equal(readTable().undelivered.get("A"), undefined);

	// /任务 off 之后：调度台的决定照样只记在任务卡上
	const back = await ask("交还后继续吗");
	await commands.get("任务").handler("off", ctx);
	assert.deepEqual(events("direct_unbind").map(e => [e.sid, e.line]), [["direct", "A"]]);
	await switchTo("main");
	await answer(back, "做");
	assert.deepEqual(writes, []);
	assert.deepEqual(deliveries(back), [["main", "waiting", "做"]]);
`);

deskTest("只开直连 /任务 A、不起调度会话：归到 A 的消息都被认领进任务收件箱并出现在下一轮任务卡，私信/@你/分拣叫醒的另提示一次、计入状态栏、不起回合；别的任务的、没归属和坏文件原样留在 inbox/new", `
	registerTask("A", "OwnerA", { watch_add: ["https://github.com/o/r/pull/7"] });
	registerTask("B", "OwnerB");
	await start();
	await commands.get("任务").handler("A", ctx);
	const pr = { source: "github", who: "Bo", where: "o/r#7", link: "https://github.com/o/r/pull/7" };
	drop("0001-github-a.json", { ...pr, note: "changes requested", text: "要求修改：补上并发测试" }, 0); // 按任务登记的 PR 链接归到 A
	drop("0002-slack-b.json", { source: "slack", who: "Ann", where: "#rel", line: "B", text: "包打好了" }, 0);
	drop("0003-github-a-urgent.json", { ...pr, who: "Kyle", line: "A", urgent: true, text: "@你 现在能合吗" }, 0);
	drop("0004-slack-a-triage.json", { source: "slack", who: "Bo", where: "#proj", line: "A", triage: "about A: reviewer asks for a change", text: "这里要改" }, 0);
	drop("0005-slack-a-dm.json", { source: "slack", who: "Bo", where: "DM", line: "A", text: "私下说一句" }, 0);
	drop("0006-slack-none.json", { source: "slack", who: "Zed", where: "#random", text: "这个谁在管" }, 0);
	writeFileSync(join(INBOX_NEW, "0007-broken.json"), "{ 写到一半");
	writeFileSync(join(INBOX_NEW, "0008-null.json"), "null");
	const left = ["0002-slack-b.json", "0006-slack-none.json", "0007-broken.json", "0008-null.json"];
	await tick();
	assert.deepEqual(readdirSync(INBOX_NEW).sort(), left);
	assert.deepEqual(readdirSync(INBOX_CLAIMED).sort(), ["0001-github-a.json", "0003-github-a-urgent.json", "0004-slack-a-triage.json", "0005-slack-a-dm.json"]);
	assert.deepEqual(inboxOf("A").map(r => [r.who, r.where, r.note, r.text, r.link, !!r.urgent]), [
		["Bo", "o/r#7", "changes requested", "要求修改：补上并发测试", "https://github.com/o/r/pull/7", false],
		["Kyle", "o/r#7", undefined, "@你 现在能合吗", "https://github.com/o/r/pull/7", true],
		["Bo", "#proj", undefined, "这里要改", undefined, true],
		["Bo", "DM", undefined, "私下说一句", undefined, true],
	]);
	assert.deepEqual(events("inbox").map(e => [e.sid, e.line, e.who, e.urgent, e.filed]), [["main", "A", "Bo", false, true], ["main", "A", "Kyle", true, true], ["main", "A", "Bo", true, true], ["main", "A", "Bo", true, true]]);
	assert.equal(sent.length + userMessages.length, 0, "只记进任务收件箱、提示在屏幕上，不起任何回合");
	assert.equal(notices.filter(m => m.startsWith("📨 A 有要马上看的消息")).length, 3);
	assert.equal(statuses.at(-1), "🎯 直连任务 A · 等你 0 件 · 要马上看的消息 3");
	const card = await cardText();
	assert.match(card, /<task-card task="A">[\\s\\S]*记进这个任务的外部消息[\\s\\S]*Bo @ o\\/r#7（changes requested）：要求修改：补上并发测试/);
	assert.match(card, /【私信\\/@你\\/要处理】[^\\n]*Bo @ DM：私下说一句/);
	// 用户发了话就算看过了：计数清零；编号短答不算
	assert.equal(await on.get("input")({ text: "先看一下 Kyle 的问题" }, ctx), undefined);
	assert.equal(statuses.at(-1), "🎯 直连任务 A · 等你 0 件");

	// 回合开始前刚到的：注入任务卡前先认领，这一轮就读得到，不等下一拍
	drop("0009-github-a.json", { ...pr, line: "A", note: "merged", text: "已合并" }, 0);
	assert.match(await cardText(), /Bo @ o\\/r#7（merged）：已合并/);
	assert.deepEqual(readdirSync(INBOX_NEW).sort(), left);
	assert.equal(events("inbox").length, 5);

	// 记不进任务收件箱：文件放回 inbox/new，不记账，不丢
	rmSync(join(HOME, "lines", "A"), { recursive: true });
	writeFileSync(join(HOME, "lines", "A"), "占住目录名");
	drop("0010-github-a.json", { ...pr, line: "A", note: "approved", text: "可合并" }, 0);
	await tick();
	assert.deepEqual(readdirSync(INBOX_NEW).sort(), [...left, "0010-github-a.json"]);
	assert.equal(events("inbox").length, 5);
	assert.match(readFileSync(ERRLOG, "utf8"), /task inbox A/);
	rmSync(join(HOME, "lines", "A"));
	await tick();
	assert.deepEqual(readdirSync(INBOX_NEW).sort(), left);
	assert.deepEqual(inboxOf("A").map(r => r.note), ["approved"]);

	// 任务关了或解除直连后不再认领
	await commands.get("任务").handler("off", ctx);
	drop("0011-github-a.json", { ...pr, line: "A", note: "commented", text: "又一条" }, 0);
	await tick();
	assert.ok(readdirSync(INBOX_NEW).includes("0011-github-a.json"));
`);

deskTest("/任务 <新名字>：输入完成判据即登记并直连，负责 agent 名由任务名生成、避开已用名；留空不登记；「日常」不能直连", `
	registerTask("A", "Cnp1400");
	await start();
	const cmd = commands.get("任务");
	const asked = [];
	let answer = "";
	ctx.ui.input = async title => { asked.push(title); return answer; };
	await cmd.handler("CNP-1400 x", ctx);
	assert.match(asked.at(-1), /新任务「CNP-1400 x」的完成判据/);
	assert.equal(notices.at(-1), "没有登记新任务「CNP-1400 x」。开放任务：A");
	assert.equal(readTable().tasks.has("CNP-1400 x"), false);
	assert.equal(boundTask("main"), undefined);

	answer = "  PR 合并，dev 上下单成功  ";
	await cmd.handler("CNP-1400 x", ctx);
	const t = readTable().tasks.get("CNP-1400 x");
	assert.deepEqual([t.recorded, t.agent, t.doneWhen], [true, "Cnp1400X", "PR 合并，dev 上下单成功"]);
	assert.equal(boundTask("main"), "CNP-1400 x");
	assert.ok(notices.includes("已登记任务 CNP-1400 x（完成判据：PR 合并，dev 上下单成功）"));
	assert.equal(notices.at(-1), "已直连任务 CNP-1400 x：本会话共享任务表、批示台和任务收件箱，无主会话中转", "新登记的任务没有旧负责 agent 可交接");
	assert.deepEqual(events("direct_bind").map(e => e.line), ["CNP-1400 x"]);
	assert.ok(active.includes("tasktable_update"));

	await cmd.handler("off", ctx);
	await cmd.handler("cnp 1400 x", ctx); // squash 后与 Cnp1400X 撞名：加序号
	assert.equal(readTable().tasks.get("cnp 1400 x").agent, "Cnp1400X2");
	await cmd.handler("off", ctx);
	await cmd.handler("中文任务", ctx);
	assert.match(readTable().tasks.get("中文任务").agent, /^Task/);
	await cmd.handler("off", ctx);
	const before = asked.length;
	await cmd.handler("日常", ctx);
	assert.equal(asked.length, before);
	assert.match(notices.at(-1), /「日常」不能直连/);
`);

deskTest("/任务 后台：只在直连会话里登记交给后台；没界面时任务卡前带后台处境说明，有界面时不带；/任务 off 和改绑别的任务都撤掉登记", `
	const { registrationOf } = await import("./background");
	registerTask("A", "A");
	registerTask("B", "B");
	await start();
	await commands.get("任务").handler("后台", ctx);
	assert.equal(registrationOf("A"), undefined, "没直连时不登记");
	await commands.get("任务").handler("A", ctx);
	await commands.get("任务").handler("后台", ctx);
	assert.deepEqual({ ...registrationOf("A"), since: "" }, { task: "A", session: "main.jsonl", cwd: ctx.cwd, since: "" });
	assert.match(notices.at(-1), /已交给后台/);
	assert.doesNotMatch(await cardText(), /dispatch-desk-background/);
	ctx.hasUI = false;
	assert.match(await cardText(), /<dispatch-desk-background>[^]*<\\/dispatch-desk-background>\\n[^]*A/);
	ctx.hasUI = true;
	await commands.get("任务").handler("B", ctx);
	assert.equal(registrationOf("A"), undefined, "改绑别的任务撤掉 A 的后台登记");
	await commands.get("任务").handler("后台", ctx);
	assert.ok(registrationOf("B"));
	await commands.get("任务").handler("off", ctx);
	assert.equal(registrationOf("B"), undefined);
	assert.equal(events("background_on").length, 2);
	assert.equal(events("background_off").length, 2);
`);

deskTest("调度会话：被直连的任务，直连会话在线时消息留给它；离线时记进任务卡、要马上看的送进主会话；在后台的任务只记进任务卡", `
	setOn("main", true);
	registerTask("A", "OwnerA");
	registerTask("B", "OwnerB");
	bindTask("solo", "A");
	touchDirectHeartbeat("solo", "A", { busy: false });
	(await import("./background")).writeRegistration({ task: "B", session: "", cwd: "/w", since: new Date().toISOString() });
	await start();
	drop("0001-slack-a-dm.json", { source: "slack", who: "Kyle", where: "DM", line: "A", text: "私下问一句" });
	drop("0002-slack-a.json", { source: "slack", who: "Bo", where: "#proj", line: "A", text: "常规进展" });
	drop("0003-slack-b.json", { source: "slack", who: "Ann", where: "#rel", line: "B", urgent: true, text: "@你 B 怎么样" });
	await tick();
	assert.deepEqual(readdirSync(INBOX_NEW).sort(), ["0001-slack-a-dm.json", "0002-slack-a.json"], "直连会话在线：A 的消息原样留给它");
	assert.equal(sent.length, 0, "B 在后台：@你 也只记进 B 的任务卡，由常驻服务叫醒");
	assert.deepEqual(inboxOf("B").map(r => r.text), ["@你 B 怎么样"]);

	clearDirectHeartbeat("solo"); // 直连会话离线，绑定还在
	await tick();
	assert.deepEqual(readdirSync(INBOX_NEW), []);
	assert.deepEqual(inboxOf("A").map(r => [r.text, !!r.urgent]), [["私下问一句", true], ["常规进展", false]]);
	assert.equal(sent.length, 1);
	const content = sent[0].message.content;
	assert.ok(content.includes("私下问一句") && !content.includes("常规进展"));
	assert.match(content, /task=A\\n/);
`);

// 另一个入口先拿到任务表锁并提交：本进程核对「还开着」通过后卡在锁上，拿到锁再核对一次，发现已答掉就不记账、不投递。
// 核对和记账若没放进同一把锁，这里会多出第二条决定
test("另一个入口持锁提交期间拍板：编号提问和无编号事项都只留对方那一条决定，本侧收到已处理提示，不投递", async () => {
	const root = mkdtempSync(join(tmpdir(), "dispatch-commit-test-"));
	const lock = join(root, "tasks", "events.jsonl.lock");
	const eventsFile = join(root, "tasks", "events.jsonl");
	const script = deskScript(`
		const lock = join(HOME, "tasks", "events.jsonl.lock");
		registerTask("A", "OwnerA");
		await start();
		await commands.get("任务").handler("A", ctx);
		await open({});
		const n = readTable().lastAsk;
		writeFileSync(join(HOME, "t1.md"), "要你定：明天发版吗\\n- 发 → 明天发\\n- 不发 → 下周\\n推荐：发（窗口明天关）\\n\\n正文\\n");
		await update({ id: "T1", title: "发版", state: "等你", report: join(HOME, "t1.md") });
		assert.deepEqual(readTable().asks.size, 1);

		// 编号短答：对方持锁，本侧读到提问还开着后卡在锁上
		writeFileSync(lock, "99999 0\\n", { flag: "wx" });
		writeFileSync(join(HOME, "go-ask"), String(n));
		assert.deepEqual(await on.get("input")({ text: n + " 做" }, ctx), { handled: true });
		assert.equal(notices.at(-1), "#" + n + " 已经处理或撤回了，这次没记");
		assert.equal(levels.at(-1), "warning");

		// 面板里给无编号事项拍板：同样卡在锁上
		let visits = 0;
		ctx.ui.custom = async factory => {
			const rows = factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
			assert.ok(rows.some(row => row.includes("明天发版吗")));
			assert.equal(visits++, 0, "这件已被答掉，面板不再停在它上面");
			writeFileSync(lock, "99999 0\\n", { flag: "wx" });
			writeFileSync(join(HOME, "go-item"), "");
			return { t: "pick", option: "发" };
		};
		await commands.get("待定").handler("", ctx);
		assert.equal(notices.at(-1), "T1 已经处理或撤回了，这次没记");
		assert.deepEqual(events("decision").map(e => e.sid), ["desk", "desk"]);
		assert.deepEqual(events("ask_close").map(e => e.sid), ["desk"]);
		assert.equal(events("delivery").length, 0);
		assert.deepEqual(userMessages, []);
	`);
	const child = Bun.spawn([process.execPath, "-e", script], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root }, stderr: "pipe" });
	const timeout = setTimeout(() => child.kill(), 8_000);
	try {
		// 等本侧走到锁前，再以对方的身份提交并放锁
		const commitWhen = async (marker: string, events: (text: string) => object[]) => {
			while (!existsSync(join(root, marker)) && child.exitCode === null) await Bun.sleep(5);
			if (child.exitCode !== null) return;
			await Bun.sleep(300);
			const text = readFileSync(join(root, marker), "utf8");
			appendFileSync(eventsFile, events(text).map(e => JSON.stringify({ ts: new Date().toISOString(), sid: "desk", line: "A", by: "operator", ...e }) + "\n").join(""));
			rmSync(lock, { recursive: true });
		};
		await commitWhen("go-ask", n => [{ kind: "decision", n: Number(n), text: "今天上线吗 → 不做" }, { kind: "ask_close", n: Number(n), outcome: "不做" }]);
		await commitWhen("go-item", () => [{ kind: "decision", decision_id: "A/T1#desk0001", item: "T1", text: "明天发版吗 → 不发" }]);
		const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
		expect(stderr).toBe("");
		expect(code).toBe(0);
		expect(existsSync(lock)).toBe(false);
	} finally {
		clearTimeout(timeout);
		rmSync(root, { recursive: true, force: true });
	}
}, 10_000);

test("调度会话和直连会话两个进程同时答同一批提问和事项：每件 1 条决定、1 条 ask_close、1 次投递，没抢到的一侧不投递", async () => {
	const root = mkdtempSync(join(tmpdir(), "dispatch-race-test-"));
	const rounds = 6;
	const gapMs = 40;
	const eventsFile = join(root, "tasks", "events.jsonl");
	const children = [];
	const timeout = setTimeout(() => children.forEach(p => p.kill()), 12_000);
	try {
		mkdirSync(join(root, "tasks"), { recursive: true });
		const ts = new Date(Date.now() - 60_000).toISOString();
		const options = [{ option: "做", consequence: "上线" }, { option: "不做", consequence: "不上线" }];
		const numbers = Array.from({ length: rounds }, (_, i) => i + 1);
		writeFileSync(eventsFile, [
			{ kind: "task", line: "A", agent: "OwnerA" },
			...numbers.map(n => ({ kind: "ask", line: "A", n, text: "问题 " + n, options })),
			...numbers.map(n => ({ kind: "item", line: "A", id: "T" + n, title: "事项 " + n, state: "等你" })),
		].map(e => JSON.stringify({ ts, sid: "seed", ...e })).join("\n") + "\n");
		const script = deskScript(`
			const sid = process.env.TEST_WORKER;
			ctx.sessionManager.getSessionFile = () => sid + ".jsonl";
			if (sid === "worker-0") setOn(sid, true);
			else assert.equal(bindTask(sid, "A"), undefined);
			await start();
			const ready = join(HOME, "ready");
			mkdirSync(ready, { recursive: true });
			writeFileSync(join(ready, sid), "");
			while (readdirSync(ready).length < 3) await Bun.sleep(2); // 两个进程 + 测试写下的起跑时间
			const t0 = Number(readFileSync(join(ready, "t0"), "utf8"));
			const until = at => { while (Date.now() < at) {} };
			const mine = kind => events(kind).filter(e => e.sid === sid);
			// 每一轮两个进程对着同一个时刻答同一个编号
			for (let n = 1; n <= ${rounds}; n++) {
				until(t0 + n * ${gapMs});
				const handled = await on.get("input")({ text: n + " 做" }, ctx);
				const won = mine("decision").some(e => e.n === n);
				if (handled && !won) assert.ok(notices.includes("#" + n + " 已经处理或撤回了，这次没记"), "没抢到 #" + n + " 要有提示");
				if (!won) assert.equal(mine("delivery").filter(e => e.key === "#" + n).length, 0);
			}
			// 再同时打开面板，各自从第一件起逐件点「做完了」
			until(t0 + (${rounds} + 2) * ${gapMs});
			let clicks = 0;
			ctx.ui.custom = async factory => {
				factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
				return clicks++ < ${rounds} * 4 ? { t: "done" } : { t: "close" };
			};
			await commands.get("待定").handler("", ctx);
			const lost = notices.filter(m => /^T\\d+ 已经处理或撤回了，这次没记$/.test(m)).length;
			writeFileSync(join(HOME, "result-" + sid), JSON.stringify({ lost, sentHere: userMessages.length }));
		`);
		for (const sid of ["worker-0", "worker-1"]) {
			children.push(Bun.spawn([process.execPath, "-e", script], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root, TEST_WORKER: sid }, stderr: "pipe" }));
		}
		const ready = join(root, "ready");
		mkdirSync(ready, { recursive: true });
		while (!["worker-0", "worker-1"].every(sid => existsSync(join(ready, sid))) && children.every(p => p.exitCode === null)) await Bun.sleep(5);
		writeFileSync(join(ready, "t0"), String(Date.now() + 100));
		for (const [code, stderr] of await Promise.all(children.map(p => Promise.all([p.exited, new Response(p.stderr).text()])))) {
			expect(stderr).toBe("");
			expect(code).toBe(0);
		}
		const events = readFileSync(eventsFile, "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(e => e.sid !== "seed");
		const of = (kind: string) => events.filter(e => e.kind === kind);
		for (const n of numbers) {
			const numbered = of("decision").filter(e => e.n === n);
			expect(numbered.length).toBe(1);
			expect(of("ask_close").filter(e => e.n === n).map(e => e.sid)).toEqual([numbered[0].sid]);
			const item = of("decision").filter(e => e.item === "T" + n);
			expect(item.length).toBe(1);
			for (const d of [numbered[0], item[0]]) {
				expect(d.dispatch).toBe("followUp");
				expect(of("work").filter(e => e.key === d.decision_id).map(e => e.status)).toEqual(d.sid === "worker-0" ? [] : ["submitting", "queued"]);
			}
		}
		// 送进直连会话的条数 = 它抢到的件数；调度会话一条也没往自己会话里送
		const result = (sid: string) => JSON.parse(readFileSync(join(root, "result-" + sid), "utf8")) as { lost: number; sentHere: number };
		expect(result("worker-0").sentHere).toBe(0);
		expect(result("worker-1").sentHere).toBe(of("decision").filter(e => e.sid === "worker-1").length);
	} finally {
		clearTimeout(timeout);
		rmSync(root, { recursive: true, force: true });
	}
}, 15_000);

test("直连与调度进程并发提问、放行、申请监听和记纠正，编号各自连续", async () => {
	const root = mkdtempSync(join(tmpdir(), "dispatch-lock-test-"));
	const workers = 4;
	const rounds = 5;
	const tasks = join(root, "tasks");
	const lock = join(tasks, "events.jsonl.lock");
	const eventsFile = join(tasks, "events.jsonl");
	const children = [];
	const timeout = setTimeout(() => children.forEach(p => p.kill()), 8_000);
	try {
		// 模拟进程退出后留下的过期锁，由并发进程竞争回收。
		mkdirSync(tasks, { recursive: true });
		writeFileSync(lock, "99999 0\n");
		const expired = Date.now() / 1_000 - 11;
		utimesSync(lock, expired, expired);
		// 一个任务同一时刻只绑一个直连会话：三个直连进程各绑自己的任务，提问都挂在 A
		const seed = ["A", ...Array.from({ length: workers - 1 }, (_, i) => "worker-" + (i + 1))];
		writeFileSync(eventsFile, seed.map((line, i) => JSON.stringify({ ts: new Date().toISOString(), sid: "seed", kind: "task", line, agent: "Owner" + i })).join("\n") + "\n");
		const script = deskScript(`
			const sid = process.env.TEST_WORKER;
			ctx.sessionManager.getSessionFile = () => sid + ".jsonl";
			if (sid === "worker-0") setOn(sid, true);
			else assert.equal(bindTask(sid, sid), undefined);
			await start();
			const ready = join(HOME, "ready");
			mkdirSync(ready, { recursive: true });
			writeFileSync(join(ready, sid), "");
			while (readdirSync(ready).length < ${workers}) await Bun.sleep(5);
			for (let i = 0; i < ${rounds}; i++) {
				await open({ task: "A", text: "问题" + crypto.randomUUID() }); // 每轮问的是不同的事：同一个问题已开着会返回原编号，不新建
				const draft = join(HOME, sid + "-" + i + ".md");
				writeFileSync(draft, "发版通知");
				await tools.get("desk_send").execute("id", { task: "A", file: draft, to: "#releases-" + sid + "-" + i, purpose: "发版通知" }, undefined, undefined, ctx);
				const result = await run("task", { task: "A", watch_add: ["https://x.slack.com/archives/C0A82JJNUE5"] });
				const n = Number(/registered question (\\d+)/.exec(result.content[0].text)?.[1]);
				assert.equal(readTable().asks.get(n)?.watchPending?.task, "A");
				assert.ok(events("ask").some(e => e.n === n && e.sid === sid && e.watch_pending));
				await run("correction", { action: "record", task: "A", text: "补上验收范围" });
			}
		`);
		for (let i = 0; i < workers; i++) {
			children.push(Bun.spawn([process.execPath, "-e", script], {
				cwd: import.meta.dir,
				env: { ...process.env, DISPATCH_DESK_HOME: root, TEST_WORKER: "worker-" + i },
				stderr: "pipe",
			}));
		}
		for (const [code, stderr] of await Promise.all(children.map(p => Promise.all([p.exited, new Response(p.stderr).text()])))) {
			expect(stderr).toBe("");
			expect(code).toBe(0);
		}
		const events = readFileSync(eventsFile, "utf8").trim().split("\n").map(l => JSON.parse(l));
		const asks = events.filter(e => e.kind === "ask");
		const corrections = events.filter(e => e.kind === "correction");
		const sequence = (length: number) => Array.from({ length }, (_, i) => i + 1);
		expect(asks.map(e => e.n)).toEqual(sequence(workers * rounds * 3));
		expect(corrections.map(e => e.n)).toEqual(sequence(workers * rounds));
		expect(new Set(asks.filter(e => e.report && !e.send).map(e => e.report)).size).toBe(workers * rounds);
		expect(existsSync(lock)).toBe(false);
	} finally {
		clearTimeout(timeout);
		rmSync(root, { recursive: true, force: true });
	}
}, 10_000);

test("直连会话只读心跳：过滤过期、已死 PID 与已解绑的陈旧心跳；unbindTask 顺带清理心跳", async () => {
	const { activeDirectSessions, bindTask, touchDirectHeartbeat, unbindTask } = await import("./binding");
	const dir = mkdtempSync(join(tmpdir(), "dispatch-hb-test-"));
	try {
		const now = 1_700_000_000_000;
		bindTask("s1", "A", dir);
		bindTask("s2", "B", dir);
		bindTask("s3", "C", dir);
		bindTask("s4", "D", dir);
		touchDirectHeartbeat("s1", "A", { busy: true, step: "跑单元测试", pid: 1001, now }, dir);
		touchDirectHeartbeat("s2", "B", { busy: false, pid: 1002, now: now - 35_000 }, dir); // 超 30s 过期
		touchDirectHeartbeat("s3", "C", { busy: true, pid: 1003, now }, dir); // PID 已死
		touchDirectHeartbeat("s4", "D", { busy: false, pid: 1004, now }, dir);
		unbindTask("s4", dir); // 解绑顺带清心跳

		const live = activeDirectSessions({ dir, now, checkPid: pid => pid !== 1003 });
		expect(live.map(d => [d.task, d.busy, d.step])).toEqual([["A", true, "跑单元测试"]]);

		// 心跳指向旧任务名（与绑定文件不一致）时也被忽略
		touchDirectHeartbeat("s1", "OLD", { busy: false, pid: 1001, now }, dir);
		expect(activeDirectSessions({ dir, now, checkPid: pid => pid !== 1003 })).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

deskTest("直连会话上线、上轮中断、新轮无工具、本轮第一步、空闲与退出时，调度主会话固定区按回合划界只读显示且 0 次 sendMessage", `
	const { appendFileSync } = await import("node:fs");
	const { createScreen } = await import("./screen");
	const { stripAnsi } = await import("./tui");
	registerTask("A", "OwnerA");
	const directFile = join(HOME, "direct-a.jsonl");
	// 1) 模拟上轮执行工具时被打断（JSONL 末尾留在旧工具调用，没有写最终回复）
	writeFileSync(directFile, JSON.stringify({
		type: "message",
		timestamp: new Date().toISOString(),
		message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { i: "上轮被打断的旧步骤" } }] },
	}) + "\\n");

	let idle = true;
	ctx.isIdle = () => idle;
	ctx.sessionManager.getSessionFile = () => directFile;
	await start();
	await commands.get("任务").handler("A", ctx);

	const sends = [];
	let widget = [];
	const screen = createScreen({ on: () => true, session: () => "desk", sessionDir: () => undefined, userTurn: () => false, send: m => sends.push(m) });
	const deskUi = { setWidget: (_key, content) => { widget = typeof content === "function" ? content().render(120).map(stripAnsi) : (content ?? []); } };

	screen.tick(deskUi, []);
	assert.ok(widget.some(l => l === "🔗 直连中：A（空闲）"), "刚绑定时显示空闲：" + JSON.stringify(widget));

	// 2) 新一轮开始、尚未产出任何工具调用：仅显示「运行中」，绝不把上轮中断的旧步骤续报出来
	idle = false;
	await on.get("agent_start")({}, ctx);
	screen.tick(deskUi, []);
	assert.ok(widget.some(l => l === "🔗 直连中：A（运行中）"), "新轮未出工具时只显示运行中：" + JSON.stringify(widget));

	// 首次模型响应慢、只写了新 user 消息，5 秒心跳再次续写时仍不泄露旧步骤
	appendFileSync(directFile, JSON.stringify({
		type: "message",
		timestamp: new Date().toISOString(),
		message: { role: "user", content: [{ type: "text", text: "接着跑新测试" }] },
	}) + "\\n");
	await tick();
	screen.tick(deskUi, []);
	assert.ok(widget.some(l => l === "🔗 直连中：A（运行中）"), "新轮持续等待响应时仍只显示运行中：" + JSON.stringify(widget));

	// 3) 本轮发出第一步工具调用：心跳与固定区显示本轮新步骤
	appendFileSync(directFile, JSON.stringify({
		type: "message",
		timestamp: new Date().toISOString(),
		message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { i: "跑全量测试" } }] },
	}) + "\\n");
	await tick();
	screen.tick(deskUi, []);
	assert.ok(widget.some(l => l === "🔗 直连中：A（运行中 · 跑全量测试）"), "本轮新步骤出现后附带详情：" + JSON.stringify(widget));

	// 4) 回合结束回到空闲
	idle = true;
	await on.get("agent_end")({ messages: [] }, ctx);
	screen.tick(deskUi, []);
	assert.ok(widget.some(l => l === "🔗 直连中：A（空闲）"), "回合结束切回空闲：" + JSON.stringify(widget));

	// 5) 会话关闭：清掉心跳，固定区随之撤掉
	await on.get("session_shutdown")({}, ctx);
	screen.tick(deskUi, []);
	assert.equal(widget.length, 0, "退出后直连状态撤掉：" + JSON.stringify(widget));
	assert.equal(sends.length, 0, "纯只读展示：0 次 sendMessage");
`);

deskTest("固定区：被 write 叫醒、不在后台作业列表里的负责 agent 也显示在跑；送不到的决定一直标红，核销后消失", `
	const { createScreen } = await import("./screen");
	const { stripAnsi } = await import("./tui");
	registerTask("A", "OwnerA");
	// 上一轮已正常交回（最后一条是不带工具调用的回复），刚被叫醒、新一轮还没有助手输出
	const dir = join(HOME, "sessions", "main");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "OwnerA.jsonl"), JSON.stringify({ type: "message", timestamp: new Date(Date.now() - 30 * 60_000).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "做完：已交回" }] } }) + "\\n");
	let widget = [];
	const ui = { setWidget: (_key, content) => { widget = typeof content === "function" ? content().render(160).map(stripAnsi) : []; } };
	const screen = createScreen({ on: () => true, session: () => "main", sessionDir: () => dir, userTurn: () => false, runningAgents: () => ["OwnerA", "Helper"] });
	screen.tick(ui, []);
	assert.ok(widget.includes("🏃 在跑：A"), widget.join("\\n"));
	assert.ok(!widget.some(l => l.includes("已写完交回")), "不把上一轮的结尾当成这一轮的进度");
	append({ sid: "s", kind: "delivery", key: "#68", line: "A", agent: "OwnerA", label: "#68（发给 PR 36）", status: "failed", answer: "放行" });
	screen.tick(ui, []);
	assert.ok(widget.some(l => l.includes("⚠️ 决定未送达 1 件：#68（发给 PR 36） → OwnerA")), widget.join("\\n"));
	append({ sid: "s", kind: "delivery", key: "#68", line: "A", agent: "OwnerA", status: "sent" });
	screen.tick(ui, []);
	assert.ok(!widget.some(l => l.includes("决定未送达")));
	append({ sid: "s", kind: "delivery", key: "#69", line: "A", agent: "direct", status: "failed", error: "在任务会话之外答的", answer: "调查" });
	screen.tick(ui, []);
	assert.ok(widget.some(l => l.includes("#69 → A（排队中）")) && !widget.some(l => l.includes("未送达")));
	append({ sid: "a", kind: "delivery_received", line: "A", keys: ["#69"] });
	screen.tick(ui, []);
	assert.ok(widget.some(l => l.includes("#69 → A（已送达，待确认处理）")));
	assert.deepEqual(wakeReasons(readTable(), { task: "A", since: "", chased: {} }).reasons, []);
`);

deskTest("调度会话登记新任务就写一份后台登记，由常驻服务开会话推进；用户在前台直连它就撤掉登记，后台新开的会话直连时写回会话文件；任务在后台会话里时提示怎么接手", `
	const bg = await import("./background");
	setOn("main", true);
	await start();
	await run("task", { task: "N", done_when: "x" });
	const reg = bg.registrationOf("N");
	assert.deepEqual([reg.session, reg.cwd, reg.start], ["", ctx.cwd, true]);
	assert.equal(readTable().tasks.get("N").agent, "N", "没给名字时按任务名生成");
	await switchTo("fg");
	await commands.get("任务").handler("N", ctx);
	assert.equal(boundTask("fg"), "N");
	assert.equal(bg.registrationOf("N"), undefined);
	assert.deepEqual(events("background_off").map(e => [e.line, e.reason]), [["N", "用户在前台会话直连"]]);

	// 常驻服务为任务新开的后台会话（没有界面，带 DISPATCH_DESK_BACKGROUND）直连：会话文件写回登记，登记不撤
	await run("task", { task: "P", done_when: "x" });
	await switchTo("bgnew");
	process.env.DISPATCH_DESK_BACKGROUND = "P";
	ctx.hasUI = false;
	await commands.get("任务").handler("P", ctx);
	delete process.env.DISPATCH_DESK_BACKGROUND;
	delete ctx.hasUI;
	assert.equal(boundTask("bgnew"), "P");
	assert.equal(bg.registrationOf("P").session, ctx.sessionManager.getSessionFile());

	registerTask("M", "OwnerM");
	const sid = "2026-12-15T00-00-00-000Z_aaaa-bbbb";
	bindTask(sid, "M");
	bg.writeRegistration({ task: "M", session: "/sessions/" + sid + ".jsonl", cwd: "/w", since: new Date().toISOString() });
	await switchTo("fg2");
	await commands.get("任务").handler("M", ctx);
	assert.equal(notices.at(-1), "任务 M 在后台会话里推进：接手用 omp -r aaaa-bbbb");
	assert.equal(boundTask("fg2"), undefined);
`);
