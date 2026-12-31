import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPrs, stats, unattachedPrs } from "./derive";
import { type PrStatus, githubKey, adoKey, giteaKey, liveState, pendingPrs, planWatching, prBlocker, prRefs, readAdoPat, readPrStatus, taskPrs } from "./prs";
import { foldEvents } from "./table";

const fixture = (...events: [kind: string, line: string, fields?: Record<string, unknown>][]) => foldEvents(events.map(([kind, line, fields], n) => JSON.stringify({ ts: new Date(Date.UTC(2026, 11, 3, 12, 0, n)).toISOString(), sid: "s", kind, line, ...fields })));
const GH = "https://github.com/o/r/pull/7";
const ADO = "https://dev.azure.com/serko/My%20Proj/_git/repo/pullrequest/77700";
const status = (entries: Record<string, PrStatus>) => new Map(Object.entries(entries));

test("prRefs：文字里的 GitHub 和 ADO PR 链接都认出，锚点、紧跟的标点和另一个链接不影响，同一个 PR 只算一次", () => {
	const refs = prRefs(`见 ${GH}#issuecomment-1；${ADO}；https://github.com/O/R/pull/7/files 和 https://github.com/o/r/issues/9`);
	expect(refs.map(r => r.key)).toEqual([githubKey("o/r", 7), adoKey("serko", "My Proj", "repo", 77700)]);
	expect(refs[1].key).toBe("ado:serko/my proj/repo#77700");
});

test("Gitea PR 也算任务挂着的 PR：缓存 open 且现查读不到时拦住关任务，merged 放行", async () => {
	const GT = "https://git.weidev.cc/weiapi/service/pulls/179";
	expect(prRefs(`见 ${GT}#issuecomment-4284 和 https://git.weidev.cc/weiapi/service/issues/5`).map(r => r.key)).toEqual([giteaKey("git.weidev.cc", "weiapi/service", 179)]);
	const l = fixture(["task", "A", { agent: "A", done_when: "x", watch_add: [GT] }]);
	const key = giteaKey("git.weidev.cc", "weiapi/service", 179);
	const open = await pendingPrs(taskPrs(l, "A"), status({ [key]: { state: "open" } }), async () => undefined);
	expect(open.map(p => [p.pr.url, p.state])).toEqual([[GT, "open"]]);
	expect(prBlocker("A", "完成", open)).toContain(GT);
	expect(await pendingPrs(taskPrs(l, "A"), status({ [key]: { state: "merged" } }), async () => undefined)).toEqual([]);
});

test("taskPrs：watch、产出、事项的 pr/source/产物都算；不归我们的事项不算", () => {
	const l = fixture(
		["task", "A", { agent: "A", done_when: "x", watch_add: ["https://github.com/o/r/pull/1"], output_add: [{ kind: "PR", title: "修复", ref: "https://github.com/o/r/pull/2" }] }],
		["item", "A", { id: "T1", state: "进行中", pr: "https://github.com/o/r/pull/3", source: "另见 https://github.com/o/r/pull/4" }],
		["item", "A", { id: "T2", state: "完成", artifacts_add: ["https://github.com/o/r/pull/5"] }],
		["item", "A", { id: "T3", state: "不归我们", waiting_on: "别的任务", pr: "https://github.com/o/r/pull/6" }],
	);
	const prs = taskPrs(l, "A");
	expect(prs.map(p => [p.number, p.from])).toEqual([[1, ["watch"]], [2, ["产出"]], [3, ["T1"]], [4, ["T1"]], [5, ["T2"]]]);
	expect(taskPrs(l, "A", { watch: [], outputs: [] }).map(p => p.number)).toEqual([3, 4, 5]);
});

test("pendingPrs：缓存已是合并/关闭的放过；其余现查，读不到按缓存并注明几分钟前；有意不合的照样拦", async () => {
	const l = fixture(["task", "A", { agent: "A", done_when: "x", watch_add: ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3", "https://github.com/o/r/pull/4"] }]);
	const prs = taskPrs(l, "A");
	const st = status({ [githubKey("o/r", 1)]: { state: "merged" }, [githubKey("o/r", 2)]: { state: "open" }, [githubKey("o/r", 3)]: { state: "open" } });
	const asked: number[] = [];
	const st2 = new Map(st);
	st2.set(githubKey("o/r", 2), { state: "open", seen: "2026-12-03T11:50:00Z" });
	const pending = await pendingPrs(prs, st2, async p => (asked.push(p.number), p.number === 3 ? "merged" : undefined));
	expect(asked).toEqual([2, 3, 4]);
	expect(pending.map(p => [p.pr.number, p.state, p.asOf])).toEqual([[2, "open", "2026-12-03T11:50:00Z"], [4, undefined, undefined]]);
	expect(prBlocker("A", "取消", pending, Date.parse("2026-12-03T12:00:00Z"))).toContain("open as of 10 min ago; live check failed");
	const msg = prBlocker("A", "取消", pending)!;
	expect(msg).toContain("cannot close as 取消");
	expect(msg).toContain("Register a question for the operator with tasktable_ask, one per PR");
	for (const doneStatus of ["完成", "已完成", "done"]) {
		expect(prBlocker("A", doneStatus, pending)).toContain("Keep chasing them");
		expect(prBlocker("A", doneStatus, pending)).not.toContain("tasktable_ask");
	}
	expect(msg).toContain("https://github.com/o/r/pull/4 (state unreadable");
	expect(prBlocker("A", "完成", [])).toBeUndefined();
});

test("planWatching：未完成任务照旧；已关闭任务挂着、缓存不是终态的 PR 也交给轮询", () => {
	const l = fixture(
		["task", "Open", { agent: "O", done_when: "x", watch_add: ["https://x.slack.com/archives/C1/p1700000000000100"] }],
		["task", "Shut", { agent: "S", done_when: "x" }], ["item", "Shut", { id: "T1", state: "完成", pr: "https://github.com/o/r/pull/8 和 https://github.com/o/r/pull/9" }], ["task", "Shut", { status: "完成" }],
	);
	const open = [{ name: "Open", watch: ["https://x.slack.com/archives/C1/p1700000000000100"] }];
	const plan = planWatching(l, open, status({ [githubKey("o/r", 9)]: { state: "merged" } }));
	expect(plan).toEqual([...open, { name: "Shut", watch: ["https://github.com/o/r/pull/8"] }]);
});

test("pendingPrs：缓存 closed 可能被重开，仍会现查；重开或查不到都拦截，现查仍 closed 放过", async () => {
	const l = fixture(["task", "A", { agent: "A", done_when: "x", watch_add: ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2", "https://github.com/o/r/pull/3"] }]);
	const st = status({
		[githubKey("o/r", 1)]: { state: "closed", seen: "2026-12-03T11:50:00Z" },
		[githubKey("o/r", 2)]: { state: "closed", seen: "2026-12-03T11:50:00Z" },
		[githubKey("o/r", 3)]: { state: "closed", seen: "2026-12-03T11:50:00Z" },
	});
	const asked: number[] = [];
	const pending = await pendingPrs(taskPrs(l, "A"), st, async p => {
		asked.push(p.number);
		return p.number === 1 ? "open" : p.number === 2 ? undefined : "closed";
	});
	expect(asked).toEqual([1, 2, 3]);
	expect(pending.map(p => [p.pr.number, p.state])).toEqual([[1, "open"], [2, "closed"]]);
	const msg = prBlocker("A", "完成", pending, Date.parse("2026-12-03T12:00:00Z"))!;
	expect(msg).toContain("pull/1 (open;");
	expect(msg).toContain("pull/2 (closed as of 10 min ago; live check failed;");
});

test("看板：已关任务的未合并 PR、只在 watch 里没人追的 PR、没挂任务的自己的 PR 进需要整理；只在 watch 里且两天没动静的算催办到期", () => {
	const l = fixture(
		["task", "A", { agent: "A", done_when: "x", watch_add: [GH] }],
		["task", "B", { agent: "B", done_when: "x" }], ["item", "B", { id: "T1", state: "完成", pr: "https://github.com/o/r/pull/8" }], ["task", "B", { status: "取消" }],
		["task", "C", { agent: "C", done_when: "x", watch_add: ["https://github.com/o/r/pull/9"] }], ["task", "C", { status: "取消" }],
	);
	const st = status({
		[githubKey("o/r", 7)]: { state: "open", updated: "2026-12-01T00:00:00Z" },
		[githubKey("o/r", 8)]: { state: "open", updated: "2026-12-03T00:00:00Z" },
		[githubKey("o/r", 9)]: { state: "open", updated: "2026-12-01T00:00:00Z" },
		[githubKey("o/r", 10)]: { state: "open", mine: true, url: "https://github.com/o/r/pull/10" },
		[githubKey("o/r", 11)]: { state: "open", mine: false, url: "https://github.com/o/r/pull/11" },
	});
	expect(openPrs(l, st, "2026-12-03").map(p => [p.task, p.url, p.closed, p.due])).toEqual([
		["A", GH, false, true],
		["B", "https://github.com/o/r/pull/8", true, false],
		["C", "https://github.com/o/r/pull/9", true, false],
	]);
	expect(unattachedPrs(l, st)).toEqual(["https://github.com/o/r/pull/10"]);
	const s = stats(l, "2026-12-03", "", st);
	expect(s.chase).toEqual([{ task: "A", id: "o/r#7", url: GH }]);
	const odd = s.odd.map(o => `${o.task}:${o.text}`);
	expect(odd.some(t => t.startsWith("B:任务已关闭，但挂着的 PR 还没合并"))).toBe(true);
	expect(odd.some(t => t.startsWith("A:PR 只登记在 watch"))).toBe(true);
	expect(odd.some(t => t.startsWith("日常:PR 没挂任何任务：https://github.com/o/r/pull/10"))).toBe(true);
});

test("readPrStatus：只收形状对的条目，文件坏了或没有返回空", () => {
	const dir = mkdtempSync(join(tmpdir(), "prs-"));
	const f = join(dir, "pr.json");
	writeFileSync(f, JSON.stringify({ gh: {}, status: { a: { state: "open" }, b: { state: "weird" }, c: 3 } }));
	expect([...readPrStatus(f).keys()]).toEqual(["a"]);
	writeFileSync(f, "{");
	expect(readPrStatus(f).size).toBe(0);
	expect(readPrStatus(join(dir, "none.json")).size).toBe(0);
});

test("pendingPrs：现查有总时限，到点没回来的按缓存", async () => {
	const l = fixture(["task", "A", { agent: "A", done_when: "x", watch_add: ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/2"] }]);
	const st = status({ [githubKey("o/r", 1)]: { state: "open", seen: "2026-12-03T11:00:00Z" } });
	const start = Date.now();
	const pending = await pendingPrs(taskPrs(l, "A"), st, p => (p.number === 2 ? Promise.resolve("merged") : new Promise(() => {})), 200);
	expect(Date.now() - start).toBeLessThan(2000);
	expect(pending.map(p => [p.pr.number, p.state])).toEqual([[1, "open"]]);
});

test("liveState：gh 返回空或不认识的 state 算读不到，不算关闭", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fakegh-"));
	const gh = join(dir, "gh");
	writeFileSync(gh, "#!/bin/sh\ncat \"$FAKE_GH_OUT\"\n", { mode: 0o755 });
	const out = join(dir, "out.json");
	const old = { PATH: process.env.PATH, FAKE_GH_OUT: process.env.FAKE_GH_OUT };
	process.env.PATH = `${dir}:${process.env.PATH}`;
	process.env.FAKE_GH_OUT = out;
	try {
		const ref = prRefs("https://github.com/o/r/pull/1")[0];
		const states: unknown[] = [];
		for (const body of ['{"state":""}', '{"state":null}', "null", '{"state":"closed","merged_at":null}', '{"state":"closed","merged_at":"2026-01-01"}', '{"state":"open"}']) {
			writeFileSync(out, body);
			states.push(await liveState(ref));
		}
		expect(states).toEqual([undefined, undefined, undefined, "closed", "merged", "open"]);
	} finally {
		process.env.PATH = old.PATH;
		if (old.FAKE_GH_OUT === undefined) delete process.env.FAKE_GH_OUT;
		else process.env.FAKE_GH_OUT = old.FAKE_GH_OUT;
	}
});

test("readAdoPat：优先读环境变量，其次读 .env（支持引号和 export），没有返回 undefined", () => {
	const dir = mkdtempSync(join(tmpdir(), "adopat-"));
	const f = join(dir, ".env");
	writeFileSync(f, "# comment\nexport AZURE_DEVOPS_PAT=\"from-file\"\n");
	const prev = process.env.AZURE_DEVOPS_PAT;
	try {
		delete process.env.AZURE_DEVOPS_PAT;
		expect(readAdoPat(f)).toBe("from-file");
		process.env.AZURE_DEVOPS_PAT = "from-env";
		expect(readAdoPat(f)).toBe("from-env");
		delete process.env.AZURE_DEVOPS_PAT;
		expect(readAdoPat(join(dir, "missing"))).toBeUndefined();
	} finally {
		if (prev === undefined) delete process.env.AZURE_DEVOPS_PAT;
		else process.env.AZURE_DEVOPS_PAT = prev;
	}
});
