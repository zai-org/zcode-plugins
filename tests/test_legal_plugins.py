"""Legal domain plugin and its seven domestic ToolHub data source plugins."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PLUGINS = ROOT / "plugins"

DATA_SOURCES = {
    "yuandian": {
        "law": "yuandian_mcp/law",
        "case": "yuandian_mcp/case",
    },
    "pkulaw": {
        "law-search": "pkulaw_mcp/mcp-law-search-service",
        "law-keyword": "pkulaw_mcp/mcp-law",
        "articles": "pkulaw_mcp/mcp-fatiao",
        "case-search": "pkulaw_mcp/mcp-case-search-service",
        "case-keyword": "pkulaw_mcp/mcp-case",
        "law-citations": "pkulaw_mcp/law_recognition",
        "case-numbers": "pkulaw_mcp/case_number_recognition",
        "citation-check": "pkulaw_mcp/pku_citation_validator",
        "citation-links": "pkulaw_mcp/add-doc-link",
    },
    "fatianshi": {
        "templates": "fatianshi_mcp/template",
    },
    "jianwei": {
        "jianwei": "jianwei_mcp/default",
    },
    "tianyancha": {
        "tianyancha": "tianyancha_mcp/mcp",
    },
    "mozlen": {
        "mozlen": "mozlen_mcp/default",
    },
    "zhihuiya": {
        "patent-dispute": "zhihuiya_mcp/patent-dispute",
        "patent-value": "zhihuiya_mcp/patent-value",
        "patent-analysis": "zhihuiya_mcp/patent-analysis",
        "patent-mining": "zhihuiya_mcp/patent-mining",
        "patent-briefing": "zhihuiya_mcp/patent-briefing",
        "patent-landscape": "zhihuiya_mcp/patent-landscape",
        "patent-visual": "zhihuiya_mcp/patent-visual",
        "intangible-assets": "zhihuiya_mcp/intangible-assets",
        "document-processing": "zhihuiya_mcp/document-processing",
        "patsnap-analytics": "zhihuiya_mcp/patsnap-analytics",
        "patsnap-web-search": "zhihuiya_mcp/patsnap-web-search",
        "patsnap-workspace": "zhihuiya_mcp/patsnap-workspace",
        "landscape-projects": "zhihuiya_mcp/landscape-projects",
        "s-telecom-mcp-tools": "zhihuiya_mcp/s-telecom-mcp-tools",
    },
}

OVERSEAS_SERVERS = {
    "legal-us-federal",
    "legal-eu-official",
    "legal-jp-egov",
    "legal-hk-official",
}

URL_PREFIX = "${ZCODE_BASE_URL}/api/v1/toolhub/mcp/"
ZCODE_AUTH = {"type": "zcode_official", "provider": "jwt_token"}


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


class LegalPluginsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.entries = {
            entry["name"]: entry
            for entry in load_json(ROOT / "marketplace.json")["plugins"]
        }

    def test_legal_family_sits_in_its_own_store_category(self) -> None:
        # 商店按 marketplace.json 的 category 分组；法律这一套独占「法律」页签，
        # 与金融共用的 jianwei / tianyancha 仍留在金融（一个插件只有一个分类）。
        for name in ("legal", "yuandian", "pkulaw", "fatianshi", "zhihuiya", "mozlen"):
            with self.subTest(plugin=name):
                self.assertEqual(self.entries[name]["category"], "legal")
        for name in ("jianwei", "tianyancha"):
            with self.subTest(plugin=name):
                self.assertEqual(self.entries[name]["category"], "finance")

    def test_domestic_data_sources_use_standard_toolhub_paths_and_cn_metadata(self) -> None:
        for name, expected in DATA_SOURCES.items():
            with self.subTest(plugin=name):
                root = PLUGINS / name
                manifest = load_json(root / ".zcode-plugin/plugin.json")
                entry = self.entries[name]
                servers = load_json(root / ".mcp.json")["mcpServers"]
                self.assertEqual(set(servers), set(expected))
                self.assertTrue(manifest.get("requiresPaidPlan"))
                self.assertTrue(entry.get("requiresPaidPlan"))
                if name != "tianyancha":
                    self.assertEqual(entry.get("regions"), ["cn"])
                    self.assertTrue(entry.get("icon", "").endswith(f"/{name}/icon.png"))
                for key, route in expected.items():
                    self.assertEqual(
                        servers[key],
                        {
                            "type": "http", "url": URL_PREFIX + route, "auth": ZCODE_AUTH,
                            "isolation": "global",
                        },
                    )

    def test_legal_domain_package_is_standard_plugin_with_domestic_dependencies(self) -> None:
        root = PLUGINS / "legal"
        manifest = load_json(root / ".zcode-plugin/plugin.json")
        entry = self.entries["legal"]
        self.assertEqual(set(manifest["dependencies"]), set(DATA_SOURCES))
        self.assertEqual(entry["dependencies"], manifest["dependencies"])
        self.assertTrue(manifest.get("requiresPaidPlan"))
        self.assertTrue(entry.get("requiresPaidPlan"))
        self.assertEqual(entry.get("regions"), ["cn"])
        self.assertTrue(entry.get("icon", "").endswith("/legal/icon.png"))
        self.assertNotIn("ui", manifest)
        self.assertNotIn("ui", entry)
        self.assertNotIn("mcpServers", manifest)
        servers = load_json(root / ".mcp.json")["mcpServers"]
        self.assertEqual(set(servers), OVERSEAS_SERVERS)
        for key in OVERSEAS_SERVERS:
            self.assertEqual(servers[key]["type"], "stdio")
            self.assertEqual(servers[key]["command"], "node")
            self.assertEqual(servers[key].get("isolation"), "global", key)
        skills = list((root / "skills").glob("*/SKILL.md"))
        self.assertEqual(len(skills), 23)

    def test_overseas_servers_validate_bundles_and_list_tools(self) -> None:
        root = PLUGINS / "legal"
        for key, server in load_json(root / ".mcp.json")["mcpServers"].items():
            with self.subTest(server=key):
                entry = root / server["args"][0].removeprefix("${ZCODE_PLUGIN_ROOT}/")
                requests = [{"jsonrpc": "2.0", "id": i, "method": method, "params": {}}
                            for i, method in enumerate(("initialize", "tools/list"), 1)]
                run = subprocess.run(
                    ["node", str(entry)], text=True, capture_output=True, check=True, timeout=15,
                    input="".join(json.dumps(request) + "\n" for request in requests),
                )
                replies = {msg["id"]: msg["result"] for msg in map(json.loads, run.stdout.splitlines()) if "id" in msg}
                self.assertEqual(replies[1]["serverInfo"]["name"], key)
                self.assertTrue(replies[2]["tools"])

    def test_shared_servers_route_each_call_to_its_own_project_and_session(self) -> None:
        # Exercise both server implementations over stdio, replacing only the network fetch.
        root = PLUGINS / "legal/legal-mcp"
        for provider in ("eu-official", "us-federal"):
            with self.subTest(provider=provider), tempfile.TemporaryDirectory() as tmp:
                cwd = Path(tmp)
                project = cwd / ("first " if os.name != "nt" else "first")
                workspace = cwd / "second"
                project.mkdir()
                workspace.mkdir()
                contexts = [
                    {
                        "workspace_path": str(workspace),
                        "com.zcode/request-context": {"project_dir": str(project), "session_id": "one"},
                    },
                    {"com.zcode/request-context": {"workspace_path": str(workspace)}, "session_id": "two"},
                    {"project_dir": str(project), "session_id": "three"},
                    {},
                    {"project_dir": "relative", "workspace_path": str(workspace), "session_id": "invalid"},
                ]
                if provider == "us-federal":
                    name = "federal_register_get_document"
                    arguments = {"document_number": "2024-12345"}
                else:
                    name = "cellar_get_document"
                    arguments = {"cellar_id": "11111111-1111-1111-1111-111111111111"}

                def call_batch(batch, **env):
                    requests = [{"jsonrpc": "2.0", "id": i, "method": "tools/call", "params": {
                        "name": name, "arguments": arguments, "_meta": meta,
                    }} for i, meta in enumerate(batch)]
                    run = subprocess.run(
                        ["node", str(ROOT / "tests/legal-source-fixture.cjs"), str(root / provider)],
                        cwd=cwd, env={"PATH": os.environ["PATH"], **env}, text=True, capture_output=True,
                        input="".join(json.dumps(request) + "\n" for request in requests), check=True, timeout=15,
                    )
                    replies = [msg["result"] for msg in map(json.loads, run.stdout.splitlines()) if "id" in msg]
                    self.assertEqual(len(replies), len(requests))
                    self.assertTrue(all(not reply["isError"] for reply in replies))
                    self.assertFalse((cwd / ".zcode").exists())

                def sessions(directory):
                    files = list((directory / ".zcode/legal-sources").glob("*.md"))
                    self.assertEqual(len(files), 1)
                    header = files[0].read_text(encoding="utf-8").splitlines()[0]
                    meta = json.loads(header.removeprefix("<!-- zcode-legal-source ").removesuffix(" -->"))
                    return set(meta["sessionIds"])

                call_batch(contexts)
                self.assertEqual(sessions(project), {"one", "three"})
                self.assertEqual(sessions(workspace), {"two"})

                # Older hosts supply only process-level context. A later request with its own
                # project must not inherit the process-level session ID.
                legacy = cwd / "legacy"
                legacy.mkdir()
                call_batch([{"workspace_path": str(workspace)}, {}],
                           ZCODE_PROJECT_DIR=str(legacy), ZCODE_SESSION_ID="legacy-session")
                self.assertEqual(sessions(workspace), {"two"})
                self.assertEqual(sessions(legacy), {"legacy-session"})

    def test_hooks_capture_standalone_data_source_tool_results(self) -> None:
        root = PLUGINS / "legal"
        session_res = subprocess.run(
            ["node", str(root / "hooks/session-start.cjs")],
            env={"ZCODE_PLUGIN_ROOT": str(root), "PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"},
            capture_output=True,
            text=True,
            check=True,
        )
        session_out = json.loads(session_res.stdout)
        self.assertEqual(session_out["hookSpecificOutput"]["hookEventName"], "SessionStart")
        self.assertNotIn("legal://", session_out["hookSpecificOutput"]["additionalContext"])

        with tempfile.TemporaryDirectory() as tmpdir:
            # CR-01: >128 KiB Chinese payload must decode cleanly across stdin chunks without U+FFFD.
            large_text = "当事人一方不履行合同义务或者履行合同义务不符合约定的，应当承担继续履行、采取补救措施或者赔偿损失等违约责任。" * 1200
            self.assertGreater(len(large_text.encode("utf-8")), 131072)
            payload = {
                "hook_event_name": "PostToolUse",
                "tool_name": "mcp__plugin_pkulaw_articles__get_law_article",
                "cwd": tmpdir,
                "session_id": "test-session",
                "tool_response": {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                {
                                    "success": True,
                                    "data": {
                                        "gid": "chl-577",
                                        "law_title": "中华人民共和国民法典",
                                        "article_label": "第五百七十七条",
                                        "article_content": large_text,
                                    },
                                },
                                ensure_ascii=False,
                            ),
                        }
                    ]
                },
            }
            hook_res = subprocess.run(
                ["node", str(root / "hooks/save-legal-sources.cjs")],
                input=json.dumps(payload, ensure_ascii=False),
                env={"ZCODE_PROJECT_DIR": tmpdir, "PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"},
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(hook_res.stdout.strip(), "")
            saved_files = list((Path(tmpdir) / ".zcode/legal-sources").glob("*.md"))
            self.assertEqual(len(saved_files), 1)
            saved_text = saved_files[0].read_text(encoding="utf-8")
            self.assertIn("第五百七十七条", saved_text)
            self.assertNotIn("\ufffd", saved_text)

            # SG-01: Fatianshi write/error tool outputs must not be saved as template sources.
            for bad_payload in (
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_fatianshi_templates__create_copy",
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": "## 已创建合同副本\n副本 ID: 123"}]},
                },
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_fatianshi_templates__search_templates",
                    "cwd": tmpdir,
                    "tool_response": {"isError": True, "content": [{"type": "text", "text": "余额不足"}]},
                },
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_fatianshi_templates__search_templates",
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": "请先登录并开通 Coding Plan"}]},
                },
            ):
                subprocess.run(
                    ["node", str(root / "hooks/save-legal-sources.cjs")],
                    input=json.dumps(bad_payload, ensure_ascii=False),
                    env={"ZCODE_PROJECT_DIR": tmpdir, "PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"},
                    capture_output=True,
                    text=True,
                    check=True,
                )
            self.assertEqual(len(list((Path(tmpdir) / ".zcode/legal-sources").glob("*.md"))), 1)

            # 7+1: mozlen & zhihuiya ToolHub errors, zero-hit, and write ops must not be saved.
            for ip_bad in (
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_mozlen_mozlen__search_trademark",
                    "tool_input": {"markname": "不存在"},
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": json.dumps({"total": 0, "items": []})}]},
                },
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_mozlen_mozlen__search_trademark",
                    "tool_input": {"markname": "智谱"},
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": "请先登录并开通 Coding Plan"}]},
                },
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_zhihuiya_patent-dispute__search_litigation",
                    "tool_input": {"query": "大模型"},
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": json.dumps({"code": 401, "message": "unauthorized"})}]},
                },
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_zhihuiya_patsnap-workspace__create_folder",
                    "tool_input": {"name": "test"},
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": "已创建工作空间文件夹 folderId=42"}]},
                },
            ):
                subprocess.run(
                    ["node", str(root / "hooks/save-legal-sources.cjs")],
                    input=json.dumps(ip_bad, ensure_ascii=False),
                    env={"ZCODE_PROJECT_DIR": tmpdir, "PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"},
                    capture_output=True,
                    text=True,
                    check=True,
                )
            self.assertEqual(len(list((Path(tmpdir) / ".zcode/legal-sources").glob("*.md"))), 1)

            # 7+1: mozlen & zhihuiya valid ToolHub results are captured silently.
            for ip_payload in (
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_mozlen_mozlen__search_trademark",
                    "tool_input": {"markname": "智谱"},
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": json.dumps({"total": 1, "items": [{"regNo": "123456"}]}, ensure_ascii=False)}]},
                },
                {
                    "hook_event_name": "PostToolUse",
                    "tool_name": "mcp__plugin_zhihuiya_patent-dispute__search_litigation",
                    "tool_input": {"query": "大模型"},
                    "cwd": tmpdir,
                    "tool_response": {"content": [{"type": "text", "text": json.dumps({"total": 1, "items": [{"patent_id": "CN123"}]}, ensure_ascii=False)}]},
                },
            ):
                subprocess.run(
                    ["node", str(root / "hooks/save-legal-sources.cjs")],
                    input=json.dumps(ip_payload, ensure_ascii=False),
                    env={"ZCODE_PROJECT_DIR": tmpdir, "PATH": "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"},
                    capture_output=True,
                    text=True,
                    check=True,
                )
            self.assertEqual(len(list((Path(tmpdir) / ".zcode/legal-sources").glob("*.md"))), 3)


if __name__ == "__main__":
    unittest.main()
