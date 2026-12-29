# 北大法宝

[English](./README.md)

使用北大法宝检索法规、条文与案例，核对法律引用。

## 使用

登录有对应 Coding Plan 权益的 ZCode 账号，在插件市场安装并启用「北大法宝」。例如，可以在会话中提问：

> 在北大法宝查找《中华人民共和国民法典》第五百七十七条，给出条号与来源。

## HTTP MCP 端点

| 服务标识 | ToolHub 服务与通道 |
| --- | --- |
| `law-search` | `pkulaw_mcp/mcp-law-search-service` |
| `law-keyword` | `pkulaw_mcp/mcp-law` |
| `articles` | `pkulaw_mcp/mcp-fatiao` |
| `case-search` | `pkulaw_mcp/mcp-case-search-service` |
| `case-keyword` | `pkulaw_mcp/mcp-case` |
| `law-citations` | `pkulaw_mcp/law_recognition` |
| `case-numbers` | `pkulaw_mcp/case_number_recognition` |
| `citation-check` | `pkulaw_mcp/pku_citation_validator` |
| `citation-links` | `pkulaw_mcp/add-doc-link` |

宿主读取 [MCP 声明](./.mcp.json)，向当前环境的 ToolHub 发送带身份的请求。查询内容会发给远程服务。插件不启动本地程序，也不写本地文件。
