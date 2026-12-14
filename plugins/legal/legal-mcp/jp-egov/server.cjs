'use strict'

const { getEgLaw, searchEgLaws } = require('./lib/egov.cjs')
const { startMcpServer } = require('../runtime/mcp-runtime.cjs')
const { SOURCES } = require('./lib/sources.cjs')

const HANDLERS = Object.freeze({
  egov_search_laws: searchEgLaws,
  egov_get_law: getEgLaw
})

async function startServer() {
  return startMcpServer({
    root: __dirname,
    expected: {
      serverId: 'legal-jp-egov',
      version: '1.0.1',
      toolContractVersion: 'jp-egov-official-mcp-v1'
    },
    handlers: HANDLERS,
    sources: SOURCES
  })
}

// 官方插件宿主（__zcode-plugin-host）import 本文件后调用 main()，stdin EOF 时返回。
const main = startServer

if (require.main === module) {
  startServer().catch((error) => {
    process.stderr.write(`[legal-jp-egov] ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

module.exports = { HANDLERS, main, startServer }
