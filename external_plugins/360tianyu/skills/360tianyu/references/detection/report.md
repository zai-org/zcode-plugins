# 获取扫描报告

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`GET /v2/sec/{type}/{taskId}/report/{ext}` · 频率上限 **10 次／秒**

请求：Content-Type: application/json

响应：Content-Type: application/vnd.android.package-archive;charset=UTF-8<br>Content-Type: application/octet-stream

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下载成功时返回文件流；JSON 错误响应按公共响应规则处理。

## 请求字段

原表未列额外字段（以 `-` 表示）。

## 响应字段

原表未列额外字段（以 `-` 表示）。

## 执行要点

`ext` 仅取概览列出的 `pdf/doc/md`，调用成功时返回**文件流**。原文的响应 Content-Type 使用了 Android 应用包的 MIME 类型，不能据此将报告保存为 APK；应按实际文件格式验证。扫描状态为 4 或 6 时，分别表示扫描失败或报告生成失败；返回 `100503` 时继续等待。不要为获取报告而重新启动扫描。下载中间文件放入本次任务的临时目录，必要内容按 [单份任务报告规则](../task-report.md#结果与平台报告的合并) 合并，不另交付第二份长期报告。

[按需读取完整请求／响应示例](../examples/sec-download.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
