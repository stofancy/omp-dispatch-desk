# OpenClaw 专项调研

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

**要点**
- 本报告以 2026-11-23 可读到的官方文档和仓库为准。最新版是 v2026.11.7（2026-11-23 发布），仓库 395,080 star，许可证 MIT，由 OpenClaw Foundation 维护。
- 文档与你背景里的几项描述不一致。heartbeat 已并入 automations；Tasks 账本和 TaskFlow 已移除（据二手来源，移除版本为 2026.9.7）；Inferred Commitments 在 v2026.8.1 移除；`openclaw tasks` 不再存在。
- 原生提供：多 agent 隔离（workspace、agentDir、会话库）、`bindings` 路由、team preset、automations 与 webhook、exec approvals、沙箱、Control UI。
- 未找到：统一发件箱、程序级独立验收、agent 自己的待办清单。
- B 节列出 9 个来源可查的产品或项目；其中 3 个只有搜索摘要，4 个来自同一篇二手评测。C 节 10 条经验的来源以个人博客、厂商博客和 GitHub issue/PR 为主。

---

## A. OpenClaw 本身

### A1 项目现状
- 维护方：OpenClaw Foundation，独立 501(c)(3)，雇用核心团队并签发发布；OpenAI 是捐助方而非所有者。`[读过原文]` https://github.com/openclaw/openclaw
- 官方称无付费层、无托管服务、无 token；默认只做版本检查，`update.checkOnStart: false` 可关。`[读过原文]` https://docs.openclaw.ai/
- 捐助方列表含 Amazon、Lobster Computer Company、Offline Holdings、OpenAI、Red Hat、University of Michigan。`[读过原文]` https://github.com/openclaw/openclaw
- 许可证 MIT，无企业版。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- 规模：Stars 395,080，Forks 82,957，Issues 8,930，语言 TypeScript。`[读过原文]` https://github.com/openclaw/openclaw
- 贡献者总数：未找到。v2026.9.7 单版本涉及 344 位贡献者、2,818 个 PR、518 个直接 commit。`[读过原文]` https://docs.openclaw.ai/releases/2026.9.7
- 最新版本 v2026.11.7，2026-11-23 发布，签名 tag。`[读过原文]` https://github.com/openclaw/openclaw/releases
- 发布节奏（据文档 releases 索引）：2026-09 有 9.1–9.9 共 9 个版本，2026-10 有 10.1–10.10 共 10 个，2026-11 到 11.6 共 6 个（GitHub 上已有 11.7）。`[读过原文]` https://docs.openclaw.ai/releases
- 版本号规则：没有 v2026.7.2，其 beta 以 v2026.8.1（“OpenClaw 2.0”）发布。`[读过原文]` https://docs.openclaw.ai/releases
- 运行要求：Node 26 推荐，或 Node 24.22.1+ / 26.12.1+。`[读过原文]` https://docs.openclaw.ai/
- 路线图（VISION.md）优先级：安全与默认值；更新稳定；“Reliable sessions, automations, and subagents”；“Simpler memory and knowledge”。`[读过原文]` https://raw.githubusercontent.com/openclaw/openclaw/main/VISION.md
- VISION 中“不合并”的清单含 “Heavy orchestration layers that duplicate existing agent and tool infrastructure”。`[读过原文]` https://raw.githubusercontent.com/openclaw/openclaw/main/VISION.md
- VISION：记忆是单槽插件，同时只能启用一个，计划收敛到一条推荐默认路径。`[读过原文]` https://raw.githubusercontent.com/openclaw/openclaw/main/VISION.md
- VISION：运行时只读当前配置 schema，不保留长期别名；配置变更必须配 `openclaw doctor --fix` 迁移。`[读过原文]` https://raw.githubusercontent.com/openclaw/openclaw/main/VISION.md
- 多 agent 相关：v2026.9.5 版本卡写有 “set up teams of specialist agents”。`[读过原文]` https://docs.openclaw.ai/releases
- 官方 “Why OpenClaw” 页自报：截至 2026-08-27 仓库有 647 条 OpenClaw 安全公告。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw

### A2 核心结构
- Gateway：长驻进程，每台主机一个；持有所有消息渠道连接；默认监听 `127.0.0.1:18789`；WebSocket 协议，首帧必须是 `connect`；是会话、路由、渠道连接的唯一来源。`[读过原文]` https://docs.openclaw.ai/concepts/architecture
- agent：一个完整的人格范围，包含 workspace 文件、auth profiles、模型注册表、会话库；默认只有 `main`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- workspace：agent 的默认 cwd，不是硬沙箱；绝对路径仍可到达宿主机其他位置，除非开沙箱。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- session：主会话键 `agent:<id>:main`；子 agent 会话键 `agent:<id>:subagent:<uuid>`；私聊默认合并进 agent 的主会话；存储在 `<agentDir>/openclaw-agent.sqlite`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- channel：消息渠道（Discord、Slack、Telegram、WhatsApp、Feishu 等 20+，多数经插件）；多账号渠道用 `accountId` 区分登录。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- node：macOS/iOS/Android/headless 设备，以 `role: node` 连同一个 WS 服务，声明 `camera.*`、`screen.record`、`location.get` 等命令；配对按设备，需批准。`[读过原文]` https://docs.openclaw.ai/concepts/architecture
- 关系：channel 消息经 `bindings` 映射到 agent；agent 在自己的 workspace 与会话库里运行；node 是 Gateway 的设备端扩展。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent

### A3 工作区文件
- `AGENTS.md`：操作规则，每个会话开头读入。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `SOUL.md`：人格、语气、边界，每个会话读入。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `USER.md`：可选，写成指令式的稳定偏好；每个会话读入，单独 4,000 字符预算。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `IDENTITY.md`：名字、风格、emoji，首次引导时创建或更新。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `MEMORY.md`：精选长期记忆；只在主会话/私有会话载入，不进群或共享会话。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `BOOTSTRAP.md`：仅新工作区的一次性首跑仪式，完成后删除。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `BOOT.md`：Gateway 启动清单，需启用 `boot-md` hook 才会执行。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- 注入预算：`agents.defaults.bootstrapMaxChars` 默认 20000，`bootstrapTotalMaxChars` 默认 60000，超出则截断注入。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- 当前“文件地图”没有独立的 `TOOLS.md` 和 `HEARTBEAT.md` 条目；`AGENTS.md` 的 `## Tools` 小节存放本地工具约定，且不控制工具可用性。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- `HEARTBEAT.md`：运行时不再读取；`openclaw doctor --fix` 导入受支持内容后归档到 `backups/heartbeat-migration/`。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- 子会话：team preset 说明各角色的操作程序写在 `AGENTS.md`，因为被派生的会话不载入 `SOUL.md` 和 `IDENTITY.md`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 谁能改：Control UI 的 Settings → Agents → Files 可编辑，`agents.files.set` 单文件上限 2 MiB。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- 谁能改（agent 侧）：agent 按指示写记忆文件；若 `MEMORY.md`/`USER.md` 的溯源记录为不可信，会被自动排除并在日志告警，`openclaw doctor` 会列出。`[读过原文]` https://docs.openclaw.ai/concepts/memory

### A4 记忆
- 存放：`MEMORY.md`（长期）、`memory/YYYY-MM-DD.md`（每日）、`DREAMS.md`（Dream Diary，供人审阅）。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 每日记录不进每轮提示词；裸 `/new` 或 `/reset` 时自动载入今天和昨天。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 检索：工具 `memory_search`（向量加关键词混合）和 `memory_get`；默认引擎为内置 SQLite；可换 Honcho、LanceDB 插件；`memory-wiki` 插件提供知识库层。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 默认嵌入用 OpenAI，需显式设 `memory.search.provider` 才换别家。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 压缩前落盘：默认开启，压缩前跑一轮静默回合保存重要上下文；`agents.defaults.compaction.memoryFlush.enabled: false` 可关；沙箱要求只读或无工作区访问时跳过。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- Dreaming：默认开，用 cron 定时扫描，把通过阈值的短期记忆提升进 `MEMORY.md`；`plugins.entries.memory-core.config.dreaming.enabled: false` 可关。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 查看与纠正：`openclaw memory status`、`openclaw memory search`、`openclaw memory index --force`、`openclaw memory forget`、`openclaw memory reset`；`rem-backfill --rollback` 撤销回放。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 查看（会话内）：`/context list`、`/context detail` 看原始与注入大小及截断。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 官方声明：记忆可以保存审批背景，但不执行策略；硬控制要用审批、沙箱、定时任务。`[读过原文]` https://docs.openclaw.ai/concepts/memory
- 官方“不声称”清单：提升后的记忆没有时间保留上限。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- 跨 agent 搜索：QMD 跨 agent 路径已在 v2026.8.1 随 QMD 后端移除；各 agent 只搜自己的记忆，共享材料需放进显式的 `memory.search.extraPaths`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent

### A5 多 agent
- 创建：`openclaw agents add <id>`，参数 `--role`、`--workspace`、`--model`、`--agent-dir`、`--bind <channel[:accountId]>`；验证用 `openclaw agents list --bindings`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 配置位置：`agents.entries.<id>` 下的 `workspace`、`agentDir`、`model`、`sandbox`、`tools`、`skills`、`subagents`、`groupChat`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 路由层级：精确 peer、父 peer、peer 通配、guild+角色、guild、team、account、channel、兜底 owner；最具体者优先；同层按配置顺序先到先得；多个字段同时指定时为 AND。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 未命中任何 binding 的消息：由 `agents.defaults.systemAgent.agentId` 等兜底 owner 接收；没有兜底时不派发，可重试渠道会排队，满 24 小时且达尝试上限后进死信。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 凭据：auth profile 按 agent 存放；`agentDir` 不可复用；子 agent 的认证会合并共享 profile 作为后备，文档称“没有设置能把 agent 的认证与共享 profile 隔离”。`[读过原文]` https://docs.openclaw.ai/tools/subagents/nesting
- 模型与工具策略：每个 agent 单独设 `model`、`tools.allow/deny`、`sandbox`；`tools.elevated` 有全局和 per-agent 两道闸，后者只能收紧。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- Skills：按 agent 的 allowlist 过滤，`agents.entries.*.skills` 替换而不是合并 `agents.defaults.skills`。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- team preset：`openclaw agents team create --non-interactive` 创建 chief of staff（`coordinator`）、researcher、writer、reviewer，各有独立 workspace；coordinator 是人的接触点，专家把产物和证据交回而不再往下委派。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- team preset 配置：coordinator 的 `subagents.allowAgents` 列出三名专家，`delegationMode: "prefer"`；专家的 `allowAgents` 为空。官方称 `"prefer"` 是提示词引导，不是调度器。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- team preset 的角色指令要求外发、发布、购买、删除、生产变更前人工批准；这是角色指令，不是程序拦截。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- team 创建时若 `agents.defaults.systemAgent.agentId` 未设，会设为 coordinator。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- agent 创建 agent：配置的 agent 可经 `openclaw` 工具请求新建，由系统 agent 提交类型化操作，需操作员批准；`openclaw agents list --tree` 查看创建谱系。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- agent 间消息：`tools.agentToAgent` 默认开启；`allow` 限定 agent 对，`enabled: false` 关闭；`tools.sessions.visibility`（self/tree/agent/all）限定会话可见范围。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 官方提醒：严格隔离请用独立 Gateway；会话可见性是 Gateway 范围，默认 `all`。`[读过原文]` https://docs.openclaw.ai/gateway/security/tool-permissions
- 会话工具：`sessions_list`、`sessions_search`、`sessions_history`、`sessions_send`（`mode: "followup"|"steer"`）、`sessions_create`、`sessions_spawn`、`sessions_yield`、`subagents`。`[读过原文]` https://docs.openclaw.ai/concepts/session-tool
- 会话通信偏好：每个会话的 Send/Receive messages 可设 Always/Ask/Never，默认 Always；Ask 时由授权人在 Control UI 里批准。`[读过原文]` https://docs.openclaw.ai/concepts/session-tool
- 子 agent 深度：`agents.defaults.subagents.maxSpawnDepth` 默认 5（范围 1–5）。`[读过原文]` https://docs.openclaw.ai/tools/subagents/nesting
- 子 agent 并发：`maxChildrenPerAgent` 默认 5（范围 1–20）；`maxConcurrent` 默认 8（按派生者会话计）；`runTimeoutSeconds`（0 为不限）；`announceTimeoutMs`。`[读过原文]` https://docs.openclaw.ai/tools/subagents/nesting
- 子 agent 寿命：一次 run 会结束，session 不会；默认隐藏子会话，`visible: true` 才成为可导航会话；停滞 run 超过 2 小时窗口不再计数；Gateway 重启后仍在跑的子 run 记为失败并通知请求者。`[读过原文]` https://docs.openclaw.ai/tools/subagents/operations
- 结果回传：逐级 announce 给直接父级；completion 投递挂起 7 天后过期。`[读过原文]` https://docs.openclaw.ai/tools/subagents/operations

### A6 主动性与定时
- heartbeat：已退役。`agents.defaults.heartbeat`、`agents.entries.*.heartbeat` 由 `openclaw doctor --fix` 转成普通 automation job 后移除。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- 新安装只建一个默认关闭的 “Proactive check” job，启用后每 30 分钟、用 agent 主会话、空闲时执行、投递到所有者私聊。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- 迁移说明承认：heartbeat 专属的重复抑制和无路由跳过已移除，重复更新可能被投递。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- automations：CLI 为 `openclaw automations`（`openclaw cron` 为别名）；支持一次性（`--at`）、间隔、cron 表达式、条件监视；`--session main|current|isolated|命名会话`；`--announce`、`--channel`、`--to`、`--tz`、`--timeout-seconds`、`--delete-after-run`、`--wake now`。`[读过原文]` https://docs.openclaw.ai/automation/cron-jobs
- job 级策略：`activeHours`、`idleOnly`、`delivery.target: "owner"`、`delivery.directPolicy`、`payload.skipIfScratchEmpty`；静默用 `NO_REPLY` 或 `record_result`；每个 job 有带版本的 scratch，用 `openclaw automations scratch <job-id>` 读写。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- 查看：`openclaw automations list --all`、`show`、`runs <job-id>`。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- 内部 hooks：`HOOK.md` 加处理器；事件含 `/new`、`/reset`、`/stop`、压缩、Gateway 启动、消息流；`openclaw hooks list|info|enable|disable`；是受信代码，无通用超时、无持久队列、无自动重试。`[读过原文]` https://docs.openclaw.ai/automation/hooks
- 插件 hooks：`api.on("before_tool_call"|"message_sending"|…)`，在进程内拦截工具调用和消息投递。`[读过原文]` https://docs.openclaw.ai/plugins/hooks
- webhook：`hooks.enabled`、`hooks.token`、`hooks.path`、`allowedAgentIds`、`allowRequestSessionKey`；端点 `POST /hooks/wake`、`/hooks/agent`、`/hooks/<name>`；同一 `Idempotency-Key` 重放得到同一 `runId`。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool
- 其他入站触发：Gmail Pub/Sub、IMAP 插件（按发件人门控、隔离读取会话）、MCP Events（订阅事件与签名回调）。`[读过原文]` https://docs.openclaw.ai/automation
- standing orders：写在工作区文件（通常 `AGENTS.md`），每个会话注入；每个 program 含 Authority、Trigger、Approval gate、Escalation；没有独立配置项，靠 automation job 做定时执行。`[读过原文]` https://docs.openclaw.ai/automation/standing-orders
- Inferred Commitments：v2026.8.1 移除，不再从对话抽取跟进事项，`openclaw commitments` 命令一并消失，数据库迁移丢弃旧记录。`[读过原文]` https://docs.openclaw.ai/automation
- 事件条件提醒：agent 的 `intent` 工具（standing intents）；关键词匹配，默认最多触发 3 次、间隔 24 小时、90 天过期，只有命令所有者能创建。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool
- 单会话目标：`/goal start|pause|resume|complete|clear`；每个会话一个目标，`/new` 和 `/reset` 会清掉它，agent 只能把它标记为完成或阻塞。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool

### A7 任务与流程
- Tasks 账本和 TaskFlow 编排 API、TaskFlow Webhooks 插件均已移除；官方文档称“每个运行时自己负责执行与完成”。`[读过原文]` https://docs.openclaw.ai/automation
- 移除版本：Steve Kinney 课程称 2026.9.7 移除，`openclaw tasks` 现在报 “does not know the command”，旧记录留在库里但无人读取。官方 2026.9.7 发布页摘要未提此事。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool
- 2026.9.5 的包内文档仍写有 `openclaw tasks list` 和 `openclaw tasks audit`，称任务是记录而不是调度器。`[仅搜索摘要]` https://app.unpkg.com/openclaw@2026.9.5/files/docs/automation/index.md
- 当前替代：定时运行看 `openclaw automations runs <job-id>`；委派工作看 `/subagents list|info|log`；停止用 `/stop` 或 Control UI 的 Stop；审计用 `openclaw audit`。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool
- Kinney 页称：仍缺少“跨运行时、带版本的持久流程”；Lobster 的暂停状态存为磁盘文件，不是共享账本。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool
- 官方：Lobster 运行本地管线，带可恢复的审批。`[读过原文]` https://docs.openclaw.ai/automation
- 跨会话延续：automation job 及历史持久化，错过的任务重新排期；子 agent 重启后记为失败而不重启；standing intent 存于 agent 数据库。均为各运行时自己的状态，不是 agent 的待办清单。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool

### A8 授权
- 官方定位：配置的策略由代码强制，工具可用性和 exec 拒绝不只靠模型自觉；但沙箱和 exec 审批默认关闭，默认安装是受信的单操作员助手。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- 工具策略：`tools.allow/deny`（全局和 per-agent）；对不可信内容的 agent 官方建议 `tools.deny: ["gateway","cron","sessions_spawn","sessions_send"]`。`[读过原文]` https://docs.openclaw.ai/gateway/security/tool-permissions
- exec 审批：`tools.exec.mode` 取 `deny|allowlist|ask|auto|full`；有效策略取 `tools.exec.*` 与审批文件中更严的一方；无审批界面时 `askFallback` 默认 `deny`；网关/节点主机的 `exec.security` 默认 `full`，沙箱主机默认 `deny`。`[读过原文]` https://docs.openclaw.ai/tools/exec-approvals
- 审批存放：`~/.openclaw/state/openclaw.sqlite#exec_approvals_config`；查看用 `openclaw approvals get`、`openclaw exec-policy show`；聊天里可用 `/approve ...`。`[读过原文]` https://docs.openclaw.ai/tools/exec-approvals
- 官方说明：审批能降低误执行风险，但不是按用户划分的鉴权边界。`[读过原文]` https://docs.openclaw.ai/tools/exec-approvals
- 沙箱：`agents.defaults.sandbox`（`mode`、`scope`、`workspaceAccess`，`none`/`ro`/`rw`），后端 Docker、Podman、OpenShell；`scope: "agent"` 为默认。`[读过原文]` https://docs.openclaw.ai/gateway/security/tool-permissions
- elevated：`tools.elevated.enabled/allowFrom` 加 `agents.entries.*.tools.elevated`，两道闸都放行才可在沙箱外执行。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 对外发送：`message` 工具默认允许跨会话、跨渠道发送；`tools.message.crossContext.allowAcrossProviders` 和 `allowWithinProvider` 默认均为 `true`，设为 `false` 才限制在当前绑定会话。`[读过原文]` https://docs.openclaw.ai/gateway/security/tool-permissions
- 发送前拦截点：插件 hook `message_sending`（改写文本或取消发送）、`reply_payload_sending`、`before_tool_call`（阻止或要求审批）。需自己写插件，且插件在 Gateway 进程内运行、不受沙箱限制。`[读过原文]` https://docs.openclaw.ai/plugins/hooks
- “发件箱”：未找到把所有对外动作统一排队并强制先问再发的内置机制。`[读过原文]` 以上各页
- 由 `openclaw` 委派工具提出的持久配置变更：受限默认下需人工批准；`tools.openclaw.autoApproveChanges` 可设为常驻授权。`[读过原文]` https://docs.openclaw.ai/gateway/security/tool-permissions
- 自动化中的审批：只送达已连接的审批应用，没有连接则视为拒绝。`[二手转述]` https://stevekinney.com/courses/openclaw/choosing-an-orchestration-tool
- 仅提示词约定的部分：team preset 的“外发前人工批准”、`delegationMode: "prefer"`、standing orders 的 approval gate、记忆里的动作边界。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent

### A9 给使用者的界面
- Control UI：Vite + Solid，由 Gateway 在同端口提供（默认 `http://127.0.0.1:18789/`），`openclaw dashboard` 打开；也有 CLI、TUI、macOS/iOS/Android 应用。`[读过原文]` https://docs.openclaw.ai/web/control-ui
- 能看：`/agents` 显示 agent 名册、当前工作状态、最近聊天预览；会话侧栏；Subagents 面板（Running/Finished 与只读转录）；命令审批和设备审批面板；automation 编辑器；Dreaming 结果；Memory Wiki；Activity 历史。`[读过原文]` https://docs.openclaw.ai/web/control-ui
- 能做：编辑工作区文件；创建或管理 agent（`/settings/agents`，建议的新 agent 需批准）；导入 Codex、Claude Code、Hermes 的记忆；停止运行；回退并重发失败消息；分叉会话；重命名、置顶、归档；回答 agent 提问；在会话里直接指派所有者。`[读过原文]` https://docs.openclaw.ai/web/control-ui
- 聊天渠道命令：`/new`、`/reset`、`/name`、`/fork`、`/compact`、`/stop`、`/status`、`/whoami`、`/model`、`/exec`、`/subagents`、`/acp`；仅授权发送者生效，授权由 `commands.allowFrom` 或渠道白名单与配对决定；`/config`、`/mcp`、`/plugins`、`/debug` 默认关闭且仅所有者可用。`[读过原文]` https://docs.openclaw.ai/tools/slash-commands
- 官方目前未提供独立的“监控看板”页面，只有上述 Control UI 面板。`[读过原文]` https://docs.openclaw.ai/web/control-ui

### A10 扩展方式
- 插件：npm 包加 `openclaw.plugin.json` 清单；原生插件在 Gateway 进程内运行、不受沙箱限制；`plugins.allow` 限定可用插件；`security.installPolicy` 可调用本地命令对插件和 skill 安装做 allow/warn/block。`[读过原文]` https://docs.openclaw.ai/gateway/security/tool-permissions
- 插件能力点：渠道、模型提供方、工具、记忆、语音、Codex 等 harness；公开 SDK 约 150 个入口。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- skills：遵循 AgentSkills 规范，经 ClawHub 分发；新 skill 优先发布到 ClawHub 而非进核心；ClawHub 显示扫描状态，扫描未完成时仍可带警告安装。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- hooks：内部 `HOOK.md` 事件脚本与插件类型化 hooks（见 A6）。`[读过原文]` https://docs.openclaw.ai/plugins/hooks
- MCP：OpenClaw 既是 MCP 客户端（Streamable HTTP、SSE、stdio，含 OAuth）也是 MCP 服务端。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- ACP：编辑器经 Agent Client Protocol 连接，OpenClaw 也用它托管外部 harness（`/acp`）。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- 其他：A2A 1.0 协议渠道；OpenAI 兼容 HTTP API（`/v1/chat/completions`、`/v1/responses`、`/v1/models`、`/v1/embeddings`，默认关闭）；OpenTelemetry 与 Prometheus 导出。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- 兼容性：2026.11.7 记载了插件 SDK 的破坏性变更（`setActiveEmbeddedRun`、`dispatchGatewayMethod`、`startDeadlineAtMs`）。`[读过原文]` https://github.com/openclaw/openclaw/releases

### A11 安全模型与已知事件
- 信任模型：一个 Gateway 一个信任边界；不是敌对多租户边界，互不信任的用户需分 Gateway、凭据，最好分 OS 用户或主机。`[读过原文]` https://docs.openclaw.ai/gateway/security
- 默认值：主机安装绑定回环；多数渠道对未知私聊发送者返回配对码；群组走白名单加 @ 提及；容器镜像默认暴露绑定。`[读过原文]` https://docs.openclaw.ai/gateway/security
- 官方加固：`openclaw security audit`（`--deep`）；沙箱 `mode: "all"` 配 `workspaceAccess: "ro"`；Tailscale 或身份代理；DM 策略保持 pairing；SecretRefs 与 `openclaw secrets audit --check`；消息审计；OpenTelemetry 导出。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- 官方“不声称”：沙箱与 exec 审批默认关；原生插件不受沙箱限制；出站白名单只覆盖配合的流量。`[读过原文]` https://docs.openclaw.ai/start/why-openclaw
- CVE-2026-25253：Control UI 信任查询串里的 `gatewayUrl` 并自动连接，导致令牌外泄和一键 RCE；2026.1.29 修复；GitHub 公告 GHSA-g8p2-7wf7-98mq。`[仅搜索摘要]` https://github.com/advisories/ghsa-g8p2-7wf7-98mq
- ClawHavoc 供应链事件：恶意 skill 上传到 ClawHub，数量说法不一（The Hacker News 标题 341，Aviatrix 称 1,100+），载荷含 AMOS 窃密程序。`[二手转述]` https://aviatrix.ai/threat-research-center/openclaw-clawhub-malicious-skills-supply-chain-attack-2026/
- 近期公告（GitHub 列表页）：2026-11-19 “OpenClaw delegation could skip approval for restricted agents”（High）；2026-09-11 “Exec approvals could outlive their reviewed working directory”（High）、“WhatsApp login tool could reach non-owner turns”（High）及另外 7 条 Moderate。`[读过原文]` https://github.com/openclaw/openclaw/security/advisories

### A 节对照表

| 需求 | OpenClaw 原生提供（配置项/文件名） | 原生没有的部分 |
|---|---|---|
| 责任线的档案 | `agents.entries.*.workspace`；AGENTS.md、MEMORY.md、memory/日期.md | 无待办、决定记录的固定文件；Tasks 账本已移除 |
| 唯一入口加直接找负责人 | `systemAgent`；team preset 的 coordinator；`bindings` 直连各 agent | 未找到“唯一入口”专门开关 |
| 输入按订阅直达 | `bindings`；`hooks`+`allowedAgentIds`；Gmail PubSub、IMAP 插件 | 日历、PR 未找到原生订阅；私网收不到外部 webhook |
| 发件箱 | `message_sending`、`before_tool_call` 插件 hook；exec approvals | 未找到统一发件箱；`message` 默认可跨渠道发送 |
| 独立验收 | team preset 的 reviewer 角色；`sessions_spawn` | 验收靠提示词约定；未找到程序级关卡 |
| 三种清单 | job scratch；`/goal`；standing intents；Control UI 的 Agents 与 Subagents 面板 | 无 agent 待办清单；未找到使用者待办和监控看板 |
| 宿主机运行 | Gateway 守护进程，默认回环 `127.0.0.1:18789` | 未找到缺口（文档默认即单机） |
| 目录级隔离 | 每 agent 的 workspace、agentDir；`sandbox.workspaceAccess`；`tools.fs.workspaceOnly` | workspace 默认只是 cwd，非沙箱；沙箱默认关 |

---

## B. 基于 OpenClaw 的产品和项目

**1. KiloClaw for Organizations（Kilo）**
- 是什么：Kilo 的 OpenClaw 托管版，面向企业，2026-04-02 发布。
- 新增：SSO、SCIM、集中计费、用量分析、管理控制；agent 在受管环境运行并带限定权限；建议给 agent 单独的受限身份（独立邮箱和 GitHub 账号），不用员工本人凭据；按算力和推理用量计费。
- 保留与改动：原文只写“把 agent 负载从员工自管基础设施移到受管环境”，OpenClaw 哪些做法被保留或改掉，原文未写。
- 来源：https://www.infoworld.com/article/4153657/kilo-targets-shadow-ai-agents-with-a-managed-enterprise-platform.html `[读过原文]`
- 不采信：wetheflywheel 的生态页写 KiloClaw “$49/月”，同时把 OpenClaw 称为 MCP 服务器、Apache 2.0，与官方不符，故不引用其价格。https://wetheflywheel.com/en/guides/openclaw-ecosystem/ `[读过原文]`

**2. NVIDIA NemoClaw**
- 是什么：NVIDIA 在 GTC（2026-03-16）发布的 OpenClaw 配套栈。
- 新增：一条命令装入 Nemotron 模型和 OpenShell 运行时；提供隔离沙箱、基于策略的安全、网络和隐私护栏；隐私路由器在本地模型与云端模型间切换。
- 保留与改动：OpenClaw 仍是 agent 平台；文档称 OpenShell 是可选的沙箱后端（`agents.defaults.sandbox` 的 `openshell`）。
- 来源：https://nvidianews.nvidia.com/news/nvidia-announces-nemoclaw `[读过原文]`；OpenShell 后端说明 https://docs.openclaw.ai/start/why-openclaw `[读过原文]`

**3. 腾讯云 ClawPro（OpenClaw 企业版）**
- 是什么：腾讯云上的企业级 agent 管理与运行平台，底层与 Lighthouse 同源。
- 新增：管控端加员工端；对接企业微信、QQ、飞书、钉钉；IAM 与三级 RBAC；按企业/部门/个人设 token 上限；租户级 VPC 隔离；CBS 快照秒级回滚；记录模型输入输出及 Tools/MCP 调用的审计；扫描 skill；国内 skill 社区和私有 Skill Hub。
- 保留与改动：服务端口改为 10000–40000 随机，不用默认 18789；用国内 skill 社区替代海外 ClawHub 路径。
- 说明：作者是腾讯云开发者社区的个人作者（非官方产品页），文中数字按其说法。
- 来源：https://cloud.tencent.com.cn/developer/article/2643001 `[读过原文]`

**4. ArkClaw（火山引擎/字节跳动）**
- 是什么：基于 OpenClaw 的云端 SaaS，主打企业开箱即用。
- 新增：飞书集成，适配飞书 OpenClaw 官方插件；论文称其控制平面与执行平面分离，OpenClaw 框架作控制平面。
- 保留与改动：三层结构（接入控制、智能体、能力与状态）；论文测得整体攻击成功率 29.61%（OpenClaw 为 19.42%）。
- 来源：https://www.secrss.com/articles/89363 `[二手转述]`（转述 arXiv 2604.03131）；上线信息 http://stock.finance.sina.com.cn/stock/go.php/vReport_Show/kind/industry/rptid/827080048752/index.phtml `[仅搜索摘要]`

**5. QClaw（腾讯）**
- 是什么：本地化桌面助手，经微信和 QQ 远程控制电脑。
- 新增：Electron 客户端、封装层的安全隔离、微信和 QQ 入口。
- 保留与改动：核心层沿用 OpenClaw 的 Gateway WebSocket 控制面、Pi Agent 运行时、Skills/ClawHub；论文测得整体攻击成功率 54.85%，该评测中最高。
- 来源：https://www.secrss.com/articles/89363 `[二手转述]`

**6. KimiClaw（Moonshot）**
- 是什么：基于 OpenClaw 和 Kimi K2.5 的云端托管服务。
- 新增：Kimi Web 前端经桥接插件转发到本地或云端 OpenClaw Gateway；网页对话、终端、文件收发、定时任务、skill 调用；前端有敏感路径关键词黑名单。
- 保留与改动：会话、工具调用、执行仍由 OpenClaw 完成；论文测得攻击成功率 40.78%。
- 来源：https://www.secrss.com/articles/89363 `[二手转述]`

**7. MaxClaw（MiniMax）与 AutoClaw（智谱）**
- 是什么：MaxClaw 为一键云部署；AutoClaw 为本地一键桌面安装版。
- 新增：论文只给出架构层次，未详述新增功能。
- 保留与改动：MaxClaw 整体攻击成功率 16.02%（该评测中最低），AutoClaw 为 49.51%。
- 来源：https://www.secrss.com/articles/89363 `[二手转述]`

**8. OpenClaw Mission Control（0xGeegZ）**
- 是什么：建在 OpenClaw 之上的开源多 agent 协调 SaaS，MIT 许可，仓库 1 star，规模很小。
- 新增：看板、agent 名册（含 SOUL 文件）、任务讨论串（支持 @agent）、活动流、文档、通知、多租户；技术栈 Next.js、Convex、Clerk；每账号一个运行时（DigitalOcean 实例）。
- 保留与改动：运行时负责通知投递、heartbeats 和 OpenClaw gateway；README 自称 “OpenClaw (Clawdbot)”，是旧命名。
- 来源：https://github.com/0xgeegz/openclaw-mission-control `[读过原文]`

**9. agent-board（quentintou）与 polyboard**
- 是什么：面向 OpenClaw 多 agent 的开源任务看板；polyboard 是 npm 包的看板与状态监控。
- 新增：看板、DAG 依赖、MCP 服务器、自动重试、审计记录；通过 webhook token 对接 OpenClaw。
- 保留与改动：无法从摘要判断。
- 来源：https://github.com/quentintou/agent-board/ `[仅搜索摘要]`；https://www.npmjs.com/package/polyboard `[仅搜索摘要]`

**排除**：NanoClaw 自称是 OpenClaw 的“轻量替代”，基于 Anthropic Agents SDK，不是基于 OpenClaw 构建，故不列入。https://github.com/nickpourazima/nanoclaw `[仅搜索摘要]`；ZeroClaw 只在上文不采信的页面中出现，未找到可靠来源。

---

## C. 长期使用的经验

**C1 多 agent 分工**
- NetSentinel 博客（2026-04-18）：从单 agent 起步，再扩成 4 个 agent，分别负责协调与起草、运维与审计、对外发布、构建。强调“角色而非克隆”，协调者用第一梯队模型，其余用较便宜的 Grok、Kimi、DeepSeek；文中说成本问题是数月迭代中的主要痛点。`[读过原文]` https://blog.netsentinel.net/2026/04/18/openclaw-agents-exasperating-and-brilliant-at-the-same-time/
- Manifest（路由产品厂商）博客（2026-03-02）持相反意见：多 agent 每个都有固定上下文开销、交接烧 token；称一位用户从每周数百美元的多 agent 降到每月约 90 美元的单 agent 加十几个 skill。这是该博客引述的个案，未核实。`[读过原文]` https://manifest.build/blog/how-to-stop-burning-money-on-openclaw/

**C2 任务在会话间丢失**
- NetSentinel：会话里答应的工作，在压缩、重启或交接后可能不会进入后续 heartbeat 周期；他们改用任务队列、状态文件、检查清单和显式交接记录；agent 间用共享邮箱和 Redis 做收件箱，规则是“读、做、回复、标记完成”。`[读过原文]` https://blog.netsentinel.net/2026/04/18/openclaw-agents-exasperating-and-brilliant-at-the-same-time/
- 官方后续移除了共享 Tasks 账本（见 A7）。

**C3 heartbeat 静默失败**
- NetSentinel：心跳和状态灯正常，实际工作已停；他们加了渠道评测、流程评测、任务完成检查、watchdog 告警和显式跟进。`[读过原文]` https://blog.netsentinel.net/2026/04/18/openclaw-agents-exasperating-and-brilliant-at-the-same-time/

**C4 heartbeat 的成本**
- Manifest：heartbeat 默认每 30 分钟一次，每次都是带完整系统上下文的 API 调用；一位用户因 heartbeat 打到错误模型，一夜产生 141 美元账单；建议把 heartbeat 路由到便宜模型。`[读过原文]` https://manifest.build/blog/how-to-stop-burning-money-on-openclaw/
- DEV 文章（2026-05）：每次唤醒重新注入 `AGENTS.md`、`SOUL.md`、`TOOLS.md`、`HEARTBEAT.md`。文中“12,000 token × 每 5 分钟 288 次 = 345.6 万 token/天”是作者举的假设算例，不是实测；它转述的 Reddit 讨论未打开。`[读过原文]` https://dev.to/lars_winstand/why-does-nobody-talk-about-how-expensive-idle-openclaw-agents-are-56bo

**C5 记忆膨胀与遗忘**
- Issue #53731（2026-03）：`MEMORY.md` 超过 20,000 字符时在注入上下文中被静默截断，只在日志可见；2026-04-25 关闭，官方称已改为可配置上限，并在提示词里注入 `[Bootstrap truncation warning]`。`[读过原文]` https://github.com/openclaw/openclaw/issues/53731
- PR #74088（2026-04）：Dreaming 提升只追加、无大小预算，运行数周后 `MEMORY.md` 超过当时约 12KB 的注入上限，报告称会话写锁超时并使 Gateway 卡死；修复是写前删除最旧的自动提升段，目标不超过 10,000 字符，用户手写内容不动。`[读过原文]` https://github.com/openclaw/openclaw/pull/74088
- kindomLee 模板（自称来自 4 个多月实际使用）：长期记忆分 P0/P1/P2 并自动过期，月度退役候选脚本“只报告、不删除”，每周做矛盾检测。`[读过原文]` https://github.com/kindomLee/openclaw-workspace-template

**C6 主动消息的质量与重复**
- PR #980 “Fix heartbeat nagging: stricter prompt + 24h dedupe”：收紧默认提示词并加 24 小时去重，以减少 heartbeat 重复提醒。`[仅搜索摘要]` https://github.com/openclaw/openclaw/pull/980
- 官方迁移说明承认 heartbeat 专属去重已移除，重复更新可能被投递（见 A6）。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- rosenlo 的重复消息调查：在 v2026.6.8 的 fork 上修了出站包装层的 catch 分支，该处在发送证据存在时仍当成失败，可能导致重发。`[仅搜索摘要]` https://raw.githubusercontent.com/rosenlo/openclaw-audit/refs/heads/main/docs/openclaw-duplicate-message-investigation.md
- 关于主动消息“质量”本身的长期使用一手记录：未找到。

**C7 “说做了”不等于做了**
- kindomLee 模板要求“四道防线”：创建、执行、投递、告警；“I did it is never enough”，agent 要核实用户确实收到结果。`[读过原文]` https://github.com/kindomLee/openclaw-workspace-template

**C8 升级与兼容**
- 2026-09 的 heartbeat 迁移把共享状态库升到 schema 30，旧版 Gateway 不能运行迁移后的 job；回滚要把升级前备份恢复到另一个状态目录，不能降低 schema 版本号；官方要求升级前备份。`[读过原文]` https://docs.openclaw.ai/gateway/heartbeat
- 工作区文档：7 月之前的 `.openclaw/workspace-state.json` 布局超出迁移窗口，需先升到 2026.9.7 并跑 `openclaw doctor --fix`。`[读过原文]` https://docs.openclaw.ai/concepts/agent-workspace
- 旧多 agent `agents.list` 配置需 Doctor 迁移；若已出现两份被编辑过的工作区，Doctor 不合并目录，需自己从备份对账。`[读过原文]` https://docs.openclaw.ai/concepts/multi-agent
- 已移除的能力：QMD 后端和跨 agent 搜索、Inferred Commitments、Tasks 与 TaskFlow（见 A4、A6、A7）。2026.11.7 又有插件 SDK 破坏性变更（见 A10）。

**C9 安全事故**
- CVE-2026-25253（一键 RCE，2026.1.29 修复）、ClawHavoc 恶意 skill（见 A11）。
- 评测论文（205 条用例、13 类攻击）：OpenClaw 搭 GPT-5.4 mini 的整体攻击成功率 19.42%，侦察类 71.43%、发现类 55.17%；换成 Kimi-K2.5 后侦察类升到 85.71%。`[二手转述]` https://www.secrss.com/articles/89363
- 2026-11-19 公告：委派可能绕过受限 agent 的审批（High）。`[读过原文]` https://github.com/openclaw/openclaw/security/advisories

**C10 未找到的类别**
- 一手长期记录：GitHub Discussions 或官方 showcase 中“多 agent 常驻超过一个月”的记录，未找到。上面各条里，NetSentinel 和 kindomLee 是个人博客或仓库，其余是 issue/PR 或厂商博客。
- 腾讯云“多 agent 配置教程”等是教程性质，没有长期使用经验，未采用。https://www.tencentcloud.com/techpedia/142826 `[仅搜索摘要]`
- hotmolts 关于 heartbeat 与 cron 区别的帖子：打不开（HTTP 403）。https://www.hotmolts.com/post/-openclaw-agent--73f4f1d1-5ed0-4535-96b6-5502a9b4d279
