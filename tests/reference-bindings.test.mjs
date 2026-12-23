import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveReferenceAsset, resolveReferenceSlots, bindShotReferences, setReferenceSlot } from '../server/referenceBindings.mjs'
import { prepareShotVideoPayload,checkShotReferences } from '../src/lib/dramaRunner.js'
const assets=[
 {id:'girl',type:'character',name:'沈昭宁',assetId:'img-girl'},
 {id:'guard',type:'character',name:'王府亲卫',assetId:'img-guard'},
 {id:'night',type:'scene',name:'王府庭院·雪夜',assetId:'img-night'},
 {id:'day',type:'scene',name:'王府庭院·晴日老梅',assetId:'img-day'},
 {id:'pin',type:'prop',name:'白玉簪',assetId:'img-pin'},
]
const oldShot=()=>({sceneName:'王府庭院夜景',referenceImages:['沈昭宁设定图','王府亲卫设定表','王府庭院夜景图','白玉簪设定图'],videoPrompt:'<Picture 1><Picture 2><Picture 3><Picture 4> @沈昭宁'})
test('旧分镜夜景和设定图名称自动安全修复，保持四个 Picture 顺序',()=>{
 const shot=oldShot()
 const payload=prepareShotVideoPayload({shot,assets,videoModel:'Tela Ref2VA'})
 assert.deepEqual(payload.missing,[])
 assert.deepEqual(payload.references.map(r=>r.assetId),['img-girl','img-guard','img-night','img-pin'])
 assert.doesNotThrow(()=>checkShotReferences(payload,shot))
 bindShotReferences(shot,assets)
 assert.deepEqual(shot.referenceBindings.map(v=>v.dramaAssetId),['girl','guard','night','pin'])
 assert.equal(shot.referenceImages[2],'王府庭院·雪夜')
})
test('多个夜景不擅自选择，明确场景名或人工选择可解决',()=>{
 const many=[...assets,{id:'night2',type:'scene',name:'王府庭院·月夜梅树',assetId:'img-night2'}]
 assert.equal(resolveReferenceAsset('王府庭院夜景图',many,{}),null)
 assert.equal(resolveReferenceAsset('王府庭院夜景图',many,{sceneName:'王府庭院·雪夜'})?.id,'night')
 assert.equal(resolveReferenceAsset('王府庭院日景图',many,{}).id,'day')
 assert.equal(resolveReferenceAsset('王府庭院雨夜景图',many,{}),null)
 const s=oldShot();s.sceneName=''
 assert.deepEqual(prepareShotVideoPayload({shot:s,assets:many}).missing,['王府庭院夜景图'])
 assert.equal(setReferenceSlot(s,many,2,'night2'),true)
 assert.deepEqual(prepareShotVideoPayload({shot:s,assets:many}).references.map(r=>r.assetId),['img-girl','img-guard','img-night2','img-pin'])
})
test('绑定使用稳定资产 ID，改名或更换参考图不改 Picture 顺序；删除 ID 不会借错图',()=>{
 const s=oldShot();bindShotReferences(s,assets)
 const renamed=assets.map(a=>a.id==='night'?{...a,name:'北院·雪夜',assetId:'new-image'}:a)
 assert.equal(prepareShotVideoPayload({shot:s,assets:renamed}).references[2].assetId,'new-image')
 const replaced=assets.map(a=>a.id==='night'?{...a,id:'different'}:a)
 assert.deepEqual(prepareShotVideoPayload({shot:s,assets:replaced}).missing,['王府庭院·雪夜'])
 assert.throws(()=>checkShotReferences(prepareShotVideoPayload({shot:s,assets:replaced}),s))
})
test('AI 直接返回真实 ID，显示名称并保持引用槽位；缺图片时后面槽位编号不提前',()=>{
 const s={referenceImages:['girl','night','pin'],videoPrompt:'<Picture 1><Picture 2><Picture 3>'}
 bindShotReferences(s,assets)
 assert.deepEqual(s.referenceImages,['沈昭宁','王府庭院·雪夜','白玉簪'])
 const missing=assets.map(a=>a.id==='night'?{...a,assetId:''}:a)
 const payload=prepareShotVideoPayload({shot:s,assets:missing})
 assert.deepEqual(payload.linkedAssets.map(a=>a.referenceSlot),[1,3])
 assert.throws(()=>checkShotReferences(payload,s))
})
test('不将别名歧义强行匹配，显式重复引用保留 Picture 槽位',()=>{
 const duplicate=[...assets,{id:'pin2',type:'prop',name:'银簪',aliases:['白玉簪'],assetId:'img-pin2'}]
 assert.equal(resolveReferenceAsset('白玉簪设定图',duplicate),null)
 const shot={referenceImages:['girl','girl','night'],videoPrompt:'<Picture 1><Picture 2><Picture 3>'}
 const p=prepareShotVideoPayload({shot,assets})
 assert.deepEqual(p.references.map(r=>r.assetId),['img-girl','img-girl','img-night'])
 assert.doesNotThrow(()=>checkShotReferences(p,shot))
})
