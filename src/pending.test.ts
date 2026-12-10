import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reconcile, receiptIds, sameTarget, classReleased, decidedError, decisionVersion, dueNotices, isOutbound, matchRelease, parseBlock, pendingList, writeAskFile } from "./pending";
import { foldEvents } from "./table";

const at = (m: number) => new Date(Date.UTC(2026, 11, 10, 1, m)).toISOString();
const ev = (m: number, kind: string, line: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: at(m), sid: "s", kind, line, ...extra });
const DECIDE = "# 标题\n\n要你定：今天上线吗\n- 做 → 今天上线\n- 不做 → 下周再发\n推荐：做（窗口今天关）\n\n正文";

test("要你定块：缺推荐或推荐不在选项里拒收；要你做要写在哪和不做会怎样", () => {
	const ok = parseBlock(DECIDE);
	expect("error" in ok ? ok.error : [ok.kind, ok.question, ok.recommend, ok.why]).toEqual(["decide", "今天上线吗", "做", "窗口今天关"]);
	expect("error" in parseBlock("要你定：上线吗\n- 做 → a\n- 不做 → b")).toBe(true);
	expect("error" in parseBlock("要你定：上线吗\n- 做 → a\n- 不做 → b\n推荐：改天（x）")).toBe(true);
	expect("error" in parseBlock("要你做：点批准\n在哪：https://x")).toBe(true);
	expect(parseBlock("没有块的汇报")).toHaveProperty("error");
});

test("拍过的那一版块再登记被拒；块改了正文没改标正文未更新", () => {
	const dir = mkdtempSync(join(tmpdir(), "pending-"));
	try {
		const file = join(dir, "r.md");
		writeFileSync(file, DECIDE);
		const b = parseBlock(DECIDE);
		if ("error" in b) throw new Error(b.error);
		const decided = [ev(0, "item", "A", { id: "T1", state: "等你", report: file }), ev(1, "decision", "A", { text: "做", report: file, block_hash: b.hash, body_hash: b.bodyHash })];
		expect(decidedError(foldEvents(decided), b)).toContain("already decided");
		writeFileSync(file, DECIDE.replace("今天上线吗", "明天上线吗"));
		const l = foldEvents([...decided, ev(2, "item", "A", { id: "T1", state: "等你" })]);
		expect(pendingList(l).map(p => [p.key, p.title, p.staleBody])).toEqual([["A/T1", "明天上线吗", true]]);
		writeFileSync(file, `${DECIDE.replace("今天上线吗", "明天上线吗")}\n补了新的正文`);
		expect(pendingList(l)[0].staleBody).toBe(false);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("发件箱：放行绑终稿哈希，改了终稿放行失效；没放行的外发报给用户；汇报先报未核对再补核对结果", () => {
	const dir = mkdtempSync(join(tmpdir(), "send-"));
	try {
		const file = join(dir, "draft.md");
		writeFileSync(file, "终稿");
		const send = { to: "C0123ABC", as: "Parker", path: file, hash: "h", check: "pass" };
		const base = [ev(0, "notice", "A", { key: "start" }), ev(1, "ask", "A", { n: 1, text: "发给 #c", report: file, send })];
		expect(matchRelease(foldEvents(base), "A", new Set(["slack:C0123ABC"]))).toBeUndefined();
		const { createHash } = require("node:crypto");
		const released = [...base, ev(2, "decision", "A", { n: 1, text: "放行", release_hash: createHash("sha256").update("终稿").digest("hex") })];
		expect(matchRelease(foldEvents(released), "A", new Set(["slack:C0123ABC"]))).toBe(1);
		// 发到别处、别的任务、主会话（日常）都对不上
		expect(matchRelease(foldEvents(released), "A", new Set(["slack:D0999XYZ"]))).toBeUndefined();
		expect(matchRelease(foldEvents(released), "B", new Set(["slack:C0123ABC"]))).toBeUndefined();
		expect(matchRelease(foldEvents(released), "日常", new Set(["slack:C0123ABC"]))).toBeUndefined();
		writeFileSync(file, "终稿改过");
		expect(matchRelease(foldEvents(released), "A", new Set(["slack:C0123ABC"]))).toBeUndefined();
		writeFileSync(file, "终稿");
		const un = foldEvents([...base, ev(3, "unreleased", "A", { type: "slack.postMessage", target: "C1" })]);
		expect(dueNotices(un).filter(n => n.urgent).map(n => n.row)).toEqual([expect.stringContaining("没等你放行")]);
		const rep = [...base, ev(4, "item", "A", { id: "T1", title: "结论", report: file })];
		const first = dueNotices(foldEvents(rep));
		expect(first.map(n => n.row)).toEqual([expect.stringContaining("未核对")]);
		const shown = [...rep, ev(5, "notice", "A", { key: first[0].key, hash: first[0].hash })];
		expect(dueNotices(foldEvents(shown))).toEqual([]);
		const checked = dueNotices(foldEvents([...shown, ev(6, "review", "A", { item: "T1", verdict: "pass", by: "R", evidence: "e" })]));
		expect(checked.map(n => n.row)).toEqual([expect.stringContaining("核对结果：通过")]);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("只有整词放行才算放行：不放行、不同意、不可以都不记放行哈希；整类放行只管那一类的目标", () => {
	const dir = mkdtempSync(join(tmpdir(), "release-"));
	try {
		const file = join(dir, "d.md");
		writeFileSync(file, "终稿");
		const ask = { n: 1, line: "A", text: "发", opened: "", send: { to: "C0123ABC", as: "Parker", path: file, hash: "h", check: "pass" as const, class: "日报" } };
		for (const no of ["不放行", "不同意", "不可以", "不发", "可以", "ok"]) expect(decisionVersion(ask, no).release_hash).toBeUndefined();
		expect(decisionVersion(ask, "放行").release_hash).toBeDefined();
		const cls = decisionVersion(ask, "整类放行");
		expect([cls.release_class, cls.release_to]).toEqual(["日报", "C0123ABC"]);
		const l = foldEvents([ev(0, "decision", "A", { n: 1, text: "整类放行", ...cls })]);
		expect(classReleased(l, "A", new Set(["slack:C0123ABC"]))).toBe(true);
		expect(classReleased(l, "A", new Set(["slack:D0999XYZ"]))).toBe(false);
		expect(classReleased(l, "B", new Set(["slack:C0123ABC"]))).toBe(false);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("程序写的提问文件每次覆盖；选项名带括号时推荐行不被拆错", () => {
	const dir = mkdtempSync(join(tmpdir(), "askfile-"));
	try {
		const file = join(dir, "1.md");
		const opts = [{ option: "方案A（快）", consequence: "今天" }, { option: "方案B", consequence: "下周" }];
		writeAskFile(file, { text: "旧问题", options: opts, recommend: "方案A（快）", why: "赶时间" });
		writeAskFile(file, { text: "新问题", options: opts, recommend: "方案A（快）", why: "赶时间" });
		const { readFileSync } = require("node:fs");
		const b = parseBlock(readFileSync(file, "utf8"));
		expect("error" in b ? b.error : [b.question, b.recommend, b.why]).toEqual(["新问题", "方案A（快）", "赶时间"]);
		const inline = parseBlock("要你定：选哪个\n- 方案A（快） → a\n- 方案B → b\n推荐：方案A（快）（赶时间）");
		expect("error" in inline ? inline.error : [inline.recommend, inline.why]).toEqual(["方案A（快）", "赶时间"]);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("外发判定覆盖 Confluence 页面、ADO PR 评论、GitHub PR 评审；改字段、建分支不算", () => {
	for (const t of ["mcp__atlassian_createconfluencecontent", "mcp__atlassian_updateconfluencecontent", "mcp__ado_repo_pull_request_thread_write", "mcp__github_pull_request_review_write", "mcp__atlassian_addoreditjiraissuecomment", "mcp__ado_wiki_upsert_page"])
		expect([t, isOutbound({ type: "mcp", target: t })]).toEqual([t, true]);
	for (const t of ["mcp__atlassian_editjiraissue", "mcp__atlassian_transitionjiraissue", "mcp__ado_repo_create_branch"]) expect([t, isOutbound({ type: "mcp", target: t })]).toEqual([t, false]);
	expect(isOutbound({ type: "slack.postMessage" })).toBe(true);
	expect(isOutbound({ type: "git push" })).toBe(false);
});

test("汇报改了内容或重新登记，再报一次未核对；核对结果只在有结论时补报", () => {
	const dir = mkdtempSync(join(tmpdir(), "notice-"));
	try {
		const file = join(dir, "r.md");
		writeFileSync(file, "第一版");
		const reg = [ev(0, "notice", "A", { key: "start" }), ev(1, "item", "A", { id: "T1", title: "结论", report: file })];
		const n1 = dueNotices(foldEvents(reg))[0];
		const shown = [...reg, ev(2, "notice", "A", { key: n1.key, hash: n1.hash })];
		const { createHash } = require("node:crypto");
		const reviewed = [...shown, ev(3, "review", "A", { item: "T1", verdict: "pass", by: "R", evidence: "e", report: file, report_hash: createHash("sha256").update("第一版").digest("hex") })];
		expect(dueNotices(foldEvents(reviewed)).map(n => n.row)).toEqual([expect.stringContaining("核对结果：通过")]);
		const n2 = dueNotices(foldEvents(reviewed))[0];
		const after = [...reviewed, ev(4, "notice", "A", { key: n2.key, hash: n2.hash })];
		// 审查过后同路径再登记：新的一版，报未核对，不报「核对结果：没过（?）」
		const again = dueNotices(foldEvents([...after, ev(5, "item", "A", { id: "T1", report: file })]));
		expect(again.map(n => n.row)).toEqual([expect.stringContaining("未核对")]);
		// 同路径改了内容：再报
		writeFileSync(file, "第二版");
		expect(dueNotices(foldEvents(after)).map(n => n.row)).toEqual([expect.stringContaining("未核对")]);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("对账只看对方回来的标识：线程回复、Confluence 页面、PR 链接对得上；正文里提到的目标不算；没标识归「没法自动对账」", () => {
	const thread = "https://serko.slack.com/archives/C0123ABC/p1700000000123456";
	// Slack 线程回复：回执里 channel 在顶层、thread_ts 在 message 里；正文 text 里贴了别的频道链接
	const reply = JSON.stringify({ ok: true, channel: "C0123ABC", ts: "1700000001.000100", message: { text: "see https://serko.slack.com/archives/C0777XYZ/p1", thread_ts: "1700000000.123456" } });
	expect(sameTarget(thread, receiptIds({ ...{ type: "slack.postMessage", target: "C0123ABC", link: "" }, reply: reply }))).toBe(true);
	expect(sameTarget("https://serko.slack.com/archives/C0777XYZ/p1", receiptIds({ ...{ type: "slack.postMessage", target: "C0123ABC", link: "" }, reply: reply }))).toBe(false);
	// 顶层消息对不上登记的线程
	const top = JSON.stringify({ ok: true, channel: "C0123ABC", ts: "1700000002.000100", message: { text: `follow-up of ${thread}` } });
	expect(sameTarget(thread, receiptIds({ ...{ type: "slack.postMessage", target: "C0123ABC", link: "" }, reply: top }))).toBe(false);
	// Confluence：返回的 _links.webui；正文 body 里提到别的页面不算
	const page = JSON.stringify({ id: "123456789", body: { storage: { value: "see /pages/999999/x" } }, _links: { base: "https://serko.atlassian.net/wiki", webui: "/spaces/CNP/pages/123456789/Title" } });
	const got = receiptIds({ ...{ type: "mcp", target: "mcp__atlassian_updateconfluencecontent", link: "" }, reply: page });
	expect(sameTarget("https://serko.atlassian.net/wiki/spaces/CNP/pages/123456789/Title", got)).toBe(true);
	expect(sameTarget("https://serko.atlassian.net/wiki/spaces/CNP/pages/999999/X", got)).toBe(false);
	// GitHub 评论：html_url；ADO PR 评论线程：_links 里的 pullrequest 链接
	const gh = JSON.stringify({ id: 1, html_url: "https://github.com/stofancy/omp-dispatch-desk/pull/32#issuecomment-1", body: "see #33 https://github.com/stofancy/omp-dispatch-desk/pull/33" });
	expect(sameTarget("https://github.com/stofancy/omp-dispatch-desk/pull/32", receiptIds({ ...{ type: "mcp", target: "mcp__github_add_issue_comment", link: "" }, reply: gh }))).toBe(true);
	expect(sameTarget("https://github.com/stofancy/omp-dispatch-desk/pull/33", receiptIds({ ...{ type: "mcp", target: "mcp__github_add_issue_comment", link: "" }, reply: gh }))).toBe(false);
	// Jira 评论：回执里只有 key 时按 key 对；正文提到别的工单不算
	const jira = JSON.stringify({ key: "CNP-1165", commentId: "368507", commentBody: "see CNP-1166" });
	const jg = receiptIds({ ...{ type: "mcp", target: "mcp__atlassian_addoreditjiraissuecomment", link: "" }, reply: jira });
	expect([sameTarget("CNP-1165", jg), sameTarget("CNP-1166", jg), sameTarget("CNP-116", jg)]).toEqual([true, false, false]);
	// 回执没有任何标识（只回了 commentId）：归「没法自动对账」，不算没放行
	const bare = receiptIds({ ...{ type: "mcp", target: "mcp__atlassian_addoreditjiraissuecomment", link: "" }, reply: JSON.stringify({ commentId: "1" }) });
	expect(bare.size).toBe(0);
	const send = { to: "CNP-1165", as: "Parker", path: "/nonexistent", hash: "h", check: "pass" };
	const l = foldEvents([ev(0, "ask", "A", { n: 1, text: "发", send })]);
	expect(reconcile(l, "A", bare)).toEqual({ kind: "unmatched" });
	// 对上了还没放行的那件：抢先发了
	expect(reconcile(l, "A", jg)).toEqual({ kind: "unreleased", n: 1 });
	// 描述词当不了目标
	expect(sameTarget("#init-b4b-tokenisation thread", new Set(["slack:C0777XYZ"]))).toBe(false);
});

test("Review9 探针：回执原样带 message.text、body、fields 时，正文和嵌套字段里的目标都不算", async () => {
	const { receiptsOf } = await import("./remote");
	const ids = (tool: string, args: Record<string, unknown>, out: string) => receiptsOf(tool, args, out, false).map(a => receiptIds(a));
	// P1：发到 C0777XYZ，正文链接到 C0123ABC
	const p1 = JSON.stringify({ ok: true, channel: "C0777XYZ", ts: "1700000001.000100", message: { text: "follow-up of <https://serko.slack.com/archives/C0123ABC/p1700000000123456>", ts: "1700000001.000100" } });
	const [g1] = ids("bash", { command: "slack-api.sh chat.postMessage channel=C0777XYZ text=..." }, p1);
	expect([sameTarget("C0123ABC", g1), sameTarget("C0777XYZ", g1)]).toEqual([false, true]);
	// P3：线程回复，thread_ts 在 message 里
	const p3 = JSON.stringify({ ok: true, channel: "C0777XYZ", ts: "1700000002.000200", message: { text: "x", thread_ts: "1700000000.123456" } });
	const [g3] = ids("bash", { command: "slack-api.sh chat.postMessage channel=C0777XYZ thread_ts=1700000000.123456 text=x" }, p3);
	expect([sameTarget("https://serko.slack.com/archives/C0777XYZ/p1700000000123456", g3), sameTarget("https://serko.slack.com/archives/C0777XYZ/p1700000009999999", g3)]).toEqual([true, false]);
	// P9：同一次调用先读历史（带别的 permalink）再发
	const p9 = `${JSON.stringify({ ok: true, messages: [{ text: "x", permalink: "https://serko.slack.com/archives/C0123ABC/p1700000000123456" }] })}\n${JSON.stringify({ ok: true, channel: "C0777XYZ", ts: "1700000003.000300" })}`;
	const [g9] = ids("bash", { command: "slack-api.sh conversations.replies channel=C0777XYZ ts=1; slack-api.sh chat.postMessage channel=C0777XYZ text=x" }, p9);
	expect([sameTarget("C0123ABC", g9), sameTarget("C0777XYZ", g9)]).toEqual([false, false]); // 多段命令不给标识 → ❔
	// P5：gh 单独成行的链接；命令正文里写的 #33 不算
	const [g5] = ids("bash", { command: "gh pr comment 32 --body 'see https://github.com/stofancy/omp-dispatch-desk/pull/33'" }, "https://github.com/stofancy/omp-dispatch-desk/pull/32#issuecomment-1\n");
	expect([sameTarget("https://github.com/stofancy/omp-dispatch-desk/pull/32", g5), sameTarget("https://github.com/stofancy/omp-dispatch-desk/pull/33", g5)]).toEqual([true, false]);
	// P6 / CNP-1266 真实形状：Jira 评论回执只有 data.message、commentId、body，正文里的工单和 PR 都不算 → 没有标识
	const p6 = JSON.stringify({ data: { message: "Comment added to CNP-1266 successfully", commentId: "363520", body: "PR: [x](https://dev.azure.com/serko/serko-enterprise/_git/serko-enterprise-b4b/pullrequest/77329) see https://serko.atlassian.net/browse/CNP-1166", appliedContentFormat: "markdown" } });
	expect([...receiptIds({ ...{ type: "mcp", target: "mcp__atlassian_addoreditjiraissuecomment", link: "" }, reply: p6 })]).toEqual([]);
	// P7：data 层的 _links.webui 算；renderedBody、version.by.self 不算
	const p7 = JSON.stringify({ data: { id: "1", renderedBody: "<a href='https://serko.atlassian.net/wiki/spaces/X/pages/222/T'>", version: { message: "edit", by: { self: "https://serko.atlassian.net/wiki/spaces/X/pages/333/U" } }, _links: { webui: "/spaces/X/pages/111/T" } } });
	const g7 = receiptIds({ ...{ type: "mcp", target: "mcp__atlassian_updateconfluencecontent", link: "" }, reply: p7 });
	expect([sameTarget("https://serko.atlassian.net/wiki/spaces/X/pages/111/T", g7), sameTarget("https://serko.atlassian.net/wiki/spaces/X/pages/222/T", g7), sameTarget("https://serko.atlassian.net/wiki/spaces/X/pages/333/U", g7)]).toEqual([true, false, false]);
	// P8：editjiraissue 回执的 fields（parent、issuelinks）不算目标
	const p8 = JSON.stringify({ key: "CNP-1165", self: "https://serko.atlassian.net/rest/api/3/issue/1", fields: { issuelinks: [{ outwardIssue: { key: "CNP-1166" } }], parent: { key: "CNP-1000" } } });
	const g8 = receiptIds({ ...{ type: "mcp", target: "mcp__atlassian_editjiraissue", link: "" }, reply: p8 });
	expect(["CNP-1165", "CNP-1166", "CNP-1000"].map(k => sameTarget(k, g8))).toEqual([true, false, false]);
});

test("单命令边界：Q1–Q7 多段命令一律不给标识（❔）；各路径单条真实写入给标识", async () => {
	const { receiptsOf } = await import("./remote");
	const run = (cmd: string, out: string) => receiptsOf("bash", { command: cmd }, out, false).map(a => receiptIds(a));
	const J = JSON.stringify;
	const none = (cmd: string, out: string) => {
		const r = run(cmd, out);
		for (const g of r) expect([...g].filter(x => x !== "")).toEqual([]);
	};
	none("gh pr view 33 --comments; gh pr comment 32 --body x", "x\nhttps://github.com/o/r/pull/33\n--\nhttps://github.com/o/r/pull/32#issuecomment-9");
	none("cat body.md; gh pr comment 32 -F body.md", "https://github.com/o/r/pull/33\n\nhttps://github.com/o/r/pull/32#issuecomment-9");
	none("gh api repos/o/r/issues/33/comments; gh api -X POST repos/o/r/issues/32/comments -f body=y", `${J([{ html_url: "https://github.com/o/r/issues/33#issuecomment-5" }])}\n${J({ html_url: "https://github.com/o/r/issues/32#issuecomment-6" })}`);
	const rg = J({ ok: true, channel: "C0123ABC", message: { thread_ts: "1700000000.123456" } });
	const pm = J({ ok: true, channel: "C0777XYZ", ts: "1700000006.000001" });
	none("slack-api.sh reactions.get channel=C0123ABC; slack-api.sh chat.postMessage channel=C0777XYZ text=y", `${rg}\n${pm}`);
	none("slack-api.sh chat.getPermalink channel=C0123ABC; slack-api.sh chat.postMessage channel=C0777XYZ text=y", `${J({ ok: true, channel: "C0123ABC", permalink: "https://serko.slack.com/archives/C0123ABC/p1700000000123456" })}\n${pm}`);
	none("mcp__atlassian_getjiraissue CNP-1166; mcp__atlassian_addoreditjiraissuecomment CNP-1165 --commentBody x", `${J({ key: "CNP-1166", self: "https://serko.atlassian.net/rest/api/3/issue/2" })}\n${J({ data: { message: "ok", commentId: "1" } })}`);
	none("gh pr comment 32 --body x & gh pr view 33 --comments", "https://github.com/o/r/pull/32#issuecomment-9\nhttps://github.com/o/r/pull/33");
	none("slack-api.sh chat.postMessage channel=C0777XYZ text=y & slack-api.sh conversations.info channel=C0123ABC", `${pm}\n${J({ ok: true, channel: "C0123ABC" })}`);
	none("mcp__atlassian_addoreditjiraissuecomment CNP-1165 --commentBody x & mcp__atlassian_getjiraissue CNP-1166", `${J({ data: { commentId: "1" } })}\n${J({ key: "CNP-1166" })}`);
	none("gh pr comment 32 -b x |& cat; gh pr view 33", "https://github.com/o/r/pull/33");
	none("gh pr comment 32 -b x \\\n && gh pr view 33", "https://github.com/o/r/pull/33");
	// 正例：单条真实写入
	const [g] = run("gh pr comment 32 -b hi", "https://github.com/o/r/pull/32#issuecomment-9\n");
	expect(sameTarget("https://github.com/o/r/pull/32", g)).toBe(true);
	const [ga] = run("gh api -X POST repos/o/r/issues/32/comments -f body=y", J({ html_url: "https://github.com/o/r/issues/32#issuecomment-6", body: "see https://github.com/o/r/pull/33" }));
	expect([sameTarget("https://github.com/o/r/pull/32", ga), sameTarget("https://github.com/o/r/pull/33", ga)]).toEqual([true, false]);
	const [gs] = run("slack-api.sh chat.postMessage channel=C0777XYZ thread_ts=1700000000.123456 text=x", J({ ok: true, channel: "C0777XYZ", ts: "1700000002.000200", message: { text: "x", thread_ts: "1700000000.123456" } }));
	expect(sameTarget("https://serko.slack.com/archives/C0777XYZ/p1700000000123456", gs)).toBe(true);
});

test("PR 评论修复：发件箱面板有放行／不发按钮；放行绑登记时哈希；同目标多件进 ❔；自然语言放行也记哈希", () => {
	const dir = mkdtempSync(join(tmpdir(), "fix-"));
	try {
		const file = join(dir, "d.md");
		writeFileSync(file, "稿 A"); // 纯 Markdown 终稿，没有「要你定」块
		const { createHash } = require("node:crypto");
		const sha = (s: string) => createHash("sha256").update(s).digest("hex");
		const send = { to: "C0123ABC", as: "P", path: file, hash: sha("稿 A"), check: "pass" };
		const opts = [{ option: "放行", consequence: "发出" }, { option: "不发", consequence: "不发" }];
		const base = [ev(0, "ask", "A", { n: 1, text: "发给 #c", options: opts, recommend: "放行", report: file, send })];
		// 1) 面板里发件项带按钮
		expect(pendingList(foldEvents(base))[0].options.map(o => o.option)).toEqual(["放行", "不发"]);
		// 2) TOCTOU：显示 A 稿后文件被改成 B，再放行：记的是登记时的 A 哈希，不是 B，放行不算数
		writeFileSync(file, "稿 B");
		const ask = foldEvents(base).asks.get(1)!;
		expect(decisionVersion(ask, "放行").release_hash).toBe(sha("稿 A"));
		const l = foldEvents([...base, ev(1, "decision", "A", { n: 1, text: "放行", ...decisionVersion(ask, "放行") })]);
		expect(pendingList(l)[0].release).toBe("changed");
		// 3) 自然语言放行（tasktable_ask decide）走同一个 decisionVersion，text 是整词「放行」时记哈希
		expect(decisionVersion(ask, "放行")).toHaveProperty("release_hash");
		expect(decisionVersion(ask, "不放行")).not.toHaveProperty("release_hash");
		// 4) 同任务同目标两件没发：回执分不出是哪件 → ❔
		writeFileSync(file, "稿 A");
		const two = foldEvents([...base, ev(1, "ask", "A", { n: 2, text: "再发", report: file, send: { ...send, hash: sha("稿 A") }, options: opts })]);
		expect(reconcile(two, "A", new Set(["slack:C0123ABC"]))).toEqual({ kind: "unmatched" });
		// 只有一件时照常：未放行 → unreleased
		expect(reconcile(foldEvents(base), "A", new Set(["slack:C0123ABC"]))).toEqual({ kind: "unreleased", n: 1 });
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("汇报通知行带结论段原文：跳过标题和开头的要你定块，整段照抄，不截成 3 行", () => {
	const dir = mkdtempSync(join(tmpdir(), "gist-"));
	try {
		const file = join(dir, "r.md");
		writeFileSync(file, "# 标题\n\n要你定：上线吗\n- 上 → 今天发\n- 不上 → 下周\n推荐：上（风险小）\n\n结论一行\n第二行\n第三行\n第四行也要\n\n后面的段落");
		const l = foldEvents([ev(0, "notice", "A", { key: "start" }), ev(1, "item", "A", { id: "T1", title: "结论", report: file })]);
		const [n] = dueNotices(l);
		expect(n.row.split("\n")).toEqual([expect.stringContaining("未核对"), "  结论一行", "  第二行", "  第三行", "  第四行也要"]);
		expect(n.model.split("\n")[0]).toContain("[REPORT");
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("要你定块和提问字段不许用正文才定义的代号或指向正文；工单号、PR 号不算", async () => {
	const { opaqueRefs } = await import("./pending");
	expect(opaqueRefs("先做 M1 和 H2，见正文")).toEqual(["M1", "H2", "见正文"]);
	expect(opaqueRefs("CNP-1359 的 PR #32 和 !77710、sha 3df45b1、v19.4")).toEqual([]);
	const bad = parseBlock("要你定：先做 M1 吗\n- 做 → 修掉掉档\n- 不做 → 留着\n推荐：做（影响大）\n");
	expect("error" in bad && bad.error).toContain("「M1」");
	const ok = parseBlock("要你定：先修负责 agent 掉到 sonnet 吗\n- 做 → 修掉掉档\n- 不做 → 留着\n推荐：做（影响大）\n");
	expect("error" in ok).toBe(false);
});
