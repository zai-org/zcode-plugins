# Simple Listen

[简体中文](README_CN.md)

Turn articles, notes, newsletters, and finished AI answers into private podcast episodes.

## Connect in ZCode

Install and enable the plugin in **Settings → Plugins**. Then open **Settings → MCP Servers** and choose **Open authorization** for the plugin. Sign in to Simple Listen in the browser and review the permissions before authorizing. Start a new session or run `/reload` to load the connection.

After connecting, ask to list your feeds. Choose a feed and confirm the text you want narrated before creating an episode. Check the episode status or listen in a compatible podcast app.

## Permissions and dependencies

The plugin connects over HTTPS to `https://simplelisten.com/mcp` using Streamable HTTP and browser OAuth. It requires a Simple Listen account and internet access, and uses the model configured in ZCode. It installs no local executable and registers no hooks. Interactive tool output depends on the client.

Creating an episode sends the requested content to Simple Listen for narration and uses your account’s narration allowance. Treat podcast feed URLs as private links.

[Product](https://simplelisten.com/) · [Setup and documentation](https://simplelisten.com/llms.txt)
