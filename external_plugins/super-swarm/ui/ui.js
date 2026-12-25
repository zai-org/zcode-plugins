'use strict'
const $ = id => document.getElementById(id)
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}
function svg(tag, attrs={}, content) {
  const node = document.createElementNS('http://www.w3.org/2000/svg',tag)
  for (const [key,val] of Object.entries(attrs)) node.setAttribute(key,String(val))
  if (content !== undefined) node.textContent = content
  return node
}
const paths = {
  tasks:'M9 5h12M9 12h12M9 19h12M2 5l1.5 1.5 3-3M2 12l1.5 1.5 3-3M3.5 19h1',
  book:'M12 6Q7 2 2 4v15q5-2 10 1 5-3 10-1V4q-5-2-10 2v14',
  chat:'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-5 4ZM7 8h10m-10 5h7',
  users:'M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 20v-1c0-5 14-5 14 0v1M17 5a3.5 3.5 0 0 1 0 6.3M19 15q3 1 3 4v1',
  network:'M14.7 5a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 0 1 5.4 0Zm-7 13a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 0 1 5.4 0Zm14 0a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 0 1 5.4 0ZM12 8v3M5 15v-2q0-2 2-2h10q2 0 2 2v2',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon:'M20.8 14.2A9.2 9.2 0 0 1 9.8 3a9.3 9.3 0 1 0 11 11.2Z',
  panel:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM15 4v16',
  down:'m6 9 6 6 6-6', arrow:'M4 12h15m-6-6 6 6-6 6',
  search:'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5',
  filter:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  follow:'M12 4v16M5 13l7 7 7-7',
  live:'M9 15a4.3 4.3 0 0 1 0-6m6 0a4.3 4.3 0 0 1 0 6M5.5 18.5a9 9 0 0 1 0-13m13 0a9 9 0 0 1 0 13M12 12v.1',
  play:'M6.5 4v16l13-8z', pause:'M8 5v14m8-14v14', back:'M18 5 8 12l10 7ZM5 5v14', next:'M6 5l10 7-10 7ZM19 5v14',
  close:'M6 6l12 12M6 18 18 6', expand:'M14 4h6v6m0-6-6 6M4 14v6h6m-6 0 6-6',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3.5 2',
  flag:'M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0',
  copy:'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 15a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 1',
  clip:'m8 13.7 7.5-7.5a3 3 0 0 1 4.3 4.3L10 20.3a5 5 0 0 1-7.1-7.1L13 3m4 6-9 9a1.8 1.8 0 1 1-2.5-2.5L14 7',
  folder:'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  circle:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  working:'M12 3a9 9 0 1 0 9 9M16.5 4.2l.1.1m3 3.1.1.1M12 8v4l3 1.7',
  done:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-13 0 3 3 5-6',
  blocked:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v6m0 3v.1'
}
function icon(name) {
  const node=svg('svg',{class:'ico',viewBox:'0 0 24 24','aria-hidden':true})
  node.append(svg('path',{d:paths[name]}))
  return node
}
function hint(node, title) {
  node.title=title
  node.setAttribute('aria-label',title)
  return node
}
for(const item of document.querySelectorAll('[data-icon]')) item.replaceWith(icon(item.dataset.icon))

// Use the same portrait in the feed, lists and graph for each member.
const faces=new Map([['coordinator',0],['verifier',6]])
const workerFaces=[1,2,4,3,5]
const roleFaces={design:3,engineer:4,test:2,research:5,analysis:5,integration:1,verifier:6}
const expressions={question:5,pause:7,idle:7,stop:8,reopen:8}
const reactions={pass:'yes',finish:'yes',block:'no',changes:'no',failure:'no'}
const names=new Map([['all','全体成员'],['workers','全体执行成员'],['coordinator','主控'],['verifier','复核员']])
const label=name=>names.get(name) || name
const app=window.swarmApp
const asset=file=>window.swarmAssets?.[file] || './'+file
const sheet=new Image()
sheet.src=asset('portraits.png')
const atlasReady=sheet.decode().then(()=>true,()=>false)

// Render at display resolution so the tiny faces retain clean linework.
const portraitSizes=new ResizeObserver(async entries=>{
  if(!await atlasReady) {
    for(const {target} of entries) {
      portraitSizes.unobserve(target)
      const fallback=icon('users')
      fallback.classList.add('avatar')
      if(target.id) fallback.id=target.id
      target.replaceWith(fallback)
    }
    return
  }
  const w=sheet.naturalWidth/3,h=sheet.naturalHeight/3
  const widths=entries.map(({target,contentRect})=>{
    // Oversample fractional display scales and nodes transformed by the SVG viewBox.
    const graph=target.parentElement?.ownerSVGElement
    const width=graph ? target.getBoundingClientRect().width : contentRect.width
    const factor=graph || !Number.isInteger(devicePixelRatio) ? 1.5 : 1
    return Math.round(width*devicePixelRatio*factor)
  })
  entries.forEach(({target:img},i)=>{
    if(!img.isConnected || !widths[i]) return
    const tile=Number(img.dataset.face)
    img.width=img.height=Math.min(widths[i],Math.max(w,h))
    const ctx=img.getContext('2d')
    ctx.imageSmoothingQuality='high'
    const scale=img.width/Math.max(w,h)
    const left=(tile%3)*w
    ctx.drawImage(sheet,left,Math.floor(tile/3)*h,w,h,
      (img.width-w*scale)/2,(img.height-h*scale)/2,w*scale,h*scale)
  })
})
$('mascot').dataset.face=faces.get('coordinator')
portraitSizes.observe($('mascot'))
function identities() {
  const totals=new Map(), seen=new Map()
  let index=0,changed=false
  const title=m=>m.label || (m.role==='verifier'?'复核员':m.name)
  for(const m of data.members) totals.set(title(m),(totals.get(title(m))||0)+1)
  for(const m of data.members) {
    const base=title(m)
    let n=(seen.get(base)||0)+1
    while(totals.has(base+' '+n)) n++
    seen.set(base,n)
    const display=totals.get(base)>1?base+' '+n:base
    // Keep the Z hair clip readable. Repeated roles use the numbered label.
    const face=m.role==='verifier'?6:roleFaces[m.specialty] || workerFaces[index++%workerFaces.length]
    if(names.has(m.name) && (label(m.name)!==display || faces.get(m.name)!==face)) changed=true
    names.set(m.name,display)
    faces.set(m.name,face)
  }
  return changed
}
function avatar(name,event) {
  // Keep submissions neutral until a reviewer has actually passed them.
  if(Object.hasOwn(reactions,event)) {
    const img=el('img','avatar reaction')
    img.alt=''
    img.src=asset(reactions[event]+'.png')
    return img
  }
  const img=el('canvas','avatar')
  img.setAttribute('aria-hidden','true')
  img.dataset.face=expressions[event] ?? faces.get(name) ?? 0
  portraitSizes.observe(img)
  return img
}

// Read the same artwork as the feed, at a size that works in a narrow sidebar.
const album=$('stickers')
const pictures=[['复核通过','pass'],['退回修改','changes'],['主控',0],['集成',1],['测试',2],['设计',3],
  ['开发',4],['调研',5],['独立复核',6],['休息',7],['停止 · 重新分配',8]]
let currentPicture=0
function picture(i) {
  const kind=pictures[i][1]
  if(typeof kind==='string') return avatar('',kind)
  const img=avatar('coordinator')
  img.dataset.face=kind
  return img
}
function showPicture(i) {
  currentPicture=(i+pictures.length)%pictures.length
  $('sticker-name').textContent=pictures[currentPicture][0]
  $('sticker-preview').replaceChildren(picture(currentPicture))
  Array.from($('sticker-choices').children).forEach((btn,n)=>btn.setAttribute('aria-pressed',String(currentPicture===n)))
}
$('show-stickers').onclick=()=>{
  if(!$('sticker-choices').childElementCount) pictures.forEach(([name],i)=>{
    const btn=el('button')
    btn.setAttribute('aria-label',name)
    btn.append(picture(i))
    btn.onclick=()=>showPicture(i)
    $('sticker-choices').append(btn)
  })
  album.showModal()
  showPicture(currentPicture)
}
$('hide-stickers').onclick=()=>album.close()
album.onkeydown=e=>{
  if(e.key!=='ArrowLeft' && e.key!=='ArrowRight') return
  e.preventDefault()
  showPicture(currentPicture+(e.key==='ArrowLeft'?-1:1))
  $('sticker-choices').children[currentPicture].focus()
}

const kinds = {
  start:'目标',assign:'分工',replace:'接替',join:'已加入',progress:'进展',block:'受阻',submit:'已提交',
  pass:'复核通过',changes:'需修改',transfer:'交接',pause:'暂停',resume:'继续',stop:'停止',finish:'完成',
  reopen:'重新分配',retire:'退出',checkpoint:'检查点',fact:'事实',lead:'线索',hypothesis:'假设',
  question:'提问',decision:'决定',handoff:'交接',message:'消息',failure:'失败记录',reference:'参考资料',
  create:'新建任务',claim:'领取任务',reassign:'改派',idle:'空闲'
}
const topics=['fact','decision','lead','hypothesis','failure','reference']
const profiles={frontend:'前端任务',backend:'后端任务',research:'调研',bugfix:'故障修复',refactor:'重构',general:'本次任务'}
for(const kind of topics) $('topic').append(new Option(kinds[kind],kind))
const states={invited:'待认领',working:'进行中',waiting:'等待中',blocked:'受阻',submitted:'已提交',passed:'已通过',
  retired:'已退出',running:'进行中',paused:'已暂停',finished:'已完成',stopped:'已停止',ready:'可领取',idle:'空闲'}
const taskStates={...states,submitted:'待复核',passed:'复核通过',retired:'已撤销'}
const statusIcons={running:'live',working:'working',passed:'done',submitted:'clock',finished:'done',
  waiting:'clock',paused:'pause',blocked:'blocked',stopped:'blocked',retired:'close'}
const timeFormat=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const shortTime = time => timeFormat.format(time)
const fullTime = time => new Date(time).toLocaleString('zh-CN',{hour12:false})
const stream=[], expanded=new Set(), opened=new Set()
const bySeq=new Map()
const corrections=new Map()
const taskMessages=new Set()
let tasksById=new Map()
let data,selected='board',following=true,live=true,cursor=0,playback=null,unread=0,offline=''
const listMembers=()=>[{name:'coordinator',role:'coordinator',state:data.state,brief:''},...data.members]
const closed=()=>['finished','stopped'].includes(data?.state)
let toast
async function copy(text) {
  try { await navigator.clipboard.writeText(text); $('notice').textContent='已复制' }
  catch { $('notice').textContent='复制失败，请手动复制' }
  clearTimeout(toast)
  toast=setTimeout(()=>$('notice').textContent='',1800)
}
function appendText(target, text, query='') {
  if(!query) { target.append(text); return }
  const haystack=text.toLowerCase()
  let i=0, at
  while((at=haystack.indexOf(query,i))!==-1) {
    target.append(text.slice(i,at),el('mark','',text.slice(at,at+query.length)))
    i=at+query.length
  }
  target.append(text.slice(i))
}
function paragraph(text,query) {
  const node=el('p','message')
  if(query?.includes('\x60') && text.toLowerCase().includes(query)) {
    appendText(node,text,query)
    return node
  }
  for(const [i,part] of text.split(/\x60([^\x60\n]+)\x60/g).entries()) {
    const span=i%2 ? el('code') : node
    appendText(span,part,query)
    if(span!==node) node.append(span)
  }
  return node
}
function holdReading(node) {
  if(node.closest('#current')) {
    pause()
    live=false
    syncPlayback()
  }
}
function details(item,key,query='') {
  const row=el('div','metadata')
  const areas=[
    ['evidence','clip','证据',item.evidence],
    ['artifacts','folder','交付文件',item.artifacts],
    ['tasks','tasks','复核任务',item.task?null:item.tasks],
    ['fix','blocked','需修改',item.task?null:item.fix],
    ['files','folder','可写范围',item.files],
    ['needs','network','依赖',item.needs]
  ]
  const lists=[]
  for(const [id,glyph,title,values] of areas) {
    if(!values?.length) continue
    const ref=key+'-'+id
    const btn=el('button')
    btn.append(icon(glyph),title+' '+values.length)
    const list=el('div','list')
    list.id=ref
    btn.setAttribute('aria-controls',ref)
    for(const v of values) {
      const line=el('div')
      appendText(line,v,query)
      list.append(line)
    }
    function show(yes) {
      list.hidden=!yes
      btn.setAttribute('aria-expanded',String(yes))
    }
    show(opened.has(ref) || !!query && !!list.querySelector('mark'))
    btn.onclick=()=>{
      holdReading(row)
      if(list.hidden) opened.add(ref)
      else opened.delete(ref)
      show(list.hidden)
      if(!list.hidden) reveal(list,row)
      refreshFollow()
    }
    row.append(btn)
    lists.push(list)
  }
  row.append(...lists)
  return row
}
function reveal(node,anchor) {
  const area=node.closest('#feed,#current,#people,.records')
  if(!area) return
  const available=area.getBoundingClientRect()
  const extra=node.getBoundingClientRect().bottom-available.bottom+12
  if(extra>0) {
    const preventCutoff=anchor.getBoundingClientRect().top-available.top-8
    area.scrollTop+=Math.min(extra,Math.max(0,preventCutoff))
  }
}
function memberName(name,query='') {
  const node=el('strong')
  appendText(node,label(name),query)
  if(name!==label(name)) node.title=name
  return node
}
function stamp(at,seq) {
  const time=el('time','',shortTime(at))
  time.dateTime=new Date(at).toISOString()
  time.title=fullTime(at)+(seq?'   #'+seq:'')
  return time
}
function expandable(row,body,actions,text,key,query='') {
  const para=paragraph(text,query)
  const more=el('button','text-btn more')
  more.hidden=true
  function show(yes) {
    row.classList.toggle('is-open',yes)
    more.replaceChildren(yes?'收起':'展开',icon('down'))
    more.setAttribute('aria-expanded',String(yes))
  }
  show(expanded.has(key) || !!query && !!para.querySelector('mark'))
  more.onclick=()=>{
    holdReading(row)
    const yes=!row.classList.contains('is-open')
    if(yes) expanded.add(key)
    else expanded.delete(key)
    show(yes)
    if(yes) reveal(row,row)
    else if(row.getBoundingClientRect().top<row.parentElement.getBoundingClientRect().top)
      row.scrollIntoView({block:'start'})
    refreshFollow()
  }
  actions.prepend(more)
  body.append(para)
}
function sourceLink(seq,title) {
  const button=el('button','inline-link',title+' #'+seq)
  button.onclick=()=>openPost(seq)
  return button
}
function corrected(row,seq) {
  row.classList.add('superseded')
  row.querySelector('.byline').append(sourceLink(seq,'已更正，见'))
}
function message(post,tag='li',query='',note=false) {
  const entry=el(tag,'entry')
  entry.dataset.seq=post.seq
  entry.dataset.key=post.seq
  entry.tabIndex=-1
  const body=el('div','bubble')
  const line=el('div','byline')
  const compact=['join','transfer','claim'].includes(post.kind)
  const kind=kinds[post.kind] || post.kind
  const implicit=['join','progress','block','submit','pass','changes'].includes(post.kind)
  line.append(memberName(post.from,query))
  const recipients=post.to.filter(name=>name!==post.from)
  if(!note && recipients.length && !recipients.includes('all') && !compact) {
    const targetNames=recipients.map(label).join('、')
    const target=el('span','targets')
    const defaultRecipient=implicit && recipients.length===1 && recipients[0]==='coordinator'
    if(defaultRecipient && !(query && [targetNames,...recipients].some(n=>n.includes(query)))) target.classList.add('sr-only')
    target.append(icon('arrow'),el('span','sr-only','发给'))
    const group=recipients.length>2
    const names=el(group?'button':'span')
    if(group) {
      const show=on=>{
        names.setAttribute('aria-expanded',String(on))
        names.replaceChildren()
        if(on) appendText(names,targetNames,query)
        else names.textContent=recipients.length+' 人'
        names.append(icon('down'))
      }
      show(!!query && targetNames.toLowerCase().includes(query))
      names.onclick=()=>{
        holdReading(names)
        show(names.getAttribute('aria-expanded')!=='true')
        refreshFollow()
      }
    } else appendText(names,targetNames,query)
    target.append(names)
    line.append(target)
  }
  if(compact) {
    entry.classList.add('event')
    line.append(el('span','',post.kind==='transfer'?'已接手协调':kind))
  } else if(!['message','progress'].includes(post.kind) || query && kind.includes(query)) {
    const kindLabel=el('span','kind')
    kindLabel.dataset.kind=post.kind
    if(post.kind==='submit') kindLabel.append(icon('clock'))
    if(['pass','finish'].includes(post.kind)) kindLabel.append(icon('done'))
    appendText(kindLabel,kind,query)
    line.append(kindLabel)
  }
  const duplicate=post.task && (label(post.from)===post.task || !note && recipients.some(name=>label(name)===post.task))
  if(post.task && tasksById.has(post.task) && !duplicate) {
    const link=el('button','inline-link task-link')
    appendText(link,post.task,query)
    if(post.revision>1) link.append(' 第 '+post.revision+' 版')
    link.onclick=()=>openTask(post.task)
    line.append(link)
  } else if(duplicate && post.revision>1) {
    line.append(el('span','revision','第 '+post.revision+' 版'))
  } else if(!post.task && post.round && ['pass','changes'].includes(post.kind)) {
    line.append(el('span','kind','第 '+post.round+' 轮'))
  }
  line.append(stamp(post.at,post.seq))
  if(note) line.append(sourceLink(post.seq,'原消息'))
  const copyBtn=hint(el('button','copy icon-btn'),'复制消息 #'+post.seq)
  copyBtn.append(icon('copy'))
  copyBtn.onclick=()=>copy([post.text,...(post.evidence || [])].join('\n'))
  body.append(line)
  if(!compact) {
    const key=(note?'note':tag==='li'?'msg':'step')+post.seq
    const actions=details(post,key,query)
    expandable(entry,body,actions,post.text,key,query)
    if(post.tags?.length || post.supersedes) {
      const context=el('div','references')
      for(const tag of post.tags || []) {
        const filter=el('button','inline-link')
        appendText(filter,'#'+tag,query)
        filter.onclick=()=>findTag(tag)
        context.append(filter)
      }
      if(post.supersedes) context.append(sourceLink(post.supersedes,'更正了'))
      body.append(context)
    }
    body.append(actions)
  }
  entry.append(avatar(post.from,post.kind),body,copyBtn)
  // Historical playback must not reveal a correction made in a later frame.
  if((note || tag==='li') && corrections.has(post.seq)) corrected(entry,corrections.get(post.seq))
  return entry
}
function measure(parent,rows=parent.querySelectorAll('.entry,.person,.work-item')) {
  const checks=[]
  for(const node of rows) {
    const p=node.querySelector('.bubble > .message')
    if(!p) continue
    const limit=parseInt(getComputedStyle(p).getPropertyValue('--lines'))
    const height=node.classList.contains('is-open')?limit*parseFloat(getComputedStyle(p).lineHeight):p.clientHeight
    checks.push([node.querySelector('.more'),p.scrollHeight>height+2])
  }
  for(const [btn,needed] of checks) btn.hidden=!needed
}
const feed=$('feed')
// Fit whole rows where a small adjustment to the gaps is enough. Leave the
// rhythm untouched while reading history, even when new messages arrive.
function alignTail() {
  feed.style.removeProperty('--spacing')
  // Keep the top gap smaller than the padding under a compact event avatar.
  const space=feed.clientHeight-parseFloat(getComputedStyle(feed).paddingBottom)-4
  let total=0,count=0,best=Infinity
  if(space>0 && feed.scrollHeight>feed.clientHeight) {
    for(let item=feed.lastElementChild;item;item=item.previousElementSibling) {
      total+=item.getBoundingClientRect().height
      if(!item.classList.contains('event')) count++
      if(count) {
        const gap=(space-total)/(2*count)
        if(Math.abs(gap)<Math.abs(best)) best=gap
      }
      if(total>=space) break
    }
  }
  const complete=Math.abs(best)<=6
  if(complete) feed.style.setProperty('--spacing',best+'px')
  feed.classList.toggle('aligned',complete)
}
function updateFollow(){
  $('follow').hidden=following || !feed.childElementCount
  const button=$('new-posts')
  const text=unread ? unread+' 条新消息' : '回到最新消息'
  if(button.getAttribute('aria-label')!==text) {
    hint(button,text)
    button.replaceChildren(icon('follow'))
    if(unread) button.append(text)
  }
  button.classList.toggle('unread',!!unread)
  feed.classList.toggle('scrolled',feed.scrollTop>8 && !(following && feed.classList.contains('aligned')))
}
function refreshFollow(){
  if(selected!=='board' || !feed.clientHeight) return
  following=feed.scrollHeight-feed.clientHeight-feed.scrollTop<6
  if(following) unread=0
  updateFollow()
}
function jumpLatest(){
  following=true
  unread=0
  if(selected==='board') {
    alignTail()
    feed.scrollTop=feed.scrollHeight
  }
  updateFollow()
}
function feedAnchor(){
  if(following || !feed.clientHeight) return null
  const start=feed.getBoundingClientRect().top
  for(const node of feed.children){
    const rect=node.getBoundingClientRect()
    if(rect.bottom>start) return {seq:node.dataset.seq,offset:rect.top-start}
  }
}
function restorePosition(anchor){
  if(anchor) {
    const node=feed.querySelector('[data-seq="'+anchor.seq+'"]')
    if(node) feed.scrollTop+=node.getBoundingClientRect().top-feed.getBoundingClientRect().top-anchor.offset
  }
  refreshFollow()
}
function matches(post,q,member) {
  if(member) {
    const [from,to]=member.split('>')
    if(to) {
      if(post.from!==from || to!=='*' && !post.to.includes(to)) return false
    } else if(member!==post.from && !post.to.includes(member) && !post.to.includes('all') && !post.addressed?.includes(member)) return false
  }
  if(q.startsWith('任务 #')) return post.task===q.slice(4) || post.tasks?.includes(q.slice(4))
  return !q || [post.text,post.from,label(post.from),kinds[post.kind],post.task,...post.tasks||[],...(post.tags||[]).map(t=>'#'+t),...post.to,...post.to.map(label),
    ...post.evidence||[],...post.files||[],...post.artifacts||[],...post.needs||[]].some(t=>t?.toLowerCase().includes(q))
}
let unfilteredAnchor
const collection=()=>selected==='tasks' || selected==='knowledge'
const searches=new Map()
function switchSearch(next) {
  const before=collection()?selected:'board'
  const after=next==='tasks'||next==='knowledge'?next:'board'
  if(after===before) return
  searches.set(before,{query:$('query').value,member:$('filter').value})
  const saved=searches.get(after)
  $('query').value=saved?.query || ''
  $('filter').value=saved?.member || ''
  const link=$('filter').querySelector('[data-link]')
  if(link) link.hidden=after!=='board'
}
function searchState(count,filtered,subject,unit) {
  const member=$('filter').value
  document.querySelector('.search').classList.toggle('active',filtered)
  $('clear').hidden=!$('query').value
  $('query').placeholder=member?'搜索':'搜索'+subject
  $('query').setAttribute('aria-label','搜索'+subject+'或成员')
  $('unfilter').hidden=!member
  $('matches').hidden=!filtered
  $('matches').textContent=filtered?count+' '+unit:''
  document.querySelector('.picker').classList.toggle('filtered',!!member)
  for(const btn of document.querySelectorAll('[data-member]')) btn.setAttribute('aria-pressed',String(btn.dataset.member===member))
}
function renderFeed(added,reset=false) {
  const q=$('query').value.trim().toLowerCase(), member=$('filter').value
  const filtered=!!(member||q)
  const search=document.querySelector('.search')
  const clearing=!filtered && search.classList.contains('active')
  if(filtered && !search.classList.contains('active')) unfilteredAnchor=feedAnchor()
  const items=(added || stream).filter(p=>matches(p,q,member))
  const entries=items.map(p=>message(p,'li',q))
  if(added) {
    for(const p of added) if(p.supersedes) {
      const original=feed.querySelector('[data-seq="'+p.supersedes+'"]')
      if(original) corrected(original,p.seq)
    }
    feed.append(...entries)
  } else feed.replaceChildren(...entries)
  if(selected==='board') measure(feed,entries)
  $('empty').hidden=feed.childElementCount!==0
  searchState(feed.childElementCount,filtered,'消息和文件','条')
  if(added && !following) unread+=items.length
  if(reset) unread=0
  if(clearing && unfilteredAnchor) restorePosition(unfilteredAnchor)
  else if(following || reset) jumpLatest()
  else updateFollow()
  if(q && reset && feed.lastElementChild) {
    const hit=feed.lastElementChild.querySelector('mark')
    if(hit && hit.getBoundingClientRect().top<feed.getBoundingClientRect().top)
      hit.scrollIntoView({block:'center'})
  }
}
function searchInput(){
  if(collection()) return renderCollection(true)
  if(selected!=='board') selectView('board')
  renderFeed(null,true)
}
function filterMember(name) {
  const filter=$('filter')
  const next=selected==='board' && filter.value===name ? '' : name
  if(narrow.matches) panel(false)
  if(selected!=='board') {
    selectView('board')
    $('query').value=''
  }
  filter.querySelector('[data-link]')?.remove()
  if(next.includes('>')){
    const [from,to]=next.split('>')
    const title=to==='*' ? label(from)+' 发出' : label(from)+' → '+label(to)
    const option=new Option(title,next)
    option.dataset.link='true'
    filter.append(option)
  }
  filter.value=next
  searchInput()
  if(!$('side').contains(document.activeElement)) feed.focus({preventScroll:true})
}
function status(m,labels=states) {
  const node=el('span','state '+m.state)
  node.append(icon(statusIcons[m.state]||'circle'),labels[m.state]||m.state)
  return node
}
function filterOptions(changed) {
  const filter=$('filter')
  const current=filter.value
  if(changed || filter.options.length-filter.querySelectorAll('[data-link]').length!==data.members.length+2) {
    const link=filter.querySelector('[data-link]')
    filter.replaceChildren(new Option('全部成员',''),...listMembers().map(m=>new Option(label(m.name),m.name)))
    if(link) filter.append(link)
    filter.value=current
  }
}
function replaceRows(root,rows) {
  const active=document.activeElement
  const row=root.contains(active) && active.closest('[data-key]')
  const control=active.getAttribute('aria-controls')
  const top=root.scrollTop
  const first=root===$('notes') && top>0 && root.firstElementChild?.dataset.key
  root.replaceChildren(...rows)
  // A disclosure starts hidden. Measure the new rows before restoring focus
  // so the next key press acts on the same control, even after a live update.
  if(root===$('people') || root.classList.contains('records')) measure(root)
  root.scrollTop=top
  if(first) root.scrollTop+=rows.find(item=>item.dataset.key===first)?.offsetTop || 0
  if(!row) return
  const target=rows.find(item=>item.dataset.key===row.dataset.key)
  let button=target
  if(active!==row && target) {
    const buttons=[...target.querySelectorAll('button:not([hidden])')]
    button=buttons.find(b=>control?b.getAttribute('aria-controls')===control:
      b.className===active.className && b.textContent===active.textContent) || target
  }
  if(button && !button.disabled) {
    button.focus({preventScroll:true})
    if(button.matches(':focus-visible')) button.scrollIntoView({block:'nearest',inline:'nearest'})
  } else if(root===$('roster')){
    ($('shade').hidden?$('panel-toggle'):$('panel-close')).focus({preventScroll:true})
  }
}
function renderMembers() {
  const activity=selected==='members'
  const roster=$('roster')
  const totals=new Map()
  let coordinatorPost
  for(const p of stream) {
    totals.set(p.from,(totals.get(p.from)||0)+1)
    if(p.from==='coordinator' && !['start','assign','replace','transfer'].includes(p.kind)) coordinatorPost=p
  }
  // A reopened task loses its prior result. The immutable feed is not a source
  // of current assignments, even if the last message is a submission.
  const members=listMembers().map(m=>{
    if(m.role==='coordinator') {
      const task=tasksById.get(coordinatorPost?.task)
      if(task?.assignee===m.name && task.state!=='retired')
        return {...m,summary:task.summary || task.brief,updated:task.updated}
      return {...m,summary:coordinatorPost?.text,updated:coordinatorPost?.at}
    }
    if(m.role!=='worker' || !data.tasks) return m
    // A worker remains "submitted" in the protocol after their tasks pass.
    const assigned=data.tasks.filter(t=>t.assignee===m.name && t.state!=='retired')
    if(m.state==='submitted')
      return assigned.length && assigned.every(t=>t.state==='passed') ? {...m,state:'passed'} : m
    const state=m.state==='invited'?'waiting':m.state
    const current=assigned.filter(t=>t.state===state)
      .sort((a,b)=>b.updated-a.updated)[0]
    return {...m,summary:current?.summary || current?.brief,updated:current?.updated || m.updated,
      evidence:current?.evidence,artifacts:current?.artifacts}
  })
  const max=Math.max(1,...totals.values())
  const group=activity ? [...members].sort((a,b)=>(totals.get(b.name)||0)-(totals.get(a.name)||0))
    : members.filter(m=>m.role!=='coordinator' && m.state!=='retired')
  $('aside-title').textContent=activity?'发言记录':'成员分工'
  $('aside-title').classList.toggle('sr-only',!activity)
  const rows=group.map(m=>{
    const btn=el('button','item')
    btn.dataset.member=m.name
    btn.dataset.key=m.name
    btn.setAttribute('aria-pressed',String(!activity && m.name===$('filter').value))
    btn.append(avatar(m.name),el('span','member-name',label(m.name)))
    if(activity) {
      const bar=el('progress','volume')
      bar.max=max
      bar.value=totals.get(m.name)||0
      bar.setAttribute('aria-hidden','true')
      btn.append(el('span','total',bar.value+' 条'),bar)
      btn.disabled=bar.value===0
      btn.onclick=()=>filterMember(m.name+'>*')
      btn.setAttribute('aria-label',label(m.name)+' 发出的 '+bar.value+' 条消息')
    }else{
      const summary=m.summary || m.brief
      btn.append(status(m),el('small','',summary))
      btn.onclick=()=>{
        if(!collection()) return filterMember(m.name)
        if(narrow.matches) panel(false)
        $('filter').value=$('filter').value===m.name?'':m.name
        searchInput()
      }
      btn.title=summary
    }
    return btn
  })
  replaceRows(roster,rows)
  if(!activity) return
  replaceRows($('people'),members.map(m=>{
    const node=el('article','person')
    node.tabIndex=-1
    node.dataset.key=m.name
    const head=el('div','person-heading')
    const jump=hint(el('button','icon-btn'),'查看 '+label(m.name)+' 的消息')
    jump.append(icon('chat'))
    jump.onclick=()=>filterMember(m.name)
    head.append(memberName(m.name))
    if(m.name!==label(m.name) && m.role==='worker') head.append(el('span','alias','@'+m.name))
    if(m.role!=='coordinator') head.append(status(m))
    if(m.updated) head.append(stamp(m.updated))
    const body=el('div','bubble')
    const summary=m.summary
    const text=summary || m.brief
    body.append(head)
    const info=details(m,'member-'+m.name)
    if(m.brief && summary && summary!==m.brief) {
      const show=el('button')
      const task=paragraph(m.brief)
      task.id='brief-'+m.name
      task.classList.add('brief')
      show.append(icon('flag'),'分工')
      show.setAttribute('aria-controls',task.id)
      const toggle=on=>{
        task.hidden=!on
        show.setAttribute('aria-expanded',String(on))
        if(on) opened.add(task.id)
        else opened.delete(task.id)
      }
      toggle(opened.has(task.id))
      show.onclick=()=>{toggle(task.hidden);if(!task.hidden) reveal(task,show)}
      info.prepend(show)
      info.append(task)
    }
    if(text) expandable(node,body,info,text,'person-'+m.name)
    body.append(info)
    node.append(avatar(m.name),body,jump)
    return node
  }))
}
function goTo(view,query='') {
  selectView(view)
  $('query').value=query
  $('filter').value=''
  if(view==='tasks') $('task-status').value=''
  if(view==='knowledge') $('topic').value=''
  searchInput()
}
function revealRow(parent,key) {
  const row=[...parent.children].find(node=>node.dataset.key===String(key))
  if(!row) return
  row.focus({preventScroll:true})
  row.scrollIntoView({block:'center'})
  refreshFollow()
}
function openPost(seq) {
  goTo('board')
  revealRow(feed,seq)
}
function openTask(id) {
  goTo('tasks')
  revealRow($('pool'),id)
}
function findTag(tag) {
  goTo(selected==='knowledge'?'knowledge':'board','#'+tag)
  $('query').focus()
}
function taskRow(t,q) {
  const row=el('article','work-item')
  row.tabIndex=-1
  row.dataset.key=t.id
  const body=el('div','bubble')
  const head=el('div','person-heading')
  const id=el('span','task-id')
  appendText(id,t.id,q)
  const owner=t.assignee?memberName(t.assignee,q):el('strong','','未分配')
  head.append(owner,status(t,taskStates))
  if(label(t.assignee)!==t.id) head.append(id)
  if(t.revision>1) head.append(el('span','revision','第 '+t.revision+' 版'))
  if(t.updated) head.append(stamp(t.updated))
  body.append(head)
  const info=details(t,'task-'+t.id,q)
  if(t.summary && t.summary!==t.brief) {
    const description=el('p','assignment')
    appendText(description,t.brief,q)
    body.append(description)
  }
  expandable(row,body,info,t.summary || t.brief,'task-'+t.id,q)
  body.append(info)
  const result=t.state==='passed'?'pass':t.state==='blocked'?'block':null
  const face=t.assignee?avatar(t.assignee,result):el('span','unassigned')
  if(!t.assignee) face.append(icon('users'))
  row.append(face,body)
  if(taskMessages.has(t.id)) {
    const jump=hint(el('button','icon-btn'),'查看任务 '+t.id+' 的消息')
    jump.append(icon('chat'))
    jump.onclick=()=>{goTo('board','任务 #'+t.id);feed.focus({preventScroll:true})}
    row.append(jump)
  }
  return row
}
function taskRows(q,member,state) {
  const plan=data.plan
  $('capacity').textContent=plan?.slots?'并行上限 '+plan.slots+' 人（含主控）':''
  return data.tasks.filter(t=>(!state || t.state===state) && (!member || t.assignee===member)
    && (!q || [t.id,t.brief,t.summary,t.assignee,label(t.assignee),taskStates[t.state],
      ...t.files,...t.needs,...t.artifacts||[],...t.evidence||[]].some(v=>v?.toLowerCase().includes(q))))
    .map(t=>taskRow(t,q))
}
function noteRows(q,member,kind) {
  $('history-toggle').hidden=!corrections.size
  const all=$('history').checked
  const notes=all ? stream.filter(p=>topics.includes(p.kind)) : data.knowledge
  const rows=[]
  for(const note of notes) {
    const p={...bySeq.get(note.seq),...note}
    if((kind && p.kind!==kind) || (member && p.from!==member) || !matches(p,q,'')) continue
    rows.push(message(p,'article',q,true))
  }
  return rows.reverse()
}
function renderCollection(reset=false) {
  const tasks=selected==='tasks'
  const root=tasks?$('pool'):$('notes')
  const choice=tasks?$('task-status'):$('topic')
  const member=$('filter').value,q=$('query').value.trim().toLowerCase()
  const rows=(tasks?taskRows:noteRows)(q,member,choice.value)
  const filtered=!!(q||member||choice.value)
  searchState(rows.length,filtered,tasks?'任务和文件':'知识和标签',tasks?'项':'条')
  if(!rows.length) {
    const empty=el('div','empty')
    empty.append(icon(filtered?'search':tasks?'tasks':'book'),el('p','',filtered?
      '没有符合条件的'+(tasks?'任务':'知识条目'):tasks?'还没有任务':'还没有知识条目'))
    if(filtered) {
      const reset=el('button','text-btn','清除筛选')
      reset.onclick=()=>clearSearch(true)
      empty.append(reset)
    }
    rows.push(empty)
  }
  replaceRows(root,rows)
  if(reset) root.scrollTop=0
}
$('task-status').onchange=$('topic').onchange=$('history').onchange=()=>renderCollection(true)

function warning(msg,offline=false){
  $('warning').hidden=!msg
  $('warning').querySelector('span').textContent=msg
  $('retry').hidden=!offline
}
function phase() {
  const ready=data.total>0 && data.total===data.submitted
  const reviewing=data.members.some(m=>m.role==='verifier' && m.state==='working')
  const pendingReview=data.submitted-(data.reviewed||0)
  const name=data.state!=='running' ? states[data.state] : data.verified?'复核通过':reviewing?'复核中':
    ready || data.attention?.startsWith('Dispatch')?'等待复核':data.total?'任务进度':'等待分工'
  const phase=$('phase')
  phase.className=data.verified?'verified':data.state
  phase.textContent=name
  $('progress').hidden=$('count').hidden=!data.total
  $('progress').max=Math.max(1,data.total)
  $('progress').value=data.submitted
  $('count').replaceChildren('已提交 ',el('strong','',data.submitted+' / '+data.total))
  $('review-count').hidden=data.reviewed===undefined || !data.submitted || data.verified
  $('review-count').textContent=[data.reviewed?'复核通过 '+data.reviewed+' 项':'',pendingReview?'待复核 '+pendingReview+' 项':''].filter(Boolean).join('，')
  const plan=data.plan
  $('suggestion').hidden=data.state!=='running' || !!data.members.length || !plan?.workers?.length
  if(!$('suggestion').hidden)
    $('suggestion').textContent=profiles[plan.profile]+'建议由'+plan.workers.map(w=>w.label).join('、')+'负责。'
  const recipients=(data.pending || []).map(r=>label(r.name)+' '+r.count+' 条')
  if(data.unread) recipients.unshift((label(data.you) || '当前会话')+' '+data.unread+' 条')
  $('pending').hidden=closed() || !recipients.length
  $('recipients').textContent=recipients.join('，')
  const compact=$('compact-progress')
  compact.hidden=!narrow.matches || !data.total
  if(!compact.hidden) {
    const ratio=data.submitted+'/'+data.total
    compact.lastElementChild.textContent=ratio
    $('ring').setAttribute('stroke-dasharray',100*data.submitted/data.total+' 100')
    hint($('panel-toggle'),name+'，已提交 '+ratio+'，查看分工')
  }
  if(offline) return warning(offline,true)
  let msg=data.attention || ''
  if(msg.startsWith('Blocked:')) msg=msg.slice(9).split(', ').map(id=>tasksById.has(id)?'任务 '+id:label(id)).join('、')+' 受阻'
  else if(msg.startsWith('No recorded') || msg.startsWith('Dispatch')) msg=''
  warning(msg)
  connection()
}
function connection(){
  const idle=data.attention?.match(/^No recorded progress for (\d+)/)
  const state=$('connection')
  const text=closed()?'已归档':idle?idle[1]+' 分钟未报进度':data.state==='paused'?'已暂停':'实时'
  if(state.textContent!==text) state.textContent=text
  state.className=closed()?'archived':idle?'idle':'online'
  state.title='更新于 '+fullTime(data.updated)
}
let refreshFeed=false
function render(added) {
  $('loading').hidden=true
  $('content').hidden=false
  $('panel-toggle').disabled=false
  document.title=data.title+' · SuperSwarm'
  if($('title').textContent!==data.title) {
    $('title').textContent=data.title
    $('goal').textContent=data.goal
    $('run-id').textContent=data.id
    $('task-time').textContent=fullTime(data.created)+' 创建'
  }
  const checkpoint=data.checkpoint
  $('saved').hidden=!checkpoint || closed() || (selected==='board' && stream.at(-1)?.text===checkpoint)
  $('checkpoint').textContent=checkpoint || ''
  document.querySelector('[data-view=tasks]').hidden=!Array.isArray(data.tasks)
  document.querySelector('[data-view=knowledge]').hidden=!Array.isArray(data.knowledge)
  const changed=identities()
  filterOptions(changed)
  phase()
  if(selected==='board') {
    if(added || refreshFeed || changed || !feed.childElementCount) {
      const anchor=changed || added?.some(p=>p.supersedes)?feedAnchor():null
      renderFeed(refreshFeed || changed?null:added)
      if(anchor) restorePosition(anchor)
      refreshFeed=false
    }
  } else if(added || changed) refreshFeed=true
  if(selected==='graph') drawGraph(!!added && !live)
  else {
    renderMembers()
    if(collection()) renderCollection()
    if(!$('side').hidden) thumbnail()
  }
}
let reading
function selectView(next) {
  if(next===selected || !data) return
  if(selected==='board') reading=feedAnchor()
  pause()
  switchSearch(next)
  selected=next
  for(const btn of document.querySelectorAll('[data-view]')){
    const on=btn.dataset.view===next
    btn.setAttribute('aria-pressed',String(on))
    $(btn.dataset.view).hidden=!on
  }
  $('mini').hidden=next==='graph'
  render()
  if(!collection()) searchState(feed.childElementCount,!!($('query').value || $('filter').value),'消息和文件','条')
  if(selected==='board'){
    measure(feed)
    if(following) jumpLatest()
    else restorePosition(reading)
  }
}

function network(until) {
  const members=new Set(['coordinator']), links=new Map()
  for(let i=0;i<until;i++){
    const p=stream[i]
    members.add(p.from)
    for(const name of p.to){
      if(name==='all'||name==='workers'||name===p.from) continue
      members.add(name)
      const key=p.from+'>'+name
      const line=links.get(key) || {from:p.from,to:name,count:0}
      line.count++
      line.seq=p.seq
      links.set(key,line)
    }
  }
  return {names:[...members],links,last:stream[until-1]}
}
function shorten(title,limit) {
  const letters=Array.from(title)
  if(letters.length<=limit) return title
  const suffix=title.match(/ \d{1,2}$/)?.[0] || ''
  return letters.slice(0,Math.max(1,limit-suffix.length-1)).join('')+'…'+suffix
}
function plot(model,mini) {
  const {names,links,last}=model
  const n=names.length-1
  const wide=!mini && $('canvas').clientWidth>530
  const w=mini?308:wide?700:364
  const dense=n>4 || !wide && links.size>9
  const h=mini ? (n<2?116:n>4?218:188) : n<=4 ? wide?352:300 :
    n<=10 ? (wide?412:n>6?444:360) : 126+Math.ceil(n/2)*92
  const radius=mini?15:wide?23:17
  const figure=svg('svg',{class:'map',viewBox:'0 0 '+w+' '+h,role:mini?'presentation':'group','aria-label':'成员间的定向消息'})
  if(!mini) figure.style.minHeight=Math.round(h*(n>4 ? .86 : .72))+'px'
  const prefix=mini?'mini-':'full-'
  const defs=svg('defs')
  for(const id of ['plain','highlight']){
    const marker=svg('marker',{id:prefix+id,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:7,markerHeight:7,orient:'auto-start-reverse',markerUnits:'userSpaceOnUse'})
    marker.append(svg('path',{d:'M0 0 10 5 0 10Z',class:'arrow '+id}))
    defs.append(marker)
  }
  figure.append(defs)
  const points=new Map()
  const tiers=n<=3
  for(let i=0;i<=n;i++){
    let x=w/2,y=h/2-6
    if(tiers && n) {
      const horizontal=n===1
      const k=n===3 ? .325 : .34
      if(horizontal) x=w*(i ? .75 : .25)
      else if(!i) y=h*(mini ? .285 : .20)
      else {
        x=w*(.5+(i-(n+1)/2)*k)
        y=h*(n===3 && i===2 ? .74 : .62)
      }
    } else if(n===4) {
      if(i) {
        x=w*(i%2 ? .2 : .8)
        y=h*(i>2 ? .73 : .2)
      }
    } else if(n>4 && n<=10 && i) {
      const angle=(i-1)*2*Math.PI/n
      x=w/2+Math.sin(angle)*w*(wide?.37:.33)
      y=h/2-Math.cos(angle)*(h/2-(mini?32:59))
    } else if(n>10) {
      x=!i ? w/2 : w*(i%2?.2:.8)
      y=!i ? 62 : 141+Math.floor((i-1)/2)*92
    }
    const r=radius+(i===0?mini?5:6:0)
    points.set(names[i],{x,y,r})
  }
  const labels=[],used=[]
  for(const line of links.values()){
    const a=points.get(line.from),b=points.get(line.to)
    const reverse=links.get(line.to+'>'+line.from)
    const shared=reverse && (mini || dense)
    if(shared && reverse.seq>line.seq) continue
    const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)
    let bend=mini ? (Math.abs(dx)<10 ? 0 : -Math.sign(dx)*12) : reverse && !shared ? Math.min(len*.22,54) : 0
    // Route conversations between opposite workers around the central node.
    const hub=points.get('coordinator')
    if(n>=4 && a!==hub && b!==hub) {
      const distance=Math.abs((hub.x-a.x)*dy-(hub.y-a.y)*dx)/len
      if(distance<hub.r+9) bend=Math.min(len*.48,hub.r*3.8)
    }
    const cx=(a.x+b.x)/2-dy*bend/len,cy=(a.y+b.y)/2+dx*bend/len
    const dist=Math.hypot(len/2,bend)
    const end=b.r+(mini?4:8)
    const ex=b.x+(cx-b.x)*end/dist,ey=b.y+(cy-b.y)*end/dist
    const start=shared && !mini?a.r+8:0
    const sx=a.x+(cx-a.x)*start/dist,sy=a.y+(cy-a.y)*start/dist
    const recent=line.seq===last.seq
    const arc=svg('path',{d:'M'+sx+' '+sy+' Q'+cx+' '+cy+' '+ex+' '+ey,class:recent?'edge active':'edge',
      'data-from':line.from,'data-to':line.to})
    if(!mini || !reverse) arc.setAttribute('marker-end','url(#'+prefix+(recent?'highlight':'plain')+')')
    if(shared && !mini) arc.setAttribute('marker-start','url(#'+prefix+'plain)')
    if(mini && !recent) arc.setAttribute('stroke-dasharray','4 5')
    const direction=l=>label(l.from)+' → '+label(l.to)+'  '+l.count+' 条'
    arc.append(svg('title',{},direction(line)+(shared?'\n'+direction(reverse):'')))
    figure.append(arc)
    if(!mini && !dense){
      const width=Math.max(21,String(line.count).length*7+11)
      let x,y
      // Slide the count along its curve where reciprocal messages converge.
      for(const t of [.5,.64,.36,.72,.28]){
        const k=1-t
        x=k*k*a.x+2*k*t*cx+t*t*b.x
        y=k*k*a.y+2*k*t*cy+t*t*b.y
        if(used.every(p=>Math.abs(x-p.x)>(p.width+width)/2+4 || Math.abs(y-p.y)>23)
            && [...points.values()].every(p=>Math.hypot(x-p.x,y-p.y)>p.r+18)) break
      }
      used.push({x,y,width})
      labels.push(svg('rect',{x:x-width/2,y:y-10,width,height:20,rx:9,class:'weight-box'+(recent?' highlight':'')}),
        svg('text',{x,y:y+4,class:'weight'},line.count))
    }
  }
  figure.append(...labels)
  for(const [name,{x,y,r}] of points){
    const top=(name==='coordinator' && n>1) || (n>=4 && y<h*.44)
    const active=last.from===name || last.to.includes(name)
    const node=svg('g',{transform:'translate('+x+','+y+')',class:'point'})
    const cap=mini ? n>4?7:8 : dense ? wide?12:8 : wide?16:8
    const title=label(name)
    node.append(svg('title',{},title===name?name:title+' @'+name),svg('circle',{r:r+5,class:active?'node-base halo':'node-base'}))
    const portrait=svg('foreignObject',{x:-r,y:-r,width:2*r,height:2*r,'pointer-events':'none'})
    portrait.append(avatar(name))
    node.append(portrait)
    if(!mini || n<=4 || top) node.append(svg('text',{y:top?-r-10:r+(mini?18:23),class:'map-label'},
      shorten(title,cap)))
    if(!mini){
      node.setAttribute('tabindex',0)
      node.setAttribute('role','button')
      node.setAttribute('aria-label','查看 '+title+' 的消息')
      node.dataset.point=name
      if(dense){
        const emphasize=on=>{
          for(const path of figure.querySelectorAll('.edge')){
            const related=path.dataset.from===name || path.dataset.to===name
            path.classList.toggle('dim',on && !related)
            path.classList.toggle('emphasis',on && related)
          }
        }
        node.onpointerenter=node.onfocus=()=>emphasize(true)
        node.onpointerleave=node.onblur=()=>emphasize(false)
      }
      node.onclick=()=>filterMember(name)
      node.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();filterMember(name)}}
    }
    figure.append(node)
  }
  return figure
}
function thumbnail() {
  const model=network(stream.length)
  $('mini').hidden=!stream.length || model.names.length<2
  if($('mini').hidden) return
  // The overview stays legible on large teams. The full graph includes every member.
  if(model.names.length>7){
    const latest=[...new Set(stream.slice().reverse().flatMap(p=>[p.from,...p.to]))].filter(n=>n!=='all' && n!=='workers' && n!=='coordinator').slice(0,6)
    model.names=['coordinator',...latest]
    for(const [key,l] of model.links) if(!model.names.includes(l.from)||!model.names.includes(l.to)) model.links.delete(key)
  }
  $('thumbnail').replaceChildren(plot(model,true))
}
function syncPlayback(){
  $('step').max=stream.length
  $('step').value=cursor
  $('step').setAttribute('aria-valuetext','第 '+cursor+' 条，共 '+stream.length+' 条')
  $('counter').textContent=cursor+' / '+stream.length
  $('latest').setAttribute('aria-pressed',String(live))
  $('latest').lastElementChild.textContent=closed()?'最新':'实时'
  $('back').disabled=cursor<=1
  $('next').disabled=cursor>=stream.length
  $('play').disabled=stream.length<2
}
function refreshCanvas(model) {
  const point=document.activeElement.dataset?.point
  $('canvas').replaceChildren(plot(model,false))
  if(point) $('canvas').querySelector('[data-point="'+point+'"]')?.focus({preventScroll:true})
}
function drawGraph(keepFrame=false) {
  if(!stream.length) return
  cursor=live?stream.length:Math.max(1,Math.min(stream.length,cursor))
  syncPlayback()
  if(keepFrame) return
  const model=network(cursor)
  refreshCanvas(model)
  $('current').replaceChildren(message(model.last,'article'))
  $('current').scrollTop=0
  measure($('current'))
  const lines=[...model.links.values()].sort((a,b)=>b.count-a.count)
  $('aside-title').textContent='定向消息'
  $('aside-title').classList.toggle('sr-only',!lines.length)
  replaceRows($('roster'),lines.map(l=>{
    const row=el('button','legend'+(l.seq===model.last.seq?' active':''))
    row.dataset.key=l.from+'>'+l.to
    const name=n=>el('span',label(n).length<=4?'short':'',label(n))
    row.append(avatar(l.from),name(l.from),icon('arrow'),name(l.to),el('b','',l.count+' 条'))
    row.setAttribute('aria-label','查看 '+label(l.from)+' 发给 '+label(l.to)+' 的消息')
    row.onclick=()=>filterMember(row.dataset.key)
    return row
  }))
}
function pause(){
  clearInterval(playback)
  playback=null
  $('play').replaceChildren(icon('play'))
  hint($('play'),'回放')
}
function seek(to) {
  pause()
  live=false
  cursor=to
  drawGraph()
}
$('play').onclick=()=>{
  if(playback) return pause()
  if(cursor>=stream.length) cursor=1
  live=false
  drawGraph()
  $('play').replaceChildren(icon('pause'))
  hint($('play'),'暂停')
  playback=setInterval(()=>{
    cursor++
    drawGraph()
    if(cursor>=stream.length) pause()
  },1400)
}
pause()
$('step').oninput=()=>seek(Number($('step').value))
$('latest').onclick=()=>{ pause(); live=true; drawGraph() }
$('back').onclick=()=>seek(cursor-1)
$('next').onclick=()=>seek(cursor+1)
$('current').addEventListener('focusin',e=>{
  if(e.target.matches('button:focus-visible')) holdReading(e.target)
})
$('mini').onclick=()=>{
  if(narrow.matches) panel(false)
  live=true
  selectView('graph')
  document.querySelector('[data-view=graph]').focus({preventScroll:true})
}
const narrow=matchMedia('(max-width:880px)')
const dark=matchMedia('(prefers-color-scheme:dark)')
const pref=key=>{try{return localStorage.getItem('super-swarm.'+key)}catch{return null}}
function remember(key,value){try{localStorage.setItem('super-swarm.'+key,value)}catch{}}
function theme(mode) {
  document.documentElement.dataset.theme=mode
  $('theme').replaceChildren(icon(mode==='dark'?'sun':'moon'))
  hint($('theme'),mode==='dark'?'切换浅色模式':'切换深色模式')
}
function syncTheme() {
  theme(pref('theme') || (dark.matches?'dark':'light'))
}
syncTheme()
dark.onchange=syncTheme
$('theme').onclick=()=>{
  const next=document.documentElement.dataset.theme==='dark'?'light':'dark'
  theme(next)
  remember('theme',next)
}
function panel(on) {
  const overlay=narrow.matches && on
  const hadFocus=$('side').contains(document.activeElement)
  $('side').hidden=!on
  $('content').dataset.side=on?'on':'off'
  $('panel-toggle').setAttribute('aria-expanded',String(on))
  hint($('panel-toggle'),on?'收起侧栏':'显示协作概览')
  $('shade').hidden=!overlay
  document.querySelector('.top').inert=overlay
  document.querySelector('nav').inert=overlay
  $('side').setAttribute('role',overlay?'dialog':'complementary')
  if(overlay) $('side').setAttribute('aria-modal','true')
  else $('side').removeAttribute('aria-modal')
  document.querySelector('.primary').inert=overlay
  if(overlay) $('panel-close').focus()
  else if(hadFocus && !on) $('panel-toggle').focus()
  if(data){
    if(on && selected!=='graph') thumbnail()
    phase()
  }
}
function syncPanel(){panel(!narrow.matches && pref('side')!=='off')}
syncPanel()
narrow.onchange=syncPanel
$('panel-toggle').onclick=()=>{
  panel($('side').hidden)
  if(!narrow.matches) remember('side',$('content').dataset.side)
}
$('panel-close').onclick=$('shade').onclick=()=>panel(false)
$('task-toggle').onclick=()=>{
  const open=document.querySelector('.heading').classList.toggle('expanded')
  $('task-details').hidden=!open
  $('task-toggle').setAttribute('aria-expanded',String(open))
  if(!open) document.querySelector('.heading').scrollTop=0
}
hint($('copy-id'),'复制任务 ID').onclick=()=>copy(data.id)
$('new-posts').onclick=()=>{
  jumpLatest()
  feed.focus({preventScroll:true})
}
$('query').oninput=()=>{
  if(data) searchInput()
}
$('filter').onchange=()=>{
  if(!collection() && !$('filter').value.includes('>')) $('filter').querySelector('[data-link]')?.remove()
  if(data) searchInput()
}
function clearSearch(all){
  $('query').value=''
  if(all) {
    $('filter').value=''
    if(collection()) $(selected==='tasks'?'task-status':'topic').value=''
  }
  $('filter').onchange()
  $('query').focus()
}
$('clear').onclick=()=>clearSearch(false)
$('reset').onclick=()=>clearSearch(true)
$('unfilter').onclick=()=>{
  $('filter').value=''
  $('filter').onchange()
  $('filter').focus()
}
feed.onscroll=refreshFollow
new ResizeObserver(()=>{
  if(selected==='board' && data){
    measure(feed)
    if(following) jumpLatest()
    else refreshFollow()
  }
}).observe(feed)
let graphWidth=0
const listingSizes=new ResizeObserver(entries=>{
  for(const {target} of entries) if(target.clientWidth) measure(target)
})
for(const id of ['people','pool','notes']) listingSizes.observe($(id))
new ResizeObserver(()=>{
  if(selected==='graph' && stream.length){
    const w=$('canvas').clientWidth
    if(w!==graphWidth) {
      graphWidth=w
      refreshCanvas(network(cursor))
      measure($('current'))
    }
  }
}).observe($('canvas'))
document.addEventListener('keydown',e=>{
  if(e.isComposing || !data || album.open) return
  if(!$('shade').hidden){
    if(e.key==='Escape') panel(false)
    if(e.key==='Tab'){
      const controls=[...$('side').querySelectorAll('button:enabled')].filter(b=>b.getClientRects().length)
      if(e.shiftKey && document.activeElement===controls[0]) { e.preventDefault();controls.at(-1).focus() }
      else if(!e.shiftKey && document.activeElement===controls.at(-1)) { e.preventDefault();controls[0].focus() }
    }
    return
  }
  if(e.key==='Escape') {
    if($('query').value || $('filter').value || collection() && $(selected==='tasks'?'task-status':'topic').value){
      e.preventDefault()
      clearSearch(true)
    }else if(!$('task-details').hidden){
      $('task-toggle').click()
      $('task-toggle').focus()
    }else if(e.target===$('query')) e.target.blur()
    return
  }
  if(e.key==='/' && !e.altKey && !e.metaKey && !e.ctrlKey && e.target!==$('query') && e.target!==$('filter')) {
    e.preventDefault()
    if(selected!=='board' && !collection()) selectView('board')
    $('query').focus()
    $('query').select()
  }
  if(e.target===$('query') && e.key==='Enter' && !collection()) selectView('board')
})
for(const btn of document.querySelectorAll('[data-view]')) btn.onclick=()=>selectView(btn.dataset.view)
let timer,busy=false,viewUrl
$('retry').onclick=()=>update()
async function readUpdates(url){
  let snapshot,after=stream.at(-1)?.seq || 0
  const added=[]
  do {
    if(app) {
      snapshot=await app.read(url,after)
      if(url!==viewUrl) return
    } else {
      const res=await fetch('./data?after='+after,{cache:'no-store',signal:AbortSignal.timeout(8000)})
      if(!res.ok) throw Error(res.status===404?'Expired':'Unavailable')
      snapshot=await res.json()
    }
    added.push(...snapshot.posts)
    after=snapshot.posts.at(-1)?.seq || after
  } while(after<snapshot.seq && snapshot.posts.length)
  return {snapshot,added}
}
function disconnected(error){
  $('connection').textContent='已断开'
  $('connection').className='offline'
  offline=error.message==='Expired'?'链接已失效，请在 ZCode 输入 /swarm board 重新打开看板':'连接中断，正在重连'
  if(data) warning(offline,true)
  else {
    const retry=el('button','text-btn','重试')
    retry.onclick=()=>update()
    $('loading').replaceChildren(offline,retry)
  }
}
async function update(){
  if(busy || (app && !viewUrl)) return
  clearTimeout(timer)
  busy=true
  const url=viewUrl
  let delay=2000
  try{
    const next=await readUpdates(url).catch(error=>{
      if(error.message==='Expired') delay=0
      if(url===viewUrl) disconnected(error)
    })
    if(url!==viewUrl) return
    if(!next){
      if(delay) delay=6000
      return
    }
    offline=''
    const {snapshot,added}=next
    data=snapshot
    tasksById=new Map((data.tasks || []).map(t=>[t.id,t]))
    stream.push(...added)
    for(const entry of added) {
      bySeq.set(entry.seq,entry)
      if(entry.supersedes) corrections.set(entry.supersedes,entry.seq)
      if(entry.task) taskMessages.add(entry.task)
      for(const id of entry.tasks || []) taskMessages.add(id)
    }
    if($('content').hidden) render()
    else if(added.length) render(added)
    else phase()
    if(closed()) delay=0
  }finally{
    busy=false
    if(url!==viewUrl) update()
    else if(delay) timer=setTimeout(update,document.hidden?12000:delay)
  }
}
// ZCode reuses an open pane when another run is requested. Forget the
// old run, filters and graph cursor before accepting the next snapshot.
function openView(url){
  if(viewUrl===url) return update()
  clearTimeout(timer)
  viewUrl=url
  if(data){
    selectView('board')
    pause()
    data=reading=unfilteredAnchor=undefined
    stream.length=unread=cursor=0
    following=live=refreshFeed=true
    for(const cache of [expanded,opened,bySeq,corrections,taskMessages,searches,tasksById]) cache.clear()
    names.clear()
    for(const [key,value] of [['all','全体成员'],['workers','全体执行成员'],['coordinator','主控'],['verifier','复核员']]) names.set(key,value)
    faces.clear()
    faces.set('coordinator',0)
    faces.set('verifier',6)
    for(const id of ['title','goal','run-id','feed','pool','notes','people','roster','thumbnail','canvas','current','notice']) $(id).replaceChildren()
    for(const id of ['query','topic','task-status']) $(id).value=''
    $('filter').replaceChildren(new Option('全部成员',''))
    $('history').checked=false
    if(!$('task-details').hidden) $('task-toggle').click()
    $('content').hidden=true
    $('panel-toggle').disabled=true
    syncPanel()
  }
  $('connection').textContent=url?'连接中':'已断开'
  $('connection').className=url?'':'offline'
  $('loading').hidden=false
  $('loading').textContent=url?'正在加载…':'请在 ZCode 中使用 /swarm board，打开返回的本机链接。'
  if(url) update()
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden && !closed()) update()})
if(app){
  const unavailable=()=>openView(null)
  app.start(openView,theme,unavailable).catch(unavailable)
} else update()
