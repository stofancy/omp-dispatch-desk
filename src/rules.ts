// 程序行为的可调参数（数据目录 config.json 的 rules 段）：离开提示、子代理久未交回提示、外部消息成批送的时机、看板标缺产出的起始日期
import { existsSync, readFileSync } from "node:fs";
import { logError } from "./table";
import { CONFIG } from "./paths";

export interface RuleSettings {
	away_hours: number; // 用户隔多久再发话算「离开后回来」；0 = 不提示
	stall_minutes: number; // 子代理多久没交回就提示用户并标在固定区（提示之后每次间隔翻倍，不叫醒主会话）；0 = 不提示
	inbox_quiet_seconds: number; // 马上送的消息：对方停这么久没再发就送
	inbox_max_seconds: number; // 马上送的消息：对方一直在发，最多等这么久
	inbox_dm_minutes: number; // 私信：最早一条等这么久成批送（带「紧急」等字样的马上送）
	inbox_digest_minutes: number; // 攒着的消息：没有马上送的、用户也没说话，最晚等这么久单独送
	outputs_since: string; // 看板从哪个本地日期起标记缺正式产出
}

const DEFAULTS: RuleSettings = {
	away_hours: 2,
	stall_minutes: 15,
	inbox_quiet_seconds: 60,
	inbox_max_seconds: 300,
	inbox_dm_minutes: 5,
	inbox_digest_minutes: 30,
	outputs_since: "",
};
type NumKey = { [K in keyof RuleSettings]: RuleSettings[K] extends number ? K : never }[keyof RuleSettings];

// config.json 和外部事件源共用，写错一处不能让主会话丢掉规则：读不了或类型不对就用默认值
export function settings(reportErrors = true): RuleSettings {
	let raw: Record<string, unknown> = {};
	try {
		if (existsSync(CONFIG)) raw = (JSON.parse(readFileSync(CONFIG, "utf8")) as { rules?: Record<string, unknown> }).rules ?? {};
	} catch (err) {
		if (reportErrors) logError("config.json", err);
	}
	const num = (k: NumKey) => (Number.isFinite(raw[k]) && (raw[k] as number) >= 0 ? (raw[k] as number) : DEFAULTS[k]);
	const outputsSince = typeof raw.outputs_since === "string" ? raw.outputs_since.trim() : "";
	return {
		away_hours: num("away_hours"),
		stall_minutes: num("stall_minutes"),
		inbox_quiet_seconds: num("inbox_quiet_seconds"),
		inbox_max_seconds: num("inbox_max_seconds"),
		inbox_dm_minutes: num("inbox_dm_minutes"),
		inbox_digest_minutes: num("inbox_digest_minutes"),
		outputs_since: /^\d{4}-\d{2}-\d{2}$/.test(outputsSince) ? outputsSince : DEFAULTS.outputs_since,
	};
}
