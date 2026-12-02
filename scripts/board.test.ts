import { expect, test } from "bun:test";
import { artifactsOf, askDetail, buildBoard, dataPath, fileMetadata, fileResponse, kindOf, linesStamp, mentionedFiles, taskFiles, vendorPath } from "./board";

let n = 0;
const ev = (kind: string, line: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: new Date(Date.UTC(2026, 10, 18, 0, 0, n++)).toISOString(), sid: "s", kind, line, ...extra });

test("自由文本状态粗分成几类", () => {
	expect(kindOf("完成")).toBe("done");
	expect(kindOf("取消")).toBe("cancelled");
	expect(kindOf("等你")).toBe("you");
	expect(kindOf("要用户定")).toBe("you");
	expect(kindOf("卡住")).toBe("blocked");
	expect(kindOf("等别人（Carlos）")).toBe("waiting");
	expect(kindOf("做完（待主会话验收）")).toBe("review");
	expect(kindOf("待审查")).toBe("review");
	expect(kindOf("进行中（每天）")).toBe("active");
});

test("看板：只列未关闭任务，进度和到期催办按事项算，日常有未关闭事项时也列出", () => {
	const d = buildBoard(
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
	expect(d.tasks.map(t => t.name).sort()).toEqual(["PROJ-1", "日常"]);
	expect(d.closed.map(t => t.name)).toEqual(["PROJ-2"]);
	const p = d.tasks.find(t => t.name === "PROJ-1");
	expect(p?.progress).toEqual({ done: 1, closed: 1, total: 3 });
	expect(p?.chaseDue).toBe(1);
	expect(p?.asks).toEqual([4]);
	expect(p?.decisions).toEqual([{ date: "2026-11-18", text: "用 A" }]);
	expect(d.summary).toMatchObject({ tasks: 1, items: 3, you: 1, waiting: 1, chaseDue: 1, asks: 1 });
	expect(d.attention.map(i => `${i.task}/${i.id}`).sort()).toEqual(["PROJ-1/T2", "PROJ-1/T3"]);
});

test("结构化 state 优先于自由文本；等谁从 waiting_on 取，旧数据从括号里取；需要整理列出原因", () => {
	expect(kindOf("随便写的", "等别人")).toBe("waiting");
	const d = buildBoard(
		[
			ev("task", "PROJ-3", { title: "x", agent: "Proj3", done_when: "x" }),
			ev("item", "PROJ-3", { id: "T1", title: "等审", state: "等别人", status: "等别人", waiting_on: "Bo", chase: "2026-11-19", by: "Proj3" }),
			ev("item", "PROJ-3", { id: "T2", title: "老写法", status: "等别人（Carlos）" }),
			ev("item", "PROJ-3", { id: "T2", next: "再看" }),
		],
		"2026-11-21",
	);
	const t = d.tasks.find(x => x.name === "PROJ-3");
	expect(t?.items.map(i => [i.id, i.waitingOn, i.by ?? ""])).toEqual([["T1", "Bo", "Proj3"], ["T2", "Carlos", ""]]);
	expect(t?.history.T2.length).toBe(2);
	const reasons = Object.fromEntries(d.tidy.map(i => [i.id, i.reasons.join("；")]));
	expect(reasons.T1).toBeUndefined(); // 催办已过在「今天该催」，不再算需要整理
	expect(reasons.T2).toBe("没写催办日期");
	expect(d.tidy.find(i => i.id === "T2")?.tidyKind).toBe("waitingGap");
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
	const d = buildBoard(
		[
			ev("task", "PROJ-1", { title: "x", agent: "Proj1", done_when: "x" }),
			ev("item", "PROJ-1", { id: "T10", title: "分析方向", status: "完成" }),
			ev("ask", "PROJ-1", { n: 5, text: "回复谁发？", item: "T10" }),
			ev("ask", "PROJ-1", { n: 6, text: "选 A？" }),
			ev("ask_close", "PROJ-1", { n: 5, outcome: "重写", by: "operator" }),
		],
		"2026-11-21",
	);
	expect(d.asks.map(a => a.n)).toEqual([6]);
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

test("提问全记录：已答的带答复和对应事项，开着的进 asks，最近已答按关闭时间倒序", () => {
	const d = buildBoard(
		[
			ev("task", "P", { title: "t", agent: "A", done_when: "x" }),
			ev("item", "P", { id: "T1", title: "改代码", status: "进行中" }),
			ev("ask", "P", { n: 1, text: "选 A 还是 B", item: "T1" }),
			ev("ask", "P", { n: 2, text: "要不要报" }),
			ev("ask_close", "P", { n: 1, outcome: "选 A", by: "operator" }),
		],
		"2026-11-21",
	);
	expect(d.asks.map(a => a.n)).toEqual([2]);
	expect(d.answered.map(a => [a.n, a.outcome, a.by, a.item, a.itemTitle])).toEqual([[1, "选 A", "operator", "T1", "改代码"]]);
	expect(d.tasks[0].askLog.map(a => [a.n, a.state])).toEqual([[2, "open"], [1, "closed"]]);
});

test("归档：取消的任务和关掉最后一项的「日常」都能在 archive 里回看，且不进未关闭的任务", () => {
	const d = buildBoard([
		ev("task", "C-1", { title: "x", agent: "C1", done_when: "x" }),
		ev("item", "C-1", { id: "T1", title: "等你的", state: "等你", artifacts_add: ["https://x.io/a"] }),
		ev("task", "C-1", { status: "取消" }),
		ev("item", "日常", { id: "D1", title: "小事", state: "完成" }),
	], "2026-12-01");
	expect(d.tasks.map(t => t.name)).not.toContain("C-1");
	expect(d.tasks.map(t => t.name)).not.toContain("日常");
	expect(d.summary.you).toBe(0);
	expect(d.archive.map(t => t.name).sort()).toEqual(["C-1", "日常"]);
	expect(d.archive.find(t => t.name === "日常")?.daily).toBe(true);
	expect(d.archive.find(t => t.name === "C-1")?.daily).toBe(false);
	expect(d.archive.find(t => t.name === "C-1")?.links[0]?.url).toBe("https://x.io/a");
});

test("总览卡片：每张卡的事项数和所属任务数，和各分类的实际事项一致", () => {
	const d = buildBoard([
		ev("task", "A-1", { title: "a", agent: "A1", done_when: "x" }),
		ev("task", "A-2", { title: "b", agent: "A2", done_when: "x" }),
		ev("task", "A-3", { title: "c", agent: "A3", done_when: "x" }),
		ev("item", "A-1", { id: "T1", title: "1", state: "等你" }),
		ev("item", "A-1", { id: "T2", title: "2", state: "等你" }),
		ev("item", "A-2", { id: "T1", title: "3", state: "等你" }),
		ev("item", "A-2", { id: "T2", title: "4", state: "卡住", chase: "2026-11-30" }),
		ev("item", "A-2", { id: "T3", title: "5", state: "完成" }),
		ev("item", "A-3", { id: "T1", title: "6", state: "取消" }),
		ev("task", "A-3", { status: "取消" }),
		ev("ask", "A-1", { n: 1, text: "q" }),
		ev("ask", "A-1", { n: 2, text: "q" }),
	], "2026-12-01");
	const c = d.summary.cards;
	expect(c.you).toEqual({ tasks: 2, items: 3 });
	expect(c.blocked).toEqual({ tasks: 1, items: 1 });
	expect(c.chase).toEqual({ tasks: 1, items: 1 });
	expect(c.ask).toEqual({ tasks: 1, items: 2 });
	expect(c.done).toEqual({ tasks: 2, items: 2 });
	expect(c.you.items).toBe(d.summary.you);
	expect(c.ask.items).toBe(d.asks.length);
});
