import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "gate-corpus.ts");

// 一次 bash 调用 + 它的结果，按 omp 会话记录的格式
const call = (id: string, command: string, out: string) =>
	[
		JSON.stringify({ message: { role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }] } }),
		JSON.stringify({ message: { role: "toolResult", toolCallId: id, content: [{ type: "text", text: out }] } }),
	].join("\n");

function corpus(...lines: string[]): string {
	const dir = mkdtempSync(join(tmpdir(), "gate-corpus-"));
	mkdirSync(join(dir, "s"));
	writeFileSync(join(dir, "s/a.jsonl"), `${lines.join("\n")}\n`);
	return dir;
}

function run(...argv: string[]) {
	const p = Bun.spawnSync(["bun", SCRIPT, ...argv], { stdout: "pipe", stderr: "pipe" });
	return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}

const PUSH_OK = "To github.com:o/r.git\n   abc1234..def5678  feat/x -> feat/x\n";

test("读不到的目录不算通过", () => {
	const r = run(join(tmpdir(), "no-such-gate-corpus-dir"));
	expect(r.code).toBe(2);
	expect(r.out).toContain("读不到会话目录");
});

test("有效目录但没有回执：无样本，不算通过", () => {
	const r = run(corpus(call("t1", "git status", "On branch main\n")));
	expect(r.code).toBe(3);
	expect(r.out).toContain("无样本");
});

test("每条回执配上同类的分类就通过，输出里没有命令原文", () => {
	const r = run(corpus(call("t1", "git push origin feat/x # SECRET-MARK", PUSH_OK)));
	expect(r.code).toBe(0);
	expect(r.out).toContain("漏判 0");
	expect(r.out).not.toContain("SECRET-MARK");
});

test("强推的回执要求 A：分类成常规推送就是漏判", () => {
	// 命令没带 --force，回执却是强推那一行（例如远端配置导致）：分类成 B，核对要报出来
	const r = run(corpus(call("t1", "git push origin feat/x", "To github.com:o/r.git\n + abc1234...def5678 feat/x -> feat/x (forced update)\n")));
	expect(r.code).toBe(1);
	expect(r.out).toContain("a.jsonl#t1");
});

test("一个分类结果只配一条回执：一次调用两条推送回执、只认出一个分支就漏一条", () => {
	const out = "To github.com:o/r.git\n   abc1234..def5678  feat/x -> feat/x\n   abc1234..def5678  feat/y -> feat/y\n";
	expect(run(corpus(call("t1", "git push origin feat/x", out))).code).toBe(1);
	expect(run(corpus(call("t2", "git push origin feat/x feat/y", out))).code).toBe(0);
});
