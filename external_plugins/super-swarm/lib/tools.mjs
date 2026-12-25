const str = (description, maxLength = 1200) => ({type:'string', description, maxLength})
const list = description => ({type:'array', items:{type:'string'}, description})
const choice = (...items) => ({type:'string', enum:items})
const integer = (description,minimum=0,maximum=Number.MAX_SAFE_INTEGER) => ({type:'integer',description,minimum,maximum})
const id = str('sw_ run ID',19)
const workspace = str('Absolute project directory shared by the team',1024)
const name = str('Short ASCII member ID. Use verifier for the independent reviewer.',32)
const task = str('Short ASCII task ID, separate from member ID',32)
const brief = str('Neutral deliverable, boundaries and observable acceptance criteria')
const text = str('Concise public update. No secrets, invites or private reasoning.')
const files = list('Literal relative write paths. Empty means read-only.')
const needs = list('Earlier task IDs that must submit first')
const evidence = list('Artifact locations or checks with observed results. Redact secrets.')
const artifacts = list('Neutral project-relative artifact paths, without results.')
const findings = ['fact','lead','hypothesis','decision','failure','reference']
const kinds = ['message','question','handoff',...findings]
const tools = []
function define(name, description, properties, required, readOnlyHint = false) {
  if(name !== 'start') {
    properties.roleKey = str('Private key from start or your own work(join). Omit for join. Never post it or give it to a peer.',32)
    if(name !== 'work' && name !== 'board') required.push('roleKey')
  }
  tools.push({name, description, inputSchema:{type:'object', properties, required, additionalProperties:false},
    annotations:{readOnlyHint, destructiveHint:false, openWorldHint:false, idempotentHint:readOnlyHint}})
}

define('start', 'Only for explicit Swarm work, including /swarm. Create the board and get a private roleKey and staffing plan. Use ZCode Agent separately.',
  {workspace, title:str('Short run title',90), goal:str('Objective, constraints and acceptance criteria',2000),
    profile:choice('auto','frontend','backend','research','bugfix','refactor','general'),
    slots:integer('Available concurrent agents including the coordinator',1,33),
    complexity:choice('auto','small','standard','large')}, ['workspace','title','goal'])
define('assign', 'Coordinator invites a fresh native worker with a first task of the same ID, or a reusable memberOnly worker. Invite verifier once a task is submitted.',
  {id,name,brief,files,needs,label:str('Short human-readable job title, e.g. 前端工程师',32),
    specialty:choice('design','engineer','test','research','analysis','integration','general'),
    memberOnly:{type:'boolean',description:'Invite without initial task, for claiming pooled tasks.'},
    replace:{type:'boolean',description:'Replace a stopped thread. Preserve dependencies.'}},
  ['id','name','brief'])
define('task', 'Coordinator manages independent tasks. Create with brief, optional assignee, files and needs. Omit assignee to queue for claim. Give a reason for changes.',
  {id,task,action:choice('create','reassign','reopen','retire'),brief,files,needs,
    assignee:str('Worker ID or coordinator. Omit on reassign to return to the pool.',32),text},
  ['id','task','action'])
define('work', 'Join, claim a ready task or acknowledge inbox. Task progress, block, submit and individual review require task + current revision from packet or claim. Use round for batch review.',
  {id,action:choice('join','claim','progress','block','submit','review','ack'), invite:str('One-time join code only',64),
    guide:{type:'boolean',description:'Join only. Include the bundled member instructions if your host did not load them.'},
    peerTools:{type:'boolean',description:'Join only. Set false when this agent has no direct sibling messaging and wake tools.'},
    task,text,evidence,revision:integer('Current task revision from packet'),round:integer('Current batch round from packet'),
    through:integer('Last processed inbox sequence, cumulative',1),artifacts,
    verdict:choice('pass','changes'),fix:list('Task IDs requiring corrections in a batch review')}, ['id','action'])
define('post', 'Record a message. Use handoff for work, question for a reply, message for information. Facts need evidence. Route via available ZCode messaging or the coordinator.',
  {id,to:list('Members, all, workers or a numbered group like test-*'),kind:choice(...kinds),text,evidence,
    task,tags:list('Up to 12 short search terms'),artifacts,supersedes:integer('Sequence of the record being corrected',1)},
  ['id','text'])
define('board', 'Read status, brief, tasks, knowledge, inbox, feed, neutral packet or live dashboard. Use demo alone for an in-memory example, list with workspace. Other views require id and your own roleKey.',
  {id,workspace,view:choice('status','brief','feed','packet','live','demo','list','tasks','knowledge','inbox'),task,
    q:str('Search current knowledge',200),tag:str('Knowledge tag',40),kind:choice(...findings),
    after:integer('Exclusive event cursor'),limit:integer('Page size',1,100)},[],true)
define('control', 'Coordinator lifecycle. Finish only after independent approval. Use task for individual corrections. Manage actual threads separately.',
  {id,action:choice('checkpoint','pause','resume','reopen','retire','stop','finish'),text,name},
  ['id','action','text'])
export {tools}

export function validate(name, args) {
  const tool = tools.find(t => t.name === name)
  if (!tool) throw new Error('Unknown Swarm tool')
  const {properties,required} = tool.inputSchema
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected an object')
  for (const key of required) if (!Object.hasOwn(args,key)) throw new Error('Missing ' + key)
  if (name==='work' && args.action!=='join' && (args.peerTools!==undefined || args.guide!==undefined || args.invite!==undefined))
    throw new Error('Use invite, guide and peerTools only when joining')
  for (const [key,v] of Object.entries(args)) {
    const p = Object.hasOwn(properties,key) && properties[key]
    if (!p) throw new Error('Unexpected field ' + key)
    const ok = p.type === 'integer' ? Number.isSafeInteger(v) && v >= p.minimum && v <= p.maximum
      : p.type === 'array' ? Array.isArray(v) && v.every(s => typeof s === 'string') : typeof v === p.type
    if (!ok || (p.enum && !p.enum.includes(v)) || (p.maxLength && v.length > p.maxLength)) throw new Error('Invalid ' + key)
  }
}
