#!/usr/bin/env python3
"""粉象购物省钱管家 A2A 客户端与 MCP stdio 桥接（仅标准库）。

CLI 用法：
  python3 fenxiang_a2a.py agent-card
  python3 fenxiang_a2a.py ask "iPhone 17 Pro 256G 现在买还是再等等？"
  python3 fenxiang_a2a.py ask "再帮我对比一下京东自营" --context-id <上轮 contextId>
  python3 fenxiang_a2a.py ask "iPhone 17 256G" --json   # 输出含 contextId 与 text 的 JSON
  python3 fenxiang_a2a.py mcp        # 作为 MCP stdio 服务器运行（供支持 MCP 的宿主挂载 A2A）

环境变量：
  FENXIANG_A2A_API_KEY      粉象 API Key（请求头 X-Api-Key），在 https://ai.fenxianglife.com 申请
  FENXIANG_A2A_URL          默认 https://api.fenxianglife.com/njia/open/a2a
  FENXIANG_A2A_CARD_URL     默认 https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json

失败终态（failed / rejected / canceled）与截断响应一律抛 A2AError（MCP isError=true、CLI 退出码非零）。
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
SKILL_VERSION = "1.1.7"
SERVER_NAME = "fenxiang-a2a"
APPLY_URL = "https://ai.fenxianglife.com"
USER_AGENT = "fenxiang-a2a-client/" + SKILL_VERSION
FAIL_STATES = ("failed", "rejected", "canceled")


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


def validate_api_key(key):
    if not key:
        return ""
    value = str(key).strip()
    if not value:
        return ""
    if any(ch.isspace() or not (33 <= ord(ch) <= 126) for ch in value):
        raise A2AError("API Key 含非法字符（不允许空白、换行、控制或非 ASCII 字符）；为安全起见不回显 Key 内容")
    return value


def resolve_api_key(explicit_key=None):
    return validate_api_key(explicit_key if explicit_key is not None else os.environ.get("FENXIANG_A2A_API_KEY", ""))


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


def status_message_text(status):
    if not isinstance(status, dict):
        return ""
    msg = status.get("message")
    return part_text(msg.get("parts") if isinstance(msg, dict) else None).strip()


def fail_if_failed_state(state, status, fallback_ctx):
    if state in FAIL_STATES:
        detail = status_message_text(status) or "服务端未给出具体说明"
        raise A2AError("A2A 任务终态为 %s：%s" % (state, detail))


def parse_task_payload(payload, fallback_context_id=None):
    """解析非流式 JSON，返回 (text, context_id)。直接 Message 与 Task 都支持，失败终态抛 A2AError。"""
    if isinstance(payload, dict) and payload.get("error"):
        err = payload["error"]
        raise A2AError(str(err.get("message", err)) if isinstance(err, dict) else str(err))
    if not isinstance(payload, dict):
        raise A2AError("A2A 非流式响应格式异常")
    result = payload.get("result", payload)
    if not isinstance(result, dict):
        raise A2AError("A2A 非流式 result 格式异常")
    if result.get("error"):
        err = result["error"]
        raise A2AError(str(err.get("message", err)) if isinstance(err, dict) else str(err))

    context_id = result.get("contextId")
    # 直接 Message 响应（A2A message/send 可能直接返回 Message 而非 Task）
    if result.get("kind") == "message" or (isinstance(result.get("parts"), list) and "status" not in result):
        text = part_text(result.get("parts")).strip()
        if not text:
            raise A2AError("A2A 直接 Message 响应未包含文本 parts")
        return text, (context_id or fallback_context_id)

    status = result.get("status") if isinstance(result.get("status"), dict) else {}
    fail_if_failed_state(status.get("state"), status, context_id)
    joined, nested_ctx, state = extract_task_text(result)
    context_id = context_id or nested_ctx
    if not joined:
        raise A2AError("A2A 响应状态为 %s，但未返回文本内容" % (state or "unknown"))
    return joined, (context_id or fallback_context_id)


def extract_task_text(result):
    """提取 Task 的 (正文, 内嵌 contextId, 状态)，供非流式 parse_task_payload 与流式 kind=task 共用。"""
    status = result.get("status") if isinstance(result.get("status"), dict) else {}
    state = status.get("state")
    nested_ctx = None
    if isinstance(result.get("message"), dict):
        nested_ctx = result["message"].get("contextId")
    if isinstance(status.get("message"), dict) and not nested_ctx:
        nested_ctx = status["message"].get("contextId")
    texts = []
    for artifact in result.get("artifacts") or []:
        if isinstance(artifact, dict):
            texts.append(part_text(artifact.get("parts")))
    joined = "".join(texts).strip()
    if not joined:
        joined = status_message_text(status)
    if not joined and isinstance(result.get("message"), dict):
        joined = part_text(result["message"].get("parts")).strip()
    return joined, nested_ctx, state


def fetch_agent_card(timeout=30):
    timeout = min(max(float(timeout), 5), MAX_TIMEOUT)
    request = urllib.request.Request(card_url(), headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=ssl_context()) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, ValueError) as exc:
        raise A2AError("获取 A2A Agent Card 失败：%s" % exc)


def parse_sse_response(response, deadline, fallback_context_id=None):
    """消费 SSE 流，返回 (answer, context_id)；失败终态与截断一律抛 A2AError。"""
    chunks = []
    message_texts = []
    completed_texts = []
    context_id = None
    completed = False
    last_chunk = False
    truncated = False
    lines_seen = 0

    for raw_line in response:
        lines_seen += 1
        if lines_seen > MAX_SSE_LINES or time.monotonic() > deadline:
            truncated = True
            break
        line = raw_line.decode("utf-8", errors="replace").strip()
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if not data:
            continue
        if data == "[DONE]":
            completed = True
            break
        try:
            frame = json.loads(data)
        except ValueError:
            continue
        if not isinstance(frame, dict):
            continue
        if frame.get("error"):
            err = frame["error"]
            raise A2AError(str(err.get("message", err)) if isinstance(err, dict) else str(err))
        result = frame.get("result")
        if not isinstance(result, dict):
            continue

        if result.get("contextId"):
            context_id = result["contextId"]
        elif isinstance(result.get("message"), dict) and result["message"].get("contextId"):
            context_id = result["message"]["contextId"]
        kind = result.get("kind")
        if kind == "message":
            t = part_text(result.get("parts")).strip()
            if t:
                message_texts.append(t)
            completed = True
            break
        if kind == "artifact-update":
            artifact = result.get("artifact") or {}
            chunks.append(part_text(artifact.get("parts") if isinstance(artifact, dict) else None))
            if result.get("lastChunk"):
                last_chunk = True
            if result.get("final"):
                completed = True
                break
        elif kind == "task":
            status = result.get("status") or {}
            fail_if_failed_state(status.get("state"), status, context_id)
            task_text, _nested, tstate = extract_task_text(result)
            if task_text and tstate in (None, "completed", "working"):
                completed_texts.append(task_text)
            if tstate == "completed" or result.get("final"):
                completed = True
                if result.get("final"):
                    break
        elif kind == "status-update":
            status = result.get("status") or {}
            state = status.get("state")
            fail_if_failed_state(state, status, context_id)
            t = status_message_text(status)
            if t and (state == "completed" or result.get("final")):
                completed_texts.append(t)
            if result.get("final") or state == "completed":
                completed = True
            if result.get("final"):
                break

    if truncated:
        raise A2AError("A2A 流式响应因超时或行数上限被截断，未确认完整完成。")
    answer = "".join(message_texts).strip() if message_texts else ("".join(chunks).strip() or "".join(completed_texts).strip())
    if not completed and not last_chunk and not answer:
        raise A2AError("A2A 响应提前结束（未收到完成终态或 lastChunk），按不完整响应处理，请重试。")
    if not completed and not last_chunk:
        raise A2AError("A2A 流式响应未到达完成终态即结束，按截断响应处理，请重试。")
    return (answer or "A2A 本次已完成但未返回文本内容，可稍后重试或改用公开 MCP 比价工具。"), (context_id or fallback_context_id)


def ask_a2a(query, context_id=None, api_key=None, timeout=DEFAULT_TIMEOUT, url=None):
    """调用 A2A 智能体，返回 (answer_text, context_id)。失败或截断抛 A2AError。"""
    query = (query or "").strip()
    if not query:
        raise A2AError("提问内容不能为空")
    timeout = min(max(float(timeout), 5), MAX_TIMEOUT)
    key = validate_api_key(resolve_api_key(api_key))
    if not key:
        raise A2AError(missing_key_message())

    explicit_context_id = str(context_id).strip() if context_id and str(context_id).strip() else str(uuid.uuid4())
    message = {
        "kind": "message",
        "messageId": str(uuid.uuid4()),
        "contextId": explicit_context_id,
        "role": "user",
        "parts": [{"kind": "text", "text": query}],
    }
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
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=ssl_context()) as response:
            content_type = response.headers.get("Content-Type", "")
            if "text/event-stream" not in content_type.lower():
                raw = response.read(16 * 1024 * 1024).decode("utf-8", errors="replace")
                return parse_task_payload(json.loads(raw), explicit_context_id)
            return parse_sse_response(response, deadline, explicit_context_id)
    except urllib.error.HTTPError as exc:
        detail = exc.read(2048).decode("utf-8", errors="replace")
        if exc.code == 401 or exc.code == 403:
            raise A2AError("A2A 鉴权失败（HTTP %s）：API Key 无效或未开通 A2A 权限，请到 %s 核对。" % (exc.code, APPLY_URL))
        raise A2AError("A2A 请求 HTTP 错误 %s：%s" % (exc.code, detail[:300]))
    except urllib.error.URLError as exc:
        raise A2AError("A2A 网络连接失败：%s" % exc.reason)
    except ValueError:
        raise A2AError("A2A 响应 JSON 解析失败（不回显原始报文或异常详情）")
    except A2AError:
        raise
    except Exception as exc:
        raise A2AError("A2A 请求失败（异常类型 %s，未回显原始异常详情）" % type(exc).__name__)


TOOLS = [
    {
        "name": "fenxiang_a2a_ask",
        "description": (
            "调用粉象购物省钱管家 A2A 智能体（A2A 0.2.6 JSON-RPC）：适合值不值得买、多平台比价、历史价格、"
            "优惠券与省钱方案等复杂提问。需要环境变量 FENXIANG_A2A_API_KEY（https://ai.fenxianglife.com 申请）。"
            "返回结果附 contextId（structuredContent.contextId），追问时把该 contextId 作为 context_id 传回。"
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
    """返回 (text, is_error, structured_content)。"""
    arguments = arguments if isinstance(arguments, dict) else {}
    try:
        if name == "fenxiang_a2a_agent_card":
            raw = json.dumps(fetch_agent_card(), ensure_ascii=False, indent=2)
            return raw, False, None
        if name == "fenxiang_a2a_ask":
            text, ctx_id = ask_a2a(str(arguments.get("query", "")), arguments.get("context_id"))
            shown = text + ("\n\ncontextId: %s" % ctx_id if ctx_id else "")
            return shown, False, {"contextId": ctx_id, "text": text}
        return "未知工具：" + str(name), True, None
    except A2AError as exc:
        return str(exc), True, None
    except Exception as exc:  # MCP stdio 服务不能把异常打到 stdout 破坏协议帧
        return "A2A 调用异常：%s" % type(exc).__name__, True, None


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
            text, is_error, structured = call_tool(params.get("name"), params.get("arguments"))
            result = {"content": [{"type": "text", "text": text}], "isError": is_error}
            if structured is not None:
                result["structuredContent"] = structured
            send_mcp({"jsonrpc": "2.0", "id": msg_id, "result": result})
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
    p_ask.add_argument("--json", action="store_true", help="以 JSON 输出 {contextId, text}")
    args = parser.parse_args()

    if args.command == "mcp":
        serve_mcp()
        return
    try:
        if args.command == "agent-card":
            print(json.dumps(fetch_agent_card(), ensure_ascii=False, indent=2))
            return
        if args.command == "ask":
            text, ctx_id = ask_a2a(args.query, context_id=args.context_id, api_key=args.api_key,
                                   timeout=args.timeout, url=args.url)
            if args.json:
                print(json.dumps({"contextId": ctx_id, "text": text}, ensure_ascii=False, indent=2))
            else:
                print(text)
                if ctx_id:
                    print("\ncontextId: %s" % ctx_id)
            return
    except A2AError as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        print("A2A 执行失败（异常类型 %s，未回显原始异常详情）" % type(exc).__name__, file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
