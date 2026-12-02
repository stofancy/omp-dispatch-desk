# 调研：现有产品在“委派”上做到了哪一步

调研日期：2026-11-23。

## 要回答的问题

一个人怎样只对接少数几个长期负责某条责任线的 AI 负责人，由它们各自长期跟进、在授权内自己做决定、自己派人，从而不被海量任务和消息淹没。这组调研记录现有产品和项目在这件事上的事实，不含设计建议。

## 文件

| 文件 | 内容 |
|---|---|
| [grokbot.md](grokbot.md) | Grok Bot 的官方文档和实践文章：职责和授权边界的写法、总管与专门 Bot 的交接、记忆、用量和成本 |
| [superagent.md](superagent.md) | DeepSeek Super-agent 设计文章和原型仓库：路由层与执行层、授权单、订阅、推测执行、看门狗，以及有没有常设角色的概念 |
| [landscape.md](landscape.md) | 横向对比：Edict、Paperclip、Gas Town、OpenClaw、Hermes、Multica、Claude Code agent teams、Antigravity、T3 Code、Herdr、Orca、Notion Custom Agents、Factory、Gas City |
| [longrunning.md](longrunning.md) | 长期任职 agent 的公开证据：失败模式、经验怎么保存、事前授权与逐件审批、层级与扁平、监督手段的效果、成本 |
| [proactive.md](proactive.md) | 主动式个人助理：Meta Muse、OpenAI dots、ChatGPT Pulse、Claude Duet、Grok Bot 的主 Bot、Poke、OpenClaw 的主会话。入口、主动性及其控制、个人上下文、委派、授权 |
| [runtime.md](runtime.md) | 在一台本机上长期运行多个 agent 的做法：进程组织、状态、唤醒、休眠和崩溃后的恢复、隔离、凭据、并发，以及公开的安全事件 |
| [openclaw.md](openclaw.md) | OpenClaw 专项：结构、工作区文件、多 agent、定时和主动、授权、扩展点；基于它的产品；长期使用的经验；和八项需求的对照表 |
| [hermes.md](hermes.md) | Hermes Agent 专项：profile、记忆和技能、kanban、定时、授权；和 OpenClaw 的差别；基于它的产品；长期使用的经验；和八项需求的对照表 |
| [openclaw-practice-users.md](openclaw-practice-users.md) | OpenClaw 落地实践：个人和小团队的长期使用记录、缩减或放弃的案例、教训对照表 |
| [openclaw-practice-products.md](openclaw-practice-products.md) | OpenClaw 落地实践：在它之上做的看板、组织框架、审批和审计层；官方移除任务账本的原因 |
| [hermes-practice-users.md](hermes-practice-users.md) | Hermes Agent 落地实践：个人和小团队使用多 profile 和 kanban 的记录、缩减或放弃的案例、教训对照表 |
| [hermes-practice-products.md](hermes-practice-products.md) | Hermes Agent 落地实践：kanban 在实际使用中的问题、使用者一侧的缺口、在它之上做的封装 |
| [openclaw-hermes-switching.md](openclaw-hermes-switching.md) | OpenClaw 和 Hermes 之间迁移、同时使用、两者都弃用的使用者记录 |
| [hermes-hands-on.md](hermes-hands-on.md) | Hermes Agent 本机实测：隔离安装；能否由程序强制验收者和执行者不同；外部命令行会话能否当执行者；重启和暂停后的恢复 |
| [openclaw-hands-on.md](openclaw-hands-on.md) | OpenClaw 本机实测：同样三项检查，附和 Hermes 的逐项对比 |
| [omp-hands-on.md](omp-hands-on.md) | omp 加调度台插件本机实测：同样三项检查，附和 Hermes 的逐项对比 |
| [paperclip-multica-hands-on.md](paperclip-multica-hands-on.md) | Paperclip 与 Multica 本机实测：零 Docker 嵌入式 PG 启动、多 harness 适配、独立验收闸门、中断恢复、CLI 探测与五方同口径对比 |
| [multica-hands-on.md](multica-hands-on.md) | Multica 全栈本机实测（与 Paperclip 同口径）：三容器启动与内存、两阶段 Workflow 交接、执行者绕过验收直接关单、中断恢复、清理核对 |

## 记录维度

`grokbot.md`、`superagent.md`、`landscape.md` 按同一组维度记录，查不到的写“未找到”：

1. 基本单位：围绕任务还是围绕常设职位
2. 执行者的寿命和身份，状态和记忆存在哪里
3. 自有待办，以及靠什么启动工作
4. 决定权：事前授权的形式和范围，什么情况必须上报
5. 外部输入能否直达执行者
6. 执行者之间能否直接对接
7. 人需要面对几个对象，有没有总管
8. 什么时候向人汇报
9. 监督：独立验收、审计、预算、停用和替换
10. 已知问题，必须有来源

`longrunning.md` 按 6 个问题记录，`proactive.md` 按 8 项记录，`runtime.md` 按 8 项记录，`openclaw.md` 和 `hermes.md` 按专项提纲记录，五份落地实践报告按案例和教训记录、末尾有教训对照表，各见文件正文。

## 证据等级

每条事实后面标注：

- `[读过原文]`：调研时直接读到了该页面或文件。
- `[仅搜索摘要]`：只看到搜索结果里的摘要。
- `[二手转述]`：来自第三方对原文的转述。

## 方法和限制

- 前八份报告各由一次 `omp -p` 运行产出，五份落地实践报告各由一个子代理产出，模型都是 `anthropic/claude-sonnet-5-5`。报告正文未经人工逐条复核。
- 落地实践报告里的案例多数是使用者自述，成本和时长数字没有第三方核实；Reddit 帖子经镜像站读取。
- x.com 上的文章全部打不开。Grok Bot 的社区做法多数是二手转述。
- Super-agent 设计文章读的是第三方站点的全文，没有和 X 上的原文逐段对照。
- Steve Yegge 介绍 Gas Town 的原文打不开，相关内容来自仓库文档和第三方整理。
- Anthropic、Factory、Cursor 的数据来自各自的产品或实验。AI Village 的两份材料由 agent 自己撰写。
- `proactive.md` 里“muse.ai 指 Meta Muse”“ChatGPT dot 指 OpenAI dots”是按名称和发布时间做的对应。
- `runtime.md` 里 oh-my-pi 一节的内容来自 omp 的内置文档，没有读到它的源码仓库。
- 产品文档会变。各条事实反映调研当天读到的版本。
