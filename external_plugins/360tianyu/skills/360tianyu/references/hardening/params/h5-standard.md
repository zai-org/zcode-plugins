# H5（standard）加固参数

接口资料核验于 2026-12-03。返回 [索引](../index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

以下字段用于 [启动加固](../start.md) 的 multipart 请求。示例值不代表默认值；未选择的可选项应省略，不自动将所有 Integer 参数设为 1。File 表示文件上传字段，发送的文件名参与签名。

| 字段 | 类型 | 必填 | 适用文件类型 | 说明 | 官方示例值 |
| --- | --- | --- | --- | --- | --- |
| `cff` | Integer | 否 | js,zip,apk,ipa | 控制流平坦化 <br>1：为默认模式<br>2：是自适应模式 | 1 |
| `dp` | Integer | 否 | js,zip,apk,ipa | 启用反调试 | 1 |
| `dco` | Integer | 否 | js,zip,apk,ipa | 启用防控制台输出 | 1 |
| `sp` | Integer | 否 | js,apk,ipa | 启用防格式化 | 1 |
| `iri` | Integer | 否 | js,apk,ipa | 禁用require语句兼容 | 1 |
| `strae` | Integer | 否 | js,apk,ipa | 启用字符串数组化混淆编码 <br>1：safe(安全模式)<br>2：performance(性能模式)<br>3：hybrid（混合模式）<br>4：size_first(体积优先模式) | 2 |
| `uni` | Integer | 否 | js | 启用Unicode编码功能 | 1 |
| `hp` | Integer | 否 | js,zip,apk,ipa | 启用HTML保护功能 | 1 |
| `ing` | Integer | 否 | js,zip,apk,ipa | 启用标识符混淆模式功能 <br>1：为默认模式<br>2：是简化模式 | 2 |
| `seed` | Integer | 否 | js,zip,apk,ipa | 启用混淆结果随机化功能 <br>0：关闭混淆结果差异化<br>1：开启混淆结果差异化 | 1 |
| `vmp` | Integer | 否 | js,zip,apk,ipa | 启用VMP保护功能 | 1 |
| `vmpl` | File | 否 | js | 启用VMP保护排除功能<br>（必传vmp） | vmpl=@file:Demo.txt |
| `vmpe` | File | 否 | js | 启用VMP保护锁定功能<br>（必传vmp） | vmpe=@file:Demo.txt |
| `pwl` | File | 否 | js,zip,apk,ipa | 启用保护白名单功能 | pwl=@file:Demo.txt |
| `dl` | File | 否 | js,zip,apk,ipa | 上传域名配置文件，将 JavaScript 的运行范围限制在指定域名 | dl=@file:Demo.txt |
| `tc` | String | 是 | js,zip,apk,ipa | standard：标准JS项目。包括一般Web网站中嵌入的JS和一般Web应用。部分适用于 H5 APK 和 H5 IPA。<br>apk：H5 APK工程。当传入的文件是apk时将强制使用此兼容性设置。对于zip和单JS文件，选择此类型意味着被上传的文件是H5 APK工程中的一部分。 <br>ipa：H5 IPA工程。当传入的文件是ipa时将强制使用此兼容性设置。对于zip和单JS文件，选择此类型意味着被上传的文件是H5 IPA工程中的一部分。<br>jsrn：React-Native JS工程。<br>harmony：使用FA架构构建的鸿蒙应用，包格式必须为hap。对于zip和单JS文件，选择此类型意味着被上传的文件是Harmony工程中的一部分。 | `js`（与取值说明冲突，见下方提交要点） |
| `tok` | Integer | 否 | js,zip,apk,ipa | 对象属性名保护 | 1 |
| `bet` | Integer | 否 | js,zip,apk,ipa | 二元表达式转换 | 1 |

本表“适用文件类型”来自原字段 suffix，表示输入文件格式，不是路径的业务 suffix。路径仍为 `h5/standard` 或 `h5/mini`。

## 提交要点

- `tc` 必填，按上表选择与项目类型对应的值。标准 Web 项目可提交 `tc=standard`。
- `dl` 为可选的文件字段，`Demo.txt` 是示例文件名。API 中心的文件填写说明不完整。需要启用时，先向三六零天御确认文件内容格式及支持范围，再上传配置文件。未启用时省略 `dl`。 [三六零天御 H5 加固功能说明](https://bbs.360.cn/thread-16071557-1-1.html)
- 选择 `vmpl` 或 `vmpe` 时，同时提交 `vmp`。
