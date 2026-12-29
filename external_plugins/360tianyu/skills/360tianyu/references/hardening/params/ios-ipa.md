# iOS（ipa）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- |
| `shot` | Integer | 否 | 截屏检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `record` | Integer | 否 | 录屏检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `escape` | Integer | 否 | 越狱检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `proxy` | Integer | 否 | 代理检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `airplay` | Integer | 否 | 投屏检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `code` | Integer | 否 | 代码完整性校验 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `vpn` | Integer | 否 | VPN检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `location` | Integer | 否 | 虚拟定位检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `memory` | Integer | 否 | 内存保护检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `simulator` | Integer | 否 | 模拟器检测 <br>单选项 <br>1：为弹窗提醒 <br>2：为程序退出 <br>3：为弹窗提醒并退出 <br>4：为Toast提示并退出 | 2 |
| `obfuscation` | Integer | 否 | 开启符号保护功能 | 1 |
| `info` | Integer | 否 | 开启App信息签名检测功能 | 1 |
| `debug` | Integer | 否 | 开启反调试检测功能 | 1 |
| `clipboard` | Integer | 否 | 开启剪贴板保护功能 | 1 |
| `injection` | Integer | 否 | 动态库注入检测 | 1 |
| `back` | Integer | 否 | 开启应用进入后台时的界面模糊功能 | 1 |
| `logs` | Integer | 否 | 开启日志信息保护功能 | 1 |
| `serviceResource` | File | 否 | 资源文件保护 | serviceResource=@file:demo.json |
| `data` | Integer | 否 | 开启本地数据保护功能 | 1 |
| `analyse` | Integer | 否 | 开启数据分析功能 | 1 |

shot／record／escape／proxy／airplay／code／vpn／location／memory／simulator 的 1–4 是提醒／退出策略，不是普通布尔开关。
