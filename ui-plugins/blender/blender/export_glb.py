"""Read-only Blender helper: export the opened .blend scene to a single GLB file.

Runs inside a short-lived `blender --background --factory-startup` process and
never modifies or saves the source `.blend` file.
"""

from __future__ import annotations

import os
import sys
import tempfile

import addon_utils
import bpy


def parse_output_path(argv: list[str]) -> str:
    if "--" not in argv:
        raise SystemExit("Usage: export_glb.py -- <output.glb>")
    rest = argv[argv.index("--") + 1 :]
    if len(rest) != 1 or not rest[0].strip():
        raise SystemExit("Usage: export_glb.py -- <output.glb>")
    return os.path.abspath(rest[0])


def ensure_gltf_exporter() -> None:
    if hasattr(bpy.ops.export_scene, "gltf"):
        return
    addon_utils.enable("io_scene_gltf2", default_set=False, persistent=False)
    if not hasattr(bpy.ops.export_scene, "gltf"):
        raise RuntimeError("Blender glTF 2.0 exporter (io_scene_gltf2) is unavailable")


def export_glb(output_path: str) -> None:
    ensure_gltf_exporter()
    out_dir = os.path.dirname(output_path)
    os.makedirs(out_dir, exist_ok=True)

    fd, tmp_path = tempfile.mkstemp(prefix=".export-", suffix=".glb", dir=out_dir)
    os.close(fd)

    try:
        props = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
        kwargs: dict[str, object] = {
            "filepath": tmp_path,
            "export_format": "GLB",
        }
        desired: dict[str, object] = {
            "use_selection": False,
            "use_visible": True,
            "export_apply": True,
            "export_yup": True,
            "export_materials": "EXPORT",
            "export_texcoords": True,
            "export_normals": True,
            "export_cameras": False,
            "export_lights": False,
            "export_animations": False,
        }
        for key, value in desired.items():
            if key in props:
                kwargs[key] = value

        result = bpy.ops.export_scene.gltf(**kwargs)
        if "FINISHED" not in result:
            raise RuntimeError(f"glTF export did not finish: {result}")
        if not os.path.isfile(tmp_path) or os.path.getsize(tmp_path) == 0:
            raise RuntimeError("glTF export produced an empty file")

        os.replace(tmp_path, output_path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def main() -> None:
    output_path = parse_output_path(sys.argv)
    export_glb(output_path)


if __name__ == "__main__":
    main()
