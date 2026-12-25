# 查询检测详情 AI 解读结果

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`POST /v2/sec/{type}/{taskId}/{analysisId}/ai/details` · 频率上限 **10 次／秒**

请求：Content-Type: application/json

响应：Content-Type: application/json

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下表中的响应字段默认位于公共响应的 `data` 对象中。

## 请求字段

原表未列额外字段（以 `-` 表示）。

## 响应字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `status` | String | 是 | 状态码 | 4 |
| `desc` | String | 是 | 状态错误信息 | 扫描失败 |
| `error` | String | 是 | 错误信息 | 引擎版本不支持 |
| `taskId` | String | 是 | 任务ID | 42g6CphS2Lo4DF64TkBu4P1MV20Xevhp |
| `md5` | String | 是 | 源包 MD5 | f118d67b0e29743c94a767e8cf86385a |
| `name` | String | 是 | 应用名 | xxxx银行 |
| `pname` | String | 是 | 包名 | com.xxx.xxbank |
| `version` | String | 是 | 版本 | 9.3.6.7 |
| `detail` | String | 是 | 扫描报告结果 | {} |
| `createdTime` | String | 是 | 创建时间 | 2024-08-26 13:56:03 |
| `updatedTime` | String | 是 | 更新时间 | 2024-08-26 13:56:43 |

## 执行要点

HTTP 方法为 **POST**。虽然操作名称为查询，且原 curl 示例未指定 HTTP 方法，客户端仍须显式使用 POST、保持空请求体并重新计算签名。响应在扫描详情结构中提供 AI 解读，执行工具按 [扫描响应处理](interpretation.md#扫描响应处理) 筛选本次需要的字段，再参考 [响应索引](schemas/index.md) 中的 `aiAgent` 解读。该字段为空时，不能认定已取得解读内容。原字段表和示例未给出完整、独立的 AI 任务终态定义，不自行添加状态枚举。

[按需读取完整请求／响应示例](../examples/sec-ai-details.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
