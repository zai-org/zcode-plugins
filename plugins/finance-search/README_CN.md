# 金融垂搜（finance-search）

[English](./README.md)

金融网页、新闻与研究材料的垂直搜索 MCP 服务。本插件独立提供远程 MCP 工具，不包含命令、Skill、Agent 或 Hook。

## 使用

1. 在 ZCode 插件管理器中安装并启用「金融垂搜」。
2. 确认会话可以发现下列 MCP 工具，然后用自然语言提出查询。例如：

> 检索半导体行业近期新闻和研究材料，给出发布日期和来源链接。

Agent 应通过当前宿主的工具机制发现服务，按实际 input schema 传参，不猜测工具名或参数。服务命名空间为 `plugin:finance-search:<server-key>`。本插件没有斜杠命令。

## MCP 服务

| Server key | ToolHub 路由后缀 |
| --- | --- |
| `finance-search` | `finance_search_mcp/default` |

配置以 [`.mcp.json`](./.mcp.json) 的 `mcpServers` 为准，ZCode 自动发现插件根目录下的此文件。服务使用远程 HTTP，地址前缀为 `${ZCODE_BASE_URL}/api/v1/toolhub/mcp/`。

## 认证与权限

需要 ZCode 登录态。宿主通过 `auth: {type: zcode_official, provider: jwt_token}` 注入认证，无须配置数据商 API key、ToolHub token 或账号。ZCode 代理请求到 ToolHub，并在服务端补充身份与计费上下文。权限与计费以服务端当前规则为准；本插件不定义价格，也不承诺永久免费。保留现有 `requiresPaidPlan` 市场提示，该字段不控制安装或计费。

目前仅国内测试环境可用，海外部署不提供此服务。

如果工具未加载，先检查插件是否启用；如果认证、权限或服务可用性异常，检查登录态、账号权限与部署环境。查询失败时明确报告错误，不编造数据。

## 范围与副作用

插件自身不运行本地程序、不写文件、不安装运行依赖。查询通过 ZCode 网关发送到远程服务；插件没有直连数据商的端点，不携带凭据，也不依赖金融领域 Skill 或专家插件。

从 0.2 系列起，本插件只提供金融垂搜。此前使用 0.1 系列 SEC 申报检索功能的用户，请单独安装 [SEC 插件](../sec-search/README_CN.md)。

若已安装旧版金融业务插件，请在插件管理器中停用或卸载它们，避免同一数据源重复注册。更新市场目录不会自动卸载已安装的旧插件。
