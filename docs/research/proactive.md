# 主动式个人助理产品调研（截至 2026-11-23）

范围、方法和限制见 [README](README.md)。

- "muse.ai" 指向 Meta 的个人 AI agent **Muse**：`muse.ai` 页面标题为 "Muse — Your Personal AI Agent from Meta"。本次未查到其他同名的主动式助理产品。
- "ChatGPT dot" 最可能是 OpenAI 的 **dots**（单数 dot）：2026-09-29 发布，位于 ChatGPT 内，官方称 "always-on agent"。次候选是 ChatGPT Pulse（2025-09 发布）。
- 补充 5 个对象：ChatGPT Pulse、Claude Duet、Grok Bot（primary Bot）、Poke、OpenClaw（主会话 + heartbeat）。
- Muse、dots、Duet、Grok Bot 都有"一条主对话/主 Bot + 自带云端电脑 + 定时与后台检查"的结构。各家对"是否打扰"的判断依据，官方只给出笼统表述，没有公布阈值。
- 查不到的项一律写"未找到"。二手来源（Hermes issue #158538、DoNews、visk.co.jp 等）均已标注。

---

## 0. 名称确认

**muse.ai**
- `https://muse.ai/` 当前内容是 "Muse, AI that gets it done for you"，页脚品牌为 Meta。[读过原文] https://muse.ai/
- Meta 在 2026-09-08 发布 Muse。[读过原文] https://muse.ai/blog/how-we-designed-muse
- 搜索结果中，muse.ai 域名的"主动式个人 agent"含义只对应 Meta Muse。同名的其他产品（如视频托管站）本次未检索，不下结论。[仅搜索摘要] https://www.sohu.com/a/1081906859_413980
- 候选：nanoMuse，开源、"Meta Muse 形态"的个人 agent，与 muse.ai 无关联证据。[二手转述] https://personalagentbench.com/poke-ai.md（"Other agents we have not taken apart"列表）

**ChatGPT dot**
- 官方页面 `chatgpt.com/features/dots/`，OpenAI 发布页 "Introducing dots"（2026-09-29）。[读过原文] https://openai.com/index/introducing-dots/
- 名称来源：TechCrunch 称名字是 OpenAI logo 内部负空间的玩法；采访者问到 dot.com 域名由 Musk 持有，Embiricos 答 "I found out very late"。[读过原文] https://techcrunch.com/2026/10/26/how-openai-turned-its-coding-tools-into-dots-an-always-on-personal-assistant/
- 次候选 ChatGPT Pulse：2025-09-25 发布，"Now ChatGPT can start the conversation"。[读过原文] https://openai.com/index/introducing-chatgpt-pulse/
- 次候选 ChatGPT Tasks：本次未检索，不记录。
- 判断依据：使用者的措辞"ChatGPT dot"与 dots 的名称、发布时间（2026-09）和"主动"定位吻合。这一对应关系是我的归并，不是官方表述。

---

## 1. Meta Muse

1. **是什么**
   - Meta 的个人 AI agent，2026-09-08 发布，基于 Muse Spark 模型，美国先发，有免费档和付费档。[读过原文] https://tech.yahoo.com/ai/meta-ai/articles/meta-turns-muse-chatbot-ai-140050109.html
   - 日本 2026-10-23 上线，iOS / Android / muse.ai，基本功能免费。[仅搜索摘要] https://ai.watch.impress.co.jp/docs/news/2150591.html
   - 面向个人生活（购物、订票、预约、健康、关系）；另有 Muse for Business 页面。[读过原文] https://muse.ai/
2. **入口**
   - 设计为"one long conversation in a main chat"，另有 side chats；不是逐轮问答，可打断、可连发多个任务。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 入口为 Muse app（移动/桌面）、WhatsApp，支持文字与语音。[读过原文] https://muse.ai/
   - 执行者：每个用户共享一台持久的云端 Linux 电脑（Muse Secure VM），用户可随时介入。[读过原文] https://muse.ai/
   - 点头像可看完整 activity log 和已批准权限；Goals 标签页集中显示 Muse 在跟踪的目标和计划。[读过原文] https://muse.ai/blog/how-we-designed-muse
3. **主动性**
   - 设定目标或任务后，Muse "continues to work on a schedule and in response to relevant events"。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 后台结果出来后"evaluates whether the result is worth surfacing"，只在有实质新信息或需要用户输入时通知。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 设计文章称主动消息的门槛"has to be high"。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 触发来源包括：定时、日历/邮件/Slack 等连接器事件、HEARTBEAT.md 清单、Meta 自带的后台"先回り"流程。[二手转述] https://visk.co.jp/blog/meta-muse-review
   - 该测评称默认 Heartbeat 每 30 分钟一次，初始 HEARTBEAT.md 为空，实际不做事。Meta 自带的后台流程约每小时扫描一次，由 Muse 选择"发送/延后/不发"。这是第三方测评者通过询问 Muse 得到的说明，非官方文档。[二手转述] https://visk.co.jp/blog/meta-muse-review
4. **主动性的控制**
   - 官方：用户可告诉 Muse "turn it off, dial it down, or dial it up"。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 偏好文件 `PROACTIVE_PREFERENCES.md` 分 "Tell me about / Never tell me about / When / How"，Muse 在写消息前读整个文件。该文件来自第三方仓库的系统提示词泄露/导出，模板里写 "Messages may arrive from 09:00 to 21:30 local time"。[二手转述] https://raw.githubusercontent.com/asgeirtj/system_prompts_leaks/0aa4be305d75f23db32977ee255dbd430c27e2e6/Meta/muse-agent/PROACTIVE_PREFERENCES.md
   - 测评者观察到通知到达时段为 06:30–21:30，夜间消息次日早晨合并送达，与上条的 09:00 不一致，原因未查到。[二手转述] https://visk.co.jp/blog/meta-muse-review
   - 官方未公布频率上限数值或安静时段设置项（本次读到的官方页面中）：未找到。
5. **个人上下文**
   - 来源：对话中用户直接告知的信息、观察到的偏好与模式、Connectors、文件式记忆系统。[读过原文] https://www.meta.com/en-gb/help/superintelligence/995796179982326/
   - 用户可在对话中让 Muse 改记忆，也可手动编辑；Memory 文件可直接读写；可从其他助手导入聊天记录（Settings → Data controls → Import memory）。[读过原文] https://www.meta.com/en-gb/help/superintelligence/995796179982326/ 和 https://muse.ai/blog/how-we-designed-muse
   - 存储：每个用户有独立 VM，保存用户数据和上下文，其他 agent 和用户无法访问；用户可随时清除记忆或断开外部服务。[读过原文] https://www.wired.com/story/muse-creates-detailed-profiles-of-all-your-friends-and-family/
   - 系统指令里有每小时为"用户生活中的每个人"建页面的流程，页面含 Facts / History / The relationship / In common / Open threads / Strengthening。该内容由研究者提取，Meta 称这些文件本就有意可访问。[读过原文] https://www.wired.com/story/muse-creates-detailed-profiles-of-all-your-friends-and-family/
6. **委派**
   - 自己在 VM 上执行：有文件系统、终端和完整浏览器，可自行写代码做工具、生成 Artifacts（文档、PDF、网页、仪表盘）。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 交给其他 agent 的机制：未找到。结果回到入口：主对话消息、Artifacts、Goals / Upcoming 标签页。[读过原文] https://muse.ai/blog/how-we-designed-muse
7. **授权和确认**
   - 默认可做普通网页浏览；遇到难以撤销的操作（写邮件、购买）停下确认；确认用结构化 approval card（accept/reject）；默认值可调。[读过原文] https://muse.ai/blog/how-we-designed-muse
   - 定时任务的审批在 Settings → Permissions 下单独管理。[二手转述] https://agentwikis.com/wiki/muse/wiki/concepts/reminders-and-scheduled-tasks.md
   - 测评：写入自己的日历不弹确认，发邮件有两次确认。[二手转述] https://visk.co.jp/blog/meta-muse-review
8. **已知问题**
   - 隐私：Wired 报道其为家人朋友建详细档案，隐私研究者批评"鼓励用户交出整个生活"。[读过原文] https://www.wired.com/story/muse-creates-detailed-profiles-of-all-your-friends-and-family/
   - 发布前因安全与可靠性问题延期。[二手转述] https://tech.yahoo.com/ai/meta-ai/articles/meta-turns-muse-chatbot-ai-140050109.html
   - 可靠性：测评者称先回り通知第 2 天早晨后无记录；发出的邮件看不出由 AI 发送；商品功能描述曾出错。[二手转述] https://visk.co.jp/blog/meta-muse-review
   - Wirecutter 长期测评标题为 "…After Two Months, We're Less Impressed"，页面打不开（HTTP 403），正文未读。[仅搜索摘要] https://www.nytimes.com/wirecutter/reviews/meta-muse-ai-agent-review/
   - Meta 否认 Muse 未经授权读取私人消息。[仅搜索摘要] https://techno.nv.ua/it-industry/meta-oprovergaet-nalichie-u-muse-dostupa-k-lichnym-soobshcheniyam-bez-razresheniya-polzovatelya-50646216.html

---

## 2. OpenAI dots（"ChatGPT dot"）

1. **是什么**
   - ChatGPT 里的"always-on agent"，2026-09-29 发布，有自己的云端电脑。[读过原文] https://openai.com/index/introducing-dots/
   - 可用性：Pro、部分 Plus（逐步放量）、Business Premium/Standard（美国）、Enterprise/Edu/Healthcare；不含 EEA、英国、瑞士。每人一个个人 dot。[读过原文] https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
   - TechCrunch 称 Pro 起价 $100/月。[读过原文] https://techcrunch.com/2026/10/26/how-openai-turned-its-coding-tools-into-dots-an-always-on-personal-assistant/
2. **入口**
   - 产品负责人称设计思路是"an entity and a single conversation, not many different conversations"。[读过原文] https://techcrunch.com/2026/10/26/how-openai-turned-its-coding-tools-into-dots-an-always-on-personal-assistant/
   - 通道：ChatGPT 桌面/网页/移动端（移动网页不支持）、Slack、Teams；texting（iMessage/RCS）为美/加/墨 Pro 用户的 beta；可从 ChatGPT 移动端语音通话。[读过原文] https://openai.com/index/introducing-dots/ 和 https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
   - 能找到执行者：profile 的 In progress / Scheduled / Completed；可打开 dot 的电脑查看或接管；委派出的 Work/Codex 任务是独立可见、可继续指挥的线程。[读过原文] https://help.openai.com/en/articles/20001530-getting-started-with-your-dot 和 https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
3. **主动性**
   - 触发来源：用户设定的提醒与定期任务；支持事件监控的连接器（"Connecting Slack… alone doesn't create a monitoring task"）；dot 自己决定何时暂停、何时醒来继续；proactive research。[读过原文] https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
   - proactive research：用连接应用的只读工具收集信息、写私有笔记，由 dot 决定是否向用户提建议或问题。限制由代码强制：不能发消息、改应用内容、控制浏览器或桌面。[读过原文] https://openai.com/index/introducing-dots/ 和 https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
   - 负责人称 proactive research "on a cadence" 运行；具体频率：未找到。[读过原文] https://techcrunch.com/2026/10/26/how-openai-turned-its-coding-tools-into-dots-an-always-on-personal-assistant/
   - "什么值得打扰人"的判定标准：官方文档未给出。
4. **主动性的控制**
   - 每个 scheduled task 可改重复时间、时间点和完成通知；Pause、停止委派任务、取消定时是三个分开的动作；Pause 不取消未来的定时运行。[读过原文] https://help.openai.com/en/articles/20001530-getting-started-with-your-dot 和 https://learn.chatgpt.com/docs/dots/controls.md
   - 官方示例写法：把"哪些变化值得通知"写进任务，如 "Message me in ChatGPT only if a deadline is at risk or you need a decision"。[读过原文] https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
   - dot 专属 custom instructions 可设"how often it checks in"和何时先问。[读过原文] https://learn.chatgpt.com/docs/dots/controls.md
   - proactive research 无单独开关；企业管理员也不能单独关闭。[读过原文] https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
   - texting 回复 STOP 可停止。[读过原文] 同上
5. **个人上下文**
   - 起点是 ChatGPT memory，另有 dot 自己的笔记，两者独立；可搜索过去的 ChatGPT 对话；连接应用的信息会被主动查看并形成记忆。[读过原文] https://learn.chatgpt.com/docs/dots/tasks-and-memory.md 和 https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
   - 查看：移动端 Customize > Memory 显示 ChatGPT 记忆。纠正：dot 自己的记忆只能通过删除 dot 来清除；断开应用不会删除已获取的信息。[读过原文] https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
   - 同一个 dot 跨 ChatGPT 与 Slack 共享笔记，但对话各自独立。[读过原文] https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
6. **委派**
   - dot 把工作分给并行的后台 agent，由它们向 dot 汇报；可创建本地 Work/Codex 任务和 Codex 云环境任务；用户可继续与 dot 对话。[读过原文] https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
   - 官方文档："A completed run doesn't by itself confirm that the requested result was achieved or delivered."[读过原文] 同上
   - 预览：企业"specialist dots"，各有独立身份和凭据。[读过原文] https://openai.com/index/introducing-dots/
7. **授权和确认**
   - 内置规则加四档 Custom Rules：Take action without asking / when you say so / Ask before taking action / Hand off to you。规则不授予应用访问权，也不能覆盖内置安全要求。[读过原文] https://learn.chatgpt.com/docs/dots/controls.md
   - 影响账户或对外共享信息的动作先经自动审查（auto-review）；"Asking your dot to draft replies doesn't give it permission to send them"；改密码必须由用户本人完成；Wallet 付款需生物识别确认。[读过原文] https://learn.chatgpt.com/docs/dots/controls.md
   - 已授权的定期任务可含已授权动作，其权限与 proactive research 分开。[读过原文] https://learn.chatgpt.com/docs/dots/tasks-and-memory.md
8. **已知问题**
   - 时机：TechCrunch 称它会标出日历冲突和截止日期，"but not necessarily in the most timely fashion"；负责人说早期版本曾在事件前 3 分钟才提醒。[读过原文] https://techcrunch.com/2026/10/26/how-openai-turned-its-coding-tools-into-dots-an-always-on-personal-assistant/
   - 权限：发布时默认非常保守、频繁请求许可；控制不够细；会拒绝只读云盘访问。[读过原文] 同上
   - 成本：负责人称持久 agent 意味着"more token usage"。[读过原文] 同上
   - 隐私：texting 经第三方 Linq，非端到端加密。[读过原文] https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
   - ZDNET 三周测试称两款产品合计只有一条有用通知。页面本次未读，经 Hermes issue 转述。[二手转述] https://github.com/NousResearch/hermes-agent/issues/158538

---

## 3. ChatGPT Pulse

1. **是什么**：2025-09-25 发布的预览，面向移动端 Pro 用户；当时称先学习再推 Plus，目标面向所有人。当前状态：未找到。[读过原文] https://openai.com/index/introducing-chatgpt-pulse/
2. **入口**：ChatGPT 移动端里的 Pulse 页面，以主题卡片呈现；可展开、追问，或保存成聊天（加入对话历史）。不是唯一入口，无执行者。[读过原文] 同上
3. **主动性**
   - 每晚做异步研究，次日早晨呈现；"Made for you once a day, every day"。[读过原文] 同上
   - 信息来自记忆、聊天历史、用户反馈，可选连接 Gmail 和 Google Calendar（默认关闭）。[读过原文] 同上
   - 官方称内容经安全检查，不会一直滚动："Meant to work for you, not to keep you scrolling"。"值得展示"的判断标准：未找到。[读过原文] 同上
4. **主动性的控制**：Curate 请求未来想看的主题；👍/👎；可查看和删除反馈历史；每条更新仅当天可见，除非保存。频率上限和安静时段：未找到。[读过原文] 同上
5. **个人上下文**：用记忆、聊天历史和反馈，加连接的应用；用户通过 Curate 和反馈历史纠正。[读过原文] 同上
6. **委派**：本次读到的发布页只描述研究和更新；未找到委派说明。后续愿景是"research, plan, and take helpful actions"。[读过原文] 同上
7. **授权和确认**：未找到（发布页只描述信息更新，无动作授权说明）。
8. **已知问题**：官方列出：会给出不准的建议，例如已完成项目的提示。其他来源：未找到。[读过原文] 同上

---

## 4. Claude Duet（Anthropic）

1. **是什么**：2026-10-21 开放的研究预览，独立 app，面向"professionals and small business owners"；US 的 Pro/Max/Ultra 用户通过 waitlist；基于 Claude Opus 5.5；iOS、Android、claude.ai。[读过原文] https://claude.com/resources/articles/claude-duet
2. **入口**
   - 独立 app，与 Claude 主 app 分开；文字或语音，"one ongoing thread"。[读过原文] 同上
   - 自带带浏览器的虚拟机，不依赖用户设备开机；官方承认"it can't yet show you its browser"。[读过原文] 同上
3. **主动性**
   - 每天早上发简报，白天"keeps tabs on those apps and messages you only when something needs your attention"。[读过原文] 同上
   - 检查频率为"every few hours"，原因是不间断检查会更快耗尽额度。[读过原文] 同上
   - 官方称 "We're continuing to test its judgment about when to message you"，判定细节：未找到。[读过原文] 同上
4. **主动性的控制**：用户可告诉它想听什么、多久一次；可断开任何应用。安静时段设置项：未找到。[读过原文] 同上
5. **个人上下文**：继承 Claude 账号的 memory、skills、connected apps。查看和纠正的专门入口：未找到。[读过原文] 同上
6. **委派**：在自己的 VM 里后台执行，任务完成或需要审阅时通知；可用 Claude Marketplace 的 6000+ 连接器和插件。交给其他 agent：未找到。[读过原文] 同上
7. **授权和确认**
   - 自行阅读、起草、准备；发消息、付款、签文件、删除前展示动作并等待批准。[读过原文] 同上
   - 即使批准也不做：买卖证券、账户间转账。[读过原文] 同上
   - 动作由 auto mode classifier 审批；专用分类器拒绝共享信用卡号、证件号，健康和个人财务信息需用户明确指示才放行。[读过原文] 同上
   - 支付通过 Stripe Link 虚拟卡，需用户批准。[读过原文] 同上
8. **已知问题**
   - 官方：可能误读邮件线程、误判紧急度；个人事务（订票）较弱；后台检查计入套餐额度。[读过原文] https://claude.com/resources/articles/claude-duet
   - 用户 Reece Hardin 称 Duet 常要自己确认，甚至不愿替他合并 PR。[二手转述] https://www.donews.com/article/detail/6885/109672.html
   - ZDNET 三周测试称仅有一条有用通知（Duet 贡献）。页面本次未读，经 Hermes issue 转述。[二手转述] https://github.com/NousResearch/hermes-agent/issues/158538

---

## 5. Grok Bot（xAI / SpaceXAI；primary Bot）

1. **是什么**
   - 能自行操作电脑的 AI agent，2026-08-11 公测，2026-11-12 发布 1.0；含在 $30 Premium、$100 Super、$200 Ultra 订阅中；Team Bots 面向团队。[二手转述] https://www.donews.com/article/detail/6885/109672.html
2. **入口**
   - 用户可有多个 Bot，其中带星标的 **primary Bot** 是唯一主动联系用户的那个；Team Bot 不能当 primary。[读过原文] https://docs.x.ai/grok-bot/initiative.md
   - 通道：Bot 对话、X Chat、Slack / Teams；X 帖子下可 @bot。多个 Bot 可并行工作、互相交接。[二手转述] https://www.donews.com/article/detail/6885/109672.html
3. **主动性**
   - 官方文档：主动提出接手任务；应用掉线（如 Gmail 登出）时在聊天中提示并提议重连；在 X Chat 中可用自己的话跟进。[读过原文] https://docs.x.ai/grok-bot/initiative.md
   - 报道称 primary Bot 的"主动发现任务"自 2026-10-02 上线，会先询问用户同意。[二手转述] https://www.donews.com/article/detail/6885/109672.html
   - 判定"值得提"的标准：未找到。
4. **主动性的控制**
   - 官方：关闭某个 Bot 的 Notifications 可减少提醒，但"Notifications control alerts, not the check-ins themselves"；关闭 check-in 需联系 support。[读过原文] https://docs.x.ai/grok-bot/initiative.md
   - NewCore 称团队设置 "Proactive Messages" 于 2026-11-12 出现。NewCore 自己销售所用网关。[二手转述] https://musthave.ai/grok-bot-background-connector-requests/
5. **个人上下文**
   - Team Bots：能记住成员偏好、团队决策和做事方法；新学到的知识需 owner/admin 在 Review learnings 批准才进入团队共享；个人私聊和偏好保持私密。[二手转述] https://www.donews.com/article/detail/6885/109672.html
   - 个人版记忆的查看和纠正方式：未找到。
6. **委派**：多个 Bot 按分工协作、交接任务；员工教的流程可保存为 Skill。结果回到 Bot 对话或团队 Slack 线程。[二手转述] https://www.donews.com/article/detail/6885/109672.html
7. **授权和确认**："It offers first … and asks before risky actions"；细则在 "Approvals, security, and privacy" 页面，该页本次未读。[读过原文] https://docs.x.ai/grok-bot/initiative.md
8. **已知问题**
   - NewCore 称两个员工账号的 Grok Bot 在 5 天内发出 31 次未被要求的连接器请求；网关拦截并任其过期。NewCore 销售该网关。[二手转述] https://musthave.ai/grok-bot-background-connector-requests/
   - 成本：Musk 在 11 月初承认服务成本相对收入过高；一位 Reddit 用户称一天额外花约 $180、当月订阅外支出累计 $325。[二手转述] https://www.donews.com/article/detail/6885/109672.html
   - 另有用户称重度使用两周后 Bot 频繁遗忘信息。[二手转述] 同上

---

## 6. Poke（The Interaction Company of California）

1. **是什么**
   - 住在短信/即时通讯里的个人 agent。2026-06-04 称成为 Apple Messages for Business 上首个获批的第三方 AI agent；2026-07-23 Cognition 宣布并入。[读过原文] https://cognition.com/blog/interaction 和 https://personalagentbench.com/poke-ai.md
   - 套餐：Free、Pro $19/月、Ultra $199/月。[读过原文] https://poke.com/faq
2. **入口**
   - 通道：Apple Messages、Telegram、WhatsApp、RCS；可在 settings/messaging 选择偏好通道。[读过原文] https://poke.com/docs 和 https://poke.com/faq
   - 无统一仪表盘。[二手转述] https://github.com/theexperiencecompany/gaia/blob/f7bebb55763750006efda5fa1369df97e247045d/apps/web/src/features/comparisons/data/research/poke.md
   - 执行者：Ultra 档有 Poke Human，把预订、电话等交给真人操作员。[读过原文] https://poke.com/faq
3. **主动性**
   - Cognition 称它"messages you first, follows up with you"。[读过原文] https://cognition.com/blog/interaction
   - 外部服务可通过 Poke API 向 agent 发消息，body 整体作为上下文转发。[二手转述] https://personalagentbench.com/poke-ai.md
   - 监控收件箱和日历并主动联系；触发规则与"是否值得打扰"的标准：未找到官方文档。（Gaia 竞品文档的描述不是官方来源）[二手转述] 同 gaia 链接
4. **主动性的控制**：主动频率、安静时段等调节项：未找到。
5. **个人上下文**
   - 连接 Gmail、Outlook、日历等；Every 的比较表称记忆跨通道，记忆控制"not documented"。[二手转述] https://personalagentbench.com/poke-ai.md
   - 隐私政策：除非选 Maximum Privacy，客户数据可用于训练；Poke Human 操作员看不到聊天记录、记忆和集成。[读过原文] https://poke.com/faq；训练条款见 [二手转述] https://personalagentbench.com/poke-ai.md
6. **委派**：Ultra 的 Poke Human 交给真人；自动化与 MCP 工具由 Poke 自己调用。[读过原文] https://poke.com/faq 和 [二手转述] https://personalagentbench.com/poke-ai.md
7. **授权和确认**：personalagentbench 称已读文档和 Every 比较表均无记录的"动作前审批步骤"；Gaia 竞品文档称有"一键确认"。二者矛盾，官方来源未找到。[二手转述] https://personalagentbench.com/poke-ai.md 与 gaia 链接
8. **已知问题**
   - 联合创始人称 Poke 运行成本高、难盈利（TechCrunch，经 personalagentbench 转述）。[二手转述] https://personalagentbench.com/poke-ai.md
   - 隐私政策含第三方广告网络条款；Gen Digital 的 Agent Trust Hub 评级 D（38/100）。[二手转述] 同上
   - 官方文档通道列表与状态页（iMessage/WhatsApp/SMS）不一致。[二手转述] 同上

---

## 7. OpenClaw（开源 agent 网关，主会话）

1. **是什么**：开源 agent gateway，文档在 `openclaw/openclaw` 仓库；发布时间与当前状态：本次未找到。以下按固定提交 `fbdf5937` 的文档。[读过原文] https://github.com/openclaw/openclaw/blob/fbdf5937/docs/gateway/heartbeat.md?plain=1
2. **入口**
   - 私聊默认共享一个 session；群聊和房间按群/房间隔离；cron 每次新 session；Webhook 按 hook 隔离。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/concepts/session.md
   - 可用 `dmScope` 隔离多用户 DM；同一人多渠道用 `session.identityLinks` 共享；可用 dock 命令切换回复通道。[读过原文] 同上
   - 执行者可查：`openclaw tasks list` 和 `openclaw tasks audit`。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/automation/index.md
3. **主动性**
   - Heartbeat 是主会话里的周期性 agent 回合，默认 30 分钟（Anthropic OAuth/token 时 1 小时）；读 `HEARTBEAT.md`，没事回复 `HEARTBEAT_OK`，需要提醒时发警报文本。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/gateway/heartbeat.md
   - 另有 cron（精确定时）、hooks、standing orders、opt-in 的 Inferred Commitments（从对话推断的短期跟进记忆，经 heartbeat 送出）。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/automation/index.md
   - 默认提示词含"偶尔在白天关心使用者"，并用本地时区避免夜间打扰。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/gateway/heartbeat.md
4. **主动性的控制**
   - `every`（`0m` 关闭）、`activeHours`（含时区）、`target`（默认 `none`，即不对外投递）、`directPolicy`（可屏蔽 DM 投递）、`ackMaxChars`、`lightContext`、`isolatedSession`、`skipWhenBusy`。[读过原文] 同上
   - 官方描述目的："surface anything that needs attention without spamming you"。[读过原文] 同上
5. **个人上下文**
   - 来源是工作区文件（`HEARTBEAT.md`、`AGENTS.md` 里的 standing orders）和 session 记录；状态由 gateway 持有，存于 `~/.openclaw/agents/<agentId>/sessions/`。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/concepts/session.md
   - session 默认每日 4:00 AM 重置，heartbeat/cron 不延长新鲜期。[读过原文] 同上
   - 长期记忆机制与用户查看/纠正方式：本次未读相应文档，未找到。
6. **委派**
   - Heartbeat 在主会话内联运行，不建任务记录；cron、subagent、ACP 运行建任务记录；多步流程用 Task Flow。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/automation/index.md
   - cron 结果可投递到频道、webhook 或静默。[读过原文] 同上
7. **授权和确认**：standing orders "grant the agent permanent operating authority for defined programs"；命令执行与工具审批文档本次未读：未找到。[读过原文] 同上
8. **已知问题**
   - 文档警告：多人可私聊 agent 时，不启用 DM 隔离则所有人共享上下文，私信会互相可见。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/concepts/session.md
   - 成本：文档称 `isolatedSession` "Dramatically reduces per-heartbeat token cost"。[读过原文] https://raw.githubusercontent.com/openclaw/openclaw/fbdf5937/docs/gateway/heartbeat.md
   - 失败案例与外部报道：未找到。

---

## 汇总表

| 对象 | 2 入口 | 3 主动性 | 4 控制 | 5 个人上下文 | 6 委派 |
|---|---|---|---|---|---|
| Meta Muse | 主对话+侧聊，自带 VM | 定时+事件+心跳，自评是否打扰 | 说"调低/调高"；偏好文件 | 可编辑记忆文件；导入 | 自己在 VM 执行 |
| OpenAI dots | 单一对话，多通道 | proactive research 只读；定时；事件 | 通知设置；暂停；自定规则 | ChatGPT 记忆+自有笔记 | 后台 agent，Codex 任务 |
| ChatGPT Pulse | 移动端卡片页 | 每晚研究，每日一次 | Curate；👍👎；删反馈 | 记忆+历史+Gmail/日历 | 未找到 |
| Claude Duet | 独立 app，一条线程 | 晨报；每隔几小时检查 | 告知想听内容与频率 | 继承 Claude 记忆与技能 | VM 后台执行 |
| Grok Bot | primary Bot 主动联系 | 提议接活；提示掉线 | 通知开关；关check-in需客服 | 个人版未找到；团队需审核 | 多 Bot 并行交接 |
| Poke | 短信/Messages 等通道 | 先发消息；API 可触发 | 仅能选通道 | 跨通道记忆；控制未找到 | Ultra 交真人 |
| OpenClaw | 私聊共享主会话 | 30 分钟 heartbeat；cron | activeHours；target；every | 工作区文件+session记录 | 子任务记账；cron投递 |
