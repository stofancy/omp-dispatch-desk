// 后台任务：直连会话交给常驻服务（sources/runner.ts）后，有事时在后台续上这个会话跑一轮，跑完就退出。
// 交给后台：在直连会话里 /任务 后台，写一份登记；什么时候叫醒、花费上限、同一时刻跑几个，都由程序决定，不靠规则。
// 这里只放纯数据：登记的读写、该不该叫醒、今天花了多少。起进程、收协议帧在 sources/runner.ts。
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { HOME } from "./paths";
import { type Table, writeAtomic } from "./table";

export interface Registration {
	task: string;
	session: string; // 会话文件的完整路径：omp --resume 认它
	cwd: string; // 续上会话时的工作目录：和用户交给后台时同一个
	since: string;
	lastWake?: string; // 上次叫醒的开始时间：这之后到的决定和消息才算新的
	chased?: Record<string, string>; // 事项 → 已为哪个催办日期叫醒过，同一日期只叫醒一次
	failures?: number; // 连续几次没能把叫醒消息送进去
	retryAt?: string; // 送不进去后，这个时间之前不再试
}

export interface BackgroundConfig {
	daily_usd: number; // 一天（本地日期）已结算的后台花费到了这个数就不再开新轮；在跑的轮次结束才入账，可能超出，不是硬预算
	max_running: number; // 同一时刻最多跑几个后台轮次
}
export const BACKGROUND_DEFAULTS: BackgroundConfig = { daily_usd: 30, max_running: 2 };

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

const localDay = (ms: number) => new Date(ms).toLocaleDateString("sv-SE");

// 叫醒的原因：上次叫醒之后用户答了它的提问（决定还没送达这个会话）、到了要马上看的外部消息（私信、@你、分拣判了叫醒的）、
// 等别人的事项到了催办日期（同一日期只叫一次）。没有原因就不叫醒
export interface Wake {
	reasons: string[];
	chased: Record<string, string>; // 叫醒后写回登记
}
export function wakeReasons(l: Table, r: Registration, now = Date.now()): Wake {
	const after = r.lastWake ?? r.since;
	const reasons: string[] = [];
	for (const d of l.undelivered.get(r.task) ?? []) if (d.ts > after) reasons.push(`用户的决定 ${String(d.label ?? d.key ?? "")}：${String(d.answer ?? "").slice(0, 200)}`);
	for (const ev of l.actions) {
		if (ev.kind !== "inbox" || ev.line !== r.task || !ev.urgent || ev.ts <= after) continue;
		reasons.push(`要马上看的外部消息：${String(ev.who ?? "?")} @ ${String(ev.where ?? "")}${ev.link ? ` ${String(ev.link)}` : ""}（已记进任务卡）`);
	}
	const today = localDay(now);
	const chased = { ...r.chased };
	for (const i of l.items.get(r.task)?.values() ?? []) {
		if (i.state !== "等别人" || !i.chase || i.chase > today || chased[i.id] === i.chase) continue;
		reasons.push(`事项 ${i.id}（${i.title}）到了催办日期 ${i.chase}`);
		chased[i.id] = i.chase;
	}
	return { reasons, chased };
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
	const num = (k: keyof BackgroundConfig) => {
		const v: unknown = k in b ? Reflect.get(b, k) : undefined;
		return typeof v === "number" && v >= 0 ? v : BACKGROUND_DEFAULTS[k];
	};
	return { daily_usd: num("daily_usd"), max_running: Math.max(1, Math.floor(num("max_running"))) };
}
