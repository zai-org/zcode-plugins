# Penfield Memory for ZCode

Find a saved project decision and open its source record in your Penfield workspace.

## Connect

1. Install and enable **penfield-memory** in ZCode. Open a new session.
2. Open the plugin's **penfield** MCP connection and complete Penfield's browser sign-in with the account that owns the records. The connection uses Streamable HTTP at `https://mcp.penfield.app/`. See the [Penfield connection guide](https://docs.penfield.app/mcp/mcp-integration/#connecting).
3. Ask: “Use Penfield to find our last decision about release timing. Include the source.” Replace “release timing” with a topic already saved in that account.

The **penfield-recall** skill searches for matching records, fetches the relevant record by ID, and cites its URL or ID. If the search is empty, the skill reports that.

## Access and side effects

The plugin uses ZCode's MCP client and the hosted Penfield service. Search terms are sent to Penfield and selected records are returned to ZCode for use in the conversation. The recall skill uses read operations. The connection can expose additional tools according to the permissions of your Penfield account. Review any separate request to change a record before allowing it.

The plugin ships configuration and a skill. It adds no hooks, shell commands, local server, file-writing tools, or bundled third-party code or assets. ZCode handles installation and connection state. Use browser sign-in to keep tokens out of plugin files and prompts. [Penfield tools](https://docs.penfield.app/mcp/mcp-integration/) · [Service terms](https://www.penfield.app/terms)
