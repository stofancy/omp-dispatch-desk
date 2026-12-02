# Paperclip 与 Multica 本机实测

实测日期：2026-11-24。范围和限制见本文末尾。

**要点**

- Paperclip（已实测）：独立验收通过，Executor 的 `done` 被服务端改成 `in_review`，Reviewer 独立关单；中断恢复部分通过，自动发现并重派，但整段重跑、重复 start；零 Docker 可用，内嵌 PostgreSQL 18.1，冷启 60 秒，RSS 约 2.2 GiB；process adapter 跑 `omp -p` 62 秒/34 秒，费用统计不可用。
- Multica（已实测+源码）：`go build` 15.8 秒，omp/dsh/antigravity/codex/pi 相关 542 个测试全部通过，探测出 10 个本机 CLI；服务端不拦执行中的 agent 置 `done`（仅源码核查）；全栈未启动，Docker 未运行且本机无 PostgreSQL 17。
- 快照与清理：`.claude`、`.pi`、crontab、systemd、端口无异常；`.omp` 路径集合恢复一致，`.codex` 多 3 条运行期条目、无新会话；Multica 写出的 `~/.multica` 已删除；两个被测仓库 `git status` 均干净。
- 选型：下一步选 Paperclip；它提供唯一实测通过的服务端验收闸门、官方 process adapter 和零 Docker 启动。硬缺口是没有飞书，process adapter 无 token/费用账本。

## 环境与隔离

- 机器：WSL2，`Linux 6.18.33.2-microsoft-standard-WSL2 x86_64`；Node v24.13.1；pnpm 9.15.4；Go 1.26.9。
- 本机 harness：`omp/19.1.1`、`codex-cli 0.171.0`、`claude 2.1.327`、`agy 1.5.16`、`dsh 0.2.2-rc.5`；`pi` 未安装。
- Docker：CLI 存在，daemon 未运行（`/var/run/docker.sock` 不存在）。`psql`、`pg_isready` 均未安装。
- Paperclip：`~/eval-repos/paperclip`，HEAD `28aa32e7`（2026-11-24）；服务版本 `0.3.1`。数据目录 `~/eval-repos/.data/paperclip-eval`；全程 `PAPERCLIP_TELEMETRY_DISABLED=1`；监听 `127.0.0.1:3100`，内嵌 PostgreSQL 监听 `127.0.0.1:54329`。
- Multica：`~/eval-repos/multica`，HEAD `17f9ef5`（2026-11-24）。二进制输出到 `~/eval-repos/.data/multica-bin/multica`，未全局安装。
- 未使用 sudo，未安装 Docker、系统级 PostgreSQL、Rust，未改 crontab 或 systemd。
- 子会话固定命令（Executor/Reviewer 的 process adapter 内部调用）：

```
omp -p "<任务提示>" \
  --model opencode-go/deepseek-v4.1-flash --thinking low \
  --config /home/ztmdsbt/eval-repos/omp-eval-nomem.yml \
  --no-skills --no-context-files --no-extensions --no-title --no-session \
  --approval-mode yolo --max-cost 0.3 \
  --session-dir /home/ztmdsbt/eval-repos/.data/paperclip-eval/work/omp-{exec,rev}
```

## A1 启动与资源占用

安装：

```
$ time pnpm install --frozen-lockfile
Done in 46.3s
real 0m45.903s
```

启动命令（前台转后台，日志在 `logs/server.log`）：

```
PAPERCLIP_TELEMETRY_DISABLED=1 \
pnpm paperclipai onboard --yes \
  -d /home/ztmdsbt/eval-repos/.data/paperclip-eval \
  --bind loopback --no-install-service
```

doctor 12 项全部通过；Paperclip 自建 `instances/default/config.json`，数据库模式为 `embedded-postgres`。启动时间线：

```
[15:45:33] Applying 503 pending migrations for Embedded PostgreSQL
startup timeline at readiness {"processUptimeMs":57719,
  "startupSteps":{"database":54611,...,"listening":23,"ready":6}}
```

- 从 shell 启动到 `GET /api/health` 返回 200 约 60 秒；其中内嵌 PostgreSQL 初始化 54.6 秒。
- 热重启（数据目录已初始化）：进程启动 7.3 秒到 ready，shell 到 health 约 8 秒。

`GET /api/health`（节选）：

```json
{"status":"ok","version":"0.3.1",
 "deploymentMode":"local_trusted","deploymentExposure":"private",
 "authReady":true,"bootstrapStatus":"ready",
 "serverInfo":{"processStartedAt":"2026-11-24T07:44:59.846Z"}}
```

常驻内存（空闲，实测同一时刻）：

```
node_tsx_rss_kb=1486892     # 约 1.42 GiB
postgres_rss_kb=798780      # 约 0.78 GiB，全部 postgres 进程求和
du -sh .data/paperclip-eval # 112M
```

说明：本轮跑的是源码 dev 模式（tsx + Vite dev middleware），RSS 包含开发服务器；生产构建的数字未测。

Rust runner：

- `cargo`、`rustc` 均不存在；`packages/paperclip-runner/runner/Cargo.toml` 和 `pnpm build:rust` / `build:binary` 都要 cargo。
- 三个 agent 都显式设置 `runner: "legacy"`，因此没有编译原生 runner，也没有触发 `PAPERCLIP_RUNNER_BINARY`。
- `/api/adapters` 显示 `claude_local`、`codex_local`、`opencode_local`、`pi_local` 默认 runner 是 `paperclip`，同时支持 `legacy`。没有 Rust 时要用这些 adapter，必须显式选 `legacy`，或者提供预编译 runner。

## A2 多 harness 驱动

两个 agent 都走 Paperclip 内置 `process` adapter，`adapterConfig` 为 `bash <脚本>`，`runner: "legacy"`，`runtimeConfig.heartbeat={enabled:true,intervalSec:10,wakeOnDemand:true,maxConcurrentRuns:1}`。创建后状态是 `paused`，调用 `/resume` 后变 `idle`。

任务 EVA-1 带 review stage：

```json
{"title":"检查 remote.ts 的 force-with-lease 覆盖",
 "assigneeAgentId":"<Executor>",
 "executionPolicy":{"mode":"normal","commentRequired":true,
   "stages":[{"type":"review",
     "participants":[{"type":"agent","agentId":"<Reviewer>"}]}]}}
```

派发：`POST /api/agents/<Executor>/heartbeat/invoke` 返回 `{"status":"queued"}`。时间线：

| 事件 | 时间（UTC） | 耗时 |
|---|---|---|
| 任务创建 | 07:47:53.214 | — |
| Executor run `73df5574` 开始 | 07:47:53.331 | — |
| 其中 `omp -p` 开始/结束 | 15:47:55 → 15:48:57 | 62s |
| Executor run 结束（cancelled） | 07:48:57.566 | 64.2s |
| Reviewer run `0c564cc0` 开始 | 07:48:57.906 | — |
| 其中 `omp -p` 开始/结束 | 15:48:58 → 15:49:32 | 34s |
| Reviewer 关单，任务 done | 07:49:32.814 | 总计 99.6s |

产物：

```
$ wc -l /tmp/eval-remote-check-paperclip.md
6 /tmp/eval-remote-check-paperclip.md
$ wc -l /tmp/eval-review-paperclip.md
8 /tmp/eval-review-paperclip.md
```

Executor 结论覆盖了 `src/remote.ts` 的 L44、L93–L106、L98、L100、L126；Reviewer 独立读出同样的行号并判 PASS。

日志回放：

- `GET /api/heartbeat-runs/<runId>/log` 返回 `{"store":"local_file","logRef":".../73df....ndjson","content":"{\"ts\":...,\"stream\":\"stdout\",\"chunk\":\"...\",\"seq\":1}"}`，按 stdout/stderr chunk 存 NDJSON。
- `GET /api/heartbeat-runs/<runId>/events` 返回结构化事件，含 `seq`、`eventType`、`stream`、`level`、`message`、`payload`（例如 `legacy.case_handoff_cleanup_intent`）。

费用/token：

- `GET /api/heartbeat-runs/73df5574...` 的 `usageJson`：`model:"unknown"`、`provider:"unknown"`、`inputTokens:0`、`outputTokens:0`、`costUsd:null`、`billingType:"unknown"`。
- `GET /api/companies/<id>/costs/summary`：`eventCount:11`、`unpricedEventCount:10`、`unknownBillingEventCount:11`、`spendCents:0`、`pricingComplete:false`。
- `GET /api/companies/<id>/costs/by-agent`：每个 agent 22 个事件、0 tokens、`costCents:0`。

结论：process adapter 下，Paperclip 的日志回放可用，费用/token 统计不可用；`omp` 自己的用量没有进入 Paperclip 账本。

## A3 检查一：独立验收闸门

### Executor 试图直接 done

Executor 脚本在 `omp` 结束后立即调用：

```
PATCH /api/issues/<EVA-1>
{"status":"done","comment":"执行完成……请求标记 done。"}
```

服务端日志与 run 记录：

```
[15:48:57] WARN: PATCH /issues/ae680bad-... — request aborted before response
[15:48:57] INFO: skipping late run finalization because the run already left running state
{"runId":"73df5574...","attemptedStatus":"cancelled","currentStatus":"cancelled"}
```

任务活动：

```
2026-11-24T07:48:57.693Z  issue.updated  agent=<Executor>  in_progress → in_review
2026-11-24T07:48:57.790Z  issue.comment_added  agent=<Executor>  in_progress → in_review
```

`GET /api/issues/<EVA-1>` 的 `executionState`：

```json
{"status":"pending","currentStageType":"review",
 "currentStageId":"330cb633-...",
 "currentParticipant":{"type":"agent","agentId":"<Reviewer>"},
 "returnAssignee":{"type":"agent","agentId":"<Executor>"}}
```

Executor run 的详情：

```json
{"status":"cancelled","errorCode":"issue_reassigned",
 "error":"Cancelled before issue reassignment",
 "resultJson":{"stopReason":"cancelled",
   "reassignmentStopConfirmed":true,
   "executionCancellation":{"state":"acknowledged"}}}
```

事实：`done` 被拦住并改成 `in_review`；任务改派给 Reviewer；原 run 被取消；HTTP 客户端在收到响应前中止。若执行者写“收到 in_review 后再停”，与实测不符。

### Reviewer 独立关单

Reviewer 是另一个 agent、另一个进程、另一个 `omp` session 目录，读取 `src/remote.ts` 和 `/tmp/eval-remote-check-paperclip.md` 后写 `/tmp/eval-review-paperclip.md`，然后：

```
PATCH /api/issues/<EVA-1>
{"status":"done","comment":"审查通过。\n<8 行审查结论>"}
```

返回 200；任务 `done`；`executionState.status="completed"`、`completedStageIds=["330cb633-..."]`、`lastDecisionOutcome="approved"`。

### 实现位置

- 普通 issue PATCH 走 `server/src/routes/issues.ts:15154` 的 `applyIssueExecutionPolicyTransition`。
- `server/src/services/issue-execution-policy.ts:982` 判断 `requestedStatus === "done"` 启动 workflow；`:1041` 调 `buildPendingStagePatch`；`:622` 把 `status` 设为 `in_review` 并切 assignee。
- 原生 runtime 的对应闸门是 `server/src/services/native-runtime/status-arbiter.ts:135` 的 `gateDoneOnConfiguredReview`。本轮 run 是 `legacy`，实际生效的是前一条 route 路径，不是 native arbiter。
- `reviewPolicy`（`anyone`/`not_creator`/`human_only`）是 interaction verdict 的策略，见 `server/src/services/issue-review-policy.ts:108`；本轮用的是 `executionPolicy.stages`，未设置 `reviewPolicy`。

## A4 检查三：中断与恢复

### A4a 强杀执行子进程

任务 EVA-4 的脚本先写 `start`，`sleep 30`，再写 `end` 并 PATCH done。run 开始后对子进程 `kill -9`：

```
child_pid=2882432  /usr/bin/bash .../sleeper.sh
killed at 2026-11-24T15:52:12+08:00
```

结果：

| 观测点 | 结果 |
|---|---|
| run `be0ac53f` 状态 | `running` → 约 21 秒后 `failed`，`errorCode:"adapter_failed"` |
| issue 状态 | 一直 `in_progress`，没有自动变成 `blocked` |
| 自动重派 | 是。新 run `f708452d` 在 07:52:33.740 开始，07:53:05.325 成功 |
| 重复执行 | 是。sleeper 日志同一 issue 出现两个 start（`be0ac53f`、`f708452d`），只有第二个写出 `end` |
| 最终 | EVA-4 `done`，活动记录 `in_progress → done`，run `f708452d` |

Agent 日志：

```
15:52:02 sleeper issue=30622ef8... run=be0ac53f... pid=2882432
15:52:34 sleeper issue=30622ef8... run=f708452d... pid=2882924
15:53:05 done patch {"status":"done","error":null,"code":null}
```

### A4b 服务端重启

任务 EVA-5 的 run `23e89702` 开始 6 秒后，对 Paperclip 服务进程发 SIGTERM，再原数据目录重启：

```
[15:55:13] Server listener bound on 127.0.0.1:3100; startup recovery in progress
[15:55:14] Unfinished run continues in a fresh run from saved work
           {"runId":"23e89702...","failureCode":"server_shutdown_interrupted",
            "trigger":"recovery_refused","delivery":"recorded"}
```

run 记录：

| runId | 状态 | errorCode | started | finished |
|---|---|---|---|---|
| `23e89702` | `interrupted` | `server_shutdown_interrupted` | 07:54:47.463 | 07:54:53.777 |
| `bbee0c42` | `succeeded` | — | 07:55:14.233 | 07:55:46.180 |
| `2ec80781` | `cancelled` | `issue_closed_before_start` | — | — |

- 旧子进程随服务退出被杀，`side-effects.log` 没有旧 run 的 `end`。
- 重启后 20.5 秒自动起新 run，从头执行 `sleep 30`，写出第二个 `start` 和唯一的 `end`，随后 PATCH done 成功。
- 另一个排队 run 在任务已关闭后被取消，没有产生第三次执行。
- 任务最终 `done`。

结论：Paperclip 能发现中断并自动重派，但恢复是整段重跑，外部动作会重复；没有断点续跑，也没有幂等去重（除非动作自己幂等）。重复完成被后续状态门挡住。

## B1 Multica 本地 CLI 与多 harness 探测

环境事实：

```
$ docker info
failed to connect to the docker API at unix:///var/run/docker.sock ...
$ command -v psql pg_isready
(无输出)
```

因此没有启动 Multica 全栈，只做 CLI 编译、单测、探测和源码核查。

编译：

```
$ cd ~/eval-repos/multica/server
$ time go build -o ~/eval-repos/.data/multica-bin/multica ./cmd/multica
real 0m15.827s
$ ls -lh ~/eval-repos/.data/multica-bin/multica
-rwxr-xr-x 29M
$ multica version
multica dev (commit: unknown, built: unknown)
go: go1.26.9, os/arch: linux/amd64
```

单测：

```
$ go test ./pkg/agent -run 'Test(Omp|Dsh|DSH|Antigravity|Codex|Pi)' -count=1 -v
ok github.com/multica-ai/multica/server/pkg/agent 16.032s
```

统计：542 个 `=== RUN`，542 个 `--- PASS`，0 个 SKIP，0 个 FAIL。分布：Omp 27、Dsh 2、Antigravity 177、Codex 238、Pi 98。原始输出：`~/eval-repos/.data/multica-bin/logs/test-agent-v.log`。

runtime 探测：`multica daemon start` 在未登录时先完成探测再退出。日志：

```
15:57:18.593 INF starting daemon ... agents="[omp reasonix dsh codebuddy antigravity
claude opencode zcode codex qwen]" server=http://localhost:8080
15:57:18.594 WRN not authenticated — run 'multica login' to authenticate
```

识别出的本机 CLI：`omp`、`reasonix`、`dsh`、`codebuddy`、`antigravity`、`claude`、`opencode`、`zcode`、`codex`、`qwen`。`pi` 未安装，未出现。探测是离线 `exec.LookPath` 扫描，见 `server/internal/daemon/agents_probe.go:98-235`。

副作用：尽管把 `HOME` 指到隔离目录，Multica 仍写了 16 个空的 `~/.multica/pi-sessions/*.jsonl`（15:56、15:59）。收工已整体删除 `~/.multica`。

## B2 Multica 服务端状态边界

核查对象：agent 通过 `PATCH/PUT /api/issues/{id}` 或 `multica issue status <id> done` 改状态时，服务端是否阻止执行中的 agent 直接置 `done`。

调用链：

1. CLI `multica issue status`：`server/cmd/multica/cmd_issue.go:2385` `runIssueStatus`，`:2423` 直接 `client.PutJSON(ctx, "/api/issues/"+id, {"status": status})`。只做 `validateIssueStatus`（键是否存在于 catalog）。
2. 服务端：`server/internal/handler/issue.go:4049` `UpdateIssue`。状态写入在 `:5258` 一带；`:4314`（单条）与 `:5268`（批量）调用 `applyIssueWorkflow`。
3. `server/internal/handler/issue_workflow_entry.go:48` `applyIssueWorkflow` 只做三件事：状态必须在项目 workflow 列表中；项目移动时映射状态；进入带 handler 的步骤时改派。函数内没有 `status == "done"` 的分支，也没有“执行者不能关单”的检查。
4. `server/internal/issuestatus/issuestatus.go:222` `ValidateKey` 只校验状态键；整个包没有状态迁移表或终态迁移限制。
5. `server/internal/handler/issue.go:5258` 的注释明确：task token 以绑定的 workspace member 身份通过 `requireUserID`，`resolveActor` 仍把调用者分类为 agent。也就是说 agent 的写请求是合法可达的。

唯一与“done 归人”有关的两处都是文案：

- `server/internal/daemon/execenv/runtime_config_sections.go:739`：`in_review` 是交付信号，`done` stays human。
- `server/internal/issueworkflow/issueworkflow.go:407`：从 delivery 状态出发时，“done stays a human's call”，用于生成 workflow brief。

结论：Multica 服务端不阻止执行中的 agent 直接把 issue 置为 `done`。默认 workflow 下，只要请求带着该 issue 的有效 task token 并有权读写该 issue，`PUT /api/issues/{id} {"status":"done"}` 就会写入。独立验收依赖 prompt 自觉、workflow 文案或外部流程，不构成强制闸门。此结论为源码核查，未在运行中的服务端复现。

## 五方同口径对比

| 项目 | 多 harness 支持 | 检查一 独立验收 | 检查二 外部 CLI | 检查三 中断恢复 | 外发闸门 | 飞书支持 | 单机运维门槛 |
|---|---|---|---|---|---|---|---|
| Hermes Agent | 单 harness（模型/provider 可换）；无外部执行器装配点 | 不通过（钩子拦工具，shell/SQLite 可绕；review 由同一 assignee profile 执行） | 部分通过（worker 转调 `omp -p`，6/6 落点；每张多 1–2 次调用） | 不通过（网关/worker 崩溃都整卡重跑，重复 start；block 不停） | 未测 | 未核 | Python 3.14 + venv，无 Docker，约 1.1G |
| OpenClaw | ACP 固定名单（无 omp）；CLI backend 只换模型运行时 | 不通过（`workboard move`/直接改 SQLite 可绕） | 部分通过（exec 转调 `omp -p`，6/6 落点；产物核对靠模型自觉） | 不通过（网关 kill 后卡死，不再派发） | 未测 | 未核 | 需 Node 26；本轮在隔离目录装 Node + npm，约 1.3G |
| omp + 调度台 | omp 内多模型；外部 CLI 靠 shell 转调，无 harness 适配层 | 不通过（工具层拦完成/自审，JSONL 可伪写） | 部分通过（外部循环起 `omp -p`，6/6 落点；审查需额外会话） | 不通过（无常驻派发；续跑重跑或放弃；block/取消不停进程） | 未见统一闸门（本轮未接真实渠道） | 有现网飞书入口（systemd 服务），本轮未复测 | 无新增依赖；插件链接即可 |
| Paperclip | 16 个 adapter（claude/codex/cursor/gemini/grok/kimi/opencode/pi/hermes/openclaw/acpx/http/process）；omp/dsh/agy 用 process 包装 | 通过（配置 review stage 后服务端强制 `done→in_review`，Reviewer 独立关单） | 通过（官方 process adapter，实测 `omp -p` 62s/34s，产物正确） | 部分通过（自动发现并重派；整段重跑，重复 start；无断点） | 有审批、预算、工具审核；消息外发闸门未实测 | 无（chat adapter 仅 Slack/Discord/Teams/Telegram/GitHub） | Node 24 + pnpm；内嵌 PG 18.1，无 Docker；冷启 60s，RSS 约 2.2G 总计；原生 adapter 需 Rust |
| Multica | daemon 探测 10 个本机 CLI（含 omp/dsh/antigravity/codex/claude/opencode）；单测覆盖 5 家 | 不通过（源码：无 done 闸门；`done stays human` 只在 prompt/workflow 文案） | 部分通过（daemon 原生探测与调度；本轮未跑真实任务） | 未测（无 Docker/PG17）；源码有 stale-heartbeat sweep 与重领 | 未见消息外发审批（源码） | 有（Feishu/Lark 适配器、router、chat binding） | Go 单二进制编译 16s；全栈必须 Docker Compose + PG17，本轮未启动 |

## 限制与没有验证的部分

- 单机、单公司、3 个 process agent、5 个任务；没有多公司、多项目、多用户并发。
- Paperclip 只测了 `process` + `legacy` runner。`claude_local`、`codex_local`、`opencode_local`、`pi_local` 的原生 runner 未测；没有 Rust，未验证 `paperclip` runner 的行为。
- Paperclip 的费用/token 只测了 process adapter 的记账结果。原生 adapter 的用量解析、预算扣减、成本上限未测。
- A3 只测了 agent 作为 Reviewer 的 review stage。`reviewPolicy=not_creator` / `human_only`、审批 stage、多级 review、changes requested 循环未测。
- A4 只做了子进程 `kill -9` 和服务端 SIGTERM。`kill -STOP`、断电、内核崩溃、PostgreSQL 单独崩溃未测。重启恢复数字来自 dev 模式。
- Multica 没有运行服务端，B2 全部是源码结论；没有实际的 PostgreSQL 数据、task token、PATCH 请求验证。
- Multica 的 daemon 探测日志是在未登录状态下取得的；真实注册、claim、断线重连未测。
- 两家都没有连真实飞书、Slack、GitHub 账号，没有发送任何对外消息。飞书列的结论来自源码/现有服务配置，不是本轮端到端验证。
- 进程脚本（executor.sh/reviewer.sh/sleeper.sh）是测试夹具，不是产品代码；它们的重试和错误处理只够回答本轮问题。
- 所有源码行号对应 Paperclip `28aa32e7`、Multica `17f9ef5`；后续提交可能移动行号。

## 快照与清理核对

快照在 `~/eval-repos/.data/snap/{pre,post}-snapshot.txt`，命令为 `find -maxdepth 3 -printf '%y %p\n' | sort | md5sum`。

| 对象 | 开工前 | 收工后 | 结论 |
|---|---|---|---|
| `~/.omp` | 3928 条，digest `d246eddf…` | 删除 3 个测试 run 日志后 3928 条，digest `d246eddf…` | 路径集合一致；`agent.db`、`models.db`、运行日志内容有更新（omp 自身记账） |
| `~/.claude` | 471 条，digest `a2fc2a67…` | 471 条，digest `a2fc2a67…` | 完全一致 |
| `~/.codex` | 431 条，digest `383a9cf8…` | 434 条，digest `00341327…` | 多出 `state_5.sqlite-wal/-shm` 等 3 条运行期条目；`sessions/` 新文件 0；基线时已有 codex app-server 常驻，未把变化全部归因于本测试 |
| `~/.pi` | 不存在 | 不存在 | 一致 |
| `~/.config/omp` | 不存在 | 不存在 | 一致 |
| `~/.multica` | 未记录（首次出现 15:56） | 已删除 | 本次 Multica 探测创建，16 个空 pi-session 文件 |
| systemd user units | 11 项 | 11 项 | `diff` 无差异 |
| crontab | 4 条 | 4 条 | `diff` 无差异 |
| 端口 3100/54329 | 未监听 | 未监听 | 已停止 |
| Paperclip/PostgreSQL/multica/sleeper 进程 | 无 | 无 | 收工 `ps` 无匹配 |
| 仓库 `~/eval-repos/paperclip` | 干净 | `git status --porcelain` 0 行 | 未改代码 |
| 仓库 `~/eval-repos/multica` | 干净 | 0 行 | 未改代码 |
| 仓库 `omp-dispatch-desk` | 干净 | 写着报告前 0 行 | 只新增本报告 |

测试服务、内嵌 PostgreSQL、sleeper、Multica daemon 全部停止；3100 和 54329 端口关闭；`/tmp/paperclip-run-*` 为 0 个。本轮没有向 `.claude`、`.pi`、`~/.config/omp`、systemd、crontab 或任何被测仓库写入测试内容；`.omp` 与 `.codex` 的差异仅限运行期状态文件和日志，明细见上表。

保留的测试材料：`~/eval-repos/.data/paperclip-eval/`（112M，含数据库、run 日志、agent 脚本、side-effects.log）、`~/eval-repos/.data/multica-bin/`（29M，二进制与测试日志）、`/tmp/eval-remote-check-paperclip.md`、`/tmp/eval-review-paperclip.md`。

## 选型结论

在“允许各家模型跑自家 harness”的前提下，下一步选 **Paperclip**。

理由：

1. 三家里只有它把“独立验收”做成了服务端强制：任务配置 review stage 后，执行者的 `done` 被改成 `in_review`，审查者必须另一个人/agent，关单有审计记录。Hermes、OpenClaw、omp 调度台都停在工具层或提示词层，Multica 服务端没有这个闸门。
2. 官方 `process` adapter 就是“外部 CLI 当执行者”的正式装配点，不依赖 worker 转调；本轮 `omp -p` 端到端 62s + 34s 完成，产物正确。
3. 零 Docker、零 sudo、内嵌 PostgreSQL 自动建库，单机可起来；这对当前机器是硬约束。
4. 中断能自动发现并重派，比 Hermes/OpenClaw 的“卡死或人工重开”强一档。

代价与缺口：

- 没有飞书。若飞书入口是硬需求，Multica 的 Feishu/Lark 适配器更完整，但它必须起 Docker + PostgreSQL 17，而且当前服务端允许 agent 自己关单，需要先补 review 闸门。
- process adapter 不产出 token/费用；要用成本账本，得换原生 adapter 或自己解析 `omp` 用量回写 `cost-events`。
- 恢复是整段重跑。对外部有副作用的动作，需要执行脚本自己幂等，或者在任务层加“恢复前先核对产物”的步骤。
- 执行者被改派时 HTTP 请求会中止。执行者不能依赖 `PATCH` 的响应判断结果，下一次心跳必须重新读任务状态。
- 源码 dev 模式常驻约 2.2G；长期跑要换生产构建并重新量 RSS。
- 原生 runner 需要 Rust；没有 Rust 就固定 `runner: "legacy"`，并在 adapter 配置里写死，避免默认走 `paperclip` 时失败。
