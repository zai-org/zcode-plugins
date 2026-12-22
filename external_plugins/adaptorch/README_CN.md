# AdaptOrch for ZCode

在 ZCode 中把多步骤编码任务交给 [AdaptOrch](https://adaptorch.com) 托管服务执行，再按运行 ID 查看状态、产物和运行记录。任务在服务端执行，不在你的电脑上执行。

## 功能

- 把已发布的 `adaptorch-mcp` 客户端作为名为 `adaptorch` 的 MCP 服务启动，随插件一起启用。
- 为智能体提供以下工具：提交运行（`adaptorch_run`），跟踪或取消运行（`adaptorch_get_run`、`adaptorch_list_runs`、`adaptorch_cancel_run`），获取产物（`adaptorch_get_artifacts`），查看套餐用量（`adaptorch_usage`）。
- 内置 `adaptorch` Skill，告诉智能体何时提交运行、如何跟踪运行以及如何汇报结果。

## 安装与启用

1. 安装 [`uv`](https://docs.astral.sh/uv/)，确保 `uvx` 在 `PATH` 中。
2. 在 https://adaptorch.com/app/signup 注册账号，并在 https://adaptorch.com/app/api-keys 创建 key。
3. 安装插件，在 ZCode 中打开插件设置，把 key 填入 `AdaptOrch API key`。
4. 如果运行需要调用模型，还要填写 `Model provider`、`Model ID` 和 `Model provider API key`。三项要么全部填写，要么全部留空。
5. 开启新会话，让智能体显示你的 AdaptOrch 用量。

如果填入 key 之后工具不见了，请先检查 key。使用被服务端拒绝的 key 时，该 MCP 服务无法启动。

## 网络访问、费用与副作用

- 首次启动时，`uvx` 会从 PyPI 下载固定版本的 `adaptorch-mcp==0.6.5` 及其依赖；如果本机没有 Python 3.12，也会一并下载。
- 工具调用通过 HTTPS 发送到 `https://adaptorch.com`。提交的任务文本会离开你的电脑，请不要包含密钥或无权共享的代码。
- 每次提交运行都会计入你的 AdaptOrch 套餐用量。模型服务商会另行收取 token 费用。
- key 以环境变量的形式传给客户端，不会作为工具参数传递。模型服务商的 key 只会随需要模型的调用发送。
- 本插件不注册 Hook，也不会向你的项目写入任何文件。`uv` 会保留自己的下载缓存。

## 第三方组件

| 组件 | 许可证 | 来源 |
| --- | --- | --- |
| 本插件与 `adaptorch-mcp` 客户端 | 专有许可（Proprietary），ClassicMate | https://github.com/dmae97/Adaptorch-MCP |
| AdaptOrch 服务 | 商业服务 | https://adaptorch.com |
| `uv` | MIT 或 Apache-2.0 | https://github.com/astral-sh/uv |

客户端文档：https://adaptorch.com/mcp-docs
