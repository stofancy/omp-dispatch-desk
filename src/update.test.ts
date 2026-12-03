import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("tasktable_update 走真实调用路径：合法状态记进任务表，不规范的写法被拒", () => {
	const root = mkdtempSync(join(tmpdir(), "dispatch-update-test-"));
	try {
		// 任务表目录在导入时确定，另开进程，不碰本机数据
		const result = Bun.spawnSync([process.execPath, "-e", `
			import assert from "node:assert/strict";
			import install from "./index";
			import { setOn } from "./switch";
			import { readTable } from "./table";

			const schema = { describe: () => schema, optional: () => schema };
			const zod = Object.fromEntries(["array", "enum", "number", "object", "string"].map(k => [k, () => schema]));
			const ctx = { cwd: process.cwd(), isIdle: () => true, sessionManager: { getSessionFile: () => "main.jsonl" }, setInterval() {}, ui: { notify() {} } };
			setOn("main", true);
			// 工具只在调度器模式的会话里注册：先让会话启动
			const on = new Map();
			const tools = new Map();
			install({ zod, on: (e, f) => on.set(e, f), registerCommand() {}, registerTool: t => tools.set(t.name, t), getSessionName: () => "调度" }, async () => ({ ok: true }));
			await on.get("session_start")({}, ctx);
			const tool = tools.get("tasktable_update");
			assert.ok(tool, "tasktable_update 应已注册");
			const run = p => tool.execute("id", p, undefined, undefined, ctx);

			await run({ task: "示例任务", id: "T1", title: "写测试", state: "进行中", next: "跑测试" });
			await run({ task: "示例任务", id: "T2", title: "等回复", status: "等别人（Bo 回复）", waiting_on: "Bo", chase: "2026-12-03" });
			const items = readTable().items.get("示例任务");
			assert.equal(items.get("T1").state, "进行中");
			assert.equal(items.get("T2").state, "等别人");
			await assert.rejects(run({ task: "示例任务", id: "T3", status: "低优先级" }), /搁置/);
		`], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
	} finally {
		rmSync(root, { recursive: true });
	}
});

test("整频道监听：tasktable_task 先登记提问不生效；模型用 close 或 decide 记下「批准」才写进盯办，答别的不写", () => {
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
			await task({ task: "T", agent: "ownerT", done_when: "x", watch_add: [CH, TH] });
			assert.deepEqual(watch("T"), [TH]); // 频道没生效，thread 直接生效
			assert.equal(readTable().asks.size, 1);
			const n = [...readTable().asks.keys()][0];
			await ask({ action: "close", n, outcome: "批准" });
			assert.deepEqual(watch("T"), [TH, CH]);
			await task({ task: "U", agent: "ownerU", done_when: "x", watch_add: [CH] });
			const m = [...readTable().asks.keys()][0];
			await ask({ action: "decide", n: m, text: "批准", task: "U" });
			assert.deepEqual(watch("U"), [CH]);
			await task({ task: "V", agent: "ownerV", done_when: "x", watch_add: [CH] });
			await ask({ action: "close", n: [...readTable().asks.keys()][0], outcome: "不批准" });
			assert.deepEqual(watch("V"), []);
		`], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
	} finally {
		rmSync(root, { recursive: true });
	}
});
