# TypeScript instrumentation

## Initialize once

Initialize once in the application's startup function before its first instrumented call. Load environment variables before initialization. Preserve the existing environment load order for modules that read their own credentials during import.

Next.js loads `instrumentation.ts` on the edge runtime too. A top-level import of `@traceroot-ai/traceroot` loads `node:child_process` through git detection, so the edge runtime cannot load that file. Import the SDK and the provider modules inside `register()`, and only when `process.env.NEXT_RUNTIME === 'nodejs'`:

```typescript
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { TraceRoot } = await import('@traceroot-ai/traceroot');
    const { default: OpenAI } = await import('openai');
    TraceRoot.initialize({
      instrumentModules: {
        openAI: OpenAI, // only the modules this project uses
      },
    });
  }
}
```

For a Node service, add the imports to its existing entry module. Keep only the provider imports and entries the service uses.

```typescript
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { TraceRoot } from '@traceroot-ai/traceroot';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
```

Insert initialization in the startup path the application already runs, before its first instrumented call. For a framework-managed service, use its startup hook. Reuse the app's environment loader if it already supplies the key. Otherwise, when setup selected a file, resolve its path from the running entry module. This ES module example assumes setup selected `.env.local` beside that module.

```typescript
config({ path: fileURLToPath(new URL('./.env.local', import.meta.url)) });
TraceRoot.initialize({
  instrumentModules: {
    openAI: OpenAI,
    anthropic: Anthropic,
  },
});
```

For a CommonJS entry module in the same layout, use `config({ path: require('node:path').join(__dirname, '.env.local') })`.

Run the service's tests with `TRACEROOT_ENABLED=false`. An observed function can initialize the SDK lazily when a project key is present.

`TRACEROOT_API_KEY` is read from the environment automatically. No need to pass it explicitly.

### Environment

TypeScript reads `TRACEROOT_ENVIRONMENT`, or `initialize({ environment })`. Each span gets `traceroot.environment`, which is what the backend stores, and `deployment.environment` as well. If unset, `traceroot.environment` is left empty.

Other supported `instrumentModules` keys: `claudeAgentSDK`, `bedrock`, `openaiAgents` (pass the imported module, same as above). Pass only the ones the project uses. The Vercel AI SDK is not one of those keys. For Mastra, use `@traceroot-ai/mastra`'s `TraceRootExporter` instead of `instrumentModules`.

### Vercel AI SDK

AI SDK 7 does not emit OpenTelemetry spans on its own. `experimental_telemetry: { isEnabled: true }` only notifies telemetry integrations, and none are registered until you add `@ai-sdk/otel`. Choose an `@ai-sdk/otel` release whose declared `ai` dependency matches the project's installed version. Compare `npm ls ai` with `npm view @ai-sdk/otel@<version> dependencies.ai` before installing. A mismatched pair fails to compile, because `OpenTelemetry` implements the `Telemetry` type from `ai`.

Register it after `TraceRoot.initialize()`, so the spans use the provider traceroot set up:

```typescript
import { registerTelemetry } from 'ai';
import { OpenTelemetry } from '@ai-sdk/otel';

TraceRoot.initialize({
  instrumentModules: {
    // the modules this project uses
  },
});
registerTelemetry(new OpenTelemetry({ usage: true }));
```

Once that integration is registered, a call is traced unless it passes `telemetry: { isEnabled: false }`. A call that passes its own `telemetry.integrations`, including an empty list, uses that list instead of the registered one, so it can drop `@ai-sdk/otel` without setting `isEnabled: false`. `telemetry` is the v7 name. `experimental_telemetry` is the v6 name. AI SDK 6 and earlier emit the spans themselves from `experimental_telemetry: { isEnabled: true }` and do not need `@ai-sdk/otel`.

The TS runtime supports fewer frameworks than Python (many agent frameworks are Python-only). The installed package is the current list — read the `instrumentModules` keys from `node_modules/@traceroot-ai/traceroot`'s type declarations rather than fetching a docs page, which costs a network round trip to learn what the dependency already states. Those keys are the auto-instrumentation coverage; the Vercel AI SDK and Mastra paths above are separate and are not keys. Coverage changes over time, so look rather than assume. Before the dependency is installed there is nothing to read, so consult the published list at https://traceroot.ai/docs/integrations/overview for the analyze step only; once `node_modules` exists, those type declarations are authoritative.

### LangChain note

For LangChain, add `import * as lcCallbackManager from '@langchain/core/callbacks/manager'` and use `instrumentModules: { langchain: lcCallbackManager }` in the same initialization. Avoid enabling the provider module for calls already traced by the framework. In mixed services, observe uncovered direct calls separately and verify one LLM span per call.

## Add manual spans with `observe()`

Use `observe()` to wrap functions that represent meaningful steps: agent entrypoints, tool calls, orchestration logic.

```typescript
import { observe, updateCurrentSpan } from '@traceroot-ai/traceroot';

// Agent entrypoint
const result = await observe({ name: 'agent.run', type: 'agent' }, async () => {
  return await runPipeline(query);
});

// Tool call
const docs = await observe({ name: 'search_tool', type: 'tool' }, async () => {
  return await doSearch(query);
});

// Generic span with input recorded
const answer = await observe(
  { name: 'process_step', type: 'span' },
  async () => {
    updateCurrentSpan({ input: { query } });
    return await processQuery(query);
  },
);
```

A function that returns a stream ends the span at that return, and the streamed work is not a child of it. Pass an async generator and exhaust it. `observe` returns that generator. The body starts when the caller begins iterating, and the span ends when iteration finishes:

```typescript
const answer = observe({ name: 'stream', type: 'llm' }, async function* (query: string) {
  for await (const chunk of client.stream(query)) {
    yield chunk;
  }
}, query);
for await (const chunk of answer) {
  // Forward each chunk to the response.
}
```

### `observe()` options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `name` | `string` | `fn.name` or `'anonymous'` | Span name shown in the UI |
| `type` | `string` | `'span'` | `'span'`, `'tool'`, `'agent'`, or `'llm'` |
| `metadata` | `object` | — | Static metadata to attach |
| `tags` | `string[]` | — | Tags for filtering |
| `captureInput`, `captureOutput` | `boolean` | `true` | Keep both enabled for ordinary arguments and return values. |

For a diagnostic first trace, keep `captureInput: true` and `captureOutput: true`. In AI SDK telemetry keep `recordInputs: true` and `recordOutputs: true` so the request, prompt, model response, tool inputs and outputs remain visible. Exclude credentials and secrets (API keys, tokens, passwords and authorization headers) and fields the application explicitly marks as restricted PII. Filter these fields from explicit `updateCurrentSpan` calls and use `TraceRoot.initialize({ redact })` for provider spans. If selective redaction is impossible, disable only the affected input or output on that operation.

## Set user and session context

Use `usingAttributes()` — all spans created inside the callback inherit the values, including those from auto-instrumented LLM calls.

```typescript
import { usingAttributes } from '@traceroot-ai/traceroot';

const result = await usingAttributes(
  { userId: 'user-123', sessionId: 'sess-456', tags: ['production'] },
  async () => {
    return await runAgent(userMessage);
  },
);
```

`usingAttributes` calls can be nested; the innermost value for each field wins.

## Update spans and traces programmatically

For custom providers or when you need to set attributes after the fact:

```typescript
import { updateCurrentSpan, updateCurrentTrace } from '@traceroot-ai/traceroot';

// Inside an observe() callback:
updateCurrentSpan({
  input: { query: 'hello' },
  output: { response: 'world' },
  model: 'gpt-6-luna',
  modelParameters: { temperature: 0.7, maxTokens: 1024 },
  usage: { input: 100, output: 50 },
});

updateCurrentTrace({
  userId: 'user-123',
  sessionId: 'sess-456',
  tags: ['production'],
});
```

## Child processes

Use W3C Trace Context for trusted workers. Install compatible `@opentelemetry/api` and `@opentelemetry/core` dependencies. In the active spawning span, inject a fresh carrier. Pass it separately from captured data, for example as `TRACE_CONTEXT: JSON.stringify(carrier)` in the child environment for that launch only.

```typescript
import { context, defaultTextMapSetter } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const carrier: Record<string, string> = {};
new W3CTraceContextPropagator().inject(context.active(), carrier, defaultTextMapSetter);
```

In the child, initialize TraceRoot once. Decode the carrier into a string map, falling back to an empty map for missing or invalid input. Await the observed work before flushing. Keep stdout available for application data.

```typescript
import { context, defaultTextMapGetter, ROOT_CONTEXT } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { TraceRoot } from '@traceroot-ai/traceroot';

async function runChild<T>(carrier: Record<string, string>, observedWork: () => Promise<T>) {
  const parent = new W3CTraceContextPropagator().extract(ROOT_CONTEXT, carrier, defaultTextMapGetter);
  try {
    return await context.with(parent, observedWork);
  } finally {
    await TraceRoot.flush().catch(() => console.warn('TraceRoot flush failed.'));
  }
}
```

Verify the exported child's parent ID equals the spawning span ID after the child exits.

## Flush before exit

Put the flush in a `finally` block around a script's work or a serverless handler's invocation so it also runs when the application throws. Catch a rejected flush inside that block to preserve the application's result or original error. In a long-running server, await the guarded flush in the existing graceful shutdown hook after in-flight work drains.

```typescript
try {
  await runMyScript();
} finally {
  await TraceRoot.flush().catch(() => console.warn('TraceRoot flush failed. Check the exporter logs and the configured tracing endpoint.'));
}
```

> Use `flush()`, not `shutdown()`. `flush()` exports what is buffered and leaves tracing running; `shutdown()` tears the provider down and disables the global OpenTelemetry API, so in a reused serverless container later invocations lose spans — and spans started with `startSpan()` never recover.

## What to instrument

**Prioritize:**
- Request/response boundaries (API handlers, queue consumers, cron jobs)
- Agent entrypoints and their major steps
- Tool calls and external calls not already auto-instrumented

**Avoid:**
- Low-level utilities called in tight loops
- Small pure functions that add noise
- Per-item spans in large fanout loops (use one span around the loop)
