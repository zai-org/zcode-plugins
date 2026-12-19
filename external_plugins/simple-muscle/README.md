# Simple Muscle

[简体中文](README_CN.md)

Create strength-training plans and review workouts logged with Simple Muscle.

## Connect in ZCode

Install and enable the plugin in **Settings → Plugins**. Then open **Settings → MCP Servers** and choose **Open authorization** for the plugin. Sign in to Simple Muscle in the browser and review the permissions before authorizing. Start a new session or run `/reload` to load the connection.

After connecting, ask to see your existing plans or review your most recent logged workout. Describe your goals and equipment to create a plan, then review it before saving.

## Permissions and dependencies

The plugin connects over HTTPS to `https://api.simplemuscle.ai/mcp` using Streamable HTTP and browser OAuth. It requires a Simple Muscle account and internet access, and uses the model configured in ZCode. It installs no local executable and registers no hooks. Interactive tool output depends on the client.

With the relevant permissions, tools can save workout plans and change future workouts. Completed workout records are read-only. Viewing workouts logged on iPhone requires Sync.

[Product](https://simplemuscle.ai/) · [Setup and documentation](https://simplemuscle.ai/connect)
