# 素材上传、原图直传与链接导入

1. **优先复用库内素材**：先用 `list_person_profiles`、`list_video_library`、`list_materials` 查看已有 `ready` 素材。人物生成使用 `image.id` / `audio.id`，不得用人物档案 `id` 替代。
2. **本机图片优先原图直传**：调用 `prepare_image_upload(library_name="")` 获取 10 分钟有效的浏览器上传页链接，由用户在浏览器直传 ≤10 MiB 的 JPG/PNG 原图（不压缩画质、不手抄 Base64）。需要同步存入手机人物库时填入 1–64 字 `library_name`。
3. **公网 HTTPS 附件上传（`upload_material`）**：仅当有用户真实附件的公网 HTTPS 地址（图 ≤15 MiB、音 ≤20 MiB、视频 ≤200 MiB）或 ≤512 KiB 小文件 Base64 时使用。必须先取得 `material_consent=true`（音频另需 `voice_consent=true`），图片用途按实际选 `person` / `outfit` / `scene`，并传 8–64 位稳定 `idempotency_key`；重试沿用同一编号和参数，结果不确定先查库不换编号重传。
4. **抖音 / TikTok 分享链接导入**：先 `parse_video_link` 解析时长与大小（票据 120 秒有效）→ 用户核对并同意后再 `import_video_link`（稳定 `idempotency_key` + `material_consent=true`）→ 如需长期保存再调 `save_video_to_library`。
5. **人物库与视频库写入**：临时图片/视频入库分别用 `save_person_profile` / `save_video_to_library`，确认返回 `state="ready"` 后重查列表核对再通知用户刷新手机端查看；改名与替换素材前先查最新 `revision`。
6. **网页素材库兜底**：大文件或附件受限时调用 `get_website_entry(section="library")` 引导用户在官网上传命名保存，完成后回对话重新查询正式素材 ID。
