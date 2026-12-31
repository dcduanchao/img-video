import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {scriptScenes,replaceScene,scriptRevision} from '../server/productionScenes.mjs'
import {createDatabase} from '../server/db.mjs'
import {syncEditedScriptScenes} from '../server/storyMemory.mjs'
import {createExpandSceneHandler,createExtractAssetsHandler} from '../server/novel.mjs'
import {normalizeStoryboardPayload,createSplitStoryboardHandler} from '../server/storyboard.mjs'
const first='### 场次 1 · 客栈 · 日 · 内\n出场人物：小雪、掌柜\n小雪：「进来。」\n掌柜点头。'
const second='### 场次 2 · 雨巷 · 夜 · 外\n小雪撑伞。'
const script=first+'\n\n'+second
const third='### 场次 3 · 书房 · 夜 · 内\n掌柜关门。'
const threeScenes=script+'\n\n'+third
const bodyOnly='小雪收起红伞。'
const reply=content=>Response.json({choices:[{finish_reason:'stop',message:{content:typeof content==='string'?content:JSON.stringify(content)}}]})
function setup(t,initialScript=script){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'production-scenes-'))
  const db=createDatabase(path.join(dir,'db'),dir)
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})})
  db.setKv('settings',{channels:[{id:'mock',apiUrl:'http://mock/v1'}]})
  db.upsertCollectionItem('dramas',{id:'d',assets:[{id:'hero',name:'小雪',type:'character',locked:true,appearance:'确认脸型',assetId:'old-image',looks:[{id:'look-1',name:'红衣',outfit:'旧服装',assetId:'outfit-image'}]}],episodes:[{id:'ep',index:1,title:'第一集',sourceText:initialScript,rewrittenScript:initialScript,shots:[{id:'old',videoUrl:'old-video.mp4'}],exportedUrl:'old-export.mp4'}]})
  return db
}
const ctx={isCancelled:()=>false,updateProgress:()=>{}}
test('旧标准文本投影成场次，包含不说话的人物，单场编辑不会改动其他场次',()=>{
  const scenes=scriptScenes(script,'ep')
  assert.equal(scenes.length,2);assert.equal(scenes[0].location,'客栈')
  assert.deepEqual(scenes[0].cast,['小雪','掌柜']);assert.equal(scenes[0].dialogue.length,1)
  assert.equal(scenes[1].scriptText,second)
  const revised=replaceScene(script,1,first.replace('点头','挥手'))
  assert.equal(scriptScenes(revised)[1].scriptText,second)
  assert.notEqual(scriptRevision(script),scriptRevision(revised))
  assert.throws(()=>replaceScene(script,1,script),/一个完整场次/)
  assert.equal(scriptScenes('[Shot 1]\n动作')[0].scriptText,'[Shot 1]\n动作')
})
test('单场后台改写只替换目标场次，保留旧分镜、导出、素材，拒绝旧版本重试',async t=>{
  const db=setup(t)
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const body=JSON.parse(opts.body)
    return reply(body.messages[0].content.includes('提炼剧本摘要')?{summary:'雨巷',states:[],foreshadows:[]}:second.replace('撑伞','撑开红伞'))
  })
  const handler=createExpandSceneHandler({dbStore:db,skillsDir:path.resolve('skills')})
  const payload={dramaId:'d',episodeId:'ep',projectId:'d',channelId:'mock',model:'mock',episodeNum:1,sceneNum:2,targetSceneIndex:2,baseScript:script,sourceText:second,skillBody:'改写'}
  const result=await handler({payload},ctx)
  assert.equal(result.scenes.length,2)
  assert.equal(result.scenes[0].scriptText,first)
  assert.match(result.scenes[1].scriptText,/红伞/)
  const saved=db.getDramaItem('d')
  assert.equal(saved.episodes[0].shots[0].videoUrl,'old-video.mp4')
  assert.equal(saved.episodes[0].exportedUrl,'old-export.mp4')
  assert.equal(saved.assets[0].assetId,'old-image')
  assert.match(db.getStoryScene('d',1,2).scriptText,/红伞/)
  await assert.rejects(handler({payload},ctx),/剧本已修改/)
})
test('手工仅编辑第二场正文，保留场次标题、相邻场次与旧素材',t=>{
  const db=setup(t,threeScenes)
  const old=db.getDramaItem('d')
  const changed=structuredClone(old)
  const ep=changed.episodes[0]
  ep.rewrittenScript=replaceScene(ep.rewrittenScript,2,bodyOnly)
  db.withTx(()=>{
    syncEditedScriptScenes(db,old,changed)
    db.upsertCollectionItem('dramas',changed)
  })
  const scenes=scriptScenes(db.getDramaItem('d').episodes[0].rewrittenScript,'ep')
  assert.deepEqual(scenes.map(s=>s.id),['ep:scene:1','ep:scene:2','ep:scene:3'])
  assert.equal(scenes[0].scriptText,first)
  assert.equal(scenes[1].scriptText,second.split('\n')[0]+'\n'+bodyOnly)
  assert.equal(scenes[2].scriptText,third)
  assert.equal(db.getStoryScene('d',1,2).scriptText,scenes[1].scriptText)
  assert.equal(db.getStoryScene('d',1,3).scriptText,third)
  assert.deepEqual(db.getDramaItem('d').episodes[0].shots,old.episodes[0].shots)
  assert.equal(replaceScene('无标题正文',1,bodyOnly),bodyOnly)
  assert.throws(()=>replaceScene(threeScenes,2,''),/一个完整场次/)
  assert.throws(()=>replaceScene(threeScenes,2,'正文\n'+second),/一个完整场次/)
})
test('模型仅返回第二场正文，规范化后正式剧本与剧情记忆一致',async t=>{
  const db=setup(t,threeScenes)
  const old=db.getDramaItem('d')
  // 先建立三场记忆，确认单场改写不影响邻场已有记录。
  const blank=structuredClone(old)
  blank.episodes[0].rewrittenScript=''
  syncEditedScriptScenes(db,blank,old)
  const firstMemory=db.getStoryScene('d',1,1)
  const thirdMemory=db.getStoryScene('d',1,3)
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const body=JSON.parse(opts.body)
    return reply(body.messages[0].content.includes('提炼剧本摘要')?{summary:'红伞收起',states:[{entityCode:'小雪',content:'收起红伞'}],foreshadows:[]}:bodyOnly)
  })
  const handler=createExpandSceneHandler({dbStore:db,skillsDir:path.resolve('skills')})
  const payload={dramaId:'d',episodeId:'ep',projectId:'d',channelId:'mock',model:'mock',episodeNum:1,sceneNum:2,targetSceneIndex:2,baseScript:threeScenes,sourceText:second,skillBody:'改写'}
  const result=await handler({payload},ctx)
  assert.deepEqual(result.scenes.map(s=>s.id),['ep:scene:1','ep:scene:2','ep:scene:3'])
  assert.equal(result.scenes[0].scriptText,first)
  assert.equal(result.scenes[1].scriptText,second.split('\n')[0]+'\n'+bodyOnly)
  assert.equal(result.scenes[2].scriptText,third)
  assert.deepEqual(db.getStoryScene('d',1,1),firstMemory)
  assert.deepEqual(db.getStoryScene('d',1,3),thirdMemory)
  assert.equal(db.getStoryScene('d',1,2).scriptText,result.scenes[1].scriptText)
  assert.equal(db.getStoryScene('d',1,2).summary,'红伞收起')
  const saved=db.getDramaItem('d')
  assert.deepEqual(saved.episodes[0].shots,old.episodes[0].shots)
  assert.equal(saved.episodes[0].exportedUrl,old.episodes[0].exportedUrl)
  assert.deepEqual(saved.assets,old.assets)
})
test('资产按场次溯源，锁定的手工形象和服装维持，合并保留道具规则',async t=>{
  const db=setup(t)
  t.mock.method(globalThis,'fetch',async()=>reply({characters:[{name:'小雪',appearance:'自动脸型'}],scenes:[],props:[{name:'红伞',states:['撑开'],forbiddenStates:['室内撑开'],textPolicy:'无文字',sizeAnchor:'成人手持'}]}))
  const result=await createExtractAssetsHandler({dbStore:db,skillsDir:path.resolve('skills')})({payload:{dramaId:'d',channelId:'mock',model:'mock',skillBody:'抽取'}},ctx)
  const hero=result.assets.find(a=>a.name==='小雪'),prop=result.assets.find(a=>a.name==='红伞')
  assert.equal(hero.id,'hero');assert.equal(hero.appearance,'确认脸型');assert.equal(hero.looks[0].assetId,'outfit-image')
  assert.deepEqual(prop.sources.map(x=>x.sceneIndex),[1,2])
  assert.deepEqual(prop.forbiddenStates,['室内撑开'])
  assert.equal(db.listStoryAssets('d').find(x=>x.name==='红伞').meta.textPolicy,'无文字')
})
test('拆镜拒绝超长而非偷偷截短，保留道具状态及场次索引',()=>{
  assert.throws(()=>normalizeStoryboardPayload({shots:[{duration:20,description:'动作'}]},10),/时长不合法/)
  const list=normalizeStoryboardPayload({shots:[{duration:9,description:'连续动作',propLedger:[{name:'红伞',presence:'in-frame'}]}]},10)
  assert.equal(list[0].duration,9);assert.equal(list[0].propLedger[0].presence,'in-frame')
})
test('分块读取只返回指定分块，不向 SSE 重复发送原文及全部结果',t=>{
  const db=setup(t)
  const task=db.createPipelineTask({kind:'scene.expand',payload:{sourceText:script}})
  db.updatePipelineTask(task.id,{checkpoint:{chunks:[first,second],parts:{0:first,1:second},memoryByChunk:{0:[]}},progressCurrent:2})
  assert.deepEqual(db.getPipelineTaskParts(task.id),{keys:['0','1']})
  assert.deepEqual(db.getPipelineTaskParts(task.id,'1'),{part:second})
  assert.equal(db.getPipelineTaskParts(task.id,'chunks').part,null)
  assert.equal(db.getPipelineTaskSummary(task.id).payload.sourceText,undefined)
  assert.equal(db.getPipelineTaskSummary(task.id).checkpoint.parts,undefined)
})

test('不同剧本场次即使模型复用同一场景名，也不自动续接尾帧',async t=>{
  const db=setup(t)
  t.mock.method(globalThis,'fetch',async()=>reply({shots:[{sceneName:'客栈',description:'走入',duration:8}]}))
  const result=await createSplitStoryboardHandler({dbStore:db,skillsDir:path.resolve('skills')})({payload:{dramaId:'d',episodeId:'ep',projectId:'d',channelId:'mock',model:'mock',scriptText:script,expectedScript:script,skillBody:'拆镜',autoChainSameScene:true}},ctx)
  assert.deepEqual(result.shots.map(s=>s.sceneNum),[1,2])
  assert.equal(result.shots[1].driveMode,'reference')
})
