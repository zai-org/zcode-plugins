"""Native file backend and independent OfficeSDK live-operation compiler."""

from io import BytesIO
from pathlib import Path
import os, tempfile, json
from zipfile import ZipFile, ZIP_DEFLATED
from pptx import Presentation
from pptx.util import Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR, MSO_AUTO_SIZE
from pptx.enum.chart import XL_CHART_TYPE as XL, XL_LEGEND_POSITION, XL_TICK_MARK
from pptx.chart.data import CategoryChartData
from pptx.oxml.ns import qn
from lxml import etree as ET
from PIL import Image, ImageOps
from compose_pptx import compose, parse, encode, slide_paths, child
from planning import check, lines, W, H

TYPES = dict(
    column=XL.COLUMN_CLUSTERED,
    line=XL.LINE_MARKERS,
    area=XL.AREA,
    bar=XL.BAR_CLUSTERED,
    pie=XL.PIE,
    donut=XL.DOUGHNUT,
)


def rgb(t, c):
    return RGBColor.from_string(t.get(c, c).upper())


def paint(fill, t, c):
    fill.solid()
    fill.fore_color.rgb = rgb(t, c)


def path_xml(sh, o):
    sp = sh._element.spPr
    old = sp.find(qn("a:prstGeom"))
    g = ET.Element(qn("a:custGeom"))
    sp.replace(old, g)
    for n in ["avLst", "gdLst", "ahLst", "cxnLst"]:
        child(g, "a:" + n)
    child(g, "a:rect", l="l", t="t", r="r", b="b")
    w, h = o["box"][2:]
    p = child(child(g, "a:pathLst"), "a:path", w=round(w * 1000), h=round(h * 1000))
    check(o["commands"][0][0] == "M", "Start a path with M")
    for op, *coords in o["commands"]:
        typ, n = {
            "M": ("moveTo", 2),
            "L": ("lnTo", 2),
            "C": ("cubicBezTo", 6),
            "Q": ("quadBezTo", 4),
            "Z": ("close", 0),
        }[op]
        check(len(coords) == n, "Invalid path point count")
        e = child(p, "a:" + typ)
        for x, y in zip(coords[::2], coords[1::2]):
            check(0 <= x <= w and 0 <= y <= h, "Path outside local bounds")
            child(e, "a:pt", x=round(x * 1000), y=round(y * 1000))


def format_run(r, o, t):
    r.font.name = o.get("font", t["font"])
    r.font.size = Pt(o["size"])
    r.font.bold = o.get("bold", False)
    r.font.italic = o.get("italic", False)
    r.font.color.rgb = rgb(t, o.get("color", "ink"))
    props = r._r.get_or_add_rPr()
    props.set("lang", "zh-CN")
    ea = props.find(qn("a:ea"))
    if ea is None:
        ea = child(props, "a:ea")
    ea.set("typeface", r.font.name)


def text_frame(tf, o, t):
    tf.clear()
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.word_wrap = True
    tf.margin_top = tf.margin_bottom = tf.margin_left = tf.margin_right = 0
    tf.vertical_anchor = {
        "top": MSO_ANCHOR.TOP,
        "middle": MSO_ANCHOR.MIDDLE,
        "bottom": MSO_ANCHOR.BOTTOM,
    }[o.get("valign", "top")]
    p = tf.paragraphs[0]

    def style(p):
        p.alignment = {
            "left": PP_ALIGN.LEFT,
            "right": PP_ALIGN.RIGHT,
            "center": PP_ALIGN.CENTER,
        }[o.get("align", "left")]
        p.space_after = Pt(0)
        p.space_before = Pt(0)
        p.line_spacing = 1.02

    style(p)
    for run in o.get("runs", [dict(text=o["text"])]):
        for j, chunk in enumerate(run["text"].split("\n")):
            if j:
                p = tf.add_paragraph()
                style(p)
            r = p.add_run()
            r.text = chunk
            format_run(r, {**o, **run}, t)


def chart_data(d):
    c = CategoryChartData()
    c.categories = d["categories"]
    for s in d["series"]:
        c.add_series(s["name"], s["values"])
    return c


def chart_shape(sl, o, b, t):
    d = o["data"]
    typ = o["chart"]
    roundchart = typ in ("donut", "pie")
    sh = sl.shapes.add_chart(TYPES[typ], *b, chart_data(d))
    ch = sh.chart
    ch.has_title = False
    ch.font.name = t["font"]
    ch.font.size = Pt(13)
    ch.font.color.rgb = rgb(t, "muted")
    ch.has_legend = len(d["series"]) > 1 or roundchart
    if ch.has_legend:
        ch.legend.position = XL_LEGEND_POSITION.BOTTOM
        ch.legend.include_in_layout = False
    palette = [
        "accent",
        "ink",
        "EA9054",
        "6E72AB",
        "4C97C8",
        "928146",
        "944967",
        "648655",
        "BC633B",
        "774A97",
    ]
    for j, ser in enumerate(ch.series):
        col = palette[j % len(palette)]
        if typ == "line":
            ser.format.line.color.rgb = rgb(t, col)
            ser.format.line.width = Pt(3)
            ser.smooth = False
            ser.marker.size = 7
            paint(ser.marker.format.fill, t, col)
            ser.marker.format.line.color.rgb = rgb(t, col)
        elif roundchart:
            for z, p in enumerate(ser.points):
                paint(p.format.fill, t, palette[z % len(palette)])
        else:
            paint(ser.format.fill, t, col)
    if not roundchart:
        for axis in [ch.category_axis, ch.value_axis]:
            axis.tick_labels.font.size = Pt(12)
            axis.tick_labels.font.name = t["font"]
            axis.tick_labels.font.color.rgb = rgb(t, "muted")
            axis.major_tick_mark = XL_TICK_MARK.NONE
            axis.minor_tick_mark = XL_TICK_MARK.NONE
            axis.format.line.fill.background()
        va = ch.value_axis
        va.has_major_gridlines = True
        va.major_gridlines.format.line.color.rgb = rgb(t, "soft")
        if min(v for s in d["series"] for v in s["values"]) >= 0:
            va.minimum_scale = 0
        if typ in ("column", "bar"):
            ch.plots[0].gap_width = 65
    return sh


def table_shape(sl, o, b, t):
    rows = o["rows"]
    n = len(rows)
    m = len(rows[0])
    s = sl.shapes.add_table(n, m, *b)
    tb = s.table
    tb.first_row = False
    tb.horz_banding = False
    w = o["box"][2] / m
    h = o["box"][3] / n
    for i, row in enumerate(rows):
        for j, v in enumerate(row):
            c = tb.cell(i, j)
            c.margin_left = c.margin_right = Pt(9)
            c.margin_top = c.margin_bottom = Pt(1)
            c.vertical_anchor = MSO_ANCHOR.MIDDLE
            paint(c.fill, t, "ink" if not i else "soft" if i % 2 else "paper")
            fs = 15 if m <= 6 else 12
            while fs >= 10 and lines(v, w - 20, fs) * fs * 1.35 > h - 2:
                fs -= 1
            check(fs >= 10, "Table cell too dense. Split columns or shorten the text.")
            text_frame(
                c.text_frame,
                dict(
                    text=str(v),
                    size=fs,
                    bold=i == 0 or j == 0,
                    color="paper" if not i else "ink",
                    align="right" if j else "left",
                    valign="middle",
                ),
                t,
            )
            pr = c._tc.get_or_add_tcPr()
            for side in ["L", "R", "T", "B"]:
                e = ET.Element(qn("a:ln" + side), w="0")
                child(e, "a:noFill")
                pr.insert(0, e)
    return s


def image_bytes(o, base):
    path = (base / o["path"]).resolve()
    check(path.is_file(), f"Missing image: {path.name}")
    with Image.open(path) as src:
        check(src.format in ("JPEG", "PNG", "GIF", "WEBP"), "Unsupported image type")
        im = ImageOps.exif_transpose(src).convert(
            "RGBA" if "A" in src.getbands() or src.format == "GIF" else "RGB"
        )
        w, h = o["box"][2:]
        anchor = {
            "center": (0.5, 0.5),
            "top": (0.5, 0),
            "bottom": (0.5, 1),
            "left": (0, 0.5),
            "right": (1, 0.5),
        }[o.get("anchor", "center")]
        scale = min(2, im.width / w, im.height / h)
        sz = (max(1, round(w * scale)), max(1, round(h * scale)))
        im = ImageOps.fit(im, sz, Image.Resampling.LANCZOS, centering=anchor)
        data = BytesIO()
        im.save(data, format="PNG")
        data.seek(0)
        return data


def add_object(sl, o, t, base):
    b = [Pt(x) for x in o["box"]]
    k = o["kind"]
    if k == "text":
        sh = sl.shapes.add_textbox(*b)
        text_frame(sh.text_frame, o, t)
    elif k in ("rect", "ellipse", "path"):
        sh = sl.shapes.add_shape(
            MSO_SHAPE.OVAL if k == "ellipse" else MSO_SHAPE.RECTANGLE, *b
        )
        sh.line.fill.background()
        if k == "path":
            path_xml(sh, o)
        if o.get("gradient"):
            sh.fill.gradient()
            sh.fill.gradient_angle = o.get("angle", 90)
            check(len(o["gradient"]) == 2, "Two gradient stops required")
            for stop, c in zip(sh.fill.gradient_stops, o["gradient"]):
                stop.color.rgb = rgb(t, c)
        else:
            paint(sh.fill, t, o["fill"])
    elif k == "image":
        sh = sl.shapes.add_picture(image_bytes(o, base), *b)
    elif k == "chart":
        sh = chart_shape(sl, o, b, t)
    elif k == "table":
        sh = table_shape(sl, o, b, t)
    else:
        raise ValueError(k)
    return sh


def parts(file):
    with ZipFile(file) as z:
        check(len(z.namelist()) == len(set(z.namelist())), "Duplicate package entries")
        check(
            sum(f.file_size for f in z.infolist()) < 1024**3,
            "PPTX too large for in-memory processing",
        )
        return {n: z.read(n) for n in z.namelist()}


def commit(out, data):
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=out.parent, prefix=".staged-", delete=False
    ) as f:
        temp = Path(f.name)
    try:
        if isinstance(data, dict):
            with ZipFile(temp, "w", ZIP_DEFLATED) as z:
                for n, p in data.items():
                    z.writestr(n, p)
            with ZipFile(temp) as z:
                check(not z.testzip(), "Bad package")
            Presentation(str(temp))
        else:
            temp.write_bytes(data)
        os.link(temp, out)
    finally:
        temp.unlink(missing_ok=True)


def writejson(path, data):
    commit(
        path,
        (
            json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        ).encode(),
    )


def render(deck, base, template=None):
    prs = Presentation(str(template)) if template else Presentation()
    if template:
        check(
            len(prs.slides) == 0,
            "Use a master-only PPTX from extract, without source slides",
        )
        check(
            abs(prs.slide_width / prs.slide_height - W / H) < 0.001,
            "The composition backend requires a 16:9 master",
        )
    else:
        prs.slide_width, prs.slide_height = Pt(W), Pt(H)
    scale = prs.slide_width.pt / W
    blank = min(prs.slide_layouts, key=lambda x: len(x.placeholders))
    motion = []
    t = deck["theme"]
    for i, pg in enumerate(deck["pages"], 1):
        sl = prs.slides.add_slide(blank)
        sl._element.cSld.set("name", pg["id"])
        for p in list(sl.placeholders):
            p._element.getparent().remove(p._element)
        paint(sl.background.fill, t, pg["background"])
        ids = {}
        groups = {}
        media = []
        for o in pg["objects"]:
            sh = add_object(sl, o, t, base)
            sh.name = pg["id"] + "." + o["id"]
            ids[o["id"]] = sh.shape_id
            if o.get("group"):
                groups.setdefault(o["group"], []).append(sh.shape_id)
            if o.get("gif"):
                media.append(dict(gif=o["gif"], target=sh.shape_id))
        if pg.get("notes"):
            sl.notes_slide.notes_text_frame.text = pg["notes"]
        if pg.get("transition"):
            check(
                pg["transition"] in ("fade", "wipe", "push"), "Unsupported transition"
            )
            tr = ET.Element(qn("p:transition"), spd="med")
            child(
                tr,
                "p:" + pg["transition"],
                **({} if pg["transition"] == "fade" else {"dir": "l"}),
            )
            sl._element.insert_element_before(tr, "p:timing", "p:extLst")
        check(not set(groups) & set(ids), "Group ids and object ids must be distinct")
        gr = [
            dict(key=pg["id"] + "." + k, members=v)
            for k, v in groups.items()
            if len(v) > 1
        ]
        targets = {
            **ids,
            **{
                k: pg["id"] + "." + k if len(v) > 1 else v[0] for k, v in groups.items()
            },
        }
        clicks = [
            [dict(a, target=targets[a["target"]]) for a in event]
            for event in pg["clicks"]
        ]
        if gr or clicks or media:
            motion.append(dict(page=i, groups=gr, clicks=clicks, media=media))
    f = BytesIO()
    prs.save(f)
    pkg = parts(f)
    from package_metadata import new_deck
    new_deck(pkg, from_master=template is not None)
    compose(pkg, dict(pages=motion), base)
    if abs(scale - 1) > 0.00001:
        # Keep the original master coordinate system; scale only newly authored page geometry.
        for name in list(pkg):
            chart = name.startswith("ppt/charts/chart") and name.endswith(".xml")
            if not chart and name not in slide_paths(pkg):
                continue
            xml = parse(pkg[name])
            for n in xml.iter():
                if not isinstance(n.tag, str):
                    continue
                local = ET.QName(n).localname
                fields = {
                    "off": ["x", "y"],
                    "ext": ["cx", "cy"],
                    "chOff": ["x", "y"],
                    "chExt": ["cx", "cy"],
                    "rPr": ["sz"],
                    "defRPr": ["sz"],
                    "endParaRPr": ["sz"],
                    "gridCol": ["w"],
                    "tr": ["h"],
                    "tcPr": ["marL", "marR", "marT", "marB"],
                    "ln": ["w"],
                }.get(local, [])
                for k in fields:
                    if n.get(k) is not None:
                        n.set(k, str(round(float(n.get(k)) * scale)))
            pkg[name] = encode(xml)
    return pkg


def live(deck, summary, base, assets):
    """Compile only lossless supported operation classes. Do not submit a partial page."""
    actual = summary.get("summary", summary)
    size = actual["slideSize"]
    scale = size["width"] / W
    check(abs(size["height"] / H - scale) < 0.002, "Live aspect ratio mismatch")
    check(
        len(actual["slides"]) == len(deck["pages"]),
        "Create the confirmed number of blank pages and read again",
    )
    batches = []
    t = deck["theme"]
    unsupported = []
    mapping = []
    for pg, slide in zip(deck["pages"], actual["slides"]):
        check(
            not slide["shapes"],
            "Live creation requires empty slides. Read and patch populated slides instead.",
        )
        sid = slide["id"]
        ops = [
            dict(
                op="setBackground",
                slideId=sid,
                color="#" + str(rgb(t, pg["background"])),
            )
        ]
        if pg["clicks"] or pg.get("transition") or pg["notes"]:
            unsupported.append(pg["id"] + ": motion/notes")
        for j, o in enumerate(pg["objects"]):
            k = o["kind"]
            ref = "e" + str(j)
            key = pg["id"] + "." + o["id"]
            if k not in ("text", "rect", "ellipse", "image") or any(
                o.get(a) for a in ("gradient", "runs", "group", "gif")
            ):
                unsupported.append(key + " " + k)
                continue
            op = dict(
                zip(
                    ("left", "top", "width", "height"),
                    [round(v * scale, 4) for v in o["box"]],
                )
            )
            op.update(slideId=sid, ref=ref)
            if min(op["width"], op["height"]) < 1:
                unsupported.append(key + " below 1 pt")
                continue
            if k == "text":
                op.update(
                    op="addTextBox",
                    text=o["text"],
                    size=o["size"] * scale,
                    name=o.get("font", t["font"]),
                    bold=o.get("bold", False),
                    italic=o.get("italic", False),
                    color="#" + str(rgb(t, o.get("color", "ink"))),
                    align=o.get("align", "left").title(),
                )
            elif k == "image":
                f = assets / (key + ".png")
                commit(f, image_bytes(o, base).getvalue())
                op.update(op="addImage", path=str(f.resolve()))
            else:
                op.update(
                    op="addShape",
                    shape="Rectangle" if k == "rect" else "Ellipse",
                    fill="#" + str(rgb(t, o["fill"])),
                    line="none",
                )
            ops.append(op)
            mapping.append(
                dict(
                    id=key,
                    slideId=sid,
                    ref=ref,
                    box=[op[f] for f in ("left", "top", "width", "height")],
                    text=op.get("text"),
                )
            )
        for j in range(0, len(ops), 24):
            batches.append(
                dict(
                    ops=ops[j : j + 24],
                    completedSlideIds=[sid] if j + 24 >= len(ops) else [],
                )
            )
    check(not unsupported, "Native file path required for: " + ", ".join(unsupported))
    return dict(batches=batches, bindings=mapping)
