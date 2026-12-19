# 下载加固产物

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`GET /v2/proxy/enc/{type}/{suffix}/{taskId}` · 频率上限 **10 次／秒**

请求：Content-Type: application/json

响应：Content-Type: application/vnd.android.package-archive;charset=UTF-8<br>Content-Type: application/octet-stream

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下载成功时返回文件流；JSON 错误响应按公共响应规则处理。

## 请求字段

原表未列额外字段（以 `-` 表示）。

## 响应字段

原表未列额外字段（以 `-` 表示）。

## 执行要点

通过带公共认证头的 GET 请求下载产物，调用成功时返回**文件流**。`type`、`suffix`、`taskId` 必须与原任务一致。失败响应可能是 JSON 业务错误，须先检查响应再保存文件。文件完整性、签名与运行验证见 [执行规则](../workflows.md)。

[按需读取完整请求／响应示例](../examples/enc-download.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
