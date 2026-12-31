import { assetDetails, scriptScenes } from './productionScenes.mjs'
/**
 * 剧情记忆库与全剧资产圣经管理（server/storyMemory.mjs）
 * - 持久化记录每场的摘要、人物状态变化、未解伏笔
 * - 全剧资产（角色/场景/道具）去重归并并支持变体（variant）
 * - 按场次剧本内容按需筛选相关资产，大幅降低拆镜/扩写输入 Token
 */
import crypto from 'node:crypto'
import { resolveReferenceAsset, sceneStem } from './referenceBindings.mjs'

const nowIso = () => new Date().toISOString()
const makeId = (prefix) => `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`

export function assetDescription(a) {
  return [
    a.subjectNo && `<Subject ${a.subjectNo}>`,
    a.appearance || a.summary || a.basePrompt,
    a.outfit && `服装：${a.outfit}`,
    a.voice && `音色：${a.voice}`,
    a.owner && `所属：${a.owner}`,
    a.states?.length && '允许状态：'+a.states.join('、'),
    a.forbiddenStates?.length && '禁止状态：'+a.forbiddenStates.join('、'),
    a.textPolicy, a.sizeAnchor,
  ].filter(Boolean).join('，')
}

/** 规范化模型提取的资产数组，自动分配不冲突的 subjectNo */
export function normalizeExtractedAssets(parsed, existingAssets = []) {
  const subjects = new Map(
    existingAssets
      .filter((a) => a.type === 'character' && Number(a.subjectNo) > 0)
      .map((a) => [a.name, Number(a.subjectNo)]),
  )
  const used = new Set(subjects.values())

  function allocSubject(name, requested) {
    if (subjects.has(name)) return subjects.get(name)
    let n = Number(requested)
    if (!Number.isSafeInteger(n) || n < 1 || used.has(n)) {
      n = 1
      while (used.has(n)) n++
    }
    used.add(n)
    subjects.set(name, n)
    return n
  }

  const normalizeKind = (arr, type) => (Array.isArray(arr) ? arr : [])
    .filter((x) => x && String(x.name || '').trim())
    .map((x) => {
      const supplied = String(x.name).trim()
      const prior = existingAssets.find(a => a.type === type && (a.name === supplied || a.aliases?.includes(supplied) || x.aliases?.includes(a.name)))
      const name = prior?.name || supplied
      return {
        type,
        name,
        ...(type === 'character' ? {
          subjectNo: allocSubject(name, x.subjectNo),
          aliases: [...new Set([...(prior?.aliases || []), ...(Array.isArray(x.aliases) ? x.aliases.map(String).filter(Boolean) : []), ...(supplied !== name ? [supplied] : [])])].filter(a => a !== name),
          outfit: String(x.outfit || '').trim(),
          voice: String(x.voice || '').trim(),
        } : {}),
        ...(type === 'prop' ? { owner: String(x.owner || '').trim() } : {}),
        ...assetDetails(x),
        summary: String(x.summary || '').trim(),
        appearance: String(x.appearance || '').trim(),
        imagePrompt: String(x.imagePrompt || x.appearance || name).trim(),
        variants: Array.isArray(x.variants) ? x.variants : [],
      }
    })

  return [
    ...normalizeKind(parsed?.characters, 'character'),
    ...normalizeKind(parsed?.scenes || parsed?.locations, 'scene'),
    ...normalizeKind(parsed?.props, 'prop'),
  ]
}

/** 将提取的资产合并入规范化表 story_assets / story_asset_variants */
export function syncAssetsToStoryTables(dbStore, projectId, extractedList, {replace=false}={}) {
  if (!projectId || !Array.isArray(extractedList) || (!replace && !extractedList.length)) return { added: 0, updated: 0 }
  const existing = dbStore.listStoryAssets(projectId)
  const byKey = new Map()
  for (const a of existing) {
    byKey.set(`${a.kind}::${a.name.toLowerCase()}`, a)
    for (const al of a.aliases || []) {
      byKey.set(`${a.kind}::${String(al).toLowerCase()}`, a)
    }
  }
  const counts = { character: 0, location: 0, prop: 0 }
  for (const a of existing) counts[a.kind] = Math.max(counts[a.kind] || 0, Number(String(a.code).match(/\d+$/)?.[0]) || 0)

  const keptAssets=new Set(), keptVariants=new Set()
  const lastSeq=scope=>dbStore.db.prepare('SELECT last_value FROM story_asset_sequences WHERE project_id=? AND scope=?').get(projectId,scope)?.last_value||0
  const saveSeq=(scope,n)=>dbStore.db.prepare('INSERT INTO story_asset_sequences VALUES (?,?,?) ON CONFLICT(project_id,scope) DO UPDATE SET last_value=MAX(last_value,excluded.last_value)').run(projectId,scope,n)
  for(const kind of Object.keys(counts)){counts[kind]=Math.max(counts[kind],lastSeq(kind));saveSeq(kind,counts[kind])}
  let added = 0
  let updated = 0
  const now = nowIso()

  for (const item of extractedList) {
    const kind = item.type === 'scene' ? 'location' : (item.type === 'prop' ? 'prop' : 'character')
    const key = `${kind}::${item.name.toLowerCase()}`
    const candidate = byKey.get(key) || (item.aliases || []).map(al => byKey.get(`${kind}::${String(al).toLowerCase()}`)).find(Boolean)
    const hit=replace&&keptAssets.has(candidate?.id)?null:candidate
    let assetId = hit?.id || ''
    let code = hit?.code || ''

    if (hit) {
      const mergedAliases = [...new Set([...(replace?[]:hit.aliases || []), ...(item.aliases || [])])]
      const basePrompt = (replace?'':hit.basePrompt) || item.imagePrompt || item.appearance || ''
      const meta = replace ? {subjectNo:item.subjectNo,outfit:item.outfit,owner:item.owner,summary:item.summary,...assetDetails(item),locked:!!item.locked} : { ...(hit.meta || {}), subjectNo: item.subjectNo || hit.meta?.subjectNo, outfit: item.outfit || hit.meta?.outfit, owner: item.owner || hit.meta?.owner }
      dbStore.db.prepare(`
        UPDATE story_assets
        SET name=?, aliases_json = ?, base_prompt = ?, voice_id = CASE WHEN ? THEN ? ELSE COALESCE(NULLIF(voice_id, ''), ?) END, meta_json = ?, updated_at = ?
        WHERE id = ?
      `).run(replace?item.name:hit.name,JSON.stringify(mergedAliases), basePrompt,replace?1:0,item.voice||'',item.voice || '', JSON.stringify(meta), now, hit.id)
      const merged = { ...hit, aliases: mergedAliases, basePrompt, meta }
      for (const name of [hit.name, item.name, ...mergedAliases]) byKey.set(`${kind}::${String(name).toLowerCase()}`, merged)
      updated++
    } else {
      counts[kind] = (counts[kind] || 0) + 1
      saveSeq(kind,counts[kind])
      const prefix = kind === 'character' ? 'C' : (kind === 'location' ? 'L' : 'P')
      code = `${prefix}${String(counts[kind]).padStart(3, '0')}`
      assetId = makeId('sa')
      const meta = { subjectNo: item.subjectNo, outfit: item.outfit, owner: item.owner, summary: item.summary,...assetDetails(item),locked:!!item.locked }
      dbStore.db.prepare(`
        INSERT OR REPLACE INTO story_assets
          (id, project_id, code, kind, name, aliases_json, base_prompt, ref_asset_id, ref_url, voice_id, meta_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?)
      `).run(assetId, projectId, code, kind, item.name, JSON.stringify(item.aliases || []), item.imagePrompt || item.appearance || '', item.voice || '', JSON.stringify(meta), now)
      const addedAsset = { id: assetId, code, kind, name: item.name, aliases: item.aliases || [], basePrompt: item.imagePrompt || '', meta }
      for (const name of [item.name, ...(item.aliases || [])]) byKey.set(`${kind}::${String(name).toLowerCase()}`, addedAsset)
      added++
    }

    keptAssets.add(assetId)
    // 写入可选变体（如不同服装 / 昼夜）
    if (Array.isArray(item.variants) && item.variants.length && assetId && code) {
      const stored = dbStore.db.prepare('SELECT * FROM story_asset_variants WHERE project_id=? AND asset_id=?').all(projectId, assetId)
      let seq = Math.max(lastSeq(code), ...stored.map(v => Number(v.code.match(/_V(\d+)$/)?.[1]) || 0))
      saveSeq(code,seq)
      for (const v of item.variants) {
        const label = String(typeof v === 'string' ? v : (v?.label || v?.name || '')).trim()
        if (!label || label==='基础造型' || label==='__base__') continue
        const delta = String(typeof v === 'string' ? v : (v?.promptDelta || v?.prompt || label)).trim()
        const old = stored.find(x => x.label.trim().toLowerCase() === label.toLowerCase())
        if (old) {
          keptVariants.add(old.id)
          if(replace)dbStore.db.prepare('UPDATE story_asset_variants SET label=?,prompt_delta=?,updated_at=? WHERE id=?').run(label,delta,now,old.id)
          continue
        }
        const vCode = `${code}_V${++seq}`
        saveSeq(code,seq)
        const variantId=makeId('sav')
        dbStore.db.prepare(`
          INSERT INTO story_asset_variants
            (id, project_id, asset_id, code, label, prompt_delta, ref_asset_id, ref_url, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, '', '', ?)
        `).run(variantId, projectId, assetId, vCode, label, delta, now)
        stored.push({ id:variantId, code: vCode, label })
        keptVariants.add(variantId)
      }
    }
  }
  if(replace){
    for(const a of existing){
      // Record removed variant numbers before deleting them; old shot codes must never point at a new costume.
      saveSeq(a.code,Math.max(lastSeq(a.code),0,...a.variants.map(v=>Number(v.code.match(/_V(\d+)$/)?.[1])||0)))
      for(const v of a.variants)if(!keptVariants.has(v.id))dbStore.db.prepare('DELETE FROM story_asset_variants WHERE id=? AND project_id=?').run(v.id,projectId)
      if(!keptAssets.has(a.id))dbStore.db.prepare('DELETE FROM story_assets WHERE id=? AND project_id=?').run(a.id,projectId)
    }
  }
  return { added, updated }
}

/** Explicit clear operation: only the selected project's asset records and bindings. */
export function clearDramaAssets(dbStore,dramaId) {
  return dbStore.withTx(()=>{
    const drama=dbStore.getDramaItem(dramaId)
    if(!drama)return {status:404,error:'项目不存在'}
    const active=dbStore.db.prepare("SELECT id FROM pipeline_tasks WHERE project_id=? AND status IN ('queued','running') LIMIT 1").get(dramaId)
    if(active)return {status:409,error:'本项目有后台任务正在执行，请等待完成后再清空'}
    const removed=drama.assets?.length||0
    syncAssetsToStoryTables(dbStore,drama.novelProjectId||drama.id,[],{replace:true})
    drama.assets=[]
    drama.updatedAt=nowIso()
    dbStore.upsertCollectionItem('dramas',drama)
    return {status:200,assets:[],removed}
  })
}

/** 写入单场剧本记忆（摘要、人物状态变化、未解伏笔） */
export function recordSceneMemory(dbStore, {
  projectId,
  episodeNum = 1,
  sceneNum = 1,
  sceneCode = '',
  title = '',
  outline = '',
  scriptText = '',
  summary = '',
  states = [],
  foreshadows = [],
} = {}) {
  if (!projectId) return
  const now = nowIso()
  const code = sceneCode || `E${String(episodeNum).padStart(2, '0')}_S${String(sceneNum).padStart(2, '0')}`
  const existing = dbStore.getStoryScene(projectId, episodeNum, sceneNum)
  const sceneId = existing?.id || makeId('sc')

  return dbStore.withTx(() => {
  dbStore.db.prepare(`
    INSERT INTO story_scenes
      (id, project_id, episode_num, scene_num, scene_code, title, outline, script_text, summary, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'expanded', ?)
    ON CONFLICT(project_id, episode_num, scene_num) DO UPDATE SET
      title = COALESCE(NULLIF(excluded.title, ''), story_scenes.title),
      outline = COALESCE(NULLIF(excluded.outline, ''), story_scenes.outline),
      script_text = excluded.script_text,
      summary = excluded.summary,
      status = 'expanded',
      updated_at = excluded.updated_at
  `).run(sceneId, projectId, Number(episodeNum) || 1, Number(sceneNum) || 1, code, title, outline, scriptText, summary, now)

  const previousStates = dbStore.db.prepare('SELECT * FROM story_states WHERE project_id=? AND episode_num=? AND scene_num=?').all(projectId, Number(episodeNum)||1, Number(sceneNum)||1)
  const resolved = new Set(previousStates.filter(s => s.resolved).map(s => s.content))
  dbStore.db.prepare('DELETE FROM story_states WHERE project_id=? AND episode_num=? AND scene_num=?').run(projectId, Number(episodeNum)||1, Number(sceneNum)||1)
  const insState = dbStore.db.prepare(`
    INSERT INTO story_states (id, project_id, episode_num, scene_num, entity_code, state_type, content, resolved, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const allAssets = dbStore.listStoryAssets(projectId)
  const seen = new Set()
  for (const st of Array.isArray(states) ? states : []) {
    const content = String(typeof st === 'string' ? st : (st?.content || st?.state || '')).trim()
    if (!content) continue
    const entity = String(typeof st === 'object' ? (st.entityCode || st.entity || st.character || '') : '').trim()
    const canon = allAssets.find(a => a.kind === 'character' && (a.code === entity || a.name === entity || a.aliases?.includes(entity)))?.code || entity
    const key = canon + ':' + content
    if (seen.has(key)) continue
    seen.add(key)
    insState.run(makeId('st'), projectId, Number(episodeNum) || 1, Number(sceneNum) || 1, canon, 'character_state', content, 0, now)
  }
  for (const fs of Array.isArray(foreshadows) ? foreshadows : []) {
    const content = String(typeof fs === 'string' ? fs : (fs?.content || fs?.title || '')).trim()
    if (!content) continue
    if (seen.has('foreshadow:' + content)) continue
    seen.add('foreshadow:' + content)
    insState.run(makeId('st'), projectId, Number(episodeNum) || 1, Number(sceneNum) || 1, '', 'foreshadow', content, resolved.has(content) ? 1 : 0, now)
  }
  })
}

/** 按当前分块剧本内容精确筛选出场资产，避免把全书 60+ 资产全塞进 Prompt */
export function selectRelevantAssets(allAssets = [], chunkText = '') {
  if (!Array.isArray(allAssets) || !allAssets.length) return []
  if (allAssets.length <= 12 || !chunkText) return allAssets
  const text = String(chunkText)
  const matched = allAssets.filter((a) => {
    if (a.name && (text.includes(a.name)||((a.type==='scene'||a.kind==='location')&&sceneStem(a.name)!==a.name&&text.includes(sceneStem(a.name))))) return true
    if (Array.isArray(a.aliases) && a.aliases.some((al) => al && text.includes(al))) return true
    return false
  })
  return matched.length ? matched : allAssets.slice(0, 12)
}

/**
 * 将镜头中的场景名、角色名、道具名精确映射为规范化资产/变体 ID（如 L001_V2 / C001_V1 / P001）。
 * 若镜头描述/提示词命中某个变体标签（如“红衣”“夜晚”），优先绑定该变体 ID，否则绑定默认变体或主资产 code。
 */
export function resolveEntityIdsForShot(storyAssets = [], shot = {}, previousLooks = new Map()) {
  const assets = Array.isArray(storyAssets) ? storyAssets : []
  const contextText = `${shot.sceneName || ''} ${shot.description || ''} ${shot.videoPrompt || ''}`

  function matchAsset(kind, rawName) {
    const q = String(rawName || '').trim()
    if (!q) return null
    const lower = q.toLowerCase()
    const pool = assets.filter((a) => a.kind === kind)
    // 1. 精确匹配 code / variant code / name / alias
    for (const a of pool) {
      if (a.code?.toLowerCase() === lower || a.name?.toLowerCase() === lower) return { asset: a, forcedVariant: null }
      const vHit = (a.variants || []).find((v) => v.code?.toLowerCase() === lower)
      if (vHit) return { asset: a, forcedVariant: vHit }
      if ((a.aliases || []).some((al) => String(al).toLowerCase() === lower)) return { asset: a, forcedVariant: null }
    }
    // Only unique, qualified name matching; do not pick the first location variant.
    const resolved=resolveReferenceAsset(q,pool,shot)
    return resolved?{asset:resolved,forcedVariant:null}:null
  }

  function pickVariantCode(hit) {
    if (!hit?.asset) return ''
    if (hit.forcedVariant?.code) return hit.forcedVariant.code
    const variants = hit.asset.variants || []
    if (variants.length) {
      const labelHit = variants.find((v) => v.label && contextText.includes(v.label))
      if (labelHit?.code) return labelHit.code
      return hit.asset.code // 未命中具体版本时使用主资产，不擅自切换服装
    }
    return hit.asset.code
  }

  const locHit = matchAsset('location', shot.sceneName)
  const locationVariantId = pickVariantCode(locHit) || String(shot.locationVariantId || '')

  const charSet = new Set(), unresolvedLooks = []
  const hints=shot.characterLooks&&typeof shot.characterLooks==='object'&&!Array.isArray(shot.characterLooks)?shot.characterLooks:{}
  const names=[...new Set([...(Array.isArray(shot.characters)?shot.characters:[]),...Object.keys(hints)])]
  for(const cName of names){
    const hit=matchAsset('character',cName)
    if(!hit)continue
    const a=hit.asset, variants=a.variants||[]
    const hint=hints[cName]??hints[a.name]??hints[a.code]??a.aliases?.map(x=>hints[x]).find(Boolean)
    let code
    if(hint==='基础造型'||hint==='__base__')code=a.code
    else if(hint){
      code=variants.find(v=>v.label===hint||v.code===hint)?.code
      if(!code){const unresolved={name:a.name,label:String(hint)};unresolvedLooks.push(unresolved);previousLooks.set(a.code,unresolved);continue}
    }else if(hit.forcedVariant)code=hit.forcedVariant.code
    // 仅单人镜头可借助描述中的服装标签判定，避免多人镜头把一件红衣套给所有角色。
    else if(names.length===1)code=variants.find(v=>v.label&&contextText.includes(v.label))?.code
    const prior=previousLooks.get(a.code)
    if(!code&&prior&&typeof prior==='object'){unresolvedLooks.push(prior);continue}
    code ||= prior||a.code
    if(code!==a.code&&!variants.some(v=>v.code===code))code=a.code
    charSet.add(code)
    previousLooks.set(a.code,code)
  }

  const propSet = new Set()
  for (const pName of Array.isArray(shot.props) ? shot.props : []) {
    const hit = matchAsset('prop', pName)
    if (hit?.asset?.code) propSet.add(hit.asset.code)
  }

  return {
    locationVariantId,
    characterVariantIds: [...charSet],
    unresolvedLooks,
    propIds: [...propSet],
  }
}

// Keep the normalized asset registry and the actual workbench reference images
// connected. User-selected looks retain stable variant codes across re-extraction.
export function syncDramaAssetReferences(dbStore,drama) {
  const projectId=drama.novelProjectId||drama.id
  if(!projectId||!Array.isArray(drama.assets))return
  const kindOf=a=>a.type==='scene'?'location':a.type
  let registry=dbStore.listStoryAssets(projectId)
  const find=a=>registry.find(x=>x.kind===kindOf(a)&&(x.code===a.storyCode||x.name===a.name||x.aliases?.includes(a.name)))
  const newAssets=drama.assets.filter(a=>a.name&&['character','scene','prop'].includes(a.type)&&!find(a))
  if(newAssets.length) { syncAssetsToStoryTables(dbStore,projectId,newAssets);registry=dbStore.listStoryAssets(projectId) }
  for(const a of drama.assets){
    const hit=find(a);if(!hit)continue
    a.storyCode=hit.code
    // An actual reference from the workbench is authoritative for this asset.
    if((a.assetId||a.src)&&(a.assetId!==hit.refAssetId||a.src!==hit.refUrl)) dbStore.db.prepare('UPDATE story_assets SET ref_asset_id=?,ref_url=?,updated_at=? WHERE id=?')
      .run(a.assetId||'',a.src||'',nowIso(),hit.id)
    for(const look of a.looks||[]){
      if(!look.name)continue
      let variant=hit.variants.find(v=>v.code===look.storyVariantCode||v.label===look.name)
      if(!variant){
        syncAssetsToStoryTables(dbStore,projectId,[{...a,variants:[{label:look.name,promptDelta:look.appearance||look.imagePrompt||look.outfit||look.name}]}])
        registry=dbStore.listStoryAssets(projectId)
        variant=find(a)?.variants.find(v=>v.label===look.name)
      }
      if(!variant)continue
      look.storyVariantCode=variant.code
      look.id ||= 'look_'+variant.id
      if((look.assetId||look.src)&&(look.assetId!==variant.refAssetId||look.src!==variant.refUrl)) dbStore.db.prepare('UPDATE story_asset_variants SET ref_asset_id=?,ref_url=?,updated_at=? WHERE id=?')
        .run(look.assetId||'',look.src||'',nowIso(),variant.id)
    }
    if(a.type==='character'){
      const variants=find(a)?.variants||[]
      a.looks ||= []
      for(const v of variants){
        if(a.looks.some(l=>l.storyVariantCode===v.code||l.name===v.label))continue
        a.looks.push({id:'look_'+v.id,name:v.label,storyVariantCode:v.code,outfit:v.promptDelta||v.label,imagePrompt:'',assetId:v.refAssetId||'',src:v.refUrl||'',sheet:null,useSheet:false})
      }
    }
  }
}

// Manual edits change the canonical episode text, so outdated derived memory
// must not win over it. Keep IDs and media; only recompute facts on AI rewrite.
export function syncEditedScriptScenes(dbStore,previous,current){
  if(!previous||!current)return
  const projectId=current.novelProjectId||current.id
  for(const [i,ep] of (current.episodes||[]).entries()){
    const old=previous.episodes?.find(e=>e.id===ep.id)
    if(!old||old.rewrittenScript===ep.rewrittenScript)continue
    const before=scriptScenes(old.rewrittenScript),after=scriptScenes(ep.rewrittenScript)
    const episodeNum=Number(ep.index)||i+1
    for(const scene of after){
      if(before[scene.index-1]?.scriptText===scene.scriptText&&dbStore.getStoryScene(projectId,episodeNum,scene.index))continue
      recordSceneMemory(dbStore,{projectId,episodeNum,sceneNum:scene.index,title:scene.title,scriptText:scene.scriptText,summary:scene.scriptText.slice(-200)})
    }
    dbStore.db.prepare('DELETE FROM story_states WHERE project_id=? AND episode_num=? AND scene_num>?').run(projectId,episodeNum,after.length)
    dbStore.db.prepare("UPDATE story_scenes SET status='obsolete',script_text='',summary='' WHERE project_id=? AND episode_num=? AND scene_num>?").run(projectId,episodeNum,after.length)
  }
}
