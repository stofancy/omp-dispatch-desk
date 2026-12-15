import { expect, test } from "bun:test";
import { classify, redact, safeTarget } from "./gate";

const bash = (command: string) => classify("bash", { command }).map(h => `${h.cls} ${h.action}`);

test("git push：功能分支是 B；force、推默认分支是 A；删分支、推 tag 是 D；dry-run、本地路径不算", () => {
	expect(bash("git push -u origin CNP/CNP-1400-x")).toEqual(["B push"]);
	expect(bash("cd /r && GIT_SSH_COMMAND='ssh -p 22' git push origin cnp/a 2>&1 | tail -3")).toEqual(["B push"]);
	expect(bash(`git -C /r -c http.extraHeader="Authorization: Basic $(printf 'x:%s' "$PAT" | base64 -w0)" push origin f`)).toEqual(["B push"]);
	expect(bash("git push --force-with-lease origin f")).toEqual(["A force-push"]);
	expect(bash("git push origin +f")).toEqual(["A force-push"]);
	expect(bash("git push origin HEAD:main")).toEqual(["A push-default-branch"]);
	expect(bash("git push origin --delete old")).toEqual(["D delete-branch"]);
	expect(bash("git push origin v1 --tags")).toEqual(["D push-tag"]);
	expect(bash("git push --dry-run origin main")).toEqual([]);
	expect(bash("git push /tmp/bare.git main")).toEqual([]);
	expect(bash("git log --grep push")).toEqual([]);
});

test("套了 shell 的命令拆进去看：bash -c、docker exec … bash -c", () => {
	expect(bash(`docker exec c bash -c "cd /w && git push --force origin a:b 2>&1 | tail -2"`)).toEqual(["A force-push"]);
	expect(bash("timeout 120 bash -c 'gh pr merge 5 --squash'")).toEqual(["D merge"]);
});

test("heredoc 正文不当命令：正文里的引号、命令字样都不影响后面的命令", () => {
	expect(bash("cat > /tmp/m.txt <<'E'\nI've said: git push --force origin main\nE\n$S/slack-api.sh chat.postMessage channel=C0123456789 text=@/tmp/m.txt")).toEqual(["C slack.postMessage"]);
});

test("gh：开 PR、改描述是 B；评论、评审是 C；合并、请求 review、改标签是 D；读不算", () => {
	expect(bash("gh pr create --base main --title t --body-file b.md")).toEqual(["B pr create"]);
	expect(bash("gh pr edit 32 --body-file b.md")).toEqual(["B pr edit"]);
	expect(bash("ghp stofancy pr edit 5 --add-reviewer x")).toEqual(["D request-review"]);
	expect(bash("gh pr comment 5 -b hi")).toEqual(["C pr comment"]);
	expect(bash("gh pr review 5 --approve")).toEqual(["C pr review"]);
	expect(bash("gh pr merge 5 --squash")).toEqual(["D merge"]);
	expect(bash("gh pr view 5 --json state")).toEqual([]);
	expect(bash("gh run rerun 123")).toEqual(["D run rerun"]);
});

test("gh api：GET 和 graphql 查询不算；评论端点是 C；mutation 按名字分；写默认分支内容是 A", () => {
	expect(bash("gh api repos/o/r/pulls/5/comments --jq '.[].body'")).toEqual([]);
	expect(bash(`gh api graphql -f query='{repository(owner:"o",name:"r"){pullRequest(number:5){id}}}'`)).toEqual([]);
	expect(bash(`gh api graphql -f query='mutation { resolveReviewThread(input:{threadId:"T"}){thread{id}} }'`)).toEqual(["D graphql resolveReviewThread"]);
	expect(bash(`gh api graphql -f query='mutation { addPullRequestReviewComment(input:{}){comment{id}} }'`)).toEqual(["C graphql addPullRequestReviewComment"]);
	expect(bash("gh api repos/o/r/pulls/5/comments/9/replies -f body=x")).toEqual(["C gh api comment"]);
	expect(bash("gh api -X PUT repos/o/r/contents/README.md -f message=m -f content=x")).toEqual(["A gh api default-branch"]);
	expect(bash("gh api -X POST repos/o/r/pulls/5/requested_reviewers -f 'reviewers[]=a'")).toEqual(["D request-review"]);
});

test("Slack：方法名作参数或在 API 地址里才算；grep、cat 只提到方法名、读方法不算", () => {
	expect(bash("$S --user chat.postMessage channel=C0123456789 text=hi")).toEqual(["C slack.postMessage"]);
	expect(bash(`curl -s -X POST https://slack.com/api/chat.update -d @/tmp/u.json`)).toEqual(["C slack.update"]);
	expect(bash("python3 - <<'EOF'\nimport urllib.request\napi('https://slack.com/api/chat.delete', {})\nEOF")).toEqual(["C slack.delete"]);
	expect(bash("grep -n 'chat.postMessage' s.jsonl")).toEqual([]);
	expect(bash("$S conversations.history channel=C1")).toEqual([]);
	expect(bash("pr-review-request.sh --dry-run t https://github.com/o/r/pull/1")).toEqual([]);
	expect(bash("pr-review-request.sh t https://github.com/o/r/pull/1")).toEqual(["C slack.postMessage"]);
});

test("az：只读不算；合并、流水线、密钥写入是 D；devops invoke 看 --http-method；aks 里只读的 kubectl 不算", () => {
	expect(bash("az repos pr show --id 1")).toEqual([]);
	expect(bash("az repos pr create --source-branch f --target-branch master")).toEqual(["B pr create"]);
	expect(bash("az repos pr update --id 77700 --status completed --squash true")).toEqual(["D merge"]);
	expect(bash("az pipelines run --id 1719 --branch f")).toEqual(["D pipeline"]);
	expect(bash("az keyvault secret set --vault-name v --name n --value x")[0]).toMatch(/^D az keyvault secret set/);
	expect(bash("az devops invoke --area build --resource timeline --route-parameters buildId=1")).toEqual([]);
	expect(bash("az devops invoke --area git --resource threads --http-method POST --in-file t.json")).toEqual(["C az devops invoke POST"]);
	expect(bash(`az aks command invoke -g g -n n -c "kubectl get pods -A"`)).toEqual([]);
	expect(bash(`az aks command invoke -g g -n n -c "kubectl rollout restart deploy/x"`)[0]).toMatch(/^D az aks command invoke/);
});

test("数据库：经查询入口的写才算 E；表变量、读类存储过程、dry-run 不算", () => {
	expect(bash(`python3 scripts/run_query.py "UPDATE CD_Agency SET Name='x' WHERE Id=1"`)).toEqual(["E data-write"]);
	expect(bash(`sqlcmd -Q "DELETE FROM T WHERE Id=1"`)).toEqual(["E data-write"]);
	expect(bash(`python3 scripts/run_query.py "DECLARE @L TABLE (Id INT); INSERT INTO @L VALUES (1); SELECT * FROM T JOIN @L l ON 1=1"`)).toEqual([]);
	expect(bash(`python3 scripts/run_query.py "EXEC sp_ITL_SOA_AllowedGdsConnectionIds_Get @lUserId=1"`)).toEqual([]);
	expect(bash(`python3 scripts/run_query.py --dry-run "DELETE FROM T"`)).toEqual([]);
	expect(bash(`python3 scripts/run_query.py "EXEC sp_RecalcInvoice @Id=1"`)).toEqual(["E data-write"]);
});

test("curl 直调代码平台：搜索接口的 POST 不算，建 PR 的 POST 算", () => {
	expect(bash(`curl -s -X POST "https://almsearch.dev.azure.com/serko/_apis/search/codesearchresults" -d '{}'`)).toEqual([]);
	expect(bash(`curl -s -X POST "https://dev.azure.com/serko/p/_apis/git/repositories/r/pullrequests" -d @pr.json`)).toEqual(["D http POST"]);
});

test("MCP 工具：直接调用和经 write xd:// 调用都认；读、调度台自己的工具、只领上传地址不算", () => {
	const mcp = (name: string, input: Record<string, unknown> = {}) => classify(name, input).map(h => `${h.cls} ${h.action}`);
	expect(mcp("mcp__github_add_issue_comment")).toEqual(["C mcp:mcp__github_add_issue_comment"]);
	expect(mcp("mcp__github_merge_pull_request")).toEqual(["D mcp:mcp__github_merge_pull_request"]);
	expect(mcp("mcp__github_push_files", { branch: "main" })).toEqual(["A mcp:mcp__github_push_files"]);
	expect(mcp("mcp__github_push_files", { branch: "feat/x" })).toEqual(["B mcp:mcp__github_push_files"]);
	expect(mcp("mcp__github_pull_request_read")).toEqual([]);
	expect(mcp("mcp__tasktable_update")).toEqual([]);
	expect(mcp("mcp__atlassian_executewrite", { name: "uploadAttachment" })).toEqual([]);
	expect(mcp("mcp__atlassian_executewrite", { name: "createJiraIssueLink" })).toEqual(["D mcp:createJiraIssueLink"]);
	expect(classify("write", { path: "xd://mcp__atlassian_transitionjiraissue", content: '{"issueIdOrKey":"CNP-1"}' }).map(h => h.cls)).toEqual(["D"]);
	expect(classify("bash", { command: "mcp__atlassian_addcommenttojiraissue CNP-1 --body x" })).toEqual([]); // omp 对嵌套调用单独触发，不在 bash 层记
});

test("记日志前抹掉凭据", () => {
	expect(redact("curl -H 'Authorization: Bearer xoxp-1234-abcd' https://slack.com/api/chat.postMessage")).not.toContain("xoxp-1234");
	expect(redact("GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123 gh pr merge 1")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123");
	// 落盘的目标标识：去掉账号口令、查询串、锚点
	expect(safeTarget("https://user:pw@dev.azure.com/org/p/_apis/x?api-version=7.1&token=abc#frag")).toBe("https://dev.azure.com/org/p/_apis/x");
	expect(safeTarget("origin feat/x")).toBe("origin feat/x");
	// 推送的目标不带重定向
	expect(classify("bash", { command: "git push origin feat/x 2>&1 > /tmp/o.txt" })[0].target).toBe("origin feat/x");
});
