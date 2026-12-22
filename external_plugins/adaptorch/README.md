# AdaptOrch for ZCode

Hand a multi-step coding task to the hosted [AdaptOrch](https://adaptorch.com) service from ZCode, then read the run's status, artifacts and record by ID. The work runs on the service, not on your computer.

## What it does

- Starts the published `adaptorch-mcp` client as an MCP server named `adaptorch`. It is enabled together with the plugin.
- Gives the agent tools to submit a run (`adaptorch_run`), follow or cancel it (`adaptorch_get_run`, `adaptorch_list_runs`, `adaptorch_cancel_run`), read its answer (`adaptorch_get_run` with `include_output`), list the files it published (`adaptorch_get_artifacts`) and check your plan (`adaptorch_usage`).
- Ships an `adaptorch` skill that tells the agent when to submit a run, how to follow it and how to report the result.

## Setup

1. Install [`uv`](https://docs.astral.sh/uv/) so that `uvx` is on your `PATH`.
2. Create an account at https://adaptorch.com/app/signup and a key at https://adaptorch.com/app/api-keys.
3. Install the plugin, open its settings in ZCode and enter the key in `AdaptOrch API key`.
4. For runs that call a model, also enter `Model provider`, `Model ID` and `Model provider API key`. Fill in all three or leave all three empty.
5. Start a new session and ask the agent to show your AdaptOrch usage.

If the tools are missing after you enter a key, check the key first. The server does not start with a key that the service rejects. It also does not start when only some of the three model fields are filled in.

## Network access, cost and side effects

- On the first start, `uvx` downloads the pinned package `adaptorch-mcp==0.6.5` and its dependencies from PyPI, and Python 3.12 if you don't have it.
- Tool calls go over HTTPS to `https://adaptorch.com`. The text of a task you submit leaves your computer. It goes to AdaptOrch and to the model provider that the run uses. That is the provider you configured. If you configured none, it can be the hosted provider named on the [trust page](https://adaptorch.com/trust). Leave out secrets and any code you may not share.
- Each submitted run counts against your AdaptOrch plan. Your model provider bills its tokens separately.
- The keys reach the client as environment variables, never as tool arguments. The provider key is sent only with calls that need a model.
- The plugin registers no hooks and writes nothing to your project. `uv` keeps its own download cache.

## Third-party components

| Component | License | Source |
| --- | --- | --- |
| This plugin | Proprietary, ClassicMate | This directory |
| `adaptorch-mcp` client | Proprietary, ClassicMate | https://github.com/dmae97/Adaptorch-MCP |
| AdaptOrch service | Commercial service | https://adaptorch.com |
| `uv` | MIT or Apache-2.0 | https://github.com/astral-sh/uv |

Client documentation: https://adaptorch.com/mcp-docs
