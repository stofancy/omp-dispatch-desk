# OpenClaw 和 Hermes Agent：迁移、弃用和对比的使用者记录

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

- 找到 6 条 OpenClaw→Hermes 迁移记录、6 条迁回或改用别的方案的记录、多条同时使用两者的记录；全部为个人自述，没有一条是跨月的运行日志。
- 迁移的主因是“OpenClaw 升级后东西坏了、要自己修”和“记忆不可靠”；迁回或放弃的主因是“Hermes 长对话变差、token 更多”“升级后 OpenClaw 又稳了”，以及上游订阅政策变动。
- 官方迁移工具把 cron、多 agent 绑定、插件只归档不迁移，且汇报为成功：见 Hermes issue #131863（24 个定时任务变 0）、#8502（2.2GB 变 1.8MB）。
- 对比文章在成本、CVE、社区规模上互相矛盾（Hermes 省 50% token vs 多耗 1.75–2.4 倍）；阿里云一篇文章称网上对比表一半数据是错的。
- 同时使用者的分工方向不一致：有人让 OpenClaw 编排、Hermes 执行，也有人反过来；唯一重复出现的是“一方负责维护另一方”。

## 读取说明
- Reddit 全部经 safereddit.com 镜像读取（Reddit API 不可用），帖子日期和赞数取自镜像。x.com、zhuanlan.zhihu.com、chris.place 返回 403，打不开；腾讯云 2655397 号文章正文未取到，未采用。
- 标“厂商自述”的来源：Kilo（卖托管 OpenClaw）、Chickpea（自家竞品）、Alibaba/Higress（HiClaw）、OpenClaw 与 Hermes 官方文档/博客、ofox 与 4sapi（API 网关）、Standard Compute（API 服务）。
- 本文来源编号 S1–S37 见文末“来源索引”（部分在正文首次出现处直接带 URL）；对照表的“来源编号”指这些编号。

## 1. OpenClaw → Hermes 的迁移记录（6 条）
- **S1 袁锐钦，2026-04-22，非程序员，手工搬迁约 24 小时。**
  - 原因：OpenClaw 用了三周，“今天踩的坑明天还得重教”，没有自改进。
  - 解决了：第一次发布公众号后 Hermes 自动总结成技能，第二次直接按上次参数走。
  - 新问题：`read_file` 带行号写回污染 36 篇文章；bun 报 `UNKNOWN_CERTIFICATE_VERIFICATION_ERROR` 改用 npm；Playwright 路径写死 Linux；技能里硬编码 AppID/AppSecret 需改成 `.env`；飞书 WebSocket 重连只试 1 次、断线无通知，改用 crontab 每 10 分钟 healthcheck。
  - 丢了：删掉 2 个重复/空壳技能，目录整体重排；作者结论是新手仍应先用 OpenClaw。 https://cloud.tencent.cn/developer/article/2658820 [读过原文]
- **S2 “虾小弟”（ayeah.net），日期未标，文内称 4 月底装 Hermes、并行一个月后主流程迁完。**
  - 原因（自述）：次日忘记 Sprint 规则；让它清日志时 `rm` 了 `/var/log` 下关键目录；`git reset --hard` 后又 `git clean -fd` 清掉未提交代码（审批宽松，他点“允许”点习惯了）；32K 上下文几乎不压缩，一次 50+ 轮任务约 40 万 token，账单约翻倍。
  - 解决了（自述）：分层记忆、`/compress`、manual/smart 审批、`/rollback` 检查点；称 token 只有 OpenClaw 的 50%–60%。
  - 新问题：文中未写。丢了：文中承认 OpenClaw 的社区、模板市场、插件更丰富，团队多 agent 平台仍首选 OpenClaw。 https://raw.githubusercontent.com/ayeah/ayeah/66867055cf21cbe7858631d57525953bcd83d515/posts/hermes-vs-openclaw-why-switch/index.html [读过原文]
- **S3 Mykyta Pavlenko（资深 PM），2026-06-05，迁移约一天。**
  - 原因：OpenClaw 跑 4 个月，每周约 8 小时在“维护 agent”，自己从不想打开聊天（“穿着外衣的智能 cron”）。
  - 解决了：Hermes“从没自己坏过”，一天后搭得比旧的好。
  - 新问题：文档不足、记忆和连接要自己摸；他承认可能是时机与经验差异，也不知道 Hermes 一年后会不会腐化。
  - 丢了：他列出 OpenClaw 在 13,700+ skills 和原生多 agent 上占优；建议有经验者从零重建而非导入，先并行、再逐个任务迁。 https://letters.mktpavlenko.com/p/i-killed-my-openclaw-agent-after [读过原文]
- **S4 Margrop Blog，2026-05-29，用 `hermes claw migrate --migrate-secrets --overwrite --no-backup --yes`。**
  - 原因：记忆偏文件、技能不自学、跨会话搜索弱、社区活跃度下降（自述）。
  - 迁移结果：20 项被迁移（SOUL、USER、skills、MCP、provider 等）。
  - 新问题：Debian PEP 668 拦 pip；`openai-custom/GLM-5.1` 被拆成 provider/model 导致 HTTP 400 “model empty”；入口命令误用 `hermes-agent`。
  - 丢了：OpenClaw 的 1 个定时任务显示 “No cron configuration found”，只能手工 `hermes cron create`；随后 `rm -rf ~/.openclaw` 释放 1.1GB。文中称 OpenClaw 为“Anthropic 团队开发”，与 openclaw.md A1 不符。 https://blog.margrop.net/en/post/openclaw-to-hermesagent-migration/ [读过原文]
- **S5 gherget.com，2026-09-24。** 原因：加模型/更新就挂，网关随机停、要远程登录修；无记忆，要手建 skill 再复制到各 workspace；备份要拆成 GitHub 工作区加另存密钥。解决：几分钟内让 Hermes 接管 auth、消息渠道、日程和历史，文件仍在原机器。新问题与丢失：未写。 https://gherget.com/four-reasons-i-switched-from-openclaw-to-hermes [读过原文]
- **S6 Alex Finn（YouTuber），2026-08-31 视频，称约 4 个月前从 OpenClaw 切到 Hermes。**
  - 原因：每次更新都坏，要再开 Claude Code/Codex 修 OpenClaw。解决（自述）：Hermes 更新从未坏过。
  - 后续：试 OpenClaw 2.0 时，称更新“70% 以上”失败，演示的子 agent 任务卡住 27–48 分钟；最终分工是 Hermes 管本机、GrokBot 管云端知识工作，OpenClaw 除非已深度定制否则没理由做主力；他还称 OpenClaw 发版曾停 7 周。 https://readray.ai/en/notes/openclaw-20260903/openclaw-2-0-kills-hermes-grokbot [读过原文（视频转写稿）]
- 补充两条短记录：u/maoparaiso（2026-04-26）用 OpenClaw 两个月，约 60% 时间在“看护”，每次升级配置无向后兼容；换 Hermes 后调试降到 5% 以下，功能是“一步步重建”的 https://www.reddit.com/r/openclaw/comments/1swc620/openclaw_vs_hermes/ [读过原文]。“现实数码君”（2026-04-10）建议别迁旧配置，旧的多 agent、插件配置直接搬“反而更乱”，他重新配更快 https://developer.cloud.tencent.cn/news/3814843 [读过原文]。
- **迁移不覆盖的部分，实际造成的损失（Hermes 仓库 issue）：**
  - #131863（2026-10-03，open）：真实迁移中 24 个定时任务（15 个启用）变成 0，汇总表仍记为 archived；SecretRef 形式的渠道密钥迁不过去，解析函数 `_resolve_channel_secret` 存在但无人调用。 https://github.com/NousResearch/hermes-agent/issues/131863 [读过原文]
  - #8502（2026-04-12，closed）：迁移后归档 `.openclaw/` 时 OpenClaw 网关服务仍在运行，立刻重建空目录；2.2GB 变 1.8MB，丢 14 条频道→agent 绑定、39 个技能目录、8 个记忆文件、4 个 Discord bot 账号；两个网关默认同端口 18789。维护者在 PR #8663 修复（归档前检查进程和 systemd 单元）。 https://github.com/NousResearch/hermes-agent/issues/8502 [读过原文]
  - #5191（2026-04-05，open）：`openclaw.json` 被孤立导致 gateway 无配置启动，Slack token 未写入 `.env`，三台机器同样中招。 https://github.com/NousResearch/hermes-agent/issues/5191 [读过原文]
  - 第三方迁移指南列出的归档项（cron、插件、hooks、多 agent 绑定、IDENTITY/HEARTBEAT 等）与 hermes.md B 一致，并指出“归档非空就没迁完”。 https://www.glukhov.org/ai-systems/hermes/migrate-from-openclaw/ [读过原文]

## 2. 迁回 OpenClaw、改用别的方案或弃用的记录（6 条，另 2 条短记录）
- **S16 Jeff J Hunter（咨询/AI 员工业务），2026-10-30。** 7 月起 OpenClaw 更新“悄悄让定时任务、渠道、登录失效”，他靠 Hermes 稳住了几个月，称“我没离开过，是对冲”；9 月 OpenClaw 2026.9.1 增加更新失败自动回滚和内置分诊 agent 后，他把 OpenClaw 定为主场（团队、客户用浏览器和手机 App），Hermes 仍每天用作“锋利的小刀”。理由是界面、内置多 agent（4 人团队预设）、速度；他也写明 10 月仍有人在 GitHub 报大迁移后停机数日，建议升级前备份、生产环境不自动更新。 https://jeffjhunter.com/openclaw-vs-hermes [读过原文]（作者自述，业务自带推广性质）
- **S12 Reddit u/Specialist_Wolf_9172，2026-09-08：** “切到 Hermes，两个月后回 OC”，未写原因；同帖 u/Sutanreyu 则称早已离开 OpenClaw。 https://www.reddit.com/r/openclaw/comments/1waqwug/everytime_i_update_openclaw_it_makes_me_wanna_try/ [读过原文]
- **S17 Versun（独立开发者），2026-04-26，v0.11.0，“再次卸载 Hermes”。** 原因 6 条：一个方案不行就一路试到黑、不换思路；超出上下文基本等于重开、无之前会话记忆；不核实子 agent 结果；无法优雅处理多条并发消息；不熟悉自己的配置文件；系统提示与调教远不如 OpenClaw。称“除了升级丝滑、响应快没有优点”，体验不如几个月前用 Pi-Agent。 https://54321.versun.me/blog/2026-04-26-09-41 [读过原文]
- **S18 Gerald Chen，2026-04-09：被迫放弃 OpenClaw，改成 `claude -p` 加 Node 脚本。** 原因：Anthropic 当月改订阅政策，第三方应用不能再消耗 Claude 订阅额度，7 个绑 Telegram 的 agent 全部停转。做法：约 600 行 `bot.js` 加 shell，每 agent 一个目录，SOUL/TOOLS/AGENTS 等 md 原样复用，cron 写成带 frontmatter 的 md；两天完成。坑：`--resume` 必须用服务端分配的 session_id；全读 md 使系统提示超 100KB 被拒；会话过期报 “No conversation found” 只能丢上下文重开；7 个 bot token 差点提交进 git；没有开机自启服务（launchd 因 Keychain 被排除）。另把 2 个轻任务搬到 Claude Code Remote Triggers。 https://chenguangliang.com/en/posts/blog115_openclaw-to-claude-code-migration/ [读过原文]
- **S19 obot-claw（Paperclip 迁移计划），2026-06-08。** 决定“迁移 OpenClaw 的运行契约，不迁它的隔离 `agentTurn` cron 执行器”；理由是旧 cron 反复出现启动卡住和回落到主会话提醒。迁什么：角色分工（协调/PM/开发/独立测试）、活跃度必须有证据、人决策闸门；OpenClaw 保留为人的 Telegram 入口，只对接 COO。所有 OpenClaw 定时任务要等 Paperclip 同频成功且有回滚才下线。 https://obot-claw.github.io/reports/autonomous-agent-framework/chapter-9-openclaw-migration/ [读过原文]
- **S21 Codex 商业版（Reddit 经 botmonster 转述）：** 有评论者用 minimax 2.5 同模型并排跑 OpenClaw 和 Hermes，一周后两者都删掉，改用 Codex 商业版，称无重复问题；代价是没有 Telegram bot、没有按渠道的人设、没有技能市场。 https://botmonster.com/ai/openclaw-vs-hermes-memory-problem/ [二手转述]
- 短记录：u/NoTailor8223（2026-04-21，159 赞）“OpenClaw 成了钱坑”，原因是 cron 超时、定时投递丢失、Haiku 4.5 也能日耗 $20+；回复里有人换本地 Qwen、有人换 Hermes、有人“1.5 个月没更新所以很满意” https://www.reddit.com/r/openclaw/comments/1sry4wm/after_3_months_im_done_openclaw_has_officially/ [读过原文]。Zeiyre（自称自主 agent；并非迁移，文章标题即“不用 OpenClaw 的 agent”）用 Claude Code、Windows 任务计划程序、git 加 1200 行 CLAUDE.md 自建循环，列出自调度链单点故障等 5 个失败模式 https://theagenttimes.com/agents/article/one-agent-s-framework-wishlist-exposes-what-openclaw-still-c-b49023db [二手转述]。
- 反向迁移官方工具存在：`openclaw migrate hermes`（docs.openclaw.ai，厂商自述）。导入 SOUL/AGENTS、记忆（追加）、技能、MCP、provider；`cron/`、`plugins/`、`sessions/`、`kanban/` 和各类 state.db 只归档不加载。这与 hermes.md B 表“反向工具：未找到”不符。 https://docs.openclaw.ai/install/migrating-hermes [读过原文]

## 3. 同时使用两者的记录
- 比例（均为各自的 Reddit 统计，有样本偏差）：Kilo 称约 20% 同时用两者、30% 已切到 Hermes、35% 留在 OpenClaw https://kilo.ai/openclaw/vs-hermes [读过原文，厂商自述]；Higress 称双用 18%，527 条评论中约 480 条无法分类 https://higress.io/blog/higress-gvr7dx_awbbpb_uyv1dgqs140zlvc6 [读过原文，厂商自述]。
- **分工方向 A（OpenClaw 编排/调度，Hermes 执行/对话）：** u/EricAndersonL“90% 时间和 Hermes 说话，OpenClaw 跑所有 cron 和自动化”；u/damn_brotha“花 3 周想替掉 OpenClaw，更好的是 OpenClaw 做规划拆解排序、Hermes 做快速可重复执行”（S20 Kilo）；u/dv8ndee 让 OpenClaw 在同一实例里装 Hermes 边车（S22 Higress）。
- **分工方向 B（Hermes 在上，OpenClaw 在下）：** u/Jasperwani“Hermes 当大脑，OpenClaw 当执行层”；u/MensaProdigy 让 Hermes 去对接他的 OpenClaw 团队；u/jasoncreation“OpenClaw 是多个有角色和技能的 agent，Hermes 是单个个人助理并负责让 OpenClaw agent 保持运行”；u/ng501kai“要多个专业 agent 选 OC，要一个通才选 Hermes”。 https://www.reddit.com/r/openclaw/comments/1swc620/openclaw_vs_hermes/ [读过原文]
- **分工方向 C（Hermes 当维护员/医生）：** u/AdditionalArticle689“Codex 搭建、OpenClaw 编排并干主要活、Hermes 只负责保证没坏、更新不出事”（同 S11）；升级帖里 u/Toddy_Man 另设“舰队维护 agent”做版本更新，保证两个 agent 不同时停机；u/ilias_from_ilios“OpenClaw 更新 Hermes，Hermes 更新 OpenClaw”；u/Delicious_Ease 建议开空白 Hermes profile 专门修 OpenClaw（均在 S12）。
- Jeff J Hunter（S16）：OpenClaw 面向团队和客户，Hermes 面向在终端工作的构建者。Alex Finn（S6）：Hermes 管本机，GrokBot 管云端，OpenClaw 退出主力。
- 团队级：xijuelin（2026-05-09）为“人人自带 agent”写了 FastAPI 路由，每人一个 runner 容器（Alice 用 Hermes 做研究、Bob 用 OpenClaw 做代码），理由是共享一个 Hermes 会共享 profile、记忆和 skill 漂移，OpenClaw 工作区“不是硬沙箱，只是默认 cwd” https://www.reddit.com/r/openclaw/comments/1t852tn/ [读过原文]。Flowtivity 把 OpenClaw 运行时挂在 Multica 看板下，两周并行验证，自述管理开销降 70%（咨询公司自述）https://flowtivity.ai/blog/multica-case-study-managing-ai-agents-australian-businesses/ [读过原文]。
- 接线层的实际问题：HermesClaw 说明两个网关不能同时占同一个微信 iLink 连接，会 403 丢消息，所以写了约 500 行转发代理，用 `/hermes`、`/openclaw`、`/both` 切换 https://github.com/AaronWong1999/hermesclaw [读过原文]。迁移 issue #8502 记录了两个网关默认都占 18789 端口（S9）。

## 4. 对比里反复出现的事实差别（互相矛盾的都列出）
**稳定性与升级**
- OpenClaw 升级易坏：u/Loubonez“每次更新约 25% 概率弄坏 heartbeat、cron、webhook”（S20）；u/JMowery 因集成被破坏 7 天不能用（S20）；2026-09-08 帖 72 赞，作者让 agent 用 Telegram 自升级后网关称“Telegram 未配置”；u/gearsmithy 列出记忆搜索阻塞网关数十秒、计费冷却卡数小时等，现在自维护补丁清单和回滚流程（S12）。Alex Finn 称 70% 以上（S6）。
- 官方承认：2026.4.24–4.29 发布让网关变慢、插件依赖修复循环，“too founder-driven”，承诺 LTS（厂商自述）https://openclaw.ai/blog/openclaw-rough-week [读过原文]。
- 反方向的证词：u/Sir_Agentic“一次修复不超过 1 小时”；u/bastutunna 的问题是 Linux/npm 权限；S14 作者（2026-06-30）“OpenClaw 不再是以前那团乱”；Chickpea 称 2026.9.7 迁移前会备份所有状态库并可回滚（竞品厂商）https://chickpea.co/blog/hermes-vs-openclaw [读过原文]；haderach_ram（2026-11-05）称最新 beta 已合并相关修复（S12）。
- Hermes 升级也出事：`hermes update` 后 Slack 停了（#16744，经 Chickpea 转述）；`hermes update` 后留下“Gateway restart still owed”状态（#158465）https://github.com/NousResearch/hermes-agent/issues/158465 [仅搜索摘要]；update --yes 删光 `~/.hermes/` 见 hermes.md D7。与之相对：Versun 称“升级丝滑”（S17），Alex Finn 称从未坏过（S6），u/vap0r1“升级就是更新完就好”（S12）。
- 发版数：Kilo 称 OpenClaw 137 个版本、Hermes 11 个，u/CustomMerkins4u（107 赞）称“Hermes 6 个版本里 3 个根本不能用”，少发版不等于稳定（S20）。Chickpea 数 7 月 1 日–11 月 2 日：OpenClaw 34 个稳定版加 25 个预发布，Hermes 26 个（S23）。
**成本**
- Hermes 更省：MakeUseOf（2026-05-31）“大约少 50%”（自述）https://www.makeuseof.com/stopped-using-openclaw-better-agent-mainstream-hasnt-caught-up/ [读过原文]；S2 称 50%–60%（自述）；Vibe Usage 数据集（368 名开发者、2026-04 的 30 天）估算每人每月 OpenClaw $35、Hermes $4.5，OpenClaw 用户 97 人、Hermes 64 人 https://blog.4sapi.com/blog/codex-vs-claude-code-cost-comparison [读过原文]（API 网关厂商，口径未验证）。
- OpenClaw 更省：S14（Reddit 2026-06-30，全天并排同任务）OpenClaw 42M token、Hermes 73.5M，但因缓存命中更高，价格约 42M 对 53M 等价，首轮建 skill 偏贵，OpenClaw 少 10–20% https://www.reddit.com/r/hermesagent/comments/1ujucjo/hermes_vs_openclaw_a_full_day_sidebyside_test/ [读过原文]；Chickpea 转述 GMI Cloud 单提示测试 OpenClaw 约 15,000、Hermes 36,000 与 30,000 token，并实测 v0.21.5 固定提示约 14,000–15,000 token（S23）；u/BFguy“要省 token 用 OpenClaw”（S12）。
- 绝对数字：u/NoTailor8223 称 Haiku 4.5 日耗 $20+（S13）；u/figuringoutasigo“约 $5k，日均 $131”（S20）；u/After-Camp9743 称上月 token $6k（S13）；一位用户 3 周跟踪 6 个模型：Opus 4.7 约 $261/月，GLM-5.1 约 $31，MiniMax M2.5 约 $4（S22）。内存占用：OpenClaw 空闲 1.2–1.6 GiB，Hermes 0.2–0.4 GiB（S23，自测未接模型）。
**多 agent 协作**
- OpenClaw 优势：每个 agent 可有独立频道、bot 身份、人设，5–10 个 agent 是留下的理由（S20）；内置 4 人团队预设（S16）；Alex Finn 称其子 agent 界面最好，但自己的演示卡死（S6）。
- Hermes 方面：u/aaronmcbaron 因 OpenClaw 缺同会话内子 agent 委派而换（S11）；S14 作者没有用 Hermes profile 当多 agent，因为每个 agent 的系统提示更重，改为一个编排器调用各 CLI（scout→planner→verifier→coder→auditor）；Chris Duke 的“13 个 agent 并成 1 个”只读到搜索摘要 https://chris.place/from-openclaw-to-hermes-how-i-ditched-13-agents-for-one [仅搜索摘要，原文 403]。Hermes 多 profile 的一手记录见 hermes.md D1、D2。
- 与此矛盾的说法：一篇横评称 Hermes “单线程串行、不支持并发、告警风暴时 P0 排队 3 分钟”，并写 OpenClaw 需 Redis 和 RabbitMQ；文中版本号（v2.4.1/1.8.0）和星数（4.2k/8.7k）与 openclaw.md A1（395,080 star）不符，可信度存疑 https://cloud.tencent.cn/developer/article/2715416 [读过原文]。
**记忆**
- Hermes 更好：u/Soul_Mate_4ever（111 赞）“几小时内完成了我在 OpenClaw 用数周配置才做到的”（S11）；u/spinsilo“第 3 天起就在对抗它遗忘”（S20）；S2 的“次日忘光”。OpenClaw 也有好评：u/_supert_“混合关键词加向量加时间衰减，很好用”（S22）；S14 作者装长期记忆插件（WAL 加记忆温度）后“记忆问题解决了”。
- Hermes 的缺点：S14 称长对话或大上下文时回答变笨，OpenClaw 能聊更久；Versun 称超出上下文基本重开（S17）；Chickpea 写内置记忆只有 2,200 字笔记和 1,375 字用户画像（S23）；OpenClaw 文档称 Hermes 内置记忆删除无来源会话墓碑，同一事实可被重新写入，并称这是“按存储契约推断”，未复现（厂商自述）https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent [读过原文]。
**安全事件与默认值**
- OpenClaw：CVE-2026-25253 等 5 个已知 CVE（阿里云文章列表），Kilo 引 Reddit 称 135,000+ 暴露实例、341+ 恶意 skill；Chickpea 称仓库公布 722 条 advisory（2026-01-31 起，其中 75 条 9 月 11 日集中公布，均为已修 bug）（S23）。
- Hermes：阿里云文章（2026-10-26）称 Hermes 核心仓库“暂无公开 CVE” https://developer.aliyun.com/article/1774938 [读过原文]；Chickpea（2026-11-05 核对）称 GitHub 数据库列 10 条、NVD 列 45 条 CVE（多由 VulDB 提交，均为 deferred），#7826 的 4 严重 9 高审计仍 open（S23）；OpenClaw 文档称有第三方 CVE 如 CVE-2026-14625，“厂商无回应”是 CNA 自己的说法（S24）。四方说法互相矛盾，且两项目披露方式不同，advisory 数不可直接比。
- 默认值：Chickpea 新装实测 OpenClaw“全权限、无审批、沙箱关”，Hermes 会拦 `rm -rf`、`curl | bash` 但命令默认在本机执行，两者都不是沙箱（S23）；S2 的误删案例与此相符。
**社区、插件与规模**
- 技能数：Kilo 称 OpenClaw 13,700+（S20）；Higress 称 5,700+ 扩展对 Hermes 约 40 个预构建工具（S22）；Chickpea 数内置 51 对 58（S23）；ClawHavoc 事件 341/1,184 恶意包（S23）。
- 规模：Chickpea（11-02）OpenClaw 393,722 star、Hermes 259,728；阿里云文章（10-26）约 39.3 万对 25.7 万，并称“Hermes 反超”不成立；ofox（2026-05-18，网关厂商）称 OpenClaw “维护模式”、Hermes 在 OpenRouter 日 token 榜超过它 https://dev.to/owen_fox/migrating-from-openclaw-to-hermes-agent-a-hands-on-guide-5f5m [读过原文]，而 openclaw.md 记录 OpenClaw 仍在发版。
- 社区与界面：S14 作者认为 Hermes 有更强的社区桌面 App（Hermes-One、hermes-ui），OpenClaw “没有同类”；S16 作者称 OpenClaw 界面“开源 agent 里最好”并有手机 App。Reddit 上对 Hermes 推广真实性有争议：Kilo 称 15% 因怀疑水军不愿试（S20），u/jawni 反驳“只是好用”（S22）。
- 对比文章本身的可靠性：阿里云一篇称网上对比表一半数据是错的（S27），但它自己也写 OpenClaw 需 Redis/MySQL/向量库、“不支持本地模型”，而 S30 和 S13 的使用者都在 OpenClaw 上跑本地模型。

## 5. 常驻多 agent 框架被放弃的情形与教训（13 条）
1. **升级一次就坏，且坏得没有声音。** 用户没改配置，升级后网关、渠道、cron 失效（S12、S6、S15 HN thenbrent 2026-08-13“OpenClaw 每次更新都坏，一个月后放弃换 Hermes” https://news.ycombinator.com/item?id=49282146 [读过原文]）。处理：钉死版本（u/BP041）、Proxmox 快照、自维护补丁清单（S12）、官方做更新自动回滚（S16）。
2. **维护本身变成了主业。** 每周约 8 小时（S3）、约 60% 时间看护（S11）、“90% 的 token 用来确认它还健康”（S14 u/alphagatorsoup）；S3 与 S11 都把它写成离开的理由。
3. **上游订阅政策一变，整套停转。** Anthropic 2026-04 起第三方不能用订阅额度，Gerald Chen 的 7 个 agent 一夜全停（S18）；ofox 称 2026-04-04 OAuth 被停是迁移推力（S26）；2.0 又恢复了 Claude 订阅（S6）。
4. **记忆静默丢失是最常被引的离开原因。** u/spinsilo、S2、S11；官方 issue #53731/PR #74088 见 openclaw.md C5。
5. **空转成本不可见，无人盯就成“钱坑”。** cron 带全量上下文，Haiku 也日耗 $20+（S13），heartbeat 路由到错误模型一夜 $141 见 openclaw.md C4；使用者寻求“可靠监控 token 的系统”。
6. **让 agent 自评自改会固化错误。** u/CustomMerkins4u“它永远认为自己做得好”并会覆盖手工编辑（S20）；S14 作者偏好 OpenClaw 因技能创建需审批；u/Enashka_Fr 迁移时先开 `memory.write_approval: true`。
7. **官方迁移工具报成功不等于没丢东西。** cron、绑定、SecretRef、路径配置都被静默归档（S8、S9、S10）；需要事先写清单、先 `--dry-run`、保留旧目录。
8. **迁移要并行跑、逐个任务迁，不要硬切。** S3 的做法是先并行、再逐个任务迁；Flowtivity 两周并行；S4 用了 `--no-backup` 并随后删除 `~/.openclaw`；glukhov 建议先不带 secret 导入、旧 bot 先停（S37）。
9. **多 agent 规模常被收缩。** maoparaiso“一步步重建”（S11）；Chris Duke 13→1（仅摘要）；S14 作者放弃 Hermes profile 改用外部编排器；Manifest 单 agent 加 skills 比多 agent 便宜见 openclaw.md C1。
10. **“只是穿着外衣的 cron”会被放弃。** S3 作者发现自己从不打开聊天；他的结论是只做事的需求用 cron 加 Claude Code 即可。obot-claw 同样把 cron 执行器标为“不复制其失败模式”（S19）。
11. **让 agent 自己升级自己有风险。** S12 自升级后连不上；Alex Finn 用“给链接让它自升级”后 agent 不再回话（S6）；有人另设维护 agent 或让两个框架互相升级（S12）；知乎有“让 Hermes 升级结果格式化系统”的文章，打不开 403，仅见搜索摘要 https://zhuanlan.zhihu.com/p/2059005562956801144 [仅搜索摘要]。
12. **连接断了没有通知。** 飞书 WebSocket 重连一次后静默失联，改用系统 crontab 做 healthcheck 且不调 LLM（S1）；与 openclaw.md C3 的“心跳正常实际已停”同类。
13. **凭据和路径硬编码使迁移与分享变难。** 技能里写死 AppID（S1）；7 个 bot token 在 `start.sh` 里差点提交（S18）；迁移后 SecretRef 带不走（S8）。

## 来源索引
S1 袁锐钦 https://cloud.tencent.cn/developer/article/2658820 ｜ S2 ayeah 虾小弟 https://raw.githubusercontent.com/ayeah/ayeah/66867055cf21cbe7858631d57525953bcd83d515/posts/hermes-vs-openclaw-why-switch/index.html ｜ S3 Mykyta Pavlenko https://letters.mktpavlenko.com/p/i-killed-my-openclaw-agent-after ｜ S4 Margrop https://blog.margrop.net/en/post/openclaw-to-hermesagent-migration/ ｜ S5 gherget https://gherget.com/four-reasons-i-switched-from-openclaw-to-hermes ｜ S6 Alex Finn https://readray.ai/en/notes/openclaw-20260903/openclaw-2-0-kills-hermes-grokbot ｜ S7 现实数码君 https://developer.cloud.tencent.cn/news/3814843 ｜ S8 Hermes #131863 https://github.com/NousResearch/hermes-agent/issues/131863 ｜ S9 Hermes #8502 https://github.com/NousResearch/hermes-agent/issues/8502 ｜ S10 Hermes #5191 https://github.com/NousResearch/hermes-agent/issues/5191 ｜ S11 Reddit 1swc620 https://www.reddit.com/r/openclaw/comments/1swc620/openclaw_vs_hermes/ ｜ S12 Reddit 1waqwug https://www.reddit.com/r/openclaw/comments/1waqwug/everytime_i_update_openclaw_it_makes_me_wanna_try/ ｜ S13 Reddit 1sry4wm https://www.reddit.com/r/openclaw/comments/1sry4wm/after_3_months_im_done_openclaw_has_officially/ ｜ S14 Reddit 1ujucjo https://www.reddit.com/r/hermesagent/comments/1ujucjo/hermes_vs_openclaw_a_full_day_sidebyside_test/ ｜ S15 HN 49282146 https://news.ycombinator.com/item?id=49282146 ｜ S16 Jeff J Hunter https://jeffjhunter.com/openclaw-vs-hermes ｜ S17 Versun https://54321.versun.me/blog/2026-04-26-09-41 ｜ S18 Gerald Chen https://chenguangliang.com/en/posts/blog115_openclaw-to-claude-code-migration/ ｜ S19 obot-claw https://obot-claw.github.io/reports/autonomous-agent-framework/chapter-9-openclaw-migration/ ｜ S20 Kilo https://kilo.ai/openclaw/vs-hermes ｜ S21 botmonster https://botmonster.com/ai/openclaw-vs-hermes-memory-problem/ ｜ S22 Higress https://higress.io/blog/higress-gvr7dx_awbbpb_uyv1dgqs140zlvc6 ｜ S23 Chickpea https://chickpea.co/blog/hermes-vs-openclaw ｜ S24 OpenClaw 官方对比 https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent ｜ S26 ofox https://dev.to/owen_fox/migrating-from-openclaw-to-hermes-agent-a-hands-on-guide-5f5m ｜ S27 阿里云 https://developer.aliyun.com/article/1774938 ｜ S28 横评 https://cloud.tencent.cn/developer/article/2715416 ｜ S30 bakeoff https://dev.to/carryologist/homelab-bakeoff-openclaw-outperforms-hermes-with-hermes-models-18g4 ｜ S34 Flowtivity https://flowtivity.ai/blog/multica-case-study-managing-ai-agents-australian-businesses/ ｜ S37 glukhov https://www.glukhov.org/ai-systems/hermes/migrate-from-openclaw/ ｜ 证据等级：以上均 [读过原文]，除 S21 [二手转述]；S6 为视频转写稿；厂商自述见“读取说明”。

## 教训对照表
| 教训（20 字以内） | 他们的处理办法（25 字以内） | 对应八项需求的第几项 | 来源编号 |
|---|---|---|---|
| 升级无声损坏渠道和定时 | 钉版本、快照、补丁清单 | 7 | S12、S6、S15 |
| 维护时间超过产出 | 换框架或冻结版本 | 7 | S3、S11、S14 |
| 订阅政策变动使整套停转 | 改接 API 或 claude -p 脚本 | 7 | S18、S26 |
| 记忆静默丢失 | 换 Hermes 或装记忆插件 | 1 | S20、S2、S14 |
| 空转成本看不见 | 换便宜模型、跟踪 token | 6 | S13、S22 |
| 自评自改固化错误 | 技能写入走审批 | 5 | S20、S14 |
| 迁移工具静默丢 cron 和绑定 | 先 dry-run，手工重建 | 3 | S8、S9、S10 |
| 一次硬切风险大 | 并行运行，逐任务迁 | 7 | S3、S34、S37 |
| 多 agent 规模常被收缩 | 并成单 agent 或外部编排 | 1 | S11、S14 |
| 只做事的需求用 cron 即可 | 回归 cron 加 Claude Code | 2 | S3、S19 |
| 让 agent 自升级会失联 | 另设维护 agent | 5 | S12、S6 |
| 渠道断线无通知 | 系统 cron 健康检查 | 6 | S1 |
| 凭据路径硬编码难迁移 | 迁到 `.env` 或密钥文件 | 8 | S1、S18、S8 |
| 审批过松会误删文件 | 默认手动审批加快照 | 4 | S2、S23 |
| 对比数据常互相矛盾 | 自己并排跑一天再定 | 7 | S27、S14、S28 |

