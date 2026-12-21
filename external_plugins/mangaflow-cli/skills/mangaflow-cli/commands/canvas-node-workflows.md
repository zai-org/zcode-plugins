# 按画布按钮执行

先运行 `mangaflow canvas show CANVAS` 和 `mangaflow canvas tools CANVAS`。根据节点的 `kind` 和已保存的内容选择一个原生动作。有报价时先取当前报价，在授权范围内提交。收到节点、任务或版本回执后，读回结果再执行下一步。

## 从剧本走到分镜

1. **剧本解析 → 生成原文。** 运行 `mangaflow canvas script-import CANVAS --file script.md --idempotency-key KEY`。用 `canvas show CANVAS` 读回自动产生并连到剧本的 `source` 节点 ID。只要部分剧集时，用 `canvas scripts preview` 选集，再用 `canvas scripts apply` 带 `originNodeId` 保存并连线。
2. **原文 → 提取资产 → 生成分镜。** 把实际 `sourceNodeIds` 和需要的阶段提交给 `pipeline cost` / `pipeline start`。让服务端解析[一键生成默认配置](canvas-pipeline.md#one-click-generation-defaults)，再在报价中核对视频模型和 `storyboardMode`。同一原生运行负责创建并连接资产和分镜。用 `pipeline wait` 查收，回读已保存的内容后继续。
3. **从已保存结果制作媒体。** 单独展开资产或分镜时，用 `canvas edit` 传一项 `assets_expand` 或 `storyboards_expand`。从原文一键走到媒体时，把对应展开与生成阶段交给同一原生计划。

~~~json
{"sourceNodeIds":["SOURCE_NODE_ID"],"phases":["extract-assets","generate-storyboards","expand-storyboards"],"projectMode":"short-drama","storyboardMode":"minimax-h3","mediaConfig":{"videoModelId":"H3_MODEL_ID","videoAspectRatio":"9:16"}}
~~~

此示例按 MiniMax H3 模板解析分镜并展开视频节点。从模型目录取得 `H3_MODEL_ID`，按目标模型调整两个字段。要从原文一键生成全部素材和视频，使用[完整计划](canvas-pipeline.md#one-click-generation-defaults)。先在报价中核对分镜模式、模型、分类比例和费用。[Pipeline 命令与回执](canvas-pipeline.md)

只执行「批量创建视频节点」时，把 `{"operations":[{"command":"storyboards_expand","nodeId":"STORYBOARD_ID"}]}` 写进 `expand.json`，运行 `mangaflow canvas edit CANVAS --data @expand.json`。资产展开使用相同方式，操作改为 `assets_expand`、目标改为资产节点 ID。

## 资产解析后的批量按钮

1. **只要「批量创建图片＋音频节点」。** 先等资产解析成功。对实际资产节点提交一次 `{"operations":[{"command":"assets_expand","nodeId":"ASSET_ID"}]}`，例如 `mangaflow canvas edit CANVAS --data @expand-assets.json --idempotency-key KEY`。查看原资产节点连出的图片和角色音色节点。沿用解析结果中的资产 ID、造型和音色继承规则。
2. **要真正出图和生成音色。** 已展开时给同一原文节点报价 `generate-assets`。想把展开和出媒体一次交给系统时，用同一原生计划 `["expand-assets","generate-assets"]`。用户指定模型时，通过 `canvas models --type image` 查找可用 ID。其余字段由服务端按[默认配置](canvas-pipeline.md#one-click-generation-defaults)解析。在报价的 `parameterSummary` 中核对本次范围、图片模型、分辨率和分类比例，以实际派生节点和任务回执核对媒体数量。估算价作为估算报给用户。提交后用同一 `runId` 查收图片与音色任务。
3. **只修一个角色或一张图。** 用其派生媒体节点执行 `canvas generate` 或所需的编辑工具。已选结果是整批的共享参考时，先看修订样例再继续批量。

## 各节点下一步

| 已有节点 | 原生动作 | 查收结果 |
| --- | --- | --- |
| 剧本 `script-parser` | `canvas script-import`，选集时用 `canvas scripts apply` | 原文内容及剧本连线 |
| 原文 `source` | `pipeline` 的 `extract-assets`、`generate-storyboards` | 已连接的资产或分镜 |
| 资产 `asset` | `assets_expand` 批量创建图片和音色节点；`pipeline` 的 `generate-assets` 批量生成资产媒体 | 创建时核对派生节点和连线，生成时核对实际媒体 |
| 分镜 `storyboard` | `storyboards_expand`，或 `pipeline` 的分镜展开和视频生成阶段 | 派生视频节点及分镜关联 |
| 分镜条目 `storyboard-item` | 从父分镜定位镜头，对其派生视频节点执行生成 | 镜头编号及关联视频 |
| 图片 `media-image` | `canvas generate` 带 `mode:image`，或从 `canvas image-tools` 选编辑工具 | 结果图与写入状态 |
| 图片编辑任务 `image-edit-task` | 用提交回执的任务 ID 执行 `canvas image-edit show` 或 `wait` | 任务状态和实际写入的图片节点 |
| 视频 `media-video` | `canvas generate` 带 `mode:video`；已有视频可截帧、高清或去字幕 | 媒体结果与写入状态 |
| 音色 `media-audio` | `canvas generate` 带 `mode:audio` 或 `voice_design`，已有音频可用 `canvas media trim` | 音频及核对后的时长 |
| 导演台 `director-3d` | `canvas director layout` 或 `canvas director generate`；拍摄用 `canvas media director-capture` | 场景版本、机位或结果图 |
| 分组 `frame` | `canvas frame storyboard` 或 `canvas frame download` | 分镜成员或下载文件 |
| 导出 `export` | `canvas export files` 或 `canvas export jianying-cost` | 导出回执及文件 |
| 素材库 `media-library` | `canvas library list` 选材，再用 `canvas library apply` | 新节点及素材来源 |
| 文本 `text` | `canvas edit` 保存文本 | 同一节点的内容 |

通过原生动作产生下游节点和连线。按用户要求停在拆集、资产确认或分镜等对应阶段。需要重试时先查上一单的回执和已保存结果。

## 生成诊断

- `CLI_CANVAS_GENERATION_NODE_INVALID` 先查 ID 和 `expectedNodeKind`。创建图片节点用 `kind:"media-image"`，生成请求用 `mode:"image"`。视频和音频同理。
- `CLI_CANVAS_MODEL_UNAVAILABLE` 用 `canvas models --type image` 或 `--type video` 获取可用模型。目录为空时停在已保存的节点或分镜。
- 报价成功后用原生任务回执核对供应商执行和积分。若终态显示缺少供应商配置，保留已保存的素材和任务号。
- `workflowBatch` 对应工作流页。画布一键生成看 `canvasPipeline`，使用 `pipeline`。
