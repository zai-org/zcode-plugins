# 云端成片编辑

从自动剪辑产物进入原生编辑器。使用服务端返回的 `webUrl` 交付可打开的工程。所有时间轴时间使用整数微秒。示例中的 JOB、ART、DOC、CLIP、TASK 等替换为当前工作区回执中的真实 ID。自动剪辑起始参数与自动字幕开关见 [自动剪辑与成片中心](film-center.md)。

## 找到、准备和保存工程

```sh
mangaflow film tasks show JOB
mangaflow film edit find JOB ART
mangaflow film edit import JOB ART
mangaflow film edit show DOC
mangaflow film edit state DOC
```

从 `film tasks show JOB` 的回执复制 MP4 产物的完整 `artifactId` 作为 ART。find 返回已有 session；当 `session` 为 null 时，用 import 获取 document、素材和 revision。同一产物重复导入返回原工程。导入返回 `ARTIFACT_NOT_FOUND` 时核对任务与 MP4 产物 ID，返回 `ARTIFACT_EXPIRED` 时该产物已过期。更正参数后使用新的幂等键。

show 提供当前剪辑、素材、媒体版本和 preparation。多轨编辑需要原始素材时，执行 `film edit prepare DOC --data '{"expectedRevision":3}'`，随后读取 show 直到 preparation.status 完成；以新 revision 编辑。撤销准备使用 `cancel-source`，传 taskId；切回扁平成片用 `restore-source`，传 expectedRevision；切换已有素材版本用 prepare 传 retainedSourceTaskId。

单次写入自动获取并释放原生编辑租约，多步连续创作可执行 `film edit lease acquire DOC --data '{}'`，将包含 leaseId、editorSessionId、fencingToken 的回执保存为 lease.json。在编辑命令传 `--lease @lease.json`，按照回执 renewAfterMs 执行 `film edit lease renew DOC --data @lease.json`，完毕后 `film edit lease release DOC --data @lease.json`。show、state、候选上下文、候选列表和任务状态可在其他人编辑时读取。镜头报价会保存报价及生成快照，候选预览会登记可应用的草稿，两者都需要编辑租约。

遇到 `FILM_EDITOR_COLLABORATION` 时读取 `details.reason`。如果是 `LEASE_HELD`，`details.holder` 显示占用者，`details.recoverWith` 提供查看占用和最新版本的命令。请让占用者在网页保存并选择「结束编辑」，或由持有租约的 CLI 释放租约。确认 `holder` 为空后读取最新工程，核对待改内容和 revision。若是 `LEASE_EXPIRED` 或 `STALE_FENCE`，重新获取租约，单次写入也可省略已失效的 `--lease`。收到上述明确拒绝后用新的幂等键重试。网络中断导致结果未明时，使用原幂等键和原参数重试同一操作。

## 修改时间轴与字幕

```sh
mangaflow film edit apply DOC --data @change.json --idempotency-key EDIT_KEY
mangaflow film edit history DOC
mangaflow film edit receipt DOC REQUEST_ID
```

change.json 示例将字幕改为 0.5–2 秒，并与同一位置的视频片段建立关联。

```json
{"expectedRevision":3,"command":{"type":"upsert-subtitle","cue":{"id":"cue-1","startUs":500000,"endUs":2000000,"text":"我们出发吧。","linkedVideoClipId":"CLIP"}}}
```

一次修改多个片段使用 batch。apply 调用与网页相同的编辑命令，保存回执提供 requestId、revision 和 changed。history 显示当前账号最近至多 100 条原生保存回执；可按 requestId 查询单次写入。已有完整文档的程序可用 `film edit save DOC --data @save.json` 提交 expectedRevision、document。制作任务用 `film edit snapshot DOC --data '{"expectedRevision":4,"purpose":"review"}'` 冻结当前版本，purpose 可选 review、generation、export。

| 编辑意图 | 原生 command.type | 参数 |
| --- | --- | --- |
| 切开、复制、排序、删除视频 | split-video、duplicate-video、move-video、delete-video | clipId；切开用 atUs，移位用 toIndex 和可选 moveLinkedClips，删除可传 deleteLinkedAudio |
| 素材入出点或插入镜头 | trim-video、insert-video、add-source | clipId/inUs/outUs，或原生 clip 与可选 afterClipId，或 source 与 clip |
| 替换镜头版本、改提示词 | replace-source、set-prompt | sourceId/baseMediaVersionId/mediaVersionId/durationUs，或 sourceId/prompt |
| 调整原声 | set-source-audio、unlink-video-audio | clipId/enabled/gain，或 clipId |
| 添加、切开、移位、裁切、删除音频 | add-audio、split-audio、move-audio、trim-audio、delete-audio | 原生 clip；其余用 clipId 和对应 atUs、startUs/trackIndex、startUs/inUs/outUs |
| 音量、静音、关联、淡入淡出 | set-audio-gain、set-audio-muted、set-audio-link、set-audio-fades | clipId 和 gain、muted、可选 videoClipId 或 fadeInUs/fadeOutUs |
| 整轨混音、替换音源 | set-track-gain、set-track-muted、replace-audio-source | kind 为 voice/music/fx 与 gain 或 muted；换源用 clipId/mediaVersionId/inUs/outUs |
| 自动字幕及校字 | upsert-subtitle、delete-subtitle、edit-subtitles | 创建自动剪辑时传 options.subtitles；编辑已有字幕用 cue、cueId 或 upserts/deleteIds。自动分行由服务按画面尺寸计算 |
| 批量剪切粘贴 | batch、delete-clips、paste-clips | commands 列表、targets 和可选 deleteLinkedAudio、或本工程的 clipboard 和 atUs |
| 工程画幅帧率 | set-settings | settings 可传原生 width、height、fps、audioSampleRate、fit、background；沿用 show 返回的结构 |
| 应用声音版本 | set-dialogue-patch | 使用 [对白操作](film-dialogue.md) 从任务返回的版本应用或恢复，自动校验音源 |

## 局部重做和导出

- 对同一个镜头比较新候选或按原参数重抽，见 [镜头候选](film-candidates.md)。
- 给一段换音色、重新朗读部分台词或恢复原声，见 [对白操作](film-dialogue.md)。
- 需要审片、逐条修复或协作时见 [审片与分享](film-review.md)。

```sh
mangaflow film edit export cost DOC --data @export.json
mangaflow film edit export start DOC --data @export.json --quote-id QUOTE --confirm-cost 0 --idempotency-key EXPORT_KEY
mangaflow film edit export status DOC EXPORT_ID
mangaflow film edit export download DOC EXPORT_ID --out finished.mp4
```

export.json 写入 `{"expectedRevision":4,"format":"mp4","shortEdge":1080}`。支持 mp4/mov，短边 720、1080 或 2160。原生文档再次导出当前为 0 积分，引用服务端报价。status 提供 progress、status、errorMessage 和完成后的限时地址。list 显示最近 20 条。cancel/retry 传 `--data '{"exportId":"EXPORT_ID"}'`。download 返回本地文件、字节数及 SHA-256。编辑、读取、准备素材和保存文档本身不扣积分，抽卡与声音生成单独报价。
