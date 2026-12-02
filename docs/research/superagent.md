# DeepSeek Super-agent 调研

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

**要点**
- 文章是单一常驻 Router Session 加多个 Worker Session；原型把它们实现为 main Session（orchestrator）加每个 Ticket 一个 Executor Session（worker），围绕 Ticket 组织。
- 两处都没有“常设角色/长期负责某领域的 agent”这个概念，也没有原文明确否定它。
- 文章没有给“注意力”下定义，也没有度量方法；评估实验（7.1、7.2）测的是调度延迟和 token，不是注意力。
- 推测执行和 Watchdog 在文章里有设计，A2A 只在 8.3 作为开放问题出现。三者在原型中均未找到实现。
- 授权在原型里由 Policy、Mandate、accept mode（off/observe/auto）和 Subscription 表达。文章只有两阶段过滤和订阅，没有这些名词。

证据等级：本报告所有来源均为本次直接读取的原文，标 `[读过原文]`。X 原文打不开，见 §0。原型指 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 仓库（提交 `2f45f7c`），下文简写 `PROTO`。`PROTO/docs/007-architecture.md` 未通读，只对全仓库做过关键词搜索。

## 0. 来源状态
- 译文 `https://offloop.org/learn/exploring-deepseek-super-agent-design`（取 `/index.md` 版本）：读到全文，含第 1–9 节。`[读过原文]`
- 译文页标注 “Updated November 13, 2026”，作者 DeepSeek Harness Team，Yujia Qiao 实现并撰写。`[读过原文]` 来源：同上
- X 原文 `https://x.com/DeepSeekHarness/article/2116857257245987236`：打不开，返回 “X blocks automated access”。
- 译文称部分设计已实现在 dsh-superagent-prototype，该插件“只是原型，不是 DeepSeek 官方产品”。`[读过原文]` 来源：译文第 9 节
- 译文图片内容（实验图表的具体柱状数据）未读取，只用正文数字。

---

## A. 文章的设计

### 1. 基本单位
- 文章认为主流 agent 以 Session 为基本工作单位，不同 Session 互相独立。`[读过原文]` 来源：译文第 1 节
- 文章主张打破“agent 与单个手动发起 Session 的绑定”，称这种形态为 Super-agent。`[读过原文]` 来源：译文第 1 节
- 文章称 Session 应是系统实现细节，不是用户的认知负担。`[读过原文]` 来源：译文第 2 节
- 任务/工单怎样呈现给用户，文章列为未解决的产品问题。`[读过原文]` 来源：译文第 2、8.2 节
- 文章在 Worker 层按“一个任务”分配执行者；在 Router 层按 Thread（同一 PR、IM 话题、邮件会话的事件流）归属事件。`[读过原文]` 来源：译文第 2.2、3.2 节
- 文章未使用“常设职位/角色”作为组织单位。（见问题 5）

### 2. 执行者寿命和身份
- Router：一个常驻（persistent）LLM Session，是全局序列点、协调点和记忆。`[读过原文]` 来源：译文第 2.1 节
- Worker：每个 Worker 与其他 Worker 上下文隔离，有完整执行工具，专注一个任务；由 Router 从 Thread 的初始事件创建。`[读过原文]` 来源：译文第 2.2、3.2 节
- Worker 的存续时长文章没有明说；原文只说 Worker “专注一个任务”，且 Router 用 Chain of Recall 找回旧任务的 Worker Session。`[读过原文]` 来源：译文第 2.2、3.3 节
- Worker 内部可以创建 Subagent，或自己是 Agent Team，对 Router 透明。`[读过原文]` 来源：译文第 2.2 节
- 状态存放：Agent Loop 的算力放在云端无状态弹性容器里，Session 等持久状态存数据库；执行环境留在原处，设备端轻量 daemon 不存会话状态，只执行命令并返回结果。`[读过原文]` 来源：译文第 5.1、5.2 节
- 文章说“跨月以上运行时长期记忆成为主要瓶颈”，未给出长期记忆方案。`[读过原文]` 来源：译文第 8.1 节

### 3. 自有待办与启动方式
- 文章没有描述 Worker 或 Router 自己维护待办清单。未找到。
- 驱动来源：环境事件（群消息、邮件、日历提醒、代码评审评论、CI 结果）称为 Triggers；agent 不再只靠人在 Session 里逐条输入的 prompt。`[读过原文]` 来源：译文第 3 节
- Router 一轮推理期间到达的 Trigger 会累积，下一轮合并注入。`[读过原文]` 来源：译文第 2.1 节
- Watchdog Session 由定时消息驱动。`[读过原文]` 来源：译文第 6 节
- 推测执行：由环境信号在后台提前动手，不等人指令。`[读过原文]` 来源：译文第 3.4 节
- 文章称“不需要介入时保持安静”，并称 agent 即使没人 @ 也会主动提交修复 PR。`[读过原文]` 来源：译文第 1 节

### 4. 决定权
- 事前授权形式：程序化策略（Fast Path）按事件来源、群范围、用户或 bot 白名单做准入，可配置为“只响应明确请求”“作为候选事件考虑”“直接忽略”。`[读过原文]` 来源：译文第 3.1 节
- 语义策略（Slow Path）：候选事件交给 LLM，按 prompt 里写的策略和上下文判断是否行动；人可以用 prompt 开关或增加策略。`[读过原文]` 来源：译文第 3.1 节
- 推测执行的实例：内部群配置了“silently reproduce and fix”策略。`[读过原文]` 来源：译文第 3.4 节
- 必须上报的情形：IM 渠道只在“需要决策或验收结果”时通知；还有一条硬规则“每条回复不超过 100 个词”。`[读过原文]` 来源：译文第 4.2 节
- 文章没有给出授权范围的分级、等级或审批项的形式。未找到。
- 文章没有提 Mandate、accept mode。未找到。

### 5. 输入直达
- 全局 Router 只负责启动新任务和跨任务协调；归属确定后，代码把同一 Thread 的后续事件直接送给对应 Worker，不再经过 Router。`[读过原文]` 来源：译文第 3.2 节
- 未被订阅的 Thread 事件走 Slow Path：Router 仍能观察所有事件，只评估并分配尚未订阅的新事件。`[读过原文]` 来源：译文第 3.2 节
- 事件源端先做两阶段过滤，噪声在调用大模型前就被去掉。`[读过原文]` 来源：译文第 3.1 节
- 对话式输入：用户直接在 IM、GitHub 评论等熟悉界面里和 agent 交互。`[读过原文]` 来源：译文第 1 节

### 6. 横向对接
- Worker 之间一般不直接通信。`[读过原文]` 来源：译文第 2.2 节
- 间接感知：订阅关系是多对多，同一 Thread 的新事件会送给所有订阅者，让它们互相了解动作并自行解决冲突，不需要点对点通信。`[读过原文]` 来源：译文第 3.2 节
- 跨任务的少量协调由 Router 转述。`[读过原文]` 来源：译文第 2.2 节
- 文章把“何时引入同层 Worker 直接通信、用何种协作拓扑”列为待测问题。`[读过原文]` 来源：译文第 8.1 节
- 文章也把“不让 Worker 直接通信”列为当前的简化之一（“no direct communication between Workers”）。`[读过原文]` 来源：译文第 8.1 节

### 7. 人的入口
- 用户“始终和同一个 Super-agent 交互”；文章称这让用户感觉始终只有一个 agent。`[读过原文]` 来源：译文第 1、2 节
- Worker 不直接面对人；它的推理和工具调用不发往外部渠道，状态上报给 Router，由 Router 代为回复。`[读过原文]` 来源：译文第 2.2 节
- Router 是人的入口；文章称 Router 可以用较轻的模型。`[读过原文]` 来源：译文第 2.1 节
- 文章没有说明人能否直接找某个 Worker。未找到。
- 文章举例：个人助理场景下，同一个聊天页里谈多个话题，底层可以给每个话题分配一个 Worker。`[读过原文]` 来源：译文第 2.2 节

### 8. 汇报
- Worker 向 Router 上报关键结论，Router 回复用户并更新全局记忆。`[读过原文]` 来源：译文第 2.2、3.2 节
- IM 渠道：轻量、少打扰，只在需要决策或验收时通知，直接提问、给简短结论。`[读过原文]` 来源：译文第 4.2 节
- GitHub、邮件、文档等异步渠道：结构化交付，信息密度高，如 PR 里写完整的问题、改动和验证结果。`[读过原文]` 来源：译文第 4.2 节
- 推测执行：只在确认问题并找到简单修复后才交付，否则全程静默。`[读过原文]` 来源：译文第 3.4 节
- 文章未提定期汇报。未找到。

### 9. 监督
- Watchdog：见问题 3。
- 文章没有提独立验收、审计记录、预算或用量限制，也没有提停用或替换 Worker 的手段。未找到。
- 文章承认安全与隐私未解决：云端 Agent Loop 若被入侵或 prompt injection，所有已连接设备可能被接管；设备端凭证可能进入模型上下文。`[读过原文]` 来源：译文第 8.4 节

### 10. 已知问题（文章自述）
- 实验用合成负载和简化环境，结果只算初步参考点。`[读过原文]` 来源：译文第 7 节开头
- 单个 Session 加 Subagent 的基线，在中性 prompt 下 5 次运行中模型一次也没调用 Subagent，p95 达 29.5 分钟。`[读过原文]` 来源：译文第 7.1 节
- Super-agent 比单 Session 多用 cache-read tokens，文章称这是用额外 token 换更短、更稳定的完成时间。`[读过原文]` 来源：译文第 7.1 节
- 去掉直接投递后，Router 决策数约增加 30%，cache-read tokens 从 23.23M 升到 31.77M（约 +37%）。`[读过原文]` 来源：译文第 7.1 节
- Router 若细分分片，会降低跨分片的记忆与上下文连续性；在全局记忆问题解决前，这个取舍一直存在。`[读过原文]` 来源：译文第 2.1 节
- 异步 `start()`/`stop()` 机制已在 DeepSeek Harness 实现，但默认未启用。`[读过原文]` 来源：译文第 4.1 节
- 开放问题：Router 何时分片、Worker 是否直连、长期记忆、上下文边界与 A2A、安全。`[读过原文]` 来源：译文第 8 节

---

## B. 原型的实现

### 1. 基本单位
- 核心流程：Source 产生 Trigger → Thread → Eval → Ticket（带 Mandate）→ Assignment 交给 Executor → 结果经 Channel 回到 Source。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- Ticket 定义为“一个获授权的工作单元”，只有 Eval 能创建。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- 原型自述“只有领域概念，业务需求变成属性或 prompt，不新增概念”。`[读过原文]` 来源：`PROTO/docs/000-philosophy.md`
- 组织单位是 Ticket，不是常设职位。

### 2. 执行者寿命和身份
- 每个 Ticket 一个 Executor Session，名为 `worker-<ticket id>`，并有一个以 Ticket 简名命名的目录，默认在 `<stateDir>/work` 下。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 一个 Ticket 随时间可以有多个 Assignment（绑定到一个 Executor 实例）；重试会在同一 Session、目录、分支和 PR 上结束旧 Assignment 并开新的。`[读过原文]` 来源：`PROTO/docs/001-domain.md`、`PROTO/docs/003-execution.md`
- Ticket 结束后可被人的消息恢复，Session 和目录跨重启保留。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 状态存放：Session、目录、Subscription、待投递消息、已读记录都跨重启存在。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- main Session 是“评估 Trigger、接单派工并回复的 DSH Session”，代码中叫 `orchestrator`；Executor Session 在代码中叫 `worker`。`[读过原文]` 来源：`PROTO/docs/001-domain.md` 术语表
- main Session 的 prompt 设定为“assess and route requests”，不做技术决策。`[读过原文]` 来源：`PROTO/prompts/orchestrator.md`、`PROTO/docs/004-prompts.md`
- worker 的 prompt 设定为“拥有 ticket 目录里的技术工作”，任务做完用 `orchestrator_report` 收尾。`[读过原文]` 来源：`PROTO/prompts/worker.md`
- 每个 Executor 在运维者的 OS 用户下无需审批执行命令。`[读过原文]` 来源：`PROTO/docs/003-execution.md`

### 3. 自有待办与启动方式
- Executor 没有跨 Ticket 的待办清单；它的工作来自 Assignment 和 Input（扇出的 Trigger、Policy 变更、恢复和文本）。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- 启动来源：明确请求（人在允许名单内并点名 agent）；订阅线程里的后续消息；规则允许的主动工作。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 原型禁止 main Session 等待：`sleep`、超过 30 秒的 shell 超时、超过 5 秒的 job 等待均被拒绝。`[读过原文]` 来源：`PROTO/docs/004-prompts.md`
- Ticket 的阶段由“在等什么”决定：`person / delivery`、`person / answer`、`person / review`、`person / blocked, failed`、`working / queued`、`idle`、`working`。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- `idle` 的 Ticket 可被订阅线程上的新 Trigger 继续。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 原型没有“定时触发”或“自己的目标”。关键词 `schedule`/`cron` 未专门搜索；已读文档里没有。未找到。

### 4. 决定权
- 事前授权形式：Policy（带版本的评估规则、各 Source 的允许名单与准入表、bot 名单、accept mode）。`[读过原文]` 来源：`PROTO/docs/001-domain.md`、`PROTO/docs/002-authorization.md`
- 授权由宿主强制执行：“The host enforces allowed lists, rules and Mandates.” 消息、评论和引用文档只是决策输入，不能改权限。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 强度分三类：explicit（名单内的人点名 agent，或在已有 Ticket 的线程跟进）、inferred、not admitted。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 必须上报给人：Executor 通过结构化 `human_action` 提问；一次一个具体问题；阻塞、失败或需设计决策时停下。`[读过原文]` 来源：`PROTO/docs/004-prompts.md`、`PROTO/docs/000-philosophy.md`
- 合并 PR：宿主没有合并专用决策逻辑，由“Delivery requirements”prompt 控制；默认 Executor 不以 agent 账号启用 auto-merge，需另指定账号的 CLI；默认指令只在 PR 为该 Ticket 开、已就绪、所需批准覆盖 head commit、增删行合计少于 200 行时允许 auto-merge。`[读过原文]` 来源：`PROTO/docs/003-execution.md`、`PROTO/docs/004-prompts.md`
- 原文称这些指令“约束 agent，不是 GitHub 的合并规则”，并建议用分支保护强制批准。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 执行层权限边界：原文称 wrapper 和目录“establish defaults, not a security boundary”，worker 仍可按绝对路径运行程序。`[读过原文]` 来源：`PROTO/docs/003-execution.md`

### 5. 输入直达
- Subscription：匹配的 Trigger 扇出给每个存活的订阅 Ticket，不检查发送者；人的消息经此到达 Ticket 时不经过 Eval。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- 订阅线程里 bot 和 CI 消息也作为上下文送达，但不授予新权限。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- Worker 对线程里的人的跟进有“所有权”，决定怎么办；超出范围时一次性退回，之后经新 Eval 路由。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- main Session 在 Executor 持有消息期间只能“停止”，不能 accept、attach、ignore 或 requeue。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- CI 和评审反馈直接送 worker，不经 main Session。`[读过原文]` 来源：`PROTO/prompts/dispatch.md`

### 6. 横向对接
- Executor 之间没有点对点通信；协调靠共同订阅同一 Thread 和 main Session 转述。`[读过原文]` 来源：`PROTO/docs/004-prompts.md`
- main Session 可以把另一 Ticket 的事实写成不超过 100 词的 note 转给某 Executor；原文称 Subscription 和 note 都不授予权限。`[读过原文]` 来源：`PROTO/docs/004-prompts.md`
- Executor 可以订阅相关 Thread 仅作上下文：消息送达但不给所有权、不恢复已结束的 Ticket。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- Executor 找到别人的分支或 PR 已含相同改动时，关闭自己的 PR，用一句话指向对方（对“人”的分支）。`[读过原文]` 来源：`PROTO/docs/004-prompts.md`

### 7. 人的入口
- 人面对：IM/GitHub 上的 agent 账号、DSH Web 侧边栏的 Superagent 面板，以及可直接在 Executor Session 里写话。`[读过原文]` 来源：`PROTO/docs/005-panel.md`、`PROTO/docs/003-execution.md`
- 面板顺序回答三个问题：现在有没有需要我处理的、系统是否健康并在做对的事、一件工作从 Trigger 经 Eval 到 Ticket 的历史。`[读过原文]` 来源：`PROTO/docs/005-panel.md`
- 面板标签页：Overview、Source、Trigger、Eval、Execution、Settings。`[读过原文]` 来源：`PROTO/docs/005-panel.md`
- 总管角色：main Session（orchestrator）。
- 人可以直接在 Executor Session 里工作，原文称“a person working directly in the Session”不被锁定工具。`[读过原文]` 来源：`PROTO/docs/001-domain.md`（Rejected concepts）、`PROTO/docs/003-execution.md`
- 原型的 “Attention”（待人工决定）指 Ticket 上等待人回答的问题，不是度量。`[读过原文]` 来源：`PROTO/docs/001-domain.md` 术语表

### 8. 汇报
- 哲学文档：只在需要人行动或人可使用结果时说话；开始时确认一次并说明将做什么；干活时静默；结果就绪、需要决定、无法完成时再说；消息要短，发回提出请求的会话。`[读过原文]` 来源：`PROTO/docs/000-philosophy.md`
- 聊天消息默认一句，硬上限 100 词。`[读过原文]` 来源：`PROTO/docs/004-prompts.md`
- 未完成的 draft PR，仅在有具体人工动作或确定无法完成时才发 IM 交接；不会仅因 PR 存在就宣布。`[读过原文]` 来源：`PROTO/prompts/dispatch.md`
- PR 合并/关闭时，宿主向该 Ticket 的 IM 线程排队发一条简短通知；GitHub 上不重复发。`[读过原文]` 来源：`PROTO/prompts/dispatch.md`、`PROTO/docs/003-execution.md`
- 面板“默认安静”：健康状态不占空间，问题必须可操作。`[读过原文]` 来源：`PROTO/docs/005-panel.md`
- 定期汇报：未找到。

### 9. 监督
- 记录：每个 Trigger 有 Disposition（被过滤、评估或扇出的去向）；Thread 保存 Decision 历史；Mandate 记录 Policy 版本。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- observe 模式：正面评估记为 “would accept” 的 ignore，不接单，用于先审再放开。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 面板：Eval 页展示 Decision 和匹配的规则；Execution 页展示授权、Assignment 等；各设置组有保存历史；prompt 每次保存生成不可变版本，Executor 可读它所用的各 revision。`[读过原文]` 来源：`PROTO/docs/005-panel.md`、`PROTO/docs/004-prompts.md`
- 用量限制：配置的并发上限（一个额外名额留给人的消息或状态请求）。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 预算（token、金额）限制：未找到。
- 停用手段：人的 stop（Mandate 撤回，Ticket 此后不再接收任何东西）；面板 Stop 是直接命令；Pause processing 停止派发、新 Eval、投递和回复，运行中的 Executor 回合不中断。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`、`PROTO/docs/003-execution.md`
- 替换手段：Retry 会结束当前 Assignment 并在同一 Session 开新的。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 独立验收：未找到独立于 Executor 的验收角色；Executor 自己验证，结束时区分“完成”与“未完成草稿”。`[读过原文]` 来源：`PROTO/prompts/worker.md`
- 自动修复：Executor 的瞬时失败（HTTP 408/429/5xx 或连接被拒、重置、超时）会自动重试 3 次并退避；失败后 CI/bot 消息只记录不投递，等人的消息才解除。`[读过原文]` 来源：`PROTO/docs/003-execution.md`

### 10. 已知问题（原型自述）
- 原文列出需要谨慎：agent 以团队日常能看到的账号评论、开 PR、发消息，每条消息都耗同事的注意力，运维者负责。`[读过原文]` 来源：`PROTO/docs/000-philosophy.md`
- 原文要求：先用短名单和只记录的主动工作，逐步放宽；agent 吵时缩短、收紧 prompt 或暂停，不要再加解释性消息；不要用它制造量。`[读过原文]` 来源：`PROTO/docs/000-philosophy.md`
- 自动评审机器人每个 PR 最多处理三轮。`[读过原文]` 来源：`PROTO/prompts/team/communication.md`
- 进程重启：运行中的 Assignment 以 “host restarted” 结束，新 Assignment 带恢复说明，要求先检查目录、git 历史和 GitHub 再重复外部动作。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- Eval 超时：两次连续重试后，第三次超时记录 `unavailable`；面板只对不足 24 小时且仍是线程最新决定的 unavailable 请求人工关注。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 具体的失败案例、成本数据：未找到。

---

## C. 五个问题

### 问题 1：路由层与执行层的职责、寿命、状态存放

**文章**
- 路由层（Router）：
  - 职责：处理所有入口的人机交互和全局协调，是全局序列点、协调点和记忆；只做交互和任务分配，不自己执行具体任务，甚至可以没有 Bash 工具。`[读过原文]` 来源：译文第 2.1 节
  - 寿命：一个常驻 LLM Session；内部不必只是单个 Session，部分逻辑可以不需要 LLM。`[读过原文]` 来源：译文第 2.1 节
  - 状态：按文章第 5.1 节，Session 状态存数据库、算力在无状态容器；Router 自身的状态如何分片或持久化，文章没有分别描述。`[读过原文]` 来源：译文第 5.1 节
  - 模型：文章称较轻的模型往往够用。`[读过原文]` 来源：译文第 2.1 节
  - 扩展：规模增大后可做多层过滤或水平分片，代价是连续性下降。`[读过原文]` 来源：译文第 2.1 节
- 执行层（Worker）：
  - 职责：在隔离上下文里执行具体任务，有完整执行工具；不直接和人交互，状态上报给 Router。`[读过原文]` 来源：译文第 2.2 节
  - 寿命：文章只说“专注一个任务”，未写具体生命周期。`[读过原文]` 来源：译文第 2.2 节
  - 模型：文章称因为直接决定结果和代码质量，通常需要最强模型。`[读过原文]` 来源：译文第 2.2 节
  - 状态：文章未单独说明 Worker 的状态存放；整体上 Session 状态在数据库，环境留在设备。`[读过原文]` 来源：译文第 5.1、5.2 节

**原型**
- main Session：评估 Trigger、接单、派工、回复；使用 `dsh-superagent-router` 预设，工具集较小。`[读过原文]` 来源：`PROTO/docs/001-domain.md`、`PROTO/docs/003-execution.md`
- Executor Session：每个 Ticket 一个，使用 `dsh-superagent-worker` 预设。`[读过原文]` 来源：`PROTO/docs/003-execution.md`
- 模型：Eval 模型与 Executor 模型分别配置。`[读过原文]` 来源：`PROTO/docs/005-panel.md`（Settings: Eval 与 Execution）
- 状态：Session、目录、Subscription、待投递消息、读取记录跨重启保存；Ticket 状态由原型自己定义，不随 Executor Session 状态走。`[读过原文]` 来源：`PROTO/docs/003-execution.md`、`PROTO/docs/001-domain.md`
- 与文章的差别：原型的 Thread 在领域里“一次最多运行一个 Eval”，Eval 本身无状态。`[读过原文]` 来源：`PROTO/docs/001-domain.md`

### 问题 2：文章对“注意力”的定义和度量，以及评估实验

**注意力的定义与度量**
- 文章没有给“注意力”下形式定义，也没有提出度量方法。未找到。
- 文章用到“注意力”的位置：
  - 多任务上限由人类注意力决定；一个人通常只能同时跟踪 3–5 个活跃 Session（作者观察）。`[读过原文]` 来源：译文第 1 节
  - 上下文注入过多会稀释模型的注意力。`[读过原文]` 来源：译文第 3.3 节
  - 结论：生产力瓶颈转向人类注意力。`[读过原文]` 来源：译文第 9 节
- 原型的哲学文档把“注意力”当成成本标准：每条消息、通知、问题、设置、面板元素都消耗某人注意力，必须带来更多价值，否则移除。同样没有度量方法。`[读过原文]` 来源：`PROTO/docs/000-philosophy.md`

**评估实验（第 7 节）**
- 7.1 消融实验：
  - 用群聊和 GitHub CI 消息流驱动四种做法：Super-agent、去掉直接投递的 Super-agent、两种 prompt 配置下的“单 Session 加 Subagent 工具”。`[读过原文]` 来源：译文第 7.1 节
  - 每次约 300 条消息，其中约 20 条是工作请求，其余是闲聊、跟进、停止请求和 CI 消息；编码工作换成只耗时间的工具，测的是调度和协调；每种做法跑 5 次。`[读过原文]` 来源：译文第 7.1 节
  - 两种 prompt：中性（“Use a subagent for a piece of work when appropriate...”）和委派优先（“Prefer handing each piece of work to a subagent of its own...”）。`[读过原文]` 来源：译文第 7.1 节
  - 图注称消息间隔和工作时长缩到四分之一，模型调用时长是真实的。`[读过原文]` 来源：译文第 7.1 节图注
  - 结果：Super-agent 完成时间 p50 为 12.4 分钟，p95 为 15.7 分钟；中性 prompt 下 5 次都没有调用 Subagent，p95 为 29.5 分钟；委派优先 prompt 下 5 次中 4 次委派，仍比 Super-agent 慢，另 1 次自己执行，形成长尾。`[读过原文]` 来源：译文第 7.1 节
  - 成本：Super-agent 的 cache-read tokens 比单 Session 多；去掉直接投递后完成时间基本不变，Router 决策数约增 30%，cache-read tokens 由 23.23M 升至 31.77M（约 +37%）。`[读过原文]` 来源：译文第 7.1 节
- 7.2 Router 批处理压力测试：
  - Router 调用真实模型，Worker 用模拟模型；需决策的 Trigger 到达率从约每分钟 1 个增至约 40 个。`[读过原文]` 来源：译文第 7.2 节
  - 结果：平均批大小 1.0 → 2.8；单次请求时长 2.5 → 3.9 秒；每个决策分摊的推理时间 6.4 → 1.6 秒。`[读过原文]` 来源：译文第 7.2 节
  - 文章据此认为当前团队规模不必过早分片 Router。`[读过原文]` 来源：译文第 7.2 节
- 实验没有测量人的注意力或打扰次数。`[读过原文]` 来源：译文第 7 节全文

### 问题 3：推测执行、看门狗、A2A

**推测执行**
- 文章设计：借用计算机系统里的推测执行，agent 基于环境信号在确定结果会被使用之前先在后台行动，多花后台算力换取更少的人等待和干预；有价值就交付，否则丢弃。`[读过原文]` 来源：译文第 3.4 节
- 个人助理示例：收到会议邀请邮件或待办消息，后台检查日历冲突、收集背景、准备回复草稿，用户审阅后可立即确认发送。`[读过原文]` 来源：译文第 3.4 节
- 开发协作示例：内部用户群配置了“silently reproduce and fix”策略；有人报告问题或讨论改动时，agent 先在后台尝试复现并找修复，只在确认问题并找到简单修复后才交付，否则全程静默。`[读过原文]` 来源：译文第 3.4 节
- 原型实现：未找到。对 `PROTO` 的 docs、prompts、src 搜索 `speculat`，无匹配。
- 原型里最接近的机制：accept mode 下对 inferred 候选做评估、正面评估且规则匹配时在 `auto` 模式下接单；`observe` 模式只记录“would accept”。这是原型自己的主动工作机制，文档没有把它称为推测执行。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`

**看门狗（Watchdog）**
- 文章设计：
  - 在主系统之外配置独立的 Watchdog Session，由定时消息驱动，形成外部控制回路。`[读过原文]` 来源：译文第 6 节
  - 除处理 API 错误、状态恢复失败等基础设施故障外，还用模型判断 Worker 是否有实质进展、是否偏离总体目标；发现异常及时干预修复；对间歇性外部故障持续检查直到恢复。`[读过原文]` 来源：译文第 6 节
  - 原文说传统进程存活探针不够，因为很多故障不是进程崩溃，而是模型陷入无效循环或偏离目标。`[读过原文]` 来源：译文第 6 节
  - Watchdog 本身是带完整工具的 Agent Session，维护者可用自然语言向它询问故障，也可让它在运行中修改主系统行为，如增删 prompt 或调整触发规则。`[读过原文]` 来源：译文第 6 节
- 原型实现：未找到。搜索 `watchdog` 在 docs、prompts、src、README 中无匹配。
- 原型里的相近但不同的机制（非文章所述 Watchdog）：
  - 瞬时失败自动重试、进程重启恢复、`evals` 健康项和面板上的系统问题。`[读过原文]` 来源：`PROTO/docs/003-execution.md`、`PROTO/docs/002-authorization.md`
  - 这些是宿主代码的规则，不是独立 Agent Session，也没有判断“有无实质进展”的模型回路。

**A2A**
- 文章设计：没有设计，只在 8.3 节作为开放问题提出。
  - 前提：以上讨论都针对单个 Super-agent 实例，假定其范围内的信息汇聚在一个全局上下文里。`[读过原文]` 来源：译文第 8.3 节
  - 原文：从个人或小团队扩展到更大组织时，如何部署 Super-agent 就是在决定上下文共享与隔离的边界；需要共享上下文的区域用同一实例，需要隔离的用不同实例。`[读过原文]` 来源：译文第 8.3 节
  - 译文标题写了 “Context Boundaries and A2A Collaboration”，但读到的 8.3 正文没有展开 A2A 协议或实例间协作机制。`[读过原文]` 来源：译文第 8.3 节
  - 这一节译文末尾与第 8.4 节衔接处我读到的是 8.4 的内容；8.3 的后半段是否还有 A2A 具体内容，以所读文本为准：未找到。
- 原型实现：未找到。搜索 `A2A` 在 docs、prompts、src、README 中无匹配。

**文章中另有、原型也未找到的机制**
- Chain of Recall、Inline & Spill：文章第 3.3 节设计；`PROTO` 搜索 `Chain of Recall`、`Spill` 无匹配。原型只有“Trigger 卡片内联、截断内容给资源指针”这类做法。`[读过原文]` 来源：译文第 3.3 节；`PROTO/docs/004-prompts.md`、`PROTO/docs/007-architecture.md`（搜索命中）

### 问题 4：Mandate、Policy、accept mode、Subscription 的规则原文要点

以下均出自原型文档；文章里没有这四个名词（Subscription 例外，文章有订阅机制，见下）。

**Mandate**（`PROTO/docs/001-domain.md`、`PROTO/docs/002-authorization.md`）
- 定义：“What an accept grants: the Policy version, the scope, the strength, the matched rules, the sender's identity on that Source and how the Source received the Trigger”。`[读过原文]`
- 不可变；范围更宽就要新 Ticket。`[读过原文]`
- Ticket 结束不终止它；只有人的 stop 会撤回，Policy 不再支持它时会被撤销。`[读过原文]`
- 只有三种操作改变 Mandate：accept 创建、人的 stop 撤回、重新验证失败撤销。`[读过原文]`
- 恢复已结束 Ticket 前要对照当前 Policy 重新验证：
  - explicit 跟进型 Mandate 通过；
  - inferred 型需要 `auto` 模式且匹配的规则仍启用；
  - 经准入表单元格准入的 Mandate，要求按当前表和发送者成员资格仍至少具有原强度；
  - bot 的 Mandate 要求该 bot 仍在名单上；
  - 其他 Mandate 要求发送者仍在允许名单。`[读过原文]`
- 重新验证失败时，Ticket 保持已结束，等待的消息按“未到达任何 Ticket”处理，需新的 accept。`[读过原文]`

**Policy**
- 定义：“The versioned assessment rules and each Source's part”，其中 Source 的部分包括谁可以在该 Source 上发起工作（用该 Source 自己的身份）、名单如何同步、哪些 bot 可以成为候选。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- Policy 版本涵盖规则、accept mode 和各 Source 的部分；每个 Mandate 记录它被接受时的版本。`[读过原文]` 来源：`PROTO/docs/001-domain.md`、`PROTO/docs/002-authorization.md`
- 变更：丢弃正在运行的 Eval 并重新排队；向每个受影响的存活 Ticket 发 policy-changed Input；不立即撤销存活 Ticket 的 Mandate；不受影响的 Ticket 不收通知。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 不同 Source 的身份从不互相映射；一个人在多个 Source 上有账号这件事写在 prompt 文本里。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
- 准入表：每个 Source 一张，行是接收范围，格子分三类（名单内未点名、非名单点名、非名单未点名），选项为 explicit / inferred / ignore，默认分别为 inferred、ignore、ignore；非名单点名格设为 explicit 则该范围内任何人 @ agent 即可发起工作。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- bot：宿主识别 GitHub App、以 `[bot]` 结尾的登录名和飞书 bot；Source 可列出其消息可成为 inferred 候选的 bot；bot 不能发出 explicit 请求，也不能停止 Ticket。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`
- 规则：每条规则描述一类主动工作；Mandate 记录匹配的规则，Executor 收到规则名称和指令；该规则的流程和沟通要求覆盖该 Ticket 的默认值。`[读过原文]` 来源：`PROTO/docs/002-authorization.md`

**accept mode**（`PROTO/docs/002-authorization.md`）
| 模式 | 原文效果 |
| --- | --- |
| `off` | “Nothing inferred becomes a candidate”，例如未点名的消息、bot 消息、非名单人员的跟进 |
| `observe`（默认） | “Inferred candidates are assessed; a positive assessment is recorded as ignore marked "would accept", and nothing is accepted” |
| `auto` | “A positive assessment of an inferred candidate accepts it” |
- 明确请求在所有模式下都有效。`[读过原文]`
- 原文建议：在 `observe` 起步，审阅记录的 Decision 后再切 `auto`。`[读过原文]`
- 每次评估把每条启用的规则恰好评一次，无论是否匹配；主动接单至少需要一条匹配规则。`[读过原文]`

**Subscription**
- 原型：
  - “A many-to-many relation between Tickets and Threads, held by the Thread”；匹配的 Trigger 扇出给每个存活的订阅 Ticket，不检查发送者；人的消息经此到达 Ticket 时不经 Eval。`[读过原文]` 来源：`PROTO/docs/001-domain.md`
  - 已结束 Ticket 保留订阅，人的消息可在原 Mandate 下恢复它，不经 Eval 或 Decision；bot 和 CI 消息不恢复。`[读过原文]` 来源：`PROTO/docs/001-domain.md`、`PROTO/docs/002-authorization.md`
  - “A Ticket a person stopped receives nothing.” `[读过原文]` 来源：`PROTO/docs/001-domain.md`
  - main Session 只在消息明确指向某 Ticket（引用其 PR/Issue、源消息或确认回复，或指代刚做的改动且恰有一个 Ticket 符合）时才 attach；主题相似不够，因为 attach 会让 Ticket 订阅整个 Thread 且无法撤回。`[读过原文]` 来源：`PROTO/docs/001-domain.md`、`PROTO/docs/004-prompts.md`、`PROTO/prompts/dispatch.md`
  - 原文称“Admission checks on Subscriptions”被拒绝，理由是 Subscription 覆盖整个 Thread，授权与上下文由 Mandate 区分。`[读过原文]` 来源：`PROTO/docs/001-domain.md` Rejected concepts
- 文章：
  - Router 从 Thread 的初始事件创建 Worker 后，该 Worker 直接订阅该 Thread；后续同 Thread 事件由代码直接投递，不再经 Router 调工具转发。`[读过原文]` 来源：译文第 3.2 节
  - 新事件超出当前任务范围时，Worker 可取消订阅或退回给 Router 重新分配。`[读过原文]` 来源：译文第 3.2 节
  - 订阅关系是多对多。`[读过原文]` 来源：译文第 3.2 节

### 问题 5：“常设角色/长期负责某个领域的 agent”

- 文章：
  - 没有这个概念，也没有明确否定。未找到。
  - 与它最接近的是一个常驻 Router 加每个任务一个 Worker；文章说“Super-agent”是“一个持续存在的实体”，跨 Session 保持上下文，同时推进多个复杂任务。`[读过原文]` 来源：译文第 1 节
  - 文章没有提把职责按领域划分给多个长期 agent。关于“多个 Super-agent 实例”，只在 8.3 说：需共享上下文的区域用同一实例，需隔离的用不同实例。`[读过原文]` 来源：译文第 8.3 节
  - 文章把 Router 分片列为将来可能的扩展，并说明代价是连续性下降，但没有把分片按“领域职责”描述。`[读过原文]` 来源：译文第 2.1 节
- 原型：
  - 没有“常设角色”概念，也没有对它的明确否定。未找到。
  - 术语表里的 “Role” 只有两种：main Session（orchestrator）和 Executor Session（worker），是 prompt/preset 层面的角色分工，不是领域概念。`[读过原文]` 来源：`PROTO/docs/001-domain.md` 术语表、`PROTO/docs/004-prompts.md`
  - 原型明确拒绝把“人”做成领域实体（Principal 或 Membership），也拒绝跨 Source 的身份映射。`[读过原文]` 来源：`PROTO/docs/001-domain.md` Rejected concepts
  - 原型明确拒绝“At most one live Ticket per Thread”，理由是一个 Thread 可以带多个独立工作。`[读过原文]` 来源：`PROTO/docs/001-domain.md` Rejected concepts
  - Executor 与 Ticket 一一对应，Ticket 可以交接、恢复或由多个 Executor 运行，所以 Ticket 自己定义状态，不跟 Executor 的状态走。`[读过原文]` 来源：`PROTO/docs/001-domain.md` Rejected concepts
  - 与“长期负责某块”最接近的：Ticket 的 Mandate 在 Ticket 结束后仍有效，同一 Ticket 可被后续的人的消息反复恢复。范围固定在原 Mandate 内，原文称“wider scope means a new Ticket”。`[读过原文]` 来源：`PROTO/docs/001-domain.md`

---

## D. 未覆盖的部分
- X 原文打不开；译文是第三方译本，未与英文原版逐段对照。
- `PROTO/docs/007-architecture.md`、`PROTO/docs/006-deployment.md`、`PROTO/docs/008-cookbook.md` 未通读，只对全仓库做了 `watchdog|speculat|A2A|Chain of Recall|Inline|Spill` 搜索（`watchdog`、`speculat`、`A2A`、`Chain of Recall`、`Spill` 在 docs、prompts、src 内均无匹配）。
- `PROTO/prompts/` 下的 `shared.md`、`subscriptions.md`、`replies.md`、`work.md`、`admission.md`、`handoff*.md`、`cli.md` 和 `team/*.md` 没有逐个读，只读了任务指定的三份和搜索命中的片段。
