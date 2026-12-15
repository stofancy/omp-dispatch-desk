// 发件箱：终稿冻结、发到哪、程序代发、发送许可。
// Slack 和 GitHub 由程序在用户放行后直接发出（这一版、这个目标、只发一次）；只有 MCP 够得着的地方（Jira、Confluence、Azure DevOps）
// 放行后给一张一次性发送许可，闸门只放行正文和冻结副本一致、目标对得上的那一次调用。
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { HOME } from "./paths";

// 和接收程序（sources/config.ts）同一种凭据引用：文件路径，JSON 文件再给键名
interface Secret { file: string; json_key?: string }
function readSecret(s: Secret): string {
	const raw = readFileSync(s.file.startsWith("~/") ? join(homedir(), s.file.slice(2)) : s.file, "utf8");
	if (!s.json_key) return raw.trim();
	const value: unknown = JSON.parse(raw)[s.json_key];
	if (typeof value !== "string" || !value.trim()) throw new Error(`${s.file} has no string ${s.json_key}`);
	return value.trim();
}
const field = (o: unknown, key: string): unknown => (o && typeof o === "object" && key in o ? Reflect.get(o, key) : undefined);

export type Target =
	| { kind: "slack"; channel?: string; user?: string; thread?: string; label: string }
	| { kind: "github"; repo: string; number: number; reply?: number; label: string }
	| { kind: "permit"; id: string; label: string };

const SLACK_LINK = /^https?:\/\/[\w.-]+\.slack\.com\/archives\/([A-Z0-9]+)(?:\/p(\d{16}))?/i;
const GITHUB_LINK = /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)(?:[/?]\S*?)?(?:#discussion_r(\d+))?$/i;

// to 能是：Slack 消息、thread 或频道链接，频道/私信 id（C…/D…/G…），用户 id（U…/W…，发私信）；
// GitHub PR 或 issue 链接（带 #discussion_r<id> 就回复那条评审评论）；其余（Jira 工单号、页面、Azure DevOps 链接）走发送许可
export function parseTarget(raw: string): Target {
	const to = raw.trim();
	const slack = SLACK_LINK.exec(to);
	if (slack) {
		const thread = /[?&]thread_ts=(\d+\.\d+)/.exec(to)?.[1] ?? (slack[2] ? `${slack[2].slice(0, 10)}.${slack[2].slice(10)}` : undefined);
		return { kind: "slack", channel: slack[1].toUpperCase(), ...(thread ? { thread } : {}), label: to.replace(/[?#].*$/, "") };
	}
	if (/^[CDG][A-Z0-9]{8,}$/.test(to)) return { kind: "slack", channel: to, label: to };
	if (/^[UW][A-Z0-9]{8,}$/.test(to)) return { kind: "slack", user: to, label: to };
	const gh = GITHUB_LINK.exec(to);
	if (gh) return { kind: "github", repo: gh[1], number: Number(gh[2]), ...(gh[3] ? { reply: Number(gh[3]) } : {}), label: to.replace(/#(?!discussion_r).*$/, "") };
	if (/^https?:\/\//i.test(to)) return { kind: "permit", id: to.replace(/[?#].*$/, "").replace(/\/+$/, ""), label: to };
	if (!to) throw new Error("to is empty");
	return { kind: "permit", id: to, label: to };
}

// 终稿冻结成任务目录下按编号存的副本：放行和发出的都是这一份，登记后改原文件不影响它
export function outboxFile(task: string, n: number): string {
	return join("lines", task.replace(/[\\/:*?"<>|\s]+/g, "_"), "outbox", `${n}.md`);
}
export function freeze(task: string, n: number, text: string, home = HOME): string {
	const rel = outboxFile(task, n);
	const abs = join(home, rel);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, text);
	return rel;
}

// 发送出错分两种：对方明确拒了（没发出去，可以改了再登记）；结果未知（网络断、超时、对方 5xx、回复读不懂：可能已经发出去了，不能建议重发）
export class SendError extends Error {
	constructor(
		message: string,
		readonly unknown: boolean,
	) {
		super(message);
	}
}

export interface Sent {
	type: string; // 和回执记账同一套类型：slack.postMessage、slack.update、pr comment、pr review reply
	target: string;
	link: string;
}

// ---------- Slack ----------
interface SlackConf { domain?: string; user_token?: Secret }
const slackApi = () => process.env.DISPATCH_DESK_SLACK_API ?? "https://slack.com/api";

async function slackCall(token: string, method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
	let res: Response;
	try {
		res = await fetch(`${slackApi()}/${method}`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(30_000),
		});
	} catch (err) {
		throw new SendError(`Slack ${method}: ${String((err as Error)?.message ?? err)}`, true);
	}
	let out: unknown;
	try {
		out = await res.json();
	} catch {
		throw new SendError(`Slack ${method}: HTTP ${res.status}, unreadable reply`, true);
	}
	if (field(out, "ok") === true && out && typeof out === "object") return Object.fromEntries(Object.entries(out));
	// Slack 明确回了 ok:false 和错误码：没发出去
	if (typeof field(out, "error") === "string") throw new SendError(`Slack ${method}: ${String(field(out, "error"))}`, false);
	throw new SendError(`Slack ${method}: HTTP ${res.status}`, res.status >= 500 || res.status === 429);
}

export async function sendSlack(t: Extract<Target, { kind: "slack" }>, text: string, slack: SlackConf | undefined, replaces?: string): Promise<Sent> {
	if (!slack?.user_token) throw new Error("config.json has no slack.user_token; the program cannot send to Slack");
	const token = readSecret(slack.user_token);
	const link = (channel: string, ts: string, thread?: string) =>
		`https://${slack.domain ?? "app"}.slack.com/archives/${channel}/p${ts.replace(".", "")}${thread && thread !== ts ? `?thread_ts=${thread}` : ""}`;
	if (replaces) {
		const old = parseTarget(replaces);
		if (old.kind !== "slack" || !old.channel || !old.thread) throw new Error(`replaces must be a Slack message link, got ${replaces}`);
		const ts = SLACK_LINK.exec(replaces)?.[2];
		if (!ts) throw new Error(`replaces must point at one message: ${replaces}`);
		const msgTs = `${ts.slice(0, 10)}.${ts.slice(10)}`;
		await slackCall(token, "chat.update", { channel: old.channel, ts: msgTs, text });
		return { type: "slack.update", target: old.channel, link: link(old.channel, msgTs, old.thread) };
	}
	let channel = t.channel;
	if (!channel && t.user) {
		const opened = await slackCall(token, "conversations.open", { users: t.user });
		channel = String(field(opened.channel, "id") ?? "");
		if (!channel) throw new Error(`Slack conversations.open returned no channel for ${t.user}`);
	}
	const out = await slackCall(token, "chat.postMessage", { channel, text, ...(t.thread ? { thread_ts: t.thread } : {}) });
	const ts = String(out.ts ?? "");
	return { type: "slack.postMessage", target: String(out.channel ?? channel), link: ts ? link(String(out.channel ?? channel), ts, t.thread) : "" };
}

// ---------- GitHub：用本机 gh 的登录身份 ----------
export function sendGithub(t: Extract<Target, { kind: "github" }>, file: string): Sent {
	const path = t.reply ? `repos/${t.repo}/pulls/${t.number}/comments/${t.reply}/replies` : `repos/${t.repo}/issues/${t.number}/comments`;
	const gh = process.env.DISPATCH_DESK_GH ?? "gh";
	const r = spawnSync(gh, ["api", "-X", "POST", path, "-F", `body=@${file}`], { encoding: "utf8", timeout: 60_000 });
	if (r.status !== 0) {
		const err = (r.stderr || r.stdout || String(r.error ?? r.signal ?? r.status)).trim();
		// GitHub 回了 4xx（gh 打印 "HTTP 4xx"）：明确没发；其余（超时、网络、5xx）结果未知
		throw new SendError(`gh api ${path}: ${err.slice(0, 300)}`, !/\bHTTP 4\d\d\b/.test(err));
	}
	let url = "";
	try {
		url = String(field(JSON.parse(r.stdout), "html_url") ?? "");
	} catch {}
	return { type: t.reply ? "pr review reply" : "pr comment", target: `${t.repo}#${t.number}`, link: url };
}

// ---------- 发送许可：只给 MCP 够得着的地方 ----------
const norm = (s: string) => s.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();

function strings(v: unknown, out: string[] = []): string[] {
	if (typeof v === "string") {
		out.push(v);
		// write xd://mcp__… 的 content 是一段 JSON：拆开再找
		if (/^\s*[{[]/.test(v))
			try {
				strings(JSON.parse(v), out);
			} catch {}
	} else if (Array.isArray(v)) for (const x of v) strings(x, out);
	else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
	return out;
}

export interface Permit { n: number; line: string; id: string; text: string }

// 目标标识在 MCP 参数里的样子：工单号原样；链接本身，或链接路径里的数字段（Confluence 页面 id、Azure DevOps PR 号）和工单号段（/browse/CNP-1）
const idForms = (id: string): string[] => {
	const forms = [id.toLowerCase()];
	if (/^https?:\/\//i.test(id)) for (const seg of new URL(id).pathname.split("/")) if (/^\d+$|^[a-z][a-z0-9]+-\d+$/i.test(seg)) forms.push(seg.toLowerCase());
	return forms;
};

// 这次 MCP 调用用得上哪张许可：参数里有一段正文和冻结副本逐字一致（只忽略行尾空白和首尾空行），
// 且正文以外有一个参数的值就是目标标识（正文里提到工单号不算：不然发到别的工单也能过）
export function permitFor(permits: Permit[], input: unknown): Permit | undefined {
	const all = strings(input);
	return permits.find(p => {
		const body = norm(p.text);
		if (!all.some(s => norm(s) === body)) return false;
		const forms = idForms(p.id);
		return all.some(s => norm(s) !== body && forms.includes(s.trim().replace(/\/+$/, "").replace(/[?#].*$/, "").toLowerCase()));
	});
}

