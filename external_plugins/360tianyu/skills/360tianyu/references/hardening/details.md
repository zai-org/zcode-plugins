# 查询加固任务详情

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`GET /v2/enc/{type}/{taskId}/details` · 频率上限 **10 次／秒**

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
| `desc` | String | 是 | 状态错误信息 | 加固失败 |
| `error` | String | 是 | 错误信息 | 引擎版本不支持 |
| `taskId` | String | 是 | 任务ID | 42g6CphS2Lo4DF64TkBu4P1MV20Xevhp |
| `md5` | String | 是 | 源包 MD5 | C9017CDC3B31C340586312Exx38820A24 |
| `name` | String | 是 | 应用名 | xxxx银行 |
| `pname` | String | 是 | 包名 | com.xxx.xxbank |
| `version` | String | 是 | 版本 | 9.3.6.7 |
| `createdTime` | String | 是 | 创建时间 | 2024-08-26 13:56:03 |
| `updatedTime` | String | 是 | 更新时间 | 2024-08-26 13:56:43 |

## 执行要点

用于核对输入应用的身份信息、源包 MD5、任务时间及失败原因。`error` 在原表中标为必填，但仍需按实际响应处理。示例中的 MD5 含非十六进制字符，仅用于展示，不能作为有效摘要使用。任务状态按 [加固状态](status.md) 解释。

[按需读取完整请求／响应示例](../examples/enc-details.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
