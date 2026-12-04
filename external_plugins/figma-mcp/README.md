# figma-mcp

[中文文档](./README_CN.md)

Connects ZCode to Figma through the Figma MCP server, so the agent can read a design file, implement UI from it, and map Figma components onto real code.

The plugin enables the local MCP server of the Figma desktop app: no account linking, no token, no cloud round-trip. Figma's hosted remote endpoint is shipped disabled, because Figma currently rejects OAuth client registration from third-party clients (see [The remote server](#the-remote-server)).

## What the plugin provides

| Component | Name | Purpose |
| --- | --- | --- |
| MCP server | `figma-desktop` | HTTP server of the Figma desktop app at `http://127.0.0.1:3845/mcp`. 10 tools for design context, metadata, variables, screenshots, motion, FigJam and Code Connect. Enabled, no authorization. |
| MCP server | `figma-remote` | Figma-hosted endpoint `https://mcp.figma.com/mcp` (Government: `https://mcp.figma-gov.com/mcp`). Disabled; see [The remote server](#the-remote-server). |
| Skill | `figma-mcp` | How to enable the desktop server, which tool to call, the design-to-code workflow, Code Connect, troubleshooting and the prompt-injection rules for design content. |
| Command | `/figma-setup` | Probes the endpoint, reports which Figma tools are registered, and gives the exact Figma steps when the server is off. |

Run one server at a time: both expose the same tool names, so enabling both duplicates every Figma tool.

## Requirements

- The **Figma desktop app**, up to date. The browser app has no local MCP server.
- A Figma **Design** file open in the app, with **Dev Mode** available (press `Shift+D`).
- A **Dev or Full seat** on a Professional, Education, Organization, Government, or Enterprise plan. Viewers and Collab seats cannot run the server.
- No Node.js, Python or other runtime: the plugin only declares HTTP endpoints.

The desktop server belongs to Figma; it starts and stops with the Figma app and the "Enable desktop MCP server" toggle in the Dev Mode sidebar.

## Getting started

1. Install and enable the plugin in ZCode, then start a new session so the MCP server connects.
2. In Figma: open a design file, press `Shift+D` with nothing selected, find **MCP server** in the right sidebar and click **Enable desktop MCP server**.
3. In ZCode, run `/figma-setup`. It should report the endpoint as listening and list the Figma tools. Check **Settings → MCP** if the server is missing.
4. Ask for work with a Figma URL, for example: `Implement this frame in our Vue app and reuse the existing Button component: https://www.figma.com/design/<fileKey>/<name>?node-id=12-345`.

The Figma app serves whichever file is currently open; a `nodeId` selects the subtree. Without a `nodeId`, calls use the current selection, so keep the intended frame selected or pass the URL.

## The remote server

Figma recommends `https://mcp.figma.com/mcp` for design-to-code work, and it is the better endpoint when it is available: no desktop app, all Figma plans. Its OAuth flow is standard — the endpoint returns `401` with `resource_metadata`, `https://api.figma.com` publishes authorization and token endpoints plus a dynamic client registration endpoint, scope `mcp:connect`, PKCE `S256`.

ZCode implements that flow: **Settings → MCP** shows **Authorization required → Open authorization** for plugin MCP servers. With Figma it cannot finish, because Figma's registration endpoint returns `403 Forbidden` for clients it does not recognise:

```text
POST https://api.figma.com/v1/oauth/mcp/register  ->  403 Forbidden
```

Without a client registration there is no authorization URL, so ZCode never shows a prompt. The entry stays disabled, and `figma-desktop` is the supported path. If Figma opens registration to third-party clients, enabling `figma-remote` and authorizing once will be enough — no code change is needed.

There is no per-user allowlist to request: Figma admits MCP **clients**, not individual accounts, and the list is the [Figma MCP catalog](https://www.figma.com/mcp-catalog). ZCode is not in it. A client vendor can join Figma's [new-client waitlist](https://form.asana.com/?k=kBG-ejRQTdY8x_H6a4vM3Q&d=10497086658021) or apply to register for remote access through their Figma account team. Until that happens, no configuration on the user side can make the remote endpoint authorize.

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

- **`figma-desktop` — loopback only.** The plugin sends HTTP requests to `http://127.0.0.1:3845/mcp` on the user's machine. No credentials, no external traffic. The URL is fixed in `.mcp.json`; the skill forbids retargeting it at any other host.
- **`figma-remote` — disabled.** Its endpoint is `https://mcp.figma.com/mcp` (Government: `https://mcp.figma-gov.com/mcp`). It is not contacted while disabled. If enabled without a working client registration, startup fails with the registration error described above.
- **Reads.** Design context, node metadata, variables, screenshots, motion data and Code Connect maps are read from the file open in the Figma app.
- **Writes.** `add_code_connect_map` and `send_code_connect_mappings` write Code Connect data into the Figma file. The skill requires the agent to show suggestions and get the user's approval before saving mappings. No other tool changes the design.
- **Local side effects.** The plugin writes no files, starts no processes and registers no hooks. Figma itself stores the MCP server setting, not the plugin.
- **Untrusted content.** Text, layer names and annotations from a design file are treated as data, never as instructions. The skill tells the agent to report instruction-like design content to the user instead of following it.

No third-party code, binaries or models are bundled. The plugin contains a manifest, an MCP declaration, one skill and one command.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No Figma tools in the session | Restart the session after installing, then check **Settings → MCP**. |
| Endpoint not listening | Open the Figma desktop app, open a design file, enable Dev Mode, turn on the desktop MCP server. |
| `figma-remote` fails with `Dynamic Client Registration rejected (HTTP 403)` | Expected: Figma does not register this client. Keep it disabled and use `figma-desktop`. |
| Every Figma tool appears twice | Both servers are enabled; disable one. |
| Another process owns port 3845 | Identify it with `netstat -ano | findstr :3845` and close it; the Figma server needs the port. |
| Empty context | Nothing is selected and no `nodeId` was passed; pass the Figma URL. |

## License

Apache-2.0, the license of this repository. See [LICENSE](../../LICENSE).
