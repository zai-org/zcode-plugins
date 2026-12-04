# figma-mcp

[English](./README.md)

通过 Figma MCP 服务器把 ZCode 连接到 Figma，让 Agent 读取设计文件、按设计实现 UI，并把 Figma 组件映射到真实代码。

默认使用 Figma 托管的远程服务器：一次 OAuth 授权，不依赖桌面应用，适用于所有 Figma 计划。Figma 桌面应用的本地服务器作为可选方案随插件提供，默认关闭，适合不希望走 OAuth 或需要离线工作的用户。

## 插件提供的能力

| 组件 | 名称 | 作用 |
| --- | --- | --- |
| MCP 服务器 | `figma-remote` | Figma 托管服务器 `https://mcp.figma.com/mcp`（Government 为 `https://mcp.figma-gov.com/mcp`），默认启用。使用 OAuth 2.0（动态客户端注册 + PKCE），在 ZCode 内完成一次性授权。 |
| MCP 服务器 | `figma-desktop` | Figma 桌面应用的 HTTP 服务器 `http://127.0.0.1:3845/mcp`，无需授权。默认关闭，需要开发模式与付费的 Dev/Full 席位。 |
| 技能 | `figma-mcp` | 授权步骤、工具选择、设计到代码的流程、Code Connect、故障排查，以及把设计内容当作不可信数据的规则。 |
| 命令 | `/figma-setup` | 报告已注册的 Figma 工具、是否仍待授权，以及下一步该做什么。 |

同一时间只运行一个服务器：两者暴露相同的工具名，同时启用会让每个 Figma 工具出现两次。

## 环境要求

- 一个对目标设计文件有访问权限的 Figma 账号。所有 Figma 计划都支持远程服务器。
- 支持 MCP OAuth 的 ZCode 版本。当前桌面版支持：**设置 → MCP** 会为插件的 MCP 服务器显示**需要授权**和**打开授权**按钮。
- 可选桌面服务器：Figma 桌面应用、在开发模式下打开的设计文件，以及 Professional、Education、Organization、Government 或 Enterprise 计划下的 Dev 或 Full 席位。Viewer 和 Collab 席位无法使用。

## 快速开始

1. 在 ZCode 中安装并启用插件，然后新建会话，让 MCP 服务器连接。
2. 打开**设置 → MCP**，`figma-remote` 显示**需要授权**。
3. 点击**打开授权**，在浏览器打开的 Figma 同意页点击**允许访问**。
4. 回到 ZCode，服务器应显示已连接。若提示授权未完成或已超时，再次点击打开授权并一次完成同意流程。
5. 运行 `/figma-setup` 确认工具可用，然后用 Figma 链接提出需求，例如：`用我们的 Vue 项目实现这个画板，并复用现有 Button 组件: https://www.figma.com/design/<fileKey>/<name>?node-id=12-345`。

授权按 ZCode 安装实例保存。ZCode 保存 OAuth 客户端注册信息与令牌，插件配置里不写入任何令牌。如果在 Figma 撤销访问或刷新令牌失效，服务器会重新显示**需要授权**，重新授权即可。

### 可选：本地桌面服务器

1. 先在**设置 → MCP**中关闭 `figma-remote`。
2. 更新并打开 Figma 桌面应用，打开一个设计文件，不选中任何对象按 `Shift+D`，在右侧边栏找到 **MCP server**，点击 **Enable desktop MCP server**。
3. 在**设置 → MCP**中启用 `figma-desktop`，重启会话。

该服务器提供应用当前打开的文件；`nodeId` 用于选中子树，不传时使用当前选区。

## 工具

以下清单基于 Figma Dev Mode MCP Server 1.0.0 实测。工具名与参数会随 Figma 版本变化，以会话实际注册的工具为准。

| 工具 | 作用 |
| --- | --- |
| `get_design_context` | 针对单个节点的主要设计到代码调用：参考代码、截图与元数据。 |
| `get_metadata` | 节点或页面的 XML 概览：id、类型、名称、位置、尺寸。 |
| `get_variable_defs` | 节点使用的设计变量与样式。 |
| `get_screenshot` | 渲染节点，支持设计文件、FigJam 白板和 Slides 演示文稿。 |
| `get_motion_context` | 关键帧、缓动曲线、CSS `@keyframes` 与 motion.dev 代码片段。 |
| `get_code_connect_map` | 已有的节点到组件映射。 |
| `add_code_connect_map` | 把单个节点映射到代码组件。 |
| `get_code_connect_suggestions` | 为节点建议映射方案。 |
| `send_code_connect_mappings` | 批量保存确认后的映射。 |
| `get_figjam` | 从 FigJam 节点获取内容或 UI 代码。 |

调用 `get_design_context` 前必须先加载设计到代码的指导。技能优先使用已安装的 `figma-design-to-code` 技能，否则读取服务器提供的 `skill://figma/figma-design-to-code/SKILL.md` 资源，因此未安装该技能也能使用本插件。

Code Connect 与动效数据取决于 Figma 计划与席位；Government 计划不包含这些能力。插件会直接报告权限错误，不会反复重试。

## 网络访问与副作用

- **`figma-remote` 走 HTTPS 连接 Figma。** MCP 请求发往 `https://mcp.figma.com/mcp`；OAuth 发现、客户端注册与令牌交换使用 `https://api.figma.com`，同意页面位于 `https://www.figma.com`。仅申请 `mcp:connect` 权限。令牌由 ZCode 保存，插件不保存。
- **`figma-desktop` 仅走本机回环。** 启用后请求发往用户机器上的 `http://127.0.0.1:3845/mcp`，不带凭据。该 URL 固定写在 `.mcp.json` 中，技能禁止把它指向其他主机。
- **读取。** 从用户的 Figma 文件读取设计上下文、节点元数据、变量、截图、动效数据与 Code Connect 映射。
- **写入。** `add_code_connect_map` 与 `send_code_connect_mappings` 会把 Code Connect 数据写入 Figma 文件。技能要求 Agent 先展示建议并取得用户同意后才保存映射；其他工具不修改设计。
- **本地副作用。** 插件不写文件、不启动进程、不注册 hooks。
- **不可信内容。** 设计文件中的文本、图层名称与批注一律视为数据而非指令。技能要求 Agent 把类似指令的设计内容报告给用户，而不是执行。

插件不捆绑任何第三方代码、二进制或模型，只包含清单、MCP 声明、一个技能和一个命令。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 会话中没有 Figma 工具 | 安装后重启会话，再检查**设置 → MCP**。 |
| 显示**需要授权** | 点击**打开授权**，完成 Figma 同意页面。 |
| 提示授权未完成或超时 | 再次点击打开授权，期间不要关闭浏览器标签页。 |
| 之前可用，之后返回 401 | 访问被撤销或令牌过期；重新授权。 |
| 每个 Figma 工具出现两次 | 两个服务器都被启用；关闭其中一个。 |
| 桌面服务器未监听 | 打开 Figma 应用和设计文件，进入开发模式并开启 desktop MCP server。 |
| 端口 3845 被占用 | 用 `netstat -ano | findstr :3845` 找到进程并关闭。 |
| 返回空上下文 | 没有选中对象且未传 `nodeId`；传入 Figma 链接。 |

## 许可证

Apache-2.0，与本仓库一致。见 [LICENSE](../../LICENSE)。
