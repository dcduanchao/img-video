import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activeLook, buildRedrawSpec, makeLook, resolveShotLook, applyLookRange, BASE_LOOK } from '../src/lib/wardrobe.js'
import { prepareShotVideoPayload } from '../src/lib/dramaRunner.js'
import { combineShots } from '../src/lib/dramaProduction.js'
import { createDatabase } from '../server/db.mjs'
import { resolveEntityIdsForShot, syncAssetsToStoryTables, syncDramaAssetReferences } from '../server/storyMemory.mjs'
import { createSplitStoryboardHandler } from '../server/storyboard.mjs'

const char={id:'c',type:'character',name:'沈雪',storyCode:'C001',assetId:'base',appearance:'黑发，鹅蛋脸',outfit:'白衣'}
const red={id:'look_red',name:'红衣',storyVariantCode:'C001_V1',outfit:'红色礼服',assetId:'red'}
const blue={id:'look_blue',name:'蓝衣',storyVariantCode:'C001_V2',outfit:'蓝色便服',assetId:''}

test('人脸与服装参考按独立角色构建图生图请求，不覆盖基础定妆',()=>{
  const a={...char,faceRef:{assetId:'face'},looks:[{...red,outfitRef:{assetId:'dress'}}],activeLookName:'红衣'}
  const version=activeLook(a)
  const spec=buildRedrawSpec(a,version,'古装电影质感')
  assert.deepEqual(spec.refs.map(r=>r.assetId),['face','dress'])
  assert.equal(spec.mode,'edit')
  assert.match(spec.prompt,/参考图 1（人物身份）/)
  assert.match(spec.prompt,/参考图 2（服装）/)
  assert.equal(a.assetId,'base')
  version.assetId='red2';assert.equal(a.assetId,'base')
  const plan=makeLook(a,'便装','look_plain','蓝衣')
  assert.equal(plan.assetId,'')
  assert.throws(()=>buildRedrawSpec({type:'character',name:'无脸'},plan,''),/先上传人脸/)
})

test('自动/手动服装绑定选择对应图；缺少目标版本时禁止使用基础图代替',()=>{
  const a={...char,looks:[red,blue],activeLookName:'红衣'}
  const shot={characters:['沈雪'],description:'沈雪走来',videoPrompt:'@沈雪 走来',characterVariantIds:['C001_V1']}
  let result=prepareShotVideoPayload({shot,assets:[a],videoModel:'Ref2VA'})
  assert.deepEqual(result.references.map(r=>r.assetId),['red']);assert.equal(result.linkedAssets[0].id,'c')
  assert.match(result.prompt,/红色礼服/)
  result=prepareShotVideoPayload({shot:{...shot,characterVariantIds:['C001_V2']},assets:[a]})
  assert.equal(result.references.length,0);assert.match(result.missing[0],/蓝衣/)
  assert.equal(resolveShotLook(a,{...shot,looks:{c:BASE_LOOK}}).look.assetId,'base')
  result=prepareShotVideoPayload({shot:{...shot,looks:{c:BASE_LOOK}},assets:[a]})
  assert.deepEqual(result.references.map(r=>r.assetId),['base'])
  assert.equal(resolveShotLook(a,{characters:['沈雪'],unresolvedLooks:[{name:'沈雪',label:'新衣'}]}).look,null)
})

test('全剧服装状态按角色独立继承；多人镜头不套错衣服，未知版本不能回落旧服装',()=>{
  const actors=[
    {kind:'character',name:'沈雪',code:'C001',variants:[{code:'C001_V1',label:'红衣'}]},
    {kind:'character',name:'萧珩',code:'C002',variants:[{code:'C002_V1',label:'红衣'}]}
  ]
  const state=new Map()
  const a=resolveEntityIdsForShot(actors,{characters:['沈雪','萧珩'],characterLooks:{沈雪:'红衣'}},state)
  assert.deepEqual(a.characterVariantIds,['C001_V1','C002'])
  const b=resolveEntityIdsForShot(actors,{characters:['萧珩','沈雪']},state)
  assert.deepEqual(b.characterVariantIds,['C002','C001_V1'])
  const c=resolveEntityIdsForShot(actors,{characters:['沈雪'],characterLooks:{沈雪:'新婚礼服'}},state)
  assert.deepEqual(c.characterVariantIds,[]);assert.equal(c.unresolvedLooks[0].label,'新婚礼服')
  const d=resolveEntityIdsForShot(actors,{characters:['沈雪']},state)
  assert.equal(d.unresolvedLooks[0].label,'新婚礼服')
  const e=resolveEntityIdsForShot(actors,{characters:['沈雪'],characterLooks:{沈雪:'基础造型'}},state)
  assert.deepEqual(e.characterVariantIds,['C001'])
})

test('已保存造型图片不被新服装覆盖，提取新版本自动成为待生成的造型卡',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wardrobe-')),db=createDatabase(path.join(dir,'db'),dir)
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})})
  syncAssetsToStoryTables(db,'p',[{type:'character',name:'沈雪',variants:[{label:'红衣',promptDelta:'红色礼服'}]}])
  const drama={id:'p',assets:[{...char,looks:[]}]}
  syncDramaAssetReferences(db,drama)
  const v=drama.assets[0].looks[0];assert.equal(v.name,'红衣');assert.ok(v.storyVariantCode);assert.equal(v.assetId,'')
  v.assetId='red-render';syncDramaAssetReferences(db,drama)
  syncAssetsToStoryTables(db,'p',[{type:'character',name:'沈雪',variants:[{label:'蓝衣',promptDelta:'蓝色便服'}]}])
  syncDramaAssetReferences(db,drama)
  assert.equal(drama.assets[0].looks.length,2);assert.equal(drama.assets[0].looks[0].assetId,'red-render')
  assert.equal(drama.assets[0].assetId,'base');assert.equal(drama.assets[0].looks[1].assetId,'')
})

test('镜头范围应用造型只影响出场角色并标记旧媒体，换装处切断接戏，合并不同服装拒绝',()=>{
  const a={...char,looks:[red]}
  const ep={shots:[{characters:['沈雪'],driveMode:'reference',characterVariantIds:['C001']},{characters:['沈雪'],driveMode:'prev_frame',characterVariantIds:['C001'],videoUrl:'old.mp4',keyframeAssetId:'old-frame'},{characters:['别人'],driveMode:'reference'}]}
  const ret=applyLookRange(ep,a,'红衣',2,3)
  assert.equal(ret.changed,1)
  assert.equal(ep.shots[1].looks.c,'红衣');assert.equal(ep.shots[1].driveMode,'reference')
  assert.equal(ep.shots[1].wardrobeVideoStale,true);assert.equal(ep.shots[1].wardrobeFrameStale,true)
  assert.equal(ep.shots[1].videoUrl,'old.mp4');assert.equal(ep.shots[2].looks,undefined)
  assert.throws(()=>combineShots([{clipId:1,duration:4,videoPrompt:'动作',characterVariantIds:['C001']},{clipId:1,duration:4,videoPrompt:'动作',characterVariantIds:['C001_V1']}],'clip'),/服装版本不同/)
})

test('真实拆镜处理器继承上一集服装且在换回基础服装时断开接戏',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wardrobe-split-')),db=createDatabase(path.join(dir,'db'),dir)
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})})
  db.setKv('settings',{channels:[{id:'mock',apiUrl:'http://mock/v1'}]})
  syncAssetsToStoryTables(db,'p',[{type:'character',name:'沈雪',variants:[{label:'红衣',promptDelta:'红色礼服'}]}])
  const assets=db.listStoryAssets('p'),code=assets[0].variants[0].code
  const drama={id:'d',novelProjectId:'p',assets:[{...char,looks:[]}],episodes:[{id:'e1',index:1,shots:[{characterVariantIds:[code]}]},{id:'e2',index:2,shots:[]}]}
  syncDramaAssetReferences(db,drama);db.upsertCollectionItem('dramas',drama)
  t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({clips:[{clipId:1,duration:15,shots:[{characters:['沈雪'],sceneName:'客栈',description:'沈雪入内',videoPrompt:'沈雪入内',duration:5},{characters:['沈雪'],characterLooks:{沈雪:'基础造型'},sceneName:'客栈',description:'换白衣',videoPrompt:'沈雪换白衣',duration:5},{characters:['沈雪'],sceneName:'客栈',description:'走开',videoPrompt:'沈雪走开',duration:5}]}]})}}]}))
  const res=await createSplitStoryboardHandler({dbStore:db,skillsDir:path.resolve('skills')})({id:'t',payload:{channelId:'mock',model:'mock',projectId:'p',dramaId:'d',episodeId:'e2',episodeNum:2,scriptText:'第一场：客栈\n沈雪入内并换白衣。',assets:drama.assets,concurrency:1}}, {isCancelled:()=>false,updateProgress:()=>{}})
  assert.deepEqual(res.shots.map(s=>s.characterVariantIds),[[code],[assets[0].code],[assets[0].code]])
  assert.equal(res.shots[1].driveMode,'reference')
})
