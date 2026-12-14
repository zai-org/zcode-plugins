#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""资源监控与性能优化中心的命令行体检工具（/resource-monitor 命令背后）。

子命令：
  status     插件版本/平台、运行目录、一次真实采样（经 node 调 sysmon-client.cjs）
             的能力矩阵与逐指标摘要、运行目录 diag-*.json 的 rc*/perf*/patch* 字段、
             resmon-log/ 状态。
  report     status 的全部内容；持久诊断日志已开启时按类别汇总最近若干行
             （不回显原始行），未开启时提示 ⚙ 导出完整报告。
  benchmark  打印 A/B 性能验收协议与结果记录模板；本命令不执行任何测量。
  restore    只读检查外部 lagfix 标记是否原样、打印「一键还原」的操作路径与
             还原后的验证方法；不直接改任何文件/配置（补丁状态在渲染进程）。

只读边界：除 `node -e` 子进程自身在内存里的采样外，本工具不写任何文件、
不改任何配置；不读取 quota-secrets.json 等凭据；输出中的路径一律脱敏为
文件名（basename），不打印完整路径。stdout 是给代理转述的纯文本报表，
诊断与降级说明走 stderr。Python 3.8+ 标准库，无第三方依赖。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

SAMPLE_MS = 8000          # 采样窗口：覆盖 sys 组（默认 5s）两个拍点
NODE_TIMEOUT_S = 20       # 子进程硬超时，到点终止
LOG_TAIL_LINES = 2000     # report 类别汇总最多读的最近行数
DIAG_KEY_PREFIXES = ("rc", "perf", "patch")
STR_MAX = 80

ALL_METRICS = ("cpu", "memory", "storage", "network", "diskIo", "gpu",
               "temperature", "battery", "processes", "uptime", "performance")
ALL_SCOPES = ("system", "electron", "plugin")


def runtime_dir():
    """稳定运行目录（与 restart_notice.runtime_dir 同一解析，不打印完整路径）。"""
    env = os.environ.get("ZUSAGE_PLUGIN_RUNTIME")
    if env:
        return Path(env)
    return Path.home() / ".zcode" / "zcode-token-usage-statusbar"


def mask(value):
    """路径脱敏：含分隔符的字符串只留文件名并截断；其余原样（含截断）。"""
    text = str(value)
    if "/" in text or "\\" in text:
        text = re.split(r"[/\\]", text)[-1]
    if len(text) > STR_MAX:
        text = text[:STR_MAX] + "…"
    return text


def sanitize(value, depth=0):
    """递归脱敏：数值/布尔/null 直通，字符串过 mask，容器限深。"""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return mask(value)
    if depth >= 3:
        return "…"
    if isinstance(value, dict):
        return {str(k): sanitize(v, depth + 1) for k, v in list(value.items())[:32]}
    if isinstance(value, (list, tuple)):
        return [sanitize(v, depth + 1) for v in list(value)[:32]]
    return mask(value)


def plugin_version():
    """包内 manifest 的版本号（源码检出没有 manifest 时如实标注）。"""
    manifest = Path(__file__).resolve().parent / ".zcode-plugin" / "plugin.json"
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        if isinstance(data.get("version"), str):
            return data["version"]
    except (OSError, ValueError):
        pass
    return "unknown(no-manifest)"


def find_sysmon_client():
    """sysmon-client.cjs 来源：运行目录优先，其次包内/源码检出副本。"""
    runtime = runtime_dir() / "sysmon-client.cjs"
    if runtime.is_file():
        return runtime, "runtime-dir"
    here = Path(__file__).resolve().parent
    for candidate in (here / "sysmon-client.cjs",
                      here / "plugins" / "zcode-token-usage-statusbar" / "sysmon-client.cjs"):
        if candidate.is_file():
            return candidate, "package"
    return None, "missing"


# 采样脚本：require 目标模块 → 应用 V2 全量需求 → 订阅 → 一个窗口后输出单行 JSON。
# 路径经环境变量传入（argv 在 node -e 下不保证落点），结果只含数值与短字符串。
# capabilities()/samples() 是 V2 才有的导出：旧版（V1）运行目录采样器缺这两个函数时
# 如实标 v2Supported:false 降级，不在 Python 侧抛错。
NODE_SCRIPT = """
(function () {
const target = process.env.ZU_RC_SYSMON_PATH || "";
function emit(v) {
  // Windows 管道是异步写：process.exit 会截掉尚未刷出的尾部 JSON。让进程在刷完后自然退出，
  // 兜底定时器 unref（不占事件循环，只在别的句柄拖住进程时强制收尾）。只发一次：
  // 双发会让 Python 侧尾行解析失败、把具体错误掩蔽成 node-output-not-json。
  if (emit.done) return;
  emit.done = true;
  process.exitCode = 0;
  process.stdout.write(JSON.stringify(v), function () {});
  setTimeout(function () { process.exit(0); }, 800).unref();
}
let mod;
try { mod = require(target); } catch (e) {
  emit({ error: "require failed: " + (e && e.message) });
  return;
}
let frame = null;
const client = mod.createSysmonClient({ onFrame: function (f) { frame = f; } });
try {
  client.applyConfig({ rc: { proto: 2, metrics: %s, scopes: %s, details: true } });
  client.setSubscribed(true);
} catch (e) {
  try { client.dispose(); } catch (e2) {}
  emit({ error: "config failed: " + (e && e.message) });
  return;
}
setTimeout(function () {
  let out;
  try {
    const hasV2 = typeof client.capabilities === "function" && typeof client.samples === "function";
    out = { frame: frame, v2Supported: hasV2,
            caps: hasV2 ? client.capabilities() : {},
            samples: hasV2 ? client.samples() : {} };
  } catch (e) { out = { error: "sample failed: " + (e && e.message) }; }
  try { client.dispose(); } catch (e) {}
  emit(out);
}, %d);
})();
""" % (json.dumps(list(ALL_METRICS)), json.dumps(list(ALL_SCOPES)), SAMPLE_MS)


def _node_candidates():
    """有界解释器候选：
    1) 显式环境变量 ZUSAGE_RESMON_NODE（测试/高级用户覆盖）；
    2) 独立 Node（shutil.which，既有行为不变）；
    3) 宿主 Electron（ELECTRON_RUN_AS_NODE=1，plugin_auto_update.py 同款已验证路径）——
       只经 overlay_install 既有 asar 发现 + zcode_exe_for 布局推导，不遍历磁盘、不猜版本目录；
       运行时验证即有界 spawn 本身（失败干净降级，不重试风暴）。返回 [(exe, as_electron)]。"""
    out = []
    explicit = os.environ.get("ZUSAGE_RESMON_NODE")
    if explicit:
        out.append((explicit, False))
        return out
    node = shutil.which("node")
    if node:
        out.append((node, False))
        return out
    # ZUSAGE_PLUGIN_ASAR 是测试/开发钩子（set_target 跳过 is_zcode_asar 身份校验）：
    # 本分支把它接成了执行汇点，故钩子在场时停用第三级，不给伪 asar 定位留执行面（A8-F8）。
    if os.environ.get("ZUSAGE_PLUGIN_ASAR"):
        return out
    try:
        from overlay_install import resolve_paths
        _runtime, pi = resolve_paths()
        if pi is not None and getattr(pi, "ASAR", None):
            exe = pi.zcode_exe_for(pi.ASAR)
            if exe and Path(exe).is_file():
                out.append((str(exe), True))
    except Exception:   # noqa: BLE001 — 发现失败按「无宿主」降级，体检照常输出 unavailable
        pass
    return out


def run_sampling(target):
    """起 node 子进程跑一次真实采样；返回 (payload, 错误说明)。"""
    candidates = _node_candidates()
    if not candidates:
        return None, "unavailable(node-not-found)"
    env = dict(os.environ)
    env["ZU_RC_SYSMON_PATH"] = str(target)
    # Windows：GUI 进程（/resource-monitor 命令链）无控制台时，console 子进程会被分配新控制台
    # 闪黑框；CREATE_NO_WINDOW 抑制（3.7+ 仅 Windows 存在，其它平台不传）。
    popen_kwargs = {}
    if sys.platform == "win32" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    proc = None
    last_err = "unavailable(node-spawn-failed)"
    for exe, as_electron in candidates:
        run_env = env
        if as_electron:
            run_env = dict(env)
            run_env["ELECTRON_RUN_AS_NODE"] = "1"   # 宿主可执行文件按纯 Node 运行，不起 UI
        try:
            proc = subprocess.run([exe, "-e", NODE_SCRIPT], capture_output=True,
                                  timeout=NODE_TIMEOUT_S, env=run_env, **popen_kwargs)
        except subprocess.TimeoutExpired:
            return None, "unavailable(sampling-timeout)"
        except OSError:
            last_err = "unavailable(node-spawn-failed)"
            continue
        break
    if proc is None:
        return None, last_err
    text = (proc.stdout or b"").decode("utf-8", "replace").strip()
    if not text:
        return None, "unavailable(empty-node-output)"
    try:
        payload = json.loads(text.splitlines()[-1])
    except ValueError:
        return None, "unavailable(node-output-not-json)"
    if not isinstance(payload, dict):
        return None, "unavailable(node-output-shape)"
    return payload, None


def read_latest_diag(runtime):
    """最新 diag-*.json 里 rc*/perf*/patch* 的标量字段（数值与短字符串）。"""
    best, best_mtime = None, -1.0
    try:
        for path in runtime.glob("diag-*.json"):
            if not path.is_file():
                continue
            mtime = path.stat().st_mtime
            if mtime > best_mtime:
                best, best_mtime = path, mtime
    except OSError:
        return None, None, None
    if best is None:
        return None, None, None
    try:
        data = json.loads(best.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None, None
    if not isinstance(data, dict):
        return None, None, None
    picked = {}
    for key, value in data.items():
        if not key.startswith(DIAG_KEY_PREFIXES):
            continue
        if value is None or isinstance(value, (bool, int, float)):
            picked[key] = value
        elif isinstance(value, str) and len(value) <= STR_MAX and "/" not in value and "\\" not in value:
            picked[key] = value
    return picked, time.time() - best_mtime, best.name


def log_summary(runtime):
    """resmon-log/ 状态：是否开启、文件数、总字节、最新文件年龄。"""
    log_dir = runtime / "resmon-log"
    try:
        files = [p for p in log_dir.iterdir() if p.is_file()] if log_dir.is_dir() else []
    except OSError:
        files = []
    if not files:
        return {"enabled": False, "files": 0, "bytes": 0, "newestAgeSec": None}
    total = 0
    newest = 0.0
    for path in files:
        try:
            stat = path.stat()
        except OSError:
            continue
        total += stat.st_size
        newest = max(newest, stat.st_mtime)
    return {"enabled": True, "files": len(files), "bytes": total,
            "newestAgeSec": max(0, int(time.time() - newest)) if newest else None}


def log_category_counts(runtime):
    """最近 N 行按类别计数；只回显类别名与计数，不回显原始行。

    持久日志是文本行（2026-12-04 前 JSON 解析恒落 not-json）：`evt <kind> at=HH:MM:SS …` 类别取
    kind（mask 后回显），`patch <id> <state>` 记为 patch；JSON 行（旧格式）兼容读 k/cat/category；
    两者都不是记 other。"""
    log_dir = runtime / "resmon-log"
    try:
        files = sorted((p for p in log_dir.iterdir() if p.is_file()),
                       key=lambda p: p.stat().st_mtime, reverse=True) if log_dir.is_dir() else []
    except OSError:
        files = []
    counts = {}
    total = 0
    for path in files:
        if total >= LOG_TAIL_LINES:
            break
        try:
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                lines = handle.readlines()[-LOG_TAIL_LINES:]
        except OSError:
            continue
        for line in reversed(lines):
            if total >= LOG_TAIL_LINES:
                break
            total += 1
            category = None
            stripped = line.strip()
            if stripped.startswith("evt "):
                kind = stripped[4:].split(" ")[0]
                category = mask(kind) if kind else "unknown"
            elif stripped.startswith("patch "):
                category = "patch"
            else:
                try:
                    record = json.loads(line)
                    if isinstance(record, dict):
                        for key in ("k", "cat", "category"):
                            if isinstance(record.get(key), str) and record[key]:
                                category = mask(record[key])
                                break
                except ValueError:
                    category = None
                if category is None:
                    category = "other"
            counts[category] = counts.get(category, 0) + 1
    return total, counts


def emit_samples(payload):
    caps = payload.get("caps") if isinstance(payload.get("caps"), dict) else {}
    print("== capabilities (v2.caps) ==")
    if caps:
        for key in sorted(caps):
            print("%s: %s" % (key, mask(caps[key])))
    else:
        print("(none)")
    samples = payload.get("samples") if isinstance(payload.get("samples"), dict) else {}
    print("== samples ==")
    if not samples:
        print("(none)")
    for key in sorted(samples):
        sample = samples.get(key)
        if not isinstance(sample, dict):
            continue
        fields = ["state=" + mask(sample.get("state", "?"))]
        if "quality" in sample:
            fields.append("quality=" + mask(sample.get("quality")))
        if "unit" in sample:
            fields.append("unit=" + mask(sample.get("unit")))
        if "value" in sample:
            fields.append("value=" + json.dumps(sanitize(sample.get("value"))))
        if "values" in sample:
            fields.append("values=" + json.dumps(sanitize(sample.get("values")),
                                                 sort_keys=True))
        if sample.get("reason"):
            fields.append("reason=" + mask(sample.get("reason")))
        print("%s %s" % (key, " ".join(fields)))
    frame = payload.get("frame") if isinstance(payload.get("frame"), dict) else {}
    v1 = {k: frame.get(k) for k in ("cpu", "mem", "disk") if k in frame}
    if v1:
        print("== v1 frame ==")
        for key in ("cpu", "mem", "disk"):
            block = v1.get(key)
            state = block.get("state") if isinstance(block, dict) else None
            print("%s: state=%s" % (key, mask(state) if state is not None else "-"))


def cmd_status():
    runtime = runtime_dir()
    target, source = find_sysmon_client()
    print("== resmon status ==")
    print("plugin_version: %s" % plugin_version())
    print("python: %s" % sys.version.split()[0])
    print("platform: %s" % sys.platform)
    print("runtime_dir: %s (%s)" % (runtime.name, "present" if runtime.is_dir() else "absent"))
    print("sysmon_client: %s" % source)
    payload, error = (None, "unavailable(sysmon-client-missing)")
    if target is not None:
        payload, error = run_sampling(target)
    if payload and not payload.get("error"):
        if payload.get("v2Supported") is False:
            print("sample: ok(v1-only,window=%ds)" % (SAMPLE_MS // 1000))
            print("说明：该 sysmon-client.cjs 为旧版（V1，无 V2 能力导出）；"
                  "V2 能力矩阵不可用，需部署新版 sysmon-client.cjs 后重试。")
        else:
            print("sample: ok(window=%ds)" % (SAMPLE_MS // 1000))
        emit_samples(payload)
    else:
        reason = error or mask((payload or {}).get("error", "?"))
        print("sample: %s" % reason)
        print("说明：未取得真实采样时以上字段按「不可用」如实标注，不返回假 0。")
    diag, age, diag_name = read_latest_diag(runtime)
    print("== diag ==")
    if diag:
        print("diag_file: %s (age=%ds)" % (diag_name or "diag-*.json",
                                           int(age) if age is not None else -1))
        for key in sorted(diag):
            print("%s: %s" % (key, json.dumps(sanitize(diag[key]))))
    else:
        print("diag: none")
    logs = log_summary(runtime)
    print("== resmon-log ==")
    if logs["enabled"]:
        print("enabled: files=%d bytes=%d newestAgeSec=%s" %
              (logs["files"], logs["bytes"],
               logs["newestAgeSec"] if logs["newestAgeSec"] is not None else "-"))
    else:
        print("enabled: false")
    return 0


def cmd_report():
    code = cmd_status()
    runtime = runtime_dir()
    logs = log_summary(runtime)
    print("== report ==")
    if logs["enabled"]:
        total, counts = log_category_counts(runtime)
        print("log_lines_read: %d" % total)
        for category in sorted(counts):
            print("category %s: %d" % (category, counts[category]))
    else:
        print("持久诊断日志未开启，完整报告请在 ⚙ → 资源与性能中心 → 维护诊断 导出。")
    return code


BENCHMARK_TEXT = """== benchmark（A/B 性能验收协议；本命令不执行测量） ==

前置：同设备、同宿主版本、同 Electron、同会话库；度量前核对窗口可见性
（document.visibilityState），隐藏窗口的数据单列、不计入前台结论。

组别：
  A  运行目录现版（原版基线，不含本插件资源中心）
  B  仅观测（默认安装形态：主开关开启、仅观测采集，全部宿主补丁关）
  C  B + 已验证常规保护（9 项常规补丁按默认阈值开启）
  D  C + 单项实验（每次只开一项实验补丁，其余保持关闭）

执行：
  每组 >= 3 次，交替顺序（A/B/C/D、D/C/B/A 轮换）抵消漂移；
  记录原始样本（逐次原始值），再汇总 P50 / P95 / max；
  隐藏窗 / 被遮挡窗单列，不混入前台样本。

场景清单：
  1) 空闲 / 短会话；2) 面板常开（sysmon / 设置）；3) 高频流式输出；
  4) 后台恢复与多窗口；5) 快速滚动；6) 频繁切换会话；7) 自动补页（大历史会话）；
  8) 侧栏开合；9) 连续输入与 IME；10) 内置浏览器页签活动；11) 千轮级长会话。

收益门禁（实验补丁进常规项前）：
  在目标场景的 >= 3 组对比中 P95 与 max 均改善，且其它场景与既有统计链
  回归无恶化；证据不足或结论相反时保持该实验默认关闭。

结果记录模板（每组一行，值取该组全部次数的汇总）：
  group=  scenario=  runs=  p50=  p95=  max=  hidden_window=(yes/no)  notes=
  # 另存每次原始样本：run=  scenario=  raw=[...]
"""


def cmd_benchmark():
    sys.stdout.write(BENCHMARK_TEXT)
    return 0


def cmd_restore():
    runtime = runtime_dir()
    lagfix_home = Path.home() / ".zcode" / "zcode-lagfix"
    print("== restore（只读检查，不修改任何文件/配置） ==")
    print("external_lagfix_home_dir: %s" % ("present" if lagfix_home.is_dir() else "absent"))
    print("external_lagfix_settings: %s" %
          ("present" if (lagfix_home / "settings.json").is_file() else "absent"))
    print("external_lagfix_optout: %s" %
          ("present" if (lagfix_home / ".lagfix-optout").is_file() else "absent"))
    print("说明：渲染端占用标记（window.__lagfixObs）与 asar 注入行只能由桌面端检测，"
          "本工具未检测；检测到外部 lagfix 运行时，本插件新增宿主补丁保持暂停。")
    print("补丁状态在渲染进程：本命令不直接还原；逐项状态见 ⚙ → 资源与性能中心 → 性能优化。")
    print("一键还原：⚙ → 资源与性能中心 → 性能优化 → 一键还原（关闭全部宿主补丁并恢复原引用）。")
    print("还原后验证：回到同一场景对比操作流畅度；再发 /resource-monitor status 查看 "
          "diag 中 patch* 状态归零；宿主行为如仍未恢复，完全退出并重开 ZCode 后复测。")
    reports = runtime / "resmon-reports"
    try:
        count = len([p for p in reports.iterdir() if p.is_file()]) if reports.is_dir() else 0
    except OSError:
        count = 0
    print("resmon-reports: %d files" % count)
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="资源监控与性能优化中心只读体检工具")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status", help="版本/平台、真实采样能力矩阵与样本、diag 字段、日志状态")
    sub.add_parser("report", help="status 全部内容 + 持久日志按类别汇总")
    sub.add_parser("benchmark", help="打印 A/B 验收协议与记录模板（不执行测量）")
    sub.add_parser("restore", help="只读检查外部 lagfix 标记并打印一键还原路径")
    args = parser.parse_args(argv)
    handlers = {"status": cmd_status, "report": cmd_report,
                "benchmark": cmd_benchmark, "restore": cmd_restore}
    return handlers[args.command]()


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    sys.exit(main())
