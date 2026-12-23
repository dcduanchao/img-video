// Asset identity (drama asset ID) is distinct from generated image ID. Ordered
// slots correspond to Picture N and must not be reordered or silently dropped.
const clean=value=>String(value??'').trim().replace(/^@/,'')
const normalized=value=>clean(value).normalize('NFKC').toLowerCase().replace(/[\s·・•、，。:：_\-－]/g,'')
const withoutImageSuffix=value=>normalized(clean(value).replace(/(?:多角度设定表|多角度设定图|人物设定图|场景参考图|道具设定图|设定表|设定图|空镜图|定妆图|参考图|场景图|道具图|夜景图|日景图|图片|图)$/u,m=>m==='夜景图'?'夜':m==='日景图'?'日': ''))
const kind=a=>a.type||(a.kind==='location'?'scene':a.kind)
const names=a=>[a.name,...(Array.isArray(a.aliases)?a.aliases:[])].filter(Boolean)
const phase=value=>{
  const v=String(value||'')
  const night=/夜|凌晨|月光|月下|深更/.test(v)
  const day=/晴日|白天|日间|白昼|日景|晨|午|阳光|日光|[^假]日$/.test(v)
  return night&&!day?'night':day&&!night?'day':''
}
export function sceneStem(value){
  return clean(value).split(/[·・•｜|]|[（(]/u)[0].trim()
}
function unique(candidates){return candidates.length===1?candidates[0]:null}
function exactAsset(label,assets){
  const q=clean(label)
  const byId=assets.filter(a=>(a.id!=null&&String(a.id)===q)||String(a.storyCode||a.code||'')===q)
  if(byId.length)return unique(byId)
  return unique(assets.filter(a=>names(a).some(n=>normalized(n)===normalized(q))))
}
export function resolveReferenceAsset(label,assets=[],shot={}){
  const q=clean(label)
  if(!q)return null
  const direct=exactAsset(q,assets)
  if(direct)return direct
  const simple=withoutImageSuffix(q)
  // Aliases and ordinary generated suffixes are safe only if unique.
  const exact=assets.filter(a=>names(a).some(n=>withoutImageSuffix(n)===simple))
  if(exact.length)return unique(exact)
  // Scene variants split by explicit separators: 王府庭院·雪夜 vs 晴日.
  // Match the known base and explicit day/night; never pick the first result.
  const candidates=assets.filter(a=>kind(a)==='scene'&&names(a).some(n=>{
    const stem=normalized(sceneStem(n))
    return stem.length>=2&&stem!==normalized(n)&&simple.startsWith(stem)
  }))
  if(!candidates.length)return null
  const stemLen=a=>Math.max(0,...names(a).map(n=>normalized(sceneStem(n))).filter(n=>simple.startsWith(n)).map(n=>n.length))
  const longest=Math.max(...candidates.map(stemLen))
  const scoped=candidates.filter(a=>stemLen(a)===longest)
  const desired=phase(q)||phase(shot.sceneName)
  const timed=desired?scoped.filter(a=>names(a).some(n=>phase(n)===desired)):scoped
  const weather=[...new Set((q.match(/雨|雪|雾|晴/g)||[]))]
  const compatible=weather.length?timed.filter(a=>names(a).some(n=>weather.every(w=>n.includes(w)))):timed
  const sceneExact=exactAsset(shot.sceneName,compatible)
  if(sceneExact)return sceneExact
  if(!desired&&compatible.length>1)return null
  // Without a time qualifier, the requested label must be the exact stem.
  if(!desired&&!compatible.some(a=>names(a).some(n=>normalized(sceneStem(n))===simple)))return null
  const specific=compatible.filter(a=>names(a).some(n=>{
    const stem=sceneStem(n),variant=normalized(clean(n).slice(stem.length))
    return variant.length>=2&&simple.includes(variant)
  }))
  return unique(specific.length?specific:compatible)
}

export function resolveReferenceSlots(shot,assets=[]){
  const labels=Array.isArray(shot?.referenceImages)?shot.referenceImages.map(clean).filter(Boolean):[]
  const saved=Array.isArray(shot?.referenceBindings)?shot.referenceBindings:[]
  // Previously compiled numeric prompts have a stable list even if labels
  // were never saved by older versions.
  if(!labels.length&&Array.isArray(shot?.pictureIds)&&shot.pictureIds.length){
    return shot.pictureIds.map((id,i)=>({label:assets.find(a=>String(a.id)===String(id))?.name||'Picture '+(i+1),dramaAssetId:String(id),asset:assets.find(a=>String(a.id)===String(id))||null}))
  }
  const useSaved=saved.length===labels.length&&saved.every((x,i)=>clean(x.label)===labels[i])
  return labels.map((label,i)=>{
    const id=useSaved?String(saved[i].dramaAssetId||''):''
    // A deleted explicit binding must be reselected; never silently point to
    // an unrelated image with the old name.
    const asset=id?assets.find(a=>String(a.id)===id)||null:resolveReferenceAsset(label,assets,shot)
    return {label,dramaAssetId:id||(asset?.id!=null?String(asset.id):''),asset}
  })
}
export function bindShotReferences(shot,assets=[]){
  const slots=resolveReferenceSlots(shot,assets)
  if(!slots.length)return slots
  const bindings=slots.map(s=>({label:s.asset?.name||s.label,dramaAssetId:s.dramaAssetId}))
  const labels=bindings.map(s=>s.label)
  if(JSON.stringify(shot.referenceImages)!==JSON.stringify(labels))shot.referenceImages=labels
  if(JSON.stringify(shot.referenceBindings)!==JSON.stringify(bindings))shot.referenceBindings=bindings
  return slots
}
export function setReferenceSlot(shot,assets,index,id){
  const slots=resolveReferenceSlots(shot,assets)
  const chosen=assets.find(a=>String(a.id)===String(id))
  if(!chosen||index<0||index>=slots.length)return false
  slots[index]={label:chosen.name,dramaAssetId:String(chosen.id),asset:chosen}
  shot.referenceImages=slots.map(s=>s.asset?.name||s.label)
  shot.referenceBindings=slots.map(s=>({label:s.asset?.name||s.label,dramaAssetId:s.dramaAssetId}))
  return true
}
