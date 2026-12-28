---
name: traceroot-quickstart
description: >
  Produce a first traceroot trace in minutes. Use when the user wants to verify their traceroot
  setup, send a test/first trace, confirm the API key and SDK are wired up correctly, or see a
  trace appear without an existing LLM app — for Python or TypeScript/Node.js.
metadata:
  author: traceroot-ai
  version: "1.0"
compatibility: >
  Python uses the `traceroot` package (pip). TypeScript/Node.js uses `@traceroot-ai/traceroot`
  (npm). Both read TRACEROOT_API_KEY from the environment.
---

# traceroot Quickstart

A minimal runnable demo (no external LLM calls) that confirms traceroot is wired up correctly.

The TypeScript demo catches a failed flush and reports that the trace could not be exported. A printed trace ID identifies the run; verify that the trace arrived before reporting success.

## Workflow

Use `traceroot` when it is on PATH. Otherwise replace the leading `traceroot` in each CLI example with `npx -y traceroot-cli@latest`, keeping the arguments unchanged.

1. Confirm the runtime: Python or TypeScript/Node.js.
2. traceroot reads `TRACEROOT_API_KEY` from the process environment; the SDK does not load `.env` itself, so a key kept there must be loaded before the SDK import (see step 6). You can still create the quickstart script without it, but the trace only appears once the key is set — tell the user to set `TRACEROOT_API_KEY` (found in the traceroot UI under project settings) before running step 4. Never hardcode or print the key.
3. Install dependencies and create the quickstart script using the appropriate reference:
   - Python → `references/python-quickstart.md`
   - TypeScript/Node.js → `references/ts-quickstart.md`
4. Run the script. It prints the trace id and flushes before exit.
5. Verify the printed trace ID with the CLI:
   `traceroot traces get <printed-trace-id> --env-file <file holding the key> --json`.
   Use the script's key file. If the key comes from the environment, omit `--env-file`. With a browser login, pass the script's project ID with `--project <id>`.
   - On success, confirm that `quickstart.root` contains its `quickstart.step` child before reporting success.
   - On `not_found` (exit 4), retry the read a couple of times over about 10 seconds to allow for ingest, then go to step 6.
   - On `auth` (exit 3), or if the CLI is unavailable, give the user the printed trace ID to look up in the traceroot UI under Traces.
6. If no trace appears: confirm `TRACEROOT_API_KEY` is loaded (in Python, import `traceroot` after `load_dotenv()`; in TypeScript, `import 'dotenv/config'` before the SDK import), confirm the flush call is present at the end (`traceroot.flush()` for Python / `await TraceRoot.flush()` for TypeScript), and for self-hosting confirm `TRACEROOT_HOST_URL` points at the right instance.

## References

- `references/python-quickstart.md` — minimal runnable Python demo and setup steps
- `references/ts-quickstart.md` — minimal runnable TypeScript/Node.js demo and setup steps
