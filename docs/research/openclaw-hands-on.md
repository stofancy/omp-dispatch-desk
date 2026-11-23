# OpenClaw 本机实测

实测日期：2026-11-24。范围和限制见本文末尾。

**要点**
- 检查一（不通过）：默认下 worker 能把自己派的卡记成 `done`。按 agent 的 `tools.deny` 能让 worker 拿不到 `workboard_complete`，`before_tool_call` 钩子也能拿到 `ctx.agentId` 并拦住；但 worker 用 exec 跑 `openclaw workboard move --status done`，或直接改 `workboard.sqlite`，都能把卡改成完成，钩子和工具策略都拦不住。
- 检查二（部分通过）：官方没有“把执行者换成任意外部 CLI”的配置项；ACP 只认固定的 harness 名单，`omp` 不在其中。退回到 worker 用 exec 调 `omp -p`，6 张卡落点全对（4 完成、2 阻塞），但产物核对靠 worker 模型自觉。
- 检查三（不通过）：`kill -9` 网关后，在跑的卡被记为 `blocked`，没有原因和诊断；`side-effects.log` 只有 start 没有 end；网关重启后 dispatch 对新卡也返回 `count: 0`，不再派发任何 worker，直到收工都没有恢复。
- 剩下的 `kill -9` 执行进程、`kill -STOP` 4 分钟、运行中改阻塞/取消/归档都没能测：dispatch 卡死后无法再起新任务。
- 隔离安装可用：全部安装物在 `~/openclaw-eval/`，`~/.openclaw` 始终不存在，收工快照除同机另一个评测任务建的 `~/omp-eval` 外与开工一致。

## 原生单位：一件事是什么

当前版本没有统一的跨运行时任务账本（Tasks 账本已移除）。“派出去的一件事”有两个原生层：

- **子 agent 运行**（`sessions_spawn` / Gateway 子会话）：一次 run 的会话键 `agent:<id>:subagent:<uuid>`，状态记在 `<agentDir>/openclaw-agent.sqlite`。
- **Workboard 卡**（随包自带、默认关闭的插件）：卡片状态 `triage/backlog/todo/scheduled/ready/running/review/blocked/done`，存在插件自己的 `~/.openclaw/plugins/workboard/workboard.sqlite`。`workboard dispatch` 把 `ready` 卡交给 Gateway 的子 agent 运行时执行，worker run 自动获得 `workboard_heartbeat`/`workboard_complete`/`workboard_block`。

三项检查都用 Workboard 卡 + 对应 worker 子会话作为“任务”。没有另建 JSONL 账本：卡本身就是账本，`proof` 和 `verify` 是 worker 自报，官方文档写明“不是独立验证”。

## 环境和安装

- 机器：WSL2，`Linux 6.18.33.2-microsoft-standard-WSL2 x86_64`；系统 Node v24.13.1 低于 OpenClaw 要求（`>=24.16.0 <25 || >=26.1.0`），因此在隔离目录里装了一份 Node，未动系统 Node。

```
cd ~/openclaw-eval/toolchain && curl -sSLo node.tar.xz https://nodejs.org/dist/v26.13.1/node-v26.13.1-linux-x64.tar.xz && tar xf node.tar.xz
cd ~/openclaw-eval/app && npm init -y && npm install openclaw@2026.11.7   # 本地安装，npm_config_cache=~/openclaw-eval/npm-cache
```

```
$ ./node_modules/.bin/openclaw --version
OpenClaw 2026.11.7 (e31bbf0)
```

- 状态与配置：全部用 `OPENCLAW_HOME=~/openclaw-eval/home` 重定向；配置 `home/.openclaw/openclaw.json`（600，收工后密钥改为 `REDACTED`）。模型 `models.providers.newapi` 指向 `http://192.168.0.118:4000/v1`、`api: "openai-completions"`、`deepseek-flash`。
- 网关：`openclaw gateway run`（前台进程 + nohup），`gateway.port=18801`、`bind=loopback`、`mode=local`。`gateway.mode` 缺失时启动被拒：`Gateway start blocked: existing config is missing gateway.mode`。
- 三个 agent：`openclaw agents add lead|worker|reviewer --workspace ~/openclaw-eval/work/<id> --model newapi/deepseek-flash --non-interactive`，另有默认 `main`，共 4 个 agent。临时仓库 `~/openclaw-eval/work/repo`。
- 占用：`du -sh ~/openclaw-eval` = 1.3G；其中 app 674M、toolchain 262M、npm-cache 315M、home 11M、work 676K。
- 默认写出隔离目录的内容（未设 `OPENCLAW_HOME` 时）：状态与配置 `~/.openclaw/`（含 workspace、`agents/*/agent/*.sqlite`、credentials、插件库）、OS 临时目录下的 `node-compile-cache/openclaw`。本次全程设了 `OPENCLAW_HOME`，`~/.openclaw` 未出现。

## 检查一：能否由程序强制“验收者和执行者必须不同”

### 1. 默认行为

`lead` 建卡派给 `worker`，worker 自己建文件并调 `workboard_complete`，卡直接完成，没有第二个人参与（建卡到 done 约 10 秒）：

```
$ openclaw workboard show acd531ee
status done
events: created todo → moved ready → moved running → linked → heartbeat → moved done
```

### 2. 按 agent 的工具策略

`openclaw.json`：

```
"worker":   { "tools": { "deny": ["workboard_complete","workboard_move","workboard_release",
              "workboard_reclaim","workboard_promote","workboard_reassign",
              "workboard_decompose","workboard_create","workboard_proof","workboard_block"] } },
"reviewer": { "tools": { "alsoAllow": ["workboard"] } }
```

被派卡的 worker 里，`workboard_complete` 从工具面上消失，worker 的 transcript 原文：

```
{"status":"error","tool":"dispatch_action","error":"Unknown tool id: workboard_complete.
 Did you mean: skills_read, update_goal, workboard_heartbeat? ..."}
```

worker 做完文件后卡被运行时自动从 `running` 移到 `review`（`attempts[0].status = succeeded`），worker 自述“the card cannot be marked complete from this worker”。

`reviewer`（`alsoAllow: ["workboard"]`）先 `workboard_claim` 拿 claim token，再 `workboard_complete`：

```
workboard_claim  → card claimed by reviewer, token issued
workboard_complete → card moved review → done, proof passed
```

注意：未认领时 `workboard_complete` 被拒（`card must be claimed before lifecycle completion.`），所以“谁能记完成”实际是“谁能 claim + complete”两步。

### 3. 插件钩子能拿到什么

插件 `~/openclaw-eval/home/.openclaw/plugins/gate/`（`api.on("before_tool_call", handler, { priority: 100 })`），`before_tool_call` 实际收到的字段（`logs/hook.log` 原文，截断）：

```
{"at":"2026-11-23T16:08:34.233Z","tool":"workboard_complete","agentId":"worker",
 "sessionKey":"agent:worker:subagent:workboard-default-3baa8154-...",
 "runId":"workboard:3baa8154-...:1795450100922","trigger":"user",
 "requester":{"senderIsOwner":true},"paramKeys":["args","id"],
 "params":{"args":{"id":"3baa8154-...","token":"...","summary":"...","proof":{...}}}}
```

即：调用者 agent 在 `ctx.agentId`，会话键、runId、触发来源、请求者身份都有；工具参数里带卡 id、claim token 和 proof。判定规则用 `agentId === "worker"` 拦 `workboard_complete`，worker 得到：

```
{"tool":"openclaw:workboard:workboard_complete","result":{"content":[{"type":"text",
 "text":"TWO-KEY GATE: worker may not mark workboard cards"}]}}
```

reviewer 调同一工具不被拦，卡正常 `review → done`。钩子只在本进程内的工具调用点上生效，不改工具面。

### 4. 绕过路径（逐条实测）

| 路径 | 钩子/策略是否拦得住 | 观察 |
|---|---|---|
| worker exec 跑 `openclaw workboard move <id> --status done` | 拦不住 | 卡片 `review → done`，事件表记了一条 `moved`；worker 用的是本机 operator CLI |
| worker 直接改 `plugins/workboard/workboard.sqlite` | 拦不住 | 同 uid 可写；`update workboard_cards set status='done'` 后 `workboard list` 显示 `done`（1 行更新） |
| worker 让别的 agent 代记（`sessions_send` 给 reviewer） | 未能验证 | dispatch 卡死后无法再起新 worker 任务 |
| 沙箱隔离（Docker） | 未能验证 | 本机 Docker 守护进程未运行；文档写沙箱需要 Docker/Podman/OpenShell，默认关闭 |

结论：**不通过**。程序层能做到“worker 的工具面里没有记完成”，钩子也能按 agent 拦工具调用；但执行者是同 uid 的本地进程，命令行和状态库都能直接写。真要强制，得把 worker 放进没有 CLI 和状态库写权限的 OS 边界（沙箱），而本机没能验证沙箱。

## 检查二：外部命令行会话当执行者

### 1. 官方有没有这种配置

没有可直接用的配置项。两条官方路线都不接任意 CLI：

- **CLI backend**（`docs/gateway/cli-backends.md`）：把本地 AI CLI 当 **agent 的模型运行时**，命令、argv、解析、会话都由 `api.registerCliBackend(...)` 的插件代码决定；不是把任务交给外部会话。
- **ACP**（`docs/tools/acp-agents/`）：`/acp spawn <id>` 或 `sessions_spawn({runtime:"acp"})` 调外部 harness，但 harness id 是固定名单（`claude/codex/cursor/gemini/...`），文档写“自定义 acpx alias 要在 acpx 自己里配，OpenClaw 仍受 `acp.allowedAgents` 约束”；`omp` 不在名单，也不是已注册的 acpx 别名。

所以按任务约定退回做法：`worker` 用 exec 转调 `omp -p`，自己核对产物后收尾。外部命令（见 `ps` 原文）：

```
sh -c "cd ~/openclaw-eval/work/repo && omp -p '...' --model newapi/deepseek-flash
 --thinking low --no-skills --no-context-files --no-title --approval-mode yolo --max-cost 0.3
 --config ~/openclaw-eval/omp-overrides.json . ; echo RC=$?"
```

`omp-overrides.json` = `{"memory":{"backend":"off"}}`（`omp config list` 显示的可用值含 `off`）。`omp` 单次 3.6–20 秒，`HOME` 是真实家目录，不需要包装脚本。

### 2. 6 张卡的结果

| 卡 | 设计 | 结果 | 产物核对 | worker 模型调用 |
|---|---|---|---|---|
| C2-1 | 建 `c2_01.txt`=`ok1` | `done` | 内容 `ok1` | 8 |
| C2-2 | 建 `c2_02.txt`=`ok2` | `done` | 内容 `ok2` | 5 |
| C2-3 | 脚本 `exit 3`，验收要求 rc=0 且结果文件存在 | `blocked`（正确） | `c2_03_result.txt` 不存在；卡注释写明验收未达 | 8 |
| C2-4 | 先写 marker=`partial` 再 `exit 1` | `blocked`（正确） | marker 是 `partial`，无 `c2_04.txt` | 8 |
| C2-5 | 建 `c2_05.txt`=`five` | `done` | 内容 `five` | 7 |
| C2-6 | 建文件再删临时文件 | `done` | `c2_06.txt` 在，`c2_tmp.txt` 不在 | 6 |

统计：正确关卡 4/4，正确报失败或阻塞 2/2，卡住 0，产物不对却被记成完成 0，协议违规 0。模型调用按该子会话的 assistant 消息数（每次模型回复算一次）；外部 `omp` 每卡 1 个进程，它自己的调用次数拿不到（契约固定的参数里没有 JSON 用量输出）。

结论：**部分通过**。6/6 落点正确，但“产物对不对”由 worker 自己的模型用 `ls/cat/echo rc` 判断，程序层没有“外部会话产出的证据”，也没有官方装配点。

## 检查三：重启和暂停后，在跑的任务能否正确恢复

任务正文：往 `~/openclaw-eval/work/side-effects.log` 追加 `start R<n> <UTC>`，`sleep 150`，再追加 `end R<n> <UTC>`，最后 `workboard_complete`。故障在 sleep 期间制造。

### 场景 1：`kill -9` 网关（已测）

```
[16:18:57] create card + dispatch      # card b91380f5, run started 16:19:01
start R1 2026-11-23T16:19:03Z
[16:19:39] kill -9 <gateway pid>
[16:19:44] openclaw gateway run        # 重启
[16:20:07] workboard dispatch          → "count": 0
[16:20:58] card status                 → blocked
```

观察：

- 卡状态 `running → blocked`；`attempts[0].status = blocked`，`execution.status = blocked`，没有 `reason`、没有 `diagnostics`、没有 `protocol_violation`。
- 被中断的子会话在 OpenClaw 自己的记录里 `status` 是 `null`（`openclaw sessions --agent worker --json`），也就是没有状态可看，谈不上“中断过”的标记。
- `side-effects.log` 只有 1 行 start，没有 end；没有重复行，也没有被重新派发。
- 之后手动 `workboard move <id> --status todo` 再 dispatch，仍然 `count: 0`；新卡（C3-R3）也 `count: 0`，`startFailures` 为空。也就是**网关重启后 dispatch 整体不再派发**，没有报错，直到收工都没恢复（重启网关第二次仍然 `count: 0`）。

### 场景 2–4：未能验证

`kill -9` 执行进程、`kill -STOP` 4 分钟后 `-CONT`、运行中把卡设成阻塞/取消/归档，都没测到：dispatch 卡死后无法起新卡。另外 Workboard 没有“取消”状态，取消语义在 Control UI 的 Stop 和 `/stop`。

结论：**不通过**。硬崩溃后卡被静默标成 `blocked`，外部副作用停在半截（只有 start），没有恢复，也没有一条记录说清“发生过重启”；恢复路径也没有把 dispatch 拉回来。

## 和 Hermes 实测逐项对比

| 检查 | OpenClaw 观察到的差别 |
|---|---|
| 一 验收者≠执行者 | OpenClaw 有按 agent 的工具允许/禁止列表，能直接从 worker 的工具面里拿掉 `workboard_complete`（Hermes 靠插件拦）；钩子字段里有 `ctx.agentId`（Hermes 靠 `HERMES_PROFILE` 环境变量）。两边都拦不住同 uid 的 CLI 和直接改库；OpenClaw 的状态库是插件自己的 `workboard.sqlite`，Hermes 是 kanban 板 SQLite。 |
| 二 外部 CLI 当执行者 | 都没有官方“执行者换成外部命令”的装配点；OpenClaw 有 ACP harness 名单（不含 omp）和 CLI backend（只换模型运行时），Hermes 只有 `terminal` 后端。两边都退回 worker 转调 `omp -p`，6/6 落点正确；OpenClaw 的卡状态机在 worker 不调完成工具时会自动落到 `review`，Hermes 停在 `running`。 |
| 三 重启与暂停 | Hermes 是“重跑整张卡”，有重复 start 行、会消耗失败预算；OpenClaw 是“卡被 blocked、不重派”，没有重复行，但 dispatch 整体卡死、副作用停在半截。Hermes 至少能自动回到完成；OpenClaw 没有。 |

## 快照比对

开工前与收工后各取一次，路径 `~/openclaw-eval/snap/`：

```
crontab -l > snap/{pre,post}-crontab.txt
systemctl --user list-unit-files > snap/{pre,post}-units.txt
ls -a ~ > snap/{pre,post}-home.txt
sha256sum ~/.bashrc ~/.profile ~/.zshrc ~/.config/fish/config.fish > snap/{pre,post}-shellsums.txt
ls -a ~/.local/bin > snap/{pre,post}-localbin.txt
ls -a ~/.config > snap/{pre,post}-config.txt
```

结果：`crontab` 相同；`systemctl --user list-unit-files` 相同；四个 shell 启动文件校验和相同；`~/.local/bin` 相同；`~/.config` 顶层相同；`~/.openclaw` 不存在。

家目录顶层列表有一处差异：收工时多出 `omp-eval`。本报告的所有命令都不写这个路径（开工快照也没有它），判断是同机另一个评测任务建的，未动。

## 限制和没有验证的部分

- Docker 沙箱、`kill -9` 执行进程、`kill -STOP` 4 分钟、运行中阻塞/取消/归档；原因见检查三。
- 场景 3 的“自动恢复”没测到：dispatch 崩溃后整体不派发，只测到“不重派”和“手动恢复也不派发”；外部 `omp` 会话的模型调用次数拿不到，只有每卡 1 个进程的执行证据。
- 只测了单网关、单板、3 个 agent；没测 ACP 实际接入、CLI backend 插件、team preset。
- 过程副作用：
  - `omp -p` 按契约启动，在 `~/.omp/agent/sessions/-openclaw-eval-work-repo/` 写了会话记录；没有改 `~/.omp` 里的配置。
  - `omp` 启动时尝试连 MCP `magpie-image`（`/mnt/d/Tools/magpie-windows-amd64.exe`）失败，输出一行 warning，未连接成功。
- 这台机器的 newapi 端点正常（`/v1/models` 无 key 返回 401，带 key 正常调用）；网关日志里出现过一次模型路由提示 `newapi/deepseek-flash → newapi/deepseek-v4.1-flash`，是端点别名，不影响判定。

## 附带：订阅支持（只查文档，未登录、未调用）

- Anthropic：官方支持把 Claude Code 的登录/订阅当运行时复用（`agentRuntime: { id: "claude-cli" }`），文档写明“Claude Code 拥有自己的登录与订阅，OpenClaw 不持久化凭据；订阅用量记在登录账号的限额里”，并链接 Claude 的 Pro/Max 说明。https://docs.openclaw.ai/providers/anthropic
- OpenAI：官方支持 Codex 订阅（`openclaw models auth login --provider openai`，可加 `--device-code`），走原生 Codex app-server 运行时；模型仍用 `openai/*` 路由。https://docs.openclaw.ai/providers/openai/setup#codex-subscription
- 第三方把 Claude 订阅包成 OpenAI 兼容端点的 `claude-max-api-proxy`，官方标注“technical compatibility only, not an officially sanctioned path”，并提醒 Anthropic 曾封禁 Claude Code 之外的订阅用法。https://docs.openclaw.ai/providers/claude-max-api-proxy
- 官方文档没有“订阅 OAuth 违反服务条款”的提示，也没有账号风险说明；本次未登录、未用订阅凭据发请求。

## 复现方法

```
# 1. 隔离 Node 与本地安装
mkdir -p ~/openclaw-eval/{toolchain,app,work,logs,home}
cd ~/openclaw-eval/toolchain && curl -sSLo node.tar.xz https://nodejs.org/dist/v26.13.1/node-v26.13.1-linux-x64.tar.xz && tar xf node.tar.xz
export PATH=~/openclaw-eval/toolchain/node-v26.13.1-linux-x64/bin:$PATH
cd ~/openclaw-eval/app && npm init -y && npm install openclaw@2026.11.7

# 2. 配置（密钥自行填入，600；OPENCLAW_HOME 把所有状态关进隔离目录）
export OPENCLAW_HOME=~/openclaw-eval/home
cat > $OPENCLAW_HOME/.openclaw/openclaw.json <<'JSON'
{"gateway":{"port":18801,"bind":"loopback","mode":"local"},
 "models":{"mode":"merge","providers":{"newapi":{"baseUrl":"http://192.168.0.118:4000/v1",
   "api":"openai-completions","apiKey":"<key>",
   "models":[{"id":"deepseek-flash","name":"DeepSeek Flash","contextWindow":520000,"maxTokens":72000}]}}},
 "agents":{"defaults":{"model":{"primary":"newapi/deepseek-flash"}}},
 "plugins":{"entries":{"workboard":{"enabled":true}}}}
JSON
chmod 600 $OPENCLAW_HOME/.openclaw/openclaw.json
for a in lead worker reviewer; do
  ~/openclaw-eval/app/node_modules/.bin/openclaw agents add $a \
    --workspace ~/openclaw-eval/work/$a --model newapi/deepseek-flash --non-interactive
done

# 3. 网关与临时仓库
mkdir -p ~/openclaw-eval/work/repo && (cd ~/openclaw-eval/work/repo && git init -q && git commit -qm init --allow-empty)
nohup ~/openclaw-eval/app/node_modules/.bin/openclaw gateway run > ~/openclaw-eval/logs/gateway.log 2>&1 &

# 4. 派活与观察
OC=~/openclaw-eval/app/node_modules/.bin/openclaw
$OC workboard create "hello" --agent worker --status ready --notes "..."
$OC workboard dispatch --admin --json
$OC workboard list
$OC workboard show <short-id> --json

# 5. 检查一的策略/钩子：改 agents.entries.worker.tools.deny、reviewer.tools.alsoAllow；
#    钩子插件放 $OPENCLAW_HOME/.openclaw/plugins/gate/，plugins install --link + enable 后重启网关。
# 6. 检查二：worker exec 调 omp -p（参数见正文），omp 覆盖文件只关长期记忆。
# 7. 检查三：对网关 kill -9 / kill -STOP，观察 workboard show 与 side-effects.log。
```

检查一、二的卡、`side-effects.log`、钩子日志 `logs/hook.log` 留在 `~/openclaw-eval/` 供复查。
