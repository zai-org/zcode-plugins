# iOS：第三方 SDK

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `detail.ThirdSDK` | Object | 是 | 第三方SDK检测 | {} |
| `detail.ThirdSDK.name` | String | 是 | 第三方SDK名称 |  |
| `detail.ThirdSDK.basic_function` | String | 是 | SDK基本功能描述 |  |
| `detail.ThirdSDK.sdk_company` | String | 是 | SDK所属公司 |  |
| `detail.ThirdSDK.version` | String | 是 | SDK版本号 |  |
| `detail.ThirdSDK.path` | String | 是 | SDK在应用中的路径 |  |
| `detail.ThirdSDK.risk_tag` | String | 是 | SDK风险标签 |  |
| `detail.ThirdSDK.risk_description` | String | 是 | SDK风险描述 |  |
| `detail.ThirdSDK.details` | Object | 是 | SDK详细信息 | {} |
