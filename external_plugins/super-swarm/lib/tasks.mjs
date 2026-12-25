import {check, member, overlaps, scope, text, values} from './validation.mjs'

export const active = b => b.members.filter(m => m.state !== 'retired')
export const workers = b => active(b).filter(m => m.role === 'worker')
export const pick = (b, name) => active(b).find(m => m.name === name)
export const tasks = b => b.tasks.filter(t => t.state !== 'retired')
export const owned = (b, name) => tasks(b).filter(t => t.assignee === name)
export const done = t => t.state === 'submitted' || t.state === 'passed'
export const pending = b => tasks(b).filter(t => t.state === 'submitted')
export const ready = b => tasks(b).length > 0 && tasks(b).every(done)
export const verified = b => b.passed === b.round && ready(b) && tasks(b).every(t => t.state === 'passed')
export const owners = list => [...new Set(list.map(t => t.assignee).filter(Boolean))]
export const taskRef = t => ({task:t.id, revision:t.revision})

export function taskId(raw) {
  const id = member(raw)
  check(id !== 'verifier', 'The verifier cannot own a task')
  return id
}

export function getTask(b, raw) {
  const id = taskId(raw)
  const task = b.tasks.find(t => t.id === id && t.state !== 'retired')
  check(task, 'Unknown or retired task: ' + id)
  return task
}

export const waitingFor = (b, t) => t.needs.filter(id => !done(getTask(b, id)))

function assignee(b, raw) {
  if (raw === undefined) return null
  if (raw === 'coordinator') return raw
  const name = member(raw)
  check(pick(b,name)?.role === 'worker', 'Assign to an existing worker or the coordinator')
  return name
}

function nextState(b, t) {
  if (waitingFor(b,t).length) return 'waiting'
  if (!t.assignee) return 'ready'
  return t.assignee === 'coordinator' || pick(b,t.assignee)?.thread ? 'working' : 'waiting'
}

// Dependencies can only reference earlier tasks, so one forward pass suffices.
export function refresh(b) {
  for (const t of tasks(b)) {
    if (t.state === 'waiting' || t.state === 'ready') t.state = nextState(b,t)
  }
  for (const m of workers(b)) {
    const list = owned(b,m.name)
    m.state = !m.thread ? 'invited' : !list.length ? 'idle'
      : list.some(t => t.state === 'blocked') ? 'blocked'
      : list.some(t => t.state === 'working') ? 'working'
      : list.every(done) ? 'submitted' : 'waiting'
  }
}

function changed(b) {
  b.round++
  b.passed = null
  const verifier = pick(b,'verifier')
  if (verifier) {
    const hasWork = pending(b).length > 0
    if (hasWork && verifier.state === 'blocked') return
    verifier.state = !verifier.thread ? 'invited' : hasWork ? 'working' : 'waiting'
    delete verifier.summary
    delete verifier.evidence
  }
}

export function createTask(store, b, a, implicit = false, replace = false) {
  const id = taskId(a.task)
  const old = b.tasks.find(t => t.id === id)
  check(replace ? old?.implicit && old.assignee === id && old.state !== 'retired' : !old,
    'Task ID already used or no longer assigned to this worker')
  const brief = text(a.brief, 'brief')
  const files = scope(b.workspace, a.files ?? [])
  const needs = values(a.needs ?? [], 'needs', 32, taskId)
  check(!needs.includes(id) && needs.every(n => tasks(b).some(t => t.id === n)), 'Use earlier task IDs as dependencies')
  if (old) check(JSON.stringify(needs) === JSON.stringify(old.needs), 'Preserve dependencies when replacing a member')
  for (const board of store.find(b.workspace,true)) {
    // Scope checks only need current assignments, never another board's feed.
    for (const t of tasks(board)) {
      if (board.id === b.id && t.id === id) continue
      if (board.id === b.id) check(t.brief.toLowerCase() !== brief.toLowerCase(), 'Duplicate assignment for ' + t.id)
      const conflict = files.find(file => t.files.some(other => overlaps(file,other)))
      check(!conflict, 'Write scope overlaps ' + (board.id === b.id ? t.id : 'another open board') + ' at ' + conflict)
    }
  }
  if (old) {
    Object.assign(old,{brief,files})
    return old // The caller reopens all assignments of the replaced worker together.
  }
  const t = {id,brief,files,needs,assignee:assignee(b,a.assignee),revision:1,updated:b.updated}
  if (implicit) t.implicit = true
  t.state = nextState(b,t)
  b.tasks.push(t)
  changed(b)
  return t
}

export function reopen(b, list) {
  const ids = new Set(list.map(t => t.id))
  const affected = []
  for (const t of tasks(b)) {
    if (!ids.has(t.id) && !t.needs.some(id => ids.has(id))) continue
    ids.add(t.id)
    affected.push(t)
    t.revision++
    t.state = nextState(b,t)
    t.updated = b.updated
    delete t.summary
    delete t.evidence
    delete t.artifacts
  }
  if (affected.length) changed(b)
  return affected
}

export function retire(b, list) {
  const ids = new Set(list.map(t => t.id))
  check(!tasks(b).some(t => !ids.has(t.id) && t.needs.some(id => ids.has(id))),
    'Resolve dependent tasks before retiring this assignment')
  if (!list.length) return
  for (const t of list) {
    t.state = 'retired'
    t.updated = b.updated
    t.revision++
  }
  // A cancellation must be visible in at least one fresh neutral review.
  // If everything left was approved, offer that remaining scope for review.
  const remaining = tasks(b)
  if (remaining.every(t => t.state === 'passed')) {
    for (const t of remaining) t.state = 'submitted'
  }
  for (const t of pending(b)) t.revision++
  changed(b)
}

export function editTask(store, b, a, log) {
  const action = a.action
  const creating = action === 'create'
  const t = creating ? createTask(store,b,a) : getTask(b,a.task)
  const note = creating ? t.brief : text(a.text,'reason')
  let affected = [t]
  const previous = t.assignee
  if (!creating) {
    check(a.brief === undefined && a.files === undefined && a.needs === undefined,
      'Only new tasks can specify a brief, files or dependencies')
    check(action === 'reassign' || a.assignee === undefined, 'Use reassign to change the assignee')
    if (action === 'retire') retire(b,[t])
    else {
      check(action === 'reopen' || action === 'reassign', 'Unknown task action')
      if (action === 'reassign') {
        t.assignee = assignee(b,a.assignee)
        check(t.assignee !== previous, 'Choose a different assignee')
        delete t.implicit
      }
      affected = reopen(b,[t])
    }
  }
  const notify = [...new Set([previous,...owners(affected)].filter(Boolean))]
  if (action === 'retire' && pick(b,'verifier') && pending(b).length) notify.push('verifier')
  log(action,notify.length ? notify : ['workers'],note,{...taskRef(t),files:t.files,needs:t.needs,assignee:t.assignee})
  return {task:t, notify, affected:affected.map(item => item.id)}
}

export function claim(b, m, a, log) {
  check(m?.role === 'worker', 'Only a worker can claim an available task')
  check(!owned(b,m.name).some(t => ['working','blocked'].includes(t.state)), 'Finish or release current work before claiming')
  const t = a.task === undefined ? tasks(b).find(item => item.state === 'ready') : getTask(b,a.task)
  check(t?.state === 'ready' && !t.assignee, 'No matching unassigned ready task')
  check(a.revision === undefined || a.revision === t.revision, 'Stale task revision')
  t.assignee = m.name
  t.revision++
  t.updated = b.updated
  t.state = 'working'
  log('claim',['coordinator'],'Claimed ' + t.id,taskRef(t))
  return {task:t, notify:['coordinator']}
}

export function selectTask(b, sender, a) {
  check(a.task !== undefined, 'Stale or missing task. Specify a task and its current revision from your packet.')
  const t = getTask(b,a.task)
  check(t.assignee === sender, 'Only the assigned owner can update this task')
  check(!done(t), 'Work already recorded. Ask the coordinator to reopen it.')
  check(!waitingFor(b,t).length, 'Waiting for dependencies')
  check(a.revision === t.revision,
    'Stale or missing task revision. Fetch your current packet.')
  return t
}

export function submit(b, t, note, refs, artifacts, log) {
  Object.assign(t,{state:'submitted', summary:note, evidence:refs, artifacts:scope(b.workspace,artifacts ?? []), updated:b.updated})
  changed(b)
  const wake = tasks(b).filter(item => item.needs.includes(t.id) && !waitingFor(b,item).length)
  const targets = new Set(['coordinator', ...owners(wake)])
  if (pick(b,'verifier')) targets.add('verifier')
  log('submit',[...targets],note,{...taskRef(t),evidence:refs,artifacts:t.artifacts})
  return {readyForVerification:true, allSubmitted:ready(b), notify:[...targets], released:wake.map(item => item.id)}
}

export function review(b, m, a, note, refs, log) {
  const single = a.task !== undefined
  const batch = single ? [getTask(b,a.task)] : pending(b)
  check(single ? batch[0].state === 'submitted' && a.revision === batch[0].revision &&
      (a.round === undefined || a.round === b.round)
    : a.round === b.round && ready(b) && batch.length && a.revision === undefined,
    'Stale or incomplete batch. Fetch a fresh packet and repeat the checks.')
  check(['pass','changes'].includes(a.verdict), 'Use pass or changes')
  const fix = values(a.fix ?? (single && a.verdict === 'changes' ? [batch[0].id] : []), 'fix', batch.length, taskId)
  check(fix.every(id => batch.some(t => t.id === id)), 'Choose submitted task IDs from the current review')
  check((a.verdict === 'changes') === Boolean(fix.length), 'Specify tasks to fix only when requesting changes')
  const round = b.round
  const ref = single ? taskRef(batch[0]) : {}
  const reopened = fix.length ? reopen(b,fix.map(id => getTask(b,id))) : []
  if (!fix.length) {
    for (const t of batch) {
      t.state = 'passed'
      t.updated = b.updated
    }
    if (tasks(b).every(t => t.state === 'passed')) b.passed = round
  }
  m.state = verified(b) ? 'passed' : pending(b).length ? 'working' : 'waiting'
  Object.assign(m,{evidence:refs,summary:note,updated:b.updated})
  const notify = [...new Set(['coordinator', ...owners(reopened)])]
  log(a.verdict,notify,note,{...ref,round,evidence:refs,tasks:batch.map(t => t.id),fix})
  return {notify,reopened:reopened.map(t => t.id),verified:verified(b)}
}
