# Kling AI (Global) for ZCode

Official Global ZCode plugin connecting ZCode to Kling AI's remote Streamable HTTP MCP server (`https://kling.ai/mcp/plugin`) with OAuth 2.1 Dynamic Client Registration and four creative workflow Skills (`kling-ai`, `kling-ai-generate-image`, `kling-ai-generate-video`, `kling-ai-generate-audio`).

## Highlights — Kling 4.5 Preview & Full Multimodal Suite

- **Kling 4.5 Preview (`kling-video-v4_5_preview`)** *(via live `who_am_i` discovery)*: Single-shot **3–45s** video generation, complex prompt support up to **16,000 tokens**, first/first+last frame guidance, and **480p draft → 1080p** upgrade (`draft_to_final_video`).
- **Image Generation & Editing**: `text_to_image`, `image_to_image`, reusable subject `element_*` workflows.
- **Video Generation & Motion**: `text_to_video`, `image_to_video`, `omni_ref_video`, `motion_control`, `draft_to_final_video`, plus `motion_library_list`.
- **Audio & Voice**: Speech/dialogue, SFX, music generation (`text_to_audio`, `audio_edit`), and voice assets discovered via `who_am_i`.
- **Dynamic Discovery**: Calls `who_am_i` and `query_membership_and_credits` before paid generation jobs.

## Authentication & Setup

1. Install and enable `kling-ai` in ZCode.
2. Complete the native OAuth 2.1 sign-in prompt when ZCode connects to `https://kling.ai/mcp/plugin` (`kling.ai` Global account).
3. Need a mainland China (`klingai.com`) account instead? Use the `kling-ai-cn` plugin.

Documentation: [https://kling.ai/app/mcp/guide](https://kling.ai/app/mcp/guide)

## Network, Permissions & Dependencies

- **Remote MCP Endpoint**: Sends authenticated MCP requests over HTTPS to `https://kling.ai/mcp/plugin` (`kling.ai`).
- **Authentication**: Uses ZCode's native OAuth 2.1 flow; no API keys, cookies, or secrets are stored in this plugin.
- **Local Scripts & Hooks**: None (pure declarative `.mcp.json` + Markdown Skills); writes no local workspace files.
- **License & Source**: MIT License; skills adapted from [`klingai-tech/claude-plugin`](https://github.com/klingai-tech/claude-plugin) for Kling AI (`https://kling.ai`).
