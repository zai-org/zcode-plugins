---
name: adaptorch
description: Use when the user wants to hand a multi-step coding task to AdaptOrch, check or cancel an AdaptOrch run, fetch its artifacts, or see their AdaptOrch plan and usage. The tools come from this plugin's adaptorch MCP server.
---

# AdaptOrch

AdaptOrch runs a task on the hosted service at adaptorch.com and returns a run record with
artifacts and evidence. The plugin's MCP server is a thin client: it forwards calls to the
service and runs no orchestration locally. A submission can consume plan quota and model
tokens can be billed separately by the provider.

## Setup

If a tool returns `ADAPTORCH_CONTROL_PLANE_TOKEN is not configured`, no API key is set yet.
Tell the user:

1. Create an account at https://adaptorch.com/app/signup (the Free plan needs no credit card).
2. Create a key at https://adaptorch.com/app/api-keys. It starts with `ado_`.
3. Open this plugin's settings in ZCode, enter the key in `AdaptOrch API key` and start a
   new session.
4. For model execution, also set `Model provider`, `Model ID` and `Model provider API key`
   in the same settings. Leave all three empty for read-only queries. The current chat model
   is not automatically available to the hosted service.

If the tools disappear after a key is entered, the MCP server could not start. Ask the user
to check two things in the plugin settings and then to start a new session: the AdaptOrch
key, which the service may have rejected, and the three model fields, which must be all
filled in or all empty.

Never ask the user to paste either key into chat, tool arguments or a committed file.

## Tools

| Tool | Use it to |
|---|---|
| `adaptorch_run` | Submit a task. Pass `prompt` for a single task, or `payload` with `subtasks` (and optional `dependencies` as `from`/`to` pairs) when the work has parts |
| `adaptorch_get_run` | Read a run's status and summary by `run_id`. Set `include_output` to `true` to get the answer |
| `adaptorch_list_runs` | List recent runs, newest first |
| `adaptorch_get_artifacts` | List the files a run published, by `run_id`, with their download URLs |
| `adaptorch_cancel_run` | Request cancellation of a run that is still in flight |
| `adaptorch_capabilities` | List the synthesis modes and options the service accepts right now |
| `adaptorch_usage` | Show the plan, period, runs used and runs remaining |
| `adaptorch_plan_catalog` | Show the current plans. Take prices only from the result of this call or from https://adaptorch.com/pricing, never from the tool description |
| `adaptorch_server_metrics` | Show call counts and latency on the hosted AdaptOrch server |
| `adaptorch_route_topology` | Get advice on the order of subtasks. It calls no model and uses no quota |
| `adaptorch_navigate_evidence` | Turn source texts into a graph file for the AdaptOrch dashboard. The texts go to the service and the result contains them in full, so ask the user first |

The service may also advertise `adaptorch_verify_candidate`, which runs approved checks on
an existing commit of a registered repository, and `adaptorch_get_verification_report`,
which reads the stored report. Use them only when they appear in the tool list.

## Running a task

- Submit a run only when the user asked for one. Explain potential plan and provider costs.
- Ask before sending private code or other sensitive context unless the user has already
  authorized that scope. The service receives submitted prompts and context.
- Keep secrets, credentials and private keys out of `prompt`, `context` and `payload`.
- Check `adaptorch_capabilities` before setting `synthesis_mode` or `output_extractor`
  instead of guessing values.
- Leave `timeout_seconds` at 120 or less. This client stops waiting after 130 seconds and
  then reports an error although the run continues.
- For long work, set `wait_for_terminal` to `false`, then poll `adaptorch_get_run`. Use
  `adaptorch_cancel_run` if the user wants to stop.
- Do not blindly resubmit after a timeout: the original submission may have succeeded.
  Check existing runs first.
- If a call returns `QUOTA_EXCEEDED`, stop retrying. Show the usage from
  `adaptorch_usage` and point the user to https://adaptorch.com/pricing.

## Reporting results

- Report the status and fields the service returned. Don't infer success from a missing
  error.
- A completed run, a passed check or a receipt is evidence about what ran. It is not a
  proof that the code is correct, and it is not a release approval. Say so when it matters.
- Report failed, timed-out and unknown verification states as they are.
- Link the run on the dashboard at https://adaptorch.com/app/runs when the user wants to
  look at it there.
