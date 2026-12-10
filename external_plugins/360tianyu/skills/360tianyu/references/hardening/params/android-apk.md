# APK应用（apk）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `noAnalyse` | Integer | 否 | 取消数据分析 | 1 |
| `noPkl` | Integer | 否 | 取消盗版监测 | 1 |
| `crashReport` | Integer | 否 | 崩溃日志分析 | 1 |
| `vpnCheck` | Integer | 否 | 抓包工具防护 | 1 |
| `fileCheck` | Integer | 否 | 文件完整性校验 | 1 |
| `stringEncrypt` | Integer | 否 | 字符串加密 | 1 |
| `dexToC` | Integer | 否 | DexToC保护 | 1 |
| `fileEncrypt` | Integer | 否 | 本地数据文件保护 | 1 |
| `plugin` | Integer | 否 | 双开检测 | 1 |
| `antiPtrace` | Integer | 否 | Ptrace防注入 | 1 |
| `antiLog` | Integer | 否 | 日志防泄漏 | 1 |
| `antiScreenShot` | Integer | 否 | 防截屏 | 1 |
| `antiSandhook` | Integer | 否 | Sandhook检测 | 1 |
| `vmpMethods` | Integer | 否 | 生命周期函数VMP保护 | 1 |
| `vmpClasses` | Integer | 否 | 整类VMP保护 | 1 |
| `bypassFart` | Integer | 否 | 脱壳防御 | 1 |
| `checkFart` | Integer | 否 | 脱壳检测 | 1 |
| `magiskCheck` | Integer | 否 | Magisk检测 | 1 |
| `useDynamicFeature` | Integer | 否 | 唯一特征加固 | 1 |
| `qex` | Integer | 否 | QDEX VMP | 1 |
| `absCheck` | Integer | 否 | 模拟点击防御 | 1 |
| `protectVip` | Integer | 否 | VIP业务保护 | 1 |
| `so` | String | 否 | SO 保护（多个文件名以逗号分隔） | a.so,b.so |
| `soMerge` | String | 否 | SO 防盗用（多个文件名以逗号分隔） | a.so,b.so |
| `customDex` | File | 否 | DEX定制加壳 | customDex=@file:demo.txt |
| `customVmp` | File | 否 | 定制VMP保护 | customVmp=@file:demo.txt |
| `allVmp` | File | 否 | 全VMP保护 | allVmp=@file:demo.txt |
| `dexShadow` | File | 否 | DexShadow | dexShadow=@file:demo.txt |
| `assets` | File | 否 | 资源文件保护 | assets=@file:demo.txt |
| `checkPatchTool` | Integer | 否 | 补丁工具防护 | 1 |
| `proxyCheck` | Integer | 否 | 代理抓包检测 | 1 |
| `safeLocation` | Integer | 否 | 虚拟定位检测 | 1 |
| `collectPkl` | Integer | 否 | 高级终端风控检测 | 1 |
| `safeClipBoard` | Integer | 否 | 剪贴板防护 | 1 |
| `checkRootInstall` | Integer | 否 | 检测高级ROOT | 1 |
| `noFridaCheckInThread` | Integer | 否 | 关闭线程中frida检测 | 1 |
| `noLsposedCheck` | Integer | 否 | 关闭Lsposed检测 | 1 |
