#!/usr/bin/env python3
"""malo-browser daemon 的 Python 传输层客户端与零密钥预检 CLI（标准库无第三方依赖）。"""

from __future__ import annotations

import argparse, contextlib, itertools, json, math, os, re, shlex, signal, stat
import socket, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request, uuid
from collections.abc import Callable
from pathlib import Path

MALO_REPO = Path(__file__).resolve().parent.parent.parent


def _resolve_repo() -> Path:
    override = os.environ.get("MALO_REPO", "").strip()
    return Path(override).expanduser().resolve() if override else MALO_REPO


DEFAULT_DATA_DIR = Path.home() / ".malo-browser"
BROKER_JSON, DEFAULT_LOG = DEFAULT_DATA_DIR / "broker.json", DEFAULT_DATA_DIR / "daemon.log"
DEFAULT_BROKER_ENDPOINT, DEFAULT_CDP_PORT = "http://127.0.0.1:7410", 9450
DEFAULT_ACCOUNTS_FILE = Path.home() / ".config" / "malo-browser" / "accounts.json"
BASE_REQUIRED_TOOLS = ("navigate", "click", "fill", "snapshot", "assert", "close")
BASE_REQUIRED_FEATURES, RESERVED_DAEMON_ARGS = ("lease.holder",), ("--mode", "--data-dir", "--daemon-port")
HEARTBEAT_MIN_INTERVAL_S, HEARTBEAT_MAX_INTERVAL_S = 5.0, 60.0
BASE_CALL_TIMEOUT_S, CALL_TIMEOUT_HEADROOM_S = 130.0, 30.0
_PROCESS_HOLDER: str | None = None
_ACQUIRE_LOCK = threading.Lock()


def _log(message: str) -> None: print(f"[malo] {message}", file=sys.stderr, flush=True)


def _holder() -> str:
    global _PROCESS_HOLDER
    _PROCESS_HOLDER = _PROCESS_HOLDER or uuid.uuid4().hex
    return _PROCESS_HOLDER


class MaloError(RuntimeError): pass
MaloClientError = MaloError


def _timed_out(url: str, timeout: float, cause: BaseException) -> MaloError:
    return MaloError(f"malo 请求超时：{url} 在 {timeout:g}s 内没有响应（daemon 仍在处理这次请求，"
                     f"长操作请显式加大 timeout）：{type(cause).__name__} {cause}")


def _http(method: str, url: str, payload: dict | None = None, headers: dict | None = None, timeout: float = 30) -> dict:
    req = urllib.request.Request(url, data=json.dumps(payload).encode() if payload is not None else None, method=method)
    req.add_header("content-type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")[:1000]
        e.close()
        raise MaloError(f"malo HTTP {e.code} {url}: {detail}") from e
    except (TimeoutError, socket.timeout) as e:
        raise _timed_out(url, timeout, e) from e
    except urllib.error.URLError as e:
        if isinstance(e.reason, (TimeoutError, socket.timeout)):
            raise _timed_out(url, timeout, e) from e
        raise MaloError(f"malo 连不上 {url}: {type(e.reason).__name__} {e.reason}") from e
    except OSError as e:
        raise MaloError(f"malo 连不上 {url}: {type(e).__name__} {e}") from e
    try:
        return json.loads(body) if body else {}
    except json.JSONDecodeError as e:
        raise MaloError(f"malo 响应非 JSON {url}: {body[:200]}") from e


def _port_open(endpoint: str, timeout: float = 2.0) -> bool:
    try:
        split = urllib.parse.urlsplit(endpoint)
        with socket.create_connection((split.hostname or "127.0.0.1", split.port or 80), timeout=timeout):
            return True
    except (ValueError, OSError):
        return False


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _read_broker_json(broker_file: Path) -> dict:
    try:
        parsed = json.loads(broker_file.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _broker_port(endpoint: str) -> int:
    try:
        return urllib.parse.urlsplit(endpoint).port or 80
    except ValueError:
        return 0


def _token_accepted(info: dict) -> bool:
    token, endpoint = info.get("token"), info.get("endpoint")
    if not token or not endpoint:
        return False
    try:
        _http("GET", f"{endpoint}/v1/leases", None, {"x-malo-broker-token": token}, timeout=5)
        return True
    except MaloError:
        return False


def _version_tuple(version: object) -> tuple[int, ...]:
    parts: list[int] = []
    for chunk in str(version).split("."):
        digits = "".join(itertools.takewhile(str.isdigit, chunk))
        if not digits:
            break
        parts.append(int(digits))
    return tuple(parts)


def _is_plugin_cache_dir(repo: Path) -> bool:
    parts = repo.parts
    return any(
        (parts[i] in (".codex", ".zcode", ".claude") and parts[i + 1] == "plugins")
        or (parts[i] == ".dsh" and "node_modules" in parts[i + 1:])
        or (parts[i] == "plugins" and parts[i + 1] == "cache" and not (repo / ".git").exists())
        for i in range(len(parts) - 1)
    )


def _repo_version() -> str | None:
    repo = _resolve_repo()
    if _is_plugin_cache_dir(repo):
        return None
    try:
        version = json.loads((repo / "package.json").read_text(encoding="utf-8")).get("version")
        return version if isinstance(version, str) and version else None
    except (OSError, json.JSONDecodeError):
        return None


@contextlib.contextmanager
def _start_lock(broker_file: Path):
    try:
        import fcntl
    except ImportError as exc:
        raise MaloError(
            "malo daemon 启动锁仅支持 POSIX/macOS（当前平台缺少 fcntl）；Windows 上请先手动启动 daemon"
        ) from exc
    broker_file.parent.mkdir(parents=True, exist_ok=True)
    with open(broker_file.parent / "daemon.lock", "a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try: yield
        finally: fcntl.flock(handle, fcntl.LOCK_UN)


def _daemon_args(extra: list[str] | None) -> list[str]:
    args = shlex.split(os.environ.get("MALO_DAEMON_ARGS", "")) + list(extra or [])
    for arg in args:
        name = arg.split("=", 1)[0]
        if name in RESERVED_DAEMON_ARGS:
            raise ValueError(f"daemon 参数 {name} 由客户端管理，不能通过 daemon_args / MALO_DAEMON_ARGS 传入")
    return args


def _electron_binary(repo: Path) -> Path:
    package = repo / "node_modules" / "electron"
    if not (package / "package.json").is_file():
        raise MaloError(f"无法拉起 malo daemon——malo 仓未装依赖（没有 {package / 'package.json'}）: cd {repo} && npm install")
    path_file = package / "path.txt"
    try:
        relative = path_file.read_text(encoding="utf-8").strip()
    except OSError as error:
        # electron 包无安装脚本：二进制到首次 require('electron') 才下载，npm install 后 path.txt 仍是缺的
        raise MaloError(
            f"无法拉起 malo daemon——malo 仓的 Electron 二进制还没下载（读不到 {path_file}）："
            f"npm install 不会下载它，要补：cd {repo} && npx install-electron（{error}）") from error
    dist = Path(os.environ["ELECTRON_OVERRIDE_DIST_PATH"]) if os.environ.get("ELECTRON_OVERRIDE_DIST_PATH") else package / "dist"
    return dist / (relative or "electron")


def _require_runtime_here() -> Path:
    repo, override = _resolve_repo(), os.environ.get("MALO_REPO", "").strip()
    if _is_plugin_cache_dir(repo):
        if override:
            raise MaloError(f"无法拉起 malo daemon——MALO_REPO 指向了插件缓存目录（{repo}），"
                            "请改为指向已 clone 并构建的 malo-browser 源码仓（npm install && npm run setup）")
        raise MaloError(
            f"无法拉起 malo daemon——这里是 malo-browser 的插件副本（{repo}），只带技能、文档和客户端，"
            "不带运行时：请勿在插件缓存目录里 npm install 或运行 Electron；按 SKILL.md 的 Install 段 clone 并构建源码仓"
            "（npm install && npm run setup），然后设置 MALO_REPO=<源码仓路径> 或直接用源码仓里的 clients/python/malo_client.py")
    if not (repo / "package.json").is_file():
        if override:
            raise MaloError(f"无法拉起 malo daemon——MALO_REPO 指向的目录没有 package.json（{repo}），"
                            "请把它指向已 clone 并构建的 malo-browser 源码仓")
        raise MaloError(
            f"无法拉起 malo daemon——这里是 malo-browser 的插件副本（{repo}），只带技能、文档和客户端，"
            "不带运行时：按 SKILL.md 的 Install 段 clone 并构建源码仓（npm install && npm run setup），"
            "然后设置 MALO_REPO=<源码仓路径> 或直接用源码仓里的 clients/python/malo_client.py，或 cd 进源码仓跑 npm run daemon")
    return repo


def _validate_daemon_port(daemon_port: int | None) -> int | None:
    if daemon_port is None:
        return None
    if isinstance(daemon_port, bool) or not isinstance(daemon_port, int) or not (1 <= daemon_port <= 65535):
        raise ValueError(f"daemon_port 必须是 1-65535 的整数：{daemon_port!r}")
    return daemon_port


def _spawn_daemon(broker_file: Path, log_path: Path, debug_port: int | None = None,
                  extra_args: list[str] | None = None, started_by: str = "python-client",
                  daemon_port: int | None = None) -> None:
    repo = _require_runtime_here()
    electron, entry = _electron_binary(repo), repo / "out" / "main" / "index.js"
    for p, hint in ((electron, f"malo 仓未装依赖（Electron 可执行文件缺失）: {electron}"),
                    (entry, f"malo 未构建（out/main 缺失）: cd {repo} && npm run build")):
        if not p.exists():
            raise MaloError(f"无法拉起 malo daemon——{hint}")
    cmd = [str(electron), ".", "--mode=daemon", f"--data-dir={broker_file.parent}"]
    stale = _read_broker_json(broker_file)
    chosen_port = _validate_daemon_port(daemon_port) or (_broker_port(stale.get("endpoint") or "") if stale else 0)
    if chosen_port:
        cmd.append(f"--daemon-port={chosen_port}")
    if debug_port:
        cmd.append(f"--remote-debugging-port={debug_port}")
    cmd += extra_args or []
    # 带着 ELECTRON_RUN_AS_NODE 起 Electron 主程序，它会退化成普通 node，起不了 daemon
    env = {name: value for name, value in os.environ.items() if name != "ELECTRON_RUN_AS_NODE"}
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a") as log:
        log.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} spawn by {started_by} =====\n")
        log.flush()
        subprocess.Popen(cmd, cwd=repo, env=env, stdin=subprocess.DEVNULL,
                         stdout=log, stderr=subprocess.STDOUT, start_new_session=True)


def _wait_ready(broker_file: Path, wait_s: float, debug_port: int | None,
                log_path: Path, spawn: Callable[[], None],
                expected_endpoint: str | None = None) -> dict:
    endpoint = expected_endpoint or _read_broker_json(broker_file).get("endpoint") or DEFAULT_BROKER_ENDPOINT
    spawn()
    started, deadline = time.time(), time.time() + wait_s
    while True:
        fresh = _read_broker_json(broker_file)
        if fresh.get("endpoint") and fresh.get("token") and _token_accepted(fresh):
            if debug_port is None or _port_open(f"http://127.0.0.1:{debug_port}", timeout=1.0):
                return fresh
        now = time.time()
        if now >= deadline:
            break
        elapsed = now - started
        step = 0.1 if elapsed < 1.0 else (0.25 if elapsed < 3.0 else 0.5)
        time.sleep(min(step, deadline - now))
    try:
        tail = log_path.read_text(encoding="utf-8")[-600:] if log_path.is_file() else "(无日志)"
    except OSError:
        tail = "(日志读失败)"
    raise MaloError(f"malo daemon {wait_s:.0f}s 未就绪（{endpoint}）；启动日志尾:\n{tail}")


def _require_debug_port(info: dict, debug_port: int | None) -> None:
    if debug_port is not None and not _port_open(f"http://127.0.0.1:{debug_port}"):
        raise MaloError(f"malo daemon 在跑（{info.get('endpoint')}）但 CDP 调试口 {debug_port} 未开。"
                        f"该进程内可能挂着带登录态的 session，不自动杀；确认无需保留后执行："
                        f"pkill -f 'malo.*--mode=daemon' 再重跑（本次会带调试口拉起）。")


def _warn_debug_port(debug_port: int | None) -> None:
    if debug_port is not None:
        _log(f"警告：要求 daemon 开 CDP 调试口 {debug_port}。这个口没有鉴权——本机任何进程连上都能操作"
             f"这个 daemon 里的全部会话和已登录档案，经它做的点击、输入也不进会话事件。"
             f"多人多 agent 共用的 daemon 不应开调试口；需要 Playwright 直连时建议用独立 data-dir 的 daemon。")


def _refresh_if_stale(info: dict, debug_port: int | None) -> dict | None:
    endpoint, token, running, repo = info.get("endpoint"), info.get("token"), info.get("version"), _repo_version()
    if not (endpoint and token and running and repo) or _version_tuple(running) == _version_tuple(repo):
        return info
    if _version_tuple(running) > _version_tuple(repo):
        _log(f"运行中的 malo daemon 版本 {running} 比本仓 {repo} 新；继续复用它")
        return info
    busy = _http("GET", f"{endpoint}/v1/state", None, {"x-malo-broker-token": token}).get("leases") or []
    if busy:
        agents = ", ".join(sorted({str(lease.get("agent_id")) for lease in busy}))
        raise MaloError(f"运行中的 malo daemon 版本 {running} 落后于本仓 {repo}，但还有 {len(busy)} 个租约在用"
                        f"（agent: {agents}），不自动重启。等它们结束，或确认可停后执行：kill -TERM {info.get('pid')}")
    pid = info.get("pid")
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        raise MaloError(f"broker.json 的 pid 无效（{pid!r}），无法重启旧版本 daemon：{info}")
    _log(f"运行中的 malo daemon 版本 {running} 落后于本仓 {repo}，且没有租约在用：重启让新版本生效")
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        _require_debug_port_off(debug_port)
        return None
    deadline = time.time() + 15
    while time.time() < deadline and _pid_alive(pid):
        time.sleep(0.3)
    if _pid_alive(pid):
        os.kill(pid, signal.SIGKILL)
        while _pid_alive(pid) and time.time() < deadline + 5:
            time.sleep(0.2)
    _require_debug_port_off(debug_port)
    return None


def _require_debug_port_off(debug_port: int | None) -> None:
    if debug_port is not None and _port_open(f"http://127.0.0.1:{debug_port}"):
        raise MaloError(f"旧 daemon 已停，但 CDP 调试口 {debug_port} 仍被占用。确认占用者："
                        f"lsof -nP -iTCP:{debug_port} -sTCP:LISTEN")


def _is_custom_broker(broker_path: Path) -> bool:
    return broker_path.expanduser().resolve() != BROKER_JSON.expanduser().resolve()


def ensure_daemon(wait_s: float = 60.0, log_path: Path | None = None, debug_port: int | None = None,
                  broker_file: Path | str | None = None, daemon_args: list[str] | None = None,
                  restart_stale: bool = True, daemon_port: int | None = None) -> dict:
    _warn_debug_port(debug_port)
    validated_port = _validate_daemon_port(daemon_port)
    broker_path = Path(broker_file).expanduser() if broker_file else BROKER_JSON
    custom_broker = broker_file is not None and _is_custom_broker(broker_path)
    log = Path(log_path).expanduser() if log_path else broker_path.parent / "daemon.log"
    extra = _daemon_args(daemon_args)

    def spawn() -> None:
        _spawn_daemon(broker_path, log, debug_port, extra, daemon_port=validated_port)

    with _start_lock(broker_path):
        info = _read_broker_json(broker_path)
        recorded_endpoint = info.get("endpoint")
        endpoint = recorded_endpoint or (f"http://127.0.0.1:{validated_port}" if validated_port else DEFAULT_BROKER_ENDPOINT)
        if info.get("token") and _port_open(endpoint):
            if not _token_accepted(info):
                raise MaloError(f"{endpoint} 上的进程不认 {broker_path} 里的 token（文件与运行中的 daemon 不一致），"
                                f"不拉起也不复用。确认端口上是谁：lsof -nP -iTCP:{_broker_port(endpoint)} -sTCP:LISTEN")
            if validated_port and _broker_port(endpoint) != validated_port:
                raise MaloError(f"独立 daemon 已在 {endpoint} 运行（{broker_path}），与请求的 daemon_port={validated_port} 不一致；"
                                f"不静默重启，请沿用现有端口或先停止该 daemon")
            _require_debug_port(info, debug_port)
            if not restart_stale:
                return info
            kept = _refresh_if_stale(info, debug_port)
            if kept is not None:
                return kept
        if not info.get("token") and _port_open(endpoint):
            who = ("本客户端按独立的 broker 文件找 daemon：端口上多半是另一个 data-dir 的 daemon"
                   "（例如多 agent 共用的那个），不会被复用；独立 data-dir 的 daemon 要传入 daemon_port=<port> 或先手动带端口启动"
                   "（见源码仓 docs/malo-browser.md「每个消费方用独立 data-dir」）"
                   if custom_broker else "不是 malo daemon，或文件损坏")
            raise MaloError(f"{endpoint} 有进程在监听，但 {broker_path} 里没有 broker token（{who}），不拉起也不复用。"
                            f"确认端口上是谁：lsof -nP -iTCP:{_broker_port(endpoint)} -sTCP:LISTEN")
        recorded_port = _broker_port(recorded_endpoint or "") if recorded_endpoint else 0
        if custom_broker and validated_port is None and (not recorded_port or recorded_port == 7410):
            raise MaloError(
                f"自定义 broker_file（{broker_path}）冷启动需要显式传入 daemon_port=<port>，"
                f"或先手动启动独立 daemon（electron . --mode=daemon --data-dir={broker_path.parent} --daemon-port=<port>），"
                f"避免静默占住默认端口 7410（见 docs/malo-browser.md「每个消费方用独立 data-dir」）")
        repo = _require_runtime_here()
        _log(f"daemon 不在（{endpoint}），后台拉起（{repo}）")
        return _wait_ready(broker_path, wait_s, debug_port, log, spawn, expected_endpoint=endpoint)


def acquire_lease(agent_id: str, required_tools: tuple[str, ...] = BASE_REQUIRED_TOOLS,
                  log_path: Path | None = None, required_features: tuple[str, ...] = BASE_REQUIRED_FEATURES,
                  debug_port: int | None = None, broker_file: Path | str | None = None,
                  daemon_args: list[str] | None = None, heartbeat: bool = True,
                  track_holder: bool = True, daemon_port: int | None = None) -> "MaloLease":
    broker = ensure_daemon(log_path=log_path, debug_port=debug_port, broker_file=broker_file,
                           daemon_args=daemon_args, daemon_port=daemon_port)
    endpoint, token = broker.get("endpoint") or DEFAULT_BROKER_ENDPOINT, broker.get("token")
    if not token:
        raise MaloError(f"{broker_file or BROKER_JSON} 缺 token（daemon 端点 {endpoint}），无法租约")
    with _ACQUIRE_LOCK:
        request: dict = {"agent_id": agent_id, "holder": _holder()}
        if track_holder:
            request["holder_pid"] = os.getpid()
        lease = _http("POST", f"{endpoint}/v1/leases", request, {"x-malo-broker-token": token})
        ml = MaloLease(endpoint=lease["endpoint"], token=lease["token"], lease_id=lease["lease_id"],
                       agent_id=agent_id, broker_endpoint=endpoint, broker_token=token,
                       features=tuple(lease.get("features") or ()), ttl_seconds=lease.get("ttl_seconds"))
        try:
            ml.check_capabilities(required_tools, required_features)
        except BaseException:
            ml.release()
            raise
        if heartbeat:
            ml.start_heartbeat()
    return ml


def import_profile_login(lease: "MaloLease", profile: str, cdp_url: str, domains: list[str],
                         session_cookie_ttl_days: int = 180) -> dict:
    if not isinstance(profile, str) or not profile:
        raise ValueError("profile 必填：非空字符串")
    if not domains or any(not isinstance(d, str) or not d.strip() for d in domains):
        raise ValueError("domains 必填：要导入的域，非空字符串列表，如 ['example.com']")
    body: dict = {"cdp_url": cdp_url, "domains": [d.strip() for d in domains],
                  "session_cookie_ttl_days": session_cookie_ttl_days}
    encoded_profile = urllib.parse.quote(profile, safe="")
    return lease._post(f"/v1/profiles/{encoded_profile}/import", body)


def _finite_ms(value: object, default_ms: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default_ms
    number = float(value)
    return number if math.isfinite(number) else default_ms


# type 逐字输入时每个字符两次 CDP 往返的余量（实测约 0.2 ms，放宽到 10 ms）
TYPE_PER_CHAR_OVERHEAD_MS = 10.0


def _type_seconds(payload: dict) -> float:
    """type 逐字输入要跑多久：码点数 ×（delay_ms + 每字符开销）；未传 delay_ms 按默认 0 算，入参类型不对按 0 算，交给服务端报错。"""
    text, delay = payload.get("text"), payload.get("delay_ms")
    if delay is None:
        delay = 0
    if not isinstance(text, str) or isinstance(delay, bool) or not isinstance(delay, (int, float)) or not math.isfinite(delay) or delay < 0:
        return 0.0
    return max(0.0, len(text) * (delay + TYPE_PER_CHAR_OVERHEAD_MS)) / 1000.0


def _default_call_timeout(tool: str, payload: dict | None) -> float:
    payload = payload if isinstance(payload, dict) else {}
    if tool == "login":
        return max(30.0, _finite_ms(payload.get("timeout_ms"), 30_000) / 1000 + CALL_TIMEOUT_HEADROOM_S)
    if tool == "navigate":
        wait_ms = _finite_ms(payload.get("timeout_ms"), 30_000) + _finite_ms(payload.get("settle_ms"), 6_000)
        return max(BASE_CALL_TIMEOUT_S, wait_ms / 1000 + CALL_TIMEOUT_HEADROOM_S)
    if tool == "type":
        return max(BASE_CALL_TIMEOUT_S, _type_seconds(payload) + CALL_TIMEOUT_HEADROOM_S)
    if tool in ("wait_for", "assert"):
        default_ms = 10_000 if tool == "wait_for" else 5_000
        return max(BASE_CALL_TIMEOUT_S, _finite_ms(payload.get("timeout_ms"), default_ms) / 1000 + CALL_TIMEOUT_HEADROOM_S)
    if tool == "sleep":
        return max(BASE_CALL_TIMEOUT_S, max(0.0, _finite_ms(payload.get("ms"), 0)) / 1000 + CALL_TIMEOUT_HEADROOM_S)
    if tool == "run_steps":
        steps = payload.get("steps")
        if not isinstance(steps, list):
            return BASE_CALL_TIMEOUT_S
        total = 0.0
        for step in (s for s in steps if isinstance(s, dict)):
            st = step.get("type")
            if st == "sleep":
                total += max(0.0, _finite_ms(step.get("ms"), 0)) / 1000
            elif st == "type":
                total += _type_seconds(step)
            elif st in ("wait_for", "assert"):
                total += max(0.0, _finite_ms(step.get("timeout_ms"), 10_000 if st == "wait_for" else 5_000)) / 1000
            elif st == "navigate":
                total += (max(0.0, _finite_ms(step.get("timeout_ms"), 30_000)) + max(0.0, _finite_ms(step.get("settle_ms"), 6_000))) / 1000
            else:
                total += 15
        return min(3600.0, max(BASE_CALL_TIMEOUT_S, total + CALL_TIMEOUT_HEADROOM_S))
    extra_ms = max(0.0, _finite_ms(payload.get("timeout_ms"), 0.0), _finite_ms(payload.get("ms"), 0.0))
    return max(BASE_CALL_TIMEOUT_S, extra_ms / 1000 + 10.0)


def open_session(agent_id: str, url: str, profile: str | None = None, debug_port: int | None = None,
                 required_tools: tuple[str, ...] = BASE_REQUIRED_TOOLS, log_path: Path | None = None,
                 settle_ms: int = 3000, width: int = 1440, height: int = 900,
                 broker_file: Path | str | None = None, daemon_args: list[str] | None = None,
                 popup: str | None = None, permissions: list[str] | None = None,
                 track_holder: bool = True, daemon_port: int | None = None) -> tuple["MaloLease", "MaloSession"]:
    lease = acquire_lease(agent_id, required_tools=required_tools, log_path=log_path,
                          debug_port=debug_port, broker_file=broker_file, daemon_args=daemon_args,
                          track_holder=track_holder, daemon_port=daemon_port)
    try:
        session = lease.new_session(f"{profile or 'anon'}-session", profile=profile,
                                    width=width, height=height, popup=popup, permissions=permissions)
        r = session.call("navigate", {"url": url, "timeout_ms": 45_000, "settle_ms": settle_ms})
        if isinstance(r, dict) and r.get("ok") is False:
            raise MaloError(f"malo 会话导航失败（{url}）：{str(r)[:300]}")
        return lease, session
    except BaseException:
        lease.release()
        raise


class MaloLease:
    def __init__(self, endpoint: str, token: str, lease_id: str, agent_id: str,
                 broker_endpoint: str, broker_token: str,
                 features: tuple[str, ...] = (), ttl_seconds: int | None = None):
        self.endpoint, self.token, self.lease_id, self.agent_id = endpoint, token, lease_id, agent_id
        self.features = features
        self._headers = {"x-malo-lease-token": token}
        self._broker = (broker_endpoint, broker_token)
        self._interval = max(HEARTBEAT_MIN_INTERVAL_S, min(HEARTBEAT_MAX_INTERVAL_S, float(ttl_seconds or 300) / 3))
        self._hb_stop = threading.Event()
        self._hb_thread: threading.Thread | None = None
        self.heartbeat_error: MaloError | None = None

    def check_capabilities(self, required: tuple[str, ...] = BASE_REQUIRED_TOOLS,
                           required_features: tuple[str, ...] = BASE_REQUIRED_FEATURES) -> None:
        names = {t.get("name") for t in self._get("/v1/tools").get("tools", [])}
        missing = [t for t in required if t not in names]
        if missing:
            raise MaloError(f"运行中的 malo daemon 缺工具 {missing}（版本过旧），需升级 {_resolve_repo()} 并重启 daemon")
        lacking = [f for f in required_features if f not in self.features]
        if lacking:
            raise MaloError(f"运行中的 malo daemon 缺能力 {lacking}（版本过旧），需升级 {_resolve_repo()} 并重启 daemon")

    def heartbeat(self) -> None:
        be, bt = self._broker
        _http("POST", f"{be}/v1/leases/{self.lease_id}/heartbeat", None, {"x-malo-broker-token": bt}, timeout=10)

    def start_heartbeat(self) -> None:
        if self._hb_thread is not None:
            return
        self._hb_thread = threading.Thread(target=self._heartbeat_loop, name="malo-lease-heartbeat", daemon=True)
        self._hb_thread.start()

    def _heartbeat_loop(self) -> None:
        while not self._hb_stop.wait(self._interval):
            try:
                self.heartbeat()
            except MaloError as error:
                self.heartbeat_error = error
                _log(f"租约 {self.lease_id} 心跳失败，停止续租：{error}")
                return

    def _ensure_usable(self) -> None:
        if self.heartbeat_error is not None:
            raise MaloError(f"租约 {self.lease_id} 已失效（心跳失败后未再续期）：{self.heartbeat_error}")

    def release(self) -> None:
        self._hb_stop.set()
        if self._hb_thread is not None:
            self._hb_thread.join(timeout=15)
            self._hb_thread = None
        be, bt = self._broker
        try:
            _http("DELETE", f"{be}/v1/leases/{self.lease_id}", None, {"x-malo-broker-token": bt})
        except MaloError as e:
            _log(f"租约 {self.lease_id} 已不在 daemon 里（多半已过期），无需释放" if "HTTP 404" in str(e)
                 else f"租约释放失败（不影响本次产出）：{e}")

    def new_session(self, name: str, profile: str | None = None, width: int = 1440, height: int = 900,
                    popup: str | None = None, permissions: list[str] | None = None) -> "MaloSession":
        self._ensure_usable()
        body: dict = {"name": name, "width": width, "height": height}
        if profile:
            body["profile"] = profile
        if popup is not None:
            body["popup"] = popup
        if permissions is not None:
            body["permissions"] = permissions
        r = self._post("/v1/sessions", body)
        return MaloSession(self, r["session_id"], r["session_token"])

    def _get(self, path: str) -> dict:
        self._ensure_usable()
        return _http("GET", f"{self.endpoint}{path}", None, self._headers)

    def _post(self, path: str, payload: dict, timeout: float = 30) -> dict:
        self._ensure_usable()
        return _http("POST", f"{self.endpoint}{path}", payload, self._headers, timeout=timeout)

    def __enter__(self) -> "MaloLease": return self
    def __exit__(self, *exc) -> None: self.release()


class MaloSession:
    def __init__(self, lease: MaloLease, session_id: str, session_token: str):
        self.lease, self.id = lease, session_id
        self._headers = {**lease._headers, "x-malo-session-token": session_token}

    def call(self, tool: str, payload: dict | None = None, timeout: float | None = None) -> dict:
        self.lease._ensure_usable()
        wait = _default_call_timeout(tool, payload) if timeout is None else timeout
        r = _http("POST", f"{self.lease.endpoint}/v1/sessions/{self.id}/tools/{tool}", payload or {}, self._headers, timeout=wait)
        return r.get("result", r)

    def close(self) -> None:
        try:
            self.call("close")
        except MaloError as e:
            _log(f"session 关闭失败（登录态已在 profile，不影响）：{e}")

    def __enter__(self) -> "MaloSession": return self
    def __exit__(self, *exc) -> None: self.close()


_ACCOUNT_ID_RE, _PASSWORD_ENV_RE = re.compile(r"^[a-z0-9-]+$"), re.compile(r"^[A-Z_][A-Z0-9_]*$")
_ALLOWED_ACCOUNT_KEYS = {"origin", "login_url", "username", "password_env", "username_selector",
                         "password_selector", "submit_selector", "success_selector", "success_url", "profile"}


def _inside_git_worktree(file_path: Path) -> bool:
    current = file_path.parent
    while current.parent != current:
        if (current / ".git").exists():
            return True
        current = current.parent
    return (current / ".git").exists()


def _normalize_account_origin(raw: object, label: str) -> tuple[str, str]:
    if not isinstance(raw, str) or not raw.strip():
        raise MaloError(f"{label} 必须是非空字符串")
    parsed = urllib.parse.urlsplit(raw.strip())
    scheme, host = parsed.scheme.lower(), (parsed.hostname or "").lower()
    if scheme not in ("http", "https", "demo"):
        raise MaloError(f"{label} 协议不支持：{raw}")
    if parsed.username or parsed.password:
        raise MaloError(f"{label} 不允许内嵌凭据")
    try:
        port = parsed.port
    except ValueError as exc:
        raise MaloError(f"{label} 端口非法：{raw}") from exc
    if not host:
        raise MaloError(f"{label} 缺少域名：{raw}")
    if scheme == "demo":
        parts = [seg for seg in parsed.path.split("/") if seg]
        if not parts:
            raise MaloError(f"{label} 不是合法 demo 场景地址：{raw}")
        return f"demo://{host}/{parts[0].lower()}", host
    default_port = 80 if scheme == "http" else 443
    netloc = f"{host}:{port}" if port and port != default_port else host
    return f"{scheme}://{netloc}", host


def _resolve_accounts_file(accounts_file: Path | str | None) -> Path:
    """与运行时加载器同一个入口：显式路径 > MALO_BROWSER_ACCOUNTS > 默认文件。"""
    if accounts_file is not None:
        return Path(accounts_file).expanduser()
    env = os.environ.get("MALO_BROWSER_ACCOUNTS", "").strip()
    return Path(env).expanduser() if env else DEFAULT_ACCOUNTS_FILE


def _validate_account_file(path: Path) -> dict:
    try:
        st = path.lstat()
    except OSError as exc:
        raise MaloError(f"无法读取账户文件状态（{path}）：{exc}") from exc
    if stat.S_ISLNK(st.st_mode):
        raise MaloError(f"账户文件不能是符号链接：{path}")
    resolved = path.resolve()
    if _inside_git_worktree(resolved):
        raise MaloError(f"账户文件必须放在 git worktree 之外：{resolved}")
    if not stat.S_ISREG(st.st_mode):
        raise MaloError(f"账户文件必须是普通文件：{resolved}")
    if sys.platform != "win32" and (st.st_mode & 0o077) != 0:
        raise MaloError(f"账户文件权限必须是 0600（当前 {oct(st.st_mode & 0o777)}）：{resolved}")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MaloError(f"账户文件不是合法 UTF-8 JSON（{resolved}）：{exc}") from exc
    if not isinstance(data, dict):
        raise MaloError(f"账户文件顶层必须是 JSON 对象：{resolved}")
    return data


def _summarize_account(account_id: str, raw: object, source: Path) -> dict:
    if not isinstance(account_id, str) or not _ACCOUNT_ID_RE.match(account_id):
        raise MaloError(f"账户 ID 必须匹配 [a-z0-9-]+（{source}）：{account_id!r}")
    if not isinstance(raw, dict):
        raise MaloError(f"账户 {account_id} 必须是对象（{source}）")
    if "password" in raw:
        raise MaloError(f"账户 {account_id} 不允许明文 password 字段，请改用 password_env（{source}）")
    unknown = sorted(set(raw.keys()) - _ALLOWED_ACCOUNT_KEYS)
    if unknown:
        raise MaloError(f"账户 {account_id} 含未知字段 {unknown}（{source}）")
    origin, domain = _normalize_account_origin(raw.get("origin"), f"accounts.{account_id}.origin")
    login_url = raw.get("login_url")
    login_origin, _ = _normalize_account_origin(login_url, f"accounts.{account_id}.login_url")
    if origin != login_origin:
        raise MaloError(f"账户 {account_id} 的 login_url 与 origin 不同源（{origin} vs {login_origin}）")
    for req_field in ("username", "username_selector", "password_selector", "submit_selector"):
        if not isinstance(raw.get(req_field), str) or not raw[req_field]:
            raise MaloError(f"账户 {account_id} 的 {req_field} 必须是非空字符串（{source}）")
    for opt_field in ("success_selector", "success_url", "profile"):
        if raw.get(opt_field) is not None and (not isinstance(raw.get(opt_field), str) or not raw[opt_field]):
            raise MaloError(f"账户 {account_id} 的 {opt_field} 必须是非空字符串（{source}）")
    if raw.get("success_selector") is None and raw.get("success_url") is None:
        raise MaloError(f"账户 {account_id} 需要至少配置 success_selector 或 success_url")
    password_env = raw.get("password_env")
    if not isinstance(password_env, str) or not _PASSWORD_ENV_RE.match(password_env):
        raise MaloError(f"账户 {account_id} 的 password_env 非法（{source}）")
    username, prof = raw["username"], raw.get("profile")
    return {"id": account_id, "origin": origin, "domain": domain, "login_url": str(login_url).strip(),
            "profile": prof.strip() if isinstance(prof, str) and prof.strip() else account_id,
            "password_env": password_env, "has_username": bool(username.strip()),
            "has_password": bool(os.environ.get(password_env, ""))}


def list_accounts(accounts_file: Path | str | None = None) -> dict:
    """零密钥账户预检：列出已配置账户的 id、域、profile 与凭据就绪布尔值，绝不读取或输出口令明文。

    只认运行时加载器读得了的那一种布局：MALO_BROWSER_ACCOUNTS 指向的单个 schema_version=1 文件（目录、旧格式都不收）。"""
    target = _resolve_accounts_file(accounts_file)
    try:
        target.lstat()
    except FileNotFoundError:
        return {"path": str(target), "exists": False, "accounts": []}
    data = _validate_account_file(target)
    sv = data.get("schema_version")
    if isinstance(sv, bool) or not isinstance(sv, int) or sv != 1 or not isinstance(data.get("accounts"), dict) or (set(data.keys()) - {"schema_version", "accounts"}):
        raise MaloError(f"账户文件缺少 schema_version=1 / accounts 对象或含未知顶层字段：{target}")
    records = sorted((_summarize_account(aid, raw, target) for aid, raw in data["accounts"].items()),
                     key=lambda item: item["id"])
    return {"path": str(target), "exists": True, "accounts": records}


def daemon_status(broker_file: Path | str | None = None) -> dict:
    """不拉起 daemon，只读当前 broker 状态与在用租约数（不返回任何 token）。"""
    broker_path = Path(broker_file).expanduser() if broker_file else BROKER_JSON
    info = _read_broker_json(broker_path)
    endpoint = info.get("endpoint") or DEFAULT_BROKER_ENDPOINT
    raw_pid = info.get("pid")
    pid = raw_pid if isinstance(raw_pid, int) and not isinstance(raw_pid, bool) and raw_pid > 0 else None
    running, leases_count, sessions_total = False, None, None
    if info.get("token") and info.get("endpoint") and _port_open(endpoint, timeout=1.0):
        try:
            state = _http("GET", f"{endpoint}/v1/state", None, {"x-malo-broker-token": info["token"]}, timeout=3.0)
            running = True
            leases_count = len(state["leases"]) if isinstance(state.get("leases"), list) else 0
            budget = state.get("session_budget")
            used = budget.get("used") if isinstance(budget, dict) else None
            sessions_total = used if isinstance(used, int) and not isinstance(used, bool) else None
        except MaloError:
            running = False
    return {
        "broker_file": str(broker_path), "running": running,
        "endpoint": endpoint if info.get("endpoint") or running else None,
        "pid": pid, "pid_alive": _pid_alive(pid) if pid else False,
        "version": info.get("version"), "repo_version": _repo_version(),
        "features": list(info.get("features") or []), "leases": leases_count, "sessions": sessions_total,
    }


def _cli(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="malo_client.py", description="Malo Browser Python client preflight CLI")
    sub = parser.add_subparsers(dest="command", required=True)
    acc = sub.add_parser("accounts", help="Preflight configured accounts without exposing secrets")
    acc.add_argument("--accounts", default=None)
    acc.add_argument("--json", action="store_true")
    st = sub.add_parser("status", help="Inspect running daemon status without spawning one")
    st.add_argument("--broker-file", default=None)
    st.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.command == "accounts":
            rep = list_accounts(args.accounts)
            if args.json:
                print(json.dumps(rep, ensure_ascii=False, indent=2))
            elif not rep["exists"] or not rep["accounts"]:
                print(f"{'No account file' if not rep['exists'] else '0 accounts configured'} at {rep['path']}")
            else:
                for it in rep["accounts"]:
                    rdy = "ready" if (it["has_username"] and it["has_password"]) else f"missing env {it['password_env']}"
                    print(f"{it['id']}\t{it['domain']}\tprofile={it['profile']}\t{rdy}")
        else:
            rep = daemon_status(args.broker_file)
            if args.json:
                print(json.dumps(rep, ensure_ascii=False, indent=2))
            else:
                print(f"daemon={'running' if rep['running'] else 'stopped'} endpoint={rep['endpoint'] or '-'} "
                      f"version={rep['version'] or '-'} leases={rep['leases'] if rep['leases'] is not None else '-'}")
        return 0
    except MaloError as exc:
        if getattr(args, "json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        else:
            print(f"[malo] {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(_cli())
