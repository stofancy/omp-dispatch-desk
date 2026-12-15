import { expect, test } from "bun:test";
import { healthState } from "../src/health";
import { localDay } from "../src/table";
import { artifactsOf, askDetail, buildBoard, buildMonitors, cleanLink, dataPath, fileMetadata, fileResponse, kindOf, linesStamp, linkText, mentionedFiles, scrubText, tailLines, taskFiles, triagePage, vendorPath, versionStamp, watchEntry } from "./board";

// 不读宿主机 state/pr.json：PR 状态一律传空
const board = (lines: string[], day?: string, since = "") => buildBoard(lines, day, since, new Map());

let n = 0;
const ev = (kind: string, line: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: new Date(Date.UTC(2026, 10, 18, 0, 0, n++)).toISOString(), sid: "s", kind, line, ...extra });

test("自由文本状态粗分成几类", () => {
	expect(kindOf("完成")).toBe("done");
	expect(kindOf("取消")).toBe("cancelled");
	expect(kindOf("等你")).toBe("you");
	expect(kindOf("要用户定")).toBe("you");
	expect(kindOf("卡住")).toBe("blocked");
	expect(kindOf("等别人（Carlos）")).toBe("waiting");
	expect(kindOf("做完（待主会话验收）")).toBe("active");
	expect(kindOf("待审查")).toBe("active"); // 旧数据：审查这一步已去掉，按进行中算
	expect(kindOf("进行中（每天）")).toBe("active");
});

test("看板：关闭和未关闭任务在同一列表，进度和催办按事项算，日常有未关闭事项时算任务", () => {
	const d = board(
		[
			ev("task", "PROJ-1", { title: "修登录", agent: "Proj1", done_when: "测试通过" }),
			ev("item", "PROJ-1", { id: "T1", title: "改代码", status: "完成" }),
			ev("item", "PROJ-1", { id: "T2", title: "等评审", status: "等别人（Bo）", chase: "2026-11-20" }),
			ev("item", "PROJ-1", { id: "T3", title: "选方案", status: "等你" }),
			ev("ask", "PROJ-1", { n: 4, text: "选 A 还是 B" }),
			ev("decision", "PROJ-1", { date: "2026-11-18", text: "用 A" }),
			ev("task", "PROJ-2", { title: "旧任务", agent: "Proj2", done_when: "x", status: "完成" }),
			ev("item", "日常", { id: "T1", title: "杂事", status: "进行中" }),
			"{半行",
		],
		"2026-11-21",
	);
	expect(d.tasks.map(t => t.name).sort()).toEqual(["PROJ-1", "PROJ-2", "日常"]);
	expect(d.tasks.filter(t => t.live).map(t => t.name).sort()).toEqual(["PROJ-1", "日常"]);
	const p = d.tasks.find(t => t.name === "PROJ-1");
	expect(p?.progress).toEqual({ done: 1, closed: 1, total: 3 });
	expect(p?.chaseDue).toBe(1);
	expect(p?.mine).toEqual({ asks: [4], items: ["T3"], n: 2 });
	expect(p?.decisions).toEqual([{ date: "2026-11-18", text: "用 A" }]);
	expect(d.stats.shut).toBe(1);
	expect(d.stats.chase).toEqual([{ task: "PROJ-1", id: "T2" }]);
});

test("结构化 state 优先于自由文本；等谁从 waiting_on 取，旧数据从括号里取；需要整理列出原因", () => {
	expect(kindOf("随便写的", "等别人")).toBe("waiting");
	const d = board(
		[
			ev("task", "PROJ-3", { title: "x", agent: "Proj3", done_when: "x" }),
			ev("item", "PROJ-3", { id: "T1", title: "等审", state: "等别人", status: "等别人", waiting_on: "Bo", waiting_who: ["Bo"], chase: "2026-11-19", by: "Proj3" }),
			ev("item", "PROJ-3", { id: "T2", title: "老写法", status: "等别人（Carlos）" }),
			ev("item", "PROJ-3", { id: "T2", next: "再看" }),
		],
		"2026-11-21",
	);
	const t = d.tasks.find(x => x.name === "PROJ-3");
	expect(t?.items.map(i => [i.id, i.waitingOn, i.by ?? ""])).toEqual([["T1", "Bo", "Proj3"], ["T2", "Carlos", ""]]);
	expect(t?.history.T2.length).toBe(2);
	expect(d.stats.odd.map(x => x.text)).toEqual(["T2 老写法：等别人缺催办日期或等谁（没写催办日期；没登记等的是谁）"]);
	expect(t?.tidy.find(i => i.id === "T2")?.tidyKind).toBe("waitingGap");
});

test("提问说明：有 asks/<编号>.md 就带上", () => {
	const { mkdtempSync, mkdirSync, writeFileSync } = require("node:fs");
	const { join } = require("node:path");
	const root = mkdtempSync(join(require("node:os").tmpdir(), "board-"));
	mkdirSync(join(root, "PROJ-1", "asks"), { recursive: true });
	writeFileSync(join(root, "PROJ-1", "asks", "4.md"), "**建议：A。**");
	expect(askDetail("PROJ-1", 4, root)).toBe("**建议：A。**");
	expect(askDetail("PROJ-1", 5, root)).toBeUndefined();
});

test("任务文件：只开数据目录里的普通文件；越界、点开头、符号链接出界都拒绝", async () => {
	const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } = require("node:fs");
	const { join } = require("node:path");
	const tmp = realpathSync(mkdtempSync(join(require("node:os").tmpdir(), "board-files-")));
	const root = join(tmp, "data");
	mkdirSync(join(root, "lines", "P", "docs"), { recursive: true });
	mkdirSync(join(root, "lines", "P", "asks"), { recursive: true });
	mkdirSync(join(root, "lines", "P", ".git"), { recursive: true });
	writeFileSync(join(root, "lines", "P", "summary.md"), "# 标题");
	writeFileSync(join(root, "lines", "P", "docs", "a.png"), "png");
	writeFileSync(join(root, "lines", "P", "asks", "1.md"), "x");
	writeFileSync(join(root, "lines", "P", ".git", "config"), "x");
	writeFileSync(join(root, "lines", "P", "run.bin"), "x");
	writeFileSync(join(root, "lines", "P", "summary.md.bak-20261201"), "old");
	writeFileSync(join(root, "lines", "P", "crontab.bak.orig"), "old");
	writeFileSync(join(root, "config.json"), "{}");
	mkdirSync(join(root, "inbox", "new"), { recursive: true });
	writeFileSync(join(root, "inbox", "new", "1-slack-x.json"), "{}");
	writeFileSync(join(tmp, "secret.md"), "secret");
	symlinkSync(join(tmp, "secret.md"), join(root, "lines", "P", "link.md"));
	expect(dataPath("lines/P/summary.md", root)).toBe(join(root, "lines", "P", "summary.md"));
	expect(dataPath(join(root, "lines/P/summary.md"), root)).toBe(join(root, "lines", "P", "summary.md"));
	for (const bad of ["config.json", join(root, "config.json"), "inbox/new/1-slack-x.json", "lines/x.md", "../secret.md", join(tmp, "secret.md"), "lines/P/link.md", "lines/P/.git/config", "lines/P", "lines/P/nope.md", "/etc/passwd"]) expect(dataPath(bad, root)).toBeUndefined();
	expect(mentionedFiles("lines/P/summary.md（主文档）", root).map(f => f.path)).toEqual(["lines/P/summary.md"]);
	expect(artifactsOf({ artifacts: ["lines/P/docs/a.png", "https://x.io/p", "lines/P/gone.md"], source: "lines/P/docs/a.png；lines/P/summary.md" }, root).map(a => [a.name, !!a.path, !!a.url, !!a.legacy])).toEqual([["docs/a.png", true, false, false], ["x.io/p", false, true, false], ["gone.md", false, false, false], ["summary.md", true, false, true]]);
	expect(mentionedFiles(`见 ${root}/lines/P/summary.md；另见 lines/P/docs/a.png、/etc/passwd`, root).map(f => f.path)).toEqual(["lines/P/summary.md", "lines/P/docs/a.png"]);
	const files = taskFiles("P", [{ id: "T2", artifacts: artifactsOf({ source: "lines/P/docs/a.png；lines/P/../../config.json" }, root) }], root);
	expect(files.map(f => [f.path, f.items])).toEqual([["lines/P/docs/a.png", ["T2"]], ...files.slice(1).map(f => [f.path, []])]);
	expect(files.map(f => f.path).sort()).toEqual(["lines/P/docs/a.png", "lines/P/run.bin", "lines/P/summary.md"]);
	expect(fileResponse("config.json", false, root).status).toBe(404);
	expect(fileResponse("inbox/new/1-slack-x.json", false, root).status).toBe(404);
	// 材料新增、改名、删除都改变指纹，页面据此重画
	const lines = join(root, "lines");
	const s0 = linesStamp(lines);
	writeFileSync(join(root, "lines", "P", "new.md"), "x");
	const s1 = linesStamp(lines);
	require("node:fs").renameSync(join(root, "lines", "P", "new.md"), join(root, "lines", "P", "renamed.md"));
	const s2 = linesStamp(lines);
	require("node:fs").unlinkSync(join(root, "lines", "P", "renamed.md"));
	expect(new Set([s0, s1, s2]).size).toBe(3);
	expect(linesStamp(lines)).not.toBe(s2);
	expect((await fileResponse("../secret.md", false, root)).status).toBe(404);
	const md = fileResponse("lines/P/summary.md", false, root);
	expect(md.headers.get("content-type")).toContain("text/plain");
	expect(await md.text()).toBe("# 标题");
	const unknown = fileResponse("lines/P/run.bin", false, root);
	expect(unknown.headers.get("content-type")).toBe("text/plain; charset=utf-8");
	expect(unknown.headers.has("content-disposition")).toBe(false);
	expect(fileResponse("lines/P/run.bin", true, root).headers.get("content-disposition")).toContain("attachment");
	expect(fileMetadata("config.json", root).status).toBe(404);
	const before = await fileMetadata("lines/P/run.bin", root).json();
	writeFileSync(join(root, "lines", "P", "run.bin"), "somo 的纯文本内容");
	const after = await fileMetadata("lines/P/run.bin", root).json();
	expect(after.version).not.toBe(before.version);
	expect(await fileResponse("lines/P/run.bin", false, root).text()).toBe("somo 的纯文本内容");
	writeFileSync(join(root, "lines", "P", "r.html"), "<script>alert(1)</script>");
	expect(fileResponse("lines/P/r.html", false, root).headers.get("content-security-policy")).toContain("sandbox");
});

test("提问全记录：关了的也保留答复和对应事项，首页列最近已答", () => {
	const d = board(
		[
			ev("task", "PROJ-1", { title: "x", agent: "Proj1", done_when: "x" }),
			ev("item", "PROJ-1", { id: "T10", title: "分析方向", status: "完成" }),
			ev("ask", "PROJ-1", { n: 5, text: "回复谁发？", item: "T10" }),
			ev("ask", "PROJ-1", { n: 6, text: "选 A？" }),
			ev("ask_close", "PROJ-1", { n: 5, outcome: "重写", by: "operator" }),
		],
		"2026-11-21",
	);
	expect(d.stats.you.tasks).toEqual([{ task: "PROJ-1", asks: [6], items: [] }]);
	expect(d.answered).toMatchObject([{ n: 5, state: "closed", outcome: "重写", by: "operator", item: "T10", itemTitle: "分析方向" }]);
	expect(d.tasks.find(t => t.name === "PROJ-1")?.askLog.map(a => [a.n, a.state])).toEqual([[6, "open"], [5, "closed"]]);
});

test("vendor 静态文件：只认目录下一层的 js/css/woff2 文件名，越界和不存在的都拒绝", () => {
	const { mkdtempSync, writeFileSync } = require("node:fs");
	const { join } = require("node:path");
	const root = mkdtempSync(join(require("node:os").tmpdir(), "vendor-"));
	writeFileSync(join(root, "mermaid.min.js"), "x");
	writeFileSync(join(root, "secret.txt"), "x");
	expect(vendorPath("mermaid.min.js", root)).toBe(join(root, "mermaid.min.js"));
	expect(vendorPath("../board.ts", root)).toBeUndefined();
	expect(vendorPath("..%2Fboard.ts", root)).toBeUndefined();
	expect(vendorPath("a/b.js", root)).toBeUndefined();
	expect(vendorPath(".x.js", root)).toBeUndefined();
	expect(vendorPath("secret.txt", root)).toBeUndefined();
	expect(vendorPath("nope.js", root)).toBeUndefined();
	expect(vendorPath("mermaid.min.js")).toBeDefined(); // 仓库里真带了
});

test("关闭和退出日常仍可回看；已关闭任务有等你的事时只进等你段", () => {
	const d = board([
		ev("task", "C-1", { title: "x", agent: "C1", done_when: "x" }),
		ev("item", "C-1", { id: "T1", title: "等你的", state: "等你", artifacts_add: ["https://x.io/a"] }),
		ev("task", "C-1", { status: "取消" }),
		ev("item", "日常", { id: "D1", title: "小事", state: "完成" }),
	], "2026-12-01");
	expect(d.tasks.filter(t => t.live)).toEqual([]);
	expect(d.stats.balls).toEqual({ you: ["C-1"], us: [], them: [], none: [] });
	expect(d.tasks.find(t => t.name === "日常")?.daily).toBe(true);
	expect(d.tasks.find(t => t.name === "C-1")?.closed).toBe(true);
	expect(d.tasks.find(t => t.name === "C-1")?.links[0]?.url).toBe("https://x.io/a");
});

test("事项时间线只在状态变化时分段；旧数据里的待审查算进行中，不另起一段；审查事件不再计轮", () => {
	const born = ev("item", "A", { id: "T1", next: "先分析" });
	const review = ev("item", "A", { id: "T1", state: "待审查" });
	const done = ev("item", "A", { id: "T1", state: "完成" });
	const t = board([born, ev("task", "A"), review, ev("item", "A", { id: "T1", status: "待审查（补充说明）" }),
		ev("review", "A", { item: "T1", verdict: "fail" }), ev("review", "A", { item: "T1", verdict: "pass" }),
		done, ev("review", "A", { verdict: "pass" }),
	], "2026-11-18").tasks[0];
	expect(t.items[0].segs).toEqual([[JSON.parse(born).ts, "active"], [JSON.parse(done).ts, "done"]]);
	expect("rounds" in t).toBe(false);
});

test("过程产物按外链去重并分类，正式产出排除且在事项上标出", () => {
	const formal = "https://example.test/release.md";
	const refs = ["https://example.test/coldread.md", "https://example.test/image.PNG?v=2", "https://example.test/draft.md", "https://example.test/fix.diff", "https://example.test/notes.md"];
	const t = board([
		ev("task", "A", { output_add: [{ kind: "文档", title: "正式稿", ref: formal }] }),
		ev("item", "A", { id: "T1", artifacts_add: [formal, ...refs] }),
		ev("item", "A", { id: "T2", artifacts_add: [refs[0]] }),
	], "2026-11-18").tasks[0];
	expect(t.proc.map(p => [p.url, p.kind, p.items])).toEqual(refs.map((url, n) => [url, ["冷读答卷", "图", "草稿", "备份与补丁", "文档与其他"][n], n === 0 ? ["T1", "T2"] : ["T1"]]));
	expect(t.outputs).toEqual([{ kind: "文档", title: "正式稿", ref: formal, url: formal }]);
	expect(t.items[0].artifacts.find(a => a.url === formal)?.output).toBe(true);
});

test("看板和账面整理按本地关闭日判断缺产出，起算日当天算", () => {
	const at = new Date(2026, 10, 19, 0, 15).toISOString();
	const lines = [ev("task", "A", { status: "完成", ts: at })];
	const day = localDay(at);
	const before = board(lines, day, day);
	const after = board(lines, day, "2026-11-20");
	expect([before.tasks[0].lacksOutput, before.stats.odd.length, after.tasks[0].lacksOutput, after.stats.odd.length]).toEqual([true, 1, false, 0]);
	expect(board(lines, day).tasks[0].lacksOutput).toBe(true);
});

test("改挂提问后，未答、已答记录和事项都归目标任务；空事项取消关联", () => {
	const d = board([
		ev("task", "A"),
		ev("task", "B"),
		ev("item", "B", { id: "T2", title: "目标事项", state: "等你" }),
		ev("ask", "A", { n: 1, item: "T1", text: "要不要上线", background: "背景" }),
		ev("ask_move", "B", { n: 1, item: "T2" }),
		ev("ask_close", "B", { n: 1, by: "operator", outcome: "做" }),
		ev("ask", "A", { n: 2, item: "T1", text: "还要不要报" }),
		ev("ask_move", "B", { n: 2, item: "" }),
	], "2026-11-18");
	expect(d.tasks.find(t => t.name === "A")?.askLog).toEqual([]);
	expect(d.tasks.find(t => t.name === "B")?.mine).toEqual({ asks: [2], items: [], n: 1 });
	expect(d.tasks.find(t => t.name === "B")?.askLog[0].item).toBeUndefined();
	expect(d.answered).toMatchObject([{ n: 1, line: "B", item: "T2", itemTitle: "目标事项", background: "背景", outcome: "做" }]);
});

// ---------- 接收与分拣 ----------
const tmpHome = () => {
	const { mkdtempSync, mkdirSync } = require("node:fs");
	const { join } = require("node:path");
	const root = mkdtempSync(join(require("node:os").tmpdir(), "board-mon-"));
	for (const d of ["state/health", "inbox/claimed", "tasks", "lines"]) mkdirSync(join(root, d), { recursive: true });
	return root as string;
};

test("链接清洗：Slack 只留 thread_ts；签名、token、x-amz-* 和用户名密码都去掉；非 http 链接不给", () => {
	expect(cleanLink("https://serko.slack.com/archives/C1/p1796181867883289?thread_ts=1796180680.565709&cid=C1&token=xoxp-1")).toBe("https://serko.slack.com/archives/C1/p1796181867883289?thread_ts=1796180680.565709");
	expect(cleanLink("https://a.slack.com/archives/C1?sig=abc")).toBe("https://a.slack.com/archives/C1");
	expect(cleanLink("https://bucket.s3.amazonaws.com/f.png?X-Amz-Signature=s&X-Amz-Credential=c&x-amz-date=1")).toBe("https://bucket.s3.amazonaws.com/f.png");
	expect(cleanLink("https://user:pw@github.com/o/r/pull/1?token=t#discussion_r42")).toBe("https://github.com/o/r/pull/1#discussion_r42");
	expect(cleanLink("https://x.io/cb#access_token=abc&x=1")).toBe("https://x.io/cb");
	expect(cleanLink("https://applink.feishu.cn/client/chat/open?openChatId=oc_1&position=3&ticket=t")).toBe("https://applink.feishu.cn/client/chat/open?openChatId=oc_1&position=3");
	expect(cleanLink("javascript:alert(1)")).toBeUndefined();
	expect(cleanLink("不是链接")).toBeUndefined();
	expect(scrubText("看 https://h.io/a?token=t1 和 https://h.io/b。")).toBe("看 https://h.io/a 和 https://h.io/b。");
	expect(scrubText("socket closed (wss://x.slack.com/link/?ticket=abc)")).toBe("socket closed ([链接])");
	expect(scrubText("<https://claude.ai/artifact/F1?sk=secret|claude.ai/artifact/F1?sk=secret> 看 <https://github.com/o/r/pull/1|PR 1>，<!subteam^S0AM|@pay> <@U1> <!here>")).toBe("https://claude.ai/artifact/F1 看 PR 1，@pay @某人 @here");
	const names = new Map([["C1", "#team"]]);
	expect(linkText("https://a.slack.com/archives/C1/p1796181867883289", names)).toBe("#team · thread");
	expect(linkText("https://a.slack.com/archives/D9")).toBe("私信");
	expect(linkText("https://github.com/o/repo/pull/408")).toBe("repo#408");
	expect(linkText("https://serko.atlassian.net/browse/CNP-1331")).toBe("CNP-1331");
});

test("盯办项分类：有程序盯的、清单还没下发的、Jira 等没程序盯的，各自写明原因", () => {
	const src = { slack: true, feishu: false, ado: "serko" };
	const plan = { slack: [{ task: "P", channel: "C1", thread: "1796173731.011569" }], feishu: [], github: [{ task: "P", repo: "O/R", number: 7 }], ado: [] };
	const slack = watchEntry("https://a.slack.com/archives/C1/p1796173731011569", src, plan);
	expect([slack.kind, slack.observed, slack.why, slack.thread]).toEqual(["Slack thread", true, undefined, "1796173731.011569"]);
	expect(watchEntry("https://github.com/o/r/pull/7", src, plan).why).toBeUndefined(); // 仓库名大小写不同也算同一个
	const pending = watchEntry("https://a.slack.com/archives/C2", src, plan);
	expect([pending.kind, pending.observed, pending.why]).toEqual(["Slack 频道", true, expect.stringContaining("接收清单")]);
	const jira = watchEntry("https://serko.atlassian.net/browse/CNP-1?token=x", src, plan);
	expect([jira.kind, jira.observed, jira.text, jira.href]).toEqual(["Jira", false, "CNP-1", "https://serko.atlassian.net/browse/CNP-1"]);
	expect(jira.why).toContain("负责 agent");
	expect(watchEntry("https://applink.feishu.cn/client/chat/open?openChatId=oc_abc", src, plan).why).toBe("本机没配飞书接收");
	expect(watchEntry("https://dev.azure.com/other/p/_git/r/pullrequest/3", src, plan).why).toContain("serko");
	expect(watchEntry("CNP-1331", src, plan)).toMatchObject({ kind: "标识", observed: false, href: undefined });
	// 清单文件不在（读不到）时不报「没下发」
	expect(watchEntry("https://a.slack.com/archives/C2", src).why).toBeUndefined();
});

test("接收程序健康：2.5 倍间隔内正常，超过算迟了，到 faults() 的门槛算故障；有错未到门槛算有报错", () => {
	const now = Date.parse("2026-12-02T04:00:00Z");
	const at = (s: number) => new Date(now - s * 1000).toISOString();
	expect(healthState("a", { label: "推送", every_s: 60, ok_at: at(120) }, now)).toBe("ok");
	expect(healthState("a", { label: "推送", every_s: 60, ok_at: at(160) }, now)).toBe("late");
	expect(healthState("a", { label: "推送", every_s: 60, ok_at: at(200) }, now)).toBe("down");
	expect(healthState("a", { label: "补读", every_s: 300, ok_at: at(800) }, now)).toBe("late");
	expect(healthState("a", { label: "补读", every_s: 300, ok_at: at(60), error: "429", error_since: at(120) }, now)).toBe("partial");
	expect(healthState("a", { label: "补读", every_s: 60, ok_at: at(10), error: "429", error_since: at(400) }, now)).toBe("down");
	expect(healthState("a", { label: "从没成功", every_s: 60 }, now)).toBe("down");
});

test("文件尾读行：跨 64KB 块边界、多字节字符不丢不坏，skip 往前翻，more 表示前面还有", () => {
	const { writeFileSync } = require("node:fs");
	const { join } = require("node:path");
	const f = join(tmpHome(), "t.jsonl");
	const all = Array.from({ length: 3000 }, (_, i) => JSON.stringify({ i, s: "分拣摘要".repeat(i % 7) }));
	writeFileSync(f, `${all.join("\n")}\n`);
	expect(tailLines(f, 5)).toEqual({ lines: all.slice(-5), more: true });
	expect(tailLines(f, 100, 2950)).toEqual({ lines: all.slice(0, 50), more: false });
	expect(tailLines(f, 1000, 1000).lines).toEqual(all.slice(1000, 2000));
	expect(tailLines(f, 5000)).toEqual({ lines: all, more: false });
	expect(tailLines(join(f, "nope"), 5)).toEqual({ lines: [], more: false });
});

test("接收与分拣汇总：健康、每项最近一条（带摘要、清洗过的链接）、分拣记录只带最近 100 条、按任务挑出可能归它的", () => {
	const { writeFileSync } = require("node:fs");
	const { join } = require("node:path");
	const root = tmpHome();
	const now = Date.parse("2026-12-02T04:00:00Z");
	writeFileSync(join(root, "config.json"), JSON.stringify({ slack: { app_token: "x" } }));
	writeFileSync(join(root, "state/health/slack-socket.json"), JSON.stringify({ label: "Slack 实时推送", every_s: 60, ok_at: new Date(now - 30_000).toISOString() }));
	writeFileSync(join(root, "state/health/pr-poll.json"), JSON.stringify({ label: "PR 轮询", every_s: 300, ok_at: new Date(now - 1000_000).toISOString(), error: "GET https://api.github.com/x?access_token=ghp_1 401" }));
	writeFileSync(join(root, "state/watch.json"), JSON.stringify({ slack: [{ task: "P", channel: "C1", thread: "1796173731.011569" }], feishu: [], github: [], ado: [] }));
	const link = "https://a.slack.com/archives/C1/p1796176416186309?thread_ts=1796173731.011569&token=xoxp";
	const rows = Array.from({ length: 150 }, (_, i) => JSON.stringify({ at: `2026-12-01T00:${String(i % 60).padStart(2, "0")}:00Z`, category: i % 3 ? "irrelevant" : "task", task: i % 3 ? null : "P", who: `W${i}`, where: "#team (thread reply)", link: `https://a.slack.com/archives/C1/p17961${String(i).padStart(10, "0")}`, summary: `s${i}`, reason: "r" }));
	rows.push(JSON.stringify({ at: "2026-12-02T03:59:00Z", category: "unsure", task: null, who: "Lina", where: "#team (thread reply)", link, summary: "指标是正的，可以放到 100%", reason: "asks the operator" }));
	const batch = JSON.stringify({ at: "2026-12-02T03:59:00Z", kind: "triage_batch", items: 40, failed: false });
	const run = JSON.stringify({ at: "2026-12-02T03:59:00Z", kind: "triage_run", items: 2, batches: 0, failed: false });
	rows.splice(51, 0, batch);
	rows.splice(50, 0, run);
	rows.push(batch, run);
	writeFileSync(join(root, "state/triage.jsonl"), `${rows.join("\n")}\n`);
	writeFileSync(join(root, "inbox/claimed/1-github-a.json"), JSON.stringify({ source: "github", who: "Ben", where: "o/r#7", link: "https://github.com/o/r/pull/7#pullrequestreview-1", note: "review APPROVED" }));
	const events = [
		{ ts: "2026-12-02T03:59:10Z", sid: "s", kind: "inbox", source: "slack", who: "Lina", where: "#team (thread reply)", link },
		{ ts: "2026-12-02T03:59:20Z", sid: "s", kind: "inbox", line: "P", source: "github", who: "Ben", where: "o/r#7", link: "https://github.com/o/r/pull/7#pullrequestreview-1" },
	];
	const m = buildMonitors(events, [{ name: "P", watch: ["https://a.slack.com/archives/C1/p1796173731011569", "https://github.com/o/r/pull/7", "https://serko.atlassian.net/browse/CNP-1"] }], root, now);
	expect(m.health.map(h => [h.key, h.state])).toEqual([["pr-poll", "down"], ["slack-socket", "ok"]]);
	expect(m.health[0].error).toBe("GET https://api.github.com/x 401");
	expect(m.tasks.P.watch.map(w => w.kind)).toEqual(["GitHub PR", "Jira", "Slack thread"]); // 没下发的、没人盯的排前面
	const rest = m.tasks.P.watch;
	const slack = rest.find(w => w.kind === "Slack thread");
	expect(slack?.text).toBe("#team · thread");
	expect(slack?.last).toMatchObject({ who: "Lina", text: "指标是正的，可以放到 100%", href: "https://a.slack.com/archives/C1/p1796176416186309?thread_ts=1796173731.011569" });
	expect(rest.find(w => w.kind === "GitHub PR")?.last?.text).toBe("review APPROVED");
	expect(rest.find(w => w.kind === "GitHub PR")?.why).toContain("接收清单"); // 本机清单里没有这个 PR
	expect(m.tasks.P.inbox.map(r => r.who)).toEqual(["Ben"]);
	expect(m.tasks.P.triage.length).toBe(10);
	expect(m.tasks.P.triage.every(r => r.task === "P")).toBe(true);
	expect(m.triage.rows.length).toBe(100);
	expect(m.triage.more).toBe(true);
	expect(m.triage.rows[0]).toMatchObject({ who: "Lina", category: "unsure", link: "#team · thread" });
	expect(m.triage.rows.at(-1)?.who).toBe("W51");
	expect(JSON.stringify(m)).not.toContain("xoxp");
	const page = triagePage(100, root);
	expect(page.rows.map(r => r.who)).toEqual(Array.from({ length: 51 }, (_, i) => `W${50 - i}`));
	expect(page.more).toBe(false);
	// 分拣失败（unsorted）要原样保留，不能被当成「存疑」
	const failed = JSON.stringify({ at: "2026-12-02T04:00:00Z", category: "unsorted", task: null, who: "Z", where: "#x", link: "", summary: "", reason: "" });
	writeFileSync(join(root, "state/triage.jsonl"), `${rows.join("\n")}\n${failed}\n`);
	expect(triagePage(0, root).rows[0].category).toBe("unsorted");
	writeFileSync(join(root, "state/triage.jsonl"), `${rows.join("\n")}\n`);
});

test("版本指纹：分拣记录、接收程序健康、接收清单、收件变了都会变", () => {
	const { writeFileSync, appendFileSync } = require("node:fs");
	const { join } = require("node:path");
	const root = tmpHome();
	const stamps = [versionStamp(root)];
	const step = (f: () => void) => {
		f();
		stamps.push(versionStamp(root));
	};
	step(() => writeFileSync(join(root, "state/triage.jsonl"), "{}\n"));
	step(() => appendFileSync(join(root, "state/triage.jsonl"), "{}\n"));
	step(() => writeFileSync(join(root, "state/health/a.json"), "{}"));
	step(() => writeFileSync(join(root, "state/health/a.json"), '{"ok_at":"x"}'));
	step(() => writeFileSync(join(root, "state/watch.json"), "{}"));
	step(() => writeFileSync(join(root, "state/pr.json"), JSON.stringify({ status: {} })));
	step(() => writeFileSync(join(root, "state/pr.json"), JSON.stringify({ status: { a: { state: "open" } } })));
	step(() => writeFileSync(join(root, "inbox/claimed/1.json"), "{}"));
	step(() => writeFileSync(join(root, "tasks/events.jsonl"), "{}\n"));
	expect(new Set(stamps).size).toBe(stamps.length);
	expect(versionStamp(root)).toBe(stamps.at(-1) as string);
});

test("看板任务带出 taskPrs 与 PR 状态：state、updated、seen 可核对", () => {
	const lines = [
		ev("task", "P", { title: "发布", agent: "P", status: "进行中" }),
		ev("item", "P", { id: "T1", title: "跟 PR", status: "等进行中", state: "等别人", waiting_on: "Bo", waiting_who: ["Bo"], chase: "2026-11-25", pr: "https://github.com/o/r/pull/7" }),
	];
	const prs = new Map([["github:o/r#7", { state: "open" as const, updated: "2026-11-21T01:00:00Z", seen: "2026-11-21T02:00:00Z" }]]);
	const d = buildBoard(lines, "2026-11-21", "", prs);
	const p = d.tasks.find(t => t.name === "P")!;
	expect(p.prs).toEqual([{ key: "github:o/r#7", url: "https://github.com/o/r/pull/7", label: "o/r#7", from: ["T1"], state: "open", updated: "2026-11-21T01:00:00Z", seen: "2026-11-21T02:00:00Z" }]);
	// 没读到时仍然只记录链接，不伪造状态
	const d2 = board(lines, "2026-11-21");
	expect(d2.tasks[0].prs[0]).toEqual({ key: "github:o/r#7", url: "https://github.com/o/r/pull/7", label: "o/r#7", from: ["T1"] });
});
