import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createDatabase } from '../server/db.mjs'
import { createTaskRunner } from '../server/taskRunner.mjs'
import { createSplitStoryboardHandler, normalizeStoryboardPayload, clearEpisodeShots } from '../server/storyboard.mjs'
import { allocateEpisodeSources, createAnalyzeNovelHandler, createExpandSceneHandler } from '../server/novel.mjs'
import { syncAssetsToStoryTables, recordSceneMemory, syncDramaAssetReferences } from '../server/storyMemory.mjs'
import { computeTokenBudget, estimateTokens, trimToTokenBudget, assembleSceneContext } from '../server/context.mjs'
import { diffDrama, applyDramaPatch } from '../server/dramaPatch.mjs'
import { serverChatCompletion, getTextConcurrencyLimit } from '../server/llm.mjs'

function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pipeline-test-')),filename=path.join(dir,'test.db')
  let db=createDatabase(filename,dir)
  const channel={id:'mock',apiUrl:'http://mock/v1',maxConcurrent:3}
  db.setKv('settings',{channels:[channel]})
  t.after(()=>{try{db.close()}catch{};fs.rmSync(dir,{recursive:true,force:true})})
  return {get db(){return db},channel,reopen(){db.close();db=createDatabase(filename,dir);return db}}
}
const reply=(content,finish_reason='stop')=>Response.json({choices:[{finish_reason,message:{content:typeof content==='string'?content:JSON.stringify(content)}}]})
const clip={clips:[{clipId:7,duration:10,referenceImages:['女主'],shots:[{title:'镜头 1',sceneName:'厅堂',description:'女主入内',duration:5},{title:'镜头 2',sceneName:'厅堂',description:'女主坐下',duration:5}]}]}
const ctx={isCancelled:()=>false,updateProgress:()=>{}}
async function terminal(r,id) {
  for(let i=0;i<200;i++){
    const t=r.getTask(id);if(['done','failed','cancelled'].includes(t?.status))return t
    await new Promise(r=>setTimeout(r,20))
  }
  throw Error('timeout')
}

test('后台支持内置 clips 格式、引用与顺序',()=>{
  const list=normalizeStoryboardPayload(clip)
  assert.equal(list.length,2)
  assert.equal(list[0].clipId,7);assert.equal(list[0].clipDuration,10)
  assert.deepEqual(list[0].referenceImages,['女主'])
  assert.throws(()=>normalizeStoryboardPayload({clips:[{shots:[]}]}))
})

test('真实 SQLite 任务：失败块断点跨数据库重开，只重做未完成块',async t=>{
  const setupResult=setup(t);let db=setupResult.db
  const script=Array.from({length:6},(_,i)=>'第'+(i+1)+'场：场景'+(i+1)+'\n动作。').join('\n')
  let fail=true,calls=[]
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const chunk=JSON.parse(opts.body).messages[1].content.split('\n\n').at(-1)
    const id=Number(chunk.match(/第(\d+)场/)[1]);calls.push(id)
    if(fail&&id===3)return new Response(JSON.stringify({error:{message:'temporary'}}),{status:503})
    return reply(clip)
  })
  const start=()=>{let r=createTaskRunner(db);r.registerHandler('storyboard.split',createSplitStoryboardHandler({dbStore:db,skillsDir:path.resolve('skills')}));r.start();return r}
  let r=start()
  const task=r.enqueueTask({kind:'storyboard.split',maxAttempts:1,payload:{channelId:'mock',model:'mock',projectId:'p',scriptText:script,concurrency:1}})
  const first=await terminal(r,task.id);assert.equal(first.status,'failed');assert.deepEqual(Object.keys(first.checkpoint.completedChunks),['0','1'])
  assert.equal(db.getPipelineTaskSummary(task.id).checkpoint.completedChunkCount,2)
  assert.equal(db.getPipelineTaskSummary(task.id).payload.scriptText,undefined)
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM pipeline_task_chunks WHERE section='completedChunks'").get().n,2)
  r.stop();db=setupResult.reopen();r=start();calls=[];fail=false;r.retryTask(task.id)
  const done=await terminal(r,task.id);assert.equal(done.status,'done');assert.equal(done.result.shotCount,12)
  assert.deepEqual(calls,[3,4,5,6]);assert.equal(db.db.prepare('SELECT count(*) n FROM story_shots').get().n,12)
  assert.equal(db.getPipelineTaskSummary(task.id).result,undefined)
  assert.equal(db.getPipelineTaskSummary(task.id,{result:true}).result.shotCount,12)
  r.stop()
})

test('截断扩写不能写成成功剧本',async t=>{
  const {db}=setup(t)
  t.mock.method(globalThis,'fetch',async()=>reply('不完整','length'))
  await assert.rejects(createExpandSceneHandler({dbStore:db})({id:'expand1',payload:{channelId:'mock',model:'mock',projectId:'p',sourceText:'短内容',extractMemory:false}},ctx),/截断/)
  assert.equal(db.getStoryScene('p',1,1),null)
})

test('变体 ID、参考图、历史状态不会被重复提取或未来场次覆盖',t=>{
  const {db}=setup(t)
  db.upsertNovelProject({id:'p',title:'test'})
  const asset={type:'character',name:'沈雪',aliases:['阿雪'],variants:[{label:'白衣',prompt:'白'}]}
  syncAssetsToStoryTables(db,'p',[asset])
  const v=db.listStoryAssets('p')[0].variants[0]
  db.db.prepare('UPDATE story_asset_variants SET ref_url=? WHERE id=?').run('/storage/white.png',v.id)
  syncAssetsToStoryTables(db,'p',[{...asset,name:'阿雪',variants:[{label:'红衣',prompt:'红'}]}])
  const stored=db.listStoryAssets('p')
  assert.equal(stored.length,1);assert.equal(stored[0].variants.length,2)
  assert.equal(stored[0].variants[0].id,v.id);assert.equal(stored[0].variants[0].refUrl,'/storage/white.png')
  recordSceneMemory(db,{projectId:'p',episodeNum:1,sceneNum:2,summary:'前一集最后场',states:[{entityCode:'沈雪',content:'白衣'}]})
  recordSceneMemory(db,{projectId:'p',episodeNum:1,sceneNum:2,summary:'前一集最后场',states:[{entityCode:'沈雪',content:'白衣'}]})
  recordSceneMemory(db,{projectId:'p',episodeNum:2,sceneNum:2,states:[{entityCode:'沈雪',content:'未来红衣'}]})
  const c=assembleSceneContext(db,{projectId:'p',episodeNum:2,sceneNum:1,sourceText:'沈雪入内'})
  assert.match(c.sections.memoryText,/前一集最后场/);assert.match(c.sections.memoryText,/白衣/);assert.doesNotMatch(c.sections.memoryText,/未来红衣/)
  assert.equal(db.listStoryStates('p',{beforeEpisode:2,beforeScene:1}).length,1)
})

test('总集数精确而且每章不遗漏；多于章数时原文不重复',()=>{
  const chapters=Array.from({length:24},(_,i)=>({index:i+1,title:'章'+(i+1),text:'雪夜。'.repeat(10)}))
  const groups=allocateEpisodeSources(chapters,1)
  assert.equal(groups.length,1);assert.deepEqual(groups[0].chapterIndexes,chapters.map(x=>x.index))
  const split=allocateEpisodeSources(chapters,30)
  assert.equal(split.length,30)
  assert.equal(split.flatMap(x=>x.parts).map(x=>x.text).join(''),chapters.map(x=>x.text).join(''))
})

test('模拟模型漏报章节时，真实分析任务仍保留完整原文及指定集数',async t=>{
  const {db}=setup(t)
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const sys=JSON.parse(opts.body).messages[0].content
    if(sys.includes('分析当前章节'))return reply({summary:'摘要',events:['事件']})
    if(sys.includes('指定的'))return reply({episodes:[{episodeNum:1,title:'第一集',chapterIndexes:[1],scenes:[]}]})
    return reply({summary:'卷摘要',era:'古代',majorEvents:[],characterArcs:[]})
  })
  const raw=Array.from({length:24},(_,i)=>'第'+(i+1)+'章\n'+('原文'+i+'。').repeat(10)).join('\n')
  const res=await createAnalyzeNovelHandler({dbStore:db})({id:'novel1',payload:{rawText:raw,title:'test',channelId:'mock',model:'mock',targetEpisodes:1}},ctx)
  assert.equal(res.episodeCount,1);assert.equal(res.episodes[0].chapterIndexes.length,24)
  const d=db.getDramaItem(res.dramaId);assert.match(d.episodes[0].sourceText,/原文23/)
})

test('Token 预算不溢出上下文，混合文本裁剪符合估算预算',()=>{
  const b=computeTokenBudget({contextWindow:4096,maxOutputTokens:3072})
  assert.ok(b.availableInput+b.maxOutputTokens+b.safetyMargin<=4096)
  assert.ok(b.shotsPerBatch<=Math.max(1,Math.floor(b.effectiveOutput/420)))
  assert.ok(estimateTokens(trimToTokenBudget('汉'.repeat(1000)+'a'.repeat(1000),700))<=700)
})

test('前端增量字段补丁保留另一个后台更新，并拒绝同字段冲突',()=>{
  const before={id:'d',episodes:[{id:'e1',title:'一',shots:[]},{id:'e2',title:'二',shots:[]}]}
  const edited=structuredClone(before);edited.episodes[0].title='编辑'
  const backend=structuredClone(before);backend.episodes[1].shots=[{id:'shot1'}]
  const patch=diffDrama(before,edited)
  assert.equal(patch.length,1)
  const res=applyDramaPatch(backend,patch);assert.equal(res.episodes[0].title,'编辑');assert.equal(res.episodes[1].shots.length,1)
  backend.episodes[0].title='其他编辑';assert.throws(()=>applyDramaPatch(backend,patch),/已在后台/)
})

test('SSE 摘要不重复发送原文或大断点，兼容旧断点迁移',t=>{
  const {db}=setup(t)
  const task=db.createPipelineTask({kind:'storyboard.split',payload:{scriptText:'原文'.repeat(10000)}})
  const cp={chunks:['原文'.repeat(10000)],completedChunks:{0:[{videoPrompt:'提示'.repeat(2000)}]}}
  db.db.prepare('UPDATE pipeline_tasks SET checkpoint_json=? WHERE id=?').run(JSON.stringify(cp),task.id)
  assert.deepEqual(db.getPipelineTask(task.id).checkpoint,cp)
  db.updatePipelineTask(task.id,{checkpoint:cp})
  const summary=db.getPipelineTaskSummary(task.id)
  assert.ok(JSON.stringify(summary).length<1500)
  assert.deepEqual(db.getPipelineTask(task.id).checkpoint,cp)
})

test('文本并发全局/渠道限制与无界输出回退禁止',async t=>{
  let active=0,peak=0
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    assert.ok(JSON.parse(opts.body).max_tokens)
    active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,10));active--;return reply('ok')
  })
  await Promise.all(Array.from({length:6},()=>serverChatCompletion({id:'same',apiUrl:'http://mock',maxConcurrent:2},'mock',[{role:'user',content:'test'}],{maxTokens:1024})))
  assert.equal(peak,2)
})


test('24 块拆镜真正按模型并发 8 路执行，乱序完成仍按剧本顺序合并',async t=>{
  const {db}=setup(t)
  const script=Array.from({length:24},(_,i)=>'第'+(i+1)+'场：场景'+(i+1)+'\n动作。').join('\n')
  let active=0,peak=0,calls=0
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const chunk=JSON.parse(opts.body).messages[1].content.split('\n\n').at(-1)
    const id=Number(chunk.match(/第(\d+)场/)[1])
    active++;peak=Math.max(peak,active);calls++
    await new Promise(r=>setTimeout(r,60+(id%3)*4))
    active--
    return reply({shots:[{title:'场'+id,description:'动作',duration:5}]})
  })
  const channel={id:'mock',apiUrl:'http://mock/v1',maxConcurrent:10,modelLimits:{mock:{maxConcurrent:8}}}
  db.setKv('settings',{channels:[channel]})
  assert.equal(getTextConcurrencyLimit(channel,'mock'),8)
  const handler=createSplitStoryboardHandler({dbStore:db,skillsDir:path.resolve('skills')})
  const run=async limit=>{
    active=0;peak=0;calls=0
    const progress=[]
    const start=performance.now()
    const result=await handler({payload:{channelId:'mock',model:'mock',scriptText:script,concurrency:limit}},{...ctx,updateProgress:p=>progress.push(p.msg)})
    assert.deepEqual(result.shots.map(s=>s.title),Array.from({length:24},(_,i)=>'场'+(i+1)))
    assert.equal(calls,24)
    return {elapsed:Math.round(performance.now()-start),peak,progress}
  }
  const three=await run(3),eight=await run(undefined)
  assert.equal(three.peak,3);assert.equal(eight.peak,8)
  assert.ok(eight.progress.some(msg=>msg.includes('执行 8/8')))
  t.diagnostic('模拟接口 24 块：3 路 '+three.elapsed+'ms，8 路 '+eight.elapsed+'ms（不代表真实模型）')
  const clamped=await run(30)
  assert.equal(clamped.peak,8)
})


test('后台拆镜让模型引用真实资产 ID，规范化场景与有序引用一起落库',async t=>{
  const {db}=setup(t)
  const drama={id:'ref-project',assets:[
    {id:'hero',type:'character',name:'沈昭宁',assetId:'hero-image'},
    {id:'night',type:'scene',name:'王府庭院·雪夜',assetId:'night-image'},
    {id:'day',type:'scene',name:'王府庭院·晴日老梅',assetId:'day-image'}],
    episodes:[{id:'ep',shots:[]}]}
  syncDramaAssetReferences(db,drama);db.upsertCollectionItem('dramas',drama)
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const system=JSON.parse(opts.body).messages[0].content
    assert.match(system,/资产ID:night/)
    return reply({clips:[{clipId:1,referenceImages:['hero','night'],shots:[{sceneName:'王府庭院夜景图',characters:['沈昭宁'],duration:5,videoPrompt:'<Picture 1><Picture 2> 沈昭宁走入庭院'}]}]})
  })
  const result=await createSplitStoryboardHandler({dbStore:db,skillsDir:path.resolve('skills')})({payload:{channelId:'mock',model:'mock',dramaId:drama.id,episodeId:'ep',projectId:drama.id,assets:drama.assets,scriptText:'第一场：王府庭院夜景\n沈昭宁走入。'}},ctx)
  const shot=result.shots[0]
  assert.deepEqual(shot.referenceBindings.map(v=>v.dramaAssetId),['hero','night'])
  assert.deepEqual(shot.referenceImages,['沈昭宁','王府庭院·雪夜'])
  assert.equal(shot.locationVariantId,drama.assets[1].storyCode)
  assert.deepEqual(db.getDramaItem(drama.id).episodes[0].shots[0].referenceBindings,shot.referenceBindings)
})


test('清空当前集分镜、旧断点和规范表，不误删其他集/项目/剧本，旧任务不可重试',async t=>{
  const {db}=setup(t)
  const assets=[{id:'hero',name:'女主',type:'character',assetId:'reference'}]
  const drama={id:'clear-test',novelProjectId:'novel-clear',assets,episodes:[
    {id:'first',title:'第 1 集',sourceText:'原稿',rewrittenScript:'改写',shots:[],exportedUrl:'/storage/old.mp4',exportedDuration:10},
    {id:'second',title:'第 2 集',sourceText:'另一集',shots:[],exportedUrl:'/storage/keep.mp4'}]}
  db.upsertCollectionItem('dramas',drama)
  db.upsertCollectionItem('dramas',{id:'other',assets:[],episodes:[{id:'first',title:'第 1 集',shots:[{id:'other-shot'}]}]})
  t.mock.method(globalThis,'fetch',async()=>reply(clip))
  const handler=createSplitStoryboardHandler({dbStore:db,skillsDir:path.resolve('skills')})
  const payload=(episodeId,episodeNum)=>({dramaId:drama.id,episodeId,episodeNum,projectId:drama.novelProjectId,channelId:'mock',model:'mock',scriptText:'第1场：厅堂\n女主走入。'})
  await handler({payload:payload('first',1)},ctx)
  const second=await handler({payload:payload('second',2)},ctx)
  const existing=db.getDramaItem(drama.id).episodes[0].shots
  const old=db.createPipelineTask({projectId:drama.id,kind:'storyboard.split',payload:payload('first',1)})
  db.updatePipelineTask(old.id,{status:'failed',checkpoint:{chunks:['旧稿'],completedChunks:{0:existing}}})
  const keep=db.createPipelineTask({projectId:drama.id,kind:'storyboard.split',payload:payload('second',2)})
  db.updatePipelineTask(keep.id,{status:'failed',checkpoint:{completedChunks:{0:second.shots}}})
  const running=db.createPipelineTask({projectId:drama.id,kind:'storyboard.split',payload:payload('first',1)})
  assert.equal(clearEpisodeShots(db,drama.id,'first').status,409)
  assert.equal(db.getDramaItem(drama.id).episodes[0].shots.length,2)
  db.updatePipelineTask(running.id,{status:'cancelled'})
  const cleared=clearEpisodeShots(db,drama.id,'first')
  assert.equal(cleared.status,200);assert.equal(cleared.removed,2);assert.equal(cleared.clearedTasks,2)
  const result=db.getDramaItem(drama.id)
  assert.deepEqual(result.assets,assets)
  assert.deepEqual(result.episodes[0].shots,[])
  assert.equal(result.episodes[0].sourceText,'原稿');assert.equal(result.episodes[0].rewrittenScript,'改写')
  assert.equal(result.episodes[0].exportedUrl,'');assert.equal(result.episodes[0].exportedDuration,0)
  assert.equal(result.episodes[1].exportedUrl,'/storage/keep.mp4');assert.deepEqual(result.episodes[1].shots,JSON.parse(JSON.stringify(second.shots)))
  assert.equal(db.getDramaItem('other').episodes[0].shots[0].id,'other-shot')
  assert.equal(db.db.prepare('SELECT count(*) n FROM story_shots WHERE project_id=? AND episode_num=1').get(drama.novelProjectId).n,0)
  assert.equal(db.db.prepare('SELECT count(*) n FROM story_shots WHERE project_id=? AND episode_num=2').get(drama.novelProjectId).n,2)
  assert.equal(db.getPipelineTask(old.id),null);assert.ok(db.getPipelineTask(keep.id))
  assert.equal(db.db.prepare('SELECT count(*) n FROM pipeline_task_chunks WHERE task_id=?').get(old.id).n,0)
  const runner=createTaskRunner(db);assert.equal(runner.retryTask(old.id),null);runner.stop()
  assert.equal(clearEpisodeShots(db,drama.id,'unknown').status,404)
  const fresh=await handler({payload:payload('first',1)},ctx)
  assert.equal(fresh.shots.length,2);assert.notEqual(fresh.shots[0].id,existing[0].id)
})
