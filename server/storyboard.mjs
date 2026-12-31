import { scriptScenes, scriptRevision } from './productionScenes.mjs'
/**
 * 服务端分块拆镜引擎（storyboard.split）
 * - 按场次 / Token 预算自动切块
 * - 每块拆完立刻持久化 checkpoint 到 SQLite，失败/重启/重试从已完成分块继续，不重做已完成块
 * - 按分块文本按需注入出场资产，大幅降低输入 Token
 * - 截断/JSON 不完整时自动二分缩小批次重试
 * - 完成后写入 story_shots 规范表，并同步回写对应 dramas 剧集
 */
import crypto from 'node:crypto'
import { bindShotReferences } from './referenceBindings.mjs'
import { computeTokenBudget, estimateTokens } from './context.mjs'
import { resolveChannelConfig, loadLocalSkillBody, parseLlmJson, serverChatCompletion, updateDramaInDb, getModelBudget, getTextConcurrencyLimit } from './llm.mjs'
import { assetDescription, selectRelevantAssets, resolveEntityIdsForShot } from './storyMemory.mjs'

const nowIso = () => new Date().toISOString()

export function splitStoryboardScript(scriptText, { maxChars = 2400, maxScenes = 2 } = {}) {
  const text = String(scriptText || '').trim()
  if (!text) return []
  const sceneRe = /^\s*(?:#{1,6}\s*|\*\*)?(?:(?:第\s*)?[\d一二三四五六七八九十百零两]+\s*场(?:\s|[:：、.．]|$)|场(?:次|景)?\s*[\d一二三四五六七八九十百零两]+(?:\s|[:：、.．]|$)|(?:Scene|SCENE)\s+\d+\b|\d+[-－]\d+\s|(?:INT|EXT)\.\s)/i
  const scenes = []
  let buffer = ''
  let seenScene = false
  for (const line of text.split('\n')) {
    if (sceneRe.test(line)) {
      if (seenScene && buffer.trim()) { scenes.push(buffer); buffer = '' }
      seenScene = true
    }
    buffer += (buffer ? '\n' : '') + line
  }
  if (buffer.trim()) scenes.push(buffer)

  const units = []
  for (const part of scenes) {
    let remaining = part
    while (remaining.length > maxChars) {
      const candidate = remaining.slice(0, maxChars)
      const cut = Math.max(
        candidate.lastIndexOf('\n'),
        candidate.lastIndexOf('。'),
        candidate.lastIndexOf('！'),
        candidate.lastIndexOf('？'),
        candidate.lastIndexOf('；'),
      )
      let end = cut >= maxChars / 3 ? cut + 1 : maxChars
      if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--
      units.push({ text: remaining.slice(0, end), full: true })
      remaining = remaining.slice(end)
    }
    if (remaining.trim()) units.push({ text: remaining, full: part.length > maxChars })
  }

  const chunks = []
  let current = []
  let length = 0
  for (const unit of units) {
    if (current.length && (unit.full || current.length >= maxScenes || length + unit.text.length + 1 > maxChars)) {
      chunks.push(current.join('\n'))
      current = []
      length = 0
    }
    current.push(unit.text)
    length += unit.text.length + 1
    if (unit.full) {
      chunks.push(current.join('\n'))
      current = []
      length = 0
    }
  }
  if (current.length) chunks.push(current.join('\n'))
  return chunks
}

function normalizeShot(s, i, maxShotSeconds) {
  const duration = Number(s?.duration)
  if(!Number.isFinite(duration)||duration<3||duration>Number(maxShotSeconds)) throw Error('分镜时长不合法：必须为 3–'+maxShotSeconds+' 秒，超长动作须拆为连续镜头')
  return {
    id: `shot_${Date.now()}_${i}_${crypto.randomBytes(2).toString('hex')}`,
    clipId: s?.clipId,
    clipDuration: s?.clipDuration,
    startAt: s?.startAt,
    referenceImages: Array.isArray(s?.referenceImages) ? s.referenceImages : [],
    transition: String(s?.transition || '').trim(),
    title: String(s?.title || `镜头 ${i + 1}`).trim(),
    sceneName: String(s?.sceneName || s?.scene || '').trim(),
    characters: Array.isArray(s?.characters) ? s.characters.map(String) : [],
    characterLooks:s?.characterLooks&&typeof s.characterLooks==='object'&&!Array.isArray(s.characterLooks)?s.characterLooks:{},
    props: Array.isArray(s?.props) ? s.props.map(String) : [],
    propLedger:s?.propLedger||s?.prop_ledger||s?.ledger||null,
    duration,
    shotSize: String(s?.shotSize || '中景').trim(),
    cameraMove: String(s?.cameraMove || '平稳运镜').trim(),
    blocking: String(s?.blocking || '').trim(),
    dialogue: String(s?.dialogue || '').trim(),
    description: String(s?.description || '').trim(),
    keyframePrompt: String(s?.keyframePrompt || s?.description || '').trim(),
    videoPrompt: String(s?.videoPrompt || s?.description || '').trim(),
    driveMode: 'reference',
    keyframeAssetId: '',
    keyframeSrc: '',
    videoUrl: '',
    lastFrameUrl: '',
    chainDepth: 0,
    includeExport: true,
    status: 'idle',
    error: '',
    progressText: '',
  }
}

export function normalizeStoryboardPayload(parsed, maxShotSeconds = 10) {
  const clips = Array.isArray(parsed?.clips) ? parsed.clips
    : [{ shots: Array.isArray(parsed) ? parsed : parsed?.shots }]
  let index = 0
  return clips.flatMap((clip, i) => {
    if (!Array.isArray(clip?.shots) || !clip.shots.length) throw new Error(`第 ${i + 1} 个片段缺少分镜 JSON`)
    return clip.shots.map(shot => {
      if (!shot || typeof shot !== 'object' || Array.isArray(shot)) throw new Error('分镜 JSON 格式错误')
      return normalizeShot({
        ...shot,
        clipId: clip.clipId ?? shot.clipId ?? (parsed?.clips ? i + 1 : null),
        clipDuration: Number(clip.duration || shot.clipDuration) || null,
        referenceImages: shot.referenceImages ?? clip.referenceImages,
        transition: String(shot.transition || '').trim().toUpperCase(),
      }, index++, maxShotSeconds)
    })
  })
}

function applyAutoChain(shots, enabled = true) {
  if (!Array.isArray(shots)) return shots
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i]
    if (i === 0 || !enabled) {
      if (s.driveMode === 'prev_frame') s.driveMode = 'reference'
      continue
    }
    const prev = shots[i - 1]
    const sameScene = Boolean(prev?.sceneName?.trim() && prev.sceneName.trim() === s?.sceneName?.trim() && (!prev.sceneNum||!s.sceneNum||prev.sceneNum===s.sceneNum) && (!s.transition || s.transition === 'CONTINUE'))
    if (sameScene) {
      if (!s.keyframeAssetId && !s.keyframeSrc) s.driveMode = 'prev_frame'
    } else if (s.driveMode === 'prev_frame') {
      s.driveMode = 'reference'
    }
  }
  return shots
}

/** 创建 storyboard.split 后台任务处理器 */
export function createSplitStoryboardHandler({ dbStore, skillsDir }) {
  return async function splitStoryboard(task, ctx) {
    const p = task.payload || {}
    const channel = {...resolveChannelConfig(dbStore,p.channelId),signal:ctx.signal}
    const model = String(p.model || '').trim()
    if (!model) throw new Error('未指定文本模型')

    const scriptText = String(p.scriptText || '').trim()
    const originalEpisode=p.dramaId&&p.episodeId?dbStore.getDramaItem(p.dramaId)?.episodes?.find(e=>e.id===p.episodeId):null
    if(p.dramaId&&p.episodeId&&!originalEpisode)throw Error('剧集不存在')
    if(originalEpisode&&p.expectedScript!==undefined&&String(originalEpisode.rewrittenScript||originalEpisode.sourceText||'').trim()!==String(p.expectedScript).trim())throw Error('剧本已修改，请重新提交拆镜')
    if (!scriptText) throw new Error('剧本内容为空，无法拆镜')

    const maxShotSeconds = Math.max(3, Number(p.maxShotSeconds) || 10)
    const aspect = String(p.aspect || '9:16')
    const stylePrompt = String(p.stylePrompt || '')
    const allAssets = Array.isArray(p.assets) ? p.assets : []
    const skillBody = p.skillBody || loadLocalSkillBody(skillsDir, p.skillId, 'storyboard')

    // 使用 context.mjs 动态预算计算块大小与单次最大输出
    const budget = getModelBudget(channel,model,{
      contextWindow: p.contextWindow,
      maxOutputTokens: p.maxOutputTokens || 16384,
      reasoningReserve: p.reasoningReserve || 2048,
    })
    const maxChunkChars = Math.max(900, Math.min(2600, Math.floor(budget.availableInput * 0.38)))

    // 复用断点中的分块列表，确保重启/重试后索引严格一致
    const prevCp = task.checkpoint && typeof task.checkpoint === 'object' ? task.checkpoint : {}
    const units=scriptScenes(scriptText,p.episodeId).flatMap(scene=>splitStoryboardScript(scene.scriptText,{maxChars:maxChunkChars,maxScenes:1}).map(text=>({text,index:scene.index})))
    const chunks = Array.isArray(prevCp.chunks)&&prevCp.chunks.length?prevCp.chunks:units.map(x=>x.text)
    if (!chunks.length) throw new Error('未切分出有效剧本内容')
    const sceneIndices=Array.isArray(prevCp.sceneIndices)?prevCp.sceneIndices:chunks.length===units.length?units.map(x=>x.index):chunks.map((_,i)=>i+1)
    const completedChunks = { ...(prevCp.completedChunks || {}) }
    const countDone = () => Object.keys(completedChunks).length
    const countShots = () => Object.values(completedChunks).reduce((sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0)
    const modelLimit=getTextConcurrencyLimit(channel,model)
    const requestedLimit=Number(p.concurrency)>0?Math.floor(Number(p.concurrency)):modelLimit
    const pendingIndices=chunks.map((_,i)=>i).filter(i=>!Array.isArray(completedChunks[String(i)]))
    const pool=Math.max(1,Math.min(modelLimit,requestedLimit,pendingIndices.length||1))
    // Each entry is an independently scheduled block; phases describe actual
    // model-slot acquisition, not merely the number of workers waiting on it.
    const live=new Map()
    let cursor=0
    const progressText=()=>{
      const running=[...live.values()].filter(x=>x==='running').length
      const queued=[...live.values()].filter(x=>x==='queued').length+Math.max(0,pendingIndices.length-cursor)
      const retry=[...live.values()].filter(x=>x==='retry').length
      return `拆镜 ${countDone()}/${chunks.length} 块 · ${countShots()} 镜 · 执行 ${running}/${pool} · 待 ${queued}${retry?' · 重试 '+retry:''}`
    }
    const reportPhase=(idx,phase)=>{
      if(live.get(idx)===phase)return
      live.set(idx,phase)
      ctx.updateProgress({current:countDone(),total:chunks.length,msg:progressText()})
    }

    const contexts = chunks.map((_, i) => (i === 0
      ? ''
      : `\n上一块剧本结尾（仅用于衔接人物位置、道具状态与剧情进度，禁止重复生成其中内容）：\n${chunks[i - 1].slice(-600)}`))

    const saveCheckpoint = (msg) => {
      ctx.updateProgress({
        current: countDone(),
        total: chunks.length,
        msg,
        checkpoint: { chunks, sceneIndices, completedChunks },
      })
    }

    saveCheckpoint(countDone() > 0
      ? `从断点恢复：已完成 ${countDone()}/${chunks.length} 块（${countShots()} 镜）…`
      : `开始拆镜：共 ${chunks.length} 块（每批目标 ${budget.shotsPerBatch} 镜）`)

    function buildSystemForChunk(chunkText,idx) {
      const scoped=allAssets.filter(a=>a.sources?.some(s=>s.episodeId===p.episodeId&&s.sceneIndex===sceneIndices[idx]))
      const relevant=[...new Map([...scoped,...selectRelevantAssets(allAssets,chunkText)].map(a=>[a.id||a.storyCode||a.type+':'+a.name,a])).values()]
      const assetList = relevant.length
        ? relevant.map((a) => `- [${a.type || a.kind}] ${a.name}（资产ID:${a.id||a.storyCode||a.name}）：${assetDescription(a)}${a.type==='character'?'；可用造型：基础造型、'+[...(a.looks||[]).map(v=>v.name),...(a.variants||[]).map(v=>v.label||v.name||v)].filter(Boolean).join('、'):''}`).join('\n')
        : '（暂未提取资产，可直接按剧本中的角色与场景命名）'
      return [
        skillBody || '将剧本拆解为分镜 JSON：{ "shots": [...] }。',
        `\n# 制作参数\n- 画幅比例：${aspect}\n- 单镜时长 3–${maxShotSeconds} 秒（动作完整优先，短对白/反应镜头3–5秒，连续动作可接近时长上限，不统一写成5秒；超过必须拆成连续镜头）\n- 单次建议产出：${budget.shotsPerBatch} 镜以内（保证完整输出不截断）`,
        stylePrompt ? `\n# 全局画风\n${stylePrompt}` : '',
        '输出精简合法 JSON（不缩进、不重复模板化画质词）；description 写本镜叙事动作，keyframePrompt 写开场静态构图，videoPrompt 保留可直接拍摄的动态动作、运镜、对白与参考名。不要在各字段机械复述同一段内容，不删减剧情、对白或镜头。',
        '\n# 角色服装连续性\n每镜输出 characterLooks 对象，仅在剧本明确换装或指定服装时用角色标准名为键、已建档造型名称为值；明确换回基础服装时值为“基础造型”。未换装时省略键，由程序沿时间线继承。禁止将一人的服装套给其他角色。',
        `\n# 本块相关资产（共 ${relevant.length}/${allAssets.length} 项，referenceImages 必须按 Picture 顺序填写上述真实资产ID，禁止自造设定图/夜景图名称；videoPrompt 使用 @标准名 引用）\n${assetList}`,
      ].filter(Boolean).join('\n')
    }

    async function processChunk(chunk, label, previousContext, idx, depth = 0) {
      let lastErr
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (ctx.isCancelled()) return []
        const system = buildSystemForChunk(chunk,idx)
        const userContent = `只拆解当前剧本分块内的全部内容，保持原顺序、对白和动作，不重复上一块，不遗漏结尾。严格输出完整 JSON。${previousContext}\n\n${chunk}`
        const inputEst = estimateTokens(system) + estimateTokens(userContent) + 32
        if (inputEst > budget.availableInput && depth < 4 && chunk.length >= 400) {
          const smaller = splitStoryboardScript(chunk, { maxChars: Math.ceil(chunk.length / 2), maxScenes: 1 })
          if (smaller.length > 1) {
            const sub = []
            for (let j = 0; j < smaller.length; j++) {
              const subCtx = j === 0 ? previousContext : `\n上一小块结尾（仅衔接）：\n${smaller[j - 1].slice(-500)}`
              sub.push(...await processChunk(smaller[j], `${label}.${j + 1}`, subCtx, idx, depth + 1))
            }
            return sub
          }
        }
        if (inputEst > budget.availableInput) throw new Error('当前分块和必要资产超过模型输入预算，请缩短技能或调整模型上下文')
        try {
          const raw = await serverChatCompletion(channel, model, [
            { role: 'system', content: system },
            { role: 'user', content: userContent },
          ], {
            temperature: 0.4,
            maxTokens: budget.maxOutputTokens,
            requireComplete: true,
            onPhase:phase=>reportPhase(idx,phase),
          })
          const parsed = parseLlmJson(raw, { strict: true })
          const normalized = normalizeStoryboardPayload(parsed, maxShotSeconds)
          if (!normalized.length || normalized.some((s) => !s.videoPrompt && !s.description)) {
            throw new Error('当前块未返回有效分镜')
          }
          return normalized
        } catch (err) {
          lastErr = err
          if(ctx.isCancelled())return []
          if([401,403,404].includes(err.status))throw err
          reportPhase(idx,'retry')
          if (err.code === 'OUTPUT_LIMIT' || /截断|JSON|输出|context.*length|token.*limit/i.test(err.message || '')) {
            if (depth < 4 && chunk.length >= 320) {
              const smaller = splitStoryboardScript(chunk, { maxChars: Math.ceil(chunk.length / 2), maxScenes: 1 })
              if (smaller.length > 1) {
                const sub = []
                for (let j = 0; j < smaller.length; j++) {
                  const subCtx = j === 0 ? previousContext : `\n上一小块结尾（仅衔接）：\n${smaller[j - 1].slice(-500)}`
                  sub.push(...await processChunk(smaller[j], `${label}.${j + 1}`, subCtx, idx, depth + 1))
                }
                return sub
              }
            }
          }
          if (attempt < 3) {
            const rateLimited = err.status === 429 || /429|rate.?limit|too many/i.test(err.message || '')
            await new Promise((r) => setTimeout(r, (rateLimited ? 2500 : 400) * attempt))
          }
        }
      }
      throw new Error(`第 ${label} 块拆镜失败：${lastErr?.message || lastErr}`)
    }

    // 并发上限来自文本渠道/模型配置及可选全局进程上限，显式请求只允许进一步收紧。
    let failure = null

    async function worker() {
      while (!failure && !ctx.isCancelled() && cursor < pendingIndices.length) {
        const idx = pendingIndices[cursor++]
        reportPhase(idx,'queued')
        try {
          const shots = await processChunk(chunks[idx], String(idx + 1), contexts[idx], idx)
          if (ctx.isCancelled()) return
          completedChunks[String(idx)] = shots
          live.delete(idx)
          saveCheckpoint(progressText())
        } catch (err) {
          live.delete(idx)
          failure = failure || err
        }
      }
    }

    await Promise.all(Array.from({ length: pool }, worker))
    if (ctx.isCancelled()) return { cancelled: true, completedChunks: countDone(), totalChunks: chunks.length }
    if (failure) throw failure
    if(originalEpisode){const live=dbStore.getDramaItem(p.dramaId)?.episodes?.find(e=>e.id===p.episodeId);if(!live||String(live.rewrittenScript||live.sourceText||'').trim()!==String(originalEpisode.rewrittenScript||originalEpisode.sourceText||'').trim()||JSON.stringify(live.shots||[])!==JSON.stringify(originalEpisode.shots||[]))throw Error('拆镜期间剧本或旧分镜已修改，未覆盖最新内容')}

    // 按块序合并并重排 clipId / 镜号
    const merged = []
    let nextClipId = 1
    for (let i = 0; i < chunks.length; i++) {
      const list = completedChunks[String(i)] || []
      const clipMap = new Map()
      for (const s of list) {
        const copy = { ...s, sceneNum: sceneIndices[i] || 1, sceneId:String(p.episodeId||'')+':scene:'+(sceneIndices[i]||1) }
        if (copy.clipId == null) copy.clipId = nextClipId++
        else {
          const key = String(copy.clipId)
          if (!clipMap.has(key)) clipMap.set(key, nextClipId++)
          copy.clipId = clipMap.get(key)
        }
        if (/^镜头\s*\d+$/.test(copy.title)) copy.title = '镜头 ' + (merged.length + 1)
        merged.push(copy)
      }
    }
    applyAutoChain(merged, p.autoChainSameScene !== false)

    // 1. 逐镜落库 story_shots 规范表（解析并绑定真实资产/变体 ID，如 L001_V2 / C001_V1 / P001）
    const projectId = String(p.projectId || p.dramaId || '')
    const epNum = Number(p.episodeNum) || 1
    const storyAssets = projectId ? dbStore.listStoryAssets(projectId) : []
    const previousLooks = new Map()
    // 从更早剧集的实际分镜读取已确认状态，绝不读取未来集。
    const drama = p.dramaId ? dbStore.getDramaItem(p.dramaId) : null
    const priorEpisodes=(drama?.episodes||[]).filter(e=>Number(e.index)<epNum).sort((a,b)=>Number(a.index)-Number(b.index))
    const remember=code=>{const a=storyAssets.find(a=>a.kind==='character'&&(a.code===code||a.variants?.some(v=>v.code===code)));if(a)previousLooks.set(a.code,code)}
    for(const e of priorEpisodes)for(const shot of e.shots||[]){
      for(const code of shot.characterVariantIds||[])remember(code)
      for(const invalid of shot.unresolvedLooks||[]){const a=storyAssets.find(x=>x.kind==='character'&&x.name===invalid.name);if(a)previousLooks.set(a.code,invalid)}
      for(const [assetId,name] of Object.entries(shot.looks||{})){
        if(!name)continue
        const asset=drama.assets?.find(a=>a.id===assetId)
        if(!asset?.storyCode)continue
        const code=name==='__base__'?asset.storyCode:asset.looks?.find(v=>v.name===name)?.storyVariantCode
        if(code)remember(code)
      }
    }
    let priorCodes=[]
    for (const s of merged) {
      bindShotReferences(s,allAssets)
      const ids = resolveEntityIdsForShot(storyAssets, s, previousLooks)
      s.locationVariantId = ids.locationVariantId
      s.characterVariantIds = ids.characterVariantIds
      s.unresolvedLooks=ids.unresolvedLooks
      s.propIds = ids.propIds
      // 同一演员明确换装时，不能再把上一镜旧衣服尾帧作为第一帧。
      const baseOf=code=>String(code).replace(/_V\d+$/,'')
      const changed=ids.characterVariantIds.some(code=>priorCodes.some(prev=>baseOf(prev)===baseOf(code)&&prev!==code))
      if((changed||ids.unresolvedLooks.length)&&s.driveMode==='prev_frame'){s.driveMode='reference';s.transition='CUT'}
      priorCodes=ids.characterVariantIds
    }

    if (projectId) {
      dbStore.withTx(() => {
        dbStore.db.prepare('DELETE FROM story_shots WHERE project_id = ? AND episode_num = ?').run(projectId, epNum)
        const ins = dbStore.db.prepare(`
          INSERT INTO story_shots
            (id, project_id, scene_id, episode_num, scene_num, shot_index, shot_code,
             location_variant_id, character_variant_ids, prop_ids, duration, camera, action, dialogue,
             prompt, keyframe_url, video_url, last_frame_url, status, data_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', 'draft', ?, ?)
        `)
        const now = nowIso()
        merged.forEach((s, idx) => {
          const shotCode = `E${String(epNum).padStart(2, '0')}_${String(idx + 1).padStart(3, '0')}`
          ins.run(
            s.id, projectId, String(dbStore.getStoryScene(projectId,epNum,s.sceneNum)?.id||p.sceneId||''), epNum, s.sceneNum||1, idx + 1, shotCode,
            s.locationVariantId || s.sceneName || '',
            JSON.stringify(s.characterVariantIds?.length ? s.characterVariantIds : (s.characters || [])),
            JSON.stringify(s.propIds?.length ? s.propIds : (s.props || [])),
            s.duration || 5, `${s.shotSize || ''} ${s.cameraMove || ''}`.trim(), s.description || '',
            s.dialogue || '', s.videoPrompt || '', JSON.stringify(s), now,
          )
        })
      })
    }

    // 2. 同步回写 dramas 集合中对应剧集的 shots（即使浏览器关闭也直接落盘）
    if (p.dramaId && p.episodeId) {
      updateDramaInDb(dbStore, p.dramaId, (drama) => {
        const ep = (drama.episodes || []).find((e) => e.id === p.episodeId)
        if (!ep) return
        ep.shots = merged
        ep.storyboardRevision=scriptRevision(scriptText)
        if (ep.autoChainSameScene === undefined) ep.autoChainSameScene = true
        ep.updatedAt = nowIso()
      })
    }

    ctx.updateProgress({
      current: chunks.length,
      total: chunks.length,
      msg: `拆镜完成：共 ${chunks.length} 块 · ${merged.length} 镜`,
      checkpoint: { chunks, sceneIndices, completedChunks, done: true },
    })

    return {
      dramaId: p.dramaId || '',
      episodeId: p.episodeId || '',
      shotCount: merged.length,
      chunkCount: chunks.length,
      shots: merged,
    }
  }
}

/** Explicitly discard only one episode's old timeline and split checkpoints. */
export function clearEpisodeShots(dbStore,dramaId,episodeId){
  return dbStore.withTx(()=>{
    const drama=dbStore.getDramaItem(dramaId)
    const episode=drama?.episodes?.find(ep=>ep.id===episodeId)
    if(!episode)return {status:404,error:'项目或剧集不存在'}
    // Other tasks in the same project may read this timeline as continuity context.
    const active=dbStore.db.prepare("SELECT id FROM pipeline_tasks WHERE project_id=? AND status IN ('queued','running') LIMIT 1").get(dramaId)
    if(active)return {status:409,error:'本项目有后台任务正在执行，请等待完成或取消后再清空'}
    const allTasks=dbStore.db.prepare(`SELECT id,json_extract(payload_json,'$.episodeId') AS episode_id,
      COALESCE(json_extract(payload_json,'$.episodeNum'),1) AS episode_num
      FROM pipeline_tasks WHERE project_id=? AND kind='storyboard.split'
      AND (json_extract(payload_json,'$.dramaId')=? OR json_extract(payload_json,'$.dramaId') IS NULL)`).all(dramaId,dramaId)
    const tasks=allTasks.filter(t=>t.episode_id===episodeId)
    const numOf=ep=>{
      const title=String(ep?.title||'')
      const m=title.match(/第\s*(\d+)\s*集/)||title.match(/(?:ep|e)\s*0*(\d+)/i)||title.match(/(\d+)/)
      return m?Number(m[1]):100000
    }
    const projectId=drama.novelProjectId||drama.id
    const numbers=new Set([numOf(episode),...tasks.map(t=>Number(t.episode_num)||1)])
    const otherNumbers=new Set([
      ...drama.episodes.filter(ep=>ep.id!==episodeId).map(numOf),
      ...allTasks.filter(t=>t.episode_id!==episodeId).map(t=>Number(t.episode_num)||1)
    ])
    // The normalized table is keyed by episode number, not episode ID.
    // If legacy titles collide, only remove exact known shot IDs instead.
    const sharedProject=dbStore.db.prepare("SELECT id FROM dramas WHERE id<>? AND (id=? OR json_extract(data,'$.novelProjectId')=?) LIMIT 1").get(dramaId,projectId,projectId)
    for(const n of numbers)if(!sharedProject&&!otherNumbers.has(n)){
      dbStore.db.prepare('DELETE FROM story_shots WHERE project_id=? AND episode_num=?').run(projectId,n)
    }
    const removeShot=dbStore.db.prepare('DELETE FROM story_shots WHERE project_id=? AND id=?')
    const removed=episode.shots?.length||0
    for(const shot of episode.shots||[])if(shot.id)removeShot.run(projectId,shot.id)
    // Old terminal tasks must not be resumable after an explicit reset.
    for(const task of tasks){
      const full=dbStore.getPipelineTask(task.id)
      for(const shot of full?.result?.shots||[])if(shot.id)removeShot.run(projectId,shot.id)
      for(const block of Object.values(full?.checkpoint?.completedChunks||{})){
        if(Array.isArray(block))for(const shot of block)if(shot.id)removeShot.run(projectId,shot.id)
      }
      dbStore.db.prepare('DELETE FROM pipeline_task_chunks WHERE task_id=?').run(task.id)
      dbStore.db.prepare('DELETE FROM pipeline_tasks WHERE id=?').run(task.id)
    }
    const updatedAt=nowIso()
    Object.assign(episode,{shots:[],exportedUrl:'',exportedDuration:0,updatedAt})
    drama.updatedAt=updatedAt
    dbStore.upsertCollectionItem('dramas',drama)
    return {status:200,episodeId,shots:[],exportedUrl:'',exportedDuration:0,updatedAt,removed,clearedTasks:tasks.length}
  })
}
