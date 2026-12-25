# 云端对白换音色与重读

从 `mangaflow film dialogue segments DOC` 取得本次可用的 cue、词级定位和素材范围。用 `film dialogue history DOC --data '{}'` 读取当前服务的 enabled/rereadEnabled 与历史版本。可传 before 分页，或 taskIds 精确查询。复用同一份 @voice.json 报价与提交。

```sh
mangaflow film dialogue cost DOC --data @voice.json
mangaflow film dialogue start DOC --data @voice.json --quote-id QUOTE --confirm-cost POINTS --idempotency-key VOICE_KEY
mangaflow film dialogue wait DOC TASK
mangaflow film dialogue align DOC --data '{"taskId":"TASK","expectedRevision":3}'
mangaflow film dialogue apply DOC --data @version.json
```

**换音色**适合保持原表演节奏，更换声音身份。当前原生价格每个目标 1 积分。target.kind 可为 subtitle、speech、audio、video，使用 segments 返回的 id。批量选择将分别返回任务，逐项核对状态及扣费。reference 用系统/用户音色、已完成的参考音频上传，或来自本素材的其他片段。

```json
{"mode":"timbre","expectedRevision":3,"targets":[{"kind":"subtitle","id":"CUE"}],"reference":{"kind":"system","id":"12"},"referenceName":"所选音色"}
```

其他参考形状为 `{"kind":"user","id":"12"}`、`{"kind":"segment","segment":{"kind":"speech","id":"SEG"}}`、`{"kind":"upload","id":"MEDIA_VERSION_UUID","startUs":0,"endUs":5000000}`。参考 ID 从对应素材库或上传回执读取。

**重新朗读**适合纠正发音、替换台词或只重读选中的字词。单次一个 subtitle 或 speech 目标，按其原声重读，当前每次 0.1 积分。文字 1–500 字，区间使用微秒。以下为手动选择准确区间；词级选择应从 segments 保留 contextHash 和 selectionContext（每项 startUs/endUs/hash），已有版本重试可传 retryAssetId。

```json
{"mode":"reread","expectedRevision":3,"targets":[{"kind":"subtitle","id":"CUE","startUs":500000,"endUs":2000000,"text":"我们出发吧。","manualRange":true}]}
```

wait 返回已生成的媒体和账单，billing 包含 chargedPoints、refundedPoints、netPoints。任务完成后，从 `film edit state DOC` 获取当前 revision，把 taskId 和 expectedRevision 传给 align。已选好版本时可加 assetId，仅查看该方案。

align 预检当前时间线，列出与网页相同的已渲染方案，包括原长（exact）、借用停顿（pause）或微加速（speed）。每项返回 durationUs、requestedDurationUs、borrowedUs、rate 和试听地址 previewUrl，有对应原声时也返回 beforeUrl。检查 canApply 和失败原因，试听可用方案并结合画面核对开口和接点。align 不生成音频、扣积分或写入工程。

将选中方案的 applyData 保存为 version.json。需要同步字幕时，在同一份 JSON 加入 subtitleChanges。存在多个方案或需要借用停顿、加速时，apply 必须传明确的 assetId。

```json
{"taskId":"TASK","assetId":"CHOSEN_ASSET","expectedRevision":3,"subtitleChanges":[{"cueId":"CUE","beforeText":"我们粗发吧。","afterText":"我们出发吧。"}]}
```

`film dialogue apply DOC --data @version.json` 将音频和指定字幕写入同一版本。局部重读需要调整字幕时传精确 beforeText 和完整 afterText。保持字幕时可省略 subtitleChanges。工程版本变化后，读取新 revision 并重新运行 align。选错声音后用 `film dialogue restore DOC --data @version.json`，传 taskId、assetId 和最新 expectedRevision；清理历史版本用 `film dialogue delete DOC --data '{"taskId":"TASK","expectedRevision":5}'`。恢复或删除已生成的版本不会再次触发生成。若历史结果标记 requiredSource，先用 edit prepare/restore-source 切回对应素材并刷新 revision。实际扣费以当前 cost 和终态账单为准。

CLI 或服务端尚未提供 align 时，在网页端对白版本面板选择结果、对齐并试听，再应用。

使用自有参考音色时先运行 `mangaflow film edit upload-audio DOC voice.wav --kind voice --purpose dialogue_reference`。将完成回执中的 asset.mediaVersionId 填入 reference.id。导入配乐、对白或音效使用 `--purpose track_import --kind music|voice|fx`，再以返回 asset.mediaVersionId 创建 add-audio 音轨。原生校验文件格式、时长和大小，支持 WAV、MP3、M4A、AAC、FLAC、OGG。
