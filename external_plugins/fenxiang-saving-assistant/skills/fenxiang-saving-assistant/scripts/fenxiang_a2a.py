#!/usr/bin/env python3
"""粉象购物省钱管家 A2A 客户端与 MCP stdio 桥接（仅标准库）。

CLI 用法：
  python3 fenxiang_a2a.py agent-card
  python3 fenxiang_a2a.py ask "iPhone 17 Pro 256G 现在买还是再等等？"
  python3 fenxiang_a2a.py ask "再帮我对比一下京东自营" --context-id <上轮 contextId>
  python3 fenxiang_a2a.py mcp        # 作为 MCP stdio 服务器运行（供支持 MCP 的宿主挂载 A2A）

环境变量：
  FENXIANG_A2A_API_KEY      粉象 API Key（请求头 X-Api-Key），在 https://ai.fenxianglife.com 申请
  FENXIANG_A2A_URL          默认 https://api.fenxianglife.com/njia/open/a2a
  FENXIANG_A2A_CARD_URL     默认 https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json

TLS 始终严格校验证书，不提供关闭校验的选项；不在日志、异常或输出中打印 API Key。
"""

import argparse
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.request
import uuid

DEFAULT_ENDPOINT = "https://api.fenxianglife.com/njia/open/a2a"
DEFAULT_CARD_URL = "https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json"
DEFAULT_TIMEOUT = 120
MAX_TIMEOUT = 300
MAX_SSE_LINES = 20000
MAX_STDIN_LINE_BYTES = 8 * 1024 * 1024
SKILL_VERSION = "1.1.6"
SERVER_NAME = "fenxiang-a2a"
APPLY_URL = "https://ai.fenxianglife.com"
USER_AGENT = "fenxiang-a2a-client/" + SKILL_VERSION


class A2AError(RuntimeError):
    pass


def ssl_context():
    cafile = os.environ.get("SSL_CERT_FILE")
    if not cafile and os.path.exists("/etc/ssl/cert.pem"):
        cafile = "/etc/ssl/cert.pem"
    return ssl.create_default_context(cafile=cafile) if cafile else ssl.create_default_context()


def endpoint_url():
    return os.environ.get("FENXIANG_A2A_URL", DEFAULT_ENDPOINT).strip() or DEFAULT_ENDPOINT


def card_url():
    return os.environ.get("FENXIANG_A2A_CARD_URL", DEFAULT_CARD_URL).strip() or DEFAULT_CARD_URL


def resolve_api_key(explicit_key=None):
    return (explicit_key or os.environ.get("FENXIANG_A2A_API_KEY", "")).strip()


def missing_key_message():
    return (
        "A2A 智能体需要 API Key（X-Api-Key）鉴权，当前未检测到有效 Key。\n"
        "获取方式：打开粉象AI开放平台 %s 自助申请 API Key。\n"
        "配置方式：设置环境变量 FENXIANG_A2A_API_KEY，或在插件/连接器的配置页填写 A2A API Key 后重试。\n"
        "提示：普通购物比价、历史价、优惠券查询也可直接使用免 Key 的粉象公开 MCP（%s）。"
        % (APPLY_URL, "https://api.fenxianglife.com/njia/mcp")
    )


def part_text(parts):
    texts = []
    for part in parts or []:
        if isinstance(part, dict) and isinstance(part.get("text"), str):
            texts.append(part["text"])
        elif isinstance(part, str):
            texts.append(part)
    return "".join(texts)


def parse_task_payload(payload):
    """从非流式 Task/Message JSON 提取正文。"""
    if not isinstance(payload, dict):
        return ""
    result = payload.get("result", payload)
    if not isinstance(result, dict):
        return ""
    if "error" in result and isinstance(result["error"], dict):
        raise A2AError(str(result["error"].get("message", result["error"])))
    texts = []
    for artifact in result.get("artifacts") or []:
        if isinstance(artifact, dict):
            texts.append(part_text(artifact.get("parts")))
    joined = "".join(texts).strip()
    if joined:
        return joined
    message = result.get("message") or result.get("status", {}).get("message") or {}
    return part_text(message.get("parts") if isinstance(message, dict) else None).strip()


def fetch_agent_card(timeout=30):
    timeout = min(max(float(timeout), 5), MAX_TIMEOUT)
    request = urllib.request.Request(card_url(), headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=ssl_context()) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, ValueError) as exc:
        raise A2AError("获取 A2A Agent Card 失败：%s" % exc)


def ask_a2a(query, context_id=None, api_key=None, timeout=DEFAULT_TIMEOUT, url=None):
    query = (query or "").strip()
    if not query:
        raise A2AError("提问内容不能为空")
    timeout = min(max(float(timeout), 5), MAX_TIMEOUT)
    key = resolve_api_key(api_key)
    if not key:
        raise A2AError(missing_key_message())

    message = {
        "kind": "message",
        "messageId": str(uuid.uuid4()),
        "role": "user",
        "parts": [{"kind": "text", "text": query}],
    }
    if context_id and str(context_id).strip():
        message["contextId"] = str(context_id).strip()
    body = json.dumps(
        {"jsonrpc": "2.0", "id": str(uuid.uuid4()), "method": "message/stream", "params": {"message": message}},
        ensure_ascii=False,
    ).encode("utf-8")
    request = urllib.request.Request(
        (url or endpoint_url()).strip(),
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json",
            "X-Api-Key": key,
            "User-Agent": USER_AGENT,
        },
    )
    deadline = time.monotonic() + timeout
    chunks = []
    fallback_texts = []
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=ssl_context()) as response:
            content_type = response.headers.get("Content-Type", "")
            if "text/event-stream" not in content_type.lower():
                raw = response.read(16 * 1024 * 1024).decode("utf-8", errors="replace")
                text = parse_task_payload(json.loads(raw))
                return text or "A2A 返回了空结果（未生成文本内容）。"
            lines_seen = 0
            for raw_line in response:
                lines_seen += 1
                if lines_seen > MAX_SSE_LINES or time.monotonic() > deadline:
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    frame = json.loads(data)
                except ValueError:
                    continue
                if isinstance(frame, dict) and frame.get("error"):
                    err = frame["error"]
                    raise A2AError(str(err.get("message", err)) if isinstance(err, dict) else str(err))
                result = frame.get("result") if isinstance(frame, dict) else None
                if not isinstance(result, dict):
                    continue
                kind = result.get("kind")
                if kind == "artifact-update":
                    artifact = result.get("artifact") or {}
                    chunks.append(part_text(artifact.get("parts")))
                elif kind == "task":
                    for artifact in result.get("artifacts") or []:
                        if isinstance(artifact, dict):
                            fallback_texts.append(part_text(artifact.get("parts")))
                elif kind == "status-update":
                    status = result.get("status") or {}
                    state = status.get("state")
                    message_obj = status.get("message") or {}
                    status_text = part_text(message_obj.get("parts") if isinstance(message_obj, dict) else None)
                    if status_text and (result.get("final") or state in ("completed", "failed", "rejected", "canceled")):
                        fallback_texts.append(status_text)
                    if result.get("final") or state in ("completed", "failed", "canceled", "rejected"):
                        break
    except urllib.error.HTTPError as exc:
        detail = exc.read(2048).decode("utf-8", errors="replace")
        if exc.code == 401 or exc.code == 403:
            raise A2AError("A2A 鉴权失败（HTTP %s）：API Key 无效或未开通 A2A 权限，请到 %s 核对。" % (exc.code, APPLY_URL))
        raise A2AError("A2A 请求 HTTP 错误 %s：%s" % (exc.code, detail[:300]))
    except urllib.error.URLError as exc:
        raise A2AError("A2A 网络连接失败：%s" % exc.reason)

    answer = "".join(chunks).strip()
    if answer:
        return answer
    return "".join(fallback_texts).strip() or "A2A 本次未返回文本内容，可稍后重试或改用公开 MCP 比价工具。"


TOOLS = [
    {
        "name": "fenxiang_a2a_ask",
        "description": (
            "调用粉象购物省钱管家 A2A 智能体（A2A 0.2.6 JSON-RPC）：适合值不值得买、多平台比价、历史价格、"
            "优惠券与省钱方案等复杂提问。需要环境变量 FENXIANG_A2A_API_KEY（https://ai.fenxianglife.com 申请）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "用户的购物问题、商品型号、链接或淘口令原文"},
                "context_id": {"type": "string", "description": "可选多轮会话 contextId，追问时传上一轮返回的 contextId"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "fenxiang_a2a_agent_card",
        "description": "获取粉象购物省钱管家 A2A Agent Card（公开可读、无需 Key），查看 A2A 端点、协议版本与技能清单。",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def call_tool(name, arguments):
    arguments = arguments if isinstance(arguments, dict) else {}
    try:
        if name == "fenxiang_a2a_agent_card":
            return json.dumps(fetch_agent_card(), ensure_ascii=False, indent=2), False
        if name == "fenxiang_a2a_ask":
            text = ask_a2a(str(arguments.get("query", "")), arguments.get("context_id"))
            return text, False
        return "未知工具：" + str(name), True
    except A2AError as exc:
        return str(exc), True
    except Exception as exc:  # MCP stdio 服务不能把异常打到 stdout 破坏协议帧
        return "A2A 调用异常：%s" % type(exc).__name__, True


def send_mcp(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def serve_mcp():
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        if len(raw.encode("utf-8")) > MAX_STDIN_LINE_BYTES:
            continue
        try:
            msg = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue
        method = msg.get("method")
        msg_id = msg.get("id")
        if method and str(method).startswith("notifications/"):
            continue
        if msg_id is None:
            continue
        if method == "initialize":
            params = msg.get("params") or {}
            send_mcp({
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "protocolVersion": params.get("protocolVersion", "2024-11-05"),
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": SERVER_NAME, "version": SKILL_VERSION},
                    "instructions": (
                        "粉象购物省钱管家 A2A 桥接：A2A 端点 https://api.fenxianglife.com/njia/open/a2a 需要 "
                        "X-Api-Key（环境变量 FENXIANG_A2A_API_KEY）。fenxiang_a2a_agent_card 无需 Key。"
                    ),
                },
            })
        elif method == "ping":
            send_mcp({"jsonrpc": "2.0", "id": msg_id, "result": {}})
        elif method == "tools/list":
            send_mcp({"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            params = msg.get("params") or {}
            text, is_error = call_tool(params.get("name"), params.get("arguments"))
            send_mcp({
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {"content": [{"type": "text", "text": text}], "isError": is_error},
            })
        else:
            send_mcp({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": "Method not found"}})


def main():
    parser = argparse.ArgumentParser(description="粉象购物省钱管家 A2A 客户端 / MCP stdio 桥接")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("mcp", help="以 MCP stdio 服务器方式运行")
    sub.add_parser("agent-card", help="打印公开 Agent Card JSON")
    p_ask = sub.add_parser("ask", help="向 A2A 智能体提问")
    p_ask.add_argument("query", help="提问文本、商品型号、链接或淘口令")
    p_ask.add_argument("--context-id", default=None, help="可选多轮会话 contextId")
    p_ask.add_argument("--api-key", default=None, help="A2A API Key（默认读 FENXIANG_A2A_API_KEY，不要写进脚本）")
    p_ask.add_argument("--url", default=None, help="A2A JSON-RPC 端点地址")
    p_ask.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT, help="总超时秒数（5~300）")
    args = parser.parse_args()

    if args.command == "mcp":
        serve_mcp()
        return
    try:
        if args.command == "agent-card":
            print(json.dumps(fetch_agent_card(), ensure_ascii=False, indent=2))
            return
        if args.command == "ask":
            print(ask_a2a(args.query, context_id=args.context_id, api_key=args.api_key,
                          timeout=args.timeout, url=args.url))
            return
    except A2AError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
