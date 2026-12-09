// 离线协议替身：真正走子进程/stdin/stdout，但不会调用任何模型、凭证或网络。
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const [kind, log, scenario, ...args] = process.argv.slice(2);
const thread = kind + "-session";
const send = (o: object) => { process.stdout.write(JSON.stringify(o) + "\n"); };
const mark = (o: object) => appendFileSync(log, JSON.stringify(o) + "\n");
const lines = createInterface({ input: process.stdin });
mark({ kind, pid: process.pid, args });
let pending: any;
const rpc = (id: number, result: object) => send({ jsonrpc: "2.0", id, result });
const codexDone = (text: string, status = "completed") => {
	send({ method: "item/completed", params: { threadId: thread, turnId: "turn", item: { type: "agentMessage", text } } });
	send({ method: "turn/completed", params: { threadId: thread, turn: { id: "turn", status } } });
};
const agyDone = (text: string) => {
	send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: thread, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
	rpc(pending.id, { stopReason: "end_turn" });
};

lines.on("line", line => {
	const e = JSON.parse(line);
	mark(e);
	if (kind === "claude") {
		const prompt = e.message.content[0].text;
		const sid = scenario === "session-drift" && args.includes("--resume") ? "other-session" : thread;
		send({ type: "system", subtype: "init", session_id: sid });
		send({ type: "stream_event", event: { delta: { type: "text_delta", text: prompt + "…" } } });
		setTimeout(() => {
			send({ type: "result", subtype: "success", is_error: false, session_id: sid, result: "Claude: " + prompt });
			lines.close();
		}, 125);
		return;
	}
	switch (e.method) {
		case "initialize": rpc(e.id, { protocolVersion: 1, agentCapabilities: { loadSession: true } }); break;
		case "thread/start": case "thread/resume": rpc(e.id, { thread: { id: thread } }); break;
		case "session/new": rpc(e.id, { sessionId: thread }); break;
		case "session/load": {
			send({ method: "session/update", params: { sessionId: thread, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "旧历史重放" } } } });
			rpc(e.id, {});
			break;
		}
		case "turn/start": {
			const text = e.params.input[0].text;
			send({ method: "item/agentMessage/delta", params: { threadId: "other", turnId: "turn", delta: "其他会话" } });
			if (scenario === "early") codexDone(text);
			rpc(e.id, { turn: { id: "turn" } });
			if (scenario === "early" || scenario === "steer" || scenario === "steer-denied" || scenario === "cancel") return;
			if (scenario === "disconnect") process.exit(0);
			codexDone("Codex: " + text, scenario === "failed" ? "failed" : "completed");
			break;
		}
		case "turn/steer": {
			if (scenario === "steer-denied") {
				send({ id: e.id, error: { code: -32602, message: "Turn cannot be steered" } });
				codexDone("初始任务完成");
			} else {
				// 同一个 stdout 数据块：先收回执，再收回答和终态。
				process.stdout.write([
					{ id: e.id, result: { turnId: "turn" } },
					{ method: "item/completed", params: { threadId: thread, turnId: "turn", item: { type: "agentMessage", text: "Codex: " + e.params.input[0].text } } },
					{ method: "turn/completed", params: { threadId: thread, turn: { id: "turn", status: "completed" } } },
				].map(frame => JSON.stringify(frame) + "\n").join(""));
			}
			break;
		}
		case "turn/interrupt": rpc(e.id, {}); break;
		case "session/prompt": {
			pending = e;
			if (scenario === "cancel") return;
			const options = scenario === "perm-no-options"
				? []
				: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }];
			send({ jsonrpc: "2.0", id: "ask", method: "session/request_permission", params: { sessionId: thread, options } });
			break;
		}
		case "session/cancel": break;
		default:
			if (e.id === "ask") {
				if (scenario === "perm-empty" || scenario === "perm-no-options") rpc(pending.id, { stopReason: "end_turn" });
				else setTimeout(() => agyDone("AGY: " + pending.params.prompt[0].text), 125);
			}
	}
});
