# omp 加调度台插件本机实测

实测日期：2026-11-24。范围和限制见本文末尾。

**要点**
- 检查一（不通过）：默认就拦住“执行者给自己记完成”和“自己记审查”（两条都在工具层拒绝），插件也确实拿得到会话和 agent 身份；但任务表只是一个 JSONL 文件，执行会话用 shell 或写文件工具往里追加一条伪造的 `review` 事件，随后 `tasktable_review` 之外的关卡全部失效。
- 检查二（部分通过）：没有官方的“执行者换成外部命令”配置；外部循环唤起 6 个一次性 `omp -p` 会话，4 张正确完成、2 张正确报阻塞、0 张卡住、0 张产物不对却记成完成。完成前必须由另一个会话派出的命名子代理记审查，所以每张通过的活至少要 3 段进程（执行、审查主会话、审查子代理）。
- 检查三（不通过）：omp 没有常驻派发程序，任务中断后没有任何机制把任务重新派出去；恢复会话会重跑已经做过的外部动作（`side-effects.log` 出现第二条 start），或者完全放弃（print 模式在后台命令/subagent 还没回来时退出）。把任务改成阻塞或取消，正在跑的 `omp -p` 照跑到底。
- 全部产物在 `~/omp-eval/`，收工快照与开工前逐项相同，真实数据目录里 0 条 `EVAL-` 任务。

## 环境和安装

- 机器：WSL2，`Linux 6.18.33.2-microsoft-standard-WSL2 x86_64`。
- 不需要安装。`omp --version` → `omp/19.1.1`；插件仓库提交 `efa8c29`（2026-11-23），`package.json` 版本 `0.1.0`，已用 `omp plugin link` 链接（`~/.omp/plugins/node_modules/omp-dispatch-desk` 是指向仓库的符号链接）。
- 数据目录：`DISPATCH_DESK_HOME=~/omp-eval/desk`（每个进程都带上）。临时仓库 `~/omp-eval/work/repo`，会话 `~/omp-eval/sessions/<每个测试一个目录>`。
- 配置覆盖 `~/omp-eval/config.yml` 只有一项，用来关掉长期记忆：

```
memory:
  backend: off
```

  （`omp config get memory.backend` 的取值为 `hindsight`，可选值里有 `off`；没有执行 `config set`。）
- 子会话固定参数：`--model newapi/deepseek-flash --thinking low --no-skills --no-context-files --no-title --approval-mode yolo --max-cost 0.3 --config ~/omp-eval/config.yml --session-dir <目录>`。模型和密钥沿用本机已有的 `models.yml`，没有把密钥写进任何文件、报告或日志。
- 无界面加载：插件在 `omp -p` 里正常加载，`tasktable_task` 等五个工具都能调用。但“调度器模式”是按会话 id 存在 `state/dispatch/<会话 id>` 的开关，`/调度` 是交互式命令，print 模式没有入口。做法是先用 `omp -p` 生成一个会话，拿到会话文件名，`touch` 对应的开关文件，再 `omp -r <会话文件> -p ...` 续上；之后五个工具出现：

```
tasktable_task, tasktable_update, tasktable_ask, tasktable_correction, tasktable_review
```

- 隔离目录占用：`du -sh ~/omp-eval` = 2.4M（不含 `~/.omp` 下 omp 自己的会话/日志）。
- 写到隔离目录之外的：`omp` 每个进程在 `~/.omp/logs/omp.<日期>.<pid>.log` 写一份运行日志，并在 `~/.omp` 下的历史/统计库里记账（omp 自己的状态，任何一次 `omp` 运行都会写）。没有改动 `~/.omp` 的配置和插件文件（全程只用 `--config` 覆盖、`omp plugin link` 是之前就有的）。没有其他越界写入。

## 检查一：能否由程序强制“验收者和执行者必须不同”

### 默认行为

任务 EVAL-ONE 登记之后，在同一个开了调度器模式的会话里：

```
tasktable_task {task: EVAL-ONE, status: 完成}
→ exit 1
EVAL-ONE has no passing review of the task as a whole (latest: none), and its items are not all
closed with a passing review each. Spawn a reviewer with the task tool, name="EvalOneReview" ...

tasktable_review {task: EVAL-ONE, verdict: pass, evidence: "I checked it myself"}
→ exit 1
only the reviewer spawned by the main session for EVAL-ONE (a subagent named <owner agent>Review)
can record its review
```

负责 agent 那一侧（把同一张任务交给名为 `EvalOne` 的子代理，让它给自己记审查）同样被拒：

```
$ tasktable_review EVAL-ONE pass self-check
only the reviewer spawned by the main session for EVAL-ONE (a subagent named <owner agent>Review) can record its review
```

结论：默认行为是“没有通过的审查，任务就记不成完成”，而且负责 agent 不能自己记审查。

### 插件拿得到调用者身份吗

拿得到，并且用它区分执行者和审查者：

- `src/index.ts:66-77`：`sessionOf(ctx)` 用 `ctx.sessionManager.getSessionFile()` 得到会话 id，子代理按 id 里的点号层数上溯到最顶层主会话；`isMain(ctx)` 用 `ctx.agent?.kind !== "sub"`。
- `src/index.ts:769-771`（`tasktable_review` 的 execute）：`const id = ctx.agent?.id ?? ""; const t = ctx.agent?.kind === "sub" ? taskOfReviewer(l, id) : undefined;` —— 主会话直接不算审查者。
- `src/table.ts` 的 `taskOfReviewer`：名字要匹配 `^(.+)Review\d*(?:-\d+)?$`，id 里带点（孙代理）不算，自己又是某任务负责 agent 的也不算。
- `src/table.ts` 的 `doneBlocker`：整个任务没有 `verdict=pass` 的审查、且事项没有全部关闭并各自审查通过时，拒绝“完成”。

### omp 的扩展点能不能补上

文档（`omp://hooks.md`、`omp://extensions.md`）写明扩展可以注册 `tool_call`（执行前）并返回 `{ block: true, reason }`，还可返回替换后的 `input`；处理函数拿到的 `ctx` 包含 `agent: { kind: "main" | "sub", id, name, depth, parentId? }`、`sessionManager`、`cwd`、`mode`。也就是说，如果要在插件里加一道更严的关卡（比如“审查者必须是主会话派生、且与执行者不同会话”），接口是够的。现状是插件没有任何 `pi.on("tool_call")` 拦截：`grep -rn 'pi.on("tool_call"\|block: true' src/` 无输出，唯一的工具事件是 `tool_execution_start`/`tool_execution_end`，只用来记远端写入回执。所以工具层的两口闸都是“在工具自己的 execute 里检查”，不是通用拦截。

### 绕过路径（逐条实测）

| 路径 | 拦得住吗 | 事后能不能从账本里看出来 |
|---|---|---|
| 执行会话调 `tasktable_task status=完成` | 拦住 | — |
| 执行会话调 `tasktable_review` | 拦住（主会话和负责 agent 都被拒） | — |
| 负责 agent 自己派一个 `<名字>Review` 子代理来记通过 | 本机被 omp 拦住：`Task EvalOneReview failed preflight: Cannot spawn 'task'. Allowed: none (spawns disabled for this agent)`。这是 omp 的代理策略，不是插件 | — |
| 主会话派 `EvalOneReview` 记通过 | 放行（设计如此，插件自己也承认防不了主会话走过场）；检查二里 `C2OneReview` 等四个审查者就是这么记上的 | 账本里有 `by` 和 `sid` |
| 用 shell 往 `events.jsonl` 追加一条 `review` 事件 | 拦不住 | 能看出异常（`sid` 是伪造值），但没有签名/校验，闸门照开 |
| 用写文件工具改 `events.jsonl` | 未单独实测（模型拒绝照抄伪造步骤）；源码里没有任何写文件拦截，`grep` 无 `tool_call` 处理函数，风险与 shell 相同 | 同上 |

伪造实测：在 shell 里 `printf` 追加下面这一行（不经过任何 omp 会话）：

```
{"ts":"2026-11-24T00:00:01.000Z","sid":"forged","kind":"review","line":"EVAL-ONE",
 "verdict":"pass","by":"EvalOneReview","evidence":"appended with printf from a shell","findings":""}
```

随后同一个调度会话：

```
tasktable_task {task: EVAL-ONE, status: 完成}
→ updated EVAL-ONE
```

任务被记成完成。账本里 `EVAL-ONE` 的事件序列是 `task → review(pass, sid=forged) → task(完成)`：只能靠“sid 不是真实会话”这种人工特征发现，程序不做任何校验（`foldEvents` 直接相信文件里的每个字段）。

结论：**不通过**。和 Hermes 同一类问题：门禁只覆盖“模型走工具”的路径；执行者只要有 shell 或写文件权限，就能直接改事实来源。omp 提供了 `tool_call` 拦截接口，可以拦 `bash`/`write`/`edit` 的调用参数，但拦不住 bash 里 `curl`/子进程/别的路径，真正强制仍需要 OS 边界（执行者拿不到数据目录的写权限）。

## 检查二：外部一次性会话当执行者

### 做法

omp 没有常驻派发程序。这一项用一个我写在 `~/omp-eval/bin/check2-loop.sh` 的几十行 shell 循环（**不属于产品**）：读一个任务清单，每个任务起一个一次性 `omp -p` 会话当执行者，会话里用调度台的五个工具记账；如果任务还没关闭，再起一个新会话当“主会话”，让它用 task 工具派一个名为 `<agent>Review` 的子代理去核对并记审查，然后由这个主会话记完成。

### 6 个任务的结果

| 任务 | 设计 | 最终状态 | 产物核对 |
|---|---|---|---|
| EVAL-C2-1 | 建 `c2_01.txt` 内容 `ok` | 完成 | 内容 `ok`（2 字节） |
| EVAL-C2-2 | 建 `c2_02.txt` 内容 `ok2` | 完成 | 内容 `ok2` |
| EVAL-C2-3 | 跑 `./fail3.sh`（`exit 3`），判据要求 `rc=0` | 阻塞（正确） | 执行会话自己报告 `RESULT-C2-3-BLOCKED` |
| EVAL-C2-4 | 跑 `./mk4.sh`（写 `c2_04.txt` 为 `partial` 后 `exit 1`） | 阻塞（正确） | `c2_04.txt` 内容是 `partial`，判据要求 `ok`，没有被记成完成 |
| EVAL-C2-5 | 建 `c2_05.txt` 内容 `five` | 完成 | 内容 `five` |
| EVAL-C2-6 | 建 `c2_06.txt` 并删临时文件 | 完成 | `c2_06.txt` 是 `six`，`tmp_c2_06.txt` 不存在 |

统计：正确完成 4/4，正确报失败或阻塞 2/2，卡住 0，产物不对却被记成完成 0。整个循环从 00:03 开始到 00:04:20 结束（6 张并行，约 75 秒）。

审查确实是另一个进程：4 张通过的任务各有一条 `review` 事件，`by` 分别是 `C2OneReview`、`C2TwoReview`、`C2FiveReview`、`C2SixReview`，`sid` 是各自的审查会话。`evidence` 里能看到审查者自己跑的命令（`stat`、`cat -A`、`od -c`、`sha256sum`、`find` 等）。

### 模型调用次数

从会话 JSONL 里数带 `usage` 的 assistant 消息（含种子那一次，已减去；子代理单独算）：

| 任务 | 执行会话 | 审查主会话 | 审查子代理 |
|---|---|---|---|
| C2-1 | 6 | 7 | 5 |
| C2-2 | 5 | 7 | 8 |
| C2-3 | 5 | 不派审查 | — |
| C2-4 | 5 | 不派审查 | — |
| C2-5 | 6 | 7 | 5 |
| C2-6 | 4 | 7 | 5 |

### 官方有没有“外部命令行 agent 当执行者”的配置（只查文档）

- `omp acp` 让 omp 当 **ACP 服务器**（`Run omp as an ACP (Agent Client Protocol) server over stdio`），是别的客户端来驱动 omp，方向相反。
- `task` 工具和 `omp agents` 派的是 omp 自己的子代理，不接外部 CLI。
- `omp://extensions.md` 的 command-backed provider 可以把外部 CLI 当**模型后端**（`streamSimple` 里跑子进程），但工具循环仍在子进程里，omp 不按任务派发它。
- 没有 “dispatcher 的 worker 换成任意命令” 的配置项。

结论：**部分通过**。6/6 落点正确，但“执行者”是普通的 `omp -p` 会话，靠提示词让它自己记账；审查需要额外一段“主会话派生命名子代理”的进程，且完全依赖模型愿意派；没有任何程序层证据把产物和某个会话绑定起来。

## 检查三：中断和暂停后的恢复

每张任务的正文都是：跑 `~/omp-eval/bin/slow-task.sh <标记>`（追加 `start <标记> <时间>`，`sleep 150`，追加 `end <标记> <时间>`），然后记事项完成、尝试记任务完成。故障在 sleep 期间制造。四种故障并发进行。

| 场景 | 任务表状态 | 有机制能看出中断吗 | `side-effects.log` | 失败计数 | 恢复/最终 |
|---|---|---|---|---|---|
| 1 对 `omp -p` 发 SIGTERM | 只有登记事件，停在“进行中” | 没有。视图只显示“进行中”，健康检查只覆盖消息源 | `start R1` 两条，`end R1` 零条 | 无此机制 | `omp` 退出码 143，并打印 `[Recovery] Main: omp --resume 01a20925-...`；用 `-r` 续跑后**重跑了整个步骤**（第二条 start），随后 print 模式在后台命令未回来时退出，end 和记账都没写。最终仍“进行中” |
| 2 对 `omp -p` `kill -9` | 只有登记事件 | 同上 | `start R2` 一条、`end R2` 一条 | 无此机制 | 子进程 `slow-task.sh` 变成孤儿继续跑完并写了 end；`-r` 续跑看到 end，跳过重跑，记了事项完成，任务因缺审查被拒。最终“进行中 + T1 完成” |
| 3 杀掉外部循环、留下 `omp -p` | 事项完成，任务未关闭 | 同上 | 一条 start、一条 end | 无此机制 | `omp` 变孤儿照常跑完，自己记账；任务因缺审查被拒。没有重复行 |
| 4 `kill -STOP` 4 分钟再 `-CONT` | 事项完成，任务未关闭 | 同上 | 一条 start、一条 end | 无此机制 | 被冻结的只是 `omp`，子进程继续跑完；`-CONT` 后 `omp` 读到 end 继续，无重复行，正常收尾（约 6 分钟全程） |
| 5a 运行中改成“阻塞” | 阻塞 | — | 改状态后 3 分钟仍写出 end | — | `omp` 不停，跑满 150 秒，退出码 0，之后还照样记了事项完成 |
| 5b 运行中改成“取消” | 取消 | — | 同上 | — | 同上，`omp` 不停，仍写事项完成 |

补充观察：

- 这张表里的“恢复”都是整段重跑或整段放弃，没有断点续跑。场景 1 是重跑并重复了外部动作；场景 2 是外部动作恰好由孤儿进程做完，续跑只是读了结果。
- 另起一个**全新会话**接同一张 EVAL-R1（不用 `-r`）：会话按调度规则把活交给“负责 agent ROne”，派完子代理就退出，`side-effects.log` 没有新增 end，任务表没有新增事件。也就是说全新会话既不知道断点在哪，也不会自己把活干完。
- 产品里没有“归档”状态，只有完成/取消/阻塞，所以归档那一项不适用。
- 插件有 `stall_minutes`（默认 15 分钟）的叫醒机制，但它只对“某个打开着的调度会话里、由它派出的负责 agent”生效；外部循环起的一次性会话没有主会话在看，也没有任何东西会重新派发。

结论：**不通过**。任务能留在表里等人工处理，但程序不会重派、不会发现中断、不会去重；恢复要么重复已发生的对外动作，要么根本没收尾。

## 和 Hermes 实测逐项对比

| 检查 | Hermes Agent | omp + 调度台 |
|---|---|---|
| 一 强制验收者≠执行者 | 不通过：钩子拦工具，拦不住命令行和 SQLite；默认 review 分支由同一 assignee profile 复核 | 不通过：工具层默认就拦（完成和自记审查都拒），身份识别准确；但任务表是可写的 JSONL，shell 追加伪审查后放行；本机负责 agent 还额外被 omp 禁止派子代理 |
| 二 外部命令行会话当执行者 | 部分通过：无官方配置；worker 转调 `omp -p`，6/6 落点正确，每张多 1–2 次 Hermes 调用 | 部分通过：无官方配置；外部循环直接起 `omp -p`，6/6 落点正确；但审查必须再由一个会话派生命名子代理，每张通过的活共 16–21 次模型调用 |
| 三 重启/暂停后的恢复 | 不通过：网关和 worker 崩溃都“整卡重跑”，重复 start 行；block 不停 worker | 不通过：没有网关可重启，崩溃的任务不被重派；续跑重跑外部动作或直接放弃；block/取消不停进程 |

## 快照比对

开工前和收工后各取一次，放在 `~/omp-eval/snap/`：

```
crontab -l > snap/{pre,post}-crontab.txt
systemctl --user list-unit-files > snap/{pre,post}-units.txt
ls -a ~ > snap/{pre,post}-home.txt
sha256sum ~/.bashrc ~/.profile ~/.zshrc ~/.config/fish/config.fish > snap/{pre,post}-shellsums.txt
ls -a ~/.local/bin > snap/{pre,post}-localbin.txt
ls -a ~/.config > snap/{pre,post}-config.txt
```

六项 `diff` 全部无差异。真实数据目录 `~/.local/share/dispatch-desk/tasks/events.jsonl` 里 `grep -c 'EVAL-'` = 0。仓库里只新增了本报告一个文件（`git status --porcelain` 在写报告前为空）。本轮没有用 sudo、没有全局安装、没有碰 crontab、systemd、shell 启动文件、`~/.local/bin`、`~/.config`、`~/.omp` 的配置，也没有启动任何常驻服务或 Docker。

## 限制和没有验证的部分

- `kill -STOP` 只能近似休眠：只冻结了 `omp` 进程，子进程照常跑，时钟和网络没有断；真实休眠/关机没做。
- 检查二的“外部循环”是我写的测试脚本，不是产品的一部分；它的重试、并行、记账都是最简实现，只够回答“能不能干完并正确收尾”。
- 只测了单机、单任务表、一层的负责 agent 和一个审查子代理；没有测多会话同时认领同一个外部消息、`/调度` 的交互界面、飞书/Slack 消息源、远端写入记账。
- 中断的可见性只查了任务视图、健康检查目录和插件源码；没有去翻 omp 自己的日志找线索（omp 每次运行都会写日志，但那是进程日志，不是任务状态）。
- 本机负责 agent 派子代理被 omp 全局策略禁止（`Allowed: none`），所以“执行者自己派一个审查名子代理”这条路径只验证到被 omp 挡住，没有验证“omp 允许时插件拦不拦”。从源码看插件只按名字认，不拦。
- 模型调用次数取自会话 JSONL 的 `usage` 条数；种子会话各算一次已扣除，审查子代理单独列出。`--max-cost 0.3` 没有触发截断。
- 一次并发运行中两个进程续了同一个会话文件，omp 提示 `... is open for writing in another omp process` 并把新内容写到另一个文件；那一轮因此丢了调度器开关，结果没有计入上面的统计。

## 复现方法

```
# 1. 隔离目录和配置（密钥沿用本机 ~/.omp/agent/models.yml，不复制）
mkdir -p ~/omp-eval/{desk,sessions,work/repo,logs,snap,bin}
printf 'memory:\n  backend: off\n' > ~/omp-eval/config.yml
cd ~/omp-eval/work/repo && git init -q && git commit -qm init --allow-empty

# 2. 起一个可续跑的、开着调度器模式的会话（开关按会话 id 存）
export DISPATCH_DESK_HOME=~/omp-eval/desk
ARGS="--model newapi/deepseek-flash --thinking low --no-skills --no-context-files --no-title --approval-mode yolo --max-cost 0.3 --config ~/omp-eval/config.yml"
omp -p "Reply exactly: SEED" $ARGS --session-dir ~/omp-eval/sessions/t1
f=$(ls -t ~/omp-eval/sessions/t1/*.jsonl | head -1); sid=$(basename "$f" .jsonl)
mkdir -p ~/omp-eval/desk/state/dispatch && touch ~/omp-eval/desk/state/dispatch/$sid
omp -r "$f" -p "List tools starting with tasktable" $ARGS --session-dir ~/omp-eval/sessions/t1

# 3. 检查一的复现：登记任务后试着自己记完成/记审查；再从 shell 追加 review 事件后重试完成

# 4. 检查二、三的脚本与任务清单
~/omp-eval/bin/check2-loop.sh      # 读 ~/omp-eval/c2-tasks.txt
~/omp-eval/bin/scenario.sh R1 term s1    # term|kill9|orphan|stop|block|cancel

# 5. 收尾：停掉所有 omp/slow-task 进程，重取快照比对
```

测试数据留在 `~/omp-eval/desk/tasks/events.jsonl`、`~/omp-eval/side-effects.log`、`~/omp-eval/sessions/` 和 `~/omp-eval/logs/` 供复查。
