# quota-auto-resume

ZCode 套餐额度用到阈值时停用高消耗工具，让 Agent 收尾；额度恢复后自动续跑被中断的会话。

## 解决什么问题

长时间的 Agent 任务可能在半路把每日套餐额度用光，任务直接断掉，没有交接。quota-auto-resume 盯着额度，到设定的线（默认 80%）就停掉高消耗工具，并提示 Agent 写好交接说明后收尾；之后由定时探测在额度恢复时把中断的会话接着跑。

## 工作方式

插件注册三个 hook 和一个命令。额度数据取自 ZCode 桌面端每次轮询后写在本机日志里的快照，**不联网、不读凭据**。

| 触发点 | 行为 |
| --- | --- |
| `PreToolUse` | 模型额度达到阈值时，拒绝高消耗工具（子代理、生图生视频、浏览器自动化等）；官方 MCP 调用额度达到阈值时，拒绝 `mcp__*` 工具。读写文件、编辑、普通命令等轻量工具照常可用，Agent 得以收尾。 |
| `UserPromptSubmit` | 从提醒线（默认 60%）起，每轮注入一行额度状态。本会话若曾被中断且额度已恢复，提示 Agent 从中断处继续。 |
| `SessionStart` | 会话开始时报告额度状态；仅首次运行时，请 Agent 用 `CronCreate` 建 30 分钟一次的恢复探测。 |
| `/quota-auto-resume` | 查看额度状态、建或重建探测任务、试跑拦截、修改阈值。 |

每次拒绝都会在 `~/.zcode/quota-auto-resume/pending/` 记一个待续跑标记。恢复探测是一个循环定时任务，提示词里带有标记文字 `quota-auto-resume 额度恢复探测`；每次运行时由 `UserPromptSubmit` hook 注入该做什么：额度已恢复就用 `SendToSession` 续跑待续会话，否则只回一行并结束。

## 配置

可选文件 `~/.zcode/quota-auto-resume/config.json`，默认值：

```json
{
  "threshold": 80,
  "warnAt": 60,
  "maxAgeMin": 20,
  "highCost": "^(Agent|Task)$|image|video|browser|playwright|firefox|devtools|computer|(^|[^a-z])cua([^a-z]|$)|websearch|web_search|webfetch|web_reader|3d|tripo|blender|designcraft|screencast|node_repl"
}
```

- `threshold`：用到百分之几停用高消耗工具。
- `warnAt`：用到百分之几开始每轮提醒。
- `maxAgeMin`：快照超过多少分钟视为未知，此时不拦截任何工具。
- `highCost`：匹配工具名的大小写不敏感正则。

把 `threshold` 改成 100 即停用拦截，也可在 设置 → 插件 里停用本插件。

## 使用条件

- ZCode 桌面端 4.x。hook 脚本运行在 ZCode 自带的 Node 上，不需要另装 Node 或 Python。
- 日志目录取自 `ZCODE_DATA_BASE_DIR`（其下 `.zcode/v2/logs`），找不到时用 `~/.zcode/v2/logs`；可用环境变量 `QUOTA_AUTO_RESUME_LOGS` 指定。
- 额度快照只在桌面端运行期间写入。若 `maxAgeMin` 分钟内没有新快照，quota-auto-resume 不拦截任何工具。
- 日志格式属于桌面端内部细节，版本间可能变化；届时快照过期，插件自动放行。

## 副作用

- 读取今天和昨天 ZCode 日志文件的尾部（各最后 4 MB），只读。
- 写入 `~/.zcode/quota-auto-resume/config.json`（仅当用户自己创建）、`~/.zcode/quota-auto-resume/setup-notified`，以及 `~/.zcode/quota-auto-resume/pending/` 下的标记文件。
- 不联网、不读凭据、不包含第三方代码或服务。

## 测试

```shell
node test/run-tests.cjs
node hooks/auto-resume-hook.cjs status
```

测试使用构造的日志样本和临时状态目录，不触碰真实的额度状态。

## 许可证

MIT
