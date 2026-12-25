import {check, member, scope, text, values} from './validation.mjs'

const knowledgeKinds = new Set(['fact','hypothesis','decision','lead','failure','reference'])
const postKinds = new Set([...knowledgeKinds,'message','question','handoff'])
const actions = new Set(['create','claim','replace','reassign','reopen','retire','block','submit','changes','pass',
  'pause','resume','transfer'])
const recipients = b => ['coordinator', ...b.members.filter(m => m.role === 'worker' && m.state !== 'retired').map(m => m.name)]
const receipt = (b,name) => b.receipts?.find(r => r.name === name)

export function knowledgeForBoard(b) {
  return b.knowledge ?? []
}

// Group expansion loses the distinction between one named recipient and a
// broadcast to a group that currently has just one member.
export function isDirected(to) {
  return !!to?.length && !to.some(name => /^@?(?:all|workers|.*-\*)$/i.test(name.trim()))
}

// Both direct delivery and fallback reminders use the same event semantics.
export const needsFollowup = kind => ['handoff','question','submit','changes','replace','reopen'].includes(kind)

function indexPost(b, entry, a) {
  if (a.task !== undefined) {
    entry.task = member(a.task)
    check(b.tasks.some(t => t.id === entry.task), 'Unknown task')
  }
  if (a.tags !== undefined) entry.tags = values(a.tags, 'tags', 12, tag => text(tag, 'tag', 40))
  if (a.artifacts !== undefined) entry.artifacts = scope(b.workspace, a.artifacts)
  if (a.supersedes !== undefined) {
    check(knowledgeKinds.has(entry.kind), 'Only knowledge posts can supersede an entry')
    const old = b.knowledge?.find(item => item.seq === a.supersedes)
    check(old, 'Choose a current knowledge entry to supersede')
    check(entry.from === old.from || entry.from === 'coordinator', 'Only the author or coordinator can revise knowledge')
    check(!entry.task || entry.task === old.task, 'Corrections must preserve the original task')
    if (old.task) entry.task = old.task
    entry.supersedes = old.seq
    b.knowledge.splice(b.knowledge.indexOf(old), 1)
  }
  if (!knowledgeKinds.has(entry.kind)) return
  // Only current records live in the index. Older versions remain immutable in the feed.
  const {seq,at,from,kind,text:body} = entry
  const item = {seq,at,from,kind,text:body}
  for (const key of ['task','tags','artifacts','evidence','supersedes']) {
    if (entry[key] !== undefined) item[key] = entry[key]
  }
  b.knowledge ??= []
  b.knowledge.push(item)
}

export function recordSignals(b, entries, a) {
  for (const entry of entries) {
    if (postKinds.has(entry.kind)) indexPost(b, entry, a)
    else if (!actions.has(entry.kind)) continue
    // Freeze broadcast membership at send time. No thread IDs, no blind-review inbox.
    const addressed = recipients(b).filter(name => name !== entry.from &&
      (entry.to.includes('all') || entry.to.includes(name) || (name !== 'coordinator' && entry.to.includes('workers'))))
    if (!addressed.length) continue
    entry.addressed = addressed
    const actionable = needsFollowup(entry.kind) && (!postKinds.has(entry.kind) || isDirected(a.to))
    const relay = actionable && b.members.some(m => m.name === entry.from && m.peerTools === false)
    for (const name of addressed) {
      let r = receipt(b, name)
      if (!r) {
        r = {name, count:0, through:0}
        b.receipts ??= []
        b.receipts.push(r)
      }
      if (!r.count) r.first = entry.seq
      r.count++
      r.last = entry.seq
      if (relay && name !== 'coordinator') r.relayThrough = entry.seq
    }
  }
}

export function signalSummary(b, sender) {
  const pending = []
  if (sender === 'coordinator' && (b.state === 'running' || b.state === 'paused')) {
    for (const name of recipients(b)) {
      const r = receipt(b, name)
      if (name === sender || !r?.count) continue
      const item = {name,count:r.count,through:r.last}
      if (r.relayThrough > r.through) item.relayThrough = r.relayThrough
      pending.push(item)
    }
  }
  return {unread:receipt(b,sender)?.count ?? 0, pending}
}

// Read the existing SQLite feed in bounded pages. Ordinary messages cost one
// cursor and a count per recipient on the board, regardless of backlog size.
function* unread(b, r, after, store) {
  if (!r?.count) return
  let cursor = Math.max(after, r.first - 1)
  while (cursor < r.last) {
    const posts = store.history(b.id, cursor, 100)
    check(posts.length, 'Missing unread messages in the board feed')
    for (const post of posts) {
      cursor = post.seq
      if (post.addressed?.includes(r.name)) yield post
      if (cursor >= r.last) return
    }
  }
}

export function acknowledge(b, sender, through, store) {
  check(recipients(b).includes(sender), 'Only the coordinator or an active worker can acknowledge messages')
  const r = receipt(b, sender)
  check(r && Number.isSafeInteger(through) && through > 0 && through <= r.last, 'Use through from your inbox')
  if (through === r.through) return {through}
  check(through > r.through, 'Acknowledgement is stale')
  if (through === r.last) {
    r.count = 0
    delete r.first
  } else {
    let n = 0, last = 0
    for (const post of unread(b, r, r.through, store)) {
      if (post.seq > through) {
        check(last === through, 'Use through from your own inbox')
        r.first = post.seq
        r.count -= n
        break
      }
      last = post.seq
      n++
    }
  }
  r.through = through
  return {through}
}

function matches(a) {
  const task = a.task === undefined ? null : member(a.task)
  const tag = a.tag === undefined ? null : text(a.tag, 'tag', 40).toLowerCase()
  const q = a.q === undefined ? null : text(a.q, 'query', 200).toLowerCase()
  check(a.kind === undefined || knowledgeKinds.has(a.kind), 'Unknown knowledge kind')
  return item => (!task || item.task === task) && (!a.kind || item.kind === a.kind) &&
    (!tag || item.tags?.some(t => t.toLowerCase() === tag)) &&
    (!q || [item.text,item.from,item.kind,item.task,...(item.tags ?? []),...(item.evidence ?? []),...(item.artifacts ?? [])]
      .some(field => field?.toLowerCase().includes(q)))
}

export function signalView(b, sender, a, store) {
  const {view, after = 0, limit = 20} = a
  check(Number.isSafeInteger(after) && after >= 0 && after <= b.seq &&
    Number.isSafeInteger(limit) && limit > 0 && limit <= 100, 'Invalid signal range')
  check(view === 'inbox' || view === 'knowledge', 'Choose inbox or knowledge')
  if (view === 'inbox') {
    check([a.task,a.kind,a.tag,a.q].every(v => v === undefined), 'Use knowledge for filtered searches')
    const r = receipt(b, sender)
    const inbox = []
    for (const item of unread(b, r, after, store)) {
      inbox.push(item)
      if (inbox.length === limit) break
    }
    const through = inbox.at(-1)?.seq ?? Math.max(after, r?.through ?? 0)
    return {inbox, through, more:through < (r?.last ?? 0)}
  }
  const filter = matches(a)
  const knowledge = []
  for (const item of knowledgeForBoard(b)) {
    if (item.seq <= after || !filter(item)) continue
    if (knowledge.length === limit) return {knowledge, through:knowledge.at(-1).seq, more:true}
    knowledge.push(item)
  }
  return {knowledge, through:knowledge.at(-1)?.seq ?? b.seq, more:false}
}
