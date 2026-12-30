# TypeScript quickstart demo (no external LLM calls)

## Steps

1. Install dependencies: `npm install @traceroot-ai/traceroot dotenv`
2. Set `TRACEROOT_API_KEY` in your `.env` file.
3. Create `quickstart.mts` with the code below.
4. Run `npx -y tsx quickstart.mts` — it prints `traceId=...`.
5. Open the traceroot UI → Traces — find the `quickstart.root` trace (search the printed trace id to locate it immediately).

## quickstart.mts

```typescript
import 'dotenv/config';
import { TraceRoot, observe, getCurrentTraceId } from '@traceroot-ai/traceroot';

// Reads TRACEROOT_API_KEY from env automatically.
// instrumentModules: {} disables auto-instrumentation — this demo only uses manual spans.
TraceRoot.initialize({ instrumentModules: {} });

async function step() {
  return await observe({ name: 'quickstart.step', type: 'span' }, async () => {
    return { answer: 42 };
  });
}

async function main() {
  return await observe({ name: 'quickstart.root', type: 'agent' }, async () => {
    const result = { result: await step() };
    console.log(`traceId=${getCurrentTraceId()}`); // search this in the traceroot UI → Traces
    return result;
  });
}

try {
  await main();
} finally {
  await TraceRoot.flush().catch(() => {
    console.warn('TraceRoot flush failed. Check the project key, tracing endpoint and exporter logs.');
    process.exitCode = 1;
  });
}
```

## Notes

- The demo sets exit code 1 if the final `TraceRoot.flush()` rejects. An export already running in the background can fail after that call resolves and leave the exit code at 0. Look up the printed trace ID in step 5 and verify both `quickstart.root` and its `quickstart.step` child to confirm delivery.
- `instrumentModules: {}` disables auto-instrumentation; this demo only uses manual `observe()` spans.
- `observe()` is a function wrapper (not a decorator): pass options and an async callback.
- To target a self-hosted instance, set `TRACEROOT_HOST_URL` in `.env`.
