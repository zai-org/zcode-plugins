---
description: Check whether an authorized .m3u8 stream URL is reachable and diagnose browser CORS headers
---

Call `check_stream_url` on the `m3u8-player` MCP server with the user's authorized `.m3u8` URL, and report HTTP status, latency, redirect target, `#EXTM3U` signature, and whether `Access-Control-Allow-Origin` allows browser playback.
