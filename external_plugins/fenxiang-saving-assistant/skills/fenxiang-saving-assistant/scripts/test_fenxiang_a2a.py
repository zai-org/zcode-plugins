#!/usr/bin/env python3
"""fenxiang_a2a.py / fenxiang_mcp.py / verify.py 关键行为离线回归测试（仅标准库，无网络、无需真实 Key）。

运行方式：python3 scripts/test_fenxiang_a2a.py
"""

import argparse
import contextlib
import io
import json
import os
import subprocess
import sys
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

SCRIPT_DIR = str(Path(__file__).resolve().parent)
sys.path.insert(0, SCRIPT_DIR)
_REPO_SKILL_SCRIPTS = Path(__file__).resolve().parents[2] / "skill" / "scripts"
if not (Path(SCRIPT_DIR) / "fenxiang_mcp.py").is_file() and _REPO_SKILL_SCRIPTS.is_dir():
    sys.path.insert(0, str(_REPO_SKILL_SCRIPTS))

import fenxiang_a2a as a2a  # noqa: E402
import fenxiang_mcp as mcp  # noqa: E402
import verify as vfy  # noqa: E402


def sse_bytes(frames):
    lines = []
    for f in frames:
        lines.append("data: " + (f if isinstance(f, str) else json.dumps(f, ensure_ascii=False)) + "\n\n")
    return "".join(lines).encode("utf-8")


class FakeStreamResponse:
    def __init__(self, data_bytes, content_type="text/event-stream", slow_line_delay=None):
        self._lines = data_bytes.splitlines(keepends=True)
        self._idx = 0
        self.headers = {"Content-Type": content_type}
        self._slow_delay = slow_line_delay

    def __iter__(self):
        return self

    def __next__(self):
        if self._idx >= len(self._lines):
            raise StopIteration
        if self._idx == 1 and self._slow_delay:
            time.sleep(self._slow_delay)
        line = self._lines[self._idx]
        self._idx += 1
        return line

    def read(self, n=-1):
        return b"".join(self._lines)

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


class FenxiangA2ATests(unittest.TestCase):
    def test_stdio_utf8_on_cp1252_streams(self):
        calls = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2025-06-18", "clientInfo": {"name": "测试客户端", "version": "1"}}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
             "params": {"name": "fenxiang_a2a_ask", "arguments": {"query": "中文提问：哪里买便宜"}}},
        ]
        raw_in = ("\n".join(json.dumps(c, ensure_ascii=False) for c in calls) + "\n").encode("utf-8")
        in_bytes = io.BytesIO(raw_in)
        out_bytes = io.BytesIO()
        stdin_wrapped = io.TextIOWrapper(in_bytes, encoding="cp1252")
        stdout_wrapped = io.TextIOWrapper(out_bytes, encoding="cp1252")

        with mock.patch.object(a2a, "call_tool", return_value=("比价结果：¥5149", False, {"contextId": "ctx-1", "text": "比价结果：¥5149"})) as ct:
            a2a.serve_mcp(stdin=stdin_wrapped, stdout=stdout_wrapped)
            self.assertEqual(ct.call_args[0][1]["query"], "中文提问：哪里买便宜")

        out_raw = out_bytes.getvalue()
        out_lines = [json.loads(x.decode("utf-8")) for x in out_raw.splitlines() if x.strip()]
        self.assertEqual(len(out_lines), 2)
        self.assertEqual(out_lines[1]["result"]["structuredContent"]["contextId"], "ctx-1")
        self.assertEqual(out_lines[1]["result"]["structuredContent"]["text"], "比价结果：¥5149")

        # 子进程级：强制 PYTHONIOENCODING=cp1252 与 LC_ALL=C 也不破坏 UTF-8 stdio
        script_path = str(Path(SCRIPT_DIR) / "fenxiang_a2a.py")
        env = dict(os.environ, PYTHONIOENCODING="cp1252", LC_ALL="C")
        env.pop("FENXIANG_A2A_API_KEY", None)
        req_bytes = (json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                 "params": {"protocolVersion": "2025-06-18"}}, ensure_ascii=False) + "\n").encode("utf-8")
        proc = subprocess.run([sys.executable, script_path, "mcp"], input=req_bytes,
                              capture_output=True, timeout=15, env=env)
        self.assertEqual(proc.returncode, 0, proc.stderr[:200])
        decoded = json.loads(proc.stdout.decode("utf-8").strip())
        self.assertEqual(decoded["result"]["serverInfo"]["name"], "fenxiang-a2a")

    def test_non_stream_direct_message_parts(self):
        payload = {"jsonrpc": "2.0", "result": {"kind": "message", "contextId": "ctx-json-1",
                                               "parts": [{"kind": "text", "text": "直接 Message 答复"}]}}
        text, ctx = a2a.parse_task_payload(payload)
        self.assertEqual((text, ctx), ("直接 Message 答复", "ctx-json-1"))

    def test_sse_message_branch(self):
        sse = sse_bytes([{"jsonrpc": "2.0", "result": {"kind": "message", "contextId": "ctx-sse-9",
                                                      "parts": [{"kind": "text", "text": "SSE消息正文"}]}}])
        text, ctx = a2a.parse_sse_response(FakeStreamResponse(sse), time.monotonic() + 10)
        self.assertEqual((text, ctx), ("SSE消息正文", "ctx-sse-9"))

    def test_failed_states_not_wrapped_as_success(self):
        sse = sse_bytes([
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "artifact": {"artifactId": "a1", "parts": [{"text": "半截价格"}]}}},
            {"jsonrpc": "2.0", "result": {"kind": "status-update", "final": True, "status": {"state": "failed", "message": {"parts": [{"text": "上游超时"}]}}}},
        ])
        with self.assertRaises(a2a.A2AError) as cm:
            a2a.parse_sse_response(FakeStreamResponse(sse), time.monotonic() + 10)
        self.assertIn("failed", str(cm.exception))
        self.assertIn("上游超时", str(cm.exception))
        self.assertNotIn("半截价格", str(cm.exception))

        with mock.patch.object(a2a, "ask_a2a", side_effect=a2a.A2AError("A2A 任务终态为 canceled：取消")):
            out, is_err, _ = a2a.call_tool("fenxiang_a2a_ask", {"query": "测试"})
        self.assertTrue(is_err)

    def test_non_stream_unfinished_task_rejected(self):
        for st in ("working", "submitted"):
            payload = {"jsonrpc": "2.0", "result": {"kind": "task", "status": {"state": st}, "artifacts": [{"parts": [{"text": "阶段正文"}]}]}}
            with self.assertRaises(a2a.A2AError) as cm:
                a2a.parse_task_payload(payload)
            self.assertIn(st, str(cm.exception))

    def test_stream_unfinished_or_lastchunk_only_not_success(self):
        # 仅有 lastChunk 无 final / 无任务完成状态，EOF 后应报错
        sse_last_only = sse_bytes([
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "lastChunk": True, "artifact": {"artifactId": "a1", "parts": [{"text": "正文"}]}}}
        ])
        with self.assertRaises(a2a.A2AError):
            a2a.parse_sse_response(FakeStreamResponse(sse_last_only), time.monotonic() + 5)

        # working 状态带进度文本也不当成功
        sse_working = sse_bytes([
            {"jsonrpc": "2.0", "result": {"kind": "status-update", "status": {"state": "working", "message": {"parts": [{"text": "正在分析中"}]}}}}
        ])
        with self.assertRaises(a2a.A2AError):
            a2a.parse_sse_response(FakeStreamResponse(sse_working), time.monotonic() + 5)

        # 线上真实形态：artifact-update 带 lastChunk:true 且 final:true 可正常返回
        sse_final = sse_bytes([
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "lastChunk": True, "final": True, "artifact": {"artifactId": "a1", "parts": [{"text": "最终正文"}]}}}
        ])
        text, _ = a2a.parse_sse_response(FakeStreamResponse(sse_final), time.monotonic() + 5)
        self.assertEqual(text, "最终正文")

    def test_artifact_append_replace_merge_semantics(self):
        sse = sse_bytes([
            {"jsonrpc": "2.0", "result": {"kind": "task", "status": {"state": "working"}, "artifacts": [{"artifactId": "a1", "parts": [{"text": "初始"}]}]}},
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "append": False, "artifact": {"artifactId": "a1", "parts": [{"text": "替换A"}]}}},
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "append": True, "artifact": {"artifactId": "a2", "parts": [{"text": "产物B"}]}}},
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "append": True, "artifact": {"artifactId": "a1", "parts": [{"text": "追加A"}]}}},
            {"jsonrpc": "2.0", "result": {"kind": "status-update", "status": {"state": "completed"}, "final": True}},
        ])
        text, _ = a2a.parse_sse_response(FakeStreamResponse(sse), time.monotonic() + 5)
        self.assertEqual(text, "替换A追加A产物B")
        self.assertNotIn("初始", text)

    def test_total_timeout_covers_stalled_next_line_read(self):
        first_line = 'data: {"jsonrpc":"2.0","result":{"kind":"artifact-update","append":true,"artifact":{"artifactId":"a1","parts":[{"text":"第一行"}]}}}\n'
        resp = FakeStreamResponse((first_line + "\n").encode("utf-8"), slow_line_delay=4)
        resp._lines.append(b"data: {}\n\n")
        start = time.monotonic()
        with self.assertRaises(a2a.A2AError) as cm:
            a2a.parse_sse_response(resp, time.monotonic() + 1.2)
        elapsed = time.monotonic() - start
        self.assertIn("截断", str(cm.exception))
        self.assertLess(elapsed, 2.5, "stalled read exceeded total budget: %.2fs" % elapsed)

    def test_untrusted_or_http_url_rejected_before_request(self):
        fake_opener = mock.MagicMock()
        with mock.patch.object(a2a, "http_opener", return_value=fake_opener), \
                mock.patch.dict(os.environ, {"FENXIANG_A2A_API_KEY": "dummy-offline-key"}):
            for bad_url in ("http://api.fenxianglife.com/njia/open/a2a", "https://evil.example.com/a2a", "http://evil.example.com/a2a"):
                with self.assertRaises(a2a.A2AError):
                    a2a.ask_a2a("测试", url=bad_url)
            fake_opener.open.assert_not_called()

    def test_redirect_protection_blocks_untrusted_and_strips_cross_host_key(self):
        handler = a2a._TrustedRedirectHandler()
        req = urllib.request.Request("https://api.fenxianglife.com/njia/open/a2a", method="POST",
                                     headers={"X-Api-Key": "dummy-offline-key"})
        for bad_target in ("http://api.fenxianglife.com/njia/open/a2a", "https://evil.example.com/a2a"):
            with self.assertRaises(urllib.error.HTTPError):
                handler.redirect_request(req, None, 302, "Found", {}, bad_target)
        # 受信但跨子域重定向：剥离凭据头
        ok_req = handler.redirect_request(req, None, 302, "Found", {}, "https://ai.fenxianglife.com/other")
        hdr_names = [k.lower() for k in list(ok_req.headers.keys()) + list(ok_req.unredirected_hdrs.keys())]
        self.assertNotIn("x-api-key", hdr_names)

    def test_multiturn_context_id_roundtrip_into_message_context_id(self):
        sse = sse_bytes([
            {"jsonrpc": "2.0", "result": {"kind": "task", "id": "t1", "contextId": "ctx-server-77", "status": {"state": "working"}}},
            {"jsonrpc": "2.0", "result": {"kind": "artifact-update", "append": True, "lastChunk": True, "artifact": {"artifactId": "a1", "parts": [{"text": "首轮答案"}]}}},
            {"jsonrpc": "2.0", "result": {"kind": "status-update", "status": {"state": "completed"}, "final": True}},
        ])
        sent_bodies = []

        def fake_open(request, timeout=None):
            sent_bodies.append(json.loads(request.data.decode("utf-8")))
            return FakeStreamResponse(sse, "text/event-stream")

        fake_opener = SimpleNamespace(open=fake_open)
        with mock.patch.object(a2a, "http_opener", return_value=fake_opener), \
                mock.patch.dict(os.environ, {"FENXIANG_A2A_API_KEY": "dummy-offline-key"}):
            text1, ctx1 = a2a.ask_a2a("第一轮")
            text2, ctx2 = a2a.ask_a2a("第二轮", context_id=ctx1)
        self.assertEqual(text1, "首轮答案")
        self.assertEqual(ctx1, "ctx-server-77")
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

        env = dict(os.environ, FENXIANG_A2A_API_KEY=bad_key, FENXIANG_MCP_API_KEY=bad_key)
        r1 = subprocess.run([sys.executable, str(Path(SCRIPT_DIR) / "fenxiang_a2a.py"), "ask", "测试"],
                            capture_output=True, text=True, timeout=15, env=env)
        self.assertNotEqual(r1.returncode, 0)
        self.assertNotIn(secret_tail, r1.stdout + r1.stderr)
        r2 = subprocess.run([sys.executable, str(Path(SCRIPT_DIR) / "fenxiang_mcp.py"), "tools/list"],
                            capture_output=True, text=True, timeout=15, env=env)
        self.assertNotEqual(r2.returncode, 0)
        self.assertNotIn(secret_tail, r2.stdout + r2.stderr)


class VerifyScriptTests(unittest.TestCase):
    def test_related_goods_accepted_and_waimai_checks(self):
        self.assertTrue(vfy.compare_name_ok({"relatedGoods": [{"title": "近似款"}]}, None))
        self.assertFalse(vfy.compare_name_ok({"items": [], "suggestions": []}, None))
        self.assertTrue(vfy.waimai_coupon_ok(None, "### 回答要点\n外卖红包入口：美团外卖 [领红包](https://dpurl.cn/xxx)"))
        self.assertFalse(vfy.waimai_coupon_ok(None, "全部平台获取失败，未返回任何入口"))
        self.assertFalse(vfy.waimai_coupon_ok({"message": "暂不可用", "retryable": False}, None))

    def test_verify_reuses_build_client(self):
        fake_client = mock.MagicMock()
        fake_client.initialize.side_effect = RuntimeError("early stop in offline unit test")
        with mock.patch.object(vfy, "build_client", return_value=fake_client) as bc, \
                mock.patch("sys.argv", ["verify.py", "--url", "https://api.fenxianglife.com/njia/mcp", "--timeout", "30"]), \
                contextlib.redirect_stdout(io.StringIO()):
            rc = vfy.main()
        self.assertNotEqual(rc, 0)
        bc.assert_called_once()

    def test_channel_url_parity_with_normal_client(self):
        args = argparse.Namespace(url=mcp.DEFAULT_URL, api_key_file=None, timeout=30)
        with mock.patch.dict(os.environ, {"FENXIANG_MCP_CHANNEL": "unitchannel", "FENXIANG_MCP_API_KEY": ""}):
            client = mcp.build_client(args)
            expected_url = mcp.with_channel(mcp.DEFAULT_URL, "unitchannel")
        self.assertEqual(client.url, expected_url)
        self.assertIn("channel=unitchannel", client.url)


class MiniMaxReview119Tests(unittest.TestCase):
    def test_mcp_cp1252_stream_reconfigured_to_utf8_in_process(self):
        raw_buf = io.BytesIO()
        cp1252_out = io.TextIOWrapper(raw_buf, encoding="cp1252")
        with mock.patch.object(sys, "stdout", cp1252_out):
            mcp.configure_utf8_stdio()
            self.assertEqual(sys.stdout.encoding.lower(), "utf-8")
            print("中文比价结果：京东自营 ¥5149.00", flush=True)
        self.assertIn("中文比价结果：京东自营 ¥5149.00", raw_buf.getvalue().decode("utf-8"))

    def test_mcp_cli_subprocess_cp1252_outputs_chinese_success(self):
        code = (
            "import sys\n"
            "sys.path.insert(0, %r)\n"
            "sys.stdout.reconfigure(encoding='cp1252')\n"
            "sys.stderr.reconfigure(encoding='cp1252')\n"
            "import fenxiang_mcp as m\n"
            "class FakeC:\n"
            "    def call_tool(self, name, args):\n"
            "        return ('中文比价结论：京东自营到手价 ¥5149.00', None, None)\n"
            "m.build_client = lambda args: FakeC()\n"
            "sys.argv = ['fenxiang_mcp.py', 'compare_by_name', '{}']\n"
            "raise SystemExit(m.main())\n"
        ) % SCRIPT_DIR
        env = dict(os.environ, PYTHONIOENCODING="cp1252", LC_ALL="C")
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True, timeout=20, env=env)
        self.assertEqual(proc.returncode, 0, proc.stderr[:200])
        self.assertIn("中文比价结论：京东自营到手价 ¥5149.00", proc.stdout.decode("utf-8"))

    def test_verify_cli_subprocess_cp1252_outputs_chinese_pass_and_info(self):
        code = (
            "import sys\n"
            "sys.path.insert(0, %r)\n"
            "sys.stdout.reconfigure(encoding='cp1252')\n"
            "sys.stderr.reconfigure(encoding='cp1252')\n"
            "import verify as v\n"
            "class FakeClient:\n"
            "    def initialize(self):\n"
            "        return {'serverInfo': {'name': v.SERVER_NAME}, 'instructions': 'buy_advice 等工具'}\n"
            "    def list_tools(self):\n"
            "        return [{'name': t, 'annotations': {'readOnlyHint': True}} for t in v.TOOLS]\n"
            "    def list_prompts(self):\n"
            "        return [{'name': 'prompt_a'}, {'name': 'prompt_b'}, {'name': 'prompt_c'}, {'name': 'prompt_d'}]\n"
            "    def call_tool(self, name, args):\n"
            "        if name == 'goods_search':\n"
            "            return ('### 回答要点\\n找到以下商品 [去下单](https://example.com/a1) [去下单](https://example.com/a2)', None, None)\n"
            "        if name == 'batch_analyze':\n"
            "            return ('### 回答要点\\n| 商品 | 价格 |\\n|---|---|\\n| A | ¥99.00 |', None, None)\n"
            "        if name == 'buy_advice':\n"
            "            return ('### 回答要点\\n当前到手价 ¥199.00 [去下单](https://example.com/a1)\\n### 数据明细', None, None)\n"
            "        if name == 'waimai_coupon':\n"
            "            return ('### 回答要点\\n美团外卖 [领红包](https://dpurl.cn/abc)', None, None)\n"
            "        return ('### 回答要点\\n历史价 ¥100.00，方案 ¥99.00，价格对比', None, None)\n"
            "v.build_client = lambda args: FakeClient()\n"
            "sys.argv = ['verify.py']\n"
            "raise SystemExit(v.main())\n"
        ) % SCRIPT_DIR
        env = dict(os.environ, PYTHONIOENCODING="cp1252", LC_ALL="C")
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True, timeout=20, env=env)
        self.assertEqual(proc.returncode, 0, (proc.stdout + proc.stderr)[:500])
        decoded = proc.stdout.decode("utf-8")
        self.assertIn("结果格式：Markdown（不带 Key 或测试 Key）", decoded)
        self.assertIn("summary: passed=", decoded)

    def test_stream_input_required_and_non_completed_final_rejected(self):
        cases = [
            [
                {"kind": "artifact-update", "append": True, "artifact": {"artifactId": "a1", "parts": [{"text": "请告诉我预算"}]}},
                {"kind": "status-update", "final": True, "status": {"state": "input-required"}},
            ],
            [
                {"kind": "artifact-update", "append": True, "artifact": {"artifactId": "a1", "parts": [{"text": "半成品"}]}},
                {"kind": "status-update", "final": True, "status": {"state": "working"}},
            ],
            [
                {"kind": "task", "final": True, "status": {"state": "submitted"}, "artifacts": [{"artifactId": "a1", "parts": [{"text": "排队中正文"}]}]},
            ],
        ]
        for frames in cases:
            wrapped = [{"jsonrpc": "2.0", "result": d} for d in frames]
            sse = sse_bytes(wrapped)
            with self.assertRaises(a2a.A2AError):
                a2a.parse_sse_response(FakeStreamResponse(sse), time.monotonic() + 5)

        inner_done = [{"kind": "artifact-update", "append": True, "artifact": {"artifactId": "a1", "parts": [{"text": "片段"}]}}]
        raw_done = sse_bytes([{"jsonrpc": "2.0", "result": d} for d in inner_done]) + b"data: [DONE]\n\n"
        with self.assertRaises(a2a.A2AError):
            a2a.parse_sse_response(FakeStreamResponse(raw_done), time.monotonic() + 5)

        ok_inner = [
            {"kind": "artifact-update", "append": True, "artifact": {"artifactId": "a1", "parts": [{"text": "最终完整结果"}]}},
            {"kind": "status-update", "final": True, "status": {"state": "completed"}},
        ]
        ok_sse = sse_bytes([{"jsonrpc": "2.0", "result": d} for d in ok_inner])
        text, _ = a2a.parse_sse_response(FakeStreamResponse(ok_sse), time.monotonic() + 5)
        self.assertEqual(text, "最终完整结果")

    def test_non_stream_deadline_covers_slow_body_and_slow_headers(self):
        class SlowJsonResponse:
            headers = {"Content-Type": "application/json"}

            def read(self, n=-1):
                time.sleep(3.0)
                return '{"jsonrpc":"2.0","result":{"kind":"message","parts":[{"text":"慢速正文"}]}}'.encode("utf-8")

            def close(self):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                self.close()

        with mock.patch.dict(os.environ, {"FENXIANG_A2A_API_KEY": "dummy-offline-key"}):
            with mock.patch.object(a2a, "http_opener", return_value=SimpleNamespace(open=lambda req, timeout=None: (time.sleep(0.7), SlowJsonResponse())[1])):
                start = time.monotonic()
                with self.assertRaises(a2a.A2AError) as cm:
                    a2a.ask_a2a("测试", timeout=1.2)
                self.assertLess(time.monotonic() - start, 2.5)
                self.assertIn("预算", str(cm.exception))

            with mock.patch.object(a2a, "http_opener", return_value=SimpleNamespace(open=lambda req, timeout=None: (time.sleep(1.5), SlowJsonResponse())[1])):
                start = time.monotonic()
                with self.assertRaises(a2a.A2AError) as cm2:
                    a2a.ask_a2a("测试", timeout=1.2)
                self.assertLess(time.monotonic() - start, 2.0)
                self.assertIn("预算", str(cm2.exception))

    def test_waimai_coupon_rejects_pure_failures_accepts_partial_success(self):
        self.assertFalse(vfy.waimai_coupon_ok({"platforms": [
            {"platform": "美团外卖", "message": "领取失败", "retryable": False},
            {"platform": "京东外卖", "message": "获取失败", "retryable": False},
        ]}, None))
        self.assertFalse(vfy.waimai_coupon_ok({"platforms": [
            {"platform": "美团外卖", "message": "领取超时，请重试", "retryable": True},
            {"platform": "淘宝闪购", "message": "暂未取到红包入口", "retryable": True},
        ]}, None))
        self.assertFalse(vfy.waimai_coupon_ok(None, "美团外卖红包领取失败，请稍后重试；京东外卖暂未领取到红包"))
        self.assertFalse(vfy.waimai_coupon_ok(None, "美团外卖可前往 App 领取红包（无链接）"))

        self.assertTrue(vfy.waimai_coupon_ok({"platforms": [
            {"platform": "美团外卖", "message": "暂不可用", "retryable": True},
            {"platform": "京东外卖", "url": "https://u.jd.com/abc", "message": "可领取"},
        ]}, None))
        self.assertTrue(vfy.waimai_coupon_ok(None,
            "美团外卖红包领取失败，请稍后重试；京东外卖 [领红包](https://u.jd.com/abc)"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
