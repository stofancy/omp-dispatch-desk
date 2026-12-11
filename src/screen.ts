// 屏幕上给用户看的东西，和主会话自己看不到的子代理状态：
// - 每条回复上方的标头（heads.ts 出文字，这里记住哪条回复画哪一行）；
// - 输入框上方的固定区：等用户的事每件一行（Alt+J 开批示台看全文）、在跑的负责 agent、久未交回的负责 agent、接收程序的故障、插件已更新待重启；
// - 子代理写好了却被 omp 压着的交回：由这里送达并叫醒主会话（agents.ts）；
// - 久未交回的子代理：只提示用户并标在固定区（跑了多久、最近一步），不送进会话、不起模型回合；
// - 哪些任务正在被审查：写给负责 agent 那一侧，审查出结论前先不把结果发出去。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Step, dueHandbacks, lastStep } from "./agents";
import { type DirectHeartbeat, activeDirectSessions } from "./binding";
import { type Trigger, headLabel, headLine, reportWhat, rowFor, tailTriggers } from "./heads";
import { type Fault, faults, readHealth } from "./health";
import { HEADS, HELD, PLUGIN_ROOT, WATCH_PLAN } from "./paths";
import { settings } from "./rules";
import { sources } from "./setup";
import { pendingCards } from "./panel";
import { parseReportHead, pendingList } from "./pending";
import { type Table, liveWatch, logError, openItems, openTasks, readTable, writeAtomic } from "./table";
import type { Monitoring } from "./views";
import { type FgToken, type UiTheme, clipAnsi, clipHead, fillSurface, padAnsi, renderMdLines, resolveTheme, visibleWidth, wrapText } from "./tui";
import { observed, watchPlan } from "./watch";
import { planWatching, readPrStatus } from "./prs";

const WIDGET_KEY = "dispatch-desk";
const HELD_GRACE_MS = 15_000; // 子代理写完交回后这么久 omp 还没送，就由程序送
const HEADS_KEPT = 400;
const STAMP_EVERY_MS = 60_000;

// 调度主会话固定区的「直连中」一行：在线总数放前缀，优先保住尽量多任务的「任务名（状态）」，剩余宽度再放最近一步。
// 窄屏（如 52 列）下绝不让单个长任务名或长步骤挤掉在线总数
export function formatDirectLine(sessions: DirectHeartbeat[], cols: number): string {
	if (!sessions.length) return "";
	const budget = Math.max(20, Math.floor(cols) - 1);
	const prefix = sessions.length > 1 ? `🔗 直连中（${sessions.length}）：` : "🔗 直连中：";
	const rem = Math.max(4, budget - visibleWidth(prefix));
	const stateOf = (d: DirectHeartbeat) => (d.busy ? "运行中" : "空闲");
	const baseOf = (d: DirectHeartbeat) => `${d.task}（${stateOf(d)}）`;
	const fullOf = (d: DirectHeartbeat) => `${d.task}（${d.busy && d.step ? `运行中 · ${d.step}` : stateOf(d)}）`;
	const top = sessions.slice(0, 3);
	const more = sessions.length > 3 ? "…" : "";

	// 1) 空间充裕：完整显示前 3 个任务（含最近一步）
	const fullJoined = `${top.map(fullOf).join("；")}${more}`;
	if (visibleWidth(fullJoined) <= rem) return `${prefix}${fullJoined}`;

	// 2) 单个直连任务：先保任务名与状态，剩余空间给最近一步
	if (sessions.length === 1) {
		const d = sessions[0];
		const suffix = `（${stateOf(d)}）`;
		if (d.busy && d.step) {
			const head = `${d.task}（运行中 · `;
			const stepRoom = rem - visibleWidth(head) - visibleWidth("）");
			if (stepRoom >= 4) return `${prefix}${head}${clipAnsi(d.step, stepRoom)}）`;
		}
		if (visibleWidth(baseOf(d)) <= rem) return `${prefix}${baseOf(d)}`;
		const nameRoom = Math.max(2, rem - visibleWidth(suffix));
		return clipAnsi(`${prefix}${clipAnsi(d.task, nameRoom)}${suffix}`, budget);
	}

	// 3) 多个直连任务：优先保住前 3 个任务的「任务名（状态）」，有余量再补第一个运行中任务的步骤
	const baseJoined = `${top.map(baseOf).join("；")}${more}`;
	if (visibleWidth(baseJoined) <= rem) {
		const extra = rem - visibleWidth(baseJoined);
		const stepIdx = extra >= 8 ? top.findIndex(d => d.busy && d.step) : -1;
		if (stepIdx >= 0) {
			const d = top[stepIdx];
			const stepRoom = extra - visibleWidth(" · ");
			const parts = top.map((it, i) => (i === stepIdx ? `${it.task}（运行中 · ${clipAnsi(d.step!, stepRoom)}）` : baseOf(it)));
			return `${prefix}${parts.join("；")}${more}`;
		}
		return `${prefix}${baseJoined}`;
	}

	// 4) 更窄屏：逐个装入「任务名（状态）」，至少保住第一项的任务名+状态，其余用 … 提示还有并行直连（总数在前缀）
	const shown: string[] = [];
	let used = 0;
	for (let i = 0; i < top.length; i++) {
		const d = top[i];
		const sep = i > 0 ? "；" : "";
		const needMore = i < sessions.length - 1 ? "…" : "";
		const cand = baseOf(d);
		const nextW = used + visibleWidth(sep) + visibleWidth(cand);
		if (nextW + visibleWidth(needMore) <= rem) {
			shown.push(cand);
			used = nextW;
			continue;
		}
		if (i === 0) {
			const suffix = `（${stateOf(d)}）`;
			const nameRoom = Math.max(2, rem - visibleWidth(suffix) - visibleWidth(needMore));
			shown.push(`${clipAnsi(d.task, nameRoom)}${suffix}`);
		}
		break;
	}
	const tailEllipsis = shown.length < sessions.length ? "…" : "";
	return clipAnsi(`${prefix}${shown.join("；")}${tailEllipsis}`, budget);
}

// 插件自己的代码和自带的规则算一个指纹（测试文件不算）。进程启动时记下；之后对不上，就是磁盘上的插件已经更新、这个进程还在跑旧的
export function codeStamp(root = PLUGIN_ROOT): string {
	const hash = createHash("sha1");
	for (const dir of ["src", "prompts"]) {
		let names: string[] = [];
		try {
			names = readdirSync(join(root, dir))
				.filter((n: string) => /\.(ts|md)$/.test(n) && !n.endsWith(".test.ts"))
				.sort();
		} catch {}
		for (const n of names) {
			hash.update(`${dir}/${n}\0`);
			try {
				hash.update(readFileSync(join(root, dir, n)));
			} catch {}
		}
	}
	return hash.digest("hex");
}
const LOADED = codeStamp();


interface Job { id: string; type?: string; agentId?: string; startTime?: number }
interface Rows { render(width: number): string[] }
interface Ui {
	notify?(message: string, level: "info" | "warning" | "error"): void;
	setWidget?(key: string, content: string[] | ((tui?: unknown, theme?: unknown) => Rows) | undefined, options?: { placement: "aboveEditor" | "belowEditor" }): void;
	rerenderMessage?(timestamp: number): void;
}
interface Message { customType: string; content: string; display: boolean; attribution: "agent" }
export interface ScreenDeps {
	on(): boolean; // 这个主会话开着调度器模式
	session(): string | undefined;
	sessionDir(): string | undefined; // 主会话的子代理会话文件所在目录
	userTurn(): boolean; // 这一轮是用户发话引起的
	send(message: Message): void; // 给主会话送一条消息并叫醒它：只用于被 omp 压着的交回
	directSessions?(): DirectHeartbeat[]; // 在线直连会话（只读展示用，默认从心跳文件读取）
}

const cols = () => process.stdout.columns ?? 100;
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));
const span = (min: number) => (min < 60 ? `${min} 分钟` : `${Math.floor(min / 60)} 小时${min % 60 ? ` ${min % 60} 分` : ""}`);

// ---------- 汇报卡片：四边闭合的圆角框 + 实心底色 ----------
export const REPORT_FOLD = 5; // 折叠时正文显示的行数；只多出一行时不折
// 卡片的每一行都铺满 max 列的底色，左右竖框贯穿全部正文行：长汇报滚到哪一行都看得出还在卡片里
function reportCard(content: string, shownText: string, expanded: boolean, max: number, theme: UiTheme): string[] {
	const user = shownText.split("\n");
	const head = parseReportHead(user[0]) ?? { what: reportWhat(content) ?? "", title: user[0], updated: false, path: "" };
	const gist = user.slice(1).map(l => (l.startsWith("  ") ? l.slice(2) : l)).join("\n");
	const inner = max - 4;
	if (inner < 8) return [`汇报 · ${head.what}`, head.title, ...gist.split("\n")].filter(Boolean).flatMap(l => wrapText(l, Math.max(1, max))).map(l => clipAnsi(l, max, ""));
	const box = theme.symbols.box;
	const edge = (t: string) => theme.fg(head.updated ? "warning" : "border", t);
	const surface = (row: string) => fillSurface(theme, "customMessageBg", row, max);
	const framed = (body: string) => surface(`${edge(box.vertical)} ${padAnsi(body, inner)} ${edge(box.vertical)}`);
	// 上下边：╭─ 文字 ───╮。文字放不下就截断，至少留一格横线
	const border = (left: string, right: string, text: string) => {
		if (!text) return surface(edge(`${left}${box.horizontal.repeat(max - 2)}${right}`));
		const fill = Math.max(1, max - 5 - visibleWidth(text));
		return surface(`${edge(`${left}${box.horizontal}`)} ${text} ${edge(`${box.horizontal.repeat(fill)}${right}`)}`);
	};
	const out: string[] = [];

	const tag = head.updated ? " [已更新]" : "";
	const label = clipAnsi(`汇报${head.what ? ` · ${head.what}` : ""}${head.source ? ` · 来自 ${head.source}` : ""}`, max - 6 - visibleWidth(tag));
	out.push(border(box.topLeft, box.topRight, `${theme.bold(theme.fg("customMessageLabel", label))}${tag ? theme.bold(theme.fg("warning", tag)) : ""}`));

	const body = renderMdLines(gist, inner, theme);
	const titled = !!head.title && head.title !== head.what;
	if (titled) {
		const rows = wrapText(head.title, inner);
		for (const t of rows.length > 2 ? [rows[0], clipAnsi(`${rows[1]}…`, inner)] : rows) out.push(framed(theme.bold(t)));
		if (body.length) out.push(surface(`${edge(box.teeRight)}${theme.fg("borderMuted", box.horizontal.repeat(max - 2))}${edge(box.teeLeft)}`));
	}

	const foldable = body.length > REPORT_FOLD + 1;
	const folded = foldable && !expanded;
	for (const l of folded ? body.slice(0, REPORT_FOLD) : body) out.push(framed(l));

	// 底边：折叠时写还有几行和展开键，展开的长汇报写明结束的是哪一份，路径放在最后（截开头、留文件名）
	const room = max - 6;
	const path = (used: number) => {
		const left = room - used - 3;
		return head.path && left >= 8 ? ` · ${theme.fg("dim", clipHead(head.path, left))}` : "";
	};
	let foot: string;
	if (folded) {
		const more = `▸ 还有 ${body.length - REPORT_FOLD} 行`;
		const core = `${more} · 按 Ctrl+O 展开`;
		foot = visibleWidth(core) > room ? theme.fg("accent", clipAnsi(core, room)) : `${theme.fg("accent", more)} · 按 ${theme.bold(theme.fg("accent", "Ctrl+O"))} 展开${path(visibleWidth(core))}`;
	} else if (foldable) {
		const tail = " · 按 Ctrl+O 折叠";
		const what = head.what ? ` · ${clipAnsi(head.what, Math.max(4, room - visibleWidth(tail) - 8 - 14))}` : "";
		const core = `汇报结束${what}${tail}`;
		foot = visibleWidth(core) > room ? theme.fg("muted", clipAnsi(core, room)) : `${theme.fg("muted", "汇报结束")}${theme.fg("customMessageLabel", what)} · 按 ${theme.bold(theme.fg("accent", "Ctrl+O"))} 折叠${path(visibleWidth(core))}`;
	} else foot = head.path ? theme.fg("dim", clipHead(head.path, room)) : "";
	out.push(border(box.bottomLeft, box.bottomRight, foot));
	return out;
}

// ---------- 外部消息、代送的交回、久未交回：一行事件条 ----------
const BAR_TONE: Record<string, FgToken> = { "dispatch-desk-inbox": "warning", "dispatch-desk-handback": "borderAccent", "dispatch-desk-stall": "error" };
// 左边一条语义色粗条 + 摘要 + 右边暗色的展开提示；展开后原文每行带一条连续的细竖线，和别的输出分得开
function eventBar(customType: string, summary: string, content: string, expanded: boolean, max: number, theme: UiTheme): string[] {
	const tone = BAR_TONE[customType] ?? "border";
	const room = Math.max(1, max - 2);
	const hint = ` · Ctrl+O ${expanded ? "折叠" : "展开"}`;
	const withHint = room >= 30;
	const lines = summary.split("\n").map((r, i) => {
		const tail = i === 0 && withHint ? hint : "";
		return clipAnsi(`${theme.fg(tone, "▎")} ${clipAnsi(r, room - visibleWidth(tail))}${tail ? theme.fg("dim", tail) : ""}`, max, "");
	});
	if (!expanded) return lines;
	const rail = `${theme.fg("borderMuted", "│")}  `;
	for (const raw of content.split("\n")) for (const piece of wrapText(raw.replace(/\t/g, "  "), Math.max(1, max - 3))) lines.push(clipAnsi(`${rail}${theme.fg("muted", piece)}`, max, ""));
	return lines;
}

// 插件自己送进会话的消息在屏幕上怎么画。omp 把自己的 theme 作为第三个参数传进来（深浅主题跟着走）；没传就用兜底色。
// omp 的界面组件只要求有 render(宽度)，这里不依赖它的组件库
export function messageRow(message: { customType?: string; content?: unknown }, options?: { expanded?: boolean }, rawTheme?: unknown) {
	const content = typeof message.content === "string" ? message.content : "";
	const type = message.customType ?? "";
	const row = rowFor(readTable(), type, content) ?? content.split("\n")[0];
	const report = type === "dispatch-desk-report";
	return {
		render(max: number): string[] {
			const theme = resolveTheme(rawTheme);
			const width = Math.max(1, Math.floor(max));
			return report ? reportCard(content, row, !!options?.expanded, width, theme) : eventBar(type, row, content, !!options?.expanded, width, theme);
		},
		// 汇报卡片不算紧凑块：和下面的工具日志、主会话发言之间留一行空
		isTranscriptBlockCompact: () => (report ? false : !options?.expanded),
	};
}

// 子代理是哪个任务的负责 agent；不是返回 undefined
function taskOfJob(l: Table, agent: string): string | undefined {
	return openTasks(l).find(t => t.agent === agent)?.name;
}

export function createScreen(deps: ScreenDeps) {
	// ---------- 回复上方的标头 ----------
	let turn: { startedAt: number; triggers: Map<number, Trigger[]>; out: Set<string>; head?: number } | undefined;
	const heads = new Map<number, { label: string; index: number }>(); // 回复的时间戳 → 标头和它画在第几块上
	let headsFor: string | undefined;

	const headsFile = () => (deps.session() ? join(HEADS, `${deps.session()}.json`) : undefined);
	const loadHeads = () => {
		if (headsFor === deps.session()) return;
		headsFor = deps.session();
		heads.clear();
		const file = headsFile();
		if (!file || !existsSync(file)) return;
		try {
			for (const [ts, h] of Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, { label: string; index: number }>)) heads.set(Number(ts), h);
		} catch {
			// 读不了就当没有：旧回复不画标头
		}
	};
	const saveHeads = () => {
		const file = headsFile();
		if (!file) return;
		mkdirSync(HEADS, { recursive: true });
		writeAtomic(file, JSON.stringify(Object.fromEntries([...heads].slice(-HEADS_KEPT))));
	};
	const label = () => (turn ? headLabel(readTable(), deps.userTurn(), [...turn.triggers.values()].flat(), [...turn.out]) : "");

	// omp 画每一块回复文字时来问：要不要在上面加一行。只给这一轮的第一块文字加；以前画过的照原样画
	const render = ({ message, contentIndex, text }: { message: { timestamp?: number }; contentIndex: number; text: string }): string | undefined => {
		if (!deps.on() || typeof message?.timestamp !== "number") return undefined;
		loadHeads();
		let head = heads.get(message.timestamp);
		if (!head) {
			if (!turn || turn.head !== undefined || message.timestamp < turn.startedAt) return undefined;
			head = { label: label(), index: contentIndex };
			turn.head = message.timestamp;
			heads.set(message.timestamp, head);
		}
		return head.index === contentIndex ? `${headLine(head.label, cols(), visibleWidth)}\n\n${text}` : undefined;
	};

	// ---------- 接收程序的故障、没人盯的盯办项 ----------
	let resumedAt = Date.now();
	let lastTick = Date.now();
	const told = new Set<string>(); // 已经随一条回复告诉过用户的故障
	let current: Fault[] = []; // 现在显示给用户、写给模型的故障
	let offered = new Set<string>(); // 最近一次写给模型时标成「新出现」的：它回了话才算告诉过

	// ---------- 久未交回：提示用户、标在固定区，不叫醒主会话 ----------
	const nextStall = new Map<string, number>(); // 任务的这一次运行 → 下一次到多少分钟提醒
	let stalled = new Set<string>(); // 现在算久未交回的运行（每拍重算）：固定区单独标出
	const heldSent = new Map<string, number>(); // 子代理 → 程序替它送达的最近一条交回是什么时候写的

	// ---------- 插件已更新待重启、正在被审查的任务 ----------
	let stale = false;
	let stampAt = 0;

	let shown = "";
	const widget = (ui: Ui, jobs: Job[]) => {
		const l = readTable();
		const tail: Array<{ tone: FgToken; text?: string; direct?: DirectHeartbeat[] }> = [];
		const busy: string[] = [];
		const slow: string[] = [];
		for (const j of jobs) {
			const late = stalled.has(runKey(j));
			const row = describe(l, j, late);
			if (row) (late ? slow : busy).push(row);
		}
		if (busy.length) tail.push({ tone: "muted", text: `🏃 在跑：${busy.join("；")}` });
		const directList = deps.directSessions?.() ?? activeDirectSessions();
		if (directList.length) tail.push({ tone: "accent", direct: directList });
		for (const row of slow.slice(0, 3)) tail.push({ tone: "warning", text: `⏱ 久未交回：${row}` });
		if (slow.length > 3) tail.push({ tone: "warning", text: `… 另有 ${slow.length - 3} 个` });
		if (current.length) tail.push({ tone: "warning", text: `⚠️ 告警：${current.map(f => f.text).join("；")}` });
		if (stale) tail.push({ tone: "accent", text: "🔄 插件已更新：重启会话（omp -c）后生效" });
		const groups = pendingList(l);
		const next = JSON.stringify([groups, tail]);
		if (next === shown) return;
		shown = next;
		if (!groups.length && !tail.length) return ui.setWidget?.(WIDGET_KEY, undefined, { placement: "aboveEditor" });
		// 画成行对象：按实际宽度排，不受字符串数组 10 行的限制；omp 把自己的 theme 作为第二个参数传给工厂函数
		ui.setWidget?.(
			WIDGET_KEY,
			(_ui?: unknown, rawTheme?: unknown) => ({
				render: (w: number) => {
					const theme = resolveTheme(rawTheme);
					return [
						...pendingCards(groups, w, theme),
						...tail.map(t => theme.fg(t.tone, t.direct ? formatDirectLine(t.direct, w) : clipAnsi(t.text ?? "", Math.max(20, w - 1)))),
					];
				},
			}),
			{ placement: "aboveEditor" },
		);
	};

	const stepOf = (agent: string): Step | undefined => {
		const dir = deps.sessionDir();
		return dir ? lastStep(join(dir, `${agent}.jsonl`)) : undefined;
	};
	const runKey = (j: Job) => `${j.id}:${j.startTime}`;
	// 最近一步，给人看的一句；late（久未交回）时带上这一步已经多久
	const doingOf = (step: Step | undefined, late: boolean, now = Date.now()): string => {
		if (!step) return "";
		const since = late ? `（${span(minutes(now - step.since))}前${step.ended ? "" : "开始"}）` : "";
		if (step.ended) return `已写完交回${since}，它后台还有活在跑`;
		return step.what ? (late ? `最近一步「${step.what}」${since}` : step.what) : "";
	};
	// 一个在跑的子代理，给人看的一句：哪个任务、跑了多久、在做什么。不是任务的负责 agent 或审查者的不说
	function describe(l: Table, j: Job, late = false): string | undefined {
		const agent = j.agentId ?? j.id;
		const task = j.type === "task" && !agent.includes(".") ? taskOfJob(l, agent) : undefined;
		if (!task) return undefined;
		const ran = j.startTime ? `${late ? "已跑 " : ""}${span(minutes(Date.now() - j.startTime))}` : "";
		return [task, ran, doingOf(stepOf(agent), late)].filter(Boolean).join(" · ");
	}

	return {
		render,
		// 一轮开始（用户发话或被叫醒）
		turnStart() {
			turn = { startedAt: Date.now(), triggers: new Map(), out: new Set() };
		},
		// 每次请求前：看这一轮是被什么叫醒的
		context(messages: unknown[]) {
			if (!turn) return;
			for (const t of tailTriggers(messages)) turn.triggers.set(t.at, t.triggers);
		},
		// 主会话这一轮把活交给了某个子代理
		handedTo(agent: string) {
			turn?.out.add(agent);
		},
		// 一轮结束：这一轮里后来才发生的交出也要算进标头，变了就重画
		turnEnd(ui: Ui | undefined) {
			if (turn?.head !== undefined) {
				const head = heads.get(turn.head);
				const final = label();
				if (head && head.label !== final) {
					head.label = final;
					ui?.rerenderMessage?.(turn.head);
				}
				try {
					saveHeads();
				} catch (err) {
					logError("heads", err);
				}
			}
			turn = undefined;
		},
		// 主会话给用户回了一条：现在的故障算是告诉过了
		replied() {
			for (const key of offered) told.add(key);
			offered = new Set();
		},
		// 给任务表摘要用：哪些接收程序坏了、每个任务有几项没人盯
		monitoring(): Monitoring {
			offered = new Set(current.filter(f => !told.has(f.key)).map(f => f.key));
			const src = sources();
			return { faults: current.map(f => ({ text: f.text, fresh: offered.has(f.key) })), unobserved: watch => watch.filter(w => !observed(w, src)).length };
		},
		// 登记盯办项时告诉模型：哪些有程序在读，哪些没有
		coverage(entries: string[]): string {
			const src = sources();
			const blind = entries.filter(w => !observed(w, src));
			if (!blind.length) return "";
			return ` NOT observed by any source: ${blind.map(w => `"${w}"`).join(", ")}. Nobody will be told when these change; they only help route messages that arrive through other watched places. Sources read Slack message, thread, channel and DM links${src.slack ? "" : " (Slack is not configured on this machine)"}, Feishu chat and message links${src.feishu ? "" : " (Feishu is not configured on this machine)"}, GitHub PR links${src.ado ? `, and Azure DevOps PR links in ${src.ado}` : ""}. For anything else, set a chase date on an item and have the owner check it.`;
		},
		// 给任务表摘要用：在跑的子代理，带已跑多久和在做什么
		running(jobs: Job[]): string[] {
			const l = readTable();
			return jobs.map(j => {
				const agent = j.agentId ?? j.id;
				const task = j.type === "task" ? taskOfJob(l, agent.split(".")[0]) : undefined;
				const ran = j.startTime ? `running ${minutes(Date.now() - j.startTime)} min` : "";
				const step = j.type === "task" ? stepOf(agent) : undefined;
				const doing = step?.ended ? "finished its turn, still has background work" : step?.what ? `last step "${step.what}" since ${minutes(Date.now() - step.since)} min ago` : "";
				return `${j.id}${[task, ran, doing].some(Boolean) ? ` (${[task, ran, doing].filter(Boolean).join(", ")})` : ""}`;
			});
		},
		// 把未完成任务登记的、读得到的盯办项写给接收程序；再附上任务的名字、标题、目标和没做完的事项，接收程序分拣消息时据此判断归不归某个任务
		writePlan() {
			try {
				const l = readTable();
				const open = openTasks(l);
				const items = openItems(l).sort((a, b) => b.updated.localeCompare(a.updated)); // 最近动过的在前
				const tasks = open.map(t => ({ name: t.name, title: t.title, goal: t.goal, items: items.filter(i => i.line === t.name).slice(0, 6).map(i => i.title) }));
				const live = open.map(t => ({ name: t.name, watch: liveWatch(l, t.name, t.watch) }));
				const plan = { ...watchPlan(planWatching(l, live, readPrStatus()), sources()), tasks }; // 挂着没合并的 PR 任务关了也照样轮询
				mkdirSync(join(WATCH_PLAN, ".."), { recursive: true });
				writeAtomic(WATCH_PLAN, JSON.stringify(plan, null, 1));
			} catch (err) {
				logError("watch plan", err);
			}
		},
		// 每 5 秒一次
		tick(ui: Ui, jobs: Job[]) {
			const now = Date.now();
			if (now - lastTick > 60_000) resumedAt = now; // 机器休眠过：刚醒来的一个周期内不判故障
			lastTick = now;
			// 刚从休眠醒来的宽限期只挡新出现的故障：已经告诉过用户的照旧显示，也不会在宽限期过后当成新的再报一遍
			const health = readHealth();
			const real = faults(health, now, Number.NEGATIVE_INFINITY);
			const settled = new Set(faults(health, now, resumedAt).map(f => f.key));
			for (const key of told) if (!real.some(f => f.key === key)) told.delete(key);
			current = real.filter(f => settled.has(f.key) || told.has(f.key));

			const l = readTable();
			const session = deps.session();
			// 被 omp 压着的交回
			if (session) {
				for (const h of dueHandbacks(join(HELD, session), now, HELD_GRACE_MS)) {
					const task = taskOfJob(l, h.agent);
					heldSent.set(h.agent, h.at);
					deps.send({
						customType: "dispatch-desk-handback",
						content: `[HELD HAND-BACK · from agent://${h.agent}${task ? ` (task ${task})` : ""} · written ${new Date(h.at).toLocaleTimeString("sv-SE").slice(0, 5)}] omp has not delivered this hand-back: the agent finished its turn but still has a background job or helper running, and omp reports an agent only when it is fully idle. Treat the text below as its hand-back now. omp may deliver the same or a later result when the agent goes idle; do not act on a duplicate twice.\n${h.text}`,
						display: true,
						attribution: "agent",
					});
				}
			}
			// 久未交回：到点提示用户一次（之后每次间隔翻倍），固定区一直标着它跑了多久、最近一步是什么。
			// 只动屏幕：不往会话里送消息，不起模型回合；要不要去催由用户定（Alt+A 进 Agent Hub 直接跟它说）
			const every = settings().stall_minutes;
			const live = new Set<string>();
			const late = new Set<string>();
			for (const j of jobs) {
				const agent = j.agentId ?? j.id;
				const task = j.type === "task" && !agent.includes(".") && j.startTime ? taskOfJob(l, agent) : undefined;
				if (!task || !j.startTime) continue;
				const key = runKey(j);
				live.add(key);
				const ran = minutes(now - j.startTime);
				if (every <= 0 || ran < every) continue;
				const step = stepOf(agent);
				// 它这一轮已经写完、那条交回程序也送达了：主会话手里有东西可处理，不算久未交回
				if (step?.ended && (heldSent.get(agent) ?? 0) >= step.since) continue;
				late.add(key);
				const due = nextStall.get(key) ?? every;
				if (ran < due) continue;
				nextStall.set(key, due * 2);
				const doing = doingOf(step, true, now);
				ui.notify?.(`⏱ ${task} 的负责 agent（${agent}）已跑 ${span(ran)}没交回${doing ? `：${doing}` : ""}。Alt+A 可以直接看它、催它`, "warning");
			}
			stalled = late;
			for (const key of nextStall.keys()) if (!live.has(key)) nextStall.delete(key);
			for (const agent of heldSent.keys()) if (!jobs.some(j => (j.agentId ?? j.id) === agent)) heldSent.delete(agent);

			if (now - stampAt >= STAMP_EVERY_MS) {
				stampAt = now;
				stale = codeStamp() !== LOADED;
			}
			widget(ui, jobs);
		},
		// 关掉调度器模式、换了会话：把固定区撤掉
		clear(ui: Ui) {
			shown = "";
			ui.setWidget?.(WIDGET_KEY, undefined);
		},
	};
}
