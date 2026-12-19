# Simple Photo Gallery

[简体中文](README_CN.md)

Organize photos and videos into draft galleries, then choose who can view them.

## Connect in ZCode

Install and enable the plugin in **Settings → Plugins**. Then open **Settings → MCP Servers** and choose **Open authorization** for the plugin. Sign in to Simple Photo Gallery in the browser and review the permissions before authorizing. Start a new session or run `/reload` to load the connection.

After connecting, ask to list your galleries. Choose a draft and ask for a proposed grouping or cover, then review it before applying changes or sharing.

## Permissions and dependencies

The plugin connects over HTTPS to `https://app.simple.photo/api/mcp` using Streamable HTTP and browser OAuth. It requires a Simple Photo Gallery account and internet access, and uses the model configured in ZCode. It installs no local executable and registers no hooks. Interactive tool output depends on the client.

Permissions determine whether tools can read the photo library, edit drafts, publish galleries, change viewer access, or delete assets. Grant only the permissions you need.

[Product](https://simple.photo/) · [Setup and documentation](https://simple.photo/connect-ai/)
