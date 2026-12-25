# Data Studio for ZCode

Explore schemas and run queries from your AI client using connections saved in [SqlKit](https://github.com/geek-fun/sqlkit) or [DocKit](https://github.com/geek-fun/dockit).

- **SqlKit 1.0.6+** supports 68 connection profiles, including PostgreSQL, MySQL, SQL Server, Oracle, SQLite, DuckDB, ClickHouse, Snowflake and BigQuery.
- **DocKit 2.0.6+** supports Elasticsearch, OpenSearch, MongoDB and DynamoDB.

[简体中文](README_CN.md)

## Setup

1. Make Node.js 18+ and `npx` available on the ZCode PATH. The plugin uses your configured ZCode model and needs no separate model API key.
2. Start either desktop app and sign in with [GEEKFUN Data Studio Ultimate or the 7-day trial](https://www.geekfun.club/pricing). The MCP server is open source. The desktop bridge requires this entitlement.
3. Add a development connection, set it to **Read Only**, and enable **Settings → MCP Bridge → Auto-start**. Check the bridge status in the system tray.

## Install

In ZCode, install and enable **Data Studio** from the marketplace that lists it. The plugin starts its MCP server automatically. If you already configured the same server manually, disable that duplicate entry.

<details>
<summary>Test a local marketplace build</summary>

Use the [marketplace build prerequisites](https://github.com/zai-org/zcode-plugins/blob/main/docs/PLUGIN_DEVELOPMENT.md#18-test-a-plugin-locally) and run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
zcode plugins marketplace add "$PWD/dist/local-marketplace" --scope user
zcode plugins install data-studio@zcode-plugins-local --scope user
zcode plugins enable data-studio@zcode-plugins-local --scope user
```

</details>

## Check the connection

Start a new session and ask “Which database connections are available? Show their names and types without querying any tables.”

The [data-studio skill](skills/data-studio/SKILL.md) uses `data_studio__get_status` to check the bridges and `data_studio__list_connections` to find connection IDs. Tools depend on running apps, connections and permissions. If you see only these two tools, check the app version, sign-in and bridge status, then refresh the tool list or reconnect the MCP client.

## Data access and permissions

| Item | Behavior |
|---|---|
| MCP server | [`.mcp.json`](.mcp.json) starts the [Data Studio MCP server](https://www.npmjs.com/package/@geek-fun/data-studio-mcp) over stdio with `npx -y @geek-fun/data-studio-mcp@latest`. The plugin follows the npm latest tag for desktop bridge compatibility. The server can change independently of the plugin. Check `data_studio__get_status` for the running version. |
| Network and files | `npx` can download packages from npm and write its cache and logs. The server reads local discovery records and authenticates to desktop bridges on `127.0.0.1`. It sends a session ID and client label for the tray display. Desktop apps connect to GEEKFUN for account access and to your configured databases for queries. |
| Optional terminal access | If local client access is enabled in [AnyTerm](https://github.com/geek-fun/AnyTerm), the server can also expose terminal tools, including command execution subject to AnyTerm permissions. This skill uses database tools only. Disable local client access in AnyTerm to exclude its tools. |
| Credentials | The desktop app resolves database credentials using `connection_id`. Never paste passwords or bridge tokens into chat or plugin settings. |
| Results | Your AI client and its model provider may receive connection names, schema details, queries and returned rows. Limit requests to data you can share. |
| Actions | The plugin adds no hooks or shell scripts. Desktop apps enforce **Read Only**, **Data Read-Write** or **Full Access** per connection. Writes and schema changes can modify or delete data. The skill asks for confirmation before destructive actions. Review each operation before approving it. |

## License

The plugin, [Data Studio icon](https://github.com/geek-fun/data-studio-agent/blob/master/docs/images/data-studio-agent-icon.png) and MCP server come from [GeekFun Data Studio Agent](https://github.com/geek-fun/data-studio-agent) ([Apache-2.0](https://github.com/geek-fun/data-studio-agent/blob/master/LICENSE)). The server uses the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (MIT). SqlKit, DocKit and optional AnyTerm are separate Apache-2.0 applications. GEEKFUN account access is subject to its [terms](https://console.geekfun.club/legal/terms) and [privacy policy](https://console.geekfun.club/legal/privacy).
