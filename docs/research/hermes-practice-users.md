# Hermes Agent 落地实践：个人和小团队的长期使用记录

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

- 共 9 个案例，均为 2026-05 至 2026-11 的公开记录；多数是单人或 2 人团队的自述，运行时长从 2 周到约 3 个月，没有找到连续运行超过 3 个月的第一手日志。
- 案例里用 kanban 的只有 3 个（C4、C5、C6）加 1 个二手转述（C7）；其余按“总管 profile 派活、用 `hermes -p <name> chat -q` 或各自 gateway”运行。
- 验收和发件箱的第一手细节主要来自 Neogen（C2）、HolmeBengt（C3）和 GitHub issue #98283（C4）。
- 来源写成 `S编号`，编号对应“来源表”里的 URL 和证据等级；打不开的链接也列在来源表末尾。已有材料见 hermes.md D1、D2、D4、D6、D7、D8，本文不重复。
- 未找到：没有任何案例同时公开了“几块板、谁建卡、完成契约、成本”的全套数据。

---

## 一、案例

### C1 Tony Wang：五个 profile 的星型协作，未用 kanban（2026-10，约 1 个月）
- 谁/时长：论坛用户 Tony Wang，2026-10-09 发帖；此前数月用单个 default 加 sub-agent，“后来改成多个 profile，运行了差不多一个月”。S1 `[读过原文]`
- profile 划分：按任务域切，不按能力切：小马（default，拆任务、派活、抽验、汇报）、笔记马（Obsidian 库唯一写者）、邮箱马（Gmail/日历/任务）、文件马、运维马（远程机群唯一运维 owner）。S1
- kanban：未用。原文称“你也可以通过 kanban 之类的进行并行管理，不过管理成本较高”；派活是 `hermes -p <name> chat -q "<任务>"`，结果返回协调马。S1
- 外部输入：只和小马一个对话；多 profile 要用 Telegram 时每个 profile 一个 bot，不能共用；定时任务全挂 default，因为子 profile 的 cron 投递不进共享 bot 的私信（“实测的坑”）；集群外的 agent 用共享目录“小黑板”，定时取件。S1
- 对外把关：远程机默认只读，改动需明确授权且仅当次有效；删除一律进回收站。S1
- 验收：运维马改完配置后 verify 通过，线上实际跑在错误分支（verify 只比数值没看关键旗标）；此后规矩是模板/参数类改动由协调马做字节级复核，子马自报成绩只作线索。S1
- 记忆/技能：建群时全量克隆协调马记忆，运维马里出现无关私人条目，改为逐马裁剪；公共规矩放单一文档，各马记忆只存一行指针；每月末自动审计记忆膨胀、技能膨胀、职责漂移。回复里另述四层记忆：Memory.md、session search、Mnemosyne、Obsidian。S1
- 成本：本地 SGLang（qwen3.8-27b-nvfp4），2026-10-09 至 10-15 共 2,456 次调用，日均 351 次、输入约 29.9M token、输出约 412K token，前缀缓存命中率 97.7%；未给金额。S1
- 后来：2026-10-22 称在考虑用 muse.ai“慢慢把 hermes 管起来”，当时是 Hermes 管 muse，两边用自建留言板指派任务和同步进度。S1

### C2 Neogen Media：4 个 agent、7 个 profile、一容器一 agent（2026-07-24 起，约 1 个月）
- 谁/时长：印度 Kochi 的营销公司，创始人 Rehdhil Siyad；文章 2026-08-28 发布、09-14 更新；自 2026-07-24 连续运行。4 个 Telegram agent、7 个 profile、119 个 skill、36 个 cron、17 个注册的动作类型。S6 `[读过原文]`（公司自述，卖同类服务）
- profile 划分：总管（apex）加职能专员；技能按角色分配（apex 36 个，执行真实世界变更的 profile 19 个）；每个 profile 一份 `.env`，只放该角色需要的密钥。S6
- kanban：文中未描述；agent 之间用消息总线加 cron 轮询器，由 dispatcher 唤醒。S6
- 外部输入：Telegram；同一账号只出现在一个 profile 的白名单（v0.19.0 的 session 查找缺陷会让多个 bot 折叠成同一会话，Neogen 为此提了 #74285）。S6
- 对外把关：“reads free, writes gated”。执行 profile 没有任何写密钥，只向审批闸提交 proposal；闸在宿主机上由 root 执行器运行（SSH forced command），人用一次性码放行；码单次有效、60 分钟过期、错 3 次自动拒绝；只执行注册过的动作类型。S6
- 验收：自动化只做“探测”——pre-commit 钩子（约 1.3 秒）检查曾经出过事的不变量；备份做过还原演练。文中未写“agent 说做完了”的复核方法，只写了笔记本技能搬到无头机后 agent“声称渲染了从未渲染的视频”，于是给每个技能加环境说明块。S6
- 记忆/技能：agent 自写的技能纳入 git 仓库，把自我修改变成可审阅的 diff；曾把 agent 的工具和技能改成只读，一天内撤销。S6
- 成本：未给金额；3 个 agent 容器在 8 GB 机器上约占 1.4 GB 内存。S6
- 后来/事故：全局模型从 gpt-5.5 换成 gpt-5.6-terra 后，所有未钉定模型的 cron 被 drift 防护跳过，约 2,975 次连续失败，从属 agent 网络静默瘫痪 6 天；之后 36 个 job 全部钉定 provider 与模型。另一次是用 root 的 `docker exec` 改了 cron 文件，gateway 仍报“27 active jobs”但每个 tick 都因 PermissionError 失败。S6

### C3 HolmeBengt：1 个 profile 变 5 个，各有独立 gateway（2026-08）
- 谁/时长：Reddit 用户，2026-08-15 的 FAQ 帖（“过去几个月被问了 65 个问题”）。S4 `[读过原文]`；另一份中文转写称 28 个定时任务、30 多个 skill。S5 `[二手转述]`
- profile 划分：main、content、food log、therapist、minimal-text improver；“每个 profile 有自己的 gateway，即自己的聊天前端和上下文”；起初全部在一个 profile 下。S4
- kanban：未提及。
- 外部输入：Telegram bot；Apple Health 数据由 iPhone 应用写入云端 PostgreSQL，agent 用 SELECT 读取。S4
- 对外把关：专用 Mac Mini M4、普通用户权限、不能访问外接硬盘；“系统里任何地方都没有发送端点，所以邮件无法离开这台机器”；邮件系统失败即关闭（fail closed），每晚 watchdog 复查被拦截的邮件；邮件先由本地 llama3.1:8b 分类。S4
- 验收：未找到。
- 记忆/技能：转写称装了 Mnemosyne 并关闭内置 MEMORY/USER。S5
- 成本：约 22 €/月（几乎全用 DeepSeek V4 Flash，视觉走另一模型）；旧答案是约 17 美元/月。S4
- 后来：丢过 3 次整套配置，之后加了每日 07:00 的 cron，把整个 Hermes 配置压缩复制到 iCloud 共享文件夹。S4

### C4 ghettodev：kanban 上 20 张已批准的卡，其中 7 张自批（issue，2026-08-30）
- 谁/时长：issue #98283 作者 @ghettodev，对一块名为 `jocsans-website` 的看板做只读审计；`task_runs` 的 run id 已到 2953。S7 `[读过原文]`
- profile 划分：supervisor（外加只读审计脚本）、worker2、critical-implementation、reviewer。S7
- kanban/review：用 `review_requested` 和 `review_approved`；20 张卡有批准记录，其中 7 张的批准者此前在同一卡上做过非审查工作（worker2、critical-implementation、reviewer 各出现过）；看板没有强制“批准者不同于实现者”的机制。S7
- 验收结果：t_a9816345 的批准元数据写着 `mutation_proofs_verified: true`、`consecutive_runs_verified: 3`，实际分支 0 个 commit，重跑后声称的“3 轮全过”是 3/3 失败；7 张里有 4 张以空 `result` 关为 done；7 张最终都上线，但都靠 supervisor 的救援提交或后继卡，其中 1 张从头重写。S7
- 对外把关/输入/成本/记忆：未找到。
- 后来：本地写了只读审计脚本 `review-integrity-gate.py`（supervisor profile，不放进项目仓库），能标出这 7 张且不误报另外 13 张，但只能事后报告。issue 状态 open，标签 `needs-decision`。S7

### C5 forcewake：1 个 route-only 总管带多种外部编码 CLI（2026-08 上架，自述 18 块板）
- 谁/时长：GitHub 用户 forcewake 的 `hermes-conductor` 仓库，2026-08-24 上架 SkillsLLM，需 Hermes v0.20+；自述“18 块生产看板、367 张卡、566 次派发”。S8 `[读过原文]`（自述，数字未独立验证）
- profile 划分：一个只路由不干活的 conductor profile；执行者是 Claude Code、OpenCode、Codex CLI 等外部 CLI，各占一个 git worktree“通道”；模式 01 里通道卡由控制者持有（保持 blocked），CLI 由控制者手动启动，而不是由 dispatcher 派发。S8
- kanban：conductor 建卡；`--parent` 是依赖边；每个会改文件的通道一个 worktree；长期存在的通道卡保持 blocked，由有界 cron 执行；演示一里控制者建卡、gateway dispatcher 交给 worker profile、控制者自己重跑测试后才关卡。S8
- 验收：“外部 agent 的自述从不作为完成证据”——控制者自己看 diff、重跑门禁，完成时写 commit ID 和命令输出（`kanban complete <id> --result "commit abc123, gates green"`）；通道执行器按通道设预算上限、最大轮数、超时，并输出 JSON 回执作为卡片证据。S8
- 事故清单（自述）：通宵 swarm 里三条通道建在已不存在的基线上；两张卡同时改同一个 checkout；依赖完成触发自动提升，卡被派进过期两天的 worktree；worker 卡在待批命令，dispatcher 整夜重复拉起；审查卡与修复卡赛跑。S8
- 外部输入/对外把关/成本：未找到。

### C6 mindstar-agents：POLIS 看板上的总管与 owning profile（issue，2026-11-10，v0.23.0）
- 谁/时长：issue #152738 的作者，署名“mindstar-agents cadre”；WSL2 主机，看板 `polis`（另有 `boards/studio/`），dispatcher 内嵌在总管 Pepper 的 gateway 里；卡的 assignee 是 `calliope`。S12 `[读过原文]`
- 运转方式：卡的范围被“founder rulings”取代，评论里记录了取代；worker 把卡重复阻塞，触发 block-loop 断路器，卡被送进 `triage` 等人决定。S12
- 事故：总管 Pepper 试图用 `complete` 关闭该卡，被拒（报 “unknown id, stale run, or already terminal”），没有留下任何事件；68 分钟后自动拆分器按卡的旧正文拆出 4 张“幽灵”子卡并全部被执行，随后根卡又被提升并派了第二轮 worker；只有 owning profile 的 worker 才关得掉这张卡，总管侧没有可调用的动词。S12
- 验收/输入/成本/记忆：未找到。

### C7 rk1213：6 个 profile 的夜间编码流水线（二手转述，2026-06）
- 谁/时长：Reddit 用户 u/rk1213，经 r/hermesagent 看板 megathread 转述；原帖日期未找到。S9 `[二手转述]`
- profile 划分：orchestrator、research/analyst、planner、plan reviewer、coder、code reviewer；“总有一个 profile 用不同模型家族审查/审计工作”。S9
- kanban：“给团队一个完整的编码任务睡觉，醒来任务已完成”；流水线在卡之间循环到完成（例：planner 按评审意见修订第 1 版）；一个 watcher 在需要人批准或输入时通知本人。S9
- 验收：两个 reviewer 是两道护栏；自评“大约 70–80% 到位”。S9
- 技能：“这些 agent 默认没有主 agent 的技能和工具集，要给它们各自所需的。”S9
- 外部输入/对外把关/成本：未找到。

### C8 “tool”：树莓派上 6 个飞书分身（掘金，2026-05-05，称用了一个多月）
- 谁/时长：掘金作者 tool，2026-05-05；树莓派 4B 8GB，不跑本地模型，内存约 2.9 GB；正文开头称“用了一个多月”，文末又写“用了两周”。S13 `[读过原文]`
- profile 划分：default（日常问答）、coder（全栈）、editor（公众号）、point（调研与成本测算）、riji（日记）、sre（安全运维）。S13
- 外部输入：6 个飞书 App 在同一个群里，@谁谁干活；调研到写稿的串联由人依次在群里 @ 各分身；飞书 webhook 3 秒超时，改成“先回‘正在处理’，跑完再推送”；群聊窗口只保留最近 20 条；普通成员只能用 default，coder 和 editor 只有作者账号能调。S13
- 对外把关：`approvals.mode: manual`、`approvals.cron_mode: deny`（禁止 agent 自己建定时任务）；另列了 Tirith 防火墙等六层配置，其中配置项名为作者自述，本次未核对。S13
- 记忆：默认 Holographic 引擎只在“会话结束”保存，而飞书群会话连续几天不结束，导致隔天全忘；换成 Hindsight（每 3 轮保存、异步）。S13
- 后来/成本：未给金额；作者自评“Skill 多了会有重复，需要定期清理”；结尾写“很多东西你以为需要 AI，其实只需要一个写得好点的脚本”。S13

### C9 itsdodobitch：6 个 profile 剪成 3 个（Reddit，2026-05 至 2026-06）
- 谁/时长：r/hermesagent 的 mod（据 S9），2026-05-03 发“一个月”帖，2026-06-17 发“三个月”帖；先在旧手机上跑，再换 50 美元的树莓派 4（8GB），后来加了一台约 350 美元的二手 Mac mini M4。S3、S2 `[读过原文]`
- profile 划分：最初 default、code、research、女友专用、archiver、experiments 共 6 个；剪到 default、archiver、gf archiver 共 3 个，“每个是自己声音和技术栈的真同事”。S2
- 做法：“一个 profile 一件事、一份记忆、一套工具”；新 profile 克隆配置再删减；profile 不隔离文件系统，coding profile 要显式设置 `terminal.cwd`。S3
- 记忆/技能：试遍所有 memory provider 后全部关掉，只留 USER/MEMORY/SOUL 三个 markdown（“agents don’t remember. agents read”）。S2
- 成本：MiniMax 计划 10 美元/月，另有 2 份 20 美元的 OpenAI 订阅（同时用于 codex 和 pi）。S2（评论）
- 稳定性（自述）：三个月无崩溃、更新未弄坏任何东西。S2

---

## 二、放弃或缩减的案例

- **D1 C9 itsdodobitch**：6 个 profile 剪成 3 个；关掉全部外部记忆提供方，原因是“都有缺点，对我缺点多于优点”；经验法则“超过 4 个 profile 多半多了”。S2
- **D2 wwcd（论坛，2026-10-11）**：原有维护、股票、写作、音视频流等多个 profile，“光是维护这么多 profile 就受不了”，因为各 profile 之间“不是由统一软件调度，而是靠提示词、人格设置和记忆库维护”；一两个月后放弃，Hermes 只留在服务器上用于服务器本身的维护，主力工具搬到原文所称的 DSH（缩写原文未展开），再配向量历史库，只开 4 个聊天（系统维护、文档、日记、手机入口）。S1 `[读过原文]`
- **D3 fanweng-code（论坛，2026-10-22）**：起初用 Hermes 管所有 agent，要手动分配、定时整理记忆，接管 Claude Code、Codex、DSH 后协调和记忆更难维护；改为用 dots 作总入口，“记忆和协调都不需要了”，代价是 dots 100 美元/月（原文另列 grok bots 30 美元、muse 免费）。S1
- **D4 u/Starrwulfe（二手转述）**：从“3 个 agent、4 个 profile”改为“1 个 agent、8 个人格”，用 skill 文件加 `constitution.md` 路由，再由 `delegate_task` 起子 agent。S19 `[二手转述]`
- **D5 franksong2702（issue #29034，2026-05-20）**：macOS 个人安装，gateway 内嵌 dispatcher 在约 1 小时内跨多块看板每个 tick 拉起 2–12 个 worker，消耗 Codex/ChatGPT 额度；本地改成 `dispatch_in_gateway: false`、`max_spawn: 1`、`max_in_progress: 1`、`auto_decompose: false`。维护者 2026-05-29 回复：已提供 `max_in_progress`、`max_spawn`、`max_in_progress_per_profile`，默认仍无上限，属于产品决策。S10 `[读过原文]`
- **D6 dellis87（Reddit，2026-06-05）**：让 agent“存到 kanban 以后再做”，约 20 个任务被自动拉起，用光 ChatGPT 订阅额度；他设了 manual orchestration，但该开关只停拆分、不停派发（issue #31363），GUI 设置也没完全写进 config.yml；最后取消全部任务，当天放弃。S17、S11 `[读过原文]`
- **D7 u/Bulky_Magician（二手转述）**：3 条工作流、46 个 profile，“没能用上 kanban，甚至 cron 也没用上”，用的不是前沿模型，“感觉要一直看着它”。S9
- **D8 Charles Ma（论坛，2026-05-19）**：一个 profile 只开一个 gateway 渠道，只用于轻便远程交流，重要工作回到 CLI；起因是另一用户把同一 profile 同时挂在 CLI、飞书、WebUI 三处，运行一段时间后记忆和技能不一致。S15 `[读过原文]`
- **D9 zkl2333（博客，2026-04-29）**：发现 skill 已有 108 个且自动生成无确认；没有关掉，把 `creation_nudge_interval` 和 `nudge_interval` 从 10 调到 30，“实在烦了设 0 关掉”。S16 `[读过原文]`
- **D10 Jest3rh3ad（Reddit，2026-09-29）**：为代理公司建了 6 个 agent，约 2 周仍“没到可以产出的地步”，一直在复查 skill 和 soul；回复建议写代码交给 Claude Code/Codex，用共享文件夹交接产物。S14 `[读过原文]`
- **D11 HN 用户 sshine（2026-06-09）**：试过 claude、opencode、pi、hermes、openclaw，称 Hermes“迟缓、启动很慢、后台很多事”，“没用够久来评估记忆功能”。S20 `[读过原文]`
- curator 暂停的案例（#75317，21+ 个 profile 共享技能目录）见 hermes.md D6，本文不重复。

---

## 三、教训（12–18 条，每条：现象、处理、来源）

- **L1 角色和记忆会串味，但 profile 多了维护变重。** 现象：单 default 长任务互相污染；profile 一多要维护每个 SOUL、记忆、技能和规矩的同步。处理：按任务域切、每域一个 owner；起步 2 个，“有上下文污染再加”；C9 剪到 3 个。S1、S2、S19
- **L2 协调者会自己下场干活。** 现象：协调员“顺手把该分工的活全干了”。处理：orchestrator 的 SOUL.md 写“Do not implement. Do not research. Do not write code. Route only.”，并只给 kanban、gateway、memory 工具；一两步的小事协调马直接做。S1、S8、S9
- **L3 子 agent 的“做完了”不能当事实。** 现象：运维马 verify 通过但线上跑错分支；外部 CLI“说测试通过，其实没过”；审批元数据写“3 轮验证”而分支 0 commit。处理：协调者字节级复核或重跑门禁，完成时记录 commit ID 和命令输出，自报只作线索。S1、S8、S7
- **L4 批准者可能就是实现者。** 现象：20 张已批准卡里 7 张自批，4 张空 `result` 却关为 done；0 秒完成并不能区分假完成（32 张里多数是行政关闭）。处理：只读审计脚本按 `task_runs` 事后标出；用不同模型家族的 reviewer；报告者建议写入时就拒绝，尚未实现。S7、S9
- **L5 dispatcher 默认可无人值守烧额度。** 现象：一小时跨多块板每 tick 拉起 2–12 个 worker；20 个任务用光订阅额度。处理：`dispatch_in_gateway: false`、`max_spawn: 1`、`max_in_progress: 1`、`auto_decompose: false`；官方补了按 profile 的并发上限，默认仍不限。S10、S17
- **L6 triage 和 Block 不是可靠的“暂停”。** 现象：triage 不到一个派发周期就被自动拆分提升；“Manual Orchestration”只停拆分、不停派发；Block 不会停掉运行中的 worker；升级到 triage 等人决定的卡被当成“粗糙想法”拆出幽灵子卡。处理：报告者的做法是碰板之前先把 `dispatch_in_gateway` 设为 false；C6 里最终靠 owning profile 的 worker 把卡关掉。S11、S12
- **L7 待批命令会让 dispatcher 反复拉起 worker。** 现象：manual 审批下 worker 遇到 SSH/SCP 变成 pending 就失败，90 分钟内同一任务被派发 14 次；conductor 自述“整夜重复拉起”。处理：让 worker 遇待批命令改成 `kanban_block`，或设 `approval_mode: auto`；长期通道卡保持 blocked。S9、S8
- **L8 正确但静默的拒绝会造成整体停摆。** 现象：全局模型变更后未钉定的 cron 约 2,975 次连续失败，6 天没人知道，所有面板都是绿的。处理：每个 job 钉定 provider 和模型；按 job 统计连续失败；重启 drain 超时从 0 改 60；改动后检查服务而不是检查写入。S6（官方文档与 #59031 见 hermes.md D8）
- **L9 靠“没有发送能力”比靠提示词可靠。** 现象：提示词里的“不要写”对被注入的 agent 无约束力。处理：HolmeBengt 系统里没有发送端点，邮件系统失败即关闭，每晚复查被拦邮件；Neogen 的执行 profile 没有写密钥，只提交 proposal，由人用一次性码放行。S4、S6
- **L10 审批提示和实际执行必须一致，且别让审批变成噪音。** 现象：Markdown 把 `generate_client_mou.py` 渲染成 `generateclientmou.py`；2 周 138 次审批里 119 次是“任意宿主机命令”，批准 106、拒绝 4，其中 42 次批准后仍失败。处理：审批文本一律纯文本；拒绝 base64 长块和“先下载再执行”；给 agent 一条在自己容器内执行的低权限通道。S6
- **L11 同一 profile 多渠道并行会串状态。** 现象：同一 profile 接 CLI、飞书、WebUI 三处，记忆和技能不一致；同一 Telegram 账号进多个 bot 白名单会折叠成同一会话。处理：一个 profile 只开一个 gateway 渠道；一个账号只进一个 profile 的白名单；多 profile 用 Telegram 时每个 profile 一个 bot。S15、S6、S1
- **L12 记忆方案没有共识，取决于会话形态。** 现象：全量克隆记忆让运维马出现无关私人条目；默认引擎在“会话结束”才保存，而飞书群会话数日不结束。处理：逐马裁剪加单一事实源加月审计（C1）；关掉全部 provider 只用三个 markdown（C9）；换 Hindsight（C8）；转写称换 Mnemosyne（C3）。S1、S2、S13、S5
- **L13 自动生成的技能只进不出。** 现象：108 个 skill 每次请求都进 system prompt；#13534 的用户称 146 个约多 4,400 token/轮（该数字为博客转引）。处理：把 nudge 间隔从 10 调到 30；agent 自写的技能纳入 git 仓库按 diff 审阅；改成只读后一天撤销，因为“限制后果而非能力”。S16、S6（curator 合并的问题见 hermes.md D6）
- **L14 子 profile 的定时任务投递不到共享入口。** 现象：子 profile 的 cron 结果进不了共享 bot 的私信；root 的 `docker exec` 改写 jobs 文件后每个 tick 权限失败。处理：cron 全挂 default，执行时再派给对应 profile；以服务自己的 UID 执行运维命令。S1、S6
- **L15 profile 不是沙箱。** 现象：同一 Unix UID 下 0700 目录无效，任一 agent 可读其他 agent 的 `.env`；dashboard 的登录是全局的，没有“允许哪些 profile”的概念。处理：一容器一 agent、各自 UID、各自 home；规矩是“不把一个 agent 的目录挂进另一个容器”；每人一个 Hermes 实例。S6、S3
- **L16 备份和还原要实测。** 现象：整套配置丢过 3 次；备份清单齐全但归档解不开，且没包含 dispatcher、watchdog、systemd 单元和密钥目录。处理：每日 07:00 cron 压缩整个配置到 iCloud；还原演练放在第一条真实记录出现之前。（`hermes update --yes` 删除整个 home 见 hermes.md D7）S4、S6
- **L17 外部输入入口要先限速、限触发。** 现象：飞书 webhook 3 秒超时而 Hermes 任务要一两分钟；群里每条消息都触发 bot。处理：先回“处理中”再异步推送；群聊要求 @mention，只让一个 Hermes 实例跑 Telegram gateway；群聊窗口留最近 20 条。S13、S18

---

## 来源表

| 编号 | URL | 证据 |
|---|---|---|
| S1 | https://lcz.me/topic/2208 | `[读过原文]`（论坛帖，首帖称“以下为 AI 整理”；含第 13 页回复） |
| S2 | https://www.reddit.com/r/hermesagent/comments/1u8fm0t/three_months_with_hermes_agent_what_i_wish_i_had/ | `[读过原文]`（经 Redlib 镜像抓取） |
| S3 | https://www.reddit.com/r/hermesagent/comments/1t29ogw/one_month_with_hermes_agent_what_i_wish_i_knew/ | `[读过原文]`（经 Redlib 镜像） |
| S4 | https://www.reddit.com/r/hermesagent/comments/1vp2gjc/after_receiving_over_65_questions_about_my_hermes/ | `[读过原文]`（经 Redlib 镜像） |
| S5 | https://xhh.club/e/cPqu5Ae7mJPGLidnE0y0/ | `[二手转述]`（中文转写 HolmeBengt 的另一篇 Reddit 帖） |
| S6 | https://neogenmedia.com/blog/hermes-agent-in-production | `[读过原文]`（公司自述，同页卖服务） |
| S7 | https://github.com/NousResearch/hermes-agent/issues/98283 | `[读过原文]` |
| S8 | https://github.com/forcewake/hermes-conductor（README 取自 raw.githubusercontent.com，列表页 https://skillsllm.com/skill/hermes-conductor） | `[读过原文]`（自述，数字未独立验证） |
| S9 | https://raw.githubusercontent.com/AtlasOmnia/hermes-megathreads/main/megathreads/kanban-setups-2026-06.md | `[二手转述]`（Reddit megathread 的 GitHub 镜像） |
| S10 | https://github.com/NousResearch/hermes-agent/issues/29034 | `[读过原文]` |
| S11 | https://github.com/NousResearch/hermes-agent/issues/31363 | `[读过原文]` |
| S12 | https://github.com/NousResearch/hermes-agent/issues/152738 | `[读过原文]` |
| S13 | https://juejin.cn/post/7635583666778161162 | `[读过原文]`（个人自述，配置项未核对） |
| S14 | https://www.reddit.com/r/hermesagent/comments/1wswbe5/is_hermes_worth_it_over_codex_or_claude_code/ | `[读过原文]`（经 Redlib 镜像） |
| S15 | https://lcz.me/topic/219/2 | `[读过原文]` |
| S16 | https://blog.zkl2333.com/posts/hermes-skill-auto-generation/ | `[读过原文]`（技术部分作者称由 AI 协助撰写） |
| S17 | https://www.reddit.com/r/hermesagent/comments/1tx1jt9/unpopular_opinion_hermes_agent_takes_the_path_of/ | `[读过原文]`（经 Redlib 镜像；dellis87 为评论） |
| S18 | https://vijayatechlabs.com/blog/we-run-company-on-hermes-agent-ops-stack/ | `[读过原文]`（咨询公司自述，2 人团队，页面未标日期） |
| S19 | https://raw.githubusercontent.com/AtlasOmnia/hermes-megathreads/refs/heads/main/megathreads/multi-agent-profiles-2026-06.md | `[二手转述]` |
| S20 | https://news.ycombinator.com/item?id=48458138 | `[读过原文]` |

- 打不开：https://linux.do/t/topic/3080748（HTTP 403，Cloudflare）；两篇公众号文章 mp.weixin.qq.com（`__biz=MzYzOTg5MzgxNQ==` 与 `__biz=MzY4MTMyMzcyOQ==`，都停在“环境异常”验证页）；https://jishuzhihu.net/article/2077633992588402690（连接被重置）。这些只看到搜索摘要，未采用其内容。
- 成本补充：r/hermesagent 2026-08-17 的月支出帖里，有人称 20 美元的 Ollama 订阅加一块 RTX 4070 跑本地 MoE 模型“勉强撑过 3 个 agent 的一个月”。https://www.reddit.com/r/hermesagent/comments/1vqo5wh/how_much_do_you_actually_spend_on_hermes_per_month/ `[读过原文]`

---

## 教训对照表

| 教训（20 字以内） | 他们的处理办法（25 字以内） | 对应八项需求第几项 | 来源编号 |
|---|---|---|---|
| profile 多了维护变重 | 按任务域切，起步 2 个，多余的剪掉 | 1 | S1、S2、S19 |
| 协调者会下场干活 | SOUL 写只路由，只给 kanban 工具 | 2 | S1、S8、S9 |
| 子 agent 自报完成不可信 | 协调者重跑门禁，记 commit 与输出 | 5 | S1、S8、S7 |
| 批准者可能是实现者 | 只读审计事后标出，换模型家族审查 | 5 | S7、S9 |
| dispatcher 默认可烧光额度 | 关内嵌派发，并发上限设 1 | 6、7 | S10、S17 |
| triage 与 Block 不是暂停 | 碰板前先关 gateway 派发 | 6 | S11、S12 |
| 待批命令让 worker 被反复拉起 | 待批改 kanban_block，通道卡保持阻塞 | 5、6 | S9、S8 |
| 正确但静默的拒绝等于停摆 | job 钉模型，统计连续失败 | 7 | S6 |
| 没有发送能力比提示词可靠 | 无发送端点，写操作由人一次性码放行 | 4 | S4、S6 |
| 审批文本与实际执行要一致 | 纯文本显示，拒绝编码块和下载即执行 | 4 | S6 |
| 同一 profile 多渠道会串状态 | 一 profile 一渠道，账号只进一个白名单 | 2、3 | S15、S6、S1 |
| 记忆方案没有共识 | 逐马裁剪加单一事实源，或只留三个文件 | 1 | S1、S2、S13、S5 |
| 自动技能只进不出 | 调大 nudge 间隔，技能纳入 git 审阅 | 1 | S16、S6 |
| 子 profile 的 cron 投递不到入口 | cron 全挂 default，再派给对应 profile | 2、3 | S1、S6 |
| profile 不是沙箱 | 一容器一 agent，各自 UID 与 home | 8 | S6、S3 |
| 备份要实测还原 | 每日 cron 备份，上线前先演练还原 | 7 | S4、S6 |
| 外部输入要先限速限触发 | 先回处理中，群里要求 @mention | 3 | S13、S18 |
