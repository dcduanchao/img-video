// Re-extraction is a fresh project-wide snapshot. Only identity/media of a
// matching asset carry forward; generated descriptions and variant lists do not.
export function projectAssetScripts(drama) {
  return (drama?.episodes || []).map(ep => String(ep.rewrittenScript || '').trim() || String(ep.sourceText || '').trim()).filter(Boolean)
}
export function assetKey(a) { return a.type+'::'+String(a.name).trim().toLowerCase() }
export function mergeExtractedAssets(items) {
  const map=new Map()
  for(const item of items){
    const names=[item.name,...(item.aliases||[])].map(n=>String(n).trim().toLowerCase())
    const previous=[...map.values()].find(a=>a.type===item.type&&[a.name,...(a.aliases||[])].some(n=>names.includes(String(n).trim().toLowerCase())))
    const a=previous||{...item,variants:[]}
    if(previous){
      for(const k of ['appearance','imagePrompt','summary','outfit','voice','owner','textPolicy','sizeAnchor'])if(!a[k]&&item[k])a[k]=item[k]
      if(a.type==='character')a.aliases=[...new Set([...(a.aliases||[]),item.name,...(item.aliases||[])])].filter(n=>n!==a.name)
    }
    for(const key of ['states','forbiddenStates'])a[key]=[...new Set([...(a[key]||[]),...(item[key]||[])])]
    a.sources=[...new Map([...(a.sources||[]),...(item.sources||[])].map(s=>[JSON.stringify([s.episodeId,s.sceneIndex]),s])).values()]
    const variants=new Map(a.variants.map(v=>[v.label.toLowerCase(),v]))
    for(const v of item.variants||[]){
      const label=String(typeof v==='string'?v:v?.label||v?.name||'').trim()
      if(!label||label==='基础造型'||label==='__base__')continue
      const promptDelta=String(typeof v==='string'?v:v.promptDelta||v.prompt||v.outfit||label).trim()
      variants.set(label.toLowerCase(),{label,promptDelta})
    }
    a.variants=[...variants.values()]
    map.set(assetKey(a),a)
  }
  return [...map.values()]
}
export function validateAssetExtraction(parsed) {
  if(!parsed||!Array.isArray(parsed.characters)||!Array.isArray(parsed.scenes||parsed.locations)||!Array.isArray(parsed.props))
    throw Error('资产提取结果格式不完整，旧资产未修改')
  return parsed
}
export function replaceExtractedAssets(extracted,oldAssets,makeId,nowIso) {
  const used=new Set()
  const next=mergeExtractedAssets(extracted).map(item=>{
    const previous=(oldAssets||[]).find(a=>!used.has(a.id)&&a.type===item.type&&(a.name===item.name||item.aliases?.includes(a.name)||a.aliases?.includes(item.name)))
    if(previous)used.add(previous.id)
    const a={...item,id:previous?.id||makeId('dasset'),assetId:previous?.assetId||'',src:previous?.src||'',createdAt:previous?.createdAt||nowIso()}
    if(previous)for(const key of ['storyCode','faceRef','outfitRef','sheet','useSheet'])if(previous[key]!=null)a[key]=previous[key]
    if(previous?.locked){
      for(const key of ['name','appearance','summary','outfit','voice','owner','imagePrompt','states','forbiddenStates','textPolicy','sizeAnchor','subjectNo'])if(previous[key]!==undefined)a[key]=previous[key]
      a.locked=true
      if(previous.looks?.length){const variants=new Map((previous.variants||[]).map(v=>[v.label,v]));for(const look of previous.looks)variants.set(look.name,{label:look.name,promptDelta:look.outfit||look.imagePrompt||look.name});for(const v of a.variants||[])if(!variants.has(v.label))variants.set(v.label,v);a.variants=[...variants.values()]}
    }
    if(item.type==='character'){
      a.looks=a.variants.map(v=>{
        const prior=previous?.looks?.find(l=>l.name===v.label)
        const look={id:prior?.id||makeId('look'),name:v.label,outfit:v.promptDelta,imagePrompt:'',assetId:prior?.assetId||'',src:prior?.src||'',sheet:prior?.sheet||null,useSheet:prior?.useSheet||false}
        if(prior?.storyVariantCode)look.storyVariantCode=prior.storyVariantCode
        if(prior?.outfitRef)look.outfitRef=prior.outfitRef
        if(previous?.locked&&prior)return {...look,...prior}
        return look
      })
      if(a.looks.some(l=>l.name===previous?.activeLookName))a.activeLookName=previous.activeLookName
    }
    return a
  })
  return [...next,...(oldAssets||[]).filter(a=>a.locked&&!used.has(a.id))]
}
