# 智慧芽

[English](./README.md)

通过 ZCode ToolHub 接入智慧芽（PatSnap），提供全球专利检索、专利价值评估、侵权诉讼分析、技术全景与无形资产数据服务。

## 使用

登录有对应 Coding Plan 权益的 ZCode 国内账号，在插件市场安装并启用「智慧芽」（也可随 **法律（`legal`）** 插件自动安装）。例如，可以在会话中提问：

> 在智慧芽检索近三年大模型推理加速相关的中国发明专利，并汇总主要申请人。

## HTTP MCP 端点

| 服务标识 | ToolHub 服务与通道 |
| --- | --- |
| `patent-dispute` | `zhihuiya_mcp/patent-dispute` |
| `patent-value` | `zhihuiya_mcp/patent-value` |
| `patent-analysis` | `zhihuiya_mcp/patent-analysis` |
| `patent-mining` | `zhihuiya_mcp/patent-mining` |
| `patent-briefing` | `zhihuiya_mcp/patent-briefing` |
| `patent-landscape` | `zhihuiya_mcp/patent-landscape` |
| `patent-visual` | `zhihuiya_mcp/patent-visual` |
| `intangible-assets` | `zhihuiya_mcp/intangible-assets` |
| `document-processing` | `zhihuiya_mcp/document-processing` |
| `patsnap-analytics` | `zhihuiya_mcp/patsnap-analytics` |
| `patsnap-web-search` | `zhihuiya_mcp/patsnap-web-search` |
| `patsnap-workspace` | `zhihuiya_mcp/patsnap-workspace` |
| `landscape-projects` | `zhihuiya_mcp/landscape-projects` |
| `s-telecom-mcp-tools` | `zhihuiya_mcp/s-telecom-mcp-tools` |

宿主读取 [MCP 声明](./.mcp.json)，向当前环境的 ToolHub 发送带身份的请求（`zcode_official` / `jwt_token`）。查询参数会发给远程服务；其中 `document-processing`、`patsnap-workspace`、`landscape-projects` 等交互通道在用户显式调用时可能提交文档内容或在远端创建/更新工作区项目。插件内不保存任何供应商密钥，也不启动本地程序或写本地文件。
