# 五种创作模式与输入约束

每次线上执行前优先调用 `get_creation_options(mode=...)` 核对当前服务端规则：

| 模式 | `mode` | 源视频要求 | 核心必需素材 | 补充说明 |
| --- | --- | --- | --- | --- |
| **视频变身** | `video` | MP4，4–1200 秒 | `src_video_asset_id` + `face_asset_id`（`huanren=true`） | 可选 `mode=person/face`、换景（`huanjing` + `scene_asset_id`）、换装（`huanzhuang` + `outfit_asset_id`）与 ≤500 字 `prompt` |
| **卡点变身** | `kadian` | MP4，**≥8 秒**（上限 1200 秒） | `src_video_asset_id` + 单卡点前后图（至少 1 张）或 `stages`（2–6 段）+ `cuts` | 单卡点与多卡点互斥；多卡点 `cuts` 数量为段数-1、严格递增，第一段/相邻段/最后一段均 ≥4 秒；`null` 保留原片，至少 1 段有图 |
| **口播变身** | `koubo` | MP4，4–1200 秒 | `src_video_asset_id` + `face_asset_id` + `audio_asset_id` | 音频须明确声音使用授权，浏览器确认页需勾选声音授权 1.0 |
| **文本变身** | `text` | 无需源视频 | `face_asset_id` + `audio_asset_id` + `script`（1–1200 字） | 参考音频 ≤10 MiB、≤30 秒（MP3/WAV/M4A）；估算成片上限 300 秒 |
| **服装变身** | `fuzhuang` | MP4，4–1200 秒 | `src_video_asset_id` + `outfit_asset_id` | 自动置 `huanzhuang=true`；`huanren=false` 为纯换装，`huanren=true` 需另供 `face_asset_id`；可叠加换景 |

人物照片统一要求清晰正脸原图（JPG/PNG，短边 ≥ 512 像素，单人人脸）。
