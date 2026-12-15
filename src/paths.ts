// 数据目录：任务表、外部消息。和代码分开。
// 默认 $XDG_DATA_HOME/dispatch-desk（通常是 ~/.local/share/dispatch-desk），可用 DISPATCH_DESK_HOME 覆盖。
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const HOME = process.env.DISPATCH_DESK_HOME ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "dispatch-desk");

export const TASKS = join(HOME, "tasks"); // tasks/events.jsonl、views/：全局唯一一份任务表
export const INBOX_NEW = join(HOME, "inbox/new");
export const INBOX_CLAIMED = join(HOME, "inbox/claimed");
export const OPERATOR_NEW = join(HOME, "inbox/operator/new");
export const OPERATOR_CLAIMED = join(HOME, "inbox/operator/claimed");
export const ERRLOG = join(HOME, "logs/extension-errors.log");
export const USER_RULES = join(HOME, "rules.md"); // 用户自己的补充规则，接在插件规则后面
export const CONFIG = join(HOME, "config.json"); // 规则参数（rules 段）和外部事件源的配置
export const DISPATCH_STATE = join(HOME, "state/dispatch"); // 调度器模式的开关：每个打开的主会话一个文件
export const TASK_BINDINGS = join(HOME, "state/bindings"); // 顶层直连任务：每个会话一个文件
export const FEISHU_OWNER_CHAT = join(HOME, "state/feishu-owner-chat.json");

export const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url)); // 插件自己的目录：代码和自带的规则
const prompt = (name: string) => join(PLUGIN_ROOT, "prompts", name);
export const DISPATCH_RULES = prompt("调度规则.md");
export const OWNER_RULES = prompt("负责人规则.md");
export const WRITING_RULES = prompt("对外文字.md"); // 负责 agent 和审查者共用：对外文字的写法和自检清单
export const ORDERS = prompt("常设约束.md");
export const DIRECT_RULES = prompt("直连任务.md"); // 直连任务的会话：本会话就是这个任务的负责人
export const HEALTH = join(HOME, "state/health"); // 每个接收程序一个文件：最后一次成功的时间、最近的错
export const WATCH_PLAN = join(HOME, "state/watch.json"); // 未完成任务登记的、接收程序读得到的盯办项：补读和实时推送照它定范围
export const PR_STATE = join(HOME, "state/pr.json"); // PR 轮询写的：游标和每个 PR 现在的状态（open/merged/closed）；任务结束时据此拦未合并的 PR
export const HEADS = join(HOME, "state/heads"); // 每个会话一个文件：回复上方画过的标头，续会话时照原样画回去
export const HELD = join(HOME, "state/held"); // 每个主会话一个目录：子代理写好了、omp 还压着没送的交回
export const HANDOFF = join(HOME, "state/handoff"); // 每个主会话一个文件：新派来接手有历史任务、还没成功记过账的负责 agent（主会话写，子代理读、记账成功后删）
export const TRIAGE_LOG = join(HOME, "state/triage.jsonl"); // 接收程序分拣过的消息：拦下的只记在这里，不进收件箱
export const GATE_LOG = join(HOME, "state/gate.jsonl"); // 远端写入闸门：每次认出的远端写入一行（影子模式只记不拦）
export const SERVICE_STATE = join(HOME, "state/service.json"); // 常驻服务写的实际端口和 pid：状态栏和看板链接用它
