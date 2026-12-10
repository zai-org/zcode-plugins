"""Patch a copy by semantic id, preserving unrelated package members and intervening user edits."""

from io import BytesIO
import json, posixpath, re
from native import (
    parts,
    parse,
    encode,
    slide_paths,
    Presentation,
    check,
)
from planning import plan, lines
from compose_pptx import shape_meta, bounds, NS, A, P, R, tag

C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
X = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def rel(pkg, path, rid):
    base, name = posixpath.split(path)
    es = parse(pkg[base + "/_rels/" + name + ".rels"])
    e = next(e for e in es if e.get("Id") == rid)
    check(
        e.get("TargetMode") != "External", "External data must be updated in its source"
    )
    dest = e.get("Target")
    return (
        dest.lstrip("/")
        if dest.startswith("/")
        else posixpath.normpath(posixpath.join(base, dest))
    )


def gettext(e):
    return "\n".join("".join(p.itertext()) for p in e.findall("a:p", NS))


def rewrite(e, old, new):
    ps = e.findall("a:p", NS)
    op = old.split("\n")
    np = new.split("\n")
    check(len(op) == len(np) == len(ps), "Changing paragraph count requires reflow")
    for p, a, b in zip(ps, op, np):
        if a == b:
            continue
        ts = p.findall(".//a:t", NS)
        check(
            len(ts) == 1 and ts[0].text == a,
            "Rich text or modified content requires a run-specific change",
        )
        ts[0].text = b


def findshape(roots, name):
    found = [
        (p, m.getparent().getparent())
        for p, r in roots.items()
        for m in r.iter(tag(P, "cNvPr"))
        if m.get("name") == name
    ]
    check(len(found) == 1, "Object absent or ambiguous after reopen: " + name)
    return found[0]


def chart_change(pkg, path, sh, before, after):
    from openpyxl import load_workbook

    cp = rel(pkg, path, sh.find(".//" + tag(C, "chart")).get(tag(R, "id")))
    chart = parse(pkg[cp])
    bookpath = rel(pkg, cp, chart.find(tag(C, "externalData")).get(tag(R, "id")))
    wb = load_workbook(BytesIO(pkg[bookpath]), data_only=False)
    ws = wb.active
    series = list(chart.iter(tag(C, "ser")))
    check(len(series) == len(before["series"]), "Series count changed")
    check(
        [x.value for x in ws["A"][1:]] == before["categories"],
        "Workbook category order changed",
    )
    changes = 0
    for i, (ser, a, b) in enumerate(zip(series, before["series"], after["series"])):
        check(ws.cell(1, i + 2).value == a["name"], "Series order changed")
        points = {
            int(n.get("idx")): n.find(tag(C, "v"))
            for n in ser.findall("c:val/c:numRef/c:numCache/c:pt", {"c": C})
        }
        check(
            set(points) == set(range(len(a["values"]))), "Missing or reordered points"
        )
        for j, (old, new) in enumerate(zip(a["values"], b["values"])):
            cell = ws.cell(j + 2, i + 2)
            check(
                cell.value == old and float(points[j].text) == old,
                "Chart or workbook changed independently. Reconcile before updating.",
            )
            if new != old:
                points[j].text = str(new)
                cell.value = new
                changes += 1
    if changes:
        check(
            sum(
                1
                for v in pkg
                if v.startswith("ppt/charts/_rels/")
                and bookpath.split("/")[-1].encode() in pkg[v]
            )
            == 1,
            "Shared workbook requires explicit reconciliation",
        )
        stream = BytesIO()
        wb.save(stream)
        from package_metadata import workbook
        pkg[bookpath] = workbook(stream.getvalue(), pkg[bookpath])
        pkg[cp] = encode(chart)


def revise(src, manifest, patch):
    spec = json.loads(json.dumps(manifest["spec"]))
    old = manifest["plan"]
    check(
        set(patch) <= set(["values", "text"]) and patch,
        "Only values and text patches supported",
    )
    for k, series in patch.get("values", {}).items():
        data = spec["data"][k]
        for name, cats in series.items():
            ser = next((s for s in data["series"] if s["name"] == name), None)
            check(ser is not None, "Unknown series " + name)
            for cat, v in cats.items():
                ser["values"][data["categories"].index(cat)] = v
    new = plan(spec)
    pkg = parts(src)
    roots = {p: parse(pkg[p]) for p in slide_paths(pkg)}
    dirty = set()
    changed = []
    conflicts = []
    review = []

    def mapping(d):
        return {p["id"] + "." + o["id"]: o for p in d["pages"] for o in p["objects"]}

    before = mapping(old)
    after = mapping(new)
    check(set(before) == set(after), "Layout changed. Replan on a copy.")
    for p in new["pages"]:
        ref = next(a for a in old["pages"] if a["id"] == p["id"])
        if p["notes"] != ref["notes"]:
            slide, sh = findshape(roots, p["id"] + "." + p["objects"][0]["id"])
            folder, name = posixpath.split(slide)
            rr = parse(pkg[folder + "/_rels/" + name + ".rels"])
            dest = rel(
                pkg,
                slide,
                next(e.get("Id") for e in rr if e.get("Type").endswith("/notesSlide")),
            )
            root = parse(pkg[dest])
            el = root.xpath(
                ".//p:sp[p:nvSpPr/p:nvPr/p:ph[@type='body']]/p:txBody", namespaces=NS
            )[0]
            if gettext(el) != ref["notes"]:
                conflicts.append(p["id"] + ".notes")
            else:
                rewrite(el, ref["notes"], p["notes"])
                pkg[dest] = encode(root)
                changed.append(p["id"] + ".notes")
        if patch.get("values") and any(
            o.get("dataset") in patch["values"] for o in p["objects"]
        ):
            review.append(p["id"])
    for name in before:
        a, b = before[name], after[name]
        kind = a["kind"]
        if a == b:
            continue
        path, sh = findshape(roots, name)
        if kind == "chart":
            chart_change(pkg, path, sh, a["data"], b["data"])
            changed.append(name)
        elif kind == "table":
            cells = sh.findall(".//a:tr", NS)
            check(len(cells) == len(a["rows"]), "Table structure changed")
            for i, (ra, rb) in enumerate(zip(a["rows"], b["rows"])):
                row = cells[i].findall("a:tc/a:txBody", NS)
                check(len(row) == len(ra), "Column count changed")
                for j, (va, vb) in enumerate(zip(ra, rb)):
                    if va == vb:
                        continue
                    check(
                        gettext(row[j]) == va,
                        "Table cell changed manually. Reconcile before updating.",
                    )
                    check(
                        lines(vb, a["box"][2] / len(ra) - 20, 15) * 20
                        <= a["box"][3] / len(cells),
                        "Table update needs reflow",
                    )
                    rewrite(row[j], va, vb)
                    dirty.add(path)
                    changed.append(f"{name}[{i},{j}]")
        elif kind == "text":
            el = sh.find("p:txBody", NS)
            if gettext(el) != a["text"]:
                conflicts.append(name)
                continue
            check(a.get("size") == b.get("size"), "Text update needs reflow: " + name)
            if a.get("runs"):
                ts = el.findall(".//a:t", NS)
                check(len(ts) == len(a["runs"]) == len(b["runs"]), "Run count changed")
                for t, r, v in zip(ts, a["runs"], b["runs"]):
                    check(t.text == r["text"], "Run changed manually")
                    t.text = v["text"]
            else:
                rewrite(el, a["text"], b["text"])
            dirty.add(path)
            changed.append(name)
        else:
            raise ValueError("Unsupported dynamic element " + name)
    for name, pair in patch.get("text", {}).items():
        check(
            name in after
            and after[name]["kind"] == "text"
            and name not in changed + conflicts,
            "Invalid or conflicting text target",
        )
        path, sh = findshape(roots, name)
        el = sh.find("p:txBody", NS)
        check(gettext(el) == pair["from"], "Expected text was changed")
        a = after[name]
        check(
            lines(pair["to"], a["box"][2], a["size"]) * a["size"] * 1.32 <= a["box"][3],
            "Manual text needs reflow",
        )
        rewrite(el, pair["from"], pair["to"])
        dirty.add(path)
        changed.append(name)
    check(changed or conflicts, "Patch has no effect")
    for p in dirty:
        pkg[p] = encode(roots[p])
    return pkg, dict(
        spec=spec,
        plan=new,
        revision=dict(changed=changed, protected=conflicts, reviewClaims=review),
    )


def extract(src):
    prs = Presentation(str(src))
    check(
        abs(prs.slide_width / prs.slide_height - 16 / 9) < 0.001,
        "Master extraction currently supports 16:9",
    )

    def slots(s):
        return [
            dict(
                name=p.name,
                idx=p.placeholder_format.idx,
                type=str(p.placeholder_format.type),
                box=[
                    round((getattr(p, k) or 0) / 12700, 3)
                    for k in ("left", "top", "width", "height")
                ],
            )
            for p in s.placeholders
        ]

    info = dict(
        size=[prs.slide_width.pt, prs.slide_height.pt],
        masters=[
            dict(
                name=m.name,
                slots=slots(m),
                layouts=[dict(name=l.name, slots=slots(l)) for l in m.slide_layouts],
            )
            for m in prs.slide_masters
        ],
    )
    for x in list(prs.slides._sldIdLst):
        prs.part.drop_rel(x.rId)
        prs.slides._sldIdLst.remove(x)
    # Erase the original preview and presentation-level author metadata.
    for r in list(prs.part.package._rels.values()):
        if r.reltype.endswith("/thumbnail"):
            prs.part.package._rels.pop(r.rId)
    for prop in (
        "title",
        "subject",
        "author",
        "keywords",
        "comments",
        "last_modified_by",
        "category",
        "identifier",
    ):
        setattr(prs.core_properties, prop, "")
    stream = BytesIO()
    prs.save(stream)
    pkg = parts(stream)
    from package_metadata import properties
    properties(pkg)
    check(
        not any(
            n.startswith(
                ("ppt/slides/slide", "ppt/notesSlides/notesSlide", "ppt/embeddings/")
            )
            for n in pkg
        ),
        "Template retains source slides or embedded data",
    )
    return pkg, info


def audit(file):
    pkg = parts(file)
    paths = slide_paths(pkg)
    pages = []
    errors = []
    warnings = []
    pr = parse(pkg["ppt/presentation.xml"]).find("p:sldSz", NS)
    w, h = int(pr.get("cx")), int(pr.get("cy"))
    for name, blob in pkg.items():
        if name.endswith(".rels"):
            for e in parse(blob):
                if e.get("TargetMode") == "External":
                    continue
                target = e.get("Target")
                key = (
                    target.lstrip("/")
                    if target.startswith("/")
                    else posixpath.normpath(
                        posixpath.join(
                            posixpath.dirname(posixpath.dirname(name)), target
                        )
                    )
                )
                if key not in pkg:
                    errors.append("Broken link " + key)
    for path in paths:
        root = parse(pkg[path])
        ids = [m.get("id") for m in root.iter(tag(P, "cNvPr"))]
        if len(ids) != len(set(ids)):
            errors.append(path + " duplicate shape id")
        targets = {m.get("spid") for m in root.iter(tag(P, "spTgt"))}
        if not targets.issubset(ids):
            errors.append(path + " missing animation target")
        boxes = []
        for sh in root.find("p:cSld/p:spTree", NS):
            meta = shape_meta(sh)
            if meta is None:
                continue
            try:
                x, y, r, b = bounds(sh)
            except (ValueError, AttributeError):
                continue
            if min(x, y) < -12700 or r > w + 12700 or b > h + 12700:
                warnings.append(path + " out of bounds " + str(meta.get("name")))
            if sh.find("p:txBody", NS) is not None and sh.findall(".//a:t", NS):
                for a, d, f, g, n in boxes:
                    if min(r, f) - max(x, a) > 12700 and min(b, g) - max(y, d) > 12700:
                        warnings.append(
                            path + " text box overlap " + n + " " + meta.get("name", "")
                        )
                boxes.append((x, y, r, b, meta.get("name", "")))
        pages.append(
            dict(
                name=root.find("p:cSld", NS).get("name"),
                groups=len(list(root.iter(tag(P, "grpSp")))),
                charts=len(list(root.iter(tag(C, "chart")))),
                tables=len(list(root.iter(tag(A, "tbl")))),
                paths=len(list(root.iter(tag(A, "custGeom")))),
                gradients=len(list(root.iter(tag(A, "gradFill")))),
                clicks=len(
                    root.xpath(".//p:cTn[@nodeType='clickEffect']", namespaces=NS)
                ),
                transition=root.find("p:transition", NS) is not None,
                objects=len(ids) - 1,
            )
        )
    return dict(
        pages=pages,
        embeddedBooks=sum(k.endswith(".xlsx") for k in pkg),
        notes=sum(
            bool(re.fullmatch(r"ppt/notesSlides/notesSlide\d+.xml", k)) for k in pkg
        ),
        errors=errors,
        warnings=warnings,
    )
