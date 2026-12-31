// PR 没合并，任务不算结束：收集任务挂着的 PR，按 PR 轮询记下的状态（state/pr.json 的 status）和结束那一刻现查的结果，判断还开着没有。
// 挂着 = 任务的 watch、正式产出、事项的 pr / source / 产物里出现的 PR 链接；标了「不归我们」的事项不算（别人在跟）。
// 有意不合的 PR 不豁免：合并或关掉之前，任务记不成完成，也记不成取消、不归我们。
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PR_STATE } from "./paths";
import { readConfig } from "./setup";
import { type Output, type Table, isFinished, stateOf } from "./table";

export interface PrRef { key: string; url: string; kind: "github" | "ado" | "gitea"; repo: string; number: number; org?: string; project?: string; host?: string }
export interface TaskPr extends PrRef { from: string[] } // 在哪儿挂着：事项号、watch、产出
export type PrState = "open" | "merged" | "closed";
// 轮询记下的：现在的状态、最后读到的时间、进入这个状态的时间、PR 最后有动静的时间（GitHub 才有）、是不是用户自己开的
export interface PrStatus { state: PrState; url?: string; seen?: string; since?: string; updated?: string; mine?: boolean }

const GITHUB = /https?:\/\/(?:www\.)?github\.com\/([^/?#\s]+)\/([^/?#\s]+)\/pull\/(\d+)/gi;
// Gitea（及 Forgejo）的 PR 链接是 https://主机/owner/repo/pulls/n；GitHub 是 /pull/，不会混
const GITEA = /https?:\/\/([^/?#\s]+)\/([^/?#\s]+)\/([^/?#\s]+)\/pulls\/(\d+)/gi;
const ADO = /https?:\/\/dev\.azure\.com\/([^/?#\s]+)\/([^/?#\s]+)\/_git\/([^/?#\s]+)\/pullrequest\/(\d+)/gi;

function decode(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

// 键和 pr_poll.py 写 status 用的是同一种：github:owner/repo#n、ado:org/项目/仓库#n，解码后小写
export const githubKey = (repo: string, n: number) => `github:${repo}#${n}`.toLowerCase();
export const giteaKey = (host: string, repo: string, n: number) => `gitea:${host}/${repo}#${n}`.toLowerCase();
export const adoKey = (org: string, project: string, repo: string, n: number) => `ado:${decode(org)}/${decode(project)}/${decode(repo)}#${n}`.toLowerCase();

// 一段文字里的 PR 链接，去重；链接后面紧跟的标点、锚点、另一个链接都不影响
export function prRefs(text: string): PrRef[] {
	const out = new Map<string, PrRef>();
	for (const m of text.matchAll(GITHUB)) {
		const repo = `${m[1]}/${m[2]}`, n = Number(m[3]);
		const key = githubKey(repo, n);
		if (!out.has(key)) out.set(key, { key, url: `https://github.com/${repo}/pull/${n}`, kind: "github", repo, number: n });
	}
	for (const m of text.matchAll(ADO)) {
		const [, org, project, repo] = m, n = Number(m[4]);
		const key = adoKey(org, project, repo, n);
		if (!out.has(key)) out.set(key, { key, url: `https://dev.azure.com/${org}/${project}/_git/${repo}/pullrequest/${n}`, kind: "ado", repo, number: n, org, project });
	}
	for (const m of text.matchAll(GITEA)) {
		const host = m[1].toLowerCase(), repo = `${m[2]}/${m[3]}`, n = Number(m[4]);
		const key = giteaKey(host, repo, n);
		if (!out.has(key)) out.set(key, { key, url: `https://${host}/${repo}/pulls/${n}`, kind: "gitea", repo, number: n, host });
	}
	return [...out.values()];
}

// 任务挂着的 PR。override：这次调用要改的 watch 和产出（同一次调用里撤下的不算、新登记的算）
export function taskPrs(l: Table, name: string, override: { watch?: string[]; outputs?: Output[] } = {}): TaskPr[] {
	const t = l.tasks.get(name);
	const out = new Map<string, TaskPr>();
	const add = (text: string | undefined, from: string) => {
		for (const r of prRefs(text ?? "")) {
			const p = out.get(r.key) ?? { ...r, from: [] };
			if (!p.from.includes(from)) p.from.push(from);
			out.set(r.key, p);
		}
	};
	for (const w of override.watch ?? t?.watch ?? []) add(w, "watch");
	for (const o of override.outputs ?? t?.outputs ?? []) add(o.ref, "产出");
	for (const i of l.items.get(name)?.values() ?? []) {
		if (stateOf(i.status, i.state) === "不归我们") continue;
		for (const s of [i.pr, i.source, ...(i.artifacts ?? [])]) add(s, i.id);
	}
	return [...out.values()];
}

const PR_STATES: readonly string[] = ["open", "merged", "closed"];
const isStatus = (v: unknown): v is PrStatus => !!v && typeof v === "object" && "state" in v && typeof v.state === "string" && PR_STATES.includes(v.state);

// state/pr.json 是 pr_poll.py 写的持久文件：只收形状对的条目
export function readPrStatus(path = PR_STATE): Map<string, PrStatus> {
	const out = new Map<string, PrStatus>();
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return out;
	}
	const status = raw && typeof raw === "object" && "status" in raw ? raw.status : undefined;
	if (status && typeof status === "object") for (const [k, v] of Object.entries(status)) if (isStatus(v)) out.set(k, v);
	return out;
}

export const isFinal = (s?: { state?: string }) => s?.state === "merged" || s?.state === "closed";

export type Lookup = (p: PrRef) => Promise<PrState | undefined>;
const ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798"; // Azure DevOps 的 AAD 资源 ID，固定值
const LIVE_TIMEOUT_MS = 10_000; // 单个 PR 现查的上限
export const LIVE_TOTAL_MS = 15_000; // 一次结束检查里所有现查加起来的上限：并发查，到点没回来的按缓存

const run = (cmd: string, args: string[]) => new Promise<unknown>((resolve, reject) =>
	execFile(cmd, args, { encoding: "utf8", timeout: LIVE_TIMEOUT_MS }, (err, out) => {
		if (err) return reject(err);
		try {
			resolve(JSON.parse(out));
		} catch (e) {
			reject(e);
		}
	}));

// 从环境变量 AZURE_DEVOPS_PAT 或 ~/.env 读 ADO PAT；没有返回 undefined（回退 az rest）。不打印值。
export function readAdoPat(envFile = join(homedir(), ".env")): string | undefined {
	const fromEnv = process.env.AZURE_DEVOPS_PAT?.trim();
	if (fromEnv) return fromEnv;
	try {
		for (const raw of readFileSync(envFile, "utf8").split(/\r?\n/)) {
			let line = raw.trim();
			if (!line || line.startsWith("#")) continue;
			if (line.startsWith("export ")) line = line.slice(7).trim();
			if (!line.startsWith("AZURE_DEVOPS_PAT=")) continue;
			let val = line.slice("AZURE_DEVOPS_PAT=".length).trim();
			if (val.length >= 2 && (val[0] === '"' || val[0] === "'") && val[0] === val[val.length - 1]) val = val.slice(1, -1);
			return val || undefined;
		}
	} catch {}
	return undefined;
}

// 结束那一刻现查一次：轮询的缓存可能晚了几分钟。只认明确的状态；读不到、返回空或不认识的值都返回 undefined，按缓存处理
export const liveState: Lookup = async p => {
	try {
		if (p.kind === "github") {
			const r = await run("gh", ["api", `repos/${p.repo}/pulls/${p.number}`, "--jq", "{state, merged_at}"]);
			if (!r || typeof r !== "object" || !("state" in r)) return undefined;
			if (r.state === "open") return "open";
			if (r.state !== "closed") return undefined;
			return "merged_at" in r && r.merged_at ? "merged" : "closed";
		}
		if (p.kind === "gitea") {
			const cfg = readConfig().gitea;
			if (!cfg?.url || new URL(cfg.url).host.toLowerCase() !== p.host) return undefined; // 本机没配这台 Gitea：读不到，按缓存
			const login = cfg.login;
			const r = await run("tea", ["api", ...(login ? ["-l", login] : []), `repos/${p.repo}/pulls/${p.number}`]);
			if (!r || typeof r !== "object" || !("state" in r)) return undefined;
			if (r.state === "open") return "open";
			if (r.state !== "closed") return undefined;
			return "merged" in r && r.merged ? "merged" : "closed";
		}
		const url = `https://dev.azure.com/${p.org}/${p.project}/_apis/git/repositories/${p.repo}/pullrequests/${p.number}?api-version=7.1`;
		const pat = readAdoPat();
		if (pat) {
			const res = await fetch(url, {
				headers: { Authorization: `Basic ${Buffer.from(`:${pat}`).toString("base64")}`, Accept: "application/json" },
				redirect: "manual",
				signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
			});
			if (res.status !== 200) return undefined;
			const body = (await res.json()) as { status?: unknown };
			const st = body?.status;
			return st === "active" ? "open" : st === "completed" ? "merged" : st === "abandoned" ? "closed" : undefined;
		}
		const r = await run("az", ["rest", "--resource", ADO_RESOURCE, "--url", url, "--query", "status", "-o", "json"]);
		return r === "active" ? "open" : r === "completed" ? "merged" : r === "abandoned" ? "closed" : undefined;
	} catch {
		return undefined;
	}
};

// state 为空：缓存里没有、现查也读不到；asOf：现查没结果、按缓存判断时，缓存最后读到的时间
export interface Pending { pr: TaskPr; state?: PrState; asOf?: string }
// 还没合并也没关的：只永久信任缓存里的 merged；closed（可能被重开）、open 和无缓存的都并发现查（总时限 totalMs），读不到不能放过
export async function pendingPrs(prs: TaskPr[], status: Map<string, PrStatus>, lookup?: Lookup, totalMs = LIVE_TOTAL_MS): Promise<Pending[]> {
	const todo = prs.filter(pr => status.get(pr.key)?.state !== "merged");
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<undefined>(resolve => (timer = setTimeout(() => resolve(undefined), totalMs)));
	const live = await Promise.all(todo.map(pr => (lookup ? Promise.race([lookup(pr), deadline]) : undefined)));
	clearTimeout(timer);
	const out: Pending[] = [];
	todo.forEach((pr, n) => {
		const cached = status.get(pr.key);
		if (live[n] === "merged" || live[n] === "closed") return;
		const state = live[n] ?? cached?.state;
		out.push({ pr, state, ...(!live[n] && cached?.seen ? { asOf: cached.seen } : {}) });
	});
	return out;
}

const ago = (ts: string, now: number) => {
	const at = Date.parse(ts);
	return Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 60_000)) : undefined;
};
export function prBlocker(name: string, status: string, pending: Pending[], now = Date.now()): string | undefined {
	if (!pending.length) return undefined;
	const list = pending.map(({ pr, state, asOf }) => {
		const mins = asOf ? ago(asOf, now) : undefined;
		const what = state === "open"
			? (mins !== undefined ? `open as of ${mins} min ago; live check failed` : "open")
			: state === "closed"
				? (mins !== undefined ? `closed as of ${mins} min ago; live check failed` : "closed in cache; live check failed")
				: "state unreadable";
		return `${pr.url} (${what}; attached via ${pr.from.join(", ")})`;
	}).join("; ");
	const next = isFinished(status)
		? "Keep chasing them until they are merged or closed: an item in state 等别人 with waiting_who and chase."
		: "Do not decide yourself what happens to these PRs. Register a question for the operator with tasktable_ask, one per PR, naming this task and the PR, with concrete options for that PR, for example: close it; move it to another open task (name the task and the item); move it to 日常 as an item in state 等别人 with a chase date. Act on the operator's answer, then close the task.";
	return `${name} cannot close as ${status}: these PRs are not merged or closed yet: ${list}. A task stays open until its PRs are merged or closed, including PRs deliberately left unmerged. ${next}`;
}

// PR 链接的短名：看板的催办到期里显示用
export const prLabel = (p: PrRef) => `${p.repo}#${p.number}`;

// 接收程序的监听范围：未完成任务登记的 watch，加上所有任务（关了的也算）挂着、缓存里还不是合并/关闭的 PR
export function planWatching(l: Table, open: Array<{ name: string; watch: string[] }>, status: Map<string, PrStatus>): Array<{ name: string; watch: string[] }> {
	const byName = new Map(open.map(t => [t.name, { name: t.name, watch: [...t.watch] }]));
	for (const t of l.tasks.values()) {
		for (const pr of taskPrs(l, t.name)) {
			if (isFinal(status.get(pr.key))) continue;
			let w = byName.get(t.name);
			if (!w) byName.set(t.name, (w = { name: t.name, watch: [] }));
			if (!w.watch.includes(pr.url)) w.watch.push(pr.url);
		}
	}
	return [...byName.values()];
}
