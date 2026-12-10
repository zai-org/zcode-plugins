"""OfficeSDK PPT Skill 1.0 command line. Never overwrite a source or existing output."""

import argparse, json, sys, subprocess, shutil, tempfile
from pathlib import Path

# Isolated Python (-I) omits the script directory. Load helpers only from this pack.
if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from io import BytesIO
from planning import plan, check

if len(sys.argv) < 2 or sys.argv[1] != "plan":
    from native import (
        live,
        render,
        commit,
        writejson,
        parts,
        slide_paths,
        parse,
        Presentation,
    )
    from revisions import revise, audit, extract


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def dump(x):
    print(json.dumps(x, ensure_ascii=False, indent=2, allow_nan=False))


def intake(path):
    typ = path.suffix.lower()
    if typ == ".pdf":
        import pymupdf as fitz

        with fitz.open(path) as doc:
            return [
                dict(id=f"page-{i}", text=p.get_text()) for i, p in enumerate(doc, 1)
            ]
    if typ == ".docx":
        doc = parse(parts(path)["word/document.xml"])
        w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        return [
            dict(id=f"para-{i}", text="".join(x.text or "" for x in p.iter(w + "t")))
            for i, p in enumerate(doc.iter(w + "p"), 1)
        ]
    if typ == ".pptx":
        from compose_pptx import inventory

        return inventory(parts(path))
    if typ in (".xlsx", ".xlsm"):
        from openpyxl import load_workbook

        w = load_workbook(path, read_only=True, data_only=True)
        return [
            dict(
                id=ws.title,
                rows=[
                    list(map(lambda x: None if x is None else str(x), row))
                    for row in ws.values
                ],
            )
            for ws in w
        ]
    check(typ in (".md", ".txt", ".tsv", ".csv"), "Unsupported input type")
    return [
        dict(id=f"line-{i}", text=t)
        for i, t in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1)
        if t.strip()
    ]


def publish(pkg, out, m):
    side = out.with_suffix(".state.json")
    check(
        out.suffix.lower() == ".pptx" and not out.exists() and not side.exists(),
        "Choose a new .pptx path and state file",
    )
    stream = BytesIO()
    from zipfile import ZipFile, ZIP_DEFLATED

    with ZipFile(stream, "w", ZIP_DEFLATED) as z:
        for k, v in pkg.items():
            z.writestr(k, v)
    report = audit(stream)
    check(not report["errors"], report["errors"])
    Presentation(stream)
    writejson(side, m)
    try:
        commit(out, stream.getvalue())
    except Exception:
        side.unlink()
        raise
    dump(
        dict(
            output=str(out),
            state=str(side),
            pages=len(report["pages"]),
            warnings=report["warnings"],
            revision=m.get("revision"),
        )
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    sp = ap.add_subparsers(dest="cmd", required=True)
    for name, fields in {
        "intake": "source",
        "plan": "source",
        "build": "source output",
        "live": "source summary output",
        "bind": "source summary",
        "edit": "source state patch output",
        "extract": "source output",
        "check": "source",
        "preview": "source output",
    }.items():
        s = sp.add_parser(name)
        for x in fields.split():
            s.add_argument(x, type=Path)
        if name == "build":
            s.add_argument("--master", type=Path)
    a = ap.parse_args()
    src = a.source
    cmd = a.cmd
    if cmd == "intake":
        dump(intake(src))
        return
    if cmd == "check":
        report = audit(src)
        dump(report)
        if report["errors"]:
            raise SystemExit(1)
    elif cmd == "bind":
        m = load(src)
        summary = load(a.summary)
        slides = summary.get("summary", summary)["slides"]
        result = {}
        used = set()
        for b in m["bindings"]:
            matches = [
                o
                for s in slides
                if s["id"] == b["slideId"]
                for o in s["shapes"]
                if o.get("box")
                and max(abs(x - y) for x, y in zip(o["box"], b["box"])) < 1
                and (b["text"] is None or o.get("text") == b["text"])
            ]
            check(
                len(matches) == 1 and (b["slideId"], matches[0]["id"]) not in used,
                "Ambiguous or missing live object " + b["id"],
            )
            result[b["id"]] = dict(slideId=b["slideId"], shapeId=matches[0]["id"])
            used.add((b["slideId"], matches[0]["id"]))
        dump(result)
    elif cmd == "preview":
        check(shutil.which("soffice"), "LibreOffice required for independent rendering")
        import pymupdf as fitz
        import os
        from xml.sax.saxutils import escape

        out = a.output.resolve()
        out.mkdir(parents=True, exist_ok=False)
        with tempfile.TemporaryDirectory() as td:
            env = os.environ.copy()
            # A bundled macOS headless runtime may have no user fonts in its private fontconfig.
            if sys.platform == "darwin" and not env.get("FONTCONFIG_FILE"):
                dirs = [
                    Path.home() / "Library/Fonts",
                    Path("/System/Library/Fonts/Supplemental"),
                    Path("/Library/Fonts"),
                ]
                if os.getenv("PPT_FONT_DIR"):
                    dirs.insert(0, Path(os.environ["PPT_FONT_DIR"]).resolve())
                conf = Path(td) / "fonts.conf"
                conf.write_text(
                    "<fontconfig>"
                    + "".join(
                        "<dir>" + escape(str(d)) + "</dir>" for d in dirs if d.is_dir()
                    )
                    + "<cachedir>"
                    + escape(td)
                    + "</cachedir></fontconfig>"
                )
                env["FONTCONFIG_FILE"] = str(conf)
            subprocess.run(
                [
                    "soffice",
                    "-env:UserInstallation=" + Path(td).resolve().as_uri(),
                    "--headless",
                    "--convert-to",
                    "pdf",
                    "--outdir",
                    td,
                    str(src.resolve()),
                ],
                check=True,
                timeout=180,
                env=env,
            )
            filename = src.stem + ".pdf"
            with fitz.open(Path(td) / filename) as converted:
                info = converted.metadata
                info.update(creator="", producer="")
                converted.set_metadata(info)
                converted.save(out / filename, garbage=4, deflate=True)
        with fitz.open(out / filename) as pdf:
            check(len(pdf) == len(slide_paths(parts(src))), "Page count mismatch")
            for i, page in enumerate(pdf, 1):
                page.get_pixmap(matrix=fitz.Matrix(1.5, 1.5)).save(out / f"{i:03d}.png")
    elif cmd == "extract":
        pkg, info = extract(src)
        dest = a.output
        check(
            not dest.exists()
            and dest.suffix == ".pptx"
            and not dest.with_suffix(".layouts.json").exists(),
            "Choose a fresh master path",
        )
        commit(dest, pkg)
        writejson(dest.with_suffix(".layouts.json"), info)
    elif cmd == "edit":
        pkg, m = revise(src, load(a.state), load(a.patch))
        publish(pkg, a.output, m)
    else:
        spec = load(src)
        deck = plan(spec)
        if cmd == "plan":
            dump(deck)
        elif cmd == "live":
            check(not a.output.exists(), "Choose a new operations file")
            with tempfile.TemporaryDirectory() as td:
                ops = live(deck, load(a.summary), src.resolve().parent, Path(td))
                assets = a.output.with_suffix(".images")
                for b in ops["batches"]:
                    for op in b["ops"]:
                        if op["op"] == "addImage":
                            p = Path(op["path"])
                            dest = assets / p.name
                            commit(dest, p.read_bytes())
                            op["path"] = str(dest.resolve())
                writejson(a.output, ops)
        else:
            pkg = render(deck, src.resolve().parent, a.master)
            publish(pkg, a.output, dict(spec=spec, plan=deck))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, IndexError, OSError) as e:
        sys.exit(f"PPT Skill: {type(e).__name__}: {e}")
