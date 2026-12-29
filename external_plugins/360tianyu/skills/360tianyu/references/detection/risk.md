# 查询扫描详情（仅风险项）

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`GET /v3/sec/{type}/{taskId}/risk/details` · 频率上限 **10 次／秒**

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

此接口使用 **v3**，仅返回风险项。不要替换为 v2 路径，也不要将未返回的条目自行补为安全项。响应的外层结构与全量详情类似，字段参照 [响应索引](schemas/index.md)。执行工具先按 [扫描响应处理](interpretation.md#扫描响应处理) 筛选字段，再按 [风险解读规则](interpretation.md) 判断风险。

[按需读取完整请求／响应示例](../examples/sec-details-risk.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
