# Java（jar）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `invokeDynamic` | Integer | 否 | 启用方法调用隐藏保护 | 1 |
| `stringEncryption` | Integer | 否 | 启用字符串加密 | 1 |
| `stringEncryptionHidden` | Integer | 否 | 启用字符串加密隐藏 | 1 |
| `flowObfuscation` | Integer | 否 | 启用控制流混淆 | 1 |
| `numberObfuscation` | Integer | 否 | 启用整数混淆 | 1 |
| `lineNumberRemover` | Integer | 否 | 启用去除调试信息 | 1 |
