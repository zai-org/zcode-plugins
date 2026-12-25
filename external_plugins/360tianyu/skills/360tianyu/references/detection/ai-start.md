# 创建检测详情 AI 解读任务

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`POST /v2/sec/{type}/{taskId}/ai` · 频率上限 **10 次／秒**

请求：Content-Type: application/json

响应：Content-Type: application/json

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

本接口响应表中的 `data` 指公共响应的根级字段，详见执行要点。

## 请求字段

原表未列额外字段（以 `-` 表示）。

## 响应字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `data` | String | 是 | AI 解读分析 ID，用作后续状态查询和结果查询接口中的 {analysisId} 参数 | 5a443634-6a00-4e51-8449-fc0a77aa6bef |

## 执行要点

HTTP 方法为 **POST**，无附加业务字段，请求体为空。原 curl 示例未指定 `--request` 或 `--data`，直接运行将发送 GET 请求；客户端应显式指定 POST 并重新计算签名。`100508` 表示已受理或正在处理。字段表说明根级 `data` 是 analysisId 字符串，但响应示例将 UUID 写成 `{UUID}`，不符合 JSON 语法。以实际响应为准保存分析 ID，不将其解析为 `data.data`。取得真实 analysisId 后 [查询状态](ai-status.md)。

[按需读取完整请求／响应示例](../examples/sec-ai-start.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
