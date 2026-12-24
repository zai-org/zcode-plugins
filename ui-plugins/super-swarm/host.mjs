import {App} from '@modelcontextprotocol/ext-apps'
import {version} from './package.json'

// The iframe uses a scoped reader. It needs no role key or network connection.
const app = new App({name:'SuperSwarm',version},{},{autoResize:false})
window.swarmApp = {
  async start(open,theme,error) {
    const apply = ({theme:mode} = {}) => { if(mode === 'light' || mode === 'dark') theme(mode) }
    app.onhostcontextchanged = apply
    let received = false
    app.ontoolresult = result => {
      received = true
      const view = result.structuredContent?.view
      if (result.isError || typeof view !== 'string' || !/^[a-f0-9]{48}$/.test(view)) return error()
      open(view)
    }
    app.ontoolcancelled = () => { received = true; error() }
    await app.connect()
    apply(app.getHostContext())
    // Direct sidebar launches have no preceding result or user project.
    if (!received && app.getHostCapabilities()?.experimental?.['zcode/surface']?.id === 'board')
      open('example')
  },
  async read(view,after) {
    if (view === 'example') {
      const data = window.swarmExample
      return {...data,posts:data.posts.filter(p => p.seq > after)}
    }
    const uri = 'swarm://board/'+view+'/'+after
    const {contents:[page]} = await app.readServerResource({uri}).catch(error => {
      if (error.code === -32002 || error.message?.includes('Unknown or expired resource')) throw Error('Expired')
      throw error
    })
    if (page?.uri !== uri || page.mimeType !== 'application/json') throw Error('Expired')
    return JSON.parse(page.text)
  }
}
