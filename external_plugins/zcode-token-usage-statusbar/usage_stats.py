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


def query_first_token_covers(con):
    """「首块即落章」provider 集合（zusage._provider_first_token_covers 与
    token_rate.first_token_covers 共用单一事实源）：对该 provider 的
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
               where reasoning_tokens > 0 and time_to_first_token_ms is not null
                 and provider_id is not null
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


def _uses_started_window(row, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """含思考段（reasoning>0）或隐藏思考的模型（Claude）默认将生成窗口前移到 started_at；
    provider 在 covers（首块即落章）时思考已在首字窗口内，保持从 first_token_at 起算。"""
    reasoning = row["reasoning_tokens"] or 0
    if not (reasoning > 0 or hides_reasoning_fn(row["model_id"])):
        return False
    try:
        pid = row["provider_id"]
    except (KeyError, IndexError):
        pid = None
    return pid not in covers


def row_gen_ms(row, covers=frozenset(), hides_reasoning_fn=hides_reasoning):
    """按快照侧（zusage._row_gen_ms）口径计算一行 model_usage 的生成窗口毫秒数：
    first_token_at 缺失或窗口非正则不可信（返回 None）；含思考段（reasoning>0）或
    Claude 系列默认从 started_at 起算，provider 在 covers（首块即落章）时保持从
    first_token_at 起算。"""
    ft, ct, st = row["first_token_at"], row["completed_at"], row["started_at"]
    if not ft or not ct or ct <= ft:
        return None
    gen_ms = ct - ft
    if _uses_started_window(row, covers, hides_reasoning_fn=hides_reasoning_fn) and st and ct > st:
        gen_ms = ct - st
    return gen_ms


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
    单趟累计（WP5，specs/perf-token-rate-aggregation.md）：不把 items 物化成列表，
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
    """单趟累计一个 scope 的会话级总量与可评分分量（WP5，specs/perf-token-rate-aggregation.md；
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
