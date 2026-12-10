# Android：基础信息

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `detail.BasicAppInfo` | Object | 是 | 文件基础信息 | {} |
| `detail.BasicAppInfo.FileMD5` | String | 是 | 文件 MD5 | e01464fe319cd6bcd7f866ed45c6d332 |
| `detail.BasicAppInfo.minSdkVersion` | String | 是 | minSdkVersion | 21 |
| `detail.BasicAppInfo.PackageName` | String | 是 | 包名 | xxx.android.pro |
| `detail.BasicAppInfo.ReinforcedName` | String | 是 | 扫描厂商 | none |
| `detail.BasicAppInfo.VersionName` | String | 是 | 版本 | 1.0 |
| `detail.BasicAppInfo.targetSdkVersion` | String | 是 | targetSdkVersion | 1 |
| `detail.BasicAppInfo.ScanTime` | String | 是 | 扫描耗时 | 1s |
| `detail.BasicAppInfo.AppName` | String | 是 | 应用名称 | xxxxx |
| `detail.BasicAppInfo.FileSize` | String | 是 | 应用大小 | 26 MB |
