// 后台任务：直连会话交给常驻服务（sources/runner.ts）后，有事时在后台续上这个会话跑一轮，跑完就退出。
// 交给后台：在直连会话里 /任务 后台，写一份登记；什么时候叫醒、花费上限、同一时刻跑几个，都由程序决定，不靠规则。
// 这里只放纯数据：登记的读写、该不该叫醒、今天花了多少。起进程、收协议帧在 sources/runner.ts。
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { HOME } from "./paths";
import { type Ev, type Table, writeAtomic } from "./table";

export interface Registration {
	task: string;
	session: string; // 会话文件的完整路径：omp --resume 认它。空串：还没有会话，下一次叫醒时新开一个并直连这个任务
	cwd: string; // 会话的工作目录：交给后台时的那个；新开的用登记时的，迁过来的用配置的 background.cwd
	start?: boolean; // 新任务：第一次叫醒的原因是「任务开始」
	from?: string; // 迁过来的：原来负责它的子代理名
	since: string;
	lastWake?: string; // 上次叫醒的开始时间：这之后到的决定和消息才算新的
	chased?: Record<string, string>; // 事项 → 已为哪个催办日期叫醒过，同一日期只叫醒一次
	failures?: number; // 连续几次没能把叫醒消息送进去
	retryAt?: string; // 送不进去后，这个时间之前不再试
	inflight?: string; // 正在跑的一轮的开始时间：常驻服务中途重启后据此知道上一轮结果不明
	wakeClaims?: string[]; // 正在跑的一轮叫醒时等着领取的决定（claimKey）：一轮结束后还没被领走的算「没领取」
	unclaimed?: string[]; // 叫醒过了、会话也正常让出，决定却还在等领取：不再自动重叫，健康文件报出，直到它被处理或重新登记
	rollbacks?: Record<string, number>; // 决定（claimKey）→ 提交到一半被收回等待的次数，到 3 次不再自动叫
}

export interface BackgroundConfig {
	cwd: string; // 原来由调度会话子代理负责的任务迁到后台会话时，新会话的工作目录
	daily_usd: number; // 一天（本地日期）已结算的后台花费到了这个数就不再开新轮；在跑的轮次结束才入账，可能超出，不是硬预算
	max_running: number; // 同一时刻最多跑几个后台轮次
}
export const BACKGROUND_DEFAULTS: BackgroundConfig = { cwd: homedir(), daily_usd: 30, max_running: 2 };

export const BACKGROUND_DIR = (home = HOME) => join(home, "state", "background");
const regFile = (task: string, home = HOME) => join(BACKGROUND_DIR(home), `${encodeURIComponent(task)}.json`);
const COSTS = (home = HOME) => join(BACKGROUND_DIR(home), "cost.jsonl");

// omp 会话文件名是 <时间>_<会话 id>.jsonl；omp session lease 按会话 id 查
export const sessionIdOf = (file: string) => basename(file, ".jsonl").replace(/^.*_/, "");

export function readRegistrations(home = HOME): Registration[] {
	const dir = BACKGROUND_DIR(home);
	if (!existsSync(dir)) return [];
	const out: Registration[] = [];
	for (const name of readdirSync(dir).filter(n => n.endsWith(".json")).sort()) {
		try {
			const r: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
			if (r && typeof r === "object" && "task" in r && "session" in r && "cwd" in r && typeof r.task === "string" && typeof r.session === "string" && typeof r.cwd === "string") out.push(r as Registration);
		} catch {} // 写到一半或手改坏了：跳过，不拖垮别的登记
	}
	return out;
}
export function registrationOf(task: string, home = HOME): Registration | undefined {
	return readRegistrations(home).find(r => r.task === task);
}
export function writeRegistration(r: Registration, home = HOME): void {
	mkdirSync(BACKGROUND_DIR(home), { recursive: true });
	writeAtomic(regFile(r.task, home), `${JSON.stringify(r)}\n`);
}
export function removeRegistration(task: string, home = HOME): void {
	rmSync(regFile(task, home), { force: true });
}

// 后台叫醒消息的开头：只说「有事」，不带决定正文。会话里的 owner 扩展认这个开头，在 before_agent_start 领取等待中的决定
export const WAKE_MARKER = "[调度台] 后台叫醒";
export const isWakeMessage = (text: string): boolean => text.trimStart().startsWith(WAKE_MARKER);
// owner 送进会话的决定：消息里行首是 [desk:<尝试号>]，凭它在会话记录里认出送没送进去
export const deskTag = (attempt: string): string => `[desk:${attempt}]`;

// 新式决定（带 dispatch）：status 是 waiting/submitting/queued/running/unresolved/failed，由 owner 会话领取并送进去
export const isDispatched = (u: Ev): boolean => typeof u.dispatch === "string";
export const waitingEntries = (l: Table, task: string): Ev[] => (l.undelivered.get(task) ?? []).filter(u => isDispatched(u) && u.status === "waiting");
// 等待领取的一条的身份：键加登记时间，重新登记的同键决定算新的
export const claimKey = (u: Ev): string => `${String(u.key ?? "")}@${u.ts}`;

const localDay = (ms: number) => new Date(ms).toLocaleDateString("sv-SE");

// 叫醒的原因：上次叫醒之后用户答了它的提问（决定还没送达这个会话）、到了要马上看的外部消息（私信、@你、分拣判了叫醒的）、
// 等别人的事项到了催办日期（同一日期只叫一次）。没有原因就不叫醒
export interface Wake {
	reasons: string[];
	chased: Record<string, string>; // 叫醒后写回登记
	claims: string[]; // 这次叫醒等着领取的新式决定（claimKey）
}
export const MAX_ROLLBACKS = 3;
export function wakeReasons(l: Table, r: Registration, now = Date.now()): Wake {
	const after = r.lastWake ?? r.since;
	const reasons: string[] = [];
	if (r.start) reasons.push("任务刚登记，开始推进（目标和完成判据在任务卡里）");
	// 迁过来的任务第一次叫醒：还没核销的决定都算，接管之前答的也在里面
	const pending = !!r.from && !r.lastWake;
	// 新式决定：等领取的，不论上次叫醒是什么时候都叫（正文不进叫醒消息，由会话开头领取）；叫醒过却没被领走的不重叫
	const skip = new Set(r.unclaimed);
	const claims = waitingEntries(l, r.task).map(claimKey).filter(c => !skip.has(c) && (r.rollbacks?.[c] ?? 0) < MAX_ROLLBACKS);
	if (claims.length) reasons.push(`用户有 ${claims.length} 条决定等你领取（本会话开头按领取说明收下；正文不在这条消息里）`);
	for (const d of l.undelivered.get(r.task) ?? []) if (!isDispatched(d) && d.status !== "received" && (pending || d.ts > after)) reasons.push(`用户的决定 ${String(d.label ?? d.key ?? "")}：${String(d.answer ?? "").slice(0, 200)}`);
	for (const ev of l.actions) {
		if (ev.kind !== "inbox" || ev.line !== r.task || !(ev.wake || ev.urgent) || ev.ts <= after) continue;
		reasons.push(`要马上看的外部消息：${String(ev.who ?? "?")} @ ${String(ev.where ?? "")}${ev.link ? ` ${String(ev.link)}` : ""}（已记进任务卡）`);
	}
	const today = localDay(now);
	const chased = { ...r.chased };
	for (const i of l.items.get(r.task)?.values() ?? []) {
		if (i.state !== "等别人" || !i.chase || i.chase > today || chased[i.id] === i.chase) continue;
		reasons.push(`事项 ${i.id}（${i.title}）到了催办日期 ${i.chase}`);
		chased[i.id] = i.chase;
	}
	return { reasons, chased, claims };
}

// 后台轮次的花费账：每轮一行，按本地日期加总
export function recordCost(task: string, usd: number, home = HOME, now = Date.now()): void {
	mkdirSync(BACKGROUND_DIR(home), { recursive: true });
	appendFileSync(COSTS(home), `${JSON.stringify({ at: new Date(now).toISOString(), day: localDay(now), task, usd })}\n`);
}
export function spentToday(home = HOME, now = Date.now()): number {
	const path = COSTS(home);
	if (!existsSync(path)) return 0;
	const today = localDay(now);
	let sum = 0;
	for (const line of readFileSync(path, "utf8").split("\n")) {
		try {
			const c: unknown = line && JSON.parse(line);
			if (c && typeof c === "object" && "day" in c && "usd" in c && c.day === today && typeof c.usd === "number") sum += c.usd;
		} catch {}
	}
	return sum;
}

export function backgroundConfig(raw: unknown): BackgroundConfig {
	const b = raw && typeof raw === "object" ? raw : {};
	const get = (k: keyof BackgroundConfig): unknown => (k in b ? Reflect.get(b, k) : undefined);
	const num = (k: "daily_usd" | "max_running") => {
		const v = get(k);
		return typeof v === "number" && v >= 0 ? v : BACKGROUND_DEFAULTS[k];
	};
	const cwd = get("cwd");
	return {
		cwd: typeof cwd === "string" && cwd.trim() ? cwd.trim().replace(/^~(?=\/|$)/, homedir()) : BACKGROUND_DEFAULTS.cwd,
		daily_usd: num("daily_usd"),
		max_running: Math.max(1, Math.floor(num("max_running"))),
	};
}

// 后台接管原来由子代理负责的任务：第一次运行时记下那一刻和当时由子代理负责的任务（有负责 agent 名、没直连、没交给后台）。
// 只有这份名单里的任务会被接管，接管一个划掉一个；之后用户 /任务 off 放下的任务不在名单里，不会被后台捡走。
// 那一刻之前的外部消息不叫醒；还没核销的决定不受这个时间限制（见 wakeReasons）
export interface Cutover { at: string; tasks: string[] }
export function cutover(candidates: () => string[], home = HOME, now = Date.now()): Cutover {
	const path = join(BACKGROUND_DIR(home), "cutover.json");
	if (!existsSync(path)) {
		const c = { at: new Date(now).toISOString(), tasks: candidates() };
		writeCutover(c, home);
		return c;
	}
	// 文件坏了不按现在的任务重建（会把之后放下的任务也算进去）：当作名单已空
	return readCutover(home) ?? { at: new Date(now).toISOString(), tasks: [] };
}
export function readCutover(home = HOME): Cutover | undefined {
	try {
		const c = JSON.parse(readFileSync(join(BACKGROUND_DIR(home), "cutover.json"), "utf8")) as Cutover;
		return typeof c?.at === "string" && Array.isArray(c.tasks) ? c : undefined;
	} catch {
		return undefined;
	}
}
// 这个任务的消息由常驻服务负责叫醒：交给了后台，或在等着接管的名单里
export const backgroundOwned = (task: string, home = HOME): boolean => !!registrationOf(task, home) || !!readCutover(home)?.tasks.includes(task);
export function writeCutover(c: Cutover, home = HOME): void {
	mkdirSync(BACKGROUND_DIR(home), { recursive: true });
	writeAtomic(join(BACKGROUND_DIR(home), "cutover.json"), `${JSON.stringify(c)}\n`);
}

// 原来负责这个任务的子代理的会话记录：omp 把子代理会话存在 <会话目录>/<主会话>/<子代理>.jsonl。找最新的那份（路径和最后修改时间）：
// 交接时给新会话当参考，最近还在变说明它可能还活着
export function ownerTranscript(agent: string, root = process.env.DISPATCH_DESK_SESSIONS ?? join(homedir(), ".omp", "agent", "sessions")): { path: string; at: number } | undefined {
	if (!/^[\w-]+$/.test(agent) || !existsSync(root)) return undefined;
	let best: { path: string; at: number } | undefined;
	for (const project of readdirSync(root)) {
		let mains: string[];
		try {
			mains = readdirSync(join(root, project));
		} catch {
			continue;
		}
		for (const main of mains) {
			const path = join(root, project, main, `${agent}.jsonl`);
			try {
				const at = statSync(path).mtimeMs;
				if (!best || at > best.at) best = { path, at };
			} catch {}
		}
	}
	return best;
}

// 会话记录里有没有这次尝试的消息：整份记录里找 [desk:<尝试号>]（用户消息、自定义消息都算；宁可多认，多认只会变成「不明」，不会重发）。
// hint：已知的会话文件路径；会话 id 查不到文件时，只有 hint 指明的路径本身不存在才算「确实没落盘」，否则是 unknown
export type Evidence = "found" | "absent" | "unknown";
export function sessionFileOf(sid: string, hint?: string, root = process.env.DISPATCH_DESK_SESSIONS ?? join(homedir(), ".omp", "agent", "sessions")): string | undefined {
	if (hint && basename(hint, ".jsonl") === basename(sid, ".jsonl") && existsSync(hint)) return hint;
	if (!/^[\w.-]+$/.test(sid) || !existsSync(root)) return undefined;
	for (const project of readdirSync(root)) {
		const path = join(root, project, `${basename(sid, ".jsonl")}.jsonl`);
		if (existsSync(path)) return path;
	}
	return undefined;
}
export function attemptEvidence(sid: string, attempt: string, hint?: string, root?: string): Evidence {
	const path = sessionFileOf(sid, hint, root);
	if (!path) return "unknown";
	try {
		return readFileSync(path, "utf8").includes(deskTag(attempt)) ? "found" : "absent";
	} catch {
		return "unknown";
	}
}
