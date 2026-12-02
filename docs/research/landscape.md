# 多 agent 调度项目横向调研

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。文中 `edict/` 开头的路径指 [cft0808/edict](https://github.com/cft0808/edict) 仓库（提交 `76e0c10`）。

**要点**
- 本次读过原文的对象里，执行者的常驻部分多是"配置、身份、记录、记忆"，实际运行靠被唤醒的一次运行或会话，例如 Paperclip 的 heartbeat、Multica 的 run、Hermes 的 worker 进程、Gas Town 的 polecat。
- 有"事前授权"书面形式的对象：OpenClaw 的 standing orders（Scope/Triggers/Approval gates/Escalation）、Notion Custom Agents 的 Tools and Access、Paperclip 的 approvals 与 permission keys、Multica 的 Access、Edict 的 `allowAgents` 权限矩阵。
- 外部输入直达执行者的有：OpenClaw 的 bindings、Notion 的 Slack/Notion 触发器、Multica 的 webhook 与聊天渠道、Orca 的 Slack/Linear/GitHub bots。
- 人面对的入口，各对象设计不同：Paperclip 是 CEO、Gas Town 是 Mayor、OpenClaw 是 coordinator、Claude Code teams 是 lead、Antigravity swarm 是 coordinator。
- 已知成本问题的来源：Paperclip 空闲 agent 轮询、Gas Town 的 token 损耗、Claude Code/OpenClaw 官方的成本提示。未读到专门失败案例的对象，对应格写"未找到"。

证据等级：`[读过原文]`、`[仅搜索摘要]`、`[二手转述]`。资料日期以页面为准。

---

## 1. Edict（三省六部，本机只读）

1. 基本单位：围绕任务。任务有唯一 ID 和状态机（Pending→Taizi→Zhongshu→Menxia→Assigned→Doing/Next→Review→Done/Cancelled）。每个 Agent 是固定的"省/部"角色，任务在角色间流转。`edict/docs/task-dispatch-architecture.md` `[读过原文]`；`edict/README.md` `[读过原文]`
2. 执行者寿命与状态：
   - README 称 12 个 Agent（11 个业务角色加 1 个兼容角色），每个有独立 Workspace、Skills、模型和 `SOUL.md` 人格模板（`agents/<id>/SOUL.md`）。README `[读过原文]`
   - 任务状态存于 `flow_log` / `progress_log` 等字段，由 `scripts/kanban_update.py` 维护；`scripts/run_loop.sh` 每 15 秒刷新数据。README `[读过原文]`
   - Agent 运行时依赖 OpenClaw（README 徽章 "OpenClaw Required"）。README `[读过原文]`
   - Agent 记忆是否跨任务保留：未找到。
3. 自有待办：
   - 任务里有 `todos` 快照（中书省拆解子任务）。architecture 文档 `[读过原文]`
   - 启动靠调度系统自动派发，即上游改状态后"自动派发 agent"。architecture 文档 §1.2 `[读过原文]`
   - 停滞 180 秒（`stallThresholdSec`）后重试、升级、回滚。architecture 文档 §2.4 `[读过原文]`
   - 执行者自己的常设待办或自有目标：未找到。
4. 决定权：
   - 用配置化权限矩阵 `allowAgents` 规定谁能调用谁。例：太子只能调中书；中书可调门下和尚书；六部 `allowAgents: []`。architecture 文档 §2.2 `[读过原文]`；README 权限矩阵表 `[读过原文]`
   - 门下省必审中书方案，可"封驳"，最多 3 轮。architecture 文档 §1.1 `[读过原文]`
   - 必须上报人的条件：文档写"皇上御批"（Review→Done）和看板人工叫停/取消/恢复/advance。architecture 文档 `[读过原文]`
   - 按金额或风险分级的授权：未找到。
5. 输入直达：
   - README 架构图是"皇上→太子"，使用方法一节写"通过 Feishu / Telegram / Signal 给中书省发消息"，两处写法不同。README `[读过原文]`
   - 太子负责分拣闲聊与旨意。README `[读过原文]`
6. 横向对接：按权限矩阵只能走允许的调用边；六部之间 `allowAgents` 为空，只能回尚书省。architecture 文档 §2.2 `[读过原文]`
7. 人的入口：对外只有太子（或中书省，见上）；有军机处看板，可叫停、取消、恢复、advance。README `[读过原文]`
8. 汇报：状态变化写入 flow_log；完成后"奏折回报"飞书；进展汇报含 tokens/cost/elapsed。architecture 文档 §1.2、表中"资源消耗透明" `[读过原文]`
9. 监督：
   - 门下省审核。
   - 完整流转存档（奏折）。
   - 心跳徽章（活跃/停滞/告警）。
   - 官员总览 Token 消耗排行。
   - 看板一键切换模型。
   - 预算上限：未找到。
   - README `[读过原文]`
10. 已知问题：未找到（README 有 Roadmap 一节，未细读）。

---

## 2. Paperclip（`paperclipai/paperclip`，MIT）

1. 基本单位：兼有。有 Company / org chart / 角色（CEO、CTO 等，每个 agent 有 role、title、reports to），同时工作以 Task 为单位（backlog→todo→in_progress→in_review→done）。`https://docs.paperclip.ing/guides/welcome/key-concepts/` `[读过原文]`；`https://docs.paperclip.ing/guides/org/org-structure/` `[读过原文]`
2. 执行者寿命：
   - agent "wake up, do work, go back to sleep"；两次 heartbeat 之间休眠，不耗预算、内存里不保留上下文。`https://docs.paperclip.ing/guides/org/agents/` `[读过原文]`
   - 身份和配置以 agent 记录保存，有 Identity 页（`AGENTS.md`）、Agent history、saved session（"Reset sessions" 可清除）。同上 `[读过原文]`
   - 可 Pause / Resume / Terminate。同上 `[读过原文]`
3. 自有待办：
   - heartbeat 触发方式：Schedule、Task assignment、New comment、Manual invoke、Approval resolution。key-concepts `[读过原文]`
   - 任务靠 checkout 独占领取。key-concepts `[读过原文]`
   - 新建 agent 的 heartbeat timer 默认关闭。`https://docs.paperclip.ing/guides/org/agents/` `[读过原文]`
   - 支持 routines（cron/webhook 创建工作，唤醒一次）。社区回复引用的文档链接 `https://paperclip.community/threads/paperclip-idle-agents-generated-billions-of-cache-write-tokens-in-a-single-month` `[二手转述]`
4. 决定权：
   - 审批类型：Hire Agent、CEO Strategy、Budget Override。CEO 的策略未批准前不能把任务移到 in_progress。`https://docs.paperclip.ing/guides/day-to-day/approvals/` `[读过原文]`
   - 新建标准 agent 默认获得的 permission keys 有 `tasks:assign`、`tasks:assign_scope`（限自己下属子树）、`agents:configure` 等，不含 `users:invite` 等。`https://docs.paperclip.ing/guides/org/agents/` `[读过原文]`
   - agent 不能做其 responsible user 做不了的事。同上 `[读过原文]`
   - README 的 Connections：网关动作可设 Allowed / Ask first / Off。`https://github.com/paperclipai/paperclip` README `[读过原文]`
   - 阻塞沿 reports_to 向上升级。org-structure `[读过原文]`
5. 输入直达：
   - 评论或指派可唤醒 agent，@-mention 本身不会唤醒。key-concepts `[读过原文]`
   - 外部渠道直达 agent：README 有 `create-external-bot-integration` skill，文档未细读。未找到更多。
6. 横向对接：
   - 跨团队任务可行，由接收方自己的 manager 处理升级。org-structure `[读过原文]`
   - agent 之间私信：未找到。
7. 人的入口：CEO 直接向 board（人）汇报；人也可与任一 agent 聊天（Chat 按钮），可设 primary agent。`https://docs.paperclip.ing/guides/org/agents/` `[读过原文]`
8. 汇报：
   - 审批队列和 Inbox。
   - CEO 监控链条并向人汇报进展（org-structure 末节）。
   - 定期汇报或静默规则：未找到。
9. 监督：
   - 公司、agent、项目三级预算，80% 警告，100% 自动暂停且不再触发 heartbeat。key-concepts / costs `[读过原文]`
   - Audit：Activity、Runs（含完整 transcript）、Costs、Budgets。
   - 板级权力：随时 pause、resume、terminate、reassign。approvals 页 `[读过原文]`
10. 已知问题：
    - 用户称空闲 agent 约每 30 分钟 "Check inbox" 轮询，一个月产生巨大 cache-write 账单；回复说明新建 agent 的 timer 已改为默认关闭，旧 agent 仍在轮询。`https://paperclip.community/threads/paperclip-idle-agents-generated-billions-of-cache-write-tokens-in-a-single-month` `[读过原文]`
    - 用户称新建后测试雇佣一个 agent 就消耗约 757K tokens。`https://github.com/paperclipai/paperclip/discussions/6635` `[读过原文]`
    - Issue #3431（自指派触发同 agent 唤醒的循环风险）：`https://github.com/paperclipai/paperclip/issues/3431` `[仅搜索摘要]`
    - Issue #6481（productivity-review 自动唤醒绕过暂停）：`https://github.com/paperclipai/paperclip/issues/6481` `[仅搜索摘要]`

---

## 3. Gas Town（Steve Yegge，`gastownhall/gastown`）

Yegge 原文 `https://steve-yegge.medium.com/welcome-to-gas-town-4f25ee16dd04` 打不开（HTTP 403 Cloudflare）。下列原文内容来自仓库 README、glossary、escalation 文档；Yegge 原文要点来自第三方整理，已标注。

1. 基本单位：围绕任务。Bead 是工作单元，Convoy 打包 beads。另有常设角色：Mayor、Deacon、Witness、Refinery、Crew。`https://github.com/gastownhall/gastown` README `[读过原文]`；`https://raw.githubusercontent.com/gastownhall/gastown/main/docs/glossary.md` `[读过原文]`
2. 执行者寿命：
   - Polecat：持久身份、临时会话。每个 polecat 有永久 agent bead、CV chain 和工作历史，会话和沙箱完成即清理。glossary `[读过原文]`
   - Crew：长期命名 agent，跨会话保持上下文。glossary `[读过原文]`
   - 状态存在 git-backed hooks（git worktree）和 Beads（README 称存于 Dolt）。README `[读过原文]`
   - Seance：新会话可查询前任会话。README `[读过原文]`
3. 自有待办：
   - 每个 agent 有 Hook（置顶 bead，即工作队列）。GUPP 原则："If there is work on your Hook, YOU MUST RUN IT"。glossary `[读过原文]`
   - 任务由人或 Mayor `gt sling` 放到 Hook。glossary `[读过原文]`
   - Deacon 持续 patrol，Boot 每 5 分钟检查 Deacon。glossary `[读过原文]`
4. 决定权：
   - 升级协议：`gt escalate -s MEDIUM|HIGH|CRITICAL`，路由 Deacon→Mayor→Overseer（人）；路由和通知渠道在 `~/gt/settings/escalation.json` 配置；`stale_threshold` 默认 4h，`max_reescalations` 默认 2。`https://raw.githubusercontent.com/gastownhall/gastown/main/docs/design/escalation.md` `[读过原文]`
   - 文档列出应升级与不应升级的情形（例：模糊需求、设计决策要升级；常规工作流、可恢复错误不升级）。同上 `[读过原文]`
   - 事前授权的书面形式（规则、白名单、等级）：未找到。
5. 输入直达：人主要通过 Mayor 输入（`gt mayor attach`）；Mayor 可把 GitHub issue 转成 beads。`https://www.heise.de/en/background/Full-Control-Gas-Town-Orchestrates-Ten-or-More-Coding-Agents-11178824.html?seite=2` `[二手转述]`。外部事件直达某 polecat：未找到。
6. 横向对接：内置 mailbox（`gt mail`）、`gt nudge` 实时消息、`/handoff`。README `[读过原文]`；glossary `[读过原文]`
7. 人的入口：
   - Mayor 是主要入口。
   - 人（Overseer）也可通过 tmux 直接进入 polecat 会话。heise `[二手转述]`
8. 汇报：Mayor "final summary"（heise `[二手转述]`）；`gt prime` 时 Mayor 显示待处理升级（escalation.md `[读过原文]`）；CRITICAL 级路由含 email + SMS（同上）。
9. 监督：
   - Witness / Deacon / Dogs 三层 watchdog。
   - Refinery 合并队列跑验证门。
   - Scheduler `scheduler.max_polecats` 并发上限。
   - 无美元预算上限：未找到。
   - README `[读过原文]`
10. 已知问题：
    - heise 称至少约 $200/月预算，实测 v0.2.6 中 agent 常卡住、需 Mayor 召回，"several million tokens were lost"，仍处 alpha。heise 同上 `[二手转述]`
    - Yegge 原文第三方摘要：目标读者是同时管 10+ agent 的人；"Gas Town is not a replacement for Temporal"。`https://raw.githubusercontent.com/hhellbusch/my-ai-workspace/refs/heads/main/.planning/paude-integration/references/yegge-gas-town.md` `[二手转述]`

---

## 4. OpenClaw（多 agent、常驻用法）

1. 基本单位：兼有。"agent"是按人格或职责划分的作用域；standing orders 以"program"（职责）为单位。`https://docs.openclaw.ai/concepts/multi-agent` `[读过原文]`；`https://docs.openclaw.ai/automation/standing-orders` `[读过原文]`
2. 执行者寿命：
   - 每个 agent 有独立 workspace（`AGENTS.md`/`SOUL.md`/`USER.md`）、`agentDir` 和 SQLite 会话库 `<agentDir>/openclaw-agent.sqlite`。multi-agent `[读过原文]`
   - 子 agent（sub-agent）是"background agent runs"，会话键 `agent:<agentId>:subagent:<uuid>`，运行结束，会话不一定结束。`https://docs.openclaw.ai/tools/subagents` `[读过原文]`
   - 配置的 agent 可请求创建另一个 agent，由 system agent 提交，operator 批准后创建，并记录 provenance。multi-agent `[读过原文]`
3. 自有待办：
   - standing orders 写在 `AGENTS.md`，每次会话自动注入，约定 scope/trigger/approval gate/escalation。standing-orders `[读过原文]`
   - 启动靠 automations（`openclaw automations`，别名 `openclaw cron`）：定时、一次性、webhook、Gmail PubSub。`https://docs.openclaw.ai/automation/cron-jobs` `[读过原文]`
   - 旧的 heartbeat 监控已改成普通 automation job；job 有私有 scratch，agent 可读写自己的 scratch。`https://docs.openclaw.ai/gateway/heartbeat` `[读过原文]`
4. 决定权：
   - standing order 的 Scope、Approval gate、Escalation 三项；示例含"第一个 30 天所有帖子需 owner 审核，之后常设批准"，"单笔 > $500 立即提醒"，"重试 2 次失败后汇报"。standing-orders `[读过原文]`
   - 文档建议"从窄权限起步"。同上 `[读过原文]`
   - team preset 的角色说明要求外部发送、发布、购买、删除、生产变更需人类批准。multi-agent `[读过原文]`
   - `subagents.allowAgents` 控制可 spawn 的目标。multi-agent `[读过原文]`
5. 输入直达：`bindings` 把 channel 账号（WhatsApp 号、Slack workspace、Discord/Telegram bot 等）映射到某个 agent，消息直达；一个 WhatsApp 号可按发件人 E.164 分给不同 agent。multi-agent `[读过原文]`；webhooks `POST /hooks/agent` 等（`https://docs.openclaw.ai/automation/cron-jobs` 索引 `[读过原文]`，正文页未细读）
6. 横向对接：
   - 跨 agent 会话访问默认开启，受 `tools.agentToAgent` 与 `tools.sessions.visibility` 约束。multi-agent `[读过原文]`
   - preset 里 specialist 不再向下委派，只把产物返回 coordinator。multi-agent `[读过原文]`
7. 人的入口：preset 里 chief of staff（`coordinator`）是人的联系人，负责发现 specialist、分派有界任务、检查产物并汇报；人也可 `openclaw agent --agent <id>` 直接找某 agent，Control UI `/agents` 有 roster 并可打开各 agent 主会话。multi-agent `[读过原文]`
8. 汇报：
   - 约定 Execute-Verify-Report。
   - 失败不静默。
   - automation 的 `NO_REPLY` / `record_result` 静默规则，无更新不发消息。
   - `--announce` 把结果发到指定渠道。
   - 失败通知另有页面（delivery）。
   - standing-orders `[读过原文]`；heartbeat 页 `[读过原文]`
9. 监督：job 有 run history（`openclaw automations runs`）；`agents list --tree` 看创建谱系；standing orders 文档建议"每周查日志核对遵守情况"；token 预算上限：未找到。
10. 已知问题：官方成本提示"每个 sub-agent 有自己的上下文和 token 用量"；`delegationMode: "prefer"` 是"prompt guidance, not a scheduler"。`https://docs.openclaw.ai/tools/subagents` `[读过原文]`；multi-agent `[读过原文]`。失败案例：未找到。

---

## 5. Hermes Agent（Nous Research）Kanban

1. 基本单位：任务（Task 行）。assignee 是 profile（具名角色）；官方列出的用法含 "persistent named assistants (inbox-triage, ops-review) that accumulate memory over time" 与 "one specialist managing N subjects"。`https://hermes-agent.nousresearch.com/docs/user-guide/features/kanban` `[读过原文]`
2. 执行者寿命：
   - 看板在 `~/.hermes/kanban.db`（SQLite），可有多块 board，各自独立库。同上 `[读过原文]`
   - 每个 worker 是完整的 OS 进程，由 dispatcher spawn；对比 `delegate_task` 子 agent 是匿名的；Kanban 的 child 是"Named profile with persistent memory"。同上 `[读过原文]`
   - scratch 工作区任务完成即删，`dir:` 和 `worktree` 保留。同上 `[读过原文]`
3. 自有待办：
   - 卡片（task）是待办；dispatcher 默认每 60 秒轮询、认领、spawn。同上 `[读过原文]`
   - 触发来源：人（CLI/dashboard）、cron/脚本（`--idempotency-key` 供 automation/webhook 去重）、orchestrator 的 `kanban_create`。同上 `[读过原文]`
   - agent 自己设定的目标：未找到。`--goal` 是卡片级循环，不是常设目标。同上 `[读过原文]`
4. 决定权：
   - 工具分级：dispatcher 启动的 worker 带任务级工具，不可修改无关任务；orchestrator 用 `kanban_create/link/unblock`；约定 worker 不 fan out，orchestrator 不做实现。同上 `[读过原文]`
   - `kanban.dispatch_profiles` 限制本机可认领哪些 assignee。同上 `[读过原文]`
   - 需要人时 `kanban_block kind=needs_input|capability|transient`；review 状态。同上 `[读过原文]`
   - PR 完成契约（`--completion-contract OWNER/REPO`），检查 required checks 才能 complete。同上 `[读过原文]`
5. 输入直达：启用 `kanban` toolset 的网关 agent 可在聊天中 `kanban_create`，并自动订阅该任务的完成/阻塞通知。同上 `[读过原文]`
6. 横向对接：评论是 inter-agent protocol；任何 profile 可读写任何任务（peer）；`delegate_task` 并行子 agent 之间无通信通道。官方页 `[读过原文]`；`https://news.qiniu.com/archives/1785119159395` `[二手转述]`
7. 人的入口：CLI、`/kanban` 斜杠命令、dashboard、桌面 app；orchestrator profile 可作为聊天入口。官方页 `[读过原文]`
8. 汇报：gateway agent 在同一线程收到完成/阻塞通知；`kanban_heartbeat` 是 worker 向 dispatcher 报活；定期汇报规则：未找到。
9. 监督：
   - 事件与 run 记录永久保存。
   - `failure_limit` 熔断（默认 2 次 spawn 失败后 auto-block）。
   - 重复 re-block 超限转 triage。
   - 退出但未完成视为 protocol violation，有界重试（默认 3）。
   - 供应商拒绝凭证/模型则首次即 block。
   - 预算：`agent.budget_warning_ratio`（接近迭代上限给检查点）。
   - 官方页 `[读过原文]`
10. 已知问题：
    - 官方：共享 board 时各机 `default` profile 同名冲突；kanban 为单机设计；`kanban_link` 对已 claim 的 child 会被拒。官方页 `[读过原文]`
    - 第三方：多 Agent 并行把 API 调用量放大到 3–5 倍；2026 年 7 月有人以关闭审批的无人值守模式用 Hermes 做入侵（引 THN/BleepingComputer 报道）。qiniu `[二手转述]`

---

## 6. Multica（`multica-ai/multica`）

1. 基本单位：任务（issue）。agent 作为队友出现在看板上，可被指派 issue。`https://github.com/multica-ai/multica` README `[读过原文]`；`https://multica.ai/docs/agents` `[读过原文]`
2. 执行者寿命：官方原话 "An agent doesn't keep running in the background. It stores a reusable identity and configuration, and produces concrete runs only when work arrives."；配置含 Instructions、Skills、runtime/model、Access、并发限制；归档会取消未完成 runs。`https://multica.ai/docs/agents` `[读过原文]`。记忆存放位置：run 历史、评论在工作区；跨 run 的记忆文件：未找到。
3. 自有待办：
   - 启动方式：指派 issue、@提及、聊天、Autopilot（cron/webhook）、issue wakeup。`https://multica.ai/docs/tasks` `[读过原文]`；`https://multica.ai/docs/autopilots` `[读过原文]`
   - agent 自己安排下一次检查：run 内用 `multica issue wakeup create ...`。`https://multica.ai/docs/issue-wakeups` `[读过原文]`
   - agent "have no inbox"，@提及是执行触发而非通知。agents 页 `[读过原文]`
4. 决定权：
   - Access 三档：Only me / Entire workspace / Specific people，只决定谁能运行该 agent。agents 页 `[读过原文]`
   - Instructions 里写职责、边界、交付要求。agents 页 `[读过原文]`
   - 状态约定：squad leader 派发后父 issue 为 `in_progress`；`in_review` 由 leader 在目标达成后设置；`done` 留给人或集成（如 PR 合并）。`https://multica.ai/docs/squads` `[读过原文]`
   - 在 agent 内部的细粒度命令/工具授权：未找到。README 另有 security model 页，未读。
5. 输入直达：README 称 Slack、Feishu/Lark、DingTalk、WeCom、Telegram、WeChat 可触发并跟进 agent 工作；Autopilot webhook 接外部事件（带事件过滤和 `Idempotency-Key`）。README `[读过原文]`；autopilots `[读过原文]`
6. 横向对接：在评论里 @提及 agent 即交接；squad leader 读上下文后用 @提及分派成员，成员回帖再次触发 leader。squads `[读过原文]`
7. 人的入口：看板；可与 agent 直接聊天；squad 的 leader 是入口；Inbox 在 agent 需要决定时提醒。README `[读过原文]`；squads `[读过原文]`
8. 汇报：Inbox 通知；wakeup 无更新时可"silent check"（不发评论，只记时间线）。issue-wakeups `[读过原文]`
9. 监督：
   - 执行日志可回放每次工具调用与错误（`/docs/tasks`）。
   - 按 agent、按 issue 的用量/成本分析。
   - 自动重试（常规 run 默认最多 2 次）。
   - 手动重试保留原 agent。
   - Autopilot 近 7 天至少 50 次 run 且失败率 90% 时自动暂停。
   - wakeup 一小时触发超过 12 次，或链式触发三次时暂停。
   - 归档取消 runs。
   - tasks / autopilots / issue-wakeups 页 `[读过原文]`
10. 已知问题：官方列出失败原因表（`runtime_offline`、`provider_quota_limit`、`context_overflow`、`timeout`、`iteration_limit` 等）；README 自述"不适合"的场景；外部报道或用户抱怨：未找到。`https://multica.ai/docs/tasks` `[读过原文]`

---

## 7. Claude Code agent teams（teammates）

1. 基本单位：任务（共享 task list，状态 pending/in progress/completed，可有依赖）。`https://code.claude.com/docs/en/agent-teams.md` `[读过原文]`
2. 执行者寿命：
   - 实验特性，默认关闭，需 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`。
   - 一个会话只有一个 team，会话结束 team config 被删；`/resume` 不恢复 in-process teammates。
   - task list 在 `~/.claude/tasks/{team-name}/` 保留，信箱是 `~/.claude/teams/{team-name}/inboxes/{agent-name}.json`。
   - 同上 `[读过原文]`
3. 自有待办：
   - 共享 task list；完成一个任务后可自领下一个未分配、未阻塞的任务（文件锁防抢）。
   - 钩子 `TeammateIdle`、`TaskCreated`、`TaskCompleted`。
   - 同上 `[读过原文]`
4. 决定权：
   - 新 teammate 继承 lead 的权限模式，无法按 teammate 在 spawn 时单独设置；权限提示冒泡到 lead。
   - plan 模式下 teammate 先出方案，lead 批准（文档同时说：未改过 teammate 权限模式时，Claude Code 在请求到达后直接批准）。
   - 同上 `[读过原文]`
5. 输入直达：用户可直接与任一 teammate 对话（agent 面板或 split pane）。外部事件（消息、邮件、PR）直达 teammate：未找到。`https://code.claude.com/docs/en/agent-teams.md` `[读过原文]`
6. 横向对接：teammate 之间直接发消息（`SendMessage`，按名字）。同上 `[读过原文]`。teammate 之间发的消息不能替人批准权限（同页 "Messages between agents"）。
7. 人的入口：人面对 lead，也可进入任一 teammate；lead 固定、不可移交，无嵌套 team。同上 `[读过原文]`
8. 汇报：teammate 空闲/失败时自动通知 lead 并附最终答案或错误。同上 `[读过原文]`
9. 监督：lead 可发起 shutdown（teammate 可拒绝并说明理由）；`x` 键停止 teammate；hooks 可拦截任务创建/完成；`/usage` 看会话成本。同上 `[读过原文]`；`https://code.claude.com/docs/en/costs.md` `[读过原文]`
10. 已知问题：官方局限列表——任务状态可能滞后、teammate 遇错可能提前停止、shutdown 慢、`/resume` 不恢复；成本："Token costs scale linearly"，每个 teammate 独立 context；建议 3–5 个。agent-teams、costs 页 `[读过原文]`

---

## 8. Google Antigravity（官方 docs 称 subagents、`/swarm`、`/teamwork`、`/boost`）

"Agent Manager" 作为独立应用（Antigravity 2.0）的说法只见于社区 skill 和搜索摘要，官方 docs 本次读到的是 CLI `/agents` 面板与 App 里的 subagent panel。

1. 基本单位：围绕任务。`/swarm` 按文件/包/调查线并行拆分；`/teamwork` 按里程碑；subagent 为"focused side task"。`https://antigravity.google/docs/subagents` `[读过原文]`；`https://antigravity.google/docs/teamwork` `[读过原文]`
2. 执行者寿命：
   - subagent 三态：Running / Idle / Killed。
   - Idle 的 subagent 收到消息自动唤醒，保留之前上下文；Killed 不可复活，转录保留在 JSONL。
   - swarm 成员是 Active / Waiting / Killed，Waiting 不耗 token。
   - subagent 定义为 `.agents/agents/<name>.md` 或 `~/.gemini/config/agents/`（YAML frontmatter：`tools`、`model`、`commandExecutionPolicy` 等）。
   - 同上，加 `https://antigravity.google/docs/swarm` `[读过原文]`
3. 自有待办：
   - swarm：共享 message board，成员被 @提及才醒。
   - teamwork：用 request/project plan/progress 三份 artifact，Project Orchestrator 在里程碑间交给新继任者以防上下文退化；时长"Hours to days"。
   - 自有目标 / 跨会话常设待办：未找到。
   - 同上 `[读过原文]`
4. 决定权：
   - 子 agent 继承父的终端命令前缀、读写目录范围和沙箱设置，权限请求冒泡到主 UI。
   - `commandExecutionPolicy`（off/auto/eager/sandbox）。
   - teamwork 第一阶段访谈定"acceptance criteria"和 integrity mode（development/demo/benchmark），之后自主推进。
   - 同上 `[读过原文]`
5. 输入直达：可 `@worker` 直接给某 worker 发消息；外部事件触发：未找到。swarm `[读过原文]`
6. 横向对接：swarm 成员在 shared board 用 `@name` 通信，"Workers don't message each other privately"；一般 subagent 可按 ID 向 peer 发消息。swarm、subagents `[读过原文]`
7. 人的入口：swarm 的 coordinator 是主联系点；teamwork 由 Sentinel 汇报；也可直接进 worker 会话。swarm、teamwork `[读过原文]`
8. 汇报：teamwork 的 Sentinel "posts periodic progress updates"；swarm 的 `@monitor` 仅在全员沉默而未完成时发帖。同上 `[读过原文]`
9. 监督：
   - swarm 的 `@verifier` 读 diff、跑测试。
   - teamwork 的 Critic / Challenger / Auditor / Success Auditor 逐里程碑验证。
   - 可 Stop Subagent，worker 配额耗尽会暂停、不会自动恢复。
   - 同上 `[读过原文]`
10. 已知问题：官方记录"Known issue (tool validation)"——`tools` 写错会让 subagent 挂起。`https://antigravity.google/docs/subagents` `[读过原文]`。其余：未找到。

---

## 9. T3 Code / Herdr / Orca（各 5 行以内）

**T3 Code**（`pingdotgg/t3code`，MIT）
- 自称"open-source control plane for coding agents"，驱动本机已登录的 Claude Code、Codex 等，桌面/Web/手机共用一个 server。每个 thread 可用独立 worktree。`https://github.com/pingdotgg/t3code` README `[读过原文]`
- 第 1–4、9 维：以 thread 为单位，未找到常设角色、自有待办、事前授权的专门文档（docs 里有 permission modes 页，未读）。
- v0.1.11 发布说明含"issue tracking core with GitHub issues"。`https://github.com/pingdotgg/t3code/releases/tag/v0.1.11` `[仅搜索摘要]`

**Herdr**
- 终端里的 agent multiplexer：每个 agent 在真实终端 pane，状态（idle/working/blocked）上卷到 tab 和 workspace，可直接跳到需要关注的 pane。`https://herdr.chefgroep.nl/docs/agents/` `[读过原文]`
- agent 状态来源：hooks 或屏幕 manifest；blocked 判定刻意严格，未识别提示可能显示为 idle。同上 `[读过原文]`
- 可 `herdr agent rename`、`herdr agent attach`。同上 `[读过原文]`
- 脚本或另一个 agent 协调页（agent-automation）：未读。

**Orca**（`stablyai/orca`，MIT）
- 自称 ADE，跑一批并行 agent；有 "Orca Bots"：在 Slack、Linear、GitHub 里让 bot 修 bug，回来拿测试过的 PR，带 "Needs you" 提示。README `[读过原文]`
- "Orchestrate Agents"：一个 agent 拆活、在各自 workspace 起 worker agent、汇总结果；手机端被 agent 需要时推送。`https://github.com/stablyai/orca` README `[读过原文]`
- 授权、预算、常设角色：未找到（bots 的 Security 页未读）。

---

## 10. 补充对象

### 10.1 Notion Custom Agents（2026-02-24 发布）
1. 基本单位：常设的具名 agent（一个 agent 对应一块职责）。`https://www.notion.com/help/custom-agents` `[读过原文]`
2. 执行者寿命：发布后在后台持续运行；Memories 默认关闭，开启后以摘要加记忆笔记保存，并随 agent 的分享权限可见；owner 离开后 7 天无人认领则停止运行（Enterprise 可转移所有权）。`https://www.notion.com/help/custom-agents-sharing-and-permissions` `[读过原文]`
3. 自有待办：按触发器启动——定时（每日/每周等）、Notion 事件（评论、页面入库、属性变化、AI 会议记录完成）、Slack（频道消息、emoji 反应、@提及）。自有待办清单：未找到。custom-agents `[读过原文]`
4. 决定权：
   - 默认无任何访问权，在 "Tools and Access" 里逐页/逐库授予 Can view / comment / edit。
   - 可开关 web access。
   - agent 用自己的权限、不继承触发者权限，因此"may expose information the end user can't access directly"（官方语）。
   - 需要上报人的条件：未找到。
   - sharing-and-permissions `[读过原文]`
5. 输入直达：Slack 触发（频道、@提及）和 Notion 事件直达该 agent。custom-agents `[读过原文]`
6. 横向对接：可"hand off part of a job to other Custom Agents you give them access to"；一个 agent 读不到另一个的 Memories。custom-agents、sharing-and-permissions `[读过原文]`
7. 人的入口：人可在 Notion 中 @提及、聊天；agent 通过 Share 菜单像人一样被加入页面。sharing-and-permissions `[读过原文]`
8. 汇报：文档称可"posting reports"；静默规则：未找到。
9. 监督：
   - 活动日志、版本历史。
   - Enterprise：审计日志、Admin API、Content Admin Search。
   - 按 agent 设 credit limit；owner 可暂停任意 agent（含无权访问的）。
   - 可禁用触发器。
   - sharing-and-permissions `[读过原文]`
10. 已知问题：未找到失败案例；官方在 FAQ 与权限页给出数据暴露提示（见第 4 维）。

### 10.2 Factory（Missions→Workstreams；AI Engineer CODE 2026 演讲，2026-11-11）
来源是会议页对演讲的整理文章，非产品文档。
1. 基本单位：workstream（常设目标）；其前身 Mission 是长任务。`https://ai.engineer/code/2026/talks/luke-alvoeiro` `[读过原文]`
2. 执行者寿命：workstream 有"a goal, an identity, an environment, and memory"；身份可先挂在个人账号下，再迁到组织控制的 service account。同上 `[读过原文]`
3. 自有待办：orchestrator 向各所有权领域委派，收完成报告、阻塞或计划变更；可有周期性 intake（例：查两个 Slack 频道的 bug 报告并去重）。同上 `[读过原文]`
4. 决定权：自主等级逐级撤掉检查点——初级由人审 spec、PR 与合并，之后按证据放权；独立验证层（code/security review、QA、risk judge）读开发分支上的策略，"never from the PR"。同上 `[读过原文]`
5. 输入直达：signals（Sentry 告警、Slack 想法）进入同一管道；直达具体 agent 的方式：未找到。
6–8. 横向对接、人的入口、汇报：未找到（页面只称 orchestrator 收报告）。
9. 监督：risk judge；统计 "regret-free merge rate"（未被回滚或补丁的合并占比）。同上 `[读过原文]`
10. 已知问题：Mission 一例规模从约 60 个 feature 增长到 200 多个，token 与时长随之上升；上下文绑在个人身上。同上 `[读过原文]`

### 10.3 Gas City（`docs.gascity.com`，Gas Town 的后继平台）
1. 基本单位：任务/流程。公开概述把它定义为 "software factory"，用 formula 描述作业，orchestrator 在 agent 舰队上执行，beads 为可跨崩溃的工作单元。`https://docs.gascity.com/` `[读过原文]`
2–10：概述称 "no role is hardwired into the binary"，角色由 Pack 配置。其余维度（常设角色寿命、授权、输入、监督）：未找到（仅读了概述页，未读 Coming from Gas Town 等子页）。

### 10.4 看到但未细读
- Lindy、Viktor、Devin：只见于第三方榜单摘要，称它们"take work from Slack threads"。`https://reasonmachines.com/ai-employees/best-ai-employees` `[仅搜索摘要]`。无进一步事实。

---

## 汇总表

每格 ≤15 字；"未找到"指本次未读到。

| 对象 | 1 基本单位 | 2 执行者寿命/状态 | 3 自有待办/启动 | 4 决定权 | 5 输入直达 | 9 监督 |
|---|---|---|---|---|---|---|
| Edict | 任务+固定省部 | 角色常驻，记忆未找到 | 状态机自动派发 | allowAgents 权限矩阵 | 经太子/中书省 | 门下审核、心跳、成本 |
| Paperclip | org chart+任务 | 记录常驻，心跳唤醒 | 5 类触发，timer 默认关 | 审批、permission keys | 评论/指派唤醒 | 三级预算、审计、终止 |
| Gas Town | 任务+常设角色 | polecat 身份常驻会话临时 | Hook 置顶，GUPP | 升级协议，授权未找到 | 经 Mayor | Witness/Deacon、合并队列 |
| OpenClaw | agent 作用域+职责 | workspace+SQLite 常驻 | cron/webhook/standing orders | standing orders 四要素 | bindings 渠道直达 | run 历史、日志复查 |
| Hermes Kanban | 任务+具名 profile | profile 有记忆，worker 为进程 | 看板卡片，60s 派发 | 工具分级，block 上报 | 聊天内建卡并订阅 | 熔断、重试、事件记录 |
| Multica | 任务（issue） | 配置常驻，run 才执行 | 指派/定时/wakeup | Access 三档，done 归人 | webhook、聊天渠道 | 执行日志、成本、自动暂停 |
| Claude Code teams | 任务（共享列表） | 随会话，不可恢复 | 共享任务自领 | 继承 lead 权限模式 | 可直接对话，外部未找到 | hooks、shutdown、成本 |
| Antigravity | 任务/里程碑 | 三态，Idle 保留上下文 | 消息板唤醒，常设待办未找到 | 继承父权限，访谈定验收 | 可 @worker，外部未找到 | verifier、多级审计 |
| T3 Code | thread | 未找到 | 未找到 | permission modes 未读 | 未找到 | 未找到 |
| Herdr | 终端 pane | 真实终端常驻 | 未找到 | 未找到 | 未找到 | 状态上卷、可 attach |
| Orca | 工作区/bot 任务 | 未找到 | 未找到 | 未找到 | Slack/Linear/GitHub bot | diff 评审、Needs you |
| Notion Custom Agents | 常设具名 agent | 持续运行，记忆可选 | 定时、事件、Slack | 逐页授权，不继承触发者 | Slack/Notion 事件直达 | 日志、credit 上限、暂停 |
| Factory workstream | 常设目标 | 目标+身份+环境+记忆 | orchestrator 委派，intake | 自主等级逐级放权 | 信号流入管道 | risk judge，回滚率 |
| Gas City | 作业（formula） | 未找到 | 未找到 | 未找到 | 未找到 | 未找到 |

打不开的来源：`https://steve-yegge.medium.com/welcome-to-gas-town-4f25ee16dd04`（HTTP 403，Cloudflare）。
