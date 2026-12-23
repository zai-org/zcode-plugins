#!/usr/bin/env node
/**
 * lm-detector MCP server
 *
 * Dependency-free MCP (stdio, newline-delimited JSON-RPC) wrapper around the
 * upstream Dubias CLI (formerly lm-detector), published as `lmfpd`:
 * https://github.com/Ikaleio/dubias (MIT).
 *
 * The CLI is executed with `--json`; the model name, base URL and API key are
 * passed through environment variables so credentials never appear in a
 * command line or in a tool result.
 *
 * Environment overrides:
 *   FPD_BIN       Path to a local fpd executable or bin/fpd.js (skips npx).
 *   FPD_NPX_JS    Path to npm's npx-cli.js.
 *   FPD_PACKAGE   npm spec to execute (default: lmfpd@latest).
 *   FPD_API_KEY   API key fallback for detect_model.
 *   API_KEY       API key fallback for detect_model (upstream convention).
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const SERVER_NAME = 'lm-detector'
const SERVER_VERSION = '0.3.0'
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18']
const MAX_CAPTURE = 32 * 1024 * 1024
const PACKAGE_SPEC = normalizePackageSpec(process.env.FPD_PACKAGE || 'lmfpd@latest')

function normalizePackageSpec(value) {
  const spec = String(value || '').trim()
  return /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._-]+)?$/.test(spec)
    ? spec
    : 'lmfpd@latest'
}

const DETECT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    baseUrl: {
      type: 'string',
      description:
        'API base URL or complete endpoint, e.g. https://api.example.com/v1. ' +
        'An origin such as https://api.example.com gets /v1; an existing path is preserved.'
    },
    model: {
      oneOf: [
        { type: 'string' },
        { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } }
      ],
      description:
        'Model name to request, exactly as the API expects it, e.g. gpt-6.2-sol. ' +
        'Pass an array (or comma-separated string) to scan several models sequentially in one call.'
    },
    apiKey: {
      type: 'string',
      description:
        'API key for the endpoint. Prefer setting FPD_API_KEY or API_KEY in the environment; ' +
        'when omitted here the server reads those variables. The key is never echoed back.'
    },
    api: {
      type: 'string',
      enum: ['responses', 'chatcompletion', 'message', 'gemini'],
      default: 'responses',
      description:
        'Wire protocol: responses (OpenAI Responses), chatcompletion (OpenAI Chat Completions), ' +
        'message (Anthropic Messages), or gemini (Google Gemini generateContent API).'
    },
    count: {
      type: 'integer',
      minimum: 1,
      maximum: 3,
      default: 3,
      description:
        'Samples requested per round (1-3). Three valid samples give a calibrated confidence; ' +
        'one or two give a partial ranking without confidence.'
    },
    repeat: {
      type: 'integer',
      minimum: 1,
      maximum: 10,
      default: 1,
      description: 'Sequential detection rounds. More rounds cost more requests but expose unstable endpoints.'
    },
    retries: {
      type: 'integer',
      minimum: 0,
      maximum: 10,
      default: 1,
      description:
        'Extra attempts per invalid sample (HTTP errors, timeouts, refusals, incomplete or too-few numbers). ' +
        'Upstream default is 1; use 0 to disable. Retries cost additional requests.'
    },
    stream: {
      type: 'boolean',
      default: true,
      description: 'Use SSE streaming (upstream default). Set false to request a plain JSON response instead.'
    },
    strict: {
      type: 'boolean',
      default: false,
      description:
        'Disable automatic truncation and require --count 3 with three complete, valid replies. ' +
        'Rejected rounds produce no ranking.'
    },
    tokenizer: {
      type: 'boolean',
      default: false,
      description:
        'Also probe the upstream tokenizer (~12 extra short requests). Reference only: it never changes ' +
        'the model ranking or confidence, and many models share one tokenizer.'
    },
    maxProbes: {
      type: 'integer',
      minimum: 4,
      maximum: 60,
      default: 20,
      description: 'Tokenizer probe text limit (4-60). Only used when tokenizer is true.'
    },
    timeoutSeconds: {
      type: 'number',
      minimum: 5,
      maximum: 600,
      default: 120,
      description: 'Deadline per attempt in seconds (fractional values allowed).'
    },
    image: {
      type: 'boolean',
      default: false,
      description:
        'Image mode: send each prompt as a PNG with a generic instruction so relays cannot route by prompt ' +
        'keywords. The model must accept image input, and the reference bank was sampled with text prompts, ' +
        'so results may deviate. Experimental; off by default.'
    },
    effort: {
      type: 'string',
      description:
        'Optional provider reasoning effort forwarded to the API (none/minimal/low/medium/high/xhigh/max ' +
        'or a provider-specific value). Omitted by default.'
    },
    serviceTier: {
      type: 'string',
      enum: ['flex', 'default', 'fast', 'ultrafast'],
      description: 'Optional service tier. "default" sends nothing.'
    },
    parallel: {
      type: 'integer',
      minimum: 1,
      maximum: 3,
      description: 'Concurrent samples within a round (1-3, capped at count). Defaults to count.'
    }
  },
  required: ['baseUrl', 'model'],
  additionalProperties: false
}

const ANALYZE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    outputs: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: { type: 'string' },
      description:
        'One to three raw model replies. Each reply should contain the integers requested by the challenge ' +
        '(about 300 numbers in 1-355); a reply needs at least 80 valid numbers to be accepted.'
    },
    expectedCount: {
      type: 'integer',
      minimum: 80,
      maximum: 1000,
      default: 300,
      description: 'Number of integers each reply was asked to produce (upstream challenges ask 292-332).'
    },
    expectedCounts: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: { type: 'integer', minimum: 80, maximum: 1000 },
      description:
        'Optional per-reply requested counts when the replies answered different challenges; ' +
        'must match the length of outputs and overrides expectedCount.'
    },
    strict: {
      type: 'boolean',
      default: false,
      description:
        'Reject replies with recorded or suspected truncation. Offline plain-text input cannot prove a reply ' +
        'was complete, so strict mode is conservative.'
    }
  },
  required: ['outputs'],
  additionalProperties: false
}

const ZCODE_DETECT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    provider: {
      type: 'string',
      description:
        'ZCode 提供商名称或 ID（来自 list_zcode_models），例如 "my-provider" 或 "example-provider"。' +
        '大小写不敏感，支持唯一前缀。'
    },
    model: {
      oneOf: [
        { type: 'string' },
        { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } }
      ],
      description: '该提供商下已配置的模型 ID，例如 "my-model"。可传数组按顺序扫描多个模型。'
    },
    ...Object.fromEntries(
      ['api', 'count', 'repeat', 'retries', 'stream', 'strict', 'tokenizer', 'maxProbes', 'timeoutSeconds', 'image', 'effort', 'serviceTier', 'parallel']
        .map(key => [key, DETECT_INPUT_SCHEMA.properties[key]])
    )
  },
  required: ['provider', 'model'],
  additionalProperties: false
}

const TOOLS = [
  {
    name: 'detect_model',
    title: 'Detect the real LLM behind an API',
    description:
      '检测某个 OpenAI / Anthropic / Gemini API 背后实际运行的大模型（Dubias，原 lm-detector）。' +
      'Sends the number-fingerprint challenge (write ~300 integers from 1-355 three times) to a live endpoint ' +
      'and ranks the closest models in the reference bank. Use when a relay, proxy or third-party API may serve ' +
      'a model different from the advertised one. Needs network access and an API key; samples plus retries cost requests.',
    inputSchema: DETECT_INPUT_SCHEMA,
    annotations: {
      title: 'Detect the real LLM behind an API',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: 'list_zcode_models',
    title: 'List models configured in ZCode',
    description:
      '列出 ZCode 本机已配置的提供商和模型（读取 ~/.zcode/v2/provider_config.json，必要时回退到 config.json）。' +
      'Returns provider name/ID, protocol, base URL and model IDs. API keys are never included. Use it to find ' +
      'the provider/model arguments for detect_zcode_model.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional case-insensitive filter on provider name/ID or model ID.'
        }
      },
      additionalProperties: false
    },
    annotations: {
      title: 'List models configured in ZCode',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: 'detect_zcode_model',
    title: 'Detect a model using ZCode provider settings',
    description:
      '直接检测 ZCode 里已配置的提供商/模型真身（Dubias，原 lm-detector）：从本机 ZCode 配置读取 base URL、协议和已保存的 API key，' +
      '无需在对话里提供密钥。Supports single or multiple models and OpenAI/Anthropic/Gemini protocols. The key is ' +
      'used locally and never returned. Samples plus retries cost real requests.',
    inputSchema: ZCODE_DETECT_INPUT_SCHEMA,
    annotations: {
      title: 'Detect a model using ZCode provider settings',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: 'analyze_outputs',
    title: 'Score saved model replies offline',
    description:
      '离线分析已经采集到的模型回答：对 1-3 段包含 1-355 整数的文本运行 lm-detector 打分，返回最接近的模型排序。' +
      'No network, no API key, no requests are sent. Three accepted replies give calibrated confidence; ' +
      'one or two give a ranking without confidence.',
    inputSchema: ANALYZE_INPUT_SCHEMA,
    annotations: {
      title: 'Score saved model replies offline',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: 'check_environment',
    title: 'Check the lm-detector runtime',
    description:
      '检查本机运行环境：Node 版本、npx 解析方式、能否下载并启动 Dubias（lmfpd）CLI。Use before the first detection or ' +
      'when a detection tool fails to start (missing Node, blocked registry, bad FPD_BIN).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      title: 'Check the lm-detector runtime',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    }
  }
]

/* ------------------------------------------------------------------ */
/* stdio transport                                                     */
/* ------------------------------------------------------------------ */

let inputBuffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  inputBuffer += chunk
  let newline
  while ((newline = inputBuffer.indexOf('\n')) >= 0) {
    const line = inputBuffer.slice(0, newline).trim()
    inputBuffer = inputBuffer.slice(newline + 1)
    if (line) handleLine(line)
  }
})
process.stdin.on('end', () => process.exit(0))

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

async function handleLine(line) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (Array.isArray(message)) {
    for (const item of message) await handleMessage(item)
    return
  }
  await handleMessage(message)
}

async function handleMessage(message) {
  if (!message || typeof message !== 'object') return
  if (message.id === undefined || message.id === null) return // notification
  const { id, method, params } = message
  if (typeof method !== 'string') return

  try {
    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOLS[SUPPORTED_PROTOCOLS.length - 1]
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            instructions:
              'lm-detector identifies the LLM behind an API with the upstream fpd number-fingerprint test. ' +
              'Call check_environment first if the runtime is unknown. Use list_zcode_models + detect_zcode_model ' +
              'to test providers already configured in ZCode (stored keys stay local and are never returned), ' +
              'detect_model for arbitrary endpoints, or analyze_outputs for saved replies. Results are closed-set ' +
              'rankings, not proof of identity.'
          }
        })
        return
      }
      case 'ping':
        send({ jsonrpc: '2.0', id, result: {} })
        return
      case 'tools/list':
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
        return
      case 'tools/call': {
        const result = await callTool(params?.name, params?.arguments || {})
        send({ jsonrpc: '2.0', id, result })
        return
      }
      case 'resources/list':
        send({ jsonrpc: '2.0', id, result: { resources: [] } })
        return
      case 'prompts/list':
        send({ jsonrpc: '2.0', id, result: { prompts: [] } })
        return
      default:
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
    }
  } catch (error) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) }
    })
  }
}

/* ------------------------------------------------------------------ */
/* tool dispatch                                                       */
/* ------------------------------------------------------------------ */

async function callTool(name, args) {
  try {
    switch (name) {
      case 'detect_model':
        return await toolDetect(args)
      case 'list_zcode_models':
        return await toolListZcode(args)
      case 'detect_zcode_model':
        return await toolDetectZcode(args)
      case 'analyze_outputs':
        return await toolAnalyze(args)
      case 'check_environment':
        return await toolCheckEnvironment()
      default:
        return toolText(`Unknown tool: ${name}`, true)
    }
  } catch (error) {
    return toolText(`lm-detector error: ${errorMessage(error)}`, true)
  }
}

function toolText(text, isError = false) {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

async function toolDetect(args) {
  const apiKey = optionalString(args.apiKey) || process.env.FPD_API_KEY || process.env.API_KEY || ''
  if (!apiKey) {
    throw new Error(
      'No API key. Pass apiKey, set FPD_API_KEY / API_KEY in the environment, or use detect_zcode_model with a provider configured in ZCode.'
    )
  }
  const options = readDetectionOptions(args)
  return runDetection(
    {
      baseUrl: normalizeBaseUrl(args.baseUrl),
      models: normalizeModels(args.model),
      apiKey,
      api: options.api,
      source: 'direct'
    },
    options
  )
}

async function toolDetectZcode(args) {
  const registry = readZcodeRegistry()
  const provider = resolveProvider(registry.providers, requireString(args.provider, 'provider'))
  if (!provider.baseUrl) {
    throw new Error(`ZCode 提供商 "${provider.name}" (${provider.id}) 没有配置 base URL。`)
  }
  if (!provider.apiKey) {
    throw new Error(
      `ZCode 提供商 "${provider.name}" (${provider.id}) 没有保存 API key（可能使用 OAuth 登录），无法直接检测。` +
        '改用 detect_model 手动提供 baseUrl 和 apiKey。'
    )
  }
  const requested = normalizeModels(args.model)
  const resolved = requested.map(model => resolveProviderModel(provider, model))
  const models = dedupeStrings(resolved.map(item => item.model))
  const notes = dedupeStrings(resolved.map(item => item.note))
  const options = readDetectionOptions(args, provider.api)
  return runDetection(
    {
      baseUrl: normalizeBaseUrl(provider.baseUrl),
      models,
      apiKey: provider.apiKey,
      api: options.api,
      source: 'zcode',
      provider
    },
    options,
    notes.join('\n')
  )
}

function normalizeModels(value) {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : null
  if (!raw) throw new Error('model must be a string or an array of strings.')
  const models = []
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new Error('model must contain only strings.')
    for (const part of entry.split(',')) {
      const trimmed = part.trim()
      if (trimmed) models.push(trimmed)
    }
  }
  if (!models.length) throw new Error('model is required.')
  if (models.length > 8) throw new Error('At most 8 models can be scanned in one call.')
  return dedupeStrings(models)
}

function readDetectionOptions(args, defaultApi = 'responses') {
  const count = integerOption(args.count, 'count', 1, 3, 3)
  const parallel = args.parallel === undefined ? undefined : integerOption(args.parallel, 'parallel', 1, 3, 3)
  const repeat = integerOption(args.repeat, 'repeat', 1, 10, 1)
  const retries = integerOption(args.retries, 'retries', 0, 10, 1)
  const strict = args.strict === true
  const tokenizer = args.tokenizer === true
  const maxProbes = tokenizer ? integerOption(args.maxProbes, 'maxProbes', 4, 60, 20) : undefined
  const timeoutSeconds = numberOption(args.timeoutSeconds, 'timeoutSeconds', 5, 600, 120)
  const effort = optionalPattern(args.effort, 'effort', /^[A-Za-z0-9._:-]{1,32}$/)
  const serviceTier = normalizeServiceTier(args.serviceTier)
  const stream = streamEnabled(args.stream)
  const image = args.image === true
  const api = normalizeApi(args.api === undefined || args.api === null || args.api === '' ? defaultApi : args.api)

  if (strict && count !== 3) throw new Error('strict=true requires count=3 (the upstream CLI rejects other counts).')
  return {
    api,
    count,
    parallel,
    repeat,
    retries,
    strict,
    tokenizer,
    maxProbes,
    timeoutSeconds,
    image,
    effort,
    serviceTier,
    stream
  }
}

async function runDetection(connection, options, note) {
  const models = connection.models
  const cliArgs = ['--json', '-a', options.api, '--count', String(options.count), '-n', String(options.repeat)]
  cliArgs.push('-r', String(options.retries))
  if (options.parallel !== undefined) cliArgs.push('-p', String(options.parallel))
  if (!options.stream) cliArgs.push('-ns')
  if (options.strict) cliArgs.push('-s')
  if (options.image) cliArgs.push('--image')
  if (options.tokenizer) cliArgs.push('--tokenizer', '--max-probes', String(options.maxProbes))
  cliArgs.push('--timeout', String(options.timeoutSeconds))
  if (options.effort) cliArgs.push('-e', options.effort)
  if (options.serviceTier) cliArgs.push('-t', options.serviceTier)
  if (models.length > 1) {
    for (const model of models) {
      if (!/^[A-Za-z0-9._:/@+\-[\]()]+$/.test(model)) {
        throw new Error(
          `Model "${model}" contains characters that are unsafe for multi-model scanning. ` +
            'Run it in a separate call or rename it.'
        )
      }
    }
    cliArgs.push('-m', models.join(','))
  }

  const env = {
    BASE_URL: connection.baseUrl,
    API_KEY: connection.apiKey,
    FPD_NO_UPDATE_CHECK: '1',
    NO_UPDATE_NOTIFIER: '1'
  }
  if (models.length === 1) env.MODEL = models[0]
  const attempts = options.repeat * (options.retries + 1)
  const budgetMs = Math.min(
    60 * 60 * 1000,
    Math.max(4 * 60 * 1000, attempts * models.length * (options.timeoutSeconds * 1000 + 45 * 1000) + 120 * 1000)
  )

  const run = await runFpd(cliArgs, { env, timeoutMs: budgetMs })
  const report = extractJson(run.stdout)
  const meta = []
  if (connection.source === 'zcode') {
    meta.push(`来源: ZCode 配置 · ${connection.provider.name} (${connection.provider.id}) · ${options.api}`)
  }
  if (note) meta.push(note)

  if (!report) {
    const detail = [
      run.timedOut ? 'The fpd process exceeded its time budget and was stopped.' : '',
      run.stderr
    ]
      .filter(Boolean)
      .join('\n')
    return toolText(
      redact(
        [
          `未得到检测结果：无法解析 fpd 的 JSON 输出（退出码 ${run.code}）。`,
          `启动方式: ${run.label}`,
          tail(detail, 2500) || '(no stderr)',
          ...meta
        ].join('\n'),
        connection.apiKey
      ),
      true
    )
  }

  const summary = summarizeDetection(report, {
    apiKey: connection.apiKey,
    offline: false,
    exitCode: run.code,
    stderr: run.stderr
  })
  const text = [summary.text, ...meta].filter(Boolean).join('\n\n')
  return summary.ok ? toolText(text) : toolText(text, true)
}

async function toolListZcode(args) {
  const registry = readZcodeRegistry()
  const query = optionalString(args.query)?.toLowerCase()
  const providers = registry.providers.filter(provider => {
    if (!query) return true
    return (
      provider.name.toLowerCase().includes(query) ||
      provider.id.toLowerCase().includes(query) ||
      provider.models.some(model => model.toLowerCase().includes(query))
    )
  })
  const lines = [
    `ZCode 已配置模型（${providers.length} 个提供商${args.query ? `，筛选 "${args.query}"` : ''}）`,
    `来源: ${registry.sources.join(' , ')}`,
    ''
  ]
  if (!providers.length) {
    lines.push('没有匹配的提供商或模型。')
    return toolText(lines.join('\n'))
  }
  providers.forEach((provider, index) => {
    const flags = [
      provider.api,
      provider.apiKey ? 'key 已保存' : '无 API key',
      provider.disabled ? '已禁用' : '',
      provider.source === 'config.json' ? '来源 config.json（可能较旧）' : ''
    ].filter(Boolean)
    lines.push(`${index + 1}. ${provider.name} (${provider.id}) · ${flags.join(' · ')}`)
    lines.push(`   base: ${provider.baseUrl || '(未配置)'}`)
    lines.push(`   模型 (${provider.models.length}): ${provider.models.length ? provider.models.join(', ') : '(未列出)'}`)
  })
  lines.push('')
  lines.push('提示: 用 detect_zcode_model 传入 provider + model，即可用 ZCode 保存的 key 在本机检测；key 不会显示或返回。')
  return toolText(lines.join('\n'))
}

async function toolAnalyze(args) {
  const rawOutputs = args.outputs
  if (!Array.isArray(rawOutputs) || rawOutputs.length < 1 || rawOutputs.length > 3) {
    throw new Error('outputs must be an array with 1 to 3 strings.')
  }
  const outputs = rawOutputs.map((value, index) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`outputs[${index}] must be a non-empty string.`)
    return value
  })
  const expectedCount = integerOption(args.expectedCount, 'expectedCount', 80, 1000, 300)
  const expectedCounts = Array.isArray(args.expectedCounts)
    ? args.expectedCounts.map((value, index) => integerOption(value, `expectedCounts[${index}]`, 80, 1000, 300))
    : undefined
  if (expectedCounts && expectedCounts.length !== outputs.length) {
    throw new Error('expectedCounts must match the length of outputs.')
  }
  const strict = args.strict === true

  const directory = await mkdtemp(join(tmpdir(), 'lm-detector-'))
  const inputFile = 'input.json'
  try {
    await writeFile(
      join(directory, inputFile),
      JSON.stringify(
        outputs.map((text, index) => ({
          text,
          expected_count: expectedCounts ? expectedCounts[index] : expectedCount
        }))
      ),
      'utf8'
    )
    const cliArgs = ['--json', '--input', inputFile]
    if (strict) cliArgs.push('-s')
    const run = await runFpd(cliArgs, {
      env: { FPD_NO_UPDATE_CHECK: '1', NO_UPDATE_NOTIFIER: '1' },
      timeoutMs: 5 * 60 * 1000,
      cwd: directory
    })
    const report = extractJson(run.stdout)
    if (!report) {
      return toolText(
        `离线分析失败：无法解析 fpd 的 JSON 输出（退出码 ${run.code}）。\n` +
          `启动方式: ${run.label}\n${tail(run.stderr, 2500) || '(no stderr)'}`,
        true
      )
    }
    const summary = summarizeDetection(report, {
      offline: true,
      exitCode: run.code,
      stderr: run.stderr
    })
    return summary.ok ? toolText(summary.text) : toolText(summary.text, true)
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

async function toolCheckEnvironment() {
  const launcher = resolveLauncher(['--help'])
  const lines = [
    'Dubias（lmfpd）运行环境',
    `- Node: ${process.version} (${process.platform}/${process.arch})`,
    `- 启动方式: ${launcher.label}`,
    `- npm 包: ${PACKAGE_SPEC}`,
    `- FPD_BIN: ${process.env.FPD_BIN ? process.env.FPD_BIN : '(未设置，使用 npx)'}`,
    `- API key 环境变量: ${process.env.FPD_API_KEY || process.env.API_KEY ? '已设置' : '未设置'}`
  ]
  const run = await runFpd(['--help'], {
    env: { FPD_NO_UPDATE_CHECK: '1', NO_UPDATE_NOTIFIER: '1' },
    timeoutMs: 3 * 60 * 1000
  })
  const helpText = (run.stdout || '').replace(/\u001b\[[0-9;]*m/g, '')
  const banner = helpText.match(/(?:Dubias|FPD)\s*\/\s*MODEL\s+FI(?:NGERPRINT|NGERPOINT)\s+DETECTOR/i)?.[0]
  const hasBanner = Boolean(banner) || /MODEL\s+FINGERPRINT\s+DETECTOR/i.test(helpText)
  if (run.code === 0 && hasBanner) {
    const usage = helpText
      .split('\n')
      .map(line => line.trim())
      .filter(line => /^(npx lmfpd|fpd tokenizer|fpd sample|fpd enroll|fpd retrain)/.test(line))
      .slice(0, 5)
    const features = []
    if (/--codex-cli/.test(helpText)) features.push('codex-cli')
    if (/\bgemini\b/i.test(helpText)) features.push('gemini')
    if (/--image/.test(helpText)) features.push('image')
    if (/--retries/.test(helpText)) features.push('retries')
    if (/--tokenizer/.test(helpText)) features.push('tokenizer')
    lines.push(`- CLI: 可运行（${banner || '--help 成功'}）`)
    if (features.length) lines.push(`- 支持: ${features.join(', ')}`)
    if (usage.length) lines.push(...usage.map(line => `  ${line}`))
    return toolText(lines.join('\n'))
  }
  lines.push(`- CLI: 不可运行（退出码 ${run.code}${run.timedOut ? '，已超时' : ''}）`)
  const detail = tail(run.stderr || run.stdout, 2500)
  if (detail) lines.push(detail)
  return toolText(lines.join('\n'), true)
}

/* ------------------------------------------------------------------ */
/* ZCode configuration                                                 */
/* ------------------------------------------------------------------ */

function locateZcodeDirectory() {
  const candidates = [
    optionalString(process.env.LM_DETECTOR_ZCODE_DIR),
    optionalString(process.env.ZCODE_CONFIG_DIR),
    process.env.ZCODE_HOME ? join(process.env.ZCODE_HOME, 'v2') : undefined,
    join(homedir(), '.zcode', 'v2'),
    join(homedir(), '.zcode')
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'provider_config.json')) || existsSync(join(candidate, 'config.json'))) {
      return candidate
    }
  }
  return null
}

function readZcodeRegistry() {
  const directory = locateZcodeDirectory()
  if (!directory) {
    throw new Error(
      '未找到 ZCode 配置目录（默认 ~/.zcode/v2）。可用环境变量 LM_DETECTOR_ZCODE_DIR 指定包含 provider_config.json / config.json 的目录。'
    )
  }

  const providers = new Map()
  const sources = []

  const providerConfigPath = join(directory, 'provider_config.json')
  const providerConfig = existsSync(providerConfigPath) ? safeReadJson(providerConfigPath) : null
  if (providerConfig) {
    const config = providerConfig.config ?? providerConfig
    const rules = config?.providerConfigRules?.providerRules
    if (Array.isArray(rules)) {
      const modelRules = config?.modelConfigRules?.providerModelRules
      const extraModels = new Map()
      if (Array.isArray(modelRules)) {
        for (const rule of modelRules) {
          if (typeof rule?.providerId !== 'string' || typeof rule?.modelId !== 'string') continue
          if (!extraModels.has(rule.providerId)) extraModels.set(rule.providerId, [])
          extraModels.get(rule.providerId).push(rule.modelId)
        }
      }
      for (const rule of rules) {
        const id = typeof rule?.providerId === 'string' ? rule.providerId : ''
        if (!id) continue
        const value = rule.config && typeof rule.config === 'object' ? rule.config : {}
        const accessType = typeof value.access?.type === 'string' ? value.access.type : ''
        providers.set(id, {
          id,
          name:
            typeof rule.providerName === 'string' && rule.providerName.trim() ? rule.providerName.trim() : id,
          baseUrl: typeof value.api?.baseUrl === 'string' ? value.api.baseUrl : '',
          apiKey:
            accessType === '' || accessType === 'api-key'
              ? typeof value.access?.apiKey === 'string'
                ? value.access.apiKey
                : ''
              : '',
          api: mapZcodeApi(value.api?.type, 'openai-compatible'),
          models: dedupeStrings([
            ...(Array.isArray(value.personalModelIds) ? value.personalModelIds : []),
            ...(Array.isArray(value.modelOrder) ? value.modelOrder : []),
            ...(extraModels.get(id) ?? [])
          ]),
          source: 'provider_config.json'
        })
      }
      sources.push(providerConfigPath)
    }
  }

  const configPath = join(directory, 'config.json')
  const config = existsSync(configPath) ? safeReadJson(configPath) : null
  if (config?.provider && typeof config.provider === 'object') {
    for (const [id, value] of Object.entries(config.provider)) {
      if (providers.has(id) || !value || typeof value !== 'object') continue
      providers.set(id, {
        id,
        name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : id,
        baseUrl: typeof value.options?.baseURL === 'string' ? value.options.baseURL : '',
        apiKey: typeof value.options?.apiKey === 'string' ? value.options.apiKey : '',
        api: mapZcodeApi(undefined, value.kind),
        models: normalizeModelEntries(value.models),
        disabled: value.enabled === false,
        source: 'config.json'
      })
    }
    sources.push(configPath)
  }

  const list = [...providers.values()]
  if (!list.length) throw new Error(`ZCode 配置中没有找到提供商（${directory}）。`)
  return { directory, sources, providers: list }
}

function mapZcodeApi(type, kind) {
  const text = String(type || '').toLowerCase()
  if (text.includes('gemini') || text.includes('google')) return 'gemini'
  if (text.includes('anthropic') || text.includes('message')) return 'message'
  if (text.includes('respons')) return 'responses'
  if (text.includes('chat')) return 'chatcompletion'
  const name = String(kind || '').toLowerCase()
  if (name.includes('gemini') || name.includes('google')) return 'gemini'
  return name === 'anthropic' ? 'message' : 'chatcompletion'
}

function normalizeModelEntries(value) {
  if (!Array.isArray(value)) return []
  return dedupeStrings(
    value
      .map(entry =>
        typeof entry === 'string'
          ? entry
          : entry?.id ?? entry?.modelId ?? entry?.value ?? entry?.name ?? undefined
      )
      .filter(entry => typeof entry === 'string' && entry.trim())
  )
}

function resolveProvider(providers, query) {
  const normalized = String(query).trim().toLowerCase()
  const exact = providers.filter(
    provider => provider.id.toLowerCase() === normalized || provider.name.toLowerCase() === normalized
  )
  if (exact.length === 1) return exact[0]

  let matches = exact
  if (!matches.length) {
    matches = providers.filter(
      provider =>
        provider.id.toLowerCase().startsWith(normalized) || provider.name.toLowerCase().startsWith(normalized)
    )
  }
  if (!matches.length) {
    matches = providers.filter(
      provider => provider.id.toLowerCase().includes(normalized) || provider.name.toLowerCase().includes(normalized)
    )
  }
  if (!matches.length) {
    throw new Error(
      `未找到 ZCode 提供商 "${query}"。可用: ${providers
        .map(provider => `${provider.name}(${provider.id})`)
        .join(', ')}`
    )
  }
  if (matches.length > 1) {
    throw new Error(
      `提供商 "${query}" 匹配到多个结果: ${matches
        .map(provider => `${provider.name}(${provider.id})`)
        .join(', ')}。请使用完整名称或 ID。`
    )
  }
  return matches[0]
}

function resolveProviderModel(provider, requested) {
  if (!provider.models.length) {
    return { model: requested, note: `该提供商在 ZCode 配置中没有模型列表，按原样请求 "${requested}"。` }
  }
  if (provider.models.includes(requested)) return { model: requested }
  const insensitive = provider.models.find(model => model.toLowerCase() === requested.toLowerCase())
  if (insensitive) {
    return { model: insensitive, note: `模型名按 ZCode 配置修正为 "${insensitive}"。` }
  }
  return {
    model: requested,
    note:
      `注意: "${requested}" 不在 ZCode 配置的模型列表中（${provider.models.join(', ')}），` +
      '仍按原样请求，接口可能返回 404/400。'
  }
}

function safeReadJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function dedupeStrings(values) {
  const result = []
  const seen = new Set()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

/* ------------------------------------------------------------------ */
/* fpd process                                                         */
/* ------------------------------------------------------------------ */

function resolveLauncher(args) {
  const bin = optionalString(process.env.FPD_BIN)
  if (bin) {
    if (/\.(?:mjs|cjs|js)$/i.test(bin)) {
      return { command: process.execPath, args: [bin, ...args], shell: false, label: `node ${bin}` }
    }
    return {
      command: bin,
      args,
      shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin),
      label: bin
    }
  }

  const npxArgs = ['--yes', PACKAGE_SPEC, ...args]
  const candidates = [
    optionalString(process.env.FPD_NPX_JS),
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js')
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: process.execPath, args: [candidate, ...npxArgs], shell: false, label: `npx via ${candidate}` }
    }
  }
  return {
    command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
    args: npxArgs,
    shell: process.platform === 'win32',
    label: 'npx from PATH'
  }
}

function runFpd(args, { env = {}, timeoutMs = 5 * 60 * 1000, cwd } = {}) {
  const launcher = resolveLauncher(args)
  return new Promise(resolve => {
    let child
    try {
      child = spawn(launcher.command, launcher.args, {
        cwd,
        env: { ...process.env, ...env },
        shell: launcher.shell,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: errorMessage(error), timedOut: false, label: launcher.label })
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      if (stdout.length < MAX_CAPTURE) stdout += chunk
    })
    child.stderr.on('data', chunk => {
      if (stderr.length < MAX_CAPTURE) stderr += chunk
    })

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutMs)

    const finish = (code, extraError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code,
        stdout,
        stderr: extraError ? `${stderr}\n${extraError}` : stderr,
        timedOut,
        label: launcher.label
      })
    }

    child.on('error', error => finish(-1, errorMessage(error)))
    child.on('close', code => finish(code === null ? -1 : code))
  })
}

function killTree(child) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } catch {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }
    return
  }
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* result rendering                                                    */
/* ------------------------------------------------------------------ */

function summarizeDetection(report, { apiKey = '', offline = false, stderr = '' } = {}) {
  if (report?.schema === 'fpd-detection-batch-v1' && Array.isArray(report.results)) {
    return summarizeBatch(report, { apiKey, offline, stderr })
  }
  return summarizeSingle(report, { apiKey, offline, stderr })
}

function summarizeBatch(batch, { apiKey = '', offline = false, stderr = '' } = {}) {
  const results = batch.results
  const requested = Number.isInteger(batch.requested_models) ? batch.requested_models : results.length
  const completed = Number.isInteger(batch.completed_models) ? batch.completed_models : results.length
  const scored = Number.isInteger(batch.scored_models)
    ? batch.scored_models
    : results.filter(result => hasRanking(result)).length
  const draft = [`Dubias 批量检测结果${offline ? '（离线分析，未发送请求）' : ''}`]
  draft.push(`模型: ${requested} 个 · 完成 ${completed} 个 · 有排名 ${scored} 个`)
  if (batch.cancelled) draft.push('注意: 批量检测被取消，部分模型可能未运行或未完成。')

  let ok = false
  results.forEach((result, index) => {
    const model = result?.request?.model || `模型 ${index + 1}`
    const single = summarizeSingle(result, {
      apiKey,
      offline,
      heading: `${index + 1}. ${model}`,
      compact: true
    })
    if (single.ok) ok = true
    draft.push('')
    draft.push('---')
    draft.push(single.text)
  })

  if (results.length < requested) {
    draft.push('')
    draft.push(`未返回结果: ${requested - results.length} 个模型（批量被取消或未开始）。`)
  }
  if (!results.length && stderr.trim()) draft.push(`stderr: ${tail(stderr, 1200)}`)
  return { ok, text: redact(draft.join('\n'), apiKey) }
}

function hasRanking(report) {
  const rounds = Array.isArray(report?.rounds) ? report.rounds : []
  if (rounds.some(round => Array.isArray(round?.analysis?.results) && round.analysis.results.length)) return true
  return Array.isArray(report?.analysis?.results) && report.analysis.results.length > 0
}

function summarizeSingle(report, { apiKey = '', offline = false, stderr = '', heading = '', compact = false } = {}) {
  const rounds = Array.isArray(report?.rounds) ? report.rounds : []
  const analyses = rounds.length
    ? rounds
        .map(round => round.analysis)
        .filter(analysis => analysis && Array.isArray(analysis.results) && analysis.results.length)
    : report?.analysis && Array.isArray(report.analysis.results) && report.analysis.results.length
      ? [report.analysis]
      : []
  const draft = []

  if (heading) {
    draft.push(heading)
    draft.push('')
  } else {
    draft.push(`Dubias 检测结果${offline ? '（离线分析，未发送请求）' : ''}`)
    draft.push('')
  }
  const header = []
  if (!heading && typeof report?.request?.model === 'string' && report.request.model) {
    header.push(`模型: ${report.request.model}`)
  }
  if (report?.request?.image === true) {
    header.push('模式: 图片提示（实验性；参考库基于文本提示，结果可能偏移）')
  }
  if (header.length) {
    draft.push(...header)
    draft.push('')
  }

  if (!analyses.length) {
    draft.push(`未得到有效排名${offline ? '（离线分析）' : ''}。`)
    const roundErrors = rounds.map(round => round.error).filter(Boolean)
    if (roundErrors.length) draft.push(`CLI 错误: ${roundErrors[0]}`)
    const sampleErrors = collectSampleErrors(rounds)
    if (sampleErrors.length) draft.push(`样本错误: ${sampleErrors.slice(0, 4).join(' | ')}`)
    const evidence = report?.analysis?.evidence
    if (evidence?.reason) draft.push(`证据: ${evidence.reason}`)
    if (stderr && stderr.trim()) draft.push(`stderr: ${tail(stderr, 1500)}`)
    draft.push(
      '提示: 常见原因是 API key/权限、base URL 或协议不匹配、超时、模型拒答或返回数字不足 80 个。' +
        '可先用 check_environment 排查运行环境。'
    )
    return { ok: false, text: redact(draft.join('\n'), apiKey) }
  }

  const winnerCounts = new Map()
  for (const analysis of analyses) winnerCounts.set(analysis.prediction, (winnerCounts.get(analysis.prediction) || 0) + 1)
  let winner = analyses[analyses.length - 1].prediction
  let winnerVotes = 0
  for (const [model, votes] of winnerCounts) {
    if (votes > winnerVotes) {
      winner = model
      winnerVotes = votes
    }
  }

  const best =
    analyses
      .filter(analysis => analysis.prediction === winner)
      .sort((a, b) => (b.probability ?? -1) - (a.probability ?? -1))[0] || analyses[0]

  draft.push(`首选: ${best.prediction_name || best.prediction} (${best.prediction})`)
  const requestedSamples = Number.isInteger(report?.request?.count) ? report.request.count : 3
  draft.push(`置信度: ${formatProbability(best.probability)} · 有效样本 ${best.used_outputs ?? '?'}/${requestedSamples}`)
  const evidence = best.evidence
  const evidenceLine = [best.decision, evidence?.label].filter(Boolean).join(' · ')
  if (evidenceLine) draft.push(`判定: ${evidenceLine}`)
  draft.push(
    `参考库: ${report?.bank?.models ?? '?'} 个模型` +
      (report?.bank?.reference_sha256 ? ` · sha256 ${String(report.bank.reference_sha256).slice(0, 12)}` : '')
  )
  if (rounds.length > 1) {
    const roundPredictions = analyses.map(analysis => analysis.prediction_name || analysis.prediction).join('、')
    draft.push(`轮次: ${analyses.length} 轮有排名（各轮首选: ${roundPredictions}）`)
  }
  draft.push('')
  draft.push('候选:')
  const limit = compact ? 3 : 8
  best.results.slice(0, limit).forEach((candidate, index) => {
    const name = candidate.display_name || candidate.model
    const probability = formatProbability(candidate.probability)
    const metric =
      candidate.probability === null || candidate.probability === undefined
        ? typeof candidate.score === 'number'
          ? `排序分 ${candidate.score.toFixed(2)}`
          : '—'
        : probability
    draft.push(` ${String(index + 1).padStart(2)}. ${name} (${candidate.model}) ${metric}`)
  })

  const diagnostics = best.diagnostics
  if (Array.isArray(diagnostics) && diagnostics.length) {
    const accepted = diagnostics.filter(item => item.accepted).length
    const parsed = diagnostics.map(item => item.parsed_numbers).join('/')
    draft.push('')
    draft.push(`样本诊断: ${accepted}/${diagnostics.length} 接受 · 解析数字 ${parsed}`)
  }
  const retried = rounds
    .flatMap(round => (Array.isArray(round.samples) ? round.samples : []))
    .filter(sample => Array.isArray(sample.previousAttempts) && sample.previousAttempts.length)
  if (retried.length) {
    draft.push(`重试: ${retried.length} 个样本发生过重试（每个无效样本最多 ${report?.request?.retries ?? '?'} 次）`)
  }
  const tokenizer = tokenizerSummary(report?.tokenizer)
  if (tokenizer.length) {
    draft.push('')
    draft.push(...tokenizer)
  }

  if (best.probability === null || best.probability === undefined) {
    draft.push('')
    draft.push('仅有 1–2 个有效样本：这是无置信度的部分排名。用 count=3 重测可获得校准置信度。')
  }
  if (rounds.some(round => round.error)) {
    draft.push(`部分轮次失败: ${rounds.filter(round => round.error).map(round => round.error).slice(0, 2).join(' | ')}`)
  }
  draft.push('')
  draft.push('注意: 排名是参考库内的闭集排序，置信度相对参考库而言，不等于已证明上游模型身份。')

  return { ok: true, text: redact(draft.join('\n'), apiKey) }
}

function tokenizerSummary(tokenizer) {
  if (!tokenizer || typeof tokenizer !== 'object') return []
  const verdict = tokenizer.verdict
  if (!verdict || !verdict.top) return ['Tokenizer: 无结论（探测未完成或没有有效计数）']
  const kindLabels = { exact: '精确匹配', related: '相近 tokenizer', unknown: '未列出的 tokenizer' }
  const lines = [
    `Tokenizer: ${kindLabels[verdict.kind] || verdict.kind || '结果'} · ${verdict.top.id || 'unknown'} · ${formatProbability(verdict.confidence)}`
  ]
  const claim = verdict.claim
  if (claim) {
    const status =
      { consistent: '与请求模型名一致', inconsistent: '与请求模型名不一致', uncertain: '与请求模型名不确定' }[
        claim.status
      ] || claim.status
    const expected =
      Array.isArray(claim.expected) && claim.expected.length
        ? claim.expected.join(' 或 ')
        : claim.vendor || '未公开的 tokenizer'
    lines.push(`Tokenizer 核对: ${status}（期望 ${expected}，概率 ${formatProbability(claim.probability)}）`)
  }
  if (tokenizer.baseline_drift) lines.push('Tokenizer 警告: 两次基线计数不一致，结果可能受影响。')
  return lines
}

function collectSampleErrors(rounds) {
  const errors = []
  for (const round of rounds) {
    const samples = Array.isArray(round.samples) ? round.samples : []
    for (const sample of samples) {
      if (sample?.error) errors.push(String(sample.error))
      else if (sample?.state === 'failed') errors.push('Sample failed without a detailed error.')
    }
  }
  return [...new Set(errors)]
}

/* ------------------------------------------------------------------ */
/* parsing helpers                                                     */
/* ------------------------------------------------------------------ */

function extractJson(text) {
  const trimmed = String(text || '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    /* fall through */
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      /* fall through */
    }
  }
  return null
}

function normalizeBaseUrl(value) {
  const raw = requireString(value, 'baseUrl')
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`baseUrl is not a valid URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('baseUrl must use http:// or https://.')
  }
  return raw
}

function normalizeApi(value) {
  if (value === undefined || value === null || value === '') return 'responses'
  const text = String(value).trim().toLowerCase()
  if (['responses', 'response', 'resp'].includes(text)) return 'responses'
  if (['chatcompletion', 'chat-completions', 'chat_completion', 'chat', 'cc', 'completions'].includes(text)) {
    return 'chatcompletion'
  }
  if (['message', 'messages', 'anthropic', 'msg'].includes(text)) return 'message'
  if (['gemini', 'google', 'generatecontent', 'generate-content'].includes(text)) return 'gemini'
  throw new Error(`Unsupported api: ${value}. Use responses, chatcompletion, message, or gemini.`)
}

function normalizeServiceTier(value) {
  if (value === undefined || value === null || value === '') return undefined
  const text = String(value).trim().toLowerCase()
  if (['flex', 'default', 'fast', 'ultrafast'].includes(text)) return text
  throw new Error(`Unsupported serviceTier: ${value}. Use flex, default, fast, or ultrafast.`)
}

function streamEnabled(value) {
  return value !== false
}

function requireString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required.`)
  return value.trim()
}

function optionalString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalPattern(value, name, pattern) {
  if (value === undefined || value === null || value === '') return undefined
  const text = String(value).trim()
  if (!pattern.test(text)) throw new Error(`${name} has an unsupported format.`)
  return text
}

function integerOption(value, name, minimum, maximum, fallback) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}.`)
  }
  return number
}

function numberOption(value, name, minimum, maximum, fallback) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new Error(`${name} must be a number from ${minimum} to ${maximum}.`)
  }
  return number
}

function formatProbability(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value >= 0.9995) return '>99.9%'
  if (value <= 0.0005) return '<0.1%'
  return `${(value * 100).toFixed(1)}%`
}

function tail(text, limit) {
  const clean = String(text || '').trim()
  return clean.length > limit ? `…${clean.slice(-limit)}` : clean
}

function redact(text, secret) {
  if (!secret) return text
  return String(text).split(secret).join('[REDACTED]')
}
