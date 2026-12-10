// 对外动作记账：只看工具结果里对方回的成功回执，不看命令文本说了什么。拿不准的不记。
// 命令文本只用来分类（是推送、是哪个 Slack 方法），没有回执就不记；失败、被拒、本地路径都不记。
export interface Action {
	type: string; // slack.postMessage、git push、pr create、gh api、mcp …
	target: string; // 频道、仓库+分支、PR……
	link: string; // 回执里的链接；没有就空
	reply?: string; // 对账用：单条命令那次调用里最后一个顶层回复的原文（只在内存里传给 receiptIds，不进事件）
}

// 对账的硬边界：只有「一条命令」的 bash 调用才给标识。多段（; && || | 换行、循环、heredoc、$( )、子 shell）分不清输出归哪条命令，一律不给标识
export function isSingleCommand(cmd: string): boolean {
	const t = cmd.trim();
	if (/<<|\$\(|`/.test(t) || /^[({]/.test(t) || /^(for|while|until|if|case)\b/.test(t)) return false;
	// 引号外的单个 &（后台运行，shell 当两条命令）：&&、>&、&>、|& 都不是这个意思，前三种在别处处理，|& 当管道
	const bare = t.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''").replace(/\\./g, "");
	if (/(?<![&>|])&(?![&>])/.test(bare.replace(/\d*>&\d*-?/g, ""))) return false;
	if (/\|&/.test(bare)) return false;
	return commands(t).filter(c => c.trim()).length === 1;
}

// 把一行 shell 拆成简单命令：在引号、$( )、( ) 外面的 | ; && 换行处断开
export function commands(cmd: string): string[] {
	const out: string[] = [];
	const open: string[] = [];
	let start = 0;
	for (let i = 0; i < cmd.length; i++) {
		const c = cmd[i];
		const top = open.at(-1);
		if (top === "'") {
			if (c === "'") open.pop();
			continue;
		}
		if (c === "\\") {
			i++;
			continue;
		}
		const sub = c === "$" && cmd[i + 1] === "(";
		if (sub) i++;
		if (top === '"') {
			if (c === '"') open.pop();
			else if (sub) open.push("(");
		} else if (c === "'" || c === '"') open.push(c);
		else if (sub || c === "(") open.push("(");
		else if (c === ")" && top === "(") open.pop();
		else if (!open.length && (c === "|" || c === ";" || c === "\n" || (c === "&" && cmd[i + 1] === "&"))) {
			out.push(cmd.slice(start, i));
			start = i + 1;
		}
	}
	out.push(cmd.slice(start));
	return out;
}

const SLACK_METHOD = /\b(chat\.(?:postMessage|update|delete|scheduleMessage)|reactions\.(?:add|remove)|files\.(?:upload|completeUploadExternal))\b/;
// 只用来排除：dry-run 的输出和真推送一样，只能靠命令里的开关区分
const DRY_RUN = /\bgit\b[^\n]*?\bpush\b[^\n;&|]*(?:--dry-run|\s-[a-zA-Z]*n\b)/;
const GH_WRITE = /^[\s&]*(?:\w+=\S*\s+)*(?:\S*\/)?gh\s+(pr|issue|release)\s+(create|edit|comment|merge|close|reopen|review|ready)\b/;
const GH_API = /^[\s&]*(?:\w+=\S*\s+)*(?:\S*\/)?gh\s+api\b.*(?:\s-X\s*(?:POST|PATCH|PUT|DELETE)\b|--method[\s=](?:POST|PATCH|PUT|DELETE)\b|\s(?:-f|-F|--field|--raw-field|--input)\s)/i;
// gh 成功后把链接单独打一行；只认单独成行的，正文里写的链接不算
const GH_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+(?:#(?:issuecomment|pullrequestreview|discussion_r)-?\d+)?$/gm;
const lastGhUrl = (out: string) => [...out.matchAll(GH_URL)].at(-1)?.[0];
const GH_COMMENT_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+#(?:issuecomment|pullrequestreview|discussion_r)-?\d+$/;

const noUserinfo = (u: string) => u.replace(/^(\w+:\/\/)[^/@\s]+@/, "$1");

// 输出里顶层的 JSON 对象（每个 { 到配平的 }），解析得了的才算
function jsonObjects(text: string): Array<Record<string, unknown>> {
	const out: Array<Record<string, unknown>> = [];
	for (let i = text.indexOf("{"); i >= 0 && out.length < 20; i = text.indexOf("{", i + 1)) {
		let depth = 0;
		let inStr = false;
		for (let j = i; j < text.length; j++) {
			const c = text[j];
			if (inStr) {
				if (c === "\\") j++;
				else if (c === '"') inStr = false;
			} else if (c === '"') inStr = true;
			else if (c === "{") depth++;
			else if (c === "}" && --depth === 0) {
				try {
					const v = JSON.parse(text.slice(i, j + 1));
					if (v && typeof v === "object") out.push(v);
					i = j;
				} catch {}
				break;
			}
		}
	}
	return out;
}

function slackReceipt(cmd: string, out: string): Action | undefined {
	const method = SLACK_METHOD.exec(cmd)?.[1];
	if (!method) return undefined;
	const replies = jsonObjects(out).filter(o => typeof o.ok === "boolean");
	if (!replies.length || replies.some(o => o.ok === false || o.error) || replies.at(-1)?.ok !== true) return undefined; // 多步里任何一步失败都不算成功
	const type = `slack.${method.split(".")[1]}`;
	if (!isSingleCommand(cmd)) return { type, target: "", link: "" };
	const ok = replies.at(-1) ?? {};
	const channel = typeof ok.channel === "string" ? ok.channel : String(ok.channel && (ok.channel as { id?: string }).id ? (ok.channel as { id: string }).id : "");
	const ts = typeof ok.ts === "string" ? ok.ts : typeof ok.message_ts === "string" ? ok.message_ts : "";
	// 只用回复里的 channel 和 ts；不在输出里搜 permalink（正文和同一次调用里读出来的历史都会带别的链接）
	return { type, target: channel, link: channel && ts ? `slack:${channel}/${ts}` : "", reply: JSON.stringify(ok) };
}

// 本地路径正向识别：/、./、../、file://、~ 开头；其余（host:path、ssh://、https://）都当远端
const LOCAL_PATH = /^(?:\/|\.\.?\/|file:\/\/|~)/;

function pushReceipts(out: string): Action[] {
	const acts: Action[] = [];
	for (const block of out.split(/^(?=To\s)/m)) {
		const to = /^To\s+(\S+)\s*$/m.exec(block)?.[1];
		if (!to || LOCAL_PATH.test(to)) continue; // 推到本地路径不算对外动作
		if (/^\s*!\s/m.test(block) || /\berror: failed to push\b/.test(block)) continue;
		const url = noUserinfo(to).replace(/\.git$/, "");
		for (const m of block.matchAll(/^\s*(?:[0-9a-f]{7,}\.{2,3}[0-9a-f]{7,}|\*\s+\[new (?:branch|tag)\]|\+\s+[0-9a-f]{7,}\.{3}[0-9a-f]{7,}|-\s+\[deleted\]).*$/gm)) {
			const ref = /->\s*(\S+)/.exec(m[0])?.[1] ?? /\[deleted\]\s+(\S+)/.exec(m[0])?.[1] ?? "";
			acts.push({ type: "git push", target: `${url} ${ref}`, link: url });
		}
	}
	return acts;
}

function ghReceipt(simple: string, out: string, whole: string): Action | undefined {
	const w = GH_WRITE.exec(simple);
	if (w) {
		const single = isSingleCommand(simple) && isSingleCommand(whole);
		const url = lastGhUrl(out);
		const done = /✓\s+(?:Merged|Closed|Reopened|Approved|Requested changes|Added a comment|Created|Edited)\b[^\n]*#(\d+)/.exec(out);
		if (url) return { type: `${w[1]} ${w[2]}`, target: single ? url.replace(/#.*/, "") : "", link: single ? url : "" };
		if (done) return { type: `${w[1]} ${w[2]}`, target: single ? `#${done[1]}` : "", link: "" };
		return undefined;
	}
	if (GH_API.test(simple)) {
		// gh api 回的 JSON：只取顶层 html_url
		const last = jsonObjects(out).at(-1);
		const top = typeof last?.html_url === "string" ? last.html_url : undefined;
		const single = isSingleCommand(whole);
		if (top && GH_COMMENT_URL.test(top)) return { type: "gh api", target: single ? top.replace(/#.*/, "") : "", link: single ? top : "" };
	}
	return undefined;
}

// 一次 bash 调用：命令只用来分类，成立与否看输出里的回执
export function receiptsOf(toolName: string, input: Record<string, unknown> | undefined, resultText: string, isError: boolean): Action[] {
	if (toolName === "bash" && !DRY_RUN.test(String(input?.command ?? ""))) {
		const pushes = pushReceipts(resultText);
		if (pushes.length) return pushes;
	}
	const mcps = toolName === "bash" && !isError ? mcpBashReceipts(String(input?.command ?? ""), resultText) : [];
	const a = receiptOf(toolName, input, resultText, isError);
	return [...mcps, ...(a ? [a] : [])];
}

// bash 里跑的 MCP 命令（omp 把每个 MCP 工具也装成同名命令，如 mcp__atlassian_addoreditjiraissuecomment KEY …）。
// 输出是整次调用合在一起的，分不清哪段回执是哪条命令的，所以按「拿不准就不记」：
// 整次调用退出码为 0、输出里没有任何一条 MCP 命令的报错（「Error: …」「mcp__x: …」、error 字段），并且有解析得了的 JSON，才把其中每条写命令各记一次。
// 循环里的同一条命令只记一次；-h/--help 不是写入
const WRAPPER = /^(?:\s|&|!|\{|\(|(?:do|then|else|time|nohup|xargs|command|exec)\s|timeout\s+(?:-[ks]\s+\S+\s+|-\S+\s+)*\S+\s|env\s+(?:-\S+\s+)*|\w+=\S*\s)+/;
const MCP_COMMAND = /^(?:\S*\/)?(mcp__[a-z0-9-]+_[A-Za-z0-9_]+)(?=\s|$)(.*)$/is;
const MCP_FAILED = /^Error:|^mcp__[\w-]+: |\[exit code [1-9]\d*\]/m;
function mcpBashReceipts(cmd: string, out: string): Action[] {
	const writes = new Set<string>();
	for (const simple of commands(cmd)) {
		const m = MCP_COMMAND.exec(simple.replace(WRAPPER, ""));
		if (!m || /(?:^|\s)(?:-h|--help)(?=\s|$)/.test(m[2])) continue;
		// 上传附件的第一步只领一个上传地址，Jira 上什么都没变
		if (/executewrite$/i.test(m[1]) && /["']?name["']?\s*[:=]\s*\\?["']?uploadAttachment/i.test(m[2])) continue;
		if (isMcpWrite(m[1])) writes.add(m[1]);
	}
	if (!writes.size || MCP_FAILED.test(out)) return [];
	const replies = jsonObjects(out);
	if (!replies.length || replies.some(o => o.error || o.isError === true || o.errors)) return [];
	// 链接只取回复 JSON 顶层或 data 层的链接字段，不在原文里搜（正文里常带别的工单、PR 链接）
	// 多段命令分不清输出归哪条写命令（读命令的 JSON 会让没执行的写命令看起来成功）：不记成功。单条命令取最后一个顶层回复
	if (!isSingleCommand(cmd) || writes.size !== 1) return [];
	const last = replies.at(-1) as Record<string, unknown>;
	return [...writes].map(target => ({ type: "mcp", target, link: topLink(last) ?? "", reply: JSON.stringify(last) }));
}

const LINK_FIELD = /^(html_url|url|self|href|permalink|link)$/i;
function topLink(o: Record<string, unknown>): string | undefined {
	for (const layer of [o, o.data]) {
		if (!layer || typeof layer !== "object" || Array.isArray(layer)) continue;
		for (const [k, v] of Object.entries(layer as Record<string, unknown>)) if (LINK_FIELD.test(k) && typeof v === "string" && /^https:\/\//.test(v)) return v;
	}
	return undefined;
}

export function receiptOf(toolName: string, input: Record<string, unknown> | undefined, resultText: string, isError: boolean): Action | undefined {
	if (toolName === "bash") {
		const cmd = String(input?.command ?? "");
		for (const c of commands(cmd)) {
			const a = ghReceipt(c, resultText, cmd);
			if (a) return a;
		}
		return slackReceipt(cmd, resultText);
	}
	const path = String(input?.path ?? "");
	const mcp = toolName === "write" && path.startsWith("xd://mcp__") ? path.slice(5) : toolName.startsWith("mcp__") ? toolName : undefined;
	if (!mcp || isError || !isMcpWrite(mcp)) return undefined;
	return { type: "mcp", target: mcp, link: "" };
}

// 要不要在调用开始时先留着参数：只是省得对每个调用都存，不做判断
export const worthKeeping = (toolName: string, input: Record<string, unknown> | undefined): boolean =>
	toolName === "bash" ? /slack|push|\bgh\b|mcp__/.test(String(input?.command ?? "")) : toolName.startsWith("mcp__") || String(input?.path ?? "").startsWith("xd://mcp__");

// MCP 工具名形如 mcp__<server>_<operation>；操作名里有读的词（按 _ 分段，如 image_get_upload_url）就是读，再认写的词
const MCP_READ = /(?:^|_)(?:get|list|search|read|query|fetch|discover|executeread|who)(?:_|$)|^(?:get|list|search|read|query|fetch)/i;
const MCP_WRITE = /add|create|edit|update|delete|transition|merge|push|upsert|upload|link|write|destructive|send|post|reply|share|resolve|fork|restore|move|submit|assign|close|reopen|rename|^request_/i;
function isMcpWrite(name: string): boolean {
	const op = name.replace(/^mcp__[a-z0-9-]+?_/i, "");
	return !!op && !MCP_READ.test(op) && MCP_WRITE.test(op);
}

export function resultText(result: unknown): string {
	const c = (result as { content?: unknown } | undefined)?.content;
	return Array.isArray(c) ? c.map(x => String((x as { text?: unknown })?.text ?? "")).join("") : "";
}
