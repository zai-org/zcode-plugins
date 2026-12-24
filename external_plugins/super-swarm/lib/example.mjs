// Drive the real workflow on a separate in-memory engine. All records below
// are illustrative. No project files, host identities or model calls are used.
export async function exampleBoard(engine) {
  const {id,roleKey} = await engine.call('start',{
    workspace:import.meta.dirname,title:'示例 · 核对安装清单',slots:4,
    goal:'核对示例项目的安装说明与依赖清单，找出新用户可能漏掉的步骤。'
  })
  const as = key => (name,args) => engine.call(name,{id,roleKey:key,...args})
  const main = as(roleKey)
  async function join(name,label,brief,specialty) {
    const {invite} = await main('assign',{name,label,brief,specialty,files:[]})
    const member = await engine.call('work',{id,action:'join',invite})
    return as(member.roleKey)
  }
  const docs = await join('docs','文档核对','整理安装和启动步骤，注明环境要求。','research')
  const build = await join('build','依赖核对','检查依赖清单里的最低运行时版本。','engineer')
  await build('post',{kind:'fact',to:['docs'],task:'build',tags:['依赖'],
    text:'项目要求 Node.js 24 或更新版本。',evidence:['示例 package.json 的 engines.node 为 >=24。']})
  await docs('work',{action:'submit',task:'docs',revision:1,text:'安装依赖后启动项目。',
    evidence:['示例 README 依次列出 npm ci 和 npm start。']})
  await build('work',{action:'submit',task:'build',revision:1,text:'最低运行时版本为 Node.js 24。',
    evidence:['示例 package.json 的 engines.node 为 >=24。']})
  const verifier = await join('verifier','复核员','独立对照示例说明与清单，核实版本和命令。','test')
  await verifier('work',{action:'review',task:'docs',revision:1,verdict:'changes',
    text:'请在安装步骤前补充运行时要求。',evidence:['第一版只列了两条命令，未说明 Node.js 的最低版本。']})
  await verifier('work',{action:'review',task:'build',revision:1,verdict:'pass',
    text:'运行时版本正确。',evidence:['清单要求的最低主版本为 24。']})
  const {tasks:[{revision}]} = await docs('board',{view:'packet'})
  await docs('work',{action:'submit',task:'docs',revision,
    text:'先安装 Node.js 24 或更新版本，再执行 npm ci 和 npm start。',
    evidence:['复查示例配置与安装说明，已把最低版本放在两条命令之前。']})
  await verifier('work',{action:'review',task:'docs',revision,verdict:'pass',
    text:'安装清单已补全。',evidence:['新版说明包含正确的版本要求和两条顺序一致的命令。']})
  for (const member of [main,docs,build]) {
    const {through} = await member('board',{view:'inbox'})
    if (through) await member('work',{action:'ack',through})
  }
  await main('control',{action:'finish',text:'两项复核通过，安装清单已归档。'})
  const {url} = await main('board',{view:'live'})
  return {url,description:'本机内存示例，展示两位成员交接、独立复核与退回修订。关闭 MCP 服务后链接失效。'}
}
