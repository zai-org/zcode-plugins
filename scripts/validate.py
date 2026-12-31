#!/usr/bin/env python3
"""Validate marketplace.json and plugin manifests.

Checks:
- marketplace.json (repo root, ZCode convention) is valid JSON with required
  fields
- every plugin entry points to an existing ./plugins/<name> or ./external_plugins/<name> directory
- plugin names are kebab-case and unique
- each plugin dir has a manifest whose name/version match the marketplace
  entry; lookup order matches the ZCode client:
  .zcode-plugin/plugin.json (preferred) -> .claude-plugin/plugin.json (compat)
- every directory under both plugin roots is listed or explicitly unlisted, except
  TEMPLATE_DIRS (template sources kept for copying, not published)
- a manifest `extension` key is an object whose `engines.zcode` is `^x.y.z` or
  `x.y.z`, whose `main` (API 1.x) or `entry` and `pages[].entryDir` (API 2.0)
  stay inside the plugin, and whose `grants` (1.x) or `permissions` (2.0) is a list;
  when ui-plugins/<name>/package.json pins @zcode-dev/plugin-api, the pin is an
  exact version (or a file: tarball directly in vendor/, read from its
  package/package.json) and the `engines.zcode` lower bound is not below it

Stdlib only. Exit code 0 = pass, 1 = fail.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGIN_ROOTS = {"plugins": "official", "external_plugins": "community"}
KEBAB = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

# Everything under a plugin directory is packaged verbatim and published to a
# public CDN by a job that runs on an internal machine. A symlink would make
# that job read (and publish) whatever it points at, so symlinks are rejected
# outright rather than skipped. The size caps keep a single entry from turning
# the artifact build into a disk-filling exercise. They bound one publishable
# unit (one plugin, or the shared assets), never a whole plugin root: the
# marketplace as a whole is allowed to outgrow any single plugin.
MAX_PLUGIN_FILES = 5000
MAX_PLUGIN_BYTES = 256 * 1024 * 1024
SEMVER = re.compile(r"^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$")
LOCALE = re.compile(r"^[a-z]{2}(-[A-Za-z0-9]+)*$")
CATEGORIES = {"游戏/3D", "developer-tools", "productivity", "utilities", "guides", "finance", "legal", "template", "other"}

# Template plugin sources stay in the repo as copy-and-start scaffolding but are
# deliberately absent from marketplace.json, so the registration check skips them.
TEMPLATE_DIRS = {"example-plugin"}

errors: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def load_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        err(f"{path.relative_to(ROOT)}: file not found")
    except json.JSONDecodeError as e:
        err(f"{path.relative_to(ROOT)}: invalid JSON: {e}")
    return None


def validate_i18n(label: str, obj: dict, field: str, required_locales: tuple[str, ...]) -> None:
    value = obj.get(field)
    if not value:
        err(f"{label}: missing '{field}'")
        return
    if not isinstance(value, dict):
        err(f"{label}: '{field}' must be an object")
        return

    for locale in required_locales:
        text = value.get(locale)
        if not isinstance(text, str) or not text.strip():
            err(f"{label}: '{field}.{locale}' must be a non-empty string")

    for locale, text in value.items():
        if not isinstance(locale, str) or not LOCALE.match(locale):
            err(f"{label}: '{field}' has invalid locale key '{locale}'")
        if not isinstance(text, str) or not text.strip():
            err(f"{label}: '{field}.{locale}' must be a non-empty string")


def tree_violations(root: Path, label: str, *, caps: bool = True) -> list[str]:
    """Symlinks and oversize trees under *root*, as error strings.

    Pass ``caps=False`` to sweep a whole plugin root for symlinks without
    applying the per-plugin file and size caps to the sum of all plugins.
    """
    if root.is_symlink():
        return [f"{label}: directory is a symlink"]
    found: list[str] = []
    files = 0
    total = 0
    for path in sorted(root.rglob("*")):
        rel = path.relative_to(root).as_posix()
        if path.is_symlink():
            found.append(f"{label}: {rel} is a symlink (not allowed)")
            continue
        if path.is_file():
            files += 1
            total += path.stat().st_size
    if not caps:
        return found
    if files > MAX_PLUGIN_FILES:
        found.append(f"{label}: {files} files exceeds the {MAX_PLUGIN_FILES} file limit")
    if total > MAX_PLUGIN_BYTES:
        found.append(f"{label}: {total} bytes exceeds the {MAX_PLUGIN_BYTES} byte limit")
    return found


def plugin_manifest_path(plugin_dir: Path) -> Path:
    """ZCode-first manifest lookup, mirroring the client's priority."""
    preferred = plugin_dir / ".zcode-plugin" / "plugin.json"
    if preferred.is_file():
        return preferred
    return plugin_dir / ".claude-plugin" / "plugin.json"


def resolve_plugin_dir(entry: dict, root: Path) -> Path:
    source, name = entry.get("source"), entry.get("name")
    if not isinstance(name, str) or not KEBAB.fullmatch(name):
        raise ValueError("plugin name must be kebab-case")
    if source not in (f"./{directory}/{name}" for directory in PLUGIN_ROOTS):
        raise ValueError("source must be exactly ./plugins/<name> or ./external_plugins/<name>")
    directory = root / source[2:]
    # 根目录也不能是链接，否则单个插件的 realpath 检查会接受整个根被替换。
    if directory.parent.is_symlink() or directory.is_symlink():
        raise ValueError("plugin source is a symlink")
    if directory.resolve().parent != root.resolve() / directory.parent.name:
        raise ValueError("plugin source resolves outside its declared root")
    return directory


def ui_surface_errors(manifest: dict, plugin_dir: Path) -> list[str]:
    ui = manifest.get("ui")
    if ui is None:
        return []
    if not isinstance(ui, dict) or not isinstance(ui.get("surfaces", []), list):
        return ["ui.surfaces must be an array"]
    servers = manifest.get("mcpServers", "./.mcp.json")
    if isinstance(servers, str):
        path = (plugin_dir / servers).resolve()
        if not path.is_relative_to(plugin_dir.resolve()):
            return ["UI MCP declaration must remain inside the plugin"]
        try:
            servers = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        except (OSError, ValueError):
            return ["UI MCP declaration must be valid JSON"]
        if isinstance(servers, dict):
            servers = servers.get("mcpServers", servers)
    names = set(servers) if isinstance(servers, dict) else set()
    problems, seen = [], set()
    for surface in ui.get("surfaces", []):
        if not isinstance(surface, dict):
            problems.append("ui.surfaces entry must be an object")
            continue
        surface_id = surface.get("id")
        if not isinstance(surface_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", surface_id) or surface_id in seen:
            problems.append("ui.surfaces requires unique valid ids")
        else:
            seen.add(surface_id)
        title = surface.get("title")
        titles = list(title.values()) if isinstance(title, dict) else [title]
        if not titles or not all(isinstance(text, str) and text.strip() for text in titles):
            problems.append("ui.surfaces title must contain non-empty text")
        server = surface.get("server")
        if not isinstance(server, str) or server.strip() not in names:
            problems.append("ui.surfaces server must name a declared MCP server")
        uri = surface.get("resourceUri")
        if not isinstance(uri, str) or not uri.strip().startswith("ui://") or not 5 < len(uri.strip()) <= 2048:
            problems.append("ui.surfaces resourceUri must use ui:// and be at most 2048 characters")
        if surface.get("availability") != "session":
            problems.append("ui.surfaces availability must be session")
    return problems


# 清单 `extension` 键声明 ZCode 扩展进程加载的代码。engines.zcode 与宿主的写法相同：
# 只支持 `^x.y.z` 与精确版本 `x.y.z`，不支持其他 semver 范围。
ENGINE_RANGE = re.compile(r"^(\^)?(\d+)\.(\d+)\.(\d+)$")
EXACT_VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
# 类型包的版本就是 ZCode 的插件 API 版本。
PLUGIN_API_PACKAGE = "@zcode-dev/plugin-api"


def extension_main_inside(main, plugin_dir: Path) -> bool:
    # 与宿主的规则相同：不能是绝对路径或盘符路径，任何一段都不能是 `..`。
    if not isinstance(main, str) or not main or re.match(r"^([A-Za-z]:|[\\/])", main):
        return False
    if ".." in re.split(r"[\\/]+", main):
        return False
    return (plugin_dir / main).resolve().is_relative_to(plugin_dir.resolve())


# 类型包发布到 npm 之前，源码包临时依赖仓库 vendor/ 里的 tarball（见 vendor/README.md）。
VENDOR_DIR = "vendor"
# tarball 里 package/package.json 的大小上限：只读元数据，不解压整个包。
MAX_PACKAGE_JSON_BYTES = 1024 * 1024


class VendoredPackageError(ValueError):
    """vendor/ 里的 tarball 不能当作类型包使用。"""


def vendored_package_version(declared: str, package_dir: Path, root: Path) -> str | None:
    """`file:` 依赖指向 vendor/ 的直接子文件 *.tgz 时，返回 tarball 里类型包的版本。

    路径不合规时返回 None（调用方按格式错误报告）；路径合规但 tarball 不能用时抛
    VendoredPackageError。只按字面路径判断，不跟随链接：vendor/ 与 tarball 都不能是链接，
    否则检查的就不是仓库里的那份文件。版本从包里的 package/package.json 读，不信文件名。
    """
    relative = declared[len("file:"):] if declared.startswith("file:") else ""
    if not relative or "\\" in relative or os.path.isabs(relative):
        return None
    vendor = Path(os.path.normpath(root / VENDOR_DIR))
    tarball = Path(os.path.normpath(package_dir / relative))
    if tarball.parent != vendor or tarball.suffix != ".tgz":
        return None
    if vendor.is_symlink() or tarball.is_symlink() or not tarball.is_file():
        raise VendoredPackageError("tarball is not a regular file in vendor/")
    try:
        with tarfile.open(tarball, "r:gz") as archive:
            member = archive.getmember("package/package.json")
            if not member.isfile() or member.size > MAX_PACKAGE_JSON_BYTES:
                raise KeyError(member.name)
            package = json.loads(archive.extractfile(member).read().decode("utf-8"))
    except (OSError, EOFError, KeyError, tarfile.TarError, UnicodeDecodeError, ValueError, AttributeError):
        raise VendoredPackageError("not a readable npm package tarball") from None
    if not isinstance(package, dict) or package.get("name") != PLUGIN_API_PACKAGE:
        raise VendoredPackageError(f"package/package.json name must be {PLUGIN_API_PACKAGE}")
    version = package.get("version")
    if not isinstance(version, str) or not EXACT_VERSION.fullmatch(version):
        raise VendoredPackageError("package/package.json version must be an exact version x.y.z")
    return version


def plugin_api_floor_errors(floor: tuple[int, int, int] | None, zcode, root: Path, name: str) -> list[str]:
    """engines.zcode 的下限不能低于构建时用的类型包版本。

    插件可能用到这个版本才有的能力；下限写低了，插件 API 较低的 ZCode 会判它兼容，
    调用时才报「方法不存在」。只比较版本号，不分析插件用了哪些能力。类型包必须写
    精确版本，或指向 vendor/ 里的临时 tarball，构建用的版本才是确定的；没有声明
    类型包的源码包不比较。
    """
    label = f"ui-plugins/{name}/package.json"
    source_package = root / label
    if not source_package.is_file():
        return []
    try:
        package = json.loads(source_package.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return [f"{label} must be valid JSON"]
    problems = []
    for field in ("dependencies", "devDependencies"):
        dependencies = package.get(field)
        if not isinstance(dependencies, dict) or PLUGIN_API_PACKAGE not in dependencies:
            continue
        declared = dependencies[PLUGIN_API_PACKAGE]
        version = declared if isinstance(declared, str) and EXACT_VERSION.fullmatch(declared) else None
        if version is None and isinstance(declared, str):
            try:
                version = vendored_package_version(declared, source_package.parent, root)
            except VendoredPackageError as exc:
                problems.append(f"{label}: {PLUGIN_API_PACKAGE} {declared}: {exc}")
                continue
        if version is None:
            problems.append(
                f"{label}: {PLUGIN_API_PACKAGE} must be an exact version x.y.z or a file: tarball "
                f"directly in {VENDOR_DIR}/, not {declared!r}"
            )
        elif floor is not None and floor < tuple(int(part) for part in version.split(".")):
            problems.append(f"extension.engines.zcode {zcode} is below {PLUGIN_API_PACKAGE} {version} used to build it")
    return problems


def extension_errors(manifest: dict, plugin_dir: Path, root: Path) -> list[str]:
    """清单 `extension` 键的静态检查。

    只看清单与源码包：CI 第一次运行 validate.py 时编译产物还不存在（dist/ 不进 Git），
    所以 `main` 指向的文件是否存在由 build_dist.py 在打包时检查。档位名不在这里枚举，
    宿主按自己的插件 API 版本判断。
    """
    extension = manifest.get("extension")
    if extension is None:
        return []
    if not isinstance(extension, dict):
        return ["extension must be an object"]
    problems = []
    engines = extension.get("engines")
    zcode = engines.get("zcode") if isinstance(engines, dict) else None
    engine = ENGINE_RANGE.fullmatch(zcode) if isinstance(zcode, str) else None
    if not engine:
        problems.append("extension.engines.zcode must be ^x.y.z or x.y.z")
    # API 1.x 的入口是 main、权限是 grants；2.0（rust 宿主的场景扩展）是 entry、permissions，页面从 pages[].entryDir 读。
    # 两种写法同一套规则：路径留在插件里，权限是名字的列表。名字本身由宿主按自己的 API 版本判断。
    for key in ("main", "entry"):
        if key in extension and not extension_main_inside(extension[key], plugin_dir):
            problems.append(f"extension.{key} must be a relative path inside the plugin")
    for key in ("grants", "permissions"):
        names = extension.get(key, [])
        if not isinstance(names, list) or not all(isinstance(name, str) and name.strip() for name in names):
            problems.append(f"extension.{key} must be an array of permission names")
    pages = extension.get("pages", [])
    for index, page in enumerate(pages if isinstance(pages, list) else []):
        entry_dir = page.get("entryDir") if isinstance(page, dict) else None
        if not extension_main_inside(entry_dir, plugin_dir):
            problems.append(f"extension.pages[{index}].entryDir must be a relative path inside the plugin")
    floor = tuple(int(part) for part in engine.groups()[1:]) if engine else None
    problems += plugin_api_floor_errors(floor, zcode, root, plugin_dir.name)
    return problems


def main() -> int:
    marketplace = load_json(ROOT / "marketplace.json")
    if marketplace is None:
        print("\n".join(errors))
        return 1

    for field in ("name", "owner", "plugins"):
        if field not in marketplace:
            err(f"marketplace.json: missing required field '{field}'")

    # Claude Code marketplace schema: description lives at the top level.
    if not marketplace.get("description"):
        err("marketplace.json: missing 'description'")
    validate_i18n("marketplace.json", marketplace, "description_i18n", ("en", "zh-CN"))

    entries = marketplace.get("plugins", [])
    if not isinstance(entries, list):
        err("marketplace.json: 'plugins' must be a list")
        entries = []

    seen: set[str] = set()
    registered_dirs: set[str] = set()

    for i, entry in enumerate(entries):
        label = f"marketplace.json plugins[{i}]"
        name = entry.get("name")
        if not name:
            err(f"{label}: missing 'name'")
            continue
        label = f"{label} ({name})"

        if not KEBAB.match(name):
            err(f"{label}: name must be kebab-case (lowercase letters, digits, hyphens)")
        if name in seen:
            err(f"{label}: duplicate plugin name")
        seen.add(name)

        for field in ("source", "description", "version"):
            if not entry.get(field):
                err(f"{label}: missing '{field}'")
        validate_i18n(label, entry, "description_i18n", ("en", "zh-CN"))

        version = entry.get("version", "")
        if version and not SEMVER.match(version):
            err(f"{label}: version '{version}' is not semver (X.Y.Z)")

        category = entry.get("category")
        if not category:
            err(f"{label}: missing 'category'")
        elif category not in CATEGORIES:
            err(
                f"{label}: category '{category}' not in allowed set "
                f"({', '.join(sorted(CATEGORIES))}); propose new categories via PR"
            )

        source = entry.get("source", "")
        try:
            plugin_dir = resolve_plugin_dir(entry, ROOT)
        except ValueError as exc:
            err(f"{label}: {exc}")
            continue
        registered_dirs.add(source[2:])
        if not plugin_dir.is_dir():
            err(f"{label}: source directory {source} does not exist")
            continue
        if plugin_dir.name != name:
            err(f"{label}: directory name '{plugin_dir.name}' does not match plugin name")
        for problem in tree_violations(plugin_dir, label):
            err(problem)

        manifest = load_json(plugin_manifest_path(plugin_dir))
        if manifest is None:
            continue
        if manifest.get("name") != name:
            err(f"{label}: plugin.json name '{manifest.get('name')}' does not match")
        if manifest.get("version") != version:
            err(
                f"{label}: plugin.json version '{manifest.get('version')}' "
                f"does not match marketplace version '{version}'"
            )
        if not manifest.get("description"):
            err(f"{label}: plugin.json missing 'description'")
        validate_i18n(f"{label}: plugin.json", manifest, "description_i18n", ("en", "zh-CN"))
        if manifest.get("description_i18n") != entry.get("description_i18n"):
            err(f"{label}: plugin.json description_i18n does not match marketplace entry")
        for problem in ui_surface_errors(manifest, plugin_dir):
            err(f"{label}: {problem}")
        for problem in extension_errors(manifest, plugin_dir, ROOT):
            err(f"{label}: {problem}")

    # Retain withdrawn source trees without making them installable catalog entries.
    unlisted = marketplace.get("unlistedPlugins", [])
    if not isinstance(unlisted, list):
        err("marketplace.json: 'unlistedPlugins' must be a list")
        unlisted = []
    for entry in unlisted:
        try:
            if not isinstance(entry, dict):
                raise ValueError("entry must be an object")
            plugin_dir = resolve_plugin_dir(entry, ROOT)
            if not plugin_dir.is_dir():
                raise ValueError("source directory does not exist")
            if entry["source"][2:] in registered_dirs:
                raise ValueError("source is already listed or unlisted")
            registered_dirs.add(entry["source"][2:])
        except ValueError as exc:
            err(f"marketplace.json unlistedPlugins: {exc}")

    for directory in PLUGIN_ROOTS:
        plugins_root = ROOT / directory
        if not plugins_root.is_dir():
            continue
        for child in sorted(plugins_root.iterdir()):
            if child.is_symlink():
                err(f"{directory}/{child.name}: symlink (not allowed)")
            elif (
                child.is_dir()
                and f"{directory}/{child.name}" not in registered_dirs
                and not (directory == "plugins" and child.name in TEMPLATE_DIRS)
            ):
                err(f"{directory}/{child.name}: directory not registered in marketplace.json")

    # Shared assets are published to the CDN by the same job; same rules apply.
    if (ROOT / "assets").is_dir():
        for problem in tree_violations(ROOT / "assets", "assets"):
            err(problem)

    if errors:
        print(f"FAIL: {len(errors)} problem(s)")
        for e in errors:
            print(f"  - {e}")
        return 1

    print(f"OK: {len(entries)} plugin(s) validated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
