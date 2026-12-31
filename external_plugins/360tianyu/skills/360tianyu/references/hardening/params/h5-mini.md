# 小程序（mini）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 适用文件类型 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- | --- |
| `cff` | Integer | 否 | js,zip | 控制流平坦化 <br>1：为默认模式<br>2：是自适应模式 | 1 |
| `dp` | Integer | 否 | js,zip | 启用反调试 | 1 |
| `dco` | Integer | 否 | js,zip | 启用防控制台输出 | 1 |
| `strae` | Integer | 否 | js,zip | 启用字符串数组化混淆编码 <br>1：safe(安全模式)<br>2：performance(性能模式)<br>3：hybrid（混合模式）<br>4：size_first(体积优先模式) | 2 |
| `uni` | Integer | 否 | js,zip | 启用Unicode编码功能 | 1 |
| `ing` | Integer | 否 | js,zip | 启用标识符混淆模式功能<br>0：为默认模式<br>2：是简化模式 | 2 |
| `seed` | Integer | 否 | js,zip | 启用混淆结果随机化功能<br>0：关闭混淆结果差异化<br>1：开启混淆结果差异化 | 1 |
| `pwl` | File | 否 | js,zip | 启用保护白名单功能 | pwl=@file:Demo.txt |
| `tc` | String | 是 | js,zip | wechat：微信小程序/小游戏（WebGL）<br> ali：支付宝小程序 | wechat |
| `bet` | Integer | 否 | js,zip | 二元表达式转换 | 1 |

本表“适用文件类型”来自原字段 suffix，表示输入文件格式，不是路径的业务 suffix。路径仍为 `h5/standard` 或 `h5/mini`。

tc 必填，取 wechat／ali；ing 的默认模式值原文为 0，与 standard 表的 1 不同，不能跨表复用。
