"""Shared editorial plan, layout, bindings and validation. Units are 960x540 points."""

import re, math, unicodedata
from copy import deepcopy
from statistics import mean

W, H = 960, 540
BASE = dict(
    ink="102E38",
    accent="007C78",
    paper="FFFFFF",
    muted="46616B",
    pop="D2F870",
    soft="E4F2EE",
    font="Microsoft YaHei",
)
TOKEN = re.compile(r"\{\{([A-Za-z][\w-]*)\.([\w-]+)(?:\.(\w+))?\}\}")


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def key(k):
    check(
        isinstance(k, str) and re.fullmatch("[a-zA-Z][a-zA-Z0-9_-]{0,47}", k),
        f"Invalid ID: {k}",
    )
    return k


def width(s):
    return sum(
        1
        if unicodedata.east_asian_width(c) in ("W", "F")
        else 0.66
        if c.isupper()
        else 0.54
        for c in str(s)
    )


def lines(s, w, fs):
    return sum(
        max(1, math.ceil(width(t) * fs * 1.06 / w)) for t in str(s).splitlines() or [""]
    )


def validate_data(d):
    for k, v in d.items():
        key(k)
        cats = v["categories"]
        series = v["series"]
        check(
            isinstance(v.get("source"), str) and v["source"].strip(),
            k + ": supply a source or explicitly label simulated data",
        )
        check(
            cats
            and all(isinstance(c, str) and c.strip() for c in cats)
            and len(cats) == len(set(cats)),
            k + ": invalid categories",
        )
        check(
            series and len({s["name"] for s in series}) == len(series),
            k + ": duplicate series",
        )
        for s in series:
            check(
                isinstance(s["name"], str)
                and s["name"].strip()
                and len(s["values"]) == len(cats)
                and all(
                    type(x) in (int, float) and math.isfinite(x) for x in s["values"]
                ),
                k + ": series length or non-finite value",
            )


def fmt(n):
    return f"{n:,.6f}".rstrip("0").rstrip(".") if type(n) in (int, float) else str(n)


def expand(s, data):
    def f(m):
        k, op, idx = m.groups()
        d = data[k]
        vals = d["series"][int(idx or 0)]["values"]
        cats = d["categories"]
        if op == "growth":
            check(len(vals) > 1 and vals[0] != 0, k + ": undefined growth")
            return f"{(vals[-1] / vals[0] - 1) * 100:+.1f}%"
        if op == "winner":
            return "、".join(c for c, v in zip(cats, vals) if v == max(vals))
        if op.isdigit():
            return fmt(vals[int(op)])
        return fmt(
            dict(
                first=vals[0],
                latest=vals[-1],
                max=max(vals),
                min=min(vals),
                sum=sum(vals),
                mean=round(mean(vals), 2),
                delta=round(vals[-1] - vals[0], 6),
                unit=d.get("unit", ""),
            )[op]
        )

    if isinstance(s, str):
        out = TOKEN.sub(f, s)
        check("{{" not in out and "}}" not in out, "Unresolved binding " + out)
        return out
    if isinstance(s, list):
        return [expand(x, data) for x in s]
    if isinstance(s, dict):
        return {k: expand(v, data) for k, v in s.items()}
    return s


def pages(spec):
    data = spec.get("data", {})
    validate_data(data)
    check(
        all(
            isinstance(v, str) and v.strip()
            for v in [spec.get("audience"), spec.get("objective")]
        ),
        "Audience and objective must be text",
    )
    check(
        spec.get("audience") and spec.get("objective") and spec.get("sections"),
        "Supply audience, objective and sections",
    )
    mode = spec.get("mode", "balanced")
    check(mode in ("talk", "read", "balanced"), "mode must be talk, read or balanced")
    out = []
    units = []
    seen = set()
    for raw in spec["sections"]:
        s = expand(raw, data)
        sid = key(s["id"])
        check(sid not in seen, "Duplicate section " + sid)
        seen.add(sid)
        check(s.get("title") and isinstance(s["title"], str), "Missing title " + sid)
        rel = s.get("relation", "auto")
        items = s.get("items", [])
        check(type(s.get("animate", False)) == bool, "animate must be boolean")
        check(
            not ("dataset" in s and ("image" in s or "items" in s)),
            sid + ": use separate sections for data and other content",
        )
        if rel == "auto":
            rel = (
                "custom"
                if s.get("objects")
                else "table"
                if s.get("rows")
                else "photo"
                if s.get("image")
                else ("trend" if data[s["dataset"]].get("ordered") else "comparison")
                if s.get("dataset")
                else "sequence"
                if any(i.get("keepWithNext") for i in items)
                else "statement"
                if not items
                else "list"
            )
        if rel in ("comparison", "trend", "composition", "chart") and s.get("dataset"):
            rel = "chart"
            s.setdefault(
                "chart",
                {"trend": "line", "composition": "donut"}.get(
                    s.get("relation"),
                    "line" if data[s["dataset"]].get("ordered") else "column",
                ),
            )
        if rel == "trend" and not s.get("dataset"):
            rel = "list" if items else "statement"
        if rel == "measures":
            rel = "metrics"
        check(
            rel
            in (
                "cover",
                "statement",
                "sequence",
                "list",
                "comparison",
                "metrics",
                "chart",
                "photo",
                "table",
                "custom",
                "closing",
            ),
            sid + ": unknown relation " + rel,
        )
        if rel == "table" and "dataset" not in s:
            check(s.get("rows"), "Table needs rows or dataset")
        if rel in ("chart", "table") and "dataset" in s:
            d = data[s["dataset"]]
            s.setdefault("source", d["source"])
            s.setdefault("unit", d.get("unit", ""))
            if rel == "table":
                check("rows" not in s, "Use rows or dataset, not both")
                s["rows"] = [
                    [s.get("labelColumn", "类别")] + [x["name"] for x in d["series"]]
                ] + [
                    [c] + [fmt(x["values"][i]) for x in d["series"]]
                    for i, c in enumerate(d["categories"])
                ]
        check(
            rel == "chart" or not s.get("dataset") or rel == "table",
            sid + ": dataset would be ignored",
        )
        check(rel == "table" or not s.get("rows"), sid + ": rows would be ignored")
        check(
            rel in ("photo", "cover", "closing") or not s.get("image"),
            sid + ": image would be ignored",
        )
        check(rel != "table" or not items, sid + ": table items would be ignored")
        if rel == "table":
            rows = s["rows"]
            check(
                len(rows) > 1
                and len(rows[0]) >= 2
                and len(rows[0]) <= 10
                and all(len(r) == len(rows[0]) for r in rows),
                "Invalid table, split wide tables first",
            )
            for i in range(1, len(rows), 8):
                out.append(
                    dict(
                        s,
                        layout=rel,
                        rows=[rows[0]] + rows[i : i + 8],
                        part=1 + i // 8,
                        rowStart=i,
                    )
                )
            continue
        if rel == "chart":
            d = data[s["dataset"]]
            check(
                s["chart"] in ("column", "bar", "line", "area", "pie", "donut"),
                "Unsupported native chart. Choose a supported type or preserve the request for another backend.",
            )
            if s["chart"] in ("pie", "donut"):
                check(
                    len(d["series"]) == 1
                    and min(d["series"][0]["values"]) >= 0
                    and sum(d["series"][0]["values"]) > 0,
                    "Pie or donut requires one nonnegative series with a positive sum",
                )
        if rel in ("sequence", "comparison", "list", "metrics"):
            check(items, sid + ": requires items")
            cap = {
                "sequence": 4,
                "comparison": 3,
                "metrics": 3,
                "list": 4 if mode != "read" else 5,
            }[rel]
            # Balance consecutive atomic blocks without breaking a keep-with-next chain.
            groups = []
            cur = []
            for j, x in enumerate(items):
                x.setdefault("id", f"{sid}-{j + 1}")
                key(x["id"])
                units.append(x["id"])
                check(
                    x.get("title") and type(x.get("keepWithNext", False)) == bool,
                    "Bad item in " + sid,
                )
                cur.append(x)
                if not x.get("keepWithNext"):
                    groups.append(cur)
                    cur = []
            check(
                not cur and all(len(g) <= cap for g in groups),
                "Invalid keepWithNext block in " + sid,
            )
            best = {len(groups): ((0, 0), [])}
            for i in reversed(range(len(groups))):
                opts = []
                batch = []
                for j in range(i, len(groups)):
                    batch += groups[j]
                    if len(batch) > cap:
                        break
                    tail, rest = best[j + 1]
                    opts.append(
                        (
                            (1 + tail[0], (cap - len(batch)) ** 2 + tail[1]),
                            [list(batch)] + rest,
                        )
                    )
                best[i] = min(opts, key=lambda a: a[0])
            for i, batch in enumerate(best[0][1]):
                out.append(dict(s, layout=rel, items=batch, part=i + 1))
        else:
            check(
                not items,
                sid
                + ": items would be lost, use a list, sequence, comparison or metrics",
            )
            out.append(dict(s, layout=rel, part=1))
    check(
        len(units) == len(set(units))
        and units == [a["id"] for s in out for a in s.get("items", [])],
        "Missing or repeated unit IDs",
    )
    for s in out:
        s["origin"] = s["id"]
        s["id"] += f"-{s['part']}" if s["part"] > 1 else ""
    check(len(out) == len({s["id"] for s in out}), "Page IDs collide after pagination")
    if "count" in spec:
        check(
            len(out) == spec["count"],
            f"Natural page count {len(out)} differs from requested {spec['count']}. Replan sections without dropping evidence.",
        )
    return out


def plan(spec):
    pp = pages(spec)
    live = spec.get("target") == "live"
    check(spec.get("target", "file") in ("file", "live"), "Unknown authoring target")
    theme = {**BASE, **spec.get("theme", {})}
    total = len(pp)
    deck = []
    for k, c in theme.items():
        if k != "font":
            check(re.fullmatch("[0-9a-fA-F]{6}", c), k + " needs RRGGBB")
    for no, s in enumerate(pp, 1):
        objs = []
        pid = s["id"]
        layout = s["layout"]
        dark = layout in ("cover", "closing")
        bg = s.get("background", "ink" if dark else "paper")

        def add(kind, name, box, **kw):
            objs.append(dict(kind=kind, id=name, box=box, **kw))

        def txt(name, t, b, size, color="ink", bold=False, **opts):
            if t:
                add(
                    "text",
                    name,
                    b,
                    text=str(t),
                    size=size,
                    color=color,
                    bold=bold,
                    **opts,
                )

        def rect(name, b, c, **kw):
            add("rect", name, b, fill=c, **kw)

        def line(name, y, x=46, w=868, c="soft"):
            rect(name, [x, y, w, 1.5], c)

        if dark:
            # A custom vector backdrop remains separate from the editable typography.
            if live and not s.get("image"):
                rect("accentbar", [750, 0, 52, H], "accent")
                rect("highlight", [819, 0, 12, H], "pop")
            elif not s.get("image"):
                for j in range(7):
                    x = 593 + j * 39
                    add(
                        "path",
                        f"curve{j}",
                        [x, 0, 116, 540],
                        commands=[
                            ["M", 0, 540],
                            ["C", 0, 300, 96, 304, 96, 0],
                            ["L", 116, 0],
                            ["C", 116, 307, 20, 304, 20, 540],
                            ["Z"],
                        ],
                        fill="pop" if j == 3 else "accent",
                        gradient=None if j == 3 else ["accent", "ink"],
                    )
            else:
                add(
                    "image",
                    "photo",
                    [570, 0, 390, 540],
                    path=s["image"],
                    anchor=s.get("anchor", "center"),
                )
            txt(
                "label",
                s.get("label", spec.get("label")),
                [48, 46, 500, 30],
                15,
                "pop",
                True,
            )
            txt(
                "title",
                s["title"],
                [46, 142, 510, 177],
                51,
                "paper",
                True,
                valign="middle",
            )
            txt("body", s.get("body"), [49, 341, 470, 90], 21, "paper")
            txt("source", s.get("source"), [49, 480, 505, 30], 12, "paper")
        elif layout != "custom":
            txt(
                "label",
                s.get("label", spec.get("label")),
                [46, 25, 730, 21],
                13,
                "accent",
                True,
            )
            txt(
                "page",
                f"{no:02d}   /   {total:02d}",
                [806, 25, 108, 21],
                12,
                "muted",
                align="right",
            )
            txt("title", s["title"], [45, 63, 870, 52], 32, "ink", True)
            if layout != "statement":
                txt("body", s.get("body"), [46, 121, 866, 52], 17, "muted")
            if layout == "chart":
                side = bool(s.get("insight"))
                w = 594 if side else 866
                add(
                    "chart",
                    "plot",
                    [42, 185, w, 289],
                    data=spec["data"][s["dataset"]],
                    chart=s["chart"],
                    dataset=s["dataset"],
                )
                if side:
                    rect("rule", [665, 199, 3, 237], "accent")
                    txt(
                        "value", s.get("value"), [688, 207, 226, 85], 44, "accent", True
                    )
                    txt("insight", s["insight"], [689, 295, 225, 149], 18)
            elif layout == "table":
                add(
                    "table",
                    "grid",
                    [46, 181, 868, min(296, 49 * len(s["rows"]))],
                    rows=[[str(x) for x in row] for row in s["rows"]],
                    dataset=s.get("dataset"),
                    rowStart=s["rowStart"],
                )
            elif layout == "photo":
                add(
                    "image",
                    "photo",
                    [46, 181, 510, 289],
                    path=s["image"],
                    anchor=s.get("anchor", "center"),
                )
                txt("insight", s.get("insight"), [590, 192, 314, 255], 23, bold=True)
            elif layout == "statement":
                line("divider", 172, c="accent")
                txt(
                    "body",
                    s.get("body") or s.get("insight"),
                    [46, 201, 852, 229],
                    34,
                    bold=True,
                    valign="middle",
                )
            elif layout == "list":
                h = 296 / len(s["items"])
                for j, t in enumerate(s["items"]):
                    i = t["id"]
                    y = 179 + j * h
                    line(i + "-rule", y)
                    txt(
                        i + "-head",
                        t["title"],
                        [46, y + 8, 260, h - 14],
                        19,
                        "accent",
                        True,
                        group=i,
                    )
                    txt(
                        i + "-body",
                        t.get("body"),
                        [335, y + 8, 579, h - 14],
                        17,
                        group=i,
                    )
            else:
                n = len(s["items"])
                w = (868 - 24 * (n - 1)) / n
                for j, t in enumerate(s["items"]):
                    i = t["id"]
                    x = 46 + j * (w + 24)
                    group = dict(group=i)
                    rect(i + "-rule", [x, 189, w, 3], "accent", **group)
                    if layout == "metrics":
                        check("value" in t, "A metric needs a value")
                        txt(
                            i + "-value",
                            str(t["value"]),
                            [x, 215, w, 88],
                            49,
                            "accent",
                            True,
                            **group,
                        )
                    else:
                        txt(
                            i + "-index",
                            t.get("tag", f"{j + 1:02d}"),
                            [x, 211, w, 62],
                            29,
                            "accent",
                            True,
                            **group,
                        )
                    y = 312 if layout == "metrics" else 284
                    txt(i + "-head", t["title"], [x, y, w, 55], 21, bold=True, **group)
                    txt(
                        i + "-body",
                        t.get("body"),
                        [x, y + 62, w, 466 - y - 62],
                        16,
                        "muted",
                        **group,
                    )
            txt("source", s.get("source"), [46, 495, 710, 25], 11, "muted")
            txt("unit", s.get("unit"), [761, 495, 153, 25], 11, "muted", align="right")
        if live and not s.get("animate") and not s.get("clicks"):
            for item in objs:
                item.pop("group", None)
        objs.extend(deepcopy(s.get("objects", [])))
        check(
            objs and len(set(o["id"] for o in objs)) == len(objs),
            pid + ": missing objects or conflicting IDs",
        )
        repairs = []
        for o in objs:
            key(o["id"])
            x, y, w, h = o["box"]
            check(
                all(type(q) in (int, float) and math.isfinite(q) for q in o["box"])
                and w > 0
                and h > 0
                and x >= 0
                and y >= 0
                and x + w <= W + 0.01
                and y + h <= H + 0.01,
                pid + "/" + o["id"] + ": out of bounds",
            )
            check(
                o["kind"]
                in ("text", "rect", "path", "ellipse", "image", "chart", "table"),
                "Unknown element " + o["kind"],
            )
            if "group" in o:
                key(o["group"])
            if o["kind"] == "text":
                if o.get("runs"):
                    check(
                        all("size" not in a for a in o["runs"]),
                        "Set font size on the text object so capacity can be checked",
                    )
                    o["text"] = "".join(a["text"] for a in o["runs"])
                fs = old = o["size"]
                check(o["text"] and 6 <= fs <= 200, "Invalid text")
                while (
                    fs >= max(9, old * 0.75) and lines(o["text"], w, fs) * fs * 1.32 > h
                ):
                    fs -= 1
                check(
                    fs >= min(old, max(9, old * 0.75))
                    and lines(o["text"], w, fs) * fs * 1.32 <= h,
                    pid
                    + "/"
                    + o["id"]
                    + ": text exceeds readable capacity, shorten or split",
                )
                if fs != old:
                    repairs.append(dict(id=o["id"], before=old, after=fs))
                    o["size"] = fs
        clicks = s.get("clicks", [])
        check(
            not s.get("animate") or clicks or len(s.get("items", [])) >= 1,
            "Specify click targets for non-item pages",
        )
        if s.get("animate") and not clicks:
            clicks = [
                [dict(target=t["id"], effect="fade")] for t in s.get("items", [])[1:]
            ]
        deck.append(
            dict(
                id=pid,
                origin=s["origin"],
                claim=s["title"],
                layout=layout,
                background=bg,
                objects=objs,
                clicks=clicks,
                notes=s.get("notes", ""),
                transition=s.get("transition"),
                repairs=repairs,
                items=[a["id"] for a in s.get("items", [])],
                source=s.get("source", ""),
            )
        )
    return dict(
        version="1.0",
        canvas=[W, H],
        audience=spec["audience"],
        objective=spec["objective"],
        mode=spec.get("mode", "balanced"),
        theme=theme,
        pages=deck,
    )
