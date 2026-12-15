// 待定对象：要用户定或动手的事 = 一份汇报文件，开头带「要你定」块。卡片、面板、看板只从这个块读，任务表里不另存问题文字。
// 三种：拍板（要你定：问题 + 选项 + 推荐）、动手（要你做：做什么 + 在哪 + 不做会怎样）、发件（发件箱：终稿 + 发到哪 + 事实核对，用户放行才发）。
// 拍板和发件都登记成提问（有编号，「N 选项」就能答）；动手是记成「等你」的事项。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { HOME } from "./paths";
import { waitsOnOperator } from "./derive";
import { readPrStatus } from "./prs";
import { type Ask, type AskOption, type Send, type Table, askItems, writeAtomic } from "./table";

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

// 程序只拒收明确指向正文的词。术语是否解释充分由起草方核对。
const POINTER = /见正文|见下文|见上文|见后文|详见正文|§\s*\d|\bsee (?:below|above|the body)\b/i;
export function opaqueRefs(text: string): string[] {
	const p = POINTER.exec(text);
	return p ? [p[0]] : [];
}
export const OPAQUE_HINT = "Write a decision that can be understood without the report body. Explain codes in place and remove pointers such as 「见正文」.";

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

export function blockOf(path: string | undefined): { block?: Block; error?: string; text?: string; hash?: string } {
	if (!path) return { error: "no report file registered" };
	const r = readReport(path);
	if (!r) return { error: `report file ${path} cannot be read` };
	const b = parseBlock(r.text);
	return "error" in b ? { error: b.error, text: r.text, hash: r.hash } : { block: b, text: r.text, hash: r.hash };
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

// 两个提问说的是不是同一件事：去掉空白和标点后按相邻两字重合度算（中文没有分词，两字片段足够区分）。
// 阈值按 12-13 的真实重复问题定：「先切到修复分支吗」和「先改用修复分支的插件吗」0.75；不同的事在 0.5 以下
export const SAME_QUESTION = 0.7;
const grams = (s: string) => {
	const t = s.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
	const g = new Set<string>();
	for (let i = 0; i + 1 < t.length; i++) g.add(t.slice(i, i + 2));
	return g;
};
export function questionSimilarity(a: string, b: string): number {
	const x = grams(a), y = grams(b);
	if (!x.size || !y.size) return 0;
	let n = 0;
	for (const g of x) if (y.has(g)) n++;
	return n / Math.min(x.size, y.size);
}

// 已拍板的那一版：拍过的块再登记成要用户定，拒收
export function decidedError(l: Table, block: Block): string | undefined {
	const d = l.decidedBlocks.get(block.hash);
	if (!d) return undefined;
	return `this exact 「要你定」 block was already decided${d.n ? ` as question ${d.n}` : ""} on ${d.ts.slice(0, 10)} (${d.text}). To ask something new, change the 「要你定」 block in the report.`;
}

export interface VerifiedVersion { report?: string; blockHash?: string; bodyHash?: string }

// 拍板记下拍的是哪一版：「要你定」块的哈希和正文哈希；发件箱的「放行」记终稿哈希，「整类放行」记类别。
// allowRelease=false 用于批示台自由批复/退回修改输入框，明确隔绝任何隐蔽放行副作用
export function decisionVersion(ask: Ask, answer: string, verified?: VerifiedVersion, opts?: { allowRelease?: boolean }): Record<string, string> {
	const out: Record<string, string> = {};
	if (ask.report) {
		if (verified?.blockHash && verified.bodyHash && (!verified.report || verified.report === ask.report)) {
			Object.assign(out, { report: ask.report, block_hash: verified.blockHash, body_hash: verified.bodyHash });
		} else {
			const { block } = blockOf(ask.report);
			if (block) Object.assign(out, { report: ask.report, block_hash: block.hash, body_hash: block.bodyHash });
		}
	}
	const release = releaseOf(ask, answer, opts);
	if (release && ask.send) {
		// 放行绑登记时的终稿哈希，不重读磁盘：登记后文件被改成别的稿，releaseState 会读出「放行后终稿改过」，不会给没看过的那版盖章
		out.release_hash = ask.send.hash;
		if (release === "class" && ask.send.class) Object.assign(out, { release_class: ask.send.class, release_to: ask.send.to, release_as: ask.send.as });
	}
	return out;
}

// 这句答复放不放行这件发件：只认整词，「不放行」「不同意」都不算；allowRelease=false 的入口（自由批复框、模型记决定）一律不算
export function releaseOf(ask: Ask, answer: string, opts?: { allowRelease?: boolean }): "one" | "class" | undefined {
	if (opts?.allowRelease === false || !ask.send) return undefined;
	const word = answer.trim();
	if (word === "整类放行" && ask.send.class) return "class";
	return word === "放行" || word === "发" ? "one" : undefined;
}

// ---------- 发件箱 ----------
export function releaseState(l: Table, n: number, send: Send): "released" | "changed" | "waiting" {
	const r = l.releases.get(n);
	if (!r) return "waiting";
	return readReport(send.path)?.hash === r.hash ? "released" : "changed";
}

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

// 剥掉汇报开头的「要你定 / 要你做」块和紧跟的空行：面板上方已经把问题、选项、推荐、理由分区画过，正文里不再贴第二遍。
// 找不到块就原样返回
export function stripDecisionBlock(text: string): string {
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
	if (start < 0) return text;
	let end = start + 1;
	while (end < lines.length && lines[end].trim()) end++;
	while (end < lines.length && !lines[end].trim()) end++;
	const before = lines.slice(0, start);
	while (before.length && !before[before.length - 1].trim()) before.pop();
	const after = lines.slice(end);
	return [...before, ...(before.length && after.length ? [""] : []), ...after].join("\n");
}

// ---------- 程序在会话里报的汇报卡片：新登记或内容改过的汇报，带结论段原文 ----------
// 汇报路径给人看的短写法：数据目录下的去掉前缀（lines/PROJ-1/reports/T1.md），家目录下的写 ~/，其余只留最后三段
export function shortReportPath(path: string): string {
	const full = reportPath(path);
	if (full.startsWith(`${HOME}/`)) return full.slice(HOME.length + 1);
	const home = homedir();
	if (home && full.startsWith(`${home}/`)) return `~/${full.slice(home.length + 1)}`;
	const parts = full.split("/").filter(Boolean);
	return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : full;
}

// 卡片首行：一行纯文本里按固定顺序放 任务/事项｜标题｜来自谁｜短路径，screen.ts 画卡片时再拆开；没有渲染器的地方照样读得懂
export interface ReportHead { what: string; title: string; source?: string; updated?: boolean; path: string }
const BAR = "｜";
const field = (s: string) => s.replace(/｜/g, "|").replace(/\s*\n\s*/g, " ").trim();
export function reportHead(h: ReportHead): string {
	return `📄 汇报${h.updated ? " [已更新]" : ""} · ${[field(h.what), field(h.title), ...(h.source ? [`来自 ${field(h.source)}`] : []), field(h.path)].join(BAR)}`;
}
export function parseReportHead(line: string): ReportHead | undefined {
	const m = /^📄 汇报( \[已更新\])? · (.*)$/.exec(line);
	if (m) {
		const parts = m[2].split(BAR);
		if (parts.length < 3) return undefined;
		const from = parts.length >= 4 && parts[parts.length - 2].startsWith("来自 ") ? parts[parts.length - 2].slice(3) : undefined;
		return { what: parts[0], title: parts.slice(1, from !== undefined ? -2 : -1).join(BAR), ...(from ? { source: from } : {}), updated: !!m[1], path: parts[parts.length - 1] };
	}
	// 升级前送进会话的旧写法：📄 任务 的汇报：标题 · 绝对路径
	const old = /^📄 (.+?) 的汇报：(.*) · ([^·]+)$/.exec(line);
	return old ? { what: old[1], title: old[2], updated: false, path: shortReportPath(old[3].trim()) } : undefined;
}

// 送达指纹 = 文件的规范路径 + 内容哈希。登记时间不算在内：同一份内容重新登记不会再送一次
const versionOf = (fullPath: string, fileHash: string) => `${fullPath}\0${fileHash}`;
// notified 里记的一条指的是哪个文件的哪一版；升级前的写法是「登记时间\0路径\0内容哈希\0」
function deliveredVersion(prev: string): { full: string; fileHash: string } | undefined {
	const parts = prev.split("\0");
	if (parts.length === 2) return { full: parts[0], fileHash: parts[1] };
	if (parts.length === 4 && parts[3] === "") return { full: reportPath(parts[1]), fileHash: parts[2] };
	return undefined;
}
// 这一版是否已经送达过：现在的指纹相同，或升级前的指纹指向同一路径同一内容（升级后不重播老汇报）
export function matchesNotified(prev: string | undefined, rawPath: string, fullPath: string, fileHash: string): boolean {
	if (prev === undefined) return false;
	return prev === versionOf(fullPath, fileHash) || prev.endsWith(`\0${rawPath}\0${fileHash}\0`) || prev.endsWith(`\0${fullPath}\0${fileHash}\0`);
}

// row 给用户看（汇报卡片首行加结论段原文）；model 是跟在后面的一行标记，说明这段由程序直贴屏幕、无需专门回复
export interface Notice { key: string; hash: string; row: string; model: string; urgent?: boolean; updated?: boolean; source?: string; path?: string }
export function dueNotices(l: Table): Notice[] {
	const out: Notice[] = [];
	const from = l.noticeFrom;
	if (!from) return out;
	// 按任务去重：同一任务内同时挂在任务和事项上、或换事项重新登记同一份内容只送一次；不同独立任务引用同一共享文件各自交付
	const taskVersion = (task: string, full: string, fileHash: string) => `${task}\0${versionOf(full, fileHash)}`;
	const delivered = new Set<string>();
	for (const [key, prev] of l.notified) {
		if (!key.startsWith("report:")) continue;
		const slash = key.lastIndexOf("/");
		if (slash < 7) continue;
		const task = key.slice(7, slash);
		const v = deliveredVersion(prev);
		if (v) delivered.add(taskVersion(task, v.full, v.fileHash));
	}
	const report = (task: string, item: string | undefined, title: string, path: string | undefined, at: string | undefined, by: string) => {
		if (!path || !at || at < from) return;
		const key = `report:${task}/${item ?? ""}`;
		const full = reportPath(path);
		// 用户屏幕上看到的是结论段：版本按结论段算，只补证据、附件不再上屏。升级前按全文哈希记的照样算送达过
		const gist = conclusionOf(path);
		const raw = readReport(path)?.hash ?? "";
		const fileHash = gist.length ? sha(gist.join("\n")) : raw;
		const hash = versionOf(full, fileHash);
		const scopeHash = taskVersion(task, full, fileHash);
		const prev = l.notified.get(key);
		if (matchesNotified(prev, path, full, fileHash) || matchesNotified(prev, path, full, raw) || delivered.has(scopeHash)) return;
		delivered.add(scopeHash);
		// 这个任务或事项名下送达过别的版本、这次内容确实变了：卡片上标「已更新」
		const before = prev ? deliveredVersion(prev) : undefined;
		const updated = !!before && before.fileHash !== "" && before.fileHash !== fileHash;
		const what = `${task}${item ? ` / ${item}` : ""}`;
		const source = by.trim();
		const short = shortReportPath(path);
		const row = reportHead({ what, title, ...(source ? { source } : {}), updated, path: short });
		const model = `[REPORT · task ${what}] Posted by the program straight to the operator's screen: the conclusion paragraph of ${full}, verbatim${updated ? " (revised version of a report the operator has already seen)" : ""}. Context only, no reply needed.`;
		out.push({ key, hash, row: gist.length ? `${row}\n${gist.map(g => `  ${g}`).join("\n")}` : row, model, ...(updated ? { updated } : {}), ...(source ? { source } : {}), path: short });
	};
	const who = (by: string | undefined) => (by === "main" ? "主会话" : (by ?? ""));
	for (const t of l.tasks.values()) {
		report(t.name, undefined, t.title || t.name, t.report, t.reportAt, t.agent || "");
		for (const i of l.items.get(t.name)?.values() ?? []) report(t.name, i.id, i.title, i.report, i.reportAt, who(i.by) || t.agent || "");
	}
	return out;
}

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
	staleBody: boolean; // 块换了新问题、正文还是拍板那一版
	missing?: string; // 没有能解析的块：原因
	send?: Send;
	release?: "released" | "changed" | "waiting";
	opened: string;
	reportHash?: string; // 构造待定项时读到的汇报全文哈希（空串表示当时不可读）；重绘沿用该快照
	reportText?: string; // 同一次读取到的汇报原文；重绘保持选项和正文属于同一版
	blockHash?: string; // 同一次解析到的「要你定」/「要你做」块哈希
	bodyHash?: string; // 同一次解析到的块外正文哈希
}

function fromBlock(l: Table, base: Omit<Pending, "title" | "options" | "staleBody">, fallback: string): Pending {
	const { block, error, text, hash } = blockOf(base.path);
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
		...(base.path ? { reportHash: hash ?? "", ...(text !== undefined ? { reportText: text } : {}) } : {}),
		...(block ? { blockHash: block.hash, bodyHash: block.bodyHash } : {}),
	};
}

// 同一个任务的排在一起（提问按编号，再是事项按变成等你的时间），任务之间按各自最早那一件的时间排：
// 面板和常驻区照这个顺序，用户看完一个任务再看下一个，不在任务之间来回切
export function pendingList(l: Table): Pending[] {
	const asks: Pending[] = [];
	const linked = new Set<string>();
	for (const a of [...l.asks.values()].sort((x, y) => x.n - y.n)) {
		for (const id of askItems(a)) linked.add(`${a.line}/${id}`);
		const base = {
			key: `#${a.n}`,
			kind: a.send ? ("send" as const) : ("decide" as const),
			n: a.n,
			task: a.line,
			...(a.item ? { item: a.item } : {}),
			...(a.report ? { path: a.report } : {}),
			opened: a.opened,
			...(a.background ? { background: a.background } : {}),
			...(a.send ? { send: a.send, release: releaseState(l, a.n, a.send) } : {}),
		};
		// 发件箱的选项（放行／不发）来自登记，终稿只是正文：不走「要你定」块解析
		if (!a.report || a.send) {
			const r = a.report ? readReport(a.report) : undefined;
			asks.push({
				...base,
				title: a.text,
				options: a.options ?? [],
				...(a.recommend ? { recommend: a.recommend } : {}),
				...(a.why ? { why: a.why } : {}),
				staleBody: false,
				...(a.report ? { reportHash: r?.hash ?? "", ...(r ? { reportText: r.text } : {}) } : {}),
			});
		} else asks.push(fromBlock(l, base, a.text));
	}
	const items: Pending[] = [];
	const prs = readPrStatus();
	for (const [task, byTask] of l.items) {
		for (const i of byTask.values()) {
			if (linked.has(`${task}/${i.id}`) || !waitsOnOperator(l, i, prs)) continue;
			const p = fromBlock(l, { key: `${task}/${i.id}`, kind: "do", task, item: i.id, ...(i.report ? { path: i.report } : {}), opened: i.updated }, i.title);
			items.push(p.options.length ? { ...p, kind: "decide" } : p); // 事项汇报里是「要你定」块：在面板里直接拍板
		}
	}
	const at = (p: Pending) => Date.parse(p.opened) || 0;
	const groups = new Map<string, Pending[]>();
	for (const p of [...asks, ...items.sort((a, b) => at(a) - at(b))]) groups.set(p.task, [...(groups.get(p.task) ?? []), p]);
	const earliest = (group: Pending[]) => Math.min(...group.map(at));
	return [...groups.values()].sort((a, b) => earliest(a) - earliest(b)).flat();
}


