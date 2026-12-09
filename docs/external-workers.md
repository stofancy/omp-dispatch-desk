# 调度台调用原厂子代理

调度台要交给 Claude Code、Codex 或 Antigravity 的是**一项工作**。子代理拿到简述，原厂会话自行推理和调用自己的工具，结束时把结果交回 OMP。原有任务负责人继续负责任务表、外部消息归位、验证和审查。把命令放进 Bash 会丢失子代理身份；把厂商接到模型列表会把执行工具的职责交回 OMP。这两条都无法满足需要独立原厂会话的场景。

**接法：** 用 [OMP 的 `ctx.startAgent`](https://github.com/can1357/oh-my-pi/blob/v19.4.9/docs/extensions.md#agents-that-run-elsewhere-ctxstartagent) 登记 worker。OMP 管 Agent Hub、`agent://`、`history://`、等待和结果投递；插件只把简述、进度、消息、取消和终态翻译成厂商协议。一次登记对应一个原厂会话；下一轮使用同一个厂商会话 ID。任务表和看板不另立一套代理状态。

## 启用和试用

1. 使用 **OMP v19.4.9 或更高版本**。在同一个 Linux、macOS 或 WSL 环境安装要用的原厂 CLI，并先按厂商要求完成认证。当前不启用 Windows 原生进程；在 WSL 内启动 OMP 和 CLI。[Antigravity 条款](https://antigravity.google/terms/)允许通过受支持的接口把未经修改的原厂 harness 用作子代理。
2. 在调度台数据目录的 `config.json` 加入 `"external_workers": ["claude", "codex", "agy"]`，只列实际想用的几个。默认空数组；只读这项配置，不修改厂商账号、权限设置或模型。移除某项可阻止新派单，已经在跑的用 OMP 取消。
3. 在 `/调度` 会话里说：「请用 AGY 子代理检查这个目录的构建入口，只读；用调度台子代理登记。」在 `Alt+A` 的 Agent Hub 找进度和历史，用同一个界面追加指令或取消。主会话可以用返回的 `agent://` 与 job ID 发送指令和等待交回。第一次验收先试一项只读任务；不同 worker 并行改代码时分好文件范围和工作目录。

| Harness | 原厂入口与完成信号 | 运行中追加 | 空闲后追问 |
| --- | --- | --- | --- |
| Claude Code | [CLI 的 stream-json](https://code.claude.com/docs/en/headless)，成功 result 加正常退出 | 排队，当前轮结束后送 | `--resume` 同一 session |
| Codex | [App Server](https://developers.openai.com/codex/app-server)，对应 thread/turn 的 `turn/completed` | 活跃 turn 用 `turn/steer`；启动期间先排队 | `thread/resume` 同一 thread |
| Antigravity | [原厂 `agy acp`](https://antigravity.google/docs/cli/acp/)，`session/prompt` 的 `end_turn` | 排队，当前轮结束后送 | 启动时确认声明 `loadSession`，再用 `session/load`；不支持就明示失败，不另开新会话 |

- 主会话的 `agent://all` 广播发给运行中的外部子代理，按上表介入或排队；不会叫醒空闲的外部子代理。要叫醒空闲子代理，直接发给对应的 `agent://<id>`。
- 等到原厂终态才回交，流式输出只是进度。已有权限之外的新批准请求不自动放行：Codex 使用 workspace-write / never；Claude 用 dontAsk；AGY 按自己的已有规则运行，需要客户端新授权时拒绝该次请求（无拒绝选项时取消）。Agent Hub 暂不替代原厂的授权界面。
- Codex 与 AGY 会先收到协议取消，再停止本轮 CLI 进程组；Claude 直接停止进程组。已经完成的写入由原厂工具负责，取消不会回滚文件。
- OMP 重启后可读已保存的外部 transcript；这个实现不会自动重连外部 worker。重新派单前核对上一轮的产物。当前 OMP 面板展示的是适配器收到的文本和活动，外部 token、模型费用及权限明细不能用它做账。实际用量按各原厂入口和账号计费；尤其不要把 Claude 的程序化调用默认算进交互式 Claude Code 的订阅池。
- 子代理不给自己记任务完成。保留 OMP 负责人的独立验证、登记和审查。外部工具进程可见的工作区和权限由原厂、系统及 CLI 配置决定；仅在信任的项目中启用，brief 只交工作必需的信息。
