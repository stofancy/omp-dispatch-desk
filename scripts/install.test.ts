import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const OLD = "[Unit]\nDescription=omp-dispatch-desk legacy source\n";
const CRON = "PATH=/usr/bin\n# 调度台外部消息源\n*/5 * * * * cd /repo/sources && flock -n /data/logs/pr.lock python3 pr_poll.py\n17 9 * * * unrelated-job\n";
const KEPT = "PATH=/usr/bin\n17 9 * * * unrelated-job\n";

// 真正执行 bun scripts/install.ts；所有系统命令都在封闭 PATH 中用替身接收。
// 每次独立 HOME/XDG/DISPATCH_DESK_HOME，没有网络、真实 systemd、cron 或通知源。
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "install-"));
	const bin = join(dir, "bin"), data = join(dir, "data"), xdg = join(dir, "config");
	const units = join(xdg, "systemd/user"), calls = join(dir, "calls.jsonl"), state = join(dir, "systemd.json");
	for (const path of [bin, data, units]) mkdirSync(path, { recursive: true });
	writeFileSync(join(data, "config.json"), "{}");
	for (const name of ["slack", "feishu"]) writeFileSync(join(units, `dispatch-desk-${name}.service`), OLD);
	writeFileSync(join(dir, "cron"), CRON);
	writeFileSync(state, "{}");
	writeFileSync(calls, "");
	symlinkSync(process.execPath, join(bin, "bun"));
	const stub = join(dir, "command.ts");
	writeFileSync(stub, `#!${process.execPath}\n` + `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
const dir = process.env.FIXTURE!;
const name = basename(process.argv[1]), args = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify([name, ...args]) + "\\n");
const stateFile = join(dir, "systemd.json");
const state = JSON.parse(readFileSync(stateFile, "utf8"));
if (name === "omp") console.log(JSON.stringify({ npm: [{ name: "omp-dispatch-desk", path: ${JSON.stringify(ROOT)} }] }));
else if (name === "systemctl") {
  const action = args[1];
  if (state.fail === action) { console.error("injected " + action + " failure"); process.exit(1); }
  if (action === "restart") {
    state.LoadState = "loaded"; state.ActiveState = "active"; state.SubState = "running";
    state.UnitFileState = "enabled"; state.MainPID = "12345";
    state.FragmentPath = join(dir, "config/systemd/user/dispatch-desk.service");
    state.DropInPaths = ""; state.NeedDaemonReload = "no";
    writeFileSync(stateFile, JSON.stringify({ ...state, ...state.afterRestart }));
    mkdirSync(join(dir, "data/state"), { recursive: true });
    writeFileSync(join(dir, "data/state/service.json"), JSON.stringify({ app: "dispatch-desk", pid: 12345 }));
  } else if (action === "show") {
    for (const key of ["LoadState", "ActiveState", "SubState", "UnitFileState", "MainPID", "FragmentPath", "DropInPaths", "NeedDaemonReload"]) console.log(key + "=" + (state[key] ?? ""));
  }
} else if (name === "crontab") {
  if (args[0] === "-l") process.stdout.write(readFileSync(join(dir, "cron"), "utf8"));
  else if (args[0] === "-") writeFileSync(join(dir, "cron"), readFileSync(0, "utf8"));
  else process.exit(2);
} else if (name !== "ss") { console.error("unexpected command " + name); process.exit(2); }
`, { mode: 0o755 });
	for (const command of ["omp", "python3", "gh", "flock", "lark-cli", "systemctl", "crontab", "ss"]) writeFileSync(join(bin, command), readFileSync(stub), { mode: 0o755 });
	const commands = () => readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as string[]);
	const update = (patch: Record<string, unknown>) => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, "utf8")), ...patch }));
	const intact = () => {
		for (const name of ["slack", "feishu"]) expect(readFileSync(join(units, `dispatch-desk-${name}.service`), "utf8")).toBe(OLD);
		expect(readFileSync(join(dir, "cron"), "utf8")).toBe(CRON);
	};
	async function run(answers: { deploy?: boolean; takeover?: boolean; remove?: boolean; dry?: boolean; beforeRemove?: (prompt: string) => void } = {}) {
		const child = Bun.spawn([process.execPath, "scripts/install.ts", ...(answers.dry ? ["--dry-run"] : [])], {
			cwd: ROOT, env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: xdg, XDG_DATA_HOME: join(dir, "xdg-data"), DISPATCH_DESK_HOME: data, PATH: bin, FIXTURE: dir },
			stdin: "pipe", stdout: "pipe", stderr: "pipe",
		});
		let output = "", pending = "";
		const timeout = setTimeout(() => child.kill(), 10_000);
		const stderr = new Response(child.stderr).text();
		try {
			for await (const chunk of child.stdout) {
				const text = new TextDecoder().decode(chunk);
				output += text; pending += text;
				if (!pending.includes("确认？[y/N] ")) continue;
				let answer = false;
				if (pending.includes("部署统一常驻服务：")) answer = !!answers.deploy;
				else if (pending.includes("确认消息源已接管：")) answer = !!answers.takeover;
				else if (pending.includes("移除旧的推送服务：") || pending.includes("移除 crontab 里的定时补读：")) {
					answers.beforeRemove?.(pending); answer = !!answers.remove;
				}
				child.stdin.write(answer ? "y\n" : "n\n");
				child.stdin.flush(); pending = "";
			}
			return { code: await child.exited, output: output + await stderr };
		} finally { clearTimeout(timeout); child.stdin.end(); if (child.exitCode === null) { child.kill(); await child.exited; } }
	}
	return { dir, data, units, bin, calls: commands, update, intact, run, close: () => rmSync(dir, { recursive: true, force: true }) };
}

async function withFixture(work: (f: ReturnType<typeof fixture>) => Promise<void>) {
	const f = fixture();
	try { await work(f); } finally { f.close(); }
}

test("拒绝部署且无替代服务：不能确认或清理旧入口", () => withFixture(async f => {
	const result = await f.run({ takeover: true, remove: true });
	expect(result.code).toBe(0); expect(result.output).toContain("跳过旧服务和 crontab 清理");
	expect(result.output).not.toContain("确认消息源已接管："); f.intact();
	expect(f.calls().some(c => c.includes("disable") || c[0] === "crontab")).toBe(false);
}));

test("部署成功仍须人工确认接管；重跑拒绝部署仍能备份并清理已验证服务", () => withFixture(async f => {
	expect((await f.run({ deploy: true, remove: true })).code).toBe(0); f.intact();
	const result = await f.run({ takeover: true, remove: true });
	expect(result.code).toBe(0);
	for (const name of ["slack", "feishu"]) {
		expect(existsSync(join(f.units, `dispatch-desk-${name}.service`))).toBe(false);
		const backup = readdirSync(f.data).find(n => n.startsWith(`dispatch-desk-${name}.service.bak.`))!;
		expect(readFileSync(join(f.data, backup), "utf8")).toBe(OLD);
	}
	expect(readFileSync(join(f.dir, "cron"), "utf8")).toBe(KEPT);
	const backup = readdirSync(f.data).find(n => n.startsWith("crontab.bak."))!;
	expect(readFileSync(join(f.data, backup), "utf8")).toBe(CRON);
	expect(f.calls().filter(c => c.includes("restart"))).toHaveLength(1);
	expect((await f.run({ takeover: true, remove: true })).code).toBe(0);
	expect(f.calls().filter(c => c.includes("disable"))).toHaveLength(2);
	expect(f.calls().filter(c => c[0] === "crontab" && c[1] === "-")).toHaveLength(1);
}));

for (const action of ["daemon-reload", "enable", "restart"]) test(`${action} 失败时不清理`, () => withFixture(async f => {
	f.update({ fail: action });
	const result = await f.run({ deploy: true, takeover: true, remove: true });
	expect(result.code).toBe(1); expect(result.output).toContain(`injected ${action} failure`); f.intact();
}));

for (const patch of [{ ActiveState: "failed" }, { SubState: "auto-restart" }, { UnitFileState: "disabled" }, { MainPID: "777" }, { FragmentPath: "/other/service" }, { DropInPaths: "/override.conf" }, { NeedDaemonReload: "yes" }]) {
	test(`服务身份检查失败时保留旧入口 ${JSON.stringify(patch)}`, () => withFixture(async f => {
		f.update({ afterRestart: patch });
		const result = await f.run({ deploy: true, takeover: true, remove: true });
		expect(result.output).toContain("跳过旧服务和 crontab 清理");
		expect(result.output).not.toContain("确认消息源已接管："); f.intact();
	}));
}

test("确认接管后仍能逐项拒绝清理", () => withFixture(async f => {
	expect((await f.run({ deploy: true, takeover: true })).code).toBe(0); f.intact();
}));

test("等待清理确认时服务失效，立即停止且不写备份", () => withFixture(async f => {
	const result = await f.run({ deploy: true, takeover: true, remove: true, beforeRemove: () => f.update({ ActiveState: "failed" }) });
	expect(result.code).toBe(1); expect(result.output).toContain("统一服务须已启用且正在运行"); f.intact();
	expect(readdirSync(f.data).filter(n => n.includes(".bak."))).toEqual([]);
}));

test("dry-run 展示有条件的清理计划且零变更，不要求当前已部署", () => withFixture(async f => {
	const result = await f.run({ dry: true });
	expect(result.code).toBe(0); expect(result.output).toContain("仅在统一服务身份检查通过且已确认实际接管后执行");
	expect(result.output).toContain("预览结束"); f.intact();
	expect(existsSync(join(f.units, "dispatch-desk.service"))).toBe(false);
	expect(f.calls().every(c => c[0] !== "systemctl" && (c[0] !== "crontab" || c[1] === "-l"))).toBe(true);
	expect(readdirSync(f.data)).toEqual(["config.json"]);
}));

for (const [name, damage] of [
	["缺少运行状态", (f: ReturnType<typeof fixture>) => rmSync(join(f.data, "state/service.json"))],
	["损坏运行状态", (f: ReturnType<typeof fixture>) => writeFileSync(join(f.data, "state/service.json"), "{")],
	["错误应用身份", (f: ReturnType<typeof fixture>) => writeFileSync(join(f.data, "state/service.json"), '{"app":"other","pid":12345}')],
	["单元属于其他路径", (f: ReturnType<typeof fixture>) => writeFileSync(join(f.units, "dispatch-desk.service"), OLD)],
	["systemd 查询失败", (f: ReturnType<typeof fixture>) => f.update({ fail: "show" })],
] as const) test(`${name}：即使有旧健康记录也不放行`, () => withFixture(async f => {
	expect((await f.run({ deploy: true })).code).toBe(0);
	mkdirSync(join(f.data, "state/health"), { recursive: true });
	writeFileSync(join(f.data, "state/health/service.json"), JSON.stringify({ ok_at: new Date().toISOString(), every_s: 60 }));
	damage(f);
	const result = await f.run({ takeover: true, remove: true });
	expect(result.output).toContain("跳过旧服务和 crontab 清理");
	expect(result.output).not.toContain("确认消息源已接管："); f.intact();
}));

test("同意本次部署并明确验证后可直接清理", () => withFixture(async f => {
	const result = await f.run({ deploy: true, takeover: true, remove: true });
	expect(result.code).toBe(0);
	expect(readFileSync(join(f.dir, "cron"), "utf8")).toBe(KEPT);
	expect(f.calls().filter(c => c.includes("disable"))).toHaveLength(2);
}));

test("最后一步前配置改变时保留 cron；已完成的旧单元备份仍在", () => withFixture(async f => {
	const result = await f.run({ deploy: true, takeover: true, remove: true, beforeRemove: prompt => {
		if (prompt.includes("移除 crontab")) writeFileSync(join(f.data, "config.json"), '{"reminders":{}}');
	} });
	expect(result.code).toBe(1); expect(result.output).toContain("配置在安装期间改变");
	expect(readFileSync(join(f.dir, "cron"), "utf8")).toBe(CRON);
	expect(readdirSync(f.data).filter(n => n.includes(".bak.")).length).toBe(2);
	expect(f.calls().some(c => c[0] === "crontab" && c[1] === "-")).toBe(false);
}));

test("缺少 flock 在部署或清理前退出", () => withFixture(async f => {
	rmSync(join(f.bin, "flock"));
	const result = await f.run({ deploy: true, takeover: true, remove: true });
	expect(result.code).toBe(1); expect(result.output).toContain("请先安装 omp、bun、python3、gh、flock");
	f.intact(); expect(f.calls()).toEqual([]);
}));
