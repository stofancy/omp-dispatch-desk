# Grok Bot 调研

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

**要点**
- Grok Bot（2026-08-11 beta 发布）以“常设 Bot（有名字和职责）”为单位，不是任务单。一个用户的所有 Bot 共用一台云电脑，各自有独立会话和记忆。
- 用户有一个“primary Bot”作总管入口。Bot 之间可异步发消息、进群聊交接。官方文档没有任务对象或看板，社区和官方指南都自建（Notion、文件）。
- 决定权靠自然语言边界、`Ask first`/`Allow automatically` 规则（各最多 20 条）和模型型 Auto Review。例行任务发起的审批 30 分钟过期，例行任务和 Bot 自己地址发出的邮件默认只留草稿，等人点 Send。
- 监督较弱：没有按 Bot 的用量上限。个人档的账号级用量图可按 Bot 拆分；Audit logs、Action Recording 为 Enterprise 专有。
- 已知问题集中在用量烧得快、共享电脑不能做安全边界、静默失败。x.com 文章全部打不开；Akshay、Paul Klay、Krista 的 X 原文只有二手转述（Krista 另有官方 x.ai 指南原文）。

## 1. 基本单位
- Bot 是“带名字、职责、自己会话和随时间积累的工作上下文的持久 AI 队友”。 [读过原文] https://docs.x.ai/grok-bot/bots
- 官方：“组织工作的主要原则是 Bot，而不是聊天或文件。”（Roman Ugarte，YC 访谈转述） [二手转述] https://i10x.ai/news/grok-bot-team-11000-pull-requests-lauren-tan
- 一个 Bot 最好只有一项职责；同类请求反复出现时，给它单独建 Bot，或让 primary Bot 去建。 [读过原文] https://docs.x.ai/grok-bot/how-grok-bot-works
- 产品里没有任务对象、状态字段或依赖图，各 roster 自建。 [二手转述] https://www.aibuilderclub.com/blog/how-to-build-an-ai-team（原文：Akshay 的 board 方案）
- Team Bot 是另一种单位：共享给团队的 Bot，有 Owner/Manager/Collaborator 三种角色，需 Team 或 Enterprise 计划。 [读过原文] https://docs.x.ai/grok-bot/team-bots

## 2. 执行者的寿命和身份
- Bot 跨任务常驻，在云端后台继续跑，合上电脑不影响。 [读过原文] https://docs.x.ai/grok-bot/faq
- 所有 Bot 共用一台每用户一个的持久云电脑（Firecracker microVM），共享文件、浏览器会话和登录，每个 Bot 有自己的屏幕；一个 Bot 同时只能在自己屏幕上跑一个 computer-use 任务。 [读过原文] https://docs.x.ai/grok-bot/faq 、https://docs.x.ai/grok-bot/teams-and-enterprises
- Bot 没有独立身份或凭据，以登录成员的身份行动，权限不会超过其所属成员（团队管理的连接器例外）。 [读过原文] https://docs.x.ai/grok-bot/security
- 状态和记忆位置：每个 Bot 有自己的记忆（偏好、规则、事实、带日期的工作日志）；姓名、时区等少数事实对所有 Bot 共享。 [读过原文] https://docs.x.ai/grok-bot/bots
- 共享工作区 `/workspace` 在电脑更新和恢复时保留。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide
- 删除 Bot 会清掉它的资料、会话、记忆、例行任务和附件，但共享电脑上的文件和登录会留下。 [读过原文] https://docs.x.ai/grok-bot/bots
- 模型由产品每次按任务自动选，没有模型选择器。 [读过原文] https://docs.x.ai/grok-bot/faq

## 3. 自有待办与启动方式
- 官方文档没有“Bot 自己的待办清单”这一对象。能找到的是：Bot 的例行任务（Routine，每个 Bot 最多 50 个，系统保留每个例行任务最近 20 次运行记录）。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations
- 启动方式：人的消息；定时（间隔至少 5 分钟）；事件触发（Slack 消息、GitHub/Linear/Sentry/PagerDuty 事件、发到 Bot 自己地址的邮件、webhook）；其他 Bot 的消息。 [读过原文] 同上；https://docs.x.ai/grok-bot/chat-and-collaboration
- 收到其他 Bot 的消息时，接收方被唤醒、处理请求，之后可异步回复。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- primary Bot“会主动找你汇报并协调其他 Bot”。 [读过原文] https://docs.x.ai/grok-bot/bots
- 发布文案称 Bot 会“跟进你丢下的话题、推动卡住的交接、随时间更主动”。 [读过原文] https://x.ai/news/introducing-grok-bot
- 速率上限：全部例行任务合计每小时 300 次，单个例行任务每小时 200 次；超限报 `Automation run rate limit exceeded`，不自动重试。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations
- 例行任务的首个运行要等到下一个计划时间，不会在创建时运行；可用 Test 立即运行（Test 会执行真实操作并消耗用量）。 [读过原文] 同上
- 长时间不在时，系统可能询问是否继续让例行任务运行，无应答就暂停。 [读过原文] 同上
- 官方推荐顺序：先做一次性任务 → 存为 skill → 才建 routine。 [读过原文] 同上

## 4. 决定权

**表达形式**
- 在 Bot 的第一条消息里给“职责、来源、审批边界”，并让它记住；之后用普通消息改。 [读过原文] https://docs.x.ai/grok-bot/bots
- 个人 Bot 现在没有描述字段和设置页，“要改 Bot 做什么，在聊天里告诉它”。 [读过原文] 同上
- Team Bot 仍有描述，由 Owner 或 Manager 在 About 里改。 [读过原文] 同上
- Auto Review 是独立的审核模型，默认开启，检查 shell 命令、应用调用、computer 使用、对例行任务和事件触发器的写入、以及 Cloud Agent/subagent 的启动；可放行、要求审批或拒绝。 [读过原文] https://docs.x.ai/grok-bot/security
- Custom Rules：每条用自然语言描述一个动作，选 `Allow automatically` 或 `Ask first`；各最多 20 条，每条最多 1000 字符。`Ask first` 总是优先；“Allow”只在审核模型没发现其他停下理由时放行。 [读过原文] https://docs.x.ai/grok-bot/approvals-security-and-privacy
- 审批卡有三种选择：`Allow once`、`Always allow`（存规则，已有 20 条 Allow 时替换最旧的）、`Deny`（之后不再尝试，直到用户发新消息）。 [读过原文] 同上
- 只有用户自己的消息算指令；邮件或网页里的文字不算。 [读过原文] 同上
- 内置安全检查无论规则怎么写都生效。 [读过原文] 同上

**必须上报给人的情形**
- 官方文档列出的边界示例：发消息或邀请、发布内容、购买和转账、删除或覆盖数据、改权限、生产变更、接受法律条款。 [读过原文] 同上
- 例行任务、收到的消息或其他后台工作触发的审批卡 30 分钟后过期；在聊天里发起的审批卡不过期。 [读过原文] 同上
- Bot 自己地址发出的邮件：用户在聊天里要求的会发出（需 Auto Review 放行）；例行任务、收到的消息等触发的，默认等待草稿被点 Send；转发和带附件的邮件总要等用户确认。 [读过原文] 同上
- 发送外发邮件或 Slack 消息默认先做草稿（卡片显示 Needs approval）；可对单个 Bot 选 `Disable drafts for Bot`，但例行任务发出的 Bot 自己地址邮件仍是草稿。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- 单点登录、passkey、CAPTCHA 等只能由人完成的步骤，Bot 把电脑交给人（Take over）。 [读过原文] https://docs.x.ai/grok-bot/approvals-security-and-privacy
- 存在 Vault 的银行卡在结账时不需要每次审批；要逐笔审批就不要存卡。 [读过原文] 同上

**范围与限制**
- Auto Review 不检查所有副作用，例如记忆写入和大多数设置更改。 [读过原文] https://docs.x.ai/grok-bot/security
- 官方说明：Auto Review 是模型型，应补充而不是替代最小权限和显式审批。 [读过原文] https://docs.x.ai/grok-bot/approvals-security-and-privacy
- 官方原话：安全边界不要只靠记忆，要用审批和 Auto-review 规则支撑。 [读过原文] https://docs.x.ai/grok-bot/bots
- 团队规则：Enterprise 管理员可强制 Auto-review 并添加团队规则；成员个人规则只能让行为更严格。 [读过原文] https://docs.x.ai/grok-bot/approvals-security-and-privacy
- 官方文档没有按 Bot 单独设置权限的功能（“Bot 没有独立的账号或凭据”，权限随成员）。 [读过原文] https://docs.x.ai/grok-bot/how-grok-bot-works
- 社区方案：绿/黄/红三级（读和起草自由；在批准工具内改内部文件；发送、发布、购买、删除、改生产必须先问）。 [二手转述] https://www.aibuilderclub.com/blog/how-to-build-an-ai-team（来源为 0xCodila 文章，原文打不开）

## 5. 输入直达
- 个人 Bot 可直接接收：App 聊天、X Chat、在 X 上 @bot 转交帖子、自己的 Slack DM。 [读过原文] https://docs.x.ai/grok-bot/faq
- 外部事件可直接触发某个 Bot 的例行任务（Slack 提及或短语、GitHub/Linear/Sentry/PagerDuty 事件、发到 Bot 自己地址的邮件、webhook）。官方提醒触发条件要窄，宽泛监听会产生噪音并耗用量。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations
- 邮件收件靠 Agent Email（成员申请的 `mail.grokbot.com` 地址），默认关闭，管理员打开后才有邮件工具；收到的邮件只通过成员设置的例行任务起作用。 [读过原文] https://docs.x.ai/grok-bot/teams-and-enterprises
- 个人 Bot 在 Slack 频道线程里不能给其他 Bot 发消息；Team Bot 可以，并通过自己的 Slack app 和 handle 接收。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- 个人 Bot 在线程里被提及时，没有一个“代表谁行事”的人，所以无法交接。 [读过原文] 同上
- 日历、PR 等：官方示例通过连接器（Gmail、Calendar、Slack、Notion、Granola 等）读取；官方用例没有把日历事件作为触发器列出。 [读过原文] https://docs.x.ai/grok-bot/use-cases
- Bot 可加入 Google Meet、Zoom、Microsoft Teams 会议并转写。 [读过原文] https://docs.x.ai/grok-bot/teams-and-enterprises

## 6. 横向对接
- Bot 之间可独立发消息、在线程中共享上下文；放进群聊后能自行传递工作、分配负责人，只在需要判断时叫人。 [读过原文] https://x.ai/news/introducing-grok-bot
- 群聊限制：2 到 6 个 Bot；群里不出现审批请求、密钥请求、邮件/Slack 草稿；Bot 到群的交接消息只含文本。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- 群里每个 Bot 有自己的记忆；你的 Bot 能用你私聊里告诉它的内容，群里所有人能看到它说的话。 [读过原文] https://docs.x.ai/grok-bot/bots
- 官方建议每个阶段一个负责人（用 @ 点名）；并行交接会产生重复工作和噪音。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- 没有“禁止 Bot 互发消息”的开关，只能在聊天里下指令并让每个 Bot 记住。 [读过原文] 同上
- 经由共享文件、浏览器会话也能传递上下文。 [读过原文] https://docs.x.ai/grok-bot/faq

## 7. 人的入口
- 一般只面对 primary Bot；也可直接找任何一个 Bot（侧边栏、`@`、Cmd/Ctrl+1–9 快捷键），可置顶、分组、隐藏。 [读过原文] https://docs.x.ai/grok-bot/bots
- primary Bot 可以更换（右键 → Replace with different Bot）；Team Bot 不能当 primary Bot。 [读过原文] 同上
- 官方定位：“从 primary Bot 开始新工作；有自己的来源、日程或审批需求时，再给它独立 Bot。” [读过原文] https://docs.x.ai/grok-bot/how-grok-bot-works
- 发布文案：SpaceXAI 内部常见做法是“一个总管（chief of staff）在上面、每条线一个专员（收件箱、费用、招聘、修 bug、运营）”。 [读过原文] https://x.ai/news/introducing-grok-bot
- Krista Letz（SpaceXAI）的 Chief of Staff 负责会议准备、收件箱和通话后草稿，并统筹团队；她把它置顶。 [读过原文] https://x.ai/bot/guides/grok-bot-for-gtm
- Eric Zakariasson 的官方指南：一个“projects Manager Bot”带 Project Ops 技能，负责创建项目、开 channel、配人；一个项目对应一个 channel、一个 Notion 行；我在 channel 里与整个 roster 对话。 [读过原文] https://x.ai/bot/guides/how-i-run-multiple-teams-of-grok-bots
- 他的配人规则：先复用现有 Bot；除 PM 外最多提议 5 个；channel 上限 6 个 Bot；只有在没有合适的人且我同意后才新建 Bot。 [读过原文] 同上
- 数量参考：Gavin Baker 称自己“up to like 17 Grok Bots”（视频片段转述）。 [二手转述] https://i10x.ai/news/grok-bot-agent-teams-chief-of-staff
- Paul Klay 称自己为基金运行 18 个 Bot，同时主张“十个只能略读的 Bot 不如两个可信的 Bot”。 [二手转述] https://www.aibuilderclub.com/blog/how-to-build-an-ai-team（原文打不开）

## 8. 汇报
- 发布文案：Bot “只在需要你批准时回来找你”。 [读过原文] https://x.ai/news/introducing-grok-bot
- 例行任务由用户在创建时规定汇报位置和格式；官方示例是“每个工作日 8:00 在这个对话里贴一份带链接的观察清单；数据源不可用就报告失败，不用旧数据”。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations
- 官方“可信例行任务”设计：需要无数据与陈旧数据策略、报告部分完成的位置、重试要幂等。 [读过原文] 同上
- 通知：Bot 完成或等你时发系统或手机通知；每个 Bot 有独立的 Notifications 开关（群聊没有）；桌面端活跃时手机收不到完成通知，需要你输入时约 3 分钟后手机才通知。 [读过原文] https://docs.x.ai/grok-bot/settings-and-notifications
- 静默规则（社区）：状态文件记录已报告的内容，加 “if nothing, send nothing”；否则 Bot 会“编造相关性来为这次运行辩护”。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide（原文：Paul Klay 的 prompt，原文打不开）
- Krista 的每周媒体摘要 prompt 同样用状态文件，没有新内容就只发一行说没有。 [读过原文] https://x.ai/bot/guides/grok-bot-for-gtm
- 阻塞上报（Eric 的做法）：Bot 卡住或需要更多输入时，把任务标 Blocked，再在 channel 里 ping 我。 [读过原文] https://x.ai/bot/guides/how-i-run-multiple-teams-of-grok-bots

## 9. 监督
- 独立审核：Auto Review 是独立于执行 Bot 的审核模型。 [读过原文] https://docs.x.ai/grok-bot/teams-and-enterprises
- 官方没有“独立验收执行结果”的功能；官方建议“要求证据——链接、截图或简短动作日志”，并“保留重要决定的来源链接和动作日志”。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration 、https://docs.x.ai/grok-bot/approvals-security-and-privacy
- 社区验收做法：专门的 Reviewer/Fact check Bot（官方用例的“Campaign team”里有 Fact check 角色）；Tess 测试不修缺陷，只回派。 [读过原文] https://docs.x.ai/grok-bot/use-cases ；[二手转述] https://guobi.ai/insights/8260-grok-bot-four-role-engineering-team
- 审计：Audit logs、OpenTelemetry Export、Action Recording、Inference Hooks（可用 Shadow 模式只记录不拦截）是 Enterprise 专有。 [读过原文] https://docs.x.ai/grok-bot/security
- 对个人和自助 Teams 用户，设置页提供“Grok Bot usage”图，可按 Bot 或按来源查看用量。 [读过原文] https://docs.x.ai/grok-bot/settings-and-notifications
- 预算和用量限制：每周用量额度，超出后按 on-demand 计费；官方说明“没有 Grok Bot 专属的支出上限”，账号级 on-demand 限额仍然适用。 [读过原文] https://docs.x.ai/grok-bot/teams-and-enterprises
- 设上限也不会中途停掉正在跑的任务，运行中的任务可能略超过上限。 [读过原文] https://docs.x.ai/grok-bot/faq
- 停用或替换：暂停或删除例行任务；隐藏（Hide from sidebar）不会暂停它的例行任务；删除 Bot 清掉其记忆和例行任务；Duplicate（iPhone）复制职责但不带记忆和会话；primary Bot 可替换。 [读过原文] https://docs.x.ai/grok-bot/bots 、https://docs.x.ai/grok-bot/approvals-security-and-privacy
- Team Bot：Collaborator 教给它的东西先存为建议，由 Owner/Manager 批准或驳回；Manager 能改设置和审阅它学到的内容。 [读过原文] https://docs.x.ai/grok-bot/team-bots
- 官方说明共享电脑“不要把不同 Bot 当安全边界”；要隔离的工作负载需要单独的 Cursor 用户。 [读过原文] https://docs.x.ai/grok-bot/teams-and-enterprises

## 10. 已知问题
- 用量烧得快：xAI 工程师在 2026-08-24 公开承认“有人用 @bot 额度比预期快，正在做效率改进”，2026-08-26 对所有用户重置了周额度。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-pricing（原帖 x.com 打不开）
- 用户报告：Craig Hewitt 称 200 美元档周额度一天用完，自述可能原因是聊天过多的 chief-of-staff 线程和对十年旧收件箱做分拣。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide
- 同一来源还转述：另一位同档用户称周额度只用了约 10%。作者说两者都无法从外部核实。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-pricing
- 官方文档：例行任务“每小时一次、短间隔或繁忙频道的 Slack 触发，一天可用掉一周用量”；建议先暂停不需要的例行任务，再放宽时间、收窄触发。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations
- 官方文档：群聊里每条 Bot 回复（含 Bot 之间的消息）都计入用量，群里 Bot 越少回复越少。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- 试用额度：试用是用量额度加 7 天窗口，按 agent 步数和 token 消耗；一个大任务可用光，用掉不恢复。 [读过原文] https://docs.x.ai/grok-bot/faq
- 官方称路由到哪个模型不改变每 token 价格，用量取决于工作类型和每个任务花多少力气。 [读过原文] 同上
- 2026-10-29：用户报告“Bot failed to respond. Your usage limit has been reached”，同时周用量显示在 8%–44%；10-28 状态页把 Grok Bot 列为 degraded。 [二手转述] https://i10x.ai/news/grok-bot-agent-teams-chief-of-staff
- 同一来源的 Grok 回复说“看到类似报告”，称自己无法查看或修复个别账号。 [二手转述] 同上
- 社区观察（i10x 文章，无具体数据）：重叠的 Bot、空闲的群聊和卡住的任务很快耗尽额度和预付费 credits。 [二手转述] https://i10x.ai/news/grok-bot-token-limits-agent-governance
- 静默失败（Paul Klay，未被复现）：X credits 用完时，Bot 报告“nothing new”而不是报错；抓取网页的 Bot 在站点改版后每小时报告空结果且语气平静。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide
- 并行写同一文件：Akshay 称两个 Bot 写同一文件会“丢失一次编辑，没有任何报错或警告”，因此板文件只允许一个 Bot 写。 [二手转述] 同上
- 共享电脑风险：一个 Bot 登录的站点其他 Bot 也已登录，也能用 Vault 里的卡。 [读过原文] https://docs.x.ai/grok-bot/how-grok-bot-works
- 官方对批准的限制：批准只管被提议的动作，不会撤销已完成的工作；“Stop now”也不会撤销已做的动作。 [读过原文] https://docs.x.ai/grok-bot/approvals-security-and-privacy 、https://docs.x.ai/grok-bot/chat-and-collaboration
- 内部效果数据：Lauren Tan 称 Grok Bot 团队 2026 年 10 月合并 11,000 个 PR、约 0.5% 被回滚；这是团队自述，未经独立核实。该数字说明的是开发 Grok Bot 本身的流程（lint 规则、验证产物），不是 Bot 委派的效果。 [二手转述] https://i10x.ai/news/grok-bot-team-11000-pull-requests-lauren-tan
- 可信度问题：i10x 文章收到质疑，有人问除回滚之外如何衡量质量（逃逸缺陷、变更失败率）；文章列出“PR 平均大小、人写与 Bot 写占比”仍未知。 [二手转述] 同上

## 专项问题

### Q1. 职责描述里通常写什么；官方怎么建议授权边界
- 官方：首条消息给“job（职责）、sources（来源）、approval boundaries（审批边界），并让它 remember”；再发一个有明确完成线的真实任务。 [读过原文] https://docs.x.ai/grok-bot/bots
- 官方例子：“Lasting rule: From now on, never send external messages without approval.”（持久规则）；“Task: Draft follow-ups for these twelve accounts.”（一次性任务）。 [读过原文] 同上
- 官方示例边界写法：“Do not change the campaign or message the agency. Ask for approval after showing the current value, proposed value, and expected impact.” [读过原文] https://docs.x.ai/grok-bot/approvals-security-and-privacy
- 官方建议：显式边界覆盖发送消息或邀请、发布、购买与转账、删除或覆盖、改权限、生产变更、接受法律条款；加窄的 `Ask first` 规则；先做只读和草稿；用例示例都以“不要发送/发布/购买”结尾。 [读过原文] 同上；https://docs.x.ai/grok-bot/use-cases
- 官方 FAQ 的措辞：“告诉每个 Bot 它的常驻边界并让它记住，再为发送、发布、删除、购买或修改生产系统加窄的 Ask first 规则。” [读过原文] https://docs.x.ai/grok-bot/faq
- “spend and send”这一说法出自 aibuilderclub 对多篇作者文章的概括（“发送、发布、购买、删除、签署的等你；可逆的自己跑”），官方原文页面中未找到这个短语。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide
- 版本差异：aibuilderclub 和教程说“description 就是 Bot 的 system prompt”；官方文档（bots 页）说个人 Bot 已经没有 description 和设置页，规则存在 Bot 的记忆里。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide vs [读过原文] https://docs.x.ai/grok-bot/bots
- 社区的职责写法示例：Akshay 的 Piper、Bay、Fin、Tess：Piper“不写应用代码”、缺合同就退回；Bay 不碰 UI；Fin 不改服务端合同、接口不明先阻塞；Tess 不自行修复。 [二手转述] https://guobi.ai/insights/8260-grok-bot-four-role-engineering-team
- Skill 里写什么：何时使用、需要的输入和权限、工作顺序、如何验证结果、返回什么、什么需要批准。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations

### Q2. 总管与专门 Bot 如何分工和交接；状态文件怎么组织、谁能写
- 官方分工：primary Bot 是主联系点，主动找你，协调其他 Bot；官方例子里发给 primary Bot 的会议报名请求可由它转给费用 Bot。 [读过原文] https://docs.x.ai/grok-bot/bots 、https://docs.x.ai/grok-bot/how-grok-bot-works
- 官方交接机制：一个 Bot 给另一个 Bot 发异步消息；接收方被唤醒处理，之后可回复；交接在对话里可见。 [读过原文] https://docs.x.ai/grok-bot/chat-and-collaboration
- 交接条件：必须有一个“替某人行事”的 Bot；个人 Bot 在 Slack 频道线程里不能交接，Team Bot 可以。 [读过原文] 同上
- 官方用例：“Campaign team”（Sign-ups → Launch drafts → Fact check，周一 9 点）、“Month-end close”、“Support queue”；让 primary Bot 来搭，或从 dr eggbot 起步。 [读过原文] https://docs.x.ai/grok-bot/use-cases
- 官方 board：Eric 的官方指南使用 Notion 两个数据库（Projects、Tasks）；PM Bot 负责建项目和保持数据库更新；专员认领任务并移动卡片；Blocked 列表示卡住。写权限规则指南没有写明。 [读过原文] https://x.ai/bot/guides/how-i-run-multiple-teams-of-grok-bots
- Akshay 方案（二手转述）：共享目录里有 `board.md`（索引，不是事实仓库）、每任务一个文件、`handoffs` 文件夹、上下文文件夹；看板五列 Backlog/Ready/In Progress/Blocked/Review；任务文件字段包含 owner、status、depends_on、blocks、created、updated、目标、验收、上下文、备注。 [二手转述] https://guobi.ai/insights/8260-grok-bot-four-role-engineering-team
- 写权限：只有 Piper（PM）能写看板；交接须包含路径、接口、决定和未完成项；消息携带任务 ID 与路径，不带内容。 [二手转述] 同上；https://www.aibuilderclub.com/blog/grok-bot-guide
- Akshay 的话：“Handoff quality is a file format problem, not a prompting problem.” 另一份转述：“Chat is history. That file is memory.” [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide
- 缺合同时下游 Bot 先 Blocked 再回报，而不是自己猜。 [二手转述] https://guobi.ai/insights/8260-grok-bot-four-role-engineering-team
- 案例注：密码重置原需求含 30 分钟过期和旧会话失效；Bay 发现是假定而非已核实能力，转 Blocked，人工缩减范围后继续，最终测试没有覆盖这两项。 [二手转述] 同上
- 路径是否固定（如 `/workspace`）是社区约定；官方说明 `/workspace` 是电脑更新和恢复时保留的目录。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide
- Krista 的分工：Chief of Staff 在会议前调用 Slides Bot 做 deck；Bot 之间可通过群聊协作，Chief of Staff“常常”调用专员；她定期让 Chief of Staff 检视所有 Bot 和例行任务并“清理不必要的例行任务”。 [读过原文] https://x.ai/bot/guides/grok-bot-for-gtm
- 一个反例（二手转述，来源：0xCodila 文章）：Reviewer 把所有任务都重写一遍，整个图出现新的瓶颈。 [二手转述] https://www.aibuilderclub.com/blog/how-to-build-an-ai-team

### Q3. per-Bot memory 与 shared memory 的官方说明
- 每个 Bot 有自己的记忆；对话和学到的职责与其他 Bot 分开；姓名、时区等少数关于用户的事实所有 Bot 共享（一个 Bot 学到，其他也知道）。 [读过原文] https://docs.x.ai/grok-bot/faq 、https://docs.x.ai/grok-bot/bots
- 记忆内容：工作偏好、用户要求保留的规则、关于用户的事实、带日期的工作日志。 [读过原文] https://docs.x.ai/grok-bot/bots
- Bot 自己决定何时存，不先问；不是每次保存都在聊天里显示；要保证被保存就明确说“remember”。 [读过原文] 同上
- 个人 Bot 没有记忆页面，用聊天问：“What do you remember about me?”；更正和删除也在聊天里做；要彻底删除共享事实，要问当初存它的那个 Bot。 [读过原文] 同上
- 重置对话保留记忆；删除 Bot 删除该 Bot 的记忆（包括它为其他 Bot 存的共享事实）；删除账号删除全部记忆。 [读过原文] 同上
- 群聊中，你的 Bot 能用你私聊里告诉它的内容，群里每个 Bot 各有自己的记忆。 [读过原文] 同上
- Team Bot：能为整个团队学习，Owner 或 Manager 批准协作者的教学；它不会替团队保存关于你个人的信息；它不会拿到你自己的 Bot 共享的个人事实。 [读过原文] 同上
- “记忆不是事实来源”：变化的事实留在源系统里，重要决定让 Bot 重新打开当前数据。 [读过原文] 同上
- 官方说“Bots 共享电脑，可通过直接消息、群聊和共享文件传递上下文”；没有单独的“shared memory 存储”，共享部分是少数用户事实加文件。 [读过原文] 同上
- 复制 Bot（iPhone Duplicate）不带会话、学到的记忆和附件。 [读过原文] 同上
- 导入：Settings → General → Import 把其他助手里的记忆发给 primary Bot。 [读过原文] 同上

### Q4. 用量与成本的已知数据和官方回应
- 计量：用量记在 Cursor 账号上；X Subscription 上与 Cursor、Grok 共用每周用量池，超出后由预付 credit 覆盖；旧 Cursor 方案超出后按 on-demand 计费。 [读过原文] https://docs.x.ai/grok-bot/faq
- 发布文案（2026-08-11）称“Grok Bot 有自己的用量，与你的 Grok 和 Cursor 计划分开”；FAQ（当前）称 X Subscription 上是共享池。两处说法不同，读取时间不同。 [读过原文] https://x.ai/news/introducing-grok-bot vs https://docs.x.ai/grok-bot/faq
- 官方没有公开用量额度的具体大小（“Nobody publishes the size of the allowance”）。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-pricing
- 档位：X Subscription 的 Premium、Super、Ultra 含 Grok Bot，Plus 和 Free 不含；Super 和 Ultra 的每周池更大。 [读过原文] https://docs.x.ai/grok-bot/faq
- 价格（2026-08 数据，其后可能变）：Cursor Pro 20 美元/月、SuperGrok 30、Teams Standard 40/人、Pro+ 60、SuperGrok Plus 100、Teams Premium 120/人、Cursor Ultra 200。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-pricing
- 另一来源（2026-10-29）称 X Subscription 的 Premium 30 美元、Super 100、Ultra 200。 [二手转述] https://i10x.ai/news/grok-bot-agent-teams-chief-of-staff
- 官方回应 1（2026-08-24）：工程师承认问题、称在做效率改进；官方回应 2（2026-08-26）：重置所有用户周额度。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-pricing
- 官方回应 3：设置页提供“Use a usage limit reset”：一次性把周用量清零，用后需等待才能再用；无重置时可推荐朋友换取。 [读过原文] https://docs.x.ai/grok-bot/settings-and-notifications
- 如何停止超额扣费：X Subscription 关闭 Auto Top-up 或设每月附加用量上限；旧 Cursor 方案关闭 on-demand 或设 Monthly Limit。 [读过原文] https://docs.x.ai/grok-bot/faq
- 官方对已知问题的说明：例行任务限速错误“Automation run rate limit exceeded”有一个“已知问题，正在修复”，即使你自己的任务没超限也可能出现。 [读过原文] https://docs.x.ai/grok-bot/skills-routines-and-automations
- 社区控成本做法（均为转述、未验证）：例行任务限定工作时间；事件触发代替定时；协调者线程保持短；不要一上来分拣多年积压；在 Bot 电脑上装 Codex/Cursor 等 CLI 让重活走别的额度；先设账号级 on-demand 上限。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-pricing
- 官方 FAQ 提到“Pro 含每周用量”并建议先看 Usage 页；没有公布各用例的真实 token 成本，aibuilderclub 称“尚无人发布每个用例的真实 token 成本”。 [二手转述] https://www.aibuilderclub.com/blog/grok-bot-guide

## 未读到 / 未核实
- 打不开：x.com 全部文章（Akshay、Paul Klay、Krista 的 X 版、0xCodila、Nav 等）；`https://docs.x.ai/grok-bot/routines`（404）；`https://gtmnow.com/grok-bot-for-gtm-teams/`（403）。
- 未读原文：docs.x.ai 的 Plugins、Require Approval、Vault、create-a-team-bot 页面；security 页后半（read 输出只到第 300 行，余下 170 行未读）；aibuilderclub 的 `/grok-bot-templates`、`/who-owns-your-ai-agents` 等；Paul Klay 的原文（只有 aibuilderclub 转述）。
- 官方未找到：按 Bot 的预算或用量上限；Bot 自己的待办清单对象；官方的 board/handoff 文件规范（仅 Eric 的 Notion 指南）；独立验收或配置化输出闸门（aibuilderclub 称“文档中没有等价功能”）。
- 文档版本差异：aibuilderclub（8 月）称 Grok Bot 只有 macOS、Windows、iPhone，FAQ（当前）已列 Linux 和 Android；本报告以 FAQ 当前内容为准。
