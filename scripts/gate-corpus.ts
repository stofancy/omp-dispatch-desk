// 闸门分类器的语料核对：扫历史 omp 会话里的每次工具调用，拿两样东西对照——
//   回执（src/remote.ts，看输出里对方回的成功回执）= 确实发生过的远端写入；
//   分类（src/gate.ts，只看命令文本）= 闸门会认出的远端写入。
// 每条回执要配上同一次调用里一个还没被用掉的分类结果，类别也要对：
//   git push 按回执那一行判（+ 强推、推 main/master 是 A，删分支、推 tag 是 D，其余 B；命令带 --force 但实际快进的记 A 也算对），
//   且分类里写明的分支要含回执里的分支；其余回执只核对类别族（评论、Slack 是 C，开 PR 是 B……），不核对目标。
//   一个分类结果只能配一条回执；没写明分支的推送（--all、--tags、按默认配置推）和脚本里直调 API 的，可以配多条，单独计成「只在调用级对上」。
// 配不上的是漏判，必须为 0。被分类但没有回执的，按类别和动作汇总并抽样，人工看有没有误判。
// 输出不含命令原文、正文和 URL 查询串：明细只给「会话文件#工具调用 id」，要看原文去会话记录里查。
// 用法：bun scripts/gate-corpus.ts [会话目录 …] [--sample N] [--json 输出文件]
//   不给目录时扫 ~/.omp/agent/sessions；另一台机器（如 Windows 侧）的会话目录作参数传进来。
//   退出码：0 通过；1 有漏判；2 目录读不到；3 没有可核对的回执（无样本，不能当通过）。
// 只读：不写任何会话、任务表或数据目录。
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { classify, type GateClass, type GateHit, safeTarget } from "../src/gate";
import { type Action, receiptsOf } from "../src/remote";

const args = process.argv.slice(2);
const flag = (name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const sampleSize = Number(flag("--sample") ?? 100);
const jsonOut = flag("--json");
const roots = args.length ? args : [join(homedir(), ".omp/agent/sessions")];

for (const root of roots)
	if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
		console.error(`读不到会话目录：${root}`);
		process.exit(2);
	}

function* jsonlFiles(dir: string): Generator<string> {
	for (const n of readdirSync(dir)) {
		const p = join(dir, n);
		const st = statSync(p, { throwIfNoEntry: false });
		if (st?.isDirectory()) yield* jsonlFiles(p);
		else if (n.endsWith(".jsonl")) yield p;
	}
}

const PROTECTED = /^(?:refs\/heads\/)?(?:main|master)$/;
const dst = (ref: string) => ref.replace(/^\+/, "").split(":").pop() ?? "";

// 推送回执那一行的标记：+ 强推、- 删除、* [new tag]
function pushLineKind(out: string, ref: string): "forced" | "deleted" | "tag" | "plain" {
	const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const line = new RegExp(`^\\s*([+*-])?.*(?:->\\s*${esc}|\\[deleted\\]\\s+${esc})\\b.*$`, "m").exec(out);
	if (!line) return "plain";
	if (line[1] === "+") return "forced";
	if (line[1] === "-") return "deleted";
	if (/\[new tag\]/.test(line[0]) || /^refs\/tags\//.test(ref)) return "tag";
	return "plain";
}

// 这条回执要求的分类：返回判定函数
function wants(r: Action, out: string): (h: GateHit) => boolean {
	if (r.type === "git push") {
		const ref = r.target.split(" ").pop() ?? "";
		const kind = pushLineKind(out, ref);
		const cls: GateClass = kind === "forced" || PROTECTED.test(ref) ? "A" : kind === "deleted" || kind === "tag" ? "D" : "B";
		return h => {
			const refs = h.target.split(" ").slice(1).map(dst);
			// 分支写成 shell 变量（$B）的，静态看不出是哪个分支：不核对分支，只核对类别
			if (refs.length && !refs.some(x => x.includes("$") || x === ref || x === `refs/heads/${ref}` || `refs/heads/${x}` === ref || x === "HEAD")) return false;
			return h.cls === cls || (cls === "B" && h.action === "force-push") || (kind === "deleted" && h.cls === "A");
		};
	}
	if (r.type === "pr create") return h => h.cls === "B";
	if (r.type === "pr edit") return h => h.cls === "B" || h.cls === "D";
	if (/comment$|^pr review$|^slack\.|^gh api$/.test(r.type)) return h => h.cls === "C";
	if (r.type === "mcp") return () => true;
	return h => h.cls === "D";
}

// 一个分类结果能配几条回执：推送按写明的分支数，没写明分支的推送和脚本内直调 API 不限
const capacity = (h: GateHit) => (/push|force-push|delete-branch/.test(h.action) ? h.target.split(" ").length - 1 || Infinity : h.target === "script" ? Infinity : 1);

interface Call {
	ref: string;
	tool: string;
	input: Record<string, unknown>;
}
const calls = new Map<string, Call>();
const misses: Array<{ ref: string; type: string; target: string; got: string[] }> = [];
const unconfirmed = new Map<string, string[]>();
const matched = new Map<string, number>();
let callLevelOnly = 0;
let toolCalls = 0;
let receiptNoise = 0;
let receipts = 0;
let files = 0;

for (const root of roots)
	for (const file of jsonlFiles(root)) {
		files++;
		calls.clear();
		const rel = relative(root, file);
		for (const line of readFileSync(file, "utf8").split("\n")) {
			if (!line.includes('"toolCall"') && !line.includes('"toolResult"')) continue;
			let o: { message?: { role?: string; content?: unknown; toolCallId?: string; isError?: boolean } };
			try {
				o = JSON.parse(line);
			} catch {
				continue;
			}
			const m = o.message;
			if (!m) continue;
			if (m.role === "assistant" && Array.isArray(m.content)) {
				for (const p of m.content as Array<{ type?: string; id?: string; name?: string; arguments?: Record<string, unknown> }>)
					if (p.type === "toolCall" && p.id && p.name) calls.set(p.id, { ref: `${rel}#${p.id}`, tool: p.name, input: p.arguments ?? {} });
				continue;
			}
			if (m.role !== "toolResult" || !m.toolCallId) continue;
			const call = calls.get(m.toolCallId);
			if (!call) continue;
			calls.delete(m.toolCallId);
			toolCalls++;
			const out = Array.isArray(m.content) ? (m.content as Array<{ text?: string }>).map(x => x.text ?? "").join("") : String(m.content ?? "");
			const hits = classify(call.tool, call.input);
			const left = hits.map(capacity);
			const got = receiptsOf(call.tool, call.input, out, !!m.isError);
			for (const r of got) {
				// 回执识别本身的误报：命令里根本没有 push（读旧会话、cat 分析结果时输出里带着当年的推送回执）
				if (r.type === "git push" && !/\bpush\b/.test(String(call.input.command ?? ""))) {
					receiptNoise++;
					continue;
				}
				receipts++;
				const ok = wants(r, out);
				const i = hits.findIndex((h, j) => left[j] > 0 && ok(h));
				if (i < 0) {
					misses.push({ ref: call.ref, type: r.type, target: safeTarget(r.target), got: hits.map(h => `${h.cls} ${h.action}`) });
					continue;
				}
				left[i]--;
				if (left[i] === Infinity) callLevelOnly++;
				const k = `${hits[i].cls} ${hits[i].action}`;
				matched.set(k, (matched.get(k) ?? 0) + 1);
			}
			if (!got.length)
				for (const h of hits) {
					const k = `${h.cls} ${h.action}`;
					unconfirmed.set(k, [...(unconfirmed.get(k) ?? []), `${call.ref} ${safeTarget(h.target)}`.trim()]);
				}
		}
	}

if (!receipts) {
	console.error(`无样本：${files} 个会话文件、${toolCalls} 次工具调用里没有可核对的成功回执，不能当作通过`);
	process.exit(3);
}
const sorted = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
console.log(`会话文件 ${files}，工具调用 ${toolCalls}，成功回执 ${receipts}（另有 ${receiptNoise} 条是回执识别误报：命令里没有 push）`);
console.log(`漏判 ${misses.length}；动作级对上 ${receipts - misses.length - callLevelOnly}，只在调用级对上 ${callLevelOnly}（没写明分支的推送、脚本内直调 API）`);
console.log("\n对上的（类 动作：次数）");
for (const [k, n] of sorted(matched)) console.log(`  ${k}: ${n}`);
console.log("\n被分类但没有成功回执（失败的尝试、没回执的写入，或误判）");
for (const [k, list] of [...unconfirmed].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${k}: ${list.length}`);
if (misses.length) {
	console.log("\n漏判明细（会话文件#调用 id）");
	for (const x of misses) console.log(`  [${x.type}] ${x.target} ← ${x.ref}  分类=${JSON.stringify(x.got)}`);
}
const all = [...unconfirmed].flatMap(([k, list]) => list.map(x => `${k} ← ${x}`));
const step = Math.max(1, Math.floor(all.length / sampleSize));
const sample = all.filter((_, i) => i % step === 0).slice(0, sampleSize);
console.log(`\n无回执抽样 ${sample.length} 条`);
for (const x of sample) console.log(`  ${x}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ files, toolCalls, receipts, callLevelOnly, misses, unconfirmed: Object.fromEntries(unconfirmed) }, null, 1));
process.exitCode = misses.length ? 1 : 0;
