# Wind 万得（wind）

[English](./README.md)

万得股票、指数、基金、债券、宏观经济、公告研报与分析指标 MCP 服务。本插件只封装远程 MCP，不提供命令、技能、Agent 或 Hook。

## 使用

1. 在 ZCode 插件管理器中安装并启用「Wind 万得」。
2. 在会话中确认下列 MCP 工具已加载，然后用自然语言提出查询。例如：

> 使用万得查询中国最近可用的 GDP 数据，注明统计期、单位和来源。

Agent 应从当前会话发现的工具中选择对应服务，按工具 schema 传参；不应猜测工具名。服务命名空间为 `plugin:wind:<server-key>`。本插件没有斜杠命令。

## MCP 服务

| Server key | ToolHub 路由后缀 |
| --- | --- |
| `wind-stock` | `wind_mcp/stock` |
| `wind-index` | `wind_mcp/index` |
| `wind-fund` | `wind_mcp/fund` |
| `wind-bond` | `wind_mcp/bond` |
| `wind-economic` | `wind_mcp/economic` |
| `wind-docs` | `wind_mcp/financial-docs` |
| `wind-analytics` | `wind_mcp/analytics` |

配置以 [`.mcp.json`](./.mcp.json) 的 `mcpServers` 为准，ZCode 自动发现插件根目录下的此文件。所有服务使用远程 HTTP，地址前缀为 `${ZCODE_BASE_URL}/api/v1/toolhub/mcp/`。

## 认证与权限

需要 ZCode 登录态。宿主通过 `auth: {type: zcode_official, provider: jwt_token}` 注入认证，无须配置数据商 API key、ToolHub token 或账号。ZCode 代理请求到 ToolHub，并在服务端补充身份与计费上下文。权限与计费以服务端当前规则为准；本插件不定义价格，也不承诺永久免费。保留现有 `requiresPaidPlan` 市场提示，该字段不控制安装或计费。

可用性以当前部署环境及账号权限为准。

如果工具未加载，先检查插件是否启用；如果认证、权限或服务可用性异常，检查登录态、账号权限与部署环境。查询失败时明确报告错误，不编造数据。

## 范围与副作用

插件自身不运行本地程序、不写文件、不安装依赖。查询通过 ZCode 网关发送到远程服务；插件没有直连数据商的端点，也不携带凭据。

本插件可独立安装和使用，不依赖金融领域 Skill 或专家插件。若已安装旧版金融业务插件，请在插件管理器中停用或卸载它们，避免同一数据源重复注册。
