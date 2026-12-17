# 云端镜头抽卡、试听与应用

先 `mangaflow film edit show DOC` 读取 document.revision、视频 clipId、source 的 mediaVersionId 与素材 preparation。原始工程的镜头需要已准备的素材权限。查看 `mangaflow film candidates context DOC --data '{"clipId":"CLIP"}'`，据返回的信息识别可重放能力、模型、原始参数、参考物与镜头谱系。预览和修改已生成候选免费。

| 命令（前缀 mangaflow film candidates） | 场景和入参 |
| --- | --- |
| context DOC | 用 clipId 读取镜头重生成上下文 |
| list DOC | 按 shotLineageId 列出该镜头的候选；下一页传 cursor |
| tasks DOC | 最近 100 个已提交的生成任务，含进度、积分和可用素材 |
| cost-original DOC | 用 clipId、expectedRevision、baseMediaVersionId 按原拍摄参数重抽。原包指定时也可传 snapshotId、sourceTaskId |
| cost DOC | 改提示词、构图或时长。传 clipId、expectedRevision、baseMediaVersionId、prompt、modelId、resolution、ratio、duration。模型或画面比例从 context 返回值选择 |
| start DOC | 带命令行 --quote-id 与 --confirm-cost。可复用报价时的原参数，或只传这两个选项；模型按实际参数计费，复用同一个 --idempotency-key 解决传输重试 |
| wait DOC TASK | 等待成功、失败或取消。查看 task.progress/phase、candidate.url 和 billing 内实际扣费/退款/净额 |
| preview DOC | 传 taskId、expectedRevision、baseMediaVersionId、operation=apply/restore，可加 targetClipId。拿到预览后再决定是否写入 |
| apply DOC、restore DOC | 传 taskId、expectedRevision、baseMediaVersionId。按镜头谱系保存的候选还需传时间线目标片段的 targetClipId。可传 audioMode=original/candidate、durationMode=keep/full、candidateInUs、candidateOutUs |
| discard DOC、cancel DOC | 传 taskId 丢弃不需要的候选或请求取消进行中的生成。提交后查看实际退款与终态 |

```sh
mangaflow film candidates cost DOC --data @candidate.json
mangaflow film candidates start DOC --data @candidate.json --quote-id SIGNED_QUOTE --confirm-cost POINTS --idempotency-key SHOT_KEY
mangaflow film candidates wait DOC TASK
mangaflow film candidates apply DOC --data @apply.json
```

candidate.json 的基础结构如下。根据 context 的值替换示例模型和比例。参考素材 referenceItems 中每项需 id、url、name、mediaType，可传原生绑定来源字段和首尾帧 slot。H3 还可传 draftH3Bindings。可传 context.replay.fingerprint 作为 replayFingerprint 来校验原始生成配置。省略时，CLI 的服务端只在 expectedRevision 和 baseMediaVersionId 都匹配时采用当前配置。报价失效或版本已变时重新取 context 并报价。

```json
{"clipId":"CLIP","expectedRevision":3,"baseMediaVersionId":"MEDIA","prompt":"将镜头缓慢拉近，人物视线保持向左","modelId":12,"resolution":"720p","ratio":"16:9","duration":5}
```

apply.json 示例 `{"taskId":"TASK","targetClipId":"CLIP","expectedRevision":3,"baseMediaVersionId":"MEDIA","audioMode":"original","durationMode":"keep"}`。在 `film edit show DOC` 中读取目标片段的 ID 和 source.mediaVersionId。应用按网页的保存流程提交到云端。网络中断时可用原参数和同一个 `--idempotency-key` 重试。指定目标片段时，成功回执另含 `requestId`，可用 `film review receipt DOC REQUEST` 查询对应保存版本。列表的缩略图和媒体预览可能过期，重新读取任务可获取有效签名。

自有镜头可用 `mangaflow film candidates upload DOC take.mp4 --clip CLIP` 上传至该镜头的候选列表。支持 256 MB 以内的 MP4。上传与媒体验证完成后返回可选候选，与重新生成采用相同的选择和应用流程。

上传或导入的镜头可能缺少原始生成参数。先看 `context` 返回的 `replay.canEdit` 和 `unavailableReason`。需要替换时，可上传已有候选；需要按原参数重抽时，应前往有生成记录的源镜头。

报价自动按 expectedRevision 创建或复用同一原生 generation 快照；也可以传已验证的 snapshotId。提交按签名报价引用之前冻结的镜头与素材，成功前再次检验版本和价格。
