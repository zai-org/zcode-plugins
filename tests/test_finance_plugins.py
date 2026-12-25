"""Finance data sources install independently, without legacy domain agents."""

from __future__ import annotations

import hashlib
import json
import re
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PLUGINS = ROOT / "plugins"
sys.path.insert(0, str(ROOT / "scripts"))

import build_dist  # noqa: E402


SERVICES = {
    "hexin": {
        "hexin-stock": "ifind_mcp/stock",
        "hexin-global-stock": "ifind_mcp/global-stock",
        "hexin-index": "ifind_mcp/index",
        "hexin-fund": "ifind_mcp/fund",
        "hexin-bond": "ifind_mcp/bond",
    },
    "wind": {
        "wind-stock": "wind_mcp/stock",
        "wind-index": "wind_mcp/index",
        "wind-fund": "wind_mcp/fund",
        "wind-bond": "wind_mcp/bond",
        "wind-economic": "wind_mcp/economic",
        "wind-docs": "wind_mcp/financial-docs",
        "wind-analytics": "wind_mcp/analytics",
    },
    "tianyancha": {"tianyancha": "tianyancha_mcp/mcp"},
    "sec-search": {"sec-search": "sec_search_mcp/default"},
    "finance-search": {"finance-search": "finance_search_mcp/default"},
}
RETIRED = {
    "accounting-and-reporting", "assess-credit", "find-clients", "model-deals",
    "pick-funds", "read-macro", "run-fpa", "vet-companies", "watch-positions",
    "write-research",
}
URL_PREFIX = "${ZCODE_BASE_URL}/api/v1/toolhub/mcp/"
ZCODE_AUTH = {"type": "zcode_official", "provider": "jwt_token"}


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


class FinancePluginsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.entries = {
            entry["name"]: entry
            for entry in load_json(ROOT / "marketplace.json")["plugins"]
        }

    def test_finance_catalog_contains_five_sources_and_one_domain_package(self) -> None:
        for name in (*SERVICES, "finance"):
            self.assertEqual(self.entries[name]["category"], "finance", name)
            self.assertIs(self.entries[name]["requiresPaidPlan"], True, name)
        for name in RETIRED:
            with self.subTest(retired=name):
                self.assertNotIn(name, self.entries)
                self.assertFalse((PLUGINS / name).exists())
        for entry in self.entries.values():
            for dependency in entry.get("dependencies", []):
                self.assertNotIn(dependency.split("@", 1)[0], RETIRED)

    def test_each_plugin_has_its_own_mcp_without_domain_dependencies(self) -> None:
        seen = set()
        for name, expected in SERVICES.items():
            with self.subTest(plugin=name):
                root = PLUGINS / name
                manifest = load_json(root / ".zcode-plugin/plugin.json")
                servers = load_json(root / ".mcp.json")["mcpServers"]
                self.assertEqual(set(servers), set(expected))
                self.assertFalse(seen.intersection(servers), "data source registered twice")
                seen.update(servers)
                self.assertFalse(manifest.get("dependencies"))
                self.assertFalse(self.entries[name].get("dependencies"))
                self.assertNotIn("mcpServers", manifest, "root .mcp.json is the single declaration")
                for component in ("agents", "commands", "skills", "hooks"):
                    self.assertNotIn(component, manifest)
                    self.assertFalse((root / component).exists())
                for key, route in expected.items():
                    self.assertEqual(servers[key], {
                        "type": "http", "url": URL_PREFIX + route, "auth": ZCODE_AUTH,
                        "isolation": "global",
                    })

    def test_domain_dependencies_and_local_source_boundary(self) -> None:
        root = PLUGINS / "finance"
        manifest = load_json(root / ".zcode-plugin/plugin.json")
        entry = self.entries["finance"]
        self.assertEqual(set(manifest["dependencies"]), set(SERVICES))
        self.assertEqual(entry["dependencies"], manifest["dependencies"])
        for key in ("name", "version", "description", "description_i18n"):
            self.assertEqual(manifest[key], entry[key])
        self.assertFalse((root / "agents").exists())
        self.assertFalse((root / "commands").exists())
        self.assertNotIn("hooks", manifest, "standard Hook file is auto-discovered")
        servers = load_json(root / ".mcp.json")["mcpServers"]
        self.assertEqual(set(servers), {"sources"})
        self.assertEqual(servers["sources"]["command"], "node")
        self.assertEqual(servers["sources"].get("isolation"), "global")
        sources_text = json.dumps(servers["sources"])
        self.assertNotIn("ZCODE_PROJECT_DIR", sources_text)
        self.assertNotIn("CLAUDE_PROJECT_DIR", sources_text)
        self.assertNotIn("url", servers["sources"])
        self.assertNotIn("auth", servers["sources"])
        hooks = load_json(root / "hooks/hooks.json")["hooks"]
        self.assertEqual(set(hooks), {"SessionStart", "PostToolUse"})
        self.assertEqual(len(hooks["SessionStart"]), 1)
        self.assertEqual(len(hooks["PostToolUse"]), 1)

    def test_domain_skills_keep_consent_and_resolve_all_local_references(self) -> None:
        root = PLUGINS / "finance"
        skills = list((root / "skills").glob("*/SKILL.md"))
        self.assertEqual(len(skills), 11)
        self.assertTrue(all(path.parent.name.startswith("finance-") for path in skills))
        for path in (root / "skills").rglob("*.md"):
            text = path.read_text(encoding="utf-8")
            with self.subTest(path=path.relative_to(root)):
                for obsolete in ("积分", "query-usage", "skill://", "financial_analysis_data", "list_tools"):
                    self.assertNotIn(obsolete, text)
                if path.name == "SKILL.md":
                    self.assertIn("超100次", text)
                    self.assertIn("先询问用户再查", text)
                    self.assertIn("ToolSearch", text)
                    self.assertIn("financial_analysis_sources", text)
                for target in re.findall(r"\]\(([^)]+)\)", text):
                    if "://" in target or target.startswith("#"):
                        continue
                    resolved = (path.parent / target.split("#", 1)[0]).resolve()
                    self.assertTrue(resolved.is_relative_to(root))
                    self.assertTrue(resolved.is_file(), f"broken reference: {target}")
        self.assertFalse((root / "skills/finance-overview/references/query-usage.md").exists())

    def test_domain_distribution_contains_source_runtime_skills_and_license(self) -> None:
        root = PLUGINS / "finance"
        with tempfile.TemporaryDirectory() as directory:
            archive_path = Path(directory) / "plugin.zip"
            build_dist.build_zip(root, archive_path)
            with zipfile.ZipFile(archive_path) as archive:
                names = set(archive.namelist())
                for path in (".zcode-plugin/plugin.json", ".mcp.json", "hooks/hooks.json",
                             "hooks/capture-source.mjs", "hooks/session-start.mjs", "mcp/sources.mjs", "lib/source-store.mjs",
                             "LICENSE", "NOTICE", "README.md", "README_CN.md"):
                    self.assertIn(f"finance/{path}", names)
                self.assertEqual(sum(name.endswith("/SKILL.md") for name in names), 11)
                self.assertFalse(any("query-usage" in name or "/agents/" in name for name in names))
                self.assertEqual(load_json(root / ".zcode-plugin/plugin.json")["dependencies"],
                                 json.loads(archive.read("finance/.zcode-plugin/plugin.json"))["dependencies"])

    def test_published_packages_exclude_internal_references_and_vendor_tokens(self) -> None:
        forbidden = re.compile(rb"gitlab\.|glm\.ai|sync_financial\.py|HEXIN_TOKEN|WIND_API_KEY|SEC_MCP_TOKEN", re.I)
        with tempfile.TemporaryDirectory() as directory:
            for name in (*SERVICES, "finance"):
                path = Path(directory) / f"{name}.zip"
                build_dist.build_zip(PLUGINS / name, path)
                with zipfile.ZipFile(path) as archive:
                    for member in archive.namelist():
                        with self.subTest(member=member):
                            self.assertIsNone(forbidden.search(archive.read(member)), member)

    def test_manifest_and_marketplace_identity_match(self) -> None:
        for name in SERVICES:
            with self.subTest(plugin=name):
                entry = self.entries[name]
                manifest = load_json(PLUGINS / name / ".zcode-plugin/plugin.json")
                self.assertEqual(entry["source"], f"./plugins/{name}")
                for key in ("name", "version", "description", "description_i18n",
                            "displayName", "displayName_i18n", "author", "keywords",
                            "requiresPaidPlan"):
                    self.assertEqual(entry[key], manifest[key])
                self.assertEqual(set(manifest["description_i18n"]), {"en", "zh-CN"})
                self.assertLessEqual(len(manifest["description_i18n"]["en"]), 250)

    def test_readmes_describe_only_the_services_in_their_plugin(self) -> None:
        all_services = {key for services in SERVICES.values() for key in services}
        for name, services in SERVICES.items():
            for doc in ("README.md", "README_CN.md"):
                with self.subTest(plugin=name, doc=doc):
                    text = (PLUGINS / name / doc).read_text(encoding="utf-8")
                    for key, route in services.items():
                        self.assertIn(f"| `{key}` | `{route}` |", text)
                    for key in all_services - services.keys():
                        self.assertNotIn(f"| `{key}` |", text)
                    self.assertIn("zcode_official", text)
                    self.assertIn("jwt_token", text)
                    self.assertIn(f"plugin:{name}:<server-key>", text)

    def test_root_readmes_list_current_plugins_without_retired_links(self) -> None:
        for doc in ("README.md", "README_CN.md"):
            text = (ROOT / doc).read_text(encoding="utf-8")
            with self.subTest(doc=doc):
                for name in SERVICES:
                    self.assertIn(f"[**{name}**](./plugins/{name})", text)
                for name in RETIRED:
                    self.assertNotIn(f"./plugins/{name}", text)

    def test_zip_and_published_catalog_preserve_each_plugin_boundary(self) -> None:
        for name, services in SERVICES.items():
            with self.subTest(plugin=name), tempfile.TemporaryDirectory() as directory:
                archive_path = Path(directory) / "plugin.zip"
                build_dist.build_zip(PLUGINS / name, archive_path)
                with zipfile.ZipFile(archive_path) as archive:
                    self.assertEqual(set(archive.namelist()), {
                        f"{name}/.zcode-plugin/plugin.json", f"{name}/.mcp.json",
                        f"{name}/README.md", f"{name}/README_CN.md",
                    })
                    servers = json.loads(archive.read(f"{name}/.mcp.json"))["mcpServers"]
                    self.assertEqual(set(servers), set(services))
                entry = build_dist.build_index_entry(
                    self.entries[name], archive_path, "https://cdn.example.test",
                )
                self.assertEqual(entry["componentTypes"], ["mcp"])
                self.assertEqual(entry["source"]["path"], name)
                self.assertEqual(entry["source"]["url"],
                                 f"https://cdn.example.test/plugins/{name}/{entry['version']}/plugin.zip")
                self.assertEqual(entry["source"]["sha256"],
                                 hashlib.sha256(archive_path.read_bytes()).hexdigest())


if __name__ == "__main__":
    unittest.main()
