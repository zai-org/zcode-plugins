#!/usr/bin/env python3
"""fenxiang_a2a.py 与 fenxiang_mcp.py 凭据边界的离线回归测试（仅用标准库，不访问网络、不需要真实 Key）。

运行方式（在包内任意目录均可）：
  python3 scripts/test_fenxiang_a2a.py
"""

import io
import json
import os
import subprocess
import sys
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

SCRIPT_DIR = str(Path(__file__).resolve().parent)
sys.path.insert(0, SCRIPT_DIR)
_REPO_SKILL_SCRIPTS = Path(__file__).resolve().parents[2] / "skill" / "scripts"
if not (Path(SCRIPT_DIR) / "fenxiang_mcp.py").is_file() and _REPO_SKILL_SCRIPTS.is_dir():
    sys.path.insert(0, str(_REPO_SKILL_SCRIPTS))

import fenxiang_a2a as a2a  # noqa: E402
import fenxiang_mcp as mcp  # noqa: E402


class FakeHttpResponse(io.BytesIO):
    def __init__(self, payload_bytes, content_type):
        super().__init__(payload_bytes)
        self.headers = {"Content-Type": content_type}
        self.status = 200

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


class FenxiangA2ATests(unittest.TestCase):
    def test_non_stream_direct_message_parts(self):
        payload = {
            "jsonrpc": "2.0",
            "id": "1",
            "result": {"kind": "message", "contextId": "ctx-json-1",
                       "parts": [{"kind": "text", "text": "直接 Message 答复"}]},
        }
        text, ctx = a2a.parse_task_payload(payload)
        self.assertEqual(text, "直接 Message 答复")
        self.assertEqual(ctx, "ctx-json-1")

    def test_sse_message_branch_and_done(self):
        sse = (
            'data: {"jsonrpc":"2.0","result":{"kind":"message","contextId":"ctx-sse-9","parts":[{"kind":"text","text":"SSE消息正文"}]}}\n\n'
            "data: [DONE]\n\n"
        ).encode("utf-8")
        text, ctx = a2a.parse_sse_response(io.BytesIO(sse), 10 ** 9)
        self.assertEqual(text, "SSE消息正文")
        self.assertEqual(ctx, "ctx-sse-9")

    def test_failed_state_not_wrapped_as_success(self):
        sse = (
            'data: {"jsonrpc":"2.0","result":{"kind":"artifact-update","contextId":"ctx-f","artifact":{"parts":[{"text":"半截价格"}]}}}\n\n'
            'data: {"jsonrpc":"2.0","result":{"kind":"status-update","final":true,"status":{"state":"failed","message":{"parts":[{"text":"上游超时"}]}}}}\n\n'
        ).encode("utf-8")
        with self.assertRaises(a2a.A2AError) as cm:
            a2a.parse_sse_response(io.BytesIO(sse), 10 ** 9)
        self.assertIn("failed", str(cm.exception))
        self.assertIn("上游超时", str(cm.exception))
        self.assertNotIn("半截价格", str(cm.exception))

        with mock.patch.object(a2a, "ask_a2a", side_effect=a2a.A2AError("A2A 任务终态为 canceled：用户取消")):
            out, is_err, _ = a2a.call_tool("fenxiang_a2a_ask", {"query": "测试"})
        self.assertTrue(is_err)
        self.assertIn("canceled", out)

    def test_truncated_stream_rejected(self):
        sse = 'data: {"jsonrpc":"2.0","result":{"kind":"artifact-update","artifact":{"parts":[{"text":"未完成片段"}]}}}\n\n'.encode("utf-8")
        with self.assertRaises(a2a.A2AError):
            a2a.parse_sse_response(io.BytesIO(sse), 10 ** 9)

    def test_multiturn_context_id_roundtrip_into_message_context_id(self):
        sse = (
            'data: {"jsonrpc":"2.0","result":{"kind":"task","id":"t1","contextId":"ctx-server-77","status":{"state":"completed"}}}\n\n'
            'data: {"jsonrpc":"2.0","result":{"kind":"artifact-update","lastChunk":true,"final":true,"artifact":{"parts":[{"kind":"text","text":"首轮答案"}]}}}\n\n'
            "data: [DONE]\n\n"
        ).encode("utf-8")
        sent_bodies = []

        def fake_urlopen(request, timeout=None, context=None):
            sent_bodies.append(json.loads(request.data.decode("utf-8")))
            return FakeHttpResponse(sse, "text/event-stream")

        with mock.patch.object(urllib.request, "urlopen", side_effect=fake_urlopen), \
                mock.patch.dict(os.environ, {"FENXIANG_A2A_API_KEY": "dummy-key-for-offline-test"}):
            text1, ctx1 = a2a.ask_a2a("第一轮：iPhone 17 多少钱")
            self.assertEqual(text1, "首轮答案")
            self.assertEqual(ctx1, "ctx-server-77")
            text2, ctx2 = a2a.ask_a2a("第二轮：那京东呢", context_id=ctx1)
            self.assertEqual(text2, "首轮答案")
            self.assertEqual(ctx2, "ctx-server-77")
        self.assertEqual(sent_bodies[1]["params"]["message"]["contextId"], "ctx-server-77")

    def test_crlf_api_key_rejected_without_leakage(self):
        secret_tail = "SECRETTAIL123"
        bad_key = "prefix\r\n" + secret_tail
        with self.assertRaises(a2a.A2AError) as c1:
            a2a.resolve_api_key(bad_key)
        self.assertNotIn(secret_tail, str(c1.exception))
        with self.assertRaises(mcp.McpError) as c2:
            mcp.McpClient("https://api.fenxianglife.com/njia/mcp", bad_key)
        self.assertNotIn(secret_tail, str(c2.exception))

        env = dict(os.environ)
        env["FENXIANG_A2A_API_KEY"] = bad_key
        env["FENXIANG_MCP_API_KEY"] = bad_key
        r1 = subprocess.run([sys.executable, str(Path(SCRIPT_DIR) / "fenxiang_a2a.py"), "ask", "测试"],
                            capture_output=True, text=True, timeout=15, env=env)
        self.assertNotEqual(r1.returncode, 0)
        self.assertNotIn(secret_tail, r1.stdout + r1.stderr)
        r2 = subprocess.run([sys.executable, str(Path(SCRIPT_DIR) / "fenxiang_mcp.py"), "tools/list"],
                            capture_output=True, text=True, timeout=15, env=env)
        self.assertNotEqual(r2.returncode, 0)
        self.assertNotIn(secret_tail, r2.stdout + r2.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
