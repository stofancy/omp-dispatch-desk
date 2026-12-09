import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decidedError, dueNotices, matchRelease, parseBlock, pendingList } from "./pending";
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
		const send = { to: "#c", as: "Parker", path: file, hash: "h", check: "pass" };
		const base = [ev(0, "notice", "A", { key: "start" }), ev(1, "ask", "A", { n: 1, text: "发给 #c", report: file, send })];
		expect(matchRelease(foldEvents(base), "A")).toBeUndefined();
		const { createHash } = require("node:crypto");
		const released = [...base, ev(2, "decision", "A", { n: 1, text: "放行", release_hash: createHash("sha256").update("终稿").digest("hex") })];
		expect(matchRelease(foldEvents(released), "A")).toBe(1);
		writeFileSync(file, "终稿改过");
		expect(matchRelease(foldEvents(released), "A")).toBeUndefined();
		const un = foldEvents([...base, ev(3, "unreleased", "A", { type: "slack.postMessage", target: "C1" })]);
		expect(dueNotices(un).filter(n => n.urgent).map(n => n.row)).toEqual([expect.stringContaining("没经你放行")]);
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
