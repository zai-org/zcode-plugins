---
name: adaptorch
description: Use when the user explicitly requests an AdaptOrch run, its status, artifacts, cancellation, plan, or usage through the AdaptOrch MCP tools.
license: LicenseRef-Proprietary
---

# AdaptOrch

Use the `adaptorch` MCP server (hosted at https://adaptorch.com/mcp) only when the user explicitly requests an AdaptOrch run or asks about an existing run, its artifacts, cancellation, plan, or usage. Do not start a run for ordinary coding tasks.

## Setup

The server requires an AdaptOrch API key issued after signup at https://adaptorch.com, provided through the `ADAPTORCH_API_KEY` environment variable. If authentication fails, tell the user to set that variable and restart ZCode; never ask them to paste the key into chat.

## Workflow

1. Confirm the goal and any constraints from the user's request.
2. Start the run with the MCP tools and report the run identifier.
3. Poll status only as needed, then retrieve artifacts and summarize the evidence with links or identifiers returned by the server.
4. Cancel a run only when the user asks.
5. For plan or usage questions, report exactly what the server returns.

## Boundaries

- Network access is limited to https://adaptorch.com/mcp.
- Do not send secrets, credentials, or unrelated repository content to the service.
- Hosted runs may consume plan quota; mention this before starting a run if the user has not already acknowledged it.
