# Devin 插件

[English](./README.md)

Devin MCP 服务（`https://mcp.devin.ai/mcp`）：面向公开与私有仓库的文档站点、文档生成
能力，以及组织级 `devin_*` 工具。

## 配置

```json
{
  "mcpServers": {
    "devin": {
      "type": "http",
      "url": "https://mcp.devin.ai/mcp",
      "headers": {
        "Authorization": "Bearer ${user_config.api_key}",
        "X-Org-Id": "${user_config.org_id}"
      },
      "timeoutMs": 120000
    }
  }
}
```

## 认证

**只支持 API Key。** 该端点虽然声明了 MCP OAuth 2.1 挑战（`scope: devin`、
授权码 + PKCE、登录地址 `app.devin.ai`），但其授权服务器 `https://api.devin.ai`
**没有发布动态客户端注册端点**（缺少 `registration_endpoint`，
`POST /oauth/register` 返回 `404 "No such endpoint"`）。ZCode 的回调地址又使用随机本地
端口，因此也无法使用静态预注册的客户端——该服务器上不存在可完成的浏览器登录流程。

可用路径是 Devin API Key，以 `Authorization: Bearer <key>` 发送（在
https://app.devin.ai/settings/api-keys 创建）。该 Key 以敏感插件设置的形式保存在客户端
凭据存储中，不会进入仓库。

注意：服务器只在调用工具时才拒绝无效 Key，因此连接成功并不能证明 Key 有效。

## 设置项（插件管理 → devin）

| 设置项 | 请求头 | 用途 |
|---|---|---|
| `api_key` | `Authorization: Bearer …` | 必填，用于认证会话。 |
| `org_id` | `X-Org-Id` | 指定组织级工具作用的 Devin 组织；不填时由服务器解析该 Key 所属的第一个组织，一次请求只作用于一个组织。 |

## 安全性与副作用

- **网络访问**：每次工具调用都是发往 `https://mcp.devin.ai` 的 HTTPS 请求，
  仓库内容与你提出的问题对 Devin 可见。
- **凭据**：API Key 随每次请求作为 Bearer 令牌发送，并以敏感插件设置的形式保存在客户端
  自己的凭据存储中；插件除 MCP 声明外没有读取它的代码，仓库中不含任何凭据。
- **服务端副作用**：`generate_wiki` 与组织级 `devin_*` 工具（sessions、automations、
  code scans、billing tags、integrations）会在用户的 Devin 组织中改变状态。
  `generate_wiki` 只在用户明确要求时执行，其余工具也仅在用户提出需求时调用。
- **无本地执行**：插件不包含任何脚本、Hook 或命令，只有一个清单、一份 MCP 声明和一个 skill。
- **不写文件**：不会向工作区或插件目录写入任何内容。

## 归属说明

- MCP 端点 `https://mcp.devin.ai/mcp` 以及 Devin、DeepWiki 服务、文档与商标由
  **Cognition AI** 运营。
- 本插件是非官方的社区维护集成，与 Cognition、Z.ai 均无隶属、背书或赞助关系。
- 插件自身源码采用 MIT 许可（见 `LICENSE`）；Devin 服务适用 Cognition 自己的服务条款
  与隐私政策。

## 文件说明

- `.zcode-plugin/plugin.json` — 插件清单与用户设置
- `.mcp.json` — MCP 服务定义
- `skills/devin/SKILL.md` — 工具调用流程、认证与组织说明
