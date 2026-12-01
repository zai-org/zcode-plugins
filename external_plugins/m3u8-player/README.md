# M3U8 Player — Remote MCP Server & Agent Skills

**[M3U8 Player](https://m3u8-player.net/)** provides a browser **[online HLS player](https://m3u8-player.net/hls-player/)**, **[M3U8 downloader](https://m3u8-player.net/m3u8downloader/)**, and **[IPTV playlist manager](https://m3u8-player.net/iptv-playlist-manager/)** for authorized HLS (`.m3u8`) streams and M3U playlists.

This repository packages M3U8 Player's **free, zero-auth, stateless Remote MCP server** (`https://m3u8-player.net/mcp`) and Agent Skills for Claude Code, Cursor, Windsurf, ZCode, DeepSeek Harness, and MCP-compatible agents.

- **Remote Streamable HTTP MCP**: `https://m3u8-player.net/mcp` (no API key or login required)
- **Live Directory**: `https://m3u8-player.net/llms.txt`
- **Support**: `support@m3u8-player.net`

> **Authorized media only**: M3U8 Player inspects and cleans manifests and playlists you own or are authorized to use. It does not host, proxy, sell, or redistribute television channels or copyrighted video streams.

## 4 Stateless Edge Tools (`https://m3u8-player.net/mcp`)

| Tool | Auth | Purpose |
|------|------|---------|
| `parse_hls_manifest` | None | Parse raw `#EXTM3U` text or an authorized HTTP/HTTPS `.m3u8` URL into variants, bitrates, codecs, audio/subtitle tracks, duration, segment count, encryption keys, and HLS diagnostics |
| `check_stream_url` | None | Check reachability, HTTP status, latency, redirects, `Content-Type`, `#EXTM3U` signature, and browser `Access-Control-Allow-Origin` CORS playability |
| `parse_m3u_playlist` | None | Parse `#EXTM3U` playlist text into structured channels with group stats, duplicate URL counts, invalid URL checks, and keyword/group filters |
| `clean_m3u_playlist` | None | Deduplicate, drop invalid URLs, filter by group, sort, and export clean `M3U`, `JSON`, or `CSV` playlist text |

## Quick Install

### Claude Code / Cursor / Windsurf / ZCode (`mcpServers`)

```json
{
  "mcpServers": {
    "m3u8-player": {
      "type": "http",
      "url": "https://m3u8-player.net/mcp"
    }
  }
}
```

### Agent Skills (`skills.sh`)

```bash
npx skills add m3u8playernet/m3u8-player-mcp
```

### DeepSeek Harness

Configured via `package.json` (`dsh.bundle.patch`) and `cordis.patch.yml` using `@deepseek-ai/dsh-mcp-client`.

### Claude Code Marketplace

```bash
claude plugin marketplace add m3u8playernet/m3u8-player-mcp
```

## License

MIT
