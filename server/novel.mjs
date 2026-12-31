import { scriptScenes, replaceScene } from './productionScenes.mjs'
/**
 * 长篇小说分析、逐场扩写与全剧资产提取后端处理器（server/novel.mjs）
 * 注册 3 个任务处理器：
 *   - novel.analyze  : 整本小说分章切块 -> Map-Reduce 逐章分析摘要 -> 生成世界观与分集大纲（支持断点续跑）
 *   - scene.expand   : 按场/分块扩写剧本（带滚动记忆与 Token 预算控制）-> 写入 story_scenes/story_states & dramas
 *   - asset.extract  : 增量提取角色/场景/道具并全剧去重（含变体）-> 写入 story_assets & dramas
 */
import crypto from 'node:crypto'
import { projectAssetScripts, mergeExtractedAssets, validateAssetExtraction, replaceExtractedAssets } from './assetExtraction.mjs'
import { computeTokenBudget, trimToTokenBudget, estimateTokens, assembleSceneContext } from './context.mjs'
import { resolveChannelConfig, loadLocalSkillBody, parseLlmJson, serverChatCompletion, updateDramaInDb, getModelBudget } from './llm.mjs'
import { assetDescription, normalizeExtractedAssets, syncAssetsToStoryTables, recordSceneMemory, selectRelevantAssets, syncDramaAssetReferences } from './storyMemory.mjs'

const nowIso = () => new Date().toISOString()
const makeId = (prefix) => `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`

/** 按章回标题或固定字数把整本小说切分为章节列表 */
export function splitNovelIntoChapters(rawText, { maxChapterChars = 2800 } = {}) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!text) return []
  const chapterRe = /^\s*(?:第\s*[\d一二三四五六七八九十百千万零两]+\s*[章回节卷集]|Chapter\s+\d+|CHAPTER\s+\d+).*$/
  const rawChapters = []
  let curTitle = ''
  let curLines = []

  for (const line of text.split('\n')) {
    if (chapterRe.test(line.trim())) {
      if (curLines.join('\n').trim()) {
        rawChapters.push({ title: curTitle || `第 ${rawChapters.length + 1} 章`, text: curLines.join('\n').trim() })
      }
      curTitle = line.trim().slice(0, 60)
      curLines = []
    } else {
      curLines.push(line)
    }
  }
  if (curLines.join('\n').trim()) {
    rawChapters.push({ title: curTitle || `第 ${rawChapters.length + 1} 章`, text: curLines.join('\n').trim() })
  }

  // 如果单章过长，再按段落/句号切小，确保每次分析绝不爆 Token
  const out = []
  for (const ch of rawChapters) {
    if (ch.text.length <= maxChapterChars) {
      out.push(ch)
      continue
    }
    let rem = ch.text
    let part = 1
    while (rem.length > maxChapterChars) {
      const cand = rem.slice(0, maxChapterChars)
      const cut = Math.max(cand.lastIndexOf('\n'), cand.lastIndexOf('。'), cand.lastIndexOf('！'), cand.lastIndexOf('？'))
      const end = cut >= maxChapterChars / 3 ? cut + 1 : maxChapterChars
      out.push({ title: `${ch.title}（${part}）`, text: rem.slice(0, end).trim() })
      rem = rem.slice(end).trim()
      part++
    }
    if (rem) out.push({ title: `${ch.title}（${part}）`, text: rem })
  }
  return out.map((c, i) => ({ index: i + 1, title: c.title, text: c.text }))
}

/* ============================== 1. novel.analyze ============================== */

export function splitExpandedScenes(text) { return scriptScenes(text) }

export function allocateEpisodeSources(chapters, count) {
  const target = Math.max(1, Math.min(120, Math.floor(Number(count) || 1)))
  if (!chapters.length) return []
  // When episodes outnumber chapters, partition the longest chapter further; do not repeat its full source.
  const units = chapters.map(ch => ({ chapterIndex: ch.index, title: ch.title, text: ch.text }))
  while (units.length < target) {
    const best = units.reduce((b, x, i) => x.text.length > units[b].text.length ? i : b, 0)
    const unit = units[best]
    if (unit.text.length < 2) throw new Error('原文内容过少，无法划分指定集数')
    let mid = Math.floor(unit.text.length / 2)
    const cut = Math.max(unit.text.lastIndexOf('。', mid), unit.text.lastIndexOf('\n', mid))
    if (cut > mid / 2) mid = cut + 1
    if (/[\uD800-\uDBFF]/.test(unit.text[mid-1])) mid--
    if (mid < 1) mid = Math.floor(unit.text.length / 2)
    units.splice(best, 1, { ...unit, text:unit.text.slice(0,mid) }, { ...unit, text:unit.text.slice(mid) })
  }
  return Array.from({length:target}, (_, i) => {
    const start = Math.floor(i * units.length / target), end = Math.floor((i+1)*units.length / target)
    const parts = units.slice(start,end)
    return { episodeNum:i+1, chapterIndexes:[...new Set(parts.map(x=>x.chapterIndex))],
      sourceText:parts.map(x=>`【${x.title}】\n${x.text}`).join('\n\n'), parts }
  })
}

function fitAllEntries(items, maxTokens, format = x => x) {
  const each = Math.max(1, Math.floor(maxTokens / Math.max(1,items.length)) - 2)
  return items.map(x=>trimToTokenBudget(format(x),each)).join('\n')
}

export function createAnalyzeNovelHandler({ dbStore }) {
  return async function analyzeNovel(task, ctx) {
    const p = task.payload || {}
    const channel = {...resolveChannelConfig(dbStore,p.channelId),signal:ctx.signal}
    const model = String(p.model || '').trim()
    if (!model) throw new Error('未指定文本模型')

    const rawText = String(p.rawText || '').trim()
    if (!rawText) throw new Error('小说原文不能为空')

    const title = String(p.title || '未命名长篇').trim()
    const aspect = String(p.aspect || '9:16')
    const styleId = String(p.styleId || 'cinematic')
    const stylePrompt = String(p.stylePrompt || '')
    const maxShotSeconds = Math.max(3, Number(p.maxShotSeconds) || 10)
    const rawTarget = Number(p.targetEpisodes) || 0
    const targetEpisodes = rawTarget > 0 ? Math.max(1, Math.min(120, Math.floor(rawTarget))) : 0

    const prevCp = task.checkpoint && typeof task.checkpoint === 'object' ? task.checkpoint : {}
    const projectId = String(prevCp.projectId || p.projectId || makeId('np'))
    const analysisBudget=getModelBudget(channel,model,{maxOutputTokens:4096})
    const chapters = Array.isArray(prevCp.chapters) && prevCp.chapters.length
      ? prevCp.chapters
      : splitNovelIntoChapters(rawText, { maxChapterChars:Math.max(250,Math.min(2800,Math.floor((analysisBudget.availableInput-650)*0.45))) })
    if (!chapters.length) throw new Error('未切分出有效章节')

    dbStore.upsertNovelProject({ id: projectId, title, styleId, stylePrompt, aspect, maxShotSeconds })

    // 写入原始章节（原文完整保存，不用摘要替代）
    const now = nowIso()
    const insChapter = dbStore.db.prepare(`
      INSERT INTO novel_chapters (id, project_id, chapter_index, title, raw_text, char_count, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'raw', ?, ?)
      ON CONFLICT(project_id, chapter_index) DO UPDATE SET title = excluded.title, raw_text = excluded.raw_text, char_count = excluded.char_count, updated_at = excluded.updated_at
    `)
    dbStore.withTx(() => {
      for (const ch of chapters) {
        insChapter.run(makeId('ch'), projectId, ch.index, ch.title, ch.text, ch.text.length, now, now)
      }
    })

    const analyzed = { ...(prevCp.analyzed || {}) }
    const volumeSummaries = { ...(prevCp.volumeSummaries || {}) }
    const episodesByVolume = prevCp.planningVersion === 2 ? {...(prevCp.episodesByVolume || {})} : {}
    let worldBible = prevCp.worldBible || null

    const CHAPTERS_PER_VOLUME = Math.max(4, Math.min(20, Number(p.chaptersPerVolume) || 12))
    const volumes = []
    for (let start = 0; start < chapters.length; start += CHAPTERS_PER_VOLUME) {
      const slice = chapters.slice(start, start + CHAPTERS_PER_VOLUME)
      volumes.push({
        volumeNum: volumes.length + 1,
        chapters: slice,
        chapterRange: [slice[0].index, slice[slice.length - 1].index],
      })
    }

    // 总步骤 = 逐章分析 + 逐卷汇总 + 1次全书世界观 + 逐卷分集规划
    const totalTargetEps = targetEpisodes > 0 ? targetEpisodes : Math.max(1, Math.min(80, Math.ceil(chapters.length / 1.5)))
    const episodeSources = allocateEpisodeSources(chapters,totalTargetEps)
    const planningBatches = []
    for (let i=0;i<episodeSources.length;i+=4) planningBatches.push(episodeSources.slice(i,i+4))
    const totalSteps = chapters.length + volumes.length + 1 + planningBatches.length
    const doneSteps = () => (
      Object.keys(analyzed).length
      + Object.keys(volumeSummaries).length
      + (worldBible ? 1 : 0)
      + Object.keys(episodesByVolume).length
    )
    const saveCp = (msg) => ctx.updateProgress({
      current: doneSteps(),
      total: totalSteps,
      msg,
      checkpoint: { projectId, chapters, analyzed, volumeSummaries, worldBible, episodesByVolume, planningVersion:2 },
    })

    // Map 阶段：逐章提取事件、人物、地点、伏笔（每章写 checkpoint）
    async function analyzeChapter(ch) {
      if (ctx.isCancelled() || analyzed[String(ch.index)]) return
      saveCp(`分析第 ${ch.index}/${chapters.length} 章：${ch.title}`)

      const raw = await serverChatCompletion(channel, model, [
        {
          role: 'system',
          content: '你是专业小说改编策划。请分析当前章节并严格输出 JSON：{ "summary": "120字内剧情摘要", "events": ["关键事件"], "characters": [{"name":"姓名","aliases":["别名"],"state":"本章状态"}], "locations": ["地点名"], "props": ["关键道具"], "foreshadows": ["伏笔"] }。',
        },
        { role: 'user', content: `【${ch.title}】\n\n${ch.text}` },
      ], { temperature: 0.3, maxTokens: 4096, requireComplete:true })

      const parsed = parseLlmJson(raw, { strict:true })
      if (!String(parsed?.summary || '').trim()) throw new Error('章节摘要未返回有效内容')
      analyzed[String(ch.index)] = {
        index: ch.index,
        title: ch.title,
        summary: String(parsed?.summary || '').trim(),
        events: Array.isArray(parsed?.events) ? parsed.events : [],
        characters: Array.isArray(parsed?.characters) ? parsed.characters : [],
        locations: Array.isArray(parsed?.locations) ? parsed.locations : [],
        props: Array.isArray(parsed?.props) ? parsed.props : [],
        foreshadows: Array.isArray(parsed?.foreshadows) ? parsed.foreshadows : [],
      }

      dbStore.db.prepare(`
        UPDATE novel_chapters
        SET summary = ?, events_json = ?, entities_json = ?, status = 'analyzed', updated_at = ?
        WHERE project_id = ? AND chapter_index = ?
      `).run(
        analyzed[String(ch.index)].summary,
        JSON.stringify(analyzed[String(ch.index)].events),
        JSON.stringify({
          characters: analyzed[String(ch.index)].characters,
          locations: analyzed[String(ch.index)].locations,
          props: analyzed[String(ch.index)].props,
          foreshadows: analyzed[String(ch.index)].foreshadows,
        }),
        nowIso(),
        projectId,
        ch.index,
      )

      saveCp(`已完成 ${Object.keys(analyzed).length}/${chapters.length} 章分析`)
    }

    let chapterCursor=0, chapterFailure=null
    const pool=Math.min(3,Math.max(1,Number(channel.maxConcurrent)||2),chapters.length)
    await Promise.all(Array.from({length:pool},async()=>{
      while(!chapterFailure && !ctx.isCancelled() && chapterCursor<chapters.length) {
        const ch=chapters[chapterCursor++]
        try { await analyzeChapter(ch) } catch(err) { chapterFailure ||= err }
      }
    }))
    if (chapterFailure) throw chapterFailure

    if (ctx.isCancelled()) return { cancelled: true, projectId }

    // Reduce 阶段 1：按卷递归汇总（每卷 12 章），确保超长小说绝不丢弃后半部剧情
    const budget = getModelBudget(channel,model,{maxOutputTokens:8192,reasoningReserve:1024})
    for (const vol of volumes) {
      if (ctx.isCancelled()) return { cancelled: true, projectId }
      if (volumeSummaries[String(vol.volumeNum)]) continue
      saveCp(`汇总第 ${vol.volumeNum}/${volumes.length} 卷摘要（第 ${vol.chapterRange[0]}~${vol.chapterRange[1]} 章）…`)
      const volDigest = vol.chapters.map((c) => {
        const a = analyzed[String(c.index)]
        return `第${c.index}章《${c.title}》：${a?.summary || ''} | 事件：${(a?.events || []).join('；')} | 人物：${(a?.characters || []).map((x) => x.name || x).join('、')} | 伏笔：${(a?.foreshadows || []).join('；')}`
      }).join('\n')

      const vRaw = await serverChatCompletion(channel, model, [
        {
          role: 'system',
          content: '你是小说总编剧。请将本卷各章摘要汇总为紧凑的卷级大纲，严格输出 JSON：{ "title": "本卷标题", "summary": "250字内本卷主线剧情", "majorEvents": ["核心转折事件"], "characterArcs": ["主要人物关系与状态变化"], "unresolvedForeshadows": ["本卷遗留伏笔"] }。',
        },
        { role: 'user', content: `书名：《${title}》第 ${vol.volumeNum} 卷（第 ${vol.chapterRange[0]}~${vol.chapterRange[1]} 章）：\n\n${fitAllEntries(volDigest.split('\n'), Math.floor(budget.availableInput * 0.72))}` },
      ], { temperature: 0.3, maxTokens: 4096, requireComplete:true })

      const vp = parseLlmJson(vRaw)
      volumeSummaries[String(vol.volumeNum)] = {
        volumeNum: vol.volumeNum,
        chapterRange: vol.chapterRange,
        title: String(vp?.title || `第 ${vol.volumeNum} 卷`).trim(),
        summary: String(vp?.summary || '').trim(),
        majorEvents: Array.isArray(vp?.majorEvents) ? vp.majorEvents : [],
        characterArcs: Array.isArray(vp?.characterArcs) ? vp.characterArcs : [],
        unresolvedForeshadows: Array.isArray(vp?.unresolvedForeshadows) ? vp.unresolvedForeshadows : [],
      }
      saveCp(`已完成 ${Object.keys(volumeSummaries).length}/${volumes.length} 卷汇总`)
    }

    const volumeOutline = volumes.map((v) => volumeSummaries[String(v.volumeNum)]).filter(Boolean)
    dbStore.upsertNovelProject({ id: projectId, title, volumeOutline })

    if (ctx.isCancelled()) return { cancelled: true, projectId }

    // Reduce 阶段 2：基于全部卷摘要生成全书世界观（超多卷时再压缩一次，绝不直接截断后半本书）
    if (!worldBible) {
      saveCp('基于全书卷级摘要生成世界观与人物关系…')
      let volLines = volumeOutline.map(v => `第${v.volumeNum}卷《${v.title}》（第${v.chapterRange[0]}~${v.chapterRange[1]}章）：${v.summary} | 关键事件：${v.majorEvents.join('；')} | 人物变化：${v.characterArcs.join('；')}`)
      const maxDigest = Math.floor(budget.availableInput * 0.7)
      while (estimateTokens(volLines.join('\n')) > maxDigest && volLines.length > 8) {
        const reduced=[]
        for(let i=0;i<volLines.length;i+=8) {
          if(ctx.isCancelled()) return {cancelled:true,projectId}
          const batch=volLines.slice(i,i+8)
          const summary=await serverChatCompletion(channel,model,[
            {role:'system',content:'按顺序综合这组卷摘要，保留每卷关键事件和人物变化，只输出摘要。'},
            {role:'user',content:fitAllEntries(batch,maxDigest)}
          ],{temperature:0.2,maxTokens:2048,requireComplete:true})
          reduced.push(summary)
        }
        volLines=reduced
      }
      const fullVolText=fitAllEntries(volLines,maxDigest)
      const wbRaw = await serverChatCompletion(channel, model, [
        {
          role: 'system',
          content: '你是短剧总编剧。请根据全书各卷摘要提炼统一的世界观与人物关系，严格输出 JSON：{ "era": "时代背景", "tone": "整体基调", "coreConflict": "核心冲突", "mainCharacters": [{"name":"姓名","role":"定位","relation":"关系"}], "timeline": ["阶段性主线节点"] }。',
        },
        { role: 'user', content: `书名：《${title}》（共 ${chapters.length} 章，${volumes.length} 卷）：\n\n${fullVolText}` },
      ], { temperature: 0.3, maxTokens: 4096, requireComplete:true })
      worldBible = parseLlmJson(wbRaw) || {}
      dbStore.upsertNovelProject({ id: projectId, title, worldBible, volumeOutline })
      saveCp('全书世界观已生成，准备按卷分批规划分集大纲…')
    }

    // 章节覆盖、总集数与顺序由程序控制，模型只提供每集剧情大纲。
    for (let i=0;i<planningBatches.length;i++) {
      if (ctx.isCancelled()) return {cancelled:true,projectId}
      const batch=planningBatches[i], key=String(i+1)
      if (Array.isArray(episodesByVolume[key]) && episodesByVolume[key].length===batch.length) continue
      saveCp(`规划第 ${batch[0].episodeNum}~${batch.at(-1).episodeNum} 集大纲…`)
      const digest=fitAllEntries(batch,Math.floor(budget.availableInput*0.65),ep=>{
        const summaries=ep.chapterIndexes.map(idx=>analyzed[String(idx)]?.summary||'').join('；')
        return `第${ep.episodeNum}集，章节${ep.chapterIndexes.join(',')}，摘要：${summaries}，对应原文节选：${ep.sourceText.slice(0,300)}`
      })
      const raw=await serverChatCompletion(channel,model,[
        {role:'system',content:`为指定的 ${batch.length} 集按顺序规划，严格输出 JSON {"episodes":[{"episodeNum":1,"title":"标题","summary":"看点与钩子","scenes":[{"sceneNum":1,"title":"场次名","outline":"场次任务"}]}]}。不得改变集数或章节分配。`},
        {role:'user',content:`书名：《${title}》\n世界观：${trimToTokenBudget(JSON.stringify(worldBible),800)}\n${digest}`}
      ],{temperature:0.4,maxTokens:8192,requireComplete:true})
      const parsed=parseLlmJson(raw,{strict:true})
      // 数量不对不丢章节：保留程序分配，缺失大纲用原章摘要明确兜底。
      const proposed=Array.isArray(parsed?.episodes)?parsed.episodes:[]
      const byNum=new Map(proposed.map(e=>[Number(e.episodeNum),e]))
      episodesByVolume[key]=batch.map((ep,j)=>{
        const proposal=byNum.get(ep.episodeNum)||(proposed.length===batch.length?proposed[j]:null)
        return {episodeNum:ep.episodeNum,title:proposal?.title||`第 ${ep.episodeNum} 集`,
          summary:proposal?.summary||ep.chapterIndexes.map(idx=>analyzed[String(idx)]?.summary||'').join('；'),
          chapterIndexes:ep.chapterIndexes,scenes:Array.isArray(proposal?.scenes)?proposal.scenes:[],
          outlineNeedsReview:!proposal||!Array.isArray(proposal.scenes)||!proposal.scenes.length}
      })
      saveCp(`已完成第 ${batch[0].episodeNum}~${batch.at(-1).episodeNum} 集规划`)
    }
    const episodesPlan=planningBatches.flatMap((_,i)=>episodesByVolume[String(i+1)]||[])
    if (episodesPlan.length!==totalTargetEps) throw new Error('生成集数与指定数量不一致')
    dbStore.upsertNovelProject({ id: projectId, title, worldBible, volumeOutline, episodeOutline: episodesPlan })

    // 可选：直接生成对应的短剧项目（dramas 表），每集预填对应章节原文，方便直接在短剧工坊继续制作
    let dramaId = String(p.dramaId || prevCp.dramaId || ('drama_novel_' + task.id))
    if (p.createDrama !== false) {
      dramaId = dramaId || makeId('drama')
      const dramaEpisodes = episodesPlan.map((ep, idx) => {
        const epNum = Number(ep.episodeNum) || (idx + 1)
        const sourceText=episodeSources[idx]?.sourceText || ep.summary || ''
        return {
          id: makeId('ep'),
          index: epNum,
          title: ep.title || `第 ${epNum} 集`,
          step: 'source',
          sourceText: sourceText || ep.summary || '',
          outlineSummary: ep.summary || '',
          sceneOutlines: Array.isArray(ep.scenes) ? ep.scenes : [],
          rewrittenScript: '',
          rewriteSkillId: 'drama-script-rewriter',
          extractSkillId: 'drama-asset-extractor',
          storyboardSkillId: 'drama-storyboard-breaker',
          videoPromptSkillId: 'drama-video-prompt',
          autoChainSameScene: true,
          shots: [],
          exportedUrl: '',
          exportedDuration: 0,
          updatedAt: nowIso(),
        }
      })

      const existingDrama=dbStore.listCollection('dramas').find(d=>d.id===dramaId)
      if (!existingDrama) dbStore.upsertCollectionItem('dramas', {
        id: dramaId,
        novelProjectId: projectId,
        title,
        styleId,
        stylePrompt,
        aspect,
        maxShotSeconds,
        worldBible,
        assets: [],
        episodes: dramaEpisodes,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      })
    }

    ctx.updateProgress({
      current: totalSteps,
      total: totalSteps,
      msg: `全书分析完成：${chapters.length} 章 → ${episodesPlan.length} 集`,
      checkpoint: { projectId, dramaId, chapters, analyzed, volumeSummaries, worldBible, episodesByVolume, planningVersion:2, done: true },
    })

    return {
      projectId,
      dramaId,
      title,
      chapterCount: chapters.length,
      episodeCount: episodesPlan.length,
      worldBible,
      episodes: episodesPlan,
    }
  }
}

/* ============================== 2. scene.expand ============================== */

export function createExpandSceneHandler({ dbStore, skillsDir }) {
  return async function expandScene(task, ctx) {
    const p = task.payload || {}
    const channel = {...resolveChannelConfig(dbStore,p.channelId),signal:ctx.signal}
    const model = String(p.model || '').trim()
    if (!model) throw new Error('未指定文本模型')

    const sourceText = String(p.sourceText || '').trim()
    if (!sourceText) throw new Error('原始内容为空，无法扩写')

    const aspect = String(p.aspect || '9:16')
    const maxShotSeconds = Math.max(3, Number(p.maxShotSeconds) || 10)
    const stylePrompt = String(p.stylePrompt || '')
    const skillBody = p.skillBody || loadLocalSkillBody(skillsDir, p.skillId, 'rewrite')
    const submittedEpisode=p.dramaId&&p.episodeId?dbStore.getDramaItem(p.dramaId)?.episodes?.find(e=>e.id===p.episodeId):null
    if(p.dramaId&&p.episodeId&&!submittedEpisode)throw Error('剧集不存在')
    if(p.targetSceneIndex&&submittedEpisode?.rewrittenScript!==p.baseScript)throw Error('剧本已修改，请重新提交单场改写')
    if(submittedEpisode&&!p.targetSceneIndex&&String(submittedEpisode.sourceText||'').trim()!==sourceText)throw Error('原始剧本已修改，请重新提交改写')

    const budget = getModelBudget(channel,model,{maxOutputTokens:12288,reasoningReserve:1536})
    const maxChunkChars = Math.max(300, Math.min(2800, Math.floor(budget.availableInput * 0.35)))

    const prevCp = task.checkpoint && typeof task.checkpoint === 'object' ? task.checkpoint : {}
    const chunks = Array.isArray(prevCp.chunks) && prevCp.chunks.length
      ? prevCp.chunks
      : (sourceText.length <= maxChunkChars ? [sourceText] : splitNovelIntoChapters(sourceText, { maxChapterChars: maxChunkChars }).map((c) => c.text))

    const parts = { ...(prevCp.parts || {}) }
    const memoryByChunk = { ...(prevCp.memoryByChunk || {}) }
    let rollingSummary = String(prevCp.rollingSummary || p.previousSummary || '')

    // 从 SQLite 精确组装本集/本场的正式剧情记忆（世界观、大纲、出场人物状态、未解伏笔）
    const projectId = String(p.projectId || p.dramaId || '')
    const epNum = Number(p.episodeNum) || 1
    const scNum = Number(p.sceneNum) || 1
    let structuredContextBlock = ''
    if (projectId) {
      const proj = dbStore.getNovelProject(projectId)
      if (proj) {
        try {
          const assembled = assembleSceneContext(dbStore, { projectId, episodeNum: epNum, sceneNum: scNum, budget, sourceText })
          const ctxParts = []
          if (assembled.sections.worldText && assembled.sections.worldText !== '{}') {
            ctxParts.push(`【全剧世界观与本集大纲】\n${assembled.sections.worldText}`)
          }
          if (assembled.sections.assetsText && assembled.sections.assetsText !== '[]') {
            ctxParts.push(`【全剧已建档资产（保持人设/服装/地点一致）】\n${assembled.sections.assetsText}`)
          }
          if (assembled.sections.memoryText && assembled.sections.memoryText !== '{}') {
            ctxParts.push(`【上一场衔接、人物当前状态与未解伏笔】\n${assembled.sections.memoryText}`)
          }
          if (ctxParts.length) structuredContextBlock = `\n${ctxParts.join('\n\n')}`
        } catch {}
      } else {
        const states = dbStore.listStoryStates(projectId, { beforeEpisode:epNum,beforeScene:scNum })
        if (states.length) {
          structuredContextBlock = `\n【人物状态与未解伏笔】\n${trimToTokenBudget(JSON.stringify(states.slice(-12).map((s) => ({ ep: s.episodeNum, entity: s.entityCode, type: s.stateType, content: s.content }))), 700)}`
        }
      }
    }

    const system = [
      skillBody || '你是专业短剧编剧，请将用户提供的原始内容改写为画面感强、带场次标记、可直接拆镜的剧本。',
      stylePrompt ? `\n# 项目视觉画风约束\n${stylePrompt}` : '',
      `\n# 制作规格\n- 画幅比例：${aspect}\n- 建议单镜时长上限：${maxShotSeconds} 秒`,
      structuredContextBlock,
      (!p.skillId||p.skillId==='drama-script-rewriter')&&!p.targetSceneIndex?'每场使用 ### 场次 N · 场景名 · 日/夜 · 内/外 标题，标题下一行写 出场人物：角色A、角色B（包括无对白人物）。':'',
      p.outlineSummary ? '本集大纲：'+trimToTokenBudget(p.outlineSummary,500) : '',
      p.targetDuration>0 ? '本集目标时长约 '+Number(p.targetDuration)+' 秒，保持原剧情完整并合理安排场次。' : '',
      p.targetSceneIndex ? '仅改写当前一个场次，保留原场次标题和叙事边界。不得新增其他场次。' : '',
    ].filter(Boolean).join('\n')

    for (let i = 0; i < chunks.length; i++) {
      if (ctx.isCancelled()) return { cancelled: true }
      if (parts[String(i)] && (p.extractMemory===false || Array.isArray(memoryByChunk[String(i)]))) continue

      ctx.updateProgress({
        current: Object.keys(parts).length,
        total: chunks.length,
        msg: chunks.length > 1 ? `扩写第 ${i + 1}/${chunks.length} 段（携带滚动前情记忆）…` : 'AI 正在扩写剧本…',
        checkpoint: { chunks, parts, rollingSummary, memoryByChunk },
      })

      const prevTail = i > 0 && parts[String(i - 1)] ? `\n【上一段剧本结尾（仅衔接，勿重复）】\n${parts[String(i - 1)].slice(-350)}` : ''
      const priorRecords=Object.values(memoryByChunk).flat().slice(-8)
      const recentState=fitAllEntries(priorRecords.flatMap(r=>r.states||[]),600,x=>JSON.stringify(x))
      const memBlock = (rollingSummary ? `\n【前情提要】\n${trimToTokenBudget(rollingSummary, 450)}` : '')+(recentState?'\n【已发生的人物状态】\n'+recentState:'')

      async function expandPart(text, depth=0, carry='') {
        try {
          return await serverChatCompletion(channel, model, [
            {role:'system',content:system},
            {role:'user',content:`请按规范改写以下原始内容为分场剧本：${memBlock}${prevTail}${carry}\n\n【当前原文】\n${text}`}
          ],{temperature:0.7,maxTokens:budget.maxOutputTokens,requireComplete:true})
        } catch(err) {
          if(depth>=5 || text.length<300 || !/截断|输入预算|context|token.*limit/i.test(err.message||'')) throw err
          const sub=splitNovelIntoChapters(text,{maxChapterChars:Math.ceil(text.length/2)}).map(x=>x.text)
          if(sub.length<=1) throw err
          const results=[]
          for(const part of sub) {
            if(ctx.isCancelled()) throw new Error('任务已取消')
            results.push(await expandPart(part,depth+1,results.length?'\n前段结尾：'+results.at(-1).slice(-500):carry))
          }
          return results.join('\n\n')
        }
      }
      if(!parts[String(i)]) parts[String(i)] = String(await expandPart(chunks[i])).trim()
      if(!parts[String(i)]) throw Error('改写未返回有效正文')
      ctx.updateProgress({current:Object.keys(memoryByChunk).length,total:chunks.length,msg:'正文已生成，正在提取本段剧情记忆…',checkpoint:{chunks,parts,rollingSummary,memoryByChunk}})
      if(ctx.isCancelled()) return {cancelled:true}
      // 仅用末尾作临时衔接，正式状态在每个分块提取并保存。
      rollingSummary = parts[String(i)].slice(-450)
      if (p.extractMemory !== false) {
        const expandedScenes=splitExpandedScenes(parts[String(i)])
        const records=[]
        for(let si=0;si<expandedScenes.length;si++){
          const memoryInputs=splitNovelIntoChapters(expandedScenes[si].scriptText,{maxChapterChars:Math.max(300,Math.min(1800,Math.floor(getModelBudget(channel,model,{maxOutputTokens:2048}).availableInput*0.4)))}).map(x=>x.text)
          for(const memoryText of memoryInputs){
            if(ctx.isCancelled()) return {cancelled:true}
            const mRaw=await serverChatCompletion(channel,model,[
              {role:'system',content:'提炼剧本摘要、人物状态变化与伏笔，严格 JSON {"summary":"100字内摘要","states":[{"entityCode":"角色名","content":"状态变化"}],"foreshadows":["未解伏笔"]}。'},
              {role:'user',content:memoryText}
            ],{temperature:0.2,maxTokens:2048,requireComplete:true})
            const mem=parseLlmJson(mRaw,{strict:true}); records.push({...mem,sceneIndex:si})
          }
        }
        memoryByChunk[String(i)]=records
        rollingSummary=records.map(x=>x.summary||'').join('；').slice(-450)||rollingSummary
      }

      ctx.updateProgress({
        current: Object.keys(parts).length,
        total: chunks.length,
        msg: chunks.length > 1 ? `已完成 ${Object.keys(parts).length}/${chunks.length} 段扩写` : '扩写完成，正在写入数据库…',
        checkpoint: { chunks, parts, rollingSummary, memoryByChunk },
      })
    }

    if(ctx.isCancelled())return {cancelled:true}
    const liveEpisode=p.dramaId&&p.episodeId?dbStore.getDramaItem(p.dramaId)?.episodes?.find(e=>e.id===p.episodeId):null
    if(submittedEpisode&&(!liveEpisode||liveEpisode.sourceText!==submittedEpisode.sourceText||liveEpisode.rewrittenScript!==submittedEpisode.rewrittenScript))throw Error('任务期间剧本已修改，未覆盖最新内容')
    let finalScript = chunks.map((_, i) => parts[String(i)] || '').filter(Boolean).join('\n\n')
    if (p.targetSceneIndex) {
      if(scriptScenes(finalScript).length!==1) throw Error('单场改写必须返回一个场次，请重试')
      const current=dbStore.getDramaItem(p.dramaId)?.episodes?.find(e=>e.id===p.episodeId)
      if(!current || current.rewrittenScript!==p.baseScript) throw Error('剧本已修改，请重新提交单场改写')
      finalScript=replaceScene(p.baseScript,Number(p.targetSceneIndex),finalScript)
    }
    if (projectId && p.targetSceneIndex) {
      // 单场可能分块生成正文，但归并后只能写回一个正式场次。
      const scene=scriptScenes(finalScript)[Number(p.targetSceneIndex)-1]
      const records=Object.values(memoryByChunk).flat()
      recordSceneMemory(dbStore,{
        projectId,episodeNum:epNum,sceneNum:scene.index,title:scene.title,scriptText:scene.scriptText,
        summary:records.map(x=>x.summary||'').filter(Boolean).join('；')||scene.scriptText.slice(-200),
        states:records.flatMap(x=>Array.isArray(x.states)?x.states:[]),
        foreshadows:records.flatMap(x=>Array.isArray(x.foreshadows)?x.foreshadows:[])
      })
    } else if (projectId) {
      let sceneIndex=scNum
      for (let i=0;i<chunks.length;i++){
        const scenes=splitExpandedScenes(parts[String(i)])
        for(let j=0;j<scenes.length;j++){
          const scene=scenes[j],records=(memoryByChunk[String(i)]||[]).filter(x=>(x.sceneIndex||0)===j)
          recordSceneMemory(dbStore,{
            projectId,episodeNum:epNum,sceneNum:sceneIndex++,
            title:scene.title||String(p.episodeTitle||''),
            scriptText:scene.scriptText,summary:records.map(x=>x.summary||'').filter(Boolean).join('；')||scene.scriptText.slice(-200),
            states:records.flatMap(x=>Array.isArray(x.states)?x.states:[]),
            foreshadows:records.flatMap(x=>Array.isArray(x.foreshadows)?x.foreshadows:[])
          })
        }
      }
      if(!p.targetSceneIndex){
        dbStore.db.prepare('DELETE FROM story_states WHERE project_id=? AND episode_num=? AND scene_num>=?').run(projectId,epNum,sceneIndex)
        dbStore.db.prepare("UPDATE story_scenes SET status='obsolete', script_text='', summary='' WHERE project_id=? AND episode_num=? AND scene_num>=?").run(projectId,epNum,sceneIndex)
      }
    }

    if (p.dramaId && p.episodeId) {
      updateDramaInDb(dbStore, p.dramaId, (drama) => {
        const ep = (drama.episodes || []).find((e) => e.id === p.episodeId)
        if (!ep) return
        ep.rewrittenScript = finalScript
        ep.updatedAt = nowIso()
      })
    }

    return {
      dramaId: p.dramaId || '',
      episodeId: p.episodeId || '',
      rewrittenScript: finalScript,
      scenes:scriptScenes(finalScript,p.episodeId),
      chunkCount: chunks.length,
    }
  }
}

/* ============================== 3. asset.extract ============================== */

export function createExtractAssetsHandler({ dbStore, skillsDir }) {
  return async function extractAssets(task, ctx) {
    const p = task.payload || {}
    const channel = {...resolveChannelConfig(dbStore,p.channelId),signal:ctx.signal}
    const model = String(p.model || '').trim()
    if (!model) throw new Error('未指定文本模型')

    const drama = p.dramaId ? dbStore.getDramaItem(p.dramaId) : null
    if(p.dramaId && (!drama || task.projectId && task.projectId!==drama.id)) throw Error('资产提取项目不存在或不匹配')
    const scripts = drama ? projectAssetScripts(drama) : [String(p.scriptText || '').trim()].filter(Boolean)
    if (!scripts.length) throw new Error('剧本内容为空，无法提取资产')

    const stylePrompt = String(p.stylePrompt || '')
    const skillBody = p.skillBody || loadLocalSkillBody(skillsDir, p.skillId, 'extract')
    const snapshotOf=d=>JSON.stringify((d?.episodes||[]).map(ep=>[ep.id,ep.title,ep.rewrittenScript?.trim()||ep.sourceText?.trim()||'']))
    const snapshot=drama?snapshotOf(drama):JSON.stringify(scripts)
    const snapshotHash=crypto.createHash('sha256').update(snapshot).digest('hex')
    const prevCp = task.checkpoint?.assetSnapshotVersion === 3 && task.checkpoint.snapshotHash===snapshotHash ? task.checkpoint : {}
    const assetBudget=getModelBudget(channel,model,{maxOutputTokens:16384})
    const assetChunkChars=Math.max(300,Math.min(3600,Math.floor(assetBudget.availableInput*0.25)))
    const sceneInputs=drama?(drama.episodes||[]).flatMap(ep=>scriptScenes(ep.rewrittenScript?.trim()||ep.sourceText,ep.id).map(scene=>({episodeId:ep.id,episodeTitle:ep.title,sceneIndex:scene.index,title:scene.title,text:scene.scriptText}))):scripts.flatMap(script=>scriptScenes(script).map(scene=>({sceneIndex:scene.index,title:scene.title,text:scene.scriptText})))
    const units=sceneInputs.flatMap(scene=>(scene.text.length<=assetChunkChars?[scene.text]:splitNovelIntoChapters(scene.text,{maxChapterChars:assetChunkChars}).map(c=>c.text)).map(text=>({...scene,text})))
    const chunks=units.map(x=>x.text)

    const extractedByChunk = { ...(prevCp.extractedByChunk || {}) }
    let runningAssets = []

    for (let i = 0; i < chunks.length; i++) {
      if (ctx.isCancelled()) return { cancelled: true }
      if (Array.isArray(extractedByChunk[String(i)])) {
        runningAssets = mergeExtractedAssets([...runningAssets,...extractedByChunk[String(i)]])
        continue
      }

      ctx.updateProgress({
        current: Object.keys(extractedByChunk).length,
        total: chunks.length,
        msg: chunks.length > 1 ? `全剧重新提取资产 ${i + 1}/${chunks.length} 块…` : 'AI 正在提取角色、场景与道具…',
        checkpoint: { assetSnapshotVersion:3, snapshotHash, chunks, extractedByChunk },
      })

      const existingSummary = runningAssets.length
        ? `\n# 本次重新提取已确认的资产（同名或别名请复用名称与编号，仍须输出当前块出现的资产；换装/昼夜变化可写入 variants）\n${fitAllEntries(selectRelevantAssets(runningAssets,chunks[i]),Math.min(3500,Math.floor(assetBudget.availableInput*0.2)),a=>`- [${a.type}] ${a.name}：${assetDescription(a)}`) + '\n已有资产名称索引：' + fitAllEntries(runningAssets,Math.min(1800,Math.floor(assetBudget.availableInput*0.12)),a=>a.name)}`
        : ''

      const system = [
        skillBody || '从剧本中提取角色、场景和道具，严格输出 JSON：{ "characters": [], "scenes": [], "props": [] }。',
        stylePrompt ? `\n# 全局画风（请融入每条 imagePrompt）\n${stylePrompt}` : '',
        existingSummary,
        '【角色服装变化】同一角色全剧身份不变。剧本明确换衣时在 characters 对应角色的 variants 数组添加 {label:可复用的服装名称,promptDelta:完整服装款式颜色材质鞋饰}；不要新建重复角色。未换衣不要添加版本。',
      ].filter(Boolean).join('\n')

      const raw = await serverChatCompletion(channel, model, [
        { role: 'system', content: system },
        { role: 'user', content: `请提取以下剧本中的全部角色、场景与关键道具（严格输出 JSON）：\n\n${chunks[i]}` },
      ], { temperature: 0.3, maxTokens: 16384, requireComplete:true })

      const {text:ignored,...source}=units[i]
      const normalized = normalizeExtractedAssets(validateAssetExtraction(parseLlmJson(raw,{strict:true})), mergeExtractedAssets([...(drama?.assets||[]),...runningAssets])).map(a=>({...a,sources:[source]}))
      extractedByChunk[String(i)] = normalized
      runningAssets = mergeExtractedAssets([...runningAssets,...normalized])

      ctx.updateProgress({
        current: Object.keys(extractedByChunk).length,
        total: chunks.length,
        msg: `已提取 ${Object.keys(extractedByChunk).length}/${chunks.length} 块`,
        checkpoint: { assetSnapshotVersion:3, snapshotHash, chunks, extractedByChunk },
      })
    }

    if(ctx.isCancelled())return {cancelled:true}
    const allExtracted = mergeExtractedAssets(chunks.flatMap((_, i) => extractedByChunk[String(i)] || []))
    if(!allExtracted.length)throw Error('未提取到有效资产，旧资产未修改')
    const projectId = String(drama?.novelProjectId || drama?.id || p.projectId || '')
    let added=0,totalCount=allExtracted.length,savedAssets=null
    dbStore.withTx(()=>{
      if(p.dramaId){
        const updatedDrama=updateDramaInDb(dbStore,p.dramaId,current=>{
          if(snapshotOf(current)!==snapshot)throw Error('提取期间剧本已修改，请重新提取')
          const previous=current.assets||[]
          current.assets=replaceExtractedAssets(allExtracted,previous,makeId,nowIso)
          const oldIds=new Set(previous.map(a=>a.id))
          added=current.assets.filter(a=>!oldIds.has(a.id)).length
          syncAssetsToStoryTables(dbStore,projectId,current.assets,{replace:true})
          syncDramaAssetReferences(dbStore,current)
        })
        if(!updatedDrama)throw Error('项目已删除，未写入资产')
        savedAssets=updatedDrama.assets
        totalCount=savedAssets.length
      }else if(projectId)syncAssetsToStoryTables(dbStore,projectId,allExtracted,{replace:true})
    })

    return {
      dramaId: p.dramaId || '',
      added,
      totalCount,
      extracted: allExtracted,
      assets:savedAssets,
    }
  }
}
