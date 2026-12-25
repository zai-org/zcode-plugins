"""Compile official icon metadata to a deterministic, data-only snapshot."""
import json
import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path

INDEX_PATH = "assets/icons.v1.json"
MAX_BYTES = 16 * 1024
MAX_NODES = 64
NUMBER = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
GEOMETRY = {
    "path": "d", "circle": "cx cy r", "ellipse": "cx cy rx ry",
    "line": "x1 y1 x2 y2", "rect": "x y width height rx ry",
    "polygon": "points", "polyline": "points",
}
PAINT = {
    "stroke": ("currentColor", "none"), "fill": ("currentColor", "none"),
    "strokeLinecap": ("round", "square", "butt"),
    "strokeLinejoin": ("round", "bevel", "miter"),
    "fillRule": ("evenodd", "nonzero"), "strokeWidth": (),
}
LUCIDE = dict(stroke="currentColor", strokeWidth="2", fill="none",
              strokeLinecap="round", strokeLinejoin="round")
SVG_NS = "{http://www.w3.org/2000/svg}"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(value):
    require(re.fullmatch(NUMBER, value) and math.isfinite(float(value)), "invalid number")
    return float(value)


def numbers(value):
    return [number(n) for n in re.split(r"\s*,\s*|\s+", value.strip())]


def check_path(value):
    arity = dict(M=2, L=2, H=1, V=1, C=6, S=4, Q=4, T=2, A=7, Z=0)
    parts = re.split(r"([MmLlHhVvCcSsQqTtAaZz])", value.strip())
    require(not parts[0] and len(parts) > 1 and parts[1].upper() == "M", "invalid path")
    for command, params in zip(parts[1::2], parts[2::2]):
        count = arity[command.upper()]
        require(not re.search(r"^\s*,|,\s*$|,\s*,", params), "invalid separator")
        args = re.findall(NUMBER, params)
        require(not re.sub(NUMBER, "", params).strip(" ,\t\r\n"), "invalid path data")
        require((args and len(args) % count == 0) if count else not args, "invalid path arity")
        for i, arg in enumerate(args):
            number(arg)
            if count == 7 and i % 7 in (3, 4):
                require(arg in ("0", "1"), "invalid arc flag")


def attributes(attrs, shape=None):
    require(isinstance(attrs, dict), "expected attributes")
    allowed = GEOMETRY[shape].split() if shape else []
    result = {}
    for raw, val in attrs.items():
        key = re.sub("-([a-z])", lambda m: m[1].upper(), raw)
        require(key in PAINT or key in allowed, f"unsupported attribute {raw}")
        require(type(val) in (str, int, float) and key not in result, f"invalid {raw}")
        value = str(val)
        if PAINT.get(key):
            require(value in PAINT[key], f"invalid {key}")
        elif key == "d":
            check_path(value)
        elif key == "points":
            coords = numbers(value)
            require(len(coords) >= 4 and len(coords) % 2 == 0, "invalid points")
        elif key in ("width", "height", "r", "rx", "ry", "strokeWidth"):
            require(number(value) >= 0, f"negative {key}")
        else:
            number(value)
        result[key] = value
    if shape in ("polygon", "polyline", "path"):
        require(allowed[0] in result, f"missing {allowed[0]}")
    return result


def glyph(source):
    defaults, view, nodes = LUCIDE, "0 0 24 24", source
    if isinstance(source, str):
        require(not any(token in source for token in ("<!", "<?", "&")), "unsupported XML")
        root = ET.fromstring(source)
        ns = SVG_NS if root.tag == SVG_NS + "svg" else ""
        require(root.tag == ns + "svg" and not (root.text or "").strip(), "expected svg")
        view = root.attrib.pop("viewBox", "")
        box = numbers(view)
        require(len(box) == 4 and min(box[2:]) > 0, "invalid viewBox")
        # 导出工具常附带画板尺寸。只保留坐标系，实际尺寸由展示入口决定。
        for key in ("width", "height"):
            if key in root.attrib:
                require(number(root.attrib.pop(key)) > 0, f"invalid {key}")
        defaults = attributes(root.attrib)
        nodes = []
        for child in root:
            require(child.tag.startswith(ns) and not len(child) and
                    not (child.text or "").strip() and not (child.tail or "").strip(),
                    "expected flat shapes")
            nodes.append([child.tag[len(ns):], child.attrib])
    require(isinstance(nodes, list) and 0 < len(nodes) <= MAX_NODES, "invalid node count")
    result = []
    for node in nodes:
        require(isinstance(node, list) and len(node) == 2, "expected [shape, attributes]")
        shape, attrs = node
        require(isinstance(shape, str) and shape in GEOMETRY, "unsupported shape")
        if isinstance(source, list) and isinstance(attrs, dict):
            attrs = {k: v for k, v in attrs.items() if k != "key"}
        result.append([shape, {**defaults, **attributes(attrs, shape)}])
    return {"viewBox": view, "nodes": result}


def read_icon(path):
    try:
        require(path.stat().st_size <= MAX_BYTES, "icon config too large")
        config = json.loads(path.read_text(encoding="utf-8"))
        require(isinstance(config, dict) and config and config.keys() <= {"bg", "svg"},
                "expected bg and/or svg")
        if "bg" in config:
            bg = config["bg"]
            if isinstance(bg, dict):
                require(bg.keys() == {"light", "dark"}, "expected light and dark")
            for color in bg.values() if isinstance(bg, dict) else [bg]:
                require(isinstance(color, str) and re.fullmatch("#[a-fA-F0-9]{6}", color),
                        "expected #RRGGBB")
        if "svg" in config:
            config["svg"] = glyph(config["svg"])
        return config
    except (ValueError, ET.ParseError, RecursionError) as exc:
        raise ValueError(f"{path}: {exc}") from exc


def write_index(configs: list[Path], output: Path):
    icons = {}
    for path in configs:
        name = path.parent.name
        require(re.fullmatch("[a-z0-9][a-z0-9-]*", name) and path.with_name("icon.png").is_file(),
                f"{path}: expected plugin name and sibling icon.png")
        icons[name] = read_icon(path)
    data = json.dumps({"version": 1, "icons": icons}, sort_keys=True, separators=(",", ":"))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes((data + "\n").encode())
