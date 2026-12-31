# AAB应用（aab）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `noCert` | Integer | 否 | 取消签名校验 | 1 |
| `vpnCheck` | Integer | 否 | 抓包工具防护 | 1 |
| `stringEncrypt` | Integer | 否 | 字符串加密 | 1 |
| `fileEncrypt` | Integer | 否 | 本地数据文件保护 | 1 |
| `plugin` | Integer | 否 | 双开检测 | 1 |
| `antiPtrace` | Integer | 否 | Ptrace防注入 | 1 |
| `protectVip` | Integer | 否 | VIP业务保护 | 1 |
| `antiSandhook` | Integer | 否 | Sandhook检测 | 1 |
| `vmpClasses` | Integer | 否 | 整类VMP保护 | 1 |
| `bypassFart` | Integer | 否 | 脱壳防御 | 1 |
| `checkFart` | Integer | 否 | 脱壳检测 | 1 |
| `magiskCheck` | Integer | 否 | Magisk检测 | 1 |
| `useDynamicFeature` | Integer | 否 | 唯一性加固 | 1 |
| `so` | String | 否 | SO 保护（多个文件名以逗号分隔） | a.so,b.so |
| `soMerge` | String | 否 | SO 防盗用（多个文件名以逗号分隔） | a.so,b.so |
| `customDex` | File | 否 | DEX定制加壳 | customDex=@file:demo.txt |
| `customVmp` | File | 否 | 定制VMP保护 | customVmp=@file:demo.txt |
| `allVmp` | File | 否 | 全VMP保护 | allVmp=@file:demo.txt |
| `assets` | File | 否 | 资源文件保护 | assets=@file:demo.txt |
