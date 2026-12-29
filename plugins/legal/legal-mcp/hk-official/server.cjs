'use strict'

const { compareHkLegislationVersions, getHkProvision, searchHkLegislation } = require('./lib/hkel.cjs')
const { getLegislativeHistory, searchLegcoMaterials } = require('./lib/legco.cjs')
const { startMcpServer } = require('../runtime/mcp-runtime.cjs')
const { SOURCES } = require('./lib/sources.cjs')

// Object.keys 的顺序即 tools.json 顺序，也是模型工具缓存前缀的一部分，禁止随意调整。
const HANDLERS = Object.freeze({
  search_hk_legislation: searchHkLegislation,
  get_hk_provision: getHkProvision,
  compare_hk_legislation_versions: compareHkLegislationVersions,
  search_legco_materials: searchLegcoMaterials,
  get_legislative_history: getLegislativeHistory,
})

async function startServer() {
  return startMcpServer({
    root: __dirname,
    expected: {
      serverId: 'legal-hk-official',
      version: '1.0.3',
      toolContractVersion: 'hk-official-mcp-v2',
    },
    handlers: HANDLERS,
    sources: SOURCES,
  })
}

// 官方插件宿主（__zcode-plugin-host）import 本文件后调用 main()，stdin EOF 时返回。
const main = startServer

if (require.main === module) {
  startServer().catch((error) => {
    process.stderr.write(`[legal-hk-official] ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

module.exports = { HANDLERS, main, startServer }
