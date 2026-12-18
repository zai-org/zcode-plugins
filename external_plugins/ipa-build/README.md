# ipa-build (ZCode plugin)

Build an installable `.ipa` from iOS sources, a `.app` bundle, or an existing `.ipa`.
Ships an iPhoneOS 16.5 SDK and zsign; works on Windows, macOS and Linux and supports
re-tagging the bundle id, resigning, and signing with a real certificate. It also
renames, aligns and resigns Android APKs (and can compile one from Java sources).
The toolchain lives on `<non-system drive>:\zcode-toolchain` on Windows (override with `IPA_HOME`;
on macOS/Linux `~/.ipa-toolchain`), so it never eats C: space; missing vendor files are fetched
from a pinned upstream commit and verified by sha256 on first use.

Adapted from [dsh-ipa-build](https://github.com/3783485207-cmd/dsh-ipa-build) v1.6.0 (MIT).
The entry point is a cross-platform Python implementation (`skills/ipa-build/scripts/ipa.py`).

[中文说明](./README_CN.md)

## How it works

1. **Cross-compile**: `clang -target arm64-apple-ios<ver> -isysroot <iPhoneOS SDK> -fuse-ld=lld`
   turns `.m/.mm/.c/.cpp` into an arm64 Mach-O executable (Swift/SwiftUI sources are first
   converted to Objective-C/UIKit when no `swiftc` is available).
2. **Bundle**: build `Payload/<Name>.app/` with an `Info.plist` filled from the template
   (app name, bundle id, minimum iOS, optional icon). `pack` takes an existing `.app`;
   `resign` takes an `.ipa` or `.app`.
3. **Archive and sign**: zipped into `.ipa`; Windows signs with the bundled `zsign.exe`
   (`-a` ad-hoc or `-k/-m/-p` certificate), Linux/macOS use zsign or ldid.
   `info` parses the Mach-O `LC_CODE_SIGNATURE` SuperBlob to report CMS / ad-hoc / unsigned.
4. **Android side (`apk.py`)**: pure Python stdlib parsing of binary `AndroidManifest.xml`,
   zip alignment and APK Signature Scheme v1+v2 for rename / align / sign; `apk make`
   needs JDK + aapt2 + d8.

## Requirements and side effects

- **Runtime**: Python 3.9+ (3.11 tested). `build` also needs LLVM `clang` + `ld64.lld`
  (found via `IPA_LLVM_BIN`, PATH, `C:\Program Files\LLVM\bin` or `IPA_HOME/llvm/bin`).
  `pack` / `resign` / `info` / `apk` do not need a compiler.
- **Network**: first run without a local toolchain downloads the iPhoneOS 16.5 SDK, zsign and
  Android debug signing identity from jsDelivr or raw.githubusercontent.com (pinned upstream
  commit `3355e34`) and verifies sha256. `apk make` downloads JDK 17, build-tools 34 and
  platform-33 android.jar once. `resign`/`pack`/`build` with a p12 reads only the files you
  pass; zsign may contact OCSP when using a real certificate.
- **Files written**: only under `IPA_HOME` (default `<non-system drive>:\zcode-toolchain` on
  Windows: `sdk/`, `bin/`, `vendor/`, `tmp/`), plus your `-o` output path. Temp files never touch C:.
- **No credentials**: passwords come from `IPA_CERT_PASSWORD` or `--password`; nothing is stored.

## Usage

After installing in ZCode, pick the `ipa-build` skill, or run directly:

```powershell
python "<skill-dir>/scripts/ipa.py" doctor
python "<skill-dir>/scripts/ipa.py" build <src> --name MyApp --bundle-id com.you.myapp -o dist\MyApp.ipa
python "<skill-dir>/scripts/ipa.py" info dist\MyApp.ipa
python "<skill-dir>/scripts/ipa.py" pack MyApp.app -o dist\MyApp.ipa --bundle-id com.you.app2
python "<skill-dir>/scripts/ipa.py" resign old.ipa -o new.ipa
python "<skill-dir>/scripts/ipa.py" apk info app.apk
```

Full command and option reference: `skills/ipa-build/SKILL.md`.

## Third-party components and licenses

Plugin code is MIT (see `LICENSE`). Bundled/fetched third-party pieces keep their own terms
(see `NOTICE`): ldid (AGPL-3.0), libplist (LGPL-2.1), zsign (GPL-3.0 per upstream),
iPhoneOS SDK (Apple), Android debug key/cert (standard Android debug identity).
