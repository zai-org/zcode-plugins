from __future__ import annotations

import shutil
from datetime import date
from pathlib import Path

import yaml

from .config import DEFAULT_PATHS, LAYOUTS, STACKS
from .layouts import LAYOUT_RETRO, LAYOUT_SPECS, checks_for, npm_name, package_name

BUNDLED_TEMPLATES = Path(__file__).resolve().parent / "templates"

# `.agents/` is gitignored inside the galadon repo itself, and npm drops every
# `.gitignore` from the published tarball, so templates store the leading dot
# under a neutral name and the renderer maps it back.
PATH_ALIASES = {"__agents__": ".agents", "gitignore": ".gitignore"}

# Shared by every non-none layout: the spec truth layer plus the files that are
# byte-identical across layouts (`.agents/` slots and READMEs, the wiki /
# openspec / scripts READMEs, `.gitignore`, `openspec/config.yaml`). It renders
# before the layout's `common/` layer so a layout can override a file; `plugin`
# does, with its CLI/packaging-specific versions.
SHARED_LAYER = "_shared"

# Base stubs a layout replaces with a real layer: layouts generate code under
# `src/` and move the retro into `wiki/progress/`, so the base README and the
# root retro stub would be wrong or duplicated.
LAYOUT_SUPERSEDES = frozenset({"src/README.md", "wiki/retro.md"})


class TemplateError(ValueError):
    pass


_UNSAFE_NAME_CHARS = frozenset("\"'`:{}[]#*&!|>%@?,")


def _validate_project_name(name: str) -> None:
    """Reject names that cannot be embedded cleanly as plain YAML/JSON/code text."""
    if "/" in name or "\\" in name:
        raise TemplateError(f"project name must not contain a path separator: {name}")
    if name in {".", ".."}:
        raise TemplateError(f"project name must not be a path component: {name}")
    if not name or name != name.strip():
        raise TemplateError(
            f"project name must not be empty or have leading or trailing whitespace: {name!r}"
        )
    if any(not char.isprintable() for char in name):
        raise TemplateError(
            f"project name must not contain control characters: {name!r}"
        )
    bad = sorted({char for char in name if char in _UNSAFE_NAME_CHARS})
    if bad:
        raise TemplateError(
            "project name contains unsupported characters "
            f"({', '.join(repr(char) for char in bad)}): {name!r}"
        )
    try:
        parsed = yaml.safe_load(f"project: {name}\n")
    except yaml.YAMLError as exc:
        raise TemplateError(f"project name is not a plain YAML string: {name!r}") from exc
    if not isinstance(parsed, dict) or not isinstance(parsed.get("project"), str) or parsed["project"] != name:
        raise TemplateError(
            f"project name must be a plain string (not a YAML boolean, number or null): {name!r}"
        )


def _file_mode(source: Path, relative: Path) -> int:
    """The mode a rendered file gets. The wrappers a scaffold promises are
    runnable (`bin/*`, `scripts/*.sh`) are executable wherever they came from:
    a zip install delivers every template as a plain 0644 file, and copying
    that mode made the scaffold's own entry points refuse to run."""
    mode = source.stat().st_mode & 0o777
    runnable = relative.parent == Path("bin") or (
        relative.parent == Path("scripts") and relative.suffix == ".sh"
    )
    return mode | 0o111 if runnable else mode


class FileTemplateProvider:
    """Renders `templates/`: base, then the profile, then the layout layers.

    Rendering only ever adds files. Whatever the project already has is kept
    and reported under `skipped`, so `init` into an existing project can never
    overwrite a README, a spec or a hand-written `galadon.yaml`.
    """

    def __init__(self, templates_dir: Path | None = None) -> None:
        self.templates_dir = templates_dir or BUNDLED_TEMPLATES

    def profiles(self) -> list[str]:
        directory = self.templates_dir / "profiles"
        if not directory.is_dir():
            return []
        return sorted(path.name for path in directory.iterdir() if path.is_dir())

    def _files(self, directory: Path) -> list[Path]:
        if not directory.is_dir():
            return []
        # pip compiles the .py templates when it installs the package.
        return sorted(
            path
            for path in directory.rglob("*")
            if path.is_file()
            and "__pycache__" not in path.parts
            and path.suffix != ".pyc"
        )

    def _relative(self, source: Path, layer: Path, values: dict[str, str]) -> Path:
        parts: list[str] = []
        for part in source.relative_to(layer).parts:
            part = PATH_ALIASES.get(part, part)
            for key, value in values.items():
                part = part.replace(key, value)
            if "{{" in part:
                raise TemplateError(f"unknown placeholder in template path: {source}")
            parts.append(part)
        rendered = Path(*parts)
        return rendered.with_suffix("") if source.suffix == ".tmpl" else rendered

    def render(
        self,
        root: Path,
        profile: str,
        role: str,
        name: str,
        layout: str = "none",
        stack: str = "python",
    ) -> dict[str, list[str]]:
        if layout not in LAYOUTS:
            raise TemplateError(f"unknown layout: {layout}")
        if stack not in STACKS:
            raise TemplateError(f"unknown stack: {stack}")
        _validate_project_name(name)
        effective_stack = stack if layout != "none" else "none"

        base = self.templates_dir / "base"
        overlay = self.templates_dir / "profiles" / profile
        if not base.is_dir():
            raise TemplateError(f"missing template base: {base}")
        if not overlay.is_dir():
            raise TemplateError(f"unknown template profile: {profile}")

        # Explicit order: base, profile, shared, layout/common, layout/<stack>.
        # Later layers win, so a layout may override a shared file; `none`
        # never renders the shared layer.
        layers: list[tuple[Path, bool]] = [(base, True), (overlay, False)]
        if layout != "none":
            shared = self.templates_dir / "layouts" / SHARED_LAYER
            if not shared.is_dir():
                raise TemplateError(f"missing shared layout template: {shared}")
            layers.append((shared, False))
            layout_root = self.templates_dir / "layouts" / layout
            common = layout_root / "common"
            if not common.is_dir():
                raise TemplateError(f"missing layout common template: {common}")
            layers.append((common, False))
            if effective_stack != "none":
                stack_owner = LAYOUT_SPECS[layout].stack_templates or layout
                stack_dir = layout_root.parent / stack_owner / effective_stack
                if not stack_dir.is_dir():
                    raise TemplateError(
                        f"missing template stack {effective_stack} for layout {layout}: {stack_dir}"
                    )
                layers.append((stack_dir, False))

        build_check, test_check = checks_for(layout, effective_stack, name)
        values = {
            "{{PROJECT}}": name,
            "{{PACKAGE}}": package_name(name),
            "{{NPM_NAME}}": npm_name(name),
            "{{TEMPLATE}}": profile,
            "{{ROLE}}": role,
            "{{LAYOUT}}": layout,
            "{{STACK}}": effective_stack,
            "{{RETRO}}": LAYOUT_RETRO if layout != "none" else DEFAULT_PATHS["retro"],
            "{{BUILD_CHECK}}": build_check,
            "{{TEST_CHECK}}": test_check,
            "{{DATE}}": date.today().isoformat(),
        }

        written: list[str] = []
        skipped: list[str] = []
        written_targets: set[Path] = set()
        for layer, is_base in layers:
            for source in self._files(layer):
                relative = self._relative(source, layer, values)
                if is_base and layout != "none" and relative.as_posix() in LAYOUT_SUPERSEDES:
                    continue
                target = root / relative
                if target.exists() and target not in written_targets:
                    skipped.append(str(relative))
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                if source.suffix == ".tmpl":
                    text = source.read_text(encoding="utf-8")
                    for key, value in values.items():
                        text = text.replace(key, value)
                    if "{{" in text:
                        raise TemplateError(f"unknown placeholder in template: {source}")
                    target.write_text(text, encoding="utf-8")
                else:
                    shutil.copyfile(source, target)
                target.chmod(_file_mode(source, relative))
                written.append(str(relative))
                written_targets.add(target)
        return {"written": sorted(set(written)), "skipped": sorted(set(skipped))}
