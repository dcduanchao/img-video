import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDatabase } from '../server/db.mjs'
import { createExtractAssetsHandler } from '../server/novel.mjs'
import { syncDramaAssetReferences, syncAssetsToStoryTables, clearDramaAssets } from '../server/storyMemory.mjs'
import { textTaskState,finishTextTask } from '../src/lib/dramaTextTasks.js'
import { createTaskRunner } from '../server/taskRunner.mjs'
const ctx={isCancelled:()=>false,updateProgress:()=>{}}
const reply=content=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]})
const response=(characters=[],scenes=[],props=[])=>({characters,scenes,props})
function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'asset-refresh-'))
  const db=createDatabase(path.join(dir,'test.db'),dir)
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})})
  db.setKv('settings',{channels:[{id:'mock',apiUrl:'http://mock/v1'}]})
  const a={id:'A',title:'A',assets:[{id:'old',type:'character',name:'旧角色',imagePrompt:'历史'},{id:'keep',type:'character',name:'女主',imagePrompt:'旧提示词',appearance:'旧外貌',assetId:'keep-image',faceRef:{assetId:'face'},looks:[{id:'oldlook',name:'旧衣服',assetId:'old-look-image'},{id:'keep-look',name:'红衣',assetId:'red-image'}]}],episodes:[{id:'A1',rewrittenScript:'第一集女主红衣出现'},{id:'A2',sourceText:'第二集女主蓝衣和新场景'}]}
  const b={id:'B',title:'B',assets:[{id:'b',type:'character',name:'项目B角色'}],episodes:[{id:'B1',sourceText:'项目B'}]}
  for(const d of [a,b]){syncDramaAssetReferences(db,d);db.upsertCollectionItem('dramas',d)}
  return {db,a,b,handler:createExtractAssetsHandler({dbStore:db,skillsDir:path.resolve('skills')})}
}
test('全剧重提取原子替换旧数据、更新匹配字段和变体，不改变其他项目',async t=>{
  const {db,a,b,handler}=setup(t)
  const before=db.listStoryAssets('A'),reg=before.find(x=>x.name==='女主'),oldCode=before.find(x=>x.name==='旧角色').code,oldLook=reg.variants.find(v=>v.label==='旧衣服').code
  const seen=[]
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const {messages}=JSON.parse(opts.body);const user=messages[1].content;seen.push(user)
    assert.doesNotMatch(messages[0].content,/旧角色|旧提示词/)
    return user.includes('第一集')?reply(response([{name:'女主',appearance:'新外貌',imagePrompt:'新提示词',variants:[{label:'红衣',promptDelta:'新红衣'}]}])):reply(response([{name:'女主',variants:[{label:'蓝衣',promptDelta:'蓝色'}]}],[{name:'新场景'}]))
  })
  const result=await handler({projectId:'A',payload:{dramaId:'A',episodeId:'A2',channelId:'mock',model:'mock'}},ctx)
  assert.equal(seen.length,2)
  assert.deepEqual(result.assets.map(a=>a.name),['女主','新场景'])
  const current=db.getDramaItem('A').assets[0]
  assert.equal(current.id,'keep');assert.equal(current.storyCode,reg.code)
  assert.equal(current.appearance,'新外貌');assert.equal(current.imagePrompt,'新提示词')
  assert.equal(current.faceRef.assetId,'face');assert.equal(current.assetId,'keep-image')
  assert.deepEqual(current.looks.map(l=>l.name),['红衣','蓝衣'])
  assert.equal(current.looks[0].id,'keep-look');assert.equal(current.looks[0].outfit,'新红衣')
  assert.equal(current.looks[0].assetId,'red-image')
  assert.equal(db.listStoryAssets('A').find(x=>x.name==='女主').basePrompt,'新提示词')
  assert.equal(db.listStoryAssets('A').find(x=>x.name==='女主').variants.length,2)
  assert.deepEqual(db.getDramaItem('B').assets,b.assets)
  assert.equal(db.listStoryAssets('B').length,1)
  syncAssetsToStoryTables(db,'A',[{type:'character',name:'新角色'},{type:'character',name:'女主',variants:[{label:'绿衣'}]}])
  assert.notEqual(db.listStoryAssets('A').find(x=>x.name==='新角色').code,oldCode)
  assert.notEqual(db.listStoryAssets('A').find(x=>x.name==='女主').variants.find(v=>v.label==='绿衣').code,oldLook)
})
test('第二块输出异常，旧资产和规范化表完整保留',async t=>{
  const {db,a,handler}=setup(t);const before=db.listStoryAssets('A')
  let calls=0
  t.mock.method(globalThis,'fetch',async()=>++calls===1?reply(response([{name:'新角色'}])):reply({characters:[{name:'错误'}]}))
  await assert.rejects(handler({projectId:'A',payload:{dramaId:'A',channelId:'mock',model:'mock'}},ctx),/格式不完整/)
  assert.deepEqual(db.getDramaItem('A').assets,a.assets)
  assert.deepEqual(db.listStoryAssets('A'),before)
})
test('同一项目不同分集提取只提交一个任务，另一个项目独立',t=>{
  const {db}=setup(t);const runner=createTaskRunner(db)
  runner.registerHandler('asset.extract',async()=>({}))
  const add=(projectId,episodeId)=>runner.enqueueTask({projectId,kind:'asset.extract',payload:{dramaId:projectId,episodeId}})
  const a=add('A','A1'),same=add('A','A2'),b=add('B','B1')
  assert.equal(a.id,same.id);assert.notEqual(a.id,b.id)
  runner.stop()
})
test('切换项目或分集不会共享或关闭其他任务的状态',()=>{
  const a=textTaskState('A','A1','asset.extract'),same=textTaskState('A','A2','asset.extract'),b=textTaskState('B','B1','asset.extract')
  a.running=true;a.progress='A 正在提取'
  assert.equal(a,same);assert.equal(b.running,false)
  b.running=true;b.progress='B 正在提取'
  finishTextTask(a);assert.equal(b.running,true);assert.equal(b.progress,'B 正在提取')
  assert.notEqual(textTaskState('A','A1','scene.expand'),textTaskState('A','A2','scene.expand'))
  assert.notEqual(textTaskState('A','A1','storyboard.split'),textTaskState('B','B1','storyboard.split'))
  finishTextTask(b)
})

test('显式清空只清当前项目的资产、变体和绑定，保留编号高水位、剧本与分镜',t=>{
  const {db,a,b}=setup(t)
  a.episodes[0].shots=[{id:'shot',videoUrl:'/storage/existing.mp4'}]
  db.upsertCollectionItem('dramas',a)
  const previous=db.listStoryAssets('A')
  const task=db.createPipelineTask({projectId:'A',kind:'asset.extract',payload:{}})
  assert.equal(clearDramaAssets(db,'A').status,409)
  assert.deepEqual(db.getDramaItem('A').assets,a.assets)
  db.updatePipelineTask(task.id,{status:'cancelled'})
  const result=clearDramaAssets(db,'A')
  assert.equal(result.status,200);assert.equal(result.removed,2)
  assert.deepEqual(db.getDramaItem('A').assets,[])
  assert.deepEqual(db.getDramaItem('A').episodes,a.episodes)
  assert.deepEqual(db.getDramaItem('B').assets,b.assets)
  assert.equal(db.listStoryAssets('A').length,0)
  assert.equal(db.db.prepare('SELECT COUNT(*) n FROM story_asset_variants WHERE project_id=?').get('A').n,0)
  assert.equal(db.listStoryAssets('B').length,1)
  // A re-created character must not inherit the old code or reference images.
  syncAssetsToStoryTables(db,'A',[{type:'character',name:'女主',variants:[{label:'红衣'}]}])
  const next=db.listStoryAssets('A')[0]
  assert.ok(!previous.some(x=>x.code===next.code))
  assert.equal(next.refAssetId,'');assert.equal(next.variants[0].refAssetId,'')
  assert.equal(clearDramaAssets(db,'missing').status,404)
})
