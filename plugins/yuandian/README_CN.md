# 法律元典

[English](./README.md)

使用法律元典检索法律法规与案例文书。

## 使用

登录有对应 Coding Plan 权益的 ZCode 账号，在插件市场安装并启用「法律元典」。例如，可以在会话中提问：

> 检索合同解除的法定情形，列出法规名称和条号。

## HTTP MCP 端点

| 服务标识 | ToolHub 服务与通道 |
| --- | --- |
| `law` | `yuandian_mcp/law` |
| `case` | `yuandian_mcp/case` |

宿主读取 [MCP 声明](./.mcp.json)，向当前环境的 ToolHub 发送带身份的请求。查询内容会发给远程服务。插件不启动本地程序，也不写本地文件。
