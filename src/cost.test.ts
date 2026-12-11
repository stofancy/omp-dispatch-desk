import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildCostOverview, clearFileCache } from "./cost";
import type { Ev } from "./table";

interface Call {
	id: string;
	model: string;
	ts?: string;
	duration?: number;
	stopReason?: string;
	errorMessage?: string;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	usd?: number;
	side?: boolean; // 附带调用：omp 写成 model_usage 条目
}

const line = (c: Call): string => {
	const usage = c.stopReason === "error" ? undefined : { input: c.input ?? 0, output: c.output ?? 0, cacheRead: c.cacheRead ?? 0, cacheWrite: c.cacheWrite ?? 0, cost: { total: c.usd ?? 0 } };
	const body = { model: c.model, provider: "anthropic", duration: c.duration ?? 0, stopReason: c.stopReason ?? "stop", errorMessage: c.errorMessage, usage };
	const entry = c.side ? { type: "model_usage", id: c.id, ...body } : { type: "message", id: c.id, message: { role: "assistant", ...body } };
	return JSON.stringify(c.ts ? { timestamp: c.ts, ...entry } : entry);
};

function writeSession(file: string, calls: Call[]): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, calls.map(line).join("\n") + "\n");
}

test("按会话文件聚合：按任务/角色/模型精确汇总，主会话单列，429 与附带调用分开计", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-test-"));
	clearFileCache();
	try {
		const sid = "2026-12-01T13-00-00-000Z_abc123";
		const projDir = join(root, "-workspaces-demo");
		const helperFile = join(projDir, sid, "DeskBoardRedesign", "DeskBoardRedesign.Impl.jsonl");

		writeSession(join(projDir, `${sid}.jsonl`), [
			{ id: "m1", model: "claude-opus-5-5", duration: 2500, input: 1000, output: 200, usd: 0.5 },
			{ id: "m2", model: "claude-opus-5-5", stopReason: "error", errorMessage: "429 rate_limit_error" },
		]);
		writeSession(join(projDir, sid, "DeskBoardJourney.jsonl"), [{ id: "o1", model: "claude-opus-5-5", duration: 4000, input: 2000, output: 500, cacheRead: 10000, usd: 1.2 }]);
		writeSession(join(projDir, sid, "DeskBoardRedesign.jsonl"), [
			{ id: "o2", model: "claude-fable-5-2", duration: 6000, input: 3000, output: 800, cacheWrite: 5000, usd: 2.5 },
			{ id: "o3", model: "claude-fable-5-2", duration: 1500, input: 500, output: 100, usd: 0.3, side: true },
		]);
		writeSession(join(projDir, sid, "DeskBoardRedesignReview2.jsonl"), [{ id: "r1", model: "claude-opus-5-5", duration: 3000, input: 1500, output: 300, usd: 0.8 }]);
		writeSession(join(projDir, sid, "RandomHelper.jsonl"), [{ id: "s1", model: "claude-opus-5-5", duration: 1000, input: 100, output: 50, usd: 0.1 }]);
		writeSession(helperFile, [
			{ id: "h1", model: "claude-fable-5-2", duration: 12000, input: 4000, output: 1000, cacheRead: 20000, cacheWrite: 1000, usd: 3.1 },
			{ id: "h2", model: "claude-opus-5-5", duration: 800, input: 200, output: 50, usd: 0.2, side: true },
			{ id: "h3", model: "claude-fable-5-2", stopReason: "error", errorMessage: "429 Too Many Requests" },
		]);
		appendFileSync(helperFile, JSON.stringify({ type: "message", id: "h4", message: { role: "assistant", model: "claude-fable-5-2", stopReason: "stop" } }) + "\n"); // 缺 usage，计入 unrecognized

		const events: Ev[] = [
			{ ts: "2026-12-01T13:00:00.000Z", sid, kind: "task", line: "DeskBoardJourney", title: "看板改版", agent: "DeskBoardJourney", done_when: "ok" },
			{ ts: "2026-12-01T13:30:00.000Z", sid, kind: "item", line: "DeskBoardJourney", id: "T1", title: "设计", state: "完成" },
			{ ts: "2026-12-01T14:00:00.000Z", sid, kind: "task", line: "DeskBoardJourney", agent: "DeskBoardRedesign" },
			{ ts: "2026-12-01T14:30:00.000Z", sid, kind: "item", line: "DeskBoardJourney", id: "T2", title: "实现", state: "进行中" },
			{ ts: "2026-12-01T14:40:00.000Z", sid, kind: "review", line: "DeskBoardJourney", item: "T2", verdict: "pass", by: "DeskBoardRedesignReview2" },
			{ ts: "2026-12-01T15:00:00.000Z", sid, kind: "task", line: "DeskBoardJourney", status: "完成" },
		];
		const now = Date.parse("2026-12-01T16:00:00.000Z");

		const res = buildCostOverview(events, { sessionsDir: root, now });
		expect(res.available).toBe(true);
		expect(res.sessions).toBe(1);
		expect(res.unrecognized).toBe(1);

		// 主会话单列
		expect(res.main.usd).toBe(0.5);
		expect(res.main.failed429).toBe(1);
		expect(res.unassigned.usd).toBe(0.1);

		// 任务级汇总：owner(1.2+2.5+0.3=4.0) + helpers(3.1+0.2=3.3) + reviewers(0.8) = 8.1
		expect(res.tasks).toHaveLength(1);
		const t = res.tasks[0];
		expect(t.task).toBe("DeskBoardJourney");
		expect(t.wallSec).toBe(7200);
		expect(t.total.usd).toBe(8.1);
		expect(t.total.sideUsd).toBe(0.5);
		expect(t.total.sideCalls).toBe(2);
		expect(t.total.failed429).toBe(1);
		expect(t.total.maxReqSec).toBe(12);
		expect(t.byRole.owner.usd).toBe(4);
		expect(t.byRole.helpers.usd).toBe(3.3);
		expect(t.byRole.reviewers.usd).toBe(0.8);
		expect(t.helperFiles).toBe(1);
		expect(t.reviewerFiles).toBe(1);
		expect(t.byModel.map(m => m.model)).toEqual(["claude-fable-5-2", "claude-opus-5-5"]);
		// 事项级：T2 收到独立审查（reviewUsd=0.8）以及无时间戳回退的估算调用
		expect(t.items.T2.reviewUsd).toBe(0.8);
		expect(t.items.T2.estimated).toBe(true);
		expect(t.items.T2.topModel).toBe("claude-fable-5-2");
		expect(t.items.T2.tokens.output).toBeGreaterThan(0);

		// 文件没变：结果一致；被改写（变短）：整份重读
		expect(buildCostOverview(events, { sessionsDir: root, now }).tasks[0].total.usd).toBe(8.1);
		writeSession(helperFile, [{ id: "h5", model: "claude-fable-5-2", duration: 1000, input: 100, output: 50, usd: 0.5 }]);
		const future = new Date(Date.now() + 5000);
		utimesSync(helperFile, future, future);
		expect(buildCostOverview(events, { sessionsDir: root, now }).tasks[0].byRole.helpers.usd).toBe(0.5);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("续跑/分叉会话里复制过来的旧调用只算一次；文件追加时只读新增的行，没写完的行留到下次", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-fork-"));
	clearFileCache();
	try {
		const old = "2026-11-27T01-00-00-000Z_old";
		const fork = "2026-12-01T01-00-00-000Z_fork";
		const proj = join(root, "-workspaces");
		const copied: Call[] = [
			{ id: "a1", model: "m", ts: "2026-11-27T01:00:01.000Z", output: 10, usd: 1 },
			{ id: "a2", model: "m", ts: "2026-11-27T01:00:02.000Z", output: 20, usd: 2 },
		];
		writeSession(join(proj, `${old}.jsonl`), copied);
		const forkFile = join(proj, `${fork}.jsonl`);
		writeSession(forkFile, [...copied, { id: "b1", model: "m", ts: "2026-12-01T01:00:01.000Z", output: 5, usd: 4 }]);
		// 不同会话里 id 相同、内容不同的调用不是副本
		writeSession(join(proj, old, "Owner.jsonl"), [{ id: "a1", model: "m", ts: "2026-11-27T02:00:00.000Z", output: 7, usd: 8 }]);
		const events: Ev[] = [
			{ ts: "2026-11-27T01:00:00.000Z", sid: old, kind: "task", line: "A", agent: "Owner", done_when: "x" },
			{ ts: "2026-12-01T01:00:00.000Z", sid: fork, kind: "decision", line: "A" },
		];

		const res = buildCostOverview(events, { sessionsDir: root });
		expect(res.main.usd + res.tasks.find(t => t.task === "A")!.byRole.mainShare.usd).toBe(7);
		expect(res.total.usd).toBe(15);

		appendFileSync(forkFile, `${line({ id: "b2", model: "m", ts: "2026-12-01T01:00:02.000Z", output: 5, usd: 16 })}\n{"type":"message","id":"b3","mess`);
		expect(buildCostOverview(events, { sessionsDir: root }).total.usd).toBe(31);
		appendFileSync(forkFile, `age":{"role":"assistant","model":"m","stopReason":"stop","usage":{"input":0,"output":1,"cacheRead":0,"cacheWrite":0,"cost":{"total":32}}}}\n`);
		expect(buildCostOverview(events, { sessionsDir: root }).total.usd).toBe(63);

		// omp 迁移会话时整份重写再原子换上（同路径、更长、前面的内容也变了）：结果要和冷启动扫描一样
		const replacement = `${forkFile}.tmp`;
		writeSession(replacement, [
			{ id: "c1", model: "m", ts: "2026-12-01T03:00:01.000Z", output: 50, usd: 64 },
			{ id: "c2", model: "m", ts: "2026-12-01T03:00:02.000Z", output: 60, usd: 128 },
			{ id: "c3", model: "m", ts: "2026-12-01T03:00:03.000Z", output: 70, usd: 256 },
			{ id: "c4", model: "m", ts: "2026-12-01T03:00:04.000Z", output: 80, usd: 512 },
			{ id: "c5", model: "m", ts: "2026-12-01T03:00:05.000Z", output: 90, usd: 1024 },
			{ id: "c6", model: "m", ts: "2026-12-01T03:00:06.000Z", output: 99, usd: 2048 },
		]);
		expect(statSync(replacement).size).toBeGreaterThan(statSync(forkFile).size); // 换上的文件更长：只看大小会被当成追加
		renameSync(replacement, forkFile);
		const warm = buildCostOverview(events, { sessionsDir: root }).total.usd;
		clearFileCache();
		expect(warm).toBe(buildCostOverview(events, { sessionsDir: root }).total.usd);
		expect(warm).toBe(3 + 8 + 4032);

		// 同一文件就地改写（不换文件、只增不减）：已读部分对不上，也整份重读
		writeSession(forkFile, [
			{ id: "d1", model: "m", ts: "2026-12-01T04:00:01.000Z", output: 1, usd: 1000 },
			{ id: "c1", model: "m", ts: "2026-12-01T03:00:01.000Z", output: 50, usd: 64 },
			{ id: "c2", model: "m", ts: "2026-12-01T03:00:02.000Z", output: 60, usd: 128 },
			{ id: "c3", model: "m", ts: "2026-12-01T03:00:03.000Z", output: 70, usd: 256 },
			{ id: "c4", model: "m", ts: "2026-12-01T03:00:04.000Z", output: 80, usd: 512 },
			{ id: "c5", model: "m", ts: "2026-12-01T03:00:05.000Z", output: 90, usd: 1024 },
			{ id: "c6", model: "m", ts: "2026-12-01T03:00:06.000Z", output: 99, usd: 2048 },
		]);
		expect(buildCostOverview(events, { sessionsDir: root }).total.usd).toBe(3 + 8 + 5032);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("两个会话分别使用同名 agent 归属到各自任务，不串账", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-same-agent-"));
	clearFileCache();
	try {
		const sid1 = "2026-12-01T10-00-00-000Z_s1";
		const sid2 = "2026-12-02T10-00-00-000Z_s2";
		writeSession(join(root, "p", sid1, "Fixer.jsonl"), [{ id: "a1", model: "claude-opus-5-5", usd: 1.5 }]);
		writeSession(join(root, "p", sid2, "Fixer.jsonl"), [{ id: "b1", model: "claude-opus-5-5", usd: 2.5 }]);
		const events: Ev[] = [
			{ ts: "2026-12-01T10:00:00.000Z", sid: sid1, kind: "task", line: "TaskA", title: "任务A", agent: "Fixer", done_when: "ok" },
			{ ts: "2026-12-01T11:00:00.000Z", sid: sid1, kind: "task", line: "TaskA", status: "完成" },
			{ ts: "2026-12-02T10:00:00.000Z", sid: sid2, kind: "task", line: "TaskB", title: "任务B", agent: "Fixer", done_when: "ok" },
		];
		const res = buildCostOverview(events, { sessionsDir: root });
		expect(res.tasks.find(t => t.task === "TaskA")?.total.usd).toBe(1.5);
		expect(res.tasks.find(t => t.task === "TaskB")?.total.usd).toBe(2.5);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("sessions 目录不存在时优雅降级返回 available=false", () => {
	const res = buildCostOverview([{ ts: "2026-12-01T13:00:00.000Z", sid: "s1", kind: "task", line: "A", title: "测试" }], { sessionsDir: "/nonexistent/sessions" });
	expect(res.available).toBe(false);
	expect(res.total.usd).toBe(0);
	expect(res.tasks).toHaveLength(1);
});

test("主会话回合均摊、未知归属保留，等待不计入运行投入", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-turn-"));
	clearFileCache();
	try {
		const sid = "sample", log = join(root, "p", `${sid}.jsonl`);
		const ts = (second: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString();
		const usage = (usd: number) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: usd } });
		const msg = (second: number, id: string, message: object) => ({ timestamp: ts(second), type: "message", id, message });
		const start = (second: number, toolCallId: string, toolName: string) => ({ timestamp: ts(second), type: "custom", customType: "tool_execution_start", data: { toolCallId, toolName } });
		mkdirSync(dirname(log), { recursive: true });
		writeFileSync(log, [
			msg(1, "user", { role: "user" }),
			msg(2, "shared", { role: "assistant", duration: 2000, usage: usage(4), content: [{ type: "toolCall", name: "bash", arguments: { command: "tasktable_update T1 --task A\ntasktable_update T1 --task B" } }] }),
			start(2, "tool", "bash"),
			msg(4, "result", { role: "toolResult", toolCallId: "tool" }),
			start(4, "wait", "wait"),
			msg(14, "wait-result", { role: "toolResult", toolCallId: "wait" }),
			msg(15, "reply", { role: "assistant", stopReason: "stop", duration: 1000, usage: usage(2) }),
			msg(16, "next", { role: "user" }),
			msg(17, "general", { role: "assistant", stopReason: "stop", usage: usage(1) }),
		].map(x => JSON.stringify(x)).join("\n") + "\n");
		const res = buildCostOverview([
			{ ts: ts(0), sid, kind: "task", line: "A", agent: "OwnerA" },
			{ ts: ts(0), sid, kind: "task", line: "B", agent: "OwnerB" },
			{ ts: ts(20), sid, kind: "ask", line: "A", n: 1 },
			{ ts: ts(30), sid, kind: "decision", line: "A", n: 1 },
		], { sessionsDir: root, now: Date.parse(ts(40)) });
		const a = res.tasks.find(t => t.task === "A")!;
		expect(a.byRole.mainShare.usd).toBe(3);
		expect(res.tasks.find(t => t.task === "B")?.total.usd).toBe(3);
		expect(res.main.usd).toBe(1);
		expect(res.total.usd).toBe(7);
		expect(a.wallSec).toBe(40);
		expect(a.timing).toEqual({ modelSec: 1.5, toolSec: 1, userSec: 10, othersSec: 0, helperSec: 5, quotaSec: 0, firstTokenSec: 0 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
