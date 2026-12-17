# DreamAgent

[English](./README.md)

在对话中构建、部署和管理真实的应用。本插件把 ZCode 连接到
[DreamAgent](https://dreamagent.cloud) 的 MCP 服务器，让你的 Agent
可以直接创建并运行完整项目——网站、Telegram 机器人、Discord
机器人、AI Agent——并用自然语言持续修改它们。

`streamable-http` · OAuth 2.1 + PKCE · 24 个工具 · 托管地址
`https://mcp.dreamagent.cloud/mcp`

## 能做什么

- **创建项目**：描述你想要的东西，DreamAgent 写代码、运行、自动部署到公网地址。
- **跟踪构建**：查看项目状态、项目列表、构建与部署进度。
- **对话修改**：发一句“加一个 /pricing 页面”或“修复登录页的 bug”，DreamAgent
  的 Agent 修改代码、重新构建并重新部署。
- **精确文件编辑**，带版本历史与回滚。
- **实时截图**：对任意已部署页面截图。

## 安装

在 ZCode 插件市场安装，或在任意 MCP 客户端中配置：

```json
{
  "mcpServers": {
    "dreamagent": {
      "type": "http",
      "url": "https://mcp.dreamagent.cloud/mcp"
    }
  }
}
```

## 登录

首次调用会打开浏览器登录（OAuth 2.1 + PKCE）你的
[DreamAgent](https://dreamagent.cloud) 账号；令牌自动过期并轮换。也可以直接把
DreamAgent API key 作为 `Authorization: Bearer …` 发送。

## 网络访问与副作用（披露）

- 本插件只访问 `https://mcp.dreamagent.cloud`（MCP 服务器）以及
  `https://api.dreamagent.cloud` / 你的项目域名（其工具自身的结果，例如截图）。
- 工具作用于**你的 DreamAgent 账号**：可以创建、修改、删除项目，修改项目内的文件，并把站点发布到公网地址。删除项目会连带移除其服务器、数据库和 DNS 记录。
- 创建和编辑项目会消耗你的 DreamAgent 套餐 AI 点数。
- 不读写本地文件；本插件不包含命令、钩子或本地进程——它只是一个纯远程 MCP 客户端配置。

## 第三方服务

- [DreamAgent](https://dreamagent.cloud)（本插件连接的服务）——插件代码基于
  MIT 许可开源；服务本身按 dreamagent.cloud 的条款提供。

## 支持

- 文档：https://dreamagent.cloud/documentation
- 问题反馈：https://github.com/nivethaug/dreamagent-mcp-server/issues
- 联系我们：https://dreamagent.cloud/support
