import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decidedError, decisionVersion, dueNotices, parseBlock, pendingList, writeAskFile } from "./pending";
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

test("发件箱：放行绑终稿哈希，改了终稿放行失效；汇报登记后报一次，带结论段原文，报过不再报", () => {
	const dir = mkdtempSync(join(tmpdir(), "send-"));
	try {
		const file = join(dir, "draft.md");
		writeFileSync(file, "终稿");
		const { createHash } = require("node:crypto");
		const send = { to: "C0123ABC", as: "Parker", path: file, hash: createHash("sha256").update("终稿").digest("hex") };
		const base = [ev(0, "notice", "A", { key: "start" }), ev(1, "ask", "A", { n: 1, text: "发给 #c", report: file, send })];
		expect(pendingList(foldEvents(base))[0].release).toBe("waiting");
		const released = [...base, ev(2, "decision", "A", { n: 1, text: "放行", release_hash: send.hash })];
		expect(pendingList(foldEvents(released))[0].release).toBe("released");
		writeFileSync(file, "终稿改过");
		expect(pendingList(foldEvents(released))[0].release).toBe("changed");
		writeFileSync(file, "结论一句");
		const rep = [...base, ev(4, "item", "A", { id: "T1", title: "结论", report: file })];
		const first = dueNotices(foldEvents(rep));
		expect(first.map(n => n.row)).toEqual([expect.stringContaining("结论一句")]);
		expect(first[0].row).not.toContain("未核对");
		const shown = [...rep, ev(5, "notice", "A", { key: first[0].key, hash: first[0].hash })];
		expect(dueNotices(foldEvents(shown))).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true });
	}
});
test("只有整词放行才算放行：不放行、不同意、不可以都不记放行哈希；整类放行记下那一类和目标", () => {
	const dir = mkdtempSync(join(tmpdir(), "release-"));
	try {
		const file = join(dir, "d.md");
		writeFileSync(file, "终稿");
		const ask = { n: 1, line: "A", text: "发", opened: "", send: { to: "C0123ABC", as: "Parker", path: file, hash: "h", class: "日报" } };
		for (const no of ["不放行", "不同意", "不可以", "不发", "可以", "ok"]) expect(decisionVersion(ask, no).release_hash).toBeUndefined();
		expect(decisionVersion(ask, "放行").release_hash).toBeDefined();
		const cls = decisionVersion(ask, "整类放行");
		expect([cls.release_class, cls.release_to]).toEqual(["日报", "C0123ABC"]);
		const l = foldEvents([ev(0, "decision", "A", { n: 1, text: "整类放行", ...cls })]);
		expect(l.classReleases.get("A\0日报")?.to).toBe("C0123ABC");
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

test("汇报改了内容或重新登记，再报一次", () => {
	const dir = mkdtempSync(join(tmpdir(), "notice-"));
	try {
		const file = join(dir, "r.md");
		writeFileSync(file, "第一版");
		const reg = [ev(0, "notice", "A", { key: "start" }), ev(1, "item", "A", { id: "T1", title: "结论", report: file })];
		const n1 = dueNotices(foldEvents(reg))[0];
		const shown = [...reg, ev(2, "notice", "A", { key: n1.key, hash: n1.hash })];
		expect(dueNotices(foldEvents([...shown, ev(3, "item", "A", { id: "T1", report: file })])).map(n => n.row)).toEqual([expect.stringContaining("第一版")]);
		writeFileSync(file, "第二版");
		expect(dueNotices(foldEvents(shown)).map(n => n.row)).toEqual([expect.stringContaining("第二版")]);
	} finally {
		rmSync(dir, { recursive: true });
	}
});
test("发件箱面板有放行／不发按钮；放行绑登记时哈希；自然语言放行也记哈希", () => {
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
		expect(n.row.split("\n")).toEqual([expect.stringContaining("结论"), "  结论一行", "  第二行", "  第三行", "  第四行也要"]);
		expect(n.model.split("\n")[0]).toContain("[REPORT");
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("待定按任务聚在一起：交错编号的提问 #1(A) #2(B) #3(A) 排成 #1 #3 #2；任务内先提问后事项，任务之间按各自最早那一件的时间", () => {
	const asks = [ev(0, "ask", "A", { n: 1, text: "A 的第一问" }), ev(1, "ask", "B", { n: 2, text: "B 的问" }), ev(2, "ask", "A", { n: 3, text: "A 的第二问" })];
	const list = pendingList(foldEvents(asks));
	expect(list.map(p => p.key)).toEqual(["#1", "#3", "#2"]);
	expect(list.map(p => p.task)).toEqual(["A", "A", "B"]);
	// B 有一件更早的等你事项：B 整组排到前面，组内提问在事项前；A 的事项按变成等你的时间排在它的提问后面
	const mixed = [
		ev(0, "item", "B", { id: "T1", title: "点批准", state: "等你" }),
		ev(1, "ask", "A", { n: 1, text: "A 的第一问" }),
		ev(2, "ask", "B", { n: 2, text: "B 的问" }),
		ev(3, "item", "A", { id: "T5", title: "后登记的", state: "等你" }),
		ev(4, "ask", "A", { n: 3, text: "A 的第二问" }),
		ev(5, "item", "A", { id: "T2", title: "先登记、后更新的", state: "等你" }),
	];
	expect(pendingList(foldEvents(mixed)).map(p => p.key)).toEqual(["#2", "B/T1", "#1", "#3", "A/T5", "A/T2"]);
});

test("要你定块和提问字段拒绝指向正文，允许自带说明的术语", async () => {
	const { opaqueRefs } = await import("./pending");
	expect(opaqueRefs("先做 M1 和 H2，见正文")).toEqual(["见正文"]);
	expect(opaqueRefs("CNP-1359 的 PR #32 和 !77710、sha 3df45b1、v19.4")).toEqual([]);
	const bad = parseBlock("要你定：先做哪一项见正文\n- 做 → 修掉掉档\n- 不做 → 留着\n推荐：做（影响大）\n");
	expect("error" in bad && bad.error).toContain("「见正文」");
	const ok = parseBlock("要你定：S3 对象存储继续使用现有桶吗\n- 做 → 修掉掉档\n- 不做 → 留着\n推荐：做（影响大）\n");
	expect("error" in ok).toBe(false);
});
