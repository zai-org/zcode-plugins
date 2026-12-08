#!/usr/bin/env python3
"""ZCode hook -> 钉钉群自定义机器人单向推送(仅标准库, 零依赖)。

事件: PermissionRequest(等待权限确认) / Stop(回合结束等待输入)
配置: ~/.zcode/hooks/dingtalk-notify.json
      { "webhook": "...", "secret": "SEC...", "remoteUrl": "https://...", "debug": false }
原则: 推送尽力而为, 任何失败都静默 exit 0, 绝不阻塞或拒绝会话。
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HOOK_DIR = os.path.join(os.path.expanduser("~"), ".zcode", "hooks")
CFG_PATH = os.path.join(HOOK_DIR, "dingtalk-notify.json")
LOG_PATH = os.path.join(HOOK_DIR, "dingtalk-notify.log")


def debug_log(cfg, msg):
    if cfg and cfg.get("debug"):
        try:
            os.makedirs(HOOK_DIR, exist_ok=True)
            stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
            with open(LOG_PATH, "a", encoding="utf-8") as f:
                f.write(f"[{stamp}] {msg}\n")
        except OSError:
            pass


def read_stdin():
    try:
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw.strip() else {}
    except Exception:
        return {}


def truncate(s, n=400):
    s = str(s if s is not None else "")
    return s[:n] + "…" if len(s) > n else s


def summarize_tool_input(inp):
    """从 tool_input 中提取最有信息量的摘要。"""
    if not isinstance(inp, dict):
        return ""
    for key in ("command", "description", "file_path", "url", "prompt", "query", "pattern"):
        if inp.get(key):
            return truncate(inp[key])
    try:
        return truncate(json.dumps(inp, ensure_ascii=False), 200)
    except Exception:
        return ""


def build_message(evt, remote_url):
    """返回 (title, text), 供钉钉 markdown 消息使用。"""
    cwd = evt.get("cwd") or ""
    project = os.path.basename(cwd.replace("\\", "/").rstrip("/")) or "未知项目"
    session = str(evt.get("session_id") or "")[:8]
    now = datetime.now().strftime("%Y/%m/%d %H:%M:%S")
    link = f"\n\n[▶ 打开远程控制]({remote_url})" if remote_url else ""

    if evt.get("hook_event_name") == "PermissionRequest":
        tool = evt.get("tool_name") or "未知工具"
        detail = summarize_tool_input(evt.get("tool_input"))
        title = f"【ZCode】等待权限确认 · {project}"
        lines = [
            "### ⏸ 等待权限确认",
            f"- 项目: {project}",
            f"- 工具: {tool}",
        ]
        if detail:
            lines.append(f"- 内容: {detail}")
        lines += [f"- 会话: {session}", f"- 时间: {now}"]
        return title, "\n".join(lines) + link

    title = f"【ZCode】回合结束待回复 · {project}"
    lines = [
        "### ✅ 回合结束,等待你回复",
        f"- 项目: {project}",
        f"- 会话: {session}",
        f"- 时间: {now}",
    ]
    return title, "\n".join(lines) + link


def signed_url(webhook, secret):
    if not secret:
        return webhook
    ts = str(round(time.time() * 1000))
    digest = hmac.new(
        secret.encode("utf-8"), f"{ts}\n{secret}".encode("utf-8"), hashlib.sha256
    ).digest()
    sign = urllib.parse.quote(base64.b64encode(digest).decode("utf-8"), safe="")
    sep = "&" if "?" in webhook else "?"
    return f"{webhook}{sep}timestamp={ts}&sign={sign}"


def main():
    evt = read_stdin()

    cfg = None
    try:
        with open(CFG_PATH, encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:
        pass
    debug_log(cfg, "input: " + truncate(json.dumps(evt, ensure_ascii=False), 800))
    if not cfg or not cfg.get("webhook"):
        return  # 未配置 webhook, 静默跳过

    title, text = build_message(evt, cfg.get("remoteUrl") or "")
    url = signed_url(cfg["webhook"], cfg.get("secret") or "")
    payload = json.dumps(
        {"msgtype": "markdown", "markdown": {"title": title, "text": text}},
        ensure_ascii=False,
    ).encode("utf-8")

    try:
        req = urllib.request.Request(
            url, data=payload, headers={"Content-Type": "application/json"}, method="POST"
        )
        with urllib.request.urlopen(req, timeout=10) as res:
            body = res.read().decode("utf-8", errors="replace")
            debug_log(cfg, f"response {res.status}: {truncate(body, 300)}")
    except Exception as err:
        debug_log(cfg, f"fetch error: {err}")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
