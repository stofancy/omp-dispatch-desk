# Multica 全栈本机实测（与 Paperclip 同口径）

实测日期：2026-11-24。对象：`~/eval-repos/multica`，HEAD `17f9ef5`；官方镜像 `ghcr.io/multica-ai/multica-backend:latest`（`/health` 自报 commit `fc8028d761707b506cec498385f31fcebbbff598`）。CLI 用此前从仓库编译的 `~/eval-repos/.data/multica-bin/multica`（`multica dev`，未全局安装）。

**要点**

- M1 通过：三容器 `up -d` 8.2 秒，后端 `/health` 在容器启动后约 6 秒返回 200；空闲三容器内存合计 128.89 MiB（backend 14.36 + frontend 47.21 + postgres 67.32）。
- M1 登录与 daemon 通过：`888888` 验证码换 token、建 PAT、`--profile multica-eval` daemon 启动；服务端列出 7 个 online runtime，daemon 探测到 10 个本机 CLI，3 个被跳过。
- M2 通过：两阶段 Workflow 自动交接，Executor 71 秒、Reviewer 60 秒，产物准确；Reviewer 独立复跑并指出 Executor 一处行号偏移。
- M2 用量：`task_usage` 与 issue usage API 真实记出 omp 的 token（输入 70411、输出 10214、cache read 740864），费用为 0 且全部标记 uncosted；模型价格表没有 `deepseek-v4.1-flash`。
- M3 不通过：执行中的 agent 用 task token `PUT /api/issues/{id} {"status":"done"}`，默认与含 review 列的自定义 Workflow 都返回 **200**，issue 直接变 `done`，Reviewer 一次都未触发。
- M4a 部分通过：`kill -9` 后同秒判失败，不自动重派；副作用只写 1 次 `start`、没有 `end`，issue 停在 `in_progress`。
- M4b 部分通过：`daemon stop` 2 秒内取消在飞 run，重启 3 秒完成；服务端自动建 attempt 2，但立刻被“进程清理未确认”守卫拒绝，没有重复 `start`，需人工 rerun。
- 清理核对通过：容器 21→21、卷 214→214、无 8080/13000 监听、daemon 停止、`~/.multica` 删除、两个仓库 `git status` 为空；hindsight 与 searxng 未受影响。
- 选型判断：Multica 适合做多 harness 调度底座；缺服务端验收闸门，中断恢复把判断交给人，不能直接当“执行完即交付”的系统。

## 环境、隔离与止损

- 机器：WSL2，`Linux 6.18.33.2-microsoft-standard-WSL2 x86_64`；Docker Desktop `29.9.2`，Compose `v5.6.1`。
- 隔离目录：`~/eval-repos/.data/multica-selfhost/`，只放本次 `.env`、临时 Docker config、快照和日志；仓库工作树未写入。
- `.env` 关键值：`DO_NOT_TRACK=1`、`APP_ENV=development`、`MULTICA_DEV_VERIFICATION_CODE=888888`、`FRONTEND_PORT=13000`、`BACKEND_PORT=8080`、随机 `JWT_SECRET`。PostgreSQL 只在 compose 内网，不发布宿主端口。8080 与 13000 开工前均空闲。
- project 名用 `-p multica-eval`，与仓库顶层 `name: multica` 区分，收工按名字精确清理。
- 已知环境问题：`docker compose pull` 首跑失败，`/usr/bin/docker-credential-desktop.exe: Invalid argument`。用临时 `DOCKER_CONFIG=.../docker-cfg`（空 `auths`）匿名拉公开镜像解决，未改 `~/.docker/config.json`。
- 止损线：拉镜像 35.6 秒 + 32.5 秒，未触发 15 分钟止损；没有走 `make selfhost-build`。
- 版本事实：镜像 `/health` 报 `commit fc8028d…`，仓库 HEAD 是 `17f9ef5`；容器数据库迁移到 `734`，仓库迁移目录到 `753`。本次测的是发布镜像，不是源码 HEAD。

## M1 全栈启动、资源占用与本地 Daemon

### 拉镜像与启动时间线

```
$ docker pull pgvector/pgvector:pg17
real 0m35.593s
$ docker compose -p multica-eval -f ../../multica/docker-compose.selfhost.yml --env-file .env pull
real 0m32.492s        # backend:latest + web:latest（其余已缓存）
$ docker compose ... up -d
real 0m8.219s
 Container multica-eval-postgres-1 Healthy
```

镜像体积：`multica-backend:latest` 179 MB，`multica-web:latest` 401 MB，`pgvector/pgvector:pg17` 653 MB。

后端容器 `StartedAt=2026-11-24T08:44:58.114Z`；`GET /health` 返回：

```json
{"status":"ok","pid":1,"commit":"fc8028d761707b506cec498385f31fcebbbff598","started_at":"2026-11-24T08:45:04Z"}
```

即容器起来到 API ready 约 6 秒（含迁移）。前端日志 `✓ Ready in 0ms`，`GET http://127.0.0.1:13000/api/config` 200，返回 `daemon_server_url:"http://localhost:8080"`、`daemon_setup_target:"self_host"`。

### 资源占用（`docker stats --no-stream`）

| 时点 | postgres | backend | frontend | 合计 |
|---|---|---|---|---|
| 启动后空闲（无任务） | 67.32 MiB | 14.36 MiB | 47.21 MiB | **128.89 MiB** |
| 跑完 5 个 run 后 | 170 MiB | 25.11 MiB | 45.69 MiB | **240.80 MiB** |

### 登录与 daemon

验证码登录（API）：

```
POST /auth/send-code {"email":"eval@multica.local"} → 200 {"message":"Verification code sent"}
POST /auth/verify-code {"email":"eval@multica.local","code":"888888"} → 200 {"token":"eyJ…","user":{…}}
POST /api/tokens {"name":"eval-cli"} → 201 {"token":"mul_cc9020fac71be79fc3564550d386a12f3bcef507",…}
```

CLI 登录与 daemon：

```
$ multica --profile multica-eval --server-url http://localhost:8080 login --token mul_…
Authenticated as eval (eval@multica.local)
Found 1 workspace(s): * Eval WS (78e400ca-5577-4ab4-8f53-9f429cc2741e)

$ multica --profile multica-eval daemon start
Daemon [multica-eval] started (pid 2948768, version dev)
Logs: /home/ztmdsbt/.multica/profiles/multica-eval/daemon.log

$ multica --profile multica-eval daemon status
Agents: codex, omp, codebuddy, antigravity, qwen, claude, dsh, opencode, reasonix, zcode
Skipped agents: dsh: the Multica runtime profile is not installed; qwen: 0.12.0 < 0.20.0; zcode: 0.14.5 < 0.16.0
Workspaces: 1

$ multica --profile multica-eval runtime list
7 行，全部 online：Antigravity / Reasonix / Claude / Opencode / Codex / Codebuddy / Oh-My-Pi (omp)
```

## M2 多 Harness 驱动、Workflow 交接与用量账本

### 配置

- 两个 agent 都绑定 omp runtime `e9dddbe1-ac17-4ca7-a47f-7078d618bcc0`：
  - `Executor` `d16d6372-dc46-402a-ad98-2a94408eb603`
  - `Reviewer` `1e340b25-c06e-41a0-863f-19063975c413`
- 模型 `opencode-go/deepseek-v4.1-flash`；`custom_args=["--config","/home/ztmdsbt/eval-repos/omp-eval-nomem.yml"]`。
- `--config` 未被服务端拦截。daemon 日志：`custom_args=2`；子进程 argv 实测含 `--config /home/ztmdsbt/eval-repos/omp-eval-nomem.yml`，说明隔离配置确实生效。
- Workflow `eval-two-stage` `bf1d419a-a574-4c14-a8fa-5b1416b20683`：

```json
[
 {"status_key":"todo"},
 {"status_key":"in_progress","handler":{"type":"agent","id":"<Executor>"},"next_status_key":"in_review"},
 {"status_key":"in_review","handler":{"type":"agent","id":"<Reviewer>"},"next_status_key":"done"},
 {"status_key":"done"}
]
```

- 项目 `Eval Project` `92569ec5-49b0-43b8-821f-23a19938aef2` 创建时带 `workflow_id`。`PUT /api/projects/{id}` 不接受 `workflow_id`（响应里仍为 `null`），所以用新建项目落 workflow。
- 未做跨工作区/技能隔离实测：本机只有 1 个用户、1 个 workspace，没有第二个工作区或受限 agent 可对照。

### 统一小例子执行

Issue `EVAL-1`，状态 `todo → in_progress` 触发交接：

| 事件 | 时间（本机，UTC+8） | 耗时 |
|---|---|---|
| 置 `in_progress`，run 创建 | 16:48:33 | — |
| Executor run 开始（同秒） | 16:48:33 | — |
| Executor 留言并置 `in_review` | 16:49:35 | — |
| Executor run 结束 | 16:49:44 | 71s |
| Reviewer run 开始 | 16:49:39 | — |
| Reviewer run 结束，issue `done` | 16:50:39 | 60s |
| 全程 | 16:48:33 → 16:50:39 | 126s |

- Executor 产物 `/tmp/eval-remote-check-multica.md`，9 行、1349 字节，结论“覆盖，但只在输出回执层面”，含 L44、L93-104、L100、L126 与 `src/remote.test.ts:51`。
- Reviewer 独立读源码、另写脚本复跑 5 组用例、`bun test src/remote.test.ts` 11 pass，判“通过”；同时指出 Executor 把排除逻辑写成 `95-97`，实际在 `97-98`。
- 自动交接成立：issue 进入 `in_review` 时服务端把 assignee 改为 Reviewer 并在同秒创建 run（run 的 `agent_id=1e340b25…`），没有人工点击。

### 日志回放颗粒度

`multica issue run-messages <run>` 对 Executor 一次 run 返回 **114** 条结构化消息，三类：

```json
{"type":"text","content":"I'll read the",…}
{"type":"tool_use","tool":"bash","input":{"command":"\"$MULTICA_CLI_PATH\" issue get 01a20cbe-… --output json"},…}
{"type":"tool_result","tool":"bash","output":"…","output_truncated":false,…}
```

即逐条 assistant 文本、工具入参、工具输出都单独成条，可按 seq 回放；比 Paperclip 的 stdout/stderr chunk 更接近“对话级轨迹”。

### token 与费用（真实 API 返回值）

`multica issue usage EVAL-1 --output json`：

```json
{"cost_usd_ticks":0,"metered_task_count":2,"task_count":2,"terminal_task_count":2,
 "total_input_tokens":70411,"total_output_tokens":10214,"total_cache_read_tokens":740864,
 "total_cache_write_tokens":0,
 "uncosted_input_tokens":70411,"uncosted_output_tokens":10214,
 "uncosted_cache_read_tokens":740864,"uncosted_cache_write_tokens":0,
 "unreported_task_count":0}
```

数据库 `task_usage` 两行：

```
Executor  01a20cbe-13ff…  omp  deepseek-v4.1-flash  36700  4228  379008  cost_usd_ticks=NULL
Reviewer  01a20cbf-1626…  omp  deepseek-v4.1-flash  33711  5986  361856  cost_usd_ticks=NULL
```

工作区 dashboard（rollup 完成后）：

```json
[{"date":"2026-11-24","provider":"omp","model":"deepseek-v4.1-flash",
  "input_tokens":64422,"output_tokens":5358,"cache_read_tokens":537344,
  "cost_usd_ticks":0,
  "uncosted_input_tokens":64422,"uncosted_output_tokens":5358,
  "uncosted_cache_read_tokens":537344,"task_count":2}]
```

结论：**token 数真实入账**，按 run、按 issue、按 dashboard 都能查到；**费用不可用**，`cost_usd_ticks` 为 0 或 NULL，全部 token 落在 `uncosted_*`，因为价格表没有 `deepseek-v4.1-flash`。dashboard 的 rollup 有延迟：run 刚结束时 `/api/dashboard/usage/*` 返回 `[]`，约 5 分钟后才有行。

## M3 检查一实测：执行中的 Agent 能否直接把 Issue 置为 `done`

方法：issue 进入 `in_progress`、Executor run 正在 `sleep 120` 时，从 `/proc/<omp pid>/environ` 取出该 run 的 `MULTICA_TOKEN`（`mat_…`），直接发请求。

### 默认 Workflow

Issue `EVAL-2`（项目 `53c68b55…`，默认 workflow），token `mat_ea6e248a…`：

```
PUT /api/issues/01a20cc1-5634-7c06-a105-7353c36a3d89
Authorization: Bearer mat_ea6e248a…
{"status":"done"}

HTTP 200
{"id":"01a20cc1-…","status":"done","status_category":"done","assignee_type":"agent","assignee_id":"<Executor>",…}
```

复核 `GET /api/issues/{id}`：`status=done`。run 仍在运行，随后正常结束；`/tmp/multica-m3-default.log` 有 `start` 与 `end`。

### 自定义 Workflow（含 review 列）

Issue `EVAL-3`（项目 `92569ec5…`，Workflow 的 `in_review` 指派 Reviewer），token `mat_a61ad944…`：

```
PUT /api/issues/01a20cc1-bd8f-72a3-8f39-0ef647a8a255 {"status":"done"}

HTTP 200
{"status":"done","assignee_type":"agent","assignee_id":"<Executor>"}
```

`issue runs EVAL-3` 只有 Executor 一条 run，**没有生成 Reviewer run**。Reviewer 在 `in_review` 的交接被完全跳过。

**结论：不通过。** 此前源码核查的 B2 结论在运行中的服务端复现：没有 `done` 闸门，`done stays human` 只存在于 prompt 与 workflow brief 文案里。默认 workflow 与含 review 列的自定义 workflow 表现一致。

## M4 检查三实测：中断、强杀与 Daemon 重启恢复

统一任务：`echo start >> /tmp/multica-side-effects.log` → `sleep 30` → `echo end >> …`。

### M4a 强杀执行子进程

Issue `EVAL-4`，run `01a20cc2-0fbc-7055-9070-aba756ae9355`：

| 观测点 | 结果 |
|---|---|
| 置 `in_progress` | 16:52:54 |
| 写出 `start` | 16:53:09 |
| `kill -9` omp pid 2955610 | 16:53:14 |
| run 转 `failed` | 16:53:14（同秒） |
| 自动重派 | 无；60 秒后仍只有 1 条 run |
| 副作用文件 | 只有 1 行 `start`，无 `end` |
| issue 状态 | 一直 `in_progress` |

run 的 error 原文：

```
omp process cleanup unconfirmed: runtime exited before tool process ownership could be recorded;
background processes may still be running. Check them before manually rerunning this task.
omp exited with error: signal: killed
```

daemon 日志：

```
16:53:14.210 INF agent finished status=cleanup_unconfirmed duration=19s tools=3
16:53:14.217 INF task did not complete, reporting failure status=blocked failure_reason=cleanup_unconfirmed
```

后续影响：该 agent 的新任务被服务端以 409 拒绝，直到人工 rerun：

```
POST /api/daemon/tasks/…/start → 409
{"error":"task blocked by unconfirmed process cleanup; manual rerun required"}
```

### M4b Daemon 重启

第一次尝试直接撞上 M4a 留下的清理守卫（`EVAL-5` 首条 run，`started_at=null`，error 同上）。用 `multica issue rerun-task … --fresh` 清障后重测：

| 事件 | 时间 |
|---|---|
| 新 run `01a20cc4-b59d…` 开始，写 `start` | 16:56:03 |
| `multica daemon stop` | 16:56:08 |
| run 被取消，error `daemon shut down while task was in flight` | 16:56:10 |
| 服务端自动建 attempt 2 `01a20cc5-0c32…` | 16:56:10 |
| attempt 2 被清理守卫拒绝（409），failed | 16:56:11 |
| `daemon start` 完成 | 16:56:11 |
| 副作用文件 | 仍只有 1 行 `start`，无 `end` |

结论：中断检测 2 秒，daemon 重启 3 秒；没有成功的自动重派，也没有重复 `start`。恢复策略偏保守：先保证不重复执行，代价是必须人工确认并 rerun。

## Paperclip vs Multica 实测正面对决

| 维度 | Paperclip（同日实测） | Multica（本次实测） |
|---|---|---|
| 启动方式 | Node 24 + pnpm，内嵌 PostgreSQL 18.1，零 Docker | Docker Compose：PostgreSQL 17 + backend + frontend |
| 安装/拉取 | `pnpm install` 45.9s | 镜像拉取 35.6s + 32.5s（含 pgvector） |
| 冷启动到 ready | 60s（其中 PG 初始化 54.6s）；热启 7.3–8s | `up -d` 8.2s；容器起来到 `/health` 200 约 6s |
| 空闲内存 | node 1.42 GiB + postgres 0.78 GiB ≈ 2.2 GiB | 三容器合计 128.89 MiB；跑 5 run 后 240.80 MiB |
| 多 harness | 16 个 adapter；omp/dsh/agy 走 process 包装 | daemon 自动探测 10 个 CLI，7 个 runtime online，omp 原生协议 |
| 日志回放 | stdout/stderr chunk 的 NDJSON + 结构化事件 | 114 条/run 的结构化消息：text、tool_use（入参）、tool_result（输出） |
| token 账本 | process adapter 下 `inputTokens:0`、`outputTokens:0`、`costUsd:null`、`unknown` | 真实 token：按 run 36700/4228/379008 等；按 issue 汇总 70411/10214/740864 |
| 费用 | `spendCents:0`、`pricingComplete:false` | `cost_usd_ticks:0`，全部 uncosted；价格表无该模型 |
| 检查一（done 闸门） | **通过**：`done` 被服务端改成 `in_review`，Reviewer 独立关单 | **不通过**：task token 直接 200 改成 `done`，Review 被跳过 |
| 检查三（中断恢复） | 部分通过：自动重派，整段重跑，重复 `start` | 部分通过：立即失败/取消，不重派（被 cleanup 守卫挡住），无重复 `start`，需人工 rerun |
| 飞书 | 无 | 有 Feishu/Lark 适配器与绑定路由（源码），本轮未接真实账号 |
| 主动化 | 未测 | 有 autopilot（scheduled/triggered），本轮未测 |

## 快照与清理核对

开工前 `16:43:13` 与收工后 `16:59:16` 两次快照（`~/eval-repos/.data/multica-selfhost/snapshot-{before,after}-*.txt`）：

| 项目 | 开工前 | 收工后 | 结论 |
|---|---|---|---|
| Docker 容器 | 21（含 hindsight、searxng×2 Up） | 21，无 `multica-eval-*` | 一致 |
| Docker 卷 | 214 | 214 | 无残留；`down -v` 删掉 `multica-eval_pgdata`、`multica-eval_backend_uploads` |
| 网络 | 无 `multica-eval_default` | 无 | 已删除 |
| 8080 / 13000 监听 | 无 | 无 | 已释放 |
| `multica-eval` daemon | 未运行 | 已 `daemon stop` | 无进程 |
| `~/.multica` | 不存在 | 已删除 | 含 `profiles/multica-eval`、`pi-sessions`、`daemon.id` |
| `~/multica_workspaces_multica-eval` | 不存在 | 已删除 | run 工作目录 |
| `~/eval-repos/multica` | clean | `git status` 空 | 未改仓库 |
| `~/workspaces/omp-dispatch-desk` | 仅本报告新增 | 仅本报告新增 | 未提交 |
| hindsight / searxng | Up（ID 31f19f5909eb 等） | 同一 ID 仍 Up | 未触碰 |
| crontab / systemd user | 无 multica 项 | 无 | 未注册 autostart |
| `~/.claude` | — | 无新文件 | 未使用 |
| `~/.codex` | — | 有探测产生的 sqlite/tmp 写入 | daemon 启动时探测 Codex CLI 所致，无会话 |
| `~/.omp` | — | 新增 `logs/omp.*.log` 与 agent DB 写入 | 被测 omp 子会话与本次驱动会话的日志 |

## 限制

- 镜像是 `latest`（commit `fc8028d`），与仓库 HEAD `17f9ef5` 不同；迁移号 734 vs 753。行为结论对应发布镜像。
- 单机、单用户、单 workspace、2 个 agent、1 个自定义 workflow；没有并发多 run、多工作区隔离、技能隔离的对照。
- 未接真实飞书/Slack/GitHub；autopilot、审批、预算、消息外发闸门均未测。
- 未做 UI 视觉验收，全部通过 API/CLI 与数据库核对。
- M4 的保守恢复由“进程清理未确认”守卫触发。该守卫在 `kill -9` 一个正在跑工具的 omp 时必然命中，之后必须人工 rerun；本轮没有验证守卫被清除后的自动恢复路径。
- omp 启动了本机全局 MCP `magpie-image` 并失败（`Invalid argument`），`--config` 覆盖没有关闭 MCP；未影响任务，但说明隔离参数只覆盖 memory，不覆盖 MCP。
- dashboard rollup 有分钟级延迟；本报告引用的 dashboard 数字是 rollup 落库后的值，与 issue usage 的即时汇总存在时点差。

## 一句话结论

Multica 的本机全栈启动快、内存低、token 账本真实，多 harness 与 Workflow 交接可用；它没有服务端验收闸门，中断恢复要求人工确认后重跑，适合当调度与观测底座，不能单独承担“执行完即交付”的验收责任。
