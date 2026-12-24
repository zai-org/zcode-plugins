import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {connect,manifest,read,root} from './client.mjs'
const {createEngine} = await import(pathToFileURL(path.join(root,'lib/engine.mjs')))

const initial = workspace => ({workspace,title:'清单核对',goal:'核对样例与索引，保留原件。',slots:4})
const evidence = ['抽查表头和两行样例，字段一致']
const use = (client,id,roleKey) => (name,args) => client.call(name,{id,roleKey,...args})
const submit = (task,revision) => ({action:'submit',task,revision,text:'成员核对完成',evidence,artifacts:['sample.txt']})

function fixture(t) {
  const parent = realpathSync(tmpdir())
  const workspace = mkdtempSync(path.join(parent,'super-swarm test-'))
  const clients = new Set()
  t.after(async () => {
    await Promise.all([...clients].map(client => client.close()))
    assert.equal(realpathSync(workspace),workspace)
    assert.equal(path.dirname(workspace),parent)
    rmSync(workspace,{recursive:true,maxRetries:5})
  })
  const open = async opts => {
    const client = await connect(workspace,opts)
    clients.add(client)
    return client
  }
  return {workspace,open,close:async client => { await client.close(); clients.delete(client) }}
}

function memory(t) {
  const engine = createEngine({filename:':memory:'})
  t.after(() => engine.close())
  return engine
}

test('declared stdio entry negotiates MCP and scopes access by key even on one shared connection',async t => {
  const {workspace,open,close} = fixture(t)
  const client = await open({pluginData:null,version:'2025-06-18'})
  assert.equal(client.init.protocolVersion,'2025-06-18')
  assert.deepEqual(client.init.serverInfo,{name:'super-swarm',version:manifest.version})
  assert.match(client.init.instructions,/\/swarm/)
  assert.deepEqual(client.tools.map(tool => tool.name),['start','assign','task','work','post','board','control','open_board'])
  assert.deepEqual(await client.rpc('ping'),{})
  await assert.rejects(client.rpc('unsupported'),{code:-32601})
  await assert.rejects(client.rpc('tools/call',{}),{code:-32602})
  await assert.rejects(client.call('read_board'),/Unknown/)
  assert.equal(existsSync(path.join(workspace,'.zcode')),false)
  const meta = {sessionId:'shared-parent-and-child'}
  const {id,roleKey} = await client.call('start',initial(workspace),meta)
  const main = use(client,id,roleKey)
  const {invite} = await main('assign',{name:'worker',brief:'核对表头',files:['source']})
  const join = {id,action:'join',invite}
  await assert.rejects(client.call('work',{...join,roleKey}),/roleKey/)
  const member = await client.call('work',{...join,guide:true},meta)
  assert.equal(member.guide,read('members/member/SKILL.md'))
  assert.notEqual(member.roleKey,roleKey)
  assert.equal(member.you.name,'worker')
  const worker = use(client,id,member.roleKey)
  await assert.rejects(client.call('work',join),/expired/)
  await assert.rejects(client.call('board',{id,view:'feed'},meta),/roleKey/)
  await assert.rejects(worker('board',{view:'status',sessionId:'admin'}),/Unexpected field/)
  await assert.rejects(worker('control',{action:'pause',text:'禁止越权'}),/coordinator/)
  for (const value of [invite,roleKey,member.roleKey]) {
    await assert.rejects(worker('post',{text:'转发' + value}),/credential/)
    await assert.rejects(worker('post',{kind:'fact',text:'观察',evidence:[value]}),/credential/)
  }
  await main('control',{action:'pause',text:'保存进度'})
  assert.equal((await worker('board',{view:'packet'})).state,'paused')
  await assert.rejects(worker('post',{text:'冻结期'}),/Paused/)
  await close(client)
  const resumed = await open({pluginData:null})
  const list = await resumed.call('board',{view:'list',workspace})
  assert.deepEqual(list.runs,[{id,title:initial(workspace).title,state:'paused',updated:list.runs[0].updated,you:null}])
  await assert.rejects(resumed.call('board',{view:'live',id}),/roleKey/)
  const owner = use(resumed,id,roleKey)
  await owner('control',{action:'resume',text:'恢复'})
  const replacement = await owner('assign',{name:'worker',brief:'核对表头',replace:true,files:['source']})
  await assert.rejects(use(resumed,id,member.roleKey)('board',{view:'packet'}),/角色/)
  const fresh = await resumed.call('work',{...join,invite:replacement.invite})
  assert.equal(fresh.tasks[0].revision,2)
  const filename = path.join(workspace,'.zcode/cli/plugins/data/super-swarm@super-swarm-zcode/boards.sqlite')
  const db = new DatabaseSync(filename,{readOnly:true})
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
    const material = JSON.stringify([db.prepare('SELECT * FROM boards').all(),db.prepare('SELECT * FROM posts').all(),
      await owner('board',{view:'brief'}),await owner('board',{view:'feed'}),list])
    for (const value of [invite,roleKey,member.roleKey,replacement.invite,fresh.roleKey,meta.sessionId])
      assert.equal(material.includes(value),false)
  } finally { db.close() }
})

test('five concurrent MCP processes initialize one database, honor dependencies and serialize competing claims',async t => {
  const {workspace,open} = fixture(t)
  const clients = await Promise.all(Array.from({length:5},() => open()))
  const lists = await Promise.all(clients.map(c => c.call('board',{view:'list',workspace})))
  assert.ok(lists.every(list => !list.runs.length))
  assert.ok(existsSync(path.join(workspace,'本地数据/boards.sqlite')))
  assert.equal(existsSync(path.join(workspace,'.zcode')),false)
  const [owner,writer,left,right,checker] = clients
  const {id,roleKey} = await owner.call('start',initial(workspace))
  const main = use(owner,id,roleKey)
  const invite = (name,opts) => main('assign',{name,brief:'核对 ' + name,...opts})
  const join = async (client,invitation) => {
    const result = await client.call('work',{action:'join',id,invite:invitation.invite})
    return use(client,id,result.roleKey)
  }
  await assert.rejects(invite('escape',{files:['../other']}),/relative files/)
  const build = await join(writer,await invite('writer',{files:['source']}))
  await assert.rejects(invite('overlap',{files:['source/nested.txt']}),/overlaps/)
  const wait = await invite('checker',{needs:['writer']})
  await assert.rejects(join(checker,wait),/dependencies/)
  const members = [await join(left,await invite('left',{memberOnly:true})),await join(right,await invite('right',{memberOnly:true}))]
  await main('task',{action:'create',task:'pooled',brief:'核对行数',needs:['writer']})
  const claim = {action:'claim',task:'pooled',revision:1}
  await assert.rejects(members[0]('work',claim),/ready task/)
  await assert.rejects(build('work',{...submit('writer',1),evidence:[]}),/observed result/)
  assert.deepEqual((await build('work',submit('writer',1))).released,['checker','pooled'])
  const check = await join(checker,wait)
  assert.equal((await check('board',{view:'packet'})).dependencies[0].summary,'成员核对完成')
  const attempts = await Promise.allSettled(members.map(call => call('work',claim)))
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length,1)
  const winner = attempts.findIndex(a => a.status === 'fulfilled')
  assert.match(attempts[1-winner].reason.message,/ready task/)
  assert.equal(attempts[winner].value.task.revision,2)
  await assert.rejects(members[winner]('work',submit('pooled',1)),/Stale/)
  await Promise.all([members[winner]('work',submit('pooled',2)),check('work',submit('checker',1))])
  assert.equal((await main('board',{view:'status'})).submitted,3)
  const changed = await main('task',{action:'reopen',task:'writer',text:'重新核对数据'})
  assert.deepEqual(changed.affected,['writer','checker','pooled'])
  await assert.rejects(build('work',{...submit('writer',1),revision:undefined}),/Stale/)
  await assert.rejects(check('work',submit('checker',2)),/dependencies/)
  assert.equal((await members[winner]('board',{view:'packet'})).tasks[0].revision,3)
  const other = await right.call('start',initial(workspace))
  await assert.rejects(use(right,other.id,other.roleKey)('assign',{name:'worker',brief:'重叠',files:['source']}),/another open board/)
  await assert.rejects(main('board',{view:'live',roleKey:other.roleKey}),/角色/)
})

test('directed handoffs, optional peer messaging and knowledge edits retain an auditable event history',async t => {
  const engine = memory(t)
  const {id,roleKey} = await engine.call('start',initial(process.cwd()))
  const main = use(engine,id,roleKey)
  const join = async (name,opts) => {
    const {invite} = await main('assign',{name,brief:'检查 ' + name})
    const member = await engine.call('work',{id,action:'join',invite,...opts})
    return use(engine,id,member.roleKey)
  }
  const first = await join('alpha')
  const second = await join('beta',{peerTools:true})
  const ask = await first('post',{kind:'question',to:['beta'],text:'核对索引数量'})
  assert.deepEqual(ask.routes,[{recipient:'beta',via:'coordinator',action:true,through:ask.seq}])
  const pending = (await main('board',{view:'status'})).pending
  assert.equal(pending.find(p => p.name === 'beta').relayThrough,ask.seq)
  const info = await first('post',{to:['beta'],text:'补充说明'})
  const inbox = await second('board',{view:'inbox',limit:1})
  assert.equal(inbox.more,true)
  assert.equal(inbox.through,ask.seq)
  assert.equal((await second('work',{action:'ack',through:ask.seq})).unread,1)
  assert.deepEqual((await second('board',{view:'inbox'})).inbox.map(item => item.seq),[info.seq])
  assert.equal((await second('work',{action:'ack',through:info.seq})).unread,0)
  await assert.rejects(second('work',{action:'ack',through:ask.seq}),/stale/)
  const handoff = await second('post',{kind:'handoff',to:['alpha'],text:'请更新索引'})
  assert.deepEqual(handoff.routes,[{recipient:'alpha',via:'native',action:true,through:handoff.seq}])
  await assert.rejects(first('post',{kind:'fact',text:'缺少证据'}),/evidence/)
  const old = await first('post',{kind:'fact',task:'alpha',text:'初稿',evidence})
  const correction = {kind:'fact',text:'修订稿',tags:['check'],supersedes:old.seq,evidence}
  await assert.rejects(second('post',correction),/author/)
  await first('post',correction)
  const filtered = await second('board',{view:'knowledge',task:'alpha',tag:'CHECK',q:'修订'})
  assert.deepEqual(filtered.knowledge.map(entry => entry.text),['修订稿'])
  const feed = await main('board',{view:'feed',after:old.seq-1})
  assert.deepEqual(feed.posts.map(entry => entry.text),['初稿','修订稿'])
})

test('blind review on a separate MCP connection can request a fix, reject stale evidence and finalize a batch',async t => {
  const {workspace,open} = fixture(t)
  const [parent,agent,reviewer] = await Promise.all([open(),open(),open()])
  const {id,roleKey} = await parent.call('start',initial(workspace))
  const main = use(parent,id,roleKey)
  const invitation = name => main('assign',{name,brief:'只读检查 ' + name})
  const finish = () => main('control',{action:'finish',text:'验证完毕'})
  await assert.rejects(invitation('verifier'),/Wait for submissions/)
  const worker = await agent.call('work',{id,action:'join',invite:(await invitation('writer')).invite})
  const author = use(agent,id,worker.roleKey)
  await author('post',{text:'团队讨论内容'})
  await author('work',submit('writer',1))
  await main('task',{action:'create',task:'index',brief:'核验索引',assignee:'coordinator'})
  await main('work',submit('index',1))
  await assert.rejects(finish(),/independent pass/)
  const packet = await reviewer.call('work',{id,action:'join',invite:(await invitation('verifier')).invite,guide:true})
  const inspect = use(reviewer,id,packet.roleKey)
  assert.equal(packet.assignments.length,2)
  assert.deepEqual(packet.assignments[0].artifacts,['sample.txt'])
  assert.deepEqual(Object.keys(packet.assignments[0]).sort(),['artifacts','brief','files','id','name','needs','revision'])
  for (const secret of ['团队讨论内容','成员核对完成',evidence[0],roleKey,worker.roleKey])
    assert.equal(JSON.stringify(packet).includes(secret),false)
  for (const view of ['brief','status','tasks','knowledge','inbox','feed','live'])
    await assert.rejects(inspect('board',{view}),/Blind review/)
  await assert.rejects(author('post',{to:['verifier'],text:'不允许向复核员发送讨论'}),/verifier/)
  const review = {action:'review',task:'writer',revision:1,verdict:'changes',text:'缺少原件',evidence:['原始索引没有表头']}
  await assert.rejects(author('work',review),/independent verifier/)
  const returned = await inspect('work',review)
  assert.deepEqual(returned.reopened,['writer'])
  assert.equal(returned.routes.find(route => route.recipient === 'writer').via,'coordinator')
  assert.equal((await author('board',{view:'packet'})).tasks[0].revision,2)
  await author('work',submit('writer',2))
  await assert.rejects(inspect('work',review),/Stale/)
  const pass = {action:'review',verdict:'pass',text:'逐项检查通过',evidence:['核对原件索引，两行可重现']}
  await assert.rejects(inspect('work',{...pass,round:packet.round}),/Stale/)
  const fresh = await inspect('board',{view:'packet'})
  assert.equal((await inspect('work',{...pass,round:fresh.round})).verified,true)
  await assert.rejects(inspect('board',{view:'feed'}),/Blind review/)
  await main('task',{action:'retire',task:'index',text:'取消索引项'})
  await assert.rejects(finish(),/independent pass/)
  const current = await inspect('board',{view:'packet'})
  assert.deepEqual(current.cancelled.map(item => item.id),['index'])
  assert.equal(current.assignments[0].revision,3)
  await inspect('work',{...pass,task:'writer',revision:3})
  assert.equal((await finish()).state,'finished')
  await assert.rejects(author('post',{text:'已归档'}),/closed/)
  assert.equal((await main('board',{view:'status'})).verified,true)
})

test('demo is keyless, isolated from user boards, reusable and closed with the stdio server',async t => {
  const {workspace,open,close} = fixture(t)
  const client = await open()
  const demo = {view:'demo'}
  assert.ok(client.tools.find(tool => tool.name === 'board').inputSchema.properties.view.enum.includes('demo'))
  const result = await client.call('board',demo)
  assert.deepEqual(Object.keys(result).sort(),['description','url'])
  assert.match(result.description,/内存示例/)
  assert.match(result.url,/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/$/)
  assert.deepEqual(await client.call('board',demo),result)
  assert.equal(existsSync(path.join(workspace,'本地数据')),false)
  assert.equal(existsSync(path.join(workspace,'.zcode')),false)
  const sample = await (await fetch(result.url + 'data')).json()
  assert.match(sample.title,/示例/)
  assert.equal(sample.state,'finished')
  assert.equal(sample.verified,true)
  assert.deepEqual(sample.members.map(m => m.role),['worker','worker','verifier'])
  assert.deepEqual(sample.tasks.map(task => [task.revision,task.state]),[[2,'passed'],[1,'passed']])
  assert.deepEqual(sample.posts.filter(p => p.from === 'verifier' && p.kind !== 'join').map(p => p.kind),
    ['changes','pass','pass'])
  assert.doesNotMatch(JSON.stringify(sample),/sw[ik]_[\w-]{24}/)
  const user = await client.call('start',initial(workspace))
  const main = use(client,user.id,user.roleKey)
  await assert.rejects(main('board',{id:sample.id,view:'brief'}),/Unknown swarm/)
  assert.deepEqual(await client.call('board',demo),result)
  assert.equal((await main('board',{view:'status'})).seq,1)
  await close(client)
  await assert.rejects(fetch(result.url + 'data'))
  const engine = memory(t)
  const [one,two] = await Promise.all([engine.call('board',demo),engine.call('board',demo)])
  assert.equal(one.url,two.url)
  assert.notEqual(one.url,result.url)
})

test('loopback dashboard serves only scoped assets and incremental data, rechecking membership on each read',async t => {
  const engine = memory(t)
  const {id,roleKey} = await engine.call('start',initial(process.cwd()))
  const main = use(engine,id,roleKey)
  const {invite} = await main('assign',{name:'writer',brief:'资料核对'})
  const worker = await engine.call('work',{id,action:'join',invite})
  const author = use(engine,id,worker.roleKey)
  const live = call => call('board',{view:'live'})
  const [owner,same,member] = await Promise.all([live(main),live(main),live(author)])
  const {url} = owner
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/$/)
  assert.equal(url,same.url)
  assert.notEqual(url,member.url)
  assert.equal(new URL(url).host,new URL(member.url).host)
  await assert.rejects(main('post',{text:url}),/credential/)
  for (const file of ['','index.html','style.css','ui.js','yes.png','no.png','portraits.png']) {
    const response = await fetch(url + file)
    assert.equal(response.status,200)
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/)
    assert.equal(response.headers.get('referrer-policy'),'no-referrer')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),readFileSync(path.join(root,'ui',file || 'index.html')))
  }
  const data = url + 'data'
  const response = await fetch(data)
  assert.equal(response.headers.get('cache-control'),'no-store')
  const full = await response.json()
  assert.equal(full.id,id)
  assert.equal(full.you,'coordinator')
  assert.equal(full.posts.length,owner.seq)
  for (const secret of [invite,roleKey,worker.roleKey,url,member.url])
    assert.equal(JSON.stringify(full).includes(secret),false)
  const message = await author('post',{text:'更新'})
  const delta = await (await fetch(data + '?after=' + owner.seq)).json()
  assert.equal(delta.from,owner.seq)
  assert.deepEqual(delta.posts.map(event => event.seq),[message.seq])
  for (const [target,options] of [
    [new URL('/data',url)],[url + 'server.mjs'],[url + 'embed'],[data + '?after=-1'],
    [data,{method:'POST'}],[data,{headers:{origin:'https://example.invalid'}}]
  ]) assert.equal((await fetch(target,options)).status,404)
  await main('control',{action:'retire',name:'writer',text:'取消检查'})
  assert.equal((await fetch(member.url + 'data')).status,404)
  assert.equal((await fetch(data)).status,200)
  engine.close()
  await assert.rejects(main('board',{view:'status'}),/closed/)
  await assert.rejects(fetch(data))
})

test('native App entrypoints return a self-contained resource and an isolated demo without reading projects',async t=>{
  const {workspace,open}=fixture(t)
  const client=await open({ui:true})
  const tool=client.tools.find(t=>t.name==='open_board')
  const [surface] = manifest.ui.surfaces
  assert.deepEqual(tool._meta.ui,{resourceUri:surface.resourceUri,surface:surface.id,visibility:['model','app']})
  const {resources:[resource]}=await client.rpc('resources/list')
  assert.equal(resource.uri,tool._meta.ui.resourceUri)
  assert.equal(resource.mimeType,'text/html;profile=mcp-app')
  await assert.rejects(client.rpc('resources/read',{uri:'file:///.zcode-plugin/plugin.json'}),{code:-32002})
  const {contents:[{text}]}=await client.rpc('resources/read',{uri:resource.uri})
  assert(Buffer.byteLength(text)<16*1024*1024)
  assert.equal((text.match(/data:image\/png;base64,/g)||[]).length,3)
  assert(!text.includes('<script src=') && !text.includes('<link rel='))
  const result=await client.rpc('tools/call',{name:'open_board',arguments:{}})
  const {url}=JSON.parse(result.content[0].text)
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/$/)
  const uri='swarm://board/'+result.structuredContent.view+'/0'
  const {contents:[panel]}=await client.rpc('resources/read',{uri})
  assert.equal(panel.mimeType,'application/json')
  assert.equal(panel.uri,uri)
  const sample=JSON.parse(panel.text)
  assert.deepEqual(sample,await (await fetch(url+'data')).json())
  assert.equal(sample.state,'finished')
  assert(text.includes('window.swarmExample='))
  assert(text.includes(sample.title))
  assert(!text.includes(result.structuredContent.view))
  assert.equal(existsSync(path.join(workspace,'本地数据')),false)
  assert.equal(text.includes(url),false)
})

test('read resources require an issued view, recheck membership and never fetch arbitrary URLs',async t=>{
  const {workspace,open}=fixture(t)
  const client=await open({ui:true})
  const panel=(uri,owner=client)=>owner.rpc('resources/read',{uri})
  for(const tool of client.tools) {
    if(tool.name==='open_board') continue
    assert.deepEqual(tool._meta.ui.visibility,['model'])
  }
  const {id,roleKey}=await client.call('start',initial(workspace))
  const main=use(client,id,roleKey)
  const {invite}=await main('assign',{name:'reader',brief:'核对字段',files:[]})
  const joined=await client.call('work',{action:'join',id,invite})
  const {url,seq}=await use(client,id,joined.roleKey)('board',{view:'live'})
  const result=await client.rpc('tools/call',{name:'open_board',arguments:{url}})
  const {view}=result.structuredContent
  assert.match(view,/^[a-f0-9]{48}$/)
  assert.equal(url.includes(view),false)
  const base='swarm://board/'+view+'/'
  await assert.rejects(main('post',{text:base+'0'}),/credential/)
  assert(!JSON.stringify(await client.rpc('resources/list')).includes(view))
  assert(!JSON.stringify(await client.rpc('resources/templates/list')).includes(view))
  const html=(await panel('ui://super-swarm/board.html')).contents[0].text
  for(const secret of [invite,roleKey,joined.roleKey,url,view]) assert(!html.includes(secret))
  for(const args of [{url:url+'data'},{url:'https://example.invalid/'},{url:'file:///tmp/sample'},{url:'http://127.0.0.1:9/'},{url,roleKey},{url:null},{url:id}]) {
    await assert.rejects(client.call('open_board',args))
    await assert.rejects(panel(args.url),{code:-32002})
  }
  for(const bad of ['','-1','1.5','1/x','?','9007199254740992','0?key='+roleKey])
    await assert.rejects(panel(base+bad),{code:-32002})
  const second=await open({ui:true})
  await assert.rejects(panel(base+'0',second),{code:-32002})
  await assert.rejects(second.call('open_board',{url}),/Expired/)
  await main('post',{text:'核对一下示例表头'})
  const delta=JSON.parse((await panel(base+seq)).contents[0].text)
  assert.equal(delta.posts.length,1)
  for(const secret of [invite,roleKey,joined.roleKey,url]) assert(!JSON.stringify(delta).includes(secret))
  await main('control',{action:'retire',name:'reader',text:'任务取消'})
  await assert.rejects(panel(base+'0'),{code:-32002})
  await assert.rejects(client.call('open_board',{url}),/member/)
})
