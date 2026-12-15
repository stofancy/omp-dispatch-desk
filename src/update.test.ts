import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function toolTest(name: string, body: string) {
	test(name, () => {
		const root = mkdtempSync(join(tmpdir(), "dispatch-tools-test-"));
		try {
			// 任务表目录在导入时确定，另开进程，不碰本机数据。
			const result = Bun.spawnSync([process.execPath, "-e", `
			import assert from "node:assert/strict";
			import install from "./index";
			import { setOn } from "./switch";
			import { append, readTable } from "./table";

			const schema = { describe: () => schema, optional: () => schema };
			const zod = Object.fromEntries(["array", "enum", "number", "object", "string"].map(k => [k, () => schema]));
			const ctx = { cwd: process.cwd(), isIdle: () => true, sessionManager: { getSessionFile: () => "main.jsonl" }, setInterval() {}, ui: { notify() {} } };
			setOn("main", true);
			// 工具只在调度器模式的会话里注册：先让会话启动
			const on = new Map();
			const tools = new Map();
			const commands = new Map();
			install({ zod, on: (e, f) => on.set(e, f), registerCommand: (n, c) => commands.set(n, c), registerTool: t => tools.set(t.name, t), getSessionName: () => "调度" }, async () => ({ ok: true }));
			await on.get("session_start")({}, ctx);
			const run = (name, p) => tools.get("tasktable_" + name).execute("id", p, undefined, undefined, ctx);
			const task = p => run("task", p);
			const update = p => run("update", p);
			const ask = p => run("ask", p);
			const send = p => tools.get("desk_send").execute("id", p, undefined, undefined, ctx);
			const create = (name = "A") => task({ task: name, agent: name, done_when: "验收结果" });
			const open = p => ask({
				action: "open", task: "A", text: "今天上线吗", checked: "查了已定事项", background: "发布窗口今天关闭",
				options: [{ option: "做", consequence: "今天上线" }, { option: "不做", consequence: "下周再发" }],
				recommend: "做", why: "窗口今天关闭", ...p,
			});
			${body}
			`], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
			expect(result.stderr.toString()).toBe("");
			expect(result.exitCode).toBe(0);
		} finally {
			rmSync(root, { recursive: true });
		}
	});
}

toolTest("tasktable_update 走真实调用路径：合法状态记进任务表，不规范的写法被拒", `
	await update({ task: "A", id: "T1", title: "写测试", state: "进行中", next: "跑测试" });
	await update({ task: "A", id: "T2", title: "等回复", status: "等别人（Bo 回复）", waiting_on: "Bo", waiting_who: ["Bo"], chase: "2026-12-03" });
	const items = readTable().items.get("A");
	assert.equal(items.get("T1").state, "进行中");
	assert.equal(items.get("T2").state, "等别人");
	assert.deepEqual(items.get("T2").waiting_who, ["Bo"]);
	await assert.rejects(update({ task: "A", id: "T3", status: "低优先级" }), /搁置/);
`);

toolTest("超过 120 字的下一步完整落账，摘要保留前 120 字", `
	const { snapshot } = await import("./views");
	await create();
	const next = "核对离线数据".repeat(24) + "尾部验收说明";
	await update({ task: "A", id: "T1", title: "核对数据", state: "进行中", next });
	const l = readTable();
	assert.equal(l.items.get("A").get("T1").next, next);
	const summary = snapshot([], l);
	assert.ok(summary.includes("next: " + next.slice(0, 120) + "…"));
	assert.ok(!summary.includes("尾部验收说明"));
`);

toolTest("已关闭任务的负责 agent 名继续占用，原任务可以更新", `
	await create();
	await task({ task: "A", status: "取消" });
	await assert.rejects(task({ task: "B", agent: "A", done_when: "验收结果" }), {
		message: "owner agent name A is already used by another task (including closed tasks); choose a fresh agent name so session history and costs do not mix",
	});
	assert.equal(readTable().tasks.has("B"), false);
	await task({ task: "A", agent: "A", title: "补充历史任务标题" });
	assert.equal(readTable().tasks.get("A").title, "补充历史任务标题");
`);

toolTest("拒绝登记归属名冲突的新任务，旧任务可以重提交当前 agent", `
	await task({ task: "A", agent: "ProjA", done_when: "验收结果" });
	await assert.rejects(task({ task: "B", agent: "Proj-A", done_when: "验收结果" }), /owner agent name Proj-A is already used/);
	assert.equal(readTable().tasks.has("B"), false);
	append({ sid: "main", kind: "task", line: "B", agent: "ProjA", done_when: "验收结果" });
	await task({ task: "A", agent: "ProjA", title: "补充任务标题" });
	await task({ task: "B", agent: "Proj-A", title: "补充另一任务标题" });
	assert.equal(readTable().tasks.get("A").title, "补充任务标题");
	assert.equal(readTable().tasks.get("B").title, "补充另一任务标题");
`);

toolTest("tasktable_task 保留换名后的曾用名，原任务可以切回", `
	await task({ task: "A", agent: "ProjA", done_when: "验收结果" });
	await task({ task: "A", agent: "ProjA-2" });
	await assert.rejects(task({ task: "B", agent: "ProjA", done_when: "验收结果" }), /owner agent name ProjA is already used/);
	assert.equal(readTable().tasks.has("B"), false);
	await task({ task: "A", agent: "ProjA" });
	assert.equal(readTable().tasks.get("A").agent, "ProjA");
	assert.deepEqual(readTable().tasks.get("A").usedAgents, ["ProjA", "ProjA-2"]);
`);

toolTest("负责 agent 交回时停止写入 unrecorded，等待后台任务的交回仍可补送", `
	const { readFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { dueHandbacks } = await import("./agents");
	const { HELD } = await import("./paths");
	const { EVENTS } = await import("./table");
	await create();
	const sub = { ...ctx, agent: { kind: "sub", id: "A" }, sessionManager: { getSessionFile: () => "main/A.jsonl" } };
	const text = "做完，核对结果已交回";
	await on.get("agent_start")({}, sub);
	await on.get("agent_end")({ awaitingAsyncWork: true, messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }] }, sub);
	const events = readFileSync(EVENTS, "utf8").trim().split("\\n").map(line => JSON.parse(line));
	assert.ok(!events.some(e => e.kind === "unrecorded"));
	assert.deepEqual(dueHandbacks(join(HELD, "main"), Date.now(), 0).map(e => e.text), [text]);
`);

toolTest("任务完成缺正式产出被拒，同次登记产出能通过，关闭后也能补登记", `
	await create();
	append({ sid: "main", kind: "review", line: "A", verdict: "pass" });
	await assert.rejects(task({ task: "A", status: "完成" }), /no formal output/);
	await task({ task: "A", status: "完成", output_add: [{ kind: "结论", title: "已验证" }] });
	await task({ task: "A", output_add: [{ kind: "PR", title: "合入修复", ref: "https://example.org/pr/1" }] });
	assert.equal(readTable().tasks.get("A").status, "完成");
	assert.deepEqual(readTable().tasks.get("A").outputs.map(o => o.title), ["已验证", "合入修复"]);
`);

toolTest("关闭任务与新整频道监听互斥，拒收时不留下产出或提问", `
	await create();
	append({ sid: "main", kind: "review", line: "A", verdict: "pass" });
	const watch_add = ["https://x.slack.com/archives/C0A82JJNUE5"];
	const output_add = [{ kind: "结论", title: "已验证" }];
	for (const status of ["完成", "取消", "不归我们"]) {
		await assert.rejects(task({ task: "A", status, output_add, watch_add }), /whole-channel watch.*approval question/);
		const l = readTable();
		assert.equal(l.tasks.get("A").status, "");
		assert.deepEqual(l.tasks.get("A").outputs, []);
		assert.equal(l.asks.size, 0);
	}
	await task({ task: "A", status: "完成", output_add });
	assert.equal(readTable().tasks.get("A").status, "完成");
`);

toolTest("给已关闭任务补登记整频道监听不会开出提问", `
	await create();
	await task({ task: "A", status: "取消" });
	await assert.rejects(task({ task: "A", watch_add: ["https://x.slack.com/archives/C0A82JJNUE5"] }), /A is closed/);
	const l = readTable();
	assert.deepEqual(l.tasks.get("A").watch, []);
	assert.equal(l.asks.size, 0);
`);

toolTest("纠正只记下来，不再要规则提议、不开提问；已关闭任务的纠正归日常；关闭旧数据里带规则提问的纠正时提问一并关", `
	await create();
	await task({ task: "A", status: "取消" });
	await run("correction", { action: "record", task: "A", text: "你没先确认" });
	let l = readTable();
	assert.equal(l.asks.size, 0);
	assert.equal(l.corrections.get(1).line, "日常");
	append({ sid: "main", kind: "correction", line: "日常", n: 2, text: "旧纠正", rule: "r", ask: 9 });
	append({ sid: "main", kind: "ask", line: "日常", n: 9, text: "规则提议：r" });
	await run("correction", { action: "close", n: 2 });
	l = readTable();
	assert.equal(l.asks.size, 0);
	assert.equal(l.corrections.has(2), false);
`);
toolTest("挂着未合并 PR 的任务记不成完成、取消、不归我们；同次撤下 watch 后能取消；PR 合并后能完成", `
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const home = process.env.DISPATCH_DESK_HOME;
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "gh"), "#!/bin/sh\\ncat " + join(home, "gh.json") + "\\n", { mode: 0o755 });
	process.env.PATH = bin + ":" + process.env.PATH;
	const gh = body => writeFileSync(join(home, "gh.json"), body);
	gh('{"state":"open","merged_at":null}');
	await create();
	await task({ task: "A", watch_add: ["https://github.com/o/r/pull/7"] });
	append({ sid: "main", kind: "review", line: "A", verdict: "pass" });
	for (const status of ["完成", "取消", "不归我们"]) await assert.rejects(task({ task: "A", status, output_add: [{ kind: "结论", title: "x" }] }), /cannot close as .*github.com\\/o\\/r\\/pull\\/7 \\(open; attached via watch\\)/);
	gh('{"state":""}');
	await assert.rejects(task({ task: "A", status: "取消" }), /state unreadable/);
	await create("B");
	await update({ task: "B", id: "T1", title: "等合并", state: "完成", pr: "https://github.com/o/r/pull/8" });
	gh('{"state":"open","merged_at":null}');
	await assert.rejects(task({ task: "B", status: "取消" }), /pull\\/8 .*attached via T1/);
	await task({ task: "A", status: "取消", watch_remove: ["https://github.com/o/r/pull/7"] });
	assert.equal(readTable().tasks.get("A").status, "取消");
	gh('{"state":"closed","merged_at":"2026-12-01T00:00:00Z"}');
	await task({ task: "B", status: "取消" });
	assert.equal(readTable().tasks.get("B").status, "取消");
`);

toolTest("等待 gh 现查期间另一调用挂上新未合并 PR，写入前重读并拦截关闭", `
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const home = process.env.DISPATCH_DESK_HOME;
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "gh"), [
		"#!/bin/sh",
		"case \\"$2\\" in",
		"  *pulls/1) sleep 0.15; printf '{\\"state\\":\\"closed\\",\\"merged_at\\":\\"2026-12-01T00:00:00Z\\"}' ;;",
		"  *) printf '{\\"state\\":\\"open\\",\\"merged_at\\":null}' ;;",
		"esac",
	].join("\\n") + "\\n", { mode: 0o755 });
	process.env.PATH = bin + ":" + process.env.PATH;
	await create("C");
	await task({ task: "C", watch_add: ["https://github.com/o/r/pull/1"] });
	const closing = task({ task: "C", status: "取消" });
	await new Promise(r => setTimeout(r, 30));
	await task({ task: "C", watch_add: ["https://github.com/o/r/pull/2"] });
	await assert.rejects(closing, /pull\\/2 .*open/);
	assert.notEqual(readTable().tasks.get("C").status, "取消");
`);

toolTest("取消任务前必须关掉或改挂没答的提问", `
	await create();
	await open();
	await assert.rejects(task({ task: "A", status: "取消" }), /unanswered questions: #1.*action=move/);
`);

toolTest("提问改挂后归到新任务及指定事项，无效事项号会列出已有事项", `
	await create();
	await create("B");
	await update({ task: "B", id: "T2", title: "核对结果", state: "进行中" });
	await open();
	await assert.rejects(ask({ action: "move", n: 1, task: "B", item: "T9" }), /B has no item T9; items: T2/);
	await ask({ action: "move", n: 1, task: "B", item: "T2" });
	const moved = readTable().asks.get(1);
	assert.equal(moved.line, "B");
	assert.equal(moved.item, "T2");
	await ask({ action: "move", n: 1, task: "A" });
	assert.equal(readTable().asks.get(1).line, "A");
	assert.equal(readTable().asks.get(1).item, undefined);
`);

toolTest("已关闭任务不能再开提问或接收改挂", `
	await create();
	await task({ task: "A", status: "取消" });
	await assert.rejects(open(), /A is closed/);
	await open({ task: "日常" });
	await assert.rejects(ask({ action: "move", n: 1, task: "A" }), /A is closed/);
`);

toolTest("任务有未关事项时，开提问未指明事项才提示补挂", `
	await update({ task: "A", id: "T1", title: "核对结果", state: "进行中" });
	const unlinked = await open();
	assert.match(unlinked.content[0].text, /action=move n=1 item=<item id>/);
	await assert.rejects(open({ item: "T9" }), /A has no item T9; items: T1/);
	const linked = await open({ item: "T1" });
	assert.doesNotMatch(linked.content[0].text, /action=move/);
`);

toolTest("登记成环的事项先后关系被拒", `
	await update({ task: "A", id: "T1", state: "进行中" });
	await update({ task: "A", id: "T2", state: "搁置", after_add: ["T1"] });
	await assert.rejects(update({ task: "A", id: "T1", after_add: ["T2"] }), /would create a cycle/);
`);

toolTest("下一步提到已有事项但没有登记依赖时，返回文字提示 after_add", `
	await update({ task: "A", id: "T1", state: "进行中" });
	const result = await update({ task: "A", id: "T2", state: "搁置", next: "等 T1 完成" });
	assert.match(result.content[0].text, /^recorded A\\/T2\\nThis update mentions T1\\..*after_add/);
	const linked = await update({ task: "A", id: "T2", next: "等 T1 完成", after_add: ["T1"] });
	assert.equal(linked.content[0].text, "recorded A/T2");
`);

test("整频道监听：tasktable_task 先登记提问不生效（只加频道时也返回提问编号）；模型 close/decide 不能启用；用户编号短答「批准」才写进盯办", () => {
	const root = mkdtempSync(join(tmpdir(), "dispatch-chan-test-"));
	try {
		const result = Bun.spawnSync([process.execPath, "-e", `
			import assert from "node:assert/strict";
			import install from "./index";
			import { setOn } from "./switch";
			import { readTable } from "./table";
			const schema = { describe: () => schema, optional: () => schema };
			const zod = Object.fromEntries(["array", "enum", "number", "object", "string"].map(k => [k, () => schema]));
			const ctx = { cwd: process.cwd(), isIdle: () => true, sessionManager: { getSessionFile: () => "main.jsonl" }, setInterval() {}, ui: { notify() {} } };
			setOn("main", true);
			const on = new Map(), tools = new Map();
			install({ zod, on: (e, f) => on.set(e, f), registerCommand() {}, registerTool: t => tools.set(t.name, t), getSessionName: () => "调度" }, async () => ({ ok: true }))
			await on.get("session_start")({}, ctx);
			const task = p => tools.get("tasktable_task").execute("id", p, undefined, undefined, ctx);
			const ask = p => tools.get("tasktable_ask").execute("id", p, undefined, undefined, ctx);
			const CH = "https://x.slack.com/archives/C0A82JJNUE5", TH = "https://x.slack.com/archives/C0A82JJNUE5/p1796266960570799";
			const watch = t => readTable().tasks.get(t).watch;
			const open = () => [...readTable().asks.keys()][0];
			await task({ task: "T", agent: "ownerT", done_when: "x", watch_add: [CH, TH] });
			assert.deepEqual(watch("T"), [TH]);
			await ask({ action: "close", n: open(), outcome: "批准" }); // 模型不能启用
			assert.deepEqual(watch("T"), [TH]);
			const r = await task({ task: "T", watch_add: [CH] }); // 只加频道：返回提问编号、不报 nothing to change
			assert.match(r.content[0].text, /question [0-9]+/);
			await ask({ action: "decide", n: open(), text: "批准" });
			assert.deepEqual(watch("T"), [TH]);
			const r2 = await task({ task: "T", watch_add: [CH] });
			const n = readTable().lastAsk;
			await on.get("input")({ text: n + " 批准" }, ctx); // 用户本人的编号短答
			assert.deepEqual(watch("T"), [TH, CH]);
		`], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
	} finally {
		rmSync(root, { recursive: true });
	}
});

toolTest("外部 worker 需显式启用；只用 OMP 原生登记并返回实际 agent ID", `
	const { writeFileSync } = await import("node:fs");
	const call = (p = { harness: "codex", name: "Worker", brief: "只读核对" }) => tools.get("dispatch_harness").execute("id", p, undefined, undefined, ctx);
	await assert.rejects(call(), /未启用/);
	writeFileSync(process.env.DISPATCH_DESK_HOME + "/config.json", JSON.stringify({ external_workers: ["codex"] }));
	await assert.rejects(call(), /ctx.startAgent/);
	let registered;
	ctx.startAgent = async (spec, run) => {
		assert.equal(typeof run, "function");
		registered = spec;
		return { id: "Worker2", jobId: "Worker2-1", close() {} };
	};
	const result = await call();
	assert.equal(registered.agent, "codex");
	assert.ok(registered.task.startsWith("只读核对"));
	assert.ok(result.content[0].text.includes("agent://Worker2"));
	assert.deepEqual(result.details, { id: "Worker2", jobId: "Worker2-1" });
	await assert.rejects(call({ harness: "agy", name: "Other", brief: "只读" }), /未启用/);
	setOn("main", false);
	await assert.rejects(call(), /dispatcher mode is off/);
`);

toolTest("新派活需交付物和验收条件；既有任务的短消息直接转交", `
	await create("A");
	const call = (toolName, input) => on.get("tool_call")({ toolName, input }, ctx);
	const r = await call("task", { context: "交付物：报告", tasks: [{ name: "A", task: "做" }] });
	assert.equal(r.block, true);
	assert.match(r.reason, /验收条件/);
	assert.equal(await call("task", { context: "交付物：报告\\n验收条件：测试都过", tasks: [{ name: "A", task: "做" }] }), undefined);
	assert.equal(await call("write", { path: "agent://A", content: "现在开始" }), undefined);
	assert.equal(await call("task", { tasks: [{ name: "Other", task: "去看看" }] }), undefined);
`);
toolTest("模型转述的「放行」不算：tasktable_ask decide 拒记、卡片留着；用户本人的编号短答才放行", `
	const { writeFileSync } = await import("node:fs");
	const file = process.env.DISPATCH_DESK_HOME + "/draft.md";
	writeFileSync(file, "终稿 A");
	await task({ task: "A", agent: "TaskA", done_when: "x" });
	const queue = () => send({ task: "A", file, to: "CNP-1", purpose: "回复工单" });
	await queue();
	const n = readTable().lastAsk;
	await ask({ action: "decide", n, text: "不放行" });
	assert.equal(readTable().releases.has(n), false);
	assert.equal(readTable().asks.has(n), false, "不放行照常记决定、关卡");
	writeFileSync(file, "终稿 A2");
	await queue();
	const m = readTable().lastAsk;
	const r = await ask({ action: "decide", n: m, text: "放行" });
	assert.match(r.content[0].text, /not recorded/);
	assert.equal(readTable().releases.has(m), false);
	assert.equal(readTable().asks.has(m), true, "卡片留着等用户本人答");
	await on.get("input")({ text: m + " 放行" }, ctx);
	const l = readTable();
	assert.equal(l.releases.has(m), true);
	assert.equal(l.releases.get(m).hash, l.sends.get(m).send.hash);
`);

toolTest("编号决定走原生定向投递，问题关闭后重复输入不会再投一次", `
	await create();
	await open({});
	const sends = [];
	const live = {
		sessionFile: "main.jsonl",
		getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: async (_id, p) => { sends.push(p); return {}; } }),
	};
	install({
		zod, on: (e, f) => on.set(e, f), registerCommand() {}, registerTool() {}, getSessionName: () => "调度",
		pi: { MAIN_AGENT_ID: "Main", AgentRegistry: { global: () => ({ get: id => id === "Main" ? { kind: "main", session: live } : { sessionFile: "main/A.jsonl" } }) } },
	});
	await on.get("session_start")({}, ctx);
	const n = [...readTable().asks.keys()][0];
	assert.deepEqual(await on.get("input")({ text: n + " 做" }, ctx), { handled: true });
	await on.get("input")({ text: n + " 做" }, ctx);
	assert.equal(readTable().asks.size, 0);
	assert.deepEqual(sends, [{ path: "agent://A", content: "用户决定 #" + n + "（今天上线吗）：\\n做" }]);
`);

toolTest("终端纯编号短答不开主会话轮：不认领收件箱，消息留给下一轮", `
	const { mkdirSync, writeFileSync, readdirSync } = await import("node:fs");
	const { INBOX_NEW } = await import("./paths");
	await create();
	await open({});
	mkdirSync(INBOX_NEW, { recursive: true });
	writeFileSync(INBOX_NEW + "/0001-slack-a.json", JSON.stringify({ source: "slack", who: "Kyle", where: "#t", text: "PR 可以合了吗？" }));
	const n = [...readTable().asks.keys()][0];
	assert.deepEqual(await on.get("input")({ text: n + " 做" }, ctx), { handled: true });
	assert.deepEqual(readdirSync(INBOX_NEW), ["0001-slack-a.json"]);
`);

toolTest("决定送不到负责人：记 delivery(failed)，视图与主会话/负责人任务卡均可见，无关事项更新不误清，显式 ack_decisions 按条消除；已关闭任务的提问照样投给负责人", `
	const { readFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { VIEWS, taskCard } = await import("./views");
	await create();
	await open({});
	const n = [...readTable().asks.keys()][0];
	append({ sid: "s", kind: "task", line: "A", status: "完成" }); // 直接记账绕过关单校验：模拟任务已关、提问还开着
	await on.get("input")({ text: n + " 做" }, ctx); // 测试宿主没有 AgentRegistry：送不到
	const l = readTable();
	assert.equal(l.undelivered.get("A")?.length, 1);
	assert.match(taskCard(l.tasks.get("A"), l, "owner"), /未送达的用户决定.*今天上线吗.*：做/);
	assert.match(taskCard(l.tasks.get("A"), l, "main"), /未送达的用户决定.*今天上线吗.*：做/);
	assert.match(readFileSync(join(VIEWS, "A.md"), "utf8"), /未送达或待核对的用户决定[\\s\\S]*今天上线吗.*：做/);
	assert.match(readFileSync(join(VIEWS, "总览.md"), "utf8"), /未送达或待核对的用户决定[\\s\\S]*今天上线吗.*：做/);
	// 负责人更新无关事项不清空未送达决定
	await update({ task: "A", id: "T1", title: "无关进展", state: "进行中" });
	assert.equal(readTable().undelivered.get("A")?.length, 1);
	// 显式传 ack_decisions 后才消除该条
	await task({ task: "A", ack_decisions: ["#" + n] });
	assert.equal(readTable().undelivered.get("A"), undefined);
`);

toolTest("异步投递挂起期间：ask_close 与 delivery(pending) 已同步落盘，重启可见待核对；回执返回后写 sent 自动清除", `
	const { readFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { VIEWS, snapshot } = await import("./views");
	await create();
	await open({});
	let release;
	const inFlight = new Promise(r => { release = r; });
	const live = {
		sessionFile: "main.jsonl",
		getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: async () => inFlight }),
	};
	install({
		zod, on: (e, f) => on.set(e, f), registerCommand() {}, registerTool() {}, getSessionName: () => "调度",
		pi: { MAIN_AGENT_ID: "Main", AgentRegistry: { global: () => ({ get: id => id === "Main" ? { kind: "main", session: live } : { sessionFile: "main/A.jsonl" } }) } },
	});
	await on.get("session_start")({}, ctx);
	const n = [...readTable().asks.keys()][0];
	const pendingPromise = on.get("input")({ text: n + " 做" }, ctx);
	// write.execute 尚未返回（模拟进程此时退出/崩溃）：账本已有 ask_close 和 delivery(pending)
	const mid = readTable();
	assert.equal(mid.asks.size, 0);
	assert.equal(mid.undelivered.get("A")?.length, 1);
	assert.equal(mid.undelivered.get("A")[0].status, "pending");
	assert.match(readFileSync(join(VIEWS, "A.md"), "utf8"), /送达结果待核对的用户决定/);
	assert.match(snapshot([], mid), /delivery status unknown/);
	// 回执正常返回后写入 sent，pending 清除
	release({});
	await pendingPromise;
	assert.equal(readTable().undelivered.get("A"), undefined);
`);

toolTest("面板端到端：A 版打开后文件改成 B 版，滚动重绘后点选以及 e 自己写输入同名选项均被拒收且不记账", `
	const { writeFileSync } = await import("node:fs");
	const { reportPath } = await import("./pending");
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
	await create();
	await open({});
	const askBefore = [...readTable().asks.values()][0];
	const file = reportPath(askBefore.report);
	const doc = consequence => [
		"要你定：今天上线吗",
		"- 做 → " + consequence,
		"- 不做 → 下周再发",
		"推荐：做",
		"理由：窗口今天关闭",
		"",
		...Array.from({ length: 16 }, (_, i) => "详情第 " + (i + 1) + " 行：" + consequence),
	].join("\\n");
	writeFileSync(file, doc("A 版后果"));

	const notices = [];
	const actions = [
		// 第 1 次打开面板：先画 A 版 → 磁盘改成 B 版 → 滚动触发重绘 → 点选「做」（应被拦截）
		async canvas => {
			canvas.paint(100);
			writeFileSync(file, doc("B 版后果"));
			canvas.onKey({ id: "pageDown" });
			canvas.paint(100);
			return { t: "pick", option: "做" };
		},
		// 第 2 次（已刷新为 B 版）：打开面板选 e 自己写；在输入框等待时磁盘改成 C 版，用户输入同名选项「做」（应被拦截）
		async canvas => {
			canvas.paint(100);
			return { t: "text" };
		},
		// 第 3 次：关闭面板
		async () => ({ t: "close" }),
	];
	let step = 0;
	ctx.ui = {
		notify(msg) { notices.push(msg); },
		async custom(factory) {
			let resolved;
			const node = factory({ requestRender() {} }, {}, {}, v => { resolved = v; });
			const act = await actions[step++](node);
			return resolved ?? act;
		},
		async input() {
			writeFileSync(file, doc("C 版后果"));
			return "做";
		},
	};
	await commands.get("待定").handler("", ctx);
	assert.equal(readTable().asks.size, 1, "两次版本漂移均未关闭提问");
	assert.equal(readTable().decisions.length, 0, "两次版本漂移均未写入 decision");
	assert.equal(notices.filter(m => m.includes("刚更新过")).length, 2, "pick 与 text 均触发版本漂移提示");
`);

toolTest("面板端到端：汇报文件未改、仅将提问从 A 迁移到 B 时，旧画面 pick 与 text 均不落账也不投递给 B", `
	Bun.plugin({
		name: "mock-pi-tui-move",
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
	const sends = [];
	const live = {
		sessionFile: "main.jsonl",
		getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: async (_id, p) => { sends.push(p); return {}; } }),
	};
	const hostCommands = new Map();
	install({
		zod, on: (e, f) => on.set(e, f), registerCommand: (n, c) => hostCommands.set(n, c), registerTool: t => tools.set(t.name, t), getSessionName: () => "调度",
		pi: { MAIN_AGENT_ID: "Main", AgentRegistry: { global: () => ({ get: id => id === "Main" ? { kind: "main", session: live } : { sessionFile: "main/" + id + ".jsonl" } }) } },
	});
	await on.get("session_start")({}, ctx);
	await create("A");
	await create("B");
	await create("C");
	await open({ task: "A" });
	const n = [...readTable().asks.keys()][0];
	const notices = [];
	let step = 0;
	ctx.ui = {
		notify(msg) { notices.push(msg); },
		async custom(factory) {
			const node = factory({ requestRender() {} }, {}, {}, () => {});
			node.paint(100);
			if (step === 0) {
				step++;
				await ask({ action: "move", n, task: "B" }); // 文件未改，仅从 A 迁到 B
				return { t: "pick", option: "做" };
			}
			if (step === 1) {
				step++;
				return { t: "text" };
			}
			return { t: "close" };
		},
		async input() {
			await ask({ action: "move", n, task: "C" }); // 输入期间再从 B 迁到 C
			return "做";
		},
	};
	await hostCommands.get("待定").handler("", ctx);
	assert.equal(readTable().asks.get(n)?.line, "C", "提问保持未关且归属最新任务 C");
	assert.equal(readTable().decisions.length, 0, "旧画面未写入任何 decision");
	assert.deepEqual(sends, [], "未向迁移后的负责人投递");
	assert.equal(notices.filter(m => m.includes("刚改挂或变更过")).length, 2, "pick 与 text 均触发改挂刷新提示");
`);

toolTest("面板端到端：同一无编号事项先投递失败、再更新并拍板成功，第一条失败记录保留且可按独立 decision_id 单独核销", `
	const { writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	Bun.plugin({
		name: "mock-pi-tui-item-delivery",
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
	let failNext = true;
	const sends = [];
	const live = {
		sessionFile: "main.jsonl",
		getEnabledToolNames: () => ["write"],
		getToolByName: () => ({
			execute: async (_id, p) => {
				if (failNext) return { isError: true, content: [{ type: "text", text: "owner busy" }] };
				sends.push(p);
				return {};
			},
		}),
	};
	const hostCommands = new Map();
	install({
		zod, on: (e, f) => on.set(e, f), registerCommand: (n, c) => hostCommands.set(n, c), registerTool: t => tools.set(t.name, t), getSessionName: () => "调度",
		pi: { MAIN_AGENT_ID: "Main", AgentRegistry: { global: () => ({ get: id => id === "Main" ? { kind: "main", session: live } : { sessionFile: "main/" + id + ".jsonl" } }) } },
	});
	await on.get("session_start")({}, ctx);
	await create("A");
	const report = join(process.env.DISPATCH_DESK_HOME, "item-t2.md");
	// 调度模式下事项的「要你定」只经编号提问拍板；面板上直接作答的是「要你做」
	writeFileSync(report, "要你做：第一轮发版审批\\n在哪：发版控制台\\n不做会怎样：发不了版\\n\\n第一轮正文\\n");
	await update({ task: "A", id: "T2", title: "发版审批", state: "等你", report });
	ctx.ui = {
		notify() {},
		async custom(factory) {
			const node = factory({ requestRender() {} }, {}, {}, () => {});
			node.paint(100);
			return { t: "done" };
		},
	};
	// 第 1 次拍板：投递失败
	await hostCommands.get("待定").handler("", ctx);
	const afterFirst = readTable();
	assert.equal(afterFirst.decisions.length, 1);
	const firstId = afterFirst.decisions[0].decision_id;
	assert.match(firstId, /^A\\/T2#[0-9a-f]{8}$/);
	assert.equal(afterFirst.undelivered.get("A")?.length, 1);
	assert.equal(afterFirst.undelivered.get("A")[0].key, firstId);
	assert.equal(afterFirst.undelivered.get("A")[0].label, "A/T2");

	// 负责人更新同一事项 T2（新一轮「等你」），第 2 次拍板投递成功
	await new Promise(r => setTimeout(r, 5));
	writeFileSync(report, "要你做：第二轮发版审批\\n在哪：发版控制台\\n不做会怎样：发不了版\\n\\n第二轮正文\\n");
	await update({ task: "A", id: "T2", title: "发版审批", state: "等你", report });
	failNext = false;
	ctx.ui = {
		notify() {},
		async custom(factory) {
			const node = factory({ requestRender() {} }, {}, {}, () => {});
			node.paint(100);
			return { t: "done" };
		},
	};
	await hostCommands.get("待定").handler("", ctx);
	const afterSecond = readTable();
	assert.equal(afterSecond.decisions.length, 2);
	const secondId = afterSecond.decisions[1].decision_id;
	assert.notEqual(secondId, firstId, "两次无编号决定拥有各自独立的 decision_id");
	assert.deepEqual(sends, [{ path: "agent://A", content: "用户决定 A/T2：\\n已完成" }]);
	// 第 1 条失败记录仍保留，未被第 2 条的 pending/sent 覆盖或清除
	assert.equal(afterSecond.undelivered.get("A")?.length, 1);
	assert.equal(afterSecond.undelivered.get("A")[0].key, firstId);
	assert.equal(afterSecond.undelivered.get("A")[0].answer, "已完成");
	// 单独核销第 1 条
	await task({ task: "A", ack_decisions: [firstId] });
	assert.equal(readTable().undelivered.get("A"), undefined);
`);

test("汇报投递中途异常退出后重启：已送出的第 1 条不重送，未送出的第 2 条重启后正常补送", () => {
	const root = mkdtempSync(join(tmpdir(), "dispatch-report-crash-"));
	try {
		const result = Bun.spawnSync([process.execPath, "-e", `
			import assert from "node:assert/strict";
			import { writeFileSync } from "node:fs";
			import { join } from "node:path";
			import install from "./index";
			import { setOn } from "./switch";
			import { append, readTable } from "./table";

			const schema = { describe: () => schema, optional: () => schema };
			const zod = Object.fromEntries(["array", "enum", "number", "object", "string"].map(k => [k, () => schema]));
			setOn("main", true);

			// 模拟第一轮进程：送出第 1 条后在第 2 条抛错（模拟中途退出/失败）
			const delivered1 = [];
			let tick1;
			const on1 = new Map();
			const ctx1 = {
				cwd: process.cwd(),
				isIdle: () => true,
				sessionManager: { getSessionFile: () => "main.jsonl" },
				setInterval(fn) { tick1 = fn; },
				ui: { notify() {}, setStatus() {}, setWidget() {} },
			};
			install({
				zod,
				on: (e, f) => on1.set(e, f),
				registerCommand() {},
				registerTool() {},
				getSessionName: () => "调度",
				sendMessage(msg) {
					if (delivered1.length === 1) throw new Error("simulated crash before second notice");
					delivered1.push(msg.content);
				},
			}, async () => ({ ok: true }));
			await on1.get("session_start")({}, ctx1);
			// 第一拍先建立 notice start 基线
			await tick1();
			assert.equal(readTable().noticeFrom !== undefined, true);

			const fileA = join(process.env.DISPATCH_DESK_HOME, "a.md");
			const fileB = join(process.env.DISPATCH_DESK_HOME, "b.md");
			writeFileSync(fileA, "A 汇报内容");
			writeFileSync(fileB, "B 汇报内容");
			await new Promise(r => setTimeout(r, 5));
			append({ sid: "main", kind: "task", line: "A", agent: "OwnerA", done_when: "ok", report: fileA });
			append({ sid: "main", kind: "task", line: "B", agent: "OwnerB", done_when: "ok", report: fileB });

			await tick1();
			assert.equal(delivered1.length, 1);
			assert.ok(delivered1[0].includes("A 汇报内容"));
			const mid = readTable();
			assert.equal(mid.notified.has("report:A/"), true, "第 1 条送出后立即落盘");
			assert.equal(mid.notified.has("report:B/"), false, "第 2 条失败时未提前标记已送达");

			// 模拟重启后的新进程：再次 tick，第 1 条不重复，第 2 条补送并落盘
			const delivered2 = [];
			let tick2;
			const on2 = new Map();
			const ctx2 = {
				cwd: process.cwd(),
				isIdle: () => true,
				sessionManager: { getSessionFile: () => "main.jsonl" },
				setInterval(fn) { tick2 = fn; },
				ui: { notify() {}, setStatus() {}, setWidget() {} },
			};
			install({
				zod,
				on: (e, f) => on2.set(e, f),
				registerCommand() {},
				registerTool() {},
				getSessionName: () => "调度",
				sendMessage(msg) {
					delivered2.push(msg.content);
				},
			}, async () => ({ ok: true }));
			await on2.get("session_start")({}, ctx2);
			await tick2();
			assert.equal(delivered2.length, 1);
			assert.ok(delivered2[0].includes("B 汇报内容"));
			assert.ok(!delivered2[0].includes("A 汇报内容"));
			const after = readTable();
			assert.equal(after.notified.has("report:A/"), true);
			assert.equal(after.notified.has("report:B/"), true);
			// 再跑一拍完全安静
			await tick2();
			assert.equal(delivered2.length, 1);
		`], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
	} finally {
		rmSync(root, { recursive: true });
	}
});

toolTest("批示台端到端：(E)自定义批复直接落账并移出批示台（含无编号事项与发件箱退回修改不放行）；(C)发会话追问收起批示台并保留原项", `
	const { writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { pendingList } = await import("./pending");
	Bun.plugin({
		name: "mock-pi-tui-pishitai",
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
	const sends = [];
	const userMessages = [];
	const notices = [];
	let nextSendUserError = null;
	const live = {
		sessionFile: "main.jsonl",
		getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: async (_id, p) => { sends.push(p); return {}; } }),
	};
	const hostCommands = new Map();
	install({
		zod,
		on: (e, f) => on.set(e, f),
		registerCommand: (n, c) => hostCommands.set(n, c),
		registerTool: t => tools.set(t.name, t),
		getSessionName: () => "调度",
		sendUserMessage: async (msg, opts) => {
			if (nextSendUserError) {
				const err = nextSendUserError;
				nextSendUserError = null;
				throw err;
			}
			userMessages.push({ msg, opts });
		},
		pi: { MAIN_AGENT_ID: "Main", AgentRegistry: { global: () => ({ get: id => id === "Main" ? { kind: "main", session: live } : { sessionFile: "main/" + id + ".jsonl" } }) } },
	});
	await on.get("session_start")({}, ctx);
	await create("A");

	// 1) 带编号提问：(C)会话追问遇到 OMP 队列拒收（reject）时不报成功、不收起批示台、保留原项与追问草稿，重发成功才收起
	await open({ task: "A", text: "是否切灰度" });
	const askN = readTable().lastAsk;
	let customOpens = 0;
	const editorPrefills = [];
	nextSendUserError = new Error("PromptDroppedError: queue busy");
	const chatActions = [{ t: "chat" }, { t: "chat" }];
	ctx.ui = {
		notify(m, level) { notices.push({ m, level }); },
		async custom(factory) {
			customOpens++;
			factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
			return chatActions.shift() ?? { t: "close" };
		},
		async input() {
			return "这版会影响移动端吗？";
		},
		async editor(_title, prefill) {
			editorPrefills.push(prefill);
			return prefill + "（重试）";
		},
	};
	await hostCommands.get("批示").handler("", ctx);
	assert.equal(customOpens, 2, "首次拒收后恢复到原卡不关批示台，第二次发送成功后立即收起");
	assert.deepEqual(editorPrefills, ["这版会影响移动端吗？"], "拒收后草稿完整保留，再次按 (C) 预填到编辑器");
	assert.equal(notices.filter(n => n.level === "warning" && n.m.includes("追问未发出")).length, 1, "首次拒收发出警告并提示草稿已保留");
	assert.equal(notices.filter(n => n.m.includes("已将追问发到当前会话")).length, 1, "仅在第二次 OMP 接收确认后报成功");
	assert.equal(userMessages.length, 1);
	assert.equal(userMessages[0].msg, askN + " 这版会影响移动端吗？（重试）");
	assert.deepEqual(userMessages[0].opts, { deliverAs: "followUp" }, "追问统一走 followUp 入队，空闲时也不阻塞等整轮回复");
	assert.equal(readTable().asks.has(askN), true, "发会话追问后提问仍保留在批示台");

	// 2) 同一提问：选 (E)自定义批复 输入留空不动，再输入自由文本 -> 立即落账、定向投递并移出批示台
	const inputs = ["   ", "先切 10% 灰度，明早再全量"];
	const actions = [{ t: "text" }, { t: "text" }];
	ctx.ui = {
		notify(m, level) { notices.push({ m, level }); },
		async custom(factory) {
			factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
			return actions.shift() ?? { t: "close" };
		},
		async input() {
			return inputs.shift();
		},
	};
	await hostCommands.get("批示").handler("", ctx);
	assert.equal(readTable().asks.has(askN), false, "自由文本自定义批复立刻关闭提问");
	assert.equal(pendingList(readTable()).length, 0, "批示台已清空");
	assert.equal(userMessages.length, 1, "自定义批复不往主会话发多余消息");
	assert.deepEqual(sends.at(-1), { path: "agent://A", content: "用户决定 #" + askN + "（是否切灰度）：\\n先切 10% 灰度，明早再全量" });
	assert.equal(readTable().decisions.at(-1).text, "是否切灰度 → 先切 10% 灰度，明早再全量");

	// 3) 无编号事项：选 (E)自定义批复 输入自由文本 -> 立刻落账并移出批示台
	const rep = join(process.env.DISPATCH_DESK_HOME, "item-custom.md");
	writeFileSync(rep, "要你做：手动核对日志\\n在哪：终端\\n不做会怎样：阻塞发布\\n");
	await update({ task: "A", id: "T5", title: "手动核对日志", state: "等你", report: rep });
	assert.equal(pendingList(readTable()).length, 1);
	ctx.ui = {
		notify(m, level) { notices.push({ m, level }); },
		async custom(factory) {
			factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
			return { t: "text" };
		},
		async input() {
			return "已核对完毕并附到工单";
		},
	};
	await hostCommands.get("批示").handler("", ctx);
	assert.equal(pendingList(readTable()).length, 0, "无编号事项自定义批复后立刻移出批示台");
	assert.equal(readTable().decisions.at(-1).text, "手动核对日志 → 已核对完毕并附到工单");
	assert.equal(sends.at(-1).content, "用户决定 A/T5：\\n已核对完毕并附到工单");

	// 4) 发件箱待放行项（含 class）：(E)退回修改固定为退回重拟，输入普通意见、「放行」「发」「整类放行」均绝不写 release_hash 或 release_class；面板明确选「放行」才放行
	for (const [idx, reply] of ["把时间改成明早 10 点再重提", "放行", "发", "整类放行"].entries()) {
		const draft = join(process.env.DISPATCH_DESK_HOME, "draft-send-" + idx + ".md");
		writeFileSync(draft, "大家好，今晚发布 v" + idx + "。");
		await send({ task: "A", file: draft, to: "CNP-2", purpose: "发版通知", class: "daily-release" });
		const sendN = readTable().lastAsk;
		ctx.ui = {
			notify(m, level) { notices.push({ m, level }); },
			async custom(factory) {
				factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
				return { t: "text" };
			},
			async input() {
				return reply;
			},
		};
		const beforeNotice = notices.length;
		await hostCommands.get("批示").handler("", ctx);
		const afterSend = readTable();
		assert.equal(afterSend.asks.has(sendN), false, "退回修改关闭旧待放行卡：" + reply);
		assert.equal(afterSend.releases.has(sendN), false, "(E)退回修改输入「" + reply + "」绝不记 release_hash");
		assert.equal(afterSend.classReleases.size, 0, "(E)退回修改输入「" + reply + "」绝不记 release_class");
		assert.ok(notices.slice(beforeNotice).some(n => n.m.includes("未放行")), "退回修改明确提示未放行：" + reply);
		assert.ok(sends.at(-1).content.includes(reply));
	}

	// 明确走面板 (1)放行 选项：照常记录 release_hash
	const okDraft = join(process.env.DISPATCH_DESK_HOME, "draft-send-ok.md");
	writeFileSync(okDraft, "最终确认发布稿。");
	await send({ task: "A", file: okDraft, to: "CNP-2", purpose: "发版通知", class: "daily-release" });
	const okN = readTable().lastAsk;
	ctx.ui = {
		notify(m, level) { notices.push({ m, level }); },
		async custom(factory) {
			factory({ requestRender() {} }, {}, {}, () => {}).paint(100);
			return { t: "pick", option: "放行" };
		},
	};
	await hostCommands.get("批示").handler("", ctx);
	assert.equal(readTable().releases.has(okN), true, "面板明确选放行照常写 release_hash");
	assert.equal(readTable().classReleases.size, 0, "单次放行不扩大为整类放行");
`);

toolTest("负责 agent 有作业但会话没打开：omp 回执「not started yet」只是进了内存队列，决定保持待核对，不记已送达", `
	await create();
	await open({});
	const notes = [];
	ctx.ui = { notify: (m, level) => notes.push([m, level]) };
	const live = {
		sessionFile: "main.jsonl",
		getEnabledToolNames: () => ["write"],
		getToolByName: () => ({ execute: async () => ({ content: [{ type: "text", text: "Queued for A (not started yet; delivered when it starts)." }] }) }),
	};
	install({
		zod, on: (e, f) => on.set(e, f), registerCommand() {}, registerTool() {}, getSessionName: () => "调度",
		pi: { MAIN_AGENT_ID: "Main", AgentRegistry: { global: () => ({ get: id => id === "Main" ? { kind: "main", session: live } : { sessionFile: "main/A.jsonl" } }) } },
	});
	await on.get("session_start")({}, ctx);
	const n = [...readTable().asks.keys()][0];
	await on.get("input")({ text: n + " 做" }, ctx);
	const list = readTable().undelivered.get("A") ?? [];
	assert.deepEqual(list.map(u => [u.key, u.status]), [["#" + n, "pending"]]);
	assert.ok(notes.some(([m, level]) => level === "warning" && m.includes("已排队，待 A 启动后送达")), JSON.stringify(notes));
	assert.ok(!notes.some(([m]) => m.includes("已送达")));
`);

// ---------- 12-13 请示盘点的回归场景（事件形状照当天的任务表） ----------
const DEDUPE_PRELUDE = `
	const { writeFileSync, mkdirSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { pendingList } = await import("./pending");
	const HOME = process.env.DISPATCH_DESK_HOME;
	const cards = () => pendingList(readTable()).map(p => p.key);
	await create("P");
`;

toolTest("场景一：一次审批覆盖三个事项（父仓 T2/T3/T5 共用一份汇报），事项不各自出卡，三次登记得到同一个编号，用户只答一次", DEDUPE_PRELUDE + `
	const report = join(HOME, "T2.md");
	writeFileSync(report, "要你定：批准父仓整理的三项远端写入？\\n- 全批 → 推送并开 PR\\n- 不批 → 停在本地\\n推荐：全批（都可撤回）\\n\\n正文\\n");
	for (const id of ["T2", "T3", "T5"]) await update({ task: "P", id, title: id, state: "等你", report });
	assert.deepEqual(cards(), [], "调度模式下事项的「要你定」块不自己出卡");
	const first = await ask({ action: "open", task: "P", item: "T2", report, text: "批准三项远端写入？", checked: "查了任务表" });
	const n = readTable().lastAsk;
	assert.match(first.content[0].text, new RegExp("question number " + n));
	for (const id of ["T3", "T5"]) {
		const again = await ask({ action: "open", task: "P", item: id, report, text: "批准三项远端写入？", checked: "查了任务表" });
		assert.match(again.content[0].text, new RegExp("question " + n + " is already open"));
	}
	assert.equal(readTable().lastAsk, n, "没有新建编号");
	assert.deepEqual(cards(), ["#" + n]);
	await on.get("input")({ text: n + " 全批" }, ctx);
	assert.deepEqual(cards(), []);
	assert.equal(readTable().decisions.length, 1, "同一个决定只记一次");
	// 负责 agent 随后各自更新进度：不重开
	for (const id of ["T2", "T3", "T5"]) await update({ task: "P", id, next: "推送中" });
	assert.deepEqual(cards(), []);
`);

toolTest("场景二：两份终稿放行后，不再出现要求放行同两份终稿的事项卡；发到同一处的改稿自动撤下未放行的旧版", DEDUPE_PRELUDE + `
	const d36 = join(HOME, "pr36.md"), d37 = join(HOME, "pr37.md");
	writeFileSync(d36, "请评审 #36 第一稿"); writeFileSync(d37, "请评审 #37");
	await send({ task: "P", file: d36, to: "https://git.example/pulls/36", purpose: "请评审" });
	const old36 = readTable().lastAsk;
	writeFileSync(d36, "请评审 #36 第二稿");
	const r = await send({ task: "P", file: d36, to: "https://git.example/pulls/36", purpose: "请评审" });
	const n36 = readTable().lastAsk;
	assert.match(r.content[0].text, new RegExp("Replaced unreleased earlier version " + old36));
	await send({ task: "P", file: d37, to: "https://git.example/pulls/37", purpose: "请评审" });
	const n37 = readTable().lastAsk;
	assert.deepEqual(cards(), ["#" + n36, "#" + n37], "旧版 #36 不再并存");
	await on.get("input")({ text: n36 + " 放行" }, ctx);
	await on.get("input")({ text: n37 + " 放行" }, ctx);
	// 负责 agent 把「放行这两条」写进事项汇报再记等你：不出第二张卡
	const report = join(HOME, "T2.md");
	writeFileSync(report, "要你定：放行发件箱两条评审请求？\\n- 放行 → 发出\\n- 不发 → 不发\\n推荐：放行（终稿已核对）\\n\\n正文\\n");
	for (const id of ["T2", "T3"]) await update({ task: "P", id, title: id, state: "等你", report });
	assert.deepEqual(cards(), []);
	assert.equal(readTable().decisions.length, 2);
`);

toolTest("场景三：#72 答完后负责 agent 追加评审进度、换个说法再记等你，旧问题不复活；主会话再登记同义问题收到明确警告", DEDUPE_PRELUDE + `
	const report = join(HOME, "T1.md");
	writeFileSync(report, "要你定：PR #51 合入前，本机先切到修复分支吗？\\n- 先切 → 现在生效\\n- 等合入 → 合入后生效\\n推荐：先切（可撤回）\\n\\n正文\\n");
	await update({ task: "P", id: "T1", title: "修批示台", state: "等你", report });
	await ask({ action: "open", task: "P", item: "T1", report, text: "先切到修复分支吗？", checked: "查了任务表" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 先切" }, ctx);
	await update({ task: "P", id: "T1", next: "处理 PR 评审" });
	writeFileSync(report, "要你定：PR #51 合入前，本机先改用修复分支的插件吗？\\n- 先切 → 现在生效\\n- 等合入 → 合入后生效\\n推荐：先切（可撤回）\\n\\n评审已处理\\n");
	await update({ task: "P", id: "T1", state: "等你", report });
	assert.deepEqual(cards(), [], "改了措辞的块也不会自己出卡");
	const again = await ask({ action: "open", task: "P", item: "T1", report, text: "先切到修复分支吗？", checked: "查了任务表" });
	assert.match(again.content[0].text, /WARNING: this looks like a question the operator already decided/);
	assert.match(again.content[0].text, /先切/);
`);

toolTest("场景四：ERD 答「发布」后照做，进度与证据更新不产生第二张批准卡；「要你做」照常出卡，挂的 PR 合并后自动消失", DEDUPE_PRELUDE + `
	await open({ task: "P", text: "ERD 发布吗" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 做" }, ctx);
	await update({ task: "P", id: "T4", title: "发布 ERD", state: "进行中", next: "已发布，补证据" });
	assert.deepEqual(cards(), []);
	const doIt = join(HOME, "T4.md");
	writeFileSync(doIt, "要你做：合并 PR\\n在哪：https://github.com/o/r/pull/51\\n不做会怎样：修复不生效\\n\\n正文\\n");
	await update({ task: "P", id: "T4", state: "等你", report: doIt });
	assert.deepEqual(cards(), ["P/T4"]);
	await update({ task: "P", id: "T4", next: "等用户合并" });
	assert.deepEqual(cards(), ["P/T4"], "还没合并：照常等你");
	mkdirSync(join(HOME, "state"), { recursive: true });
	writeFileSync(join(HOME, "state/pr.json"), JSON.stringify({ status: { "github:o/r#51": { state: "merged" } } }));
	assert.deepEqual(cards(), [], "PR 合并后「要你做」卡自动关闭");
	const { mineOf } = await import("./derive");
	assert.equal(mineOf(readTable(), "P").n, 0, "看板计数和批示台用同一个判断");
`);

toolTest("整类放行生效：同一类、同一目标的新终稿不出卡，直接记放行；目标不同照常出卡", DEDUPE_PRELUDE + `
	const a = join(HOME, "daily-1.md");
	writeFileSync(a, "日报一");
	await send({ task: "P", file: a, to: "#daily", purpose: "日报", class: "日报" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 整类放行" }, ctx);
	const b = join(HOME, "daily-2.md");
	writeFileSync(b, "日报二");
	const r = await send({ task: "P", file: b, to: "#daily", purpose: "日报", class: "日报" });
	const m = readTable().lastAsk;
	assert.match(r.content[0].text, /released by the operator's standing release/);
	assert.equal(readTable().releases.get(m)?.hash !== undefined, true);
	assert.deepEqual(cards(), []);
	const c = join(HOME, "daily-3.md");
	writeFileSync(c, "日报三");
	await send({ task: "P", file: c, to: "#other", purpose: "日报", class: "日报" });
	assert.deepEqual(cards(), ["#" + readTable().lastAsk]);
`);

toolTest("措辞相似、对象不同的两个决定各自独立：「合并 #52 吗」和「合并 #53 吗」各有编号，第二个只收到提示", DEDUPE_PRELUDE + `
	await update({ task: "P", id: "T1", title: "PR 52", state: "进行中" });
	await update({ task: "P", id: "T2", title: "PR 53", state: "进行中" });
	await open({ task: "P", item: "T1", text: "要合并 PR #52 吗" });
	const a = readTable().lastAsk;
	const r = await open({ task: "P", item: "T2", text: "要合并 PR #53 吗" });
	const b = readTable().lastAsk;
	assert.notEqual(a, b);
	assert.match(r.content[0].text, new RegExp("WARNING: question " + a + " .*reads alike"));
	await on.get("input")({ text: a + " 做" }, ctx);
	assert.deepEqual(cards(), ["#" + b], "答掉 #52 不会顺带答掉 #53");
`);

toolTest("事项 pr 字段挂着已合并的 PR、块里是另一个动作：卡照常出现，只有块绑定的 PR 收口才自动关", DEDUPE_PRELUDE + `
	mkdirSync(join(HOME, "state"), { recursive: true });
	writeFileSync(join(HOME, "state/pr.json"), JSON.stringify({ status: { "github:o/r#51": { state: "merged" } } }));
	const doIt = join(HOME, "T1.md");
	writeFileSync(doIt, "要你做：到本机切回 main 并更新插件\\n在哪：本机终端\\n不做会怎样：插件还停在旧分支\\n\\n正文\\n");
	await update({ task: "P", id: "T1", title: "收尾", state: "等你", report: doIt, pr: "https://github.com/o/r/pull/51" });
	assert.deepEqual(cards(), ["P/T1"]);
`);


// 发件箱的程序代发：假的 Slack 接口和假的 gh，不碰网络
const SEND_PRELUDE = `
	const { writeFileSync, readFileSync, chmodSync } = await import("node:fs");
	const { join } = await import("node:path");
	const HOME = process.env.DISPATCH_DESK_HOME;
	const posts = [];
	let reply = body => ({ ok: true, channel: body.channel, ts: "1700000001.000200" });
	const server = Bun.serve({ port: 0, async fetch(req) {
		const body = await req.json();
		posts.push({ method: new URL(req.url).pathname.split("/").pop(), auth: req.headers.get("authorization"), body });
		return Response.json(reply(body));
	} });
	process.env.DISPATCH_DESK_SLACK_API = "http://127.0.0.1:" + server.port;
	writeFileSync(join(HOME, "slack-token.json"), JSON.stringify({ token: "xoxp-test" }));
	writeFileSync(join(HOME, "config.json"), JSON.stringify({ slack: { domain: "acme", user_token: { file: join(HOME, "slack-token.json"), json_key: "token" } } }));
	const notices = [];
	ctx.ui = { notify(m, level) { notices.push({ m, level }); } };
	await task({ task: "A", agent: "TaskA", done_when: "x" });
	const events = kind => readFileSync(join(HOME, "tasks/events.jsonl"), "utf8").trim().split("\\n").map(l => JSON.parse(l)).filter(e => e.kind === kind);
`;

toolTest("放行后程序发出冻结副本：登记后改原文件不影响发出内容，发到 thread，链接记进产出和盯办，不叫醒负责 agent", SEND_PRELUDE + `
	const file = join(HOME, "draft.md");
	writeFileSync(file, "第一版");
	const r = await send({ task: "A", file, to: "https://acme.slack.com/archives/C0123456789/p1700000000000100", purpose: "回复 Bo 的问题" });
	assert.match(r.content[0].text, /queued as #\\d+/);
	const n = readTable().lastAsk;
	writeFileSync(file, "登记后又改的版本");
	assert.equal(posts.length, 0, "放行前不发");
	await on.get("input")({ text: n + " 放行" }, ctx);
	assert.equal(posts.length, 1);
	assert.deepEqual(posts[0], { method: "chat.postMessage", auth: "Bearer xoxp-test", body: { channel: "C0123456789", text: "第一版", thread_ts: "1700000000.000100" } });
	const l = readTable();
	const link = "https://acme.slack.com/archives/C0123456789/p1700000001000200?thread_ts=1700000000.000100";
	assert.equal(l.sent.get(n), link);
	assert.ok(l.tasks.get("A").outputs.some(o => o.kind === "消息" && o.ref === link));
	assert.ok(l.tasks.get("A").watch.includes(link));
	assert.equal(events("delivery").length, 0, "程序发完不送决定给负责 agent");
	assert.ok(notices.some(x => x.m.startsWith("[SENT] #" + n)));
	server.stop(true);
`);

toolTest("发送失败：只报错、记一笔、不重试，不当成已发", SEND_PRELUDE + `
	reply = () => ({ ok: false, error: "channel_not_found" });
	await send({ task: "A", text: "你好", to: "C0123456789", purpose: "打招呼" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 放行" }, ctx);
	assert.equal(posts.length, 1);
	assert.equal(readTable().sent.has(n), false);
	assert.match(events("send_failed")[0].error, /channel_not_found/);
	assert.ok(notices.some(x => x.level === "error" && x.m.includes("channel_not_found")));
	server.stop(true);
`);

toolTest("用户 id 发私信、replaces 改已发消息、GitHub 评审评论回复用本机 gh", SEND_PRELUDE + `
	// Slack 收到用户 id 会发进私信，回执里的 channel 是私信的 D… id
	reply = body => ({ ok: true, channel: String(body.channel).startsWith("U") ? "D0123456789" : body.channel, ts: "1700000002.000300" });
	await send({ task: "A", text: "私信", to: "U0123456789", purpose: "私信" });
	await on.get("input")({ text: readTable().lastAsk + " 放行" }, ctx);
	assert.deepEqual(posts.map(p => [p.method, p.body.channel]), [["chat.postMessage", "U0123456789"]]);
	assert.ok(events("action").some(e => String(e.text ?? e.link ?? JSON.stringify(e)).includes("/archives/D0123456789/p1700000002000300")), "链接用回执里的私信 channel");
	await send({ task: "A", text: "改过的话", to: "C0123456789", purpose: "改措辞", replaces: "https://acme.slack.com/archives/C0123456789/p1700000002000300" });
	await on.get("input")({ text: readTable().lastAsk + " 放行" }, ctx);
	assert.deepEqual(posts[1], { method: "chat.update", auth: "Bearer xoxp-test", body: { channel: "C0123456789", ts: "1700000002.000300", text: "改过的话" } });
	const gh = join(HOME, "gh.sh");
	writeFileSync(gh, "#!/bin/sh\\nprintf '%s\\\\n' \\"$@\\" > " + join(HOME, "gh.args") + "\\necho '{\\"html_url\\":\\"https://github.com/o/r/pull/7#discussion_r100\\"}'\\n");
	chmodSync(gh, 0o755);
	process.env.DISPATCH_DESK_GH = gh;
	await send({ task: "A", text: "已改，见 abc123", to: "https://github.com/o/r/pull/7#discussion_r99", purpose: "回复评审" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 放行" }, ctx);
	const args = readFileSync(join(HOME, "gh.args"), "utf8").trim().split("\\n");
	assert.deepEqual(args.slice(0, 4), ["api", "-X", "POST", "repos/o/r/pulls/7/comments/99/replies"]);
	assert.equal(args[5], "body=@" + join(HOME, "lines/A/outbox/" + n + ".md"));
	assert.equal(readTable().sent.get(n), "https://github.com/o/r/pull/7#discussion_r100");
	server.stop(true);
`);

toolTest("闸门：调度、直连和负责 agent 里别的发消息途径被拦；MCP 通道凭一次性许可、正文一致才放行一次；普通会话和 warn 只记", SEND_PRELUDE + `
	const call = (toolName, input, c = ctx) => on.get("tool_call")({ toolName, input }, c);
	const slackCmd = { command: "slack-api.sh chat.postMessage channel=C0123456789 text=hi" };
	const blocked = await call("bash", slackCmd);
	assert.equal(blocked.block, true);
	assert.match(blocked.reason, /desk_send/);
	assert.equal(await call("bash", { command: "slack-api.sh reactions.add channel=C0123456789 name=eyes timestamp=1.2" }), undefined, "表情不拦");
	const owner = { ...ctx, agent: { kind: "sub", id: "TaskA" }, sessionManager: { getSessionFile: () => "main/TaskA.jsonl" } };
	assert.equal((await call("bash", { command: "gh pr comment 7 --body hi" }, owner)).block, true);
	// Jira：放行后给许可，负责 agent 用 MCP 发一次
	await send({ task: "A", text: "已修复，见 PR #7", to: "CNP-1", purpose: "回复工单" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 放行" }, ctx);
	assert.equal(readTable().permits.get(n).used, false);
	const mcp = body => call("mcp__atlassian_addcommenttojiraissue", { issueIdOrKey: "CNP-1", commentBody: body }, owner);
	assert.equal((await mcp("已修复，见 PR #8")).block, true, "正文不一致不放行");
	assert.equal((await call("mcp__atlassian_addcommenttojiraissue", { issueIdOrKey: "CNP-2", commentBody: "已修复，见 PR #7" }, owner)).block, true, "目标不一致不放行");
	// 正文里提到目标不算目标：发到别的工单不放行
	await send({ task: "A", text: "同步到 CNP-3 的结论", to: "CNP-3", purpose: "同步结论" });
	const k = readTable().lastAsk;
	await on.get("input")({ text: k + " 放行" }, ctx);
	assert.equal((await call("mcp__atlassian_addcommenttojiraissue", { issueIdOrKey: "CNP-4", commentBody: "同步到 CNP-3 的结论" }, owner)).block, true);
	// 放行后冻结副本被改：许可不再认
	writeFileSync(join(HOME, "lines/A/outbox/" + k + ".md"), "被改过的结论");
	assert.equal((await call("mcp__atlassian_addcommenttojiraissue", { issueIdOrKey: "CNP-3", commentBody: "被改过的结论" }, owner)).block, true, "改过的副本不认");
	assert.equal(await mcp("已修复，见 PR #7\\n"), undefined, "正文一致（只差行尾空白）放行一次");
	assert.equal(readTable().permits.get(n).used, true);
	assert.equal((await mcp("已修复，见 PR #7")).block, true, "许可只用一次");
	writeFileSync(join(HOME, "config.json"), JSON.stringify({ gate: "warn" }));
	assert.equal(await call("bash", slackCmd), undefined, "warn 只记不拦");
	writeFileSync(join(HOME, "config.json"), "{}");
	setOn("main", false);
	assert.equal(await call("bash", slackCmd), undefined, "普通会话只记不拦");
	const gate = readFileSync(join(HOME, "state/gate.jsonl"), "utf8").trim().split("\\n").map(l => JSON.parse(l));
	assert.ok(gate.some(g => g.enforced === "blocked") && gate.some(g => g.enforced === "permit"));
	server.stop(true);
`);

toolTest("发送结果未知：不当成失败、不建议重发；同一处同一正文要先核对（checked_unsent）才能再登记", SEND_PRELUDE + `
	server.stop(true);
	const down = Bun.serve({ port: 0, fetch: () => new Response("upstream timeout", { status: 504 }) });
	process.env.DISPATCH_DESK_SLACK_API = "http://127.0.0.1:" + down.port;
	await send({ task: "A", text: "今晚发布", to: "C0123456789", purpose: "通知" });
	const n = readTable().lastAsk;
	await on.get("input")({ text: n + " 放行" }, ctx);
	assert.equal(events("send_failed").length, 0);
	assert.equal(events("send_unknown")[0].n, n);
	assert.ok(notices.some(x => x.level === "warning" && x.m.includes("结果未知")));
	await assert.rejects(send({ task: "A", text: "今晚发布", to: "C0123456789", purpose: "通知" }), /result is unknown/);
	const r = await send({ task: "A", text: "今晚发布", to: "C0123456789", purpose: "通知", checked_unsent: n });
	assert.match(r.content[0].text, /queued as/);
	down.stop(true);
`);

toolTest("改稿只撤指明的那张或同一源文件的上一版；独立消息并存；改已发消息必须同频道、卡上写明、不走整类放行", SEND_PRELUDE + `
	const cards = () => [...readTable().asks.keys()];
	await send({ task: "A", text: "进度：完成一半", to: "C0123456789", purpose: "进度" });
	const a = readTable().lastAsk;
	await send({ task: "A", text: "补充材料见附件", to: "C0123456789", purpose: "补充" });
	const b = readTable().lastAsk;
	assert.deepEqual(cards(), [a, b], "同一处的两条独立消息各留各的卡");
	const r = await send({ task: "A", text: "进度：完成大半", to: "C0123456789", purpose: "进度", revises: a });
	const c = readTable().lastAsk;
	assert.match(r.content[0].text, new RegExp("Replaced unreleased earlier version " + a));
	assert.deepEqual(cards(), [b, c]);
	await assert.rejects(send({ task: "A", text: "x", to: "C0123456789", purpose: "x", revises: 999 }), /not an open, unreleased outbox card/);
	const msg = "https://acme.slack.com/archives/C0123456789/p1700000002000300";
	await assert.rejects(send({ task: "A", text: "改", to: "C0999999999", purpose: "改", replaces: msg }), /same channel/);
	await assert.rejects(send({ task: "A", text: "改", to: "C0123456789", purpose: "改", replaces: msg, class: "日报" }), /cannot use class/);
	await send({ task: "A", text: "改过的", to: "C0123456789", purpose: "改措辞", replaces: msg });
	assert.ok(readTable().asks.get(readTable().lastAsk).text.includes("改已发的消息 " + msg));
	server.stop(true);
`);
