"""带扩展的插件：目录条目与清单校验（不执行插件代码）。

- 发布目录的能力只来自包内清单：清单有 `extension` 时 `componentTypes` 含 `extension`，
  并写 `extensionSummary`；目录条目自报的同名字段不生效。
- `validate.py` 做静态检查（此时编译产物可能还不存在）：`extension.main` 是插件内的相对路径，
  `engines.zcode` 只允许 `^x.y.z` 或 `x.y.z`，下限不低于源码包固定的类型包版本。类型包发布到 npm
  之前，源码包可以临时依赖仓库 vendor/ 里的 tarball，版本从 tarball 里的 package.json 读。
- `build_dist.py` 打包时再查 `extension.main` 指向的文件存在。
"""

import contextlib
import io
import json
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import build_dist
import validate


class ExtensionPluginTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.manifest = {
            "name": "helper", "version": "1.0.0", "description": "Helper",
            "description_i18n": {"en": "Helper", "zh-CN": "助手"},
            "extension": {
                "engines": {"zcode": "^1.4.0"},
                "main": "./extension.js",
                "grants": ["sessions.fullAccess", "notifications"],
            },
        }
        self.entry = {
            "name": "helper", "version": "1.0.0", "description": "Helper",
            "description_i18n": {"en": "Helper", "zh-CN": "助手"},
            "source": "./plugins/helper", "category": "productivity",
        }
        self.catalog = {"name": "fixture", "owner": {"name": "Example"},
            "description": "Fixture", "description_i18n": {"en": "Fixture", "zh-CN": "夹具"},
            "plugins": [self.entry]}
        self.plugin = self.root / "plugins/helper"
        self.write_fixture()
        (self.plugin / "extension.js").write_text("export function activate() {}\n", encoding="utf-8")

    def write_fixture(self):
        (self.root / "marketplace.json").write_text(json.dumps(self.catalog), encoding="utf-8")
        (self.plugin / ".zcode-plugin").mkdir(parents=True, exist_ok=True)
        (self.plugin / ".zcode-plugin/plugin.json").write_text(json.dumps(self.manifest), encoding="utf-8")

    def write_source_package(self, plugin_api):
        """ui-plugins/<名字>/package.json，并补上与之匹配的完成标记，让打包接受这个编译型插件。"""
        source = self.root / "ui-plugins/helper"
        source.mkdir(parents=True, exist_ok=True)
        package = {"name": "@zcode/plugin-helper", "version": "1.0.0", "scripts": {"build": "node build.mjs"}}
        if plugin_api is not None:
            package["devDependencies"] = {"@zcode-dev/plugin-api": plugin_api}
        (source / "package.json").write_text(json.dumps(package), encoding="utf-8")
        (self.plugin / "dist").mkdir(exist_ok=True)
        (self.plugin / "dist/build-info.json").write_text(
            json.dumps({"name": "helper", "version": "1.0.0"}), encoding="utf-8")

    def check(self):
        with patch.object(validate, "ROOT", self.root), patch.object(validate, "errors", []), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            result = validate.main()
        return result, output.getvalue()

    def build(self):
        with patch.object(build_dist, "ROOT", self.root), patch.object(build_dist, "DIST", self.root / "dist"), \
                patch.object(build_dist, "ASSETS_DIR", self.root / "assets"), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(build_dist.main(), 0)
        return json.loads((self.root / "dist/marketplace.json").read_text(encoding="utf-8"))["plugins"][0]

    def assert_build_refused(self, pattern):
        with patch.object(build_dist, "ROOT", self.root), patch.object(build_dist, "DIST", self.root / "dist"), \
                patch.object(build_dist, "ASSETS_DIR", self.root / "assets"), contextlib.redirect_stdout(io.StringIO()), \
                self.assertRaisesRegex(build_dist.UnsafeTree, pattern):
            build_dist.main()

    def assert_rejected(self, fragment):
        code, message = self.check()
        self.assertNotEqual(code, 0, message)
        self.assertIn(fragment, message)

    # ---- 发布目录 ----

    def test_extension_capability_comes_from_the_manifest(self):
        self.assertEqual(self.check()[0], 0, self.check()[1])
        published = self.build()
        self.assertIn("extension", published["componentTypes"])
        self.assertEqual(published["extensionSummary"], {
            "engines": {"zcode": "^1.4.0"},
            "grants": ["sessions.fullAccess", "notifications"],
        })

    def test_manifest_without_grants_publishes_an_empty_grant_list(self):
        del self.manifest["extension"]["grants"]
        self.write_fixture()
        self.assertEqual(self.build()["extensionSummary"], {"engines": {"zcode": "^1.4.0"}, "grants": []})

    def test_catalog_entry_cannot_claim_an_extension(self):
        del self.manifest["extension"]
        self.entry["componentTypes"] = ["extension"]
        self.entry["extensionSummary"] = {"engines": {"zcode": "^1.0.0"}, "grants": []}
        self.write_fixture()
        published = self.build()
        self.assertNotIn("extension", published["componentTypes"])
        self.assertNotIn("extensionSummary", published)

    def test_catalog_entry_cannot_override_the_manifest_summary(self):
        self.entry["extensionSummary"] = {"engines": {"zcode": "^1.0.0"}, "grants": []}
        self.write_fixture()
        self.assertEqual(self.build()["extensionSummary"]["grants"], ["sessions.fullAccess", "notifications"])
        self.assertEqual(self.build()["extensionSummary"]["engines"], {"zcode": "^1.4.0"})

    def test_builder_refuses_an_invalid_extension(self):
        # 发布任务不一定先跑 validate.py：打包边界自己也要拒绝，不能把坏摘要写进目录。
        self.manifest["extension"]["engines"] = {"zcode": ">=1.4.0"}
        self.write_fixture()
        self.assert_build_refused("engines.zcode")

    # ---- 静态校验 ----

    def test_extension_must_be_an_object(self):
        self.manifest["extension"] = ["./dist/extension.js"]
        self.write_fixture()
        self.assert_rejected("extension must be an object")

    def test_extension_main_stays_inside_the_plugin(self):
        for main in ["/abs/extension.js", "../extension.js", "dist/../../extension.js", "C:\\extension.js",
                     "\\\\server\\extension.js", "", 3]:
            with self.subTest(main=main):
                self.manifest["extension"]["main"] = main
                self.write_fixture()
                self.assert_rejected("extension.main")

    def test_extension_without_main_has_only_static_declarations(self):
        del self.manifest["extension"]["main"]
        self.write_fixture()
        self.assertEqual(self.check()[0], 0, self.check()[1])
        self.assertIn("extension", self.build()["componentTypes"])

    def test_engines_accept_only_caret_or_exact_versions(self):
        for value in ["^1.4.0", "1.4.0"]:
            with self.subTest(accepted=value):
                self.manifest["extension"]["engines"] = {"zcode": value}
                self.write_fixture()
                self.assertEqual(self.check()[0], 0, self.check()[1])
        for engines in [{"zcode": ">=1.4.0"}, {"zcode": "~1.4.0"}, {"zcode": "^1.4"}, {"zcode": "1.4.x"},
                        {"zcode": "^1.4.0-beta.1"}, {"zcode": ""}, {"zcode": 1}, {}, None]:
            with self.subTest(rejected=engines):
                self.manifest["extension"]["engines"] = engines
                self.write_fixture()
                self.assert_rejected("extension.engines.zcode")

    def test_grants_are_a_list_of_names(self):
        for grants in ["sessions.read", [1], [""], {"sessions.read": True}]:
            with self.subTest(grants=grants):
                self.manifest["extension"]["grants"] = grants
                self.write_fixture()
                self.assert_rejected("extension.grants")

    # ---- API 2.0（rust 宿主的场景扩展）：entry、permissions、pages ----

    def use_api_2(self):
        """2.0 的清单：入口是 entry，权限是 permissions，页面从 pages[].entryDir 读，不编译。"""
        self.manifest["extension"] = {
            "entry": "extension.mjs",
            "engines": {"zcode": "^2.0.0"},
            "permissions": ["sessions.read", "context.observe"],
            "pages": [{"id": "main", "title": "Main", "entryDir": "ui"}],
        }
        self.write_fixture()
        (self.plugin / "extension.mjs").write_text("export function activate() {}\n", encoding="utf-8")

    def test_api_2_publishes_permissions_as_the_requested_grants(self):
        self.use_api_2()
        self.assertEqual(self.check()[0], 0, self.check()[1])
        self.assertEqual(self.build()["extensionSummary"], {
            "engines": {"zcode": "^2.0.0"},
            "grants": ["sessions.read", "context.observe"],
        })

    def test_api_2_entry_and_page_dirs_stay_inside_the_plugin(self):
        self.use_api_2()
        for entry in ["/abs/extension.mjs", "../extension.mjs", ""]:
            with self.subTest(entry=entry):
                self.manifest["extension"]["entry"] = entry
                self.write_fixture()
                self.assert_rejected("extension.entry")
        self.use_api_2()
        self.manifest["extension"]["pages"][0]["entryDir"] = "../ui"
        self.write_fixture()
        self.assert_rejected("extension.pages[0].entryDir")

    def test_api_2_permissions_are_a_list_of_names(self):
        self.use_api_2()
        self.manifest["extension"]["permissions"] = "sessions.read"
        self.write_fixture()
        self.assert_rejected("extension.permissions")

    def test_missing_api_2_entry_blocks_the_artifact(self):
        self.use_api_2()
        (self.plugin / "extension.mjs").unlink()
        with patch.object(build_dist, "ROOT", self.root), \
                self.assertRaisesRegex(build_dist.UnsafeTree, "missing extension entry"):
            build_dist.build_zip(self.plugin, self.root / "plugin.zip")

    # ---- 构建时检查：版本下限与产物 ----

    def test_missing_extension_main_blocks_the_artifact(self):
        self.write_source_package(None)
        self.manifest["extension"]["main"] = "./dist/extension.js"
        self.write_fixture()
        # 编译产物不进 Git：静态校验不能因为它缺失而失败，打包才拦。
        self.assertEqual(self.check()[0], 0, self.check()[1])
        with patch.object(build_dist, "ROOT", self.root), \
                self.assertRaisesRegex(build_dist.UnsafeTree, "missing extension main"):
            build_dist.build_zip(self.plugin, self.root / "plugin.zip")

    def test_engine_floor_is_not_below_the_type_package(self):
        self.write_source_package("1.4.0")
        for value in ["^1.4.0", "1.4.0", "^1.5.0", "^2.0.0"]:
            with self.subTest(accepted=value):
                self.manifest["extension"]["engines"] = {"zcode": value}
                self.write_fixture()
                self.assertEqual(self.check()[0], 0, self.check()[1])
        for value in ["^1.2.0", "1.3.9", "^0.9.0"]:
            with self.subTest(rejected=value):
                self.manifest["extension"]["engines"] = {"zcode": value}
                self.write_fixture()
                self.assert_rejected("below @zcode-dev/plugin-api 1.4.0")

    def test_builder_refuses_an_engine_floor_below_the_type_package(self):
        self.write_source_package("1.4.0")
        self.manifest["extension"]["engines"] = {"zcode": "^1.2.0"}
        self.write_fixture()
        with patch.object(build_dist, "ROOT", self.root), \
                self.assertRaisesRegex(build_dist.UnsafeTree, "below @zcode-dev/plugin-api"):
            build_dist.build_zip(self.plugin, self.root / "plugin.zip")

    def test_type_package_version_must_be_exact(self):
        for declared in ["^1.4.0", "~1.4.0", "1.4.x", ">=1.4.0", "latest", "file:../plugin-api.tgz",
                         "workspace:*", "1.4.0-beta.1", 1]:
            with self.subTest(declared=declared):
                self.write_source_package(declared)
                self.assert_rejected("must be an exact version")

    def test_source_package_without_the_type_package_skips_the_floor(self):
        self.write_source_package(None)
        self.manifest["extension"]["engines"] = {"zcode": "^1.0.0"}
        self.write_fixture()
        self.assertEqual(self.check()[0], 0, self.check()[1])

    # ---- 类型包发布到 npm 之前：vendor/ 里的临时 tarball ----

    VENDORED = "file:../../vendor/zcode-dev-plugin-api-1.4.0.tgz"

    def write_tarball(self, relative, package=None, *, member="package/package.json"):
        """在 fixture 根下写一个 npm pack 形状的 tarball：package/package.json 是包的元数据。"""
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        data = json.dumps(package if package is not None else
                          {"name": "@zcode-dev/plugin-api", "version": "1.4.0"}).encode("utf-8")
        with tarfile.open(path, "w:gz") as archive:
            info = tarfile.TarInfo(member)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
        return path

    def test_vendored_tarball_sets_the_floor_from_its_package_json(self):
        self.write_tarball("vendor/zcode-dev-plugin-api-1.4.0.tgz")
        self.write_source_package(self.VENDORED)
        for value in ["^1.4.0", "1.4.0", "^1.5.0"]:
            with self.subTest(accepted=value):
                self.manifest["extension"]["engines"] = {"zcode": value}
                self.write_fixture()
                self.assertEqual(self.check()[0], 0, self.check()[1])
        self.manifest["extension"]["engines"] = {"zcode": "^1.2.0"}
        self.write_fixture()
        self.assert_rejected("below @zcode-dev/plugin-api 1.4.0")
        # 打包边界用同一个检查。
        with patch.object(build_dist, "ROOT", self.root), \
                self.assertRaisesRegex(build_dist.UnsafeTree, "below @zcode-dev/plugin-api 1.4.0"):
            build_dist.build_zip(self.plugin, self.root / "plugin.zip")

    def test_vendored_tarball_version_comes_from_the_tarball_not_the_file_name(self):
        self.write_tarball("vendor/zcode-dev-plugin-api-1.4.0.tgz",
                           {"name": "@zcode-dev/plugin-api", "version": "1.5.0"})
        self.write_source_package(self.VENDORED)
        self.assert_rejected("below @zcode-dev/plugin-api 1.5.0")

    def test_file_dependency_must_be_a_tarball_directly_in_vendor(self):
        self.write_tarball("vendor/zcode-dev-plugin-api-1.4.0.tgz")
        self.write_tarball("other/zcode-dev-plugin-api-1.4.0.tgz")
        self.write_tarball("vendor/nested/zcode-dev-plugin-api-1.4.0.tgz")
        self.write_tarball("vendor/zcode-dev-plugin-api-1.4.0.tar.gz")
        for declared in ["file:../../other/zcode-dev-plugin-api-1.4.0.tgz",
                         "file:../../vendor/../other/zcode-dev-plugin-api-1.4.0.tgz",
                         "file:../../vendor/nested/zcode-dev-plugin-api-1.4.0.tgz",
                         "file:../../vendor/zcode-dev-plugin-api-1.4.0.tar.gz",
                         f"file:{self.root / 'vendor/zcode-dev-plugin-api-1.4.0.tgz'}",
                         "file:..\\..\\vendor\\zcode-dev-plugin-api-1.4.0.tgz",
                         "file:../../vendor", "file:", "link:../../vendor/zcode-dev-plugin-api-1.4.0.tgz"]:
            with self.subTest(declared=declared):
                self.write_source_package(declared)
                self.assert_rejected("must be an exact version x.y.z or a file: tarball directly in vendor/")

    def test_vendored_tarball_must_be_the_type_package(self):
        cases = [
            ({"name": "@zcode-dev/other", "version": "1.4.0"}, "name must be @zcode-dev/plugin-api"),
            ({"name": "@zcode-dev/plugin-api", "version": "^1.4.0"}, "version must be an exact version"),
            ({"name": "@zcode-dev/plugin-api"}, "version must be an exact version"),
        ]
        for package, fragment in cases:
            with self.subTest(package=package):
                self.write_tarball("vendor/zcode-dev-plugin-api-1.4.0.tgz", package)
                self.write_source_package(self.VENDORED)
                self.assert_rejected(fragment)

    def test_vendored_tarball_must_be_readable(self):
        self.write_source_package(self.VENDORED)
        self.assert_rejected("not a regular file")
        (self.root / "vendor").mkdir()
        (self.root / "vendor/zcode-dev-plugin-api-1.4.0.tgz").write_text("not a tarball", encoding="utf-8")
        self.assert_rejected("not a readable npm package tarball")
        self.write_tarball("vendor/zcode-dev-plugin-api-1.4.0.tgz", member="package/index.d.ts")
        self.assert_rejected("not a readable npm package tarball")

    def test_vendored_tarball_cannot_be_a_symlink(self):
        outside = self.write_tarball("outside/zcode-dev-plugin-api-1.4.0.tgz")
        (self.root / "vendor").mkdir()
        (self.root / "vendor/zcode-dev-plugin-api-1.4.0.tgz").symlink_to(outside)
        self.write_source_package(self.VENDORED)
        self.assert_rejected("not a regular file")

    def test_vendor_directory_cannot_be_a_symlink(self):
        self.write_tarball("outside/zcode-dev-plugin-api-1.4.0.tgz")
        (self.root / "vendor").symlink_to(self.root / "outside")
        self.write_source_package(self.VENDORED)
        self.assert_rejected("not a regular file")

    def test_plugins_without_extension_are_unchanged(self):
        del self.manifest["extension"]
        self.write_fixture()
        self.assertEqual(self.check()[0], 0, self.check()[1])
        published = self.build()
        self.assertNotIn("extension", published["componentTypes"])
        self.assertNotIn("extensionSummary", published)


if __name__ == "__main__":
    unittest.main()
