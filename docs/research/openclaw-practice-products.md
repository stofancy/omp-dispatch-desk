# OpenClaw 落地实践：在它之上做的编排层和产品

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

- 有任务状态的对象，状态都存在自己的存储里（Workboard 插件 SQLite、Edict 的 JSON 文件加 CLI、builderz 的独立 SQLite、OpenCrew 的聊天 thread），写入者是 agent 经工具、CLI 或聊天上报，人在各自的 Web 面板或聊天里看。
- 最常见的问题：agent 干完了没调用收口工具，状态停在原地或被误重派（Workboard #197312、#118669；Edict #334）。
- 第二类是和 OpenClaw 升级不兼容：协议号写死（builderz #701）、`sessions_send` 回归（Edict #274）、插件库迁移失败（Workboard #194655）。
- 出站拦截全靠 `before_tool_call` / `message_sending`：审批等待最长 10 分钟，有的插件默认 fail-open，hook 本身出过“不触发”和“被覆盖”的 bug。
- 2026.9.7 官方移除 Tasks 账本和 TaskFlow：官方原因在 PR #156532、#159179 原文里找到（账本重复了各运行时已有的状态）；社区反应只找到 GitHub issue，未找到 Reddit/HN/Discord 上的讨论。

编号规则：`1a` 表示第 1 节第 a 条，教训对照表的“来源编号”指这些条目。已有 openclaw.md B 节的 KiloClaw、ClawPro、ArkClaw 等没有新事实，未补充；KiloClaw 架构页 https://kilo.ai/docs/kiloclaw/troubleshooting/architecture 打不开（跳转到 Kilo Code 首页）。

## 1. OpenClaw 官方 Workboard 插件
- 1a 补的缺口：官方自带的卡片看板（Workboard 在 Tasks 移除后保留）；文档称“只跟踪一个 Gateway 的本地工作，不替代 GitHub Issues、Linear、Jira”；随 OpenClaw 打包，默认关闭，`openclaw plugins enable workboard` 启用。`[读过原文]` https://docs.openclaw.ai/plugins/workboard
- 1b 存储和写入者：卡片存在插件自己的 SQLite（报错路径 `~/.openclaw/plugins/workboard/workboard.sqlite`）。卡片状态 `triage/backlog/todo/scheduled/ready/running/review/blocked/done`。agent 要创建、认领、完成卡片，需在 `tools.allow` 里放行 `workboard_*`；worker 运行时自动获得 `workboard_heartbeat/complete/block`。`[读过原文]` https://docs.openclaw.ai/plugins/workboard ；路径 `[读过原文]` https://github.com/openclaw/openclaw/issues/194655
- 1c 接入：插件注册的 agent 工具加 Gateway RPC `workboard.*`（读 `operator.read`，写 `operator.write`）；派发是 Gateway 本地的，由 OpenClaw 子 agent 会话执行，一次派发先升级依赖就绪的卡、阻塞过期认领、再认领一小批 ready 卡启动 worker。`[读过原文]` https://docs.openclaw.ai/plugins/workboard
- 1d 防串写：已认领的卡，别的 agent 不持认领令牌就不能改；令牌只在 `workboard_claim` 返回一次，其余读取都显示 `[redacted]`；恢复用 `workboard_promote/reassign/reclaim`。`[读过原文]` 同上
- 1e 验收：`workboard_proof` 是 worker 自报，文档写明“不是独立验证”；`workboard_verify` 记录检查者、`outcome`（confirmed/disputed/inconclusive）和 `checkedOwnWork`，但“完成不等待它们”，`disputed` 也不改变 `done`。`[读过原文]` 同上
- 1f 人看哪里：Control UI 的 Workboard 页；另有“Sessions board”，列由 Gateway 的运行状态、observer 健康度、PR 状态规则算出，可由 Board agent 改规则或手动钉住。`[读过原文]` 同上
- 1g 多步创建不回滚：创建关联卡、关联已有卡、拆解都是逐张保存，后一步失败时前面已存的保留，要人工检查。`[读过原文]` 同上
- 1h 问题：#197312（open）worker 以“意图文字”而不是工具调用结束，被记为 `succeeded`，卡进 `review`，无报告无证据，下游卡停住，提议“expected exit tool”契约和自动重试；`[读过原文]` https://github.com/openclaw/openclaw/issues/197312 。#118669（open）原生任务已终止而卡片、attempt、claim 仍是 `running`；`[读过原文]` https://github.com/openclaw/openclaw/issues/118669 。#141156（open）过期认领仍阻止非持有者的所有修改，一张已审完的卡被自己的过期认领锁死约 4 小时，另一用户 9 天内同样问题至少 9 次；`[读过原文]` https://github.com/openclaw/openclaw/issues/141156 。#149400（open）OpenAI 严格工具 schema 总会传 `proofId: ""`，`workboard_complete` 拒收，该模型的 worker 每次都以 `blocked` 结束；`[读过原文]` https://github.com/openclaw/openclaw/issues/149400 。#203351（open）verify 结论只记 artifact ID 不记版本，换版本后旧结论仍显示为有效；`[读过原文]` https://github.com/openclaw/openclaw/issues/203351 。#198370（open）外部插件后端不能读 `workboard.cards.list`；`[读过原文]` https://github.com/openclaw/openclaw/issues/198370 。#194655（open）更新后活动阶段的 Doctor 要求 workboard 库 schema 38 而实际是 0，更新以 `state-migrated-no-rollback` 结束、Gateway 停止，约 15 分钟后靠 `openclaw update repair` 恢复；`[读过原文]` https://github.com/openclaw/openclaw/issues/194655 。#176223、#171048 只看到标题（过期检测被诊断刷新扰乱；认领令牌脱敏导致 worker 无法自行释放）`[仅搜索摘要]` https://github.com/openclaw/openclaw/issues/176223

## 2. Edict（三省六部，cft0808/edict）
- 2a 补的缺口：在 OpenClaw 上加固定角色、状态机、看板和审计；MIT，17,117 star，最近推送 2026-09-28。`[读过原文]` https://github.com/cft0808/edict （star 数来自 GitHub API `[读过原文]` https://api.github.com/repos/cft0808/edict ）
- 2b 状态存放和写入者：任务数据是项目 `data/` 下的 JSON（issue 里出现 `tasks_source.json`），`install.sh` 把各 workspace 的 `data/`、`scripts/` 符号链接到项目目录；agent 通过 `scripts/kanban_update.py`（`create/state/flow/progress/done/stop/resume/cancel`）写，脚本内 `_VALID_TRANSITIONS` 校验状态跳转并写审计日志。`[读过原文]` https://raw.githubusercontent.com/cft0808/edict/main/README.md ；https://raw.githubusercontent.com/cft0808/edict/main/docs/task-dispatch-architecture.md
- 2c 接入 OpenClaw：`install.sh` 把各 agent 和 `allowAgents` 权限矩阵写进 `openclaw.json`、写 `SOUL.md`、设 `sessions.visibility all`；派发在后台线程里执行 `openclaw agent --agent {id} -m "{msg}" --deliver --timeout 300`，失败重试 2 次；即用 CLI 包一层，不是插件 hook。`[读过原文]` 同上
- 2d 人看哪里：React 看板加飞书、Telegram、Signal 等渠道回奏；看板可叫停、取消、恢复。`[读过原文]` https://raw.githubusercontent.com/cft0808/edict/main/README.md
- 2e 问题：#191（closed 2026-03-24）“六部派发闭环不稳定”：卡在中书省/尚书省，根因含 `assignee_org` 无稳定写入、`Assigned`/`Doing` 语义文档与实现不一致、中书省倾向直接做完不转发；一位用户贴出的 agent 自述称门下省三轮都只写“准奏”、尚书省无 diff 就写 Done（用户转述，未核实）；`[读过原文]` https://github.com/cft0808/edict/issues/191 。#334（open）最终回奏已发出但状态不进 `Done`，“太子巡检”按停滞 605 秒重派，已完成任务重新进入中书/门下/尚书；报告人要求“回奏加置 Done 加关调度器”做成一个原子操作；`[读过原文]` https://github.com/cft0808/edict/issues/334 。#235（closed）工作流状态已到 `Assigned/尚书省`，实际写进度的仍是中书省线程，维护者只补了文档；#236 的“按阶段隔离执行”只记为长期方向；`[读过原文]` https://github.com/cft0808/edict/issues/235 。#274（closed）OpenClaw 2026.4.5 的 `sessions_send` 报 sessionKey/label 互斥，评论称退回 3.28 可用，维护者标为 upstream；`[读过原文]` https://github.com/cft0808/edict/issues/274 。#260 `agentToAgent.allow` 写 `agent:zhongshu` 对 `agent:zhongshu:main` 不匹配，变通用 `["*"]`；`[读过原文]` https://github.com/cft0808/edict/issues/260 。#246 评论：各省 agent 不常驻，`sessions_send` 要求目标会话已活跃否则被判“不在线”，改用 `openclaw agent` 才能唤起（用户说法）。`[读过原文]` https://github.com/cft0808/edict/issues/246

## 3. builderz-labs/mission-control
- 3a 补的缺口：跨运行时（OpenClaw、Claude Code、Codex 等）的自托管控制面：任务、运行、花费、审批；MIT，6,516 star，最近推送 2026-11-23，`open_issues_count` 62（含 PR）。`[读过原文]` https://github.com/builderz-labs/mission-control ；数字 `[读过原文]` https://api.github.com/repos/builderz-labs/mission-control
- 3b 存储和写入者：SQLite（better-sqlite3，WAL）；任务流 inbox→assignment→execution→review→Aegis quality review→done，“Aegis 审核要有 approval 记录才能到 done”；REST 加 CLI；网关可选。`[读过原文]` https://raw.githubusercontent.com/builderz-labs/mission-control/main/README.md
- 3c 接入 OpenClaw：后端用 WebSocket 连 Gateway，握手请求 `operator.admin/write/read` 三个 scope；早期通过 `openclaw gateway call sessions_spawn` 派工，后改调网关的 agent 类 RPC（#645 评论写 `agent.spawn`，#666 评论写 `agent` 方法，两处写法不一致）；agent 轮询 `POST /api/agents/{id}/heartbeat` 取 `work_items`。`[读过原文]` https://github.com/builderz-labs/mission-control/issues/645 ；https://github.com/builderz-labs/mission-control/issues/666 ；https://github.com/builderz-labs/mission-control/issues/662
- 3d 审批和验收：Aegis 只看任务标题、描述和运行时提交的 resolution，输出 APPROVED/REJECTED，拒绝则带反馈重新入队；文字 resolution 与带测试/diff 的运行走同一条审核路径（#900，open）；执行审批和 per-agent allowlist 已有，声明式策略引擎（#802，open）、跨运行时的动作溯源（#901，open）未做。`[读过原文]` https://github.com/builderz-labs/mission-control/issues/900 ；https://github.com/builderz-labs/mission-control/issues/802 ；https://github.com/builderz-labs/mission-control/issues/901
- 3e 和 OpenClaw 升级不兼容：#701 握手协议号写死 3，Gateway 2026.5.18 要求 4，重连死循环；#645 新 Gateway 没有 `sessions_spawn`；#666 后端会话拿不到 `operator.admin`，维护者答复 scope 由网关决定；#671 `OPENCLAW_HOME` 语义不同，导致 30+ 条假的 state-integrity 警告；#997、#955（open）又报 `PROTOCOL_MISMATCH`（OpenClaw 2026.10.3 / ≥2026.6.11）。`[读过原文]` https://github.com/builderz-labs/mission-control/issues/701 ；https://github.com/builderz-labs/mission-control/issues/671 ；#997、#955 `[仅搜索摘要]` https://github.com/builderz-labs/mission-control/issues/997
- 3f 其他：#662（closed）heartbeat 对同一条 @提及 反复返回，服务端没有“已读”确认。`[读过原文]` https://github.com/builderz-labs/mission-control/issues/662

## 4. OpenCrew（AlexAnys/opencrew）
- 4a 补的缺口：把 OpenClaw 变成“CoS、CTO、Builder 加可选 KO、Ops”的团队；“频道=岗位，thread=任务”；MIT，498 star，最近推送 2026-04-05。`[读过原文]` https://github.com/AlexAnys/opencrew ；数字 `[读过原文]` https://api.github.com/repos/AlexAnys/opencrew
- 4b 状态：未找到独立的任务库；README 把任务定义为 thread，经验写进 Closeout（10–15 行结构化总结）和 KO 提炼的知识；自主等级 L0–L3 写在提示词里（L3：发布、交易、删除、对外发送须人确认）。`[读过原文]` https://raw.githubusercontent.com/AlexAnys/opencrew/main/README.md
- 4c 接入：OpenClaw 的 bindings 把频道路由到 agent；委派是“Slack 可见锚点消息加 `sessions_send`”两步；讨论模式给编排者单独建 Slack App。`[读过原文]` 同上
- 4d 自述的限制：“协作纪律（@mention 检查、轮次计数、NO_REPLY）依赖 Prompt 规则，非系统强制”；thread 内所有消息都送达所有 bot，input token 无法避免；`accounts.default` 漏写会让全体 agent 断连；Discord 讨论模式受 OpenClaw bug（#11199、#45300）阻塞，飞书因 bot 消息不投递给其他 bot 不可用。`[读过原文]` https://raw.githubusercontent.com/AlexAnys/opencrew/main/shared/A2A_PROTOCOL.md
- 4e 验收：自述“同一个 AI 既执行又自检时倾向于宽容自己，质检必须分离”，因此把 QA/Evaluator 设成独立 Slack App（自述，无评测数据）。`[读过原文]` https://raw.githubusercontent.com/AlexAnys/opencrew/main/README.md
- 4f issue（只读到标题）：#22（closed）A2A 流程导致 agent 自行重启 OpenClaw Gateway、任务中断；#30（open）“昨天 a2a 正常，今天跑不通”。`[读过原文]` https://github.com/AlexAnys/opencrew/issues

## 5. Held Drafts（openclaw-held-drafts，发件箱）
- 5a 补的缺口：OpenClaw 没有统一发件箱；该插件让每条外发先成为“待审草稿”；v0.1.0，2026-08-18 创建，0 star，构建于 OpenClaw 2026.7.1-2。`[读过原文]` https://clawhubcn.com/en/plugins/openclaw-held-drafts ；star `[读过原文]` https://api.github.com/repos/123Satyajeet123/openclaw-held-drafts
- 5b 接入：`before_tool_call` 拦截 `message` 的 send/reply/forward/broadcast、`sessions_send` 和配置里列出的其他工具，发出 OpenClaw 原生审批卡（Allow once / Always allow / Deny），拒绝和超时都按 fail closed 阻断。`[读过原文]` 同上
- 5c 状态：`~/.openclaw/held-drafts/ledger.jsonl`（只追加，含自动放行的）和 `trust.json`；信任粒度是 `agent|tool|channel|recipient`，只能由人的审批升级，模型不能升级；agent 侧工具 `held_drafts` 只能 list/show/trust/revoke。`[读过原文]` 同上
- 5d 人看哪里：Control UI 审批按钮或聊天里 `/approve <id>`。`[读过原文]` 同上
- 5e 自述的限制：审批等待被 Gateway 封顶 10 分钟；过期、取消或没有审批界面时草稿保持阻断，要等 agent 重发才有新卡；“能挂几小时再批准后发送的异步 outbox”只在路线图上；收件人解析只是尽力而为，完整参数始终在 ledger 里。`[读过原文]` 同上；封顶见 `timeoutMs` 默认 120000、上限 600000，超时或无审批路径即阻断 `[读过原文]` https://docs.openclaw.ai/plugins/plugin-permission-requests
- 5f issue：仓库 0 个。`[读过原文]` https://api.github.com/repos/123Satyajeet123/openclaw-held-drafts

## 6. ClawBands（SeyZ/clawbands，工具调用人工审批）
- 6a 补的缺口：容器隔离保护不了 agent 能访问的服务，所以在每次工具执行前要人点头；MIT，194 star，最近推送 2026-02-09。`[读过原文]` https://cdn.jsdelivr.net/npm/clawbands@1.0.0/README.md ；数字 `[读过原文]` https://api.github.com/repos/SeyZ/clawbands
- 6b 接入：`before_tool_call`；策略 ALLOW/ASK/DENY（默认读 ALLOW、写 ASK、删 DENY、其余 ASK）；决策写 JSON Lines 审计。`[读过原文]` 同上
- 6c 审批怎么到人：终端是交互提示；WhatsApp/Telegram 里 agent 向用户问 YES/NO，用户回复后由 agent 调用 `clawbands_respond({decision})` 工具，拦截器据此放行或拒绝待决条目。`[读过原文]` 同上
- 6d issue：仓库 open_issues=1，内容未读。`[读过原文]` https://api.github.com/repos/SeyZ/clawbands

## 7. @refix/proactivity-openclaw（refixai/proactivity，外发治理）
- 7a 补的缺口：主动 agent 的重复发送、失控循环、审计：外发幂等、每 tick 动作上限、持久目标、自设节奏；Apache-2.0，16 star。`[读过原文]` https://raw.githubusercontent.com/refixai/proactivity/main/README.md
- 7b 接入：注册工具 `goal`、`briefing`、`set_cadence` 和两个 hook：`message_sending`（所有外发文本，可改写或取消）、`before_tool_call`（只管 `governedTools` 里列的，默认空）。`[读过原文]` https://raw.githubusercontent.com/refixai/proactivity/main/integrations/openclaw/README.md
- 7c 状态：JSON 文件 `~/.openclaw/proactivity.json`；默认 `perTickCap=5`、`tickSeconds=60`、同一收件人 `recentContactThreshold=3` 后挂起。`[读过原文]` 同上
- 7d 自述的限制：workspace 插件不能调 `scheduleSessionTurn`（仅限内置插件），所以 `set_cadence` 要 shell 调 `openclaw cron add`；治理默认 fail-open（`failClosed` 默认 `false`）；tick 是时间桶不是回合。`[读过原文]` 同上
- 7e 非 OpenClaw 独有：同一库也提供 Hermes 插件。`[读过原文]` https://raw.githubusercontent.com/refixai/proactivity/main/README.md

## 8. AxonFlow（@axonflow/openclaw，策略、审批、审计）
- 8a 补的缺口：把策略检查外置到 AxonFlow 服务；插件是“薄客户端”，没有该平台可达时“没有可评估的对象”。`[读过原文]` https://registry.npmjs.org/@axonflow/openclaw （npm 页 readme）
- 8b 接入：`before_tool_call`（优先级 10，check_input）、`message_sending`（优先级 10，check_output，扫描 SSN、信用卡、API key 等 80+ 策略）；`after_tool_call`、`llm_input`、`llm_output` 只做审计，不阻断。`[读过原文]` 同上
- 8c 失败时的行为（readme 表）：网络类错误时，`before_tool_call` 对不在 `highRiskTools` 里的工具照常放行，只在每进程首次放行时警告“ran UNGOVERNED”；`message_sending` 默认取消；402 总是阻断。readme 自己写明：要让工具执行在其宕机时 fail-closed，需另配 OpenClaw 侧健康检查，“插件本身做不到”。`[读过原文]` 同上
- 8d 默认连托管的 Community SaaS，未绑定账号时受治理调用被本地阻断；readme 建议自托管。`[读过原文]` 同上

## 9. ClawMetry（vivekchand/clawmetry，审计和成本）
- 9a 补的缺口：openclaw.md A9 记录官方没有独立监控看板页；它读取 agent 已写出的会话文件和日志，不需要 SDK；本地 `localhost:8900`；OpenClaw、NemoClaw 等 4 个运行时免费，其余 28 个需付费伴生包；MIT，438 star，最近推送 2026-11-22。`[读过原文]` https://raw.githubusercontent.com/vivekchand/clawmetry/main/README.md ；数字 `[读过原文]` https://api.github.com/repos/vivekchand/clawmetry
- 9b 看什么：会话回放、按运行时/模型/会话/日的 token 和成本、循环和重复失败信号、预算上限与错误率告警（可发 Slack、Discord、PagerDuty、Telegram、邮件）。`[读过原文]` 同上
- 9c 审批：属 Pro（自述 $19/节点/月）；README 自己写明“观察一个动作不等于能阻止它”；`docs/APPROVALS.md` 描述的执行前阻断是给 Claude Code 装 `PreToolUse` hook（写入 `~/.claude/settings.json`），该页没有出现 OpenClaw 字样。`[读过原文]` 同上；https://raw.githubusercontent.com/vivekchand/clawmetry/main/docs/APPROVALS.md
- 9d 自述开销：门控工具调用的 hook 在预热后每次增加约 44 ms。`[读过原文]` README
- 9e issue：`open_issues_count` 67（含 PR），大量标题形如 `[field-failure] daemon: daemon_ingest_stalled / daemon_lock_refused`；#6615（closed 2026-11-14）仪表盘读 `$CWD/.clawmetry-fleet.db` 而守护进程写 `~/.clawmetry/fleet.db`，告警到不了横幅。`[读过原文]`（只读到标题）https://github.com/vivekchand/clawmetry/issues/6615

## 10. NVIDIA NemoClaw（企业封装，文档公开了支持边界）
- 10a 补的缺口：在 OpenShell 沙箱里跑 OpenClaw/Hermes 等；文档自己写“不是加固的多租户企业控制面”。`[读过原文]` https://docs.nvidia.com/nemoclaw/latest/user-guide/deepagents/reference/enterprise-readiness.md （该页在 deepagents 版本路径下，表格同时写到 OpenClaw 和 Hermes）
- 10b 人在哪里审批：默认拒绝所有未列出的出站网络，被拦请求出现在 `openshell term` 里由操作员批准；批准只在该沙箱实例内有效，销毁重建后回到基线。`[读过原文]` 同上
- 10c 文档列出的缺口：假定“每台主机一个可信操作员”，无操作员 RBAC、无多租户隔离（均“out of scope”）；无跨主机管理台；审计是 OpenClaw 每会话 JSONL，导出“按沙箱手工做”；不限制花费，要在模型提供方侧设；多 agent 是“每个沙箱名对应一种 agent”，声明式多 agent 清单是路线图（#2853）；在受管入口之外启动运行时则网络策略和推理鉴权不生效。`[读过原文]` 同上

## 11. 出站拦截类共同依赖的 OpenClaw 接口问题
- 11a #26422：`message_sending` 能注册、`hasHooks` 为真，但 Telegram/Webchat/WhatsApp 回复和 message 工具发送都不经 `deliverOutboundPayloads`，hook 从不触发；报告版本 2026.2.23，2026-04-25 关闭（关闭原因未读到）。`[读过原文]` https://github.com/openclaw/openclaw/issues/26422
- 11b PR #54241（2026-03-25 合并）：hook 结果按 `??` 合并，低优先级的显式 `false` 可以清掉高优先级的 `block/cancel`；改为 `block:true/cancel:true` 终止后不再运行后面的 handler。`[读过原文]` https://github.com/openclaw/openclaw/pull/54241
- 11c #203404（open，2026-11-22）：Codex app-server harness 上，插件改写 `message` 工具参数会被 PreToolUse 中继拒绝（“OpenClaw tool policy rewrote Codex app-server approval params; refusing original request”），消息没有发出；同样改写在内置 Anthropic harness 可用；前身 #144608 因无人活动被关，修复 #144614 未合并。`[读过原文]` https://github.com/openclaw/openclaw/issues/203404
- 11d #49342（closed 2026-04-25）：提出人称在多 agent 组织里“护栏只能靠提示词，可被绕过”，要基础设施级拦截；维护者以“已有 plugin hook/middleware API”关闭。`[读过原文]` https://github.com/openclaw/openclaw/issues/49342
- 11e 补充 openclaw.md B 节 agent-board：README 写 agent 靠 `HEARTBEAT.md` 里 `curl`/MCP 轮询看板，或看板向 `OPENCLAW_HOOK_URL`（默认 `http://localhost:18789/hooks/agent`）发带 bearer token 的 webhook 唤醒，未设 token 则通知关闭；34 star，最近推送 2026-02-05；`gh issue list` 返回空。`[读过原文]` https://raw.githubusercontent.com/quentintou/agent-board/main/README.md

## 12. 官方移除 Tasks 账本和 TaskFlow：原因和反应
- 12a 时间线：2026-09-23 开 draft PR #156532（“explore removing Tasks and TaskFlow”，roboclaw-bot 创建、steipete 经手）；09-25 拆成分批 PR（#158217 全局 Tasks 页、#158221、#158222 Cron 历史读取、#158225 TaskFlow Webhooks 插件）；09-27 #159179 合并为 `6652f7e`，300 个文件，+30,275 −182,793 行；2026.9.7（2026-09-30 发布）的发布说明收录。`[读过原文]` https://github.com/openclaw/openclaw/pull/156532 ；https://github.com/openclaw/openclaw/pull/159179 ；https://github.com/openclaw/openclaw/commit/6652f7eac8d96ccc50b0da648cbbd8b556fcfb7b ；https://github.com/openclaw/openclaw/releases/tag/v2026.9.7
- 12b 官方原因（原文）：#156532 “Explore removing the generalized Tasks/TaskFlow layer instead of maintaining a second execution and lifecycle ledger alongside Cron, subagents, ACP, media generation, and sessions.”；#159179 “The Tasks ledger duplicated execution and completion state already owned elsewhere. The cut moves each retained decision to that owner, then removes the old tools, registrations, events, wrappers, UI, tests and documentation together.”；#158225 “Webhooks depended entirely on TaskFlow and can retire …”。`[读过原文]` https://github.com/openclaw/openclaw/pull/159179 ；https://github.com/openclaw/openclaw/pull/158225
- 12c 发布说明原文：“Tasks and TaskFlow panels, commands, and APIs are removed. Use subagent controls, ACP sessions, background processes, Cron history, or Lobster pipelines for their respective work. … TaskFlow Webhooks have no equivalent HTTP replacement.” 升级后须 `openclaw doctor --fix`；“Existing Task and Flow records are preserved, but some Codex assignments need manual migration”。`[读过原文]` https://raw.githubusercontent.com/openclaw/openclaw/main/CHANGELOG/2026.9.7.md
- 12d 维护者对兼容性的说明：steipete 在 #159179 评论“The immediate removal of the Task-specific SDK subpath is intentional … rather than providing a transition facade around the retired ledger … This is the maintainer scope decision for the requested full retirement.”；#156532 评论称 Peter 要求数据库 schema 不变并“接受退役功能数据丢失”，“没有自动工作流转换”；旧 `task_runs`、`flow_runs` 表和行保留但无人读取，只有 Cron 继续用 `runtime='cron'` 的行；Doctor 只导入能证明归属的 Codex 原生任务，归属不明的留原样并警告。`[读过原文]` https://api.github.com/repos/openclaw/openclaw/issues/comments/5852044118 ；https://github.com/openclaw/openclaw/pull/156532 ；https://docs.openclaw.ai/plugins/sdk-migration/removed-surfaces
- 12e 官方自己写出的未了事项：#156532 正文“Known merge blocker：尚未到达请求方完成受理的初始 Codex 原生子任务，没有替代‘冷启动/跨父会话恢复’的持久路径，Gateway 重启可能丢失完成义务”；#159179 正文“剩余的原生完成见证和 9.4 回滚见证明确未证明”；ClawSweeper 机器人评审还提出“请求方撤销后的最终发送”缺少真实传输层证据。`[读过原文]` https://github.com/openclaw/openclaw/pull/156532 ；https://github.com/openclaw/openclaw/pull/159179
- 12f 移除前账本自身的问题（官方没有把它们列为原因，仅同期记录）：#118669 原生任务已终止而 Workboard 卡仍 running（“两个原生状态所有者不一致”）；#155163（2026.9.5）任务记录被保留期清掉后，投递指针无法清除，每轮对话都被重新注入 24–30 天；社区帖 8 月 Discord 摘编：任务和 TaskFlow 在 `running` 近 8 天，官方支持称“stale ledger state”。`[读过原文]` https://github.com/openclaw/openclaw/issues/118669 ；https://github.com/openclaw/openclaw/issues/155163 ；https://community.openclaw.ai/t/a-failed-agent-run-leaves-a-task-timer-stuck-for-days/45
- 12g 社区反应（GitHub）：#164882（2026.9.8，closed）“Tasks 页消失，找不到取消运行中自动化的入口”，ClawSweeper 答复“缺失是有意的”，提出人回应要的是“取消当前运行而不改计划”，转成 #164910（2026-11-03 关闭，原因未读到）；`[读过原文]` https://github.com/openclaw/openclaw/issues/164882 ；https://github.com/openclaw/openclaw/issues/164910 。#199791（open，2026-11-15）要求给“跨多次根 agent 运行的已接受工作”定义受支持的生命周期契约，正文承认“账本因重复各组件状态而被移除，本请求不要求恢复”，被机器人归入“想法存档”；`[读过原文]` https://github.com/openclaw/openclaw/issues/199791 。#193395（open）要求子 agent 列表提供稳定的逻辑任务 ID 和完成事实，称“原生规范任务列表也许是对的 API，请指出等价契约”；`[读过原文]` https://github.com/openclaw/openclaw/issues/193395 。#171266（closed，并入 #169861）已退役的 `webhooks` 插件留下的待迁移记录永远清不掉，`doctor --fix` 无效；`[读过原文]` https://github.com/openclaw/openclaw/issues/171266
- 12h 第三方说法：Steve Kinney 课程称移除版本 2026.9.7，理由“账本重复各运行时已有的状态”（与官方原文一致），另写“仍缺少跨运行时、带版本的持久流程；Lobster 的保存状态是磁盘文件，不是共享账本”（课程作者的判断，官方原文未见）。`[二手转述]` https://raw.githubusercontent.com/stevekinney/stevekinney.net/refs/heads/main/courses/openclaw/choosing-an-orchestration-tool.md
- 12i Reddit、Hacker News、Discord 上对移除的讨论：未找到（搜索中只返回上述 GitHub、课程和聚合站摘要）。

## 13. 教训（带来源编号）
1. worker 没调收口工具就结束时，被记成功（1h #197312）或停在 running（1h #118669）；Workboard 有 `workboard_protocol_violation`（自动 worker 未收口时阻塞卡片），“expected exit tool 契约加自动重试”仅是 open 提议（1h）。
2. Edict 里“回奏用户”和“状态置 Done”是两条独立命令，漏掉后者，停滞巡检会重派已完成的任务（2e #334，open）。
3. 工作流状态和实际执行归属会分叉；Edict 只补了文档，按阶段隔离执行记为长期方向（2e #235、#236）。
4. 同一份执行状态存在两处会不一致（Tasks 说终止、Workboard 说 running，1h #118669）；官方删账本的理由正是它重复了各运行时已有状态（12b、12f）。
5. OpenCrew 的协作纪律“依赖 Prompt 规则，非系统强制”（4d）；builderz 的文字 resolution 与带测试产物的运行走同一条审核路径（3d）。
6. Workboard 的 proof 是 worker 自报；`workboard_verify` 只记录，不阻塞完成，且 artifact 换版本后旧结论仍显示有效（1e，1h #203351）。
7. 编排层与 OpenClaw 版本耦合：握手协议号写死 3（3e #701）、`sessions_spawn` 被移除（3e #645）、`sessions_send` 回归使用户退回 3.28（2e #274）、更新后插件库迁移未跑完而 Gateway 停止（1h #194655）。
8. 认领令牌的过期没有恢复路径时，非持有者不能改卡：一张卡被锁约 4 小时，另一用户 9 天内遇到至少 9 次（1h #141156）。
9. 审批等待上限 10 分钟，超时或无审批界面即阻断；异步“挂几小时再批”在 Held Drafts 路线图上（5e）。
10. 守卫自身出过问题：`message_sending` 不触发（11a）、显式 `false` 清掉 deny（11b）、改写参数被拒（11c）；AxonFlow 网络错误时部分工具照常放行，refix 默认 fail-open（8c，7d）。
11. ClawBands 的聊天审批答复由 agent 调用 `clawbands_respond` 转交（6c）；Held Drafts 规定信任只能由人的审批升级，模型不能（5c）。
12. refix 对外发做幂等键、每 tick 动作上限、同一收件人频率上限（7a–7c）。
13. ClawMetry 自己写“观察一个动作不等于能阻止它”，审批属 Pro（9c）；NemoClaw 不限制花费，审计导出手工（10c）。
14. NemoClaw 文档把 RBAC、多租户列为 out of scope，跨主机管理为手工（10c）；Workboard 文档限定“一个 Gateway 的本地工作”（1a）。
15. 官方删账本后，用户很快要求“取消当前运行而不改计划”（12g #164910）、“稳定的逻辑任务 ID”（#193395）、“跨根运行的生命周期契约”（#199791）；机器人答复是各运行时自管或暂存想法。

## 教训对照表

| 教训（20 字以内） | 他们的处理办法（25 字以内） | 对应八项需求的第几项 | 来源编号 |
|---|---|---|---|
| worker 不收口就假成功 | 提议 expected-exit 契约加重试 | 6 | 1h |
| 回奏与置完成要原子 | 提议统一 finalize 操作 | 1、6 | 2e |
| 流程状态不等于执行归属 | 只补文档，隔离模式记长期 | 1 | 2e |
| 状态存两处必然不一致 | 官方删掉重复的账本 | 6 | 12b、12f |
| 提示词纪律不是强制 | 作者自述，未加程序校验 | 5 | 4d |
| 自报 proof 不是验收 | verify 只记录且不阻塞完成 | 5 | 1e、3d |
| 编排层绑死 OpenClaw 版本 | 退回旧版或跟着改协议号 | 7 | 3e、2e |
| 认领锁要能过期恢复 | reclaim 工具，仍有死锁报告 | 6 | 1h |
| 审批等待有 10 分钟上限 | 超时阻断，异步发件箱列路线图 | 4 | 5e |
| 守卫自身会失效或放行 | 修 hook 合并；部分插件默认放行 | 4 | 11a、11b、8c |
| 批准答复是否经过模型 | Held Drafts 禁止模型升级信任 | 4 | 5c、6c |
| 外发要幂等和限频 | 幂等键加每 tick 上限 | 4 | 7a、7c |
| 观察不等于拦截 | 审批功能单列为付费版 | 4、6 | 9c、10c |
| 官方只保证单人单机 | 其余留给操作员手工 | 7、8 | 10c |
| 删账本后缺口被追问 | 机器人答复：各运行时自管 | 6 | 12g |
