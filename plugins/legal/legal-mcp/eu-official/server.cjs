'use strict'

const { getCellarDocument, searchCellarDocuments } = require('./lib/cellar.cjs')
const { getEdpbDocument, searchEdpbDocuments } = require('./lib/edpb.cjs')
const { startMcpServer } = require('../runtime/mcp-runtime.cjs')
const { SOURCES } = require('./lib/sources.cjs')

const HANDLERS = Object.freeze({
  cellar_search_documents: searchCellarDocuments,
  cellar_get_document: getCellarDocument,
  edpb_search_documents: searchEdpbDocuments,
  edpb_get_document: getEdpbDocument
})

async function startServer() {
  return startMcpServer({
    root: __dirname,
    expected: {
      serverId: 'legal-eu-official',
      version: '1.0.1',
      toolContractVersion: 'eu-official-mcp-v1'
    },
    handlers: HANDLERS,
    sources: SOURCES
  })
}

// 官方插件宿主（__zcode-plugin-host）import 本文件后调用 main()，stdin EOF 时返回。
const main = startServer

if (require.main === module) {
  startServer().catch((error) => {
    process.stderr.write(`[legal-eu-official] ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

module.exports = { HANDLERS, main, startServer }
