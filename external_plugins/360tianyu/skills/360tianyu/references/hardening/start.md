# 启动加固任务

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

`POST /v2/enc/{type}/{suffix}` · 频率上限 **10 次／秒**

请求：Content-Type: multipart/form-data

响应：Content-Type: application/json

公共请求头与签名：[HTTP](../openapi.md) · [签名](../signing.md)。

下表中的响应字段默认位于公共响应的 `data` 对象中。

## 请求字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `token` | String | 是 | 加固凭证 | FileKey_f118d67b0e29743c94a767e8cf86385a_89674417400685776082934590169144 |
| `name` | String | 否 | 应用名<br>类型 H5，SDK，PLUG必传 | 测试包 |
| `packages` | String | 否 | 应用包名<br>类型 H5，SDK，PLUG必传 | com.demo.test |
| `version` | String | 否 | 应用版本 <br>类型 H5，SDK，PLUG必传 | 1.3.4 |
| `callback` | String | 否 | 回调地址 | https://www.demo.cn/callback/status |
| `-` | - | 是 | 加固参数 | 请查看具体类型的参数列表 |

## 响应字段

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `taskId` | String | 是 | 任务ID：用于后续状态查询 | 42g6CphS2Lo4DF64TkBu4P1MV20Xevhp |

## 执行要点

选择和提交参数前，按 [加固参数核对](parameter-review.md) 使用官网当前定义。已选功能有变动时，先等用户明确决定。

本地表中的 `name/packages/version` 标为可选，说明列要求 **H5、SDK、PLUG 类型必须填写**。`-` 是参数分组占位符，不作为字段发送。只加载当前子类型的 [平台参数](index.md)。文件上传字段也参与签名。文档仅给出 `callback` 地址字段，未定义回调的 HTTP 方法、消息内容或验签协议。缺少这些定义时，使用 [状态查询](status.md)。提交前按 [任务报告规则](../task-report.md) 将最终参数按业务步骤写入本任务唯一报告的“任务过程”，不记录具体调用接口或请求地址，并按参数定义解释功能状态。取得 `data.taskId` 后更新同一报告。

启动返回 `100352` 时，按 [上传凭证失效后的恢复](../workflows.md#上传凭证失效后的恢复) 处理。

[按需读取完整请求／响应示例](../examples/enc-start.md)。示例值仅用于演示，不代表默认值或本次任务的实际结果。
