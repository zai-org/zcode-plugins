# Data Studio — ZCode 插件

在 AI 客户端中使用 [SqlKit](https://github.com/geek-fun/sqlkit) 或 [DocKit](https://github.com/geek-fun/dockit) 已保存的连接查看表结构、执行查询。

- **SqlKit 1.0.6+** 支持 68 种连接配置，包括 PostgreSQL、MySQL、SQL Server、Oracle、SQLite、DuckDB、ClickHouse、Snowflake 和 BigQuery 等。
- **DocKit 2.0.6+** 支持 Elasticsearch、OpenSearch、MongoDB 和 DynamoDB。

[English](README.md)

## 准备工作

1. 确保客户端能从 PATH 找到 Node.js 18+ 和 `npx`。
2. 启动任一桌面应用，登录拥有 [GEEKFUN Data Studio 旗舰版或 7 天试用权限](https://www.geekfun.club/zh/pricing)的账号。MCP 服务开源，桌面应用的桥接功能需要上述权限。
3. 添加一个开发环境连接，将权限设为 **Read Only**。开启 **Settings → MCP Bridge → Auto-start**，在系统托盘中确认桥接服务已启动。

## 安装

在 ZCode 的插件市场中找到 **Data Studio**，安装并启用。如需测试本地构建，请在市场仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build
zcode plugins marketplace add "$PWD/dist/local-marketplace" --scope user
zcode plugins install data-studio@zcode-plugins-local --scope user
zcode plugins enable data-studio@zcode-plugins-local --scope user
```

## 检查连接

新建会话并提问：“有哪些可用的数据库连接？只列出名称和类型，不要查询表数据。”

[data-studio 技能](skills/data-studio/SKILL.md) 先用 `data_studio__get_status` 检查桥接状态，再用 `data_studio__list_connections` 获取连接 ID。可用工具取决于正在运行的应用、连接和权限。如果只能看到这两个工具，请检查应用版本、登录和桥接状态，再刷新工具列表或重新连接 MCP 客户端。

## 数据访问与权限

| 项目 | 说明 |
|---|---|
| MCP 服务 | [`.mcp.json`](.mcp.json) 通过 `npx -y @geek-fun/data-studio-mcp@0.1.15` 启动 [Data Studio MCP 服务](https://www.npmjs.com/package/@geek-fun/data-studio-mcp)，使用 stdio 通信。此市场安装包固定使用该服务版本。 |
| 网络与文件 | `npx` 可能访问 npm 并在本地缓存软件包。服务读取本地桥接记录，通过 `127.0.0.1` 进行身份验证和通信。如果 AnyTerm 开启了本地客户端访问，服务也能发现它。 |
| 凭据 | 桌面应用根据 `connection_id` 在应用内获取数据库凭据。请勿将密码或桥接令牌粘贴到对话或插件设置中。 |
| 查询结果 | AI 客户端及其模型提供商可能收到连接名称、表结构、查询语句和返回的数据。请仅查询允许分享的内容。 |
| 操作权限 | 插件不添加钩子或 shell 脚本。桌面应用对各连接执行 **Read Only**、**Data Read-Write** 或 **Full Access** 权限检查。技能要求在破坏性操作前征得确认，请逐项核对后再批准。 |

## 许可证

插件和 MCP 服务均采用 [Apache-2.0](https://github.com/geek-fun/data-studio-agent/blob/master/LICENSE) 许可证。
