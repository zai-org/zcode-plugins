import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import build_dist


class IconIndexTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.assets = self.root / "assets"
        self.plugin = self.assets / "demo"
        self.plugin.mkdir(parents=True)
        (self.plugin / "icon.png").touch()

    def generate(self, config):
        (self.plugin / "icon.json").write_text(json.dumps(config))
        with patch.object(build_dist, "ASSETS_DIR", self.assets):
            files = {rel: path for path, rel in build_dist.list_assets(self.root / "dist")}
        self.assertEqual(set(files), {"assets/demo/icon.png", "assets/icons.v1.json"})
        return json.loads(files["assets/icons.v1.json"].read_text())["icons"]["demo"]

    def test_svg_and_lucide_agree(self):
        text = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M1 2L3 4"/></svg>'
        node = [["path", {"d": "M1 2L3 4", "key": "line"}]]
        self.assertEqual(self.generate({"svg": text}), self.generate({"svg": node}))

    def test_custom_viewbox(self):
        svg = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="8" r="6"/></svg>'
        self.assertEqual(self.generate({"svg": svg})["svg"], {
            "viewBox": "0 0 16 16", "nodes": [["circle", dict(cx="8", cy="8", r="6", fill="currentColor")]]
        })

    def test_invalid(self):
        for config in [{}, {"bg": "red"}, {"bg": {"dark": "#ffffff"}}, {"style": {}},
                       {"svg": []}, {"svg": [["path", {"d": "M1 2", "onClick": "x"}]]},
                       {"svg": [["circle", {"r": 1}]] * 65}, {"svg": "x" * 16385},
                       *({"svg": '<svg viewBox="0 0 24 24">' + item + '</svg>'} for item in [
                           '<script/>', '<use href="https://example.org"/>', '<path d="oops"/>',
                           '<path d="M0 0" fill="url(#a)"/>', '<g><circle r="1"/></g>', '&foo;',
                           '<circle r="-1"/>', '<circle r="1" style="color:red"/>'])]:
            with self.subTest(config=str(config)[:80]), self.assertRaises(ValueError):
                self.generate(config)

    def test_bg_only_and_missing_png(self):
        config = {"bg": {"light": "#AAbbcc", "dark": "#123456"}}
        self.assertEqual(self.generate(config), config)
        (self.plugin / "icon.png").unlink()
        with self.assertRaisesRegex(ValueError, "sibling icon.png"):
            self.generate(config)

    def test_repository_assets(self):
        files = build_dist.list_assets(self.root / "dist")
        index = next(path for path, rel in files if rel == "assets/icons.v1.json")
        self.assertEqual(json.loads(index.read_text())["version"], 1)
