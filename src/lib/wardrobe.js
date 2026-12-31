// 角色身份、基础定妆、造型版本是不同记录。切换查看造型不能改写基础人物。
export const BASE_LOOK='__base__'
export const hasImage=ref=>Boolean(ref?.assetId||ref?.src)
export function activeLook(asset){return asset?.looks?.find(v=>v.name===asset.activeLookName)||null}
export function currentLook(asset){return activeLook(asset)||asset}
export function lookName(asset,look){return look===asset||!look?'基础造型':look.name}
export function makeLook(asset,name,id,outfit=''){
  const label=String(name||'').trim()
  if(!label||label===BASE_LOOK||asset.looks?.some(v=>v.name===label))throw Error('请填写不同的造型名称')
  return {id,name:label,outfit:String(outfit||'').trim(),imagePrompt:'',assetId:'',src:'',sheet:null,useSheet:false,expression:null}
}

/** Reference ordering is deliberate: face first, clothes second; never treat a garment photo as the whole character. */
export function buildRedrawSpec(asset,target=asset,style=''){
  const refs=[],rules=[]
  const add=(ref,name,rule)=>{
    if(!hasImage(ref))return
    const idx=refs.findIndex(x=>(ref.assetId&&x.assetId===ref.assetId)||(ref.src&&x.src===ref.src))
    let num=idx+1
    if(idx<0){refs.push({assetId:ref.assetId||'',src:ref.src||'',name});num=refs.length}
    rules.push(`参考图 ${num}（${name}）：${rule}`)
  }
  if(asset.type==='character'){
    const face=hasImage(asset.faceRef)?asset.faceRef:hasImage(asset)?asset:hasImage(target)?target:null
    if(target!==asset&&!face)throw Error('请先上传人脸或生成基础定妆图，再制作其他服装版本')
    add(face,'人物身份','锁定脸部五官、脸型、年龄与身份；不要照搬背景、姿势或参考图原服装。')
    add(target.outfitRef,'服装','只提取服装款式、颜色、材质、配饰；不要继承服装图中模特的脸或身体身份。')
  }
  const outfit=target.outfit||''
  const base=String(target.imagePrompt|| (target===asset?asset.appearance||asset.name:asset.appearance||asset.name)||'').trim()
  const desc=[base,target!==asset?'身份不变，以下目标服装覆盖原基础造型的任何冲突服装描述。':'',outfit&&!base.includes(outfit)?'服装：'+outfit:'',style&&!base.includes(style.slice(0,8))?style:'',rules.length?'【参考图使用规则】\n'+rules.join('\n'):''].filter(Boolean).join('\n')
  return {prompt:desc,refs,mode:refs.length?'edit':'text'}
}

export function characterInShot(asset,shot){
  return (shot.characters||[]).some(n=>n===asset.name||asset.aliases?.includes(n)||n===asset.storyCode)
    || (shot.referenceImages||[]).some(n=>String(n).replace(/^@/,'')===asset.name)
    || (shot.characterVariantIds||[]).some(code=>asset.storyCode&&(String(code)===asset.storyCode||String(code).startsWith(asset.storyCode+'_V')))
    || String(shot.videoPrompt||'').includes('@'+asset.name)
}

/** Manual selection wins, then authoritative ID / explicit name. No fallback to a wrong costume. */
export function resolveShotLook(asset,shot){
  const manual=shot.looks?.[asset.id]
  if(manual===BASE_LOOK)return {look:asset,label:'基础造型'}
  const codes=[shot.locationVariantId,...(shot.characterVariantIds||[]),...(shot.propIds||[])].filter(Boolean).map(String)
  const code=asset.storyCode?codes.find(c=>c.startsWith(asset.storyCode+'_V')):''
  const hint=asset.type==='character'&&(shot.characterLooks?.[asset.name]||shot.characterLooks?.[asset.storyCode]||asset.aliases?.map(n=>shot.characterLooks?.[n]).find(Boolean)||shot.unresolvedLooks?.find(l=>l.name===asset.name)?.label)
  const label=manual||hint
  if(!manual&&!code&&(!hint||hint===BASE_LOOK||hint==='基础造型'))return {look:asset,label:'基础造型'}
  const look=(asset.looks||[]).find(v=>manual?v.name===manual||v.storyVariantCode===manual:code?v.storyVariantCode===code||v.name===hint:v.name===label||v.storyVariantCode===label)
  return look?{look,label:look.name}:{look:null,label:label||code||'指定造型'}
}
export function variantImage(look){return look?.useSheet&&hasImage(look.sheet)?look.sheet:look}

/** Apply a wardrobe to named shots only; do not delete any existing media. */
export function applyLookRange(episode,asset,lookName,start,end,isBusy=()=>false){
  const target=lookName===BASE_LOOK?asset:asset.looks?.find(v=>v.name===lookName)
  if(!target)throw Error('未找到指定造型')
  let changed=0,skipped=0,existingMedia=0
  const shots=episode.shots||[]
  for(let i=Math.max(0,start-1);i<Math.min(shots.length,end);i++){
    const s=shots[i]
    if(!characterInShot(asset,s))continue
    if(isBusy(s)||s.pendingJob){skipped++;continue}
    const prev=resolveShotLook(asset,s)
    if(s.looks?.[asset.id]===lookName)continue
    s.looks={...s.looks,[asset.id]:lookName}
    if(prev.look!==target){
      if(s.keyframeAssetId||s.keyframeSrc||s.videoUrl){existingMedia++;s.wardrobeFrameStale=!!(s.keyframeAssetId||s.keyframeSrc);s.wardrobeVideoStale=!!s.videoUrl}
    }
    if(s.driveMode==='prev_frame'){
      const previous=shots[i-1]
      if(!previous||resolveShotLook(asset,previous).look!==target)s.driveMode='reference'
    }
    changed++
  }
  return {changed,skipped,existingMedia}
}

export function wardrobePromptLocks(assets,shot){
  return (assets||[]).filter(a=>a.type==='character'&&characterInShot(a,shot)).map(a=>{
    const resolved=resolveShotLook(a,shot)
    return resolved.look&&resolved.look!==a&&resolved.look.outfit ? a.name+'：'+resolved.look.outfit : ''
  }).filter(Boolean).join('；')
}
