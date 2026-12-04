// 实时推送把「没绑任务的配置频道里 @ 组的消息」交给 slack_poll.py 分拣的条件。轮询接不住的，推送照旧直送。
export const POLL_WINDOW_S = 7 * 86400; // 和 slack_poll.py 的 THREAD_WINDOW 一致

// cursors：state/slack-cursor.json 的内容（没有就 undefined）。频道还没有游标（升级后第一轮之前）、或 thread 父帖早于回看范围，轮询读不到
export function pollTakesOver(cursors: Record<string, unknown> | undefined, channel: string, threadTs: string | undefined, nowS: number): boolean {
	if (!cursors || !(channel in cursors)) return false;
	return !threadTs || nowS - Number(threadTs) < POLL_WINDOW_S - 3600;
}
