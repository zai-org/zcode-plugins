# ipa-build（ZCode 插件）

把 iOS 源码 / `.app` / 已有 `.ipa` 编成可安装的 `.ipa`：内置 iPhoneOS 16.5 SDK 与 zsign，
Windows / Linux / macOS 通用，支持改 bundle id、重签名、证书签名。Android apk 也能改包名、
对齐、重签，或从 Java 源码编出 apk。**工具链默认放在非系统盘 `\zcode-toolchain`（Windows 自动选
非系统固定盘，可用 `IPA_HOME` 覆盖；macOS/Linux 默认 `~/.ipa-toolchain`），不占 C 盘空间；
缺原件时首次运行自动从上游固定提交下载并校验 sha256。**

改编自 [dsh-ipa-build](https://github.com/3783485207-cmd/dsh-ipa-build) v1.6.0（MIT），
入口脚本改为跨平台 Python 实现（`skills/ipa-build/scripts/ipa.py`）。

[English](./README.md)

## 原理

1. **交叉编译**：用 LLVM 的 `clang -target arm64-apple-ios<ver> -isysroot <iPhoneOS SDK> -fuse-ld=lld`
   直接把 `.m` / `.mm` / `.c` / `.cpp` 编成 arm64 Mach-O 可执行文件（没有 `swiftc` 时先把
   Swift / SwiftUI 转成 Objective-C / UIKit 再编）。
2. **组包**：按 `Payload/<Name>.app/` 目录结构写 `Info.plist`（从模板填充应用名、bundle id、
   最低系统版本），可选塞图标；`pack` 吃现成 `.app`，`resign` 吃 `.ipa`/`.app`。
3. **打包与签名**：zip 细节写成 `.ipa`；Windows 用 zsign（`-a` ad-hoc 或 `-k/-m/-p` 真证书签名），
   Linux/macOS 有 zsign 用 zsign，否则可用 ldid 兜底。`info` 自己解析 Mach-O 的
   `LC_CODE_SIGNATURE` SuperBlob 判断签名类型（CMS / ad-hoc / 没签）。
4. **APK 侧（apk.py）**：纯 Python 标准库解析二进制 `AndroidManifest.xml` / zip / APK Signature
   Scheme v1+v2，做改包名、zipalign 式 4 字节对齐、重签；`apk make` 才需要 JDK + aapt2 + d8。

## 依赖与副作用

- **运行时**：Python 3.9+（3.11 实测）。`build` 还需要 LLVM 的 `clang` 与 `ld64.lld`
  （依次查 `IPA_LLVM_BIN`、PATH、`C:\Program Files\LLVM\bin`、`IPA_HOME/llvm/bin`）。
  `pack` / `resign` / `info` / `apk` 不需要编译器。
- **网络**：本机没有工具链时，首次运行会从 jsDelivr 或 raw.githubusercontent.com 按上游固定提交
  `3355e34` 下载 iPhoneOS 16.5 SDK、zsign 与 Android 调试签名身份并校验 sha256。`apk make`
  会一次性下载 JDK 17、build-tools 34、platform-33 android.jar。带 p12 签名时 zsign 可能访问 OCSP。
- **写入文件**：仅限 `IPA_HOME`（默认非系统盘下的 `\zcode-toolchain`，含 `sdk/`、`bin/`、`vendor/`、`tmp/`）
  和你指定的 `-o` 输出路径；临时文件不落 C 盘。
- **无凭据**：密码只认 `IPA_CERT_PASSWORD` 或 `--password`，不落盘。

## 用法

安装后在 ZCode 里选中 `ipa-build` 技能，或直接运行：

```powershell
python "<skill-dir>/scripts/ipa.py" doctor
python "<skill-dir>/scripts/ipa.py" build <源码目录> --name MyApp --bundle-id com.you.myapp -o dist\MyApp.ipa
python "<skill-dir>/scripts/ipa.py" info dist\MyApp.ipa
python "<skill-dir>/scripts/ipa.py" pack MyApp.app -o dist\MyApp.ipa --bundle-id com.you.app2
python "<skill-dir>/scripts/ipa.py" resign old.ipa -o new.ipa
python "<skill-dir>/scripts/ipa.py" apk info app.apk
```

完整命令与参数见 `skills/ipa-build/SKILL.md`。

## 第三方组件与许可

插件自有代码 MIT（见 `LICENSE`）；第三方组件各自按自己的许可分发（见 `NOTICE`）：
ldid（AGPL-3.0）、libplist（LGPL-2.1）、zsign（按上游 GPL-3.0 声明）、iPhoneOS SDK（归 Apple）、
Android 调试签名身份（Android 标准调试证书）。
