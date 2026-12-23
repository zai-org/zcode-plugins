# -*- coding: utf-8 -*-
"""Usage rate calculations shared by CLI and snapshots; no database or host state."""
import math
import re

MIN_GEN_MS = 200
MAX_GEN_MS = 3_600_000


def hides_reasoning(model_id):
    return "claude" in (model_id or "").lower()


def round1(value):
    rounded = round(value, 1)
    return int(rounded) if rounded == int(rounded) else rounded


def _number(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value))


class FirstTokenCoverRules:
    """三态「首块即落章」规则（v540）：
    - by_model: {(provider_id, model_id): bool}（样本 ≥5 且方差 >0 的模型级判定，支持负覆写 False）
    - by_provider: frozenset[str]（非异构 provider 中汇总斜率 <2.0 的 provider 集合）
    - heterogeneous: frozenset[str]（同一 provider 同时含模型级 True 与 False 时标记为异构，
      样本 <5 的新模型 fail-closed 走 started_at，不被同中转站多数派误判）
    """
    __slots__ = ("by_model", "by_provider", "heterogeneous")

    def __init__(self, by_model=None, by_provider=frozenset(), heterogeneous=frozenset()):
        self.by_model = dict(by_model) if by_model else {}
        self.by_provider = frozenset(by_provider)
        self.heterogeneous = frozenset(heterogeneous)

    def covers(self, provider_id, model_id=None):
        if not provider_id:
            return False
        if model_id is not None:
            key = (provider_id, model_id)
            if key in self.by_model:
                return self.by_model[key]
        if provider_id in self.heterogeneous:
            return False
        return provider_id in self.by_provider

    def __contains__(self, provider_id):
        return provider_id in self.by_provider and provider_id not in self.heterogeneous

    def __eq__(self, other):
        if isinstance(other, FirstTokenCoverRules):
            return (self.by_model == other.by_model
                    and self.by_provider == other.by_provider
                    and self.heterogeneous == other.heterogeneous)
        return NotImplemented


def query_first_token_covers(con):
    """「首块即落章」provider 集合（公开签名与 frozenset[str] 返回形状冻结）：对该 provider 已完成请求的
    (reasoning_tokens, time_to_first_token_ms) 做最小二乘斜率，<2.0 ms/token 说明
    首字时间不随推理量增长——思考在首字后随输出流出，首字窗口已含思考；样本 <5
    或推理量无变化不判（走 started_at 推理前置默认）。"""
    if con is None:
        return frozenset()
    try:
        rows = con.execute(
            """select provider_id, count(*) n,
                      sum(reasoning_tokens) sx, sum(time_to_first_token_ms) sy,
                      sum(reasoning_tokens * time_to_first_token_ms) sxy,
                      sum(reasoning_tokens * reasoning_tokens) sxx
               from model_usage
               where status = 'completed'
                 and reasoning_tokens > 0 and time_to_first_token_ms is not null
                 and time_to_first_token_ms >= 0
                 and provider_id is not null and provider_id != ''
               group by provider_id""").fetchall()
    except Exception:
        return frozenset()
    out = set()
    for r in rows:
        n = r[1] or 0
        sx = r[2] or 0
        denom = n * (r[5] or 0) - sx * sx
        if n < 5 or denom <= 0:
            continue
        slope = (n * (r[4] or 0) - sx * (r[3] or 0)) / denom
        if slope < 2.0:
            out.add(r[0])
    return frozenset(out)


# 「首块即落章」充分统计量的汇总 SQL（单源）：按 (provider_id, model_id) 聚出五元组
# (n, Σx, Σy, Σxy, Σxx)，x = reasoning_tokens、y = time_to_first_token_ms。五元组对行是可加的，
# 全量与增量（rowid 更大的行）用的是同一条口径。调用方要 SQL 文本一律经 cover_stats_sql，
# 不在这里拼第二份。
_COVER_STATS_SQL = """select provider_id, model_id, count(*) n,
                      sum(reasoning_tokens) sx, sum(time_to_first_token_ms) sy,
                      sum(reasoning_tokens * time_to_first_token_ms) sxy,
                      sum(reasoning_tokens * reasoning_tokens) sxx
               from model_usage
               where status = 'completed'
                 and reasoning_tokens > 0 and time_to_first_token_ms is not null
                 and time_to_first_token_ms >= 0
                 and provider_id is not null and provider_id != ''
               group by provider_id, model_id"""
_COVER_STATS_ROWID_ANCHOR = "where status = 'completed'"


def cover_stats_sql(rowid_after=False, rowid_to=False):
    """汇总 SQL 文本，可选 rowid 上下界（绑定参数排在最前：先下界、再上界）。
    增量段给下界：按主 B 树的范围扫描只读新增行，耗时与历史总量无关；
    同时给上界：把一次构建钉在读到的水位之内，扫描期间别的新增行留给下一次，不重复累加。"""
    if not rowid_after and not rowid_to:
        return _COVER_STATS_SQL
    bounds = []
    if rowid_after:
        bounds.append("rowid > ?")
    if rowid_to:
        bounds.append("rowid <= ?")
    # 锚点必须命中：命中不了时返回的仍是全量语句，带界调用会把参数绑错
    assert _COVER_STATS_ROWID_ANCHOR in _COVER_STATS_SQL
    return _COVER_STATS_SQL.replace(
        _COVER_STATS_ROWID_ANCHOR, "where " + " and ".join(bounds) + " and status = 'completed'", 1)


def cover_stats_from_rows(rows):
    """汇总 SQL 的行 → {(provider_id, model_id): [n, sx, sy, sxy, sxx]}。
    同键多行（分片合并）按元素相加；NULL 分量按 0 计。model_id 可为 None（SQL 的 NULL 组）。"""
    stats = {}
    for r in rows:
        key = (r[0], r[1])
        acc = stats.get(key)
        vals = [r[2] or 0, r[3] or 0, r[4] or 0, r[5] or 0, r[6] or 0]
        if acc is None:
            stats[key] = vals
        else:
            for i in range(5):
                acc[i] += vals[i]
    return stats


def cover_stats_merge(base, delta):
    """充分统计量按 (provider_id, model_id) 合并：五元组逐元素相加（Σ 可加），返回新字典。
    base / delta 均不被修改。"""
    out = {key: list(v) for key, v in base.items()}
    for key, vals in delta.items():
        acc = out.get(key)
        if acc is None:
            out[key] = list(vals)
        else:
            for i in range(5):
                acc[i] += vals[i]
    return out


def cover_rules_from_stats(stats):
    """由 {(provider_id, model_id): [n, sx, sy, sxy, sxx]} 推导三态规则
    （与 zusage._cover_rules_from_agg 逐行同式；那份是单文件部署的内联同款，改动两处同步）。"""
    by_model = {}
    verdicts = {}
    prov_agg = {}
    for (pid, mid), stat in stats.items():
        n, sx, sy, sxy, sxx = stat
        agg = prov_agg.get(pid)
        if agg is None:
            prov_agg[pid] = [n, sx, sy, sxy, sxx]
        else:
            agg[0] += n
            agg[1] += sx
            agg[2] += sy
            agg[3] += sxy
            agg[4] += sxx
        denom = n * sxx - sx * sx
        if mid is not None and mid != "" and n >= 5 and denom > 0:
            slope = (n * sxy - sx * sy) / denom
            v = slope < 2.0
            by_model[(pid, mid)] = v
            verdicts.setdefault(pid, set()).add(v)
    heterogeneous = frozenset(pid for pid, vs in verdicts.items() if True in vs and False in vs)
    by_provider = set()
    for pid, agg in prov_agg.items():
        if pid in heterogeneous:
            continue
        pn, psx, psy, psxy, psxx = agg
        pdenom = pn * psxx - psx * psx
        if pn >= 5 and pdenom > 0:
            if (pn * psxy - psx * psy) / pdenom < 2.0:
                by_provider.add(pid)
    return FirstTokenCoverRules(by_model, by_provider, heterogeneous)


def query_first_token_cover_rules(con):
    """三态「首块即落章」规则查询（v540）：单条 SQL 按 (provider_id, model_id)
    汇总充分统计量，在 Python 侧同时算出模型级判定（含负覆写 False）与非异构
    provider 级兜底集合；任一异常静默降级为空规则（fail-closed 走 started_at）。
    这条是全表聚合：耗时随历史请求总量线性增长，逐问一次性进程（token_rate 的
    hook / --turn 路径）走 token_rate 的持久增量缓存，不在这里加记忆。"""
    if con is None:
        return FirstTokenCoverRules()
    try:
        rows = con.execute(cover_stats_sql()).fetchall()
    except Exception:
        return FirstTokenCoverRules()
    return cover_rules_from_stats(cover_stats_from_rows(rows))


# 忙锁报文：只认这些完整说法，不用 "locked" / "busy" 裸子串（路径或对象名里带这两个词的
# 非忙锁报文不该被当成忙锁去重试、也不该被换成「库正忙」的文案）
_BUSY_MESSAGE_RE = re.compile(
    r"\b(?:database|table|schema)\s+(?:is\s+)?(?:locked|busy)\b|\bSQLITE_(?:BUSY|LOCKED)\b", re.IGNORECASE)


def is_busy_error(exc):
    """SQLite 忙锁判定。异常带数字错误码时（Python 3.11+ 由驱动写进 sqlite_errorcode）只认错误码：
    SQLITE_BUSY(5)、SQLITE_LOCKED(6) 及其扩展码（低 8 位相同）。没有错误码时（手工构造的异常、
    字符串）按报文匹配 "database is locked" / "database table is locked" / "database schema is locked" /
    "database is busy" 与 SQLITE_BUSY / SQLITE_LOCKED 字样。exc 可以是异常、字符串或 None。"""
    code = getattr(exc, "sqlite_errorcode", None)
    if isinstance(code, int) and not isinstance(code, bool):
        return (code & 0xFF) in (5, 6)
    return bool(_BUSY_MESSAGE_RE.search(str(exc if exc is not None else "")))


def _uses_started_window(row, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """含思考段（reasoning>0）或隐藏思考的模型（Claude）默认将生成窗口前移到 started_at；
    provider/model 在 covers（首块即落章）时思考已在首字窗口内，保持从 first_token_at 起算。
    兼容旧 frozenset[str] 与新 FirstTokenCoverRules 两种入参。"""
    reasoning = row["reasoning_tokens"] or 0
    has_reasoning = _number(reasoning) and reasoning > 0
    mid = row["model_id"]
    if not (has_reasoning or hides_reasoning_fn(mid)):
        return False
    try:
        pid = row["provider_id"]
    except (KeyError, IndexError):
        pid = None
    if isinstance(covers, FirstTokenCoverRules):
        return not covers.covers(pid, mid)
    return pid not in covers


def row_window_start(row, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """一行 model_usage 的生成窗口起点（毫秒时刻），不可信返回 None：
    首字有效时——含思考段（reasoning>0）或 Claude 系列且非 covers 用 started_at
    （思考前置在首字之前），否则用 first_token_at；首字缺失/非正（宿主对直出工具
    调用的请求常不记首字：2026-12-18 真库近 24h 主轮 GLM-5.3-FlashX 缺 38%、
    GLM-5.4 仅 5.7%，集中在 finish_reason=tool-calls）回退 started_at 取最宽诚实
    窗口——含首字等待，速度略偏低，与思考模型同口径族；started_at 也无效才返回
    None（v540 的「缺首字即 unrated」据此放宽）。"""
    ft, st = row["first_token_at"], row["started_at"]
    st_ok = _number(st) and st >= 0
    if _number(ft) and ft > 0:
        if _uses_started_window(row, covers, hides_reasoning_fn=hides_reasoning_fn):
            return st if st_ok else None
        return ft
    return st if st_ok else None


def row_gen_ms(row, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """按快照侧（zusage._row_gen_ms）口径计算一行 model_usage 的生成窗口毫秒数：
    窗口起点单点在 row_window_start（首字有效按思考形态选窗；无首字回退 started_at），
    completed 晚于起点才可信，否则返回 None（AGENTS.md §5 场景 4）。"""
    start = row_window_start(row, covers, hides_reasoning_fn=hides_reasoning_fn)
    ct = row["completed_at"]
    if start is None or not (_number(ct) and ct > start):
        return None
    return ct - start


def request_stats(row, covers=frozenset()):
    """Output includes reasoning. Missing/invalid generation windows stay unrated.
    Thinking rows default to the started_at window (thinking before the first token);
    providers in `covers` stream thinking after the first token, so their thinking is
    already inside the first-token window and the window stays first_token_at-based."""
    output = row["output_tokens"] or 0
    reasoning = row["reasoning_tokens"] or 0
    completed = row["completed_at"]
    start = row_window_start(row, covers)
    duration = completed - start if _number(completed) and _number(start) and completed > start else None
    reason = None
    if duration is None:
        reason = "missingGenerationWindow"
    elif not MIN_GEN_MS <= duration < MAX_GEN_MS:
        reason = "generationWindowOutOfRange"
    elif not _number(output) or output <= 0:
        reason = "noOutput"
    rated = reason is None
    ttft = row["time_to_first_token_ms"]
    return {
        "model": row["model_id"],
        "outputTokens": output,
        "reasoningTokens": reasoning,
        "ttftMs": ttft if _number(ttft) and ttft >= 0 else None,
        "genMs": duration,
        "tokPerSec": round1(output / duration * 1000) if rated else None,
        "completedAt": completed,
        "ratedOutput": output if rated else 0,
        "unratedOutput": 0 if rated else output,
        "rateUnavailableReason": reason,
    }


def aggregate_requests(items):
    """Weighted rate uses only rated output/windows, never all output as numerator.
    单趟累计（WP5）：不把 items 物化成列表，
    rated 分量在同一循环内累加，2 万行长会话不再整帧驻留字典；求和顺序与逐行
    列表版一致，整数/浮点结果逐位相同，返回键与形状不变。"""
    requests = 0
    total_output = 0
    total_reasoning = 0
    rated_output = 0
    duration = 0
    rated_n = 0
    peak = None
    for item in items:
        requests += 1
        output = item["outputTokens"]
        total_output += output
        total_reasoning += item["reasoningTokens"]
        tps = item["tokPerSec"]
        if tps is not None:
            rated_n += 1
            rated_output += output
            duration += item["genMs"]
            if peak is None or tps > peak:
                peak = tps
    return {
        "requests": requests,
        "rated": rated_n,
        "unrated": requests - rated_n,
        "totalOutput": total_output,
        "totalReasoning": total_reasoning,
        "ratedOutput": rated_output,
        "unratedOutput": total_output - rated_output,
        "rateCoverage": rated_output / total_output if total_output > 0 else None,
        "genMs": duration,
        "tokPerSec": round1(rated_output / duration * 1000) if rated_n else None,
        "peak": peak,
    }


def scope_totals(rows, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """单趟累计一个 scope 的会话级总量与可评分分量（WP5；
    token_rate.session_aggregate 消费，公式仍单源在本模块）：一次遍历同时给出原独立
    SUM 查询的五组总量（count/output/reasoning/input/cache_read，与 SQL
    count(*)/coalesce(sum(…),0) 在整数域逐值相等）与加权会话均的分子分母
    （ratedOutput/ratedGenMs）。评分判定与 request_stats 同一内部实现
    （row_window_start 选窗口、_number+完成晚于起点、MIN/MAX 界、正输出），
    不在调用方复制公式分支；unrated 行只计总量不进窗口分量。
    浮点等价性：求和按行序左折，与 request_stats+aggregate_requests 路径逐位一致。"""
    requests = 0
    total_output = 0
    total_reasoning = 0
    total_input = 0
    total_cache_read = 0
    rated_output = 0
    rated_gen_ms = 0
    for row in rows:
        requests += 1
        output = row["output_tokens"] or 0
        total_output += output
        total_reasoning += row["reasoning_tokens"] or 0
        total_input += row["input_tokens"] or 0
        total_cache_read += row["cache_read_input_tokens"] or 0
        completed = row["completed_at"]
        start = row_window_start(row, covers, hides_reasoning_fn=hides_reasoning_fn)
        if not (_number(completed) and _number(start) and completed > start):
            continue
        gen_ms = completed - start
        if MIN_GEN_MS <= gen_ms < MAX_GEN_MS and _number(output) and output > 0:
            rated_output += output
            rated_gen_ms += gen_ms
    return {"requests": requests, "totalOutput": total_output,
            "totalReasoning": total_reasoning, "totalInput": total_input,
            "totalCacheRead": total_cache_read,
            "ratedOutput": rated_output, "ratedGenMs": rated_gen_ms}
