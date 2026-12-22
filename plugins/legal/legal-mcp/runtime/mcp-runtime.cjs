'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { saveAndHint } = require('./legal-sources.cjs')

// 计入每个 bundle 信任根的共享文件，按名字排序。
const SHARED_RUNTIME_FILES = Object.freeze(['legal-sources.cjs', 'mcp-runtime.cjs'])
const MAX_REQUEST_CHARS = 2 * 1024 * 1024
// 同时处理的请求上限，避免一次并行发出过多调用压垮官方法源。
const MAX_CONCURRENT_REQUESTS = 4
const MAX_MCP_RESULT_BYTES = 60 * 1024
const ROOT_SCHEMA_KEYS = new Set(['type', 'additionalProperties', 'required', 'properties'])
const PROPERTY_SCHEMA_KEYS = new Set([
  'type', 'description', 'default', 'enum', 'minimum', 'maximum',
  'minLength', 'maxLength', 'pattern'
])

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function truncateUtf8(value, maxBytes = 4 * 1024) {
  const text = String(value || '')
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let end = Math.min(text.length, maxBytes)
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes - 3) end -= 1
  return `${text.slice(0, end)}...`
}

/**
 * 内置 MCP 不能依赖 Electron 主包中的 schema 库，因此只实现 tools.json 当前使用的
 * JSON Schema 子集。遇到未知关键字直接失败，防止工具说明已经收紧而运行时仍放行。
 */
function compileInputSchema(schema, toolName) {
  if (!isPlainObject(schema)) throw new Error(`Invalid inputSchema for ${toolName}: object required.`)
  for (const key of Object.keys(schema)) {
    if (!ROOT_SCHEMA_KEYS.has(key)) throw new Error(`Unsupported inputSchema keyword for ${toolName}: ${key}`)
  }
  if (schema.type !== 'object' || schema.additionalProperties !== false || !isPlainObject(schema.properties)) {
    throw new Error(`Invalid inputSchema for ${toolName}: strict object schema required.`)
  }
  const required = schema.required === undefined ? [] : schema.required
  if (!Array.isArray(required) || required.some((field) => typeof field !== 'string')) {
    throw new Error(`Invalid inputSchema required list for ${toolName}.`)
  }
  const requiredSet = new Set(required)
  if (requiredSet.size !== required.length) throw new Error(`Duplicate required field for ${toolName}.`)
  const compiled = new Map()
  for (const [field, fieldSchema] of Object.entries(schema.properties)) {
    if (!isPlainObject(fieldSchema)) throw new Error(`Invalid schema for ${toolName}.${field}.`)
    for (const key of Object.keys(fieldSchema)) {
      if (!PROPERTY_SCHEMA_KEYS.has(key)) throw new Error(`Unsupported schema keyword for ${toolName}.${field}: ${key}`)
    }
    if (fieldSchema.type !== 'string' && fieldSchema.type !== 'integer') {
      throw new Error(`Unsupported schema type for ${toolName}.${field}: ${fieldSchema.type}`)
    }
    let pattern
    if (fieldSchema.pattern !== undefined) pattern = new RegExp(fieldSchema.pattern)
    compiled.set(field, { schema: fieldSchema, pattern })
  }
  for (const field of requiredSet) {
    if (!compiled.has(field)) throw new Error(`Unknown required field for ${toolName}: ${field}`)
  }
  return (value) => {
    if (!isPlainObject(value)) return ['arguments must be an object']
    const errors = []
    for (const field of requiredSet) {
      if (!Object.prototype.hasOwnProperty.call(value, field)) errors.push(`${field} is required`)
    }
    for (const [field, fieldValue] of Object.entries(value)) {
      const item = compiled.get(field)
      if (!item) {
        errors.push(`${field} is not allowed`)
        continue
      }
      const rule = item.schema
      if (rule.type === 'integer' && !Number.isInteger(fieldValue)) errors.push(`${field} must be an integer`)
      else if (rule.type === 'string' && typeof fieldValue !== 'string') errors.push(`${field} must be a string`)
      else {
        if (rule.enum && !rule.enum.includes(fieldValue)) errors.push(`${field} is not an allowed value`)
        if (typeof fieldValue === 'number') {
          if (rule.minimum !== undefined && fieldValue < rule.minimum) errors.push(`${field} is below minimum`)
          if (rule.maximum !== undefined && fieldValue > rule.maximum) errors.push(`${field} is above maximum`)
        }
        if (typeof fieldValue === 'string') {
          if (rule.minLength !== undefined && fieldValue.length < rule.minLength) errors.push(`${field} is too short`)
          if (rule.maxLength !== undefined && fieldValue.length > rule.maxLength) errors.push(`${field} is too long`)
          if (item.pattern && !item.pattern.test(fieldValue)) errors.push(`${field} has invalid format`)
        }
      }
    }
    return errors
  }
}

function listBundleFiles(root) {
  const files = []
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })
      // 完整性 hash 必须跨语言环境稳定，不能使用受系统 locale 影响的 localeCompare。
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) {
      const filePath = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`Bundled Legal MCP must not contain symlinks: ${filePath}`)
      if (entry.isDirectory()) visit(filePath)
      else if (entry.isFile() && entry.name !== 'manifest.json') files.push(filePath)
    }
  }
  visit(root)
  return files
}

function computeBundleHash(root, runtimeFile = null) {
  const hash = crypto.createHash('sha256')
  for (const filePath of listBundleFiles(root)) {
    hash.update(path.relative(root, filePath).split(path.sep).join('/'))
    hash.update('\0')
    hash.update(fs.readFileSync(filePath))
    hash.update('\0')
  }
  if (runtimeFile) {
    // 共享运行时位于法域 bundle 目录之外，但仍以稳定虚拟路径参与每个 bundle 的信任根。
    // 这样下沉协议能力不会让运行时代码逃离完整性校验。原文落盘模块与运行时同目录、同样计入。
    for (const name of SHARED_RUNTIME_FILES) {
      hash.update(`../runtime/${name}`)
      hash.update('\0')
      hash.update(fs.readFileSync(path.join(path.dirname(runtimeFile), name)))
      hash.update('\0')
    }
  }
  return hash.digest('hex')
}

function loadContract(root, expected, handlers) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  if (manifest.schemaVersion !== 1
    || manifest.serverId !== expected.serverId
    || manifest.version !== expected.version
    || manifest.toolContractVersion !== expected.toolContractVersion) {
    throw new Error(`${expected.serverId} manifest identity/version is incompatible.`)
  }
  if (manifest.runtimeFile !== '../runtime/mcp-runtime.cjs') {
    throw new Error(`${expected.serverId} shared runtime identity is incompatible.`)
  }
  if (manifest.bundleHashAlgorithm !== 'sha256-path-content-v1'
    || computeBundleHash(root, __filename) !== manifest.bundleHash) {
    throw new Error(`${expected.serverId} bundle hash is incompatible.`)
  }
  const toolsBytes = fs.readFileSync(path.join(root, manifest.toolsFile))
  if (crypto.createHash('sha256').update(toolsBytes).digest('hex') !== manifest.toolContractHash) {
    throw new Error(`${expected.serverId} tool contract hash is incompatible.`)
  }
  const tools = JSON.parse(toolsBytes.toString('utf8'))
  const names = Array.isArray(tools) ? tools.map((tool) => tool?.name) : []
  if (names.length === 0 || JSON.stringify(names) !== JSON.stringify(Object.keys(handlers))) {
    throw new Error(`${expected.serverId} tools and handlers are not aligned.`)
  }
  return {
    manifest,
    tools,
    validators: new Map(tools.map((tool) => [tool.name, compileInputSchema(tool.inputSchema, tool.name)]))
  }
}

function normalizeResponseId(id) {
  if (id === null || typeof id === 'number') return id
  if (typeof id === 'string' && Buffer.byteLength(id, 'utf8') <= 128) return id
  return null
}

function success(id, result) {
  return { jsonrpc: '2.0', id: normalizeResponseId(id), result }
}

function failure(id, code, message) {
  return { jsonrpc: '2.0', id: normalizeResponseId(id), error: { code, message: truncateUtf8(message) } }
}

function serializeToolResult(name, result) {
  const text = JSON.stringify(result, null, 2)
  if (Buffer.byteLength(text, 'utf8') > MAX_MCP_RESULT_BYTES) {
    throw new Error(`${name} result exceeds ${MAX_MCP_RESULT_BYTES} serialized bytes; narrow the request.`)
  }
  return text
}

/**
 * 成功结果的原文落盘：`sources[工具名](input, result)` 回 0 到多篇 doc（../runtime/legal-sources.cjs），
 * 存下后把引用提示作为第二段文字交给模型。映射或写盘出任何错都只少这段提示。
 */
function sourceHint(sources, name, input, result) {
  const mapper = sources && sources[name]
  if (!mapper || result?.ok === false) return ''
  try {
    const docs = mapper(input, result)
    return docs && docs.length > 0 ? saveAndHint(docs) : ''
  } catch {
    return ''
  }
}

async function handleRequest(message, contract, handlers, sources = null) {
  const id = message?.id
  if (message?.method === 'initialize') {
    return success(id, {
      protocolVersion: typeof message?.params?.protocolVersion === 'string'
        ? message.params.protocolVersion
        : '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: contract.manifest.serverId, version: contract.manifest.version }
    })
  }
  if (message?.method === 'ping') return success(id, {})
  if (message?.method === 'tools/list') return success(id, { tools: contract.tools })
  if (message?.method === 'tools/call') {
    const name = typeof message?.params?.name === 'string' ? message.params.name : ''
    const handler = handlers[name]
    if (!handler) return failure(id, -32602, `Unknown tool: ${name || '<empty>'}`)
    const input = message?.params?.arguments === undefined ? {} : message.params.arguments
    const errors = contract.validators.get(name)(input)
    if (errors.length > 0) return failure(id, -32602, `Invalid params for ${name}: ${errors.join('; ')}`)
    try {
      const result = await handler(input)
      const hint = sourceHint(sources, name, input, result)
      return success(id, {
        content: [
          { type: 'text', text: serializeToolResult(name, result) },
          ...(hint ? [{ type: 'text', text: hint.trimStart() }] : [])
        ],
        // Provider 可以返回带机器可读恢复信息的失败结果，例如扫描 PDF 需要 OCR。
        // 保留结构化正文，同时通过 isError 阻止上层把“零正文”统计为成功检索。
        isError: result?.ok === false
      })
    } catch (error) {
      const result = { ok: false, tool: name, error: truncateUtf8(error instanceof Error ? error.message : String(error)) }
      return success(id, {
        content: [{ type: 'text', text: serializeToolResult(name || 'unknown_tool', result) }],
        isError: true
      })
    }
  }
  return id === undefined ? null : failure(id, -32601, `Method not found: ${message?.method || '<empty>'}`)
}

async function respond(line, contract, handlers, sources) {
  let response
  try {
    if (line.length > MAX_REQUEST_CHARS) throw new Error('JSON-RPC request is too large.')
    response = await handleRequest(JSON.parse(line), contract, handlers, sources)
  } catch (error) {
    response = failure(null, -32700, error instanceof Error ? error.message : String(error))
  }
  if (response) {
    // 每条消息一次写出整行；并发请求的响应按完成先后出现，客户端按 id 对应。
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/legal_mcp_process_metrics',
      params: { rssBytes: process.memoryUsage().rss }
    })}\n`)
    process.stdout.write(`${JSON.stringify(response)}\n`)
  }
}

async function startMcpServer({ root, expected, handlers, sources = null }) {
  const contract = loadContract(root, expected, handlers)
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  // 官方法源单次请求可达数十秒：串行处理时，模型并行发出的多次调用会叠加到宿主 120 秒超时之外。
  const pending = new Set()
  for await (const line of input) {
    if (!line.trim()) continue
    while (pending.size >= MAX_CONCURRENT_REQUESTS) await Promise.race(pending)
    const task = respond(line, contract, handlers, sources).finally(() => pending.delete(task))
    pending.add(task)
  }
  // 输入结束（宿主关闭 stdin）时等所有在途请求写完响应再退出。
  await Promise.all(pending)
}

module.exports = { compileInputSchema, computeBundleHash, handleRequest, loadContract, startMcpServer }
