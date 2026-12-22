import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Task, foldEvents } from "./table";
import { correctionLine, decidedFor, renderTask, snapshot, taskCard } from "./views";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 18, 1, minute)).toISOString();
const ev = (minute: number, kind: string, line: string | undefined, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: at(minute), sid: "s", kind, line, ...extra });

test("远端写入和用户决定的配对只在给人看的任务视图里：之前 30 分钟内这个任务的决定最多两条、近的在前，没有就注明；给模型的摘要里不配", () => {
	const l = foldEvents([
		ev(0, "task", "A", { agent: "TaskA", done_when: "x" }),
		ev(0, "decision", "A", { text: "更早的决定" }),
		ev(1, "decision", "A", { text: "推不推到 PR 分支 → 推" }),
		ev(2, "decision", "A", { text: "每日总结 → 改" }),
		ev(3, "action", "A", { summary: "git push: one", by: "TaskA" }),
		ev(40, "decision", "B", { text: "别的任务的决定" }),
		ev(41, "action", "A", { summary: "git push: two", by: "TaskA" }),
	]);
	const view = renderTask(l, l.tasks.get("A")!, []);
	expect(view).toContain("git push: one (by TaskA) ← 之前你的决定：1 分钟前「每日总结 → 改」；2 分钟前「推不推到 PR 分支 → 推」");
	expect(view).toContain("git push: two (by TaskA) ← 之前 30 分钟内没有你对这个任务的决定");
	const text = snapshot([], l);
	expect(text).toContain("git push: two (by TaskA)");
	expect(text).not.toContain("←");
});

test("摘要超长时省掉的是放不下的事项和用户决定：待决定的事、每个任务和负责 agent、远端写入、在跑的 agent 都还在", () => {
	const long = "很长的决定".repeat(60);
	const events = [ev(0, "task", "A", { agent: "TaskA", done_when: "x" }), ev(0, "task", "B", { agent: "TaskB", done_when: "x" }), ev(1, "ask", "A", { n: 7, text: "要不要发" }), ev(2, "action", "A", { summary: "slack write: hello", by: "TaskA" })];
	for (let i = 0; i < 30; i++) events.push(ev(3, "decision", "A", { text: `${i} ${long}` }), ev(3, "item", "A", { id: `T${i}`, title: "事项", status: "进行中", next: long }));
	const text = snapshot(["TaskA"], foldEvents(events));
	expect(text).toContain("more not shown; read the full board)");
	expect(text).not.toContain("[T29]");
	expect(text).toContain("[7] (A) 要不要发");
	expect(text).toContain("B | watching");
	expect(text).toContain("slack write: hello");
	expect(text).toContain("Agents running (1): TaskA");
	expect(text.length).toBeLessThan(5000);
});

test("只有一条用户决定时，摘要里也有它", () => {
	expect(snapshot([], foldEvents([ev(0, "task", "A", { agent: "TaskA", done_when: "x" }), ev(1, "decision", "A", { text: "只有这一条" })]))).toContain("只有这一条");
});

test("登记提问时列给模型看的：这个任务已有的决定和别的没答的提问，不含别的任务的、不含刚登记的这一条", () => {
	const l = foldEvents([
		ev(0, "decision", "A", { text: "列顺序 → 已定" }),
		ev(1, "decision", "B", { text: "别的任务" }),
		ev(2, "ask", "A", { n: 3, text: "旧问题" }),
		ev(3, "ask", "A", { n: 4, text: "刚登记的" }),
	]);
	const text = decidedFor(l, "A", 4);
	expect(text).toContain("列顺序 → 已定");
	expect(text).toContain("[3] 旧问题");
	expect(text).not.toContain("别的任务");
	expect(text).not.toContain("刚登记的");
	expect(decidedFor(l, "C", 0)).toBe("");
});

test("摘要里：坏了的接收程序分两段（上次回复之后新出现的、之前就有的）；任务有几项没人盯写在任务那一行；在跑的 agent 带着跑了多久", () => {
	const l = foldEvents([ev(0, "task", "A", { agent: "TaskA", done_when: "x", watch_add: ["OPS-1", "https://github.com/o/r/pull/1"] })]);
	const text = snapshot(['TaskA (A, running 16 min, last step "Waiting for upload" since 3 min ago)'], l, {
		faults: [
			{ text: "Slack 实时推送已 15 小时没正常工作", fresh: true },
			{ text: "提醒有一部分一直读不到（x）", fresh: false },
		],
		unobserved: watch => watch.filter(w => !w.startsWith("http")).length,
	});
	expect(text).toContain("Receivers that stopped working (new since your last reply; also shown on the operator's screen):\n- Slack 实时推送已 15 小时没正常工作\nReceivers still not working");
	expect(text).toContain("(shown on the operator's screen since before your last reply):\n- 提醒有一部分一直读不到（x）");
	expect(text).toContain("| watching 2 (1 of them no source can observe)\n");
	expect(text).toContain('Agents running (1): TaskA (A, running 16 min, last step "Waiting for upload" since 3 min ago)');
	expect(snapshot([], l)).not.toContain("Receivers");
});

test("摘要展示纠正原文，保留历史提问的等待和关闭说明", () => {
	const l = foldEvents([
		ev(0, "correction", "A", { n: 1, text: "旧纠正" }),
		ev(1, "correction", "A", { n: 2, text: "别把测试时限当成发消息的时间", rule: "时限只管做事", ask: 5 }),
		ev(1, "ask", "A", { n: 5, text: "规则提议：时限只管做事（同意 / 不同意）" }),
		ev(2, "correction", "A", { n: 3, text: "草稿太正式", rule: "草稿写成口语", ask: 6 }),
		ev(2, "ask", "A", { n: 6, text: "规则提议：草稿写成口语（同意 / 不同意）" }),
		ev(3, "decision", "A", { n: 6, text: "规则提议：草稿写成口语（同意 / 不同意） → 同意" }),
		ev(3, "ask_close", "A", { n: 6, outcome: "同意", by: "operator" }),
	]);
	expect(correctionLine(l, l.corrections.get(1)!)).toBe("[1] (A) 旧纠正");
	expect(correctionLine(l, l.corrections.get(2)!)).toContain("rule proposed as question 5, open on the operator's screen");
	const answered = correctionLine(l, l.corrections.get(3)!);
	expect(answered).toContain("question 6 is closed: 规则提议：草稿写成口语（同意 / 不同意） → 同意");
	expect(answered).toContain("tasktable_correction close n=3");
	expect(snapshot([], l)).toContain("Open corrections:\n- [1] (A) 旧纠正");
});

test("负责 agent 的任务卡末尾附要它补写的事项（最多 3 条）和没记任务表的交回", () => {
	const l = foldEvents([
		JSON.stringify({ ts: "2026-11-01T00:00:00Z", sid: "s", kind: "task", line: "PROJ-7", agent: "Proj7", done_when: "x" }),
		...["T1", "T2", "T3", "T4"].map(id => JSON.stringify({ ts: "2026-11-01T00:00:00Z", sid: "s", kind: "item", line: "PROJ-7", id, title: id, status: "进行中" })),
		JSON.stringify({ ts: "2026-11-01T00:00:01Z", sid: "s", kind: "unrecorded", line: "PROJ-7", agent: "Proj7", handback: "做完" }),
	]);
	const card = taskCard(l.tasks.get("PROJ-7") as Task, l);
	expect(card).toContain("交回「做完」时没有更新任务表");
	expect(card).toContain("另有 1 项见看板");
	expect(card.match(/^- \[T\d\]/gm)?.length).toBe(3);
	expect(taskCard(l.tasks.get("PROJ-7") as Task)).not.toContain("补写");
});

test("任务视图和任务卡列正式产出及任务先后，事项表在现有列写排在和等谁", () => {
	const l = foldEvents([
		ev(0, "task", "A", { after_add: ["B"], output_add: [{ kind: "PR", title: "合入修复", ref: "https://example.org/pr/1" }] }),
		ev(1, "item", "A", { id: "T1", state: "等别人", waiting_who: ["Bo"], after_add: ["B/T1"], next: "跟进" }),
	]);
	const task = l.tasks.get("A")!;
	const view = renderTask(l, task, [...l.items.get("A")!.values()]);
	for (const text of [view, taskCard(task)]) {
		expect(text).toContain("排在哪些任务之后：B");
		expect(text).toContain("PR：合入修复 — https://example.org/pr/1");
	}
	expect(view).toContain("| 等别人；等谁：Bo | 跟进；排在：B/T1 |");
});

test("摘要的等你件数合并提问和事项，不重复计入提问指向的事项", () => {
	const l = foldEvents([
		ev(0, "task", "A"),
		ev(1, "item", "A", { id: "T1", title: "批准上线", state: "等你" }),
		ev(2, "item", "A", { id: "T2", title: "打开记录", state: "等你" }),
		ev(3, "ask", "A", { n: 1, text: "今天上线吗", item: "T1" }),
	]);
	expect(snapshot([], l)).toContain("Waiting on the operator (2):\n[1] (A) 今天上线吗\n[T2] (A) 打开记录\n");
});

test("任务卡负责 agent 和主会话同一份：带本任务决定原文，没有审查发现；只有负责 agent 的那份附补写；旧数据里的审查事件不进卡", () => {
	const l = foldEvents([
		ev(0, "task", "A", { agent: "TaskA", done_when: "x" }),
		ev(0, "decision", "A", { text: "范围只看 checkout" }),
		ev(0, "decision", "B", { text: "别的任务的决定" }),
		ev(1, "item", "A", { id: "T1", title: "结论", state: "待审查" }),
		ev(2, "review", "A", { item: "T1", verdict: "fail", by: "TaskAReview", evidence: "e", findings: "阻断：第 3 行没有出处" }),
		ev(3, "unrecorded", "A", { agent: "TaskA", handback: "做完" }),
	]);
	const t = l.tasks.get("A") as Task;
	const owner = taskCard(t, l, "owner");
	const main = taskCard(t, l, "main");
	expect(main).toContain("范围只看 checkout");
	expect(main).not.toContain("别的任务的决定");
	expect(owner).not.toContain("阻断：第 3 行没有出处");
	expect(owner.startsWith(main.replace("</task-card>", ""))).toBe(true);
	expect(owner).toContain("补写");
});

test("未送达与待核对的用户决定同时对人类任务视图、主会话任务卡、负责 agent 任务卡和摘要可见", () => {
	const l = foldEvents([
		ev(0, "task", "A", { agent: "TaskA", done_when: "x" }),
		ev(1, "delivery", "A", { status: "failed", key: "#1", agent: "TaskA", label: "#1（今天上线吗）", answer: "做", error: "会话离线" }),
		ev(2, "delivery", "A", { status: "pending", key: "#2", agent: "TaskA", label: "#2（发公告吗）", answer: "先不" }),
	]);
	const t = l.tasks.get("A") as Task;
	const humanView = renderTask(l, t, []);
	const ownerCard = taskCard(t, l, "owner");
	const mainCard = taskCard(t, l, "main");
	const snap = snapshot([], l);
	for (const text of [humanView, ownerCard, mainCard]) {
		expect(text).toContain("，会话离线）#1（今天上线吗）：做");
		expect(text).toContain("可能已经送到）#2");
		expect(text).toContain("#2（发公告吗）：先不");
		expect(text).toContain('ack_decisions=["#1"]');
		expect(text).toContain('ack_decisions=["#2"]');
	}
	expect(ownerCard.startsWith(mainCard.replace("</task-card>", ""))).toBe(true);
	expect(snap).toContain("[#1] (A) delivery failed: #1（今天上线吗） -> 做");
	expect(snap).toContain("[#2] (A) sent without a receipt");
});


test("新决定按状态区分：任务自己的卡不含没开始的正文（含最近决定），主会话、人看的视图和摘要看全部；处理中只给 key 和地址；对应事项和任务关闭照实标出", () => {
	const l = foldEvents([
		ev(0, "task", "A", { agent: "TaskA", done_when: "x" }),
		ev(0, "item", "A", { id: "T1", title: "上线", status: "完成" }),
		ev(0, "item", "A", { id: "T2", title: "公告", status: "进行中" }),
		ev(1, "decision", "A", { text: "旧决定 → 做" }),
		ev(2, "decision", "A", { text: "新决定甲 → 秘密甲", decision_id: "d1", dispatch: "followUp", item: "T1" }),
		ev(3, "decision", "A", { text: "新决定乙 → 秘密乙", decision_id: "d2", dispatch: "steer", item: "T2" }),
		ev(4, "decision", "A", { text: "新决定丙 → 秘密丙", decision_id: "d3", dispatch: "aside" }),
		ev(5, "decision", "A", { text: "新决定丁 → 秘密丁", decision_id: "d4", dispatch: "followUp" }),
		ev(6, "decision", "A", { text: "已撤回 → 秘密戊", decision_id: "d5", dispatch: "followUp" }),
	]);
	// undelivered 由 table 折叠产生；这里直接给定，只测显示
	const row = (key: string, status: string, extra: Record<string, unknown> = {}) => ({ ts: at(2), sid: "o", line: "A", key, label: key, owner: "o", attempt: "t1", dispatch: "followUp", status, answer: `秘密${key}`, ...extra });
	l.undelivered.set("A", [row("d1", "waiting", { item: "T1" }), row("d2", "running", { dispatch: "steer", item: "T2" }), row("d3", "unresolved", { dispatch: "aside" }), row("d4", "failed", { error: "rpc 拒绝" }), row("#old", "received", { dispatch: undefined, answer: "旧正文" })]);
	const t = l.tasks.get("A") as Task;
	const owner = taskCard(t, l, "owner");
	const main = taskCard(t, l, "main");
	const human = renderTask(l, t, []);
	// 任务自己的会话：没开始的（waiting、unresolved、failed、已撤回）正文一律不出现，包括最近决定里
	for (const body of ["秘密甲", "秘密丙", "秘密丁", "秘密戊", "秘密d1", "秘密d3", "秘密d4"]) expect(owner).not.toContain(body);
	expect(owner).toContain("旧决定 → 做");
	expect(owner).toContain("新决定乙 → 秘密乙"); // 已在处理，最近决定里保留
	expect(owner).toContain("[d2] 用户的决定");
	expect(owner).toContain("任务会话正在处理，方式 steer，task=A item=T2");
	expect(owner).not.toContain("秘密d2");
	expect(owner).not.toContain('ack_decisions=["d2"]');
	expect(owner).toContain("已送达，待确认处理）#old：旧正文"); // 旧记录照旧
	for (const text of [main, human]) {
		expect(text).toContain("等待发出，任务会话还没收到，方式 followUp，task=A item=T1）d1：秘密d1。对应：事项 T1 已关闭（完成）");
		expect(text).toContain("结果未确认，可能已经送到，方式 aside，task=A）d3：秘密d3");
		expect(text).toContain("发送失败：rpc 拒绝，方式 followUp，task=A）d4：秘密d4");
		expect(text).not.toContain('ack_decisions=["d4"]');
		expect(text).not.toContain('ack_decisions=["d1"]'); // 没送出去的撤回而不是核销
	}
	const snap = snapshot([], l);
	expect(snap).toContain("[d1] (A) not yet sent [followUp; task=A item=T1]: d1 -> 秘密d1 (事项 T1 已关闭（完成）)");
	expect(snap).toContain("[d2] (A) being handled by the task session [steer; task=A item=T2]");
	expect(snap).toContain("[d3] (A) outcome unconfirmed, may have arrived");
	expect(snap).toContain("[d4] (A) delivery failed: rpc 拒绝");
	expect(snap).toContain("[#old] (A) received, awaiting handling");
	// 任务已关闭：对应说明带出
	const closed = foldEvents([ev(0, "task", "A", { agent: "TaskA", done_when: "x" }), ev(1, "task", "A", { status: "完成" })]);
	closed.undelivered.set("A", [row("d9", "queued")]);
	expect(renderTask(closed, closed.tasks.get("A") as Task, [])).toContain("已在任务会话的待处理队列里，尚未开始处理，方式 followUp，task=A）d9：秘密d9");
});
