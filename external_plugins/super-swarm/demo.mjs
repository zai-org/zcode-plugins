import {createEngine} from './lib/engine.mjs'

const engine=createEngine({filename:':memory:'})
try {
  const {url,description}=await engine.call('board',{view:'demo'})
  console.log(description+'\n'+url+'\n按 Ctrl+C 关闭本机看板。')
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>engine.close())
} catch(error) {
  engine.close()
  throw error
}
