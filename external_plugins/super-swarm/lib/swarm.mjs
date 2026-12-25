import {createHash, randomBytes} from 'node:crypto'
import {check, member, scope, text, values, workspace} from './validation.mjs'
import {identity, planTeam} from './planning.mjs'
import {routeResult} from './dispatch.mjs'
import {acknowledge, knowledgeForBoard, recordSignals, signalSummary, signalView} from './signals.mjs'
import {
  active, claim, createTask, done, editTask, getTask, owned, owners,
  pending, pick, ready, refresh, reopen, retire, review, selectTask, submit,
  taskId, taskRef, tasks, verified, waitingFor, workers
} from './tasks.mjs'

const hash = s => createHash('sha256').update(s).digest('hex')
const current = b => ['running','paused'].includes(b.state)
const known = (b, id) => b.owner === id ? 'coordinator' : active(b).find(m => m.thread === id)?.name
const evidence = list => {
  const refs = values(list, 'evidence', 8, s => text(s, 'reference and observed result', 480))
  check(refs.length > 0, 'Provide at least one artifact or check and its observed result')
  return refs
}

function publicMember(b, m) {
  const {name,label,specialty,role,state,brief,updated} = m
  const assigned = state === 'retired' ? b.tasks.filter(t => t.assignee === name) : owned(b,name)
  const open = assigned.filter(t => !done(t))
  const list = open.length ? open : assigned
  const files = [...new Set(list.flatMap(t => t.files))]
  const needs = [...new Set(list.flatMap(t => t.needs))]
  const latest = list.filter(t => t.summary).sort((a,b) => b.updated - a.updated)[0]
  const source = role === 'verifier' ? m : latest
  return {name,label,specialty,role,state,brief,files,needs,updated:Math.max(updated,...list.map(t => t.updated)),
    ...(source?.summary ? {summary:source.summary, evidence:source.evidence, artifacts:source.artifacts} : {})}
}

const queue = b => tasks(b).filter(t => t.state === 'ready').map(t => t.id)
const neutral = t => ({id:t.id, name:t.assignee, revision:t.revision, brief:t.brief,
  files:t.files, needs:t.needs, artifacts:t.artifacts || []})

function packet(b, sender) {
  const m = pick(b,sender)
  const you = m ? publicMember(b,m) : {name:sender,role:'coordinator',...identity('coordinator')}
  const base = {id:b.id, workspace:b.workspace, goal:b.goal, state:b.state, round:b.round, you}
  if (m?.role === 'verifier') {
    // Explicit allowlist. Worker notes, their checks and the discussion stay hidden.
    delete you.summary
    delete you.evidence
    delete you.artifacts
    const assignments = pending(b).map(neutral)
    const cancelled = b.tasks.filter(t => t.state === 'retired').map(t => ({id:t.id,brief:t.brief,files:t.files}))
    return {...base, ready:!!assignments.length, allSubmitted:ready(b), assignments, cancelled}
  }
  const list = owned(b,sender)
  const needs = new Set(list.flatMap(t => t.needs))
  const dependencies = [...needs].map(id => {
    const t = getTask(b,id)
    return {...t,name:t.assignee}
  })
  return {...base, tasks:list, ready:queue(b), dependencies}
}

function checkBoardAccess(sender) {
  check(sender, 'Session no longer a member')
  check(sender !== 'verifier', 'Blind review requires board(view=packet) and independent checks.')
}

function status(b, now) {
  const list = tasks(b)
  const blocked = list.filter(t => t.state === 'blocked').map(t => t.id)
  if (pick(b,'verifier')?.state === 'blocked') blocked.push('verifier')
  const idle = Math.max(0, now - b.progress)
  let attention = ''
  if (b.state === 'running' && !verified(b)) {
    if (blocked.length) attention = 'Blocked: ' + blocked.join(', ')
    else if (idle >= 600_000) attention = 'No recorded progress for ' + Math.floor(idle / 60000) + ' min. Check native threads before reassigning.'
    else if (pending(b).length && !pick(b,'verifier')) attention = 'Dispatch a clean verifier'
  }
  const counts = {ready:0, waiting:0, working:0, blocked:0, submitted:0, passed:0}
  for (const t of list) counts[t.state]++
  return {id:b.id,title:b.title,state:b.state,round:b.round,seq:b.seq,counts,
    submitted:list.filter(done).length,total:list.length,reviewed:counts.passed,
    verified:verified(b),attention,checkpoint:b.checkpoint,updated:b.updated}
}

function details(b) {
  return {goal:b.goal,...(b.plan ? {plan:b.plan} : {}),members:b.members.map(m => publicMember(b,m)),tasks:b.tasks}
}

function invite(store, b, a, log) {
  const name = member(a.name)
  const existing = pick(b,name)
  const role = name === 'verifier' ? 'verifier' : 'worker'
  check(!existing || a.replace === true, 'Name already in use. Send a follow-up or stop the original worker before replacing it.')
  check(existing || !b.members.some(m => m.name === name), 'Retired name. Choose another name.')
  check(existing || b.members.length < 32, 'Split this run into smaller milestones')
  const brief = text(a.brief, 'brief')
  const files = scope(b.workspace, a.files ?? [])
  const needs = values(a.needs ?? [], 'needs', 32, taskId)
  const held = owned(b,name)
  const memberOnly = a.memberOnly ?? (existing && role === 'worker' && !held.some(t => t.implicit))
  if (role === 'verifier') {
    check(pending(b).length, 'Wait for submissions before dispatching the verifier')
    check(!memberOnly && !files.length && !needs.length, 'The verifier is read-only and cannot own a task')
  } else if (memberOnly) {
    check(!files.length && !needs.length && !held.some(t => t.implicit), 'memberOnly cannot reserve files or dependencies')
  }
  const token = 'swi_' + randomBytes(18).toString('base64url')
  const m = {name,role,brief,files,needs,...identity(name,a),state:'invited',invitation:hash(token),updated:b.updated}
  if (existing) b.members[b.members.indexOf(existing)] = m
  else b.members.push(m)
  let task, reopened = []
  if (role === 'worker') {
    if (!memberOnly) task = createTask(store,b,{task:name,assignee:name,brief,files,needs},true,!!existing)
    if (existing) reopened = reopen(b,held)
  }
  const notify = reopened.length ? owners(reopened) : [name]
  const affected = reopened.map(t => t.id)
  log(existing ? 'replace' : 'assign',notify,brief,
    {files,needs,...(task ? taskRef(task) : {}),...(existing ? {affected} : {})})
  return {name,invite:token,waitingFor:task ? waitingFor(b,task) : [],...(existing ? {notify,affected} : {}),
    hint:'Pass the one-use invite to the fresh native subagent only. Call work(join) there. Never post the invite.'}
}

function join(b, actor, a, log) {
  check(typeof a.invite === 'string' && /^swi_[\w-]{24}$/.test(a.invite), 'Invalid invite')
  const m = active(b).find(item => item.invitation === hash(a.invite))
  check(m, 'Invite expired, already claimed or replaced')
  check(!b.participants.includes(actor), 'Each assignment requires a fresh role key')
  const first = owned(b,m.name).find(t => t.implicit)
  check(!first || !waitingFor(b,first).length, 'Wait for dependencies before joining')
  if (a.peerTools !== undefined) {
    check(typeof a.peerTools === 'boolean', 'Invalid peerTools')
    m.peerTools = a.peerTools
  }
  delete m.invitation
  m.thread = actor
  b.participants.push(actor)
  m.state = 'working'
  m.updated = b.updated
  refresh(b)
  log('join',['coordinator'],'Joined',{},m.name)
  return packet(b,m.name)
}

function work(b, sender, a, log) {
  const m = pick(b,sender)
  if (a.action === 'claim') return claim(b,m,a,log)
  const note = text(a.text,'text')
  if (a.action === 'review') {
    check(m?.role === 'verifier', 'Only the independent verifier can review')
    return review(b,m,a,note,evidence(a.evidence),log)
  }
  const verifier = m?.role === 'verifier'
  const t = verifier ? null : selectTask(b,sender,a)
  if (a.action === 'progress' || a.action === 'block') {
    const target = t || m
    check(!verifier || (pending(b).length && a.task === undefined), 'Use the current neutral review packet')
    check(target.summary !== note, 'Already recorded. Provide a new observation or wait.')
    target.state = a.action === 'block' ? 'blocked' : 'working'
    target.summary = note
    target.updated = b.updated
    log(a.action,['coordinator'],note,t ? taskRef(t) : {})
    return {notify:['coordinator']}
  }
  check(t && a.action === 'submit', 'Only an assigned worker or coordinator can submit')
  return submit(b,t,note,evidence(a.evidence),a.artifacts,log)
}

function control(b, a, log) {
  const note = text(a.text,'reason or checkpoint')
  let to = ['all'], affected = []
  if (a.action === 'resume') {
    check(b.state === 'paused', 'Only paused boards need resuming')
    b.state = 'running'
  } else if (a.action === 'pause') b.state = 'paused'
  else if (a.action === 'stop') b.state = 'stopped'
  else if (a.action === 'finish') {
    check(verified(b), 'Every active task needs evidence and an independent pass')
    b.state = 'finished'
  } else if (a.action === 'reopen' || a.action === 'retire') {
    const m = pick(b,member(a.name))
    check(m?.role === 'worker', 'Choose an existing worker')
    affected = owned(b,m.name)
    if (a.action === 'retire') {
      retire(b,affected)
      m.state = 'retired'
      delete m.invitation
      to = [m.name]
      if (pending(b).length && pick(b,'verifier')) to.push('verifier')
    } else {
      check(affected.length, 'This worker has no assignments to reopen')
      affected = reopen(b,affected)
      to = owners(affected)
    }
  } else check(a.action === 'checkpoint', 'Unknown control action')
  b.checkpoint = note
  log(a.action,to,note,affected.length === 1 ? taskRef(affected[0]) : {})
  return {notify:to, ...(current(b) ? {} : {nativeThreads:'Confirm native agents have stopped separately.'})}
}

function post(b, a, log) {
  const recipients = values(a.to ?? ['all'], 'to', 32, v => text(v,'recipient',32).replace(/^@/,'').toLowerCase())
  check(recipients.length, 'Choose a recipient')
  check(!recipients.includes('verifier'), 'The independent verifier receives a neutral packet only')
  const to = new Set()
  for (const dest of recipients) {
    if (dest === 'all' || dest === 'coordinator' || pick(b,dest)) to.add(dest)
    else if (dest === 'workers') workers(b).forEach(m => to.add(m.name))
    else if (/^[a-z][a-z0-9_-]*-\*$/.test(dest)) {
      const matches = workers(b).filter(m => m.name.startsWith(dest.slice(0,-1)))
      check(matches.length, 'No matching group')
      matches.forEach(m => to.add(m.name))
    } else throw new Error('Unknown recipient: ' + dest)
  }
  check(to.size, 'Empty recipient group')
  const kind = a.kind || 'message'
  check(['message','question','fact','lead','hypothesis','decision','handoff','failure','reference'].includes(kind), 'Unknown post kind')
  const refs = kind === 'fact' || a.evidence !== undefined ? evidence(a.evidence) : []
  log(kind, [...to], text(a.text, 'text'), refs.length ? {evidence:refs} : {})
  return {notify:[...to]}
}

export class Swarm {
  constructor(store, clock = Date.now) {
    this.store = store
    this.clock = clock
  }

  call(name, a, threadId) {
    check(threadId && typeof threadId === 'string', '请使用当前成员的角色密钥。')
    check(a && typeof a === 'object' && !Array.isArray(a), 'Expected an argument object')
    const actor = hash(threadId)
    return this.store.transaction(name !== 'board', () => {
      const now = this.clock()
      if (name === 'board' && a.view === 'list') {
        const list = this.store.find(workspace(a.workspace)).map(b => ({
          id:b.id, title:b.title, state:b.state, updated:b.updated, you:known(b,actor) || null
        }))
        return {runs:list}
      }
      let b
      if (name === 'start') {
        const root = workspace(a.workspace)
        b = {id:'sw_' + randomBytes(8).toString('hex'), title:text(a.title, 'title', 90), goal:text(a.goal,'goal',2000),
          workspace:root, owner:actor, participants:[actor], state:'running', created:now, updated:now,
          progress:now, round:0, passed:null, seq:0, members:[],tasks:[],plan:planTeam(a)}
      } else b = this.store.get(a.id)
      let sender = known(b,actor)
      const joining = name === 'work' && a.action === 'join'
      check(joining || sender, '此角色不属于当前看板。请核对看板 ID 和角色密钥。')
      if (name === 'board') {
        const view = a.view || 'brief'
        if (view === 'packet') return packet(b,sender)
        checkBoardAccess(sender)
        const base = {...status(b,now),you:sender,...signalSummary(b,sender)}
        if (view === 'status') {
          delete base.checkpoint
          return {...base,ready:queue(b),reviewable:pending(b).map(t => t.id),
            blocked:tasks(b).filter(t => t.state === 'blocked').map(t => t.id),
            invited:workers(b).filter(m => m.state === 'invited').map(m => m.name)}
        }
        if (view === 'inbox' || view === 'knowledge') return {...base,...signalView(b,sender,a,this.store)}
        if (view === 'tasks') {
          const list = a.task === undefined ? b.tasks : b.tasks.filter(t => t.id === taskId(a.task))
          check(a.task === undefined || list.length, 'Unknown task')
          return {...base,tasks:list,ready:queue(b)}
        }
        if (view === 'feed') {
          const limit = a.limit ?? 20, after = a.after ?? Math.max(0,b.seq-limit)
          check(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 100, 'Invalid feed range')
          return {...base,posts:this.store.history(b.id,after,limit)}
        }
        check(view === 'brief' || view === 'live', 'Unknown board view')
        return {...base,...details(b)}
      }
      check(current(b), 'Board is closed')
      check(b.state === 'running' || (name === 'control' && ['resume','stop'].includes(a.action)), 'Paused. Resume before writing.')
      if (name === 'work' && a.action === 'ack') {
        checkBoardAccess(sender)
        const result = acknowledge(b,sender,a.through,this.store)
        this.store.save(b,[])
        return {id:b.id,seq:b.seq,round:b.round,state:b.state,...result,...signalSummary(b,sender)}
      }
      b.updated = now
      const entries = []
      const log = (kind,to,body,extra={},from=sender) => {
        entries.push({seq:++b.seq, at:now, from, to, kind, text:body, ...extra})
        if (name !== 'post' && kind !== 'checkpoint') b.progress = now
      }
      let result = {}
      if (joining) {
        result = join(b,actor,a,log)
        sender = result.you.name
      } else if (name === 'post') {
        checkBoardAccess(sender)
        result = post(b,a,log)
      } else if (name === 'work') result = work(b,sender,a,log)
      else {
        check(sender === 'coordinator', 'Only the coordinator can manage this swarm')
        if (name === 'start') {
          log('start',['all'],b.goal)
          result.plan = b.plan
        } else if (name === 'assign') result = invite(this.store,b,a,log)
        else if (name === 'task') result = editTask(this.store,b,a,log)
        else if (name === 'control') result = control(b,a,log)
        else throw new Error('Unknown tool')
      }
      refresh(b)
      recordSignals(b,entries,a)
      this.store.save(b,entries)
      const summary = sender === 'verifier' ? {} : signalSummary(b,sender)
      return routeResult(b,sender,name,a,{id:b.id,seq:b.seq,round:b.round,state:b.state,...result,...summary})
    })
  }

  snapshot(id, threadId, after = 0) {
    check(Number.isSafeInteger(after) && after >= 0, 'Invalid snapshot cursor')
    return this.store.transaction(false, () => {
      const b = this.store.get(id)
      const sender = known(b,hash(threadId))
      checkBoardAccess(sender)
      return {...status(b,this.clock()),...details(b),...signalSummary(b,sender),you:sender,created:b.created,
        knowledge:knowledgeForBoard(b),posts:this.store.history(id,after,200),from:after}
    })
  }
}
