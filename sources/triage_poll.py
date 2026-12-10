"""分拣（常驻服务每分钟跑一次）：消息源写进 inbox/raw 的外部消息，放够两分钟后每条定一个去向——
丢掉（只记 state/triage.jsonl）、记进任务（lines/<任务>/inbox.jsonl，不叫醒谁）、叫醒主会话（写进 inbox/new）。
私信、@你、任务登记的频道和 thread 一样要过这一步：归不归任务、要不要叫醒都由这里判，不由消息源按「紧急」直送。

Slack 消息另补对话上下文给模型（只读）：你在这段私信或 thread 里最后说的话、隔了几分钟、thread 是不是你发起的。
你正在那段对话里（10 分钟内说过话）时，对方的「看我回复」「合理吗」不用再叫醒主会话。
"""
import re
import sys
import time

from inbox import CONFIG, TRIAGE, drain, health

LIVE_WINDOW_S = 3600  # 往回看这么久找你最后说的话


def slack_context(evs, api=None, me=None):
    """每条 Slack 消息的对话上下文：{operator_said, operator_minutes_before, started_by_operator}；读不到就是空的。同一段对话只读一次。"""
    if api is None:
        # 批次里没有 Slack 消息就不碰 slack_poll（它导入时读令牌文件）；读不到令牌也不挡分拣，按原消息继续
        if not CONFIG.get("slack") or not any(e.get("source") == "slack" for e in evs):
            return [{} for _ in evs]
        try:
            import slack_poll
        except Exception:
            return [{} for _ in evs]
        api, me = slack_poll.api, slack_poll.ME
    cache = {}
    out = []
    for e in evs:
        m = re.search(r"/archives/(\w+)/p(\d{16})(?:\?thread_ts=([\d.]+))?", e.get("link") or "") if e.get("source") == "slack" else None
        if not m:
            out.append({})
            continue
        ch, p, thread = m.groups()
        ts = float(f"{p[:10]}.{p[10:]}")
        k = (ch, thread)
        if k not in cache:
            try:
                if thread:
                    cache[k] = api("conversations.replies", channel=ch, ts=thread, limit=200).get("messages", [])
                elif ch.startswith("D"):
                    cache[k] = api("conversations.history", channel=ch, oldest=f"{ts - LIVE_WINDOW_S:.6f}", limit=200).get("messages", [])
                else:
                    cache[k] = []
            except Exception:
                cache[k] = []
        msgs = cache[k]
        if not msgs and not thread and not ch.startswith("D"):
            out.append({})
            continue
        mine = [x for x in msgs if x.get("user") == me and float(x["ts"]) < ts]
        ctx = {}
        if thread and msgs and float(msgs[0]["ts"]) == float(thread) and msgs[0].get("user") == me:
            ctx["started_by_operator"] = True
        if mine:
            last = max(mine, key=lambda x: float(x["ts"]))
            ctx["operator_said"] = (last.get("text") or "")[:300]
            ctx["operator_minutes_before"] = int((ts - float(last["ts"])) // 60)
        out.append(ctx)
    return out


if __name__ == "__main__":
    if TRIAGE is None:
        sys.exit(0)
    try:
        counts = drain(slack_context)
    except Exception as exc:
        health("triage", "分拣", 60, error=exc)
        print(f"{time.strftime('%F %T')} triage: {exc}", file=sys.stderr)
        sys.exit(1)
    health("triage", "分拣", 60)
    if counts:
        print(f"{time.strftime('%F %T')} " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
