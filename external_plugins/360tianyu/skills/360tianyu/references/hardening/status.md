# 查询加固任务状态

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`GET /v2/enc/{type}/{taskId}/status` · 频率上限 **10 次／秒**

请求：Content-Type: application/json

响应：Content-Type: application/json

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下表中的响应字段默认位于公共响应的 `data` 对象中。

## 请求字段

原表未列额外字段（以 `-` 表示）。

## 响应字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `status` | String | 是 | 状态码<br>1：队列中<br>2：加固中<br>3：加固成功<br>4：加固失败 | 3 |
| `desc` | String | 是 | 状态描述信息 | 加固成功 |

## 执行要点

将状态值转换为字符串后比较：`1=队列中`、`2=加固中`、`3=加固成功`、`4=加固失败`。加固成功后 [下载产物](download.md)，失败时查询 [详情](details.md) 中的 `error`。遇到未知状态值时，保留原值并核实。

[按需读取完整请求／响应示例](../examples/enc-status.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
