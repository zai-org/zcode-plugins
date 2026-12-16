# 摩知轮

[English](./README.md)

通过 ZCode ToolHub 接入摩知轮，检索中国商标注册信息、近似商标、权利状态与知识产权数据。

## 使用

登录有对应 Coding Plan 权益的 ZCode 国内账号，在插件市场安装并启用「摩知轮」（也可随 **法律（`legal`）** 插件自动安装）。例如，可以在会话中提问：

> 在摩知轮查询第 42 类包含「智谱」的商标注册情况与当前权利状态。

## HTTP MCP 端点

| 服务标识 | ToolHub 服务与通道 |
| --- | --- |
| `mozlen` | `mozlen_mcp/default` |

宿主读取 [MCP 声明](./.mcp.json)，向当前环境的 ToolHub 发送带身份的请求（`zcode_official` / `jwt_token`）。查询词会发给远程服务，插件内不保存任何供应商密钥，也不启动本地程序或写本地文件。
