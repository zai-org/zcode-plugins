# AgentMemory for ZCode

Keep a project's decisions across sessions. This plugin connects ZCode to a local [AgentMemory](https://github.com/rohitg00/agentmemory) server with MCP and includes the `project-memory` skill.

## Try it

1. Install Node.js 20 or newer with npm. Start the server in a separate terminal and leave it running.

   ```sh
   npx -y @agentmemory/agentmemory@0.9.41
   ```

2. Install and enable AgentMemory in ZCode. Use a single AgentMemory MCP connection. If you already configured one manually, disable the duplicate.
3. In a new session, ask “Remember for checkout that we retry for 37 minutes because jobs expire after 40 minutes.” Check the returned record ID.
4. In a second session, ask “For checkout, why did we choose a 37 minute retry window?” Check that the answer mentions the 40 minute expiry.

The skill uses `memory_save` and `memory_recall` with the same project name. Compatible clients can also display interactive MCP tool results. If tools are unavailable, check that the daemon is running under the same user and the plugin can find `npx`.

## Access and storage

Enabling the plugin runs `npx -y @agentmemory/mcp@0.9.41` over stdio. npm can download code and write to its cache. The bridge uses the local daemon at `http://localhost:3111` by default and reads its generated local credentials. An inherited `AGENTMEMORY_URL` or `AGENTMEMORY_SECRET` can change the destination or credentials. Check the destination before sending private data.

Tool requests send queries or supplied content to the configured server. The server stores records on disk and supports reading, changing and deleting them. A project name filters results within that store. Only connect to a server you trust. This plugin installs no capture hooks. If the daemon is unavailable, `AGENTMEMORY_FORCE_PROXY=1` prevents writes to a separate fallback store. Disabling the plugin leaves the server and its data in place.

Local keyword search needs no model key. Optional model and embedding providers configured on the server may receive content. The [server and bridge](https://github.com/rohitg00/agentmemory/tree/v0.9.41) are Apache-2.0 software. No third-party binaries are bundled.
