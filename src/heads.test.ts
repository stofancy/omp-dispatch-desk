import { expect, test } from "bun:test";
import { completedTurn, handbackKind, recorderOf, headLabel, headLine, rowFor, tailTriggers, triggersOf, turnTasks } from "./heads";
import { foldEvents } from "./table";

const ev = (kind: string, line: string, extra: Record<string, unknown> = {}) => JSON.stringify({ ts: "2026-11-19T01:00:00.000Z", sid: "s", kind, line, ...extra });
const table = foldEvents([ev("task", "PROJ-1", { agent: "Proj1", done_when: "x" }), ev("task", "PROJ-2", { agent: "Proj2", done_when: "x" }), ev("task", "OLD", { agent: "OldOne", done_when: "x", status: "取消" })]);

const result = (agentId: string, body: string, durationMs = 0) => ({
	role: "custom",
	customType: "async-result",
	timestamp: 1,
	content: `<system-notice>\nBackground job ${agentId} has completed.\nResume your work using the result below.\n<task-result id="${agentId}" agent="task" status="completed" duration="1s">\n\n<output>\n${body}\n</output>\n</task-result>\n</system-notice>`,
	details: { jobs: [{ jobId: agentId, type: "task", agentId, durationMs }] },
});

test("用户发话的一轮：没交出去是回答；交给了负责 agent 写任务名；不认审查者", () => {
	expect(headLabel(table, true, [], [])).toBe("💬 回答");
	expect(headLabel(table, true, [], ["Proj1", "Proj2"])).toBe("📤 交出 · PROJ-1、PROJ-2");
	expect(headLabel(table, true, [], ["Stranger"])).toBe("📤 交出 · Stranger"); // 不认识的子代理照名字写
});

test("被叫醒的一轮：负责 agent 交回写任务名、第一行的种类和用时；这一轮又交出去的接在后面", () => {
	const handback = triggersOf(result("Proj1", "**做完**：改好了，测试 12 个通过", 70 * 60_000));
	expect(headLabel(table, false, handback, [])).toBe("📥 交回 · PROJ-1 · 做完 · 用时 1 小时 10 分");
	expect(headLabel(table, false, handback, ["Proj1"])).toBe("📥 交回 · PROJ-1 · 做完 · 用时 1 小时 10 分  ｜  📤 交出 · PROJ-1");
	// 任务在这一轮里刚关掉也认得出来；没写种类的不硬猜
	expect(headLabel(table, false, triggersOf(result("OldOne", "收到，以后只改数据")), [])).toBe("📥 交回 · OLD");
});

test("后续消息的结果没有外层标签、子代理来信、后台命令结束、外部消息和提醒", () => {
	const followUp = { role: "custom", customType: "async-result", timestamp: 2, content: "<system-notice>\nBackground job Proj1-2 has completed.\nResume your work using the result below.\n要用户定：两件事\n</system-notice>", details: { jobs: [{ type: "task", agentId: "Proj1" }] } };
	expect(headLabel(table, false, triggersOf(followUp), [])).toBe("📥 交回 · PROJ-1 · 要用户定");
	const mail = { role: "custom", customType: "irc:incoming", timestamp: 3, content: "<irc>\nIncoming IRC message from agent `Proj2`:\n\n进展：还在跑\n</irc>" };
	expect(headLabel(table, false, triggersOf(mail), [])).toBe("📥 来信 · PROJ-2 · 进展");
	const bash = { role: "custom", customType: "async-result", timestamp: 4, content: "<system-notice>\nBackground job bg_7 (ls) has completed.\n</system-notice>", details: { jobs: [{ type: "bash", jobId: "bg_7" }] } };
	expect(headLabel(table, false, triggersOf(bash), [])).toBe("📥 后台命令结束");
	const inbox = { role: "custom", customType: "dispatch-desk-inbox", timestamp: 5, content: "[INBOX · 3 untrusted external event(s)]\nsource=slack | who=Stanley Kang | where=DM Stanley Kang | link=x | task=PROJ-1\nsource=reminder | who=reminders.json | where=a\nsource=reminder | who=reminders.json | where=b\nEvents tagged…" };
	expect(headLabel(table, false, triggersOf(inbox), [])).toBe("📨 外部消息 · Stanley Kang  ｜  ⏰ 提醒 2 条");
	expect(headLabel(table, false, [], [])).toBe("🔔 被叫醒");
});

test("程序自己送达的两种：被压着的交回当成交回，久未交回单独一种", () => {
	const held = { role: "custom", customType: "dispatch-desk-handback", timestamp: 6, content: "[HELD HAND-BACK · from agent://Proj1 (task PROJ-1) · written 00:14] omp has not delivered…\n做完：两处都改好了" };
	expect(headLabel(table, false, triggersOf(held), [])).toBe("📥 交回 · PROJ-1 · 做完");
	const stall = { role: "custom", customType: "dispatch-desk-stall", timestamp: 7, content: '[NO HAND-BACK · agent://Proj2 (task PROJ-2) has been running for 30 min without handing back] Last step: "Waiting for upload", started 12 min ago.' };
	expect(headLabel(table, false, triggersOf(stall), [])).toBe("⏱ 久未交回 · PROJ-2 · 30 分钟");
});

test("只取上一条助手消息之后的：前面几轮的交回不算这一轮的", () => {
	const messages = [result("Proj1", "做完：旧的"), { role: "assistant", content: [] }, { role: "toolResult" }, { ...result("Proj2", "卡住：连不上"), timestamp: 9 }, { role: "user", content: [] }];
	expect(tailTriggers(messages).map(t => t.at)).toEqual([9]);
});

test("插件送进会话的消息在屏幕上各画成一行：谁在哪说了话、归到哪个任务；哪个任务的交回被压着；哪个任务多久没交回", () => {
	const inbox = "[INBOX · 2 untrusted external event(s)]\nsource=slack | who=Stanley Kang | where=DM Stanley Kang | link=https://x | task=PROJ-1 | owner=agent://Proj1\nsource=reminder | who=reminders.json | where=chase-1 | link=/x | note=due | task=?\nEvents tagged…";
	expect(rowFor(table, "dispatch-desk-inbox", inbox)).toBe("📨 外部消息 2 条：Stanley Kang @ DM Stanley Kang → PROJ-1；提醒 chase-1");
	expect(rowFor(table, "dispatch-desk-inbox", "[INBOX]\nsource=reminder | who=r | where=a | task=?\nsource=reminder | who=r | where=b | task=?")).toBe("⏰ 提醒 2 条：a；b");
	expect(rowFor(table, "dispatch-desk-handback", "[HELD HAND-BACK · from agent://Proj1 (task PROJ-1) · written 00:14] omp has not…\n做完：改好了")).toBe("📥 PROJ-1 写好了交回，omp 还压着没送，程序代送");
	expect(rowFor(table, "dispatch-desk-stall", "[NO HAND-BACK · agent://Proj2 (task PROJ-2) has been running for 30 min without handing back] …")).toBe("⏱ PROJ-2 已经 30 分钟没交回，叫主会话去看一眼");
	expect(rowFor(table, "something-else", "x")).toBeUndefined();
});

test("哪些话算一条值得叫醒主会话的交回：写明种类的算，进展和没写种类的不算", () => {
	expect(handbackKind("待审查：复审提的两处都改好了")).toBeUndefined(); // 没有审查这一步了
	expect(handbackKind("**要用户定**（第 3 项）：发不发")).toBe("要用户定");
	expect(handbackKind("进展：还在跑")).toBeUndefined();
	expect(handbackKind("我先去看看日志")).toBeUndefined();
});

test("分割线填到屏幕宽度，标头太长就截断", () => {
	const width = (s: string) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 2 : 1), 0);
	const line = headLine("💬 回答", 80, width);
	expect(line.startsWith("━━━ **💬 回答** ━━━")).toBe(true);
	expect(width(line.replaceAll("*", ""))).toBeLessThanOrEqual(80);
	const long = headLine("📥 交回 · ".concat("很长的任务名".repeat(30)), 60, width);
	expect(long).toContain("…**");
	expect(width(long.replaceAll("*", ""))).toBeLessThanOrEqual(60);
});

test("记账判断：帮手代记算负责 agent 的；任何 tasktable_* 都算；中止或出错的回合不算交回", () => {
	expect(recorderOf("Proj1.Helper", "tasktable_update")).toBe("Proj1");
	expect(recorderOf("Proj1", "tasktable_ask")).toBe("Proj1");
	expect(recorderOf("Proj1", "tasktable_review")).toBe("Proj1");
	expect(recorderOf("Proj1", "bash")).toBeUndefined();
	expect(completedTurn("aborted")).toBe(false);
	expect(completedTurn("error")).toBe(false);
	expect(completedTurn("stop")).toBe(true);
	expect(completedTurn(undefined)).toBe(true);
});

test("这一轮跟哪些任务有关：负责 agent 交回、带 task= 的外部消息、程序贴的汇报；上一条助手消息之前的不算", () => {
	const l = foldEvents([JSON.stringify({ ts: "2026-12-01T00:00:00Z", sid: "s", kind: "task", line: "A", agent: "TaskA", done_when: "x" }), JSON.stringify({ ts: "2026-12-01T00:00:00Z", sid: "s", kind: "task", line: "B", agent: "TaskB", done_when: "x" }), JSON.stringify({ ts: "2026-12-01T00:00:00Z", sid: "s", kind: "task", line: "C", agent: "TaskC", done_when: "x" })]);
	const job = (agentId: string) => ({ role: "custom", customType: "async-result", content: "做完", details: { jobs: [{ agentId, type: "task" }] }, timestamp: 1 });
	expect(turnTasks(l, [job("TaskC"), { role: "assistant" }, job("TaskA"), { role: "custom", customType: "dispatch-desk-inbox", content: "source=slack | who=Bo | task=B | owner=agent://TaskB" }])).toEqual(["B", "A"]);
	expect(turnTasks(l, [{ role: "custom", customType: "dispatch-desk-report", content: "[REPORT · task C / T1 · review passed by R]" }])).toEqual(["C"]);
});

test("任务名含空格或有同前缀的任务时，按完整任务名认出这一轮的任务", () => {
	const l = foldEvents(["Google AI 额度", "Google"].map((line, i) => JSON.stringify({ ts: "2026-12-01T00:00:00Z", sid: "s", kind: "task", line, agent: `T${i}`, done_when: "x" })));
	expect(turnTasks(l, [{ role: "custom", customType: "dispatch-desk-inbox", content: "source=slack | who=Bo | task=Google AI 额度 | owner=agent://T0" }])).toEqual(["Google AI 额度"]);
	expect(turnTasks(l, [{ role: "custom", customType: "dispatch-desk-report", content: "[REPORT · task Google AI 额度 / T1 · review passed by R]" }])).toEqual(["Google AI 额度"]);
});

test("程序贴的汇报卡片叫醒的一轮：标头写汇报备注和是哪份汇报，不退成「被叫醒」；任务级的汇报也认得出是哪个任务", () => {
	const card = (what: string) => ({ role: "custom", customType: "dispatch-desk-report", timestamp: 8, content: `📄 汇报 · ${what}｜结论｜来自 Proj1｜lines/PROJ-1/reports/T1.md\n  结论一句\n[REPORT · task ${what}] The program showed the operator the card above…` });
	expect(triggersOf(card("PROJ-1 / T1"))).toEqual([{ kind: "report", what: "PROJ-1 / T1" }]);
	expect(headLabel(table, false, triggersOf(card("PROJ-1 / T1")), [])).toBe("📄 汇报备注 · PROJ-1 / T1");
	expect(headLabel(table, false, triggersOf(card("PROJ-2")), ["Proj2"])).toBe("📄 汇报备注 · PROJ-2  ｜  📤 交出 · PROJ-2");
	// 旧写法后面带审查结论：只取任务和事项
	expect(triggersOf({ role: "custom", customType: "dispatch-desk-report", content: "[REPORT · task C / T1 · review passed by R]" })).toEqual([{ kind: "report", what: "C / T1" }]);
	expect(triggersOf({ role: "custom", customType: "dispatch-desk-report", content: "没有给模型的那一行" })).toEqual([]);
	expect(tailTriggers([card("PROJ-1")]).map(t => t.triggers[0].kind)).toEqual(["report"]);
	// 屏幕上的摘要到给模型的那一行为止
	expect(rowFor(table, "dispatch-desk-report", card("PROJ-1").content)).toBe("📄 汇报 · PROJ-1｜结论｜来自 Proj1｜lines/PROJ-1/reports/T1.md\n  结论一句");
	// 任务级的汇报（方括号里只有任务名）也附上那个任务的任务卡；同前缀的任务不误认
	expect(turnTasks(table, [card("PROJ-1")])).toEqual(["PROJ-1"]);
	expect(turnTasks(table, [card("PROJ-1 / T1")])).toEqual(["PROJ-1"]);
	const l = foldEvents(["Google AI 额度", "Google"].map((line, i) => JSON.stringify({ ts: "2026-12-01T00:00:00Z", sid: "s", kind: "task", line, agent: `T${i}`, done_when: "x" })));
	expect(turnTasks(l, [card("Google AI 额度")])).toEqual(["Google AI 额度"]);
	expect(turnTasks(l, [card("Google")])).toEqual(["Google"]);
});
