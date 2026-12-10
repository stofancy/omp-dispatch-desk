> 说明：本文里的 `/tmp/ha_*` 等路径是写作时的本地证据文件，没有放进仓库，无法从仓库复现。

# Handoff-Audit：之前的转发改动上线了吗，为什么没挡住 T2 的 10 轮审查

**结论：改动已经上线，也按设计在运行，但它没有解决这次的问题。** PR #26 让审查发现原样转给负责 agent，它确实做到了；可这次 10 轮的根因不是发现在转交时走了样，而是外发对账这一块一直没有约定做到什么程度算合格（下面称「合同」）。前 4 轮没有合同，审查者每轮都试出新的输入写法，负责 agent 也照着审查建议逐个补；第 8 轮（Review8）之后主会话才第一次定下合同，之后又改了 2 次（Review9、Review10 之后各一次），每次改完又审出新的漏洞。模型都是 opus-5-5、推理强度都是 medium，这一点和你的判断一致。
- 问 1（改过汇报和转发的 PR）：stofancy/omp-dispatch-desk 的 #7（12-01，已有负责 agent 的任务一律用 write 转交）、#17 和 #25（外部消息降噪和分拣）、#26（12-04 13:30 合并，任务卡三方共用一份、审查发现由程序原样转交、汇报开头由程序原样贴出、审查分级）。
- 问 2（是否生效）：生效。插件目录是 ~/workspaces/sidecar/omp-chengxiangfu，HEAD 停在 4a321ea，也就是 #26 的合并提交，12-04 13:30:56 pull 进来；主会话 12-09 09:20 新开，在这次 pull 之后。主会话 12-09 共收到 18 条由程序贴出的 `[REPORT …]`，审查通过时也记下了 report_hash，都是 #26 的行为。注意：本地 main 落后 origin 16 个提交，#27–#30（12-09 合并）没有加载，不过这四个 PR 和转发无关。
- 问 3（生效了为什么没挡住）：有四环出了问题。① 发现转得原样，可每一轮要审什么、审到哪一步为止都没有约定。② 审查规则要求「搜同类、试着找出不成立的地方」，没有说到哪里为止；外发对账本来只报不拦，结果仍被按阻断处理。③ 任务卡每个事项只保留最近一次审查发现，Review5、6、7 并行审同一个 T2，后一轮把前一轮的发现盖掉了；不过负责 agent 14:20 自己读了 Review5 全文，Review8 判面板通过，这次覆盖没有多出审查轮次，只是隐患。④ ReportVisibilityCodeReview 这个名字和审查者名字的格式对不上，它的结论没能写进任务表，只能由主会话转述。
- 可选的改法（不需要你在这里定）：(a) 每个事项的合同写进任务卡，审查只对合同审，超出合同的记成可改进；(b) 审查发现按审查者分开存，不再按事项只留一份；(c) 改变阻断与否的依据：按出错的后果判（只报不拦的功能出错，不算阻断）；(d) 同一类问题连续 2 轮不过，程序就停下来让你或主会话改合同；(e) 审查者名字认不出时给出提示，不再直接拒收。
- 没核实：负责 agent 每次请求注入的任务卡不写进会话文件，所以它实际看到的卡是按代码和事件推出来的（推断）。已核实：今天 09:02 重启后续上的是 12-09 那个主会话（主会话文件里有对应的 session_activation 记录）。

## 证据清单（2026-12-10 09:30–09:45 CST 读取）

### 问 1：相关 PR（`gh pr list -R stofancy/omp-dispatch-desk --state merged`）
| PR | 合并时间（UTC） | 改了什么 |
|---|---|---|
| #7 fix/wake-owner-asks | 2026-12-01 09:22 | 已有负责 agent 的任务一律用 `write agent://<owner>` 转交；重启后叫醒原负责 agent；待定事项结构化 |
| #17 feat/inbox-noise | 2026-12-03 06:52 | 外部消息降噪：PR 事件只推评论、改动请求和合并；纯致谢由分拣丢掉；已关任务的消息不再路由 |
| #25 feat/triage-group | 2026-12-04 05:29 | @组 和 @channel 广播先分拣，不再直接送进主会话 |
| #26 feat/handoff-contract | 2026-12-04 05:30 | 意图块；复述交回；汇报文件由程序原样贴出前 12 行；审查发现原样进负责 agent 的任务卡（`failedReviews`）；审查分级（阻断/可改进）；复审先核上一轮那一类；三方共用同一张卡 |
| #27–#30 | 2026-12-09 01:56–04:00 | 外部子代理、PR 未合并不许结束、取消时的提问、CI。都和转发无关 |

### 问 2：生效情况
- `readlink ~/.omp/plugins/node_modules/omp-chengxiangfu` → `~/workspaces/sidecar/omp-chengxiangfu`（`omp-plugins.lock.json` 里 enabled=true）。
- `git log -1` → `4a321ea… 2026-12-04 13:30:24 +0800`（Merge PR #26）；`git reflog` → `HEAD@{2026-12-04 13:30:56}: pull: Fast-forward`，这之后再没有 checkout 或 pull；`git status` 是干净的，比 origin/main 落后 16 个提交（723f787…139988a，都是 12-08 到 12-09 的）。
- `ps`：omp 主进程和常驻服务都在 12-10 早上重启过。主会话文件第一条记录在 12-09 早上，晚于 12-04 的 pull，所以 12-09 整天跑的就是 4a321ea。
- 运行中的实际行为：主会话会话文件里 `customType=dispatch-desk-report` 的 `[REPORT · task … · review passed by …]` 消息共 18 条，时间都在 2026-12-09（UTC），例如 02:01 PR-Merge-Gate/T2、04:00 前后 Report-Visibility/T1。events.jsonl 里 T1 两次审查通过（04:00:16、04:31:53）都带 `report`、`report_hash`，紧接着有 `report_shown`，这是 #26 才有的字段和事件。
- 结论：#26 生效了；#27–#30 没加载，但和本题无关。

### 问 3：T2 逐轮对照（events.jsonl 的 review 事件、主会话 write 和 task 原文，见 /tmp/ha_main_writes.txt 与 /tmp/ha_findings.txt）
| 时间（UTC） | 审查者 | 结论 | 主会话转给负责 agent 的话 | 问题出在哪一环 |
|---|---|---|---|---|
| 13:32 | ReportVisibilityCodeReview | 不过，但没写进任务表 | 13:39 write 由主会话转述要点，原话是「Because the reviewer's name didn't match, its verdict didn't make it onto the task card」 | `REVIEWER_NAME=/^(.+)Review\d*(?:-\d+)?$/` 把名字拆成 `ReportVisibilityCode`，找不到这个负责 agent，`tasktable_review` 被拒；发现没走原样转交 |
| 13:46 | Review3 | 通过，记在整个任务上（没带 item） | 「Don't treat that as a pass for the whole task」 | 只审了一个分支，结论却记在整个任务上；主会话只能口头更正 |
| 14:07 | Review4（第 1 块） | 不过，4 条阻断 | 「Fix it according to the review findings on the task card」 | 简报只列要查的点，没说对账要做到什么程度；第 4 条和发现 2（发送目标对不准）开启了对账这条线 |
| 14:13 | Review6 | 不过：sameTarget | 「the sameTarget blocker is on the task card」 | 审查者自己给了修法（「extract identifiers…」），负责 agent 照着补 |
| 14:16 | Review5（面板，和 6、7 并行） | 不过 | 14:17「findings on your task card」 | 14:18 Review7 写入后，T2 的 `i.review` 被覆盖，Review5 的发现就从卡上消失了（`failedReviews` 每个事项只取最近一次）。但负责 agent 14:20:34 `read agent://ReportVisibilityReview5` 读到了全文，Review8 判面板通过，覆盖没有多出轮次 |
| 14:18 | Review7 | 不过：正文进 hay、短 PR 号 | 14:19 主会话转述两条，并说「the task card has the original text」 | 审查建议「只取这些开关的值」，修法又落到了解析命令文字上 |
| 14:31 | Review8 | 面板过；对账 4 条阻断 | 14:32「4 rounds on this one problem… won't converge… switch to an approach that has a boundary」，第一次定合同：只按回执里的标识对账，对不上标 ❔ | 合同到这时才第一次定下 |
| 14:50 | Review9 | 不过：正则从正文里抓到链接 | 14:50 合同第 1 次修改：只取 JSON 结构化字段，或 gh 单独成行的链接 | 定下后第 1 次修改 |
| 14:56 | Review10 | 不过：同一次调用里前一条命令的输出被当成回执 | 14:56 合同第 2 次修改：只有单条命令的 bash 调用才给标识 | 定下后第 2 次修改；Review10 这一轮的 4 条阻断，都是「只报不拦」的功能误判 |

- 转交有没有走样：Review4–10 的发现都由 `tasktable_review` 原文写入 events.jsonl（findings 长度 1126–2048 字），程序原样放进卡里。主会话 write 原文按转述程度分三类：纯指向任务卡，不复述发现——14:07、14:14、14:17；复述要点，同时指向卡或原文——13:46（逐条复述 Review3 的四条可改进，指向 agent://ReportVisibilityReview3，因为那次是通过，卡上不显示）、14:19、14:32（概括 Review8 的 4 条）、14:50（「Both blockers are the same kind of problem…」）、14:56（「every round has been another way some other text slips in」）；只能复述、卡上没有——13:39（CodeReview）。除 13:39 外，负责 agent 每轮都能在卡上或审查者输出里看到原文，所以走样不是主因，主因是没有合同。
- 合同缺失：T2 的完成判据（06:17 task 事件）对外发对账只写了「对外发送走发件箱…放行绑哈希」，设计稿 proposal.md 里搜「对账」和「回执」，0 处；Review-Mechanism review.md 只有一句「发出后只做机械读回…出现没有放行记录的外发，立刻报你」，没写回执的来源、能识别的写法、对不上的时候怎么处理。
- 审查规则（prompts/审查规则.md）：「试着找出它不成立的地方」「按发现写的办法搜同类」「首轮把同一类的都列出来」，都没有写停在哪里；阻断的种类里有「后续步骤走不通」，没有按后果轻重来分。主会话 14:32 和 14:56 两次说明「对账只报不拦」，Review10 仍记了 4 条阻断。
- 模型：ReportVisibility、Review4、Review8、Review10 的会话文件里都是 `model_change anthropic/claude-opus-5-5`、`thinking_level_change medium`。
- 并行覆盖：src/table.ts:242 `item.review = review`（每个事项只有一格）；src/views.ts:243–248 `failedReviews` 只读这一格。
- 负责 agent 看到的卡：每次请求注入，不写进会话文件（ReportVisibility.jsonl 里出现的 `task-card` 都是它读代码的输出），所以上面关于它看到什么的判断都来自代码加事件【推断】。

### 机械核对（2026-12-10 09:45 CST）
- 数字重算：REPORT 条数 `jq 'select(.customType=="dispatch-desk-report")' | wc -l` → 18（初稿误写 13，已改）；T2 审查 fail 事件 7 条（Review4–10），加 T1 的 Review2，共 8 次不通过；落后提交数 `git log HEAD..origin/main` → 16。
- 外部状态重读：`gh pr list --state merged` 于 09:33 读取；`ps` 于 12-10 上午读取。
- 绝对说法：「转交没有走样」只覆盖 Review4–10 写入的事件和主会话 write 原文；负责 agent 实际看到的卡标为推断。
- 第二轮修改（12-10）：write 分类按 /tmp/ha_main_writes.txt 逐条重看（是否含「task card」字样，以及句外是否复述发现）；session_activation 记录已核对；ReportVisibility.jsonl 里有 `read agent://ReportVisibilityReview5` 的记录；全文搜「改了 3 次」「第 3 版」「第 2 版」「只有 13:39」，已无残留。
