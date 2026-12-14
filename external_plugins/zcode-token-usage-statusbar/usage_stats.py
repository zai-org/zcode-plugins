# -*- coding: utf-8 -*-
"""Usage rate calculations shared by CLI and snapshots; no database or host state."""
import math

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


def query_first_token_cover_rules(con):
    """三态「首块即落章」规则查询（v540）：单条 SQL 按 (provider_id, model_id)
    汇总充分统计量，在 Python 侧同时算出模型级判定（含负覆写 False）与非异构
    provider 级兜底集合；任一异常静默降级为空规则（fail-closed 走 started_at）。"""
    if con is None:
        return FirstTokenCoverRules()
    try:
        rows = con.execute(
            """select provider_id, model_id, count(*) n,
                      sum(reasoning_tokens) sx, sum(time_to_first_token_ms) sy,
                      sum(reasoning_tokens * time_to_first_token_ms) sxy,
                      sum(reasoning_tokens * reasoning_tokens) sxx
               from model_usage
               where status = 'completed'
                 and reasoning_tokens > 0 and time_to_first_token_ms is not null
                 and time_to_first_token_ms >= 0
                 and provider_id is not null and provider_id != ''
               group by provider_id, model_id""").fetchall()
    except Exception:
        return FirstTokenCoverRules()
    by_model = {}
    verdicts = {}
    prov_agg = {}
    for r in rows:
        pid = r[0]
        mid = r[1]
        n = r[2] or 0
        sx = r[3] or 0
        sy = r[4] or 0
        sxy = r[5] or 0
        sxx = r[6] or 0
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


def row_gen_ms(row, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """按快照侧（zusage._row_gen_ms）口径计算一行 model_usage 的生成窗口毫秒数：
    first_token_at 缺失、非正或窗口非正则不可信（返回 None，保留 AGENTS.md §5 场景 4）；
    含思考段（reasoning>0）或 Claude 系列且非 covers 时从 started_at 起算，缺少有效
    started_at 或 ct <= st 时返回 None（v540 对齐 request_stats/scope_totals，不再静默
    回退 ct - ft 虚高）。"""
    ft, ct, st = row["first_token_at"], row["completed_at"], row["started_at"]
    if not (_number(ft) and _number(ct) and ft > 0 and ct > ft):
        return None
    if _uses_started_window(row, covers, hides_reasoning_fn=hides_reasoning_fn):
        if not (_number(st) and st >= 0 and ct > st):
            return None
        return ct - st
    return ct - ft


def request_stats(row, covers=frozenset()):
    """Output includes reasoning. Missing/invalid generation windows stay unrated.
    Thinking rows default to the started_at window (thinking before the first token);
    providers in `covers` stream thinking after the first token, so their thinking is
    already inside the first-token window and the window stays first_token_at-based."""
    output = row["output_tokens"] or 0
    reasoning = row["reasoning_tokens"] or 0
    completed = row["completed_at"]
    start = row["started_at"] if _uses_started_window(row, covers) else row["first_token_at"]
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
    （_uses_started_window 选窗口、_number+完成晚于起点、MIN/MAX 界、正输出），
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
        start = (row["started_at"]
                 if _uses_started_window(row, covers, hides_reasoning_fn=hides_reasoning_fn)
                 else row["first_token_at"])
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
