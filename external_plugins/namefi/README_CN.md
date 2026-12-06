# Namefi

在 ZCode 中通过 Namefi 托管的 MCP 服务搜索、注册和管理域名及 DNS，
并使用动态 DNS 与 HTTPS 配置工作流。

## 安装与认证

发布后，可从 ZCode 插件市场安装并启用 **Namefi**。评审时，先构建本仓库，
将 `dist/local-marketplace` 添加为本地市场，再从该来源安装 Namefi。
本次提交尚未成为已发布的市场条目。

打开 **Settings → MCP**，选择 `plugin:namefi:namefi-mcp`，点击 **Open
authorization** 登录 Namefi 并授权。也可以在 https://namefi.io/api-key 创建 API 密钥，
通过连接的 `x-api-key` 请求头配置。不要将密钥粘贴到聊天中或提交到仓库。

连接使用 Streamable HTTP：`https://api.namefi.io/mcp`。包括搜索在内的所有调用
均需认证。插件不包含凭据。

## 使用

向 ZCode 指定技能名称，或直接描述任务：

| 技能 | 用途 |
| --- | --- |
| `namefi-domains` | 可用性和价格、注册及订单跟踪、自有域名、DNS、转发、停放、自动续费及潜在买家工作流。 |
| `namefi-dyndns` | 选择动态 DNS 方案并检查入站连通性。 |
| `namefi-dyndns-with-cli` | 使用 Namefi CLI 配置动态 DNS。 |
| `namefi-dyndns-with-ddclient` | 使用 ddclient 配置动态 DNS。 |
| `namefi-dyndns-without-tooling` | 使用已有的 curl 和系统调度工具配置动态 DNS。 |
| `namefi-https-and-routing` | 使用 Caddy 或 Traefik 配置 HTTPS 与反向代理。 |

示例：

- “使用 namefi-domains 查询候选域名的可用性和价格。”
- “列出我的域名，并查看我选择的域名的 DNS 记录。”
- “使用 namefi-dyndns 规划家庭服务器的访问方式，暂不修改配置。”
- “使用 namefi-https-and-routing 为应用配置 HTTPS。”

以实时 MCP 工具定义为准。付费注册前必须确认域名、期限和价格。修改 DNS 前
先读取现有记录并审查变更。购买及部分域名操作不可撤销。

## 依赖、权限与副作用

模型和工具执行由 ZCode 提供。需要 Namefi 账户以及对 `api.namefi.io` 和
`namefi.io` 的网络访问。查询、域名与账户数据、DNS 变更、订单信息以及提交的
注册或潜在买家信息会发送到 Namefi。获得授权后，服务可执行付费购买，并修改
域名、DNS、续费、停放和转发设置。

安装仅添加 Markdown 技能和远程 MCP 配置，不包含本地服务器、二进制文件、
Hook 或自动启动命令。用户调用配置工作流时，代理可能执行 shell 命令、安装
可选工具、写入凭据和配置文件、创建 cron/systemd/launchd 任务、设置路由器
端口转发或防火墙规则，以及启动或重载服务。这些操作可能需要管理员权限，
并可能将本地服务暴露到互联网。执行前请审查方案并授权变更。

可选工具包括 Namefi CLI、ddclient、curl、Caddy、Traefik 和操作系统调度工具。
工作流可能访问公共 DNS/IP 服务（如 ipify）、外部连通性探测服务（如
check-host.net）、软件包仓库及 ACME 证书机构。只使用所选方案所需的依赖。
凭据应保存在受保护的文件或操作系统钥匙串中，不应写入日志或聊天。

## 来源与支持

改编自 [Namefi ZCode 插件](https://github.com/d3servelabs/namefi-zcode-plugins)，
由 Namefi by D3Serve Labs Inc. 维护。插件内容采用 MIT 许可证；Namefi 标志归
Namefi 所有。不捆绑第三方可执行代码。可选外部软件遵循各自许可证，例如
curl 使用 curl 许可证，ddclient 使用 GPL-2.0-or-later，Caddy 和 Traefik 使用 Apache-2.0。

- [支持](https://namefi.io/agent-plugin-support)
- [隐私政策](https://namefi.io/privacy)
- [服务条款](https://namefi.io/tos)

## 评审检查

在 ZCode 中安装此包，确认六个技能和 MCP 连接，完成认证后测试可用性查询
及自有域名 DNS 读取。写操作仅应使用明确获批的测试域名和预算。
应用动态 DNS 或 HTTPS 配置前，应检查拟执行的命令。

本次提交尚未完成在 ZCode 中的认证运行测试。未认证的端点会正确拒绝访问；
此检查不代表已验证注册、支付、DNS 写入或本地部署工作流。
