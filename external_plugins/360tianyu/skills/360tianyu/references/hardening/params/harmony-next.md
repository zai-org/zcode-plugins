# 鸿蒙应用（next）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `abc` | File | 否 | ABC文件过滤 | abc=@file:demo.txt |
| `noCert` | Integer | 否 | 取消签名校验 | 1 |
| `stringEncrypt` | Integer | 否 | 字符串加密 | 1 |
| `rasp` | Integer | 否 | 开启RASP | 1 |
| `antiDebug` | Integer | 否 | 开启RASP后生效：反调试 | 1 |
| `antiEmulator` | Integer | 否 | 开启RASP后生效：防模拟器 | 1 |
| `antiRoot` | Integer | 否 | 开启RASP后生效：防Root | 1 |
| `antiHook` | Integer | 否 | 开启RASP后生效：防Hook | 1 |
| `antiVpn` | Integer | 否 | 开启RASP后生效：VPN环境防护 | 1 |
| `antiProxy` | Integer | 否 | 开启RASP后生效：WIFI代理检测 | 1 |
| `antiLog` | Integer | 否 | 日志防泄漏 | 1 |
| `insertReqPerm` | Integer | 否 | 加固数据分析 | 1 |
| `vmp` | Integer | 否 | VMP保护 | 1 |
| `vmpClassesFile` | File | 否 | 定制VMP保护 | vmpClassesFile=@file:demo.txt |

`antiDebug`、`antiEmulator`、`antiRoot`、`antiHook`、`antiVpn`、`antiProxy` 在开启 `rasp`（运行时应用自保护）后生效。

`vmpClassesFile` 用于上传定制 VMP 保护文件。官网提供了上传示例。配置前请核实文件内容格式及与 `vmp` 的搭配要求。
