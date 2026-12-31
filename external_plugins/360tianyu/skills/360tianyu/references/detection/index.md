# 安全检测：索引与时序

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

准备输入 → 上传并取得 token → 启动任务并取得 taskId → 查询状态 → 按需获取风险项、全量详情或报告；AI 解读作为独立的后续任务执行。

先按 [执行环境约定](../execution-environment.md) 确认工作目录、文件范围、命令环境与权限；已有 taskId 时直接进入对应查询／下载页。构造请求前按需读 [HTTP](../openapi.md)、[签名](../signing.md)；等待和恢复见 [执行规则](../workflows.md)。任务过程、固定格式和秒级时间要求见 [单份任务报告规范](../task-report.md)；每个任务只保存一份有目录和概要的完整报告，不记录具体调用接口与服务地址。

## 接口目录

| 操作 | HTTP | 路径 | 上限（次／秒） |
| --- | --- | --- | --- |
| [扫描文件上传](upload.md) | POST | `/v2/proxy/sec/{type}/{suffix}` | 10 |
| [启动扫描任务](start.md) | POST | `/v2/sec/{type}/{suffix}` | 10 |
| [查询任务状态](status.md) | GET | `/v2/sec/{type}/{taskId}/status` | 10 |
| [查询扫描详情（全量检测数据）](details.md) | GET | `/v2/sec/{type}/{taskId}/details` | 10 |
| [创建检测详情 AI 解读任务](ai-start.md) | POST | `/v2/sec/{type}/{taskId}/ai` | 10 |
| [查询检测详情 AI 解读任务状态](ai-status.md) | GET | `/v2/sec/{type}/{taskId}/{analysisId}/ai/status` | 10 |
| [查询检测详情 AI 解读结果](ai-details.md) | POST | `/v2/sec/{type}/{taskId}/{analysisId}/ai/details` | 10 |
| [查询扫描详情（仅风险项）](risk.md) | GET | `/v3/sec/{type}/{taskId}/risk/details` | 10 |
| [获取扫描报告](report.md) | GET | `/v2/sec/{type}/{taskId}/report/{ext}` | 10 |

## type／suffix 支持表

| type | 类型 | 是否支持 | 支持的 suffix 值 | 说明 |
| --- | --- | --- | --- | --- |
| `android` | String | 是 | apk：APK应用<br>aab：AAB应用<br>sdk：安卓 SDK | Android扫描 |
| `ios` | String | 是 | ipa：iOS应用<br>framework：iOS SDK | iOS扫描 |

固定报告模板：[检测任务报告模板](../../assets/report-templates/detection.md)。所有平台、子类型及重复任务保持本业务模板的结构与表头一致。

## 报告 ext

| ext | 类型 | 是否支持 | 格式说明 | 说明 |
| --- | --- | --- | --- | --- |
| `pdf` | String | 是 | pdf：pdf类型 | 下载 PDF 格式的应用报告 |
| `doc` | String | 是 | doc：doc类型 | 下载 DOC 格式的应用报告 |
| `md` | String | 是 | md：markdown类型 | 下载 Markdown 格式的应用报告 |

[响应字段索引](schemas/index.md) · [扫描响应处理](interpretation.md#扫描响应处理) · [风险解读](interpretation.md) · [AI 解读](ai.md) · [官方时序图（离线）](../../assets/detection-sequence.png)。

当前类型表仅公开 android／ios。错误码中提到的 H5 扫描和未列出的其他平台不视为可直接调用能力；ios/framework 在概览列为支持，但错误码旧说明只列 ipa，遇到差异保留诊断并核实。
