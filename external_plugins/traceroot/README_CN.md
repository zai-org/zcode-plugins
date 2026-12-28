# traceroot for ZCode

traceroot 是持续改进 AI Agent 的开源平台。安装本插件后，ZCode 可以通过 MCP 读取你的 Agent 的 trace、检测器发现的问题和评测结果，搜索 traceroot 文档，并使用四个技能来接入 tracing、发送第一条 trace、使用 traceroot CLI 和运行离线评测。

English documentation: [README.md](./README.md)

## 组件及触发方式

| 组件 | 如何触发 |
|---|---|
| MCP 服务器 `traceroot` | 询问你的 Agent 的 trace、会话、检测结果、告警、仪表盘、数据集或评测运行。需要登录。 |
| MCP 服务器 `traceroot-docs` | 询问 traceroot 的用法。搜索公开文档，无需登录。 |
| 技能 `traceroot-instrument-repo` | “给这个项目接入 traceroot tracing”（Python 或 TypeScript/Node.js）。 |
| 技能 `traceroot-quickstart` | “发送第一条 traceroot trace”，用来检查 API key 和 SDK 配置。 |
| 技能 `traceroot-cli` | 在终端里回答“这条 trace 里发生了什么”或“有哪些评测运行”。 |
| 技能 `traceroot-eval` | “给这个 Agent 写一个评测”，支持数据集、评分器和 LLM 评审。 |

## 依赖

- 一个 traceroot 账号，可以用 [traceroot Cloud](https://app.traceroot.ai)，也可以用你自己部署的实例。插件内置的 MCP 服务器地址对应 traceroot Cloud。
- 使用技能时：你自己的项目里需要 Python 包 `traceroot` 或 npm 包 `@traceroot-ai/traceroot`；CLI 技能需要 npm 包 `traceroot-cli`。

## 凭据

- **MCP 服务器 `traceroot`：** 在浏览器中通过 OAuth 登录。你选择一个项目，这个连接只能读取该项目。插件不存储任何 token。可以在 traceroot 的 Account settings 的 Connected assistants 中断开连接。
- **SDK 和 CLI 技能：** 你的项目从环境变量中读取 `TRACEROOT_API_KEY`。CLI 通过浏览器登录。

## 网络访问

| 主机 | 用途 |
|---|---|
| `mcp.traceroot.ai` | `traceroot` MCP 服务器。 |
| `app.traceroot.ai` | 登录、SDK 上传 trace，以及 CLI 请求。 |
| `traceroot.ai` | 文档 MCP 服务器和文档。 |
| npm registry、PyPI | 仅在安装 SDK 或 CLI 时。 |

## 权限、命令与副作用

- 安装时不运行任何内容。插件不包含 hooks，也不包含脚本。
- MCP 工具用于读取数据。其中 `submit_feedback` 会把反馈发送给 traceroot 团队，仅在你要求时才会发送。
- 接入、快速上手和评测技能会修改你工作区中的文件，并可能安装 SDK。它们通过 ZCode 的 shell 工具运行命令。
- 接入 tracing 后，你的应用会把模型调用和工具调用（包括输入和输出）发送到你配置的 traceroot 实例。

## 来源与许可证

技能来自由 traceroot 维护的 [traceroot-ai/traceroot-skills](https://github.com/traceroot-ai/traceroot-skills)。Apache-2.0，见 [LICENSE](./LICENSE)。
