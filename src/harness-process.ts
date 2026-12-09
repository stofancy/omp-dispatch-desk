// 原厂 CLI 的 stdin/stdout 是协议通道。stderr 不进会话，避免把认证诊断或密钥写进历史。
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type Wire = Record<string, any>;

export function harnessProcess(command: readonly string[], cwd: string, receive: (entry: Wire) => void) {
	const child = spawn(command[0], command.slice(1), { cwd, stdio: "pipe", detached: true });
	// 保持读取，避免 stderr 写满堵住协议；不把未经筛选的厂商输出转交给其他模型。
	child.stderr.resume();
	child.stdin.on("error", () => {});
	const lines = createInterface({ input: child.stdout });
	let exited = false;
	let stopping: Promise<void> | undefined;
	const closed = new Promise<number | null>((resolve, reject) => {
		child.once("error", err => reject(new Error(command[0] + " 启动失败：" + ((err as NodeJS.ErrnoException).code ?? "unknown"))));
		child.once("exit", () => { exited = true; });
		child.once("close", resolve);
	});
	void closed.catch(() => {});
	let fail: (error: Error) => void;
	const invalid = new Promise<never>((_, reject) => { fail = reject; });
	void invalid.catch(() => {});
	lines.on("line", line => {
		if (!line.trim()) return;
		let entry: Wire;
		try {
			const parsed = JSON.parse(line);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("协议帧不是对象");
			entry = parsed;
		} catch {
			fail(new Error(command[0] + " 返回了无效的协议数据"));
			return;
		}
		try {
			receive(entry);
		} catch (error) {
			fail(error instanceof Error ? error : new Error(String(error)));
		}
	});

	const kill = (signal: NodeJS.Signals) => {
		if (!child.pid) return;
		try { process.kill(-child.pid, signal); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
	};
	// 正常终态先关输入，让原厂完成会话落盘；超时与取消才终止进程组。
	const waitForClose = (ms: number) => {
		let timer: ReturnType<typeof setTimeout>;
		return Promise.race([closed.then(() => true, () => true), new Promise<boolean>(resolve => {
			timer = setTimeout(() => resolve(false), ms);
		})]).finally(() => clearTimeout(timer));
	};
	const stop = (graceful = false) => stopping ??= (async () => {
		try {
			if (graceful) {
				child.stdin.end();
				if (await waitForClose(1500)) return;
			}
			// 进程组也包含 CLI 启动的普通子进程；不能只停读 stdout。
			kill("SIGTERM");
			await waitForClose(500);
		} finally {
			kill("SIGKILL");
			lines.close();
			child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
		}
	})();
	return {
		send(entry: Wire) {
			if (exited || !child.stdin.writable) throw new Error(command[0] + " 已断开");
			child.stdin.write(JSON.stringify(entry) + "\n");
		},
		closeInput() { child.stdin.end(); },
		wait: () => Promise.race([closed, invalid]),
		untilExit: () => Promise.race([closed.then(code => { throw new Error(command[0] + " 未完成就退出（" + code + "）"); }), invalid]),
		stop,
	};
}

export type HarnessProcess = ReturnType<typeof harnessProcess>;

export function harnessRpc(process: HarnessProcess, jsonrpc: boolean) {
	let seq = 0;
	const pending = new Map<number, (entry: Wire) => void>();
	const send = (entry: Wire) => process.send(jsonrpc ? { jsonrpc: "2.0", ...entry } : entry);
	return {
		async request(method: string, params: Wire, timeout = 15_000, onAccepted?: () => void) {
			const id = ++seq;
			const response = new Promise<Wire>(resolve => pending.set(id, entry => {
				resolve(entry);
				// 同一批 stdout 可能紧跟着输出该指令的回答；按帧顺序记录接受的指令。
				if (!entry.error) onAccepted?.();
			}));
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				send({ id, method, params });
				const deadline = timeout ? new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error(method + " 超时")), timeout);
				}) : new Promise<never>(() => {});
				const entry = await Promise.race([response, deadline, process.untilExit()]);
				if (entry.error) throw new Error(method + " 失败（" + String(entry.error.code ?? "unknown") + "）");
				return entry.result ?? {};
			} finally {
				clearTimeout(timer);
				pending.delete(id);
			}
		},
		notify(method: string, params?: Wire) { send({ method, ...(params ? { params } : {}) }); },
		reply(id: number | string, result: Wire) { send({ id, result }); },
		reject(id: number | string) { send({ id, error: { code: -32601, message: "Client method not supported" } }); },
		receive(entry: Wire) {
			if (entry.method || typeof entry.id !== "number") return false;
			pending.get(entry.id)?.(entry);
			return true;
		},
	};
}
