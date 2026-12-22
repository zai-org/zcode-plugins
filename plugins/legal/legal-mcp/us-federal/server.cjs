'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const {
  findInFederalRegisterDocument,
  getFederalRegisterDocument,
  searchFederalRegister
} = require('./lib/federal-register.cjs')
const {
  getCurrentEcfrSection,
  getEcfrFragment,
  getEcfrStructure,
  getHistoricalEcfrSection
} = require('./lib/ecfr.cjs')
const {
  MAX_MCP_RESULT_BYTES,
  truncateUtf8
} = require('./lib/contract.cjs')
const { SOURCES } = require('./lib/sources.cjs')
const { saveAndHint } = require('../runtime/legal-sources.cjs')

const SHARED_SOURCES_FILE = path.join(__dirname, '..', 'runtime', 'legal-sources.cjs')
const SHARED_SOURCES_VIRTUAL_PATH = '../runtime/legal-sources.cjs'

const SERVER_ROOT = __dirname
const MAX_REQUEST_CHARS = 2 * 1024 * 1024
// 同时处理的请求上限，避免一次并行发出过多调用压垮官方法源。
const MAX_CONCURRENT_REQUESTS = 4

const HANDLERS = Object.freeze({
  federal_register_search: searchFederalRegister,
  federal_register_get_document: getFederalRegisterDocument,
  federal_register_find_in_document: findInFederalRegisterDocument,
  ecfr_get_structure: getEcfrStructure,
  ecfr_get_fragment: getEcfrFragment,
  ecfr_get_section: getCurrentEcfrSection,
  ecfr_get_version: getHistoricalEcfrSection
})

const ROOT_SCHEMA_KEYS = new Set(['type', 'additionalProperties', 'required', 'properties'])
const PROPERTY_SCHEMA_KEYS = new Set([
  'type',
  'description',
  'default',
  'enum',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern'
])

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/**
 * 该 MCP 作为独立 resources 子进程运行，不能假设 Electron app.asar 中的 npm 依赖
 * 可被 Node 模块解析。这里编译 tools.json 当前实际使用的 JSON Schema 子集，并对未知
 * 关键字失败关闭；这样 tools.json 仍是唯一契约源，也不会出现“schema 写了规则但运行时
 * 静默忽略”的假校验。未来需要 object 嵌套、oneOf 等能力时应先扩展编译器和测试。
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

  const compiledProperties = new Map()
  for (const [field, fieldSchema] of Object.entries(schema.properties)) {
    if (!isPlainObject(fieldSchema)) throw new Error(`Invalid schema for ${toolName}.${field}.`)
    for (const key of Object.keys(fieldSchema)) {
      if (!PROPERTY_SCHEMA_KEYS.has(key)) {
        throw new Error(`Unsupported schema keyword for ${toolName}.${field}: ${key}`)
      }
    }
    if (fieldSchema.type !== 'string' && fieldSchema.type !== 'integer') {
      throw new Error(`Unsupported schema type for ${toolName}.${field}: ${fieldSchema.type}`)
    }
    if (fieldSchema.enum !== undefined && (
      !Array.isArray(fieldSchema.enum)
      || fieldSchema.enum.length === 0
      || fieldSchema.enum.some((value) => fieldSchema.type === 'integer'
        ? !Number.isInteger(value)
        : typeof value !== 'string')
    )) {
      throw new Error(`Invalid enum for ${toolName}.${field}.`)
    }
    for (const bound of ['minimum', 'maximum', 'minLength', 'maxLength']) {
      if (fieldSchema[bound] !== undefined
        && (!Number.isInteger(fieldSchema[bound]) || fieldSchema[bound] < 0)) {
        throw new Error(`Invalid ${bound} for ${toolName}.${field}.`)
      }
    }
    let pattern
    if (fieldSchema.pattern !== undefined) {
      if (typeof fieldSchema.pattern !== 'string') throw new Error(`Invalid pattern for ${toolName}.${field}.`)
      try {
        pattern = new RegExp(fieldSchema.pattern)
      } catch {
        throw new Error(`Invalid pattern for ${toolName}.${field}.`)
      }
    }
    compiledProperties.set(field, { schema: fieldSchema, pattern })
  }
  for (const field of requiredSet) {
    if (!compiledProperties.has(field)) throw new Error(`Unknown required field for ${toolName}: ${field}`)
  }

  return (value) => {
    const errors = []
    if (!isPlainObject(value)) return ['arguments must be an object']
    for (const field of requiredSet) {
      if (!Object.prototype.hasOwnProperty.call(value, field)) errors.push(`${field} is required`)
    }
    for (const [field, fieldValue] of Object.entries(value)) {
      const compiled = compiledProperties.get(field)
      if (!compiled) {
        errors.push(`${field} is not allowed`)
        continue
      }
      const fieldSchema = compiled.schema
      if (fieldSchema.type === 'integer' && !Number.isInteger(fieldValue)) {
        errors.push(`${field} must be an integer`)
        continue
      }
      if (fieldSchema.type === 'string' && typeof fieldValue !== 'string') {
        errors.push(`${field} must be a string`)
        continue
      }
      if (fieldSchema.enum && !fieldSchema.enum.includes(fieldValue)) errors.push(`${field} is not an allowed value`)
      if (typeof fieldValue === 'number') {
        if (fieldSchema.minimum !== undefined && fieldValue < fieldSchema.minimum) errors.push(`${field} is below minimum`)
        if (fieldSchema.maximum !== undefined && fieldValue > fieldSchema.maximum) errors.push(`${field} is above maximum`)
      }
      if (typeof fieldValue === 'string') {
        if (fieldSchema.minLength !== undefined && fieldValue.length < fieldSchema.minLength) errors.push(`${field} is too short`)
        if (fieldSchema.maxLength !== undefined && fieldValue.length > fieldSchema.maxLength) errors.push(`${field} is too long`)
        if (compiled.pattern && !compiled.pattern.test(fieldValue)) errors.push(`${field} has invalid format`)
      }
    }
    return errors
  }
}

function listBundleFiles(root) {
  const files = []
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const filePath = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`US Federal MCP bundle must not contain symlinks: ${filePath}`)
      if (entry.isDirectory()) visit(filePath)
      else if (entry.isFile() && entry.name !== 'manifest.json') files.push(filePath)
    }
  }
  visit(root)
  return files
}

function computeBundleHash(root) {
  const hash = crypto.createHash('sha256')
  for (const filePath of listBundleFiles(root)) {
    hash.update(path.relative(root, filePath).split(path.sep).join('/'))
    hash.update('\0')
    hash.update(fs.readFileSync(filePath))
    hash.update('\0')
  }
  // 原文落盘用共享模块（bundle 目录之外），以稳定虚拟路径计入信任根，同其他法源的共享运行时。
  hash.update(SHARED_SOURCES_VIRTUAL_PATH)
  hash.update('\0')
  hash.update(fs.readFileSync(SHARED_SOURCES_FILE))
  hash.update('\0')
  return hash.digest('hex')
}

/**
 * tools.json 是模型可见 schema 的单一来源。manifest 冻结其原始字节 SHA-256，
 * 主进程和 MCP 子进程都会校验；任何只改 schema、只改 manifest 或漏注册 handler 的
 * 半更新都会失败关闭，避免 Agent 看到的工具契约与实际执行能力漂移。
 */
function loadAndValidateContract(root = SERVER_ROOT) {
  const manifestPath = path.join(root, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.schemaVersion !== 1
    || manifest.serverId !== 'legal-us-federal'
    || manifest.version !== '1.2.1'
    || manifest.toolContractVersion !== 'us-federal-official-mcp-v3') {
    throw new Error('US Federal MCP manifest identity/version is incompatible.')
  }
  if (manifest.bundleHashAlgorithm !== 'sha256-path-content-v1'
    || computeBundleHash(root) !== manifest.bundleHash) {
    throw new Error('US Federal MCP bundle hash is incompatible.')
  }
  const toolsPath = path.join(root, manifest.toolsFile)
  const toolsBytes = fs.readFileSync(toolsPath)
  const actualHash = crypto.createHash('sha256').update(toolsBytes).digest('hex')
  if (actualHash !== manifest.toolContractHash) {
    throw new Error(`US Federal MCP tool contract hash mismatch: expected=${manifest.toolContractHash} actual=${actualHash}`)
  }
  const tools = JSON.parse(toolsBytes.toString('utf8'))
  if (!Array.isArray(tools) || tools.length === 0) throw new Error('US Federal MCP tools must be a non-empty array.')
  const names = tools.map((tool) => tool?.name)
  if (names.some((name) => typeof name !== 'string') || new Set(names).size !== names.length) {
    throw new Error('US Federal MCP tool names must be unique strings.')
  }
  const handlerNames = Object.keys(HANDLERS)
  if (JSON.stringify(names) !== JSON.stringify(handlerNames)) {
    throw new Error('US Federal MCP tools and handlers are not aligned.')
  }
  const inputValidators = new Map(tools.map((tool) => [
    tool.name,
    compileInputSchema(tool.inputSchema, tool.name)
  ]))
  return { manifest, tools, inputValidators }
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
  return {
    jsonrpc: '2.0',
    id: normalizeResponseId(id),
    error: { code, message: truncateUtf8(message) }
  }
}

/**
 * 这是所有 handler 的最终安全网。各适配器应主动分页或压缩到预算内，但未来新增工具若
 * 漏做预算，也只能得到一个小型 isError 结果，不能让 mcporter 在 64 KiB 处把 JSON
 * 字符串截断后仍以退出码 0 返回。预留 4 KiB 给 mcporter 自身格式化和换行。
 */
function serializeToolResult(name, result) {
  const text = JSON.stringify(result, null, 2)
  if (typeof text !== 'string') throw new Error(`${name} returned a non-serializable result.`)
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_MCP_RESULT_BYTES) {
    throw new Error(
      `${name} result exceeds ${MAX_MCP_RESULT_BYTES} serialized bytes; narrow the request.`,
    )
  }
  return text
}

/** 取全文成功后把原文存进工作区，回引用提示；映射或写盘出任何错都只少这段提示。 */
function sourceHint(name, input, result) {
  const mapper = SOURCES[name]
  if (!mapper) return ''
  try {
    const docs = mapper(input, result)
    return docs.length > 0 ? saveAndHint(docs) : ''
  } catch {
    return ''
  }
}

async function handleRequest(message, contract) {
  const id = message?.id
  switch (message?.method) {
    case 'initialize':
      return success(id, {
        protocolVersion: typeof message?.params?.protocolVersion === 'string'
          ? message.params.protocolVersion
          : '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: contract.manifest.serverId,
          version: contract.manifest.version
        }
      })
    case 'ping':
      return success(id, {})
    case 'tools/list':
      return success(id, { tools: contract.tools })
    case 'tools/call': {
      const name = typeof message?.params?.name === 'string' ? message.params.name : ''
      const handler = HANDLERS[name]
      if (!handler) return failure(id, -32602, `Unknown tool: ${name || '<empty>'}`)
      const input = message?.params?.arguments === undefined ? {} : message.params.arguments
      const validationErrors = contract.inputValidators.get(name)(input)
      if (validationErrors.length > 0) {
        return failure(id, -32602, `Invalid params for ${name}: ${validationErrors.join('; ')}`)
      }
      try {
        const result = await handler(input)
        const text = serializeToolResult(name, result)
        const hint = sourceHint(name, input, result)
        return success(id, {
          content: [{ type: 'text', text }, ...(hint ? [{ type: 'text', text: hint.trimStart() }] : [])],
          isError: false
        })
      } catch (error) {
        const errorResult = {
          ok: false,
          tool: truncateUtf8(name, 256),
          error: truncateUtf8(error instanceof Error ? error.message : String(error))
        }
        return success(id, {
          content: [{
            type: 'text',
            text: serializeToolResult(name || 'unknown_tool', errorResult)
          }],
          isError: true
        })
      }
    }
    default:
      // MCP notification 不带 id，不应写响应；未知 request 才返回 JSON-RPC 错误。
      return id === undefined ? null : failure(id, -32601, `Method not found: ${message?.method || '<empty>'}`)
  }
}

async function startServer() {
  const contract = loadAndValidateContract()
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  // 官方法源单次请求可达数十秒：串行处理时，模型并行发出的多次调用会叠加到宿主 120 秒超时之外。
  const pending = new Set()
  for await (const line of input) {
    if (!line.trim()) continue
    while (pending.size >= MAX_CONCURRENT_REQUESTS) await Promise.race(pending)
    const task = respond(line, contract).finally(() => pending.delete(task))
    pending.add(task)
  }
  // 输入结束（宿主关闭 stdin）时等所有在途请求写完响应再退出。
  await Promise.all(pending)
}

async function respond(line, contract) {
  let response
  try {
    if (line.length > MAX_REQUEST_CHARS) throw new Error('JSON-RPC request is too large.')
    response = await handleRequest(JSON.parse(line), contract)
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

// 官方插件宿主（__zcode-plugin-host）import 本文件后调用 main()，stdin EOF 时返回。
const main = startServer

if (require.main === module) {
  startServer().catch((error) => {
    process.stderr.write(`[legal-us-federal] ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

module.exports = {
  HANDLERS,
  compileInputSchema,
  computeBundleHash,
  handleRequest,
  loadAndValidateContract,
  serializeToolResult,
  main,
  startServer
}
