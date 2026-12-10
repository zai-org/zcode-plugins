"""Keep tool defaults out of newly authored files. Never rewrite source decks."""

from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
from lxml import etree as ET


def _blank(data, fields):
    root = ET.fromstring(data)
    changed = False
    for field in root:
        if isinstance(field.tag, str) and ET.QName(field).localname in fields and field.text:
            field.text = None
            changed = True
    return ET.tostring(root, encoding="UTF-8", xml_declaration=True, standalone=True) if changed else data


def _pack(items):
    stream = BytesIO()
    with ZipFile(stream, "w", ZIP_DEFLATED) as out:
        for key, blob in items.items():
            out.writestr(key, blob)
    return stream.getvalue()


def _read(data):
    with ZipFile(BytesIO(data)) as src:
        return {k: src.read(k) for k in src.namelist()}


def properties(pkg, fresh=True):
    for key, fields in (
        ("docProps/core.xml", {"creator", "lastModifiedBy", "description"} if fresh else set()),
        ("docProps/app.xml", {"Application", "AppVersion"}),
    ):
        if key in pkg and fields:
            pkg[key] = _blank(pkg[key], fields)


def workbook(data, original=None):
    book = _read(data)
    properties(book)
    if original is not None:
        # An edited workbook keeps its existing author, description and application.
        with ZipFile(BytesIO(original)) as old:
            for key in ("docProps/core.xml", "docProps/app.xml"):
                if key in old.namelist() and key in book:
                    book[key] = old.read(key)
    return _pack(book)


def new_deck(pkg, from_master=False):
    properties(pkg, fresh=not from_master)
    # These are new chart workbooks. Extracted masters contain no embedded data.
    books = sorted(k for k in pkg if k.startswith("ppt/embeddings/") and k.endswith(".xlsx"))
    for i, key in enumerate(books, 1):
        target = f"ppt/embeddings/Workbook{i}.xlsx"
        if "_" not in Path(key).name or target in pkg:
            target = key
        pkg[target] = workbook(pkg.pop(key))
        if target != key:
            for name in list(pkg):
                if name.endswith(".rels") or name == "[Content_Types].xml":
                    pkg[name] = pkg[name].replace(Path(key).name.encode(), Path(target).name.encode())


def save_new(prs, path):
    stream = BytesIO()
    prs.save(stream)
    pkg = _read(stream.getvalue())
    new_deck(pkg)
    Path(path).write_bytes(_pack(pkg))
