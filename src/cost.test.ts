import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildCostOverview, clearHelperCache } from "./cost";
import type { Ev } from "./table";

function makeStatsDb(dbPath: string, rows: Array<{
	session_file: string;
	entry_id: string;
	model: string;
	provider?: string;
	timestamp?: number;
	duration?: number;
	stop_reason?: string;
	error_message?: string | null;
	input_tokens?: number;
	output_tokens?: number;
	cache_read_tokens?: number;
	cache_write_tokens?: number;
	cost_total?: number | null;
	cost_unpriced?: number;
	purpose?: string | null;
}>) {
	const db = new Database(dbPath);
	const hasCostUnpriced = rows.some(r => r.cost_unpriced !== undefined);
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
			cost_total REAL DEFAULT 0,
			agent_type TEXT NOT NULL DEFAULT 'main',
			purpose TEXT${hasCostUnpriced ? ", cost_unpriced INTEGER NOT NULL DEFAULT 0" : ""}
		)
	`);
	const stmt = db.prepare(`
		INSERT INTO messages (session_file, entry_id, model, provider, timestamp, duration, stop_reason, error_message, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_total, purpose${hasCostUnpriced ? ", cost_unpriced" : ""})
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${hasCostUnpriced ? ", ?" : ""})
	`);
	for (const r of rows) {
		stmt.run(
			r.session_file,
			r.entry_id,
			r.model,
			r.provider ?? "anthropic",
			r.timestamp ?? 0,
			r.duration ?? 1000,
			r.stop_reason ?? "stop",
			r.error_message ?? null,
			r.input_tokens ?? 0,
			r.output_tokens ?? 0,
			r.cache_read_tokens ?? 0,
			r.cache_write_tokens ?? 0,
			r.cost_total === undefined ? 0 : r.cost_total,
			r.purpose ?? null,
			...(hasCostUnpriced ? [r.cost_unpriced ?? 0] : []),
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
		expect(t.byRole.helpers.usd).toBeCloseTo(3.3, 14);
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
		const sid = "sample", log = join(root, "project", `${sid}.jsonl`);
		const ts = (second: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, second)).toISOString();
		const msg = (second: number, id: string, message: object) => ({ timestamp: ts(second), type: "message", id, message });
		const start = (second: number, toolCallId: string, toolName: string) => ({ timestamp: ts(second), type: "custom", customType: "tool_execution_start", data: { toolCallId, toolName } });
		writeJsonl(log, [
			msg(0, "general", { ...modelCall("general", 1).message, stopReason: "stop" }),
			msg(1, "user", { role: "user" }),
			msg(2, "shared", { ...modelCall("shared", 4).message, duration: 2000, content: [{ type: "toolCall", name: "bash", arguments: { command: "tasktable_update T1 --task A\ntasktable_update T1 --task B" } }] }),
			start(2, "tool", "bash"),
			msg(4, "result", { role: "toolResult", toolCallId: "tool" }),
			start(4, "wait", "wait"),
			msg(14, "wait-result", { role: "toolResult", toolCallId: "wait" }),
		], JSON.stringify(msg(15, "reply", { ...modelCall("reply", 2).message, duration: 1000, stopReason: "stop" })));
		const res = buildCostOverview([
			{ ts: ts(0), sid, kind: "task", line: "A", agent: "OwnerA" },
			{ ts: ts(0), sid, kind: "task", line: "B", agent: "OwnerB" },
			{ ts: ts(20), sid, kind: "ask", line: "A", n: 1 },
			{ ts: ts(30), sid, kind: "decision", line: "A", n: 1 },
		], { statsDb: join(root, "stats.db"), sessionsDir: root, now: Date.parse(ts(40)) });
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

const START = "2026-12-01T00:00:00.000Z";
const afterStart = (seconds: number) => new Date(Date.parse(START) + seconds * 1000).toISOString();

function modelCall(id: string, total?: number | null, timestamp: string | number = START, output = 2) {
	return { type: "message", id, timestamp, message: { role: "assistant", model: "fixture-model", provider: "fixture-provider", usage: { input: 10, output, cost: { total } } } };
}

function writeJsonl(path: string, records: object[], tail = "") {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, records.map(record => `${JSON.stringify(record)}\n`).join("") + tail);
}

test("纯 JSONL 汇总深层子代理，忽略辅助目录、隐藏条目和残缺尾行，各桶金额及调用数守恒", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-jsonl-"));
	try {
		const proj = join(root, "project"), sid = "session";
		const { message: { usage, model, provider } } = modelCall("side", 0.0000319);
		writeJsonl(join(proj, `${sid}.jsonl`), [modelCall("main", 0.0000213)], '{"type":"message"');
		writeJsonl(join(proj, sid, "Owner.jsonl"), [modelCall("owner", 0.0000251)]);
		writeJsonl(join(proj, sid, "OwnerReview.jsonl"), [modelCall("review", 0.0000275)]);
		writeJsonl(join(proj, sid, "Stray.jsonl"), [modelCall("stray", 0.0000249)]);
		const deep = join(proj, sid, "Owner", "Helper", "Worker");
		writeJsonl(join(deep, "Recorder.jsonl"), [{ type: "model_usage", id: "side", timestamp: START, model, provider, usage }]);
		writeJsonl(join(deep, ".hidden.jsonl"), [modelCall("hidden-file", 99)]);
		for (const dir of [".hidden", "blobs", "local", "url-search"]) {
			writeJsonl(join(deep, dir, "ignored.jsonl"), [modelCall(dir, 99)]);
		}
		const res = buildCostOverview([{ ts: START, sid, kind: "task", line: "A", agent: "Owner" }], {
			statsDb: join(root, "stats.db"), sessionsDir: root, triageLog: join(root, "triage.jsonl"),
		});
		const [task] = res.tasks;
		expect(res.available).toBe(true);
		expect(res.main).toMatchObject({ calls: 1, usd: 0.0000213 });
		expect(task.byRole.owner).toMatchObject({ calls: 1, usd: 0.0000251 });
		expect(task.byRole.reviewers).toMatchObject({ calls: 1, usd: 0.0000275 });
		expect(task.byRole.helpers).toMatchObject({ calls: 1, sideCalls: 1, usd: 0.0000319 });
		expect(res.unassigned).toMatchObject({ calls: 1, usd: 0.0000249 });
		expect(res.total.calls).toBe(5);
		expect(res.total.calls).toBe(res.main.calls + task.total.calls + res.unassigned.calls);
		expect(res.total.usd).toBeCloseTo(res.main.usd + task.total.usd + res.unassigned.usd, 14);
		expect(res).toMatchObject({ unrecognized: 0, missingCostCalls: 0, dedupedCalls: 0, triageEvents: 0 });
		expect(res.triageCalls).toBeUndefined();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("扫描链接项目、帮手目录和会话文件，按真实路径覆盖数据库并避开目录循环", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-links-"));
	try {
		const sid = "sample", sessionsDir = join(root, "sessions"), db = join(root, "stats.db");
		const proj = join(root, "project"), sidDir = join(proj, sid), helpers = join(root, "helpers");
		const ownerFile = join(root, sid, "owner.jsonl"), helperFile = join(helpers, "Worker.jsonl");
		writeJsonl(ownerFile, [modelCall("owner", 1)]);
		writeJsonl(helperFile, [modelCall("helper", 2)]);
		mkdirSync(sidDir, { recursive: true });
		mkdirSync(sessionsDir);
		symlinkSync(proj, join(sessionsDir, "project-link"), "dir");
		symlinkSync(helpers, join(sidDir, "Owner"), "dir");
		symlinkSync(ownerFile, join(sidDir, "Owner.jsonl"), "file");
		symlinkSync(helperFile, join(helpers, "WorkerAlias.jsonl"), "file");
		symlinkSync(sidDir, join(helpers, "loop"), "dir");
		symlinkSync("broken.jsonl", join(sidDir, "broken.jsonl"), "file");
		makeStatsDb(db, [
			{ session_file: ownerFile, entry_id: "stale-owner", model: "fixture-model", cost_total: 99 },
			{ session_file: join("project-link", sid, "Owner", "WorkerAlias.jsonl"), entry_id: "stale-helper", model: "fixture-model", cost_total: 99 },
		]);
		const res = buildCostOverview([{ ts: START, sid, kind: "task", line: "A", agent: "Owner" }], { statsDb: db, sessionsDir });
		expect(res.tasks[0].byRole.owner).toMatchObject({ calls: 1, usd: 1 });
		expect(res.tasks[0].byRole.helpers).toMatchObject({ calls: 1, usd: 2 });
		expect(res.total).toMatchObject({ calls: 2, usd: 3 });
		expect(res.dedupedCalls).toBe(0);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("未扫描的现存文件保留数据库行，跨源复制调用按消息时间去重", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-db-fallback-"));
	try {
		const sid = "sample", proj = join(root, "project"), db = join(root, "stats.db");
		const old = join(proj, sid, "local", "Old.jsonl");
		const copy = modelCall("copied", 2, afterStart(60));
		writeJsonl(join(proj, `${sid}.jsonl`), [{ ...copy, message: { ...copy.message, timestamp: START } }]);
		writeJsonl(old, [modelCall("ignored", 99)]);
		makeStatsDb(db, [
			{ session_file: old, entry_id: "copied", model: copy.message.model, provider: copy.message.provider, timestamp: Date.parse(START), input_tokens: 10, output_tokens: 2, cost_total: 2 },
			{ session_file: old, entry_id: "db-only", model: "fixture-model", cost_total: 3 },
		]);
		const res = buildCostOverview([{ ts: START, sid, kind: "input" }], { statsDb: db, sessionsDir: root });
		expect(res.main).toMatchObject({ calls: 1, usd: 2 });
		expect(res.unassigned).toMatchObject({ calls: 1, usd: 3 });
		expect(res.total).toMatchObject({ calls: 2, usd: 5 });
		expect(res).toMatchObject({ dedupedCalls: 1, dedupedUsd: 2 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test.each([START, afterStart(60)])("fork 的复制调用归原会话，同文件记录和独立同毫秒请求各自入账（fork 创建时间 %s）", forkStart => {
	const root = mkdtempSync(join(tmpdir(), "cost-fork-"));
	try {
		const proj = join(root, "project"), original = "z-original", fork = "a-fork";
		const copyUsd = 0.123456789, changedUsd = 0.123456781;
		const history = modelCall("copied", copyUsd);
		const anonymous = modelCall("", 1);
		writeJsonl(join(proj, fork, "ForkOwner.jsonl"), [
			{ type: "session", timestamp: forkStart, parentSession: `${original}.jsonl` },
			history, modelCall("independent", copyUsd), modelCall("copied", changedUsd), modelCall("copied", copyUsd, START, 3), anonymous,
		]);
		writeJsonl(join(proj, `${original}.jsonl`), [{ type: "session", timestamp: START }, history, history, anonymous]);
		const res = buildCostOverview([
			{ ts: START, sid: fork, kind: "task", line: "A", agent: "ForkOwner" },
			{ ts: START, sid: original, kind: "input" },
		], { statsDb: join(root, "stats.db"), sessionsDir: root });
		expect(res.main.calls).toBe(3);
		expect(res.main.usd).toBeCloseTo(2 * copyUsd + 1, 14);
		expect(res.tasks[0].total.calls).toBe(3);
		expect(res.tasks[0].total.usd).toBeCloseTo(2 * copyUsd + 1, 14);
		expect(res.total.calls).toBe(6);
		expect(res.dedupedCalls).toBe(2);
		expect(res.dedupedUsd).toBeCloseTo(copyUsd + changedUsd, 14);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test.each([
	{ cost_total: null },
	{ cost_total: 0, cost_unpriced: 1 },
	{ cost_total: 0, cost_unpriced: 0 },
])("fork 的 JSONL 为数据库原会话补价（%j），调用与费用归原任务", price => {
	const root = mkdtempSync(join(tmpdir(), "cost-fork-price-"));
	try {
		const proj = join(root, "project"), original = "z-original", fork = "a-fork", statsDb = join(root, "stats.db");
		const later = "2026-12-01T00:01:00.000Z";
		const copy = modelCall("copied", 2, later);
		const { model, provider, usage } = copy.message;
		const forkFile = join(proj, fork, "ForkOwner.jsonl");
		writeJsonl(forkFile, [
			{ type: "session", timestamp: START, parentSession: "OriginalOwner.jsonl" },
			{ ...copy, message: { ...copy.message, timestamp: Date.parse(START) } },
		]);
		makeStatsDb(statsDb, [{
			session_file: join(proj, original, "OriginalOwner.jsonl"), entry_id: copy.id, model, provider,
			timestamp: Date.parse(START), input_tokens: usage.input, output_tokens: usage.output, ...price,
		}]);
		const res = buildCostOverview([
			{ ts: START, sid: original, kind: "task", line: "A", agent: "OriginalOwner" },
			{ ts: later, sid: fork, kind: "task", line: "B", agent: "ForkOwner" },
		], { statsDb, sessionsDir: root });
		const expected = { calls: 1, usd: 2, tokens: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 } };
		expect(res.total).toMatchObject(expected);
		expect(res.tasks.find(t => t.task === "A")?.byRole.owner).toMatchObject(expected);
		expect(res.tasks.find(t => t.task === "B")?.total.calls).toBe(0);
		expect(res).toMatchObject({ missingCostCalls: 0, dedupedCalls: 1, dedupedUsd: 0 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("不同文件中同 ID、模型和用量的独立调用按时间区分", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-independent-"));
	try {
		const sid = "s", project = join(root, "project");
		const calls = (second: number) => {
			const success = modelCall("same-success", 2, afterStart(second));
			const { model, provider } = success.message;
			return [
				{ ...success, message: { ...success.message, timestamp: 0 } },
				{ type: "message", id: "same-error", timestamp: Date.parse(afterStart(second + 1)),
					message: { role: "assistant", model, provider, timestamp: -1, stopReason: "error", errorMessage: "429 Too Many Requests" } },
			];
		};
		writeJsonl(join(project, sid, "One.jsonl"), calls(10));
		writeJsonl(join(project, sid, "Two.jsonl"), calls(20));
		const res = buildCostOverview([{ ts: START, sid, kind: "input" }], {
			statsDb: join(root, "stats.db"), sessionsDir: root, triageLog: join(root, "triage.jsonl"),
		});
		expect(res.dedupedCalls).toBe(0);
		expect(res.total).toMatchObject({ calls: 4, errors: 2, failed429: 2, usd: 4, tokens: { input: 20, output: 4 } });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test.each([false, true])("同路径原子替换后整份重读（追加一条调用 %s）", longer => {
	const root = mkdtempSync(join(tmpdir(), "cost-replaced-"));
	try {
		const sid = "s", path = join(root, "project", sid, "Owner.jsonl");
		const replacement = `${path}.tmp`;
		const mtime = Date.parse(START) / 1000;
		const call = (usd: number, ttft: number) => {
			const row = modelCall("call", usd);
			return { ...row, message: { ...row.message, duration: 600_000, ttft } };
		};
		const overview = () => buildCostOverview([{ ts: START, sid, kind: "task", line: "A", agent: "Owner" }], {
			statsDb: join(root, "stats.db"), sessionsDir: root, triageLog: join(root, "triage.jsonl"), now: Date.parse(afterStart(900)),
		});
		writeJsonl(path, [call(1, 100_000)]);
		utimesSync(path, mtime, mtime);
		const original = statSync(path);
		expect(overview().tasks[0]).toMatchObject({ total: { usd: 1 }, timing: { firstTokenSec: 0 } });

		writeJsonl(replacement, longer ? [call(2, 400_000), modelCall("extra", 3)] : [call(2, 400_000)]);
		utimesSync(replacement, mtime, mtime);
		renameSync(replacement, path);
		const replaced = statSync(path);
		expect(replaced.mtimeMs).toBe(original.mtimeMs);
		expect(replaced.ino).not.toBe(original.ino);
		if (longer) expect(replaced.size).toBeGreaterThan(original.size);
		else expect(replaced.size).toBe(original.size);
		const warm = overview();
		expect(warm.tasks[0]).toMatchObject({ total: { usd: longer ? 5 : 2, calls: longer ? 2 : 1 }, timing: { firstTokenSec: 400 } });
		clearHelperCache();
		expect({ ...warm, scanMs: 0 }).toEqual({ ...overview(), scanMs: 0 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("同一会话的历史重名按改名时间分段，空档调用归 unassigned", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-agent-history-"));
	try {
		const sid = "main", proj = join(root, "project");
		writeJsonl(join(proj, sid, "ProjA.jsonl"), [
			modelCall("original", 2, afterStart(10)),
			modelCall("gap", 5, afterStart(90)),
			modelCall("reuse", 4, afterStart(130)),
		]);
		writeJsonl(join(proj, sid, "ProjA-2.jsonl"), [modelCall("takeover", 1, afterStart(70))]);
		const res = buildCostOverview([
			{ ts: START, sid, kind: "task", line: "A", agent: "ProjA" },
			{ ts: afterStart(60), sid, kind: "task", line: "A", agent: "ProjA-2" },
			{ ts: afterStart(120), sid, kind: "task", line: "B", agent: "proj-a" },
		], { statsDb: join(root, "stats.db"), sessionsDir: root });
		expect(res.tasks.find(t => t.task === "A")?.byRole.owner).toMatchObject({ calls: 2, usd: 3 });
		expect(res.tasks.find(t => t.task === "B")?.byRole.owner).toMatchObject({ calls: 1, usd: 4 });
		expect(res.unassigned).toMatchObject({ calls: 1, usd: 5 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("同名活跃区间重叠时只归属唯一命中的调用", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-agent-overlap-"));
	try {
		const sid = "main", agent = "OverlapAgent";
		writeJsonl(join(root, "project", sid, `${agent}.jsonl`), [
			modelCall("unique", 2, afterStart(10)),
			modelCall("overlap", 3, afterStart(130)),
		]);
		const res = buildCostOverview([
			{ ts: START, sid, kind: "task", line: "A", agent },
			{ ts: afterStart(120), sid, kind: "task", line: "B", agent },
		], { statsDb: join(root, "stats.db"), sessionsDir: root });
		expect(res.tasks.find(t => t.task === "A")?.byRole.owner).toMatchObject({ calls: 1, usd: 2 });
		expect(res.tasks.find(t => t.task === "B")?.total.calls).toBe(0);
		expect(res.unassigned).toMatchObject({ calls: 1, usd: 3 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("任务关闭后封口，旧名复用按时间归属，缺时间和登记前的调用归 unassigned", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-agent-closed-"));
	try {
		const sid = "main", agent = "DoneAgent";
		writeJsonl(join(root, "project", sid, `${agent}.jsonl`), [
			modelCall("before", 5, afterStart(-1)),
			modelCall("closed", 2, afterStart(60)),
			modelCall("reused", 4, afterStart(130)),
			modelCall("undated", 7, ""),
		]);
		const res = buildCostOverview([
			{ ts: START, sid, kind: "task", line: "A", agent },
			{ ts: afterStart(60), sid: "other-session", kind: "task", line: "A", status: "done" },
			{ ts: afterStart(120), sid, kind: "task", line: "B", agent },
		], { statsDb: join(root, "stats.db"), sessionsDir: root });
		expect(res.tasks.find(t => t.task === "A")?.byRole.owner).toMatchObject({ calls: 1, usd: 2 });
		expect(res.tasks.find(t => t.task === "B")?.byRole.owner).toMatchObject({ calls: 1, usd: 4 });
		expect(res.unassigned).toMatchObject({ calls: 2, usd: 12 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("重名帮手、审查者和主会话的费用与耗时按对应时间归属", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-agent-timing-"));
	try {
		const project = join(root, "project"), sid = "main", agent = "Shared";
		const times = [10, 90, 130];
		const user = (at: number) => ({ type: "message", timestamp: afterStart(at), message: { role: "user" } });
		const toolRun = (at: number, toolName: string, duration: number) => [
			{ type: "custom", timestamp: afterStart(at), customType: "tool_execution_start", data: { toolCallId: toolName, toolName } },
			{ type: "message", timestamp: afterStart(at + duration), message: { role: "toolResult", toolCallId: toolName } },
		];
		writeJsonl(join(project, sid, agent, "Helper.jsonl"), times.flatMap((at, i) => {
			const call = modelCall(`helper-${i}`, i + 1, afterStart(at + 2));
			return [
				user(at - 1),
				{ type: "message", id: `rate-${i}`, timestamp: afterStart(at), message: { role: "assistant", stopReason: "error", errorMessage: "429" } },
				call,
				...toolRun(at + 3, "bash", i + 1),
				...toolRun(at + 6, "wait", i + 2),
			];
		}));
		writeJsonl(join(project, sid, `${agent}Review.jsonl`), times.map((at, i) => modelCall(`review-${i}`, i + 4, afterStart(at))));
		writeJsonl(join(project, `${sid}.jsonl`), times.flatMap((at, i) => {
			// 首轮的外层时间落入空档，消息时间仍对应任务 Shared。
			const call = modelCall(`main-${i}`, i + 7, afterStart(at + 60));
			return [user(at - 1), { ...call, message: {
				...call.message, timestamp: Date.parse(afterStart(at)),
				content: [{ type: "toolCall", name: "read", arguments: { path: `agent://${agent}` } }],
			} }];
		}));
		const res = buildCostOverview([
			{ ts: START, sid, kind: "task", line: "Shared", agent },
			{ ts: START, sid, kind: "item", line: "Shared", id: "T1" },
			{ ts: afterStart(60), sid, kind: "task", line: "Shared", agent: "Renamed" },
			{ ts: afterStart(120), sid, kind: "task", line: "B", agent },
			{ ts: afterStart(120), sid, kind: "item", line: "B", id: "T1" },
		], { statsDb: join(root, "stats.db"), sessionsDir: root });
		expect(res.tasks.find(t => t.task === "Shared")).toMatchObject({
			byRole: { helpers: { usd: 1, calls: 2 }, reviewers: { usd: 4 }, mainShare: { usd: 7 } },
			items: { T1: { usd: 5, reviewUsd: 4 } },
			timing: { toolSec: 1, helperSec: 2, quotaSec: 2 },
		});
		expect(res.tasks.find(t => t.task === "B")).toMatchObject({
			byRole: { helpers: { usd: 3, calls: 2 }, reviewers: { usd: 6 }, mainShare: { usd: 9 } },
			items: { T1: { usd: 9, reviewUsd: 6 } },
			timing: { toolSec: 3, helperSec: 4, quotaSec: 2 },
		});
		expect(res.main).toMatchObject({ calls: 1, usd: 8 });
		expect(res.unassigned).toMatchObject({ calls: 3, usd: 7, errors: 1 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("分拣日志分别统计消息结果和模型批调用，兼容旧日志、坏行和轮转归档", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-triage-"));
	try {
		const triageLog = join(root, "state", "triage.jsonl");
		const records = [{ category: "wake" }, { category: "task" }, { category: "drop", reason: "pure thanks or acknowledgement" }];
		const batch = { kind: "triage_batch", items: records.length, failed: false };
		const overview = () => buildCostOverview([], { statsDb: join(root, "stats.db"), sessionsDir: root, triageLog });
		writeJsonl(`${triageLog}.1`, [batch, ...records]);
		writeJsonl(triageLog, records);
		const legacy = overview();
		expect(legacy.triageEvents).toBe(3);
		expect(legacy.triageCalls).toBeUndefined();
		for (const key of ["triageBatchAttempts", "triageBatchCoveredEvents", "triageBatchSince"]) {
			expect(legacy).not.toHaveProperty(key);
		}
		writeJsonl(triageLog, [batch, ...records], '\n{"category":');
		expect(overview()).toMatchObject({ triageEvents: 3, triageCalls: 1, triageBatchAttempts: 1, triageBatchCoveredEvents: 3 });

		const run = { kind: "triage_run", at: START, items: 3, batches: 1, failed: false };
		writeJsonl(triageLog, [{ ...run, items: 2, batches: 0 }, records[2], records[2]]);
		expect(overview()).toMatchObject({ triageEvents: 2, triageCalls: 0, triageBatchAttempts: 0, triageBatchCoveredEvents: 2, triageBatchSince: START });

		writeJsonl(triageLog, [run, ...records]);
		expect(overview()).toMatchObject({ triageEvents: 3, triageCalls: 1, triageBatchAttempts: 1, triageBatchCoveredEvents: 3, triageBatchSince: START });

		writeJsonl(triageLog, [...records, { ...run, items: 1 }, records[0]]);
		expect(overview()).toMatchObject({ triageEvents: 4, triageCalls: undefined, triageBatchAttempts: 1, triageBatchCoveredEvents: 1, triageBatchSince: START });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("JSONL 覆盖同路径的旧费用，缺金额的调用以零元入账并计数", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-missing-"));
	try {
		const sid = "sample", proj = join(root, "project"), db = join(root, "stats.db");
		const main = join(proj, `${sid}.jsonl`), empty = join(proj, sid, "Empty.jsonl");
		const nonFinite = JSON.stringify(modelCall("infinite", 99)).replace('"total":99', '"total":1e999');
		writeJsonl(main, [modelCall("undefined"), modelCall("null", null), modelCall("free", 0)], nonFinite + "\n");
		writeJsonl(empty, []);
		makeStatsDb(db, [
			{ session_file: main, entry_id: "stale-main", model: "fixture-model", cost_total: 99 },
			{ session_file: empty, entry_id: "stale-empty", model: "fixture-model", cost_total: 99 },
			{ session_file: join(proj, sid, "Old.jsonl"), entry_id: "old", model: "fixture-model", input_tokens: 1, cost_total: null },
		]);
		const res = buildCostOverview([{ ts: START, sid, kind: "task", line: "A", agent: "Old" }], {
			statsDb: db, sessionsDir: root, triageLog: join(root, "triage.jsonl"),
		});
		expect(res.main.calls).toBe(4);
		expect(res.tasks[0].total.calls).toBe(1);
		expect(res.total).toMatchObject({ calls: 5, usd: 0 });
		expect(res.missingCostCalls).toBe(4);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("缺金额计数只包含有用量的未定价调用，分拣日志读取失败时调用数未知", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-unpriced-"));
	try {
		const sid = "sample", proj = join(root, "project"), db = join(root, "stats.db");
		const old = join(proj, sid, "Old.jsonl");
		const errorCall = (id: string, errorMessage: string) => ({
			type: "message", id, timestamp: START, message: { role: "assistant", stopReason: "error", errorMessage },
		});
		writeJsonl(join(proj, `${sid}.jsonl`), [errorCall("rate-limit", "429 Too Many Requests"), errorCall("error", "Unavailable")]);
		makeStatsDb(db, [
			{ session_file: old, entry_id: "unpriced", model: "fixture-model", cache_read_tokens: 1, cost_total: 0, cost_unpriced: 1 },
			{ session_file: old, entry_id: "priced", model: "fixture-model", output_tokens: 1, cost_total: 0, cost_unpriced: 0 },
			{ session_file: old, entry_id: "db-error", model: "fixture-model", stop_reason: "error", cost_total: null, cost_unpriced: 1 },
		]);
		const res = buildCostOverview([{ ts: START, sid, kind: "input" }], { statsDb: db, sessionsDir: root, triageLog: root });
		expect(res).toMatchObject({ missingCostCalls: 1, triageEvents: 0 });
		expect(res.triageCalls).toBeUndefined();
		expect(res.total).toMatchObject({ calls: 5, errors: 3, failed429: 1, usd: 0 });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("只记了 direct_bind 的直连会话也扫得到：只绑过一个任务的归该任务负责人，绑过两个任务或当过调度主会话的仍算主会话", () => {
	const root = mkdtempSync(join(tmpdir(), "cost-direct-"));
	clearHelperCache();
	try {
		const direct = "2026-12-03T10-00-00-000Z_direct";
		const switched = "2026-12-03T11-00-00-000Z_switched";
		const desk = "2026-12-03T12-00-00-000Z_desk";
		const dbPath = join(root, "stats.db");
		makeStatsDb(dbPath, [
			{ session_file: `/s/p/${direct}.jsonl`, entry_id: "d1", model: "claude-opus-5-5", cost_total: 1.5 },
			{ session_file: `/s/p/${switched}.jsonl`, entry_id: "w1", model: "claude-opus-5-5", cost_total: 0.25 },
			{ session_file: `/s/p/${desk}.jsonl`, entry_id: "k1", model: "claude-opus-5-5", cost_total: 0.5 },
		]);
		const events: Ev[] = [
			{ ts: "2026-12-03T09:00:00.000Z", sid: "seed", kind: "task", line: "TaskA", title: "任务A", agent: "OwnerA", done_when: "ok" },
			{ ts: "2026-12-03T09:00:01.000Z", sid: "seed", kind: "task", line: "TaskB", title: "任务B", agent: "OwnerB", done_when: "ok" },
			// 直连后只聊天：任务表里只有这一条带它的会话 ID
			{ ts: "2026-12-03T10:00:00.000Z", sid: direct, kind: "direct_bind", line: "TaskA" },
			{ ts: "2026-12-03T11:00:00.000Z", sid: switched, kind: "direct_bind", line: "TaskA" },
			{ ts: "2026-12-03T11:10:00.000Z", sid: switched, kind: "direct_unbind", line: "TaskA" },
			{ ts: "2026-12-03T11:10:01.000Z", sid: switched, kind: "direct_bind", line: "TaskB" },
			{ ts: "2026-12-03T12:00:00.000Z", sid: desk, kind: "input", cwd: "/w" },
			{ ts: "2026-12-03T12:30:00.000Z", sid: desk, kind: "direct_bind", line: "TaskA" },
		];
		const res = buildCostOverview(events, { statsDb: dbPath, sessionsDir: join(root, "none") });
		expect(res.sessions).toBe(4);
		expect(res.total.usd).toBe(2.25);
		const a = res.tasks.find(t => t.task === "TaskA");
		expect(a?.total.usd).toBe(1.5);
		expect(a?.byRole.owner.usd).toBe(1.5);
		expect(res.tasks.find(t => t.task === "TaskB")?.total.usd).toBe(0);
		expect(res.main.usd).toBe(0.75);
		expect(res.unassigned.usd).toBe(0);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
