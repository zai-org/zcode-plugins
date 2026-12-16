'use strict'

const fs = require('node:fs')
const path = require('node:path')

try {
  const root = process.env.ZCODE_PLUGIN_ROOT || path.resolve(__dirname, '..')
  const skills = path.resolve(root, 'skills')
  const entry = path.join(skills, 'legal', 'SKILL.md')
  if (!fs.statSync(entry).isFile()) process.exit(0)
  fs.accessSync(entry, fs.constants.R_OK)
  const additionalContext =
    '法律任务请按需读取对应法律 Skill；不确定路由或需要工作规则时先读 `legal:legal`。' +
    `Skill 目录：${skills}（相对链接以所在文件为准）。检索到的国内与海外法律原文会自动保存在项目 .zcode/legal-sources/，可直接读取核验。`
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext
      }
    }) + '\n'
  )
} catch {
  // Missing or unreadable plugin files must not block a session.
}
