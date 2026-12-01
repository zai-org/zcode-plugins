# ZCode MCP 参考

<!-- 改编自 Anthropic 的 claude-code-setup（Apache-2.0），为 ZCode 重写 -->

MCP server 给模型接外部工具。ZCode 里每个 scope 的 server 在会话启动时**自动连接**，同名时**用户级覆盖项目级**。

## 配置位置

| scope | 文件 | 字段 |
|---|---|---|
| 用户级 | `~/.zcode/cli/config.json` | `mcp.servers` |
| 项目级（随仓库共享） | `<repo>/.zcode/config.json` | `mcp.servers` |
| 同 scope 回退 | `~/.agents/mcp.json`、`<repo>/.agents/mcp.json` | 顶层 `mcpServers`；仅当同 scope 的 `.zcode` 没有任何 server 时才读 |
| 插件 | `<plugin>/.mcp.json` 或 manifest `mcpServers` | 名字空间 `plugin:<plugin>:<server>` |

图形界面：**Settings → MCP**（状态、报错、编辑都在这里）。

## 配置形状

```json
{
  "mcp": {
    "servers": {
      "context7": { "type": "stdio", "command": "npx", "args": ["-y", "@upstash/context7-mcp"] },
      "playwright": { "type": "stdio", "command": "npx", "args": ["-y", "@playwright/mcp@latest"] },
      "remote-reader": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer <token>" } }
    }
  }
}
```

规则：

- stdio：`command`（**字符串**）、`args[]`、`cwd`、`env`、`enabled`、`timeoutMs`；http / sse：`url`、`headers`。`type` 省略时按有无 `command` / `url` 推断。
- schema **严格**：出现未知键、`command` 写成数组、`type` 与字段不配，整个 server 被静默丢弃。
- 配置文件里的 server **不展开 `${...}` 模板**（仅插件 server 支持），路径一律写绝对路径；`command` 要在 `PATH` 上，否则写绝对路径。
- 密钥放 `env` / `headers`，项目级配置用环境变量引用，不进版本库。
- 默认超时 30000 ms，启动慢的 server 加 `"timeoutMs": 60000`。
- 改完重启会话；状态看 Settings → MCP。

## 信号 → MCP

先看插件是否已覆盖（见 [plugins-reference.md](plugins-reference.md)），没有再手配 MCP：

| 画像信号 | 先看插件 | 否则 MCP |
|---|---|---|
| GitHub 仓库、PR 流程 | `github` | — |
| GitLab | `gitlab` | — |
| 前端页面验证、E2E | `browser-use` | Playwright：`npx -y @playwright/mcp@latest` |
| 主流框架 / SDK 的最新文档 | — | context7：`npx -y @upstash/context7-mcp` |
| MySQL / PostgreSQL | — | 社区 database MCP，如 `npx -y @benborla29/mcp-server-mysql`（官方文档示例） |
| 飞书 / 钉钉 / 企微 | `lark-cli` / `dingtalk-cli` / `wecom-cli` | — |
| 阿里云 / 腾讯云 CloudBase | `alibaba-cloud-cli` / `cloudbase-skills` | — |
| 金融数据 | `hexin` / `wind` / `tianyancha` | — |
| Sentry、Linear、Jira、Slack | — | 对应厂商的官方 MCP，用 WebSearch 核对当前地址与鉴权方式 |

推荐具体 MCP 时附上配置片段，并提醒：这是社区或第三方 server，装前看一眼它的仓库与权限范围。
