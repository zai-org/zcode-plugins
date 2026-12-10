# 检测响应：按平台／字段组检索

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

按 [扫描响应处理](../interpretation.md#扫描响应处理) 在执行工具内提取本次需要的字段。解读风险前先核对 [语义差异](../interpretation.md)。

| 平台 | 字段组 | 字段数 |
| --- | --- | --- |
| android | [公共任务外层字段](common-envelope.md) | 11 |
| android | [Android：基础信息](android-basic.md) | 10 |
| android | [Android：漏洞与风险](android-risks.md) | 14 |
| ios | [公共任务外层字段](common-envelope.md) | 11 |
| ios | [iOS：基础信息](ios-basic.md) | 21 |
| ios | [iOS：权限与隐私描述](ios-permissions.md) | 14 |
| ios | [iOS：证书与 Entitlements](ios-certificate.md) | 19 |
| ios | [iOS：第三方 SDK](ios-sdk.md) | 9 |
| ios | [iOS：URL 列表](ios-urls.md) | 1 |
| ios | [iOS：漏洞与风险](ios-risks.md) | 17 |

[Android 响应示例](../../examples/android-response.md) · [iOS 响应示例](../../examples/ios-response.md)。
