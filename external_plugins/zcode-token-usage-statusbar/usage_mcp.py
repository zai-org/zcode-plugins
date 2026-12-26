# -*- coding: utf-8 -*-
"""Token 用量 MCP server（stdio, 零依赖；注册名 zcode-token-usage-statusbar）。

提供工具 token_usage(scope, host)：current(默认)/today/days:N/sessions[:N]/models[:days]/session:<id前缀>/workspace:<目录关键词>。
host 缺省跟随配置（zcode | workbuddy），也可在单次调用里显式指定。
协议仅实现 initialize / tools/list / tools/call；调试信息只走 stderr。

启动时附带一项安装链补救（issue #163）：待替换 asar 包（客户端运行中安装遗留）的
唯一收尾者是安装监控进程，被提前关闭后独立安装链没有 SessionStart hook 重建它，
pending 会永久搁浅、状态条永不出现。MCP 进程由宿主随会话启动拉起，是独立链唯一
的会话级入口——检测到有效待收尾包且无存活监控时，静默重新拉起（无窗口，等客户端
退出后自动完成替换）。任何失败都不影响查询服务。

启动时还附带同父单实例守卫（2026-12-09 实测）：宿主 CLI 在每个会话轮次把本服务
整套重新 spawn，旧实例被弃用但 stdio 套接字既不关闭也不回收，进程永驻（每轮泄漏
一份）。守卫让「同一父进程下最多存活一个本服务实例」：接班方收掉扫描到的同辈旧
实例，被接班方看锁自退；任何失败都不影响查询服务。
"""
import base64
import contextlib
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import zusage  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"

L = zusage.L   # 输出语言与 CLI 同源（config.json 的 "lang"）


def revive_finalize_monitor():
    """待收尾包监控的尽力复活：config 所在目录即运行目录（独立链=数据目录，
    插件链 config 不在插件目录、回退标准数据目录，--dev=仓库目录），与待收尾包
    sidecar 记录的运行时目录一致，收尾来源授权才能通过。诊断走 stderr，绝不碰
    stdout（stdio 协议通道）。"""
    try:
        if zusage.detect_agent() != zusage.AGENT_ZCODE:
            return   # 只有 ZCode 客户端有 asar 注入链。「在哪个客户端跑」（agent）与
                     # 「读哪个库」（host）是两件事：ZCode 用户配 host=workbuddy 跨宿主
                     # 查询时，待收尾包自愈（issue #163）仍必须保留
        cfg_path = Path(__file__).parent / "config.json"
        if not cfg_path.is_file():
            cfg_path = Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "config.json"
        if not cfg_path.is_file():
            return   # 没有 config.json（Zero-Patch 纯原生模式的常态）：从未完成过安装，无事可做
        asar = json.loads(cfg_path.read_text(encoding="utf-8")).get("asar_path")
        if not isinstance(asar, str) or not asar:
            return   # 无安装目标记录（未完成过安装）：无事可做
        import patch_install as pi   # 与本脚本同目录（运行清单/插件目录都携带）
        pi.set_target(asar)
        pi.set_runtime(cfg_path.parent)
        pi.revive_orphan_pending(pi, require_writable=False)
    except Exception as e:  # noqa: BLE001
        print(f"[zusage] monitor revive skipped: {e}", file=sys.stderr)


def tool_token_usage(scope: str = "current", host: str = "") -> str:
    """host 为空 = 跟随配置/环境判定（zusage.resolve_host）；显式传入只覆盖本次查询
    （按次传给 connect，不写进程级覆盖——同一 MCP 进程可能连续查两个宿主，
    粘滞覆盖会让「不传 host 跟随配置」的契约失效）。"""
    if str(host or "").strip() and zusage.normalize_host(host) is None:
        raise ValueError(f"unknown host: {host!r} (expected one of {', '.join(zusage.HOSTS)})")
    con = zusage.connect(host or None)
    try:
        if scope in ("current", "now"):
            return zusage.render_current(con)
        if scope == "today":
            return zusage.render_today(con)
        if scope.startswith("days:"):
            return zusage.render_days(con, int(scope.split(":", 1)[1]))
        if scope == "week":
            return zusage.render_days(con, 7)
        if scope.startswith("sessions"):
            n = int(scope.split(":", 1)[1]) if ":" in scope else 10
            return zusage.render_sessions(con, n)
        if scope.startswith("models"):
            d = int(scope.split(":", 1)[1]) if ":" in scope else 7
            return zusage.render_models(con, d)
        if scope.startswith("session:"):
            return zusage.render_session_detail(con, scope.split(":", 1)[1].strip())
        if scope.startswith("workspace:"):
            return zusage.render_workspace(con, scope.split(":", 1)[1].strip())
        return L(f"未知 scope: {scope!r}。可用: current | today | week | days:N | sessions[:N] | models[:days] | session:<id前缀> | workspace:<目录关键词>",
                 f"Unknown scope: {scope!r}. Available: current | today | week | days:N | sessions[:N] | models[:days] | session:<id prefix> | workspace:<dir keyword>")
    finally:
        con.close()


TOOLS = [
    {
        "name": "token_usage",
        "description": (
            L("查询 token 用量（只读本地库）。默认宿主 zcode（~/.zcode/cli/db/db.sqlite 的逐请求表），"
              "host=workbuddy 时读 ~/.workbuddy/workbuddy.db 的上下文 + 会话正文的逐次调用记录"
              "（token 分项/缓存/思考/速度/工具/费用都有；费用按牌价估算，未收录模型标不可得）。"
              "scope 可选: current(当前会话+今日,默认), today, week, days:N(近N天每日), "
              "sessions:N(最近N个会话), models:days(按模型), session:<id前缀>(指定会话,含按模型与子代理明细), "
              "workspace:<目录关键词>(按工作区聚合主会话+子代理,含按会话与按模型明细)。",
              "Query token usage (read-only local DB). Default host zcode (per-request tables in "
              "~/.zcode/cli/db/db.sqlite); with host=workbuddy it reads context from ~/.workbuddy/workbuddy.db "
              "plus per-call records in session transcripts (tokens/cache/thinking/speed/tools/cost; "
              "cost is estimated and unpriced models are reported unavailable). "
              "scope: current(current session+today, default), today, week, days:N(last N days per day), "
              "sessions:N(last N sessions), models:days(by model), session:<id prefix>(specific session, with per-model and subagent details), "
              "workspace:<dir keyword>(aggregate a workspace's main sessions+subagents, with per-session and per-model details).")
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope": {
                    "type": "string",
                    "description": L("查询范围，默认 current", "Query scope, default current"),
                },
                "host": {
                    "type": "string",
                    "enum": list(zusage.HOSTS),
                    "description": L("数据源宿主，缺省跟随配置（zcode | workbuddy）",
                                     "Data-source host; defaults to config (zcode | workbuddy)"),
                },
            },
        },
    }
]


_NOTIFY = object()   # 「无 id 成员」（JSON-RPC 通知）哨兵：与显式 "id": null（仍是请求，须回 id null）区分


def reply(req_id, result):
    if req_id is _NOTIFY:
        return   # 通知不回响应
    print(json.dumps({"jsonrpc": "2.0", "id": req_id, "result": result}), flush=True)


def reply_error(req_id, code, message):
    # 无效帧（-32700/-32600）按规范回 id=null；合法请求的错误本就带 id。
    # 通知（合法帧无 id 成员）的分支错误由调用方先判哨兵再调，不走到这里。
    if req_id is _NOTIFY and code not in (-32700, -32600):
        return
    print(json.dumps({"jsonrpc": "2.0", "id": req_id,
                      "error": {"code": code, "message": message}}), flush=True)


def _overlay_running():
    """CDP 注入器是否在跑：看它自己维护的锁文件心跳（每轮刷新，15s 内算活）。
    锁过期就当作残留——多起一个实例也无害，它自己会因锁被占用立即退出。"""
    lock = Path(tempfile.gettempdir()) / "zusage-wb-overlay.lock"
    try:
        data = json.loads(lock.read_text(encoding="utf-8"))
        return (time.time() * 1000 - float(data.get("at") or 0)) < 15000
    except (OSError, ValueError, TypeError):
        return False


# ---------- 同父单实例守卫（宿主 CLI 每轮重生 MCP 实例不收旧尸的止血，2026-12-09）----------
# 实测：CLI 在每个会话轮次的 MCP prepare 阶段把本服务整套重新 spawn 一份，旧实例被弃用
# 但 stdio 套接字由父进程持有不关（lsof 证实），服务看不到 EOF 永驻——每轮泄漏一份进程。
# 守卫目标 = 同一父进程下最多存活一个本服务实例，两层机制：
# 1) 启动 ps 扫描（POSIX）：终止「同父 + 命令行命中本服务路径模式」的存活同辈——模式=
#    插件名与 usage_mcp.py 在同一段非空白里相邻（两串分属不同参数的组合不算，避免误杀
#    同父的 bash/grep 类辅助进程）；不依赖历史状态，守卫上线前遗留的旧实例也能一并收掉；
# 2) 锁文件 + 看护线程：以父 pid 为钥匙（<锁目录>/zusage-usage-mcp-<ppid>.lock）。接班方
#    原子改写锁；在任实例发现锁被「同父同脚本且存活」的新 pid 占走，5s 内自行退出。这层
#    覆盖 ps 缺失/不可用与 spawn 竞态——Windows 无 ps，靠它实现代代自退（守卫上线前的
#    Windows 旧实例只能等父进程退出时随 stdin EOF 收场）。
# 跨窗口/跨宿主按父 pid 天然分区（锁文件名与扫描过滤都带 ppid），互不波及；workbuddy
# 插件的同名脚本路径不含本插件名，不会被误杀。已知残留窗口（声明不修）：①ps 判据是
# 命令行文本匹配，同父进程「提及」本服务路径（如 cat/tail -f 该文件）也会命中——运行
# 与提及在 cmdline 上不可分；②同父并发双 spawn 且都还没写锁时可能互发 SIGTERM 双双
# 退场一拍，宿主下一轮重生自愈；③Windows 无 ps，锁 script 又是逐字路径相等，插件
# 升版（缓存路径换版本号）后同窗新旧实例互不认接班，旧实例每版漏一份到父进程退出。
# 前提：父进程就是 CLI 且长命（.mcp.json 直拉，issue #486 起）——spawn 链将来若插入
# 短命中间层，getppid 漂到 1 时守卫直接跳过（退化回泄漏，好于各会话实例共享一把锁
# 互判接班者互杀）。任何失败只写 stderr。
_MCP_PEER_PATH_RE = re.compile(r"zcode-token-usage-statusbar\S*usage_mcp\.py")
_MCP_WATCH_INTERVAL = 5.0
# 守卫的前提在按会话起 MCP 的宿主上不成立（2026-12-19 实证，宿主 4.2.1）：每个已加载会话各有一套 stdio MCP，
# 全部挂在同一个 zcode-cli 父进程下，会话卸载时由宿主自己关闭（引擎日志里连接数≈关闭数）。这时「同父的同辈」
# 是别的会话正在用的实例——两层守卫照跑的话，谁后启动谁把其它会话的实例 SIGTERM 掉，那些会话的工具调用
# 随之断线（引擎日志 mcp.server.connection_lost：signal=SIGTERM、stderr 带「mcp takeover」；本机每天 2–11 次，
# 删掉重复注册之后照样有）。ZCode ≥ 4.2.1 起整段守卫不再执行；环境里没有 ZCODE_APP_VERSION 的启动方
# （例如 WorkBuddy）与更早的宿主保持原守卫——那边没有逐项核实过宿主会不会自己收旧实例。
_MCP_SESSION_HOST_MIN = (4, 2, 1)


def _host_manages_mcp_lifecycle(environ=None):
    """宿主是否自己按会话管理 MCP 进程（见 _MCP_SESSION_HOST_MIN 上方注释）。
    只认 ZCODE_APP_VERSION 的「主.次.修订」数字前缀（允许后缀），按数值比较；认不出一律 False（保持原守卫）。"""
    env = os.environ if environ is None else environ
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)", str(env.get("ZCODE_APP_VERSION") or "").strip())
    if not m:
        return False
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) >= _MCP_SESSION_HOST_MIN


def _mcp_lock_path():
    root = os.environ.get("ZUSAGE_MCP_LOCK_DIR") or tempfile.gettempdir()
    return Path(root) / f"zusage-usage-mcp-{os.getppid()}.lock"


def _pid_alive(pid):
    """探活。Windows 上 os.kill(pid, 0) 的语义是「无条件终止」而不是空信号探测，
    必须走 OpenProcess + 等待查询——已退出但句柄未关的进程对象仍能被 OpenProcess 打开，
    单看句柄非零会把死进程报成存活（每日巡检 WDA-144）。与安装链 runtime_lock.process_alive
    同一口径（两处各自自包含：本文件随插件分发、不带 runtime_lock；对照测试钉同口径）。
    POSIX 的 EPERM=存在但非我所有，也视作存活；Windows 的 ERROR_ACCESS_DENIED(5) 对称处理。"""
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        # 只收紧 Windows 分支（POSIX 分支原样不动）：bool 不是进程号；超出 DWORD 的 pid 会被
        # c_uint32 静默截断成另一个进程（2**32+X 探到 X，实测把自己的 pid 报成存活）
        if isinstance(pid, bool) or pid > 0xFFFFFFFF:
            return False
        try:
            import ctypes
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
            kernel32.OpenProcess.restype = ctypes.c_void_p
            kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            SYNCHRONIZE = 0x00100000
            STILL_ACTIVE = 259
            handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, False, pid)
            if handle:
                try:
                    kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
                    kernel32.WaitForSingleObject.restype = ctypes.c_uint32
                    # 0=WAIT_OBJECT_0（已终止）判不在；WAIT_TIMEOUT / WAIT_FAILED 都按存活
                    return kernel32.WaitForSingleObject(handle, 0) != 0
                finally:
                    kernel32.CloseHandle(handle)
            if ctypes.get_last_error() != 5:
                return False
            handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return ctypes.get_last_error() == 5   # ERROR_ACCESS_DENIED：存在但非当前用户
            try:
                code = ctypes.c_uint32()
                kernel32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
                if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                    return True   # 判不出：宁可信其在
                return code.value == STILL_ACTIVE
            finally:
                kernel32.CloseHandle(handle)
        except Exception:  # noqa: BLE001
            return False   # 探不出按「不在」保守处理：看护线程至多不自退，不影响查询服务
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _terminate_pid(pid):
    try:
        os.kill(pid, signal.SIGTERM)   # Windows：非 CTRL_* 信号即无条件终止
        return True
    except (OSError, ValueError):
        return False


def _parse_ps_peers(text, my_pid, my_ppid):
    """从 `ps -axww -o pid= -o ppid= -o command=` 输出挑出该收的同辈 pid。
    判据三条同时成立：同父（ppid 相同）、命令行命中本服务路径模式（相邻性见
    _MCP_PEER_PATH_RE）、不是自己。"""
    peers = []
    for line in text.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        try:
            pid, ppid = int(parts[0]), int(parts[1])
        except ValueError:
            continue   # 表头/残行
        command = parts[2]
        if pid != my_pid and ppid == my_ppid and _MCP_PEER_PATH_RE.search(command):
            peers.append(pid)
    return peers


def _terminate_same_parent_peers():
    if os.name == "nt":
        return   # Windows 无 ps：同辈靠看护线程看锁自退
    try:
        out = subprocess.run(["ps", "-axww", "-o", "pid=", "-o", "ppid=", "-o", "command="],
                             capture_output=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return
    if out.returncode != 0:
        return
    peers = _parse_ps_peers(out.stdout.decode("utf-8", "replace"), os.getpid(), os.getppid())
    if not peers:
        return
    for pid in peers:   # 先全部发 SIGTERM 再统一等——逐个「发+等」会被宿主不 reap 的
        print(f"[zusage] mcp takeover: terminating stale instance pid={pid}",
              file=sys.stderr, flush=True)   # 僵尸吃满单宽限，启动延迟放大成 2s×个数
        _terminate_pid(pid)
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline and any(_pid_alive(pid) for pid in peers):
        time.sleep(0.05)
    for pid in peers:
        if _pid_alive(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass   # 僵尸对 SIGKILL 免疫；其命令行已坍缩，下一代扫描不会再扫到


def _read_lock(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _write_lock(path):
    payload = {"pid": os.getpid(), "ppid": os.getppid(),
               "script": str(Path(__file__).resolve()), "at": time.time()}
    data = json.dumps(payload).encode("utf-8")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    for attempt in range(2):
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{attempt}.tmp")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            # O_EXCL|O_NOFOLLOW 落临时文件：共享 /tmp 上可预测名 + write_text 跟随
            # 符号链接会覆写他户文件；确权写入再原子接班（读到新 pid 的上一代才会自退）
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | nofollow, 0o600)
            try:
                view = memoryview(data)
                while view:
                    view = view[os.write(fd, view):]
            finally:
                os.close(fd)
            os.replace(tmp, path)
            return
        except OSError as e:
            try:
                tmp.unlink()
            except OSError:
                pass
            if attempt == 0:
                time.sleep(0.1)   # Windows 上目标正被并发读打开时 replace 抛错：歇一拍重试
            else:
                print(f"[zusage] mcp lock write skipped: {e}", file=sys.stderr)


def _lock_names_live_successor(data, my_pid, my_ppid, my_script):
    """锁被「同父、同脚本、非我、且存活」的实例占走 = 我已被接班。"""
    if not isinstance(data, dict):
        return False
    try:
        pid = int(data.get("pid"))
        ppid = int(data.get("ppid"))
    except (TypeError, ValueError):
        return False
    return pid != my_pid and ppid == my_ppid \
        and data.get("script") == my_script and _pid_alive(pid)


def _watch_supersession():
    path = _mcp_lock_path()
    my_pid, my_ppid = os.getpid(), os.getppid()
    my_script = str(Path(__file__).resolve())
    while True:
        time.sleep(_MCP_WATCH_INTERVAL)
        data = _read_lock(path)
        if _lock_names_live_successor(data, my_pid, my_ppid, my_script):
            print(f"[zusage] mcp watch: superseded by pid={data.get('pid')}, exiting",
                  file=sys.stderr, flush=True)
            os._exit(0)


def enforce_single_instance():
    """进程启动时调用一次：收掉 ps 可见的同父旧实例 → 接班写锁 → 起看护线程。
    父进程已不在（getppid≤1，孤儿化）时直接跳过——见段首前提注释。任何失败只写
    stderr，绝不影响查询服务。"""
    try:
        if os.getppid() <= 1:
            return
        if _host_manages_mcp_lifecycle():
            return   # 按会话起 MCP 的宿主：同父同辈是别的会话正在用的实例——不收、不写锁、不起看护
        _terminate_same_parent_peers()
        _write_lock(_mcp_lock_path())
        threading.Thread(target=_watch_supersession, daemon=True,
                         name="zusage-mcp-takeover-watch").start()
    except Exception as e:  # noqa: BLE001
        print(f"[zusage] mcp takeover skipped: {e}", file=sys.stderr)


def _spawn_via_wmi(cmd):
    """Windows 脱离式拉起：经 WMI Win32_Process.Create 创建进程（父进程是 WmiPrvSE，
    不在宿主的进程树/Job 内）。宿主给 MCP 子进程挂了 kill-on-close 的 Job，
    普通 detached 子进程会随 MCP 退出被一起杀掉（实测存活约半分钟），所以浮层必须走这条。
    与 patch_install._spawn_via_wmi 同一手法（后者属 asar 安装链，不随本构建分发）。
    隐藏控制台必须把 ShowWindow 放进 **Win32_ProcessStartup 实例**：直接给
    Invoke-CimMethod 传 ShowWindow 会报「无效的参数」，静默失败（踩过）。
    返回 PID，失败返回 None。"""
    if os.name != "nt":
        return None
    try:
        command_line = subprocess.list2cmdline([str(part) for part in cmd])
        script = ("$si = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); "
                  "$si.ShowWindow = 0; "
                  "$r = ([wmiclass]'Win32_Process').Create('%s', $null, $si); "
                  "if ($r.ReturnValue -ne 0) { 'ERR:' + $r.ReturnValue; exit 1 }; "
                  "[int]$r.ProcessId" % command_line.replace("'", "''"))
        encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
        result = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
            capture_output=True, timeout=20,
            creationflags=0x08000000 if os.name == "nt" else 0)   # CREATE_NO_WINDOW，防闪窗（同 patch_install）
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    try:
        return int(result.stdout.decode("ascii", "replace").strip())
    except ValueError:
        return None


def start_agent_overlay():
    """按 agent 启动浮层策略（进程启动时调用一次）。

    - zcode：overlay=asar。浮层由安装器 / SessionStart hook 的 asar 注入负责，
      **这里什么都不做**——原有机制一字不改。
    - workbuddy：overlay=cdp。它没有 asar 注入链，也不该改客户端程序文件，
      改为拉起 CDP 注入器（wb-overlay.cjs，连 --remote-debugging-port）。
    - cli：无浮层。
    任何失败只写 stderr，绝不影响查询；宿主可用 config.agents.<agent>.overlay 关掉。
    """
    try:
        agent = zusage.detect_agent()
        if zusage.overlay_mode(agent) != "cdp":
            return
        script = zusage.overlay_entrypoint()
        if not script.is_file():
            return   # ZCode 构建/旧包里没有注入器
        if _overlay_running():
            return
        nodes = zusage.node_candidates()
        if not nodes:
            print("[zusage] overlay skipped: node not found", file=sys.stderr)
            return
        cmd = [nodes[0], str(script)]
        if _spawn_via_wmi(cmd):
            return
        # 非 Windows 或 WMI 不可用：树内 detached 兜底（MCP 退出后可能被回收）
        kwargs = {
            "cwd": str(script.parent),
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
            "close_fds": True,
        }
        if os.name == "nt":
            # CREATE_NO_WINDOW | DETACHED_PROCESS；再试 BREAKAWAY_FROM_JOB——
            # 宿主 Job 允许脱离时子进程才真正独立，不允许会抛 WinError 5，退回不带该位。
            try:
                subprocess.Popen(cmd, creationflags=0x08000000 | 0x00000008 | 0x01000000, **kwargs)
                return
            except OSError:
                kwargs["creationflags"] = 0x08000000 | 0x00000008
        else:
            kwargs["start_new_session"] = True
        subprocess.Popen(cmd, **kwargs)
    except Exception as e:  # noqa: BLE001 — 浮层起不来不能拖垮查询服务
        print(f"[zusage] overlay start skipped: {e}", file=sys.stderr)


def main():
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            reply_error(None, -32700, "parse error")
            continue
        # 一帧坏消息（batch 数组、params 非对象等）不能带崩整个 server 进程；
        # 本 server 不实现 batch，按规范回 -32600（协议只实现 initialize/ping/tools-*/call）。
        if not isinstance(msg, dict):
            reply_error(None, -32600, "invalid request: batch is not supported")
            continue
        method = msg.get("method", "")
        req_id = msg["id"] if "id" in msg else _NOTIFY   # 显式 id:null 是请求（回 id null），非通知
        params = msg.get("params")
        if not isinstance(params, dict):
            params = {}
        if method == "initialize":
            # 只声明支持的协议版本：请求了未知版本时按规范回自身版本，不做假能力承诺
            requested = params.get("protocolVersion")
            reply(
                req_id,
                {
                    "protocolVersion": requested if requested == PROTOCOL_VERSION else PROTOCOL_VERSION,
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "zcode-token-usage", "version": "1.0.0"},
                },
            )
        elif method == "ping":
            reply(req_id, {})
        elif method == "tools/list":
            reply(req_id, {"tools": TOOLS})
        elif method == "tools/call":
            name = params.get("name")
            if name != "token_usage":
                # 忽略 name 曾让任意工具名都执行 token_usage；未知/缺失工具名按规范报错
                if req_id is not _NOTIFY:
                    reply_error(req_id, -32602, f"unknown tool: {name!r}")
                continue
            args = params.get("arguments") or {}
            if not isinstance(args, dict):
                if req_id is not _NOTIFY:
                    reply_error(req_id, -32602, "arguments must be an object")
                continue
            try:
                # 忙锁短退避重试（zusage.retry_on_busy）：宿主写入时的瞬时占用不该让一次查询失败。
                # 热文件分批部署时 zusage 可能还没带上这个入口，届时退回直接查询。
                retry = getattr(zusage, "retry_on_busy", None)
                text = retry(lambda: tool_token_usage(**args)) if callable(retry) else tool_token_usage(**args)
                reply(req_id, {"content": [{"type": "text", "text": text}], "isError": False})
            except Exception as e:  # noqa: BLE001
                is_busy = getattr(zusage, "_is_busy_error", None)
                if callable(is_busy) and is_busy(e):
                    # 重试后仍忙：忙锁不是库结构漂移——不附下面的「升级改了库结构」提示，
                    # 也不把 SQLite 原话（database is locked）回给模型
                    reply(
                        req_id,
                        {"content": [{"type": "text",
                                      "text": L("本地用量库暂时被宿主占用（正在写入），不是库损坏或结构变更；稍等几秒重试即可。",
                                                 "The local usage database is temporarily busy (the host is writing); "
                                                 "it is not corrupted or schema-changed. Retry in a few seconds.")}],
                         "isError": True},
                    )
                    continue
                hint = ""
                if isinstance(e, sqlite3.OperationalError):
                    # 库结构漂移（宿主升级改列/表）给出可行动提示，与 zusage.py CLI 同款；
                    # 宿主名按当前判定取值，不把 WorkBuddy 的漂移说成 ZCode 升级。
                    label = zusage.host_label()
                    hint = L(f"\n多半是 {label} 升级改了用量库结构（表/列变更）。请更新本插件后再查询；"
                             "已落库的历史数据不受影响。",
                             f"\nMost likely {label} changed the usage DB schema in an update. "
                             "Update this plugin before querying; stored history is unaffected.")
                reply(
                    req_id,
                    {
                        "content": [{"type": "text",
                                     "text": L(f"查询失败: {e}", f"Query failed: {e}") + hint}],
                        "isError": True,
                    },
                )
        else:
            if req_id is not _NOTIFY:
                reply_error(req_id, -32601, f"unknown method {method}")


if __name__ == "__main__":
    try:
        # newline="\n"：Windows 文本模式默认把 \n 翻译成 \r\n，JSON-RPC 帧尾必须保持 LF
        # （宿主直接拉起本脚本、按行分帧；\r 虽是合法 JSON 空白，统一 LF 不给分帧实现留歧义）
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", newline="\n")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        # 入站同样钉 UTF-8：宿主按 UTF-8 写帧，而宿主只给工具 shell 与 hooks 的执行环境注入
        # PYTHONUTF8，MCP 子进程拿不到这层注入，中文 Windows 的管道 stdin 默认按区域代码页
        # （GBK）解码——非 ASCII 的 scope 会被静默解成乱码，workspace:<中文关键词> 返回
        # 「未找到」。errors="replace"：畸形帧换成 U+FFFD 走 parse error/未知工具名分支，
        # 不击穿读循环。
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    enforce_single_instance()
    revive_finalize_monitor()
    start_agent_overlay()
    main()
