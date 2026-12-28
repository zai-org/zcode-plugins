# Python offline eval

## Steps

1. Install: `pip install traceroot python-dotenv` (plus whatever your task needs).
2. Put the task's provider key (`ANTHROPIC_API_KEY` here) in `.env`. A local run needs no
   traceroot key.
3. Create the eval file (below) and run it: `traceroot evals run eval_weather.py`. It prints the
   run id and each metric's mean.
   If the CLI is missing or too old to recognize `evals run`, replace only the leading
   `traceroot` with `npx -y traceroot-cli@latest` for this and subsequent commands.
4. To put the run on traceroot, with each case's trace, add `--upload` (needs a project API key).

## eval_weather.py

```python
from dotenv import load_dotenv
load_dotenv()

import os
import anthropic
import traceroot
from traceroot import Dataset, Evaluation, Score

MODEL = "claude-opus-5-5"
SYSTEM_PROMPT = (
    "You are a weather assistant. Answer using ONLY the data provided. Present the facts "
    "and a short Comparison section only. Do NOT add a concluding paragraph."
)
WEATHER_FACTS = {
    "San Francisco": "68°F, Foggy, 75% humidity",
    "Tokyo": "72°F, Sunny, 50% humidity",
    "London": "59°F, Rainy, 88% humidity",
    "Paris": "64°F, Cloudy, 70% humidity",
}
CASES = [
    {"query": "What's the weather in San Francisco and Tokyo? Compare them.",
     "cities": ["San Francisco", "Tokyo"]},
    {"query": "Compare the weather in London and Paris.",
     "cities": ["London", "Paris"]},
]

# Identity is the NAME. An uploaded run provisions this for you — no manual push.
DATASET = Dataset("weather-no-conclusion")
for case in CASES:
    DATASET.add(input=case)

traceroot.initialize(
    api_key=os.environ.get("TRACEROOT_API_KEY"),
    integrations=[traceroot.Integration.ANTHROPIC],  # auto-traces the task's LLM call
)
_llm = anthropic.Anthropic()


# The system under evaluation: one input in, one output out.
def task(input):
    facts = "\n".join(f"{c}: {WEATHER_FACTS[c]}" for c in input["cities"])
    resp = _llm.messages.create(
        model=MODEL, max_tokens=400, system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": f"{input['query']}\n\nData:\n{facts}"}],
    )
    return "".join(b.text for b in resp.content if getattr(b, "type", None) == "text")


# An ordinary function is a scorer. Returning a Score adds a metric name + a per-case comment.
# The value is a BOOL, so it is its own pass/fail verdict — no threshold needed. The function is
# named for the metric it emits, which is what keeps that verdict bound once you add a 2nd scorer.
def coverage(input, output, expected=None):
    hit = all(c.lower() in (output or "").lower() for c in input["cities"])
    return Score(
        name="coverage",
        value=hit,
        comment="all cities present" if hit else "missing a city",
    )


# Module level, so `traceroot evals run` finds it. Defining it doesn't run it.
evaluation = Evaluation(
    name="weather-no-conclusion",
    dataset=DATASET,
    task=task,
    scorers=[coverage],
)
```

## `Evaluation` / `evaluate()` parameters

`Evaluation(...)` and `evaluate(...)` take the same keyword-only arguments (`evaluate()` also
takes `transport`, an alias for `report_to`); `evaluate()` runs in process, for calling an eval
from your own code. `name`, `dataset`, `task`, `scorers` are what you need for a first eval.

| Parameter | Meaning |
|---|---|
| `name` | the evaluation's display name (required) |
| `dataset` | a `Dataset`, a `DatasetSnapshot`, or a list of cases (required) |
| `task` | `callable(input) -> output` (required) |
| `scorers` | sequence of scorer callables (required) |
| `local` | `True` runs in full and reports **nowhere**; mutually exclusive with a transport |
| `evaluation_key` | stable grouping identity; defaults to `name` |
| `max_concurrency` | cases in flight, default `10` |
| `timeout` | per-case bound in seconds, bounding the task *and* its scorers |
| `select` | `callable(EvalCase) -> bool` to run a subset |
| `metadata` | free-form dict attached to the run record |
| `candidate_version` | label for the candidate under test (a git sha, a model id) |
| `environment` | defaults to `"evaluation"` |
| `dataset_id` | associate the run with an existing platform dataset (skips auto-provision) |
| `transport` / `report_to` | explicit reporting sink; prefer `local=True` for a local run |
| `progress` | live console progress bar; default auto (on for a TTY, off when piped) |

There is **no** `main_score` parameter, and **no `run_scorers`** — whole-run scorers were removed;
aggregate across cases yourself from the returned result. `retry` is deliberately not implemented
and raises `NotImplementedError` rather than silently doing nothing.

`local=True` is the one-word local path — run in full, report nowhere. It is close to
`transport=FakeTransport()` but goes further: it also installs a **non-exporting tracer** (zero
spans leave the process) and suppresses global auto-init, which a bare `FakeTransport` does not.
Passing `local=True` and a `transport` together raises.

**`name` vs `evaluation_key`.** `name` is the display label; `evaluation_key` is the stable identity
runs are grouped by (the same split as a scorer's `name` vs `key`). Set it to keep one history
across a rename, or to group the Python and TypeScript runs of one evaluation.

`evaluate_async(...)` is the async form. `Evaluation(...)` is the reusable object form — build it
once, then `.run()` / `.run_async()`, optionally with per-run overrides.

## Async tasks and scorers

Both may be `async def`; the engine unifies sync and async and bounds concurrency either way. Sync
callables run in a bounded thread pool, so the active span still parents anything they trace.

## Imports

Python has a real top-level/submodule split — unlike TypeScript, where everything comes from the
package root. The authoring surface is top-level:

```python
from traceroot import (
    Dataset, DatasetSnapshot, EvalCase, Score, DeferredScore,
    Scorer, ScorerContext, scorer, llm_judge,
    Evaluation, evaluate, evaluate_async,
    EvalRunResult, EvalItemResult, RunDatasetRef, ScoreSummary, UploadState, case_status,
    pull_dataset, pull_dataset_version,
    DatasetConflictError, DatasetPublishAborted, EvalCompletionError,
)
```

Transports, dataset sync, and the introspection helpers live **only** under `traceroot.eval`:

```python
from traceroot.eval import (
    describe_scorers, aggregate_scores,
    FakeTransport, PlatformTransport, PlatformDatasetSync, LocalDatasetSync, PushResult,
)
```

`Scorer.code` and `Scorer.llm_judge` are the same callables as the older `scorer` / `llm_judge`
imports, which still work.

## Do you need `initialize()`?

`evaluate()` resolves `TRACEROOT_API_KEY` from the environment on its own, so a plain eval runs
without an explicit `initialize()`. Call it when you want the **task's own LLM calls traced** inside
each case — that is what `integrations=[...]` turns on, and it is why the example above passes
`traceroot.Integration.ANTHROPIC`. Without it the run still reports; the task span just has no
child LLM span.

## Reading the result

`evaluate()` prints its summary on completion whenever the progress bar is shown (interactive, or
`progress=True`). Piped, in CI, or called programmatically, stdout stays clean and you read the
result yourself:

```python
run.summary()                        # the same string it auto-prints
run.results                          # list[EvalItemResult]
run.errored                          # int — COUNT of cases with a task or scorer error
run.not_scored                       # int — COUNT of cases that did NOT error
run.errors()                         # list[EvalItemResult] — the errored cases themselves
run.task_error_count                 # of those, the ones where the task itself raised
run.scorer_error_count
run.upload_state.dashboard_url       # link to the reported run
run.upload_state.failed_result_count # per-case POSTs dropped; >0 means silently-missing results
run.candidate_version
run.save("run.json")                 # EvalRunResult.load(path) reads it back
run.upload()                         # report a retained/loaded run later
case_status(item)                    # per case: "errored" | "not_scored"
```

`summary()` is a head line plus one line per metric:

```
EvalRunResult(name='weather-no-conclusion', cases=2, errored=0, not_scored=2, task_errors=0, upload=uploaded)
  coverage: mean=1 pass=2/2 count=2
```

`pass=k/n` appears for any metric whose scores are **judgeable**: boolean values always are;
numeric values only once their scorer declares a `threshold`. It is resolved exactly as the platform
resolves it, so the local pass-rate matches what the dashboard will show.

Per-case status is `errored` or `not_scored` — there is no run-level pass/fail to read or compute.

**`not_scored` does not mean "no score was emitted."** Per-case status has exactly two values, and
`not_scored` is simply *not `errored`* — every case that ran cleanly carries it, scores and all.
That is why the run above reports `not_scored=2` alongside `pass=2/2`. Call `run.errors()` to get
the failed cases; read the metric lines to see what was scored.

**`errored` and `not_scored` are counts, not collections** — they are `int` properties, so
`for item in run.errored:` raises `TypeError: 'int' object is not iterable`. Iterate `run.errors()`
for the errored items, or `run.results` for every item.
`aggregate_scores(...)` gives each metric's mean and count; numeric and boolean values contribute
to the mean, categorical values to the count only.

A scorer that raises fails that scorer on that case and marks the case `errored`; the run itself
completes and reports. A scorer that returns a non-finite number (`nan`, `inf`) never counts as a
zero: an uploaded run records it as a scorer error, and a local run counts the score but leaves it
out of the mean.

## Running without reporting

Pass `local=True`. The run executes in full and returns a complete `EvalRunResult`, but reports
nowhere — no credentials, no HTTP, no dataset publish, and a **non-exporting tracer**, so no spans
leave the process either. Safe on a laptop or in CI without a key. Leave it off an evaluation you run
with `traceroot evals run`: that run is local anyway, and `local=True` makes `--upload` exit `17`.

One trade-off to name for the user: comparing candidates across `candidate_version` happens on the
dashboard, so only reported runs appear there. To check a change against an earlier run on this
machine, use `traceroot evals run <file> --baseline <run id>`.

## Asserting the wire in tests

`local=True` discards the record of what *would* have been sent. When a test needs to assert that
sequence, pass `transport=FakeTransport()` instead — it makes zero HTTP calls and records the exact
call order in `.calls`:

```
create_run → register_item×N → record_item_result×N → record_scores×N → finish_run
```

`local=True` reports nowhere like a `FakeTransport` whose record is thrown away — but it is not
identical: `FakeTransport` runs the normal exporting tracer (spans can still be exported), whereas
`local=True` uses a non-exporting tracer and suppresses auto-init. Use `local` to run leak-free; use
`FakeTransport` to assert the wire. Import it from `traceroot.eval`.
