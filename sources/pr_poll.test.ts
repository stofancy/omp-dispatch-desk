// GitHub 事件过滤：评论、改动请求照推；approve 不直接推，凑齐可合并才推一次。
import { expect, test } from "bun:test";

function py(code: string): unknown {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys, os, tempfile\nos.environ["DISPATCH_DESK_HOME"] = tempfile.mkdtemp()\nopen(os.environ["DISPATCH_DESK_HOME"] + "/config.json", "w").write("{}")\nsys.path.insert(0, ${JSON.stringify(import.meta.dir)})\nfrom pr_poll import *\n${code}`]);
	if (r.exitCode) throw new Error(r.stderr.toString());
	return JSON.parse(r.stdout.toString());
}

test("wanted_hit: 评论和改动请求推；approve、空正文的 COMMENTED 外壳、DISMISSED 不推", () => {
	expect(py(`print(json.dumps([wanted_hit("comment", "x"), wanted_hit("review comment", "x"), wanted_hit("review CHANGES_REQUESTED", ""), wanted_hit("review COMMENTED", "总体意见"), wanted_hit("review COMMENTED", ""), wanted_hit("review APPROVED", "lgtm"), wanted_hit("review DISMISSED", "")]))`))
		.toEqual([true, true, true, true, false, false, false]);
});

test("ready_to_merge: 要求审查的看 reviewDecision=APPROVED 且无冲突；没要求审查的看 mergeable", () => {
	expect(py(`print(json.dumps([ready_to_merge({"reviewDecision": "APPROVED", "mergeable": "MERGEABLE"}), ready_to_merge({"reviewDecision": "APPROVED", "mergeable": "CONFLICTING"}), ready_to_merge({"reviewDecision": "REVIEW_REQUIRED", "mergeable": "MERGEABLE"}), ready_to_merge({"reviewDecision": "", "mergeable": "MERGEABLE"}), ready_to_merge({"reviewDecision": None, "mergeable": "UNKNOWN"}), ready_to_merge({"reviewDecision": "CHANGES_REQUESTED", "mergeable": "MERGEABLE"})]))`))
		.toEqual([true, false, false, true, false, false]);
});

// 假 gh：一个打开的 PR（别人开的、任务登记的），评论/review 由测试给；pr view 的结果和是否报错由测试给
const sim = (rounds: string) => py(`
import pr_poll
pr_poll.write_event = lambda *a, **k: EVENTS.append(k.get("note"))
EVENTS = []
URL = "https://github.com/o/r/pull/7"
S = {"gh_me": "me", "gh": {URL: "2026-01-01T00:00:00Z"}}
R = {"reviews": [], "comments": [], "view": {}, "view_fail": False, "t": 0}
def fake(args):
    a = " ".join(args)
    if "search prs" in a: return []
    if args[:2] == ["gh", "api"] and args[2].endswith("/pulls/7"): return {"state": "open", "html_url": URL, "number": 7, "title": "t", "updated_at": f"2026-01-0{R['t']}T00:00:00Z"}
    if "/issues/7/comments" in a: return R["comments"]
    if "/pulls/7/comments" in a: return []
    if "/pulls/7/reviews" in a: return R["reviews"]
    if args[:3] == ["gh", "pr", "view"]:
        if R["view_fail"]: raise RuntimeError("boom")
        return R["view"]
pr_poll.run_json = fake
PLAN = [{"repo": "o/r", "number": 7, "task": "T"}]
FAILED = []
def rnd(t, reviews=(), comments=(), view=None, fail=False):
    R.update(t=t, reviews=list(reviews), comments=list(comments), view=view or {}, view_fail=fail)
    pr_poll.github(S, PLAN, FAILED)
def approve(t): return {"submitted_at": f"2026-01-0{t}T01:00:00Z", "user": {"login": "bob"}, "html_url": f"u{t}", "state": "APPROVED", "body": ""}
OK = {"reviewDecision": "APPROVED", "mergeable": "MERGEABLE"}
${rounds}
print(json.dumps({"events": EVENTS, "failed": len(FAILED), "seen": S["gh"][URL]}))`) as { events: string[]; failed: number; seen: string };

test("approve 凑齐可合并只推一次：之后再来 approve、decision 仍是 APPROVED 也不再推；decision 变过再回来才重新等", () => {
	const out = sim(`
rnd(2, [approve(2)], view={"reviewDecision": "REVIEW_REQUIRED", "mergeable": "MERGEABLE"})
rnd(3, [approve(2), approve(3)], view=OK)
rnd(4, [approve(2), approve(3), approve(4)], view=OK)
rnd(5, [approve(2), approve(3), approve(4), approve(5)], view=OK)
rnd(6, [], view={"reviewDecision": "CHANGES_REQUESTED", "mergeable": "MERGEABLE"})
rnd(7, [approve(7)], view=OK)`);
	expect(out.events).toEqual(["review APPROVED: ready to merge", "review APPROVED: ready to merge"]);
});

test("gh pr view 失败：评论已写出的游标照样前进（不重推）、记进 failed、不中止", () => {
	const c = { created_at: "2026-01-02T02:00:00Z", user: { login: "bob" }, html_url: "c1", body: "请看" };
	const out = sim(`
rnd(2, [approve(2)], [${JSON.stringify(c)}], fail=True)
rnd(3, [approve(2)], [${JSON.stringify(c)}], fail=True)`);
	expect(out.events).toEqual(["comment"]);
	expect(out.failed).toBe(2);
	expect(out.seen >= "2026-01-03").toBe(true);
});
