# iOS：证书与 Entitlements

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `detail.Certificate` | Object | 是 | 证书信息 | {} |
| `detail.Certificate.TeamName` | String | 是 | 开发者团队名称 | jun wang |
| `detail.Certificate.Name` | String | 是 | 描述文件名称 | iOS Team Provisioning Profile: * |
| `detail.Certificate.AppIDName` | String | 是 | App ID名称 | XC Wildcard |
| `detail.Certificate.Version` | Integer | 是 | 描述文件版本号 | 1 |
| `detail.Certificate.TimeToLive` | Integer | 是 | 描述文件有效天数 | 365 |
| `detail.Certificate.ExpirationDate` | String | 是 | 描述文件过期时间 | 2023-09-07 06:53:04 |
| `detail.Certificate.CreationDate` | String | 是 | 描述文件创建时间 | 2023-09-07 06:53:04 |
| `detail.Certificate.IsXcodeManaged` | String | 是 | 是否由 Xcode 管理 | true |
| `detail.Certificate.UUID` | String | 是 | 描述文件唯一标识UUID | true |
| `detail.Certificate.TeamIdentifier` | Object | 是 | 开发者团队标识列表 | {} |
| `detail.Certificate.ApplicationIdentifierPrefix` | Object | 是 | 应用标识前缀 | {} |
| `detail.Certificate.Platform` | Object | 是 | 支持的平台 | {} |
| `detail.Certificate.Entitlements` | Object | 是 | 授权能力（Entitlements）信息 | {} |
| `detail.Certificate.Entitlements.keychain-access-groups` | Object | 是 | 钥匙串访问分组列表 | {} |
| `detail.Certificate.Entitlements.get-task-allow` | Boolean | 是 | 是否允许调试器附加（get-task-allow） | true |
| `detail.Certificate.Entitlements.application-identifier` | String | 是 | 应用唯一标识 |  |
| `detail.Certificate.Entitlements.com.apple.developer.team-identifier` | String | 是 | 苹果开发者团队标识 | 当前字段值为（com.apple.developer.team-identifier） |
| `detail.Certificate.Entitlements.beta-reports-active` | Boolean | 是 | 是否启用 Beta 测试报告 | false |
