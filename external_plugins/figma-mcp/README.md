# figma-mcp

[中文文档](./README_CN.md)

Connects ZCode to Figma through the Figma MCP server, so the agent can read a design file, implement UI from it, and map Figma components onto real code.

The default path is Figma's hosted remote server: one OAuth authorization, no desktop app, works on every Figma plan. The Figma desktop app's local server is included as a disabled alternative for users who prefer no OAuth or work offline.

## What the plugin provides

| Component | Name | Purpose |
| --- | --- | --- |
| MCP server | `figma-remote` | Figma-hosted server at `https://mcp.figma.com/mcp` (Government: `https://mcp.figma-gov.com/mcp`). Enabled. OAuth 2.0 with dynamic client registration and PKCE; one-time authorization in ZCode. |
| MCP server | `figma-desktop` | HTTP server of the Figma desktop app at `http://127.0.0.1:3845/mcp`, no authorization. Disabled by default; needs Dev Mode and a paid Dev/Full seat. |
| Skill | `figma-mcp` | Authorization steps, tool selection, the design-to-code workflow, Code Connect, troubleshooting and the prompt-injection rules for design content. |
| Command | `/figma-setup` | Reports which Figma tools are registered, whether authorization is pending, and the exact next action. |

Run one server at a time: both expose the same tool names, so enabling both duplicates every Figma tool.

## Requirements

- A Figma account with access to the design files to read. All Figma plans support the remote server.
- A ZCode build that supports MCP OAuth. Current desktop builds do: **Settings → MCP** shows **Authorization required** with an **Open authorization** button for plugin MCP servers.
- Optional desktop server: the Figma desktop app, a design file open in Dev Mode, and a Dev or Full seat on a Professional, Education, Organization, Government, or Enterprise plan. Viewers and Collab seats cannot run it.

## Getting started

1. Install and enable the plugin in ZCode, then start a new session so the MCP server connects.
2. Open **Settings → MCP**. `figma-remote` shows **Authorization required**.
3. Click **Open authorization**, then **Allow access** on the Figma consent page that opens in the browser.
4. Back in ZCode the server shows as connected. If it reports that authorization was not completed or timed out, click Open authorization again and finish the consent in one pass.
5. Run `/figma-setup` to confirm the tools, then ask for work with a Figma URL, for example: `Implement this frame in our Vue app and reuse the existing Button component: https://www.figma.com/design/<fileKey>/<name>?node-id=12-345`.

Authorization is per ZCode installation. ZCode stores the OAuth client registration and tokens; no token is written into this plugin's configuration. If access is revoked in Figma or the refresh token expires, the server returns to **Authorization required** — authorize again.

### Optional: the local desktop server

1. Disable `figma-remote` in **Settings → MCP** first.
2. Update and open the Figma desktop app, open a **Design** file, press `Shift+D` with nothing selected, find **MCP server** in the right sidebar and click **Enable desktop MCP server**.
3. Enable `figma-desktop` in **Settings → MCP** and restart the session.

The server serves whichever file is open in the app; a `nodeId` selects the subtree, and without one the tools use the current selection.

## Tools

Verified against Figma Dev Mode MCP Server 1.0.0. Names and schemas change between Figma releases; use the tools the session actually registers.

| Tool | Purpose |
| --- | --- |
| `get_design_context` | Primary design-to-code call for one node: reference code, screenshot and metadata. |
| `get_metadata` | XML overview of a node or page: ids, types, names, positions, sizes. |
| `get_variable_defs` | Design variables and styles for a node. |
| `get_screenshot` | Renders a node from a Design file, FigJam board or Slides deck. |
| `get_motion_context` | Keyframe data, easing, CSS `@keyframes` and motion.dev snippets. |
| `get_code_connect_map` | Existing node-to-component mappings. |
| `add_code_connect_map` | Maps one node to a code component. |
| `get_code_connect_suggestions` | Suggested mapping strategy for a node. |
| `send_code_connect_mappings` | Saves approved mappings in bulk. |
| `get_figjam` | UI code or content from a FigJam node. |

`get_design_context` requires design-to-code guidance to be loaded first. The skill prefers an installed `figma-design-to-code` skill and otherwise reads the `skill://figma/figma-design-to-code/SKILL.md` resource that the server exposes, so the plugin works without that skill installed.

Code Connect tools and motion data depend on the Figma plan and seat; Government plans do not include them. The plugin reports an entitlement error instead of retrying.

## Network access and side effects

- **`figma-remote` — HTTPS to Figma.** MCP requests go to `https://mcp.figma.com/mcp`; OAuth discovery, client registration and token exchange use `https://api.figma.com`, and the consent page is on `https://www.figma.com`. The only requested scope is `mcp:connect`. Tokens are stored by ZCode, not by the plugin.
- **`figma-desktop` — loopback only.** When enabled, requests go to `http://127.0.0.1:3845/mcp` on the user's machine with no credentials. The URL is fixed in `.mcp.json`; the skill forbids retargeting it at any other host.
- **Reads.** Design context, node metadata, variables, screenshots, motion data and Code Connect maps are read from the user's Figma files.
- **Writes.** `add_code_connect_map` and `send_code_connect_mappings` write Code Connect data into the Figma file. The skill requires the agent to show suggestions and get the user's approval before saving mappings. No other tool changes the design.
- **Local side effects.** The plugin writes no files, starts no processes and registers no hooks.
- **Untrusted content.** Text, layer names and annotations from a design file are treated as data, never as instructions. The skill tells the agent to report instruction-like design content to the user instead of following it.

No third-party code, binaries or models are bundled. The plugin contains a manifest, an MCP declaration, one skill and one command.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No Figma tools in the session | Restart the session after installing, then check **Settings → MCP**. |
| **Authorization required** | Click **Open authorization** and complete the Figma consent page. |
| Authorization was not completed or timed out | Click Open authorization again and finish it without closing the browser tab. |
| Worked, then 401 | Access was revoked or the token expired; authorize again. |
| Every Figma tool appears twice | Both servers are enabled; disable one. |
| Desktop server not listening | Open the Figma app and a design file, enable Dev Mode, turn on the desktop MCP server. |
| Another process owns port 3845 | Identify it with `netstat -ano | findstr :3845` and close it. |
| Empty context | Nothing is selected and no `nodeId` was passed; pass the Figma URL. |

## License

Apache-2.0, the license of this repository. See [LICENSE](../../LICENSE).
