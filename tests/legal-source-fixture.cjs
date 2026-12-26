'use strict'

// Load the real stdio entry point with deterministic offline provider responses.
const path = require('node:path')
const root = process.argv[2]
if (path.basename(root) === 'us-federal') {
  require(path.join(root, 'lib/federal-register.cjs')).getFederalRegisterDocument = async (input) => ({
    ...input, title: 'Test regulation', full_text: 'Test text'
  })
} else {
  require(path.join(root, 'lib/cellar.cjs')).getCellarDocument = async (input) => ({
    ...input, language: 'en', text: 'Test text', contentComplete: true
  })
}
require(path.join(root, 'server.cjs')).main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
