// 分拣的代码直判（slack_hook）、同 thread 前几条（earlier_in_thread）、任务清单带盯办链接（task_list），和直判的不送模型（triage）。
// 用临时数据目录和一个假的 omp（只回「irrelevant」并记下收到的消息和提示词）跑 sources/inbox.py。
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "cxf-triage-"));
const fakeOmp = join(home, "omp");
writeFileSync(fakeOmp, `#!/usr/bin/env python3
import json, sys
args = sys.argv[1:]
msgs = [json.loads(l) for l in open(next(a[1:] for a in args if a.startswith("@")))]
open(${JSON.stringify(join(home, "seen.json"))}, "w").write(json.dumps({"prompt": args[args.index("--system-prompt") + 1], "msgs": msgs}))
print(json.dumps({"results": [{"i": m["i"], "who": m["who"], "category": "irrelevant", "summary": "s", "reason": "r"} for m in msgs]}))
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
].map(r => JSON.stringify(r)).join("\n"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function py(code: string): unknown {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys\nsys.path.insert(0, ${JSON.stringify(import.meta.dir)})\nfrom inbox import *\n${code}`], { env: { ...process.env, DISPATCH_DESK_HOME: home } });
	if (r.exitCode) throw new Error(r.stderr.toString());
	return JSON.parse(r.stdout.toString());
}

test("slack_hook: 你发起的 thread、你说话后紧跟的 2 条直判（@组/@channel 只带 broadcast 标记交给模型）；再往后带你说的话给模型；别的组和别人的 thread 不算", () => {
	expect(py(`R = [{"ts": "1.0", "user": "U2"}, {"ts": "2.0", "user": "ME", "text": "my q"}, {"ts": "3.0", "user": "U3"}, {"ts": "4.0", "user": "U4"}, {"ts": "5.0", "user": "U5"}]
other = {"user": "U2", "reply_users": ["U3", "ME"]}
print(json.dumps([
  slack_hook({"text": "Hi team (<!channel>)"}, None, "ME"),
  slack_hook({"text": "<!here> look"}, None, "ME"),
  slack_hook({"text": "<!subteam^G1> 各位"}, None, "ME", ["G1"]),
  slack_hook({"text": "<!subteam^G2> 各位"}, None, "ME", ["G1"]),
  slack_hook({"text": "x", "ts": "3.0"}, {"user": "ME"}, "ME"),
  slack_hook({"text": "x", "ts": "3.0"}, other, "ME", (), R),
  slack_hook({"text": "x", "ts": "4.0"}, other, "ME", (), R),
  slack_hook({"text": "x", "ts": "5.0"}, other, "ME", (), R),
  slack_hook({"text": "x", "ts": "1.5"}, other, "ME", (), R),
  slack_hook({"text": "x", "ts": "3.0"}, other, "ME"),
  slack_hook({"text": "x", "ts": "3.0"}, {"user": "U2", "reply_users": ["U3"]}, "ME"),
  slack_hook({"text": "x"}, None, "ME"),
]))`)).toEqual([[null, { broadcast: "mentions @channel/@here or a group the operator belongs to" }], [null, { broadcast: "mentions @channel/@here or a group the operator belongs to" }], [null, { broadcast: "mentions @channel/@here or a group the operator belongs to" }], [null, {}],
		["thread the operator started", {}], ["reply right after the operator in this thread", {}], ["reply right after the operator in this thread", {}],
		[null, { operator_said: "my q", replies_since_operator: 2 }], [null, {}], ["thread the operator replied in", {}], [null, {}], [null, {}]]);
});

test("slack_thread_key: 父帖和它的回复同一个键", () => {
	expect(py(`print(json.dumps([slack_thread_key("${L}/p1700000000000100"), slack_thread_key("${L}/p1700000000000200?thread_ts=1700000000.000100"), slack_thread_key("nope")]))`))
		.toEqual(["C1/1700000000.000100", "C1/1700000000.000100", null]);
});

test("earlier_in_thread: 只取要的 thread，留最近 keep 条", () => {
	expect(py(`print(json.dumps(earlier_in_thread(["C1/1700000000.000100"], keep=3)))`))
		.toEqual({ "C1/1700000000.000100": ["relevant: a", "unsure: b", "irrelevant: c"] });
});

test("triage: 直判的不送模型、判相关并带理由；其余按原顺序回填；任务清单带盯办链接", () => {
	const out = py(`print(json.dumps(triage([
  {"who": "A", "where": "#t", "text": "one"},
  {"who": "B", "where": "#t", "text": "two", "hook": "thread the operator started or replied in"},
  {"who": "C", "where": "#t", "text": "three", "earlier": ["relevant: a"]},
], [{"name": "T1", "title": "t", "goal": "g", "items": ["i1"]}], {"slack": [{"task": "T1", "channel": "C9", "thread": "1.2"}], "github": [{"task": "T1", "repo": "o/r", "number": 3}]})))`);
	expect(out).toEqual([["irrelevant", null, "s", "r"], ["relevant", null, "two", "thread the operator started or replied in"], ["irrelevant", null, "s", "r"]]);
	const seen = JSON.parse(readFileSync(join(home, "seen.json"), "utf8"));
	expect(seen.msgs.map((m: { who: string }) => m.who)).toEqual(["A", "C"]);
	expect(seen.msgs.some((m: object) => "hook" in m)).toBe(false);
	expect(seen.msgs[1].earlier).toEqual(["relevant: a"]);
	expect(seen.prompt).toContain("watches: slack C9 thread 1.2, PR o/r#3");
});

test("pure_ack: 只有致谢和应答的直接判无关；带事实或请求的不命中", () => {
	expect(py(`print(json.dumps([pure_ack(t) for t in ["Thanks!", "嗯", "是的", "可以", "对", "行", "ok", "好的，我看下", "Booking.com recovered", "谢谢 Joy.  Hi team (<!channel>), 大家一起给Joy 一些建议哈", "排队中", ""]]))`))
		.toEqual([true, true, false, false, false, false, true, false, false, false, false, false]);
});

test("triage: 纯致谢不送模型、记为 irrelevant；有内容的照常问模型", () => {
	const out = py(`print(json.dumps(triage([{"who": "A", "where": "#t", "text": "thanks"}, {"who": "B", "where": "#t", "text": "Booking.com recovered"}], [])))`);
	expect(out).toEqual([["irrelevant", null, "thanks", "pure thanks or acknowledgement"], ["irrelevant", null, "s", "r"]]);
	expect(JSON.parse(readFileSync(join(home, "seen.json"), "utf8")).msgs.map((m: { who: string }) => m.who)).toEqual(["B"]);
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

test("slack_hook: @组/@channel 不再直判，只给模型一个 broadcast 标记；你发起的 thread 等直判不变并带上标记", () => {
	expect(py(`print(json.dumps([
  slack_hook({"text": "Hi <!subteam^G1> 可选参加"}, None, "ME", ["G1"]),
  slack_hook({"text": "<!channel> x"}, None, "ME"),
  slack_hook({"text": "plain"}, None, "ME", ["G1"]),
  slack_hook({"text": "<!subteam^G1> x", "ts": "3.0"}, {"user": "ME"}, "ME", ["G1"]),
  slack_hook({"text": "<!subteam^G2> x"}, None, "ME", ["G1"]),
]))`)).toEqual([[null, { broadcast: "mentions @channel/@here or a group the operator belongs to" }], [null, { broadcast: "mentions @channel/@here or a group the operator belongs to" }], [null, {}],
		["thread the operator started", { broadcast: "mentions @channel/@here or a group the operator belongs to" }], [null, {}]]);
});

test("triage: 带 broadcast 标记的消息送给模型（不直判相关）；提示词写明广播不等于相关", () => {
	const out = py(`print(json.dumps(triage([{"who": "A", "where": "#t", "text": "<!subteam^G1> 可选参加", "broadcast": "x"}], [])))`);
	expect(out).toEqual([["irrelevant", null, "s", "r"]]);
	const seen = JSON.parse(readFileSync(join(home, "seen.json"), "utf8"));
	expect(seen.msgs[0].broadcast).toBe("x");
	expect(seen.prompt).toContain("optional");
});

test("mention_only_channels: 没开分拣或没配组时不补扫；开了才补扫没绑任务的配置频道", () => {
	expect(py(`c = {"C1": {"name": "a"}, "C2": {"name": "b"}}
print(json.dumps([sorted(mention_only_channels(c, {"C1": {}}, True, ["G"])), mention_only_channels(c, {"C1": {}}, False, ["G"]), mention_only_channels(c, {"C1": {}}, True, [])]))`))
		.toEqual([["C2"], {}, {}]);
});
