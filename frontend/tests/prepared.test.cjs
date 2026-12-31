const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')
const esbuild = require('esbuild')
function fixture() {
  const saved = new Map()
  global.localStorage = {getItem: k => saved.get(k) || null, setItem: (k,v) => saved.set(k,v)}
  global.window = {}
  const src = path.resolve(__dirname,'../src/renderer')
  const filename = path.join(src,'vm-fixture.cjs')
  const code = esbuild.buildSync({ stdin:{ contents:
    "export { createPreparedHandler } from './prepared';export {useStore} from './store'",
    resolveDir:src },bundle:true,platform:'node',format:'cjs',write:false,packages:'external' })
  const mod = new Module(filename,module)
  mod.paths = Module._nodeModulePaths(src)
  mod._compile(code.outputFiles[0].text,filename)
  const requests = []
  global.fetch = async (url,opts) => {
    requests.push([url.split('/').pop(),JSON.parse(opts.body)])
    return {ok:true,json:async()=>url.endsWith('tasks')?{task_id:'fixture'}:{ok:true,capacity:6}}
  }
  const run = mod.exports.createPreparedHandler()
  const config={hook_dir:'fixture',fps:'30',resolution:'1080*1920',srt_dir:'sub',watermark_path:'wm',bgm_dir:'track',target_count:2}
  const prepare=()=>run({action:'prepare',id:'one',config})
  const start=(confirm=true,id='one')=>run({action:'render',id,confirm,deadline:Date.now()+5000})
  return {prepare,start,run,requests,saved,change:mod.exports.useStore.getState().setConfig}
}
test('prepare is inert, render uses identical checked settings and consumes ticket', async()=>{
  const f=fixture()
  assert.equal((await f.prepare()).prepared_id,'one')
  assert.equal(f.requests.length,0)
  assert.equal((await f.start()).task_id,'fixture')
  assert.deepEqual(f.requests.map(a=>a[0]),['preflight','tasks'])
  const config=f.requests[1][1].config
  assert.deepEqual(config,f.requests[0][1])
  assert.deepEqual([String(config.fps),config.resolution,config.srt_dir,config.enable_srt,config.watermark_path,config.bgm_tracks.full.path,config.target_count],['30','1080*1920','sub',true,'wm','track',2])
  assert.equal((await f.start()).ok,false)
  assert.equal(f.requests.length,2)
})
test('stale or unconfirmed start, changed controls and privacy cannot dispatch',async()=>{
  const f=fixture()
  await f.prepare()
  assert.equal((await f.start(false)).ok,false)
  assert.equal((await f.start(true,'old')).ok,false)
  f.change({fps:'60'})
  assert.deepEqual((await f.start()).changed_fields,['fps'])
  f.saved.set('vm-privacy-mode','true')
  assert.equal((await f.prepare()).prepared_id,undefined)
  assert.equal((await f.start()).ok,false)
  assert.equal(f.requests.length,0)
})
test('preflight only and change during preflight do not start',async()=>{
  const f=fixture()
  await f.prepare()
  const res=await f.run({action:'preflight',id:'one',deadline:Date.now()+5000})
  assert.equal(res.render_started,false)
  const running=f.start()
  assert.equal((await f.start()).ok,false)
  f.change({target_count:4})
  assert.deepEqual((await running).changed_fields,['target_count'])
  assert.deepEqual(f.requests.map(a=>a[0]),['preflight','preflight'])
})
test('failure before submit is safe and unknown outcome cannot be replayed',async()=>{
  const f=fixture()
  await f.prepare()
  global.fetch=async()=>({ok:true,json:async()=>({ok:false})})
  assert.equal((await f.start()).render_started,false)
  let attempts=0
  global.fetch=async url=>{
    if(url.endsWith('tasks')){attempts++;throw Error('unknown')}
    return {ok:true,json:async()=>({ok:true})}
  }
  assert.equal((await f.start()).render_started,null)
  assert.equal((await f.start()).ok,false)
  assert.equal(attempts,1)
})
