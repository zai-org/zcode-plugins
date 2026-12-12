# zcode-automation-recommender

分析当前代码库，推荐适配 ZCode 的自动化配置：Hooks、Skills、Commands、Subagents、Plugins、MCP。改编自 Anthropic 的 `claude-code-setup` 插件，按 ZCode 的扩展模型重写。

## 功能

- 内置一个 skill `zcode-automation-recommender`。当你为某个项目要自动化推荐或 ZCode 配置建议时，它会：
  1. 给代码库画像——语言、框架、依赖、测试、CI、lint / 格式化工具、敏感文件；
  2. 盘点已安装或已启用的扩展（插件、skill、subagent、命令、MCP server、hook），已有的不重复推荐，"已装未启用"的建议动作是启用而不是再装；
  3. 每类挑 1～2 条最高价值的推荐，与代码库无关的类别跳过（点名某一类时给 3～5 条）；
  4. 输出报告：开头列最值得先做的 2～3 条，然后每条附上背后的代码库信号、落地到 ZCode 的确切位置或设置项、当前状态。
- 能力已被市场插件覆盖时，优先推荐插件而不是手配 MCP；项目约定类内容指向 `AGENTS.md`（`/init`）。
- 报告语言跟随用户；skill 正文为中文。

## 安装与使用

1. 安装插件，开一个新会话。
2. 打开一个项目，直接提问，例如：
   - "recommend ZCode automations for this project"
   - "给这个项目推荐 ZCode 自动化配置"
   - "which hooks should I use?" / "这个项目该用什么 hook？"
3. 这类请求会自动触发该 skill；也可以在输入框的 skill 选择器里直接选 `zcode-automation-recommender`。

## 网络访问、依赖与副作用

- **只读。** skill 不写文件、不改配置；落地任何一条推荐都是你另行发起的独立步骤。
- 它会在当前项目里执行只读 shell 命令（`ls`、`head`、`grep`、`find`），并读取 `~/.zcode/` 与 `~/.agents/` 下的 ZCode 元数据：插件清单与启用状态、已安装的 skill / subagent / 命令名、市场目录。对 `~/.zcode/cli/config.json` 只读键名与布尔值，并被明确要求不得输出 `env` / `headers` 的值。
- 参考表没覆盖的技术栈，它可能调用 `WebSearch` 查证是否存在对应的插件或 MCP server，推荐 MCP 前也会核对包名。不会把代码或文件内容发送到任何地方。
- 插件自身不注册 hook、不声明 MCP server、不需要 API key。它给出的 hook 模板依赖 `bash` 与 `jq`（macOS / Linux）；Windows 上请改用 `type: "process"` 脚本实现。
- 内置参考中的 ZCode 配置事实以官方 `zcode-guide` 插件为准。

## 第三方组件

| 组件 | 许可证 | 来源 |
| --- | --- | --- |
| 推荐工作流与信号对照表 | 改编自 Anthropic 的 `claude-code-setup`（Apache-2.0） | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-code-setup) |

相对上游的改动：所有落地位置改为 ZCode 的（`.zcode/` 下的 skill / 命令 / hook / MCP 配置、`~/.zcode/agents/`、Settings → MCP / Plugin Management）；删除 Claude Code 专有概念（`disable-model-invocation`、`context: fork`、headless CLI）；新增 Commands 类别；新增盘点步骤；hooks 按 ZCode 的 7 个事件书写并要求 `hooks.enabled: true`；市场插件优先于手配 MCP。

本插件自身采用 Apache-2.0 许可证（见 [LICENSE](./LICENSE)）。
