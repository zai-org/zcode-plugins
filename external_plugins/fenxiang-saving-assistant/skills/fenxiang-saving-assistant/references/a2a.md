# 粉象 A2A 接入与使用说明

粉象购物省钱管家同时提供两种在线服务：

| 能力 | 协议 / 端点 | 鉴权 |
|---|---|---|
| 公开 MCP（9 个只读工具） | Streamable HTTP `https://api.fenxianglife.com/njia/mcp` | 免 Key 可匿名调用（每 IP 每分钟 60 次，返回精简 Markdown） |
| A2A 智能体 | JSON-RPC `https://api.fenxianglife.com/njia/open/a2a`（`message/stream` SSE） | 请求头 `X-Api-Key`（或 `Authorization: Bearer <Key>`） |
| A2A Agent Card（0.2.6） | `https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json` | 公开可读，无需 Key |
| A2A 1.0 Agent Card | `https://api.fenxianglife.com/njia/open/a2a/.well-known/agent-card.json` | 公开可读，无需 Key |

## 申请与配置 API Key

1. 打开粉象AI开放平台 `https://ai.fenxianglife.com` 自助申请 API Key。
2. 不要把 Key 写进公开仓库、插件包或聊天记录。按所用宿主选择安全配置方式：
   - 环境变量：设置 `FENXIANG_A2A_API_KEY=<你的 Key>`；
   - 插件界面配置：ZCode 等支持 `userConfig` 的宿主在插件详情「配置」页的密码框填写「A2A API Key」并保存；
   - CLI 单次调用：`--api-key` 参数（仅限本机交互终端，注意 shell 历史记录）。

## 方式一：MCP stdio 桥（宿主只支持 MCP 工具时）

包内脚本 `fenxiang_a2a.py mcp` 是一个标准 MCP stdio 服务器，把 A2A 智能体封装成两个 MCP 工具：

- `fenxiang_a2a_ask`：入参 `query`（必填，问题/型号/链接/淘口令）、`context_id`（可选，多轮会话上下文）；
- `fenxiang_a2a_agent_card`：无需参数、无需 Key，返回 Agent Card JSON。

MCP 配置示例（命令用 `python3`，环境变量由用户在宿主侧安全配置）：

```json
{
  "mcpServers": {
    "fenxiang-a2a": {
      "type": "stdio",
      "command": "python3",
      "args": ["<包内 fenxiang_a2a.py 的路径>", "mcp"],
      "env": { "FENXIANG_A2A_API_KEY": "<用户自己的 Key>" }
    }
  }
}
```

## 方式二：脚本 CLI 直接调用（Skill 内兜底）

```bash
# 查看 Agent Card（免 Key）
python3 fenxiang_a2a.py agent-card

# 提问（自动读环境变量 FENXIANG_A2A_API_KEY）
python3 fenxiang_a2a.py ask "iPhone 17 Pro 256G 现在买还是再等等？"

# 多轮追问（带上上下文）
python3 fenxiang_a2a.py ask "那京东自营呢" --context-id "<contextId>"
```

注意：

- A2A 由大模型生成自然语言与 Markdown 表格结论，单次请求通常 5~30 秒返回；脚本单次总超时上限 300 秒，无无限重试。
- A2A 是只读咨询与导购，不下单、不支付、不查询个人订单与售后。
- 未配置 Key 时 A2A 会明确返回未配置提示（不会伪造结果）；此时请优先使用免 Key 的公开 MCP 工具完成比价与选品。

## 返回值、多轮 contextId 与失败语义

- 成功返回时：CLI 默认在正文后单独一行输出 `contextId: <服务端 contextId>`，加 `--json` 则输出 `{"contextId": "...", "text": "..."}`；MCP 桥接工具 `fenxiang_a2a_ask` 返回末尾带 `contextId: <id>` 文本，并在 `structuredContent` 中同时返回 `{"contextId": "...", "text": "..."}`。追问时将上一轮的 `contextId` 通过 `--context-id`（CLI）或 `context_id`（MCP）显式传回，脚本不猜测或伪造上下文 ID。
- 失败语义：服务端返回 `failed`、`rejected`、`canceled` 终态、HTTP 401/403、超时截断或未到达完成终态的提前结束时，一律按错误处理（MCP `isError=true` 且不混入部分正文；CLI 向 stderr 输出原因并以退出码 1 结束），不会把失败或截断的部分正文伪装成成功答案。

离线回归自检（无网络、无需 Key）：`python3 scripts/test_fenxiang_a2a.py`，覆盖直接 Message JSON/SSE 解析、失败终态与截断拒绝、多轮 contextId 写回 `message.contextId`、CR/LF 非法 Key 拒绝且不泄露。
