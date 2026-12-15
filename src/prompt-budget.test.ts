// 插件注入的预算：插件只给数据、事实说明和工具说明，不给模型写行为规则（行为规范只在用户的全局规则里）。
//
// 量法：在临时数据目录里真的装载 src/index.ts，按各角色的会话状态触发 before_agent_start（接进系统提示词）和
// context（每次请求附在末尾），把两处合起来看模型实际收到什么。
// 允许出现的只有：开头一行来源说明、事实说明块（<dispatch-desk>、<dispatch-desk-task>、<dispatch-desk-background>）、
// 任务表摘要（<tasktable-context>）、任务卡（<task-card>）、用户自己的 rules.md（<dispatch-desk-user-rules>）。
// 别的东西出现就失败；事实说明块的字符数只许降不许升。子代理什么都不收。
//
// 工具说明：每个角色会话里注册的插件工具，工具自己的 description 加全部参数的 describe 文字（含嵌套参数）。
// 设了 loadMode: "essential" 的工具会进模型的顶层工具列表、每次请求都带，单独设一条更紧的上限；
// 现在没有 essential 工具，上限为 0，新增就会失败；其余工具模型要先 --help 才看得到，按总量设上限。
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type RoleName = "dispatch" | "direct" | "background" | "helper" | "direct-helper";

// 当前实测值。增长就失败；减少了把对应常量调低。直连会话的说明里有任务名，测试里固定为 A
const BUDGET: Record<RoleName, { facts: number; toolChars: number }> = {
	dispatch: { facts: 561, toolChars: 9370 },
	direct: { facts: 320, toolChars: 8888 },
	background: { facts: 742, toolChars: 8888 },
	helper: { facts: 0, toolChars: 9370 },
	"direct-helper": { facts: 0, toolChars: 0 },
};
// 设为 essential 的插件工具（说明+参数说明）在每个角色里的字符上限
const ESSENTIAL_TOOL_CHARS = 0;

const ROLE_LABEL: Record<RoleName, string> = {
	dispatch: "调度会话",
	direct: "直连任务会话",
	background: "后台续上的直连任务会话",
	helper: "调度会话派出的子代理",
	"direct-helper": "直连会话派出的子代理",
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

	// 用户自己的规则：调度会话里出现，不算插件的
	mkdirSync(HOME, { recursive: true });
	writeFileSync(USER_RULES, "- USER-RULE-SENTINEL\n");
	setOn("main", true);
	append({ sid: "other", kind: "task", line: "A", agent: "OwnerA", done_when: "测试都过" });
	bindTask("dmain", "A");

	const ROLES = {
		dispatch: { sid: "main", sub: undefined },
		helper: { sid: "main", sub: "Helper" },
		direct: { sid: "dmain", sub: undefined },
		background: { sid: "dmain", sub: undefined, hasUI: false },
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
			...(role.hasUI === false ? { hasUI: false } : {}),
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

const FACTS = /<(dispatch-desk|dispatch-desk-task|dispatch-desk-background)\b[^>]*>\n?([\s\S]*?)<\/\1>/g;
const ALLOWED = [
	/^\[Injected by the dispatch-desk plugin[^\n]*$/m,
	FACTS,
	/<tasktable-context\b[^>]*>[\s\S]*?<\/tasktable-context>/g,
	/<task-card\b[^>]*>[\s\S]*?<\/task-card>/g,
	/<dispatch-desk-user-rules>[\s\S]*?<\/dispatch-desk-user-rules>/g,
];

export function injectStats(text: string): { facts: number; blocks: string[]; rest: string; userRules: boolean } {
	let facts = 0;
	const blocks: string[] = [];
	for (const m of text.matchAll(FACTS)) {
		blocks.push(m[1]);
		facts += [...m[2]].length;
	}
	const rest = ALLOWED.reduce((t, re) => t.replace(re, ""), text).trim();
	return { facts, blocks, rest, userRules: text.includes("USER-RULE-SENTINEL") };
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
const advice = "插件只陈述事实；要模型怎么做的写进用户的全局规则，必须成立的做进程序。确实减少了就把本文件里的常量调低。";

test("量法：允许的块都剥掉，剩下的就是不该有的；事实说明块按正文字符计", () => {
	const s = injectStats("[Injected by the dispatch-desk plugin on every request.]\n<dispatch-desk data_dir=\"/x\">\n甲乙\n</dispatch-desk>\n<task-card task=\"A\">\n卡\n</task-card>\n<dispatch-desk-user-rules>\n- 不算\n</dispatch-desk-user-rules>\n<dispatch-desk-orders>\n- 规则\n</dispatch-desk-orders>");
	expect(s.blocks).toEqual(["dispatch-desk"]);
	expect(s.facts).toBe([..."甲乙\n"].length);
	expect(s.rest).toBe("<dispatch-desk-orders>\n- 规则\n</dispatch-desk-orders>");
});

for (const role of Object.keys(BUDGET) as RoleName[]) {
	test(`${ROLE_LABEL[role]}：只注入数据、事实说明和用户自己的规则，事实说明不超过当前值`, () => {
		const s = injectStats(measured[role].text);
		expect(s.rest, `${ROLE_LABEL[role]}收到了允许范围以外的注入。${advice}`).toBe("");
		expect(s.userRules).toBe(role === "dispatch");
		expect(s.facts, `${ROLE_LABEL[role]}的事实说明从 ${BUDGET[role].facts} 字符增长到 ${s.facts} 字符。${advice}`).toBeLessThanOrEqual(BUDGET[role].facts);
		if (role.endsWith("helper")) expect(measured[role].text.trim(), "子代理不收插件注入").toBe("");
		else expect(s.facts, "没量到事实说明：注入的标签变了，先修量法").toBeGreaterThan(0);
	});

	test(`${ROLE_LABEL[role]}：插件工具说明不超过当前值，essential 工具另设上限`, () => {
		const tools = measured[role].tools;
		const total = tools.reduce((n, t) => n + t.chars, 0);
		expect(total, `${ROLE_LABEL[role]}的插件工具说明从 ${BUDGET[role].toolChars} 字符增长到 ${total} 字符（${tools.map(t => `${t.name} ${t.chars}`).join("、")}）。${advice}`).toBeLessThanOrEqual(BUDGET[role].toolChars);
		const essential = tools.filter(t => t.loadMode === "essential").reduce((n, t) => n + t.chars, 0);
		expect(essential, `essential 工具每次请求都进模型的工具列表，现在上限 ${ESSENTIAL_TOOL_CHARS} 字符，实测 ${essential}。${advice}`).toBeLessThanOrEqual(ESSENTIAL_TOOL_CHARS);
	});
}

