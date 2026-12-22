# 查询检测详情 AI 解读任务状态

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`GET /v2/sec/{type}/{taskId}/{analysisId}/ai/status` · 频率上限 **10 次／秒**

请求：Content-Type: application/json

响应：Content-Type: application/json

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下表中的响应字段默认位于公共响应的 `data` 对象中。

## 请求字段

原表未列额外字段（以 `-` 表示）。

## 响应字段

原表未列额外字段（以 `-` 表示）。

## 执行要点

使用原 taskId 与 analysisId 查询。`100508` 表示处理中，`100509` 表示分析 ID 不存在，`100510` 表示处理失败；不套用扫描任务的 1–6 状态枚举。文档未给出完整的成功状态结构，仍须通过 [结果接口](ai-details.md) 核实是否已取得所需解读内容，不自行推断未定义的状态字段。

[按需读取完整请求／响应示例](../examples/sec-ai-status.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
