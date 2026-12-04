# figma-mcp

[English](./README.md)

通过 Figma MCP 服务器把 ZCode 连接到 Figma，让 Agent 读取设计文件、按设计实现 UI，并把 Figma 组件映射到真实代码。

插件启用 Figma 桌面应用自带的本地 MCP 服务器：无需关联账号、无需令牌、不经过云端。Figma 托管的远程端点随插件提供但默认关闭，因为 Figma 目前会拒绝第三方客户端的 OAuth 客户端注册（见[远程服务器](#远程服务器)）。

## 插件提供的能力

| 组件 | 名称 | 作用 |
| --- | --- | --- |
| MCP 服务器 | `figma-desktop` | Figma 桌面应用的 HTTP 服务器 `http://127.0.0.1:3845/mcp`，提供设计上下文、元数据、变量、截图、动效、FigJam 与 Code Connect 共 10 个工具。默认启用，无需授权。 |
| MCP 服务器 | `figma-remote` | Figma 托管端点 `https://mcp.figma.com/mcp`（Government 为 `https://mcp.figma-gov.com/mcp`）。默认关闭，见[远程服务器](#远程服务器)。 |
| 技能 | `figma-mcp` | 如何启用桌面服务器、该调用哪个工具、设计到代码的流程、Code Connect、故障排查，以及把设计内容当作不可信数据的规则。 |
| 命令 | `/figma-setup` | 探测端点、报告已注册的 Figma 工具，服务器未开启时给出 Figma 里的具体操作步骤。 |

同一时间只运行一个服务器：两者暴露相同的工具名，同时启用会让每个 Figma 工具出现两次。

## 环境要求

- 最新版 **Figma 桌面应用**。浏览器版没有本地 MCP 服务器。
- 在应用中打开一个 Figma **设计文件**，并可使用**开发模式**（按 `Shift+D`）。
- Professional、Education、Organization、Government 或 Enterprise 计划下的 **Dev 或 Full 席位**。Viewer 和 Collab 席位无法启动该服务器。
- 不需要 Node.js、Python 或其他运行时：插件只声明 HTTP 端点。

桌面服务器属于 Figma，随 Figma 应用启动和停止，并由开发模式侧栏的“Enable desktop MCP server”开关控制。

## 快速开始

1. 在 ZCode 中安装并启用插件，然后新建会话，让 MCP 服务器连接。
2. 在 Figma 中打开设计文件，不选中任何对象按 `Shift+D`，在右侧边栏找到 **MCP server**，点击 **Enable desktop MCP server**。
3. 在 ZCode 中运行 `/figma-setup`，应显示端点正在监听并列出 Figma 工具。若未出现服务器，检查**设置 → MCP**。
4. 用 Figma 链接提出需求，例如：`用我们的 Vue 项目实现这个画板，并复用现有 Button 组件: https://www.figma.com/design/<fileKey>/<name>?node-id=12-345`。

Figma 应用提供当前打开的文件；`nodeId` 用于选中子树，不传时使用当前选区，因此请保持目标画板处于选中状态，或直接传链接。

## 远程服务器

Figma 推荐在设计与代码之间使用 `https://mcp.figma.com/mcp`；可用时它确实更好：不依赖桌面应用，且适用于所有 Figma 计划。它的 OAuth 流程是标准的：端点返回 `401` 并携带 `resource_metadata`，`https://api.figma.com` 公布授权、令牌与动态客户端注册端点，权限为 `mcp:connect`，PKCE `S256`。

ZCode 实现了该流程：**设置 → MCP** 会为插件的 MCP 服务器显示**需要授权 → 打开授权**。但 Figma 无法完成：其注册端点对未识别的客户端返回 `403 Forbidden`：

```text
POST https://api.figma.com/v1/oauth/mcp/register  ->  403 Forbidden
```

没有客户端注册就没有授权链接，所以 ZCode 始终不会弹出授权提示。该条目保持关闭，`figma-desktop` 是受支持的路径。若 Figma 将来向第三方客户端开放注册，只需启用 `figma-remote` 并完成一次授权，无需改代码。

这里不存在按用户申请的 allowlist：Figma 放行的是 MCP **客户端**，名单就是 [Figma MCP catalog](https://www.figma.com/mcp-catalog)，其中没有 ZCode。客户端厂商可以加入 Figma 的[新客户端 waitlist](https://form.asana.com/?k=kBG-ejRQTdY8x_H6a4vM3Q&d=10497086658021)，或通过其 Figma 客户团队申请远程访问注册。在此之前，用户侧任何配置都无法让远程端点完成授权。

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

- **`figma-desktop` 仅走本机回环。** 插件向用户机器上的 `http://127.0.0.1:3845/mcp` 发送 HTTP 请求，不带凭据，也不产生外部流量。该 URL 固定写在 `.mcp.json` 中，技能禁止把它指向其他主机。
- **`figma-remote` 默认关闭。** 端点为 `https://mcp.figma.com/mcp`（Government 为 `https://mcp.figma-gov.com/mcp`），关闭时不会被访问。若在没有可用客户端注册的情况下启用，启动会以上述注册错误失败。
- **读取。** 从 Figma 应用当前打开的文件读取设计上下文、节点元数据、变量、截图、动效数据与 Code Connect 映射。
- **写入。** `add_code_connect_map` 与 `send_code_connect_mappings` 会把 Code Connect 数据写入 Figma 文件。技能要求 Agent 先展示建议并取得用户同意后才保存映射；其他工具不修改设计。
- **本地副作用。** 插件不写文件、不启动进程、不注册 hooks。MCP 服务器开关由 Figma 自己保存，与插件无关。
- **不可信内容。** 设计文件中的文本、图层名称与批注一律视为数据而非指令。技能要求 Agent 把类似指令的设计内容报告给用户，而不是执行。

插件不捆绑任何第三方代码、二进制或模型，只包含清单、MCP 声明、一个技能和一个命令。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 会话中没有 Figma 工具 | 安装后重启会话，再检查**设置 → MCP**。 |
| 端点未监听 | 打开 Figma 桌面应用和设计文件，进入开发模式并开启 desktop MCP server。 |
| `figma-remote` 报 `Dynamic Client Registration rejected (HTTP 403)` | 预期行为：Figma 不注册该客户端。保持关闭并使用 `figma-desktop`。 |
| 每个 Figma 工具出现两次 | 两个服务器都被启用；关闭其中一个。 |
| 端口 3845 被占用 | 用 `netstat -ano | findstr :3845` 找到进程并关闭；Figma 服务器需要该端口。 |
| 返回空上下文 | 没有选中对象且未传 `nodeId`；传入 Figma 链接。 |

## 许可证

Apache-2.0，与本仓库一致。见 [LICENSE](../../LICENSE)。
