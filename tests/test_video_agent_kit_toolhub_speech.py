"""video-agent-kit speech and generation through ZCode ToolHub, including daily denials.

A local fake answers like zcode-server's ToolHub gateway (docs/api_toolhub.md): every call is
``POST /api/v1/toolhub/...`` with the signed-in identity, responses are the ``{code, msg, data,
logid}`` envelope, and local audio reaches Seed ASR only as an uploaded https URL. The identity
comes from the running tool call (``official_auth.CURRENT``), as the MCP server sets it.
"""
from __future__ import annotations

import base64
import importlib.util
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

PLUGIN_MCP_DIR = Path(__file__).resolve().parents[1] / "plugins" / "video-agent-kit" / "mcp"
if str(PLUGIN_MCP_DIR) not in sys.path:
    sys.path.insert(0, str(PLUGIN_MCP_DIR))

try:
    import requests  # noqa: F401

    from ve_tools import asr, official_auth, toolhub, tts
    from ve_tools.official_auth import OfficialAuth
    from ve_tools.run_context import RunContext

    DEPS_AVAILABLE, DEPS_REASON = True, ""
except Exception as exc:  # noqa: BLE001
    DEPS_AVAILABLE, DEPS_REASON = False, f"plugin runtime deps unavailable: {exc}"

IDENTITY = {"Authorization": "Bearer jwt-1", "Bigmodel-Target-Type": "PERSONAL"}
DAILY = {"code": 3710, "msg": "套餐额度耗尽", "logid": "log-limit",
         "data": {"deny_code": "DAILY_TOOL_LIMIT_EXCEEDED", "invocation_id": "call-1"}}


def _wav(seconds: float = 0.6, rate: int = 24000) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(b"\x00\x01" * int(seconds * rate))
    return buffer.getvalue()


class _FakeToolHub(BaseHTTPRequestHandler):
    mode = "ok"
    calls: list[dict] = []
    replies: list = []

    def log_message(self, *_args):
        return

    def _reply(self, envelope: dict, status=200) -> None:
        body = json.dumps(envelope).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # noqa: N802
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        headers = {k.lower(): v for k, v in self.headers.items()}
        multipart = headers.get("content-type", "").startswith("multipart/form-data")
        type(self).calls.append({"path": self.path, "headers": headers,
                                 "json": None if multipart else json.loads(raw or b"{}"),
                                 "bytes": len(raw)})
        if "authorization" not in headers:
            self.send_response(401)
            self.end_headers()
            return
        if type(self).mode == "no_zai_account":
            self._reply({"code": 3706, "msg": "tool identity unavailable", "logid": "l-3706"})
            return
        path = self.path
        if path.endswith("/invoke") and self.replies:
            reply = self.replies.pop(0)
            if reply is not None:
                self._reply(*reply)
                return
        if path == "/api/v1/toolhub/files":
            data = {"url": "https://bucket.example/toolhub/u/clip.wav?sig=1", "expires_at": "2026-11-24T10:00:00+08:00"}
        elif path == "/api/v1/toolhub/tool/stepfun_tts/invoke":
            data = {"state": "SUCCEEDED", "output": {"audio_base64": base64.b64encode(_wav()).decode("ascii")}}
        elif path in (toolhub.PATH_ASR_SUBMIT, toolhub.PATH_MODEL3D):
            data = {"state": "SUCCEEDED", "output": {"task_id": "task-1"}}
        elif path == toolhub.PATH_MODEL3D_QUERY:
            data = {"status": "succeeded", "output": {"model_url": "https://bucket.example/model.glb"}}
        elif path == "/api/v1/toolhub/tool/seed_asr/tasks/query":
            data = {"status": "succeeded", "output": {
                "text": "你好世界",
                "utterances": [
                    {"text": "你好", "start_time": 100, "end_time": 1000, "additions": {"speaker": "1"},
                     "words": [{"text": "你好", "start_time": 100, "end_time": 1000}]},
                    {"text": "世界", "start_time": 1200, "end_time": 1900, "additions": {"speaker": "2"},
                     "words": []},
                ]}}
        else:
            self._reply({"code": 3705, "msg": "tool route not found", "logid": "l-3705"})
            return
        self._reply({"code": 0, "msg": "", "data": data, "logid": "l-ok"})


@unittest.skipUnless(DEPS_AVAILABLE, DEPS_REASON)
class ToolHubSpeechTest(unittest.TestCase):
    ENV_KEYS = ("ZCODE_BASE_URL", "VE_PROJECT_DIR", "VE_TTS_VOICE")

    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), _FakeToolHub)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        host, port = cls.server.server_address[:2]
        cls.origin = f"http://{host}:{port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        _FakeToolHub.mode, _FakeToolHub.calls, _FakeToolHub.replies = "ok", [], []
        saved = {k: os.environ.get(k) for k in self.ENV_KEYS}
        self.addCleanup(lambda: [os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
                                 for k, v in saved.items()])
        for key in self.ENV_KEYS:
            os.environ.pop(key, None)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        os.environ["VE_PROJECT_DIR"] = self.tmp.name
        os.environ["ZCODE_BASE_URL"] = self.origin
        official_auth._LATEST = None
        token = official_auth.CURRENT.set(OfficialAuth(headers=dict(IDENTITY)))
        self.addCleanup(official_auth.CURRENT.reset, token)
        self.addCleanup(setattr, official_auth, "_LATEST", None)

    def keys(self, path):
        return [c["headers"]["idempotency-key"] for c in _FakeToolHub.calls if c["path"] == path]

    def test_daily_reason_overrides_plan_message_and_transient_status(self):
        for code, status in [(3710, 200), (3711, 200), (3002, 429)]:
            with self.subTest(code=code):
                _FakeToolHub.calls = []
                _FakeToolHub.replies = [({**DAILY, "code": code}, status)]
                with self.assertRaises(toolhub.ToolHubError) as caught:
                    toolhub.invoke_with_retries(toolhub.PATH_TTS, timeout_seconds=2, sleep=self.fail)
                exc = caught.exception
                self.assertTrue(exc.is_daily_limit)
                self.assertFalse(exc.retry_same_key)
                self.assertFalse(exc.detail["recoverable"])
                self.assertIn("北京时间次日 00:00", str(exc))
                self.assertNotIn("套餐", str(exc))
                self.assertEqual(exc.code, code)
                self.assertEqual(exc.detail["invocation_id"], "call-1")
                self.assertEqual(exc.detail["logid"], "log-limit")
                self.assertEqual(len(_FakeToolHub.calls), 1)

    def test_code_alone_and_bad_data_do_not_imply_daily_limit(self):
        for fields in ({}, {"data": []}, {"data": None}, {"data": {"deny_code": "OTHER"}}, {"code": 3711}):
            _FakeToolHub.replies = [({"code": 3710, "msg": "套餐额度耗尽", **fields},)]
            with self.assertRaises(toolhub.ToolHubError) as caught:
                toolhub.invoke(toolhub.PATH_TTS, timeout_seconds=2)
            self.assertFalse(caught.exception.is_daily_limit)
            self.assertIn("套餐额度耗尽", str(caught.exception))

    def test_transient_rate_limit_and_timeout_reuse_key(self):
        _FakeToolHub.replies = [({"code": 3002}, 429)]
        post = requests.post
        keys = []

        def timeout_once(url, **kwargs):
            keys.append(kwargs["headers"]["Idempotency-Key"])
            if len(keys) == 1:
                raise requests.Timeout()
            return post(url, **kwargs)

        with patch.object(requests, "post", timeout_once):
            data, _ = toolhub.invoke_with_retries(toolhub.PATH_TTS, idempotency_key="same-key",
                                                  timeout_seconds=2, backoff_seconds=0)
        self.assertEqual(data["state"], "SUCCEEDED")
        self.assertEqual(keys, ["same-key"] * 3)

    def test_image_video_and_h3_do_not_resubmit_daily_denials(self):
        from ve_tools import creation_media, generators
        _FakeToolHub.replies = [(DAILY,)] * 3
        with self.assertRaisesRegex(toolhub.ToolHubError, "北京时间次日 00:00"):
            creation_media._seedream_image("cat", "2K", [])
        for path in (toolhub.PATH_VIDEO_SUBMIT, toolhub.PATH_H3_SUBMIT):
            with self.assertRaisesRegex(generators.ProviderError, "北京时间次日 00:00") as caught:
                generators.submit_request(path, {"query": "cat"})
            self.assertFalse(caught.exception.retry_same_key)
        self.assertEqual([c["path"] for c in _FakeToolHub.calls],
                         [toolhub.PATH_IMAGE, toolhub.PATH_VIDEO_SUBMIT, toolhub.PATH_H3_SUBMIT])

    # ── TTS ──────────────────────────────────────────────────────────────

    def test_tts_daily_denial_allows_new_key_on_manual_resubmission(self):
        ctx = RunContext()
        args = {"text": "测试配音。", "output_path": "out/line.wav", "retries": 2}
        _FakeToolHub.replies = [(DAILY,)]
        result = tts.tts_generate(args, ctx)
        self.assertEqual(result.data["error_code"], "daily_tool_limit_exceeded")
        self.assertFalse(result.data["retryable"])
        self.assertFalse(result.data["completion_unknown"])
        self.assertIn("北京时间次日 00:00", result.text)
        self.assertEqual(len(_FakeToolHub.calls), 1)
        again = tts.request_tts(args, ctx)
        self.assertFalse(again.failed, again.text)
        first, second = self.keys(toolhub.PATH_TTS)
        self.assertNotEqual(first, second)

    def test_tts_timeout_remains_unknown_after_same_key_retries(self):
        ctx = RunContext()
        with patch.object(requests, "post", side_effect=requests.Timeout) as post, patch("time.sleep"):
            result = tts.request_tts({"text": "超时。"}, ctx)
        self.assertTrue(result.data["completion_unknown"])
        self.assertEqual(post.call_count, 3)
        self.assertEqual(len({c.kwargs["headers"]["Idempotency-Key"] for c in post.call_args_list}), 1)
        state = ctx.work_dir / tts.LEDGER_DIR / "requests" / result.data["request_id"] / "state.json"
        self.assertFalse(json.loads(state.read_text())["rejected"])

    def test_tts_daily_denial_mid_text_resumes_only_unfinished_chunks(self):
        ctx = RunContext()
        a, b, c = [s * tts.CHUNK_CHARS for s in "甲乙丙"]
        args = {"text": a + b + c}
        _FakeToolHub.replies = [None, (DAILY,)]
        result = tts.request_tts(args, ctx)
        self.assertEqual(result.data["completed_chunks"], 1)
        self.assertIn("可能已计费", result.text)
        self.assertFalse(result.data["retryable"])
        self.assertEqual(len(_FakeToolHub.calls), 2)
        again = tts.request_tts(args, ctx)
        self.assertFalse(again.failed, again.text)
        self.assertAlmostEqual(again.data["duration_seconds"], 1.8)
        self.assertTrue(tts.request_tts(args, ctx).data["cache_hit"])
        self.assertEqual([x["json"]["text"] for x in _FakeToolHub.calls], [a, b, b, c])
        self.assertEqual(len(set(self.keys(toolhub.PATH_TTS))), 4)

    def test_tts_corrupted_partial_audio_never_triggers_a_fresh_submission(self):
        ctx = RunContext()
        args = {"text": "甲" * (tts.CHUNK_CHARS + 1)}
        _FakeToolHub.replies = [None, (DAILY,)]
        result = tts.request_tts(args, ctx)
        folder = ctx.work_dir / tts.LEDGER_DIR / "requests" / result.data["request_id"]
        (folder / "partial.wav").write_bytes(b"changed")
        self.assertEqual(tts.request_tts(args, ctx).data["error_code"], "partial_audio_missing_or_changed")
        self.assertEqual(len(_FakeToolHub.calls), 2)

    def test_resumed_tts_keeps_the_prefix_across_short_rate_limits(self):
        ctx = RunContext()
        a, b = "甲" * tts.CHUNK_CHARS, "乙"
        args = {"text": a + b}
        _FakeToolHub.replies = [None, (DAILY,)] + [({"code": 3002}, 429)] * 3
        self.assertTrue(tts.request_tts(args, ctx).failed)
        with patch("time.sleep"):
            self.assertTrue(tts.request_tts(args, ctx).data["retryable"])
        self.assertFalse(tts.request_tts(args, ctx).failed)
        self.assertEqual([c["json"]["text"] for c in _FakeToolHub.calls], [a] + [b] * 5)

    def test_narration_stops_queued_work_and_reports_reset(self):
        from ve_tools import narrate_tts
        ctx = RunContext()
        script = [{"seg_id": str(i), "spoken_text": "解说配音。"} for i in range(2)]
        ctx.resolve("script.json").write_text(json.dumps(script))
        _FakeToolHub.replies = [(DAILY,)]
        with patch.object(official_auth, "_LATEST", official_auth.current()), \
                patch.object(narrate_tts, "TTS_WORKERS", 1), \
                patch.dict(os.environ, {"VE_RECAP_BUDGET_DIR": self.tmp.name}):
            result = narrate_tts._synthesize_narration({"script_path": "script.json", "by_sentence": False}, ctx)
        self.assertIn("北京时间次日 00:00", result.text)
        self.assertFalse(result.data["retryable"])
        self.assertEqual(len(_FakeToolHub.calls), 1)

    def test_tts_calls_stepfun_tts_with_the_preset_voice(self):
        ctx = RunContext()
        result = tts.request_tts({"text": "测试配音。", "voice": "zixinnansheng", "output_path": "out/line.wav"}, ctx)
        self.assertFalse(result.is_error, result.text)
        self.assertGreater(result.data["duration_seconds"], 0.5)
        self.assertTrue((Path(self.tmp.name) / "out" / "line.wav").is_file())

        (call,) = _FakeToolHub.calls
        self.assertEqual(call["path"], "/api/v1/toolhub/tool/stepfun_tts/invoke")
        self.assertEqual(call["json"], {"text": "测试配音。", "voice": "zixinnansheng"})
        self.assertEqual(call["headers"]["authorization"], IDENTITY["Authorization"])
        self.assertEqual(call["headers"]["bigmodel-target-type"], "PERSONAL")
        self.assertEqual(call["headers"]["x-usage-scenario"], "video-kit")
        self.assertTrue(call["headers"].get("idempotency-key"))

        again = tts.request_tts({"text": "测试配音。", "voice": "zixinnansheng", "output_path": "out/line.wav"}, ctx)
        self.assertTrue(again.data["cache_hit"])
        self.assertEqual(len(_FakeToolHub.calls), 1)

    def test_tts_without_a_zai_account_is_identity_unavailable(self):
        _FakeToolHub.mode = "no_zai_account"
        with self.assertRaises(tts._TTSFailure) as caught:
            tts._synthesize_chunk("你好", "zixinnansheng")
        self.assertEqual(caught.exception.code, "identity_unavailable")
        self.assertTrue(caught.exception.rejected)

    def test_no_identity_sends_nothing(self):
        official_auth.CURRENT.set(None)
        self.assertFalse(tts.tts_status()["available"])
        self.assertFalse(asr.asr_status()["available"])
        self.assertEqual(_FakeToolHub.calls, [])

    # ── ASR ──────────────────────────────────────────────────────────────

    def test_asr_daily_denial_skips_polling_then_resubmits_with_new_key(self):
        source = Path(self.tmp.name) / "clip.wav"
        source.write_bytes(_wav(rate=16000))
        _FakeToolHub.replies = [(DAILY,)]

        def transcribe():
            return asr.asr_transcribe_payload(source, source.parent / "work", language="zh",
                                               timeout_seconds=60, poll_interval_seconds=0, started=0)

        result = transcribe()
        self.assertFalse(result.data["recoverable"])
        self.assertEqual(result.data["deny_code"], "DAILY_TOOL_LIMIT_EXCEEDED")
        self.assertEqual(result.data["invocation_id"], "call-1")
        self.assertEqual(result.data["logid"], "log-limit")
        self.assertIn("北京时间次日 00:00", result.text)
        self.assertEqual([c["path"] for c in _FakeToolHub.calls], [toolhub.PATH_FILES, toolhub.PATH_ASR_SUBMIT])
        with patch.object(asr, "MIN_POLL_INTERVAL_SECONDS", 0):
            self.assertIsInstance(transcribe(), tuple)
        self.assertEqual(_FakeToolHub.calls[-1]["json"], {"task_id": "task-1"})
        first, second = self.keys(toolhub.PATH_ASR_SUBMIT)
        self.assertNotEqual(first, second)

    def test_asr_uploads_then_submits_the_url_and_polls_seed_asr(self):
        source = Path(self.tmp.name) / "clip.wav"
        source.write_bytes(_wav(seconds=2.0, rate=16000))
        with patch.object(asr, "MIN_POLL_INTERVAL_SECONDS", 0.0):
            got = asr.asr_transcribe_payload(source, Path(self.tmp.name) / "work", language="zh",
                                             timeout_seconds=60, poll_interval_seconds=0.0, started=0.0)
        self.assertIsInstance(got, tuple, getattr(got, "text", got))
        payload, asr_audio = got
        self.assertEqual(asr_audio, source)  # a small wav uploads as-is

        paths = [c["path"] for c in _FakeToolHub.calls]
        self.assertEqual(paths, ["/api/v1/toolhub/files", "/api/v1/toolhub/tool/seed_asr/invoke",
                                 "/api/v1/toolhub/tool/seed_asr/tasks/query"])
        self.assertGreaterEqual(_FakeToolHub.calls[0]["bytes"], source.stat().st_size)
        self.assertEqual(_FakeToolHub.calls[1]["json"],
                         {"audio": "https://bucket.example/toolhub/u/clip.wav?sig=1", "format": "wav"})
        self.assertTrue(_FakeToolHub.calls[1]["headers"].get("idempotency-key"))
        self.assertEqual(_FakeToolHub.calls[2]["json"], {"task_id": "task-1"})

        self.assertEqual(payload["provider"], "asr")
        self.assertEqual([s["text"] for s in payload["segments"]], ["你好", "世界"])
        self.assertEqual((payload["segments"][0]["start"], payload["segments"][0]["end"]), (0.1, 1.0))
        self.assertTrue(payload["speaker_labels"])
        self.assertEqual(payload["asr_audio_sha256"], payload["source_video_sha256"])

    @unittest.skipUnless(importlib.util.find_spec("jsonschema"), "3D schema validation needs jsonschema")
    def test_model3d_daily_denial_resolves_new_and_replayed_submissions(self):
        from ve_tools import model3d
        ctx = RunContext()
        ctx.resolve("ref.png").write_bytes(b"image")
        model = ctx.resolve("model.glb")
        model.write_bytes(b"glTF")
        for replay in (False, True):
            with self.subTest(replay=replay), patch.object(model3d, "_download", return_value=model):
                name = "replay" if replay else "new"
                args = {"operation": "generate", "output_name": name, "image": "ref.png"}
                _FakeToolHub.calls = []
                if replay:
                    # Exhaust the same-key retry budget, leaving a real submit_unknown record.
                    _FakeToolHub.replies = [({"code": 2007},)] * 3
                    with patch.object(model3d, "SUBMIT_REPLAYS", 0), patch("time.sleep"):
                        pending = model3d.model3d_generate(args, ctx)
                    self.assertEqual(pending.data["error"], "submit_unknown", pending.text)
                    old_key = model3d._requests(ctx)[name]["idempotency_key"]
                    self.assertEqual(self.keys(toolhub.PATH_MODEL3D), [old_key] * 3)
                    _FakeToolHub.calls = []

                _FakeToolHub.replies = [(DAILY,)]
                result = model3d.model3d_generate(args, ctx)
                self.assertEqual(result.data["error"], "daily_tool_limit_exceeded", result.text)
                self.assertIn("北京时间次日 00:00", result.text)
                self.assertNotIn(name, model3d._requests(ctx))
                denied, = self.keys(toolhub.PATH_MODEL3D)
                if replay:
                    self.assertEqual(denied, old_key)
                    self.assertEqual([c["path"] for c in _FakeToolHub.calls], [toolhub.PATH_MODEL3D])
                recovered = model3d.model3d_generate(args, ctx)
                self.assertFalse(recovered.failed, recovered.text)
                self.assertEqual(recovered.data["task_id"], "task-1")
                self.assertTrue(model3d.model3d_generate(args, ctx).data["reused"])
                # A refused forced replacement must keep the existing successful artifact.
                _FakeToolHub.replies = [(DAILY,)]
                self.assertTrue(model3d.model3d_generate({**args, "force": True}, ctx).failed)
                self.assertTrue(model3d.model3d_generate(args, ctx).data["reused"])
                self.assertEqual(len(set(self.keys(toolhub.PATH_MODEL3D))), 3)

                # An already known task id takes precedence over a stale unresolved status.
                record = model3d._requests(ctx)[name]
                model3d._save_record(ctx, name, {**record, "status": "submit_unknown"})
                _FakeToolHub.calls = []
                self.assertFalse(model3d.model3d_generate(args, ctx).failed)
                self.assertEqual([c["path"] for c in _FakeToolHub.calls], [toolhub.PATH_MODEL3D_QUERY])


if __name__ == "__main__":
    unittest.main()
