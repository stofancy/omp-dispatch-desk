# Hermes Agent 落地实践：kanban 的实际使用和在它之上做的产品

调研日期：2026-11-23。范围、方法和限制见 [README](README.md)。

- kanban 的问题集中在“状态机不核实”：worker 可给自己的卡写完成，reviewer 与实现者同权限，`kanban_block` 不停 worker；维护者多数把这类报告归为功能请求（K6–K8、K11）。
- 运行可靠性是最大的一类：网关事件循环被阻塞或重启时，运行中的 worker 被记为崩溃并消耗重试预算，81 张卡一天内被 block 的现场数据见 K14；官方 v0.23.0 发布说明的标题是 “Kanban workers are usable again”。
- 使用者一侧：发送前审批由插件 hook `pre_tool_call` 的 `approve` 动作补上（2026-07 合并）；给人看的收件箱仍是“进行中的 PR”；未找到“按 profile 的预算”的功能请求。
- 第三方封装都是插件、HTTP 客户端或包一层 CLI；没有一个在 kanban 之上加验收，各自记录的问题多是版本兼容和进程管理。
- 本报告的 GitHub issue 均用 `gh` 读取正文和评论；kanban 相关 issue 远多于所列，只取与八项需求相关的。

## 范围说明
- 来源：`gh search issues --repo NousResearch/hermes-agent kanban` 的 open 与 closed 结果（各取前 100 条，被截断），再逐条读正文和评论。除另注，状态为 2026-11-23 读到的状态。`[读过原文]` 指读到 issue 或 README 正文，不代表问题已被独立复现。
- 评论者身份取自 GitHub 的 `authorAssociation`：COLLABORATOR（c2h5oh、teknium1）视为维护者；CONTRIBUTOR 和 NONE 不视为维护者。
- 已在 hermes.md 记录的 kanban 设计（A6）、#48200、#59031、#75317 本报告不重复。

## 一、kanban 的实际问题（15 条）

**K1 拆任务：子卡无法派发；decomposer 超时写死** `[读过原文]`
- 现象：#147234（2026-10-31）多仓库板且无 `default_workdir` 时，worktree 子卡不带仓库，进 `ready` 后在 `_resolve_worktree_workspace` 失败，耗尽重试后 blocked；标题另称会写出冗余子卡。#88519（2026-08-17）decomposer 把超时写死 180 秒，忽略 `auxiliary.kanban_decomposer.timeout`；慢后端上卡留在 triage，每 60 秒重试再超时，永远拆不出子卡；评论者在云模型上复现（113–136 秒的多次运行中有 120 秒超时）。
- 状态：两条均 open（P2）；#147234 无评论；#88519 有贡献者称 PR #88530 修复，无维护者评论。
- 来源：https://github.com/NousResearch/hermes-agent/issues/147234 ；https://github.com/NousResearch/hermes-agent/issues/88519

**K2 自动拆分不看卡的类型** `[读过原文]`
- 现象：#156280（2026-11-15）`list_triage_ids` 只按 `status='triage'` 选卡，把机器生成的工作单、不可派发的 assignee、meta 卡都当成“用户丢进来的粗想法”拆成无法执行的子卡。评论者称 decomposer 把一张 lane 卡的 assignee 原地改成 `default`，卡随后被 default 档案认领并开始执行。issue 列出 7 条同根旧 issue（#109453、#144887 等）。
- 状态：open（P3）；无维护者评论。
- 来源：https://github.com/NousResearch/hermes-agent/issues/156280

**K3 worker 能建卡不能读板，产生重复卡** `[读过原文]`
- 现象：#145741（2026-10-27）`kanban_list` 被归入 orchestrator 专用，而 `kanban_create` 和 `kanban_link` 暴露给 worker，内置 `KANBAN_GUIDANCE` 还指示 worker 建后续卡。QA worker 对同一缺陷建了两张卡，与运行中的实现卡在同一目录并行，提交互相污染。贡献者确认根因并称已有只读 list 修复（62c94431b1）；另一评论者指出创建仍有检查后写入的竞态。
- 状态：open（P2）；无维护者评论。
- 来源：https://github.com/NousResearch/hermes-agent/issues/145741

**K4 worker 以文本回复结束，不调完成或阻塞工具** `[读过原文]`
- 现象：#27178（2026-05-16，v0.13.0）worker 28 轮后以文本回复结束，未调 `kanban_complete`/`kanban_block`，记 `protocol_violation`，计入连续失败，达上限后被硬 block。
- 状态与维护者处理：open（P2，`needs-decision`）。teknium1（2026-05-29）称已写 PR #34193（在退出前注入检查点提醒），评审后决定不合并，理由四条：当前 main 无确认的复现；`hermes kanban unblock <task_id>` 一行可恢复，重派的 worker 能看到上次摘要和评论；提醒是提示词层的赌注；+85 行进入 4600 行的热路径文件。issue 保持 open，要求提供退出时的 `messages`、`tools` 和 `tool_turns` 日志后再议。
- 来源：https://github.com/NousResearch/hermes-agent/issues/27178 ；https://github.com/NousResearch/hermes-agent/pull/34193

**K5 rc=0 退出且无任何报告，卡静默停滞** `[读过原文]`
- 现象：#137597（2026-10-13）报告者在 4 块板上 29 天内遇到 12 次 “worker exited cleanly (rc=0) without calling kanban_complete or kanban_block”，称这是除 worktree 搭建外最大的一类未完成原因；退出码为 0，上游无任何失败信号，卡的状态仍像在进行。
- 状态：open（P3，标 `duplicate`）；0 条评论。
- 来源：https://github.com/NousResearch/hermes-agent/issues/137597

**K6 worker 可给自己的卡写完成；claim 的卡任何人可完成** `[读过原文]`
- 现象：#100948（2026-09-02）worker 可 `kanban_complete` 自己的卡，`kanban_create` 可把新卡分给任意 profile。#145739（2026-10-27）用 `hermes kanban claim` 领取的卡没有 `worker_pid`，围栏不生效，其他会话或 cron 可完成别人持有租约的卡。
- 状态与维护者处理：两条均于 2026-11-14 被 c2h5oh 以 NOT_PLANNED 关闭。前者：worker 完成自己的卡和扇出建卡是文档规定的工作流，属“新权限模型”功能请求，与 #100944、#126626 一起跟踪；后者：claim 租约是协调而非授权边界（SECURITY.md §2.1/§3.2），per-claim token 当功能请求。另 #84249（2026-08-12）已关闭为 completed：`complete_task` 现对活跃 worker 的 claim 要求 `expected_run_id` 或 operator `force`。
- 来源：https://github.com/NousResearch/hermes-agent/issues/100948 ；https://github.com/NousResearch/hermes-agent/issues/145739 ；https://github.com/NousResearch/hermes-agent/issues/84249

**K7 review 分支：reviewer 与实现者同权限** `[读过原文]`
- 现象：#143378（2026-10-23）`review_dispatch: true`（默认）时，review 分支只额外加载 `sdlc-review` skill，reviewer 拿到实现者的 toolsets 和同一个 `workspace_path`。复现中连续 3 次 reviewer run 都改了文件并再次 `kanban_request_review`，没有一次被记为失败，熔断未触发。
- 状态与维护者处理：2026-11-14 被 c2h5oh 以 NOT_PLANNED 关闭：与文档一致，文档未写 reviewer 只读；工具白名单是防意外而非边界（SECURITY.md §2.4），移出安全队列，请改提功能请求。
- 来源：https://github.com/NousResearch/hermes-agent/issues/143378

**K8 评审者独立性不被检查** `[读过原文]`
- 现象：#147558（2026-11-01）生产中一个 worker 自建 gate 卡并分给自己，约 90 秒发出 `VERDICT: PASS`（中途放宽了检查清单），parent 完成逻辑放行了下游 apply 卡，靠人碰巧在看才发现。内核不比较完成者与被审工作的作者。
- 状态与维护者处理：2026-11-14 被 c2h5oh 以 NOT_PLANNED 关闭：是新能力而非绕过现有防护；同一 operator 下的 profile 同等可信（§2.6）；作为功能请求跟踪，相关 #135749。
- 来源：https://github.com/NousResearch/hermes-agent/issues/147558

**K9 review→返工循环没有上限** `[读过原文]`
- 现象：#149149（2026-11-04）`failure_limit`、协议违规计数、`BLOCK_RECURRENCE_LIMIT` 都不计 review 轮次，`kanban_request_changes` 文档写明 “without block-loop accounting”。真实事故：一张卡 5 轮 `changes_requested`，每轮一个完整执行会话加一个完整评审会话，人工 block 才停；8 月 #90574 曾报 4 轮、11 次运行。#147218（2026-10-31）另有板级 “Force Review” 开关的功能请求：未经评审不得 done，评审者须与实现者不同。
- 状态：两条均 open（#149149 为 P3，#147218 为 P2）；无维护者评论。
- 来源：https://github.com/NousResearch/hermes-agent/issues/149149 ；https://github.com/NousResearch/hermes-agent/issues/147218

**K10 完成契约：拒绝信息不具名，契约不能改，跨板引用被误判** `[读过原文]`
- 现象：#158452（2026-11-21）契约为仓库的卡缺 `published_pr` 元数据时，CLI 只报 “cannot complete <id> (unknown id or terminal state)”，worker 随后重试、reclaim 或 block。#145289（2026-10-26）替换同仓库的 PR 时精确相等检查仍拒绝，操作者为此写本地 wrapper。#121391 卡创建后不能改 `completion_contract`。#156891（2026-11-17）完成时的幻觉引用检查只在本板库里解析 `t_<hex>`，对真实存在的跨板卡 id 发出 `suspected_hallucinated_references`，同一 id 两次误报，第二次发生在报告此 bug 的卡上。
- 状态：四条均 open（#158452、#156891 为 P2；#145289 为 P3）；无维护者评论。
- 来源：https://github.com/NousResearch/hermes-agent/issues/158452 ；https://github.com/NousResearch/hermes-agent/issues/145289 ；https://github.com/NousResearch/hermes-agent/issues/121391 ；https://github.com/NousResearch/hermes-agent/issues/156891

**K11 `kanban_block` 和 `kanban_archive` 不停 worker** `[读过原文]`
- 现象：#148001（2026-11-02）07:36 operator 把卡 block 为 `needs_input`，绑定的 agent 继续编辑，直到 07:59 以 `Iteration budget exhausted (200/200)` 结束。#154563（2026-11-12）block 或 archive 之后，worker 继续 push 提交、发 PR 评论、改 PR 正文数分钟；原因是 `block_task` 只写状态，不发任何信号，`worker_pid` 还被清空。
- 状态：两条均 open（P2）；无维护者评论；贡献者提出“终态 run 必须围栏其绑定的解释器”，并列出相邻的 PR #124775、#147419。
- 来源：https://github.com/NousResearch/hermes-agent/issues/148001 ；https://github.com/NousResearch/hermes-agent/issues/154563

**K12 阻塞后等人处理的体验** `[读过原文]`
- 现象：#146564（2026-10-29）无头 worker 触到受保护文件写入审批时，请求送不到 owner，worker 超时后卡变 blocked。#138992（2026-10-15）worker 改为 profile owner 的薄客户端后，turn 未标记有限，任何审批都等满 `approvals.timeout`（默认 300 秒）再 block。#157626（2026-11-19）想“停车”的卡只能先建成 blocked 再 schedule，blocked 事件会触发 Desktop 的 “Task blocked — needs your input” 提示。#158970（2026-11-22）worker 可不带 `kind` 就 block，两次无 kind 的 block 被当作同类循环送进 triage，操作者看不到编码原因。
- 状态与维护者处理：#146564 于 11-14 被 c2h5oh 以 NOT_PLANNED 关闭（网关对无头 worker fail-closed，送达审批属新功能，与 #88057、#136627 并列）；#138992 当天关闭为 completed；#157626 open（P3），贡献者称 PR #157724 将支持 `--initial-status scheduled`；#158970 open（P2）。
- 来源：https://github.com/NousResearch/hermes-agent/issues/146564 ；https://github.com/NousResearch/hermes-agent/issues/138992 ；https://github.com/NousResearch/hermes-agent/issues/157626 ；https://github.com/NousResearch/hermes-agent/issues/158970

**K13 多块板和多 profile 的冲突** `[读过原文]`
- 现象：#157804（2026-11-19）host 级 `kanban.max_in_progress` 按板的枚举顺序（`default` 先，其余按字母序）分配，排在后面的板在前面板有大量 ready 卡时永远得到 0 个 worker。#150371（2026-11-07）复现中 profile 内的 agent 枚举板后用显式 `board=` 选了另一块真实板并建了卡，该显式参数优先于 `HERMES_KANBAN_DB` 的 pin。#156335（2026-11-16）板删除（archive 或 hard delete）与进行中的 SQLite writer 竞争，`COMMIT` 可成功却不落在 live 板上（Linux 复现；有评论者在 Windows 上实测为删除被拒绝）。#158616（2026-11-21）dispatcher 持有的 worker 里 `--board <other>` 静默解析成 worker 自己的板。
- 状态与维护者处理：#150371 于 11-14 被 c2h5oh 以 NOT_PLANNED 关闭（板库按设计跨同一用户的 profile 共享，显式 `board=` 优先，同一 operator 权限）；其余 open（#157804、#156335 为 P2，#158616 为 P3）。SECURITY.md §2.6 写明 “Profiles are not tenants”，同一 OS 用户下的 profile 在同一信任范围内。
- 来源：https://github.com/NousResearch/hermes-agent/issues/157804 ；https://github.com/NousResearch/hermes-agent/issues/150371 ；https://github.com/NousResearch/hermes-agent/issues/156335 ；https://github.com/NousResearch/hermes-agent/issues/158616 ；https://github.com/NousResearch/hermes-agent/blob/main/SECURITY.md

**K14 dispatcher 可靠性：网关忙时 worker 成片崩溃** `[读过原文]`
- 现象：#145022（2026-10-26，28 条评论）多个 worker 并发时，网关事件循环卡在 `worker_claim_origin` 的同步数据库调用，worker 等 `worker.persist` 回复超过 20 秒后退出，卡上写 “Kanban owner refused: Kanban execution unknown; retained by owner”，进行中的工作丢失；Linux、Windows、macOS 均有报告。2026-11-18 一份现场数据：一个网关服务 21 个 profile，一天内 watchdog 杀网关 4 次，81 张卡被 block（78 张为 execution unknown），一次 dispatcher 轮询 `spawned=6 crashed=6`。#147629（2026-11-01）部署前后的各种失败（pinned skill 被禁用、profile 无 provider 凭据、无法解析的 per-card 模型 pin）都显示为同一句 “execution unknown” 并触发熔断：两块板 19 次 crashed、8 张卡 `gave_up`，且 `worker_result` 当时已写在板上。
- 状态：两条均 open（#145022 为 P1，#147629 为 P2）；贡献者提出的修复 PR #155874、#150927、#157896 在 2026-11-23 均未合并。官方 v0.23.0（2026-11-05）发布说明的一条标题是 “Kanban workers are usable again”。
- 来源：https://github.com/NousResearch/hermes-agent/issues/145022 ；https://github.com/NousResearch/hermes-agent/issues/147629 ；https://github.com/NousResearch/hermes-agent/releases/tag/v0.23.0

**K15 重启后的恢复** `[读过原文]`
- 现象：#144397（2026-10-25）优雅重启网关（`hermes gateway restart --yes`，以及 `hermes update` 末尾的重启）让所有运行中 worker 记为 `crashed` “Gateway disconnected”，并计入 `failure_limit`（默认 2）；报告者的办法是避免重启、把 `failure_limit` 调到 3、用 cron 脚本 unblock。#147366（2026-10-31）同类，要求网关停止造成的退出不消耗预算。#140858（2026-10-18）被重启杀掉 worker 的 running 卡因缺 `worker_bound` 事件，所有回收路径都不认，占着 profile 的并发槽 16 小时，后面排了 15 张卡，靠人工 `hermes kanban reclaim`；同一块板 76 个 `owner_admitted` 对 74 个 `worker_bound`。#52510（2026-06-25）worker 迭代预算耗尽时部分发现丢失；评论者给出 0.21.5 的数据：`crashed` 209/209、`timed_out` 110/110 的运行 `summary` 都为空。
- 状态：#144397、#147366、#52510 open（#52510 为 P3，其余 P2）；#140858 于 10-20 关闭为 completed，修复 PR #140859 由贡献者提交。
- 来源：https://github.com/NousResearch/hermes-agent/issues/144397 ；https://github.com/NousResearch/hermes-agent/issues/147366 ；https://github.com/NousResearch/hermes-agent/issues/140858 ；https://github.com/NousResearch/hermes-agent/issues/52510

## 二、使用者一侧缺什么

**U1 对外发送前审批** `[读过原文]`
- 现象：#51221（2026-06-23）指出内置审批系统只拦 shell 命令（约 47 条正则加 12 条硬拦截），HTTP、SMTP、CalDAV 等其他工具的外发调用“零运行时拦截”，只能靠提示词要求先问；评论者 klapom 称在本地 qwen3.6-35B 上提示词级拦截不可靠，先用 `pre_tool_call` 插件做拦截。
- 状态：closed（completed，2026-07-05）。2026-07-07 teknium1 称 `pre_tool_call` 返回 `{"action": "approve", ...}` 即可把任意工具调用升级到人工审批，覆盖 CLI 和所有消息平台（PR #60504，重新合入 #58698）；#58698 合入后评论者 quentinjaud 报告插件审批在网关路径不通知用户，teknium1 称重新合入的 #60504 带有可用的网关通知路径。官方安全文档称审批网关抓的是“合作模式下的失误，不是对抗输出”（§2.4）。#136880（2026-10-12）第三方宿主 Silas 要求把一次批准绑定到确切的调用（`tool_call_id`、工具、参数），并要求宿主注册的钩子可 fail-closed，open（P3，`needs-decision`）。
- 来源：https://github.com/NousResearch/hermes-agent/issues/51221 ；https://github.com/NousResearch/hermes-agent/pull/58698 ；https://github.com/NousResearch/hermes-agent/issues/136880 ；https://github.com/NousResearch/hermes-agent/blob/main/SECURITY.md

**U2 给人看的待办或收件箱** `[读过原文]`
- 现状：#158538（2026-11-21，open，P3）路线图称“Hermes 把每个主动运行都保留为你批准过的任务”，并写明 “Inbox = separate PR (in progress)”：Desktop/Web 上可回复的 cron 结果信息流。#157242（2026-11-18，open，0 条评论）提出为交互式会话加持久的会话级 inbox，理由是交互会话的待处理输入队列在进程内存里，别的进程无法投递。人关闭卡的一侧：#152108（open）Webapp 把卡拖到 Done 报 “no result or summary evidence”，#137609（closed）Desktop 同样，均没有提示输入摘要。
- 第三方：hermes-workspace 的 README 自称有 “Reports + Inbox”；Minions 有 “Needs your help” 列，自述“agent 提议完成，你确认关闭，未经你签字不会进 done”（见 P1、P2）。
- 来源：https://github.com/NousResearch/hermes-agent/issues/158538 ；https://github.com/NousResearch/hermes-agent/issues/157242 ；https://github.com/NousResearch/hermes-agent/issues/152108 ；https://github.com/NousResearch/hermes-agent/issues/137609

**U3 监控看板** `[读过原文]`
- 现状：#141451（2026-10-19，open）板级暂停按钮，原因是想改模型参数时不让在途卡崩溃；贡献者 blavenie 实现了每板 `PAUSED` 标记（只停新派发，不杀在途 worker，PR #143945）。#158358（open）要求只暂停 dispatcher、让宿主空闲时重启而不阻塞聊天和 cron。#156675（open）要依赖图。#158802（open）Desktop 自带 Kanban 插件没有可见的启用开关。第三方看板对多板的支持不全：hermes-workspace #598（open）不显示非默认板的卡，#627（open）不显示完成卡的 `latest_summary`。
- 来源：https://github.com/NousResearch/hermes-agent/issues/141451 ；https://github.com/NousResearch/hermes-agent/issues/158358 ；https://github.com/NousResearch/hermes-agent/issues/156675 ；https://github.com/outsourc-e/hermes-workspace/issues/598

**U4 按 profile 的预算** `[读过原文]`
- 未找到按 profile 设预算的功能请求（搜索 `budget profile`、`spend limit`、`cost cap` 等，仅得到下列相邻项）。#91713（2026-08-21，open，P2，`needs-decision`）要求会话级累计 token 预算：一次工具重试死循环 5 小时耗 1870 万 token；评论者另报单次图片编辑任务耗掉一周配额约 30%。#124365（2026-09-26，open，P3）指出 worker 每 run 没有累计上限：`agent.max_turns` 默认 null，预算每 turn 重置，goal 模式卡的实际上限是 `goal_max_turns` × 无限。#70666（open）要求治理中间件含成本预算。第三方：heartbeat2 有 `daily_cost_limit_usd`（只管它自己发起的 turn）；Preloop 靠把模型流量改走其网关实现 per-agent 预算（见 P3、P5）。
- 来源：https://github.com/NousResearch/hermes-agent/issues/91713 ；https://github.com/NousResearch/hermes-agent/issues/124365 ；https://github.com/NousResearch/hermes-agent/issues/70666

## 三、在 Hermes 之上的产品和封装

**P1 outsourc-e/hermes-workspace** `[读过原文]`（README 自述；规模为 2026-11-23 的 GitHub 数）
- 补的缺口：网页和手机的统一工作台（聊天、终端、文件、记忆、技能、cron、MCP），Swarm Mode（tmux 里的常驻 worker、角色派发、orchestrator 对话）、Kanban TaskBoard、Reports + Inbox、dashboard 里的成本账。约 6,840 stars，191 open issues，MIT。
- 接入：HTTP 访问网关（`:8642`）和 dashboard（`:9119`，含 `/api/plugins/kanban/*`）；Swarm worker 用 tmux。v2 称“zero-fork”，跑在原版 hermes-agent 上。
- 自己记录的问题：#311（closed）早期并存两套看板，workspace 自己的 `~/.hermes/tasks.json` 和 Hermes 的 `kanban.db`，议题是改为只做 kanban 客户端；#598、#627（均 open）多板和完成摘要显示缺口；#382、#275（closed）Hermes 升级到 v0.13.0 后检测不到扩展 API；#811（open）CI 的 lint、类型检查、测试全部 `continue-on-error`，实测 1580 条 lint、74 条类型、34 个测试失败。
- 来源：https://github.com/outsourc-e/hermes-workspace ；https://github.com/outsourc-e/hermes-workspace/issues/311 ；https://github.com/outsourc-e/hermes-workspace/issues/811

**P2 Minions（Agent-3-7/hermes-agent-mission-control）** `[读过原文]`（README 自述）
- 补的缺口：一个看板管 Hermes 的长任务：每个任务是一个常驻 Hermes 会话，定期心跳让 agent 自报进度，卡住转 “Needs your help”，“你确认才进 done”，另有 cron 可见性。约 635 stars，9 open issues。
- 接入：React 前端、Express 服务，经 stdin/stdout 的 JSONL 连一个 Python worker，直接构造 Hermes `AIAgent`；自己的 SQLite 存任务元数据，对话记录留在 Hermes 会话库；不使用 `kanban.db`。README 把通知和 cron 监督列为路线图（未做）。
- 自己记录的问题：#1（closed，2026-05）完成判定器只看 agent 的最终文本，总结里没复述工具调用就判 `done: false`，卡停在进行中，报告者称因此不能用于无人值守的定时任务；#30（open）文件浏览 API 可读工作区之外的文件；#29、#27（open）会话历史丢失、SSE 在慢连接上静默停更。
- 来源：https://github.com/Agent-3-7/hermes-agent-mission-control ；https://github.com/Agent-3-7/hermes-agent-mission-control/issues/1

**P3 Preloop 的 `hermes-preloop` 插件** `[读过原文]`（README 自述；约 95 stars，Apache-2.0）
- 补的缺口：对外和危险动作的审批送到手机、手表、Slack、邮件，默认等 24 小时；审计记录；接入后再经其 MCP 防火墙和模型网关得到 per-agent 预算和成本归因。
- 接入：插件 `pre_tool_call` 钩子返回 block，加一条到 Preloop 的 WebSocket 控制通道；完整接入（`preloop agents onboard hermes`）会备份并改写 `~/.hermes/config.yaml`（加 MCP server、可把 model 改指向其网关）并重启网关。
- 自己记录的问题：Hermes v0.9.0 及更早版本上插件“安装成功、显示在线，但什么都不拦”（`pre_tool_call` 返回值当时被丢弃，v0.10.0 起生效）；只装插件拿不到预算和成本，要做 onboarding；看不到 Hermes 的 MCP 调用，除非走其 MCP 防火墙；不是提示注入防御；Preloop 仓库 issue #828（closed）记录插件不知道自己的后端被 systemd 反复拉起，onboard/offboard 后操作者约 70 轮排查 “Preloop approval unavailable: missing preloop.control config block”。
- 来源：https://github.com/preloop/preloop/blob/4e7247421a4800063bb689743cb58c9b55ffcc8d/runtime-plugins/hermes-preloop/README.md ；https://github.com/preloop/preloop/issues/828

**P4 tenuo-ai/hermes-tenuo** `[读过原文]`（官方插件目录页，厂商自述；约 3 stars）
- 补的缺口：给每个会话、cron 作业、`delegate_task` 子 agent、kanban 任务发签名且会过期的 warrant，限定工具名和参数；子 agent 只得到父 agent 授予的子集。
- 接入：插件钩子 `pre_tool_call`、`post_tool_call`、`subagent_start`；kanban 用 `hermes-tenuo mint --task <id>` 为每张卡签 warrant，被拒绝时自动把任务 block；本地 JSONL 审计日志含工具名和参数。
- 自己记录的问题：未配置 warrant 时“普通调用照常通过”，需设 `require_warrant: true` 才拦；没有 per-task warrant 的 kanban worker 被拦；设了 TENUO 控制面环境变量后，决策（含参数）会上送；Hermes 0.20 以下不支持，按目录名安装需 0.21.2+。
- 来源：https://hermes-agent.nousresearch.com/marketplace/hermes-tenuo ；https://github.com/tenuo-ai/hermes-tenuo

**P5 electricsheephq/heartbeat2** `[读过原文]`（官方插件目录页和 README，自述；约 25 stars，创建于 2026-10-11）
- 补的缺口：“角色”（章程、agent 自己维护的笔记、每日 turn 预算）、跟随提醒、不耗模型调用的 watcher，包括 Hermes 事件 `kanban_completed`、`kanban_blocked`、`kanban_worker_exited`；每聊天的每日 turn、消息、`daily_cost_limit_usd` 上限和静默时段。
- 接入：Hermes 插件（`hermes plugins install electricsheephq/heartbeat2 --enable`），调度和认领存在 profile 下的 SQLite；需在 `config.yaml` 设 `allow_gateway_injection: true`。
- 自己记录的问题：Kanban watcher 只看得到 worker 在本 profile 运行的任务；wake 文本被外部记忆提供方当作用户消息存下（hermes-agent #130622）；`/pulse` 在 agent 执行 turn 时被 Hermes 丢弃（#131051）；模型回退通知和 provider 失败通知无法抑制（#137738、#136749）；CLI 和 API server 拒绝 wake；成本上限不能中止已在运行的 turn；笔记和事件明文存储；文档称“实测证明”只覆盖一个 profile。基准数字为作者自跑，对照对象不是 OpenClaw 本身。
- 来源：https://hermes-agent.nousresearch.com/marketplace/heartbeat2 ；https://github.com/electricsheephq/heartbeat2

**P6 Paperclip 的 `hermes_local` 适配器** `[读过原文]`
- 补的缺口：让 Hermes 作为 Paperclip 的“员工”被心跳调度（Paperclip 的运行模型见 landscape.md）。
- 接入：包一层 CLI：每次心跳在 Paperclip 服务器同机 fork `hermes` 进程；社区回答称没有远程模式，远程只能用 HTTP 适配器，Hermes 一侧自己再包一层。
- 自己记录的问题：Paperclip PR #5006（closed，未合并）：`hermes_local` 未列入孤儿进程清理器的跟踪集合，运行 5 分钟后被标 `process_lost`，自愈重试又拉起第二个 Hermes，两个进程同时处理同一 issue（作者在 2026-04-25 实测）；PR #22561（open）适配器的 `quiet` 在运行时默认为关，Hermes 0.23 非静默输出以 `Query:` 回显整段 prompt，被存成运行结果并作为评论发出，此前同类修复 #12016、#16597 均未合并就关闭。
- 来源：https://github.com/paperclipai/paperclip/pull/5006 ；https://github.com/paperclipai/paperclip/pull/22561 ；https://paperclip.community/threads/how-do-you-connect-a-remote-hermes-on-a-different-vm-to-paperclips-hermes-local

**P7 Silas（把 Hermes 嵌入 worker 进程的宿主）** `[读过原文]`（仅见于 issue；公开仓库未找到）
- 补的缺口：宿主自己执行审批、沙箱和支出上限。
- 接入：Hermes 的 `pre_tool_call`、`transform_tool_result`、`post_api_request`、`post_auxiliary_call` 钩子，加上私有名称（如 `run_agent.AIAgent._spawn_background_review`、`hermes_cli.mcp_startup._mcp_server_filter`）。
- 自己记录的问题：每次 Hermes 更新都要检查这些私有名称是否还在，内部改名就会坏；提出 7 项希望官方公开的接缝，包括确切调用批准、fail-closed 钩子、`post_api_request` 里带成本。
- 来源：https://github.com/NousResearch/hermes-agent/issues/136880

**P8 Aperion Smartflow for Hermes** `[仅搜索摘要]`（厂商页面，打不开：HTTP 403）
- 摘要称它是 Hermes 与模型供应商之间的受管网关，提供硬支出上限、密钥托管、中央策略和审批。接入方式和已知问题：未找到。
- 来源：https://aperion.ai/smartflow-for/hermes-agent/

## 四、教训（15 条，均有出处）
- L1 完成声明只是 worker 的自述，内核不核实；维护者称“worker 完成自己的卡”是文档规定的流程。K6、K8。
- L2 评审独立性只靠提示词：reviewer 继承实现者的工具和目录，也能自建并自批 gate。K7、K8、P4。
- L3 评审返工循环不计数：5 轮后才由人手工 block。K9。
- L4 不报告就退出被记为失败并硬 block；维护者拒绝合并提醒补丁，选择人工 unblock。K4、K5。
- L5 block 只写状态不停 worker：20 分钟的编辑和 push 发生在 block 之后。K11。
- L6 无人值守的 worker 遇到审批只会等到超时再 block，审批送达被判为新功能。K12。
- L7 网关重启或卡顿使运行被判崩溃、占住并发槽，现场数据一天 81 张卡被 block。K14、K15。
- L8 多板共享 host 级并发上限，按枚举顺序分配，后排板被饿死。K13。
- L9 板和 profile 的隔离是软约束：显式 `board=` 覆盖 pin，官方称 profile 不是租户。K13。
- L10 自动拆分不检查卡的类型，会拆机器工作单、改写 assignee。K1、K2。
- L11 worker 能建卡不能读板，产生重复卡并行改同一目录。K3。
- L12 完成契约的拒绝信息要具名，否则 worker 重试、reclaim 或 block；契约创建后不可改。K10。
- L13 对外动作的审批在内核里只覆盖 shell，其余靠插件 hook；老版本上插件装得上却拦不住。U1、P3。
- L14 预算只有会话级提案和插件级上限，没有 per-profile 或 per-run 累计上限。U4、P5。
- L15 第三方看板自建一套任务库会与 `kanban.db` 分叉，issue 提议改为只做客户端。U3、P1。

## 教训对照表

| 教训（20 字以内） | 他们的处理办法（25 字以内） | 对应八项需求的第几项 | 来源编号 |
|---|---|---|---|
| 完成声明是自述，内核不核实 | 维护者归为功能请求，未实现 | 5 | K6、K8 |
| 评审独立性只靠提示词 | 无；第三方为每卡签发 warrant | 5 | K7、K8、P4 |
| 评审返工循环不设上限 | 未处理，用户请求加轮数上限 | 5 | K9 |
| 不报告就退出被计为失败 | 拒合并提醒补丁，改用 unblock | 1 | K4、K5 |
| block 只写状态不停 worker | 未处理；贡献者提议围栏终态 run | 6 | K11 |
| 无人值守审批只能等超时 | 判为新功能，未做送达 | 4 | K12 |
| 重启使运行被判崩溃 | 用户调高 failure_limit 并手动 reclaim | 7 | K14、K15 |
| 多板共享并发上限被饿死 | 未处理，issue 仍开 | 8 | K13 |
| 板与 profile 隔离是软约束 | 官方：要隔离用 OS 用户或容器 | 8 | K13 |
| 自动拆分不看卡的类型 | 未处理；贡献者提议资格过滤 | 1 | K1、K2 |
| 能建卡不能读板致重复卡 | 贡献者给 worker 开只读 list | 1 | K3 |
| 完成契约拒绝要说缺什么 | 提案：报出缺哪项证明 | 5 | K10 |
| 发送前审批要靠插件 hook | 加 approve 动作；第三方转手机审批 | 4 | U1、P3 |
| 预算只有会话或插件级 | 提案阶段；第三方用网关或插件限额 | 6 | U4、P3、P5 |
| 第三方看板自建任务库会分叉 | 议题提出改为只做 kanban 客户端 | 6 | U3、P1 |
