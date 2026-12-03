import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCostOverview, clearHelperCache } from "./cost";
import type { Ev } from "./table";

function makeStatsDb(dbPath: string, rows: Array<{
	session_file: string;
	entry_id: string;
	model: string;
	provider?: string;
	duration?: number;
	stop_reason?: string;
	error_message?: string | null;
	input_tokens?: number;
	output_tokens?: number;
	cache_read_tokens?: number;
	cache_write_tokens?: number;
	cost_total?: number;
	purpose?: string | null;
}>) {
	const db = new Database(dbPath);
	db.run(`
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			session_file TEXT NOT NULL,
			entry_id TEXT NOT NULL,
			folder TEXT NOT NULL DEFAULT '',
			model TEXT NOT NULL,
			provider TEXT NOT NULL DEFAULT 'anthropic',
			api TEXT NOT NULL DEFAULT 'messages',
			timestamp INTEGER NOT NULL DEFAULT 0,
			duration INTEGER,
			ttft INTEGER,
			stop_reason TEXT NOT NULL DEFAULT 'stop',
			error_message TEXT,
			input_tokens INTEGER NOT NULL DEFAULT 0,
			output_tokens INTEGER NOT NULL DEFAULT 0,
			cache_read_tokens INTEGER NOT NULL DEFAULT 0,
			cache_write_tokens INTEGER NOT NULL DEFAULT 0,
			total_tokens INTEGER NOT NULL DEFAULT 0,
			premium_requests REAL NOT NULL DEFAULT 0,
			cost_input REAL NOT NULL DEFAULT 0,
			cost_output REAL NOT NULL DEFAULT 0,
			cost_cache_read REAL NOT NULL DEFAULT 0,
			cost_cache_write REAL NOT NULL DEFAULT 0,
			cost_total REAL NOT NULL DEFAULT 0,
			agent_type TEXT NOT NULL DEFAULT 'main',
			purpose TEXT
		)
	`);
	const stmt = db.prepare(`
		INSERT INTO messages (session_file, entry_id, model, provider, duration, stop_reason, error_message, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_total, purpose)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`);
	for (const r of rows) {
		stmt.run(
			r.session_file,
			r.entry_id,
			r.model,
			r.provider ?? "anthropic",
			r.duration ?? 1000,
			r.stop_reason ?? "stop",
			r.error_message ?? null,
			r.input_tokens ?? 0,
			r.output_tokens ?? 0,
			r.cache_read_tokens ?? 0,
			r.cache_write_tokens ?? 0,
			r.cost_total ?? 0,
			r.purpose ?? null,
		);
	}
	db.close();
}

test("聚合 stats.db 与帮手目录：按任务/角色/模型精确汇总，主会话单列，429 与附带调用分开计", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-test-"));
	clearHelperCache();
	try {
		const sid = "2026-12-01T13-00-00-000Z_abc123";
		const dbPath = join(root, "stats.db");
		const sessionsDir = join(root, "sessions");
		const projDir = join(sessionsDir, "-workspaces-demo");
		const helperDir = join(projDir, sid, "DeskBoardRedesign");
		mkdirSync(helperDir, { recursive: true });

		const mainFile = join(projDir, `${sid}.jsonl`);
		const ownerOldFile = join(projDir, sid, "DeskBoardJourney.jsonl");
		const ownerNewFile = join(projDir, sid, "DeskBoardRedesign.jsonl");
		const reviewerFile = join(projDir, sid, "DeskBoardRedesignReview2.jsonl");
		const strayFile = join(projDir, sid, "RandomHelper.jsonl");
		const helperFile = join(helperDir, "DeskBoardRedesign.Impl.jsonl");

		makeStatsDb(dbPath, [
			{ session_file: mainFile, entry_id: "m1", model: "claude-opus-5-5", duration: 2500, input_tokens: 1000, output_tokens: 200, cost_total: 0.5 },
			{ session_file: mainFile, entry_id: "m2", model: "claude-opus-5-5", duration: 0, stop_reason: "error", error_message: "429 rate_limit_error", cost_total: 0 },
			{ session_file: ownerOldFile, entry_id: "o1", model: "claude-opus-5-5", duration: 4000, input_tokens: 2000, output_tokens: 500, cache_read_tokens: 10000, cost_total: 1.2 },
			{ session_file: ownerNewFile, entry_id: "o2", model: "claude-fable-5-2", duration: 6000, input_tokens: 3000, output_tokens: 800, cache_write_tokens: 5000, cost_total: 2.5 },
			{ session_file: ownerNewFile, entry_id: "o3", model: "claude-fable-5-2", duration: 1500, input_tokens: 500, output_tokens: 100, cost_total: 0.3, purpose: "cache-warm" },
			{ session_file: reviewerFile, entry_id: "r1", model: "claude-opus-5-5", duration: 3000, input_tokens: 1500, output_tokens: 300, cost_total: 0.8 },
			{ session_file: strayFile, entry_id: "s1", model: "claude-opus-5-5", duration: 1000, input_tokens: 100, output_tokens: 50, cost_total: 0.1 },
		]);

		writeFileSync(helperFile, [
			JSON.stringify({ type: "message", message: { role: "assistant", model: "claude-fable-5-2", provider: "anthropic", duration: 12000, stopReason: "stop", usage: { input: 4000, output: 1000, cacheRead: 20000, cacheWrite: 1000, cost: { total: 3.1 } } } }),
			JSON.stringify({ type: "model_usage", model: "claude-opus-5-5", provider: "anthropic", duration: 800, usage: { input: 200, output: 50, cacheRead: 0, cacheWrite: 0, cost: { total: 0.2 } } }),
			JSON.stringify({ type: "message", message: { role: "assistant", model: "claude-fable-5-2", provider: "anthropic", stopReason: "error", errorMessage: "429 Too Many Requests" } }),
			JSON.stringify({ type: "message", message: { role: "assistant", model: "claude-fable-5-2", provider: "anthropic", stopReason: "stop" } }), // 缺 usage，计入 unrecognized
		].join("\n") + "\n");

		const events: Ev[] = [
			{ ts: "2026-12-01T13:00:00.000Z", sid, kind: "task", line: "DeskBoardJourney", title: "看板改版", agent: "DeskBoardJourney", done_when: "ok" },
			{ ts: "2026-12-01T13:30:00.000Z", sid, kind: "item", line: "DeskBoardJourney", id: "T1", title: "设计", state: "完成" },
			{ ts: "2026-12-01T14:00:00.000Z", sid, kind: "task", line: "DeskBoardJourney", agent: "DeskBoardRedesign" },
			{ ts: "2026-12-01T14:30:00.000Z", sid, kind: "item", line: "DeskBoardJourney", id: "T2", title: "实现", state: "进行中" },
			{ ts: "2026-12-01T14:40:00.000Z", sid, kind: "review", line: "DeskBoardJourney", item: "T2", verdict: "pass", by: "DeskBoardRedesignReview2" },
			{ ts: "2026-12-01T15:00:00.000Z", sid, kind: "task", line: "DeskBoardJourney", status: "完成" },
		];

		const res = buildCostOverview(events, { statsDb: dbPath, sessionsDir, now: Date.parse("2026-12-01T16:00:00.000Z") });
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

		// 缓存复用验证：未修改文件再次调用结果一致，修改后重新解析
		const res2 = buildCostOverview(events, { statsDb: dbPath, sessionsDir, now: Date.parse("2026-12-01T16:00:00.000Z") });
		expect(res2.tasks[0].total.usd).toBe(8.1);

		writeFileSync(helperFile, JSON.stringify({ type: "message", message: { role: "assistant", model: "claude-fable-5-2", provider: "anthropic", duration: 1000, stopReason: "stop", usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } } } }) + "\n");
		const future = new Date(Date.now() + 5000);
		utimesSync(helperFile, future, future);
		const res3 = buildCostOverview(events, { statsDb: dbPath, sessionsDir, now: Date.parse("2026-12-01T16:00:00.000Z") });
		expect(res3.tasks[0].byRole.helpers.usd).toBe(0.5);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("两个会话分别使用同名 agent 归属到各自任务，不串账", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-same-agent-"));
	clearHelperCache();
	try {
		const sid1 = "2026-12-01T10-00-00-000Z_s1";
		const sid2 = "2026-12-02T10-00-00-000Z_s2";
		const dbPath = join(root, "stats.db");
		makeStatsDb(dbPath, [
			{ session_file: `/s/p/${sid1}/Fixer.jsonl`, entry_id: "a1", model: "claude-opus-5-5", cost_total: 1.5 },
			{ session_file: `/s/p/${sid2}/Fixer.jsonl`, entry_id: "b1", model: "claude-opus-5-5", cost_total: 2.5 },
		]);
		const events: Ev[] = [
			{ ts: "2026-12-01T10:00:00.000Z", sid: sid1, kind: "task", line: "TaskA", title: "任务A", agent: "Fixer", done_when: "ok" },
			{ ts: "2026-12-01T11:00:00.000Z", sid: sid1, kind: "task", line: "TaskA", status: "完成" },
			{ ts: "2026-12-02T10:00:00.000Z", sid: sid2, kind: "task", line: "TaskB", title: "任务B", agent: "Fixer", done_when: "ok" },
		];
		const res = buildCostOverview(events, { statsDb: dbPath, sessionsDir: join(root, "none") });
		expect(res.tasks.find(t => t.task === "TaskA")?.total.usd).toBe(1.5);
		expect(res.tasks.find(t => t.task === "TaskB")?.total.usd).toBe(2.5);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("stats.db 与 sessions 目录均不存在时优雅降级返回 available=false", () => {
	const res = buildCostOverview([{ ts: "2026-12-01T13:00:00.000Z", sid: "s1", kind: "task", line: "A", title: "测试" }], {
		statsDb: "/nonexistent/stats.db",
		sessionsDir: "/nonexistent/sessions",
	});
	expect(res.available).toBe(false);
	expect(res.total.usd).toBe(0);
	expect(res.tasks).toHaveLength(1);
});

test("主会话回合均摊、未知归属保留，等待不计入运行投入", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-turn-"));
	try {
		const sid = "sample", log = join(root, `${sid}.jsonl`), db = join(root, "stats.db");
		const ts = (second: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString();
		const msg = (second: number, id: string, message: object) => ({ timestamp: ts(second), type: "message", id, message });
		const start = (second: number, toolCallId: string, toolName: string) => ({ timestamp: ts(second), type: "custom", customType: "tool_execution_start", data: { toolCallId, toolName } });
		writeFileSync(log, [
			msg(1, "user", { role: "user" }),
			msg(2, "shared", { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "tasktable_update T1 --task A\ntasktable_update T1 --task B" } }] }),
			start(2, "tool", "bash"),
			msg(4, "result", { role: "toolResult", toolCallId: "tool" }),
			start(4, "wait", "wait"),
			msg(14, "wait-result", { role: "toolResult", toolCallId: "wait" }),
			msg(15, "reply", { role: "assistant", stopReason: "stop" }),
			msg(16, "next", { role: "user" }),
			msg(17, "general", { role: "assistant", stopReason: "stop" }),
		].map(x => JSON.stringify(x)).join("\n") + "\n");
		makeStatsDb(db, [
			{ session_file: log, entry_id: "shared", model: "model", cost_total: 4, duration: 2000 },
			{ session_file: log, entry_id: "reply", model: "model", cost_total: 2, duration: 1000 },
			{ session_file: log, entry_id: "general", model: "model", cost_total: 1 },
		]);
		const res = buildCostOverview([
			{ ts: ts(0), sid, kind: "task", line: "A", agent: "OwnerA" },
			{ ts: ts(0), sid, kind: "task", line: "B", agent: "OwnerB" },
			{ ts: ts(20), sid, kind: "ask", line: "A", n: 1 },
			{ ts: ts(30), sid, kind: "decision", line: "A", n: 1 },
		], { statsDb: db, sessionsDir: root, now: Date.parse(ts(40)) });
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
