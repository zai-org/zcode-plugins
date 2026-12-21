# 自动剪辑与成片中心

用 `mangaflow capabilities` 查部署的全局功能和默认模型。用 `mangaflow film config` 列出成片模块，或指定模块读取公开参数、默认值、平台积分规则和入口命令。例如 `mangaflow film config auto-edit` 的结果在 `modules.autoEdit` 下。旧 API 缺少配置路由时，可用 `mangaflow film tools` 查询剪辑能力，对应字段位于 `autoEdit` 下。遇到网络或授权错误时，按原错误处理。

- `pricing.mode: "quote"` 按本次任务的素材和选项报价。用该模块返回的报价命令读取积分。
- `pricing.mode: "fixed"` 可从配置读取固定积分。提交仍按对应命令的要求提供报价或确认积分。发布物料直接确认配置积分。
- `pricing.mode: "actual_usage"` 使用平台公开费率，并从任务回执查询实际结算。AI 审片按这个模式确认。
- `pricing.mode: "none"` 表示配置所列的编辑操作不单独计费。另行生成、配音或导出前查看对应模块。

## 查看、等待和交付

```sh
mangaflow film overview
mangaflow film tasks list --data @filters.json
mangaflow film tasks show TASK
mangaflow film tasks preview TASK
mangaflow film tasks search --data @search.json
mangaflow film tasks wait TASK --timeout 1800
mangaflow film tasks download TASK --kind mp4 --output final.mp4
mangaflow film tasks download TASK --kind draft --output jianying.zip
mangaflow film open TASK
```

按 `{"projectId":"PROJECT","chapterId":"CHAPTER","page":1,"pageSize":10}` 过滤。画布成片使用运行项目 ID 和 `chapterId:"canvas:CANVAS"`。`preview` 读取处理中的素材预览。`search.json` 提供 `jobIds` 和 `keyword`，返回匹配的片段。`film tasks batches --data @project.json` 查看批次。交付时使用回执中的 `webUrl`。

## 自动剪辑

先读 `film config auto-edit` 的 `modules.autoEdit.inputModes`，按当前部署选择输入。`upload` 对应独立作品和本地素材，`canvas` 对应现有画布，`storyboards` 和 `preview` 对应工作流剧集素材。上传完成后仍需按该模式报价。

```sh
mangaflow film auto-edit cost --data @edit.json
mangaflow film auto-edit start --data @confirmed-edit.json --quote-id QUOTE --confirm-cost POINTS --idempotency-key REQUEST_KEY
```

工作流、画布和独立作品共用默认选项。省略 `options` 或其中的字段时，字幕默认开启，配乐和音效在声音服务可用时默认开启。需要关闭某项时，将 `options.subtitles`、`options.music` 或 `options.soundEffects` 中对应的字段设为 `false`。

用 `film config auto-edit` 的 `modules.autoEdit.defaults` 查看当前默认值。报价返回 `durationUs`、实际生效的 `parameterSummary.options`、`points`、`quoteId` 和 `expiresAt`。配乐或音效任一开启时按报价计入一笔声音处理费用。用工作流或独立作品素材时复用原输入。用画布素材时使用下文的报价回执 `request`。确认积分后，将适用的请求保存为 `confirmed-edit.json`，交给 `start` 并传入报价 ID、准确积分和稳定的幂等键。提交返回 `batchId` 和 `jobs[].jobId`，保留这些 ID 并逐项跟进。

工作流的 `edit.json` 可以只填写项目和剧集 ID。

```json
{"projectId":"PROJECT","episodes":[{"chapterId":"CHAPTER"}]}
```

用实际 ID 替换示例中的占位符。字幕开关控制初次生成。调整已生成的字幕或逐句对白时，见[成片编辑](film-editing.md)。用 `film voices list --data @scope.json` 查询角色和音色，`scope.json` 只传 `projectId` 或 `canvasId`。用 `film voices upload sample.wav --name 角色名 --data @scope.json` 注册 10–30 秒的参考音频。

云端按 `film tools` 返回的能力选择剪辑强度、质检项目和语音服务。项目模式可在每集传 `previewVersion` 指向已保存的粗剪。独立作品按 `film works create NAME`、`film works upload PROJECT clip.mp4`、`film works show PROJECT` 获取作品、剧集和素材 ID，提交相同的项目批次参数，再附加 `upload:{"script":"文稿","resourceIds":["RESOURCE"]}`。

### 把本地视频放入画布

```sh
mangaflow film auto-edit upload-canvas CANVAS clip.mp4 --place
```

命令返回原生视频的 `nodeId`、已保存的 `revision`、画布 `webUrl` 和零扣费回执。需要明确落点时传 `--position 320,180`。放置过同一已登记素材会返回已有节点，`created:false`。

画布自动剪辑可只传 `{"canvasId":"CANVAS"}` 报价。CLI 按网页的分镜顺序选择已就绪的视频，之后排列独立视频，返回实际 `request` 及 `skippedVideos`。即使画布仍有旧预览，输入已变化的视频也会被跳过。要指定素材或顺序，使用 `canvasItems:[{"nodeId":"NODE"}]`。显式选中的未就绪视频会在报价前提示具体节点。把报价回执顶层的 `request` 单独保存为 JSON，作为 `start` 的 `--data`。其中包含报价绑定的 `canvasRevision` 和实际选中的 `canvasItems`。`parameterSummary` 用来核对选项。画布版本变化后，重新报价并核对素材。使用默认剪辑选项时省略 `options`。

省略 `--place` 只登记资源。已有该画布的 `resourceId` 时，直接运行 `mangaflow film auto-edit attach-canvas CANVAS RESOURCE` 即可放入或读回节点。为避免基于旧画布新增节点可加 `--expected-revision N`。

从其他画布的素材库加入视频后，先用 `film auto-edit cost` 验证目标项目的输入。若返回 `CANVAS_SOURCE_UNVERIFIED`，取得用户授权使用的源文件后把它上传到目标画布。用新的 `nodeId` 与 `revision` 更新剪辑请求，再取报价。

### 整剧剪辑

在独立作品中通过 `film works upload --relative-path` 保留素材目录，或用 `film series archive-upload PROJECT FILE` 登记 ZIP。用 `film series media-check`、`filename-order` 或 `alignment` 处理素材与分集对应关系，按任务回执查询或重试。`selection-quote` 可估算当前选择。确认 `episodes` 后，把它作为 `series` 字段交给 `film auto-edit cost`，再用正式报价提交。用 `film series groups` 和 `film series download` 获取分组工程。

## 发布物料

`film materials` 用于发布素材包和项目物料单。角色、场景和道具图使用[项目资产命令](asset-model.md)。

先读 `mangaflow film materials config` 的 `points` 和输入限制。已有成片时，从任务回执取得真实项目和 `jobId`。例如把下列内容保存为 `materials.json`。

```json
{"requestId":"UUID","title":"发布物料","source":{"mode":"project","project":{"projectId":"PROJECT","jobId":"JOB"}}}
```

使用本地文件时，先运行 `mangaflow film materials upload clip.mp4`。把 `source` 换成 `{"mode":"local","script":"剧本","episodeCount":1,"videos":[{"id":"UPLOAD_ID","bytes":123}]}`，并用上传回执的实际 `id`、`bytes` 替换示例值。

```sh
mangaflow film materials start --data @materials.json --confirm-cost POINTS --idempotency-key KEY
mangaflow film materials show WORK
mangaflow film materials download WORK --output materials.zip
```

`start` 直接确认固定积分，返回的 `id` 用作 `WORK`。状态和扣费见 `show`，成功后下载。恢复同一次提交时复用原 `requestId`、数据和幂等键。

编辑项目物料单时，用 `mangaflow film materials resolve --data @project.json`，传顶层 `projectId`、`jobId`，按需附带 `batchId`。随后用返回的物料单 ID 查询 `sheet`、`episodes` 和 `items`。修改以当前物料单版本为准。物料单导出用 `export`、`export-status` 和 `export-download`。各命令的参数可用 `--help` 查看。

## 恢复和扣费

上传视频时，CLI 在文件传输完成后会输出带项目或画布 ID 和资源 ID 的恢复命令。独立作品还需等服务端检测并保存时长，收到含 `resourceId` 和 `durationUs` 的回执后可用于剪辑。大文件的登记可能超过旧版 CLI 默认等待的 30 秒。若最后的登记请求中断，运行原命令输出的 `film works upload-complete PROJECT RESOURCE` 或 `film auto-edit upload-canvas-complete CANVAS RESOURCE`，再读回该资源。登记可重复执行，无需重新传输文件。

拿到任务 ID 后，用 `film tasks show` 或 `film tasks wait` 恢复。等待超时继续查同一任务。若提交响应丢失，用同一环境、原请求、报价、确认积分和幂等键恢复。正在提交或报价过期而结果未知时，先查原批次或任务列表。确认没有形成任务后，再按返回的报价错误重新报价和确认。

任务回执显示 `canRetry` 时先执行 `film tasks retry-cost TASK` 再用 `film tasks retry TASK --quote-id QUOTE --confirm-cost POINTS`。云端可传相同的 `--data` 指定 `target` 为 `failed`、`mp4` 或 `draft`，可用时传 `musicRecovery:"loop"`。独立配乐版本使用 `film tasks remusic-cost TASK`、`film tasks remusic TASK --quote-id QUOTE --confirm-cost POINTS`，返回新任务。根据每个 job 的 `billing.chargedPoints`、`refundedPoints` 和 `netPoints` 汇总扣费与退款。旧回执可用 `points` 和 `billingStatus` 区分已扣、全额退回和未计费。排队、部分成功、等待确认和退款中的回执应保留其真实状态。
