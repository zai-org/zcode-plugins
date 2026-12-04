---
description: Check the Figma MCP connection and walk through enabling the Figma desktop server
argument-hint: "[figma file or node URL to test with]"
---

Diagnose the Figma MCP setup for this user.

1. Use the `figma-mcp` skill of this plugin as the reference.
2. Probe the desktop endpoint without changing anything:

   `curl -s -m 4 -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3845/mcp`

   Any HTTP status means it is listening; `000` means it is not.
3. Check whether Figma MCP tools (`mcp__*figma*`) are present in this session. Report the actual
   server and tool names you see; do not invent them.
4. If tools are missing or the probe failed, give the user the exact Figma desktop steps from the
   skill (Figma desktop app → design file → Shift+D Dev Mode → right sidebar "MCP server" →
   "Enable desktop MCP server"), plus the seat and plan requirement. Then ask them to restart the
   session so ZCode reconnects, and check **Settings → MCP**.
5. If a URL was provided (`$ARGUMENTS`), try a read-only `get_metadata` or `get_design_context`
   call on that node and summarize what came back. If no URL was provided, ask for one instead of
   searching the user's Figma files.

Report: endpoint status, whether the plugin server is connected, which tools are available, and the
single next action the user must take. Do not edit `~/.zcode` or the Figma file during diagnosis.
