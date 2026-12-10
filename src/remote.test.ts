import { expect, test } from "bun:test";
import { commands, receiptOf, receiptsOf, resultText } from "./remote";

const SLACK_OK = '{"ok":true,"channel":"C0A82JJNUE5","ts":"1795144711.356319"}';
const run = (command: string, out: string, isError = false) => receiptsOf("bash", { command }, out, isError)[0];

test("grep、cat、写文件这类只提到方法名的命令不记", () => {
	expect(run("grep -n 'chat.postMessage' s.jsonl | head", "12: chat.postMessage")).toBeUndefined();
	expect(run("cat notes.md", "use slack-api.sh chat.postMessage")).toBeUndefined();
	expect(run("git worktree add -b f ../x main && python3 - <<'EOF'\nprint('chat.postMessage')\nEOF", "Preparing worktree\n")).toBeUndefined();
	expect(run("sed -i 's/a/b/' /tmp/t.txt", "")).toBeUndefined();
});

test("Slack：回执 ok:true 才记；ok:false、没有回执不记", () => {
	const a = run("$S --user chat.postMessage channel=C0A82JJNUE5 text=hi", SLACK_OK);
	expect(a).toMatchObject({ type: "slack.postMessage", target: "C0A82JJNUE5", link: "slack:C0A82JJNUE5/1795144711.356319" });
	expect(run("serko-slack-api chat.postMessage --json '{}'", '{"ok":false,"error":"msg_too_long"}')).toBeUndefined();
	expect(run("slack-api.sh chat.postMessage channel=C1 text=x", "")).toBeUndefined();
	expect(run("slack-api.sh chat.postMessage channel=C1 text=x >/dev/null", "")).toBeUndefined();
	expect(run("slack-api.sh reactions.add name=x", '{"ok":true}')?.type).toBe("slack.add");
	expect(run("slack-api.sh chat.delete channel=C1 ts=1.2", '{"ok":true,"channel":"C1","ts":"1.2"}')?.type).toBe("slack.delete");
	expect(run("slack-api.sh conversations.history channel=C1", SLACK_OK)).toBeUndefined();
});

test("git push：远端回执才记；被拒、dry-run、本地路径、静默、fetch 都不记", () => {
	const ok = "To https://github.com/o/r.git\n   1a2b3c4..5d6e7f8  fix -> fix\n";
	expect(run("git push origin fix", ok)).toEqual({ type: "git push", target: "https://github.com/o/r fix", link: "https://github.com/o/r" });
	expect(run("git push -u origin new", "To git@github.com:o/r.git\n * [new branch]      new -> new\n")?.type).toBe("git push");
	expect(run("git push origin main", "To https://dev.azure.com/s/p/_git/r\n ! [remote rejected] main -> main (denied)\nerror: failed to push some refs\n")).toBeUndefined();
	expect(run("git push --dry-run origin fix", ok)).toBeUndefined();
	expect(run("git push o HEAD:refs/heads/t", "To ../r.git\n * [new branch]      HEAD -> t\n")).toBeUndefined();
	expect(run("git push -q origin fix", "")).toBeUndefined();
	expect(run("git fetch origin", "From github.com:o/r\n   5497b75..4a4da17  main       -> origin/main\n")).toBeUndefined();
});

test("git push：SSH 写法（host:path、别名主机）算远端；本地路径正向识别", () => {
	expect(run("git push origin x", "To github.com:o/sol-tokenization-service.git\n   a1b2c3d..bd58e48  x -> x\n")?.type).toBe("git push");
	expect(run("git push origin x", "To github-personal:o/r.git\n * [new branch]      x -> x\n")?.type).toBe("git push");
	expect(run("git push o x", "To /tmp/r.git\n * [new branch]      x -> x\n")).toBeUndefined();
	expect(run("git push o x", "To file:///tmp/r.git\n * [new branch]      x -> x\n")).toBeUndefined();
});

test("Slack 多步上传：任何一步 ok:false 或最后不是 ok 就不记", () => {
	const c = "S=slack-api.sh; $S files.getUploadURLExternal; $S files.completeUploadExternal";
	expect(run(c, '{"ok":true,"upload_url":"u"}\n{"ok":false,"error":"invalid_arguments"}')).toBeUndefined();
	expect(run(c, '{"ok":false,"error":"x"}\n{"ok":true,"files":[]}')).toBeUndefined();
	expect(run(c, '{"ok":true,"upload_url":"u"}\n{"ok":true,"files":[{"id":"F1"}]}')?.type).toBe("slack.completeUploadExternal");
});

test("git push：只看输出——前缀 timeout/带空格环境变量也记；强推目标取对；dry-run 命令不记", () => {
	const ok = "To github.com:o/r.git\n + 1a2b3c4...5d6e7f8 x -> x (forced update)\n";
	expect(run('timeout 60 GIT_SSH_COMMAND="ssh -p 22" git push -f origin x', ok)).toEqual({ type: "git push", target: "github.com:o/r x", link: "github.com:o/r" });
	expect(run('git -c "a=$(echo b)" push origin x', ok)?.type).toBe("git push");
	expect(run("git push --dry-run origin x", ok)).toBeUndefined();
	expect(run("git fetch", "From github.com:o/r\n   1a2b3c4..5d6e7f8  x -> origin/x\n")).toBeUndefined();
});

test("git push：同一命令后面的 grep -n 不算 dry-run；一次推多个目标各记一条", () => {
	const ok = "To github.com:o/r.git\n   1a2b3c4..5d6e7f8  x -> x\n";
	expect(receiptsOf("bash", { command: "git push origin HEAD; grep -n foo f" }, ok, false)).toHaveLength(1);
	expect(receiptsOf("bash", { command: "git push --dry-run o x; echo" }, ok, false)).toHaveLength(0);
	const two = ok + "To github.com:o/r2.git\n * [new branch]      y -> y\n";
	expect(receiptsOf("bash", { command: "git push a x && git push b y" }, two, false).map(a => a.target)).toEqual(["github.com:o/r x", "github.com:o/r2 y"]);
});

test("gh：建 PR、评论有地址才记；只读的 gh pr view 不记", () => {
	expect(run("gh pr create --fill", "https://github.com/o/r/pull/7\n")).toEqual({ type: "pr create", target: "https://github.com/o/r/pull/7", link: "https://github.com/o/r/pull/7" });
	expect(run("gh pr comment 7 -b hi", "https://github.com/o/r/pull/7#issuecomment-123\n")?.link).toBe("https://github.com/o/r/pull/7#issuecomment-123");
	expect(run("gh pr create --fill", "GraphQL: a pull request already exists")).toBeUndefined();
	expect(run("gh pr view 7", "title: x\nhttps://github.com/o/r/pull/7")).toBeUndefined();
	expect(run("gh api -X POST repos/o/r/issues/1/comments -f body=hi", '{"html_url":"https://github.com/o/r/issues/1#issuecomment-9","id":9}')?.type).toBe("gh api");
	expect(run("gh api repos/o/r/pulls/1", '{"html_url":"https://github.com/o/r/pull/1"}')).toBeUndefined();
});

test("MCP 写操作没报错才记；读操作不记", () => {
	expect(receiptOf("mcp__github_add_issue_comment", {}, "ok", false)?.type).toBe("mcp");
	expect(receiptOf("mcp__github_add_issue_comment", {}, "x", true)).toBeUndefined();
	expect(receiptOf("mcp__github_get_me", {}, "ok", false)).toBeUndefined();
});

test("resultText 取工具结果里的文本", () => {
	expect(resultText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe("ab");
	expect(resultText(undefined)).toBe("");
});

test("拆简单命令：引号、$( )、( ) 里面的分隔符不算；引号没配上时后面整段算一条", () => {
	expect(commands(`a 'x | y' | b "p; q $(c | d)" ; e && f`).map(s => s.trim()).filter(Boolean)).toEqual([`a 'x | y'`, `b "p; q $(c | d)"`, "e", "& f"]);
	expect(commands(`echo "it's fine" | wc -l`).map(s => s.trim())).toEqual([`echo "it's fine"`, "wc -l"]);
	expect(commands("echo don't | wc; ls")).toEqual(["echo don't | wc; ls"]);
});

test("bash 里跑的 MCP 写命令：成功回执才记；读命令、报错、非零退出不记", () => {
	const ok = '{"data":{"commentId":"123","self":"https://serko.atlassian.net/rest/api/3/issue/1/comment/123"}}';
	expect(run("mcp__atlassian_addoreditjiraissuecomment CNP-1 -j @c.json", ok)).toMatchObject({ type: "mcp", target: "mcp__atlassian_addoreditjiraissuecomment", link: "https://serko.atlassian.net/rest/api/3/issue/1/comment/123" });
	// 多段（管道、循环、连写）里的写命令分不清输出归谁：不记成功（436）
	expect(run("cat x | mcp__ado_repo_pull_request_thread_write --action create", '{"id":7}')).toBeUndefined();
	expect(run("mcp__ado_repo_pull_request_thread_write --action create", '{"id":7}')?.target).toBe("mcp__ado_repo_pull_request_thread_write");
	expect(run("mcp__atlassian_getjiraissue CNP-1", ok)).toBeUndefined();
	expect(run("mcp__atlassian_editjiraissue CNP-1 -j x", '{"error":"forbidden"}')).toBeUndefined();
	expect(run("mcp__atlassian_editjiraissue CNP-1 -j x", "unknown flag\n[exit code 2]")).toBeUndefined();
	expect(run("mcp__atlassian_editjiraissue CNP-1 -j x", ok, true)).toBeUndefined();
	expect(run("echo mcp__atlassian_editjiraissue", ok)).toBeUndefined();
});

test("bash 里的 MCP 写命令：--help、循环、包装、几条连写、一成一败、各家命名", () => {
	const ok = '{"data":{"id":"1"}}';
	const targets = (command: string, out: string) => receiptsOf("bash", { command }, out, false).map(a => a.target);
	const help = 'Usage:\n  mcp__atlassian_editjiraissue <cloudId> <key>\nExample: -j \'{"Story Points": 8}\'';
	expect(targets("mcp__atlassian_editjiraissue --help", help)).toEqual([]);
	expect(targets("mcp__atlassian_editjiraissue -h", help)).toEqual([]);
	expect(targets("for k in A B; do mcp__atlassian_editjiraissue c $k -j x; done", ok + ok)).toEqual([]);
	expect(targets("timeout 60 mcp__atlassian_transitionjiraissue c A -j x", ok)).toEqual(["mcp__atlassian_transitionjiraissue"]);
	expect(targets("mcp__atlassian_editjiraissue c A -j x && mcp__ado_wiki_upsert_page -j y", ok + ok)).toEqual([]);
	// 一条写失败（纯文本报错）、后面的读命令打出 JSON：整次不记
	expect(targets("mcp__atlassian_editjiraissue c A -j x; mcp__atlassian_getjiraissue c A", 'Error: {"error":true,"statusCode":403}\n' + ok)).toEqual([]);
	expect(targets("mcp__atlassian_editjiraissue A; mcp__atlassian_getjiraissue c A", "mcp__atlassian_editjiraissue: missing required argument `cloudId`\n" + ok)).toEqual([]);
	expect(targets("timeout -k 5 60 mcp__atlassian_editjiraissue c A -j x", ok)).toEqual(["mcp__atlassian_editjiraissue"]);
	expect(targets("mcp__atlassian_executewrite c -j '{\"name\":\"uploadAttachmentToJiraIssue\"}'", ok)).toEqual([]);
	expect(targets(`mcp__atlassian_addoreditjiraissuecomment c CNP-1 --commentBody "use uploadAttachmentToJiraIssue first"`, ok)).toEqual(["mcp__atlassian_addoreditjiraissuecomment"]);
	for (const read of ["mcp__miro_image_get_upload_url", "mcp__miro_canvas_get_html_upload_url", "mcp__miro_table_get_latest_update_history", "mcp__miro_user_who_am_i"]) expect(targets(`${read} x`, ok)).toEqual([]);
	for (const write of ["mcp__miro_board_share", "mcp__miro_comment_resolve", "mcp__github_fork_repository", "mcp__github_request_copilot_review"]) expect(targets(`${write} x`, ok)).toEqual([write]);
});

test("回执链接只取结构化字段或单独成行的链接：正文里的链接不算", () => {
	const jira = JSON.stringify({ data: { message: "Comment added to CNP-1266 successfully", commentId: "363520", body: "PR: [x](https://dev.azure.com/serko/serko-enterprise/_git/serko-enterprise-b4b/pullrequest/77329)" } });
	expect(receiptsOf("bash", { command: "mcp__atlassian_addoreditjiraissuecomment c CNP-1266 --commentBody x" }, jira, false).map(a => a.link)).toEqual([""]);
	const page = JSON.stringify({ data: { id: "1", body: "see https://serko.atlassian.net/browse/CNP-1", url: "https://serko.atlassian.net/wiki/spaces/X/pages/111" } });
	expect(receiptsOf("bash", { command: "mcp__atlassian_updateconfluencecontent c 111" }, page, false).map(a => a.link)).toEqual(["https://serko.atlassian.net/wiki/spaces/X/pages/111"]);
	const slack = JSON.stringify({ ok: true, channel: "C0777XYZ", ts: "1700000001.000100", message: { text: "see https://serko.slack.com/archives/C0123ABC/p1700000000123456" } });
	expect(receiptsOf("bash", { command: "slack-api.sh chat.postMessage channel=C0777XYZ text=x" }, slack, false).map(a => [a.target, a.link])).toEqual([["C0777XYZ", "slack:C0777XYZ/1700000001.000100"]]);
	// gh：只认单独成行的链接；输出里夹在句子中的不算
	expect(receiptsOf("bash", { command: "gh pr comment 32 -b x" }, "posted, see https://github.com/o/r/pull/33 for context\n", false)).toEqual([]);
});

test("单命令边界：多段调用不给 link 和 reply；单条写入给", () => {
	const gj = '{"key":"CNP-1166","self":"https://serko.atlassian.net/rest/api/3/issue/2"}\n{"data":{"commentId":"1"}}';
	const multi = receiptsOf("bash", { command: "mcp__atlassian_getjiraissue CNP-1166; mcp__atlassian_addoreditjiraissuecomment CNP-1165 --commentBody x" }, gj, false);
	expect(multi).toEqual([]); // 读命令的 JSON 不能让写命令看起来成功
	const one = receiptsOf("bash", { command: "mcp__atlassian_addoreditjiraissuecomment CNP-1165 --commentBody x" }, '{"data":{"commentId":"1","self":"https://serko.atlassian.net/rest/api/3/issue/1/comment/1"}}', false);
	expect(one[0].link).toContain("/comment/1");
	expect(one[0].reply).toBeDefined();
	expect(receiptsOf("bash", { command: "gh pr view 33 --comments; gh pr comment 32 --body x" }, "https://github.com/o/r/pull/33\nhttps://github.com/o/r/pull/32#issuecomment-9", false).map(a => a.link)).toEqual([""]);
});
