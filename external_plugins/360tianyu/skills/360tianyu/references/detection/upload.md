# 扫描文件上传

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`POST /v2/proxy/sec/{type}/{suffix}` · 频率上限 **10 次／秒**

请求：Content-Type: multipart/form-data

响应：Content-Type: application/json

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下表中的响应字段默认位于公共响应的 `data` 对象中。

## 请求字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `file` | File | 是 | 待上传文件 | test.apk |
| `md5` | String | 是 | 待上传文件的 MD5 | f118d67b0e29743c94a767e8cf86385a |

## 响应字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `md5` | String | 是 | 上传文件的 MD5 | f118d67b0e29743c94a767e8cf86385a |
| `token` | String | 是 | 加固凭证 | FileKey_f118d67b0e29743c94a767e8cf86385a_89674417400685776082934590169144 |

## 执行要点

原表中的“加固凭证”字段 `data.token` 用于 [启动扫描](start.md)。将其与本次文件及检测分类关联，仅在受控执行上下文中保留原值。文件 MD5 写入同一任务报告。

上传后尽快启动。API 中心暂未说明 `token` 的有效期或重复使用规则。启动返回 `100352` 时，按 [上传凭证失效后的恢复](../workflows.md#上传凭证失效后的恢复) 处理。

[按需读取完整请求／响应示例](../examples/sec-upload.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
