# 图片、视频和音频上传

所有上传都要求 mcp:read + mcp:upload，不要求 mcp:create，也不创建付费任务。首次上传被拒绝时按 [连接与权限](oauth.md) 处理。

## 怎么取得素材

按实际能力从上到下选择，不要假定用户的附件一定可读：

0. **能执行本机命令时（ZCode），用户上传的本地文件一律走上传链接（首选）**：先调用 create_upload_link(mediaType=image|video|audio，元素替换原片加 purpose=swap-source) 取得一次性 uploadUrl，再用本机命令提交**原文件**：`curl -sS -F "file=@<附件的本地路径>;type=<文件MIME类型>" "<uploadUrl>"`，命令返回的 JSON 就是上传结果 {url,...}。链接 10 分钟内有效，过期就重新调用 create_upload_link。**不要压缩图片、不要把文件转成 Base64 再手抄进参数**：模型转写长 Base64 会出错，压缩会让成片画质变差。
1. **对话附件或用户提供的地址是 HTTPS 地址（首选）**：图片用 upload_images(purpose=product, urls, idempotencyKey)，由服务端抓取，一次最多 9 张，附件不需要转成 Base64；视频、音频用 upload_media(mediaType, fileName, mimeType, url)。元素替换的原视频必须额外传 purpose=swap-source（仅视频）。
2. **取不到 HTTPS 地址，但能读取附件的真实内容**：图片用 upload_image(fileName, mimeType, imageBase64)，不超过 10MiB，不带 data: 前缀；视频、音频用 upload_media(mediaType, fileName, mimeType, mediaBase64)，同样不超过 10MiB（元素替换原片同样传 purpose=swap-source）。
3. **两者都做不到**：明确告诉用户无法读取该附件，请用户提供公开 HTTPS 地址，或到 Aifroi 网站上传后提供实际可读的地址，再按第 1 条导入。

不得编造 Base64，不得把本地路径、file:// 或平台内部附件 ID 当作网络地址，不要求用户使用第三方图床。

## 上传规则

- 通过 url 导入或受管 OAuth multipart（POST /mcp/media）上传时，元素替换原片（purpose=swap-source，仅视频）不超过 200MiB，全能参考视频不超过 100MiB，音频不超过 15MiB，服务端会校验真实类型与元数据。
- 通过 MCP Base64 传内容时，单文件不超过 10MiB。
- 只使用服务返回的 url 继续后续步骤。网站上传的地址必须先经 upload_media 或 upload_images 导入，才能作为当前账号的素材回执；元素替换原片必须经 upload_media(purpose=swap-source) 登记。
- 商品图上传回执是后续创作可用的图片地址。用户要求「上传到素材库」时，按实际回执说明已上传的商品图和用途。场景或人物条目须由用户明确指定相应用途。
- upload_image 只返回 {url}，不创建场景、人物或视频。场景和人物按 [素材](assets.md) 的规则处理。
- upload_image 和 upload_media 没有幂等键。收到 url 就保存复用；超时不无限重传。
- upload_media 返回 url、mediaType 以及可得的 durationSeconds、width、height、fileSize。视频创建还需账号本身具备相应业务能力，这与授权范围并存。

文件超过上述上限时说明限制，让用户压缩后重试，不提取 Token，也不自行拼接其他上传请求。
