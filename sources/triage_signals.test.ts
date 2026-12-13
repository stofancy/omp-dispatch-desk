// 分拣：同 thread 前几条（earlier_in_thread）、三种去向（drain：丢掉 / 记进任务 / 叫醒）、模型答坏了宁可叫醒（parse_triage）。
// 用临时数据目录和一个假的 omp（按消息里的 want 字段回答，并记下收到的消息和提示词）跑 sources/inbox.py。
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "cxf-triage-"));
const fakeOmp = join(home, "omp");
writeFileSync(fakeOmp, `#!/usr/bin/env python3
import json, sys
args = sys.argv[1:]
msgs = [json.loads(l) for l in open(next(a[1:] for a in args if a.startswith("@")))]
open(${JSON.stringify(join(home, "seen.json"))}, "w").write(json.dumps({"prompt": args[args.index("--system-prompt") + 1], "msgs": msgs}))
print(json.dumps({"results": [{"i": m["i"], "who": m["who"], "category": m.get("want", "drop"), "task": m.get("want_task", ""), "summary": "s", "reason": "r"} for m in msgs]}))
`);
chmodSync(fakeOmp, 0o755);
writeFileSync(join(home, "config.json"), JSON.stringify({ triage: { about: "Parker", command: fakeOmp } }));
mkdirSync(join(home, "state"));
const L = "https://x.slack.com/archives/C1";
writeFileSync(join(home, "state", "triage.jsonl"), [
	{ category: "irrelevant", link: `${L}/p1700000000000100`, summary: "top" },
	{ category: "relevant", link: `${L}/p1700000000000200?thread_ts=1700000000.000100`, summary: "a" },
	{ category: "unsure", link: `${L}/p1700000000000300?thread_ts=1700000000.000100`, summary: "b" },
	{ category: "irrelevant", link: `${L}/p1700000000000400?thread_ts=1700000000.000100`, summary: "c" },
	{ category: "relevant", link: `${L}/p1700000000000500?thread_ts=1700000009.000100`, summary: "other thread" },
].map(r => `${JSON.stringify(r)}\n`).join(""));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function py(code: string): unknown {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys\nsys.path.insert(0, ${JSON.stringify(import.meta.dir)})\nfrom inbox import *\n${code}`], { env: { ...process.env, DISPATCH_DESK_HOME: home } });
	if (r.exitCode) throw new Error(r.stderr.toString());
	return JSON.parse(r.stdout.toString());
}

test("slack_thread_key: 父帖和它的回复同一个键", () => {
	expect(py(`print(json.dumps([slack_thread_key("${L}/p1700000000000100"), slack_thread_key("${L}/p1700000000000200?thread_ts=1700000000.000100"), slack_thread_key("nope")]))`))
		.toEqual(["C1/1700000000.000100", "C1/1700000000.000100", null]);
});

test("earlier_in_thread: 只取要的 thread，留最近 keep 条", () => {
	expect(py(`print(json.dumps(earlier_in_thread(["C1/1700000000.000100"], keep=3)))`))
		.toEqual({ "C1/1700000000.000100": ["relevant: a", "unsure: b", "irrelevant: c"] });
});

test("pure_ack: 只有致谢和应答的直接判无关；带事实或请求的不命中", () => {
	expect(py(`print(json.dumps([pure_ack(t) for t in ["Thanks!", "嗯", "是的", "可以", "对", "行", "ok", "好的，我看下", "Booking.com recovered", "谢谢 Joy.  Hi team (<!channel>), 大家一起给Joy 一些建议哈", "排队中", "", "没意见，多谢", "没意见，但 77738 还要改"]]))`))
		.toEqual([true, true, false, false, false, false, true, false, false, false, false, false, true, false]);
});

test("muted: 配置里列的讨论串静音，同频道别的讨论串不受影响", () => {
	writeFileSync(join(home, "config.json"), JSON.stringify({ triage: { about: "Parker", command: fakeOmp }, slack: { muted_threads: ["C1:1700000000.000100"] } }));
	expect(py(`print(json.dumps([muted("C1", "1700000000.000100"), muted("C1", "1700000000.000200"), muted("C2", "1700000000.000100")]))`)).toEqual([true, false, false]);
	writeFileSync(join(home, "config.json"), JSON.stringify({ triage: { about: "Parker", command: fakeOmp } }));
});

test("live_line: 频道配置里写死的任务关了就不再算归属；没有任务清单时不过滤", () => {
	expect(py(`print(json.dumps([live_line("T1", {"T1"}), live_line("T2", {"T1"}), live_line("T2", None), live_line(None, {"T1"})]))`)).toEqual(["T1", null, "T2", null]);
});

test("bind_channels: 整频道必须绑定未完成的任务；任务关了自动撤掉；任务登记的整频道算那个任务的", () => {
	const out = py(`print(json.dumps(bind_channels({"C1": {"name": "#a", "line": "T1"}, "C2": {"name": "#team"}, "C3": {"name": "#c", "line": "DONE"}}, [{"task": "T2", "channel": "C4"}, {"task": "T2", "channel": "C2"}, {"task": "T2", "channel": "C1", "thread": "1.2"}], {"T1", "T2"}, lambda ch: "#" + ch)))`) as [Record<string, { line: string }>, string[]];
	expect(Object.fromEntries(Object.entries(out[0]).map(([k, v]) => [k, v.line]))).toEqual({ C1: "T1", C2: "T2", C4: "T2" });
	expect(out[1]).toEqual(["#c"]);
});

test("mention_only_channels: 没开分拣或没配组时不补扫；开了才补扫没绑任务的配置频道", () => {
	expect(py(`c = {"C1": {"name": "a"}, "C2": {"name": "b"}}
print(json.dumps([sorted(mention_only_channels(c, {"C1": {}}, True, ["G"])), mention_only_channels(c, {"C1": {}}, False, ["G"]), mention_only_channels(c, {"C1": {}}, True, [])]))`))
		.toEqual([["C2"], {}, {}]);
});

test("pure_ack: 纯致谢不问模型直接丢；有内容的照常问模型", () => {
	const out = py(`print(json.dumps(triage([{"who": "A", "where": "#t", "text": "thanks"}, {"who": "B", "where": "#t", "text": "Booking.com recovered"}], [])))`);
	expect(out).toEqual([["drop", null, "thanks", "pure thanks or acknowledgement"], ["drop", null, "s", "r"]]);
	expect(JSON.parse(readFileSync(join(home, "seen.json"), "utf8")).msgs.map((m: { who: string }) => m.who)).toEqual(["B"]);
});

test("同一句没问题：闲聊直接过滤，待确认任务线程交给分拣", () => {
	const out = py(`print(json.dumps(triage([
	  {"who": "A", "where": "#chat", "text": "没问题"},
	  {"who": "B", "where": "#work", "text": "没问题", "task_hint": "发布", "thread": "可以按现版合入吗？", "want": "wake"}
	], [{"name": "发布"}])))`);
	expect((out as unknown[][]).map(r => r[0])).toEqual(["drop", "wake"]);
	expect(JSON.parse(readFileSync(join(home, "seen.json"), "utf8")).msgs.map((m: { who: string }) => m.who)).toEqual(["B"]);
});

test("parse_triage: 答缺、人对不上、不认识的类别、记进任务却没给表里的任务名，都算叫醒（宁可多打扰也不漏）", () => {
	const out = py(`print(json.dumps(parse_triage(json.dumps({"results": [
  {"i": 0, "who": "A", "category": "drop"},
  {"i": 1, "who": "X", "category": "drop"},
  {"i": 2, "who": "C", "category": "irrelevant"},
  {"i": 3, "who": "D", "category": "task", "task": "NOPE"},
  {"i": 4, "who": "E", "category": "task", "task": "T1"},
]}), [{"who": w} for w in "ABCDEF"], {"T1"})))`) as unknown[][];
	expect(out.map(r => [r[0], r[1]])).toEqual([["drop", null], ["wake", null], ["wake", null], ["wake", null], ["task", "T1"], ["wake", null]]);
});

// drain：写 raw → 三种去向。事件的 ctx（只给模型看）里放 want 指挥假模型
interface TriageRecord { at: string; kind?: string; items?: number; batches?: number; failed?: boolean; category?: string; who?: string; reason?: string }
function drainRun(events: Array<Record<string, unknown>>, batchSize?: number): { counts: Record<string, number>; woke: string[]; task: Array<Record<string, string>>; raw: number; log: TriageRecord[] } {
	return py(`import os, glob, time
${batchSize === undefined ? "" : `import inbox\ninbox.TRIAGE_BATCH = ${batchSize}`}
INBOX_RAW.mkdir(parents=True, exist_ok=True)
for n, e in enumerate(json.loads(${JSON.stringify(JSON.stringify(events))})):
    p = INBOX_RAW / f"{n:019d}-slack-k{n}.json"
    p.write_text(json.dumps(e))
    os.utime(p, (time.time() - 600, time.time() - 600))
young = INBOX_RAW / "9999999999999999999-slack-young.json"
young.write_text(json.dumps({"who": "Y", "where": "#t", "text": "still waiting"}))
before = len(TRIAGE_LOG.read_text().splitlines())
counts = drain()
woke = [json.loads(open(f).read()) for f in sorted(glob.glob(str(INBOX_NEW / "*.json")))]
tf = HOME / "lines" / "T_1" / "inbox.jsonl"
task = [json.loads(l) for l in tf.read_text().splitlines()] if tf.exists() else []
log = [json.loads(l) for l in TRIAGE_LOG.read_text().splitlines()[before:]]
print(json.dumps({"counts": counts, "woke": [w["who"] + "|" + w.get("triage", "") for w in woke], "task": task, "raw": len(list(INBOX_RAW.glob("*.json"))), "log": log}))`) as never;
}

test("drain: 每条一个去向——丢掉只记日志、记进任务写 lines/<任务>/inbox.jsonl 不叫醒、叫醒写进 inbox/new 带理由；没放够时间的留着下一轮", () => {
	writeFileSync(join(home, "state", "watch.json"), JSON.stringify({ tasks: [{ name: "T 1", title: "t", goal: "g", items: [] }] }));
	const out = drainRun([
		{ source: "slack", who: "Kyle", where: "DM Kyle", link: "https://x.slack.com/archives/D1/p1700000000000100", text: "啥会 我没有会议", ctx: { want: "drop" }, urgent: true },
		{ source: "slack", who: "Leo", where: "#team (thread reply)", link: "https://x.slack.com/archives/C1/p1700000000000200?thread_ts=1700000000.000100", text: "11 点还行", ctx: { want: "task", want_task: "T 1" }, line: "T 1" },
		{ source: "slack", who: "Cherry", where: "#team (thread reply)", link: "https://x.slack.com/archives/C1/p1700000000000300?thread_ts=1700000000.000100", text: "77700 还需要吗？", ctx: { want: "wake", want_task: "T 1" } },
	]);
	expect(out.counts).toEqual({ drop: 1, task: 1, wake: 1 });
	expect(out.woke).toEqual(["Cherry|about T 1: r"]);
	expect(out.task.map(r => [r.who, r.text])).toEqual([["Leo", "11 点还行"]]);
	expect(out.raw).toBe(1); // 刚到的那条还没分拣
	const woke = JSON.parse(readFileSync(join(home, "inbox", "new", readdirSync(join(home, "inbox", "new"))[0]), "utf8"));
	expect("ctx" in woke).toBe(false); // 只给模型的上下文不送进主会话
	// 同一条（推送和补读都读到）不会再进收件箱
	expect(py(`print(json.dumps(seen("slack", "k0")))`)).toBe(true);
	rmSync(join(home, "inbox"), { recursive: true, force: true });
	rmSync(join(home, "lines"), { recursive: true, force: true });
});

test("drain: 混合消息记录一批，纯致谢记录零批，两轮都写逐条结果", () => {
	try {
		const mixed = drainRun([
			{ who: "A", where: "#team", text: "请确认发布时间", ctx: { want: "wake" } },
			{ who: "B", where: "#team", text: "发布已完成" },
			{ who: "C", where: "#chat", text: "Thanks!" },
		]);
		expect(mixed.log[0]).toEqual({ at: expect.any(String), kind: "triage_run", items: 3, batches: 1, failed: false });
		expect(mixed.log.filter(r => r.category).map(r => [r.who, r.category])).toEqual([["A", "wake"], ["B", "drop"], ["C", "drop"]]);
		expect(JSON.parse(readFileSync(join(home, "seen.json"), "utf8")).msgs.map((m: { who: string }) => m.who)).toEqual(["A", "B"]);
		const ack = drainRun([{ who: "D", where: "#chat", text: "谢谢！" }]);
		expect(ack.log).toHaveLength(2);
		expect(ack.log[0]).toEqual({ at: expect.any(String), kind: "triage_run", items: 1, batches: 0, failed: false });
		expect(ack.log[1]).toMatchObject({ who: "D", category: "drop", reason: "pure thanks or acknowledgement" });
	} finally {
		rmSync(join(home, "inbox"), { recursive: true, force: true });
	}
});

test.each([[21, 20], [41, undefined]])("drain: %i 条消息分成两批，合记一条轮次标记", (count, batchSize) => {
	try {
		const out = drainRun(Array.from({ length: count }, (_, i) => ({ who: `W${i}`, text: `发布进度 ${i}` })), batchSize);
		expect(out.log[0]).toEqual({ at: expect.any(String), kind: "triage_run", items: count, batches: 2, failed: false });
		expect(out.log).toHaveLength(count + 1);
		expect(out.log.slice(1).every(r => r.category === "drop")).toBe(true);
	} finally {
		rmSync(join(home, "inbox"), { recursive: true, force: true });
	}
});

test.each([
	{ command: "/bin/false", batches: 1, error: "omp exit 1" },
	{ command: join(home, "missing-omp"), batches: 0, error: "No such file or directory" },
])("drain: 分拣失败时叫醒并报错，记录已启动 $batches 批", ({ command, batches, error }) => {
	const config = join(home, "config.json");
	writeFileSync(config, JSON.stringify({ triage: { about: "Parker", command } }));
	try {
		const [message, woke] = py(`import os, time
INBOX_RAW.mkdir(parents=True, exist_ok=True)
p = INBOX_RAW / "0000000000000000001-slack-a.json"
p.write_text(json.dumps({"who": "A", "where": "#t", "text": "hi there, need you"}))
os.utime(p, (time.time() - 600, time.time() - 600))
try:
    drain()
except RuntimeError as e:
    print(json.dumps([str(e), len(list(INBOX_NEW.glob("*.json")))]))`) as [string, number];
		expect(message).toStartWith("triage failed, woke the operator for all 1: ");
		expect(message).toContain(error);
		expect(woke).toBe(1);
		const [run, event] = readFileSync(join(home, "state", "triage.jsonl"), "utf8").trimEnd().split("\n").slice(-2).map(line => JSON.parse(line));
		expect(run).toEqual({ at: expect.any(String), kind: "triage_run", items: 1, batches, failed: true });
		expect(event).toMatchObject({ category: "wake", who: "A" });
	} finally {
		writeFileSync(config, JSON.stringify({ triage: { about: "Parker", command: fakeOmp } }));
		rmSync(join(home, "inbox"), { recursive: true, force: true });
	}
});

test("triage: 后续批次超时仍计入本轮启动次数", () => {
	expect(py(`import inbox
from subprocess import CompletedProcess, TimeoutExpired
from unittest.mock import patch
inbox.TRIAGE_BATCH = 1
log = []
with patch("inbox.subprocess.run", side_effect=[CompletedProcess([], 0, '{"results": []}', ""), TimeoutExpired("omp", 180)]):
    try:
        triage([{"who": "A", "text": "发布开始"}, {"who": "B", "text": "发布结束"}], [], batch_log=log)
    except RuntimeError:
        print(json.dumps(log))`)).toEqual([{ kind: "triage_run", items: 2, batches: 2, failed: true }]);
});

test("triage: 超时报错带上 omp 的 stderr（如连不上模型网关），不只是命令行", () => {
	expect(py(`from subprocess import TimeoutExpired
from unittest.mock import patch
err = b"Working...\\nRetrying (3/10): Couldn't connect to 192.168.0.118:4000 (connection refused)."
with patch("inbox.subprocess.run", side_effect=TimeoutExpired(["omp", "-p", "--no-session"], 180, stderr=err)):
    try:
        triage([{"who": "A", "text": "发布开始"}], [])
    except RuntimeError as e:
        print(json.dumps(str(e)))`)).toBe("omp timed out after 180s: Working...\nRetrying (3/10): Couldn't connect to 192.168.0.118:4000 (connection refused).");
});

test("write_event: 配了分拣时默认进 inbox/raw；wake=True（提醒、PR 可合并）直接进 inbox/new", () => {
	expect(py(`a = write_event("slack", "A", "DM A", "l1", urgent=True, key="a")
b = write_event("reminder", "f", "r", "l2", urgent=True, wake=True, key="b")
print(json.dumps([a, b, [p.name.split("-", 1)[1] for p in INBOX_RAW.glob("*.json")], [p.name.split("-", 1)[1] for p in INBOX_NEW.glob("*.json")]]))`)).toEqual([true, true, ["slack-a.json"], ["reminder-b.json"]]);
	rmSync(join(home, "inbox"), { recursive: true, force: true });
});

test("asked_in_channel: 频道里点名你还带问号的不丢（改成叫醒）；私信里的、没问号的、模型本来就没丢的照旧", () => {
	expect(py(`r = ("drop", None, "s", "r")
print(json.dumps([asked_in_channel({"urgent": True, "where": "#team (thread reply)", "text": "@Parker 除了Comment 的， 其他都还好吗？"}, r)[0],
  asked_in_channel({"urgent": True, "where": "DM Kyle", "text": "啥会？"}, r)[0],
  asked_in_channel({"urgent": True, "where": "#fun (thread reply)", "text": "@Parker added"}, r)[0],
  asked_in_channel({"where": "#team", "text": "anyone?"}, r)[0],
  asked_in_channel({"urgent": True, "where": "#team", "text": "ok?"}, ("task", "T", "s", "r"))[0]]))`)).toEqual(["wake", "drop", "drop", "drop", "task"]);
});

test("drain: 配了 Slack 但令牌文件读不到、批次里没有 Slack 消息时照常分拣出队；Slack 上下文取不到也不挡整批", () => {
	const h = mkdtempSync(join(tmpdir(), "cxf-notoken-"));
	try {
		writeFileSync(join(h, "config.json"), JSON.stringify({ triage: { about: "Parker", command: fakeOmp }, slack: { me: "U1", user_token: { file: join(h, "missing-token") } } }));
		mkdirSync(join(h, "state"));
		const r = Bun.spawnSync(["python3", "-c", `import sys, json, os, time
sys.path.insert(0, ${JSON.stringify(import.meta.dir)})
from inbox import *
import triage_poll
INBOX_RAW.mkdir(parents=True, exist_ok=True)
def put(name, ev):
    p = INBOX_RAW / name
    p.write_text(json.dumps(ev))
    os.utime(p, (time.time() - 600, time.time() - 600))
put("0000000000000000001-feishu-a.json", {"source": "feishu", "who": "A", "where": "飞书群", "text": "需要你看一下", "ctx": {"want": "wake"}})
first = drain(context=triage_poll.slack_context)
put("0000000000000000002-slack-b.json", {"source": "slack", "who": "B", "where": "DM B", "link": "https://x.slack.com/archives/D1/p1700000000000100", "text": "在吗", "ctx": {"want": "drop"}})
second = drain(context=triage_poll.slack_context)
print(json.dumps([first, second, len(list(INBOX_RAW.glob("*.json"))), len(list(INBOX_NEW.glob("*.json")))]))`], { env: { ...process.env, DISPATCH_DESK_HOME: h } });
		if (r.exitCode) throw new Error(r.stderr.toString());
		expect(JSON.parse(r.stdout.toString())).toEqual([{ wake: 1 }, { drop: 1 }, 0, 1]);
	} finally {
		rmSync(h, { recursive: true, force: true });
	}
});
