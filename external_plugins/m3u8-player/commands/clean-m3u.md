---
description: Deduplicate, filter, sort, and export a clean M3U, JSON, or CSV playlist
---

Call `clean_m3u_playlist` on the `m3u8-player` MCP server on the user's `#EXTM3U` playlist text, removing duplicates and invalid URLs, applying any requested group filters or sorting, and returning the cleaned output.
