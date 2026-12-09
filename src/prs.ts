// PR 没合并，任务不算结束：收集任务挂着的 PR，按 PR 轮询记下的状态（state/pr.json 的 status）和结束那一刻现查的结果，判断还开着没有。
// 挂着 = 任务的 watch、正式产出、事项的 pr / source / 产物里出现的 PR 链接；标了「不归我们」的事项不算（别人在跟）。
// 有意不合的 PR 不豁免：合并或关掉之前，任务记不成完成，也记不成取消、不归我们。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { PR_STATE } from "./paths";
import { type Output, type Table, stateOf } from "./table";

export interface PrRef { key: string; url: string; kind: "github" | "ado"; repo: string; number: number; org?: string; project?: string }
export interface TaskPr extends PrRef { from: string[] } // 在哪儿挂着：事项号、watch、产出
export type PrState = "open" | "merged" | "closed";
// 轮询记下的：现在的状态、最后读到的时间、进入这个状态的时间、PR 最后有动静的时间（GitHub 才有）、是不是用户自己开的
export interface PrStatus { state: PrState; url?: string; seen?: string; since?: string; updated?: string; mine?: boolean }

const GITHUB = /https?:\/\/(?:www\.)?github\.com\/([^/?#\s]+)\/([^/?#\s]+)\/pull\/(\d+)/gi;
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

export type Lookup = (p: PrRef) => PrState | undefined;
const ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798"; // Azure DevOps 的 AAD 资源 ID，固定值
const LIVE_TIMEOUT_MS = 10_000;

// 结束那一刻现查一次：轮询的缓存可能晚了几分钟。读不到返回 undefined，按缓存处理
export const liveState: Lookup = p => {
	const run = (cmd: string, args: string[]): unknown => JSON.parse(execFileSync(cmd, args, { encoding: "utf8", timeout: LIVE_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] }));
	try {
		if (p.kind === "github") {
			const r = run("gh", ["api", `repos/${p.repo}/pulls/${p.number}`, "--jq", "{state, merged_at}"]);
			if (!r || typeof r !== "object" || !("state" in r)) return undefined;
			return r.state === "open" ? "open" : "merged_at" in r && r.merged_at ? "merged" : "closed";
		}
		const r = run("az", ["rest", "--resource", ADO_RESOURCE, "--url", `https://dev.azure.com/${p.org}/${p.project}/_apis/git/repositories/${p.repo}/pullrequests/${p.number}?api-version=7.1`, "--query", "status", "-o", "json"]);
		if (typeof r !== "string") return undefined;
		return r === "active" ? "open" : r === "completed" ? "merged" : "closed";
	} catch {
		return undefined;
	}
};

export interface Pending { pr: TaskPr; state?: PrState } // state 为空：缓存里没有、现查也读不到
// 还没合并也没关的：缓存里已是合并/关闭的直接放过；其余有 lookup 就现查，读不到按缓存
export function pendingPrs(prs: TaskPr[], status: Map<string, PrStatus>, lookup?: Lookup): Pending[] {
	const out: Pending[] = [];
	for (const pr of prs) {
		const cached = status.get(pr.key);
		if (isFinal(cached)) continue;
		const state = lookup?.(pr) ?? cached?.state;
		if (state === "merged" || state === "closed") continue;
		out.push({ pr, state });
	}
	return out;
}

export function prBlocker(name: string, status: string, pending: Pending[]): string | undefined {
	if (!pending.length) return undefined;
	const list = pending.map(({ pr, state }) => `${pr.url} (${state === "open" ? "open" : "state unreadable"}; attached via ${pr.from.join(", ")})`).join("; ");
	return `${name} cannot close as ${status}: these PRs are not merged or closed yet: ${list}. A task stays open until its PRs are merged or closed, including PRs deliberately left unmerged; keep chasing them (an item in state 等别人 with waiting_who and chase). If a PR is not this task's to wait on, remove its link from the item's pr/source/artifacts, the watch list or the outputs, or mark that item 不归我们.`;
}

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
