import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessProcess, type Wire } from "./harness-process";
import { startHarness, type Harness, type HarnessSpec } from "./harness-workers";

const fixture = join(import.meta.dir, "fixtures/harness-wire.ts");
async function exercise(kind: Harness, scenario: string, check: (rig: any) => Promise<void>) {
	const root = mkdtempSync(join(tmpdir(), "dispatch-harness-"));
	const log = join(root, "frames");
	const ctrl = new AbortController();
	const transcript: Wire[] = [];
	const activity: string[] = [];
	const turn = { signal: ctrl.signal, append: (m: Wire) => transcript.push(m), setActivity: (s: string) => activity.push(s) };
	let spec!: HarnessSpec;
	let report!: Promise<string>;
	const frames = () => {
		try { return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(s => JSON.parse(s)); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
	};
	const until = async (predicate: (e: Wire) => boolean) => {
		for (let attempt = 0; attempt < 200; attempt++) {
			if (frames().some(predicate)) return;
			await Bun.sleep(5);
		}
		throw new Error("缺少预期协议帧");
	};
	const start = await startHarness({
		async startAgent(s, run) {
			spec = s;
			report = run(turn);
			void report.catch(() => {});
			return { id: "Review", jobId: "Review" };
		},
	}, kind, "Review", root, "初始任务", (cmd, cwd, receive) => {
		expect(cwd).toBe(root);
		return harnessProcess([process.execPath, fixture, kind, log, scenario, ...cmd], cwd, receive);
	});
	try { await check({ start, spec, report, activity, transcript, ctrl, turn, frames, until }); }
	finally { ctrl.abort(); await report.catch(() => {}); rmSync(root, { recursive: true, force: true }); }
}

for (const kind of ["claude", "agy"] as const) {
	test(kind + " 在同一原厂会话处理运行中排队指令与空闲追问", async () => {
		await exercise(kind, "", async ({ start, spec, report, frames, until, turn, transcript, activity }) => {
			expect(start).toEqual({ id: "Review", jobId: "Review" });
			expect(spec.task).toBe("初始任务");
			await until((e: Wire) => e.method === "session/prompt" || e.type === "user");
			await spec.onMessage({ from: "user", text: "追加任务", operator: true });
			expect(await report).toEndWith("追加任务");
			expect(await spec.onFollowUp({ from: "Parent", text: "空闲追问" }, turn)).toEndWith("[Parent] 空闲追问");
			expect(transcript.filter((m: Wire) => m.role === "user").map((m: Wire) => m.content)).toEqual(["追加任务", "[Parent] 空闲追问"]);
			expect(activity.some((s: string) => s.includes("已排队"))).toBe(true);
			expect(JSON.stringify(transcript)).not.toContain("旧历史重放");
			if (kind === "agy") {
				expect(frames().filter((e: Wire) => e.method === "session/load").map((e: Wire) => e.params.sessionId)).toEqual(["agy-session", "agy-session"]);
				expect(frames().filter((e: Wire) => e.id === "ask").every((e: Wire) => e.result.outcome.outcome === "cancelled")).toBe(true);
			} else {
				expect(frames().filter((e: Wire) => e.kind).slice(1).every((e: Wire) => e.args.slice(-2).join(" ") === "--resume claude-session")).toBe(true);
			}
		});
	});
}

test("Codex 运行中通过对应 turn/steer 介入；不用新开 turn", async () => {
	await exercise("codex", "steer", async ({ spec, report, until, frames, transcript }) => {
		await until((e: Wire) => e.method === "turn/start");
		await Bun.sleep(25); // 假原厂已答复 turn/start，随后保持本轮运行
		await spec.onMessage({ from: "user", text: "改方向", operator: true });
		expect(await report).toBe("Codex: 改方向");
		expect(frames().filter((e: Wire) => e.method === "turn/start")).toHaveLength(1);
		expect(frames().find((e: Wire) => e.method === "turn/steer").params.expectedTurnId).toBe("turn");
		expect(JSON.stringify(transcript)).not.toContain("其他会话");
	});
});

test("Codex 能处理早于 turn/start 回执的终态", async () => {
	await exercise("codex", "early", async ({ report }) => expect(await report).toBe("初始任务"));
});

for (const scenario of ["disconnect", "failed"]) test("Codex " + scenario + " 不会交回成功", async () => {
	await exercise("codex", scenario, async ({ report }) => {
		await expect(report).rejects.toThrow(/未完成就退出|未成功完成/);
	});
});

for (const kind of ["agy", "codex", "claude"] as const) test(kind + " 取消后回收真实子进程，拒绝成功交回", async () => {
	await exercise(kind, "cancel", async ({ report, ctrl, until, frames }) => {
		await until((e: Wire) => ["session/prompt", "turn/start"].includes(e.method) || e.type === "user");
		await Bun.sleep(25);
		ctrl.abort();
		await expect(report).rejects.toThrow();
		if (kind !== "claude") expect(frames().some((e: Wire) => e.method === (kind === "agy" ? "session/cancel" : "turn/interrupt"))).toBe(true);
		const childPid = frames().find((e: Wire) => e.pid).pid;
		expect(() => process.kill(childPid, 0)).toThrow();
	});
});

test("旧 OMP 不会退化成 Bash 后台任务", async () => {
	await expect(startHarness({}, "claude", "Review", process.cwd(), "初始任务")).rejects.toThrow("ctx.startAgent");
});
