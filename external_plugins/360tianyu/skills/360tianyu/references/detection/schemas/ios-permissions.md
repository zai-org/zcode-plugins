# iOS：权限与隐私描述

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `detail.AppAuthority` | Object | 是 | 权限检测 | {} |
| `detail.AppAuthority.PrivacyDescription` | Object | 是 | 隐私权限描述列表 | {} |
| `detail.AppAuthority.PrivacyDescription.name` | String | 是 | 隐私权限名称（AppAuthority类型下其他name字段同理） | NSBluetoothAlwaysUsageDescription |
| `detail.AppAuthority.PrivacyDescription.des` | String | 是 | 隐私权限描述（AppAuthority 类型下的其他 des 字段同理） | (总是允许使用蓝牙) |
| `detail.AppAuthority.PrivacyDescription.flag` | String | 是 | 是否声明该权限，YES/NO（AppAuthority类型下其他flag字段同理） | YES |
| `detail.AppAuthority.AddressBook` | Object | 是 | 通讯录权限 | {} |
| `detail.AppAuthority.Gallery` | Object | 是 | 相册权限 | {} |
| `detail.AppAuthority.GPS` | Object | 是 | 定位权限 | {} |
| `detail.AppAuthority.InAppPurchase` | Object | 是 | 应用内购买权限 | {} |
| `detail.AppAuthority.SMS` | Object | 是 | 短信权限 | {} |
| `detail.AppAuthority.Mail` | Object | 是 | 邮件权限 | {} |
| `detail.AppAuthority.TouchID` | Object | 是 | 指纹识别权限 | {} |
| `detail.AppAuthority.CalendarReminder` | Object | 是 | 日历和提醒权限 | {} |
| `detail.AppAuthority.Telephone` | Object | 是 | 电话权限 | {} |
