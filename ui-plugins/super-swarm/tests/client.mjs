import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

export const root = fileURLToPath(new URL('../../../external_plugins/super-swarm/',import.meta.url))
export const read = name => readFileSync(path.join(root,name),'utf8')
export const manifest = JSON.parse(read('.zcode-plugin/plugin.json'))
const config = manifest.mcpServers.team

// Launch the plugin entry declared in the distribution, without invoking a model.
export async function connect(workspace,{pluginData = path.join(workspace,'本地数据'),version = '2025-11-25',ui = false} = {}) {
  assert.equal(config.command,'node')
  const args = config.args.map(value => value.replaceAll('$'+'{ZCODE_PLUGIN_ROOT}',root))
  assert.equal(path.resolve(args.at(-1)),path.resolve(root,'server.mjs'))
  const env = {...process.env,ZCODE_PLUGIN_ROOT:root,HOME:workspace,USERPROFILE:workspace,ZCODE_PROJECT_DIR:workspace}
  if (pluginData) env.ZCODE_PLUGIN_DATA = pluginData
  else delete env.ZCODE_PLUGIN_DATA
  const child = spawn(config.command,args,{windowsHide:true,cwd:workspace,env})
  let sequence = 0, stderr = ''
  const pending = new Map()
  child.stderr.setEncoding('utf8').on('data',text => { stderr += text })
  const finish = reason => {
    for (const {reject,timer} of pending.values()) {
      clearTimeout(timer)
      reject(reason)
    }
    pending.clear()
  }
  child.on('error',finish)
  child.stdin.on('error',finish)
  const exited = new Promise(resolve => child.once('close',code => {
    finish(new Error('Server exited ' + code + ' ' + stderr))
    resolve(code)
  }))
  createInterface({input:child.stdout}).on('line',line => {
    const {id,jsonrpc,error,result} = JSON.parse(line)
    assert.equal(jsonrpc,'2.0')
    const request = pending.get(id)
    assert.ok(request,'Unexpected response ID')
    pending.delete(id)
    clearTimeout(request.timer)
    if (error) request.reject(Object.assign(new Error(error.message),{code:error.code}))
    else request.resolve(result)
  })
  const send = data => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data}) + '\n')
  const rpc = (method,params = {}) => new Promise((resolve,reject) => {
    const id = ++sequence
    const timer = setTimeout(() => {
      pending.delete(id)
      child.kill()
      reject(new Error(method + ' timed out ' + stderr))
    },10000)
    pending.set(id,{resolve,reject,timer})
    send({id,method,params})
  })
  const call = async (name,args = {},meta) => {
    const result = await rpc('tools/call',{name,arguments:args,_meta:meta})
    assert.equal(result.content[0].type,'text')
    const data = JSON.parse(result.content[0].text)
    if (result.isError) throw new Error(data.error)
    return data
  }
  const close = async () => {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(),5000)
    const code = await exited
    clearTimeout(timer)
    assert.equal(code,0,stderr)
  }
  try {
    const capabilities = ui ? {extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}} : {}
    const init = await rpc('initialize',{protocolVersion:version,capabilities,clientInfo:{name:'test',version:'1'}})
    send({method:'notifications/initialized'})
    const {tools} = await rpc('tools/list')
    return {init,tools,call,rpc,close}
  } catch (error) {
    child.kill()
    throw error
  }
}
