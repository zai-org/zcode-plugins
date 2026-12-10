# 安卓SDK（sdk）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `stringEncrypt` | Integer | 否 | 字符串加密 | 1 |
| `antiLog` | Integer | 否 | 日志防泄漏 | 1 |
| `so` | String | 否 | SO 保护（多个文件名以逗号分隔） | a.so,b.so |
| `soMerge` | String | 否 | SO 防盗用（多个文件名以逗号分隔） | a.so,b.so |
| `soMergePkgName` | String | 否 | SO 防盗用包名（选择 SO 防盗用时必须指定包名，多个包名以逗号分隔） | a,b |
| `sdkMerge` | String | 否 | SDK 防盗用（多个文件名以逗号分隔） | a,b |
| `customVmp` | File | 否 | 定制VMP保护 | customVmp=@file:demo.txt |
| `allVmp` | File | 否 | 全VMP保护 | allVmp=@file:demo.txt |
| `preInstall` | Integer | 否 | 预装 | 1 |

选择 soMerge 时必须填写 soMergePkgName；SDK 类型对 name／packages／version 的必填要求见启动页。
