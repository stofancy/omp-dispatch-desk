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

test("ready_to_merge: 审查齐了且合并状态放行才算；必需检查没过（BLOCKED）、草稿、冲突、还在算（UNKNOWN）都不算", () => {
	expect(py(`v = lambda d, m, draft=False: {"reviewDecision": d, "mergeStateStatus": m, "isDraft": draft}
print(json.dumps([ready_to_merge(v("APPROVED", "CLEAN")), ready_to_merge(v("APPROVED", "UNSTABLE")), ready_to_merge(v("APPROVED", "BLOCKED")), ready_to_merge(v("APPROVED", "UNKNOWN")), ready_to_merge(v("APPROVED", "DIRTY")), ready_to_merge(v("APPROVED", "CLEAN", True)), ready_to_merge(v("", "CLEAN")), ready_to_merge(v(None, "BLOCKED")), ready_to_merge(v("REVIEW_REQUIRED", "CLEAN")), ready_to_merge(v("CHANGES_REQUESTED", "CLEAN"))]))`))
		.toEqual([true, true, false, false, false, false, true, false, false, false]);
});


// 假 gh：一个打开的 PR（别人开的、任务登记的），评论/review 由测试给；pr view 的结果和是否报错由测试给
const sim = (rounds: string) => py(`
import pr_poll
from pr_poll import iso_ago
pr_poll.gh_event = lambda *a, **k: EVENTS.append(k.get("note"))
EVENTS = []
URL = "https://github.com/o/r/pull/7"
S = {"gh_me": "me", "gh": {URL: "2026-01-01T00:00:00Z"}}
R = {"reviews": [], "comments": [], "view": {}, "view_fail": False, "t": 0, "ci": {"headRefOid": "s1", "statusCheckRollup": []}}
def fake(args):
    a = " ".join(args)
    if "search prs" in a: return []
    if args[:2] == ["gh", "api"] and args[2].endswith("/pulls/7"): return {"state": "open", "html_url": URL, "number": 7, "title": "t", "updated_at": f"2026-01-0{R['t']}T00:00:00Z"}
    if "/issues/7/comments" in a: return R["comments"]
    if "/pulls/7/comments" in a: return []
    if "/pulls/7/reviews" in a: return R["reviews"]
    if args[:3] == ["gh", "pr", "view"] and "statusCheckRollup" in a: return R["ci"]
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
OK = {"reviewDecision": "APPROVED", "mergeStateStatus": "CLEAN", "isDraft": False}
${rounds}
print(json.dumps({"events": EVENTS, "failed": len(FAILED), "seen": S["gh"][URL]}))`) as { events: string[]; failed: number; seen: string };

test("approve 凑齐可合并只推一次：之后再来 approve、decision 仍是 APPROVED 也不再推；decision 变过再回来才重新等", () => {
	const out = sim(`
rnd(2, [approve(2)], view={"reviewDecision": "REVIEW_REQUIRED", "mergeStateStatus": "BLOCKED", "isDraft": False})
rnd(3, [approve(2), approve(3)], view=OK)
rnd(4, [approve(2), approve(3), approve(4)], view=OK)
rnd(5, [approve(2), approve(3), approve(4), approve(5)], view=OK)
rnd(6, [], view={"reviewDecision": "CHANGES_REQUESTED", "mergeStateStatus": "BLOCKED", "isDraft": False})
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

test("CI 先阻塞后放行：BLOCKED 时不推「可合并」，放行那一轮才推一次", () => {
	const out = sim(`
BLK = {"reviewDecision": "APPROVED", "mergeStateStatus": "BLOCKED", "isDraft": False}
rnd(2, [approve(2)], view=BLK)
rnd(3, [approve(2)], view=BLK)
rnd(4, [approve(2)], view=OK)
rnd(5, [approve(2)], view=OK)`);
	expect(out.events).toEqual(["review APPROVED: ready to merge"]);
});

test("带正文的 approve：正文照评论推，批准状态另记，之后凑齐照推「可合并」", () => {
	const out = sim(`
a = approve(2); a["body"] = "合并前先补截图"
rnd(2, [a], view={"reviewDecision": "APPROVED", "mergeStateStatus": "BLOCKED", "isDraft": False})
rnd(3, [a], view=OK)`);
	expect(out.events).toEqual(["review APPROVED", "review APPROVED: ready to merge"]);
});

test("两轮之间收到评论并合并：关闭前补读评论，再推 merged；读不了就不清状态下一轮再来", () => {
	const out = sim(`
URL2 = "https://github.com/o/r/pull/8"
S["gh"][URL2] = "2026-01-01T00:00:00Z"
def fake2(args):
    a = " ".join(args)
    if args[:2] == ["gh", "api"] and args[2].endswith("/pulls/8"): return {"state": "closed", "html_url": URL2, "title": "t8", "merged_at": "2999-01-02T00:00:00Z", "merged_by": {"login": "bob"}}
    if "/issues/8/comments" in a: return [{"created_at": iso_ago(3600), "user": {"login": "bob"}, "html_url": "c8", "body": "合并后记得回填工单"}]
    if "/pulls/8/" in a: return []
    return fake(args)
pr_poll.run_json = fake2
rnd(2)`);
	expect(out.events).toEqual(["comment", "merged"]);
});

test("同一条动态重复写只进一次收件箱：游标丢了重读不会重复推送", () => {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys, os, tempfile
os.environ["DISPATCH_DESK_HOME"] = tempfile.mkdtemp()
open(os.environ["DISPATCH_DESK_HOME"] + "/config.json", "w").write("{}")
sys.path.insert(0, ${JSON.stringify(import.meta.dir)})
import pr_poll, glob
a = pr_poll.gh_event("bob", "o/r#1 t", "https://x/pull/1#c1", note="comment", text="hi")
b = pr_poll.gh_event("bob", "o/r#1 t", "https://x/pull/1#c1", note="comment", text="hi")
c = pr_poll.gh_event("bob", "o/r#1 t", "https://x/pull/1#c2", note="comment", text="hi")
print(json.dumps([a, b, c, len(glob.glob(os.environ["DISPATCH_DESK_HOME"] + "/inbox/new/*.json"))]))`]);
	if (r.exitCode) throw new Error(r.stderr.toString());
	expect(JSON.parse(r.stdout.toString())).toEqual([true, false, true, 2]);
});

test("很久以前已关闭、游标还停在旧日期的 PR：只补读最近两天的评论，旧评论不重新推", () => {
	const out = sim(`
URL2 = "https://github.com/o/r/pull/8"
S["gh"][URL2] = "2026-01-01T00:00:00Z"
def fake2(args):
    a = " ".join(args)
    if args[:2] == ["gh", "api"] and args[2].endswith("/pulls/8"): return {"state": "closed", "html_url": URL2, "title": "t8", "merged_at": "2026-01-02T00:00:00Z", "merged_by": {"login": "bob"}}
    if "/issues/8/comments" in a: return [{"created_at": "2026-01-02T00:00:00Z", "user": {"login": "bob"}, "html_url": "old", "body": "旧评论"}, {"created_at": iso_ago(3600), "user": {"login": "bob"}, "html_url": "new", "body": "新评论"}]
    if "/pulls/8/" in a: return []
    return fake(args)
pr_poll.run_json = fake2
rnd(2)`);
	expect(out.events).toEqual(["comment"]);
});

test("ADO 事件不去重：同一个讨论串的第二条回复、第二位审批人的投票都照推", () => {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys, os, tempfile, glob
os.environ["DISPATCH_DESK_HOME"] = tempfile.mkdtemp()
open(os.environ["DISPATCH_DESK_HOME"] + "/config.json", "w").write("{}")
sys.path.insert(0, ${JSON.stringify(import.meta.dir)})
import pr_poll
a = pr_poll.write_event("ado", "ann", "w", "https://dev/pr/1?discussionId=5", note="comment", text="first")
b = pr_poll.write_event("ado", "bob", "w", "https://dev/pr/1?discussionId=5", note="comment", text="second")
c = pr_poll.write_event("ado", "ann", "w", "https://dev/pr/1", note="vote: approved")
d = pr_poll.write_event("ado", "bob", "w", "https://dev/pr/1", note="vote: approved")
print(json.dumps([a, b, c, d, len(glob.glob(os.environ["DISPATCH_DESK_HOME"] + "/inbox/new/*.json"))]))`]);
	if (r.exitCode) throw new Error(r.stderr.toString());
	expect(JSON.parse(r.stdout.toString())).toEqual([true, true, true, true, 4]);
});

test("记下 PR 状态：登记的 PR 开着记 open；合并后记 merged、关掉没合记 closed，键和插件一致", () => {
	const r = py(`
import pr_poll
pr_poll.gh_event = lambda *a, **k: None
S = {"gh_me": "me", "gh": {}}
P = {"state": "open", "merged_at": None}
def fake(args):
    a = " ".join(args)
    if "search prs" in a: return []
    if args[:2] == ["gh", "api"] and "/pulls/" in args[2] and args[2].count("/") == 4:
        n = int(args[2].rsplit("/", 1)[1])
        return {"state": P["state"] if n == 7 else "closed", "merged_at": P["merged_at"] if n == 7 else None, "html_url": f"https://github.com/O/r/pull/{n}", "number": n, "title": "t", "updated_at": "2026-01-01T00:00:00Z", "user": {"login": "bob"}}
    return []
pr_poll.run_json = fake
PLAN = [{"repo": "O/r", "number": 7, "task": "T"}, {"repo": "O/r", "number": 9, "task": "T"}]
out = []
pr_poll.github(S, PLAN, [])
out.append({k: (v["state"], v.get("mine")) for k, v in S["status"].items()})
P.update(state="closed", merged_at="2026-01-02T00:00:00Z")
pr_poll.github(S, PLAN, [])
out.append({k: v["state"] for k, v in S["status"].items()})
print(json.dumps(out))`);
	expect(r).toEqual([{ "github:o/r#7": ["open", false], "github:o/r#9": ["closed", null] }, { "github:o/r#7": "merged", "github:o/r#9": "closed" }]);
});

test("ado_ready: 不是草稿、没冲突、每条阻断策略都通过才算可合并；还有策略没过、没有阻断策略都不算", () => {
	expect(py(`ok = lambda s, b=True: {"status": s, "configuration": {"isBlocking": b, "isEnabled": True}}
pr = {"isDraft": False, "mergeStatus": "succeeded"}
print(json.dumps([ado_ready(pr, [ok("approved"), ok("approved")]), ado_ready(pr, [ok("approved"), ok("queued")]), ado_ready(pr, [ok("approved"), ok("rejected", False)]),
  ado_ready({**pr, "isDraft": True}, [ok("approved")]), ado_ready({**pr, "mergeStatus": "conflicts"}, [ok("approved")]), ado_ready(pr, [])]))`))
		.toEqual([true, false, true, false, false, false]);
});

// 假 az：一个 ADO PR，两轮之间投票变化；只有「要求修改」和凑齐可合并叫醒主会话，「approved」单票不算事件
test("ado_pat：优先读环境变量，其次 ~/.env（支持引号与 export），没有返回 None", () => {
	const out = py(`
import os, tempfile
d = tempfile.mkdtemp()
ef = os.path.join(d, ".env")
open(ef, "w").write("# comment\\nexport AZURE_DEVOPS_PAT='file-pat'\\n")
os.environ.pop("AZURE_DEVOPS_PAT", None)
a = ado_pat(ef)
os.environ["AZURE_DEVOPS_PAT"] = "env-pat"
b = ado_pat(ef)
os.environ.pop("AZURE_DEVOPS_PAT", None)
c = ado_pat(os.path.join(d, "missing"))
print(json.dumps([a, b, c]))`) as unknown[];
	expect(out).toEqual(["file-pat", "env-pat", null]);
});

test("ADO 投票：approve 不写事件；凑齐可合并推一次「可合并」；waiting for author 推一次", () => {
	const r = Bun.spawnSync(["python3", "-c", `import json, sys, os, tempfile, glob
os.environ["DISPATCH_DESK_HOME"] = tempfile.mkdtemp()
open(os.environ["DISPATCH_DESK_HOME"] + "/config.json", "w").write(json.dumps({"triage": {"about": "x"}}))
sys.path.insert(0, ${JSON.stringify(import.meta.dir)})
import pr_poll
R = {"votes": [], "policy": "queued"}
def fake(args):
    url = args[-1]
    if "connectionData" in url: return {"authenticatedUser": {"id": "me"}}
    if "searchCriteria.creatorId" in url: return {"value": [{"pullRequestId": 5, "title": "CNP-1: t", "isDraft": False, "mergeStatus": "succeeded", "repository": {"id": "r", "name": "repo", "project": {"name": "P", "id": "p"}}, "reviewers": [{"id": n, "displayName": n, "vote": v} for n, v in R["votes"]]}]}
    if "policy/evaluations" in url: return {"value": [{"status": R["policy"], "configuration": {"isBlocking": True}}]}
    if "/threads" in url: return {"value": []}
    raise RuntimeError(url)
pr_poll.ado_pat = lambda: None
pr_poll.run_json = fake
S = {}
out = []
def rnd():
    f = []
    pr_poll.ado(S, "org", [], f)
    out.append(sorted(json.load(open(p))["note"] for p in glob.glob(os.environ["DISPATCH_DESK_HOME"] + "/inbox/new/*.json")) + ["raw:%d" % len(glob.glob(os.environ["DISPATCH_DESK_HOME"] + "/inbox/raw/*.json"))])
rnd()
R["votes"] = [("Leo", 10)]; rnd()
R["policy"] = "approved"; R["votes"] = [("Leo", 10), ("Cherry", 10)]; rnd()
rnd()
R["votes"] = [("Leo", 10), ("Cherry", -5)]; rnd()
print(json.dumps(out))`]);
	if (r.exitCode) throw new Error(r.stderr.toString());
	expect(JSON.parse(r.stdout.toString())).toEqual([
		["raw:0"],
		["raw:0"],
		["approved: ready to merge", "raw:0"],
		["approved: ready to merge", "raw:0"],
		["approved: ready to merge", "vote: waiting for author", "raw:0"],
	]);
});

// 假 tea：一个任务登记的 Gitea PR（我开的），评论、review、PR 状态和提交检查由测试给；事件读收件箱文件，验证同一条动态只进一次
const gitea = (rounds: string) => py(`
import pr_poll, glob
H = os.environ["DISPATCH_DESK_HOME"]
URL = "https://git.example/o/r/pulls/7"
R = {"comments": [], "reviews": [], "pr": {"state": "open", "merged": False, "mergeable": True, "draft": False, "title": "t", "html_url": URL, "user": {"login": "me"}, "head": {"sha": "abc"}, "base": {"ref": "main"}}, "ci": "pending", "rule": None}
def fake(args):
    assert args[:3] == ["tea", "api", "-i"] and args[3:5] == ["-l", "weidev"], args
    path = args[-1]
    if path == "user": return {"login": "me"}
    if path == "repos/o/r/pulls/7": return R["pr"]
    if path.startswith("repos/o/r/issues/7/comments"): return [c for c in R["comments"] if pr_poll.utc(c["created_at"]) > path.split("since=")[1].split("&")[0]]
    if path.startswith("repos/o/r/pulls/7/reviews?"): return R["reviews"]
    if path == "repos/o/r/pulls/7/reviews/9/comments": return [{"created_at": "2026-01-02T09:30:00+08:00", "user": {"login": "bob"}, "html_url": URL + "#issuecomment-91", "body": "这一行改一下"}]
    if path == "repos/o/r/commits/abc/status": return {"state": R["ci"], "statuses": [{"context": "ci/woodpecker/pr/test", "status": R["ci"]}]}
    if path == "repos/o/r/branch_protections/main":
        if R["rule"] is None: raise RuntimeError("tea api x: HTTP 404")
        return R["rule"]
    raise RuntimeError(path)
pr_poll.run_json = fake
S = {}
CFG = {"url": "https://git.example/", "login": "weidev"}
PLAN = [{"repo": "o/r", "number": 7, "task": "T"}]
FAILED = []
def notes():
    return sorted(json.load(open(p))["note"] for p in glob.glob(H + "/inbox/*/*.json"))
def rnd():
    pr_poll.gitea(S, CFG, PLAN, FAILED)
def review(i, state, at, body="", n=0, who="bob"):
    return {"id": i, "state": state, "submitted_at": at, "user": {"login": who}, "html_url": f"{URL}#issuecomment-{i}", "body": body, "comments_count": n, "official": True, "stale": False}
rnd()
S["gitea"][URL]["since"] = "2026-01-01T00:00:00Z"
${rounds}
print(json.dumps({"notes": notes(), "failed": FAILED, "state": S["gitea"][URL], "status": S["status"]}))`) as { notes: string[]; failed: string[]; state: { since: string; merged?: boolean; closed?: boolean }; status: Record<string, { state: string }> };

test("Gitea 评审：要求修改（带行内评论）推；approve 等提交检查过了才推一次「可合并」；时间换成 UTC 比较", () => {
	const out = gitea(`
R["reviews"] = [review(9, "REQUEST_CHANGES", "2026-01-02T09:00:00+08:00", "", 1)]
rnd()
R["reviews"].append(review(10, "APPROVED", "2026-01-03T09:00:00+08:00"))
rnd()
R["ci"] = "success"
rnd()
rnd()`);
	expect(out.failed).toEqual([]);
	expect(out.notes).toEqual(["review APPROVED: ready to merge", "review CHANGES_REQUESTED", "review comment"]);
	expect(out.state.since).toBe("2026-01-03T01:00:00Z");
});

test("Gitea 新评论：别人的推、自己的不推；游标丢了重读同一条只进一次收件箱", () => {
	const out = gitea(`
R["comments"] = [{"created_at": "2026-01-02T08:00:00+08:00", "user": {"login": "bob"}, "html_url": URL + "#issuecomment-1", "body": "请看"},
                 {"created_at": "2026-01-02T08:05:00+08:00", "user": {"login": "me"}, "html_url": URL + "#issuecomment-2", "body": "已改"}]
rnd()
S["gitea"][URL]["since"] = "2026-01-01T00:00:00Z"
rnd()`);
	expect(out.notes).toEqual(["comment"]);
	expect(out.state.since).toBe("2026-01-02T00:05:00Z");
});

test("Gitea 合并、关闭：别人合并推一次 merged，之后不再读、状态记进 status；关闭没合推 closed；第一次就已结束的只记终态不推", () => {
	const merged = gitea(`
R["pr"].update(state="closed", merged=True, merged_by={"login": "bob"})
rnd()
rnd()`);
	expect(merged.notes).toEqual(["merged"]);
	expect(merged.state.merged).toBe(true);
	expect(merged.status["gitea:git.example/o/r#7"].state).toBe("merged");
	const closed = gitea(`
R["pr"].update(state="closed")
rnd()`);
	expect(closed.notes).toEqual(["closed"]);
	const late = gitea(`
S["gitea"].clear()
R["pr"].update(state="closed", merged=True, merged_by={"login": "bob"})
rnd()
rnd()`);
	expect(late.notes).toEqual([]);
});

test("Gitea 关闭后重开：关着时只记状态不重推，重开后恢复读新评论", () => {
	const out = gitea(`
R["pr"].update(state="closed")
rnd()
rnd()
R["pr"].update(state="open")
R["comments"] = [{"created_at": "2999-01-01T08:00:00+08:00", "user": {"login": "bob"}, "html_url": URL + "#issuecomment-5", "body": "重开了，再看看"}]
rnd()`);
	expect(out.notes).toEqual(["closed", "comment"]);
	expect(out.state.closed).toBeUndefined();
	expect(out.status["gitea:git.example/o/r#7"].state).toBe("open");
});

test("Gitea 可合并按分支保护算：要两票时一票不推；票够了但必需检查还没出现不推；都齐了推一次", () => {
	const out = gitea(`
R["ci"] = "success"
R["rule"] = {"required_approvals": 2, "block_on_rejected_reviews": True, "enable_status_check": True, "status_check_contexts": ["ci/woodpecker/pr/*"]}
R["reviews"] = [review(10, "APPROVED", "2026-01-03T09:00:00+08:00")]
rnd()
R["reviews"].append(review(11, "APPROVED", "2026-01-03T10:00:00+08:00", who="ann"))
R["rule"]["status_check_contexts"] = ["ci/other"]
rnd()
R["rule"]["status_check_contexts"] = ["ci/woodpecker/pr/*"]
rnd()`);
	expect(out.failed).toEqual([]);
	expect(out.notes).toEqual(["review APPROVED: ready to merge"]);
});

test("gh_checks: 跑完才算 done，空结果是还没观测到；FAILURE、TIMED_OUT、状态 ERROR 算没过，CANCELLED、SKIPPED 不算", () => {
	expect(py(`run = lambda n, s, c=None: {"__typename": "CheckRun", "name": n, "status": s, "conclusion": c}
ctx = lambda n, s: {"__typename": "StatusContext", "context": n, "state": s}
print(json.dumps([gh_checks([run("a", "COMPLETED", "SUCCESS"), run("b", "IN_PROGRESS")]), gh_checks([run("a", "COMPLETED", "FAILURE"), run("b", "COMPLETED", "CANCELLED"), run("c", "COMPLETED", "TIMED_OUT"), ctx("d", "ERROR"), ctx("e", "PENDING")]), gh_checks(None)]))`))
		.toEqual([[true, false, []], [true, false, ["a", "c", "d"]], [false, false, []]]);
});

test("GitHub 检查没过：首次启用只记不推；同一次提交只推一次、叫醒级；推新提交再挂再推；没过的检查名写进正文", () => {
	const out = py(`
import pr_poll, glob
H = os.environ["DISPATCH_DESK_HOME"]
URL = "https://github.com/o/r/pull/7"
R = {"sha": "s1", "roll": [], "t": 1}
run = lambda n, c: {"__typename": "CheckRun", "name": n, "status": "COMPLETED", "conclusion": c}
def fake(args):
    a = " ".join(args)
    if "search prs" in a: return []
    if args[:2] == ["gh", "api"] and args[2].endswith("/pulls/7"): return {"state": "open", "html_url": URL, "number": 7, "title": "t", "updated_at": f"2026-01-0{R['t']}T00:00:00Z"}
    if args[:3] == ["gh", "pr", "view"]: return {"headRefOid": R["sha"], "statusCheckRollup": R["roll"]}
    return []
pr_poll.run_json = fake
S = {"gh_me": "me", "gh": {}}
PLAN = [{"repo": "o/r", "number": 7, "task": "T"}]
out = []
def rnd(t, sha, roll):
    R.update(t=t, sha=sha, roll=roll)
    pr_poll.github(S, PLAN, [])
    out.append(sorted((json.load(open(p))["note"], json.load(open(p)).get("text", ""), p.split("/")[-2]) for p in glob.glob(H + "/inbox/*/*.json")))
rnd(1, "s0", [run("old", "FAILURE")])
rnd(2, "s1", [run("build", "SUCCESS")])
rnd(3, "s1", [run("build", "SUCCESS"), run("test", "FAILURE")])
rnd(4, "s1", [run("build", "SUCCESS"), run("test", "FAILURE")])
rnd(5, "s2", [run("test", "FAILURE")])
print(json.dumps(out))`) as Array<Array<[string, string, string]>>;
	const failed = (text: string): [string, string, string] => ["checks failed", text, "new"];
	expect(out).toEqual([[], [], [failed("没过的检查：test")], [failed("没过的检查：test")], [failed("没过的检查：test"), failed("没过的检查：test")]]);
});

// 假 gh + 假时钟：同一个 PR（别人开的、任务登记的），检查结果、updatedAt、时间由测试给；事件读收件箱文件
const ciSim = (rounds: string) => py(`
import pr_poll, glob
H = os.environ["DISPATCH_DESK_HOME"]
URL = "https://github.com/o/r/pull/7"
R = {"sha": "s1", "roll": [], "t": 1}
CLOCK = [1_000_000.0]
pr_poll.now = lambda: CLOCK[0]
CALLS = [0]
run = lambda n, c: {"__typename": "CheckRun", "name": n, "status": "COMPLETED", "conclusion": c}
def fake(args):
    a = " ".join(args)
    if "search prs" in a: return []
    if args[:2] == ["gh", "api"] and args[2].endswith("/pulls/7"): return {"state": "open", "html_url": URL, "number": 7, "title": "t", "updated_at": f"2026-01-0{R['t']}T00:00:00Z"}
    if args[:3] == ["gh", "pr", "view"]:
        CALLS[0] += 1
        return {"headRefOid": R["sha"], "statusCheckRollup": R["roll"]}
    return []
pr_poll.run_json = fake
S = {"gh_me": "me", "gh": {}}
PLAN = [{"repo": "o/r", "number": 7, "task": "T"}]
FAILED = []
def rnd(roll, t=1, sha="s1", minutes=0):
    CLOCK[0] += minutes * 60
    R.update(t=t, sha=sha, roll=roll)
    pr_poll.github(S, PLAN, FAILED)
def notes():
    return [json.load(open(p))["note"] for p in glob.glob(H + "/inbox/*/*.json")]
${rounds}
print(json.dumps({"notes": notes(), "failed": FAILED, "calls": CALLS[0]}))`) as { notes: string[]; failed: string[]; calls: number };

test("GitHub 检查：刚提交时空结果不算跑完，PR 的 updatedAt 没变、之后才出现的失败照样入箱，只推一次", () => {
	const out = ciSim(`
rnd([])
rnd([], minutes=5)
rnd([run("build", "FAILURE")], minutes=5)
rnd([run("build", "FAILURE")], minutes=5)`);
	expect(out).toMatchObject({ notes: ["checks failed"], failed: [], calls: 3 });
});

test("GitHub 检查：已跑完（或始终没有检查）的提交低频复查，同一提交上重跑失败也会入箱；推过的提交不再查", () => {
	const out = ciSim(`
rnd([run("build", "SUCCESS")])
rnd([run("build", "SUCCESS")], minutes=10)
rnd([run("build", "SUCCESS")], minutes=40)
rnd([run("build", "FAILURE")], minutes=20)
rnd([run("build", "FAILURE")], minutes=120)`);
	// 第 1 轮首次启用只记基线；第 2、3 轮在复查间隔内不查；第 4 轮（>1 小时）复查到失败入箱；第 5 轮已推过不再查
	expect(out).toMatchObject({ notes: ["checks failed"], failed: [], calls: 2 });
});

test("GitHub 检查：收件箱写失败时不记已推，恢复后（PR 没动过）补推且只推一次", () => {
	const out = ciSim(`
real = pr_poll.write_event
BROKEN = [True]
def flaky(*a, **k):
    if BROKEN[0]: raise OSError("disk full")
    return real(*a, **k)
pr_poll.write_event = flaky
rnd([])
rnd([run("build", "FAILURE")], minutes=5)
BROKEN[0] = False
rnd([run("build", "FAILURE")], minutes=5)
rnd([run("build", "FAILURE")], minutes=5)`);
	expect(out.notes).toEqual(["checks failed"]);
	expect(out.failed).toHaveLength(1);
});

test("Gitea 检查：提交状态为空时不算跑完，之后同一 sha 出现失败照样入箱", () => {
	const out = py(`
import pr_poll, glob
H = os.environ["DISPATCH_DESK_HOME"]
URL = "https://git.example/o/r/pulls/7"
CLOCK = [1_000_000.0]
pr_poll.now = lambda: CLOCK[0]
R = {"statuses": []}
def fake(args):
    path = args[-1]
    if path == "user": return {"login": "me"}
    if path == "repos/o/r/pulls/7": return {"state": "open", "merged": False, "title": "t", "html_url": URL, "user": {"login": "bob"}, "head": {"sha": "abc"}, "base": {"ref": "main"}}
    if path == "repos/o/r/commits/abc/status": return {"statuses": R["statuses"]}
    return []
pr_poll.run_json = fake
S = {}
CFG = {"url": "https://git.example/"}
PLAN = [{"repo": "o/r", "number": 7, "task": "T"}]
FAILED = []
pr_poll.gitea(S, CFG, PLAN, FAILED)
CLOCK[0] += 300
R["statuses"] = [{"context": "ci/test", "status": "failure"}]
pr_poll.gitea(S, CFG, PLAN, FAILED)
pr_poll.gitea(S, CFG, PLAN, FAILED)
print(json.dumps([[json.load(open(p))["note"] for p in glob.glob(H + "/inbox/*/*.json")], FAILED]))`);
	expect(out).toEqual([["checks failed"], []]);
});

test("ado_checks、gitea_checks: 只看构建策略和提交状态；没观测到检查或没跑完都不算 done，rejected、failure、error 算没过", () => {
	expect(py(`ev = lambda t, s, name=None: {"status": s, "configuration": {"type": {"displayName": t}, "isBlocking": True}, "context": {"buildDefinitionName": name} if name else None}
st = lambda c, s: {"context": c, "status": s}
print(json.dumps([ado_checks([ev("Required reviewers", "rejected"), ev("Build", "approved", "CI")]), ado_checks([ev("Build", "rejected", "SOL-CI"), ev("Build", "queued", "Other")]), ado_checks([ev("Required reviewers", "approved")]),
  gitea_checks({"statuses": [st("a", "success"), st("b", "failure"), st("c", "error")]}), gitea_checks({"statuses": [st("a", "pending")]}), gitea_checks({})]))`))
		.toEqual([[true, true, []], [true, false, ["SOL-CI"]], [false, false, []], [true, true, ["b", "c"]], [true, false, []], [false, false, []]]);
});

test("tea api 遇到 HTTP 4xx 仍退出 0：按 -i 打出的状态行判成错误", () => {
	expect(py(`print(json.dumps([http_error("HTTP/1.1 404 Not Found\\nX: y\\n"), http_error("HTTP/1.1 200 OK\\n"), http_error("")]))`)).toEqual(["HTTP 404", null, null]);
});
