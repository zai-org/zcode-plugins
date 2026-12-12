---
description: Parse an HLS .m3u8 manifest (raw text or authorized URL) for bitrates, codecs, duration, encryption, and diagnostics
---

Call `parse_hls_manifest` on the `m3u8-player` MCP server with the user's manifest text or authorized `.m3u8` URL, then summarize the playlist type (Master vs Media, VOD vs LIVE), variants or segment/duration stats, encryption status, and any playback diagnostics.
