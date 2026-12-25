import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'

export const boardResource = {
  uri:'ui://super-swarm/board.html',name:'SuperSwarm',mimeType:'text/html;profile=mcp-app'
}
const url = {type:'string',maxLength:128,description:'Private loopback URL returned by board(view="live") in this server. Never send roleKey.'}
const annotations = {readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true}
export const openTool = {
  name:'open_board',title:'SuperSwarm',annotations,
  description:'Open the SuperSwarm dashboard in ZCode and return a local browser link. Pass only the URL from board(live). Empty arguments show an isolated example.',
  inputSchema:{type:'object',properties:{url},additionalProperties:false},
  _meta:{ui:{resourceUri:boardResource.uri,surface:'board',visibility:['model','app']}}
}
// Only an approved open_board can issue a reader. ZCode reads snapshots as
// resources so a live refresh is not a new tool invocation. Do not expose a
// private browser URL in the resource URI, list readers or accept file paths.
export function createApp(engine) {
  const views = new Map()
  return {
    async open(args) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k!=='url'))
        throw new Error('Invalid dashboard arguments')
      const demo = !Object.hasOwn(args,'url')
      const {url} = demo ? await engine.call('board',{view:'demo'}) : args
      const {title} = engine.view(url)
      const text = JSON.stringify({title,url,description:demo?'隔离示例，未读取用户项目。':'仅在本机查看，请勿分享此链接。'})
      let view = [...views].find(([,link])=>link===url)?.[0]
      if (!view) {
        view = randomBytes(24).toString('hex')
        views.set(view,url)
      }
      return {content:[{type:'text',text}],structuredContent:{view}}
    },
    async read(uri) {
      if (uri === boardResource.uri) {
        const {url} = await engine.call('board',{view:'demo'})
        return {uri,mimeType:boardResource.mimeType,text:boardHtml(engine.view(url))}
      }
      const match = typeof uri==='string' && /^swarm:\/\/board\/([a-f0-9]{48})\/(0|[1-9]\d{0,15})$/.exec(uri)
      const link = match && views.get(match[1])
      if (!link || !Number.isSafeInteger(+match[2])) return
      // Membership may have changed since open_board returned.
      try {
        return {uri,mimeType:'application/json',text:JSON.stringify(engine.view(link,+match[2]))}
      } catch (error) {
        if (error.code==='ERR_SQLITE_ERROR') throw error
        views.delete(match[1])
      }
    }
  }
}

// A directly opened sidebar has no tool result. Embed only the isolated demo.
export function boardHtml(example) {
  const asset = (file,encoding = 'utf8') => readFileSync(new URL(file === 'host.js' ? '../dist/host.js' : '../ui/' + file,import.meta.url),encoding)
  const images = Object.fromEntries(['portraits.png','yes.png','no.png'].map(file =>
    [file,'data:image/png;base64,'+asset(file,'base64')]))
  const script = file => '<script>' + asset(file).replace(/<\/script/gi,'<\\/script') + '</script>'
  const html = asset('index.html')
    .replace('<link rel="icon" href="./yes.png">','')
    .replace('<link rel="stylesheet" href="./style.css">',() => '<style>'+asset('style.css')+'</style>')
    .replace('<script src="./ui.js" defer></script>','')
    .replace('</body>',() => '<script>window.swarmAssets='+JSON.stringify(images)+
      ';window.swarmExample='+JSON.stringify(example).replaceAll('<','\\u003c')+'</script>' +
      script('host.js') + script('ui.js') + '</body>')
  if (Buffer.byteLength(html) > 16*1024*1024) throw new Error('ZCode HTML size limit exceeded')
  return html
}
