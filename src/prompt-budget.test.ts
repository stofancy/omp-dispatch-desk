// 常驻注入的预算棘轮：插件每次请求塞给各角色的规则有多少条、多少字符，以及插件工具的说明有多少字符。
//
// 量法：不读文件列表，而是在临时数据目录里真的装载 src/index.ts，按各角色的会话状态触发
// before_agent_start（接进系统提示词）和 context（每次请求附在末尾），把两处合起来看模型实际收到什么。
// 只数插件自带的规则块（调度规则、常设约束、负责人规则、直连任务、对外文字）；
// 用户的 rules.md 在数据目录里、因人而异，任务卡和任务表摘要是随任务变的数据，都不算。
//
// 「一条」：规则块正文里以 `- ` 或 `<数字>. ` 开头（允许缩进）的行算一条，和 docs 设计底稿 §6.3 的口径一致
// （调度规则 74、常设约束 6、负责人规则 34、直连任务 8、对外文字 10）。标题、说明段不计条数，但计入字符。
// 「字符」：规则块正文的码点数（占位符已按真实参数填好；块标签本身不算）。
//
// 工具说明：每个角色会话里注册的插件工具，工具自己的 description 加全部参数的 describe 文字（含嵌套参数）。
// 设了 loadMode: "essential" 的工具会进模型的顶层工具列表、每次请求都带，单独设一条更紧的上限；
// 现在没有 essential 工具，上限为 0，新增就会失败；其余工具模型要先 --help 才看得到，按总量设上限。
//
// 这里的数字只许降不许升。超了先别改常量：删一条旧规则，或把它做进工具或程序里；确实减少了才调低常量。
// 唯一允许的升：把常驻规则搬进非 essential 工具的说明（只在模型用到那个工具时才读），且同一改动里各角色常驻规则字符降得比工具说明升得多。
// 例：desk_send 接走发件箱和「对外文字」的规则，常驻规则少了 400–800 字符/角色，工具说明多了 1340 字符。
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type RoleName = "dispatch" | "owner" | "direct" | "helper" | "direct-helper";

// 当前实测值。增长就失败；减少了把对应常量调低。
// 直连会话的规则里有任务名占位符，测试里的任务名固定为 A，所以数字稳定；真实任务名更长，实际会多几个字符。
// 占位符 {{language}} 等按默认参数展开（数据目录没有 config.json），比模板文件的 wc -m 少几十个字符。
const BUDGET: Record<RoleName, { rules: number; chars: number; toolChars: number }> = {
	dispatch: { rules: 77, chars: 8186, toolChars: 9631 },
	owner: { rules: 39, chars: 3800, toolChars: 9631 },
	direct: { rules: 13, chars: 1686, toolChars: 9149 },
	helper: { rules: 6, chars: 824, toolChars: 9631 },
	"direct-helper": { rules: 6, chars: 824, toolChars: 0 },
};
// 设为 essential 的插件工具（说明+参数说明）在每个角色里的字符上限
const ESSENTIAL_TOOL_CHARS = 0;

const ROLE_LABEL: Record<RoleName, string> = {
	dispatch: "调度主会话",
	owner: "负责 agent（调度模式下任务的子代理）",
	direct: "直连任务会话",
	helper: "帮手（调度模式下负责 agent 派出的子代理）",
	"direct-helper": "帮手（直连会话派出的子代理）",
};

interface ToolInfo { name: string; loadMode?: string; chars: number }
interface Measured { text: string; tools: ToolInfo[] }

// 在子进程里装载插件：数据目录在导入时确定，不能碰本机数据。每个角色一份新装载的扩展，会话状态各自独立。
const SCRIPT = String.raw`
	import { mkdirSync, writeFileSync } from "node:fs";
	import { join } from "node:path";
	import install from "./index";
	import { bindTask } from "./binding";
	import { HOME, USER_RULES } from "./paths";
	import { setOn } from "./switch";
	import { append } from "./table";

	Bun.plugin({
		name: "mock-pi-tui",
		setup(build) {
			build.module("@oh-my-pi/pi-tui", () => ({
				exports: {
					jsx: (_type, props) => props,
					signal: v => {
						let cur = v;
						const s = () => cur;
						s.update = fn => { cur = fn(cur); };
						return s;
					},
				},
				loader: "object",
			}));
		},
	});

	// 记录描述的 zod 替身：describe 记文字，其余方法一律返回自身，嵌套参数放在 children 里
	const make = children => {
		const target = { children, desc: undefined };
		const self = new Proxy(target, {
			get: (t, k) => (k in t ? t[k] : k === "describe" ? s => { t.desc = s; return self; } : () => self),
		});
		return self;
	};
	const zod = {
		string: () => make([]), number: () => make([]), enum: () => make([]),
		array: inner => make([inner]), object: shape => make(Object.values(shape)),
	};
	const descs = n => [n.desc, ...n.children.flatMap(descs)].filter(s => typeof s === "string");
	const chars = s => [...s].length;

	// 用户自己的规则：存在，但不该被数进去
	mkdirSync(HOME, { recursive: true });
	writeFileSync(USER_RULES, "- USER-RULE-SENTINEL\n");
	setOn("main", true);
	append({ sid: "other", kind: "task", line: "A", agent: "OwnerA", done_when: "测试都过" });
	bindTask("dmain", "A");

	const ROLES = {
		dispatch: { sid: "main", sub: undefined },
		owner: { sid: "main", sub: "OwnerA" },
		helper: { sid: "main", sub: "OwnerA.Helper" },
		direct: { sid: "dmain", sub: undefined },
		"direct-helper": { sid: "dmain", sub: "Helper" },
	};

	const out = {};
	for (const [name, role] of Object.entries(ROLES)) {
		const tools = [];
		const on = new Map();
		let active = ["read"];
		const file = role.sub
			? join(HOME, "sessions", role.sid, role.sub.includes(".") ? role.sub.split(".")[0] : "", role.sub + ".jsonl")
			: role.sid + ".jsonl";
		let systemPrompt;
		const ctx = {
			cwd: process.cwd(), isIdle: () => true, sessionManager: { getSessionFile: () => file },
			agent: role.sub ? { kind: "sub", id: role.sub } : undefined,
			getSystemPrompt: () => systemPrompt,
			setInterval() {},
			ui: { notify() {}, setStatus() {}, setWidget() {} },
		};
		const pi = {
			zod, on: (e, f) => on.set(e, f), registerCommand() {}, registerShortcut() {}, getSessionName: () => "调度",
			registerTool: t => tools.push(t), sendMessage() {}, sendUserMessage() {},
			getActiveTools: () => active, setActiveTools: names => { active = names; },
		};
		install(pi, async () => ({ ok: true }));
		await on.get("session_start")({}, ctx);

		// 系统提示词里接进去的部分（用户发话时）+ 每次请求附在末尾的部分，合起来才是模型收到的
		let appended = "";
		const start = await on.get("before_agent_start")({ reason: "prompt", prompt: "hi", systemPrompt: ["base"] }, ctx);
		if (start && Array.isArray(start.systemPrompt)) {
			systemPrompt = start.systemPrompt;
			appended = start.systemPrompt.slice(1).join("\n");
		}
		const result = await on.get("context")({ messages: [] }, ctx);
		const tail = result ? result.messages.at(-1).content[0].text : "";
		out[name] = {
			text: appended + "\n" + tail,
			tools: tools.map(t => ({ name: t.name, loadMode: t.loadMode, chars: chars(t.description) + descs(t.parameters).reduce((n, s) => n + chars(s), 0) })),
		};
	}
	process.stdout.write(JSON.stringify(out));
`;

const BLOCK = /<(dispatch-desk-(?:rules|orders|owner-rules|direct|writing-rules))\b[^>]*>\n?([\s\S]*?)<\/\1>/g;
const RULE_LINE = /^\s*(?:- |\d+\. )/;

export function ruleStats(text: string): { rules: number; chars: number; blocks: string[]; userRules: boolean } {
	let rules = 0;
	let chars = 0;
	const blocks: string[] = [];
	for (const m of text.matchAll(BLOCK)) {
		blocks.push(m[1]);
		rules += m[2].split("\n").filter(l => RULE_LINE.test(l)).length;
		chars += [...m[2]].length;
	}
	return { rules, chars, blocks, userRules: text.includes("USER-RULE-SENTINEL") };
}

function measureAll(): Record<RoleName, Measured> {
	const root = mkdtempSync(join(tmpdir(), "dispatch-budget-test-"));
	try {
		const p = Bun.spawnSync([process.execPath, "-e", SCRIPT], { cwd: import.meta.dir, env: { ...process.env, DISPATCH_DESK_HOME: root } });
		expect(p.stderr.toString()).toBe("");
		expect(p.exitCode).toBe(0);
		return JSON.parse(p.stdout.toString());
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const measured = measureAll();
const advice = "先删一条旧规则，或把它做进工具或程序里，再加新的；确实减少了就把本文件里的常量调低。";

test("规则条数的计法：以 - 或 数字. 开头的行算一条，标题和说明段只计字符", () => {
	const s = ruleStats("<dispatch-desk-orders data_dir=\"/x\">\n# 标题\n说明\n- 甲\n  - 乙\n1. 丙\n10. 丁\n没有开头的行\n</dispatch-desk-orders>\n<dispatch-desk-user-rules>\n- 不算\n</dispatch-desk-user-rules>");
	expect(s.rules).toBe(4);
	expect(s.blocks).toEqual(["dispatch-desk-orders"]);
	expect(s.chars).toBe([..."# 标题\n说明\n- 甲\n  - 乙\n1. 丙\n10. 丁\n没有开头的行\n"].length);
});

for (const role of Object.keys(BUDGET) as RoleName[]) {
	test(`${ROLE_LABEL[role]}：常驻规则不超过当前值`, () => {
		const s = ruleStats(measured[role].text);
		expect(s.userRules, "用户 rules.md 应当出现在请求里却不计入，否则量法没覆盖到它").toBe(role === "dispatch" || role === "owner");
		expect(s.rules, `${ROLE_LABEL[role]}常驻规则从 ${BUDGET[role].rules} 条增长到 ${s.rules} 条。${advice}`).toBeLessThanOrEqual(BUDGET[role].rules);
		expect(s.chars, `${ROLE_LABEL[role]}常驻规则从 ${BUDGET[role].chars} 字符增长到 ${s.chars} 字符。${advice}`).toBeLessThanOrEqual(BUDGET[role].chars);
		expect(s.rules, "没量到任何规则：注入的标签变了，先修量法").toBeGreaterThan(0);
	});

	test(`${ROLE_LABEL[role]}：插件工具说明不超过当前值，essential 工具另设上限`, () => {
		const tools = measured[role].tools;
		const total = tools.reduce((n, t) => n + t.chars, 0);
		expect(total, `${ROLE_LABEL[role]}的插件工具说明从 ${BUDGET[role].toolChars} 字符增长到 ${total} 字符（${tools.map(t => `${t.name} ${t.chars}`).join("、")}）。工具说明和参数说明也是每次都要读的字；${advice}`).toBeLessThanOrEqual(BUDGET[role].toolChars);
		const essential = tools.filter(t => t.loadMode === "essential").reduce((n, t) => n + t.chars, 0);
		expect(essential, `essential 工具每次请求都进模型的工具列表，现在上限 ${ESSENTIAL_TOOL_CHARS} 字符，实测 ${essential}。${advice}`).toBeLessThanOrEqual(ESSENTIAL_TOOL_CHARS);
	});
}
