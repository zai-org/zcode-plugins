import {readFileSync} from 'node:fs'
import {isDirected,needsFollowup} from './signals.mjs'

// MCP records events, while the native agent owns the host's messaging tools.
// These are instructions to the sender, never a delivery receipt or a script.
export function routeResult(b,sender,name,a,result) {
  if(name==='start'||(name==='assign'&&!a.replace)||!sender) return result
  const post=name==='post'
  const work=name==='work'
  if(work && a.action==='join' && a.guide)
    return {...result,guide:readFileSync(new URL('../members/member/SKILL.md',import.meta.url),'utf8')}
  if(work && !['block','submit','review'].includes(a.action)) return result
  if(name==='control' && a.action!=='reopen') return result
  if(post && !isDirected(a.to??result.notify))
    return {...result,delivery:'Broadcast recorded. No individual wake requested.'}

  // ZCode can run Agents without a sibling messaging channel.
  const peers=new Set(b.members.filter(m=>m.role==='worker' && m.thread && m.state!=='retired').map(m=>m.name))
  const recipients=new Set(result.notify)
  if(work) recipients.add('coordinator') // blockers, submissions and acceptance
  const followup=needsFollowup(a.kind ?? a.action) || a.verdict==='changes' || a.replace===true
  const assigned=name==='task' && ['create','reassign'].includes(a.action) && result.task?.state==='working'
    ? result.task.assignee : null
  const relay=b.members.some(m=>m.name===sender && m.peerTools===false)
  const routes=[]
  for(const recipient of recipients) {
    if(recipient===sender) continue
    // Blind reviewers receive only neutral packets.
    if(recipient!=='coordinator' && !peers.has(recipient)) continue
    const action=recipient!=='coordinator' && (recipient===assigned || followup)
    if(relay && !action) continue
    const via=relay?'coordinator':'native'
    routes.push({recipient,via,action,through:result.seq})
  }
  if(!routes.length) return post ? {...result,delivery:'Recorded on the board.'} : result
  const delivery=relay?'将待办编号交回主控转达，勿包含角色密钥。':
    '仅在 ZCode 当前提供可用消息通道时转达看板 ID 与事件编号。action 为 true 需要对方处理。否则交由主控转达。'
  return {...result,routes,delivery}
}
