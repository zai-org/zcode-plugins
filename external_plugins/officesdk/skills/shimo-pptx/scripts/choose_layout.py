"""Choose a page composition from its editorial task and available source material."""

import argparse
import json
from pathlib import Path

# Each entry specifies the evidence a layout needs and the readable item capacity.
RECIPES = {
    "cover": [("cover", 0, None)],
    "sequence": [("illustrated-sequence", 1, 4), ("step-list", 0, 6)],
    "comparison": [("paired-views", 2, 2), ("aligned-comparison", 0, 5)],
    "showcase": [
        ("moving-artwork", 1, 1),
        ("hero-with-caption", 1, 1),
        ("statement", 0, 3),
    ],
    "palette": [("labelled-color-field", 0, 5)],
    "trend": [("line-with-takeaway", 0, None)],
    "measures": [("aligned-bars", 0, 7)],
    "detail": [("annotated-figure", 1, 4), ("statement", 0, 4)],
    "summary": [("statement", 0, 4)],
}


def choose(page):
    role = page["relation"]
    if role not in RECIPES:
        raise ValueError(f"Unknown relation {role}")
    n = page["item_count"]
    images = page.get("image_count", 0)
    if type(n) is not int or n < 1 or type(images) is not int or images < 0:
        raise ValueError("item_count must be positive; image_count must be nonnegative")
    for flag in ("verified_numbers", "motion_asset", "colors_verified"):
        if flag in page and type(page[flag]) is not bool:
            raise ValueError(f"{flag} must be a JSON boolean")
    fallback = "statement" if n <= 4 else "paginate"
    if role in {"trend", "measures"} and not page.get("verified_numbers"):
        return {
            "layout": fallback,
            "reason": "没有已核对数据；用来源可支持的文字说明，超过四项分段。",
        }
    if role == "palette" and not page.get("colors_verified"):
        return {
            "layout": fallback,
            "reason": "色样值尚未核对；保留文字说明，超过四项分段。",
        }
    for name, minimum_images, limit in RECIPES[role]:
        if images < minimum_images or (limit is not None and n > limit):
            continue
        if name == "illustrated-sequence" and images < n:
            continue
        if name == "paired-views" and n != 2:
            continue
        if name == "moving-artwork" and not page.get("motion_asset"):
            continue
        return {
            "layout": name,
            "reason": f"表达关系 {role}；{n} 个内容单元、{images} 份图像满足此版式。",
        }
    return {
        "layout": "paginate",
        "reason": "可用页型容量不足；按完整语义单元拆页，再分别选版。",
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("brief", type=Path)
    args = ap.parse_args()
    pages = json.loads(args.brief.read_text(encoding="utf-8"))["pages"]
    identifiers = [page["id"] for page in pages]
    if len(set(identifiers)) != len(identifiers):
        ap.error("Each page needs a distinct id")
    print(json.dumps({p["id"]: choose(p) for p in pages}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
