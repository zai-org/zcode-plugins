# SupaBird

[中文](README_CN.md)

Find post ideas, write in your own voice, and schedule posts on X, LinkedIn, Threads, Bluesky, Instagram and TikTok from ZCode. [SupaBird](https://supabird.io) is a social media growth agent. This plugin connects ZCode to its hosted MCP server and adds the `supabird` skill, which shows you the text, networks and time and asks before it publishes or changes anything.

## Get started

1. Create a [SupaBird](https://supabird.io) account and connect your social accounts there. SupaBird is a paid service with a free trial.
2. Install and enable SupaBird in ZCode. Open the MCP settings for the plugin's `supabird` server and start the authorization when prompted.
3. Sign in to SupaBird in the browser, approve the access and return to ZCode.
4. In a new session, ask "What is in my posting queue this week?" or "Save this as a draft for X and LinkedIn: …".

If the authorization expires, reconnect in the MCP settings. Keep passwords and tokens out of prompts.

## Access and data

- Needs a tool-capable ZCode model, internet access and a SupaBird account with a Pro plan or trial. No API key and no local command-line tool.
- The remote HTTP MCP server at `https://api.supabird.io/mcp` receives what the agent sends to its tools: search requests, post texts, media links, times and network choices. Browser authorization uses SupaBird OAuth with the scope `mcp`.
- The tools read and change your own SupaBird account. Scheduling and cross-posting publish on your connected social accounts. Ideas, writing, searches and posts can use SupaBird credits.
- In ZCode Desktop, some tool results open as interactive cards, for example your scheduled posts, drafts and posting slots. They are served by the same server.
- The plugin has no hooks or scripts, runs no local commands and writes no project files.
- [Privacy](https://supabird.io/privacy), [terms](https://supabird.io/terms), [tool reference](https://github.com/Farid18baku/supabird-mcp). The files in this plugin are under the MIT license; the SupaBird service is not included.
