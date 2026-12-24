import {check,text} from './validation.mjs'

// Public names stay short and stable for native addressing. Labels are for people.
const roles = {
  frontend:['前端工程师','engineer','实现界面及交互，检查各屏幕尺寸下的实际效果。'],
  backend:['后端工程师','engineer','实现服务逻辑与接口，核对数据一致性及异常分支。'],
  design:['设计师','design','评审信息层级、操作路径和无障碍体验，给出可验证的改进。'],
  tests:['测试工程师','test','覆盖关键流程、边界和失败情况，记录预期、实测与复现条件。'],
  architecture:['架构师','analysis','梳理边界、依赖及兼容性，明确各模块的交付契约。'],
  integration:['集成工程师','integration','核对模块间契约，合并成果并执行跨模块验证。'],
  research:['资料研究员','research','定位原始材料，记录可追溯的来源和观察。'],
  analysis:['分析员','analysis','比较独立证据，检查冲突、例外和结论适用范围。'],
  diagnosis:['故障分析员','analysis','复现问题并缩小触发条件，定位可验证的根因。'],
  repair:['修复工程师','engineer','按确认的原因做最小修复，演示修复前后的差异。'],
  engineer:['开发工程师','engineer','实现分配的模块并验证接口、约束和边界。'],
  worker:['执行成员','general','交付一个可独立检查的结果，记录证据与未完成项。'],
  coordinator:['主控','coordinator','拆分任务、协调分工、核对交付并汇报。'],
  verifier:['复核员','verifier','依据验收标准独立检查原始产物，逐项通过或退回。']
}

const profiles = {
  frontend:['frontend','design','tests'],
  backend:['backend','architecture','tests'],
  research:['research','analysis'],
  bugfix:['repair','diagnosis','tests'],
  refactor:['engineer','architecture','integration','tests'],
  general:['worker','analysis','tests']
}
const aliases = {flows:'tests',test:'tests',qa:'tests',ui:'frontend',api:'backend',
  interface:'frontend',designer:'design',review:'analysis',audit:'analysis',researcher:'research',
  docs:'research',developer:'engineer',engine:'engineer',architect:'architecture',analyst:'analysis'}
const bySpecialty={design:'design',engineer:'engineer',test:'tests',research:'research',
  analysis:'analysis',integration:'integration'}
const roleFor = name => {
  const stem=name.replace(/[-_]\d+$/,'')
  if(stem!==name && (stem==='coordinator'||stem==='verifier')) return null
  return Object.hasOwn(roles,stem) ? stem : Object.hasOwn(aliases,stem) ? aliases[stem] : null
}

export function identity(name,a={}) {
  const fixed=name==='coordinator'||name==='verifier'
  const known=roleFor(name)
  const specialty=fixed ? name : a.specialty ?? roles[known||'worker'][1]
  check(fixed || specialty==='general'||Object.hasOwn(bySpecialty,specialty),'Unknown specialty')
  const type=known && roles[known][1]===specialty ? known : bySpecialty[specialty]
  const label=!fixed && a.label!==undefined ? text(a.label,'label',32) : type ? roles[type][0] : name
  check(fixed || !['主控','复核员','coordinator','verifier'].includes(label.toLowerCase()),'Reserved job title')
  return {label,specialty}
}
const proposal = name => ({name,...identity(name),brief:roles[name][2]})
function detect(subject) {
  if(/重构|架构改造|模块拆分|跨模块迁移|\brefactor(?:ing)?\b/i.test(subject)) return 'refactor'
  if(/修复|排查|故障|异常定位|崩溃|闪退|调试|\b(?:bug(?:fix)?|fix|debug|crash)\b/i.test(subject)) return 'bugfix'
  if(/调研|文献|资料搜集|资料收集|检索文档|竞品分析|综述|\bresearch\b/i.test(subject)) return 'research'
  if(/前端|网页|页面|看板|交互|界面|可视化|\b(?:ui|ux|css|frontend|front-end)\b/i.test(subject)) return 'frontend'
  if(/后端|数据库|服务端|接口|微服务|\b(?:sql|backend|back-end|api)\b/i.test(subject)) return 'backend'
  return 'general'
}

export function planTeam(a) {
  const title=detect(a.title)
  const profile=a.profile && a.profile!=='auto' ? a.profile : title==='general' ? detect(a.goal) : title
  check(Object.hasOwn(profiles,profile),'Unknown profile')
  const scope=a.title+' '+a.goal
  const complexity=a.complexity && a.complexity!=='auto' ? a.complexity
    : /大型|多模块|跨模块|大规模|全栈|端到端|multi-module|end-to-end/i.test(scope) ? 'large'
    : /简单|微调|错别字|改个|小改|单文件|仅修改|typo|minor tweak/i.test(scope) ? 'small' : 'standard'
  check(['small','standard','large'].includes(complexity),'Unknown complexity')
  const slots=a.slots??4
  check(Number.isInteger(slots)&&slots>=1&&slots<=33,'Invalid slots')
  const capacity=slots-1
  const rolesForWork=profiles[profile]
  const wanted=complexity==='small' ? 1 : complexity==='large' ? rolesForWork.length : profile==='general'?2:3
  const workers=rolesForWork.slice(0,Math.min(capacity,wanted)).map(proposal)
  const verifier=proposal('verifier')
  const stages=workers.length ? [
    {phase:'work',members:workers.map(w=>w.name)},
    {phase:'review',members:[verifier.name],overlap:workers.length<capacity}
  ] : []
  return {profile,slots,capacity,complexity,workers,verifier,stages}
}
