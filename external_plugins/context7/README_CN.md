# Context7 插件

[English](./README.md)

Context7 MCP 服务，为 ZCode 智能体提供最新的库与框架文档，工具为 `resolve-library-id`
与 `query-docs`，均由 Context7 服务端提供。

## 配置

插件在 `.mcp.json` 中声明一个 HTTP MCP 服务：

```json
{
  "mcpServers": {
    "context7": {
      "type": "http",
      "url": "https://mcp.context7.com/mcp/oauth",
      "oauth": { "type": "authorization_code" },
      "timeoutMs": 60000
    }
  }
}
```

- 这里使用的是 Context7 **强制 OAuth** 的端点。`https://mcp.context7.com/mcp/oauth`
  对任何未认证请求都返回 `401 Unauthorized`，并附带
  `WWW-Authenticate: Bearer resource_metadata="https://mcp.context7.com/.well-known/oauth-protected-resource/mcp/oauth"`。
  （`https://mcp.context7.com/mcp` 是匿名变体，不会发起挑战。）
- `oauth` 会启用 ZCode 内置的 MCP OAuth 2.1 流程：读取资源元数据、动态注册客户端
  （PKCE、S256）、打开浏览器跳转到 Clerk 登录页，并把令牌存入客户端自己的凭据存储。
  插件本身不包含任何运行时代码，也不携带任何凭据。
- 刻意不设置 `Authorization` 请求头——静态 Authorization 头会让客户端认为凭据已存在，
  从而完全跳过 OAuth 流程。

## 安全性与副作用

- **网络访问**：每次工具调用都是发往 `https://mcp.context7.com` 的 HTTPS 请求，
  你发送的查询内容对 Context7 可见。
- **身份认证**：OAuth 流程会打开浏览器窗口，并把令牌保存在客户端自己的凭据存储中，
  插件既不接触也不保存令牌。
- **无本地执行**：插件不包含任何脚本、Hook 或命令，只有一个清单、一份 MCP 声明和一个 skill。
- **不写文件**：不会向工作区或插件目录写入任何内容。

## 归属说明

- MCP 端点 `https://mcp.context7.com/mcp` 由 **Upstash, Inc.** 作为 Context7 服务的一部分
  运营。Context7 及其文档、商标归 Upstash 所有。
- 本插件是非官方的社区维护集成，与 Upstash、Z.ai 均无隶属、背书或赞助关系。
- 插件自身源码采用 MIT 许可（见 `LICENSE`）；Context7 服务适用 Upstash 自己的服务条款
  与隐私政策。

## 文件说明

- `.zcode-plugin/plugin.json` — 插件清单与版本
- `.mcp.json` — MCP 服务定义
- `skills/context7/SKILL.md` — 工具调用流程与认证排障
