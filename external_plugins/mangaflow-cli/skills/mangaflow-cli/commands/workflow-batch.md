# 工作流一键生成

用户要求从分集剧本一键生成、继续制作已有剧集或补齐资产图时，在原工作流项目提交一个批次。在 `mangaflow capabilities` 中核对整集功能 `features.workflowBatch` 或单集资产功能 `features.workflowAssetBatch`。旧版本缺少 CLI 路由且原生功能已启用时，指向工作流页面的「一键生成」。若返回 `NATIVE_DISABLED`，告知用户当前环境的整集批次尚未启用。

## 先区分新建和接着做

| 请求 | 第一步 |
| --- | --- |
| 接着做、恢复中断、找上次结果 | 有 `runId` 就用 `workflow show`。只有项目 ID 时，先用 `workflow runs` 找到原批次，避免重复新建 |
| 新建，剧集已经保存 | 用 `workflow targets` 查真实 `chapterId` 和占用状态 |
| 上传一份已按集、章、话写好标题的完整剧本 | 用 `workflow script-parse` 按标题预览，再批量建集 |
| 已拆好的单集剧本 | 用 `episode create --mode manual` 保存正文 |
| 单集补缺失资产图 | 查 `workflow config --asset-only`，询价、提交都带 `--asset-only` |

在同一 API、账号、工作区和项目下操作。下文示例假定已绑定项目，尖括号代表需要替换的参数，幂等键使用每次操作独立的 UUID。已有批次时先看状态，`targets` 中没有占用记录也可能存在已暂停的批次。

当 `features.workflowRunHistory` 为真时，可以按更新时间核对本人在剧情演绎项目中的批次。列表按创建顺序从新到旧，使用 `--cursor` 传回 `nextCursor` 获取下一页。多条相似记录时，用 `show` 核对选集、阶段和配置。

```sh
mangaflow workflow runs --project-id <projectId>
mangaflow workflow runs --project-id <projectId> --status paused
mangaflow workflow show <runId> --project-id <projectId>
```

## 整份剧本按标题拆集

检查 `features.workflowScriptImport`。未启用时可在网页「批量创建剧集」处理。按标题拆集只保存已有正文。需要改编大纲或创作分集剧本时，先按小说改编流程处理。已有目标剧集时跳过本节。

支持 TXT、MD、DOCX，或用 `--script-file -` 从标准输入读取 UTF-8 文本。剧本文件及提取后的正文各有 20 MB 上限。可用“第1集 雨夜”“第2集 重逢”这样的独立标题。解析会保存预览，不创建剧集，不启动付费分析。

```sh
mangaflow workflow script-parse --script-file story.docx
mangaflow workflow script-episodes <importId>
mangaflow workflow script-content <importId> --episode-key <episodeKey>
```

核对 `total`、`diagnostics`、`gaps`、分集标题和字数。预览可按 `nextCursor` 翻页，仅需核对正文时使用 `script-content`。以 `canCreate` 判断能否建集，缺集提示和正文长度提醒按服务端原规则处理。用户要批量建集且分集列表正确后，使用同一次拆集的 `importId` 和 `manifestHash` 保存全稿。

```sh
mangaflow workflow script-create <importId> --manifest-hash <manifestHash>
mangaflow workflow script-status <importId>
```

`creating` 表示仍在保存。只把 `items[].status` 为 `created` 的 `chapterId` 用于后续选集。首次请求响应丢失时，先查进度，使用原命令和原幂等键重放。确认 `partial_failed` 后，用同一导入 ID、原哈希和新幂等键再次创建，只补失败项。建集完成后另行询价，保留原项目和剧集。

## 已拆好的单集剧本

已有目标剧集时直接选集。用户提供了分集剧本，且希望批次从解析开始时，先核对 `features.episodeScriptDraft`。旧 API 缺少该能力时，去网页剧集编辑器保存正文，暂不解析。

绑定项目后，每集用下列命令保存一次。正文也可用 `--script` 直接传入。单集长度上限见 `workflow config` 的 `maxEpisodeChars`。

```sh
mangaflow episode create --mode manual --name "第1集" --script-file ep1.txt
```

保存正文不扣积分。核对返回的 `contentUrl` 非空、`inferenceStatus` 为 0，再将 `chapterId` 加入计划。若正文缺失，保留剧集 ID 并停止提交，避免重复创建。

省略正文会创建空白手动剧集。使用 `--mode ai` 会单独启动付费解析，后续批次会复用已完成的结果。

## 选剧集并询价

在当前工作区绑定项目，或给每条命令传 `--project-id <projectId>`。整集批次使用 `mangaflow workflow config` 和 `mangaflow workflow targets`，按 `nextCursor` 翻页，用真实的 `chapterId` 选集。目标已占用时，按返回的 `activeRunId` 或错误详情中的 `runId` 查看原批次。

用 `mangaflow project config <projectId>` 查项目设置，用 `workflow config` 核对批次支持的模型、比例、分辨率和时长。需要参考积分时，按模型类型和 ID 匹配 `mangaflow model list --project-id <projectId>` 的 `pricing`。图片参考价对应默认规格，视频按时长分档。空对象表示缺少参考价。具体费用以批次报价和实际派发为准。

```sh
mangaflow workflow config --project-id <projectId>
mangaflow workflow targets --project-id <projectId>
mangaflow model list --project-id <projectId>
```

### 核对网页生成配置

当 `features.workflowDialogDraft` 为真时，`workflow config` 的 `dialogDraft` 显示当前用户在本项目「一键生成」弹窗同步的图片和视频参数。`defaults` 仍显示原默认值。优先看 `dialogDraftStatus`。为 `available` 时，可用 `dialogDraftRevision` 和 `dialogDraftUpdatedAt` 核对同步版本和时间。`missing` 表示尚无记录，`unavailable` 表示本次未读到草稿，`not_needed` 表示本次报价无需读取，不能只凭 `null` 判断。旧浏览器里已有的设置可在原浏览器重新打开新建批次弹窗后补同步，不会覆盖服务端已有的设置。若与网页显示不同，先在网页调整相应参数并再次查询，或在 CLI 明确传参。

新建整集批次使用 CLI 显式参数优先，其次是已同步的弹窗参数，缺失的字段按网页新建弹窗规则选择。图片优先选择同时支持基础图和变体的 Sunburst，视频优先选择 H3，支持 720P 时优先选 720P。优先模型不可用时查项目设置和可用目录。切换模型时不会套用旧模型的规格。请核对 `workflow cost` 的 `config` 与 `parameterSummary.fieldSources`，其中 `explicit` 表示手动传入，`dialogDraft` 表示网页设置，`default` 表示默认值。按报价 ID 提交时沿用该次报价。选集和执行阶段仍由计划决定。单集补资产、已有批次继续和重试不继承新建弹窗配置。

新建整集时，网页草稿中的模型下架或规格不再可用，报价会标明 `model_unavailable` 或 `unsupported_resolution`。修改分辨率后，只自动调整从网页继承的不兼容比例。视频优先使用项目比例，图片分别使用人物、场景、道具的默认比例，均不可用时取第一个可用比例。报价的 `parameterSummary.adjustments` 会列出调整字段、原值、新值和原因，`unsupported_ratio` 表示原比例不兼容，`model_changed` 表示更换模型后改用新规格。显式指定的比例保持原值。遇到 `WORKFLOW_BATCH_PARAMETER_UNSUPPORTED` 时检查返回的 `availableRatios` 并重新询价。

网页离线保存后，重新联网或再次打开弹窗会尝试补同步。如果另一台设备已经更新服务端配置，旧草稿不会覆盖新版本。提交前请以 CLI 查到的实际报价为准。

### 制定生成计划

- **整集或多集**。剧情演绎项目支持多参生视频。一份计划中的 `chapterIds` 对应一个批次。`executeThrough` 依次为 1 解析剧本并提取资产、2 生成资产、3 自动分镜、4 生成分镜视频。默认执行到 3。用户指定生成视频时传 4。只要求成片剪辑时使用成片中心。
- **补资产图**。用 `mangaflow workflow config --asset-only` 读取适用配置，使用一个已有剧集 ID，在询价和提交时均传 `--asset-only`。省略 `assetTargets` 时筛选该集符合条件的资产。限定目标时用 `"assetTargets":[{"type":"character","uuid":"实际资产ID"}]`，类型支持 `character`、`scene`、`prop`。报价涵盖所需主体与变体。收到 `nothingToGenerate: true` 即可交付。
- 可用 `images.txt2imgModelId`、`images.img2imgModelId`、`images.aspectRatios`（character、scene、prop）、`images.resolution`、`video.modelId`、`video.aspectRatio`、`video.resolution` 和 `video.durationSeconds` 覆盖默认配置和已同步的设置，模型 ID 以字符串传入。省略时读取报价中的有效配置。

将三集做到视频的计划如下，使用时替换为实际剧集 ID 并保存为 UTF-8 的 `plan.json`。

```json
{"chapterIds":["chapter-A","chapter-B","chapter-C"],"executeThrough":4}
```

```sh
mangaflow workflow cost --data @plan.json
```

对刚保存且尚未解析的剧集，检查报价中对应的 `targets[].reuse` 为 `false`。

## 确认和提交

向用户展示剧集、阶段、模型、`estimatedTotalPoints`（所选范围的预估）及 `confirmPoints`（创建本批次需要确认的积分）。即使启动确认积分为 0，后续生成仍可能按派发计费。实际总消耗可能超过预估。取得对上述范围和计费方式的确认后，用原 `quoteId` 和精确的 `confirmPoints` 提交。`workflow run` 的 `--quote-id` 与 `--data` 互斥。报价已包含执行计划，按报价提交时省略 `--data`。交互终端也可用 `mangaflow workflow run --data @plan.json` 在同一命令中查看并确认报价。

```sh
mangaflow workflow run --quote-id <quoteId> --confirm-cost <confirmPoints> --idempotency-key <requestKey>
mangaflow workflow show <runId>
mangaflow workflow wait <runId>
mangaflow workflow tasks <runId> --status issues
```

`run`、`continue` 和 `retry` 都支持 `--wait`。外层 `status`、`revision` 属于提交回执，等待结束后读 `finalStatus`、`finalRevision` 和 `result`。独立的 `wait`、`show` 直接读顶层 `status`、`revision`。等待超时或断网后沿用原 `runId`。若提交回包丢失，重放 stderr 中含原项目、报价和幂等键的命令。资产批次的创建重放命令也含 `--asset-only`。重放时保留原 `--api-base-url` 与 `--profile`，遇到地址占位符请替换成原 API 地址。报价过期或版本冲突时重新读状态、报价并确认。

## 暂停或终止

暂停、终止、指定任务重试和带参数的恢复报价需要 `mangaflow capabilities` 返回 `features.workflowBatchControls: true`。先读 `workflow show` 的 `actions` 和 `revision`。由批次创建者使用原项目和原批次 ID 操作。整集和单集补资产图使用同一组命令。

用户要求暂停且 `actions.canPause` 为真时，暂停后续派发。已开始的任务会继续执行。

```sh
mangaflow workflow pause <runId> --project-id <projectId>
mangaflow workflow show <runId> --project-id <projectId>
```

状态为 `paused` 时，`workflow wait` 以退出码 13 结束。退出本地等待不会暂停服务端批次。

用户确认终止且 `actions.canStop` 为真时，传入刚读取的版本并加 `--yes`。终止会保留成功结果，已扣积分的任务继续生成，其余任务停止。剧本已修改需要结束旧批次时也要先确认。

```sh
mangaflow workflow stop <runId> --revision <revision> --yes
```

暂停、终止的回包丢失时，可用 stderr 中的原 `--idempotency-key` 重放同一次操作。回读 `show` 核实最新状态，`stopping` 表示仍在收尾。

## 继续运行和重试所有失败项

当 `show` 返回 `actions.canContinue` 时，用 `mangaflow workflow recovery-cost <runId>` 查看剩余任务、预估积分和 `unknownCostItems`。确认恢复范围和费用后，使用恢复报价中的版本和积分提交。

修改配置时只在询价阶段传 `--data`。仅已暂停的整集批次可调整选集和阶段，`chapterIds` 要列出调整后全部剧集，`executeThrough` 从第 1 步连续执行到指定阶段。未改字段沿用批次设置。新增阶段时若原配置缺少模型，请从 `workflow config` 选择可用模型并传相应的 `images` 或 `video` 参数。已经派发的任务保持原参数。

**续跑改比例时要传分类值。** 原批次有分类比例时，它们优先于 `images.aspectRatio`。要把人物、场景和道具都改成正方形，可将以下内容保存为 `changes.json`。只改其中一类时，从 `workflow show` 复制其余两类比例。换图片模型且希望基础图和变体共用时，同时指定 `txt2imgModelId` 和 `img2imgModelId`。

```json
{"images":{"aspectRatios":{"character":"1:1","scene":"1:1","prop":"1:1"}}}
```

只改视频分辨率会保留原比例。若新清晰度不支持原比例，查 `workflow config` 或报错里的 `availableRatios`，同时传入兼容的 `video.aspectRatio`。例如，以下另一份 `changes.json` 调整选集、启用视频并修改分辨率。请替换为项目实际 ID 和该模型支持的规格。

```json
{"chapterIds":["chapter-A","chapter-C"],"executeThrough":4,"video":{"modelId":"9","resolution":"720P","aspectRatio":"16:9"}}
```

```sh
mangaflow workflow recovery-cost <runId> --revision <currentRevision> --data @changes.json
```

当 `features.workflowRecoveryDetails` 为真时，确认前读取 `config`、`parameterSummary` 和 `expiresAt`。查看 `directTasks` 与后续重新排队的 `requeuedTasks`，结合 `estimateScope`、`manifestComplete`、`unplannedPhases` 和 `warnings` 说明费用覆盖范围。任务清单尚未生成或仍有依赖任务时，`unknownCostItems: 0` 和 `confirmPoints: 0` 也不能推断后续免费。旧接口可从 `show.summary.phases` 检查已启用阶段的 `manifestComplete`。

无论是否修改配置，核对 `chapterIds`、`taskIds`、`unknownCostItems` 和 `confirmPoints`，取得确认后再提交。提交时只使用该报价的版本、报价 ID 和确认积分。

```sh
mangaflow workflow continue <runId> --revision <revision> --quote-id <quoteId> --confirm-cost <confirmPoints> --idempotency-key <newRequestKey>
```

## 单项重试

当 `actions.canRetry` 为真时，从失败明细选一个可重试的 `taskId`。支持恢复详情时按每项的 `canRetry` 筛选，`retryBlockedReason` 中的 `RETRY_UPSTREAM` 表示先修复上游，`MEDIA_UNSETTLED` 表示等待媒体回执，`RESUME_BATCH` 表示使用整批继续。用 `location` 核对剧集和目标，确认报价里的 `taskIds` 只有该项。若批次暂停，只能整批继续。若服务端不支持单项报价，停止操作，避免误重试其他任务。

```sh
mangaflow workflow tasks <runId> --status issues
mangaflow workflow recovery-cost <runId> --task-id <taskId> --revision <currentRevision>
```

确认该任务和可能新增的费用后，带上同一任务 ID 和恢复报价提交。

```sh
mangaflow workflow retry <runId> --task-id <taskId> --revision <revision> --quote-id <quoteId> --confirm-cost <confirmPoints> --idempotency-key <newRequestKey>
```

## 核对结果

从 `workflow show` 回读 `summary`、`billing.chargedPoints`、`billing.refundedPoints`、`billing.netPoints` 和 `settlement.status`，交付 `webUrl`。`settled` 表示已结算，`pending` 表示结算中，`needs_review` 表示需要核对回执。结算仍在进行时标明当前金额与状态。
