# 同花顺（hexin）

[English](./README.md)

同花顺股票、海外股票、指数、基金与债券数据 MCP 服务。本插件只封装远程 MCP，不提供命令、技能、Agent 或 Hook。

## 使用

1. 在 ZCode 插件管理器中安装并启用「同花顺」。
2. 在会话中确认下列 MCP 工具已加载，然后用自然语言提出查询。例如：

> 使用同花顺查询贵州茅台最近可用的股价，注明数据日期和来源。

Agent 应从当前会话发现的工具中选择对应服务，按工具 schema 传参；不应猜测工具名。服务命名空间为 `plugin:hexin:<server-key>`。本插件没有斜杠命令。

## MCP 服务

| Server key | ToolHub 路由后缀 |
| --- | --- |
| `hexin-stock` | `ifind_mcp/stock` |
| `hexin-global-stock` | `ifind_mcp/global-stock` |
| `hexin-index` | `ifind_mcp/index` |
| `hexin-fund` | `ifind_mcp/fund` |
| `hexin-bond` | `ifind_mcp/bond` |

配置以 [`.mcp.json`](./.mcp.json) 的 `mcpServers` 为准，ZCode 自动发现插件根目录下的此文件。所有服务使用远程 HTTP，地址前缀为 `${ZCODE_BASE_URL}/api/v1/toolhub/mcp/`。

## 认证与权限

需要 ZCode 登录态。宿主通过 `auth: {type: zcode_official, provider: jwt_token}` 注入认证，无须配置数据商 API key、ToolHub token 或账号。ZCode 代理请求到 ToolHub，并在服务端补充身份与计费上下文。权限与计费以服务端当前规则为准；本插件不定义价格，也不承诺永久免费。保留现有 `requiresPaidPlan` 市场提示，该字段不控制安装或计费。

目前仅国内测试环境可用，海外部署不提供此服务。

如果工具未加载，先检查插件是否启用；如果认证、权限或服务可用性异常，检查登录态、账号权限与部署环境。查询失败时明确报告错误，不编造数据。

## 范围与副作用

插件自身不运行本地程序、不写文件、不安装依赖。查询通过 ZCode 网关发送到远程服务；插件没有直连数据商的端点，也不携带凭据。

本插件可独立安装和使用，不依赖金融领域 Skill 或专家插件。若已安装旧版金融业务插件，请在插件管理器中停用或卸载它们，避免同一数据源重复注册。
