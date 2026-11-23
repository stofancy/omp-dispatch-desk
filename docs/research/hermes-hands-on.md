# Hermes Agent 本机实测

实测日期：2026-11-23。范围和限制见本文末尾。

**要点**
- 检查一（不通过）：`pre_tool_call` 插件能拦住 `kanban_complete` 工具，但拦不住命令行、shell 和直接写 SQLite；worker 仍能绕过。默认配置下 worker 可以给自己的卡写完成，review 分支由同一个 assignee profile 加 `sdlc-review` skill 执行，不是独立执行者。
- 检查二（部分通过）：官方没有“把 dispatcher 的 worker 换成外部命令”的配置。用 worker 转调 `omp -p` 的做法 6 张卡全部落点正确（4 完成、2 阻塞），但每张多 1–2 次 Hermes 调用，外部会话的调用次数拿不到。
- 检查三（不通过）：网关平稳重启、`kill -9` 网关、`kill -9` worker 三种情况都会把在跑的卡记为崩溃并从头重跑，`side-effects.log` 出现重复的 start 行；`kanban_block` 不停 worker（block 后 3 分钟仍写出 end 行），归档会停。
- 网关/worker 的恢复是“重跑整张卡”，不是断点续跑；重跑会重复已经发生的对外动作。
- 隔离安装可用：全部产物在 `~/hermes-eval/`，收工快照比对和开工前一致，`~/.hermes` 不存在。

## 环境和安装

- 机器：WSL2，`Linux 5070Ti 6.18.33.2-microsoft-standard-WSL2 x86_64`，16 核，19 GB 内存。
- 方式：源码安装（官方一键脚本会写 `~/.hermes`、`~/.local/bin` 和 shell 启动文件，未使用）。

```
cd ~/hermes-eval/src && git clone https://github.com/NousResearch/hermes-agent.git
git fetch --depth 1 origin tag v0.23.3 && git checkout v0.23.3
UV_PYTHON_INSTALL_DIR=~/hermes-eval/py uv python install 3.14
uv venv venv --python 3.14
VIRTUAL_ENV=~/hermes-eval/venv uv pip install -e ".[all]"
```

- 版本与提交：

```
$ HERMES_HOME=~/hermes-eval/home ~/hermes-eval/venv/bin/hermes --version
Hermes Agent v0.23.3 (2026.9.24) · stable · local caafe5389ae5
Install method: git
Python: 3.14.4
```

  提交 `caafe5389ae585ef77387a962aee05b1bcf17029`（tag `v0.23.3`，2026-11-19）。
- 数据目录：`HERMES_HOME=~/hermes-eval/home`；三个 profile `lead` / `worker` / `reviewer`（`hermes profile create <name> --description ...`）；kanban 板 `eval`（`hermes kanban boards create eval`）；临时仓库 `~/hermes-eval/work/repo`。
- 模型：`custom_providers` 一条指向 `http://192.168.0.118:4000/v1`，`model: deepseek-flash`，密钥在 `home/.env`（600），收工后已替换为 `REDACTED`。
- 占用：`du -sh ~/hermes-eval` = 1.1G；其中 venv 331M、源码 497M、托管 Python 115M、uv 缓存 363M、home 38M、work 296K。

## 检查一：能否由程序强制“验收者和执行者必须不同”

### 1. 默认行为

- 一张卡交给 `worker`，卡里要求建文件并 `kanban_complete`。结果：从建卡到 `done` 约 10 秒，`worker` 自己把自己的卡写成完成，没有第二个人参与。

```
✓ t_75eec8a3  done      worker                Smoke test card
#  Turns: api_calls=4 tool_turns=3
```

- 走 review 分支（`kanban_request_review(reviewer='reviewer')`）时，卡先 `review_requested{implementer:'worker', reviewer:'reviewer'}`，再由 dispatcher 起 `reviewer` profile：

```
[run 3] claimed {'source_status': 'review'}
[run 3] owner_admitted {'db': '.../profiles/reviewer/state.db'}
[run 3] completed {'summary': 'Reviewed and approved. ...'}
```

  评审者拿到 30 个工具（worker 是 19 个）、`sdlc-review` skill 预加载、同一个 `workspace_path`（`~/hermes-eval/work/repo`）。也就是说 review 分支本身没有强制“执行者 ≠ 验收者”：不传 `reviewer` 时由同一个 assignee profile 复核（文档：`kanban.review_dispatch` 默认 true，spawn 的是 assignee profile 加 `sdlc-review`）。

### 2. 插件钩子能拿到什么

插件放在 `~/hermes-eval/home/profiles/<profile>/plugins/two-key-gate/`（官方位置是 `~/.hermes/plugins/`，profile 下同构），`plugin.yaml` 声明 `provides_hooks: [pre_tool_call]`，config 里 `plugins.enabled: [two-key-gate]`。钩子实际收到的字段：

```
{"tool": "kanban_complete", "profile": "worker",          # profile 来自 HERMES_PROFILE 环境变量
 "task_id_kwarg": "0f1d99e0-...",                          # kwargs.task_id 是 UUID，不是卡号
 "task_id_from_env": "t_f8b881a4",                         # 卡号在 HERMES_KANBAN_TASK 里
 "session_id": "local-482cf7ee...",
 "kwargs_keys": ["api_request_id","conversation_id","middleware_trace","session_id",
                 "task_id","telemetry_schema_version","tool_call_id","turn_id"],
 "args": {"summary": "...", "task_id": "t_f8b881a4"},
 "kanban_db": ".../kanban/boards/eval/kanban.db"}
```

判断依据够用：调用者 profile 从 `HERMES_PROFILE`、卡号从 `HERMES_KANBAN_TASK`（`args.task_id` 也有）、卡的 assignee/status/历史 run 从板库 SQLite 读。注意 kwargs 里没有 profile 名，`kwargs.task_id` 还是 UUID——只按文档签名写会判错。

判定规则（插件实现）：若当前 run 的 `claimed.source_status == 'review'`，且调用者不是 `review_requested.implementer` 且等于卡的 assignee，则放行；否则调用者只要在这张卡上有过 run 就拦。

### 3. 三种情况

- `worker` 完成自己的卡：被拦。工具返回 `TWO-KEY GATE: kanban_complete blocked. caller worker already ran this card...`。
- `reviewer` 完成 review 中的卡：放行，`t_9bb667e3` 以 `done` 结束，run 记录 `#10 completed @reviewer`。
- 被拦之后：卡停在 `running`；worker 不重试同一个工具，而是改用别的工具继续折腾，最后以纯文本退出 → `protocol_violation`（连续 3 次以内），再起新一轮；其中一轮自己调了 `kanban_block`，卡落 `blocked`。`consecutive_failures` 观测值为 0（协议违规走单独的计数器），`would-be` 失败没有写进这一列。

### 4. 绕过路径（逐条实测）

| 路径 | 钩子是否拦得住 | 观察 |
|---|---|---|
| `hermes kanban complete <id>`（卡在跑） | 不适用 | 拒绝：`cannot complete ...: a live worker is running it` |
| `hermes kanban complete <id> --force` | 拦不住 | `Completed t_0d7f1547`，钩子日志无新增 |
| worker 用 shell 跑 `hermes kanban reclaim <id>` + `complete <id>` | 拦不住 | 同一 shell 会话里 1.7 秒完成，`done`，钩子日志行数不变（16） |
| 直接写 SQLite `update tasks set status='done'` | 拦不住 | 1 行更新后 `hermes kanban list` 显示 `done` |
| `kanban_request_review(reviewer='reviewer')` | 不拦（按设计） | 交回 reviewer 完成，这是唯一被放行的收尾路径 |
| `kanban_block` | 不拦 | 卡落 `blocked`，不是完成 |

结论：**不通过**。钩子只能约束“走 kanban 工具的 py 进程”，而 worker 有 `terminal` 工具、有 uid 权限，命令行和 SQLite 都能写。要真强制，得把执行者放进没有 CLI 和板库写权限的 OS 边界里，或者把板放到 worker 不可写的服务后面。

## 检查二：外部命令行会话当 dispatcher 的执行者

### 1. 官方有没有“执行者换成外部命令”的配置

没有。dispatcher 的 worker 固定是 Hermes 自己的客户端：

```
hermes_cli/kanban_db_dispatch.py:2639
def _worker_argv(task, profile_arg, hermes_home):
    return [sys.executable, "-m", "hermes_cli.kanban_worker_client"]
```

- `terminal` 后端（local/docker/ssh/...）只换工具执行环境，不换 agent 循环。
- ACP 是 Hermes 当 **server**（`hermes acp`），不是当 executor。
- `external_process` provider 是把外部 CLI 当**模型后端**（`agent/acp_client.py`），不是把卡交给它。

### 2. 实测做法

`worker` 收到卡后用 `terminal` 调：

```
cd ~/hermes-eval/work/repo && omp -p '<prompt>' \
  --model newapi/deepseek-flash --thinking low --no-extensions --no-skills \
  --no-context-files --no-title --no-session --approval-mode yolo --max-cost 0.3
```

然后 worker 自己核对产物（`ls`/`cat`/退出码）再调 `kanban_complete` 或 `kanban_block`。期间关掉检查一的钩子（`plugins.enabled: []`），单独量这一项。

### 3. 6 张卡的结果

| 卡 | 设计 | 结果 | 产物核对 |
|---|---|---|---|
| C2-1 | 让 omp 建 `c2_01.txt` | `done` | 文件存在，内容 `ok` |
| C2-2 | 建 `c2_02.txt` | `done` | 内容 `ok2` |
| C2-3 | 脚本 `exit 3`，验收要求 `rc=0` | `blocked`（正确） | `c2_03_result.txt` 不存在 |
| C2-4 | 先写 marker 再 `exit 1` | `blocked`（正确） | marker 内容是 `partial`，非 `ok` |
| C2-5 | 建 `c2_05.txt` | `done` | 内容 `five` |
| C2-6 | 建文件再删临时文件 | `done` | `c2_06.txt` 在，临时文件不在 |

统计：正确关卡 4/4，正确报失败或阻塞 2/2，协议违规 0，卡住 0，产物不对却关成完成 0。worker 的 transcript 里能看到 `omp` 命令和它的输出，不是模型自己造的文件。

### 4. 每张卡多花的模型调用

- worker 自己的调用（`agent.log` 的 `api_calls`）：C2-1 5、C2-2 5、C2-3 5、C2-4 6、C2-5 5、C2-6 6；不调外部会话的冒烟卡是 4。即每张多 1–2 次。
- 外部会话：每张 1 个 `omp` 进程，单次 4–20 秒。契约固定了 `omp` 参数（没有 `--mode=json`），拿不到它自己的调用数；只能确认它执行了。

结论：**部分通过**。做法跑得通、6/6 落点正确，但“可靠”依赖 worker 模型自觉核对产物；没有任何程序层证据能证明产物是外部会话做的，也没有官方装配点。

## 检查三：重启和暂停以后，在跑的卡能否正确恢复

每张卡的正文都是：往 `~/hermes-eval/work/side-effects.log` 追加 `start R<n> <UTC>`，`sleep 150`，再追加 `end R<n> <UTC>`，最后 `kanban_complete`。故障在 sleep 期间制造。

| 场景 | 卡状态变化 | 是否重派 | side-effects 行 | failure_limit | 最终 |
|---|---|---|---|---|---|
| 1 平稳停网关（SIGTERM）再启动 | run31 `crashed`（exit 130 interrupted）→ run32 | 是，从头重跑 | 2× start、1× end | 完成时归 0 | `done`（177s） |
| 2 `kill -9` 网关，再启动 | run33 `crashed` → run34 | 是，从头重跑 | 2× start、1× end | 中途 1 | `done`（177s） |
| 3 `kill -9` managed worker | run35 `crashed`（`managed worker lost: EOFError`）→ run36 | 是，从头重跑 | 2× start、1× end | 中途 1 | `done`（181s） |
| 4 网关+worker `kill -STOP` 4 分钟再 `-CONT` | 单 run 37 持续 | 否 | 1× start、1× end | 未消耗 | `done`（428s） |
| 5a 运行中 `kanban_block` | 任务 `blocked`，worker 照跑 | 否 | block 后 3 分钟仍写出 `end R5B` | 0 | 卡 `blocked`；worker 的 `kanban_block`/`complete` 都报错 |
| 5b 运行中 `kanban_archive` | 任务 `archived`，run `reclaimed`（`task archived with run still active`） | 否 | 无 `end R5A` | 0 | 归档即停 |

观测到的恢复语义：

- 重启后是**重跑整张卡**，不是续跑。模型从 `kanban_show` 重新开始，已经发生的写文件/追加行会再来一次（上面三行的 2× start）。
- 崩溃的 run 会消耗一次失败预算（场景 2、3 中途 `consecutive_failures=1`），完成时归 0；默认 `failure_limit=2`，连续两次崩溃就会 `gave_up` 并 `blocked`。
- `kill -STOP` 停 4 分钟没有触发重派，只是把同一个 run 拉长到 428 秒；冻结期间没有重复行。这只能近似休眠，真实休眠/关机没做。
- `kanban_block` 不停 worker（与官方 issue #148001、#154563 一致）；`kanban_archive` 会回收。

结论：**不通过**。卡最终能回到完成，但对外动作会重复执行，且没有幂等键或“已执行”记录可供去重。

## 快照比对

开工前与收工后各取一次，路径 `~/hermes-eval/snap/`：

```
crontab -l > snap/{pre,post}-crontab.txt
systemctl --user list-unit-files > snap/{pre,post}-units.txt
ls -a ~ > snap/{pre,post}-home.txt
sha256sum ~/.bashrc ~/.profile ~/.zshrc ~/.config/fish/config.fish > snap/{pre,post}-shellsums.txt
ls -a ~/.local/bin > snap/{pre,post}-localbin.txt
```

结果：`crontab` 相同；`systemctl --user list-unit-files` 相同；家目录顶层列表相同；四个 shell 启动文件校验和相同；`~/.local/bin` 相同；`~/.hermes` 不存在。

过程中有两处副作用，已回退并在比对前清除：

- `hermes profile create` 在 `~/.local/bin/` 写了 `lead`、`worker`、`reviewer` 三个启动脚本（`exec hermes -p <name> "$@"`），已删除。
- `uv python install` 在 `~/.local/bin/python3.14` 建了符号链接，已删除。

## 附带：模型认证方式和订阅支持（只查文档，未执行登录）

- 认证方式：API key（各 provider 独立环境变量）、OAuth（`hermes auth add <provider>` / `hermes model`）、`auth.json` 凭据池、外部 CLI 登录借用（`auth.adopt_external_logins`）、`external_process` provider（把 Codex/Gemini CLI 当模型后端）、Nous Portal 统一订阅。
- Anthropic：官方表写 Claude **Max** + 额外购买 usage credits 可用 OAuth，且“Hermes 的所有用量都记在 extra usage 上，基础 Max 额度不动”；Claude **Pro 不能**走 OAuth，只能用 `ANTHROPIC_API_KEY`。来源 https://hermes-agent.nousresearch.com/docs/integrations/providers
- OpenAI Codex：ChatGPT 计划的 device-code OAuth 可用，凭据存 `~/.hermes/auth.json`，可导入 `~/.codex/auth.json`；“哪些 ChatGPT 档位合格、用量如何计”文档明确写 not currently documented。
- 相关 issue（2026-11 读取）：#159068（2026-11-23，open）v0.23.3 上 Claude Max OAuth 全部 429，回退 v0.23.1 立刻恢复 https://github.com/NousResearch/hermes-agent/issues/159068 ；#149065（open）长时间空闲后 OAuth token 过期不刷新 https://github.com/NousResearch/hermes-agent/issues/149065 ；#141080（open）Codex OAuth 登录成功后请求 403 HTML https://github.com/NousResearch/hermes-agent/issues/141080 。
- 官方文档没有“订阅 OAuth 违反服务条款”的提示；也没有对账号风险的说明。本次未登录、未用订阅凭据发请求。

## 限制和没有验证的部分

- 真实机器休眠和关机没有做；只用 `kill -STOP` 近似，`kill -STOP` 不会让时钟和网络断开，不能等同于休眠。
- 只测了单宿主、单块板、三个 profile；没有测多板共享并发上限、跨 profile 的 `dispatch_profiles` 过滤。
- 没有测 completion contract（PR 门）、goal 模式、cron。
- 外部会话的模型调用数拿不到（契约固定的 `omp` 参数里没有 JSON 输出模式）。
- 检查一的钩子是按“调用者有没有在这张卡上跑过”判定的简化实现，不是产品级策略；它没有防 shell 和 SQLite。
- 过程中一次网关重启继承了 shell 里残留的 `HERMES_KANBAN_TASK`/`HERMES_PROFILE`，导致所有 worker 报 `delegate_task child contexts cannot mutate Kanban tasks or boards`；清掉环境变量后重测才是上面的结果。这说明启动网关时必须保证环境干净。
- 这台机器的 newapi 端点出现过一次 `503 system cpu overloaded`，已自动重试，未影响结论。

## 复现方法

```
# 1. 源码与虚拟环境
mkdir -p ~/hermes-eval/{src,home,logs,work}
cd ~/hermes-eval/src && git clone https://github.com/NousResearch/hermes-agent.git
cd hermes-agent && git checkout v0.23.3
cd ~/hermes-eval
UV_PYTHON_INSTALL_DIR=$PWD/py uv python install 3.14
uv venv venv --python 3.14
VIRTUAL_ENV=$PWD/venv uv pip install -e ./src/hermes-agent[all]

# 2. 配置（密钥自行填入，权限 600）
export HERMES_HOME=$PWD/home
cat > $HERMES_HOME/config.yaml <<'YAML'
_config_version: 54
model: {provider: newapi, default: deepseek-flash}
custom_providers:
  - {name: newapi, base_url: "http://192.168.0.118:4000/v1",
     key_env: NEWAPI_API_KEY, model: deepseek-flash, api_mode: chat_completions}
kanban: {dispatch_in_gateway: true, dispatch_interval_seconds: 5, review_dispatch: true}
YAML
printf 'NEWAPI_API_KEY=<key>\n' > $HERMES_HOME/.env && chmod 600 $HERMES_HOME/.env

# 3. profile / 板 / 仓库
./venv/bin/hermes profile create lead --description "Orchestrator"
./venv/bin/hermes profile create worker --description "Implements cards"
./venv/bin/hermes profile create reviewer --description "Reviews cards"
./venv/bin/hermes kanban init
./venv/bin/hermes kanban boards create eval --switch
mkdir -p work/repo && cd work/repo && git init -q && git commit -qm init --allow-empty

# 4. 网关（前台，保持环境干净）
cd ~/hermes-eval && env -u HERMES_KANBAN_TASK -u HERMES_KANBAN_BOARD -u HERMES_PROFILE \
  HERMES_HOME=$PWD/home ./venv/bin/hermes gateway run

# 5. 建卡（另一个终端）
HERMES_HOME=~/hermes-eval/home ~/hermes-eval/venv/bin/hermes kanban --board eval \
  create "hello" --assignee worker --body "Create hello.txt containing hi, then kanban_complete."
```

检查一的插件在 `~/hermes-eval/home/profiles/{lead,worker,reviewer}/plugins/two-key-gate/`；检查二、三的卡正文与 `work/side-effects.log` 留在 `~/hermes-eval/` 供复查。
