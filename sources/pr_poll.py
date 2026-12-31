"""定时轮询（建议每 5 分钟）：PR 有别人的新评论、改动请求或合并，就写成外部消息；approve 只在凑齐可合并时推一次。ADO 的投票照旧。只读。

看哪些 PR：你自己开着的，加上任务挂着、还没合并或关闭的（别人开的也算；任务已关闭也照看；插件写在 state/watch.json）。
每个 PR 现在的状态（open / merged / closed）记进 state/pr.json 的 status：插件据此不让挂着未合并 PR 的任务结束。
GitHub 走 gh CLI；Azure DevOps 优先用 AZURE_DEVOPS_PAT（环境变量或 ~/.env）调 REST，没有再回退 az CLI，只有 config.json 里配了 ado.org 才查；Gitea 走 tea CLI，只有配了 gitea.url 才查，只看任务登记的 PR。
一个 PR 第一次看到只记下当前位置。按 PR 标题开头的卡号归到一条线（config.json 的 line_pattern），没有卡号的用登记它的任务。
"""
import base64
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

from inbox import CONFIG, health, line_of, load_state, save_state, watch_plan, write_event

ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798"  # Azure DevOps 的 AAD 资源 ID，固定值
VOTES = {10: "approved", 5: "approved with suggestions", 0: "no vote", -5: "waiting for author", -10: "rejected"}


TRANSIENT = ("EOF", "TLS handshake timeout", "error connecting", "Connection reset", "Connection aborted", "IncompleteRead", "RemoteDisconnected", "Certificate verification failed")
RETRY_WAIT = [3, 8]  # 本机网络间歇性把 HTTPS 响应截断（EOF / 握手超时 / 连接重置）：只对这类错误重试


def reason(stderr):
    """从 stderr 里挑出真正的原因。az 把 `ERROR: AADSTS…` 放在最前面，只取末尾会把它截掉，剩下一串没用的关联 ID 和登录命令。"""
    lines = [ln.strip() for ln in stderr.splitlines() if ln.strip()]
    for ln in lines:
        if ln.startswith("ERROR"):
            return ln[:300]
    for ln in reversed(lines):  # az 抛 Python 异常时，原因在最后一行含 Error/Exception 的那行
        if "Error" in ln or "Exception" in ln:
            return ln[:300]
    return stderr.strip()[-300:]


def http_error(stderr):
    """tea api -i 打在 stderr 的最后一个 HTTP 状态行是 4xx/5xx 就返回它。"""
    codes = re.findall(r"^HTTP/[\d.]+ (\d{3})[^\n]*$", stderr or "", re.M)
    return f"HTTP {codes[-1]}" if codes and int(codes[-1]) >= 400 else None


def ado_pat(env_file=None):
    """从环境变量 AZURE_DEVOPS_PAT 或 ~/.env 读 ADO PAT；都没有返回 None（回退 az rest）。不打印值。"""
    pat = (os.environ.get("AZURE_DEVOPS_PAT") or "").strip()
    if pat:
        return pat
    path = Path(env_file) if env_file else Path.home() / ".env"
    try:
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            if line.startswith("AZURE_DEVOPS_PAT="):
                val = line.split("=", 1)[1].strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                    val = val[1:-1]
                return val or None
    except OSError:
        pass
    return None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def ado_get(url, pat):
    """用 PAT 调 ADO REST（GET）。302 跳登录页或 203 是 PAT 失效，不跟随重定向、直接报错。网络抖动按 RETRY_WAIT 重试。"""
    auth = "Basic " + base64.b64encode(f":{pat}".encode()).decode()
    opener = urllib.request.build_opener(_NoRedirect)
    attempt = 0
    while True:
        last = attempt == len(RETRY_WAIT)
        req = urllib.request.Request(url, headers={"Authorization": auth, "Accept": "application/json"})
        try:
            with opener.open(req, timeout=60) as resp:
                if resp.status == 203:
                    raise RuntimeError("ado HTTP 203: PAT expired or invalid")
                body = resp.read().decode("utf-8")
                return json.loads(body or "null")
        except urllib.error.HTTPError as exc:
            if exc.code in (301, 302, 303, 307, 308):
                raise RuntimeError(f"ado HTTP {exc.code}: PAT expired or invalid (redirected to sign-in)")
            if exc.code == 401:
                raise RuntimeError("ado HTTP 401: PAT rejected or missing scope")
            raise RuntimeError(f"ado HTTP {exc.code}: {exc.reason}")
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            if last or not any(t in str(exc) for t in TRANSIENT):
                raise RuntimeError(f"ado request failed: {exc}")
        time.sleep(RETRY_WAIT[attempt])
        attempt += 1


def run_json(args):
    attempt = 0
    while True:
        last = attempt == len(RETRY_WAIT)
        try:
            p = subprocess.run(args, capture_output=True, text=True, timeout=60)
        except subprocess.TimeoutExpired:
            if last:
                raise
        else:
            if not p.returncode:
                bad = http_error(p.stderr) if args[0] == "tea" else None
                if bad:  # tea api 遇到 4xx/5xx 仍然退出 0，状态行在 -i 打出的 stderr 里
                    raise RuntimeError(f"tea api {args[-1]}: {bad}")
                return json.loads(p.stdout or "null")
            if last or not any(t in p.stderr for t in TRANSIENT):
                raise RuntimeError(f"{args[0]} {args[1]} exit {p.returncode}: {reason(p.stderr)}")  # 认证过期、404 之类不是抖动，立刻照原样报
        time.sleep(RETRY_WAIT[attempt])
        attempt += 1


def iso_ago(seconds):
    return datetime.fromtimestamp(time.time() - seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def iso_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def gh_event(who, where, link, *, note=None, **kw):
    """GitHub 的同一条动态（链接加类型）只进一次收件箱：游标没存下来（轮询中途被重启、状态文件被重置）重读时不会重复推送。
    只用于 GitHub：评论、review、merged 的链接各自唯一；ADO 的链接不唯一（同一个讨论串的多条回复、多位审批人共用一个链接），不能这样去重。"""
    key = hashlib.sha1(f"{link}|{note}".encode()).hexdigest()[:16]
    return write_event("github", who, where, link, note=note, key=key, **kw)


# ---------- CI 检查没过：三家共用 ----------
# 每个打开的 PR 记下当前提交（head sha）的检查跑完没有、推过没有：同一次提交只推一次「检查没过」，推了新提交重新算。
# 推的事件和「要求修改」同一级（wake=True，不过模型分拣）：归到任务的静默记进任务收件箱，归不到的叫醒主会话。
# 某家第一次跑（state 里还没有它的 *_ci）只记下现状不推，免得上线时把所有 PR 早就挂着的失败一次全推出来。
# 查不到任何检查（CI 还没登记）不算跑完：提交刚出现的前 CI_YOUNG 秒每轮都查；已经跑完（或始终没有检查）的提交每 CI_RECHECK 秒再查一次，覆盖同一提交上的重跑。
# 「已推过」只在事件写进收件箱（或同键已在）之后才记；写失败时保持待推，下一轮不管游标变没变都重试。
CI_YOUNG = 1800
CI_RECHECK = 3600


def now():
    return time.time()


GH_CI_FAILED = ("FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ERROR")  # CheckRun.conclusion / StatusContext.state；CANCELLED、SKIPPED、NEUTRAL 不算没过


def gh_checks(rollup):
    """gh pr view --json statusCheckRollup → (有没有观测到检查, 全部跑完了没有, 没过的检查名)。空结果是还没观测到，不算跑完。"""
    done, bad = True, []
    for c in rollup or []:
        if c.get("__typename") == "StatusContext":
            st, name = c.get("state"), c.get("context")
            done = done and st not in ("PENDING", "EXPECTED")
        else:
            st, name = (c.get("conclusion") if c.get("status") == "COMPLETED" else None), c.get("name")
            done = done and st is not None
        if st in GH_CI_FAILED:
            bad.append(name or "?")
    observed = bool(rollup)
    return observed, observed and done, bad


def ci_seen(ci, key, sha, observed, done, bad, quiet):
    """记下这个 PR 当前提交的检查结论，返回要不要推「检查没过」。quiet：这一家第一次跑，只记不推（直接记成已推）。
    推送成功后由调用方用 ci_sent 记已推；这里不记，写收件箱失败时才不会丢。"""
    prev = ci.get(key) or {}
    same = prev.get("sha") == sha
    t = now()
    reported = (same and prev.get("reported", False)) or (quiet and bool(bad))
    ci[key] = {**prev, "sha": sha, "seen": observed, "done": done, "bad": bool(bad), "reported": reported,
               "at": prev.get("at", t) if same else t, "checked": t}
    return bool(bad) and not reported


def ci_sent(ci, key):
    ci[key]["reported"] = True


def ci_due(prev, same):
    """这个 PR 的检查这一轮要不要查。same：提交没变（GitHub 看 PR 的 updatedAt，另两家看 head sha）。"""
    if not prev or not same:
        return True
    if prev.get("reported"):  # 这次提交已经推过：再查也不会再推
        return False
    if prev.get("bad"):  # 失败还没推出去（收件箱写失败）：每轮重试
        return True
    t = now()
    if not prev.get("seen"):  # 还没登记任何检查：新提交头一阵子每轮查，之后按低频
        if t - prev.get("at", 0) < CI_YOUNG:
            return True
    elif not prev.get("done"):  # 在跑
        return True
    return t - prev.get("checked", 0) >= CI_RECHECK


def ado_checks(evaluations):
    """ADO 策略评估里的构建策略（Build）→ (有没有观测到构建, 全部跑完了没有, 没过的构建名)。rejected 算没过；queued、running 算没跑完。"""
    done, bad, observed = True, [], False
    for e in evaluations:
        cfg = e.get("configuration") or {}
        if ((cfg.get("type") or {}).get("displayName")) != "Build" or not cfg.get("isEnabled", True):
            continue
        observed = True
        done = done and e.get("status") not in ("queued", "running")
        if e.get("status") == "rejected":
            bad.append((e.get("context") or {}).get("buildDefinitionName") or "Build")
    return observed, done and observed, bad


def gitea_checks(status):
    """Gitea 提交状态 → (有没有观测到检查, 全部跑完了没有, 没过的检查名)。failure、error 算没过；pending 算没跑完。"""
    done, bad = True, []
    observed = bool(status.get("statuses"))
    for s in status.get("statuses") or []:
        st = s.get("status")
        done = done and st != "pending"
        if st in ("failure", "error"):
            bad.append(s.get("context") or "?")
    return observed, done and observed, bad


def ci_event(source, where, link, sha, bad, line):
    """推一次「检查没过」。key 由 PR 链接和提交决定：游标丢了重读，同一次提交也只进一次收件箱。"""
    key = hashlib.sha1(f"{link}|{sha}".encode()).hexdigest()[:16]
    return write_event(source, "CI", where, link, line=line, note="checks failed", text="没过的检查：" + "；".join(bad), key=key, wake=True)


def wanted_hit(kind, body):
    """GitHub 上一条新动态要不要推：评论、改动请求照推；approve 不在这里推（凑齐可合并时才推一次，见 ready_to_merge）；
    只带行内评论的 COMMENTED 外壳（正文为空）不推，里面的评论本身已单独推过；DISMISSED 等不推。"""
    if kind in ("comment", "review comment", "review CHANGES_REQUESTED"):
        return True
    return kind == "review COMMENTED" and bool((body or "").strip())


# GitHub 的 mergeStateStatus：CLEAN 和 HAS_HOOKS 可合并；UNSTABLE 是非必需的检查没过，仍可合并。
# BLOCKED（必需检查没过/没批）、BEHIND、DIRTY（冲突）、DRAFT、UNKNOWN（还在算）都不算，留在等待里下一轮再看
MERGEABLE_STATES = ("CLEAN", "HAS_HOOKS", "UNSTABLE")


def ready_to_merge(view):
    """gh pr view --json reviewDecision,mergeStateStatus,isDraft 的结果：审查齐了（APPROVED；仓库不要求审查时为空）且合并状态放行、不是草稿。
    只看 mergeable 不够：必需检查还在跑或失败时 mergeable 仍是 MERGEABLE。"""
    return (view.get("reviewDecision") or "") in ("APPROVED", "") and not view.get("isDraft") and view.get("mergeStateStatus") in MERGEABLE_STATES


def ado_ready(pr, evaluations):
    """ADO PR 可合并：不是草稿、没有冲突、每条阻断合并的策略（必需审批人、构建、评论都解决）都已通过。"""
    if pr.get("isDraft") or pr.get("mergeStatus") not in (None, "succeeded"):
        return False
    blocking = [e for e in evaluations if (e.get("configuration") or {}).get("isBlocking") and (e.get("configuration") or {}).get("isEnabled", True)]
    return bool(blocking) and all(e.get("status") == "approved" for e in blocking)


def collect(repo, n, since):
    """某个 PR 在 since 之后的评论、行内评论、review：[(时间, 谁, 链接, 类型, 正文)]，从旧到新。"""
    hits = []
    for c in run_json(["gh", "api", f"repos/{repo}/issues/{n}/comments?since={since}&per_page=100"]):
        hits.append((c["created_at"], c["user"]["login"], c["html_url"], "comment", c.get("body")))
    for c in run_json(["gh", "api", f"repos/{repo}/pulls/{n}/comments?since={since}&per_page=100"]):
        hits.append((c["created_at"], c["user"]["login"], c["html_url"], "review comment", c.get("body")))
    for r in run_json(["gh", "api", f"repos/{repo}/pulls/{n}/reviews?per_page=100"]):
        hits.append((r.get("submitted_at") or "", r["user"]["login"], r["html_url"], f"review {r['state']}", r.get("body")))
    return sorted(hits, key=lambda h: h[0])


def emit(hits, since, me, url, where, line, repo, n, waiting, pushed, push=None):
    """把新动态写成外部消息，返回新的游标。带正文的 approve：正文照评论推，批准状态另记进 waiting。push 默认写成 GitHub 事件。"""
    push = push or gh_event
    newest = since
    for at, who, link, kind, body in hits:
        if at <= since:
            continue
        newest = max(newest, at)
        if who == me:
            continue
        approve = kind == "review APPROVED"
        if wanted_hit(kind, body) or (approve and (body or "").strip()):
            push(who, where, link, line=line, note=kind, text=body, wake=kind == "review CHANGES_REQUESTED")
        if approve and url not in pushed:
            waiting.setdefault(url, {"who": who, "where": where, "link": link, "line": line, "repo": repo, "n": n})
    return newest


def gh_key(repo, n):
    """和插件 src/prs.ts 的 githubKey 同一种写法：任务结束时按它查 PR 现在的状态。"""
    return f"github:{repo}#{n}".lower()


def ado_key(org, project, repo, n):
    """和插件 src/prs.ts 的 adoKey 同一种写法（名字解码后小写）。"""
    return f"ado:{unquote(org)}/{unquote(project)}/{unquote(repo)}#{n}".lower()


def mark(state, key, pr_state, url, updated=None, mine=None, **extra):
    """记下 PR 现在的状态：open / merged / closed。since 是进入这个状态的时间，状态没变就不动。"""
    status = state.setdefault("status", {})
    prev = status.get(key) or {}
    now = iso_now()
    entry = {**prev, **extra, "state": pr_state, "url": url, "seen": now, "since": prev.get("since") if prev.get("state") == pr_state else now}
    if updated:
        entry["updated"] = updated
    if mine is not None:
        entry["mine"] = mine
    status[key] = entry


def github(state, watched, failed):
    me = state.get("gh_me") or state.setdefault("gh_me", run_json(["gh", "api", "user"])["login"])
    seen = state.setdefault("gh", {})
    quiet = "gh_ci" not in state
    ci = state.setdefault("gh_ci", {})  # PR 链接 → {sha, done, reported, updated}：见 ci_seen
    waiting = state.setdefault("gh_approved", {})  # PR 链接 → 已有人 approve、还没凑齐可合并（凑齐时推一次）
    pushed = state.setdefault("gh_ready_pushed", {})  # PR 链接 → 「可合并」已推过；reviewDecision 不再是 APPROVED 才清掉，之后重新进入等待
    prs = run_json(["gh", "search", "prs", "--author=@me", "--state=open", "--limit", "50", "--json", "url,number,repository,title,updatedAt"])
    mine = {pr["url"].lower() for pr in prs}
    for w in watched:  # 任务登记的 PR：别人开的也看；关掉的不再看
        if f"https://github.com/{w['repo']}/pull/{w['number']}".lower() in mine:
            continue
        try:
            p = run_json(["gh", "api", f"repos/{w['repo']}/pulls/{w['number']}"])
        except Exception as exc:  # 一个 PR 读不了（没权限、链接写错）不影响别的
            failed.append(f"github {w['repo']}#{w['number']}: {exc}")
            continue
        if p.get("state") == "open":
            prs.append({"url": p["html_url"], "number": p["number"], "repository": {"nameWithOwner": w["repo"]}, "title": p["title"], "updatedAt": p["updated_at"], "task": w["task"], "mine": (p.get("user") or {}).get("login") == me})
        else:  # 任务挂着的 PR 已合并或关闭：记下终态，任务才能结束
            mark(state, gh_key(w["repo"], w["number"]), "merged" if p.get("merged_at") else "closed", p.get("html_url") or f"https://github.com/{w['repo']}/pull/{w['number']}")
    for pr in prs:
        mark(state, gh_key(pr["repository"]["nameWithOwner"], pr["number"]), "open", pr["url"], updated=pr["updatedAt"], mine=pr.get("mine", True))
        url, since = pr["url"], seen.get(pr["url"])
        line = line_of(pr["title"]) or pr.get("task")
        repo, n = pr["repository"]["nameWithOwner"], pr["number"]
        where = f"{repo}#{n} {pr['title'][:60]}"
        prev_ci = ci.get(url) or {}
        if ci_due(prev_ci, prev_ci.get("updated") == pr["updatedAt"]):  # PR 没动过（推新提交会动）且检查已结束，就只低频复查
            try:
                v = run_json(["gh", "pr", "view", str(n), "-R", repo, "--json", "headRefOid,statusCheckRollup"])
                observed, done, bad = gh_checks(v.get("statusCheckRollup"))
                if ci_seen(ci, url, v.get("headRefOid"), observed, done, bad, quiet):
                    ci_event("github", where, f"{url}/checks", v.get("headRefOid"), bad, line)
                    ci_sent(ci, url)
                ci[url]["updated"] = pr["updatedAt"]
            except Exception as exc:  # 读不了下一轮再查，不影响评论和别的 PR
                failed.append(f"github {repo}#{n} checks: {exc}")
        if since is None:
            seen[url] = iso_now()
            continue
        newest = since
        if pr["updatedAt"] > since:
            newest = emit(collect(repo, n, since), since, me, url, where, line, repo, n, waiting, pushed)
        if url in waiting or url in pushed:  # approve 凑齐可合并时才推，推过记进 pushed，reviewDecision 不再是 APPROVED 才重新等
            try:
                view = run_json(["gh", "pr", "view", str(n), "-R", repo, "--json", "reviewDecision,mergeStateStatus,isDraft"])
            except Exception as exc:  # 读不了只记下，游标照样前进（评论已经写出），下一轮再看；不影响别的 PR
                failed.append(f"github {repo}#{n} pr view: {exc}")
                view = None
            if view is not None:
                if url in waiting and ready_to_merge(view):
                    w = waiting.pop(url)
                    pushed[url] = True
                    gh_event(w["who"], w["where"], w["link"], line=w["line"], note="review APPROVED: ready to merge", wake=True)
                elif view.get("reviewDecision") and view["reviewDecision"] != "APPROVED":
                    pushed.pop(url, None)
        seen[url] = max(newest, pr["updatedAt"])
    open_urls = {pr["url"] for pr in prs}
    for url in list(seen):  # 不再是打开状态的：合并了就推一次，然后不再看
        if url in open_urls or "/pull/" not in url:
            continue
        m = re.match(r"https://github\.com/(.+)/pull/(\d+)$", url)
        if not m:
            continue
        try:
            p = run_json(["gh", "api", f"repos/{m.group(1)}/pulls/{m.group(2)}"])
        except Exception as exc:
            failed.append(f"github {m.group(1)}#{m.group(2)}: {exc}")
            continue
        if p.get("state") != "open":
            repo, n = m.group(1), m.group(2)
            merged_at = p.get("merged_at") or ""
            mark(state, gh_key(repo, n), "merged" if merged_at else "closed", url)
            try:  # 两轮之间收到的评论（比如「合并后记得回填工单」）关闭前沿同一游标补读一次；读不了就不清游标，下一轮再来
                since = max(seen[url], iso_ago(2 * 86400))  # 老版本不清已关闭 PR 的游标，存着的可能是几周前的：只补读最近两天，不把旧评论全翻出来
                emit(collect(repo, n, since), since, me, url, f"{repo}#{n} {p['title'][:60]}", line_of(p["title"]), repo, n, {}, {})
            except Exception as exc:
                failed.append(f"github {repo}#{n} final read: {exc}")
                continue
            if merged_at and merged_at > seen[url] and (p.get("merged_by") or {}).get("login") != me and merged_at >= iso_ago(2 * 86400):
                gh_event((p.get("merged_by") or {}).get("login", "?"), f"{m.group(1)}#{m.group(2)} {p['title'][:60]}", p["html_url"], line=line_of(p["title"]), note="merged", wake=True)
            seen.pop(url)
            waiting.pop(url, None)
            pushed.pop(url, None)
            ci.pop(url, None)


def ado(state, org, watched, failed):
    base = f"https://dev.azure.com/{org}"
    pat = ado_pat()
    rest = ["az", "rest", "--resource", ADO_RESOURCE, "--url"]
    get = (lambda url: ado_get(url, pat)) if pat else (lambda url: run_json([*rest, url]))
    me = state.get("ado_me") or state.setdefault("ado_me", get(f"https://vssps.dev.azure.com/{org}/_apis/connectionData")["authenticatedUser"]["id"])
    seen = state.setdefault("ado", {})
    quiet = "ado_ci" not in state
    ci = state.setdefault("ado_ci", {})  # 同 gh_ci，键是 PR 链接
    prs = get(f"{base}/_apis/git/pullrequests?searchCriteria.creatorId={me}&searchCriteria.status=active&api-version=7.1")["value"]
    mine = {pr["pullRequestId"] for pr in prs}
    for w in watched:  # 任务登记的 PR：别人开的也看；不再 active 的不看
        if w["id"] in mine:
            continue
        try:
            p = get(f"{base}/{quote(w['project'])}/_apis/git/repositories/{quote(w['repo'])}/pullrequests/{w['id']}?api-version=7.1")
        except Exception as exc:
            failed.append(f"ado {w['repo']}!{w['id']}: {exc}")
            continue
        if p.get("status") == "active":
            prs.append({**p, "task": w["task"], "mine": False})
        else:  # completed = 合并了；abandoned = 放弃
            mark(state, ado_key(org, w["project"], w["repo"], w["id"]), "merged" if p.get("status") == "completed" else "closed",
                 f"{base}/{quote(w['project'])}/_git/{quote(w['repo'])}/pullrequest/{w['id']}")
    live = set()
    for pr in prs:
        proj, repo, pid = pr["repository"]["project"]["name"], pr["repository"], pr["pullRequestId"]
        key = ado_key(org, proj, repo["name"], pid)
        live.add(key)
        mark(state, key, "open", f"{base}/{quote(proj)}/_git/{quote(repo['name'])}/pullrequest/{pid}", mine=pr.get("mine", True), ado={"project": proj, "repo": repo["name"], "id": pid})
        line = line_of(pr["title"]) or pr.get("task")
        key = f"{proj}/{repo['name']}/{pid}"
        link = f"{base}/{quote(proj)}/_git/{quote(repo['name'])}/pullrequest/{pid}"  # 项目名带空格时也是一个合法链接，才能和登记的盯办项对上
        where = f"{repo['name']}!{pid} {pr['title'][:60]}"
        votes = {r["displayName"]: r.get("vote", 0) for r in pr.get("reviewers", []) if r.get("id") != me}
        sha = (pr.get("lastMergeSourceCommit") or {}).get("commitId")
        prev_ci = ci.get(link) or {}
        if ci_due(prev_ci, prev_ci.get("sha") == sha):  # 没推新提交且构建已结束，就只低频复查
            try:
                observed, done, bad = ado_checks(get(f"{base}/{repo['project']['id']}/_apis/policy/evaluations?artifactId=vstfs:///CodeReview/CodeReviewId/{repo['project']['id']}/{pid}&api-version=7.1-preview.1")["value"])
                if ci_seen(ci, link, sha, observed, done, bad, quiet):
                    ci_event("ado", where, link, sha, bad, line)
                    ci_sent(ci, link)
            except Exception as exc:
                failed.append(f"ado {repo['name']}!{pid} checks: {exc}")
        prev = seen.get(key)
        if prev is None:
            seen[key] = {"since": iso_now(), "votes": votes}
            continue
        # 投票只更新状态，不算事件：只有「要求修改」和凑齐「可合并」才叫醒主会话，各推一次
        for name, vote in votes.items():
            if prev["votes"].get(name, 0) != vote and vote < 0:
                write_event("ado", name, where, link, line=line, note=f"vote: {VOTES.get(vote, vote)}", wake=True)
        ready = None
        if not prev.get("ready_pushed") and any(v > 0 for v in votes.values()):
            try:
                ready = ado_ready(pr, get(f"{base}/{pr['repository']['project']['id']}/_apis/policy/evaluations?artifactId=vstfs:///CodeReview/CodeReviewId/{pr['repository']['project']['id']}/{pid}&api-version=7.1-preview.1")["value"])
            except Exception as exc:
                failed.append(f"ado {repo['name']}!{pid} policies: {exc}")
            if ready:
                write_event("ado", ", ".join(n for n, v in votes.items() if v > 0), where, link, line=line, note="approved: ready to merge", wake=True)
        since, newest = prev["since"], prev["since"]
        threads = get(f"{base}/{proj}/_apis/git/repositories/{repo['id']}/pullRequests/{pid}/threads?api-version=7.1")["value"]
        for t in threads:
            for c in t.get("comments", []):
                at = (c.get("publishedDate") or "")[:19] + "Z"
                if at <= since or c.get("commentType") == "system":
                    continue
                newest = max(newest, at)
                if c.get("author", {}).get("id") != me:
                    write_event("ado", c["author"].get("displayName", "?"), where, f"{link}?discussionId={t['id']}", line=line, note="comment", text=c.get("content"))
        seen[key] = {"since": newest, "votes": votes, **({"ready_pushed": True} if ready or prev.get("ready_pushed") and not any(v < 0 for v in votes.values()) else {})}
    for key, st in list(state.get("status", {}).items()):  # 上轮还开着、这轮不在 active 里也没人登记的（自己开的被合并或放弃了）：单独读一次终态
        if not key.startswith(f"ado:{org.lower()}/") or st.get("state") != "open" or key in live or not st.get("ado"):
            continue
        a = st["ado"]
        try:
            p = get(f"{base}/{quote(a['project'])}/_apis/git/repositories/{quote(a['repo'])}/pullrequests/{a['id']}?api-version=7.1")
        except Exception as exc:
            failed.append(f"ado {a['repo']}!{a['id']} final state: {exc}")
            continue
        if p.get("status") != "active":
            mark(state, key, "merged" if p.get("status") == "completed" else "closed", st["url"])
            ci.pop(st["url"], None)

# ---------- Gitea（config.json 的 gitea.url / gitea.login）----------
# 走 tea CLI 的 `tea api`：令牌由 tea 从 ~/.config/tea/config.yml 里对应 login 读，本程序不碰令牌，只发 GET。
# 只看任务登记的 PR。事件和 GitHub 同形：评论、要求修改照推；approve 凑齐可合并推一次；合并、关闭各推一次。
GITEA_KIND = {"APPROVED": "review APPROVED", "REQUEST_CHANGES": "review CHANGES_REQUESTED", "COMMENT": "review COMMENTED"}


def utc(ts):
    """Gitea 的时间带时区（+08:00），换成和游标同一种 UTC 写法才能按字符串比较。"""
    if not ts:
        return ""
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def gitea_event(who, where, link, *, note=None, **kw):
    """同 gh_event：Gitea 的评论、review 链接各自唯一，同一条动态只进一次收件箱。"""
    key = hashlib.sha1(f"{link}|{note}".encode()).hexdigest()[:16]
    return write_event("gitea", who, where, link, note=note, key=key, **kw)


def gitea_key(host, repo, n):
    """和插件 src/prs.ts 的 giteaKey 同一种写法：任务结束时按它查 PR 现在的状态。"""
    return f"gitea:{host}/{repo}#{n}".lower()


def gitea_collect(api, repo, n, since):
    """某个 PR 在 since 之后的评论、review 和 review 里的行内评论：[(时间, 谁, 链接, 类型, 正文)]，从旧到新。"""
    hits = []
    for c in api(f"repos/{repo}/issues/{n}/comments?since={since}&limit=50"):
        hits.append((utc(c["created_at"]), c["user"]["login"], c["html_url"], "comment", c.get("body")))
    for r in api(f"repos/{repo}/pulls/{n}/reviews?limit=50"):
        at = utc(r.get("submitted_at"))
        kind = GITEA_KIND.get(r.get("state"))
        if not kind or at <= since:  # PENDING（草稿）、REQUEST_REVIEW 之类不算动态
            continue
        hits.append((at, r["user"]["login"], r["html_url"], kind, r.get("body")))
        if r.get("comments_count"):
            for c in api(f"repos/{repo}/pulls/{n}/reviews/{r['id']}/comments"):
                hits.append((utc(c["created_at"]), c["user"]["login"], c["html_url"], "review comment", c.get("body")))
    return sorted(hits, key=lambda h: h[0])


def gitea_ready(api, repo, p, reviews):
    """可合并按服务端的门槛算：开着、不是草稿、没冲突；目标分支有保护规则时，有效批准票数够、（规则要求时）没有要求修改的票、
    必需检查都已出现且通过；没有保护规则时，提交检查（没有检查也算）不是失败或进行中。"""
    if p.get("state") != "open" or p.get("draft") or not p.get("mergeable"):
        return False
    latest = {}
    for r in sorted(reviews, key=lambda r: utc(r.get("submitted_at"))):
        if r.get("state") in ("APPROVED", "REQUEST_CHANGES") and not r.get("dismissed"):
            latest[r["user"]["login"]] = r
    try:
        rule = api(f"repos/{repo}/branch_protections/{quote(p['base']['ref'], safe='')}")
    except RuntimeError as exc:
        if "HTTP 404" not in str(exc):
            raise
        rule = None
    status = api(f"repos/{repo}/commits/{p['head']['sha']}/status") or {}
    if not rule:
        return "REQUEST_CHANGES" not in (r["state"] for r in latest.values()) and (status.get("state") or "success") == "success"
    votes = [r for r in latest.values() if r.get("official") and not r.get("stale")]
    if sum(r["state"] == "APPROVED" for r in votes) < (rule.get("required_approvals") or 0):
        return False
    if rule.get("block_on_rejected_reviews") and any(r["state"] == "REQUEST_CHANGES" for r in votes):
        return False
    if rule.get("enable_status_check"):
        got = {c.get("context"): c.get("status") for c in status.get("statuses") or []}
        for want in rule.get("status_check_contexts") or []:
            hit = [st for ctx, st in got.items() if ctx and fnmatch.fnmatchcase(ctx, want)]
            if not hit or any(st != "success" for st in hit):
                return False
    return True


def gitea(state, cfg, watched, failed):
    login = cfg.get("login")
    host = urlparse(cfg["url"]).netloc.lower()
    api = lambda path: run_json(["tea", "api", "-i", *(["-l", login] if login else []), path])
    me = state.get("gitea_me") or state.setdefault("gitea_me", api("user")["login"])
    seen = state.setdefault("gitea", {})  # PR 链接 → {since: 游标, merged: 合并已推过、不再看, closed: 关闭已推过（重开后清掉）}
    waiting = state.setdefault("gitea_approved", {})
    pushed = state.setdefault("gitea_ready_pushed", {})
    quiet = "gitea_ci" not in state
    ci = state.setdefault("gitea_ci", {})  # 同 gh_ci，键是 PR 链接
    for w in watched:
        repo, n = w["repo"], w["number"]
        url = f"{cfg['url'].rstrip('/')}/{repo}/pulls/{n}"
        prev = seen.get(url)
        if prev and prev.get("merged"):
            continue
        try:
            p = api(f"repos/{repo}/pulls/{n}")
        except Exception as exc:  # 一个 PR 读不了不影响别的
            failed.append(f"gitea {repo}#{n}: {exc}")
            continue
        title = p.get("title") or ""
        where, line = f"{repo}#{n} {title[:60]}", line_of(title) or w["task"]
        is_open = p.get("state") == "open"
        pr_state = "open" if is_open else "merged" if p.get("merged") else "closed"
        mark(state, gitea_key(host, repo, n), pr_state, p.get("html_url") or url, updated=utc(p.get("updated_at")), mine=(p.get("user") or {}).get("login") == me)
        sha = (p.get("head") or {}).get("sha")
        prev_ci = ci.get(url) or {}
        if not is_open:
            ci.pop(url, None)
        elif sha and ci_due(prev_ci, prev_ci.get("sha") == sha):
            try:
                observed, done, bad = gitea_checks(api(f"repos/{repo}/commits/{sha}/status") or {})
                if ci_seen(ci, url, sha, observed, done, bad, quiet):
                    ci_event("gitea", where, p.get("html_url") or url, sha, bad, line)
                    ci_sent(ci, url)
            except Exception as exc:
                failed.append(f"gitea {repo}#{n} checks: {exc}")
        if prev is None:  # 第一次看到只记下当前位置；已经结束的只记终态不推
            seen[url] = {"since": iso_now(), **({} if is_open else {pr_state: True})}
            continue
        if prev.get("closed") and not is_open:  # 关着没重开：只记状态，等它重开或合并
            continue
        since = prev["since"]
        try:
            newest = emit(gitea_collect(api, repo, n, since), since, me, url, where, line, repo, n, waiting, pushed, push=gitea_event)
            if is_open and (url in waiting or url in pushed):
                reviews = api(f"repos/{repo}/pulls/{n}/reviews?limit=50")
                if url in waiting and gitea_ready(api, repo, p, reviews):
                    a = waiting.pop(url)
                    pushed[url] = True
                    gitea_event(a["who"], a["where"], a["link"], line=a["line"], note="review APPROVED: ready to merge", wake=True)
                elif any(r.get("state") == "REQUEST_CHANGES" for r in reviews if utc(r.get("submitted_at")) > since):
                    pushed.pop(url, None)
        except Exception as exc:  # 读不了游标不动，下一轮再来
            failed.append(f"gitea {repo}#{n}: {exc}")
            continue
        entry = {"since": newest}
        if not is_open:  # 合并或关闭：别人做的推一次。合并的不再看；关闭的还会查状态，重开后恢复读评论
            closer = (p.get("merged_by") or {}).get("login") if p.get("merged") else None
            if closer != me:
                gitea_event(closer or "?", where, p.get("html_url") or url, line=line, note=pr_state, wake=True)
            entry[pr_state] = True
            waiting.pop(url, None)
            pushed.pop(url, None)
        seen[url] = entry


def main():
    state = load_state("pr.json", {})
    plan = watch_plan()
    failed = []
    jobs = [("github", lambda: github(state, plan.get("github", []), failed))]
    if CONFIG.get("ado", {}).get("org"):
        jobs.append(("ado", lambda: ado(state, CONFIG["ado"]["org"], plan.get("ado", []), failed)))
    if CONFIG.get("gitea", {}).get("url"):
        jobs.append(("gitea", lambda: gitea(state, CONFIG["gitea"], plan.get("gitea", []), failed)))
    done = 0
    for name, job in jobs:
        try:
            job()
            done += 1
        except Exception as exc:  # 一边失败不影响另一边；游标只在成功的那边前进
            failed.append(f"{name}: {exc}")
    save_state("pr.json", state)
    # 有一边跑完就算跑过（partial）：读不了的那部分留在 error 里给人看
    health("pr-poll", "PR 轮询", 300, error="; ".join(failed) if failed else None, partial=done > 0)
    if failed:
        print(f"{time.strftime('%F %T')} pr poll failed: {'; '.join(failed)}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
