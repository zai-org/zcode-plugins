#!/usr/bin/env python3
"""粉象 MCP 全链路自检：协议（initialize / tools/list / prompts/list）+ 9 个工具。

商品链接不写死：先用 goods_search 搜在售商品，取结果里的链接再测按链接的工具，
避免分享短链过期、商品下架造成误报。

两种结果都能检查：不带 Key、测试 Key 返回 Markdown（回答要点 + 数据明细，商品在卡片里）；
开放平台正式 Key 返回 JSON。脚本按拿到的结果自己判断，不用指定。

用法：
  python3 verify.py
  python3 verify.py --url https://<测试环境>/njia/mcp
"""

import argparse
import json
import os
import re
import sys

from fenxiang_mcp import DEFAULT_URL, TOOLS, McpError, build_client, configure_utf8_stdio

SERVER_NAME = "fenxiang-saving-assistant"
SEARCH_KEYWORDS = ("iPhone 17 Pro 256G", "戴森吹风机", "小米手环 9")
MODEL_NAME = "iPhone 17 Pro 256G"
NEED = "500元以内送妈妈的生日礼物"
INTERNAL_METRIC_WORDS = ("评分", "置信度", "分位", "样本")
ANSWER_HEADING = "### 回答要点"
DETAIL_HEADING = "### 数据明细"
ORDER_LINK = re.compile(r"\[(?:去下单|去看看)\]\((https?://[^)\s]+)\)")


class Result:
    def __init__(self):
        self.passed = 0
        self.failed = 0

    def check(self, name, condition, detail=""):
        if condition:
            self.passed += 1
            print("PASS  %s" % name)
        else:
            self.failed += 1
            print("FAIL  %s  %s" % (name, detail))
        return condition

    def summary(self):
        total = self.passed + self.failed
        print("\nsummary: passed=%d failed=%d total=%d" % (self.passed, self.failed, total))
        return 0 if self.failed == 0 else 1


def keys_of(data, text):
    return sorted(data.keys()) if isinstance(data, dict) else (text or "")[:200]


def is_json(data):
    """正式 Key 拿到的是 JSON；不带 Key、测试 Key 拿到的是 Markdown（data 为空）。"""
    return isinstance(data, dict)


def no_data(data, text=None):
    """业务上合法的“查不到”：JSON 里带 message 且明确不可重试；Markdown 里是一句说明加「建议：」，没有回答要点。"""
    if is_json(data):
        return bool(data.get("message")) and data.get("retryable") is False
    return bool(text) and ANSWER_HEADING not in text and "建议：" in text


def answer(data, text):
    """回答要点：JSON 里是 summary 字段，Markdown 里是「回答要点」到「数据明细」之间的那段。"""
    if is_json(data):
        return data.get("summary") or ""
    if not text or ANSWER_HEADING not in text:
        return ""
    return text.split(ANSWER_HEADING, 1)[1].split(DETAIL_HEADING, 1)[0].strip()


def summary_ok(data, text=None):
    summary = answer(data, text)
    return bool(summary) and not any(word in summary for word in INTERNAL_METRIC_WORDS)


def compare_name_ok(data, text):
    """按名比价合法结果：有 items/suggestions，或有非空 relatedGoods 近似降级，或 Markdown 有回答要点；明确无数据走 no_data。"""
    if isinstance(data, dict):
        return bool(data.get("items")) or bool(data.get("suggestions")) or bool(data.get("relatedGoods"))
    return bool(answer(data, text))


ENTRY_URL_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9+.-]*://[^\s\"'<>)\]]{4,}")
TAO_TOKEN_RE = re.compile(r"(?:￥[^￥\s]{3,}￥|¢[^¢\s]{3,}¢|✔[A-Za-z0-9]{5,}✔|2:/[A-Za-z0-9✔]+)")
WAIMAI_FAIL_WORDS = ("获取失败", "领取失败", "全部失败", "暂不可用", "未返回", "无可用", "不可用", "重试")


def _entry_has_real_link_or_token(chunk):
    s = chunk if isinstance(chunk, str) else json.dumps(chunk, ensure_ascii=False)
    return bool(ENTRY_URL_RE.search(s) or TAO_TOKEN_RE.search(s))


def waimai_coupon_ok(data, text):
    """外卖红包合法结果：至少一个平台条目含真实领取链接/唤起链接或口令；仅有 message 的失败条目（含可重试失败）不算成功。"""
    if isinstance(data, dict):
        if data.get("message") and data.get("retryable") is False:
            return False
        candidates = []
        for key in ("platforms", "coupons", "items", "results", "entries"):
            val = data.get(key)
            if isinstance(val, list):
                candidates.extend(v for v in val if isinstance(v, (dict, str)))
            elif isinstance(val, dict):
                candidates.extend(v for v in val.values() if isinstance(v, (dict, str)))
        if not candidates and _entry_has_real_link_or_token(data) and data.get("success") is not False:
            candidates.append(data)
        for item in candidates:
            if isinstance(item, dict) and (item.get("success") is False or item.get("ok") is False):
                continue
            if _entry_has_real_link_or_token(item):
                return True
        return False
    t = text or ""
    if not t.strip():
        return False
    if "全部平台" in t and any(w in t for w in ("失败", "未返回", "无可用")):
        return False
    for seg in re.split(r"[\n；;]+", t):
        if any(p in seg for p in ("美团", "京东", "淘宝闪购")) and any(w in seg for w in WAIMAI_FAIL_WORDS):
            if not ENTRY_URL_RE.search(seg):
                continue
        if any(p in seg for p in ("美团", "京东", "淘宝闪购")) and _entry_has_real_link_or_token(seg):
            return True
    return False


def goods_links(data, text, structured):
    """搜索结果里的商品链接：JSON 取 goodsList，Markdown 取卡片，没有卡片时取正文里的「去下单 / 去看看」链接。"""
    if is_json(data):
        return [item["goodsUrl"] for item in data.get("goodsList") or [] if item.get("goodsUrl")]
    cards = structured.get("cards") if isinstance(structured, dict) else None
    links = [card["url"] for card in cards or [] if isinstance(card, dict) and card.get("url")]
    return links or ORDER_LINK.findall(text or "")


def main():
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(description="粉象 MCP 全链路自检")
    parser.add_argument("--url", default=os.environ.get("FENXIANG_MCP_URL") or DEFAULT_URL)
    parser.add_argument("--api-key-file")
    parser.add_argument("--timeout", type=int, default=120)
    args = parser.parse_args()

    client = build_client(args)
    result = Result()

    def call(tool, arguments):
        # 一律要 JSON：正式 Key 才会给，其余照样返回 Markdown，下面两种都认
        arguments = dict(arguments, responseFormat="json")
        return client.call_tool(tool, arguments)

    # ---- 协议 ----
    try:
        init = client.initialize()
        info = init.get("serverInfo") or {}
        result.check("initialize serverInfo", info.get("name") == SERVER_NAME, "serverInfo=%s" % info)
        result.check("initialize instructions", "buy_advice" in (init.get("instructions") or ""))
        tools = {tool.get("name"): tool for tool in client.list_tools()}
        result.check("tools/list has 9 tools", set(TOOLS).issubset(tools), "got=%s" % sorted(tools))
        result.check("tools are read-only",
                     all((tools[name].get("annotations") or {}).get("readOnlyHint") for name in TOOLS if name in tools))
        result.check("prompts/list", len(client.list_prompts()) >= 4)
    except Exception as error:
        result.check("protocol", False, str(error))
        return result.summary()

    # ---- 搜索，顺便拿在售链接 ----
    links = []
    for keyword in SEARCH_KEYWORDS:
        try:
            text, data, structured = call("goods_search", {"keyword": keyword, "platform": "all", "size": 10})
        except McpError as error:
            result.check("goods_search %s" % keyword, False, str(error))
            continue
        links = goods_links(data, text, structured)
        if len(links) >= 2:
            print("INFO  结果格式：%s" % ("JSON（正式 Key）" if is_json(data) else "Markdown（不带 Key 或测试 Key）"))
            result.check("goods_search returns items with links", True)
            result.check("goods_search summary", summary_ok(data, text), "summary=%s" % answer(data, text)[:200])
            break
    if len(links) < 2:
        result.check("goods_search returns items with links", False, "no keyword returned 2+ links")
        return result.summary()

    # ---- 按链接 ----
    link = links[0]
    try:
        text, data, structured = call("buy_advice", {"goodsUrl": link})
        serialized = (json.dumps(data, ensure_ascii=False) if data is not None else (text or "")) \
            + json.dumps(structured, ensure_ascii=False)
        if no_data(data, text):
            result.check("buy_advice no-data has next action",
                         bool(data.get("suggestedNextAction")) if is_json(data) else "建议：" in text)
        elif is_json(data):
            result.check("buy_advice conclusion and price",
                         bool(data.get("conclusionText") or data.get("recommendation"))
                         and (data.get("currentPrice") or data.get("finalPrice") or 0) > 0
                         and bool(data.get("itemTitle")),
                         "keys=%s" % keys_of(data, text))
            result.check("buy_advice summary without internal metrics", summary_ok(data, text),
                         "summary=%s" % data.get("summary"))
            result.check("buy_advice has order link", bool(data.get("goodsUrl")), "keys=%s" % keys_of(data, text))
        else:
            summary = answer(data, text)
            result.check("buy_advice conclusion and price", bool(summary) and "¥" in summary,
                         "text=%s" % (text or "")[:200])
            result.check("buy_advice summary without internal metrics", summary_ok(data, text),
                         "summary=%s" % summary[:200])
            result.check("buy_advice has order link", bool(ORDER_LINK.search(summary)), "summary=%s" % summary[:200])
        result.check("buy_advice has no commissionRebate", "commissionRebate" not in serialized)
    except Exception as error:
        result.check("buy_advice", False, str(error))

    # 每个工具两种检查：JSON 看字段，Markdown 看回答要点里有没有该有的内容
    for tool, check_name, json_ok, markdown_ok in (
            ("history_price", "history_price returns points",
             lambda d: isinstance(d.get("points"), list) and bool(d.get("points")),
             lambda summary: "历史" in summary and "¥" in summary),
            ("compare_price", "compare_price returns rows",
             lambda d: isinstance(d.get("items"), list),
             lambda summary: "¥" in summary),
            ("saving_plan", "saving_plan returns price and steps",
             lambda d: (d.get("finalPrice") or 0) > 0 and bool(d.get("steps")) and bool(d.get("planKind")),
             lambda summary: "¥" in summary)):
        try:
            text, data, _ = call(tool, {"goodsUrl": link})
            passed = json_ok(data) if is_json(data) else markdown_ok(answer(data, text))
            result.check(check_name, passed or no_data(data, text), "keys=%s" % keys_of(data, text))
        except Exception as error:
            result.check(tool, False, str(error))

    try:
        text, data, _ = call("batch_analyze", {"goodsUrls": "\n".join(links[:2])})
        passed = bool(data.get("items")) if is_json(data) else "|" in answer(data, text)
        result.check("batch_analyze returns items", passed, "keys=%s" % keys_of(data, text))
    except Exception as error:
        result.check("batch_analyze", False, str(error))

    # ---- 按名比价、按需求推荐 ----
    try:
        text, data, _ = call("compare_by_name", {"productName": MODEL_NAME})
        passed = compare_name_ok(data, text)
        result.check("compare_by_name returns rows or candidates", passed or no_data(data, text),
                     "keys=%s" % keys_of(data, text))
    except Exception as error:
        result.check("compare_by_name", False, str(error))

    try:
        text, data, _ = call("recommend_goods", {"userQuery": NEED})
        passed = (bool(data.get("groups")) or bool(data.get("clarifyQuestions")) or bool(data.get("reply"))) \
            if is_json(data) else bool(answer(data, text))
        result.check("recommend_goods returns groups or clarify", passed or no_data(data, text),
                     "keys=%s" % keys_of(data, text))
    except Exception as error:
        result.check("recommend_goods", False, str(error))

    try:
        text, data, _ = call("waimai_coupon", {})
        result.check("waimai_coupon returns platform entries", waimai_coupon_ok(data, text),
                     "keys=%s" % keys_of(data, text))
    except Exception as error:
        result.check("waimai_coupon", False, str(error))

    return result.summary()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except McpError as error:
        print("ERROR: %s" % error, file=sys.stderr)
        sys.exit(1)
