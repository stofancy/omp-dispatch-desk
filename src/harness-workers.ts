import { harnessProcess, harnessRpc, type HarnessProcess, type Wire } from "./harness-process";

export const HARNESSES = ["claude", "codex", "agy"] as const;
export type Harness = (typeof HARNESSES)[number];
export const COMMANDS = {
	claude: ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "dontAsk"],
	codex: ["codex", "app-server", "--listen", "stdio://"],
	agy: ["agy", "acp"],
} as const;

type Message = { from: string; text: string; operator?: true; broadcast?: true };
interface Turn {
	signal: AbortSignal;
	append(message: Wire): void;
	setActivity(text: string): void;
}
export interface HarnessSpec {
	name: string;
	agent: string;
	description: string;
	task: string;
	recordOperatorMessages: false;
	onMessage(message: Message): Promise<void>;
	onFollowUp(message: Message, turn: Turn): Promise<string>;
}
export interface HarnessHost {
	startAgent?(spec: HarnessSpec, run: (turn: Turn) => Promise<string>): Promise<{ id: string; jobId: string }>;
}
const user = (text: string) => ({ role: "user", content: text, timestamp: Date.now() });
const visible = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
const textOf = (content: Wire[] = []) => content.filter(part => part.type === "text").map(part => part.text).join("\n");
const MAX_TEXT = 100_000;
const add = (a: string, b: string) => (a + b).slice(-MAX_TEXT);
const pgText = (text: string) => visible(text).replace(/\s+/g, " ").trim().slice(-100);
type Vendor = {
	id?: string;
	steer?: (text: string, onAccepted: () => void) => Promise<void>;
};

function bufferTurn(kind: Harness, turn: Turn) {
	let answer = "";
	let partial = "";
	let lastProgress = 0;
	return {
		activity(text: string) { turn.setActivity(kind + " · " + pgText(text)); },
		chunk(text: string) {
			if (!text) return;
			partial = add(partial, text);
			const now = Date.now();
			if (now - lastProgress >= 100) {
				lastProgress = now;
				turn.setActivity(kind + " · " + pgText(partial));
			}
		},
		flush(text?: string) {
			const block = visible(text ?? partial);
			partial = "";
			if (!block) return;
			answer = add(answer, (answer ? "\n\n" : "") + block);
			turn.append({ role: "assistant", content: [{ type: "text", text: block }], api: "external", provider: kind, model: kind,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop", timestamp: Date.now() });
		},
		answer: () => answer,
	};
}

async function runVendor(kind: Harness, state: Vendor, cwd: string, prompt: string, turn: Turn, launch: typeof harnessProcess) {
	turn.signal.throwIfAborted();
	const out = bufferTurn(kind, turn);
	out.activity("启动原厂会话");
	let receive: (entry: Wire) => void = () => {};
	const cmd = kind === "claude" && state.id ? [...COMMANDS.claude, "--resume", state.id] : COMMANDS[kind];
	const process = launch(cmd, cwd, entry => receive(entry));
	let interrupt: (() => Promise<unknown> | void) | undefined;
	let abort: Promise<void> | undefined;
	const stop = () => {
		abort ??= (async () => {
			// 先给协议取消机会，再回收整个进程组。拒绝、断线和超时都继续回收。
			try { await interrupt?.(); } catch {}
			await process.stop();
		})();
		void abort.catch(() => {});
	};
	turn.signal.addEventListener("abort", stop, { once: true });
	if (turn.signal.aborted) stop();
	const rpc = harnessRpc(process, kind === "agy");
	let finished = false;
	try {
		if (kind === "claude") {
			let result: Wire | undefined;
			receive = e => {
				if (e.type === "system" && e.subtype === "init" && typeof e.session_id === "string") {
					if (state.id && state.id !== e.session_id) throw new Error("Claude 改变了会话 ID");
					state.id = e.session_id;
				}
				if (e.type === "assistant") {
					const blocks = e.message?.content ?? [];
					const label = blocks.find((b: Wire) => b.type === "tool_use")?.name;
					if (label) out.activity(label);
					// 最终 result 才是本轮交回；工具前的完整文字仍可阅读。
					if (label) out.flush(textOf(blocks));
				}
				if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") out.chunk(e.event.delta.text);
				if (e.type === "result") result = e;
			};
			process.send({ type: "user", message: { role: "user", content: [{ type: "text", text: prompt }] }, parent_tool_use_id: null, session_id: state.id ?? "" });
			process.closeInput();
			const code = await process.wait();
			turn.signal.throwIfAborted();
			if (code !== 0 || result?.subtype !== "success" || result.is_error) throw new Error("Claude 未成功完成（" + (result?.subtype ?? code) + "）");
			if (typeof result.session_id === "string") {
				if (state.id && state.id !== result.session_id) throw new Error("Claude 返回的会话 ID 不匹配");
				state.id = result.session_id;
			}
			out.flush(typeof result.result === "string" ? result.result : undefined);
		} else if (kind === "agy") {
			let prompting = false;
			let permissionDenied = false;
			receive = e => {
				if (rpc.receive(e)) return;
				if (e.method === "session/request_permission") {
					permissionDenied = true;
					const options: Wire[] = Array.isArray(e.params?.options) ? e.params.options : [];
					const deny = options.find(o => o?.kind === "reject_once" && typeof o.optionId === "string")
						?? options.find(o => o?.kind === "reject_always" && typeof o.optionId === "string");
					rpc.reply(e.id, deny
						? { outcome: { outcome: "selected", optionId: deny.optionId } }
						: { outcome: { outcome: "cancelled" } });
					out.activity("权限请求未批准");
				} else if (e.id != null) rpc.reject(e.id);
				else if (prompting && e.method === "session/update" && e.params?.sessionId === state.id) {
					const u = e.params.update;
					if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") out.chunk(u.content.text);
					if (u?.sessionUpdate === "tool_call" || u?.sessionUpdate === "tool_call_update") {
						if (u.title) out.activity(String(u.title));
					}
				}
			};
			const init = await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
			if (init.protocolVersion !== 1) throw new Error("AGY ACP 协议版本不兼容");
			if (state.id) {
				if (!init.agentCapabilities?.loadSession) throw new Error("AGY 没有声明 session/load，无法继续原会话");
				await rpc.request("session/load", { sessionId: state.id, cwd, mcpServers: [] });
			} else {
				const { sessionId } = await rpc.request("session/new", { cwd, mcpServers: [] });
				if (typeof sessionId !== "string" || !sessionId) throw new Error("AGY 没返回会话 ID");
				state.id = sessionId;
			}
			turn.signal.throwIfAborted();
			prompting = true;
			interrupt = async () => {
				rpc.notify("session/cancel", { sessionId: state.id });
				await new Promise(resolve => setTimeout(resolve, 300));
			};
			const result = await rpc.request("session/prompt", { sessionId: state.id, prompt: [{ type: "text", text: prompt }] }, 0);
			turn.signal.throwIfAborted();
			if (result.stopReason !== "end_turn") throw new Error("AGY 未成功完成（" + result.stopReason + "）");
			out.flush();
			if (permissionDenied && !out.answer()) throw new Error("AGY 权限请求未批准，本轮未产出结果");
		} else {
			let active: string | undefined;
			let accepting = false;
			const completed = Promise.withResolvers<Wire>();
			let early: Wire | undefined;
			let final = "";
			receive = e => {
				if (rpc.receive(e)) return;
				if (e.id != null) {
					if (typeof e.method === "string" && e.method.endsWith("/requestApproval")) rpc.reply(e.id, { decision: "decline" });
					else rpc.reject(e.id);
					return;
				}
				const p = e.params;
				if (!accepting || p?.threadId !== state.id || (p.turnId && active && p.turnId !== active)) return;
				if (e.method === "item/agentMessage/delta" && typeof p.delta === "string") out.chunk(p.delta);
				if (e.method === "item/started" && p.item?.type !== "agentMessage") out.activity(String(p.item?.type ?? "执行工具"));
				if (e.method === "item/completed" && p.item?.type === "agentMessage" && typeof p.item.text === "string") {
					final = p.item.text;
					out.flush(final);
				}
				if (e.method === "turn/completed") {
					const ended = p.turn;
					if (!active) early = ended;
					else if (ended?.id === active) completed.resolve(ended);
				}
			};
			await rpc.request("initialize", { clientInfo: { name: "omp-dispatch-desk", title: "OMP Dispatch Desk", version: "0.1.0" } });
			rpc.notify("initialized");
			const policy = { cwd, approvalPolicy: "never", sandbox: "workspace-write" };
			const thread = await (state.id
				? rpc.request("thread/resume", { ...policy, threadId: state.id })
				: rpc.request("thread/start", policy));
			if (typeof thread.thread?.id !== "string" || (state.id && thread.thread.id !== state.id)) throw new Error("Codex 未返回预期的会话 ID");
			state.id = thread.thread.id;
			turn.signal.throwIfAborted();
			accepting = true;
			const input = (text: string) => [{ type: "text", text, text_elements: [] }];
			const started = await rpc.request("turn/start", { threadId: state.id, input: input(prompt) });
			active = started.turn?.id;
			if (typeof active !== "string" || !active) throw new Error("Codex 未返回本轮 ID");
			if (early?.id === active) completed.resolve(early!);
			interrupt = () => rpc.request("turn/interrupt", { threadId: state.id, turnId: active }, 500);
			state.steer = async (text, onAccepted) => {
				await rpc.request("turn/steer", { threadId: state.id, expectedTurnId: active, input: input(text) }, undefined, onAccepted);
			};
			const ended = await Promise.race([completed.promise, process.untilExit()]);
			turn.signal.throwIfAborted();
			if (ended.status !== "completed") throw new Error("Codex 未成功完成（" + ended.status + "）");
			if (!final) out.flush();
			finished = true;
			return final || out.answer() || "Codex 本轮结束，没有文字结果。";
		}
		finished = true;
		return out.answer() || kind + " 本轮结束，没有文字结果。";
	} finally {
		state.steer = undefined;
		turn.signal.removeEventListener("abort", stop);
		await (abort ?? process.stop(finished));
	}
}

export async function startHarness(
	host: HarnessHost, kind: Harness, name: string, cwd: string, assignment: string,
	launch: (command: readonly string[], cwd: string, receive: (entry: Wire) => void) => HarnessProcess = harnessProcess,
) {
	if (!host.startAgent) throw new Error("这个会话没有 ctx.startAgent；需要 OMP v19.4.9 或更新版本");
	if (process.platform === "win32") throw new Error("外部子代理请在 WSL 或 Unix 版 OMP 中启动");
	const state: Vendor = {};
	const queue: string[] = [];
	let current: Turn | undefined;
	const messageText = (m: Message) => m.operator ? m.text : "[" + m.from + "] " + m.text;
	const run = async (prompt: string, turn: Turn) => {
		current = turn;
		try {
			const reports = [await runVendor(kind, state, cwd, prompt, turn, launch)];
			while (queue.length) {
				turn.signal.throwIfAborted();
				if (!state.id) throw new Error(kind + " 未返回会话 ID，排队消息没有送达");
				const next = queue.splice(0).join("\n\n");
				turn.append(user(next));
				reports.push(await runVendor(kind, state, cwd, next, turn, launch));
			}
			return reports.join("\n\n").slice(-MAX_TEXT);
		} catch (error) {
			if (queue.length && !turn.signal.aborted) throw new Error(String(error) + "；有排队消息未送达");
			throw error;
		} finally {
			current = undefined;
			queue.length = 0;
		}
	};
	const spec: HarnessSpec = {
		name, agent: kind, description: "调度台 · " + name, task: assignment, recordOperatorMessages: false,
		async onMessage(m) {
			// OMP 只把广播交给正在运行的 worker；直接返回会被 OMP 计作已投递。
			if (!current || current.signal.aborted) throw new Error("子代理正在结束，等它空闲后再发");
			const text = messageText(m);
			if (kind === "codex" && state.steer) {
				const receivingTurn = current;
				await state.steer(text, () => receivingTurn.append(user(text)));
				return;
			}
			if (queue.length >= 8) throw new Error("排队消息已满");
			queue.push(text);
			current.setActivity(kind + " · 指令已排队，当前轮结束后送达");
		},
		async onFollowUp(m, turn) {
			if (!state.id) throw new Error("原厂会话未建立；请另派子代理");
			const text = messageText(m);
			turn.append(user(text));
			return run(text, turn);
		},
	};
	return host.startAgent(spec, turn => run(assignment, turn));
}
