// 待定对象：要用户定或动手的事 = 一份汇报文件，开头带「要你定」块。卡片、面板、看板只从这个块读，任务表里不另存问题文字。
// 三种：拍板（要你定：问题 + 选项 + 推荐）、动手（要你做：做什么 + 在哪 + 不做会怎样）、发件（发件箱：终稿 + 发到哪 + 事实核对，用户放行才发）。
// 拍板和发件都登记成提问（有编号，「N 选项」就能答）；动手是记成「等你」的事项。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { HOME } from "./paths";
import { type Ask, type AskOption, type Item, type Review, type Send, type Table, isDone, stateOf, writeAtomic } from "./table";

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
	const opaque = opaqueRefs(block);
	if (opaque.length) return { error: `the 「${head}」 block uses ${opaque.map(c => `「${c}」`).join(", ")}. ${OPAQUE_HINT}` };
	const body = [...lines.slice(0, start), ...lines.slice(end)].join("\n");
	const base = { question, options, hash: sha(block), bodyHash: sha(body) };
	if (head === "要你做") {
		const gaps = [!fields.在哪 && "「在哪：」 (a link or place)", !fields.不做会怎样 && "「不做会怎样：」"].filter(Boolean);
		if (gaps.length) return { error: `「要你做」 block missing ${gaps.join(" and ")}` };
		return { kind: "do", ...base, where: fields.在哪, ifNot: fields.不做会怎样 };
	}
	// 推荐：「推荐：选项」+「理由：…」，或「推荐：选项（理由）」；也可以在选项前打 ★。
	// 推荐整行本身就是一个选项（选项名带括号）时不拆
	const named = fields.推荐?.trim();
	const rec = named && !options.some(o => o.option === named) ? /^(.+?)\s*[（(]([^（）()]+)[）)]\s*$/.exec(named) : null;
	const recommend = (rec?.[1] ?? named ?? starred)?.trim();
	const why = (fields.理由 ?? rec?.[2])?.trim();
	const gaps: string[] = [];
	if (options.length < 2) gaps.push("at least two option lines 「- 选项 → 后果」");
	if (!recommend) gaps.push("「推荐：选项（理由）」");
	else if (options.length >= 2 && !options.some(o => o.option === recommend)) gaps.push(`推荐 must be one of the options (${options.map(o => o.option).join(" / ")})`);
	if (!why) gaps.push("a reason for the recommendation");
	if (gaps.length) return { error: `「要你定」 block missing ${gaps.join("; ")}` };
	return { kind: "decide", ...base, recommend, why };
}

// 「要你定」块和提问字段要不看正文也读得懂：不许用只在正文里定义的代号（M1、H2、T5、A3 这类字母加数字）、
// 也不许指向正文（见正文、见下文、§3）。工单号（CNP-1359）、PR 号（#32、!77710）不算代号
const CODE = /(?<![A-Za-z0-9_\-#!/.])[A-Z]{1,2}\d{1,3}(?![A-Za-z0-9_\-])/g;
const POINTER = /见正文|见下文|见上文|见后文|详见正文|§\s*\d|\bsee (?:below|above|the body)\b/i;
export function opaqueRefs(text: string): string[] {
	const out = new Set<string>(text.match(CODE) ?? []);
	const p = POINTER.exec(text);
	if (p) out.add(p[0]);
	return [...out];
}
export const OPAQUE_HINT = "The operator reads the question, options and recommendation without the report body, so they must not use codes or section references defined elsewhere. Write out what each code means in plain words.";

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

// 主会话用字段登记的提问：程序替它生成汇报文件（lines/<任务>/asks/<编号>.md），每次覆盖写（登记被拒后同一编号再登记，不会读到旧的）。
// 负责 agent 自己写的汇报用 report 传，不放这里
export function askFile(task: string, n: number): string {
	return join("lines", task.replace(/[\\/:*?"<>|\s]+/g, "_"), "asks", `${n}.md`);
}
export function writeAskFile(path: string, p: { text: string; background?: string; options: AskOption[]; recommend?: string; why?: string; body?: string }): void {
	const lines = [`要你定：${p.text}`, ...p.options.map(o => `- ${o.option} → ${o.consequence}`), `推荐：${p.recommend ?? ""}`, `理由：${p.why ?? ""}`, ""];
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

// 拍板记下拍的是哪一版：「要你定」块的哈希和正文哈希；发件箱的「放行」记终稿哈希，「整类放行」记类别
export function decisionVersion(ask: Ask, answer: string): Record<string, string> {
	const out: Record<string, string> = {};
	if (ask.report) {
		const { block } = blockOf(ask.report);
		if (block) Object.assign(out, { report: ask.report, block_hash: block.hash, body_hash: block.bodyHash });
	}
	const word = answer.trim();
	// 只认整词：「不放行」「不同意」都不算放行
	if (ask.send && (word === "放行" || word === "发" || (word === "整类放行" && ask.send.class))) {
		// 放行绑登记时的终稿哈希，不重读磁盘：登记后文件被改成别的稿，releaseState 会读出「放行后终稿改过」，不会给没看过的那版盖章
		out.release_hash = ask.send.hash;
		if (word === "整类放行" && ask.send.class) Object.assign(out, { release_class: ask.send.class, release_to: ask.send.to });
	}
	return out;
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
	// MCP 写命令里给人看的文字：评论、回复、消息、Confluence 页面和博客、wiki 页、PR 讨论和评审
	if (type === "mcp") return /comment|reply|send|post|message|page|blog|confluence|wiki|thread_write|review_write/i.test(String(a.target ?? ""));
	return /^slack\.(postMessage|update|completeUploadExternal|scheduleMessage)$|^(pr|issue) (comment|review)$/.test(type);
};

// 发送目标的标识，统一写成可比的键，只认标识不认普通词：
// slack:<频道>（线程再加 slack:<频道>@<ts>）、jira:<键>、page:<页面 ID>、pr:<仓库>#<号>（ADO 和 GitHub 的 PR、issue 同一种写法）
const slackTs = (p: string) => `${p.slice(0, -6)}.${p.slice(-6)}`;
export function idsOf(s: string): Set<string> {
	const out = new Set<string>();
	for (const m of s.matchAll(/https?:\/\/[^\s"'<>)]+/g)) {
		const u = m[0];
		const slack = /\/archives\/([CDG][A-Z0-9]{6,})(?:\/p(\d{10,}))?/.exec(u);
		if (slack) {
			out.add(`slack:${slack[1]}`);
			const thread = /[?&]thread_ts=([\d.]+)/.exec(u)?.[1] ?? (slack[2] ? slackTs(slack[2]) : undefined);
			if (thread) out.add(`slack:${slack[1]}@${thread}`);
		}
		const page = /\/pages\/(\d+)/.exec(u);
		if (page) out.add(`page:${page[1]}`);
		const pr = /\/_git\/([^/?#]+)\/pullrequest\/(\d+)/i.exec(u) ?? /github\.com\/[^/]+\/([^/?#]+)\/(?:pull|issues)\/(\d+)/i.exec(u);
		if (pr) out.add(`pr:${decodeURIComponent(pr[1]).toLowerCase()}#${pr[2]}`);
	}
	const bare = s.replace(/https?:\/\/[^\s"'<>)]+/g, " ");
	for (const m of bare.matchAll(/(?<![A-Za-z0-9])[CDG](?=[A-Z0-9]*\d)[A-Z0-9]{6,}(?![A-Za-z0-9])/g)) out.add(`slack:${m[0]}`);
	for (const m of s.matchAll(/(?<![A-Za-z0-9-])[A-Z][A-Z0-9]+-\d+(?![\d-])/g)) out.add(`jira:${m[0]}`);
	return out;
}

// 回执这边的标识：只取对方系统成功后回给我们的标识，不解析命令文字（bash 的传参写法没有边界）。
// 工具输出里的 JSON 逐层找标识字段，跳过正文字段：Slack 的 channel / ts / thread_ts / permalink，GitHub 的 html_url，
// Jira、Confluence、ADO 返回的 self / url / href / webui 链接和 Jira 键。gh 的回执目标本身就是返回的链接
const LINK_KEYS = /^(html_url|url|self|href|webui|tinyui|permalink|link)$/i;
// 只看回复的顶层和 data 层（MCP 常把结果包在 data 里），不往下钻：正文、Jira 的 fields（parent、issuelinks）、历史消息都在更深处
function topIds(v: unknown, out: Set<string>) {
	if (!v || typeof v !== "object" || Array.isArray(v)) return;
	const root = v as Record<string, unknown>;
	for (const o of [root, root.data].filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x))) {
		// Slack：channel、ts 在顶层；线程回复的 thread_ts 在 message 里（只取这一个字段，message.text 不看）
		const channel = typeof o.channel === "string" ? o.channel : undefined;
		const thread = typeof o.thread_ts === "string" ? o.thread_ts : (o.message as { thread_ts?: unknown } | undefined)?.thread_ts;
		if (channel && /^[CDG][A-Z0-9]{6,}$/.test(channel)) {
			out.add(`slack:${channel}`);
			if (typeof thread === "string") out.add(`slack:${channel}@${thread}`);
		}
		if (typeof o.key === "string" && /^[A-Z][A-Z0-9]+-\d+$/.test(o.key)) out.add(`jira:${o.key}`);
		const links = o._links && typeof o._links === "object" ? (o._links as Record<string, unknown>) : {};
		for (const [k, x] of [...Object.entries(o), ...Object.entries(links)]) {
			const u = typeof x === "string" ? x : typeof (x as { href?: unknown })?.href === "string" ? (x as { href: string }).href : undefined;
			if (u && LINK_KEYS.test(k)) for (const id of idsOf(u.startsWith("/") ? `https://relative${u}` : u)) out.add(id); // Confluence 的 webui 是相对路径
		}
	}
}
export function receiptIds(action: { type?: unknown; target?: unknown; link?: unknown; reply?: unknown }): Set<string> {
	const out = new Set<string>();
	// 目标和链接来自 remote.ts 选定的那一条回复（单条命令调用才有）；reply 是同一条回复的 JSON，不扫整段输出
	for (const id of idsOf(`${String(action.target ?? "")} ${String(action.link ?? "")}`)) out.add(id);
	if (typeof action.reply === "string") {
		try {
			topIds(JSON.parse(action.reply), out);
		} catch {}
	}
	return out;
}

// 登记的目标里写了线程的，要对上线程；只写了频道、工单、页面、PR 的，对上它就算
export function sameTarget(to: string, got: Set<string>): boolean {
	const want = idsOf(to);
	const threads = [...want].filter(id => id.includes("@"));
	if (threads.length) return threads.some(id => got.has(id));
	for (const id of want) if (got.has(id)) return true;
	return false;
}

// 外发回执对账：同一个任务（主会话的算「日常」）里、发到同一处、还没发的那件。
// 放行了 → matched（按目标对上，未核对内容）；对上了一件还没放行（或放行后改过）的 → unreleased（真的抢先发了）；回执没标识或对不上任何一件 → unmatched（要人看一眼，不算没放行）
export type Reconcile = { kind: "matched"; n: number } | { kind: "unreleased"; n: number } | { kind: "class" } | { kind: "unmatched" };
export function reconcile(l: Table, line: string, got: Set<string>): Reconcile {
	// 同任务同目标有不止一件没发的：回执分不出是哪一件，进 ❔；只有唯一候选才记账
	const cands = [...l.sends].filter(([n, { line: at, send }]) => !l.sent.has(n) && at === line && sameTarget(send.to, got));
	if (cands.length > 1) return { kind: "unmatched" };
	if (cands.length === 1) {
		const [n, { send }] = cands[0];
		return releaseState(l, n, send) === "released" ? { kind: "matched", n } : { kind: "unreleased", n };
	}
	if (classReleased(l, line, got)) return { kind: "class" };
	return { kind: "unmatched" };
}
export const matchRelease = (l: Table, line: string, got: Set<string>) => {
	const r = reconcile(l, line, got);
	return r.kind === "matched" ? r.n : undefined;
};

// 整类预先放行（定时简报这类）只管那一类登记的发送目标
export const classReleased = (l: Table, line: string, hay: Set<string>) => [...l.classReleases].some(([k, r]) => k.startsWith(`${line}\0`) && sameTarget(r.to, hay));

// 汇报的结论段原文：跳过标题、空行和开头的「要你定」「要你做」块，取第一段，整段照抄（最多 CONCLUSION_MAX 行，超出的标省略）
const CONCLUSION_MAX = 12;
export function conclusionOf(path: string): string[] {
	const text = readReport(path)?.text;
	if (!text) return [];
	const out: string[] = [];
	let inBlock = false;
	for (const raw of text.split("\n")) {
		const line = raw.trimEnd();
		if (!out.length) {
			if (/^\s*(要你定|要你做)\s*[:：]/.test(line)) inBlock = true;
			if (inBlock) {
				if (!line.trim()) inBlock = false;
				continue;
			}
			if (!line.trim() || /^\s*#/.test(line)) continue;
		}
		if (!line.trim()) break;
		if (out.length === CONCLUSION_MAX) {
			out.push("…（结论段更长，见原文）");
			break;
		}
		out.push(line);
	}
	return out;
}

// ---------- 程序在会话里报的一行：新登记的汇报（标未核对）、核对结果、没放行就发出的外发 ----------
export interface Notice { key: string; hash: string; row: string; model: string; urgent?: boolean }
export function dueNotices(l: Table): Notice[] {
	const out: Notice[] = [];
	const from = l.noticeFrom;
	if (!from) return out;
	const report = (task: string, item: string | undefined, title: string, path: string | undefined, at: string | undefined, review: Review | undefined) => {
		if (!path || !at || at < from) return;
		const key = `report:${task}/${item ?? ""}`;
		const now = readReport(path)?.hash;
		// 审查只算它看过的那一版：审查后重新登记、或审查记下的内容哈希和现在对不上，都当没核对
		const reviewed = review && review.at >= at && (!review.reportHash || review.reportHash === now) ? review : undefined;
		// 这一版 = 登记时间 + 路径 + 内容：重新登记或改了内容都算新的一版，再报一次未核对
		const version = `${at}\0${path}\0${now ?? ""}\0`;
		const hash = `${version}${reviewed?.at ?? ""}`;
		const before = l.notified.get(key);
		if (before === hash) return;
		const what = `${task}${item ? ` / ${item}` : ""}`;
		const firstTime = !before?.startsWith(version) || !reviewed;
		const row = firstTime
			? `📄 ${what} 的汇报：${title} · ${reviewed ? (reviewed.verdict === "pass" ? "核对通过" : "核对没过") : "未核对"} · ${reportPath(path)}`
			: `📄 ${what} 的汇报核对结果：${reviewed?.verdict === "pass" ? "通过" : "没过"}（${reviewed?.by ?? "?"}）`;
		const model = `[REPORT · task ${what} · ${reviewed ? `review ${reviewed.verdict}` : "unchecked"}] The program showed the operator the line above; with the original text of the report's conclusion paragraph (${reportPath(path)}). Add at most one line of your own starting with 「主会话：」 if it conflicts with a recorded decision or affects other tasks.`;
		const gist = firstTime ? conclusionOf(path) : [];
		out.push({ key, hash, row: gist.length ? `${row}\n${gist.map(g => `  ${g}`).join("\n")}` : row, model });
	};
	for (const t of l.tasks.values()) {
		report(t.name, undefined, t.title || t.name, t.report, t.reportAt, t.review);
		for (const i of l.items.get(t.name)?.values() ?? []) report(t.name, i.id, i.title, i.report, i.reportAt, i.review);
	}
	for (const ev of l.unmatched) {
		const key = `unmatched:${ev.ts}`;
		if (l.notified.has(key)) continue;
		out.push({
			key,
			hash: "",
			row: `❔ 一条外发没法自动对账，要你看一眼：${String(ev.line ?? "主会话")} · ${String(ev.type)}${ev.target ? ` → ${String(ev.target)}` : ""}${ev.link ? ` · ${String(ev.link)}` : ""}`,
			model: `[UNMATCHED SEND · task ${String(ev.line ?? "main")}] An outbound message went out whose receipt carries no identifier matching any outbox item (${String(ev.type)} → ${String(ev.target ?? "")}, by ${String(ev.by ?? "?")}). This is not an unreleased send; mention it in one line only if the operator asks what was sent.`,
		});
	}
	for (const ev of l.unreleased) {
		const key = `unreleased:${ev.ts}`;
		if (l.notified.has(key)) continue;
		out.push({
			key,
			hash: "",
			urgent: true,
			row: `⚠ 发件箱 #${String(ev.n ?? "?")} 没等你放行就发出去了：${String(ev.line ?? "主会话")} · ${String(ev.type)} → ${String(ev.target ?? "")}${ev.link ? ` · ${String(ev.link)}` : ""}`,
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
	why?: string; // 推荐的理由
	background?: string; // 登记提问时写的背景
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
		...(block?.why ? { why: block.why } : {}),
		...(block?.kind === "do" ? { why: [block.where && `在哪：${block.where}`, block.ifNot && `不做会怎样：${block.ifNot}`].filter(Boolean).join("\n") } : {}),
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
			...(a.background ? { background: a.background } : {}),
			...(a.send ? { send: a.send, release: releaseState(l, a.n, a.send) } : {}),
		};
		// 发件箱的选项（放行／不发）来自登记，终稿只是正文：不走「要你定」块解析
		if (!a.report || a.send) out.push({ ...base, title: a.text, options: a.options ?? [], ...(a.recommend ? { recommend: a.recommend } : {}), ...(a.why ? { why: a.why } : {}), staleBody: false });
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

