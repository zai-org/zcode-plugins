# M3U8 Player — 远程 MCP 与 Agent Skills 插件

**[M3U8 Player](https://m3u8-player.net/)** 是面向授权 HLS（`.m3u8`）视频流与 M3U 播放列表的在线播放器、下载/转 MP4 工具与播放列表管理器。

- **远程 MCP 端点**：`https://m3u8-player.net/mcp`（Streamable HTTP，**免费免登录、零 API Key**）
- **官网**：`https://m3u8-player.net`
- **联系支持**：`support@m3u8-player.net`

> 仅用于解析、诊断与清理用户自有或获得授权的 M3U8 / M3U 播放列表文本与元数据；不提供频道源、不代理或分发视频流。

## 4 个免费边缘工具

| 工具名 | 鉴权 | 功能说明 |
|---|---|---|
| `parse_hls_manifest` | 免登录 | 解析 `#EXTM3U` 文本或公网 `.m3u8` 链接（Master/Media 分类、多码率、分辨率、编码、音轨、总时长、分片数、加密方法与结构诊断） |
| `check_stream_url` | 免登录 | 检测授权流链接的 HTTP 状态码、延迟、跳转目标、`Content-Type` 与浏览器 CORS 可播性诊断 |
| `parse_m3u_playlist` | 免登录 | 将 `#EXTM3U` 频道列表解析为结构化数据，统计分组、重复 URL、无效链接并支持关键词过滤 |
| `clean_m3u_playlist` | 免登录 | 去重、过滤非法链接、按分组筛选排序，并导出干净的 `M3U`、`JSON` 或 `CSV` |

## 许可证

MIT
