# 签名参数与 Postman 配置：官方示例

示例核验于 2026-12-03。以下值仅供演示，实际请求使用已配置的服务地址和凭证。返回 [签名规则与差异](../signing.md)。 [官方签名指南](https://jiagu.360.cn/#/global/api/center)

## 参数定义表

| 原字段 | 类型 | 原说明 | 示例 |
| --- | --- | --- | --- |
| RequestPath | String | 请求：接口 | `/v1/enc/detail/android/662b4b43d2ba92006c9660b4` |
| Param | String | 请求：参数 | `param1=demo&param2=demo2&param3=demo3&param4=demo4&param5=demo5` |
| Body | String | 请求：body | 原表的示例值留空；指南要求默认空字符串 |
| Nonce | String | 公共参数：重放参数 | `171429564654810020` |
| Timestamp | String | 公共参数：时间戳 | `1714295646548` |
| ApiKey | String | 平台分配 | `xxxxxxxxxxxxxxxxx` |

## 地址组成表

原文地址模板：`{Scheme}://{Endpoint}/{RequestPath}?{Query}`。

| 字段 | 类型 | 原说明 | 示例 |
| --- | --- | --- | --- |
| Scheme | String | http 或 https，以部署为准 | `https` |
| Endpoint | String | 服务器域名或 IP，以部署为准 | `openapi.jiagu.360.cn` |
| RequestPath | String | 接口 | `/v1/enc/detail/android/662b4b43d2ba92006c9660b4` |
| Query | String | 查询参数 | `param1=demo&param2=demo2&param3=demo3&param4=demo4&param5=demo5` |

原文完整 URL 示例：

```text
https://openapi.jiagu.360.cn/v1/enc/detail/android/662b4b43d2ba92006c9660b4?param1=demo&param2=demo2&file=demo.apk
```

原文 Param 示例：

```text
param1=demo&param2=demo2&param3=demo3&param4=demo4&param5=demo5&file=demo.apk
```

这是两段不同的参数演示，不能将 URL 的参数集合与另一段 Param 混用后签名。正文使用 RequestPath、算法使用 RequestURI、凭证字段使用 ApiKey／Secret 的命名差异均已在签名规则页说明。当前服务的基础地址以 [HTTP](../openapi.md) 为准。

## Postman 变量与请求头

| 请求头 | 官方截图的值 |
| --- | --- |
| apiID | `{{api_id}}` |
| sign | `{{sign}}` |
| nonce | `{{nonce}}` |
| timestamp | `{{timestamp}}` |

全局／环境变量名为 `api_id`、`api_key`。脚本读取 Globals 的 `api_key`，写入 Environment 的 sign／nonce／timestamp；环境截图把 api_id／api_key 填在 Environment，应按所用脚本统一实际作用域。Content-Type、Content-Length、Host、boundary 等由客户端按请求生成，不照抄截图中由客户端计算的值。

算法、文件名签名规则、已替换明文密钥的签名演示及脚本入口见 [签名规则](../signing.md)。
