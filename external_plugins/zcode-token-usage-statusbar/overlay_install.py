# -*- coding: utf-8 -*-
"""悬浮状态条的插件侧安装器（CLI + SessionStart hook 共用）。

CLI 用法（/install-overlay 与 /uninstall-overlay 背后就是它）：
  python3 overlay_install.py sync      # 仅同步运行时文件，stdout 输出 JSON（不读取 asar）
  python3 overlay_install.py install   # 同步运行时文件 + 写入 asar 注入行（幂等）
  python3 overlay_install.py remove    # 剥离注入行，并写豁免标记（hook 不再提示/自动安装）
  python3 overlay_install.py check     # 查看注入状态、运行时目录与开关
  python3 overlay_install.py doctor    # 只读体检：安装登记、注入、待替换、运行目录与更新，给出修法

install / remove 的退出码：0 当场完成；3（EXIT_PENDING）待收尾——有效的待替换包已排定并保留，
等客户端完全退出后收尾，属预期而不是失败；1 才是失败。

hook 用法：hooks/session-start.py 调 run_hook()，stdout 只输出 hook 协议 JSON。

与仓库根 install.py 的关系：根目录文件是正本，本插件目录里的运行时文件是
sync_plugin.py 生成的副本；本脚本把副本同步进稳定运行时目录
~/.zcode/zcode-token-usage-statusbar/（mtime 保护较新手改，升级时以记录 hash 识别托管文件），
再对运行时目录执行 patch_install.set_runtime() + install()——注入行指向稳定目录而非
插件缓存目录，插件升级换缓存目录不会让浮层失联。

测试接缝（环境变量）：ZUSAGE_PLUGIN_RUNTIME / ZUSAGE_PLUGIN_ASAR 可把运行时目录和
目标 asar 指到别处（自测用临时副本，不碰真机）。

自动安装（始终开启，SessionStart hook 自动执行安装/修复）：未注入时 hook 直接
安装，不再有开关；安装失败才有故障提示。不想安装用 /uninstall-overlay
（remove 写 .plugin-overlay-optout 豁免标记，hook 不重注入，除下面的一次性运行模式
说明外静默）；旧 .plugin-overlay-nudge 不再阻止提示，安装成功后清除。

Zero-Patch 纯原生模式：存在豁免标记、或目标明确无法注入时，
插件只靠原生链路工作（上下文扩展、token_usage MCP、/usage /context /zusage-doctor）。
原生链路就绪时 SessionStart 每个插件版本提示一次中性运行模式说明，.plugin-overlay-nudge
记「已提示过的插件版本」；安装成功后随 clear_markers 清除，下次进入本模式会再提示一次。
"""
import contextlib
import errno
import hashlib
import json
import math
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path

PLUGIN_ROOT = Path(__file__).parent.resolve()
# 手动命令模板里的解释器：用当前真实解释器绝对路径，不猜 python/python3 别名
# （Windows 上 python3 可能是 Microsoft Store 存根会静默失败；用户反馈 2026-11-03）
PYEXE = sys.executable or "python"
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))
from runtime_lock import (
    bounded_mkstemp,
    bounded_tempdir,
    domain_groups,
    file_lock,
    fixed_drives,
    managed_entry_path,
    real_home as _rt_real_home,
    process_alive,
    publish_domain_ready,
    read_gen_evidence,
    reconcile_python_path,
    stable_managed_python,
    sudo_user as _rt_sudo_user,
    update_config,
)
# 会同步进运行时目录的插件副本（usage_mcp.py 与 overlay_install.py 自身等插件入口
# 不在其中：它们从插件目录跑；inject-main.cjs 的相对 require 依赖必须全数在列，
# test_plugin_package 按此不变量守护）
RUNTIME_FILES = [
    "inject-main.cjs",
    "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-stats-pump.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py",
    "account-core.cjs", "account-quota.cjs", "account-remote.cjs",
    "mobile-relay.cjs",
    "overlay.js",
    "theme-trust.cjs",
    "zusage.py",
    "patch_install.py",
    "install_monitor.py",
    "plugin-updater.cjs",
    "plugin-release.cjs",
    "plugin-storage.cjs",
    "quota-client.cjs",
    "model-puller.cjs",
    "engine-patch.cjs",
    "sysmon-client.cjs",
    "python-runtime.cjs",
    "pet-library.cjs",
    "fastfetch-manager.cjs",
    "release_unpack.py",
    "runtime_lock.py", "usage_stats.py", "turn-stats.js",
    "token_rate.py", "renderer_bridge.py", "token_pricing.py",
    "pending_zip_patch.py", "resmon_tool.py",
]

# install/remove 的专用退出码：本次操作没有当场完成，但有效的待替换包已排定并保留（等客户端
# 完全退出后收尾）。与 1（真失败）分开，脚本调用方不必解析输出文本（issue #847）。不用 2：
# 解释器找不到脚本文件时同样退出 2，调用方分不清。
EXIT_PENDING = 3


def sudo_user():
    """sudo 运行时的真实用户名（POSIX；非 sudo / Windows 返回 None）。"""
    return _rt_sudo_user(sys.platform)


def real_home():
    """真实用户家目录：sudo 会重置 HOME，Path.home() 指向 /root，而运行时目录、config.json
    与 hook 都以普通用户身份读写，必须落在 SUDO_USER 的家里（与根目录 install.py 同源）。"""
    return _rt_real_home(sudo_user, Path.home)


def default_runtime():
    return real_home() / ".zcode" / "zcode-token-usage-statusbar"


# 独立安装器（仓库根 install.py）把 MCP 服务注册在宿主 CLI 配置的 mcp.servers 里；插件渠道
# 另由 .mcp.json 注册同一工具。两条渠道并存时宿主每个会话会各拉起一份 usage_mcp.py，
# 内存占用翻倍；运行目录里的副本还可能停在旧版本。
# 插件渠道已经提供 MCP，这里只清指向本插件脚本的遗留条目，绝不改用户其它 MCP 服务。
LEGACY_MCP_NAMES = ("zcode-token-usage-statusbar", "token-usage", "zusage")
# 与 install.py register_mcp 的条目形状同步（规格 standalone-mcp-workspace-isolation.md（git 历史））：
# 注册形状新增键而这里不认，两条渠道并存时遗留条目就不会被清理。
LEGACY_MCP_ENTRY_KEYS = frozenset(("command", "args", "type", "enabled", "isolation"))
# 宿主里的插件与市场身份（与 plugin-updater.cjs 的 PLUGIN_ID、根 marketplace.json 的 name 同值）
PLUGIN_ID = "zcode-token-usage-statusbar@zusage-marketplace"
MARKETPLACE_ID = "zusage-marketplace"


def host_cli_config():
    """宿主 CLI 的 MCP 配置文件（与 install.py 的 ZCODE_CONFIG 同源）。"""
    override = os.environ.get("ZUSAGE_PLUGIN_HOST_CONFIG")   # 测试/排障接缝
    if override:
        try:
            return Path(override).expanduser()
        except (OSError, RuntimeError):   # 坏形态（如 ~未知用户）按字面路径处理，is_file 自然为 False
            return Path(override)
    return real_home() / ".zcode" / "cli" / "config.json"


def _mcp_string_values(value):
    """注册项内全部字符串（command/args 以及历史版本可能嵌套的列表）。"""
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _mcp_string_values(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from _mcp_string_values(item)


def _owned_usage_mcp(entry, roots):
    """注册项是否指向本插件的 usage_mcp.py。

    只认 command/args/type/enabled/isolation 这组形态（install.py 生成的正是它）；带 env 等自定义
    键的条目可能是用户手改过的，保留不猜。路径父目录必须正好是运行目录或插件目录——
    同名服务指向别处（其它工具/别的仓库）一律不动。"""
    if not isinstance(entry, dict) or set(entry) - LEGACY_MCP_ENTRY_KEYS:
        return False
    normal_roots = set()
    for root in roots:
        try:
            normal_roots.add(os.path.normcase(str(Path(root).expanduser().resolve(strict=False))))
        except (OSError, RuntimeError):
            continue
    for raw in _mcp_string_values(entry):
        candidate = Path(os.path.expandvars(raw)).expanduser()
        if candidate.name.lower() != "usage_mcp.py":
            continue
        try:
            parent = candidate.resolve(strict=False).parent
        except (OSError, RuntimeError):
            parent = candidate.parent
        if os.path.normcase(str(parent)) in normal_roots:
            return True
    return False


def _legacy_mcp_names(servers, roots):
    return [name for name in LEGACY_MCP_NAMES
            if name in servers and _owned_usage_mcp(servers[name], roots)]


def dedupe_legacy_mcp(runtime=None, plugin_root=None):
    """移除独立安装遗留的 MCP 注册，消除每会话双份 usage_mcp 进程。

    返回 removed / absent / skipped-invalid / skipped-locked / skipped-io / skipped-env。
    永不抛异常：SessionStart hook 的任何失败都不能影响会话。结构异常（顶层非对象、mcp 或
    mcp.servers 不是对象）一律原样保留；锁内重读再改，同目录备份 + 原子替换消除截断窗口。
    """
    if os.environ.get("ZUSAGE_KEEP_LEGACY_MCP"):
        return "skipped-env"
    config = host_cli_config()
    try:
        if not config.is_file():
            return "absent"
    except OSError:
        return "absent"
    runtime = Path(runtime or os.environ.get("ZUSAGE_PLUGIN_RUNTIME") or default_runtime())
    roots = [runtime, Path(plugin_root or PLUGIN_ROOT)]

    def load():
        try:
            data = json.loads(config.read_text(encoding="utf-8-sig"))
        except FileNotFoundError:
            return "absent", None, None
        except (OSError, ValueError):
            return "invalid", None, None
        if not isinstance(data, dict):
            return "invalid", None, None
        mcp = data.get("mcp")
        if mcp is None:
            return "absent", None, None
        if not isinstance(mcp, dict):
            return "invalid", None, None
        servers = mcp.get("servers")
        if servers is None:
            return "absent", None, None
        if not isinstance(servers, dict):
            return "invalid", None, None
        return "ok", data, _legacy_mcp_names(servers, roots)

    state, data, gone = load()
    if state != "ok":
        return "absent" if state == "absent" else "skipped-invalid"
    if not gone:
        return "absent"
    lock_path = runtime / "legacy-mcp.lock"   # 锁放运行目录，不往宿主 CLI 配置目录添文件
    try:
        with file_lock(lock_path, timeout=5.0):
            state, data, gone = load()   # 锁内重读：不覆盖并发会话刚写入的其它改动
            if state != "ok":
                return "absent" if state == "absent" else "skipped-invalid"
            if not gone:
                return "absent"
            servers = data["mcp"]["servers"]
            for name in gone:
                del servers[name]
            try:   # 备份失败不阻塞清理；config 本身损坏时另有 invalid 分支
                shutil.copy2(config, config.with_name(config.name + ".zusage-mcp.bak"))
            except OSError:
                pass
            _atomic_write(config, json.dumps(data, indent=2, ensure_ascii=False).encode("utf-8"), src=config)
    except TimeoutError:
        return "skipped-locked"
    except OSError:
        return "skipped-io"
    print("[zusage-plugin] 已移除独立安装遗留的 MCP 注册 {}：插件 .mcp.json 已提供同一工具，"
          "避免每个会话双份 usage_mcp 进程。".format(", ".join(gone)), file=sys.stderr)
    return "removed"


SYSTEM_NODE_LOCATIONS = ("/usr/local/bin/node", "/usr/bin/node", "/usr/bin/nodejs")


def _nvm_node_versions(nvm):
    """nvm 的版本目录（v24.12.0）按 SemVer 降序；目录名带 v 前缀，_version_key 不认。"""
    versions = []
    for path in nvm.glob("v*"):
        try:
            versions.append((_version_key(path.name.lstrip("v")), path))
        except ValueError:
            continue
    return [path / "bin" / "node" for _, path in sorted(versions, reverse=True)]


def _node_candidates():
    """验收器可用的 Node 解释器（按优先级，去重保序）。

    sudo 的 secure_path 会重置 PATH，nvm 装的 node 不在 root 的 PATH 里，
    `shutil.which("node")` 返回 None（issue #15）；因此还要探测 SUDO_USER 的 nvm
    目录与常见系统位置。候选仍会在启动失败时逐个回退，不做身份保证。"""
    from_path = shutil.which("node")   # which 已验证存在且可执行，不必再 is_file()
    candidates = []
    user = sudo_user()
    if user:
        try:
            import pwd
            nvm = Path(pwd.getpwnam(user).pw_dir) / ".nvm" / "versions" / "node"
            candidates.extend(_nvm_node_versions(nvm))
        except (KeyError, OSError, ImportError, ValueError):
            pass
    candidates.extend(SYSTEM_NODE_LOCATIONS)
    exists = [Path(from_path)] if from_path else []
    for candidate in candidates:
        if not candidate:
            continue
        path = Path(candidate)
        if path.is_file() and path not in exists:
            exists.append(path)
    return exists


def load_patch_install():
    if str(PLUGIN_ROOT) not in sys.path:
        sys.path.insert(0, str(PLUGIN_ROOT))
    import patch_install
    return patch_install


def load_runtime_config(runtime):
    """缺失配置可创建；损坏或非对象配置不能当空配置覆盖。"""
    try:
        config = json.loads((runtime / "config.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        return None
    return config if isinstance(config, dict) else None


def asar_candidates():
    """仅枚举当前平台常见位置；候选仍须通过包身份校验。"""
    if sys.platform == "darwin":
        return [Path("/Applications/ZCode.app/Contents/Resources/app.asar"),
                Path.home() / "Applications/ZCode.app/Contents/Resources/app.asar"]
    if sys.platform.startswith("linux"):
        return [Path(root) / "resources/app.asar" for root in
                ("/opt/ZCode", "/opt/zcode", "/usr/lib/zcode", "/usr/local/ZCode")]
    candidates = [Path(r"D:\ZCode\resources\app.asar"),
                  Path(r"C:\ZCode\resources\app.asar")]
    for variable, suffix in (("LOCALAPPDATA", "Programs/ZCode"),
                             ("LOCALAPPDATA", "ZCode"), ("ProgramFiles", "ZCode")):
        if os.environ.get(variable):
            candidates.append(Path(os.environ[variable]) / suffix / "resources/app.asar")
    # 自定义盘符安装（如 D:\Program Files\ZCode）：逐个本地固定盘枚举三种常见布局
    # （%ProgramFiles% 只跟系统盘走；盘根 Programs/ZCode 是用户自装位置）。候选仍须通过
    # is_zcode_asar 包身份校验。
    candidates.extend(Path(f"{letter}:/{folder}/resources/app.asar")
                      for letter in fixed_drives("DEFGHIJKLMNOPQRSTUVWXYZ")
                      for folder in ("Program Files/ZCode", "Programs/ZCode", "ZCode"))
    if os.environ.get("LOCALAPPDATA"):
        programs = Path(os.environ["LOCALAPPDATA"]) / "Programs"
        candidates.extend(sorted(programs.glob("*/resources/app.asar")))
    return candidates


ASAR_CACHE_FILE = ".plugin-asar-cache.json"
ASAR_CACHE_TTL_S = 86400.0
_ASAR_STAMP_FIELDS = (("size", "mtime_ns", "dev", "ino") if sys.platform == "win32"
                      else ("size", "mtime_ns", "ctime_ns", "dev", "ino"))


def _valid_asar_stamp(stamp, fields):
    return (isinstance(stamp, dict) and set(stamp.keys()) == set(fields)
            and all(isinstance(v, int) and not isinstance(v, bool) for v in stamp.values()))


def _has_pending_artifacts(pi):
    """磁盘是否存在待替换包或 sidecar（含 symlink）；属性缺席或探测异常保守返回 True。"""
    for attr in ("TMP", "TMP_META"):
        path = getattr(pi, attr, None)
        if path is None:
            return True
        try:
            target = Path(path)
            if target.exists() or target.is_symlink():
                return True
        except OSError:
            return True
    return False


def _asar_cache_key(pi, asar):
    """只读归档检验缓存键：任一维度变化即失效。"""
    if asar is None:
        return None
    file_stamp = getattr(pi, "file_stamp", None)
    inject_line = getattr(pi, "INJECT_LINE", None)
    relay_gen = getattr(pi, "UPLINK_GENERATION", None)
    if (not callable(file_stamp) or not isinstance(inject_line, str) or not inject_line
            or (relay_gen is not None and (not isinstance(relay_gen, int) or isinstance(relay_gen, bool)))):
        return None
    fields = getattr(pi, "_STAMP_FIELDS", None)
    if not isinstance(fields, (tuple, list)) or not fields:
        fields = _ASAR_STAMP_FIELDS
    try:
        resolved = Path(asar).resolve()
        stamp = file_stamp(resolved)
        if not _valid_asar_stamp(stamp, fields):
            return None
        version = plugin_version()
        if not isinstance(version, str) or not version:
            return None
        patchers = {}
        for name in ("patch_install.py", "renderer_bridge.py"):
            st = (PLUGIN_ROOT / name).stat()
            patchers[name] = [st.st_size, st.st_mtime_ns]
        return {
            "asar": str(resolved),
            "stamp": stamp,
            "pluginRoot": str(PLUGIN_ROOT.resolve()),
            "pluginVersion": version,
            "injectLine": inject_line,
            "relayGen": relay_gen,
            "patchers": patchers,
        }
    except Exception:
        return None


def _read_asar_cache(runtime, pi, asar):
    """命中且在 TTL 内返回缓存 dict，否则 None；任何读取/解析异常均按未命中回退。"""
    key = _asar_cache_key(pi, asar)
    if key is None:
        return None
    try:
        record = json.loads((Path(runtime) / ASAR_CACHE_FILE).read_text(encoding="utf-8"))
        if not isinstance(record, dict) or record.get("v") != 1 or record.get("key") != key:
            return None
        at = record.get("at")
        if (not isinstance(at, (int, float)) or isinstance(at, bool) or not math.isfinite(at)):
            return None
        age = time.time() - at
        if age < 0 or age > ASAR_CACHE_TTL_S:
            return None
        host_build = record.get("hostBuild")
        if host_build is not None and not isinstance(host_build, str):
            return None
        if record.get("isZcode") is not True or not isinstance(record.get("patchesPresent"), bool):
            return None
        return record
    except Exception:
        return None


def _write_asar_cache(runtime, pi, asar, *, host_build, patches_present):
    """原子落盘已证实 ZCode 归档的只读检验结论（bounded_mkstemp + Windows 重试替换）；
    失败静默忽略，不影响 hook。"""
    key = _asar_cache_key(pi, asar)
    if key is None:
        return
    record = {
        "v": 1,
        "at": time.time(),
        "key": key,
        "isZcode": True,
        "hostBuild": host_build if isinstance(host_build, str) else None,
        "patchesPresent": bool(patches_present),
    }
    dst = Path(runtime) / ASAR_CACHE_FILE
    temporary = None
    try:
        import runtime_lock as _rl
        replace = getattr(_rl, "_replace_retrying", os.replace)
        fd, name = bounded_mkstemp(prefix="." + dst.name + ".", dir=str(dst.parent))
        temporary = Path(name)
        with os.fdopen(fd, "wb") as stream:
            stream.write((json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8"))
        replace(temporary, dst)
    except Exception:
        pass
    finally:
        if temporary is not None:
            try:
                temporary.unlink()
            except OSError:
                pass


def _clear_asar_cache(runtime):
    try:
        import runtime_lock as _rl
        unlink = getattr(_rl, "_unlink_retrying", os.unlink)
        unlink(Path(runtime) / ASAR_CACHE_FILE)
    except OSError:
        pass


def is_zcode_asar(pi, asar):
    """生产目标必须由 asar 内 package.json 的 name 确认为 ZCode。"""
    pkg = load_patch_install().read_asar_package(asar, pi=pi)
    name = pkg.get("name") if pkg else None
    return isinstance(name, str) and "zcode" in name.lower()


def resolve_paths(runtime=None):
    """返回 (runtime_dir, patch_install 模块)；无有效目标时 ASAR 为 None。"""
    pi = load_patch_install()
    runtime = Path(runtime or os.environ.get("ZUSAGE_PLUGIN_RUNTIME") or default_runtime()).expanduser().resolve()
    pi.set_runtime(runtime)
    test_asar = os.environ.get("ZUSAGE_PLUGIN_ASAR")
    if test_asar:
        pi.set_target(Path(test_asar).expanduser().resolve())
        return runtime, pi
    config = load_runtime_config(runtime)
    candidates = [os.environ.get("ZCODE_ASAR"), (config or {}).get("asar_path")]
    candidates.extend(asar_candidates())
    for candidate in candidates:
        if not isinstance(candidate, (str, Path)) or not candidate:
            continue
        asar = Path(os.path.expandvars(str(candidate))).expanduser().resolve()
        cached = _read_asar_cache(runtime, pi, asar)
        if (cached is not None and cached.get("isZcode") is True) or is_zcode_asar(pi, asar):
            pi.set_target(asar)
            return runtime, pi
    # patch_install 是缓存模块；上次会话的目标绝不能作为本次探测兜底。
    pi.ASAR = pi.BAK = pi.TMP = pi.ZCODE_EXE = None
    return runtime, pi


def optout_marker(runtime):
    return runtime / ".plugin-overlay-optout"


def nudge_marker(runtime):
    return runtime / ".plugin-overlay-nudge"


def clear_markers(runtime):
    for m in (optout_marker(runtime), nudge_marker(runtime)):
        try:
            m.unlink()
        except FileNotFoundError:
            pass


def plugin_version():
    """优先读 ZCode manifest，兼容只有 Claude manifest 的插件副本。"""
    for folder in (".zcode-plugin", ".claude-plugin"):
        manifest = PLUGIN_ROOT / folder / "plugin.json"
        if manifest.is_file():
            return json.loads(manifest.read_text(encoding="utf-8"))["version"]
    raise FileNotFoundError("插件 manifest 不存在")


def _version_key(version):
    """SemVer 排序；忽略 build metadata，预发布版本低于正式版。"""
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?"
                         r"(?:\+[0-9A-Za-z.-]+)?", version)
    if not match:
        raise ValueError("无效插件版本：{}".format(version))
    prerelease = match.group(4)
    parts = tuple((0, int(part)) if part.isdigit() else (1, part)
                  for part in prerelease.split(".")) if prerelease else ()
    return tuple(int(match.group(i)) for i in (1, 2, 3)), prerelease is None, parts


def _atomic_write(dst, data, src=None):
    """同目录原子替换；已有运行时内容改变必须产生不同 mtime 供 loader 检测。"""
    previous_stat = dst.stat() if src is not None and dst.exists() else None
    fd, temporary = bounded_mkstemp(prefix="." + dst.name + ".", dir=str(dst.parent))
    temporary = Path(temporary)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        if src is not None:
            if previous_stat is None:
                shutil.copystat(src, temporary)
            else:
                shutil.copymode(src, temporary)
                stamp = max(time.time_ns(), previous_stat.st_mtime_ns + 1000000)
                os.utime(temporary, ns=(temporary.stat().st_atime_ns, stamp))
        # 2.1 A08-03：Windows 上目标被并发读者（杀软/主进程 fs 句柄）短暂打开时 os.replace
        # 抛 PermissionError——同 runtime_lock._replace_retrying 口径重试（20×10ms≈190ms 后
        # 上抛同一异常，journal 兜底自愈不变），降低更新中断概率。
        for attempt in range(20):
            try:
                os.replace(temporary, dst)
                break
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.01)
    finally:
        try:
            temporary.unlink()
        except OSError:
            pass


VERIFY_TIMEOUT = 10   # 单次验收器运行上限（秒）


def _run_verifier(command, env):
    """运行一次验收器，输出按 UTF-8 解码（Node 恒写 UTF-8，系统区域编码会把中文路径解错）。
    超时先结束整棵进程树再上报 TimeoutExpired：subprocess.run 只杀直接子进程，且在
    Windows 上之后还会不限时地读完输出管道，子孙若继承了管道就永远等不到 EOF。
    收尾总耗时有界（taskkill 3 秒、回收 2 秒），叠加后仍在更新器 30 秒时限内。"""
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
                               start_new_session=os.name != "nt",
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))   # issue #227：GUI 候选（ZCode.exe）不受影响，回退控制台子系统 node.exe 时不再弹终端窗；POSIX 取 0 等价
    try:
        stdout, stderr = process.communicate(timeout=VERIFY_TIMEOUT)
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            try:
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))   # issue #227
            except (OSError, subprocess.SubprocessError):
                pass
            process.kill()
            try:
                process.communicate(timeout=2)   # 读线程收尾；整棵树没结束干净时放弃，不能无限等
            except subprocess.TimeoutExpired:
                pass
        else:
            try:
                os.killpg(process.pid, signal.SIGKILL)   # 新会话即新进程组：连同子孙一起结束
            except OSError:
                process.kill()
            process.stdout.close()   # POSIX 的 communicate 不起读线程，直接关管道即可
            process.stderr.close()
        process.wait()
        raise
    return subprocess.CompletedProcess(command, process.returncode, stdout.decode("utf-8", "replace"),
                                       stderr.decode("utf-8", "replace"))


def _identity_diff(before, after):
    """锚定身份与当前身份的字段级差异：路径精确到键，长值截断、条目封顶，
    让「运行时同步期间安装身份发生变化」的排查不用再猜是谁在同步窗口内改了什么。"""
    missing = object()
    changes = []

    def brief(value):
        if value is missing:
            return "(无)"
        try:
            text = json.dumps(value, ensure_ascii=False, sort_keys=True)
        except (TypeError, ValueError):
            text = repr(value)
        return text if len(text) <= 120 else text[:117] + "..."

    def walk(old, new, path):
        if isinstance(old, dict) and isinstance(new, dict):
            for key in sorted(set(old) | set(new)):
                walk(old.get(key, missing), new.get(key, missing),
                     f"{path}.{key}" if path else key)
        elif isinstance(old, list) and isinstance(new, list):
            if old != new:
                changes.append(f"{path}: {brief(old)} → {brief(new)}")
        elif old is not missing or new is not missing:
            if old != new:
                changes.append(f"{path}: {brief(old)} → {brief(new)}")

    if isinstance(before, dict) and isinstance(after, dict):
        walk(before, after, "")
    else:
        changes.append(f"identity: {brief(before)} → {brief(after)}")
    return "; ".join(changes[:8]) + (f"（共 {len(changes)} 处差异）" if len(changes) > 8 else "")


@contextlib.contextmanager
def _sync_verifier(runtime, target_asar=None):
    """target_asar 是本轮已解析的安装目标（resolve_paths 已做过包身份校验）。sudo 下
    ZCODE_ASAR 与 /root 的 config 都为空，只有它能让 asar 旁的 ZCode 可执行文件参与验收。"""
    pending_path = runtime / "plugin-update.json"
    try:
        pending = json.loads(pending_path.read_text(encoding="utf-8"))
        if not isinstance(pending, dict):
            raise ValueError("plugin-update.json 必须是对象")
    except FileNotFoundError:
        pending = {}
    active = (pending.get("pendingSync") is True or pending.get("pendingRelease") is not None
              or pending.get("pendingPid"))
    base = runtime if (runtime / "plugin-updater.cjs").is_file() else PLUGIN_ROOT
    if active and base != runtime:
        raise ValueError("待恢复安装缺少可信运行时验收器，停止同步")
    nodes = _node_candidates()
    executable = None
    config = load_runtime_config(runtime) or {}
    asar = target_asar or os.environ.get("ZCODE_ASAR") or config.get("asar_path")
    if asar:
        target = Path(asar)
        candidates = ([target.parent.parent / "MacOS" / "ZCode"] if sys.platform == "darwin"
                      else [target.parent.parent / ("ZCode.exe" if sys.platform == "win32" else "zcode")])
        executable = next((str(item) for item in candidates if item.is_file()), None)
        # darwin 换 LSUIElement Helper 验收，Dock 不闪主二进制图标（issue #238）；
        # patch_install 缺该函数时按原二进制，下面的启动失败回退链不变。
        swap = getattr(load_patch_install(), "ui_element_exe_for", None)
        if swap is not None:
            executable = swap(executable)
    # asar 旁的同名可执行文件可能是外部应用/损坏文件（文件名不是身份依据）：
    # 启动失败（OSError/WinError 216）或启动后挂起超时，都回退 Node 再试。
    launch_candidates = list(dict.fromkeys(str(item) for item in
                                           ([executable] if executable else []) + nodes))
    if not launch_candidates:
        raise ValueError(
            "未找到运行时验收所需的 Node 可执行文件。sudo 会重置 PATH：nvm 等用户级 node "
            "不在 root 的 PATH 里。请改用保留环境的方式重跑，例如："
            " sudo env \"HOME=$HOME\" \"PATH=$PATH\" python3 overlay_install.py install"
            "（或把 node 加入 root 的 PATH / 设 ZCODE_ASAR 指向 /opt/ZCode/resources/app.asar）")
    names = ("plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs")
    with bounded_tempdir(prefix="zusage-sync-verifier-") as directory:
        snapshot = Path(directory)
        original = {}
        for name in names:
            original[name] = (base / name).read_bytes()
            (snapshot / name).write_bytes(original[name])
        if any((base / name).read_bytes() != data for name, data in original.items()):
            raise ValueError("可信验收器在读取期间变化，停止同步")
        # The migration contract belongs to this installer, never to the new
        # cache helper. Require only the frozen runtime modules; newer runtimes
        # retain their own verifier, while HEAD runtimes use this fixed adapter.
        verifier_script = r'''
const fs = require("fs"), path = require("path"), os = require("os");
const { isDeepStrictEqual } = require("util");
const [snapshot, runtime, pluginRoot] = process.argv.slice(1);
const updater = require(path.join(snapshot, "plugin-updater.cjs"));
function migrate() {
  const release = require(path.join(snapshot, "plugin-release.cjs"));
  const { resolvePluginStorage } = require(path.join(snapshot, "plugin-storage.cjs"));
  const readObject = (file, missing) => {
    let value;
    try { value = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return missing; throw error; }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("同步验收记录不是 JSON 对象: " + file);
    return value;
  };
  const root = fs.realpathSync(pluginRoot), id = "zcode-token-usage-statusbar@zusage-marketplace";
  const manifest = readObject(path.join(root, ".zcode-plugin", "plugin.json"), null);
  if (!manifest || manifest.name !== id.split("@")[0]) throw Error("同步插件清单身份无效");
  updater.compareVersions(manifest.version, manifest.version);
  const pending = readObject(path.join(runtime, "plugin-update.json"), null);
  const hasPending = pending && (pending.pendingSync === true || pending.pendingRelease != null || pending.pendingPid);
  const live = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code !== "ESRCH"; }
  };
  const legacy = path.join(runtime, "plugin-update.lock");
  try {
    let owner;
    try { owner = JSON.parse(fs.readFileSync(legacy, "utf8")); } catch (error) { owner = {}; }
    if ((owner && Number.isSafeInteger(owner.pid) && owner.pid > 0)
        ? live(owner.pid) : Date.now() - fs.statSync(legacy).mtimeMs < 600000) throw Error("旧更新进程仍在运行，停止运行时同步");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (pending && pending.pendingPid) {
    if (!Number.isSafeInteger(pending.pendingPid) || pending.pendingPid <= 0) throw Error("安装进程记录无效");
    if (live(pending.pendingPid)) throw Error("插件安装进程仍在运行，停止运行时同步");
  }
  const storage = resolvePluginStorage(os.homedir(), process.env);
  if (fs.existsSync(path.join(storage, "marketplaces", ".zusage-marketplace.transaction.json"))) throw Error("官方市场事务尚未完成，停止运行时同步");
  const inventory = readObject(path.join(storage, "installed_plugins.json"), null);
  if (inventory && !Array.isArray(inventory.plugins)) throw Error("官方安装记录形状无效");
  const records = inventory ? inventory.plugins.filter(row => row && row.id === id && row.scope === "user") : [];
  if (!records.length) {
    if (hasPending || inventory) throw Error("同步所需用户插件安装记录不存在");
    return { ok: true, pluginRoot: root, identity: { record: null, channel: null, pending, manifest } };
  }
  if (records.length !== 1) throw Error("同步所需用户插件安装记录不唯一");
  const record = records[0];
  if (record.enabled === false) throw Error("同步插件已被禁用，停止运行时同步");
  if (typeof record.installPath !== "string" || fs.realpathSync(record.installPath) !== root) throw Error("同步插件与官方安装记录不一致：安装器须从官方安装记录指向的插件根目录（插件缓存目录）运行，而非运行时目录");
  if (record.version !== manifest.version) throw Error("同步插件与官方安装记录版本不一致，停止运行时同步");
  const selected = release.readChannel(os.homedir(), storage);
  const channel = { kind: selected.kind, repository: selected.repository || "", source: selected.marketplace ? selected.marketplace.source : null };
  if (hasPending) {
    if (pending.pendingSync !== true) throw Error("待同步意图不完整，停止运行时同步");
    if (pending.pendingVersion && updater.compareVersions(record.version, pending.pendingVersion) <= 0) throw Error("插件安装尚未提交新版，停止运行时同步");
    if (pending.pendingRelease != null) {
      const expected = pending.pendingRelease, r = expected.release, m = expected.manifest;
      if (!r || !m || !expected.channel || !isDeepStrictEqual(channel, expected.channel)) throw Error("Release 更新意图无效或市场来源已变化，停止运行时同步");
      /* 与 updater.verifyRuntimeSync 同构：清单兜底意图（catalogSha256 标记）走专用形状门；
         运行目录 release 模块过旧无该导出时按旧规则拒绝，保持 fail-closed。 */
      const validated = r.catalogSha256 !== undefined && typeof release.validateGithubCatalogRelease === "function"
        ? release.validateGithubCatalogRelease(r)
        : release.validateRelease({ tag_name: r.tag, draft: false, prerelease: false, assets: [r.archive, r.manifest] }, r.repository);
      if (!validated || validated.version !== r.version || channel.kind !== "release" || channel.repository !== r.repository) throw Error("Release 更新意图无效，停止运行时同步");
      release.validateManifest(m, validated);
      if (r.catalogSha256 !== undefined && m.asset.sha256 !== r.catalogSha256) throw Error("发布 manifest 与渠道清单的 SHA256 不一致，停止运行时同步");
      const source = record.source;
      if (record.version !== r.version || !source || source.url !== r.archive.browser_download_url || source.sha256 !== m.asset.sha256 || source.source !== "url" || source.type !== "zip" || source.path !== "plugins/zcode-token-usage-statusbar" || (source.stripRoot !== undefined && source.stripRoot !== false) || source.headers !== undefined) throw Error("官方安装结果与选定 Release 不一致，停止运行时同步");
    } else if (channel.kind === "release") throw Error("历史更新意图缺少 Release 校验信息，停止运行时同步");
  }
  return { ok: true, pluginRoot: root, identity: { record, channel, pending, manifest } };
}
try {
  const result = typeof updater.verifyRuntimeSync === "function"
    ? updater.verifyRuntimeSync({ runtime, pluginRoot }) : migrate();
  process.stdout.write(JSON.stringify(result) + "\n");
} catch (error) { console.error("[zusage-plugin] 同步验收失败:", error.message); process.exitCode = 1; }
'''
        def verify():
            result = None
            for candidate in list(launch_candidates):
                try:
                    result = _run_verifier([candidate, "-e", verifier_script, str(snapshot),
                                            str(runtime), str(PLUGIN_ROOT)],
                                           env=dict(os.environ, ELECTRON_RUN_AS_NODE="1"))
                    break
                except (OSError, subprocess.TimeoutExpired):
                    # 无法启动（非 PE/格式错误）或挂起不退出：本次同步不再试它，
                    # 否则每次复核都要再等满一个超时，叠加起来超过调用方的时限。
                    launch_candidates.remove(candidate)
            if result is None:
                raise ValueError("运行时验收所需可执行文件均无法启动或超时")
            if result.returncode:
                raise ValueError("运行时同步验收失败: " + result.stderr.strip()[:1000])
            data = json.loads(result.stdout)
            if data.get("ok") is not True or data.get("pluginRoot") != str(PLUGIN_ROOT.resolve()):
                raise ValueError("运行时同步验收结果无效")
            return data["identity"]
        # 惰性校验：首次 verify() 才拉起 node 验收进程并锚定身份，其后每次调用复核比对。
        # 稳态同步（无任何写入计划）由调用方直接跳过 verify —— 每次会话启动省 1-3 次
        # node 子进程（实测 ~400ms），写入路径的安全语义不变。
        anchor = {}
        def recheck():
            current = verify()
            if "identity" not in anchor:
                anchor["identity"] = current
            elif current != anchor["identity"]:
                raise ValueError("运行时同步期间安装身份发生变化（"
                                 + _identity_diff(anchor["identity"], current) + "）")
        yield recheck


def sync_runtime(runtime, target_asar=None):
    """All entry points verify installed identity before the shared transaction.

    target_asar 是本轮已解析的安装目标（可为 None）：随 sync 一起进入验收器，
    让 sudo 下也能用 asar 旁的 ZCode 可执行文件验收。"""
    runtime = Path(runtime)
    runtime.mkdir(parents=True, exist_ok=True)
    with file_lock(runtime / "plugin-runtime.lock"):
        with _sync_verifier(runtime, target_asar) as verify:
            result = _sync_runtime_locked(runtime, verify)
        chown_runtime_to_user(runtime)   # root 写的运行时文件须归还给 sudo 的真实用户。
        return result


# 引导层自己的两个文件：它们变了，当前进程里跑的就不再是磁盘上这套登记，「当前进程支持什么」无从谈起
BOOTSTRAP_FILES = ("inject-main.cjs", "main-supervisor.cjs")


def _publish_domain_manifests(runtime, changed):
    """可信同步写完运行文件后，为这次动到的业务域发布就绪清单（.main-gen/ready/<组>.json），让运行中的
    主进程在同一个进程里换代。返回 {组: 事务号或没发的原因}，只写 stderr，不进 sync 的返回报告。
    以下条件全部成立才发：这次没有换引导层（BOOTSTRAP_FILES 不在 changed 里）、热更没有被显式关闭、
    运行中的监督核确实登记了这个组且文件集与磁盘引导层一致——「当前进程支持什么」只认监督核自己落盘的
    证据，不拿磁盘上的新引导层冒称。发布失败不抛：文件已全部写入而没有清单，监督核不会加载半组，
    重启标记照常保留，重启后按规范路径装配。"""
    outcome = {}
    registry = domain_groups(runtime)
    touched = sorted(group for group, files in (registry or {}).items() if set(files) & set(changed))
    if not touched:
        return outcome
    bootstrap_changed = bool(set(BOOTSTRAP_FILES) & set(changed))
    hot_off = (load_runtime_config(runtime) or {}).get("hot_reload") is False
    evidence = read_gen_evidence(runtime)
    identity = evidence.get("identity") if isinstance(evidence, dict) else None
    pid = identity.get("pid") if isinstance(identity, dict) else None
    live = isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 and process_alive(pid)
    withheld = {}   # 没发清单的组按原因聚合：引导层换代时十来个组各刷一行没有意义
    for group in touched:
        files = list(registry[group])
        if bootstrap_changed:
            why = "引导层已变化，当前进程不是这套登记"
        elif hot_off:
            why = "热更已显式关闭"
        elif not live:
            why = "没有运行中的主进程监督核"
        else:
            running = ((evidence.get("groups") or {}).get(group) or {}).get("files") or []
            if sorted(item.get("name") for item in running) != sorted(files):
                why = "运行中的引导层登记的组文件集与磁盘上的不同"
            else:
                try:
                    transaction = publish_domain_ready(runtime, group, files, source="deploy")["transactionId"]
                except (OSError, ValueError) as exc:
                    why = "就绪清单没有写成（{}）".format(exc)
                else:
                    outcome[group] = transaction
                    print(f"[zusage-plugin] 业务域 {group}：已发布就绪清单（{transaction}），主进程在同一个进程里换代",
                          file=sys.stderr)
                    continue
        outcome[group] = why
        withheld.setdefault(why, []).append(group)
    for why, groups in withheld.items():
        print(f"[zusage-plugin] 业务域 {'、'.join(groups)}：没有发布就绪清单（{why}），重启后生效", file=sys.stderr)
    return outcome


def _remove_main_gen(runtime):
    """卸载时清掉主进程业务域的代际缓存（<运行目录>/.main-gen：就绪清单、快照、证据、部署来源账）——
    都是插件自己生成、可重建的缓存，不碰 config.json 与用户数据。只处理运行目录下这一棵：根是符号链接
    就只摘链接、不跟随；清不掉只提示，不让卸载失败。"""
    root = Path(runtime) / ".main-gen"
    try:
        if root.is_symlink():
            root.unlink()
        elif root.is_dir():
            shutil.rmtree(root)
    except OSError as exc:
        print(f"[zusage-plugin] 业务域缓存 .main-gen 没能清掉（{exc}），可手动删除", file=sys.stderr)


def _sync_runtime_locked(runtime, verify=lambda: None):
    """可信 hash 持续保护手改；无基线迁移用 mtime，旧插件不能回滚新版。"""
    version = plugin_version()
    current_version = _version_key(version)
    plugin_root = str(PLUGIN_ROOT.resolve())
    record_path = runtime / "plugin-runtime.json"
    try:
        previous = json.loads(record_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        previous = {}
    if not isinstance(previous, dict):
        raise ValueError("plugin-runtime.json 必须是对象")
    previous_version = _version_key(previous["version"]) if previous else None
    journal_path = runtime / "plugin-runtime-pending.json"
    try:
        journal = json.loads(journal_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        journal = None
    if journal is not None:
        if not isinstance(journal, dict) or not isinstance(journal.get("targets"), dict) or not isinstance(journal.get("base"), dict):
            raise ValueError("运行时待同步记录损坏")
        if previous == journal["base"]:
            recovered = dict(previous)
            recovered_hashes = dict(previous.get("hashes", {}))
            for name, digest in journal["targets"].items():
                if (name == "mobile_relay_patch.py" and isinstance(digest, str)
                        and re.fullmatch("[0-9a-f]{64}", digest)):
                    # Read-only recovery for journals written before the file was retired.
                    continue
                if name not in RUNTIME_FILES or not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
                    raise ValueError("运行时待同步 hash 无效")
                target = runtime / name
                if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == digest:
                    recovered_hashes[name] = digest
            recovered["hashes"] = recovered_hashes
            if not previous and recovered_hashes:
                recovered.update(version="0.0.0", plugin_root=str(PLUGIN_ROOT.resolve()))
            if recovered != previous:
                verify()
                _atomic_write(record_path, (json.dumps(recovered) + "\n").encode("utf-8"))
                previous = recovered
        journal_path.unlink()
    downgrade = previous_version is not None and current_version < previous_version
    recorded_hashes = previous.get("hashes", {})
    if not isinstance(recorded_hashes, dict):
        raise ValueError("plugin-runtime.json hashes 必须是对象")
    hashes = {}
    for name, digest in recorded_hashes.items():
        if name not in RUNTIME_FILES:
            continue
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
            raise ValueError("plugin-runtime.json 的 {} hash 损坏".format(name))
        hashes[name] = digest.lower()
    changed, skipped, preserved = [], [], []
    writes = []
    planned_targets = {}
    for name in RUNTIME_FILES:
        src, dst = PLUGIN_ROOT / name, runtime / name
        if not src.is_file() or downgrade:
            skipped.append(name)
            continue
        data = src.read_bytes()
        src_hash = hashlib.sha256(data).hexdigest()
        # 规划阶段同一次读取所得目标摘要全程复用（原实现对每个目标文件 read_bytes 两次、
        # sha256 算两遍）；空文件 dst_data=b"" 走 is_file 分支（is not None 判据，不落 None）。
        # 实际写入前的独立复验（下方 writes 循环的重读比对）不受影响、不得省。
        dst_data = dst.read_bytes() if dst.is_file() else None
        dst_hash = hashlib.sha256(dst_data).hexdigest() if dst_data is not None else None
        planned_targets[name] = dst_hash
        if dst_data is not None:
            if dst_hash == src_hash:
                hashes[name] = src_hash
                skipped.append(name)
                continue
            if name in hashes:
                protect = dst_hash != hashes[name]
                reason = "运行时 hash 与记录不同（可能含手改热修）"
            else:
                protect = src.stat().st_mtime_ns <= dst.stat().st_mtime_ns
                reason = "运行时副本更新（可能含手改热修）"
            if protect:
                print(f"[zusage-plugin] 跳过 {name}：{reason}，"
                      f"如需覆盖请手动替换 {dst}", file=sys.stderr)
                skipped.append(name)
                preserved.append(name)
                continue
        hashes[name] = src_hash
        changed.append(name)
        writes.append((dst, data, src))
    result = {"changed": changed, "skipped": skipped, "preserved": preserved,
              "version": version, "plugin_root": plugin_root, "hashes": hashes,
              "restartRecorded": True}
    cold_files = {"inject-main.cjs", "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-stats-pump.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py", "theme-trust.cjs", "account-core.cjs", "account-quota.cjs", "account-remote.cjs", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "sysmon-client.cjs", "python-runtime.cjs", "pet-library.cjs"}

    if (load_runtime_config(runtime) or {}).get("hot_reload") is False:
        cold_files.update(("overlay.js", "zusage.py", "mobile-relay.cjs", "fastfetch-manager.cjs"))
    restart_hashes = {name: hashes[name] for name in changed if name in cold_files}
    record = dict(result)
    if downgrade:
        record["version"] = previous["version"]
        record["plugin_root"] = previous["plugin_root"]
    # 稳态（无写入计划、无待恢复 journal、记录内容不变）：跳过 node 验收与重复落盘。
    # 无写入即无"覆盖手改"风险，身份校验保护的恰是写入路径；此路径是每次会话启动的
    # 常态，省 1-3 次 node 子进程（实测 ~400ms）。record != previous 的字段差异
    # （旧版本写入的历史记录缺 restartRecorded 等）仍走完整校验后落盘。
    steady = not writes and not restart_hashes and journal is None and record == previous
    if not steady:
        verify()
    if writes:
        journal_out = {"base": previous, "targets": {dst.name: hashes[dst.name] for dst, _, _ in writes}}
        _atomic_write(journal_path, (json.dumps(journal_out) + "\n").encode("utf-8"))
    if restart_hashes:
        from restart_notice import record_restart
        record_restart(runtime, {"hashes": restart_hashes, "changed": changed,
                                 "version": version, "state": "pending-sync"})
    for dst, data, src in writes:
        verify()
        current_hash = hashlib.sha256(dst.read_bytes()).hexdigest() if dst.is_file() else None
        if current_hash != planned_targets[dst.name]:
            raise ValueError("运行时文件在同步规划后发生变化，保留手改并停止同步: " + dst.name)
        _atomic_write(dst, data, src)
    if not steady:
        verify()
        _atomic_write(record_path, (json.dumps(record, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    if journal_path.exists():
        journal_path.unlink()
    _publish_domain_manifests(runtime, changed)
    return result


def injected_status(pi, *, entry=None):
    """True=当前运行时的唯一注入行 False=需修复 None=asar 不可读。"""
    try:
        if entry is None:
            entry = pi.entry_bytes_of(pi.ASAR)
        line = pi.INJECT_LINE
        if isinstance(line, str):
            line = line.encode("utf-8")
        return bool(line and entry.count(line) == 1 and
                    all(match.group() == line for match in pi.ZUSAGE_LINE_RE.finditer(entry)))
    except Exception:
        return None


def save_runtime_config(runtime, pi):
    """调用方已确认目标有效/安装成功；补 Python 路径与实际 asar 位置。

    python_path 不再走 defaults（setdefault 只填缺失）——托管资源升级/清理后旧值
    变死路径而 SessionStart 永不自愈，主桥/更新器 spawn ENOENT 永久卡死（WP01 复现
    evidence/WP01/repro-stale-path.py）。改经 runtime_lock.reconcile_python_path 在
    锁内按来源判定：auto 跟随稳定托管入口（bin/zcode-python，跨资源版本存活）、
    unknown/alive 与 manual（显式 custom）永不自动覆盖，来源标记进 python_path_source
    。"""
    if pi.ASAR is None:
        return False
    try:
        reconcile_python_path(runtime, sys.executable, stable_managed_python(),
                              {"asar_path": str(pi.ASAR)})
    except (OSError, ValueError, TimeoutError):
        print("[zusage-plugin] config.json 损坏、不可读或锁忙，保留原文件。", file=sys.stderr)
        return False
    return True


def write_marker(marker, content="1"):
    """写标记文件（豁免标记恒为 1；Zero-Patch 的 nudge marker 记已提示过的插件版本）。
    写不进去返回 False，不抛。"""
    try:
        marker.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write(marker, content.encode("utf-8"))   # 同目录原子替换：截断的标记只会让提示多发一次
        return True
    except OSError:
        return False


def chown_runtime_to_user(runtime):
    """sudo 安装后把运行时目录归还给 SUDO_USER：root 写的文件属主是 root，之后普通用户
    身份运行的 hook / 自动更新无法再写（升级、豁免标记都会失败）。非 sudo 是 no-op。"""
    user = sudo_user()
    if not user:
        return
    try:
        import pwd
        record = pwd.getpwnam(user)
    except (KeyError, OSError, ImportError):
        return
    targets = [runtime]
    try:
        targets.extend(path for path in runtime.iterdir() if not path.is_dir())
    except OSError:
        pass
    for path in targets:
        try:
            os.chown(path, record.pw_uid, record.pw_gid)
        except OSError:
            pass


def _nudge(output, message, label="安装提醒", detail="状态条安装尚未完成。"):
    from restart_notice import visible_context
    output["systemMessage"] = message
    output["hookSpecificOutput"] = {
        "hookEventName": "SessionStart",
        "additionalContext": visible_context(label, detail, message)}
    return output


def _plan_bridge(pi):
    """并入 loader 安装事务的桥改写（renderer_bridge.plan_deploy）；任何失败都返回 None。"""
    try:
        from renderer_bridge import plan_deploy
        return plan_deploy(pi.ASAR)
    except Exception as e:  # noqa: BLE001 — 桥只是增强
        print(f"[zusage-plugin] renderer bridge plan failed（已忽略）：{e}", file=sys.stderr)
        return None


def _plan_bridge_removal(pi):
    """并入 loader 卸载事务的剥桥（renderer_bridge.plan_remove）；任何失败都返回 None。"""
    try:
        from renderer_bridge import plan_remove
        return plan_remove(pi.ASAR)
    except Exception as e:  # noqa: BLE001 — 桥只是增强
        print(f"[zusage-plugin] renderer bridge remove plan failed（已忽略）：{e}", file=sys.stderr)
        return None


def _install_overlay(runtime, pi):
    from restart_notice import record_restart
    kwargs = {}
    if getattr(pi, "EXTRA_MODIFY", False) is True:
        # 已加载的 patch_install 支持把桥改写并入同一次重打包；
        # 旧运行目录模块或替身没有该能力时不传钩子，install() 的调用形状不变。
        kwargs["extra_modify"] = lambda: _plan_bridge(pi)
    return pi.install(before_publish=lambda installation: record_restart(
        runtime, {"state": "pending-install", "installation": installation}), **kwargs)


def _remove_overlay(pi):
    """卸载与安装对称：剥桥并入同一份（待替换）包，待收尾的卸载由监控收尾后同样不留桥
    （issue #860）。已加载的 patch_install 没有 REMOVE_EXTRA_MODIFY（旧运行目录模块或替身）
    时不传钩子，remove() 的调用形状不变，桥由当场成功后的 remove_renderer_bridge 处理。"""
    kwargs = {}
    if getattr(pi, "REMOVE_EXTRA_MODIFY", False) is True:
        kwargs["extra_modify"] = lambda: _plan_bridge_removal(pi)
    return pi.remove(**kwargs)


_PATCH_LOCK_RETRY_BUDGET_S = 15.0
_PATCH_LOCK_RETRY_DELAY_S = 1.5
_PATCH_RETRYABLE_LOCKS = {"target lock busy", "patch build lock busy", "restart marker lock busy"}


@contextlib.contextmanager
def _quiet_hook_install():
    names = ("ZUSAGE_NO_MONITOR", "ZUSAGE_MONITOR_QUIET")
    monitor_env = {name: os.environ.get(name) for name in names}
    try:
        os.environ.update(dict.fromkeys(names, "1"))
        with contextlib.redirect_stdout(sys.stderr):
            yield
    finally:
        for name, value in monitor_env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def ensure_archive_patches(pi, *, snapshot=None):
    """Repair missing archive patches together and report their distinct diagnostics."""
    can_supplement = getattr(pi, "PATCH_SUPPLEMENT", False) is True
    plan_bridge = None
    if can_supplement:
        try:
            from renderer_bridge import plan_supplement as plan_bridge
        except ImportError:
            pass  # Older copies of renderer_bridge still use their own repair entry point.
    bridge = None
    if plan_bridge is None:
        bridge = ensure_renderer_bridge(pi, quiet_monitor=True)
        if bridge.get("status") in ("pending", "deferred"):
            return bridge, {"status": "deferred", "detail": "existing pending operation"}
        if not can_supplement:
            return bridge, {"status": "skipped-error", "detail": "patch publication unavailable"}
        snapshot = None  # The legacy bridge path may have replaced the archive.

    kwargs = {"snapshot": snapshot} if snapshot is not None else {}
    with _quiet_hook_install():
        started = time.monotonic()
        report = pi.supplement_patches(plan_bridge, **kwargs)
        status = report["archive"]
        if (status.get("status") == "deferred" and status.get("detail") in _PATCH_RETRYABLE_LOCKS
                and time.monotonic() - started < _PATCH_LOCK_RETRY_BUDGET_S):
            time.sleep(_PATCH_LOCK_RETRY_DELAY_S)
            report = pi.supplement_patches(plan_bridge)
    for key in ("bridge", "relay"):
        if key == "bridge" and bridge is not None:
            continue
        result = report[key]
        if result.get("status") == "skipped-error" or (key == "bridge" and result.get("status") == "skipped-unknown"):
            print(f"[zusage-plugin] archive patch {key}: {result.get('status')} "
                  f"(v{result.get('version')}) {result.get('detail', '')}", file=sys.stderr)
    return report["bridge"] if bridge is None else bridge, report["relay"]


def _mobile_relay_enabled(runtime):
    def reject(value):
        raise ValueError(f"non-finite JSON constant: {value}")
    try:
        raw = (Path(runtime) / "config.json").read_bytes().decode("utf-8", "replace")
        cfg = json.loads(raw, parse_constant=reject)
    except Exception:
        return False
    relay = cfg.get("mobile_relay") if isinstance(cfg, dict) else None
    return isinstance(relay, dict) and relay.get("enabled") is True


_MOBILE_DEFERRED_NOTICE_FILE = ".mobile-deferred-notice.json"
_MOBILE_DEFERRED_NOTICE_INTERVAL_S = 24 * 3600.0


def _deferred_notice_allowed(runtime):
    try:
        data = json.loads((Path(runtime) / _MOBILE_DEFERRED_NOTICE_FILE).read_text(encoding="utf-8"))
        last = data.get("lastShownAt") if isinstance(data, dict) else None
        return not isinstance(last, (int, float)) or (time.time() - last) >= _MOBILE_DEFERRED_NOTICE_INTERVAL_S
    except Exception:
        return True


def _mark_deferred_notice_shown(runtime):
    try:
        _atomic_write(Path(runtime) / _MOBILE_DEFERRED_NOTICE_FILE,
                      json.dumps({"lastShownAt": time.time()}, ensure_ascii=False).encode("utf-8"))
    except Exception:
        pass


def _mobile_pending_notice(out, pi, mobile):
    if "systemMessage" in out or "hookSpecificOutput" in out or not _mobile_relay_enabled(pi.RUNTIME):
        return out
    status = (mobile or {}).get("status")
    if status not in ("pending", "deferred"):
        return out
    from restart_notice import PREFIX
    if status == "pending":
        return _nudge(out, PREFIX + "远控中继补丁已排定：完全退出 ZCode 后会自动完成替换，之后重新打开即可生效，"
                      "无需重试安装。注意关闭窗口不等于退出：若关窗后仍未生效，说明 ZCode 仍驻留"
                      "托盘/后台，请从托盘图标退出，或在任务管理器中确认没有 ZCode 进程残留。")
    if (mobile or {}).get("detail") == "existing pending operation":
        return _nudge(out, PREFIX + "远控中继补装暂缓：检测到已有待替换操作。请先按现有安装提示处理，"
                      "或运行 /zusage-doctor 检查待替换状态。之后的会话会再次检查是否需要补装。")
    if not _deferred_notice_allowed(pi.RUNTIME):
        return out
    result = _nudge(out, PREFIX + "远控页面的用量推送尚未就绪：在输入框输入 /install-overlay "
                    "回车重试，并按安装输出完成收尾。若提示需要重启，可点状态条 ⚙ 齿轮的「重启 ZCode」按钮。"
                    "若多次未成功，请从托盘完全退出 ZCode（关闭窗口不等于退出）后重新打开再试。")
    _mark_deferred_notice_shown(pi.RUNTIME)
    return result


def ensure_renderer_bridge(pi, quiet_monitor=False):
    """安装/更新后补桥：客户端官方升级会整体重写 asar，把只读桥抹掉。这里按
    renderer_bridge 的版本+哈希指纹表门控就地重打；未知版本 fail-closed 跳过，
    任何失败都不影响安装主流程。就地替换被系统拒绝（Windows 客户端运行中持有
    asar、或目标目录只读）时不再静默：把已构建的完整包转存为待替换文件
    （patch_install 的 TMP+monitor 链，客户端退出后自动收尾），状态交给
    run_hook/_bridge_notice 给用户可见提示。用户 remove 待收尾时让位——自动补桥
    绝不覆盖显式卸载意图。"""
    try:
        from renderer_bridge import ensure_deployed
        result = ensure_deployed(pi.ASAR)
    except Exception as e:
        print(f"[zusage-plugin] renderer bridge ensure failed（已忽略）：{e}", file=sys.stderr)
        return {"status": "skipped-error", "detail": str(e)}
    if result.get("status") == "replace-failed":
        stage = Path(result["stage"])

        def discard_stage():
            try:
                stage.unlink(missing_ok=True)
            except OSError:
                pass

        try:
            existing = pi.pending_operation()
        except Exception:
            existing = None
        if existing == "remove":
            discard_stage()
            result = {"status": "skipped-error", "version": result.get("version"),
                      "detail": "已有待收尾的卸载操作，桥补装让位"}
        else:
            redirect = contextlib.redirect_stdout(sys.stderr) if quiet_monitor else contextlib.nullcontext()
            # v359（issue #321）：待收尾包的入口指纹先于 publish 取（publish 接管并删除
            # stage）；落定成功后按主安装同语义（_install_overlay 的 before_publish）补记录
            # 重启意图——v172 取消会话文字提醒后，⚙ 红点标记（.plugin-restart-required）
            # 是 pending 唯一用户可见信号，缺它则「桥 pending→scope 属性缺席→富文本回推
            # fail-closed」整条链零可诊断。swap 时 patch_install._replace_pending 按该标记
            # 经 publish_install 记 publishedAt，下次启动 loader ack 销账，生命周期与主安装一致。
            installation = None
            try:
                installation = {"asar": str(pi.ASAR.resolve()),
                                "entryHash": hashlib.sha256(pi.entry_bytes_of(stage)).hexdigest()}
            except Exception as e:
                # 指纹取不到（异常包/杀毒锁）就不写标记：宁缺勿假——没有 installation 的
                # pending-install 标记 swap 后无法销账，红点会永远亮着
                print(f"[zusage-plugin] renderer bridge pending fingerprint failed（已忽略）：{e}", file=sys.stderr)
            try:
                with redirect:
                    pi.publish_external_pending(stage, source=result.get("source"), operation="install")
            except PermissionError as e:
                discard_stage()
                print(f"[zusage-plugin] renderer bridge pending publish failed（已忽略）：{e}", file=sys.stderr)
                result = {"status": "skipped-error", "version": result.get("version"),
                          "detail": f"pending publish failed: {e}", "permission": True}
            except Exception as e:
                discard_stage()
                print(f"[zusage-plugin] renderer bridge pending publish failed（已忽略）：{e}", file=sys.stderr)
                result = {"status": "skipped-error", "version": result.get("version"),
                          "detail": f"pending publish failed: {e}"}
            else:
                if installation is not None:
                    try:
                        from restart_notice import record_restart
                        record_restart(str(pi.RUNTIME), {"state": "pending-install", "installation": installation})
                    except Exception as e:
                        print(f"[zusage-plugin] renderer bridge restart marker failed（已忽略）：{e}", file=sys.stderr)
                monitor_env = {name: os.environ.get(name) for name in
                               ("ZUSAGE_NO_MONITOR", "ZUSAGE_MONITOR_QUIET")}
                try:
                    if quiet_monitor:
                        os.environ["ZUSAGE_NO_MONITOR"] = "1"
                        os.environ["ZUSAGE_MONITOR_QUIET"] = "1"
                    with redirect:
                        pi.launch_monitor(time.time())
                except Exception as e:
                    print(f"[zusage-plugin] renderer bridge monitor 启动失败（已忽略）：{e}", file=sys.stderr)
                finally:
                    for name, value in monitor_env.items():
                        if value is None:
                            os.environ.pop(name, None)
                        else:
                            os.environ[name] = value
                result = {"status": "pending", "version": result.get("version"),
                          "detail": result.get("detail")}
    if result.get("status") not in ("present",):
        print(f"[zusage-plugin] renderer bridge: {result.get('status')} "
              f"(v{result.get('version')}) {result.get('detail')}", file=sys.stderr)
    return result


def _bridge_notice(out, result, pi, quiet_hook=False):
    """桥补装的用户可见提示（issue #67：受保护目录不再静默失效）。pending 收敛
    由监控在客户端退出后自动完成，不再发文字提醒；权限不足在目标持续不可写期间
    每次会话提示（故障提示保留）。已有提示时不覆盖——桥只是增强，优先级低于主链。
    v258 quiet_hook（SessionStart 自动链，注入行在位）：静态桥缺席/打不上不影响
    统计主链——readFiberPaneScope fiber 兜底 + 渲染端运行时合成桥接手，DB 轮询
    保底，skipped-unknown/skipped-error（含受保护目录权限）一律静默放行，只在
    stderr 留既有诊断行；显式 /install-overlay CLI（quiet_hook=False）保留原提示。"""
    if "systemMessage" in out:
        return out
    status = (result or {}).get("status")
    if quiet_hook and status in ("skipped-unknown", "skipped-error"):
        return out
    if status == "skipped-error" and result.get("permission"):
        from restart_notice import PREFIX
        # PermissionError 在 Windows 上不只来自 ACL：客户端占用 asar、杀毒扫描新写入的
        # 大文件同样抛它。target_writable() 含真实写入探针（不止 os.access），探针能在
        # 同目录建文件说明不是受保护目录（如 %LOCALAPPDATA%\Programs\ZCode），此时让用户
        # 提权既无必要也不对症——只提示占用/拦截并给重试方式。
        try:
            protected = not pi.target_writable()
        except Exception:
            protected = True
        if not protected:
            return _nudge(out, PREFIX + f"状态条已安装，但逐问速率行所需的客户端补丁暂时无法写入 {pi.ASAR}"
                          f"（文件被 ZCode 占用或被安全软件拦截，并非权限不足）。"
                          f"完全退出 ZCode 后运行 /install-overlay 重试；不需要该功能可忽略本提示。")
        script = PLUGIN_ROOT / "overlay_install.py"
        if os.name == "nt":
            action = (f'以管理员身份打开终端，执行 "{PYEXE}" "{script}" install')
        else:
            action = (f'执行 sudo env HOME="$HOME" PATH="$PATH" python3 "{script}" install')
        return _nudge(out, PREFIX + f"状态条已安装，但逐问速率行所需的客户端补丁"
                      f"无法写入受保护目录：{pi.ASAR}。如需该功能请{action}，"
                      f"完成后完全退出并重开 ZCode；不需要该功能可忽略本提示。")
    return out


def remove_renderer_bridge(pi):
    """卸载对称清理：只剥本项目的桥（指纹表逐版本识别），失败不影响卸载结果。"""
    try:
        from renderer_bridge import remove_deployed
        result = remove_deployed(pi.ASAR)
        if result.get("status") not in ("absent",):
            print(f"[zusage-plugin] renderer bridge remove: {result.get('status')} "
                  f"(v{result.get('version')}) {result.get('detail')}", file=sys.stderr)
        return result
    except Exception as e:
        print(f"[zusage-plugin] renderer bridge remove failed（已忽略）：{e}", file=sys.stderr)
        return {"status": "skipped-error", "detail": str(e)}

def _pending_install_waiting(pi):
    """安装失败但「待收尾包已排定 + 客户端在跑」：重试 /install-overlay 无法前进
    （Windows 客户端持续运行期间只会再 repack 一次再失败），用户需要的动作是完全
    退出客户端让监控自动收尾（issue #120）。返回 None=判据不成立（回落到重试提示）；
    True=目标可写，hook 每次 SessionStart 都能重建收尾监控，「无需重试」承诺成立；
    False=受保护目录（issue #130）：hook 无提权收不了尾，提权 monitor 若已退出则
    无人收尾——必须引导以管理员身份重跑安装重建收尾者，不能再给「无需重试」。
    任何异常都按不成立处理。"""
    try:
        pi.pending_tmp("install")
        if not pi.client_running():
            return None
        return pi.target_writable()
    except Exception:
        return None


def _staged_operation(pi, operation):
    """指定操作的有效待收尾包是否已排定（sidecar 合法、来源戳与当前 app.asar 一致）。
    排定 = 操作已受理、只等客户端退出，不是安装器故障：install 据此当场注册系统级自愈监听
    （issue #847：此前要等收尾后的首次会话启动才注册），两个方向都据此给待收尾专用退出码。
    任何异常都按未排定处理。"""
    try:
        pi.pending_tmp(operation)
        return True
    except Exception:
        return False


def _revive_orphan_pending(pi):
    """孤儿待收尾包自愈（issue #228，与 patch_install.revive_orphan_pending 同源）：
    合法 pending + 实例锁空闲 + 目标可写时补拉静默监控接管收尾。"""
    try:
        load_patch_install().revive_orphan_pending(pi, require_writable=True)
    except Exception as e:  # noqa: BLE001
        print(f"[zusage-plugin] 孤儿待收尾包监控复活失败（已忽略）：{e}", file=sys.stderr)


def _plugin_version():
    """本插件副本的版本号（hook 从宿主管理的插件缓存目录运行，即「已装版本」）。"""
    try:
        manifest = json.loads((PLUGIN_ROOT / ".zcode-plugin" / "plugin.json").read_text(encoding="utf-8"))
        version = manifest.get("version") if isinstance(manifest, dict) else None
        return version if isinstance(version, str) and version else ""
    except Exception:
        return ""


def _host_build(pi, *, package=None):
    """宿主客户端版本（asar 内 package.json）。读取失败返回 None：探测失败不改变
    既有行为，兼容性提示与强制更新都只建立在确凿读取之上。"""
    if pi.ASAR is None:
        return None
    if not isinstance(package, dict):
        package = load_patch_install().read_asar_package(pi.ASAR, pi=pi)
    version = package.get("version") if package else None
    return version if isinstance(version, str) and version else None


def _host_registered(version):
    """宿主版本是否登记在本插件渲染桥适配表（HOST_TARGETS）。表读取失败按已登记
    处理：提示与强制更新都建立在「确凿未登记」之上，不做悲观误报。"""
    try:
        from renderer_bridge import HOST_TARGETS
        return any(item.get("version") == version for item in HOST_TARGETS)
    except Exception:
        return True


def _host_adapted(pi, version):
    """当前已装插件能否适配该宿主版本：指纹表内版本直接算
    适配；表外版本（4.x 起按设计不登记、由安装链 derive）以安装链的只读预判为准——
    renderer_bridge.bridge_applicable 与实际打桥同一套判定，不算整包摘要、不写盘。
    「未登记」不等于「未适配」（issue #592）。返回 True/False；预判自身失败返回 None
    （无法判定，调用方按未适配处理）。"""
    if _host_registered(version):
        return True
    try:
        from renderer_bridge import bridge_applicable
        return bridge_applicable(pi.ASAR)
    except Exception:
        return None


def _auto_update_disabled(runtime):
    """插件自动更新是否不会拉起——口径与拉起层逐值一致（plugin_auto_update.py）：
    非 True 值（0/"false"/null 等）与损坏 config 都不拉起，提示不得谎称「已触发」；
    仅缺文件视为缺省开启。"""
    try:
        cfg = json.loads((runtime / "config.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return False   # 缺省开启（与 start_auto_update 的 cfg={} 同款）
    except Exception:
        return True    # 损坏 config 主链不拉起（plugin_auto_update.py except → return False）
    return not (isinstance(cfg, dict) and cfg.get("plugin_auto_update", True) is True)


def _compat_notice_line(runtime, host_version, *, undetermined=False):
    """未登记宿主版本的用户可见说明（拼进既有故障提示之后，或单独成条）。带上
    最近一次自动更新失败原因，让「检查过了、什么都没发生」变成可行动的信息
    （issue #247：市场清单被宿主 CLI 静默刷新失败卡住四天无人知晓）。显式关闭
    自动更新时如实说明，不谎称「已触发」。undetermined=True 表示只读预判没能给出结论
    （读档失败、非宿主包或状态不明）——此时只陈述事实，不断言「未登记适配、升级新版才
    恢复」：瞬时读档失败下把用户引去等新版，正是 issue #592 的那种误导。"""
    version = _plugin_version() or "?"
    if undetermined:
        line = (f"当前插件 v{version} 暂时无法确认能否适配 ZCode {host_version}"
                "（渲染桥预判没能给出结论），下次会话会重新确认"
                + ("；自动更新已被显式关闭，可手动检查。" if _auto_update_disabled(runtime)
                   else "：已触发插件自动更新。"))
    elif _auto_update_disabled(runtime):
        line = (f"当前插件 v{version} 未登记适配 ZCode {host_version}："
                "请升级插件（⚙ → 插件更新手动检查，自动更新已被显式关闭），"
                "升级并重启 ZCode 后状态条才会恢复。")
    else:
        line = (f"当前插件 v{version} 未登记适配 ZCode {host_version}："
                "已触发插件自动更新，升级到新版并重启 ZCode 后状态条才会恢复。")
    try:
        state = json.loads((runtime / "plugin-update.json").read_text(encoding="utf-8"))
        error = state.get("lastError") if isinstance(state, dict) else None
        if isinstance(error, dict) and isinstance(error.get("message"), str) and error["message"]:
            line += f"最近一次自动更新失败：{error['message'][:200]}"
    except Exception:
        pass
    return line


def _notify_compat_once(runtime, pi, out, host_version):
    """已注入（或刚装好）但渲染桥按未知版本跳过（skipped-unknown）时的去重提示：
    同一宿主版本 × 已装版本只提示一次——状态条仍有运行时动态桥 + DB 轮询兜底，
    反复提示是打扰；宿主升级或插件换版后重新提示。同时再拉一次强制更新（run_hook
    开头那次不带桥结果；双拉由更新锁串行化，代价是一次检查）。任何失败只进 stderr，
    绝不影响 hook 主流程。"""
    try:
        from plugin_auto_update import start_auto_update
        from restart_notice import PREFIX
        marker = {"hostBuild": host_version, "pluginVersion": _plugin_version()}
        marker_file = runtime / ".plugin-compat-notice.json"
        try:
            previous = json.loads(marker_file.read_text(encoding="utf-8"))
        except Exception:
            previous = None
        start_auto_update(runtime, pi, force=True)
        if previous == marker:
            return
        try:
            marker_file.write_text(json.dumps(marker, ensure_ascii=False), encoding="utf-8")
        except OSError:
            pass
        _nudge(out, PREFIX + _compat_notice_line(runtime, host_version),
               label="兼容性提醒", detail="当前插件版本未登记适配此 ZCode 版本。")
    except Exception as e:  # noqa: BLE001
        print(f"[zusage-plugin] 兼容性提示失败（已忽略）：{e}", file=sys.stderr)


# ── Zero-Patch 纯原生模式────────────────────────────────
# 插件不向 app.asar 注入任何代码时的可用面：原生扩展、MCP 与三份命令都不读运行目录的
# inject-main.cjs / config.json / ext-open-request.json。下面的检查只看插件目录里的 manifest
# 与文件是否在位，不执行任何东西。
ZERO_PATCH_NOTICE_HEAD = "Zero-Patch 纯原生模式"
ZERO_PATCH_NOTICE = (
    ZERO_PATCH_NOTICE_HEAD + "：zcode-token-usage-statusbar 插件当前没有向 ZCode 客户端注入任何代码，"
    "桌面用量状态条与回答末尾的逐问速率行不显示；原生扩展（「上下文洞察」与「上下文组成」面板）、"
    "/usage 与 /context 命令、token_usage MCP 工具照常可用。")
ZERO_PATCH_CONTEXT = (
    "【用户可见·运行模式说明】请在下一条最终回复正文的第一行，用 Markdown 引用块原样告知用户"
    "（这是中性说明，不是故障：不要建议重试安装或重新开启注入，也不要自行退出或重启客户端）：\n> "
    + ZERO_PATCH_NOTICE + "\n告知之后继续回答用户当前问题。")
NATIVE_TITLES = (("extension", "上下文扩展"), ("mcp", "MCP"), ("commands", "命令"))
# 视图页面由 extension-main.cjs 的 ctx.views.register 登记为 entry（manifest 的 contributes.views 只有 id）
NATIVE_VIEW_ENTRIES = ("extension-view-insights.js", "extension-view-context.js", "extension-view-market.js",
                         "extension-view-assets.js")
NATIVE_COMMANDS = ("usage.md", "context.md", "zusage-doctor.md")
NATIVE_MCP_SCRIPT = "usage_mcp.py"
NATIVE_MCP_TOOL = "token_usage"


def _plugin_file(root, relative):
    """插件目录下的文件是否在位；越出插件目录的相对路径、读不了的路径一律按不在位处理。"""
    try:
        target = (root / relative).resolve()
        target.relative_to(root.resolve())
        return target.is_file()
    except (OSError, ValueError, RuntimeError):
        return False


def _mcp_launches_script(server):
    """.mcp.json 的一个服务声明是否就是启动本插件 usage_mcp.py 的 stdio 命令。"""
    if not isinstance(server, dict) or not isinstance(server.get("command"), str) or not server["command"]:
        return False
    args = server.get("args")
    if not isinstance(args, list):
        return False
    for arg in args:
        if isinstance(arg, str) and arg.replace("\\", "/").rsplit("/", 1)[-1] == NATIVE_MCP_SCRIPT:
            return True
    return False


def probe_interpreter(exe, timeout=6.0):
    """无副作用解释器探针：`-I -c` 固定标准库代码，
    查版本 >=3.8、sqlite3 内存查询；不触碰真实数据库、不联网、不 import 重库、不消费 stdin。
    返回 (ok, detail)：ok 时 detail 为版本串，失败时为稳定错误码。测试经 monkeypatch 注入。"""
    code = ("import json,sqlite3,sys\n"
            "ok=True\n"
            "try:\n"
            "    con=sqlite3.connect(':memory:')\n"
            "    ok=bool(con.execute('select 1+1').fetchone()[0]==2)\n"
            "    con.close()\n"
            "except Exception:\n"
            "    ok=False\n"
            "print(json.dumps({'v':list(sys.version_info[:3]),'sq':ok}))")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        done = subprocess.run([exe, "-I", "-B", "-c", code], capture_output=True, timeout=timeout,
                              creationflags=flags)
    except subprocess.TimeoutExpired:
        return False, "PYTHON_STATE_UNKNOWN"
    except OSError as e:
        return False, "PYTHON_NOT_FOUND" if getattr(e, "errno", None) == errno.ENOENT else "PYTHON_SPAWN_FAILED"
    if done.returncode == 9009:
        return False, "PYTHON_SPAWN_FAILED"
    if done.returncode != 0:
        return False, "PYTHON_STATE_UNKNOWN"
    try:
        parsed = json.loads(done.stdout.decode("utf-8", "replace").strip().splitlines()[-1])
        version, sq = list(parsed["v"]), bool(parsed["sq"])
    except (ValueError, IndexError, KeyError, TypeError):
        return False, "PYTHON_STATE_UNKNOWN"
    if tuple(version) < (3, 8, 0):
        return False, "PYTHON_VERSION_LOW"
    if not sq:
        return False, "SQLITE_UNAVAILABLE"
    return True, ".".join(str(x) for x in version)


def native_chain(root=None):
    """原生链路三项只读检查，返回
    {"extension": (就绪, 说明), "mcp": (就绪, 说明), "commands": (就绪, 说明)}。
    上下文扩展 = manifest 声明了 extension 且入口与两个视图文件在位；MCP = .mcp.json 声明了启动
    usage_mcp.py 的服务、脚本在位且其中声明 token_usage 工具；命令 = 三份命令文件在位。
    任何一项读不出都按未就绪处理，不抛。"""
    root = Path(root or PLUGIN_ROOT)
    try:
        manifest = None
        for folder in (".zcode-plugin", ".claude-plugin"):
            value, _error = _doctor_json(root / folder / "plugin.json")
            if value is not None:
                manifest = value
                break
        extension = manifest.get("extension") if isinstance(manifest, dict) else None
        entry = extension.get("main") if isinstance(extension, dict) else None
        entry = entry if isinstance(entry, str) and entry else ""
        absent = [name for name in (entry, *NATIVE_VIEW_ENTRIES) if name and not _plugin_file(root, name)]
        if not entry:
            extension_state = (False, "插件 manifest 没有声明 extension")
        elif absent:
            extension_state = (False, "声明了扩展，但文件缺失：" + "、".join(absent))
        else:
            extension_state = (True, "manifest 已声明，入口与 %d 个视图文件在位" % len(NATIVE_VIEW_ENTRIES))

        config, _error = _doctor_json(root / ".mcp.json")
        servers = config.get("mcpServers") if isinstance(config, dict) else None
        if not isinstance(servers, dict):
            servers = config if isinstance(config, dict) else {}
        declared = any(_mcp_launches_script(server) for server in servers.values())
        script = root / NATIVE_MCP_SCRIPT
        tool_named = False
        try:
            tool_named = script.is_file() and ('"%s"' % NATIVE_MCP_TOOL) in script.read_text(
                encoding="utf-8", errors="replace")
        except OSError:
            tool_named = False
        if not declared:
            mcp_state = (False, ".mcp.json 没有声明启动 %s 的服务" % NATIVE_MCP_SCRIPT)
        elif not tool_named:
            mcp_state = (False, "%s 缺失，或其中没有声明 %s 工具" % (NATIVE_MCP_SCRIPT, NATIVE_MCP_TOOL))
        else:
            mcp_state = (True, ".mcp.json 已声明 %s（stdio，%s 在位）" % (NATIVE_MCP_TOOL, NATIVE_MCP_SCRIPT))

        absent = [name for name in NATIVE_COMMANDS if not _plugin_file(root, "commands/" + name)]
        if absent:
            commands_state = (False, "命令文件缺失：" + "、".join("/" + name[:-3] for name in absent))
        else:
            commands_state = (True, "三份命令文件在位（/usage、/context、/zusage-doctor）")
        return dict(zip((key for key, _title in NATIVE_TITLES),
                        (extension_state, mcp_state, commands_state)))
    except Exception as e:  # noqa: BLE001 — 检查自身出错按全部未就绪上报，不抛
        return {key: (False, "这一项检查没能完成（%s）" % e.__class__.__name__) for key, _title in NATIVE_TITLES}


def _native_ready(root=None):
    return all(ok for ok, _detail in native_chain(root).values())


def _zero_patch_hint_due(runtime):
    """Zero-Patch 一次性运行模式说明该不该发：原生链路就绪，且当前
    插件版本还没提示过。该发时先把版本记进 nudge marker——记不了账就不发（否则每个会话都来
    一遍）；任何失败都按不发处理，绝不影响 hook。"""
    try:
        if not _native_ready():
            return False
        version = _plugin_version()
        if not version:
            return False
        marker = nudge_marker(runtime)
        try:
            shown = marker.read_text(encoding="utf-8").strip()
        except OSError:
            shown = ""
        return shown != version and write_marker(marker, version)
    except Exception:  # noqa: BLE001
        return False


def _injection_blocked(pi):
    """本轮自动安装明确无法注入：目标只读 / 权限不足，
    且没有在等客户端退出的待替换安装包——pending 会在完全退出后完成注入，不属于 Zero-Patch。
    判定失败按「不成立」处理。"""
    try:
        if pi.ASAR is None or pi.pending_operation() == "install":
            return False
        return not pi.target_writable()
    except Exception:  # noqa: BLE001
        return False


LAST_DIAG = None   # 最近一次 run_hook 的兼容性诊断；session-start.py 读走记入 plugin-session-start.json


def _sync_launchd_watcher(runtime, pi, *, enabled=True):
    """Best-effort cross-platform app.asar watcher sync (macOS launchd / Linux systemd / Windows schtasks)."""
    if not (sys.platform == "darwin" or sys.platform.startswith("linux") or sys.platform == "win32"):
        return
    if (os.environ.get("ZUSAGE_PLUGIN_RUNTIME") or os.environ.get("ZUSAGE_PLUGIN_ASAR")) and not os.environ.get("RAXBOX_LAUNCHD_HOME"):
        return
    try:
        if enabled:
            if optout_marker(runtime).exists():
                return
            if hasattr(pi, "ensure_asar_watcher"):
                pi.ensure_asar_watcher(asar_path=pi.ASAR, runtime_path=runtime, quiet=True)
            elif hasattr(pi, "ensure_launchd_watcher") and sys.platform == "darwin":
                pi.ensure_launchd_watcher(asar_path=pi.ASAR, runtime_path=runtime, quiet=True)
        else:
            if hasattr(pi, "remove_asar_watcher"):
                pi.remove_asar_watcher(runtime_path=runtime, quiet=True)
            elif hasattr(pi, "remove_launchd_watcher") and sys.platform == "darwin":
                # 只在 pi 缺 remove_asar_watcher 时可达——本仓任何版本都不会走到（两者由同一个提交 e7ad8a7b
                # 引入，缺 remove_asar_watcher 的版本连 remove_launchd_watcher 也没有），只可能是来历不明的
                # 旧模块；这类模块同样不认 runtime_path 形参，传了反而 TypeError 让卸载落空，所以保持原样
                pi.remove_launchd_watcher(quiet=True)
    except Exception:
        pass


def run_hook():
    """SessionStart hook 主体：返回 hook 协议 JSON dict。任何异常都转成合法输出，
    绝不影响会话；patch_install 的人类可读输出重定向到 stderr，保证 stdout 纯 JSON。"""
    global LAST_DIAG
    LAST_DIAG = None
    out = {"suppressOutput": True}
    runtime = Path(os.environ.get("ZUSAGE_PLUGIN_RUNTIME") or default_runtime())
    try:
        runtime, pi = resolve_paths()
        sync_runtime(runtime, pi.ASAR)
        # 独立安装遗留的 MCP 注册与插件 .mcp.json 并存会让宿主每会话拉起双份 usage_mcp；
        # 清理是尽力而为的附加步骤，任何失败只进诊断，绝不挡会话（optout 也照常清理）。
        try:
            legacy_mcp = dedupe_legacy_mcp(runtime)
        except Exception as e:  # noqa: BLE001 — hook 契约：任何异常都不得上抛
            legacy_mcp = "skipped-error"
            print(f"[zusage-plugin] 遗留 MCP 清理失败（已忽略）：{e}", file=sys.stderr)
        # 稳态只读归档缓存：asar 身份戳、插件目录/版本、
        # 注入行与中继代际均未变且磁盘无任何待替换产物时，免重读数百 MB 归档头表与
        # 渲染桥扫描；sync_runtime / dedupe_legacy_mcp / start_auto_update / optout /
        # save_runtime_config / _revive_orphan_pending 全部照常执行。
        cached_asar = _read_asar_cache(runtime, pi, pi.ASAR) if pi.ASAR is not None else None
        if (cached_asar is not None and cached_asar.get("patchesPresent") is True
                and not _has_pending_artifacts(pi)):
            LAST_DIAG = {"hostBuild": cached_asar.get("hostBuild"),
                         "pluginVersion": _plugin_version(), "injected": True}
            if legacy_mcp != "absent":
                LAST_DIAG["legacyMcp"] = legacy_mcp
            try:
                from plugin_auto_update import start_auto_update
                start_auto_update(runtime, pi, force=False)
            except Exception as e:
                print(f"[zusage-plugin] 后台更新启动失败（已忽略）：{e}", file=sys.stderr)
            if optout_marker(runtime).exists():
                return out
            save_runtime_config(runtime, pi)
            _sync_launchd_watcher(runtime, pi, enabled=True)
            _revive_orphan_pending(pi)
            LAST_DIAG["bridge"] = "present"
            LAST_DIAG["mobileRelay"] = "present"
            return out
        snapshot = None
        if pi.ASAR is not None and getattr(pi, "REUSE_ARCHIVE_SNAPSHOT", False) is True:
            try:
                snapshot = pi._archive_snapshot(pi.ASAR)
            except Exception:
                pass  # The legacy loader and version probes can still report what is readable.
        entry, package = snapshot[1:] if snapshot is not None else (None, None)
        verified_zcode = (isinstance(package, dict) and isinstance(package.get("name"), str)
                          and "zcode" in package["name"].lower())
        st = injected_status(pi, entry=entry)
        # 兼容性预判（issue #247）：已装版本带不动当前宿主 build 时，未注入分支的自动更新
        # 绕过 1h 限频立即升级——只重装旧版永远修不好状态条。「带不动」= 未登记指纹表且
        # 安装链只读预判确认结构推导也被拒；表外版本能推导的（4.x）装上即恢复，不算
        # （issue #592：曾把 4.x 一律判成未适配，引导用户去等一个不存在的新版）。预判失败
        # 按未适配处理，保留 #247 的 fail-safe。optout 不豁免更新（既有契约），故预判在
        # optout 检查之前。
        host_version = _host_build(pi, package=package)
        unregistered = host_version is not None and not _host_registered(host_version)
        # 预判只在「未登记 ∧ 未注入」时执行（4.x 恒为未登记，已注入时不能每次会话白探一次）。
        # 三态留到尾注：「无法判定」与「推导被拒」同样按未适配强制更新（fail-safe），但文案
        # 不能把读档失败说成「未登记适配」（issue #592 同款误导）。
        probe_needed = unregistered and st is False
        adaptation = _host_adapted(pi, host_version) if probe_needed else None
        unsupported = probe_needed and adaptation is not True
        undetermined = unsupported and adaptation is None
        LAST_DIAG = {"hostBuild": host_version, "pluginVersion": _plugin_version(), "injected": st}
        if legacy_mcp != "absent":   # 只在真有遗留注册或清理失败时留档，别给常态诊断加噪声
            LAST_DIAG["legacyMcp"] = legacy_mcp
        try:
            from plugin_auto_update import start_auto_update
            start_auto_update(runtime, pi, force=unsupported)
        except Exception as e:
            print(f"[zusage-plugin] 后台更新启动失败（已忽略）：{e}", file=sys.stderr)
        if optout_marker(runtime).exists():
            # 卸载已排定待收尾（豁免标记随排定写入，issue #860）：豁免分支到此为止，但剥离还得
            # 有人收尾——排定时拉起的监控被关掉或随宿主回收时在这里补拉，客户端完全退出后完成。
            if _staged_operation(pi, "remove"):
                _revive_orphan_pending(pi)
            # Zero-Patch 纯原生模式的一次性运行模式说明——optout 下
            # 唯一允许的会话提示。没有桌面客户端（远端会话）或注入仍在位（状态条模式）时照旧静默。
            if st is False and _zero_patch_hint_due(runtime):
                LAST_DIAG["zeroPatch"] = True
                out["systemMessage"] = ZERO_PATCH_NOTICE
                out["hookSpecificOutput"] = {"hookEventName": "SessionStart",
                                             "additionalContext": ZERO_PATCH_CONTEXT}
            return out
        if st is None:
            _clear_asar_cache(runtime)
            return out  # 本机没有可定位的桌面客户端（远程会话等），静默
        save_runtime_config(runtime, pi)
        if st:
            _sync_launchd_watcher(runtime, pi, enabled=True)
            bridge, mobile = ensure_archive_patches(pi, snapshot=snapshot)
            if bridge.get("status") != "pending" and mobile.get("status") != "pending":
                _revive_orphan_pending(pi)
            LAST_DIAG["bridge"] = bridge.get("status")
            LAST_DIAG["mobileRelay"] = mobile.get("status")
            if (verified_zcode and bridge.get("status") == "present" and mobile.get("status") == "present"
                    and not _has_pending_artifacts(pi)):
                _write_asar_cache(runtime, pi, pi.ASAR,
                                  host_build=host_version, patches_present=True)
            else:
                _clear_asar_cache(runtime)
            if unregistered and bridge.get("status") == "skipped-unknown":
                _notify_compat_once(runtime, pi, out, host_version)
            _mobile_pending_notice(out, pi, mobile)
            return _bridge_notice(out, bridge, pi, quiet_hook=True)   # 桥缺席由运行时动态桥兜底
        # 仅移除中继钩子也可能在无 loader 的归档上留下待收尾包；后续 SessionStart
        # 必须让位于显式卸载，否则自动安装会把 remove pending 反向覆盖成 install。
        try:
            pending = pi.pending_operation()
        except Exception:
            pending = None
        if pending == "remove":
            # 卸载已排定、豁免标记却还没写（本版本之前排定的待收尾卸载）：补写——卸载意图先于
            # 自动安装，收尾完成后不得再装回（issue #860）。只认合法的待收尾包。
            if _staged_operation(pi, "remove"):
                write_marker(optout_marker(runtime))
            _clear_asar_cache(runtime)
            _revive_orphan_pending(pi)
            LAST_DIAG["pendingOperation"] = "remove"
            return out
        # 未注入：自动安装始终开启，失败只保留故障提示（补丁排定/受保护目录/请重试）
        with _quiet_hook_install():
            ok = _install_overlay(runtime, pi)
        if ok:
            _clear_asar_cache(runtime)
            _sync_launchd_watcher(runtime, pi, enabled=True)
            bridge = ensure_renderer_bridge(pi, quiet_monitor=True)
            clear_markers(runtime)
            LAST_DIAG["bridge"] = bridge.get("status")
            LAST_DIAG["injected"] = True   # 自动安装刚成功：诊断按安装后的真实状态记录
            if unregistered and bridge.get("status") == "skipped-unknown":
                _notify_compat_once(runtime, pi, out, host_version)   # 装上了也带不动此宿主：明确说明，不静默（issue #247）
            return _bridge_notice(out, bridge, pi, quiet_hook=True)   # 自动安装刚成功（注入行在位）：同上，桥缺席静默交给运行时兜底
        if verified_zcode:
            _write_asar_cache(runtime, pi, pi.ASAR,
                              host_build=host_version, patches_present=False)
        else:
            _clear_asar_cache(runtime)
        from restart_notice import PREFIX
        # 当前已装版本带不动此宿主时，三条故障提示都补上兼容性说明与最近失败原因：
        # 反复「已排定」至少要讲清为什么排定也修不好（issue #247）。能推导适配的表外版本
        # 不带这条尾注——排定后完全退出即恢复，与插件版本无关（issue #592）。预判无法判定
        # 时尾注只说「暂时无法确认」，不下「升级新版才恢复」的结论。
        compat_tail = ""
        if unsupported:
            compat_tail = "\n" + _compat_notice_line(runtime, host_version, undetermined=undetermined)
        if _staged_operation(pi, "install"):
            # 自动安装已排定（只等客户端退出）：自愈监听此刻就注册，与手动安装同一时机（issue #847）
            _sync_launchd_watcher(runtime, pi, enabled=True)
        waiting = _pending_install_waiting(pi)
        if waiting:
            # issue #185：「所有窗口」常被理解成「关掉窗口即退出」，Windows 客户端
            # 驻留托盘/后台时收尾永远等不到空档——点名关窗不等于退出与核对办法。
            _nudge(out, PREFIX + "状态条补丁已排定：完全退出 ZCode 后"
                     "会自动完成替换，之后重新打开即可生效，无需重试安装。"
                     "注意关闭窗口不等于退出：若关窗后仍未替换，说明 ZCode 仍驻留托盘/后台，"
                     "请从托盘图标退出，或在任务管理器中确认没有 ZCode 进程残留。"
                     "客户端增强补丁尚未就绪，后续 SessionStart 将继续补装，可能需要再次完全退出。"
                     "不需要请运行 /uninstall-overlay，之后不再提示。" + compat_tail)
        elif waiting is False:
            # 受保护目录（issue #130）：「无需重试」是假承诺，提权重跑才是
            # 唯一解——它复用已排定的待收尾包并重建提权收尾监控，秒级完成。
            script = PLUGIN_ROOT / "overlay_install.py"
            if os.name == "nt":
                action = f'以管理员身份打开终端，执行 "{PYEXE}" "{script}" install'
            else:
                action = f'执行 sudo env HOME="$HOME" PATH="$PATH" python3 "{script}" install'
            _nudge(out, (PREFIX + "状态条补丁已排定，但 ZCode 安装在受保护目录，"
                         "当前身份无法完成替换，也不会自动重建收尾进程。"
                         f"请{action}（会复用已排定的补丁，很快），"
                         "然后完全退出 ZCode（所有窗口）并重新打开。"
                         "不需要请运行 /uninstall-overlay，之后不再提示。" + compat_tail))
        else:
            retry_message = (PREFIX + "用量状态条自动安装未完成。"
                             "请运行 /install-overlay 重试；"
                             "不需要请运行 /uninstall-overlay，之后不再提示。"
                             "如果仍然失败，请查看客户端插件日志。" + compat_tail)
            if _injection_blocked(pi) and _zero_patch_hint_due(runtime):
                # 目标明确无法注入（只读 / 权限不足，且没有待替换包）：同一条提醒里带一次 Zero-Patch
                # 运行模式说明——故障指引原样保留，中性说明本身不含安装指引。
                LAST_DIAG["zeroPatch"] = True
                retry_message += "\n" + ZERO_PATCH_NOTICE
            _nudge(out, retry_message)
        return out
    except Exception as e:  # noqa: BLE001 — hook 绝不能抛
        message = f"zusage 插件自检失败（已忽略）：{e}"
        if optout_marker(runtime).exists():
            print("[zusage-plugin] " + message, file=sys.stderr)
            return {"suppressOutput": True}
        out["systemMessage"] = message
        out["hookSpecificOutput"] = {"hookEventName": "SessionStart", "additionalContext": message}
        return out


def _doctor_json(path):
    """读一个 JSON 文件：返回 (对象, 错误文案)。文件不存在时两者都是 None。"""
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, None
    except (OSError, ValueError) as e:
        return None, f"无法解析（{e.__class__.__name__}）"
    return (value, None) if isinstance(value, dict) else (None, "不是 JSON 对象")


# 监听没注册成的原因留痕（patch_install._record_watch_register 写，三平台注册链都会写）。
WATCH_REGISTER_NAME = "asar-watcher-register.json"
# 留痕会写的原因全集＝patch_install 各注册链「没注册成」的分支；两边要一起改。
WATCH_REGISTER_REASONS = ("create_failed", "no_asar", "no_pythonw", "asar_not_writable", "no_systemd", "stage_failed")
# 留痕里的 error 是外部工具输出 / 异常文本，拼进行内说明前压成单行：换行与控制符能在体检输出里伪造第二条目，
# bidi / 零宽字符能在单行内做视觉伪装（与 patch_install._watch_oneline 同一份字符类，两边要一起改）
_WATCH_TEXT_NOISE = re.compile(r"[\s\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+")
_WATCH_COUNT_MAX = 10 ** 6   # 留痕可被本地改写：次数只用来显示，钳住量级免得拼出超长说明
# 同上：error 只保留写盘侧同样的上限（patch_install._record_watch_register 里 `_watch_oneline(error)[:300]` 的那个数）
# 两处分属不同模块、没有可共享的导入点，由 tests/test_zusage_doctor.py 的一致性守卫钉住相等
_WATCH_ERROR_MAX = 300


def _watch_oneline(text):
    return _WATCH_TEXT_NOISE.sub(" ", str(text or "")).strip()


def _watch_register_failure(note, platform=None):
    """注册失败留痕 → (级别, 说明, 建议动作)；没有留痕、或原因不认识（未来版本的新原因按未注册的常规文案走）返回 None。

    级别看用户能不能处理：报错、缺文件、没权限是 WARN；环境本身没有 systemd（no_systemd）是 OK——它不是
    故障，但同样不再承诺「下次会话会自动补注册」。说明只转述留痕里的报错（压成单行的引用数据），与平台
    无关；带平台字样的有三处，都按 platform 取（不传按运行平台）：建议动作里 Windows 的
    「拒绝访问／安全软件／管理员」一段、asar_not_writable 的建议动作（macOS 授权提示／Linux 以 root 身份
    运行／其它只说运行）、没写 error 时的兜底说明。"""
    if not isinstance(note, dict):
        return None
    reason = note.get("reason")
    if reason not in WATCH_REGISTER_REASONS:
        return None
    platform = sys.platform if platform is None else platform
    error = _watch_oneline(note.get("error"))[:_WATCH_ERROR_MAX]
    try:
        count = min(max(int(note.get("count")), 0), _WATCH_COUNT_MAX)
    except (TypeError, ValueError):
        count = 1
    try:
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(float(note.get("at"))))
    except (TypeError, ValueError, OSError, OverflowError):
        when = ""
    stamp = f"（{when}）" if when else ""
    if reason == "create_failed":
        windows = ""
        if platform == "win32":
            windows = "若持续「拒绝访问」：检查安全软件是否拦截计划任务创建，或以管理员身份运行一次 /install-overlay；"
        fallback = "schtasks /Create 失败" if platform == "win32" else "注册命令失败"
        return (
            "WARN",
            f"未注册：{'已连续失败 %d 次' % count if count > 1 else '上次注册失败'}{stamp}——{error or fallback}",
            "后台自愈监听不可用：每次会话启动会自动重试；运行 /install-overlay 可看到完整报错。"
            + windows
            + "期间 ZCode 升级后由会话启动钩子补排定替换包，需完全退出 ZCode 再打开",
        )
    if reason == "no_systemd":
        return ("OK", "未注册（当前 Linux 环境没有可用的 systemd，属预期，不影响主功能）", None)
    what, tail, fix = {
        "no_pythonw": ("找不到无窗口 pythonw.exe", "已跳过注册",
                       "确认已安装带 pythonw.exe 的 Python 后重跑 /install-overlay"),
        "no_asar": ("未找到 app.asar", "已跳过注册", "确认 ZCode 安装路径后重跑 /install-overlay"),
        "asar_not_writable": ("app.asar 对当前用户不可写", "已跳过注册",
                              "非 root 运行且 app.asar 不可写时自动注册会一直跳过；需要后台自愈时"
                              + ("运行 /install-overlay，提示需要权限时按提示授权" if platform == "darwin"
                                 else "以 root 身份运行 /install-overlay" if platform.startswith("linux")
                                 else "运行 /install-overlay")),
        "stage_failed": ("系统级自愈脚本副本（root 属主）写入失败", "已放弃注册",
                         "确认 /usr/lib/raxbox 可写且属主为 root 后，以 root 重跑 /install-overlay"),
    }[reason]
    return ("WARN", f"未注册：{what}，{tail}{stamp}", f"后台自愈监听不可用：{fix}")


# 开发部署备份积压提示阈值（zusage-doctor.md（git 历史） 检查项「开发部署备份」）：保留策略的稳态是
# scripts/deploy_hot.py --prune-backups 的「每目标最新 10 个 + 24 小时地板」，
# 健康开发节奏下顶层备份远低于此；2026-12-04 真机积压实测 168 个 / 约 137 MiB 属异常。
# 这只是中性行的触发线，不是故障判定。
DOCTOR_BACKUP_COUNT_HINT = 30
DOCTOR_BACKUP_BYTES_HINT = 32 * 1024 * 1024
_DOCTOR_BACKUP_NAME = re.compile(r"\.pre-([A-Za-z0-9._-]{1,40})-(\d{8}-\d{6})-(.+)$")


def _doctor_dev_backups(runtime):
    """只读统计运行目录顶层属于开发部署备份的文件：与 deploy_hot --prune-backups 的认领规则同口径
    （正本在该脚本），严格匹配 `.pre-<原因>-<时间戳>-<文件名>`——文件名段在 RUNTIME_FILES 内、
    时间戳能按 %Y%m%d-%H%M%S 解析才算；目录、符号链接、重解析点与其余形状一律不计。
    返回 (数量, 合计字节)；任何 OSError（目录读不了、条目 stat 失败）静默降级为 None——提示行
    不出现，也不拖慢体检。"""
    try:
        entries = list(os.scandir(os.fspath(runtime)))
    except OSError:
        return None
    count = total = 0
    for entry in entries:
        try:
            entry_stat = entry.stat(follow_symlinks=False)
            if entry.is_symlink() or not stat.S_ISREG(entry_stat.st_mode):
                continue
            if os.name == "nt" and entry_stat.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                continue
            match = _DOCTOR_BACKUP_NAME.fullmatch(entry.name)
            if match is None or match.group(3) not in RUNTIME_FILES:
                continue
            time.strptime(match.group(2), "%Y%m%d-%H%M%S")
        except (OSError, ValueError):
            continue
        count += 1
        total += entry_stat.st_size
    return count, total


def _doctor_human_bytes(size):
    if size >= 1024 * 1024:
        return f"{size / (1024 * 1024):.1f} MiB"
    if size >= 1024:
        return f"{size / 1024:.1f} KiB"
    return f"{size} 字节"


def _doctor_storage():
    """宿主插件存储根（…/cli/plugins），取值顺序同宿主：ZCODE_STORAGE_DIR、宿主 CLI 配置的
    storage.dir、默认 ~/.zcode。项目级配置不参与，体检在任何工作目录下结果一致。"""
    home = real_home()
    directory = os.environ.get("ZCODE_STORAGE_DIR", "").strip()
    if not directory:
        config, _ = _doctor_json(host_cli_config())
        storage = config.get("storage") if config else None
        if isinstance(storage, dict) and isinstance(storage.get("dir"), str):
            directory = storage["dir"].strip()
    root = home / ".zcode"
    if directory:
        root = home / directory[2:] if directory.startswith("~/") else Path(directory).expanduser()
        root = root if root.is_absolute() else home / root
    return (root if root.name == "cli" else root / "cli") / "plugins"


def _doctor_channel(source):
    """市场登记的来源形态换算成更新渠道说明。"""
    if not isinstance(source, dict):
        return "无法识别"
    kind, url = source.get("source"), str(source.get("url") or "")
    if kind == "directory":
        return "本地目录市场（宿主按目录内容直接更新）"
    if kind == "url":
        return "清单直链"
    if kind in ("github", "git"):
        ref = source.get("ref")
        if ref == "plugin-releases":
            return "正式 Release 渠道（GitHub）"
        if ref == "plugin-releases-gitcode":
            return "正式 Release 渠道（GitCode）"
        where = "GitCode" if url.startswith("https://gitcode.com/") else "GitHub"
        return f"仓库源码（跟随 {ref or '默认分支'}，{where}，不经发布包校验）"
    return "无法识别"


def _doctor_macos_update(pi):
    """macOS：只读判断 ZCode.app 的签名状态会不会挡住它自带的自动更新（issue #928）。
    状态条旧版本改写 asar 后会 ad-hoc 重签，把签名要求换成 cdhash，更新器校验官方更新包
    过不了。只跑 `codesign -dv` 与 `-d -r-` 读签名信息——不校验封条、不清属性、不重签、
    不落盘。返回 "adhoc_cdhash"（签名要求已是 cdhash：更新会失败）/ "adhoc_official"
    （签名是 ad-hoc 但要求仍是官方 Developer ID 形状：更新可用，2026-12-15 真机实证）/
    "vendor"（仍是开发者签名）/ "unknown"；非 macOS 或 asar 不在 .app 内返回 None
    （不适用，体检不出这一行）。"""
    if sys.platform != "darwin":
        return None
    bundle = Path(pi.ASAR).parent.parent.parent
    if bundle.suffix != ".app" or not (bundle / "Contents").is_dir():
        return None
    try:
        probe = subprocess.run(["codesign", "-dv", "--verbose=2", str(bundle)],
                               check=False, capture_output=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    if probe.returncode != 0:
        return "unknown"   # 未签名 / 不是合法 bundle / codesign 自身出错：一律不下结论
    text = (probe.stderr or b"").decode("utf-8", "replace")
    if not re.search(r"^Signature=adhoc\s*$", text, re.M):
        return "vendor" if re.search(r"^Identifier=", text, re.M) else "unknown"
    # ad-hoc 签名分两种：要求被换成 cdhash（重签的默认后果，更新会失败）与要求仍是官方
    # 要求（显式写回过，更新可用）。读签名要求分辨；读不到按坏形态提示（保守）。
    try:
        req = subprocess.run(["codesign", "-d", "-r-", str(bundle)],
                             check=False, capture_output=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return "adhoc_cdhash"
    req_text = (req.stderr or b"").decode("utf-8", "replace") if req.returncode == 0 else ""
    return "adhoc_official" if "anchor apple generic" in req_text else "adhoc_cdhash"


def doctor(runtime, pi):
    """只读体检（/zusage-doctor 背后就是它）：逐项给出
    [OK]/[WARN]/[FAIL] 与建议动作。返回 (文本, 统计)；任何一项出错都只记成该组的 FAIL。
    另有中性行 [INFO]：不计入统计，也不进建议动作。"""
    lines, counts, ranked = [], {"OK": 0, "WARN": 0, "FAIL": 0}, []
    facts = {}

    def _reconcile_same(left, right):
        return os.path.normcase(os.path.abspath(left)) == os.path.normcase(os.path.abspath(right))

    def add(level, item, detail, action=None, rank=4):
        counts[level] += 1
        lines.append(f"  [{level}] {item}: {detail}")
        if action is not None and all(action != text for _, text in ranked):
            ranked.append((rank, action))

    def info(item, detail):
        lines.append(f"  [INFO] {item}：{detail}")

    def section(title, body):
        lines.extend(("", title))
        try:
            body()
        except Exception as e:  # noqa: BLE001 — 一组检查出错不挡其余各组
            add("FAIL", title, f"这一组检查没能完成（{e.__class__.__name__}: {e}）")

    restart = "完全退出 ZCode（从托盘退出，只关窗口不算）再重新打开"
    reinstall = ("插件没有装上：按 README「安装方法」重新安装；GitHub 连不上时改用 "
                 "https://gitcode.com/tanranran/zcode-token-usage-statusbar.git#plugin-releases-gitcode")

    def environment():
        add("OK", "Python", f"{sys.version_info[0]}.{sys.version_info[1]}（{PYEXE}）")
        add("OK", "平台与运行目录", f"{sys.platform}；{runtime}"
            + ("（已存在）" if runtime.is_dir() else "（尚未创建，首次安装时生成）"))

    def registration():
        version = _plugin_version()
        add("OK", "当前插件版本", version or "读不到 manifest")
        storage = _doctor_storage()
        inventory, error = _doctor_json(storage / "installed_plugins.json")
        record = next((item for item in (inventory or {}).get("plugins", [])
                       if isinstance(item, dict) and item.get("id") == PLUGIN_ID), None)
        if error or record is None:
            add("FAIL", "插件安装登记", f"{storage} 里没有本插件的安装记录" if not error
                else f"installed_plugins.json {error}", reinstall, rank=1)
        else:
            installed = Path(str(record.get("installPath") or ""))
            present = installed.is_dir()
            add("OK" if present else "FAIL", "插件安装登记",
                f"v{record.get('version')}（{record.get('scope')}）{installed}" if present
                else f"登记的安装目录不存在：{installed}", None if present else reinstall, rank=1)
            if record.get("version") != version:
                add("WARN", "插件版本", f"宿主登记 v{record.get('version')}，正在运行的副本 v{version}",
                    restart + "，让宿主加载新版本")
        config, error = _doctor_json(host_cli_config())
        if error:
            add("FAIL", "插件启用状态", f"宿主 CLI 配置 {error}，判断不了是否启用",
                f"修复或移走 {host_cli_config()} 后重跑本命令", rank=1)
            return
        plugins = config.get("plugins") if config else None
        plugins = plugins if isinstance(plugins, dict) else {}
        enabled = plugins.get("enabledPlugins")
        enabled = enabled.get(PLUGIN_ID) if isinstance(enabled, dict) else None
        if plugins.get("enabled") is False:
            add("FAIL", "插件启用状态", "宿主的插件总开关已关闭",
                "在 ZCode 设置的插件管理里打开插件总开关，然后新建会话", rank=1)
        elif enabled is False:
            add("FAIL", "插件启用状态", "本插件已被禁用",
                "在 ZCode 设置的插件管理里启用 ZCode Token Usage Statusbar，然后新建会话", rank=1)
        else:
            add("OK", "插件启用状态", "已启用" if enabled is True else "未显式设置，按默认启用")
        known, error = _doctor_json(storage / "known_marketplaces.json")
        market = next((item for item in (known or {}).get("marketplaces", [])
                       if isinstance(item, dict) and item.get("id") == MARKETPLACE_ID), None)
        if error or market is None:
            add("WARN", "市场登记", "没有 zusage-marketplace 的登记，更新时找不到来源", reinstall)
            return
        channel = _doctor_channel(market.get("source"))
        add("WARN" if channel.startswith("仓库源码") else "OK", "市场登记", channel,
            "想跟随正式版时，在 ZCode 设置的插件管理里把市场来源换成 "
            "https://github.com/ByteRax/zcode-token-usage-statusbar#plugin-releases"
            "（国内 https://gitcode.com/tanranran/zcode-token-usage-statusbar.git#plugin-releases-gitcode）"
            if channel.startswith("仓库源码") else None)
        failure = market.get("lastRefreshFailure")
        if isinstance(failure, dict) and failure.get("message"):
            add("WARN", "市场刷新", f"最近一次刷新失败：{str(failure['message'])[:200]}",
                "检查网络后重新打开 ZCode 再试")

    def client_and_injection():
        if pi.ASAR is None:
            facts["missing"] = True
            add("FAIL", "客户端归档", "没有找到 ZCode 的 app.asar",
                "确认 ZCode 桌面客户端的安装位置；装在非常见位置时，用环境变量 ZCODE_ASAR 指定 "
                "app.asar 的完整路径后重跑本命令", rank=1)
            return
        add("OK", "客户端归档", str(pi.ASAR))
        read_error = None
        try:
            if getattr(pi, "REUSE_ARCHIVE_SNAPSHOT", False) is True:
                _, entry, package = pi._archive_snapshot(pi.ASAR)
            else:
                entry, package = pi.entry_bytes_of(pi.ASAR), None
        except Exception as error:
            read_error, package = error, None
        facts["version"] = _host_build(pi, package=package)
        add("OK" if facts["version"] else "WARN", "客户端版本",
            facts["version"] or "读不到归档内的 package.json")
        if read_error is not None:
            raise read_error
        loader_lines = [match.group() for match in pi.ZUSAGE_LINE_RE.finditer(entry)]
        facts["injected"] = bool(loader_lines)   # 「原生链路」那一组据此给运行模式结论行
        if loader_lines == [pi.INJECT_LINE.encode()]:
            add("OK", "状态条注入", "已注入，指向当前运行目录")
        elif loader_lines:
            add("WARN", "状态条注入", "已注入，但指向另一个目录（下次安装会替换到当前运行目录）",
                "运行 /install-overlay")
        else:
            # 安装已排定时重跑 /install-overlay 只会复用同一个待替换包（issue #120）：注入行只报
            # 事实，该做的事由「待替换包」那一行给出
            staged = pi.pending_operation() == "install"
            facts["staged"] = staged
            # 卸载豁免下「新建或恢复会话也会自动安装」不成立：只给手动入口
            exempt = optout_marker(runtime).exists()
            add("FAIL", "状态条注入", "未注入（安装已排定，在等客户端退出，见下方待替换包）" if staged
                else "未注入（已豁免自动安装）" if exempt else "未注入",
                None if staged else "需要状态条时运行 /install-overlay" if exempt
                else "运行 /install-overlay；新建或恢复会话也会自动安装", rank=2)
        writable = pi.target_writable()
        facts["writable"] = writable
        if writable:
            add("OK", "安装目录可写", "可写")
        else:
            add("FAIL" if not loader_lines else "WARN", "安装目录可写",
                "当前身份写不了客户端安装目录（受保护目录）",
                "运行 /install-overlay，权限不足时按它的提示以管理员身份或 sudo 重跑同一条命令", rank=2)
        if package is not None:
            relay_ready, relay_detail = pi._relay_check_status(entry, package)
        else:
            legacy_check = getattr(pi, "_mobile_check_status", None)
            relay_detail = (legacy_check(pi.ASAR, entry) if callable(legacy_check)
                            else "无法检查（安装模块不支持中继诊断）")
            relay_ready = relay_detail in ("已注入", "patched")
        add("OK" if relay_ready else "WARN", "远控中继补丁", relay_detail)
        from renderer_bridge import _inspect_deploy
        # 只读体检：桥状态只看 kind / status / 版本，用不到写盘路径才需要的整包指纹
        # （实测 389 MB 归档算一次 SHA256 约 1.2 秒）；下方 _host_adapted 同样不算。
        kind, payload = _inspect_deploy(pi.ASAR, fingerprint=False)
        if kind == "patch":
            add("WARN", "逐问速率行补丁", f"未打上（客户端 {payload[4]}）",
                "运行 /install-overlay；状态条已注入时，新建或恢复会话也会自动补装")
        elif payload.get("status") == "present":
            add("OK", "逐问速率行补丁", "已部署")
        else:
            add("WARN", "逐问速率行补丁", f"{payload.get('status')}：{payload.get('detail')}")
        # 宿主版本没进指纹表、但安装链能按结构推导适配（含可打而尚未打上）时不算问题：
        # 判据与 hook 的兼容性提示同源（host-compat-notice.md（git 历史），issue #592），
        # 缺桥本身由上一行报告，这里只回答「这个插件版本带不带得动」。
        registered = _host_registered(facts["version"])
        adapted = _host_adapted(pi, facts["version"])
        if adapted is True:
            add("OK", "客户端版本适配",
                "当前插件已登记这个客户端版本" if registered else
                "当前插件按结构推导适配这个客户端版本（未登记指纹表）")
        elif adapted is False:
            add("WARN", "客户端版本适配",
                f"当前插件 v{_plugin_version() or '?'} 还没有登记 ZCode {facts['version']}，结构推导也被拒",
                "检查插件更新（状态条设置面板的「插件更新」）；宿主刚升级时等插件发适配版")
        else:
            # 预判给不出结论 ≠ 带不动：别把「无法判定」说成「等适配版」（issue #592 同款误导）
            add("WARN", "客户端版本适配",
                f"无法判定当前插件能否适配 ZCode {facts['version']}（渲染桥预判没能给出结论）",
                "稍后重跑 /zusage-doctor；持续出现时检查插件更新（状态条设置面板的「插件更新」）")
        # macOS：签名状态决定 ZCode 自带的自动更新能否通过（issue #928）。已知限制，
        # 不是装坏了：给出路（手动装新版），不让人重装；判不出只留中性说明。
        signature = _doctor_macos_update(pi)
        if signature == "adhoc_cdhash":
            add("WARN", "ZCode 自动更新",
                "这台 Mac 上的 ZCode 已被旧版本状态条重新签名，ZCode 自带的自动更新会失败"
                "（点「重启并更新」后打开的还是旧版本；现在的版本不再重签）",
                "升级 ZCode 不用等自动更新：完全退出 ZCode，从官网下载最新版覆盖安装，"
                "再打开并新建会话让状态条自动装回（见用户指南「Mac 上手动升级 ZCode」）")
        elif signature == "adhoc_official":
            add("OK", "ZCode 自动更新", "签名是 ad-hoc，但签名要求仍是官方的，自动更新可用")
        elif signature == "vendor":
            # 只说可证的事实：codesign -dv 不校验封条，分辨不出「改了 asar 但没重签」的路径，
            # 也不查 Authority／TeamIdentifier；现版本已不重签，这行只陈述签名形状
            add("OK", "ZCode 自动更新", "ZCode 未被状态条重新签名")
        elif signature == "unknown":
            info("ZCode 自动更新",
                 "无法判断 ZCode 的签名状态（codesign 没有给出可识别的结果）；"
                 "ZCode 升级失败时见用户指南「Mac 上手动升级 ZCode」")

    def pending_work():
        running = pi.client_running()
        add("OK", "客户端进程", "在运行" if running else "没检测到（按进程名探测，可能漏检）")
        operation = pi.pending_operation()
        if operation not in ("install", "remove"):
            add("OK", "待替换包", "无")
        else:
            try:
                pi.pending_tmp(operation)
                validity = "待替换包有效"
            except Exception:  # noqa: BLE001 — 校验没过的原因交给重跑安装解决
                validity = "待替换包校验没通过，重跑安装会重建"
            with pi.monitor_instance_lock() as free:
                monitored = not free
            if operation == "install":
                add("FAIL", "待替换包", f"{validity}，安装在等客户端退出（收尾监控"
                    f"{'在运行' if monitored else '没在运行'}）",
                    "安装已排定：完全退出 ZCode（从托盘退出，只关窗口不算）让收尾监控完成替换，"
                    "再重新打开；不需要重跑安装" if monitored else
                    "安装已排定，但现在没有收尾监控：重新打开 ZCode 并新建会话会自动补拉；"
                    "仍不生效时完全退出 ZCode 后，按 /install-overlay 输出里的命令手动收尾", rank=3)
            else:
                # 与安装待收尾同口径（issue #860）：卸载排定时会拉起收尾监控；监控不在时
                # 「让收尾监控完成卸载」是空话，要给出补拉与重跑两条出路。
                add("WARN", "待替换包",
                    f"{validity}，卸载在等客户端退出（收尾监控{'在运行' if monitored else '没在运行'}）",
                    "完全退出 ZCode（从托盘退出，只关窗口不算）让收尾监控完成卸载" if monitored else
                    "卸载已排定，但现在没有收尾监控：新建会话会自动补拉；"
                    "仍不生效时完全退出 ZCode 后重跑 /uninstall-overlay", rank=3)
        marker, error = _doctor_json(runtime / ".plugin-restart-required")
        if error:
            add("WARN", "待重启改动", f"标记读不出（{error}）", restart, rank=3)
        elif marker:
            version = f" v{marker['version']}" if isinstance(marker.get("version"), str) else ""
            add("WARN", "待重启改动", f"有（{marker.get('state')}{version}）", restart, rank=3)
        else:
            add("OK", "待重启改动", "无")

    def runtime_state():
        record, error = _doctor_json(runtime / "plugin-runtime.json")
        if error:
            add("WARN", "同步记录", f"plugin-runtime.json {error}")
        elif record:
            add("OK", "同步记录", f"版本 {record.get('version')}，来源 {record.get('plugin_root')}")
        else:
            add("WARN", "同步记录", "还没有（运行目录尚未同步过）", "运行 /install-overlay")
        missing, differ = [], []
        for name in RUNTIME_FILES:
            target, source = runtime / name, PLUGIN_ROOT / name
            if not target.is_file():
                missing.append(name)
            elif not source.is_file() or target.read_bytes() != source.read_bytes():
                differ.append(name)
        if missing or differ:
            detail = "；".join(part for part in (
                f"缺失 {', '.join(missing)}" if missing else "",
                f"与插件来源不同 {', '.join(differ)}" if differ else "") if part)
            add("WARN", "运行文件", detail, "运行 /install-overlay 重新同步运行目录")
        else:
            add("OK", "运行文件", f"{len(RUNTIME_FILES)} 个文件与插件来源一致")
        if (runtime / "config.json").exists() and load_runtime_config(runtime) is None:
            add("FAIL", "配置文件", "config.json 损坏或不是 JSON 对象",
                f"修复或移走 {runtime / 'config.json'} 后重跑本命令", rank=2)
        else:
            add("OK", "配置文件", "可解析" if (runtime / "config.json").exists()
                else "使用默认值（还没有 config.json）")
        if optout_marker(runtime).exists():
            add("WARN", "自动安装豁免", "存在 .plugin-overlay-optout：不会再自动安装状态条",
                "需要状态条时运行 /install-overlay")
        else:
            add("OK", "自动安装豁免", "无")
        record, error = _doctor_json(runtime / "plugin-session-start.json")
        if error:
            add("WARN", "会话启动记录", f"plugin-session-start.json {error}")
        elif record:
            result = record.get("result") if isinstance(record.get("result"), dict) else {}
            context = result.get("hookSpecificOutput") if isinstance(result.get("hookSpecificOutput"), dict) else {}
            message = context.get("additionalContext") or result.get("systemMessage")
            when = (time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(record["time"]))
                    if type(record.get("time")) in (int, float) else "时间未知")
            # Zero-Patch 的一次性运行模式说明（systemMessage 以固定抬头起头）是中性说明，不是故障
            notice = result.get("systemMessage")
            neutral = isinstance(notice, str) and notice.startswith(ZERO_PATCH_NOTICE_HEAD)
            if isinstance(message, str) and message and not neutral:
                add("WARN", "会话启动记录", f"{when}（{record.get('source') or '?'}）带着故障提示：{message}")
            elif neutral:
                add("OK", "会话启动记录",
                    f"{when}（{record.get('source') or '?'}）带着一次性的 Zero-Patch 纯原生模式运行说明")
            else:
                host = record.get("host") if isinstance(record.get("host"), dict) else {}
                add("OK", "会话启动记录",
                    f"{when}（{record.get('source') or '?'}）宿主 {host.get('hostBuild')}，"
                    f"插件 v{host.get('pluginVersion')}，注入 {host.get('injected')}，桥 {host.get('bridge')}")
        else:
            add("OK", "会话启动记录", "还没有（插件装好后第一次会话启动才写）")
        # 主进程业务域：只读监督核自己落盘的证据（.main-gen/evidence.json）。旧引导层、也从没落过证据的
        # 运行目录不出这一行；证据还在但进程已退出时只陈述上次运行的情况，不按现状报警
        evidence = read_gen_evidence(runtime)
        if isinstance(evidence, dict) or domain_groups(runtime):
            if not isinstance(evidence, dict):
                add("OK", "主进程业务域", "运行目录的引导层带主进程监督核，但还没有它落盘的证据（更新后尚未完全重启）")
            else:
                groups = evidence.get("groups") if isinstance(evidence.get("groups"), dict) else {}
                rows = {name: row for name, row in groups.items() if isinstance(row, dict)}
                identity = evidence.get("identity") if isinstance(evidence.get("identity"), dict) else {}
                pid = identity.get("pid")
                running = isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 and process_alive(pid)
                idle = sorted(name for name, row in rows.items() if row.get("state") == "ACTIVE")
                if not running:
                    add("OK", "主进程业务域", f"上次运行留下的证据（PID {pid} 已退出）；{len(idle)} 组当时在用")
                else:
                    broken = [name for name, row in rows.items() if row.get("state") != "ACTIVE"]
                    if broken:
                        detail = "；".join(f"{name} {rows[name].get('state')}：{str(rows[name].get('reason') or (rows[name].get('pending') or {}).get('reason') or '没有给出原因')[:120]}"
                                          for name in broken)
                        add("WARN", "主进程业务域", f"监督核在运行（PID {pid}）；{len(idle)} 组在用；{detail}"[:600],
                            restart + "，让停用的业务域按规范路径重新装配", rank=3)
                    else:
                        ready = runtime / ".main-gen" / "ready"
                        waiting = len([name for name in os.listdir(ready) if name.endswith(".json")]) if ready.is_dir() else 0
                        add("OK", "主进程业务域", f"监督核在运行（PID {pid}）；{len(idle)} 组全部在用"
                            + (f"；{waiting} 份就绪清单待核对（窗口全部隐藏或热更关闭时监督核不核对）" if waiting else ""))
                    # 渲染层挂载核验（issue #1010）：注入文本在位 ≠ 送码真的成功过。diag-<n>.json 的内容
                    # 取自渲染端 __zusageDiag，只有注入脚本在渲染层真实执行过才写得出；本会话（监督核
                    # startedAt 之后）一份都没有时，injectOverlay 的送码链路大概率没走通。
                    # 已知盲区照说：窗口自启动起一直隐藏时 diag 不落盘属正常（收集按可见窗口跳过），
                    # 所以只标 WARN 不标 FAIL，动作里先排除这一种。
                    if facts.get("injected"):
                        started = identity.get("startedAt")
                        started = started if isinstance(started, (int, float)) and not isinstance(started, bool) else 0
                        newest, newest_mtime = None, -1.0
                        for diag_file in runtime.glob("diag-*.json"):
                            try:
                                diag_mtime = diag_file.stat().st_mtime
                            except OSError:
                                continue
                            if diag_mtime > newest_mtime:
                                newest, newest_mtime = diag_file.name, diag_mtime
                        if newest is not None and newest_mtime * 1000 >= started:
                            add("OK", "渲染层挂载", f"本会话已写入 {newest}（注入脚本在渲染层执行过的直接证据）")
                        else:
                            detail = ("运行目录里没有 diag-*.json" if newest is None else
                                      f"最近的 {newest} 停留在上一会话（{time.strftime('%Y-%m-%d %H:%M', time.localtime(newest_mtime))}）")
                            add("WARN", "渲染层挂载", detail
                                + "；本会话没有「注入脚本已在渲染层执行」的证据，状态条可能没挂载",
                                "把 ZCode 窗口保持显示约 10 秒后重跑本命令；状态条仍不显示时完全退出重开，"
                                "仍未恢复请带主进程控制台日志反馈（注入失败会落日志并自动重试）", rank=2)
        # 开发部署备份积压（zusage-doctor.md（git 历史） 检查项「开发部署备份」）：中性行，不计统计、
        # 不进建议动作；只有开发机会装着仓库检出的机器才有 deploy_hot.py，普通 Release 安装没有
        backups = _doctor_dev_backups(runtime)
        if backups is not None and (backups[0] > DOCTOR_BACKUP_COUNT_HINT
                                    or backups[1] > DOCTOR_BACKUP_BYTES_HINT):
            info("开发部署备份",
                 f"{backups[0]} 个、合计 {_doctor_human_bytes(backups[1])}。这是开发部署脚本 "
                 "scripts/deploy_hot.py 留在运行目录顶层的备份（普通用户装的是 Release 包，没有这个"
                 "脚本）；在仓库检出里可先预览清理：python -B scripts/deploy_hot.py --prune-backups --dry-run")

    def updates():
        config = load_runtime_config(runtime)
        automatic = isinstance(config, dict) and config.get("plugin_auto_update", True) is True
        add("OK" if automatic else "WARN", "自动更新", "开启" if automatic else "已显式关闭",
            None if automatic else "需要自动更新时在状态条设置面板里打开")
        state, error = _doctor_json(runtime / "plugin-update.json")
        if error:
            add("WARN", "更新记录", f"plugin-update.json {error}")
        elif not state:
            add("OK", "更新记录", "还没有（第一次检查更新后才有）")
        else:
            failure = state.get("lastError")
            if isinstance(failure, dict) and failure.get("message"):
                add("WARN", "更新记录", f"最近一次检查或安装失败：{str(failure['message'])[:200]}",
                    "检查网络（GitHub 连不上时可改用 GitCode 渠道地址）后，在状态条设置面板手动检查更新")
            else:
                add("OK", "更新记录", f"当前 v{state.get('currentVersion')}，最新 v{state.get('latestVersion')}"
                    if state.get("currentVersion") else "尚无版本记录")

    def native_link():
        """原生链路：全部只读，只看插件目录里的 manifest 与文件。"""
        chain = native_chain()
        for key, title in NATIVE_TITLES:
            ok, detail = chain[key]
            add("OK" if ok else "WARN", title, detail, None if ok else reinstall, rank=1)
        # 运行模式结论行：注入不可用（用户豁免，或未注入且目标写不了、也没有在等客户端退出的待替换
        # 安装包）且原生链路三项全 OK 才给。注入在位是状态条模式；原生链路未就绪时不谎称就绪。
        # [INFO] 是中性行：不计入 OK/WARN/FAIL，也不进建议动作。
        if facts.get("injected") is False and (optout_marker(runtime).exists()
                or (facts.get("staged") is False and facts.get("writable") is False)) \
                and all(ok for ok, _detail in chain.values()):
            info("运行模式", "Zero-Patch 纯原生模式（原生扩展 / CLI / MCP 就绪）")

        # 静态清单 ≠ 真实连接：MCP 的动态握手要拉起
        # usage_mcp.py 实例，可能带 monitor/定价等启动副作用，本体检不启动它——在静态就绪的
        # 明细里就地标注 NOT_RUN，不以「静态就绪」冒充「已连接」（不新增 INFO 行：该级别为
        # zero-patch 结论行保留 输出契约）。
        if chain["mcp"][0]:
            add("OK", "MCP 静态检查", ".mcp.json 与 usage_mcp.py 在位；真实 stdio 握手未执行"
                                     "（NOT_RUN：体检不拉起带副作用的 MCP 实例）")

    def python_runtime():
        """Python 运行时分级诊断：来源判定分级展开，
        不猜宿主安装状态（未装=absent 而非 disabled），不可测的标 NOT_RUN；只读。"""
        managed = stable_managed_python()
        entry = managed or managed_entry_path()   # 入口在不在（不绑定执行端）与绑定分开说
        if managed:
            add("OK", "托管入口", "宿主托管 Python 在位（稳定入口 bin/zcode-python；本进程由它拉起）")
        elif entry:
            # 入口文件就在 PATH 首项、本进程却不是它拉起的（如体检由系统解释器执行）：托管链没在
            # 本进程验证，但不是「找不到入口」——别说成未装完/停用/退役。这里只查入口文件存在，
            # 不校验 .shim（主桥解析器的口径），所以只陈述「文件在位」。
            add("WARN", "托管入口",
                "MANAGED_UNVERIFIED：稳定入口文件在位（PATH 首项 bin/zcode-python），但本次体检不是由它拉起，托管链未经验证",
                "需要验证托管链时改用 zcode-python 运行本体检；系统解释器链不受影响")
        elif os.environ.get("ZCODE_PREINSTALLED_TOOLS_AVAILABLE") == "1":
            add("WARN", "托管入口", "MANAGED_NOT_READY：环境标记在位但找不到可核验的入口（未装完/停用/退役均有可能，不猜）",
                "在 ZCode 设置的预装工具管理页查看 Python 资源状态；系统解释器链不受影响")
        else:
            # [INFO] 是 zero-patch 结论行的保留级别（zusage-doctor.md（git 历史） 输出契约），
            # 「正常但无关」的事实一律走 OK 行，不新增 INFO。
            add("OK", "托管入口", "未部署宿主托管 Python（旧宿主或未安装属正常）；走系统解释器链")
        cfg = load_runtime_config(runtime) or {}
        configured = cfg.get("python_path")
        source = cfg.get("python_path_source")
        if isinstance(configured, str) and configured.strip():
            alive = os.path.isfile(configured)
            same = _reconcile_same(configured, sys.executable)
            if alive and same:
                add("OK", "配置解释器", "与执行端一致；来源：{}".format(
                    "自动维护" if source == "auto" else "显式/存量未标记"))
            elif alive:
                add("OK", "配置解释器", "存在；来源：{}".format(
                    "自动维护（与执行端不同属正常：执行端在托管树内，配置记稳定入口）" if source == "auto"
                    else "显式设置或存量未标记"))
            elif source == "auto":
                add("WARN", "配置解释器",
                    "PYTHON_PATH_STALE：记录的解释器已消失（自动来源）",
                    "下次 SessionStart 会自动改写为可用解释器；等价地，重开一次会话即可自愈")
            elif source == "manual":
                add("WARN", "配置解释器",
                    "PYTHON_PATH_STALE：显式 custom 已消失；按用户意图不自动改写",
                    "把运行目录 config.json 的 python_path 改成可用解释器，或删除该键后重开一次会话让安装链补写")
            else:
                add("WARN", "配置解释器",
                    "PYTHON_PATH_STALE：存量路径已消失且无来源标记；不自动覆盖",
                    "同上：改 config.json 的 python_path 或删除该键；主桥期间按候选链只读回退")
        else:
            # 未写 python_path（新运行目录/独立链）不是故障：主桥按托管入口/平台默认名回退仍可用
            add("OK", "配置解释器", "config.json 未记录 python_path；主桥按托管入口/平台默认名回退（功能不受影响）")
        # 动态探针：验证「主桥将使用」的解释器，顺序与解析器候选链一致（config 存活值 >
        # 托管入口 > 执行端），有界、无副作用。托管入口取当前会话 PATH 首项的稳定入口文件（标准
        # 布局下就是主桥的托管候选；主桥另按 .shim 校验，这里不重复）：绑定不成立（体检由系统
        # 解释器执行）时没有存活的配置值，主桥照样走这个入口，不能改探执行端。
        target = (configured if isinstance(configured, str) and configured.strip()
                  and os.path.isfile(configured) else None) or entry or sys.executable
        ok, detail = probe_interpreter(target)
        facts["py_probe"] = {"ok": ok, "detail": detail}
        if ok:
            add("OK", "解释器探针", f"版本 {detail}（>=3.8，sqlite3/UTF-8 就绪；探针不触碰真实库）")
        elif detail == "PYTHON_NOT_FOUND":
            add("WARN", "解释器探针", "PYTHON_NOT_FOUND：探针目标拉不起来",
                "检查 config.json 的 python_path 与系统解释器安装")
        else:
            add("WARN", "解释器探针", f"{detail}：探针未通过",
                "版本过低/缺 sqlite3 时换用可用解释器；偶发超时可重跑本命令")

    def watcher():
        state, err = _doctor_json(runtime / "asar-watch-state.json")
        if err:
            add("WARN", "自愈状态", f"asar-watch-state.json {err}")
        elif state and state.get("failed"):
            # 与 patch_install.watch_heal 的状态机同义：可写却失败按退避重试，不可写或重试用尽才停止。
            # 旧版状态文件没有 fail_count（当时的语义是永久退避），按停止处理。计数解析与
            # watcher 的 _watch_failures 同口径（int() 可解析即计数，布尔/浮点同样落位），
            # 避免「体检报已停止、watcher 却按退避重试」的展示错位。
            try:
                failures = int(state.get("fail_count"))
            except (TypeError, ValueError):
                failures = None
            counted = failures is not None
            limit = len(getattr(pi, "WATCH_FAIL_BACKOFF_SEC", ()) or ())
            if state.get("permanent"):
                add("WARN", "自愈状态", "后台自愈重打包已停止重试（ZCode 安装目录不可写）",
                    "检查 ZCode 安装目录写权限后重跑 /install-overlay")
            elif not counted or failures <= 0 or (limit and failures > limit):
                add("WARN", "自愈状态", "后台自愈重打包多次失败，已停止重试",
                    "重跑 /install-overlay 手动补回注入，并查看运行目录 asar-watcher.log")
            else:
                add("WARN", "自愈状态", f"后台自愈重打包已失败 {failures} 次，退避后会自动重试")
        elif state and state.get("pending"):
            add("OK", "自愈状态", "已排定待替换包，完全退出 ZCode 后自动收尾")
        else:
            add("OK", "自愈状态", "正常（无待处理失败）")

        registered = False
        if sys.platform == "darwin" and hasattr(pi, "launchd_watcher_alive"):
            alive = pi.launchd_watcher_alive()   # v670 审查修复：doctor 查任务实存，工件在场但已 unload 不再假报已就绪
            registered = bool(alive) if alive is not None else pi.launchd_plist_path().is_file()
        elif sys.platform.startswith("linux") and hasattr(pi, "systemd_watcher_alive"):
            alive = pi.systemd_watcher_alive()
            u_path, _, _ = pi.systemd_unit_paths(pi.ASAR, system_scope=False)
            s_path, _, _ = pi.systemd_unit_paths(pi.ASAR, system_scope=True)
            registered = bool(alive) if alive is not None else (u_path.is_file() or s_path.is_file())
        elif sys.platform == "win32" and hasattr(pi, "schtasks_task_exists"):
            alive = pi.schtasks_task_exists()
            registered = bool(alive) if alive is not None else (runtime / "asar-watcher-task.sha256").is_file()
        register_failure = None
        if registered:
            detail = "已就绪"
        elif pi.pending_operation() == "remove":
            # 卸载还没收尾时说更具体的那个（即便同时有豁免标记）：监听是这次卸载自己注销的
            detail = "未注册（卸载待收尾，属预期）"
        elif optout_marker(runtime).exists():
            detail = "未注册（已豁免自动安装，属预期）"
        else:
            # issue #955：安装链静默调注册，没注册成只留痕在 asar-watcher-register.json。读到留痕就如实给出
            # 结论与处理动作——在注册总被拒的机器上，「下次会话启动会自动补注册」不成立。
            note, note_err = _doctor_json(runtime / WATCH_REGISTER_NAME)
            register_failure = _watch_register_failure(note)
            if register_failure is None and note_err:
                # 留痕读不懂同样说明没注册成：一行 WARN 说清，不再另落一行同名的「OK＋自动补注册」
                register_failure = ("WARN", f"未注册；注册失败留痕 {WATCH_REGISTER_NAME} {note_err}",
                                    "下次会话启动会重试注册并覆盖该留痕；也可运行 /install-overlay 立即重试")
            if register_failure is None:
                if facts.get("staged") or facts.get("injected"):
                    # 安装器当场注册（issue #847）；旧版本排定的待收尾包与已注入的安装由 SessionStart 安装链补
                    detail = "未注册（下次会话启动会自动补注册，也可运行 /install-overlay 立即注册）"
                else:
                    detail = "未注册（可运行 /install-overlay 注册；状态条装上后每次会话启动也会自动补注册）"
        if register_failure:
            level, what, action = register_failure
            add(level, "自愈监听", what, action)
        else:
            add("OK", "自愈监听", detail)
        add("OK", "性能体检", "如遇界面卡顿，可打开状态条 ⚙ 设置面板点击「武装 10s 性能体检」并复制脱敏摘要")

    lines.append(f"zcode-token-usage-statusbar 体检（只读）  {time.strftime('%Y-%m-%d %H:%M:%S')}")
    section("运行环境", environment)
    section("Python 运行时", python_runtime)
    section("插件登记", registration)
    section("客户端与注入", client_and_injection)
    section("待替换与重启", pending_work)
    section("运行目录", runtime_state)
    section("更新", updates)
    section("原生链路", native_link)
    section("后台自愈与性能", watcher)
    lines.extend(("", f"体检结果: OK {counts['OK']} / WARN {counts['WARN']} / FAIL {counts['FAIL']}"))
    if ranked:
        ranked.sort(key=lambda pair: pair[0])
        lines.append("建议动作:")
        lines.extend(f"  {number}. {text}" for number, (_, text) in enumerate(ranked, 1))
    else:
        lines.append("未发现需要处理的问题。")
    return "\n".join(lines), counts


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    if cmd == "sync":
        runtime = Path(os.environ.get("ZUSAGE_PLUGIN_RUNTIME") or default_runtime())
        try:
            result = sync_runtime(runtime)
        except Exception as e:
            print(f"[zusage-plugin] 同步失败：{e}", file=sys.stderr)
            sys.exit(1)
        print(json.dumps(result, ensure_ascii=False))
        return
    runtime, pi = resolve_paths()
    if cmd == "doctor":
        try:
            report, _ = doctor(runtime, pi)
        except Exception as e:  # noqa: BLE001 — 体检自身出错必须可辨，不能带着半份报告正常退出
            print(f"[zusage-plugin] 体检未能完成：{e.__class__.__name__}: {e}", file=sys.stderr)
            sys.exit(1)
        print(report)
        return
    if cmd == "install":
        sync_runtime(runtime, pi.ASAR)
    if pi.ASAR is None:
        print("[zusage-plugin] 未找到有效 ZCode app.asar；请设置 ZCODE_ASAR。", file=sys.stderr)
        if cmd in ("install", "remove"):
            sys.exit(1)
        return
    if cmd == "install":
        clear_markers(runtime)  # 主动安装 = 重新参与提示逻辑
        _clear_asar_cache(runtime)
        ok = _install_overlay(runtime, pi)
        staged = not ok and _staged_operation(pi, cmd)
        if ok or staged:
            # 当场装上或已排定待收尾都算安装已受理：自愈监听此刻就注册，不等收尾后的首次
            # 会话启动（issue #847）；独立链 install.py 同样不看收尾结果。
            _sync_launchd_watcher(runtime, pi, enabled=True)
        if ok:
            bridge = ensure_renderer_bridge(pi)
            if bridge.get("status") == "pending":
                print("客户端运行中，逐问速率行补丁已排定：完全退出 ZCode 后自动完成替换。")
            from restart_notice import reminder
            notice = reminder(runtime, injected=injected_status(pi))
            if notice:
                print(notice["message"])
        if ok or injected_status(pi) is not None:
            save_runtime_config(runtime, pi)
        chown_runtime_to_user(runtime)
    elif cmd == "remove":
        _clear_asar_cache(runtime)
        _remove_main_gen(runtime)   # 业务域代际缓存：卸载后不再有待激活的清单
        ok = _remove_overlay(pi)
        staged = not ok and _staged_operation(pi, cmd)
        _sync_launchd_watcher(runtime, pi, enabled=False)
        if ok:
            remove_renderer_bridge(pi)
        recorded = ok or staged
        if recorded and not write_marker(optout_marker(runtime)):
            # 卸载一经受理（当场完成或已排定待收尾）就写豁免标记。此前只在当场成功时写：
            # 收尾监控完成剥离后，下次会话看到「未注入 + 无豁免」又自动装回（issue #860）。
            # 待收尾时下面会说清「下次会话启动会自动补写」，这里不再说 hook 可能继续提示。
            print("（豁免标记写入失败" + ("" if staged else "，hook 可能继续提示") + "）")
            recorded = False
        if staged:
            # 待收尾的卸载此前没有任何进程负责收尾，只能退出后在外部终端重跑；拉起收尾监控后
            # 完全退出 ZCode 即完成（与安装待收尾同一套监控；监控未生效时仍可重跑）。
            # 标记没写成时不断言「已写入」：卸载待收尾包在，下次会话启动会补写。
            # patch_install._remove 在替换失败时统一打印「退出后重跑」（独立链没有收尾监控，只能重跑）；
            # 插件链这里有监控，明确说清那一条用不上，免得两条提示互相打架。
            launch_monitor = getattr(pi, "launch_monitor", None)
            # 与 patch_install.launch_monitor 同一门控：设了 ZUSAGE_NO_MONITOR（且没设静默开关）
            # 时它不拉监控也不出声，文案不能说「已拉起」。
            armed = callable(launch_monitor) and not (
                os.environ.get("ZUSAGE_NO_MONITOR") and not os.environ.get("ZUSAGE_MONITOR_QUIET"))
            print("卸载已排定" + ("，豁免标记已写入" if recorded else "（豁免标记未能写入，下次会话启动时会自动补写）")
                  + "：" + (
                      "已拉起收尾监控，完全退出 ZCode（从托盘退出，只关窗口不算）后自动完成，无需重跑"
                      "（上面那条重跑提示只在没有收尾监控时才用得上）；若弹出了监控窗口请勿关闭。"
                      if armed else
                      "本机设置了 ZUSAGE_NO_MONITOR，不拉起收尾监控——完全退出 ZCode 后重跑同一条命令，"
                      "或新建会话让安装链补拉收尾监控。"))
            if armed:
                launch_monitor(time.time())
        chown_runtime_to_user(runtime)
    else:
        st = injected_status(pi)
        print(f"runtime: {runtime}")
        print(f"asar:    {pi.ASAR}")
        print("injected:", {True: "是", False: "否", None: "asar 不可读"}[st])
        print("auto install: 始终开启（未注入时 hook 自动安装；/uninstall-overlay 可豁免）")
        print(f"optout: {optout_marker(runtime).exists()}  nudge: {nudge_marker(runtime).exists()}")
        with contextlib.redirect_stdout(sys.stdout):
            pi.check()
        return
    sys.exit(0 if ok else EXIT_PENDING if staged else 1)


if __name__ == "__main__":
    # Windows 默认（无全局 PYTHONUTF8）下 stdout / stderr 接管道时按区域代码页（cp936 / cp1252）
    # 编码：非 CJK 代码页的机器上一句中文 print 就 UnicodeEncodeError 中断（check / doctor /
    # /install-overlay 全断），中文代码页下家目录含 GBK 外字符（emoji 等）时路径回显同样崩；
    # 宿主与 plugin-updater 的 sync 按 UTF-8 读这些输出——与 usage_mcp.py、hooks 同款防护。
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    main()
