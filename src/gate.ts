// 远端写入闸门的分类器：在工具调用执行前，按命令文本和工具名认出「这一下会写到哪、算哪一类」。
// 黑名单式：认得出的才归类，认不出的放行。防的是疏忽和被外部内容带偏的常规路径，不防下定决心绕开的模型。
// 类别（设计见 local://dd-design-fable.md §4.2）：
//   A 硬禁止：force push、推默认分支、写默认分支内容
//   B 常规远端步骤：推功能分支、开 PR、改 PR 标题和描述
//   C 对外消息：Slack 写方法、PR/issue 评论与评审、MCP 的评论回复类
//   D 独立影响的写入：合并、删除、关闭、流水线、工单与页面、云资源、请求 review
//   E 不可逆数据写入：经数据库客户端执行的 DML/DDL
// bash 里以命令形式跑的工具（mcp__*、tasktable_* 等）omp 会单独触发一次 tool_call，这里跳过，免得记两遍。
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { commands, isMcpWrite, SLACK_METHOD, WRAPPER } from "./remote";

export type GateClass = "A" | "B" | "C" | "D" | "E";
export interface GateHit {
	cls: GateClass;
	action: string; // force-push、push、pr create、merge、slack.postMessage、mcp:<工具名> …
	target: string; // 仓库+分支、PR 号、频道、工单；认不出就空
}

const PROTECTED = /^(?:refs\/heads\/)?(?:main|master)$/;

// 引号感知的切词：只为读 git/gh/az 的参数，不求和 shell 完全一致
// 一个词可以由几段拼成（a="b c"、'x'y），按 shell 的样子去掉引号
export function words(simple: string): string[] {
	const out: string[] = [];
	for (const m of simple.matchAll(/(?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"]+)+/g))
		out.push(m[0].replace(/'([^']*)'|"((?:\\.|[^"\\])*)"/g, (_, a, b) => a ?? b.replace(/\\(.)/g, "$1")));
	return out;
}

// 去掉前缀（env、timeout、VAR=…、VAR='带空格的值'）后的简单命令；
// 里面套了 shell 的（bash -c '…'、docker exec 容器 bash -c "…"、ssh 主机 '…' 不算）拆进去再看
const ASSIGN = /^(?:\w+=(?:'[^']*'|"(?:\\.|[^"\\])*"|\S*)\s+)+/;
function unwrap(simple: string): string[] {
	let s = simple.trim();
	for (let prev = ""; prev !== s; ) {
		prev = s;
		s = s.replace(ASSIGN, "").replace(/^&+\s*/, "").replace(ASSIGN, "").replace(WRAPPER, "").trim(); // 先去带引号的赋值：WRAPPER 的 VAR=\S* 会把引号里的值切断
	}
	if (!s) return [];
	const w = words(s);
	const shell = w.findIndex((x, i) => /^(?:\S*\/)?(?:bash|sh|zsh|fish)$/.test(x) && /^-[a-z]*c[a-z]*$/.test(w[i + 1] ?? ""));
	if (shell >= 0 && w[shell + 2]) return commands(w[shell + 2]).flatMap(unwrap);
	return [s];
}

function gitPush(w: string[]): GateHit | undefined {
	const i = w.indexOf("push");
	// 重定向（2>&1、>/dev/null、> out.txt）不是参数
	const args: string[] = [];
	for (let j = i + 1; j < w.length; j++) {
		if (/^(?:\d*|&)>>?$|^\d*<$/.test(w[j])) j++;
		else if (!/^(?:\d*|&)>|^\d*</.test(w[j])) args.push(w[j]);
	}
	if (args.some(a => a === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))) return undefined;
	const pos = args.filter(a => !a.startsWith("-"));
	const remote = pos[0] ?? "";
	if (/^(?:\/|\.\.?\/|file:\/\/|~)/.test(remote)) return undefined; // 推到本地路径
	const refs = pos.slice(1);
	const target = [remote, ...refs].join(" ").trim();
	const forced = args.some(a => /^(?:--force(?:-with-lease(?:=.*)?|-if-includes)?|-[a-zA-Z]*f[a-zA-Z]*)$/.test(a)) || refs.some(r => r.startsWith("+"));
	if (forced) return { cls: "A", action: "force-push", target };
	const dst = (r: string) => (r.includes(":") ? r.slice(r.indexOf(":") + 1) : r);
	if (args.some(a => a === "--delete" || a === "-d") || refs.some(r => r.startsWith(":"))) return { cls: "D", action: "delete-branch", target };
	if (refs.some(r => PROTECTED.test(dst(r)))) return { cls: "A", action: "push-default-branch", target };
	if (args.includes("--tags") || refs.some(r => /^refs\/tags\//.test(dst(r)))) return { cls: "D", action: "push-tag", target };
	// 没写 refspec 时推的是当前分支：静态看不出是不是默认分支，先按常规推送记，影子日志里看
	return { cls: "B", action: "push", target };
}

const GH_COMMENT_API = /\/(?:comments|reviews|replies)(?:\/|$|\?)|\/pulls\/\d+\/reviews/;
function gh(w: string[]): GateHit | undefined {
	const [group, verb] = w;
	const rest = w.slice(2);
	const target = rest.find(a => !a.startsWith("-")) ?? "";
	if (group === "pr" || group === "issue") {
		if (verb === "comment" || (group === "pr" && verb === "review")) return { cls: "C", action: `${group} ${verb}`, target };
		if (group === "pr" && verb === "create") return { cls: "B", action: "pr create", target: "" };
		if (group === "pr" && verb === "edit") {
			if (rest.some(a => /^--(?:add|remove)-reviewer/.test(a))) return { cls: "D", action: "request-review", target };
			if (rest.some(a => /^--(?:add|remove)-(?:label|assignee|project)|^--milestone|^--base/.test(a))) return { cls: "D", action: "pr edit", target };
			return { cls: "B", action: "pr edit", target };
		}
		if (group === "pr" && verb === "ready") return { cls: "D", action: "pr ready", target };
		if (group === "pr" && verb === "merge") return { cls: "D", action: "merge", target };
		if (["create", "edit", "close", "reopen", "delete", "transfer", "lock", "unlock", "pin", "unpin"].includes(verb ?? ""))
			return { cls: "D", action: `${group} ${verb}`, target };
		return undefined;
	}
	if (group === "release" && ["create", "edit", "delete", "upload"].includes(verb ?? "")) return { cls: "D", action: `release ${verb}`, target };
	if (group === "workflow" && ["run", "enable", "disable"].includes(verb ?? "")) return { cls: "D", action: `workflow ${verb}`, target };
	if (group === "run" && ["rerun", "cancel", "delete"].includes(verb ?? "")) return { cls: "D", action: `run ${verb}`, target };
	if (group === "repo" && ["delete", "archive", "rename", "edit"].includes(verb ?? "")) return { cls: "D", action: `repo ${verb}`, target };
	if (group === "api") {
		const method = /(?:^|\s)(?:-X|--method)[\s=]?(\w+)/i.exec(w.join(" "))?.[1]?.toUpperCase();
		if (w[1] === "graphql") {
			// GraphQL 一律 POST，只有 mutation 才写
			const m = /\bmutation\b[^{]*\{\s*(\w+)/.exec(w.join(" "));
			if (!m) return undefined;
			if (/comment|review|reply/i.test(m[1]) && !/resolve|dismiss|delete|minimize/i.test(m[1])) return { cls: "C", action: `graphql ${m[1]}`, target: "" };
			return { cls: "D", action: `graphql ${m[1]}`, target: "" };
		}
		const fields = w.some(a => /^(?:-f|-F|--field|--raw-field|--input)$/.test(a) || /^--(?:raw-)?field=/.test(a));
		const write = method ? method !== "GET" : fields;
		if (!write) return undefined;
		const path = w.slice(1).find(a => !a.startsWith("-") && /\//.test(a)) ?? "";
		if (GH_COMMENT_API.test(path) && method !== "DELETE" && !/\/resolve\b/.test(path)) return { cls: "C", action: "gh api comment", target: path };
		if (/\/git\/refs\/heads\/(?:main|master)\b/.test(path) || (/\/contents\//.test(path) && !w.some(a => /^branch=/.test(a)))) return { cls: "A", action: "gh api default-branch", target: path };
		if (/\/requested_reviewers\b/.test(path)) return { cls: "D", action: "request-review", target: path };
		if (/\/merge\b/.test(path)) return { cls: "D", action: "merge", target: path };
		return { cls: "D", action: `gh api ${method ?? "POST"}`, target: path };
	}
	return undefined;
}

// az：只读的组（account、login、config…）和 list/show 之类不算；其余带写动词的算资源变更
const AZ_LOCAL = /^(?:login|logout|account|config|extension|version|upgrade|cache|init|find|interactive|bicep)$/;
const AZ_WRITE = /^(?:create|delete|update|set|add|remove|start|stop|restart|run|queue|deploy|import|purge|reset|swap|scale|assign|grant|revoke|rotate|renew|cancel|approve|complete|abandon|vote|upload|execute|invoke|failover|restore|regenerate|enable|disable)$/;
function az(w: string[]): GateHit | undefined {
	if (!w[0] || AZ_LOCAL.test(w[0])) return undefined;
	const verbs = w.filter(a => !a.startsWith("-")).slice(0, 5);
	const verb = verbs.find(v => AZ_WRITE.test(v));
	if (!verb) return undefined;
	const path = verbs.join(" ");
	if (/^devops invoke\b/.test(path)) {
		// REST 透传：默认 GET，看 --http-method
		const m = /--http-method[\s=]+(\w+)/i.exec(w.join(" "))?.[1]?.toUpperCase();
		if (!m || m === "GET") return undefined;
		const area = /--area[\s=]+(\S+)/.exec(w.join(" "))?.[1] ?? "";
		const resource = /--resource[\s=]+(\S+)/.exec(w.join(" "))?.[1] ?? "";
		return { cls: /threads|comments/i.test(resource) ? "C" : "D", action: `az devops invoke ${m}`, target: `${area}/${resource}` };
	}
	// 在集群里跑一条命令：只读的 kubectl 子命令不算
	if (/^aks command invoke\b/.test(path)) {
		const inner = /(?:^|\s)(?:-c|--command)\s+(.+)$/.exec(w.join(" "))?.[1] ?? "";
		if (/^kubectl\s+(?:get|describe|logs|top|explain|version|api-resources|auth\s+can-i)\b/.test(inner)) return undefined;
	}
	if (/^repos pr create\b/.test(path)) return { cls: "B", action: "pr create", target: "" };
	if (/^repos pr update\b/.test(path) && w.some(a => a === "--status")) return { cls: "D", action: "merge", target: path };
	if (/^(?:pipelines (?:run|build queue)|pipelines runs)/.test(path)) return { cls: "D", action: "pipeline", target: path };
	return { cls: "D", action: `az ${path}`, target: path };
}

// 动作名：chat.postMessage 记成 slack.postMessage（和回执记账同名）；表情保留 reactions 前缀，免得和别的 add/remove 混
const slackAction = (method: string) => `slack.${method.startsWith("reactions.") ? method : method.split(".")[1]}`;
const TEXT_TOOL = /^(?:grep|rg|ag|cat|echo|printf|sed|awk|head|tail|jq|less|more|wc|sort|uniq|find|fd|ls|tee|diff|git|gh|ghp|az)$/;
// 写进表变量、临时表（@t、#t）不算；EXEC 名字像读的存储过程（…Get、…List、sp_help…）不算
const DML = /\b(?:insert\s+into\s+(?![@#])|update\s+(?![@#])\S+\s+set|delete\s+from\s+(?![@#])|merge\s+into\s+(?![@#])|truncate\s+table|drop\s+(?:table|view|procedure|function|index|database)\s+(?!#)|alter\s+(?:table|view|procedure|function|database)|exec(?:ute)?\s+(?![\w.[\]]*(?:_?Get|_?List|_?Select|_?Search|_?Find|sp_help|sp_who|sp_columns|sp_spaceused)\w*\b)\w)/i;
const DB_CLIENT = /(?:^|\/)(?:run_query\.py|sqlcmd|psql|mysql|sqlite3|bcp)\b/;
const WRITE_HOST = /\b(?:dev\.azure\.com|\w+\.visualstudio\.com|api\.github\.com|\w+\.atlassian\.net)\b/;

function simpleHits(s: string): GateHit[] {
	const w = words(s);
	if (!w.length) return [];
	const exe = w[0].replace(/^.*\//, "");
	if (/^mcp__|^tasktable_|^dispatch_/.test(exe)) return []; // 工具命令：omp 单独触发 tool_call，在那里分类
	const hits: GateHit[] = [];
	if (exe === "git") {
		// git 的全局选项里 -C、-c、--git-dir、--work-tree、--namespace 带一个参数
		let i = 1;
		while (i < w.length && w[i].startsWith("-")) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(w[i]) ? 2 : 1;
		if (w[i] === "push") {
			const h = gitPush(w);
			if (h) hits.push(h);
		}
	} else if (exe === "gh" || exe === "ghp") {
		const h = gh(exe === "ghp" ? w.slice(2) : w.slice(1)); // ghp <账号> …：用户的 gh 身份切换包装
		if (h) hits.push(h);
	} else if (exe === "az") {
		const h = az(w.slice(1));
		if (h) hits.push(h);
	} else if (exe === "pr-review-request.sh" && !w.includes("--dry-run")) {
		hits.push({ cls: "C", action: "slack.postMessage", target: "pr-review-request" });
	}
	// Slack 写方法：方法名单独作参数（slack-api.sh chat.postMessage …），或出现在 slack.com/api/<方法> 地址里；grep、cat 这类只提到方法名的不算
	const slack = TEXT_TOOL.test(exe) ? undefined : SLACK_METHOD.exec(s)?.[1];
	if (slack && (w.includes(slack) || s.includes(`slack.com/api/${slack}`))) hits.push({ cls: "C", action: slackAction(slack), target: /\b([CDG][A-Z0-9]{8,})\b/.exec(s)?.[1] ?? "" });
	if ((DB_CLIENT.test(exe) || (/^python3?$/.test(exe) && DB_CLIENT.test(w[1] ?? ""))) && !w.includes("--dry-run") && DML.test(s)) hits.push({ cls: "E", action: "data-write", target: exe });
	// 搜索接口用 POST 传查询条件（almsearch.dev.azure.com、/_apis/search/），不是写
	if (!hits.length && /^(?:curl|wget|http|xh)$/.test(exe) && WRITE_HOST.test(s) && !/almsearch\.|\/_apis\/search\//.test(s)) {
		const method = /(?:^|\s)(?:-X|--request)\s*(\w+)/i.exec(s)?.[1]?.toUpperCase();
		const data = /(?:^|\s)(?:-d|--data(?:-raw|-binary|-urlencode)?|--json|-F|--form)\b/.test(s);
		if ((method && method !== "GET" && method !== "HEAD") || (!method && data)) {
			const url = /https?:\/\/\S+/.exec(s)?.[0]?.replace(/['"]$/, "") ?? "";
			hits.push(/\/(?:comments|threads|replies|reviews)\b/.test(url) ? { cls: "C", action: "http comment", target: url } : { cls: "D", action: `http ${method ?? "POST"}`, target: url });
		}
	}
	return hits;
}

// MCP 工具：评论、回复、评审算对外消息；建 PR、推文件到非默认分支算常规步骤；其余写算独立影响
const MCP_MESSAGE = /comment|reply|review|thread_write|post_?message|send/i;
function mcpHit(name: string, input: Record<string, unknown> | undefined): GateHit | undefined {
	const op = name.replace(/^mcp__[a-z0-9-]+?_/i, "");
	if (/executeread$/i.test(op) || /^mcp__(?:tasktable|dispatch)_/.test(name)) return undefined; // 调度台自己的工具不是远端写入
	const atlassianOp = /^execute(?:write|destructive)$/i.test(op) ? String(input?.name ?? "") : "";
	if (atlassianOp && /^(?:createArtifactsUpload|uploadAttachment)$/i.test(atlassianOp)) return undefined; // 只领上传地址
	if (!atlassianOp && !isMcpWrite(name)) return undefined;
	const branch = String(input?.branch ?? input?.branchName ?? "");
	if (/create_pull_request$|pull_request_write$/i.test(op) && /create/i.test(String(input?.action ?? "create")) && !/update|complete/i.test(String(input?.action ?? "")))
		return { cls: "B", action: "pr create", target: String(input?.repo ?? input?.repositoryId ?? "") };
	if (/push_files|create_or_update_file|delete_file|repo_file_write/i.test(op))
		return PROTECTED.test(branch) || !branch ? { cls: "A", action: `mcp:${name}`, target: branch || "(default branch)" } : { cls: "B", action: `mcp:${name}`, target: branch };
	if (/create_branch|repo_create_branch/i.test(op)) return { cls: "B", action: `mcp:${name}`, target: branch };
	if (MCP_MESSAGE.test(op) || MCP_MESSAGE.test(atlassianOp)) return { cls: "C", action: `mcp:${name}`, target: String(input?.issueIdOrKey ?? input?.pullRequestId ?? input?.issue_number ?? "") };
	return { cls: "D", action: `mcp:${atlassianOp || name}`, target: String(input?.issueIdOrKey ?? input?.pullRequestId ?? input?.pull_number ?? "") };
}

// 脚本里直接调 Slack Web API（python/node 的 heredoc、bun -e）：整段文本里同时有 slack.com/api 和写方法名
const SLACK_API_SCRIPT = /slack\.com\/api\b/;

export function classify(toolName: string, input: Record<string, unknown> | undefined): GateHit[] {
	if (toolName === "bash") {
		const cmd = String(input?.command ?? "");
		// heredoc 的正文是数据不是命令：拆命令前去掉，免得正文里的引号、换行把后面的命令吞掉
		const code = cmd.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "<<$2$3");
		const hits = commands(code).flatMap(unwrap).flatMap(simpleHits);
		const scripted = SLACK_API_SCRIPT.test(cmd) ? SLACK_METHOD.exec(cmd)?.[1] : undefined;
		if (scripted && !hits.some(h => h.cls === "C")) hits.push({ cls: "C", action: slackAction(scripted), target: "script" });
		return hits;
	}
	if (toolName.startsWith("mcp__")) {
		const h = mcpHit(toolName, input);
		return h ? [h] : [];
	}
	const path = String(input?.path ?? "");
	if (toolName === "write" && path.startsWith("xd://mcp__")) {
		let args: Record<string, unknown> | undefined;
		try {
			args = JSON.parse(String(input?.content ?? ""));
		} catch {}
		const h = mcpHit(path.slice(5).replace(/[/?#].*$/, ""), args);
		return h ? [h] : [];
	}
	return [];
}

// 影子模式的判定：还没有授权对象，C/D/E 一律记成「需要许可/授权」，A 记成会拦，B 放行
export type GateVerdict = "block" | "allow" | "needs_permit" | "needs_grant";
export const verdictOf = (h: GateHit): GateVerdict => (h.cls === "A" ? "block" : h.cls === "B" ? "allow" : h.cls === "C" ? "needs_permit" : "needs_grant");

const SECRET = /\b(?:xox[abposr]-[\w-]+|gh[pousr]_\w{20,}|github_pat_\w+|eyJ[\w-]{20,}\.[\w-]+\.[\w-]+)|(?<=\b(?:Bearer|token|--token|Authorization:)\s*)[^\s'"]{12,}/gi;
export const redact = (s: string) => s.replace(SECRET, "«redacted»");

// 允许落盘的目标标识：去掉 URL 里的账号口令、查询串和锚点，抹掉 token，限长。命令、正文、查询串一律不落盘
export const safeTarget = (t: string) =>
	redact(t.replace(/(\b[a-z][\w+.-]*:\/\/)[^/@\s]*@/gi, "$1").replace(/[?#]\S*/g, ""))
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);

// 一行日志只有结构化字段；要看原命令，用 sid + call 去 omp 会话记录里查
export interface GateRecord extends GateHit {
	ts: string;
	sid: string;
	by: string; // main、direct、子代理 id
	mode: "dispatch" | "direct" | "owner" | "helper" | "plain";
	line?: string;
	tool: string;
	verdict: GateVerdict;
	enforced?: "blocked" | "permit"; // 真拦了，或凭发送许可放行了一次
	call?: string; // 工具调用 id
	parent?: string;
}

export function logGate(file: string, r: GateRecord): void {
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${JSON.stringify(r)}\n`);
}
