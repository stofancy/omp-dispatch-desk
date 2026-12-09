// 待定对象：要用户定或动手的事 = 一份汇报文件，开头带「要你定」块。卡片、面板、看板只从这个块读，任务表里不另存问题文字。
// 三种：拍板（要你定：问题 + 选项 + 推荐）、动手（要你做：做什么 + 在哪 + 不做会怎样）、发件（发件箱：终稿 + 发到哪 + 事实核对，用户放行才发）。
// 拍板和发件都登记成提问（有编号，「N 选项」就能答）；动手是记成「等你」的事项。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { HOME } from "./paths";
import { type AskOption, type Item, type Review, type Send, type Table, isDone, stateOf, writeAtomic } from "./table";

export interface Block {
	kind: "decide" | "do";
	question: string;
	options: AskOption[];
	recommend?: string;
	why?: string;
	where?: string;
	ifNot?: string;
	hash: string; // 块本身的哈希：拍板记的是这一版
	bodyHash: string; // 块以外正文的哈希：块改了、正文没改时提示「正文未更新」
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const reportPath = (path: string) => (isAbsolute(path) ? path : join(HOME, path));
export function readReport(path: string): { text: string; hash: string } | undefined {
	try {
		const text = readFileSync(reportPath(path), "utf8");
		return { text, hash: sha(text) };
	} catch {
		return undefined;
	}
}

const HEAD = /^\s*(要你定|要你做)\s*[:：]\s*(.+?)\s*$/;
const OPTION = /^\s*[-*·]\s*(★\s*)?(.+?)\s*(?:→|->)\s*(.+?)\s*$/;
const FIELD = /^\s*(推荐|理由|在哪|不做会怎样)\s*[:：]\s*(.+?)\s*$/;
const BLOCK_SCAN = 20; // 块要在文件开头这么多个非空行之内

// 从汇报全文解析「要你定」块；不合格返回给模型看的原因（英文）
export function parseBlock(text: string): Block | { error: string } {
	const lines = text.split("\n");
	let start = -1;
	for (let i = 0, seen = 0; i < lines.length && seen < BLOCK_SCAN; i++) {
		if (!lines[i].trim()) continue;
		seen++;
		if (HEAD.test(lines[i])) {
			start = i;
			break;
		}
	}
	if (start < 0) return { error: `no 「要你定：」 or 「要你做：」 line within the first ${BLOCK_SCAN} lines of the report` };
	const [, head, question] = HEAD.exec(lines[start])!;
	let end = start + 1;
	while (end < lines.length && lines[end].trim()) end++;
	const options: AskOption[] = [];
	const fields: Record<string, string> = {};
	let starred: string | undefined;
	for (const line of lines.slice(start + 1, end)) {
		const f = FIELD.exec(line);
		if (f) {
			fields[f[1]] = f[2];
			continue;
		}
		const o = OPTION.exec(line);
		if (o) {
			options.push({ option: o[2], consequence: o[3] });
			if (o[1]) starred = o[2];
		}
	}
	const block = lines.slice(start, end).map(s => s.trimEnd()).join("\n");
	const body = [...lines.slice(0, start), ...lines.slice(end)].join("\n");
	const base = { question, options, hash: sha(block), bodyHash: sha(body) };
	if (head === "要你做") {
		const gaps = [!fields.在哪 && "「在哪：」 (a link or place)", !fields.不做会怎样 && "「不做会怎样：」"].filter(Boolean);
		if (gaps.length) return { error: `「要你做」 block missing ${gaps.join(" and ")}` };
		return { kind: "do", ...base, where: fields.在哪, ifNot: fields.不做会怎样 };
	}
	// 推荐：选项（理由）或「推荐：选项」+「理由：…」；也可以在选项前打 ★
	const rec = /^(.+?)\s*[（(](.+)[）)]\s*$/.exec(fields.推荐 ?? "");
	const recommend = (rec?.[1] ?? fields.推荐 ?? starred)?.trim();
	const why = (rec?.[2] ?? fields.理由)?.trim();
	const gaps: string[] = [];
	if (options.length < 2) gaps.push("at least two option lines 「- 选项 → 后果」");
	if (!recommend) gaps.push("「推荐：选项（理由）」");
	else if (options.length >= 2 && !options.some(o => o.option === recommend)) gaps.push(`推荐 must be one of the options (${options.map(o => o.option).join(" / ")})`);
	if (!why) gaps.push("a reason for the recommendation");
	if (gaps.length) return { error: `「要你定」 block missing ${gaps.join("; ")}` };
	return { kind: "decide", ...base, recommend, why };
}

export const BLOCK_FORMAT = [
	"The report must open (within its first lines) with a 「要你定」 block, ended by a blank line. For a decision:",
	"要你定：<the question, answerable in 1-2 words>",
	"- <option> → <what happens>",
	"- <option> → <what happens>",
	"推荐：<one of the options>（<why>）",
	"For something the operator must do by hand:",
	"要你做：<what to do>",
	"在哪：<link or place>",
	"不做会怎样：<consequence>",
].join("\n");

export function blockOf(path: string | undefined): { block?: Block; error?: string; text?: string } {
	if (!path) return { error: "no report file registered" };
	const r = readReport(path);
	if (!r) return { error: `report file ${path} cannot be read` };
	const b = parseBlock(r.text);
	return "error" in b ? { error: b.error, text: r.text } : { block: b, text: r.text };
}

// 主会话用字段登记的提问：程序替它生成汇报文件（lines/<任务>/asks/<编号>.md）；负责 agent 事先写好了同名文件就用它的
export function askFile(task: string, n: number): string {
	return join("lines", task.replace(/[\\/:*?"<>|\s]+/g, "_"), "asks", `${n}.md`);
}
export function writeAskFile(path: string, p: { text: string; background?: string; options: AskOption[]; recommend?: string; why?: string; body?: string }): void {
	if (existsSync(reportPath(path))) return;
	const lines = [`要你定：${p.text}`, ...p.options.map(o => `- ${o.option} → ${o.consequence}`), `推荐：${p.recommend ?? ""}（${p.why ?? ""}）`, ""];
	if (p.background) lines.push(`背景：${p.background}`, "");
	if (p.body) lines.push(p.body, "");
	writeAtomic(reportPath(path), lines.join("\n"));
}

// 已拍板的那一版：拍过的块再登记成要用户定，拒收
export function decidedError(l: Table, block: Block): string | undefined {
	const d = l.decidedBlocks.get(block.hash);
	if (!d) return undefined;
	return `this exact 「要你定」 block was already decided${d.n ? ` as question ${d.n}` : ""} on ${d.ts.slice(0, 10)} (${d.text}). To ask something new, change the 「要你定」 block in the report.`;
}

// ---------- 发件箱 ----------
export const checkLabel = (s: Send) =>
	s.check === "dictated" ? "你口述的原文，不用核对" : s.check === "pass" ? "事实核对：通过" : s.check === "unfixed" ? `事实核对：有 ${s.unfixed ?? 0} 条未改` : "事实核对：没做";

// 放行要绑终稿的哈希：放行后终稿改过，放行作废
export function releaseState(l: Table, n: number, send: Send): "released" | "changed" | "waiting" {
	const r = l.releases.get(n);
	if (!r) return "waiting";
	return readReport(send.path)?.hash === r.hash ? "released" : "changed";
}

// 远端动作里算「外发」（给人看的文字）的：Slack 消息和文件、PR/工单评论、MCP 里的评论和页面。推送、开 PR、改字段由任务规则文件管，不在这里
export const isOutbound = (a: { type?: unknown; target?: unknown }) => {
	const type = String(a.type ?? "");
	if (type === "mcp") return /comment|reply|send|post|message|page|blog/i.test(String(a.target ?? ""));
	return /^slack\.(postMessage|update|completeUploadExternal|scheduleMessage)$|^(pr|issue) (comment|review)$/.test(type);
};

// 外发回执对账：这个任务（主会话的不限任务）里放行了、还没发的那件就算它；一件都没有就是没放行就发了
export function matchRelease(l: Table, line: string | undefined): number | undefined {
	for (const [n, { line: at, send }] of l.sends) {
		if (l.sent.has(n) || (line && at !== line)) continue;
		if (releaseState(l, n, send) === "released") return n;
	}
	return undefined;
}

// 这个任务有整类预先放行的类别（定时简报这类）：它发出的外发不当成没放行
export const classReleased = (l: Table, line: string) => [...l.classReleases.keys()].some(k => k.startsWith(`${line}\0`));

// ---------- 程序在会话里报的一行：新登记的汇报（标未核对）、核对结果、没放行就发出的外发 ----------
export interface Notice { key: string; hash: string; row: string; model: string; urgent?: boolean }
export function dueNotices(l: Table): Notice[] {
	const out: Notice[] = [];
	const from = l.noticeFrom;
	if (!from) return out;
	const report = (task: string, item: string | undefined, title: string, path: string | undefined, at: string | undefined, review: Review | undefined) => {
		if (!path || !at || at < from) return;
		const key = `report:${task}/${item ?? ""}`;
		const reviewed = review && review.at >= at ? review : undefined;
		const hash = `${path}\0${reviewed?.at ?? ""}`;
		const before = l.notified.get(key);
		if (before === hash) return;
		const what = `${task}${item ? ` / ${item}` : ""}`;
		const firstTime = !before || !before.startsWith(`${path}\0`);
		const row = firstTime
			? `📄 ${what} 的汇报：${title} · ${reviewed ? (reviewed.verdict === "pass" ? "核对通过" : "核对没过") : "未核对"} · ${reportPath(path)}`
			: `📄 ${what} 的汇报核对结果：${reviewed?.verdict === "pass" ? "通过" : "没过"}（${reviewed?.by ?? "?"}）`;
		const model = `[REPORT · task ${what} · ${reviewed ? `review ${reviewed.verdict}` : "unchecked"}] The program showed the operator the line above; the report itself is not pasted here (${reportPath(path)}). Do not paste, rewrite or summarise it. Add at most one line of your own starting with 「主会话：」 if it conflicts with a recorded decision or affects other tasks.`;
		out.push({ key, hash, row, model });
	};
	for (const t of l.tasks.values()) {
		report(t.name, undefined, t.title || t.name, t.report, t.reportAt, t.review);
		for (const i of l.items.get(t.name)?.values() ?? []) report(t.name, i.id, i.title, i.report, i.reportAt, i.review);
	}
	for (const ev of l.unreleased) {
		const key = `unreleased:${ev.ts}`;
		if (l.notified.has(key)) continue;
		out.push({
			key,
			hash: "",
			urgent: true,
			row: `⚠ 有一条外发没经你放行就发出去了：${String(ev.line ?? "主会话")} · ${String(ev.type)} → ${String(ev.target ?? "")}${ev.link ? ` · ${String(ev.link)}` : ""}`,
			model: `[UNRELEASED SEND · task ${String(ev.line ?? "main")}] An outbound message went out with no matching release in the outbox (${String(ev.type)} → ${String(ev.target ?? "")}, by ${String(ev.by ?? "?")}). Tell the operator in this reply what was sent and by whom; do not delete or edit it unless they say so.`,
		});
	}
	return out;
}

// ---------- 给卡片、面板、看板的统一列表 ----------
export type Check = "未核对" | "核对通过" | "核对没过" | "核对后改过";
export interface Pending {
	key: string; // 面板里选中它用：#编号 或 任务/事项
	kind: "decide" | "do" | "send";
	n?: number;
	task: string;
	item?: string;
	title: string; // 块里的问题；没有块时退回登记的文字，并标 missing
	path?: string;
	recommend?: string;
	options: AskOption[];
	check: Check;
	staleBody: boolean; // 块换了新问题、正文还是拍板那一版
	missing?: string; // 没有能解析的块：原因
	send?: Send;
	release?: "released" | "changed" | "waiting";
	opened: string;
}

function checkOf(review: Review | undefined, path: string | undefined): Check {
	if (!review) return "未核对";
	if (review.verdict === "fail") return "核对没过";
	if (review.reportHash && path && readReport(path)?.hash !== review.reportHash) return "核对后改过";
	return "核对通过";
}

function fromBlock(l: Table, base: Omit<Pending, "title" | "options" | "staleBody">, fallback: string): Pending {
	const { block, error } = blockOf(base.path);
	const last = base.path ? l.decidedBodies.get(base.path) : undefined;
	return {
		...base,
		title: block?.question ?? fallback,
		options: block?.options ?? [],
		...(block?.recommend ? { recommend: block.recommend } : {}),
		staleBody: !!block && !!last && last.blockHash !== block.hash && last.bodyHash === block.bodyHash,
		...(error ? { missing: error } : {}),
	};
}

export function pendingList(l: Table): Pending[] {
	const out: Pending[] = [];
	const linked = new Set<string>();
	for (const a of [...l.asks.values()].sort((x, y) => x.n - y.n)) {
		if (a.item) linked.add(`${a.line}/${a.item}`);
		const item = a.item ? l.items.get(a.line)?.get(a.item) : undefined;
		const base = {
			key: `#${a.n}`,
			kind: a.send ? ("send" as const) : ("decide" as const),
			n: a.n,
			task: a.line,
			...(a.item ? { item: a.item } : {}),
			...(a.report ? { path: a.report } : {}),
			check: a.send ? ("未核对" as Check) : checkOf(item?.review, a.report),
			opened: a.opened,
			...(a.send ? { send: a.send, release: releaseState(l, a.n, a.send) } : {}),
		};
		if (!a.report) out.push({ ...base, title: a.text, options: a.options ?? [], ...(a.recommend ? { recommend: a.recommend } : {}), staleBody: false });
		else out.push(fromBlock(l, base, a.text));
	}
	for (const [task, byTask] of l.items) {
		for (const i of byTask.values()) {
			if (linked.has(`${task}/${i.id}`) || !waitsOnOperator(l, i)) continue;
			const p = fromBlock(l, { key: `${task}/${i.id}`, kind: "do", task, item: i.id, ...(i.report ? { path: i.report } : {}), check: checkOf(i.review, i.report), opened: i.updated }, i.title);
			out.push(p.options.length ? { ...p, kind: "decide" } : p); // 事项汇报里是「要你定」块：在面板里直接拍板
		}
	}
	return out;
}

// 记成「等你」、还没被用户答掉的事项（答掉以后要事项自己再更新一次才算重新等你）
export function waitsOnOperator(l: Table, i: Item): boolean {
	if (isDone(i.status) || stateOf(i.status, i.state) !== "等你") return false;
	const answered = l.answered.get(`${i.line}/${i.id}`);
	return !answered || Date.parse(answered) <= Date.parse(i.updated);
}

