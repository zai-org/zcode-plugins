# -*- coding: utf-8 -*-
"""会话资源中心的只读数据层与常驻 worker（stdio JSON 行，零依赖，兼容 Python 3.8+）。

扩展进程在首次绑定查询时惰性启动 `python assets_query.py serve`，经 stdin / stdout 的 JSON 行对话：扩展进程给出
**已授权成员会话清单**（权威校验在扩展进程），本模块只读本地 CLI 库里 `type = "file"` 的 part 行，归类、去重、分页，
并按预算解码 artifact 容器与内嵌附件。契约见 specs/session-assets.md（总纲）与 specs/session-assets-data.md（数据分册）。

- 库路径与只读连接复用 `zusage.zcode_db_path` / `zusage._open_ro_strict`（恒 zcode 的特性专用读：不经 connect() 分派、
  不建 HostContext，也不为此改 zusage.py）；每个请求各开一条短连接，请求之间不持读事务。
- 应答里不出现文件系统路径、artifact URI 与 SQL；`locator` 是唯一返回路径的应答，只给扩展进程写动作票据。
- 导入期零副作用：不打开数据库、不读 artifact 目录、不写文件、不起定时器。stderr 只写脱敏诊断。
"""
import base64
import bisect
import errno
import hashlib
import hmac
import json
import ntpath
import os
import posixpath
import re
import secrets
import sqlite3
import stat
import struct
import sys
import time
import unicodedata
from pathlib import Path
from urllib.parse import unquote

sys.path.insert(0, str(Path(__file__).parent))
import zusage  # noqa: E402

PROTOCOL = 1
# 标识类正则的行尾锚一律用 \Z（严格串尾）：`$` 还能匹配尾随换行之前的位置，"sess_x\n" 不该算合法 id
SESSION_ID_RE = re.compile(r"^(sess|session)_[A-Za-z0-9._-]{1,120}\Z")
ARTIFACT_ID_RE = re.compile(r"^tool-result-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z")
OP_NAMES = ("ping", "open_scope", "snapshot", "list", "sessions", "detail", "references", "content",
            "check_reference", "locator")
ASSET_TYPES = ("image", "document", "spreadsheet", "archive", "code", "media", "web", "presentation", "other")

# 预算（数据分册 §9；页面不能抬高）
MAX_LIMIT = 60
DEFAULT_LIMIT = 60
MAX_REQUEST_BYTES = 64 * 1024       # 除 open_scope 外的请求：字段都很短，超过即拒
MAX_OPEN_BYTES = 8 * 1024 * 1024    # open_scope 独有：成员清单随成员数线性增长
MAX_MEMBERS = 20000
MAX_CHILD_DEPTH = 16
SLICE_MS = 120
OPEN_SLICE_MS = 250
STATEMENT_TIMEOUT_MS = 5000
MEMBER_BUDGET_MS = 5000             # 单个成员（含聚合的子会话）的墙钟预算：覆盖 Python 侧的逐行解析
MAX_TIMED_OUT = 100                 # diagnostics.timedOutSessions 最多列出的成员数（其余只计数）
THUMB_MAX_BYTES = 2 * 1024 * 1024
IMAGE_MAX_BYTES = 20 * 1024 * 1024
IMAGE_MAX_PIXELS = 40000000
FILE_MAX_BYTES = 32 * 1024 * 1024    # content 的 file 模式（动作分册 §3.2）：给「打开 / 另存为」的原始字节上限
TEXT_MAX_BYTES = 64 * 1024
INLINE_HASH_MAX_BYTES = 8 * 1024 * 1024
DATA_URL_HEADER_MAX = 512          # 宿主 DATA_URL_HEADER_MAX_BYTES 同值

_ARTIFACT_PREFIX = "zcode-artifact://"
_ARTIFACT_SCHEME = "zcode-artifact:"
_ARTIFACT_MAX_URI = 1024
_SHA256_RE = re.compile(r"^(?:sha256:)?([0-9a-f]{64})\Z")
_CURSOR_SIGNATURE_RE = re.compile(r"^[0-9a-f]{32}\Z")      # 游标签名字段：HMAC-SHA256 截断的 32 位小写十六进制
_BAD_PERCENT_RE = re.compile(r"%(?![0-9a-fA-F]{2})")
_MIME_RE = re.compile(r"^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9*][a-z0-9!#$&^_.+*-]*$")
_GENERIC_MIMES = ("text/plain", "application/octet-stream")     # 类型表：声明不够具体，先看扩展名
_COMPAT_GENERIC_MIMES = ("application/octet-stream", "image/*")  # 相容性：只信魔数的泛型声明（总纲 §7.4）


class AssetsQueryError(Exception):
    """带错误码的失败：`code` 取总纲 §8 的集合，`reason` 是数据分册列出的静态标记（不含路径与内容）。"""

    def __init__(self, code, reason=None):
        super().__init__(code)
        self.code = code
        self.reason = reason


class _MemberBudgetExceeded(Exception):
    """单个成员扫描超出墙钟预算（Python 侧逐行解析的时间不归 SQLite 的进度回调管）。"""

    __slots__ = ()


def _invalid(reason):
    return AssetsQueryError("invalid_input", reason)


# ---------------------------------------------------------------- 纯函数：id、路径与名称

_ALLOWED_SEGMENT = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")


def sanitize_path_segment(value):
    """宿主 artifact 目录的段清洗，与 `value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "unknown"`
    逐 UTF-16 码元等值——增补平面字符占两个码元、各替换一次。"""
    encoded = value.encode("utf-16-be", "surrogatepass")
    out = []
    for i in range(0, len(encoded), 2):
        unit = chr((encoded[i] << 8) | encoded[i + 1])
        out.append(unit if unit in _ALLOWED_SEGMENT else "_")
    return "".join(out)[:120] or "unknown"


def _decode_uri_component(raw):
    """等价于 `decodeURIComponent`：只解码一次；`%` 后面不是两位十六进制或解出的不是合法 UTF-8 都算失败。"""
    if _BAD_PERCENT_RE.search(raw):
        return None
    try:
        return unquote(raw, errors="strict")
    except UnicodeDecodeError:
        return None


def parse_artifact_uri(uri):
    """`zcode-artifact://<会话 id>/<artifact id>` → `(session_id, artifact_id)`；不合法返回 `None`。

    镜像宿主 `parseArtifactUri`（两个组件各解码一次）并收紧：不接受 userinfo、端口、查询串与片段，
    路径只能是单段；解码后的两个组件再过各自的正则（宿主只查非空）。"""
    if not isinstance(uri, str) or not uri or len(uri) > _ARTIFACT_MAX_URI:
        return None
    if uri[:len(_ARTIFACT_PREFIX)].lower() != _ARTIFACT_PREFIX:
        return None
    rest = uri[len(_ARTIFACT_PREFIX):]
    if not rest or "?" in rest or "#" in rest or "@" in rest or "\\" in rest:
        return None
    host, sep, tail = rest.partition("/")
    if not sep or not tail or "/" in tail or ":" in host:
        return None
    session_id = _decode_uri_component(host)
    artifact_id = _decode_uri_component(tail)
    if not session_id or not artifact_id:
        return None
    if not SESSION_ID_RE.match(session_id) or not ARTIFACT_ID_RE.match(artifact_id):
        return None
    return session_id, artifact_id


def _is_absolute(value):
    return value.startswith("/") or value.startswith("\\") or bool(re.match(r"^[A-Za-z]:[\\/]", value))


def resolve_artifact_root(env=None, home=None):
    """artifact 根（数据分册 §7.1）：`ZCODE_STORAGE_DIR` → `<home>/.zcode/cli/config.json` 的 `storage.dir` → `~/.zcode`，
    再按宿主规则取 `basename == "cli" ? 根 : 根/cli` 接 `artifacts`。存储根是相对路径时返回 `None`
    （拿不到宿主进程的 cwd，不猜）；不从库路径反推。"""
    env = os.environ if env is None else env
    home_dir = str(Path.home()) if home is None else str(home)
    raw = env.get("ZCODE_STORAGE_DIR")
    if not (isinstance(raw, str) and raw.strip()):
        raw = None
        try:
            with open(os.path.join(home_dir, ".zcode", "cli", "config.json"), "r", encoding="utf-8") as handle:
                config = json.load(handle)
        except (OSError, ValueError):
            config = None
        storage = config.get("storage") if isinstance(config, dict) else None
        if isinstance(storage, dict) and isinstance(storage.get("dir"), str):
            raw = storage["dir"]
    if raw is None:
        raw = "~/.zcode"
    value = raw.strip()
    if value.startswith("~/"):
        root = os.path.join(home_dir, value[2:])
    elif _is_absolute(value):
        root = value
    else:
        return None
    root = os.path.normpath(root)
    if posixpath.basename(root.replace("\\", "/")).lower() == "cli":
        return os.path.join(root, "artifacts")
    return os.path.join(root, "cli", "artifacts")


def _path_form(path):
    """只看字符串判断路径形态，不访问文件系统：posix / win 是绝对路径，其余都要拒绝。"""
    if path.startswith("\\\\?\\") or path.startswith("\\\\.\\") or path.startswith("//?/") or path.startswith("//./"):
        return "device"
    if path.startswith("\\\\") or path.startswith("//"):
        return "unc"
    if path.startswith("/"):
        return "posix"
    if re.match(r"^[A-Za-z]:[\\/]", path):
        return "win"
    return "relative"


def _normalize_abs_path(path, form):
    """纯字符串规范化：不做符号链接解析、不访问文件系统。统一成正斜杠分隔；Windows 盘符大写。"""
    if form == "posix":
        normalized = posixpath.normpath(path)
        return normalized or None
    flattened = path.replace("\\", "/")
    normalized = ntpath.normpath(flattened).replace("\\", "/")
    if not re.match(r"^[A-Za-z]:/", normalized):
        return None
    return normalized[0].upper() + normalized[1:]


_HOME_DENY_DIRS = (".zcode", ".ssh", ".gnupg", ".aws", ".azure", ".config/gcloud", ".kube", ".docker",
                   "Library/Keychains", ".local/share/keyrings")
_SYSTEM_DENY_DIRS = ("/dev", "/proc", "/sys")
_WIN_CREDENTIAL_DIRS = (("APPDATA", "Microsoft/Credentials"), ("APPDATA", "Microsoft/Protect"),
                        ("LOCALAPPDATA", "Microsoft/Credentials"), ("LOCALAPPDATA", "Microsoft/Protect"))
_DENY_FILE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".kdbx")
_DENY_FILE_PREFIXES = ("id_rsa", "id_ed25519", "id_ecdsa", ".env")
_DENY_FILE_NAMES = (".netrc", "credentials")


def _under(path, prefix):
    return path == prefix or path.startswith(prefix + "/")


def _compare_key(text, form):
    """比对键（输入已小写、正斜杠分隔）。Windows 会吞掉每个路径段末尾的点与空格——`.ssh.\\id_rsa.` 就是
    `.ssh\\id_rsa`，目录段也一样——所以每一段都去掉尾点与尾空格再比；首段是盘符，原样保留。"""
    if form != "win":
        return text
    segments = text.split("/")
    return "/".join([segments[0]] + [segment.rstrip(". ") or segment for segment in segments[1:]])


def classify_reference_path(path, home=None, env=None):
    """文件引用的路径策略（数据分册 §7.3）：只做字符串判断。返回
    `{"state": ok / denied / unsupported, "path": 规范化路径或 None, "reason": 静态标记或 None}`。"""
    result = {"state": "unsupported", "path": None, "reason": "invalid_path"}
    if not isinstance(path, str) or not path or len(path) > 4096 or "\x00" in path:
        return result
    form = _path_form(path)
    reasons = {"relative": "relative_path", "unc": "unc_path", "device": "device_path"}
    if form in reasons:
        result["reason"] = reasons[form]
        return result
    normalized = _normalize_abs_path(path, form)
    if not normalized:
        return result
    # 一律按小写比对：macOS 与 Windows 的文件系统默认不区分大小写，`~/.SSH` 就是 `~/.ssh`；
    # 在区分大小写的文件系统上多拒一条只会更安全。
    lowered = normalized.lower()
    env = os.environ if env is None else env
    # 宿主的形态看 home（缺省 home 也是字符串——真实入口不显式传）
    home_raw = str(Path.home()) if home is None else str(home)
    home_form = _path_form(home_raw)
    windows = form == "win" or home_form == "win"
    if windows and ":" in (lowered[2:] if form == "win" else lowered):
        # 盘符之后的冒号只会是备用数据流（`notes.txt:hidden`、`key.pem::$DATA`）：读到的是流，不是「那个文件」；
        # 不带盘符的路径没有盘符可豁免，任何冒号都是
        return result
    # 比对键按宿主的形态归一（home 的形态）：Windows 宿主上不带盘符的根相对路径同样会被系统吞掉段尾的点与空格
    lowered = _compare_key(lowered, "win" if windows else form)
    # home 的比对键。home 与被测路径不同族时：POSIX 宿主上的 Windows 路径没有任何解释能让它落到真实文件，
    # 宿主在 POSIX 上也不会写出这种路径，失败关闭；Windows 宿主上不带盘符的根相对路径按 home 所在的盘符理解，
    # 用去掉盘符的键比对——省掉盘符不能绕过拒绝清单
    home_key = None
    if home_form == form:
        normalized_home = _normalize_abs_path(home_raw, form)
        home_key = _compare_key(normalized_home.lower(), form) if normalized_home else None
    elif form == "win":
        result["reason"] = "cross_family_path"
        return result
    else:
        normalized_home = _normalize_abs_path(home_raw, "win")
        home_key = _compare_key(normalized_home.lower(), "win").split(":", 1)[1] if normalized_home else None
    for index, deny in enumerate(_HOME_DENY_DIRS):
        if home_key and _under(lowered, home_key + "/" + deny.lower()):
            return {"state": "denied", "path": None, "reason": "deny_host_data" if index == 0 else "deny_sensitive_dir"}
    if form == "posix":
        for deny in _SYSTEM_DENY_DIRS:
            if _under(lowered, deny):
                return {"state": "denied", "path": None, "reason": "deny_device_dir"}
    if windows:
        for key, deny in _WIN_CREDENTIAL_DIRS:
            base = env.get(key)
            if isinstance(base, str) and base.strip() and _path_form(base.strip()) == "win":
                base_dir = _normalize_abs_path(base.strip(), "win")
                if base_dir:
                    base_key = _compare_key(base_dir.lower(), "win")
                    if form != "win":                      # 不带盘符的路径：按 home 所在的同一个盘符理解
                        base_key = base_key.split(":", 1)[1]
                    if _under(lowered, base_key + "/" + deny.lower()):
                        return {"state": "denied", "path": None, "reason": "deny_sensitive_dir"}
    # 文件名规则（Windows 的段尾点与空格上面已随每一段去过，`.env.` 就是 `.env`）
    stem = lowered.rsplit("/", 1)[-1]
    if (stem.endswith(_DENY_FILE_SUFFIXES) or stem.startswith(_DENY_FILE_PREFIXES)
            or stem in _DENY_FILE_NAMES):
        return {"state": "denied", "path": None, "reason": "deny_sensitive_file"}
    return {"state": "ok", "path": normalized, "reason": None}


def normalize_mime(raw):
    """声明 mime 归一：小写、去参数、≤ 128 字符；形状不对按缺失处理。"""
    if not isinstance(raw, str):
        return None
    value = raw.split(";", 1)[0].strip().lower()
    if not value or len(value) > 128 or not _MIME_RE.match(value):
        return None
    return value


_TYPE_BY_MIME_PREFIX = (("image/", "image"), ("audio/", "media"), ("video/", "media"))
_TYPE_BY_MIME = {
    "text/html": "web", "application/xhtml+xml": "web",
    "application/pdf": "document", "application/msword": "document", "application/rtf": "document",
    "application/epub+zip": "document", "text/markdown": "document", "text/plain": "document",
    "text/csv": "spreadsheet", "application/json": "code",
}
_TYPE_BY_MIME_INFIX = (
    ("officedocument.presentationml", "presentation"),
    ("officedocument.spreadsheetml", "spreadsheet"),
    ("officedocument.wordprocessingml", "document"),
    ("ms-powerpoint", "presentation"),
    ("ms-excel", "spreadsheet"),
    ("opendocument.presentation", "presentation"),
    ("opendocument.spreadsheet", "spreadsheet"),
    ("opendocument.text", "document"),
    ("text/x-", "code"),
    ("x-tar", "archive"), ("gzip", "archive"), ("x-bzip2", "archive"), ("bzip2", "archive"),
    ("x-xz", "archive"), ("x-7z-compressed", "archive"), ("vnd.rar", "archive"), ("application/zip", "archive"),
)
_EXT_TYPES = {}
for _exts, _kind in (
        (("ppt", "pptx", "odp", "key"), "presentation"),
        (("xls", "xlsx", "csv", "ods", "numbers"), "spreadsheet"),
        (("zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar"), "archive"),
        (("py", "js", "ts", "tsx", "jsx", "java", "c", "h", "cpp", "hpp", "cs", "go", "rs", "rb", "php", "swift",
          "kt", "scala", "sh", "bash", "zsh", "ps1", "sql", "yaml", "yml", "toml", "xml", "css", "scss", "less",
          "vue", "svelte", "json"), "code"),
        (("md", "txt", "rtf", "doc", "docx", "odt", "pages", "epub", "log", "pdf"), "document"),
        (("htm", "html", "xhtml"), "web"),
):
    for _ext in _exts:
        _EXT_TYPES[_ext] = _kind
_EXT_BY_MIME = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
                "text/plain": "txt", "application/pdf": "pdf", "text/csv": "csv", "text/markdown": "md"}


def _extension_of(name):
    base = re.split(r"[\\/]", name)[-1]
    if "." not in base:
        return None
    return base.rsplit(".", 1)[1].lower() or None


def asset_type_for(mime, name):
    """九类之一：先按 mime、再按扩展名表，都不中为 `other`。宿主把多数文本文件标成 `text/plain`，
    所以泛型 mime（含缺失）先看扩展名。"""
    mime = normalize_mime(mime)
    if mime and mime not in _GENERIC_MIMES:
        for prefix, kind in _TYPE_BY_MIME_PREFIX:
            if mime.startswith(prefix):
                return kind
        if mime in _TYPE_BY_MIME:
            return _TYPE_BY_MIME[mime]
        for infix, kind in _TYPE_BY_MIME_INFIX:
            if infix in mime:
                return kind
    ext = _extension_of(name) if isinstance(name, str) and name else None
    if ext and ext in _EXT_TYPES:
        return _EXT_TYPES[ext]
    if mime == "text/plain":
        return "document"
    return "other"


def safe_display_name(raw, fallback_prefix, part_id, mime=None):
    """页面可见的名称：`filename` 或 `url` 的安全 basename——去掉路径分隔符与控制 / 格式字符、折叠空白、截到 255；
    缺失时用 `<前缀>-<part id 末 8 位>[.<按 mime 推的扩展名>]`。不含目录。"""
    name = ""
    if isinstance(raw, str) and raw:
        name = re.split(r"[\\/]", raw)[-1]
        cleaned = []
        for ch in name:
            category = unicodedata.category(ch)
            cleaned.append("" if category in ("Cf", "Cs") else " " if category == "Cc" or ch == "\x7f" else ch)
        name = re.sub(r"\s+", " ", "".join(cleaned)).strip()[:255].strip()
        if name in (".", ".."):
            name = ""
    if name:
        return name
    tail = re.sub(r"[^A-Za-z0-9]", "", str(part_id or ""))[-8:] or "0"
    ext = _EXT_BY_MIME.get(normalize_mime(mime))
    return "%s-%s%s" % (fallback_prefix, tail, "." + ext if ext else "")


# ---------------------------------------------------------------- 纯函数：mime、魔数与图片尺寸

def sniff_mime(head):
    """按魔数给出 mime；认不出返回 `None`。"""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head.startswith(b"%PDF-"):
        return "application/pdf"
    if head[:4] == b"PK\x03\x04":          # 只认本地文件头；空归档与分卷标记出现在文件中段，不当魔数
        return "application/zip"
    return None


_JPEG_SOF = frozenset((0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF))


def image_dimensions(head):
    """从文件头读像素尺寸：PNG（IHDR）、JPEG（SOF）、GIF（逻辑屏幕描述，宽在前）、WebP（VP8 / VP8L / VP8X）。
    认不出返回 `None`。"""
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        if len(head) < 24 or head[12:16] != b"IHDR":
            return None
        return struct.unpack(">II", head[16:24])
    if head[:6] in (b"GIF87a", b"GIF89a"):
        if len(head) < 10:
            return None
        return struct.unpack("<HH", head[6:10])
    if head[:3] == b"\xff\xd8\xff":
        i, size = 2, len(head)
        while i + 4 <= size:
            if head[i] != 0xFF:
                return None
            while i < size and head[i] == 0xFF:
                i += 1
            if i >= size:
                return None
            marker = head[i]
            i += 1
            if marker == 0xD8 or marker == 0x01 or 0xD0 <= marker <= 0xD7:
                continue
            if i + 2 > size:
                return None
            length = struct.unpack(">H", head[i:i + 2])[0]
            if marker in _JPEG_SOF:
                if i + 7 > size:
                    return None
                height, width = struct.unpack(">HH", head[i + 3:i + 7])
                return (width, height)
            if marker == 0xDA or length < 2:
                return None
            i += length
        return None
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        fourcc = head[12:16]
        if fourcc == b"VP8 " and len(head) >= 30 and head[23:26] == b"\x9d\x01\x2a":
            width, height = struct.unpack("<HH", head[26:30])
            return (width & 0x3FFF, height & 0x3FFF)
        if fourcc == b"VP8L" and len(head) >= 25 and head[20] == 0x2F:
            bits = struct.unpack("<I", head[21:25])[0]
            return ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
        if fourcc == b"VP8X" and len(head) >= 30:
            return (int.from_bytes(head[24:27], "little") + 1, int.from_bytes(head[27:30], "little") + 1)
    return None


def parse_data_url_header(head):
    """data-URL 文本容器的头部：`(mime 或 None, 正文起始的字节偏移)`；不是 `data:…;base64,` 形状返回 `None`
    （镜像宿主 `readDataUrlPayloadBytes` 的判定，头部按 latin-1 读）。"""
    text = head.decode("latin-1")
    comma = text.find(",")
    if comma < 0:
        return None
    header = text[:comma].lower()
    if not header.startswith("data:") or not header.endswith(";base64"):
        return None
    mime = header[len("data:"):-len(";base64")].split(";", 1)[0].strip()
    return (mime or None, comma + 1)


_B64_ALPHABET = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")


def _strict_b64decode(payload):
    """宿主 `isStrictBase64Payload` 同款：长度是 4 的倍数、填充只在末尾且至多两个；不合法返回 `None`。"""
    size = len(payload)
    if size == 0:
        return b""
    if size % 4:
        return None
    padding = 2 if payload.endswith(b"==") else 1 if payload.endswith(b"=") else 0
    for ch in payload[:size - padding]:
        if ch not in _B64_ALPHABET:
            return None
    for ch in payload[size - padding:]:
        if ch != 0x3D:
            return None
    return base64.b64decode(payload, validate=True)


# ---------------------------------------------------------------- artifact 解析与有界读取（唯一碰文件系统的纯函数）

def resolve_artifact_entry(root, session_id, artifact_id):
    """数据分册 §7.2 第 1～5 步：目录枚举 + 恰好一个命中 + 必须是普通文件。
    返回 `{"state": available / missing / unsupported, "reason": …, "path": …}`。两个 id 在这里再校验一次。"""
    result = {"state": "missing", "reason": "artifact_missing", "path": None}
    if not isinstance(session_id, str) or not isinstance(artifact_id, str) \
            or not SESSION_ID_RE.match(session_id) or not ARTIFACT_ID_RE.match(artifact_id):
        return {"state": "unsupported", "reason": "invalid_uri", "path": None}
    if not isinstance(root, str) or not root:
        return {"state": "unsupported", "reason": "no_artifact_root", "path": None}
    directory = os.path.join(root, sanitize_path_segment(session_id))
    try:
        with os.scandir(directory) as entries:
            hits = [entry for entry in entries if artifact_id in entry.name]
    except (FileNotFoundError, NotADirectoryError):
        return dict(result)
    except OSError:
        return {"state": "unsupported", "reason": "io_error", "path": None}
    if not hits:
        return dict(result)
    if len(hits) > 1:
        return {"state": "unsupported", "reason": "ambiguous_entry", "path": None}
    entry = hits[0]
    try:
        regular = not entry.is_symlink() and entry.is_file(follow_symlinks=False)
    except OSError:
        return {"state": "unsupported", "reason": "io_error", "path": None}
    if not regular:
        return {"state": "unsupported", "reason": "not_regular_file", "path": None}
    return {"state": "available", "reason": None, "path": entry.path}


def _assert_within_root(path, root):
    real = os.path.realpath(path)
    base = os.path.realpath(root)
    if real != base and not real.startswith(base + os.sep):
        raise AssetsQueryError("denied", "outside_root")


def open_regular_file(path, root=None, expect=None):
    """数据分册 §7.2 第 7 步：打开前后的双重核对。返回 `(fd, fstat 结果)`，调用方负责 `os.close(fd)`。

    `O_NOFOLLOW`（有的平台）拒掉最后一个组件是符号链接的情形；打开前后各 `stat` 一次并比较 inode，
    中途被换成别的文件即拒绝；`root` 给出时核对解析后的真实路径仍在根内（防会话目录本身是符号链接）。"""
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        before = os.lstat(path)
    except OSError:
        raise AssetsQueryError("unavailable", "io_error")
    if stat.S_ISLNK(before.st_mode) or not stat.S_ISREG(before.st_mode):
        raise AssetsQueryError("unsupported", "not_regular_file")
    if expect is not None and (before.st_ino, before.st_dev) != (expect.st_ino, expect.st_dev):
        raise AssetsQueryError("unavailable", "changed")
    if root is not None:
        _assert_within_root(path, root)
    try:
        fd = os.open(path, flags)
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.EMLINK):
            raise AssetsQueryError("unsupported", "not_regular_file")
        raise AssetsQueryError("unavailable", "io_error")
    try:
        after = os.fstat(fd)
        if not stat.S_ISREG(after.st_mode):
            raise AssetsQueryError("unsupported", "not_regular_file")
        if (after.st_ino, after.st_dev) != (before.st_ino, before.st_dev):
            raise AssetsQueryError("unavailable", "changed")
        if root is not None:
            _assert_within_root(path, root)
    except BaseException:
        os.close(fd)
        raise
    return fd, after


def _container_fail(state, reason):
    return {"state": state, "reason": reason, "mime": None, "data": b"", "sizeBytes": 0}


def decode_container(path, max_bytes, root=None, truncate=False):
    """数据分册 §7.2 第 7～8 步：artifact 是 data-URL 文本容器。先按容器文件大小判预算（超限不读），
    安全打开后有界读出，解析头部、严格 base64 解码。返回
    `{"state": ok / too_large / unsupported / unavailable / denied, "reason": …, "mime": …, "data": bytes, "sizeBytes": n}`。
    `truncate=True`（文本 / 元信息模式）时超预算的容器只读头部窗口与正文前缀：`data` 是前缀、`sizeBytes` 是按
    容器长度换算的完整解码字节数、另带 `truncated: True`；正文末尾的填充字节另读两个字节来数。"""
    groups = 4 * ((max_bytes + 2) // 3)
    limit = DATA_URL_HEADER_MAX + groups + 4
    try:
        info = os.lstat(path)
    except OSError:
        return _container_fail("unavailable", "io_error")
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        return _container_fail("unsupported", "not_regular_file")
    if info.st_size > limit and not truncate:
        return _container_fail("too_large", "too_large")
    try:
        fd, opened = open_regular_file(path, root=root, expect=info)
    except AssetsQueryError as exc:
        return _container_fail(exc.code, exc.reason)
    try:
        if opened.st_size > limit and not truncate:
            return _container_fail("too_large", "too_large")
        if opened.st_size > limit:
            return _decode_prefix(fd, opened.st_size, groups)
        chunks, remaining = [], opened.st_size
        while remaining > 0:
            chunk = os.read(fd, min(remaining, 1 << 20))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
    except OSError:
        return _container_fail("unavailable", "io_error")
    finally:
        os.close(fd)
    raw = b"".join(chunks)
    header = parse_data_url_header(raw[:DATA_URL_HEADER_MAX])
    if header is None:
        return _container_fail("unsupported", "invalid_data_url")
    mime, offset = header
    data = _strict_b64decode(raw[offset:])
    if data is None:
        return _container_fail("unsupported", "invalid_data_url")
    if len(data) > max_bytes:
        if truncate:                      # 容器本身不大、解码后超预算：同样只给前缀
            return {"state": "ok", "reason": None, "mime": normalize_mime(mime), "data": data[:max_bytes],
                    "sizeBytes": len(data), "truncated": True}
        return _container_fail("too_large", "too_large")
    return {"state": "ok", "reason": None, "mime": normalize_mime(mime), "data": data, "sizeBytes": len(data)}


def _read_exact(fd, size):
    """从当前位置读满 `size` 字节（提前遇到文件尾返回已读部分）。"""
    chunks, remaining = [], size
    while remaining > 0:
        chunk = os.read(fd, remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def _decode_prefix(fd, file_size, groups):
    """超预算容器的有界读取（`fd` 已安全打开）：头部窗口 + 正文前 `groups` 个字节，末尾 4 个字节用来数填充并
    核对填充位置。只校验前缀与末尾的 base64；完整字节数按容器长度换算。"""
    try:
        header = parse_data_url_header(_read_exact(fd, DATA_URL_HEADER_MAX))
        if header is None:
            return _container_fail("unsupported", "invalid_data_url")
        mime, offset = header
        payload_length = file_size - offset
        if payload_length <= 0 or payload_length % 4:
            return _container_fail("unsupported", "invalid_data_url")
        os.lseek(fd, offset, os.SEEK_SET)
        data = _strict_b64decode(_read_exact(fd, min(groups, payload_length)))
        # 末尾 4 个字节一并看：填充只能出现在最末尾（`xx==`、`xxx=`）；`=A==` 这类位置不对的填充整段解码会拒，
        # 有界读取同样拒（两条路的结论要一致）
        os.lseek(fd, max(offset, file_size - 4), os.SEEK_SET)
        tail = _read_exact(fd, 4)
        if b"=" in tail.rstrip(b"="):
            return _container_fail("unsupported", "invalid_data_url")
    except OSError:
        return _container_fail("unavailable", "io_error")
    if data is None:
        return _container_fail("unsupported", "invalid_data_url")
    total = _decoded_length(payload_length, tail)
    if total < len(data):
        return _container_fail("unsupported", "invalid_data_url")
    return {"state": "ok", "reason": None, "mime": normalize_mime(mime), "data": data, "sizeBytes": total,
            "truncated": True}


# ---------------------------------------------------------------- 归类（纯函数，数据分册 §5.4）

_PLACEHOLDER_MISSING = ("attachment_read_failed",)


def _nonneg_int(value):
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 1 << 53 else None


def _positive_int(value):
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 < value <= 1 << 24 else None


def _image_meta(raw):
    """宿主 `metadata.image` 的尺寸位：正整数才采信（带 `source` 的 artifact 图片没有宽高，不得据此取尺寸）。"""
    if not isinstance(raw, dict):
        return None
    out = {}
    width, height = _positive_int(raw.get("width")), _positive_int(raw.get("height"))
    if width and height:
        out["width"], out["height"] = width, height
    original_width, original_height = _positive_int(raw.get("originalWidth")), _positive_int(raw.get("originalHeight"))
    if original_width and original_height:
        out["originalWidth"], out["originalHeight"] = original_width, original_height
    if isinstance(raw.get("resized"), bool):
        out["resized"] = raw["resized"]
    return out or None


def _clean_text(value, limit):
    """页面可见的短文本（会话标题等）：去掉控制 / 格式字符，折叠空白，截断。"""
    if not isinstance(value, str):
        return ""
    cleaned = []
    for ch in value:
        category = unicodedata.category(ch)
        cleaned.append("" if category in ("Cf", "Cs") else " " if category == "Cc" else ch)
    return re.sub(r"\s+", " ", "".join(cleaned)).strip()[:limit].strip()


def _decode_inline_data(url, budget):
    """inline data URL → `(bytes 或 None, availability, reason)`。先按长度换算解码后字节数，超过 `budget` 就不解码。"""
    if not isinstance(url, str):
        return None, "unsupported", "invalid_data_url"
    header = parse_data_url_header(url[:DATA_URL_HEADER_MAX].encode("latin-1", "replace"))
    if header is None:
        return None, "unsupported", "invalid_data_url"
    payload = url[header[1]:]
    if len(payload) % 4:
        return None, "unsupported", "invalid_data_url"
    padding = 2 if payload.endswith("==") else 1 if payload.endswith("=") else 0
    if len(payload) // 4 * 3 - padding > budget:
        return None, "unsupported", "too_large"
    data = _strict_b64decode(payload.encode("ascii", "replace"))
    if data is None:
        return None, "unsupported", "invalid_data_url"
    return data, "available", None          # 正文为空是 0 字节附件：存储层有效，不是坏数据


def _inline_data_facts(url):
    """inline data URL 附件在扫描期的事实：返回 `(实体键或 None, 解码字节数或 None, availability, reason)`。
    实体键为 `None` 表示内容超过合并上限、按 part 区分（不强行合并）。"""
    data, availability, reason = _decode_inline_data(url, IMAGE_MAX_BYTES)
    if data is None:
        return None, None, availability, reason
    if len(data) <= INLINE_HASH_MAX_BYTES:
        return "sha256:" + hashlib.sha256(data).hexdigest(), len(data), availability, reason
    return None, len(data), availability, reason


def _reference_key(policy, raw, session_id):
    """文件引用的实体键：绝对路径取规范化路径的哈希；相对路径拿不到宿主当时的 cwd，只在同一会话内合并。"""
    if policy["state"] == "ok":
        material = policy["path"]
    elif policy["reason"] == "relative_path":
        material = "rel|%s|%s" % (session_id, raw)
    else:
        material = "raw|%s" % raw
    return "refpath:" + hashlib.sha256(material.encode("utf-8", "surrogatepass")).hexdigest()


def _decoded_length(payload_length, tail):
    """base64 正文换算解码后字节数：`tail` 是正文末尾（至多两个字节），用来数填充。"""
    padding = 2 if tail.endswith(b"==") else 1 if tail.endswith(b"=") else 0
    return payload_length // 4 * 3 - padding


def _decode_inline_prefix(url, budget):
    """文本 / 元信息模式的有界解码：解码后超过 `budget` 的只解整组对齐的前缀。返回
    `(前缀字节或 None, 完整解码字节数或 None, reason)`；完整字节数按正文长度换算，不靠解完整正文。"""
    if not isinstance(url, str):
        return None, None, "invalid_data_url"
    header = parse_data_url_header(url[:DATA_URL_HEADER_MAX].encode("latin-1", "replace"))
    if header is None:
        return None, None, "invalid_data_url"
    payload = url[header[1]:]
    if len(payload) % 4:
        return None, None, "invalid_data_url"
    if "=" in payload[-4:].rstrip("="):                 # 填充只能在最末尾（同容器的前缀解码）
        return None, None, "invalid_data_url"
    total = _decoded_length(len(payload), payload[-2:].encode("ascii", "replace"))
    data = _strict_b64decode(payload[:4 * ((budget + 2) // 3)].encode("ascii", "replace"))
    if data is None:
        return None, None, "invalid_data_url"
    return data, total, None


def _inline_data_header_mime(url):
    header = parse_data_url_header(url[:DATA_URL_HEADER_MAX].encode("latin-1", "replace"))
    return normalize_mime(header[0]) if header else None


def _part_key(part_id):
    return "part:" + str(part_id)


def classify_file_part(part, part_id, origin_session_id, fork_origin_session_id=None, is_authorized=None,
                       home=None, env=None):
    """一个 file part 的归类（纯函数）。返回的 dict 带 `excluded` 时不进任何集合；否则带集合、来源、实体键与可用性
    （artifact 的存储层可用性留给调用方按目录填充，这里只给出会话绑定的结论）。`part_id` 是 part 行的 id 列
    （行的 JSON 里不一定带 id）。"""
    url = part.get("url")
    filename = part.get("filename")
    source = part.get("source")
    source = source if isinstance(source, dict) else None
    source_type = source.get("type") if source else None
    metadata = part.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    preview = metadata.get("preview")
    preview = preview if isinstance(preview, dict) else {}
    declared = normalize_mime(part.get("mime"))
    storage = metadata.get("storageKind")
    if storage not in ("artifact", "inline", "local_ref"):
        if isinstance(url, str) and url[:len(_ARTIFACT_SCHEME)].lower() == _ARTIFACT_SCHEME:
            storage = "artifact"
        elif isinstance(url, str) and url[:5].lower() == "data:":
            storage = "inline"
        else:
            storage = "unknown"
    raw_name = None
    for candidate in (filename, url):
        if isinstance(candidate, str) and candidate \
                and not candidate[:16].lower().startswith((_ARTIFACT_SCHEME, "data:")):
            raw_name = candidate
            break
    out = {"excluded": None, "collection": "default", "storage": storage.replace("_", "-"), "source": "unknown",
           "evidence": "captured", "integrity": "snapshot", "entity_key": None, "declared_mime": declared,
           "raw_name": raw_name, "size": _nonneg_int(metadata.get("sizeBytes")), "image": _image_meta(metadata.get("image")),
           "artifact": None, "inline_kind": None, "path": None, "availability": "available", "reason": None}
    error_code = metadata.get("errorCode")
    if isinstance(error_code, str) and error_code:
        # 宿主占位：附件没读成。保留元数据与原因，放进「引用」集合。
        failed = error_code in _PLACEHOLDER_MISSING
        out.update(collection="references", source="unknown", evidence="reference", integrity="unknown",
                   storage="local-ref" if storage == "local_ref" else "unknown",
                   availability="missing" if failed else "unsupported", reason="read_failed" if failed else "placeholder")
        path = None
        if source and isinstance(source.get("path"), str):
            path = source["path"]
        elif storage == "local_ref" and isinstance(url, str):
            path = url
        if path:
            policy = classify_reference_path(path, home, env)
            if policy["state"] == "denied":
                out.update(availability="denied", reason=policy["reason"])
            out["path"] = path
            out["entity_key"] = _reference_key(policy, path, origin_session_id)
        else:
            out["entity_key"] = _part_key(part_id)
        return out
    if source_type == "resource":
        out["excluded"] = "resourceSource"
        return out
    if storage == "unknown":
        out["excluded"] = "unsupportedStorage"
        return out
    has_file_source = bool(source) and source_type in ("file", "symbol")
    if storage == "artifact":
        parsed = parse_artifact_uri(url) or parse_artifact_uri(metadata.get("artifactUri"))
        if parsed is None:
            out.update(availability="unsupported", reason="invalid_uri", entity_key=_part_key(part_id))
            return out
        uri_session, artifact_id = parsed
        out["artifact"] = (uri_session, artifact_id)
        if filename and source:
            out["source"] = "upload"
        elif not filename and not source:
            out["source"] = "paste"
        recorded = _SHA256_RE.match(metadata["sha256"]) if isinstance(metadata.get("sha256"), str) else None
        out["entity_key"] = "sha256:" + recorded.group(1) if recorded else "artifact:%s/%s" % parsed
        if uri_session != origin_session_id and uri_session != fork_origin_session_id:
            out.update(availability="missing", reason="session_mismatch")
        elif is_authorized is not None and not is_authorized(uri_session):
            out.update(availability="missing", reason="session_mismatch")
        return out
    if storage == "inline":
        if isinstance(url, str) and url[:5].lower() == "data:":
            key, size, availability, reason = _inline_data_facts(url)
            if key is None:
                key = _part_key(part_id)       # 超限或不合法：不合并，按 part 区分（不能让实体键停在 None）
            out.update(source="upload", inline_kind="data", entity_key=key, availability=availability, reason=reason)
            if out["size"] is None:
                out["size"] = size
            header_mime = _inline_data_header_mime(url)
            if out["declared_mime"] is None or (out["declared_mime"] == "image/*" and header_mime):
                out["declared_mime"] = header_mime
            return out
        text = preview.get("text")
        if has_file_source or preview.get("truncated") is True:
            path = source["path"] if source and isinstance(source.get("path"), str) else url
            return _reference_outcome(out, path, part_id, origin_session_id, home, env)
        # 小文本全文内嵌（无 source、未截断）：内嵌附件。url 是它自己的路径（@提及的小文本文件）——
        # 记下来供定位符的加性字段 file 判定「磁盘上现在的那个文件」（动作分册 §3.1）；实体键仍按内容哈希
        out.update(source="upload", inline_kind="text")
        if isinstance(url, str) and url:
            out["path"] = url
        if not isinstance(text, str) or not text:
            out.update(availability="missing", reason="no_content")
        else:
            encoded = text.encode("utf-8", "surrogatepass")
            if out["size"] is None:
                out["size"] = len(encoded)
            if len(encoded) <= INLINE_HASH_MAX_BYTES:
                out["entity_key"] = "sha256:" + hashlib.sha256(encoded).hexdigest()
        if out["entity_key"] is None:
            out["entity_key"] = _part_key(part_id)
        return out
    if storage == "local_ref":
        path = source["path"] if source and isinstance(source.get("path"), str) else url
        return _reference_outcome(out, path, part_id, origin_session_id, home, env)
    out["excluded"] = "unsupportedStorage"
    return out


def _reference_outcome(out, path, part_id, session_id, home, env):
    """文件引用：只做路径的字符串策略，不读盘。"""
    out.update(collection="references", source="reference", evidence="reference", integrity="mutable",
               availability="unknown", reason=None)
    if not isinstance(path, str) or not path:
        out.update(availability="unsupported", reason="unresolvable_path", entity_key=_part_key(part_id))
        return out
    out["path"] = path
    policy = classify_reference_path(path, home, env)
    if policy["state"] == "denied":
        out.update(availability="denied", reason=policy["reason"])
    elif policy["state"] == "unsupported":
        out.update(availability="unsupported", reason=policy["reason"] or "unresolvable_path")
    out["entity_key"] = _reference_key(policy, path, session_id)
    return out


# ---------------------------------------------------------------- 范围与索引（数据分册 §4、§5）

_AVAIL_RANK = {"available": 0, "unknown": 1, "changed": 2, "unsupported": 3, "missing": 4, "denied": 5}
# 界面分册 §5：availability 筛选在六个投影取值之外另有 `unavailable`（实体的可用性不是 available 的归并）
_AVAILABILITY_FILTERS = tuple(_AVAIL_RANK) + ("unavailable",)
# 「不可用」= 已知不可用：缺失 / 无权限 / 已变动 / 不支持。`unknown` 是文件引用核对前的常态（§5.7、§8：核对后没变也回到
# unknown），算进去等于把没核对过的引用都显示成不可用（2026-12-06 真机取证：勾上「显示文件引用」后，视图栏把核对前的
# 引用全计入了「N 个不可用」）
_UNAVAILABLE_SET = frozenset(("missing", "denied", "changed", "unsupported"))
_AGENT_FILTERS = ("any", "only")
_SOURCES = ("upload", "paste", "reference", "unknown")
_STORAGES = ("artifact", "inline", "local-ref", "unknown")
_SORTS = ("recent", "name", "size", "type")
_MODES = ("thumbnail", "image", "text", "metadata", "file")
# 文本与元信息模式只读前缀：元信息只需要文件头（魔数与尺寸）与按容器长度换算的完整字节数
_CONTENT_BUDGET = {"thumbnail": THUMB_MAX_BYTES, "image": IMAGE_MAX_BYTES, "text": TEXT_MAX_BYTES,
                   "metadata": 65536, "file": FILE_MAX_BYTES}
_BOUNDED_MODES = ("text", "metadata")
_SORT_CACHE_MAX = 8                 # 搜索框每敲一个字就是一个新筛选：排序缓存只留最近几份
_IMAGE_HEAD = 65536

# 本模块执行的全部 SQL：都是源码里的常量，值一律参数绑定（数据分册 §5.1）。可选列用下标选变体，不拼列名。
_PROBE_SQL = "select count(*) from sqlite_master"
_TABLES_SQL = ("select name from sqlite_master where type = 'table'"
               " and name in ('session', 'message', 'part', 'session_purge')")
_PRAGMA_SQL = {"session": "PRAGMA table_info(session)", "message": "PRAGMA table_info(message)",
               "part": "PRAGMA table_info(part)", "session_purge": "PRAGMA table_info(session_purge)"}
_REQUIRED_COLUMNS = {"session": ("id", "parent_id", "task_type", "time_deleted"),
                     "message": ("id", "session_id", "data"), "part": ("id", "message_id", "session_id", "data"),
                     "session_purge": ("session_id",)}
_SESSION_BY_ID = ("select id, parent_id, task_type, time_deleted from session where id = ?",
                  "select id, parent_id, task_type, time_deleted, workspace_id from session where id = ?")
_SESSION_CHILDREN = (
    "select id, parent_id, task_type, time_deleted from session"
    " where parent_id = ? and task_type = 'subagent_child' and time_deleted is null order by id",
    "select id, parent_id, task_type, time_deleted, workspace_id from session"
    " where parent_id = ? and task_type = 'subagent_child' and time_deleted is null order by id")
_PURGED_SQL = "select 1 from session_purge where session_id = ?"
_PARTS_SQL = (
    "select id, message_id, data from part where session_id = ? and instr(data, '\"file\"') > 0 order by rowid",
    "select id, message_id, time_created, data from part where session_id = ? and instr(data, '\"file\"') > 0"
    " order by rowid")
_MESSAGE_BY_ID = ("select id, session_id, data from message where id = ?",
                  "select id, session_id, time_created, data from message where id = ?")
_PART_BY_ID = "select id, message_id, session_id, data from part where id = ?"


def _database_reason(exc):
    text = str(exc).lower()
    return "database_locked" if "locked" in text or "busy" in text else "database_error"


def _load_schema(con):
    """schema 能力校验（数据分册 §5.1）：缺表、缺必需列一律 `schema_unsupported`，不猜列。"""
    tables = {row[0] for row in con.execute(_TABLES_SQL)}
    columns = {}
    for table in _PRAGMA_SQL:
        if table in tables:
            columns[table] = [row[1] for row in con.execute(_PRAGMA_SQL[table])]
    for table, required in _REQUIRED_COLUMNS.items():
        if table not in columns:
            if table != "session_purge":
                raise AssetsQueryError("schema_unsupported", "missing_table")
            continue
        if any(name not in columns[table] for name in required):
            raise AssetsQueryError("schema_unsupported", "missing_column")
    return {"workspace_id": "workspace_id" in columns.get("session", ()),
            "part_time": "time_created" in columns.get("part", ()),
            "message_time": "time_created" in columns.get("message", ()),
            "purge": "session_purge" in columns}


def _opaque_id(key, kind, generation, value):
    digest = hmac.new(key, ("%s|%d|%s" % (kind, generation, value)).encode("utf-8", "surrogatepass"),
                      hashlib.sha256).hexdigest()[:32]
    return kind[0] + digest


class _Ref(object):
    __slots__ = ("ref_id", "entity", "session_id", "origin_session_id", "archived", "agent_role", "inherited",
                 "message_id", "part_id", "time", "source", "storage", "evidence", "integrity", "availability",
                 "reason", "declared_mime", "size", "image", "raw_name", "artifact", "inline_kind", "path")


class _Entity(object):
    __slots__ = ("key", "asset_id", "collection", "refs", "availability", "reason", "first_seen", "last_seen", "view")

    def __init__(self, key, asset_id, collection):
        self.key = key
        self.asset_id = asset_id
        self.collection = collection
        self.refs = []
        self.availability = "denied"
        self.reason = None
        self.first_seen = None
        self.last_seen = None
        self.view = None

    def refresh_availability(self):
        """实体可用性取引用里最好的一个（「没权限」不显示成「无资源」）。"""
        best = min(self.refs, key=lambda ref: (_AVAIL_RANK[ref.availability], -ref.time, ref.part_id))
        self.availability, self.reason = best.availability, best.reason
        self.view = None


class ScopeIndex(object):
    """一个已登记范围与它的内存索引。只读访问本地 CLI 库与 artifact 目录，不写任何文件。"""

    _clock = staticmethod(time.monotonic)       # 成员墙钟预算读的时钟（测试可换）

    def __init__(self, generation, scope, members, db_path, artifact_root, key, home=None, env=None):
        self.generation = generation
        self.scope = scope
        self.scope_key = _canonical(scope)
        self.members = members
        self._db_path = db_path
        self.artifact_root = artifact_root
        self._key = key
        self._home = home
        self._env = os.environ if env is None else env
        self.queue = list(range(len(members)))
        self.complete = not self.queue
        self.degraded = False
        self.failed = None
        self.revision = 1
        self.entities = {}
        self.by_asset_id = {}
        self.by_ref_id = {}
        self.member_states = {}
        self.member_counts = [[0, 0] for _ in members]
        self._member_pos = {member["sessionId"]: index for index, member in enumerate(members)}
        self.members_fingerprint = hashlib.sha256(
            _canonical([member["sessionId"] for member in members]).encode("ascii")).hexdigest()[:16]
        self.authorized = set()
        self.diagnostics = {
            "excludedSessions": {"missing": 0, "deleted": 0, "purging": 0, "remote": 0},
            "unreadableParts": 0, "unreadableMessages": 0,
            "excludedParts": {"nonUserMessage": 0, "unsupportedStorage": 0, "resourceSource": 0,
                              "crossSession": 0, "orphan": 0},
            "timedOutSessions": [], "timedOutTruncated": False, "artifactRoot": None}
        self._dir_cache = {}
        self._sort_cache = {}
        self._stmt_deadline = None
        self._member_deadline = float("inf")

    # —— 连接 ——
    def _connect(self):
        path = self._db_path() if callable(self._db_path) else self._db_path
        try:
            con = zusage._open_ro_strict(Path(path), _PROBE_SQL)
        except FileNotFoundError:
            raise AssetsQueryError("unavailable", "database_not_found")
        except sqlite3.Error as exc:
            raise AssetsQueryError("unavailable", _database_reason(exc))
        except OSError:
            raise AssetsQueryError("unavailable", "io_error")
        try:
            schema = _load_schema(con)
        except BaseException:
            con.close()
            raise
        con.set_progress_handler(self._on_progress, 20000)
        return con, schema

    def _execute(self, con, sql, params=()):
        self._stmt_deadline = time.monotonic() + STATEMENT_TIMEOUT_MS / 1000.0
        return con.execute(sql, params)

    def _on_progress(self):
        return 1 if self._stmt_deadline is not None and time.monotonic() > self._stmt_deadline else 0

    # —— 分片推进 ——
    def advance(self, budget_ms=SLICE_MS):
        if self.failed is not None:
            raise AssetsQueryError(self.failed.code, self.failed.reason)
        if self.complete:
            return
        deadline = time.monotonic() + budget_ms / 1000.0
        con = None
        try:
            con, schema = self._connect()
            while self.queue:
                index = self.queue[0]
                try:
                    self._scan_member(con, schema, index)
                except (sqlite3.OperationalError, _MemberBudgetExceeded) as exc:
                    if not isinstance(exc, _MemberBudgetExceeded) and "interrupted" not in str(exc).lower():
                        raise
                    timed_out = self.diagnostics["timedOutSessions"]
                    if len(timed_out) < MAX_TIMED_OUT:
                        timed_out.append(self.members[index]["sessionId"])
                    else:
                        self.diagnostics["timedOutTruncated"] = True
                    self.degraded = True
                self.queue.pop(0)
                if time.monotonic() >= deadline:
                    break
        except AssetsQueryError as exc:
            self.failed = AssetsQueryError(exc.code, exc.reason)
            raise AssetsQueryError(exc.code, exc.reason)
        except sqlite3.Error as exc:
            self.failed = AssetsQueryError("unavailable", _database_reason(exc))
            raise AssetsQueryError(self.failed.code, self.failed.reason)
        finally:
            if con is not None:
                con.close()
        if not self.queue:
            self.complete = True
        self.revision += 1

    def progress(self):
        return {"state": "complete" if self.complete else "scanning",
                "doneSessions": len(self.members) - len(self.queue), "totalSessions": len(self.members),
                "discoveredAssets": len(self.entities)}

    @property
    def whole(self):
        """索引是否覆盖整个范围：扫描结束且没有成员超时。有成员超时的范围恒为 partial，不冒充完整。"""
        return self.complete and not self.degraded

    def status(self):
        if not self.whole:
            return "partial" if self.entities or self.degraded else "loading"
        return "ready" if self.entities else "empty"

    # —— 成员与子代理 ——
    def _member_state(self, con, schema, index):
        if index in self.member_states:
            return self.member_states[index]
        session_id = self.members[index]["sessionId"]
        state = {"sessionId": session_id, "state": "ok", "children": []}
        self.member_states[index] = state
        row = self._execute(con, _SESSION_BY_ID[1 if schema["workspace_id"] else 0], (session_id,)).fetchone()
        reason = None
        if row is None:
            reason = "missing"
        elif row[3] is not None:
            reason = "deleted"
        elif schema["workspace_id"] and row[4] not in (None, ""):
            reason = "remote"
        elif schema["purge"] and self._execute(con, _PURGED_SQL, (session_id,)).fetchone() is not None:
            reason = "purging"
        if reason:
            state["state"] = reason
            self.diagnostics["excludedSessions"][reason] += 1
            if reason == "remote" and self.scope["kind"] == "session":
                raise AssetsQueryError("remote_unsupported", "remote_member")
            return state
        self.authorized.add(session_id)
        children_sql = _SESSION_CHILDREN[1 if schema["workspace_id"] else 0]
        pending, seen = [(session_id, 0)], {session_id}
        while pending:
            parent, depth = pending.pop(0)
            if depth >= MAX_CHILD_DEPTH:
                continue
            for crow in self._execute(con, children_sql, (parent,)).fetchall():
                child = crow[0]
                if child in seen or child in self._member_pos:
                    continue
                seen.add(child)
                if schema["workspace_id"] and crow[4] not in (None, ""):
                    continue
                if schema["purge"] and self._execute(con, _PURGED_SQL, (child,)).fetchone() is not None:
                    continue
                self.authorized.add(child)
                state["children"].append(child)
                pending.append((child, depth + 1))
        return state

    def _is_authorized(self, con, schema, session_id):
        """artifact 会话绑定的授权集合 = 有效成员 ∪ 聚合子会话。成员还没扫到时就地解析它的有效性。"""
        if session_id in self.authorized:
            return True
        index = self._member_pos.get(session_id)
        if index is None:
            return False
        self._member_state(con, schema, index)
        return session_id in self.authorized

    def _scan_member(self, con, schema, index):
        state = self._member_state(con, schema, index)
        if state["state"] != "ok":
            return
        self._member_deadline = self._clock() + MEMBER_BUDGET_MS / 1000.0
        self._scan_session(con, schema, state["sessionId"], index, None)
        for child in state["children"]:
            self._scan_session(con, schema, child, index, "subagent")

    # —— part 行 ——
    def _scan_session(self, con, schema, session_id, index, agent_role):
        authorized = lambda session: self._is_authorized(con, schema, session)  # noqa: E731
        cursor = self._execute(con, _PARTS_SQL[1 if schema["part_time"] else 0], (session_id,))
        has_time = schema["part_time"]
        first = True
        while True:
            rows = cursor.fetchmany(64)        # 单行可达数十 MB（inline data URL）：批次只按行数计，取小一点
            if not rows:
                return
            # `instr` 预过滤只保证行里出现 "file" 子串，命中的行逐行在 Python 侧解析——这部分耗时不归
            # SQLite 的进度回调管，批次之间另查一次成员的墙钟预算
            if not first and self._clock() > self._member_deadline:
                raise _MemberBudgetExceeded()
            first = False
            found = []
            for row in rows:
                part_id, message_id = row[0], row[1]
                part_time, data = (row[2], row[3]) if has_time else (None, row[2])
                try:
                    body = json.loads(data)
                except (TypeError, ValueError, RecursionError):
                    self.diagnostics["unreadableParts"] += 1
                    continue
                if isinstance(body, dict) and body.get("type") == "file":
                    found.append((part_id, message_id, part_time, body))
            messages = {}
            for part_id, message_id, part_time, body in found:
                if message_id not in messages:
                    messages[message_id] = self._load_message(con, schema, message_id)
                self._add_part(session_id, index, agent_role, authorized, part_id, part_time, body, messages[message_id])

    def _load_message(self, con, schema, message_id):
        """返回消息 dict；`None` = 行不存在（孤儿 part），`False` = 行读不出。"""
        row = self._execute(con, _MESSAGE_BY_ID[1 if schema["message_time"] else 0], (message_id,)).fetchone()
        if row is None:
            return None
        session_id, created, data = (row[1], row[2], row[3]) if schema["message_time"] else (row[1], None, row[2])
        try:
            body = json.loads(data)
        except (TypeError, ValueError, RecursionError):
            self.diagnostics["unreadableMessages"] += 1
            return False
        return {"id": row[0], "sessionId": session_id, "time": created,
                "data": body if isinstance(body, dict) else {}}

    def _add_part(self, session_id, index, agent_role, authorized, part_id, part_time, body, message):
        excluded = self.diagnostics["excludedParts"]
        if message is None:
            excluded["orphan"] += 1
            return
        if message is False:
            return
        if message["sessionId"] != session_id:
            excluded["crossSession"] += 1
            return
        data = message["data"]
        semantics = data.get("semantics")
        metadata = data.get("metadata")
        metadata = metadata if isinstance(metadata, dict) else {}
        if data.get("role") != "user" or (isinstance(semantics, dict) and semantics.get("origin") != "real_user"):
            excluded["nonUserMessage"] += 1
            return
        fork_origin = metadata.get("forkOrigin")
        fork_session = None
        inherited = isinstance(fork_origin, dict)
        if inherited and isinstance(fork_origin.get("sessionId"), str):
            fork_session = fork_origin["sessionId"]
        info = classify_file_part(body, part_id, session_id, fork_session, authorized, self._home, self._env)
        if info["excluded"]:
            excluded[info["excluded"]] += 1
            return
        availability, reason = info["availability"], info["reason"]
        if info["artifact"] is not None and reason is None:
            availability, reason = self._artifact_availability(info["artifact"][0], info["artifact"][1])
        member = self.members[index]
        entity = self.entities.get(info["entity_key"])
        if entity is None:
            entity = _Entity(info["entity_key"], _opaque_id(self._key, "asset", self.generation, info["entity_key"]),
                             info["collection"])
            self.entities[entity.key] = entity
            self.by_asset_id[entity.asset_id] = entity
        when = part_time if isinstance(part_time, int) else (message["time"] if isinstance(message["time"], int) else 0)
        ref = _Ref()
        ref.ref_id = _opaque_id(self._key, "ref", self.generation, part_id)
        ref.entity, ref.session_id, ref.origin_session_id = entity, member["sessionId"], session_id
        ref.archived, ref.agent_role, ref.inherited = member["archived"], agent_role, inherited
        ref.message_id, ref.part_id, ref.time = message["id"], part_id, when
        ref.source, ref.storage, ref.evidence = info["source"], info["storage"], info["evidence"]
        ref.integrity = info["integrity"]
        ref.availability, ref.reason = availability, reason
        ref.declared_mime, ref.size, ref.image, ref.raw_name = info["declared_mime"], info["size"], info["image"], info["raw_name"]
        ref.artifact, ref.inline_kind, ref.path = info["artifact"], info["inline_kind"], info["path"]
        entity.refs.append(ref)
        entity.first_seen = when if entity.first_seen is None else min(entity.first_seen, when)
        entity.last_seen = when if entity.last_seen is None else max(entity.last_seen, when)
        entity.refresh_availability()
        self.by_ref_id[ref.ref_id] = ref
        self.member_counts[index][0 if entity.collection == "default" else 1] += 1

    # —— artifact 的存储层可用性（每次建索引对每个会话目录只枚举一次） ——
    def _artifact_availability(self, uri_session, artifact_id):
        root = self.artifact_root
        if self.diagnostics["artifactRoot"] is None:
            state = "unresolvable"
            if root is not None:
                try:
                    state = "ok" if os.path.isdir(root) else "missing"
                except OSError:
                    state = "missing"
            self.diagnostics["artifactRoot"] = state
        if root is None or self.diagnostics["artifactRoot"] != "ok":
            return "missing", "artifact_missing"
        if uri_session not in self._dir_cache:
            directory = os.path.join(root, sanitize_path_segment(uri_session))
            names = {}
            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        try:
                            names[entry.name] = not entry.is_symlink() and entry.is_file(follow_symlinks=False)
                        except OSError:
                            names[entry.name] = False
            except (FileNotFoundError, NotADirectoryError):
                names = {}
            except OSError:
                names = False
            self._dir_cache[uri_session] = names
        names = self._dir_cache[uri_session]
        if names is False:
            return "unsupported", "io_error"
        hits = [name for name in names if artifact_id in name]
        if not hits:
            return "missing", "artifact_missing"
        if len(hits) > 1:
            return "unsupported", "ambiguous_entry"
        if not names[hits[0]]:
            return "unsupported", "not_regular_file"
        return "available", None

    # —— 投影 ——
    def _best_ref(self, entity):
        return min(entity.refs, key=lambda ref: (_AVAIL_RANK[ref.availability], -ref.time, ref.part_id))

    def _view(self, entity):
        if entity.view is not None:
            return entity.view
        best = self._best_ref(entity)
        mime = best.declared_mime
        name = safe_display_name(best.raw_name, "image" if mime and mime.startswith("image/") else "file",
                                 best.part_id, mime)
        member = self.members[self._member_pos[best.session_id]]     # 选中引用的根成员：界面上的「主会话」
        view = {"name": name, "casefold": name.casefold(), "type": asset_type_for(mime, name), "mime": mime,
                "size": best.size, "storage": best.storage, "source": best.source,
                "integrity": best.integrity, "image": best.image,
                "contentHash": entity.key if entity.key.startswith("sha256:") else None,
                "sessionId": best.session_id, "sessionTitle": member["title"]}
        entity.view = view
        return view

    def asset_projection(self, entity):
        view = self._view(entity)
        asset = {"assetId": entity.asset_id, "type": view["type"], "name": view["name"], "storageKind": view["storage"],
                 "source": view["source"], "integrity": view["integrity"], "availability": entity.availability,
                 "sessionId": view["sessionId"], "sessionTitle": view["sessionTitle"],
                 "firstSeenAt": entity.first_seen,
                 "lastSeenAt": entity.last_seen, "referenceCount": len(entity.refs),
                 "hasContent": any(ref.availability == "available" for ref in entity.refs)}
        if view["mime"]:
            asset["mime"] = view["mime"]
        if view["size"] is not None:
            asset["sizeBytes"] = view["size"]
        if view["contentHash"]:
            asset["contentHash"] = view["contentHash"]
        if entity.reason:
            asset["availabilityReason"] = entity.reason
        image = view["image"] or {}
        if "width" in image and "height" in image:
            asset["dimensions"] = {"width": image["width"], "height": image["height"]}
        if "originalWidth" in image and "originalHeight" in image:
            asset["originalDimensions"] = {"width": image["originalWidth"], "height": image["originalHeight"]}
        if "resized" in image:
            asset["resized"] = image["resized"]
        return asset

    def reference_projection(self, ref):
        item = {"refId": ref.ref_id, "assetId": ref.entity.asset_id, "sessionId": ref.session_id,
                "sessionTitle": self.members[self._member_pos[ref.session_id]]["title"], "archived": ref.archived,
                "source": ref.source, "messageId": ref.message_id, "partId": ref.part_id, "time": ref.time,
                "evidenceKind": ref.evidence, "availability": ref.availability}
        if ref.agent_role:
            item["agentRole"] = ref.agent_role
        if ref.inherited:
            item["inherited"] = True
        if ref.reason:
            item["availabilityReason"] = ref.reason
        return item

    def _entity(self, asset_id):
        entity = self.by_asset_id.get(asset_id) if isinstance(asset_id, str) else None
        if entity is None:
            raise AssetsQueryError("stale_generation", "unknown_asset")
        return entity

    # —— 列表 ——
    def counts(self, collection="default"):
        out = {"assets": 0, "referenceRows": 0, "byType": {}, "byAvailability": {}, "bySource": {}}
        for entity in self.entities.values():
            if entity.collection != collection:
                continue
            out["assets"] += 1
            out["referenceRows"] += len(entity.refs)
            view = self._view(entity)
            out["byType"][view["type"]] = out["byType"].get(view["type"], 0) + 1
            out["byAvailability"][entity.availability] = out["byAvailability"].get(entity.availability, 0) + 1
            out["bySource"][view["source"]] = out["bySource"].get(view["source"], 0) + 1
        return out

    def _matches(self, entity, flt):
        if entity.collection != flt["collection"]:
            return False
        if flt["type"] and self._view(entity)["type"] != flt["type"]:
            return False
        for name, value in (("storage", flt["storage"]), ("source", flt["source"]),
                            ("session_id", flt["session"])):
            if value and not any(getattr(ref, name) == value for ref in entity.refs):
                return False
        if flt["archived"] == "exclude" and not any(not ref.archived for ref in entity.refs):
            return False
        if flt["archived"] == "only" and not any(ref.archived for ref in entity.refs):
            return False
        if flt["availability"]:
            if flt["availability"] == "unavailable":     # 界面分册 §5：不可用 = 已知不可用（见 _UNAVAILABLE_SET）
                if entity.availability not in _UNAVAILABLE_SET:     # 未知不算不可用：它是引用核对前的常态
                    return False
            elif entity.availability != flt["availability"]:
                return False
        if flt["timeFrom"] is not None and (entity.last_seen or 0) < flt["timeFrom"]:
            return False                                 # 最近一次被引用的时间不早于下限（恰好相等算命中）
        if flt["agent"] == "only" and not any(ref.agent_role for ref in entity.refs):
            return False                                 # 任一引用带 agentRole 即命中
        if flt["query"] and flt["query"] not in self._view(entity)["casefold"]:
            return False
        return True

    def _sort_key(self, entity, sort):
        view = self._view(entity)
        if sort == "recent":
            return (-(entity.last_seen or 0), entity.asset_id)
        if sort == "size":
            return (-(view["size"] if view["size"] is not None else -1), entity.asset_id)
        if sort == "type":
            return (view["type"], view["casefold"], entity.asset_id)
        return (view["casefold"], view["name"], entity.asset_id)

    def _ordered(self, flt_hash, flt, sort):
        cached = self._sort_cache.get((flt_hash, sort))
        if cached is not None and cached[0] == self.revision:
            return cached[1]
        pairs = sorted(((self._sort_key(entity, sort), entity) for entity in self.entities.values()
                        if self._matches(entity, flt)), key=lambda pair: pair[0])
        ordered = ([pair[0] for pair in pairs], [pair[1] for pair in pairs])
        self._sort_cache[(flt_hash, sort)] = (self.revision, ordered)
        while len(self._sort_cache) > _SORT_CACHE_MAX:
            self._sort_cache.pop(next(iter(self._sort_cache)))
        return ordered

    def list(self, flt, sort, cursor, limit):
        if flt["session"] is not None and flt["session"] not in self._member_pos:
            raise _invalid("bad_filter_value")
        flt_hash = hashlib.sha256(_canonical(flt).encode("ascii")).hexdigest()
        keys, entities = self._ordered(flt_hash, flt, sort)
        start = 0
        if cursor is not None:
            payload = _decode_cursor(self._key, cursor)
            if payload.get("v") != 1 or payload.get("g") != self.generation or payload.get("f") != flt_hash \
                    or payload.get("s") != sort:
                raise _invalid("cursor_mismatch")
            position = payload.get("k")
            if not isinstance(position, list) or not position \
                    or not all(isinstance(item, (int, str)) and not isinstance(item, bool) for item in position):
                raise _invalid("bad_cursor")
            start = bisect.bisect_right(keys, tuple(position))
        page = entities[start:start + limit]
        more = start + limit < len(entities)
        return {"items": [self.asset_projection(entity) for entity in page],
                "nextCursor": _encode_cursor(self._key, {"v": 1, "g": self.generation, "f": flt_hash, "s": sort,
                                                         "k": list(keys[start + limit - 1])}) if more else None,
                "filteredCount": len(entities), "counts": self.counts(flt["collection"]), "complete": self.whole,
                "progress": self.progress(), "revision": self.revision}

    def sessions(self, cursor, limit):
        """成员清单在一个索引内不变，但同代际刷新可能增删成员：游标除代际外还绑定成员清单的指纹，
        清单变了即 `cursor_mismatch`（页面从头重取），不让偏移量在变化的清单上静默跳项。"""
        start = 0
        if cursor is not None:
            payload = _decode_cursor(self._key, cursor)
            offset = payload.get("i")
            if payload.get("v") != 1 or payload.get("g") != self.generation \
                    or payload.get("m") != self.members_fingerprint \
                    or not isinstance(offset, int) or isinstance(offset, bool) or not 0 <= offset <= len(self.members):
                raise _invalid("cursor_mismatch")
            start = offset
        items = []
        for index in range(start, min(start + limit, len(self.members))):
            member = self.members[index]
            state = self.member_states.get(index)
            item = {"sessionId": member["sessionId"], "title": member["title"], "archived": member["archived"],
                    "assets": self.member_counts[index][0], "references": self.member_counts[index][1],
                    "scanned": state is not None}
            for name in ("status", "updatedAt"):
                if member.get(name) is not None:
                    item[name] = member[name]
            if state is not None and state["state"] != "ok":
                item["excluded"] = state["state"]
            if state is not None and state["children"]:
                item["agentChildren"] = len(state["children"])
            items.append(item)
        more = start + limit < len(self.members)
        return {"items": items, "complete": self.whole,
                "nextCursor": _encode_cursor(self._key, {"v": 1, "g": self.generation,
                                                         "m": self.members_fingerprint, "i": start + limit})
                if more else None}

    def references(self, asset_id, cursor, limit):
        entity = self._entity(asset_id)
        refs = sorted(entity.refs, key=lambda ref: (-ref.time, ref.part_id))
        keys = [(-ref.time, ref.part_id) for ref in refs]
        start = 0
        if cursor is not None:
            # 与 list 同款的 keyset：位置取「上一页最后一项的全序位置」，刷新增删引用都不跳项、不重复
            payload = _decode_cursor(self._key, cursor)
            position = payload.get("k")
            if payload.get("v") != 1 or payload.get("g") != self.generation or payload.get("a") != asset_id \
                    or not isinstance(position, list) or len(position) != 2 \
                    or not all(isinstance(item, (int, str)) and not isinstance(item, bool) for item in position):
                raise _invalid("cursor_mismatch")
            start = bisect.bisect_right(keys, tuple(position))
        more = start + limit < len(refs)
        return {"items": [self.reference_projection(ref) for ref in refs[start:start + limit]],
                "nextCursor": _encode_cursor(self._key, {"v": 1, "g": self.generation, "a": asset_id,
                                                         "k": list(keys[start + limit - 1])}) if more else None}

    def snapshot_counts(self):
        counts = self.counts("default")
        counts["references"] = sum(1 for entity in self.entities.values() if entity.collection == "references")
        return counts

    # —— 内容 ——
    def _copies(self, entity):
        return sorted(entity.refs, key=lambda ref: (_AVAIL_RANK[ref.availability], -ref.time, ref.part_id))

    def _load_part(self, con, schema, ref):
        """按 part id 重新读行（内容不留在索引里），并核对它仍属于登记时的会话。"""
        row = self._execute(con, _PART_BY_ID, (ref.part_id,)).fetchone()
        if row is None or row[2] != ref.origin_session_id:
            return None
        try:
            body = json.loads(row[3])
        except (TypeError, ValueError, RecursionError):
            return None
        return body if isinstance(body, dict) and body.get("type") == "file" else None

    def _ref_readable(self, ref):
        """读取时的授权复核：引用的来源会话、artifact 的 URI 会话都必须仍在授权集合里。扫描期得出的
        `session_mismatch` 不靠记忆——读取路径上再判一次，不去别的会话目录找。"""
        if ref.origin_session_id not in self.authorized:
            return False
        # URI 不合法的 artifact 副本没有会话目录可查（`artifact is None`）：读取路径上由调用方按它自己的原因拒绝
        return ref.storage != "artifact" or (ref.artifact is not None and ref.artifact[0] in self.authorized)

    def content(self, asset_id, mode):
        entity = self._entity(asset_id)
        budget = _CONTENT_BUDGET[mode]
        con = None
        failures = []
        try:
            for ref in self._copies(entity):
                if ref.storage == "artifact" and ref.artifact is None:
                    failures.append({"state": "unavailable", "reason": ref.reason or "invalid_uri"})
                    continue
                if not self._ref_readable(ref):
                    failures.append({"state": "artifact_missing" if ref.storage == "artifact" else "unavailable",
                                     "reason": "session_mismatch" if ref.reason == "session_mismatch"
                                     else "not_authorized"})
                    continue
                try:
                    if ref.entity.collection == "references":       # 引用类（含 inline 存储的文件引用）只给内嵌预览
                        if con is None:
                            con, schema = self._connect()
                        outcome = self._read_reference(con, schema, ref, mode)
                    elif ref.storage == "artifact":
                        outcome = self._read_artifact(ref, mode, budget)
                    elif ref.storage == "inline":
                        if con is None:
                            con, schema = self._connect()
                        outcome = self._read_inline(con, schema, ref, mode, budget)
                    else:
                        if con is None:
                            con, schema = self._connect()
                        outcome = self._read_reference(con, schema, ref, mode)
                except AssetsQueryError as exc:
                    outcome = {"state": exc.code, "reason": exc.reason}
                if outcome["state"] == "ok":
                    return dict(outcome, mode=mode)
                failures.append(outcome)
        finally:
            if con is not None:
                con.close()
        outcome = failures[0] if failures else {"state": "unavailable", "reason": "no_copy"}
        return dict(outcome, mode=mode)

    def _read_artifact(self, ref, mode, budget):
        entry = resolve_artifact_entry(self.artifact_root, ref.artifact[0], ref.artifact[1])
        if entry["state"] != "available":
            return {"state": "artifact_missing" if entry["state"] == "missing" else "unavailable",
                    "reason": entry["reason"]}
        container = decode_container(entry["path"], budget, root=self.artifact_root, truncate=mode in _BOUNDED_MODES)
        if container["state"] != "ok":
            # 解析器的 unsupported（条目异常、容器不是合法 data URL）在内容层归入 unavailable：失败态只用错误码
            return {"state": "unavailable" if container["state"] == "unsupported" else container["state"],
                    "reason": container["reason"]}
        if mode == "file":
            return _file_outcome(container["data"], ref.declared_mime or container["mime"])
        total = container["sizeBytes"] if container.get("truncated") else None
        return _content_outcome(container["data"], ref.declared_mime or container["mime"], mode, total)

    def _read_inline(self, con, schema, ref, mode, budget):
        body = self._load_part(con, schema, ref)
        if body is None:
            return {"state": "unavailable", "reason": "part_unavailable"}
        if ref.inline_kind == "text":
            if mode == "text":
                return _embedded_text_outcome(_part_preview(body))
            if mode == "metadata":
                return _declared_outcome(ref, _part_preview(body).get("text"))
            if mode == "file":
                text = _part_preview(body).get("text")      # 内嵌全文按 UTF-8 整段编码（动作分册 §3.2）
                if not isinstance(text, str) or not text:
                    return {"state": "unavailable", "reason": "no_content"}
                encoded = text.encode("utf-8", "surrogatepass")
                if len(encoded) > budget:
                    return {"state": "too_large", "reason": "too_large"}
                return _file_outcome(encoded, ref.declared_mime or "text/plain")
            return {"state": "unsupported_mime", "reason": "not_image"}
        if mode in _BOUNDED_MODES:
            data, total, reason = _decode_inline_prefix(body.get("url"), budget)
            if data is None:
                return {"state": "unavailable", "reason": reason}
            return _content_outcome(data, ref.declared_mime or _inline_data_header_mime(body.get("url")), mode, total)
        data, availability, reason = _decode_inline_data(body.get("url"), budget)
        if data is None:
            return {"state": "too_large" if reason == "too_large" else "unavailable", "reason": reason}
        if mode == "file":
            return _file_outcome(data, ref.declared_mime or _inline_data_header_mime(body.get("url")))
        return _content_outcome(data, ref.declared_mime or _inline_data_header_mime(body.get("url")), mode)

    def _read_reference(self, con, schema, ref, mode):
        """引用类：只返回宿主内嵌在 part 里的预览文本，不读引用文件的当前内容。"""
        if ref.availability == "denied":
            return {"state": "denied", "reason": ref.reason}
        if ref.reason in ("placeholder", "read_failed"):
            return {"state": "unavailable", "reason": ref.reason}
        if mode == "metadata":
            return _declared_outcome(ref)
        if mode != "text":
            return {"state": "unavailable", "reason": "reference_only"}
        body = self._load_part(con, schema, ref)
        if body is None:
            return {"state": "unavailable", "reason": "part_unavailable"}
        return _embedded_text_outcome(_part_preview(body))

    def _set_ref_state(self, ref, availability, reason):
        ref.availability, ref.reason = availability, reason
        ref.entity.refresh_availability()
        self._sort_cache = {}
        self.revision += 1

    def check_reference(self, ref_id):
        ref = self.by_ref_id.get(ref_id) if isinstance(ref_id, str) else None
        if ref is None:
            raise AssetsQueryError("stale_generation", "unknown_reference")
        if ref.evidence != "reference" or ref.path is None:
            raise _invalid("not_a_reference")
        if not self._ref_readable(ref):
            raise AssetsQueryError("unavailable", "not_authorized")
        policy = classify_reference_path(ref.path, self._home, self._env)
        if policy["state"] == "denied":
            raise AssetsQueryError("denied", policy["reason"])
        if policy["state"] != "ok":
            raise AssetsQueryError("unavailable", policy["reason"] or "unresolvable_path")
        try:
            info = os.stat(policy["path"], follow_symlinks=False)
        except FileNotFoundError:
            self._set_ref_state(ref, "missing", "local_missing")
            return {"exists": False, "changed": False}
        except OSError:
            raise AssetsQueryError("unavailable", "io_error")
        if not stat.S_ISREG(info.st_mode):
            self._set_ref_state(ref, "unsupported", "not_regular_file")
            return {"exists": True, "changed": False}
        changed = ref.size is not None and ref.size != info.st_size
        self._set_ref_state(ref, "changed" if changed else "unknown", "changed" if changed else None)
        return {"exists": True, "sizeBytes": info.st_size, "changed": changed}

    def _entity_file(self, entity):
        """加性字段 `file`（动作分册 §3.1）：沿「可用性最好、最新」的副本顺序取第一个文件引用副本——
        路径通过 §7.3 的路径策略、且此刻 `lstat` 是常规文件才给出；不满足就缺席（None），附件类不冒充有原文件。
        读取时授权复核同样生效：不在授权集合里的副本不去看盘。只 stat，不读取引用文件的内容。"""
        for ref in self._copies(entity):
            if ref.path is None or not self._ref_readable(ref):
                continue
            policy = classify_reference_path(ref.path, self._home, self._env)
            if policy["state"] != "ok":
                continue
            info, _failure = _reference_file_info(policy["path"], ref.size)
            if info is not None:
                return info
        return None

    def locator(self, asset_id):
        """只给扩展进程写动作票据用（数据分册 §6、动作分册 §3.1）：调用时重新解析并做安全打开检查。
        加性字段：`collection` 是实体所在集合（default / references）；`file` 是实体对应的真实本地文件，
        给「打开 / 定位 / 复制路径」优先用——提示词里的文件引用即使内嵌了全文，要打开的也是磁盘上现在的
        那个文件，不是当时的快照。纯引用实体（没有任何带内容的副本）改为读盘判定：此刻不存在回
        `local_missing`；是符号链接、目录或其它非常规文件回 `unsupported/not_regular_file`（worker 内部
        异常码，由扩展进程映射成 unavailable）；被路径策略拒绝仍回 `denied`；`kind: "reference"` 的
        `path` 与 `file.path` 是同一个值。"""
        entity = self._entity(asset_id)
        view = self._view(entity)
        failure = None
        kinds = set()
        file_info = self._entity_file(entity)
        for ref in self._copies(entity):
            if ref.storage == "artifact" and ref.artifact is None:
                failure = failure or AssetsQueryError("unavailable", ref.reason or "invalid_uri")
                continue
            if not self._ref_readable(ref):
                failure = failure or AssetsQueryError(
                    "artifact_missing" if ref.reason == "session_mismatch" else "unavailable",
                    "session_mismatch" if ref.reason == "session_mismatch" else "not_authorized")
                continue
            kinds.add(ref.storage)
            if ref.storage == "artifact":
                entry = resolve_artifact_entry(self.artifact_root, ref.artifact[0], ref.artifact[1])
                if entry["state"] != "available":
                    failure = failure or _entry_failure(entry)
                    continue
                try:
                    fd, info = open_regular_file(entry["path"], root=self.artifact_root)
                except AssetsQueryError as exc:
                    failure = failure or _entry_failure({"state": entry["state"], "reason": exc.reason}, exc.code)
                    continue
                os.close(fd)
                return _locator_outcome("artifact", view, entity, path=entry["path"], size=info.st_size,
                                        file_info=file_info)
            if ref.storage == "inline" and ref.availability == "available":
                return _locator_outcome("inline", view, entity, part_id=ref.part_id, file_info=file_info)
            if ref.entity.collection == "references" and ref.path is not None:
                policy = classify_reference_path(ref.path, self._home, self._env)
                if policy["state"] == "ok":
                    info, disk_failure = _reference_file_info(policy["path"], ref.size)
                    if info is not None:
                        return _locator_outcome("reference", view, entity, path=policy["path"], file_info=info)
                    failure = failure or disk_failure
                    continue
                failure = failure or AssetsQueryError(
                    "denied" if policy["state"] == "denied" else "unsupported", policy["reason"])
        if failure is not None:
            raise failure
        if "artifact" in kinds:
            raise AssetsQueryError("artifact_missing", "artifact_missing")
        if kinds & {"local-ref", "unknown"}:
            raise AssetsQueryError("local_missing", "local_missing")
        raise AssetsQueryError("unavailable", "no_copy")


def _declared_outcome(ref, text=None):
    """不返回字节的元信息：mime 与字节数取 part 里的声明值（内嵌全文没有声明字节数时按全文的 UTF-8 长度）。"""
    outcome = {"state": "ok", "mime": ref.declared_mime or "text/plain"}
    size = ref.size
    if size is None and isinstance(text, str):
        size = len(text.encode("utf-8", "surrogatepass"))
    if size is not None:
        outcome["sizeBytes"] = size
    return outcome


def _entry_failure(entry, code=None):
    """解析器的状态（available / missing / unsupported / …）换成协议错误码：只有 missing 是 artifact_missing，
    其余（多命中、非常规文件、根不可用、IO）都是 unavailable，原因照带。"""
    if entry["state"] == "missing" and code in (None, "unavailable", "denied"):
        return AssetsQueryError("artifact_missing", entry["reason"])
    return AssetsQueryError("artifact_missing" if code == "artifact_missing" else "unavailable", entry["reason"])


def _reference_file_info(path, recorded_size):
    """定位符加性字段 `file` 的此刻磁盘判定（动作分册 §3.1）：`lstat`（最后一个组件不是符号链接）是常规文件
    才给 `{path, sizeBytes, changed}`；`changed` 为「副本记录的大小与此刻的大小都已知且不等」。
    路径此刻不存在回 `(None, local_missing)`；是符号链接、目录或其它非常规文件回
    `(None, unsupported/not_regular_file)`——`unsupported` 是 worker 内部异常码，由扩展进程映射成 unavailable；
    其它 OS 错误回 `(None, unavailable/io_error)`。只 stat，不读取引用文件的内容。"""
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return None, AssetsQueryError("local_missing", "local_missing")
    except OSError:
        return None, AssetsQueryError("unavailable", "io_error")
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        return None, AssetsQueryError("unsupported", "not_regular_file")
    changed = recorded_size is not None and recorded_size != info.st_size
    return {"path": path, "sizeBytes": info.st_size, "changed": changed}, None


def _locator_outcome(kind, view, entity, path=None, size=None, part_id=None, file_info=None):
    """locator 的成功应答（动作分册 §3.1）：既有字段原样，另带加性的 `collection`（实体所在集合）与
    `file`（实体对应的真实本地文件；没有文件引用副本、路径被拒或此刻不是常规文件时缺席）。"""
    out = {"kind": kind, "suggestedName": view["name"], "mime": view["mime"], "collection": entity.collection}
    if path is not None:
        out["path"] = path
    if size is not None:
        out["sizeBytes"] = size
    if part_id is not None:
        out["partId"] = part_id
    if file_info is not None:
        out["file"] = file_info
    return out


def _file_outcome(data, mime):
    """`content` 的 file 模式（动作分册 §3.2）成功应答：原始字节整段给出、base64 编码。不做声明类型与魔数的
    核对——另存为保存的就是当时的附件，类型不符由用户自己判断；应答里没有文件系统路径。"""
    return {"state": "ok", "mime": mime or "application/octet-stream", "sizeBytes": len(data),
            "data": base64.b64encode(data).decode("ascii")}


def _part_preview(body):
    metadata = body.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    preview = metadata.get("preview")
    return preview if isinstance(preview, dict) else {}


def _embedded_text_outcome(preview):
    text = preview.get("text")
    if not isinstance(text, str) or not text:
        return {"state": "unavailable", "reason": "no_embedded_preview"}
    encoded = text.encode("utf-8", "surrogatepass")
    if len(encoded) > TEXT_MAX_BYTES:
        return {"state": "ok", "text": encoded[:TEXT_MAX_BYTES].decode("utf-8", "ignore"),
                "truncated": True, "sizeBytes": len(encoded)}
    return {"state": "ok", "text": text, "truncated": preview.get("truncated") is True, "sizeBytes": len(encoded)}


def _mime_compatible(declared, magic):
    """声明类型与魔数是否相容。声明缺失或泛型（`application/octet-stream`、`image/*`）、魔数认不出时不算矛盾
    （后者由图片分支按认不出处理）。`text/plain` 是具体声明：声明是文本而魔数是别的族即矛盾。"""
    if not magic or not declared or declared in _COMPAT_GENERIC_MIMES:
        return True
    family, magic_family = declared.split("/", 1)[0], magic.split("/", 1)[0]
    if magic_family == "image":
        return family == "image"
    if family == "image" or declared == "application/pdf" or magic == "application/pdf":
        return False
    if family == "text":
        return magic != "application/zip"
    return True


def _content_outcome(data, declared, mode, total=None):
    """`total` 是完整解码字节数（`data` 是有界前缀时给出；None 表示 `data` 就是全部）。"""
    magic = sniff_mime(data[:32])
    if not _mime_compatible(declared, magic):
        return {"state": "unsupported_mime", "reason": "mime_mismatch"}
    effective = magic or declared or "application/octet-stream"
    if mode in ("thumbnail", "image"):
        if not effective.startswith("image/"):
            return {"state": "unsupported_mime", "reason": "not_image"}
        if magic is None:
            return {"state": "unsupported_mime", "reason": "unknown_image_format"}
        dimensions = image_dimensions(data[:_IMAGE_HEAD])
        if dimensions is None:
            return {"state": "unsupported_mime", "reason": "unknown_image_format"}
        width, height = dimensions
        if width <= 0 or height <= 0:
            return {"state": "unsupported_mime", "reason": "invalid_dimensions"}
        if width * height > IMAGE_MAX_PIXELS:
            return {"state": "too_large", "reason": "too_large"}
        return {"state": "ok", "mime": effective, "sizeBytes": len(data), "width": width, "height": height,
                "data": base64.b64encode(data).decode("ascii")}
    if mode == "metadata":
        outcome = {"state": "ok", "mime": effective, "sizeBytes": total if total is not None else len(data)}
        dimensions = image_dimensions(data[:_IMAGE_HEAD])
        if dimensions:
            outcome["width"], outcome["height"] = dimensions
        return outcome
    if not _serves_text(effective):
        return {"state": "unsupported_mime", "reason": "not_text"}
    return _text_outcome(data, total)


def _serves_text(mime):
    """文本模式只给文本类内容：`text/*`（HTML 除外——页面只做文本回退，这类内容走外部打开）与 JSON。"""
    if mime in ("text/html", "image/svg+xml"):
        return False
    return mime.startswith("text/") or mime == "application/json"


def _text_outcome(data, total=None):
    """有界文本：`data` 是至多 `TEXT_MAX_BYTES` 的前缀（可能切在多字节字符中间），`total` 是完整字节数。"""
    full = len(data) if total is None else total
    if len(data) > TEXT_MAX_BYTES:
        full = max(full, len(data))
        data = data[:TEXT_MAX_BYTES]
    truncated = full > len(data)
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        if not (truncated and exc.start >= len(data) - 3):
            return {"state": "unsupported_mime", "reason": "not_text"}
        text = data[:exc.start].decode("utf-8")        # 截断切在多字节字符中间：丢掉残缺的尾字符
    controls = sum(1 for ch in text if unicodedata.category(ch) == "Cc" and ch not in "\t\n\r\x0b\x0c")
    if "\x00" in text or controls > len(text) // 100 + 2:
        return {"state": "unsupported_mime", "reason": "not_text"}
    return {"state": "ok", "text": text, "truncated": truncated, "sizeBytes": full}


def _encode_cursor(key, payload):
    body = base64.urlsafe_b64encode(json.dumps(payload, sort_keys=True, separators=(",", ":"),
                                               ensure_ascii=True).encode("ascii")).rstrip(b"=").decode("ascii")
    signature = hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()[:32]
    return body + "." + signature


def _decode_cursor(key, cursor):
    if not isinstance(cursor, str) or not cursor or len(cursor) > 4096:
        raise _invalid("bad_cursor")
    body, separator, signature = cursor.partition(".")
    if not separator or not body or not _CURSOR_SIGNATURE_RE.match(signature):
        raise _invalid("bad_cursor")
    # 签名先验：没有有效签名的游标不进 JSON 解析器（载荷只能来自本进程自己签发的游标）
    try:
        expected = hmac.new(key, body.encode("ascii"), hashlib.sha256).hexdigest()[:32]
    except UnicodeEncodeError:
        raise _invalid("bad_cursor")
    if not hmac.compare_digest(expected, signature):
        raise _invalid("bad_cursor")
    try:
        padded = body + "=" * (-len(body) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("ascii"))
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise _invalid("bad_cursor")
    if not isinstance(payload, dict):
        raise _invalid("bad_cursor")
    return payload


# ---------------------------------------------------------------- 协议（数据分册 §3、§4）

_SCOPE_KEYS = ("kind", "host", "hostId", "projectId", "sessionId", "workspaceKey")
_MEMBER_KEYS = ("sessionId", "title", "archived", "status", "updatedAt")
_FILTER_KEYS = ("collection", "type", "source", "storage", "session", "archived", "availability", "query",
                "timeFrom", "agent")
_ARCHIVED_FILTERS = ("include", "exclude", "only")
_OP_KEYS = {
    "ping": (),
    "open_scope": ("generation", "scope", "sessions"),
    "snapshot": ("generation",),
    "list": ("generation", "filter", "sort", "cursor", "limit"),
    "sessions": ("generation", "cursor", "limit"),
    "detail": ("generation", "assetId"),
    "references": ("generation", "assetId", "cursor", "limit"),
    "content": ("generation", "assetId", "mode"),
    "check_reference": ("generation", "refId"),
    "locator": ("generation", "assetId"),
}
_OP_REQUIRED = {
    "ping": (),
    "open_scope": ("generation", "scope", "sessions"),
    "snapshot": ("generation",),
    "list": ("generation",),
    "sessions": ("generation",),
    "detail": ("generation", "assetId"),
    "references": ("generation", "assetId"),
    "content": ("generation", "assetId", "mode"),
    "check_reference": ("generation", "refId"),
    "locator": ("generation", "assetId"),
}
_DEFAULT_FILTER = {"collection": "default", "type": None, "source": None, "storage": None, "session": None,
                   "archived": "include", "availability": None, "query": None, "timeFrom": None, "agent": "any"}


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _check_keys(container, allowed, reason):
    if not isinstance(container, dict):
        raise _invalid(reason)
    if any(name not in allowed for name in container):
        raise _invalid("unknown_key")


def _validate_generation(value):
    if not _is_int(value) or not 1 <= value <= 0x7FFFFFFF:
        raise _invalid("bad_generation")
    return value


def _short_text(value, limit, reason):
    if not isinstance(value, str) or not value or len(value) > limit \
            or any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value):
        raise _invalid(reason)
    return value


def _validate_scope(payload):
    _check_keys(payload, _SCOPE_KEYS, "bad_scope")
    kind = payload.get("kind")
    required = ("kind", "host", "hostId", "projectId") if kind == "project" else \
        ("kind", "host", "hostId", "sessionId", "workspaceKey") if kind == "session" else None
    if required is None:
        raise _invalid("bad_scope_kind")
    if any(name not in payload for name in required):
        raise _invalid("scope_missing_field")
    if payload["host"] != "zcode" or payload["hostId"] != "local":
        raise AssetsQueryError("remote_unsupported", "not_local_host")
    scope = {"kind": kind, "host": "zcode", "hostId": "local"}
    if kind == "project":
        scope["projectId"] = _short_text(payload["projectId"], 200, "bad_project_id")
    else:
        if not isinstance(payload["sessionId"], str) or not SESSION_ID_RE.match(payload["sessionId"]):
            raise _invalid("bad_session_id")
        scope["sessionId"] = payload["sessionId"]
        scope["workspaceKey"] = _short_text(payload["workspaceKey"], 4096, "bad_workspace_key")
    return scope


def _validate_members(items, scope):
    """成员清单：扩展进程给出的已授权会话。只收标识与展示字段，路径类字段一律拒绝。"""
    if not isinstance(items, list) or len(items) > MAX_MEMBERS:
        raise _invalid("bad_sessions")
    if scope["kind"] == "session" and len(items) != 1:
        raise _invalid("session_scope_members")
    members, seen = [], set()
    for item in items:
        _check_keys(item, _MEMBER_KEYS, "bad_member")
        session_id = item.get("sessionId")
        if not isinstance(session_id, str) or not SESSION_ID_RE.match(session_id):
            raise _invalid("bad_session_id")
        if session_id in seen:
            raise _invalid("duplicate_session")
        seen.add(session_id)
        if not isinstance(item.get("archived"), bool):
            raise _invalid("bad_archived")
        title = item.get("title")
        if title is not None and not isinstance(title, str):
            raise _invalid("bad_title")
        member = {"sessionId": session_id, "title": _clean_text(title, 512), "archived": item["archived"]}
        status = item.get("status")
        if status is not None:
            if not isinstance(status, str):
                raise _invalid("bad_status")
            member["status"] = _clean_text(status, 64)
        updated = item.get("updatedAt")
        if updated is not None:
            if not _is_int(updated) or updated < 0:
                raise _invalid("bad_updated_at")
            member["updatedAt"] = updated
        members.append(member)
    if scope["kind"] == "session" and members[0]["sessionId"] != scope["sessionId"]:
        raise _invalid("session_scope_member_mismatch")
    return members


def _normalize_filter(value):
    if value is None:
        return dict(_DEFAULT_FILTER)
    _check_keys(value, _FILTER_KEYS, "bad_filter")
    flt = dict(_DEFAULT_FILTER)
    enums = {"collection": ("default", "references"), "type": ASSET_TYPES, "source": _SOURCES,
             "storage": _STORAGES, "availability": _AVAILABILITY_FILTERS, "archived": _ARCHIVED_FILTERS,
             "agent": _AGENT_FILTERS}
    for name, allowed in enums.items():
        if value.get(name) is not None:
            if not isinstance(value[name], str) or value[name] not in allowed:
                raise _invalid("bad_filter_value")
            flt[name] = value[name]
    if value.get("timeFrom") is not None:
        # 非负整数毫秒时间戳（与 `updatedAt` 同口径：布尔值不是整数，负数与浮点、字符串一律拒绝）
        when = value["timeFrom"]
        if not _is_int(when) or when < 0:
            raise _invalid("bad_filter_value")
        flt["timeFrom"] = when
    if value.get("session") is not None:
        if not isinstance(value["session"], str) or not SESSION_ID_RE.match(value["session"]):
            raise _invalid("bad_filter_value")
        flt["session"] = value["session"]
    if value.get("query") is not None:
        if not isinstance(value["query"], str) or len(value["query"]) > 200:
            raise _invalid("bad_filter_value")
        flt["query"] = _clean_text(value["query"], 200).casefold()
    return flt


def _validate_sort(value):
    if value is None:
        return "recent"
    if not isinstance(value, str) or value not in _SORTS:
        raise _invalid("bad_sort")
    return value


def _normalize_limit(value):
    if value is None:
        return DEFAULT_LIMIT
    if not _is_int(value) or not 1 <= value <= MAX_LIMIT:
        raise _invalid("bad_limit")
    return value


def _copy_diagnostics(diagnostics):
    out = dict(diagnostics)
    for name in ("excludedSessions", "excludedParts"):
        out[name] = dict(diagnostics[name])
    out["timedOutSessions"] = list(diagnostics["timedOutSessions"])
    return out


class Worker(object):
    """协议分发（数据分册 §3）。一个 worker 同一时刻只服务一个范围：`index` 是正在服务的索引，
    `pending` 是还在分片推进的那一份（首次登记时两者是同一个对象；刷新时旧索引服务到新索引建完）。"""

    def __init__(self, db_path=None, artifact_root=None, home=None, env=None, slice_ms=SLICE_MS,
                 open_slice_ms=OPEN_SLICE_MS):
        self._db_path = db_path
        self._artifact_root = artifact_root
        self._home = home
        self._env = env
        self._slice_ms = slice_ms
        self._open_slice_ms = open_slice_ms
        self._key = secrets.token_bytes(32)
        self.index = None
        self.pending = None

    def handle(self, request, log=None):
        """处理一帧请求，返回应答 dict。畸形帧不带崩进程；异常文本不外传（可能含路径）。"""
        request_id, op = None, None
        try:
            if not isinstance(request, dict):
                raise _invalid("not_object")
            request_id = request.get("id")
            op = request.get("op")
            if not _is_int(request_id) or request_id < 1:
                request_id = None
                raise _invalid("bad_id")
            if not isinstance(op, str) or op not in _OP_KEYS:
                raise _invalid("unknown_op")
            _check_keys(request, ("id", "op") + _OP_KEYS[op], "unknown_key")
            if any(name not in request for name in _OP_REQUIRED[op]):
                raise _invalid("missing_field")
            return dict(self._run(op, request), id=request_id, ok=True)
        except AssetsQueryError as exc:
            self._log(log, op, exc.code, exc.reason, None)
            return {"id": request_id, "ok": False, "error": {"code": exc.code, "reason": exc.reason}}
        except Exception as exc:  # noqa: BLE001 — 一帧失败不带崩进程；异常文本可能含路径，只记类型名
            self._log(log, op, "unavailable", "internal_error", type(exc).__name__)
            return {"id": request_id, "ok": False, "error": {"code": "unavailable", "reason": "internal_error"}}

    @staticmethod
    def _log(log, op, code, reason, kind):
        if log is not None:
            # `op` 只记登记过的名字：未知 op 的原文是对端给的任意文本（最长 64 KiB），不进诊断流
            log(op=op if isinstance(op, str) and op in _OP_KEYS else None, code=code, reason=reason, type=kind)

    def _run(self, op, request):
        if op == "ping":
            return {"v": PROTOCOL, "py": "%d.%d" % sys.version_info[:2]}
        generation = _validate_generation(request["generation"])
        if op == "open_scope":
            return self._open_scope(generation, request)
        index = self.index
        if index is None:
            raise AssetsQueryError("scope_unbound", "no_scope")
        if index.generation != generation:
            raise AssetsQueryError("stale_generation", "generation_mismatch")
        self._pump()
        index = self.index
        if index.failed is not None:
            raise AssetsQueryError(index.failed.code, index.failed.reason)
        if op == "snapshot":
            return self._snapshot(index)
        if op == "list":
            return index.list(_normalize_filter(request.get("filter")), _validate_sort(request.get("sort")),
                              request.get("cursor"), _normalize_limit(request.get("limit")))
        if op == "sessions":
            return index.sessions(request.get("cursor"), _normalize_limit(request.get("limit")))
        if op == "detail":
            return {"asset": index.asset_projection(index._entity(request["assetId"]))}
        if op == "references":
            return index.references(request["assetId"], request.get("cursor"), _normalize_limit(request.get("limit")))
        if op == "content":
            mode = request["mode"]
            if not isinstance(mode, str) or mode not in _MODES:
                raise _invalid("bad_mode")
            return index.content(request["assetId"], mode)
        if op == "check_reference":
            return index.check_reference(request["refId"])
        return index.locator(request["assetId"])

    def _pump(self):
        pending = self.pending
        if pending is None:
            return
        try:
            pending.advance(self._slice_ms)
        except AssetsQueryError as exc:
            if pending is not self.index:
                self._refresh_failed(exc)
            raise
        if pending.complete:
            self._swap_in(pending)

    def _swap_in(self, fresh):
        """换入新索引。同代际刷新时修订号接着旧索引往上走（页面按修订号判变化，回退会让它漏掉更新）；
        换绑是新代际，页面整体清空，从头计。"""
        previous = self.index
        if previous is not None and previous is not fresh and previous.generation == fresh.generation:
            fresh.revision = max(fresh.revision, previous.revision + 1)
        self.index, self.pending = fresh, None

    def _open_scope(self, generation, request):
        scope = _validate_scope(request["scope"])
        members = _validate_members(request["sessions"], scope)
        current = self.index
        if current is not None and generation == current.generation \
                and _canonical(scope) != current.scope_key:
            raise AssetsQueryError("scope_mismatch", "scope_changed")
        if current is not None and generation < current.generation:
            raise AssetsQueryError("stale_generation", "generation_mismatch")
        db_path = self._db_path if self._db_path is not None else zusage.zcode_db_path
        root = self._artifact_root
        if root is None:
            root = resolve_artifact_root(env=self._env, home=self._home)
        fresh = ScopeIndex(generation, scope, members, db_path, root, self._key, self._home, self._env)
        refreshing = current is not None and generation == current.generation
        self.pending = fresh
        if not refreshing:
            self.index = fresh         # 换绑：旧索引与旧 ID 立即清空，从头扫描
        try:
            fresh.advance(self._open_slice_ms)
        except AssetsQueryError as exc:
            if refreshing:
                self._refresh_failed(exc)
            raise
        if self.pending is fresh and fresh.complete:
            self._swap_in(fresh)
        return self._snapshot(self.index)

    def _refresh_failed(self, exc):
        """刷新失败：旧索引继续服务，错误只回给这一次请求。旧索引自己就是失败的（上次登记没成）时，
        它此后报最新一次失败的原因，不抱着过期的原因。"""
        self.pending = None
        current = self.index
        if current is not None and current.failed is not None:
            current.failed = AssetsQueryError(exc.code, exc.reason)

    def _snapshot(self, index):
        pending = self.pending
        refreshing = pending is not None and pending is not index
        return {"status": index.status(), "scope": {"kind": index.scope["kind"], "sessions": len(index.members)},
                "progress": pending.progress() if refreshing else index.progress(), "revision": index.revision,
                "counts": index.snapshot_counts(), "diagnostics": _copy_diagnostics(index.diagnostics),
                "refreshing": refreshing}


def _write_line(stream, payload):
    stream.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    stream.flush()


_OVERSIZED = object()          # `_read_frame` 的返回值之一：这一行超过读入上限


def _read_frame(stdin):
    """读一帧（一行）：`stdin` 是二进制流，上限按**字节**计。返回去掉行尾换行的帧文本；EOF 且没有内容返回 `None`。
    超过 `MAX_OPEN_BYTES` 个字节的行返回 `_OVERSIZED`：读入最多保留到上限 + 1 字节就判超长（恰好超一个字节的行会
    整行读入），其余部分按块读到行尾丢弃、不保留。"""
    parts, total = [], 0
    while True:
        chunk = stdin.readline(MAX_OPEN_BYTES + 1 - total)
        if not chunk:
            return _decode_frame(parts) if parts else None
        if chunk.endswith(b"\n"):
            parts.append(chunk[:-1])
            return _decode_frame(parts)
        parts.append(chunk)
        total += len(chunk)
        if total > MAX_OPEN_BYTES:
            while chunk and not chunk.endswith(b"\n"):
                chunk = stdin.readline(MAX_OPEN_BYTES + 1)
            return _OVERSIZED


def _decode_frame(parts):
    """帧的字节先拼起来再按 UTF-8 解码一次：读入边界可能切在多字节字符中间，逐块解码会把字符切坏；
    非法字节替换成 U+FFFD。"""
    return b"".join(parts).decode("utf-8", "replace")


def _parse_frame(frame):
    """一帧的解析结果 `(request 或 None, 拒绝原因或 None)`。帧上限按 op 分：`open_scope` 的成员清单随成员数
    线性增长，上限是 `MAX_OPEN_BYTES`；其余请求的字段都很短，超过 `MAX_REQUEST_BYTES` 一律拒绝。按字节计
    （不是字符）；解析不出对象的超长帧按超长拒绝。"""
    size = len(frame.encode("utf-8", "replace"))
    if size > MAX_OPEN_BYTES:
        return None, "request_too_large"
    try:
        request = json.loads(frame)          # RecursionError：嵌套极深的 JSON 同样是畸形帧
    except (ValueError, RecursionError):
        return None, "invalid_json" if size <= MAX_REQUEST_BYTES else "request_too_large"
    if size > MAX_REQUEST_BYTES and not (isinstance(request, dict) and request.get("op") == "open_scope"):
        return None, "request_too_large"
    return request, None


def serve(stdin, stdout, stderr, worker=None):
    """读循环：stdin（二进制流）每行一个请求、stdout 每行一个应答；读到 EOF 返回 0。stderr 只写脱敏诊断
    （op、错误码、静态 reason、异常类型名），每个失败请求一行，成功请求不写。帧上限按 op 分，见
    `_parse_frame`；读入按字节计且有界，见 `_read_frame`。标准输入读不出或标准输出写不出（对端已退出、流已关闭）时
    没有可继续的会话：写一行 unavailable 诊断后同样返回 0，不让 traceback 落到 stderr（stderr 自己也写不出时
    诊断丢弃）。"""
    active = worker if worker is not None else Worker()

    def log(**fields):
        """stderr 是尽力的诊断出口：写不出（对端已关掉这条管道、流已关闭）就丢这一行——诊断不能把 worker 带崩。"""
        if stderr is None:
            return
        try:
            _write_line(stderr, fields)
        except (OSError, ValueError):
            pass

    def rejected(reason):
        Worker._log(log, None, "invalid_input", reason, None)
        return {"id": None, "ok": False, "error": {"code": "invalid_input", "reason": reason}}

    io_failure = None          # `(静态 reason, 异常类名)`：标准流读不出 / 写不出，循环结束后写一行诊断
    while True:
        try:
            frame = _read_frame(stdin)
        except (OSError, ValueError) as e:
            io_failure = ("stdin_unreadable", type(e).__name__)
            break
        if frame is None:
            break
        if frame is _OVERSIZED:
            response = rejected("request_too_large")
        else:
            request, reason = _parse_frame(frame)
            response = active.handle(request, log=log) if reason is None else rejected(reason)
        try:
            _write_line(stdout, response)
        except (OSError, ValueError) as e:
            io_failure = ("stdout_unwritable", type(e).__name__)
            break
    if io_failure:
        Worker._log(log, None, "unavailable", io_failure[0], io_failure[1])
    return 0


def main(argv=None):
    args = sys.argv[1:] if argv is None else list(argv)
    if args != ["serve"]:
        sys.stderr.write("usage: assets_query.py serve\n")
        return 2
    # 出站两条流都 newline="\n"：Windows 文本模式会把 \n 翻成 \r\n，应答与 stderr 诊断行都按行分帧、帧尾保持
    # LF。入站直接读二进制流（`sys.stdin.buffer`）：没有换行翻译，只按 LF 分帧（单独的 CR 不是分帧符，CRLF 行尾
    # 留下的 CR 是 JSON 空白，解析器自然忽略）；读入上限按字节计——文本层按字符计，星形平面字符会让同一行的
    # 内存占用是上限的四倍。入站按 UTF-8 解码（宿主只给工具 shell 注入 PYTHONUTF8，扩展进程拉起的子进程拿不到，
    # 中文 Windows 的管道默认按区域代码页解码）。没有标准输入（句柄已关闭）即无请求，正常退出。
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace", newline="\n")
        except (AttributeError, OSError, ValueError):
            pass
    stdin = getattr(sys.stdin, "buffer", None)
    return serve(stdin, sys.stdout, sys.stderr) if stdin is not None else 0


if __name__ == "__main__":
    sys.exit(main())
