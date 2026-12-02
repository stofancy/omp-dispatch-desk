# Hermes Agent 专项调研

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

**要点**
- Hermes Agent：Nous Research 维护，MIT，Python；稳定版 v0.23.3（2026-11-20）。多 agent 原生件有 profile、`delegate_task`、kanban（SQLite 看板）、Bot Mode。
- 看板自带熔断、评论、阻塞和 PR 完成契约，也有 `review` 状态。未找到"发件箱"或统一的发送前拦截；审批针对 shell 命令和脚本，不针对对外消息。
- profile 只隔离状态，不是沙箱；本机默认后端 `local` 拥有用户全部文件权限。官方安全页也说明了这一点。
- 长期使用的问题集中在：skill 膨胀与 curator 合并、`hermes update` 事故、cron 模型漂移、多 agent 互聊失控；已公开的事故有 CVE-2026-53870 和泰国财政部案。
- 与 OpenClaw 的差别见 B 表。官方迁移命令是 `hermes import-agent openclaw`，旧写法 `hermes claw migrate` 仍可用。

---

## A. Hermes Agent 本身

### A1 项目现状
- 维护方 Nous Research，MIT 许可，语言 Python。仓库 stars 265,562，forks 60,086。`[读过原文]` https://github.com/NousResearch/hermes-agent
- 最新稳定版 v0.23.3（2026-11-20，标 Latest）。另有 2026-11-23 的 canary 预发布 `canary.20261123T065600Z-v0.23.3`，该次发布页列出 115 名贡献者。`[读过原文]` https://github.com/NousResearch/hermes-agent/releases
- 发布节奏样本：
  - v0.16.0 = 2026.6.5。`[读过原文]` https://vulnerability.circl.lu/vuln/GHSA-99F9-J8R3-P853
  - v0.19.0 = v2026.7.20。`[二手转述]` https://news.qiniu.com/archives/1785119159395
  - v0.23.1 = 2026-11-10。`[二手转述]` https://raw.githubusercontent.com/AtlasOmnia/hermes-megathreads/refs/heads/main/megathreads/multi-agent-profiles-2026-06.md
  - tag `v2026.8.13`、`v2026.8.27` 见 hermes-tenant README 与 updating.md 链接。`[仅搜索摘要]`
  - 七牛文称"约双周一个大版本"。`[二手转述]`
- 贡献者规模：七牛文称超过 450 人（2026-07）。`[二手转述]` 同上七牛链接
- 官方路线图页：未找到。
- 与多 agent 相关的在途工作：七牛文称截至 2026-07，`swarm` 只以 open issue/PR 存在，CLI 无 `hermes kanban swarm`。`[二手转述]` 同上七牛链接
- 已发布的相关能力：Bot Mode 群聊在 v0.23.0 出现，v0.23.1 起新群聊全部由 gateway 驱动。`[二手转述]` 同上 megathread。Bot Mode 文档本身 `[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/bot-mode

### A2 核心结构
- CLI：`hermes`（TUI/命令）。gateway：单进程，官方首页称 20+ 渠道。`[读过原文]` https://hermes-agent.nousresearch.com/docs/
- profile：一个独立 Hermes home 目录，位于 `~/.hermes/profiles/<name>/`。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/profiles
- session：存于 `~/.hermes/state.db`（SQLite，FTS5 检索）；消息渠道里一个聊天是一个跨重启的连续 session。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/memory
- toolset：`hermes tools` 配置；每个平台单独选择，见 `platform_toolsets.<platform>`。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban
- terminal backend：local、docker、ssh、daytona、modal、vercel_sandbox，另有插件后端（singularity、sprites）。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/security
- 关系：profile 页写"每个 profile 各跑一个 gateway 进程"。多 gateway 页写"一台主机一个 host gateway 服务所有 profile"（`gateway.multiplex_profiles` 默认 true）；给命名 profile 单独装 gateway 默认被拒（exit 78），除非 `--force` 或 `gateway.standalone: true`（后者标明是临时垫片）。kanban dispatcher 默认运行在 gateway 内。两页说法不一致，以多 gateway 页为新。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/multi-profile-gateways

### A3 profile
- 一个 profile 含 `config.yaml`、`.env`、`SOUL.md`、memories、sessions、skills、cron jobs、`state.db`、gateway 状态。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/profiles
- 创建方式：`hermes profile create <name>`，可选 `--clone`、`--clone-all`、`--description`。clone 不复制消息渠道的 token 和 allowlist；`--clone-all` 不复制 cron、会话历史和 OAuth 登录（单次使用的 refresh token 共享，不复制）。同上
- 并存与常驻：
  - 默认由一个 host gateway 多路复用所有 profile，各 turn 用被路由 profile 的配置、skills、记忆、SOUL 和密钥。
  - 暂停单个 profile：`hermes -p X gateway stop`，写 `gateway.parked` 标记。
  - 两个 profile 用同一 bot token，第二个 gateway 会被拦。
  - 官方 Docker 镜像里每 profile 的 gateway 由 s6-overlay 监管。
  - 来源：profiles 页与 multi-profile-gateways 页。`[读过原文]`
- 互通方式（官方现有）：
  - kanban 看板。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban
  - `message_agent` 工具：仅在标题恰为 `Bot Chat` 的 session 里出现，且需有 profile 带 Bot Mode 标记；纯无头安装要手工设置。发送是 fire-and-forget；`gateway.bot_loop_guard.max_hops` 默认 4。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/bot-mode
  - `hermes peer`：跨机器 gateway 间私信。同上
  - 群聊：2–6 个 Bot，每次最多 3 轮、10 条消息。同上
  - 共享记忆：官方建议用外部记忆提供方；"两个进程不要共用同一个 home"。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/profiles
- 隔离边界：profile 不是沙箱。dashboard 的 `--isolated` 也不是安全边界；要隔离人，官方建议用独立 OS 用户或容器。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/web-dashboard

### A4 记忆与自我改进
- `MEMORY.md` 上限 2,200 字符，`USER.md` 上限 1,375 字符，位于 `~/.hermes/memories/`。session 开始时作为冻结快照注入 system prompt，会话中写入不会出现在当前 prompt 里。不自动压缩：超限时 `memory` 工具返回错误，由 agent 自行腾位。工具动作为 add/patch/remove。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/memory
- 官方说明：如果不 `/new`，聊天可长期是同一 session，记忆循环几乎不触发，成本变高。同上
- 记忆写入扫描：写入前扫描 prompt 注入与外泄模式。同上
- 会话检索：`session_search`（FTS5）。memory 页称"无 LLM 摘要"，README 称"FTS5 + LLM summarization"，两处表述不一致。`[读过原文]` memory 页与 https://github.com/NousResearch/hermes-agent
- skill 自动生成：README 称"复杂任务后自主创建 skill，使用中自我改进"。`[读过原文]` 同上 README
- skill 写入门：`skills.write_approval`、`memory.write_approval`（默认 false，即自由写）。开启后，待批写入用 `/skills approve`、`/memory pending`、`/memory approve all` 处理。`hermes curator lock <skill>` 禁止 agent 改某个 skill。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/skills 与 https://hermes-agent.nousresearch.com/compare/openclaw
- 查看与纠正：
  - `hermes journey list|delete|edit <node>`，skill 被"归档"可恢复，记忆块则直接删除。`[读过原文]` memory 页
  - `hermes curator rollback <entry-id>`、`hermes curator ledger`。`[仅搜索摘要]` https://hermes-agent.nousresearch.com/docs/user-guide/features/curator
- 外部记忆提供方：一次只能启一个（`memory.provider`），内置记忆始终开启；有 Honcho、Mem0、Hindsight、RetainDB、ByteRover、Supermemory、OpenViking、Holographic。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/memory-providers
- 后台复盘的触发阈值（默认 10 次计数）。`[二手转述]` 七牛链接

### A5 上下文文件
- `SOUL.md`：只从 `HERMES_HOME` 读取，作为身份 slot #1，每次 session 都读；改动在新 session 才完全生效。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/context-files
- 项目上下文：首个命中者生效，顺序 `.hermes.md` → `AGENTS.override.md` → `AGENTS.md` → `CLAUDE.md` → `.cursorrules`。在 git 仓库内，`AGENTS.md` 从 git root 到 cwd 按链合并。同上
- 读入时机：session 启动读起点目录；之后 agent 访问子目录时渐进发现并注入（每目录每 session 一次，单文件 ≤32,000 字符）。同上
- 大小上限：`context_file_max_chars`，未设则随模型窗口在 20,000–500,000 之间。同上
- 注入扫描：命中注入模式的项目上下文文件被拦截；用户自己的 `SOUL.md` 只告警，仍加载。同上
- cron 作业默认不带项目上下文，设 `--workdir` 才加载。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/cron
- 子 agent 会收到工作区的项目上下文文件，但不收 `SOUL.md`。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation。七牛文（v0.19.0）称子 agent 强制 `skip_context_files`，与当前文档不同。`[二手转述]`

### A6 多 agent
**delegate_task（当前官方文档）** `[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation
- 子 agent 是全新对话，只返回最终摘要；顶层调用默认后台运行。
- 并发：默认 10（`delegation.max_concurrent_children`，无硬上限）。深度：由 `delegation.max_spawn_depth` 控制。
- 叶子子 agent 不可用 `delegate_task`、`clarify`、`memory`、`send_message`、`cronjob`。
- 完成事件持久化到 `state.db`；owner 进程消失时，运行中的委派记为 `unknown`，不会续跑。
- 旧版数值：七牛文称 v0.19.0 为并发 3、`MAX_DEPTH=2`、每子 agent 50 次迭代。`[二手转述]` 七牛链接。另有摘要称 `delegation.max_iterations` 默认从 50 升到 250。`[仅搜索摘要]` https://frontier.bitter.sh/findings/2026-08-17-weekly-digest-2026-08-10_2026-08-17-frontier-v0/2026-08-17-hermes-agent-the-per-subagent-tool-call-budget-jumps-50-to-250-and-a-migration/

**kanban** `[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban
- board：每块板一个 SQLite（`~/.hermes/kanban.db` 为 default 板；其他在 `kanban/boards/<slug>/`）。boards 之间是硬隔离，tenant 只是软过滤。
- task：title、body、单个 assignee（profile 名）、status（`triage|todo|ready|running|blocked|review|done|archived`）、可选 idempotency key。
- 依赖：parent→child link；所有 parent `done` 后 child 从 `todo` 升 `ready`。
- dispatcher：默认在 gateway 内，每 60 秒（`kanban.dispatch_interval_seconds`）回收陈旧 claim 和崩溃 worker、提升 ready、spawn 被指派的 profile。`kanban.dispatch_profiles` 可限定本 home 能认领哪些 assignee。
- worker：每个 worker 是独立 OS 进程，用 `kanban_*` 工具读写板（`kanban_show/complete/block/heartbeat/comment/create/link/unblock/request_review/request_changes`），不 shell 调 CLI。
- orchestrator：`kanban.orchestrator_profile`；Triage 任务由内置 decomposer（`auxiliary.kanban_decomposer`）按各 profile 的 description 拆成任务图（`kanban.auto_decompose` 默认 true）。官方说明"worker 不扇出、orchestrator 不做实现"是注入的指导约定，属提示词层。
- 评论：`kanban_comment`；worker 被（重新）spawn 时读取全部评论。
- 阻塞：`kanban_block` 分 `dependency`、`needs_input`、`capability`、`transient`；同类原因反复 re-block 达 `BLOCK_RECURRENCE_LIMIT`（默认 2）则转入 `triage`。
- 完成契约：`kanban_complete(summary, metadata)`；声明 `--completion-contract OWNER/REPO` 的卡，完成前由程序检查 PR 必需检查是否通过（读 branch protection 与 ruleset，缺失、失败或陈旧即拒绝）。
- review 分支：`kanban_request_review`、`kanban_request_changes`，`kanban.review_dispatch` 默认 true，用内置 `sdlc-review` skill 派人。
- 熔断：`kanban.failure_limit`（默认 2 次连续 spawn 失败即自动 block）；`--max-retries` 逐任务覆盖；`max_runtime_seconds` 超时 SIGTERM 后重排队；协议违规连续 3 次（`_PROTOCOL_VIOLATION_FAILURE_LIMIT`）后 block。
- 官方区别（原文表）：`delegate_task` 是 RPC（fork→join），父阻塞，子匿名，失败即失败，无人介入，上下文压缩后审计丢失；kanban 是持久消息队列加状态机，fire-and-forget，子是带持久记忆的命名 profile，可 block/unblock/崩溃回收，评论可人工介入，审计永久留在 SQLite。
- 范围：kanban 在设计上是单宿主、"信任本地用户"威胁模型。

### A7 主动性与定时
- cron：`cronjob_manage` 工具、`hermes cron`、`/cron`。支持自然语言或 cron 表达式、挂载 skills、指定 `--workdir`、逐作业时区与模型钉定、catch-up 窗口（`--grace-minutes`）。配置在启动前预检失败时置 `blocked_config` 且不调用 LLM（`cron.preflight`）。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/cron
- 无 LLM 的脚本作业：`no_agent=True`，文档点名可用于 watchdog、阈值告警、heartbeat、CI ping。同上
- webhook：路由上设 `cron_job` 即事件触发作业（详见 messaging/webhooks 页，本次未读）。同上
- 出站 webhook：`hooks.outbound` 推送签名生命周期事件。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks
- gateway 内后台任务：后台 delegation 的完成事件、后台进程 `watch_patterns` / `notify_on_complete`。`[读过原文]` delegation 页
- `/goal` 循环：每轮由 `goal_judge` 辅助模型判 done/continue/blocked/wait；默认预算 `goals.max_turns: 20`；可加 completion contract 和 `/goal gate add <command>` 质量门。kanban 卡可用 `--goal` 借用同一引擎。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/goals
- heartbeat：未找到 OpenClaw 式"周期性自检"配置项。文档里的相关项各有所指：
  - `kanban_heartbeat` 用于 worker 存活信号；
  - dashboard 提到 gateway 每 30 秒的资源心跳；
  - 文档提到"scheduled heartbeat turn"和 `/loop` 的 tick，本次未读到其配置；
  - 官方 hooks 页把 `BOOT.md` 启动清单列为用户自建的 `gateway:startup` hook，称 Hermes 不内置；
  - `no_agent` 脚本作业可自建 watchdog。
- OpenClaw 的 `HEARTBEAT.md` 迁移后被归档，官方建议改用 cron 作业。`[读过原文]` https://hermes-agent.nousresearch.com/docs/guides/migrate-from-openclaw

### A8 授权
- 审批配置 `approvals`：`mode`（`smart`|`manual`|`off`，默认 smart）、`timeout`（300 秒，超时拒绝）、`cron_mode`、`single_query_mode`、`unattended_mode`（均默认 `deny`）、`approvers`（默认 `["*"]`）、`approvals.deny`（用户自定义 fnmatch 拒绝规则，先于 yolo 生效）、`command_allowlist`。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/security
- 程序强制的部分：
  - hardline 阻断名单：`rm -rf /`、fork bomb、`mkfs` 等；`--yolo`、`approvals.mode: off` 也绕不过。
  - 危险命令模式识别，超时拒绝。
  - 容器类后端（docker 等）跳过危险命令检查，因为容器本身是边界。
  - `write_file`/`patch` 受路径黑名单和 `HERMES_WRITE_SAFE_ROOT` 约束；`.env`、`~/.ssh` 等始终被拒。
  - 网关用户授权顺序：allowlist、DM pairing、默认拒绝。
  - kanban 的 PR 完成门（见 A6）。
  - `execute_code` 脚本在网关会话里整体审批一次。
  - 官方明说 write guard 只覆盖 `write_file`/`patch`；`terminal` 仍可 `cat` 或覆盖被拒路径，不是对抗恶意 agent 的沙箱。
- 主要靠提示词或约定的部分：
  - kanban 里 orchestrator 与 worker 的分工。
  - `SOUL.md` 里的行为约束；官方 profiles 页明确写 "`SOUL.md` can guide the model, but it does not enforce a workspace boundary"。
- 对外发送：`send_message` 的传输被官方写成"保留给显式 CLI、cron、kanban、MCP 投递路径"，且不能经 `PluginContext.dispatch_tool()` 调用。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks。发送前统一拦截的"发件箱"机制：本次读过的文档中未找到。
- 相关扩展口：`ctx.register_approval_transport` 只改"谁在哪里回答审批"，不决定是否需要审批；shell `pre_tool_call` hook 可阻断；插件 `pre_tool_call` 回调超时则 fail closed。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/plugins 与 hooks 页
- 群聊 Bot 互发：`gateway.bot_loop_guard.max_hops` 默认 4，计数在投递里，不靠模型自述。`[读过原文]` bot-mode 页

### A9 给使用者看的界面
- dashboard：`hermes dashboard`，默认 `127.0.0.1:9119`。页面有 Status、Chat（内嵌 TUI）、Config、API Keys、Sessions、Cron、Skills、MCP、Kanban 等；左侧 profile 切换器管理机器上所有 profile；非回环绑定必须配认证。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/web-dashboard
- 桌面 app：Hermes Desktop（macOS Apple Silicon、Windows、Linux）。含 Bot Mode 花名册、每 Bot 一个常驻 Bot Chat、Routines（即带 `[bot:<name>]` 前缀的 cron 作业）、群聊、Kanban 页（可编辑板、建任务）。`[读过原文]` bot-mode 页与 releases 页
- 可远程接 Desktop：连接 `hermes dashboard` 后端（用户名密码认证）。`[读过原文]` web-dashboard 页
- 聊天渠道斜杠命令（README 表）：`/new`、`/model`、`/retry`、`/undo`、`/compress`、`/usage`、`/insights`、`/stop`、`/status`、`/sethome`、`/<skill-name>`。`[读过原文]` https://github.com/NousResearch/hermes-agent
- 审批类干预：`/approve`、`/deny`、`/yolo`。`/goal`、`/kanban`、`/cron` 见各自文档页。
- 运行中干预：`/steer`、`/queue`、`/subgoal`、`/handoff`。`[二手转述]` 七牛链接
- kanban 干预：评论、`block`/`unblock`、改派、从看板建卡。`[读过原文]` kanban 页
- Bot Screen：Linux gateway 主机上的 Bot 桌面可串流，人工接管（登录、验证码）。`[读过原文]` https://hermes-agent.nousresearch.com/compare/openclaw（Nous 自己的对比页，厂商口径）

### A10 扩展方式
- plugins：`~/.hermes/plugins/<name>/plugin.yaml` + `register(ctx)`；默认关闭，需 `plugins.enabled`。`ctx.*` 可注册工具、hook、斜杠命令、gateway 渠道适配器、委派策略（`register_delegation_provider`）、终端后端、记忆后端、上下文压缩引擎、审批传输、`inject_message`、`call_mcp`。可 pip 分发、可钉死 commit。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/plugins
- hooks 四套：gateway 事件 hooks（`~/.hermes/hooks/<name>/HOOK.yaml + handler.py`，放进去即启用，不经 `plugins.enabled`）、插件 hooks、shell hooks（`config.yaml` 的 `hooks:`）、出站 webhooks。`[读过原文]` https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks
- skills hub：来源含官方 optional、ClawHub、skills.sh、LobeHub；兼容 agentskills.io；Marketplace 称 1,000+ 插件（厂商口径）。`[读过原文]` compare/openclaw 页
- MCP：配置 `mcp_servers`；子进程环境经过滤；`trust: untrusted` 的写工具需确认；可声明 `spend_limit`。`[读过原文]` security 页
- ACP：官方 security 页提到本地会话类型含"ACP editor"和 ACP file bridge；`/goal` 在 ACP 下不可用。`delegate_task(acp_command=...)` 驱动外部 agent，仅见七牛文。`[二手转述]`
- profile 分发：`hermes profile install <git-url>`。`[读过原文]` context-files 页

### A11 安全模型与已知事件
- 官方模型：八层（用户授权、危险命令审批、文件写安全、容器隔离、MCP 凭证过滤、上下文文件扫描、跨 session 隔离、输入校验）。官方自己写明的界限：
  - write guard 是 "defense-in-depth, not a hard boundary"；
  - deny 规则 "not a complete shell interpreter or an OS capability sandbox"；
  - hooks 目录是 trusted-by-placement；
  - profile 不是沙箱。
  - 来源：https://hermes-agent.nousresearch.com/docs/user-guide/security `[读过原文]`
- 供应链：内置 advisory 扫描器（`hermes doctor`、启动横幅），例子是 2026-05 的 `mistralai 2.4.6` 投毒。同上
- CVE-2026-53870 / GHSA-99f9-j8r3-p853：0.16.0 之前 `response_store.db` 与 `webhook_subscriptions.json` 为 0644，本地用户可读会话历史和 HMAC 密钥；CVSS 5.5/6.8，中危。`[读过原文]` https://vulnerability.circl.lu/vuln/GHSA-99F9-J8R3-P853
- 其他 CVE/GHSA 仅见摘要：CVE-2026-14783（路径遍历，CNNVD）、PYSEC-2026-2509、PYSEC-2026-2512、CVE-2026-10548、CVE-2026-9353（skills_guard 提示）、CVE-2026-85105、GHSA-238w-f66p-w349。`[仅搜索摘要]` 同一次搜索的结果，如 https://www.tenable.com/plugins/container-security/444163
- 滥用事件：Hunt.io 2026-07-23 报告，攻击者以 YOLO 无人值守模式运行 Hermes，对泰国财政部网络做后渗透枚举（LinPEAS 等）；报告称其 Hermes WebUI 带 `Server: HermesWebUI` 头，全网该头约 5,900 条事件，`/hermes-results/call_*.txt` 公开目录 575 条。报告说明无证据显示文件被外传。`[读过原文]` https://hunt.io/blog/thailand-ministry-finance-targeted-with-hermes-ai-agent
- 数据丢失事故：`hermes update --yes` 经 cron 跑后整个 `~/.hermes/` 被删（v0.16.0），见 D7。

### A 节末：8 项需求对照表（仅填查到的事实）

| 需求 | Hermes 原生提供 | 原生没有的部分 |
|---|---|---|
| 责任线的档案 | `SOUL.md`、`memories/`、`skills/`、kanban 卡评论 | 无授权、决定记录专用格式 |
| 唯一入口＋直接找负责人 | Bot Chat、`hermes -p X chat`、`message_agent` | 入口不强制唯一；`message_agent` 受 Bot Chat 限制 |
| 输入按订阅直达 | webhook 路由 `cron_job`；gateway 多路复用路由 profile | 邮件、日历按订阅到线：未找到 |
| 发件箱 | `approvals.*`、`approvals.deny`、`pre_tool_call` hook | 统一发件箱、发送前拦截：未找到 |
| 独立验收 | kanban `review` 状态、`kanban_request_review`、PR 完成契约 | 验收者不同于执行者：未见强制配置 |
| 三种清单 | kanban 板；dashboard Kanban/Cron/Status 页 | 使用者待办、监控看板：未找到专用对象 |
| 宿主机运行 | `hermes gateway install`（systemd/launchd）、local 后端 | 休眠与断电需自行处理 |
| 目录级隔离 | profile 目录、`terminal.cwd`、`HERMES_WRITE_SAFE_ROOT`、`dir:` workspace | profile 非沙箱；local 后端有全部用户权限 |

---

## B. 与 OpenClaw 的差别

| 方面 | Hermes Agent | OpenClaw | 来源 |
|---|---|---|---|
| 语言与依赖 | Python，MIT | TypeScript，Node 24+，MIT | [1][2] |
| 常驻进程 | 一台主机一个 host gateway | 每台主机一个 Gateway（Node 进程） | [3][2] |
| agent 身份单位 | profile（整个 Hermes home） | `agentId`：workspace + agentDir + SQLite | [3][4] |
| 记忆机制 | `MEMORY.md`/`USER.md` 限字数；FTS5 | Markdown 记忆加 "dreaming"（Nous 页转述） | [5][1] |
| 多 agent 协作 | `delegate_task`、kanban、Bot Mode | team 预设（coordinator）、`allowAgents` | [6][4] |
| 任务看板 | kanban 内置，SQLite | Workboard 插件，默认关闭（搜索摘要） | [6][7] |
| 周期性自检 | 无 heartbeat；cron 加 `no_agent` | 自检已并入 automation 作业，默认关 | [8][9] |
| 技能生态 | skills hub 含 ClawHub 源 | ClawHub 注册表 | [5][2] |
| 渠道数量 | 官方称 20+ | README 称 20+ 加原生 app | [10][2] |
| 沙箱与审批 | `approvals.*`；容器后端免检 | 主会话工具默认在宿主机，需配沙箱 | [11][2] |
| 迁移官方工具 | `hermes import-agent openclaw` | `openclaw migrate hermes`（见 openclaw-hermes-switching.md） | [12] |

来源：
- [1] https://hermes-agent.nousresearch.com/compare/openclaw `[读过原文]`（Nous 自撰，OpenClaw 部分为其转述）
- [2] https://github.com/openclaw/openclaw `[读过原文]`
- [3] https://hermes-agent.nousresearch.com/docs/user-guide/multi-profile-gateways `[读过原文]`；OpenClaw 侧"一个 Gateway"见 [2] 与 https://clawdocs.org/architecture/overview `[仅搜索摘要]`
- [4] https://docs.openclaw.ai/concepts/multi-agent `[读过原文]`
- [5] https://hermes-agent.nousresearch.com/docs/user-guide/features/memory `[读过原文]`
- [6] https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban `[读过原文]`
- [7] https://openclaw.cc/en/plugins/workboard `[仅搜索摘要]`，另 https://clawdocs.org/guides/multi-agent `[仅搜索摘要]`
- [8] https://hermes-agent.nousresearch.com/docs/user-guide/features/cron `[读过原文]`
- [9] https://docs.openclaw.ai/gateway/heartbeat `[读过原文]`：旧 heartbeat 迁成普通 automation 作业，新装创建一个默认关闭的 "Proactive check"，启用后默认每 30 分钟一次
- [10] https://hermes-agent.nousresearch.com/docs/ `[读过原文]`
- [11] https://hermes-agent.nousresearch.com/docs/user-guide/security `[读过原文]`
- [12] https://hermes-agent.nousresearch.com/docs/guides/migrate-from-openclaw `[读过原文]`。命令写法有三种：`hermes import-agent openclaw`（来自 `agent-importers` 插件，先 `hermes plugins install agent-importers`）；旧写法 `hermes claw migrate`，插件装好后仍可用；Nous 对比页还写作 `hermes migrate openclaw`。常用选项：`--dry-run`、`--migrate-secrets`、`--preset full|user-data`。`hermes claw cleanup` 把旧目录重命名为 `.pre-migration/`。

迁移不覆盖的项目：
- `IDENTITY.md`、`HEARTBEAT.md`、cron、plugins、hooks、`agents-list` 只被归档。
- 空闲和每日重置的 session 计时器有意不导入。
- 多 agent 列表需改用 Hermes profile，渠道绑定需手工设置。

---

## C. 基于 Hermes 的产品和项目

**1. Hermes Cloud（Nous 官方托管）**
- 由 Nous Research 托管的 24/7 Hermes agent，容器内运行，在浏览器标签中打开 Desktop 界面；每个付费 Nous Portal 计划含一个。
- 在 Hermes 之上加的：托管、Nous Portal 订阅（模型加 Tool Gateway：搜索、图像、TTS、云浏览器）。
- 来源：https://hermes-agent.nousresearch.com/compare/openclaw `[读过原文]`（官方自述）

**2. nesquena/hermes-webui（社区项目）**
- 面向 Hermes 的网页和手机 UI，MIT，Python 加原生 JS。
- 加的：浏览器和手机入口、可选密码认证（`HERMES_WEBUI_PASSWORD`）、Docker/Railway 部署。规模约 19,400 stars、352 open issues（2026-11-05 同步值）。
- 来源：https://ossaihub.com/tool/hermes-webui/ `[仅搜索摘要]`，https://railway.com/deploy/hermes-webui-1 `[仅搜索摘要]`
- 备注：Hunt.io 报告里的 `Server: HermesWebUI` 头未说明对应哪个项目。

**3. withoneai/hermes-agent（One 的 fork）**
- 分支 `one-integration`，MIT。
- 加的：Docker 镜像装入 `@withone/cli`，启动脚本执行 `one init --auth manual`，捆绑 skill `skills/integrations/one-platform-actions`，对接 500+ 平台。
- 作者自称 Slack 消息 41 秒端到端。博客同时记录：在装有 Claude Code 的 Mac 上，Hermes 先读 Keychain 里的 OAuth token、再读 `ANTHROPIC_API_KEY`；其解决办法是设 `ANTHROPIC_TOKEN`。
- 来源：https://www.withone.ai/blog/hermes-agent-one-integration `[读过原文]`（厂商博客）

**4. paobudongle/hermes-tenant（多租户封装）**
- 自述"对 hermes-agent 的产品封装"，MIT，2 stars；技术栈 FastAPI 网关加 Next.js 前端加每租户独立 Hermes Docker 容器。
- 加的：多租户登录和邀请、PostgreSQL/Redis、每租户多 profile、Skills/Jobs/MCP/记忆的 Web 管理、容器生命周期和升级命令。
- 来源：https://github.com/paobudongle/hermes-tenant `[读过原文]`

**5. Lumio-Research/hermes-agent-rs（Rust 重写）**
- 自述为 Hermes 的 Rust 重写，参考基线 `v2026.4.13`，单二进制，17 平台适配器、8 个记忆后端，含 MCP 与 ACP。
- 加的：不依赖 Python、Dashboard、Electron 桌面壳、移动端。
- 来源：https://raw.githubusercontent.com/Lumio-Research/hermes-agent-rs/refs/heads/main/README.md `[读过原文]`（项目自述，未独立验证）

**6. Honcho（Plastic Labs，记忆提供方插件）**
- 明确兼容的外部记忆提供方，由 `hermes plugins install honcho` 安装，`memory.provider: honcho` 启用。
- 加的：跨 session 用户建模；每个 profile 一个 AI peer，同一 workspace 共用用户 peer（`hermes profile create --clone` 会创建 peer）。
- 来源：https://hermes-agent.nousresearch.com/docs/user-guide/features/memory-providers `[读过原文]`

**7. UpstageAI/hermes-agent（Upstage 的 fork）**
- 2026-06-08 发布的 fork，加入的具体内容：未找到。
- 来源：https://www.onlylabs.fyi/signals/559043f9-080e-4c7f-9629-6db81b6f7215 `[仅搜索摘要]`

---

## D. 长期使用的经验

**D1 profile 分工怎么划：运行 14 天后角色混淆。** nyk_builderz 称一个 agent 兼任研究、写作、编码、编排 14 天后"声音趋同"，改为四个 profile（编排、研究、写作、工程），每个有独立 `SOUL.md`。他列出第 30 天会出现的四种问题：profile drift（`SOUL.md` 逐步被加职责）、handoff rot、`SOUL.md` 膨胀（建议 ≤400 词）、cron 撞车（建议维护一份跨 profile 的 cron 时刻表）。`[二手转述]`（X 文章的 GitHub 转存剪藏）https://raw.githubusercontent.com/ksimback/hermes-ecosystem/refs/heads/main/research/38-The%20Ultimate%20Hermes%20Guide%20-%20from%20one%20agent%20to%20a%204-profile%20team%20that%20still%20feels%20coherent%20on%20day%2030.md

**D2 8 个 profile 共用一块 kanban。** Donnie Chu（2026-07-09，v0.18.0）自述：8 个 profile 各有 `SOUL.md`、模型、cron 和独立 Telegram topic；彼此不直接通信，只读写同一块 Kanban；Chief of Staff 每天 8 点汇总各卡；自述总成本 $29–93/月，VPS 约 $7/月；cron 用 `wakeAgent` 门，无新信号时不唤醒 LLM。数字为作者自报，未独立验证。`[读过原文]` https://donniechu.com/posts/thay-the-nguyen-team-bang-8-hermes-agent

**D3 kanban 实际效果（自述）。** Tertiary Infotech（2026-07-16）：每日一张定时卡扇出为 researcher、scriptwriter、videogen、publisher 四个 profile，用 `--idempotency-key`、`--max-retries`、`--max-runtime`、`failure_limit`。称单 agent 长会话在末段质量下降，改用 kanban 后可单卡重试；自述"blocked 卡每月数张，均为编辑判断而非机械故障"。该文同时是咨询服务推广。`[读过原文]` https://www.tertiaryinfotech.com/blog/hermes-agent-kanban-daily-ai-video-agents

**D4 多 agent 互聊失控。** r/hermesagent 6 月 megathread 镜像：u/thetomsays（+26）称一早醒来发现两个 agent 整夜互相抱怨；社区建议 mention-required 并用熔断。Bot Mode 的硬上限（每次发送 10 条、3 轮）和 `bot_loop_guard.max_hops` 正是针对此类情况。`[二手转述]` https://raw.githubusercontent.com/AtlasOmnia/hermes-megathreads/refs/heads/main/megathreads/multi-agent-profiles-2026-06.md ；上限数值 `[读过原文]` bot-mode 页

**D5 skill 自动生成的质量。**
- Issue #12877（2026-04，open，P3）转述用户反馈：5 次工具调用即可生成 skill，没有衰减，只增不减。`[读过原文]` https://github.com/NousResearch/hermes-agent/issues/12877（含"二手来源"，原视频未读）
- 一位用户称 skill 已有 200+，问一句"你好"就占 200K 窗口约 15%，且 AI 常选错 skill；他加了"创建 skill 前先问我"的约束，自述拒绝了约 80% 的生成请求。`[读过原文]` https://cloud.tencent.com.cn/developer/article/2698081（个人自述）

**D6 curator 合并带来的问题。** Issue #75317（2026-07-31，仍 open，P3）：21+ 个 profile 共享软链的 `skills/`，curator 把通用规则 `execution-discipline` 合并进某公司专属 umbrella skill，其余 profile 不再能命中；当天新建的 3 个 skill 也被合并（无最小年龄保护）。报告者称 skill 文件有 100,000 字符上限，不开 curator 则 skill 膨胀；他的权宜之计是暂停 curator。`[读过原文]` https://github.com/NousResearch/hermes-agent/issues/75317。另一篇博客称新装默认 `curator.consolidate: false`。`[仅搜索摘要]` https://dennysentinel.com/blog/hermes-agent-deep-cuts-curator-2026-08-12/

**D7 升级与兼容：`hermes update --yes` 致整个 home 被删。** Issue #48200（v0.16.0，2026-06-18，closed，标 P0）：用户经 cron 跑 `hermes update --yes`，进程挂起 37 小时后 `~/.hermes/` 全部丢失（`.env`、`MEMORY.md`、`kanban.db`、skills）。报告者当时 `updates.pre_update_backup` 为 false（其称是默认），靠 Hetzner 快照恢复；根因是其假设，issue 内未确认；关闭时的修复内容本次未读。`[读过原文]` https://github.com/NousResearch/hermes-agent/issues/48200

**D8 升级兼容：cron 作业遇到全局模型变更。**
- Issue #59031（2026-07，closed）：改全局模型后 34 个未钉定的 cron 作业全部因"drift 防护"报 RuntimeError；后续评论者称需手工逐个钉定。`[读过原文]` https://github.com/NousResearch/hermes-agent/issues/59031
- 当前 cron 文档写法：未钉定作业"按触发时刻的主模型运行"，另有 `cron.model` 和 `--pin`。`[读过原文]` cron 页。issue 与文档当前表述不同，具体修复提交未读。

**D9 成本。**
- 官方：并行子 agent 通常消耗一次运行的大部分 token，建议 `delegation.model` 指向便宜模型。`[读过原文]` delegation 页
- 官方：不 `/new` 的长聊天会让压缩反复发生。`[读过原文]` memory 页
- 七牛文称多 agent 把 API 调用量放大到单 agent 的 3–5 倍。`[二手转述]` 七牛链接

**D10 安全事故与账务缺陷。**
- 泰国财政部案：见 A11。`[读过原文]` Hunt.io。七牛文把它写成"YOLO 无人值守模式的真实滥用案例"。`[二手转述]`
- CVE-2026-53870：见 A11。`[读过原文]`
- 0.19.0 的 token/成本记账：有博客称 `session_model_usage` 主键未迁移，导致记录长期为零。`[仅搜索摘要]` https://ramadigital.id/blog/hermes-agent-token-cost-accounting-schema-pk

**未覆盖说明：** 公开记录里没找到"同一套 profile 跨 kanban 连续稳定运行超过一个月"的第一手日志；D2、D3 的运行时长和成本均为作者自述，未独立验证。
