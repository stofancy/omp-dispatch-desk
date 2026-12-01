# 插件统一常驻服务

## 结构

插件在本机只跑一个常驻进程：systemd 用户单元 `dispatch-desk.service`，入口 `sources/service.ts`，单元模板 `deploy/dispatch-desk.service`，由 `bun scripts/install.ts` 渲染安装。进程里有四部分：

| 部分 | 来源 | 健康文件 |
|---|---|---|
| 看板 HTTP | `scripts/board.ts` 的 `boardResponse` | — |
| Slack 实时推送 | `slack_socket.ts` 的 `runSlackSocket` | `state/health/slack-socket.json` |
| 飞书机器人长连接 | `feishu_socket.ts` 的 `runFeishuSocket` | `state/health/feishu-socket.json` |
| 定时补读，每 5 分钟 | 按配置调用 `pr`、`reminders`、`slack`、`feishu` 的 `<源>_poll.py` | `state/health/pr-poll.json`、`reminders.json`、`slack-poll.json`、`feishu-poll.json` |

- 各部分出错互不影响。服务每 30 秒写一次 `state/health/service.json`。
- 服务把 pid 和实际端口写进 `state/service.json`，插件状态栏据此显示看板地址。`/health` 返回 `{app:"dispatch-desk", pid, started}`，只说明 HTTP 进程在响应，不说明 Slack、飞书或补读正常。
- 端口默认 8768。被占时先请求该端口的 `/health`：是本插件的服务就复用它的看板，本进程照常启动推送和补读；是别的程序就试下一个端口，最多 20 个。服务从不结束别的进程。端口复用不防止重复运行，两份 `sources/service.ts` 会建立两套推送。
- 补读用 `flock -n <数据目录>/logs/<源>.lock` 防止同一个源同时跑两次，输出写 `logs/<源>.log`，一次最长 270 秒。服务自身的输出在 `journalctl --user -u dispatch-desk.service`。

## 安装器的清理规则

旧版本用多个入口：`dispatch-desk-slack.service`、`dispatch-desk-feishu.service` 两个推送单元，加上 crontab 里每 5 分钟一次的补读。迁移到统一服务后要删掉它们，否则会重复推送、重复补读。

安装器按以下顺序逐项询问，每项默认否：链接插件 → 建数据目录 → 配置向导 → 结束占用 8768 的旧看板（只在端口被 `bun scripts/board.ts` 占用时问）→ 部署并重启统一服务 → 确认消息源已接管 → 删除旧推送单元 → 删除 crontab 补读。安装器要在终端里逐题作答；用管道一次性送入多行答案时，实测部署这一题收不到答案。

清理旧入口有两道检查，任一不过就保留旧入口并打印原因：

1. 自动检查运行身份：磁盘上的单元文件与本仓库、数据目录渲染的结果一致；systemd 已加载该文件，没有 drop-in，不需要 `daemon-reload`；服务 `enabled` 且 `active/running`；`MainPID` 等于 `state/service.json` 里的 pid。
2. 人工确认接管：安装器询问是否已按下文验证消息源确实由新服务接收。这一项只能由操作人判断，`/health` 和健康文件都不能代替。

注意：

- 第 1 道检查在部署重启后立即进行。首次部署时服务可能还没写出 `state/service.json`，检查就失败、不出现接管确认；服务写得快时检查会通过，这次也会出现接管确认。此时还没验证，接管必须答否。验证后再跑一次安装器：部署答否，接管答是，然后逐项确认删除。
- 第 1 道检查不依赖本次是否部署，所以重跑时可以不重启服务，只做清理。改了配置或代码后要重新部署、重新验证，旧的验证结论不再有效。
- 每次写备份、删除前，安装器重新检查同一个 PID、单元和配置，有变化就停止。各步骤之间没有事务，中途失败时已做的备份保留，已删的不会自动恢复。
- 识别范围：内容含 `omp-dispatch-desk` 的 `dispatch-desk-slack.service`、`dispatch-desk-feishu.service`；crontab 里 `# BEGIN omp-dispatch-desk` 到 `# END omp-dispatch-desk` 的整块、块外含 `/sources && … <源>_poll.py` 的手写行（包括被注释掉的）和 `# 调度台外部消息源` 说明行。其他 crontab 条目原样保留。更名前的 `chengxiangfu-slack.service`、自定义单元或 drop-in 不在范围内，需要手工处理。
- 旧安装器生成的 cron 使用 `/tmp/dispatch-desk-<源>.lock` 和 `logs/<源>_poll.log`，和新服务的锁不同，两边会同时补读。所以切换时必须先暂停旧 cron。

`--dry-run` 只按当前配置打印部署计划和有条件的清理计划，不检查服务、不询问、不写任何东西。

## 迁移步骤

新旧两套推送不能同时连接：同一飞书应用只允许一条事件总线，第二条会报 `another event bus is already connected` 并一直等待重连；Slack 同时连两条也无法判断是谁收到了消息。所以先停旧、再起新。

1. **备份。** 建一个备份目录，保存 `crontab -l` 的输出、`~/.config/systemd/user/dispatch-desk-*.service`、`config.json`，并记下每个旧单元的 `is-enabled`、`is-active` 状态。核对新配置覆盖了旧入口负责的所有消息源、飞书账号和补读。从配置里删掉某个源，它的消息就不再有人接收。
2. **停旧入口。** 对存在的旧单元执行 `systemctl --user disable --now <单元>`。需要停用开机自启：只 `stop` 的话，验证期间机器重启，旧单元会和新服务一起启动。在 crontab 里注释掉插件的补读行，例如加前缀 `#PAUSED `，其他条目不动；等正在跑的 `*_poll.py` 退出（`pgrep -af _poll.py` 无输出）。如果统一服务已经在跑，先停它。
3. **部署。** 运行 `bun scripts/install.ts`，部署统一服务答是。这一次如果出现接管确认，答否：还没验证（见上节）；安装器随即结束，旧入口保持第 2 步的停用状态，接着做第 4 步。不要另外手动运行 `bun sources/service.ts`。
4. **验证。** 查看 `systemctl --user status dispatch-desk.service` 和 `journalctl --user -u dispatch-desk.service`：Slack 已连接，每个飞书机器人账号打印 `ready`，没有错误，没有反复重启。至少等一个补读周期（5 分钟），确认每个启用的补读在 `logs/<源>.log` 里没有报错，健康文件的时间在第 2 步之后。然后按旧入口覆盖的范围逐项验证真实工作结果，每项都要看到一条第 2 步之后产生的消息出现在 `inbox/` 或调度会话里：
   - 飞书 `bot: true` 的账号：私聊这个账号的机器人，验证实时推送。
   - 飞书 `poll: true` 的账号：让别人在私聊里给你发一条，或在群里 @你，等一个补读周期，验证用户身份补读。两项都开的账号两项都测，私聊机器人成功不能代替补读。
   - Slack 实时推送：让别人 @你或私信你。
   - Slack 补读：让别人在配置里关注的频道发一条，等一个补读周期。补读只读关注的频道和任务登记的频道、私信，读不到别处的私信和 @。
   - PR、提醒：让别人在你开着的 PR 上留一条评论，在提醒文件里加一条已到期的条目，等一个补读周期。

   除私聊飞书机器人外，你自己发的消息和评论会被忽略，不能用来验证；你私聊机器人的消息会写进 `inbox/operator/`。补读第一次遇到某个 PR、频道或会话时只记位置、不取已有消息，所以用之前已经补读过的目标；用新目标时先等一轮补读，再发验证消息、等下一轮。

   已连接但收不到事件的账号（例如应用订阅或权限缺失）只能靠这一步发现。任何一项没有验证到，就先排障，不要清理；通过后再做第 5 步。
5. **清理。** 再运行一次安装器：部署答否，接管答是，逐项确认删除旧单元和 crontab 条目。安装器先把旧单元备份成 `<数据目录>/<单元名>.bak.<时间戳>`，把整份 crontab 备份成 `<数据目录>/crontab.bak.<时间戳>`；这份 cron 备份里的补读行是第 2 步注释过的，要恢复最初状态请用第 1 步的备份。
6. **收尾。** 旧 cron 留下的 `logs/<源>_poll.log` 和 `/tmp/dispatch-desk-<源>.lock` 不再使用，可以删除。

验证失败时不要清理，按下节回退。从停旧到新服务接管之间会有一段停收时间，补读能补回多少取决于各源的补读范围和凭据；实时推送独有的事件可能丢失。

## 回退

先 `systemctl --user disable --now dispatch-desk.service`，确认它的推送和补读子进程都已退出，再恢复旧入口，避免两套同时运行。

- 旧单元：未清理时，按第 1 步记下的状态重新 `enable`、`start`；已清理时，把备份复制回 `${XDG_CONFIG_HOME:-~/.config}/systemd/user/`，执行 `systemctl --user daemon-reload`，再按记下的状态恢复。原来就停用的单元不要启用。
- crontab：用第 1 步的备份。`crontab <文件>` 会覆盖整份 crontab；如果此后别的条目有变化，先对比，只恢复插件的行。
- 统一单元：安装器覆盖过它时，旧文件在 `<数据目录>/dispatch-desk.service.bak.<时间戳>`。恢复时先停服务，还原文件，执行 `daemon-reload`，再启动。

## 已知限制

1. 安装器只把守清理这一步，不做自动切换，也不检测各消息源是否真正就绪。要实现自动接管，需要各消息源上报可以归属到新进程的状态，目前没有这套机制。
2. 进程卡死时 `Restart=always` 不会触发。服务和各部分定期写健康文件，插件会话里的 `src/health.ts` 发现超过 3 个周期没更新就在状态栏报故障。它只检查已有的健康文件，不能确认启动是否完成。没有用 systemd 的 `WatchdogSec`。
3. 补读移进服务后，没有 cron 作为后备。清理后不要保留启用的 cron，否则会重复补读；需要持续关注健康状态和日志。
