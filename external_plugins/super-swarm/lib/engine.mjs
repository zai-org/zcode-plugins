import {randomBytes} from 'node:crypto'
import {Dashboard} from './dashboard.mjs'
import {exampleBoard} from './example.mjs'
import {Store} from './store.mjs'
import {Swarm} from './swarm.mjs'
import {validate} from './tools.mjs'
export {tools} from './tools.mjs'

// A ZCode parent and its Agents may share one stdio connection, or use
// separate processes. Membership is a private capability, never a transport ID.
export function createEngine({filename} = {}) {
  let team, dashboard, demo, preview, closed = false
  return {
    async call(name,input) {
      if (closed) throw new Error('Swarm engine closed')
      validate(name,input)
      if (name === 'board' && input.view === 'demo') {
        if (!preview) {
          demo = createEngine({filename:':memory:'})
          preview = exampleBoard(demo).catch(error => {
            demo.close()
            preview = undefined
            throw error
          })
        }
        return preview
      }
      const {roleKey,...args} = input
      const join = name === 'work' && args.action === 'join'
      const issue = name === 'start' || join
      const list = name === 'board' && args.view === 'list'
      if (join && roleKey !== undefined) throw new Error('加入时只传本人的一次性 invite，不要传 roleKey。')
      if (!issue && !(list && roleKey === undefined) && !/^swk_[\w-]{24}$/.test(roleKey))
        throw new Error('请传入本人从 start 或 work(join) 获得的 roleKey。')
      const key = issue ? 'swk_' + randomBytes(18).toString('base64url') : roleKey ?? 'list-only'
      if (join) args.peerTools ??= false
      team ??= new Swarm(new Store(filename))
      const result = team.call(name,args,key)
      // Keep one-time credentials and the launch URL ahead of potentially long
      // task packets, even in clients that abbreviate the end of tool output.
      if (issue) return {roleKey:key,...result}
      if (name === 'board' && args.view === 'live') {
        dashboard ??= new Dashboard(team)
        return {url:await dashboard.link(args.id,key),...result}
      }
      return result
    },
    view(url,after = 0) {
      if (closed) throw new Error('Swarm engine closed')
      if (typeof url !== 'string' || url.length > 128) throw new Error('Invalid board URL')
      const data = dashboard?.snapshot(url,after) ?? demo?.view(url,after)
      if (!data) throw new Error('Expired')
      return data
    },
    close() {
      if (closed) return
      closed = true
      demo?.close()
      dashboard?.close()
      team?.store.close()
    }
  }
}
