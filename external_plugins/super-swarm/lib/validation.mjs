import {realpathSync, statSync, lstatSync} from 'node:fs'
import path from 'node:path'

export function check(test, message) {
  if (!test) throw new Error(message)
}

export function text(value, label, max = 1200) {
  check(typeof value === 'string' && value.trim().length && value.length <= max, label + ' must be 1–' + max + ' characters')
  check(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value), 'Invalid control character')
  check(!/(?:sw[ik]_[A-Za-z0-9_-]{24}|(?:127\.0\.0\.1:\d+|swarm:\/\/board)\/[0-9a-f]{48}|-----BEGIN [^-\n]*PRIVATE KEY-----|\bBearer\s+[\w.-]{15,}|\bsk-(?:proj-)?[\w-]{20,}|\b(?:password|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"']{8,})/i.test(value),
    'Possible credential or invite detected. Store a redacted reference only.')
  return value.trim()
}

export function values(list, label, limit = 32, parse = x => text(x, label, 400)) {
  check(Array.isArray(list) && list.length <= limit, label + ' must be an array of at most ' + limit)
  return [...new Set(list.map(parse))]
}

export function member(value) {
  const name = text(value, 'name', 32).replace(/^@/, '').toLowerCase()
  check(/^[a-z][a-z0-9_-]{0,30}$/.test(name) && !['all','workers','coordinator','monitor','constructor','prototype'].includes(name), 'Use a short, unique ASCII member name, e.g. parser')
  return name
}

export function workspace(value) {
  const dir = text(value, 'workspace', 1024)
  check(path.isAbsolute(dir) && !/^[\\/]{2}/.test(dir), 'Provide an absolute local workspace path')
  const root = realpathSync.native(dir)
  check(statSync(root).isDirectory(), 'Workspace must be a directory')
  return root
}

export function key(name) {
  return process.platform === 'win32' ? name.toLowerCase() : name
}

export function scope(base, input = []) {
  return values(input, 'files', 40, raw => {
    const name = text(raw, 'file', 520).replaceAll('\\', '/').replace(/\/+$/, '')
    const parts = name.split('/')
    check(name && !/[?*:"<>|]/.test(name) && parts.every(p => p && !/[. ]$/.test(p) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p)),
      'Declare literal, relative files or directory prefixes, without globs or dot segments')
    let next = base
    for (const part of parts) {
      next = path.join(next, part)
      const st = lstatSync(next, {throwIfNoEntry: false})
      if (!st) break
      check(!st.isSymbolicLink() && key(realpathSync.native(next)) === key(next), 'Use the real in-project path instead of an alias or link')
    }
    return name
  })
}

export function overlaps(a, b) {
  const one = key(a) + '/', two = key(b) + '/'
  return one.startsWith(two) || two.startsWith(one)
}
