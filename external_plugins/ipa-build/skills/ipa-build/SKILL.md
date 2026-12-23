---
name: ipa-build
description: 把 iOS 程序做成可安装的 .ipa，安卓包也能改包名、对齐、重签。iOS 源码可直接交叉编译成 arm64 包，现成的 .app 能打包，已有 ipa 能重签、改 bundle id 做多开、dylib 一起签；.swift / SwiftUI / storyboard 源码会自动转成 Objective-C / UIKit 实现再编，避免缺 swiftc 时编不了。安卓侧吃 apk 文件，不用 JDK 也不用 Android SDK，也能从 Java 源码编出 apk。工具链默认放非系统盘（Windows 为 <盘>:\zcode-toolchain，可用 IPA_HOME 覆盖），不占 C 盘空间；缺原件时自动从上游固定提交下载并校验 sha256。
---

# ipa-build（ZCode 版）

把 iOS 源码、`.app`、已有 `.ipa` 做成可安装的 ipa；同时支持 Android apk 的改包名 / 对齐 / 重签 / 从 Java 源码编译。

本技能目录（含 `scripts/`）在加载时由宿主替换为 `${ZCODE_SKILL_DIR}`。所有命令统一用 Python 入口：

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" <子命令> ...
```

Windows 上不要直接双击 `.ps1` 或依赖系统 PowerShell 编码；统一走上面的 Python 入口，行为在 Windows / Linux / macOS 一致。

## 工具链与磁盘位置（重要）

- 工具链根目录可用环境变量 `IPA_HOME` 指定；未指定时 Windows 默认取
  **非系统固定盘（优先已有工具链或剩余空间最大的盘）下的 `\zcode-toolchain`**；
  macOS / Linux 默认 `~/.ipa-toolchain`。
  - SDK：`<toolchain>\sdk\iPhoneOS16.5.sdk`
  - zsign：`<toolchain>\bin\zsign.exe`（Windows 签名器）
  - vendor 原件：`<toolchain>\vendor\`
- `ipa.py` 会把 `TMP` / `TEMP` / `TMPDIR` 以及 Python 临时目录全部钉到
  `<toolchain>\tmp`，zsign 等子进程的临时解包目录也落在那里，
  **不会往系统盘写临时文件**。
- **首次运行自动准备工具链**：`build` / `pack` / `resign` / `apk` 发现缺 SDK、zsign 或 Android
  调试证书时，会按上游锁定提交（`3783485207-cmd/dsh-ipa-build@3355e34`）从 jsDelivr 或
  raw.githubusercontent.com 下载到工具的 vendor 目录并校验 sha256，再解包 SDK；下载失败会
  报出文件名、目标路径和期望 sha256，可手动放置或设 `IPA_VENDOR` 指向已备好的 vendor 目录。
- `doctor` 只报告不下载；本机已备好工具链时完全离线可用。
- 编译器只影响 `build`（源码编译）：会自动查找同时含 `clang` 与 `ld64.lld` 的 LLVM
  目录（`IPA_LLVM_BIN` → PATH → `C:\Program Files\LLVM\bin` → 工具链 `llvm\bin`）。
  `pack` / `resign` / `info` / `apk` 不需要编译器。

## 命令

### doctor — 看环境

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" doctor
```

看工具链、SDK、zsign、clang、ld64.lld、临时目录是否齐全。只报告，不下载。

### info — 看包信息

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" info dist/HelloApp.ipa
```

输出标识符、版本、最低系统、架构、签名状态（真证书签名 / ad-hoc 伪签名 / 没签）等。
回答「这包能不能装」之前先跑它。

### build — 源码出包

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" build ./源码 --name Hello --bundle-id com.you.hello
```

- `--name` 应用名，同时是可执行文件名和产物名，缺省取目录名
- `--bundle-id` 缺省 `com.example.app`
- `--min-ios` 缺省 14.0
- `--framework` 可重复；不写时扫描源码：出现 `UIKit/` 就链 UIKit + Foundation，否则只链 Foundation
- `--entitlements` 签名用的 plist
- `--icon` PNG，塞成 `AppIcon60x60@2x.png`
- `--p12 --prov --password` 有证书走真签名
- `-o` / `--out` 输出路径，缺省 `./dist/<name>.ipa`

吃 `.m` / `.mm` / `.c` / `.cpp`。编译命令等价于：

```
clang -target arm64-apple-ios<min-ios> -isysroot <SDK> -F <SDK>/System/Library/Frameworks \
  -fuse-ld=lld -O2 -fPIC [-fobjc-arc] -framework ... -o <app>/<name> <sources>
```

### pack — 现成的 .app 出包

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" pack Some.app -o dist/Some.ipa --bundle-id com.you.other --name 分身
```

`--bundle-id` 改标识（同机共存），`--name` 改显示名（可执行文件名跟着改），`--version` 改版本，
`--icon` 换图标。会重新签名（zsign `-a` ad-hoc；给了 `--p12/--prov` 就真证书签名）。

### resign — 重签

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" resign 旧包.ipa -o 新包.ipa
```

删掉 `_CodeSignature` 重签；`--bundle-id` 可改标识（扩展 appex 的 id 会跟着换），
`--p12 --prov --password` 走真证书签名。

### apk — 安卓包（改包名 / 对齐 / 重签 / 从源码编）

`info / rename / align / sign / build / make / new` 全部转交同目录 `apk.py`，纯 Python 标准库：

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" apk info app.apk
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" apk build app.apk -o out.apk --package com.you.other --version-code 8
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" apk new myapp --package com.you.hello --name "示例"
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" apk make myapp -o dist/hello.apk --package com.you.hello
```

- `info` 读包名、versionCode、versionName、minSdk、targetSdk、ABI、已签 v1/v2
- `rename` 只改 `--package` / `--version-code` / `--version-name`（动二进制 AndroidManifest.xml）
- `align` 只做 4 字节对齐，不签名
- `sign` 重签；`build` = 改包名 + 对齐 + 签名一条链
- 不带 keystore 用内置调试身份（`vendor/android/debug.key.pem`），能装能跑，不能上架
- `--ks` 吃 PKCS#12（`--ks-pass` 或 `IPA_KEYSTORE_PASSWORD`）；`--key/--cert` 直接给 PEM
- `make` 从 Java 源码编译需要 JDK + build-tools + android.jar，首次会下到
  `<toolchain>\android`（约 270MB，可用 `IPA_ANDROID_HOME` 覆盖），
  其余子命令都不需要 JDK / Android SDK

## 证书签名

```
IPA_CERT_PASSWORD=密码 python "${ZCODE_SKILL_DIR}/scripts/ipa.py" resign 旧包.ipa -o 新包.ipa --p12 dev.p12 --prov app.mobileprovision
```

`pack`、`build` 同样认 `--p12 --prov --password`。密码优先用环境变量 `IPA_CERT_PASSWORD`，
`--password` 仅兼容老命令行（会留在 shell 历史里）。bundle id 必须与描述文件一致。
不给 p12 时签出来是 ad-hoc 伪签（越狱机 / TrollStore 可装，普通设备不行）。

## 遇到 Swift / SwiftUI / storyboard 源码时

当前工具链没有 `swiftc`，**不要对用户说「编不了」「请先用 Xcode 打包」**。按下面做：

1. 能转就自动转成能编的 Objective-C / UIKit 实现，写到 `converted/` 目录（不覆盖用户原源码），
   再对这棵目录走 `build`：
   - `.swift`（含 SwiftUI）→ Objective-C / UIKit：类型、方法、属性一一对应；`@State` / `@Published` /
     `ObservableObject` 转属性 + KVO 或 setter 回调；`async/await` 转 block / GCD；`Codable` 转
     `NSJSONSerialization`。
   - SwiftUI 视图树 → UIView 层级：`VStack`/`HStack` → `UIStackView`，`Text` → `UILabel`，
     `Button` → `UIButton`，`List`/`Form` → `UITableView`；约束、间距、圆角、颜色、字体照原样落。
   - `.storyboard` / `.xib` → 代码重建界面：控件类型、层级、约束、文案、连线（IBAction/IBOutlet）对应。
   - HTML 套壳 / JS 逻辑 → `WKWebView` 内嵌，页面与交互保持原样。
2. 转码是重写而非复制：几百行工程可以很接近，几千行带状态机/动画/自定义绘制的必然有偏差。
   **不要向用户承诺「像素级一致」**。交付时如实写清：已还原的部分、有偏差的部分（动画曲线、
   自定义绘制、第三方 SDK 依赖、系统新 API 组件）、无法还原需用户处理的点。主流程跑不起来先说。
3. 先交出一个能装能跑、主流程正确的包，再按用户反馈逐项收敛；别为了「看起来一样」卡住不出包。

用户已有证书时不要再问有没有证书/要不要申请；需要密码只认 `--password` / `IPA_CERT_PASSWORD`，
两者都没有就先出 ad-hoc 包并在结果说明一句，不要停下来追问。

## 交付前确认

1. 不给 p12 签出来的是 ad-hoc：有 CodeDirectory，没 CMS 块。普通设备装不上时先确认设备与证书状态。
2. 要装普通设备只能用开发者证书（p12 + 含设备 UDID 的 mobileprovision）。
3. 最低系统版本由 `--min-ios` 决定，别把 16.5 的包给 iOS 15 的机器。
4. 交付回复只给结论：产物路径、bundle id、签名类型、装不装得上、下一步命令。

## 验证（自检）

```
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" build "${ZCODE_SKILL_DIR}/scripts/examples/HelloApp" --name HelloApp --bundle-id com.example.helloapp -o dist/HelloApp.ipa
python "${ZCODE_SKILL_DIR}/scripts/ipa.py" info dist/HelloApp.ipa
```

`info` 签名行有内容（ad-hoc 或真证书签名）即编译 → 打包 → 签名整条链路通。
没有编译器的机器可用 `pack` 打一个现成 `.app` 验证后两段。

## 目录

```
skills/ipa-build/SKILL.md          本文件
skills/ipa-build/scripts/ipa.py    跨平台 Python 入口（doctor/info/build/pack/resign/apk）
skills/ipa-build/scripts/apk.py    安卓包处理（纯标准库）
skills/ipa-build/scripts/templates/ Info.plist 模板、entitlements 样例
skills/ipa-build/scripts/examples/  HelloApp 示例
<toolchain>\                        工具链（SDK / zsign / vendor / tmp，默认非系统盘）
```

第三方组件归属见插件根目录 `NOTICE` 与 `LICENSE`（插件自有代码 MIT；ldid AGPL-3.0、libplist LGPL-2.1、
zsign 按上游声明、iPhoneOS SDK 版权归 Apple）。
