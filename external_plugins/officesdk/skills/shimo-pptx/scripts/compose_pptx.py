"""Inspect an OfficeSDK-saved PPTX or add native groups, click builds and local GIFs to a new copy."""

import argparse
import hashlib
import json
import math
import os
import posixpath
import tempfile
from io import BytesIO
from itertools import count
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree as ET

P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
NS = {"p": P, "a": A, "r": R}


def tag(ns, name):
    return "{" + ns + "}" + name


def child(parent, qname, **attrs):
    namespace, local = qname.split(":")
    return ET.SubElement(
        parent, tag(NS[namespace], local), {k: str(v) for k, v in attrs.items()}
    )


def parse(data):
    return ET.fromstring(
        data, parser=ET.XMLParser(resolve_entities=False, no_network=True)
    )


def encode(root):
    return ET.tostring(root, encoding="UTF-8", xml_declaration=True, standalone=True)


def slide_paths(parts):
    owner = "ppt/presentation.xml"
    pres = parse(parts[owner])
    rels = {e.get("Id"): e for e in parse(parts["ppt/_rels/presentation.xml.rels"])}
    paths = []
    for element in pres.findall("p:sldIdLst/p:sldId", NS):
        rel = rels[element.get(tag(R, "id"))]
        target = rel.get("Target")
        paths.append(
            target.lstrip("/")
            if target.startswith("/")
            else posixpath.normpath(posixpath.join("ppt", target))
        )
    return paths


def shape_meta(element):
    return element.find("./*/p:cNvPr", NS)


def shape_map(tree):
    return {
        int(m.get("id")): el for el in tree for m in [shape_meta(el)] if m is not None
    }


def inventory(parts):
    result = []
    for page, path in enumerate(slide_paths(parts), 1):
        tree = parse(parts[path]).find("p:cSld/p:spTree", NS)
        result.append(
            {
                "page": page,
                "objects": [
                    {
                        "id": i,
                        "name": shape_meta(el).get("name", ""),
                        "kind": ET.QName(el).localname,
                        "text": " ".join(el.xpath(".//a:t/text()", namespaces=NS)),
                    }
                    for i, el in shape_map(tree).items()
                ],
            }
        )
    return result


def bounds(element):
    xform = next(
        (
            x
            for x in (
                element.find("p:spPr/a:xfrm", NS),
                element.find("p:grpSpPr/a:xfrm", NS),
                element.find("p:xfrm", NS),
            )
            if x is not None
        ),
        None,
    )
    if xform is None:
        raise ValueError(
            "A member inherits its geometry. Materialize the geometry before grouping."
        )
    off = xform.find("a:off", NS)
    ext = xform.find("a:ext", NS)
    x, y = int(off.get("x")), int(off.get("y"))
    w, h = int(ext.get("cx")), int(ext.get("cy"))
    angle = math.radians(int(xform.get("rot", 0)) / 60000)
    width = abs(w * math.cos(angle)) + abs(h * math.sin(angle))
    height = abs(w * math.sin(angle)) + abs(h * math.cos(angle))
    return (
        round(x + (w - width) / 2),
        round(y + (h - height) / 2),
        round(x + (w + width) / 2),
        round(y + (h + height) / 2),
    )


def create_group(tree, members, key, shape_id):
    if len(members) < 2 or len(set(members)) != len(members):
        raise ValueError(f"{key} requires at least two distinct members")
    mapping = shape_map(tree)
    objects = [mapping[i] for i in members]
    positions = sorted(tree.index(el) for el in objects)
    if positions != list(range(positions[0], positions[0] + len(objects))):
        raise ValueError(
            f"{key} would change the stacking order. Arrange its members consecutively."
        )
    coords = [bounds(el) for el in objects]
    x = min(v[0] for v in coords)
    y = min(v[1] for v in coords)
    w = max(1, max(v[2] for v in coords) - x)
    h = max(1, max(v[3] for v in coords) - y)
    group = ET.Element(tag(P, "grpSp"))
    nv = child(group, "p:nvGrpSpPr")
    child(nv, "p:cNvPr", id=shape_id, name=key)
    child(nv, "p:cNvGrpSpPr")
    child(nv, "p:nvPr")
    xf = child(child(group, "p:grpSpPr"), "a:xfrm")
    for node, attrs in [
        ("off", {"x": x, "y": y}),
        ("ext", {"cx": w, "cy": h}),
        ("chOff", {"x": x, "y": y}),
        ("chExt", {"cx": w, "cy": h}),
    ]:
        child(xf, "a:" + node, **attrs)
    objects.sort(key=tree.index)
    tree.insert(positions[0], group)
    for el in objects:
        group.append(el)


def condition(node, delay):
    child(child(node, "p:stCondLst"), "p:cond", delay=delay)


def behavior(parent, number, target, duration, attribute=None):
    b = child(parent, "p:cBhvr")
    n = child(b, "p:cTn", id=next(number), dur=duration, fill="hold")
    child(child(b, "p:tgtEl"), "p:spTgt", spid=target)
    if attribute:
        child(child(b, "p:attrNameLst"), "p:attrName").text = attribute
    return n


def add_effect(layer, number, target, spec, first):
    effect = spec.get("effect", "fade")
    if effect not in {"fade", "fly-up"}:
        raise ValueError(f"Unknown effect {effect}")
    duration = spec.get("duration_ms", 500)
    delay = spec.get("delay_ms", 0)
    if type(duration) is not int or duration < 1 or type(delay) is not int or delay < 0:
        raise ValueError("Invalid duration_ms or delay_ms")
    tn = child(
        child(layer, "p:par"),
        "p:cTn",
        id=next(number),
        presetID=10 if effect == "fade" else 2,
        presetClass="entr",
        presetSubtype=0 if effect == "fade" else 4,
        fill="hold",
        grpId=0,
        nodeType="clickEffect" if first else "withEffect",
    )
    condition(tn, delay)
    lst = child(tn, "p:childTnLst")
    show = child(lst, "p:set")
    condition(behavior(show, number, target, 1, "style.visibility"), 0)
    child(child(show, "p:to"), "p:strVal", val="visible")
    if effect == "fade":
        transition = child(lst, "p:animEffect", transition="in", filter="fade")
        behavior(transition, number, target, duration)
    else:
        for prop, start in [("ppt_x", "#ppt_x"), ("ppt_y", "1+#ppt_h/2")]:
            anim = child(lst, "p:anim", calcmode="lin", valueType="num")
            behavior(anim, number, target, duration, prop)
            anim.find("p:cBhvr", NS).set("additive", "base")
            vals = child(anim, "p:tavLst")
            for time, val in [(0, start), (100000, "#" + prop)]:
                child(
                    child(child(vals, "p:tav", tm=time), "p:val"), "p:strVal", val=val
                )


def make_timing(clicks, shape_ids, keys):
    timing = ET.Element(tag(P, "timing"))
    numbers = count(1)
    top = child(
        child(child(timing, "p:tnLst"), "p:par"),
        "p:cTn",
        id=next(numbers),
        dur="indefinite",
        restart="never",
        nodeType="tmRoot",
    )
    seq = child(child(top, "p:childTnLst"), "p:seq", concurrent=1, nextAc="seek")
    main = child(seq, "p:cTn", id=next(numbers), dur="indefinite", nodeType="mainSeq")
    batches = child(main, "p:childTnLst")
    animated = set()
    for batch in clicks:
        if not batch:
            raise ValueError("An empty click has no effect")
        gate = child(child(batches, "p:par"), "p:cTn", id=next(numbers), fill="hold")
        condition(gate, "indefinite")
        group = child(
            child(child(gate, "p:childTnLst"), "p:par"),
            "p:cTn",
            id=next(numbers),
            fill="hold",
        )
        condition(group, 0)
        layer = child(group, "p:childTnLst")
        for idx, spec in enumerate(batch):
            target = keys.get(spec["target"], spec["target"])
            if target not in shape_ids or target in animated:
                raise ValueError(f"Missing or repeated entrance target {target}")
            animated.add(target)
            add_effect(layer, numbers, target, spec, idx == 0)
    for name, evt in [("prevCondLst", "onPrev"), ("nextCondLst", "onNext")]:
        child(
            child(
                child(child(seq, "p:" + name), "p:cond", evt=evt, delay=0), "p:tgtEl"
            ),
            "p:sldTgt",
        )
    builds = child(timing, "p:bldLst")
    for target in sorted(animated):
        child(builds, "p:bldP", spid=target, grpId=0)
    return timing


def add_gif(parts, slide_path, tree, spec, base):
    target = shape_map(tree).get(spec["target"])
    if target is None or target.tag != tag(P, "pic"):
        raise ValueError("GIF target must be a top-level picture")
    data = (base / spec["gif"]).read_bytes()
    from PIL import Image

    if not data.endswith(b";"):
        raise ValueError("GIF trailer missing")
    with Image.open(BytesIO(data)) as gif:
        if gif.format != "GIF" or gif.n_frames < 2:
            raise ValueError("Expected a decodable, animated GIF")
        for index in range(gif.n_frames):
            gif.seek(index)
            gif.load()
    folder, name = posixpath.split(slide_path)
    rel_path = folder + "/_rels/" + name + ".rels"
    rels = parse(parts[rel_path])
    digest = hashlib.sha256(data).hexdigest()[:24]
    media = "ppt/media/motion-" + digest + ".gif"
    parts[media] = data
    relid = "rIdMotion" + digest
    if any(
        r.get("Id") == relid and r.get("Target") != posixpath.relpath(media, folder)
        for r in rels
    ):
        raise ValueError("Media relationship collision")
    if not any(r.get("Id") == relid for r in rels):
        ET.SubElement(
            rels,
            tag(REL, "Relationship"),
            Id=relid,
            Type=R + "/image",
            Target=posixpath.relpath(media, folder),
        )
    target.find("p:blipFill/a:blip", NS).set(tag(R, "embed"), relid)
    parts[rel_path] = encode(rels)
    ct = parse(parts["[Content_Types].xml"])
    if not any(n.get("Extension", "").lower() == "gif" for n in ct):
        ET.SubElement(ct, tag(CT, "Default"), Extension="gif", ContentType="image/gif")
        parts["[Content_Types].xml"] = encode(ct)


def compose(parts, plan, base):
    paths = slide_paths(parts)
    seen = set()
    for page in plan["pages"]:
        i = page["page"]
        if type(i) is not int or i not in range(1, len(paths) + 1) or i in seen:
            raise ValueError(f"Missing or repeated page {i}")
        seen.add(i)
        path = paths[i - 1]
        root = parse(parts[path])
        tree = root.find("p:cSld/p:spTree", NS)
        if (page.get("clicks") or page.get("groups")) and root.xpath(
            ".//p:timing", namespaces=NS
        ):
            raise ValueError(
                f"Page {i} already has a timeline. Preserve it or author the new builds on a fresh page."
            )
        for medium in page.get("media", []):
            add_gif(parts, path, tree, medium, base)
        largest = max(int(n.get("id")) for n in tree.iter(tag(P, "cNvPr")))
        names = {n.get("name") for n in tree.iter(tag(P, "cNvPr"))}
        keys = {}
        for group in page.get("groups", []):
            key = group["key"]
            if not isinstance(key, str) or not key or key in names:
                raise ValueError(f"Invalid or repeated group name {key}")
            largest += 1
            names.add(key)
            keys[key] = largest
            create_group(tree, group["members"], key, largest)
        if page.get("clicks"):
            timing = make_timing(page["clicks"], shape_map(tree), keys)
            ext = root.find("p:extLst", NS)
            root.insert(root.index(ext) if ext is not None else len(root), timing)
        parts[path] = encode(root)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--plan", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if bool(args.plan) != bool(args.output):
        parser.error("--plan and --output are supplied together")
    with ZipFile(args.source) as package:
        parts = {p: package.read(p) for p in package.namelist()}
    if not args.plan:
        print(json.dumps(inventory(parts), ensure_ascii=False, indent=2))
        return
    if args.output.exists():
        parser.error("Choose a new output path; this tool preserves existing files")
    compose(
        parts,
        json.loads(args.plan.read_text(encoding="utf-8")),
        args.plan.resolve().parent,
    )
    with tempfile.NamedTemporaryFile(
        dir=args.output.parent, prefix=".pptx-", delete=False
    ) as out:
        tmp = Path(out.name)
    try:
        with ZipFile(tmp, "w", ZIP_DEFLATED) as z:
            for name, payload in parts.items():
                z.writestr(name, payload)
        with ZipFile(tmp) as z:
            if z.testzip():
                raise ValueError("Invalid output archive")
        os.link(tmp, args.output)
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
