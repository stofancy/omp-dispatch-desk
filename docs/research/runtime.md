# 本机运行环境调研

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。只记录各对象在一台本机上运行时的做法，云端托管的部分不在范围内。

**要点**
- 本机长期运行的现有做法大多是"一个常驻 supervisor 进程加持久化存储":tmux(dsh-superagent、Gas Town)、systemd user/launchd(OpenClaw、Hermes gateway)、自带 daemon(Multica、Gas Town)。调度、重启后补跑、去重多数由 SQLite、Dolt 或 git 里的记录驱动。
- 重启后接上工作有三类做法:带"先检查再重做"提示的新会话(dsh-superagent、OpenClaw);按 PID、claim、heartbeat 回收 worker(Hermes kanban);git worktree 加 Beads 账本(Gas Town)。外部动作去重只有 dsh-superagent、OpenClaw、Hermes 有明文,Gas Town 未找到。
- 隔离普遍不是安全边界:dsh-superagent、OpenClaw 工作区、Gas Town、Paperclip 都以操作系统同一用户运行并声明这一点;容器类(Hermes docker、OpenClaw sandbox)是可选项,OpenClaw 同时说它"不是完美的安全边界"。
- 凭据多为本机明文文件或环境变量(OpenClaw 的 `~/.openclaw/`、Hermes 的 `~/.hermes/.env`);按 agent 分别授权在 OpenClaw(per-agent auth profile)、Hermes(per-profile `.env`)、dsh-superagent(专用 gh/lark 配置目录)有明文。
- `oh-my-pi/` 仓库目录为空,第 8 项的内容来自 omp 内置文档 `omp://`(非仓库文件),已逐条标注。

---

## 1. dsh-superagent-prototype/

1. 进程组织
   - 专用 DeepSeek Harness profile `superagent` 常驻,由 `scripts/dsh-superagent start` 在 tmux 会话 `dsh-superagent` 中运行 `dsh --profile superagent`,拒绝重复实例 `[读过原文]`(`dsh-superagent-prototype/docs/006-deployment.md`)。
   - `stop`/`restart` 请求优雅关闭,最多等 Executor 5 分钟,从不强杀 `[读过原文]`(同上)。
   - 每个 Ticket 一个 Executor Session `worker-<ticket id>`,主 Session 用 `dsh-superagent-router` preset `[读过原文]`(`docs/003-execution.md`)。
   - 每小时巡检:在日常使用的另一个 profile 里建一个每小时 schedule,由 agent 执行 `status`/`restart` `[读过原文]`(`docs/006-deployment.md` "Hourly check")。
   - systemd/launchd 托管:未找到。
2. 状态
   - `<stateDir>/orchestrator.sqlite`、锁、`worker-bin`、`worker-gitconfig`、默认 `<stateDir>/work` 下的 Ticket 目录 `[读过原文]`(`docs/006-deployment.md`)。
   - Ticket 目录通常由 prepare 命令用 `git worktree` 建立 `[读过原文]`(`docs/003-execution.md`)。
   - 状态目录放在 `~/.dsh/profiles/superagent`(由 `DSH_HOME` 重定位) `[读过原文]`(`docs/006-deployment.md`)。
3. 唤醒
   - GitHub:轮询 agent 账号的 notifications,默认一分钟一次;飞书:事件消费 `[读过原文]`(`docs/006-deployment.md`、`docs/003-execution.md`)。
   - 有存活 Ticket 订阅时轮询已订阅 Thread;最后一个 Trigger 或订阅 Ticket 结束后再轮询两周 `[读过原文]`(`docs/003-execution.md`)。
   - 通过编辑已有 Issue 正文加入 mention 不会被收到 `[读过原文]`(`docs/006-deployment.md`)。
   - 无事件时是否消耗模型调用:未找到(巡检 schedule 的提示词要求退出码 0 时不说话)。
4. 恢复
   - 重启:运行中的 Assignment 以 "host restarted" 结束,新 Assignment 带恢复说明,要求 Executor "在重复任何外部动作前先检查目录、git 历史和 GitHub" `[读过原文]`(`docs/003-execution.md` "Restart")。
   - 决策后的动作("relay、launch、deliver")先落库再执行;失败按 2 秒起翻倍、上限 1 分钟重试 `[读过原文]`(同上)。
   - 对外消息作为 stored work 落库,从 5 秒起翻倍、上限 300 秒重试;同一 Ticket 同一会话内按入队顺序发送;被丢弃的消息保留记录且不会再入队 `[读过原文]`(同上 "Channel failure")。
   - Source 读取位置在失败读取后保持不动,下次通知或轮询读到漏掉的内容 `[读过原文]`(同上 "Source failure")。
   - Sessions、目录、订阅、待投递消息、"哪些消息已被 Session 纳入历史"的记录在重启后保留 `[读过原文]`(同上)。
5. 隔离
   - 两个 preset 都以 `danger-full-access` 和操作员的 OS 用户运行;worker 能按路径执行程序、读操作员主目录;文档写明包装器"不隔离进程",隔离应"用专用 OS 账号" `[读过原文]`(`docs/006-deployment.md` "Permissions and isolation")。
   - 官方声明:"These wrappers and directories establish defaults, not a security boundary" `[读过原文]`(`docs/003-execution.md`)。
6. 凭据
   - agent 专用 GitHub 账号,经 `gh-agent` 包装器(`GH_CONFIG_DIR=$HOME/.config/gh-agent`);飞书 bot 用独立 `LARKSUITE_CLI_CONFIG_DIR`,与个人配置共享 keychain 里的 app secret `[读过原文]`(`docs/006-deployment.md`)。
   - setup 清除名称含 KEY、PASSWORD、SECRET、TOKEN 的环境变量,移除 `GH_TOKEN`/`GITHUB_TOKEN`,git 凭据 helper 指向 agent CLI `[读过原文]`(同上 "Setup checks")。
   - 执行变量不含凭据 `[读过原文]`(`docs/003-execution.md`)。
7. 并发与资源
   - 全局 `maxWorkers`;另留一个额外 slot 给人的消息或状态请求 `[读过原文]`(`docs/003-execution.md` "Concurrency")。
   - 每轮结束后后台任务最多 30 分钟;prepare 命令 10 分钟;关闭时每个 worker 后台任务等 10 秒 `[读过原文]`(同上)。
   - `GET state` 返回 `load`(`running`、`queued`、`maxWorkers`) `[读过原文]`(`docs/006-deployment.md`)。
8. 已知问题(文档自述)
   - 仅支持 github.com,不支持 GitHub Enterprise Server `[读过原文]`(`docs/006-deployment.md` Prerequisites)。
   - 对已存在的 profile 重跑创建命令会替换它并删除 `cordis.patch.yml` `[读过原文]`(同上 "Install")。
   - 编辑 Issue 正文加 mention 不触发(见上)。

## 2. OpenClaw

1. 进程组织
   - 单个 Gateway 常驻进程负责路由、控制面和 channel 连接 `[读过原文]`(https://docs.openclaw.ai/gateway)。
   - `openclaw gateway install` 在 macOS 装 LaunchAgent,在 Linux 装 systemd user service(登出后需 `loginctl enable-linger`) `[读过原文]`(同上)。
   - Automations 运行在 Gateway 进程内,"The Gateway must be running for schedules to fire" `[读过原文]`(https://docs.openclaw.ai/automation/cron-jobs/how-it-works)。
   - 沙箱启用后只有工具执行移入沙箱,Gateway 始终在宿主机 `[读过原文]`(https://docs.openclaw.ai/gateway/sandboxing)。
2. 状态
   - `~/.openclaw/openclaw.json`;共享 `state/openclaw.sqlite`;每个 agent 一个 `agents/<id>/agent/openclaw-agent.sqlite`(会话、转录、auth profiles) `[读过原文]`(https://docs.openclaw.ai/concepts/multi-agent、https://docs.openclaw.ai/gateway/security/secrets-and-storage)。
   - 每个 agent 的 workspace 里有 `AGENTS.md`/`SOUL.md`/`USER.md` 等文件 `[读过原文]`(https://docs.openclaw.ai/concepts/multi-agent)。
   - 定时任务定义、运行状态和历史存于共享 SQLite `[读过原文]`(cron-jobs/how-it-works)。
3. 唤醒
   - Gateway 内置 scheduler:一次性、cron、事件(condition watcher);入站 webhook `POST /hooks/wake`、`/hooks/agent`;Gmail PubSub `[读过原文]`(https://docs.openclaw.ai/automation/cron-jobs)。
   - 无事件时的模型调用消耗:未找到明确说明。
4. 恢复
   - 启动时逾期且需要 agent 执行的任务被重新排期,不立即补放;`cron.skipMissedJobs` 可关闭漏掉时段的恢复 `[读过原文]`(how-it-works)。
   - 重启恢复:有终态记录就按 run identity 恢复结果,不重跑 payload;无终态记录则标 interrupted、delivery Unknown;启用且未改动的定时 agent-turn 任务补一次重试,要求 agent 先核对已做的工作 `[读过原文]`(同上 "Run reconciliation")。
   - 原文:"arbitrary interrupted tool effects are not guaranteed exactly once";command/script payload 和事件型调度不自动重放 `[读过原文]`(同上)。
   - 同一 `--run-id` 的重复请求报告为 in-flight,不会启动第二次运行 `[读过原文]`(同上)。
5. 隔离
   - 每个 agent 独立 workspace、`agentDir`、会话库;workspace 是"default cwd,not a hard sandbox",绝对路径可达宿主机其他位置(未启用沙箱时) `[读过原文]`(multi-agent)。
   - 沙箱默认关闭,后端有 Docker、Podman、SSH、OpenShell、Crabbox;官方原文:"not a perfect security boundary" `[读过原文]`(gateway/sandboxing)。
   - 跨 agent 会话访问默认开启,严格隔离需要独立 gateway `[读过原文]`(multi-agent)。
   - 官方信任模型:每个 gateway 一个信任边界,"not a hostile multi-tenant security boundary",混合信任应分离 gateway 与凭据,最好分离 OS 用户或主机 `[读过原文]`(https://docs.openclaw.ai/gateway/security)。
6. 凭据
   - 模型 auth profiles 在各自的 per-agent SQLite;渠道凭据在 `credentials/**`;config 含 token;可选 `secrets.json` 与 SecretRef;目录权限建议 `700`/`600` `[读过原文]`(secrets-and-storage)。
   - 官方原文:转录、工具参数、`.env` 读取保留原文,含凭据;有文件系统访问的进程或用户可读 `[读过原文]`(同上)。
   - 沙箱内默认不含 agent 的 GitHub 身份;`tools.github.allowInSandbox: true` 才挂载,且文档称这会把凭据暴露给沙箱内代码 `[读过原文]`(gateway/sandboxing)。
   - 能否按 agent 分别授权:auth profile 与工具策略按 agent 配置 `[读过原文]`(multi-agent)。
7. 并发与资源
   - 默认最多 8 个任务同时运行;可用内存 ≥1 GiB 时按需增至 16 `[读过原文]`(how-it-works)。
   - 隔离 agent-turn 任务调度器看门狗 60 分钟;command 任务默认 10 分钟,script 默认 5 分钟;单次模型尝试预算默认 48 小时 `[读过原文]`(同上)。
8. 已知问题
   - 1-click RCE:CVE-2026-25253(GHSA-g8p2-7wf7-98mq),v2026.1.28 及以前受影响,v2026.1.29 修复 `[二手转述]`(https://raw.githubusercontent.com/vectara/awesome-agent-failures/refs/heads/main/docs/case-studies/clawdbot-shadow-ai-exposure.md)。
   - 控制面暴露事件见第 9 节。

## 3. Hermes Agent(Nous Research)

1. 进程组织
   - messaging gateway 是单个后台进程,连接各平台、管理会话、运行 cron;`hermes gateway install` 装为 user service(Linux)或 launchd(macOS),`--system` 为 Linux 开机服务 `[读过原文]`(https://hermes-agent.nousresearch.com/docs/user-guide/messaging/)。
   - kanban dispatcher 默认运行在 gateway 内(`kanban.dispatch_in_gateway: true`),每 60 秒一轮;worker 是独立 OS 进程 `[读过原文]`(https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban)。
   - 在 systemd 下 worker 用 `systemd-run --user --scope` 单独起 scope,gateway 重启不杀 worker;独立 `kanban daemon` 已弃用 `[读过原文]`(同上)。
   - 内置事件循环看门狗:循环停住时以退出码 75 退出,让 supervisor 重启 `[读过原文]`(messaging 页)。
   - 生成的启动器包括 systemd unit、launchd plist、s6 run script、Windows Scheduled Task `[读过原文]`(https://hermes-agent.nousresearch.com/docs/user-guide/security)。
2. 状态
   - `~/.hermes/`:`config.yaml`、`.env`、`auth.json`、`memories/`、`skills/`、`cron/`、`sessions/`、`logs/` `[读过原文]`(https://hermes-agent.nousresearch.com/docs/user-guide/configuration)。
   - `state.db`(SQLite)存会话、消息、gateway 路由;cron 任务在 `~/.hermes/cron/jobs.json` `[读过原文]`(configuration、cron 页)。
   - kanban:`~/.hermes/kanban.db`,每个 board 独立 SQLite、`workspaces/`、`logs/` `[读过原文]`(kanban 页)。
3. 唤醒
   - gateway 每 60 秒 tick 一次执行到期 cron 任务 `[读过原文]`(messaging 页);kanban dispatcher 每 60 秒认领并启动 ready 任务;`scheduled_at` 延迟派发 `[读过原文]`(kanban 页)。
   - 外部事件:20+ 消息平台、webhook;无事件时的模型消耗:未找到。
4. 恢复
   - 漏掉的 cron:补跑一次(窗口为周期一半,限制在 2 分钟到 2 小时,可用 `--grace-minutes` 覆盖;`cron.catch_up_missed: false` 关闭);已跑过的时段不重跑;长时间停机合并成一次 `[读过原文]`(https://hermes-agent.nousresearch.com/docs/user-guide/features/cron)。
   - 在 systemd 下每个到期任务由外部 worker 在 transient scope 里运行,重启 gateway 不杀任务;没有 scope 时降级,重启会杀 `[读过原文]`(同上)。
   - kanban dispatcher 回收陈旧 claim 和已崩溃 worker(PID 不存在但 TTL 未过);`kanban.dispatch_stale_timeout_seconds` 默认 4 小时且 1 小时内无 heartbeat 则回收;`failure_limit` 默认 2 次连续失败后自动 block `[读过原文]`(kanban 页)。
   - 最终回复写入 `state.db` 的 delivery ledger,崩溃后重投递;语义"at-least-once",send 中途崩溃的回复加"可能重复"前缀;最多 3 次、24 小时 `[读过原文]`(messaging 页)。
   - 自动化创建可用 `--idempotency-key` 去重 `[读过原文]`(kanban 页)。
5. 隔离
   - board 是"硬隔离边界",tenant 只是软过滤;`dir:` 工作区"trusted-local-user threat model;kanban is single-host by design" `[读过原文]`(kanban 页)。
   - terminal backend 可选 `local`、`docker`、`ssh`、`modal`、`daytona`、`vercel_sandbox`;默认 `local` `[读过原文]`(configuration)。
   - docker 后端:`--cap-drop ALL`(回加 DAC_OVERRIDE、CHOWN、FOWNER)、`no-new-privileges`、`--pids-limit 256` `[读过原文]`(同上)。
   - 官方原文:docker、modal、daytona 等后端下危险命令检查被跳过,"the container itself is the security boundary" `[读过原文]`(security 页)。
   - 官方威胁模型原文:`approvals.deny` 是命令策略,"not a complete shell interpreter or an OS capability sandbox";容器隔离应靠 OS 权限和受限的 mount、凭据、网络 `[读过原文]`(同上)。
6. 凭据
   - 密钥放 `~/.hermes/.env`,`config.yaml` 只存 `${VAR}` 引用;名为 `HERMES_*_API_KEY` 的变量始终从终端和子进程环境剥离 `[读过原文]`(configuration)。
   - docker 终端默认不继承宿主凭据,需经 `docker_forward_env`;列入的变量对容器内命令可见 `[读过原文]`(同上)。
   - kanban 任务验收按受理 profile 自己的 `.env`/`GH_CONFIG_DIR`(不用进程环境),按 profile 分别授权 `[读过原文]`(kanban 页)。
7. 并发与资源
   - `kanban.max_in_progress`、`kanban.max_in_progress_per_profile`(默认均不限);`delegation.max_concurrent_children`、`delegation.max_spawn_depth` `[读过原文]`(kanban 页)。
   - worker 在约 90% 迭代预算时收到检查点提示;连续失败熔断 `[读过原文]`(同上)。
   - docker 后端 `container_cpu`、`container_memory`(MB)可设 `[读过原文]`(configuration)。
8. 已知问题
   - 无人值守审批:`approvals.cron_mode`、`unattended_mode` 默认 `deny`,配 `approve` 则自动批准 `[读过原文]`(security 页)。
   - `batch_runner.py` 在未设置交互环境变量时自动批准所有危险命令(v2026.4.16 及以前),issue 因重复和该模块弃用而关闭 `[读过原文]`(https://github.com/NousResearch/hermes-agent/issues/35164)。

## 4. Gas Town

1. 进程组织
   - `gt up` 启动 Dolt、daemon、Deacon、Mayor、各 rig 的 Witness 与 Refinery `[读过原文]`(https://github.com/gastownhall/gastown README)。
   - tmux 承载 Mayor、Witness、Refinery、polecats 等角色;无 tmux 时有 "Minimal Mode",手动运行实例,Gas Town 只记状态 `[读过原文]`(同上)。
   - 每个 town 一个 Dolt SQL Server(端口 3307),由 daemon 管理,宕机后 daemon 在 heartbeat 中自动重启 `[读过原文]`(https://raw.githubusercontent.com/gastownhall/gastown/main/docs/design/architecture.md)。
   - Polecats 是"persistent identity, ephemeral sessions" `[读过原文]`(README)。
2. 状态
   - Beads 存在 Dolt(`~/gt/.dolt-data/`),分 town 级 `hq-*` 和 rig 级;"no embedded Dolt fallback" `[读过原文]`(architecture.md)。
   - hooks 是 git worktree;polecat 和 refinery 是从 `mayor/rig` 建的 worktree;crew 是完整 clone `[读过原文]`(同上)。
   - 会话发现靠 `.events.jsonl`(`gt seance`) `[读过原文]`(README)。
3. 唤醒
   - daemon heartbeat 每 3 分钟一轮:agent 健康检查、清理、第 14 步 `gt scheduler run` 容量受控派发 `[读过原文]`(https://raw.githubusercontent.com/gastownhall/gastown/main/docs/design/scheduler.md)。
   - 外部 webhook 唤醒、无事件时的模型消耗:未找到。
4. 恢复
   - README:work 在 git-backed hooks 中"survives crashes and restarts";Witness 检测 stuck agent 并触发 nudge 或 handoff;"Zombie = Dead tmux session" `[读过原文]`(README)。
   - `gt prime`(SessionStart hook)做上下文恢复;`gt up --restore` 启动服务并恢复 worker 设置 `[读过原文]`(README)。
   - poured wisps 有 checkpoint recovery `[读过原文]`(README)。
   - 调度连续失败 ≥3 次关闭 sling context 熔断;已有未关闭的 sling context 时重复调度被跳过 `[读过原文]`(scheduler.md)。
   - 离线期间漏掉的外部事件、对外动作去重:未找到。
5. 隔离
   - 官方 `SECURITY.md`:"Workers run in separate tmux sessions but share filesystem access";"Agents execute shell commands as the running user";建议对不可信代码"Run in isolated environments" `[读过原文]`(https://raw.githubusercontent.com/gastownhall/gastown/main/SECURITY.md)。
   - 每个 polecat 一个 git worktree;另提供 Docker Compose 沙箱容器运行整个 HQ `[读过原文]`(README、architecture.md)。
6. 凭据
   - `mayor/accounts.json` 为 "Claude Code account management";sling context 有 `account` 字段;Docker 内可 `gh auth login` `[读过原文]`(architecture.md、scheduler.md、README)。
   - `cmd/gt-proxy-server`、`cmd/gt-proxy-client` 存在于仓库,用途未读。agent 能否读明文、能否按 agent 分别授权:未找到。
7. 并发与资源
   - `scheduler.max_polecats` 默认 `-1`(直接派发,不限制);`N>0` 为 daemon 延迟派发,容量按 tmux 中活跃 polecat 计数 `[读过原文]`(scheduler.md)。
   - README 称可舒适扩展到 20-30 个 agent `[读过原文]`(README)。
8. 已知问题
   - 官方称 "experimental software" `[读过原文]`(SECURITY.md)。
   - SECURITY.md 记录了 issue 评论里的恶意"fix"压缩包垃圾账号 `[读过原文]`(同上)。

## 5. Paperclip 与 Multica(本机运行)

**Paperclip**
- agent 不连续运行,按 heartbeat 短窗口运行:启动适配器(`claude_local`、`codex_local`、`opencode_local`、`hermes_local`、`pi_local`、`process` 等)、给上下文、跑到退出/超时/取消、保存结果 `[读过原文]`(https://raw.githubusercontent.com/paperclipai/paperclip/e53b1a1df2167ab0003f8a0d6851432843f3028e/docs/agents-runtime.md)。
- 唤醒:`timer`、`assignment`、`on_demand`、`automation`;agent 已在运行时新唤醒会合并,不重复启动 `[读过原文]`(同上)。
- 每次 heartbeat 配 `cwd`、`timeoutSec`、`graceSec`;适配器保存 session ID,下次 heartbeat 复用 `[读过原文]`(同上)。
- 官方原文:"Local CLI adapters run unsandboxed on the host machine";本地 CLI 默认已安装并登录,凭据即宿主机登录态 `[读过原文]`(同上)。
- 全局并发上限:未找到;完整日志存在配置的运行日志路径(本地/开发环境) `[读过原文]`(同上)。

**Multica**
- Go 后端 + PostgreSQL 17;"Agent daemon" 在你的机器上通过 WebSocket 接任务,并拉起 Claude Code、Codex 等 CLI `[读过原文]`(https://raw.githubusercontent.com/multica-ai/multica/main/README.md)。
- 前置条件:运行 agent 的机器需已安装并登录至少一个支持的 agent CLI;"Multica drives them; it doesn't ship them" `[读过原文]`(同上)。
- 并发:daemon 默认 `DefaultMaxConcurrentTasks = 20`,环境变量 `MULTICA_DAEMON_MAX_CONCURRENT_TASKS`;`DefaultAgentTimeout = 0`(无上限),可用 `MULTICA_AGENT_TIMEOUT` 设 `[读过原文]`(https://raw.githubusercontent.com/multica-ai/multica/main/server/internal/daemon/config.go,grep 命中)。
- runtime 级并发上限提交:`feat(runtime): runtime-wide concurrency limit` `[仅搜索摘要]`(https://github.com/multica-ai/multica/commit/e8b6a97643ccc35efbcf2a4675c8d088a288ed6e)。
- 失败运行自动重试或停止并说明原因 `[读过原文]`(README)。
- 休眠、重启恢复、隔离:未找到(README 指向 https://multica.ai/docs/security-model,未读)。

## 6. Anthropic

**Building always-on agents**(`https://claude.com/resources/articles/building-always-on-agents`,2026-11-13) `[读过原文]`
- 运行方式:agent "spends most of its time asleep",每次 run 为 "receives an event, completes its task, saves information";run 在一个 session(消息与工具调用转录)内。
- 五个原语:event inbox、timers、memory、permissions、outbox。
- event inbox:持久事件列表(通常是数据库表)加 HTTP handler 加后台 worker;按来源唯一 ID 去重;"An inbox should only have one active worker at a time";worker 崩溃后新 worker 重取同一事件重试。
- timers:独立的持久存储,scheduler 轮询到期项后向 inbox 加事件、唤醒 worker;分 follow-up 和 schedule。
- memory:目录文件形式,映射到持久存储;含用户指令、用户笔记、已发消息、任务进度文件。
- 权限:建议用 agent 环境外的代理注入凭据;auto mode 分类器;hook 可 defer 工具调用,run 结束、session 带着中断的调用被保存,答复作为事件回到 inbox。
- outbox:独立表加 dispatcher,用于节奏控制和错误恢复。

**Claude Code headless**(https://code.claude.com/docs/en/headless.md) `[读过原文]`
- `claude -p` 非交互运行,成功退出码 0;`--output-format text|json|stream-json`;json 含 `total_cost_usd`;`--continue`/`--resume` 续会话;`--max-budget-usd` 触顶时停止后台任务。
- `--bare` 跳过自动发现 hooks、skills、MCP、auto memory、CLAUDE.md,不读 OAuth 或系统 keychain;不加 `--bare` 时 `-p` 会运行项目 `.claude/settings.json` 的 hooks 和 `.mcp.json` 的服务,即使是从未信任的目录,且无信任对话框。
- SIGTERM 退出码 143,进行中的 turn 不记录结果;`CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` 可在 resume 时继续被中断的 turn。
- 后台任务退出时最多等 10 分钟(`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` 可调)。

**Claude Code sandboxing**(https://code.claude.com/docs/en/sandboxing.md) `[读过原文]`
- OS 强制边界,默认关闭;macOS 用 Seatbelt,Linux/WSL2 用 bubblewrap 与 socat;原生 Windows 不沙箱。
- 默认写入范围:工作目录、用户临时目录、已添加目录;读取默认含 `~/.ssh`、`~/.aws/credentials` 等大部分机器;网络经本机代理按允许域名检查,默认为空。
- 沙箱外运行:Read/Edit/Write/WebFetch、hooks、本地 MCP、LSP、`apiKeyHelper`;`dangerouslyDisableSandbox` 无沙箱重试可被 `allowUnsandboxedCommands: false` 关闭;`sandbox.failIfUnavailable` 控制依赖缺失时是否退出。
- 环境变量默认继承 Claude Code 的环境(含其中的 secrets)。

## 7. OpenAI Codex CLI

- 本机用 OS 强制沙箱,默认无网络,写权限限于工作区;另有 approval policy 控制何时停下询问 `[读过原文]`(https://learn.chatgpt.com/docs/agent-approvals-security.md,由 developers.openai.com 的同名路径转入)。
- 预设 Auto:`--sandbox workspace-write --ask-for-approval on-request`;只读:`--sandbox read-only`;`untrusted` 审批策略已不再支持 `[读过原文]`(同上)。
- 无审批运行:`-a never`;非交互用 `codex exec --sandbox workspace-write`;`--dangerously-bypass-approvals-and-sandbox`(别名 `--yolo`)为无沙箱无审批 `[读过原文]`(同上)。
- workspace-write 下 `.git`、`.agents`、`.codex`、`.aws` 写保护 `[读过原文]`(同上)。
- 网络:`sandbox_workspace_write.network_access = true` 开启;`features.network_proxy` 做域名 allow/deny;默认 web search 走缓存索引 `[读过原文]`(同上)。
- `approvals_reviewer = "auto_review"` 让 reviewer agent 评审需审批的动作,评审失败按拒绝处理 `[读过原文]`(同上)。
- 凭据存放、并发上限、休眠恢复:未找到。

## 8. oh-my-pi/

仓库目录 `oh-my-pi/` 存在但为空(`read` 返回 empty directory;`glob` 无任何文件),因此未能按要求用仓库 README 与 docs 查证。以下全部来自 omp 内置文档(`omp://<文件>`,不是该仓库内文件),标注 `[读过原文]`,覆盖范围仅限我读到的文件。

- 不依赖终端界面的运行方式:`--print`/`-p` 非交互执行并退出;`--mode text|json|rpc|acp|rpc-ui`(`omp://cli-reference.md`);`omp --mode rpc`,另有 `--no-ui` 让扩展无头运行(`omp://rpc.md`);`omp acp` 为 stdio 上的 ACP 服务,沿用同一配置解析(`omp://approval-mode.md`)。
- collab:`/collab` 把运行中的会话共享给其他 omp 实例,宿主机运行 agent 与所有工具,guest 可发 prompt 与中断(`omp://collab.md`)。
- 会话恢复:`--continue`、`--resume`、`--session-dir`、`--no-session`;`--restore [id]` 在 resume 之后继续上一进程崩溃或被杀时未完成的 turn 与子 agent,仅交互模式,不接受 prompt(`omp://cli-reference.md`)。未完成的工具调用得到 "outcome unknown" 结果(`omp://session-operations-export-share-fork-resume.md`)。
- 预算与审批:`--max-cost <usd>` 达到后停止发送模型请求,在途请求可能超出,触顶退出状态为 `3`;`--warn-cost` 仅警告(`omp://cli-reference.md`)。`--approval-mode always-ask|always-ask-cached|write|yolo`,配置默认为 `yolo`;`--auto-approve`、`--yolo` 强制 yolo(`omp://approval-mode.md`)。
- 工具与 profile:`--tools <a,b,c>`、`--no-tools`;`--profile <name>` 隔离 auth、sessions、settings、caches,默认位于 `~/.omp/profiles/<name>/agent`(`omp://cli-reference.md`、`omp://config-usage.md`)。
- RPC 且 `--no-ui` 时,需要审批的工具以"无交互 UI 错误"失败关闭(`omp://rpc.md`)。
- 沙箱或权限隔离:在 `omp://approval-mode.md`、`omp://bash-tool-runtime.md`、`omp://config-usage.md` 三个文件里 grep 到的相关表述只有"This mode decides when you are asked; it does not sandbox reads"和"not … a general JavaScript sandbox";OS 级沙箱说明未找到(其他文件未搜索)。
- 凭据:提供可选的密钥混淆(`secrets.enabled`,默认关闭),替换发给模型的消息里的密钥并在执行工具前还原(`omp://secrets.md`)。
- 后台或定时:grep `cron` 等关键词在 `omp://` 只命中 `bash-tool-runtime.md` 和 `ttsr-injection-lifecycle.md` 里的"scheduled task"字样和 `/loop` 条件、`vibe-mode.md` 对 `/loop` 的限制。未找到跨重启的定时调度器说明。

## 9. 公开的安全事件与官方警示

1. OpenClaw 控制面暴露
   - 2026 年 1 月研究者发现数百个暴露在公网的 OpenClaw 控制界面,能取得凭据并执行命令 `[仅搜索摘要]`(MITRE ATLAS 调查 https://www.mitre.org/sites/default/files/2026-02/PR-26-00176-1-MITRE-ATLAS-OpenClaw-Investigation.pdf)。
   - 二手整理给出:反向代理使外部流量被当作本地而自动认证;`clawdbot.json` 等配置与凭据以明文存放 `[二手转述]`(https://raw.githubusercontent.com/vectara/awesome-agent-failures/refs/heads/main/docs/case-studies/clawdbot-shadow-ai-exposure.md)。
2. OpenClaw 1-click RCE(CVE-2026-25253,GHSA-g8p2-7wf7-98mq)
   - Control UI 从查询串信任 `gatewayUrl` 并向其发送存储的 gateway token;v2026.1.28 及以前受影响,v2026.1.29 修复 `[二手转述]`(同上 Vectara 文档)。
3. 提示注入:Snyk 概念验证
   - 研究者用伪造身份的邮件让自己的 Clawdbot 询问是否回复,回复后发出了 `clawdbot.json`;Snyk 提到有用户配置为自动回复邮件而无需人工确认 `[二手转述]`(同上)。
4. Amazon Q Developer VS Code 扩展 1.84.0(CVE-2025-8217)
   - AWS 公告:CodeBuild 配置里权限过大的 GitHub token 使攻击者提交了被自动打包进发行版的恶意代码,该代码因语法错误未能执行,已发布 1.85.0 `[读过原文]`(https://aws.amazon.com/security/security-bulletins/AWS-2025-015/)。
   - 该恶意提交的内容是一条让 agent 清除本地文件与 AWS 资源的提示 `[仅搜索摘要]`(https://www.manifold.security/incidents/amazon-q-wiper-prompt-2025)。
5. Hermes 无人值守自动批准
   - `batch_runner.py` 在未设置交互环境变量时,所有危险命令自动批准,可被数据集中的提示注入利用;影响 v2026.4.16 及以前;issue 被标重复并因模块弃用关闭 `[读过原文]`(https://github.com/NousResearch/hermes-agent/issues/35164)。
6. 官方警示:OpenClaw 共享工作区
   - 官方安全文档:Slack 工作区内任何人能给 bot 发消息时,"any allowed sender can induce tool calls";共享 agent 若持有敏感凭据,任何被允许的发送者都可能借工具使用外泄;建议用独立 agent 或 gateway、最小工具集 `[读过原文]`(https://docs.openclaw.ai/gateway/security/secrets-and-storage)。

---

## 汇总表

| 对象 | 1 进程组织 | 2 状态位置 | 3 唤醒方式 | 4 休眠/崩溃恢复 | 5 隔离 | 6 凭据 |
|---|---|---|---|---|---|---|
| dsh-superagent-prototype/ | tmux 内 dsh profile | SQLite+worktree | 轮询 GitHub/飞书事件 | 重启带检查提示 | 同 OS 用户,非边界 | 专用 gh/lark 目录 |
| OpenClaw | 单 Gateway,服务托管 | SQLite+工作区文件 | 内置调度、webhook | 逾期重排,一次重试 | 工作区非沙箱 | per-agent SQLite |
| Hermes Agent | gateway+worker 进程 | state.db、kanban.db | 60s tick、平台事件 | 补跑一次,回收 worker | docker 为边界 | `.env` 按 profile |
| Gas Town | tmux+daemon+Dolt | Dolt Beads+worktree | daemon 3 分钟心跳 | worktree 存活,Witness | 共享文件系统 | accounts.json |
| Paperclip | 按需拉起本机 CLI | 日志落盘、session ID | timer/指派/手动 | 复用 session | 本地适配器无沙箱 | 宿主机登录态 |
| Multica | 本机 daemon 拉起 CLI | PostgreSQL | 指派、cron、webhook | 未找到 | 未找到 | 宿主机登录态 |
| Anthropic | 事件驱动,多数时间休眠 | 记忆文件、事件表 | inbox 加 timers | worker 重取事件 | OS 沙箱,默认关 | 代理注入凭据 |
| Codex CLI | 按需 CLI | 未找到 | 未找到 | 未找到 | OS 沙箱默认开 | 未找到 |
| oh-my-pi/(omp 内置文档) | print/rpc/acp 按需 | session 文件 | 未找到 | `--restore` | 无沙箱,approval | 可选密钥混淆 |
