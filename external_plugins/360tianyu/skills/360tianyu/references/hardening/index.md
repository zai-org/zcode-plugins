# 应用加固：索引与时序

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

[核对官网功能并选择参数](parameter-review.md) → 准备输入 → 上传并取得 token → 携带平台参数启动任务并取得 taskId → 查询状态 → 成功后下载产物，失败时查询详情。

先按 [执行环境约定](../execution-environment.md) 确认工作目录、文件范围、命令环境与权限；已有 taskId 时直接进入对应查询／下载页。构造请求前按需读 [HTTP](../openapi.md)、[签名](../signing.md)；等待和恢复见 [执行规则](../workflows.md)。任务过程、固定格式和秒级时间要求见 [单份任务报告规范](../task-report.md)；每个任务只保存一份有目录和概要的完整报告，不记录具体调用接口与服务地址。

## 接口目录

| 操作 | HTTP | 路径 | 上限（次／秒） |
| --- | --- | --- | --- |
| [加固文件上传](upload.md) | POST | `/v2/proxy/enc/{type}/{suffix}` | 10 |
| [启动加固任务](start.md) | POST | `/v2/enc/{type}/{suffix}` | 10 |
| [查询加固任务状态](status.md) | GET | `/v2/enc/{type}/{taskId}/status` | 10 |
| [查询加固任务详情](details.md) | GET | `/v2/enc/{type}/{taskId}/details` | 10 |
| [下载加固产物](download.md) | GET | `/v2/proxy/enc/{type}/{suffix}/{taskId}` | 10 |

## type／suffix 支持表

| type | 类型 | 是否支持 | 支持的 suffix 值 | 说明 |
| --- | --- | --- | --- | --- |
| `android` | String | 是 | apk：APK应用<br>aab：AAB应用<br>plug：APK插件<br>sdk：安卓 SDK | Android加固 |
| `harmony` | String | 是 | hap：鸿蒙应用hap<br>app：鸿蒙应用app<br>next：鸿蒙应用next | Harmony加固 |
| `ios` | String | 是 | ipa：iOS应用 | iOS加固 |
| `h5` | String | 是 | standard：H5加固<br>mini：小程序加固<br>webview：WebView安全 | H5加固 |
| `java` | String | 是 | jar：JAVA应用 | Java加固 |

固定报告模板：[加固任务报告模板](../../assets/report-templates/hardening.md)。所有平台、子类型及重复任务保持本业务模板的结构与表头一致。

## 平台参数：只读当前子类型

- [APK应用（apk）加固参数](params/android-apk.md)：37 个字段。
- [AAB应用（aab）加固参数](params/android-aab.md)：19 个字段。
- [安卓SDK（sdk）加固参数](params/android-sdk.md)：9 个字段。
- [APK插件（plug）加固参数](params/android-plug.md)：6 个字段。
- [鸿蒙应用（hap，app）加固参数](params/harmony-hap-app.md)：5 个字段。
- [鸿蒙应用（next）加固参数](params/harmony-next.md)：14 个字段。
- [H5（standard）加固参数](params/h5-standard.md)：18 个字段。
- [小程序（mini）加固参数](params/h5-mini.md)：10 个字段。
- [iOS（ipa）加固参数](params/ios-ipa.md)：20 个字段。
- [Java（jar）加固参数](params/java-jar.md)：6 个字段。

本地快照把 `webview` 列为支持的子类型。配置前核对官网的 `webview` 参数说明，仅使用明确适用于该子类型的字段。

[官方调用时序图（离线）](../../assets/hardening-sequence.png)。
