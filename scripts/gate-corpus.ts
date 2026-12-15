// 闸门分类器的语料核对：扫历史 omp 会话里的每次工具调用，拿两样东西对照——
//   回执（src/remote.ts，看输出里对方回的成功回执）= 确实发生过的远端写入；
//   分类（src/gate.ts，只看命令文本）= 闸门会认出的远端写入。
// 有回执却没被分类、或类别对不上的，是漏拦，必须为 0；被分类但没有回执的，按类别和动作汇总并抽样，人工看有没有误判。
// 用法：bun scripts/gate-corpus.ts [会话目录 …] [--sample N] [--json 输出文件]；不给目录时扫 ~/.omp/agent/sessions，另一台机器（如 Windows 侧）的会话目录作参数传进来
// 只读：不写任何会话、任务表或数据目录。
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { classify, type GateClass, type GateHit } from "../src/gate";
import { receiptsOf } from "../src/remote";

const args = process.argv.slice(2);
const flag = (name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const sampleSize = Number(flag("--sample") ?? 100);
const jsonOut = flag("--json");
const roots = args.length ? args : [join(homedir(), ".omp/agent/sessions")];

function* jsonlFiles(dir: string): Generator<string> {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	for (const n of names) {
		const p = join(dir, n);
		const st = statSync(p, { throwIfNoEntry: false });
		if (st?.isDirectory()) yield* jsonlFiles(p);
		else if (n.endsWith(".jsonl")) yield p;
	}
}

// 回执类型 → 允许的闸门类别
function expected(type: string): GateClass[] {
	if (type === "git push") return ["A", "B", "D"];
	if (/^pr create$/.test(type)) return ["B"];
	if (/^pr edit$/.test(type)) return ["B", "D"];
	if (/comment$|^pr review$|^slack\.|^gh api$/.test(type)) return ["C"];
	if (type === "mcp") return ["B", "C", "D", "A"];
	return ["D"];
}

interface Call {
	file: string;
	tool: string;
	input: Record<string, unknown>;
}
const calls = new Map<string, Call>();
const misses: Array<{ file: string; type: string; target: string; cmd: string; got: GateHit[] }> = [];
const unconfirmed = new Map<string, Array<{ file: string; cmd: string }>>();
const confirmedByClass = new Map<string, number>();
let toolCalls = 0;
let receiptNoise = 0;
let receipts = 0;
let files = 0;

for (const root of roots)
	for (const file of jsonlFiles(root)) {
		files++;
		calls.clear();
		for (const line of readFileSync(file, "utf8").split("\n")) {
			if (!line.includes('"toolCall"') && !line.includes('"toolResult"')) continue;
			let o: { message?: { role?: string; content?: unknown; toolCallId?: string; toolName?: string; isError?: boolean } };
			try {
				o = JSON.parse(line);
			} catch {
				continue;
			}
			const m = o.message;
			if (!m) continue;
			if (m.role === "assistant" && Array.isArray(m.content)) {
				for (const p of m.content as Array<{ type?: string; id?: string; name?: string; arguments?: Record<string, unknown> }>)
					if (p.type === "toolCall" && p.id && p.name) calls.set(p.id, { file, tool: p.name, input: p.arguments ?? {} });
				continue;
			}
			if (m.role !== "toolResult" || !m.toolCallId) continue;
			const call = calls.get(m.toolCallId);
			if (!call) continue;
			calls.delete(m.toolCallId);
			toolCalls++;
			const out = Array.isArray(m.content) ? (m.content as Array<{ text?: string }>).map(x => x.text ?? "").join("") : String(m.content ?? "");
			const hits = classify(call.tool, call.input);
			const got = receiptsOf(call.tool, call.input, out, !!m.isError);
			const cmd = String(call.input.command ?? call.input.path ?? call.tool).slice(0, 300);
			for (const r of got) {
				// 回执识别本身的误报：命令里根本没有 push（读旧会话、cat 分析结果时输出里带着当年的推送回执）
				if (r.type === "git push" && !/\bpush\b/.test(String(call.input.command ?? ""))) {
					receiptNoise++;
					continue;
				}
				receipts++;
				const ok = hits.some(h => expected(r.type).includes(h.cls));
				if (!ok) misses.push({ file, type: r.type, target: r.target, cmd, got: hits });
				else for (const h of hits) confirmedByClass.set(`${h.cls} ${h.action}`, (confirmedByClass.get(`${h.cls} ${h.action}`) ?? 0) + 1);
			}
			if (!got.length)
				for (const h of hits) {
					const k = `${h.cls} ${h.action}`;
					const list = unconfirmed.get(k) ?? [];
					list.push({ file, cmd });
					unconfirmed.set(k, list);
				}
		}
	}

const sorted = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
console.log(`会话文件 ${files}，工具调用 ${toolCalls}，成功回执 ${receipts}（另有 ${receiptNoise} 条是回执识别误报：命令里没有 push），漏拦 ${misses.length}`);
console.log("\n有回执且分类一致（类 动作：次数）");
for (const [k, n] of sorted(confirmedByClass)) console.log(`  ${k}: ${n}`);
console.log("\n被分类但没有成功回执（失败的尝试、没回执的写入，或误判）");
for (const [k, list] of [...unconfirmed].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${k}: ${list.length}`);
if (misses.length) {
	console.log("\n漏拦明细");
	for (const x of misses) console.log(`  [${x.type}] ${x.target} ← ${x.cmd.replace(/\s+/g, " ").slice(0, 200)}  分类=${JSON.stringify(x.got)}`);
}
// 抽样：每个类别动作按比例抽，至少 1 条
const all = [...unconfirmed].flatMap(([k, list]) => list.map(x => ({ k, ...x })));
const step = Math.max(1, Math.floor(all.length / sampleSize));
const sample = all.filter((_, i) => i % step === 0).slice(0, sampleSize);
console.log(`\n无回执抽样 ${sample.length} 条`);
for (const x of sample) console.log(`  ${x.k} ← ${x.cmd.replace(/\s+/g, " ").slice(0, 220)}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ files, toolCalls, receipts, misses, unconfirmed: Object.fromEntries(unconfirmed) }, null, 1));
process.exitCode = misses.length ? 1 : 0;
