# 请求签名

接口资料核验于 2026-12-03。公共请求头见 [HTTP](openapi.md)。返回 [总索引](index.md)。 [官方「签名指南」](https://jiagu.360.cn/#/global/api/center)

## 目录

- [构造规则](#构造规则)
- [生成与检查时间戳](#生成与检查时间戳)
- [保留的文档差异](#保留的文档差异)
- [Postman 快速开始与离线示例](#postman-快速开始与离线示例)

## 构造规则

```text
sign = MD5(RequestURI + Param + Body + Nonce + Timestamp + Secret)
```

按顺序直接拼接，不加入分隔符；使用 UTF-8 编码，并将 MD5 摘要输出为小写十六进制字符串（与官方 CryptoJS 示例一致）。`Secret` 即当前分类的 APIKey，仅在本地使用。

| 部分 | 规则及原文示例信息 |
| --- | --- |
| `RequestURI` | URL 的 path，不含 scheme、域名、`?query`；官方脚本使用 `pm.request.url.getPath()` |
| `Param` | 实际发送的查询参数及表单参数，按名称排序；排除 sign、禁用项；无参数为空串 |
| 文件字段 | 用发送的文件名而非本地路径／文件字节参与签名，如 `file=demo.apk&vmp=vpm.txt` |
| `Body` | 当前指南写明暂不涉及，默认空字符串；不能据此自行将 JSON 对象加入原文 |
| `Nonce` | 与本次请求头相同，并发唯一；官方举例 `171429564654810020` |
| `Timestamp` | 与本次请求头相同，Unix 毫秒字符串；官方举例 `1714295646548` |

文字规范要求：参数按名称字母顺序排序 → 名称和值以 UTF-8 按 RFC 3986 编码 → 用 `=` 连接键值 → 用 `&` 连接各项，末尾无 `&`。未保留字符为 `A-Z a-z 0-9 - . _ ~`，空格编码为 `%20`。使用参数的原始值，不要对已编码的传输文本再次进行百分号编码。

对于没有查询参数或表单参数的 GET 请求及空请求体 POST 请求，`Param` 和 `Body` 均为空字符串。multipart 的文件名和所有实际发送的选项都必须纳入规范化参数；让 HTTP 库生成 boundary。签名和发送必须使用完全相同的路径、字段和值。

联调反馈记录了签名的 `Param` 遗漏已发送字段 `analyse=1` 时返回 `100201` 的情况。收到此码后，检查必填请求头，并逐项核对实际发送的表单字段和值是否都进入 `Param`。修正后重新计算签名。 [错误码](errors.md)

## 生成与检查时间戳

部分 macOS 环境中，自带的 `date +%s%3N` 会输出含 `3N` 的字符串。使用执行环境已有的毫秒时间函数生成 Unix 时间戳。若已有 Python 3.7 或更新版本，可运行下面的命令。

```sh
python3 -c 'import time; print(time.time_ns() // 1_000_000)'
```

签名前检查结果是否为 13 位数字（`0` 到 `9`），将同一字符串用于 `timestamp` 请求头和签名的 `Timestamp`。格式有误时，先重新生成时间戳再计算签名。联调反馈中，使用含字母 `N` 的时间戳时，服务端曾返回 `100001`。

## 保留的文档差异

1. **path 与完整 URL**：指南称 RequestPath 为完整地址，示例列出 Scheme／Endpoint／RequestPath／Query；算法及实际脚本用 path。路径示例 `/v1/enc/detail/android/662b4b43d2ba92006c9660b4`、域名 `openapi.jiagu.360.cn` 均属于签名演示，不作为当前业务端点。
2. **RFC 3986 与脚本**：文字要求编码，但原 Postman 脚本直接拼接未编码值。仅由 RFC 3986 未保留字符组成的参数不受这一差异影响；中文、空格、`+`、`&`、`%` 等参数必须依据当前服务联调确认编码方式，不能在计费任务上盲目尝试多套签名。
3. **nonce**：原脚本将时间戳同时作为 nonce，不能保证并发唯一。客户端应满足 1 分钟不重复的约束。
4. **重复键和 JSON**：原脚本用 Map 合并查询／表单，重复键会覆盖；数组、多文件同名字段、非空 JSON body 及特殊路径编码未给出统一规则，遇到这些输入应核实而非猜测。
5. **截图与代码**：环境变量截图在 Environment 中填写值，页面脚本却从 Globals 读取值；运行前统一变量作用域。脚本截图另含 `console.info(body)`，会输出包括 APIKey 的签名原文，不复制该调试日志；本地示例以页面展示的脚本为准。

## Postman 快速开始与离线示例

1. 由用户在本机将平台申请的 apiID、apiKey 配置到全局变量（原脚本实际读取 `api_key`）；两项实际值均不经聊天传递，不分享或导出含实际值的配置。见 [环境变量截图](../assets/signing-environment.png)。ZCode 的配置方式见 [凭证接入](credentials.md)，不要假定 Postman 变量自动供其他客户端使用。
2. 设置 `apiID`、`sign`、`nonce`、`timestamp` 请求头；动态值由 Pre-request 脚本填充。见 [请求头截图](../assets/signing-headers.png)。
3. 将 [官方页面示例脚本](examples/postman-pre-request.js) 放入 Pre-request，见 [脚本截图](../assets/signing-script.png)。脚本按原行为保留，使用前须处理上述差异；不要直接用作生产环境下的并发调用实现。

需要逐项对照参数类型、完整 URL、查询串和 Postman 变量时，读取 [签名原文示例值与配置](examples/signing-values.md)，普通调用无需加载。

官方签名示例将路径 `/v1/proxy/harmony/next`、包含文件名和 MD5 值的参数串、nonce、timestamp 及 Secret 依次拼接后计算 MD5。本地文档以示例标识替代原文中的明文 Secret，以下代码仅说明拼接方式；示例值不能用于实际调用：

```text
MD5("/v1/proxy/harmony/next" + "file=0914entry-default-signed.hap&md5=C9017CDC3B31C340586312E338820A24"
    + "" + "1728887929110" + "1728887929110" + "EXAMPLE_API_KEY")
```

签名失败查 `100164`；nonce 重复查 `100101`；时间窗异常查 `100102`。排障只记录字段名、阶段和 `rid`，不记录实际 API_ID、API_KEY、认证请求头或签名原文，也不输出其片段或摘要。读取凭证及签名均在受控执行工具内部完成，不先将值返回给 Agent。
