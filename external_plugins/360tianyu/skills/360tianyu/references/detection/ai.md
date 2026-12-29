# AI 解读：三步流程

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

这是检测目录的父节点，本身没有 HTTP 方法或路径；原父页面的请求表和响应表仅包含占位项。实际调用以下子接口，其频率上限均标为 10 次／秒。

- [创建检测详情 AI 解读任务](ai-start.md)：`POST /v2/sec/{type}/{taskId}/ai`。
- [查询检测详情 AI 解读任务状态](ai-status.md)：`GET /v2/sec/{type}/{taskId}/{analysisId}/ai/status`。
- [查询检测详情 AI 解读结果](ai-details.md)：`POST /v2/sec/{type}/{taskId}/{analysisId}/ai/details`。

使用已有检测 taskId → 发送 POST 请求创建解读任务 → 保存根级 data 中返回的真实 analysisId → 通过 GET 查询状态（100508 表示继续等待）→ 通过 POST 查询结果。无需重新提交原始扫描包或 token。只有用户要求解释风险或已授权此步骤时才创建，不把 AI 解释等同于重新检测。

100509 核查 ID；100510 表示解读失败。各接口页分别说明 HTTP 方法、示例语法错误及成功响应结构定义不完整的问题。
