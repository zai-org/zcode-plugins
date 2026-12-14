# 见微数据

[English](./README.md)

检索见微数据的上市公司与债券公告，以及 IPO 审核记录。

## 使用

登录有对应 Coding Plan 权益的 ZCode 账号，在插件市场安装并启用「见微数据」。例如，可以在会话中提问：

> 查找平安银行最近的年度报告公告，给出日期和来源。

## HTTP MCP 端点

| 服务标识 | ToolHub 服务与通道 |
| --- | --- |
| `jianwei` | `jianwei_mcp/default` |

宿主读取 [MCP 声明](./.mcp.json)，向当前环境的 ToolHub 发送带身份的请求。查询内容会发给远程服务。插件不启动本地程序，也不写本地文件。
