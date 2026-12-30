"""One locked theme transaction; the parent validates JSON while we hold the lock."""
import base64, json, os, stat, sys
from pathlib import Path
runtime_dir = Path(__file__).resolve().parent
if not (runtime_dir / "runtime_lock.py").is_file():
  runtime_dir = runtime_dir.parent
sys.path.insert(0, str(runtime_dir))
import runtime_lock
from runtime_lock import bounded_mkstemp, file_lock
_replace_retrying = getattr(runtime_lock, "_replace_retrying", os.replace)
def read_file(path, tol=False):
  fd = None
  try:
    before = os.lstat(path)
    if not stat.S_ISREG(before.st_mode):
      raise ValueError("unsafe")
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_size > 65536 or
        (info.st_dev, info.st_ino) != (before.st_dev, before.st_ino)):
      raise ValueError("invalid")
    with os.fdopen(fd, "rb", closefd=False) as s:
      data = s.read(65537)
    if len(data) > 65536:
      raise ValueError("too large")
    return data
  except FileNotFoundError:
    return None
  except Exception:
    if tol:
      return None
    raise
  finally:
    if fd is not None:
      os.close(fd)
def send(v):
  print(json.dumps(v, ensure_ascii=True, separators=(",", ":")), flush=True)
def main(root, kind="config"):
  root = Path(root)
  if not root.is_absolute():
    raise ValueError("root")
  root.mkdir(mode=0o700, parents=True, exist_ok=True)
  if not stat.S_ISDIR(os.lstat(root).st_mode):
    raise ValueError("invalid root")
  if os.name != "nt" and (os.stat(root).st_uid != os.getuid() or os.stat(root).st_mode & 0o077):
    raise ValueError("private root")
  if kind not in ("config", "stats", "reset"):
    raise ValueError("kind")
  name = "theme-stats" if kind == "stats" else "theme-config"
  target, lock_path = root / (name + ".json"), root / (name + ".lock")
  if lock_path.is_symlink():
    raise ValueError("lock")
  tol = kind == "reset"
  with file_lock(lock_path, timeout=2, nofollow=True):
    original = read_file(target, tol)
    send({"data": None if original is None else base64.b64encode(original).decode("ascii")})
    line = sys.stdin.buffer.readline(131073)
    if not line or len(line) > 131072:
      return
    command = json.loads(line)
    if command.get("action") != "write":
      return
    data = command.get("text")
    if not isinstance(data, str) or len(data.encode("utf-8")) > 65536:
      raise ValueError("candidate")
    if read_file(target, tol) != original:
      send({"ok": False, "error": "revision_conflict"})
      return
    fd, tmp = bounded_mkstemp(prefix=f".{name}-", dir=root)
    try:
      with os.fdopen(fd, "wb") as s:
        s.write(data.encode("utf-8"))
        s.flush()
        os.fsync(s.fileno())
      _replace_retrying(tmp, target)
      tmp = None
    finally:
      if tmp is not None:
        try:
          os.unlink(tmp)
        except FileNotFoundError:
          pass
    send({"ok": True})
if __name__ == "__main__":
  try:
    main(*sys.argv[1:])
  except Exception:
    send({"ok": False, "error": "io_error"})
    sys.exit(1)
