# Data Studio for ZCode

Explore schemas and run queries from your AI client using connections saved in [SqlKit](https://github.com/geek-fun/sqlkit) or [DocKit](https://github.com/geek-fun/dockit).

- **SqlKit 1.0.6+** supports 68 connection profiles, including PostgreSQL, MySQL, SQL Server, Oracle, SQLite, DuckDB, ClickHouse, Snowflake and BigQuery.
- **DocKit 2.0.6+** supports Elasticsearch, OpenSearch, MongoDB and DynamoDB.

[简体中文](README_CN.md)

## Setup

1. Make Node.js 18+ and `npx` available on the client's PATH.
2. Start either desktop app and sign in with [GEEKFUN Data Studio Ultimate or the 7-day trial](https://www.geekfun.club/pricing). The MCP server is open source. The desktop bridge requires this entitlement.
3. Add a development connection, set it to **Read Only**, and enable **Settings → MCP Bridge → Auto-start**. Check the bridge status in the system tray.

## Install

In ZCode, install and enable **Data Studio** from the marketplace that lists this plugin. To test a local build, run these commands from the marketplace repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
zcode plugins marketplace add "$PWD/dist/local-marketplace" --scope user
zcode plugins install data-studio@zcode-plugins-local --scope user
zcode plugins enable data-studio@zcode-plugins-local --scope user
```

## Check the connection

Start a new session and ask “Which database connections are available? Show their names and types without querying any tables.”

The [data-studio skill](skills/data-studio/SKILL.md) uses `data_studio__get_status` to check the bridges and `data_studio__list_connections` to find connection IDs. Tools depend on running apps, connections and permissions. If you see only these two tools, check the app version, sign-in and bridge status, then refresh the tool list or reconnect the MCP client.

## Data access and permissions

| Item | Behavior |
|---|---|
| MCP server | [`.mcp.json`](.mcp.json) starts the [Data Studio MCP server](https://www.npmjs.com/package/@geek-fun/data-studio-mcp) over stdio with `npx -y @geek-fun/data-studio-mcp@0.1.15`. The server version is pinned for this marketplace package. |
| Network and files | `npx` can contact npm and cache packages locally. The server reads local bridge discovery records and authenticates over `127.0.0.1`. It can also discover AnyTerm when local client access is enabled there. |
| Credentials | The desktop app resolves database credentials using `connection_id`. Never paste passwords or bridge tokens into chat or plugin settings. |
| Results | Your AI client and its model provider may receive connection names, schema details, queries and returned rows. Limit requests to data you can share. |
| Actions | The plugin adds no hooks or shell scripts. Desktop apps enforce **Read Only**, **Data Read-Write** or **Full Access** per connection. The skill asks for confirmation before destructive actions. Review each operation before approving it. |

## License

The plugin and MCP server are licensed under [Apache-2.0](https://github.com/geek-fun/data-studio-agent/blob/master/LICENSE).
