# SimplePost

[简体中文](README_CN.md)

Preview, draft, schedule, and publish social posts to connected accounts.

## Connect in ZCode

Install and enable the plugin in **Settings → Plugins**. Then open **Settings → MCP Servers** and choose **Open authorization** for the plugin. Sign in to SimplePost in the browser and review the permissions before authorizing. Start a new session or run `/reload` to load the connection.

After connecting, ask to list connected social accounts and show the publishing calendar. Ask for a preview before saving a draft, scheduling, or publishing.

## Permissions and dependencies

The plugin connects over HTTPS to `https://app.simplepost.social/mcp` using Streamable HTTP and browser OAuth. It requires a SimplePost account and internet access, and uses the model configured in ZCode. It installs no local executable and registers no hooks. Interactive tool output depends on the client.

With the relevant permissions, tools can save drafts, schedule posts, or publish them to external social networks.

[Product](https://simplepost.social/) · [Setup and documentation](https://docs.simplepost.social/mcp)
