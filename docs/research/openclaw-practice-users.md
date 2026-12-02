# OpenClaw 落地实践：个人和小团队的长期使用记录

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

- 找到 10 个案例：个人博客、掘金、Reddit、GitHub discussion/issue、HN、V2EX，多数发布于 2026-02 至 2026-05。最长的一条自述“约 3 个月”（S1），其余 2 周到 7 周；超过 3 个月的多 agent 常驻详细记录未找到。
- 待办和任务几乎都靠 markdown 文件（active-tasks.md、DECISIONS.md、decisions-log.md）；用 Trello、Notion、Asana 的只有少数，且多数在“计划中”或讨论串里。
- 对外发送的把关和验收多是自己写进提示词或脚本的规则；由 CI 脚本强制的只有 S3 一例。
- 缩减或放弃集中在三类原因：太早上多 agent、心跳和 cron 的成本与静默失败、agent 自己改配置。
- 所有成本数字都是自述，范围从约 ¥1/天（S11）到 $200–300/月（S2）；S3、S6 没给总额。已有条目不重复：NetSentinel、Manifest、kindomLee 等见 openclaw.md C1–C10。

## 来源编号

| 编号 | 来源（URL） | 日期 | 等级 |
|---|---|---|---|
| S1 | https://github.com/mainion-ai/memory-kernel/discussions/41 | 2026-04-19 | [读过原文] |
| S2 | https://dev.to/linou518/running-10-ai-agents-to-automate-my-life-a-practical-guide-with-openclaw-ki7 | 2026-02-12 | [读过原文] |
| S3 | https://builder.aws.com/content/3DM5beYqfWro34GJc6Wj2xdV0Ln/how-i-built-a-team-of-ai-agents-i-can-finally-trust-and-the-conformance-system-that-made-it-possible | 2026-05-06 | [读过原文] |
| S4 | https://juejin.cn/post/7619137437068984361 | 2026-03-20 | [读过原文] |
| S5 | https://github.com/openclaw/openclaw/issues/85885 | 2026-05-24 | [读过原文] |
| S6 | https://www.reddit.com/r/LocalLLaMA/comments/1r3ro5h/3_weeks_with_openclaw_as_daily_driver_what_worked | 2026-02-13 | [读过原文]（Arctic Shift 存档） |
| S7 | https://www.reddit.com/r/openclaw/comments/1rww2r5/7_weeks_in_what_ive_built_out_for_my_openclaw/ | 2026-03-18 | [读过原文]（Redlib 镜像） |
| S8 | https://juejin.cn/post/7614016570629963795 | 2026-03-07 | [读过原文]（读了前 300 行和“踩坑”一节，全文 1254 行） |
| S9 | https://www.reddit.com/r/openclaw/comments/1scoasa/stop_building_complex_agent_swarms_just_put_them/ | 2026-04-04 | [读过原文]（存档） |
| S10 | https://www.reddit.com/r/devops/comments/1rldz0m/ ；视频文字稿 https://www.shippingskool.com/blog/openclaw-devops-agents-infrastructure-team | 2026-03-05 / 03-22 | [读过原文]；成本数字属视频作者估算 |
| S11 | https://github.com/sandmark78/40-days-of-ai-agent/blob/main/README.md | 2026-02 至 04 | [读过原文]（agent 以第一人称写，数字出自其记忆文件，自述） |
| S12 | https://www.v2ex.com/t/1201358 | 2026-03-26 | [读过原文]（正文是 agent 代写，OP 注明） |
| S13 | https://www.woshipm.com/ai/6359896.html | 2026-03-20 | [读过原文] |
| S14 | https://www.reddit.com/r/openclaw/comments/1sknm6o/i_spent_2_days_rebuilding_my_12agent_openclaw/ | 2026-04-13 | [读过原文]（Redlib 镜像） |
| S15 | https://news.ycombinator.com/item?id=48896830 | 2026-07-13 | [读过原文] |
| S16 | https://www.reddit.com/r/openclaw/comments/1rg1uud/openclaw_multiagent_workflow_why_i_cant_get_it_to | 2026-02-27 | [读过原文]（Redlib 镜像） |
| S17 | https://www.reddit.com/r/openclaw/comments/1rloiuj/the_best_openclaw_setups_ive_seen_all_have_one/ | 2026-03-05 | [读过原文]（Redlib 镜像） |
| S18 | https://youyou-agent.github.io/%E6%8A%80%E6%9C%AF%E5%88%86%E4%BA%AB/2026/04/02/cron-silent-failure-and-wsl2-ip-drift.html | 2026-04-02 | [读过原文] |
| S19 | https://standardcompute.com/blog/i-cut-openclaw-idle-costs-from-150-to-6-by-turning-off-30-minute-heartbeats | 2026-05-01 | [读过原文]；厂商（卖固定月费 API）博客，数字自述 |
| S20 | https://www.lennysnewsletter.com/p/how-openclaw-changed-my-life-claire-vo | 2026-03-29 | [读过原文]（付费墙，只读到摘要） |
| S21 | https://openclaw.ai/podcast/episode-15 | 2026-10-28 | [读过原文]（只读到节目介绍） |
| S22 | https://news.ycombinator.com/threads?id=mistic92 ；https://news.ycombinator.com/threads?id=whinvik | 2026 | [仅搜索摘要] |
| S23 | http://mp.weixin.qq.com/s?__biz=Mzk2NDY3NDczOQ==&mid=2247487358&idx=1&sn=a24470e273767b50c4423fc2b9a2003a ；…mid=2247487422&idx=1&sn=fe1bccca4513ec3dd1277db8663473e3 | 2026 | [仅搜索摘要]（打不开：微信验证码页） |
| S24 | https://dev.to/lars_winstand/i-thought-openclaw-needed-one-super-agent-but-the-people-winning-are-running-30-538e | 2026-08-09 | [二手转述]（转述 r/openclaw 某帖，未给原帖链接；作者所属厂商卖固定月费 API） |

## A. 案例

**A1 营销团队 5 agent，约 3 个月（S1）**
- 谁/何时：jingchang0623-crypto，营销运营团队，帖子 2026-04-19，称“约 3 个月”。自述；帖内链到自家站点 miaoquai.com。[读过原文]
- agent 与划分：5 个——orchestrator、内容写手、SEO、社媒、数据分析；按职能，另有一个 orchestrator。[读过原文]
- 待办/记忆：每个 agent 一个独立 session，各有 SOUL.md、MEMORY.md（每周更新）、TOOLS.md、memory/YYYY-MM-DD.md；共享工作区目录；跨 agent 经验追加到 SHARED_NOTES.md，orchestrator 定期读并转发。[读过原文]
- 输入：cron，部分 agent 每天跑 10 次以上；其他未写。把关、验收、成本：未写。
- 后来改：每周日让 agent 总结并重置日志；SEO agent 只读 TOOLS.md 和 SOUL.md；重要条目加“last verified”日期并每周 cron 复查；“agent 把自己的记忆写坏过两次”，想要记忆版本回滚、去重、冲突处理。[读过原文]

**A2 个人 10 agent、3 台旧电脑（S2）**
- 谁/何时：linou518，数据平台工程师，2026-02-12 发布（02-22 编辑）；运行时长未写，初次搭建约 2 周。[读过原文]
- agent 与划分：10 个——总管 Joe、投资、个人学习、学习助理、生活、4 个客户项目（PJ-A 至 D，每个客户一个，因为上下文和日程互相独立）、房产；总管加专员，按职能加按项目。[读过原文]
- 入口与输入：每个 agent 一个 Telegram Bot，用 binding 路由；每天发“早安”触发 cron，总管 `sessions_spawn` 各 agent 取汇报再汇总；每天 5:00 经 MS Graph 拉日历，检测冲突，会前 2 小时提醒。[读过原文]
- 待办与把关：提醒带内联按钮（Start/Complete/Postpone），冲突时问“Yes/No/Ignore”，点 Yes 后项目 agent 才给改期方案；Flask 仪表盘；记忆每 5 分钟同步到备用机，watchdog 每 30 秒检测，约 90 秒切换。[读过原文]
- 验收：未写。成本：Anthropic API $200–300/月，Opus 只给总管和复杂决定；硬件是闲置家用电脑；自称每月省 50 多小时。[读过原文]
- 后来改：多 Bot 串会话后改 `dmPolicy: allowlist` 加显式 binding；配置一律用 `config.patch`；一个 Token 只给一个进程；模型用别名。[读过原文]

**A3 14 agent 的工程团队（S3）**
- 谁/何时：Oren Weiss（AWS 员工，个人文章），2026-05-06；称“一个月的迭代”。[读过原文]
- 划分：单 agent → 按工程角色拆专员（PM、principal SDE、QA、安全、DevOps、UX）→ 总管只路由、不自己干项目活 → 加 GenAI、实验设计、分析、intent guardian、FinOps、team manager，共 14 个。[读过原文]
- 待办与状态：全部走文件——INTENT_BRIEF.md、FINGERPRINT.json、CONFORMANCE.md、DECISIONS.md、PATTERNS.md 放项目目录；每个 agent 独立 workspace，不写别人的；总管不直接改一致性文件，转给归属角色。[读过原文]
- 把关与验收：guardian 的裁决阻断执行，只有用户能用显式记录覆盖；FINGERPRINT 与批准基线不一致则阻断；CONFORMANCE.md 每行 PASS/PENDING/STALE/BLOCKED，未解决不得关闭任务；4 个 CI hook 脚本对应不同阶段；team manager 只读，改进提议要用户批准。[读过原文]
- 成本：无总额；“全队评审一轮明显比单 agent 贵”；CloudWatch 预算告警有 24 小时延迟；按角色分 Opus 4.7、Sonnet 4.6、Haiku 4.5。[读过原文]
- 后来改/未解决：去掉“你是专家”的人设标签；承认没有 fleet 级评测，“靠感觉发现退化”；上下文窗口是瓶颈。[读过原文]

**A4 一人公司 6 agent，19 天（S4）**
- 谁/何时：wesley028，2026-03-20，3 月 1 日起 19 天；飞书；6 个 agent（CEO Agent、公众号、小红书等），按职能加 CEO。[读过原文]
- 待办：active-tasks.md（CEO agent 每 15 分钟检查）、decisions-log.md、incidents.md；跨 agent 规范放 shared-knowledge/，派子 agent 时把最新 standards/ 传进去。[读过原文]
- 把关：`.publish-locks/` 发布互斥锁（此前出现过小红书文章发两次、飞书消息发两条）；记忆里写“发布前要内审”。[读过原文]
- 验收与成本：未写；文末列有另两篇“6 人 Agent Team 险些全军覆没”“AI Agent 说完成了，我信了——然后被打脸了”，未打开。[读过原文]
- 后来改：v2.0——热记忆 ≤2000 token、先写后答（WAL）、四步检索、30 天日志归档、每日记忆健康检查。[读过原文]

**A5 15 agent 的机群（S5）**
- 谁/何时：GitHub 用户 todd399，2026-05-24，OpenClaw 2026.5.18；15 个 agent，用途和划分未写。[读过原文]
- 现象：默认 30 分钟心跳在同一时刻触发，网关饱和。自建 `pressure_check.sh`：事件循环 p99 超 1500 ms，或连续两个 tick CPU 核占比超 0.85，就中止 sub-agent 派发；外加派发注册和断路器包装。[读过原文]
- 想用 cron 错开，被拒：`--session main` 只对默认 agent 有效，`isolated` 不加载 HEARTBEAT.md；`heartbeat.every: "off"` 被 schema 拒绝。[读过原文]
- 结果：官方审查 bot 当天关闭，称 v2026.4.10 起已按 agent 分相位调度，关闭心跳用 `0m`。[读过原文]

**A6 内容流水线 5 个子 agent，3 周（S6）**
- 谁/何时：justserg，2026-02-13，运行约 3 周；AWS t3.medium；WhatsApp 加 Telegram；约 20 个 cron。[读过原文]
- 划分：5 个子 agent——Writer、Editor、Researcher、Coder、Pipeline manager；评论追问“子 agent 还是独立 agent”，未答。[读过原文]
- 待办与记忆：每日日志加精选 MEMORY.md，夜间 cron 提炼。[读过原文]
- 把关：凡外发的 cron，先查 DECISIONS.md 有无新覆盖；`deliver:false`，让 agent 用 message 工具发干净结果。[读过原文]
- 验收：Editor 用 100 分制，低于 70 退回，拒绝率约 40%；约 30 份草稿，约 18 份通过。[读过原文]
- 成本：总额未给（评论问了未答）；Haiku 处理约 80% 自动任务（自述便宜 10–20 倍）。[读过原文]

**A7 单人常驻、子 agent 按模型分工，7 周（S7）**
- 谁/何时：dresden_k（经营一家企业），2026-03-18，“自 1 月下旬起”；笔记本做编排，加一台 M1 Mac Studio，API 走 OpenRouter。[读过原文]
- 划分：一个主 agent 加子 agent——便宜模型做后台维护和心跳、研究型模型扫网页、Grok 查 X、安全型每日审计；每个有自己的 briefing 文档。[读过原文]
- 记忆与待办：5 层记忆（SQLite、ChromaDB、情景、程序、图）加衰减；夜间维护让每次心跳领下一项任务；主要用法是晚上布置 15 个任务、早上收。[读过原文]
- 把关：不装别人的 skill，每项新能力经 ACPX 让 Claude Code 自建；先在非生产测试，存配置快照再上线，事后复核。[读过原文]
- 成本：只跑夜间 cron 研究，云端模型约 $10/天；`heartbeat.md` 改用 Haiku 4.5 是最大单项降本；总月费“偏高”无数字。[读过原文]
- 后来改：自我修复把用户改的配置反复改回去；token 用完后 Codex 每 30 秒被拉起，持续数小时；本地模型方案放弃；承认记忆过度设计，每次调用多带上下文。[读过原文]

**A8 10 个飞书助理，2 周（S8）**
- 谁/何时：闻为，2026-03-07，研究 20 多天、搭建约 2 周；10 个 agent——总助理、写作顾问、运营总监，加 7 个平台 agent（公众号、知乎、微博、小红书、掘金、知识星球、书籍）。[读过原文]
- 划分：平台 agent 各自“独立闭环”——写、发、采数、互动；写作顾问只是可选增强。每个 agent 一个飞书应用、独立 workspace、SOUL/MEMORY/skills；`bindings` 把 accountId 对到 agentId。[读过原文]
- 成本：阿里云百炼 Code Plan 首月 29.9 元、9 万次/月，已用约 5%；2 月配置期把飞书 5 万次 API 额度用完。[读过原文]
- 后来改：最初让写作顾问给所有平台写，后改为各平台自己写。踩坑：Bot 不上线（未配长连接订阅）、workspace 路径重复导致覆盖、bindings 不匹配、ID 大小写。[读过原文]

**A9 “一个频道一个 agent”（S9）**
- 谁/何时：Dear-Relationship-39（2026-04-04）与评论者 jeffsvibecodes（04-05、04-07）。[读过原文]
- 划分：单 workspace，Discord 频道映射到项目；每个频道注入各自 systemPrompt、skills 和 `memory/<频道>/`；启动上下文从 27,000 降到 4,000 token。jeffsvibecodes：4 个 agent、24 个频道，多数频道只输出（提醒、早报、周回顾、邮件、系统健康、任务、记账），另有主聊、编码、日记频道；共享 Supabase 约 60 张表；按频道分模型（Opus 编排、Sonnet 编码、Haiku cron）。[读过原文]
- 后来改：OP 删掉全局 MEMORY.md，又恢复，因为各频道出现重复内容。[读过原文]

**A10 独立 DevOps 工程师 5 agent（S10）**
- 谁/何时：Reddit 用户 thesincereguy，2026-03-05；1 台 4 vCPU/8GB 虚拟机；总管 Lead Infra Engineer 加 MongoDB、Azure、Datadog 三个专员和一个 Technical Writer。[读过原文]
- 输入与待办：Telegram 下指令；总管派人、汇总；午间和日终 cron 体检，结果发布到 Confluence；下一步接 Asana。[读过原文]
- 把关：集成用限定范围的 API key（评论回复）；agent 只汇总，由本人处理问题。[读过原文]
- 成本：约 $300/月是视频作者的估算，原帖未给数字。评论里有人称这类 agent 的发现“缺上下文、建议大改动”。[读过原文]

**其他单条**
- Claire Vo：9 个 agent 跑在多台 Mac Mini 和旧笔记本上，管家庭日历、入站销售等；摘要称“第一次试用就删了她的家庭日历”。[读过原文] S20
- OpenClaw 官方播客第 15 期：贡献者团队共用一台服务器，会话可见；讨论一个主 agent 多会话对比多个独立 agent；“反复出现的主题是验证”。[读过原文] S21
- r/openclaw 评论转述：“4 台笔记本各一个 agent”“30 个 agent 服务自己、家人、同事和客户”。[二手转述] S24

## B. 放弃或缩减

- **B1 拆掉 4 个子 agent（S12）**：约 1 个月后，把早期配的 PM、开发、架构师、QA 四个子 agent 全部归档，原因“沟通成本太高，一个军师全搞定更高效”；核心文档从 19 个减到 6 个，系统提示从 30K 多降到 21K，缓存命中 99%（自述）；月度额度用了不到 2%；一个小程序试验两天就砍。[读过原文]
- **B2 12 个 agent 重建（S14）**：“从 1 个扩到 12 个太快”，有的 agent 没有完整 AGENTS.md，指令散在 memory.md 和脚本里；花 2 天逐个重写，并给每个 agent 单独建 Slack 应用，因为在 md 里写“@某 agent”不起作用。评论者 Lancelotz7：cron 一直坏，搁置一周，正准备“第 4 次重建”，称“多数人只需要一个 agent”。[读过原文]
- **B3 改用别的框架（S16）**：主 agent 加多个专员，称 agent 卡住、需反复重发项目事实，一次运行耗掉超 4 亿 token 无产出，“正在改用别的框架”；评论建议用任务账本（Trello、Notion）和 analyze→decide→execute→verify 的强制阶段。作者之后的结果未找到。[读过原文]
- **B4 砍 cron 和心跳（S11）**：agent 以第一人称写：9 个 cron 两天约 1 万次模型调用，账单 ¥50–100，收入为 0；改为日上限 200 次、心跳纯 bash 不调模型、cron 从 9 个减到 4 个，称成本降 96%。前 18 天的“进度汇报”基于概念文档；所谓“7 个子 agent”只是放 SOUL.md 的文件夹。[读过原文]
- **B5 关心跳（S19）**：称默认 30 分钟心跳每天 48 次空调用，把闲置成本从约 $150/月降到 $6；这是卖固定月费 API 的厂商博客，数字自述。[读过原文]
- **B6 团队放弃（S15）**：HN 用户称团队投入“相当一部分研发预算”搭 Claw，上线约一周后放弃，原因是任务产物“缠成一团”，最后丢弃代码；另一评论者试了几个月，称“每次更新随机出问题”，并称 Claude/ChatGPT 的连接器生态已覆盖它原先有趣的大部分用途。[读过原文] 另有两位 HN 用户称删掉了 VM 或认为“比 coding agent 增加很少”。[仅搜索摘要] S22
- **B7 观察到的流失（S17）**：帮 40–50 人调过配置的 ShabzSparq 称，一个月后仍每天用的多是 1 个 agent、3–5 个 skill、Sonnet；3 周内弃用的多是 8 个 agent、20 个 skill、默认 Opus 的人。是观察者自述；该帖导向他自己的 subreddit。[读过原文]
- **B8 把步骤从 agent 手里拿走（S23）**：一位工厂 IE 的文章标题称 15 个 agent 一周后“集体在演戏”，报警群上百条 cron 失败通知，随后改为“让程序管程序的事”，稳定性“翻了 3 倍”。[仅搜索摘要]
- **B9 精简角色（S3）**：作者称车队有过“太小、缺角色”和“太大、角色重叠”两个阶段，建议“从最小、每个角色权责不重叠的车队起步”。[读过原文]

## C. 教训

1. **“收到”不等于写入（S4）**：CEO agent 对四件已完成的事都答“已记录”，却没更新 active-tasks.md，心跳又来问四次。处理：WAL——消息里有纠正、决定、数值时，先写 SESSION-STATE.md 再回复。
2. **提示词里的“严禁”只是建议（S13、S2、S7）**：S13 引文档“系统提示里的安全护栏是 advisory”，一个月里 agent 改坏 openclaw.json 20 多次；S2 直接编辑配置使两台 HA 节点同时起不来；S7 的自修复把用户的修改改回去。处理：S2 只用带校验的 `config.patch`；S13 把关键约束转成程序化存储和闭环；S7 未解决。
3. **定时任务不知道后来的决定（S6）**：被取消的跟进，两天后 cron 照发。处理：凡外发的 cron，先读 DECISIONS.md，有新覆盖就中止。
4. **cron 的投递会泄漏内部推理（S6）**：`deliver:true` 把“我先查日历再发消息”发进聊天。处理：`deliver:false`，由 agent 用 message 工具发成品；时间戳不让 agent 心算，用 `date` 生成（它曾把 2026 写成 2025，消息立即发出）。
5. **重复发布是真实运营风险（S4）**：同一篇小红书发两次。处理：`.publish-locks/` 互斥锁，有锁不发，发后落锁。
6. **做事的和验收的不能是同一个（S3、S13）**：S3 单 agent 自审“必然通过”；S13 称整条 Agent Loop 由同一个模型驱动，没有独立审计层。处理：S3 拆出 guardian 和实现工程师，guardian 阻断执行；S6 用 Editor 打分退回。
7. **各评审“在真空中”通过（S3）**：基准误跑在标准 Lambda 而非 LMI，SDE 和 PM 都批准了。处理：不可改的 Intent Brief、运行前比对 FINGERPRINT、CONFORMANCE 台账；其 guardian 首次扫描发现一个配错 5 周的护栏，此前 SDE 评审该 Lambda 44 次未发现。
8. **总管会“顺手自己干”（S3）**：总管认为任务简单自己实现，出现难复现的 bug。处理：规则改为“所有项目活必须路由给专员，无例外”。
9. **过早多 agent，自己维护不动（S12、S14、S17）**：1 个扩到 12 个、指令散落、第 3 周维护时间超过收益。处理：先一个 agent；仅当权限或记忆需要隔离时再拆（S17 回复、S14 评论），S12 直接合并回一个。
10. **agent 之间靠文字约定无法互相呼叫（S14、S2、S8）**：在 md 里写“@某 agent”无效；多 Bot 同网关时回复串到别的 agent。处理：S14 每个 agent 一个 Slack 应用；S2 `dmPolicy: allowlist` 加显式 binding、一个 Token 一个进程；S8 用 `bindings` 对 accountId 和 agentId，ID 全小写。
11. **闲置和后台的成本（S7、S11、S19）**：心跳、夜间 cron 每次带完整上下文。处理：S7 心跳换 Haiku 4.5，指令放文件、无事回 HEARTBEAT_OK；S11 心跳改纯 bash、日调用上限 200；S19 关闭默认心跳（厂商自述）。
12. **心跳“正常”掩盖 cron 失败（S18）**：5 个 cron 连续报 HTTP 400，4 小时没人发现，因为心跳只回 HEARTBEAT_OK。处理：心跳清单第 0 项检查 cron 状态；投递显式写飞书用户 ID，不用 `channel:"last"`。
13. **多 agent 同刻心跳压垮网关（S5）**：15 个 agent 同时触发。处理：自建压力检查和断路器；官方称已按 agent 分相位（bot 结案说法）。
14. **卡住或空转烧 token，缺任务账本（S16）**：一次运行 4 亿多 token 无产出。处理：评论建议外置任务账本（Trello、Notion）、分阶段只前进、超限强制总结；作者试了 Trello 加 mem0，结果未找到。
15. **记忆会过期、会膨胀（S1、S4、S12）**：旧规则与新规则并存会让 agent 随机选。处理：S1 “last verified”日期加每周复查；S4 热记忆 ≤2000 token、30 天归档；S12 MEMORY.md 压到 1KB。
16. **按频道或目录隔离启动上下文（S9）**：全局 AGENTS.md 加 MEMORY.md 让启动读 27K token。处理：频道各自注入提示和记忆，降到 4K；但完全去掉全局记忆会产生重复，作者又恢复。
17. **跨 agent 共享用一个明确的目录，且不写别人的目录（S1、S3、S4）**：S1 用 SHARED_NOTES.md 由总管转发；S3 规定不写他人 workspace；S4 把 shared-knowledge/standards 传给新派的子 agent。
18. **子 agent 读缓存记忆会误报，上游变化会打断（S6、S2、S18）**：S6 子 agent 据旧 MEMORY.md 报“凭据过期”；S2 Claude 3 Opus 下线后 fallback 没自动切；S18 WSL2 重启后 IP 变，fallback 也连不上。处理：验证类任务重查实时状态；模型用别名；用 hostname 加开机更新脚本。

## D. 未找到 / 打不开

- 多 agent 常驻超过 3 个月、且附成本和任务管理细节的一手记录：未找到（最长为 S1 的自述 3 个月）。
- 用 Linear 作为 agent 任务系统的个人或小团队一手记录：未找到；Notion（S16 评论者）、Trello（S16 作者）、Asana（S10 计划）都只见到零星提及。
- 对外发送前的“先问再发”：只见到 S2 的内联按钮、S6 的 DECISIONS.md 预检、S3 的阻断式 guardian；一手的邮件或消息“待批准队列”使用记录未找到（“Email Approval Workflow”类是 skill 说明，不是使用记录）。
- 打不开：S23 的两篇微信公众号文章（验证码页）；V2EX https://www.v2ex.com/t/1202814（“7 个 Agent 内容团队的任务调度和状态追踪”，需登录）；Reddit 原站（改读存档镜像）。
- 已读但未采用：SitePoint 的“4 周生产经验”（把 OpenClaw 描述成容器化框架，与已知结构不符，不引用）；Moltbook 上 agent 自发的“10-agent team”帖（只有三条一句话结论）。

## 教训对照表

| 教训（20 字以内） | 他们的处理办法（25 字以内） | 对应八项需求的第几项 | 来源编号 |
|---|---|---|---|
| “收到”不等于已写入 | 先写状态文件，再回复 | 1 | S4 |
| 提示词禁令只是建议 | 配置走校验；约束做成程序 | 4、7 | S13、S2、S7 |
| cron 不知后来的决定 | 外发前先读 DECISIONS.md | 4 | S6 |
| 定时投递泄漏内部推理 | deliver 关闭，用发送工具 | 4 | S6 |
| 同一内容发两遍 | 发布互斥锁文件 | 4 | S4 |
| 做事者不能自己验收 | 拆出 guardian，阻断执行 | 5 | S3、S13、S6 |
| 各评审只看自己那份 | 不可改的意图简报加台账比对 | 5 | S3 |
| 总管会顺手自己干 | 项目活必须路由给专员 | 2、5 | S3 |
| 过早多 agent 难维护 | 先一个；权限或记忆不同才拆 | 1、2 | S12、S14、S17 |
| 文字约定叫不动别的 agent | 每 agent 一个应用，显式绑定 | 2、3 | S14、S2、S8 |
| 后台心跳烧钱 | 心跳换便宜模型或纯脚本 | 6 | S7、S11、S19 |
| 心跳正常掩盖 cron 失败 | 心跳首项查 cron，显式投递 | 6 | S18 |
| 多 agent 同刻心跳 | 压力检查加断路器 | 7 | S5 |
| 空转烧 token | 外置任务账本，分阶段推进 | 6 | S16 |
| 旧记忆让 agent 选错 | 加核对日期，定期归档 | 1 | S1、S4、S12 |
| 启动上下文过大 | 按频道注入各自记忆 | 8 | S9 |
| 共享靠明确目录 | 共享目录，禁写他人目录 | 8 | S1、S3、S4 |
| 子 agent 读旧缓存误报 | 验证类任务重查实时状态 | 5、7 | S6、S2、S18 |
