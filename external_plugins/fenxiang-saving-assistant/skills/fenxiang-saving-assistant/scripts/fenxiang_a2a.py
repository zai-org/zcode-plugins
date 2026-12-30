#!/usr/bin/env python3
"""粉象购物省钱管家 A2A 客户端与 MCP stdio 桥接（仅标准库）。

CLI 用法：
  python3 fenxiang_a2a.py agent-card
  python3 fenxiang_a2a.py ask "iPhone 17 Pro 256G 现在买还是再等等？"
  python3 fenxiang_a2a.py ask "再帮我对比一下京东自营" --context-id <上轮 contextId>
  python3 fenxiang_a2a.py ask "iPhone 17 256G" --json
  python3 fenxiang_a2a.py mcp        # 作为 MCP stdio 服务器运行（固定 UTF-8 二进制编解码）

环境变量：
  FENXIANG_A2A_API_KEY      粉象 API Key（请求头 X-Api-Key），在 https://ai.fenxianglife.com 申请
  FENXIANG_A2A_URL          默认 https://api.fenxianglife.com/njia/open/a2a（仅允许 fenxianglife.com 的 HTTPS）
  FENXIANG_A2A_CARD_URL     默认 https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json

安全与正确性约束：
- API Key 只发往 fenxianglife.com 子域名的 HTTPS 地址；跨域或非受信重定向一律拒绝并剥离凭据头。
- failed / rejected / canceled 终态、未完成（working/submitted 等）Task、未确认完成的 EOF/截断均抛 A2AError。
- 流式产物按 artifactId + append 语义合并（append 追加，否则替换）；任务完成与 lastChunk 分开判断。
- MCP stdio 协议帧使用 sys.stdin.buffer / sys.stdout.buffer 固定 UTF-8 编解码，不依赖系统代码页。
"""

import argparse
import json
import os
import queue as queue_mod
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DEFAULT_ENDPOINT = "https://api.fenxianglife.com/njia/open/a2a"
DEFAULT_CARD_URL = "https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json"
DEFAULT_TIMEOUT = 120
MAX_TIMEOUT = 300
MAX_SSE_LINES = 20000
MAX_STDIN_LINE_BYTES = 8 * 1024 * 1024
SKILL_VERSION = "1.1.9"
SERVER_NAME = "fenxiang-a2a"
APPLY_URL = "https://ai.fenxianglife.com"
TRUSTED_DOMAIN = "fenxianglife.com"
USER_AGENT = "fenxiang-a2a-client/" + SKILL_VERSION
FAIL_STATES = ("failed", "rejected", "canceled")


class A2AError(RuntimeError):
    pass


def ssl_context():
    cafile = os.environ.get("SSL_CERT_FILE")
    if not cafile and os.path.exists("/etc/ssl/cert.pem"):
        cafile = "/etc/ssl/cert.pem"
    return ssl.create_default_context(cafile=cafile) if cafile else ssl.create_default_context()


def _hostname(url):
    return (urllib.parse.urlparse(url or "").hostname or "").lower().rstrip(".")


def is_https_url(url):
    return urllib.parse.urlparse(url or "").scheme == "https"


def is_trusted_url(url):
    """凭据只允许发往 fenxianglife.com 及其子域名的 HTTPS 地址。"""
    host = _hostname(url)
    return is_https_url(url) and (host == TRUSTED_DOMAIN or host.endswith("." + TRUSTED_DOMAIN))


class _TrustedRedirectHandler(urllib.request.HTTPRedirectHandler):
    """只跟随受信 HTTPS 重定向；跨主机重定向额外剥离凭据请求头。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_trusted_url(newurl):
            raise urllib.error.HTTPError(newurl, code, "redirect to untrusted origin blocked", headers, fp)
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is not None and _hostname(newurl) != _hostname(req.full_url):
            for hdr in list(new_req.headers.keys()) + list(new_req.unredirected_hdrs.keys()):
                if hdr.lower() in ("x-api-key", "authorization"):
                    new_req.headers.pop(hdr, None)
                    new_req.unredirected_hdrs.pop(hdr, None)
        return new_req


_OPENER = None


def http_opener():
    global _OPENER
    if _OPENER is None:
        _OPENER = urllib.request.build_opener(
            _TrustedRedirectHandler(),
            urllib.request.HTTPSHandler(context=ssl_context()),
        )
    return _OPENER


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


def fail_if_failed_state(state, status):
    if state in FAIL_STATES:
        detail = status_message_text(status) or "服务端未给出具体说明"
        raise A2AError("A2A 任务终态为 %s：%s" % (state, detail))


def extract_task_text(result):
    """提取 Task 的 (正文, 内嵌 contextId, 状态)，供非流式与流式 kind=task 共用。"""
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


def _is_direct_message(result):
    if result.get("kind") == "message":
        return True
    return "parts" in result and "status" not in result and result.get("kind") not in ("task", "artifact-update", "status-update")


def parse_task_payload(payload, fallback_context_id=None):
    """解析非流式 JSON，返回 (text, context_id)。直接 Message 成功；Task 必须 completed，失败/未完成抛 A2AError。"""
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
    if _is_direct_message(result):
        text = part_text(result.get("parts")).strip()
        if not text:
            raise A2AError("A2A 直接 Message 响应未包含文本 parts")
        return text, (context_id or fallback_context_id)

    status = result.get("status") if isinstance(result.get("status"), dict) else {}
    fail_if_failed_state(status.get("state"), status)
    joined, nested_ctx, state = extract_task_text(result)
    context_id = context_id or nested_ctx
    if state != "completed":
        raise A2AError("A2A 任务尚未完成（当前状态 %s），本次不返回阶段性正文作为最终结果" % (state or "unknown"))
    if not joined:
        raise A2AError("A2A 任务状态 completed，但未返回文本内容")
    return joined, (context_id or fallback_context_id)


def fetch_agent_card(timeout=30):
    target = card_url()
    if not is_trusted_url(target):
        raise A2AError("Agent Card 地址必须是 fenxianglife.com 的 HTTPS 地址")
    timeout = min(max(float(timeout), 5), MAX_TIMEOUT)
    request = urllib.request.Request(target, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    try:
        with http_opener().open(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise A2AError("获取 A2A Agent Card HTTP 错误 %s" % exc.code)
    except (urllib.error.URLError, ValueError) as exc:
        raise A2AError("获取 A2A Agent Card 失败：%s" % type(exc).__name__)


def _sse_line_reader(response, q):
    try:
        for raw in response:
            try:
                q.put(raw, timeout=5)
            except queue_mod.Full:
                break
    except Exception:
        pass
    finally:
        try:
            q.put(None, timeout=1)
        except Exception:
            pass


def _merge_artifact(artifacts_map, artifact_id, piece, append_flag):
    key = str(artifact_id) if artifact_id else "__default__"
    if append_flag is True:
        artifacts_map[key] = artifacts_map.get(key, "") + piece
    else:
        artifacts_map[key] = piece


def parse_sse_response(response, deadline, fallback_context_id=None):
    """消费 SSE 流，返回 (answer, context_id)。

    - 总超时约束每次等待下一行（后台读取线程 + 带剩余预算超时的队列读取），不会卡在单行阻塞读取。
    - 按 artifactId 与 append 语义合并产物（append=true 追加，否则替换）。
    - 任务完成与 lastChunk 分离：要求任务 completed / Message / 流显式 final 终止标志，仅凭 lastChunk 不算完成。
    """
    q = queue_mod.Queue(maxsize=256)
    reader = threading.Thread(target=_sse_line_reader, args=(response, q), daemon=True)
    reader.start()

    artifacts_map = {}
    context_id = None
    task_completed = False
    artifact_final = False
    non_completed_terminal = None
    message_texts = []
    completed_status_texts = []
    truncated = False
    lines_seen = 0

    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                truncated = True
                break
            try:
                raw_line = q.get(timeout=max(0.05, remaining))
            except queue_mod.Empty:
                truncated = True
                break
            if raw_line is None:
                break  # EOF（订阅结束本身不代表任务成功）

            line = raw_line.decode("utf-8", errors="replace").strip() if isinstance(raw_line, (bytes, bytearray)) else str(raw_line).strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if not data:
                continue
            if data == "[DONE]":
                break

            lines_seen += 1
            if lines_seen > MAX_SSE_LINES:
                truncated = True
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
            kind = result.get("kind")

            if kind == "message":
                t = part_text(result.get("parts")).strip()
                if t:
                    message_texts.append(t)
                task_completed = True
                break

            if kind == "task":
                for art in result.get("artifacts") or []:
                    if isinstance(art, dict):
                        _merge_artifact(artifacts_map, art.get("artifactId"), part_text(art.get("parts")), False)
                status = result.get("status") or {}
                state = status.get("state")
                fail_if_failed_state(state, status)
                if state in ("input-required", "auth-required"):
                    raise A2AError("A2A 任务中断需补充输入或授权（状态 %s），不返回部分产物作为最终答案" % state)
                if state == "completed":
                    task_completed = True
                    st = status_message_text(status)
                    if st and not artifacts_map:
                        completed_status_texts.append(st)
                    if result.get("final") is True:
                        break
                elif result.get("final") is True:
                    non_completed_terminal = state or "unknown"
                    break

            elif kind == "artifact-update":
                artifact = result.get("artifact") or {}
                aid = artifact.get("artifactId") if isinstance(artifact, dict) else None
                if not aid:
                    aid = result.get("artifactId")
                piece = part_text(artifact.get("parts") if isinstance(artifact, dict) else None)
                append_flag = result.get("append")
                if append_flag is None and isinstance(artifact, dict):
                    append_flag = artifact.get("append")
                _merge_artifact(artifacts_map, aid, piece, append_flag)
                # lastChunk 仅产物分片结束不作成功依据；线上最终产物帧 final:true 视为显式正常完成终止
                if result.get("final") is True:
                    artifact_final = True
                    break

            elif kind == "status-update":
                status = result.get("status") or {}
                state = status.get("state")
                fail_if_failed_state(state, status)
                if state in ("input-required", "auth-required"):
                    raise A2AError("A2A 任务中断需补充输入或授权（状态 %s），不返回部分产物作为最终答案" % state)
                if state == "completed":
                    task_completed = True
                    t = status_message_text(status)
                    if t:
                        completed_status_texts.append(t)
                if result.get("final") is True:
                    if state != "completed":
                        non_completed_terminal = state or "unknown"
                    break
    finally:
        try:
            response.close()
        except Exception:
            pass
        reader.join(timeout=1.0)

    if truncated:
        raise A2AError("A2A 流式响应因超过总时间预算或行数上限被截断，未确认完成。")
    if non_completed_terminal:
        raise A2AError("A2A 流以非完成终态结束（状态 %s），订阅结束不代表任务成功，不返回部分产物" % non_completed_terminal)
    if not (task_completed or artifact_final):
        raise A2AError("A2A 流式响应未确认任务完成即结束（不以订阅结束、lastChunk 或单独 final 标志作为成功依据）")

    answer = ("".join(message_texts).strip() if message_texts
              else ("".join(artifacts_map.values()).strip() or "".join(completed_status_texts).strip()))
    if not answer:
        raise A2AError("A2A 任务完成但未返回文本内容")
    return answer, (context_id or fallback_context_id)


def _read_body_with_deadline(response, deadline, max_bytes=16 * 1024 * 1024):
    """非流式正文读取受同一单调时钟总预算约束，超时立即返回错误而不阻塞在慢速分段正文上。"""
    q = queue_mod.Queue(maxsize=1)

    def _worker():
        try:
            q.put(response.read(max_bytes), timeout=5)
        except Exception as exc:
            q.put(exc, timeout=5)

    threading.Thread(target=_worker, daemon=True).start()
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise A2AError("A2A 非流式正文读取前已超出总时间预算（超时截断）")
    try:
        item = q.get(timeout=remaining)
    except queue_mod.Empty:
        raise A2AError("A2A 非流式响应正文读取超出总时间预算（超时截断）")
    if isinstance(item, BaseException):
        raise A2AError("A2A 非流式响应正文读取失败（异常类型 %s）" % type(item).__name__)
    if time.monotonic() > deadline:
        raise A2AError("A2A 非流式响应正文读取超出总时间预算（超时截断）")
    return item.decode("utf-8", errors="replace") if isinstance(item, (bytes, bytearray)) else str(item)


def ask_a2a(query, context_id=None, api_key=None, timeout=DEFAULT_TIMEOUT, url=None):
    """调用 A2A 智能体，返回 (answer_text, context_id)。失败、未完成、截断一律抛 A2AError。"""
    query = (query or "").strip()
    if not query:
        raise A2AError("提问内容不能为空")
    target_url = (url or endpoint_url()).strip()
    if not is_trusted_url(target_url):
        raise A2AError("为保护 API Key，A2A 请求地址必须是 fenxianglife.com 的 HTTPS 地址（已拒绝非 HTTPS 或非受信域名）")
    timeout = min(max(float(timeout), 1), MAX_TIMEOUT)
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
        target_url,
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
        with http_opener().open(request, timeout=max(0.05, deadline - time.monotonic())) as response:
            if time.monotonic() > deadline:
                raise A2AError("A2A 响应头返回时已超出总时间预算（超时截断）")
            content_type = response.headers.get("Content-Type", "")
            if "text/event-stream" not in content_type.lower():
                raw = _read_body_with_deadline(response, deadline)
                return parse_task_payload(json.loads(raw), explicit_context_id)
            return parse_sse_response(response, deadline, explicit_context_id)
    except urllib.error.HTTPError as exc:
        if exc.code == 401 or exc.code == 403:
            raise A2AError("A2A 鉴权失败（HTTP %s）：API Key 无效或未开通 A2A 权限，请到 %s 核对。" % (exc.code, APPLY_URL))
        reason = str(getattr(exc, "reason", "") or exc)
        if "redirect to untrusted origin blocked" in reason:
            raise A2AError("A2A 重定向到非受信地址已被安全策略阻止")
        raise A2AError("A2A 请求 HTTP 错误 %s" % exc.code)
    except A2AError:
        raise
    except urllib.error.URLError:
        raise A2AError("A2A 网络连接失败（不输出原始底层异常以防凭据回显）")
    except ValueError:
        raise A2AError("A2A 响应 JSON 解析失败（不回显原始报文或异常详情）")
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
    except Exception as exc:
        return "A2A 调用异常：%s" % type(exc).__name__, True, None


def send_mcp(out_bin, out_text, payload):
    raw = json.dumps(payload, ensure_ascii=False)
    if out_bin is not None:
        out_bin.write(raw.encode("utf-8") + b"\n")
        out_bin.flush()
    else:
        out_text.write(raw + "\n")
        out_text.flush()


def serve_mcp(stdin=None, stdout=None):
    """MCP stdio 循环：优先走 buffer 二进制流，固定 UTF-8 编解码，不受系统代码页影响。"""
    in_stream = stdin if stdin is not None else sys.stdin
    out_stream = stdout if stdout is not None else sys.stdout
    in_bin = getattr(in_stream, "buffer", None)
    out_bin = getattr(out_stream, "buffer", None)
    in_source = in_bin if in_bin is not None else in_stream

    for line in in_source:
        raw = line.decode("utf-8", errors="replace") if isinstance(line, (bytes, bytearray)) else str(line)
        raw = raw.strip()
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
            send_mcp(out_bin, out_stream, {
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
            send_mcp(out_bin, out_stream, {"jsonrpc": "2.0", "id": msg_id, "result": {}})
        elif method == "tools/list":
            send_mcp(out_bin, out_stream, {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            params = msg.get("params") or {}
            text, is_error, structured = call_tool(params.get("name"), params.get("arguments"))
            result = {"content": [{"type": "text", "text": text}], "isError": is_error}
            if structured is not None:
                result["structuredContent"] = structured
            send_mcp(out_bin, out_stream, {"jsonrpc": "2.0", "id": msg_id, "result": result})
        else:
            send_mcp(out_bin, out_stream, {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": "Method not found"}})


def main():
    for stream_name in ("stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8")
            except Exception:
                pass
    parser = argparse.ArgumentParser(description="粉象购物省钱管家 A2A 客户端 / MCP stdio 桥接")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("mcp", help="以 MCP stdio 服务器方式运行")
    sub.add_parser("agent-card", help="打印公开 Agent Card JSON")
    p_ask = sub.add_parser("ask", help="向 A2A 智能体提问")
    p_ask.add_argument("query", help="提问文本、商品型号、链接或淘口令")
    p_ask.add_argument("--context-id", default=None, help="可选多轮会话 contextId")
    p_ask.add_argument("--api-key", default=None, help="A2A API Key（默认读 FENXIANG_A2A_API_KEY，不要写进脚本）")
    p_ask.add_argument("--url", default=None, help="A2A JSON-RPC 端点地址（仅允许 fenxianglife.com HTTPS）")
    p_ask.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT, help="总超时秒数（1~300）")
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
