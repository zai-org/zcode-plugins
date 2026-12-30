# -*- coding: utf-8 -*-
"""Token 用量查询库（多宿主，只读）。

宿主（--host / 配置 host / ZUSAGE_HOST，见 §宿主适配）：
- zcode（默认）= 本地用量库的 model_usage 逐请求表（路径经 resolve_db_path 镜像宿主 agent 会话库解析，兼容 dataBaseDir 迁移目录并仲裁陈旧候选）；
- workbuddy = ~/.workbuddy/workbuddy.db 的 session_usage 会话级表（上下文用量 + credit）。

既可作 CLI（python zusage.py [now|today|days N|sessions [N]|models [days]|workspace 关键词|session id前缀|watch [sec]|host]），
也可被 usage_mcp.py import 为查询库。
"""
import base64
import hashlib
import fnmatch
import gc
import itertools
import json
import os
import re
import shlex
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import contextvars
import copy
from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal, localcontext
from pathlib import Path

# 宿主路径合法值：绝对路径（POSIX 绝对 / Windows 盘符 / UNC）——相对值宿主无稳定基准，不采纳
_DB_BASE_ABS_RE = re.compile(r"^(?:[a-z]:[\\/]|\\\\|/)", re.IGNORECASE)


def _mirror_agent_db_path(value, home):
    """宿主 localUsageEvidence.resolveMirroredSessionDbPath 镜像：~/ 展开与绝对
    路径采纳；相对路径按 agent 工作区 cwd 解析、宿主视为无法镜像，返回 None 逐级回落。"""
    v = str(value or "").strip()
    if not v:
        return None
    if v.startswith("~/"):
        return home / v[2:]
    if _DB_BASE_ABS_RE.match(v):
        return Path(v)
    return None


def _db_write_fresh(path):
    """库写入新鲜度：db.sqlite 与 -wal 的最新 mtime；-shm 只读连接也会更新，不入仲裁。"""
    fresh = 0.0
    for suffix in ("", "-wal"):
        try:
            fresh = max(fresh, Path(str(path) + suffix).stat().st_mtime)
        except OSError:
            pass
    return fresh


def _adopt_migration_candidate(candidate, home):
    """issue #294 陈旧迁移库仲裁：3.18.0 宿主源码复核写库方（agent 链）恒写 HOME
    默认库、不消费 dataBaseDir，迁移目录库与 HOME 库并存时可能是历史遗留（候选
    「存在」不再等于「真实写入位」）。两库并存按写入新鲜度取舍：候选不落后（>=）
    才采纳；HOME 库未建仍采纳候选（#279 真迁移：那种用户的候选库才是被持续写入
    的一边，或全部数据只在迁移目录）。token_rate.py 内联同款，改动两处同步。"""
    home_db = home / ".zcode" / "cli" / "db" / "db.sqlite"
    if not home_db.exists():
        return True
    return _db_write_fresh(candidate) >= _db_write_fresh(home_db)


def _data_base_dir(env=None, home=None):
    """宿主数据根（dataBaseDir）迁移标记：setting.json 的绝对 dataBaseDir 优先，否则 env
    ZCODE_DATA_BASE_DIR；读不出/非绝对路径返回空串。resolve_db_path 第 3 级与受管 worktree
    根候选（_managed_worktree_roots）共用，改次序三处同步。"""
    env = os.environ if env is None else env
    home = Path.home() if home is None else Path(home)
    try:
        file = home / ".zcode" / "v2" / "setting.json"
        if file.exists():
            raw = json.loads(file.read_text(encoding="utf-8-sig"))
            base = str((raw.get("dataBaseDir") if isinstance(raw, dict) else "") or "").strip()
        else:
            base = ""
    except Exception:
        base = ""   # 损坏按无迁移处理；env 迁移标记不受其连累（与 Node 侧同构）
    if not base or not _DB_BASE_ABS_RE.match(base):
        base = str(env.get("ZCODE_DATA_BASE_DIR") or "").strip()
    return base if base and _DB_BASE_ABS_RE.match(base) else ""


def resolve_db_path(env=None, home=None):
    """本地用量库路径（issue #279 及查漏补缺）：镜像宿主 agent 会话库解析
    （v3.17.1 onboarding/localUsageEvidence.resolveAgentSessionDbPath——写库方是
    agent 进程，其链不消费 dataBaseDir），并兼容 3.17.x 迁移目录两态：
      1) env ZCODE_SESSION_DB_PATH / ZCODE_SESSION_DB（宿主双别名按 env 键序取后）
      2) <home>/.zcode/cli/config.json 的 storage.sessionDbPath（CLI config 恒在
         HOME 不随迁移；缺文件/损坏/相对值忽略继续）
      3) setting.json dataBaseDir（绝对）或 ZCODE_DATA_BASE_DIR，且
         <base>/.zcode/cli/db/db.sqlite 已存在、写入新鲜度不落后 HOME 默认库——
         3.17.x 实测迁移用户库在迁移目录（宿主 copyDataDirectory 不搬 .zcode/cli）；
         但 3.18.0 宿主源码复核写库方恒写 HOME，「存在」不等于「真实写入位」
         （issue #294 陈旧迁移库），两库并存按 db.sqlite/-wal mtime 仲裁（-shm 不算）
      4) 默认 <home>/.zcode/cli/db/db.sqlite
    与宿主的差异：宿主「无法确定」（相对路径/project 级覆盖）按未知跳过证据源，
    本查询链必须落到一个库，故逐级回落；project 级覆盖同宿主属已知限制。
    token_rate.py 的默认路径与本函数同源，改动两处同步。"""
    env = os.environ if env is None else env
    home = Path.home() if home is None else Path(home)
    picked = ""
    for key, value in env.items():
        if key in ("ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB"):
            picked = value or ""   # 宿主双别名按 env 键序取后（含空值，空即弃用该来源）
    candidate = _mirror_agent_db_path(picked, home)
    if candidate:
        return candidate
    try:
        file = home / ".zcode" / "cli" / "config.json"
        if file.exists():
            raw = json.loads(file.read_text(encoding="utf-8-sig"))
            storage = raw.get("storage") if isinstance(raw, dict) else None
            candidate = _mirror_agent_db_path(
                storage.get("sessionDbPath") if isinstance(storage, dict) else None, home)
            if candidate:
                return candidate
    except Exception:
        pass   # 缺文件/损坏忽略（宿主读不出按默认），不拖垮查询链
    base = _data_base_dir(env, home)
    if base:
        candidate = Path(base) / ".zcode" / "cli" / "db" / "db.sqlite"
        if candidate.exists() and _adopt_migration_candidate(candidate, home):
            return candidate
    return home / ".zcode" / "cli" / "db" / "db.sqlite"


DB_PATH = resolve_db_path()
CONFIG_PATH = Path(__file__).parent / "config.json"

try:
    import token_pricing as _pricing
except ImportError:   # 旧运行目录未部署新文件：预估费用整特性降级，快照无 cost/fx 字段
    _pricing = None

try:
    from usage_stats import (
        MIN_GEN_MS as _TPS_MIN_GEN_MS,
        MAX_GEN_MS as _TPS_MAX_GEN_MS,
        FirstTokenCoverRules as _FirstTokenCoverRules,
        hides_reasoning as _shared_hides_reasoning,
        query_first_token_covers as _query_first_token_covers,
        query_first_token_cover_rules as _query_first_token_cover_rules,
        row_gen_ms as _shared_row_gen_ms,
    )
except ImportError:   # 远端单文件直跑等无 usage_stats.py 场景：本模块内联兜底
    _TPS_MIN_GEN_MS = 200
    _TPS_MAX_GEN_MS = 3_600_000
    _FirstTokenCoverRules = None
    _shared_hides_reasoning = None
    _query_first_token_covers = None
    _query_first_token_cover_rules = None
    _shared_row_gen_ms = None

try:
    from usage_stats import is_busy_error as _shared_is_busy_error
except ImportError:   # 同上：远端单文件直跑等无 usage_stats.py 的场景走内联兜底
    _shared_is_busy_error = None


# 读库忙锁的静默重试（2026-12-23）：WAL 库上读连接撞到 "database is locked"，几乎都是宿主提交 /
# 检查点 / 恢复的瞬时占用。此前各入口第一次撞锁就把 SQLite 原话报出去（状态条徽标、明细弹窗、
# MCP 工具回文——MCP 还会给它附上「库结构变了」的误导提示）。现在先短退避重试，仍忙才按各入口
# 既有口径报不可用，对外文案不再带原话。只重试忙锁：其余异常原样立即抛出。
_BUSY_RETRY_ATTEMPTS = 3
_BUSY_RETRY_BASE_S = 0.15
# 忙锁报文（与 usage_stats._BUSY_MESSAGE_RE 同款，改动两处同步）：只认完整说法，不用裸子串
_BUSY_MESSAGE_RE = re.compile(
    r"\b(?:database|table|schema)\s+(?:is\s+)?(?:locked|busy)\b|\bSQLITE_(?:BUSY|LOCKED)\b", re.IGNORECASE)


def _is_busy_error(exc):
    """有共享实现就委派；没有 usage_stats.py 时内联同款：先认 sqlite_errorcode（SQLITE_BUSY 5 /
    SQLITE_LOCKED 6 及扩展码），没有错误码再按报文匹配。"""
    if _shared_is_busy_error is not None:
        return _shared_is_busy_error(exc)
    code = getattr(exc, "sqlite_errorcode", None)
    if isinstance(code, int) and not isinstance(code, bool):
        return (code & 0xFF) in (5, 6)
    return bool(_BUSY_MESSAGE_RE.search(str(exc if exc is not None else "")))


def retry_on_busy(fn, attempts=_BUSY_RETRY_ATTEMPTS, base=_BUSY_RETRY_BASE_S):
    """调 fn()；抛出忙锁（sqlite3.OperationalError，由 _is_busy_error 判定：先认错误码、再按完整报文）时按 base·2^n 短退避重试，
    共至多 attempts 次（缺省 0.15s + 0.3s）。仍忙则把最后一次的异常原样抛给调用方；
    非忙锁异常不重试、立即抛出。fn 每次应自备连接（上一次的连接在锁上失败后不可复用）。"""
    for attempt in range(attempts):
        try:
            return fn()
        except sqlite3.OperationalError as exc:
            if attempt == attempts - 1 or not _is_busy_error(exc):
                raise
            time.sleep(base * (2 ** attempt))


def busy_notice():
    """读库忙锁的用户可读文案（不出 SQLite 原话）；调用方按场景补「自动重试 / 稍后再试」。"""
    return L("用量库正忙（宿主正在写入）", "The usage database is busy (the host is writing)")


def load_config():
    cfg = {"context_window": 128000, "poll_ms": 2000}
    if CONFIG_PATH.exists():
        try:
            cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
        except Exception:
            pass
    return cfg


# ---------- 宿主适配（host）：ZCode / WorkBuddy ----------
# 本项目原生面向 ZCode：用量是 ~/.zcode/cli/db/db.sqlite 里 model_usage 的逐请求行
# （input/output/思考/缓存/耗时齐备，可算速度、工具调用与预估费用）。
# WorkBuddy 是另一套宿主：用量落在 ~/.workbuddy/workbuddy.db 的 session_usage 会话级表，
# 只有「当前上下文已用 token + 每请求 credit 累计」，**没有**逐请求 token 分项与耗时。
# 因此两个宿主的指标集合不同：由 HOST_CAPS 声明，快照/报表按能力降级，
# 不把「取不到的 0」当真实值展示（速度、工具、费用在 workbuddy 上标为不可用）。
HOST_ZCODE, HOST_WORKBUDDY = "zcode", "workbuddy"
HOSTS = (HOST_ZCODE, HOST_WORKBUDDY)
_HOST_ALIASES = {"zcode": HOST_ZCODE, "z-code": HOST_ZCODE, "workbuddy": HOST_WORKBUDDY,
                 "work-buddy": HOST_WORKBUDDY, "wb": HOST_WORKBUDDY}
_HOST_LABELS = {HOST_ZCODE: "ZCode", HOST_WORKBUDDY: "WorkBuddy"}
HOST_CAPS = {
    HOST_ZCODE: {"tokens": True, "tps": True, "tools": True, "cost": True,
                 "context": True, "credits": False, "transcript": True},
    # WorkBuddy 的逐请求用量在会话正文里（providerData.rawUsage），因此 token/速度/工具
    # 都可得；费用靠 token_pricing 的牌价，未收录的模型按「不可得」处理（见 host_caps
    # 的运行时回退与 wb_usage.model_cost）。
    HOST_WORKBUDDY: {"tokens": True, "tps": True, "tools": True, "cost": True,
                     "context": True, "credits": True, "transcript": True},
}
_HOST_OVERRIDE = None   # 进程内最高优先（CLI --host；MCP 的 host 参数按次走 connect，不经这里）


def normalize_host(value):
    """宿主名归一（大小写/别名）；空值返回 None，未知值也返回 None（调用方给提示）。"""
    key = str(value or "").strip().lower()
    return _HOST_ALIASES.get(key) if key else None


def set_host(value):
    """进程内覆盖当前宿主（CLI --host、MCP 参数）；None/"" 清除覆盖。"""
    global _HOST_OVERRIDE
    host = normalize_host(value)
    if str(value or "").strip() and host is None:
        raise ValueError(f"unknown host: {value!r} (expected one of {', '.join(HOSTS)})")
    _HOST_OVERRIDE = host


def _sub_cfg(cfg, name):
    """config.<name> 下的对象；缺省/损坏一律当空 dict（不因坏配置整个查询失败）。"""
    sub = cfg.get(name) if isinstance(cfg, dict) else None
    return sub if isinstance(sub, dict) else {}


def host_config():
    """宿主相关配置（只取 host / hosts 两键）：脚本目录 config.json → 标准数据目录
    config.json，后者只补前者缺的键（与 _load_lang 同款两跳——标准安装的 config 在
    运行目录，不在插件目录）。不改 load_config() 的既有语义：context_window / poll_ms
    仍只读脚本目录，避免顺带改变老行为。"""
    merged = {}
    for base in (CONFIG_PATH, Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "config.json"):
        try:
            data = json.loads(Path(base).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        if isinstance(data.get("host"), str):     # 先到者优先，后面只补缺
            merged.setdefault("host", data["host"])
        for key in ("hosts", "agents"):     # 同款逐键合并：先到者优先，后者只补缺
            sub = data.get(key)
            if isinstance(sub, dict):
                acc = merged.setdefault(key, {})
                for name, entry in sub.items():
                    if isinstance(entry, dict) and name not in acc:
                        acc[name] = entry
    return merged


def _effective_host_cfg(cfg=None):
    """生效的宿主配置 = 文件两跳结果，再叠调用方显式传入的 cfg（MCP/快照自己的 cfg 优先）。"""
    eff = host_config()
    if isinstance(cfg, dict):
        if isinstance(cfg.get("host"), str) and cfg["host"].strip():
            eff["host"] = cfg["host"]
        for key in ("hosts", "agents"):
            sub = cfg.get(key)
            if isinstance(sub, dict):
                acc = dict(eff.get(key) or {})
                acc.update({k: v for k, v in sub.items() if isinstance(v, dict)})
                eff[key] = acc
    return eff


def workbuddy_db_path(cfg=None):
    """WorkBuddy 用量库：环境变量 ZUSAGE_WORKBUDDY_DB > config.hosts.workbuddy.db_path > 默认。
    允许带 ~ 与 %VAR%（Windows）/ $VAR（POSIX）展开，方便多机共用同一份配置。"""
    raw = os.environ.get("ZUSAGE_WORKBUDDY_DB") or _sub_cfg(
        _sub_cfg(_effective_host_cfg(cfg), "hosts"), "workbuddy").get("db_path")
    if isinstance(raw, str) and raw.strip():
        return Path(os.path.expandvars(raw.strip())).expanduser()
    return Path.home() / ".workbuddy" / "workbuddy.db"


def zcode_db_path(cfg=None):
    """ZCode 用量库：config.hosts.zcode.db_path（可选，覆盖默认）> 模块级 DB_PATH。
    默认路径仍走 DB_PATH 这个可被测试/调用方替换的模块量（既有约定，不改成不可变常量）。"""
    raw = _sub_cfg(_sub_cfg(_effective_host_cfg(cfg), "hosts"), "zcode").get("db_path")
    if isinstance(raw, str) and raw.strip():
        return Path(os.path.expandvars(raw.strip())).expanduser()
    return Path(DB_PATH)


def host_db_path(host=None, cfg=None):
    host = normalize_host(host) or resolve_host(cfg=cfg)
    return workbuddy_db_path(cfg) if host == HOST_WORKBUDDY else zcode_db_path(cfg)


def resolve_host(override=None, cfg=None, follow_agent=None):
    """宿主判定优先级：显式 override > 环境变量 ZUSAGE_HOST > config.host > 默认 zcode。

    "auto" 是可选的自动探测（ZCode 库存在即选 zcode，否则 ZCode 库缺失且 WorkBuddy 库
    存在时选 workbuddy）。**默认不用 auto**：装了 WorkBuddy 的机器上原 ZCode 行为必须
    一字不变，想按机器自动选宿主的用户显式写 "host": "auto"。
    follow_agent（RaxBox Foundation P03 显式路由参数）：None/True=既有语义（无显式配置时
    按客户端构建跟随）；False=跳过 agent 跟随分支（WorkBuddy 构建里的新代码想显式读
    ZCode 库时用，不必改 env/config）。显式配置（override/env/config）的优先级不受影响；
    config.host="auto" 属显式配置，False 下仍会按库存在性探测（要硬保证读 ZCode，
    传 override 或确保 config 非 auto）。"""
    host = normalize_host(override) or normalize_host(_HOST_OVERRIDE)
    if host:
        return host
    host = normalize_host(os.environ.get("ZUSAGE_HOST"))
    if host:
        return host
    eff = _effective_host_cfg(cfg)
    choice = normalize_host(eff.get("host"))
    if choice:
        return choice
    # 没有任何显式配置时跟随客户端：WorkBuddy 构建默认读 WorkBuddy 库
    # （ZCode 构建里 detect_agent 恒为 zcode，行为与以前完全一致）。
    if follow_agent is not False and detect_agent() == AGENT_WORKBUDDY:
        return HOST_WORKBUDDY
    if str(eff.get("host") or "").strip().lower() == "auto":
        if zcode_db_path(cfg).exists():
            return HOST_ZCODE
        if workbuddy_db_path(cfg).exists():
            return HOST_WORKBUDDY
    return HOST_ZCODE


def host_source(override=None, cfg=None, follow_agent=None):
    """当前宿主的判定来源（host 子命令/诊断用）：cli | env | config | agent | auto | default。
    follow_agent 语义与 resolve_host 一致（False 跳过 agent 分支，诊断显式路由）。"""
    if normalize_host(override) or normalize_host(_HOST_OVERRIDE):
        return "cli"
    if normalize_host(os.environ.get("ZUSAGE_HOST")):
        return "env"
    eff = _effective_host_cfg(cfg)
    if normalize_host(eff.get("host")):
        return "config"
    if follow_agent is not False and detect_agent() == AGENT_WORKBUDDY:
        return "agent"
    if str(eff.get("host") or "").strip().lower() == "auto":
        return "auto"
    return "default"


def host_label(host=None):
    return _HOST_LABELS.get(normalize_host(host) or resolve_host(), HOST_ZCODE)


def host_caps(host=None):
    """宿主能力表。WorkBuddy 的逐请求指标依赖会话正文解析、费用还依赖价表，
    两者都是可选文件（精简部署/旧包里可能没有）——按运行时实际可用性回退，
    不承诺拿不到的指标。ZCode 侧全静态，与以前一致。"""
    key = normalize_host(host) or resolve_host()
    caps = dict(HOST_CAPS.get(key, HOST_CAPS[HOST_ZCODE]))
    if key == HOST_WORKBUDDY:
        if _wb_usage is None:
            caps.update(tokens=False, tps=False, tools=False, transcript=False)
        if _wb_usage is None or getattr(_wb_usage, "_pricing", None) is None:
            caps["cost"] = False
    return caps


def host_of(con):
    """连接所属宿主（连接由 connect() 打标记；外部自建连接按当前判定回退）。"""
    return getattr(con, "zusage_host", None) or resolve_host()


class _HostConn(sqlite3.Connection):
    """带宿主标记的连接：render_*/snapshot 按连接分派，不按全局猜测——
    serve 常驻进程复用同一连接跨请求，标记跟着连接走才不会张冠李戴。"""
    zusage_host = HOST_ZCODE


def _ro_db_uri(path):
    r"""SQLite 只读连接 URI：Path.as_uri() 带百分号编码再接 mode=ro，全部只读入口共用
    （主链 _open_ro、usage-detail _ud_open、tool-usage _tool_usage_open、pet-events
    _pet_events_open_ro；token_rate.py 单文件部署内联同款）。手拼 "file:" + as_posix() 时
    路径里的 # 截断 URI 并丢掉只读模式（打开或新建另一个库，主链靠回退普通连接才看似正常，
    还在父目录留下 0 字节文件），% 后跟两位十六进制被当成转义。相对路径先取绝对路径；
    两者都表达不出 file URI 时抛 OSError / ValueError，由调用方并入「打不开」的既有错误映射。
    已知不支持的两种形态（手拼时同样打不开，不是回归）：UNC 路径（\\server\share\…）经
    as_uri() 得到带主机名的 URI，SQLite 默认编译拒收其 authority 段；\\?\ 长路径前缀被
    百分号编码进 URI。两者都落在上述映射里；本机库路径不经过这两种形态。"""
    p = Path(path)
    try:
        return p.resolve().as_uri() + "?mode=ro"
    except (OSError, RuntimeError, ValueError):
        return p.absolute().as_uri() + "?mode=ro"


def _open_ro(path, probe):
    """只读连接优先；WAL shm 不可用时退回普通连接（全程只 SELECT）。
    fallback 前先确认文件存在：sqlite3.connect 对不存在的路径会新建空库，
    可能与尚未初始化的宿主产生交互（v32 审查修复）。"""
    path = Path(path)
    try:
        con = sqlite3.connect(_ro_db_uri(path), uri=True, timeout=3,
                              factory=_HostConn)
        try:
            con.execute(probe).fetchone()
        except BaseException:
            # 探测失败就显式关掉这条连接再抛/再换：连接对象与语句缓存互相引用、只能等循环 GC 回收，
            # Windows 下这段时间库文件保持占用（WinError 32），调用方的临时目录清理会炸。
            con.close()
            raise
    except (sqlite3.OperationalError, OSError, ValueError):
        if not path.exists():
            raise
        con = sqlite3.connect(str(path), timeout=3, factory=_HostConn)
    con.row_factory = sqlite3.Row
    return con


def connect(host=None):
    """按宿主打开只读连接；连接上带 zusage_host 标记供上层分派。
    读取分派委托 adapter 注册表（RaxBox Foundation S02）：
    resolve_host 的优先级/别名/auto 语义不动，选中宿主后由注册表里的 reader 工厂打开
    连接（内置工厂体 = 旧实现的两行原样）。注册表缺内置条目（只能由测试变异造成）
    fail-closed 抛 RuntimeError，绝不回退 if/else——分派权在注册表，不在分支。"""
    target = resolve_host(host)
    # 忙锁短退避重试（见 retry_on_busy）：打开阶段的瞬时占用不外抛；非忙锁错误照旧立即抛出
    con = retry_on_busy(lambda: _adapter_open(target))
    if con is None:
        raise RuntimeError(
            f"adapter not registered: {target!r} (expected one of {', '.join(HOSTS)})")
    con.zusage_host = target
    return con


# ---------- S02：adapter 注册表（reader 工厂单一事实绑定） ----------
# reader 工厂 = 旧 connect() 内部两行原样搬入：探测 SQL、_open_ro fallback、timeout
# 逐字节不变；路径事实仍归 zcode_db_path / workbuddy_db_path 单一来源，注册表只绑定
# reader，不复制事实。生产代码从不调用 registry_register——它只服务测试注入与后续
# 阶段的显式扩展点；内置条目不可被覆盖。

def _zcode_reader():
    return _open_ro(zcode_db_path(), "select 1 from model_usage limit 1")


def _workbuddy_reader():
    return _open_ro(workbuddy_db_path(), "select 1 from session_usage limit 1")


def _zcode_reader_strict():
    return _open_ro_strict(zcode_db_path(), "select 1 from model_usage limit 1")


def _workbuddy_reader_strict():
    return _open_ro_strict(workbuddy_db_path(), "select 1 from session_usage limit 1")


_BUILTIN_ADAPTERS = {
    HOST_ZCODE: {"reader": _zcode_reader, "strict_reader": _zcode_reader_strict},
    HOST_WORKBUDDY: {"reader": _workbuddy_reader, "strict_reader": _workbuddy_reader_strict},
}
_ADAPTERS = {host: dict(entry) for host, entry in _BUILTIN_ADAPTERS.items()}


def _adapter_open(host_id):
    """唯一分派函数：注册表查条目并调用 reader 工厂；未注册返回 None
    （调用方决定 fallback 或 fail-closed——connect/open_registered 各按自身契约处理）。"""
    entry = _ADAPTERS.get(host_id)
    if entry is None:
        return None
    return entry["reader"]()


# ---------- 宿主客户端（agent）与启动策略 ----------
# host（读哪个库）与 agent（在哪个客户端里跑、用哪种展示）是两件事：
# 同一份代码被两个客户端安装，但浮层形态不同——ZCode 走原来的 asar 注入，
# WorkBuddy 没有 asar 注入链，改走 CDP（客户端自带 --remote-debugging-port）。
# 启动策略集中在这里，调用方（MCP/hook）只问「这个 agent 该干什么」。
AGENT_ZCODE, AGENT_WORKBUDDY, AGENT_CLI = "zcode", "workbuddy", "cli"
AGENTS = (AGENT_ZCODE, AGENT_WORKBUDDY)
AGENT_STRATEGY = {
    AGENT_ZCODE: {"overlay": "asar", "mcp": True, "commands": True,
                  "rate_line": True, "updater": True},
    AGENT_WORKBUDDY: {"overlay": "cdp", "mcp": True, "commands": True,
                      "rate_line": False, "updater": False},
    AGENT_CLI: {"overlay": None, "mcp": True, "commands": True,
                "rate_line": False, "updater": False},
}
_OVERLAY_MODES = ("asar", "cdp", "off")


def detect_agent(env=None):
    """当前客户端。判定顺序（前者优先，全部可解释）：
    1. ZUSAGE_AGENT 显式指定（调试/测试）；
    2. 插件根环境变量：CODEBUDDY_PLUGIN_ROOT → WorkBuddy，ZCODE_PLUGIN_ROOT → ZCode；
    3. 插件目录里的 manifest 目录：.codebuddy-plugin → WorkBuddy，
       .zcode-plugin/.claude-plugin → ZCode；
    4. 默认 zcode——老安装（独立安装器 + 运行目录）没有 plugin 根变量，必须保持不变。

    刻意不看 CLIENT_INFO_PLATFORM 这类客户端指纹：它会被子进程继承，
    在 WorkBuddy 的终端里跑 ZCode 那份代码时会造成误判。"""
    env = env if env is not None else os.environ
    explicit = _agent_key(env.get("ZUSAGE_AGENT"))
    if explicit:
        return explicit
    if str(env.get("CODEBUDDY_PLUGIN_ROOT") or "").strip():
        return AGENT_WORKBUDDY
    if str(env.get("ZCODE_PLUGIN_ROOT") or "").strip():
        return AGENT_ZCODE
    here = Path(__file__).parent
    if (here / ".codebuddy-plugin").is_dir():
        return AGENT_WORKBUDDY
    if (here / ".zcode-plugin").is_dir() or (here / ".claude-plugin").is_dir():
        return AGENT_ZCODE
    return AGENT_ZCODE


def _agent_key(value):
    """agent 名归一：zcode/workbuddy 走别名表，cli/terminal 单列（不在 host 别名里）。"""
    key = str(value or "").strip().lower()
    if key in ("cli", "terminal", "none", "headless"):
        return AGENT_CLI
    return normalize_host(key)


def agent_strategy(agent=None):
    """该客户端的启动策略（副本，调用方可改）：overlay=asar|cdp|None、mcp、commands、
    rate_line（逐问速率行只有 ZCode 有渲染桥）、updater（插件更新器只有 ZCode 插件链有）。"""
    key = _agent_key(agent) or detect_agent()
    return dict(AGENT_STRATEGY.get(key, AGENT_STRATEGY[AGENT_CLI]))


def overlay_mode(agent=None, cfg=None):
    """生效的浮层模式：config.agents.<agent>.overlay（true/false/asar/cdp/off）覆盖策略表。
    false/off → None（不启动）；true → 策略表默认值。"""
    key = _agent_key(agent) or detect_agent()
    raw = _sub_cfg(_sub_cfg(_effective_host_cfg(cfg), "agents"), key).get("overlay")
    default = AGENT_STRATEGY.get(key, AGENT_STRATEGY[AGENT_CLI])["overlay"]
    if isinstance(raw, bool):
        return default if raw else None
    if isinstance(raw, str):
        value = raw.strip().lower()
        if value in ("off", "none", "no", "false", "0"):
            return None
        if value in ("asar", "cdp"):
            return value
        if value in ("on", "auto", "true", "1"):
            return default
    return default


def node_candidates():
    """node 可执行候选：PATH 优先，其次 WorkBuddy 自带（版本目录降序）。
    浮层注入器只在 WorkBuddy 用，自带 node 一定存在且带全局 WebSocket（22+）。"""
    found, seen = [], set()

    def add(path):
        key = os.path.normcase(os.path.abspath(str(path)))
        if key not in seen and os.path.isfile(str(path)):
            seen.add(key)
            found.append(str(path))

    add(shutil.which("node") or "")
    home = Path(os.environ.get("WORKBUDDY_HOME") or (Path.home() / ".workbuddy"))
    versions = home / "binaries" / "node" / "versions"
    if versions.is_dir():
        for d in sorted(versions.iterdir(), reverse=True):
            add(d / ("node.exe" if os.name == "nt" else "bin/node"))
    return found


def overlay_entrypoint():
    """CDP 浮层注入器路径（与 usage_mcp.py 同目录；ZCode 构建里不存在）。"""
    return Path(__file__).parent / "wb-overlay.cjs"


# ---------- RaxBox Foundation P03：host registry（进程内显式注册表）----------
# specs/raxbox-foundation.md §3 / ADR-0002：把上面的宿主/agent 事实收敛为一份可内省的注册表。
# 所有字段从既有常量与函数派生（无第二事实源）；既有入口（resolve_host/host_caps/
# normalize_host/…）不改写为委托，行为与优先级逐字保持。新代码用 registry_* 做显式路由
# 与能力域查询；未知宿主 fail-closed（registry_host 返回 None，绝不回退 zcode）。
# 能力域两分：data=读哪个库的哪些指标（host 维度）；presentation/action=在哪个客户端
# 跑什么（agent 维度，来自 AGENT_STRATEGY 投影）。

REGISTRY_CAPABILITY_DOMAINS = ("data", "presentation", "action")


def _registry_agent_domains(agent):
    """agent 维度能力域投影（只读既有策略表，不引入新事实）。"""
    strategy = agent_strategy(agent)
    return {
        "data": [name for name, on in (("mcp", strategy.get("mcp")),
                                       ("rate_line", strategy.get("rate_line"))) if on],
        "presentation": ["overlay"] if strategy.get("overlay") else [],
        "action": [name for name, on in (("commands", strategy.get("commands")),
                                         ("updater", strategy.get("updater"))) if on],
    }


def registry_host(value):
    """宿主名/别名 → 注册表条目；未知值 fail-closed 返回 None（绝不回退 zcode）。"""
    key = normalize_host(value)
    if key is None:
        return None
    return {
        "host": key,
        "label": _HOST_LABELS.get(key, key),
        "caps": host_caps(key),
    }


def registry_agents():
    """已注册 agent 及其能力域（稳定顺序；cli 不在 AGENTS 元组、在策略表里）。"""
    out = []
    for agent in AGENTS + (AGENT_CLI,):
        out.append({
            "agent": agent,
            "strategy": agent_strategy(agent),
            "domains": _registry_agent_domains(agent),
        })
    return out


def registry_aliases():
    """别名 → 宿主映射（只读副本）。"""
    return dict(_HOST_ALIASES)


def registry_describe():
    """注册表全量快照（诊断与契约测试用；除 host_caps 的 WB 运行时回退外无副作用）。"""
    return {
        "capability_domains": REGISTRY_CAPABILITY_DOMAINS,
        "hosts": [registry_host(host) for host in HOSTS],
        "agents": registry_agents(),
        "aliases": registry_aliases(),
    }


# ---------- S02：reader 注册缝与严格新入口 ----------
# registry_host()/registry_describe() 的形状被 Phase I 棘轮与模板逐键契约
# 钉死（tests/test_host_registry.py test_registry_shape_stable），reader 绑定的内省
# 走下面的新函数，不动旧形状。registry_register 生产链路从不调用（内置两宿主在模块
# 加载时已播种）；open_registered 是新代码的严格入口——精确 id、无别名/env/默认回退。

def registry_register(host_id, reader):
    """注册缝（测试注入/显式扩展）：host_id 必须 str 且去首尾空白后非空、reader 可调用、
    不得与已注册 id（含内置两宿主）重复，违规一律 ValueError fail-closed。返回归一后的 id。"""
    if not isinstance(host_id, str):
        raise ValueError("registry_register: host id must be a string")
    key = host_id.strip()
    if not key:
        raise ValueError("registry_register: host id must be a non-empty string")
    if not callable(reader):
        raise ValueError("registry_register: reader must be callable")
    if key in _ADAPTERS:
        raise ValueError(f"registry_register: duplicate host id {key!r}")
    _ADAPTERS[key] = {"reader": reader}
    return key


def open_registered(host_id):
    """严格新入口（S02）：按精确 id 走注册表分派——不做别名归一、不读 env/config/
    _HOST_OVERRIDE、不回退默认宿主；仅做与 registry_register 同款的去首尾空白对称归一
    （非别名解析）；未注册/空 id 一律 ValueError fail-closed。连接同样
    打 zusage_host = 精确 id 标记（新宿主标记自身 id，host_of 原样返回）。"""
    key = str(host_id or "").strip()
    if not key:
        raise ValueError(
            f"open_registered: host id required (registered: {', '.join(sorted(_ADAPTERS))})")
    con = _adapter_open(key)
    if con is None:
        raise ValueError(
            f"unknown host: {key!r} (registered: {', '.join(sorted(_ADAPTERS))})")
    con.zusage_host = key
    return con


def registry_adapters():
    """reader 注册表内省（S02）：全部已注册条目（内置 + 测试注入），稳定排序。
    纯函数：不触文件系统、不探库、不做宿主判定。"""
    return [{"host_id": host, "builtin": host in _BUILTIN_ADAPTERS}
            for host in sorted(_ADAPTERS)]


# ---------- S03：HostContext、五态能力与严格只读查询 ----------
# specs/raxbox-foundation.md §3.2：显式 HostContext（不可变、opaque 隔离键）+ 五态
# capability gate + strict ro（query_only、无 fallback）+ usage-v1 严格查询。
# 全部派生自既有事实（注册表/host_caps/detect_agent）；legacy 出口零改动。

CAPABILITY_STATES = ("supported", "partial", "experimental", "unsupported", "unknown")
# 可开门的能力态（S04 消费 CAPABILITY_STATES 派生，避免与 gate 白名单两套字面量漂移）
_OPENABLE_CAPABILITY_STATES = frozenset(
    CAPABILITY_STATES[:CAPABILITY_STATES.index("unsupported")])
_CONTEXT_GENERATION = itertools.count(1)
_CONTEXT_MACHINE_SALT = "zusage-context-machine-v1"


def _context_machine_id():
    """不透明机器 token：sha256(hostname + 固定盐)[:16]。同机可复现、跨机不同；
    绝不落主机名/硬件序列号/路径明文（§3.2 契约）。"""
    raw = (socket.gethostname() or "localhost") + "|" + _CONTEXT_MACHINE_SALT
    return hashlib.sha256(raw.encode("utf-8", "replace")).hexdigest()[:16]


class HostContext:
    """显式查询上下文（S03）：不可变、opaque 隔离键。data_host（读哪个库）与
    agent（在哪个客户端跑）分离；host_instance_id 进程内唯一（不承诺跨重启）；
    profile 未知 → scope_limited=True（不发明跨账号身份）；generation 是进程内
    运行代际计数，区别于持久实例。只由受控入口（default_context/显式构造）创建，
    不接受任意 client path。"""
    __slots__ = ("data_host_id", "agent_id", "machine_id", "host_instance_id",
                 "profile_id", "scope_limited", "generation")

    def __init__(self, data_host_id, agent_id="cli", machine_id=None,
                 host_instance_id=None, profile_id=None):
        host = str(data_host_id or "").strip()
        if not host or host not in _ADAPTERS:
            raise ValueError(
                f"HostContext: unregistered data_host_id {data_host_id!r} "
                f"(registered: {', '.join(sorted(_ADAPTERS))})")
        agent = str(agent_id or "cli").strip() or "cli"
        if len(agent) > 128:
            raise ValueError("HostContext: agent_id must be at most 128 chars")
        profile = profile_id.strip() if isinstance(profile_id, str) else None
        if profile is not None and not 0 < len(profile) <= 128:
            raise ValueError("HostContext: profile_id must be 1..128 chars")
        for name, value in (("machine_id", machine_id),
                            ("host_instance_id", host_instance_id)):
            if value is not None and (not isinstance(value, str)
                                      or not 0 < len(value) <= 128):
                raise ValueError(f"HostContext: {name} must be 1..128 chars")
        set_ = object.__setattr__
        set_(self, "data_host_id", host)
        set_(self, "agent_id", agent)
        set_(self, "machine_id", machine_id or _context_machine_id())
        set_(self, "host_instance_id",
             host_instance_id or ("inst-" + os.urandom(8).hex()))
        set_(self, "profile_id", profile)
        set_(self, "scope_limited", profile is None)
        set_(self, "generation", next(_CONTEXT_GENERATION))

    def __setattr__(self, name, value):
        raise AttributeError("HostContext is immutable")

    def __delattr__(self, name):
        raise AttributeError("HostContext is immutable")

    def __repr__(self):
        return (f"HostContext(host={self.data_host_id}, agent={self.agent_id}, "
                f"instance={self.host_instance_id}, "
                f"profile={self.profile_id or '<scope-limited>'}, "
                f"gen={self.generation})")


def default_context(host_id=None):
    """可信本地入口工厂（S03）：host_id 显式给定时按精确 id（注册表校验），缺省走
    resolve_host（既有优先级，不写 _HOST_OVERRIDE）；agent 按 detect_agent。"""
    if host_id is None or str(host_id).strip() == "":
        host_id = resolve_host()
    return HostContext(data_host_id=str(host_id).strip(),
                       agent_id=_agent_key(detect_agent()))


def adapter_capabilities(host_id):
    """五态能力派生（S03 C04）：supported/partial/experimental/unsupported/unknown。
    单一事实源 = S02 注册表 + host_caps 既有降级语义（WB 缺 _wb_usage/_pricing 即
    partial，与 host_caps 同因同判）；experimental 预留给 S08。纯派生函数：不触库、
    不探文件、不做宿主判定（H06 口径）；health/permission 独立字段不假报。"""
    key = str(host_id or "").strip()
    observed = int(time.time() * 1000)
    if not key or key not in _ADAPTERS:
        return {"host_id": key or None, "data_read": "unknown",
                "reason": "not registered in adapter registry",
                "observed_at_ms": observed, "health": "unknown",
                "permission": "unknown"}
    if key == HOST_WORKBUDDY:
        missing = []
        if _wb_usage is None:
            missing.append("transcript parser (wb_usage)")
        if getattr(_wb_usage, "_pricing", None) is None:
            missing.append("pricing (token_pricing)")
        if missing:
            return {"host_id": key, "data_read": "partial",
                    "reason": "optional companion absent: " + ", ".join(missing),
                    "observed_at_ms": observed, "health": "ok",
                    "permission": "granted"}
    return {"host_id": key, "data_read": "supported",
            "reason": "registered reader available", "observed_at_ms": observed,
            "health": "ok", "permission": "granted"}


# 严格只读「打开」阶段的忙锁预算（毫秒；None＝没有调用方指定）。perf 查询族在打开会话前把它设成
# _PERF_BUSY_TIMEOUT_MS：打开阶段的探测查询同样要吃忙锁，预算只在会话打开之后才下发的话，忙库下每次
# 尝试都会先在探测上等满连接超时（实测约 4.7 秒一次），调短的预算对忙锁形同虚设。
# 打开阶段仍封顶在既有的 3 秒：缺省预算 5 秒时生产行为不变，只有调短的预算（测试 / 以后调参）前移生效。
_STRICT_OPEN_TIMEOUT_CAP_MS = 3000
_STRICT_OPEN_BUSY_MS = contextvars.ContextVar("zusage_strict_open_busy_ms", default=None)


def _open_ro_strict(path, probe):
    """严格只读连接（S03 C02）：mode=ro + PRAGMA query_only=ON + 打开前存在性预检；
    绝无普通连接 fallback（legacy _open_ro 的 WAL shm 降级不适用于新路径）；
    失败按因分类抛：不存在 → FileNotFoundError、锁/损坏 → sqlite3.Error 原样。"""
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"database not found: {path.name}")
    budget = _STRICT_OPEN_BUSY_MS.get()
    open_ms = _STRICT_OPEN_TIMEOUT_CAP_MS if budget is None else min(max(budget, 0), _STRICT_OPEN_TIMEOUT_CAP_MS)
    con = sqlite3.connect(_ro_db_uri(path), uri=True,
                          timeout=3 if budget is None else open_ms / 1000.0, factory=_HostConn)
    try:
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA query_only = ON")
        con.execute(probe).fetchone()
    except BaseException:
        # connect 成功后的任何一步失败都显式关连接再抛：连接对象与语句缓存互相引用，
        # Windows 下库文件会保持占用（legacy _open_ro 同款纪律）。
        con.close()
        raise
    return con


def _sql_statement_end(text):
    """单条 SQL 的结束符位置：字符串字面量（'…' "…" `…` […]）与注释之外的第一处
    分号；没有则 -1。结束符之后还出现非空白内容即多条语句，抛 ValueError；字符串与
    块注释未闭合同样抛 ValueError（SQLite 会把未闭合的注释宽容到串尾，这里不依赖
    那份宽容）。分号可以出现在引号里，所以不能直接 find/rfind：旧实现取最后一处，
    「select 1; drop table t;」会被截成两条语句交给驱动，只靠 Python sqlite3 的
    单语句限制兜底；而「select ';' as a」反而被误拒。"""
    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        if ch in "'\"`":
            i += 1
            while True:   # 成对的同类引号是转义（'' 与 ""），不是结束
                end = text.find(ch, i)
                if end < 0:
                    raise ValueError("read: unterminated quoted token")
                if text[end + 1:end + 2] == ch:
                    i = end + 2
                    continue
                i = end + 1
                break
        elif ch == "[":
            end = text.find("]", i + 1)
            if end < 0:
                raise ValueError("read: unterminated quoted token")
            i = end + 1
        elif ch == "-" and text.startswith("--", i):
            return -1   # 行注释直到串尾：后面没有结束符
        elif ch == "/" and text.startswith("/*", i):
            end = text.find("*/", i + 2)
            if end < 0:
                raise ValueError("read: unterminated block comment")
            i = end + 2
        elif ch == ";":
            if text[i + 1:].strip():
                raise ValueError("read: only a single statement is allowed")
            return i
        else:
            i += 1
    return -1


# 明细类只读打开每轮的忙等上限：首轮沿用既有的 3s，重试两轮各 1s——三轮连同退避共 ≤ 约 5.5s
_BUSY_OPEN_TIMEOUTS = (3, 1, 1)


def _open_ro_probe(path, reason="db_locked", db_reason=None, row_factory=True):
    """明细类查询的只读打开（工具用量 / 宠物事件 / 用量明细共用）：mode=ro + query_only + 探测，
    失败不回落普通连接——普通连接可能触发 WAL 恢复写库，违反「绝不写库」契约。
    忙锁（"database is locked" 等）先短退避静默重试（WAL 库上几乎都是宿主提交 / 检查点 / 恢复的
    瞬时占用），仍忙才按调用方的枚举 reason 报不可用；打不开 / 路径类错误与库级错误
    （损坏等其它 sqlite3.Error）不重试，分别映射 reason 与 db_reason（缺省同 reason）。
    捕获面在此三处统一为 sqlite3.Error：宠物事件与工具用量原先只映射 DatabaseError（InterfaceError
    等会外抛），用量明细原本就映射全部 sqlite3.Error——统一后任何 sqlite 错误都按不可用回报，
    不再向调用方抛。返回 (con, None) 或 (None, reason)。"""
    def attempt(timeout):
        con = None
        try:
            con = sqlite3.connect(_ro_db_uri(path), uri=True, timeout=timeout)
            if row_factory:
                con.row_factory = sqlite3.Row
            con.execute("PRAGMA query_only = ON")
            con.execute("SELECT count(*) FROM sqlite_master").fetchone()   # 锁在此浮出
            return con, None
        except (sqlite3.OperationalError, OSError, ValueError) as exc:
            try:
                if con is not None:
                    con.close()
            except Exception:
                pass
            if isinstance(exc, sqlite3.OperationalError) and _is_busy_error(exc):
                raise   # 忙锁交给下面的短退避重试；其余打不开类错误不重试
            return None, reason
        except sqlite3.Error:
            try:
                if con is not None:
                    con.close()
            except Exception:
                pass
            return None, (db_reason if db_reason is not None else reason)

    for index, timeout in enumerate(_BUSY_OPEN_TIMEOUTS):
        try:
            return attempt(timeout)
        except sqlite3.OperationalError:
            if index == len(_BUSY_OPEN_TIMEOUTS) - 1:
                return None, reason
            time.sleep(_BUSY_RETRY_BASE_S * (2 ** index))
    return None, reason


class ReadSession:
    """context 绑定的严格只读会话（S03）：经 capability gate + strict reader 打开，
    连接统一 query_only（fake 等仅 reader 的适配器同样被钳为只读）；get_usage 半开
    窗口有界查询；close() 幂等。"""
    __slots__ = ("_context", "_con", "_closed")

    def __init__(self, context):
        caps = adapter_capabilities(context.data_host_id)
        # 白名单放行（结构派生自 CAPABILITY_STATES，unsupported 及未知态一律拒绝，
        # fail-closed，不给未来自报 unsupported 的适配器留门）。
        if caps["data_read"] not in _OPENABLE_CAPABILITY_STATES:
            raise ValueError(
                f"open_context: capability gate refused ({caps['reason']})")
        entry = _ADAPTERS[context.data_host_id]
        strict = entry.get("strict_reader") or entry["reader"]
        con = strict()
        try:
            con.execute("PRAGMA query_only = ON")
            # 标记也在守卫内：第三方裸 reader（无 __dict__ 的连接）失败时同样
            # 关连接再抛，不泄漏（S04 审查遗留收口）。
            con.zusage_host = context.data_host_id
        except BaseException:
            con.close()
            raise
        set_ = object.__setattr__
        set_(self, "_context", context)
        set_(self, "_con", con)
        set_(self, "_closed", False)

    @property
    def context(self):
        return self._context

    def get_usage(self, query=None):
        """严格 scoped 查询：半开 [since_ms, until_ms) + 有界 limit（默认 200、
        上限 1000）。行集按宿主同构投影（zcode=model_usage、wb=session_usage），
        coverage 如实标注是否截断。已关闭的会话拒绝查询。"""
        if self._closed:
            raise ValueError("ReadSession is closed")
        query = dict(query or {})
        since = query.get("since_ms")
        until = query.get("until_ms")
        limit = query.get("limit", 200)
        for name, value in (("since_ms", since), ("until_ms", until),
                            ("limit", limit)):
            if value is not None and (not isinstance(value, int)
                                      or isinstance(value, bool) or value < 0):
                raise ValueError(f"query.{name} must be a non-negative int")
            # SQLite INTEGER 上限 2**63-1：越界会 OverflowError 裸穿（绕开 JSON 错误
            # 契约），在边界处转 ValueError fail-closed（R1 审查修复）。
            if value is not None and value > (1 << 63) - 1:
                raise ValueError(f"query.{name} exceeds SQLite INTEGER range")
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("query.limit must be 1..1000")
        if since is not None and until is not None and since >= until:
            raise ValueError("query window must satisfy since_ms < until_ms")
        if self._context.data_host_id == HOST_WORKBUDDY:
            sql = ("select session_id, used, size, updated_at from session_usage"
                   " where updated_at >= ? and updated_at < ? order by updated_at,"
                   " session_id limit ?")
            args = (since or 0, until if until is not None else 1 << 62, limit)
        else:
            sql = ("select id, session_id, turn_id, query_source, provider_id,"
                   " model_id, status, started_at, first_token_at, completed_at,"
                   " duration_ms, time_to_first_token_ms, input_tokens,"
                   " output_tokens, reasoning_tokens, cache_read_input_tokens,"
                   " cache_creation_input_tokens, computed_total_tokens,"
                   " tool_call_count, retry_count, context_exceeded"
                   " from model_usage where completed_at >= ? and completed_at < ?"
                   " order by completed_at, id limit ?")
            args = (since or 0, until if until is not None else 1 << 62, limit)
        rows = [dict(row) for row in self._con.execute(sql, args).fetchall()]
        return {"rows": rows,
                "coverage": {"returned": len(rows), "limit": limit,
                             "complete": len(rows) < limit},
                "query": {"since_ms": since, "until_ms": until, "limit": limit}}

    def _read_stmt(self, sql, params, limit):
        """read/read_iter 共用的语句守卫：校验参数形状并归一化，返回待执行 SQL 文本。
        只放行以 SELECT/WITH 开头的单条语句（大小写不敏感，允许前导空白与注释；
        字符串与注释之外的第一处分号是结束符，之后还允许出现空白，还有别的内容即拒；
        字符串与块注释未闭合也拒），参数必须 tuple/list 逐个绑定，limit 是可选
        正整数行数上限（None 不限；调用方一律自己带上限）。"""
        if not isinstance(sql, str) or not sql.strip():
            raise ValueError("read: sql must be a non-empty string")
        if not isinstance(params, (tuple, list)):
            raise ValueError("read: params must be a tuple or list")
        if limit is not None and (not isinstance(limit, int) or isinstance(limit, bool) or limit < 1):
            raise ValueError("read: limit must be a positive int or None")
        text = sql.strip()
        while True:   # 剥掉前导空白与注释后再认关键字（-- 行注释 / /* */ 块注释）
            if text.startswith("--"):
                end = text.find("\n")
                text = "" if end < 0 else text[end + 1:].lstrip()
                continue
            if text.startswith("/*"):
                end = text.find("*/")
                if end < 0:
                    raise ValueError("read: unterminated block comment")
                text = text[end + 2:].lstrip()
                continue
            break
        low = text.lower()
        if not (low.startswith("select") or low.startswith("with")):
            raise ValueError("read: only a single SELECT or WITH statement is allowed")
        keyword = "select" if low.startswith("select") else "with"
        rest = text[len(keyword):]
        # 关键字后面不能直接跟标识符字符（selectx 不是 select）；select( / with( 合法
        if rest and (rest[0].isalnum() or rest[0] == "_"):
            raise ValueError("read: only a single SELECT or WITH statement is allowed")
        semi = _sql_statement_end(text)
        if semi >= 0:
            text = text[:semi]
        return text

    def read(self, sql, params=(), limit=None):
        """受限只读 SQL（性能域新增，additive；不改 get_usage/__slots__/既有出口）：
        语句守卫见 _read_stmt；连接本就 query_only=ON，这里再加语句层白名单双保险；
        返回 [dict(row), …]；已关闭的会话拒绝。"""
        if self._closed:
            raise ValueError("ReadSession is closed")
        text = self._read_stmt(sql, params, limit)
        cursor = self._con.execute(text, tuple(params))
        rows = cursor.fetchmany(limit) if limit is not None else cursor.fetchall()
        return [dict(row) for row in rows]

    def read_iter(self, sql, params=(), limit=None):
        """read 的流式版：同一套语句守卫与口径，按块产出 dict 行（生成器），
        不物化全量行集（12 万行 dict ≈ +80MB，会顶破常驻进程 150MB 换新线）。
        limit 语义与 read 相同（最多产出 limit 行）。守卫在本调用帧立即执行
        （不等首次 next 才报错）；生成器要一次用完，中途放弃时游标随 GC 关闭
        （关闭失败只吞 sqlite3.Error，不向 stderr 吐已关闭库的噪音）。"""
        if self._closed:
            raise ValueError("ReadSession is closed")
        text = self._read_stmt(sql, params, limit)
        return self._read_iter_cursor(text, tuple(params), limit)

    def _read_iter_cursor(self, text, params, limit):
        cursor = self._con.execute(text, params)
        emitted = 0
        try:
            while True:
                size = 5000 if limit is None else min(5000, limit - emitted)
                if size <= 0:
                    return
                chunk = cursor.fetchmany(size)
                if not chunk:
                    return
                for row in chunk:
                    yield dict(row)
                emitted += len(chunk)
        finally:
            try:
                cursor.close()
            except sqlite3.Error:
                pass   # 会话先关、生成器后 GC：游标已随连接关闭，无需也不能再关

    def close(self):
        """幂等关闭（finally 由调用方保证语义）：重复 close 无副作用。"""
        if not self._closed:
            con = self._con
            object.__setattr__(self, "_closed", True)
            object.__setattr__(self, "_con", None)
            con.close()


def open_context(context):
    """S03 严格入口：HostContext → capability gate → strict reader → ReadSession。
    unknown 能力拒绝（ValueError 含 reason），绝不空成功；gate 摘除变异必须使
    本入口与 usage-v1 红。"""
    if not isinstance(context, HostContext):
        raise ValueError("open_context: explicit HostContext required")
    return ReadSession(context)


def usage_v1_query(context, query=None):
    """严格 scoped 查询（S03 C01 真实入口 + S04 v1 记录）：capability → strict ro →
    有界窗口。返回结构化 dict（host/capability/profile/scope_limited/schema_version/
    rows/records/coverage/query）；summary 由 usage-v1 --summary 消费（U07）。"""
    caps = adapter_capabilities(context.data_host_id)
    session = open_context(context)
    covers = frozenset()
    try:
        # covers 规则与 legacy 生产路径同源（_provider_first_token_cover_rules，
        # 严格连接上计算；可选伴随缺席/规则查询失败 → 空集=无 provider 覆盖）——
        # 思考/Claude 行窗口与 legacy 评分一致（S04 R1 MAJOR 修复）
        if _query_first_token_cover_rules is not None:
            try:
                covers = _provider_first_token_cover_rules(session._con)
            except sqlite3.Error:
                covers = frozenset()
        page = session.get_usage(query)
    finally:
        session.close()
    observed = int(time.time() * 1000)
    records = [usage_record_v1(row, context.data_host_id, observed, covers)
               for row in page["rows"]]
    transcripts_scanned = None
    # S06 I02：WB 逐请求分项接线——正文 JSONL（providerData.rawUsage）经生产解析器
    # 产请求级 v1 记录（_grain="wb_request"）。**同一 scoped query 契约**：窗口按
    # 请求 ts 半开过滤、limit 钳 records、coverage 如实反映请求行集（含截断可见
    # transcripts_scanned）；wb_usage 缺席时维持会话行 unavailable 降级；legacy 出口
    # 零改动。
    if context.data_host_id == HOST_WORKBUDDY and _wb_usage is not None:
        wb_rows, transcripts_scanned = _wb_v1_request_rows(
            session_limit=20,
            since_ms=query.get("since_ms") if query else None,
            until_ms=query.get("until_ms") if query else None)
        effective_limit = (query or {}).get("limit", 200)
        wb_rows = wb_rows[:effective_limit]
        records = [usage_record_v1(row, context.data_host_id, observed)
                   for row in wb_rows]
        page["rows"] = [
            {"_grain": "wb_request", "req": row["req"], "step": row["step"],
             "session_id": row["session_id"]} for row in wb_rows]
        page["coverage"] = {"returned": len(wb_rows), "limit": effective_limit,
                            "complete": len(wb_rows) < effective_limit,
                            "grain": "wb_request",
                            "transcripts_scanned": transcripts_scanned}
    return {"ok": True, "host": context.data_host_id,
            "capability": {"data_read": caps["data_read"], "reason": caps["reason"]},
            "profile": context.profile_id,
            "scope_limited": context.scope_limited,
            "schema_version": USAGE_RECORD_VERSION,
            **page, "records": records}


# ---------- S04：UsageRecord v1 与公共统计 ----------
# 纯逻辑层：无宿主 DB/路径/DOM/凭据依赖；quality 不变式（unavailable ⇒ null，
# 其余 ⇒ 非负有限）由投影自身 fail-closed 保证；legacy 出口零改动。

USAGE_RECORD_VERSION = "1"
# v1 评分窗口半开界：直接复用 usage_stats 阈值别名（同模块已导入），单一事实源
# 不复制字面量（S04 R1 审查修复）。
_RECORD_MIN_GEN_MS = _TPS_MIN_GEN_MS
_RECORD_MAX_GEN_MS = _TPS_MAX_GEN_MS


def _v1_metric(value, quality, source, method, observed):
    """v1 指标项：unavailable ⇒ value=null；其余 quality ⇒ 非负有限数，
    投影自产坏值 fail-closed 抛 ValueError（绝不造 0 冒充）。"""
    if quality == "unavailable":
        return {"value": None, "quality": quality, "source": source,
                "method": method, "observed_at_ms": observed, "stale": False}
    if not isinstance(value, (int, float)) or isinstance(value, bool) \
            or value < 0 or value != value or value in (float("inf"), float("-inf")):
        raise ValueError(
            f"usage_record_v1: {source}/{method} quality={quality!r} "
            f"requires a finite non-negative value, got {value!r}")
    return {"value": value, "quality": quality, "source": source,
            "method": method, "observed_at_ms": observed, "stale": False}


def _v1_unavailable(source, observed):
    return _v1_metric(None, "unavailable", source, "not-available-from-source",
                      observed)


def usage_record_v1(row, host_id, observed_at_ms=None, covers=frozenset()):
    """adapter 行 → UsageRecord v1。
    zcode（model_usage 行）：token 分项/窗口/TTFT/tps 如实投影；生成窗口经
    usage_stats.row_gen_ms 同源计算（首块即落章 covers 规则由 adapter 层传规则，
    缺省空集=无 provider 覆盖），与 legacy 评分口径逐字节同源（D03 对账）；
    wb（session_usage 会话行）：分项/窗口/ttft/tps 一律 unavailable（wb 逐请求
    分项在正文 JSONL，S06 接线——绝不以会话聚合冒充请求分项）。"""
    observed = int(observed_at_ms) if observed_at_ms is not None \
        else int(time.time() * 1000)
    if host_id == HOST_WORKBUDDY and row.get("_grain") == "wb_request":
        # S06 I02：WB 逐请求粒度——token 分项来自正文 providerData.rawUsage（生产
        # JSONL 解析器 wb_usage.parse_transcript，reported）；窗口=响应−触发者
        # （WB 近似口径，estimated——绝不冒充纯输出精确速度）；ttft 无该维度
        # （unavailable）。record_key=<host>:<conversationRequestId>:<stepSeq>。
        record_key = "%s:%s:%s" % (host_id, row.get("req") or "",
                                   row.get("step") or 0)
        window = row.get("gen_ms")
        eligible = bool(isinstance(window, int) and not isinstance(window, bool)
                        and _RECORD_MIN_GEN_MS <= window < _RECORD_MAX_GEN_MS
                        and isinstance(row.get("output"), int)
                        and not isinstance(row.get("output"), bool)
                        and row["output"] > 0)
        tps_value = (row["output"] * 1000.0 / window) if eligible and window else None
        metrics = {
            "input_total": (_v1_unavailable("transcript.rawUsage", observed)
                            if row.get("prompt") is None
                            else _v1_metric(row["prompt"], "reported",
                                            "transcript.rawUsage", "prompt_tokens",
                                            observed)),
            "output_total": (_v1_unavailable("transcript.rawUsage", observed)
                             if row.get("output") is None
                             else _v1_metric(row["output"], "reported",
                                             "transcript.rawUsage", "completion_tokens",
                                             observed)),
            "cache_read": (_v1_unavailable("transcript.rawUsage", observed)
                           if row.get("cache_read") is None
                           else _v1_metric(row["cache_read"], "reported",
                                           "transcript.rawUsage", "cached_tokens",
                                           observed)),
            "cache_write": (_v1_unavailable("transcript.rawUsage", observed)
                            if row.get("cache_write") is None
                            else _v1_metric(row["cache_write"], "reported",
                                            "transcript.rawUsage", "cache_creation",
                                            observed)),
            "reasoning": (_v1_unavailable("transcript.rawUsage", observed)
                          if row.get("reasoning") is None
                          else _v1_metric(row["reasoning"], "reported",
                                          "transcript.rawUsage", "reasoning_tokens",
                                          observed)),
            "generation_window_ms": (_v1_unavailable("transcript", observed)
                                     if not window
                                     else _v1_metric(window, "estimated",
                                                     "transcript", "response-minus-trigger",
                                                     observed)),
            "ttft_ms": _v1_unavailable("transcript", observed),
            "output_tps": (_v1_unavailable("transcript", observed)
                           if tps_value is None
                           else _v1_metric(tps_value, "estimated", "transcript",
                                           "output-over-response-window", observed)),
        }
        rate_sample = {"output_tokens": row.get("output") if eligible else None,
                       "window_ms": window if eligible else None,
                       "eligible": eligible}
        return {"schema_version": USAGE_RECORD_VERSION,
                "identity": {"record_key": record_key, "data_host_id": host_id,
                             "session_id": row.get("session_id"),
                             "turn_id": row.get("req")},
                "metrics": metrics, "rate_sample": rate_sample}
    if host_id == HOST_WORKBUDDY:
        record_key = "%s:%s@%s" % (host_id, row.get("session_id"),
                                   row.get("updated_at"))
        metrics = {
            "input_total": _v1_unavailable("session_usage", observed),
            "output_total": _v1_unavailable("session_usage", observed),
            "cache_read": _v1_unavailable("session_usage", observed),
            "cache_write": _v1_unavailable("session_usage", observed),
            "reasoning": _v1_unavailable("session_usage", observed),
            "generation_window_ms": _v1_unavailable("session_usage", observed),
            "ttft_ms": _v1_unavailable("session_usage", observed),
            "output_tps": _v1_unavailable("session_usage", observed),
        }
        rate_sample = {"output_tokens": None, "window_ms": None, "eligible": False}
    else:
        record_key = "%s:%s" % (host_id, row.get("id"))
        # 生成窗口与 legacy 评分同一实现单点：_row_gen_ms（内委 usage_stats.row_gen_ms，
        # 可选伴随缺席时用 zusage 内联兜底——与 legacy 自有降级同款，不再退 raw duration）
        window = _row_gen_ms(row, covers)
        window_method = "row_gen_ms(first-token-covers-aware)"
        ttft = row.get("time_to_first_token_ms")
        output = row.get("output_tokens")
        # rated 集合与 legacy request_stats 同口径：窗口有效落半开界 **且 output>0**
        # （0/缺失输出=unrated，与 usage_stats noOutput 规则一致——S04 R1 双审 MAJOR）
        eligible = bool(window is not None
                        and _RECORD_MIN_GEN_MS <= window < _RECORD_MAX_GEN_MS
                        and isinstance(output, (int, float))
                        and not isinstance(output, bool) and output > 0)
        tps_value = None
        if eligible and window:
            tps_value = output * 1000.0 / window
        metrics = {
            "input_total": (_v1_unavailable("model_usage", observed)
                            if row.get("input_tokens") is None
                            else _v1_metric(row["input_tokens"], "reported",
                                            "model_usage", "source-column", observed)),
            "output_total": (_v1_unavailable("model_usage", observed)
                             if output is None
                             else _v1_metric(output, "reported",
                                             "model_usage", "source-column", observed)),
            "cache_read": (_v1_unavailable("model_usage", observed)
                           if row.get("cache_read_input_tokens") is None
                           else _v1_metric(row["cache_read_input_tokens"], "reported",
                                           "model_usage", "source-column", observed)),
            "cache_write": (_v1_unavailable("model_usage", observed)
                            if row.get("cache_creation_input_tokens") is None
                            else _v1_metric(row["cache_creation_input_tokens"],
                                            "reported", "model_usage",
                                            "source-column", observed)),
            "reasoning": (_v1_unavailable("model_usage", observed)
                          if row.get("reasoning_tokens") is None
                          else _v1_metric(row["reasoning_tokens"], "reported",
                                          "model_usage", "source-column", observed)),
            "generation_window_ms": (_v1_unavailable("model_usage", observed)
                                     if window is None
                                     else _v1_metric(window, "derived",
                                                     "model_usage",
                                                     window_method, observed)),
            "ttft_ms": (_v1_unavailable("model_usage", observed)
                        if not ttft or ttft <= 0
                        else _v1_metric(ttft, "reported", "model_usage",
                                        "time_to_first_token_ms", observed)),
            "output_tps": (_v1_unavailable("model_usage", observed)
                           if tps_value is None
                           else _v1_metric(tps_value, "derived", "model_usage",
                                           "eligible-tokens-over-window",
                                           observed)),
        }
        rate_sample = {"output_tokens": output if eligible else None,
                       "window_ms": window if eligible else None,
                       "eligible": eligible}
    return {"schema_version": USAGE_RECORD_VERSION,
            "identity": {"record_key": record_key, "data_host_id": host_id,
                         "session_id": row.get("session_id"),
                         "turn_id": row.get("turn_id")},
            "metrics": metrics, "rate_sample": rate_sample}


def usage_stats_summary(records):
    """v1 记录聚合（S04 U07 纯函数）：token 合计只计非空 reported/derived（unavailable
    计入 coverage.unavailable_*，绝不造 0 混入合计）；rated tps = Σeligible tokens /
    Σeligible 窗口 ×1000（分母只用对应窗口，绝不平均各记录 tps）；同 record_key
    重复首见保留 + duplicates 计数（partial→terminal 完整 reconcile 在 S05 出现
    真实 partial 生产者时启用）。"""
    seen = set()
    duplicates = 0
    input_total = output_total = 0
    unavailable = {"input_total": 0, "output_total": 0}
    rate_tokens = rate_ms = 0
    rated_count = 0
    sessions = set()
    for rec in records:
        key = rec["identity"]["record_key"]
        if key in seen:
            duplicates += 1
            continue
        seen.add(key)
        sid = rec["identity"].get("session_id")
        if sid:
            sessions.add(sid)
        m = rec["metrics"]
        for name in ("input_total", "output_total"):
            metric = m[name]
            if metric["value"] is None:
                unavailable[name] += 1
            else:
                if name == "input_total":
                    input_total += metric["value"]
                else:
                    output_total += metric["value"]
        sample = rec.get("rate_sample") or {}
        if sample.get("eligible") and sample.get("window_ms"):
            rate_tokens += sample.get("output_tokens") or 0
            rate_ms += sample["window_ms"]
            rated_count += 1
    agg_tps = (rate_tokens * 1000.0 / rate_ms) if rate_ms else None
    return {"schema_version": USAGE_RECORD_VERSION,
            "requests": len(seen), "sessions": len(sessions),
            "input_total": input_total, "output_total": output_total,
            "aggregate_tps": round(agg_tps, 1) if agg_tps is not None else None,
            "rated_requests": rated_count,
            "coverage": {"duplicates": duplicates, "unavailable": unavailable,
                         "rated": rate_ms > 0}}


# ---------- RaxBox Performance：perf 子命令（specs/raxbox-performance.md §5/§6、接口冻结 §1） ----------
# 数据只读（§1 不变量 3）：一律 default_context + open_context 的严格只读路径，
# 不经 legacy connect()、绝无普通连接回退；入参里没有任何路径。速度口径与 v1 同源
# （_row_gen_ms 单点实现 + [200ms,1h) 半开界 + output>0 + completed），不混排
# session-stats 的 duration−ttft 口径（ADR-P02）。隐私（§1 不变量 4）：只读计数、
# 时长、epoch 毫秒、身份枚举与白名单分类，error_message/raw_usage_json/
# provider_metadata_json/会话 title/directory/path 一律不读。

_PERF_SESSION_ID_RE = re.compile(r"^sess_[A-Za-z0-9_-]{1,120}$")
# error_type 白名单（接口冻结 §1.2）；白名单外的非空值显式归 unknown，不透传宿主原文
_PERF_ERROR_TYPES = frozenset((
    "rate_limited", "cancelled", "stream_idle_timeout", "network_error", "server_error",
    "invalid_request", "model_error", "auth_failed", "unknown", "tool_execution_failed",
    "permission_denied", "tool_cancelled", "tool_timeout", "tool_not_found", "turn_cancelled",
    "unknown_error"))
_PERF_TERMINAL_STATUS = ("completed", "error", "cancelled")
_PERF_SCAN_LIMIT = 500          # 顶层覆盖扫描回看上限（冻结 §1.2 coverage.total，触顶 truncated）
_PERF_BASELINE_MAX = 20000      # 基线样本上限（触顶 truncated）
_PERF_TOOLS_MAX = 20000         # 近 7 天工具扫描上限（§6 有界查询）
_PERF_WINDOW_LIMIT = 10         # 请求趋势数据池窗口（V4.1：跨模型最近 ≤10 条有效主请求）
_PERF_BASELINE_GROUPS_MAX = 4   # 一次 snapshot 逐组算 as-of 基线的可比组配额（其余组全空）
_PERF_TURN_POOL_LIMIT = 20      # 轮次池窗口（V4.4：最近 ≤20 个已完成轮，主图每点一轮；10→20 12-14 用户定——数值标签密档实测过 24/30，轮池批量查询按池大小线性有界）
_PERF_TURN_PREVIEW_KEEP = 5     # 最近 N 个轮保留逐次预览，更旧的轮置空（32KiB 信封预算：20 轮全带预览实测 54KiB；旧轮下钻走 perf-requests 按需读全量）
_PERF_TURN_PREVIEW_LIMIT = 6    # 轮内逐次预览上限（V4.4 §19.1 有界预览；全量走 perf-requests 按需查）
_PERF_MODEL_STATS_TURN_MAX = 12   # 轮块 model_stats 的身份上限（V4.5 双栏排行：超出折入 other 并标 model_stats_folded）
_PERF_MODEL_STATS_RANGE_MAX = 50  # 范围级 model_stats 的身份上限（recent／snapshot／overview：超出折入 other 并标 model_stats_truncated）
_PERF_BUCKET_DAYS = 30          # 快照日桶范围（V4.4 §10：7 天／30 天视图同源）
_PERF_BUCKET_SCAN_MAX = 4000    # 快照桶的行扫描上限（触顶 truncated，桶只少不多）
_PERF_DAY_MS = 86400000
_PERF_TOOL_CLASSES = ("terminal", "file", "search", "skill", "other")
# 请求窗口的地基列：三个计时列决定窗口落在哪；model_id／reasoning_tokens 决定用哪一种
# 窗口（_uses_started_window：有推理输出、或 Claude 非 covers 行走 started_at 窗）。caps 的
# request_window／request_tps 与 snapshot 的前置门用同一集合——caps 报 unsupported 的库
# （旧宿主 schema 缺列、或缺整张表），snapshot 必须回 UNSUPPORTED 信封，不许让动态选列后
# 缺键的行进到下标访问（R1 审查 MAJOR 与复审 MAJOR-2：旧 schema 上裸穿 KeyError、退出码 1、
# 没有信封）。
_PERF_REQUEST_WINDOW_COLS = frozenset(("started_at", "completed_at", "first_token_at",
                                       "model_id", "reasoning_tokens"))
# 只有 snapshot 才要的列（最近请求与趋势样本都按 id 回显），不计入 caps 的特性表
_PERF_SNAPSHOT_COLS = frozenset(("id",))
# 工具类别白名单（冻结 §1.2，精确匹配、大小写分列；其余全部归 other，不输出工具名）
_PERF_TOOL_NAMES = {
    "terminal": frozenset(("Bash", "bash", "shell", "Shell", "PowerShell", "powershell", "cmd",
                           "Terminal", "execute_command", "run_terminal_cmd")),
    "file": frozenset(("Read", "read", "Edit", "edit", "Write", "write", "MultiEdit", "NotebookEdit",
                       "Create", "Delete", "Move", "apply_patch", "str_replace_editor", "view",
                       "create_file")),
    "search": frozenset(("Grep", "grep", "Glob", "glob", "LS", "ListDir", "list_dir", "WebSearch",
                         "WebFetch", "ToolSearch", "search_files", "find_file", "file_search",
                         "web_search")),
    "skill": frozenset(("Skill", "skill", "load_skill")),
}


class PerfFailure(Exception):
    """perf 的机器可读失败（code ∈ 冻结 §1 错误码），由 _perf_cli 映射为退出码 2 的信封。
    P2 增量：reason 只对新操作的 INVALID_REQUEST 有意义（cursor_invalid／cursor_expired／
    cursor_scope_mismatch，P2 冻结 §1）；caps/snapshot 恒为 None 且不出现在信封里。"""

    def __init__(self, code, message, reason=None):
        Exception.__init__(self, message)
        self.code = code
        self.message = message
        self.reason = reason


def _perf_fail(code, message, op, reason=None, with_reason=False):
    """perf 错误信封：单行 JSON 到 stdout + 退出码 2（message 截到 200 字符）。P2 增量：
    新操作的 INVALID_REQUEST 可带 reason 键（null｜cursor_invalid｜cursor_expired｜
    cursor_scope_mismatch）；with_reason 不给时形状与 P1 逐字节相同。"""
    error = {"code": code, "message": str(message)[:200]}
    if with_reason:
        error["reason"] = reason
    print(json.dumps({"v": 1, "ok": False, "op": op, "error": error},
                     separators=(",", ":"), ensure_ascii=False))
    return 2


def _perf_scrub_message(message, context):
    """错误信息脱敏（冻结 §1：不含凭据与绝对路径，只报文件名）：把宿主库绝对路径
    替换为文件名，其余原样（sqlite3 的错误文案本身不带路径，这里兜一层）。"""
    try:
        path = workbuddy_db_path() if context.data_host_id == HOST_WORKBUDDY else zcode_db_path()
        text = str(path)
        if text and text in message:
            message = message.replace(text, Path(text).name)
    except Exception:
        pass
    return message


def _perf_source_key(context):
    """不透明源身份（§6）：宿主 + 机器 token + 数据实例（dev:ino）的散列；
    不含路径、账号、主机名明文；库缺席时退化为 "absent"（调用方随后会按
    NOT_INSTALLED 失败，不会拿它对外出数）。"""
    try:
        path = workbuddy_db_path() if context.data_host_id == HOST_WORKBUDDY else zcode_db_path()
        st = os.stat(path)
        ident = "%d:%d" % (st.st_dev, st.st_ino)
    except OSError:
        ident = "absent"
    raw = "%s|%s|%s" % (context.data_host_id, context.machine_id, ident)
    return "perf-" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _perf_nearest_rank(sorted_vals, p, min_n=None):
    """最近秩分位（§5）：升序列取第 ceil(n·p/100) 个；空样本 → None；min_n 是样本
    门限（如 TTFT P95 需 ≥100、P90 需 ≥50），不足显式 None——既有 _percentile 对空
    列表返回 0，不适用于性能域（真实的 0 与「没有」必须分开），另立此实现。"""
    if not sorted_vals:
        return None
    if min_n is not None and len(sorted_vals) < min_n:
        return None
    rank = -(-len(sorted_vals) * p // 100)
    return sorted_vals[rank - 1]


def _perf_tool_class(name):
    """工具名 → 类别（冻结 §1.2 白名单精确匹配）；白名单外（含 mcp__*、Agent、
    TodoWrite 等）一律 other。只输出类别，不输出工具名。"""
    for cls in ("terminal", "file", "search", "skill"):
        if name in _PERF_TOOL_NAMES[cls]:
            return cls
    return "other"


def _perf_composition(spans, wall):
    """互斥分桶扫线（冻结 §1.2，纯函数，P2 追踪复用）：span = {"category","start","end"}
    毫秒，wall = (lo, hi)。同一时刻 ≥2 个活动 → overlap；恰好 1 个 → 该活动的桶
    （generation/waiting/tool/other）；0 个 → unknown；other 在 P1 恒为 0（留给思考段）。
    跨度先裁剪到墙钟内再扫线；同一时刻先处理结束再处理开始（§5 Concurrency 口径，
    首尾相接的两段不产生 overlap）；六桶之和恒等于 hi−lo（hi≤lo 时全 0）。"""
    lo, hi = int(wall[0]), int(wall[1])
    out = {"generation": 0, "waiting": 0, "tool": 0, "other": 0, "overlap": 0, "unknown": 0}
    if hi <= lo:
        return out
    marks = {}
    for sp in spans:
        start, end = int(sp["start"]), int(sp["end"])
        if start < lo:
            start = lo
        if end > hi:
            end = hi
        if end <= start:
            continue
        marks.setdefault(start, []).append((sp["category"], 1))
        marks.setdefault(end, []).append((sp["category"], -1))
    active = {}
    prev = lo
    for t in sorted(marks):
        if t > prev:
            n = sum(active.values())
            if n > 1:
                out["overlap"] += t - prev
            elif n == 1:
                cat = next(iter(active))
                out[cat if cat in out else "other"] += t - prev
            else:
                out["unknown"] += t - prev
        for cat, delta in marks[t]:
            active[cat] = active.get(cat, 0) + delta
            if not active[cat]:
                del active[cat]
        prev = t
    if prev < hi:
        out["unknown"] += hi - prev
    return out


# ==================== P2 指标纯函数（冻结 §3） ====================
# 与 src/overlay/05-perf-metrics.js（globalThis.ZUsagePerfMetrics，驼峰命名）同名同语义，
# 共用 tests/helpers/perf_scenarios.json 的手算期望逐值对账（T09）。全部无 I/O、无全局
# 状态、不提前四舍五入；「不可用」一律 value=None 并给 reason，真实的 0 单独保留；
# 非有限数与字符串数字一律不认（isFinite 会把 "1000" 当数，两边都先查类型再认值）。


def _perf_metric(value, unit, method, n, accuracy, reason=None):
    """统一指标形状（冻结 §2.3 <metric>）：缺失显式 None；reason 只在不可用时非 None。"""
    return {"value": value, "unit": unit, "method": method, "n": n,
            "accuracy": accuracy, "reason": reason}


def _perf_weighted_tps(rows):
    """加权速度（§5 Weighted TPS）：Σeligible 输出 ×1000 ÷ Σeligible 生成窗口毫秒——绝不
    平均各条 tps（手算：1000/10s＋1000/2s → 166.666…，不是 300）。rows 是
    _perf_request_metrics 形状的行：ineligible 行按 ineligible_reason 计数；eligible 行上
    output_tokens／gen_ms 非有限数时不认（按 non_finite 计排除，不悄悄当 0）。n=0 →
    不可用（no_samples）；method 恒 derived_token_window（§2.2 history 桶同款钉法）。"""
    acc = {"n": 0, "out_sum": 0, "ms_sum": 0, "excluded": {}}
    for row in rows:
        if row.get("eligible") is not True:
            reason = row.get("ineligible_reason") or "unknown"
            acc["excluded"][reason] = acc["excluded"].get(reason, 0) + 1
            continue
        out, ms = row.get("output_tokens"), row.get("gen_ms")
        if not (_is_finite_num(out) and _is_finite_num(ms)):
            acc["excluded"]["non_finite"] = acc["excluded"].get("non_finite", 0) + 1
            continue
        acc["out_sum"] += out
        acc["ms_sum"] += ms
        acc["n"] += 1
    return _perf_weighted_tps_from_acc(acc)


def _perf_weighted_tps_from_acc(acc):
    """_perf_weighted_tps 的累积器出口（一遍聚合共用）：acc = {n, out_sum, ms_sum,
    excluded}，键与含义与上面的逐行归约完全一致；输出形状逐字节相同。"""
    n, out_sum, ms_sum = acc["n"], acc["out_sum"], acc["ms_sum"]
    excluded = acc["excluded"]
    if n and ms_sum > 0:
        metric = _perf_metric(out_sum * 1000.0 / ms_sum, "tok/s", "derived_token_window", n, "derived")
    else:
        metric = _perf_metric(None, "tok/s", "derived_token_window", 0, "unavailable", "no_samples")
    metric["eligible"] = n
    metric["total"] = n + sum(excluded.values())
    metric["excluded_by_reason"] = excluded
    return metric


def _perf_percentiles(sorted_vals, gates=None):
    """最近秩分位组（冻结 §2.3）：调用方给有序样本，这里不排序、不去重；gates 是
    {p<基数>: 最小样本数}（缺省 p10/p50≥10、p90≥30、p95≥100、p99≥500），键集即输出键集
    （p75 这类非常规分位由调用方传 gates）。n 不足门槛 → value=None、
    insufficient_samples；空样本 → no_samples。非有限数不认（剔除后再计 n，与 JS 镜像
    同纪律）；unit/method 是通用占位，由调用方按样本族改写。"""
    if gates is None:
        gates = {"p10": 10, "p50": 10, "p90": 30, "p95": 100, "p99": 500}
    vals = [v for v in sorted_vals if _is_finite_num(v)]
    out = {}
    for key in gates:
        value = _perf_nearest_rank(vals, int(key[1:]), gates[key])
        if value is None:
            out[key] = _perf_metric(None, None, "unavailable", len(vals), "unavailable",
                                    "no_samples" if not vals else "insufficient_samples")
        else:
            out[key] = _perf_metric(value, None, "derived", len(vals), "derived")
    return out


def _perf_intervals(spans, wall):
    """区间扫线（冻结 §3）：叶子跨度的活动并集、重叠与互斥分桶。扫线纪律与
    _perf_composition 一致（同一时刻先处理结束再处理开始，首尾相接不算重叠也不抬
    峰值——marks 批内按先 −1 后 +1 排序，峰值才与输入顺序无关），但按追踪契约补齐：
    容器（leaf:false）不进任何量；缺端点/非有限/负值哨兵/反向/整段越出墙钟逐因排除；
    部分越界裁剪到墙钟并计 clipped。working_ms 是未裁剪原时长之和（§5：可以大于墙钟）；
    active_ms/overlap_ms 是裁剪后的并集/重叠；concurrency=Σ裁剪时长÷wall；九桶之和恒
    等于 wall。wall 缺失或 hi≤lo 时不修不猜：区间量全 None、桶全 0、working 照给。"""
    cats = frozenset(("generation", "waiting", "thinking", "tool", "subagent", "approval", "other"))
    exclusive = dict.fromkeys(("generation", "waiting", "thinking", "tool", "subagent", "approval",
                               "other", "overlap", "unknown"), 0)
    excluded_cov = {}
    total = len(spans)
    containers = eligible = clipped = working = 0
    wall_ms = active_ms = overlap_ms = concurrency = peak = None
    have_wall = False
    if wall is not None and _is_finite_num(wall[0]) and _is_finite_num(wall[1]):
        lo, hi = int(wall[0]), int(wall[1])
        wall_ms = hi - lo
        have_wall = hi > lo
    seen = set()
    marks = {}
    clipped_sum = 0
    for sp in spans:
        if sp.get("leaf") is False:
            containers += 1
            continue
        sid = sp.get("id")
        if sid is not None:
            if sid in seen:   # 同 id 只保留第一条（无论它本身是否有效）
                excluded_cov["duplicate_id"] = excluded_cov.get("duplicate_id", 0) + 1
                continue
            seen.add(sid)
        start, end = sp.get("start"), sp.get("end")
        if start is None or end is None:
            excluded_cov["missing_endpoint"] = excluded_cov.get("missing_endpoint", 0) + 1
            continue
        if not (_is_finite_num(start) and _is_finite_num(end)):
            excluded_cov["non_finite"] = excluded_cov.get("non_finite", 0) + 1
            continue
        start, end = int(start), int(end)
        if start < 0 or end < 0:
            excluded_cov["negative_span"] = excluded_cov.get("negative_span", 0) + 1
            continue
        if end < start:
            excluded_cov["inverted_span"] = excluded_cov.get("inverted_span", 0) + 1
            continue
        if have_wall and (start >= hi or end <= lo):
            excluded_cov["outside_wall"] = excluded_cov.get("outside_wall", 0) + 1
            continue
        eligible += 1
        working += end - start
        if have_wall:
            cs = start if start > lo else lo
            ce = end if end < hi else hi
            if cs < ce:   # 零长跨度合法但贡献为 0（与 _perf_composition 的裁剪跳过同款）
                if cs > start or ce < end:
                    clipped += 1
                cat = sp.get("category")
                marks.setdefault(cs, []).append((cat, 1))
                marks.setdefault(ce, []).append((cat, -1))
                clipped_sum += ce - cs
    if have_wall:
        active_ms = 0
        concurrency = 0.0
        peak = 0
        active = {}
        prev = lo
        for t in sorted(marks):
            if t > prev:
                dt = t - prev
                n = sum(active.values())
                if n > 1:
                    exclusive["overlap"] += dt
                    active_ms += dt
                elif n == 1:
                    cat = next(iter(active))
                    exclusive[cat if cat in cats else "other"] += dt
                    active_ms += dt
                else:
                    exclusive["unknown"] += dt
            # 同一时刻先处理结束再处理开始（§5）：结束批后先测一次峰值，开始批后再测一次
            # ——首尾相接的两个时刻状态不并存，峰值与输入顺序无关（变异自检钉住此结构）
            for cat, delta in marks[t]:
                if delta < 0:
                    active[cat] = active.get(cat, 0) + delta
                    if not active[cat]:
                        del active[cat]
            n = sum(active.values())   # 峰值按活跃跨度数（同类并存也计）
            if n > peak:
                peak = n
            for cat, delta in marks[t]:
                if delta > 0:
                    active[cat] = active.get(cat, 0) + delta
                    if not active[cat]:
                        del active[cat]
            n = sum(active.values())
            if n > peak:
                peak = n
            prev = t
        if prev < hi:
            exclusive["unknown"] += hi - prev
        overlap_ms = exclusive["overlap"]
        concurrency = clipped_sum / wall_ms
    partial = bool(excluded_cov or clipped) or not have_wall
    return {
        "wall_ms": wall_ms, "working_ms": working,
        "active_ms": active_ms, "overlap_ms": overlap_ms,
        "concurrency": concurrency, "peak_concurrency": peak,
        "exclusive_ms": exclusive,
        "coverage": {"eligible": eligible, "total": total, "containers": containers,
                     "clipped": clipped, "excluded_by_reason": excluded_cov,
                     "partial": partial, "wall_missing": wall is None},
    }


def _perf_reliability(counts):
    """终态比例（§5）：分母＝completed＋error＋cancelled；running/unknown 不进分母，
    进 excluded／excluded_by_reason 单独显示排除量；取消独立成 cancel，不计入失败。
    分母 0 → 三个比例 None、accuracy unavailable、reason no_known_terminal（「没有已知
    终态」不冒充 100%）。非有限数或负数不认（当 0）。attempts 恒 None：本宿主
    attempt_index 恒 0、失败尝试不成行，没有 attempt 证据不造。"""
    def num(key):
        v = counts.get(key)
        return v if _is_finite_num(v) and v >= 0 else 0
    completed, error, cancelled = num("completed"), num("error"), num("cancelled")
    running, unknown = num("running"), num("unknown")
    denom = completed + error + cancelled
    out = {
        "denominator": denom,
        "success": completed / denom if denom else None,
        "failure": error / denom if denom else None,
        "cancel": cancelled / denom if denom else None,
        "excluded": running + unknown,
        "excluded_by_reason": {"running": running, "unknown": unknown},
        "attempts": None,
        "accuracy": "derived" if denom else "unavailable",
        "reason": None if denom else "no_known_terminal",
    }
    return out


def _perf_retry_ratio(rows):
    """重试占比（§5 Retry ratio）：已知重试计数的逻辑请求里 retry_count>0 的占比。
    retry_count 为 None（列缺席或值为空）是「未知」，不当 0——进 unknown 单独计数，
    不进 known 分母；非有限数与负数同样不认。known=0 → 不可用（no_samples）；
    只有真算出了占比才算派生成功（与 _perf_request_metrics 的 r9 先例同款）。"""
    known = with_retries = unknown = 0
    for row in rows:
        rc = row.get("retry_count")
        if rc is not None and _is_finite_num(rc) and rc >= 0:
            known += 1
            if rc > 0:
                with_retries += 1
        else:
            unknown += 1
    return _perf_retry_ratio_from_acc(known, with_retries, unknown)


def _perf_retry_ratio_from_acc(known, with_retries, unknown):
    """_perf_retry_ratio 的累积器出口（一遍聚合共用）：三个计数键与上面逐行归约
    完全一致；输出形状逐字节相同。"""
    if known:
        metric = _perf_metric(with_retries / known, "ratio", "derived", known, "derived")
    else:
        metric = _perf_metric(None, "ratio", "unavailable", 0, "unavailable", "no_samples")
    metric["with_retries"] = with_retries
    metric["known"] = known
    metric["unknown"] = unknown
    return metric


def _perf_task_throughput(output_tokens, wall_ms, includes_subagents):
    """任务吞吐（§5 Task throughput）：同范围去重后的总有效输出 ÷ 墙钟——多代理并行时
    不是模型 TPS，标签写明是否含子代理（includes_subagents 原样带回）。输出缺失或
    墙钟缺失/≤0 → 不可用，不猜墙钟；只有真算出了值才算派生成功（r9 先例同款）。"""
    if (output_tokens is not None and _is_finite_num(output_tokens)
            and _is_finite_num(wall_ms) and wall_ms > 0):
        metric = _perf_metric(output_tokens * 1000.0 / wall_ms, "tok/s",
                              "derived_token_window", 1, "derived")
    else:
        metric = _perf_metric(None, "tok/s", "unavailable", 0, "unavailable", "no_samples")
    metric["includes_subagents"] = bool(includes_subagents)
    return metric


def _perf_uses_started_window(row, covers):
    """是否用 started_at 窗（usage_stats._uses_started_window 的内联镜像，伴随模块
    缺席时同式可用）：思考前置（reasoning>0）或 Claude 且首块不落章（非 covers）的行，
    生成窗口前移到请求开始（v540 三态规则）。"""
    rt = row.get("reasoning_tokens") or 0
    mid = row.get("model_id")
    if not ((_is_finite_num(rt) and rt > 0) or hides_reasoning(mid)):
        return False
    pid = row.get("provider_id")
    is_covered = covers.covers(pid, mid) if hasattr(covers, "covers") else (pid in covers)
    return not is_covered


def _perf_request_metrics(row, covers=frozenset()):
    """一行主请求 → latest_request 字段组（冻结 §1.2，纯函数可直测）。窗口与资格
    与 v1 记录同口径（_row_gen_ms 单点实现 + 半开界 + output>0 + completed）；
    ineligible_reason 按冻结优先序取第一个成立的：missing_generation_window →
    generation_window_out_of_range → no_output → not_completed。ttft 只认 >0（有意
    比 request_stats 的 ≥0 严）；不可评一律 null 不是 0。method/accuracy 跟随
    eligible（§1.3 的 r9：有窗口但取消 → 仍 unavailable，method 描述 tps 的来历）。"""
    status = row.get("status")
    st, ct = row.get("started_at"), row.get("completed_at")
    out_tokens = row.get("output_tokens") or 0
    ttft = row.get("time_to_first_token_ms")
    if ttft is not None and not _is_finite_num(ttft):
        ttft = None
    gen = _row_gen_ms(row, covers)
    if gen is None:
        reason = "missing_generation_window"
    elif not (_TPS_MIN_GEN_MS <= gen < _TPS_MAX_GEN_MS):
        reason = "generation_window_out_of_range"
    elif out_tokens <= 0:
        reason = "no_output"
    elif status != "completed":
        reason = "not_completed"
    else:
        reason = None
    eligible = reason is None
    ft_raw = row.get("first_token_at")
    if gen is None:
        window_from = None
    elif _perf_uses_started_window(row, covers) or not (_is_finite_num(ft_raw) and ft_raw > 0):
        # 窗口方法按实际选窗（与 usage_stats.row_window_start 同构）：思考/Claude 非 covers 用 started 窗；
        # 首字缺失/非正回退 started 窗（2026-12-18 起可评）同样是 started 窗——标成 first_token 会把
        # 回退行混进首字窗分组（raxbox-performance ADR-P08：窗口方法入组键）。
        window_from = "start"
    else:
        window_from = "first_token"
    error_type = row.get("error_type") or None   # 空串与 NULL 同作空值
    if error_type is not None and error_type not in _PERF_ERROR_TYPES:
        error_type = "unknown"
    return {
        "id": row.get("id"),
        "started_at": st, "completed_at": ct, "status": status,
        "provider_id": row.get("provider_id"), "model_id": row.get("model_id"),
        "output_tokens": out_tokens,
        "ttft_ms": ttft if (ttft is not None and ttft > 0) else None,
        "e2e_ms": (ct - st) if (st is not None and ct is not None) else None,
        "gen_ms": gen, "window_from": window_from,
        "eligible": eligible, "ineligible_reason": reason,
        "tps": round(out_tokens * 1000.0 / gen, 1) if eligible else None,
        "method": "derived_token_window" if eligible else "unavailable",
        "accuracy": "derived" if eligible else "unavailable",
        "retry_count": row.get("retry_count") or 0,
        "error_type": error_type,
    }


def _perf_source_bucket(query_source):
    """可比组的来源桶（冻结 §1.2 trend.group.source）：NULL/main_turn → main，
    subagent/workflow_child → sub，其余（compact 等辅助源）→ aux。"""
    if query_source in ("subagent", "workflow_child"):
        return "sub"
    if query_source in (None, "", "main_turn"):
        return "main"
    return "aux"


def _perf_model_add(acc, key, m):
    """V4.5 双栏排行的按模型累加（纯函数）：acc＝{(provider_id, model_id) → [requests, eligible,
    output_tokens, gen_ms]}，m＝_perf_request_metrics 的行。requests 恒计（与 models[].n 同口径）；
    eligible／output_tokens／gen_ms 只累计有效速度样本——与轮均速度、桶 weighted_tps 是同一条有效
    请求流、同一个资格判定。模型均速＝Σoutput×1000÷Σgen 由消费端算，Python 不取整。"""
    e = acc.get(key)
    if e is None:
        e = acc[key] = [0, 0, 0, 0]
    e[0] += 1
    if m.get("eligible") is True:
        e[1] += 1
        e[2] += m["output_tokens"] or 0
        e[3] += m["gen_ms"] or 0


def _perf_model_merge(acc, other):
    """两个按模型累加器相加（acc 就地累加 other）。"""
    for key, v in other.items():
        e = acc.get(key)
        if e is None:
            acc[key] = list(v)
        else:
            e[0] += v[0]
            e[1] += v[1]
            e[2] += v[2]
            e[3] += v[3]


def _perf_model_stats_out(acc, cap, keep=None):
    """按模型累加器 → (条目列表, 是否折并)：条目＝{provider_id, model_id, requests, eligible,
    output_tokens, gen_ms}，请求数降序、再按身份键（稳定）。keep 给了只留名单里的身份（范围级
    名单），否则留请求数最多的 cap 组；其余一律并入 {provider_id: None, model_id: "other"} 一行，
    请求数与分子分母都不丢。"""
    items = sorted(acc.items(), key=lambda kv: (-kv[1][0], repr(kv[0])))
    head = [kv for kv in items if kv[0] in keep] if keep is not None else items[:cap]
    head_keys = set(kv[0] for kv in head)
    tail = [kv for kv in items if kv[0] not in head_keys]
    out = [{"provider_id": k[0], "model_id": k[1], "requests": v[0], "eligible": v[1],
            "output_tokens": v[2], "gen_ms": v[3]} for k, v in head]
    if tail:
        out.append({"provider_id": None, "model_id": "other",
                    "requests": sum(v[0] for _, v in tail), "eligible": sum(v[1] for _, v in tail),
                    "output_tokens": sum(v[2] for _, v in tail), "gen_ms": sum(v[3] for _, v in tail)})
    return out, bool(tail)


def _perf_window_pool(scanned, metrics_list, limit, scan_truncated):
    """请求趋势数据池（V4.1）：跨模型取最近 limit 条 eligible 主请求，旧 → 新。资格
    与 latest_request／trend 完全同口径（_perf_request_metrics 的 eligible），不按模型
    过滤；truncated = 扫描范围内 eligible 行数超过 limit，或扫描本身触顶。"""
    pairs = [(r, m) for r, m in zip(scanned, metrics_list) if m["eligible"]]
    return pairs[:limit][::-1], (scan_truncated or len(pairs) > limit)


def _perf_window_item(row, m):
    """趋势数据池的单个 item（V4.1，纯函数可直测）：只含计数、epoch 毫秒与身份枚举；
    行上首字时刻非有限或 ≤0 一律 null（与 ttft 只认 >0 同纪律）。baseline 由调用方按
    as-of 语义另算后补上。"""
    ft = row.get("first_token_at")
    if ft is not None and not (_is_finite_num(ft) and ft > 0):
        ft = None
    return {"id": row.get("id"), "at": m["completed_at"], "turn_id": row.get("turn_id"),
            "provider_id": row.get("provider_id"), "model_id": row.get("model_id"),
            "window_from": m["window_from"], "tps": m["tps"], "ttft_ms": m["ttft_ms"],
            "gen_ms": m["gen_ms"], "output_tokens": m["output_tokens"], "e2e_ms": m["e2e_ms"],
            "first_token_at": ft}


def _perf_asof_baseline(at_ms, samples):
    """单个 item 的 as-of 基线块（V4.1，纯函数可直测）：samples 是同可比组的
    (completed_at, tps, ttft_ms) 样本，只取 [at − 7 天, at] 窗口内的行——含上界（该
    请求自己参与），该请求之后才完成的样本绝不参与；门槛与顶层 baseline 一致
    （tps P50 与 ttft P50 需 ≥10、ttft P90 需 ≥50），不足显式 null，不拿别的组顶替。"""
    lo = at_ms - 7 * _PERF_DAY_MS
    tps_vals = sorted(tps for t, tps, _ in samples if lo <= t <= at_ms)
    ttft_vals = sorted(ttft for t, _, ttft in samples if lo <= t <= at_ms and ttft is not None)
    return {"n": len(tps_vals),
            "tps_p50": _perf_nearest_rank(tps_vals, 50, min_n=10),
            "ttft_p50": _perf_nearest_rank(ttft_vals, 50, min_n=10),
            "ttft_p90": _perf_nearest_rank(ttft_vals, 90, min_n=50)}


def _perf_baseline_group_plan(pairs, max_groups):
    """as-of 基准的组配额（V4.1，纯函数可直测）：只有最近出现过的 max_groups 个可比组
    逐组查询（一次 snapshot 至多这么多次基线查询），其余组不查、其 item 的 baseline 全空。
    pairs = [(组键, item 的 completed_at), ...]（旧 -> 新）。「最近」按该组在窗口内最新一条
    请求的完成时刻算、新的在前——最新请求所在的组一定在配额内（用户刚切换到的模型拿得到
    基准），被让出的是早已不再用的组；时刻相同的组按首次出现的先后。返回 {组键: (该组
    最早 at, 该组最晚 at)}：最早 at - 7 天是查询下界，最晚 at（含）是查询上界，该组任何
    item 的 as-of 窗口都落在两界之内。"""
    span = {}
    for key, at_ms in pairs:
        lo, hi = span.get(key, (at_ms, at_ms))
        span[key] = (lo, at_ms if at_ms > hi else hi)
    newest_first = sorted(span, key=lambda k: span[k][1], reverse=True)   # sorted 稳定：同刻按首次出现序
    return {k: span[k] for k in newest_first[:max_groups]}


def _perf_tables(session):
    """库内实际存在的表名集合（经 session.read 的 SELECT 探测；PRAGMA 不在 read
    白名单内，列探测走 _perf_columns 的严格连接）。"""
    try:
        return {r["name"] for r in session.read(
            "select name from sqlite_master where type='table' and name not like 'sqlite_%'")}
    except sqlite3.Error:
        return set()


def _perf_columns(con, table):
    """表的实际列名集合（PRAGMA table_info 经严格连接直查，可选列守卫与既有
    _turn_rows/_error_summary 同款纪律；table 来自探测结果，非外部输入）。"""
    try:
        return {r[1] for r in con.execute("PRAGMA table_info(%s)" % (table,)).fetchall()}
    except sqlite3.Error:
        return set()


def _perf_features(session):
    """逐特性五态表（冻结 §1.1）：全部按实际探测的表与列（dependencies/running_*/
    approval_history 还要数行）算出，不写死。running_turn_rows 用「有没有完成时刻
    为空的轮行」如实探测——请求与轮只有完成才落库，所以事实上是 unsupported；
    approval_history 同理（历史库的审批状态只有「无」）。"""
    con = session._con
    tables = _perf_tables(session)
    mu = _perf_columns(con, "model_usage") if "model_usage" in tables else set()
    tu = _perf_columns(con, "tool_usage") if "tool_usage" in tables else set()
    sc = _perf_columns(con, "session") if "session" in tables else set()

    def has_row(table, cond="1"):
        try:
            return bool(session.read("select 1 from %s where %s limit 1" % (table, cond)))
        except sqlite3.Error:
            return False

    link_tables = ("session_task_link", "workflow_activity", "dwf_event")
    features = {
        "request_window": "supported" if _PERF_REQUEST_WINDOW_COLS <= mu else "unsupported",
        "request_tps": "supported" if (_PERF_REQUEST_WINDOW_COLS | {"output_tokens"}) <= mu
        else "unsupported",
        "ttft": "partial" if "time_to_first_token_ms" in mu else "unsupported",
        "tool_intervals": "unsupported" if "tool_usage" not in tables
                          else ("supported" if "completed_at" in tu else "partial"),
        "agent_tree": "supported" if "parent_id" in sc else "unsupported",
        "dependencies": "supported" if (set(link_tables) <= tables
                                        and any(has_row(t) for t in link_tables))
                        else "unsupported",
        "retry_events": "partial" if "retry_count" in mu else "unsupported",
        "error_class": "supported" if "error_type" in mu else "unsupported",
        "context": "supported" if {"input_tokens", "cache_read_input_tokens",
                                   "cache_creation_input_tokens"} <= mu else "unsupported",
        "approval_history": "supported" if ("approval_status" in tu
                                            and has_row("tool_usage", "approval_status is not null"
                                                        " and approval_status not in ('', 'none')"))
                            else "unsupported",
        "route_identity": "supported" if mu & {"route_id", "route", "base_url", "endpoint_id"}
                          else "unsupported",
        "goal_state": "supported" if "session_target" in tables else "unsupported",
        "running_turn_rows": "supported" if ("turn_usage" in tables
                                             and has_row("turn_usage", "completed_at is null"))
                             else "unsupported",
        "running_tool_rows": "unsupported",
    }
    if "tool_usage" in tables:
        conds = []
        if "completed_at" in tu:
            conds.append("completed_at is null")
        if "status" in tu:
            conds.append("status = 'running'")
        if any(has_row("tool_usage", cond) for cond in conds):
            features["running_tool_rows"] = "supported"
    return features


def _perf_open(context):
    """严格只读打开（capability gate 拒绝映射为 UNSUPPORTED，不落 INVALID_REQUEST）。"""
    try:
        return open_context(context)
    except ValueError as exc:
        raise PerfFailure("UNSUPPORTED", str(exc))


def _perf_caps(context):
    """perf caps（冻结 §1.1）：data_read 取 adapter_capabilities 的实际值，features
    现场探测；ops 列出本宿主支持的 op（P1 不做 WB 的请求级明细，WB 只有 caps）。"""
    caps = adapter_capabilities(context.data_host_id)
    session = _perf_open(context)
    try:
        features = _perf_features(session)
    finally:
        session.close()
    # P2：ops 如实广告本宿主支持的查询操作（WB 仍只有 caps；快照必需列缺失时 snapshot/查询族降级为 unsupported，由各自 op 的门裁决）
    ops = ["caps"] if context.data_host_id == HOST_WORKBUDDY else ["caps", "snapshot", "recent"]
    if context.data_host_id != HOST_WORKBUDDY:
        ops += ["requests", "history", "trace", "models", "overview", "diagnostics"]
    return {"v": 1, "ok": True, "op": "caps", "host": context.data_host_id,
            "source_key": _perf_source_key(context),
            "capability": {"data_read": caps["data_read"], "features": features},
            "ops": ops}


def _perf_main_condition(is_child):
    """主请求的 query_source 条件（冻结 §1.2）：父会话 NULL 或 main_turn（NULL 是旧宿主
    迁移来的历史主请求，语义等同但绝不归并改写）；子会话 NULL、subagent、workflow_child。"""
    if is_child:
        return "(query_source is null or query_source in ('subagent', 'workflow_child'))"
    return "(query_source is null or query_source = 'main_turn')"


def _perf_request_columns(mu_cols):
    """主请求扫描列（可选列按 PRAGMA 探测后加入，缺列由 _perf_request_metrics 的
    .get 降级：retry_count→0、error_type→null）。"""
    want = ("id", "turn_id", "query_source", "provider_id", "model_id", "status", "started_at",
            "first_token_at", "completed_at", "time_to_first_token_ms", "output_tokens",
            "reasoning_tokens", "retry_count", "error_type")
    return [c for c in want if c in mu_cols]


def _perf_scan_requests(session, session_id, is_child, mu_cols):
    """有界回看的主请求行：completed_at 降序最多 上限+1 条（多取 1 条只为判定截断），
    供 latest／trend／顶层 coverage 共用。"""
    cols = _perf_request_columns(mu_cols)
    if not cols:
        return []
    sql = ("select %s from model_usage where session_id = ? and %s order by completed_at desc"
           " limit ?" % (", ".join(cols), _perf_main_condition(is_child)))
    return session.read(sql, (session_id, _PERF_SCAN_LIMIT + 1), limit=_PERF_SCAN_LIMIT + 1)


def _perf_turn_block(turn, requests, tools, covers, subs=(), macc=None):
    """轮块（冻结 §1.2 turn）：扫线 composition + 覆盖。该轮请求数与工具数里，缺起止、
    负值哨兵、end<start、越出轮墙钟的计入 excluded_by_reason（每行只记第一个成立的
    原因），请求无生成窗口记 missing_generation_window；partial 只在缺端点/负值/反向/
    越界/轮墙钟缺失时为真，仅「无生成窗口」不置 partial（冻结 §1.3 留给实现钉住的
    定义）。跨度裁剪到墙钟内再进扫线；六桶之和恒等于墙钟。
    V4.4 另增轮级统计（只增不改）：req_eligible＝纯请求的有效速度样本数
    （coverage.eligible 是扫线口径、含工具行，两者语义不同）；speed_output_tokens／
    speed_gen_ms＝轮均加权速度的分子分母（样本＝_perf_request_metrics 判定的有效
    请求，资格规则不另立，分子分母同一集合）；total_output_tokens＝全部请求行的
    输出合计；weighted_tps＝分子÷分母；min_tps／max_tps＝轮内速度波动（V4.4 §12.1
    只进 Hover，不进主图纵轴）；ttft_p50＝轮内首字中位；models＝已观测请求按
    provider/model 计数（首次出现序，未知身份显式 null）；preview＝有界逐次预览
    （_perf_turn_preview，超界走 perf-requests 按需查）。数值缺失一律显式 null。
    subs＝归属到本轮的子代理请求（UA3.2 权威链确认的子会话行；2026-12-14 用户定）：
    速度/输出/模型/逐次预览含子（preview 行带 "sub": True 标记），扫线 composition 与
    墙钟保持主线程口径——子请求与主线程并行跑，混进互斥构成会撑破「六桶之和＝墙钟」。
    V4.5 只增不改：model_stats＝按模型的 requests／eligible／output_tokens／gen_ms
    （_perf_model_add，与 models[].n、轮级分子分母同一条有效请求流；每轮 ≤12 组，超出折入
    other 并标 model_stats_folded）；macc 给了就把本轮的累加器并进去（范围级合计用，轮块只算
    一次所以只并一次）。轮被读取预算截断时这些数字同样只覆盖传进来的行。"""
    st, ct = turn.get("started_at"), turn.get("completed_at")
    wall_ok = (st is not None and ct is not None and _is_finite_num(st) and _is_finite_num(ct)
               and st >= 0 and ct >= st)
    lo, hi = (st, ct) if wall_ok else (0, 0)
    excluded = {}
    eligible = 0
    spans = []
    req_eligible = 0
    spd_out = 0
    spd_gen = 0
    total_out = 0
    tps_vals = []
    ttft_vals = []
    models = {}
    preview_rows = []

    def check_span(start, end):
        if start is None or end is None:
            return "missing_endpoint"
        if start < 0 or end < 0:
            return "negative_span"
        if end < start:
            return "inverted_span"
        if wall_ok and (start >= hi or end <= lo):
            return "outside_wall"
        return None

    for row in requests:
        rst, rft, rct = row.get("started_at"), row.get("first_token_at"), row.get("completed_at")
        reason = check_span(rst, rct)
        if reason is not None:
            excluded[reason] = excluded.get(reason, 0) + 1
            continue
        m = _perf_request_metrics(row, covers)
        # V4.4 轮级统计的观测面（models/total_output/preview）先于资格门：无生成窗口、
        # 未完成的请求也是真实请求，照常计入分布、总量与逐次预览（速度字段显式 null）
        out = row.get("output_tokens")
        if out is not None and _is_finite_num(out) and out >= 0:
            total_out += out
        _perf_model_add(models, (row.get("provider_id"), row.get("model_id")), m)
        preview_rows.append({"id": m["id"], "at": m["completed_at"], "status": m["status"],
                             "provider_id": m["provider_id"], "model_id": m["model_id"],
                             "tps": m["tps"], "ttft_ms": m["ttft_ms"], "gen_ms": m["gen_ms"],
                             "output_tokens": m["output_tokens"]})
        gen = m["gen_ms"]
        if gen is None:
            excluded["missing_generation_window"] = excluded.get("missing_generation_window", 0) + 1
            continue
        eligible += 1
        if wall_ok:
            if rft is not None and rft > rst:   # 等待段只在首字晚于开始时存在
                spans.append({"category": "waiting", "start": rst, "end": rft})
            spans.append({"category": "generation", "start": rct - gen, "end": rct})
        if m["eligible"]:   # 速度统计用 metrics 的资格（含 no_output/not_completed 门），比扫线严
            req_eligible += 1
            spd_out += m["output_tokens"]
            spd_gen += m["gen_ms"]
            tps_vals.append(m["tps"])
            if m["ttft_ms"] is not None:
                ttft_vals.append(m["ttft_ms"])
    for row in tools:
        reason = check_span(row.get("started_at"), row.get("completed_at"))
        if reason is not None:
            excluded[reason] = excluded.get(reason, 0) + 1
            continue
        eligible += 1
        if wall_ok:
            spans.append({"category": "tool", "start": row["started_at"], "end": row["completed_at"]})
    n_sub = 0
    sub_excluded = {}
    for row in subs:
        rst, rct = row.get("started_at"), row.get("completed_at")
        reason = check_span(rst, rct)   # 子请求同样守墙钟纪律；越界单独记账（审查 MAJOR-N2：
        if reason is not None:          # 不进主扫线 excluded、不置 partial——构成数值没变，
            sub_excluded[reason] = sub_excluded.get(reason, 0) + 1   # 「部分请求缺起止」的提示会失实）
            continue
        n_sub += 1
        m = _perf_request_metrics(row, covers)
        out = row.get("output_tokens")
        if out is not None and _is_finite_num(out) and out >= 0:
            total_out += out
        _perf_model_add(models, (row.get("provider_id"), row.get("model_id")), m)
        preview_rows.append({"id": m["id"], "at": m["completed_at"], "status": m["status"],
                             "provider_id": m["provider_id"], "model_id": m["model_id"],
                             "tps": m["tps"], "ttft_ms": m["ttft_ms"], "gen_ms": m["gen_ms"],
                             "output_tokens": m["output_tokens"], "sub": True})
        gen = m["gen_ms"]
        if gen is None:   # 与主行同款：缺生成窗口单独记（记在子账本，不动主扫线口径）
            sub_excluded["missing_generation_window"] = sub_excluded.get("missing_generation_window", 0) + 1
            continue
        if m["eligible"]:   # 轮均速度含子（token 加权同一集合）；不进扫线、不占墙钟
            req_eligible += 1
            spd_out += m["output_tokens"]
            spd_gen += m["gen_ms"]
            tps_vals.append(m["tps"])
            if m["ttft_ms"] is not None:
                ttft_vals.append(m["ttft_ms"])
    composition = _perf_composition(spans, (st, ct)) if wall_ok else None
    partial = (not wall_ok) or any(k in excluded for k in
                                   ("missing_endpoint", "negative_span", "inverted_span",
                                    "outside_wall"))
    preview_rows.sort(key=lambda r: (r["at"] if r["at"] is not None else 0, 1 if r.get("sub") else 0))   # 主+子按完成时刻合流（同刻主前子后）；主行原本即升序，稳定排序不改既有次序
    preview, preview_truncated = _perf_turn_preview(preview_rows)
    models_sorted = sorted(((k, v[0]) for k, v in models.items()), key=lambda kv: (-kv[1], repr(kv[0])))
    models_out = [{"provider_id": k[0], "model_id": k[1], "n": n} for k, n in models_sorted[:8]]
    if len(models_sorted) > 8:
        models_out.append({"provider_id": None, "model_id": "other", "n": sum(n for _, n in models_sorted[8:])})   # 病态多模型有界（R2-P2：32KiB 信封预算）
    model_stats, stats_folded = _perf_model_stats_out(models, _PERF_MODEL_STATS_TURN_MAX)
    if macc is not None:
        _perf_model_merge(macc, models)
    blk = {"turn_id": turn.get("turn_id"), "started_at": st, "completed_at": ct,
            "wall_ms": (ct - st) if wall_ok else None, "status": turn.get("status"),
            "requests": turn.get("model_request_count") or 0,
            "sub_requests": n_sub, "sub_excluded_by_reason": sub_excluded,
            "retries": turn.get("model_retry_count") or 0,
            "tools": turn.get("tool_call_count") or 0,
            "tool_errors": turn.get("tool_error_count") or 0,
            "composition": composition,
            "coverage": {"eligible": eligible, "excluded_by_reason": excluded, "partial": partial},
            "req_eligible": req_eligible,
            "speed_output_tokens": spd_out, "speed_gen_ms": spd_gen,
            "total_output_tokens": total_out,
            "weighted_tps": (round(spd_out * 1000.0 / spd_gen, 1) if spd_gen > 0 else None),
            "min_tps": (min(tps_vals) if tps_vals else None),
            "max_tps": (max(tps_vals) if tps_vals else None),
            "ttft_p50": _perf_nearest_rank(sorted(ttft_vals), 50),
            "models": models_out,
            "model_stats": model_stats,
            "preview": preview, "preview_truncated": preview_truncated}
    if stats_folded:
        blk["model_stats_folded"] = True
    return blk


def _perf_turn_preview(rows):
    """轮内逐次预览（V4.4 §19.1 确定性摘要）：rows 已按 completed_at 升序（调用方的
    SQL 序）。保留首条、末条、最低速、最高速、模型切换首条（与前一条 provider/model
    不同的第一条），去重保序；超上限只留靠后的样本（最新状态优先），truncated 如实
    标记——预览不冒充全量，全量走 perf-requests 按需查询。"""
    if not rows:
        return [], False
    n = len(rows)
    keep = {0, n - 1}
    lo_i = hi_i = None
    for i, r in enumerate(rows):
        if r.get("tps") is None:
            continue
        if lo_i is None or r["tps"] < rows[lo_i]["tps"]:
            lo_i = i
        if hi_i is None or r["tps"] > rows[hi_i]["tps"]:
            hi_i = i
    if lo_i is not None:
        keep.add(lo_i)
        keep.add(hi_i)
    for i in range(1, n):
        if (rows[i].get("provider_id"), rows[i].get("model_id")) != (
                rows[i - 1].get("provider_id"), rows[i - 1].get("model_id")):
            keep.add(i)
    if n <= _PERF_TURN_PREVIEW_LIMIT:
        return list(rows), False   # 行数在预览预算内：全量保留（下钻小轮要看到每个请求点）
    order = sorted(keep)
    if len(order) > _PERF_TURN_PREVIEW_LIMIT:
        order = order[-_PERF_TURN_PREVIEW_LIMIT:]   # 超上限只留靠后的样本（最新状态优先）
    return [rows[i] for i in order], True   # n 超过预算即如实标记：预览不冒充全量


def _perf_bucket_sub_span(span_ms):
    """桶内细分粒度（HUD 气泡迷你图，2026-12-11）：日桶→小时，小时桶→5 分钟。"""
    return 3600000 if span_ms >= _PERF_DAY_MS else 300000


def _perf_bucket_new(from_ms, span_ms):
    """时间桶累加器（V4.4 §10）：from_ms/until_ms 是 UTC epoch 界（本地日界由调用方
    按 tz 偏移折算后传入）；requests＝已观测请求数，eligible/out/gen_ms 只累计有效
    速度样本（资格＝_perf_request_metrics，分子分母同一集合）；models 一律累计，
    输出时始终带出（此前只在多模型时出——HUD 气泡要显示模型行，单模型也得知道是谁）；
    subs＝桶内细分槽（槽号→有效样本的 out/gen_ms），供气泡迷你图画这一时段内的走势。"""
    return {"from_ms": from_ms, "span_ms": span_ms, "until_ms": from_ms + span_ms,
            "requests": 0, "eligible": 0, "out": 0, "gen_ms": 0, "models": {}, "subs": {}}


def _perf_bucket_add(bucket, m, local_ct=None):
    """local_ct＝本地时区的 epoch 毫秒（completed_at + tz 偏移）；给了才累计细分槽。"""
    bucket["requests"] += 1
    if m["eligible"]:
        bucket["eligible"] += 1
        bucket["out"] += m["output_tokens"]
        bucket["gen_ms"] += m["gen_ms"]
        if local_ct is not None:
            k = (local_ct % bucket["span_ms"]) // _perf_bucket_sub_span(bucket["span_ms"])
            s = bucket["subs"].get(k)
            if s is None:
                s = bucket["subs"][k] = {"out": 0, "gen_ms": 0}
            s["out"] += m["output_tokens"]
            s["gen_ms"] += m["gen_ms"]
    key = (m["provider_id"], m["model_id"])
    bucket["models"][key] = bucket["models"].get(key, 0) + 1


def _perf_models_out(models, requests):
    """桶的模型明细：按请求数降序最多 4 个，其余并入 models_other_n。"""
    items = sorted(models.items(), key=lambda kv: (-kv[1], repr(kv[0])))[:4]
    known = 0
    models_out = []
    for key, n in items:
        known += n
        models_out.append({"provider_id": key[0], "model_id": key[1], "n": n})
    out = {"models": models_out}
    if known < requests:
        out["models_other_n"] = requests - known
    return out


def _perf_samples_out(from_ms, span_ms, subs):
    """桶内细分速度序列：只出有速度样本的槽（空槽不补零，渲染端按时间留空档）。"""
    sub = _perf_bucket_sub_span(span_ms)
    out = []
    for k in sorted(subs):
        s = subs[k]
        if s["gen_ms"] > 0:
            out.append({"from_ms": from_ms + k * sub,
                        "weighted_tps": round(s["out"] * 1000.0 / s["gen_ms"], 1)})
    return out


def _perf_bucket_out(bucket, as_of):
    out = {"from_ms": bucket["from_ms"], "until_ms": bucket["until_ms"],
           "requests": bucket["requests"], "eligible": bucket["eligible"],
           "output_tokens": bucket["out"], "gen_ms": bucket["gen_ms"],
           "weighted_tps": (round(bucket["out"] * 1000.0 / bucket["gen_ms"], 1)
                            if bucket["gen_ms"] > 0 else None),
           "ongoing": bucket["until_ms"] > as_of}
    out.update(_perf_models_out(bucket["models"], bucket["requests"]))
    samples = _perf_samples_out(bucket["from_ms"], bucket["span_ms"], bucket["subs"])
    if samples:
        out["samples"] = samples
    return out


def _perf_session_buckets(session, session_id, is_child, mu_cols, covers, as_of, tz_offset_min):
    """会话作用域的时间桶（V4.4 §10）：近 30 个自然日的日桶＋今天本地 00:00 起的
    小时桶。归属＝(completed_at + tz偏移) 整除——固定偏移口径，夏令时切换日的 23/25
    小时与重复本地小时按 §10.1 的降级口径声明（UI 侧说明），不做历史时区日历；
    速度样本与资格同 _perf_request_metrics（规则不另立）；空桶不输出（渲染端按时间
    轴补位、断线不补零）；行扫描上限 _PERF_BUCKET_SCAN_MAX，触顶 truncated。"""
    cols = _perf_request_columns(mu_cols)
    if not cols:
        return {"hours": [], "days": [], "truncated": False}
    lo = as_of - _PERF_BUCKET_DAYS * _PERF_DAY_MS
    sql = ("select %s from model_usage where session_id = ? and completed_at is not null"
           " and completed_at >= ? and %s order by completed_at limit ?"
           % (", ".join(cols), _perf_main_condition(is_child)))
    rows = session.read(sql, (session_id, lo, _PERF_BUCKET_SCAN_MAX + 1),
                        limit=_PERF_BUCKET_SCAN_MAX + 1)
    truncated = len(rows) > _PERF_BUCKET_SCAN_MAX
    rows = rows[:_PERF_BUCKET_SCAN_MAX]
    tz = tz_offset_min * 60000
    day0 = (as_of + tz) // _PERF_DAY_MS * _PERF_DAY_MS - tz      # 本地今天 00:00（epoch）
    days0 = day0 - (_PERF_BUCKET_DAYS - 1) * _PERF_DAY_MS
    hmap, dmap = {}, {}
    for row in rows:
        ct = row.get("completed_at")
        if not (_is_finite_num(ct) and ct >= 0):
            continue
        m = _perf_request_metrics(row, covers)
        local_ct = int(ct) + tz
        if local_ct >= day0:
            hk = local_ct // 3600000
            b = hmap.get(hk)
            if b is None:
                b = hmap[hk] = _perf_bucket_new(hk * 3600000 - tz, 3600000)
            _perf_bucket_add(b, m, local_ct)
        dk = local_ct // _PERF_DAY_MS
        b = dmap.get(dk)
        if b is None:
            b = dmap[dk] = _perf_bucket_new(dk * _PERF_DAY_MS - tz, _PERF_DAY_MS)
        _perf_bucket_add(b, m, local_ct)
    hours = [_perf_bucket_out(b, as_of) for _, b in sorted(hmap.items()) if b["from_ms"] >= day0]
    days = [_perf_bucket_out(b, as_of) for _, b in sorted(dmap.items()) if b["from_ms"] >= days0]
    return {"hours": hours, "days": days, "truncated": truncated}


def _perf_snapshot_prologue(context, session_id):
    """snapshot／recent 共用的打开与扫线段（冻结 §1.2 前半）：严格 reader、必需列门、
    父子会话判定、first-token 覆盖规则、500 行扫线、顶层 coverage 与最近终态主请求。
    返回 dict（session/con/as_of/tables/mu_cols/is_child/covers/scanned/metrics_list/
    coverage/latest/latest_m）；调用方负责 session.close()。"""
    session = _perf_open(context)
    con = session._con
    as_of = int(time.time() * 1000)
    tables = _perf_tables(session)
    mu_cols = _perf_columns(con, "model_usage")
    missing_window = (_PERF_REQUEST_WINDOW_COLS | _PERF_SNAPSHOT_COLS) - mu_cols
    if missing_window:   # 缺表或缺列：明确不支持（与 caps 的 request_window 同门），不出半份数据
        session.close()
        raise PerfFailure("UNSUPPORTED", "model_usage lacks columns required by snapshot: %s"
                          % ", ".join(sorted(missing_window)))
    sess_cols = _perf_columns(con, "session")
    parent_id = None
    if "session" in tables and "parent_id" in sess_cols:
        rows = session.read("select parent_id from session where id = ?", (session_id,))
        parent_id = rows[0]["parent_id"] if rows else None
    is_child = parent_id is not None
    covers = frozenset()
    if _query_first_token_cover_rules is not None:
        try:
            covers = _provider_first_token_cover_rules(con)
        except sqlite3.Error:
            covers = frozenset()
    scanned = _perf_scan_requests(session, session_id, is_child, mu_cols)
    truncated = len(scanned) > _PERF_SCAN_LIMIT
    scanned = scanned[:_PERF_SCAN_LIMIT]
    metrics_list = [_perf_request_metrics(r, covers) for r in scanned]

    # 顶层 coverage：total=为趋势与最近请求扫描的行数；partial 只看数据损坏
    # （缺端点/负值/反向），普通资格排除（无窗口/无输出/未完成）不算 partial
    eligible_n = 0
    excluded = {}
    partial = False
    times = []
    for row, m in zip(scanned, metrics_list):
        ct, st_ = row.get("completed_at"), row.get("started_at")
        if ct is not None and _is_finite_num(ct) and ct >= 0:
            times.append(ct)
        if m["ineligible_reason"] is not None:
            excluded[m["ineligible_reason"]] = excluded.get(m["ineligible_reason"], 0) + 1
        else:
            eligible_n += 1
        if ((ct is None and row.get("status") in _PERF_TERMINAL_STATUS)
                or (ct is not None and not (_is_finite_num(ct) and ct >= 0))
                or (st_ is not None and not (_is_finite_num(st_) and st_ >= 0))):
            partial = True
    coverage = {"eligible": eligible_n, "total": len(scanned), "excluded_by_reason": excluded,
                "from_ms": min(times) if times else None,
                "to_ms": max(times) if times else None,
                "partial": partial, "truncated": truncated}

    # 最近终态主请求（completed/error/cancelled 都算，completed_at 降序取 1）
    latest = latest_m = None
    for row, m in zip(scanned, metrics_list):
        if row.get("completed_at") is None or row.get("status") not in _PERF_TERMINAL_STATUS:
            continue
        latest, latest_m = row, m
        break
    return {"session": session, "con": con, "as_of": as_of, "tables": tables,
            "mu_cols": mu_cols, "is_child": is_child, "covers": covers,
            "scanned": scanned, "metrics_list": metrics_list, "coverage": coverage,
            "latest": latest, "latest_m": latest_m}


def _perf_session_counts(session, session_id, is_child):
    """会话计数（snapshot/recent 共用）：主请求总数与已终态主轮数（按主请求的
    distinct turn_id 数，进行中的请求不成行，completed_at 为空的坏行不算终态轮）。"""
    req_count = turn_count = 0
    try:
        req_count = session.read("select count(*) as n from model_usage where session_id = ?"
                                 " and %s" % _perf_main_condition(is_child),
                                 (session_id,))[0]["n"]
        turn_count = session.read(
            "select count(distinct turn_id) as n from model_usage where session_id = ?"
            " and turn_id is not null and completed_at is not null and status != 'running'"
            " and %s" % _perf_main_condition(is_child), (session_id,))[0]["n"]
    except sqlite3.Error:
        pass
    return req_count, turn_count


def _perf_turn_sub_map(con, sid, turn_ids):
    """轮池的子代理归属（2026-12-14 用户定：最近轮含子代理；链路＝UA3.2 权威链复用）：
    _agent_turn_links 的候选里，子会话全部工具回执都只指向同一个父轮（tset=={tid}）且
    确是本会话直子（session.parent_id=sid）才算确认归属——复用冲突（SendMessage 恢复等
    多轮子会话）不归属任何轮，与 UA3.2 的 coverage 口径一致。返回 ({turn_id: [子会话id]},
    capable)；schema 缺列/查询失败 → ({}, False)（消费端静默回退纯主线程，与 UA 同纪律）。
    先从链路候选筛出「唯一指向本批轮次」的子会话，再只对这些候选验证 parent_id（审查
    MAJOR 修复：旧实现对全体直子做无序 LIMIT 截断——直子超过上限时最早 200 个旧子占满
    名额、最新 20 轮刚派出的子代理静默丢失）。确认归属子集仍守 ≤_UD_UA_CHILD_MAX 上界
    （超出整体不归属，与 UA 的 children-unconfirmed 同语义），病态会话撑不爆 IN 列表。
    database is locked 透传：查询族（perf query）外层有整体忙锁重试；snapshot/recent 走
    单发（链路自身吞锁、静默回退纯主线程，与 UA 的 unavailable 同观感）。其余 schema/查询
    异常同样静默回退。"""
    try:
        if not turn_ids:
            return {}, True
        if not _tool_usage_turn_capable(con):
            return {}, False
        prow = con.execute("SELECT parent_id FROM session WHERE id=?", (sid,)).fetchone()
        if prow and prow[0] is not None:
            return {}, True   # HUD 挂在子会话上：不再向下并孙行（与轮池的 is_child 门同口径，审查 MINOR-N3）
        cand, capable = _agent_turn_links_hot(con, sid)
        if not capable or not cand:
            return {}, capable
        want = {str(t) for t in turn_ids}   # 链路的 turn_id 一律 str（_agent_turn_links 同款）
        cands = sorted(child for child, tset in cand.items()
                       if len(tset) == 1 and next(iter(tset)) in want)
        if not cands:
            return {}, True
        if len(cands) > _UD_UA_CHILD_MAX:
            return {}, True   # 超帽：整体不归属（bounded IN 纪律），与 UA 的 children-unconfirmed 同语义
        qmarks = ", ".join("?" * len(cands))
        confirmed = {r[0] for r in con.execute(
            "SELECT id FROM session WHERE parent_id=? AND id IN (%s)" % qmarks,
            [sid] + cands)}
        out = {}
        for child in cands:
            if child not in confirmed:
                continue   # parent_id 不指向本会话：畸形 childSessionId，不入轮（UA 同款守卫）
            out.setdefault(str(next(iter(cand[child]))), []).append(child)
        for tid in out:
            out[tid].sort()
        return out, True
    except sqlite3.OperationalError as exc:
        if "database is locked" in str(exc):
            raise   # 忙锁交给 _perf_cli 的整体重试，不静默吞
        return {}, False
    except sqlite3.Error:
        return {}, False


def _perf_turns_section(session, con, tables, session_id, is_child, covers, mu_cols):
    """snapshot／recent 共用的轮次段：最近完成轮块 + 最近 ≤20 个完成轮池。
    每轮独立预算（§F02）：窗口函数按 turn_id 分区取每轮升序前 1000（SQLite <3.25
    回退有界逐轮），超大轮次不再挤占其它轮次；截断用宿主真实数量如实披露
    （reqs_truncated/tools_truncated）。返回 (turn, turns, macc, last_model)：macc＝轮池
    入选轮的按模型累加器（V4.5 范围级 model_stats，每轮只并一次）；last_model＝最新一个有
    主请求的轮里最后一条主请求的 {provider_id, model_id}（按完成时刻，不取子代理），没有为 None。"""
    # 最近终态轮：turn_usage 里 completed_at 非空的最近一条（请求与轮都是完成才落库）
    turn = None
    turns = []
    macc = {}   # V4.5：轮池入选轮的按模型累加器（范围级 model_stats 的数据源）
    trows, pool_reqs = [], {}   # turn_usage 表缺席时保持空：last_model 落 None，由调用方回退 latest_request
    if "turn_usage" in tables:
        tu_cols = _perf_columns(con, "turn_usage")
        want = ("turn_id", "status", "started_at", "completed_at", "model_request_count",
                "model_retry_count", "tool_call_count", "tool_error_count")
        tcols = [c for c in want if c in tu_cols]
        if {"turn_id", "started_at", "completed_at"} <= set(tcols):

            blocks = {}

            def turn_block(turn_row):
                # 一个轮行 → 轮块：请求与工具各 ≤1000 行（每轮独立预算），时间归因公式与
                # 顶层 turn 完全一致；同一轮只算一次（顶层 turn 那一轮在耗时构成池里复用，
                # 不重复查询）。截断披露只认探测（R2-P3 注释对齐）：读满预算仍不够＝截断。
                if turn_row["turn_id"] in blocks:
                    return blocks[turn_row["turn_id"]]
                # G03：读满预算+1 行作截断证据（第 1001 行只作探测，不入统计）；
                # 宿主计数不参与判定（可能含主条件外行，R1-P2 契约禁止据此虚报）。
                reqs_all = session.read(
                    "select %s from model_usage where session_id = ? and turn_id = ? and %s"
                    " order by completed_at, rowid limit 1001"
                    % (", ".join(_perf_request_columns(mu_cols)),
                       _perf_main_condition(is_child)), (session_id, turn_row["turn_id"]))
                req_trunc = len(reqs_all) > 1000
                reqs = reqs_all[:1000]
                tool_all = []
                if "tool_usage" in tables:
                    tt_cols = _perf_columns(con, "tool_usage")
                    want_t = ("tool_name", "status", "started_at", "completed_at")
                    tt_sel = [c for c in want_t if c in tt_cols]
                    if {"tool_name", "started_at", "completed_at"} <= set(tt_sel):
                        tool_all = session.read(
                            "select %s from tool_usage where session_id = ? and turn_id = ?"
                            " order by started_at, rowid limit 1001" % ", ".join(tt_sel),
                            (session_id, turn_row["turn_id"]))
                tool_trunc = len(tool_all) > 1000
                tool_rows = tool_all[:1000]
                blk = _perf_turn_block(turn_row, reqs, tool_rows, covers,
                                       subs=sub_rows_by_turn.get(str(turn_row["turn_id"]), []),
                                       macc=macc)
                # 截断只认探测（G03，R1 终审对齐）：读满 1001 必触发探测；读不满预算时宿主
                # 计数可能含主条件外行（R1-P2 契约）——不虚报，与池化路径同口径。
                blk["reqs_truncated"] = bool(req_trunc)
                blk["tools_truncated"] = bool(tool_trunc)
                blk["sub_truncated"] = bool(sub_probe.get(str(turn_row["turn_id"])))
                blocks[turn_row["turn_id"]] = blk
                return blocks[turn_row["turn_id"]]

            trows = session.read("select %s from turn_usage where session_id = ? and"
                                 " completed_at is not null order by completed_at desc"
                                 " limit %d" % (", ".join(tcols), _PERF_TURN_POOL_LIMIT),
                                 (session_id,))
            pool_ids = [r["turn_id"] for r in trows]
            # 子代理归属（2026-12-14 用户定：最近轮含子代理）：确认到具体父轮的子会话，
            # 其 subagent 请求进该轮的速度/输出/模型/逐次预览（_perf_turn_block 的 subs
            # 通道，preview 行带 sub 标记）；扫线 composition 与墙钟保持主线程口径。
            # 每子会话独立预算 1000（窗口函数 partition by session_id，同 §F02 纪律），
            # 第 1001 行只作截断证据；旧 SQLite 回退按轮 IN 查询（整轮合计 limit 1001 探测）。
            sub_map = {}
            if not is_child and pool_ids:
                sub_map, _sub_capable = _perf_turn_sub_map(con, session_id, pool_ids)
            sub_rows_by_turn = {}
            sub_probe = {}
            sub_children = sorted({c for kids in sub_map.values() for c in kids})
            child_turn = {c: tid for tid, kids in sub_map.items() for c in kids}
            if sub_children:
                sc_ph = ", ".join("?" * len(sub_children))
                if _perf_sqlite_window_ok():
                    # 流式消费（审查 MAJOR：一次物化 200 子 ×1001 行会突破内存红线）；预算两级：
                    # SQL 按子会话 rn≤1001（探测 1001），轮级合计再钳 1000（超出记 sub_truncated）。
                    # 旧 SQLite 回退分支是按轮合计 ≤1000——截断口径可能不同，仅影响无窗口函数的极旧宿主。
                    sub_stream = session.read_iter(
                        "select %s, __sid, __rn from (select %s, session_id as __sid,"
                        " rowid as __rid, row_number() over"
                        " (partition by session_id order by completed_at, rowid) as __rn"
                        " from model_usage where session_id in (%s)"
                        " and query_source in ('subagent','workflow_child'))"
                        " where __rn <= 1001 order by completed_at, __rid"
                        % (", ".join(_perf_request_columns(mu_cols)),
                           ", ".join(_perf_request_columns(mu_cols)), sc_ph),
                        tuple(sub_children), limit=None)
                    for r in sub_stream:
                        tid = child_turn.get(r["__sid"])
                        if tid is None:
                            continue
                        if r["__rn"] > 1000:
                            sub_probe[tid] = True   # 该子会话读满 1000：截断证据（按子会话预算），不入统计
                            continue
                        bucket = sub_rows_by_turn.setdefault(tid, [])
                        if len(bucket) < 1000:
                            bucket.append(r)
                        else:
                            sub_probe[tid] = True   # 该轮子行合计超预算：轮级截断证据，不入统计
                else:
                    for tid, kids in sub_map.items():
                        kph = ", ".join("?" * len(kids))
                        batch = session.read(
                            "select %s from model_usage where session_id in (%s)"
                            " and query_source in ('subagent','workflow_child')"
                            " order by completed_at, rowid limit 1001"
                            % (", ".join(_perf_request_columns(mu_cols)), kph), tuple(kids))
                        for r in batch[:1000]:
                            sub_rows_by_turn.setdefault(tid, []).append(r)
                        if len(batch) > 1000:
                            sub_probe[tid] = True
            if trows:
                turn = turn_block(dict(trows[0]))
            # 轮次池（V4.1 耗时构成池 → V4.4 轮次趋势）：最近 ≤20 个已完成轮（旧 → 新），
            # 直接从 turn_usage 取——不再从请求池反推（一轮多次请求时反推只覆盖少数轮，
            # 撑不起「最近 10 轮」的主图）；只给有完成轮行的轮（进行中或旧库不出块）。
            # WP03 N+1 批量化：明细原来每轮 2 查（10 轮 ≈20 查），收敛为请求/工具各一次
            # 批量 IN 查询＋Python 分组；组内仍取升序前 1000（与原每轮 limit 1000 同语义），
            # 全局上限 ≤20×1000 行有界；资格规则与互斥归因不变（仍走 _perf_turn_block）。
            pool_reqs = {}
            pool_tools = {}
            req_probe = {}     # N+1 截断探测（G03）：该轮读到过预算+1 的行
            tool_probe = {}
            # 每轮独立预算（§F02）：窗口函数按 turn_id 分区编号，每轮只取升序前 1000——
            # 一个超大轮次不再挤占其它轮次（旧的全局 LIMIT cap=轮数×1000 会被单轮吃光）。
            # 排序键 completed_at + rowid（同刻稳定）；G03 截断探测读第 1001 行（只作
            # 证据不入统计）；SQLite < 3.25（无窗口函数）回退有界逐轮查询（每轮各自
            # limit 1001，同样带探测）。
            if pool_ids:
                ph = ", ".join("?" * len(pool_ids))
                if _perf_sqlite_window_ok():
                    pool_req_rows = session.read(
                        "select %s, __rn from (select %s, rowid as __rid, row_number() over"
                        " (partition by turn_id order by completed_at, rowid) as __rn"
                        " from model_usage where session_id = ? and turn_id in (%s) and %s)"
                        " where __rn <= 1001 order by completed_at, __rid"
                        % (", ".join(_perf_request_columns(mu_cols)),
                           ", ".join(_perf_request_columns(mu_cols)), ph,
                           _perf_main_condition(is_child)),
                        (session_id,) + tuple(pool_ids))
                    for r in pool_req_rows:
                        if r["__rn"] <= 1000:
                            pool_reqs.setdefault(r["turn_id"], []).append(r)
                        else:
                            req_probe[r["turn_id"]] = True   # 第 1001 行：截断证据，不入统计
                else:
                    for tid in pool_ids:
                        batch = session.read(
                            "select %s from model_usage where session_id = ? and turn_id = ? and %s"
                            " order by completed_at, rowid limit 1001"
                            % (", ".join(_perf_request_columns(mu_cols)),
                               _perf_main_condition(is_child)), (session_id, tid))
                        for r in batch[:1000]:
                            pool_reqs.setdefault(r["turn_id"], []).append(r)
                        if len(batch) > 1000:
                            req_probe[tid] = True
                if "tool_usage" in tables:
                    tt_cols_b = _perf_columns(con, "tool_usage")
                    want_tb = ("turn_id", "tool_name", "status", "started_at", "completed_at")
                    tt_sel_b = [c for c in want_tb if c in tt_cols_b]
                    if {"tool_name", "started_at", "completed_at"} <= set(tt_sel_b):
                        if _perf_sqlite_window_ok():
                            pool_tool_rows = session.read(
                                "select %s, __rn from (select %s, rowid as __rid, row_number() over"
                                " (partition by turn_id order by started_at, rowid) as __rn"
                                " from tool_usage where session_id = ? and turn_id in (%s))"
                                " where __rn <= 1001 order by started_at, __rid"
                                % (", ".join(tt_sel_b), ", ".join(tt_sel_b), ph),
                                (session_id,) + tuple(pool_ids))
                            for r in pool_tool_rows:
                                if r["__rn"] <= 1000:
                                    pool_tools.setdefault(r["turn_id"], []).append(r)
                                else:
                                    tool_probe[r["turn_id"]] = True   # 第 1001 行：截断证据
                        else:
                            for tid in pool_ids:
                                batch = session.read(
                                    "select %s from tool_usage where session_id = ? and turn_id = ?"
                                    " order by started_at, rowid limit 1001" % ", ".join(tt_sel_b),
                                    (session_id, tid))
                                for r in batch[:1000]:
                                    pool_tools.setdefault(r["turn_id"], []).append(r)
                                if len(batch) > 1000:
                                    tool_probe[tid] = True

            def turn_block_fast(turn_row):
                tid = turn_row["turn_id"]
                if tid in blocks:
                    return blocks[tid]
                # 三类截断分立（G03）：请求扫描截断（聚合口径）/工具扫描截断（归因口径）/
                # 预览截断（展示口径）互不混用；N+1 探测行只作证据，宿主计数仅辅助对账
                blk = _perf_turn_block(turn_row, pool_reqs.get(tid, []),
                                       pool_tools.get(tid, []), covers,
                                       subs=sub_rows_by_turn.get(str(tid), []), macc=macc)
                blk["reqs_truncated"] = bool(req_probe.get(tid))
                blk["tools_truncated"] = bool(tool_probe.get(tid))
                blk["sub_truncated"] = bool(sub_probe.get(str(tid)))
                blocks[tid] = blk
                return blk

            turns = [turn_block_fast(dict(r)) for r in reversed(trows)]
            # 32KiB 信封预算（审查 MAJOR：20 轮 ×6 请求实测 54KiB 超约 22KiB）：最新
            # _PERF_TURN_PREVIEW_KEEP 个轮保留完整预览（气泡迷你图/快开下钻），更旧的轮
            # preview 置空并如实标 preview_truncated——逐次全量本就走 perf-requests 按需读。
            for rank, blk in enumerate(turns):
                if len(turns) - rank > _PERF_TURN_PREVIEW_KEEP and blk.get("preview"):
                    blk["preview"] = []   # turns 是旧 → 新：保留最新 KEEP 个，更旧的瘦身
                    blk["preview_truncated"] = True
    last_model = None   # trows 是新 → 旧：找第一个带主请求的轮；池内行按 (completed_at, rowid) 升序，末行即最后一条主请求
    for trow in trows:
        prows = pool_reqs.get(trow["turn_id"])
        if prows:
            last_model = {"provider_id": prows[-1].get("provider_id"), "model_id": prows[-1].get("model_id")}
            break
    return turn, turns, macc, last_model


def _perf_model_stats_block(macc, last_model, latest_m):
    """范围级 model_stats 的收尾（recent／snapshot 共用，V4.5）：条目超出上限折入 other 时才带
    model_stats_truncated；last_model 轮池给不出（没有完成轮）就回退最近终态主请求的身份，
    都没有是 None——只增键，不改既有输出。"""
    out, truncated = _perf_model_stats_out(macc, _PERF_MODEL_STATS_RANGE_MAX)
    data = {"model_stats": out}
    if truncated:
        data["model_stats_truncated"] = True
    lm = last_model
    if lm is None and latest_m is not None:
        lm = {"provider_id": latest_m.get("provider_id"), "model_id": latest_m.get("model_id")}
    data["last_model"] = lm
    return data


def _perf_snapshot(context, session_id, tz_offset_min=0):
    """perf snapshot（冻结 §1.2，整份输出有界且 ≤32KiB）：最近终态主请求、同可比组
    趋势（≤12 条）、最近终态轮的扫线构成、近 7 天全库基线（≤2 万样本）、近 7 天工具
    类别 P50 与会话计数。V4.1 另增两个只增不改的块：requests（跨模型趋势数据池，
    每条带 as-of 基线）与 turns（最近完成轮池）；V4.4 再增 buckets（会话作用域的
    近 30 天日桶＋今天小时桶，tz_offset_min 是渲染端本地时区偏移分钟）与轮级统计
    （req_eligible/weighted_tps/min_max/ttft_p50/models/preview，见 _perf_turn_block）。
    数值缺失一律显式 null。打开与扫线段与 recent 共用 _perf_snapshot_prologue。"""
    if context.data_host_id == HOST_WORKBUDDY:
        # P1 不做 WB 的请求级明细（冻结 §1.1）：fail-closed 明确「不支持」，不冒充数据。
        raise PerfFailure("UNSUPPORTED", "workbuddy does not support perf snapshot yet")
    p = _perf_snapshot_prologue(context, session_id)
    session = p["session"]
    try:
        con = p["con"]
        as_of = p["as_of"]
        tables = p["tables"]
        mu_cols = p["mu_cols"]
        is_child = p["is_child"]
        covers = p["covers"]
        scanned = p["scanned"]
        metrics_list = p["metrics_list"]
        coverage = p["coverage"]
        latest = p["latest"]
        latest_m = p["latest_m"]
        truncated = coverage["truncated"]

        # 趋势与基线共用「基准请求」：latest 可评就是它，否则取最近一条可评主请求
        def group_of(row, m):
            return (row.get("provider_id"), row.get("model_id"), m["window_from"],
                    _perf_source_bucket(row.get("query_source")))

        baseline_row = None
        if latest is not None and latest_m["eligible"]:
            baseline_row = latest
        else:
            for row, m in zip(scanned, metrics_list):
                if m["eligible"]:
                    baseline_row = row
                    break
        # 基线样本的会话条件（顶层基线与 V4.1 逐条 as-of 基线共用）：全部本地会话，
        # 父子会话各自的来源条件都认，同一 join 与同一批列
        cond = ("((s.parent_id is null and (m.query_source is null or"
                " m.query_source = 'main_turn')) or (s.parent_id is not null and"
                " (m.query_source is null or m.query_source in ('subagent',"
                " 'workflow_child'))))")
        trend = None
        baseline = {"window_days": 7, "n": 0, "truncated": False,
                    "ttft_ms": {"p50": None, "p90": None, "n": 0},
                    "tps": {"p50": None, "n": 0}}
        if baseline_row is not None:
            key = group_of(baseline_row, _perf_request_metrics(baseline_row, covers))
            same = [(r, m) for r, m in zip(scanned, metrics_list)
                    if m["eligible"] and group_of(r, m) == key]
            recent = same[:12]
            trend = {"n": len(recent), "comparable": len(recent) >= 2,
                     "group": {"provider_id": key[0], "model_id": key[1],
                               "window_from": key[2], "source": key[3]},
                     # 总控补充：HUD 主值的三项伴随指标跟着样本走（同一条请求），
                     # latest_request 不可评时也能取到「最近一次有效请求」的伴随值
                     "samples": [{"id": r["id"], "at": r["completed_at"], "tps": m["tps"],
                                  "ttft_ms": m["ttft_ms"], "gen_ms": m["gen_ms"],
                                  "output_tokens": m["output_tokens"]}
                                 for r, m in reversed(recent)]}
            # 基线：同可比组、近 7 天、全部本地会话（条件见上面的 cond）
            sql = ("select m.id, m.query_source, m.provider_id, m.model_id, m.status, m.started_at,"
                   " m.first_token_at, m.completed_at, m.time_to_first_token_ms, m.output_tokens,"
                   " m.reasoning_tokens from model_usage m join session s on s.id = m.session_id"
                   " where m.completed_at >= ? and m.completed_at < ? and m.provider_id = ?"
                   " and m.model_id = ? and %s order by m.completed_at desc limit ?" % cond)
            try:
                brows = session.read(sql, (as_of - 7 * _PERF_DAY_MS, as_of, key[0], key[1],
                                           _PERF_BASELINE_MAX + 1),
                                     limit=_PERF_BASELINE_MAX + 1)
            except sqlite3.Error:
                brows = []
            btruncated = len(brows) > _PERF_BASELINE_MAX
            tps_vals, ttft_vals = [], []
            for r in brows[:_PERF_BASELINE_MAX]:
                m = _perf_request_metrics(r, covers)
                if not m["eligible"] or group_of(r, m) != key:
                    continue
                tps_vals.append(m["tps"])
                if m["ttft_ms"] is not None:
                    ttft_vals.append(m["ttft_ms"])
            baseline = {"window_days": 7, "n": len(tps_vals), "truncated": btruncated,
                        "ttft_ms": {"p50": _perf_nearest_rank(sorted(ttft_vals), 50, min_n=10),
                                    "p90": _perf_nearest_rank(sorted(ttft_vals), 90, min_n=50),
                                    "n": len(ttft_vals)},
                        "tps": {"p50": _perf_nearest_rank(sorted(tps_vals), 50, min_n=10),
                                "n": len(tps_vals)}}

        # 请求趋势数据池（V4.1 解耦）：跨模型的最近 ≤10 条有效主请求（旧 → 新），切换
        # 模型不再清空趋势图；每条带一份 as-of 基线——可比组与顶层同键，样本也是同一道
        # 查询（全部本地会话、父子各自的来源条件），只是上界改成该请求自己的 completed_at
        #（含上界），其后完成的样本绝不参与；组配额 ≤4，超额组全空不顶替
        pool, pool_truncated = _perf_window_pool(scanned, metrics_list, _PERF_WINDOW_LIMIT, truncated)
        items = [_perf_window_item(r, m) for r, m in pool]
        plan = _perf_baseline_group_plan([(group_of(r, m), m["completed_at"]) for r, m in pool],
                                         _PERF_BASELINE_GROUPS_MAX)
        pool_sql = ("select m.id, m.query_source, m.provider_id, m.model_id, m.status, m.started_at,"
                    " m.first_token_at, m.completed_at, m.time_to_first_token_ms, m.output_tokens,"
                    " m.reasoning_tokens from model_usage m join session s on s.id = m.session_id"
                    " where m.completed_at >= ? and m.completed_at <= ? and m.provider_id = ?"
                    " and m.model_id = ? and %s order by m.completed_at desc limit ?" % cond)
        samples_by_key = {}
        for key, (lo_at, hi_at) in plan.items():
            try:
                brows = session.read(pool_sql, (lo_at - 7 * _PERF_DAY_MS, hi_at, key[0], key[1],
                                                _PERF_BASELINE_MAX + 1), limit=_PERF_BASELINE_MAX + 1)
            except sqlite3.Error:
                brows = []
            samples = []
            for r in reversed(brows[:_PERF_BASELINE_MAX]):
                m = _perf_request_metrics(r, covers)
                if not m["eligible"] or group_of(r, m) != key:
                    continue
                samples.append((r["completed_at"], m["tps"], m["ttft_ms"]))
            samples_by_key[key] = samples
        for it, key in zip(items, [group_of(r, m) for r, m in pool]):
            it["baseline"] = (_perf_asof_baseline(it["at"], samples_by_key[key])
                              if key in samples_by_key else
                              {"n": 0, "tps_p50": None, "ttft_p50": None, "ttft_p90": None})
        requests = {"limit": _PERF_WINDOW_LIMIT, "n": len(items), "truncated": pool_truncated,
                    "items": items}

        # 最近终态轮 + 轮池：与 recent 共用（_perf_turns_section，每轮独立预算）
        turn, turns, macc, last_model = _perf_turns_section(session, con, tables, session_id,
                                                            is_child, covers, mu_cols)

        # 近 7 天同宿主已完成工具的墙钟按类别 P50（n≥10 才出数；负值哨兵/缺端点/反向不入样本）
        tools = {cls: {"n": 0, "p50_ms": None} for cls in _PERF_TOOL_CLASSES}
        if "tool_usage" in tables:
            tt_cols = _perf_columns(con, "tool_usage")
            if {"tool_name", "started_at", "completed_at"} <= tt_cols:
                try:
                    all_tools = session.read(
                        "select tool_name, started_at, completed_at from tool_usage"
                        " where completed_at >= ? and completed_at < ? order by completed_at",
                        (as_of - 7 * _PERF_DAY_MS, as_of), limit=_PERF_TOOLS_MAX)
                except sqlite3.Error:
                    all_tools = []
                vals = {cls: [] for cls in _PERF_TOOL_CLASSES}
                for r in all_tools:
                    tst, tct = r["started_at"], r["completed_at"]
                    if tst is None or tct is None or tst < 0 or tct < 0 or tct < tst:
                        continue
                    vals[_perf_tool_class(r["tool_name"] or "")].append(tct - tst)
                for cls in _PERF_TOOL_CLASSES:
                    tools[cls] = {"n": len(vals[cls]),
                                  "p50_ms": _perf_nearest_rank(sorted(vals[cls]), 50, min_n=10)}

        req_count, turn_count = _perf_session_counts(session, session_id, is_child)

        # 时间桶（V4.4 §10）：会话作用域的近 30 天日桶＋今天小时桶（固定偏移口径）
        buckets = _perf_session_buckets(session, session_id, is_child, mu_cols, covers,
                                        as_of, tz_offset_min)

        data = {"session_id": session_id, "is_child": is_child,
                "latest_request": latest_m, "trend": trend, "turn": turn,
                "baseline": baseline, "tools": tools,
                "buckets": buckets,
                "session": {"requests": req_count, "turns": turn_count},
                "requests": requests, "turns": turns}
        data.update(_perf_model_stats_block(macc, last_model, latest_m))   # V4.5：model_stats／last_model（只增键）
        return {"v": 1, "ok": True, "op": "snapshot", "source_key": _perf_source_key(context),
                "as_of_ms": as_of,
                "capability": {"data_read": adapter_capabilities(context.data_host_id)["data_read"],
                               "features": _perf_features(session)},
                "coverage": coverage,
                "data": data}
    finally:
        session.close()


def _perf_recent(context, session_id, tz_offset_min=0):
    """perf recent（§F07 HUD 轻量投影）：只算默认 HUD「最近」档真正要画的东西——最近终态
    主请求、最近完成轮块、轮池（每轮独立预算）、会话计数、coverage 与数据身份。明确不算：
    全库 7 天基线、逐请求 as-of 基线、7 天工具类别 P50、旧会话时间桶（今天/7天/30天由
    perf overview 负责）。打开与扫线段、轮次段、计数与 snapshot 共用同一实现（一处口径）；
    完整 perf snapshot 原样保留（协议不变），供其它消费者与旧域回退。data.profile="recent"
    让渲染端能确认自己拿到的是轻量投影。"""
    if context.data_host_id == HOST_WORKBUDDY:
        raise PerfFailure("UNSUPPORTED", "workbuddy does not support perf recent yet")
    p = _perf_snapshot_prologue(context, session_id)
    session = p["session"]
    try:
        turn, turns, macc, last_model = _perf_turns_section(session, p["con"], p["tables"], session_id,
                                                            p["is_child"], p["covers"], p["mu_cols"])
        req_count, turn_count = _perf_session_counts(session, session_id, p["is_child"])
        data = {"session_id": session_id, "is_child": p["is_child"],
                "latest_request": p["latest_m"], "turn": turn,
                "session": {"requests": req_count, "turns": turn_count},
                "turns": turns, "profile": "recent"}
        data.update(_perf_model_stats_block(macc, last_model, p["latest_m"]))   # V4.5：model_stats／last_model（只增键）
        return {"v": 1, "ok": True, "op": "recent", "source_key": _perf_source_key(context),
                "as_of_ms": p["as_of"],
                "capability": {"data_read": adapter_capabilities(context.data_host_id)["data_read"],
                               "features": _perf_features(session)},
                "coverage": p["coverage"],
                "data": data}
    finally:
        session.close()



# ---------- P2 查询操作（requests／history／trace／models，P2 冻结 §1–§5）----------
# 与 P1 的 caps/snapshot 共用严格 reader、_perf_request_metrics 口径与错误信封；增量只有：
# 分页游标（§4）、本地日聚合、可比组聚合、跨度列表，以及逐层白名单的选项解析。全部只读、
# 参数绑定、有界；缺必需列 UNSUPPORTED，可选列按 _perf_columns 探测降级为 null；绝不回落
# 普通连接。caps/snapshot 的既有输出与错误形状一个字节不动（reason 键只出现在新操作上）。
_PERF_QUERY_OPS = ("requests", "history", "trace", "models", "overview", "diagnostics")
# perf 查询操作共用的 model_usage 必需列（P2 冻结 §5）；缺任一列 → UNSUPPORTED，不出半份数据
_PERF_OP_REQUIRED_COLS = frozenset(("started_at", "completed_at", "first_token_at",
                                    "model_id", "reasoning_tokens"))
_PERF_SCOPE_KINDS = ("session", "turn", "project", "all")
_PERF_TURN_ID_RE = re.compile(r"^[A-Za-z0-9_.:@-]{1,160}$")   # 轮 id 与 project_id 同一字符集
_PERF_QUERY_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
_PERF_SOURCES = ("main", "sub", "aux")
_PERF_FILTER_STATUSES = ("completed", "error", "cancelled")
def _perf_env_scan_max():
    """ZUSAGE_PERF_HIST_SCAN_MAX：测试夹具缩小扫描上限用。解析失败/非正整数回落默认；
    钳制在 1..120000（只许缩小不许放大——放大破坏 §6 有界扫描与常驻内存红线）。"""
    try:
        v = int(os.environ.get("ZUSAGE_PERF_HIST_SCAN_MAX") or 120000)
    except (TypeError, ValueError):
        return 120000
    return min(v, 120000) if v >= 1 else 120000


_PERF_HIST_SCAN_MAX = _perf_env_scan_max()   # history/models/overview/diagnostics 的有界回看（触顶 coverage.truncated）；12 万覆盖 30 天全量（实测库约 10 万条），流式扫描不物化全量行
_PERF_TRACE_SCAN_MAX = 20000      # trace 每张表的有界扫描（单页跨度另受 limit ≤1000 钳制）
_PERF_GROUPS_MAX = 64             # models 的可比组上限（超出只留排序后的前 64 组）
_PERF_CURSOR_TTL_MS = 30 * 60 * 1000   # 游标年龄上限（§4）
_PERF_CURSOR_FUTURE_MS = 5 * 60 * 1000   # 游标签发时刻允许的时钟偏差上界（A08 F4：客户端改大 at 绕不过期——rev 仍兜数据变更，此处只堵年龄绕过）
_PERF_TZ_RANGE = 840
_PERF_BUSY_TIMEOUT_MS = 5000      # 忙锁预算：短锁先等 5 秒，_perf_cli 对忙锁再整体重试一次


def _perf_sqlite_window_ok():
    """轮池每轮独立预算用窗口函数（ROW_NUMBER OVER，SQLite ≥3.25）；旧版回退有界逐轮。"""
    try:
        return tuple(int(x) for x in sqlite3.sqlite_version.split(".")) >= (3, 25, 0)
    except (ValueError, AttributeError):
        return False


def _perf_int_arg(value, name, lo=None, hi=None):
    """整型选项（bool 与非 int 一律拒）；lo/hi 给定时钳制（冻结 §1：limit／tz_offset_min
    钳制不报错），越出 SQLite INTEGER 范围先拒（OverflowError 不许裸穿 JSON 契约）。"""
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool):
        raise PerfFailure("INVALID_REQUEST", "%s must be an integer" % name)
    if value < -(1 << 63) or value > (1 << 63) - 1:
        raise PerfFailure("INVALID_REQUEST", "%s exceeds SQLite INTEGER range" % name)
    if lo is not None and value < lo:
        value = lo
    if hi is not None and value > hi:
        value = hi
    return value


def _perf_reject_unknown(obj, allowed, where):
    """逐层白名单（冻结 §1：任何一层出现未知键一律 INVALID_REQUEST，与 P1 同样 fail-closed）。"""
    unknown = sorted(set(obj) - set(allowed))
    if unknown:
        raise PerfFailure("INVALID_REQUEST", "unknown %s key: %s" % (where, ", ".join(unknown)))


def _perf_parse_query(body, op):
    """新操作的选项解析（P2 冻结 §1）：scope 按 kind 查 id（缺 id、多带不相干的 id 都拒）；
    filter.models 是 [provider_id, model_id] 对（每分量 ≤200 字符）、sources/status/
    tool_classes 是白名单枚举；window 半开、两键都给时必须 since < until；query_id 白名单
    字符 ≤64。返回规范化 dict（缺省显式），后续操作只认这里出来的形状。"""
    allowed = ("schema_version", "scope", "filter", "window", "limit",
               "cursor", "tz_offset_min", "query_id")
    if op == "trace":
        # P3 冻结 §2：include_kpi 只在 trace 上提供；其它操作照旧拒未知键（fail-closed）
        allowed += ("include_kpi",)
    if op == "overview":
        # V4.4.1 §11：granularity/days 只在 overview 上提供（HUD 时间轴专用投影）
        allowed += ("granularity", "days")
    _perf_reject_unknown(body, allowed, "option")
    sv = body.get("schema_version")
    if sv is not None and (not isinstance(sv, int) or isinstance(sv, bool) or sv != 1):
        raise PerfFailure("INVALID_REQUEST", "schema_version must be 1")
    query_id = body.get("query_id")
    if query_id is not None and (not isinstance(query_id, str)
                                 or not _PERF_QUERY_ID_RE.match(query_id)):
        raise PerfFailure("INVALID_REQUEST", "query_id must match ^[A-Za-z0-9_.:-]{1,64}$")
    cursor = body.get("cursor")
    if cursor is not None and (not isinstance(cursor, str) or not cursor):
        raise PerfFailure("INVALID_REQUEST", "cursor must be a non-empty string")
    tz = _perf_int_arg(body.get("tz_offset_min"), "tz_offset_min",
                       -_PERF_TZ_RANGE, _PERF_TZ_RANGE)
    if tz is None:
        tz = 0
    limit = _perf_int_arg(body.get("limit"), "limit", 1, 1000)
    if limit is None:
        limit = 200
    include_kpi = body.get("include_kpi")
    if include_kpi is None:
        include_kpi = True   # 缺省 true（冻结 §2）；显式 null 宽容同 schema_version 先例
    elif not isinstance(include_kpi, bool):
        raise PerfFailure("INVALID_REQUEST", "include_kpi must be a boolean")
    granularity = "day"
    days = 7
    if op == "overview":
        g = body.get("granularity")
        if g is not None:
            if g not in ("hour", "day"):
                raise PerfFailure("INVALID_REQUEST", "granularity must be hour or day")
            granularity = g
        days = _perf_int_arg(body.get("days"), "days", 1, 30)
        if days is None:
            days = 7
        if granularity == "hour":
            days = 1   # 小时粒度只服务「今天」
    since = until = None
    win = body.get("window")
    if win is not None:
        if not isinstance(win, dict):
            raise PerfFailure("INVALID_REQUEST", "window must be a JSON object")
        _perf_reject_unknown(win, ("since_ms", "until_ms"), "window")
        since = _perf_int_arg(win.get("since_ms"), "window.since_ms", 0)
        until = _perf_int_arg(win.get("until_ms"), "window.until_ms", 0)
        if since is not None and until is not None and since >= until:
            raise PerfFailure("INVALID_REQUEST", "window must satisfy since_ms < until_ms")
    scope = body.get("scope")
    if scope is None:
        scope = {}
    if not isinstance(scope, dict):
        raise PerfFailure("INVALID_REQUEST", "scope must be a JSON object")
    _perf_reject_unknown(scope, ("kind", "session_id", "turn_id", "project_id"), "scope")
    kind = scope.get("kind", "all")
    if kind not in _PERF_SCOPE_KINDS:
        raise PerfFailure("INVALID_REQUEST",
                          "scope.kind must be one of %s" % ", ".join(_PERF_SCOPE_KINDS))
    sid = scope.get("session_id")
    if sid is not None and (not isinstance(sid, str) or not _PERF_SESSION_ID_RE.match(sid)):
        raise PerfFailure("INVALID_REQUEST",
                          "scope.session_id must match ^sess_[A-Za-z0-9_-]{1,120}$")
    tid = scope.get("turn_id")
    if tid is not None and (not isinstance(tid, str) or not _PERF_TURN_ID_RE.match(tid)):
        raise PerfFailure("INVALID_REQUEST", "scope.turn_id must match ^[A-Za-z0-9_.:@-]{1,160}$")
    pid = scope.get("project_id")
    if pid is not None and (not isinstance(pid, str) or not _PERF_TURN_ID_RE.match(pid)):
        raise PerfFailure("INVALID_REQUEST", "scope.project_id must match ^[A-Za-z0-9_.:@-]{1,160}$")
    ids = {"session_id": sid, "turn_id": tid, "project_id": pid}
    need = {"session": ("session_id",), "turn": ("session_id", "turn_id"),
            "project": ("project_id",)}
    if op == "overview" and kind == "project":
        need = {"project": ()}   # overview：project_id 可省——以 session_id 解析项目身份（§11.2）
    missing = [name for name in need.get(kind, ()) if ids[name] is None]
    if missing:
        raise PerfFailure("INVALID_REQUEST",
                          "scope kind %s requires %s" % (kind, " and ".join(missing)))
    if op == "overview" and kind == "project":
        extra = [name for name in ("turn_id", "project_id")
                 if ids[name] is not None]   # project+session_id 同时给 project_id 仍拒（单一解析源）
    else:
        extra = [name for name in ("session_id", "turn_id", "project_id")
                 if ids[name] is not None and name not in need.get(kind, ())]
    if extra:
        raise PerfFailure("INVALID_REQUEST",
                          "scope kind %s does not take %s" % (kind, ", ".join(extra)))
    models, sources, statuses, tool_classes = [], set(), set(), set()
    filt = body.get("filter")
    if filt is not None:
        if not isinstance(filt, dict):
            raise PerfFailure("INVALID_REQUEST", "filter must be a JSON object")
        _perf_reject_unknown(filt, ("models", "sources", "status", "tool_classes"), "filter")
        pairs = filt.get("models")
        if pairs is not None:
            if not isinstance(pairs, list):
                raise PerfFailure("INVALID_REQUEST",
                                  "filter.models must be a list of [provider_id, model_id] pairs")
            for pair in pairs:
                if (not isinstance(pair, (list, tuple)) or len(pair) != 2
                        or not all(isinstance(c, str) and len(c) <= 200 for c in pair)):
                    raise PerfFailure("INVALID_REQUEST",
                                      "filter.models entries must be [provider_id, model_id]"
                                      " string pairs (each component <=200 chars)")
                models.append((pair[0], pair[1]))
        for name, allowed, bucket in (("sources", _PERF_SOURCES, sources),
                                      ("status", _PERF_FILTER_STATUSES, statuses),
                                      ("tool_classes", _PERF_TOOL_CLASSES, tool_classes)):
            vals = filt.get(name)
            if vals is None:
                continue
            if not isinstance(vals, list) or not all(isinstance(v, str) for v in vals):
                raise PerfFailure("INVALID_REQUEST", "filter.%s must be a list of strings" % name)
            bad = sorted(set(vals) - set(allowed))
            if bad:
                raise PerfFailure("INVALID_REQUEST",
                                  "unknown filter.%s value: %s" % (name, ", ".join(bad)))
            bucket.update(vals)
    return {"op": op, "query_id": query_id, "cursor": cursor, "tz_offset_min": tz,
            "limit": limit, "include_kpi": include_kpi,
            "granularity": granularity, "days": days,
            "scope": {"kind": kind, "session_id": sid, "turn_id": tid, "project_id": pid},
            "filter": {"models": models, "sources": sources, "status": statuses,
                       "tool_classes": tool_classes},
            "window": {"since_ms": since, "until_ms": until}}


def _perf_scope_key(op, scope, filt, win):
    """游标 key（§4）：canonical(scope)+filter+生效窗口（含 op）的 sha256 前 16 位——
    scope/filter/op 变了、生效窗口变了，旧游标一律不认（cursor_scope_mismatch）。"""
    raw = json.dumps({"op": op, "scope": scope,
                      "filter": {"models": sorted(filt["models"]),
                                 "sources": sorted(filt["sources"]),
                                 "status": sorted(filt["status"]),
                                 "tool_classes": sorted(filt["tool_classes"])},
                      "window": win},
                     separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def _perf_cursor_encode(payload):
    """游标 = base64url(JSON)（§4）；客户端不得解析或拼装，键序固定让同内容同串。"""
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _perf_cursor_decode(token, op, src16, scope, filt, tz):
    """游标校验前半（P2 冻结 §4 的顺序）：解析不了／字段缺失 → cursor_invalid；
    src／key／op 与本次请求不一致（换数据源、换 scope/filter、换 tz）→
    cursor_scope_mismatch。src16 是 _perf_source_key 的 sha256 前 16 位（调用方已算好，
    这里直接比较）；rev 与年龄由调用方对库复核（需要连接）。返回游标内容。"""
    def bad(reason, text):
        raise PerfFailure("INVALID_REQUEST", text, reason)

    try:
        pad = "=" * (-len(token) % 4)
        obj = json.loads(base64.urlsafe_b64decode(token + pad).decode("utf-8"))
    except Exception:
        bad("cursor_invalid", "cursor is not decodable")
    if (not isinstance(obj, dict) or obj.get("v") != 1
            or not isinstance(obj.get("src"), str) or not isinstance(obj.get("key"), str)
            or not isinstance(obj.get("rev"), str) or not isinstance(obj.get("after"), list)
            or len(obj["after"]) != 2 or not isinstance(obj.get("after")[1], str)
            or not isinstance(obj.get("tz"), int) or isinstance(obj.get("tz"), bool)
            or not isinstance(obj.get("at"), int) or isinstance(obj.get("at"), bool)
            or not isinstance(obj.get("win"), dict)):
        bad("cursor_invalid", "cursor is missing required fields")
    win = obj["win"]
    if (set(win) != {"since_ms", "until_ms"}
            or not all(v is None or (isinstance(v, int) and not isinstance(v, bool))
                       for v in win.values())):
        bad("cursor_invalid", "cursor window is malformed")
    if (obj.get("op") != op
            or obj["src"] != src16
            or obj["tz"] != tz
            or obj["key"] != _perf_scope_key(op, scope, filt, win)):
        bad("cursor_scope_mismatch",
            "cursor belongs to a different op, scope, filter or data source")
    return obj


def _perf_query_session(context):
    """新操作的严格打开（无普通连接回退）+ 忙锁预算：busy_timeout 5 秒让短锁等待，
    之后仍锁着由 _perf_cli 对忙锁整体重试一次、再失败回 SOURCE_UNAVAILABLE。
    预算从建连起生效（_STRICT_OPEN_BUSY_MS 管住打开阶段的探测查询），打开之后再对整条连接下发一次。"""
    token = _STRICT_OPEN_BUSY_MS.set(_PERF_BUSY_TIMEOUT_MS)
    try:
        session = _perf_open(context)
    finally:
        _STRICT_OPEN_BUSY_MS.reset(token)
    try:
        session._con.execute("PRAGMA busy_timeout = %d" % _PERF_BUSY_TIMEOUT_MS)
    except sqlite3.Error:
        session.close()
        raise
    return session


def _perf_covers(con):
    """首块落章 covers 规则（snapshot 内联同款纪律收敛成共用小工具）：伴随模块缺席或
    规则查询失败 → 空集（无 provider 覆盖证据，窗口选择退回逐行判定）。"""
    if _query_first_token_cover_rules is None:
        return frozenset()
    try:
        return _provider_first_token_cover_rules(con)
    except sqlite3.Error:
        return frozenset()


def _perf_op_columns(mu_cols):
    """新操作的扫描列：_perf_request_columns 的基础组 + session_id；input_tokens 可选
    （列不在 → None 降级）。cache 两列供 diagnostics 的 D11（缺列 → None，不触发）。"""
    cols = list(_perf_request_columns(mu_cols)) + ["session_id"]
    if "input_tokens" in mu_cols:
        cols.append("input_tokens")
    for c in ("cache_creation_input_tokens", "cache_read_input_tokens"):
        if c in mu_cols:
            cols.append(c)
    return cols


def _perf_op_filter(opts, time_col, tables, sub_scope=None):
    """perf 查询操作共用的行级过滤（P2 冻结 §1 的 scope/filter/window）：window 按 time_col
    半开过滤（查表时间轴统一 started_at——表上唯一时间索引在这列，走索引区间直读免全表
    扫描＋排序；换轴的是 history/overview/diagnostics/models 四查，requests/trace 本就用
    started_at）；来源桶与 session 表 join（is_child／sub 桶／project scope 需要；表缺席
    时 sub 桶为空、is_child 恒 0 的旧库降级）。全部参数绑定，列名与排序方向不来自输入。
    sub_scope＝turn 作用域下并入了哪些确认子会话（2026-12-14 子代理入轮）：作用域条件变
    为「父轮主请求 OR 子会话子请求」的 OR 组，filter.*／window 照旧 AND 在外层——两路同受
    过滤与时间窗约束（审查 BLOCKER 修复：不得让子分支绕过过滤或翻页窗口）。
    返回 (join, where, args, has_session)。"""
    scope, filt, win = opts["scope"], opts["filter"], opts["window"]
    has_session = "session" in tables
    cond, args = [], []
    if scope["kind"] == "session":
        cond.append("m.session_id = ?")
        args.append(scope["session_id"])
    elif scope["kind"] == "turn":
        if sub_scope:
            cond.append("((m.session_id = ? and m.turn_id = ?) or (m.session_id in (%s)"
                        " and m.query_source in ('subagent','workflow_child')))"
                        % ", ".join("?" * len(sub_scope)))
            args.append(scope["session_id"])
            args.append(scope["turn_id"])
            args.extend(sub_scope)
        else:
            cond.append("m.session_id = ?")
            args.append(scope["session_id"])
            cond.append("m.turn_id = ?")
            args.append(scope["turn_id"])
    elif scope["kind"] == "project":
        if not has_session:
            raise PerfFailure("UNSUPPORTED", "scope kind project requires the session table")
        cond.append("s.project_id = ?")
        args.append(scope["project_id"])
    sources = filt["sources"]
    if sources and sources != set(_PERF_SOURCES):
        parts = []
        if "main" in sources:
            parts.append("(s.parent_id is null and (m.query_source is null or"
                         " m.query_source = 'main_turn'))" if has_session else
                         "(m.query_source is null or m.query_source = 'main_turn')")
        if "sub" in sources and has_session:
            parts.append("s.parent_id is not null")
        if "aux" in sources:
            parts.append("(s.parent_id is null and m.query_source is not null and"
                         " m.query_source <> 'main_turn')" if has_session else
                         "(m.query_source is not null and m.query_source <> 'main_turn')")
        cond.append("(%s)" % " or ".join(parts) if parts else "0 = 1")
    if filt["models"]:
        cond.append("(%s)" % " or ".join("(m.provider_id = ? and m.model_id = ?)"
                                         for _ in filt["models"]))
        for pid, mid in filt["models"]:
            args.append(pid)
            args.append(mid)
    if filt["status"] and len(filt["status"]) < len(_PERF_FILTER_STATUSES):
        ordered = [s for s in _PERF_FILTER_STATUSES if s in filt["status"]]
        cond.append("m.status in (%s)" % ", ".join("?" * len(ordered)))
        args.extend(ordered)
    if win["since_ms"] is not None:
        cond.append("m.%s >= ?" % time_col)
        args.append(win["since_ms"])
    if win["until_ms"] is not None:
        cond.append("m.%s < ?" % time_col)
        args.append(win["until_ms"])
    where = (" where " + " and ".join(cond)) if cond else ""
    join = " join session s on s.id = m.session_id" if has_session else ""
    return join, where, args, has_session


def _perf_revision(session, join, where, args):
    """数据版本（§4）：同一 WHERE 下 (COUNT(*), MAX(completed_at)) 的紧凑串。翻页时窗口内
    的行被改写／删除或新完成一行，串都会变化 → cursor_expired，客户端从首页重查。"""
    row = session.read("select count(*) as n, max(m.completed_at) as mx from model_usage m%s%s"
                       % (join, where), tuple(args))[0]
    return "%d:%s" % (row["n"], row["mx"])


def _perf_page_coverage(pairs):
    """一页扫描行（row, metrics）的 coverage（P2 冻结 §2.1）：eligible/total/excluded
    同 P1 口径；from/to＝本页行 completed_at 的最早/最晚；partial 只看数据损伤（缺完成
    时刻的终态行、时间戳负值或非有限——与 snapshot 顶层同款），普通资格排除不算。"""
    eligible = 0
    excluded = {}
    times = []
    partial = False
    for row, m in pairs:
        st, ct = row.get("started_at"), row.get("completed_at")
        if ct is not None and _is_finite_num(ct) and ct >= 0:
            times.append(ct)
        if m["ineligible_reason"] is not None:
            excluded[m["ineligible_reason"]] = excluded.get(m["ineligible_reason"], 0) + 1
        else:
            eligible += 1
        if ((ct is None and row.get("status") in _PERF_TERMINAL_STATUS)
                or (ct is not None and not (_is_finite_num(ct) and ct >= 0))
                or (st is not None and not (_is_finite_num(st) and st >= 0))):
            partial = True
    return {"eligible": eligible, "total": len(pairs), "excluded_by_reason": excluded,
            "from_ms": min(times) if times else None, "to_ms": max(times) if times else None,
            "partial": partial, "truncated": False}


def _perf_op_item(row, m, is_child):
    """requests 条目（P2 冻结 §2.1）：_perf_request_metrics 的字段组 ＋ session_id／
    turn_id／is_child／source／first_token_at／input_tokens／reasoning_tokens；首字时刻
    非有限或 ≤0 一律 null（与 ttft 只认 >0 同纪律）。"""
    ft = row.get("first_token_at")
    if ft is not None and not (_is_finite_num(ft) and ft > 0):
        ft = None
    item = dict(m)
    item["session_id"] = row.get("session_id")
    item["turn_id"] = row.get("turn_id")
    item["is_child"] = bool(is_child)
    item["source"] = "sub" if is_child else _perf_source_bucket(row.get("query_source"))   # 与 _perf_op_filter 同源（R1-次3：标签按 parentage，过滤/分组不再分叉）
    item["first_token_at"] = ft
    item["input_tokens"] = row.get("input_tokens")
    item["reasoning_tokens"] = row.get("reasoning_tokens")
    return item


def _perf_group_sort_key(key):
    """聚合键的确定排序（history 桶键与 models 组键共用）：身份字段可能为 NULL（无窗口的
    行 window_from=None、旧库 provider 缺失），排序时归空串，避免 None 间比较炸、且 NULL
    与任意非 NULL 值的相对次序稳定。"""
    return tuple("" if v is None else v for v in key)


def _perf_day_string(day_index):
    """本地日序号（epoch 天数）→ "YYYY-MM-DD"；datetime 兜底负数序号（早于 1970 的库）。"""
    return datetime.fromtimestamp(day_index * (_PERF_DAY_MS / 1000.0), timezone.utc).strftime("%Y-%m-%d")


def _perf_span_reason(st, ct):
    """跨度端点检查（P2 冻结 §2.4 的排除词表）：None → missing_endpoint、非有限 →
    non_finite、负值（-1 哨兵）→ negative_span、end<start → inverted_span；合格返回 None。"""
    for v in (st, ct):
        if v is None:
            return "missing_endpoint"
        if not _is_finite_num(v):
            return "non_finite"
        if v < 0:
            return "negative_span"
    if ct < st:
        return "inverted_span"
    return None


def _perf_span_window(start, end, since, until):
    """窗口过滤（P2 冻结 §2.4）：整段在窗口外 → "out"（计入 outside_wall）；部分越界 →
    ("in", True)（clipped，P3 的区间算法按窗口裁剪）。开放端（end None）按起点占位判定；
    start 为 None 的容器（无行的子会话）不参与窗口过滤、排序垫底。"""
    if since is None and until is None:
        return "in", False
    if start is None:
        return "in", False
    if until is not None and start >= until:
        return "out", False
    eff_end = end if end is not None else start
    if since is not None and eff_end <= since:
        return "out", False
    clipped = ((since is not None and start < since)
               or (until is not None and end is not None and end > until))
    return "in", clipped


def _perf_query_envelope(op, context, session, opts, as_of, coverage, data, next_cursor):
    """新操作的成功信封（P2 冻结 §1）：键序固定；capability 与 caps/snapshot 同源。"""
    return {"v": 1, "ok": True, "op": op, "query_id": opts["query_id"],
            "source_key": _perf_source_key(context),
            "capability": {"data_read": adapter_capabilities(context.data_host_id)["data_read"],
                           "features": _perf_features(session)},
            "coverage": coverage, "data": data, "next_cursor": next_cursor, "as_of_ms": as_of}


def _perf_pinned_window(opts, as_of):
    """首页的生效窗口（§4）：until 缺省钉在 as_of（翻页期间新完成的请求不会插进结果集），
    并回写进 data.window；翻页时改用游标里钉住的窗口。返回 (生效窗口, 是否新钉)。"""
    win = dict(opts["window"])
    pinned = win["until_ms"] is None
    if pinned:
        win["until_ms"] = as_of
    return win, pinned


def _perf_op_requests(context, session, tables, mu_cols, opts, as_of):
    """requests（P2 冻结 §2.1/§4）：有界回看按 (started_at, id) 升序、limit 每页；排序稳定
    键带次级 id，同毫秒请求不会翻页丢行；rev＝同 WHERE 的 (COUNT, MAX(completed_at))，
    窗口内数据变了 → cursor_expired。不同 source_key 的游标不互认（§8）。"""
    source_key = _perf_source_key(context)
    src16 = hashlib.sha256(source_key.encode("utf-8")).hexdigest()[:16]
    after = None
    if opts["cursor"] is not None:
        payload = _perf_cursor_decode(opts["cursor"], "requests", src16, opts["scope"],
                                      opts["filter"], opts["tz_offset_min"])
        after_st, after_id = payload["after"]
        if not isinstance(after_st, int) or isinstance(after_st, bool):
            raise PerfFailure("INVALID_REQUEST", "cursor after-key is malformed", "cursor_invalid")
        after = (after_st, after_id)
        win = payload["win"]      # 翻页窗口钉在首页，不再随 as_of 移动
    else:
        win, _pinned = _perf_pinned_window(opts, as_of)
    paged = dict(opts, window=win)
    # 轮作用域并子代理行（2026-12-14 用户定，与轮池同一条权威链）：确认归属本父轮的子会话，
    # 其 subagent/workflow_child 请求经 _perf_op_filter 的 sub_scope 并入作用域 OR 组——
    # filter.*／window（含翻页钉住的 as_of）对主、子两路同受约束（审查 BLOCKER 修复）。
    # schema 缺列或无归属证据时静默回退纯主线程，与 UA 同纪律。
    sub_scope = []
    if opts["scope"]["kind"] == "turn" and opts["scope"].get("turn_id"):
        sub_map, _cap = _perf_turn_sub_map(session._con,
                                           opts["scope"]["session_id"],
                                           [opts["scope"]["turn_id"]])
        sub_scope = sub_map.get(str(opts["scope"]["turn_id"])) or []
    join, where, args, has_session = _perf_op_filter(paged, "started_at", tables,
                                                     sub_scope=sub_scope)
    rev = _perf_revision(session, join, where, args)
    if after is not None and (payload["rev"] != rev
                              or payload["at"] - as_of > _PERF_CURSOR_FUTURE_MS
                              or as_of - payload["at"] > _PERF_CURSOR_TTL_MS):
        raise PerfFailure("INVALID_REQUEST",
                          "cursor expired: the windowed rows changed, query the first page"
                          " again", "cursor_expired")
    sql_args = list(args)
    page_where = where
    if after is not None:
        glue = " and" if where else " where"
        page_where = where + glue + " (m.started_at > ? or (m.started_at = ? and m.id > ?))"
        sql_args += [after[0], after[0], after[1]]
    limit = opts["limit"]
    child_expr = ("case when s.parent_id is not null then 1 else 0 end" if has_session else "0")
    rows = session.read("select %s, %s as is_child from model_usage m%s%s"
                        " order by m.started_at asc, m.id asc limit ?"
                        % (", ".join("m." + c for c in _perf_op_columns(mu_cols)),
                           child_expr, join, page_where),
                        tuple(sql_args + [limit + 1]), limit=limit + 1)
    more = len(rows) > limit
    rows = rows[:limit]
    covers = _perf_covers(session._con)
    pairs = [(r, _perf_request_metrics(r, covers)) for r in rows]
    items = [_perf_op_item(r, m, r.get("is_child")) for r, m in pairs]
    coverage = _perf_page_coverage(pairs)
    coverage["truncated"] = more
    next_cursor = None
    if more and rows:
        last = rows[-1]
        next_cursor = _perf_cursor_encode({
            "v": 1, "op": "requests", "src": src16,
            "key": _perf_scope_key("requests", opts["scope"], opts["filter"], win),
            "rev": rev, "after": [last["started_at"], last["id"]],
            "tz": opts["tz_offset_min"], "at": as_of, "win": win})
    data = {"window": {"since_ms": win["since_ms"], "until_ms": win["until_ms"]},
            "revision": rev, "items": items}
    return _perf_query_envelope("requests", context, session, opts, as_of, coverage, data,
                                next_cursor)


def _perf_scan_desc(session, tables, mu_cols, join, where, args, has_session):
    """history/models/overview/diagnostics 共用的有界扫描（started_at 降序、上限 +1 判截断）：
    排序/过滤列用 started_at——表上唯一的时间索引 model_usage_started_model_idx 在它上面，
    降序取区间走索引、免全表扫描与临时树排序（completed_at 无索引，同一查询 ~400ms→~160ms）。
    返回 (行生成器, truncated 单元素列表)。行按 read_iter 分块取（不物化全量：12 万行 dict
    ≈ +80MB，会顶破常驻进程 150MB 换新线）；truncated[0] 在生成器耗尽后置位——调用方必须
    迭代结束后再读（沿用 +1 判触顶的老口径：库里恰有上限行不算触顶）。"""
    child_expr = ("case when s.parent_id is not null then 1 else 0 end" if has_session else "0")
    sql = ("select %s, %s as is_child from model_usage m%s%s"
           " order by m.started_at desc limit ?"
           % (", ".join("m." + c for c in _perf_op_columns(mu_cols)),
              child_expr, join, where))
    flag = [False]

    def rows_iter():
        n = 0
        for row in session.read_iter(sql, tuple(list(args) + [_PERF_HIST_SCAN_MAX + 1]),
                                     limit=_PERF_HIST_SCAN_MAX + 1):
            n += 1
            if n > _PERF_HIST_SCAN_MAX:
                flag[0] = True
                return
            yield row

    return rows_iter(), flag


def _perf_op_history(context, session, tables, mu_cols, opts, as_of):
    """history（P2 冻结 §2.2）：按本地日（tz_offset_min）分桶，桶键 (day, provider_id,
    model_id, window_from, source) 升序；桶按 started_at 落日（与扫描/过滤同轴，跨日界的
    请求归属开始那天）；output/gen 只累加 eligible 行、ttft 只统计 >0 值；日级聚合拿不到
    原始样本 → aggregates_only:true、不输出分位；一遍累积（流式扫描不物化行），
    触顶 coverage.truncated。"""
    if opts.get("cursor") is not None:
        raise PerfFailure("INVALID_REQUEST", "cursor is not valid for history (it is not paginated)")
    win, _pinned = _perf_pinned_window(opts, as_of)
    paged = dict(opts, window=win)
    join, where, args, has_session = _perf_op_filter(paged, "started_at", tables)
    rev = _perf_revision(session, join, where, args)
    rows, truncated = _perf_scan_desc(session, tables, mu_cols, join, where, args, has_session)
    covers = _perf_covers(session._con)
    tz = opts["tz_offset_min"]
    buckets = {}
    excluded = {}
    eligible = total = 0
    times = []
    partial = False
    for row in rows:
        ct = row.get("completed_at")
        st = row.get("started_at")
        # started_at 轴下「在途行」（running 且尚无完成端点）合法在窗：不算损伤、不入桶
        # （还没有完成样本可算）；终态行缺/坏端点、桶键（started_at）本身损坏才是数据损伤。
        if st is None or not _is_finite_num(st) or st < 0:
            excluded["missing_endpoint"] = excluded.get("missing_endpoint", 0) + 1
            partial = True
            continue
        times.append(st)   # 覆盖范围与扫描同轴（started_at，含在途行）
        if ct is None:
            if row.get("status") in _PERF_TERMINAL_STATUS:
                excluded["missing_endpoint"] = excluded.get("missing_endpoint", 0) + 1
                partial = True
            continue
        if not _is_finite_num(ct) or ct < 0:
            excluded["missing_endpoint"] = excluded.get("missing_endpoint", 0) + 1
            partial = True
            continue
        total += 1
        m = _perf_request_metrics(row, covers)
        if m["ineligible_reason"] is not None:
            excluded[m["ineligible_reason"]] = excluded.get(m["ineligible_reason"], 0) + 1
        else:
            eligible += 1
        day = (st + tz * 60000) // _PERF_DAY_MS
        key = (day, row.get("provider_id"), row.get("model_id"), m["window_from"],
               "sub" if row.get("is_child") else _perf_source_bucket(row.get("query_source")))
        b = buckets.get(key)
        if b is None:
            b = buckets[key] = {
                "n": 0, "counts": {"completed": 0, "error": 0, "cancelled": 0},
                "out_tokens": 0, "gen_ms": 0, "ttft_n": 0, "ttft_sum": 0,
                "known": 0, "with_retries": 0,
                "w": {"n": 0, "out_sum": 0, "ms_sum": 0, "excluded": {}}}
        b["n"] += 1
        status = row.get("status")
        if status in b["counts"]:
            b["counts"][status] += 1
        if m["eligible"]:
            b["out_tokens"] += m["output_tokens"]
            b["gen_ms"] += m["gen_ms"] or 0
        if m["ttft_ms"] is not None:
            b["ttft_n"] += 1
            b["ttft_sum"] += m["ttft_ms"]
        rc = row.get("retry_count")
        if rc is not None:
            b["known"] += 1
            if rc > 0:
                b["with_retries"] += 1
        wa = b["w"]
        if m["eligible"] is not True:
            reason = m["ineligible_reason"] or "unknown"
            wa["excluded"][reason] = wa["excluded"].get(reason, 0) + 1
        elif not (_is_finite_num(m["output_tokens"]) and _is_finite_num(m["gen_ms"])):
            wa["excluded"]["non_finite"] = wa["excluded"].get("non_finite", 0) + 1
        else:
            wa["out_sum"] += m["output_tokens"]
            wa["ms_sum"] += m["gen_ms"]
            wa["n"] += 1
    truncated = truncated[0]
    out = []
    for key in sorted(buckets, key=_perf_group_sort_key):
        b = buckets[key]
        w = _perf_weighted_tps_from_acc(b["w"])
        day_start = key[0] * _PERF_DAY_MS - tz * 60000
        out.append({
            "day": _perf_day_string(key[0]), "from_ms": day_start,
            "until_ms": day_start + _PERF_DAY_MS,
            "provider_id": key[1], "model_id": key[2], "window_from": key[3], "source": key[4],
            "requests": b["n"], "completed": b["counts"]["completed"],
            "error": b["counts"]["error"], "cancelled": b["counts"]["cancelled"],
            "eligible": w["eligible"], "output_tokens": b["out_tokens"], "gen_ms": b["gen_ms"],
            "weighted_tps": {"value": w["value"], "unit": w["unit"], "method": w["method"],
                             "n": w["n"], "accuracy": w["accuracy"]},
            "ttft": {"n": b["ttft_n"], "sum_ms": b["ttft_sum"]},
            "retries": {"with_retries": b["with_retries"], "known": b["known"]}})
    coverage = {"eligible": eligible, "total": total, "excluded_by_reason": excluded,
                "from_ms": min(times) if times else None,
                "to_ms": max(times) if times else None,
                "partial": partial, "truncated": truncated}
    data = {"bucket": "day", "tz_offset_min": tz, "aggregates_only": True, "revision": rev,
            "buckets": out}
    return _perf_query_envelope("history", context, session, opts, as_of, coverage, data, None)


def _perf_op_overview(context, session, tables, mu_cols, opts, as_of):
    """overview（V4.4.1 §11，HUD 时间轴专用投影）：session/project/all 作用域 ×
    hour/day 粒度。桶与 snapshot.buckets 同形（from_ms/until_ms/requests/eligible/
    output_tokens/gen_ms/weighted_tps/ongoing，一律带 models，细分速度序列有才带 samples），
    升序、只到当前小时/今天；聚合粒度拿不到原始样本 → aggregates_only:true。
    project 作用域以 scope.session_id 解析项目身份（session 表缺列或 pid 为 null
    时显式降级 session 并带 scope_effective，不悄悄扩大范围，§11.2）；行扫描上限
    _PERF_HIST_SCAN_MAX，触顶 coverage.truncated 如实披露（§11.4），且每桶带 cov
    （complete/partial/uncovered）：截断切点之前的桶是「未读取」，不是零请求。边界口径：
    切点所在桶一律 partial——降序扫描对同刻并列行取哪一半是不确定的（无 rowid tiebreak，
    基线继承），partial 披露把这部分不确定性如实交给渲染端。cursor 无效。
    V4.5 只增不改（双栏排行）：范围级 model_stats（扫描窗内按模型的 requests／eligible／
    output_tokens／gen_ms，与桶的 weighted_tps 同一份有效请求流；≤50 组，超出折入 other 并标
    model_stats_truncated）、每桶 model_stats（只列该桶出现过、且在范围级名单里的身份，其余并入
    other）、last_model（作用域内最新一条顶层主请求的身份；没有就取最新一条）。"""
    if opts.get("cursor") is not None:
        raise PerfFailure("INVALID_REQUEST", "cursor is not valid for overview (it is not paginated)")
    tz = opts["tz_offset_min"]
    granularity = opts["granularity"]
    days = opts["days"]
    span = 3600000 if granularity == "hour" else _PERF_DAY_MS
    scope = opts["scope"]
    scope_effective = scope["kind"]
    if scope["kind"] == "project":
        # 项目身份解析（§11.2）：真实 session.project_id；缺列/null → 降级 session 并如实标注
        if "session" not in tables:
            raise PerfFailure("UNSUPPORTED", "scope kind project requires the session table")
        cols = _perf_columns(session._con, "session")
        if "project_id" not in cols:
            scope_effective = "session"
        else:
            rows = session.read("select project_id from session where id = ?",
                                (scope["session_id"],))
            pid = rows[0]["project_id"] if rows else None
            if not pid:   # NULL/空串都算「无项目身份」：显式降级 session（§11.2）
                scope_effective = "session"
            else:
                scope = dict(scope, project_id=pid)
    if scope["kind"] == "project" and scope_effective == "project":
        opts = dict(opts, scope=dict(scope, kind="project", project_id=scope["project_id"],
                                     session_id=None, turn_id=None))
    elif scope_effective == "session" and scope["kind"] == "project":
        opts = dict(opts, scope=dict(scope, kind="session", session_id=scope["session_id"],
                                     project_id=None, turn_id=None))
    # 统计窗：本地今天 00:00 起（hour＝今天逐小时；day＝最近 days 个自然日含今天），半开到 as_of
    local_now = as_of + tz * 60000
    span0 = (local_now // _PERF_DAY_MS) * _PERF_DAY_MS if granularity == "hour" else (local_now // span) * span
    since = span0 - tz * 60000 - (0 if granularity == "hour" else (days - 1) * _PERF_DAY_MS)
    win = {"since_ms": since, "until_ms": as_of}
    paged = dict(opts, window=win)
    join, where, args, has_session = _perf_op_filter(paged, "started_at", tables)
    rev = _perf_revision(session, join, where, args)
    rows, truncated = _perf_scan_desc(session, tables, mu_cols, join, where, args, has_session)
    covers = _perf_covers(session._con)
    slot_count = (local_now // span) - (since + tz * 60000) // span + 1   # 只到当前小时/今天
    acc = {}
    total = eligible = 0
    times = []
    partial = False
    last_model = None   # 行按 started_at 降序：第一条顶层主请求就是「最近使用」；last_any＝最新一条任意来源
    last_any = None
    for row in rows:
        ct = row.get("completed_at")
        st = row.get("started_at")
        if st is None or not _is_finite_num(st) or st < 0:
            partial = True
            continue
        times.append(st)   # 覆盖范围与扫描同轴（started_at，含在途行）：触顶切点不因在途行缺席而失真
        if ct is None:
            if row.get("status") in _PERF_TERMINAL_STATUS:
                partial = True
            continue
        if not _is_finite_num(ct) or ct < 0:
            partial = True
            continue
        total += 1
        m = _perf_request_metrics(row, covers)
        if m["eligible"]:
            eligible += 1
        idx = (int(st) + tz * 60000) // span
        b = acc.get(idx)
        if b is None:
            b = acc[idx] = {"requests": 0, "eligible": 0, "out": 0, "gen": 0, "models": {}, "subs": {}, "macc": {}}
        b["requests"] += 1
        if m["eligible"]:
            b["eligible"] += 1
            b["out"] += m["output_tokens"]
            b["gen"] += m["gen_ms"] or 0
            local_ms = int(st) + tz * 60000   # 桶内细分槽（HUD 气泡迷你图）：槽号＝本地时刻对桶跨度取模
            k = (local_ms % span) // _perf_bucket_sub_span(span)
            s = b["subs"].get(k)
            if s is None:
                s = b["subs"][k] = {"out": 0, "gen_ms": 0}
            s["out"] += m["output_tokens"]
            s["gen_ms"] += m["gen_ms"] or 0
        mk = (row.get("provider_id"), row.get("model_id"))
        b["models"][mk] = b["models"].get(mk, 0) + 1
        _perf_model_add(b["macc"], mk, m)
        if last_any is None:
            last_any = {"provider_id": mk[0], "model_id": mk[1]}
        if last_model is None and not row.get("is_child") and _perf_source_bucket(row.get("query_source")) == "main":
            last_model = {"provider_id": mk[0], "model_id": mk[1]}
    truncated = truncated[0]   # 流式扫描：迭代耗尽后才知道是否触顶（+1 判定）
    coverage = {"eligible": eligible, "total": total,
                "from_ms": min(times) if times else None,
                "to_ms": max(times) if times else None,
                "partial": partial, "truncated": truncated}
    base_idx = (since + tz * 60000) // span
    # 桶级覆盖状态（§11.4）：降序扫描触顶时，切点（coverage.from_ms＝最早扫到的完成时刻）
    # 之前的时段根本没读过——不得冒充零请求。complete=该桶扫描完整（仍可能含无速度资格的
    # 请求，那是另一个维度）；partial=截断恰好落在桶中间（只有后半段数据）；uncovered=该桶
    # 没有被读取。不触顶时整个窗口都扫全了，空桶就是真的零请求。
    cut = coverage["from_ms"] if truncated else None
    macc = {}
    for b in acc.values():   # 范围级＝各桶之和（同一批扫到的行，不多扫一行）
        _perf_model_merge(macc, b["macc"])
    model_stats, stats_truncated = _perf_model_stats_out(macc, _PERF_MODEL_STATS_RANGE_MAX)
    keep = set((m["provider_id"], m["model_id"]) for m in model_stats)
    if last_model is None:
        last_model = last_any   # 作用域里没有顶层主请求（比如只有子代理或辅助请求）：如实取最新一条
    out = []
    for i in range(slot_count):
        idx = base_idx + i
        b = acc.get(idx)
        from_ms = idx * span - tz * 60000
        if cut is None:
            cov = "complete"
        elif from_ms + span <= cut:
            cov = "uncovered"
        elif from_ms <= cut:
            # 切点恰在本桶起点也算 partial：同刻并列的行可能只被读走一部分（LIMIT 截断
            # 在并列值中间断开），「complete」必须留给确认整桶都扫过的桶
            cov = "partial"
        else:
            cov = "complete"
        entry = {"from_ms": from_ms, "until_ms": from_ms + span,
                 "requests": b["requests"] if b else 0,
                 "eligible": b["eligible"] if b else 0,
                 "output_tokens": b["out"] if b else 0,
                 "gen_ms": b["gen"] if b else 0,
                 "weighted_tps": (round(b["out"] * 1000.0 / b["gen"], 1) if b and b["gen"] > 0 else None),
                 "ongoing": from_ms + span > as_of,
                 "cov": cov}
        if b:   # 模型行一律带出（HUD 气泡显示模型，单模型也要知道是谁）；细分速度序列有才带
            entry.update(_perf_models_out(b["models"], b["requests"]))
            entry["model_stats"] = _perf_model_stats_out(b["macc"], _PERF_MODEL_STATS_RANGE_MAX, keep=keep)[0]
            samples = _perf_samples_out(from_ms, span, b["subs"])
            if samples:
                entry["samples"] = samples
        out.append(entry)
    data = {"bucket": granularity, "tz_offset_min": tz, "aggregates_only": True,
            "revision": rev, "scope_effective": scope_effective, "days": days,
            "buckets": out, "model_stats": model_stats, "last_model": last_model}
    if stats_truncated:
        data["model_stats_truncated"] = True
    return _perf_query_envelope("overview", context, session, opts, as_of, coverage, data, None)



# ---------- P5 诊断规则（specs/04-diagnostics.md D01–D13；T24–T26）----------
# 本地规则：不调 LLM、不联网、不自动改模型/线路/任务、不承诺因果。规则输出统一信封
# {rule_id,rule_version,severity,evidence_status,scope,window,baseline_window,n,baseline_n,
#  coverage,observed,threshold,excluded,reason,evidence_refs,suggested_action,as_of_ms}；
# evidence_status ∈ observed（事实）/possible（相关启发式）/insufficient（样本不足，不提示异常）。
# 严重度不等于原因置信度。基准纪律（§基准）：同 host/source/profile/provider+model/window_from/
# method 分组；基准＝当前窗起点之前 7 天、与当前窗不重叠；0–9 不比较、10–19 仅 P50、20–49 保守、
# ≥50 才谈持续退化、P95 需 ≥100、P99 需 ≥500；数据覆盖 ≥80% 才触发。
def _perf_diag_coverage_ratio(eligible, total):
    """数据覆盖＝有效样本/扫描行（§基准：≥80% 才触发比较规则）。"""
    if not total:
        return None
    return eligible / float(total)


_PERF_DIAG_VERSION = 2
_PERF_DIAG_CUR_MAX = 20          # 近窗：最近 ≤20 个有效样本（D01/D02）
_PERF_DIAG_CUR_MIN = 10          # 近窗下限：≥10 才比较
_PERF_DIAG_BASE_DAYS = 7
_PERF_DIAG_COV_MIN = 0.8
_PERF_DIAG_FINDINGS_PER_RULE = 3   # 每规则最多 3 个分组发现（按样本量取前几）
_PERF_DIAG_D04_POOL = 60         # D04 近窗池（规格需 ≥30 带重试计数样本）
_PERF_DIAG_D04_MIN = 30
_PERF_DIAG_D10_MIN = 100         # D10 同组 ≥100
_PERF_DIAG_D11_MIN = 50          # D11 两窗各 ≥50
_PERF_DIAG_TOOL_CAP = 2000
_PERF_DIAG_ERR_CAP = 500


def _perf_diag_class(n):
    """样本纪律分级（§基准）：none=0–9 不比较；p50=10–19 仅 P50；conservative=20–49；
    full=≥50（P90/持续退化）。分级随信封 threshold.sample_class 披露（不作为门，只作口径说明）。"""
    if n < 10:
        return "none"
    if n < 20:
        return "p50"
    if n < 50:
        return "conservative"
    return "full"


def _perf_diag_env(rule_id, evidence_status, severity, scope, window, baseline_window,
                   n, baseline_n, coverage, observed, threshold, reason, refs, action,
                   excluded=0, as_of=None):
    return {"rule_id": rule_id, "rule_version": _PERF_DIAG_VERSION,
            "severity": severity, "evidence_status": evidence_status, "scope": scope,
            "window": window, "baseline_window": baseline_window,
            "n": n, "baseline_n": baseline_n, "coverage": coverage,
            "observed": observed, "threshold": threshold, "excluded": excluded,
            "reason": reason, "evidence_refs": refs, "suggested_action": action,
            "as_of_ms": as_of}


def _perf_diag_insufficient(rule_id, scope, reason, refs, action, as_of=None, n=0, base_n=0,
                            coverage=None, window=None):
    return _perf_diag_env(rule_id, "insufficient", "info", scope, window or {"from_ms": None, "to_ms": None},
                          {"from_ms": None, "to_ms": None}, n, base_n, coverage, None, None,
                          reason, refs, action, as_of=as_of)


def _perf_diag_p50(vals):
    return _perf_nearest_rank(sorted(vals), 50, min_n=1)


def _perf_diag_median(vals):
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2.0


def _perf_diag_windows(samples, cur_max=_PERF_DIAG_CUR_MAX):
    """升序有效样本 → 当前窗（最近 ≤cur_max）＋基准窗（当前窗起点前 7 天，严格不重叠：
    base 只取 at < cur_start）。返回 (cur, base, cur_win, base_win)。"""
    if not samples:
        return [], [], {"from_ms": None, "to_ms": None}, {"from_ms": None, "to_ms": None}
    cur = samples[-cur_max:]
    cur_start = cur[0]["at"]
    base_from = cur_start - _PERF_DIAG_BASE_DAYS * _PERF_DAY_MS
    base = [s for s in samples if s["at"] < cur_start and s["at"] >= base_from]
    return cur, base, {"from_ms": cur_start, "to_ms": samples[-1]["at"]}, \
        {"from_ms": base[0]["at"] if base else None, "to_ms": base[-1]["at"] if base else None}


def _perf_diag_d01(cur, base, scope, cur_win, base_win, refs, as_of, excluded=0, coverage=None):
    """D01 TTFT 高：同方法当前 P50 > 1.5×基准 P50 且 +≥1s；当前 ≥10、基准 ≥50、两不重叠
    子窗（近窗一分为二）都持续。基准样本分级随 threshold.sample_class 披露。"""
    cur = [s for s in cur if isinstance(s.get("ttft_ms"), (int, float))]
    base = [s for s in base if isinstance(s.get("ttft_ms"), (int, float))]
    n, bn = len(cur), len(base)
    if n < _PERF_DIAG_CUR_MIN or bn < 50:
        return _perf_diag_insufficient("D01", scope, "样本不足：需要当前 ≥10 且基准(前7天同组) ≥50，实得 %d/%d" % (n, bn),
                                       refs, "观察供应商状态与限流；不下服务端结论", as_of=as_of, n=n, base_n=bn,
                                       coverage=coverage, window=cur_win)
    cur_p50 = _perf_diag_p50([s["ttft_ms"] for s in cur])
    base_p50 = _perf_diag_p50([s["ttft_ms"] for s in base])
    threshold = {"cur_p50_gt_x_base": 1.5, "min_abs_add_ms": 1000, "base_p50_ms": base_p50,
                 "sample_class": _perf_diag_class(bn)}
    mid = len(cur) // 2
    h1 = _perf_diag_p50([s["ttft_ms"] for s in cur[:mid]])
    h2 = _perf_diag_p50([s["ttft_ms"] for s in cur[mid:]])
    limit = base_p50 * 1.5 + 1000.0
    if h1 > limit and h2 > limit:
        return _perf_diag_env("D01", "observed", "warning", scope, cur_win, base_win, n, bn,
                              coverage, {"cur_p50_ms": cur_p50, "base_p50_ms": base_p50}, threshold,
                              "同方法 TTFT 当前 P50 超过基准 1.5 倍且至少多 1 秒（两个不重叠子窗均持续）",
                              refs, "查看供应商状态/限流；不下「服务端排队已确认」结论", excluded=excluded, as_of=as_of)
    return _perf_diag_env("D01", "possible", "info", scope, cur_win, base_win, n, bn,
                          coverage, {"cur_p50_ms": cur_p50, "base_p50_ms": base_p50}, threshold,
                          "样本足够但两子窗未同时越阈：不判持续变慢", refs,
                          "继续观察", excluded=excluded, as_of=as_of)


def _perf_diag_d02(cur, base, scope, cur_win, base_win, refs, as_of, excluded=0, coverage=None):
    """D02 TPS 退化：当前 P50 < 0.75×基准 P50 两子窗持续；上下文规模（输入中位）差 >3×
    时不判退化（§D02 排除「上下文显著不同比较」）。"""
    cur = [s for s in cur if s.get("tps") is not None]
    base = [s for s in base if s.get("tps") is not None]
    n, bn = len(cur), len(base)
    if n < _PERF_DIAG_CUR_MIN or bn < 10:
        return _perf_diag_insufficient("D02", scope, "样本不足：需要当前 ≥10 且基准 ≥10，实得 %d/%d" % (n, bn),
                                       refs, "下钻样本对比", as_of=as_of, n=n, base_n=bn, coverage=coverage, window=cur_win)
    cur_p50 = _perf_diag_p50([s["tps"] for s in cur])
    base_p50 = _perf_diag_p50([s["tps"] for s in base])
    cur_in = [s["input_tokens"] for s in cur if isinstance(s.get("input_tokens"), int) and s["input_tokens"] > 0]
    base_in = [s["input_tokens"] for s in base if isinstance(s.get("input_tokens"), int) and s["input_tokens"] > 0]
    median_ratio = None
    if cur_in and base_in:
        cm, bm = _perf_diag_median(cur_in), _perf_diag_median(base_in)
        if bm and cm:
            median_ratio = max(cm / bm, bm / cm)
    threshold = {"cur_p50_lt_x_base": 0.75, "base_p50_tps": base_p50,
                 "sample_class": _perf_diag_class(bn), "ctx_median_ratio_guard": 3.0,
                 "ctx_median_ratio": round(median_ratio, 2) if median_ratio else None}
    ctx_diff = median_ratio is not None and median_ratio > 3.0
    mid = len(cur) // 2
    h1 = _perf_diag_p50([s["tps"] for s in cur[:mid]])
    h2 = _perf_diag_p50([s["tps"] for s in cur[mid:]])
    if h1 < base_p50 * 0.75 and h2 < base_p50 * 0.75 and not ctx_diff:
        return _perf_diag_env("D02", "observed", "warning", scope, cur_win, base_win, n, bn,
                              coverage, {"cur_p50_tps": cur_p50, "base_p50_tps": base_p50}, threshold,
                              "同组生成速度两子窗均低于基准 75%", refs, "同模型线路速度变化：下钻样本核实", excluded=excluded, as_of=as_of)
    reason = ("两子窗未同时低于阈值" if not (h1 < base_p50 * 0.75 and h2 < base_p50 * 0.75)
              else "当前窗与基准窗的输入规模中位差 >3×：按 §D02 排除上下文显著不同的比较，不判退化")
    return _perf_diag_env("D02", "possible", "info", scope, cur_win, base_win, n, bn,
                          coverage, {"cur_p50_tps": cur_p50, "base_p50_tps": base_p50}, threshold,
                          reason, refs, "继续观察", excluded=excluded, as_of=as_of)


def _perf_diag_d03(tool_rows, base_rows, scope, cur_win, refs, as_of):
    """D03 慢工具：单次 > max(120s, 2×同工具基准 P90)（基准 P90 需同工具 ≥30 行，否则只按
    绝对阈）；或同类 ≥2 次 >120s（§「同类多次超时」）。基准缺失只描述长时，不标相对异常。"""
    if not tool_rows:
        return _perf_diag_insufficient("D03", scope, "窗口内没有已完成的工具调用", refs, "无需动作", as_of=as_of, window=cur_win)
    worst = max(tool_rows, key=lambda r: r["dur_ms"])
    hard = 120000.0
    timeouts = [r for r in tool_rows if r["dur_ms"] > hard]
    same_name_timeouts = [r for r in timeouts if r["name"] == worst["name"]]
    same = [b["dur_ms"] for b in base_rows if b["name"] == worst["name"]]
    rel = len(same) >= 30
    base_p90 = _perf_nearest_rank(sorted(same), 90, min_n=1) if rel else None
    limit = max(hard, 2.0 * base_p90) if rel else hard
    threshold = {"max_ms": hard, "x_base_p90": 2.0 if rel else None,
                 "base_p90_ms": base_p90, "base_p90_min_n": 30, "multi_timeout_min": 2}
    multi = len(same_name_timeouts) >= 2
    if worst["dur_ms"] > limit or multi:
        if rel:
            reason = "工具 %s 单次 %s 超过 max(120s, 2×同工具基准P90=%s)%s" % (
                worst["name"], int(worst["dur_ms"] / 1000), int(limit / 1000),
                ("；同类超阈 %d 次" % len(same_name_timeouts)) if multi else "")
            status, sev = "observed", "warning"
        else:
            reason = "工具 %s 单次 %s 超过 120s（同工具基准样本 %s<30：只描述长时，不标相对异常）" % (
                worst["name"], int(worst["dur_ms"] / 1000), len(same))
            status, sev = "observed", "info"
        return _perf_diag_env("D03", status, sev, scope, cur_win, {"from_ms": None, "to_ms": None},
                              len(tool_rows), len(base_rows), None,
                              {"tool": worst["name"], "dur_ms": worst["dur_ms"], "timeouts": len(timeouts)}, threshold, reason,
                              refs, "查看脱敏工具类型与时间段；不自动杀进程", as_of=as_of)
    return _perf_diag_env("D03", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          len(tool_rows), len(base_rows), None, {"tool": worst["name"], "dur_ms": worst["dur_ms"]},
                          threshold, "未观察到超阈慢工具", refs, "无需动作", as_of=as_of)


def _perf_diag_d04(cur, base, scope, cur_win, refs, as_of, excluded=0, coverage=None):
    """D04 retry ratio：近窗 ≥30 带重试计数样本且 ≥5 条重试；比例 ≥ max(10%, 2×基准比例)；
    无基准（基线 <30）只报比例。"""
    n = len(cur)
    retries = sum(1 for s in cur if s.get("retry_count"))
    if n < _PERF_DIAG_D04_MIN or retries < 5:
        return _perf_diag_insufficient("D04", scope, "样本不足：需要 ≥30 带重试计数样本且 ≥5 条重试，实得 %d/%d" % (n, retries),
                                       refs, "查看错误类别", as_of=as_of, n=n, window=cur_win)
    ratio = retries / float(n)
    base_ratio = None
    if len(base) >= _PERF_DIAG_D04_MIN:
        base_ratio = sum(1 for s in base if s.get("retry_count")) / float(len(base))
    limit = max(0.10, (2.0 * base_ratio) if base_ratio is not None else 0.10)
    threshold = {"ratio_min": 0.10, "x_base_ratio": 2.0 if base_ratio is not None else None, "base_ratio": base_ratio}
    if base_ratio is None:
        return _perf_diag_env("D04", "observed", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                              n, len(base), coverage, {"retry_ratio": round(ratio, 4), "retries": retries}, threshold,
                              "基准比例不足（基线窗 <30）：只报告当前比例 %d%%" % round(ratio * 100),
                              refs, "结合错误类别判断是否限流", as_of=as_of)
    if ratio >= limit:
        return _perf_diag_env("D04", "observed", "warning", scope, cur_win, {"from_ms": None, "to_ms": None},
                              n, len(base), coverage, {"retry_ratio": round(ratio, 4), "retries": retries}, threshold,
                              "重试比例 %d%% ≥ max(10%%, 2×基准 %d%%)" % (round(ratio * 100), round(base_ratio * 100)),
                              refs, "查看限流/错误类别与 retry_count", as_of=as_of)
    return _perf_diag_env("D04", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          n, len(base), coverage, {"retry_ratio": round(ratio, 4), "retries": retries}, threshold,
                          "重试比例未越阈", refs, "无需动作", as_of=as_of)


_PERF_DIAG_ERR_CLASSES = ("rate_limited", "network", "server", "timeout")


def _perf_diag_error_class(code, etype, message):
    """宿主标准错误码优先（error_code/error_type），message 关键词兜底；未知原样 unknown 不猜。"""
    for src in (code, etype):
        low = str(src or "").lower()
        if not low:
            continue
        if "rate" in low or "429" in low:
            return "rate_limited"
        if "timeout" in low or "timed" in low:
            return "timeout"
        if "network" in low or "connect" in low or "econn" in low or "socket" in low or "dns" in low:
            return "network"
        if "server" in low or "internal" in low or "gateway" in low or "overloaded" in low \
                or "500" in low or "502" in low or "503" in low:
            return "server"
        if "cancel" in low or "abort" in low:
            return "cancelled"
    low = str(message or "").lower()
    if "rate" in low or "429" in low:
        return "rate_limited"
    if "timeout" in low or "timed out" in low:
        return "timeout"
    if "network" in low or "connect" in low or "econn" in low or "socket" in low:
        return "network"
    if "internal" in low or "gateway" in low or "overloaded" in low or "bad gateway" in low \
            or "server error" in low or "500" in low or "502" in low or "503" in low:
        return "server"
    if "cancel" in low or "abort" in low:
        return "cancelled"
    return "unknown"


def _perf_diag_d05(err_rows, scope, cur_win, refs, as_of):
    """D05 真实错误：宿主标准错误码映射四类；未知不猜；严重度按量级（≥5 或含限流 → critical）。"""
    if not err_rows:
        return _perf_diag_env("D05", "observed", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                              0, 0, None, {"errors": 0}, {"classes": list(_PERF_DIAG_ERR_CLASSES)},
                              "窗口内无错误终态", refs, "无需动作", as_of=as_of)
    counts = {}
    for e in err_rows:
        counts[e["cls"]] = counts.get(e["cls"], 0) + 1
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0]
    # critical 量级只数「非取消」错误（取消是用户终态，不是服务质量事件）
    hard_errors = sum(n for cls, n in counts.items() if cls != "cancelled")
    sev = "critical" if (hard_errors >= 5 or "rate_limited" in counts) else "warning"
    return _perf_diag_env("D05", "observed", sev, scope, cur_win, {"from_ms": None, "to_ms": None},
                          len(err_rows), 0, None, {"errors": len(err_rows), "by_class": counts},
                          {"classes": list(_PERF_DIAG_ERR_CLASSES), "critical_min": 5},
                          "窗口内真实错误 %d 条（最多：%s）" % (len(err_rows), top[0]),
                          refs, "展示实际错误分类与时间；允许查看已脱敏上下文", as_of=as_of)


def _perf_diag_d07(recent5, total, scope, cur_win, refs, as_of):
    """D07 重复工具：无命令指纹（本仓不存正文）→ 只统计**最近 5 分钟**内同工具类型 ≥4 次，
    possible 弱观测（不能说命令重复）。"""
    if not recent5:
        return _perf_diag_insufficient("D07", scope, "最近 5 分钟内没有工具调用", refs, "无需动作",
                                       as_of=as_of, n=total, window=cur_win)
    counts = {}
    for r in recent5:
        counts[r["name"]] = counts.get(r["name"], 0) + 1
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0]
    if top[1] >= 4:
        return _perf_diag_env("D07", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                              len(recent5), 0, None, {"tool": top[0], "count": top[1]},
                              {"min_repeats_5min": 4, "fingerprint": False},
                              "工具类型 %s 在最近 5 分钟出现 %d 次（无命令指纹：不能说命令重复）" % (top[0], top[1]),
                              refs, "合法增量测试可忽略；人工确认是否重复", as_of=as_of)
    return _perf_diag_env("D07", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          len(recent5), 0, None, {"tool": top[0], "count": top[1]},
                          {"min_repeats_5min": 4}, "最近 5 分钟同类型工具未达 4 次", refs, "无需动作", as_of=as_of)


def _perf_diag_d08(turn_spans, scope, cur_win, refs, as_of):
    """D08 慢分支：join 依赖不可证 → 只报最长完成轮观测（possible，不判阻塞路径）。"""
    if not turn_spans:
        return _perf_diag_insufficient("D08", scope, "窗口内没有可观测的轮跨度", refs, "无需动作",
                                       as_of=as_of, window=cur_win)
    worst = max(turn_spans, key=lambda t: t["dur_ms"])
    return _perf_diag_env("D08", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          len(turn_spans), 0, None,
                          {"turn": worst["turn_id"], "dur_ms": worst["dur_ms"]},
                          {"blocking_claimed": False},
                          "最长完成轮 %s（join 依赖不可证：不判阻塞路径，只给观测）" % worst["turn_id"],
                          refs, "跳转 trace 查看跨度", as_of=as_of)


def _perf_diag_d09(tool_rows, scope, cur_win, refs, as_of):
    """D09 疑似循环：同类型在序列中**非连续**反复 ≥3 次（中间隔其它调用）→ possible 弱观测；
    不把高请求数等同失控。重试/合法测试无标记可用，未过滤——如实写进 reason。"""
    if len(tool_rows) < 3:
        return _perf_diag_insufficient("D09", scope, "窗口内工具序列不足", refs, "无需动作",
                                       as_of=as_of, n=len(tool_rows), window=cur_win)
    names = [r["name"] for r in tool_rows]
    counts = {}
    for nm in names:
        counts[nm] = counts.get(nm, 0) + 1
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0]
    # 非连续反复：出现次数比「连续段数」多（段=紧邻同名合并）
    runs = 0
    prev = None
    for nm in names:
        if nm == top[0] and prev != top[0]:
            runs += 1
        prev = nm
    if counts[top[0]] >= 3 and runs >= 3:
        return _perf_diag_env("D09", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                              len(tool_rows), 0, None, {"tool": top[0], "count": counts[top[0]], "runs": runs},
                              {"min_repeats": 3, "blocking_claimed": False, "retry_test_filtered": False},
                              "工具类型 %s 非连续反复 %d 轮（疑似循环为弱观测；重试/合法测试无标记未过滤，需人工确认）" % (top[0], runs),
                              refs, "跳转 trace 看序列；不把高请求数等同失控", as_of=as_of)
    return _perf_diag_env("D09", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          len(tool_rows), 0, None, {"tool": top[0], "count": counts[top[0]]},
                          {"min_repeats": 3}, "序列无非连续反复", refs, "无需动作", as_of=as_of)


def _perf_diag_d10(rows, scope, cur_win, refs, as_of, coverage=None):
    """D10 上下文关联：同组 ≥100 请求，按输入规模分桶（1 万 token 一桶）比 TTFT P50 →
    possible 相关，不承诺因果。"""
    if len(rows) < _PERF_DIAG_D10_MIN:
        return _perf_diag_insufficient("D10", scope, "同组样本 <100（实得 %d）：不做上下文分桶比较" % len(rows),
                                       refs, "无需动作", as_of=as_of, n=len(rows), coverage=coverage, window=cur_win)
    buckets = {}
    for r in rows:
        it = r.get("input_tokens")
        if not isinstance(it, int) or it < 0 or r.get("ttft_ms") is None:
            continue
        b = min(it // 10000, 9)
        buckets.setdefault(b, []).append(r["ttft_ms"])
    table = []
    for b in sorted(buckets):
        vals = buckets[b]
        if len(vals) >= 10:
            table.append({"bucket_in_10k": b, "n": len(vals), "ttft_p50_ms": _perf_diag_p50(vals)})
    if len(table) < 2:
        return _perf_diag_insufficient("D10", scope, "分桶后可用桶 <2（单桶样本需 ≥10）", refs, "无需动作",
                                       as_of=as_of, n=len(rows), coverage=coverage, window=cur_win)
    lo = table[0]["ttft_p50_ms"]
    hi = max(t["ttft_p50_ms"] for t in table)
    return _perf_diag_env("D10", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          len(rows), 0, coverage, {"buckets": table},
                          {"min_group_n": 100, "bucket_n_min": 10},
                          "输入规模分桶的 TTFT P50 自 %d 到 %d ms（可能相关，不承诺因果）" % (lo, hi),
                          refs, "结合上下文规模理解延迟", as_of=as_of)


def _perf_diag_d11(cur, base, scope, cur_win, refs, as_of, excluded=0, coverage=None):
    """D11 cache 变化：同组两窗各 ≥50 可比请求（fresh/cache 口径一致），比例差 ≥20pp。"""
    def ratio(samples):
        n = cached = 0
        for s in samples:
            cc, cr = s.get("cache_creation"), s.get("cache_read")
            if not isinstance(cc, int) or not isinstance(cr, int) or cc < 0 or cr < 0:
                continue
            n += 1
            if cr > 0:
                cached += 1
        return (cached / float(n) if n else None), n
    cur_r, cur_n = ratio(cur)
    base_r, base_n = ratio(base)
    if cur_n < _PERF_DIAG_D11_MIN or base_n < _PERF_DIAG_D11_MIN or cur_r is None or base_r is None:
        return _perf_diag_insufficient("D11", scope, "可比 cache 样本不足（需两窗各 ≥50，实得 %d/%d）" % (cur_n, base_n),
                                       refs, "无需动作", as_of=as_of, n=cur_n, base_n=base_n, coverage=coverage, window=cur_win)
    diff = abs(cur_r - base_r)
    threshold = {"diff_pp_min": 20.0}
    if diff >= 0.20:
        return _perf_diag_env("D11", "observed", "warning", scope, cur_win, {"from_ms": None, "to_ms": None}, cur_n, base_n, coverage,
                              {"cur_cached_ratio": round(cur_r, 4), "base_cached_ratio": round(base_r, 4)},
                              threshold, "cache 命中比例变化 %.0f 个百分点（变化事实，查看 context）" % (diff * 100),
                              refs, "查看上下文变化；不自动压缩", excluded=excluded, as_of=as_of)
    return _perf_diag_env("D11", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None}, cur_n, base_n, coverage,
                          {"cur_cached_ratio": round(cur_r, 4), "base_cached_ratio": round(base_r, 4)},
                          threshold, "cache 比例稳定（差 <20pp）", refs, "无需动作", as_of=as_of)


def _perf_diag_d13(lanes, scope, cur_win, refs, as_of):
    """D13 线路差异：同模型下两条**线路**（provider）各自 ≥50，且每条 lane 内同窗口/同来源
    （计时方法一致）——lane 键含 window_from+source，不跨方法凑数。"""
    usable = [(k, v) for k, v in lanes.items() if len(v["vals"]) >= 50]
    by_model = {}
    for k, v in usable:
        # 同模型＋同计时方法＋同来源＋同主子（任务特征）下跨线路配对：两 lane 各 ≥50 才可比（§D13）
        by_model.setdefault((k[1], k[2], k[3], k[4]), []).append((k, v))
    pairs = [(m, ls) for m, ls in by_model.items() if len(ls) >= 2]
    if not pairs:
        return _perf_diag_insufficient("D13", scope, "可比线路不足（同模型下两条线路各 ≥50 且同窗口/同来源）",
                                       refs, "无需动作", as_of=as_of, window=cur_win)
    pairs.sort(key=lambda x: (-max(len(v["vals"]) for _, v in x[1]), x[0]))
    pair_key, ls = pairs[0]
    ls = sorted(ls, key=lambda kv: kv[0][0])[:4]
    table = []
    for key, v in ls:
        vals = sorted(v["vals"])
        table.append({"provider": key[0], "model": key[1], "window_from": key[2], "source": key[3],
                      "is_child": bool(key[4]),
                      "err_counting": "same (provider, model, source, is_child) prefix across timing windows",
                      "n": len(vals), "tps_p50": _perf_nearest_rank(vals, 50, min_n=1),
                      "tps_p90": _perf_nearest_rank(vals, 90, min_n=1),
                      "errors": v["errors"], "cancelled": v["cancelled"], "coverage": v["coverage"]})
    return _perf_diag_env("D13", "possible", "info", scope, cur_win, {"from_ms": None, "to_ms": None},
                          sum(len(v["vals"]) for _, v in ls), 0, None, {"model": pair_key[0], "lanes": table},
                          {"min_lane_n": 50, "auto_switch": False, "same_method_per_lane": True},
                          "模型 %s 两线路的观察比较（不自动切换；非模型质量评估）" % pair_key[0],
                          refs, "如需切换线路请人工决策", as_of=as_of)


def _perf_op_diagnostics(context, session, tables, mu_cols, opts, as_of):
    """diagnostics（P5 §D01–D13，T24–T26）：本地规则引擎，不调 LLM/不联网/不自动改配置。
    样本＝严格 reader 扫线（窗口 30 天、started_at 降序、上限 _PERF_HIST_SCAN_MAX 流式）＋_perf_request_metrics 资格口径；
    分组键 (provider, model, source_bucket, is_child)——与 models 的 parentage 口径对齐，
    legacy 子行（NULL source）不再混进 main 组。当前窗＝每分组最近 ≤20 个有效样本（≥10 才
    比较），基准窗＝当前窗起点前 7 天同分组（严格 <，与当前窗不重叠，天然排除「历史包含
    当前值」）。覆盖门逐分组：eligible/scanned <80% 的分组比较规则降级 insufficient。
    D04 用跨分组池（近 60 个有效样本，规格需 ≥30）；D10/D11 分组级窗口（≥100 / 两窗各 ≥50）。
    错误分类读宿主标准 error_code/error_type（缺列再落 message 关键词）。D06/D12 需要内核外
    证据 → 如实 insufficient。cursor 无效。"""
    if opts.get("cursor") is not None:
        raise PerfFailure("INVALID_REQUEST", "cursor is not valid for diagnostics (it is not paginated)")
    scope = opts["scope"]
    # G11 作用域如实：project 不再扩成 all（扩大会把别的项目的样本混进诊断证据）；
    # _perf_op_filter 原生支持 session/turn/project/all（project 需要 session 表，缺席
    # 时 UNSUPPORTED fail-closed，不静默降级）。
    scope_effective = scope["kind"]
    win = {"since_ms": as_of - 30 * _PERF_DAY_MS, "until_ms": as_of}
    paged = dict(opts, window=win)
    join, where, args, has_session = _perf_op_filter(paged, "started_at", tables)
    rev = _perf_revision(session, join, where, args)
    rows, truncated = _perf_scan_desc(session, tables, mu_cols, join, where, args, has_session)
    covers = _perf_covers(session._con)
    samples_by_group = {}
    scanned_by_group = {}
    group_eligible = {}
    err_by_lane = {}
    cancel_by_lane = {}
    scanned = 0   # 流式扫描没有 len(rows)：自己数（每行必计，与旧 len 口径一致）
    for row in rows:
        scanned += 1
        m = _perf_request_metrics(row, covers)
        key = (row.get("provider_id"), row.get("model_id"), m["window_from"],
               _perf_source_bucket(row.get("query_source")),
               1 if row.get("is_child") else 0)
        scanned_by_group[key] = scanned_by_group.get(key, 0) + 1
        # D13 lane 的成败/取消计数：错误行无计时窗（window_from="start"），按
        # (provider, model, source, is_child) 4 元组聚合——并入同前缀的全部 lane
        if row.get("status") in ("error", "cancelled"):
            k4 = (key[0], key[1], key[3], key[4])
            dst = err_by_lane if row.get("status") == "error" else cancel_by_lane
            dst[k4] = dst.get(k4, 0) + 1
        if not m["eligible"] or m["tps"] is None:
            continue
        group_eligible[key] = group_eligible.get(key, 0) + 1
        samples_by_group.setdefault(key, []).append({
            "at": int(row["started_at"]), "ttft_ms": m["ttft_ms"], "tps": m["tps"],
            "retry_count": row.get("retry_count") if isinstance(row.get("retry_count"), int) else 0,
            "input_tokens": row.get("input_tokens") if isinstance(row.get("input_tokens"), int) else None,
            "cache_creation": row.get("cache_creation_input_tokens") if isinstance(row.get("cache_creation_input_tokens"), int) else None,
            "cache_read": row.get("cache_read_input_tokens") if isinstance(row.get("cache_read_input_tokens"), int) else None,
        })

    def group_cov(key):
        sc = scanned_by_group.get(key, 0)
        return (group_eligible.get(key, 0) / float(sc)) if sc else None

    # 错误样本（P1 修复：独立有界查询，读宿主标准 error_code/error_type，缺列落 message）。
    # G11：作用域过滤与主扫面同源（_perf_op_filter），session/turn/project 各自隔离，
    # 不再只在 session 档过滤、其余档全库混采。
    err_rows = []
    err_cols = [c for c in ("error_code", "error_type", "error_message") if c in mu_cols]
    if err_cols:
        epaged = dict(opts, window={"since_ms": as_of - _PERF_DIAG_BASE_DAYS * _PERF_DAY_MS,
                                    "until_ms": as_of})
        ejoin, ewhere, eargs, _ehas = _perf_op_filter(epaged, "started_at", tables)
        econd = (ewhere + " and m.status = 'error'") if ewhere else " where m.status = 'error'"
        erows = session.read(
            "select m.started_at, %s from model_usage m%s%s"
            " order by m.started_at desc limit %d"
            % (", ".join("m." + c for c in err_cols), ejoin, econd, _PERF_DIAG_ERR_CAP),
            eargs, limit=_PERF_DIAG_ERR_CAP)
        for r in erows:
            if r["started_at"] is None:
                continue
            err_rows.append({"cls": _perf_diag_error_class(
                r.get("error_code") if "error_code" in err_cols else None,
                r.get("error_type") if "error_type" in err_cols else None,
                r.get("error_message") if "error_message" in err_cols else None), "at": int(r["started_at"])})

    # 工具样本（近 14 天降序取最新 2000 再回正序：升序截断会把「最新端」证据整段丢掉）
    tool_rows = []
    base_tool_rows = []
    if "tool_usage" in tables:
        tt_cols = _perf_columns(session._con, "tool_usage")
        if {"tool_name", "started_at", "completed_at", "status"} <= tt_cols:
            # G11：工具样本同样按作用域隔离（session/turn 按会话、project 经 session 表）
            tscope_where, tscope_args = "", []
            if scope_effective in ("session", "turn"):
                tscope_where = " and session_id = ?"
                tscope_args = [scope.get("session_id") or ""]
            elif scope_effective == "project" and has_session:
                tscope_where = " and session_id in (select id from session where project_id = ?)"
                tscope_args = [scope.get("project_id")]
            trows = session.read(
                "select tool_name, status, started_at, completed_at from tool_usage"
                " where completed_at >= ? and completed_at < ? and status in ('completed','error')%s"
                " order by completed_at desc limit %d"
                % (tscope_where, _PERF_DIAG_TOOL_CAP,),
                tuple([as_of - 2 * _PERF_DIAG_BASE_DAYS * _PERF_DAY_MS, as_of] + tscope_args))
            diag_cur_from = as_of - _PERF_DIAG_BASE_DAYS * _PERF_DAY_MS
            for r in reversed(trows):
                if r["started_at"] is None or r["completed_at"] is None or r["completed_at"] < r["started_at"]:
                    continue
                ent = {"name": _perf_tool_class(r["tool_name"] or ""), "dur_ms": r["completed_at"] - r["started_at"],
                       "at": int(r["completed_at"])}
                if r["completed_at"] >= diag_cur_from:
                    tool_rows.append(ent)
                else:
                    base_tool_rows.append(ent)
    # G11/D07：最近 5 分钟窗口锚在 as_of（op 负责切窗）——不再锚在最后一条样本上
    # （样本整体变旧时窗口会跟着漂，规则把旧活动误当「刚刚」）。
    recent5 = [r for r in tool_rows if r["at"] >= as_of - 5 * 60000] if tool_rows else []

    # 轮跨度（D08 观测）：session/turn 按会话、project 经 session 表、all 跨会话（各有界 10）
    turn_spans = []
    if "turn_usage" in tables:
        tu_cols = _perf_columns(session._con, "turn_usage")
        if {"turn_id", "started_at", "completed_at"} <= tu_cols:
            if scope_effective in ("session", "turn"):
                tuspans = session.read(
                    "select turn_id, started_at, completed_at from turn_usage where session_id = ?"
                    " and completed_at is not null and started_at is not null order by completed_at desc limit 10",
                    (scope.get("session_id") or "",))
            elif scope_effective == "project" and has_session:
                tuspans = session.read(
                    "select turn_id, started_at, completed_at from turn_usage where session_id in"
                    " (select id from session where project_id = ?)"
                    " and completed_at is not null and started_at is not null order by completed_at desc limit 10",
                    (scope.get("project_id"),))
            else:
                tuspans = session.read(
                    "select turn_id, started_at, completed_at from turn_usage"
                    " where completed_at is not null and started_at is not null order by completed_at desc limit 10")
            for r in tuspans:
                if r["completed_at"] >= r["started_at"]:
                    turn_spans.append({"turn_id": r["turn_id"], "dur_ms": r["completed_at"] - r["started_at"]})

    def refs_for(kind, extra=None):
        ref = {"kind": kind, "window": win}
        if extra:
            ref.update(extra)
        return [ref]

    rules = []
    all_scope = {"kind": scope_effective,
                 "session_id": scope.get("session_id") if scope_effective in ("session", "turn") else None,
                 "turn_id": scope.get("turn_id") if scope_effective == "turn" else None}
    for key in sorted(samples_by_group, key=lambda k: -len(samples_by_group[k]))[:_PERF_DIAG_FINDINGS_PER_RULE]:
        samples = sorted(samples_by_group[key], key=lambda x: x["at"])
        cur, base, cur_win, base_win = _perf_diag_windows(samples)
        gscope = {"kind": scope_effective,
                  "session_id": scope.get("session_id") if scope_effective in ("session", "turn") else None,
                  "turn_id": scope.get("turn_id") if scope_effective == "turn" else None,
                  "group": {"provider_id": key[0], "model_id": key[1], "window_from": key[2],
                            "source": key[3], "is_child": bool(key[4])}}
        refs = refs_for("trace", {"group": {"provider_id": key[0], "model_id": key[1]}})
        cov = group_cov(key)
        if cov is not None and cov < _PERF_DIAG_COV_MIN:   # 覆盖门逐分组（§基准 ≥80%）
            cov_reason = "分组数据覆盖 %.0f%% <80%%：不触发比较规则" % (cov * 100)
            rules.append(_perf_diag_insufficient("D01", gscope, cov_reason, refs,
                                                 "观察供应商状态与限流；不下服务端结论", as_of=as_of,
                                                 n=len(cur), base_n=len(base), coverage=cov, window=cur_win))
            rules.append(_perf_diag_insufficient("D02", gscope, cov_reason, refs, "下钻样本对比",
                                                 as_of=as_of, n=len(cur), base_n=len(base), coverage=cov, window=cur_win))
            rules.append(_perf_diag_insufficient("D10", gscope, cov_reason, refs, "无需动作",
                                                 as_of=as_of, n=len(samples), coverage=cov, window=cur_win))
            rules.append(_perf_diag_insufficient("D11", gscope, cov_reason, refs, "无需动作",
                                                 as_of=as_of, n=len(samples), coverage=cov, window=cur_win))
            continue
        rules.append(_perf_diag_d01(cur, base, gscope, cur_win, base_win, refs, as_of, coverage=cov))
        rules.append(_perf_diag_d02(cur, base, gscope, cur_win, base_win, refs, as_of, coverage=cov))
        rules.append(_perf_diag_d10(samples, gscope, cur_win, refs, as_of, coverage=cov))
        cur11, base11, cw11, bw11 = _perf_diag_windows(samples, cur_max=_PERF_DIAG_D11_MIN)
        rules.append(_perf_diag_d11(cur11, base11, gscope, cw11, refs, as_of, coverage=cov))
    if not samples_by_group:   # 空库/空窗：13 规则稳定契约，不足如实说
        empty_ref = refs_for("trace")
        for rid, act in (("D01", "观察供应商状态与限流"), ("D02", "下钻样本对比"), ("D10", "无需动作"), ("D11", "无需动作")):
            rules.append(_perf_diag_insufficient(rid, all_scope, "窗口内没有可评样本", empty_ref, act, as_of=as_of))
    # D04：跨分组池（近 60 有效样本，规格需 ≥30）
    pool = sorted([x for key in samples_by_group for x in samples_by_group[key]], key=lambda x: x["at"])
    pcur, pbase, pcur_win, pbase_win = _perf_diag_windows(pool, cur_max=_PERF_DIAG_D04_POOL)
    global_cov = _perf_diag_coverage_ratio(sum(group_eligible.values()), scanned)
    rules.append(_perf_diag_d04(pcur, pbase, all_scope, pcur_win, refs_for("trace"), as_of, coverage=global_cov))
    rules.append(_perf_diag_d05(err_rows, all_scope,
                                {"from_ms": as_of - _PERF_DIAG_BASE_DAYS * _PERF_DAY_MS, "to_ms": as_of},
                                refs_for("trace"), as_of))
    rules.append(_perf_diag_d03(tool_rows, base_tool_rows, all_scope, pcur_win, refs_for("trace"), as_of))
    rules.append(_perf_diag_d07(recent5, len(tool_rows), all_scope, pcur_win, refs_for("trace"), as_of))
    rules.append(_perf_diag_d09(tool_rows, all_scope, pcur_win, refs_for("trace"), as_of))
    rules.append(_perf_diag_d08(turn_spans, all_scope, pcur_win, refs_for("trace"), as_of))
    # D13 lanes：键含 window_from+source（不跨方法凑 ≥50）；同模型两线路
    lanes = {}
    lane_keys = [k for k in set(list(samples_by_group.keys()) + list(err_by_lane.keys()) + list(cancel_by_lane.keys()))
                 if len(k) == 5]   # 只认 5 元组 lane 键（历史 4 元组计数键的残留不进 lanes）
    for key in lane_keys:
        k4 = (key[0], key[1], key[3], key[4])
        g = lanes.setdefault(key, {"vals": [], "errors": err_by_lane.get(k4, 0),
                                   "cancelled": cancel_by_lane.get(k4, 0),
                                   "total": scanned_by_group.get(key, 0)})
        g["vals"] = [x["tps"] for x in samples_by_group.get(key, []) if x.get("tps") is not None]
        # (provider, model, window_from, source, is_child)：lane 内同计时方法/同任务特征
    for lk, g in lanes.items():
        g["coverage"] = (len(g["vals"]) / float(g["total"])) if g["total"] else None
    rules.append(_perf_diag_d13(lanes, all_scope, pcur_win, refs_for("trace"), as_of))
    rules.append(_perf_diag_insufficient("D06", all_scope,
                                         "需要实时活动上下文（heartbeat/事件流），内核静态库不可判定",
                                         refs_for("trace"), "在 HUD 活动状态下观察；不自动重启", as_of=as_of))
    rules.append(_perf_diag_insufficient("D12", all_scope,
                                         "需要资源中心可信时间轴与工具时间同设备对齐；本仓未接入",
                                         refs_for("trace"), "在资源中心人工对照", as_of=as_of))
    eligible_n = sum(group_eligible.values())
    truncated = truncated[0]   # 流式扫描：迭代耗尽后才知道是否触顶（+1 判定）
    cov_ratio = _perf_diag_coverage_ratio(eligible_n, scanned)
    order = {r["rule_id"]: i for i, r in enumerate([{"rule_id": "D%02d" % i} for i in range(1, 14)])}
    rules.sort(key=lambda r: (order.get(r["rule_id"], 99), -(r["n"] or 0)))
    coverage = {"eligible": eligible_n, "total": scanned, "ratio": cov_ratio,
                "from_ms": win["since_ms"], "to_ms": as_of, "partial": False, "truncated": truncated}
    data = {"scope_effective": scope_effective, "rules": rules, "revision": rev}
    return _perf_query_envelope("diagnostics", context, session, opts, as_of, coverage, data, None)


def _perf_op_models(context, session, tables, mu_cols, opts, as_of):
    """models（P2 冻结 §2.3）：按可比组 (provider_id, model_id, window_from, source) 聚合，
    组升序、上限 64（超出截断只留前 64 组）；分位门槛 p10/p50≥10、p90≥30、p95≥100、
    p99≥500；TTFT 只取 >0 样本、e2e 取全部终态行、可靠性按组内全部终态行（取消不计
    失败）、retry_ratio 只认已知计数；一遍累积（流式扫描不物化行），触顶 coverage.truncated。"""
    if opts.get("cursor") is not None:
        raise PerfFailure("INVALID_REQUEST", "cursor is not valid for models (it is not paginated)")
    win, _pinned = _perf_pinned_window(opts, as_of)
    paged = dict(opts, window=win)
    join, where, args, has_session = _perf_op_filter(paged, "started_at", tables)
    rows, scan_truncated = _perf_scan_desc(session, tables, mu_cols, join, where, args,
                                           has_session)
    covers = _perf_covers(session._con)
    groups = {}
    excluded = {}
    eligible = total = 0
    times = []
    partial = False
    for row in rows:
        st, ct = row.get("started_at"), row.get("completed_at")
        if st is not None and _is_finite_num(st) and st >= 0:
            times.append(st)   # 覆盖范围与扫描同轴（started_at）
        if ((ct is None and row.get("status") in _PERF_TERMINAL_STATUS)
                or (ct is not None and not (_is_finite_num(ct) and ct >= 0))
                or (st is not None and not (_is_finite_num(st) and st >= 0))):
            partial = True
        m = _perf_request_metrics(row, covers)
        if m["ineligible_reason"] is not None:
            excluded[m["ineligible_reason"]] = excluded.get(m["ineligible_reason"], 0) + 1
        else:
            eligible += 1
        key = (row.get("provider_id"), row.get("model_id"), m["window_from"],
               "sub" if row.get("is_child") else _perf_source_bucket(row.get("query_source")))
        # 一遍聚合（流式扫描不物化行）：每组只留标量累积器与分位样本表（数字列表），
        # 原「先收 (row, m) 二遍再算」的中间结构与输出逐字节一致。
        g = groups.get(key)
        if g is None:
            g = groups[key] = {
                "n": 0, "counts": {"completed": 0, "error": 0, "cancelled": 0, "running": 0,
                                   "unknown": 0},
                "g_excluded": {}, "g_partial": False, "tps_vals": [], "ttft_vals": [],
                "e2e_vals": [], "g_eligible": 0,
                "w": {"n": 0, "out_sum": 0, "ms_sum": 0, "excluded": {}},
                "rc_known": 0, "rc_with": 0, "rc_unknown": 0}
        g["n"] += 1
        status = row.get("status")
        g["counts"][status if status in g["counts"] else "unknown"] += 1
        if m["ineligible_reason"] is not None:
            g["g_excluded"][m["ineligible_reason"]] = g["g_excluded"].get(m["ineligible_reason"], 0) + 1
        if ((ct is None and status in _PERF_TERMINAL_STATUS)
                or (ct is not None and not (_is_finite_num(ct) and ct >= 0))
                or (st is not None and not (_is_finite_num(st) and st >= 0))):
            g["g_partial"] = True
        wa = g["w"]
        if m["eligible"] is not True:
            reason = m["ineligible_reason"] or "unknown"
            wa["excluded"][reason] = wa["excluded"].get(reason, 0) + 1
        elif not (_is_finite_num(m["output_tokens"]) and _is_finite_num(m["gen_ms"])):
            wa["excluded"]["non_finite"] = wa["excluded"].get("non_finite", 0) + 1
        else:
            wa["out_sum"] += m["output_tokens"]
            wa["ms_sum"] += m["gen_ms"]
            wa["n"] += 1
        if m["eligible"]:
            g["g_eligible"] += 1
            # 分位样本用未取整的原始 tps（§2：内部保留浮点，输出最多 4 位小数）
            g["tps_vals"].append(m["output_tokens"] * 1000.0 / m["gen_ms"])
        if m["ttft_ms"] is not None:
            g["ttft_vals"].append(m["ttft_ms"])
        if status in _PERF_TERMINAL_STATUS:
            if _is_finite_num(ct) and _is_finite_num(st):
                g["e2e_vals"].append(ct - st)
            rc = row.get("retry_count")
            if rc is not None and _is_finite_num(rc) and rc >= 0:
                g["rc_known"] += 1
                if rc > 0:
                    g["rc_with"] += 1
            else:
                g["rc_unknown"] += 1
        total += 1
    truncated = scan_truncated[0]   # 流式扫描：迭代耗尽后才知道是否触顶（+1 判定）
    keys = sorted(groups, key=_perf_group_sort_key)
    groups_truncated = len(keys) > _PERF_GROUPS_MAX
    out = []
    for key in keys[:_PERF_GROUPS_MAX]:
        g = groups[key]
        pcts = _perf_percentiles(sorted(g["tps_vals"]))
        for pm in pcts.values():
            pm["unit"] = "tok/s"
        ttft_pcts = _perf_percentiles(sorted(g["ttft_vals"]))
        for pm in ttft_pcts.values():
            pm["unit"] = "ms"
        e2e_pcts = _perf_percentiles(sorted(g["e2e_vals"]))
        for pm in e2e_pcts.values():
            pm["unit"] = "ms"
        w = _perf_weighted_tps_from_acc(g["w"])
        weighted = {k: w[k] for k in ("value", "unit", "method", "n", "accuracy", "reason")}
        retry = _perf_retry_ratio_from_acc(g["rc_known"], g["rc_with"], g["rc_unknown"])
        out.append({
            "provider_id": key[0], "model_id": key[1], "window_from": key[2], "source": key[3],
            "n": g["g_eligible"],
            "tps": {"weighted": weighted, "p10": pcts["p10"], "p50": pcts["p50"],
                    "p90": pcts["p90"], "p95": pcts["p95"], "p99": pcts["p99"]},
            "ttft_ms": {"p50": ttft_pcts["p50"], "p90": ttft_pcts["p90"],
                        "p95": ttft_pcts["p95"], "p99": ttft_pcts["p99"]},
            "e2e_ms": {"p50": e2e_pcts["p50"], "p90": e2e_pcts["p90"], "p95": e2e_pcts["p95"]},
            "reliability": _perf_reliability(g["counts"]),
            "retry_ratio": retry,
            "coverage": {"eligible": g["g_eligible"], "total": g["n"],
                         "excluded_by_reason": g["g_excluded"], "partial": g["g_partial"]}})
    coverage = {"eligible": eligible, "total": total, "excluded_by_reason": excluded,
                "from_ms": min(times) if times else None, "to_ms": max(times) if times else None,
                "partial": partial, "truncated": truncated}
    data = {"method": "derived_token_window", "sample_cap": _PERF_HIST_SCAN_MAX,
            "truncated": groups_truncated, "groups": out}
    return _perf_query_envelope("models", context, session, opts, as_of, coverage, data, None)


# ==================== P3 追踪算法纯函数（冻结 §2/§3） ====================
# KPI 互斥六桶与关键路径。JS 侧镜像只做选区统计与瀑布几何（ZUsagePerfMetrics.traceKpi /
# waterfallGeometry，同在 src/overlay/05-perf-metrics.js），路径只在服务端算；手算期望
# 共用 tests/helpers/perf_scenarios.json 的 trace_kpi 条目。纪律沿用 P2 指标区块：无
# I/O、无全局状态、int 毫秒不提前舍入；证据不足一律降级——绝不造边、绝不静默假全量。

_PERF_TRACE_CLOCK_SKEW_MAX = 5 * 60 * 1000   # 父子时钟差上限（冻结 §3-2：超 5min 不判先后）


def _perf_trace_kpi(items, wall=None, truncated=False):
    """KPI 扫线（冻结 §2/§3-1）：items=(start_ms, end_ms, category[, id])，category ∈
    gen/wait/tool/other/unknown（表外类目归 other，与 _perf_intervals 同款）。互斥六桶：
    每时刻只入一类，两类以上并行（unknown 类并行也在此列）入 overlap；端点同刻先 end
    后 start（P2 intervals 同纪律：峰值不虚高、与输入顺序无关）。working=去重后原时长
    之和（可 > wall）；active=并集裁剪到 wall 内的长度；wall 缺失或不合法（hi≤lo/非有
    限，不修不猜）时取叶子包络（「无容器取叶子 min~max」），两皆无 → wall None。
    coverage=complete 仅当无截断、无排除（重复 id／缺端点／非有限／负值／反向／整段越出
    墙钟）、无裁剪——此时墙内未覆盖空档入 unknown_ms、六桶之和==wall；一旦 partial，
    空档不入桶（可能有没看到的活动落在里面，差值=未覆盖），绝不假全量（T17）。"""
    buckets = dict.fromkeys(("gen_ms", "wait_ms", "tool_ms", "other_ms", "overlap_ms",
                             "unknown_ms"), 0)
    working = 0
    peak = 0
    bad = False          # 任一排除/裁剪 → partial（截断由调用方经 truncated 传入）
    seen = set()
    spans = []
    for item in items:
        ident = item[3] if len(item) > 3 else None
        if ident is not None:
            if ident in seen:   # 重复 id 只认第一条（P2 intervals 同款）
                bad = True
                continue
            seen.add(ident)
        start, end, cat = item[0], item[1], item[2]
        if start is None or end is None or not (_is_finite_num(start) and _is_finite_num(end)):
            bad = True
            continue
        start, end = int(start), int(end)
        if start < 0 or end < 0 or end < start:
            bad = True
            continue
        working += end - start
        spans.append((start, end, cat if cat in ("gen", "wait", "tool", "other", "unknown")
                      else "other"))
    lo = hi = None
    wall_bad = wall is not None and not (len(wall) == 2 and _is_finite_num(wall[0])
                                         and _is_finite_num(wall[1]) and wall[1] > wall[0])
    if wall is not None and not wall_bad:
        lo, hi = int(wall[0]), int(wall[1])
    elif spans:
        lo = min(sp[0] for sp in spans)
        hi = max(sp[1] for sp in spans)
    marks = {}
    for start, end, cat in spans:
        if lo is None:
            cs, ce = start, end
        else:
            if start >= hi or end <= lo:
                bad = True        # 整段在墙钟外（P2 的 outside_wall，这里并入 partial）
                continue
            cs = start if start > lo else lo
            ce = end if end < hi else hi
            if cs > start or ce < end:
                bad = True        # clip 部分不得冒充真实持续（P2 语义铁律）
        if ce > cs:   # 零长跨度合法但不产生标记
            marks.setdefault(cs, []).append((cat, 1))
            marks.setdefault(ce, []).append((cat, -1))
    complete = not (bad or truncated or wall_bad)   # 墙钟不合法（hi≤lo/非有限）也算 partial
    wall_ms = None
    active_ms = 0
    if lo is not None:
        wall_ms = hi - lo
        active = {}
        prev = lo
        for t in sorted(marks):
            if t > prev:
                dt = t - prev
                n = sum(active.values())
                if n > 1:
                    buckets["overlap_ms"] += dt
                    active_ms += dt
                elif n == 1:
                    only = next(iter(active))
                    buckets[only + "_ms"] += dt
                    active_ms += dt
                elif complete:
                    buckets["unknown_ms"] += dt   # 完整知识下的真空闲；partial 时不假全量
            # 同刻先 end 后 start：结束批与开始批各测一次峰值（P2 intervals 同款结构）
            for cat, delta in marks[t]:
                if delta < 0:
                    active[cat] = active.get(cat, 0) + delta
                    if not active[cat]:
                        del active[cat]
            n = sum(active.values())
            if n > peak:
                peak = n
            for cat, delta in marks[t]:
                if delta > 0:
                    active[cat] = active.get(cat, 0) + delta
                    if not active[cat]:
                        del active[cat]
            n = sum(active.values())
            if n > peak:
                peak = n
            prev = t
        if prev < hi and complete:
            buckets["unknown_ms"] += hi - prev
    return {"wall_ms": wall_ms, "working_ms": working, "active_ms": active_ms,
            "buckets": buckets, "peak": peak,
            "coverage": "complete" if complete else "partial"}


def _perf_trace_path(turns, links):
    """关键路径（冻结 §3-2 / ADR-P05）。turns=[{"turn_id","start","end","leaves":[…],
    "agents":[…]}]：leaves/agents 是 span 字典（id/start/end 毫秒；agents 的 id 即
    「agent:<子会话 id>」跨度 id）。links 只认证据边：spawn=父子会话 sessions.parent_id
    链（from=「turn:<轮 id>」，to=agent 跨度 id），join=「实际决定后续开始」的前置——
    本函数按证据规则现推期望边（子会话 end 最晚者、且全部派出后第一个开始的叶子严格晚
    于它结束）并与调用方给的边核对：缺边、错边、并列最晚（说不清谁决定）都是证据不足。
    轮内叶子与子代理按同一时钟接力（u.end ≤ v.start 才算先后，end 序 DP 天然满足），
    这是轮任务内部时间序，不是跨实体依赖推断；跨轮无证据边，路径不跨轮。环／悬空／跨钟
    （link 自带 skew 超 5min，或子会话先于父轮超 5min）／类型未知／证据不足 →
    status=degraded+reason，不造边。proven 时 nodes 按路径顺序、edges=核对过的证据边、
    blocking_ms=路径上不重叠阻塞贡献之和（轮容器权重 0 不进链——同任务父容器不计子
    span；叶子按时长、子代理按其墙钟）；没有可排序节点时无路径可证，blocking 写 null
    （「没有路径」不冒充「零阻塞」）。degraded 时 nodes/edges 空、blocking null、
    slow_branch_turn_id=完成最晚的叶子（子代理按墙钟终点视同分支叶子）所在轮。"""

    groups = {}
    for g in turns:
        groups[g.get("turn_id")] = {"start": g.get("start"), "end": g.get("end"),
                                    "leaves": list(g.get("leaves") or ()),
                                    "agents": list(g.get("agents") or ())}

    def valid_span(sp):
        return (_is_finite_num(sp.get("start")) and _is_finite_num(sp.get("end"))
                and sp.get("end") >= sp.get("start") and sp.get("start") >= 0)

    def slow_branch_turn():
        # 完成最晚者所在轮：叶子与子代理都算分支末端（子代理按墙钟终点）；并列取更晚
        # 开始、再取轮 id／span id 的字典序，输出确定
        best_key = best_tid = None
        for tid, g in groups.items():
            for sp in g["leaves"] + g["agents"]:
                if not valid_span(sp):
                    continue
                key = (int(sp["end"]), int(sp["start"]), str(tid), str(sp.get("id")))
                if best_key is None or key > best_key:
                    best_key, best_tid = key, tid
        return best_tid

    def degraded(reason):
        return {"status": "degraded", "reason": reason, "nodes": [], "edges": [],
                "slow_branch_turn_id": slow_branch_turn(), "blocking_ms": None}

    universe = set()
    agent_home = {}
    for tid, g in groups.items():
        universe.add("turn:%s" % (tid,))
        for sp in g["leaves"] + g["agents"]:
            if sp.get("id") is not None:
                universe.add(sp["id"])
        for a in g["agents"]:
            if a.get("id") is not None:
                agent_home[a["id"]] = tid

    def derive_join(g):
        """冻结的 join 证据规则。返回 (状态, 期望边)："none"=没有可排序子会话（无需
        join）；"no_cont"=子会话之后没有接力叶子（无需 join）；"ok"=可证，期望边必须
        在场；"unprovable"=接力叶子在场但决定关系不可证（并列最晚，或叶子不晚于最晚
        结束）——宁可降级不造边。「下一叶子」＝全部子会话派出后第一个开始的有效叶子
        （缺 end 的叶子给不出先后，不参与）。"""
        agents = [a for a in g["agents"] if valid_span(a)]
        if not agents:
            return "none", None
        max_end = max(int(a["end"]) for a in agents)
        latest = [a for a in agents if int(a["end"]) == max_end]
        wave_last = max(int(a["start"]) for a in agents)
        cont = None
        for leaf in sorted((l for l in g["leaves"] if valid_span(l)),
                           key=lambda l: (int(l["start"]), str(l.get("id")))):
            if int(leaf["start"]) > wave_last:
                cont = leaf
                break
        if cont is None:
            return "no_cont", None
        if len(latest) != 1 or int(cont["start"]) <= max_end:
            return "unprovable", None
        return "ok", (latest[0]["id"], cont["id"])

    link_pairs = []
    for lk in links or ():
        typ, src, dst = lk.get("type"), lk.get("from"), lk.get("to")
        if typ not in ("spawn", "join"):
            return degraded("unknown_edge")
        if src not in universe or dst not in universe:
            return degraded("dangling")
        skew = lk.get("skew_ms")
        if skew is not None and (not _is_finite_num(skew)
                                 or abs(skew) > _PERF_TRACE_CLOCK_SKEW_MAX):
            return degraded("cross_clock")
        link_pairs.append((typ, src, dst))
    # 环检测先于证据核对：调用方给的边成环必须报 cycle，而不是先撞上别的门
    adj = {}
    for _typ, src, dst in link_pairs:
        adj.setdefault(src, []).append(dst)
    state = {}   # 0=在栈、1=已完成（迭代 DFS，避免深递归）
    for root in sorted(adj):
        if state.get(root) is not None:
            continue
        state[root] = 0
        stack = [(root, iter(adj[root]))]
        while stack:
            node, it = stack[-1]
            nxt = next(it, None)
            if nxt is None:
                state[node] = 1
                stack.pop()
                continue
            st = state.get(nxt)
            if st == 0:
                return degraded("cycle")
            if st is None:
                state[nxt] = 0
                stack.append((nxt, iter(adj.get(nxt, ()))))
    # 证据核对：spawn 必须指向「from 轮」自己的子会话且时钟可比；join 必须恰好是证据
    # 规则推出的那条
    for typ, src, dst in link_pairs:
        if typ == "spawn":
            home = agent_home.get(dst)
            if home is None or src != "turn:%s" % (home,):
                return degraded("unknown_edge")
            g, agent = groups[home], next(a for a in groups[home]["agents"] if a.get("id") == dst)
            if (valid_span(agent) and _is_finite_num(g.get("start"))
                    and int(agent["start"]) < int(g["start"]) - _PERF_TRACE_CLOCK_SKEW_MAX):
                return degraded("cross_clock")   # 子会话先于父轮超 5min：时钟不可比，不判先后
        else:
            status, expected = derive_join(groups[agent_home[src]]) if src in agent_home \
                else ("none", None)
            if status != "ok" or (src, dst) != expected:
                return degraded("unknown_edge")
    # join 完整性门：可证的 join 缺边、或接力在场却不可证，都按证据不足降级（T17 同源：
    # 证据不足就 degraded，不静默装作没有并行）
    for g in groups.values():
        status, expected = derive_join(g)
        if status == "unprovable":
            return degraded("unknown_edge")
        if status == "ok" and not any(lp[0] == "join" and (lp[1], lp[2]) == expected
                                      for lp in link_pairs):
            return degraded("unknown_edge")
    edges_out = [{"type": t, "from": s, "to": d}
                 for t, s, d in sorted(set(link_pairs))]
    # 最长路（end 序 DP）：u 可为 v 的前驱当且仅当 u.end ≤ v.start——接力即非重叠，
    # 路径上的阻塞贡献天然不重叠；同权取 id 序小者，输出确定
    best_path = []
    best_weight = None
    for tid in sorted(groups, key=str):
        g = groups[tid]
        nodes = []
        for sp in g["leaves"] + g["agents"]:
            if not valid_span(sp):
                continue   # 缺端点/反向：无法排序，不进链（覆盖层已披露）
            weight = int(sp["end"]) - int(sp["start"])
            if weight <= 0:
                continue   # 零长不阻塞也不提供先后信息
            nodes.append((int(sp["end"]), int(sp["start"]), str(sp.get("id")), weight,
                          sp.get("id")))
        if not nodes:
            continue
        nodes.sort()
        ends = [n[0] for n in nodes]
        dp = [0] * len(nodes)
        pred = [-1] * len(nodes)
        pm_w = [0] * len(nodes)   # pm_w[m]＝max(dp[0..m])：end 序前缀恰是「可作前驱的全体」
        pm_i = [-1] * len(nodes)
        for i, nd in enumerate(nodes):
            k = bisect_right(ends, nd[1]) - 1
            if k > i - 1:
                k = i - 1   # 零长并列的自环/未算前缀防御：只认已算完的前缀
            if k >= 0:
                dp[i] = nd[3] + pm_w[k]
                pred[i] = pm_i[k]
            else:
                dp[i] = nd[3]
            if i and pm_w[i - 1] > dp[i]:
                pm_w[i], pm_i[i] = pm_w[i - 1], pm_i[i - 1]
            else:
                pm_w[i], pm_i[i] = dp[i], i
        bi = 0
        for i in range(1, len(nodes)):
            if dp[i] > dp[bi] or (dp[i] == dp[bi] and nodes[i][2] < nodes[bi][2]):
                bi = i
        if best_weight is None or dp[bi] > best_weight:
            path_ids = []
            j = bi
            while j >= 0:
                path_ids.append(nodes[j][4])
                j = pred[j]
            path_ids.reverse()
            best_weight = dp[bi]
            best_path = path_ids
    return {"status": "proven", "reason": None, "nodes": best_path, "edges": edges_out,
            "slow_branch_turn_id": None, "blocking_ms": best_weight}


def _perf_trace_groups(placed):
    """trace 页的跨度 → _perf_trace_path 的入参（轮组与证据边）。子代理按其首请求时刻
    落进唯一包含它的轮（sessions.parent_id 链给出父子、时间给出归组，冻结 §3-2 的
    spawn 证据）；落不进任何轮的子代理不造归组边。join 边按 _perf_trace_path.derive_join
    的同一规则现推（两处定义须一致，测试钉住）：end 最晚的子会话＋全部派出后第一个开始
    且严格晚于它结束的叶子才可证——不可证就不给边，由 _perf_trace_path 降级。"""
    turn_spans = [sp for sp in placed if sp["kind"] == "turn"]
    turns_out = [{"turn_id": tsp["turn_id"], "start": tsp["start"], "end": tsp["end"],
                  "leaves": [], "agents": []} for tsp in turn_spans]
    by_tid = {g["turn_id"]: g for g in turns_out}
    for sp in placed:
        # parent_id 是跨度 id「turn:<轮 id>」，归组键是裸 turn_id：剥前缀后查表
        pid = sp.get("parent_id")
        if sp["leaf"] and pid and pid[len("turn:"):] in by_tid:
            by_tid[pid[len("turn:"):]]["leaves"].append(
                {"id": sp["id"], "start": sp["start"], "end": sp["end"]})
    links = []
    for sp in placed:
        if sp["kind"] != "agent" or sp.get("start") is None:
            continue   # 没有行的子会话：无证据时刻，不归组不造边（partial 已披露）
        home = None
        for tsp in turn_spans:
            # 轮不重叠；防御性取包含它的起更晚者（多轮相接时归属后者）
            if tsp["start"] <= sp["start"] <= tsp["end"] and (
                    home is None or tsp["start"] >= home["start"]):
                home = tsp
        if home is None:
            continue
        by_tid[home["turn_id"]]["agents"].append(
            {"id": sp["id"], "start": sp["start"], "end": sp["end"]})
        links.append({"type": "spawn", "from": "turn:%s" % home["turn_id"], "to": sp["id"]})
    for g in turns_out:
        if not g["agents"]:
            continue
        wave_last = max(a["start"] for a in g["agents"])
        cont = None
        for leaf in sorted((l for l in g["leaves"] if l["end"] is not None),
                           key=lambda l: (l["start"], str(l["id"]))):
            if leaf["start"] > wave_last:
                cont = leaf
                break
        if cont is None:
            continue
        max_end = max(a["end"] for a in g["agents"])
        latest = [a for a in g["agents"] if a["end"] == max_end]
        if len(latest) != 1 or cont["start"] <= max_end:
            continue   # 证据不足：不给 join 边，_perf_trace_path 统一降级
        links.append({"type": "join", "from": latest[0]["id"], "to": cont["id"]})
    return turns_out, links


def _perf_op_trace(context, session, tables, mu_cols, opts, as_of):
    """trace（P2 冻结 §2.4）：会话根的跨度列表——每条请求出 waiting／generation 两个叶子
    跨度、工具墙钟（未完成 end:null 计 missing_endpoint）、有起止的轮容器（leaf:false，
    没有轮表行的不造）、子会话 agent 容器（起止＝其请求行的最早开始／最晚完成，没有行
    → 双 null 且 partial）；负值哨兵、非有限、反向、整段在窗口外 → 不进 spans，计入
    excluded_by_reason；窗口按 start 过滤，部分越界标 clipped；轮表缺 → 只出请求与工具
    跨度、partial:true。P3 增量（冻结 §2）：include_kpi（缺省 true）时 data 另带 kpi
    （互斥六桶，对窗口全量叶子计算、与分页解耦；叶子超扫描帽 → coverage=partial，绝不
    假全量）与 path（关键路径；证据不足降级为慢分支，不造边）。"""
    if opts["scope"]["kind"] not in ("session", "turn"):
        raise PerfFailure("INVALID_REQUEST", "trace requires scope kind session or turn")
    source_key = _perf_source_key(context)
    src16 = hashlib.sha256(source_key.encode("utf-8")).hexdigest()[:16]
    sid = opts["scope"]["session_id"]
    tid = opts["scope"]["turn_id"]
    after = None
    if opts["cursor"] is not None:
        payload = _perf_cursor_decode(opts["cursor"], "trace", src16, opts["scope"],
                                      opts["filter"], opts["tz_offset_min"])
        after_st, after_id = payload["after"]
        if not (after_st is None
                or (isinstance(after_st, int) and not isinstance(after_st, bool))):
            raise PerfFailure("INVALID_REQUEST", "cursor after-key is malformed", "cursor_invalid")
        after = (after_st, after_id)
        win = payload["win"]
    else:
        win, _pinned = _perf_pinned_window(opts, as_of)
    paged = dict(opts, window=win)
    since, until = win["since_ms"], win["until_ms"]
    # 请求行按「跨度与窗口相交」扫描：generation 的起点是 completed−gen（可以晚于行的
    # started_at），只按 started_at 过窗会漏掉跨窗界的行；行级窗口外的排除交给下面的
    # _perf_span_window 统一计 outside_wall。
    scan_opts = dict(paged, window={"since_ms": None, "until_ms": None})
    join, where, args, has_session = _perf_op_filter(scan_opts, "started_at", tables)
    overlap = []
    if until is not None:
        overlap.append("m.started_at < ?")
        args = list(args) + [until]
    if since is not None:
        overlap.append("(m.completed_at is null or m.completed_at > ?)")
        args = list(args) + [since]
    if overlap:
        where = where + (" and " if where else " where ") + " and ".join(overlap)
    rev = _perf_revision(session, join, where, args)
    if after is not None and (payload["rev"] != rev
                              or payload["at"] - as_of > _PERF_CURSOR_FUTURE_MS
                              or as_of - payload["at"] > _PERF_CURSOR_TTL_MS):
        raise PerfFailure("INVALID_REQUEST",
                          "cursor expired: the windowed rows changed, query the first page"
                          " again", "cursor_expired")
    con = session._con
    covers = _perf_covers(con)
    excluded = {"negative_span": 0, "non_finite": 0, "missing_endpoint": 0,
                "inverted_span": 0, "outside_wall": 0}
    partial = False
    spans = []
    candidates = 0
    root_st = root_ct = None
    containers = set()
    scan_truncated = False
    # 轮容器先扫（请求与工具的 parent 挂接依赖它）：turn_usage 里有起止的轮（表或必需列
    # 缺席 → 只出请求与工具跨度、partial）
    if "turn_usage" in tables:
        tu_cols = _perf_columns(con, "turn_usage")
        want = [c for c in ("turn_id", "status", "started_at", "completed_at") if c in tu_cols]
        if {"turn_id", "started_at", "completed_at"} <= set(want):
            targs = [sid]
            tcond = "session_id = ?"
            if tid is not None:
                tcond += " and turn_id = ?"
                targs.append(tid)
            trows = session.read("select %s from turn_usage where %s order by started_at limit ?"
                                 % (", ".join(want), tcond),
                                 tuple(targs + [_PERF_TRACE_SCAN_MAX + 1]),
                                 limit=_PERF_TRACE_SCAN_MAX + 1)
            if len(trows) > _PERF_TRACE_SCAN_MAX:
                scan_truncated = True
            for t in trows[:_PERF_TRACE_SCAN_MAX]:
                candidates += 1
                reason = _perf_span_reason(t.get("started_at"), t.get("completed_at"))
                if reason is not None:
                    excluded[reason] += 1
                    partial = True
                    continue
                containers.add(t["turn_id"])
                spans.append({"id": "turn:" + t["turn_id"], "parent_id": None, "kind": "turn",
                              "category": "turn", "leaf": False, "session_id": sid,
                              "turn_id": t["turn_id"], "status": t.get("status"),
                              "start": t["started_at"], "end": t["completed_at"],
                              "tool_class": None})
        else:
            partial = True
    else:
        partial = True
    # 请求行 → waiting/generation 叶子跨度（generation 挂 §2.1 的条目）
    child_expr = ("case when s.parent_id is not null then 1 else 0 end" if has_session else "0")
    req_rows = session.read("select %s, %s as is_child from model_usage m%s%s"
                            " order by m.started_at asc, m.id asc limit ?"
                            % (", ".join("m." + c for c in _perf_op_columns(mu_cols)),
                               child_expr, join, where),
                            tuple(list(args) + [_PERF_TRACE_SCAN_MAX + 1]),
                            limit=_PERF_TRACE_SCAN_MAX + 1)
    if len(req_rows) > _PERF_TRACE_SCAN_MAX:
        scan_truncated = True
    req_rows = req_rows[:_PERF_TRACE_SCAN_MAX]
    for row in req_rows:
        candidates += 1
        st = row.get("started_at")
        st_reason = _perf_span_reason(st, st)
        if st_reason is not None:
            excluded[st_reason] += 1
            partial = True
            continue
        ct = row.get("completed_at")
        if ct is not None:
            ct_reason = _perf_span_reason(st, ct)
            if ct_reason is not None:
                excluded[ct_reason] += 1
                partial = True
                continue
        else:
            excluded["missing_endpoint"] += 1   # 未完成的请求不成跨度链，只按缺端点披露
            partial = True
        if ct is not None:
            if root_st is None or st < root_st:
                root_st = st
            if root_ct is None or ct > root_ct:
                root_ct = ct
        parent = ("turn:" + row["turn_id"]) if (row.get("turn_id") and
                                                row["turn_id"] in containers) else None
        base = {"parent_id": parent, "kind": "request", "leaf": True,
                "session_id": row.get("session_id"), "turn_id": row.get("turn_id"),
                "status": row.get("status"), "tool_class": None}
        ft = row.get("first_token_at")
        if _perf_span_reason(st, ft) is None and ft > st:
            spans.append(dict(base, id="req:%s:waiting" % row["id"], category="waiting",
                              start=st, end=ft))
        gen = _row_gen_ms(row, covers)
        if gen is not None and ct is not None:
            item = _perf_op_item(row, _perf_request_metrics(row, covers), row.get("is_child"))
            spans.append(dict(base, id="req:%s:generation" % row["id"], category="generation",
                              start=ct - gen, end=ct, request=item))
    # 工具墙钟（未完成的行 end:null 计 missing_endpoint 但照常进 spans）
    if "tool_usage" in tables:
        tt_cols = _perf_columns(con, "tool_usage")
        want_t = [c for c in ("id", "turn_id", "tool_name", "status", "started_at",
                              "completed_at") if c in tt_cols]
        if {"id", "tool_name", "started_at", "completed_at"} <= set(want_t):
            targs = [sid]
            tcond = "session_id = ?"
            if tid is not None:
                tcond += " and turn_id = ?"
                targs.append(tid)
            tool_rows = session.read("select %s from tool_usage where %s order by started_at,"
                                     " id limit ?" % (", ".join(want_t), tcond),
                                     tuple(targs + [_PERF_TRACE_SCAN_MAX + 1]),
                                     limit=_PERF_TRACE_SCAN_MAX + 1)
            if len(tool_rows) > _PERF_TRACE_SCAN_MAX:
                scan_truncated = True
            want_classes = opts["filter"]["tool_classes"]
            for row in tool_rows[:_PERF_TRACE_SCAN_MAX]:
                cls = _perf_tool_class(row.get("tool_name") or "")
                if want_classes and cls not in want_classes:
                    continue
                candidates += 1
                st, ct = row.get("started_at"), row.get("completed_at")
                st_reason = _perf_span_reason(st, st)
                if st_reason is not None:
                    excluded[st_reason] += 1
                    partial = True
                    continue
                if ct is None:
                    excluded["missing_endpoint"] += 1   # 未完成：end:null 照常进 spans
                    partial = True
                else:
                    ct_reason = _perf_span_reason(st, ct)
                    if ct_reason is not None:
                        excluded[ct_reason] += 1
                        partial = True
                        continue
                parent = ("turn:" + row["turn_id"]) if (row.get("turn_id")
                                                        and row["turn_id"] in containers) else None
                spans.append({"id": "tool:" + row["id"], "parent_id": parent, "kind": "tool",
                              "category": "tool", "leaf": True,
                              "session_id": row.get("session_id"), "turn_id": row.get("turn_id"),
                              "status": row.get("status"), "start": st, "end": ct,
                              "clipped": False, "tool_class": cls})
        else:
            partial = True
    # 子代理容器：parent_id = 本会话 的每个子会话一个 agent 跨度（起止＝其请求行的最早
    # 开始／最晚完成；没有请求行 → 双 null、partial；子会话内部不进本页，下钻另查）
    if has_session and "parent_id" in _perf_columns(con, "session"):
        # 子会话枚举 limit 1001 探溢出（P2 已知项收口，O1）：多取一个判「超帽」，
        # 超帽置 partial——截断必须可见，不静默假全量（与 KPI 的 scan_truncated 同纪律）
        kids = [r["id"] for r in session.read(
            "select id from session where parent_id = ? order by id limit 1001", (sid,))]
        if len(kids) > 1000:
            kids = kids[:1000]
            partial = True
        aggs = {r["sid"]: r for r in session.read(
            "select m.session_id as sid, min(m.started_at) as a, max(m.completed_at) as b,"
            " count(*) as n from model_usage m join session s on s.id = m.session_id"
            " where s.parent_id = ? group by m.session_id", (sid,))}
        for kid in kids:
            candidates += 1
            agg = aggs.get(kid)
            a, b = (agg["a"], agg["b"]) if agg else (None, None)
            if agg is None or not agg["n"]:
                partial = True
            verdict, clipped = _perf_span_window(a, b, since, until)
            if verdict == "out":
                excluded["outside_wall"] += 1
                continue
            spans.append({"id": "agent:" + kid, "parent_id": None, "kind": "agent",
                          "category": "agent", "leaf": False, "session_id": sid,
                          "turn_id": None, "status": None, "start": a, "end": b,
                          "clipped": clipped, "tool_class": None, "child_session_id": kid})
    # 窗口过滤 + clipped 标注（容器与叶子同一规则；start 为 null 的不参与、排序垫底）
    placed = []
    for sp in spans:
        verdict, clipped = _perf_span_window(sp["start"], sp["end"], since, until)
        if verdict == "out":
            excluded["outside_wall"] += 1
            continue
        sp["clipped"] = clipped
        placed.append(sp)
    eligible_spans = len(placed)
    placed.sort(key=lambda s: (s["start"] is None, s["start"] or 0, s["id"]))
    # —— P3：KPI 与关键路径（冻结 §2）：对窗口全量叶子计算、与 spans 分页解耦（每页同
    # 值）；include_kpi=false 时整块跳过（data 不带 kpi/path 两键）。
    data_kpi = data_path = None
    if opts.get("include_kpi", True):
        turn_span = None
        if tid is not None:
            turn_span = next((sp for sp in placed
                              if sp["kind"] == "turn" and sp["turn_id"] == tid), None)
        # 墙钟按冻结口径：root 容器优先（turn scope 的轮容器），无容器由叶子包络兜底
        kpi_wall = (turn_span["start"], turn_span["end"]) if turn_span else None
        leaf_cat = {"generation": "gen", "waiting": "wait", "tool": "tool"}
        kpi_items = [(sp["start"], sp["end"], leaf_cat.get(sp["category"], "other"), sp["id"])
                     for sp in placed if sp["leaf"]]
        data_kpi = _perf_trace_kpi(kpi_items, wall=kpi_wall, truncated=scan_truncated)
        turns_in, links_in = _perf_trace_groups(placed)
        data_path = _perf_trace_path(turns_in, links_in)
    # 翻页：与 requests 同机制（after=(start, id)；start 为 null 的排最后）
    if after is not None:
        a0, a1 = after
        if a0 is None:
            placed = [s for s in placed if s["start"] is None and s["id"] > a1]
        else:
            placed = [s for s in placed if s["start"] is None
                      or s["start"] > a0 or (s["start"] == a0 and s["id"] > a1)]
    limit = opts["limit"]
    more = len(placed) > limit
    page = placed[:limit]
    next_cursor = None
    if more and page:
        last = page[-1]
        next_cursor = _perf_cursor_encode({
            "v": 1, "op": "trace", "src": src16,
            "key": _perf_scope_key("trace", opts["scope"], opts["filter"], win),
            "rev": rev, "after": [last["start"], last["id"]],
            "tz": opts["tz_offset_min"], "at": as_of, "win": win})
    coverage = {"eligible": eligible_spans, "total": candidates,
                "excluded_by_reason": excluded, "partial": partial,
                "truncated": bool(more or scan_truncated)}
    data = {"scope": opts["scope"], "window": {"since_ms": since, "until_ms": until},
            "revision": rev,
            "root": {"session_id": sid, "turn_id": tid, "started_at": root_st,
                     "completed_at": root_ct},
            "spans": page}
    if data_kpi is not None:
        data["kpi"] = data_kpi
        data["path"] = data_path
    return _perf_query_envelope("trace", context, session, opts, as_of, coverage, data,
                                next_cursor)


def _perf_query(op, context, body):
    """P2 查询操作入口（P2 冻结 §1/§2/§8）：WB fail-closed（只有近似响应区间，不与解码
    TPS 混排）；连接一律 default_context + open_context 严格链（无普通连接回退）；缺
    必需列 UNSUPPORTED；游标错误经 PerfFailure 带 reason 回 INVALID_REQUEST。"""
    if context.data_host_id == HOST_WORKBUDDY:
        raise PerfFailure("UNSUPPORTED",
                          "workbuddy only has approximate response intervals;"
                          " they are never mixed with decoded tps")
    opts = _perf_parse_query(body, op)
    session = _perf_query_session(context)
    try:
        as_of = int(time.time() * 1000)
        tables = _perf_tables(session)
        mu_cols = _perf_columns(session._con, "model_usage")
        missing = _PERF_OP_REQUIRED_COLS - mu_cols
        if missing:
            raise PerfFailure("UNSUPPORTED", "model_usage lacks columns required by %s: %s"
                              % (op, ", ".join(sorted(missing))))
        if op == "requests":
            return _perf_op_requests(context, session, tables, mu_cols, opts, as_of)
        if op == "history":
            return _perf_op_history(context, session, tables, mu_cols, opts, as_of)
        if op == "overview":
            return _perf_op_overview(context, session, tables, mu_cols, opts, as_of)
        if op == "trace":
            return _perf_op_trace(context, session, tables, mu_cols, opts, as_of)
        if op == "diagnostics":
            return _perf_op_diagnostics(context, session, tables, mu_cols, opts, as_of)
        return _perf_op_models(context, session, tables, mu_cols, opts, as_of)
    finally:
        session.close()


def _perf_cli(argv):
    """perf 子命令（冻结 §1）：`perf <op> [json]`，--host/--host= 可前置（与 usage-v1
    同款：自行解析并构造 default_context，不写 _HOST_OVERRIDE）。选项是单个 JSON
    位置对象（缺省 {}）；成功单行紧凑 JSON 退出 0，失败
    {"v":1,"ok":false,"op":…,"error":{code,message≤200}} 退出 2。P2 增量：新操作
    （requests/history/trace/models）的 INVALID_REQUEST 可带 reason 键（cursor_*，
    其余为 null），忙锁先在 busy_timeout 5 秒内等一轮再整体重试一次；caps/snapshot
    的输出与错误形状一个字节不变。"""
    host_id = None
    pos = []
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--host":
            if i + 1 >= len(argv):
                return _perf_fail("INVALID_REQUEST", "missing value for --host", None)
            host_id = argv[i + 1]
            i += 2
            continue
        if arg.startswith("--host="):
            host_id = arg.split("=", 1)[1]
            i += 1
            continue
        pos.append(arg)
        i += 1
    op = pos[0] if pos else None
    op_name = op if isinstance(op, str) else None
    if op not in ("caps", "snapshot", "recent") + _PERF_QUERY_OPS:
        return _perf_fail("INVALID_REQUEST", "unknown op: %s" % (op,), op_name)
    if len(pos) > 2:
        return _perf_fail("INVALID_REQUEST", "perf %s takes at most one JSON argument" % op, op)
    raw = pos[1] if len(pos) > 1 else "{}"
    query_op = op in _PERF_QUERY_OPS
    try:
        body = json.loads(raw)
    except ValueError:
        return _perf_fail("INVALID_REQUEST", "bad JSON: options must be a single JSON object",
                          op, with_reason=query_op)
    if not isinstance(body, dict):
        return _perf_fail("INVALID_REQUEST", "options must be a JSON object", op,
                          with_reason=query_op)
    session_id = None
    tz_offset_min = 0
    if not query_op:
        allowed = ("session_id", "tz_offset_min") if op in ("snapshot", "recent") else ()
        unknown = sorted(set(body) - set(allowed))
        if unknown:
            return _perf_fail("INVALID_REQUEST", "unknown option key: %s" % ", ".join(unknown), op)
        if op in ("snapshot", "recent"):
            session_id = body.get("session_id")
            if not isinstance(session_id, str) or not _PERF_SESSION_ID_RE.match(session_id):
                return _perf_fail("INVALID_REQUEST",
                                  "session_id must match ^sess_[A-Za-z0-9_-]{1,120}$", op)
            # tz_offset_min（V4.4 §10）：本地时区偏移分钟（东八 = +480），钳 ±840；缺省/非整数按 0
            tz_raw = body.get("tz_offset_min")
            if isinstance(tz_raw, int) and not isinstance(tz_raw, bool) and -840 <= tz_raw <= 840:
                tz_offset_min = tz_raw
    try:
        context = default_context(host_id)
    except ValueError as exc:
        return _perf_fail("UNSUPPORTED_HOST", str(exc), op)
    try:
        if op == "caps":
            result = _perf_caps(context)
        elif op == "snapshot":
            result = _perf_snapshot(context, session_id, tz_offset_min=tz_offset_min)
        elif op == "recent":
            result = _perf_recent(context, session_id, tz_offset_min=tz_offset_min)
        else:
            result = None
            for attempt in (1, 2):   # 忙锁整体重试一次：第一轮的 busy_timeout 5 秒等短锁，
                try:                 # 长锁第二轮仍失败才回 SOURCE_UNAVAILABLE（P2 冻结 §5）
                    result = _perf_query(op, context, body)
                    break
                except sqlite3.OperationalError as exc:
                    if attempt == 2 or "database is locked" not in str(exc):
                        raise
    except PerfFailure as exc:
        return _perf_fail(exc.code, exc.message, op, getattr(exc, "reason", None),
                          with_reason=(query_op and exc.code == "INVALID_REQUEST"))
    except FileNotFoundError as exc:
        return _perf_fail("NOT_INSTALLED", str(exc), op)
    except sqlite3.Error as exc:
        return _perf_fail("SOURCE_UNAVAILABLE", _perf_scrub_message(str(exc), context), op)
    print(json.dumps(result, separators=(",", ":"), ensure_ascii=False))
    return 0


def _wb_v1_request_rows(session_limit=20, home=None,
                        since_ms=None, until_ms=None):
    """S06 I02：WB 逐请求行——经生产 JSONL 解析器（wb_usage.transcript_paths +
    parse_transcript，providerData.rawUsage、req+step 去重）枚举最近 session_limit
    份正文，产出 usage_record_v1（_grain="wb_request"）可直接投影的行。
    返回 (rows, scanned)；scanned=实际读取的正文份数（截断可见性，S06 R1 修复）。
    scoped：since_ms/until_ms 半开窗按请求 ts 过滤（与 zcode 侧同一 query 契约）。
    wb_usage 缺席/解析失败 → ([], scanned)（调用方按 unavailable 降级，绝不冒充）。
    有界：只读最近 N 份正文；单份解析异常跳过不拖垮整批。空 req 请求以
    首见 ts 合成匿名子键（镜像解析器的 ("", ts) 去重键，R1 修复：避免同 step 碰撞）。"""
    if _wb_usage is None:
        return [], 0
    try:
        paths = _wb_usage.transcript_paths(home)[:max(1, int(session_limit))]
    except Exception:
        return [], 0
    out = []
    for path in paths:
        try:
            parsed = _wb_usage.parse_transcript(path)
        except Exception:
            continue
        sid = Path(str(path)).stem
        for rq in parsed.get("requests") or []:
            if not isinstance(rq, dict):
                continue
            ts = rq.get("ts") or 0
            if since_ms is not None and ts < since_ms:
                continue
            if until_ms is not None and ts >= until_ms:
                continue
            req = rq.get("req") or ""
            if not req:
                req = "anon-%s" % ts   # 镜像解析器 ("", ts) 去重键，保逐请求粒度
            out.append({
                "_grain": "wb_request",
                "req": req,
                "step": rq.get("step") or 0,
                "session_id": sid,
                "model_id": rq.get("model") or None,
                "prompt": rq.get("prompt"),
                "output": rq.get("output"),
                "reasoning": rq.get("reasoning"),
                "cache_read": rq.get("cache_read"),
                "cache_write": rq.get("cache_write"),
                "gen_ms": rq.get("gen_ms") or 0,
                "ts": ts,
            })
    return out, len(paths)


def _usage_v1_fail(code, message):
    print(json.dumps({"ok": False, "error": {"code": code, "message": message[:200]}},
                     separators=(",", ":"), ensure_ascii=False))
    return 2


def _usage_v1_cli(argv):
    """usage-v1 子命令（S03 C01 真实公开入口）：opt-in 严格查询，机器可读 JSON。
    自行解析参数并构造 default_context（不写 _HOST_OVERRIDE）；未知宿主/坏参数/
    源不可用 → 单行 JSON 错误 + 退出码 2（与旧 --host 未知语义同码）。"""
    host_id, query = None, {}
    want_summary = False
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--summary":
            want_summary = True
            i += 1
            continue
        if arg == "--host" or arg == "--since-ms" or arg == "--until-ms" or arg == "--limit":
            if i + 1 >= len(argv):
                return _usage_v1_fail("INVALID_REQUEST", f"missing value for {arg}")
            name, value = arg, argv[i + 1]
            i += 2
        elif arg.startswith("--host=") or arg.startswith("--since-ms=") \
                or arg.startswith("--until-ms=") or arg.startswith("--limit="):
            name, value = arg.split("=", 1)
            i += 1
        else:
            return _usage_v1_fail("INVALID_REQUEST", f"unknown argument: {arg}")
        if name == "--host":
            host_id = value
        else:
            # CLI flag 是连字符形态（--since-ms），get_usage 消费下划线键（since_ms）：
            # 显式归一，不静默丢窗（R1 审查 BLOCKER 修复）。
            try:
                query[name[2:].replace("-", "_")] = int(value)
            except ValueError:
                return _usage_v1_fail("INVALID_REQUEST",
                                      f"{name} expects an integer, got {value!r}")
    try:
        context = default_context(host_id)
    except ValueError as exc:
        return _usage_v1_fail("UNSUPPORTED_HOST", str(exc))
    try:
        result = usage_v1_query(context, query)
    except FileNotFoundError as exc:
        return _usage_v1_fail("NOT_INSTALLED", str(exc))
    except sqlite3.Error as exc:
        return _usage_v1_fail("SOURCE_UNAVAILABLE", str(exc))
    except ValueError as exc:
        return _usage_v1_fail("INVALID_REQUEST", str(exc))
    if want_summary:
        # U07 生产消费：真实 CLI 链尾部消费 v1 记录与公共聚合（specs §3.3）
        result["summary"] = usage_stats_summary(result["records"])
    print(json.dumps(result, separators=(",", ":"), ensure_ascii=False))
    return 0


def _ts(ms):
    return datetime.fromtimestamp(ms / 1000) if ms else None


def _day_start(d=None):
    d = d or datetime.now()
    return d.replace(hour=0, minute=0, second=0, microsecond=0)


def _epoch_ms(dt):
    return int(dt.timestamp() * 1000)


def _speed_day_bounds(start_date, n_days):
    """速度日历的本地自然日边界表：[start_date 00:00 … start_date+n_days 00:00] 共
    n_days+1 个 epoch ms，升序。逐行 `datetime.fromtimestamp(ct/1000).date()` 的等价
    替换：按 ct 二分定位日序号（bisect_right(bounds, ct) - 1），省掉每行一次本地时区
    datetime 构造。边界必须经本地日历推导（_epoch_ms＝本地墙钟反向），禁止固定
    86400000 整除推日——DST/月末/跨年 correctness 由标准库保证（_speed_days 同一口径）。"""
    day = datetime(start_date.year, start_date.month, start_date.day)
    bounds = []
    for _ in range(n_days + 1):
        bounds.append(_epoch_ms(day))
        day += timedelta(days=1)
    return bounds


def _load_lang():
    """CLI/MCP 输出语言：config.json 的 "lang"（zh/en，缺省 zh）——与安装器/监控窗口同源。
    查找顺序：脚本目录（--dev/仓库直跑）→ 标准数据目录（标准安装的 config 不在脚本目录）。"""
    for base in (CONFIG_PATH,
                 Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "config.json"):
        try:
            lang = json.loads(base.read_text(encoding="utf-8")).get("lang")
            if lang in ("zh", "en"):
                return lang
        except (OSError, ValueError):
            pass
    return "zh"


_LANG = _load_lang()


def L(zh, en):
    """双语输出（与 install.py / overlay.js 的 L 同款约定）。"""
    return en if _LANG == "en" else zh


def fmt(n):
    n = n or 0
    if n >= 1_000_000_000:
        return f"{n / 1e9:.2f}B"
    if n >= 1_000_000:
        return f"{n / 1e6:.2f}M"
    if n >= 1_000:
        return f"{n / 1e3:.1f}K"
    return str(n)


SESSION_TIMEOUT_MS = 30 * 60 * 1000  # 最近30分钟有请求视为活跃会话
# _TPS_MIN_GEN_MS / _TPS_MAX_GEN_MS 已从 usage_stats 导入（远端单文件直跑带内联兜底）
_TPS_LOOKBACK = 20             # first_token_at 缺失时向前找有效请求的扫描条数上限
_SPEED_SEGS_MAX = 10           # 速度柱状图分段上限（v240 用户规格：17→10）
# v253 速度 Tooltip 范围/时间/维度筛选：一次有界扫描出统一轮表（真实库），渲染端据此
# 推导全部 20 种组合，快照帧不随 hover 反复查询。上限是性能护栏，不是伪造补位数据。
_SPEED_HISTORY_MAX_TURNS = 6000   # 扫描窗口数与输出轮数上限（防超大库把 JSON 帧撑大）
_SPEED_HISTORY_TTL_MS = 2000      # 2s 短缓存（常驻泵 1.5s 拉一次，同帧同库免重扫）
# v257：全库扫描偶发失败（完成轮瞬间的 WAL 写窗口/连接重建）时回退最近一次成功轮表的
# 陈旧上限。轮表是历史统计，分钟级陈旧远好于整帧缺字段让 Tooltip 闪回旧版；下一帧成功即刷新。
_SPEED_HISTORY_STALE_MS = 10 * 60 * 1000
_SPEED_CACHE = {}                 # 独立缓存：不与 _cached_agg 的 scan/today 共用上限 8 的 _AGG_CACHE
_SPEED_WM = {}                    # 轮表缓存的 model_usage 水位（TTL 过期后水位未变续用，见 _WM_MAX_AGE_MS）
_SPEED_META = {}                  # 标题/项目归属变化与 model_usage 水位分开校验
# v384：全历史按本地自然日聚合，解决 6000 轮截断。
_SPEED_DAYS_MAX_DAYS = 550        # 覆盖窗口：截至今天（含）往前 N 个本地日；truncated 时渲染端明示
_SPEED_DAYS_MAX_MODELS = 8        # 日桶 msl 每模型条目上限（超出 capFlag=1，日级总量仍精确）
_SPEED_DAYS_TK_DAYS = 90          # v457：日桶 tk 每模型 token 只带最近 N 个本地日（spec §8 帧体积预算）
_DAYS_CACHE = {}                  # speed_days 缓存：与轮表 _SPEED_CACHE 同款独立缓存（不挤 _AGG_CACHE）
_DAYS_WM = {}                     # speed_days 缓存的 model_usage 水位（同款续用语义）


_AGG_TTL_MS = 2000   # 聚合短缓存：今日合计/会话池是慢变量，2s 陈旧无感；泵 1.5s 拉一次省约一半全表聚合
_AGG_CACHE = {}

# 卡顿治理：model_usage 水位延长聚合缓存。
# 宿主请求完成才一次性 INSERT、运行中无行（实测零 running 行），流式生成期间 model_usage 恒定不变，
# 但纯 TTL(2s) 仍每 ~3s 全量重算项目累计/速度轮表/今日合计（大库未命中帧 0.7~1.1s，占 25~45% 单核）。
# 现在 TTL 过期后若水位 (库身份, max(rowid)) 未变且距上次计算 <_WM_MAX_AGE_MS，继续复用；一旦有新请求
# 完成水位即变、TTL 一过立即重算（TTL 内行为不变）。水位未覆盖的变化（会话改名、尾行被删后 rowid 复用等）
# 由 _WM_MAX_AGE_MS 兜底。max(rowid) 是 B 树末端查找（微秒级），不做额外记忆——精确优先。
# 内存库/桩连接取不到水位 → 退回纯 TTL。
_WM_MAX_AGE_MS = 20 * 1000
_AGG_WM = {}


def _usage_watermark(con):
    """(库身份, max(rowid))；取不到（内存库/列漂移/桩连接）返回 None。"""
    scope = _FRAME_CONTEXT.get()
    cache_key = ("watermark", "max")
    if scope is not None and scope[0] is con and cache_key in scope[3]:
        return scope[3][cache_key]
    try:
        dbkey = _db_cache_key(con)
        if dbkey is None:
            result = None
        else:
            result = (dbkey, con.execute("select max(rowid) from model_usage").fetchone()[0])
    except Exception:
        result = None
    if scope is not None and scope[0] is con:
        scope[3][cache_key] = result
    return result


def _wm_alive(wm_store, key, hit, con, now):
    """TTL 已过期后的二次判定：水位未变且未超 _WM_MAX_AGE_MS 则缓存仍可复用。"""
    if con is None or now - hit[0] >= _WM_MAX_AGE_MS:
        return False
    old = wm_store.get(key)
    return old is not None and _usage_watermark(con) == old


class _WmFn:
    """携带连接的计算闭包：让 _cached_agg 保持 (key, fn) 二参签名（既有测试以二参 lambda 替身该函数），
    同时把水位校验所需的连接带进来。未包装的 fn（无连接）退回纯 TTL。"""
    __slots__ = ("fn", "wm_con")

    def __init__(self, fn, con):
        self.fn = fn
        self.wm_con = con

    def __call__(self):
        return self.fn()


def _cached_agg(key, fn):
    con = getattr(fn, "wm_con", None)
    now = int(time.time() * 1000)
    hit = _AGG_CACHE.get(key)
    if hit:
        if now - hit[0] < _AGG_TTL_MS:
            return hit[1]
        if _wm_alive(_AGG_WM, key, hit, con, now):
            return hit[1]
    wm = _usage_watermark(con) if con is not None else None   # 必须先于 fn()：期间新写入只会让存下的水位偏旧→下次重算（安全方向）
    val = fn()
    if len(_AGG_CACHE) > 8:
        _AGG_CACHE.clear()   # 键固定只有几个，正常到不了；保险防膨胀
        _AGG_WM.clear()
    _AGG_CACHE[key] = (now, val)
    if wm is None:
        _AGG_WM.pop(key, None)
    else:
        _AGG_WM[key] = wm
    return val


_PROJ_CACHE = {}
_PROJ_WM = {}
_PROJ_REV = {}
_FRAME_UNSET = object()
_FRAME_CONTEXT = contextvars.ContextVar("zusage_snapshot_frame", default=None)


def _db_cache_key(con):
    """v177：项目累计缓存的库身份键——文件库取 (path, dev, ino)，同路径换文件（删除重建/
    被替换）键随 stat 变化；内存库（:memory:，测试夹具）返回 None 不做跨调用缓存。
    sqlite3.Connection 不支持弱引用，连接级缓存不可行；按文件身份跨连接共享是安全的
    （同一文件即同一数据库，TTL 2s 约束陈旧度）。"""
    scope = _FRAME_CONTEXT.get()
    if scope is not None and scope[0] is con and scope[1] is not _FRAME_UNSET:
        return scope[1]
    try:
        for row in con.execute("pragma database_list").fetchall():
            if row[1] == "main":
                path = row[2]
                break
        else:
            return None
    except (sqlite3.Error, AttributeError, TypeError):
        # 桩连接（测试替身游标无 fetchall / Mock 返回非序列）：契约本就是「取不到库身份→None→
        # 调用方退回不缓存」。_usage_watermark 同款宽捕获；这里补上以免新增调用点击穿整帧快照。
        return None
    if not path:
        return None
    try:
        st = os.stat(path)
    except OSError:
        return None
    key = (path, st.st_dev, st.st_ino)
    if scope is not None and scope[0] is con:
        scope[1] = key
    return key


def _cached_project(dbkey, key, fn, con=None):
    """v177：_project_usage 专用缓存，键挂库文件身份 + (project_id, 目录键)——v502 起键不再带 with_models 位
    （轻量行与详细行共用一次基础聚合，轻量行在出口剥掉 models）——常驻泵
    跨请求复用连接时吃到 2s TTL 的跨帧免重扫（实测无缓存大库单项目聚合 ~40ms，池内多行
    一帧可达数百 ms）。独立于 _AGG_CACHE：项目键随使用增长，混进共享缓存会把它顶过上限
    触发整体 clear、连带丢掉 scan/today 热条目。"""
    now = int(time.time() * 1000)
    full = (dbkey, key)
    hit = _PROJ_CACHE.get(full)
    st = _incr_get(con) if con is not None else None
    rev = _project_rev_token(st, con, key) if st is not None else None
    if hit is not None:
        if rev is None and now - hit[0] < _AGG_TTL_MS:
            return hit[1]
        if rev is not None and _PROJ_REV.get(full) == rev and now - hit[0] < _WM_MAX_AGE_MS:
            return hit[1]
        if rev is None and _wm_alive(_PROJ_WM, full, hit, con, now):
            return hit[1]
    wm = _usage_watermark(con) if con is not None else None
    val = fn()
    if rev is not None:
        after_st = _incr_get(con, force_sync=True)
        after_rev = _project_rev_token(after_st, con, key, fresh=True)
        if key != _ALLPROJ_CACHE_KEY:
            all_full = (dbkey, _ALLPROJ_CACHE_KEY)
            if all_full in _PROJ_CACHE:
                all_rev = _project_rev_token(after_st, con, _ALLPROJ_CACHE_KEY, fresh=True)
                if _PROJ_REV.get(all_full) != all_rev:
                    _PROJ_CACHE.pop(all_full, None)
                    _PROJ_WM.pop(all_full, None)
                    _PROJ_REV.pop(all_full, None)
            for cached_key, cached_rev in list(_PROJ_REV.items()):
                if (cached_key[0] == dbkey and cached_key[1][0] == key[0]
                        and cached_key != full
                        and (len(cached_rev) != 3 or cached_rev[2] != after_rev[2])):
                    _PROJ_CACHE.pop(cached_key, None)
                    _PROJ_WM.pop(cached_key, None)
                    _PROJ_REV.pop(cached_key, None)
        if after_rev != rev:
            rev = None
            wm = None
    if len(_PROJ_CACHE) > 64:
        _PROJ_CACHE.clear()   # 保险防膨胀：清空只损失缓存，不损正确性
        _PROJ_WM.clear()
        _PROJ_REV.clear()
    _PROJ_CACHE[full] = (now, val)
    if wm is None:
        _PROJ_WM.pop(full, None)
    else:
        _PROJ_WM[full] = wm
    if rev is None:
        _PROJ_REV.pop(full, None)
    else:
        _PROJ_REV[full] = rev
    return val


# ---------- 推送指纹（specs/perf-lag-reduction.md 规则 27） ----------
# speed_history（~160KB）与 all_projects（~6KB）是桌面快照帧里最大的两个可选字段，常驻进程
# 命中 _SPEED_CACHE / _PROJ_CACHE 时逐帧把同一对象原样重发。这里给值对象配一个不透明 rev：
# 同一常驻进程内「值被重算才变、命中缓存不变」——缓存命中返回同一对象 → 同一 rev；真算产出
# 新对象 → 新 rev；查询失败回退 _speed_history_stale 的旧对象 → 旧 rev。rev 绑定对象身份并持
# 强引用（每字段至多 _REV_MEM_MAX 条，超出丢最旧的，只影响「能否省一次全量」不影响正确性）。
# 进程启动随机量（pid + 首次使用时刻 + 随机字节）+ 进程内单调计数：常驻进程重启、一次性 json
# 与远端子进程之间绝不重复，新进程首帧必为全量。只进桌面快照帧（serve 与桌面 json），
# CLI 报表 / MCP / 远端子查询 / 手机中继 lean 请求的 stdout 契约不带。不落盘。
_REV_MEM_MAX = 4
_REV_NONCE = None
_REV_SEQ = 0
_REV_MEM = {}          # 字段名 → [(val, rev), ...]（新者在前）


def _rev_remember(field, val, rev):
    lst = _REV_MEM.setdefault(field, [])
    lst.insert(0, (val, rev))
    del lst[_REV_MEM_MAX:]


def _rev_new(field, val):
    """为 val 分配一个新 rev 并登记（真算路径调用；返回 rev）。"""
    global _REV_NONCE, _REV_SEQ
    if _REV_NONCE is None:   # 首次使用时取进程启动随机量（不新增顶层 import：os/time 已在）
        try:
            rand = os.urandom(4).hex()
        except Exception:
            rand = "%x" % id(_REV_MEM)
        _REV_NONCE = "%x.%x.%s" % (os.getpid() & 0xFFFFFFFF, int(time.time() * 1000) & 0xFFFFFFFFFFFF, rand)
    _REV_SEQ += 1
    rev = "%s.%x" % (_REV_NONCE, _REV_SEQ)
    if val is not None:
        _rev_remember(field, val, rev)
    return rev


def _rev_of(field, val):
    """val 当前的 rev：已登记的同一对象返回原 rev，未见过的对象（如被逐出登记表的旧缓存值）
    现分配一个——分配只会让主进程多送一次全量，绝不会把新值说成旧值。"""
    if val is None:
        return None
    for seen, rev in _REV_MEM.get(field, ()):
        if seen is val:
            return rev
    return _rev_new(field, val)


def _with_rev(field, val, since_rev=None):
    """{field: val[, field_rev: rev}]；val 为 None（降级省略）时返回空映射，省略语义不变。
    since_rev（snapshot-revision-delta.md（git 历史），仅 serve 常驻链传入）：与当前 rev 相等时只返回
    {field_rev: rev} 省略块体，主进程用上一帧缓存回填后再推送。判定成本=取值本身（块是
    缓存对象，命中即查表）：rev 未变必然走的是缓存命中路径，不存在「为算修订先整块重算」。
    since_rev=None（CLI/一次性 json/远端/旧请求）行为与旧实现逐字节一致。"""
    if val is None:
        return {}
    rev = _rev_of(field, val)
    if rev is None:
        return {field: val}
    if since_rev is not None and rev == since_rev:
        return {field + "_rev": rev}
    return {field: val, field + "_rev": rev}


_SESS_CACHE = {}
_SESS_WM = {}
_SESS_REV = {}


# ---------- 进程内增量聚合引擎 ----------
# 针对 GB 级大库无 completed_at 索引导致水位变化后 7 项全表扫描冷帧 ~1s 的问题：
# 常驻进程按 dbkey 维护增量累加器，仅拉取 model_usage WHERE rowid > last_rowid 的新行。
# 发生 DELETE / 重建 / 跨日 / covers 变化 / 超期时自动全量重建；内存库或桩连接自动退回原全量路径。
_INCR_STATES = {}
_INCR_REBUILD_MS = 5 * 60 * 1000
_INCR_MAX_STATES = 4
_INCR_MAX_SESS_REVS = 4096
_INCR_EPOCH = 0
_INCR_DELTA_COLS = (
    "rowid, id, session_id, turn_id, model_id, provider_id, status, query_source, "
    "input_tokens, output_tokens, reasoning_tokens, cache_read_input_tokens, "
    "cache_creation_input_tokens, computed_total_tokens, tool_call_count, retry_count, "
    "duration_ms, time_to_first_token_ms, started_at, first_token_at, completed_at"
)
_INCR_DELTA_COLS_EXC = _INCR_DELTA_COLS + ", context_exceeded"

_LAST_ROW_COLS = (
    "duration_ms", "time_to_first_token_ms", "completed_at", "turn_id", "model_id",
    "output_tokens", "first_token_at", "started_at", "reasoning_tokens", "provider_id",
)
_LAST_ROW_IDX = {name: i for i, name in enumerate(_LAST_ROW_COLS)}


class _LastRow:
    """轻量只读行视图：与 sqlite3.Row 兼容（同时支持下标与列名读取）。"""
    __slots__ = ("_v",)

    def __init__(self, values):
        self._v = values

    def __getitem__(self, key):
        if isinstance(key, int):
            return self._v[key]
        return self._v[_LAST_ROW_IDX[key]]


def _cover_rules_from_agg(agg_map):
    """由按 (provider_id, model_id) 累加的充分统计量推导三态 covers 规则，
    口径与 usage_stats.query_first_token_cover_rules 逐行一致。"""
    rules_cls = _FirstTokenCoverRules or _FallbackCoverRules
    by_model = {}
    verdicts = {}
    prov_agg = {}
    for (pid, mid), stats in agg_map.items():
        n, sx, sy, sxy, sxx = stats
        agg = prov_agg.get(pid)
        if agg is None:
            prov_agg[pid] = [n, sx, sy, sxy, sxx]
        else:
            agg[0] += n
            agg[1] += sx
            agg[2] += sy
            agg[3] += sxy
            agg[4] += sxx
        denom = n * sxx - sx * sx
        if mid is not None and mid != "" and n >= 5 and denom > 0:
            v = ((n * sxy - sx * sy) / denom) < 2.0
            by_model[(pid, mid)] = v
            verdicts.setdefault(pid, set()).add(v)
    hetero = frozenset(pid for pid, vs in verdicts.items() if True in vs and False in vs)
    by_prov = set()
    for pid, agg in prov_agg.items():
        if pid in hetero:
            continue
        pn, psx, psy, psxy, psxx = agg
        pdenom = pn * psxx - psx * psx
        if pn >= 5 and pdenom > 0 and ((pn * psxy - psx * psy) / pdenom) < 2.0:
            by_prov.add(pid)
    return rules_cls(by_model, by_prov, hetero)


def _new_sh_turn(sid, ct=0):
    return {
        "s": sid, "t": ct or 0, "b": None,
        "valid_out": 0, "valid_ms": 0, "tin": 0, "tout": 0, "n": 0,
        "models": {}, "cost_groups": {}, "_c": None,
        "bm_out": -1.0, "bm": "",
    }


def _db_change_stamp(con):
    """库变化戳 (pragma data_version, 本连接累计写行数)；取不到返回 None。
    同一连接上先后两次取到的戳完全相同 ⇔ 这段时间没有任何别的连接提交过、本连接也没写过
    （data_version 只随「别的连接的提交」变化——同连接的提交不变，所以并上 total_changes），
    即库内容逐字节未变。不同连接的 data_version 不可比（两个新连接的值可以恰好相等），
    调用方必须连同连接对象一起比对。桩/代理连接取不到或抛任何异常一律返回 None，调用方按未知处理。
    前提：调用方连接只读（生产走 _open_ro 的 mode=ro，退路连接全程只 SELECT）。同一连接自己执行 DDL
    不改变戳；同一连接被 sqlite3 backup() 覆盖时戳不变而探针会变——两者在生产路径上都不可达，不在覆盖范围。"""
    try:
        changes = con.total_changes     # 先读属性：桩/代理连接没有它就不必再多一次 SQL 往返
        if not isinstance(changes, int) or isinstance(changes, bool):
            return None
        dv = con.execute("pragma data_version").fetchone()[0]
    except Exception:   # 桩/代理连接什么都可能抛（含属性转发递归）：一律按「取不到」处理
        return None
    if not isinstance(dv, int) or isinstance(dv, bool):
        return None
    return dv, changes


def _sql_group_key(item):
    """(model_id, provider_id) 分组键的排序：与分区 SQL 的 GROUP BY 输出序一致——NULL 在最前
    （SQLite 升序里 NULL 小于任何值），其余按文本二进制序（SQLite BINARY 排序与 Python 码点序同序）。"""
    m, p = item[0]
    return (m is not None, m or "", p is not None, p or "")


def _new_today_part():
    """今日分区桶（主、子各一）。下标 0–6、9–15 与 _scope_agent_usage_scope 今日分区的 16 个 SQL 标量
    逐位同序：[请求数, in, out, reas, cr, cw, tot, turn-id 集合, 会话集合, 最早 started_at,
    最晚 completed_at, Σduration, Σ(duration>0 的 duration), (duration>0 的行数),
    Σ(ttft>0 的 ttft), (ttft>0 的行数)]；槽 7、8 是集合，发布时取 len（= count(distinct …)）。"""
    return [0, 0, 0, 0, 0, 0, 0, set(), set(), None, None, 0, 0, 0, 0, 0]


def _today_part_add(part, groups, r, inp, outp, reas, cr, cw, tot, dur, ttft):
    """把一条今日 completed 行累进分区桶，并累加它的 (原始模型名, 供应商) 分组
    （行形 [count, Σtotal, Σin, Σout, Σcache_read, Σcache_creation]，与 _models_cost_from_rows
    的输入分组同形）。口径与分区 SQL 一致：duration>0 / ttft>0 才进各自分子分母，turn_id 为
    NULL 的不进 turn 集合，started_at 为 NULL 的不参与取最早。"""
    part[0] += 1
    part[1] += inp
    part[2] += outp
    part[3] += reas
    part[4] += cr
    part[5] += cw
    part[6] += tot
    part[11] += dur
    if dur > 0:
        part[12] += dur
        part[13] += 1
    if ttft > 0:
        part[14] += ttft
        part[15] += 1
    st = r[18]
    if st is not None and (part[9] is None or st < part[9]):
        part[9] = st
    ct = r[20]
    if part[10] is None or ct > part[10]:
        part[10] = ct
    if r[3] is not None:
        part[7].add(r[3])
    if r[2] is not None:          # count(distinct session_id) 不数 NULL（宿主 schema 该列 NOT NULL，此处只为逐项等价）
        part[8].add(r[2])
    key = (r[4], r[5])          # 原值入键：SQL 的 GROUP BY 把 NULL 与 '' 算两个组，这里不能并
    acc = groups.get(key)
    if acc is None:
        acc = groups[key] = [0, 0, 0, 0, 0, 0]
    acc[0] += 1
    acc[1] += tot
    acc[2] += inp
    acc[3] += outp
    acc[4] += cr
    acc[5] += cw


class _IncrState:
    __slots__ = (
        "dbkey", "built_at", "last_rowid", "last_rowid_id", "row_count",
        "today_start_ms", "today_end_ms", "today_date", "covers", "ready",
        "has_ctx_exc", "covers_agg", "covers_agg_valid",
        "scan_map", "provfbk",
        "today_agg", "today_rate_out", "today_rate_ms", "today_per_model",
        "today_models", "today_mnames",
        "ap_sess_agg", "ap_sess_groups", "ap_sess_raw_groups", "ap_sess_mnames",
        "ap_rate_out", "ap_rate_ms", "ap_per_model",
        "ap_sess_rate", "ap_sess_main",
        "ap_sess_sub_agg", "ap_sess_sub_groups",   # 3.2（Issue #862 扩展）子代理子桶
        "ap_sess_last_input", "ap_sess_last_main", "ap_compact_sids", "sess_time_exc",
        "sh_turns", "sh_truncated", "sh_all_turn_keys",
        "sd_days", "sd_truncated", "sd_start_ms", "sd_start_date", "sd_today_date",
        "sd_bounds", "epoch", "sync_seq", "sess_rev", "sess_rev_complete",
        "unknown_membership",
        "probe_dv", "probe_con", "probe_changes",   # 上次探针时的库变化戳（见 _db_change_stamp）
        "today_sub", "today_sub_raw", "today_main", "today_main_raw",   # 今日主/子分区桶（见 _new_today_part）
        # 周期重建跳过的凭据：建态探针前、全表扫描前的库变化戳，以及本状态是否应用过增量行
        "create_dv", "create_changes", "scan_dv", "scan_changes", "scan_con", "delta_applied",
    )

    def __init__(self, dbkey, now_ms, last_rowid, last_rowid_id, row_count,
                 today_start_ms, today_end_ms, today_date, covers, has_ctx_exc=False):
        global _INCR_EPOCH
        _INCR_EPOCH += 1
        self.epoch = _INCR_EPOCH
        self.sync_seq = 0
        self.sess_rev = {}
        self.sess_rev_complete = True
        self.unknown_membership = False
        if row_count:
            self.sess_rev_complete = False
            self.unknown_membership = True
        self.dbkey = dbkey
        self.built_at = now_ms
        self.last_rowid = last_rowid
        self.last_rowid_id = last_rowid_id
        self.row_count = row_count
        self.today_start_ms = today_start_ms
        self.today_end_ms = today_end_ms
        self.today_date = today_date
        self.covers = covers
        self.has_ctx_exc = has_ctx_exc
        self.covers_agg = None
        self.covers_agg_valid = False
        self.ready = set()
        self.scan_map = None
        self.provfbk = (-1, -1, "")
        self.today_agg = None
        self.today_rate_out = 0
        self.today_rate_ms = 0
        self.today_per_model = None
        self.today_models = None
        self.today_mnames = None
        self.ap_sess_agg = None
        self.ap_sess_groups = None
        self.ap_sess_raw_groups = None
        self.ap_sess_mnames = None
        self.ap_rate_out = 0
        self.ap_rate_ms = 0
        self.ap_per_model = None
        self.ap_sess_rate = None
        self.ap_sess_main = None
        # 3.2 子代理子桶：懒态置 None（delta 应用遇子行→AttributeError→弃态重建，
        # 与旧桶懒态语义一致；统一冷建后在 _ensure_unified 尾部赋真实桶）
        self.ap_sess_sub_agg = None
        self.ap_sess_sub_groups = None
        self.ap_sess_last_input = None
        self.ap_sess_last_main = None
        self.ap_compact_sids = None
        self.sess_time_exc = None
        self.sh_turns = None
        self.sh_truncated = False
        self.sh_all_turn_keys = None
        self.sd_days = None
        self.sd_truncated = 0
        self.sd_start_ms = 0
        self.sd_start_date = None
        self.sd_today_date = None
        self.sd_bounds = None
        self.probe_dv = None
        self.probe_con = None
        self.probe_changes = None
        # 今日主/子分区桶：懒态置 None，由 today 块的两种建法（_ensure_today / _ensure_unified）赋真值；
        # 读取方（get_today_scope）见到 None 就回退原分区 SQL。
        self.today_sub = None
        self.today_sub_raw = None
        self.today_main = None
        self.today_main_raw = None
        self.create_dv = None
        self.create_changes = None
        self.scan_dv = None
        self.scan_changes = None
        self.scan_con = None
        self.delta_applied = False

    def _untouched_since_full_scan(self, con, stamp):
        """自本状态建态探针之前以来，库是否逐字节未变且本状态没应用过任何增量行。
        成立 ⇔ 现在真做一次全量重建，读到的行、探针三项、covers 都与当初一模一样，重建结果必然
        等于当前状态——那次重建是纯重复。三处变化戳（建态前、全表扫描前、此刻）缺任何一处、或
        换过连接对象，都按「不成立」处理（保守：照旧重建）。delta_applied 相对变化戳是防御性冗余
        （应用过增量 ⇒ 库变过 ⇒ 戳必变），留着是为了让「没应用过增量」这个前提在代码里显式成立。"""
        return (stamp is not None and self.create_dv is not None and self.scan_dv is not None
                and con is self.scan_con and not self.delta_applied
                and stamp[0] == self.create_dv and stamp[1] == self.create_changes
                and stamp[0] == self.scan_dv and stamp[1] == self.scan_changes)

    def _delta_cols(self):
        return _INCR_DELTA_COLS_EXC if self.has_ctx_exc else _INCR_DELTA_COLS

    def _remember_probe(self, con, stamp):
        self.probe_dv, self.probe_con, self.probe_changes = (
            (stamp[0], con, stamp[1]) if stamp is not None else (None, None, None))

    def _covers_unchanged(self, con, max_rid):
        """未变路径的 covers 复核（时间门，与库是否变化无关）：缓存新鲜且水位、规则都对得上就免查；
        否则回查 SQL，规则翻转要重建。"""
        if (self.covers_agg_valid and _COVERS_CACHE["ts"] > 0.0
                and time.monotonic() - _COVERS_CACHE["ts"] < _COVERS_TTL_S
                and _COVERS_CACHE.get("wm") == (self.dbkey, max_rid)
                and _COVERS_CACHE.get("rules") == self.covers):
            return True
        return _provider_first_token_cover_rules(con, wm=(self.dbkey, max_rid)) == self.covers

    def _probe(self, con, anchor_rowid=None):
        """一致性探针：max(rowid) / count(*) / 锚点 id 三标量子查询合并为一条语句
        （一次读快照、一次往返；单语句内共享同一快照，一致性不弱于旧的多语句序列）。
        anchor_rowid 缺省取建态锚点（max(rowid) 自身）；sync 路径传 last_rowid——旧实现
        先在 max(rowid) 处查锚点又在 sync 里重查 last_rowid 锚点，两次往返白花。删除检测
        依赖 count(*)（覆盖索引全扫，必要成本保留）。"""
        if anchor_rowid is None:
            row = con.execute(
                """select (select max(rowid) from model_usage),
                          (select count(*) from model_usage),
                          (select id from model_usage
                             where rowid = (select max(rowid) from model_usage))""").fetchone()
        else:
            row = con.execute(
                """select (select max(rowid) from model_usage),
                          (select count(*) from model_usage),
                          (select id from model_usage where rowid = ?)""",
                (anchor_rowid,)).fetchone()
        max_rid = (row[0] or 0) if row else 0
        cnt = (row[1] or 0) if row else 0
        rid_id = row[2] if row else None
        return max_rid, cnt, rid_id

    def _apply_time_exc(self, delta):
        tmap = self.sess_time_exc
        has_exc = self.has_ctx_exc
        for r in delta:
            sid = r[2]
            slot = tmap.get(sid)
            if slot is None:
                slot = tmap[sid] = [None, None, None, None]
            st = r[18]
            ct = r[20]
            if r[6] == "completed":
                if st is not None and (slot[0] is None or st < slot[0]):
                    slot[0] = st
                if ct is not None and (slot[1] is None or ct > slot[1]):
                    slot[1] = ct
            if ct is not None and (slot[2] is None or ct > slot[2]):
                slot[2] = ct
            if has_exc and len(r) > 21 and r[21] == 1:
                ts = ct if ct is not None else st
                if ts is not None and (slot[3] is None or ts > slot[3]):
                    slot[3] = ts

    def sync(self, con):
        now_ms = int(time.time() * 1000)
        day = _day_start()
        t_start = _epoch_ms(day)
        t_end = _epoch_ms(day + timedelta(days=1))
        t_date = day.date()
        stamp = _db_change_stamp(con)
        if t_date != self.today_date or t_start != self.today_start_ms:
            # 跨自然日 / 日边界（时区、夏令时）变化：今日窗口、按日速度桶都按新一天重算，照旧重建，
            # 不在下面「未触碰则跳过」之列。
            return False
        if now_ms - self.built_at >= _INCR_REBUILD_MS:
            # 周期重建兜的是「探针看不见的改动」（旧行原地改写、删一行再补一行等）。库自建态探针之前
            # 以来没有任何连接提交过、本连接没写过、本状态也没应用过增量行时，这种改动不可能发生，
            # 此刻全量重建的结果必然等于当前状态——这次重建是纯重复，续期跳过。只要有过提交或增量
            # （哪怕只是一次、哪怕改的是别的表），或者换了连接对象，就照旧重建：5 分钟的陈旧上界
            # 对所有改动类型原样保留。
            if not self._untouched_since_full_scan(con, stamp):
                return False
            self.built_at = now_ms
        if (stamp is not None and stamp[0] == self.probe_dv and stamp[1] == self.probe_changes
                and con is self.probe_con):
            # 上次探针之后库逐字节未变（别的连接没提交过、本连接没写过，见 _db_change_stamp）：
            # max(rowid)/count(*)/锚点三项必然等于上次探针的结果，状态与那次一样一致，整条探针
            # （count(*) 是随总行数线性增长的覆盖索引扫描）可以不做。covers 的 TTL 复核照旧。
            return self._covers_unchanged(con, self.last_rowid)

        max_rid, cnt, anchor_id = self._probe(con, self.last_rowid)
        if max_rid < self.last_rowid:
            return False
        if max_rid == self.last_rowid:
            if cnt != self.row_count:
                return False
            if self.last_rowid > 0 and (anchor_id is None or anchor_id != self.last_rowid_id):
                return False
            if not self._covers_unchanged(con, max_rid):
                return False
            self._remember_probe(con, stamp)
            return True

        # max_rid > self.last_rowid: 校验旧水位锚点并拉取增量行
        if self.last_rowid > 0 and (anchor_id is None or anchor_id != self.last_rowid_id):
            return False
        cursor = con.execute(
            f"select {self._delta_cols()} from model_usage where rowid > ? and rowid <= ? order by rowid asc",
            (self.last_rowid, max_rid),
        )
        try:
            delta = cursor.fetchall()
        finally:
            cursor.close()
        if self.row_count + len(delta) != cnt:
            return False

        covers_from_agg = False
        new_covers_agg = None
        if (self.covers_agg_valid and self.covers_agg is not None
                and _COVERS_CACHE["ts"] > 0.0
                and time.monotonic() - _COVERS_CACHE["ts"] < _COVERS_TTL_S
                and _COVERS_CACHE.get("wm") == (self.dbkey, self.last_rowid)
                and _COVERS_CACHE.get("rules") == self.covers):
            new_covers_agg = self.covers_agg.copy()
            touched_cov = set()
            for r in delta:
                if r[6] != "completed":
                    continue
                rt = r[10]
                ttft = r[17]
                pid = r[5]
                if rt is not None and rt > 0 and ttft is not None and ttft >= 0 and pid:
                    ckey = (pid, r[4])
                    if ckey not in touched_cov:
                        prev = new_covers_agg.get(ckey)
                        new_covers_agg[ckey] = prev.copy() if prev is not None else [0, 0, 0, 0, 0]
                        touched_cov.add(ckey)
                    acc = new_covers_agg[ckey]
                    acc[0] += 1
                    acc[1] += rt
                    acc[2] += ttft
                    acc[3] += rt * ttft
                    acc[4] += rt * rt
            covers = _cover_rules_from_agg(new_covers_agg) if touched_cov else self.covers
            if covers != self.covers:
                return False
            covers_from_agg = True
        else:
            covers = _provider_first_token_cover_rules(con, wm=(self.dbkey, max_rid))
            if covers != self.covers:
                return False

        if delta:
            # 只复制本批次会修改的嵌套节点；大历史键保持共享，异常不会污染已发布状态。
            shadow = copy.copy(self)
            for name in ("ready", "sess_rev", "scan_map", "today_per_model",
                         "today_models", "today_mnames", "ap_sess_groups", "ap_sess_raw_groups",
                         "ap_sess_rate", "ap_sess_main",
                         "ap_sess_last_input", "ap_sess_last_main", "ap_compact_sids",
                         "sess_time_exc", "ap_sess_mnames", "ap_per_model",
                         "sh_turns", "sh_all_turn_keys", "sd_days"):
                value = getattr(self, name)
                if value is not None:
                    setattr(shadow, name, value.copy())
            if new_covers_agg is not None:
                shadow.covers_agg = new_covers_agg
            elif not covers_from_agg:
                shadow.covers_agg_valid = False
            for name in ("today_per_model", "today_models", "ap_per_model"):
                value = getattr(self, name)
                if value is not None:
                    setattr(shadow, name, {key: stats.copy() for key, stats in value.items()})
            if self.today_agg is not None:
                shadow.today_agg = [value.copy() if isinstance(value, set) else value
                                    for value in self.today_agg]
            for _part, _raws in (("today_sub", "today_sub_raw"), ("today_main", "today_main_raw")):
                _value = getattr(self, _part)
                if _value is not None:
                    setattr(shadow, _part, [v.copy() if isinstance(v, set) else v for v in _value])
                _groups = getattr(self, _raws)
                if _groups is not None:
                    setattr(shadow, _raws, {key: stats.copy() for key, stats in _groups.items()})
            if self.ap_sess_agg is not None:
                shadow.ap_sess_agg = {sid: [value.copy() if isinstance(value, set) else value
                                           for value in agg]
                                      for sid, agg in self.ap_sess_agg.items()}
            if self.ap_sess_sub_agg is not None:
                # 与主分组同款：浅拷外层，只有脏会话在 dirty_sids 循环里深拷（原先每批
                # delta 全量深拷＋脏会话再拷一遍，成本随全历史子代理数增长）
                shadow.ap_sess_sub_agg = dict(self.ap_sess_sub_agg)
            if self.ap_sess_sub_groups is not None:
                shadow.ap_sess_sub_groups = {sid: dict(groups)
                                             for sid, groups in self.ap_sess_sub_groups.items()}
            dirty_sids = {r[2] for r in delta}
            for dirty_sid in dirty_sids:
                if self.sess_time_exc is not None and dirty_sid in self.sess_time_exc:
                    shadow.sess_time_exc[dirty_sid] = self.sess_time_exc[dirty_sid].copy()
                if self.ap_sess_rate is not None and dirty_sid in self.ap_sess_rate:
                    shadow.ap_sess_rate[dirty_sid] = {key: value.copy()
                                                     for key, value in self.ap_sess_rate[dirty_sid].items()}
                if self.ap_sess_main is not None and dirty_sid in self.ap_sess_main:
                    shadow.ap_sess_main[dirty_sid] = self.ap_sess_main[dirty_sid].copy()
                if self.ap_sess_groups is not None and dirty_sid in self.ap_sess_groups:
                    shadow.ap_sess_groups[dirty_sid] = {key: value.copy()
                                                       for key, value in self.ap_sess_groups[dirty_sid].items()}
                if self.ap_sess_raw_groups is not None and dirty_sid in self.ap_sess_raw_groups:
                    shadow.ap_sess_raw_groups[dirty_sid] = {key: value.copy()
                                                           for key, value in self.ap_sess_raw_groups[dirty_sid].items()}
                if self.ap_sess_mnames is not None and dirty_sid in self.ap_sess_mnames:
                    shadow.ap_sess_mnames[dirty_sid] = self.ap_sess_mnames[dirty_sid].copy()
                if self.ap_sess_sub_agg is not None and dirty_sid in self.ap_sess_sub_agg:
                    shadow.ap_sess_sub_agg[dirty_sid] = self.ap_sess_sub_agg[dirty_sid][:]   # 3.2 子桶影子克隆
                if self.ap_sess_sub_groups is not None and dirty_sid in self.ap_sess_sub_groups:
                    shadow.ap_sess_sub_groups[dirty_sid] = {key: value[:]
                                                            for key, value in self.ap_sess_sub_groups[dirty_sid].items()}
            if self.sh_turns is not None:
                for key in {(r[2], r[3]) for r in delta}:
                    value = self.sh_turns.get(key)
                    if value is not None:
                        cloned = value.copy()
                        cloned["models"] = {model: stats.copy()
                                            for model, stats in value["models"].items()}
                        cloned["cost_groups"] = {model: stats.copy()
                                                 for model, stats in value["cost_groups"].items()}
                        shadow.sh_turns[key] = cloned
            if self.sd_days is not None:
                cloned_days = set()
                for row in delta:
                    if row[20] is None:
                        continue
                    index = bisect_right(self.sd_bounds, row[20]) - 1
                    value = self.sd_days.get(index)
                    if value is not None and index not in cloned_days:
                        cloned = value.copy()
                        cloned[3] = value[3].copy()
                        cloned[4] = {model: stats[:3] + [stats[3].copy()] + stats[4:]
                                     for model, stats in value[4].items()}
                        shadow.sd_days[index] = cloned
                        cloned_days.add(index)
            if "scan" in shadow.ready:
                shadow._apply_scan(delta)
            if "provfbk" in shadow.ready:
                shadow._apply_provfbk(delta)
            if "time_exc" in shadow.ready:
                shadow._apply_time_exc(delta)
            if "today" in shadow.ready:
                shadow._apply_today(delta)
            if "all_projects" in shadow.ready:
                shadow._apply_all_projects(delta)
            if "speed_history" in shadow.ready:
                if not shadow._apply_speed_delta(con, delta, max_rid):
                    shadow.ready.discard("speed_history")
                    shadow.sh_turns = None
                    shadow.sh_truncated = False
                    shadow.sh_all_turn_keys = None
                    shadow.last_rowid = max_rid
                    shadow._ensure_speed_history(con)
            if "speed_days" in shadow.ready:
                shadow._apply_speed_days(delta)
            shadow.sync_seq += 1
            shadow.delta_applied = True
            if len(dirty_sids) > 500:
                shadow.unknown_membership = True
            elif dirty_sids:
                qm = ",".join("?" * len(dirty_sids))
                known = {r[0] for r in con.execute(
                    f"select id from session where id in ({qm})", tuple(dirty_sids))}
                if known != dirty_sids:
                    shadow.unknown_membership = True
            if len(shadow.sess_rev.keys() | dirty_sids) > _INCR_MAX_SESS_REVS:
                shadow.sess_rev_complete = False
                shadow.unknown_membership = True
            else:
                for sid in dirty_sids:
                    shadow.sess_rev[sid] = shadow.sync_seq
                shadow.sess_rev_complete = True
            shadow.last_rowid_id = delta[-1][1]
            for name in self.__slots__:
                if name not in ("last_rowid", "row_count", "epoch"):
                    setattr(self, name, getattr(shadow, name))
        self.last_rowid = max_rid
        self.row_count = cnt
        if covers_from_agg:
            _COVERS_CACHE.update(ts=time.monotonic(), set=None, rules=covers, wm=(self.dbkey, max_rid))
        if not self.sess_rev_complete and delta and len(self.sess_rev) <= _INCR_MAX_SESS_REVS:
            touched = {r[0] for r in con.execute("select distinct session_id from model_usage")}
            if len(touched) <= _INCR_MAX_SESS_REVS:
                for sid in touched:
                    self.sess_rev.setdefault(sid, 0)
                self.sess_rev_complete = True
            self.unknown_membership = False
        self._remember_probe(con, stamp)
        return True

    def _ensure_unified(self, con, need_speed_history=False, need_speed_days=False):
        """单遍流式冷建：把 scan / provfbk / time_exc / today / all_projects /
        (speed_history, speed_days) 合并为一次 model_usage 游标扫描，每行至多计算
        一次 _row_gen_ms，异常时不发布任何半成品状态。"""
        want_sh = need_speed_history and "speed_history" not in self.ready
        want_sd = need_speed_days and "speed_days" not in self.ready
        need_core = not {"scan", "provfbk", "time_exc", "today", "all_projects"}.issubset(self.ready)
        if not (need_core or want_sh or want_sd):
            return
        if not need_core:
            if want_sh:
                self._ensure_speed_history(con)
            if want_sd:
                self._ensure_speed_days(con)
            return

        covers = self.covers
        has_exc = self.has_ctx_exc
        s_ms, e_ms = self.today_start_ms, self.today_end_ms
        scan_map = {}
        provfbk_ct, provfbk_rid, provfbk_pid = -1, -1, ""
        time_exc = {}
        today_agg = [0, 0, 0, 0, 0, 0, 0, 0, 0, None, None, set(), 0, 0, 0, 0, set(), 0]
        today_turns_set = today_agg[11]
        today_sess_set = today_agg[16]
        today_rate_out = 0
        today_rate_ms = 0
        today_per_model = {}
        today_models = {}
        today_mnames = {}
        today_sub = _new_today_part()
        today_sub_raw = {}
        today_main = _new_today_part()
        today_main_raw = {}

        ap_sess_agg = {}
        ap_sess_groups = {}
        ap_sess_raw_groups = {}
        ap_sess_mnames = {}
        ap_rate_out = 0
        ap_rate_ms = 0
        ap_per_model = {}
        ap_sess_rate = {}
        ap_sess_main = {}
        ap_sess_sub_agg = {}    # 3.2（Issue #862 扩展）：逐会话子代理子桶（同扫描顺带累加）
        ap_sess_sub_groups = {}
        ap_sess_last_input = {}
        ap_sess_last_main = {}
        ap_compact_sids = set()
        covers_agg = {}

        sh_limit = _SPEED_HISTORY_MAX_TURNS
        sh_overflow = not want_sh
        sh_turns = {} if want_sh else None
        sh_all_keys = set() if want_sh else None
        sh_null_counts = {} if want_sh else None

        sd_days = {} if want_sd else None
        sd_trunc = 0
        sd_start_ms = 0
        sd_start_date = None
        sd_today_date = None
        sd_bounds = None
        n_days = _SPEED_DAYS_MAX_DAYS
        if want_sd:
            today0 = _day_start()
            start0 = today0 - timedelta(days=n_days - 1)
            sd_start_ms = _epoch_ms(start0)
            sd_start_date = start0.date()
            sd_today_date = today0.date()
            sd_bounds = _speed_day_bounds(sd_start_date, n_days)

        row_view = {
            "first_token_at": None, "completed_at": None, "started_at": None,
            "reasoning_tokens": 0, "model_id": None, "provider_id": None,
        }
        scan_stamp = _db_change_stamp(con)   # 必须在开游标之前读：扫描期间的提交只会让戳偏旧→照旧重建（安全方向）
        cur = con.execute(
            f"select {self._delta_cols()} from model_usage where rowid <= ?",
            (self.last_rowid,),
        )
        try:
            for r in cur:
                sid = r[2]
                st = r[18]
                ct = r[20]
                ct0 = ct or 0
                prev_scan = scan_map.get(sid)
                if prev_scan is None or ct0 > prev_scan:
                    scan_map[sid] = ct0

                tslot = time_exc.get(sid)
                if tslot is None:
                    tslot = time_exc[sid] = [None, None, None, None]
                if ct is not None and (tslot[2] is None or ct > tslot[2]):
                    tslot[2] = ct
                if has_exc and len(r) > 21 and r[21] == 1:
                    ets = ct if ct is not None else st
                    if ets is not None and (tslot[3] is None or ets > tslot[3]):
                        tslot[3] = ets

                if r[6] != "completed":
                    continue
                if st is not None and (tslot[0] is None or st < tslot[0]):
                    tslot[0] = st
                if ct is not None and (tslot[1] is None or ct > tslot[1]):
                    tslot[1] = ct

                tid = r[3]
                raw_m0 = r[4]
                prov0 = r[5]
                qs = r[7]
                inp = r[8] or 0
                outp = r[9] or 0
                reas = r[10] or 0
                cr = r[11] or 0
                cw = r[12] or 0
                tot = r[13] or 0
                tc = r[14] or 0
                ret = r[15] or 0
                dur = r[16] or 0
                ttft_raw = r[17]
                ttft = ttft_raw or 0

                if reas > 0 and ttft_raw is not None and ttft_raw >= 0 and prov0:
                    ckey = (prov0, raw_m0)
                    cacc = covers_agg.get(ckey)
                    if cacc is None:
                        covers_agg[ckey] = [1, reas, ttft_raw, reas * ttft_raw, reas * reas]
                    else:
                        cacc[0] += 1
                        cacc[1] += reas
                        cacc[2] += ttft_raw
                        cacc[3] += reas * ttft_raw
                        cacc[4] += reas * reas

                if qs == "compact":
                    ap_compact_sids.add(sid)

                sa = ap_sess_agg.get(sid)
                if sa is None:
                    sa = ap_sess_agg[sid] = [set(), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, None, None]
                sa[0].add(tid)
                sa[1] += 1
                sa[2] += inp
                sa[3] += outp
                sa[4] += reas
                sa[5] += cr
                sa[6] += cw
                sa[7] += tot
                sa[8] += tc
                sa[9] += ret
                sa[10] += dur
                if dur > 0:
                    sa[11] += dur
                    sa[12] += 1
                if ttft > 0:
                    sa[13] += ttft
                    sa[14] += 1
                if st is not None and (sa[15] is None or st < sa[15]):
                    sa[15] = st
                if ct is not None and (sa[16] is None or ct > sa[16]):
                    sa[16] = ct

                rid_str = r[1]
                li_key = (ct is not None, ct if ct is not None else 0,
                          rid_str is not None, rid_str if rid_str is not None else "")
                prev_li = ap_sess_last_input.get(sid)
                if prev_li is None or li_key > prev_li[0]:
                    ap_sess_last_input[sid] = (li_key, inp)

                raw_m = raw_m0 or ""
                m_key = raw_m.lower()
                prov = prov0 or ""
                mn = ap_sess_mnames.get(sid)
                if mn is None:
                    mn = ap_sess_mnames[sid] = {}
                mn[m_key] = _canon_model_name(mn.get(m_key), raw_m)
                sg = ap_sess_groups.get(sid)
                if sg is None:
                    sg = ap_sess_groups[sid] = {}
                raw_g = ap_sess_raw_groups.get(sid)
                if raw_g is None:
                    raw_g = ap_sess_raw_groups[sid] = {}
                raw_key = (raw_m, prov)
                raw_acc = raw_g.get(raw_key)
                if raw_acc is None:
                    raw_g = {k: raw_g.get(k) or [0, 0, 0, 0] for k in sorted(list(raw_g) + [raw_key])}
                    ap_sess_raw_groups[sid] = raw_g
                    raw_acc = raw_g[raw_key]
                raw_acc[0] += inp
                raw_acc[1] += outp
                raw_acc[2] += cr
                raw_acc[3] += cw
                ga = sg.get((m_key, prov))
                if ga is None:
                    ga = sg[(m_key, prov)] = [0, 0, 0, 0, 0, 0]
                ga[0] += inp
                ga[1] += outp
                ga[2] += cr
                ga[3] += cw
                ga[4] += 1
                ga[5] += tot

                if qs in ("subagent", "workflow_child"):
                    # 3.2 子代理子桶（与 _apply_all_projects delta 写入方逐字段同构）
                    sub = ap_sess_sub_agg.get(sid)
                    if sub is None:
                        sub = ap_sess_sub_agg[sid] = [0] * 14 + [None, None]
                    sub[0] += 1
                    sub[1] += inp
                    sub[2] += outp
                    sub[3] += reas
                    sub[4] += cr
                    sub[5] += cw
                    sub[6] += tot
                    sub[7] += tc
                    sub[8] += ret
                    sub[9] += dur
                    if dur > 0:
                        sub[10] += dur
                        sub[11] += 1
                    if ttft > 0:
                        sub[12] += ttft
                        sub[13] += 1
                    if st is not None and (sub[14] is None or st < sub[14]):
                        sub[14] = st
                    if ct is not None and (sub[15] is None or ct > sub[15]):
                        sub[15] = ct
                    sg_sub = ap_sess_sub_groups.get(sid)
                    if sg_sub is None:
                        sg_sub = ap_sess_sub_groups[sid] = {}
                    gsub = sg_sub.get((m_key, prov))
                    if gsub is None:
                        gsub = sg_sub[(m_key, prov)] = [0, 0, 0, 0, 0, 0]
                    gsub[0] += 1
                    gsub[1] += tot
                    gsub[2] += inp
                    gsub[3] += outp
                    gsub[4] += cr
                    gsub[5] += cw

                is_main = (qs is None or qs == "main_turn")
                gen_ms = None
                valid_rate = False
                if is_main:
                    if prov.startswith("account:"):
                        fb_ct = ct or -1
                        if (fb_ct, r[0]) > (provfbk_ct, provfbk_rid):
                            provfbk_ct, provfbk_rid, provfbk_pid = fb_ct, r[0], prov
                    lm_key = (ct is not None, ct if ct is not None else 0)
                    prev_lm = ap_sess_last_main.get(sid)
                    if prev_lm is None or lm_key > prev_lm[0]:
                        ap_sess_last_main[sid] = (lm_key, _LastRow((
                            dur, ttft, ct, tid, raw_m0, r[9], r[19], st, r[10], prov0,
                        )))
                    ma = ap_sess_main.get(sid)
                    if ma is None:
                        ma = ap_sess_main[sid] = [0, 0, 0, 0, 0, 0]
                    ma[0] += 1
                    ma[1] += dur
                    if dur > 0:
                        ma[2] += dur
                        ma[3] += 1
                    if ttft > 0:
                        ma[4] += ttft
                        ma[5] += 1
                    row_view["first_token_at"] = r[19]
                    row_view["completed_at"] = ct
                    row_view["started_at"] = st
                    row_view["reasoning_tokens"] = reas
                    row_view["model_id"] = raw_m0
                    row_view["provider_id"] = prov0
                    gen_ms = _row_gen_ms(row_view, covers)
                    valid_rate = bool(outp > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS)
                    if valid_rate:
                        ra = ap_sess_rate.get(sid)
                        if ra is None:
                            ra = ap_sess_rate[sid] = {}
                        racc = ra.get(m_key)
                        if racc is None:
                            racc = ra[m_key] = [0, 0]
                        racc[0] += outp
                        racc[1] += gen_ms
                        ap_rate_out += outp
                        ap_rate_ms += gen_ms
                        pa = ap_per_model.get(m_key)
                        if pa is None:
                            pa = ap_per_model[m_key] = [0, 0]
                        pa[0] += outp
                        pa[1] += gen_ms

                if ct is not None and s_ms <= ct <= e_ms:
                    today_agg[0] += 1
                    today_agg[1] += inp
                    today_agg[2] += outp
                    today_agg[3] += cr
                    today_agg[4] += tot
                    today_agg[5] += dur
                    today_agg[6] += reas
                    today_agg[7] += ret
                    today_agg[8] += cw
                    if st is not None and (today_agg[9] is None or st < today_agg[9]):
                        today_agg[9] = st
                    if today_agg[10] is None or ct > today_agg[10]:
                        today_agg[10] = ct
                    if tid is not None:
                        today_turns_set.add(tid)
                    today_sess_set.add(sid)
                    today_agg[17] += tc
                    # 今日主/子分区（_scope_agent_usage_scope 的今日块）顺带累加：子=query_source 属
                    # subagent/workflow_child，主=其余全部来源（与分区 SQL 的两个 WHERE 逐字同口径）
                    if qs in ("subagent", "workflow_child"):
                        _today_part_add(today_sub, today_sub_raw, r, inp, outp, reas, cr, cw, tot, dur, ttft)
                    else:
                        _today_part_add(today_main, today_main_raw, r, inp, outp, reas, cr, cw, tot, dur, ttft)
                    if is_main:
                        if dur > 0:
                            today_agg[12] += dur
                            today_agg[13] += 1
                        if ttft > 0:
                            today_agg[14] += ttft
                            today_agg[15] += 1
                        if valid_rate:
                            today_rate_out += outp
                            today_rate_ms += gen_ms
                            tpacc = today_per_model.get(m_key)
                            if tpacc is None:
                                tpacc = today_per_model[m_key] = [0, 0]
                            tpacc[0] += outp
                            tpacc[1] += gen_ms
                    today_mnames[m_key] = _canon_model_name(today_mnames.get(m_key), raw_m)
                    tga = today_models.get((m_key, prov))
                    if tga is None:
                        tga = today_models[(m_key, prov)] = [0, 0, 0, 0, 0, 0]
                    tga[0] += 1
                    tga[1] += tot
                    tga[2] += inp
                    tga[3] += outp
                    tga[4] += cr
                    tga[5] += cw

                if is_main and not sh_overflow:
                    sh_key = (sid, tid)
                    if sh_key not in sh_all_keys:
                        sh_all_keys.add(sh_key)
                        if len(sh_all_keys) > sh_limit:
                            sh_overflow = True
                            sh_turns = None
                            sh_all_keys = None
                            sh_null_counts = None
                    if not sh_overflow:
                        if tid is None:
                            sh_null_counts[sid] = sh_null_counts.get(sid, 0) + 1
                        turn = sh_turns.get(sh_key)
                        if turn is None:
                            turn = sh_turns[sh_key] = _new_sh_turn(sid, ct or 0)
                            turn["_has_ct"] = ct is not None
                        else:
                            if ct is not None:
                                turn["_has_ct"] = True
                                if ct > turn["t"]:
                                    turn["t"] = ct
                        turn["tin"] += inp
                        turn["tout"] += outp
                        turn["n"] += 1
                        st0 = st or 0
                        if st0 and (turn["b"] is None or st0 < turn["b"]):
                            turn["b"] = st0
                        mk = (raw_m, prov)
                        cg = turn["cost_groups"].get(mk)
                        if cg is None:
                            cg = turn["cost_groups"][mk] = [0, 0, 0, 0]
                        cg[0] += inp
                        cg[1] += outp
                        cg[2] += cr
                        cg[3] += cw
                        m = turn["models"].get(mk)
                        if m is None:
                            m = turn["models"][mk] = {"out": 0, "ms": 0, "n": 0, "tok": 0}
                        m["n"] += 1
                        m["tok"] += inp + outp
                        if valid_rate:
                            turn["valid_out"] += outp
                            turn["valid_ms"] += gen_ms
                            m["out"] += outp
                            m["ms"] += gen_ms
                            if outp > turn["bm_out"]:
                                turn["bm_out"] = outp
                                turn["bm"] = raw_m

                if is_main and want_sd and ct is not None:
                    idx = bisect_right(sd_bounds, ct) - 1
                    if idx < 0:
                        sd_trunc = 1
                    elif idx < n_days:
                        b = sd_days.get(idx)
                        if b is None:
                            b = sd_days[idx] = [0, 0, 0, set(), {}, 0, 0]
                        tk = (sid, tid) if tid is not None else (None, r[0])
                        b[3].add(tk)
                        mk = (raw_m, prov)
                        macc = b[4].get(mk)
                        if macc is None:
                            macc = b[4][mk] = [0, 0, 0, set(), 0]
                        b[2] += 1
                        macc[2] += 1
                        macc[3].add(tk)
                        b[5] += inp
                        b[6] += outp
                        macc[4] += inp + outp
                        if valid_rate:
                            b[0] += outp
                            b[1] += gen_ms
                            macc[0] += outp
                            macc[1] += gen_ms
        finally:
            cur.close()

        if want_sh and not sh_overflow:
            for sh_key in [k for k, v in sh_turns.items() if not v.pop("_has_ct")]:
                del sh_turns[sh_key]
            for null_sid, null_cnt in sh_null_counts.items():
                if null_cnt > 500 and (null_sid, None) in sh_turns:
                    rebuilt = self._load_null_turn_for_sid(con, null_sid, self.last_rowid)
                    if rebuilt is not None:
                        sh_turns[(null_sid, None)] = rebuilt

        self.scan_map = scan_map
        self.provfbk = (provfbk_ct, provfbk_rid, provfbk_pid)
        self.sess_time_exc = time_exc
        self.today_agg = today_agg
        self.today_rate_out = today_rate_out
        self.today_rate_ms = today_rate_ms
        self.today_per_model = today_per_model
        self.today_models = today_models
        self.today_mnames = today_mnames
        self.today_sub = today_sub
        self.today_sub_raw = today_sub_raw
        self.today_main = today_main
        self.today_main_raw = today_main_raw
        self.ap_sess_agg = ap_sess_agg
        self.ap_sess_groups = ap_sess_groups
        self.ap_sess_raw_groups = ap_sess_raw_groups
        self.ap_sess_mnames = ap_sess_mnames
        self.ap_rate_out = ap_rate_out
        self.ap_rate_ms = ap_rate_ms
        self.ap_per_model = ap_per_model
        self.ap_sess_rate = ap_sess_rate
        self.ap_sess_main = ap_sess_main
        self.ap_sess_sub_agg = ap_sess_sub_agg
        self.ap_sess_sub_groups = ap_sess_sub_groups
        self.ap_sess_last_input = ap_sess_last_input
        self.ap_sess_last_main = ap_sess_last_main
        self.ap_compact_sids = ap_compact_sids
        self.covers_agg = covers_agg
        self.covers_agg_valid = (_cover_rules_from_agg(covers_agg) == self.covers)
        self.scan_con = con
        self.scan_dv, self.scan_changes = scan_stamp if scan_stamp is not None else (None, None)
        # 不在这里重置 delta_applied：它只在建态时为 False。核心块若在应用过增量之后被重新全量扫描
        # （正常流程不会发生），速度历史/按日两块仍是「首扫＋增量」的结果，标记必须保持 True，
        # 到期的周期重建照旧执行。
        self.ready.update(("scan", "provfbk", "time_exc", "today", "all_projects"))
        if want_sh and not sh_overflow:
            self.sh_turns = sh_turns
            self.sh_truncated = False
            self.sh_all_turn_keys = sh_all_keys
            self.ready.add("speed_history")
        if want_sd:
            self.sd_start_ms = sd_start_ms
            self.sd_start_date = sd_start_date
            self.sd_today_date = sd_today_date
            self.sd_bounds = sd_bounds
            self.sd_truncated = sd_trunc
            self.sd_days = sd_days
            self.ready.add("speed_days")

    # ---- 1. scan ----
    def get_scan(self, con):
        if "scan" not in self.ready:
            m = {}
            for r in con.execute(
                "select session_id, max(coalesce(completed_at, 0)) from model_usage where rowid <= ? group by session_id",
                (self.last_rowid,),
            ):
                m[r[0]] = r[1]
            self.scan_map = m
            self.ready.add("scan")
        return list(self.scan_map.items())

    def _apply_scan(self, delta):
        m = self.scan_map
        for r in delta:
            sid, ct = r[2], r[20] or 0
            prev = m.get(sid)
            if prev is None or ct > prev:
                m[sid] = ct

    # ---- 2. provfbk ----
    def get_provfbk(self, con):
        if "provfbk" not in self.ready:
            row = con.execute(
                """select completed_at, rowid, provider_id from model_usage
                   where rowid <= ? and status='completed'
                     and (query_source is null or query_source='main_turn')
                     and provider_id like 'account:%'
                   order by completed_at desc, rowid desc limit 1""",
                (self.last_rowid,),
            ).fetchone()
            self.provfbk = ((row[0] or -1), row[1], row[2] or "") if row else (-1, -1, "")
            self.ready.add("provfbk")
        return self.provfbk[2]

    def _apply_provfbk(self, delta):
        best_ct, best_rid, best_pid = self.provfbk
        for r in delta:
            if r[6] != "completed":
                continue
            qs = r[7]
            if qs is not None and qs != "main_turn":
                continue
            pid = r[5] or ""
            if not pid.startswith("account:"):
                continue
            ct = r[20] or -1
            rid = r[0]
            if (ct, rid) > (best_ct, best_rid):
                best_ct, best_rid, best_pid = ct, rid, pid
        self.provfbk = (best_ct, best_rid, best_pid)

    # ---- 3. today_usage & today_detail ----
    def _ensure_today(self, con):
        if "today" in self.ready:
            return
        rows = con.execute(
            f"""select {_INCR_DELTA_COLS} from model_usage
                where rowid <= ? and status='completed' and completed_at between ? and ?""",
            (self.last_rowid, self.today_start_ms, self.today_end_ms),
        ).fetchall()
        self.today_agg = [0, 0, 0, 0, 0, 0, 0, 0, 0, None, None, set(), 0, 0, 0, 0, set(), 0]
        self.today_rate_out = 0
        self.today_rate_ms = 0
        self.today_per_model = {}
        self.today_models = {}
        self.today_mnames = {}
        self.today_sub = _new_today_part()
        self.today_sub_raw = {}
        self.today_main = _new_today_part()
        self.today_main_raw = {}
        self._apply_today(rows)
        self.ready.add("today")

    def _apply_today(self, delta):
        a = self.today_agg
        turns_set = a[11]
        sess_set = a[16]
        s_ms, e_ms = self.today_start_ms, self.today_end_ms
        covers = self.covers
        pm = self.today_per_model
        tm = self.today_models
        tn = self.today_mnames
        row_view = {
            "first_token_at": None, "completed_at": None, "started_at": None,
            "reasoning_tokens": 0, "model_id": None, "provider_id": None,
        }
        for r in delta:
            if r[6] != "completed":
                continue
            ct = r[20]
            if ct is None or ct < s_ms or ct > e_ms:
                continue
            inp = r[8] or 0
            outp = r[9] or 0
            reas = r[10] or 0
            cr = r[11] or 0
            cw = r[12] or 0
            tot = r[13] or 0
            tc = r[14] or 0
            ret = r[15] or 0
            dur = r[16] or 0
            ttft = r[17] or 0
            st = r[18]
            a[0] += 1
            a[1] += inp
            a[2] += outp
            a[3] += cr
            a[4] += tot
            a[5] += dur
            a[6] += reas
            a[7] += ret
            a[8] += cw
            if st is not None and (a[9] is None or st < a[9]):
                a[9] = st
            if a[10] is None or ct > a[10]:
                a[10] = ct
            if r[3] is not None:
                turns_set.add(r[3])
            sess_set.add(r[2])
            a[17] += tc

            qs = r[7]
            if self.today_sub is not None:
                # 今日主/子分区桶随 delta 同步维护（子=子代理/工作流子行，主=其余全部来源）
                if qs in ("subagent", "workflow_child"):
                    _today_part_add(self.today_sub, self.today_sub_raw, r, inp, outp, reas, cr, cw, tot, dur, ttft)
                else:
                    _today_part_add(self.today_main, self.today_main_raw, r, inp, outp, reas, cr, cw, tot, dur, ttft)
            is_main = (qs is None or qs == "main_turn")
            if is_main:
                if dur > 0:
                    a[12] += dur
                    a[13] += 1
                if ttft > 0:
                    a[14] += ttft
                    a[15] += 1
                row_view["first_token_at"] = r[19]
                row_view["completed_at"] = ct
                row_view["started_at"] = st
                row_view["reasoning_tokens"] = reas
                row_view["model_id"] = r[4]
                row_view["provider_id"] = r[5]
                gen_ms = _row_gen_ms(row_view, covers)
                if outp > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                    self.today_rate_out += outp
                    self.today_rate_ms += gen_ms
                    mk = (r[4] or "").lower()
                    pacc = pm.get(mk)
                    if pacc is None:
                        pacc = pm[mk] = [0, 0]
                    pacc[0] += outp
                    pacc[1] += gen_ms

            raw_m = r[4] or ""
            m_key = raw_m.lower()
            tn[m_key] = _canon_model_name(tn.get(m_key), raw_m)
            prov = r[5] or ""
            gkey = (m_key, prov)
            ga = tm.get(gkey)
            if ga is None:
                ga = tm[gkey] = [0, 0, 0, 0, 0, 0]
            ga[0] += 1
            ga[1] += tot
            ga[2] += inp
            ga[3] += outp
            ga[4] += cr
            ga[5] += cw

    def get_today_scope(self):
        """今日主/子分区所需的全部输入，取自增量状态（冷建那一遍扫描与后续 delta 顺带累加，不再为
        「今天」全表扫描）：((子分区 16 标量, 子分组行), (主分区 16 标量, 主分组行))。
        16 标量与分区 SQL 的列逐位同序；分组行形如 _models_cost_from_rows 的输入，按 (原始模型名,
        供应商) 升序给行——与分区 SQL 的 GROUP BY 输出序一致（NULL 在前；下游 models 明细的同 total
        平局依赖行序）。today 块还没建完（没进 ready）或还没建出分区桶时返回 None，调用方回退原分区 SQL。"""
        # today 块没建完就不当作结果：_ensure_today 先建出空桶再累加，最后才把 today 放进 ready；冷建中途
        # 抛 Python 异常时桶已存在但没建完，只判桶不是 None 会把空分区当成「今天 0 次请求」交给调用方
        if "today" not in self.ready or self.today_sub is None or self.today_main is None:
            return None
        out = []
        for part, groups in ((self.today_sub, self.today_sub_raw),
                             (self.today_main, self.today_main_raw)):
            row = (part[0], part[1], part[2], part[3], part[4], part[5], part[6],
                   len(part[7]), len(part[8]), part[9], part[10], part[11], part[12], part[13],
                   part[14], part[15])
            out.append((row, [(m, p, v[0], v[1], v[2], v[3], v[4], v[5])
                              for (m, p), v in sorted(groups.items(), key=_sql_group_key)]))
        return out[0], out[1]

    def get_today_usage(self, con):
        self._ensure_today(con)
        a = self.today_agg
        avg_dur = (a[12] / a[13]) if a[13] else None
        avg_ttft = (a[14] / a[15]) if a[15] else None
        return (
            a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8],
            a[9], a[10], len(a[11]), avg_dur, avg_ttft, len(a[16]), a[17],
        )

    def get_today_detail(self, con):
        self._ensure_today(con)
        rate = round(self.today_rate_out / (self.today_rate_ms / 1000), 1) if self.today_rate_ms else 0
        if _pricing is None:
            return {"cost": None, "models": [], "tps": rate}
        models_acc = {}
        raw_groups = []
        tn = self.today_mnames
        for (m_key, prov), ga in self.today_models.items():
            ma = models_acc.get(m_key)
            if ma is None:
                ma = models_acc[m_key] = [0, 0]
            ma[0] += ga[0]
            ma[1] += ga[1]
            raw_groups.append((tn[m_key], prov, ga[2], ga[3], ga[4], ga[5]))
        try:
            total_cost, per_cost = _pricing.merge_model_costs(raw_groups)
        except Exception:
            return {"cost": None, "models": [], "tps": rate}
        prov_of = {}
        for model, prov, *_ in raw_groups:
            prov_of.setdefault(model, prov)
        prov_n = _provider_counts(raw_groups)
        models = [
            {
                "model": tn[k], "requests": v[0], "total": v[1],
                "cost_usd": per_cost.get(tn[k], 0.0),
                "rates": _model_rates(tn[k], prov_of.get(tn[k], "")).get("rates"),
            }
            for k, v in models_acc.items()
        ]
        for m in models:
            if prov_n.get(m["model"], 0) > 1:
                m["providers"] = prov_n[m["model"]]
        _attach_model_tps(models, self.today_per_model)
        models.sort(key=lambda m: -m["total"])
        # 供应商统计（usage-inspector 3.1）：今日范围去重非空 provider 数 + 未知标记，
        # 从上方 raw_groups（已取回内存的 (model, provider) 分组）派生，不新增 SQL；
        # 价表缺失/计价失败的早退 dict 保持旧形状（省键，与非增量 _today_detail 同门控）。
        today_prov_n, today_prov_unknown = _scope_provider_stats(raw_groups)
        return {"cost": total_cost, "models": models, "tps": rate,
                "provider_count": today_prov_n,
                **({"provider_unknown": True} if today_prov_unknown else {})}

    # ---- 4. all_projects ----
    def _ensure_all_projects(self, con):
        if "all_projects" in self.ready:
            return
        self.ap_sess_agg = {}
        self.ap_sess_groups = {}
        self.ap_sess_raw_groups = {}
        self.ap_sess_mnames = {}
        self.ap_rate_out = 0
        self.ap_rate_ms = 0
        self.ap_per_model = {}
        self.ap_sess_rate = {}
        self.ap_sess_main = {}
        self.ap_sess_last_input = {}
        self.ap_sess_last_main = {}
        self.ap_compact_sids = set()
        # 3.2（Issue #862 扩展）：逐会话子代理子桶（qs∈subagent/workflow_child 行）——
        # 项目/全部项目的主+子分区零额外查询；粒度与会话行同构（spec §11.3-ext）
        self.ap_sess_sub_agg = {}
        self.ap_sess_sub_groups = {}
        self.covers_agg = {}
        self.covers_agg_valid = False
        rows = con.execute(
            f"select {_INCR_DELTA_COLS} from model_usage where rowid <= ? and status='completed'",
            (self.last_rowid,),
        )
        try:
            self._apply_all_projects(rows)
            self.covers_agg_valid = (_cover_rules_from_agg(self.covers_agg) == self.covers)
            self.ready.add("all_projects")
        finally:
            rows.close()

    def _apply_all_projects(self, delta):
        s_agg = self.ap_sess_agg
        s_grp = self.ap_sess_groups
        s_raw = self.ap_sess_raw_groups
        s_mn = self.ap_sess_mnames
        s_rate = self.ap_sess_rate
        s_main = self.ap_sess_main
        s_li = self.ap_sess_last_input
        s_lm = self.ap_sess_last_main
        c_sids = self.ap_compact_sids
        s_sub_agg = self.ap_sess_sub_agg
        s_sub_grp = self.ap_sess_sub_groups
        c_agg = self.covers_agg if (self.covers_agg is not None and "all_projects" not in self.ready) else None
        pm = self.ap_per_model
        covers = self.covers
        row_view = {
            "first_token_at": None, "completed_at": None, "started_at": None,
            "reasoning_tokens": 0, "model_id": None, "provider_id": None,
        }
        for r in delta:
            if r[6] != "completed":
                continue
            sid = r[2]
            sa = s_agg.get(sid)
            if sa is None:
                sa = s_agg[sid] = [set(), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, None, None]
            sa[0].add(r[3])
            sa[1] += 1
            inp = r[8] or 0
            outp = r[9] or 0
            reas = r[10] or 0
            cr = r[11] or 0
            cw = r[12] or 0
            tot = r[13] or 0
            dur = r[16] or 0
            ttft_raw = r[17]
            ttft = ttft_raw or 0
            st = r[18]
            ct = r[20]
            sa[2] += inp
            sa[3] += outp
            sa[4] += reas
            sa[5] += cr
            sa[6] += cw
            sa[7] += tot
            sa[8] += r[14] or 0
            sa[9] += r[15] or 0
            sa[10] += dur
            if dur > 0:
                sa[11] += dur
                sa[12] += 1
            if ttft > 0:
                sa[13] += ttft
                sa[14] += 1
            if st is not None and (sa[15] is None or st < sa[15]):
                sa[15] = st
            if ct is not None and (sa[16] is None or ct > sa[16]):
                sa[16] = ct

            if s_li is not None:
                rid_str = r[1]
                li_key = (ct is not None, ct if ct is not None else 0,
                          rid_str is not None, rid_str if rid_str is not None else "")
                prev_li = s_li.get(sid)
                if prev_li is None or li_key > prev_li[0]:
                    s_li[sid] = (li_key, inp)

            if c_agg is not None and reas > 0 and ttft_raw is not None and ttft_raw >= 0 and r[5]:
                ckey = (r[5], r[4])
                cacc = c_agg.get(ckey)
                if cacc is None:
                    c_agg[ckey] = [1, reas, ttft_raw, reas * ttft_raw, reas * reas]
                else:
                    cacc[0] += 1
                    cacc[1] += reas
                    cacc[2] += ttft_raw
                    cacc[3] += reas * ttft_raw
                    cacc[4] += reas * reas

            raw_m = r[4] or ""
            m_key = raw_m.lower()
            prov = r[5] or ""
            mn = s_mn.setdefault(sid, {})
            mn[m_key] = _canon_model_name(mn.get(m_key), raw_m)
            sg = s_grp.setdefault(sid, {})
            raw = s_raw.setdefault(sid, {})
            raw_key = (raw_m, prov)
            if raw_key not in raw:
                raw = {key: raw.get(key) or [0, 0, 0, 0] for key in sorted(list(raw) + [raw_key])}
                s_raw[sid] = raw
            raw_acc = raw[raw_key]
            raw_acc[0] += inp
            raw_acc[1] += outp
            raw_acc[2] += cr
            raw_acc[3] += cw
            ga = sg.get((m_key, prov))
            if ga is None:
                ga = sg[(m_key, prov)] = [0, 0, 0, 0, 0, 0]
            ga[0] += inp
            ga[1] += outp
            ga[2] += cr
            ga[3] += cw
            ga[4] += 1
            ga[5] += tot

            qs = r[7]
            if qs == "compact" and c_sids is not None:
                c_sids.add(sid)
            if qs in ("subagent", "workflow_child"):
                # 3.2 子代理子桶：与会话行同构的可加中间量（供项目/全部项目分区）。
                # 懒态（all_projects 未冷建）遇子行→主动抛同款 AttributeError，交由
                # _incr_get 的 except 弃态重建（与 ap_sess_* 桶既有语义一致，勿静默跳过）。
                if s_sub_agg is None or s_sub_grp is None:
                    raise AttributeError("ap_sess_sub_agg")
                sub = s_sub_agg.get(sid)
                if sub is None:
                    sub = s_sub_agg[sid] = [0] * 14 + [None, None]
                sub[0] += 1
                sub[1] += inp
                sub[2] += outp
                sub[3] += reas
                sub[4] += cr
                sub[5] += cw
                sub[6] += tot
                sub[7] += r[14] or 0
                sub[8] += r[15] or 0
                sub[9] += dur
                if dur > 0:
                    sub[10] += dur
                    sub[11] += 1
                if ttft > 0:
                    sub[12] += ttft
                    sub[13] += 1
                if st is not None and (sub[14] is None or st < sub[14]):
                    sub[14] = st
                if ct is not None and (sub[15] is None or ct > sub[15]):
                    sub[15] = ct
                sg_sub = s_sub_grp.setdefault(sid, {})
                gsub = sg_sub.get((m_key, prov))
                if gsub is None:
                    gsub = sg_sub[(m_key, prov)] = [0, 0, 0, 0, 0, 0]
                gsub[0] += 1
                gsub[1] += tot
                gsub[2] += inp
                gsub[3] += outp
                gsub[4] += cr
                gsub[5] += cw
            if qs is None or qs == "main_turn":
                if s_lm is not None:
                    lm_key = (ct is not None, ct if ct is not None else 0)
                    prev_lm = s_lm.get(sid)
                    if prev_lm is None or lm_key > prev_lm[0]:
                        s_lm[sid] = (lm_key, _LastRow((
                            dur, ttft, ct, r[3], r[4], r[9], r[19], st, r[10], r[5],
                        )))
                ma = s_main.setdefault(sid, [0, 0, 0, 0, 0, 0])
                ma[0] += 1
                ma[1] += dur
                if dur > 0:
                    ma[2] += dur
                    ma[3] += 1
                if ttft > 0:
                    ma[4] += ttft
                    ma[5] += 1
                row_view["first_token_at"] = r[19]
                row_view["completed_at"] = ct
                row_view["started_at"] = st
                row_view["reasoning_tokens"] = reas
                row_view["model_id"] = raw_m
                row_view["provider_id"] = prov
                gen_ms = _row_gen_ms(row_view, covers)
                if outp > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                    ra = s_rate.setdefault(sid, {})
                    racc = ra.setdefault(m_key, [0, 0])
                    racc[0] += outp
                    racc[1] += gen_ms
                    self.ap_rate_out += outp
                    self.ap_rate_ms += gen_ms
                    pa = pm.get(m_key)
                    if pa is None:
                        pa = pm[m_key] = [0, 0]
                    pa[0] += outp
                    pa[1] += gen_ms

    def get_all_projects(self, con):
        self._ensure_all_projects(con)
        sess = {}
        for r in con.execute("select id, project_id, directory, parent_id from session"):
            sess[r[0]] = (r[1] or "", r[2] or "", r[3])
        proj_of = {}
        meta = {}
        for sid, (pid, pdir, _parent) in sess.items():
            cur, seen = sid, set()
            while True:
                nxt = sess[cur][2]
                if not nxt or nxt in seen or nxt not in sess:
                    break
                seen.add(cur)
                cur = nxt
            rpid, rdir = sess[cur][0], sess[cur][1]
            if not rpid:
                proj_of[sid] = (("", ""), "", "", True)
                meta.setdefault(("", ""), ("", "", True))
                continue
            rdir_n = rdir.replace("\\", "/").rstrip("/")
            name = rdir_n.rsplit("/", 1)[-1] if rdir_n else ""
            proj_of[sid] = ((rpid, _norm_path_key(rdir_n)), name, rdir_n, False)
            meta.setdefault((rpid, _norm_path_key(rdir_n)), (name, rdir_n, False))

        def key_of(sid):
            hit = proj_of.get(sid)
            return hit if hit is not None else (("", ""), "", "", True)

        agg = {}
        groups = {}
        mnames = {}
        for sid, sa in self.ap_sess_agg.items():
            key = key_of(sid)[0]
            a = agg.setdefault(key, [0] * 16 + [None, None])
            a[0] += 1
            a[1] += len({turn or "" for turn in sa[0]})
            for i in range(2, 16):
                a[i] += sa[i - 1]
            if sa[15] is not None and (a[16] is None or sa[15] < a[16]):
                a[16] = sa[15]
            if sa[16] is not None and (a[17] is None or sa[16] > a[17]):
                a[17] = sa[16]

        gnames = {}
        ggroups = {}
        greq = {}
        gtot = {}
        for sid, sg in self.ap_sess_groups.items():
            key = key_of(sid)[0]
            names = mnames.setdefault(key, {})
            sn = self.ap_sess_mnames.get(sid, {})
            for (m_key, prov), ga in sg.items():
                raw_m = sn.get(m_key, "")
                names[m_key] = _canon_model_name(names.get(m_key), raw_m)
                gacc = groups.setdefault(key, {}).setdefault((m_key, prov), [0, 0, 0, 0])
                for i in range(4):
                    gacc[i] += ga[i]
                gnames[m_key] = _canon_model_name(gnames.get(m_key), raw_m)
                gacc_g = ggroups.setdefault((m_key, prov), [0, 0, 0, 0])
                for i in range(4):
                    gacc_g[i] += ga[i]
                greq[m_key] = greq.get(m_key, 0) + ga[4]
                gtot[m_key] = gtot.get(m_key, 0) + ga[5]
        # 供应商统计（usage-inspector 3.1）：增量孪生同款口径——ggroups 的 (model, provider)
        # 分组键派生去重非空 provider 数 + 未知标记，不新增 SQL、与价表无关恒产出
        ap_prov_n, ap_prov_unknown = _scope_provider_stats(ggroups)

        def canon_groups(gg, names):
            return [(names[ml], prov, v[0], v[1], v[2], v[3]) for (ml, prov), v in gg.items()]

        def cost_of(key):
            if _pricing is None or not groups.get(key):
                return None
            try:
                return _pricing.merge_model_costs(canon_groups(groups[key], mnames.get(key, {})))[0]
            except Exception:
                return None

        gmodels = [{"model": gnames[ml], "requests": greq[ml], "total": gtot[ml]} for ml in gnames]
        _attach_model_tps(gmodels, self.ap_per_model)
        g_cost = None
        if _pricing is not None and ggroups:
            try:
                cgs = canon_groups(ggroups, gnames)
                g_cost, per_cost = _pricing.merge_model_costs(cgs)
                prov_of = {}
                for model_name, prov, *_ in cgs:
                    prov_of.setdefault(model_name, prov)
                prov_n = _provider_counts(cgs)
                for m1 in gmodels:
                    m1["cost_usd"] = per_cost.get(m1["model"], 0.0)
                    m1["rates"] = _model_rates(m1["model"], prov_of.get(m1["model"], "")).get("rates")
                    if prov_n.get(m1["model"], 0) > 1:
                        m1["providers"] = prov_n[m1["model"]]
            except Exception:
                g_cost = None
        gmodels.sort(key=lambda m1: -m1["total"])

        projects = []
        for key, a in agg.items():
            name, directory, unattr = meta.get(key, ("", "", True))
            projects.append({
                "name": name, "directory": directory, "total": a[8], "requests": a[2],
                "cost_usd": cost_of(key),
                **({"unattributed": True} if unattr else {}),
            })
        projects.sort(key=lambda p: (-p["total"], p["name"], p["directory"]))
        truncated = len(projects) > _ALLPROJ_MAX_PROJECTS

        sessions = turns = requests = total = 0
        input_t = output_t = reasoning = cache_read = cache_write = 0
        tool_calls = retries = dur_sum = dur_pos = dur_n = ttft_pos = ttft_n = 0
        started = last_at = None
        for a in agg.values():
            sessions += a[0]
            turns += a[1]
            requests += a[2]
            input_t += a[3]
            output_t += a[4]
            reasoning += a[5]
            cache_read += a[6]
            cache_write += a[7]
            total += a[8]
            tool_calls += a[9]
            retries += a[10]
            dur_sum += a[11]
            dur_pos += a[12]
            dur_n += a[13]
            ttft_pos += a[14]
            ttft_n += a[15]
            if a[16] is not None and (started is None or a[16] < started):
                started = a[16]
            if a[17] is not None and (last_at is None or a[17] > last_at):
                last_at = a[17]
        out = {
            "sessions": sessions, "turns": turns, "requests": requests,
            "input": input_t, "output": output_t, "reasoning": reasoning,
            "cache_read": cache_read, "cache_write": cache_write, "total": total,
            "tool_calls": tool_calls, "retries": retries,
            "started": started or 0, "last_at": last_at or 0,
            "avg_duration_ms": round(dur_pos / dur_n) if dur_n else 0,
            "avg_ttft_ms": round(ttft_pos / ttft_n) if ttft_n else 0,
            "duration_ms": dur_sum,
            "avg_tps": round(self.ap_rate_out / (self.ap_rate_ms / 1000), 1) if self.ap_rate_ms else 0,
            "models": gmodels,
            # 供应商统计（usage-inspector 3.1）：与全量 _all_projects_usage 同款键位
            "provider_count": ap_prov_n,
            **({"provider_unknown": True} if ap_prov_unknown else {}),
            "cost_usd": g_cost,
            "projects": projects[:_ALLPROJ_MAX_PROJECTS],
        }
        if truncated:
            out["projects_truncated"] = True
            out["projects_total"] = len(projects)
        return out

    # ---- 5. speed_history ----
    def _load_null_turn_for_sid(self, con, sid, max_rid):
        cur = con.execute(
            f"""select {_INCR_DELTA_COLS} from model_usage
                where rowid <= ? and session_id=? and status='completed'
                  and (query_source is null or query_source='main_turn')
                  and turn_id is null
                order by completed_at desc, rowid desc limit 500""",
            (max_rid, sid))
        try:
            rows = cur.fetchall()
        finally:
            cur.close()
        non_null_cts = [r[20] for r in rows if r[20] is not None]
        if not non_null_cts:
            return None
        saved = self.sh_turns
        tmp = {(sid, None): _new_sh_turn(sid, max(non_null_cts))}
        self.sh_turns = tmp
        try:
            self._apply_speed_history(rows, trim=False)
        finally:
            self.sh_turns = saved
        return tmp[(sid, None)]

    def _apply_speed_delta(self, con, delta, max_rid):
        """只对受影响的 (sid, turn_id) 做增量/索引重算，避免每次新写都触发全表重建；
        仅在 Top-N 截断边界存在同时间戳平局时回退完整 _ensure_speed_history。"""
        relevant = [r for r in delta
                    if r[6] == "completed" and (r[7] is None or r[7] == "main_turn")]
        if not relevant:
            return True
        by_key = {}
        for r in relevant:
            by_key.setdefault((r[2], r[3]), []).append(r)

        limit = _SPEED_HISTORY_MAX_TURNS
        cutoff_ct = min(v["t"] for v in self.sh_turns.values()) if len(self.sh_turns) >= limit else None
        direct_rows = []
        reload_nonnull = []
        reload_null_sids = []

        for key, grp in by_key.items():
            sid, tid = key
            if tid is None:
                if not self.sh_truncated and self.sh_all_turn_keys is not None:
                    self.sh_all_turn_keys.add(key)
                    if len(self.sh_all_turn_keys) > limit:
                        self.sh_truncated = True
                        self.sh_all_turn_keys = None
                reload_null_sids.append(sid)
                continue
            if key in self.sh_turns:
                direct_rows.extend(grp)
                continue
            cts = [r[20] for r in grp if r[20] is not None]
            if not cts:
                if not self.sh_truncated and self.sh_all_turn_keys is not None:
                    self.sh_all_turn_keys.add(key)
                    if len(self.sh_all_turn_keys) > limit:
                        self.sh_truncated = True
                        self.sh_all_turn_keys = None
                continue
            delta_max_ct = max(cts)
            if not self.sh_truncated and self.sh_all_turn_keys is not None:
                if key in self.sh_all_turn_keys:
                    reload_nonnull.append(key)
                else:
                    self.sh_all_turn_keys.add(key)
                    if len(self.sh_all_turn_keys) > limit:
                        self.sh_truncated = True
                        self.sh_all_turn_keys = None
                    direct_rows.extend(grp)
            else:
                if cutoff_ct is not None:
                    if delta_max_ct < cutoff_ct:
                        continue
                    if delta_max_ct == cutoff_ct:
                        return False
                reload_nonnull.append(key)

        if direct_rows:
            self._apply_speed_history(direct_rows, trim=False)
        for sid in reload_null_sids:
            rebuilt = self._load_null_turn_for_sid(con, sid, max_rid)
            if rebuilt is None:
                continue
            if cutoff_ct is not None and (sid, None) not in self.sh_turns:
                if rebuilt["t"] < cutoff_ct:
                    continue
                if rebuilt["t"] == cutoff_ct:
                    return False
            self.sh_turns[(sid, None)] = rebuilt
        for sid, tid in reload_nonnull:
            cur = con.execute(
                f"""select {_INCR_DELTA_COLS} from model_usage
                    where rowid <= ? and session_id=? and turn_id=? and status='completed'
                      and (query_source is null or query_source='main_turn')""",
                (max_rid, sid, tid))
            try:
                self.sh_turns[(sid, tid)] = _new_sh_turn(sid, 0)
                self._apply_speed_history(cur, trim=False)
            finally:
                cur.close()
        if len(self.sh_turns) > limit:
            self.sh_truncated = True
            self.sh_all_turn_keys = None
            ordered = sorted(self.sh_turns.items(), key=lambda kv: -kv[1]["t"])
            if ordered[limit - 1][1]["t"] == ordered[limit][1]["t"]:
                return False
            self.sh_turns = dict(ordered[:limit])
        return True

    def _speed_window(self, con, rowid):
        """单条 SQL 同时拿到 Top-N 非 NULL 完成轮与 truncated 判定（SQLite 中 DESC 排序
        把 NULL 放最末，LIMIT N+1 即可一次区分总轮数是否超限并在未截断时拿到全量轮键）。"""
        limit = _SPEED_HISTORY_MAX_TURNS
        rows = [tuple(row) for row in con.execute(
            """select session_id, turn_id, max(completed_at) as ct
               from model_usage where rowid <= ? and status='completed'
                 and (query_source is null or query_source='main_turn')
               group by session_id, turn_id order by ct desc limit ?""",
            (rowid, limit + 1))]
        truncated = len(rows) > limit
        all_keys = None if truncated else {(r[0], r[1]) for r in rows}
        members = tuple(r for r in rows[:limit] if r[2] is not None)
        return members, truncated, all_keys

    def _ensure_speed_history(self, con):
        if "speed_history" in self.ready:
            return
        self.sh_turns = None
        self.sh_all_turn_keys = None
        windows, self.sh_truncated, self.sh_all_turn_keys = self._speed_window(con, self.last_rowid)
        windows = list(windows)
        self.sh_turns = {
            (sid, tid): _new_sh_turn(sid, ct or 0)
            for sid, tid, ct in windows
        }
        if windows:
            def rows():
                groups, null_pairs = {}, []
                for sid, tid, _ in windows:
                    if tid is None:
                        null_pairs.append(sid)
                    groups.setdefault(sid, set()).add(tid)
                for sid, tids in groups.items():
                    real = [t for t in tids if t is not None]
                    for i in range(0, len(real), 400):
                        part = real[i:i + 400]
                        qm = ",".join("?" * len(part))
                        cur = con.execute(
                            f"""select {_INCR_DELTA_COLS} from model_usage
                                where rowid <= ? and session_id=? and status='completed'
                                  and (query_source is null or query_source='main_turn')
                                  and turn_id in ({qm})""",
                            (self.last_rowid, sid, *part))
                        try:
                            for row in cur:
                                yield row
                        finally:
                            cur.close()
                for sid in dict.fromkeys(null_pairs):
                    cur = con.execute(
                        f"""select {_INCR_DELTA_COLS} from model_usage
                            where rowid <= ? and session_id=? and status='completed'
                              and (query_source is null or query_source='main_turn')
                              and turn_id is null
                            order by completed_at desc, rowid desc limit 500""",
                        (self.last_rowid, sid))
                    try:
                        for row in cur:
                            yield row
                    finally:
                        cur.close()
            self._apply_speed_history(rows(), trim=False)
        self.ready.add("speed_history")

    def _apply_speed_history(self, delta, trim=True):
        turns = self.sh_turns
        covers = self.covers
        had_keys = set(turns)
        row_view = {
            "first_token_at": None, "completed_at": None, "started_at": None,
            "reasoning_tokens": 0, "model_id": None, "provider_id": None,
        }
        for r in delta:
            if r[6] != "completed":
                continue
            qs = r[7]
            if qs is not None and qs != "main_turn":
                continue
            ct = r[20]
            sid = r[2]
            tid = r[3]
            key = (sid, tid)
            t = turns.get(key)
            if t is None:
                t = turns[key] = _new_sh_turn(sid, ct or 0)
            elif ct and ct > t["t"]:
                t["t"] = ct
            t["_c"] = None
            tokens = r[9] or 0
            inp = r[8] or 0
            t["tin"] += inp
            t["tout"] += tokens
            t["n"] += 1
            st = r[18] or 0
            if st and (t["b"] is None or st < t["b"]):
                t["b"] = st
            mk = (r[4] or "", r[5] or "")
            cg = t["cost_groups"].get(mk)
            if cg is None:
                cg = t["cost_groups"][mk] = [0, 0, 0, 0]
            cg[0] += inp
            cg[1] += tokens
            cg[2] += r[11] or 0
            cg[3] += r[12] or 0
            m = t["models"].get(mk)
            if m is None:
                m = t["models"][mk] = {"out": 0, "ms": 0, "n": 0, "tok": 0}
            m["n"] += 1
            m["tok"] += inp + tokens
            row_view["first_token_at"] = r[19]
            row_view["completed_at"] = ct
            row_view["started_at"] = st
            row_view["reasoning_tokens"] = r[10]
            row_view["model_id"] = r[4]
            row_view["provider_id"] = r[5]
            gen_ms = _row_gen_ms(row_view, covers)
            if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                t["valid_out"] += tokens
                t["valid_ms"] += gen_ms
                m["out"] += tokens
                m["ms"] += gen_ms
                if tokens > t["bm_out"]:
                    t["bm_out"] = tokens
                    t["bm"] = r[4] or ""
        if trim and len(turns) > _SPEED_HISTORY_MAX_TURNS:
            self.sh_truncated = True
            self.sh_all_turn_keys = None
            # 留小量缓冲以防末尾轮次暂时无效窗口，随后仅裁剪最旧
            if len(turns) > _SPEED_HISTORY_MAX_TURNS + 64:
                ordered = sorted(turns.items(), key=lambda kv: -kv[1]["t"])
                self.sh_turns = dict(ordered[:_SPEED_HISTORY_MAX_TURNS])
            elif len(turns) > _SPEED_HISTORY_MAX_TURNS and any(
                    key not in had_keys for key in turns):
                ordered = sorted(turns.items(), key=lambda kv: -kv[1]["t"])
                self.sh_turns = dict(ordered[:_SPEED_HISTORY_MAX_TURNS])

    def get_speed_segments(self, sid, covers):
        """从已就绪的 sh_turns 派生单会话最近 ≤10 个有效速度段；截断态若无法证明
        前 30 轮严格高于全局截断线则返回 None 交由 SQL 回退。"""
        if "speed_history" not in self.ready or covers != self.covers or self.sh_turns is None:
            return None
        if not self.sh_truncated:
            cand = [(tid, t) for (s, tid), t in self.sh_turns.items() if s == sid]
        else:
            cutoff = min((t["t"] for t in self.sh_turns.values()), default=0)
            cand = [(tid, t) for (s, tid), t in self.sh_turns.items() if s == sid and t["t"] > cutoff]
            cand.sort(key=lambda kv: (-kv[1]["t"], kv[0] is not None, kv[0] or ""))
            window = cand[:_SPEED_SEGS_MAX * 3]
            if sum(1 for _, t in window if t["valid_ms"]) < _SPEED_SEGS_MAX:
                return None
            cand = window
        if not cand:
            return []
        if not self.sh_truncated:
            cand.sort(key=lambda kv: (-kv[1]["t"], kv[0] is not None, kv[0] or ""))
            cand = cand[:_SPEED_SEGS_MAX * 3]
        if any(tid is None for tid, _ in cand):
            return None
        pgen = _speed_pricing_gen() if _pricing is not None else None
        out = []
        for _tid, t in cand:
            if not t["valid_ms"]:
                continue
            seg = {"v": t["valid_out"] / (t["valid_ms"] / 1000), "t": t["t"]}
            if t["bm"]:
                seg["m"] = t["bm"]
            seg["i"], seg["o"], seg["n"] = t["tin"], t["tout"], t["n"]
            if _pricing is not None:
                if t.get("_g") != pgen:
                    t["_c"] = None
                    t["_g"] = pgen
                if t["_c"] is None and t["cost_groups"]:
                    try:
                        t["_c"] = _pricing.merge_model_costs(
                            [(k[0], k[1], g[0], g[1], g[2], g[3])
                             for k, g in t["cost_groups"].items()])[0]
                    except Exception:
                        t["_c"] = False
                if t["_c"] not in (None, False):
                    seg["c"] = t["_c"]
            out.append(seg)
            if len(out) >= _SPEED_SEGS_MAX:
                break
        out.reverse()
        return out

    def get_speed_history(self, con):
        self._ensure_speed_history(con)
        if _pricing is not None:
            for turn in self.sh_turns.values():
                if turn.get("_g") != _pricing._GEN:
                    turn["_c"] = None
                    turn["_g"] = _pricing._GEN
        srows = {}
        try:
            for r in con.execute("select id, title, project_id, directory from session"):
                srows[r[0]] = r
        except sqlite3.Error:
            srows = {}
        cand = [
            t for t in self.sh_turns.values()
            if t["valid_ms"] and t["t"] and t["s"] in srows
        ]
        if len(cand) > _SPEED_HISTORY_MAX_TURNS:
            cand.sort(key=lambda x: -x["t"])
            cand = cand[:_SPEED_HISTORY_MAX_TURNS]
        cand.sort(key=lambda x: (x["t"], x["s"], x["b"] or x["t"]))

        out = []
        sid_idx, sids, snames, pids, mname_idx, mnames, mkeys = {}, [], [], [], {}, [], []
        for src in cand:
            sid = src["s"]
            ml = sorted(src["models"].items(), key=lambda kv: -kv[1]["out"])
            top = [(k, v) for k, v in ml if v["out"] > 0][:8]
            other_tok = sum(v["tok"] for _, v in ml[len(top):])

            if sid not in sid_idx:
                sid_idx[sid] = len(sids)
                sids.append(sid)
                sr = srows.get(sid)
                sn = (sr[1] if sr is not None else "") or sid
                snames.append(sn[:120])
                pid = (sr[2] if sr is not None else "") or ""
                pdir = ((sr[3] if sr is not None else "") or "").replace("\\", "/").rstrip("/")
                pn = pdir.rsplit("/", 1)[-1] if pdir else (pid or sid)
                pids.append([pid, pn])

            msl_idx = []
            for k, v in top:
                if k not in mname_idx:
                    mname_idx[k] = len(mnames)
                    mnames.append(k[0])
                    mkeys.append((k[1] or "") + "\x1f" + (k[0] or ""))
                msl_idx.append([mname_idx[k], v["out"], int(v["ms"]), v["n"]])

            item = {
                "s": sid_idx[sid],
                "t": src["t"],
                "b": src["b"] or src["t"],
                "out": src["valid_out"],
                "ms": src["valid_ms"],
                "i": src["tin"],
                "o": src["tout"],
                "n": src["n"],
                "msl": msl_idx,
            }
            if len(top) > 1 or other_tok > 0:
                item["tk"] = [v["tok"] for _, v in top]
            if _pricing is not None:
                if src["_c"] is None and src["cost_groups"]:
                    try:
                        groups_in = [(k[0], k[1], g[0], g[1], g[2], g[3])
                                     for k, g in src["cost_groups"].items()]
                        src["_c"] = _pricing.merge_model_costs(groups_in)[0]
                    except Exception:
                        src["_c"] = False
                if src["_c"] not in (None, False):
                    item["c"] = src["_c"]
            out.append(item)

        prev = 0
        for item in out:
            cur = item["t"]
            item["t"] = cur - prev
            prev = cur
        return {
            "source": "local",
            "sids": sids,
            "snames": snames,
            "pids": pids,
            "mnames": mnames,
            "mkeys": mkeys,
            "turns": out,
            "truncated": self.sh_truncated,
        }

    # ---- 6. speed_days ----
    def _ensure_speed_days(self, con):
        if "speed_days" in self.ready:
            return
        today0 = _day_start()
        start0 = today0 - timedelta(days=_SPEED_DAYS_MAX_DAYS - 1)
        self.sd_start_ms = _epoch_ms(start0)
        self.sd_start_date = start0.date()
        self.sd_today_date = today0.date()
        self.sd_bounds = _speed_day_bounds(self.sd_start_date, _SPEED_DAYS_MAX_DAYS)
        probe = con.execute(
            """select min(completed_at) from model_usage
               where rowid <= ? and status='completed'
                 and (query_source is null or query_source='main_turn')
                 and completed_at is not null""",
            (self.last_rowid,),
        ).fetchone()
        self.sd_truncated = 1 if probe and probe[0] is not None and probe[0] < self.sd_start_ms else 0
        self.sd_days = {}
        # 流式消费：游标直接进 _apply_speed_days，不 fetchall 整表（10 万行 21 列
        # 一次性入内存峰值 ~94MB；游标逐行消费后峰值与行数无关）
        rows = con.execute(
            f"""select {_INCR_DELTA_COLS} from model_usage
                where rowid <= ? and status='completed'
                  and (query_source is null or query_source='main_turn')
                  and completed_at is not null""",
            (self.last_rowid,),
        )
        try:
            self._apply_speed_days(rows)
            self.ready.add("speed_days")
        finally:
            rows.close()

    def _apply_speed_days(self, delta):
        days = self.sd_days
        bounds = self.sd_bounds
        if bounds is None:   # 防御：ensure 之外的调用（测试直调）现算边界表
            bounds = self.sd_bounds = _speed_day_bounds(self.sd_start_date, _SPEED_DAYS_MAX_DAYS)
        covers = self.covers
        n_days = _SPEED_DAYS_MAX_DAYS
        row_view = {
            "first_token_at": None, "completed_at": None, "started_at": None,
            "reasoning_tokens": 0, "model_id": None, "provider_id": None,
        }
        for r in delta:
            if r[6] != "completed":
                continue
            qs = r[7]
            if qs is not None and qs != "main_turn":
                continue
            ct = r[20]
            if ct is None:
                continue
            # 日归属：边界表二分（idx = 本地日序号，0=窗口首日，n_days-1=今天），
            # 与逐行 fromtimestamp().date() 同义（bounds 恰为各日本地零点）
            idx = bisect_right(bounds, ct) - 1
            if idx < 0:
                self.sd_truncated = 1
                continue
            if idx >= n_days:
                continue   # 未来时间戳（时钟偏移）不伪造日桶
            b = days.get(idx)
            if b is None:
                b = days[idx] = [0, 0, 0, set(), {}, 0, 0]
            tk = (r[2], r[3]) if r[3] is not None else (None, r[0])
            b[3].add(tk)
            mk = (r[4] or "", r[5] or "")
            macc = b[4].get(mk)
            if macc is None:
                macc = b[4][mk] = [0, 0, 0, set(), 0]
            tokens = r[9] or 0
            inp = r[8] or 0
            b[2] += 1
            macc[2] += 1
            macc[3].add(tk)
            b[5] += inp
            b[6] += tokens
            macc[4] += inp + tokens
            row_view["first_token_at"] = r[19]
            row_view["completed_at"] = ct
            row_view["started_at"] = r[18]
            row_view["reasoning_tokens"] = r[10]
            row_view["model_id"] = r[4]
            row_view["provider_id"] = r[5]
            gen_ms = _row_gen_ms(row_view, covers)
            if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                b[0] += tokens
                b[1] += gen_ms
                macc[0] += tokens
                macc[1] += gen_ms

    def get_speed_days(self, con):
        self._ensure_speed_days(con)
        days = self.sd_days
        mname_idx, mnames, mkeys = {}, [], []
        buckets = []
        for i in range(_SPEED_DAYS_MAX_DAYS):
            b = days.get(i)
            if b is None:
                buckets.append([0, 0, 0, 0, 0, 0])
                continue
            ml = sorted((kv for kv in b[4].items() if kv[1][0] > 0), key=lambda kv: -kv[1][0])
            top = ml[:_SPEED_DAYS_MAX_MODELS]
            msl = []
            for k, v in top:
                if k not in mname_idx:
                    mname_idx[k] = len(mnames)
                    mnames.append(k[0])
                    mkeys.append(k[1] + "\x1f" + k[0])
                msl += [mname_idx[k], v[0], int(v[1]), v[2], len(v[3])]
            per_model = [v[4] for _, v in top] if (len(top) > 1 and i >= _SPEED_DAYS_MAX_DAYS - _SPEED_DAYS_TK_DAYS) else []
            buckets.append([b[0], b[1], b[2], len(b[3]),
                            1 if len(ml) > _SPEED_DAYS_MAX_MODELS else 0, msl, [b[5], b[6]] + per_model])
        return {
            "v": 1,
            "source": "local",
            "start": self.sd_start_ms,
            "days": buckets,
            "mnames": mnames,
            "mkeys": mkeys,
            "truncated": self.sd_truncated,
        }


_INCR_REQ_COLS = frozenset({
    "id", "session_id", "turn_id", "model_id", "provider_id", "status", "query_source",
    "input_tokens", "output_tokens", "reasoning_tokens", "cache_read_input_tokens",
    "cache_creation_input_tokens", "computed_total_tokens", "tool_call_count", "retry_count",
    "duration_ms", "time_to_first_token_ms", "started_at", "first_token_at", "completed_at",
})


def _probe_state(con):
    """建态探针（_incr_get 用）：max(rowid) / count(*) / 顶端行 id 一条三标量子查询语句，
    与 _IncrState._probe 同款合并（旧实现是 max(rowid),count(*) 与锚点两次往返）。"""
    row = con.execute(
        """select (select max(rowid) from model_usage),
                  (select count(*) from model_usage),
                  (select id from model_usage
                     where rowid = (select max(rowid) from model_usage))""").fetchone()
    max_rid = (row[0] or 0) if row else 0
    cnt = (row[1] or 0) if row else 0
    return max_rid, cnt, (row[2] if row else None)


def _incr_get(con, force_sync=False):
    """获取并同步当前数据库对应的进程内增量状态；内存库/桩连接/列漂移返回 None 退回原全量路径。"""
    if con is None:
        return None
    scope = _FRAME_CONTEXT.get()
    if not force_sync and scope is not None and scope[0] is con and scope[2] is not _FRAME_UNSET:
        return scope[2]
    dbkey = _db_cache_key(con)
    if dbkey is None:
        if scope is not None and scope[0] is con:
            scope[2] = None
        return None
    if scope is not None and scope[0] is con:
        scope[1] = dbkey
    try:
        st = _INCR_STATES.get(dbkey)
        if st is not None and st.sync(con):
            if scope is not None and scope[0] is con:
                scope[2] = st
                scope[3][("watermark", "max")] = (dbkey, st.last_rowid)
            return st
        cols = {r[1] for r in con.execute("pragma table_info(model_usage)").fetchall()}
        if not _INCR_REQ_COLS.issubset(cols):
            return None
        day = _day_start()
        now_ms = int(time.time() * 1000)
        create_stamp = _db_change_stamp(con)   # 必须在建态探针之前读
        max_rid, cnt, rid_id = _probe_state(con)
        st = _IncrState(
            dbkey, now_ms, max_rid, rid_id, cnt,
            _epoch_ms(day), _epoch_ms(day + timedelta(days=1)), day.date(),
            _provider_first_token_cover_rules(con, wm=(dbkey, max_rid)),
            has_ctx_exc=("context_exceeded" in cols),
        )
        if create_stamp is not None:
            st.create_dv, st.create_changes = create_stamp
        if st.row_count:
            touched = {r[0] for r in con.execute("select distinct session_id from model_usage")}
            if len(touched) <= _INCR_MAX_SESS_REVS:
                st.sess_rev = {sid: 0 for sid in touched}
                st.sess_rev_complete = True
                st.unknown_membership = False
        if len(_INCR_STATES) > _INCR_MAX_STATES:
            _INCR_STATES.clear()
        _INCR_STATES[dbkey] = st
        if scope is not None and scope[0] is con:
            scope[3][("watermark", "max")] = (dbkey, st.last_rowid)
        return st
    except (sqlite3.Error, AttributeError, TypeError):
        _INCR_STATES.pop(dbkey, None)
        return None
    finally:
        if not force_sync and scope is not None and scope[0] is con:
            cached = locals().get("st")
            scope[2] = cached if cached is not None and _INCR_STATES.get(dbkey) is cached else None


def _cached_session(con, sid, kind, fn):
    """会话级聚合缓存（specs/perf-lag-reduction.md 规则 13）：键 (库身份, sid, kind)。
    长会话的 session_usage / 会话均速（全会话 fetchall + Python 逐行）/ 耗时均值原先
    每帧对每份完整快照全量重算（8,237 条消息的会话即每帧数万次逐行运算），是活跃期
    占空比主因。与 _cached_project 同款 2s TTL + 水位续用；取不到库身份时每次真算。"""
    dbkey = _db_cache_key(con)
    if dbkey is None:
        return fn()
    now = int(time.time() * 1000)
    full = (dbkey, sid, kind)
    hit = _SESS_CACHE.get(full)
    st = _incr_get(con)
    rev = ((st.epoch, st.sess_rev.get(sid, 0))
           if st is not None and st.sess_rev_complete else None)
    if hit is not None:
        if rev is None and now - hit[0] < _AGG_TTL_MS:
            return hit[1]
        if rev is not None and _SESS_REV.get(full) == rev and now - hit[0] < _WM_MAX_AGE_MS:
            return hit[1]
        if rev is None and _wm_alive(_SESS_WM, full, hit, con, now):
            return hit[1]
        if rev is not None and full not in _SESS_REV:
            _SESS_CACHE.pop(full, None)
            _SESS_WM.pop(full, None)
            _SESS_REV.pop(full, None)
    wm = _usage_watermark(con)   # 先于 fn()：期间新写入只让存下的水位偏旧→下次重算（安全方向）
    val = fn()
    skip_verify = getattr(fn, "_skip_verify_after", None)
    verify = not (skip_verify() if callable(skip_verify) else bool(skip_verify))
    if rev is not None and verify:
        after_st = _incr_get(con, force_sync=True)
        after_rev = ((after_st.epoch, after_st.sess_rev.get(sid, 0))
                     if after_st is not None and after_st.sess_rev_complete else None)
        if after_rev != rev:
            # fn() 基于旧 revision 计算。不能把结果认证成新 revision，也不能让 TTL 复用它。
            _SESS_CACHE.pop(full, None)
            _SESS_WM.pop(full, None)
            _SESS_REV.pop(full, None)
            return val
    if len(_SESS_CACHE) > 32:
        _SESS_CACHE.clear()   # 保险防膨胀：清空只损失缓存，不损正确性
        _SESS_WM.clear()
        _SESS_REV.clear()
    _SESS_CACHE[full] = (now, val)
    if wm is None:
        _SESS_WM.pop(full, None)
    else:
        _SESS_WM[full] = wm
    if rev is None:
        _SESS_REV.pop(full, None)
    else:
        _SESS_REV[full] = rev
    return val


def _scan_session_ids(con):
    """全库 session_id → max(completed_at) 一次分组扫描（731MB 库 ~55ms）。
    最新会话与 recent 池原先各自独立做同样的全表 group by（3 次 118ms），
    合并为一次扫描并挂 2s TTL。"""
    def run():
        st = _incr_get(con)
        if st is not None:
            return st.get_scan(con)
        # coalesce：崩溃残留的未完成行 completed_at 为 NULL，全会话皆 NULL 时
        # max() 返回 NULL，下游 max()/sorted() 比较会 TypeError 击穿整帧快照。
        return con.execute(
            """select session_id, max(coalesce(completed_at, 0)) as m
               from model_usage group by session_id""").fetchall()
    return _cached_agg("scan", _WmFn(run, con))


def session_usage(con, sid):
    # last_request_input 取最近一次 completed 请求的 input_tokens（= 当前上下文容量）。
    # 不能用 max(input_tokens)：会话压缩后 input 骤降，峰值永远不回落（v28 修复）。
    # 规则 13：按 (库身份, sid) 缓存——本函数在长会话上每帧被多份快照重复调用。
    from_incr = [False]

    def run():
        st = _incr_get(con)
        if st is not None and "all_projects" in st.ready:
            try:
                agg = st.ap_sess_agg.get(sid)
                if agg is None:
                    from_incr[0] = True
                    return {
                        "requests": 0, "input": 0, "output": 0, "reasoning": 0,
                        "cache_read": 0, "cache_write": 0, "total": 0, "tool_calls": 0,
                        "last_request_input": 0, "turns": 0, "retries": 0,
                    }
                if agg[1]:
                    li = st.ap_sess_last_input.get(sid) if st.ap_sess_last_input is not None else None
                    if li is not None:
                        from_incr[0] = True
                        last_inp = li[1]
                    else:
                        last_input = con.execute(
                            """select input_tokens from model_usage where session_id=? and status='completed'
                               order by completed_at desc, id desc limit 1""", (sid,)).fetchone()
                        last_inp = (last_input[0] or 0) if last_input else 0
                    return {
                        "requests": agg[1], "input": agg[2], "output": agg[3], "reasoning": agg[4],
                        "cache_read": agg[5], "cache_write": agg[6], "total": agg[7], "tool_calls": agg[8],
                        "last_request_input": last_inp,
                        "turns": len({turn for turn in agg[0] if turn is not None}), "retries": agg[9],
                    }
            except (KeyError, TypeError, sqlite3.Error):
                pass
        r = con.execute(
            """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                      coalesce(sum(reasoning_tokens),0), coalesce(sum(cache_read_input_tokens),0),
                      coalesce(sum(cache_creation_input_tokens),0), coalesce(sum(computed_total_tokens),0),
                      coalesce(sum(tool_call_count),0),
                      (select m2.input_tokens from model_usage m2
                        where m2.session_id = m.session_id and m2.status = 'completed'
                        order by m2.completed_at desc, m2.id desc limit 1),
                      count(distinct turn_id), coalesce(sum(retry_count),0)
               from model_usage m where m.session_id=? and status='completed'""",
            (sid,),
        ).fetchone()
        return {
            "requests": r[0], "input": r[1], "output": r[2], "reasoning": r[3],
            "cache_read": r[4], "cache_write": r[5], "total": r[6], "tool_calls": r[7],
            "last_request_input": r[8] or 0, "turns": r[9], "retries": r[10],
        }
    run._skip_verify_after = lambda: from_incr[0]
    return dict(_cached_session(con, sid, "usage", run))   # 浅拷贝出缓存：调用方改动不污染


def _norm_path_key(d):
    """目录归一化键：正反斜杠统一、去尾分隔、小写（Windows 不区分大小写，宿主 slug 亦
    小写化）。空串=缺失/根目录（issue #248 聚合过滤锚点，与 v229 项目名共用归一前段）。"""
    return (d or "").replace("\\", "/").rstrip("/").lower()


def _project_members(con, project_id, pkey, fresh=False):
    """单项目缓存的真实成员及反向依赖：主会话 + 一层子会话，不猜目录归属。"""
    scope = _FRAME_CONTEXT.get()
    cache_key = ("members", project_id, pkey)
    if not fresh and scope is not None and scope[0] is con and cache_key in scope[3]:
        return scope[3][cache_key]
    if scope is not None and scope[0] is con:
        scope[3].pop("session_meta", None)
    rows = con.execute(
        """select id, directory from session where project_id=?
           and parent_id is null and substr(id,1,?)!='sess_subagent'""",
        (project_id, _SUB_PREFIX_LEN)).fetchall()
    mains = [r[0] for r in rows if not pkey or _norm_path_key(r[1]) == pkey]
    members = set(mains)
    parent_to_mains = {}
    for i in range(0, len(mains), 500):
        part = mains[i:i + 500]
        qm = ",".join("?" * len(part))
        for row in con.execute(f"select id, parent_id from session where parent_id in ({qm})", part):
            members.add(row[0])
            parent_to_mains.setdefault(row[0], set()).add(row[1])
    sid_to_keys = {sid: {(project_id, pkey), (project_id, "")} for sid in members}
    for child, parents in parent_to_mains.items():
        sid_to_keys[child] = set()
        for parent in parents:
            sid_to_keys[child].update(sid_to_keys.get(parent, set()))
    result = {"mains": set(mains), "members": members, "sid_to_keys": sid_to_keys,
              "signature": (tuple(tuple(row) for row in rows),
                            tuple((child, tuple(sorted(parents)))
                                  for child, parents in sorted(parent_to_mains.items())))}
    if scope is not None and scope[0] is con:
        scope[3][cache_key] = result
    return result


def _project_rev_token(st, con, key, fresh=False):
    if st is None:
        return None
    if key == _ALLPROJ_CACHE_KEY:
        scope = _FRAME_CONTEXT.get()
        if not fresh and scope is not None and scope[0] is con and "session_meta" in scope[3]:
            metadata = scope[3]["session_meta"]
        else:
            metadata = tuple(tuple(row) for row in con.execute(
                "select id,project_id,directory,parent_id from session order by rowid"))
            if scope is not None and scope[0] is con:
                scope[3]["session_meta"] = metadata
        return (st.epoch, st.sync_seq, metadata)
    members = _project_members(con, key[0], key[1], fresh=fresh)
    revision = 0
    for sid in members["members"]:
        changed = st.sess_rev.get(sid)
        if changed is None:
            return (st.epoch, st.sync_seq, "untrusted-membership")
        revision = max(revision, changed)
    return (st.epoch, st.sync_seq if st.unknown_membership else revision, members["signature"])


def _speed_pricing_gen():
    if _pricing is None:
        return None
    try:
        _pricing.current_table()
        return _pricing._GEN
    except Exception:
        return None


def _speed_value_metadata(val):
    """缓存指纹只含实际输出依赖，且与刚生成的值来自同一次计算（按 sid 排序对齐 _speed_session_metadata）。"""
    return tuple(sorted(
        (sid, val["snames"][index], val["pids"][index][0], val["pids"][index][1])
        for index, sid in enumerate(val.get("sids", ()))
    ))


def _speed_session_metadata(con, sids):
    """TTL 到期后仅复核当前轮表引用的会话；不按全库会话数分配大元组。"""
    rows = {}
    ordered = tuple(sorted(set(sids)))
    for offset in range(0, len(ordered), 500):
        part = ordered[offset:offset + 500]
        qm = ",".join("?" * len(part))
        for row in con.execute(
                f"select id,title,project_id,directory from session where id in ({qm})", part):
            sid = row[0]
            pdir = ((row[3] or "") or "").replace("\\", "/").rstrip("/")
            rows[sid] = (sid, ((row[1] or "") or sid)[:120], row[2] or "",
                         pdir.rsplit("/", 1)[-1] if pdir else (row[2] or sid))
    return tuple(rows[sid] for sid in ordered if sid in rows)


def _canon_model_name(existing, candidate):
    """同一模型大小写归一化时的优先展示名判定。
    优先保留含大写字母或大写字符较多者（如 'GLM-5.3' 优于 'glm-5.3'）。"""
    # issue #926 T1：聚合时逐行调用，冷帧里两个入参绝大多数完全相同；同名直接返回，
    # 免掉下面两趟逐字符 isupper 计数（返回值与逐字符判定一致，见 tests/test_canon_model_name.py）
    if existing == candidate:
        return existing or ""
    if not existing:
        return candidate or ""
    if not candidate:
        return existing
    if existing.islower() and not candidate.islower():
        return candidate
    if sum(1 for c in candidate if c.isupper()) > sum(1 for c in existing if c.isupper()):
        return candidate
    return existing


def _project_usage(con, sid, with_models=False):
    """项目累计（v159）：当前会话所属项目（session.project_id，与宿主 --continue 同一
    项目身份）下全部会话的 completed 用量聚合，口径与 session_usage 一致；计入主会话与
    其全部派生会话（parent_id 指向主会话的子代理、辅助对话、Fork 等——比「仅子代理」宽，
    都是本项目的真实消耗）。
    issue #248：宿主 project_id slug 剥非 ASCII（纯中文目录名整段被剥），同父目录多个
    中文项目坍缩共享父目录 project_id。主会话追加归一化目录等值过滤（_norm_path_key），
    碰撞时只统计同目录会话；派生会话经 parent_id 随主会话自动正确。同 project_id 本应
    同目录（worktree 等不同目录 project_id 不同），正常项目数值不变；当前会话 directory
    缺失（锚点为空）时不过滤，保持原全量口径。
    sessions/turns 取实际参与消耗的会话与轮（session_id+turn_id 组合去重）；会话不在
    本地库或无 project_id 时返回 None（渲染端判空不渲染该格）；项目下没有可参与聚合的
    主会话（孤儿项目，或目录锚点过滤后为空）时同样返回 None，不得抛异常（issue #547）。
    with_models（v163）：附按模型明细（v164 起全量降序），轻量行不取。
    name（v229）：启动目录末段作项目名（正反斜杠归一；缺失/根目录为空串，渲染端判空不渲染）。
    v177：按库文件身份 + (project_id, 目录键, with_models) 挂 2s TTL 缓存（同帧同项目
    多会话共享、常驻泵跨帧免重扫；内存库不缓存）；聚合 IN 分片 500/批（老 SQLite <3.32
    变量上限 999，大项目会话数可超）。分片按 session_id 切——同一会话只落一片，distinct
    计数与求和跨片直接累加不重不漏，min/max 取跨片极值。"""
    scope = _FRAME_CONTEXT.get()
    srows_map = scope[3].get("session_rows") if (scope is not None and scope[0] is con) else None
    if srows_map is not None and sid in srows_map:
        srow_cached = srows_map[sid]
        prow = (srow_cached["project_id"], srow_cached["directory"]) if srow_cached is not None else None
    else:
        prow = con.execute(
            "select project_id, directory from session where id=?", (sid,)).fetchone()
    if not prow or not prow[0]:   # 位置取值：con 可能没有 row_factory（远端链复用连接）
        return None
    # v229：项目名=启动目录末段（正反斜杠归一后取末段，Windows 路径在 POSIX 解析也正确）
    pdir = (prow[1] or "").replace("\\", "/").rstrip("/")
    pname = pdir.rsplit("/", 1)[-1] if pdir else ""
    pkey = _norm_path_key(pdir)

    def run():
        # issue #248：复用帧内 _project_members 成员集，避免缓存未命中时重复查询主/子会话。
        all_ids = sorted(_project_members(con, prow[0], pkey)["members"])
        if not all_ids:
            return None
        st = _incr_get(con)
        try:
            st._ensure_all_projects(con)
            completed_ids = [sid for sid in all_ids if sid in st.ap_sess_agg]
            aggs = [st.ap_sess_agg[sid] for sid in completed_ids]
            groups = {}
            names = {}
            rate_out = rate_ms = 0
            for sid in completed_ids:
                for key, value in st.ap_sess_groups[sid].items():
                    acc = groups.setdefault(key, [0] * 6)
                    for i in range(6):
                        acc[i] += value[i]
                for key, name in st.ap_sess_mnames[sid].items():
                    names[key] = _canon_model_name(names.get(key), name)
                rate_out += sum(item[0] for item in st.ap_sess_rate.get(sid, {}).values())
                rate_ms += sum(item[1] for item in st.ap_sess_rate.get(sid, {}).values())
            turns = sum(len({turn or "" for turn in value[0]}) for value in aggs)
            requests = sum(value[1] for value in aggs)
            totals = [sum(value[index] for value in aggs) for index in range(2, 15)]
            started_values = [value[15] for value in aggs if value[15] is not None]
            last_values = [value[16] for value in aggs if value[16] is not None]
            models_acc = {}
            for (m_key, _provider), value in groups.items():
                acc = models_acc.setdefault(m_key, [0, 0])
                acc[0] += value[4]
                acc[1] += value[5]
            models = [{"model": names[key], "requests": models_acc[key][0], "total": models_acc[key][1]}
                      for key in sorted(models_acc)]
            _attach_model_tps(models, {
                key: [sum(st.ap_sess_rate.get(sid, {}).get(key, [0, 0])[0] for sid in completed_ids),
                      sum(st.ap_sess_rate.get(sid, {}).get(key, [0, 0])[1] for sid in completed_ids)]
                for key in models_acc})
            proj_cost = None
            if _pricing is not None:
                try:
                    project_raw = {}
                    for sid in completed_ids:
                        for key, value in st.ap_sess_raw_groups[sid].items():
                            acc = project_raw.setdefault(key, [0, 0, 0, 0])
                            for i in range(4):
                                acc[i] += value[i]
                    canon_groups = [
                        (names[(model or "").lower()], provider) + tuple(project_raw[(model, provider)])
                        for model, provider in sorted(project_raw)]
                    proj_cost, per_cost = _pricing.merge_model_costs(canon_groups)
                    prov_of = {}
                    for model, prov, *_ in canon_groups:
                        prov_of.setdefault(model, prov)
                    prov_n = _provider_counts(canon_groups)
                    for model in models:
                        model["cost_usd"] = per_cost.get(model["model"], 0.0)
                        model["rates"] = _model_rates(model["model"], prov_of.get(model["model"], "")).get("rates")
                        if prov_n.get(model["model"], 0) > 1:
                            model["providers"] = prov_n[model["model"]]
                except Exception:
                    proj_cost = None
            models.sort(key=lambda m: -m["total"])
            # 供应商统计（Usage Inspector 3.1 v711）：增量分支与 SQL fallback 同口径恒下发——
            # 从已取回内存的 ap_sess_raw_groups 键 (model, provider) 派生，零新增 SQL
            proj_groups = [kv for sid2 in completed_ids for kv in st.ap_sess_raw_groups.get(sid2, {})]
            proj_prov_n, proj_prov_unknown = _scope_provider_stats(proj_groups)
            return {
                "sessions": len(aggs), "turns": turns, "requests": requests,
                "input": totals[0], "output": totals[1], "reasoning": totals[2],
                "cache_read": totals[3], "cache_write": totals[4], "total": totals[5],
                "tool_calls": totals[6], "retries": totals[7],
                "started": min(started_values) if started_values else 0,
                "last_at": max(last_values) if last_values else 0,
                "avg_duration_ms": round(totals[9] / totals[10]) if totals[10] else 0,
                "avg_ttft_ms": round(totals[11] / totals[12]) if totals[12] else 0,
                "duration_ms": totals[8],
                "avg_tps": round(rate_out / (rate_ms / 1000), 1) if rate_ms else 0,
                "name": pname, "project_id": prow[0], "directory": prow[1] or "",
                "models": models, "cost_usd": proj_cost,
                "provider_count": proj_prov_n,
                **({"provider_unknown": True} if proj_prov_unknown else {}),
            }
        except (AttributeError, KeyError, TypeError):
            pass
        sessions = turns = requests = input_t = output_t = reasoning = 0
        cache_read = cache_write = total = tool_calls = retries = 0
        started = last_at = None
        # v303 项目级耗时/速度聚合（项目累计 tooltip 四行 KPI 第三/四行）：avg 口径同
        # v300 会话（>0 样本过滤）；总耗时=Σduration_ms（含全部 completed 行，与卡片
        # 「全部请求·含子代理」范围一致）；平均输出速度跨分片累加 _turn_rate 分量后
        # 合成（rated_output/gen_ms 可加和，不能对分片 tps 再平均）。
        dur_sum = dur_pos_sum = dur_pos_n = ttft_pos_sum = ttft_pos_n = 0
        rated_acc = gen_acc = 0
        covers = _provider_first_token_cover_rules(con)
        proj_per_model = {}   # v375 逐模型速度（跨分片累加，main_turn 同口径）
        models_acc = {}
        model_names = {}
        raw_groups = []   # v202 预估费用分组（与 with_models 无关恒产出，轻量行项目格同款）
        for i in range(0, len(all_ids), 500):
            part = all_ids[i:i + 500]
            qm = ",".join("?" * len(part))
            r = con.execute(
                f"""select count(distinct m.session_id),
                           count(distinct m.session_id||'/'||coalesce(m.turn_id,'')), count(*),
                           coalesce(sum(m.input_tokens),0), coalesce(sum(m.output_tokens),0),
                           coalesce(sum(m.reasoning_tokens),0),
                           coalesce(sum(m.cache_read_input_tokens),0),
                           coalesce(sum(m.cache_creation_input_tokens),0),
                           coalesce(sum(m.computed_total_tokens),0),
                           coalesce(sum(m.tool_call_count),0), coalesce(sum(m.retry_count),0),
                           min(m.started_at), max(m.completed_at),
                           coalesce(sum(m.duration_ms),0),
                           sum(case when m.duration_ms > 0 then m.duration_ms end),
                           sum(case when m.duration_ms > 0 then 1 else 0 end),
                           sum(case when m.time_to_first_token_ms > 0 then m.time_to_first_token_ms end),
                           sum(case when m.time_to_first_token_ms > 0 then 1 else 0 end)
                    from model_usage m where m.status='completed' and m.session_id in ({qm})""",
                part).fetchone()
            sessions += r[0]
            turns += r[1] or 0
            requests += r[2]
            input_t += r[3]
            output_t += r[4]
            reasoning += r[5]
            cache_read += r[6]
            cache_write += r[7]
            total += r[8]
            tool_calls += r[9]
            retries += r[10]
            if r[11] is not None and (started is None or r[11] < started):
                started = r[11]
            if r[12] is not None and (last_at is None or r[12] > last_at):
                last_at = r[12]
            dur_sum += r[13] or 0
            dur_pos_sum += r[14] or 0
            dur_pos_n += r[15] or 0
            ttft_pos_sum += r[16] or 0
            ttft_pos_n += r[17] or 0
            tr = _turn_rate(con.execute(
                f"""select output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id
                    from model_usage where status='completed' and (query_source is null or query_source='main_turn')
                    and session_id in ({qm})""", part).fetchall(), covers, proj_per_model)
            rated_acc += tr["rated_output"]
            gen_acc += tr["gen_ms"]
            # v202：模型分组查询从 with_models 分支提为恒跑（费用与模型明细同源一条 SQL），
            # 聚合到 (model_id, provider_id)——同模型不同 provider 牌价不同，费用分组计；
            # v502 起 models_acc 恒累积（缓存键不再分轻/重行，轻量行在出口剥掉 models，
            # v163 契约不变），同帧同项目的轻/重两行只做一次基础聚合
            for mm in con.execute(
                f"""select m.model_id, m.provider_id, count(*),
                           coalesce(sum(m.computed_total_tokens),0),
                           coalesce(sum(m.input_tokens),0), coalesce(sum(m.output_tokens),0),
                           coalesce(sum(m.cache_read_input_tokens),0),
                           coalesce(sum(m.cache_creation_input_tokens),0)
                    from model_usage m where m.status='completed' and m.session_id in ({qm})
                    group by m.model_id, m.provider_id""", part).fetchall():
                raw_m = mm[0] or ""
                m_key = raw_m.lower()
                model_names[m_key] = _canon_model_name(model_names.get(m_key), raw_m)
                acc = models_acc.setdefault(m_key, [0, 0])
                acc[0] += mm[2]
                acc[1] += mm[3]
                raw_groups.append((raw_m, mm[1] or "", mm[4], mm[5], mm[6], mm[7]))
        models = [{"model": model_names[k], "requests": v[0], "total": v[1]}
                  for k, v in models_acc.items()]
        _attach_model_tps(models, proj_per_model)
        # 供应商统计（usage-inspector 3.1）：项目范围去重非空 provider 数 + 未知标记，
        # 从 raw_groups（各分片已取回内存的 (model, provider) 分组）派生，不新增 SQL；
        # raw_groups 与 with_models/价表无关恒产出，provider_count 恒下发（轻量行浅拷贝自动保留）。
        proj_prov_n, proj_prov_unknown = _scope_provider_stats(raw_groups)
        if _pricing is not None:
            try:
                canon_groups = [(model_names[(m or "").lower()], prov, inp, out, cr, cw)
                                for m, prov, inp, out, cr, cw in raw_groups]
                proj_cost, per_cost = _pricing.merge_model_costs(canon_groups)
                prov_of = {}
                for model, prov, *_ in canon_groups:
                    prov_of.setdefault(model, prov)
                prov_n = _provider_counts(canon_groups)
                for m in models:
                    m["cost_usd"] = per_cost.get(m["model"], 0.0)
                    m["rates"] = _model_rates(m["model"], prov_of.get(m["model"], "")).get("rates")
                    if prov_n.get(m["model"], 0) > 1:
                        m["providers"] = prov_n[m["model"]]
            except Exception:
                proj_cost = None   # 费用失败不拖垮项目聚合（可选增强字段口径）
        else:
            proj_cost = None
        models.sort(key=lambda m: -m["total"])
        return {
            "sessions": sessions, "turns": turns, "requests": requests,
            "input": input_t, "output": output_t, "reasoning": reasoning,
            "cache_read": cache_read, "cache_write": cache_write, "total": total,
            "tool_calls": tool_calls, "retries": retries,
            "started": started or 0, "last_at": last_at or 0,
            # v303 可选增强字段：消费端按 >0 门控，旧缓存/失败自然降级不伪造
            "avg_duration_ms": round(dur_pos_sum / dur_pos_n) if dur_pos_n else 0,
            "avg_ttft_ms": round(ttft_pos_sum / ttft_pos_n) if ttft_pos_n else 0,
            "duration_ms": dur_sum,
            "avg_tps": round(rated_acc / (gen_acc / 1000), 1) if gen_acc else 0,
            "name": pname,
            "project_id": prow[0], "directory": prow[1] or "",
            "models": models,
            # 供应商统计（usage-inspector 3.1）：项目范围去重非空 provider 数；
            # unknown 仅在存在空/NULL provider 分组时下发 True，全部有值省键
            "provider_count": proj_prov_n,
            **({"provider_unknown": True} if proj_prov_unknown else {}),
            # None（价表模块缺失）→ JSON null，消费端按缺字段口径隐藏
            "cost_usd": proj_cost,
        }

    dbkey = _db_cache_key(con)
    if dbkey is None:   # 内存库（database_list 的 file 列为空的连接）：不缓存，就地聚合
        val = run()
    else:
        # 缓存键带 pkey：同 project_id 的碰撞项目（issue #248）各自目录结果不同，不得互串。
        # v502：键不再含 with_models 位——轻量行与详细行复用同一次基础计算（同帧「最新会话
        # 详细行 + 池内同项目轻量行」原先按两个键各做一次全量聚合），轻量行在出口剥掉 models。
        val = _cached_project(dbkey, (prow[0], pkey), run, con)
    if val is None:
        # issue #547：项目下没有可参与聚合的主会话（只剩子代理，或目录锚点过滤后为空）时
        # run() 无聚合对象，返回 None 由渲染端按缺字段降级。此前直接进 _project_light(None)
        # 抛 TypeError，整帧快照变成 {"error": …}，状态条除实时速度外全部为 0。
        return None
    return val if with_models else _project_light(val)


def _project_light(val):
    """项目轻量行（with_models=False）：完整聚合的浅拷贝、models 恒 []（v163 契约——轻量行
    项目格不带模型明细）。浅拷贝使调用方拿到独立字典，不共享缓存值的 models 键引用。"""
    light = dict(val)
    light["models"] = []
    return light


_ALLPROJ_CACHE_KEY = ("__all_projects__",)   # _PROJ_CACHE 内的全局聚合专属键（project_id 均为宿主 slug，不撞）
_ALLPROJ_MAX_PROJECTS = 500   # 项目明细条目上限（totals 恒为全量真值，超出置 projects_truncated）


def _all_projects_usage(con):
    """全部项目聚合（v331）：本地统计数据源所有项目的
    completed 请求累计——全局 KPI + 按项目明细 + 按模型全局明细，供项目累计 Tooltip
    「全部项目」Tab。归属单元=会话：派生会话沿 parent_id 链上行取根会话的项目身份
    （环守卫、父缺失按自身）；项目键=(project_id, 归一化目录) 与 _project_usage 的
    issue #248 语义一致（碰撞项目互不混入）；project_id 为空或会话已删的请求单列
    未归属桶（unattributed），保证 totals==Σ projects 对账恒成立。每条请求只经其
    会话参与一次统计，主会话/子代理不重复计入。缓存复用 _cached_project（水位/2s TTL
    同款，实测 2.6GB 库 ~210ms/次、载荷 ~6KB，仅水位变化帧重算）；任何列漂移抛
    sqlite3.Error 由调用方按可选增强降级省略。"""
    def run():
        st = _incr_get(con)
        if st is not None:
            return st.get_all_projects(con)
        sess = {}
        for r in con.execute("select id, project_id, directory, parent_id from session"):
            sess[r[0]] = (r[1] or "", r[2] or "", r[3])
        proj_of = {}   # sid -> (key, name, directory, unattributed)
        meta = {}      # key -> (name, directory, unattributed)（同键多会话同值，setdefault 幂等）
        for sid, (pid, pdir, _parent) in sess.items():
            cur, seen = sid, set()
            while True:   # 派生会话沿 parent 链上行取根。环守卫只保证终止（宿主数据损坏
                # 防御）：环上各起点的"根"互不相同，归属可能错位但不死循环、账本仍恒成立
                nxt = sess[cur][2]
                if not nxt or nxt in seen or nxt not in sess:
                    break
                seen.add(cur)
                cur = nxt
            rpid, rdir = sess[cur][0], sess[cur][1]
            if not rpid:
                # project_id 为空（含带目录的）：目录不足以安全归属（宿主正常会话恒有
                # project_id，缺失即数据残缺）——全部并入单一未归属桶，不按目录拆多桶
                proj_of[sid] = (("", ""), "", "", True)
                meta.setdefault(("", ""), ("", "", True))
                continue
            rdir_n = rdir.replace("\\", "/").rstrip("/")
            name = rdir_n.rsplit("/", 1)[-1] if rdir_n else ""
            proj_of[sid] = ((rpid, _norm_path_key(rdir_n)), name, rdir_n, False)
            meta.setdefault((rpid, _norm_path_key(rdir_n)), (name, rdir_n, False))

        def key_of(sid):
            hit = proj_of.get(sid)
            # 会话表缺失（session 已删）的请求：未归属桶，不丢也不并入任何项目
            return hit if hit is not None else (("", ""), "", "", True)

        agg = {}      # key -> [sessions,turns,requests,input,output,reasoning,cache_read,
                      #          cache_write,total,tool_calls,retries,dur_sum,dur_pos,dur_n,
                      #          ttft_pos,ttft_n,started,last_at]
        groups = {}   # key -> {(model_lower, provider): [input, output, cache_read, cache_write]}
        mnames = {}   # key -> {model_lower: 规范展示名}
        for r in con.execute(
            """select session_id, count(*), count(distinct coalesce(turn_id,'')),
                      coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                      coalesce(sum(reasoning_tokens),0),
                      coalesce(sum(cache_read_input_tokens),0),
                      coalesce(sum(cache_creation_input_tokens),0),
                      coalesce(sum(computed_total_tokens),0),
                      coalesce(sum(tool_call_count),0), coalesce(sum(retry_count),0),
                      coalesce(sum(duration_ms),0),
                      sum(case when duration_ms > 0 then duration_ms end),
                      sum(case when duration_ms > 0 then 1 else 0 end),
                      sum(case when time_to_first_token_ms > 0 then time_to_first_token_ms end),
                      sum(case when time_to_first_token_ms > 0 then 1 else 0 end),
                      min(started_at), max(completed_at)
               from model_usage where status='completed' group by session_id"""):
            a = agg.setdefault(key_of(r[0])[0], [0] * 16 + [None, None])
            a[0] += 1
            a[1] += r[2] or 0
            a[2] += r[1]
            for i in range(3, 16):
                a[i] += r[i] or 0
            if r[16] is not None and (a[16] is None or r[16] < a[16]):
                a[16] = r[16]
            if r[17] is not None and (a[17] is None or r[17] > a[17]):
                a[17] = r[17]
        # 模型分组（会话粒度取回后按项目分桶）：计价需 (model, provider) × 项目拆分；
        # 全局模型明细与各项目费用同源这条 SQL，不再回表。全局聚合器独立累积——
        # groups/mnames 按项目分桶，未归属桶只是其中一个 key，不能当全局读。
        gnames = {}
        ggroups = {}
        greq = {}
        gtot = {}
        for r in con.execute(
            """select session_id, model_id, provider_id, count(*),
                      coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                      coalesce(sum(cache_read_input_tokens),0),
                      coalesce(sum(cache_creation_input_tokens),0),
                      coalesce(sum(computed_total_tokens),0)
               from model_usage where status='completed'
               group by session_id, model_id, provider_id"""):
            key = key_of(r[0])[0]
            raw_m = r[1] or ""
            m_key = raw_m.lower()
            names = mnames.setdefault(key, {})
            names[m_key] = _canon_model_name(names.get(m_key), raw_m)
            gacc = groups.setdefault(key, {}).setdefault((m_key, r[2] or ""), [0, 0, 0, 0])
            gacc[0] += r[4]
            gacc[1] += r[5]
            gacc[2] += r[6]
            gacc[3] += r[7]
            gnames[m_key] = _canon_model_name(gnames.get(m_key), raw_m)
            gacc_g = ggroups.setdefault((m_key, r[2] or ""), [0, 0, 0, 0])
            for i in range(4):
                gacc_g[i] += r[4 + i]
            greq[m_key] = greq.get(m_key, 0) + r[3]
            gtot[m_key] = gtot.get(m_key, 0) + r[8]
        # 供应商统计（usage-inspector 3.1）：全项目范围去重非空 provider 数 + 未知标记，
        # 从 ggroups 的 (model, provider) 分组键派生（已取回内存，不新增 SQL、与价表无关恒产出）
        ap_prov_n, ap_prov_unknown = _scope_provider_stats(ggroups)
        # 平均输出速度（全局）：Σ有效输出 ÷ Σ有效生成窗口，_project_usage 同源口径
        covers = _provider_first_token_cover_rules(con)
        rate_rows = con.execute(
            """select output_tokens, first_token_at, completed_at, started_at,
                      reasoning_tokens, model_id, provider_id
               from model_usage where status='completed'
                 and (query_source is null or query_source='main_turn')""").fetchall()
        ap_per_model = {}   # v375 逐模型速度（全部项目，main_turn 同口径）
        tr = _turn_rate(rate_rows, covers, ap_per_model)

        def canon_groups(gg, names):
            return [(names[ml], prov, v[0], v[1], v[2], v[3]) for (ml, prov), v in gg.items()]

        def cost_of(key):
            """按 (model, provider) 分组计价；价表缺失/失败返回 None（消费端按缺失降级）"""
            if _pricing is None or not groups.get(key):
                return None
            try:
                return _pricing.merge_model_costs(canon_groups(groups[key], mnames.get(key, {})))[0]
            except Exception:
                return None

        gmodels = [{"model": gnames[ml], "requests": greq[ml], "total": gtot[ml]} for ml in gnames]
        _attach_model_tps(gmodels, ap_per_model)
        g_cost = None
        if _pricing is not None and ggroups:
            try:
                cgs = canon_groups(ggroups, gnames)
                g_cost, per_cost = _pricing.merge_model_costs(cgs)
                prov_of = {}
                for model_name, prov, *_ in cgs:
                    prov_of.setdefault(model_name, prov)
                prov_n = _provider_counts(cgs)
                for m1 in gmodels:
                    m1["cost_usd"] = per_cost.get(m1["model"], 0.0)
                    m1["rates"] = _model_rates(m1["model"], prov_of.get(m1["model"], "")).get("rates")
                    if prov_n.get(m1["model"], 0) > 1:
                        m1["providers"] = prov_n[m1["model"]]
            except Exception:
                g_cost = None   # 计价失败不拖垮明细（cost 字段缺失，消费端显 —，不冒充 0）
        gmodels.sort(key=lambda m1: -m1["total"])

        projects = []
        for key, a in agg.items():
            name, directory, unattr = meta.get(key, ("", "", True))
            projects.append({
                "name": name, "directory": directory, "total": a[8], "requests": a[2],
                "cost_usd": cost_of(key),
                **({"unattributed": True} if unattr else {}),
            })
        projects.sort(key=lambda p: (-p["total"], p["name"], p["directory"]))
        truncated = len(projects) > _ALLPROJ_MAX_PROJECTS

        sessions = turns = requests = total = 0
        input_t = output_t = reasoning = cache_read = cache_write = 0
        tool_calls = retries = dur_sum = dur_pos = dur_n = ttft_pos = ttft_n = 0
        started = last_at = None
        for a in agg.values():
            sessions += a[0]
            turns += a[1]
            requests += a[2]
            input_t += a[3]
            output_t += a[4]
            reasoning += a[5]
            cache_read += a[6]
            cache_write += a[7]
            total += a[8]
            tool_calls += a[9]
            retries += a[10]
            dur_sum += a[11]
            dur_pos += a[12]
            dur_n += a[13]
            ttft_pos += a[14]
            ttft_n += a[15]
            if a[16] is not None and (started is None or a[16] < started):
                started = a[16]
            if a[17] is not None and (last_at is None or a[17] > last_at):
                last_at = a[17]
        out = {
            "sessions": sessions, "turns": turns, "requests": requests,
            "input": input_t, "output": output_t, "reasoning": reasoning,
            "cache_read": cache_read, "cache_write": cache_write, "total": total,
            "tool_calls": tool_calls, "retries": retries,
            "started": started or 0, "last_at": last_at or 0,
            "avg_duration_ms": round(dur_pos / dur_n) if dur_n else 0,
            "avg_ttft_ms": round(ttft_pos / ttft_n) if ttft_n else 0,
            "duration_ms": dur_sum,
            "avg_tps": round(tr["rated_output"] / (tr["gen_ms"] / 1000), 1) if tr["gen_ms"] else 0,
            "models": gmodels,
            # 供应商统计（usage-inspector 3.1）：全项目范围去重非空 provider 数；
            # unknown 仅在存在空/NULL provider 分组时下发 True，全部有值省键
            "provider_count": ap_prov_n,
            **({"provider_unknown": True} if ap_prov_unknown else {}),
            "cost_usd": g_cost,
            "projects": projects[:_ALLPROJ_MAX_PROJECTS],
        }
        if truncated:
            out["projects_truncated"] = True
            out["projects_total"] = len(projects)   # 截断前的真实项目数（明细表提示用）
        return out

    def compute():   # 规则 27：真算出口统一换代 rev（_cached_project 命中时不经过这里）
        val = run()
        _rev_new("all_projects", val)
        return val

    dbkey = _db_cache_key(con)
    if dbkey is None:   # 内存库（测试夹具）：不缓存，就地聚合
        return compute()
    return _cached_project(dbkey, _ALLPROJ_CACHE_KEY, compute, con)


def _all_projects_usage_safe(con):
    """可选增强字段统一入口：查询失败/旧库缺列/无本地连接返回 None（渲染端判空显
    「暂不可用」），不拖垮整帧快照；捕获面与 _speed_history_safe 同款（含 TypeError 等
    数据形状异常）。失败只损失本帧该字段，水位缓存未命中下一帧自然重试。"""
    if con is None:
        return None
    try:
        return _all_projects_usage(con)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError, AttributeError):
        return None


# ---------- 受管 worktree----------
# ZCode 受管 worktree 只是会话 cwd，布局固定 <数据根>/.zcode/worktrees/<4位hex bucket>/<源仓库名>
# （宿主 managed-worktree/layout.ts 同规则）。根候选见 _managed_worktree_roots：当前数据根优先，
# 其次主目录根。快照只给路径与创建记录（cwd/root/bucket/name/ref/sha），分支名由主进程既有 git
# 查询（fs.watch 60s 防抖与点击刷新触发）按覆写路径实时给出。
_MANAGED_WT_BUCKET_RE = re.compile(r"[0-9a-f]{4}")
_WT_FACT_CACHE = {}      # sid → 事实 dict（受管）或 None（已判定非受管）
_WT_FACT_CACHE_CAP = 512


def _managed_worktree_roots(env=None, home=None):
    """受管 worktree 根候选（realpath 归一、去重，当前数据根在前）。
    数据根与 resolve_db_path 第 3 级同序（setting.json 的 dataBaseDir 优先、否则 ZCODE_DATA_BASE_DIR、
    都没有即主目录）：桌面端把数据目录迁到别处时，是在拉起 agent 子进程那一刻才注入该 env（宿主
    desktopRuntimeEnv），主进程自身环境里没有；本查询链由主进程拉起，只读 env 会把根错判到主目录
    （v445 修复）。数据根不在主目录时再补主目录根——迁移数据目录之前建的受管 worktree 留在原地
    （宿主 copyDataDirectory 只搬 .zcode/v2，任务 cwd 创建后固定），只认当前数据根会漏认它们。"""
    env = os.environ if env is None else env
    home = Path(Path.home() if home is None else home)
    base = _data_base_dir(env, home)
    roots = []
    for candidate in ([base] if base else []) + [str(home)]:
        try:
            root = Path(os.path.realpath(str(Path(candidate) / ".zcode" / "worktrees")))
        except OSError:
            continue
        if root not in roots:
            roots.append(root)
    return roots


def _worktree_fact(directory):
    """会话目录 → 受管 worktree 路径事实；非受管布局返回 None。
    只做纯路径布局匹配（宿主 parseManagedWorktreePath 同规则：realpath 归一 + 前缀 + 两级
    结构），不读 .git、不执行 git；目录已删除照常报告（realpath 宽容），降级交渲染端。"""
    directory = str(directory or "").strip()
    if not directory:
        return None
    try:
        real_dir = Path(os.path.realpath(directory))
    except OSError:
        return None
    for root in _managed_worktree_roots():
        try:
            rel = real_dir.relative_to(root)
        except ValueError:
            continue
        parts = rel.parts
        if len(parts) < 2 or not _MANAGED_WT_BUCKET_RE.fullmatch(parts[0]):
            continue
        return {"cwd": str(real_dir), "root": str(root / parts[0] / parts[1]),
                "bucket": parts[0], "name": parts[1]}
    return None


def _worktree_origin(con, sid):
    """创建记录的起点与时刻（首轮 worktree_creation timeline part 的 ref/sha/time.start）；
    缺 part/解析失败返回 (None, None, None)。detached 默认创建时 ref 为 null（宿主 §6.2），
    属正常形状。LIKE 预滤会命中正文同字面量的行，按时间序取第一条真正含 worktreeCreation
    的（损坏 JSON 跳过继续，不让单条坏 part 炸掉起点，更不遮蔽其后真实创建记录）。"""
    try:
        rows = con.execute(
            "select data from part where session_id=? and data like ? order by time_created",
            (sid, '%"timelineType":"worktree_creation"%')).fetchall()
    except sqlite3.Error:
        return None, None, None
    for row in rows or []:
        try:
            data = json.loads(row[0]) or {}
            fact = data.get("worktreeCreation") or {}
        except Exception:
            continue   # LIKE 假命中或损坏行：跳过看下一条
        if fact:
            start = (data.get("time") or {}).get("start")   # time 是 part 信封层字段（宿主 §6.6.4）
            # 数值守卫：布尔/非数值/超出 1970~2100 量级的一律 None（畸形 part 不伪造时刻）
            if isinstance(start, (int, float)) and not isinstance(start, bool) and 0 < start < 4102444800000:
                created = int(start)
            else:
                created = None
            return fact.get("ref") or None, fact.get("sha") or None, created
    return None, None, None


def _worktree_source_root(root):
    """受管 worktree 的源仓库路径（读 <root>/.git 链接文件上溯两级）；非链接/读失败
    返回 None（fail-soft，展示行隐藏）。链接文件形如 `gitdir: <sourceRoot>/.git/worktrees/<id>`。
    与宿主 trust-identity 解析的有意从简：不解析相对 gitdir、不做 realpath 与 admin/gitdir
    回链校验——仅用于 tooltip 展示，不做任何授权判定。"""
    try:
        git_path = Path(root) / ".git"
        if not git_path.is_file():
            return None
        text = git_path.read_text(encoding="utf-8", errors="replace").strip()
        if not text.startswith("gitdir:"):
            return None
        gitdir = Path(text.split(":", 1)[1].strip())
        if gitdir.parent.name != "worktrees" or gitdir.parent.parent.name != ".git":
            return None
        return str(gitdir.parent.parent.parent)
    except OSError:
        return None


def _worktree_facts(con, sids):
    """force_sid → 受管 worktree 事实映射；无命中返回 None（快照省略字段，不是空对象）。"""
    out = {}
    for sid in sids:
        if sid in _WT_FACT_CACHE:
            fact = _WT_FACT_CACHE[sid]
            if fact is None:
                continue
            if fact["ref"] is None and fact["sha"] is None and fact.get("created") is None:
                # 起点「未决」：worktree_creation part 实测比 session 行晚 ~1.2s 落库，
                # 首见帧可能缓存到空起点；命中也重查，拿到即随缓存对象更新转已决
                #（sha 非空即已决，detached 默认形状 ref=null/sha=有值）。全 detached 且无
                # part 记录的会话会每帧重查一次（索引范围扫描该 sid 全部 part 行，节流帧下可接受）。
                ref, sha, created = _worktree_origin(con, sid)
                if ref is not None or sha is not None or created is not None:
                    fact["ref"], fact["sha"], fact["created"] = ref, sha, created
            out[sid] = fact
            continue
        try:
            row = con.execute("select directory from session where id=?", (sid,)).fetchone()
        except sqlite3.Error:
            row = None
        directory = str(row[0]).strip() if row and row[0] else ""
        if not directory:
            continue   # 行未落库/目录为空：不缓存（下一帧自然重查），与确认非受管分开
        fact = _worktree_fact(directory)
        if len(_WT_FACT_CACHE) >= _WT_FACT_CACHE_CAP:
            _WT_FACT_CACHE.clear()
        _WT_FACT_CACHE[sid] = fact   # None = 已判定非受管（负缓存）；受管事实连同起点一起入缓存
        if fact is None:
            continue
        fact["ref"], fact["sha"], fact["created"] = _worktree_origin(con, sid)
        fact["sourceRoot"] = _worktree_source_root(fact["root"])
        out[sid] = fact
    return out or None


def _worktree_facts_safe(con, sids):
    """同 _all_projects_usage_safe 口径：任何异常静默省略，不拖垮整帧。"""
    if con is None or not sids:
        return None
    try:
        return _worktree_facts(con, sids)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError,
            AttributeError, OSError):
        return None


def _session_compactions_uncached(con, sids):
    """v421：会话压缩边界表（快照顶层 compactions，{sid: [{ts,b,a,cr,cw,out,dur,alt}]}）——
    宿主时间线「上下文已压缩」分隔线统计标注的数据源。model_usage 的 query_source='compact'
    行=宿主压缩总结请求，成功一次即时间线上一条 success 分隔线，按 started_at 序与 DOM 里
    第 k 条分隔线一一对应（数组序即压缩序号，消费端「第 N 次」由此直读）。ts=compact 行
    完成时刻（分隔线变 success 的秒级近似）；b/a=压缩前末条 / 压缩后首条已完成 main_turn
    的 input（input>0 守卫剔除零值空行，2026-11-21 实测压缩点紧邻存在 input=0 的 completed
    行）。与宿主 marker 载荷的 tokensBefore/tokensAfter 同义但口径为插件 ctx 口径（a 含
    system+工具模式），渲染端不冒充宿主数字。cr/cw=压缩后首请求的缓存读取/创建——压缩冲掉
    前缀缓存，该请求的缓存构成即「压缩后首请求付出多少未缓存输入」的直接读数，命中率由
    消费端按 cr/a 计算。v428：out/dur=compact 行自身 output_tokens（摘要写入长度）与
    completed_at−started_at（压缩耗时，完成时刻缺失时 0，消费端省略）；alt=压缩执行模型
    与压缩后首请求模型不同才带的模型名（多模型会话的「由 X 执行」，同模型/无法比对省略）。
    无 compact 行的会话不进映射；查询走 model_usage_query_source_idx，每帧成本可忽略。"""
    out = {}
    st = _incr_get(con)
    skip_set = st.ap_compact_sids if (st is not None and "all_projects" in st.ready) else None
    for sid in sids:
        if skip_set is not None and sid not in skip_set:
            continue
        rows = con.execute(
            """select started_at, completed_at, coalesce(output_tokens,0), coalesce(model_id,'')
               from model_usage
               where session_id=? and query_source='compact' and status='completed'
               order by started_at limit 24""",
            (sid,),
        ).fetchall()
        if not rows:
            continue
        recs = []
        for started_at, completed_at, c_out, c_model in rows:
            done_at = completed_at or started_at or 0
            rec = {"ts": done_at, "out": c_out or 0,
                   "dur": max(0, int(done_at - (started_at or 0)))}
            before = con.execute(
                """select input_tokens from model_usage
                   where session_id=? and status='completed' and input_tokens>0
                     and (query_source is null or query_source='main_turn') and started_at<?
                   order by started_at desc limit 1""",
                (sid, started_at),
            ).fetchone()
            after = con.execute(
                """select input_tokens, coalesce(cache_read_input_tokens,0),
                          coalesce(cache_creation_input_tokens,0), coalesce(model_id,'')
                   from model_usage
                   where session_id=? and status='completed' and input_tokens>0
                     and (query_source is null or query_source='main_turn') and started_at>?
                   order by started_at limit 1""",
                (sid, done_at),   # v433：completed_at 缺失时随 done_at 用 started_at 兜底（防窗口塌陷到 >0）
            ).fetchone()
            if before and before[0]:
                rec["b"] = before[0]
            if after and after[0]:
                rec["a"] = after[0]
                rec["cr"] = after[1]
                rec["cw"] = after[2]
                if c_model and after[3] and c_model != after[3]:
                    rec["alt"] = c_model
            recs.append(rec)
        out[sid] = recs
    return out or None


_COMPACT_CACHE = {}


def _session_compactions(con, sids):
    out = {}
    missing = []
    revisions = {}
    dbkey = _db_cache_key(con)
    st = _incr_get(con) if dbkey is not None else None
    now_ms = int(time.time() * 1000)
    for sid in sids:
        key = (dbkey, sid)
        rev = ((st.epoch, st.sess_rev.get(sid, 0))
               if st is not None and st.sess_rev_complete else None)
        revisions[sid] = rev
        hit = _COMPACT_CACHE.get(key)
        if (dbkey is not None and rev is not None and hit is not None
                and hit[0] == rev and now_ms - hit[1] < _WM_MAX_AGE_MS):
            if hit[2]:
                out[sid] = hit[2]
        else:
            missing.append(sid)
    for sid, value in (_session_compactions_uncached(con, missing) or {}).items():
        out[sid] = value
    if missing and dbkey is not None:
        after_st = _incr_get(con, force_sync=True)
        if after_st is not None:
            stamp = int(time.time() * 1000)
            for sid in missing:
                rev = revisions[sid]
                after_rev = ((after_st.epoch, after_st.sess_rev.get(sid, 0))
                             if rev is not None and after_st.sess_rev_complete else None)
                if after_rev != rev:
                    continue
                if len(_COMPACT_CACHE) >= 64:
                    _COMPACT_CACHE.clear()
                _COMPACT_CACHE[(dbkey, sid)] = (after_rev, stamp, out.get(sid))
    return ({sid: [dict(rec) for rec in records] for sid, records in out.items()}
            if out else None)


def _session_compactions_safe(con, sids):
    """同 _worktree_facts_safe 口径：任何异常静默省略，不拖垮整帧。"""
    if con is None or not sids:
        return None
    try:
        return _session_compactions(con, sids)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError,
            AttributeError, OSError):
        return None


def range_usage(con, start_ms, end_ms):
    # 末尾三列（reasoning/retry/cache_write）是 v30/v31 追加，CLI 老代码按索引 0-4 取值不受影响
    return con.execute(
        """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                  coalesce(sum(cache_read_input_tokens),0), coalesce(sum(computed_total_tokens),0),
                  coalesce(sum(duration_ms),0), coalesce(sum(reasoning_tokens),0),
                  coalesce(sum(retry_count),0), coalesce(sum(cache_creation_input_tokens),0)
           from model_usage where status='completed' and completed_at between ? and ?""",
        (start_ms, end_ms),
    ).fetchone()


def _today_usage(con, start_ms, end_ms):
    st = _incr_get(con)
    if st is not None and start_ms == st.today_start_ms and end_ms == st.today_end_ms:
        return st.get_today_usage(con)
    # v298.1：补 count(distinct turn_id)（今日轮数，条面今日格「N 轮 · M 次」展示）
    # v301：补今日级平均耗时/平均首字延迟两列（>0 样本过滤，同 v211 本轮 / v300 会话口径；
    # review 修复起两列过滤 main_turn——与 _today_rate 的 avg_tps 同口径，子代理/辅助行
    # 稀释均值会让同卡「平均耗时」与「平均输出速度」不可比）；
    # v302.2：补今日发起过请求的去重会话数与 Σ工具调用数（今日合计 tooltip
    # 行二「请求会话」与模型明细标题行右侧「工具调用 N 次」，同本轮/会话形态）。
    # 旧远端元组按长度守卫降级。
    return con.execute(
        """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                  coalesce(sum(cache_read_input_tokens),0), coalesce(sum(computed_total_tokens),0),
                  coalesce(sum(duration_ms),0), coalesce(sum(reasoning_tokens),0),
                  coalesce(sum(retry_count),0), coalesce(sum(cache_creation_input_tokens),0),
                  min(started_at), max(completed_at),
                  count(distinct turn_id),
                  avg(case when duration_ms > 0 and (query_source is null or query_source='main_turn') then duration_ms end),
                  avg(case when time_to_first_token_ms > 0 and (query_source is null or query_source='main_turn') then time_to_first_token_ms end),
                  count(distinct session_id),
                  coalesce(sum(tool_call_count),0)
           from model_usage where status='completed' and completed_at between ? and ?""",
        (start_ms, end_ms),
    ).fetchone()


def daily_usage(con, days):
    """近 N 天（含今天），按本地日聚合。返回 [(date, row), ...] 旧→新。"""
    out = []
    for i in range(days - 1, -1, -1):
        d0 = _day_start(datetime.now() - timedelta(days=i))
        r = range_usage(con, _epoch_ms(d0), _epoch_ms(d0 + timedelta(days=1)))
        out.append((d0.strftime("%m-%d %a"), r))
    return out


def recent_sessions(con, limit=10):
    return con.execute(
        """select s.id, coalesce(s.title,'(无标题)'), coalesce(s.directory,''),
                  count(m.id), coalesce(sum(m.input_tokens),0), coalesce(sum(m.output_tokens),0),
                  coalesce(sum(m.computed_total_tokens),0), max(m.completed_at)
           from model_usage m left join session s on s.id = m.session_id
           where m.status='completed'
           group by m.session_id order by max(m.completed_at) desc limit ?""",
        (limit,),
    ).fetchall()


def model_usage(con, days=7):
    since = _epoch_ms(datetime.now() - timedelta(days=days))
    return con.execute(
        """select provider_id, model_id, count(*), coalesce(sum(input_tokens),0),
                  coalesce(sum(output_tokens),0), coalesce(sum(computed_total_tokens),0)
           from model_usage where status='completed' and completed_at >= ?
           group by provider_id, model_id order by sum(computed_total_tokens) desc""",
        (since,),
    ).fetchall()


# ---------- 展示 ----------

def render_current(con):
    """当前会话 = _scan_session_ids 最近活跃的会话（普通子代理会话也在候选内；
    工作流 actor 会话 sess_dwf-* 除外——run 进行中多个 actor 轮流活跃且标题是
    run 视角，成为「当前会话」属误报）。"""
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_current(con)
    rows = [r for r in _scan_session_ids(con) if not _is_sub_kind_workflow(r[0])]
    sess, last_at = None, 0
    if rows:
        sid, last_at = max(rows, key=lambda r: r[1])
        sess = con.execute("select * from session where id=?", (sid,)).fetchone()
    lines = []
    if sess is not None:
        u = session_usage(con, sess["id"])
        active = last_at and (int(time.time() * 1000) - last_at) < SESSION_TIMEOUT_MS
        mark = L("🟢 活跃", "🟢 active") if active else L("⚪ 闲置", "⚪ idle")
        lines.append(L(f"■ 当前会话 [{mark}]  ", f"■ Current session [{mark}]  ") + (sess["title"] or ""))
        if sess["directory"]:
            lines.append(L(f"  目录: {sess['directory']}", f"  dir: {sess['directory']}"))
        lines.append(
            L(f"  {u['turns']} 轮 / {u['requests']} 次请求 / {u['tool_calls']} 次工具调用",
              f"  {u['turns']} turns / {u['requests']} requests / {u['tool_calls']} tool calls")
        )
        lines.append(
            L(f"  input {fmt(u['input'])} (其中 cache read {fmt(u['cache_read'])})  "
              f"output {fmt(u['output'])}  合计 {fmt(u['total'])}",
              f"  input {fmt(u['input'])} (incl. cache read {fmt(u['cache_read'])})  "
              f"output {fmt(u['output'])}  total {fmt(u['total'])}")
        )
        lines.append(L(f"  上下文容量 ≈ {fmt(u['last_request_input'])} tokens (最近一次请求输入)",
                       f"  context capacity ≈ {fmt(u['last_request_input'])} tokens (latest request input)"))
        if last_at:
            la = _ts(last_at)
            lines.append(L(f"  最后活动: {la:%H:%M:%S}",
                           f"  last activity: {la:%H:%M:%S}"))
        lines.append("")
    today = range_usage(con, _epoch_ms(_day_start()), _epoch_ms(_day_start() + timedelta(days=1)))
    lines.append(L(f"■ 今日 ({datetime.now():%Y-%m-%d %a})", f"■ Today ({datetime.now():%Y-%m-%d %a})"))
    lines.append(
        L(f"  {today[0]} 次请求  input {fmt(today[1])} (cache read {fmt(today[3])})  "
          f"output {fmt(today[2])}  合计 {fmt(today[4])}",
          f"  {today[0]} requests  input {fmt(today[1])} (cache read {fmt(today[3])})  "
          f"output {fmt(today[2])}  total {fmt(today[4])}")
    )
    return "\n".join(lines)


def render_days(con, days):
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_days(con, days)
    lines = [L(f"■ 近 {days} 天每日用量 (合计=input+output)", f"■ Last {days} days (total=input+output)")]
    for label, r in daily_usage(con, days):
        bar = "█" * max(0, min(30, int(r[4] / 200_000)))
        lines.append(
            L(f"  {label}  {r[0]:>4} 次  in {fmt(r[1]):>8}  out {fmt(r[2]):>7}  合计 {fmt(r[4]):>8}  {bar}",
              f"  {label}  {r[0]:>4} req  in {fmt(r[1]):>8}  out {fmt(r[2]):>7}  total {fmt(r[4]):>8}  {bar}")
        )
    return "\n".join(lines)


def render_sessions(con, limit=10):
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_sessions(con, limit)
    lines = [L(f"■ 最近 {limit} 个会话", f"■ Last {limit} sessions")]
    for sid, title, d, n, inp, outp, total, last in recent_sessions(con, limit):
        t = _ts(last)
        if _LANG == "en" and title == "(无标题)":
            title = "(untitled)"
        dname = d.replace("\\", "/").rsplit("/", 1)[-1] if d else "?"
        lines.append(
            L(f"  {t:%m-%d %H:%M}  {fmt(total):>8}  ({fmt(inp)} in / {fmt(outp)} out, {n} 请求)  ",
              f"  {t:%m-%d %H:%M}  {fmt(total):>8}  ({fmt(inp)} in / {fmt(outp)} out, {n} requests)  ")
            + f"[{dname}]  {title[:32]}  [{sid[:13]}]"
        )
    return "\n".join(lines)


def render_models(con, days=7):
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_models(con, days)
    lines = [L(f"■ 近 {days} 天按模型", f"■ Last {days} days by model")]
    for prov, model, n, inp, outp, total in model_usage(con, days):
        lines.append(
            L(f"  {model:<22} {n:>5} 次  in {fmt(inp):>8}  out {fmt(outp):>7}  合计 {fmt(total):>8}  ({prov})",
              f"  {model:<22} {n:>5} req  in {fmt(inp):>8}  out {fmt(outp):>7}  total {fmt(total):>8}  ({prov})")
        )
    return "\n".join(lines)


# ---------- 工作区报表 ----------
# 口径：主会话 = directory 命中且无父且非 sess_subagent 前缀；子代理按 parent_id 归并去重。
# 子代理会话（sess_subagent_*）的 directory 字段也等于工作区目录，直接按 directory 聚合会把
# 主/子重复计数，必须走 parent_id 归并。报表单连接一次算齐——库实时写入，分次查询之间对不上账。
# 会话迁移过工作区时历史用量全部记在当前目录名下（model_usage 无工作区维度）。

_SUB_PREFIX_LEN = 13   # len("sess_subagent")
# 工作流子代理会话（宿主动态工作流 dwfrun-* 派生，task_type='workflow_child'，
# 规格见 workflow-support.md（git 历史））：与 sess_subagent 同属子代理类——不进主会话池、
# is_sub=true；runId 段可直接前缀匹配（dwfrun-<uuid> 无 `_`，宿主 sanitize 折叠恒等）。
_WF_PREFIX = "sess_dwf-"


_POOL_LAST = [None]   # [0] = (会话列表对象, (latest_sid, ids))：整体替换，见 _recent_pool


def _rank_pool(rows):
    """全库 (sid, max(completed_at)) → (最新会话 id, recent 池 ids)。"""
    ranked = sorted((r for r in rows if not _is_sub_kind_workflow(r[0])),
                    key=lambda r: -r[1])
    latest_sid = ranked[0][0] if ranked else None
    # 池分桶：normal 恒为主会话独占（子代理放进来会挤占主会话 top-6 甚至把主会话
    # 挤出完整快照层——issue #22 症状面）；sess_dwf 与普通子代理同入子代理桶。
    normal = [r for r in ranked if not _is_sub_sid(r[0])][:6]
    suba = sorted((r for r in rows if _is_sub_sid(r[0])),
                  key=lambda r: -r[1])[:6]
    ids = [r[0] for r in normal] + [r[0] for r in suba]
    seen = set()
    ids = [x for x in ids if not (x in seen or seen.add(x))]
    if latest_sid and latest_sid not in ids:
        ids.insert(0, latest_sid)
    return latest_sid, ids


def _recent_pool(con, rows):
    """最新会话与 recent 池分桶，按传入的会话列表对象记忆。
    rows 来自 _scan_session_ids 的聚合缓存：有效期（2s TTL，水位未变时最长 20s）内返回的是同一个
    列表对象，分桶结果必然相同，不必每帧重排全库会话（O(S log S)，会话越多每帧越贵）；缓存重算出
    新的列表对象就重排。所以换池时机与此前逐帧重排完全一致，只是省掉了中间那些重复排序。
    返回的 ids 是副本（snapshot 会往里插 force 会话）。"""
    slot = _POOL_LAST[0]
    if slot is not None and slot[0] is rows:
        return slot[1][0], list(slot[1][1])
    hit = _rank_pool(rows)
    _POOL_LAST[0] = (rows, hit)
    return hit[0], list(hit[1])


def _is_sub_sid(sid):
    """子代理类会话判定：普通子代理（sess_subagent_*）+ 工作流 actor（sess_dwf-*）。"""
    s = str(sid)
    return s.startswith("sess_subagent") or s.startswith(_WF_PREFIX)


def _sub_kind_of(sid):
    """子代理类细分（快照行 sub_kind 字段）：agent=普通子代理 / workflow=工作流 actor / 空串。"""
    s = str(sid)
    if s.startswith("sess_subagent"):
        return "agent"
    if s.startswith(_WF_PREFIX):
        return "workflow"
    return ""


def _is_sub_kind_workflow(sid):
    """仅工作流 actor 会话判定：普通子代理（sess_subagent_*）保持既有候选语义，
    sess_dwf-* 从 latest/current 候选排除（run 进行中多个 actor 轮流活跃且标题是
    run 视角，成为「当前会话」属误报）。"""
    return str(sid).startswith(_WF_PREFIX)


def _usage_rows(con, sids):
    """一批会话的 completed 用量（口径与 session_usage 一致），返回 session_id → row。"""
    qm = ",".join("?" * len(sids))
    per = {}
    for r in con.execute(
        f"""select session_id, count(*) n,
                   coalesce(sum(input_tokens),0) inp, coalesce(sum(output_tokens),0) outp,
                   coalesce(sum(reasoning_tokens),0) reas,
                   coalesce(sum(cache_read_input_tokens),0) crd,
                   coalesce(sum(computed_total_tokens),0) tot,
                   min(completed_at) first_at, max(completed_at) last_at
            from model_usage where status='completed' and session_id in ({qm})
            group by session_id""", sids):
        per[r["session_id"]] = r
    return per


def _match_workspaces(con, pattern):
    """工作区目录匹配：子串（SQLite LIKE 对 ASCII 大小写不敏感）或单词首字母缩写
    （abc → **A**pple **B**anana **C**herry）。用户对工作区的称呼常是缩写而非子串。
    返回 [(directory, 会话数)]，按会话数降序。"""
    pat = pattern.lower()
    out = []
    for d, n in con.execute(
            "select directory, count(*) n from session group by directory order by n desc"):
        if pat in d.lower():
            out.append((d, n))
            continue
        initials = "".join(w[0] for w in re.split(r"[^A-Za-z0-9]+", d) if w).lower()
        if len(pat) >= 2 and pat in initials:
            out.append((d, n))
    return out


def render_workspace(con, pattern, top=15):
    """workspace:<目录关键词>：按工作区聚合主会话+子代理，含按会话与按模型两张明细。"""
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_workspace(con, pattern, top)
    pattern = (pattern or "").strip()
    dirs = _match_workspaces(con, pattern) if pattern else []
    if not dirs:
        lines = [L(f"未找到目录含 {pattern!r} 的工作区。现有工作区（按会话数前 10）：",
                   f"No workspace with directory matching {pattern!r}. Existing workspaces (top 10 by sessions):")]
        for d, n in con.execute(
                "select directory, count(*) n from session group by directory order by n desc limit 10"):
            lines.append(f"  {n:>4}  {d}")
        return "\n".join(lines)

    dir_names = [d for d, _ in dirs]
    qd = ",".join("?" * len(dir_names))
    mains = con.execute(
        f"""select id, title, time_created from session
           where directory in ({qd}) and parent_id is null and substr(id,1,{_SUB_PREFIX_LEN})!='sess_subagent'
           order by time_created""", dir_names).fetchall()
    main_ids = [r["id"] for r in mains]
    subs = []
    if main_ids:
        qm = ",".join("?" * len(main_ids))
        subs = con.execute(
            f"select id, title, parent_id from session where parent_id in ({qm})", main_ids).fetchall()
    all_ids = list(dict.fromkeys(main_ids + [r["id"] for r in subs]))
    per = _usage_rows(con, all_ids) if all_ids else {}
    qm = ",".join("?" * len(all_ids))
    models = con.execute(
        f"""select model_id, count(*) n,
                   coalesce(sum(input_tokens),0) inp, coalesce(sum(output_tokens),0) outp,
                   coalesce(sum(computed_total_tokens),0) tot
            from model_usage where status='completed' and session_id in ({qm})
            group by model_id order by tot desc""", all_ids).fetchall() if all_ids else []

    def agg(ids):
        rows = [per[i] for i in ids if i in per]
        return {k: sum(r[k] for r in rows)
                for k in ("n", "inp", "outp", "reas", "crd", "tot")}

    sub_of = {}
    for s in subs:
        sub_of.setdefault(s["parent_id"], []).append(s["id"])
    sub_ids = [i for ids in sub_of.values() for i in ids]
    tm, ts, ta = agg(main_ids), agg(sub_ids), agg(all_ids)

    if len(dirs) == 1:
        lines = [L(f"■ 工作区 {dirs[0][0]}", f"■ Workspace {dirs[0][0]}")]
    else:
        lines = [L(f"■ 工作区（匹配 {pattern!r}，命中 {len(dirs)} 个）",
                   f"■ Workspaces matching {pattern!r} ({len(dirs)} dirs)")]
        for d, n in dirs[:5]:
            lines.append(f"  {n:>4}  {d}")
    if not per:
        lines.append(L("该工作区暂无 completed 请求。", "No completed requests in this workspace yet."))
        return "\n".join(lines)
    firsts = [r["first_at"] for r in per.values() if r["first_at"]]
    lasts = [r["last_at"] for r in per.values() if r["last_at"]]
    lines.append(L(
        f"主会话 {len(main_ids)} 个（其中无请求 {len(main_ids) - len([i for i in main_ids if i in per])} 个）"
        f" + 子代理 {len(subs)} 个 ｜ "
        f"{_ts(min(firsts)):%m-%d %H:%M} ~ {_ts(max(lasts)):%m-%d %H:%M}",
        f"{len(main_ids)} main sessions ({len(main_ids) - len([i for i in main_ids if i in per])} without requests)"
        f" + {len(subs)} subagents ｜ {_ts(min(firsts)):%m-%d %H:%M} ~ {_ts(max(lasts)):%m-%d %H:%M}"))
    lines.append(L(
        f"请求 {ta['n']:,}（主 {tm['n']:,} / 子 {ts['n']:,}）  "
        f"input {ta['inp']:,}（缓存读 {ta['crd']:,}）  "
        f"output {ta['outp']:,}（含 reasoning {ta['reas']:,}）",
        f"{ta['n']:,} requests (main {tm['n']:,} / sub {ts['n']:,})  "
        f"input {ta['inp']:,} (cache-read {ta['crd']:,})  "
        f"output {ta['outp']:,} (incl. reasoning {ta['reas']:,})"))
    lines.append(L(
        f"合计（=input+output，缓存读已含在 input 内） {ta['tot']:,}",
        f"Total (=input+output; cache-read already inside input) {ta['tot']:,}"))

    ranked = []
    for m in mains:
        if m["id"] in per:
            su = agg(sub_of.get(m["id"], []))
            ranked.append((m, per[m["id"]], su))
    ranked.sort(key=lambda x: -(x[1]["tot"] + x[2]["tot"]))
    lines.append(L(f"■ 按会话（含其子代理，按含子合计降序，前 {top}）",
                   f"■ By session (incl. subagents, top {top} by combined total)"))
    for m, u, su in ranked[:top]:
        nsub = len(sub_of.get(m["id"], []))
        subtxt = (L(f" +子{nsub}个 {su['tot']:,}", f" +{nsub} sub {su['tot']:,}") if nsub else "")
        t = (m["title"] or L("(无标题)", "(untitled)")).replace("\n", " ")
        lines.append(
            f"  {_ts(u['last_at']):%m-%d %H:%M}  {u['n']:,}req  in {u['inp']:,}  out {u['outp']:,}  "
            f"{L('合计', 'total')} {u['tot']:,}{subtxt}  {t[:26]}")
    if len(ranked) > top:
        rest = agg([m["id"] for m, _, _ in ranked[top:]])
        lines.append(L(f"  （另有 {len(ranked) - top} 个会话 合计 {rest['tot']:,}）",
                       f"  (…plus {len(ranked) - top} sessions totalling {rest['tot']:,})"))

    lines.append(L("■ 按模型", "■ By model"))
    for r in models:
        lines.append(
            f"  {r['model_id']:<24} {r['n']:,}req  in {r['inp']:,}  out {r['outp']:,}  "
            f"{L('合计', 'total')} {r['tot']:,}")
    return "\n".join(lines)


# ---------- 机器可读快照（悬浮条数据源） ----------


def _prompt_matches(title, prompt):
    """子会话 title 是否为 Agent part prompt 的截断头（ZCode 规则：prompt 前 57 字符 + "..."）。"""
    t = (title or "").strip()
    if not t or not prompt:
        return False
    if t.endswith("..."):
        base = t[:-3]
        return len(base) >= 15 and prompt.startswith(base)
    return prompt.startswith(t)


def _bucket_sub_model_gen(sid_model_gen):
    """把父快照平面 (session_id, lower_model) 速率表按会话归桶一次。"""
    by_sid = {}
    for (child_sid, model_key), rate_parts in sid_model_gen.items():
        by_sid.setdefault(child_sid, {})[model_key] = rate_parts
    return by_sid


# 任务名解析缓存（serve 常驻进程内）：like 扫描父会话全部 part 的 data（本会话可达
# 2456 行大 JSON，实测 29ms/次，泵 1.5s 拉一次全付）。失效键 = 父会话 part 的
# 行数+最新 time_updated（索引聚合，<1ms）；普通消息 part 新增也会失效，宁多算不漏算。
_TASK_CACHE = {}
_TASK_AT = {}                  # sid → 上次实际扫描时刻（规则 15 的最小重扫间隔判定）
_TASK_RESCAN_MS = 3000         # 快照热路径最小重扫间隔：任务名最长陈旧 3s


def _sub_item(con, r, sub_tasks, sub_gen, sub_timing=None, sid_model_gen=None, cost_rows=None):
    """sub.list 单项（v217 统一浮层任务页）：基础聚合 + 可选每任务模型明细/费用。
    模型明细按子会话 id 分组查询（与 _session_models_cost 同构口径）；价表缺失
    或分组为空时字段省略，消费端按缺省处理不造零值。
    sid_model_gen（当前子会话的小写模型 → [rated_output, gen_ms]）可选：挂 avg_tps 供模型明细平均速度列。
    cost_rows（WP5.2）可选：_sub_models_cost_rows 已批取的本会话分组行，后处理走
    _models_cost_from_rows 免去单会话查询；缺省 None 保持逐任务查询路径不变。"""
    t = sub_timing.get(r[0]) or [0, 0, 0, 0, 0, set()]
    item = {"sid": r[0], "agent": r[1], "title": r[2], "task": sub_tasks.get(r[0], ""),
            "requests": r[3], "total": r[4],
            "input": r[5], "output": r[6], "cache_read": r[7], "reasoning": r[8],
            "cache_write": r[9], "last": (r[10] or 0), "started": (r[12] or 0),
            "tps_avg": _rated_tps(*sub_gen.get(r[0], [0, 0])),
            # 工作流支持：速率聚合分量原样下发，渲染端对
            # run 内多 actor 求 Σout ÷ Σgen 加权（不能对各 tps_avg 平均）；旧快照缺字段
            # 消费端按缺失降级为不显速率。
            "tps_out": sub_gen.get(r[0], [0, 0])[0],
            "tps_gen": sub_gen.get(r[0], [0, 0])[1],
            # v304 单任务耗时/轮数（该子会话真实聚合，>0 门控降级同上）
            "avg_duration_ms": round(t[1] / t[2]) if t[2] else 0,
            "avg_ttft_ms": round(t[3] / t[4]) if t[4] else 0,
            "duration_ms": t[0],
            "turns": len(t[5]),
            "active": bool(r[10] and int(time.time() * 1000) - r[10] < 30000)}
    item_model_gen = sid_model_gen if sid_model_gen is not None else None
    if cost_rows is None:
        m1, c1 = _scope_models_cost(con, "session_id=?", (r[0],), item_model_gen)
    else:
        # WP5.2：行已由 _sub_models_cost_rows 批取，免单会话查询；后处理异常再回退
        # 逐任务路径，字段省略语义（价表缺失/分组为空/计价失败）逐字保持
        try:
            m1, c1 = _models_cost_from_rows(cost_rows, item_model_gen)
        except Exception:
            m1, c1 = _scope_models_cost(con, "session_id=?", (r[0],), item_model_gen)
    if c1 is not None:
        item["cost_usd"] = c1
    if m1:
        item["models"] = m1
    return item


# WP5.2：sub.list 逐任务费用批取的分片上限。SQLite 绑定变量默认上限 999
# （SQLITE_MAX_VARIABLE_NUMBER，3.32 起默认更高），500/片留足余量且片数可预期：
# 1,440 任务=3 片（500/500/440），单语句有界。
_SUB_COST_BATCH = 500


def _sub_models_cost_rows(con, sids):
    """sub.list 逐任务模型/费用的批取（WP5.2）：
    N 条单会话 GROUP BY 合并为 ⌈N/_SUB_COST_BATCH⌉ 条 IN 查询。过滤条件与原单任务
    路径逐字一致（status='completed' and session_id in (…)，不过滤 query_source——
    与父级汇总的 query_source in ('subagent','workflow_child') 条件差异属既有口径，
    本批不统一、不改任何数字，留待维护者决策）。行序等价性：GROUP BY 键以 session_id
    打头，SQLite 按分组键升序输出（EXPLAIN QUERY PLAN 走临时 B 树排序；命中索引时也按
    索引序），片内每会话的行序=按 (model_id, provider_id) 升序，与原单会话查询
    （group by model_id, provider_id）一致——_models_cost_from_rows 的插入序、稳定排序
    平局与计价求和顺序逐字不变。返回 (会话id→分组行列表, 失败会话集合)：某片查询抛错
    只记该片 id，调用方对失败会话回退逐任务 _scope_models_cost 路径，单任务隔离语义保持。"""
    if _pricing is None:   # 价表模块缺失（旧运行目录 / 精简包）：字段整体省略，不跑聚合查询（与 _scope_models_cost 的早退同款）
        return {}, set()
    out = {}
    failed = set()
    for i in range(0, len(sids), _SUB_COST_BATCH):
        chunk = sids[i:i + _SUB_COST_BATCH]
        try:
            for r in con.execute(
                f"""select session_id, model_id, provider_id, count(*), coalesce(sum(computed_total_tokens),0),
                           coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                           coalesce(sum(cache_read_input_tokens),0), coalesce(sum(cache_creation_input_tokens),0)
                    from model_usage where status='completed' and session_id in ({','.join('?' * len(chunk))})
                    group by session_id, model_id, provider_id""",
                chunk,
            ):
                out.setdefault(r[0], []).append(r[1:])
        except Exception:
            failed.update(chunk)
    return out, failed


# ---------------------------------------------------------------------------
# Issue #905 第 2 项：Agent 工具 part 行的增量索引。
# _sub_agent_tasks 与 _agent_turn_links 要的只是会话里 data 含 '"tool":"Agent"' 的那几行
# （真实库上正文数百 MB 的会话，命中的只有一两百行、约 1 MB），却各自用 LIKE 把整段正文
# 读一遍——流式期间失效键每 3s 失配一次，单次就是秒级。这里把「哪些行命中」按会话记下来，
# 之后每次只读三块，都不碰其余正文：
#   1. 水位之上新增的行（rowid > 上次水位）：整行 LIKE，口径同全量；
#   2. 已知的命中行：按 rowid 重取 data、再过一次 LIKE。行少而小，取的是当前内容——子代理
#      跑完回写 state.output / metadata 时立刻可见，不靠 time_updated 或规模指纹；
#   3. 会话末尾 _AGENT_PARTS_TAIL 行：兜水位之下的变化（删掉表尾那一行后新行拿到同一个
#      rowid；非命中行被原地改写成命中行）。
# 水位之内的行数或 rowid 和变了（有行被删、整批换行）就退回全量；另外每 _AGENT_PARTS_FORCE_MS
# 做一次全量对账，兜住尾部窗口之外的那两种变化——它们不是宿主写 part 的形态，错误最多存活
# 这么久（与 _AGENT_LINK_FORCE_MS 同纪律）。内存库、桩连接取不到库身份时不留状态、每次
# 全量，与原先一致。水位用 rowid 而不是时间列：rowid 只在插入时分配，而批量落库的会话里
# rowid 序与 time_created 序并不一致。
# ---------------------------------------------------------------------------
_AGENT_PART_LIKE = '"tool":"Agent"'
_AGENT_PARTS_FORCE_MS = 60000      # 全量对账间隔
_AGENT_PARTS_TAIL = 32             # 尾部窗口：会话末尾这么多个 rowid 每次重扫
_AGENT_PARTS_MAX_SESSIONS = 64     # 防长驻膨胀：超了整表清掉（同 _AGENT_LINK_CACHE）
_AGENT_PARTS_MAX_BYTES = 8 * 1024 * 1024   # 单会话命中行正文上限（按字符数计，TEXT 的 len()）；超过则不留索引、每次全量
_AGENT_PARTS = {}                  # (dbkey, sid) -> [命中 rowid 列表, 行数, rowid 和, 水位, 上次全量时刻]


def _agent_part_fetch(con, sid, low, high=None, ids=None):
    """命中 LIKE 的 part 行 [(rowid, time_created, data)]，rowid 升序，取当前内容。
    范围是 (low, high]（high 为 None 不设上界），或者给定的 rowid 列表 ids。
    LIKE 留在 SQL 里：SQLite 的 LIKE 对 ASCII 不分大小写，与消费方原先的写法同口径。
    sqlite3.Error 原样上抛，调用方的失败语义不变。"""
    sql = ("select rowid, time_created, data from part where session_id=?"
           " and data like '%%%s%%'" % _AGENT_PART_LIKE)
    args = [sid]
    if ids is not None:
        sql += " and rowid in (%s)" % ",".join("?" * len(ids))
        args += list(ids)
    else:
        sql += " and rowid>?"
        args.append(low)
        if high is not None:
            sql += " and rowid<=?"
            args.append(high)
    return [(r[0], r[1], r[2]) for r in con.execute(sql + " order by rowid", args)]


def _agent_part_head(con, sid, low, high):
    """会话在 low<rowid<=high 内的行数与 rowid 和：只用得到 rowid，走覆盖索引、不读正文。"""
    row = con.execute("select count(*), coalesce(sum(rowid),0) from part where session_id=?"
                      " and rowid>? and rowid<=?", (sid, low, high)).fetchone()
    return row[0], row[1]


def _agent_part_register(key, rows, head, watermark, at):
    """写入索引状态；命中行正文超过 _AGENT_PARTS_MAX_BYTES 时不留（之后每次全量）。"""
    if len(_AGENT_PARTS) > _AGENT_PARTS_MAX_SESSIONS:
        _AGENT_PARTS.clear()
    if sum(len(r[2]) for r in rows) > _AGENT_PARTS_MAX_BYTES:
        _AGENT_PARTS.pop(key, None)
    else:
        _AGENT_PARTS[key] = [[r[0] for r in rows], head[0], head[1], watermark, at]


def _agent_part_rescan(con, sid, key, high, now):
    """全量扫描 rowid<=high 的命中行并登记状态。"""
    rows = _agent_part_fetch(con, sid, 0, high)
    _agent_part_register(key, rows, _agent_part_head(con, sid, 0, high), high, now)
    return rows


def _agent_part_delta(con, sid, key, state, high):
    """增量：已知命中行 + 水位之上新增的行 + 尾部窗口。水位之内的行数或 rowid 和对不上
    （有行被删、整批换行）返回 None，调用方退回全量。"""
    ids, count, rowid_sum, watermark, at = state
    head = _agent_part_head(con, sid, 0, watermark)
    if head != (count, rowid_sum):
        return None
    found = {}
    for i in range(0, len(ids), _SUB_COST_BATCH):
        for rid, created, data in _agent_part_fetch(con, sid, 0, ids=ids[i:i + _SUB_COST_BATCH]):
            found[rid] = (created, data)
    for rid, created, data in _agent_part_fetch(con, sid, watermark, high):
        found[rid] = (created, data)
    edge = con.execute("select rowid from part where session_id=? and rowid<=?"
                       " order by rowid desc limit 1 offset ?",
                       (sid, watermark, _AGENT_PARTS_TAIL - 1)).fetchone()
    tail_low = edge[0] - 1 if edge is not None else 0   # 不足一个窗口：整个水位以下都算尾部
    if watermark > tail_low:
        for rid, created, data in _agent_part_fetch(con, sid, tail_low, watermark):
            found[rid] = (created, data)
    rows = [(rid, found[rid][0], found[rid][1]) for rid in sorted(found)]
    if high > watermark:   # 新增的那一段单独聚合，水位之内不重复扫
        grown = _agent_part_head(con, sid, watermark, high)
        head = (head[0] + grown[0], head[1] + grown[1])
    _agent_part_register(key, rows, head, high, at)
    return rows


def _agent_part_rows(con, sid):
    """会话 sid 里 data 含 Agent 工具调用的 part 行：[(data, time_created)]，rowid 升序。
    _sub_agent_tasks 与 _agent_turn_links 共用这一份：一次全量两边受益。"""
    dbkey = _db_cache_key(con)
    if dbkey is None:
        return [(data, created) for _rid, created, data in _agent_part_fetch(con, sid, 0)]
    key = (dbkey, sid)
    state = _AGENT_PARTS.get(key)
    now = int(time.time() * 1000)
    high = con.execute("select coalesce(max(rowid),0) from part where session_id=?",
                       (sid,)).fetchone()[0]
    rows = None
    if state is not None and now - state[4] < _AGENT_PARTS_FORCE_MS:
        rows = _agent_part_delta(con, sid, key, state, high)
    if rows is None:
        rows = _agent_part_rescan(con, sid, key, high, now)
    return [(data, created) for _rid, created, data in rows]


def _agent_part_created_key(row):
    """order by time_created 的排序键：NULL 在前、数值在文本前（同 SQLite 升序），类型混排
    也不会在比较时抛错；键相等时保持 rowid 序（sorted 稳定）。"""
    created = row[1]
    if created is None:
        return (0, 0)
    if isinstance(created, (bytes, bytearray)):
        return (3, bytes(created))
    if isinstance(created, str):
        return (2, created)
    return (1, created)


def _sub_agent_tasks(con, sid):
    stamp = con.execute(
        "select count(*), coalesce(max(time_updated),0) from part where session_id=?", (sid,)
    ).fetchone()
    # dwf_actor 新增/改名不动 part：工作流运行中动态创建 actor 且其 ask 完成落库时，
    # 父会话可能无新 part 行——失效键补 dwf_actor 维度（greatest 覆盖纯改名只动
    # time_updated 的形态），旧库无表按 0（同款 fail-closed）。
    try:
        astamp = con.execute(
            """select coalesce(max(max(a.time_created, coalesce(a.time_updated,0))),0)
               from dwf_actor a join session s2 on a.session_id = s2.id where s2.parent_id=?""",
            (sid,)).fetchone()[0]
    except sqlite3.Error:
        astamp = 0
    key = (stamp[0], stamp[1], astamp)
    hit = _TASK_CACHE.get(sid)
    if hit and hit[0] == key:
        return hit[1]
    sub_rows_titles = {r[0]: r[1] for r in con.execute(
        "select id, title from session where parent_id=?", (sid,))}
    agent_parts = []
    for data, _created in sorted(_agent_part_rows(con, sid), key=_agent_part_created_key):
        try:
            o = json.loads(data)
            st = o.get("state") or {}
            inp = st.get("input") or {}
            desc = str(inp.get("description") or "").strip()
            if desc:
                agent_parts.append((desc, str(inp.get("prompt") or "").strip(),
                                    str(st.get("output") or "")))
        except Exception:
            continue   # part.data 解析失败跳过该条，不影响其余
    tasks = {}
    for desc, _prompt, out in agent_parts:
        m = re.search(r"(?:^|\n)agentId:\s*([^\s(]+)", out)
        if m:
            tasks["sess_subagent_" + m.group(1)] = desc
    used = set(tasks)
    for desc, prompt, out in agent_parts:
        if re.search(r"(?:^|\n)agentId:\s*([^\s(]+)", out):
            continue   # 已走回执关联
        cands = [s for s, t in sub_rows_titles.items()
                 if s not in used and _prompt_matches(t, prompt)]
        if len(cands) == 1:
            tasks[cands[0]] = desc
            used.add(cands[0])
    # 工作流 actor 显示名：dwf_actor.name 是 agent() 创建时的
    # 用户可见名，session_id 直连子会话。dwf_* 表随 3.18+ 宿主建，旧库/WorkBuddy 无表时
    # sqlite3.Error fail-closed 跳过；键前缀与 sess_subagent_ 不相交，不会覆盖回执映射。
    try:
        for ar in con.execute(
            """select a.session_id, a.name from dwf_actor a
               join session s2 on a.session_id = s2.id where s2.parent_id=?""", (sid,)):
            if ar[0] and ar[1]:
                tasks[ar[0]] = str(ar[1])
    except sqlite3.Error:
        pass
    if len(_TASK_CACHE) > 32:   # 防长驻膨胀：会话数有限，正常到不了；超了整表清掉
        _TASK_CACHE.clear()
        _TASK_AT.clear()
    _TASK_CACHE[sid] = (key, tasks)
    _TASK_AT[sid] = int(time.time() * 1000)
    return tasks


def _sub_agent_tasks_hot(con, sid):
    """快照热路径包装（specs/perf-lag-reduction.md 规则 15）：part 在流式期间持续新增，
    _sub_agent_tasks 的失效键每帧失配，正文 LIKE 扫描随帧重复。距上次计算不足
    _TASK_RESCAN_MS 时直接复用上次结果（任务名最长陈旧 3s）；无缓存时才走精确路径。
    CLI 文本报表仍用 _sub_agent_tasks，不受此节流影响。"""
    hit = _TASK_CACHE.get(sid)
    at = _TASK_AT.get(sid)
    if hit is not None and at is not None and int(time.time() * 1000) - at < _TASK_RESCAN_MS:
        return hit[1]
    return _sub_agent_tasks(con, sid)


# ---------------------------------------------------------------------------
# Issue #862 主+子代理统一用量（Usage Inspector 3.2）。
# 单一事实来源：快照内版本化 agentUsage 块；combined 由同一 reducer 产生，
# 渲染端不得自行拼接 sess.total + sub.total。会话合并零新增 SQL——M(S)=既有
# session_usage 集合、C(S)=既有 sub 汇总契约（query_source in
# ('subagent','workflow_child') and session.parent_id=? and completed），
# 两分区按 session_id 天然互斥。轮归属只走权威链：
#   父会话 part(tool='Agent') 的 metadata.childSessionId（旧宿主回退 state.output
#   的 agentId 回执 → sess_subagent_<agentId> 既有硬关联）
#   → part.callID = tool_usage.tool_call_id（UNIQUE 键）
#   → tool_usage.turn_id（父轮次）
# 不用时间最近邻/任务名/prompt 相似度。同一子会话映射多个父轮次=复用冲突，
# 只作各候选轮的「未确认候选」；无任何 part 证据的子会话不进任何轮次数字。
# ---------------------------------------------------------------------------

_AGENT_USAGE_VERSION = 1
_AGENT_LINK_RESCAN_MS = 3000          # 同 _TASK_RESCAN_MS：part/tool_usage 戳节流
_AGENT_LINK_FORCE_MS = 60000          # v321/F04：自上次完整重算起 60s 必全量重算——
                                      # 指纹盲区（>400 帽外改写/理论碰撞）的错误归属
                                      # 最多存活 60s（FORCE 时钟不被 3s 快路径刷新）
_AGENT_LINK_CACHE = {}                # sid -> (cand, capability)
_AGENT_LINK_POLL_AT = {}              # sid -> 上次 stamp 对拍时刻（3s 节流；独立于 FORCE 时钟）
_AGENT_LINK_STAMP = {}                # sid -> 失效键
_AGENT_LINK_AT = {}                   # sid -> 上次戳核对时刻


def _tool_usage_turn_capable(con):
    """轮归属链的 schema 能力：tool_usage 是否带 tool_call_id/turn_id 两列。
    旧宿主缺列 → False（turn 标 unavailable/schema；会话合并不依赖此链）。"""
    try:
        cols = {r[1] for r in con.execute("pragma table_info(tool_usage)")}
    except sqlite3.Error:
        return False
    return "tool_call_id" in cols and "turn_id" in cols


def _agent_turn_links(con, sid):
    """轮归属权威链 → (cand, capability)。
    已知能力边界（v321/F01，宿主 schema 缺口）：SendMessage 恢复复用同一
    childSessionId 且不建第二个 Agent part，恢复轮的子代理用量在持久化数据里
    与首次执行不可区分——宿主侧需持久化「子会话 model_usage 行级父 turn_id」或
    「SendMessage→childSessionId 关联」后才能支持请求级拆分；当前对恢复场景
    会把恢复后用量一并计入首次调用的父轮（已确认缺陷，接入条件见
    evidence/ua321/FINDINGS_MATRIX.md）。
    cand: {子会话 id: set(父 turn_id)}；单元素=已确认归属，多元素=复用冲突。
    capability=False：schema 缺列或查询失败（消费端按 unavailable 降级，
    不假装空集合）。part.data 解析失败逐行跳过（同 _sub_agent_tasks 纪律）。"""
    if not _tool_usage_turn_capable(con):
        return {}, False
    call_child = {}
    try:
        for data, _created in _agent_part_rows(con, sid):
            try:
                o = json.loads(data)
            except Exception:
                continue
            call_id = o.get("callID")
            if not call_id:
                continue
            child = str((o.get("metadata") or {}).get("childSessionId") or "")
            if not child:
                # 旧宿主兜底：state.output 的 agentId 回执（客户端自己的硬关联，
                # 与 _sub_agent_tasks 同源；仍配对同一 part.callID，链路完整才收）
                m = re.search(r"(?:^|\n)agentId:\s*([^\s(]+)",
                              str((o.get("state") or {}).get("output") or ""))
                if m:
                    child = "sess_subagent_" + m.group(1)
            if child:
                call_child.setdefault(str(call_id), child)
        if not call_child:
            return {}, True
        ids = list(call_child)
        cand = {}
        for i in range(0, len(ids), _SUB_COST_BATCH):
            chunk = ids[i:i + _SUB_COST_BATCH]
            for cid, tid in con.execute(
                """select tool_call_id, turn_id from tool_usage
                   where session_id=? and tool_call_id in (%s)"""
                % ",".join("?" * len(chunk)), [sid] + chunk
            ):
                child = call_child.get(cid)
                if child and tid:
                    cand.setdefault(child, set()).add(str(tid))
    except sqlite3.Error:
        return {}, False
    return cand, True


def _part_size_expr(version=None):
    """part 规模指纹的长度表达式（Issue #905）。SQLite 不低于 3.43 取 octet_length(data)：
    按字节数，只读记录头里的长度。length() 对 TEXT 要逐字符数，SQLite 得把 data 的溢出页
    整段读进来——长会话的失效键每 3s 对拍一次，单次就是秒级（97k 行 / 506 MB 的会话实测，
    改后降到百毫秒级）。两口径都是「原地改写改了大小就会变」的规模指纹，盲区双向：等字符数
    改字节的改写只有字节数口径看得见，等字节改字符数（如一个三字节字符换成三个单字节字符）
    只有字符数口径看得见；指纹是启发式兜底，主键仍是 count 与 max(time_updated)，兜不住
    的形态由 _AGENT_LINK_FORCE_MS 的有界强制重算兜住。低于 3.43 没有 octet_length()、
    或版本号读不出时回退 length(data)，行为与原先一致。"""
    try:
        major, minor = (int(x) for x in (version or sqlite3.sqlite_version).split(".")[:2])
    except (ValueError, TypeError, AttributeError):
        return "length(data)"
    return "octet_length(data)" if (major, minor) >= (3, 43) else "length(data)"


def _agent_link_stamp(con, sid):
    """失效键：part 新增/更新（count + max(time_updated) + Σdata 规模指纹——表达式见
    _part_size_expr；宿主不保证 time_updated 随内容更新（_turn_state_version 同款假设），
    原地改写 part.data.metadata 的形态靠规模指纹兜住）+ tool_usage 新增（max(rowid) 单调）。
    查询失败返回 None → 上层照常重算（fail-closed toward 重算，不缓存陈旧链）。"""
    try:
        p = con.execute(
            "select count(*), coalesce(max(time_updated),0), coalesce(sum(%s),0)"
            " from part where session_id=?" % _part_size_expr(), (sid,)).fetchone()
        t = con.execute(
            """select count(*), coalesce(max(rowid),0),
                      (select group_concat(tid) from (
                         select turn_id as tid from tool_usage
                          where session_id=? and turn_id is not null
                          order by rowid limit 400))
               from tool_usage where session_id=?""", (sid, sid)).fetchone()
        # v321/F04：追加 turn_id 有界有序内容指纹（宿主 upsert 允许原地改写 turn_id
        # 且无 revision 列——group_concat 按行序精确覆盖该会话前 400 条的补值/改写
        # 与帽内互换；真盲区=帽外改写，由 _AGENT_LINK_FORCE_MS 有界重扫兜底）
        return (p[0], p[1], p[2], t[0], t[1], t[2])
    except sqlite3.Error:
        return None


def _agent_turn_links_hot(con, sid):
    """_agent_turn_links 的快照热路径包装（同 _sub_agent_tasks_hot 节流纪律）：
    3s 内直接复用；过期先对失效键，键未变只更新时间不走链查询。
    缓存键含库身份（_db_cache_key，同 _cached_session 纪律）——跨库/跨连接
    串数据反例（审查 R1-MAJOR-2）由此挡住；取不到库身份时不缓存每次真算。"""
    dbkey = _db_cache_key(con)
    if dbkey is None:
        return _agent_turn_links(con, sid)
    now = int(time.time() * 1000)
    key = (dbkey, sid)
    hit = _AGENT_LINK_CACHE.get(key)
    at = _AGENT_LINK_AT.get(key)          # 上次完整重算时刻（FORCE 时钟，仅重算路径刷新）
    poll = _AGENT_LINK_POLL_AT.get(key)
    if (hit is not None and at is not None and now - at < _AGENT_LINK_FORCE_MS
            and poll is not None and now - poll < _AGENT_LINK_RESCAN_MS):
        return hit
    stamp = _agent_link_stamp(con, sid)
    _AGENT_LINK_POLL_AT[key] = now
    if (hit is not None and stamp is not None and stamp == _AGENT_LINK_STAMP.get(key)
            and at is not None and now - at < _AGENT_LINK_FORCE_MS):
        return hit   # 戳相等且未越 FORCE 窗：沿用缓存（at 不刷新——FORCE 时钟独立）
    val = _agent_turn_links(con, sid)
    if len(_AGENT_LINK_CACHE) > 64:
        _AGENT_LINK_CACHE.clear()
        _AGENT_LINK_STAMP.clear()
        _AGENT_LINK_AT.clear()
        _AGENT_LINK_POLL_AT.clear()
    _AGENT_LINK_CACHE[key] = val
    _AGENT_LINK_STAMP[key] = stamp
    _AGENT_LINK_AT[key] = now
    return val


def _agent_partition_pub(requests, input_toks, output_toks, total, reasoning,
                         cache_read, cache_write, turns, rated_output, gen_ms,
                         dur_pos_ms, dur_n, dur_ms_all, ttft_pos_ms, ttft_n,
                         model_gen=None, started=0, ended=0, cost=None,
                         models=None, provider_count=None, provider_unknown=False,
                         prov_set=None, tool_calls=None, retries=None, tool_errors=None,
                         mp_sets=None):
    """分区发布结构：展示标量 + 可加中间量（_rated_output/_gen_ms/_dur_*/_ttft_*/
    _model_gen/_prov_set）。avg 一律 Σ分子÷Σ分母 复算；无样本显 0，消费端按既有
    >0 门控降级。全部值 JSON 可序列化（集合转有序列表）。"""
    pub = {
        "requests": int(requests or 0),
        "input": int(input_toks or 0),
        "output": int(output_toks or 0),
        "total": int(total or 0),
        "reasoning": int(reasoning or 0),
        "cache_read": int(cache_read or 0),
        "cache_write": int(cache_write or 0),
        "turns": int(turns or 0),
        "avg_tps": _rated_tps(rated_output, gen_ms),
        "avg_duration_ms": round(dur_pos_ms / dur_n) if dur_n else 0,
        "avg_ttft_ms": round(ttft_pos_ms / ttft_n) if ttft_n else 0,
        "duration_ms": int(dur_ms_all or 0),
        "started": int(started or 0),
        "ended": int(ended or 0),
        "_rated_output": int(rated_output or 0),
        "_gen_ms": int(gen_ms or 0),
        "_dur_pos_ms": int(dur_pos_ms or 0),
        "_dur_n": int(dur_n or 0),
        "_ttft_pos_ms": int(ttft_pos_ms or 0),
        "_ttft_n": int(ttft_n or 0),
    }
    if model_gen:
        pub["_model_gen"] = {k: [v[0], v[1]] for k, v in model_gen.items()}
    if mp_sets:
        pub["_mp_sets"] = {k: sorted(v) for k, v in mp_sets.items()}   # v321/F07
    if cost is not None:
        pub["cost_usd"] = cost
    if models:
        pub["models"] = models
    if provider_count is not None:
        pub["provider_count"] = int(provider_count)
        if provider_unknown:
            pub["provider_unknown"] = True
    if prov_set:
        pub["_prov_set"] = sorted(prov_set)
    for _k, _v in (("tool_calls", tool_calls), ("retries", retries), ("tool_errors", tool_errors)):
        if _v is not None:
            pub[_k] = int(_v or 0)
    return pub


def _agent_partition_zero(model_gen=None):
    """已证实空的子分区（no_children / 该轮无已确认子）。"""
    return _agent_partition_pub(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                                model_gen=model_gen, tool_calls=0, retries=0, tool_errors=0)


def _agent_merge_model_rows(rows_a, rows_b, gen_merged):
    """模型行按小写身份归并（同名同身份合并，主/子同模型不重复显示）。
    per-model 均速由合并后的 gen_merged 复算；费用逐行求和（同一价表模块下
    同模型两侧同价状态，缺价整块缺键）。providers 计数涉及跨范围集合语义，
    归并行不保留（单侧独有行透传保留）。"""
    acc = {}
    order = []
    for rows in (rows_a, rows_b):
        for m in rows or []:
            key = (m.get("model") or "").lower()
            e = acc.get(key)
            if e is None:
                e = acc[key] = {"model": m.get("model") or "", "requests": 0, "total": 0}
                order.append(key)
                if "providers" in m:
                    e["providers"] = m["providers"]
            elif "providers" in e and "providers" in m and m["providers"] != e["providers"]:
                e["providers"] = max(e["providers"], m["providers"])
            e["requests"] += m.get("requests") or 0
            e["total"] += m.get("total") or 0
            if "cost_usd" in m:
                e["cost_usd"] = round(e.get("cost_usd", 0.0) + m["cost_usd"], 8)
            if "rates" in m and "rates" not in e:
                e["rates"] = m.get("rates")
    out = [acc[k] for k in order]
    _attach_model_tps(out, gen_merged or {})
    out.sort(key=lambda m: -m["total"])
    return out


def _agent_merge_partitions(main, children):
    """两分区 → combined 发布结构。avg 由中间量复算（绝不平均已舍入均值）；
    费用两侧齐备才合并（任一侧有请求但缺价不能把已知部分称作全量）；
    turns 恒取主分区（主轮数不加子代理内部轮数）。"""
    gen = main["_gen_ms"] + children["_gen_ms"]
    mg = {}
    for src in (main.get("_model_gen"), children.get("_model_gen")):
        for k, v in (src or {}).items():
            e = mg.setdefault(k, [0, 0])
            e[0] += v[0]
            e[1] += v[1]
    m_cost = main.get("cost_usd")
    c_cost = children.get("cost_usd")
    cost = None
    if m_cost is not None and c_cost is not None:
        cost = round(m_cost + c_cost, 8)   # 审查 R1-MINOR-3：与 merge_model_costs 同 8 位舍入
    elif c_cost is not None and main["requests"] == 0:
        cost = c_cost
    elif m_cost is not None and children["requests"] == 0:
        cost = m_cost
    provider_count = None
    provider_unknown = False
    mset = main.get("_prov_set")
    cset = children.get("_prov_set")
    if mset is not None and cset is not None:
        provider_count = len(set(mset) | set(cset))
        provider_unknown = bool(main.get("provider_unknown") or children.get("provider_unknown"))
    starts = [x for x in (main["started"], children["started"]) if x]
    comb = _agent_partition_pub(
        main["requests"] + children["requests"],
        main["input"] + children["input"],
        main["output"] + children["output"],
        main["total"] + children["total"],
        main["reasoning"] + children["reasoning"],
        main["cache_read"] + children["cache_read"],
        main["cache_write"] + children["cache_write"],
        main["turns"],
        main["_rated_output"] + children["_rated_output"],
        gen,
        main["_dur_pos_ms"] + children["_dur_pos_ms"],
        main["_dur_n"] + children["_dur_n"],
        main["duration_ms"] + children["duration_ms"],
        main["_ttft_pos_ms"] + children["_ttft_pos_ms"],
        main["_ttft_n"] + children["_ttft_n"],
        model_gen=mg,
        started=min(starts) if starts else 0,
        ended=max(main["ended"], children["ended"]),
        cost=cost,
        provider_count=provider_count,
        provider_unknown=provider_unknown,
    )
    models = _agent_merge_model_rows(main.get("models"), children.get("models"), mg)
    if models:
        comb["models"] = models
    mp = {}
    for src in (main.get("_mp_sets"), children.get("_mp_sets")):
        for k, lst in (src or {}).items():
            mp[k] = mp.get(k, set()) | set(lst)
    if mp:
        comb["_mp_sets"] = {k: sorted(v) for k, v in mp.items()}
        for m in comb.get("models") or []:
            u = mp.get((m.get("model") or "").lower())
            if u and len(u) > 1:
                m["providers"] = len(u)   # v321/F07：真并集替代 max() 计数
    for _tk in ("tool_calls", "retries", "tool_errors"):
        if _tk in main or _tk in children:
            comb[_tk] = int(main.get(_tk, 0) or 0) + int(children.get(_tk, 0) or 0)
    return comb


def _mp_sets_from_cost_rows(cost_rows):
    """v321/F07：cost 行 (name, provider, ...) → {小写模型: set(provider)}。
    供主/子分区的每模型供应商集合并集（计数 max() 无法表达并集）。"""
    sets = {}
    for r in cost_rows or []:
        try:
            sets.setdefault((r[0] or "").lower(), set()).add(r[1] or "")
        except (TypeError, IndexError):
            continue
    return sets


def _agent_children_pub(sids, sub_rows, sub_gen, sub_timing, sub_cost_rows,
                        sid_gen_by_sid, sub_models_cost_fn, scan_model_rows_by_sid=None):
    """按已确认子会话集合聚合子分区（数据全部来自既有 sub 扫描的内存结构，
    零新增 SQL）。sid_gen_by_sid=已按子会话预索引的 (model→[out,gen]) 映射
    （装配入口一次性建索引，避免同帧多个分区重复扫全字典）。
    sub_models_cost_fn(cost_rows, per_model) 产出该集合的 (models, cost)；
    计价失败返回 (None, None)，字段按缺省略。"""
    sset = set(sids)
    rows = [r for r in sub_rows if r[0] in sset]
    if not rows:
        return None
    c_dur = [sub_timing[r[0]] for r in rows if r[0] in sub_timing]
    rated = sum(sub_gen.get(r[0], (0, 0))[0] for r in rows)
    gen = sum(sub_gen.get(r[0], (0, 0))[1] for r in rows)
    mgen = {}
    for sid in sids:
        for mkey, v in (sid_gen_by_sid.get(sid) or {}).items():
            e = mgen.setdefault(mkey, [0, 0])
            e[0] += v[0]
            e[1] += v[1]
    # 模型/费用行取既有 sub 扫描的逐行累计（scan_model_rows：与父级汇总同
    # query_source 过滤，审查 R1-MINOR-2——子会话自身的 compact/main_turn 行
    # 不再经 _sub_models_cost_rows 混入轮分区模型明细）
    cost_rows = []
    for sid in sids:
        cost_rows.extend((scan_model_rows_by_sid.get(sid) or [])
                         if scan_model_rows_by_sid is not None
                         else (sub_cost_rows.get(sid) or []))
    prov = {}
    models, cost = sub_models_cost_fn(cost_rows, mgen or None, prov)
    return _agent_partition_pub(
        sum(r[3] for r in rows), sum(r[5] for r in rows),
        sum(r[6] for r in rows), sum(r[4] for r in rows),
        sum(r[8] for r in rows), sum(r[7] for r in rows),
        sum(r[9] for r in rows),
        sum(len(sub_timing[r[0]][5]) for r in rows if r[0] in sub_timing),
        rated, gen,
        sum(t[1] for t in c_dur), sum(t[2] for t in c_dur),
        sum(t[0] for t in c_dur), sum(t[3] for t in c_dur), sum(t[4] for t in c_dur),
        model_gen=mgen,
        started=min((r[12] or 0) for r in rows),
        ended=max((r[10] or 0) for r in rows),
        cost=cost, models=models,
        provider_count=prov.get("count") if models is not None else None,
        provider_unknown=bool(prov.get("unknown")) if models is not None else False,
        prov_set=prov.get("set"),
        tool_calls=sum((r[13] or 0) if len(r) > 13 else 0 for r in rows),
        retries=sum((r[14] or 0) if len(r) > 14 else 0 for r in rows),
        tool_errors=sum((r[15] or 0) if len(r) > 15 else 0 for r in rows),
        mp_sets=_mp_sets_from_cost_rows(cost_rows),
    )


def _agent_usage_build(u, sess_av, sess_rate, sess_prov, sess_models, sess_cost,
                       lt, started_ms, latest_at, sub_rows, sub_turns_n,
                       sub_gen, sub_timing, sub_cost_rows, sub_sid_model_gen,
                       sub_models_fn, cand, capable, scan_model_rows=None,
                       sess_tool_errors=0, main_prov_sets=None):
    """装配 agentUsage 块（Issue #862，Usage Inspector 3.2）。全部输入来自本帧
    已取回的内存结构，零新增 SQL。session：M/C 分区 + reducer 合并；
    turn：权威链归属 + 复用冲突降级 + 证据缺失 partial。"""
    m_rated = sum(v[0] for v in (sess_rate.get("per_model") or {}).values())
    m_gen = sum(v[1] for v in (sess_rate.get("per_model") or {}).values())
    main_sess = _agent_partition_pub(
        u["requests"], u["input"], u["output"], u["total"], u["reasoning"],
        u["cache_read"], u["cache_write"], u["turns"], m_rated, m_gen,
        sess_av[3], sess_av[4], sess_av[2], sess_av[5], sess_av[6],
        model_gen=sess_rate.get("per_model") or None,
        started=started_ms, ended=latest_at,
        cost=sess_cost, models=sess_models,
        provider_count=sess_prov.get("count") if isinstance(sess_prov, dict) else None,
        provider_unknown=bool(sess_prov.get("unknown")) if isinstance(sess_prov, dict) else False,
        prov_set=sess_prov.get("set") if isinstance(sess_prov, dict) else None,
        tool_calls=u.get("tool_calls"), retries=u.get("retries"),
        tool_errors=sess_tool_errors,
        mp_sets=main_prov_sets,
    )

    def children_cost_fn(cost_rows, per_model, prov):
        return sub_models_fn(cost_rows, per_model, prov)

    # 逐子会话预索引（同帧会话/轮两个分区共用，避免重复扫全字典）
    sid_gen_by_sid = {}
    for (sid, mkey), v in sub_sid_model_gen.items():
        g = sid_gen_by_sid.setdefault(sid, {})
        g[mkey] = v

    if not sub_rows:
        children = _agent_partition_zero()
        combined = dict(main_sess)
        for k in ("_prov_set", "_model_gen"):
            combined.pop(k, None)
        session_block = {
            "status": "complete",
            "childrenCount": 0,
            "main": main_sess,
            "children": children,
            "combined": combined,
        }
    else:
        children = _agent_children_pub(
            [r[0] for r in sub_rows], sub_rows, sub_gen, sub_timing,
            sub_cost_rows, sid_gen_by_sid, children_cost_fn,
            scan_model_rows_by_sid=scan_model_rows)
        combined = _agent_merge_partitions(main_sess, children)
        session_block = {
            "status": "complete",
            "childrenCount": len(sub_rows),
            "main": main_sess,
            "children": children,
            "combined": combined,
        }

    # ---- 轮块：权威链归属 ----
    anchor = {"turnId": lt.get("turn_id"), "ended": int(lt.get("ended") or 0)}
    turn_main = _agent_partition_pub(
        lt.get("requests", 0), lt.get("input", 0), lt.get("output", 0),
        lt.get("total", 0), lt.get("reasoning", 0), lt.get("cache_read", 0),
        lt.get("cache_write", 0), 1, lt.get("rated_output", 0),
        lt.get("gen_ms", 0), lt.get("dur_pos_ms", 0), lt.get("dur_n", 0),
        lt.get("duration_ms", 0), lt.get("ttft_pos_ms", 0), lt.get("ttft_n", 0),
        model_gen=lt.get("_model_gen") or None,
        started=int(lt.get("started") or 0), ended=int(lt.get("ended") or 0),
        cost=lt.get("cost_usd"), models=lt.get("models"),
        tool_calls=lt.get("tool_calls"), retries=lt.get("retries"),
        tool_errors=lt.get("tool_errors"))
    if not capable:
        turn_block = {"status": "unavailable", "reason": "schema",
                      "anchor": anchor, "main": turn_main}
    elif not sub_rows:
        zero = _agent_partition_zero()
        comb = dict(turn_main)
        for k in ("_prov_set", "_model_gen"):
            comb.pop(k, None)
        turn_block = {"status": "complete", "anchor": anchor, "main": turn_main,
                      "children": zero, "combined": comb}
    elif not cand:
        # 有子会话但链上无任何 part 证据（parts 清理/更旧宿主）：本轮不臆测
        turn_block = {"status": "partial", "reason": "evidence", "anchor": anchor,
                      "main": turn_main, "coverage": 0.0}
    else:
        conf_map = {}
        unconf_map = {}
        covered_linked = 0    # 有链证据的子会话 token（complete/partial 判定用）
        covered_turn = 0      # 单链确认到「本轮」的子会话 token（coverage 分子，
                              # 分母=本轮归属域：分子+本轮冲突未确认候选——v321/F13）
        total_children = sum(r[4] for r in sub_rows)
        for r in sub_rows:
            tset = cand.get(r[0])
            if not tset:
                continue
            covered_linked += r[4]
            if len(tset) == 1:
                only = next(iter(tset))
                conf_map.setdefault(only, []).append(r[0])
                if only == anchor["turnId"]:
                    covered_turn += r[4]
            else:
                for t in tset:
                    unconf_map.setdefault(t, set()).add(r[0])
        tid = anchor["turnId"]
        conf_sids = conf_map.get(tid) if tid else None
        turn_block = {"anchor": anchor, "main": turn_main,
                      # 已确认归属本轮的去重子会话数（活动摘要「N 个子代理」用）
                      "childrenCount": len(conf_sids) if conf_sids else 0}
        if conf_sids:
            children_t = _agent_children_pub(
                conf_sids, sub_rows, sub_gen, sub_timing, sub_cost_rows,
                sid_gen_by_sid, children_cost_fn,
                scan_model_rows_by_sid=scan_model_rows)
            turn_block["children"] = children_t or _agent_partition_zero()
            turn_block["combined"] = _agent_merge_partitions(turn_main,
                                                             turn_block["children"])
        else:
            turn_block["children"] = _agent_partition_zero()
            comb = dict(turn_main)
            for k in ("_prov_set", "_model_gen"):
                comb.pop(k, None)
            turn_block["combined"] = comb
        unconf_sids = sorted(unconf_map.get(tid)) if (tid and tid in unconf_map) else []
        if unconf_sids:
            urecs = [r for r in sub_rows if r[0] in set(unconf_sids)]
            turn_block["unconfirmed"] = {
                "requests": sum(r[3] for r in urecs),
                "total": sum(r[4] for r in urecs),
            }
        # coverage=本轮确认子 token 占全部子 token（与详情 ua 侧同名同义）；
        # complete/partial 判定用「有链证据占比」（其余轮的确认子不拖累本轮完整性）
        # v321/F13：分母=本轮归属域（确认 + 本轮冲突未确认候选 token），与详情
        # ua 侧同口径；无候选省键（不冒充 0/1，R1B-MAJOR 快照同步修复）
        unconf_tid = unconf_map.get(anchor["turnId"]) or set()
        denom_tokens = covered_turn + sum(r[4] for r in sub_rows if r[0] in unconf_tid)
        if denom_tokens > 0:
            turn_block["coverage"] = round(covered_turn / denom_tokens, 4)
        turn_block["status"] = ("complete" if not unconf_sids and covered_linked == total_children
                                else "partial")
    return {"v": _AGENT_USAGE_VERSION, "session": session_block, "turn": turn_block}


# ---------------------------------------------------------------------------
# Issue #862 扩展（Usage Inspector 3.2）：今日合计/项目累计/全部项目的主+子
# 分区。总量恒等既有聚合（今日=全部来源行、项目=主会话+派生会话、全部项目
# 每请求一次——本层不改变任何总量数字），只把同一总量拆成 main/children 两
# 分区并经同一 reducer 产生 combined（与快照会话块同源同义）。项目/全部项目
# 的子桶来自增量逐会话累加（零额外查询）；今日走当日有界查询（_WmFn 水位
# 缓存，由调用方挂）。增量态不可用时返回 None（消费端按缺块回退旧口径）。
# ---------------------------------------------------------------------------

_SUB_QS = "('subagent','workflow_child')"
_SUB_QS_NOT = "(query_source is null or query_source not in ('subagent','workflow_child'))"
# 分区合计列（与 ap_sess_agg/ap_sess_sub_agg 16 槽逐位同序）：
# count,inp,out,reas,cr,cw,tot,tool_calls,retries,dur_all,dur_pos,dur_n,ttft_pos,ttft_n,
# min(started_at),max(completed_at)
_SUB_SUM_COLS = """count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                  coalesce(sum(reasoning_tokens),0), coalesce(sum(cache_read_input_tokens),0),
                  coalesce(sum(cache_creation_input_tokens),0), coalesce(sum(computed_total_tokens),0),
                  coalesce(sum(tool_call_count),0), coalesce(sum(retry_count),0),
                  coalesce(sum(duration_ms),0),
                  coalesce(sum(case when duration_ms>0 then duration_ms else 0 end),0),
                  coalesce(sum(case when duration_ms>0 then 1 else 0 end),0),
                  coalesce(sum(case when time_to_first_token_ms>0 then time_to_first_token_ms else 0 end),0),
                  coalesce(sum(case when time_to_first_token_ms>0 then 1 else 0 end),0),
                  min(started_at), max(completed_at)"""


def _incr_scope_sub_totals(con, sids=None):
    """增量逐会话子桶合计。sids=None 合计全部会话（全部项目分区）；
    传成员 id 列表=项目分区。返回 (sums16, group_rows, sessions) 或 None。
    group_rows 行形如 _models_cost_from_rows 输入：(model, provider, n, tot, inp, out, cr, cw)。"""
    st = _incr_get(con)
    if st is None:
        return None
    try:
        st._ensure_all_projects(con)
    except sqlite3.Error:
        return None
    if "all_projects" not in st.ready or st.ap_sess_sub_agg is None:
        return None
    sums = [0] * 14 + [None, None]
    sset = set(sids) if sids is not None else None
    sessions = 0
    gmap = {}
    for sid, sub in (st.ap_sess_sub_agg or {}).items():
        if sset is not None and sid not in sset:
            continue
        sessions += 1
        for i in range(14):
            if sub[i]:
                sums[i] += sub[i]
        # started/ended 取跨会话 min/max（原先求和既无意义也与全量 SQL 回退不等）
        if sub[14] is not None and (sums[14] is None or sub[14] < sums[14]):
            sums[14] = sub[14]
        if sub[15] is not None and (sums[15] is None or sub[15] > sums[15]):
            sums[15] = sub[15]
    for sid, groups in (st.ap_sess_sub_groups or {}).items():
        if sset is not None and sid not in sset:
            continue
        for (mk, prov), v in groups.items():
            # 组行按 (model,provider) 跨会话合并；原先每会话一行会让下游 sub_map
            # 同键互相覆盖（多子会话同模型时子模型行丢失、主分区多减）
            acc = gmap.setdefault((mk, prov), [0, 0, 0, 0, 0, 0])
            for i in range(6):
                acc[i] += v[i]
    rows = [(mk, prov, acc[0], acc[1], acc[2], acc[3], acc[4], acc[5])
            for (mk, prov), acc in gmap.items()]
    return sums, rows, sessions


def _full_scope_partitions(con, sids=None):
    """project/all_projects 分区的全量 SQL 回退（增量状态不可用：内存库/桩连接/
    列漂移/测试降级桩）。与增量子桶路径逐项相等：总量=全部 completed 行（含 compact
    等其他来源，同 ap_sess_agg 口径），主分区由下游减子行得到；子组行按
    (model,provider) 跨会话合并，子 started/ended 取 min/max。
    返回 (sub_sums16, sub_group_rows, sub_sessions, total_sums14, total_rows_map)。"""
    flt = ""
    params = ()
    if sids is not None:
        if not sids:
            flt = " and 0"
        else:
            flt = " and session_id in (" + ",".join("?" * len(sids)) + ")"
            params = tuple(sids)
    t_row = con.execute(
        "select " + _SUB_SUM_COLS + " from model_usage where status='completed'" + flt,
        params).fetchone()
    s_row = con.execute(
        "select " + _SUB_SUM_COLS + ", count(distinct session_id) from model_usage"
        " where status='completed' and query_source in " + _SUB_QS + flt,
        params).fetchone()
    grp_cols = """coalesce(model_id,''), coalesce(provider_id,''), count(*),
                  coalesce(sum(computed_total_tokens),0), coalesce(sum(input_tokens),0),
                  coalesce(sum(output_tokens),0), coalesce(sum(cache_read_input_tokens),0),
                  coalesce(sum(cache_creation_input_tokens),0)"""
    # 分组键在 Python 侧 lower() 并累加（SQLite lower 只折 ASCII；与增量桶逐键相等）
    t_rows_map = {}
    sub_map = {}
    for target, where in ((t_rows_map, "status='completed'" + flt),
                          (sub_map, "status='completed' and query_source in " + _SUB_QS + flt)):
        for r in con.execute(
                "select " + grp_cols + " from model_usage where " + where + " group by 1, 2",
                params).fetchall():
            key = ((r[0] or "").lower(), r[1])
            acc = target.setdefault(key, [0, 0, 0, 0, 0, 0])
            # 值序=count,tot,inp,out,cr,cw（与增量的 t_rows_map 累加顺序一致）
            for i in range(6):
                acc[i] += r[2 + i] or 0
    sub_rows = [(mk, prov, acc[0], acc[1], acc[2], acc[3], acc[4], acc[5])
                for (mk, prov), acc in sub_map.items()]
    return list(s_row[:16]), sub_rows, s_row[16], list(t_row[:14]), t_rows_map


_SCOPE_AU_CACHE = {}      # 见 _scope_au_memo_key
_SCOPE_AU_CACHE_MAX = 64  # 保险上限：同一状态版本内不同成员列表的条目数（正常到不了）
_SCOPE_AU_CACHE_GEN = [None]   # [0] = 缓存里现有条目所属的状态版本 (epoch, sync_seq)，见 _scope_agent_usage_scope


def _scope_au_memo_key(con, kind, sids, base, all_agg, all_groups):
    """项目/全部项目主+子分区块的记忆键；不可记忆时返回 None（调用方照常现算）。
    这两块的每个输出只取决于：增量状态版本 (epoch, sync_seq)、成员 id 列表（全部项目为 None）、
    基座的 started/last_at 两个标量、价表代际。只在增量态可用、传入的 all_agg/all_groups 正是
    状态自己的桶（snapshot 的传法）时记忆；回退/测试路径传别的对象一律不记忆。"""
    if kind not in ("project", "all_projects"):
        return None
    if sids is not None and not isinstance(sids, (list, tuple)):
        return None          # 迭代器/生成器会被 tuple(sids) 耗尽：不记忆，也不在键里碰它（审查 R3 m1）
    scope = _FRAME_CONTEXT.get()
    st = (scope[2] if scope is not None and scope[0] is con and scope[2] is not _FRAME_UNSET else None)
    if st is None or "all_projects" not in st.ready:
        return None
    if kind == "all_projects" and not (all_agg is st.ap_sess_agg and all_groups is st.ap_sess_groups):
        return None
    try:
        return (st.epoch, st.sync_seq, kind, None if sids is None else tuple(sids),
                (base or {}).get("started"), (base or {}).get("last_at"), _speed_pricing_gen())
    except (TypeError, AttributeError, ValueError):
        return None


def _scope_agent_usage_scope(con, kind, sids=None, base=None, all_agg=None,
                             all_groups=None, start_ms=None, end_ms=None):
    """今日/项目/全部项目的主+子分区块（agentUsage.scope）。
    kind: "today"（当日有界查询）| "project"/"all_projects"（增量子桶）。
    base=既有卡 dict（avg_tps/turns/sessions/started 等既有语义保持不变）；
    all_agg/all_groups=全部项目的增量全量桶（由调用方传入避免二次扫描）。
    任何失败返回 None（消费端按缺块回退旧口径，不伪造分区）。
    project / all_projects 两块按 _scope_au_memo_key 记忆：原先每帧对全库会话重算一遍主+子合计，
    会话越多每帧越贵，而它的输入只在有新行（状态版本前进）、项目成员变化或价表换代时才变。"""
    memo_key = _scope_au_memo_key(con, kind, sids, base, all_agg, all_groups)
    if memo_key is not None:
        hit = _SCOPE_AU_CACHE.get(memo_key)
        if hit is not None:
            return dict(hit)   # 与 session_usage 同款：浅拷贝出缓存，顶层键的增删不污染缓存
    try:
        prov = {}
        if kind == "today":
            # 优先用增量状态里的今日分区（冷建那一遍扫描与后续 delta 顺带累加，成本 O(今日行数)）；
            # 增量不可用、日窗口对不上、或 today 块还没建出分区桶时，回退下面的有界直查 SQL
            # （那两条 WHERE completed_at 的查询没有索引可用，每次都是全表扫描）。
            # 只认本帧已经取到的状态对象（snapshot 一进门就取好了）：不在这里触发建态，
            # 帧外直接调用照旧走 SQL。
            scope = _FRAME_CONTEXT.get()
            st_today = (scope[2] if scope is not None and scope[0] is con
                        and scope[2] is not _FRAME_UNSET else None)
            parts = (st_today.get_today_scope()
                     if st_today is not None and start_ms == st_today.today_start_ms
                     and end_ms == st_today.today_end_ms else None)
            if parts is not None:
                (c_row, c_group_rows), (m_row, m_group_rows) = parts
            else:
                c_row = con.execute(
                    """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                              coalesce(sum(reasoning_tokens),0), coalesce(sum(cache_read_input_tokens),0),
                              coalesce(sum(cache_creation_input_tokens),0), coalesce(sum(computed_total_tokens),0),
                              count(distinct turn_id), count(distinct session_id),
                              min(started_at), max(completed_at),
                              coalesce(sum(duration_ms),0),
                              coalesce(sum(case when duration_ms>0 then duration_ms else 0 end),0),
                              coalesce(sum(case when duration_ms>0 then 1 else 0 end),0),
                              coalesce(sum(case when time_to_first_token_ms>0 then time_to_first_token_ms else 0 end),0),
                              coalesce(sum(case when time_to_first_token_ms>0 then 1 else 0 end),0)
                       from model_usage where status='completed' and completed_at between ? and ?
                         and query_source in """ + _SUB_QS,
                    (start_ms, end_ms)).fetchone()
                m_row = con.execute(
                    """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                              coalesce(sum(reasoning_tokens),0), coalesce(sum(cache_read_input_tokens),0),
                              coalesce(sum(cache_creation_input_tokens),0), coalesce(sum(computed_total_tokens),0),
                              count(distinct turn_id), count(distinct session_id),
                              min(started_at), max(completed_at),
                              coalesce(sum(duration_ms),0),
                              coalesce(sum(case when duration_ms>0 then duration_ms else 0 end),0),
                              coalesce(sum(case when duration_ms>0 then 1 else 0 end),0),
                              coalesce(sum(case when time_to_first_token_ms>0 then time_to_first_token_ms else 0 end),0),
                              coalesce(sum(case when time_to_first_token_ms>0 then 1 else 0 end),0)
                       from model_usage where status='completed' and completed_at between ? and ?
                         and """ + _SUB_QS_NOT,
                    (start_ms, end_ms)).fetchone()
            if c_row is None or m_row is None:
                return None
            if parts is not None:
                c_models, c_cost = _scope_models_cost_rows(c_group_rows, prov)
                prov_m = {}
                m_models, m_cost = _scope_models_cost_rows(m_group_rows, prov_m)
            else:
                c_models, c_cost = _scope_models_cost(
                    con, "completed_at between ? and ? and query_source in " + _SUB_QS,
                    (start_ms, end_ms), None, prov_out=prov)
                prov_m = {}
                m_models, m_cost = _scope_models_cost(
                    con, "completed_at between ? and ? and " + _SUB_QS_NOT,
                    (start_ms, end_ms), None, prov_out=prov_m)
            c_part = _agent_partition_pub(
                c_row[0], c_row[1], c_row[2], c_row[6], c_row[3], c_row[4], c_row[5],
                c_row[7], 0, 0, c_row[12], c_row[13], c_row[11], c_row[14], c_row[15],
                started=c_row[9] or 0, ended=c_row[10] or 0,
                cost=c_cost, models=c_models,
                provider_count=prov.get("count") if c_models is not None else None,
                provider_unknown=bool(prov.get("unknown")) if c_models is not None else False,
                prov_set=prov.get("set"))
            m_part = _agent_partition_pub(
                m_row[0], m_row[1], m_row[2], m_row[6], m_row[3], m_row[4], m_row[5],
                m_row[7], 0, 0, m_row[12], m_row[13], m_row[11], m_row[14], m_row[15],
                started=m_row[9] or 0, ended=m_row[10] or 0,
                cost=m_cost, models=m_models,
                provider_count=prov_m.get("count") if m_models is not None else None,
                provider_unknown=bool(prov_m.get("unknown")) if m_models is not None else False,
                prov_set=prov_m.get("set"))
            sessions_c = c_row[8] or 0
        else:
            sids = None if kind == "all_projects" else sids
            sset = set(sids) if sids is not None else None
            sub = _incr_scope_sub_totals(con, sids)
            if kind == "all_projects":
                tot_agg, tot_groups = all_agg, all_groups
            else:
                st = _incr_get(con)
                tot_agg = (st.ap_sess_agg if st is not None else None) or {}
                tot_groups = (st.ap_sess_groups if st is not None else None) or {}
            if sub is None or tot_agg is None or tot_groups is None:
                # 全量 SQL 回退（增量不可用：内存库/桩连接/列漂移/测试降级桩），
                # 与增量子桶路径逐项相等（issue816 增量==全量不变量）
                sums, sub_rows, sessions_c, t_sums, t_rows_map = _full_scope_partitions(con, sids)
            else:
                sums, sub_rows, sessions_c = sub
                t_sums = [0] * 14
                t_rows_map = {}
                for sid, agg in tot_agg.items():
                    if sset is not None and sid not in sset:
                        continue
                    for i in range(14):
                        if agg[1 + i]:
                            t_sums[i] += agg[1 + i]
                for sid, groups in tot_groups.items():
                    if sset is not None and sid not in sset:
                        continue
                    for (mk, prov_id), v in groups.items():
                        acc = t_rows_map.setdefault((mk, prov_id), [0, 0, 0, 0, 0, 0])
                        acc[0] += v[4]   # count
                        acc[1] += v[5]   # tot
                        acc[2] += v[0]   # inp
                        acc[3] += v[1]   # out
                        acc[4] += v[2]   # cr
                        acc[5] += v[3]   # cw
            sub_map = {}
            for (mk, prov_id, n, tot, inp, out, cr, cw) in sub_rows:
                sub_map[(mk, prov_id)] = [n, tot, inp, out, cr, cw]
            m_rows = []
            c_rows = []
            for key, tacc in t_rows_map.items():
                sc = sub_map.get(key)
                if sc is None:
                    m_rows.append((key[0], key[1], tacc[0], tacc[1], tacc[2], tacc[3], tacc[4], tacc[5]))
                    continue
                c_rows.append((key[0], key[1], sc[0], sc[1], sc[2], sc[3], sc[4], sc[5]))
                m_rows.append((key[0], key[1],
                               tacc[0] - sc[0], tacc[1] - sc[1], tacc[2] - sc[2],
                               tacc[3] - sc[3], tacc[4] - sc[4], tacc[5] - sc[5]))
            for (mk, prov_id, n, tot, inp, out, cr, cw) in sub_rows:
                if (mk, prov_id) not in t_rows_map:
                    c_rows.append((mk, prov_id, n, tot, inp, out, cr, cw))
            prov_c = {}
            c_models, c_cost = (_models_cost_from_rows(c_rows, None, prov_c)
                                if c_rows and _pricing is not None else (None, None))
            prov_m = {}
            m_models, m_cost = (_models_cost_from_rows(m_rows, None, prov_m)
                                if m_rows and _pricing is not None else (None, None))
            c_part = _agent_partition_pub(
                sums[0], sums[1], sums[2], sums[6], sums[3], sums[4], sums[5],
                0, 0, 0, sums[10], sums[11], sums[9], sums[12], sums[13],
                started=sums[14] or 0, ended=sums[15] or 0,
                cost=c_cost, models=c_models,
                provider_count=prov_c.get("count") if c_models is not None else None,
                provider_unknown=bool(prov_c.get("unknown")) if c_models is not None else False,
                prov_set=prov_c.get("set"))
            m_part = _agent_partition_pub(
                t_sums[0] - sums[0], t_sums[1] - sums[1], t_sums[2] - sums[2],
                t_sums[6] - sums[6], t_sums[3] - sums[3], t_sums[4] - sums[4],
                t_sums[5] - sums[5], 0, 0, 0,
                t_sums[10] - sums[10], t_sums[11] - sums[11], t_sums[9] - sums[9],
                t_sums[12] - sums[12], t_sums[13] - sums[13],
                started=(base or {}).get("started", 0) or 0,
                ended=(base or {}).get("last_at", 0) or 0,
                cost=m_cost, models=m_models,
                provider_count=prov_m.get("count") if m_models is not None else None,
                provider_unknown=bool(prov_m.get("unknown")) if m_models is not None else False,
                prov_set=prov_m.get("set"))
        combined = _agent_merge_partitions(m_part, c_part)
        combined.pop("turns", None)   # 分区轮数不在此层计算（子桶未记轮集合）；UI 从基座取
        result = {
            "status": "complete",
            "childrenSessions": sessions_c,
            "main": m_part, "children": c_part, "combined": combined,
        }
        if memo_key is not None:
            # 键里的状态版本 (epoch, sync_seq) 只增不减：版本一前进，旧条目永远不会再被命中，留着只是占
            # 内存（project 的键带全部成员 id，大会话库上一条几十 KB）。所以只留当前版本的条目。
            if _SCOPE_AU_CACHE_GEN[0] != memo_key[:2]:
                _SCOPE_AU_CACHE.clear()
                _SCOPE_AU_CACHE_GEN[0] = memo_key[:2]
            if len(_SCOPE_AU_CACHE) >= _SCOPE_AU_CACHE_MAX:
                _SCOPE_AU_CACHE.clear()
            _SCOPE_AU_CACHE[memo_key] = result
        return dict(result)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError, AttributeError):
        return None


def render_session_detail(con, prefix):
    """session:<id前缀>：会话总量 + 按模型 + 子代理明细（任务名与状态条"子智能体目录"同源）。"""
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_session_detail(con, prefix)
    prefix = (prefix or "").strip()
    if not prefix:
        return L("session 需要一个非空 id 前缀（session:<前缀>）",
                 "session requires a non-empty id prefix (session:<prefix>)")
    # 真实会话 id 形如 session_<hex>，含 LIKE 通配符 _/%；不转义会把 session_ab 前缀
    # 匹配到任意第三字符，且无 ORDER BY 时 rows[0] 可能选错会话。
    esc_prefix = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = esc_prefix + "%"
    rows = con.execute("select id from session where id like ? escape '\\'", (pattern,)).fetchall()
    if not rows:
        rows = con.execute(
            "select distinct session_id from model_usage where session_id like ? escape '\\'",
            (pattern,)).fetchall()
    if not rows:
        return L(f"未找到 id 前缀为 {prefix!r} 的会话",
                 f"No session found with id prefix {prefix!r}")
    sid = rows[0][0]
    sess = con.execute("select * from session where id=?", (sid,)).fetchone()
    u = session_usage(con, sid)
    head = L(f"■ 会话 {sid}", f"■ Session {sid}")
    if sess is not None:
        head += f"  {sess['title']}"
        if sess["directory"]:
            head += L(f"\n  目录: {sess['directory']}", f"\n  dir: {sess['directory']}")
    body = L(
        f"  {u['turns']} 轮 / {u['requests']} 次请求\n"
        f"  input {fmt(u['input'])} (其中 cache read {fmt(u['cache_read'])})  "
        f"output {fmt(u['output'])}  合计 {fmt(u['total'])}（合计=input+output，缓存读已含在 input 内）\n"
        f"  上下文容量 ≈ {fmt(u['last_request_input'])} tokens",
        f"  {u['turns']} turns / {u['requests']} requests\n"
        f"  input {fmt(u['input'])} (incl. cache read {fmt(u['cache_read'])})  "
        f"output {fmt(u['output'])}  total {fmt(u['total'])} (total=input+output; cache-read already inside input)\n"
        f"  context capacity ≈ {fmt(u['last_request_input'])} tokens")
    lines = [head, body]
    last = con.execute(
        "select max(completed_at) from model_usage where session_id=?", (sid,)).fetchone()[0]
    if last:
        lines.append(L(f"  最后活动: {_ts(last):%m-%d %H:%M}",
                       f"  last activity: {_ts(last):%m-%d %H:%M}"))
    mrows = con.execute(
        """select model_id, count(*) n, coalesce(sum(input_tokens),0),
                  coalesce(sum(output_tokens),0), coalesce(sum(computed_total_tokens),0)
           from model_usage where session_id=? and status='completed'
           group by model_id order by sum(computed_total_tokens) desc limit 6""",
        (sid,)).fetchall()
    if mrows:
        lines.append(L("  按模型:", "  By model:"))
        for r in mrows:
            lines.append(
                f"    {r['model_id']:<24} {r['n']:,}req  in {fmt(r[2])}  out {fmt(r[3])}  "
                f"{L('合计', 'total')} {fmt(r[4])}")
    sub_rows = con.execute(
        """select m.session_id, coalesce(s2.title,''), count(*),
                  coalesce(sum(m.computed_total_tokens),0), max(m.completed_at)
           from model_usage m join session s2 on m.session_id = s2.id
           where m.query_source in ('subagent','workflow_child') and s2.parent_id=? and m.status='completed'
           group by m.session_id order by max(m.completed_at) desc""", (sid,)).fetchall()
    if sub_rows:
        tasks = _sub_agent_tasks(con, sid)
        lines.append(L(
            f"  子代理: {len(sub_rows)} 个 / {sum(r[2] for r in sub_rows):,}req / "
            f"合计 {sum(r[3] for r in sub_rows):,}",
            f"  Subagents: {len(sub_rows)} / {sum(r[2] for r in sub_rows):,}req / "
            f"total {sum(r[3] for r in sub_rows):,}"))
        for r in sub_rows[:8]:
            name = tasks.get(r[0]) or r[1] or r[0]
            lines.append(
                f"    {fmt(r[3]):>8}  {r[2]:>3}req  {str(name).replace(chr(10), ' ')[:30]}  [{r[0][-6:]}]")
        if len(sub_rows) > 8:
            lines.append(L(f"    （另有 {len(sub_rows) - 8} 个）", f"    (…plus {len(sub_rows) - 8} more)"))
    return "\n".join(lines)


_SESSION_START_UNSET = object()


def _session_time_and_exc(con, sid, full):
    st = _incr_get(con)
    if st is not None and "time_exc" in st.ready and (not full or st.has_ctx_exc):
        slot = st.sess_time_exc.get(sid)
        if slot is None:
            return None, None, None, 0
        return slot[0], slot[1], slot[2], ((slot[3] if slot[3] is not None else 0) if full else 0)
    exc_sql = (", coalesce(max(case when context_exceeded=1 then coalesce(completed_at,started_at) end),0)"
               if full else "")
    row = con.execute(
        """select min(case when status='completed' then started_at end),
                  max(case when status='completed' then completed_at end),
                  max(completed_at)"""
                  + exc_sql + " from model_usage where session_id=?", (sid,)).fetchone()
    return row[0], row[1], row[2], (row[3] if full else 0)


def _session_start_ms(con, sid, srow=None, started=_SESSION_START_UNSET):
    """会话起点：首个已完成请求的 started_at；无请求（纯新建/纯问答）回退会话创建时间。
    供悬浮条「会话累计」tooltip 的起始时间展示用。"""
    if started is _SESSION_START_UNSET:
        r = con.execute(
            "select min(started_at) from model_usage where session_id=? and status='completed'",
            (sid,),
        ).fetchone()
        started = r[0] if r else None
    if started:
        return int(started)
    if srow is None:
        srow = con.execute("select time_created from session where id=?", (sid,)).fetchone()
    return int(srow["time_created"]) if srow and srow["time_created"] else 0


def _model_cost_groups(con, where, args):
    """completed 行按 (model_id, provider_id) 聚合的 token 分项分组（费用计算输入）。
    同模型经不同 provider 计费价不同，故聚合到二元组；展示层再按 model_id 合并。"""
    rows = con.execute(
        f"""select model_id, provider_id, coalesce(sum(input_tokens),0),
                   coalesce(sum(output_tokens),0), coalesce(sum(cache_read_input_tokens),0),
                   coalesce(sum(cache_creation_input_tokens),0)
            from model_usage where status='completed' and {where} group by model_id, provider_id""",
        args,
    ).fetchall()
    return [(r[0] or "", r[1] or "", r[2], r[3], r[4], r[5]) for r in rows]


def _session_models_cost(con, sid, per_model=None, prov_out=None):
    """模型明细 + 会话预估费用（v202）：单条 GROUP BY 查询同时产出计数/总量/费用。
    返回 (models 列表（按 total 降序，价表模块可用时带 cost_usd）, 会话总费用或 None)。
    价表模块缺失（旧运行目录未部署 token_pricing.py）时退回 v163 结构、总费用 None。
    per_model（小写模型键 → [rated_output, gen_ms]）可选：挂 avg_tps 供模型明细平均速度列。
    prov_out（dict）可选旁路：把范围级供应商统计写进 prov_out["count"]/["unknown"]
    （返回元组保持二元组不动，旧解包方不受影响）。"""
    if per_model is not None:
        st = _incr_get(con)
        try:
            if st is None or "all_projects" not in st.ready:
                raise KeyError("incremental aggregate not ready")
            groups = st.ap_sess_groups.get(sid)
            if groups is None:
                return [], (0.0 if _pricing is not None else None)
            names = st.ap_sess_mnames[sid]
            models_acc = {}
            for (key, _provider), value in groups.items():
                acc = models_acc.setdefault(key, [0, 0])
                acc[0] += value[4]
                acc[1] += value[5]
            models = [{"model": names[key], "requests": value[0], "total": value[1]}
                      for key, value in sorted(models_acc.items())]
            _attach_model_tps(models, per_model)
            if _pricing is None:
                # 价表缺失降级：groups 键 (model, provider) 仍恒在——与慢路径同口径写 prov_out
                if prov_out is not None:
                    prov_out["count"], prov_out["unknown"] = _scope_provider_stats(groups, prov_out)
                models.sort(key=lambda m: -m["total"])
                return models, None
            raw_groups = st.ap_sess_raw_groups[sid]
            costs = [(names[(model or "").lower()], provider) + tuple(raw_groups[(model, provider)])
                     for model, provider in raw_groups]
            total, per = _pricing.merge_model_costs(costs)
            prov_of = {}
            for model, prov, *_ in costs:
                prov_of.setdefault(model, prov)
            prov_n = _provider_counts(costs)
            if prov_out is not None:
                prov_out["count"], prov_out["unknown"] = _scope_provider_stats(costs, prov_out)
            for model in models:
                model["cost_usd"] = per.get(model["model"], 0.0)
                model["rates"] = _model_rates(model["model"], prov_of.get(model["model"], "")).get("rates")
                if prov_n.get(model["model"], 0) > 1:
                    model["providers"] = prov_n[model["model"]]
            models.sort(key=lambda m: -m["total"])
            return models, total
        except (AttributeError, KeyError, TypeError):
            pass
    models_acc = {}
    model_names = {}
    raw_groups = []
    for r in con.execute(
        """select model_id, provider_id, count(*), coalesce(sum(computed_total_tokens),0),
                  coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                  coalesce(sum(cache_read_input_tokens),0), coalesce(sum(cache_creation_input_tokens),0)
           from model_usage where session_id=? and status='completed'
           group by model_id, provider_id""", (sid,)).fetchall():
        raw_m = r[0] or ""
        m_key = raw_m.lower()
        model_names[m_key] = _canon_model_name(model_names.get(m_key), raw_m)
        a = models_acc.setdefault(m_key, [0, 0])
        a[0] += r[2]
        a[1] += r[3]
        raw_groups.append((raw_m, r[1] or "", r[4], r[5], r[6], r[7]))
    if prov_out is not None:
        prov_out["count"], prov_out["unknown"] = _scope_provider_stats(raw_groups, prov_out)
    models = [{"model": model_names[k], "requests": v[0], "total": v[1]} for k, v in models_acc.items()]
    _attach_model_tps(models, per_model)
    if _pricing is None:
        models.sort(key=lambda m: -m["total"])
        return models, None
    groups = [(model_names[(m or "").lower()], prov, inp, out, cr, cw)
              for m, prov, inp, out, cr, cw in raw_groups]
    total, per = _pricing.merge_model_costs(groups)
    prov_of = {}
    for model, prov, *_ in groups:
        prov_of.setdefault(model, prov)
    prov_n = _provider_counts(groups)
    for m in models:
        m["cost_usd"] = per.get(m["model"], 0.0)
        m["rates"] = _model_rates(m["model"], prov_of.get(m["model"], "")).get("rates")
        if prov_n.get(m["model"], 0) > 1:
            m["providers"] = prov_n[m["model"]]
    models.sort(key=lambda m: -m["total"])
    return models, total


def _model_rates(model_id, provider_id):
    """当前模型牌价（预估费用说明气泡展示）：价目表命中条目四价 + 命中键 + 命中层级
    tier（exact/fuzzy/default，Issue #574 附加元数据）。
    可选增强字段：模块缺失/查询任何失败返回 {}（字段省略，消费端隐藏该行）。"""
    if _pricing is None:
        return {}
    try:
        rates, key, tier = _pricing.lookup_full(model_id or "", provider_id or "")
        return {"rates": {"input": rates["input"], "output": rates["output"],
                          "cache_read": rates["cache_read"], "cache_write": rates["cache_write"],
                          "key": key, "tier": tier}}
    except Exception:
        return {}


def _provider_counts(groups):
    """同名模型在本范围内的去重 provider 数（模型行 providers 附加键，>1 才下发，
    供费用说明「显示价为首个供应商的牌价」提示）。
    groups: (归一化模型名, provider, ...) 迭代——沿用各链已取回的 (model, provider)
    分组行派生，不新增 SQL。"""
    provs = {}
    for g in groups:
        provs.setdefault(g[0], set()).add(g[1] or "")
    return {k: len(v) for k, v in provs.items()}


def _scope_provider_stats(groups, prov_out=None):
    """范围级供应商统计（usage-inspector 3.1）：整个范围的 distinct 非空 provider
    数与是否存在未知/未归属 provider，返回 (provider_count, has_unknown)。
    groups: (model, provider, ...) 迭代（字典键 (model, provider) 同构）——沿用各链
    已取回内存的分组行派生，不新增 SQL。与 _provider_counts（每模型 providers 数）
    同源不同口径：count 绝不是各模型 providers 相加，空串/NULL 不计入 count，
    仅以 has_unknown 单独说明（下发端只把 True 写成可选 provider_unknown 键）。
    prov_out 传入时旁路写出 ["set"]（3.2 主+子 combined 供应商数按集合去重用，
    JSON 序列化前由消费端转有序列表）。"""
    provs = set()
    unknown = False
    for g in groups:
        p = (g[1] or "").strip()
        if p:
            provs.add(p)
        else:
            unknown = True
    if prov_out is not None:
        prov_out["set"] = provs
    return len(provs), unknown


def _models_cost_from_rows(rows, per_model=None, prov_out=None):
    """_scope_models_cost 的纯后处理半（WP5.2 拆分）：
    输入已取回的分组行 (model_id, provider_id, count, Σtotal, Σin, Σout, Σcache_read,
    Σcache_creation)，产出 (models 明细, 费用总额)。行序即模型明细插入序（models.sort
    稳定，同 total 平局保持行序）——批查询按分组键升序给行，与原单会话 GROUP BY 的
    行序一致，见 _sub_models_cost_rows。计价失败返回 (None, None)，与拆分前逐字一致。
    prov_out（dict）可选旁路：计价成功后把范围级供应商统计写进 prov_out["count"]/
    ["unknown"]（返回元组保持二元组不动，旧解包方不受影响）。"""
    models_acc = {}
    model_names = {}
    raw_groups = []
    for r in rows:
        raw_m = r[0] or ""
        m_key = raw_m.lower()
        model_names[m_key] = _canon_model_name(model_names.get(m_key), raw_m)
        a = models_acc.setdefault(m_key, [0, 0])
        a[0] += r[2]
        a[1] += r[3]
        raw_groups.append((raw_m, r[1] or "", r[4], r[5], r[6], r[7]))
    groups = [(model_names[(m or "").lower()], prov, inp, out, cr, cw)
              for m, prov, inp, out, cr, cw in raw_groups]
    try:
        total, per = _pricing.merge_model_costs(groups)
    except Exception:
        return None, None
    if prov_out is not None:
        prov_out["count"], prov_out["unknown"] = _scope_provider_stats(groups, prov_out)
    prov_of = {}
    for model, prov, *_ in groups:
        prov_of.setdefault(model, prov)
    prov_n = _provider_counts(groups)
    models = [{"model": model_names[k], "requests": v[0], "total": v[1], "cost_usd": per.get(model_names[k], 0.0),
               "rates": _model_rates(model_names[k], prov_of.get(model_names[k], "")).get("rates")}
              for k, v in models_acc.items()]
    for m in models:
        if prov_n.get(m["model"], 0) > 1:
            m["providers"] = prov_n[m["model"]]
    _attach_model_tps(models, per_model)
    models.sort(key=lambda m: -m["total"])
    return models, total


def _turn_state_version(con, sid, covers=frozenset(), turn_id=None):
    st = _incr_get(con)
    if st is None or not st.sess_rev_complete:
        return None
    if turn_id:
        # 宿主不保证 time_updated 随内容更新；无法证明内容版本时保持原实时计算。
        return None
    try:
        cover_key = (tuple(sorted(covers.by_model.items())),
                     tuple(sorted(covers.by_provider)), tuple(sorted(covers.heterogeneous)))
    except AttributeError:
        cover_key = tuple(sorted(covers))
    return (st.epoch, st.sess_rev.get(sid, 0),
            _speed_pricing_gen(), cover_key)


def _scope_models_cost_rows(rows, prov_out=None):
    """_scope_models_cost 的内存行版：输入是已经取回的分组行 (model_id, provider_id, count, Σtotal,
    Σin, Σout, Σcache_read, Σcache_creation)，省掉那次范围扫描。异常语义与 _scope_models_cost 逐字
    一致：价表缺失 → (None, None)；后处理异常不在这一层吞（原 SQL 路径只吞查询异常，后处理异常穿到
    调用方的外层处理；计价失败由 _models_cost_from_rows 自己折成 (None, None)）。"""
    if _pricing is None:
        return None, None
    return _models_cost_from_rows(rows, None, prov_out)


def _scope_models_cost(con, where, args, per_model=None, prov_out=None):
    """按范围（本轮/今日/子代理）产出 (models 明细, 费用总额)，结构与 _session_models_cost 一致。
    v202：本轮/今日/子代理 tooltip 的模型明细块与费用行共用这一条分组查询。
    per_model（小写模型键 → [rated_output, gen_ms]）可选：挂 avg_tps 供模型明细平均速度列。
    prov_out（dict）可选旁路：同 _models_cost_from_rows——价表缺失/查询失败早退不写，
    消费端按 prov_out 未填充省键（与旧行为一致）。
    WP5.2：拆出纯后处理 _models_cost_from_rows 供 sub.list 批查询复用，本函数行为不变。"""
    if _pricing is None:
        return None, None
    try:
        rows = con.execute(
            f"""select model_id, provider_id, count(*), coalesce(sum(computed_total_tokens),0),
                       coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                       coalesce(sum(cache_read_input_tokens),0), coalesce(sum(cache_creation_input_tokens),0)
                from model_usage where status='completed' and {where} group by model_id, provider_id""",
            args,
        ).fetchall()
    except Exception:
        return None, None
    return _models_cost_from_rows(rows, per_model, prov_out)


def _scope_cost(con, where, args):
    """指定范围（本轮/今日）的预估费用总额。可选增强字段：模块缺失或查询/计价任何
    失败都返回 None（字段省略），不拖垮快照（同 provider_fallback 口径）。"""
    if _pricing is None:
        return None
    try:
        return _pricing.merge_model_costs(_model_cost_groups(con, where, args))[0]
    except Exception:
        return None


def _light_snapshot(con, sid, cfg):
    """recent 池轻量行（v8 瘦身）：两条聚合 SQL 出齐顶层计数，明细字段给空结构。
    状态条只渲染 1 个会话，recent 长尾行仅作会话切换兜底；兜底候选（force + latest +
    最近活跃前 2）恒为完整快照，轻量行只在极端长尾被兜底选中时降级显示（缺明细不缺计数）。
    sub.list 聚合数字置 0 而非缺失：overlay 的子代理面板/汇总按字段渲染，结构必须完整。"""
    u = session_usage(con, sid)
    scope = _FRAME_CONTEXT.get()
    srows_map = scope[3].get("session_rows") if (scope is not None and scope[0] is con) else None
    if srows_map is not None and sid in srows_map:
        srow = srows_map[sid]
    else:
        srow = con.execute(
            "select title, summary_additions, summary_deletions, summary_files, parent_id, time_created from session where id=?",
            (sid,),
        ).fetchone()
    started_ms, completed_at, latest_at, _ = _session_time_and_exc(con, sid, False)
    lr = (latest_at,)
    now_ms = int(time.time() * 1000)
    light_cost = None
    if _pricing is not None:
        st = _incr_get(con)
        if st is not None and "all_projects" in st.ready and st.ap_sess_raw_groups is not None:
            raw_g = st.ap_sess_raw_groups.get(sid)
            if not raw_g:
                light_cost = 0.0
            else:
                try:
                    light_cost = _pricing.merge_model_costs(
                        [(m, p, v[0], v[1], v[2], v[3]) for (m, p), v in raw_g.items()])[0]
                except Exception:
                    light_cost = None
        else:
            light_cost = _scope_cost(con, "session_id=?", (sid,))
    return {
        "sid": sid,
        "title": (srow["title"] if srow is not None else "") or "",
        "active": bool(lr[0] and now_ms - lr[0] < SESSION_TIMEOUT_MS),
        "turns": u["turns"], "requests": u["requests"], "input": u["input"],
        "output": u["output"], "reasoning": u["reasoning"], "cache_read": u["cache_read"],
        "cache_write": u["cache_write"], "total": u["total"], "tool_calls": u["tool_calls"],
        "retries": u["retries"], "ctx": u["last_request_input"],
        # v202 预估费用（可选增强字段，旧快照消费端按缺字段容错；模块缺失时省略）
        **({"cost_usd": light_cost} if _pricing is not None else {}),
        "updated": (_ts(lr[0]).strftime("%H:%M:%S") if lr[0] else ""),
        "started": _session_start_ms(con, sid, srow, started_ms),
        "avg_tps": 0,
        "speed_segs": [],
        "sub": {"requests": 0, "total": 0, "input": 0, "output": 0, "cache_read": 0,
                "reasoning": 0, "cache_write": 0, "active": False, "rate_avg": 0, "list": []},
        "tools": {"total": u["tool_calls"], "errors": 0, "list": []},
        "last_turn": dict(_EMPTY_TURN),
        "last": {"duration_ms": 0, "ttft_ms": 0, "model": "", "provider_id": "", "tps": 0, "startedAt": 0, "endedAt": 0},
        "code": {"add": (srow["summary_additions"] if srow is not None else None),
                 "del": (srow["summary_deletions"] if srow is not None else None),
                 "files": (srow["summary_files"] if srow is not None else None)},
        "ctx_exc": 0,
        "context_window": cfg["context_window"], "context_auto": False,
        "last_at": completed_at or 0,
        "is_sub": _is_sub_sid(sid),
        "sub_kind": _sub_kind_of(sid),   # 工作流支持：agent/workflow/空串，消费端按缺省容错
        "parent": (srow["parent_id"] if srow is not None else None),
    }


def hides_reasoning(model_id):
    """Claude 系列不单独上报思考 token：reasoning_tokens 恒为 0，output_tokens 却已含思考，
    且思考在 first_token_at 之前流出。按首字窗口计时会把思考期漏出分母（2026-10-15 真库：
    claude-opus-5-5 有 35% 请求按首字窗口超过 300 tok/s），须同含思考段一样从 started_at 起算。
    与 usage_stats.hides_reasoning 同源（支持远端单文件直跑兜底）。"""
    if _shared_hides_reasoning is not None:
        return _shared_hides_reasoning(model_id)
    return "claude" in (model_id or "").lower()


_COVERS_TTL_S = 60.0
_COVERS_CACHE = {"ts": 0.0, "set": frozenset(), "rules": None, "wm": None}   # 首块落章判定缓存（按水位隔离，原地更新）


def _is_finite_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf")


class _FallbackCoverRules:
    """远端单文件直跑（无 usage_stats.py）时的三态兜底规则，语义与 usage_stats.FirstTokenCoverRules 同构。"""
    __slots__ = ("by_model", "by_provider", "heterogeneous")

    def __init__(self, by_model=None, by_provider=frozenset(), heterogeneous=frozenset()):
        self.by_model = dict(by_model) if by_model else {}
        self.by_provider = frozenset(by_provider)
        self.heterogeneous = frozenset(heterogeneous)

    def covers(self, provider_id, model_id=None):
        if not provider_id:
            return False
        if model_id is not None:
            key = (provider_id, model_id)
            if key in self.by_model:
                return self.by_model[key]
        if provider_id in self.heterogeneous:
            return False
        return provider_id in self.by_provider

    def __contains__(self, provider_id):
        return provider_id in self.by_provider and provider_id not in self.heterogeneous

    def __eq__(self, other):
        if isinstance(other, _FallbackCoverRules):
            return (self.by_model == other.by_model
                    and self.by_provider == other.by_provider
                    and self.heterogeneous == other.heterogeneous)
        return NotImplemented


def _provider_first_token_covers(con, wm=None):
    """「首块即落章」的 provider 集合（保持 frozenset[str] 返回，底层委派
    usage_stats.query_first_token_covers；v540 按 (dbkey, max_rowid) 水位隔离，
    消除跨库污染与 60s 翻转滞后；内存库不跨调用缓存）。
    测试改库后仍兼容重置 _COVERS_CACHE（ts=0.0 表示未缓存）。"""
    if con is None:
        return frozenset()
    now = time.monotonic()
    if wm is None:
        wm = _usage_watermark(con)
    if (wm is not None and _COVERS_CACHE["ts"] > 0.0
            and now - _COVERS_CACHE["ts"] < _COVERS_TTL_S
            and _COVERS_CACHE.get("wm") == wm
            and _COVERS_CACHE.get("set") is not None):
        return _COVERS_CACHE["set"]
    if _query_first_token_covers is not None:
        res = _query_first_token_covers(con)
    else:
        out = set()
        try:
            rows = con.execute(
                """select provider_id, count(*) n,
                          sum(reasoning_tokens) sx, sum(time_to_first_token_ms) sy,
                          sum(reasoning_tokens * time_to_first_token_ms) sxy,
                          sum(reasoning_tokens * reasoning_tokens) sxx
                   from model_usage
                   where status = 'completed'
                     and reasoning_tokens > 0 and time_to_first_token_ms is not null
                     and time_to_first_token_ms >= 0
                     and provider_id is not null and provider_id != ''
                   group by provider_id""").fetchall()
            for r in rows:
                n = r[1] or 0
                sx = r[2] or 0
                denom = n * (r[5] or 0) - sx * sx
                if n < 5 or denom <= 0:
                    continue
                slope = (n * (r[4] or 0) - sx * (r[3] or 0)) / denom
                if slope < 2.0:
                    out.add(r[0])
        except sqlite3.Error:
            out = set()
        res = frozenset(out)
    if wm is not None:
        keep_rules = _COVERS_CACHE.get("rules") if _COVERS_CACHE.get("wm") == wm else None
        _COVERS_CACHE.update(ts=now, set=res, rules=keep_rules, wm=wm)
    else:
        _COVERS_CACHE.update(ts=0.0, set=res, rules=None, wm=None)
    return res


def _provider_first_token_cover_rules(con, wm=None, use_cache=True):
    """三态「首块即落章」规则（v540：模型级优先 + 异构中转站 fail-closed，
    按 (dbkey, max_rowid) 水位隔离缓存；单文件远端部署内联同构兜底）。"""
    rules_cls = _FirstTokenCoverRules or _FallbackCoverRules
    if con is None:
        return rules_cls()
    now = time.monotonic()
    if use_cache:
        if wm is None:
            wm = _usage_watermark(con)
        if (wm is not None and _COVERS_CACHE["ts"] > 0.0
                and now - _COVERS_CACHE["ts"] < _COVERS_TTL_S
                and _COVERS_CACHE.get("wm") == wm
                and _COVERS_CACHE.get("rules") is not None):
            return _COVERS_CACHE["rules"]
    if _query_first_token_cover_rules is not None:
        res = _query_first_token_cover_rules(con)
    else:
        by_model = {}
        verdicts = {}
        prov_agg = {}
        try:
            rows = con.execute(
                """select provider_id, model_id, count(*) n,
                          sum(reasoning_tokens) sx, sum(time_to_first_token_ms) sy,
                          sum(reasoning_tokens * time_to_first_token_ms) sxy,
                          sum(reasoning_tokens * reasoning_tokens) sxx
                   from model_usage
                   where status = 'completed'
                     and reasoning_tokens > 0 and time_to_first_token_ms is not null
                     and time_to_first_token_ms >= 0
                     and provider_id is not null and provider_id != ''
                   group by provider_id, model_id""").fetchall()
            for r in rows:
                pid, mid = r[0], r[1]
                n, sx, sy, sxy, sxx = r[2] or 0, r[3] or 0, r[4] or 0, r[5] or 0, r[6] or 0
                agg = prov_agg.get(pid)
                if agg is None:
                    prov_agg[pid] = [n, sx, sy, sxy, sxx]
                else:
                    agg[0] += n; agg[1] += sx; agg[2] += sy; agg[3] += sxy; agg[4] += sxx
                denom = n * sxx - sx * sx
                if mid is not None and mid != "" and n >= 5 and denom > 0:
                    v = ((n * sxy - sx * sy) / denom) < 2.0
                    by_model[(pid, mid)] = v
                    verdicts.setdefault(pid, set()).add(v)
        except sqlite3.Error:
            return rules_cls()
        hetero = frozenset(pid for pid, vs in verdicts.items() if True in vs and False in vs)
        by_prov = set()
        for pid, agg in prov_agg.items():
            if pid in hetero:
                continue
            pn, psx, psy, psxy, psxx = agg
            pdenom = pn * psxx - psx * psx
            if pn >= 5 and pdenom > 0 and ((pn * psxy - psx * psy) / pdenom) < 2.0:
                by_prov.add(pid)
        res = rules_cls(by_model, by_prov, hetero)
    if use_cache:
        if wm is not None:
            keep_set = _COVERS_CACHE.get("set") if _COVERS_CACHE.get("wm") == wm else None
            _COVERS_CACHE.update(ts=now, set=keep_set, rules=res, wm=wm)
        else:
            _COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
    return res


def _row_gen_ms(r, covers=frozenset()):
    """按 usage_stats.row_gen_ms / token_rate.py 同款口径算一行 model_usage 的生成时长；
    窗口起点与 usage_stats.row_window_start 同构——首字有效按思考形态选窗，无首字
    （宿主对直出工具调用的请求常不记首字）回退 started_at 取最宽诚实窗口，两者皆
    无效才返回 None。
    底层计算委派 usage_stats.row_gen_ms（支持远端单文件直跑无 usage_stats.py 时的内联兜底）。"""
    if _shared_row_gen_ms is not None:
        return _shared_row_gen_ms(r, covers, hides_reasoning_fn=hides_reasoning)
    ft, ct, st = r["first_token_at"], r["completed_at"], r["started_at"]
    st_ok = _is_finite_num(st) and st >= 0
    if _is_finite_num(ft) and ft > 0:
        rt = r["reasoning_tokens"] or 0
        mid = r["model_id"]
        if (_is_finite_num(rt) and rt > 0) or hides_reasoning(mid):
            try:
                pid = r["provider_id"]
            except (KeyError, IndexError):
                pid = None
            is_covered = covers.covers(pid, mid) if hasattr(covers, "covers") else (pid in covers)
            if not is_covered:
                if not (st_ok and ct > st):
                    return None
                return ct - st   # 推理前置/Claude/判定缺证据：窗口前移到 started_at（与首字时刻无关，ct<=ft 也不例外）
        if not (_is_finite_num(ct) and ct > ft):
            return None
        return ct - ft
    if st_ok and _is_finite_num(ct) and ct > st:
        return ct - st   # 无首字（直出工具调用常见）：窗口前移 started_at，与思考模型同口径族
    return None


def _rate_sample(row, covers=frozenset()):
    if row and (row["output_tokens"] or 0) > 0:
        gen_ms = _row_gen_ms(row, covers)
        if gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
            return {"tps": round(row["output_tokens"] / (gen_ms / 1000), 1),
                    "startedAt": row["started_at"] or 0, "endedAt": row["completed_at"] or 0}
    return None


def _last_valid_rate(con, sid, last, covers=frozenset(), is_child=False):
    """最近有效生成速度及同一请求的起止；最多回查 3 倍扫描窗（60 条），缺有效样本时隐藏。
    v540：主会话限定 main_turn/NULL（防 compact 等辅助源污染 last.tps），子代理/工作流
    子会话放行 subagent/workflow_child（不误伤子代理只读分栏）。"""
    sample = _rate_sample(last, covers)
    if sample is not None:
        return sample
    src_cond = (
        "(query_source is null or query_source in ('subagent','workflow_child'))"
        if is_child else
        "(query_source is null or query_source='main_turn')"
    )
    rows = con.execute(
        f"""select output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id
           from model_usage where session_id=? and status='completed' and {src_cond}
           order by completed_at desc limit ?""",
        (sid, _TPS_LOOKBACK * 3),
    ).fetchall()
    for row in rows:
        sample = _rate_sample(row, covers)
        if sample is not None:
            return sample
    return {"tps": 0, "startedAt": 0, "endedAt": 0}


def _turn_rate(rows, covers=frozenset(), per_model=None):
    """加权速度聚合：Σ有效输出 ÷ Σ有效生成窗口。per_model 可选——传字典则同遍循环
    按 model_id 小写累加 {rated_output, gen_ms}（与范围总量同口径，仅有效段进分子分母；
    逐模型均速=该两项经 _rated_tps 合成），供模型明细「平均速度」列复用，零新增扫描。"""
    output, unrated, duration = 0, 0, 0
    for row in rows:
        tokens = row["output_tokens"] or 0
        gen_ms = _row_gen_ms(row, covers)
        if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
            output += tokens
            duration += gen_ms
            if per_model is not None:
                acc = per_model.setdefault((row["model_id"] or "").lower(), [0, 0])
                acc[0] += tokens
                acc[1] += gen_ms
        else:
            unrated += tokens
    return {"tps": round(output / (duration / 1000), 1) if duration else 0,
            "rated_output": output, "unrated_output": unrated, "gen_ms": duration}


def _rated_tps(tokens, gen_ms):
    """加权平均 t/s：Σ有效 output ÷ Σ有效生成窗口；窗口为 0（无有效样本）时返回 0。"""
    return round(tokens / (gen_ms / 1000), 1) if gen_ms else 0


def _attach_model_tps(models, per_model):
    """把 per_model（小写模型键 → [rated_output, gen_ms]）的加权均挂到模型明细行。
    模型对象已按小写键归一，键对齐即可；无有效段（gen_ms=0）写 0，消费端显 —。"""
    if per_model is None:
        return models
    for m in models:
        key = (m.get("model") or "").lower()
        out, ms = per_model.get(key, (0, 0))
        m["avg_tps"] = _rated_tps(out, ms)   # 无有效段（含空字典）=0，消费端显 —
    return models


def _speed_turns(con, session_ids, covers):
    """v253：按会话集合取真实已完成 main_turn 轮，按轮完成时间升序。

    每行 = 一次用户提问对应的完整模型轮（turn_id 分组；NULL turn_id 的旧行按会话各自
    归并一组）。速度分子/分母严格复用 _speed_segments 同款口径：_row_gen_ms 生成窗口 +
    200ms–1h 有效段过滤、辅助 query_source 与子代理行不计、碎段只计 i/o/n 不进分母；
    轮归属取轮内最后完成时间，跨时间边界不重复计入两个桶。
    v253 轮字段（短键 + 索引表压缩帧体积）：s=会话 id、t=轮完成时刻、b=轮起始（hover
    卡显示完整区间）、out=Σ有效输出（速度分子）、ms=Σ有效生成窗口（速度分母）、
    i/o=轮内已完成行输入/输出合计（input 已含缓存、output 已含思考，不重复相加）、
    n=请求数、msl=按有效输出排序的 [模型, 输出, 生成窗口ms, 请求数] 明细（v384 四元组：
    ms=该模型通过窗口过滤行的 Σ窗口毫秒、n=该模型本轮已完成行数含无效窗口行，仅 out>0
    入列；_speed_history 转索引时按 (model, provider) 建身份表并剥掉末位 provider）、
    c=轮预估费用 USD（价表可能含兜底均价，展示层恒标「含兜底估价」，不冒充完整牌价）。
    tk（v457）=与 msl 顺序对齐的每模型 Token 总消耗
    （输入+输出，含无效窗口行）；仅多模型轮、或存在未入列模型（out=0 / 超出 8 条帽）
    的 token 时携带——缺席即「恰一个入列模型且其 token 恰等于轮的 i+o」，渲染端直接
    取轮级合计（单模型轮占多数，省帧体积）。
    刻意不存 v（单点 t/s）：渲染端所有柱/桶/均值一律按 Σout÷Σms 重算，杜绝算术平均。
    返回 (turns, session_rows)：session_rows 供顶部名称表一次性取会话名/项目归属。"""
    if not session_ids:
        return [], {}
    ids = list(session_ids)
    # 有界：先按库全局取最近 N 个完成轮窗口，再只取这些 (sid,turn_id) 的行——不整表捞行
    windows = [tuple(r) for r in con.execute(
        """select session_id, turn_id, max(completed_at) as ct
           from model_usage where status='completed'
             and (query_source is null or query_source='main_turn')
             and completed_at is not null
           group by session_id, turn_id order by ct desc limit ?""",
        (_SPEED_HISTORY_MAX_TURNS,))]
    wanted = set(ids)
    windows = [w for w in windows if w[0] in wanted]
    if not windows:
        return [], {}
    groups, null_pairs = {}, []
    for sid, tid, _ in windows:
        if tid is None:
            null_pairs.append(sid)
        groups.setdefault(sid, {})[tid] = []
    for sid, tids in groups.items():
        real = [t for t in tids if t is not None]
        for i in range(0, len(real), 400):
            part = real[i:i + 400]
            qm = ",".join("?" * len(part))
            for row in con.execute(
                f"""select turn_id, output_tokens, input_tokens, cache_read_input_tokens,
                           cache_creation_input_tokens, first_token_at, completed_at, started_at,
                           reasoning_tokens, model_id, provider_id
                    from model_usage where session_id=? and status='completed'
                      and (query_source is null or query_source='main_turn') and turn_id in ({qm})""",
                (sid, *part)):
                groups[sid][row["turn_id"]].append(row)
    # turn_id 缺失的旧行：按会话归并一组（与 _speed_segments 的 NULL 轮同款防御上限）
    for sid in dict.fromkeys(null_pairs):
        rows = con.execute(
            """select output_tokens, input_tokens, cache_read_input_tokens,
                      cache_creation_input_tokens, first_token_at, completed_at, started_at,
                      reasoning_tokens, model_id, provider_id
               from model_usage where session_id=? and status='completed'
                 and (query_source is null or query_source='main_turn') and turn_id is null
               order by completed_at desc, rowid desc limit 500""",
            (sid,)).fetchall()
        if rows:
            groups[sid][None] = rows
    srows = {}
    try:
        for i in range(0, len(ids), 400):
            part = ids[i:i + 400]
            qm = ",".join("?" * len(part))
            for r in con.execute(
                    f"select id, title, project_id, directory from session where id in ({qm})", part):
                srows[r["id"]] = r
    except sqlite3.Error:
        srows = {}   # 旧库/列漂移：元数据降级为 sid 自身，不拖垮可选增强字段
    out = []
    for sid, by_tid in groups.items():
        for tid, rows in by_tid.items():
            if not rows:
                continue
            valid_out = valid_ms = tin = tout = 0
            models, cost_groups = {}, {}
            t0 = None
            t1 = max((r["completed_at"] or 0) for r in rows)
            for row in rows:
                tokens = row["output_tokens"] or 0
                inp = row["input_tokens"] or 0
                tin += inp
                tout += tokens
                st = row["started_at"] or 0
                if st and (t0 is None or st < t0):
                    t0 = st
                key = (row["model_id"] or "", row["provider_id"] or "")
                cg = cost_groups.setdefault(key, [0, 0, 0, 0])
                cg[0] += inp
                cg[1] += tokens
                cg[2] += row["cache_read_input_tokens"] or 0
                cg[3] += row["cache_creation_input_tokens"] or 0
                gen_ms = _row_gen_ms(row, covers)
                # v384 模型级速度：每行都登记模型——n 计该模型本轮全部已完成行（含无效
                # 窗口行），ms 只累加通过窗口过滤的有效行（渲染端按 Σout÷Σms 算模型速度）
                m = models.setdefault(key, {"out": 0, "ms": 0, "n": 0, "tok": 0})
                m["n"] += 1
                m["tok"] += inp + tokens   # v457：每模型 Token 总消耗，含无效窗口行
                if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                    valid_out += tokens
                    valid_ms += gen_ms
                    m["out"] += tokens
                    m["ms"] += gen_ms
            if not valid_ms or not t1:
                continue   # 无有效生成窗口的轮不参与任何速度统计（不显误导性 0 t/s）
            # 短键 + 顶部名称/模型表：每轮只带索引，避免长 sid/项目名/模型名在千轮帧里重复
            t = {"s": sid, "t": t1, "b": t0 or t1,
                 "out": valid_out, "ms": valid_ms,
                 "i": tin, "o": tout, "n": len(rows)}
            ml = sorted(models.items(), key=lambda kv: -kv[1]["out"])
            top = [(k, v) for k, v in ml if v["out"] > 0][:8]
            # 预索引条目末位带 provider_id：_speed_history 以 (model, provider) 二元组建
            # mnames/mkeys 身份表，转索引后剥掉——同名牌不同 provider 不再共享身份
            t["msl"] = [[k[0], v["out"], int(v["ms"]), v["n"], k[1]] for k, v in top]
            # v457：未入列模型（out=0 或超出 8 条帽）的 token——有则单靠 msl 还原不了
            # 轮级合计，须带 tk；多模型轮同理（见函数注释）
            other_tok = sum(v["tok"] for _, v in ml[len(top):])
            if len(top) > 1 or other_tok > 0:
                t["tk"] = [v["tok"] for _, v in top]
            if _pricing is not None:
                try:
                    groups_in = [(k[0], k[1], g[0], g[1], g[2], g[3])
                                 for k, g in cost_groups.items()]
                    if groups_in:
                        t["c"] = _pricing.merge_model_costs(groups_in)[0]
                        # 价表对未命中模型用 DEFAULT_RATES 兜底均价，且 merge_model_costs
                        # 不回传命中层级——无法证明"完整牌价"。不置 cf：渲染端一律标
                        # 「含兜底估价」，绝不把可能含兜底的费用冒充完整价格。
                except Exception:
                    pass   # 计价失败省略费用字段，展示层显"暂无估价"
            out.append(t)
    out.sort(key=lambda x: (x["t"], x["s"], x["b"]))
    return out, srows


def _speed_history(con, sid=""):
    st = _incr_get(con)
    if st is not None:
        return st.get_speed_history(con)
    """v254：速度 Tooltip 统一数据面——始终产出本库**全部**会话的有界轮表。

    同一帧快照会推给所有窗口/分栏，所以这里不做 pane 级过滤：渲染端按本 pane 可信
    sid + pids 项目表自行判定「会话/项目/全部」范围（多窗互不串数据）。sid 仅作诊断。
    全库是「全部」范围的必然要求；远端身份下渲染端禁用「全部」并明示降级，不借本地
    冒充远端历史。本地与远端不跨库拼接：远端旧版无本字段时整块不渲染。"""
    covers = _provider_first_token_cover_rules(con)
    try:
        all_ids = [r[0] for r in con.execute("select id from session")]
    except sqlite3.Error:
        all_ids = []
    turns, srows = _speed_turns(con, all_ids, covers)
    try:
        window_n = con.execute(
            """select count(*) from (select session_id, turn_id from model_usage
               where status='completed' and (query_source is null or query_source='main_turn')
               group by session_id, turn_id limit ?)""",
            (_SPEED_HISTORY_MAX_TURNS + 1,)).fetchone()[0]
    except sqlite3.Error:
        window_n = len(turns)
    # 名称表：sid → [会话名, project_id, 项目名]；只在轮里出现过的会话才输出，
    # 渲染端按会话/项目比较维度取标签与归属，长字符串不随千轮重复进帧。
    # 索引表：长 sid/项目名/模型名各只存一份，轮里改存整数下标——帧体积从 ~540KB
    # 降到 ~160KB，避免 1.5s 泵每窗重复推长字符串（渲染端按表还原，数值零损失）。
    # v384：模型身份键从名牌改为 (model, provider) 二元组——mnames 仍存显示名 model_id，
    # 平行的 mkeys[i] = provider_id + "\x1f" + model_id（provider 缺失用空串），同名牌
    # 不同 provider 的模型获得独立身份；缺席 mkeys 的旧帧渲染端退化为按名称识别。
    sid_idx, sids, snames, pids, mname_idx, mnames, mkeys = {}, [], [], [], {}, [], []
    for t in turns:
        k = t["s"]
        if k not in sid_idx:
            sid_idx[k] = len(sids)
            sids.append(k)
        sr = srows.get(k)
        sn = (sr["title"] if sr is not None else "") or k
        # snames/pids 都按 sid 下标一一对应（渲染端 spdUnpack 用 snames[r.s]/pids[r.s]）
        while len(snames) <= sid_idx[k]:
            snames.append("")
        snames[sid_idx[k]] = sn[:120]
        pid = (sr["project_id"] if sr is not None else "") or ""
        pdir = ((sr["directory"] if sr is not None else "") or "").replace("\\", "/").rstrip("/")
        pn = pdir.rsplit("/", 1)[-1] if pdir else (pid or k)
        # pids 按 sid 下标一一对应（渲染端 spdUnpack 用 pids[r.s] 取项目归属）
        while len(pids) <= sid_idx[k]:
            pids.append(["", ""])
        pids[sid_idx[k]] = [pid, pn]
        for p in t["msl"]:
            mk = (p[0], p[4])
            if mk not in mname_idx:
                mname_idx[mk] = len(mnames)
                mnames.append(p[0])
                mkeys.append((p[4] or "") + "\x1f" + (p[0] or ""))
    for t in turns:
        t["s"] = sid_idx[t["s"]]
        t["msl"] = [[mname_idx[(p[0], p[4])], p[1], p[2], p[3]] for p in t["msl"]]
    # 轮按 (完成时间, 会话, 起始) 升序；相邻时间差通常 < 2^31 ms，delta 编码省掉大整数
    prev = 0
    for t in turns:
        cur = t["t"]
        t["t"] = cur - prev
        prev = cur
    return {
        "source": "local",               # 数据源边界：远端身份下渲染端禁用「全部」
        "sids": sids,                    # 会话 id 索引表
        "snames": snames,                # 会话名索引表（按 sid 下标取）
        "pids": pids,                    # [project_id, 项目名] 索引表（按 sid 下标取）
        "mnames": mnames,                # 模型名索引表（显示名=model_id）
        "mkeys": mkeys,                  # 模型身份索引表（provider_id+"\x1f"+model_id，与 mnames 平行）
        "turns": turns,                  # 单一事实源：全部筛选/聚合在渲染端按同一公式推导
        "truncated": window_n > _SPEED_HISTORY_MAX_TURNS,
    }


def _speed_history_cached(con, sid=""):
    """按库文件身份的 2s 短缓存。轮表是全库统一数据、与 pane 无关，key 不含 sid
    （避免会话切换产生新键）；内存库不缓存。独立 _SPEED_CACHE 不挤掉 _AGG_CACHE
    里的 scan/today/todaydetail 热条目（_cached_project 同款教训）。"""
    dbkey = _db_cache_key(con)
    if dbkey is None:
        val = _speed_history(con, sid)
        _rev_new("speed_history", val)   # 规则 27：真算即换代（内存库每帧真算，rev 每帧不同）
        return val
    key = dbkey
    hit = _SPEED_CACHE.get(key)
    now = int(time.time() * 1000)
    pricing_gen = _speed_pricing_gen()
    if hit:
        if now - hit[0] < _SPEED_HISTORY_TTL_MS:
            return hit[1]
        cached_meta = _SPEED_META.get(key)
        metadata = _speed_session_metadata(con, hit[1].get("sids", ()))
        # 冷算 0.15~0.7s（大库）：流式期间 model_usage 恒定，水位未变就别重扫（泵 1.5s < TTL 2s 曾致约一半帧重算）
        if (cached_meta == (metadata, pricing_gen)
                and _wm_alive(_SPEED_WM, key, hit, con, now)):
            return hit[1]
    wm = _usage_watermark(con)
    val = _speed_history(con, sid)
    _rev_new("speed_history", val)   # 规则 27：真算即换代；上面两条命中路径返回同一对象、rev 不变
    if len(_SPEED_CACHE) > 4:
        _SPEED_CACHE.clear()
        _SPEED_WM.clear()
        _SPEED_META.clear()
    metadata = _speed_value_metadata(val)
    _SPEED_CACHE[key] = (now, val)
    _SPEED_META[key] = (metadata, pricing_gen)
    if wm is None or not (isinstance(val, dict) and val.get("turns")):
        _SPEED_WM.pop(key, None)   # 空轮表可能是查询降级（session 表读失败等）的结果：不延长，仍按 TTL 重试
    else:
        _SPEED_WM[key] = wm
    return val

def _speed_history_stale():
    """v257：跨 dbkey 取缓存里最近一份成功轮表（写库后 mtime/ino 变键，按键取不到旧值；
    条目最多 5 个，遍历廉价）。轮表是全库统一数据、与 pane 无关，库文件被替换的极端场景
    下分钟级陈旧也可接受（渲染端历史统计，下一帧成功即覆盖）。"""
    now = int(time.time() * 1000)
    best = None
    for hit in _SPEED_CACHE.values():
        if now - hit[0] <= _SPEED_HISTORY_STALE_MS and (best is None or hit[0] > best[0]):
            best = hit
    return best[1] if best else None


def _speed_history_safe(con, sid=""):
    """可选增强字段的统一入口：查询失败/旧库缺列/无本地连接返回 None（渲染端判空），
    不拖垮整帧快照；与 provider_fallback/project 的可选字段降级同款口径。
    v257：失败先短重试一次（新常驻进程首查撞上完成轮写窗口时，50ms 后 WAL 多半已放行；
    缓存 TTL 内不重扫，失败路径本就低频），再失败回退最近一次成功轮表（stale 上限见常量）
    ——热重载后的首帧若恰逢失败，渲染端粘性缓存为空会闪回旧版整卡。"""
    if con is None:
        return None
    try:
        return _speed_history_cached(con, sid)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError, AttributeError):
        pass
    try:
        time.sleep(0.05)
        return _speed_history_cached(con, sid)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError, AttributeError):
        pass
    try:
        return _speed_history_stale()
    except Exception:
        return None


def _peak_plan_version_cfg(cfg):
    """config.json pricing.peak_plan_version（v545）：用户钉套餐代际（v2/v3），
    缺省/空/非法值由 token_pricing 归一为自动（version_override 空串）。"""
    try:
        p = (cfg or {}).get("pricing")
        v = p.get("peak_plan_version") if isinstance(p, dict) else None
    except Exception:
        return ""
    return str(v or "").strip()


def _peak_segment_safe(version_override=""):
    """peak 段：纯函数现算，任何异常返回 None
    （渲染端判空静默），不拖垮整帧快照；价表模块缺失（旧运行目录）同 None。
    version_override：配置钉套餐代际（pricing.peak_plan_version），透传纯函数归一。"""
    if _pricing is None:
        return None
    try:
        return _pricing.peak_snapshot_segment(version_override=version_override)
    except Exception:
        return None


def _speed_days(con):
    st = _incr_get(con)
    if st is not None:
        return st.get_speed_days(con)
    """v384：全历史按**本地自然日**聚合的日桶帧——
    解决轮表 6000 轮上限对「全部」视图的截断。聚合口径与 _speed_turns 完全同源：已完成
    main_turn 行、_row_gen_ms 生成窗口 + 200ms–1h 有效段过滤、covers 特例，辅助
    query_source 与子代理行不计。日界一律 datetime.fromtimestamp 本地日历推导（DST/
    月末/跨年由标准库保证），禁止按固定 86400000 毫秒整除推日。
    日桶 [out, ms, n, turns, capFlag, msl, tk]：out/ms=当日通过窗口过滤行的 Σ有效输出/Σ窗口
    （分母分子完整精确）；n=当日已完成行数（含无效窗口行）；turns=当日 distinct 轮数，
    非空 turn_id 按 (sid, turn_id) 复合键去重，turn_id 为 NULL 的旧行按每行一个独立计次
    （_speed_turns 把 NULL 行按会话归并一组，这里逐行计次是更细的可控口径，渲染端只做
    展示不做跨帧对账）；capFlag=1 表示当日模型列表 >_SPEED_DAYS_MAX_MODELS(8) 条被截断
    （日级总量不受影响）；msl 为**打平五元组序列** [mIdx,out,ms,n,tn, mIdx,out,ms,n,tn,
    ...]——每模型 5 个元素连续排列、省掉内层括号压帧体积（≤8 模型即 ≤40 个数字；旧版
    嵌套形态 msl[0] 是数组、新形态是数字，JS 端按 Array.isArray(msl[0]) 区分新旧）。
    条目按 out 降序、仅 out>0 的模型入列（与 _speed_turns 一致；out=0 的模型只计入日级
    总量不进身份列表），tn=当日含该模型已完成行（不论窗口有效性）的 distinct 轮数，
    与日级 turns 同款 NULL 行逐行计次。
    第 7 位 tk（v457，spec §25）=[tin, tout, 每模型 token…]：tin/tout=当日**全部**已完成
    main_turn 行的输入/输出合计（含无效窗口行，input 已含缓存、output 已含思考）；其后
    与 msl 五元组逐条对齐的该模型当日 Token 总消耗（输入+输出）。空日不带（仍 6 个 0）。
    每模型段不是每天都带（spec §8 帧体积预算，满帧多 45%）：恰一个入列模型的日只带合计
    （渲染端按契约取该模型 token=合计；这类日在筛选下只有全选或整行剔除两态，推导值不参与
    显示）；多模型日只给最近 _SPEED_DAYS_TK_DAYS 天携带，更早的只带合计（筛选后该日各
    模型 token 未知，渲染端不出行）。
    旧渲染端按前 6 位下标读取、看不见第 7 位；msl 步长恒为 5 不得改（旧渲染端按 5 解析）。
    truncated=1 表示存在早于窗口起点（今天往前 _SPEED_DAYS_MAX_DAYS 个本地日）的已完成
    行，渲染端据此明示「已截断」；早于起点/晚于今天的时间戳行（时钟偏移）不进任何桶，
    不伪造未来日。mnames/mkeys 与 speed_history 同款 (model, provider) 身份表。"""
    covers = _provider_first_token_cover_rules(con)
    today0 = _day_start()
    start0 = today0 - timedelta(days=_SPEED_DAYS_MAX_DAYS - 1)
    start_ms = _epoch_ms(start0)
    start_date = start0.date()
    bounds = _speed_day_bounds(start_date, _SPEED_DAYS_MAX_DAYS)
    n_days = _SPEED_DAYS_MAX_DAYS
    probe = con.execute(
        """select min(completed_at) from model_usage where status='completed'
             and (query_source is null or query_source='main_turn')
             and completed_at is not null""").fetchone()
    truncated = 1 if probe and probe[0] is not None and probe[0] < start_ms else 0
    days = {}   # 窗口内日序号 → [out, ms, n, 轮键集合, 模型字典, 输入合计, 输出合计]；空日不建桶
    mname_idx, mnames, mkeys = {}, [], []
    for row in con.execute(
            """select rowid, output_tokens, input_tokens, completed_at, turn_id, session_id,
                      model_id, provider_id, first_token_at, started_at, reasoning_tokens
               from model_usage where status='completed'
                 and (query_source is null or query_source='main_turn')
                 and completed_at is not null"""):
        ct = row["completed_at"]
        if ct < start_ms:
            continue
        # 日归属：边界表二分（与逐行 fromtimestamp().date() 同义，bounds 恰为各日本地零点）
        idx = bisect_right(bounds, ct) - 1
        if idx < 0:
            continue   # 起点判定冗余防御（ct >= start_ms 恒 idx>=0）
        if idx >= n_days:
            continue   # 未来时间戳（时钟偏移）不伪造日桶
        b = days.get(idx)
        if b is None:
            b = days[idx] = [0, 0, 0, set(), {}, 0, 0]
        # 轮身份：非空 turn_id 用 (sid, turn_id)；NULL 旧行每行一个独立计次（rowid 唯一）
        tk = (row["session_id"], row["turn_id"]) if row["turn_id"] is not None else (None, row["rowid"])
        b[3].add(tk)
        mk = (row["model_id"] or "", row["provider_id"] or "")
        if mk not in mname_idx:
            mname_idx[mk] = len(mnames)
            mnames.append(mk[0])
            mkeys.append(mk[1] + "\x1f" + mk[0])
        macc = b[4].get(mk)
        if macc is None:
            macc = b[4][mk] = [0, 0, 0, set(), 0]
        tokens = row["output_tokens"] or 0
        inp = row["input_tokens"] or 0
        b[2] += 1            # n：当日已完成行数（含无效窗口行）
        macc[2] += 1
        macc[3].add(tk)      # tn 与日级 turns 同款 NULL 逐行计次
        # v457：Token 总消耗（输入+输出）不分窗口有效性——当日全部已完成行都计
        b[5] += inp
        b[6] += tokens
        macc[4] += inp + tokens
        gen_ms = _row_gen_ms(row, covers)
        if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
            b[0] += tokens
            b[1] += gen_ms
            macc[0] += tokens
            macc[1] += gen_ms
    buckets = []
    for i in range(_SPEED_DAYS_MAX_DAYS):
        b = days.get(i)
        if b is None:
            buckets.append([0, 0, 0, 0, 0, 0])   # 空日：msl 槽位恒 0（无记录）；不带 tk
            continue
        ml = sorted((kv for kv in b[4].items() if kv[1][0] > 0), key=lambda kv: -kv[1][0])
        top = ml[:_SPEED_DAYS_MAX_MODELS]
        msl = []
        for k, v in top:
            msl += [mname_idx[k], v[0], int(v[1]), v[2], len(v[3])]   # 打平五元组，省内层括号
        # v457：恰一个入列模型的日只带合计（渲染端按契约取该模型 token=合计；单入列模型
        # 的日在筛选下只有全选或整行剔除两态，该值不参与显示）；多模型日的每模型 token
        # 是筛选后仍能精确显示的依据，但满帧体积大（spec §8）——只给最近 N 天
        per_model = [v[4] for _, v in top] if (len(top) > 1 and i >= _SPEED_DAYS_MAX_DAYS - _SPEED_DAYS_TK_DAYS) else []
        buckets.append([b[0], b[1], b[2], len(b[3]),
                        1 if len(ml) > _SPEED_DAYS_MAX_MODELS else 0, msl, [b[5], b[6]] + per_model])
    return {
        "v": 1,
        "source": "local",               # 数据源边界：远端身份下渲染端禁用「全部」
        "start": start_ms,               # 首日（最旧）本地 00:00 epoch ms，days[i]=start+i*864e5
        "days": buckets,                 # 连续本地自然日，旧→新，末位=今天
        "mnames": mnames,
        "mkeys": mkeys,
        "truncated": truncated,
    }


def _speed_days_cached(con):
    """speed_days 的 2s 短缓存：完整镜像 _speed_history_cached（独立 _DAYS_CACHE 不挤
    _AGG_CACHE/_SPEED_CACHE，dbkey 键、TTL 内直取、过期后 model_usage 水位未变续用、
    内存库不缓存）。日桶同样是全库统一数据、与 pane 无关，key 不含 sid。"""
    dbkey = _db_cache_key(con)
    if dbkey is None:
        return _speed_days(con)
    key = dbkey
    hit = _DAYS_CACHE.get(key)
    now = int(time.time() * 1000)
    if hit:
        if now - hit[0] < _SPEED_HISTORY_TTL_MS:
            return hit[1]
        if _wm_alive(_DAYS_WM, key, hit, con, now):
            return hit[1]
    wm = _usage_watermark(con)
    val = _speed_days(con)
    if len(_DAYS_CACHE) > 4:
        _DAYS_CACHE.clear()
        _DAYS_WM.clear()
    _DAYS_CACHE[key] = (now, val)
    if wm is None or not any(d[2] for d in val["days"]):
        _DAYS_WM.pop(key, None)   # 空帧可能是查询降级的结果：不延长，仍按 TTL 重试
    else:
        _DAYS_WM[key] = wm
    return val


def _speed_days_stale():
    """跨 dbkey 取缓存里最近一份成功日桶帧：与 _speed_history_stale 同款（库文件被替换
    的极端场景下分钟级陈旧可接受，下一帧成功即覆盖）。"""
    now = int(time.time() * 1000)
    best = None
    for hit in _DAYS_CACHE.values():
        if now - hit[0] <= _SPEED_HISTORY_STALE_MS and (best is None or hit[0] > best[0]):
            best = hit
    return best[1] if best else None


def _speed_days_safe(con):
    """可选增强字段统一入口：完整镜像 _speed_history_safe（失败先 50ms 短重试一次，
    再回退最近成功帧，stale 上限共用 _SPEED_HISTORY_STALE_MS；捕获面同款宽捕获）。
    查询失败/旧库缺列/无本地连接返回 None（渲染端判空），不拖垮整帧快照。"""
    if con is None:
        return None
    try:
        return _speed_days_cached(con)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError, AttributeError):
        pass
    try:
        time.sleep(0.05)
        return _speed_days_cached(con)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError, AttributeError):
        pass
    try:
        return _speed_days_stale()
    except Exception:
        return None


def _speed_segments(con, sid, covers=frozenset()):
    """当前会话最近 ≤10 轮（可跨天）已完成 main_turn 有效速度段（速度 tooltip 柱状图）。
    v250 起按轮（turn_id）聚合：一次提问的全部模型请求合并为一柱——v = 轮内有效行
    Σoutput ÷ Σ生成窗口（_row_gen_ms 窗口 + 200ms–1h 过滤，辅助 query_source 与子代理
    行不计，与回答末尾逐问口径同源）；v 保留原始浮点不 round（柱高与档位判断用原始
    值，显示层才取一位小数）。随段携带悬停卡明细：m=轮内最大输出有效行的模型、
    i/o=轮内已完成行输入/输出合计、n=轮内已完成请求数、c=轮预估费用 USD（价表模块
    缺失或计价失败省略字段）。t 为轮内最后完成时间毫秒；先取最近 3×10 个轮窗口再取
    行，无效轮顺延补位，按轮完成时间升序返回。"""
    from_incr = [False]

    def compute():
        st = _incr_get(con)
        if st is not None:
            reused = st.get_speed_segments(sid, covers)
            if reused is not None:
                from_incr[0] = True
                return reused
        windows = con.execute(
            """select turn_id, max(completed_at) from model_usage
               where session_id=? and status='completed'
                 and (query_source is null or query_source='main_turn')
               group by turn_id order by 2 desc, turn_id limit ?""",
            (sid, _SPEED_SEGS_MAX * 3),
        ).fetchall()
        if not windows:
            return []
        ids = [w[0] for w in windows if w[0] is not None]
        groups = {}
        if ids:
            marks = ",".join("?" * len(ids))
            for row in con.execute(
                f"""select turn_id, output_tokens, input_tokens, cache_read_input_tokens,
                           cache_creation_input_tokens, first_token_at, completed_at, started_at,
                           reasoning_tokens, model_id, provider_id
                    from model_usage where session_id=? and status='completed'
                      and (query_source is null or query_source='main_turn') and turn_id in ({marks})""",
                (sid, *ids),
            ):
                groups.setdefault(row["turn_id"], []).append(row)
        if any(w[0] is None for w in windows):
            for row in con.execute(
                """select turn_id, output_tokens, input_tokens, cache_read_input_tokens,
                          cache_creation_input_tokens, first_token_at, completed_at, started_at,
                          reasoning_tokens, model_id, provider_id
                   from model_usage where session_id=? and status='completed'
                     and (query_source is null or query_source='main_turn') and turn_id is null
                   order by completed_at desc, rowid desc limit 500""",
                (sid,),
            ):
                groups.setdefault(None, []).append(row)
        out = []
        for tid, _ in windows:
            rows = groups.get(tid)
            if not rows:
                continue
            valid_out = valid_ms = 0
            best_out, best_model = -1.0, ""
            tin = tout = 0
            cost_groups = {}
            for row in rows:
                tokens = row["output_tokens"] or 0
                tin += row["input_tokens"] or 0
                tout += tokens
                key = (row["model_id"] or "", row["provider_id"] or "")
                acc = cost_groups.setdefault(key, [0, 0, 0, 0])
                acc[0] += row["input_tokens"] or 0
                acc[1] += tokens
                acc[2] += row["cache_read_input_tokens"] or 0
                acc[3] += row["cache_creation_input_tokens"] or 0
                gen_ms = _row_gen_ms(row, covers)
                if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                    valid_out += tokens
                    valid_ms += gen_ms
                    if tokens > best_out:
                        best_out, best_model = tokens, row["model_id"] or ""
            if not valid_ms:
                continue
            seg = {"v": valid_out / (valid_ms / 1000), "t": max(r["completed_at"] or 0 for r in rows)}
            if best_model:
                seg["m"] = best_model
            seg["i"], seg["o"], seg["n"] = tin, tout, len(rows)
            if _pricing is not None:
                try:
                    seg["c"] = _pricing.merge_model_costs(
                        [(k[0], k[1], g[0], g[1], g[2], g[3]) for k, g in cost_groups.items()])[0]
                except Exception:
                    pass
            out.append(seg)
            if len(out) >= _SPEED_SEGS_MAX:
                break
        out.reverse()
        return out

    rev = _turn_state_version(con, sid, covers)
    if rev is None:
        return compute()
    compute._skip_verify_after = lambda: from_incr[0]
    value = _cached_session(con, sid, "speed_segs:" + repr(rev), compute)
    return [dict(segment) for segment in value]


# ---------------------------------------------------------------------------
# Issue #1049：完整会话行的重块（sub / agentUsage）按「会话族数据变没变」缓存。
# 流式期泵每 1.5~3s 拉一帧；最近池里的完整行（force + latest + 最近活跃）原先每帧无条件
# 重算子代理聚合、子代理行扫描与 agentUsage 装配，成本随子代理数线性增长（报告者 316 个
# 子代理的历史会话单行 1.36s），而其中只有当前显示的会话在变。渲染端从不显示非 force 行，
# 闲置行的重块每帧重建纯属浪费。缓存只省计算，任何命中帧与冷算帧逐字节相同。
# 进程内状态，不落盘、不进 CLI / MCP 输出契约；内存库 / 桩连接（取不到库身份）每次真算。
# ---------------------------------------------------------------------------
_HEAVY_CACHE = {}            # (库身份, sid) → {"stamp", "at", "val", "live", "rev"}
_HEAVY_CACHE_MAX = 64


def _heavy_stamp(con, sid, covers):
    """重块变更戳（None = 不缓存，调用方每次真算）。

    组成：本会话增量修订 (epoch, sess_rev)——session_usage / 会话均速 / 耗时均值与它同键，
    它变了重块的主分区就得跟着变；首块规则键（与 _turn_state_version 同款）；价表代
    （费用随之变）；会话族四张表的行号水位——model_usage / tool_usage 取「本会话 + 直系
    子会话」，turn_usage / part 只取本会话（子会话行不进 last_turn，Agent 工具 part 只挂在
    父会话）。行号只在插入时分配：族内任何新行必抬高水位；原地改写与删行看不见，由
    _WM_MAX_AGE_MS 兜底重算与轻量输入内容比对兜住。四条子查询都走 (session_id, …) /
    parent_id 索引，本机 41 个子代理的会话实测合计约 1.2ms（对照重块 180ms）。
    任何查询失败返回 None（fail-closed 向重算）。"""
    try:
        st = _incr_get(con)
        if st is None or not st.sess_rev_complete:
            return None
        try:
            cover_key = (tuple(sorted(covers.by_model.items())),
                         tuple(sorted(covers.by_provider)), tuple(sorted(covers.heterogeneous)))
        except AttributeError:
            cover_key = tuple(sorted(covers))
        row = con.execute(
            """select
                 (select max(rowid) from model_usage
                   where session_id=? or session_id in (select id from session where parent_id=?)),
                 (select max(rowid) from tool_usage
                   where session_id=? or session_id in (select id from session where parent_id=?)),
                 (select max(rowid) from turn_usage where session_id=?),
                 (select max(rowid) from part where session_id=?)""",
            (sid, sid, sid, sid, sid, sid)).fetchone()
    except (sqlite3.Error, AttributeError, TypeError, ValueError, IndexError):
        return None
    if row is None:
        return None
    return (st.epoch, st.sess_rev.get(sid, 0), cover_key, _speed_pricing_gen(),
            row[0], row[1], row[2], row[3])


def _heavy_refresh_running(val, now_ms):
    """「运行中」是时间量，不入缓存：命中时按各子代理 last 时刻现算（口径与建块时相同：
    30s 内有完成即运行中）。标记只会由亮转灭——再亮必有新行、必走重建；所以整体已灭就
    不必逐项看。有翻转就换新对象（对象身份即修订号，规则 27 同款：翻转后的帧必须重新
    下发），无翻转沿用原对象。agentUsage 块不含时间量，不动。"""
    sub = val["sub"]
    if not sub.get("active"):
        return val
    items = sub.get("list") or []
    fresh = None
    for i, it in enumerate(items):
        flag = bool(it.get("last") and now_ms - it["last"] < 30000)
        if flag != it.get("active"):
            if fresh is None:
                fresh = list(items)
            fresh[i] = dict(it, active=flag)
    if fresh is None:
        return val
    return dict(val, sub=dict(sub, list=fresh, active=any(it["active"] for it in fresh)))


def _cached_heavy(con, sid, covers, build, live):
    """返回 ({"sub", "agentUsage"}, 修订号或 None)。

    命中条件四条全成立才复用上一帧的重块对象（不发子代理聚合 SQL）：
      ① 变更戳相等（_heavy_stamp）；
      ② 距建块不足 _WM_MAX_AGE_MS（兜底重算，盖住行号水位看不见的原地改写）；
      ③ 轻量输入内容相等——last_turn / 会话用量 / 会话均速 / 模型费用 / 供应商集合 / 起止
         时刻 / 工具错误数：agentUsage 内嵌这些值，缓存住的块必须与本帧行上的同源字段逐值一致，
         否则「本轮」格与 tooltip 会各说各话；
      ④ 取得到库身份（内存库 / 桩连接每次真算，与改前一致）。
    修订号随建块分配（进程内唯一），只在该会话的重块对象被复用时保持不变（「运行中」标记
    翻转换了对象就换号）；未入缓存的
    重块修订号为 None（调用方不下发省略标记）。缓存超过 _HEAVY_CACHE_MAX 条整体清空
    （同 _SESS_CACHE 纪律：只损失缓存，不损正确性）。"""
    if _db_cache_key(con) is None:
        sub, agent_usage = build()
        return {"sub": sub, "agentUsage": agent_usage}, None
    now = int(time.time() * 1000)
    stamp = _heavy_stamp(con, sid, covers)
    key = (_db_cache_key(con), sid)
    hit = _HEAVY_CACHE.get(key) if stamp is not None else None
    if (hit is not None and hit["stamp"] == stamp and now - hit["at"] < _WM_MAX_AGE_MS
            and hit["live"] == live):
        val = _heavy_refresh_running(hit["val"], now)
        rev = hit["rev"]
        if val is not hit["val"]:
            # 标记翻转换了对象：修订号随之换代。不换号的话 serve 仍按旧修订号省略、主进程回填
            # 旧块，翻转到不了渲染端（审查 A 路实证）
            rev = hit["rev"] = _rev_new("heavy", None)
        hit["val"] = val
        return val, rev
    sub, agent_usage = build()
    val = {"sub": sub, "agentUsage": agent_usage}
    rev = None
    if stamp is not None:
        if len(_HEAVY_CACHE) > _HEAVY_CACHE_MAX:
            _HEAVY_CACHE.clear()   # 保险防膨胀：清空只损失缓存，不损正确性
        rev = _rev_new("heavy", None)
        _HEAVY_CACHE[key] = {"stamp": stamp, "at": now, "val": val, "live": live, "rev": rev}
    return val, rev


def _session_snapshot(con, sid, cfg, heavy=None):
    """单个会话的完整快照（最新会话与 recent 列表共用一份结构）。

    heavy（issue #1049，仅 serve 常驻链传入）：{sid: 主进程已持有的重块修订号}。None = 协议
    关闭，输出与旧实现逐字节一致；给值（空对象也算）时行尾追加 heavy_rev，本会话修订号
    与 heavy[sid] 相等则省略 sub / agentUsage 两个重块（主进程回填）。轻量行 / 空行 /
    远端行不经本函数。"""
    scope = _FRAME_CONTEXT.get()
    srows_map = scope[3].get("session_rows") if (scope is not None and scope[0] is con) else None
    if srows_map is not None and sid in srows_map:
        srow = srows_map[sid]
    else:
        srow = con.execute("select * from session where id=?", (sid,)).fetchone()
    try:
        is_child = bool(srow and srow["parent_id"])
    except (KeyError, IndexError):
        is_child = False
    if not is_child and isinstance(sid, str) and sid.startswith(("sess_subagent_", "sess_dwf-")):
        is_child = True
    u = session_usage(con, sid)
    started_ms, completed_at, latest_at, context_exceeded_at = _session_time_and_exc(con, sid, True)
    st_snap = _incr_get(con)
    if st_snap is not None and "all_projects" in st_snap.ready and st_snap.ap_sess_last_main is not None:
        lm_hit = st_snap.ap_sess_last_main.get(sid)
        last = lm_hit[1] if lm_hit is not None else None
    else:
        last = con.execute(
            """select coalesce(duration_ms,0) as duration_ms, coalesce(time_to_first_token_ms,0), completed_at, turn_id, model_id,
                      output_tokens, first_token_at, started_at, reasoning_tokens, provider_id
               from model_usage where session_id=? and status='completed'
                 and (query_source is null or query_source='main_turn')
               order by completed_at desc limit 1""",
            (sid,),
        ).fetchone()
    covers = _provider_first_token_cover_rules(con)
    # 会话平均生成速度：全会话已完成 main_turn 段的加权平均——Σ有效输出 ÷ Σ有效生成窗口
    # （_turn_rate 同款口径：_row_gen_ms 窗口 + 200ms–1h 有效段过滤，无效段不进分母；
    # 子代理与辅助 query_source 行不计）。状态栏完成态主数字（平均为主，
    # 最近一段退到 tooltip）；与子代理 rate_avg 同构。
    # 规则 13：全会话 fetchall + 逐行窗口运算，长会话每帧数万次——按 (库身份, sid) 缓存。
    rate_from_incr = [False]

    def _sess_rate():
        st = _incr_get(con)
        try:
            if st is None or "all_projects" not in st.ready:
                raise KeyError("incremental aggregate not ready")
            per_model = st.ap_sess_rate.get(sid)
            rate_from_incr[0] = True
            if not per_model:
                return {"tps": 0, "per_model": {}}
            return {"tps": _rated_tps(sum(value[0] for value in per_model.values()),
                                      sum(value[1] for value in per_model.values())),
                    "per_model": per_model}
        except (AttributeError, KeyError, TypeError):
            pass
        per_model = {}
        tr = _turn_rate(con.execute(
            """select output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id
               from model_usage where session_id=? and status='completed'
                 and (query_source is null or query_source='main_turn')""",
            (sid,),
        ).fetchall(), covers, per_model)
        return {"tps": tr["tps"], "per_model": per_model}
    _sess_rate._skip_verify_after = lambda: rate_from_incr[0]
    sess_rate = _cached_session(con, sid, "avg_tps", _sess_rate)
    sess_avg = sess_rate["tps"]
    # v300 会话级耗时聚合（会话累计 tooltip 三行 KPI 第二行）：对全会话已完成 main_turn
    # 请求求平均耗时/平均首字延迟（>0 样本过滤，同 v211 本轮口径）；总耗时 = Σ生成耗时
    # （真实生成时间，非墙钟跨度）。旧快照/缺字段时消费端按 >0 门控整行收起。
    av_from_incr = [False]

    def _sess_av():
        st = _incr_get(con)
        try:
            if st is None or "all_projects" not in st.ready:
                raise KeyError("incremental aggregate not ready")
            value = st.ap_sess_main.get(sid)
            av_from_incr[0] = True
            if value is None:
                return (None, None, 0, 0, 0, 0, 0)
            # 3.2 主+子合并（Issue #862）：七元组补可加中间量——[3]=>0 耗时样本数、
            # [4]=>0 首字样本分子、[5]=>0 首字样本分母（combined 均值合并用，绝不再平均均值）
            return (value[2] / value[3] if value[3] else None,
                    value[4] / value[5] if value[5] else None, value[1],
                    value[2], value[3], value[4], value[5])
        except (AttributeError, KeyError, TypeError):
            pass
        return con.execute(
            """select avg(case when duration_ms > 0 then duration_ms end),
                      avg(case when time_to_first_token_ms > 0 then time_to_first_token_ms end),
                      coalesce(sum(duration_ms),0),
                      coalesce(sum(case when duration_ms > 0 then duration_ms end),0),
                      count(case when duration_ms > 0 then 1 end),
                      coalesce(sum(case when time_to_first_token_ms > 0 then time_to_first_token_ms end),0),
                      count(case when time_to_first_token_ms > 0 then 1 end)
               from model_usage where session_id=? and status='completed'
                 and (query_source is null or query_source='main_turn')""", (sid,)).fetchone()
    _sess_av._skip_verify_after = lambda: av_from_incr[0]
    sess_av = _cached_session(con, sid, "sess_av", _sess_av)
    # 本轮数据源 = turn_usage 表的每轮完整聚合（v30 起，替代从 model_usage 手工按轮求和）：
    # 自带请求/重试/工具/工具错误计数与 reasoning 拆分，一轮一行。
    def last_turn():
        lt = {"requests": 0, "retries": 0, "tool_calls": 0, "tool_errors": 0, "input": 0,
              "output": 0, "reasoning": 0, "cache_read": 0, "cache_write": 0,
              "total": 0, "duration_ms": 0, "ttft_ms": 0, "avg_duration_ms": 0, "avg_ttft_ms": 0,
              "started": 0, "ended": 0,
              "tps": 0, "rated_output": 0, "unrated_output": 0, "gen_ms": 0,
              # 3.2 主+子合并（Issue #862）：可加中间量（combined 均值合并用）
              "dur_pos_ms": 0, "dur_n": 0, "ttft_pos_ms": 0, "ttft_n": 0,
              "_model_gen": {}}
        if not last or not last["turn_id"]:
            return lt
        tid = last["turn_id"]
        t = con.execute(
            """select coalesce(model_request_count,0), coalesce(model_retry_count,0),
                      coalesce(tool_call_count,0), coalesce(tool_error_count,0),
                      coalesce(input_tokens,0), coalesce(output_tokens,0), coalesce(reasoning_tokens,0),
                      coalesce(cache_read_input_tokens,0), coalesce(cache_creation_input_tokens,0),
                      coalesce(computed_total_tokens,0),
                      coalesce(duration_ms,0), coalesce(time_to_first_token_ms,0)
               from turn_usage where session_id=? and turn_id=? and status='completed'""",
            (sid, tid),
        ).fetchone()
        # 合并本轮在 model_usage 上的起止、均值、速率与模型分组为单条查询（同索引一次读完）；
        # 列漂移降级回原逐条 SQL，语义逐字段一致。
        turn_rows = None
        try:
            turn_rows = con.execute(
                """select query_source, model_id, provider_id,
                          input_tokens, output_tokens, reasoning_tokens,
                          cache_read_input_tokens, cache_creation_input_tokens,
                          computed_total_tokens, duration_ms, time_to_first_token_ms,
                          started_at, first_token_at, completed_at
                   from model_usage where session_id=? and turn_id=? and status='completed'""",
                (sid, tid),
            ).fetchall()
        except sqlite3.OperationalError:
            turn_rows = None
        if turn_rows is not None:
            st_vals = [r[11] for r in turn_rows if r[11] is not None]
            ct_vals = [r[13] for r in turn_rows if r[13] is not None]
            turn_started = min(st_vals) if st_vals else 0
            turn_ended = max(ct_vals) if ct_vals else 0
            if t:
                lt = {"requests": t[0], "retries": t[1], "tool_calls": t[2], "tool_errors": t[3],
                      "input": t[4], "output": t[5], "reasoning": t[6], "cache_read": t[7],
                      "cache_write": t[8], "total": t[9], "duration_ms": t[10], "ttft_ms": t[11],
                      "started": turn_started, "ended": turn_ended,
                      "tools_source": "turn_usage"}
            else:
                lt = {"requests": len(turn_rows), "retries": 0, "tool_calls": 0, "tool_errors": 0,
                      "input": sum(r[3] or 0 for r in turn_rows),
                      "output": sum(r[4] or 0 for r in turn_rows),
                      "reasoning": sum(r[5] or 0 for r in turn_rows),
                      "cache_read": sum(r[6] or 0 for r in turn_rows),
                      "cache_write": sum(r[7] or 0 for r in turn_rows),
                      "total": sum(r[8] or 0 for r in turn_rows),
                      "duration_ms": sum(r[9] or 0 for r in turn_rows),
                      "ttft_ms": 0,
                      "started": turn_started, "ended": turn_ended,
                      "tools_source": "fallback"}
            if _ud_valid_id(tid):
                lt["turn_id"] = tid
            dur_sum = dur_n = ttft_sum = ttft_n = 0
            rate_rows = []
            cost_acc = {}
            for r in turn_rows:
                qs = r[0]
                is_main = (qs is None or qs == "main_turn")
                if is_main:
                    d_val = r[9]
                    if d_val is not None and d_val > 0:
                        dur_sum += d_val
                        dur_n += 1
                    tf_val = r[10]
                    if tf_val is not None and tf_val > 0:
                        ttft_sum += tf_val
                        ttft_n += 1
                if (qs is None or qs in ("subagent", "workflow_child")) if is_child else is_main:
                    rate_rows.append(r)
                if _pricing is not None:
                    ckey = (r[1], r[2])
                    acc = cost_acc.get(ckey)
                    if acc is None:
                        acc = cost_acc[ckey] = [0, 0, 0, 0, 0, 0]
                    acc[0] += 1
                    acc[1] += r[8] or 0
                    acc[2] += r[3] or 0
                    acc[3] += r[4] or 0
                    acc[4] += r[6] or 0
                    acc[5] += r[7] or 0
            lt["avg_duration_ms"] = round((dur_sum / dur_n) if dur_n else 0)
            lt["avg_ttft_ms"] = round((ttft_sum / ttft_n) if ttft_n else 0)
            # 3.2 主+子合并（Issue #862）：可加中间量下发
            lt["dur_pos_ms"] = dur_sum
            lt["dur_n"] = dur_n
            lt["ttft_pos_ms"] = ttft_sum
            lt["ttft_n"] = ttft_n
            turn_per_model = {}
            lt.update(_turn_rate(rate_rows, covers, turn_per_model))
            lt["_model_gen"] = turn_per_model
            turn_prov = {}
            if _pricing is not None:
                grouped = [
                    (mk[0], mk[1], acc[0], acc[1], acc[2], acc[3], acc[4], acc[5])
                    for mk, acc in sorted(
                        cost_acc.items(),
                        key=lambda kv: (kv[0][0] is not None, kv[0][0] or "",
                                        kv[0][1] is not None, kv[0][1] or ""),
                    )
                ]
                turn_models, turn_cost = _models_cost_from_rows(grouped, turn_per_model, turn_prov)
            else:
                turn_models, turn_cost = None, None
            # 供应商统计（Usage Inspector 3.1 v711）：本轮去重非空 provider 数 + 未知标记。
            # prov_out 只在分组行组装且计价成功时填充（价表缺失/失败省键，同 models/cost 门控）。
            # 数据轮（turn_id 真值）的 _turn_state_version 恒 None → last_turn 恒实时计算、
            # 不进 "last_turn:" 缓存（缓存只存空轮 dict），本键每次随轮数据现算、无陈旧面。
            if "count" in turn_prov:
                lt["provider_count"] = turn_prov["count"]
                if turn_prov.get("unknown"):
                    lt["provider_unknown"] = True
            if turn_cost is not None:
                lt["cost_usd"] = turn_cost
            if turn_models:
                lt["models"] = turn_models
            return lt

        # 本轮起止：首个请求的 started_at / 最后完成请求的 completed_at（tooltip 时间范围用）
        ts_row = con.execute(
            """select min(started_at), max(completed_at) from model_usage
               where session_id=? and turn_id=? and status='completed'""",
            (sid, tid),
        ).fetchone()
        turn_started = (ts_row[0] or 0) if ts_row else 0
        turn_ended = (ts_row[1] or 0) if ts_row else 0
        if t:
            lt = {"requests": t[0], "retries": t[1], "tool_calls": t[2], "tool_errors": t[3],
                  "input": t[4], "output": t[5], "reasoning": t[6], "cache_read": t[7],
                  "cache_write": t[8], "total": t[9], "duration_ms": t[10], "ttft_ms": t[11],
                  "started": turn_started, "ended": turn_ended,
                  # 附加元数据（Issue #574）：工具/重试计数来源=轮表行；回退路径这些列恒 0，
                  # 消费端按缺失=未知降级
                  "tools_source": "turn_usage"}
        else:
            # 轮进行中 turn_usage 还没落 completed 行：回退 model_usage 现场聚合，保持实时显示
            r = con.execute(
                """select count(*), coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),
                          coalesce(sum(computed_total_tokens),0), coalesce(sum(duration_ms),0),
                          coalesce(sum(cache_read_input_tokens),0), coalesce(sum(reasoning_tokens),0),
                          coalesce(sum(cache_creation_input_tokens),0)
                   from model_usage where session_id=? and turn_id=? and status='completed'""",
                (sid, tid),
            ).fetchone()
            lt = {"requests": r[0], "retries": 0, "tool_calls": 0, "tool_errors": 0,
                  "input": r[1], "output": r[2], "reasoning": r[6], "cache_read": r[5],
                  "cache_write": r[7], "total": r[3], "duration_ms": r[4], "ttft_ms": 0,
                  "started": turn_started, "ended": turn_ended,
                  "tools_source": "fallback"}
        if _ud_valid_id(tid):
            lt["turn_id"] = tid
        # 本轮平均耗时/平均首字延迟（v211 用户规格）：对 model_usage 该轮已完成 main_turn 行
        # 直接求均值——turn_usage 的 ttft_ms 聚合列实测既非 Σ 也非 μ（宿主口径不明），不可依赖；
        # >0 过滤无效样本（缺首字/零耗时行不进均值，同测速无效段哲学）
        av = con.execute(
            """select avg(case when duration_ms > 0 then duration_ms end),
                      avg(case when time_to_first_token_ms > 0 then time_to_first_token_ms end),
                      coalesce(sum(case when duration_ms > 0 then duration_ms end),0),
                      count(case when duration_ms > 0 then 1 end),
                      coalesce(sum(case when time_to_first_token_ms > 0 then time_to_first_token_ms end),0),
                      count(case when time_to_first_token_ms > 0 then 1 end)
               from model_usage where session_id=? and turn_id=? and status='completed'
                 and (query_source is null or query_source='main_turn')""",
            (sid, tid),
        ).fetchone()
        lt["avg_duration_ms"] = round(av[0] or 0)
        lt["avg_ttft_ms"] = round(av[1] or 0)
        # 3.2 主+子合并（Issue #862）：列漂移降级路径同样下发可加中间量
        lt["dur_pos_ms"] = av[2] or 0
        lt["dur_n"] = av[3] or 0
        lt["ttft_pos_ms"] = av[4] or 0
        lt["ttft_n"] = av[5] or 0
        lt_src_cond = (
            "(query_source is null or query_source in ('subagent','workflow_child'))"
            if is_child else
            "(query_source is null or query_source='main_turn')"
        )
        turn_per_model = {}
        lt.update(_turn_rate(con.execute(
            f"""select output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id
               from model_usage where session_id=? and turn_id=? and status='completed'
                 and {lt_src_cond}""",
            (sid, tid),
        ).fetchall(), covers, turn_per_model))
        lt["_model_gen"] = turn_per_model
        # v202 本轮预估费用（列漂移降级路径，review F4）：turn_rows 不可用时退回原
        # _scope_models_cost 兜底（无 query_source 依赖可成功）；models/cost_usd/
        # provider 统计与主路径同门控，prov_out 同口径填充。
        turn_prov = {}
        turn_models, turn_cost = _scope_models_cost(
            con, "session_id=? and turn_id=?", (sid, tid), turn_per_model,
            prov_out=turn_prov)
        if "count" in turn_prov:
            lt["provider_count"] = turn_prov["count"]
            if turn_prov.get("unknown"):
                lt["provider_unknown"] = True
        if turn_cost is not None:
            lt["cost_usd"] = turn_cost
        if turn_models:
            lt["models"] = turn_models   # v202：本轮 tooltip 模型明细块（与项目累计同构）
        return lt

    rev = _turn_state_version(con, sid, covers, last["turn_id"] if last else None)
    if rev is None:
        lt = last_turn()
    else:
        lt = copy.deepcopy(_cached_session(con, sid, "last_turn:" + repr(rev), last_turn))
    lr = (latest_at,)
    active = bool(lr and lr[0] and int(time.time() * 1000) - lr[0] < SESSION_TIMEOUT_MS)
    rate = _last_valid_rate(con, sid, last, covers, is_child=is_child)
    # 工具调用明细（tool_usage 表，本会话按工具分组；status=running 的行不计入）
    tools_map = scope[3].get("tool_rows") if (scope is not None and scope[0] is con) else None
    if tools_map is not None and sid in tools_map:
        tool_rows = tools_map[sid]
    else:
        tool_rows = con.execute(
            """select tool_name, count(*), coalesce(sum(duration_ms),0),
                      sum(case when status='error' then 1 else 0 end)
               from tool_usage where session_id=? and status in ('completed','error')
               group by tool_name order by count(*) desc, tool_name""",
            (sid,),
        ).fetchall()
    tools = {
        "total": sum(r[1] for r in tool_rows),
        "errors": sum(r[3] or 0 for r in tool_rows),
        "list": [
            {"name": r[0], "count": r[1], "duration_ms": r[2], "errors": r[3] or 0}
            for r in tool_rows
        ],
    }
    # 模型明细（v163，v164 起全量不截断）：按模型分组的 completed 用量，tooltip
    # 「会话累计/项目累计」列出；轻量行不带（_light_snapshot 无此键，与 tools 瘦身同款）。
    # v202 起同一条 GROUP BY (model_id, provider_id) 查询顺带产出预估费用。
    sess_prov = {}
    models, sess_cost = _session_models_cost(con, sid, sess_rate["per_model"], prov_out=sess_prov)
    # v321/F07：主侧每模型供应商集合（增量 groups 键即 (小写模型, provider)；回退
    # 会话级分组 SQL——每帧一次、按 session 索引驱动，供合并器做真并集）
    main_prov_sets = {}
    try:
        st0 = _incr_get(con)
        groups0 = st0.ap_sess_groups.get(sid) if (st0 is not None and "all_projects" in st0.ready) else None
    except Exception:
        groups0 = None
    if groups0:
        for (mkey, provider) in groups0:
            main_prov_sets.setdefault(mkey, set()).add(provider or "")
    if not main_prov_sets:
        for r in con.execute(
                "select coalesce(model_id,''), coalesce(provider_id,'') from model_usage"
                " where session_id=? and status='completed' group by 1, 2", (sid,)):
            main_prov_sets.setdefault((r[0] or "").lower(), set()).add(r[1] or "")
    # issue #1049：子代理聚合 / 子代理行扫描 / agentUsage 装配是完整行里最贵的一段，且只随
    # 会话族的数据变化。收进 build_heavy 交给 _cached_heavy：数据没变的帧复用上一帧的重块对象，
    # 只有当前显示且在写的会话每帧真算。工具明细 / 模型费用 / 供应商集合仍每帧现算。
    def build_heavy():
        has_ch_checked = scope[3].get("has_children_checked") if (scope is not None and scope[0] is con) else None
        has_ch_set = scope[3].get("has_children") if (scope is not None and scope[0] is con) else None
        if has_ch_checked is not None and sid in has_ch_checked and sid not in has_ch_set:
            sub_rows = []
        else:
            sub_rows = con.execute(
                """select m.session_id, coalesce(m.agent,''), coalesce(s2.title,''), count(*),
                          coalesce(sum(m.computed_total_tokens),0),
                          coalesce(sum(m.input_tokens),0), coalesce(sum(m.output_tokens),0),
                          coalesce(sum(m.cache_read_input_tokens),0), coalesce(sum(m.reasoning_tokens),0),
                          coalesce(sum(m.cache_creation_input_tokens),0), max(m.completed_at), s2.time_created,
                          min(m.started_at),
                          coalesce(sum(m.tool_call_count),0), coalesce(sum(m.retry_count),0),
                          coalesce(te.err,0)
                   from model_usage m join session s2 on m.session_id = s2.id
                   left join (select tu.session_id, count(*) as err from tool_usage tu
                               where tu.status='error'
                                 and tu.session_id in (select id from session where parent_id=?)
                               group by tu.session_id) te on te.session_id=m.session_id
                   where m.query_source in ('subagent','workflow_child') and s2.parent_id=? and m.status='completed'
                     and m.session_id in (select id from session where parent_id=?)
                   group by m.session_id order by max(m.completed_at) desc""",
                (sid, sid, sid),
            ).fetchall()
        # 子代理任务名：Agent 工具调用 part 的 input.description（与右侧"子智能体目录"面板同源）。
        # 主关联用官方回执：完成后 part.state.output 尾部带 "agentId: agent_xxx" 行，
        # 子会话 id 即 "sess_subagent_"+agentId（客户端自己的硬关联，无歧义）。
        # 兜底只给运行中尚未出现回执的条目：prompt 前缀匹配且候选唯一才绑（同前缀多候选宁可
        # 无名，不做时间猜测——历史 part 不带 childSessionId，时间最近邻存在错位风险）。
        sub_tasks = _sub_agent_tasks_hot(con, sid) if sub_rows else {}
        # 子代理已完成段速率（v97）：每子会话 Σ有效 output / Σ有效生成窗口的加权平均，
        # 口径与 _turn_rate 完全一致（first_token_at 缺失即无窗、含思考段窗口用 started_at）；
        # 无效段不进分母。运行中的请求未入库，这里只有已完成段。
        sub_gen = {}
        # v375 子代理逐模型速度：汇总按模型、单任务按 (子会话, 模型) 两粒度累加，
        # 数据源与 sub_gen 同（已完成 subagent/workflow_child 行），供模型明细平均速度列。
        sub_model_gen = {}
        sub_sid_model_gen = {}
        # v304 子代理级耗时/轮数聚合（子代理面板四行 KPI 第三行）：按子会话累加
        # duration/ttft 分量（avg 口径同 v300 会话：>0 样本过滤）与 Σduration（总耗时，
        # 全部 completed 行）+ distinct turn_id（请求轮数，轮=turn_id 分组）。全部在既有
        # sub_gen 扫描内顺带完成，零额外查询；旧快照缺字段消费端按 >0 门控降级。
        sub_timing = {}
        # 3.2（Issue #862，审查 R1-MINOR-2）：逐行模型费用行（与父级汇总同 query_source
        # 过滤）——轮分区模型明细不再经 _sub_models_cost_rows 混入子会话自身的
        # compact/main_turn 行；零新增查询（既有扫描加 4 列）。
        scan_model_rows = {}
        if sub_rows:
            # 计划（2026-12-23）：query_source 前置一元 +、子会话集合走 session 的 parent_id 子查询。
            # 不干预时计划器用 model_usage 上 query_source 的单列索引：每帧把全库的子代理请求行扫一遍
            # 再按父会话过滤，耗时随历史总量线性增长（真库实测 44–54 ms）；干预后走 (session_id, turn_id)
            # 索引、只读本父会话的子会话行（真库实测 2–14 ms）。行序显式钉成 (query_source, rowid)：
            # 与原计划的输出逐行同序——逐任务模型明细按首次出现排序，依赖这个顺序。
            for r in con.execute(
                """select m.session_id, m.output_tokens, m.first_token_at, m.completed_at,
                          m.started_at, m.reasoning_tokens, m.model_id, m.provider_id,
                          m.duration_ms, m.time_to_first_token_ms, m.turn_id,
                          m.input_tokens, m.cache_read_input_tokens,
                          m.cache_creation_input_tokens, m.computed_total_tokens
                   from model_usage m
                   where +m.query_source in ('subagent','workflow_child') and m.status='completed'
                     and m.session_id in (select id from session where parent_id=?)
                   order by m.query_source, m.rowid""",
                (sid,),
            ):
                scan_model_rows.setdefault(r["session_id"], []).append(
                    (r["model_id"] or "", r["provider_id"] or "", 1,
                     r["computed_total_tokens"] or 0, r["input_tokens"] or 0,
                     r["output_tokens"] or 0, r["cache_read_input_tokens"] or 0,
                     r["cache_creation_input_tokens"] or 0))
                g = sub_gen.setdefault(r["session_id"], [0, 0])
                tokens = r["output_tokens"] or 0
                gen_ms = _row_gen_ms(r, covers)
                if tokens > 0 and gen_ms and _TPS_MIN_GEN_MS <= gen_ms < _TPS_MAX_GEN_MS:
                    g[0] += tokens
                    g[1] += gen_ms
                    mkey = (r["model_id"] or "").lower()
                    sm = sub_model_gen.setdefault(mkey, [0, 0])
                    sm[0] += tokens
                    sm[1] += gen_ms
                    ssm = sub_sid_model_gen.setdefault((r["session_id"], mkey), [0, 0])
                    ssm[0] += tokens
                    ssm[1] += gen_ms
                t = sub_timing.setdefault(r["session_id"], [0, 0, 0, 0, 0, set()])
                t[0] += r["duration_ms"] or 0
                if (r["duration_ms"] or 0) > 0:
                    t[1] += r["duration_ms"]
                    t[2] += 1
                if (r["time_to_first_token_ms"] or 0) > 0:
                    t[3] += r["time_to_first_token_ms"]
                    t[4] += 1
                t[5].add(r["turn_id"])
        now_ms = int(time.time() * 1000)
        # v304 汇总级耗时/轮数（子代理面板四行 KPI）：全部子代理行聚合（>0 样本过滤同
        # 会话口径；轮数=session+turn 组合去重求和；sessions=子会话去重数由 list 长度
        # 承载不下发）。无子代理时全 0，消费端按 >0 门控降级。
        sub_turns = sum(len(t[5]) for t in sub_timing.values())
        sub_dur_ms = sum(t[0] for t in sub_timing.values())
        sub_dur_n = sum(t[2] for t in sub_timing.values())
        sub_dur_pos = sum(t[1] for t in sub_timing.values())
        sub_ttft_n = sum(t[4] for t in sub_timing.values())
        sub_ttft_pos = sum(t[3] for t in sub_timing.values())
        sub_avg_dur = round(sub_dur_pos / sub_dur_n) if sub_dur_n else 0
        sub_avg_ttft = round(sub_ttft_pos / sub_ttft_n) if sub_ttft_n else 0
        child_prov = {}   # 3.2：子分区供应商统计（combined 供应商数按集合去重用）
        if sub_rows:
            # query_source 前置一元 +（同上方子代理行扫描的计划说明）：不让它驱动 query_source 索引去扫全库
            sub_models, sub_cost = _scope_models_cost(
                con, "+query_source in ('subagent','workflow_child') and session_id in (select id from session where parent_id=?)", (sid,),
                sub_model_gen, prov_out=child_prov)
        else:
            sub_models, sub_cost = (_models_cost_from_rows([], sub_model_gen)
                                    if _pricing is not None else (None, None))
        # WP5.2：逐任务模型/费用批取（原循环每任务一条 GROUP BY，改为按片 IN 查询）
        if sub_rows:
            sub_cost_rows, sub_cost_failed = _sub_models_cost_rows(con, [r[0] for r in sub_rows])
        else:
            sub_cost_rows, sub_cost_failed = {}, set()
        # 每任务只取本会话速率桶，避免 _sub_item 重扫完整父级映射。
        sub_model_gen_by_sid = _bucket_sub_model_gen(sub_sid_model_gen)
        # 旧路径给每个任务传同一个平面映射：当前任务无有效速率、但同父任务有其它有效速率时，
        # 明细仍写 avg_tps=0；只有整张父级速率表为空时才省略该字段，保留这一边界语义。
        sub_has_any_model_rate = bool(sub_sid_model_gen)
        sub = {
            "requests": sum(r[3] for r in sub_rows),
            "total": sum(r[4] for r in sub_rows),
            "input": sum(r[5] for r in sub_rows),
            "output": sum(r[6] for r in sub_rows),
            "cache_read": sum(r[7] for r in sub_rows),
            "reasoning": sum(r[8] for r in sub_rows),
            "cache_write": sum(r[9] for r in sub_rows),
            "active": any(r[10] and now_ms - r[10] < 30000 for r in sub_rows),
            "rate_avg": _rated_tps(sum(g[0] for g in sub_gen.values()),
                                   sum(g[1] for g in sub_gen.values())),
            # v304 汇总级耗时/轮数（见上方 sub_timing 聚合注释）
            "turns": sub_turns,
            "avg_duration_ms": sub_avg_dur,
            "avg_ttft_ms": sub_avg_ttft,
            "duration_ms": sub_dur_ms,
            # v202 子代理群的预估费用与模型明细（可选增强字段，缺失省略）
            **({"cost_usd": sub_cost} if sub_cost is not None else {}),
            **({"models": sub_models} if sub_models else {}),
            # WP5.2：逐任务模型/费用批取——N 条单会话 GROUP BY 合并为 ≤⌈N/500⌉ 条 IN 查询
            # （行序与逐任务查询一致，见 _sub_models_cost_rows），条目输出逐字段不变；
            # 某片失败仅该片回退逐任务路径，单任务隔离语义保持。防御：批里没有该会话的
            # 分组行时传空行列表走同一后处理（sub_rows 只含已有完成行的任务，正常不会走到）。
            "list": [
                _sub_item(con, r, sub_tasks, sub_gen, sub_timing,
                          (sub_model_gen_by_sid.get(r[0], {}) if sub_has_any_model_rate else None),
                          cost_rows=None if r[0] in sub_cost_failed
                          else sub_cost_rows.get(r[0], []))
                for r in sub_rows
            ],
        }

        # ---- Issue #862 主+子代理统一用量（Usage Inspector 3.2）----
        # 会话合并零新增 SQL（M=既有 session_usage、C=既有 sub 扫描内存结构）；
        # 轮归属走权威链（part.metadata.childSessionId|agentId 回执 → part.callID =
        # tool_usage.tool_call_id → tool_usage.turn_id），复用冲突只作未确认候选。
        # 装配异常不拖垮快照：消费端按缺块走旧主统计（honest legacy 降级）。
        try:
            cand, link_cap = _agent_turn_links_hot(con, sid)
            agent_usage = _agent_usage_build(
                u, sess_av, sess_rate, sess_prov, models, sess_cost,
                lt, started_ms, latest_at, sub_rows, sub_turns,
                sub_gen, sub_timing, sub_cost_rows, sub_sid_model_gen,
                _models_cost_from_rows, cand, link_cap, scan_model_rows,
                sess_tool_errors=tools["errors"], main_prov_sets=main_prov_sets)
        except Exception:
            agent_usage = None
        return sub, agent_usage

    # 轻量输入：agentUsage 的主分区与轮分区内嵌这些值，缓存命中时必须与本帧行上的同源字段逐值一致
    bundle, heavy_rev = _cached_heavy(
        con, sid, covers, build_heavy,
        (u, lt, sess_av, sess_rate, sess_prov, models, sess_cost, main_prov_sets, started_ms, latest_at,
         tools["errors"]))   # 工具错误数：tool_usage 行以 running 插入后原地改成 error 时行号水位不动
    row = {
        "sid": sid,
        "title": (srow["title"] if srow is not None else "") or "",
        "active": active,
        "turns": u["turns"] if u else 0,
        "requests": u["requests"] if u else 0,
        "input": u["input"] if u else 0,
        "output": u["output"] if u else 0,
        "reasoning": u["reasoning"] if u else 0,
        "cache_read": u["cache_read"] if u else 0,
        "cache_write": u["cache_write"] if u else 0,
        "total": u["total"] if u else 0,
        "tool_calls": u["tool_calls"] if u else 0,
        "retries": u["retries"] if u else 0,
        "ctx": u["last_request_input"] if u else 0,
        # v202 预估费用（USD 原值，展示层乘快照 fx 汇率；模块缺失时字段省略）
        **({"cost_usd": sess_cost} if sess_cost is not None else {}),
        "updated": (_ts(lr[0]).strftime("%H:%M:%S") if lr and lr[0] else ""),
        "started": _session_start_ms(con, sid, srow, started_ms),
        "avg_tps": sess_avg,
        # v300 会话级耗时（会话累计 tooltip 第二行）：口径见上方 sess_av 注释
        "avg_duration_ms": round(sess_av[0] or 0),
        "avg_ttft_ms": round(sess_av[1] or 0),
        "duration_ms": int(sess_av[2] or 0),
        "speed_segs": _speed_segments(con, sid, covers),
        "sub": bundle["sub"],
        "tools": tools,
        "models": models,
        # 供应商统计（usage-inspector 3.1）：本会话范围去重非空 provider 数（空串/NULL
        # 不计入）；unknown 仅在存在空/NULL provider 分组时下发 True，全部有值省键。
        # raw_groups 价表缺失也在（与 cost_usd 不同门控），prov_out 恒填充。
        **({"provider_count": sess_prov["count"]} if "count" in sess_prov else {}),
        **({"provider_unknown": True} if sess_prov.get("unknown") else {}),
        "last_turn": lt,
        "last": {
            "duration_ms": last["duration_ms"] if last else 0,
            "ttft_ms": last[1] if last else 0,
            "model": last["model_id"] if last else "",
            # v94：当前模型归属（额度 chip 按 provider 段选数据源）。可选字段——远端
            # 旧版 zusage.py 不返回它，消费端按缺省 "" 容错（last.startedAt 同款先例）。
            "provider_id": (last["provider_id"] or "") if last else "",
            # v202 当前模型牌价（预估费用说明气泡展示用）：价目表命中条目的四价与键。
            # 可选增强字段：模块缺失/查询失败省略，消费端按缺字段隐藏该行。
            **(_model_rates(last["model_id"], last["provider_id"] or "") if last else {}),
            **rate,
        },
        # 代码变更统计（session 表 summary_* 列，ZCode 目前未填充、全库为 NULL，有值才会显示）
        "code": {
            "add": (srow["summary_additions"] if srow is not None else None),
            "del": (srow["summary_deletions"] if srow is not None else None),
            "files": (srow["summary_files"] if srow is not None else None),
        },
        # 最近一次"上下文超限被拒"的时刻（该请求 status=error，不会进 completed 统计）；
        # 晚于最近成功请求 = 仍处于超限状态，进度条亮红告警
        "ctx_exc": context_exceeded_at,
        "context_window": cfg["context_window"],
        "context_auto": False,
        "last_at": completed_at or 0,
        "is_sub": _is_sub_sid(sid),
        "sub_kind": _sub_kind_of(sid),   # 工作流支持：agent/workflow/空串，消费端按缺省容错
        "parent": (srow["parent_id"] if srow is not None else None),
        # 3.2 主+子代理统一用量（Issue #862）：版本化块；轻量行/旧宿主缺块，
        # 渲染端按缺块回退旧主统计并显「仅主」
        "agentUsage": bundle["agentUsage"],
    }
    if heavy_rev is not None and heavy is not None:
        if heavy.get(sid) == heavy_rev:
            del row["sub"], row["agentUsage"]   # 修订号没变：省略重块，主进程按 heavy_rev 回填
        row["heavy_rev"] = heavy_rev
    return row


# ---------- SCNet 超算互联网（阶段 3：外部快照优先，缺失时按官方 Credits 抵扣表本地估算） ----------
# 抵扣表转写自 dsh-cost-meter（MIT，lib/coding-plans.js SCNET_CREDIT_RATES）；
# 单位 = Credits / 百万 tokens，数值可能随官方调整，执行/发版前按官方最新核对。
SCNET_CREDIT_RATES = {
    "GLM-5.2": (7543, 189, 26400), "GLM-5.1": (8743, 175, 32057), "GLM-5": (8743, 175, 32057),
    "DeepSeek-V4-Pro": (10286, 86, 20571), "DeepSeek-V4-Flash": (1200, 24, 2400),
    "DeepSeek-V4-Flash-0731": (1543, 31, 3086),
    "Kimi-K3": (34286, 343, 171429), "Kimi-K2.7-Code": (8357, 167, 34714),
    "Kimi-K2.6": (8357, 167, 34714), "Kimi-K2.5": (5143, 103, 27000),
    "MiniMax-M3": (3600, 72, 14400), "MiniMax-M2.7": (3600, 72, 14400),
    "MiniMax-M2.5": (2520, 50, 10080), "Qwen3.8-max": (18514, 231, 49371),
}


def _scnet_source_cfg():
    """quota-secrets.json 的 scnet 段（与 config.json 同目录）。未启用/未配 planCredits 返回 None。"""
    try:
        d = json.loads((Path(__file__).parent / "quota-secrets.json").read_text(encoding="utf-8"))
        src = ((d.get("sources") or {}).get("scnet") or {})
    except Exception:
        return None
    credits = src.get("planCredits")
    if src.get("enabled") is not True or not isinstance(credits, (int, float)) or credits <= 0:
        return None
    return src


def _scnet_period(src):
    """计费周期 [start_ms, end_ms)：planStart(YYYY-MM-DD) 锚日每月同日；缺省自然月。
    月末锚日（29/30/31）在短月按当月最后一天收敛（2 月不抛 ValueError、不早移周期）。"""
    import calendar
    from datetime import datetime

    tz = datetime.now().astimezone()
    anchor = None
    for fmt in ("%Y-%m-%d", "%Y/%m/%d"):
        try:
            anchor = datetime.strptime(str(src.get("planStart") or ""), fmt)
            break
        except Exception:
            continue

    def clamp_day(year, month, day):
        return min(day, calendar.monthrange(year, month)[1])

    def add_months(year, month, n):
        idx = (year * 12 + (month - 1)) + n
        return idx // 12, idx % 12 + 1

    now_local = tz.replace(tzinfo=None)
    if anchor is None:
        y, m = now_local.year, now_local.month
        sd = 1
    else:
        sd = anchor.day
        y, m = now_local.year, now_local.month
    # 从当前月往回找：第一个"锚日（或短月收敛日）"不晚于 now 的月即周期起始月
    while True:
        d = clamp_day(y, m, sd)
        cand = datetime(y, m, d)
        if cand <= now_local or (anchor is None and m == now_local.month and y == now_local.year):
            start = cand
            break
        y, m = add_months(y, m, -1)
    ny, nm = add_months(start.year, start.month, 1)
    end = datetime(ny, nm, clamp_day(ny, nm, sd))
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


def _scnet_snapshot(src):
    """外部控制台额度快照：scnet_official.json（≤16KB、24h 内有效；resetsAt 缺省须落在本周期内）。"""
    path = Path(__file__).parent / "scnet_official.json"
    try:
        if path.stat().st_size > 16 * 1024:
            return None
        d = json.loads(path.read_text(encoding="utf-8"))
        used, total = d.get("used"), d.get("total")
        fetched = d.get("fetchedAt") or d.get("at")
        if not all(isinstance(v, (int, float)) and v > 0 for v in (used, total)):
            return None
        if not isinstance(fetched, (int, float)) or fetched < 1000 or time.time() * 1000 - fetched > 24 * 3600 * 1000:
            return None
        resets = d.get("resetsAt")
        if resets is None:
            s_ms, e_ms = _scnet_period(src)
            if not (s_ms <= fetched < e_ms):
                return None
        return {"used": used, "total": total, "resetsAt": resets}
    except Exception:
        return None


def _scnet_estimate(con):
    """快照优先；无快照按抵扣表 × 本地账本估算（main_turn 的 input/cacheRead/output 分费率求和）。"""
    if con is None:
        return None
    src = _scnet_source_cfg()
    if src is None:
        return None
    plan_credits = float(src["planCredits"])
    snap = _scnet_snapshot(src)
    s_ms, e_ms = _scnet_period(src)
    if snap is not None and snap["total"] > 0:
        return {"source": "snapshot", "credits_used": round(float(snap["used"]), 2),
                "plan_credits": round(float(snap["total"]), 2), "resets_at": snap["resetsAt"]}
    patterns = src.get("modelPatterns") or {}
    if not isinstance(patterns, dict) or not patterns:
        return None
    compiled = []
    for pat, key in patterns.items():
        rate = SCNET_CREDIT_RATES.get(str(key))
        if rate:
            compiled.append((re.compile(fnmatch.translate(str(pat)), re.IGNORECASE), rate))
    if not compiled:
        return None
    credits = 0.0
    try:
        rows = con.execute(
            """select model_id, coalesce(input_tokens,0), coalesce(cache_read_input_tokens,0),
                      coalesce(cache_creation_input_tokens,0), coalesce(output_tokens,0)
               from model_usage
               where status='completed' and (query_source is null or query_source='main_turn')
                 and completed_at>=? and completed_at<?""",
            (s_ms, e_ms)).fetchall()
    except Exception:
        # 聚合 SQL 失败（列漂移等）按未配置软隐藏：quota 侧 fetchOne 对缺失估算走 no_plan，
        # 不能以 0.00 额度的"全新套餐"呈现（fail-closed 口径，与额度链"绝不显示 0%"同向）。
        return None
    for model_id, tin, tcache_r, tcache_w, tout in rows:
        for rx, (r_in, r_cached, r_out) in compiled:
            if rx.match(str(model_id or "")):
                credits += ((tin + tcache_w) * r_in + tcache_r * r_cached + tout * r_out) / 1e6
                break
    return {"source": "estimate", "credits_used": round(credits, 2),
            "plan_credits": round(plan_credits, 2), "resets_at": e_ms - 1}


_EMPTY_TURN = {"requests": 0, "retries": 0, "tool_calls": 0, "tool_errors": 0, "input": 0,
               "output": 0, "reasoning": 0, "cache_read": 0, "cache_write": 0,
               "total": 0, "duration_ms": 0, "ttft_ms": 0, "avg_duration_ms": 0, "avg_ttft_ms": 0,
               "started": 0, "ended": 0,
               "tps": 0, "rated_output": 0, "unrated_output": 0, "gen_ms": 0}


# ---------- 远端数据源：identity 路由与目标隔离 ----------

_REMOTE_NEG = {}                        # (sid, 目标键) -> [查询时刻ms, 生效TTLms]
_REMOTE_NEG_TTL_OK = 2 * 60 * 1000      # 远端确认"无此会话"后多久内不再问（远端新会话极少数竞态下最迟 2 分钟自愈）
_REMOTE_NEG_TTL_ERR = 60 * 1000         # ssh 失败/超时：短退避，尽快自愈
_REMOTE_BUDGET_S = 6.0                  # 一拍里全部远端目标的总预算：预算用完才轮到的目标不再启动
_REMOTE_TARGET_KEY_RE = re.compile(r"[a-z][a-z0-9]{0,31}")
_REMOTE_SID_RE = re.compile(r"[A-Za-z0-9_-]{1,80}")

_DESKTOP_SETTING_SUBPATH = (".zcode", "v2", "setting.json")
_CLIENT_STATE_CACHE = {"sig": None, "entries": []}


def _desktop_home():
    """客户端 setting.json 的 HOME 基准：dev 实例可用 ZCODE_DESKTOP_HOME_DIR 改写
    （与客户端 packages/services/src/setting 的解析顺序对齐），否则当前用户家目录。"""
    return (os.environ.get("ZCODE_DESKTOP_HOME_DIR", "").strip()
            or os.environ.get("HOME", "").strip()
            or os.environ.get("USERPROFILE", "").strip() or str(Path.home()))


def _desktop_setting_path():
    return Path(_desktop_home()).joinpath(*_DESKTOP_SETTING_SUBPATH)


def _read_client_remote_entries():
    """客户端持久化的远程工作区条目（lastWorkspaceSession，兼容旧键 remoteWorkspaceHistory）。
    带 mtime 缓存（文件每次变更整写一遍，stat 开销可忽略）；解析失败一律返回 []，只读不写。"""
    sig = None
    try:
        p = _desktop_setting_path()
        sig = (str(p), p.stat().st_mtime_ns)
    except OSError:
        pass
    if sig is None:
        _CLIENT_STATE_CACHE["sig"] = None
        _CLIENT_STATE_CACHE["entries"] = []
        return []
    if _CLIENT_STATE_CACHE["sig"] == sig:
        return _CLIENT_STATE_CACHE["entries"]
    entries = []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return []
        raw = data.get("lastWorkspaceSession")
        legacy = data.get("remoteWorkspaceHistory")
        legacy = legacy if isinstance(legacy, list) else []
        if isinstance(raw, list):
            by_id = {e.get("id"): e for e in legacy if isinstance(e, dict)}
            raw = [by_id.get(e.get("historyId"), e) if isinstance(e, dict) else e for e in raw]
        else:
            raw = legacy
        if isinstance(raw, list):
            entries = [e for e in raw if isinstance(e, dict)]
    except (OSError, ValueError):
        entries = []
    _CLIENT_STATE_CACHE["sig"] = sig
    _CLIENT_STATE_CACHE["entries"] = entries
    return entries


def _read_client_server_history():
    """3.16 起客户端把会话握手升级出的 remote:server:<serverId>:/路径 存活身份单独记在
    sourceServerWorkspaceHistory，lastWorkspaceSession 持久化的仍是传输级 legacy 身份，
    两者只共享 workspacePath。与 _read_client_remote_entries 同文件同 mtime 缓存模式；
    解析失败返回 []，只读不写。"""
    sig = None
    try:
        p = _desktop_setting_path()
        sig = (str(p), p.stat().st_mtime_ns)
    except OSError:
        pass
    if sig is None:
        _CLIENT_STATE_CACHE["server_sig"] = None
        _CLIENT_STATE_CACHE["server_hist"] = []
        return []
    if _CLIENT_STATE_CACHE.get("server_sig") == sig:
        return _CLIENT_STATE_CACHE["server_hist"]
    hist = []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        raw = data.get("sourceServerWorkspaceHistory") if isinstance(data, dict) else None
        if isinstance(raw, list):
            hist = [e for e in raw if isinstance(e, dict)]
    except (OSError, ValueError):
        hist = []
    _CLIENT_STATE_CACHE["server_sig"] = sig
    _CLIENT_STATE_CACHE["server_hist"] = hist
    return hist


def _server_idents_by_path():
    """归一路径 → 握手升级身份列表。只采 remote:server: 前缀且带 sourceServerId 的条目；
    同一路径混入多个 sourceServerId 时无法唯一归属服务器，整路径放弃（fail-closed）。"""
    by_path, owners = {}, {}
    for e in _read_client_server_history():
        ident = str(e.get("workspaceIdentity") or "").strip()
        server = str(e.get("sourceServerId") or "").strip()
        if not ident.startswith("remote:server:") or not server:
            continue
        # 缺 workspacePath 的条目无法按路径与传输条目关联（客户端字段 optional），
        # 跳过，避免与同样缺路径的传输条目在归一 "/" 上跨条目碰撞。
        if not str(e.get("workspacePath") or "").strip():
            continue
        path = _normalize_identity_path(e.get("workspacePath"))
        idents = by_path.setdefault(path, [])
        if ident not in idents:
            idents.append(ident)
        owners.setdefault(path, set()).add(server)
    return {p: idents for p, idents in by_path.items() if len(owners[p]) == 1}


def _normalize_identity_path(p):
    """客户端 normalizeWorkspacePathForIdentity 同款：反斜杠归一、折叠重复斜杠、去尾补头。"""
    s = str(p or "").replace("\\", "/")
    while "//" in s:
        s = s.replace("//", "/")
    s = s.rstrip("/") or "/"
    return s if s.startswith("/") else "/" + s


def _ssh_identity(host, port, username, path):
    """客户端 workspaceIdentity 构造算法（remote-workspace-identity.ts）的 Python 版：
    remote:ssh:<host小写>:<port>:<username>:<归一路径>。重连换代（remoteSessionId 变）不影响它，
    是 sid→目标路由的稳定键。"""
    try:
        port = int(port or 22)
    except (TypeError, ValueError):
        port = 22
    return "remote:ssh:{}:{}:{}:{}".format(
        str(host).strip().lower(), port, str(username).strip(), _normalize_identity_path(path))


def _wsl_identity(distro, user, path):
    """客户端 buildRemoteWorkspaceIdentity wsl 分支同款：
    remote:wsl:<distro>[:<user>]:<归一路径>。user 段可选（旧版客户端无 user 格式，靠
    路径必以 / 开头区分）；v3.16 起握手后客户端会把会话身份升级为 remote:server:，
    但持久化条目里拿到的就是当时身份，优先原样采用，这里只兜底构造。
    客户端固有歧义：缺省 distro 与字面 "default" 构造出同一身份（bss 的 ||"default"），
    两者对应不同通道时路由随条目顺序漂移，客户端自身无法区分，接受。"""
    d = str(distro or "").strip() or "default"
    u = str(user or "").strip()
    if u:
        return "remote:wsl:{}:{}:{}".format(d, u, _normalize_identity_path(path))
    return "remote:wsl:{}:{}".format(d, _normalize_identity_path(path))


def _docker_identity(container, path):
    """客户端 buildRemoteWorkspaceIdentity docker 分支同款：remote:docker:<container>:<归一路径>。"""
    return "remote:docker:{}:{}".format(str(container or "").strip(), _normalize_identity_path(path))


def _auto_targets(cfg):
    """客户端 setting.json → 自动远端目标列表。auto:false 或递归子查询（ZUSAGE_REMOTE_CHILD=1）
    时返回 []。ssh 按连接（别名/密钥+主机+端口+用户）合并；wsl 按（发行版+用户）、docker 按
    容器合并为一条通道，多工作区聚合 identities。保存了密码的连接（passwordCredentialKey）
    也照常生成 BatchMode 通道：不提示输入密码，本机 SSH key/agent 可免交互登录时即可用，
    仅有密码可用时 ssh 快速失败并把错误交给状态条。workspaceIdentity 一律原样采用（客户端
    会透传到 DOM/IPC，路由按整串相等），缺失时才按同款算法兜底构造。server 类型没有免交互
    exec 通道，不生成。
    3.16 起存活会话身份握手后升级为 remote:server:<serverId>:/路径，记在
    sourceServerWorkspaceHistory，与 lastWorkspaceSession 只共享 workspacePath：按归一路径
    把 server 身份并进路径匹配的传输通道，使 3.15/3.16 两种身份形态都能路由；同一路径命中
    多条通道或多个服务器视为歧义，不并（fail-closed）。仅密码通道只是 server 身份归属的
    后备：同路径已有别名/密钥/WSL/Docker 通道时不参与（这些路径的路由不因多出一条仅密码
    通道而变化），没有其它通道且仅密码通道唯一时才并入。"""
    r = cfg.get("remote")
    if isinstance(r, dict) and r.get("auto") is False:
        return []
    if os.environ.get("ZUSAGE_REMOTE_CHILD") == "1":
        return []
    # wsl --exec / docker exec 不经登录 shell，进程 CWD 不可靠，自动通道的默认脚本
    # 必须带 ~ 前缀（exec 端 runpy bootstrap 展开）；用户显式 remote.script 优先。
    explicit_script = isinstance(r, dict) and bool(r.get("script"))
    server_idents = _server_idents_by_path()
    path_channels = {}
    pwd_channels = {}
    merged = {}
    for e in _read_client_remote_entries():
        t = e.get("target")
        if not isinstance(t, dict):
            continue
        ident = str(e.get("workspaceIdentity") or "").strip()
        kind = t.get("kind")
        pwd_only = False
        if kind == "ssh":
            host = str(t.get("host") or "").strip()
            username = str(t.get("username") or "").strip()
            if not host or not username:
                continue
            alias = str(t.get("sshConfigAlias") or "").strip()
            key_path = str(t.get("privateKeyPath") or "").strip()
            # passwordCredentialKey 只说明宿主另存了密码，不代表只能密码登录：仍生成
            # BatchMode 通道，本机 key/agent 可用就能免交互连上；不会读取或复用宿主密码。
            pwd_only = not alias and not key_path and bool(t.get("passwordCredentialKey"))
            try:
                port = int(t.get("port") or 22)
            except (TypeError, ValueError):
                port = 22
            ident = ident or _ssh_identity(host, port, username, e.get("workspacePath"))
            ck = (kind, alias, host.lower(), port, username, key_path)
            ent = merged.get(ck)
            if ent is None:
                argv = ["ssh", "-o", "BatchMode=yes"]
                if alias:
                    argv.append(alias)   # 别名交给用户 ssh_config 解析 host/port/密钥
                else:
                    if port != 22:
                        argv += ["-p", str(port)]
                    if key_path:
                        argv += ["-i", key_path, "-o", "IdentitiesOnly=yes"]
                    argv.append(f"{username}@{host}")
                ent = {"ssh_argv": argv, "host_label": alias or host, "identities": []}
                merged[ck] = ent
        elif kind == "wsl":
            distro = str(t.get("distro") or "").strip()
            user = str(t.get("user") or "").strip()
            ident = ident or _wsl_identity(distro, user, e.get("workspacePath"))
            # distro 匹配大小写不敏感能并通道；user 是 Linux 用户名、大小写敏感不能并。
            ck = (kind, distro.lower(), user)
            ent = merged.get(ck)
            if ent is None:
                # --exec 对齐客户端 v3.16.1 buildWslArgs：绕过发行版默认 shell 的
                # 变量/管道展开，argv（含 runpy bootstrap 的分号引号）原样到达；
                # -d/-u 仅在真值时附加（distro 缺省走默认发行版，客户端同款）。
                argv = ["wsl.exe"]
                if distro:
                    argv += ["-d", distro]
                if user:
                    argv += ["-u", user]
                argv.append("--exec")
                ent = {"ssh_argv": argv, "host_label": f"wsl:{distro or 'default'}", "identities": []}
                if not explicit_script:
                    ent["script"] = "~/.zcode/zcode-token-usage-statusbar/zusage.py"
                merged[ck] = ent
        elif kind == "docker":
            container = str(t.get("container") or "").strip()
            if not container:
                continue
            ident = ident or _docker_identity(container, e.get("workspacePath"))
            # Docker 容器名大小写敏感（与 ssh host 不同），原样作键避免不同容器误并。
            ck = (kind, container)
            ent = merged.get(ck)
            if ent is None:
                ent = {"ssh_argv": ["docker", "exec", "-i", container],
                       "host_label": f"docker:{container}", "identities": []}
                if not explicit_script:
                    ent["script"] = "~/.zcode/zcode-token-usage-statusbar/zusage.py"
                merged[ck] = ent
        else:
            continue
        if ident not in ent["identities"]:
            ent["identities"].append(ident)
        path_key = _normalize_identity_path(e.get("workspacePath"))
        if path_key in server_idents:
            # 先只登记路径→通道归属，循环结束后统一并入：同一路径命中多条通道
            # 时无法唯一归属，整路径放弃（fail-closed），不按条目顺序猜首条。
            # 仅密码通道单独登记，只做后备（见函数 docstring 末段）。
            (pwd_channels if pwd_only else path_channels).setdefault(path_key, set()).add(ck)
    for path_key, cks in pwd_channels.items():
        # 仅在没有其它通道认领这条路径时，才让仅密码通道参与归属；唯一性检查与并入
        # 同下（多条仅密码通道命中同一路径同样视为歧义）。
        path_channels.setdefault(path_key, cks)
    for path_key, cks in path_channels.items():
        if len(cks) != 1:
            continue
        ent = merged[next(iter(cks))]
        for idn in server_idents[path_key]:
            if idn not in ent["identities"]:
                ent["identities"].append(idn)
    return sorted(merged.values(), key=lambda x: (x["host_label"], x["identities"]))


def _normalize_remote_entry(ent):
    """单目标条目 → 归一化 rcfg 或 None。字段同旧 _remote_cfg，另收 identities[]（路由键）。"""
    if not isinstance(ent, dict):
        return None
    ssh = ent.get("ssh")
    if ssh is None:
        ssh = ent.get("ssh_argv") or []
    if isinstance(ssh, list):
        ssh_argv = [str(x) for x in ssh]
    else:
        try:
            ssh_argv = shlex.split(str(ssh))
        except ValueError:
            ssh_argv = str(ssh).split()
    if not ssh_argv:
        return None
    idents = ent.get("identities")
    if not isinstance(idents, list):
        idents = [ent.get("identity")] if ent.get("identity") else []
    return {
        "ssh_argv": ssh_argv,
        "script": str(ent.get("script") or ".zcode/zcode-token-usage-statusbar/zusage.py"),
        "python": str(ent.get("python") or "python3"),
        "timeout_s": min(6.0, max(1.0, float(ent.get("timeout_s") or 6))),
        "host_label": str(ent.get("host_label") or (ssh_argv[-1] if len(ssh_argv) > 1 else "remote")),
        "identities": [str(x).strip() for x in idents if str(x).strip()],
    }


def _remote_setup(cfg):
    """自动目标只接受 identity 路由；enabled:true 保留旧单通道兜底。"""
    if os.environ.get("ZUSAGE_REMOTE_CHILD") == "1":
        return None
    r = cfg.get("remote")
    r = r if isinstance(r, dict) else {}
    if r.get("auto") is False and r.get("enabled") is not True:
        return None
    targets, identities = {}, {}
    default = None

    def add(ent):
        defaults = {k: r[k] for k in ("script", "python", "timeout_s") if k in r}
        try:
            rc = _normalize_remote_entry({**defaults, **ent})
        except (TypeError, ValueError):
            return None
        if not rc:
            return None
        fingerprint = json.dumps([rc["ssh_argv"], rc["python"], rc["script"]], ensure_ascii=True)
        key = "t" + hashlib.sha256(fingerprint.encode()).hexdigest()[:16]
        if key in targets:
            rc["identities"] = list(dict.fromkeys(targets[key]["identities"] + rc["identities"]))
        targets[key] = rc
        for ident in rc["identities"]:
            identities[ident] = key
        return key

    if r.get("auto") is not False:
        for ent in _auto_targets(cfg):
            add(ent)
    # 后加入的手动 identity 覆盖自动连接参数，不依赖目标列表顺序。
    for ent in (r.get("targets") or []):
        if isinstance(ent, dict):
            key = add(ent)
            if r.get("enabled") is True and default is None:
                default = key
    if r.get("enabled") is True and r.get("ssh"):
        default = add({"ssh": r["ssh"], "identities": [], "host_label": r.get("host_label")})
    if not targets:
        return None
    return {"targets": targets, "default": default, "identities": identities,
            "auto": r.get("auto") is not False}


def _parse_routes(s):
    """路由段 'sid@key,sid2@key2' → {sid: key}。逐 token 白名单校验（泵侧同款），脏 token 忽略。"""
    routes = {}
    for tok in str(s or "").split(","):
        if "@" not in tok:
            continue
        sid, key = tok.split("@", 1)
        sid, key = sid.strip(), key.strip()
        if _REMOTE_SID_RE.fullmatch(sid) and _REMOTE_TARGET_KEY_RE.fullmatch(key):
            routes[sid] = key
    return routes


def _parse_query(line):
    """兼容旧逗号协议与携带 workspaceIdentity 的 JSON 请求。"""
    if line.lstrip().startswith("{"):
        data = json.loads(line)
        if not isinstance(data, dict):
            raise ValueError("query must be an object")
        sids = data.get("sids") or []
        if not isinstance(sids, list):
            raise ValueError("sids must be an array")
        return ",".join(str(s) for s in sids), data.get("scopes") or []
    if "|" in line:
        sids, rstr = line.split("|", 1)
        return sids.strip(), _parse_routes(rstr)
    return line.strip(), {}


def _query_lean(line):
    """请求内 lean 开关（手机中继）：只接受 JSON 对象内显式布尔 true。

    手机 projection 不消费 speed_history/all_projects 两个 ~200KB 桌面增强字段，
    请求体带 lean:true 时 serve 与一次性 json 都跳过计算与传输。单独解析而不改
    _parse_query 的二元组签名（远端/测试按其返回形状断言）；也**不**复用
    ZUSAGE_REMOTE_CHILD=1——该环境变量承担远端 scope 子查询语义，混用会破坏远端查询。
    """
    line = (line or "").lstrip()
    if not line.startswith("{"):
        return False
    try:
        data = json.loads(line)
    except ValueError:
        return False
    return isinstance(data, dict) and data.get("lean") is True


def _query_since(line):
    """请求内 since 修订表（snapshot-revision-delta.md（git 历史），仅 serve 常驻链消费）：
    主进程对请求集合未变的后续帧带上各块已知 rev，rev 未变的块只回 {field_rev} 省略块体。
    只认三个已知 rev 字段的非空字符串值，其余形状（缺键/非对象/空表）一律按无 since 处理
    ——一次性 json 子命令与旧版调用方不解析该键，行为不变（硬边界：无 since 输出逐字节同旧）。
    单独解析而不改 _parse_query 的二元组签名（远端/测试按其返回形状断言），与 _query_lean 同款。"""
    line = (line or "").lstrip()
    if not line.startswith("{"):
        return None
    try:
        data = json.loads(line)
    except ValueError:
        return None
    raw = data.get("since") if isinstance(data, dict) else None
    if not isinstance(raw, dict):
        return None
    out = {}
    for field in ("speed_history", "speed_days", "all_projects"):
        rev = raw.get(field)
        if isinstance(rev, str) and rev:
            out[field] = rev
    return out or None


def _query_heavy(line):
    """请求内 heavy 修订表（issue #1049，仅 serve 常驻链消费）：{sid: rev}。

    主进程对已持有重块的会话带上修订号，rev 未变的完整行只回 heavy_rev、省略 sub /
    agentUsage 两个重块，主进程用上一帧缓存回填后再推送。键存在且是对象即视为开启协议
    （空对象 = 只登记修订号、不省略）；只收非空字符串键值。缺键 / 非对象一律 None——
    一次性 json 子命令、手机中继与旧版主进程不解析该键，输出逐字节同旧（硬边界）。
    单独解析而不改 _parse_query 的二元组签名，与 _query_lean / _query_since 同款。"""
    line = (line or "").lstrip()
    if not line.startswith("{"):
        return None
    try:
        data = json.loads(line)
    except ValueError:
        return None
    raw = data.get("heavy") if isinstance(data, dict) else None
    if not isinstance(raw, dict):
        return None
    out = {}
    for sid, rev in raw.items():
        if isinstance(sid, str) and sid and isinstance(rev, str) and rev:
            out[sid] = rev
    return out


def _remote_exec(sids, rcfg, key):
    """执行通道返回 (by_sid, today, error)，远端子查询禁止再次访问远端。"""
    argv = ["env", "ZUSAGE_REMOTE_CHILD=1", rcfg["python"], rcfg["script"], "json", ",".join(sids)]
    channel = rcfg["ssh_argv"]
    if Path(channel[0]).stem.lower() == "ssh":
        # OpenSSH 将参数重新拼成 shell 文本，必须在远端边界引用，而非依赖本地 argv。
        def quote(arg):
            if arg.startswith("~/"):
                return '"$HOME"/' + shlex.quote(arg[2:])
            return shlex.quote(arg)
        cmd = channel + [" ".join(quote(arg) for arg in argv)]
    else:
        # docker/wsl/kubectl 的 exec 接口直接接收 argv，不解析 shell assignment。
        script = rcfg["script"]
        if script.startswith("~/"):
            bootstrap = "import os,runpy,sys;p=os.path.expanduser(sys.argv[1]);sys.argv=sys.argv[1:];runpy.run_path(p,run_name='__main__')"
            argv = ["env", "ZUSAGE_REMOTE_CHILD=1", rcfg["python"], "-c", bootstrap, script, "json", ",".join(sids)]
        cmd = channel + argv
    err = None
    payload = None
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=rcfg["timeout_s"],
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))   # issue #227：无控制台宿主里 ssh 会新分配可见控制台；POSIX 取 0 与不传等价
        out = p.stdout.decode("utf-8", "replace")
        if p.returncode != 0:
            err = f"ssh rc={p.returncode}: {p.stderr.decode('utf-8', 'replace').strip()[:160]}"
        else:
            # 取最后一行能解析的 JSON 对象：容忍远端登录 banner 混进 stdout
            for line in reversed(out.splitlines()):
                line = line.strip()
                if line.startswith("{"):
                    try:
                        payload = json.loads(line)
                        break
                    except ValueError:
                        continue
            if payload is None:
                err = "remote returned no JSON payload"
    except subprocess.TimeoutExpired:
        err = f"ssh timeout after {rcfg['timeout_s']:g}s"
    except OSError as e:
        err = f"ssh spawn failed: {e}"
    if payload is None:
        return {}, None, err or "remote query failed"
    if payload.get("error") or payload.get("local_error"):
        return {}, None, "remote query failed: " + str(payload.get("error") or payload["local_error"])[:160]
    # known_sids = 远端库里真实存在的 force 会话（session 行或任一 usage 行）。
    # 远端对未知 sid 也会产出零值快照，不按它过滤的话"确无此会话"永远判不了，
    # 负缓存失效 → 本地新会话每轮都白跑一次 ssh。缺 known_sids 字段 = 远端是旧版
    # 脚本：退化为按活跃度识别（零值快照 requests/last_at 恒为 0）。
    known = payload.get("known_sids")
    legacy = not isinstance(known, list)
    known = set(known or [])
    by = {}
    for rec in payload.get("recent") or []:
        if not isinstance(rec, dict) or rec.get("sid") not in sids:
            continue
        # 远端旧版脚本（无 known_sids）退化为按活跃度识别：零值快照 requests/last_at 恒为 0
        found = (rec["sid"] in known) if not legacy else (
            (rec.get("requests") or 0) > 0 or (rec.get("last_at") or 0) > 0)
        if found:
            rec["remote"] = True
            rec["remote_host"] = rcfg["host_label"]
            rec["remote_target"] = key
            by[rec["sid"]] = rec
    return by, payload.get("today"), err


def _remote_fetch(force_sids, have_local, setup, routes=None, scopes=None):
    """按 identity 查目标；旧请求仅手动默认兜底，负缓存按 (sid, target) 隔离。"""
    now_ms = int(time.time() * 1000)
    routes = routes or {}
    default = setup.get("default")

    def resolve(s):
        key = routes.get(s)
        return key if key in setup["targets"] else default   # 未知/过期目标键回退默认通道

    missing = []
    for s in force_sids:
        if s in have_local:
            continue
        ent = _REMOTE_NEG.get((s, resolve(s)))
        if ent and now_ms - ent[0] < ent[1]:
            continue
        missing.append(s)
    if not missing and scopes is None:
        # None 键（目标未解析）不进错误表：json.dumps 会把 None 键序列化成 "null"，
        # overlay 按目标键匹配错误条目时挂错归属。
        errs = {resolve(s): _REMOTE_NEG[(s, resolve(s))][2] for s in force_sids
                if resolve(s) is not None and (s, resolve(s)) in _REMOTE_NEG
                and len(_REMOTE_NEG[(s, resolve(s))]) > 2
                and _REMOTE_NEG[(s, resolve(s))][2]}
        return {}, {}, errs
    groups = {}
    scoped_keys = {}
    if scopes is not None:
        for sid, ident in scopes:
            if not ident.startswith("remote:"):
                continue
            key = setup["identities"].get(ident)
            scoped_keys[(sid, ident)] = key
            if key and (not _REMOTE_NEG.get((sid, key)) or
                        now_ms - _REMOTE_NEG[(sid, key)][0] >= _REMOTE_NEG[(sid, key)][1]):
                bucket = groups.setdefault(key, [])
                if sid not in bucket:
                    bucket.append(sid)
    else:
        for s in missing:
            key = resolve(s)
            if key in setup["targets"]:
                groups.setdefault(key, []).append(s)
    by, today, errs = {}, {}, {}
    per_target = {}
    selected = {(sid, key) for (sid, _), key in scoped_keys.items()} if scopes is not None else {
        (sid, resolve(sid)) for sid in force_sids}
    for sid, key in selected:
        cached = _REMOTE_NEG.get((sid, key))
        if key is not None and cached and now_ms - cached[0] < cached[1] and len(cached) > 2 and cached[2]:
            errs[key] = cached[2]
    # 各目标独立执行；总预算6秒，排队目标不再启动，避免超过桌面15秒看门狗。
    deadline = time.monotonic() + _REMOTE_BUDGET_S
    def bounded_query(item):
        key, sids = item
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            # 没真正查询：这是本机调度的结果，不是远端事实，不能进负缓存（否则 60 秒内不再重试）
            return key, sids, ({}, None, "remote query budget exhausted"), True
        rc = dict(setup["targets"][key], timeout_s=min(setup["targets"][key]["timeout_s"], remaining))
        try:
            result = _remote_exec(sids, rc, key)
        except Exception as exc:
            result = ({}, None, "remote query failed: " + str(exc)[:160])
        return key, sids, result, False

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(bounded_query, groups.items()))
    for key, sids, (by_sid, t, err), unattempted in results:
        per_target[key] = by_sid
        by.update(by_sid)
        if isinstance(t, dict):
            today[key] = t
        if err and key is not None:
            errs[key] = err
        for s in sids:
            if s in by_sid:
                _REMOTE_NEG.pop((s, key), None)
            elif not unattempted:
                _REMOTE_NEG[(s, key)] = (int(time.time() * 1000), _REMOTE_NEG_TTL_ERR if err else _REMOTE_NEG_TTL_OK, err)
    if scopes is not None:
        by = {}
        for (sid, ident), key in scoped_keys.items():
            rec = dict(per_target.get(key, {}).get(sid) or {})
            rec.update(sid=sid, workspace_identity=ident, remote=True,
                       remote_target=key or "", remote_host=setup["targets"].get(key, {}).get("host_label", ""))
            if not per_target.get(key, {}).get(sid):
                error = (errs.get(key) or "remote session not found") if key else "remote target not configured"
                rec.update(remote_missing=True, remote_error=error)
            by[(sid, ident)] = rec
    if len(_REMOTE_NEG) > 512:
        _REMOTE_NEG.clear()   # 防长驻膨胀（多目标下键数翻倍，上限同步放宽）
    return by, today, errs


def _empty_snapshot(sid, cfg):
    return {"sid": sid, "title": "", "active": False, "turns": 0, "requests": 0,
            "input": 0, "output": 0, "reasoning": 0, "cache_read": 0, "cache_write": 0,
            "total": 0, "tool_calls": 0, "retries": 0, "ctx": 0, "updated": "", "last_at": 0, "started": 0, "avg_tps": 0,
            "speed_segs": [],
            "last_turn": dict(_EMPTY_TURN), "last": {"duration_ms": 0, "ttft_ms": 0, "model": "", "tps": 0, "startedAt": 0, "endedAt": 0},
            "code": {"add": None, "del": None, "files": None}, "ctx_exc": 0,
            "tools": {"total": 0, "errors": 0, "list": []},
            "sub": {"requests": 0, "total": 0, "input": 0, "output": 0, "cache_read": 0,
                    "reasoning": 0, "cache_write": 0, "active": False, "rate_avg": 0, "list": []},
            "context_window": cfg["context_window"], "context_auto": False}


def _provider_fallback(con):
    """额度 chip 的会话无历史回退（见 snapshot 内注释）；旧库列漂移时按空串降级。
    规则 14：全表 order by completed_at desc 每帧必跑，挂 _cached_agg（2s TTL + 水位）。
    键必须带库身份：同进程内可能先后查不同库（测试夹具/远端），裸键会跨库串值。"""
    if con is None:
        return ""
    dbkey = _db_cache_key(con)
    if dbkey is None:
        return _provider_fallback_uncached(con)
    return _cached_agg(("provfbk", dbkey), _WmFn(lambda: _provider_fallback_uncached(con), con))


def _provider_fallback_uncached(con):
    try:
        st = _incr_get(con)
        if st is not None:
            return st.get_provfbk(con)
        row = con.execute(
            """select provider_id from model_usage
               where status='completed' and (query_source is null or query_source='main_turn')
                 and provider_id like 'account:%'
               order by completed_at desc limit 1""").fetchone()
    except sqlite3.Error:
        return ""
    return (row or ("",))[0] or ""


# v627 跨会话识别：只认 5 小时上限的 1308；48 小时外的陈旧中断不收
# （维护者决定 2026-12-05，初版 24 小时）。只在 ZCode 宿主上跑：snapshot() 入口对 WorkBuddy 提前返回。
_QUOTA_LIMIT_CODE = "1308"
_QUOTA_INTERRUPTED_MAX_AGE_MS = 48 * 60 * 60 * 1000
_QUOTA_LIMIT_RESET_RE = re.compile(r"限额将在\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})")


def _dict_value(obj, key):
    return obj.get(key) if isinstance(obj, dict) else None


def _quota_interrupted(con, now_ms=None):
    """v627：因 5 小时套餐限额中断、其后无任何活动的主会话（快照顶层 quota_interrupted）——
    [{"sid", "reset_at", "at"}]，按中断时刻升序，≤8 条。限额恢复自动续跑在没有横幅可看时
    靠它认出该续跑哪个会话。
    判据：会话最后一条消息（按 sequence 倒序——宿主的显示顺序，后台通知补插的旧时间戳不挤占）
    是带 1308（model_rate_limited / rate_limited）错误的助手消息；重置时刻从错误正文解析
    （与宿主限额横幅同一句「限额将在 … 重置」，本地时区）。只收 parent_id 为空、未删除未归档、
    last_outcome='error' 且 48 小时内更新过的主会话：子代理会话、更早的陈旧中断、其它错误
    （server_error 等）不收；正文解析不出重置时刻的也不收（没有到点时刻就无法排程）。
    无连接返回 None；列漂移由 _quota_interrupted_safe 兜成 None（按无字段降级）。
    每帧必跑但候选集极小（last_outcome='error' 的主会话），不挂缓存。"""
    if con is None:
        return None
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    out = []
    rows = con.execute(
        "select id from session where last_outcome = 'error' and parent_id is null"
        " and time_deleted is null and time_archived is null and time_updated >= ?"
        " order by time_updated", (now - _QUOTA_INTERRUPTED_MAX_AGE_MS,)).fetchall()
    for row in rows:
        sid = row[0]
        msg = con.execute(
            "select data, time_created from message where session_id = ?"
            " order by sequence desc, time_created desc, id desc limit 1", (sid,)).fetchone()
        if not msg:
            continue
        try:
            data = json.loads(msg[0])
        except (TypeError, ValueError):
            continue
        err = _dict_value(data, "error")
        attr = _dict_value(_dict_value(err, "data"), "attribution")
        if (not isinstance(data, dict) or data.get("role") != "assistant"
                or not isinstance(attr, dict)
                or str(attr.get("providerErrorCode")) != _QUOTA_LIMIT_CODE
                or attr.get("reason") != "rate_limited"):
            continue
        m = _QUOTA_LIMIT_RESET_RE.search(str(_dict_value(err, "data").get("message") or ""))
        if not m:
            continue
        try:
            reset_at = _epoch_ms(datetime(*(int(p) for p in m.groups())))
            at = int(msg[1] or 0)
        except (TypeError, ValueError, OverflowError, OSError):
            continue
        out.append({"sid": sid, "reset_at": reset_at, "at": at})
    out.sort(key=lambda item: (item["at"], item["sid"]))
    return out[:8]


def _quota_interrupted_safe(con):
    """同 _all_projects_usage_safe 口径：任何异常静默省略，不拖垮整帧。"""
    if con is None:
        return None
    try:
        return _quota_interrupted(con)
    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError, OverflowError,
            AttributeError, OSError):
        return None


def snapshot(force_sid="", routes=None, serve_con=None, include_speed_history=False,
             include_all_projects=False, include_speed_days=False, include_worktree=False,
             include_compactions=False, include_peak=False, since=None,
             include_quota_interrupted=False, heavy=None):
    """单次快照：最新会话 + 最近 6+6 会话池 + 今日。
    force_sid：各窗口当前会话 id，逗号分隔（泵按窗口汇总上报：主进程 IPC 映射的焦点会话 +
    overlay localStorage 键兜底），全部强制纳入快照——不在 6+6 池里的会话（新开的、久远的）
    也能被各窗口找到自己的会话并显示（v32 起；v34 改为多窗口多 sid）。
    routes：sid→目标键（泵按窗口 workspaceIdentity 路由）；未路由会话走默认目标。
    serve_con：serve 常驻进程传入的复用连接（None = 自建自关，CLI/json 一次性路径）。
    include_speed_history：桌面快照链（serve 常驻 + legacySpawn 一次性 json）显式开启，
    产出 v254 速度 Tooltip 统一轮表；CLI 报表 / MCP / 远端子查询 / zusage json 默认不带
    这份 ~200KB 增强字段，保持各自 stdout 契约。
    include_all_projects（v331）：同门控产出全部项目聚合（specs/all-projects-usage.md，
    挂顶层 all_projects，~6KB 量级）；任何 sqlite3.Error/列漂移省略字段不拖垮整帧。
    include_speed_days（v384）：同门控产出全历史按日聚合
    日桶帧（挂顶层 speed_days，≤550 日；帧体积预算与满帧实测见规格 §8，含 v457 第 7 位 tk）；开关点与 include_speed_history
    完全一致，失败降级 None 不拖垮整帧。
    include_worktree：同门控产出 force_sid 中受管 worktree 会话的
    路径与创建记录（挂顶层 worktrees，~百字节级）；分支名不在此读，主进程 git 轮询按覆写路径实时给出。
    include_compactions（v421）：同门控产出最新会话与 force_sid 各会话的压缩边界表
    （挂顶层 compactions，{sid: [{ts,b,a,cr,cw}]}，~百字节级，无 compact 行的会话省略）；
    宿主「上下文已压缩」分隔线统计标注的数据源，语义见 _session_compactions。
    include_peak（v480）：同门控产出峰谷时段段
    （挂顶层 peak，{glm_plan: {is_peak,next_change_at,factors}}，纯函数现算）；价表模块
    缺失/异常省略，模型选择器倍率徽标的数据源，口径单一来源 token_pricing。
    include_quota_interrupted（v627）：与 include_all_projects
    同门控产出「被 5 小时上限中断、其后无活动」的主会话清单（挂顶层 quota_interrupted，
    ≤8 条、百字节级，无 rev 去重）；无连接 / 缺列 / 查询失败按无字段降级，渲染端只认横幅。
    只在 ZCode 宿主产出——WorkBuddy 不支持自动续跑（上面的宿主分流已提前 return）。
    since（snapshot-revision-delta.md（git 历史），仅 serve 常驻链传入）：{field: 已知 rev} 表，
    三个 rev 字段修订未变时省略块体只回 field_rev，主进程回填后再推送；None（CLI/一次性
    json/远端子查询）时输出与旧实现逐字节一致。
    heavy（issue #1049，仅 serve 常驻链传入）：{sid: 主进程已持有的重块修订号}。None =
    协议关闭，输出与旧实现逐字节一致；给值（空对象也算）时完整行尾追加 heavy_rev，修订号
    相等的行省略 sub / agentUsage，由主进程回填后再推送。
    连接所有权归调用方：serve 模式下查询期出错会就地 close（调用方下次探活重建），
    finally 不重复关闭。"""
    con = serve_con
    owns_con = serve_con is None
    local_error = None
    cfg = load_config()
    # 价表配置要在宿主分流之前：WorkBuddy 分支会提前 return，放后面会让它的快照
    # 读不到 pricing-cache.json（汇率与运行时更新的牌价都落在这个文件里）。
    if _pricing is not None:
        try:
            _pricing.configure(cfg)   # 定位 pricing-cache.json（config.json 同目录优先）
        except Exception:
            pass
    if resolve_host(cfg=cfg) == HOST_WORKBUDDY:
        # WorkBuddy：上下文来自 session_usage，逐请求指标来自会话正文（见 wb_snapshot）；
        # 结构见 host_caps —— 缺什么就声明不可用，不伪造 0 值
        return wb_snapshot(force_sid, cfg=cfg, serve_con=serve_con)
    scopes = None
    if isinstance(routes, list):
        scopes = []
        for scope in routes:
            if not isinstance(scope, dict):
                continue
            sid, ident = str(scope.get("sid") or ""), str(scope.get("workspaceIdentity") or "").strip()
            if _REMOTE_SID_RE.fullmatch(sid) and ident and (sid, ident) not in scopes:
                scopes.append((sid, ident))
        force_sid = ",".join([str(force_sid)] + [s for s, _ in scopes])
        routes = {}
    frame_token = _FRAME_CONTEXT.set([con, _FRAME_UNSET, _FRAME_UNSET, {}])
    try:
        if owns_con:
            con = connect()
            _FRAME_CONTEXT.get()[0] = con
    except (sqlite3.Error, RuntimeError) as exc:
        # RuntimeError：注册表缺内置条目的 fail-closed（生产不可达），帧内降级同
        # sqlite3.Error（S04 收口 S02 R3 前瞻加固）。
        local_error = str(exc)[:200]
    try:
        force_sids = []
        for fs in str(force_sid).split(","):
            fs = fs.strip()
            if fs and re.fullmatch(r"[A-Za-z0-9_-]+", fs) and fs not in force_sids:
                force_sids.append(fs)
        try:
            st_frame = _incr_get(con) if con else None
            if st_frame is not None:
                st_frame._ensure_unified(
                    con,
                    need_speed_history=include_speed_history,
                    need_speed_days=include_speed_days,
                )
            day = _day_start()
            start_ms, end_ms = _epoch_ms(day), _epoch_ms(day + timedelta(days=1))
            today = _cached_agg(("today", start_ms), _WmFn(lambda: _today_usage(
                con, start_ms, end_ms), con)) if con else (0,) * 16
            # v301 今日平均输出速度 + v375 逐模型速度 + v202 费用/明细：合并为单一缓存条目。
            # 速度口径=_turn_rate（_row_gen_ms 生成窗口 + 200ms–1h 有效段过滤；子代理/
            # 辅助行不计），与会话均 avg_tps 同源不同范围；per_model 在同遍循环累加，
            # 挂到模型明细「平均速度」列，KPI 与模型明细读同一份，零新增扫描。
            # 缓存仍经 _WmFn 带连接（水位续用不失效）；任何失败（含最小桩连接无 fetchall）
            # 速度降 0、明细降空，消费端 >0 门控显「—」，不拖垮整帧（同 project/cost 口径）。
            def _today_detail():
                st = _incr_get(con)
                if st is not None and start_ms == st.today_start_ms and end_ms == st.today_end_ms:
                    return st.get_today_detail(con)
                per_model = {}
                today_prov = {}
                try:
                    rate = _turn_rate(con.execute(
                        """select output_tokens, first_token_at, completed_at, started_at, reasoning_tokens, model_id, provider_id
                           from model_usage where status='completed' and completed_at between ? and ?
                             and (query_source is null or query_source='main_turn')""",
                        (start_ms, end_ms),
                    ).fetchall(), _provider_first_token_cover_rules(con), per_model)["tps"]
                except Exception:
                    rate = 0
                models, cost = _scope_models_cost(
                    con, "completed_at between ? and ?", (start_ms, end_ms), per_model,
                    prov_out=today_prov)
                out = {"cost": cost, "models": models if models else [], "tps": rate}
                # 供应商统计（usage-inspector 3.1）：prov_out 只在分组查询实际执行并
                # 计价成功时填充——与增量 get_today_detail 同门控（早退省键）。
                if "count" in today_prov:
                    out["provider_count"] = today_prov["count"]
                    if today_prov.get("unknown"):
                        out["provider_unknown"] = True
                return out
            try:
                today_detail = _cached_agg(("todaydetail", start_ms), _WmFn(_today_detail, con)) if con else None
            except Exception:
                today_detail = None
            today_rate = today_detail["tps"] if today_detail else 0
            today_cost = today_detail["cost"] if today_detail else None
            rows = _scan_session_ids(con) if con else []
            have_local = set()
            frame_scope = _FRAME_CONTEXT.get()
            if con and force_sids:
                srows_cache = frame_scope[3].setdefault("session_rows", {}) if (
                    frame_scope is not None and frame_scope[0] is con) else None
                for off in range(0, len(force_sids), 500):
                    part = force_sids[off:off + 500]
                    qmarks = ",".join("?" * len(part))
                    for sr in con.execute(f"select * from session where id in ({qmarks})", part):
                        if isinstance(sr, sqlite3.Row):
                            sid_key = sr["id"]
                            if srows_cache is not None:
                                srows_cache[sid_key] = sr
                        else:
                            sid_key = sr[0]
                        have_local.add(sid_key)
                if srows_cache is not None and con.row_factory is sqlite3.Row:
                    for fs in force_sids:
                        srows_cache.setdefault(fs, None)
                missing_force = [fs for fs in force_sids if fs not in have_local]
                if missing_force:
                    if st_frame is not None and "scan" in st_frame.ready and st_frame.scan_map is not None:
                        have_local |= {fs for fs in missing_force if fs in st_frame.scan_map}
                    else:
                        for off in range(0, len(missing_force), 500):
                            part = missing_force[off:off + 500]
                            mq = ",".join("?" * len(part))
                            have_local |= {r[0] for r in con.execute(
                                f"select distinct session_id from model_usage where session_id in ({mq})", part)}
        except sqlite3.Error as exc:
            local_error = str(exc)[:200]
            con.close()
            con = None
            today, rows, have_local, today_rate = (0,) * 16, [], set(), 0
            today_detail, today_cost = None, None   # 本块可能早于明细绑定就触发（如今日聚合先炸）：不重绑会在组帧时 UnboundLocalError 丢整帧
        known_sids = [s for s in force_sids if s in have_local]
        # 远端补齐（v12）：本地不存在的 force 会话按路由分组查各自远端库
        setup = _remote_setup(cfg)
        remote_by, remote_today, remote_errs = {}, {}, {}
        if force_sids and (setup or scopes is not None):
            remote_by, remote_today, remote_errs = _remote_fetch(
                force_sids, have_local, setup or {"targets": {}, "identities": {}, "default": None}, routes, scopes)
        remote_err = next(iter(remote_errs.values()), None)   # 兼容旧单错误字段（第一个目标）
        # 本地库里没有的 force 会话（远端/他机会话，或数据还没落库）。渲染端据此给提示：
        # 零值不再只能靠用户猜"插件坏了"（issue #14），也区分"远端也没查到"（issue #10）。
        not_local = [s for s in force_sids if s not in have_local] if force_sids else []
        def local_snapshot(sid, light=False):
            nonlocal local_error
            if con is None:
                return _empty_snapshot(sid, cfg)
            try:
                if light:
                    return _light_snapshot(con, sid, cfg)
                if heavy is None:   # 协议关闭：调用形状与旧实现一致（替身 / 桩按旧签名打桩）
                    return _session_snapshot(con, sid, cfg)
                return _session_snapshot(con, sid, cfg, heavy=heavy)
            except sqlite3.Error as exc:
                # 本地明细表缺失不能丢弃已成功的远端分片，失败行单独降级。
                local_error = str(exc)[:200]
                return _empty_snapshot(sid, cfg)

        # 工作流 actor 会话（sess_dwf-*）不进 latest 候选：run 进行中多个 actor 轮流活跃，
        # 全库 max(completed_at) 几乎恒被它们占据，顶层 session/CLI current 会被顶成 run
        # 视角。普通子代理（sess_subagent_*）保持既有候选语义。
        latest_sid, ids = _recent_pool(con, rows)
        # 远端命中的会话不进本地 ids 循环（本地 _session_snapshot 查不到只会产出零值行）
        remote_ids = [s for s in force_sids if s in remote_by]
        for fs in reversed(force_sids):
            if fs not in ids and fs not in remote_ids:
                ids.insert(0, fs)
        force_set = set(force_sids)
        full_n = len(force_sids) + 3
        if con is not None and ids and getattr(con, "row_factory", None) is sqlite3.Row:
            frame_scope = _FRAME_CONTEXT.get()
            if frame_scope is not None and frame_scope[0] is con:
                srows_cache = frame_scope[3].setdefault("session_rows", {})
                need_srows = [sid for sid in ids if sid not in srows_cache]
                if need_srows:
                    try:
                        for off in range(0, len(need_srows), 500):
                            part = need_srows[off:off + 500]
                            qm = ",".join("?" * len(part))
                            for sr in con.execute(f"select * from session where id in ({qm})", part):
                                if isinstance(sr, sqlite3.Row):
                                    srows_cache[sr["id"]] = sr
                        for sid in need_srows:
                            srows_cache.setdefault(sid, None)
                    except (sqlite3.Error, TypeError, KeyError, IndexError):
                        pass
                full_sids = list(dict.fromkeys(
                    ([latest_sid] if latest_sid else [])
                    + [sid for i, sid in enumerate(ids) if i < full_n or sid in force_set]
                ))
                if full_sids:
                    try:
                        has_ch = set()
                        for off in range(0, len(full_sids), 500):
                            part = full_sids[off:off + 500]
                            qm = ",".join("?" * len(part))
                            has_ch |= {r[0] for r in con.execute(
                                f"select distinct parent_id from session where parent_id in ({qm})", part)
                                if r}
                        frame_scope[3]["has_children"] = has_ch
                        frame_scope[3]["has_children_checked"] = set(full_sids)
                    except (sqlite3.Error, TypeError, KeyError, IndexError):
                        pass
                    try:
                        tmap = {sid: [] for sid in full_sids}
                        valid_tmap = True
                        for off in range(0, len(full_sids), 500):
                            part = full_sids[off:off + 500]
                            qm = ",".join("?" * len(part))
                            for tr in con.execute(
                                f"""select session_id, tool_name, count(*), coalesce(sum(duration_ms),0),
                                           sum(case when status='error' then 1 else 0 end)
                                    from tool_usage where session_id in ({qm}) and status in ('completed','error')
                                    group by session_id, tool_name order by count(*) desc, tool_name""",
                                part,
                            ):
                                if len(tr) < 5 or tr[0] not in tmap:
                                    valid_tmap = False
                                    break
                                tmap[tr[0]].append(tr[1:])
                            if not valid_tmap:
                                break
                        if valid_tmap:
                            frame_scope[3]["tool_rows"] = tmap
                    except (sqlite3.Error, TypeError, KeyError, IndexError):
                        pass
        base = local_snapshot(latest_sid) if latest_sid else _empty_snapshot("", cfg)
        # recent 池瘦身（v8）：状态条只渲染 1 个会话，完整快照只给兜底候选
        # （force + latest + 最近活跃前 2），其余长尾行走轻量查询（单会话 38ms→2ms）。
        # force 会话按 sid 判定恒为完整快照，不能只看池内位置：force 会话若本来就排在
        # 最近池里（插入被跳过、原位保留），按 i < full_n 分层会把它误降级成轻量行——
        # last_turn/last/tools.list 全空，正是上游 issue #22「只显示总 token、其余全空」
        # 的成因；远端会话走同一条 json 子命令，同样中招。
        rec = []
        for i, sid in enumerate(ids):
            if sid == latest_sid:
                rec.append(base)
            else:
                rec.append(local_snapshot(sid, light=i >= full_n and sid not in force_set))
        # 项目累计（v159）：为池内本地行注入所属项目全部会话的聚合，overlay 在
        # 「会话累计」右侧渲染「项目累计」格。latest 行与顶层 base 是同一对象，
        # 顶层 session 键自动获得；scopes 插入的本地行经 {...row} 展开同样携带。
        # 可选增强字段：任何失败按无字段降级，不拖垮整帧（同 provider_fallback 口径）。
        if con is not None:
            proj_cache = {}
            pj_au_cache = {}
            for row in rec:
                psid = row.get("sid")
                if not psid or row.get("remote") or "project" in row:
                    continue
                if psid not in proj_cache:
                    try:
                        # 模型明细跟随行粒度：轻量行不带（与 _light_snapshot 无 models 键同款）
                        proj_cache[psid] = _project_usage(con, psid, with_models="models" in row)
                    except (sqlite3.Error, TypeError, ValueError, KeyError, IndexError,
                            OverflowError, AttributeError):
                        # 可选增强字段统一降级口径（同 _all_projects_usage_safe）：任何失败只丢
                        # 本行 project，不拖垮整帧快照。issue #547 的整行全 0 正是 TypeError 逃出
                        # 本 except 导致 snapshot 整体失败。
                        proj_cache[psid] = None
                if proj_cache[psid]:
                    # 3.2（Issue #862 扩展）：项目主+子分区块。按项目身份缓存（同项目多行
                    # 只算一次）；轻量行跳过（与 v159 models 粒度一致，不为块把轻行变重）。
                    try:
                        if "models" in row:
                            prow2 = con.execute(
                                "select project_id, directory from session where id=?", (psid,)).fetchone()
                            if prow2 and prow2[0]:
                                pkey2 = _norm_path_key((prow2[1] or "").replace("\\", "/").rstrip("/"))
                                pj_key = (prow2[0], pkey2)
                                if pj_key not in pj_au_cache:
                                    members2 = _project_members(con, prow2[0], pkey2)["members"]
                                    pj_au_cache[pj_key] = _scope_agent_usage_scope(
                                        con, "project", sids=sorted(members2), base=proj_cache[psid])
                                _pj_au = pj_au_cache[pj_key]
                                # 不写共享缓存基座（复审 R2-MAJOR：写进 _PROJ_CACHE 会让旧块跨帧
                                # 残留、轻量行继承，失败/跳过时残留旧数字）——逐行浅拷挂块；
                                # 失败/跳过时行基座不含块=legacy 降级。失败省键同今日/全部项目。
                                pj_row = dict(proj_cache[psid])
                                if _pj_au is not None:
                                    pj_row["agentUsage"] = {"v": _AGENT_USAGE_VERSION, "scope": _pj_au}
                                row["project"] = pj_row
                    except Exception:
                        pass
                    if "project" not in row:
                        row["project"] = proj_cache[psid]
        # rec 建好后把远端快照挂到池首：overlay 按 sid 匹配 mine，顺序只影响兜底展示
        rec = ([remote_by[s] for s in reversed(remote_ids)] + rec) if scopes is None else (
            [{**_empty_snapshot(sid, cfg), **row} for (sid, _), row in remote_by.items()] + rec)
        if scopes is not None:
            local_rows = {row["sid"]: row for row in rec if not row.get("remote")}
            for sid, ident in scopes:
                if not ident.startswith("remote:"):
                    rec.insert(0, {**local_rows.get(sid, _empty_snapshot(sid, cfg)), "workspace_identity": ident})
        # v331 全部项目聚合：桌面快照链显式开启；
        # 失败按无字段降级，不拖垮整帧（与 provider_fallback 同款口径）
        all_proj = _all_projects_usage_safe(con) if include_all_projects else None
        if all_proj:
            # 3.2（Issue #862 扩展）：全部项目主+子分区块（增量子桶 Σ全部会话；
            # 直接挂共享基座但失败/异常必删键——rev/身份稳定性（serve push 去重）与
            # 不残留旧块兼得（R3-MAJOR 的异常残留由 except 内 pop 根绝，不再逐帧拷贝）
            # 增量不可用时函数内全量 SQL 回退，结果逐项相等）。失败/异常一律省键。
            try:
                st_au = _incr_get(con)
                if st_au is not None:
                    st_au._ensure_all_projects(con)
                all_proj["agentUsage"] = _scope_agent_usage_scope(
                    con, "all_projects", base=all_proj,
                    all_agg=st_au.ap_sess_agg if st_au is not None else None,
                    all_groups=st_au.ap_sess_groups if st_au is not None else None)
                if all_proj["agentUsage"] is None:
                    all_proj.pop("agentUsage", None)   # 失败省键（与今日/项目一致）
                else:
                    # 消费端读 agentUsage.scope（同今日/项目块）
                    all_proj["agentUsage"] = {"v": _AGENT_USAGE_VERSION, "scope": all_proj["agentUsage"]}
            except Exception:
                all_proj.pop("agentUsage", None)   # 异常同样省键，不残留旧块
        qi_list = _quota_interrupted_safe(con) if include_quota_interrupted and con is not None else None
        wt_facts = _worktree_facts_safe(con, force_sids) if include_worktree else None
        # v421：压缩边界表候选=最新会话 + force_sid（去重保序）——时间线标注只关心
        # 当前各窗口正在显示的会话，与 worktrees 的候选集合同型。
        cmp_map = (_session_compactions_safe(
            con, list(dict.fromkeys(([latest_sid] if latest_sid else []) + list(force_sids))))
            if include_compactions else None)
        # 3.2（Issue #862 扩展）：今日主+子分区（当日有界查询，_WmFn 水位缓存同
        # today_detail 口径；总量走既有精确路径不变，分区只喂拆分展示）。失败省键。
        today_au = None
        if con:
            try:
                today_au = _cached_agg(("todayua", start_ms), _WmFn(lambda: _scope_agent_usage_scope(
                    con, "today", base=None, start_ms=start_ms, end_ms=end_ms), con))
            except Exception:
                today_au = None
        return {
            # 宿主与能力声明（v241）：消费端据此选择可用指标，不再靠字段缺失猜数据源；
            # 旧消费端忽略未知键，不影响既有渲染。
            "host": HOST_ZCODE,
            "caps": host_caps(HOST_ZCODE),
            "local_error": local_error,
            "session": base,
            "last_turn": base["last_turn"],
            "last": base["last"],
            "today": {
                "requests": today[0], "input": today[1], "output": today[2],
                "cache_read": today[3], "total": today[4],
                "reasoning": today[6], "retries": today[7], "cache_write": today[8],
                "started": today[9] or 0, "last_at": today[10] or 0,
                # v298.1：今日轮数（turn_id 去重）；旧测试桩/远端行元组可能只有 11 列，长度守卫
                "turns": (today[11] or 0) if len(today) > 11 else 0,
                # v301 今日级平均耗时/平均延迟（_today_usage 附加列，长度守卫兼容旧元组）
                # 与今日加权平均输出速度（消费端均按 >0 门控，缺字段诚实降级不伪造）
                "avg_duration_ms": round(today[12] or 0) if len(today) > 12 else 0,
                "avg_ttft_ms": round(today[13] or 0) if len(today) > 13 else 0,
                "avg_tps": today_rate,
                # v302.2 今日请求规模行：今日去重会话数 + Σ生成耗时（总耗时，真实生成时间非墙钟）
                "sessions": (today[14] or 0) if len(today) > 14 else 0,
                "duration_ms": int(today[5] or 0),
                # v302.3 今日模型明细标题行右侧：Σ工具调用（重试已在 today[7]）
                "tool_calls": (today[15] or 0) if len(today) > 15 else 0,
                # v202 预估费用+模型明细（可选增强字段；价表模块缺失时省略）
                **({"cost_usd": today_cost} if today_cost is not None else {}),
                **({"models": today_detail["models"]} if today_detail and today_detail["models"] else {}),
                # 供应商统计（usage-inspector 3.1）：今日去重非空 provider 数 + 未知标记，
                # 随 today_detail 透传（明细早退/失败省键，不伪造 0）
                # 3.2（Issue #862 扩展）：今日主+子分区块（combined==既有总量，守恒）；
                # 消费端读 agentUsage.scope（07 statUaView scopeKind），必须带版本化包装；失败省键
                **({"agentUsage": {"v": _AGENT_USAGE_VERSION, "scope": today_au}}
                   if today_au is not None else {}),
                **({"provider_count": today_detail["provider_count"]}
                   if today_detail and "provider_count" in today_detail else {}),
                **({"provider_unknown": True}
                   if today_detail and today_detail.get("provider_unknown") else {}),
            },
            # 远端数据源（v12）：显示远端会话时 overlay 按其 remote_target 取对应主机的今日值；
            # dict 键=目标键。remote_error 保留首个错误（旧字段），remote_errors 按目标细分。
            "remote_today": remote_today,
            "remote_error": remote_err,
            "remote_errors": remote_errs,
            # 目标清单（泵路由用）：identity → 键；host_label 供日志/诊断
            "remote_targets": [
                {"key": k, "host_label": rc["host_label"], "identities": rc["identities"]}
                for k, rc in (setup or {}).get("targets", {}).items()
            ],
            "not_local": not_local,               # 不在本地库的 force 会话 id（issue #14 提示用）
            # v96 额度 chip 的会话无历史回退：全局最近一个完成的套餐档请求（账号级数据，
            # 与会话无关）。会话自身没有任何请求历史（新会话/刚切模型还没发请求）时，
            # 渲染端用它跟随账号当前套餐档，消除"切模型到首个请求完成之间 chip 空窗"。
            # 只取 account:*（内置套餐档）；最近请求是自定义 provider 时为空串，不回退。
            # 可选回退字段不拖垮整帧：旧库缺列时按未配置降级（与单会话降级同款口径）。
            "provider_fallback": _provider_fallback(con),
            # SCNet 账本估算（无凭据）：主进程注入 quota-client 的 scnet 源；未配置为 None
            "scnet_estimate": _scnet_estimate(con),
            # v202 预估费用汇率视图（USD→CNY，供展示层换算 ¥）：None=无有效汇率，
            # 展示层诚实降级 USD 原值，不编造汇率。与额度/SCNet 链互不推导。
            "fx": (_pricing.fx_view() if _pricing is not None else None),
            # v642.2（review F-R2-06）：价表修订戳（牌价表
            # synced_at + 汇率取数时刻）——渲染端并入图表失效指纹，价表 12h 运行时同步后
            # 已打开的费用趋势图据此标「更新中/取数于」并限频重取。旧主桥/旧帧缺键时渲染端
            # 按缺省处理（指纹退化为旧行为，不报错）。
            "pricingRev": ((_pricing.PRICING_META.get("synced_at") or "") + ":" +
                           str(int((_pricing.fx_view() or {}).get("at") or 0))) if _pricing is not None else None,
            # v254 速度 Tooltip 统一轮表（真实库有界扫描、2s 缓存）：桌面快照链产出
            # （serve 常驻与 legacySpawn 一次性 json 都显式带桌面标记，避免常驻进程空闲
            # 回收/重启交替期偶发缺字段而回退旧版整卡）。CLI / MCP / 远端子查询的 stdout
            # 契约不夹带这份 ~200KB 增强字段；旧远端/无本地连接/缺列降级时省略，渲染端判空回退。
            # 规则 27：同时带 speed_history_rev（对象身份绑定的不透明串，见 _rev_of），主进程据此
            # 把 rev 未变的后续帧改发 {_ref:"unchanged"}；降级省略时 rev 一并省略。
            **(_with_rev("speed_history", _speed_history_safe(con, latest_sid),
                         (since or {}).get("speed_history")) if include_speed_history else {}),
            # v384 全历史按日聚合：与 speed_history 同款
            # 门控/降级（None=失败，渲染端判空）；CLI / MCP / 远端子查询 stdout 不夹带
            # 规则 27（WP6 扩展）：同时带 speed_days_rev（与 speed_history_rev 同款，值对象
            # 身份绑定；_DAYS_CACHE 命中/水位续用返回同一对象即同一 rev，重算即换代；
            # 降级省略时 rev 一并省略，主进程按字段缺失作废记录，安全方向）
            **(_with_rev("speed_days", _speed_days_safe(con),
                         (since or {}).get("speed_days")) if include_speed_days else {}),
            # v480 模型选择器峰谷倍率：与 speed_history
            # 同门控；价表模块缺失/异常省略（None），渲染端判空静默。CLI/MCP 不走本函数，
            # 手机中继 lean 链与远端子查询不带，纯函数现算无缓存
            **({"peak": _peak_segment_safe(version_override=_peak_plan_version_cfg(cfg))} if include_peak else {}),
            # v331 全部项目聚合：桌面快照链顶层可选字段；
            # 无连接/缺列降级时省略，渲染端判空显「暂不可用」，不借当前项目数据冒充
            # 规则 27：同时带 all_projects_rev（与 speed_history_rev 同款；降级省略时 rev 一并省略）
            **_with_rev("all_projects", all_proj, (since or {}).get("all_projects")),
            # v627 跨会话识别：桌面快照链顶层可选字段；
            # 降级省略（不是 null），渲染端按「来源不可用」处理
            **({"quota_interrupted": qi_list} if qi_list is not None else {}),
            # 受管 worktree 会话路径与创建记录：桌面链顶层可选
            # 字段；无命中/降级省略（不是 null），渲染端判空回退现状
            **({"worktrees": wt_facts} if wt_facts is not None else {}),
            # v421 压缩边界表（历史 specs，无独立规格，语义注释见 _session_compactions）：
            # 桌面快照链顶层可选字段；无命中/降级省略（不是 null），渲染端判空不标注
            **({"compactions": cmp_map} if cmp_map else {}),
            "remote_enabled": bool(setup),        # 是否存在可用远端目标（区分"没配"与"配了没查到"）
            "known_sids": known_sids,
            "context_window": base["context_window"],
            "context_auto": base["context_auto"],
            "code": base["code"],
            "ctx_exc": base["ctx_exc"],
            "tools": base["tools"],
            "recent": rec,
        }
    finally:
        if con is not None and owns_con:
            con.close()
        _FRAME_CONTEXT.reset(frame_token)


# ---------- WorkBuddy 数据源（会话级上下文 + 正文逐请求用量） ----------
# 两路数据拼起来才是完整口径：
#   1) ~/.workbuddy/workbuddy.db 的 session_usage —— 当前上下文用量 used / 窗口 size；
#   2) projects/<项目>/<sid>.jsonl 的 providerData.rawUsage —— 每次模型调用的
#      prompt/completion/思考/缓存/credit，以及轮次、工具调用与生成时间窗口。
# 正文解析放在 wb_usage.py；旧构建可能没有这个文件，缺失时退回「只有上下文 + credit」。
try:
    import wb_usage as _wb_usage
except ImportError:
    _wb_usage = None

_WB_SCAN_LIMIT = 2000     # session_usage 单次扫描上限（按最后活动倒序）
_WB_ENRICH = 6            # 只为最近 N 个会话解析正文（状态条只渲染 1 个，其余作兜底）
_WB_SQL = """
select u.session_id as sid, u.used, u.size, u.updated_at as usage_at, u.credit_json,
       s.cwd, s.title, s.custom_title, s.status, s.model, s.context_window,
       s.created_at, s.last_activity_at, s.updated_at as session_at,
       s.is_playground, s.is_background_automation
  from session_usage u
  left join sessions s on s.id = u.session_id
 where s.deleted_at is null
 order by max(coalesce(u.updated_at, 0), coalesce(s.last_activity_at, 0),
              coalesce(s.updated_at, 0)) desc
 limit %d
""" % _WB_SCAN_LIMIT


def _wb_credit_total(raw):
    """credit_json = {计价条目 id: credit}（宿主口径：一轮一条）。

    正文里拿不到 credit 时的回退来源；损坏 JSON / 非数值按跳过处理，不整行失败。"""
    if not raw:
        return 0.0, 0
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return 0.0, 0
    if not isinstance(data, dict):
        return 0.0, 0
    total, n = 0.0, 0
    for value in data.values():
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        total += float(value)
        n += 1
    return round(total, 4), n


def _wb_int(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _wb_window(row, cfg):
    """上下文窗口：session_usage.size > sessions.context_window > 配置默认。
    第二项 = 是否回退值（size 命中是权威值，只有后两级才是回退）。"""
    window = _wb_int(row["size"])
    if window > 0:
        return window, False
    window = _wb_int(row["context_window"])
    if window > 0:
        return window, True
    return _wb_int(cfg.get("context_window")) or 128000, True


def _wb_stats(sid):
    """会话正文解析（含逐请求用量/轮次/工具）。文件不存在或无 wb_usage 时返回 None。"""
    if _wb_usage is None or not sid:
        return None
    try:
        path = _wb_usage.session_file(sid)
        if not path:
            return None
        parsed = _wb_usage.parse_transcript(path)
        if not parsed.get("requests"):
            return None
        return {
            "parsed": parsed,
            "sum": _wb_usage.summarize(parsed),
            "turn": _wb_usage.last_turn(parsed),
            "path": str(path),
        }
    except Exception:   # noqa: BLE001 — 单个会话正文坏掉不能拖垮整帧
        return None


def _wb_row(row, cfg, stats=None):
    """session_usage 行（+可选正文统计）→ 与 ZCode 快照同构的会话行。"""
    sid = row["sid"] or ""
    window, auto = _wb_window(row, cfg)
    credits, credit_entries = _wb_credit_total(row["credit_json"])
    used = _wb_int(row["used"])
    last_at = max(_wb_int(row["usage_at"]), _wb_int(row["last_activity_at"]), _wb_int(row["session_at"]))
    status = str(row["status"] or "")
    model = str(row["model"] or "")
    out = _empty_snapshot(sid, {"context_window": window})
    out.update({
        "host": HOST_WORKBUDDY,
        "title": (row["custom_title"] or row["title"] or "") or "",
        "active": bool(status.lower() in ("working", "running", "streaming")
                       or (last_at and int(time.time() * 1000) - last_at < SESSION_TIMEOUT_MS)),
        "ctx": used,
        "context_window": window,
        "context_auto": auto,
        "updated": (_ts(last_at).strftime("%H:%M:%S") if last_at else ""),
        "last_at": last_at,
        "started": _wb_int(row["created_at"]),
        "model": model,
        "cwd": str(row["cwd"] or ""),
        "status": status,
        "credits": credits,
        "credit_entries": credit_entries,
        "is_sub": False,
        "parent": None,
        "is_playground": bool(_wb_int(row["is_playground"])),
        "is_background": bool(_wb_int(row["is_background_automation"])),
        "last": {"duration_ms": 0, "ttft_ms": 0, "model": model, "tps": 0,
                 "startedAt": 0, "endedAt": last_at},
    })
    if not stats:
        return out
    summ, turn, parsed = stats["sum"], stats["turn"], stats["parsed"]
    # 逐请求口径覆盖会话级兜底（正文才是真数据源；session_usage 只补上下文与窗口）
    out.update({
        "turns": summ["turns"],
        "requests": summ["requests"],
        "input": summ["input"],
        "output": summ["output"],
        "reasoning": summ["reasoning"],
        "cache_read": summ["cache_read"],
        "cache_write": summ["cache_write"],
        "total": summ["total"],
        "tool_calls": summ["tool_calls"],
        "retries": 0,
        "avg_tps": summ["avg_tps"],
        "started": summ["started"] or out["started"],
        "last_at": max(out["last_at"], summ["last_at"]),
        "model": parsed.get("model") or model,
        "title": out["title"] or parsed.get("title") or "",
        "cwd": out["cwd"] or parsed.get("cwd") or "",
        # 正文 credit 合计为 0 时回退宿主 credit_json（正文不记 credit 的部署仍有会话级值）
        "credits": summ["credits"] if summ["credits"] else credits,
        # 费用按模型分组计（价表命中的才计入）；未定价模型进 cost_unknown，
        # 上层显示「部分预估」，拿不到就不写 0。
        "cost_usd": summ.get("cost_usd"),
        "cost_partial": bool(summ.get("cost_partial")),
        "cost_unknown": list(summ.get("cost_unknown") or []),
        "cost_models": summ.get("cost_models") or [],
        "models": summ.get("cost_models") or [],
        "tool_errors": summ.get("tool_errors", 0),
        "speed_segs": [r["tps"] for r in parsed["requests"] if r.get("gen_ms")][-_SPEED_SEGS_MAX:],
        # 悬停速度卡要画柱状图：每段带时间与用量，光有数值无法标时间轴
        "speed_points": [{"tps": r["tps"], "ts": r["ts"], "output": r["output"],
                          "total": r["prompt"] + r["output"]}
                         for r in parsed["requests"] if r.get("gen_ms")][-_SPEED_SEGS_MAX:],
    })
    out["last_turn"] = dict(_EMPTY_TURN, **{k: v for k, v in turn.items() if k in _EMPTY_TURN})
    out["last_turn"]["cost_usd"] = turn.get("cost_usd")
    out["last_turn"]["cost_unknown"] = list(turn.get("cost_unknown") or [])
    out["last_turn"]["cost_models"] = list(turn.get("cost_models") or [])
    out["last_turn"]["credits"] = turn.get("credits", 0)
    out["last"] = {"duration_ms": turn.get("duration_ms", 0), "ttft_ms": 0,
                   "model": out["model"], "tps": summ["last_tps"],
                   "startedAt": turn.get("started", 0), "endedAt": turn.get("ended", 0)}
    out["tools"] = {"total": parsed.get("tool_calls", 0),
                    "errors": parsed.get("tool_errors", 0),
                    "list": parsed.get("tools", [])[:12]}
    return out


def _wb_rows(con, cfg=None):
    """可用会话行（最近 N 个补正文统计，其余只带上下文），按最后活动倒序。"""
    _wb_ready_pricing()
    cfg = cfg if cfg is not None else load_config()
    raw = con.execute(_WB_SQL).fetchall()
    rows = []
    for i, r in enumerate(raw):
        stats = _wb_stats(r["sid"]) if i < _WB_ENRICH else None
        rows.append(_wb_row(r, cfg, stats))
    rows.sort(key=lambda r: (-r["last_at"], r["sid"]))
    return rows


def _wb_empty_row(cfg):
    row = _empty_snapshot("", cfg)
    row.update({"host": HOST_WORKBUDDY, "model": "", "cwd": "", "status": "",
                "credits": 0.0, "credit_entries": 0, "is_sub": False, "parent": None})
    return row


def _wb_pct(row):
    window = row["context_window"] or 0
    return (row["ctx"] / window * 100) if window else 0.0


def _wb_stamp(ms, fmt="%Y-%m-%d %H:%M:%S"):
    t = _ts(ms)
    return t.strftime(fmt) if t else "?"


def wb_snapshot(force_sid="", cfg=None, serve_con=None):
    """WorkBuddy 快照：顶层键与 ZCode 快照对齐。

    会话/本轮/工具/速度来自正文逐请求记录，上下文来自 session_usage，
    今日与项目累计为跨会话聚合；费用按价表逐模型估算，未收录模型记 None 并带 cost_unknown。"""
    cfg = cfg if cfg is not None else load_config()
    if _pricing is not None:
        try:
            _pricing.configure(cfg)   # 让直接调用者也能读到 pricing-cache.json 的汇率
        except Exception:
            pass
    con, owns, local_error = serve_con, False, None
    if con is None or host_of(con) != HOST_WORKBUDDY:
        try:
            con = connect(HOST_WORKBUDDY)
            owns = True
        except sqlite3.Error as exc:
            con, local_error = None, str(exc)[:200]
    try:
        rows = _wb_rows(con, cfg) if con is not None else []
        by_sid = {r["sid"]: r for r in rows}
        force = []
        for fs in str(force_sid).split(","):
            fs = fs.strip()
            if fs and re.fullmatch(r"[A-Za-z0-9_-]+", fs) and fs not in force:
                force.append(fs)
        known_sids = [s for s in force if s in by_sid]
        not_local = [s for s in force if s not in by_sid]
        base = by_sid[known_sids[0]] if known_sids else (rows[0] if rows else _wb_empty_row(cfg))
        rec, seen = [], set()
        for row in [by_sid[s] for s in known_sids] + rows:
            if row["sid"] in seen:
                continue
            seen.add(row["sid"])
            rec.append(row)
            if len(rec) >= max(6, len(known_sids) + 6):
                break
        start_ms = _epoch_ms(_day_start())
        active_today = [r for r in rows if r["last_at"] >= start_ms]
        new_today = [r for r in rows if r["started"] >= start_ms]
        agg = {}
        if _wb_usage is not None:
            try:
                agg = _wb_usage.aggregate_since(start_ms)
            except Exception:   # noqa: BLE001 — 今日聚合失败只影响今日格
                agg = {}
        today = {
            "requests": agg.get("requests", 0),
            "input": agg.get("input", 0),
            "output": agg.get("output", 0),
            "cache_read": agg.get("cache_read", 0),
            "cache_write": agg.get("cache_write", 0),
            "total": agg.get("total", 0),
            "reasoning": agg.get("reasoning", 0),
            "retries": 0,
            "started": start_ms,
            "sessions": len(active_today),
            "new_sessions": len(new_today),
            "credits": round(agg.get("credits", 0.0), 4),
            "first_at": agg.get("first_at", 0),
            "last_at": agg.get("last_at", 0) or max([r["last_at"] for r in active_today], default=0),
            "tool_calls": agg.get("tool_calls", 0),
            "tool_errors": agg.get("tool_errors", 0),
            "cost_usd": agg.get("cost_usd"),
            "cost_partial": bool(agg.get("cost_partial")),
            "cost_unknown": list(agg.get("cost_unknown") or []),
            "ctx_max": max([r["ctx"] for r in active_today], default=0),
            "models": agg.get("by_model", []),
        }
        project = {}
        if _wb_usage is not None and base.get("cwd"):
            try:
                project = _wb_usage.aggregate_cwd(base["cwd"])
            except Exception:   # noqa: BLE001
                project = {}
        return {
            "host": HOST_WORKBUDDY,
            "caps": host_caps(HOST_WORKBUDDY),
            "local_error": local_error,
            "session": base,
            "last_turn": base["last_turn"],
            "last": base["last"],
            "today": today,
            "project": project,
            "remote_today": {}, "remote_error": None, "remote_errors": {},
            "remote_targets": [], "not_local": not_local,
            "provider_fallback": "", "scnet_estimate": None,
            "db_path": str(workbuddy_db_path(cfg)),
            "fx": (_pricing.fx_view() if _pricing is not None else None),
            # v642.2：与 zcode 帧同构（cross-host I02 帧同构契约）——价表修订戳两帧都带
            "pricingRev": ((_pricing.PRICING_META.get("synced_at") or "") + ":" +
                           str(int((_pricing.fx_view() or {}).get("at") or 0))) if _pricing is not None else None,
            "remote_enabled": False, "known_sids": known_sids,
            "context_window": base["context_window"], "context_auto": base["context_auto"],
            "code": base["code"], "ctx_exc": 0, "tools": base["tools"],
            "recent": rec,
        }
    finally:
        if con is not None and owns:
            con.close()


def _wb_hit_pct(cache_read, total_in):
    return round(cache_read / total_in * 100) if total_in else 0


_WB_PRICING_READY = False


def _wb_ready_pricing():
    """渲染入口调用一次：定位 pricing-cache.json。报表可能不经过 snapshot()，
    不在这里补一次就会丢掉缓存里的汇率与运行时更新的牌价（只用到内置表）。"""
    global _WB_PRICING_READY
    if _WB_PRICING_READY or _pricing is None:
        return
    try:
        _pricing.configure(load_config())
    except Exception:   # noqa: BLE001 — 配置失败只影响币种/新价，不拖垮报表
        pass
    _WB_PRICING_READY = True


def _wb_money(usd):
    """USD 金额 → 显示串：有汇率走 ¥（与渲染端 fmtMoney 同口径），否则 $。
    缺失/不可得返回「—」，绝不写 0 冒充。"""
    if not isinstance(usd, (int, float)):
        return "—"
    fx = _pricing.fx_view() if _pricing is not None else None
    rate = float((fx or {}).get("rate") or 0)
    if rate > 0:
        v = usd * rate
        return "<¥0.01" if 0 < v < 0.01 else f"¥{v:.2f}"
    return "<$0.01" if 0 < usd < 0.01 else f"${usd:.2f}"


def _wb_cost_note(unknown, en=False):
    """未定价模型的说明后缀（表明「部分预估」的范围）；空列表返回空串。"""
    names = [n for n in (unknown or []) if n]
    if not names:
        return ""
    joined = (", " if en else "、").join(names)
    return f" (excl. unpriced {joined})" if en else f"（不含未收录模型 {joined}）"


def wb_render_current(con):
    rows = _wb_rows(con)
    if not rows:
        return L("■ WorkBuddy：本地还没有会话记录（先在 WorkBuddy 里跑一轮对话）。",
                 "■ WorkBuddy: no local session usage yet (run one turn in WorkBuddy first).")
    r = rows[0]
    lt = r.get("last_turn") or {}
    lines = [L(f"■ WorkBuddy 当前会话 · {r['title'] or '(无标题)'}",
               f"■ WorkBuddy current session · {r['title'] or '(untitled)'}"),
             L(f"  模型 {r['model'] or '?'}  状态 {r['status'] or '?'}  "
               f"轮 {r['turns']} / 请求 {r['requests']} / 工具 {r['tool_calls']}",
               f"  model {r['model'] or '?'}  status {r['status'] or '?'}  "
               f"turns {r['turns']} / requests {r['requests']} / tools {r['tool_calls']}"),
             L(f"  上下文 {fmt(r['ctx'])} / {fmt(r['context_window'])} ({_wb_pct(r):.1f}%)  "
               f"credit {r['credits']:.2f}",
               f"  context {fmt(r['ctx'])} / {fmt(r['context_window'])} ({_wb_pct(r):.1f}%)  "
               f"credits {r['credits']:.2f}")]
    if r["total"]:
        lines.append(L(f"  token 入 {fmt(r['input'])}（缓存命中 {_wb_hit_pct(r['cache_read'], r['input'])}%）"
                       f" 出 {fmt(r['output'])}（思考 {fmt(r['reasoning'])}） 合计 {fmt(r['total'])}",
                       f"  tokens in {fmt(r['input'])} (cache {_wb_hit_pct(r['cache_read'], r['input'])}%)"
                       f" out {fmt(r['output'])} (thinking {fmt(r['reasoning'])}) total {fmt(r['total'])}"))
        lines.append(L(f"  速度 会话均 {r['avg_tps']} t/s · 最近一段 {lt.get('tps', 0)} t/s（按模型响应窗口近似）",
                       f"  rate avg {r['avg_tps']} t/s · latest {lt.get('tps', 0)} t/s (model response window)"))
        lines.append(L(f"  本轮 {fmt(lt.get('total', 0))} / {lt.get('requests', 0)} 次"
                       f" · 会话累计 {r['turns']} 轮",
                       f"  latest turn {fmt(lt.get('total', 0))} / {lt.get('requests', 0)} req"
                       f" · session {r['turns']} turns"))
    else:
        lines.append(L("  （没有会话正文记录：只能显示上下文与 credit）",
                       "  (no transcript records: only context and credits available)"))
    if r.get("cost_usd") is not None:
        lines.append(L(f"  预估费用 会话 {_wb_money(r['cost_usd'])}"
                       f" · 本轮 {_wb_money(lt.get('cost_usd'))}"
                       f"{_wb_cost_note(r.get('cost_unknown') if r.get('cost_partial') else [])}"
                       f"（按价表牌价，非账单）",
                       f"  est. cost session {_wb_money(r['cost_usd'])}"
                       f" · latest turn {_wb_money(lt.get('cost_usd'))}"
                       f"{_wb_cost_note(r.get('cost_unknown') if r.get('cost_partial') else [], en=True)}"
                       f" (price table, not a bill)"))
    else:
        lines.append(L("  预估费用 不可得（价表未收录该模型；不按兜底均价冒充）",
                       "  est. cost unavailable (model not in price table; no fallback rates)"))
    if r["cwd"]:
        lines.append(L(f"  目录 {r['cwd']}", f"  cwd {r['cwd']}"))
    lines.append(L("  注：token 来自会话正文的逐次调用记录；速度为模型响应窗口近似值。",
                   "  Note: tokens come from per-call records in the transcript; "
                   "rate is approximated from response windows."))
    return "\n".join(lines)


def wb_render_today(con):
    rows = _wb_rows(con)
    start_ms = _epoch_ms(_day_start())
    active = [r for r in rows if r["last_at"] >= start_ms]
    agg = {}
    if _wb_usage is not None:
        try:
            agg = _wb_usage.aggregate_since(start_ms)
        except Exception:   # noqa: BLE001
            agg = {}
    peak = max([_wb_pct(r) for r in active], default=0.0)
    head = L(f"■ 今日 ({datetime.now():%Y-%m-%d %a})  [WorkBuddy]",
             f"■ Today ({datetime.now():%Y-%m-%d %a})  [WorkBuddy]")
    lines = [head,
             L(f"  {agg.get('sessions', 0)} 个会话 · {agg.get('requests', 0)} 次请求 · "
               f"{fmt(agg.get('total', 0))} tokens",
               f"  {agg.get('sessions', 0)} sessions · {agg.get('requests', 0)} requests · "
               f"{fmt(agg.get('total', 0))} tokens"),
             L(f"  入 {fmt(agg.get('input', 0))}（缓存 {fmt(agg.get('cache_read', 0))}）"
               f" 出 {fmt(agg.get('output', 0))}（思考 {fmt(agg.get('reasoning', 0))}）"
               f" credit {agg.get('credits', 0):.2f}",
               f"  in {fmt(agg.get('input', 0))} (cache {fmt(agg.get('cache_read', 0))})"
               f" out {fmt(agg.get('output', 0))} (thinking {fmt(agg.get('reasoning', 0))})"
               f" credits {agg.get('credits', 0):.2f}"),
             L(f"  工具 {agg.get('tool_calls', 0)} 次（错误 {agg.get('tool_errors', 0)}）"
               f" · 峰值上下文 {peak:.1f}%",
               f"  tools {agg.get('tool_calls', 0)} (errors {agg.get('tool_errors', 0)})"
               f" · peak context {peak:.1f}%")]
    if agg.get("cost_usd") is not None:
        lines.append(L(f"  预估费用 {_wb_money(agg.get('cost_usd'))}"
                       f"{_wb_cost_note(agg.get('cost_unknown') if agg.get('cost_partial') else [])}"
                       f"（按请求时间归属，非账单）",
                       f"  est. cost {_wb_money(agg.get('cost_usd'))}"
                       f"{_wb_cost_note(agg.get('cost_unknown') if agg.get('cost_partial') else [], en=True)}"
                       f" (by request time, not a bill)"))
    else:
        lines.append(L("  预估费用 不可得（价表未收录今日所用模型）",
                       "  est. cost unavailable (today's models not in price table)"))
    for m in (agg.get("by_model") or [])[:5]:
        cost_txt = _wb_money(m.get("cost_usd")) if m.get("priced") else "—"
        lines.append(L(f"  {m['model']:<24} {m['requests']:>5} 次  {fmt(m['total']):>8}  "
                       f"credit {m['credits']:.2f}  费用 {cost_txt}",
                       f"  {m['model']:<24} {m['requests']:>5} req  {fmt(m['total']):>8}  "
                       f"credit {m['credits']:.2f}  cost {cost_txt}"))
    return "\n".join(lines)


def wb_render_days(con, days):
    _wb_ready_pricing()
    days = max(1, int(days))
    since = int(time.time() * 1000) - days * 86400000
    buckets = {}
    if _wb_usage is not None:
        for path in _wb_usage.transcript_paths():
            try:
                if path.stat().st_mtime * 1000 < since:
                    continue   # 窗口外的文件不解析（窗口内有请求的文件必然在窗口内写过）
            except OSError:
                continue
            parsed = _wb_usage.parse_transcript(path)
            for r in parsed.get("requests") or []:
                if not r["ts"]:
                    continue
                key = _ts(r["ts"]).date()
                b = buckets.setdefault(key, {"requests": 0, "total": 0, "credits": 0.0, "reqs": []})
                b["requests"] += 1
                b["total"] += r["prompt"] + r["output"]
                b["credits"] += r["credit"]
                b["reqs"].append(r)
    lines = [L(f"■ 近 {days} 天每日（按请求时间归属）",
               f"■ Last {days} days (by request time)")]
    today = _day_start().date()
    for i in range(days - 1, -1, -1):
        d = today - timedelta(days=i)
        b = buckets.get(d, {"requests": 0, "total": 0, "credits": 0.0, "reqs": []})
        bar = "█" * max(0, min(30, int((b["total"] or 0) / 2_000_000)))
        day_cost, _, _ = _wb_usage.cost_of_requests(b["reqs"]) if (_wb_usage and b["reqs"]) else (None, [], [])
        cost_txt = f"  {_wb_money(day_cost):>8}" if day_cost is not None else "        —"
        lines.append(L(f"  {d:%Y-%m-%d}  {b['requests']:>4} 次  {fmt(b['total']):>8}  "
                       f"credit {b['credits']:>7.2f}{cost_txt}  {bar}",
                       f"  {d:%Y-%m-%d}  {b['requests']:>4} req  {fmt(b['total']):>8}  "
                       f"credit {b['credits']:>7.2f}{cost_txt}  {bar}"))
    return "\n".join(lines)


def wb_render_sessions(con, limit=10):
    limit = max(1, int(limit))
    rows = _wb_rows(con)[:limit]
    lines = [L(f"■ 最近 {limit} 个 WorkBuddy 会话（tokens / 请求 / 上下文）",
               f"■ Last {limit} WorkBuddy sessions (tokens / requests / context)")]
    if not rows:
        lines.append(L("  （本地还没有会话记录）", "  (no local sessions yet)"))
    for r in rows:
        cost_txt = f"  {_wb_money(r.get('cost_usd')):>8}" if r.get("cost_usd") is not None else "        —"
        lines.append(L(f"  {_wb_stamp(r['last_at'], '%m-%d %H:%M')}  {fmt(r['total']):>8}  "
                       f"{r['requests']:>4} 次{cost_txt}  {_wb_pct(r):>5.1f}%  {(r['model'] or '?'):<20} "
                       f"{r['title'] or '(无标题)'}  [{r['sid'][:8]}]",
                       f"  {_wb_stamp(r['last_at'], '%m-%d %H:%M')}  {fmt(r['total']):>8}  "
                       f"{r['requests']:>4} req{cost_txt}  {_wb_pct(r):>5.1f}%  {(r['model'] or '?'):<20} "
                       f"{r['title'] or '(untitled)'}  [{r['sid'][:8]}]"))
    return "\n".join(lines)


def wb_render_models(con, days=7):
    days = max(1, int(days))
    since = int(time.time() * 1000) - days * 86400000
    agg = {}
    if _wb_usage is not None:
        try:
            agg = _wb_usage.aggregate_since(since)
        except Exception:   # noqa: BLE001
            agg = {}
    lines = [L(f"■ 近 {days} 天按模型", f"■ Last {days} days by model")]
    models = agg.get("by_model") or []
    if not models:
        lines.append(L("  （该时间窗内没有请求）", "  (no requests in this window)"))
    for m in models:
        cost_txt = _wb_money(m.get("cost_usd")) if m.get("priced") else "不可得"
        lines.append(L(f"  {m['model']:<24} {m['requests']:>5} 次  {fmt(m['total']):>9}  "
                       f"credit {m['credits']:.2f}  费用 {cost_txt}",
                       f"  {m['model']:<24} {m['requests']:>5} req  {fmt(m['total']):>9}  "
                       f"credit {m['credits']:.2f}  cost {cost_txt}"))
    return "\n".join(lines)


def wb_render_workspace(con, pattern, top=15):
    pattern = (pattern or "").strip()
    rows = _wb_rows(con)
    dirs = sorted({r["cwd"] for r in rows if r["cwd"] and pattern.lower() in r["cwd"].lower()})
    if not dirs:
        lines = [L(f"未找到目录含 {pattern!r} 的工作区。现有工作区（按会话数前 10）：",
                   f"No workspace with directory matching {pattern!r}. Existing workspaces (top 10):")]
        counts = {}
        for r in rows:
            if r["cwd"]:
                counts[r["cwd"]] = counts.get(r["cwd"], 0) + 1
        for d, n in sorted(counts.items(), key=lambda kv: -kv[1])[:10]:
            lines.append(f"  {n:>3}  {d}")
        return "\n".join(lines)
    target = dirs[0]
    agg = {}
    if _wb_usage is not None:
        try:
            agg = _wb_usage.aggregate_cwd(target)
        except Exception:   # noqa: BLE001
            agg = {}
    hit = [r for r in rows if r["cwd"] == target]
    cost_txt = _wb_money(agg.get("cost_usd"))
    lines = [L(f"■ 工作区 {target}  [WorkBuddy]", f"■ Workspace {target}  [WorkBuddy]"),
             L(f"  {agg.get('sessions', len(hit))} 个会话 · {agg.get('requests', 0)} 次请求 · "
               f"{fmt(agg.get('total', 0))} tokens · credit {agg.get('credits', 0):.2f}"
               f" · 预估费用 {cost_txt}",
               f"  {agg.get('sessions', len(hit))} sessions · {agg.get('requests', 0)} requests · "
               f"{fmt(agg.get('total', 0))} tokens · {agg.get('credits', 0):.2f} credits"
               f" · est. cost {cost_txt}")]
    for r in hit[:max(1, int(top))]:
        row_cost = f"  {_wb_money(r.get('cost_usd')):>8}" if r.get("cost_usd") is not None else "        —"
        lines.append(L(f"  {_wb_stamp(r['last_at'], '%m-%d %H:%M')}  {fmt(r['total']):>8}  "
                       f"{r['requests']:>4} 次{row_cost}  {_wb_pct(r):>5.1f}%  {r['title'] or '(无标题)'}",
                       f"  {_wb_stamp(r['last_at'], '%m-%d %H:%M')}  {fmt(r['total']):>8}  "
                       f"{r['requests']:>4} req{row_cost}  {_wb_pct(r):>5.1f}%  {r['title'] or '(untitled)'}"))
    return "\n".join(lines)


def wb_render_session_detail(con, prefix):
    prefix = (prefix or "").strip()
    if not prefix:
        return L("session 需要一个非空 id 前缀（session:<前缀>）",
                 "session requires a non-empty id prefix (session:<prefix>)")
    hits = [r for r in _wb_rows(con) if r["sid"].startswith(prefix)]
    if not hits:
        return L(f"WorkBuddy 本地库中没有 id 以 {prefix!r} 开头的会话。",
                 f"No WorkBuddy session id starts with {prefix!r}.")
    if len(hits) > 1:
        lines = [L(f"{prefix!r} 命中 {len(hits)} 个会话，请给出更长的前缀：",
                   f"{prefix!r} matches {len(hits)} sessions, use a longer prefix:")]
        for r in hits:
            lines.append(f"  {r['sid']}  {_wb_stamp(r['last_at'])}  {r['title'] or ''}")
        return "\n".join(lines)
    r = hits[0]
    lt = r.get("last_turn") or {}
    tools = r.get("tools") or {}
    lines = [L(f"■ WorkBuddy 会话 {r['sid']}", f"■ WorkBuddy session {r['sid']}"),
             L(f"  标题 {r['title'] or '(无标题)'}", f"  title {r['title'] or '(untitled)'}"),
             L(f"  模型 {r['model'] or '?'}  状态 {r['status'] or '?'}",
               f"  model {r['model'] or '?'}  status {r['status'] or '?'}")]
    if r["cwd"]:
        lines.append(L(f"  目录 {r['cwd']}", f"  cwd {r['cwd']}"))
    lines += [
        L(f"  时间 {_wb_stamp(r['started'])} → {_wb_stamp(r['last_at'])}",
          f"  time {_wb_stamp(r['started'])} → {_wb_stamp(r['last_at'])}"),
        L(f"  上下文 {fmt(r['ctx'])} / {fmt(r['context_window'])} ({_wb_pct(r):.1f}%)",
          f"  context {fmt(r['ctx'])} / {fmt(r['context_window'])} ({_wb_pct(r):.1f}%)"),
        L(f"  轮 {r['turns']} · 请求 {r['requests']} · 工具 {r['tool_calls']}（错误 {r.get('tools', {}).get('errors', 0)}）",
          f"  turns {r['turns']} · requests {r['requests']} · tools {r['tool_calls']}"),
        L(f"  token 入 {fmt(r['input'])}（缓存 {fmt(r['cache_read'])}）出 {fmt(r['output'])}"
          f"（思考 {fmt(r['reasoning'])}）合计 {fmt(r['total'])}",
          f"  tokens in {fmt(r['input'])} (cache {fmt(r['cache_read'])}) out {fmt(r['output'])}"
          f" (thinking {fmt(r['reasoning'])}) total {fmt(r['total'])}"),
        L(f"  速度 会话均 {r['avg_tps']} t/s · 最近一段 {lt.get('tps', 0)} t/s"
          f" · credit {r['credits']:.2f}",
          f"  rate avg {r['avg_tps']} t/s · latest {lt.get('tps', 0)} t/s"
          f" · credits {r['credits']:.2f}"),
        (L(f"  预估费用 会话 {_wb_money(r.get('cost_usd'))}"
           f" · 本轮 {_wb_money(lt.get('cost_usd'))}"
           f"{_wb_cost_note(r.get('cost_unknown') if r.get('cost_partial') else [])}",
           f"  est. cost session {_wb_money(r.get('cost_usd'))}"
           f" · latest turn {_wb_money(lt.get('cost_usd'))}"
           f"{_wb_cost_note(r.get('cost_unknown') if r.get('cost_partial') else [], en=True)}")
         if r.get("cost_usd") is not None else
         L("  预估费用 不可得（价表未收录该模型）",
           "  est. cost unavailable (model not in price table)")),
    ]
    if tools.get("list"):
        top = "　".join(f"{t['name']} {t['count']}" for t in tools["list"][:6])
        lines.append(L(f"  工具明细 {top}", f"  tools {top}"))
    lines.append(L("  注：费用按价表牌价估算，非账单；速度为模型响应窗口近似值。",
                   "  Note: cost is estimated from list prices, not a bill; rate is approximated from response windows."))
    return "\n".join(lines)


def describe_host(cfg=None):
    """`zusage.py host`：当前宿主、判定来源、两侧库位置与可用指标（接入自检入口）。"""
    cfg = cfg if cfg is not None else load_config()
    host = resolve_host(cfg=cfg)
    source = host_source(cfg=cfg)
    src_label = {"cli": "--host", "env": "ZUSAGE_HOST", "config": "config.host",
                 "agent": L("跟随客户端构建", "follows client build"),
                 "auto": "config.host=auto", "default": L("默认值", "default")}[source]
    caps = host_caps(host)
    lines = [L(f"■ 宿主 {host_label(host)}（{host}；判定来源：{src_label}）",
               f"■ Host {host_label(host)} ({host}; source: {src_label})")]
    for name in HOSTS:
        path = host_db_path(name, cfg)
        mark = L("← 当前", "← active") if name == host else ""
        if not path.exists():
            lines.append(f"  {name:<10} {path}  {L('不存在', 'missing')}  {mark}")
            continue
        detail = ""
        try:
            con = _open_ro(path, "select 1 from session_usage limit 1" if name == HOST_WORKBUDDY
                           else "select 1 from model_usage limit 1")
            try:
                table = "session_usage" if name == HOST_WORKBUDDY else "model_usage"
                n = con.execute(f"select count(*) from {table}").fetchone()[0]
                detail = L(f"{n} 条用量记录", f"{n} usage rows")
            finally:
                con.close()
        except sqlite3.Error as exc:
            detail = L(f"打不开：{exc}", f"unreadable: {exc}")
        lines.append(f"  {name:<10} {path}  {detail}  {mark}")
    usable = [k for k, v in caps.items() if v]
    missing = [k for k, v in caps.items() if not v]
    lines.append(L(f"  可用指标 {', '.join(usable)}；不可用 {', '.join(missing) or '-'}",
                   f"  metrics available {', '.join(usable)}; unavailable {', '.join(missing) or '-'}"))
    return "\n".join(lines)


# ---------- CLI ----------

_SERVE_IDLE_S = 60.0   # serve 复用连接的空闲重建阈值（测试把它调成负数即可覆盖回收分支）
_SERVE_BUSY_RETRIES = 1   # serve 查询期撞忙锁的原样重试次数（见 serve() 内说明）


def _perf_serve_rss_windows():
    """Windows 没有 /proc 也没有 resource 模块：用 psapi 的 GetProcessMemoryInfo 取当前工作集
    （标准库 ctypes，结构体按 PROCESS_MEMORY_COUNTERS 的文档布局写死）。任何一步不成返回 None。"""
    try:
        import ctypes
        from ctypes import wintypes

        class _Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.GetCurrentProcess.argtypes = []
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(_Counters), wintypes.DWORD]
        counters = _Counters()
        counters.cb = ctypes.sizeof(_Counters)
        if not psapi.GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return None
        return int(counters.WorkingSetSize)
    except Exception:
        return None


def _perf_serve_rss_bytes():
    """常驻进程自己的内存（字节），给主进程做「超过 150MB 就换新」的依据。主进程侧读不到子进程内存
    （Node 的 ChildProcess 没有这个接口），所以由进程自报。
    Linux 读 /proc、Windows 走 psapi，都是当前常驻内存；macOS 没有 /proc，取 ru_maxrss——那是峰值，
    单调不降：一次尖峰会让它此后一直偏高（比瞬时值保守，代价是尖峰过了 150MB 之后每条都会换新）。
    macOS 的 ru_maxrss 单位是字节，Linux 是 KB。拿不到返回 None（Windows 上 ctypes 不可用等）。"""
    if sys.platform == "win32":
        return _perf_serve_rss_windows()
    try:
        with open("/proc/self/statm") as f:
            return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, IndexError):
        pass
    try:
        import resource
        v = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss or 0)
    except Exception:
        return None
    return v if sys.platform == "darwin" else v * 1024


def _perf_serve_request(line):
    """serve 行里的性能查询请求：{"perf_query": {"op": "overview", "body": {...}}}。
    不是这个形状（快照请求、坏 JSON）一律返回 None，交回既有的快照路径。"""
    try:
        body = json.loads(line)
    except ValueError:
        return None
    if not isinstance(body, dict) or "perf_query" not in body:
        return None
    pq = body.get("perf_query")
    if not isinstance(pq, dict):
        return {"op": None, "body": None}
    return {"op": pq.get("op"), "body": pq.get("body")}


def _perf_serve_handle(req):
    """在常驻进程里跑一次 perf 查询，回包与一次性 `perf <op> <json>` 逐字节一致：
    直接复用 _perf_cli（解析、错误信封、忙锁重试全在它里面），只把它的 stdout 接到字符串。
    任何异常都转成错误信封——单次查询失败不杀常驻进程。
    返回 (回包, 退出码)：退出码就是一次性命令此时的退出码（成功 0、失败信封 2），主进程据此
    把失败按 bad_output 收，与一次性进程同一口径。"""
    import io
    from contextlib import redirect_stdout
    buf = io.StringIO()
    try:
        op, body = req.get("op"), req.get("body")
        if not isinstance(op, str) or not isinstance(body, dict):
            with redirect_stdout(buf):
                rc = _perf_fail("INVALID_REQUEST", "perf_query requires string op and object body", None)
        else:
            with redirect_stdout(buf):
                rc = _perf_cli([op, json.dumps(body, ensure_ascii=False)])
    except SystemExit:   # _perf_fail 之外仍有裸退出的防御：把已写出的内容照常回掉
        rc = 2
    except BaseException as e:   # noqa: BLE001 - 常驻进程边界：不让单次查询把服务带走
        buf = io.StringIO()
        print(json.dumps({"v": 1, "ok": False, "op": None,
                          "error": {"code": "INTERNAL", "message": str(e)[:200]}},
                         separators=(",", ":"), ensure_ascii=False), file=buf)
        rc = 2   # 一次性命令遇到未捕获异常是带着栈退出的：这里同样是「没成」
    return buf.getvalue().strip(), (2 if rc else 0)


def serve():
    """常驻查询服务（v8 泵配套）：省每次 ~60-100ms 的解释器启动+模块加载费。
    stdin 每行一个请求（空行 = 无强制会话），stdout 每行一个 JSON 快照。
    stdin EOF = 泵已退出（管道断开），随即 exit——孤儿进程自清理。
    本地库连接跨请求复用（fork perf/only 同源收编，326MB 库实测单查询 22.6→5.4ms）：
    全部 SELECT 走 autocommit 且游标迭代到穷尽，空闲连接不持读锁、不碍 WAL checkpoint；
    连接在空闲超 60s 后的下一次请求前、库文件被替换（st_dev/st_ino 变化）时、
    探活失败或查询异常后重建。json 一次性路径仍每请求开-关。"""
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        # 入站同样钉 UTF-8：主桥按 JSON.stringify 写请求行，spawn 时不注入 PYTHONIOENCODING /
        # PYTHONUTF8（WorkBuddy 的 wb-overlay.cjs 注入了），区域代码页下含非 ASCII 的
        # workspaceIdentity 会被解成乱码——远端分栏查不到已配置的目标，恒 remote_missing。
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        # stderr 同钉（与 token_rate / patch_install / overlay_install / MCP 同款）：区域代码页下
        # stderr 的中文诊断是 GBK 字节，主桥按 UTF-8 收 stderr 只落乱码日志。
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    # v202 价表/汇率 12h 定时同步（daemon 线程随本进程退出终止）；一次性 json 路径不启动。
    # 同步失败静默保留旧值，不拖垮快照链。
    if _pricing is not None:
        try:
            _pricing.start_refresh(load_config())
        except Exception:
            pass
    con = None
    stamp = None
    last_used = 0.0
    # 性能查询专用实例的换代自查：进程驻内存的是启动那一刻的代码；源码文件被热更新后，下一条性能
    # 查询不照旧答复，回一行 {"zusage_stale":1} 即退出，由主进程（域文件里不能读文件系统）换新进程重发。
    def _src_stamp():
        try:
            st = os.stat(__file__)
            return (st.st_mtime, st.st_size, st.st_ino)
        except (OSError, NameError, TypeError):
            return None
    _src_stamp0 = _src_stamp()

    def _drop():
        nonlocal con
        if con is not None:
            try:
                con.close()
            except sqlite3.Error:
                pass
            con = None

    while True:
        line = sys.stdin.readline()
        if not line:
            _drop()
            return
        perf_req = _perf_serve_request(line)
        if perf_req is not None:
            _src_now = _src_stamp()
            if _src_stamp0 is not None and _src_now != _src_stamp0:   # 修改时间、大小、文件号任一变了（读不到也算变了）
                sys.stdout.write('{"zusage_stale":1}\n')
                sys.stdout.flush()
                _drop()
                return
            # 性能查询（HUD 专用常驻实例走这里；快照泵不会发这种行）：不碰上面复用的快照连接。
            # 它会一次扫上万行——用完立即回收并自报内存，常驻进程不带着陈旧对象（超过 150MB 由主进程侧换新）。
            out, rc = _perf_serve_handle(perf_req)
            gc.collect()   # 用完立即回收：常驻进程不带着这条查询的陈旧对象
            rss = _perf_serve_rss_bytes()   # 回收之后再量（macOS 上量到的是峰值，见函数说明）
            if rss:
                sys.stdout.write('{"zusage_rss":%d}\n' % rss)   # 状态行在前、回包在后：主进程据此在下一条查询前决定换不换新
            if rc:
                sys.stdout.write('{"zusage_rc":%d}\n' % rc)   # 这条查询失败了：一次性命令此刻以这个码退出
            sys.stdout.write(out + "\n")
            sys.stdout.flush()
            continue
        now = time.monotonic()
        fresh = False
        try:
            st = os.stat(host_db_path())
            stamp_now = (st.st_dev, st.st_ino)
            fresh = stamp_now == stamp
        except OSError:
            stamp_now = None
        if con is not None and (not fresh or now - last_used > _SERVE_IDLE_S):
            _drop()   # 长空闲后的旧连接/被替换的库文件：宁可重开一次也不带病复用
        if con is not None:
            try:
                con.execute("select 1")
            except sqlite3.Error:
                _drop()   # 上一轮查询期出错被 snapshot 就地 close：探活即重建
        if con is None:
            try:
                con = connect()
                if stamp_now is not None:
                    stamp = stamp_now
            except (sqlite3.Error, RuntimeError):
                # RuntimeError：S02 起注册表缺内置条目（生产不可达、测试变异可达）
                # 的 fail-closed——常驻泵必须降级重建而非裸栈杀进程（S02 R3 前瞻加固，
                # S04 收口；specs/raxbox-foundation.md §3.3）。
                con = None
        # 查询期忙锁（"database is locked"：宿主提交 / 检查点的瞬时占用）先原样重试一次，不让一次
        # 瞬时占用变成状态条上的「用量查询失败」徽标；重试前重连（出错的那条连接已弃用）。仍忙或
        # 非忙锁错误按既有口径回 error——忙锁回可读文案，不出 SQLite 原话。
        for busy_try in range(_SERVE_BUSY_RETRIES + 1):
            try:
                force_sid, routes = _parse_query(line.strip())
                # 手机中继请求体显式 lean:true：跳过两个桌面增强字段（手机 projection 不消费），
                # 其余 CLI/MCP/桌面调用不带该键，行为不变。
                lean = _query_lean(line)
                # 主进程 rev 缓存：请求集合未变的后续帧带
                # since，rev 未变的三个桌面块只回 field_rev，省 ~105KB 的序列化/管道/解析；
                # 不带 since 的请求（CLI/MCP/旧主进程）与旧实现逐字节一致。
                since = _query_since(line)
                # issue #1049：主进程已持有的各会话重块修订号（协议开关随键存在性）
                heavy = _query_heavy(line)
                # v384：紧凑分隔符（默认 ", " 每帧 ~2.5 万个多余空格；纯字节布局变化，
                # JSON 语义不变，speed_days 满帧实测 105→81KiB）
                out = json.dumps(snapshot(force_sid, routes, serve_con=con,
                                          include_speed_history=not lean,
                                          include_all_projects=not lean,
                                          include_speed_days=not lean,
                                          include_worktree=not lean,
                                          include_compactions=not lean,
                                          include_peak=not lean, since=since,
                                          include_quota_interrupted=not lean,
                                          heavy=heavy), separators=(",", ":"))
            except Exception as e:
                _drop()   # 异常路径下连接状态未知：弃用，下轮重建
                if busy_try < _SERVE_BUSY_RETRIES and _is_busy_error(e):
                    time.sleep(_BUSY_RETRY_BASE_S)
                    try:
                        con = connect()
                    except (sqlite3.Error, RuntimeError):
                        con = None   # 重连也失败：下一轮以 serve_con=None 走一次性路径
                    continue
                out = json.dumps({"error": busy_notice() if _is_busy_error(e) else str(e)[:200]})   # 单次查询失败不杀常驻进程
            break
        last_used = time.monotonic()
        sys.stdout.write(out + "\n")
        sys.stdout.flush()


def _cli_count(argv, default):
    """CLI 正整数参数（days/sessions/models/watch 的 N/秒）：非数字或 <1 给可读提示
    退出，不再 ValueError traceback 或 watch 0 忙循环。缺省走 default。"""
    if len(argv) <= 1:
        return default
    try:
        v = int(argv[1])
    except ValueError:
        print(L(f"无效参数：{argv[1]!r} 应为正整数", f"invalid argument: {argv[1]!r} expects a positive integer"))
        raise SystemExit(2)
    if v < 1:
        print(L(f"无效参数：{argv[1]!r} 应为正整数", f"invalid argument: {argv[1]!r} expects a positive integer"))
        raise SystemExit(2)
    return v


def _extract_host_flag(argv):
    """摘出全局开关 --host X / --host=X（可出现在任意位置，不占子命令位）。
    返回 (剩余参数, 宿主值或 None)；非法值与缺值都抛 ValueError。"""
    rest, host, i = [], None, 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--host":
            if i + 1 >= len(argv):
                raise ValueError("--host needs a value (zcode|workbuddy)")
            host = argv[i + 1]
            i += 2
            continue
        if arg.startswith("--host="):
            host = arg.split("=", 1)[1]
            i += 1
            continue
        rest.append(arg)
        i += 1
    return rest, host




def export_cli(argv):
    """用户显式发起的本地导出 MVP（WP10）：把选定时间范围（滚动本地自然日）内的
    model_usage 请求行导出为 CSV/JSON。口径全部复用既有事实源：
    - 行集合 = model_usage 原始行（含 status/request_source，消费端可自行过滤）；
    - total = computed_total_tokens；生成窗口 = _row_gen_ms（与状态条/速率行同一实现）；
    - est_cost_usd = token_pricing 既有四价口径（input 含 cache_read、output 含思考；
      价表缺失/未命中该行为空，不冒充 0）。
    边界：不导出任何会话正文/提示词/路径；--out 必须显式给出且不得覆盖已有文件；
    同目录临时文件 + os.replace 原子落盘，失败清理；--max-rows 封顶防巨量导出。
    stdout 只有一行摘要；错误走 stderr + 退出码 2。"""
    args = list(argv)
    days, session, fmt, out, max_rows = 30, "", "csv", "", 200000
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--days":
            i += 1
            if i >= len(args):
                return _export_fail("--days 需要一个数字参数")
            try:
                days = int(args[i])
            except ValueError:
                return _export_fail("--days 需要数字，收到 %r" % args[i])
            if days < 1 or days > 3650:
                return _export_fail("--days 取值 1..3650")
        elif a == "--session":
            i += 1
            if i >= len(args):
                return _export_fail("--session 需要一个会话 ID")
            session = str(args[i] or "").strip()
        elif a == "--format":
            i += 1
            if i >= len(args) or args[i] not in ("csv", "json"):
                return _export_fail("--format 只支持 csv | json")
            fmt = args[i]
        elif a == "--out":
            i += 1
            if i >= len(args) or not str(args[i]).strip():
                return _export_fail("--out 需要一个输出文件路径")
            out = str(args[i]).strip()
        elif a == "--max-rows":
            i += 1
            try:
                max_rows = int(args[i])
            except (IndexError, ValueError):
                return _export_fail("--max-rows 需要数字")
            if max_rows < 1:
                return _export_fail("--max-rows 至少 1")
        else:
            return _export_fail("未知参数 %r（支持 --days/--session/--format/--out/--max-rows）" % a)
        i += 1
    if not out:
        return _export_fail("必须显式给出 --out <路径>（不会隐式写任何位置）")
    target = Path(out).expanduser()
    if target.exists():
        return _export_fail("目标已存在，不覆盖：%s" % target.name)
    parent = target.parent if str(target.parent) else Path(".")
    if not parent.is_dir():
        return _export_fail("输出目录不存在：%s" % parent.name)

    # 与 days/today 同一「本地自然日、闭区间」口径：start=今天-(N-1) 天 00:00，end=明天 00:00（排他）——
    # end 取今天 00:00 会把今天全天的请求排除（首版边界 bug，测试以「今天」行钉住）。
    end_ms = _epoch_ms(_day_start() + timedelta(days=1))
    start_ms = _epoch_ms(_day_start() - timedelta(days=days - 1))
    con = connect()
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(model_usage)").fetchall()}
        if not cols:
            return _export_fail("用量库不可读（model_usage 表缺失）")
        conds, params = ["started_at >= ?", "started_at < ?"], [start_ms, end_ms]
        if session:
            conds.append("session_id = ?")
            params.append(session)
        where = " AND ".join(conds)
        order_col = "started_at" if "started_at" in cols else "rowid"
        rows = con.execute(
            "SELECT * FROM model_usage WHERE %s ORDER BY %s ASC, rowid ASC" % (where, order_col),
            params).fetchall()
    finally:
        con.close()
    if len(rows) > max_rows:
        return _export_fail("命中 %d 行超过 --max-rows %d；请缩小 --days 或调大上限" % (len(rows), max_rows))

    has = lambda c: c in cols
    rate_cache = {}

    def cost_of(r):
        if _pricing is None or not has("status") or r["status"] != "completed":
            return None
        key = (r["model_id"] or "", r["provider_id"] or "")
        rates = rate_cache.get(key)
        if rates is None:
            try:
                rate_cache[key] = rates = _pricing.lookup_full(key[0], key[1])[0]
            except Exception:
                rate_cache[key] = rates = False
        if not rates:
            return None
        try:
            return _pricing.compute_group_cost(
                key[0], key[1], r["input_tokens"] or 0, r["output_tokens"] or 0,
                r["cache_read_input_tokens"] if has("cache_read_input_tokens") else 0,
                r["cache_creation_input_tokens"] if has("cache_creation_input_tokens") else 0)
        except Exception:
            return None

    out_rows = []
    for r in rows:
        inp = r["input_tokens"] if has("input_tokens") else None
        cr = r["cache_read_input_tokens"] if has("cache_read_input_tokens") else None
        out_rows.append({
            "id": r["id"],
            "date": datetime.fromtimestamp((r["started_at"] or 0) / 1000).strftime("%Y-%m-%d"),
            "started_at_ms": r["started_at"],
            "completed_at_ms": r["completed_at"] if has("completed_at") else None,
            "duration_ms": (r["completed_at"] - r["started_at"])
                if has("completed_at") and r["completed_at"] and r["started_at"] else None,
            "gen_ms": _row_gen_ms(r),
            "session_id": r["session_id"],
            "turn_id": r["turn_id"] if has("turn_id") else None,
            "provider": r["provider_id"] if has("provider_id") else None,
            "model": r["model_id"] if has("model_id") else None,
            "request_source": r["request_source"] if has("request_source") else None,
            "status": r["status"] if has("status") else None,
            "input_tokens": inp,
            "output_tokens": r["output_tokens"] if has("output_tokens") else None,
            "reasoning_tokens": r["reasoning_tokens"] if has("reasoning_tokens") else None,
            "cache_read_tokens": cr,
            "cache_creation_tokens": r["cache_creation_input_tokens"] if has("cache_creation_input_tokens") else None,
            "total_tokens": r["computed_total_tokens"] if has("computed_total_tokens") else None,
            "cache_hit_rate": (round(cr / inp, 4) if inp and cr is not None else None),
            "est_cost_usd": cost_of(r),
        })

    meta = {
        "schema": "zusage-export/1",
        "range": {"days": days, "start_ms": start_ms, "end_ms": end_ms},
        "session": session or None,
        "rowCount": len(out_rows),
        "costNote": "est_cost_usd 为按 models.dev 牌价的估算（input 已含 cache_read、output 已含思考）；"
                    "价表缺失或模型未命中时该字段为 null，不冒充 0",
    }
    import csv as _csv
    tmp_name = None
    try:
        # 有界独占临时文件（issue #360 契约，同 runtime_lock.bounded_mkstemp 语义）：单次
        # O_CREAT|O_EXCL、仅 FileExistsError 换名、至多 16 次。不 import runtime_lock——
        # 本文件要保持单文件直跑能力（远端/WorkBuddy 副本无该模块）；也不裸用
        # tempfile.mkstemp——Windows 受保护目录上 stdlib 会吞 PermissionError 重试挂起。
        fd = -1
        for attempt in range(16):
            candidate = str(parent / (".zusage-export-%d.tmp" % (os.getpid() * 100 + attempt)))
            try:
                fd = os.open(candidate, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
                tmp_name = candidate
                break
            except FileExistsError:
                continue
        if fd < 0 or not tmp_name:
            return _export_fail("临时文件创建失败（重试 16 次仍冲突），未写出任何文件")
        with os.fdopen(fd, "w", encoding="utf-8-sig" if fmt == "csv" else "utf-8", newline="") as fh:
            if fmt == "csv":
                # 公式注入防护（04-D09）：CSV 被 Excel 打开时以 =/+/-/@/TAB/CR 开头的文本
                # 单元格会被当公式执行；统一前缀单引号中性化（数字/None 不受影响）。
                _FORMULA_LEADS = ("=", "+", "-", "@", chr(9), chr(13))

                def _safe_cell(value):
                    if isinstance(value, str) and value[:1] in _FORMULA_LEADS:
                        return "'" + value
                    return value

                writer = _csv.DictWriter(fh, fieldnames=list(out_rows[0].keys()) if out_rows else
                                         ["date", "started_at_ms", "session_id", "model", "total_tokens"])
                writer.writeheader()
                for row in out_rows:
                    writer.writerow({k: _safe_cell(v) for k, v in row.items()})
            else:
                json.dump({"meta": meta, "rows": out_rows}, fh, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp_name, target)
        tmp_name = None
    except OSError as exc:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            tmp_name = None   # 已清理，finally 不再重试（R2-3）
        return _export_fail("写出失败（%s）：%s" % (exc.__class__.__name__, _mask_export_path(target)))
    finally:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    print("exported %d rows -> %s (%s, %d 天)" % (len(out_rows), target.name, fmt, days))
    return 0


def _export_fail(message):
    print(message, file=sys.stderr)
    return 2


def _mask_export_path(path):
    """失败信息里的路径只保留文件名（与体检工具同款脱敏纪律）。"""
    # 不用正则字符类（此前 [/\\] 被补丁转义层吃成未闭合类，每调必抛 re.error——R2-2）：
    # 统一斜杠后取末段，纯字符串操作无转义面。
    return str(path).replace("\\", "/").rsplit("/", 1)[-1][:80]


# =========================================================================
# 智能伙伴 3.0 通知事件源：只读子命令
# `python3 zusage.py pet-events --db <path> --since-turn-rowid <n> --since-target-ts <t>`。
# stdout 恒一个 JSON 对象（UTF-8、紧凑、ensure_ascii=False；不夹任何日志/提示）；坏参数走
# stderr + 退出码 2 且不产契约。库缺文件/被锁/schema 不符 → {"unsupported": "<原因>"}
# （退出码 0 = 已输出契约，含 unsupported 形）。PRAGMA table_info 严格核对列集（宿主升级
# 改列即 unsupported，由调用方停用观察器）；多余列不拒绝；每次至多 64 行（LIMIT 硬上限）。
# 只读连接（mode=ro + query_only）绝不写库；由主进程宠物通知服务经 runPython 调用，
# Python 3.8 兼容、标准库 sqlite3/json。
# =========================================================================

_PET_EVENTS_TURN_COLS = ("session_id", "turn_id", "user_message_id", "status", "started_at",
                         "first_token_at", "completed_at", "cancelled_by_user", "error_type")
_PET_EVENTS_GOAL_COLS = ("session_id", "status", "time_updated")
_PET_EVENTS_LIMIT = 64


def _pet_events_line(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def _pet_events_open_ro(path):
    """只读打开。mode=ro 失败不回落普通连接——普通连接可能触发 WAL 恢复写库，
    违反「绝不写库」契约；缺文件/锁/损坏映射成枚举 reason（忙锁先经 _open_ro_probe
    短退避重试，仍忙才报 db_locked；库级错误仍报 db_error）。"""
    p = Path(path)
    if not p.is_file():
        return None, "db_missing"
    return _open_ro_probe(p, "db_locked", "db_error")


def _pet_events_table_cols(con, table):
    try:
        return [r[1] for r in con.execute("PRAGMA table_info(%s)" % table)]
    except sqlite3.Error:
        return []


def pet_events_cli(argv):
    """CLI 入口：返回 (exit_code, stdout_line 或 None, stderr_hint 或 None)。
    坏参数/不可解析 → 非 0 且不产契约；库级问题 → 契约 {"unsupported": ...} 退出码 0。"""
    db = ""
    since_turn = 0
    since_target = 0
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--db" and i + 1 < len(argv):
            db = argv[i + 1]
            i += 2
            continue
        if a == "--since-turn-rowid" and i + 1 < len(argv):
            try:
                since_turn = int(argv[i + 1])
            except ValueError:
                return 2, None, "pet-events: --since-turn-rowid 需要整数"
            if since_turn < 0:
                return 2, None, "pet-events: --since-turn-rowid 不能为负"
            i += 2
            continue
        if a == "--since-target-ts" and i + 1 < len(argv):
            try:
                since_target = int(argv[i + 1])
            except ValueError:
                return 2, None, "pet-events: --since-target-ts 需要整数"
            if since_target < 0:
                return 2, None, "pet-events: --since-target-ts 不能为负"
            i += 2
            continue
        return 2, None, "pet-events: 未知参数 %s" % a
    if not db:
        return 2, None, "pet-events: 缺少 --db <path>"
    con, err = _pet_events_open_ro(db)
    if err is not None:
        return 0, _pet_events_line({"unsupported": err}), None
    try:
        turn_cols = _pet_events_table_cols(con, "turn_usage")
        for col in _PET_EVENTS_TURN_COLS:
            if col not in turn_cols:
                return 0, _pet_events_line({"unsupported": "schema:turn_usage:%s" % col}), None
        goal_cols = _pet_events_table_cols(con, "session_target")
        for col in _PET_EVENTS_GOAL_COLS:
            if col not in goal_cols:
                return 0, _pet_events_line({"unsupported": "schema:session_target:%s" % col}), None
        turns = []
        for r in con.execute(
                "select rowid, session_id, turn_id, user_message_id, status, started_at, "
                "first_token_at, completed_at, cancelled_by_user, error_type from turn_usage "
                "where rowid > ? order by rowid limit ?", (since_turn, _PET_EVENTS_LIMIT)):
            turns.append({
                "rowid": r[0], "session_id": r[1], "turn_id": r[2], "user_message_id": r[3],
                "status": r[4], "started_at": r[5], "first_token_at": r[6], "completed_at": r[7],
                "cancelled_by_user": r[8], "error_type": r[9],
            })
        goals = []
        for r in con.execute(
                "select session_id, status, time_updated from session_target "
                "where time_updated > ? order by time_updated limit ?", (since_target, _PET_EVENTS_LIMIT)):
            goals.append({"session_id": r[0], "status": r[1], "time_updated": r[2]})
        return 0, _pet_events_line({"turns": turns, "goals": goals}), None
    except sqlite3.Error:
        return 0, _pet_events_line({"unsupported": "db_error"}), None
    finally:
        try:
            con.close()
        except Exception:
            pass


def main(argv):
    try:
        # stdout / stderr 都钉 UTF-8（与 token_rate / patch_install / overlay_install / MCP 同款）：
        # 宿主只给工具 shell 与 hooks 注入 PYTHONUTF8，区域代码页下 stderr 的中文诊断曾是
        # GBK 字节——主桥按 UTF-8 收 stderr 只落乱码日志，按严格 UTF-8 读它的消费者直接解码失败。
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    if argv and argv[0] == "usage-v1":
        # S03 严格查询：首参数形态在全局 --host
        # 摘除之前接手——usage-v1 自有参数解析构造 HostContext，不写 _HOST_OVERRIDE；
        # `--host X usage-v1` 形态仍走下方全局路径（与其他子命令同款语义）。
        return _usage_v1_cli(argv[1:])
    if argv and argv[0] == "perf":
        # RaxBox Performance（接口冻结 §1）：首参数形态在全局 --host
        # 摘除之前接手——perf 自行解析 --host 并构造 HostContext，不写 _HOST_OVERRIDE；
        # `--host X perf …` 形态仍走下方全局路径（与其他子命令同款语义）。
        return _perf_cli(argv[1:])
    try:
        argv, host_flag = _extract_host_flag(list(argv or []))
    except ValueError as exc:
        print(str(exc))
        return 2
    if host_flag is not None:
        try:
            set_host(host_flag)
        except ValueError as exc:
            print(exc)
            return 2
    cmd = argv[0] if argv else "now"
    con = None   # finally 里按「是否已开」关连接：host/json/serve 与 connect 失败路径都未绑定
    try:
        if cmd == "host":
            print(describe_host())
            return 0
        if cmd == "json":
            raw = argv[1] if len(argv) > 1 else ""
            force_sid, routes = _parse_query(raw)
            if len(argv) > 2 and not isinstance(routes, list):
                routes = _parse_routes(argv[2])
            # v255：桌面快照链常驻 serve 的回退帧（resident 空闲回收/重启/不稳定降级）
            # 也必须带统一轮表，否则那一帧缺 speed_history 会让速度 Tooltip 闪回旧版整卡。
            # 远端子进程显式置 ZUSAGE_REMOTE_CHILD=1，不带这 ~200KB 增强字段（stdout 契约）；
            # 手机中继请求体显式 lean:true 时同样关闭这两个桌面增强字段（projection 不消费）。
            # CLI 手工 json / MCP 走 render_* 文本链，均不受影响。
            desktop = os.environ.get("ZUSAGE_REMOTE_CHILD") != "1" and not _query_lean(raw)
            print(json.dumps(snapshot(force_sid, routes, include_speed_history=desktop,
                                      include_all_projects=desktop,
                                      include_speed_days=desktop,
                                      include_worktree=desktop,
                                      include_compactions=desktop,
                                      include_peak=desktop,
                                      include_quota_interrupted=desktop), separators=(",", ":")))   # v384 同上
            return 0
        if cmd == "serve":
            serve()
            return 0
        if cmd == "export":
            return export_cli(argv[1:])
        elif cmd == "tool-usage":
            # 本机工具/MCP 调用记录账本：自带只读连接
            # 与失败映射，必须在 connect() 之前接手——库缺失/被锁要走 ok:false 契约而非报错。
            code, line, err = tool_usage_cli(argv[1] if len(argv) > 1 else None)
            if err:
                print(err, file=sys.stderr)
            else:
                print(line)
            return code
        elif cmd == "usage-detail":
            # 统计详情中心查询面（usage-detail-query.md（git 历史），修订 v2）：自带只读
            # 连接与失败映射，必须在 connect() 之前接手——库缺失要走 ok:false 契约而非报错。
            code, line, err = usage_detail_cli(argv[1] if len(argv) > 1 else None)
            if err:
                print(err, file=sys.stderr)
            else:
                print(line)
            return code
        elif cmd == "quota-usage":
            # RaxBox P2A 周期用量（协议 §3.1）：自带只读连接与失败映射，必须在
            # connect() 之前接手——库缺失要走 ok:false 契约而非报错。
            code, line, err = quota_usage_cli(argv[1] if len(argv) > 1 else None)
            if err:
                print(err, file=sys.stderr)
            else:
                print(line)
            return code
        elif cmd == "pet-events":
            # 智能伙伴 3.0 通知事件源：自带只读
            # 连接与失败映射，必须在 connect() 之前接手——库缺失/被锁走 unsupported
            # 契约而非报错；坏参数走 stderr + 退出码 2（无 stdout 契约）。
            code, line, err = pet_events_cli(argv[1:])
            if err:
                print(err, file=sys.stderr)
            if line is not None:
                print(line)
            return code
        elif cmd == "usage-v1":
            # S03 严格查询：HostContext + capability
            # gate + strict ro，机器可读 JSON；自带参数解析与失败映射，必须在通用
            # connect() 之前接手（不经 legacy 连接）。此分支只接「--host X usage-v1」
            # 全局形态——X 已由上方 _extract_host_flag/set_host 写入 _HOST_OVERRIDE
            # （与其他子命令同款语义）；首参数形态不经过这里、不写覆盖。
            return _usage_v1_cli(argv[1:])
        elif cmd == "perf":
            # RaxBox Performance：HostContext + strict
            # ro 的机器可读 JSON；自带连接与失败映射，必须在通用 connect() 之前接手
            # （不经 legacy 连接）。此分支只接「--host X perf」全局形态——X 已由上方
            # _extract_host_flag/set_host 写入 _HOST_OVERRIDE（与其他子命令同款语义）；
            # 首参数形态不经过这里、不写覆盖。
            return _perf_cli(argv[1:])
        con = connect()
        if cmd == "now":
            print(render_current(con))
        elif cmd == "today":
            print(render_today(con))
        elif cmd == "days":
            print(render_days(con, _cli_count(argv, 7)))
        elif cmd == "sessions":
            print(render_sessions(con, _cli_count(argv, 10)))
        elif cmd == "models":
            print(render_models(con, _cli_count(argv, 7)))
        elif cmd == "workspace":
            print(render_workspace(con, argv[1] if len(argv) > 1 else ""))
        elif cmd == "session":
            print(render_session_detail(con, argv[1] if len(argv) > 1 else ""))
        elif cmd == "session-stats":
            sid = argv[1] if len(argv) > 1 else ""
            print(json.dumps(session_stats_json(con, sid), separators=(",", ":"), ensure_ascii=False))
        elif cmd == "session-browser":
            sid = argv[1] if len(argv) > 1 else ""
            opts = {}
            if len(argv) > 2 and argv[2].lstrip().startswith("{"):   # 选项以单个 JSON 位置参数传入（无 shell，不经转义）
                try:
                    opts = json.loads(argv[2])
                except ValueError:
                    opts = {}
                if not isinstance(opts, dict):
                    opts = {}
                lim = _opt_int(opts.get("limit"), 80, 1, 300)
                off = _opt_int(opts.get("offset"), 0, 0, 10 ** 9)
            else:   # 旧的位置参数形态：<limit> <offset>
                lim = _cli_count(argv[1:], 80) if len(argv) > 2 else 80
                off = 0
                if len(argv) > 3:
                    try:
                        off = max(0, int(argv[3]))
                    except ValueError:
                        off = 0
            print(json.dumps(session_browser_json(
                con, sid, limit=lim, offset=off, turn_id=opts.get("turnId"), before=opts.get("before"),
            ), separators=(",", ":"), ensure_ascii=False))
        elif cmd == "insights":
            days = 0 if (len(argv) > 1 and argv[1] in ("0", "all")) else _cli_count(argv, 7)
            print(json.dumps(insights_json(con, days=days), separators=(",", ":"), ensure_ascii=False))
        elif cmd == "watch":
            sec = _cli_count(argv, 5)
            while True:
                print("\x1b[2J\x1b[H", end="")
                print(render_current(con), flush=True)
                print(L(f"\n(每 {sec}s 刷新, Ctrl+C 退出)", f"(refreshes every {sec}s, Ctrl+C to quit)"), flush=True)
                time.sleep(sec)
        else:
            print(__doc__)
    except (sqlite3.DatabaseError, RuntimeError) as e:
        # RuntimeError：注册表 fail-closed（生产不可达）与 DatabaseError 同走可行动
        # 提示而非裸栈（S04 收口 S02 R3 前瞻加固）。列/表变更不在 connect 的表存在性
        # 探测内（那会破坏按需裁剪的测试夹具库），在入口统一转换成可行动提示，
        # 替代整段查询栈回溯。宿主名按当前判定取值，
        # 避免把 WorkBuddy 的库结构漂移说成 ZCode 升级。
        label = host_label()
        print(L(f"查询失败：{e}", f"query failed: {e}"))
        print(L(f"多半是 {label} 升级改了用量库结构（表/列变更）。请更新本插件后再查询；"
                "已落库的历史数据不受影响。",
                f"Most likely {label} changed the usage DB schema in an update. "
                "Update this plugin before querying; stored history is unaffected."))
        return 1
    finally:
        # 失败路径同样关连接（原先只在成功路径关）：Windows 下被占用的库文件删不掉（WinError 32），
        # 调用方（测试夹具的临时目录）清理会炸；stdout/stderr 文案与退出码逐字不变。
        if con is not None:
            con.close()
    return 0


def _safe_json_loads(raw):
    if not raw or not isinstance(raw, str):
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def _cost_and_fx(groups):
    cost_usd = 0.0
    per_model = {}
    fx = None
    if _pricing is not None:
        try:
            cost_usd, per_model = _pricing.merge_model_costs(groups)
        except Exception:
            cost_usd, per_model = 0.0, {}
        try:
            fv = _pricing.fx_view()
            if isinstance(fv, dict) and isinstance(fv.get("rate"), (int, float)):
                fx = fv["rate"]
        except Exception:
            fx = None
    return cost_usd, per_model, fx


def _opt_int(v, dflt, lo, hi):
    """CLI JSON 选项里的整数：非数字/非有限值给默认，再钳到 [lo, hi]。"""
    try:
        n = int(v)
    except (TypeError, ValueError, OverflowError):   # int(float("inf")) 抛 OverflowError
        return dflt
    return max(lo, min(hi, n))


def _capture_dir():
    return Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "req-capture"


def _capture_lines(jpath):
    try:
        return jpath.read_text(encoding="utf-8", errors="replace").splitlines()[-200:]
    except OSError:
        return []


def _session_is_main(con, session_id):
    try:
        prow = con.execute("SELECT parent_id FROM session WHERE id=?", (session_id,)).fetchone()
        return not bool(prow and prow[0])
    except sqlite3.Error:
        return False


def _session_traces(con, session_id):
    try:
        return {
            r[0] for r in con.execute(
                "SELECT DISTINCT trace_id FROM model_usage WHERE session_id=? "
                "AND trace_id IS NOT NULL AND trace_id != ''", (session_id,),
            ).fetchall()
        }
    except sqlite3.Error:
        return set()


def _read_req_capture(session_id, con=None, resolve=True):
    """读取可选的引擎请求抓包记录（engine-patch.cjs 启用后落盘；只落 system 与工具 schema，不落消息正文）。

    两种落盘形态：<会话id>.jsonl 全量读；全局滚动文件 requests.jsonl 按 trace 归并——
    请求头只带 trace id（一次运行一个，父子会话可能共享），取本会话 model_usage 的
    trace 集合，再用会话类型头把主会话与子代理分开。归并是近似的（同 trace 的兄弟
    子代理分不开），消费端标「按 trace 归并」。resolve=False 只读元数据、不加载 blob。"""
    safe_sid = re.sub(r"[^A-Za-z0-9_-]", "", str(session_id or ""))[:128]
    if not safe_sid:
        return []
    cap_dir = _capture_dir()
    records = []
    for line in _capture_lines(cap_dir / f"{safe_sid}.jsonl"):
        obj = _safe_json_loads(line)
        if isinstance(obj, dict):
            records.append(obj)
    if con is not None:
        traces = _session_traces(con, session_id)
        if traces:
            want = "main" if _session_is_main(con, session_id) else "subagent"
            for line in _capture_lines(cap_dir / "requests.jsonl"):
                obj = _safe_json_loads(line)
                if (isinstance(obj, dict) and obj.get("trace") in traces
                        and str(obj.get("sessionType") or "") == want):
                    obj["traced"] = True
                    records.append(obj)
    if not resolve:
        return records
    blobs_dir = cap_dir / "blobs"
    blob_cache = {}
    for obj in records:
        for key in ("systemHash", "toolsHash"):
            h = obj.get(key)
            if isinstance(h, str) and re.fullmatch(r"[0-9a-f]{16,64}", h):
                if h not in blob_cache:
                    bfile = blobs_dir / f"{h}.json"
                    try:
                        blob_cache[h] = json.loads(bfile.read_text(encoding="utf-8")) if bfile.is_file() else None
                    except Exception:
                        blob_cache[h] = None
                if key == "systemHash" and blob_cache[h] is not None:
                    obj["system"] = blob_cache[h]
                elif key == "toolsHash" and blob_cache[h] is not None:
                    obj["tools"] = blob_cache[h]
    return records


def _capture_baseline():
    """全局抓包最近 200 条请求里 system / 工具 schema 的均摊 token（字符÷4 估算）；无记录返回 None。"""
    rows = [o for o in (_safe_json_loads(x) for x in _capture_lines(_capture_dir() / "requests.jsonl"))
            if isinstance(o, dict) and o.get("systemChars") is not None]
    if not rows:
        return None
    n = len(rows)
    return {
        "requests": n,
        "systemTokens": round(sum(int(o.get("systemChars") or 0) for o in rows) / n / 4),
        "toolsTokens": round(sum(int(o.get("toolsChars") or 0) for o in rows) / n / 4),
    }


def _src_bucket(qs):
    """query_source → main（主会话轮）/ sub（子代理与工作流子轮）/ aux（标题、压缩、校验等辅助请求）。"""
    if qs == "main_turn":
        return "main"
    if qs in ("subagent", "workflow_child"):
        return "sub"
    return "aux"


def _new_bucket():
    return {"requests": 0, "tokens": 0, "inp": 0, "out": 0, "reas": 0, "cr": 0, "cw": 0,
            "genMs": 0, "durMs": 0, "ttftMs": 0, "costUsd": 0.0, "tools": 0}


def _bump(b, inp, outp, reas, cr, cw, gen_ms, dur, ttft, cost, tools=0):
    b["tools"] += tools
    b["requests"] += 1
    b["tokens"] += inp + outp
    b["inp"] += inp
    b["out"] += outp
    b["reas"] += reas
    b["cr"] += cr
    b["cw"] += cw
    b["genMs"] += gen_ms
    b["durMs"] += dur
    b["ttftMs"] += ttft
    b["costUsd"] += cost


_PROGRAM_SPLIT_RE = re.compile(r"[\\/]")


def _command_program(cmd_s):
    """命令行首词里的程序名（上下文洞察的命令排行）。PowerShell 的调用符 & 先剥掉（& "C:\\x y\\a.exe"）；
    首词被引号包裹时取引号内的整段——Windows 上带空格的绝对路径命令写成 "C:\\Program Files\\...\\git.exe"，
    按空白切只得到半截路径；再去掉两种分隔符前的目录部分，同一程序的不同写法（/usr/bin/git、C:\\...\\git.exe）
    才不会被拆成多项。"""
    text = cmd_s.strip()
    if text[:1] == "&":
        text = text[1:].lstrip()
    first = text.split(None, 1)[0] if text else ""
    if first[:1] in ("\"", "'"):
        end = text.find(first[0], 1)
        first = text[1:end] if end > 0 else first[1:]
    return _PROGRAM_SPLIT_RE.split(first)[-1][:32]


def _bucket_out(b):
    """桶 → 对外形状：加权的 Σ输出÷Σ生成窗口（无有效窗口为 0，消费端显 —）。"""
    out = {k: b[k] for k in ("requests", "tokens", "inp", "out", "reas", "cr", "cw", "durMs", "ttftMs", "genMs")}
    out["toolCalls"] = b["tools"]
    out["costUsd"] = round(b["costUsd"], 6)
    out["tps"] = round(b["out"] / (b["genMs"] / 1000.0), 1) if (b["out"] > 0 and b["genMs"] > 0) else 0.0
    out["cacheHitRate"] = round((b["cr"] / b["inp"]) * 100.0, 2) if b["inp"] > 0 else 0.0
    return out


def _token_split(inp, outp, reas, cr, cw):
    """实测 token 五分：缓存读/写是 input 的子集（input 已含），扣除后不重复计。"""
    return [
        {"id": "cacheRead", "tokens": cr},
        {"id": "cacheWrite", "tokens": cw},
        {"id": "bareInput", "tokens": max(0, inp - cr - cw)},
        {"id": "reasoning", "tokens": reas},
        {"id": "answers", "tokens": max(0, outp - reas)},
    ]


def _percentile(sorted_vals, pct):
    """已升序列表的百分位（最近秩）；空列表返回 0。"""
    if not sorted_vals:
        return 0
    idx = int(pct / 100.0 * len(sorted_vals) + 0.999999) - 1
    return sorted_vals[max(0, min(idx, len(sorted_vals) - 1))]


def _compaction_row(pd, ts):
    """压缩 part → 展示行：压缩前后 token、摘要/保留消息数、触发方式与下轮再压缩标记。"""
    b = pd.get("compactBoundary") if isinstance(pd.get("compactBoundary"), dict) else {}

    def _i(k):
        try:
            return int(b.get(k) or 0)
        except Exception:
            return 0

    return {
        "time": ts,
        "trigger": str(pd.get("trigger") or b.get("trigger") or ""),
        "auto": bool(pd.get("auto")),
        "preTokens": _i("preCompactTokenCount"),
        "postTokens": _i("truePostCompactTokenCount") or _i("postCompactTokenCount"),
        "summarized": _i("summarizedMessageCount"),
        "kept": _i("keptMessageCount"),
        "willRetrigger": bool(b.get("willRetriggerNextTurn")),
        "reason": str(pd.get("compactReason") or b.get("compactReason") or ""),
    }


def _error_summary(where, params, con):
    """模型请求质量面：带错误的尝试按类型计数、最终失败/取消状态、重试次数。列缺失（旧库/夹具）按 0 降级。"""
    out = {"requests": 0, "failedAttempts": 0, "failed": 0, "cancelled": 0, "retries": 0, "byType": {}}
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(model_usage)").fetchall()}
        retry_expr = "coalesce(retry_count,0)" if "retry_count" in cols else "0"
        et_expr = "coalesce(error_type,'')" if "error_type" in cols else "''"
        row = con.execute(
            f"SELECT count(*), sum({retry_expr}), "
            f"sum(CASE WHEN {et_expr} != '' THEN 1 ELSE 0 END), "
            "sum(CASE WHEN status = 'error' THEN 1 ELSE 0 END), "
            "sum(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) "
            f"FROM model_usage WHERE {where}", params,
        ).fetchone()
        if row:
            out["requests"] = int(row[0] or 0)
            out["retries"] = int(row[1] or 0)
            out["failedAttempts"] = int(row[2] or 0)
            out["failed"] = int(row[3] or 0)
            out["cancelled"] = int(row[4] or 0)
        if "error_type" in cols:
            for er in con.execute(
                f"SELECT {et_expr} AS et, count(*) AS n FROM model_usage "
                f"WHERE {where} AND {et_expr} != '' GROUP BY et ORDER BY n DESC", params,
            ).fetchall():
                out["byType"][er["et"]] = int(er["n"])
    except sqlite3.Error:
        pass
    return out


def _tool_quality(where, params, con):
    """工具调用质量面：错误状态、非零退出、截断、只读/破坏性占比、耗时 P50/P95。列缺失按 0 降级。"""
    out = {"total": 0, "errorStatus": 0, "nonZeroExit": 0, "truncated": 0, "readOnly": 0,
           "destructive": 0, "p50Ms": 0, "p95Ms": 0, "avgMs": 0}
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(tool_usage)").fetchall()}
        ex = "coalesce(nullif(exit_code,''),0)" if "exit_code" in cols else "0"
        ro = "coalesce(read_only,0)" if "read_only" in cols else "0"
        de = "coalesce(destructive,0)" if "destructive" in cols else "0"
        tr = "coalesce(truncated,0)" if "truncated" in cols else "0"
        row = con.execute(
            "SELECT count(*), "
            "sum(CASE WHEN status IN ('error','failed') THEN 1 ELSE 0 END), "
            f"sum(CASE WHEN {ex} != 0 THEN 1 ELSE 0 END), sum({tr}), sum({ro}), sum({de}), "
            "sum(coalesce(duration_ms,0)) FROM tool_usage WHERE " + where, params,
        ).fetchone()
        if row and int(row[0] or 0) > 0:
            n = int(row[0])
            out["total"] = n
            out["errorStatus"] = int(row[1] or 0)
            out["nonZeroExit"] = int(row[2] or 0)
            out["truncated"] = int(row[3] or 0)
            out["readOnly"] = int(row[4] or 0)
            out["destructive"] = int(row[5] or 0)
            out["avgMs"] = round(int(row[6] or 0) / n)
        durs = sorted(int(d[0]) for d in con.execute(
            "SELECT duration_ms FROM tool_usage WHERE " + where + " AND duration_ms IS NOT NULL", params,
        ).fetchall() if d[0] is not None and int(d[0]) >= 0)
        out["p50Ms"] = _percentile(durs, 50)
        out["p95Ms"] = _percentile(durs, 95)
    except sqlite3.Error:
        pass
    return out


def _turn_rows(con, session_id):
    """turn_usage 逐轮行（轮结束才写，进行中的轮不在内）；只下发最后 200 轮，`n` 是会话里的绝对轮序；
    列按库内实际存在的取，缺列按 0/空。"""
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(turn_usage)").fetchall()}
        want = ("status", "started_at", "completed_at", "duration_ms", "model_request_count",
                "model_retry_count", "tool_call_count", "tool_error_count", "input_tokens",
                "output_tokens", "reasoning_tokens", "cache_read_input_tokens",
                "cancelled_by_user", "context_exceeded", "error_type")
        sel = ", ".join(["turn_id"] + [c for c in want if c in cols])
        when = [c for c in ("started_at", "completed_at") if c in cols]
        order = "coalesce(" + ", ".join(when) + ", 0), rowid" if when else "rowid"   # 两列都缺的旧库按写入序
        rows = con.execute(
            f"SELECT {sel} FROM turn_usage WHERE session_id=? ORDER BY {order} ASC", (session_id,),
        ).fetchall()
        first = max(1, len(rows) - 199)   # 只保留最后 200 轮；序号仍是会话里的绝对轮序
        rows = rows[-200:]
    except sqlite3.Error:
        return []
    out = []
    for i, r in enumerate(rows, first):
        d = {k: r[k] for k in r.keys()}

        def _i(k):
            try:
                return int(d.get(k) or 0)
            except Exception:
                return 0
        out.append({
            "n": i,
            "turnId": d.get("turn_id") or "",
            "status": str(d.get("status") or ""),
            "startedAt": _i("started_at"),
            "completedAt": _i("completed_at"),
            "durationMs": _i("duration_ms"),
            "requests": _i("model_request_count"),
            "retries": _i("model_retry_count"),
            "toolCalls": _i("tool_call_count"),
            "toolErrors": _i("tool_error_count"),
            "inputTokens": _i("input_tokens"),
            "outputTokens": _i("output_tokens"),
            "reasoningTokens": _i("reasoning_tokens"),
            "cacheReadTokens": _i("cache_read_input_tokens"),
            "cancelled": bool(d.get("cancelled_by_user")),
            "contextExceeded": bool(d.get("context_exceeded")),
            "errorType": str(d.get("error_type") or ""),
        })
    return out


def _row_tps(out_tok, dur_ms, ttft_ms):
    gen_ms = dur_ms - ttft_ms if (dur_ms > ttft_ms and ttft_ms > 0) else dur_ms
    if out_tok > 0 and gen_ms > 0:
        return round(out_tok / (gen_ms / 1000.0), 1)
    return 0.0


def _row_cost_usd(mid, pid, inp, outp, cr, cw):
    if _pricing is None:
        return 0.0
    try:
        return float(_pricing.compute_group_cost(mid, pid, inp, outp, cr, cw))
    except Exception:
        return 0.0


def _current_fx():
    if _pricing is None:
        return None
    try:
        fv = _pricing.fx_view()
        if isinstance(fv, dict) and isinstance(fv.get("rate"), (int, float)):
            return fv["rate"]
    except Exception:
        pass
    return None


def session_stats_json(con, session_id):
    """Phase 2: 会话级 Context Stats / Token Stats / Timing Stats / Fleet / Steps 全量指标。"""
    if not session_id:
        return {"ok": False, "error": "missing session_id"}
    srow = None
    try:
        srow = con.execute(
            "SELECT id, title, directory, time_created, time_updated, "
            "coalesce(summary_additions,0) AS add_lines, coalesce(summary_deletions,0) AS del_lines, "
            "coalesce(summary_files,0) AS files_changed FROM session WHERE id=?",
            (session_id,),
        ).fetchone()
    except sqlite3.Error:
        srow = None

    mrows = []
    try:
        mu_cols = {r[1] for r in con.execute("PRAGMA table_info(model_usage)").fetchall()}
        amid_sel = "assistant_message_id" if "assistant_message_id" in mu_cols else "'' AS assistant_message_id"
        mrows = con.execute(
            f"SELECT id, turn_id, {amid_sel}, query_source, provider_id, model_id, status, "
            "started_at, first_token_at, completed_at, "
            "coalesce(duration_ms,0) AS duration_ms, coalesce(time_to_first_token_ms,0) AS ttft_ms, "
            "coalesce(tool_call_count,0) AS tool_calls, "
            "coalesce(input_tokens,0) AS inp, coalesce(output_tokens,0) AS outp, "
            "coalesce(reasoning_tokens,0) AS reas, "
            "coalesce(cache_creation_input_tokens,0) AS cw, "
            "coalesce(cache_read_input_tokens,0) AS cr "
            "FROM model_usage WHERE session_id=? ORDER BY coalesce(started_at, completed_at, rowid) ASC, rowid ASC",
            (session_id,),
        ).fetchall()
    except sqlite3.Error:
        mrows = []

    turns_set = set()
    steps = []
    per_model = {}
    model_stats = {}   # 模型明细行：mid → {provider, b: {来源桶 → 计数}}（all=合计）
    src_b = {}         # 会话级来源桶：main / sub / aux / all
    tot_inp = tot_out = tot_reas = tot_cr = tot_cw = 0
    tot_model_ms = tot_gen_ms = tot_ttft_ms = 0
    ttft_cnt = 0
    tot_tool_calls = 0
    tot_cost = 0.0

    for idx, r in enumerate(mrows):
        tid = r["turn_id"] or ""
        if tid:
            turns_set.add(tid)
        inp, outp, reas, cr, cw = int(r["inp"]), int(r["outp"]), int(r["reas"]), int(r["cr"]), int(r["cw"])
        dur = int(r["duration_ms"] or 0)
        ttft = int(r["ttft_ms"] or 0)
        gen_ms = dur - ttft if (dur > ttft and ttft > 0) else dur
        mid = r["model_id"] or ""
        pid = r["provider_id"] or ""
        rc = _row_cost_usd(mid, pid, inp, outp, cr, cw)
        tot_cost += rc
        src_key = _src_bucket(r["query_source"] or "")
        if mid:
            per_model[mid] = round(per_model.get(mid, 0.0) + rc, 8)
            mst = model_stats.setdefault(mid, {"provider": pid, "b": {}})
            for bk in (src_key, "all"):
                _bump(mst["b"].setdefault(bk, _new_bucket()), inp, outp, reas, cr, cw, gen_ms, dur, ttft, rc,
                      int(r["tool_calls"] or 0))
        for bk in (src_key, "all"):
            _bump(src_b.setdefault(bk, _new_bucket()), inp, outp, reas, cr, cw, gen_ms, dur, ttft, rc,
                  int(r["tool_calls"] or 0))
        tot_inp += inp
        tot_out += outp
        tot_reas += reas
        tot_cr += cr
        tot_cw += cw
        tot_model_ms += dur
        tot_gen_ms += gen_ms
        tot_tool_calls += int(r["tool_calls"] or 0)
        if ttft > 0:
            tot_ttft_ms += ttft
            ttft_cnt += 1
        steps.append({
            "step": idx + 1,
            "id": r["id"],
            "turnId": tid,
            "assistantMessageId": r["assistant_message_id"] or "",
            "querySource": r["query_source"] or "main_turn",
            "modelId": mid,
            "providerId": pid,
            "status": r["status"] or "",
            "startedAt": r["started_at"],
            "completedAt": r["completed_at"],
            "durationMs": dur,
            "ttftMs": ttft,
            "tps": _row_tps(outp, dur, ttft),
            "inputTokens": inp,
            "outputTokens": outp,
            "reasoningTokens": reas,
            "cacheReadTokens": cr,
            "cacheCreationTokens": cw,
            "toolCalls": int(r["tool_calls"] or 0),
        })

    turn_count = len(turns_set)
    try:
        tc_row = con.execute("SELECT count(*) FROM turn_usage WHERE session_id=?", (session_id,)).fetchone()
        if tc_row and int(tc_row[0]) > turn_count:
            turn_count = int(tc_row[0])
    except sqlite3.Error:
        pass

    tools = []
    tot_tool_ms = 0
    tot_tool_errs = 0
    tool_exec_count = 0
    try:
        trows = con.execute(
            "SELECT tool_name, count(*) AS cnt, "
            "sum(CASE WHEN status IN ('error','failed') OR coalesce(nullif(exit_code,''),0)!=0 THEN 1 ELSE 0 END) AS errs, "
            "sum(coalesce(duration_ms,0)) AS dur_ms "
            "FROM tool_usage WHERE session_id=? GROUP BY tool_name ORDER BY cnt DESC, dur_ms DESC",
            (session_id,),
        ).fetchall()
        for tr in trows:
            cnt = int(tr["cnt"] or 0)
            errs = int(tr["errs"] or 0)
            dms = int(tr["dur_ms"] or 0)
            tool_exec_count += cnt
            tot_tool_errs += errs
            tot_tool_ms += dms
            tools.append({"name": tr["tool_name"] or "unknown", "count": cnt, "errors": errs, "durationMs": dms})
    except sqlite3.Error:
        pass

    # Parse message/part for user/answer counts, skill loads, file I/O counts, command programs, context events
    user_msgs = 0
    answers = 0
    msg_role = {}   # message_id → role：parts 循环据此把用户正文与助手正文分开记
    skill_loads = {}
    io_counts = {"user": 0, "read": 0, "write": 0, "search": 0, "images": 0}
    cmd_progs = {}
    ctx_events = {"inject": 0, "compact": 0, "prune": 0}
    char_buckets = {"user": 0, "skill": 0, "tool": 0, "reasoning": 0, "answer": 0}
    compactions = []
    tl_compact = 0

    try:
        for mr in con.execute("SELECT id, data FROM message WHERE session_id=?", (session_id,)):
            md = _safe_json_loads(mr["data"]) or {}
            role = md.get("role")
            if mr["id"]:
                msg_role[mr["id"]] = role
            if role == "user":
                user_msgs += 1
            elif role == "assistant":
                answers += 1
        io_counts["user"] = user_msgs

        for pr in con.execute("SELECT message_id, data, time_created FROM part WHERE session_id=?", (session_id,)):
            pd = _safe_json_loads(pr["data"]) or {}
            pt = pd.get("type")
            if pt == "text":
                # 用户消息的正文记 user，助手正文记 answer（都是字符数，÷4 才是估算 token）
                if msg_role.get(pr["message_id"]) == "user":
                    char_buckets["user"] += len(pd.get("text") or "")
                else:
                    char_buckets["answer"] += len(pd.get("text") or "")
            elif pt == "reasoning":
                char_buckets["reasoning"] += len(pd.get("text") or "")
            elif pt == "file":
                if str(pd.get("mime") or "").startswith("image/"):
                    io_counts["images"] += 1
            elif pt == "compaction":
                # 真实压缩记录（带压缩前后 token 与摘要计数）；timeline 里的压缩事件只作兜底计数
                compactions.append(_compaction_row(pd, int(pr["time_created"] or 0)))
            elif pt == "timeline":
                tt = str(pd.get("timelineType") or "").lower()
                if "compact" in tt:
                    tl_compact += 1
                elif "prune" in tt:
                    ctx_events["prune"] += 1
                elif tt:
                    ctx_events["inject"] += 1
            elif pt == "tool":
                tname = str(pd.get("tool") or "")
                low_t = tname.lower()
                st = pd.get("state") if isinstance(pd.get("state"), dict) else {}
                tinp = st.get("input")
                tout = st.get("output")
                char_buckets["tool"] += len(str(tinp or "")) + len(str(tout or ""))
                if low_t == "skill" and isinstance(tinp, dict):
                    sk = str(tinp.get("skill") or tinp.get("name") or "skill")
                    sk_e = skill_loads.setdefault(sk, {"name": sk, "count": 0, "lastAt": 0})
                    sk_e["count"] += 1
                    sk_e["lastAt"] = max(sk_e["lastAt"], int(pr["time_created"] or 0))
                    char_buckets["skill"] += len(str(tout or ""))
                if any(k in low_t for k in ("write", "edit", "replace", "patch")):
                    io_counts["write"] += 1
                elif any(k in low_t for k in ("grep", "glob", "find", "search")):
                    io_counts["search"] += 1
                elif any(k in low_t for k in ("read", "view", "cat")):
                    io_counts["read"] += 1
                if low_t in ("bash", "run_command", "exec", "shell", "terminal") or (isinstance(tinp, dict) and ("command" in tinp or "CommandLine" in tinp)):
                    cmd_s = ""
                    if isinstance(tinp, dict):
                        cmd_s = str(tinp.get("command") or tinp.get("CommandLine") or "").strip()
                    if cmd_s:
                        prog = _command_program(cmd_s)
                        if prog:
                            cmd_progs[prog] = cmd_progs.get(prog, 0) + 1
    except sqlite3.Error:
        pass

    # Subagents (Fleet)
    subagents = []
    try:
        subs = con.execute("SELECT id, title FROM session WHERE parent_id=?", (session_id,)).fetchall()
        for sr in subs:
            sid_sub = sr["id"]
            sub_rows = con.execute(
                "SELECT model_id, provider_id, coalesce(input_tokens,0) AS inp, coalesce(output_tokens,0) AS outp, "
                "coalesce(cache_read_input_tokens,0) AS cr, coalesce(cache_creation_input_tokens,0) AS cw, "
                "coalesce(duration_ms,0) AS dur, coalesce(time_to_first_token_ms,0) AS ttft "
                "FROM model_usage WHERE session_id=?",
                (sid_sub,),
            ).fetchall()
            if not sub_rows:
                continue
            s_tok = s_out = s_gen = 0
            s_cost = 0.0
            for r in sub_rows:
                inp, outp, cr, cw = int(r["inp"]), int(r["outp"]), int(r["cr"]), int(r["cw"])
                s_tok += inp + outp
                s_out += outp
                dur, ttft = int(r["dur"]), int(r["ttft"])
                s_gen += dur - ttft if (dur > ttft and ttft > 0) else dur
                s_cost += _row_cost_usd(r["model_id"] or "", r["provider_id"] or "", inp, outp, cr, cw)
            subagents.append({
                "id": sid_sub,
                "title": sr["title"] or sid_sub[:12],
                "steps": len(sub_rows),
                "tokens": s_tok,
                "costUsd": round(s_cost, 6),
                "tps": round(s_out / (s_gen / 1000.0), 1) if (s_out > 0 and s_gen > 0) else 0.0,
            })
    except sqlite3.Error:
        pass

    fx = _current_fx()
    bare_inp = max(0, tot_inp - tot_cr - tot_cw)
    cache_hit = round((tot_cr / tot_inp) * 100.0, 1) if tot_inp > 0 else 0.0
    sess_tps = round(tot_out / (tot_gen_ms / 1000.0), 1) if (tot_out > 0 and tot_gen_ms > 0) else 0.0

    ctx_events["compact"] = max(len(compactions), tl_compact)
    turns = _turn_rows(con, session_id)

    # Token stats 8 分类：用户/技能/工具三类是正文字符÷4 的估算，思考与回复是实测值；
    # system 与工具 schema 的 token 库内没有——启用抓包后按抓到的真实内容估算
    # （basis=capture），否则按剩余输入的固定比例估算（basis=ratio）。
    cap_rows = _read_req_capture(session_id, con, resolve=False)
    cap_meta = None
    if cap_rows:
        cap_meta = {
            "requests": len(cap_rows),
            "systemTokens": round(sum(int(o.get("systemChars") or 0) for o in cap_rows) / len(cap_rows) / 4),
            "toolsTokens": round(sum(int(o.get("toolsChars") or 0) for o in cap_rows) / len(cap_rows) / 4),
            "traced": any(o.get("traced") for o in cap_rows),
        }
    ans_tok = max(0, tot_out - tot_reas)
    est_tool_tok = round(char_buckets["tool"] / 4)
    est_skill_tok = round(char_buckets["skill"] / 4)
    est_user_tok = max(0, round(char_buckets["user"] / 4))
    rem_inp = max(0, tot_inp - est_tool_tok - est_skill_tok - est_user_tok)
    if cap_meta and cap_meta["systemTokens"]:
        basis = "capture"
        sys_tok, schema_tok = cap_meta["systemTokens"], cap_meta["toolsTokens"]
        rem_inp = max(0, rem_inp - sys_tok - schema_tok)
    else:
        basis = "ratio"
        sys_tok, schema_tok = round(rem_inp * 0.12), round(rem_inp * 0.45)
        rem_inp = round(rem_inp * 0.43)
    token_breakdown = [
        {"id": "systemPrompt", "tokens": sys_tok},
        {"id": "toolSchemas", "tokens": schema_tok},
        {"id": "userMessages", "tokens": est_user_tok},
        {"id": "injectedContext", "tokens": rem_inp},
        {"id": "skillInjections", "tokens": est_skill_tok},
        {"id": "toolCalls", "tokens": est_tool_tok},
        {"id": "reasoning", "tokens": tot_reas},
        {"id": "answers", "tokens": ans_tok},
    ]

    # Timing：全部实测。每行 dur = ttft + gen（无首字的行 gen=dur），三者相加即总活跃时长。
    timing = {
        "modelDurationMs": tot_model_ms,
        "toolDurationMs": tot_tool_ms,
        "totalDurationMs": tot_model_ms + tot_tool_ms,
        "avgTtftMs": round(tot_ttft_ms / ttft_cnt) if ttft_cnt > 0 else 0,
        "tps": sess_tps,
        "ttftMs": tot_ttft_ms,
        "genMs": tot_gen_ms,
        "toolRunsMs": tot_tool_ms,
    }

    models_list = []
    for mid, mst in sorted(model_stats.items(), key=lambda kv: (-kv[1]["b"].get("all", _new_bucket())["tokens"], kv[0]))[:12]:
        entry = {"model": mid, "provider": mst["provider"], "bySource": {}}
        for bk in ("all", "main", "sub", "aux"):
            if bk in mst["b"]:
                entry["bySource"][bk] = _bucket_out(mst["b"][bk])
        base = entry["bySource"]["all"]
        entry["tokens"] = base["tokens"]
        entry["requests"] = base["requests"]
        entry["avgTps"] = base["tps"]
        entry["costUsd"] = base["costUsd"]
        models_list.append(entry)

    return {
        "ok": True,
        "session": {
            "id": session_id,
            "title": srow["title"] if srow else "",
            "directory": srow["directory"] if srow else "",
            "createdAt": srow["time_created"] if srow else None,
            "updatedAt": srow["time_updated"] if srow else None,
            "addLines": int(srow["add_lines"]) if srow else 0,
            "delLines": int(srow["del_lines"]) if srow else 0,
            "filesChanged": int(srow["files_changed"]) if srow else 0,
        },
        "kpi": {
            "turns": turn_count,
            "steps": len(steps),
            "skillLoads": sum(x["count"] for x in skill_loads.values()),
            "answers": answers,
            "contextEvents": ctx_events,
            "toolCalls": max(tot_tool_calls, tool_exec_count),
            "toolErrors": tot_tool_errs,
            "inputTokens": tot_inp,
            "bareInputTokens": bare_inp,
            "outputTokens": tot_out,
            "reasoningTokens": tot_reas,
            "cacheReadTokens": tot_cr,
            "cacheCreationTokens": tot_cw,
            "billedTokens": tot_inp + tot_out,
            "cacheHitRate": cache_hit,
            "tps": sess_tps,
            "costUsd": round(tot_cost, 8),
            "fx": fx,
            "perModelCost": per_model,
        },
        "inputOutput": io_counts,
        "skillLoadsList": sorted(skill_loads.values(), key=lambda x: x["count"], reverse=True)[:12],
        "commandPrograms": [{"program": k, "count": v} for k, v in sorted(cmd_progs.items(), key=lambda kv: kv[1], reverse=True)[:12]],
        "fleet": {
            "self": {"tokens": tot_inp + tot_out, "costUsd": round(tot_cost, 6), "tps": sess_tps},
            "subagents": subagents,
        },
        "models": models_list,
        "tokenBreakdown": token_breakdown,
        "tokenBreakdownBasis": basis,
        "tokenSplit": _token_split(tot_inp, tot_out, tot_reas, tot_cr, tot_cw),
        "timing": timing,
        "split": {k: _bucket_out(v) for k, v in src_b.items()},
        "errors": _error_summary("session_id=?", (session_id,), con),
        "toolQuality": _tool_quality("session_id=?", (session_id,), con),
        "compactions": compactions[-50:],
        "turns": turns,
        "capture": cap_meta,
        "tools": tools,
        "steps": steps[-1000:],   # 超长会话限幅：kpi.steps 仍是总数，step 序号不重编
    }


def session_browser_json(con, session_id, limit=80, offset=0, turn_id=None, before=None):
    """Phase 3: 上下文浏览器（消息、推理、工具参数与结果、TPS、文件活动、命令执行、事件与可选抓包）。

    分页默认最新在前（order=desc）：首页取最新 limit 条，「加载更多」带 before 游标
    （上一页最老一条的 sequence/time_created/id 三元组，行值比较）取更老的一页，流式
    新增消息不会让已加载的页错位；给 turn_id 时只取该轮的消息并按时间正序（order=asc）：
    从该轮的用户消息起到下一轮用户消息之前。"""
    if not session_id:
        return {"ok": False, "error": "missing session_id"}
    limit = max(1, min(int(limit or 80), 300))
    offset = max(0, int(offset or 0))

    msg_where = "session_id=?"
    msg_params = [session_id]
    order = "DESC"
    if turn_id:
        def _msg_time(mid):
            if not mid:
                return None
            try:
                r = con.execute("SELECT time_created FROM message WHERE id=?", (mid,)).fetchone()
                return int(r[0]) if r and r[0] else None
            except sqlite3.Error:
                return None
        try:
            keys = {r[1] for r in con.execute("PRAGMA table_info(turn_usage)").fetchall()}
            sel = "started_at" + (", user_message_id" if "user_message_id" in keys else "")
            trow = con.execute(f"SELECT {sel} FROM turn_usage WHERE session_id=? AND turn_id=?", (session_id, turn_id)).fetchone()
        except sqlite3.Error:
            trow = None
        if not trow or not trow["started_at"]:
            return {"ok": False, "error": "turn_not_found"}
        t0 = _msg_time(trow["user_message_id"]) if "user_message_id" in keys else None
        if not t0:
            t0 = int(trow["started_at"])
        try:
            nrow = con.execute(
                f"SELECT {sel} FROM turn_usage WHERE session_id=? AND started_at > ? "
                "ORDER BY started_at ASC LIMIT 1", (session_id, int(trow["started_at"])),
            ).fetchone()
        except sqlite3.Error:
            nrow = None
        t1 = None
        if nrow:
            t1 = (_msg_time(nrow["user_message_id"]) if "user_message_id" in keys else None) or int(nrow["started_at"])
        msg_where = "session_id=? AND time_created >= ?" + (" AND time_created < ?" if t1 is not None else "")
        msg_params = [session_id, t0] + ([t1] if t1 is not None else [])
        order = "ASC"
    elif isinstance(before, dict) and before.get("s") is not None:
        # 游标翻页：与下方 ORDER BY 同键（sequence, time_created, id）做行值比较
        try:
            cur = (int(before.get("s") or 0), int(before.get("t") or 0), str(before.get("id") or ""))
        except (TypeError, ValueError):
            return {"ok": False, "error": "invalid_before"}
        msg_where = "session_id=? AND (coalesce(sequence,0), time_created, id) < (?, ?, ?)"
        msg_params = [session_id] + list(cur)

    total_msgs = 0
    msgs = []
    try:
        c_row = con.execute(f"SELECT count(*) FROM message WHERE {msg_where}", msg_params).fetchone()
        total_msgs = int(c_row[0]) if c_row else 0
        mrows = con.execute(
            f"SELECT id, time_created, data, sequence FROM message WHERE {msg_where} "
            f"ORDER BY coalesce(sequence, 0) {order}, time_created {order}, id {order} LIMIT ? OFFSET ?",
            msg_params + [limit, offset],
        ).fetchall()
    except sqlite3.Error:
        mrows = []

    # Map assistant_message_id -> model_usage TPS/timing
    msg_metrics = {}
    try:
        for mr in con.execute(
            "SELECT assistant_message_id, coalesce(input_tokens,0) AS inp, "
            "coalesce(cache_read_input_tokens,0) AS cr, "
            "coalesce(output_tokens,0) AS outp, "
            "coalesce(duration_ms,0) AS dur, coalesce(time_to_first_token_ms,0) AS ttft "
            "FROM model_usage WHERE session_id=? AND assistant_message_id IS NOT NULL",
            (session_id,),
        ):
            amid = mr["assistant_message_id"]
            if amid:
                msg_metrics[amid] = {
                    "tps": _row_tps(int(mr["outp"]), int(mr["dur"]), int(mr["ttft"])),
                    "durationMs": int(mr["dur"]),
                    "ttftMs": int(mr["ttft"]),
                    "outputTokens": int(mr["outp"]),
                    "inputTokens": int(mr["inp"]),
                    "cacheReadTokens": int(mr["cr"]),
                }
    except sqlite3.Error:
        pass

    msg_ids = [r["id"] for r in mrows]
    parts_by_msg = {}
    file_ops = {}
    cmd_execs = []
    events = []

    if msg_ids:
        placeholders = ",".join("?" for _ in msg_ids)
        try:
            prows = con.execute(
                f"SELECT id, message_id, time_created, data, sequence FROM part "
                f"WHERE session_id=? AND message_id IN ({placeholders}) "
                f"ORDER BY coalesce(sequence,0) ASC, time_created ASC",
                [session_id] + msg_ids,
            ).fetchall()
        except sqlite3.Error:
            prows = []
        for pr in prows:
            pdata = _safe_json_loads(pr["data"]) or {}
            ptype = pdata.get("type") or "unknown"
            item = {"id": pr["id"], "type": ptype, "time": pr["time_created"]}
            if ptype in ("text", "reasoning"):
                txt = pdata.get("text") or ""
                item["text"] = txt
                item["chars"] = len(txt)
                item["estTokens"] = max(1, round(len(txt) / 4)) if txt else 0
            elif ptype == "tool":
                st = pdata.get("state") if isinstance(pdata.get("state"), dict) else {}
                tname = pdata.get("tool") or "unknown"
                tinp = st.get("input")
                tout = st.get("output")
                terr = st.get("error")
                tstat = st.get("status") or ""
                inp_s = json.dumps(tinp, ensure_ascii=False) if isinstance(tinp, (dict, list)) else str(tinp or "")
                out_s = json.dumps(tout, ensure_ascii=False) if isinstance(tout, (dict, list)) else str(tout or "")
                item["toolName"] = tname
                item["callId"] = pdata.get("callID") or ""
                item["status"] = tstat
                item["input"] = inp_s[:12000]
                item["output"] = out_s[:16000]
                item["error"] = str(terr or "")[:4000]
                item["estTokens"] = max(1, round((len(inp_s) + len(out_s)) / 4)) if (inp_s or out_s) else 0
                fpath = ""
                if isinstance(tinp, dict):
                    fpath = tinp.get("file_path") or tinp.get("path") or tinp.get("filePath") or tinp.get("target_file") or ""
                low_t = tname.lower()
                if fpath and isinstance(fpath, str):
                    op_kind = "write" if any(k in low_t for k in ("write", "edit", "replace", "patch")) else ("search" if any(k in low_t for k in ("grep", "glob", "find", "search")) else "read")
                    fo = file_ops.setdefault(fpath, {"path": fpath, "read": 0, "write": 0, "search": 0})
                    fo[op_kind] += 1
                is_cmd = low_t in ("bash", "run_command", "exec", "shell", "terminal") or (isinstance(tinp, dict) and ("command" in tinp or "CommandLine" in tinp))
                item["cat"] = "command" if is_cmd else ("file" if fpath else "")
                if is_cmd:
                    cmd_str = ""
                    if isinstance(tinp, dict):
                        cmd_str = tinp.get("command") or tinp.get("CommandLine") or ""
                    if cmd_str:
                        cmd_execs.append({
                            "command": str(cmd_str)[:500],
                            "status": tstat or ("error" if terr else "completed"),
                            "time": pr["time_created"],
                        })
            elif ptype == "file":
                item["mime"] = pdata.get("mime") or ""
                item["url"] = pdata.get("url") or ""
            elif ptype == "timeline":
                item["timelineType"] = pdata.get("timelineType") or ""
                item["status"] = pdata.get("status") or ""
                events.append({
                    "kind": pdata.get("timelineType") or "timeline",
                    "status": pdata.get("status") or "",
                    "time": pr["time_created"],
                })
            elif ptype == "compaction":
                item["compaction"] = _compaction_row(pdata, pr["time_created"])
                events.append({"kind": "context_compaction", "status": "done", "time": pr["time_created"],
                               "compaction": item["compaction"]})
            elif ptype == "step-finish":
                item["reason"] = pdata.get("reason") or ""
                item["tokens"] = pdata.get("tokens")
            parts_by_msg.setdefault(pr["message_id"], []).append(item)

    for r in mrows:
        mdata = _safe_json_loads(r["data"]) or {}
        mm = msg_metrics.get(r["id"])
        msgs.append({
            "id": r["id"],
            "sequence": r["sequence"],
            "role": mdata.get("role") or "unknown",
            "modelId": mdata.get("modelId") or (mdata.get("modelSelection") or {}).get("modelId") or "",
            "time": r["time_created"],
            "tps": mm["tps"] if mm else 0.0,
            "durationMs": mm["durationMs"] if mm else 0,
            "ttftMs": mm["ttftMs"] if mm else 0,
            "inputTokens": mm["inputTokens"] if mm else 0,
            "cacheReadTokens": mm["cacheReadTokens"] if mm else 0,
            "outputTokens": mm["outputTokens"] if mm else 0,
            "parts": parts_by_msg.get(r["id"], []),
        })

    captured = _read_req_capture(session_id, con)

    return {
        "ok": True,
        "sessionId": session_id,
        "order": "desc" if order == "DESC" else "asc",
        "turnId": turn_id or "",
        "cursor": (lambda m: {"s": m["sequence"] or 0, "t": m["time"], "id": m["id"]} if m and order == "DESC" else None)(msgs[-1] if msgs else None),
        "totalMessages": total_msgs,
        "hasMore": offset + len(msgs) < total_msgs,
        "offset": offset,
        "limit": limit,
        "messages": msgs,
        "fileActivity": sorted(file_ops.values(), key=lambda x: x["read"] + x["write"] + x["search"], reverse=True)[:100],
        "commands": cmd_execs[:100],
        "events": events,
        "capturedRequests": captured,
    }


def insights_json(con, days=7):
    """Phase 4: 跨会话上下文洞察总览（高性能单次遍历 + 完整 dsh-context 指标 + TPS）。"""
    is_all = (days == 0 or days is None)
    days = 0 if is_all else max(1, min(int(days), 365))
    now_dt = datetime.now()
    kpi_start_ms = 0 if is_all else _epoch_ms(_day_start() - timedelta(days=days - 1))
    heat_start_ms = _epoch_ms(_day_start() - timedelta(days=55))
    query_start_ms = 0 if is_all else min(kpi_start_ms, heat_start_ms)

    mrows = []
    try:
        mu_cols = {r[1] for r in con.execute("PRAGMA table_info(model_usage)").fetchall()}
        s_cols = {r[1] for r in con.execute("PRAGMA table_info(session)").fetchall()}
        reas_sel = "coalesce(m.reasoning_tokens, 0) AS reas" if "reasoning_tokens" in mu_cols else "0 AS reas"
        err_sel = "coalesce(m.error_type,'')" if "error_type" in mu_cols else "''"
        arch_sel = "s.time_archived" if "time_archived" in s_cols else "NULL AS time_archived"
        mrows = con.execute(
            "SELECT m.session_id, m.provider_id, m.model_id, "
            "coalesce(m.completed_at, m.started_at, 0) AS ts, "
            "coalesce(m.duration_ms, 0) AS duration_ms, "
            "coalesce(m.time_to_first_token_ms, 0) AS ttft_ms, "
            "coalesce(m.input_tokens, 0) AS inp, coalesce(m.output_tokens, 0) AS outp, "
            f"{reas_sel}, "
            "coalesce(m.cache_creation_input_tokens, 0) AS cw, "
            "coalesce(m.cache_read_input_tokens, 0) AS cr, "
            "coalesce(m.tool_call_count, 0) AS tool_calls, "
            f"m.turn_id, s.title, s.directory, s.time_created, s.time_updated, {arch_sel}, "
            f"{err_sel} AS et, m.query_source "
            "FROM model_usage m LEFT JOIN session s ON s.id = m.session_id "
            "WHERE coalesce(m.completed_at, m.started_at, 0) >= ? "
            "ORDER BY ts DESC",
            (query_start_ms,),
        ).fetchall()
    except sqlite3.Error:
        mrows = []

    daily_map = {}
    heat_map = {}
    sess_map = {}
    model_map = {}
    src_b = {}   # 来源桶：main / sub / aux / all（主/子代理拆分）
    src_sess = {}
    kpi_sessions = set()
    archived_sessions = set()
    kpi_turns = set()
    kpi_reqs = kpi_inp = kpi_out = kpi_reas = kpi_cr = kpi_cw = kpi_dur = kpi_gen_ms = kpi_ttft_ms = kpi_tools = 0
    kpi_ttft_n = 0
    kpi_cost = 0.0

    for r in mrows:
        ts = int(r["ts"] or 0)
        if ts <= 0:
            continue
        day_str = datetime.fromtimestamp(ts / 1000.0).strftime("%Y-%m-%d")
        inp, outp, reas, cr, cw = int(r["inp"]), int(r["outp"]), int(r["reas"]), int(r["cr"]), int(r["cw"])
        billed = inp + outp
        sid = r["session_id"] or ""
        mid = r["model_id"] or "unknown"
        pid = r["provider_id"] or ""
        src_key = _src_bucket(r["query_source"] or "")
        et = str(r["et"] or "")

        if ts >= heat_start_ms:
            hm = heat_map.setdefault(day_str, {"date": day_str, "tokens": 0, "sessions": set(), "out": 0, "genMs": 0})
            hm["tokens"] += billed
            if sid:
                hm["sessions"].add(sid)
            dur_h = int(r["duration_ms"] or 0)
            ttft_h = int(r["ttft_ms"] or 0)
            gen_h = dur_h - ttft_h if (dur_h > ttft_h and ttft_h > 0) else dur_h
            if outp > 0 and gen_h > 0:
                hm["out"] += outp
                hm["genMs"] += gen_h

        if ts >= kpi_start_ms:
            rc = _row_cost_usd(mid, pid, inp, outp, cr, cw)
            dur = int(r["duration_ms"] or 0)
            ttft = int(r["ttft_ms"] or 0)
            gen_ms = dur - ttft if (dur > ttft and ttft > 0) else dur
            for bk in (src_key, "all"):
                _bump(src_b.setdefault(bk, _new_bucket()), inp, outp, reas, cr, cw, gen_ms, dur, ttft, rc,
                      int(r["tool_calls"] or 0))
            if sid:
                src_sess.setdefault(src_key, set()).add(sid)
                src_sess.setdefault("all", set()).add(sid)

            kpi_reqs += 1
            kpi_inp += inp
            kpi_out += outp
            kpi_reas += reas
            kpi_cr += cr
            kpi_cw += cw
            kpi_dur += dur
            kpi_gen_ms += gen_ms
            kpi_ttft_ms += ttft
            if ttft > 0:
                kpi_ttft_n += 1
            kpi_tools += int(r["tool_calls"] or 0)
            kpi_cost += rc
            if sid:
                kpi_sessions.add(sid)
                if r["time_archived"]:
                    archived_sessions.add(sid)
            if r["turn_id"]:
                kpi_turns.add((sid, r["turn_id"]))

            dm = daily_map.setdefault(day_str, {"date": day_str, "tokens": 0, "costUsd": 0.0, "requests": 0, "sessions": set(),
                                                "mainTokens": 0, "subTokens": 0, "mainCost": 0.0, "subCost": 0.0,
                                                "errors": 0, "rateLimited": 0})
            dm["tokens"] += billed
            dm["costUsd"] += rc
            dm["mainCost"] += rc if src_key == "main" else 0.0
            dm["subCost"] += rc if src_key == "sub" else 0.0
            dm["requests"] += 1
            dm["mainTokens"] += billed if src_key == "main" else 0
            dm["subTokens"] += billed if src_key == "sub" else 0
            if et:
                dm["errors"] += 1
                if et == "rate_limited":
                    dm["rateLimited"] += 1
            if sid:
                dm["sessions"].add(sid)

            mm = model_map.setdefault(mid, {"modelId": mid, "providerId": pid, "b": {}})
            for bk in (src_key, "all"):
                _bump(mm["b"].setdefault(bk, _new_bucket()), inp, outp, reas, cr, cw, gen_ms, dur, ttft, rc,
                      int(r["tool_calls"] or 0))

            if sid:
                sm = sess_map.get(sid)
                if sm is None:
                    sm = {
                        "id": sid,
                        "title": r["title"] or "",
                        "directory": r["directory"] or "",
                        "archived": bool(r["time_archived"]),
                        "createdAt": int(r["time_created"] or 0),
                        "endTime": int(r["time_updated"] or 0),
                        "updatedAt": ts,
                        "turns": set(),
                        "steps": 0,
                        "requests": 0,
                        "tokens": 0,
                        "outTokens": 0,
                        "genMs": 0,
                        "costUsd": 0.0,
                        "lastContext": inp + outp,
                        "models": set(),
                    }
                    sess_map[sid] = sm
                sm["steps"] += 1
                sm["requests"] += 1
                sm["tokens"] += billed
                sm["outTokens"] += outp
                sm["genMs"] += gen_ms
                sm["costUsd"] += rc
                if r["turn_id"]:
                    sm["turns"].add(r["turn_id"])
                if ts > sm["updatedAt"]:
                    sm["updatedAt"] = ts
                    sm["lastContext"] = inp + outp
                if mid:
                    sm["models"].add(mid)

    top_tools = []
    tot_tool_ms = 0
    tot_tool_cnt = 0
    try:
        trows = con.execute(
            "SELECT tool_name, count(*) AS cnt, "
            "sum(CASE WHEN status IN ('error','failed') OR coalesce(nullif(exit_code,''),0)!=0 THEN 1 ELSE 0 END) AS errs, "
            "sum(coalesce(duration_ms,0)) AS dur_ms, "
            "max(coalesce(completed_at, started_at, 0)) AS last_at "
            "FROM tool_usage WHERE coalesce(completed_at, started_at, 0) >= ? "
            "GROUP BY tool_name ORDER BY cnt DESC LIMIT 15",
            (kpi_start_ms,),
        ).fetchall()
        for tr in trows:
            cnt = int(tr["cnt"] or 0)
            dms = int(tr["dur_ms"] or 0)
            tot_tool_cnt += cnt
            tot_tool_ms += dms
            top_tools.append({
                "name": tr["tool_name"] or "unknown",
                "count": cnt,
                "errors": int(tr["errs"] or 0),
                "avgDurationMs": round(dms / cnt) if cnt > 0 else 0,
                "lastAt": int(tr["last_at"] or 0),
            })
    except sqlite3.Error:
        pass

    # Recent skills & programs (bounded scan of recent tool parts in window)
    top_skills = []
    top_programs = []
    try:
        s_map = {}
        p_map = {}
        for pr in con.execute(
            "SELECT data, time_created FROM part ORDER BY rowid DESC LIMIT 3000"
        ):
            ts_p = int(pr["time_created"] or 0)
            if ts_p < kpi_start_ms:
                continue
            pd = _safe_json_loads(pr["data"]) or {}
            if pd.get("type") != "tool":
                continue
            tname = str(pd.get("tool") or "")
            low_t = tname.lower()
            st = pd.get("state") if isinstance(pd.get("state"), dict) else {}
            tinp = st.get("input")
            if low_t == "skill" and isinstance(tinp, dict):
                sk = str(tinp.get("skill") or tinp.get("name") or "skill")
                se = s_map.setdefault(sk, {"name": sk, "count": 0, "lastAt": 0})
                se["count"] += 1
                if ts_p > se["lastAt"]:
                    se["lastAt"] = ts_p
            elif (low_t in ("bash", "run_command", "exec", "shell", "terminal") or (isinstance(tinp, dict) and ("command" in tinp or "CommandLine" in tinp))) and isinstance(tinp, dict):
                cmd_s = str(tinp.get("command") or tinp.get("CommandLine") or "").strip()
                if cmd_s:
                    prog = _command_program(cmd_s)
                    if prog:
                        pe = p_map.setdefault(prog, {"name": prog, "count": 0, "lastAt": 0})
                        pe["count"] += 1
                        if ts_p > pe["lastAt"]:
                            pe["lastAt"] = ts_p
        top_skills = sorted(s_map.values(), key=lambda x: x["count"], reverse=True)[:12]
        top_programs = sorted(p_map.values(), key=lambda x: x["count"], reverse=True)[:12]
    except sqlite3.Error:
        pass

    fx = _current_fx()
    cache_hit = round((kpi_cr / kpi_inp) * 100.0, 2) if kpi_inp > 0 else 0.0
    global_tps = round(kpi_out / (kpi_gen_ms / 1000.0), 1) if (kpi_out > 0 and kpi_gen_ms > 0) else 0.0

    daily_span = 7 if (is_all or days <= 7) else min(days, 14)
    daily_list = []
    for i in range(daily_span - 1, -1, -1):
        d = (now_dt - timedelta(days=i)).strftime("%Y-%m-%d")
        dm = daily_map.get(d)
        daily_list.append({
            "date": d,
            "tokens": dm["tokens"] if dm else 0,
            "costUsd": round(dm["costUsd"], 6) if dm else 0.0,
            "requests": dm["requests"] if dm else 0,
            "sessions": len(dm["sessions"]) if dm else 0,
            "mainTokens": dm["mainTokens"] if dm else 0,
            "subTokens": dm["subTokens"] if dm else 0,
            "mainCostUsd": round(dm["mainCost"], 6) if dm else 0.0,
            "subCostUsd": round(dm["subCost"], 6) if dm else 0.0,
            "errors": dm["errors"] if dm else 0,
            "rateLimited": dm["rateLimited"] if dm else 0,
        })

    heatmap_list = []
    for i in range(55, -1, -1):
        d = (now_dt - timedelta(days=i)).strftime("%Y-%m-%d")
        hm = heat_map.get(d)
        heatmap_list.append({
            "date": d,
            "tokens": hm["tokens"] if hm else 0,
            "sessions": len(hm["sessions"]) if hm else 0,
            "avgTps": _rated_tps(hm["out"], hm["genMs"]) if hm else 0,
        })

    top_models = []
    for mm in sorted(model_map.values(), key=lambda x: -x["b"].get("all", _new_bucket())["tokens"])[:12]:
        entry = {"modelId": mm["modelId"], "providerId": mm["providerId"], "bySource": {}}
        for bk in ("all", "main", "sub", "aux"):
            if bk in mm["b"]:
                entry["bySource"][bk] = _bucket_out(mm["b"][bk])
        base = entry["bySource"]["all"]
        entry["requests"] = base["requests"]
        entry["tokens"] = base["tokens"]
        entry["avgTps"] = base["tps"]
        entry["costUsd"] = base["costUsd"]
        top_models.append(entry)

    sessions_list = []
    for sm in sorted(sess_map.values(), key=lambda x: x["updatedAt"], reverse=True)[:100]:
        stps = round(sm["outTokens"] / (sm["genMs"] / 1000.0), 1) if (sm["outTokens"] > 0 and sm["genMs"] > 0) else 0.0
        sessions_list.append({
            "id": sm["id"],
            "title": sm["title"] or sm["id"][:14],
            "directory": sm["directory"],
            "archived": sm["archived"],
            "createdAt": sm["createdAt"],
            "endTime": sm["endTime"],
            "updatedAt": sm["updatedAt"],
            "turns": len(sm["turns"]),
            "steps": sm["steps"],
            "requests": sm["requests"],
            "tokens": sm["tokens"],
            "costUsd": round(sm["costUsd"], 6),
            "tps": stps,
            "lastContext": sm["lastContext"],
            "models": sorted(sm["models"]),
        })

    # 8 分类 token 构成：思考与回复是实测值；其余六类库内没有，只能估算——system 与工具
    # schema 有抓包时按抓到的真实内容均摊到每次请求（basis=capture），否则按固定比例
    # （basis=ratio）；用户消息/注入/技能/工具结果按 2:8:4:73 分摊剩余输入。
    cap = _capture_baseline()
    if cap and cap["systemTokens"]:
        basis = "capture"
        sys_tok, schema_tok = cap["systemTokens"] * kpi_reqs, cap["toolsTokens"] * kpi_reqs
    else:
        basis = "ratio"
        sys_tok, schema_tok = round(kpi_inp * 0.03), round(kpi_inp * 0.10)
    ans_tok = max(0, kpi_out - kpi_reas)
    rest = max(0, kpi_inp - sys_tok - schema_tok)
    token_breakdown = [
        {"id": "systemPrompt", "tokens": round(sys_tok)},
        {"id": "toolSchemas", "tokens": round(schema_tok)},
        {"id": "userMessages", "tokens": round(rest * 2 / 87)},
        {"id": "injectedContext", "tokens": round(rest * 8 / 87)},
        {"id": "skillInjections", "tokens": round(rest * 4 / 87)},
        {"id": "toolCalls", "tokens": round(rest * 73 / 87)},
        {"id": "reasoning", "tokens": kpi_reas},
        {"id": "answers", "tokens": ans_tok},
    ]
    # Timing：全部实测。每行 dur = ttft + gen（无首字的行 gen=dur），三者相加即总活跃时长。
    timing_breakdown = {
        "ttftMs": kpi_ttft_ms,
        "genMs": kpi_gen_ms,
        "toolRunsMs": tot_tool_ms,
        "modelMs": kpi_dur,
        "avgTtftMs": round(kpi_ttft_ms / kpi_ttft_n) if kpi_ttft_n > 0 else 0,
    }

    # 真实压缩记录（窗口内全量，压缩是低频事件）
    compactions = []
    try:
        for crow in con.execute(
            "SELECT data, time_created FROM part WHERE time_created >= ? "
            "AND json_extract(data,'$.type')='compaction' ORDER BY time_created DESC", (kpi_start_ms,),
        ).fetchall():
            pd = _safe_json_loads(crow["data"]) or {}
            if isinstance(pd, dict) and pd.get("type") == "compaction":
                compactions.append(_compaction_row(pd, int(crow["time_created"] or 0)))
    except sqlite3.Error:
        pass
    cuts = [1 - c["postTokens"] / c["preTokens"] for c in compactions
            if c["preTokens"] > 0 and 0 < c["postTokens"] <= c["preTokens"]]
    compaction_health = {
        "count": len(compactions),
        "willRetrigger": sum(1 for c in compactions if c["willRetrigger"]),
        "avgReductionPct": round(sum(cuts) / len(cuts) * 100, 1) if cuts else 0.0,
        "latest": compactions[0] if compactions else None,
    }
    scope_where = "coalesce(completed_at, started_at, 0) >= ?"

    return {
        "ok": True,
        "days": days,
        "kpi": {
            "sessions": len(kpi_sessions),
            "archivedSessions": len(archived_sessions),
            "turns": len(kpi_turns),
            "requests": kpi_reqs,
            "billedTokens": kpi_inp + kpi_out,
            "inputTokens": kpi_inp,
            "outputTokens": kpi_out,
            "cacheReadTokens": kpi_cr,
            "cacheHitRate": cache_hit,
            "costUsd": round(kpi_cost, 6),
            "fx": fx,
            "toolCalls": max(kpi_tools, tot_tool_cnt),
            "toolDurationMs": tot_tool_ms,
            "activeDurationMs": kpi_dur + tot_tool_ms,
            "modelCalls": kpi_reqs,
            "tps": global_tps,
        },
        "tokenBreakdown": token_breakdown,
        "tokenBreakdownBasis": basis,
        "tokenSplit": _token_split(kpi_inp, kpi_out, kpi_reas, kpi_cr, kpi_cw),
        "timingBreakdown": timing_breakdown,
        "split": {k: dict(_bucket_out(v), sessions=len(src_sess.get(k, ()))) for k, v in src_b.items()},
        "errors": _error_summary(scope_where, (kpi_start_ms,), con),
        "toolQuality": _tool_quality(scope_where, (kpi_start_ms,), con),
        "compactions": compactions[:50],
        "compactionHealth": compaction_health,
        "capture": cap,
        "daily": daily_list,
        "heatmap": heatmap_list,
        "topSkills": top_skills,
        "topTools": top_tools,
        "topPrograms": top_programs,
        "topModels": top_models,
        "sessions": sessions_list,
    }


def render_today(con):
    if host_of(con) == HOST_WORKBUDDY:
        return wb_render_today(con)
    today = range_usage(con, _epoch_ms(_day_start()), _epoch_ms(_day_start() + timedelta(days=1)))
    head = L(f"■ 今日 ({datetime.now():%Y-%m-%d %a})", f"■ Today ({datetime.now():%Y-%m-%d %a})")
    row = L(f"  {today[0]} 次请求  input {fmt(today[1])} (cache read {fmt(today[3])})  "
            f"output {fmt(today[2])}  合计 {fmt(today[4])}",
            f"  {today[0]} requests  input {fmt(today[1])} (cache read {fmt(today[3])})  "
            f"output {fmt(today[2])}  total {fmt(today[4])}")
    return head + "\n" + row


# ---------- 本机工具 / MCP 调用记录账本 ----------
#
# 「工具调用」「ZCode MCP」详情弹框的本机账本数据层：只读直查宿主 tool_usage /
# session / turn_usage，与套餐额度链互不推导；billing 恒 unverified，本机次数绝不
# 标成「已扣额度」。入口 `python3 zusage.py tool-usage '<json>'`：stdout 恒一行契约
# JSON（UTF-8、紧凑分隔、ensure_ascii=False），退出码 0 表示已输出契约（含 ok:false），
# 参数缺失/不可解析才非 0。分类注册表是精确名单（§5.4），第三方同名插件绝不计官方。

_TOOL_CATEGORY_VERSION = 1
_TOOL_KINDS = ("tool", "mcp")
_TOOL_VIEWS = ("capabilities", "records", "summary", "ranking", "trend")
_TOOL_LIMITS = (20, 50, 100)
_TOOL_REQUEST_MAX_BYTES = 4096
_TOOL_Q_MAX = 120
_TOOL_RANGE_MAX_MS = 400 * 86400000        # 非趋势视图的查询跨度上限
_TOOL_IN_CHUNK = 200                         # IN 列表分块大小（同 _tool_session_map），工具名极多时不撞 SQLite 绑定参数上限
_TOOL_TREND_CLAMP_MS = 62 * 86400000       # 趋势范围超过 62 天截到最近 30 天
_TOOL_TREND_WINDOW_MS = 30 * 86400000
_TOOL_TREND_HOUR_MAX_MS = 36 * 3600000     # ≤36h 用自然小时桶，其余自然日
_TOOL_CHAIN_DEPTH = 16                     # 父链深度上限（§5.5 环与深度守卫）

# kind=tool 注册表：只认精确名 / 声明前缀，其余工具名（Bash / Read …）不进该账本。
_TOOL_CATS_TOOL = (
    {"id": "search-prime", "zh": "联网搜索", "en": "Web search", "cls": "official",
     "names": ("WebSearch",), "prefixes": ()},
    {"id": "web-reader", "zh": "网页读取", "en": "Web reader", "cls": "official",
     "names": ("webReader",), "prefixes": ()},
    {"id": "zread", "zh": "开源仓库", "en": "Repo reader", "cls": "candidate",
     "names": ("zread", "Zread", "web_zread"), "prefixes": ("mcp__zread__",)},
    {"id": "candidate", "zh": "待确认候选", "en": "Unverified", "cls": "candidate",
     "names": ("analyze_image", "web_search", "web_fetch", "search_prime", "search-prime"),
     "prefixes": ()},
)
# kind=mcp 官方命名空间（精确整段相等，来自官方 manifest auth.type=zcode_official）。
_MCP_OFFICIAL_NS = (
    ("image-generation", "plugin_image-generation_image_generation", "stdio"),
    ("video-generation", "plugin_video-generation_video_generation", "stdio"),
    ("happyhorse-video", "plugin_happyhorse-video_happyhorse_video", "stdio"),
    ("image-search", "plugin_image-search_image_search", "http"),
    ("image-search", "plugin_document-skills_image_search", "http"),
    ("zcode-site", "plugin_zcode-site_sites", "stdio"),
)
# 官方服务名标记：命名空间含这些标记（段边界）但整段不在名单 → candidate，不是官方。
_MCP_SERVER_MARKERS = ("image_generation", "video_generation", "happyhorse_video",
                       "image_search", "sites")
_TOOL_COLS = {
    "tool_usage": frozenset(("id", "session_id", "turn_id", "tool_call_id", "tool_name",
                             "status", "started_at", "duration_ms")),
    "session": frozenset(("id", "parent_id", "directory", "title", "task_type")),
    "turn_usage": frozenset(("session_id", "turn_id", "started_at")),
}
_TOOL_OFFICIAL_FIELD = {"official": "verified", "candidate": "candidate", "other": "not-official"}


def _tool_is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _tool_like_escape(text):
    """LIKE 模式转义（配 ESCAPE '\\'）：% _ \\ 都按字面量匹配。"""
    return str(text).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _tool_mcp_namespace(name):
    """mcp__<namespace>__<tool> 的 namespace 段；无第二段时整段余串即命名空间。"""
    rest = name[5:] if name.startswith("mcp__") else None
    if rest is None:
        return None
    i = rest.find("__")
    return rest[:i] if i >= 0 else rest


def _tool_classify(kind, name):
    """(categoryId, cls)。kind=tool 只认注册表；kind=mcp 先整段等值，再服务名边界
    匹配降 candidate，其余 mcp__* 归 other（第三方同名插件绝不判官方）。"""
    if kind == "tool":
        for cat in _TOOL_CATS_TOOL:
            if name in cat["names"]:
                return cat["id"], cat["cls"]
            for p in cat["prefixes"]:
                if name.startswith(p):
                    return cat["id"], cat["cls"]
        return None, None
    ns = _tool_mcp_namespace(name)
    for cat_id, reg_ns, _tx in _MCP_OFFICIAL_NS:
        if ns == reg_ns:
            return cat_id, "official"
    text = ns or ""
    for marker in _MCP_SERVER_MARKERS:
        idx = text.find(marker)
        while idx >= 0:
            if idx == 0 or text[idx - 1] in "_-":
                return "candidate", "candidate"
            idx = text.find(marker, idx + 1)
    return "other", "other"


def _tool_transport(kind, name):
    if kind != "mcp":
        return "unknown"
    ns = _tool_mcp_namespace(name)
    for _cid, reg_ns, tx in _MCP_OFFICIAL_NS:
        if ns == reg_ns:
            return tx
    return "unknown"


def _tool_categories(kind):
    if kind == "tool":
        core = [{"id": c["id"], "zh": c["zh"], "en": c["en"], "cls": c["cls"]}
                for c in _TOOL_CATS_TOOL]
    else:
        core = [
            {"id": "image-generation", "zh": "AI 生图", "en": "AI image", "cls": "official"},
            {"id": "video-generation", "zh": "AI 生视频", "en": "AI video", "cls": "official"},
            {"id": "happyhorse-video", "zh": "HappyHorse 视频", "en": "HappyHorse video", "cls": "official"},
            {"id": "image-search", "zh": "官方搜图", "en": "Image search", "cls": "official"},
            {"id": "zcode-site", "zh": "站点部署", "en": "Site deploy", "cls": "official"},
            {"id": "candidate", "zh": "待确认候选", "en": "Unverified", "cls": "candidate"},
            {"id": "other", "zh": "其他 MCP", "en": "Other MCP", "cls": "other"},
        ]
    return core


def _tool_kind_where(kind, alias="t"):
    """kind 过滤：tool 只进注册表名字，mcp 只进 mcp__ 前缀（ESCAPE 后下划线是字面量）。"""
    col = (alias + ".tool_name") if alias else "tool_name"
    if kind == "tool":
        names, prefixes = [], []
        for cat in _TOOL_CATS_TOOL:
            names.extend(cat["names"])
            prefixes.extend(cat["prefixes"])
        parts = [col + " IN (" + ",".join("?" * len(names)) + ")"]
        params = list(names)
        for p in prefixes:
            parts.append(col + " LIKE ? ESCAPE '\\'")
            params.append(_tool_like_escape(p) + "%")
        return "(" + " OR ".join(parts) + ")", params
    return "(" + col + " LIKE 'mcp\\_\\_%' ESCAPE '\\')", []


def _tool_usage_parse(req):
    """§5.2 请求校验。返回 (norm, None) 或 (None, "bad_request")；未知字段/错类型/
    越界枚举一律 bad_request，绝不猜。"""
    if not isinstance(req, dict):
        return None, "bad_request"
    allowed = {"v", "kind", "view", "fromMs", "toMs", "q", "category", "status", "agent",
               "session", "project", "official", "limit", "cursor", "dim", "merge",
               "offset", "rankLimit"}
    for key in req:
        if key not in allowed:
            return None, "bad_request"
    if not _tool_is_int(req.get("v", 1)) or req.get("v", 1) != 1:
        return None, "bad_request"
    kind = req.get("kind") or "tool"
    view = req.get("view") or "capabilities"
    if kind not in _TOOL_KINDS or view not in _TOOL_VIEWS:
        return None, "bad_request"
    for name, cap in (("q", _TOOL_Q_MAX), ("category", 64), ("session", 128), ("project", 64)):
        val = req.get(name)
        if val is not None and (not isinstance(val, str) or len(val) > cap):
            return None, "bad_request"
    status = req.get("status") or ""
    if status not in ("", "all", "completed", "error", "running", "cancelled"):
        return None, "bad_request"
    agent = req.get("agent") or ""
    if agent not in ("", "all", "main", "subagent", "workflow"):
        return None, "bad_request"
    official = req.get("official") or ""
    if official not in ("", "all", "official", "candidate"):
        return None, "bad_request"
    dim = req.get("dim") or "session"
    if dim not in ("session", "project", "tool", "agent"):
        return None, "bad_request"
    merge = req.get("merge") or "self"
    if merge not in ("self", "parent"):
        return None, "bad_request"
    limit = req.get("limit")
    limit = 20 if limit is None else limit
    rank_limit = req.get("rankLimit")
    rank_limit = 20 if rank_limit is None else rank_limit
    if not (_tool_is_int(limit) and _tool_is_int(rank_limit)) or limit not in _TOOL_LIMITS or rank_limit not in _TOOL_LIMITS:
        return None, "bad_request"   # 20.0 这类浮点与布尔不算整数：类型不对一律 bad_request
    fm = req.get("fromMs")
    fm = 0 if fm is None else fm
    tm = req.get("toMs")
    tm = 0 if tm is None else tm
    off = req.get("offset")
    off = 0 if off is None else off
    if not (_tool_is_int(fm) and fm >= 0 and _tool_is_int(tm) and tm >= 0):
        return None, "bad_request"
    if not (_tool_is_int(off) and off >= 0):
        return None, "bad_request"
    if tm > 0 and fm >= tm:
        return None, "bad_request"
    if fm > 0 and tm > 0 and view != "trend" and (tm - fm) > _TOOL_RANGE_MAX_MS:
        return None, "bad_request"
    cur = req.get("cursor")
    if cur is not None:
        if not isinstance(cur, dict) or set(cur.keys()) != {"t", "id"}:
            return None, "bad_request"
        if not _tool_is_int(cur.get("t")) or cur["t"] < 0 or not isinstance(cur.get("id"), str):
            return None, "bad_request"
        cur = {"t": cur["t"], "id": cur["id"]}
    return {
        "kind": kind, "view": view, "q": req.get("q") or "", "category": req.get("category") or "",
        "status": status, "agent": agent, "official": official, "dim": dim, "merge": merge,
        "session": req.get("session") or "", "project": req.get("project") or "",
        "limit": limit, "rankLimit": rank_limit, "offset": off,
        "fromMs": fm, "toMs": tm, "cursor": cur,
    }, None


def _tool_usage_envelope(kind, view, rng, categories, coverage, data,
                         status="unavailable", reason=None, ok=None):
    """§5.3 信封。ok 缺省=reason 为空；失败路径恒 ok:false + status unavailable +
    枚举 reason（unsupported_host 按任务契约显式 ok:false，其余失败同形）。"""
    return {
        "v": 1,
        "ok": (reason is None) if ok is None else ok,
        "status": status,
        "reason": reason,
        "kind": kind,
        "view": view,
        "range": rng,
        "categories": categories,
        "coverage": {"firstMs": coverage[0], "lastMs": coverage[1]},
        "data": data,
    }


def _tool_usage_unavailable(kind, view, norm, reason):
    fm = tm = 0
    if norm:
        fm, tm = norm["fromMs"], norm["toMs"]
    return _tool_usage_envelope(kind, view, {"fromMs": fm, "toMs": tm},
                                _tool_categories(kind) if kind in _TOOL_KINDS else [],
                                (None, None), {}, status="unavailable", reason=reason)


def _tool_usage_open():
    """只读打开。mode=ro 失败不回落普通连接——普通连接可能触发 WAL 恢复写库，
    违反「绝不写库」契约；锁与缺文件都映射成枚举 reason（忙锁先经 _open_ro_probe
    短退避重试，仍忙才报 db_locked；库级错误仍报 internal）。"""
    path = zcode_db_path()
    if not path.exists():
        return None, "db_missing"
    return _open_ro_probe(path, "db_locked", "internal")


def _tool_usage_tables(con):
    try:
        return {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    except sqlite3.Error:
        return set()


def _tool_usage_columns(con, table):
    try:
        return {r[1] for r in con.execute("PRAGMA table_info(" + table + ")")}
    except sqlite3.Error:
        return set()


def _tool_coverage(con, kind):
    """该 kind 全库（不带其它筛选）的最早/最晚保留行，趋势 missing 态的判据。"""
    kw, kp = _tool_kind_where(kind)
    try:
        row = con.execute(
            "SELECT MIN(started_at), MAX(started_at) FROM tool_usage t WHERE " + kw, kp).fetchone()
    except sqlite3.Error:
        return None, None
    if row is None or row[0] is None:
        return None, None
    return int(row[0]), int(row[1])


def _tool_filter_where(con, norm, kind):
    """official/category 过滤 → (sql 或 None, params)。候选命名空间是动态事实
    （注册表只钉官方名单），从范围内出现过的名字分类得出；kind=tool 全静态。"""
    want_cat, want_cls = norm["category"], norm["official"]
    if not want_cat and want_cls not in ("official", "candidate"):
        return None, []
    if kind == "tool":
        exact, prefixes = [], []
        for cat in _TOOL_CATS_TOOL:
            if want_cat and cat["id"] != want_cat:
                continue
            if want_cls in ("official", "candidate") and cat["cls"] != want_cls:
                continue
            exact.extend(cat["names"])
            prefixes.extend(cat["prefixes"])
        if not exact and not prefixes:
            return "1 = 0", []
        parts = ["t.tool_name IN (" + ",".join("?" * len(exact)) + ")"] if exact else []
        params = list(exact)
        for p in prefixes:
            parts.append("t.tool_name LIKE ? ESCAPE '\\'")
            params.append(_tool_like_escape(p) + "%")
        return "(" + " OR ".join(parts) + ")", params
    kw, kp = _tool_kind_where(kind, alias="")
    conds, params = [kw], list(kp)
    if norm["fromMs"] > 0:
        conds.append("started_at >= ?")
        params.append(norm["fromMs"])
    if norm["toMs"] > 0:
        conds.append("started_at < ?")
        params.append(norm["toMs"])
    names = []
    try:
        names = [r[0] for r in con.execute(
            "SELECT DISTINCT tool_name FROM tool_usage WHERE " + " AND ".join(conds), params)]
    except sqlite3.Error:
        return "1 = 0", []
    out = []
    for name in names:
        cid, cls = _tool_classify("mcp", name)
        if want_cat and cid != want_cat:
            continue
        if want_cls in ("official", "candidate") and cls != want_cls:
            continue
        out.append(name)
    if not out:
        return "1 = 0", []
    parts = []
    for i in range(0, len(out), _TOOL_IN_CHUNK):
        parts.append("t.tool_name IN (" + ",".join("?" * min(_TOOL_IN_CHUNK, len(out) - i)) + ")")
    return "(" + " OR ".join(parts) + ")", out


def _tool_project_key(directory):
    """目录 → 12 位十六进制不透明键（sha256(归一化目录)），Python 侧绝不回真实路径。"""
    return hashlib.sha256(_norm_path_key(directory).encode("utf-8")).hexdigest()[:12]


def _tool_resolve_project_dir(con, kind, fm, tm, key):
    """不透明 project 键 → 目录字面量（对范围内出现过的目录哈希求解）。"""
    kw, kp = _tool_kind_where(kind)
    conds, params = ["s.directory IS NOT NULL"], []
    conds.append(kw)
    params.extend(kp)
    if fm > 0:
        conds.append("t.started_at >= ?")
        params.append(fm)
    if tm > 0:
        conds.append("t.started_at < ?")
        params.append(tm)
    try:
        rows = con.execute(
            "SELECT DISTINCT s.directory FROM tool_usage t"
            " JOIN session s ON s.id = t.session_id WHERE " + " AND ".join(conds), params)
        for r in rows:
            if _tool_project_key(r[0]) == key:
                return r[0]
    except sqlite3.Error:
        pass
    return None


def _tool_filters(con, norm, with_session, include_official=True):
    """公共 WHERE 拼装。返回 (join_sql, where_sql, params)；q/agent/project 引用 s.*，
    调用方必须给 with_session=True。全部参数化，q 的 % _ 显式转义。"""
    kind = norm["kind"]
    where, params = [], []
    kw, kp = _tool_kind_where(kind)
    where.append(kw)
    params.extend(kp)
    if norm["fromMs"] > 0:
        where.append("t.started_at >= ?")
        params.append(norm["fromMs"])
    if norm["toMs"] > 0:
        where.append("t.started_at < ?")
        params.append(norm["toMs"])
    if norm["status"] not in ("", "all"):
        where.append("t.status = ?")
        params.append(norm["status"])
    if norm["agent"] == "main":
        where.append("(s.id IS NOT NULL AND s.parent_id IS NULL)")
    elif norm["agent"] == "subagent":
        where.append("(s.id IS NOT NULL AND s.parent_id IS NOT NULL AND s.task_type='subagent_child')")
    elif norm["agent"] == "workflow":
        where.append("(s.id IS NOT NULL AND s.parent_id IS NOT NULL AND s.task_type='workflow_child')")
    if norm["session"]:
        where.append("t.session_id LIKE ? ESCAPE '\\'")
        params.append(_tool_like_escape(norm["session"]) + "%")
    if norm["project"]:
        d = _tool_resolve_project_dir(con, kind, norm["fromMs"], norm["toMs"], norm["project"])
        where.append("s.directory = ?")
        params.append(d if d is not None else "\x00no-match")   # 键解不出目录 → 恒空结果
    if norm["q"]:
        pat = "%" + _tool_like_escape(norm["q"]) + "%"
        where.append("(t.tool_name LIKE ? ESCAPE '\\' OR s.title LIKE ? ESCAPE '\\'"
                     " OR s.directory LIKE ? ESCAPE '\\' OR t.session_id LIKE ? ESCAPE '\\')")
        params.extend([pat, pat, pat, _tool_like_escape(norm["q"]) + "%"])
    if include_official:
        fsql, fparams = _tool_filter_where(con, norm, kind)
        if fsql is not None:
            where.append(fsql)
            params.extend(fparams)
    join = " LEFT JOIN session s ON s.id = t.session_id" if with_session else ""
    return join, " AND ".join("(" + w + ")" for w in where), params


def _tool_session_map(con, sids):
    out = {}
    ids = sorted({s for s in sids if s})
    for i in range(0, len(ids), 200):
        chunk = ids[i:i + 200]
        qm = ",".join("?" * len(chunk))
        try:
            rows = con.execute(
                "SELECT id, parent_id, directory, title, task_type FROM session"
                " WHERE id IN (" + qm + ")", chunk).fetchall()
        except sqlite3.Error:
            rows = []
        for r in rows:
            out[r["id"]] = {"parent_id": r["parent_id"], "directory": r["directory"],
                            "title": r["title"], "task_type": r["task_type"]}
    return out


def _tool_expand_ancestors(con, smap):
    """沿 parent_id 补齐祖先行（供 root 解析）；祖先行缺失即止，不虚构根。"""
    for _ in range(_TOOL_CHAIN_DEPTH):
        missing = sorted({v["parent_id"] for v in smap.values()
                          if v["parent_id"] and v["parent_id"] not in smap})
        if not missing:
            break
        smap.update(_tool_session_map(con, missing))
    return smap


def _tool_root_of(sid, smap):
    """父链根（深度 ≤16 + 环守卫）；链断在缺失祖先时以最深已知节点为根——
    原始调用仍只归一次，总量守恒。"""
    root = sid
    seen = {sid}
    for _ in range(_TOOL_CHAIN_DEPTH):
        info = smap.get(root)
        pid = (info or {}).get("parent_id")
        if not pid or pid in seen:
            break
        root = pid
        seen.add(pid)
    return root


def _tool_agent_kind(info):
    """§5.5：无父 → main；workflow_child → workflow；其余有父（含 fork /
    selection_side_chat）→ subagent；会话行缺失 → None。"""
    if not info:
        return None
    if not info.get("parent_id"):
        return "main"
    return "workflow" if (info.get("task_type") == "workflow_child") else "subagent"


def _tool_draft(info):
    d = (info or {}).get("directory")
    if not d or (info or {}).get("parent_id"):
        return False
    draft_root = str(Path.home() / ".zcode" / "workspace" / "draft-")
    return _norm_path_key(str(d)).startswith(_norm_path_key(draft_root))


def _tool_turn_numbers(con, sids):
    """(session_id, turn_id) → 按 started_at, turn_id 的会话内序号（只查本页会话）。"""
    out = {}
    ids = sorted({s for s in sids if s})
    for i in range(0, len(ids), 200):
        chunk = ids[i:i + 200]
        qm = ",".join("?" * len(chunk))
        try:
            rows = con.execute(
                "SELECT session_id, turn_id FROM turn_usage WHERE session_id IN (" + qm + ")"
                " ORDER BY session_id, started_at, turn_id", chunk).fetchall()
        except sqlite3.Error:
            rows = []
        counters = {}
        for r in rows:
            sid = r[0]
            counters[sid] = counters.get(sid, 0) + 1
            out[(sid, r[1])] = counters[sid]
    return out


_TOOL_LOCATE_SID_RE = re.compile(r"^sess_[A-Za-z0-9_-]{1,120}$")


def _tool_locate_info(sid, linked, root_sid, agent_kind):
    """计算单条调用记录的会话定位资格与目标会话 ID。"""
    if not linked:
        return False, "session_deleted", None
    target = root_sid if (agent_kind and agent_kind != "main" and root_sid) else sid
    if isinstance(target, str) and _TOOL_LOCATE_SID_RE.match(target):
        return True, None, target
    return False, "invalid_session_id", None


def _tool_view_records(con, norm):
    join, where, params = _tool_filters(con, norm, with_session=True)
    wfull, pfull = where, list(params)
    cur = norm["cursor"]
    if cur:
        wfull = "(" + where + ") AND (t.started_at < ? OR (t.started_at = ? AND t.id < ?))"
        pfull += [cur["t"], cur["t"], cur["id"]]
    total = con.execute(
        "SELECT COUNT(*) FROM tool_usage t" + join + " WHERE " + where, params).fetchone()[0]
    page = con.execute(
        "SELECT t.id AS id, t.session_id AS session_id, t.turn_id AS turn_id,"
        " t.tool_name AS tool_name, t.status AS status, t.started_at AS started_at,"
        " t.duration_ms AS duration_ms, s.parent_id AS s_parent, s.directory AS s_dir,"
        " s.title AS s_title, s.task_type AS s_task"
        " FROM tool_usage t LEFT JOIN session s ON s.id = t.session_id"
        " WHERE " + wfull + " ORDER BY t.started_at DESC, t.id DESC LIMIT ?",
        pfull + [norm["limit"]]).fetchall()
    smap = _tool_expand_ancestors(con, _tool_session_map(con, [r["session_id"] for r in page]))
    turns = _tool_turn_numbers(con, [r["session_id"] for r in page])
    rows = []
    unlinked_in_page = False
    for r in page:
        sid = r["session_id"]
        info = smap.get(sid)
        linked = info is not None
        unlinked_in_page = unlinked_in_page or not linked
        cat, cls = _tool_classify(norm["kind"], r["tool_name"])
        sdir = (info or {}).get("directory")
        root_sid = _tool_root_of(sid, smap) if linked else None
        agent_kind = _tool_agent_kind(info)
        can_locate, locate_reason, locate_sid = _tool_locate_info(sid, linked, root_sid, agent_kind)
        rows.append({
            "id": r["id"],
            "sessionId": sid,
            "parentSessionId": (info or {}).get("parent_id") if linked else None,
            "rootSessionId": root_sid,
            "sessionTitle": (info or {}).get("title") if linked else None,
            "sessionDeleted": not linked,
            "sessionKind": (info or {}).get("task_type") if linked else None,
            "draft": _tool_draft(info) if linked else False,
            "projectKey": _tool_project_key(sdir) if sdir else None,
            "projectTitle": sdir.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1] if sdir else None,
            "turnId": r["turn_id"],
            "turnNumber": turns.get((sid, r["turn_id"])) if r["turn_id"] else None,
            "categoryId": cat,
            "rawToolName": r["tool_name"],
            "official": _TOOL_OFFICIAL_FIELD[cls] if cls else None,
            "transport": _tool_transport(norm["kind"], r["tool_name"]),
            "timestampMs": r["started_at"],
            "durationMs": r["duration_ms"],
            "status": r["status"],
            "agentKind": agent_kind,
            "billing": "unverified",
            "canLocate": can_locate,
            "locateReason": locate_reason,
            "locateSessionId": locate_sid,
        })
    nxt = None
    if len(page) == norm["limit"] and page:
        nxt = {"t": page[-1]["started_at"], "id": page[-1]["id"]}
    data = {"rows": rows, "total": int(total), "nextCursor": nxt}
    if unlinked_in_page:
        status = "partial"
    else:
        status = "ready" if total > 0 else "empty"
    first, last = _tool_coverage(con, norm["kind"])
    return _tool_usage_envelope(
        norm["kind"], "records", {"fromMs": norm["fromMs"], "toMs": norm["toMs"]},
        _tool_categories(norm["kind"]), (first, last), data, status=status)


def _tool_view_summary(con, norm):
    # 与 records/ranking/trend 同一套筛选（official/category 也生效），byCategory 只是
    # 对筛选后集合的分类展开，口径一致不自我抵消。
    join, where, params = _tool_filters(con, norm, with_session=True)
    frm = " FROM tool_usage t" + join + " WHERE " + where
    row = con.execute(
        "SELECT COUNT(*),"
        " SUM(CASE WHEN t.status = 'running' THEN 1 ELSE 0 END),"
        " SUM(CASE WHEN s.id IS NULL THEN 1 ELSE 0 END),"
        " COUNT(DISTINCT CASE WHEN s.id IS NOT NULL THEN t.session_id END),"
        " COUNT(DISTINCT CASE WHEN s.id IS NULL THEN t.session_id END)" + frm, params).fetchone()
    calls = int(row[0] or 0)
    running = int(row[1] or 0)
    unlinked_calls = int(row[2] or 0)
    sessions = int(row[3] or 0)
    unlinked_sessions = int(row[4] or 0)
    by_status = {"completed": 0, "error": 0, "cancelled": 0, "running": 0}
    for r in con.execute("SELECT t.status, COUNT(*)" + frm + " GROUP BY t.status", params):
        by_status[r[0]] = int(r[1] or 0)
    by_category = {}
    candidate_calls = other_calls = 0
    for r in con.execute("SELECT t.tool_name, COUNT(*)" + frm + " GROUP BY t.tool_name", params):
        cid, cls = _tool_classify(norm["kind"], r[0])
        by_category[cid] = by_category.get(cid, 0) + int(r[1] or 0)
        if cls == "candidate":
            candidate_calls += int(r[1] or 0)
        elif cls == "other":
            other_calls += int(r[1] or 0)
    data = {"calls": calls, "running": running, "byStatus": by_status,
            "byCategory": by_category, "sessions": sessions,
            "unlinkedCalls": unlinked_calls, "unlinkedSessions": unlinked_sessions,
            "candidateCalls": candidate_calls, "otherCalls": other_calls}
    if unlinked_calls > 0:
        status = "partial"
    else:
        status = "ready" if calls > 0 else "empty"
    first, last = _tool_coverage(con, norm["kind"])
    return _tool_usage_envelope(
        norm["kind"], "summary", {"fromMs": norm["fromMs"], "toMs": norm["toMs"]},
        _tool_categories(norm["kind"]), (first, last), data, status=status)


def _tool_view_ranking(con, norm):
    join, where, params = _tool_filters(con, norm, with_session=True)
    frm = " FROM tool_usage t" + join + " WHERE " + where
    calls = int(con.execute("SELECT COUNT(*)" + frm, params).fetchone()[0] or 0)
    ul = con.execute(
        "SELECT COUNT(*), COUNT(DISTINCT t.session_id) FROM tool_usage t" + join
        + " WHERE (" + where + ") AND s.id IS NULL", params).fetchone()
    unlinked = {"calls": int(ul[0] or 0), "sessions": int(ul[1] or 0)}
    page_size, offset = norm["rankLimit"], norm["offset"]
    linked = "(" + where + ") AND s.id IS NOT NULL"
    groups = []   # (key, label, calls, sessions, lastAtMs, kind)
    if norm["dim"] == "tool":
        for r in con.execute(
                "SELECT t.tool_name, COUNT(*), COUNT(DISTINCT t.session_id), MAX(t.started_at)"
                " FROM tool_usage t" + join + " WHERE " + linked + " GROUP BY t.tool_name", params):
            name = r[0]
            groups.append((name, name, int(r[1] or 0), int(r[2] or 0), r[3],
                           "mcp" if name.startswith("mcp__") else "tool"))
    else:
        sess = con.execute(
            "SELECT t.session_id, COUNT(*), MAX(t.started_at) FROM tool_usage t" + join
            + " WHERE " + linked + " GROUP BY t.session_id", params).fetchall()
        smap = _tool_expand_ancestors(con, _tool_session_map(con, [r[0] for r in sess]))
        if norm["dim"] == "session" and norm["merge"] == "self":
            for r in sess:
                info = smap.get(r[0]) or {}
                groups.append((r[0], info.get("title"), int(r[1] or 0), 1, r[2],
                               _tool_agent_kind(info)))
        elif norm["dim"] == "session":
            acc = {}
            for r in sess:
                root = _tool_root_of(r[0], smap)
                cur = acc.get(root)
                if cur is None:
                    acc[root] = [int(r[1] or 0), r[2], 1]
                else:
                    cur[0] += int(r[1] or 0)
                    cur[1] = max(cur[1], r[2])
                    cur[2] += 1
            for root, (c, last_at, n_sess) in acc.items():
                info = smap.get(root) or {}
                groups.append((root, info.get("title"), c, n_sess, last_at,
                               _tool_agent_kind(info)))
        elif norm["dim"] == "agent":
            acc = {}
            for r in sess:
                kind_field = _tool_agent_kind(smap.get(r[0])) or "unknown"
                cur = acc.get(kind_field)
                if cur is None:
                    acc[kind_field] = [int(r[1] or 0), r[2], 1]
                else:
                    cur[0] += int(r[1] or 0)
                    cur[1] = max(cur[1], r[2])
                    cur[2] += 1
            for key, (c, last_at, n_sess) in acc.items():
                groups.append((key, key, c, n_sess, last_at, key))
        else:   # dim == "project"
            acc = {}
            for r in sess:
                info = smap.get(r[0]) or {}
                sdir = info.get("directory")
                if not sdir:
                    continue
                key = _tool_project_key(sdir)
                cur = acc.get(key)
                if cur is None:
                    acc[key] = [sdir.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1],
                                int(r[1] or 0), r[2], 1]
                else:
                    cur[1] += int(r[1] or 0)
                    cur[2] = max(cur[2], r[2])
                    cur[3] += 1
            for key, (label, c, last_at, n_sess) in acc.items():
                groups.append((key, label, c, n_sess, last_at, "project"))
    groups.sort(key=lambda g: (-g[2], str(g[0])))
    rows = [{"key": g[0], "label": g[1], "calls": g[2], "sessions": g[3],
             "lastAtMs": g[4], "kind": g[5]} for g in groups[offset:offset + page_size]]
    nxt = offset + page_size if offset + page_size < len(groups) else None
    data = {"dim": norm["dim"], "merge": norm["merge"], "calls": calls, "rows": rows,
            "unlinked": unlinked, "nextOffset": nxt}
    if unlinked["calls"] > 0:
        status = "partial"
    else:
        status = "ready" if calls > 0 else "empty"
    first, last = _tool_coverage(con, norm["kind"])
    return _tool_usage_envelope(
        norm["kind"], "ranking", {"fromMs": norm["fromMs"], "toMs": norm["toMs"]},
        _tool_categories(norm["kind"]), (first, last), data, status=status)


def _tool_wall_to_ms(dt):
    """墙钟 datetime 转毫秒时间戳；避开 Windows CRT 对 1969-12-30..1970-01-02（含负时区 UTC-X）的 OSError(22)。"""
    try:
        return int(round(dt.timestamp() * 1000))
    except (OSError, OverflowError, ValueError):
        if datetime(1969, 12, 30) <= dt <= datetime(1970, 1, 2, 23, 59, 59, 999999):
            return int(round((dt + timedelta(days=3)).timestamp() * 1000)) - 3 * 86400000
        raise


def _tool_trend_axis(fm, tm, bucket):
    """本机时区自然小时 / 自然日的全轴（墙钟推进，DST 23/25 小时自然折叠）。
    返回 [(startMs, endMs)]，墙钟相邻桶首尾相接；fm 对齐到含它的墙钟桶起点。"""
    fm = max(fm, 0)   # 防负时间戳：Windows 的 fromtimestamp 不接受负秒
    if fm >= tm:
        return []
    step = timedelta(hours=1) if bucket == "hour" else timedelta(days=1)
    try:
        wall = datetime.fromtimestamp(fm // 1000)
    except (OSError, OverflowError, ValueError):
        if fm < 2 * 86400000:
            wall = datetime.fromtimestamp((fm + 2 * 86400000) // 1000) - timedelta(days=2)
        else:
            return []
    wall = wall.replace(minute=0, second=0, microsecond=0) if bucket == "hour" else \
        wall.replace(hour=0, minute=0, second=0, microsecond=0)
    pts = []
    for _ in range(4000):   # 硬上限（轴由范围钳制保证 ≤ ~63 桶），防异常输入拖死
        try:
            start_ms = _tool_wall_to_ms(wall)
        except (OSError, OverflowError, ValueError):
            break
        if start_ms >= tm:
            break
        nxt = wall + step
        try:
            end_ms = _tool_wall_to_ms(nxt)
        except (OSError, OverflowError, ValueError):
            break
        pts.append((start_ms, end_ms))
        wall = nxt
    return pts


def _tool_view_trend(con, norm):
    now = int(time.time() * 1000)
    fm, tm = norm["fromMs"], norm["toMs"]
    clamped = False
    if tm <= 0:
        tm = now
    if fm <= 0 or fm >= tm or (tm - fm) > _TOOL_TREND_CLAMP_MS:
        clamped = fm > 0   # 显式给了起点才叫「被截断」；fromMs 缺省的默认窗口不是
        fm = tm - _TOOL_TREND_WINDOW_MS
    bucket = "hour" if (tm - fm) <= _TOOL_TREND_HOUR_MAX_MS else "day"
    need_session = bool(norm["q"] or norm["agent"] or norm["project"])
    join, where, params = _tool_filters(con, norm, with_session=need_session)
    rows = con.execute(
        "SELECT (t.started_at / 3600000) AS hr, t.tool_name AS tn, COUNT(*) AS c"
        " FROM tool_usage t" + join + " WHERE " + where + " GROUP BY hr, tn ORDER BY hr",
        params).fetchall()
    axis = _tool_trend_axis(fm, tm, bucket)
    cats = [{} for _ in axis]
    totals = [0] * len(axis)
    first, _last = _tool_coverage(con, norm["kind"])
    idx = 0
    for r in rows:
        mid = int(r["hr"]) * 3600000 + 1800000   # UTC 小时桶按中点折进本地墙钟桶
        if not axis:
            break
        if mid < axis[0][0] or mid >= axis[-1][1]:
            continue   # 请求范围宽于趋势窗口（clamped）时，轴外的小时桶不折进边缘桶
        while idx + 1 < len(axis) and mid >= axis[idx + 1][0]:
            idx += 1
        i = idx
        cid, _cls = _tool_classify(norm["kind"], r["tn"])
        n = int(r["c"] or 0)
        if cid:
            cats[i][cid] = cats[i].get(cid, 0) + n
        totals[i] += n
    points = []
    for i, (s, e) in enumerate(axis):
        if first is None:
            state = "missing" if totals[i] == 0 else "observed"
        elif e <= first:
            state = "missing"
        elif s <= now < e:
            state = "partial"
        elif s > now:
            state = "missing"   # 今天还没到的小时：无观测，不是零
        elif totals[i] == 0:
            state = "explicit-zero"
        else:
            state = "observed"
        points.append({"startMs": s, "endMs": e, "total": totals[i],
                       "byCategory": cats[i], "state": state})
    tz = datetime.now().astimezone().tzname() or "local"
    data = {"bucket": bucket, "tzName": tz, "clamped": clamped, "points": points}
    if clamped or any(p["state"] == "partial" for p in points):
        status = "partial"
    elif any(p["total"] > 0 for p in points):
        status = "ready"
    else:
        status = "empty"
    return _tool_usage_envelope(
        norm["kind"], "trend", {"fromMs": fm, "toMs": tm},
        _tool_categories(norm["kind"]), (first, _last), data, status=status)


def _tool_view_capabilities(con, open_err, kind):
    present = con is not None
    has_tool = has_session = False
    first = last = None
    if present:
        tables = _tool_usage_tables(con)
        has_tool = "tool_usage" in tables
        has_session = "session" in tables
        if has_tool:
            first, last = _tool_coverage(con, kind)
    data = {"kinds": list(_TOOL_KINDS), "views": list(_TOOL_VIEWS),
            "categoryVersion": _TOOL_CATEGORY_VERSION,
            "db": {"present": present, "hasToolUsage": has_tool, "hasSession": has_session},
            "firstMs": first, "lastMs": last}
    if not present:
        return _tool_usage_envelope(
            kind, "capabilities", {"fromMs": 0, "toMs": 0},
            _tool_categories(kind), (None, None), data,
            status="unavailable", reason=open_err or "db_missing", ok=True)
    status = "ready" if first is not None else "empty"
    return _tool_usage_envelope(
        kind, "capabilities", {"fromMs": 0, "toMs": 0},
        _tool_categories(kind), (first, last), data, status=status)


def _tool_q_as_category(norm):
    """搜索词恰好是某个分类的 id 或显示名时，按该分类筛选（列表的工具列显示的就是分类名，
    用户会拿它来搜；原先只能搜工具原名）。用户已显式选了分类时保持文字匹配。"""
    q = norm["q"].strip().lower()
    if not q or norm["category"]:
        return norm
    for cat in _tool_categories(norm["kind"]):
        if any(isinstance(v, str) and v.strip().lower() == q for v in (cat.get("id"), cat.get("zh"), cat.get("en"))):
            merged = dict(norm)
            merged["category"] = cat["id"]
            merged["q"] = ""
            return merged
    return norm


def _tool_usage_json_inner(req):
    norm, err = _tool_usage_parse(req)
    if norm and not err:
        norm = _tool_q_as_category(norm)
    kind = norm["kind"] if norm else (req.get("kind") if isinstance(req, dict) and req.get("kind") in _TOOL_KINDS else "tool")
    view = norm["view"] if norm else (req.get("view") if isinstance(req, dict) and req.get("view") in _TOOL_VIEWS else "capabilities")
    if err:
        return _tool_usage_unavailable(kind, view, norm, err)
    if resolve_host() != HOST_ZCODE:
        return _tool_usage_envelope(kind, view, {"fromMs": norm["fromMs"], "toMs": norm["toMs"]},
                                    _tool_categories(kind), (None, None), {},
                                    status="unavailable", reason="unsupported_host", ok=False)
    con, open_err = _tool_usage_open()
    try:
        if view == "capabilities":
            return _tool_view_capabilities(con, open_err, kind)
        if open_err:
            return _tool_usage_unavailable(kind, view, norm, open_err)
        tables = _tool_usage_tables(con)
        for table in ("tool_usage", "session", "turn_usage"):
            if table not in tables:
                return _tool_usage_unavailable(kind, view, norm, "no_table")
        for table, need in _TOOL_COLS.items():
            if not need <= _tool_usage_columns(con, table):
                return _tool_usage_unavailable(kind, view, norm, "schema_changed")
        if view == "records":
            return _tool_view_records(con, norm)
        if view == "summary":
            return _tool_view_summary(con, norm)
        if view == "ranking":
            return _tool_view_ranking(con, norm)
        return _tool_view_trend(con, norm)
    except Exception:
        return _tool_usage_unavailable(kind, view, norm, "internal")
    finally:
        try:
            if con is not None:
                con.close()
        except Exception:
            pass


def tool_usage_json(req):
    """本机工具 / MCP 调用记录账本。恒返回契约
    dict，绝不抛异常、绝不把异常文本/路径/行内容带进 reason（reason 只是枚举码）。"""
    try:
        return _tool_usage_json_inner(req)
    except Exception:
        return _tool_usage_envelope("tool", "capabilities", {"fromMs": 0, "toMs": 0},
                                    _tool_categories("tool"), (None, None), {},
                                    status="unavailable", reason="internal")


def tool_usage_cli(raw):
    """CLI 入口：返回 (exit_code, stdout_line 或 None, stderr_hint 或 None)。
    参数缺失/不可解析 → 非 0 且不产契约；请求体超 4KB → bad_request 契约（退出 0）。"""
    if not isinstance(raw, str) or not raw.strip():
        return 2, None, "tool-usage: missing JSON argument"
    try:
        req = json.loads(raw)
    except Exception:
        return 2, None, "tool-usage: unparseable JSON argument"
    if not isinstance(req, dict):
        return 2, None, "tool-usage: JSON argument must be an object"
    if len(raw.encode("utf-8", "replace")) > _TOOL_REQUEST_MAX_BYTES:
        return 0, json.dumps(_tool_usage_unavailable("tool", "capabilities", None, "bad_request"),
                             ensure_ascii=False, separators=(",", ":")), None
    return 0, json.dumps(tool_usage_json(req), ensure_ascii=False, separators=(",", ":")), None


# =========================================================================
# 统计详情中心（P3）查询面：子命令 `python3 zusage.py usage-detail '<json>'`
# （usage-detail-query.md（git 历史），P3 规格修订 v2）。stdout 恒一行契约 JSON
# （UTF-8、紧凑、ensure_ascii=False）；退出码 0 表示已输出契约（含 ok:false），
# 仅参数缺失/不可解析才非 0——与 tool-usage 同契约。只读连接（mode=ro +
# query_only，失败不回落普通连接）、参数化 SQL、每视图固定 SQL 条数（无 N+1）、
# 计价走进程内价表（费用只对当页行计算）。一次性子进程：不扩 serve、不进常驻
# 协议、不接水位缓存体系（关闭态零查询天然成立）。
# =========================================================================

_UD_VIEWS = ("overview", "requests", "models", "sessions", "projects", "cost", "turns",
             "trend", "percentiles", "chart")
_UD_SCOPES = ("turn", "session", "today", "project", "all_projects")
_UD_LIMITS = (20, 50, 100)
_UD_REQUEST_MAX_BYTES = 4096
_UD_Q_MAX = 120
_UD_DIR_MAX_BYTES = 1024
_UD_RANGE_MAX_MS = 366 * 86400000
_UD_DEFAULT_WINDOW_MS = 7 * 86400000
_UD_GROUP_MAX = 200          # cost 视图分组上限（超出截断 + groups_truncated）
_UD_IN_CHUNK = 200           # project 会话集 IN 分块（同 _TOOL_IN_CHUNK 动机：不撞绑定参数上限）
_UD_CHAIN_DEPTH = 16         # projects 视图 parent 链深度守卫（规格 §5）
_UD_COUNT_MAX = 10000        # requests 首页 COUNT 超过即放弃（回 null），扫描有界 LIMIT 10001
_UD_SORTS = {
    "overview": (),   # 单发视图无排序；cursor 同样拒绝
    "requests": ("time_desc", "token_desc"),
    "models": ("token_desc", "requests_desc"),
    "sessions": ("token_desc", "requests_desc", "last_desc"),
    "projects": ("token_desc", "requests_desc"),
    "cost": ("token_desc",),
    "turns": (),      # 固定 last_at desc, turn_id desc（修订 v2 §4）
    "trend": ("time_desc",),   # 唯一合法值（P4 规格 §1.1）；q/model 接受但忽略
    "percentiles": (),         # 单发视图，无排序
    "chart": (),               # 整个有界数据集；禁止游标和截断
}
_UD_TREND_MAX_ROWS = 20000     # trend 行数帽：超出 → unavailable/sample_capped，不做截断分桶（DEC-13①）
_UD_CHART_MAX_ROWS = 250000   # 流式聚合，不把大项目的全部逐行记录留在内存
_UD_PCT_SAMPLE_CAP = 20000     # percentiles 候选行帽（P4 规格 §2.3）
_UD_PCT_MIN_P50 = 5            # P50 样本门控
_UD_PCT_MIN_P95 = 20           # P95 样本门控
_UD_PCT_MIN_P10 = 20           # P10 样本门控（A4：nearest-rank 0.1 分位 ≥20 才给值，不足省键）
_UD_INTERVAL_CAP = 20000       # intervalStats 区间帽（A4；候选行已同帽，防御性截断并明示）
_UD_CALENDAR_DAY_CAP = 400     # calendarStats 完整日历日帽（A4；超限截断分母并明示 calendarTruncated）
_UD_COST_GROUP_CAP = 200       # 轮级费用分组组数帽（P4 规格 §3.2；cost 视图分组帽 _UD_GROUP_MAX 同值）
# warnings 追加枚举（P4 §5.3）：dst_misaligned / pricing_default_only / empty_model_group
# 均为展示质量类（ready + 注记条）；reason 追加 scope_unsupported / sample_capped。
# warnings → status 分级（修订 v2 §3）：数据完整性类 → partial；展示质量类 →
# ready + 注记条。index_unknown_fullscan 仅一次/进程（弹框打开周期的严格上界）。
_UD_INTEGRITY_WARNINGS = frozenset(
    ("groups_truncated", "unlinked_sessions", "partial_sessions", "turn_fallback"))
_UD_FULLSCAN_PLANS = {}      # SQL 文本 → bool（EXPLAIN 判定缓存，进程内）
_UD_FULLSCAN_WARNED = [False]
_UD_MAIN_TURN = "(m.query_source is null or m.query_source='main_turn')"
_UD_PROJ_MAIN_COND = ("(parent_id IS NULL AND substr(id,1,?)!='sess_subagent'"
                      " AND (?='' OR project_id=?)"
                      " AND lower(rtrim(replace(coalesce(directory,''),'\\','/'),'/'))=?)")
_UD_PROJ_IN_SQL = ("(SELECT id FROM session WHERE " + _UD_PROJ_MAIN_COND +
                   " OR parent_id IN (SELECT id FROM session WHERE " + _UD_PROJ_MAIN_COND + "))")
_UD_CHART_PROJ_MAIN_COND = ("(parent_id IS NULL AND substr(id,1,?)!='sess_subagent'"
                            " AND (?='' OR project_id=?) AND zu_chart_path_key(directory)=?)")
_UD_CHART_PROJ_IN_SQL = ("(SELECT id FROM session WHERE " + _UD_CHART_PROJ_MAIN_COND +
                         " OR parent_id IN (SELECT id FROM session WHERE " + _UD_CHART_PROJ_MAIN_COND + "))")
# project 会话集 >200 时数据查询改用等价子查询（同一集合语义，避免分块合并与
# 绑定参数上限）；≤200 时按修订 v2 §5 用字面 IN 分块（单块=单条 SQL）。


_UD_MS_MAX = 32503680000000   # 毫秒值跨平台安全整数上界（3000-01-01T00:00:00Z，防 Windows CRT localtime/mktime 溢出）

# Issue #862 P2：ua:true 统一范围（主会话 + C(S)/C(T) 子会话分区，口径同快照
# agentUsage 块）。内部能力键，不是用户开关。跟随统一范围的视图只有五视图
# （overview/requests/models/cost/chart）+ 复用同一 WHERE 的 percentiles；
# sessions/projects/turns/trend 保持 legacy（scope 集合语义不变）。
_UD_UA_VIEWS = frozenset(("overview", "requests", "models", "cost", "chart", "percentiles"))
_UD_UA_CHILD_MAX = _UD_IN_CHUNK   # 统一范围 children 有界 IN 上限（同 project 会话集 IN 纪律）；超出走等价 parent_id 子查询，capability/证据不足回退 legacy
_UD_UA_SOURCE_IN = ("+{a}.query_source IN ('subagent','workflow_child')")   # 一元 + 抑制该列索引资格：统一范围恒由 session_id 索引驱动（EXPLAIN 取证：query_source 索引分支会全库游走子代理行）


def _ud_is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _ud_is_valid_ms(v):
    return _ud_is_int(v) and 0 < v < _UD_MS_MAX


def _ud_clean_str(v, cap):
    """字符串字段：剔除控制字符（主进程同款），超长返回 None（→ bad_request）。"""
    if not isinstance(v, str):
        return None
    out = "".join(ch for ch in v if ord(ch) >= 32)
    return out if len(out) <= cap else None


_UD_SID_CHARS = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")


def _ud_valid_id(v):
    """^[A-Za-z0-9_-]{1,120}$（open-ext-view 同款）。"""
    return (isinstance(v, str) and 1 <= len(v) <= 120
            and all(ch in _UD_SID_CHARS for ch in v))


def _ud_parse(req):
    """请求校验（修订 v2 §1/§6）。返回 (norm, None) 或 (None, "bad_request")；
    未知键/错类型/越界枚举一律 bad_request（列名/排序/枚举全白名单），绝不猜。"""
    if not isinstance(req, dict):
        return None, "bad_request"
    for key in req:
        if key not in ("v", "view", "requestId", "scope", "filters", "limit", "cursor", "ua"):
            return None, "bad_request"
    if not _ud_is_int(req.get("v", 1)) or req.get("v", 1) != 1:
        return None, "bad_request"
    view = req.get("view")
    if not isinstance(view, str) or view not in _UD_VIEWS:   # 必选枚举：缺失/不在枚举/类型错误 → bad_request
        return None, "bad_request"
    request_id = req.get("requestId")
    if request_id is not None and (not isinstance(request_id, str)
                                   or not 1 <= len(request_id) <= 120):
        return None, "bad_request"
    scope = req.get("scope")
    if not isinstance(scope, dict):
        return None, "bad_request"
    for key in scope:
        if key not in ("kind", "sessionId", "directory", "projectId", "turnEndedMs", "chartTurnId", "chartProjectExact"):
            return None, "bad_request"
    kind = scope.get("kind")
    if not isinstance(kind, str) or kind not in _UD_SCOPES:
        return None, "bad_request"
    chart_project_exact = scope.get("chartProjectExact", False)
    if "chartProjectExact" in scope and (chart_project_exact is not True or kind != "project"):
        return None, "bad_request"
    raw_sid = scope.get("sessionId")
    if raw_sid is not None and not isinstance(raw_sid, str):
        return None, "bad_request"
    sid = raw_sid or ""
    if kind in ("turn", "session"):
        if not _ud_valid_id(sid):
            return None, "bad_request"
    elif sid:
        return None, "bad_request"   # 非 turn/session scope 的 sessionId 必须为空
    if view == "turns" and kind != "session":
        return None, "bad_request"   # turns 视图 scope 仅允许 session（修订 v2 §4）
    raw_dir = scope.get("directory")
    if raw_dir is not None and not isinstance(raw_dir, str):
        return None, "bad_request"
    directory = raw_dir or ""
    if kind == "project":
        if not directory:
            return None, "bad_request"
        if len(directory.encode("utf-8", "replace")) > _UD_DIR_MAX_BYTES:
            return None, "bad_request"
        anchor = _norm_path_key(directory)
        if not anchor:
            return None, "bad_request"   # 归一化后为空的目录锚点 → bad_request（修订 v2 §6）
    else:
        if directory:
            return None, "bad_request"
        anchor = ""
    raw_pid = scope.get("projectId")
    if raw_pid is not None and not isinstance(raw_pid, str):
        return None, "bad_request"
    project_id = raw_pid or ""
    if kind == "project":
        if project_id and not _ud_valid_id(project_id):
            return None, "bad_request"
    elif project_id:
        return None, "bad_request"
    turn_ended = scope.get("turnEndedMs")
    if turn_ended is not None:
        if kind != "turn" or not _ud_is_valid_ms(turn_ended):
            return None, "bad_request"   # 仅 kind=turn 允许非空且须在安全整数上界内（修订 v2 §6）
    raw_filters = req.get("filters")
    if raw_filters is None:
        filters = {}
    elif isinstance(raw_filters, dict):
        filters = raw_filters
    else:
        return None, "bad_request"
    for key in filters:
        if key not in ("fromMs", "toMs", "q", "model", "provider", "agent", "source", "chartRange", "sort"):
            return None, "bad_request"
    fm, tm = filters.get("fromMs"), filters.get("toMs")
    if fm is not None and not _ud_is_valid_ms(fm):
        return None, "bad_request"
    if tm is not None and not _ud_is_valid_ms(tm):
        return None, "bad_request"
    if fm is not None and tm is not None and fm >= tm:
        return None, "bad_request"   # §4.2 start 不得晚于 end−1ms
    chart_range = filters.get("chartRange", False)
    if not isinstance(chart_range, bool) or (chart_range and view != "requests"):
        return None, "bad_request"
    if kind == "project" and (view == "chart" or chart_range or chart_project_exact):
        if not project_id:
            return None, "bad_request"   # 项目图表及其详情不得只按可能碰撞的目录猜测身份
        if any(ord(ch) < 32 or 127 <= ord(ch) < 160 for ch in directory):
            return None, "bad_request"   # 控制字符不清洗，避免把路径改成另一项目
        try:
            directory.encode("utf-8", "strict")
        except UnicodeEncodeError:
            return None, "bad_request"   # 孤立代理字符不能安全传到 SQLite/JSON
    chart_turn_id = scope.get("chartTurnId")
    if chart_turn_id is not None and (kind != "turn" or not _ud_valid_id(chart_turn_id) or
                                      not (view == "chart" or (view == "requests" and chart_range))):
        return None, "bad_request"
    if view == "chart" and kind == "turn" and not chart_turn_id:
        return None, "scope_unsupported"
    raw_q = filters.get("q")
    if raw_q is None:
        q = ""
    else:
        q = _ud_clean_str(raw_q, _UD_Q_MAX)
        if q is None:
            return None, "bad_request"
    raw_model = filters.get("model")
    if raw_model is None:
        model = ""
    else:
        model = _ud_clean_str(raw_model, _UD_Q_MAX)
        if model is None:
            return None, "bad_request"
    if view == "chart" and (q or model):
        return None, "bad_request"   # 图表过滤尚未接线，不静默忽略筛选条件
    exact = {}
    for key in ("provider", "agent", "source"):
        raw = filters.get(key)
        if raw is None:
            exact[key] = ""
        else:
            exact[key] = _ud_clean_str(raw, _UD_Q_MAX)
            if exact[key] is None or (exact[key] and view != "requests"):
                return None, "bad_request"
    sort = filters.get("sort")
    if sort is None:
        sort = _UD_SORTS[view][0] if _UD_SORTS[view] else ""
    elif not isinstance(sort, str) or sort not in _UD_SORTS[view]:
        return None, "bad_request"   # 每视图排序白名单（§4.3）
    raw_ua = req.get("ua")
    if raw_ua is not None and not isinstance(raw_ua, bool):
        return None, "bad_request"   # Issue #862 P2：ua 只收布尔（chartRange 同风格），非布尔绝不猜
    limit = req.get("limit")
    limit = 50 if limit is None else limit
    if not _ud_is_int(limit) or limit not in _UD_LIMITS:
        return None, "bad_request"
    cur = req.get("cursor")
    if cur is not None:
        if view in ("overview", "trend", "percentiles", "chart"):
            return None, "bad_request"   # 单发/整轴视图无游标（P4 §1.1）
        if not isinstance(cur, str) or not 1 <= len(cur) <= 256:
            return None, "bad_request"
    return {
        "view": view, "requestId": request_id, "kind": kind, "sessionId": sid,
        "anchor": anchor, "projectId": project_id, "turnEndedMs": turn_ended, "chartTurnId": chart_turn_id,
        "chartProjectExact": chart_project_exact, "ua": raw_ua is True,
        "fromMs": fm, "toMs": tm, "q": q, "model": model, "provider": exact["provider"], "agent": exact["agent"], "source": exact["source"], "chartRange": chart_range, "sort": sort,
        "limit": limit, "cursor": cur,
    }, None


def _ud_guess_view(req):
    """bad_request 回执的 view 回显尽力而为（取不出即 None）。"""
    if isinstance(req, dict):
        v = req.get("view")
        if isinstance(v, str) and v in _UD_VIEWS:
            return v
    return None


def _ud_scope_key(norm):
    if norm["kind"] in ("turn", "session"):
        key = norm["sessionId"]
    elif norm["kind"] == "project":
        key = norm["anchor"]
    else:
        key = ""
    return "local:" + norm["kind"] + ":" + key


def _ud_fingerprint(norm, win, turn_id=None, ua=False, ua_digest=None):
    """修订 v2 §2（补充 §1）：f = hash(view + scope + 解析后窗口 + 其余 filters
    + sort + limit + 生效 turnId)。窗口先做缺省填充（end=首页 asOfMs，写入游标
    endMs）与 clamp（366 天）再入指纹——默认 7 天窗/跨零点续页不漂移、必不
    cursor_stale；生效 turnId（首页推导值 / 续页游标值）一并入指纹，防篡改
    游标 turnId 跨轮读数。不含 pricing/fx 版本（计价中途刷新不打断翻页；费用按
    取数时点现价）。ua 入指纹取「实际按统一范围执行」（ctx，非请求键）：legacy
    回退与统一范围两种口径不共用游标（Issue #862 P2）。"""
    scope_part = [norm["kind"], norm["sessionId"], norm["anchor"],
                  norm["projectId"], norm["turnEndedMs"], turn_id]
    if norm.get("chartProjectExact"):
        scope_part.append("chartProjectExact")   # 精确项目身份不能借用普通详情的游标
    if ua:
        scope_part.append("ua")   # 统一范围游标不与 legacy 互通；ua 缺省时指纹字节与旧版逐字节一致
        if ua_digest:
            scope_part.append(ua_digest)   # v321/F05：确认子集合摘要——分页期间集合增减即 cursor_stale
    filters_part = {"q": norm["q"], "model": norm["model"],
                    "fromMs": win[0], "toMs": win[1]}
    if norm.get("provider"):
        filters_part["provider"] = norm["provider"]
    if norm.get("agent"):
        filters_part["agent"] = norm["agent"]
    if norm.get("source"):
        filters_part["source"] = norm["source"]
    if norm.get("chartRange"):
        filters_part["chartRange"] = True
    payload = json.dumps([norm["view"], scope_part, filters_part, norm["sort"],
                          norm["limit"]],
                         ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8", "replace")).hexdigest()[:12]


def _ud_parse_cursor(cur_str):
    """→ (cursor dict, None) 或 (None, reason)。结构坏 → bad_request；
    结构完好但 f 指纹不匹配 → cursor_stale（§4.3 防御层，指纹校验在调用方）。"""
    try:
        c = json.loads(cur_str)
    except Exception:
        return None, "bad_request"
    tv = c.get("tv") if isinstance(c, dict) else None
    # tv 是自签发的排序值：库列可能为 REAL（completed_at 毫秒带小数），放宽为有限
    # 数字；但必须有限且 |tv|<9e15（SQLite 整数安全域）——inf/1e308 这类值会让续页
    # 条件恒真/恒假，从窗头重放重复行（review MAJOR-1）。结构非法 → bad_request。
    if (not isinstance(c, dict) or set(c.keys()) != {"tv", "key", "f", "endMs", "turnId"}
            or isinstance(tv, bool) or not isinstance(tv, (int, float))
            or not math.isfinite(tv) or tv < 0 or abs(tv) >= _UD_MS_MAX
            or not isinstance(c.get("key"), str) or not c["key"]
            or len(c["key"]) > 512
            or not isinstance(c.get("f"), str) or not c["f"]
            or not _ud_is_valid_ms(c.get("endMs"))):
        return None, "bad_request"
    tid = c.get("turnId")
    if tid is not None and not _ud_valid_id(tid):
        return None, "bad_request"
    return c, None


def _ud_make_cursor(norm, win, tv, key, turn_id=None, ua=False, ua_digest=None):
    """修订 v2 §2：{tv,key,f,endMs,turnId}；endMs 钉住首页生效窗端（解析后窗
    口 win[1]），turnId 钉住首页推导的轮（续页不再重推导）并纳入 f。key 与校验侧
    对称归一为字符串（宿主 model_usage.id 为 TEXT 主键）。ua=统一范围实执行
    （Issue #862 P2），随 f 入哈希。"""
    return json.dumps({"tv": tv, "key": str(key), "f": _ud_fingerprint(norm, win, turn_id, ua=ua, ua_digest=ua_digest),
                       "endMs": win[1], "turnId": turn_id},
                      ensure_ascii=False, separators=(",", ":"))


def _ud_envelope(norm, view, status="unavailable", reason=None, items=None,
                 warnings=None, meta=None, next_cursor=None, total_count=None,
                 data_range=None, coverage=None):
    """§6 信封。空态（无 items）省略 dataTimeRange / coverage / nextCursor 键；
    totalCount 恒在（默认 null）。ok = ready/partial/empty。"""
    ok = status in ("ready", "partial", "empty")
    env = {
        "v": 1, "ok": ok, "status": status, "reason": reason,
        "requestId": norm.get("requestId") if norm else None,
        "view": view,
        "scopeKey": _ud_scope_key(norm) if norm and norm.get("kind") else None,
        "meta": meta or {"turnId": None, "userMessageId": None, "projectKey": None},
        "asOfMs": int(time.time() * 1000),
        "items": items if items is not None else [],
        "totalCount": total_count,
        "warnings": warnings or [],
    }
    if items and status != "empty":
        # 空态不发 dataTimeRange/coverage/nextCursor（P4 review 顺手项：trend 空数据
        # 仍返回桶点数组，status=empty 时不得带 dataTimeRange{0,0}）。
        env["dataTimeRange"] = {"fromMs": (data_range or (0, 0))[0],
                                "toMs": (data_range or (0, 0))[1]}
        env["coverage"] = coverage
        env["nextCursor"] = next_cursor
    return env


def _ud_open():
    """只读打开（§1.3）：mode=ro 失败不回落普通连接——普通连接可能触发 WAL 恢复
    写库。错误枚举（修订 v2）无 db_locked，缺文件/被锁/打不开统一映射 db_missing
    （忙锁先经 _open_ro_probe 短退避重试，仍忙才报）。"""
    path = zcode_db_path()
    if not path.exists():
        return None, "db_missing"
    return _open_ro_probe(path, "db_missing", "db_missing", row_factory=False)


def _ud_rows(con, sql, params=()):
    """dict 行（cursor.description → 列名）：不依赖 row_factory，命名取列与
    位置取列共用同一行对象。"""
    cur = con.execute(sql, params)
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _ud_probe_fullscan(con, sql, params, warnings):
    """§8 索引未知兜底：EXPLAIN QUERY PLAN 探测（一次/SQL 文本/进程），计划行
    含 SCAN 且无 INDEX → 全表扫，warnings 带 index_unknown_fullscan
    （仅一次/进程，即修订 v2「每弹框打开周期至多一次」的严格上界）。"""
    key = " ".join(sql.split())
    if key not in _UD_FULLSCAN_PLANS:
        full = False
        try:
            for row in con.execute("EXPLAIN QUERY PLAN " + sql, params).fetchall():
                detail = str(row[-1])
                if "SCAN" in detail and "INDEX" not in detail:
                    full = True
                    break
        except sqlite3.Error:
            full = False
        _UD_FULLSCAN_PLANS[key] = full
    if _UD_FULLSCAN_PLANS[key] and not _UD_FULLSCAN_WARNED[0]:
        _UD_FULLSCAN_WARNED[0] = True
        warnings.append("index_unknown_fullscan")


def _ud_window(norm, end_pin, warnings, now_ms):
    """§4：[start,end) 半开、按 completed_at。end 由游标 endMs 钉住（首页=生效
    窗端，续页复用——窗口钉住后行集不可变，修订 v2 §2）；start 一律由 end 确定
    性推导（today=当地零点、其余=最近 7 天），续页跨零点/跨日不漂移。
    turn/session 无筛选窗：[0, end]（end 仍钉住）。fromMs/toMs 只收窄；
    跨度 >366 天 → clamp + range_clamped。"""
    end = end_pin if end_pin is not None else now_ms
    if norm.get("chartRange") and (norm["fromMs"] is not None or norm["toMs"] is not None):
        start = norm["fromMs"] or 0
        if norm["toMs"] is not None:
            end = min(end, norm["toMs"])
        return (start, end)
    if norm["kind"] in ("turn", "session") or (norm["view"] == "chart" and norm["kind"] in ("project", "all_projects") and norm["fromMs"] is None and norm["toMs"] is None):
        return (0, end)
    if norm["fromMs"] is not None:
        # 显式筛选替换缺省窗（center 规格 §3.2 预设 7/30/90 天 + 自定义 ≤366 天），
        # 不是在 7 天缺省上再收窄——否则更早的 fromMs 永远到不了、clamp 不可达。
        start = norm["fromMs"]
    elif norm["kind"] == "today":
        if norm["view"] == "chart":
            start = _ud_chart_time_range(end, "day")[0]
        else:
            start = _ud_local_midnight_ms(end)
    else:
        start = end - _UD_DEFAULT_WINDOW_MS
    if norm["toMs"] is not None:
        end = min(end, norm["toMs"])
    if end - start > _UD_RANGE_MAX_MS:
        start = end - _UD_RANGE_MAX_MS
        warnings.append("range_clamped")
    return (start, end)


def _ud_chart_scope(norm):
    return norm["view"] == "chart" or norm.get("chartRange") or norm.get("chartProjectExact")


def _ud_resolve(con, norm, pinned_turn, now_ms):
    """作用域解析：sid/锚点在库中不存在 → scope_unknown（fail-closed，不回退
    全量）；turn scope 重推导最新完成轮（§2，与快照同源 SQL；游标钉住时不再
    重推导）。轮推导 SQL 恒带 session_id=? + completed_at 上界（turn_usage 无
    索引，禁止裸查全表扫，修订 v2 补充 §3）。返回 (ctx, None) 或 (None, reason)。"""
    kind = norm["kind"]
    ctx = {"kind": kind, "turnId": None, "userMessageId": None, "turnFallback": False,
           "noTurn": False, "projectKey": None, "projIds": None,
           "ua": False, "uaChildren": None, "uaSub": False, "uaCoverage": None}
    tables = _tool_usage_tables(con)
    if "model_usage" not in tables:
        return None, "db_missing"
    if kind == "session":
        if "session" not in tables:
            return None, "scope_unknown"
        row = con.execute("SELECT 1 FROM session WHERE id=?", (norm["sessionId"],)).fetchone()
        if row is None:
            return None, "scope_unknown"
    elif kind == "turn":
        if "session" not in tables:
            return None, "scope_unknown"
        if "turn_usage" not in tables:
            return None, "db_missing"
        turn_sub = ("(SELECT turn_id FROM model_usage WHERE session_id=? AND status='completed'"
                    " AND (query_source IS NULL OR query_source='main_turn') AND turn_id IS NOT NULL"
                    " AND completed_at<=? ORDER BY completed_at DESC LIMIT 1)")
        if pinned_turn:
            row = con.execute("SELECT (SELECT 1 FROM session WHERE id=?)",
                              (norm["sessionId"],)).fetchone()
            if row is None or not row[0]:
                return None, "scope_unknown"
            if norm.get("chartTurnId"):
                found = con.execute("SELECT 1 FROM model_usage WHERE session_id=? AND turn_id=? AND status='completed' AND (query_source IS NULL OR query_source='main_turn') LIMIT 1",
                                    (norm["sessionId"], pinned_turn)).fetchone()
                if found is None:
                    return None, "scope_unknown"
            ctx["turnId"] = pinned_turn   # 游标钉住：续页不再重推导（修订 v2 §2）
        else:
            bound = norm["turnEndedMs"] + 1000 if norm["turnEndedMs"] is not None else now_ms
            row = con.execute("SELECT (SELECT 1 FROM session WHERE id=?), " + turn_sub,
                              (norm["sessionId"], norm["sessionId"], bound)).fetchone()
            if row is None or not row[0]:
                return None, "scope_unknown"
            turn = row[1]
            if turn is None and norm["turnEndedMs"] is not None:
                # 提示未命中（库比快照新/提示过期）→ 回落取最新完成轮，仍带 completed_at 上界
                row = con.execute("SELECT (SELECT 1 FROM session WHERE id=?), " + turn_sub,
                                  (norm["sessionId"], norm["sessionId"], now_ms)).fetchone()
                turn = row[1]
            if turn is None:
                ctx["noTurn"] = True   # 会话在库但无已完成 main_turn 轮 → 空数据，非 scope_unknown
            else:
                ctx["turnId"] = turn
        if ctx["turnId"]:
            trow = con.execute("SELECT user_message_id FROM turn_usage WHERE session_id=? AND turn_id=?",
                               (norm["sessionId"], ctx["turnId"])).fetchone()
            if trow is None:
                ctx["turnFallback"] = True   # turn_usage 无行（进行中轮）→ 回退口径标注
            elif trow[0]:
                ctx["userMessageId"] = trow[0]
    elif kind == "project":
        if "session" not in tables:
            return None, "scope_unknown"
        chart_scope = _ud_chart_scope(norm)
        if chart_scope:
            # 与 _project_usage 使用同一 SQL 和 Python 路径归一顺序（SQLite 的 lower
            # 不处理非 ASCII），也使后续每 500 会话计价分片与原卡一致。
            mains = [r[0] for r in con.execute(
                "SELECT id, directory FROM session WHERE project_id=? AND parent_id IS NULL "
                "AND substr(id,1,?)!='sess_subagent'", (norm["projectId"], _SUB_PREFIX_LEN))
                     if isinstance(r[1], str) and _norm_path_key(r[1]) == norm["anchor"]]
        else:
            mains_sql = ("SELECT id FROM session WHERE " + _UD_PROJ_MAIN_COND)
            mains = [r[0] for r in con.execute(
                mains_sql, [_SUB_PREFIX_LEN, norm["projectId"], norm["projectId"], norm["anchor"]]).fetchall()]
        if not mains:
            return None, "scope_unknown"   # 锚点无可归属会话：不回退全量（§1.3）
        ids = list(mains)
        chunk = 500 if chart_scope else _UD_IN_CHUNK
        for i in range(0, len(mains), chunk):
            part = mains[i:i + chunk]
            qm = ",".join("?" * len(part))
            ids += [r[0] for r in con.execute(
                "SELECT id FROM session WHERE parent_id IN (" + qm + ")", part).fetchall()]
        ctx["projIds"] = ids
        ctx["projectKey"] = {"projectId": norm["projectId"], "directoryKey": norm["anchor"]}
    _ud_ua_setup(con, norm, ctx)
    return ctx, None


def _ud_ua_setup(con, norm, ctx):
    """Issue #862 P2：ua:true 统一范围准备（session/turn + _UD_UA_VIEWS）。
    ctx["ua"] 只在该请求真按统一范围执行时置 True（capability/证据不足一律保持
    False 回 legacy，fail-closed 不降口径）；游标指纹按 ctx["ua"] 入哈希，同一
    scope 两种口径不共用游标。children 有界 IN（session_parent_idx；超帽走等价
    parent_id 子查询），turn 只收候选集合恰为 {本轮} 的确认子会话（复用冲突不入
    查询集合，与快照 C(T) 同口径）。uaCoverage：turn=确认子会话 token ÷ 全部
    子会话 token（round4，同快照）；无子行=1；查不出（sqlite 异常/非 turn
    统一范围）=None。"""
    kind = ctx["kind"]
    if not norm.get("ua") or kind not in ("session", "turn") or norm["view"] not in _UD_UA_VIEWS:
        return
    if "parent_id" not in _tool_usage_columns(con, "session"):
        return   # 旧宿主 session 缺 parent_id 列：C(S) 集合不可表达 → legacy
    sid = norm["sessionId"]
    if kind == "session":
        rows = con.execute("SELECT id FROM session WHERE parent_id=? LIMIT ?",
                           (sid, _UD_UA_CHILD_MAX + 1)).fetchall()
        if rows is None:
            return
        if len(rows) > _UD_UA_CHILD_MAX:
            ctx["uaSub"] = True   # 超帽：等价 parent_id 子查询（同一集合语义，EXPLAIN 仍走索引）
        else:
            ctx["uaChildren"] = [r[0] for r in rows]
        ctx["ua"] = True
        ctx["uaScope"] = "unified"
        ctx["uaDigest"] = hashlib.sha1(",".join(sorted(r[0] for r in rows)).encode()).hexdigest()[:12]   # v321/F05
        return
    if not _tool_usage_turn_capable(con):
        return   # tool_usage 缺链路列（旧宿主）：快照同款 unavailable(schema) → legacy
    if ctx.get("noTurn") or not ctx["turnId"]:
        ctx["uaScope"] = "no-children"   # v321/F06：无已完成主轮=本轮无子代理口径
        return
    cand, _capable = _agent_turn_links_hot(con, sid)
    if not cand:
        ctx["uaScope"] = "no-part-evidence"   # v321/F06：无归属证据≠部署未完成（中性提示）
        return
    tid = ctx["turnId"]
    # 确认子集合必须与 parent_id 直子相交（审查 R1-MINOR-1）：畸形 childSessionId
    # 指向非本父子会话时不入轮 scope（快照侧 sub_rows 有同款守卫）
    child_set = {r[0] for r in con.execute("SELECT id FROM session WHERE parent_id=?", (sid,))}
    confirmed = sorted(c for c, tset in cand.items() if tset == {tid} and c in child_set)
    if not confirmed or len(confirmed) > _UD_UA_CHILD_MAX:
        # v321/F06：区分「本轮无子代理」与「子代理存在但归属未确认」——两者都不是
        # 部署问题，不给重启误导
        ctx["uaScope"] = "no-children" if not child_set else "children-unconfirmed"
        return   # 超帽确认子同样落 children-unconfirmed（中性，不误导重启）
    ctx["uaChildren"] = confirmed
    ctx["ua"] = True
    ctx["uaScope"] = "unified"
    ctx["uaDigest"] = hashlib.sha1(",".join(confirmed).encode()).hexdigest()[:12]   # v321/F05
    try:
        # v321/F13：候选=「本轮在候选集但未唯一确认」的冲突子；已确认归属其他轮
        # 的子不计入分母（他轮已确认 ≠ 本轮未归属）
        candidates = sorted(c for c, tset in cand.items()
                            if tid in tset and len(tset) > 1 and c in child_set)
        cand_params = confirmed + candidates + [sid]
        cand_in = ""
        if candidates:
            cand_in = (" coalesce(sum(case when session_id IN ("
                       + ",".join("?" * len(candidates)) + ")"
                       " then computed_total_tokens else 0 end),0),")
        row = con.execute(
            "SELECT coalesce(sum(computed_total_tokens),0),"
            " coalesce(sum(case when session_id IN (" + ",".join("?" * len(confirmed)) + ")"
            " then computed_total_tokens else 0 end),0)"
            + ("," + cand_in[:-1] if cand_in else "")
            + " FROM model_usage WHERE status='completed'"
            " AND query_source IN ('subagent','workflow_child')"
            " AND session_id IN (SELECT id FROM session WHERE parent_id=?)",
            cand_params).fetchone()
    except sqlite3.Error:
        row = None
    if row is None:
        ctx["uaCoverage"] = None   # 无法证明（查询失败）→ null，不冒充 0/1
    else:
        total, conf_tok = row[0] or 0, row[1] or 0
        cand_tok = (row[2] or 0) if (len(row) > 2) else 0
        # v321/F13：coverage 分母=本轮归属域（确认 + 本轮未确认候选），不再被
        # 归属其他轮的子 token 污染；分母为 0（本轮无子）时省键——0/1 都会误导
        denom = conf_tok + cand_tok
        if denom > 0:
            ctx["uaCoverage"] = round(conf_tok / denom, 4)


def _ud_scope_frag(ctx, norm, alias="m", with_turn=True):
    """per-scope 必选谓词（修订 v2 §5）→ (SQL 片段含前导 AND, params)。
    turn → turn_id=?（不限 query_source，行带 querySource）；session → session_id=?；
    project → 会话集 IN（≤200 字面单块；更大走等价子查询，同一集合语义）；
    today/all_projects → 仅范围窗（无片段）。
    ua 统一范围（Issue #862 P2，仅 _UD_UA_VIEWS）：session → 本会话 ∪ C(S) 子
    会话（query_source IN ('subagent','workflow_child')，与快照同口径）；turn →
    本轮主行 ∪ 确认子会话整会话行（子会话行不带父 turn_id，按会话计入）。两处
    query_source 谓词都带一元 +（抑制该列索引资格）：EXPLAIN 取证统一范围恒由
    session_id 索引驱动（session_turn / session_parent_idx），否则规划器选
    query_source 索引分支会全库游走子代理行。"""
    col = alias + ".session_id"
    kind = ctx["kind"]
    if kind == "turn":
        if ctx.get("noTurn"):
            return " AND 1=0", []
        if with_turn and ctx["turnId"]:
            if ctx.get("ua"):
                children = ctx.get("uaChildren") or []
                return (" AND ((" + col + "=? AND " + alias + ".turn_id=?)"
                        " OR (" + col + " IN (" + ",".join("?" * len(children)) + ")"
                        " AND " + _UD_UA_SOURCE_IN.format(a=alias) + "))",
                        [norm["sessionId"], ctx["turnId"]] + children)
            return (" AND " + col + "=? AND " + alias + ".turn_id=?",
                    [norm["sessionId"], ctx["turnId"]])
        return " AND " + col + "=?", [norm["sessionId"]]
    if kind == "session":
        if ctx.get("ua"):
            if ctx.get("uaSub"):
                return (" AND (" + col + "=? OR (" + col +
                        " IN (SELECT id FROM session WHERE parent_id=?)"
                        " AND " + _UD_UA_SOURCE_IN.format(a=alias) + "))",
                        [norm["sessionId"], norm["sessionId"]])
            children = ctx.get("uaChildren") or []
            return (" AND " + col + " IN (" + ",".join("?" * (len(children) + 1)) + ")"
                    " AND (+" + col + "=? OR " + _UD_UA_SOURCE_IN.format(a=alias) + ")",
                    [norm["sessionId"]] + children + [norm["sessionId"]])
        return " AND " + col + "=?", [norm["sessionId"]]
    if kind == "project":
        ids = ctx.get("projIds") or []
        if ids and len(ids) <= _UD_IN_CHUNK:
            return (" AND " + col + " IN (" + ",".join("?" * len(ids)) + ")", list(ids))
        project_sql = _UD_CHART_PROJ_IN_SQL if _ud_chart_scope(norm) else _UD_PROJ_IN_SQL
        return (" AND " + col + " IN " + project_sql,
                [_SUB_PREFIX_LEN, norm["projectId"], norm["projectId"], norm["anchor"]] * 2)
    return "", []


def _ud_window_frag(win):
    if win is None:
        return "", []
    return " AND m.completed_at>=? AND m.completed_at<?", [win[0], win[1]]


def _ud_q_frag(norm):
    r"""q 只匹配 model_id / provider_id 归一名（LIKE + ESCAPE '\'，转义序 =
    先 \→\\ 再 %→\%、_→\_，复用 _tool_like_escape）；不进 message/part 表。
    model 为精确筛选（普通详情保留 SQLite 规则；图表下钻使用与统计卡一致的 Python lower）。"""
    sql, params = "", []
    if norm["q"]:
        pat = "%" + _tool_like_escape(norm["q"]) + "%"
        sql = " AND (m.model_id LIKE ? ESCAPE '\\' OR m.provider_id LIKE ? ESCAPE '\\')"
        params = [pat, pat]
    if norm["model"]:
        sql += " AND zu_chart_model_lower(m.model_id)=?" if norm.get("chartRange") else " AND lower(m.model_id)=lower(?)"
        params.append(norm["model"].lower() if norm.get("chartRange") else norm["model"])
    if norm.get("provider"):
        sql += " AND m.provider_id COLLATE BINARY=?" if norm.get("chartRange") else " AND lower(m.provider_id)=lower(?)"
        params.append(norm["provider"])
    if norm.get("agent"):
        sql += " AND m.agent COLLATE BINARY=?" if norm.get("chartRange") else " AND m.agent=?"
        params.append(norm["agent"])
    if norm.get("source"):
        # "unknown" 命中 NULL 与空串（聚合桶把两者都归 unknown，见 _ud_chart_aggregate
        # 注释）；其余原值精确绑定。NULL 是历史主请求的原生形态，绝不归并 main_turn。
        if norm["source"] == "unknown":
            sql += " AND (m.query_source IS NULL OR m.query_source='')"
        else:
            sql += " AND m.query_source=?"
            params.append(norm["source"])
    return sql, params


def _ud_round1(v):
    r = round(v, 1)
    return int(r) if r == int(r) else r


def _ud_row_rate(row, covers):
    """单行速率口径 = usage_stats.request_stats（生成窗口 = _row_gen_ms 同源：
    含思考段/Claude 默认 started_at 窗、covers 提供者保持首字窗；200ms–1h 有效
    窗 + 输出>0 才评分；无效样本绝不冒充 0 t/s）。"""
    gen = _row_gen_ms(row, covers)
    output = row.get("output_tokens") or 0
    ttft = row.get("time_to_first_token_ms")
    reason = None
    if gen is None:
        reason = "missingGenerationWindow"
    elif not (_TPS_MIN_GEN_MS <= gen < _TPS_MAX_GEN_MS):
        reason = "generationWindowOutOfRange"
    elif output <= 0:
        reason = "noOutput"
    rated = reason is None
    ttft_ok = (isinstance(ttft, (int, float)) and not isinstance(ttft, bool) and ttft >= 0)
    return {
        "genMs": gen,
        "ttftMs": ttft if ttft_ok else None,
        "tokPerSec": (output / gen * 1000) if rated else None,
        "rated": rated,
        "output": output,
        "reason": reason,
    }


def _ud_group_cost(model, provider, inp, out, cr, cw):
    """一组 (model, provider) 的美元费用与分项。舍入序逐字复制
    token_pricing.compute_group_cost（token 钳 0、bare=max(0,inp−cr−cw)、单组
    /1e6 后 round 8 位）——Σ分项（未舍入）与合计同分子，分项只除 1e6 不再舍入，
    与合计差为浮点求和序（P0-A06 §3 容差语义）；token_pricing 变更时须同步。
    返回 None = 价表模块缺失（费用整体省略，绝不显示 0 假值）。"""
    if _pricing is None:
        return None
    inp = max(0.0, float(inp or 0))
    out = max(0.0, float(out or 0))
    cr = max(0.0, float(cr or 0))
    cw = max(0.0, float(cw or 0))
    try:
        rates = _pricing.lookup(model or "", provider or "")
        _, _key, tier = _pricing.lookup_full(model or "", provider or "")
        bare = max(0.0, inp - cr - cw)
        c_bare = bare * rates["input"]
        c_cr = cr * rates["cache_read"]
        c_cw = cw * rates["cache_write"]
        c_out = out * rates["output"]
        return {"total": round((c_bare + c_cr + c_cw + c_out) / 1e6, 8),
                "input": c_bare / 1e6, "cacheRead": c_cr / 1e6,
                "cacheWrite": c_cw / 1e6, "output": c_out / 1e6, "tier": tier}
    except Exception:
        return None


def _ud_merge_costs(groups):
    """groups: (canon_model, provider, Σin, Σout, Σcr, Σcw)。逐组 8 位舍入后求和
    再 8 位舍入（同 merge_model_costs 舍入序）。返回 (total, per_model, fuzzy)
    或 None=价表缺失；fuzzy=任一组 tier 非 exact。"""
    if _pricing is None:
        return None
    total = 0.0
    per = {}
    fuzzy = False
    for model, provider, inp, out, cr, cw in groups:
        c = _ud_group_cost(model, provider, inp, out, cr, cw)
        if c is None:
            return None
        if c["tier"] != "exact":
            fuzzy = True
        total += c["total"]
        if model:
            per[model] = round(per.get(model, 0.0) + c["total"], 8)
    return round(total, 8), per, fuzzy


def _ud_priced_tokens(named_groups):
    """pricingCoverage exact+fuzzy 集合口径的计价覆盖 token 合计与成本合计（overview
    costPerMillion 分子/分母；default 兜底档不可靠计价（可能偏差一个数量级，见
    token_pricing 头注），两侧都不入——review F-R1-04：分子分母必须同一有效集合）。
    named_groups: (canon_model, provider, total_tokens, inp, out, cache_read, cache_write)；
    返回 (priced_tokens, priced_cost)——两侧同为 exact+fuzzy 集合、成本分量公式与
    compute_group_cost 逐项一致（review F-R1-04：分子分母同一有效集合，default 兜底价
    两侧都不入）。价表缺失 → (0, 0)（费用键整组缺席，不会走到分母）。"""
    if _pricing is None:
        return 0, 0.0
    priced = 0
    priced_cost = 0.0
    for model, provider, total, inp, out, cr, cw in named_groups:
        try:
            rates, _key, tier = _pricing.lookup_full(model, provider)
        except Exception:
            continue
        if tier in ("exact", "fuzzy"):
            priced += total or 0
            bare = max(0.0, float(inp or 0) - float(cr or 0) - float(cw or 0))
            try:
                priced_cost += (bare * rates["input"] + float(cr or 0) * rates["cache_read"]
                                + float(cw or 0) * rates["cache_write"]
                                + float(out or 0) * rates["output"]) / 1e6
            except (KeyError, TypeError):
                pass
    return priced, round(priced_cost, 8)


def _ud_chart_order_safe(costs):
    """证明非负 float 分组无论先后，原卡 round(sum, 8) 均落在同一结果。"""
    if not costs or any(not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 for v in costs):
        return False
    with localcontext() as context:
        context.prec = 96
        values = [Decimal.from_float(float(v)) for v in costs]
        target = sum((Decimal(str(v)) for v in costs), Decimal(0))
        exact = sum(values, Decimal(0))
        # IEEE 754 相邻正数浮点相加的最坏累计误差；额外覆盖次正规数下溢。
        u = Decimal(2) ** -53
        count = max(0, len(values) - 1)
        gamma = count * u / (1 - count * u)
        err = abs(exact) * gamma + Decimal(2) ** -1074 * count
        ftarget = float(target)
        if not math.isfinite(ftarget):
            return False
        representation = abs(Decimal.from_float(ftarget) - target)
        return abs(exact - target) + err + representation < Decimal("0.000000005")


def _ud_chart_repeated_round_safe(costs):
    """证明任意顺序逐组 round(..., 8) 均等于十进制分组费用之和。"""
    if not costs or any(not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 for v in costs):
        return False
    with localcontext() as context:
        context.prec = 96
        amounts = [Decimal(str(v)) for v in costs]
        quantum = Decimal("0.00000001")
        if any(v / quantum != (v / quantum).to_integral_value() for v in amounts):
            return False
        if len(costs) == 1:
            return round(float(costs[0]), 8) == float(costs[0])
        target = sum(amounts, Decimal(0))
        if not math.isfinite(float(target)):
            return False
        # 归纳每次结果是精确 10^-8 单位目标的最近 float：加法前的前缀表示误差、
        # 当前组表示误差和本次相加的 IEEE 754 误差之和须严格小于半个单位。
        u, tiny = Decimal(2) ** -53, Decimal(2) ** -1074
        prefix_err = target * u + tiny
        group_err = max(abs(Decimal.from_float(float(v)) - amount)
                        for v, amount in zip(costs, amounts))
        add_err = (target + prefix_err + group_err) * u + tiny
        return prefix_err + group_err + add_err < quantum / 2


def _ud_chart_model_costs(items):
    """按前端遍历 items 的顺序分模型相加；小写只用于和原卡匹配。"""
    costs, names = {}, {}
    for item in items:
        model, amount = item.get("modelId"), item.get("costEstUsd")
        if (not isinstance(model, str) or not isinstance(amount, (int, float)) or
                isinstance(amount, bool) or not math.isfinite(amount) or amount < 0):
            return None
        key = model.lower()
        if key in names and names[key] != model:
            return None
        names[key] = model
        costs[key] = costs.get(key, 0.0) + amount
        if not math.isfinite(costs[key]):
            return None
    return {key: round(amount, 8) for key, amount in costs.items()}


def _ud_chart_cost_units(items, original):
    """校验精确 10^-8 美元单位与原卡总额、逐模型额一致后再附到图表行。"""
    with localcontext() as context:
        # 有限 double 的十进制展开最多约 309 位，另留八位用于美元单位。
        context.prec = 400

        def units(amount):
            if (not isinstance(amount, (int, float)) or isinstance(amount, bool) or
                    not math.isfinite(amount) or amount < 0):
                return None
            scaled = Decimal(str(amount)) * Decimal(100000000)
            if scaled != scaled.to_integral_value():
                return None
            value = int(scaled)
            # 单位作为字符串传递，但最终金额仍须能表示为有限 JSON number。
            return value if len(str(value)) <= 317 else None

        total, per_model, encoded = 0, {}, []
        for item in items:
            model = item.get("modelId")
            value = units(item.get("costEstUsd"))
            if not isinstance(model, str) or value is None:
                return False
            key = model.lower()
            total += value
            per_model[key] = per_model.get(key, 0) + value
            encoded.append(str(value))
        target = units(original[0])
        targets = {key: units(value) for key, value in original[1].items()}
        if target is None or total != target or per_model != targets:
            return False
        for item, value in zip(items, encoded):
            item["costUnits"] = value
        return True


def _ud_chart_cost_adjust(groups, bases, model_names, cost_kind=None):
    """仅修可严格证明的 8 位舍入尾差；失败返回原因，不修改原卡口径。"""
    limit = (1 << 53) - 1
    quantum = Decimal("0.00000001")
    half = quantum / 2
    buckets = {}
    for key, item in groups.items():
        pair = (key[1], key[2])
        buckets.setdefault(pair, []).append((key, item))
    grouped_bases = []
    for basis in bases:
        by_pair = {}
        for (model_key, provider, _partition, _variant), parts in basis.items():
            by_pair.setdefault((model_key, provider), []).append(parts)
        grouped_bases.append(by_pair)

    def components(parts):
        if any(not isinstance(v, int) or isinstance(v, bool) or abs(v) > limit for v in parts):
            return None
        inp, out, cr, cw = (max(0, v) for v in parts)
        return (max(0, inp - cr - cw), out, cr, cw)

    def measure(parts, cost, rates):
        vec = components(parts)
        if vec is None or not isinstance(cost, (int, float)) or not math.isfinite(cost) or cost < 0:
            return None
        exact = sum((Decimal(v) * r for v, r in zip(vec, rates)), Decimal(0)) / Decimal(1000000)
        rounded = Decimal(str(cost))
        units = rounded / quantum
        if abs(rounded - exact) > half or units != units.to_integral_value():
            return None
        return vec, int(units), exact / quantum - units

    with localcontext() as context:
        context.prec = 96
        canonical_costs = []
        canonical_models = {}
        for pair, entries in buckets.items():
            model, provider = model_names[pair[0]], pair[1]
            try:
                price = _pricing.lookup(model, provider)
                values = [price[k] for k in ("input", "output", "cache_read", "cache_write")]
                if any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) or v < 0 for v in values):
                    return "missing_data"
                rates = [Decimal.from_float(float(v)) for v in values]
            except Exception:
                return "missing_data"
            measured = []
            bucket_vec = [0, 0, 0, 0]
            for key, item in entries:
                parts = [item[k] for k in ("input", "output", "cacheRead", "cacheWrite")]
                result = measure(parts, item.get("costEstUsd"), rates)
                if result is None:
                    return "cost_mismatch"
                vec, units, remainder = result
                bucket_vec = [a + b for a, b in zip(bucket_vec, vec)]
                measured.append([key, item, units, remainder])
            targets = []
            for basis_index, basis in enumerate(grouped_bases):
                basis_vec, target, count = [0, 0, 0, 0], 0, 0
                for parts in basis.get(pair, ()):
                    price_group = _ud_group_cost(model, provider, *parts)
                    if price_group is None:
                        return "missing_data"
                    result = measure(parts, price_group.get("total"), rates)
                    if result is None:
                        return "cost_mismatch"
                    vec, units, _ = result
                    basis_vec = [a + b for a, b in zip(basis_vec, vec)]
                    target += units
                    count += 1
                    if cost_kind in ("today", "all_projects") and basis_index == len(grouped_bases) - 1:
                        canonical_costs.append(price_group["total"])
                        canonical_models.setdefault(pair[0], []).append(price_group["total"])
                if count == 0 or basis_vec != bucket_vec:
                    return "cost_mismatch"
                targets.append((target, count))
            if not targets or any(target != targets[0][0] for target, _ in targets):
                return "cost_mismatch"
            delta = targets[0][0] - sum(row[2] for row in measured)
            if 2 * abs(delta) > len(measured) + min(count for _, count in targets):
                return "cost_mismatch"
            if delta:
                # 优先修正低估/高估最多的桶；相同余数以桶起点、模型、供应商、Agent 排序。
                measured.sort(key=lambda row: ((-row[3] if delta > 0 else row[3]), row[0]))
                eligible = [row for row in measured if row[2] + row[3] > 0] if delta > 0 else measured
                while delta and eligible:
                    pending = []
                    for row in eligible:
                        if not delta:
                            break
                        if delta > 0:
                            row[2] += 1
                            delta -= 1
                        elif row[2] > 0:
                            row[2] -= 1
                            delta += 1
                        if delta > 0 or row[2] > 0:
                            pending.append(row)
                    eligible = pending
                if delta:
                    return "cost_mismatch"
            for _key, item, units, _remainder in measured:
                item["costEstUsd"] = float(Decimal(units) * quantum)
        if canonical_costs and not _ud_chart_order_safe(canonical_costs):
            return "cost_mismatch"
        if canonical_models:
            model_costs = _ud_chart_model_costs([groups[key] for key in sorted(groups)])
            if model_costs is None or model_costs.keys() != canonical_models.keys():
                return "cost_mismatch"
            for key, costs in canonical_models.items():
                # 原卡的 merge_model_costs 不把空模型名计入 per_model。
                if key:
                    if not _ud_chart_repeated_round_safe(costs):
                        return "cost_mismatch"
                    expected = float(sum((Decimal(str(v)) for v in costs), Decimal(0)))
                else:
                    expected = 0.0
                if model_costs[key] != expected:
                    return "cost_mismatch"
    return None


class _UdChartBoundaryUnavailable(Exception):
    """系统无法可靠求出图表桶的本地时间边界。"""


def _ud_chart_time_range(ts, bucket):
    """查找可表示的本地时间桶；触及纪元时明确返回截断标记。"""
    if (not isinstance(ts, (int, float)) or isinstance(ts, bool) or ts <= 0 or
            ts >= _UD_MS_MAX or not math.isfinite(ts)):
        raise _UdChartBoundaryUnavailable()

    def time_key(sec):
        # Windows CRT 可能拒绝负秒，详情请求也不能表达 _UD_MS_MAX 及以上的边界。
        if sec < 0 or sec * 1000 >= _UD_MS_MAX:
            return None
        try:
            local = time.localtime(sec)
        except (OSError, OverflowError, ValueError):
            return None
        day = (local.tm_year, local.tm_mon, local.tm_mday)
        return day + (local.tm_hour, local.tm_isdst) if bucket == "hour" else day

    second = int(ts // 1000)
    key = time_key(second)
    if key is None:
        raise _UdChartBoundaryUnavailable()
    # 二分实际墙钟边界，保留重复小时及半小时跳变；绝不探测纪元之前。
    span = 7200 if bucket == "hour" else 172800
    lo, hi = max(0, second - span), second
    left_key = time_key(lo)
    if left_key is None:
        raise _UdChartBoundaryUnavailable()
    clipped = left_key == key and lo == 0
    if left_key == key and not clipped:
        raise _UdChartBoundaryUnavailable()
    if clipped:
        start = 0
    else:
        while lo + 1 < hi:
            mid = (lo + hi) // 2
            if time_key(mid) == key:
                hi = mid
            else:
                lo = mid
        start = hi * 1000
    lo, hi = second, min(second + span, (_UD_MS_MAX - 1) // 1000)
    if hi <= lo or time_key(hi) == key:
        raise _UdChartBoundaryUnavailable()
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if time_key(mid) == key:
            lo = mid
        else:
            hi = mid
    # 平台若在找到下一个实际桶之前就拒绝转换，不能把上限冒充桶终点。
    if time_key(hi) is None:
        raise _UdChartBoundaryUnavailable()
    return (start, hi * 1000, clipped)


def _ud_chart_aggregate(rows, covers, bucket, max_groups=2000, ttft_all=False, ctx_ua=False, cost_status=None,
                        cost_kind=None, project_chunks=None, child_turn=False, ua_sid=None):
    """按时间、模型、供应商、Agent、query_source（NULL/空 → "unknown" 桶）合并
    真实请求；不丢弃超限组。

    返回 None 表示超限。输出保留可加的分子和分母，供不同维度再次合并，
    不先平均速度或首字延迟。费用按每个桶中的模型/供应商组统一估算；
    每行带 inputKnown/cacheReadKnown/cacheWriteKnown/reasoningKnown 独立
    已知标志（组内 NULL/非数值行计数=0 才 known，不复用 tokensKnown 等）。
    ua_sid（Issue #862 P2，统一范围时=scope sessionId）：每组输出 ua 字段——
    组内全部行来自子会话=1、全部来自本会话=0、混合=2；legacy 不带该键。
    """
    groups = {}
    model_names = {}
    # 不同卡的原费用分组并不完全相同：会话/轮按原始模型与供应商，项目另按
    # 500 会话分片，今日兼容原始分组与增量 lower 分组，全部项目按 lower 分组。
    basis_kinds = (["raw", "canonical"] if cost_kind == "today" else
                   ["raw"] if cost_kind in ("turn", "session") else
                   ["project"] if cost_kind == "project" else ["canonical"])
    bases = [{} for _ in basis_kinds]
    basis_capped = False
    buckets = set()
    # 按实际本地日/小时缓存；不能用固定 24 小时推导夏令时变更日。
    ranges = []

    def time_range(ts):
        for lo, hi, clipped in ranges:
            if lo <= ts < hi:
                return lo, hi, clipped
        result = _ud_chart_time_range(ts, bucket)
        ranges.append(result)
        return result

    for row in rows:
        ts = row.get("completed_at")
        if not isinstance(ts, (int, float)) or isinstance(ts, bool) or ts <= 0:
            continue
        if ts >= _UD_MS_MAX or not math.isfinite(ts):
            raise _UdChartBoundaryUnavailable()
        start, end, clipped = time_range(ts)
        buckets.add(start)
        if len(buckets) > 366:
            return None
        raw_model = row.get("model_id")
        raw_provider = row.get("provider_id")
        model = raw_model or ""
        model_key = model.lower()
        model_names[model_key] = _canon_model_name(model_names.get(model_key), model)
        provider = raw_provider or ""
        agent = row.get("agent") or ""
        source = row.get("query_source")
        # NULL/空 query_source 是历史主请求的原生形态 → "unknown" 未知桶；
        # 绝不归并 main_turn（历史归属迁移未授权），其余原值保留。
        source_key = source if isinstance(source, str) and source else "unknown"
        key = (start, model_key, provider, agent, source_key)
        if key not in groups:
            if len(groups) >= max_groups:
                return None
            groups[key] = {"bucketStartMs": start, "bucketEndMs": end,
                           "bucketClipped": clipped, "bucketDrillable": not clipped,
                           "modelId": model, "modelKey": model_key,
                           "providerId": provider, "agent": agent,
                           "sourceKey": source_key, "requests": 0,
                           "total": 0, "input": 0, "output": 0, "cacheRead": 0,
                           "cacheWrite": 0, "ratedOutput": 0, "ratedGenMs": 0,
                           "ttftSumMs": 0, "ttftSamples": 0, "tokensKnown": True,
                           "cacheKnown": True, "costKnown": True,
                           "inputMissing": 0, "cacheReadMissing": 0,
                           "cacheWriteMissing": 0, "reasoningMissing": 0,
                           "uaMain": 0, "uaChild": 0}
        item = groups[key]
        item["requests"] += 1
        if ua_sid is not None:
            if row.get("session_id") == ua_sid:
                item["uaMain"] += 1
            else:
                item["uaChild"] += 1
        for field, column in (("total", "computed_total_tokens"), ("input", "input_tokens"),
                              ("output", "output_tokens"), ("cacheRead", "cache_read_input_tokens"),
                              ("cacheWrite", "cache_creation_input_tokens")):
            value = row.get(column)
            if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
                item[field] += value
                if field != "total" and (not isinstance(value, int) or abs(value) > (1 << 53) - 1):
                    item["costKnown"] = False
            elif field == "total":
                item["tokensKnown"] = False
            elif field == "cacheRead":
                item["cacheKnown"] = False
                item["costKnown"] = False
                item["cacheReadMissing"] += 1
            else:
                item["costKnown"] = False
                if field == "input":
                    item["cacheKnown"] = False
                    item["inputMissing"] += 1
                elif field == "cacheWrite":
                    item["cacheWriteMissing"] += 1
        # reasoning 的已知语义 = 该行 reasoning_tokens IS NOT NULL（0 是已知）；
        # 病态类型（非数值）与上方同口径计为缺失。
        rv = row.get("reasoning_tokens")
        if not (isinstance(rv, (int, float)) and not isinstance(rv, bool) and math.isfinite(rv)):
            item["reasoningMissing"] += 1
        if not basis_capped:
            for basis, kind in zip(bases, basis_kinds):
                partition = None
                if kind == "project":
                    partition = (project_chunks or {}).get(row.get("session_id"))
                    if partition is None:
                        basis_capped = True
                        break
                # 原卡 SQL 的原始分组区分 NULL 与空字符串，即使计价查询均按空串。
                variant = (model, raw_model is None, raw_provider is None) if kind in ("raw", "project") else model_key
                bkey = (model_key, provider, partition, variant)
                if bkey not in basis:
                    if len(basis) >= max_groups:
                        basis_capped = True
                        break
                    basis[bkey] = [0, 0, 0, 0]
                acc = basis[bkey]
                for idx, column in enumerate(("input_tokens", "output_tokens",
                                              "cache_read_input_tokens", "cache_creation_input_tokens")):
                    v = row.get(column)
                    if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
                        acc[idx] += v
        ttft = row.get("time_to_first_token_ms")
        if (ttft_all or ctx_ua or source in (None, "main_turn")) and isinstance(ttft, (int, float)) and not isinstance(ttft, bool) and math.isfinite(ttft) and ttft > 0:
            item["ttftSumMs"] += ttft
            item["ttftSamples"] += 1
        rate_source = ctx_ua or source is None or (source in ("subagent", "workflow_child") if child_turn else source == "main_turn")
        if rate_source:
            rate = _ud_row_rate(row, covers)
            if rate["rated"]:
                item["ratedOutput"] += rate["output"]
                item["ratedGenMs"] += rate["genMs"]
    items = []
    cost_reason = "cost_mismatch" if basis_capped else None
    for key in sorted(groups):
        item = groups[key]
        item["modelId"] = model_names[key[1]]
        if ua_sid is not None:
            ua_main, ua_child = item.pop("uaMain"), item.pop("uaChild")
            item["ua"] = 1 if ua_main == 0 else (0 if ua_child == 0 else 2)
        else:
            item.pop("uaMain", None)
            item.pop("uaChild", None)
        # 每字段独立已知标志按本组缺失计数产出（缺失计数=0 才 known），
        # 不得被任何跨组聚合 SUM 抹平；内部计数键不随 frame 外发。
        item["inputKnown"] = item.pop("inputMissing") == 0
        item["cacheReadKnown"] = item.pop("cacheReadMissing") == 0
        item["cacheWriteKnown"] = item.pop("cacheWriteMissing") == 0
        item["reasoningKnown"] = item.pop("reasoningMissing") == 0
        cost = (_ud_group_cost(item["modelId"], item["providerId"], item["input"],
                               item["output"], item["cacheRead"], item["cacheWrite"])
                if item["costKnown"] else None)
        if cost is not None:
            item["costEstUsd"] = cost["total"]
            item["tier"] = cost["tier"]
        else:
            cost_reason = "missing_data"
        items.append(item)
    if cost_reason is None:
        cost_reason = _ud_chart_cost_adjust(groups, bases, model_names, cost_kind=cost_kind)
    if cost_reason is not None:
        for item in items:
            item.pop("costEstUsd", None)
            item.pop("tier", None)
    if cost_status is not None:
        cost_status.update({"costAvailable": cost_reason is None, "costReason": cost_reason})
    return items


def _ud_chart_card_cost(con, norm, ctx, win):
    """复算原卡总额及每模型 float 累加；显式限缩窗口时不冒充原卡。"""
    if _pricing is None or norm["fromMs"] is not None or norm["toMs"] is not None:
        return None
    kind = ctx["kind"]

    def from_models(result):
        models, total = result
        if models is None or total is None:
            return None
        per = {}
        for item in models:
            model, cost = item.get("model"), item.get("cost_usd")
            if not isinstance(model, str) or not isinstance(cost, (int, float)) or not math.isfinite(cost):
                return None
            key = model.lower()
            if key in per:
                return None
            per[key] = cost
        return total, per

    def from_groups(groups, names):
        total, per = _pricing.merge_model_costs(groups)
        # 空模型名在原卡模型明细中展示 0，而总额仍包含该组。
        return total, {key: per.get(name, 0.0) for key, name in names.items()}

    try:
        if ctx.get("ua") and kind in ("session", "turn"):
            # Issue #862 P2 统一范围锚点：统一集合（主 ∪ C(S)/确认子）单次
            # (model,provider) GROUP BY 复算——与图表 raw 基组同一聚合形状与舍入
            # 序（按分区各自 merge 再相加会在 1e-8 位漂移，units 精确核对必炸）。
            # 门控强度不变：仍是独立于分桶聚合的整卡复算，任一环不可计价 → None
            # （cost_mismatch）。
            if kind == "session":
                if ctx.get("uaSub"):
                    cond = ("(session_id=? OR (query_source in"
                            " ('subagent','workflow_child') AND session_id IN"
                            " (SELECT id FROM session WHERE parent_id=?)))")
                    args = [norm["sessionId"], norm["sessionId"]]
                else:
                    children = ctx.get("uaChildren") or []
                    if children:
                        cond = ("(session_id=? OR (query_source in"
                                " ('subagent','workflow_child') AND session_id IN ("
                                + ",".join("?" * len(children)) + ")))")
                        args = [norm["sessionId"]] + children
                    else:
                        cond, args = "session_id=?", [norm["sessionId"]]   # 空子分区=主卡
            else:
                children = ctx.get("uaChildren") or []
                cond = ("((session_id=? AND turn_id=?) OR (query_source in"
                        " ('subagent','workflow_child') AND session_id IN ("
                        + ",".join("?" * len(children)) + ")))")
                args = [norm["sessionId"], ctx["turnId"]] + children
            return from_models(_scope_models_cost(con, cond, args))
        if kind == "turn":
            return from_models(_scope_models_cost(con, "session_id=? and turn_id=?",
                                                (norm["sessionId"], ctx["turnId"])))
        if kind == "session":
            return from_models(_session_models_cost(con, norm["sessionId"]))
        if kind == "today":
            day_end = _ud_chart_time_range(win[1], "day")[1]
            return from_models(_scope_models_cost(con, "completed_at between ? and ?", (win[0], day_end)))
        if kind == "project":
            raw_groups, names = [], {}
            ids = ctx["projIds"]
            for i in range(0, len(ids), 500):
                part = ids[i:i + 500]
                qm = ",".join("?" * len(part))
                for r in con.execute(
                    "SELECT m.model_id, m.provider_id, count(*),"
                    " coalesce(sum(m.computed_total_tokens),0), coalesce(sum(m.input_tokens),0),"
                    " coalesce(sum(m.output_tokens),0), coalesce(sum(m.cache_read_input_tokens),0),"
                    " coalesce(sum(m.cache_creation_input_tokens),0) FROM model_usage m"
                    " WHERE m.status='completed' AND m.session_id IN (" + qm + ")"
                    " GROUP BY m.model_id, m.provider_id", part):
                    model = r[0] or ""
                    names[model.lower()] = _canon_model_name(names.get(model.lower()), model)
                    raw_groups.append((model, r[1] or "", r[4], r[5], r[6], r[7]))
            groups = [(names[model.lower()], provider, inp, out, cr, cw)
                      for model, provider, inp, out, cr, cw in raw_groups]
            return from_groups(groups, names)
        if kind == "all_projects":
            names, groups = {}, {}
            for r in con.execute(
                "SELECT session_id, model_id, provider_id, count(*),"
                " coalesce(sum(input_tokens),0), coalesce(sum(output_tokens),0),"
                " coalesce(sum(cache_read_input_tokens),0), coalesce(sum(cache_creation_input_tokens),0),"
                " coalesce(sum(computed_total_tokens),0) FROM model_usage WHERE status='completed'"
                " GROUP BY session_id, model_id, provider_id"):
                model, provider = r[1] or "", r[2] or ""
                key = model.lower()
                names[key] = _canon_model_name(names.get(key), model)
                acc = groups.setdefault((key, provider), [0, 0, 0, 0])
                for i in range(4):
                    acc[i] += r[4 + i]
            cost_groups = [(names[model], provider, *parts) for (model, provider), parts in groups.items()]
            return from_groups(cost_groups, names) if groups else None
    except Exception:
        return None
    return None


def _ud_view_chart(con, norm, ctx, win, cur, warnings):
    """四卡图表查询：全范围有界取样，超过任一上限则不返回残缺排行。"""
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    # 原卡完整范围还可能包含无法落桶的已完成行。只做存在性检查，发现首行即停；
    # 本日卡的原窗口本就排除其他日期，不能将缺失时间或昨日计入今日缺失。
    if ctx["kind"] == "today":
        try:
            day_end = _ud_chart_time_range(win[1], "day")[1]
        except _UdChartBoundaryUnavailable:
            return {"error": "scope_unsupported"}
        if win[0] == 0:
            # 负时间可能落在今日的纪元前部分；Windows 上无法可靠判断归属。
            if con.execute("SELECT 1 FROM model_usage m WHERE m.status='completed'" + sf +
                           " AND m.completed_at<0 LIMIT 1", sp).fetchone() is not None:
                return {"error": "scope_unsupported"}
            bad_time = "(m.completed_at=0 OR (m.completed_at>=? AND m.completed_at<=?))"
        else:
            bad_time = "m.completed_at>=? AND m.completed_at<=?"
        bad_params = [win[1], day_end]
    else:
        bad_time = ("(m.completed_at IS NULL OR typeof(m.completed_at) NOT IN ('integer','real')"
                    " OR m.completed_at<=0 OR m.completed_at>=?)")
        bad_params = [win[1]]
    incomplete = con.execute("SELECT 1 FROM model_usage m WHERE m.status='completed'" + sf +
                             " AND " + bad_time + " LIMIT 1", sp + bad_params).fetchone() is not None
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    cols = _tool_usage_columns(con, "model_usage")
    agent_col = "m.agent" if "agent" in cols else "NULL"
    sql = ("SELECT m.session_id, m.model_id, m.provider_id, " + agent_col + " AS agent, m.query_source,"
           " m.started_at, m.first_token_at, m.completed_at, m.time_to_first_token_ms,"
           " m.input_tokens, m.output_tokens, m.reasoning_tokens, m.computed_total_tokens,"
           " m.cache_read_input_tokens, m.cache_creation_input_tokens"
           " FROM model_usage m WHERE " + where + " LIMIT ?")
    query_params = params + [_UD_CHART_MAX_ROWS + 1]
    _ud_probe_fullscan(con, sql, query_params, warnings)
    cursor = con.execute(sql, query_params)
    names = [col[0] for col in cursor.description]
    info = {"count": 0, "first": None, "last": None}

    class ChartLimitExceeded(Exception):
        pass

    def stream():
        for raw in cursor:
            info["count"] += 1
            if info["count"] > _UD_CHART_MAX_ROWS:
                raise ChartLimitExceeded()
            row = dict(zip(names, raw))
            ts = row.get("completed_at")
            if isinstance(ts, (int, float)) and not isinstance(ts, bool) and ts > 0:
                info["first"] = ts if info["first"] is None else min(info["first"], ts)
                info["last"] = ts if info["last"] is None else max(info["last"], ts)
            yield row

    bucket = "hour" if ctx["kind"] in ("turn", "today") else "day"
    covers = _provider_first_token_cover_rules(con, use_cache=False)
    cost_status = {}
    child_turn = False
    if ctx["kind"] == "turn":
        sid = norm["sessionId"]
        child_turn = sid.startswith(("sess_subagent_", "sess_dwf-"))
        if not child_turn and "parent_id" in _tool_usage_columns(con, "session"):
            srow = con.execute("SELECT parent_id FROM session WHERE id=?", (sid,)).fetchone()
            child_turn = bool(srow and srow[0])
    project_chunks = ({sid: i // 500 for i, sid in enumerate(ctx["projIds"])}
                      if ctx["kind"] == "project" else None)
    try:
        items = _ud_chart_aggregate(stream(), covers, bucket, ttft_all=ctx["kind"] in ("project", "all_projects"),
                                    ctx_ua=ctx.get("ua", False),
                                    cost_status=cost_status, cost_kind=ctx["kind"], project_chunks=project_chunks,
                                    child_turn=child_turn,
                                    ua_sid=norm["sessionId"] if ctx.get("ua") else None)
    except ChartLimitExceeded:
        return {"error": "sample_capped", "meta": {"candidateRows": info["count"]}}
    except _UdChartBoundaryUnavailable:
        return {"error": "scope_unsupported", "meta": {"candidateRows": info["count"]}}
    if items is None:
        return {"error": "sample_capped", "meta": {"candidateRows": info["count"]}}
    if incomplete:
        warnings.append("partial_sessions")
        cost_status.update({"costAvailable": False, "costReason": "missing_data"})
        for item in items:
            item.pop("costEstUsd", None)
            item.pop("tier", None)
    elif items and cost_status.get("costAvailable"):
        original = _ud_chart_card_cost(con, norm, ctx, win)
        model_costs = _ud_chart_model_costs(items)
        if (original is None or model_costs is None or
                round(sum(item["costEstUsd"] for item in items), 8) != original[0] or
                model_costs != original[1] or not _ud_chart_cost_units(items, original)):
            cost_status.update({"costAvailable": False, "costReason": "cost_mismatch"})
            for item in items:
                item.pop("costEstUsd", None)
                item.pop("costUnits", None)
                item.pop("tier", None)
    if not items:
        return {"items": [], "status": "partial" if incomplete else "empty", "totalCount": None,
                "meta": {"bucket": bucket, "agentAvailable": "agent" in cols,
                         "trafficAvailable": False, "failuresAvailable": False,
                         "candidateRows": info["count"], "windowStartMs": win[0],
                         "windowEndMs": win[1], **cost_status}}
    if any(item.get("tier") not in (None, "exact") for item in items):
        warnings.append("cost_fuzzy")
    rng = (info["first"], info["last"])
    return {"items": items, "totalCount": None, "dataRange": rng,
            "coverage": {"firstMs": rng[0], "lastMs": rng[1]},
            "meta": {"bucket": bucket, "agentAvailable": "agent" in cols,
                     "trafficAvailable": False, "failuresAvailable": False,
                     "candidateRows": info["count"], "windowStartMs": win[0],
                     "windowEndMs": win[1], **cost_status}}


def _ud_page_range(rows, first_col, last_col):
    """页内行的实际覆盖窗（rows min/max），空页返回 (0, 0)。"""
    lo = hi = None
    for r in rows:
        a, b = r.get(first_col), r.get(last_col)
        if a is not None and (lo is None or a < lo):
            lo = a
        if b is not None and (hi is None or b > hi):
            hi = b
    return (lo or 0, hi or 0)


def _ud_view_overview(con, norm, ctx, win, cur, warnings):
    """总览（≤6 条 SQL：作用域解析另计）：1 全量条件聚合（覆盖窗/会话数/轮数/
    main_turn >0 均值分量）+ 1 main_turn 行扫描（加权均速分量，单行口径 =
    _ud_row_rate）+ 1 (model,provider) 分组（费用）+ covers 探测；project scope
    另 1 条同项目被排除行计数（partial_sessions）。"""
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    rate_filter = "1=1" if ctx.get("ua") else _UD_MAIN_TURN   # v321/F02：统一范围=全行集
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    agg = _ud_rows(con, (
        "SELECT count(*) AS requests,"
        " coalesce(sum(m.input_tokens),0) AS input,"
        " coalesce(sum(m.output_tokens),0) AS output,"
        " coalesce(sum(m.reasoning_tokens),0) AS reasoning,"
        " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
        " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write,"
        " coalesce(sum(m.computed_total_tokens),0) AS total,"
        " min(m.completed_at) AS first_ms, max(m.completed_at) AS last_ms,"
        " count(distinct m.session_id) AS sessions,"
        " count(distinct m.session_id||'/'||coalesce(m.turn_id,'')) AS turns,"
        " sum(case when " + rate_filter + " and m.duration_ms>0 then m.duration_ms end) AS dur_pos,"
        " sum(case when " + rate_filter + " and m.duration_ms>0 then 1 end) AS dur_n,"
        " sum(case when " + rate_filter + " and m.time_to_first_token_ms>0 then m.time_to_first_token_ms end) AS ttft_pos,"
        " sum(case when " + rate_filter + " and m.time_to_first_token_ms>0 then 1 end) AS ttft_n"
        " FROM model_usage m WHERE " + where), params)
    if not agg:
        return {"items": []}
    a = agg[0]
    if a["requests"] == 0:
        return {"items": []}
    if ctx["kind"] == "project" and norm["projectId"] and win is not None:
        # 修订 v2 §3 partial_sessions：同 project_id 但在「主会话+直系一层」集合外
        # （跨代孙会话/目录碰撞排除）存在完成行 → 数据完整性注记。
        project_sql = _UD_CHART_PROJ_IN_SQL if _ud_chart_scope(norm) else _UD_PROJ_IN_SQL
        excl = con.execute(
            "SELECT count(*) FROM model_usage m JOIN session ps ON ps.id=m.session_id"
            " WHERE m.status='completed'" + wf + " AND ps.project_id=?"
            " AND m.session_id NOT IN " + project_sql,
            wp + [norm["projectId"], _SUB_PREFIX_LEN, norm["projectId"], norm["projectId"],
                  norm["anchor"], _SUB_PREFIX_LEN, norm["projectId"], norm["projectId"],
                  norm["anchor"]]).fetchone()
        if excl and excl[0]:
            warnings.append("partial_sessions")
    rate_rows = _ud_rows(con, (
        "SELECT m.output_tokens, m.reasoning_tokens, m.model_id, m.provider_id,"
        " m.started_at, m.first_token_at, m.completed_at, m.time_to_first_token_ms"
        " FROM model_usage m WHERE " + where + " AND " + rate_filter), params)
    covers = _provider_first_token_cover_rules(con, use_cache=False)
    rated_out = rated_gen = rated_n = total_output = 0
    for r in rate_rows:
        st = _ud_row_rate(r, covers)
        total_output += st["output"]
        if st["rated"]:
            rated_n += 1
            rated_out += st["output"]
            rated_gen += st["genMs"]
    groups = _ud_rows(con, (
        "SELECT m.model_id, m.provider_id,"
        " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
        " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
        " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write,"
        " coalesce(sum(m.computed_total_tokens),0) AS total"
        " FROM model_usage m WHERE " + where + " GROUP BY m.model_id, m.provider_id"), params)
    canon = {}
    cost_groups = []
    pricing_totals = []
    for g in groups:
        raw = g["model_id"] or ""
        key = raw.lower()
        name = _canon_model_name(canon.get(key), raw)
        canon[key] = name
        cost_groups.append((name, g["provider_id"] or "", g["input"], g["output"],
                            g["cache_read"], g["cache_write"]))
        pricing_totals.append((name, g["provider_id"] or "", g.get("total"),
                               g["input"], g["output"], g["cache_read"], g["cache_write"]))
    merged = _ud_merge_costs(cost_groups)
    if merged and merged[2]:
        warnings.append("cost_fuzzy")
    priced_tokens, priced_cost = _ud_priced_tokens(pricing_totals)
    item = {"requests": a["requests"], "input": a["input"], "output": a["output"],
            "total": a["total"]}
    bare = a["input"] - a["cache_read"] - a["cache_write"]
    if a["cache_read"] + a["cache_write"] > 0 and bare >= 0:
        item["bareInput"] = bare
    if a["reasoning"] > 0:
        item["reasoning"] = a["reasoning"]
        if a["output"] - a["reasoning"] >= 0:
            item["pureOutput"] = a["output"] - a["reasoning"]
    elif groups and all(hides_reasoning(g["model_id"]) for g in groups):
        item["reasoning"] = None   # center §3.1：范围内全是不上报思考的模型（Claude 系）→ 显式 null（渲染端「该模型不上报思考」），与「上报了但为 0（省略键）」区分
    if a["cache_read"] > 0:
        item["cacheRead"] = a["cache_read"]
    if a["cache_write"] > 0:
        item["cacheWrite"] = a["cache_write"]
    # A3 扩展区：比率/均值只在有效分母（及约束）成立时给键，绝不把缺失伪造为 0
    if a["input"] > 0:   # 同集合分子分母；分母 0 省键不显 0
        item["cacheHit"] = round(a["cache_read"] / a["input"], 4)
    if a["reasoning"] > 0 and a["output"] > 0 and a["reasoning"] <= a["output"]:
        item["reasoningShare"] = round(a["reasoning"] / a["output"], 4)
    if a["dur_n"]:
        item["averageDurationMs"] = int(round(a["dur_pos"] / a["dur_n"]))
    if a["ttft_n"]:
        item["averageTtftMs"] = int(round(a["ttft_pos"] / a["ttft_n"]))
    if rated_gen > 0:
        item["rateTps"] = _ud_round1(rated_out / (rated_gen / 1000))
        item["ratedRequests"] = rated_n
        item["unratedRequests"] = len(rate_rows) - rated_n
        if total_output > 0:
            item["rateCoverage"] = round(rated_out / total_output, 4)
    if math.isfinite(a["total"]):   # requests>0 已由顶部早退保证
        item["avgTokensPerRequest"] = int(round(a["total"] / a["requests"]))
    if math.isfinite(a["input"]):
        item["avgInputPerRequest"] = int(round(a["input"] / a["requests"]))
    if math.isfinite(a["output"]):
        item["avgOutputPerRequest"] = int(round(a["output"] / a["requests"]))
    if ctx["kind"] != "turn":
        item["sessions"] = a["sessions"]   # turn scope 无会话数格（center 规格 §3.1）
    item["turns"] = a["turns"]
    if merged:
        item["costEstUsd"] = merged[0]   # 0 是有效值；价表缺失时整组省略
        # A3 扩展区·费用组：沿用 _pricing 可用即开的既有门控（费用关全链路不出键）
        if math.isfinite(merged[0]):
            item["costPerRequest"] = round(merged[0] / a["requests"], 8)
            if priced_tokens > 0 and priced_cost > 0:
                # 分子=exact+fuzzy 组成本合计（与分母同集合）；default 兜底价成本不入
                # （可能偏差一个数量级），覆盖不全时此键是「已计价集合的每百万单价」
                item["costPerMillion"] = round(priced_cost / priced_tokens * 1e6, 4)
    # P4 §3.2：每轮平均费（SQL 预算 6→7，DEC-13⑤；轮身份=(session_id, coalesce(turn_id,''))）
    turn_meta = _ud_turn_costs(con, where, params, warnings, known_turns=a["turns"])
    coverage = {"firstMs": a["first_ms"] or 0, "lastMs": a["last_ms"] or 0}
    return {"items": [item], "coverage": coverage,
            "dataRange": (a["first_ms"] or 0, a["last_ms"] or 0),
            "meta": turn_meta}


def _ud_view_requests(con, norm, ctx, win, cur, warnings):
    """请求页（修订 v2 §5）：1 条数据 SQL（keyset LIMIT ?+1）+ covers 探测 +
    §4.4 例外 COUNT（turn/session/today 首页，扫描有界 LIMIT 10001）。
    turn scope 谓词 turn_id=? 不限 query_source，行带 querySource。"""
    cols = _tool_usage_columns(con, "model_usage")
    if norm.get("agent") and "agent" not in cols:
        return {"error": "scope_unsupported"}
    agent_col = "m.agent" if "agent" in cols else "NULL"
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    qf, qp = _ud_q_frag(norm)
    base_where = "m.status='completed'" + wf + sf + qf
    base_params = wp + sp + qp
    where, params = base_where, list(base_params)
    if cur:
        tv, key = cur["tv"], cur["key"]
        if norm["sort"] == "time_desc":
            where += " AND (m.completed_at<? OR (m.completed_at=? AND m.id<?))"
        else:
            where += (" AND (coalesce(m.computed_total_tokens,0)<?"
                      " OR (coalesce(m.computed_total_tokens,0)=? AND m.id<?))")
        params += [tv, tv, key]
    order = ("m.completed_at DESC, m.id DESC" if norm["sort"] == "time_desc"
             else "coalesce(m.computed_total_tokens,0) DESC, m.id DESC")
    sql = ("SELECT m.id, m.session_id, m.turn_id, m.query_source, m.provider_id, m.model_id,"
           " " + agent_col + " AS agent,"
           " m.started_at, m.first_token_at, m.completed_at, m.duration_ms,"
           " m.time_to_first_token_ms, m.input_tokens, m.output_tokens, m.reasoning_tokens,"
           " m.cache_creation_input_tokens, m.cache_read_input_tokens, m.computed_total_tokens"
           " FROM model_usage m WHERE " + where + " ORDER BY " + order + " LIMIT ?")
    rows = _ud_rows(con, sql, params + [norm["limit"] + 1])
    _ud_probe_fullscan(con, sql, params + [norm["limit"] + 1], warnings)
    has_more = len(rows) > norm["limit"]
    page = rows[:norm["limit"]]
    covers = _provider_first_token_cover_rules(con, use_cache=False)
    items = []
    any_fuzzy = False
    next_cursor = None
    for r in page:
        st = _ud_row_rate(r, covers)
        item = {"sessionId": r["session_id"], "completedAt": r["completed_at"] or 0,
                "id": r["id"]}
        if r["model_id"]:
            item["modelId"] = r["model_id"]
        if r["provider_id"]:
            item["providerId"] = r["provider_id"]
        if r["agent"]:   # 列缺失/NULL/空串省键（agent 为条件探测列）
            item["agent"] = r["agent"]
        if r["query_source"]:
            item["querySource"] = r["query_source"]
        if r["turn_id"]:
            item["turnId"] = r["turn_id"]
        if r["input_tokens"] is not None:
            item["input"] = r["input_tokens"]
        if r["output_tokens"] is not None:
            item["output"] = r["output_tokens"]
        if r["computed_total_tokens"] is not None:
            item["total"] = r["computed_total_tokens"]
        if (r["reasoning_tokens"] or 0) > 0:
            item["reasoning"] = r["reasoning_tokens"]
        if (r["cache_read_input_tokens"] or 0) > 0:
            item["cacheRead"] = r["cache_read_input_tokens"]
        if (r["cache_creation_input_tokens"] or 0) > 0:
            item["cacheWrite"] = r["cache_creation_input_tokens"]
        if isinstance(r["duration_ms"], int) and r["duration_ms"] > 0:
            item["durationMs"] = r["duration_ms"]
        if st["ttftMs"] is not None:
            item["ttftMs"] = st["ttftMs"]
        if st["genMs"] is not None:
            item["genMs"] = st["genMs"]
        if st["rated"]:
            item["rateTps"] = _ud_round1(st["tokPerSec"])
        if st["reason"]:
            item["rateUnavailableReason"] = st["reason"]
        c = _ud_group_cost(r["model_id"] or "", r["provider_id"] or "",
                           r["input_tokens"] or 0, r["output_tokens"] or 0,
                           r["cache_read_input_tokens"] or 0,
                           r["cache_creation_input_tokens"] or 0)
        if c is not None:
            item["costEstUsd"] = c["total"]   # 0 是有效值
            item["tier"] = c["tier"]
            if c["tier"] != "exact":
                any_fuzzy = True
        items.append(item)
    if has_more:
        last = page[-1]
        tv = (last["completed_at"] or 0) if norm["sort"] == "time_desc" \
            else (last["computed_total_tokens"] or 0)
        next_cursor = _ud_make_cursor(norm, win, tv, last["id"],
                                      ctx["turnId"] if ctx["kind"] == "turn" else None,
                                      ua=ctx.get("ua", False), ua_digest=ctx.get("uaDigest"))
    if any_fuzzy:
        warnings.append("cost_fuzzy")
    total_count = None
    if norm["cursor"] is None and norm["kind"] in ("turn", "session", "today"):
        # §4.4 例外（修订 v2 §6 有界扫描）：同筛选 COUNT，>10000 放弃回 null
        cnt = con.execute(
            "SELECT count(*) FROM (SELECT 1 FROM model_usage m WHERE "
            + base_where + " LIMIT " + str(_UD_COUNT_MAX + 1) + ")", base_params).fetchone()
        n = cnt[0] if cnt else 0
        if n <= _UD_COUNT_MAX:
            total_count = n   # 0 是有效计数（空页），>10000 才放弃回 null
    return {"items": items, "nextCursor": next_cursor, "totalCount": total_count,
            "dataRange": _ud_page_range(page, "completed_at", "completed_at")}


def _ud_view_models(con, norm, ctx, win, cur, warnings):
    """模型页（2 条 SQL：GROUP BY model_id, provider_id 范围分组 → Python 卷积成模型行 +
    provider 子行；main_turn 行扫描算各模型加权均速，单行口径 = _ud_row_rate，与总览同源）。
    排序/游标在模型行级 Python 侧完成（组数=模型×供应商，小）。
    meta.rangeTotal = 同范围 Token / 请求合计（占比分母，center 规格 §3.3；同 cost 视图锚点）。"""
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    qf, qp = _ud_q_frag(norm)
    rate_filter = "1=1" if ctx.get("ua") else _UD_MAIN_TURN   # v321/F02：统一范围=全行集
    where = "m.status='completed'" + wf + sf + qf
    params = wp + sp + qp
    rows = _ud_rows(con, (
        "SELECT m.model_id, m.provider_id, count(*) AS requests,"
        " count(distinct m.session_id) AS sessions,"
        " count(distinct m.session_id||'/'||coalesce(m.turn_id,'')) AS turns,"
        " coalesce(sum(m.computed_total_tokens),0) AS total,"
        " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
        " coalesce(sum(m.reasoning_tokens),0) AS reasoning,"
        " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
        " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write,"
        " min(m.completed_at) AS first_ms, max(m.completed_at) AS last_at"
        " FROM model_usage m WHERE " + where + " GROUP BY m.model_id, m.provider_id"), params)
    rate_rows = _ud_rows(con, (
        "SELECT m.output_tokens, m.reasoning_tokens, m.model_id, m.provider_id,"
        " m.started_at, m.first_token_at, m.completed_at, m.time_to_first_token_ms"
        " FROM model_usage m WHERE " + where + " AND " + rate_filter), params)
    covers = _provider_first_token_cover_rules(con, use_cache=False)
    rate_acc = {}   # (model_id, provider_id) → [rated_out, rated_gen]：有效样本的输出与生成窗口
    for r in rate_rows:
        st = _ud_row_rate(r, covers)
        if st["rated"]:
            acc = rate_acc.setdefault((r["model_id"] or "", r["provider_id"] or ""), [0, 0])
            acc[0] += st["output"]
            acc[1] += st["genMs"]
    models = {}
    range_total = range_requests = 0
    for g in rows:
        raw = g["model_id"] or ""
        key = raw.lower()
        mrow = models.get(key)
        if mrow is None:
            mrow = models[key] = {"modelId": "", "total": 0, "requests": 0,
                                  "turns": 0, "sessions": 0, "lastAt": None,
                                  "firstMs": None, "providers": [],
                                  "rated_out": 0, "rated_gen": 0}
        mrow["modelId"] = _canon_model_name(mrow["modelId"], raw)
        mrow["total"] += g["total"]
        mrow["requests"] += g["requests"]
        range_total += g["total"]
        range_requests += g["requests"]
        g_rate = rate_acc.get((g["model_id"] or "", g["provider_id"] or ""), (0, 0))
        mrow["rated_out"] += g_rate[0]
        mrow["rated_gen"] += g_rate[1]
        mrow["turns"] += g["turns"]
        mrow["sessions"] += g["sessions"]
        if g["last_at"] is not None and (mrow["lastAt"] is None or g["last_at"] > mrow["lastAt"]):
            mrow["lastAt"] = g["last_at"]
        if g["first_ms"] is not None and (mrow["firstMs"] is None or g["first_ms"] < mrow["firstMs"]):
            mrow["firstMs"] = g["first_ms"]
        mrow["providers"].append(g)
    mrows = list(models.values())
    if cur:
        tv, key = cur["tv"], cur["key"]
        if norm["sort"] == "token_desc":
            mrows = [m for m in mrows if m["total"] < tv
                     or (m["total"] == tv and m["modelId"] > key)]
        else:
            mrows = [m for m in mrows if m["requests"] < tv
                     or (m["requests"] == tv and m["modelId"] > key)]
    if norm["sort"] == "token_desc":
        mrows.sort(key=lambda m: (-m["total"], m["modelId"]))
    else:
        mrows.sort(key=lambda m: (-m["requests"], m["modelId"]))
    has_more = len(mrows) > norm["limit"]
    page = mrows[:norm["limit"]]
    items = []
    any_fuzzy = False
    for m in page:
        provs = sorted(m["providers"], key=lambda g: (g["provider_id"] or ""))
        sub_rows = []
        cost_groups = []
        first_tier = None
        for g in provs:
            name = m["modelId"]
            c = _ud_group_cost(name, g["provider_id"] or "", g["input"], g["output"],
                               g["cache_read"], g["cache_write"])
            sub = {"providerId": g["provider_id"] or "", "requests": g["requests"],
                   "total": g["total"]}
            if c is not None:
                sub["costEstUsd"] = c["total"]
                sub["tier"] = c["tier"]
                if first_tier is None:
                    first_tier = c["tier"]   # 显示价=首个 provider 牌价（同快照 prov_of 语义）
                if c["tier"] != "exact":
                    any_fuzzy = True
            sub_rows.append(sub)
            cost_groups.append((name, g["provider_id"] or "", g["input"], g["output"],
                                g["cache_read"], g["cache_write"]))
        merged = _ud_merge_costs(cost_groups)
        if merged and merged[2]:
            any_fuzzy = True
        item = {"modelId": m["modelId"], "total": m["total"], "requests": m["requests"],
                "turns": m["turns"], "sessions": m["sessions"],
                "providers": sub_rows}
        if m["lastAt"] is not None:
            item["lastAt"] = m["lastAt"]
        if m["rated_gen"] > 0:   # 加权均速 = Σ有效输出 ÷ Σ生成窗口（同总览 rateTps 口径）；无有效样本省略键，渲染端显 —
            item["avgTps"] = _ud_round1(m["rated_out"] / (m["rated_gen"] / 1000))
        if merged:
            item["costEstUsd"] = merged[0]
        if first_tier:
            item["tier"] = first_tier
        items.append(item)
    next_cursor = None
    if has_more and page:
        last = page[-1]
        tv = last["total"] if norm["sort"] == "token_desc" else last["requests"]
        next_cursor = _ud_make_cursor(norm, win, tv, last["modelId"],
                                      ctx["turnId"] if ctx["kind"] == "turn" else None,
                                      ua=ctx.get("ua", False), ua_digest=ctx.get("uaDigest"))
    if any_fuzzy:
        warnings.append("cost_fuzzy")
    return {"items": items, "nextCursor": next_cursor, "totalCount": None,
            "dataRange": _ud_page_range(page, "firstMs", "lastAt"),
            "meta": {"rangeTotal": {"total": range_total, "requests": range_requests}}}


def _ud_session_page(con, norm, ctx, win, cur, warnings, scope_turn_collapsed):
    """sessions 视图主体（也被 projects×project scope 复用，center 规格 §3.5）。
    SQL#1 = §5 处方（LEFT JOIN 含已删会话，HAVING keyset，LIMIT ?+1）；
    SQL#2 = 当页 ≤limit 行的 (session, model, provider) 计价分组（IN 单块，
    有界——行计价只对当页行做）。"""
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm, with_turn=not scope_turn_collapsed)
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    having, hparams = "", []
    if cur:
        tv, key = cur["tv"], cur["key"]
        col_total = "coalesce(sum(m.computed_total_tokens),0)"
        if norm["sort"] == "token_desc":
            having = " HAVING (" + col_total + "<? OR (" + col_total + "=? AND m.session_id>?))"
        elif norm["sort"] == "requests_desc":
            having = " HAVING (count(*)<? OR (count(*)=? AND m.session_id>?))"
        else:
            having = " HAVING (max(m.completed_at)<? OR (max(m.completed_at)=? AND m.session_id>?))"
        hparams = [tv, tv, key]
    order = {"token_desc": "total DESC, m.session_id ASC",
             "requests_desc": "requests DESC, m.session_id ASC",
             "last_desc": "last_at DESC, m.session_id ASC"}[norm["sort"]]
    sql = ("SELECT m.session_id AS session_id, s.title AS title, s.parent_id AS parent_id,"
           " s.project_id AS project_id,"
           " count(*) AS requests, count(distinct coalesce(m.turn_id,'')) AS turns,"
           " coalesce(sum(m.computed_total_tokens),0) AS total,"
           " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
           " coalesce(sum(m.reasoning_tokens),0) AS reasoning,"
           " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
           " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write,"
           " min(m.completed_at) AS first_ms, max(m.completed_at) AS last_at"
           " FROM model_usage m LEFT JOIN session s ON s.id=m.session_id"
           " WHERE " + where + " GROUP BY m.session_id" + having +
           " ORDER BY " + order + " LIMIT ?")
    rows = _ud_rows(con, sql, params + hparams + [norm["limit"] + 1])
    _ud_probe_fullscan(con, sql, params + hparams + [norm["limit"] + 1], warnings)
    has_more = len(rows) > norm["limit"]
    page = rows[:norm["limit"]]
    # 行计价：当页 session ids 的 (model, provider) 分组（≤limit≤100 → 单块）
    price_groups = {}
    if page:
        ids = [r["session_id"] for r in page]
        qm = ",".join("?" * len(ids))
        grows = _ud_rows(con, (
            "SELECT m.session_id, m.model_id, m.provider_id,"
            " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
            " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
            " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write"
            " FROM model_usage m WHERE m.status='completed'" + wf +
            " AND m.session_id IN (" + qm + ") GROUP BY m.session_id, m.model_id, m.provider_id"),
            wp + ids)
        for g in grows:
            raw = g["model_id"] or ""
            name = _canon_model_name(None, raw)
            price_groups.setdefault(g["session_id"], []).append(
                (name, g["provider_id"] or "", g["input"], g["output"],
                 g["cache_read"], g["cache_write"]))
    items = []
    any_fuzzy = False
    unlinked = False
    for r in page:
        item = {"sessionId": r["session_id"], "total": r["total"],
                "requests": r["requests"], "turns": r["turns"]}
        if r["title"] is not None:
            item["title"] = r["title"]
        if r["parent_id"] is not None:
            item["parentId"] = r["parent_id"]
        if (r["session_id"] or "").startswith("sess_subagent_"):
            item["isSubagent"] = True
        if r["title"] is None and r["parent_id"] is None and r["project_id"] is None:
            unlinked = True   # 会话记录缺失（LEFT JOIN 全空）→ unlinked_sessions
        if r["last_at"] is not None:
            item["lastAt"] = r["last_at"]
        groups = price_groups.get(r["session_id"]) or []
        merged = _ud_merge_costs(groups) if groups else None
        tiers = set()
        if merged:
            for g in groups:
                c = _ud_group_cost(g[0], g[1], g[2], g[3], g[4], g[5])
                if c is not None:
                    tiers.add(c["tier"])
            item["costEstUsd"] = merged[0]
            if len(tiers) == 1:
                item["tier"] = next(iter(tiers))   # 单模型行才带 tier（多模型无单一层级）
            if any(t != "exact" for t in tiers):
                any_fuzzy = True
        items.append(item)
    if unlinked:
        warnings.append("unlinked_sessions")
    if any_fuzzy:
        warnings.append("cost_fuzzy")
    next_cursor = None
    if has_more and page:
        last = page[-1]
        tv = {"token_desc": last["total"], "requests_desc": last["requests"],
              "last_desc": last["last_at"] or 0}[norm["sort"]]
        next_cursor = _ud_make_cursor(norm, win, tv, last["session_id"])
    return {"items": items, "nextCursor": next_cursor, "totalCount": None,
            "dataRange": _ud_page_range(page, "first_ms", "last_at")}


def _ud_view_sessions(con, norm, ctx, win, cur, warnings):
    """会话用量排行（新查询，不用 recent_sessions 冒充——其排序键是 recency）。"""
    return _ud_session_page(con, norm, ctx, win, cur, warnings, scope_turn_collapsed=True)


def _ud_view_projects(con, norm, ctx, win, cur, warnings):
    """项目页双段（center 规格 §3.5）：scope=project → 该项目会话排行（复用
    sessions 主体）；today/all_projects/turn/session → 项目桶排行（3 条 SQL：
    (session,model,provider) 细分组 + session 映射 + 会话级轮数；parent 链根
    归属 + 环/深度守卫，pid 空/会话已删入单一未归属桶）。"""
    if norm["kind"] == "project":
        out = _ud_session_page(con, norm, ctx, win, cur, warnings, scope_turn_collapsed=True)
        return out
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    grows = _ud_rows(con, (
        "SELECT m.session_id, m.model_id, m.provider_id, count(*) AS requests,"
        " coalesce(sum(m.computed_total_tokens),0) AS total,"
        " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
        " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
        " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write,"
        " min(m.completed_at) AS first_ms, max(m.completed_at) AS last_at"
        " FROM model_usage m WHERE " + where + " GROUP BY m.session_id, m.model_id, m.provider_id"),
        params)
    _ud_probe_fullscan(con, (
        "SELECT m.session_id FROM model_usage m WHERE " + where +
        " GROUP BY m.session_id, m.model_id, m.provider_id"), params, warnings)
    turns_rows = _ud_rows(con, (
        "SELECT m.session_id, count(distinct coalesce(m.turn_id,'')) AS turns"
        " FROM model_usage m WHERE " + where + " GROUP BY m.session_id"), params)
    sess_map = {}
    for r in con.execute("SELECT id, parent_id, project_id, directory, title FROM session").fetchall():
        sess_map[r[0]] = (r[1], r[2] or "", r[3] or "")
    turns_of = {r["session_id"]: r["turns"] for r in turns_rows}

    def root_of(sid):
        """parent 链上行取根（环守卫 seen + 深度 ≤16；父缺失按自身）。"""
        seen = set()
        depth = 0
        cur = sid
        while True:
            ent = sess_map.get(cur)
            if ent is None or not ent[0] or ent[0] in seen or depth >= _UD_CHAIN_DEPTH:
                break
            seen.add(cur)
            depth += 1
            cur = ent[0]
        return cur, sess_map.get(cur)

    buckets = {}
    members = {}   # 项目键 → 参与消耗的会话集合（桶按项目键聚合，不按会话）
    for g in grows:
        sid = g["session_id"]
        root_id, ent = root_of(sid)
        if ent is None or not ent[1]:
            key, name = ("", ""), ""   # 会话已删 / project_id 空 → 单一未归属桶
        else:
            key = (ent[1], _norm_path_key(ent[2]))
            d = ent[2].replace("\\", "/").rstrip("/")
            name = d.rsplit("/", 1)[-1] if d else ""
        b = buckets.get(key)
        if b is None:
            b = buckets[key] = {"key": key, "name": name, "unattributed": key == ("", ""),
                                "total": 0, "requests": 0, "turns": 0, "sessions": 0,
                                "lastAt": None, "firstMs": None, "groups": []}
            members[key] = set()
        members[key].add(sid)
        b["total"] += g["total"]
        b["requests"] += g["requests"]
        b["groups"].append((g["model_id"] or "", g["provider_id"] or "", g["input"],
                            g["output"], g["cache_read"], g["cache_write"]))
        if g["last_at"] is not None and (b["lastAt"] is None or g["last_at"] > b["lastAt"]):
            b["lastAt"] = g["last_at"]
        if g["first_ms"] is not None and (b["firstMs"] is None or g["first_ms"] < b["firstMs"]):
            b["firstMs"] = g["first_ms"]
    for key, sset in members.items():
        b = buckets[key]
        b["sessions"] = len(sset)
        b["turns"] = sum(turns_of.get(sid, 0) for sid in sset)
    canon = {}
    for b in buckets.values():
        cost_groups = []
        for name, prov, i, o, cr, cw in b["groups"]:
            key = name.lower()
            canon_name = _canon_model_name(canon.get(key), name)
            canon[key] = canon_name
            cost_groups.append((canon_name, prov, i, o, cr, cw))
        b["groups"] = cost_groups
    rows = list(buckets.values())
    if cur:
        tv, key = cur["tv"], cur["key"]

        def sort_key(b):
            return b["key"][0] + "\x1f" + b["key"][1]

        if norm["sort"] == "token_desc":
            rows = [b for b in rows if b["total"] < tv
                    or (b["total"] == tv and sort_key(b) > key)]
        else:
            rows = [b for b in rows if b["requests"] < tv
                    or (b["requests"] == tv and sort_key(b) > key)]
    if norm["sort"] == "token_desc":
        rows.sort(key=lambda b: (-b["total"], b["key"][0] + "\x1f" + b["key"][1]))
    else:
        rows.sort(key=lambda b: (-b["requests"], b["key"][0] + "\x1f" + b["key"][1]))
    has_more = len(rows) > norm["limit"]
    page = rows[:norm["limit"]]
    items = []
    any_fuzzy = False
    for b in page:
        item = {"total": b["total"], "requests": b["requests"], "turns": b["turns"],
                "sessions": b["sessions"]}
        if b["name"]:
            item["name"] = b["name"]
        if b["unattributed"]:
            item["unattributed"] = True
        else:
            item["projectKey"] = {"projectId": b["key"][0], "directoryKey": b["key"][1]}
        if b["lastAt"] is not None:
            item["lastAt"] = b["lastAt"]
        merged = _ud_merge_costs(b["groups"])
        tiers = set()
        if merged:
            for g in b["groups"]:
                c = _ud_group_cost(g[0], g[1], g[2], g[3], g[4], g[5])
                if c is not None:
                    tiers.add(c["tier"])
            item["costEstUsd"] = merged[0]
            if len(tiers) == 1:
                item["tier"] = next(iter(tiers))
            if any(t != "exact" for t in tiers):
                any_fuzzy = True
        items.append(item)
    if any_fuzzy:
        warnings.append("cost_fuzzy")
    next_cursor = None
    if has_more and page:
        last = page[-1]
        tv = last["total"] if norm["sort"] == "token_desc" else last["requests"]
        next_cursor = _ud_make_cursor(norm, win, tv,
                                      last["key"][0] + "\x1f" + last["key"][1]
                                      if not last.get("unattributed") else "\x1f")
    if norm["kind"] in ("turn", "session") and len(items) == 1:
        ctx["projectKey"] = items[0].get("projectKey")
    return {"items": items, "nextCursor": next_cursor, "totalCount": None,
            "dataRange": _ud_page_range(page, "firstMs", "lastAt")}


def _ud_view_cost(con, norm, ctx, win, cur, warnings):
    """费用页（修订 v2 补充 §2 预算 2：分组页 + 同范围整体 SUM 锚点）→ Python
    排序 → 组数上限 200（超出截断 + groups_truncated，partial 不静默；截断后
    「展示合计 ≠ 范围合计」由锚点 meta.rangeTotal 与 warnings 可解释）→ 当页
    行计价（分项与合计同一舍入序）。排序键不含费用（§5.4），不用窗口函数
    （Python 3.8 捆绑的 SQLite 不保证 ≥3.25）。"""
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    tot = con.execute(
        "SELECT coalesce(sum(m.computed_total_tokens),0), count(*)"
        " FROM model_usage m WHERE " + where, params).fetchone()
    range_total = {"total": tot[0] if tot else 0, "requests": tot[1] if tot else 0}
    rows = _ud_rows(con, (
        "SELECT m.model_id, m.provider_id, count(*) AS requests,"
        " coalesce(sum(m.computed_total_tokens),0) AS total,"
        " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
        " coalesce(sum(m.reasoning_tokens),0) AS reasoning,"
        " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
        " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write,"
        " min(m.completed_at) AS first_ms, max(m.completed_at) AS last_at"
        " FROM model_usage m WHERE " + where + " GROUP BY m.model_id, m.provider_id"), params)
    canon = {}
    groups = []
    for g in rows:
        raw = g["model_id"] or ""
        key = raw.lower()
        g["modelId"] = _canon_model_name(canon.get(key), raw)
        canon[key] = g["modelId"]
        groups.append(g)
    groups.sort(key=lambda g: (-g["total"], g["modelId"], g["provider_id"] or ""))
    all_groups = groups
    truncated = len(groups) > _UD_GROUP_MAX
    if truncated:
        groups = groups[:_UD_GROUP_MAX]
        warnings.append("groups_truncated")
    if cur:
        tv, key = cur["tv"], cur["key"]
        kept = []
        for g in groups:
            gkey = g["modelId"] + "\x1f" + (g["provider_id"] or "")
            if g["total"] < tv or (g["total"] == tv and gkey > key):
                kept.append(g)
        groups = kept
    has_more = len(groups) > norm["limit"]
    page = groups[:norm["limit"]]
    fx = None
    if _pricing is not None:
        try:
            fx = _pricing.fx_view()
        except Exception:
            fx = None
    items = []
    any_fuzzy = False
    for g in page:
        item = {"modelId": g["modelId"], "providerId": g["provider_id"] or "",
                "requests": g["requests"], "input": g["input"], "output": g["output"],
                "total": g["total"]}
        bare = max(0, g["input"] - g["cache_read"] - g["cache_write"])
        item["bareInput"] = bare
        if g["reasoning"] > 0:
            item["reasoning"] = g["reasoning"]
            if g["output"] - g["reasoning"] >= 0:
                item["pureOutput"] = g["output"] - g["reasoning"]
        item["cacheRead"] = g["cache_read"]
        item["cacheWrite"] = g["cache_write"]
        c = _ud_group_cost(g["modelId"], g["provider_id"] or "", g["input"], g["output"],
                           g["cache_read"], g["cache_write"])
        if c is not None:
            item["costInput"] = c["input"]
            item["costCacheRead"] = c["cacheRead"]
            item["costCacheWrite"] = c["cacheWrite"]
            item["costOutput"] = c["output"]
            item["costEstUsd"] = c["total"]   # 0 是有效值；未知显 — 由 tier=default 承载
            item["tier"] = c["tier"]
            if c["tier"] != "exact":
                any_fuzzy = True
            item["priceVersion"] = "current"   # 当前牌价估算标注（P4 历史价不出现）
            if isinstance(fx, dict) and fx.get("rate"):
                item["fxRate"] = fx["rate"]
        if g["last_at"] is not None:
            item["lastAt"] = g["last_at"]
        items.append(item)
    if any_fuzzy:
        warnings.append("cost_fuzzy")
    next_cursor = None
    if has_more and page:
        last = page[-1]
        next_cursor = _ud_make_cursor(norm, win, last["total"],
                                      last["modelId"] + "\x1f" + (last["provider_id"] or ""),
                                      ctx["turnId"] if ctx["kind"] == "turn" else None,
                                      ua=ctx.get("ua", False), ua_digest=ctx.get("uaDigest"))
    out_meta = {"rangeTotal": range_total}
    cov = _ud_cost_pricing_coverage(all_groups, warnings)   # 截断前全量组（P4 §3.1，零新增 SQL）
    if cov:
        out_meta["pricingCoverage"] = cov
    return {"items": items, "nextCursor": next_cursor, "totalCount": None,
            "dataRange": _ud_page_range(page, "first_ms", "last_at"),
            "meta": out_meta}


def _ud_view_turns(con, norm, ctx, win, cur, warnings):
    """轮次页（修订 v2 §4 新增）：scope 仅 session；turn_usage 逐轮行（不进
    message/part 表），固定 last_at desc + turn_id desc，keyset HAVING；恒带
    completed_at 上界（turn_usage 无索引，修订 v2 补充 §3）。"""
    sf, sp = _ud_scope_frag(ctx, norm, alias="t")
    where = "t.status='completed'" + sf + " AND t.completed_at<?"
    params = list(sp) + [win[1]]
    having, hparams = "", []
    if cur:
        tv, key = cur["tv"], cur["key"]
        having = (" HAVING (max(t.completed_at)<? OR (max(t.completed_at)=? AND t.turn_id<?))")
        hparams = [tv, tv, key]
    sql = ("SELECT t.turn_id, max(t.completed_at) AS last_at,"
           " coalesce(sum(t.input_tokens),0) AS input, coalesce(sum(t.output_tokens),0) AS output,"
           " coalesce(sum(t.reasoning_tokens),0) AS reasoning,"
           " coalesce(sum(t.cache_read_input_tokens),0) AS cache_read,"
           " coalesce(sum(t.model_request_count), count(*)) AS requests,"
           " max(t.user_message_id) AS user_message_id"
           " FROM turn_usage t WHERE " + where + " GROUP BY t.turn_id" + having +
           " ORDER BY max(t.completed_at) DESC, t.turn_id DESC LIMIT ?")
    rows = _ud_rows(con, sql, params + hparams + [norm["limit"] + 1])
    has_more = len(rows) > norm["limit"]
    page = rows[:norm["limit"]]
    items = []
    for r in page:
        item = {"turnId": r["turn_id"], "lastAt": r["last_at"] or 0,
                "input": r["input"], "output": r["output"],
                "total": (r["input"] or 0) + (r["output"] or 0),
                "requests": r["requests"] or 0}
        if (r["reasoning"] or 0) > 0:
            item["reasoning"] = r["reasoning"]
        if (r["cache_read"] or 0) > 0:
            item["cacheRead"] = r["cache_read"]
        if r["user_message_id"]:
            item["userMessageId"] = r["user_message_id"]   # 轮序展示锚（仅展示，不作查询身份）
        items.append(item)
    next_cursor = None
    if has_more and page:
        last = page[-1]
        next_cursor = _ud_make_cursor(norm, win, last["last_at"] or 0, last["turn_id"])
    return {"items": items, "nextCursor": next_cursor, "totalCount": None,
            "dataRange": _ud_page_range(page, "last_at", "last_at")}


_UD_HANDLERS = {
    "overview": _ud_view_overview,
    "requests": _ud_view_requests,
    "models": _ud_view_models,
    "sessions": _ud_view_sessions,
    "projects": _ud_view_projects,
    "cost": _ud_view_cost,
    "turns": _ud_view_turns,
    "chart": _ud_view_chart,
}


def _ud_query_inner(con, req):
    """宿主门之后的完整查询路径（tests 可注入计数包装连接）。恒返回契约 dict：
    游标结构校验（bad_request）→ 作用域解析（scope_unknown/db_missing）→ 解析后
    窗口推导 → 指纹校验（cursor_stale）→ 视图分发；warnings 按「数据完整性 →
    partial / 展示质量 → ready」分级（修订 v2 §3）。"""
    norm, err = _ud_parse(req)
    view = norm["view"] if norm else _ud_guess_view(req)
    if err:
        return _ud_envelope(_ud_bad_req_norm(req), view, reason="bad_request")
    # 图表下钻必须与快照的 Python Unicode lower 相同；SQLite 内建 lower 只覆盖 ASCII。
    # 查询连接为一次性只读连接，函数只注册在该连接；注册失败时拒绝而非退回错口径。
    chart_scope = _ud_chart_scope(norm)
    if chart_scope and (norm.get("model") or norm["kind"] == "project"):
        try:
            con.create_function("zu_chart_model_lower", 1, lambda s: s.lower() if isinstance(s, str) else None)
            con.create_function("zu_chart_path_key", 1, lambda s: _norm_path_key(s) if isinstance(s, str) else "")
        except (AttributeError, sqlite3.Error):
            return _ud_envelope(norm, view, reason="scope_unsupported")
    warnings = []
    cur = None
    end_pin = None
    if norm["cursor"]:
        cur, cerr = _ud_parse_cursor(norm["cursor"])
        if cerr:
            return _ud_envelope(norm, view, reason=cerr)
        if norm.get("chartTurnId") and cur["turnId"] != norm["chartTurnId"]:
            return _ud_envelope(norm, view, reason="cursor_stale")
        end_pin = cur["endMs"]
    now_ms = int(time.time() * 1000)
    if norm["view"] == "chart" and not _ud_is_valid_ms(now_ms):
        return _ud_envelope(norm, view, reason="scope_unsupported", meta={"chartTimeUnavailable": True})
    ctx, rerr = _ud_resolve(con, norm, cur["turnId"] if cur else norm.get("chartTurnId"), now_ms)
    if rerr:
        return _ud_envelope(norm, view, reason=rerr)
    if ctx["turnFallback"]:
        warnings.append("turn_fallback")   # turn_usage 无行（进行中轮）→ 回退口径，retries/tool 不冒充真 0
    try:
        win = _ud_window(norm, end_pin, warnings, now_ms)
    except _UdChartBoundaryUnavailable:
        return _ud_envelope(norm, view, reason="scope_unsupported")
    if win[1] <= win[0]:
        # §4.2「start 不得晚于 end−1ms」：toMs 早于缺省起点等倒置窗 → bad_request，
        # 不回空集冒充「无数据」。
        return _ud_envelope(norm, view, reason="bad_request")
    if cur and cur["f"] != _ud_fingerprint(norm, win, cur["turnId"], ua=ctx.get("ua", False), ua_digest=ctx.get("uaDigest")):
        return _ud_envelope(norm, view, reason="cursor_stale")
    out = _UD_HANDLERS[view](con, norm, ctx, win, cur, warnings)
    if "error" in out:
        meta = {"turnId": ctx["turnId"], "userMessageId": ctx["userMessageId"],
                "projectKey": ctx["projectKey"]}
        meta.update(out.get("meta") or {})   # sample_capped 携带 meta.candidateRows
        _ud_ua_meta(ctx, meta)
        return _ud_envelope(norm, view, reason=out["error"], meta=meta)
    items = out["items"]
    if items:
        status = "partial" if any(w in _UD_INTEGRITY_WARNINGS for w in warnings) else "ready"
    else:
        status = "empty"
    if out.get("status"):
        status = out["status"]   # 视图自报状态（trend：partial 桶/clamped → partial，P4 §1.3）
    meta = {"turnId": ctx["turnId"], "userMessageId": ctx["userMessageId"],
            "projectKey": ctx["projectKey"]}
    meta.update(out.get("meta") or {})
    _ud_ua_meta(ctx, meta)
    return _ud_envelope(norm, view, status=status, items=items, warnings=warnings,
                        meta=meta, next_cursor=out.get("nextCursor"),
                        total_count=out.get("totalCount"),
                        data_range=out.get("dataRange"), coverage=out.get("coverage"))


def _ud_ua_meta(ctx, meta):
    """Issue #862 P2：统一范围实执行时 meta 带 ua:true 与 coverage（非统一范围
    不带 ua 键——旧客户端 meta 形状逐字节不变）。coverage 仅 turn 统一范围有值
    （确认子会话 token 占比）；session 统一范围= None（无轮归属语义，无法证明）；
    legacy 全无。"""
    if ctx.get("ua"):
        meta["ua"] = True
        meta["coverage"] = ctx.get("uaCoverage")
    if ctx.get("uaScope"):
        meta["uaScope"] = ctx["uaScope"]   # v321/F06：no-children/children-unconfirmed/no-part-evidence


def _ud_query(con, req):
    """图表与原卡计价在同一 SQLite 只读快照核对；调用者已有事务时不结束它。"""
    norm, err = _ud_parse(req)
    if err or norm["view"] != "chart":
        return _ud_query_inner(con, req)
    started = False
    try:
        if not con.in_transaction:
            con.execute("BEGIN")
            started = True
        return _ud_query_inner(con, req)
    finally:
        if started:
            con.rollback()


def _ud_json_inner(req):
    norm, err = _ud_parse(req)
    view = norm["view"] if norm else _ud_guess_view(req)
    if err:
        return _ud_envelope(_ud_bad_req_norm(req), view, reason="bad_request")
    if resolve_host() != HOST_ZCODE:
        return _ud_envelope(norm, view, reason="unsupported_host")
    con, open_err = _ud_open()
    if open_err:
        return _ud_envelope(norm, view, reason=open_err)
    try:
        return _ud_query(con, req)
    finally:
        try:
            con.close()
        except Exception:
            pass


def usage_detail_json(req):
    """统计详情中心查询（usage-detail-query.md（git 历史），修订 v2）。恒返回契约
    dict，绝不抛异常、绝不把异常文本/SQL/路径带进 reason（reason 只是枚举码）。"""
    try:
        return _ud_json_inner(req)
    except Exception:
        return _ud_envelope(None, _ud_guess_view(req), reason="internal")


def usage_detail_cli(raw):
    """CLI 入口：返回 (exit_code, stdout_line 或 None, stderr_hint 或 None)。
    参数缺失/不可解析 → 非 0 且不产契约；请求体超 4KB → bad_request 契约（退出 0）。"""
    if not isinstance(raw, str) or not raw.strip():
        return 2, None, "usage-detail: missing JSON argument"
    try:
        req = json.loads(raw)
    except Exception:
        return 2, None, "usage-detail: unparseable JSON argument"
    if not isinstance(req, dict):
        return 2, None, "usage-detail: JSON argument must be an object"
    if len(raw.encode("utf-8", "replace")) > _UD_REQUEST_MAX_BYTES:
        return 0, json.dumps(_ud_envelope(None, _ud_guess_view(req), reason="bad_request"),
                             ensure_ascii=False, separators=(",", ":")), None
    return 0, json.dumps(usage_detail_json(req), ensure_ascii=False, separators=(",", ":")), None


# =========================================================================
# RaxBox P2A · quota-usage 子命令（PROTOCOL-FREEZE-v1 §3.1 冻结合同，逐字实现）。
# 主进程 → `zusage.py quota-usage <json>`：单个 JSON 位置参数（≤4096B，与
# usage-detail 同上限），**一次有界索引扫描算完所有区间**——走
# model_usage_started_model_idx(started_at, provider_id, model_id)（下界余量见
# _QU_SCAN_MARGIN_MS 注释），Python 侧把每行分进命中区间累加，绝不每区间各扫
# 一遍。口径（冻结）：provider_id 精确绑定 + status='completed' + completed_at
# 半开 [start,end)（startMs=null 无下界）；去重=主键 id（一行=一次请求，不按
# turn_id、不乘 retry_count，A02 §1.3）；速率样本=全行集（含 subagent/
# workflow_child/compact，_ud_row_rate 同款判定，即 overview 的 ua 口径
# rate_filter="1=1"）；账本无身份列（A02 §1.2），scope=provider-local，本命令
# 不产出任何账号/Key/代际推断字段。
# =========================================================================

_QU_REQUEST_MAX_BYTES = 4096   # 与 usage-detail _UD_REQUEST_MAX_BYTES 同上限
_QU_PROVIDER_RE = re.compile(r"[A-Za-z0-9:._-]{1,120}\Z")
_QU_RANGE_ID_RE = re.compile(r"[a-z][A-Za-z0-9]{0,23}\Z")
# 索引下界余量（§3.1 v1.3「按最小 startMs 减去一个有据的时长余量走索引」）：
# completed 行由引擎在请求完成时一次性 upsert（A02 §1.1），completed_at≥started_at
# （毫秒墙钟同一时钟）。余量 72h——残余盲区只有「单次耗时超 72h 且 completed_at
# 落在窗内」的行（会被下界截掉）。主 Agent 只读实测真实库（证据
# p7/main-agent-real-db-shape-probe.json）：162,228 条 completed 行里 started_at
# 空/非正 0 条、单次最长耗时 87 分钟、超 24h 0 条——该盲区在现网为空集。任一区间
# startMs=null（all/localSince 类）时下界取 0；OR 子句补回 started_at IS NULL/<=0
# 的行（QUI-C-03：三值逻辑下 `>=?` 对 NULL 恒假，单谓词会整行漏计），行集与协议
# 「区间内全部 completed 行」逐字一致。
_QU_SCAN_MARGIN_MS = 72 * 3600 * 1000


def _qu_num(v):
    """token/时刻列取数：NULL → 0（本机账本可证零语义），异常非数值（TEXT 脏
    数据）→ 0 不抛，数值原样（含合法 0 与负数——负数只在 anomalyRows 计数）。"""
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


def _qu_bad_request():
    return {"v": 1, "ok": False, "status": "bad_request", "reason": "bad_request"}


def _qu_unavailable():
    return {"v": 1, "ok": False, "status": "unavailable", "reason": "db_unavailable"}


def _qu_validate(req):
    """入参校验（§3.1）：返回规范化 dict，任何非法返回 None（调用方回
    bad_request）。全部白名单/长度/类型判定，无任何值进入 SQL 文本。"""
    if not isinstance(req, dict):
        return None
    if "v" in req and req["v"] != 1:
        return None
    provider = req.get("provider")
    if not isinstance(provider, str) or not _QU_PROVIDER_RE.match(provider):
        return None
    as_of = req.get("asOfMs")
    if not isinstance(as_of, int) or isinstance(as_of, bool):
        return None
    ranges = req.get("ranges")
    if not isinstance(ranges, list) or not 1 <= len(ranges) <= 12:
        return None
    seen = set()
    norm_ranges = []
    for item in ranges:
        if not isinstance(item, dict):
            return None
        rid = item.get("id")
        if (not isinstance(rid, str) or not _QU_RANGE_ID_RE.match(rid)
                or rid in seen):
            return None
        seen.add(rid)
        if "startMs" not in item:
            return None   # 协议键必须显式存在（整数或 null）；键缺席不是 null
        start = item.get("startMs")
        if start is not None and (not isinstance(start, int) or isinstance(start, bool)):
            return None
        end = item.get("endMs")
        if not isinstance(end, int) or isinstance(end, bool):
            return None
        if start is not None and end <= start:
            return None
        norm_ranges.append({"id": rid, "startMs": start, "endMs": end})
    models = req.get("models")
    if models is not None:
        if not isinstance(models, list) or len(models) > 32:
            return None
        for m in models:
            if not isinstance(m, str) or len(m) > 128:
                return None
        models = list(models) or None   # 空数组按无过滤（IN () 不是合法 SQL 形态）
    return {"provider": provider, "asOfMs": as_of,
            "ranges": norm_ranges, "models": models}


def _qu_scan_sql(req):
    """行集查询与绑定参数（返回 (sql, params)；测试经 EXPLAIN QUERY PLAN 断言
    走 model_usage_started_model_idx 索引范围而非全表 SCAN）。

    一次扫描覆盖全部区间：started_at 下界 = 最小 startMs − _QU_SCAN_MARGIN_MS
    （任一区间无下界则取 0），completed_at 上界 = 最大 endMs；OR 子句把
    started_at IS NULL / <=0 的 completed 行补回行集（`>=?` 对 NULL 恒假，
    QUI-C-03：SQL 三值逻辑下单谓词会整行漏计）。行→区间归属由 Python 侧逐行
    判定（_qu_inner），重叠窗各自独立聚合。列序是行解包契约：started_at,
    first_token_at, completed_at, input, output, reasoning, cache_read,
    cache_write, computed_total, model_id。"""
    starts = [r["startMs"] for r in req["ranges"] if r["startMs"] is not None]
    lo = (min(starts) - _QU_SCAN_MARGIN_MS) if starts else 0
    max_end = max(r["endMs"] for r in req["ranges"])
    sql = ("select m.started_at, m.first_token_at, m.completed_at, m.input_tokens,"
           " m.output_tokens, m.reasoning_tokens, m.cache_read_input_tokens,"
           " m.cache_creation_input_tokens, m.computed_total_tokens, m.model_id"
           " from model_usage m where (m.started_at>=? or m.started_at is null"
           " or m.started_at<=0) and m.provider_id=?"
           " and m.status='completed' and m.completed_at<?")
    params = [lo, req["provider"], max_end]
    if req["models"]:
        sql += " and m.model_id in (" + ",".join("?" * len(req["models"])) + ")"
        params += list(req["models"])
    return sql, params


def _qu_inner(con, req):
    """一次扫描 + Python 分箱：每行累加进所有命中的区间（重叠窗独立聚合）。
    费用 = _ud_group_cost（canon 名归一 = _canon_model_name，与 _ud_view_overview
    同款；covers 亦同源取 _provider_first_token_cover_rules）。

    速率判定是 _ud_row_rate 的内联展开（生成窗规则逐条对应 zusage._row_gen_ms /
    usage_stats.row_gen_ms：output>0 且窗有效且 200ms–1h；含思考段/Claude 系默认
    started_at 窗、covers 提供者保持首字窗、无首字回退 started_at 窗（NULL≠0 要区分）；
    无效样本绝不冒充 0）。内联是 100 万行
    预算的实测要求（cProfile：每行一次函数调用 + 逐行 hides_reasoning/_qu_num 共
    ~1.1s），语义不变；tests.test_quota_model_usage 的漂移守卫用例以 _ud_row_rate
    参考循环逐形态对账。hides_reasoning/covers/模型名小写均按 model 缓存
    （provider 每请求唯一），累加器用列表下标（分箱热点 ~14 次字典键访问 → 下标）。"""
    provider = req["provider"]
    ranges = req["ranges"]
    covers = _provider_first_token_cover_rules(con, use_cache=False)
    sql, params = _qu_scan_sql(req)
    accs = {}
    rc = []
    for r in ranges:
        # 下标：0 requests, 1 total, 2 input, 3 output, 4 cacheRead, 5 cacheWrite,
        # 6 reasoning, 7 ratedRequests, 8 ratedOutput, 9 ratedGenMs, 10 observedFrom,
        # 11 observedTo, 12 anomalyRows, 13 (model→[name,n,total,in,out,cr,cw])
        acc = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, None, None, 0, {}]
        accs[r["id"]] = acc
        rc.append((r["startMs"], r["endMs"], acc))
    covered = {}   # mid → covers 三态判定缓存
    hidden = {}    # mid → hides_reasoning 缓存
    mcache = {}    # mid → (lower_key, display_name)
    covers_has = hasattr(covers, "covers")
    min_gen, max_gen = _TPS_MIN_GEN_MS, _TPS_MAX_GEN_MS
    for (st, ft, ct, inp, out, reas, cr, cw, tot, mid) in con.execute(sql, params):
        # type() 快路 = SQLite 数值列的常态；None/TEXT/bool 走 _qu_num 慢路
        # （bool 的 type 是 bool 不是 int，天然排除；NULL→0 可证零语义）。
        if type(inp) is not int and type(inp) is not float:
            inp = _qu_num(inp)
        if type(out) is not int and type(out) is not float:
            out = _qu_num(out)
        if type(cr) is not int and type(cr) is not float:
            cr = _qu_num(cr)
        if type(cw) is not int and type(cw) is not float:
            cw = _qu_num(cw)
        if type(tot) is not int and type(tot) is not float:
            tot = _qu_num(tot)
        if type(reas) is not int and type(reas) is not float:
            reas = _qu_num(reas)
        if type(ct) is not int and type(ct) is not float:
            continue   # completed_at 缺失/脏：归不了任何半开窗，只进 provider 总数
        # anomalyRows（§3.1）：矛盾字段行数 = cacheRead+cacheWrite>input 或
        # output<0；Σ 仍按原样累加（不钳制），不可信标记交渲染端处置。
        anomaly = cr + cw > inp or out < 0
        rated = False
        gen = 0
        if out > 0:
            if type(ft) is not int and type(ft) is not float:
                ft = _qu_num(ft)
            st_null = st is None   # NULL started_at ≠ 0：无窗判定要区分（_qu_num 会把 NULL 归 0）
            if type(st) is not int and type(st) is not float:
                st = _qu_num(st)
            if 0 < ft:   # 归一后 None→0：无首字统一落入下方 started 回退
                hid = hidden.get(mid)
                if hid is None:
                    hid = hidden[mid] = hides_reasoning(mid)
                if reas > 0 or hid:
                    cov = covered.get(mid)
                    if cov is None:
                        cov = (covers.covers(provider, mid) if covers_has
                               else (provider in covers))
                        covered[mid] = cov
                    if cov:
                        gen = ct - ft if ft < ct else 0   # covers 提供者：思考在首字后流式，保持首字窗
                    else:
                        gen = ct - st if (not st_null and 0 <= st < ct) else 0   # 推理前置：started 窗（与首字时刻无关，ct<=ft 也不例外；缺有效 started_at → 不评分）
                else:
                    gen = ct - ft if ft < ct else 0
            elif not st_null and 0 <= st < ct:
                gen = ct - st   # 无首字（直出工具调用常见）：窗口前移 started_at，与思考模型同口径族
            if min_gen <= gen < max_gen:
                rated = True
        m = mcache.get(mid)
        if m is None:
            name0 = mid if type(mid) is str else ""
            m = mcache[mid] = (name0.lower(), name0)
        ml = m[0]
        for rng in rc:
            if ct < rng[1] and (rng[0] is None or ct >= rng[0]):
                a = rng[2]
                a[0] += 1
                a[1] += tot
                a[2] += inp
                a[3] += out
                a[4] += cr
                a[5] += cw
                a[6] += reas
                if a[10] is None or ct < a[10]:
                    a[10] = ct
                if a[11] is None or ct > a[11]:
                    a[11] = ct
                if anomaly:
                    a[12] += 1
                if rated:
                    a[7] += 1
                    a[8] += out
                    a[9] += gen
                gs = a[13]
                g = gs.get(ml)
                if g is None:
                    gs[ml] = g = [m[1], 0, 0, 0, 0, 0, 0]
                elif m[1] and m[1] != g[0]:
                    g[0] = _canon_model_name(g[0], m[1])   # 同模型多写法归一（overview 同款）
                g[1] += 1
                g[2] += tot
                g[3] += inp
                g[4] += out
                g[5] += cr
                g[6] += cw
    # 顶层 provider 总数与首末完成时刻：该 provider 全部 completed 行（不限扫描窗），
    # 一次 C 侧聚合（无行搬运）。
    prow = con.execute(
        "select count(*), min(completed_at), max(completed_at) from model_usage"
        " where provider_id=? and status='completed'", (provider,)).fetchone()
    rows_n, first_at, last_at = (prow[0], prow[1], prow[2]) if prow else (0, None, None)
    out_ranges = {}
    for r in ranges:
        a = accs[r["id"]]
        groups = a[13]
        cost = []
        for ml in sorted(groups):
            name, n, gtot, gin, gout, gcr, gcw = groups[ml]
            c = _ud_group_cost(name, provider, gin, gout, gcr, gcw)
            if c is None:
                continue   # 价表缺失：该组费用缺席，绝不显示 0 假值（_ud_group_cost 同义）
            cost.append({"model": name, "requests": n, "total": gtot, "input": gin,
                         "output": gout, "cacheRead": gcr, "cacheWrite": gcw,
                         "amount": c["total"], "currency": "USD", "tier": c["tier"]})
        out_ranges[r["id"]] = {
            "status": "ok" if a[0] else "empty",
            "requests": a[0], "total": a[1], "input": a[2], "output": a[3],
            "cacheRead": a[4], "cacheWrite": a[5], "reasoning": a[6],
            "ratedRequests": a[7], "ratedOutput": a[8], "ratedGenMs": a[9],
            "observedFromMs": a[10], "observedToMs": a[11],
            "anomalyRows": a[12], "cost": cost}
    return {"v": 1, "ok": True, "asOfMs": req["asOfMs"], "providerRows": rows_n,
            "providerFirstAt": first_at, "providerLastAt": last_at,
            "ranges": out_ranges}


def quota_usage_json(req, con=None):
    """quota-usage 契约入口：恒返回契约 dict，绝不抛异常、reason 只给枚举码
    （§3.1「处理不了的错误也走 JSON ok:false」；意外异常回 error/internal，
    不外泄 SQL/路径文本）。con 仅供测试注入合成库；生产路径 _ud_open 只读打开
    （mode=ro + query_only），打不开统一映射 db_unavailable（§3.1 枚举）。"""
    opened = None
    try:
        norm = _qu_validate(req)
        if norm is None:
            return _qu_bad_request()
        if con is None:
            con, _err = _ud_open()
            if con is None:
                return _qu_unavailable()
            opened = con
        return _qu_inner(con, norm)
    except Exception:
        return {"v": 1, "ok": False, "status": "error", "reason": "internal"}
    finally:
        if opened is not None:
            try:
                opened.close()
            except Exception:
                pass


def quota_usage_cli(raw):
    """CLI 入口：返回 (exit_code, stdout_line 或 None, stderr_hint 或 None)。
    与 usage-detail_cli 不同（那里缺参/坏 JSON 走 stderr + 退出 2），本子命令按
    §3.1「任何非法 → bad_request 契约、退出码 0」——主进程只认 stdout 首行
    JSON，其后不得有多余输出。"""
    if (not isinstance(raw, str) or not raw.strip()
            or len(raw.encode("utf-8", "replace")) > _QU_REQUEST_MAX_BYTES):
        return 0, json.dumps(_qu_bad_request(), ensure_ascii=False,
                             separators=(",", ":")), None
    try:
        parsed = json.loads(raw)
    except Exception:
        parsed = None
    norm = _qu_validate(parsed)
    line = quota_usage_json(norm) if norm is not None else _qu_bad_request()
    return 0, json.dumps(line, ensure_ascii=False, separators=(",", ":")), None


# =========================================================================
# P4 历史趋势 / 百分位 / 费用覆盖（usage-detail-history.md（git 历史），DEC-13）。
# 视图 trend / percentiles 挂进 usage-detail 同一契约（信封/白名单/半开区间沿用
# 查询规格）；零新分发文件、不进常驻协议、不接水位缓存。trend 桶不带费用列；
# 百分位复用 _percentile 单一实现与 usage_stats 窗口口径；费用覆盖/每轮平均费
# 只加键（cost meta.pricingCoverage 零新增 SQL；overview SQL 预算 6→7，DEC-13⑤）。
# =========================================================================

import bisect   # P4：日桶定位（行无序，轴边界表二分）
import math      # P4/review：游标 tv 有限性校验


def _ud_bad_req_norm(req):
    """bad_request 回执的 requestId 尽力回显（有且 ≤120 才带；scopeKey 恒 null）。"""
    rid = req.get("requestId") if isinstance(req, dict) else None
    if not isinstance(rid, str) or not 1 <= len(rid) <= 120:
        rid = None
    return {"requestId": rid}


def _ud_hour_axis(fm, tm):
    """epoch 整点小时桶轴（P4 §1.2：整点无 DST 歪斜；fm 对齐到含它的整点）。"""
    fm = max(fm, 0)
    s = fm - (fm % 3600000)
    pts = []
    while s < tm:
        pts.append((s, s + 3600000))
        s += 3600000
    return pts


def _ud_trend_now():
    """trend 的取数时刻（compare 触发/桶状态机用）；测试可替换以钉住「今日」，
    生产恒真实时钟。"""
    return int(time.time() * 1000)


def _ud_hour_clock(ts_ms):
    """本地钟点标签（%H:00）——昨日对比按钟点对齐（P4 §1.4），不带日期。"""
    try:
        return time.strftime("%H:00", time.localtime(max(0, ts_ms) // 1000))
    except (OSError, OverflowError, ValueError):
        return "00:00"


def _ud_local_midnight_ms(ts_ms):
    """ts 所在当地自然日零点（本地日历推导，禁 86400000 整除；防护 Windows CRT 边界）。"""
    sec = max(0, ts_ms) // 1000
    try:
        lt = time.localtime(sec)
        return max(0, int(time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))) * 1000)
    except (OSError, OverflowError, ValueError):
        return 0


def _ud_bucket_label(start_ms, bucket):
    try:
        lt = time.localtime(max(0, start_ms) // 1000)
        return time.strftime("%m-%d %H:00", lt) if bucket == "hour" else time.strftime("%Y-%m-%d", lt)
    except (OSError, OverflowError, ValueError):
        return "1970-01-01 00:00" if bucket == "hour" else "1970-01-01"


def _ud_trend_states(axis, totals, first_ms, now_ms):
    """桶状态机（P4 §1.2，tool-usage `_tool_view_trend` 同名语义）：
    数据史前 → missing；当前桶 → partial；未来桶 → missing（不画 0）；
    覆盖窗内无行 → explicit-zero；其余 observed。"""
    out = []
    for i, (s, e) in enumerate(axis):
        if first_ms is None:
            st = "missing" if totals[i] == 0 else "observed"
        elif e <= first_ms:
            st = "missing"
        elif s <= now_ms < e:
            st = "partial"
        elif s > now_ms:
            st = "missing"
        elif totals[i] == 0:
            st = "explicit-zero"
        else:
            st = "observed"
        out.append(st)
    return out


def _ud_view_trend(con, norm, ctx, win, cur, warnings):
    """P4.1 趋势（§1.3 SQL 预算：预检 count+min 1 条 + 行级取回 1 条 +
    昨日对比行级 0/1 条——对比为今日限定的可选第三条）。桶不带费用列。"""
    if ctx["kind"] == "turn":
        return {"error": "scope_unsupported"}   # 单轮无时间分布（P4 §1.1）
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    pre = con.execute(
        "SELECT count(*), min(m.completed_at) FROM model_usage m WHERE " + where,
        params).fetchone()
    candidate = pre[0] if pre else 0
    if candidate > _UD_TREND_MAX_ROWS:
        return {"error": "sample_capped", "meta": {"candidateRows": candidate}}
    if candidate == 0:
        # MAJOR-3（P4 review 第 3 轮）：范围内无完成行 → 空态、不构造桶轴——
        # session/project 的窗口是 [0, now) 全历史，空会话曾产出数千空桶。
        return {"items": [], "status": "empty", "totalCount": None}
    # MAJOR-3：session/project/all_projects 窗口是 [0, now) 全历史，轴起点若用
    # win[0] 会从 1970 起算并被 _tool_trend_axis 的 range(4000) 硬帽截断。轴起点
    # 改用数据实际覆盖窗：max(最早完成时刻所在本地日零点, end−366 天)，帽外行
    # 不进桶并带 range_clamped（沿用既有枚举）。起点取预检带回的 min(completed_at)，
    # SQL 预算不变（本注释即预算登记：trend 仍为预检 1 + 行级 1 + 昨日对比 0/1）。
    end = win[1]
    bucket = "hour" if (win[1] - win[0]) <= 48 * 3600000 else "day"   # 粒度按请求窗跨度（§1.2）
    if norm["kind"] == "today" or bucket == "hour":
        axis_start = win[0]   # today 维持今日轴；显式窄窗（≤48h）本身有界
    else:
        first = pre[1] or win[0]
        cap = max(0, end - _UD_RANGE_MAX_MS)   # 日桶上限 366 天（规格 §1.2；非负钳制防 Windows CRT 报错）
        day_start = _ud_local_midnight_ms(first)
        clamped = day_start < cap
        # 两个分支都对齐本地日零点（规格公式 max(首行所在本地日零点, end−366d) 的
        # 钳帽侧取帽所在日的零点，轴起点恒为整日边界）
        axis_start = day_start if not clamped else _ud_local_midnight_ms(cap)
        if clamped:
            warnings.append("range_clamped")   # 早于 366 天帽的历史不进桶
    axis = _ud_hour_axis(axis_start, end) if bucket == "hour" \
        else _tool_trend_axis(axis_start, end, "day")
    if not axis:
        return {"items": [], "status": "empty", "totalCount": None}
    if len(axis) > 366:
        # DST 折叠日可令 366 天窗多出 1 个墙钟日桶：保尾截头（帽外行本就不进桶）
        axis = axis[-366:]
        axis_start = axis[0][0]
    rows_sql = ("SELECT m.completed_at, m.computed_total_tokens, m.input_tokens,"
                " m.output_tokens FROM model_usage m WHERE " + where)
    rows = _ud_rows(con, rows_sql, params)
    _ud_probe_fullscan(con, rows_sql, params, warnings)
    n = len(axis)
    starts = [a[0] for a in axis]
    totals = [0] * n
    inputs = [0] * n
    outputs = [0] * n
    reqs = [0] * n
    lo = hi = None
    for r in rows:
        ts = r["completed_at"] or 0
        if ts < axis_start:
            continue   # 366 天帽外的历史行不进桶（range_clamped 已标注）
        i = bisect.bisect_right(starts, ts) - 1
        i = max(0, min(i, n - 1))
        totals[i] += r["computed_total_tokens"] or 0
        inputs[i] += r["input_tokens"] or 0
        outputs[i] += r["output_tokens"] or 0
        reqs[i] += 1
        if lo is None or ts < lo:
            lo = ts
        if hi is None or ts > hi:
            hi = ts
    now_ms = _ud_trend_now()
    states = _ud_trend_states(axis, totals, pre[1] if pre else None, now_ms)
    # 昨日当地同期对比（P4 §1.4）：仅当范围覆盖「今日当地自然日」时提供，按本地钟点标签
    # 对齐；非 today scope 须窗端恰为明日零点（P4 review 顺手项，规格口径）。
    today_mid = _ud_local_midnight_ms(now_ms)
    next_mid = _ud_local_midnight_ms(today_mid + 86400000 + 3600000)
    # 窗端恒被钳到取数时刻（查询规格 §4.1 end 缺省语义），「恰好覆盖今日自然日」
    # 按请求的 toMs 是否 ≥ 明日零点判定（effective end 到不了明日零点属预期）。
    compare = (bucket == "hour" and win[0] == today_mid
               and (norm["kind"] == "today" or (norm["toMs"] or 0) >= next_mid))
    ymap = {}
    y_dst_day = False
    if compare:
        y_mid = _ud_local_midnight_ms(win[0] - 1)
        y_dst_day = (win[0] - y_mid) != 86400000   # 昨日为 23/25 小时日（DST）
        yrows = con.execute(
            "SELECT m.completed_at, m.computed_total_tokens FROM model_usage m"
            " WHERE m.status='completed' AND m.completed_at>=? AND m.completed_at<?" + sf,
            [y_mid, win[0]] + sp).fetchall()
        yaxis = _ud_hour_axis(y_mid, win[0])
        ytotals = [0] * len(yaxis)
        y_first = None
        for (ts, tok) in yrows:
            ts = ts or 0
            i = max(0, min(ts // 3600000 - y_mid // 3600000, len(yaxis) - 1))
            ytotals[i] += tok or 0
            if ts and (y_first is None or ts < y_first):
                y_first = ts
        # MAJOR-1（P4-A05-review）：昨日桶的史前/覆盖窗判定必须用昨日自身数据的
        # 首行——复用今日窗 pre[1] 会让昨日桶 compareState 恒 missing，对比失效。
        ystates = _ud_trend_states(yaxis, ytotals, y_first, now_ms)
        for (s, _e), tot, st in zip(yaxis, ytotals, ystates):
            ymap.setdefault(_ud_hour_clock(s), (0, "missing"))
            prev = ymap[_ud_hour_clock(s)]
            ymap[_ud_hour_clock(s)] = (prev[0] + tot,
                                       st if st != "missing" else prev[1])
    items = []
    for i, (s, e) in enumerate(axis):
        item = {"startMs": s, "endMs": e, "label": _ud_bucket_label(s, bucket),
                "state": states[i], "requests": reqs[i], "input": inputs[i],
                "output": outputs[i], "total": totals[i]}
        if compare:
            hit = ymap.get(_ud_hour_clock(s))
            if hit is not None:
                item["compareTotal"] = hit[0]
                item["compareState"] = hit[1]
        items.append(item)
    if compare and y_dst_day:
        warnings.append("dst_misaligned")   # 昨日 23/25 钟点日：逐桶对标签可能对不上（一次）
    meta = {"bucket": bucket, "tzName": datetime.now().astimezone().tzname() or "local"}
    if compare:
        meta["compare"] = "yesterday_hourly"
    if "range_clamped" in warnings:
        meta["clamped"] = True
    has_data = any(t > 0 for t in totals)
    if any(st == "partial" for st in states) or "range_clamped" in warnings:
        status = "partial"   # P4 §1.3：partial 桶/clamped → partial（沿用 tool-usage）
    elif has_data:
        status = "ready"
    else:
        status = "empty"
    return {"items": items, "status": status, "meta": meta,
            "dataRange": (lo or 0, hi or 0),
            "coverage": {"firstMs": pre[1] or 0, "lastMs": hi or 0} if candidate else None,
            "totalCount": None}


def _ud_local_day_key(ms):
    """毫秒时刻 → 本地日 "YYYY-MM-DD"（time.localtime 与 _ud_chart_time_range 同源；
    DST 由平台 C 库承载，跨 DST 的本地日去重/排序天然正确）。不可表达时刻返回 None。"""
    if not isinstance(ms, (int, float)) or isinstance(ms, bool) or ms < 0 or not math.isfinite(ms):
        return None
    try:
        local = time.localtime(ms / 1000.0)
    except (OSError, OverflowError, ValueError):
        return None
    return "%04d-%02d-%02d" % (local.tm_year, local.tm_mon, local.tm_mday)


def _ud_interval_stats(rows, candidate):
    """A4 条件指标·区间并集与并发：同完成请求集合的
    合法 [started_at, completed_at) 毫秒区间（started<completed 才有效，无效剔除并
    计数 invalidIntervals）。并集/跨度扫线合并；峰值并发扫线为「同刻结束先于开始」
    的半开语义（[0,10)+[10,20) 峰值 1）；gapMs=span−active（并集⊆[min start,max end)，
    span≥active 恒成立，无负值）。区间数超 _UD_INTERVAL_CAP 只对前 _UD_INTERVAL_CAP
    条计算 → intervalsTruncated（超限明示）。仅 percentiles 视图显式调用（零默认查询）。"""
    intervals = []
    invalid = 0
    for r in rows:
        s = r.get("started_at")
        e = r.get("completed_at")
        if (not isinstance(s, (int, float)) or isinstance(s, bool) or
                not isinstance(e, (int, float)) or isinstance(e, bool) or s >= e):
            invalid += 1
            continue
        intervals.append((s, e))
    truncated = len(intervals) > _UD_INTERVAL_CAP
    if truncated:
        intervals = intervals[:_UD_INTERVAL_CAP]   # 行集无 ORDER BY，按取回序取前段
    out = {"intervalCount": len(intervals)}
    if invalid:
        out["invalidIntervals"] = invalid
    if candidate > 0:
        out["coverageIntervals"] = round(len(intervals) / candidate, 4)
    if truncated:
        out["intervalsTruncated"] = True
    if not intervals:
        return out
    intervals.sort()
    sum_ms = 0
    active = 0
    cs = ce = None
    events = []
    for s, e in intervals:
        sum_ms += e - s
        events.append((s, 1))
        events.append((e, -1))
        if cs is None:
            cs, ce = s, e
        elif s <= ce:   # 重叠或相邻（半开区间首尾相接无隙）并入当前合并段
            if e > ce:
                ce = e
        else:
            active += ce - cs
            cs, ce = s, e
    active += ce - cs
    span = intervals[-1][1] - intervals[0][0]
    events.sort()   # (t,-1) < (t,+1)：同刻先减后加，半开边界不虚增峰值
    peak = cur = 0
    for _t, d in events:
        cur += d
        if cur > peak:
            peak = cur
    out["sumIntervalsMs"] = sum_ms
    out["activeMs"] = active
    out["spanMs"] = span
    out["gapMs"] = span - active
    out["meanConcurrency"] = round(sum_ms / active, 4)   # 有效区间非空 → active>0
    out["peakConcurrency"] = peak
    return out


def _ud_calendar_stats(rows, now_ms):
    """A4 条件指标·日历统计：数据
    首日到最后数据日按本地日去重（含 DST；_ud_local_day_key）。activeDayAvg=
    totalTokens/activeDays；calendarDayAvg 分母=完整日历日数（今天未过完不计入分母，
    今天已完成量单列 partialTodayTokens），完整日数超 _UD_CALENDAR_DAY_CAP 时分母截到
    帽值并明示 calendarTruncated。peakDay=total 最大的本地日（并列取最早），只表征
    范围内数据、不标全量（coverage 语义已有）。仅 percentiles 视图显式调用。"""
    per_day = {}
    for r in rows:
        day = _ud_local_day_key(r.get("completed_at"))
        if day is not None:
            per_day[day] = per_day.get(day, 0) + (r.get("computed_total_tokens") or 0)
    if not per_day:
        return {}
    days = sorted(per_day)   # "YYYY-MM-DD" 字典序=时间序
    total = sum(per_day.values())
    out = {"activeDays": len(days), "totalTokens": int(total),
           "activeDayAvg": int(round(total / len(days)))}
    today = _ud_local_day_key(now_ms)
    if today is not None and today in per_day:
        out["partialTodayTokens"] = int(per_day[today])
    # 完整日历日：数据首日 → 最后一个「今天之前」的数据日（今天未过完不计入分母；
    # naive datetime 差=纯日历日数，不受 DST 影响）。
    complete = [d for d in days if today is None or d < today]
    if complete:
        first_d = datetime.strptime(complete[0], "%Y-%m-%d")
        last_d = datetime.strptime(complete[-1], "%Y-%m-%d")
        n_complete = (last_d - first_d).days + 1
        if n_complete > _UD_CALENDAR_DAY_CAP:
            n_complete = _UD_CALENDAR_DAY_CAP
            out["calendarTruncated"] = True
        out["calendarDayAvg"] = int(round(total / n_complete))
    peak_day = None
    peak_total = None
    for day in days:   # 并列取最早（严格大于才替换）
        t = per_day[day]
        if peak_total is None or t > peak_total:
            peak_day, peak_total = day, t
    out["peakDay"] = {"day": peak_day, "total": int(peak_total)}
    return out


def _ud_view_percentiles(con, norm, ctx, win, cur, warnings):
    """P4.2 百分位（§2.4 SQL 预算 2：count 预检 + 行级取回，无 ORDER BY）。
    三集独立：速度=legacy main_turn / v321 ua 统一行集（usage_stats 口径/covers 单一实现）；
    ttft=time_to_first_token_ms>0；dur=duration_ms>0；覆盖率分母=候选行数。
    nearest-rank 复用 _percentile；门控 5/10/20 不足省键（不写 0）。
    A4 条件指标：P10 键、请求覆盖键与样本数、
    intervalStats（区间并集/并发）、calendarStats（本地活跃日/日均/峰值日）——
    两组仅在显式打开 percentiles 视图时计算（overview 无这些键，零默认查询）。"""
    wf, wp = _ud_window_frag(win)
    sf, sp = _ud_scope_frag(ctx, norm)
    where = "m.status='completed'" + wf + sf
    params = wp + sp
    pre = con.execute("SELECT count(*) FROM model_usage m WHERE " + where, params).fetchone()
    candidate = pre[0] if pre else 0
    if candidate > _UD_PCT_SAMPLE_CAP:
        return {"error": "sample_capped", "meta": {"candidateRows": candidate}}
    rows_sql = ("SELECT m.output_tokens, m.first_token_at, m.completed_at, m.started_at,"
                " m.reasoning_tokens, m.model_id, m.provider_id, m.duration_ms,"
                " m.time_to_first_token_ms, m.query_source, m.computed_total_tokens"
                " FROM model_usage m WHERE " + where)
    rows = _ud_rows(con, rows_sql, params)
    _ud_probe_fullscan(con, rows_sql, params, warnings)
    covers = _provider_first_token_cover_rules(con, use_cache=False)
    tps_vals = []
    ttft_vals = []
    dur_vals = []
    rated_out = total_out = 0
    eligible = 0
    for r in rows:
        total_out += r["output_tokens"] or 0
        st = _ud_row_rate(r, covers)
        # §2.2：速度集 legacy 只取 main_turn；v321/F02 ua 统一范围=全行（与卡/overview 同源）
        is_main = ctx.get("ua") or r["query_source"] is None or r["query_source"] == "main_turn"
        if is_main:
            eligible += 1
        if st["rated"] and is_main:
            tps_vals.append(st["tokPerSec"])
            rated_out += st["output"]
        ttft = r["time_to_first_token_ms"]
        if isinstance(ttft, (int, float)) and not isinstance(ttft, bool) and ttft > 0:
            ttft_vals.append(ttft)
        d = r["duration_ms"]
        if isinstance(d, (int, float)) and not isinstance(d, bool) and d > 0:
            dur_vals.append(d)

    def metric_row(metric, vals, unit, p10_unit):
        item = {"metric": metric, "sampleCount": len(vals), "candidateCount": candidate}
        if len(vals) >= _UD_PCT_MIN_P10:
            v = _percentile(sorted(vals), 10)
            # A4 契约键名 p10Tps/p10Ttft/p10Dur（既有 p50/p95 沿单位 Ms 命名，保持不动）
            item["p10" + p10_unit] = _ud_round1(v) if p10_unit == "Tps" else int(round(v))
        if len(vals) >= _UD_PCT_MIN_P50:
            v = _percentile(sorted(vals), 50)
            item["p50" + unit] = _ud_round1(v) if unit == "Tps" else int(round(v))
        if len(vals) >= _UD_PCT_MIN_P95:
            v = _percentile(sorted(vals), 95)
            item["p95" + unit] = _ud_round1(v) if unit == "Tps" else int(round(v))
        return item

    items = [metric_row("tps", tps_vals, "Tps", "Tps"),
             metric_row("ttft", ttft_vals, "Ms", "Ttft"),
             metric_row("dur", dur_vals, "Ms", "Dur")]
    meta = {}
    if total_out > 0:
        meta["rateCoverage"] = round(rated_out / total_out, 4)   # aggregate_requests 同公式
    # A4：样本数（计数恒为真实值，0 有效）与请求覆盖（分母 0 省键，不显 0）
    meta["ratedSamples"] = len(tps_vals)
    meta["ttftSamples"] = len(ttft_vals)
    meta["durationSamples"] = len(dur_vals)
    if eligible > 0:
        meta["rateRequestCoverage"] = round(len(tps_vals) / eligible, 4)
    if candidate > 0:
        meta["ttftCoverage"] = round(len(ttft_vals) / candidate, 4)
        meta["durationCoverage"] = round(len(dur_vals) / candidate, 4)
        meta["intervalStats"] = _ud_interval_stats(rows, candidate)
        calendar = _ud_calendar_stats(rows, int(time.time() * 1000))
        if calendar:
            meta["calendarStats"] = calendar
    if covers:
        meta["coversApplied"] = True
    rng = _ud_page_range(rows, "completed_at", "completed_at")
    return {"items": items, "meta": meta, "totalCount": None, "dataRange": rng,
            "coverage": {"firstMs": rng[0], "lastMs": rng[1]} if rows else None}


def _ud_cost_pricing_coverage(groups, warnings):
    """P4.3 §3.1：cost 响应 meta.pricingCoverage——同一 GROUP BY 全部组（截断前）
    按 lookup_full tier 累加 token 占比，零新增 SQL。全 default → pricing_default_only；
    空模型名组 → empty_model_group（行级照常计价，不伪造 0）。"""
    if _pricing is None:
        return None
    cov = {"exactTokens": 0, "fuzzyTokens": 0, "defaultTokens": 0,
           "totalTokens": 0, "defaultGroups": 0}
    empty_model = False
    for g in groups:
        raw = g.get("model_id")
        if raw is None or raw == "":
            empty_model = True   # NULL / 空模型名组：按兜底价计且入 default 档（MINOR-5，
                                 # Σ三档恒=totalTokens），行级照常计价不伪造 0
        try:
            _rates, _key, tier = _pricing.lookup_full(g.get("modelId") or "",
                                                      g.get("provider_id") or "")
        except Exception:
            continue
        tok = g.get("total") or 0
        cov[tier + "Tokens"] = cov.get(tier + "Tokens", 0) + tok
        cov["totalTokens"] += tok
        if tier == "default":
            cov["defaultGroups"] += 1
    if empty_model:
        warnings.append("empty_model_group")
    if cov["totalTokens"] > 0 and cov["defaultTokens"] == cov["totalTokens"]:
        warnings.append("pricing_default_only")
    return cov


def _ud_turn_costs(con, where, params, warnings, known_turns=None):
    """P4.3 §3.2：overview 每轮平均费（SQL 预算 6→7，DEC-13⑤，新增 1 条轮级
    GROUP BY）。轮身份=(session_id, coalesce(turn_id,''))；轮费=轮内 (model,provider)
    分组按 merge_model_costs 同一舍入序计价之和；组数帽 _UD_COST_GROUP_CAP 超限
    → 键省略 + groups_truncated（known_turns 已超帽时短路跳过聚合 SQL）。返回
    meta 片段（无价/无值轮 → 空 meta）。"""
    out_meta = {}
    if known_turns is not None and known_turns > _UD_COST_GROUP_CAP:
        warnings.append("groups_truncated")   # 轮数已超帽：直接短路跳过全表 GROUP BY（省大库耗时）
        return out_meta
    turn_rows = _ud_rows(con, (
        "SELECT m.session_id, coalesce(m.turn_id,'') AS turn_key, m.model_id, m.provider_id,"
        " coalesce(sum(m.input_tokens),0) AS input, coalesce(sum(m.output_tokens),0) AS output,"
        " coalesce(sum(m.cache_read_input_tokens),0) AS cache_read,"
        " coalesce(sum(m.cache_creation_input_tokens),0) AS cache_write"
        " FROM model_usage m WHERE " + where +
        " GROUP BY m.session_id, coalesce(m.turn_id,''), m.model_id, m.provider_id"), params)
    turns = {}
    for g in turn_rows:
        raw = g["model_id"] or ""
        name = _canon_model_name(None, raw)
        turns.setdefault((g["session_id"], g["turn_key"]), []).append(
            (name, g["provider_id"] or "", g["input"], g["output"],
             g["cache_read"], g["cache_write"]))
    if len(turns) > _UD_COST_GROUP_CAP:
        warnings.append("groups_truncated")   # 轮数超帽：派生键省略（缺失≠0）
        return out_meta
    if _pricing is None or not turns:
        return out_meta
    total_cost = 0.0
    n = 0
    for groups in turns.values():
        merged = _ud_merge_costs(groups)
        if merged:
            total_cost += merged[0]
            n += 1
    if n:
        out_meta["perTurnAvgCostUsd"] = round(total_cost / n, 8)
    return out_meta


_UD_HANDLERS["trend"] = _ud_view_trend
_UD_HANDLERS["percentiles"] = _ud_view_percentiles


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
