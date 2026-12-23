#!/usr/bin/env python3
"""ipa-build 入口（ZCode 适配版，跨平台 Python 实现）。

移植自 dsh-ipa-build v1.6.0 的 scripts/ipa（bash）与 scripts/ipa.ps1（PowerShell），
行为对齐，但把工具链与所有临时目录固定到 E 盘默认位置，不占用 C 盘空间。

子命令：
  doctor  看环境
  info    看 ipa / app 的标识、版本、架构、签名状态
  build   .m/.mm/.c/.cpp 源码交叉编译成 arm64 ipa
  pack    .app 打成 ipa，可改标识/显示名/版本/图标
  resign  已有 ipa / app 重签，可换 bundle id
  apk     安卓包：info / rename / align / sign / build / make / new（转交 apk.py）
"""

import argparse
import hashlib
import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from xml.sax.saxutils import escape

VERSION = "1.6.2"
SDK_SHA = "1d55ed9e66a37c0e6813c5be29df6f64f1ce448f58911a6cb87db07d5f6b8c58"
ZSIGN_SHA = "abc1087da5a410c42fdbb8e90049802c2cc6c03fcd0ebb6d5c315b17f6d26a87"
DEBUG_KEY_SHA = "d3b31b0a506537308316bb88d73642b0ea42978e50612dc1939da165993143d7"
DEBUG_CERT_SHA = "4dca3d39d78fc1abfe6a0cbcc6276806d731c8e634e3b73d6690b89cd0c4890b"
TOOLCHAIN_DIRNAME = "zcode-toolchain"
# 插件经市场安装时只带脚本，vendor 原件按上游固定 commit 下载并校验 sha256
UPSTREAM_REF = "3355e348e118c26c444bba72bc8315c5d37811b2"
UPSTREAM_REPO = "3783485207-cmd/dsh-ipa-build"
UPSTREAM_MIRRORS = (
    "https://cdn.jsdelivr.net/gh/%s@%s/vendor/{path}" % (UPSTREAM_REPO, UPSTREAM_REF),
    "https://raw.githubusercontent.com/%s/%s/vendor/{path}" % (UPSTREAM_REPO, UPSTREAM_REF),
)

HERE = os.path.dirname(os.path.abspath(__file__))


class IpaError(Exception):
    pass


def _die(msg):
    raise IpaError(msg)


def _win_fixed_drives():
    """枚举 Windows 本地固定磁盘（排除光驱/网络盘/subst 盘，非系统盘优先），返回 (盘符, 可用字节数)。"""
    import string
    drives = []
    system = (os.environ.get("SystemDrive") or "C:").rstrip("\\/:") + ":"
    fixed = None
    try:
        import ctypes
        fixed = ctypes.windll.kernel32.GetDriveTypeW
    except Exception:
        fixed = None
    for letter in string.ascii_uppercase:
        root = "%s:\\" % letter
        if fixed is not None:
            try:
                # DRIVE_FIXED == 3
                if fixed(ctypes.c_wchar_p(root)) != 3:
                    continue
            except Exception:
                pass
        if not os.path.isdir(root):
            continue
        try:
            free = shutil.disk_usage(root).free
        except OSError:
            continue
        drives.append((letter + ":", free, letter + ":" == system))
    drives.sort(key=lambda x: (x[2], -x[1]))
    return [(d, free) for d, free, _ in drives]


def _toolchain_home():
    env = os.environ.get("IPA_HOME")
    if env:
        return os.path.abspath(os.path.expanduser(env))
    if os.name == "nt":
        drives = _win_fixed_drives()
        # 1) 已经铺好的 <盘>:\zcode-toolchain 优先（无硬编码盘符）
        existing = []
        for d, free in drives:
            cand = d + "\\" + TOOLCHAIN_DIRNAME
            if os.path.isdir(os.path.join(cand, "vendor")) or os.path.isdir(os.path.join(cand, "sdk")):
                existing.append((free, cand))
        if existing:
            existing.sort(reverse=True)
            return existing[0][1]
        # 2) 否则放在剩余空间最大的非系统盘
        if drives:
            return drives[0][0] + "\\" + TOOLCHAIN_DIRNAME
        if os.environ.get("USERPROFILE"):
            return os.path.join(os.environ["USERPROFILE"], ".ipa-toolchain")
    return os.path.join(os.path.expanduser("~"), ".ipa-toolchain")


TC = _toolchain_home()
TMP_ROOT = os.path.join(TC, "tmp")
SDK_DIR = os.environ.get("IPA_SDK") or os.path.join(TC, "sdk", "iPhoneOS16.5.sdk")
VENDOR_DIR = os.environ.get("IPA_VENDOR") or os.path.join(TC, "vendor")


def _pin_temp_env():
    """所有子进程（zsign 等）的临时目录都钉在 E 盘工具链下。"""
    os.makedirs(TMP_ROOT, exist_ok=True)
    for k in ("TMP", "TEMP", "TMPDIR"):
        os.environ[k] = TMP_ROOT
    tempfile.tempdir = TMP_ROOT


def _child_env():
    env = os.environ.copy()
    env["TMP"] = TMP_ROOT
    env["TEMP"] = TMP_ROOT
    env["TMPDIR"] = TMP_ROOT
    env["IPA_HOME"] = TC
    return env


def _run(cmd, cwd=None, check=True, env=None):
    proc = subprocess.run(
        cmd,
        cwd=cwd,
        env=env or _child_env(),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
    )
    if proc.stdout:
        sys.stdout.write(proc.stdout)
    if check and proc.returncode != 0:
        _die("命令失败（%s）: %s" % (proc.returncode, " ".join(str(x) for x in cmd[:4])))
    return proc


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _check_sha(path, want, what):
    if not os.path.exists(path):
        return
    got = _sha256(path)
    if got != want:
        _die("%s 的 sha256 对不上（%s，应为 %s），文件被换过或没下全" % (what, got, want))


def _zsign_path():
    cand = os.environ.get("IPA_ZSIGN")
    if cand and os.path.isfile(cand):
        return cand
    for p in (
        os.path.join(TC, "bin", "zsign.exe"),
        os.path.join(TC, "bin", "zsign"),
        os.path.join(VENDOR_DIR, "zsign", "zsign.exe"),
    ):
        if os.path.isfile(p):
            return p
    return shutil.which("zsign") or shutil.which("zsign.exe")


def _ldid_path():
    if os.environ.get("IPA_LDID") and os.path.isfile(os.environ["IPA_LDID"]):
        return os.environ["IPA_LDID"]
    p = os.path.join(TC, "bin", "ldid")
    return p if os.path.isfile(p) else None


def _safe_extract_tar(archive, dest):
    os.makedirs(dest, exist_ok=True)
    with tarfile.open(archive, "r:*") as tf:
        members = tf.getmembers()
        base = os.path.abspath(dest)
        for m in members:
            target = os.path.abspath(os.path.join(dest, m.name))
            if not (target == base or target.startswith(base + os.sep)):
                _die("SDK 包里有越界路径: %s" % m.name)
        try:
            tf.extractall(dest, members=members, filter="data")
        except TypeError:
            tf.extractall(dest, members=members)


def _find_llvm_bin():
    """找一个同时带 clang 与 ld64.lld 的目录。"""
    exe_clang = "clang.exe" if os.name == "nt" else "clang"
    exe_lld = "ld64.lld.exe" if os.name == "nt" else "ld64.lld"
    cands = []
    if os.environ.get("IPA_LLVM_BIN"):
        cands.append(os.environ["IPA_LLVM_BIN"])
    c = shutil.which(exe_clang)
    if c:
        cands.append(os.path.dirname(c))
    cands.append(os.path.join(TC, "llvm", "bin"))
    if os.name == "nt":
        cands.extend([
            r"C:\Program Files\LLVM\bin",
            r"C:\Program Files (x86)\LLVM\bin",
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "LLVM", "bin"),
        ])
    seen = set()
    for d in cands:
        if not d:
            continue
        d = os.path.abspath(d)
        if d in seen:
            continue
        seen.add(d)
        if os.path.isfile(os.path.join(d, exe_clang)) and os.path.isfile(os.path.join(d, exe_lld)):
            return d
    return None


def _download_verified(path, sha, what):
    """按上游锁定的 mirror 列表下载 vendor 文件并校验 sha256；失败即删残件。"""
    import urllib.request
    dest = os.path.join(VENDOR_DIR, path)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for tmpl in UPSTREAM_MIRRORS:
        url = tmpl.format(path=path)
        part = dest + ".part"
        try:
            print("下载 %s（%s）..." % (what, url))
            req = urllib.request.Request(url, headers={"User-Agent": "ipa-build/1.6.1"})
            with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
                shutil.copyfileobj(r, f, length=1 << 20)
            got = _sha256(part)
            if got != sha:
                print("sha256 对不上（%s，应为 %s），换下一个源" % (got, sha))
                os.remove(part)
                continue
            os.replace(part, dest)
            return dest
        except Exception as e:
            print("下载失败: %s" % e)
            try:
                if os.path.exists(part):
                    os.remove(part)
            except OSError:
                pass
    _die("无法获取 %s。请检查网络，或手动把它放到 %s（sha256=%s），也可用 IPA_VENDOR 指向已备好的 vendor 目录。"
         % (what, dest, sha))


def _ensure_android_identity():
    """Android 调试签名身份（apk sign/build/make 用；缺失时从上游固定 commit 下载并校验）。"""
    _pin_temp_env()
    for fn, sha in (("debug.key.pem", DEBUG_KEY_SHA), ("debug.crt.pem", DEBUG_CERT_SHA)):
        p = os.path.join(VENDOR_DIR, "android", fn)
        if not os.path.isfile(p):
            _download_verified("android/" + fn, sha, "Android 调试签名身份 " + fn)
        else:
            _check_sha(p, sha, "vendor/android/" + fn)


def ensure_base():
    """SDK / zsign 铺到工具链目录；缺原件时从上游固定 commit 下载并校验。"""
    _pin_temp_env()
    os.makedirs(os.path.join(TC, "sdk"), exist_ok=True)
    os.makedirs(os.path.join(TC, "bin"), exist_ok=True)

    if not os.path.isdir(SDK_DIR):
        archive = os.path.join(VENDOR_DIR, "iPhoneOS16.5.sdk.tar.xz")
        if not os.path.isfile(archive):
            archive = _download_verified("iPhoneOS16.5.sdk.tar.xz", SDK_SHA, "iPhoneOS16.5 SDK")
        else:
            _check_sha(archive, SDK_SHA, "vendor/iPhoneOS16.5.sdk.tar.xz")
        print("解包 SDK（首次可能要一两分钟）...")
        _safe_extract_tar(archive, os.path.join(TC, "sdk"))
        if not os.path.isdir(SDK_DIR):
            _die("SDK 解包后目录不存在: %s" % SDK_DIR)

    zbin = os.path.join(TC, "bin", "zsign.exe")
    if not os.path.isfile(zbin):
        src = os.path.join(VENDOR_DIR, "zsign", "zsign.exe")
        if not os.path.isfile(src):
            src = _download_verified("zsign/zsign.exe", ZSIGN_SHA, "zsign.exe")
        else:
            _check_sha(src, ZSIGN_SHA, "vendor/zsign/zsign.exe")
        shutil.copy2(src, zbin)


# ------------------------------------------------------------------ plist

def _read_plist(path):
    """返回 (dict, fmt)；解析失败返回 (None, None)。"""
    if not os.path.isfile(path):
        return None, None
    try:
        with open(path, "rb") as f:
            head = f.read(6)
        fmt = plistlib.FMT_BINARY if head == b"bplist" else plistlib.FMT_XML
        with open(path, "rb") as f:
            return plistlib.load(f), fmt
    except Exception:
        return None, None


def _write_plist(path, data, fmt):
    with open(path, "wb") as f:
        plistlib.dump(data, f, fmt=fmt or plistlib.FMT_XML)


def _plist_get(app, key):
    d, _ = _read_plist(os.path.join(app, "Info.plist"))
    if not d:
        return ""
    v = d.get(key, "")
    return "" if v is None else str(v)


def _plist_set(app, pairs, strict=False):
    p = os.path.join(app, "Info.plist")
    d, fmt = _read_plist(p)
    if d is None:
        if strict:
            _die("Info.plist 读不出来或格式损坏（%s）" % p)
        return
    for k, v in pairs.items():
        d[k] = v
    _write_plist(p, d, fmt)


MACHO_MAGICS = (
    0xFEEDFACE, 0xFEEDFACF, 0xCEFAEDFE, 0xCFFAEDFE,
    0xBEBAFECA, 0xBFBAFECA, 0xCAFEBABE, 0xCAFEBABF,
)


def _is_macho(path):
    try:
        if os.path.getsize(path) < 8:
            return False
        with open(path, "rb") as f:
            head = f.read(8)
        m = struct.unpack("<I", head[:4])[0]
        if m in (0xBEBAFECA, 0xBFBAFECA):
            nfat = struct.unpack(">I", head[4:8])[0]
            if nfat > 20:
                return False
        elif m in (0xCAFEBABE, 0xCAFEBABF):
            nfat = struct.unpack("<I", head[4:8])[0]
            if nfat > 20:
                return False
        return m in MACHO_MAGICS
    except Exception:
        return False


def _find_exe(app):
    e = _plist_get(app, "CFBundleExecutable")
    if e and os.path.isfile(os.path.join(app, e)):
        return e
    base = os.path.basename(app.rstrip("/\\"))
    prefer = [base[:-4]] if base.endswith(".app") else []
    names = sorted(os.listdir(app))
    cand = [n for n in prefer if n in names] + [n for n in names if n not in prefer]
    for name in cand:
        p = os.path.join(app, name)
        if os.path.isfile(p) and _is_macho(p):
            return name
    return e or None


def _find_app(root):
    if not root or not os.path.isdir(root):
        return None
    hits = []
    for b, ds, _ in os.walk(root):
        for d in ds:
            if d.endswith(".app"):
                hits.append(os.path.join(b, d))
    if not hits:
        return None
    hits.sort(key=lambda p: (p.count(os.sep), len(p)))
    return hits[0]


# ------------------------------------------------------------- Mach-O 报告

_CPU = {
    16777228: "arm64",
    16777223: "x86_64",
    12: "armv7",
    7: "i386",
    16777222: "arm64_32",
}


def _macho_report(path):
    """返回 (架构, 签名状态)。算法与上游 scripts/ipa 内嵌 Python 一致。"""
    try:
        fh = open(path, "rb")
    except Exception as e:
        return "读不了", "读不了(%s)" % e
    try:
        fh.seek(0, 2)
        size = fh.tell()

        def rd(off, n, endian):
            if off is None or off < 0 or off + n > size:
                return None
            fh.seek(off)
            raw = fh.read(n)
            if len(raw) != n:
                return None
            fmt = (">" if endian == "be" else "<") + ("I" if n == 4 else "Q")
            return struct.unpack(fmt, raw)[0]

        def sig_state(base):
            raw = rd(base, 4, "le")
            if raw in (0xFEEDFACF, 0xFEEDFACE):
                endian = "le"
            elif raw in (0xCEFAEDFE, 0xCFFAEDFE):
                endian = "be"
            else:
                return None
            magic = rd(base, 4, endian)
            if magic == 0xFEEDFACF:
                hsz = 32
            elif magic == 0xFEEDFACE:
                hsz = 28
            else:
                return None
            ncmds = rd(base + 16, 4, endian)
            sizeofcmds = rd(base + 20, 4, endian)
            if ncmds is None or sizeofcmds is None or ncmds > 4096 or sizeofcmds > 1048576:
                return None
            pos, end = base + hsz, base + hsz + sizeofcmds
            sigoff = None
            while pos + 8 <= end and pos + 8 <= size:
                cmd, cmdsz = rd(pos, 4, endian), rd(pos + 4, 4, endian)
                if cmdsz is None or cmdsz < 8:
                    break
                if cmd == 0x1D and pos + 16 <= size:
                    dataoff = rd(pos + 8, 4, endian)
                    if dataoff is not None:
                        sigoff = base + dataoff
                pos += cmdsz
            if sigoff is None or sigoff + 12 > size:
                return None
            if rd(sigoff, 4, "be") != 0xFADE0CC0:
                return None
            count = rd(sigoff + 4, 4, "be") or 0
            types = [rd(sigoff + 8 + i * 8, 4, "be") for i in range(min(count, 20))]
            if 0x10000 in types:
                return "cms"
            if 0 in types:
                return "adhoc"
            return None

        FAT = {
            0xBEBAFECA: ("be", 20),
            0xBFBAFECA: ("be", 32),
            0xCAFEBABE: ("le", 20),
            0xCAFEBABF: ("le", 32),
        }
        magic = rd(0, 4, "le")
        archs = []
        sig = None
        if magic in (0xFEEDFACE, 0xFEEDFACF):
            archs = [_CPU.get(rd(4, 4, "le"), "?")]
            sig = sig_state(0)
        elif magic in (0xCEFAEDFE, 0xCFFAEDFE):
            archs = [_CPU.get(rd(4, 4, "be"), "?")]
            sig = sig_state(0)
        elif magic in FAT:
            endian, ent_size = FAT[magic]
            nfat = rd(4, 4, endian) or 0
            if nfat <= 20:
                for i in range(nfat):
                    e = 8 + i * ent_size
                    if e + ent_size > size:
                        break
                    archs.append(_CPU.get(rd(e, 4, endian), "?"))
                    off = rd(e + 8, 8 if ent_size == 32 else 4, endian)
                    if off is not None and off < size:
                        st = sig_state(off)
                        if st == "cms" or (st and sig is None):
                            sig = st
            else:
                archs = ["不是 Mach-O"]
        else:
            archs = ["不是 Mach-O"]
        label = {
            "cms": "真证书签名（有 CMS）",
            "adhoc": "ad-hoc 伪签名（只有 CodeDirectory）",
            None: "没签",
        }[sig]
        arch_label = "+".join(archs) or "?"
        return arch_label, label
    finally:
        fh.close()


# ------------------------------------------------------------------- zip

def _zip_dir(root, out):
    os.makedirs(os.path.dirname(os.path.abspath(out)) or ".", exist_ok=True)
    if os.path.exists(out):
        os.remove(out)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for b, ds, fs in os.walk(root):
            rel_dir = os.path.relpath(b, root)
            for d in ds:
                p = os.path.join(b, d)
                arc = d if rel_dir == "." else rel_dir.replace(os.sep, "/") + "/" + d
                # 目录条目本身不写内容，保留符号链接目录不展开
                if not os.path.islink(p):
                    z.writestr(arc.rstrip("/") + "/", b"")
            for f in fs:
                p = os.path.join(b, f)
                rel = os.path.relpath(p, root)
                arc = rel.replace(os.sep, "/")
                if os.path.islink(p):
                    # zip 符号链接：写链接目标内容
                    try:
                        z.write(p, arc)
                    except OSError:
                        continue
                elif os.path.isfile(p):
                    z.write(p, arc)


def _unzip_to(ipa_path, dest):
    os.makedirs(dest, exist_ok=True)
    with zipfile.ZipFile(ipa_path) as z:
        base = os.path.abspath(dest)
        for info in z.infolist():
            target = os.path.abspath(os.path.join(dest, info.filename))
            if not (target == base or target.startswith(base + os.sep)):
                _die("ipa 里有越界路径: %s" % info.filename)
        z.extractall(dest)


# ------------------------------------------------------------------ 签名

def _get_pass(cli):
    if cli:
        print("提示：--password 会留在命令历史和进程列表里，建议改用环境变量 IPA_CERT_PASSWORD")
        return cli
    return os.environ.get("IPA_CERT_PASSWORD") or ""


def _sign_ipa(in_ipa, out_ipa, p12, prov, password, ent):
    """有 p12 走 zsign 真证书签名，没 p12 走 zsign -a ad-hoc。"""
    zsign = _zsign_path()
    if not zsign:
        _die("没有 zsign，无法签名。请确认工具链 %s 完整，或设置环境变量 IPA_ZSIGN 指向 zsign。" % TC)
    parent = os.path.dirname(os.path.abspath(out_ipa))
    if parent:
        os.makedirs(parent, exist_ok=True)
    args = [zsign]
    if p12:
        if not os.path.isfile(p12):
            _die("找不到证书: %s" % p12)
        if not prov:
            _die("证书签名还要描述文件: --prov xxx.mobileprovision")
        if not os.path.isfile(prov):
            _die("找不到描述文件: %s" % prov)
        args += ["-k", os.path.abspath(p12), "-m", os.path.abspath(prov)]
        if password:
            args += ["-p", password]
        if ent:
            if not os.path.isfile(ent):
                _die("找不到 entitlements 文件: %s" % ent)
            args += ["-e", os.path.abspath(ent)]
    else:
        if prov:
            print("只有描述文件没有 p12，还是按伪签处理")
        args += ["-a"]
        if ent and os.path.isfile(ent):
            args += ["-e", os.path.abspath(ent)]
    args += ["-o", os.path.abspath(out_ipa), os.path.abspath(in_ipa)]
    proc = _run(args, check=False)
    if proc.returncode != 0 or not os.path.isfile(out_ipa):
        if p12:
            _die("zsign 签名失败，退出码 %s。常见原因是 p12 密码不对，或者 bundle id 跟描述文件对不上。" % proc.returncode)
        _die("zsign 签名失败，退出码 %s" % proc.returncode)
    return out_ipa


def _sign_with_ldid(app, ent):
    """非 Windows 且没有 zsign 时的 ldid 兜底（仅签主程序）。"""
    ldid = _ldid_path()
    if not ldid:
        _die("这台机器上没有 zsign 也没有 ldid，签不了名。")
    exe = _find_exe(app)
    if not exe:
        _die("没找到可执行文件，ldid 签不了")
    exe_path = os.path.join(app, exe)
    args = [ldid, "-S" + ent] if ent else [ldid, "-S"]
    args.append(exe_path)
    proc = _run(args, check=False)
    if proc.returncode != 0:
        _die("ldid 签名失败")


def _finish_package(work, tmp_ipa, out, opt):
    """zip 之后按需签名，无签名器则原样复制并提示。"""
    _zip_dir(work, tmp_ipa)
    p12 = opt.get("p12")
    prov = opt.get("prov")
    password = _get_pass(opt.get("password"))
    ent = opt.get("entitlements")
    if _zsign_path():
        _sign_ipa(tmp_ipa, out, p12, prov, password, ent)
    elif p12:
        _die("证书签名需要 zsign，这台机器上没找到。")
    else:
        app = _find_app(os.path.join(work, "Payload")) or _find_app(work)
        if app and os.name != "nt" and _ldid_path():
            _sign_with_ldid(app, ent)
            _zip_dir(work, tmp_ipa)
        parent = os.path.dirname(os.path.abspath(out))
        if parent:
            os.makedirs(parent, exist_ok=True)
        shutil.copyfile(tmp_ipa, out)
        print("没有 zsign，包出来了但没签名（或只做了本机兜底）")
    return out


# ---------------------------------------------------------------- 子命令

def cmd_doctor(args):
    clang_bin = _find_llvm_bin()
    exe = ".exe" if os.name == "nt" else ""
    print("版本      %s" % VERSION)
    print("工具链    %s" % (TC if os.path.isdir(SDK_DIR) else "缺（%s 不存在；运行一次出包会自动从 vendor 解包）" % SDK_DIR))
    print("sdk       %s" % (SDK_DIR if os.path.isdir(SDK_DIR) else "缺"))
    print("zsign     %s" % (_zsign_path() or "缺"))
    if clang_bin:
        print("clang     %s" % os.path.join(clang_bin, "clang" + exe))
        print("ld64.lld  %s" % os.path.join(clang_bin, "ld64.lld" + exe))
    else:
        print("clang     缺（源码编不了，pack / resign 不受影响）")
        print("ld64.lld  缺（源码编不了）")
    ldid = _ldid_path()
    print("ldid      %s" % (ldid or "无（Windows 上不需要，签名用 zsign）"))
    print("临时目录  %s" % TMP_ROOT)
    print("python    %s" % sys.version.split()[0])
    print("系统      %s" % sys.platform)
    return 0


def cmd_info(args):
    path = args.path
    if not path:
        _die("用法: ipa.py info 某.ipa 或 某.app")
    if not os.path.exists(path):
        _die("没有这个路径: %s" % path)
    _pin_temp_env()
    tmp = None
    app = path
    if path.lower().endswith(".ipa"):
        tmp = tempfile.mkdtemp(prefix="ipa_info_", dir=TMP_ROOT)
        _unzip_to(path, tmp)
        found = _find_app(os.path.join(tmp, "Payload")) or _find_app(tmp)
        if not found:
            _die("包里没有 .app")
        app = found
    elif not os.path.isdir(app):
        _die("既不是 .app 也不是 .ipa: %s" % path)

    pl, _ = _read_plist(os.path.join(app, "Info.plist"))
    exe = _find_exe(app) or (os.path.basename(app.rstrip("/\\"))[:-4] if app.endswith(".app") else "")
    print("位置     %s" % path)
    print("可执行   %s" % exe)
    print("标识符   %s" % (pl.get("CFBundleIdentifier", "") if pl else ""))
    ver = pl.get("CFBundleShortVersionString", "") if pl else ""
    build = pl.get("CFBundleVersion", "") if pl else ""
    print("版本     %s build %s" % (ver, build))
    print("最低系统 %s" % (pl.get("MinimumOSVersion", "") if pl else ""))
    if pl is None and os.path.isfile(os.path.join(app, "Info.plist")):
        print("plist    读不出来：Info.plist 可能损坏")
    if exe:
        binp = os.path.join(app, exe)
        if os.path.isfile(binp):
            arch, sig = _macho_report(binp)
            print("架构     %s" % arch)
            print("签名     %s" % sig)
            print("大小     %d KB" % round(os.path.getsize(binp) / 1024))
    if os.path.isdir(os.path.join(app, "_CodeSignature")):
        print("签名目录 有 _CodeSignature")
    if tmp:
        shutil.rmtree(tmp, ignore_errors=True)
    return 0


def _parse_opts(argv, known):
    opt = {}
    i = 0
    while i < len(argv):
        a = argv[i]
        if not a.startswith("-"):
            _die("这个参数我认不出来: %s（带空格的路径或名字要用引号包起来）" % a)
        if a not in known:
            _die("不认识的参数: %s" % a)
        if i + 1 >= len(argv):
            _die("%s 后面少一个值" % a)
        v = argv[i + 1]
        i += 2
        key = known[a]
        if key == "framework":
            opt.setdefault("frameworks", []).append(v)
        else:
            opt[key] = v
    return opt


def _scan_uses_uikit(src):
    for b, ds, fs in os.walk(src):
        ds[:] = [d for d in ds if d != ".build"]
        for f in fs:
            if os.path.splitext(f)[1].lower() in (".m", ".mm", ".h", ".c", ".cpp"):
                try:
                    with open(os.path.join(b, f), "rb") as fh:
                        if b"UIKit/" in fh.read():
                            return True
                except OSError:
                    pass
    return False


def cmd_build(argv):
    if not argv:
        _die("用法: ipa.py build 源码目录 --name 名字 --bundle-id com.a.b")
    src = argv[0]
    if not os.path.isdir(src):
        _die("没有这个目录: %s" % src)
    opt = _parse_opts(argv[1:], {
        "--name": "name", "--bundle-id": "bundle_id", "--min-ios": "min_ios",
        "--entitlements": "entitlements", "--icon": "icon", "--framework": "framework",
        "--p12": "p12", "--prov": "prov", "--password": "password", "--pass": "password",
        "-o": "out", "--out": "out",
    })
    ensure_base()
    clang_bin = _find_llvm_bin()
    if not clang_bin:
        _die("这台机器上没找到同时带 clang 和 ld64.lld 的 LLVM。可以从 llvm.org 装 LLVM 18+，"
             "或设置 IPA_LLVM_BIN 指向含 clang 与 ld64.lld 的 bin 目录。pack / resign 不需要编译器。")
    if not os.path.isdir(SDK_DIR):
        _die("没有 SDK，先确认工具链完整: %s" % SDK_DIR)

    name = opt.get("name") or os.path.basename(os.path.abspath(src).rstrip("/\\"))
    bid = opt.get("bundle_id") or "com.example.app"
    minios = opt.get("min_ios") or "14.0"
    ent = opt.get("entitlements")
    p12 = opt.get("p12")
    prov = opt.get("prov")

    files = []
    for b, ds, fs in os.walk(src):
        ds[:] = [d for d in ds if d != ".build"]
        for f in fs:
            if os.path.splitext(f)[1].lower() in (".m", ".mm", ".c", ".cpp"):
                files.append(os.path.join(b, f))
    if not files:
        _die("%s 里没有 .m/.mm/.c/.cpp" % src)

    frameworks = opt.get("frameworks")
    if not frameworks:
        frameworks = ["UIKit", "Foundation"] if _scan_uses_uikit(src) else ["Foundation"]
    arc = ["-fobjc-arc"] if any(os.path.splitext(f)[1].lower() in (".m", ".mm") for f in files) else []

    _pin_temp_env()
    work = tempfile.mkdtemp(prefix="ipa_build_", dir=TMP_ROOT)
    try:
        app = os.path.join(work, "Payload", name + ".app")
        os.makedirs(app, exist_ok=True)
        exe_path = os.path.join(app, name)
        cmd = [
            os.path.join(clang_bin, "clang.exe" if os.name == "nt" else "clang"),
            "-target", "arm64-apple-ios" + minios,
            "-isysroot", SDK_DIR,
            "-F", os.path.join(SDK_DIR, "System", "Library", "Frameworks"),
            "-fuse-ld=lld", "-O2", "-fPIC",
        ] + arc
        for fw in frameworks:
            cmd += ["-framework", fw]
        cmd += ["-o", exe_path] + files
        print("编译 %d 个文件，arm64 ios%s" % (len(files), minios))
        proc = _run(cmd, check=False)
        if proc.returncode != 0 or not os.path.isfile(exe_path):
            _die("clang 编译失败")

        tpl_path = os.path.join(HERE, "templates", "Info.plist")
        tpl = open(tpl_path, encoding="utf-8").read()
        for k, v in (("@NAME@", name), ("@BUNDLEID@", bid), ("@MINIOS@", minios)):
            tpl = tpl.replace(k, escape(v))
        with open(os.path.join(app, "Info.plist"), "w", encoding="utf-8", newline="\n") as f:
            f.write(tpl)
        icon = opt.get("icon")
        if icon and os.path.isfile(icon):
            shutil.copyfile(icon, os.path.join(app, "AppIcon60x60@2x.png"))
        try:
            os.chmod(exe_path, 0o755)
        except OSError:
            pass

        out = opt.get("out") or os.path.join(os.getcwd(), "dist", name + ".ipa")
        tmp_ipa = tempfile.mktemp(prefix="ipa_build_", suffix=".ipa", dir=TMP_ROOT)
        _finish_package(work, tmp_ipa, out, opt)
        try:
            os.remove(tmp_ipa)
        except OSError:
            pass
        print("产物 %s" % out)
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


def cmd_pack(argv):
    if not argv:
        _die("用法: ipa.py pack 某.app [-o 输出.ipa] [--bundle-id ...] [--p12 证书 --prov 描述文件 --password 密码]")
    src = argv[0]
    if not os.path.exists(src):
        _die("没有这个路径: %s" % src)
    opt = _parse_opts(argv[1:], {
        "-o": "out", "--out": "out", "--bundle-id": "bundle_id", "--name": "name",
        "--version": "version", "--icon": "icon", "--p12": "p12", "--prov": "prov",
        "--password": "password", "--pass": "password", "--entitlements": "entitlements",
    })
    ensure_base()
    _pin_temp_env()
    work = tempfile.mkdtemp(prefix="ipa_pack_", dir=TMP_ROOT)
    try:
        payload = os.path.join(work, "Payload")
        os.makedirs(payload, exist_ok=True)
        if os.path.basename(os.path.abspath(src).rstrip("/\\")) == "Payload":
            for item in os.listdir(src):
                sp = os.path.join(src, item)
                dp = os.path.join(payload, item)
                if os.path.isdir(sp):
                    shutil.copytree(sp, dp, symlinks=True, dirs_exist_ok=True)
                else:
                    shutil.copy2(sp, dp)
        else:
            dp = os.path.join(payload, os.path.basename(os.path.abspath(src).rstrip("/\\")))
            shutil.copytree(src, dp, symlinks=True, dirs_exist_ok=True)
        app = None
        for n in sorted(os.listdir(payload)):
            if n.endswith(".app") and os.path.isdir(os.path.join(payload, n)):
                app = os.path.join(payload, n)
                break
        if not app:
            app = _find_app(work)
        if not app:
            _die("Payload 里没有 .app")

        bid = opt.get("bundle_id")
        name = opt.get("name")
        ver = opt.get("version")
        pairs = {}
        if bid:
            pairs["CFBundleIdentifier"] = bid
        if name:
            pairs["CFBundleDisplayName"] = name
            pairs["CFBundleExecutable"] = name
        if ver:
            pairs["CFBundleShortVersionString"] = ver
        if pairs:
            _plist_set(app, pairs, strict=True)
        icon = opt.get("icon")
        if icon and os.path.isfile(icon):
            shutil.copyfile(icon, os.path.join(app, "AppIcon60x60@2x.png"))

        exe = _find_exe(app)
        if name and exe and exe != name and os.path.isfile(os.path.join(app, exe)):
            os.rename(os.path.join(app, exe), os.path.join(app, name))
            exe = name
        cs = os.path.join(app, "_CodeSignature")
        if os.path.isdir(cs):
            shutil.rmtree(cs, ignore_errors=True)

        out = opt.get("out")
        if not out:
            leaf = name if name else os.path.basename(app.rstrip("/\\"))[:-4]
            out = os.path.join(os.getcwd(), "dist", leaf + ".ipa")
        tmp_ipa = tempfile.mktemp(prefix="ipa_pack_", suffix=".ipa", dir=TMP_ROOT)
        _finish_package(work, tmp_ipa, out, opt)
        try:
            os.remove(tmp_ipa)
        except OSError:
            pass
        print("产物 %s" % out)
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _retag_appex(app, bid):
    for b, ds, _ in os.walk(app):
        for d in list(ds):
            if d.endswith(".appex"):
                x = os.path.join(b, d)
                eid = _plist_get(x, "CFBundleIdentifier")
                if not eid:
                    continue
                pre = bid + ".watchkitapp" if (os.sep + "Watch" + os.sep) in x else bid
                _plist_set(x, {"CFBundleIdentifier": pre + "." + d[:-6]})
    for b, ds, _ in os.walk(app):
        for d in list(ds):
            if d.endswith(".app") and os.sep + "Watch" + os.sep in os.path.join(b, d):
                x = os.path.join(b, d)
                if _plist_get(x, "CFBundleIdentifier"):
                    _plist_set(x, {"CFBundleIdentifier": bid + ".watchkitapp"})


def cmd_resign(argv):
    if not argv:
        _die("用法: ipa.py resign 某.ipa 或 某.app [-o 输出.ipa] [--bundle-id ...] [--p12 证书 --prov 描述文件 --password 密码]")
    src = argv[0]
    if not os.path.exists(src):
        _die("没有这个路径: %s" % src)
    opt = _parse_opts(argv[1:], {
        "-o": "out", "--out": "out", "--entitlements": "entitlements", "--bundle-id": "bundle_id",
        "--p12": "p12", "--prov": "prov", "--password": "password", "--pass": "password",
    })
    ensure_base()
    _pin_temp_env()
    work = tempfile.mkdtemp(prefix="ipa_resign_", dir=TMP_ROOT)
    try:
        low = src.lower()
        if low.endswith(".ipa"):
            _unzip_to(src, work)
        elif low.endswith(".app") and os.path.isdir(src):
            payload = os.path.join(work, "Payload")
            os.makedirs(payload, exist_ok=True)
            shutil.copytree(src, os.path.join(payload, os.path.basename(src.rstrip("/\\"))),
                            symlinks=True, dirs_exist_ok=True)
        else:
            _die("只认 .ipa 和 .app")

        app = None
        payload = os.path.join(work, "Payload")
        if os.path.isdir(payload):
            for n in sorted(os.listdir(payload)):
                if n.endswith(".app") and os.path.isdir(os.path.join(payload, n)):
                    app = os.path.join(payload, n)
                    break
        if not app:
            app = _find_app(work)
        if not app:
            _die("包里没有 .app")

        bid = opt.get("bundle_id")
        if bid:
            _plist_set(app, {"CFBundleIdentifier": bid}, strict=True)
            _retag_appex(app, bid)
        cs = os.path.join(app, "_CodeSignature")
        if os.path.isdir(cs):
            shutil.rmtree(cs, ignore_errors=True)

        exe = _find_exe(app)
        if not exe:
            _die("这个 app 里没找到可执行文件")

        out = opt.get("out")
        if not out:
            leaf = os.path.basename(src.rstrip("/\\"))
            leaf = os.path.splitext(leaf)[0]
            out = os.path.join(os.getcwd(), "dist", leaf + "_resigned.ipa")
        tmp_ipa = tempfile.mktemp(prefix="ipa_resign_", suffix=".ipa", dir=TMP_ROOT)
        _finish_package(work, tmp_ipa, out, opt)
        try:
            os.remove(tmp_ipa)
        except OSError:
            pass
        print("产物 %s" % out)
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


def cmd_apk(argv):
    if argv and argv[0] in ("sign", "build", "make"):
        has_identity = any(a in argv for a in ("--key", "--cert", "--ks"))
        if not has_identity:
            _ensure_android_identity()
    py = sys.executable
    script = os.path.join(HERE, "apk.py")
    env = _child_env()
    env["IPA_HOME"] = env.get("IPA_HOME") or TC
    env["IPA_VENDOR"] = env.get("IPA_VENDOR") or VENDOR_DIR
    proc = subprocess.run([py, script] + argv, env=env)
    return proc.returncode


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] in ("-h", "--help", "help"):
        print("ipa-build %s —— 在 Windows / Linux / macOS 上打包 / 签名 iOS 安装包" % VERSION)
        print("")
        print("  doctor   看环境齐不齐")
        print("  info     看 ipa/app 的标识、版本、架构、签没签")
        print("  build    .m/.c 源码编成 ipa，需要 clang + SDK")
        print("  pack     .app 打成 ipa，可改标识/显示名/版本/图标")
        print("  resign   已有的 ipa 或 app 重新签名，可换标识；给 --p12 就是真证书签名")
        print("  apk      安卓包：info / rename / align / sign / build / make / new（不用 JDK、不用 Android SDK）")
        print("")
        print("工具链目录: %s（可用环境变量 IPA_HOME 覆盖）" % TC)
        return 0
    cmd, rest = argv[0], argv[1:]
    try:
        _pin_temp_env()
        if cmd == "doctor":
            return cmd_doctor(rest)
        if cmd == "info":
            return cmd_info(argparse.Namespace(path=(rest[0] if rest else None)))
        if cmd == "build":
            return cmd_build(rest)
        if cmd == "pack":
            return cmd_pack(rest)
        if cmd == "resign":
            return cmd_resign(rest)
        if cmd == "apk":
            return cmd_apk(rest)
        _die("不认识的命令: %s（试 doctor / info / build / pack / resign / apk）" % cmd)
    except IpaError as e:
        print("出错: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
