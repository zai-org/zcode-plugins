# iOS：基础信息

接口资料核验于 2026-12-03。返回 [索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段路径以公共响应中的 `data` 对象为起点。字段名、类型、必填标记和示例按原文保留，说明文字作必要校订。原表标记与实际响应不一致时，保留实际数据结构和缺失情况，不据此推断安全结论。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `detail.BasicAppInfo` | Object | 是 | 文件基础信息 | {} |
| `detail.BasicAppInfo.display_name` | String | 是 | 应用名称（手机界面显示的名称） | xxx |
| `detail.BasicAppInfo.bundle_id` | String | 是 | 包名 | xxxx |
| `detail.BasicAppInfo.executable` | String | 是 | 应用名称（可执行程序名称） | xxx |
| `detail.BasicAppInfo.short_version_string` | String | 是 | 应用版本 | 1.0 |
| `detail.BasicAppInfo.bundle_version` | String | 是 | 应用构建版本号 | 1.0 |
| `detail.BasicAppInfo.platform_version` | String | 是 | 平台版本 | 1.0 |
| `detail.BasicAppInfo.sdk_version` | String | 是 | SDK版本号 | 1.0 |
| `detail.BasicAppInfo.minimum_os_version` | String | 是 | 最低操作系统版本 | 1 |
| `detail.BasicAppInfo.md5` | String | 是 | 应用 MD5 | xxxxxx |
| `detail.BasicAppInfo.size` | String | 是 | 应用大小 | 26 MB |
| `detail.BasicAppInfo.sha1` | String | 是 | 应用的 SHA-1 哈希值 | 1.0 |
| `detail.BasicAppInfo.sha256` | String | 是 | 应用的 SHA-256 哈希值 | 1.0 |
| `detail.BasicAppInfo.scandate` | String | 是 | 扫描日期 | 1.0 |
| `detail.BasicAppInfo.url_schemes` | Object | 是 | URL Scheme配置列表 | {} |
| `detail.BasicAppInfo.url_schemes.CFBundleURLName` | String | 是 | URL Scheme的名称标识 | {} |
| `detail.BasicAppInfo.url_schemes.CFBundleURLSchemes` | Object | 是 | URL Scheme的具体协议列表 | {} |
| `detail.BasicAppInfo.support_devices` | Object | 是 | 支持的设备类型列表 | {} |
| `detail.BasicAppInfo.icon_path` | Object | 是 | 应用图标路径列表 | {} |
| `detail.BasicAppInfo.icon_data` | Object | 是 | 应用图标Base64数据 | {} |
| `detail.BasicAppInfo.simulator_arch` | Object | 是 | 模拟器架构列表 | {} |
