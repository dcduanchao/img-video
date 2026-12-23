/**
 * 长篇小说分析、逐场扩写与全剧资产提取后端处理器（server/novel.mjs）
 * 注册 3 个任务处理器：
 *   - novel.analyze  : 整本小说分章切块 -> Map-Reduce 逐章分析摘要 -> 生成世界观与分集大纲（支持断点续跑）
 *   - scene.expand   : 按场/分块扩写剧本（带滚动记忆与 Token 预算控制）-> 写入 story_scenes/story_states & dramas
 *   - asset.extract  : 增量提取角色/场景/道具并全剧去重（含变体）-> 写入 story_assets & dramas
 */
import crypto from 'node:crypto'
import { computeTokenBudget, trimToTokenBudget, estimateTokens, assembleSceneContext } from './context.mjs'
import { resolveChannelConfig, loadLocalSkillBody, parseLlmJson, serverChatCompletion, updateDramaInDb } from './llm.mjs'
import { assetDescription, normalizeExtractedAssets, syncAssetsToStoryTables, recordSceneMemory } from './storyMemory.mjs'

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

export function createAnalyzeNovelHandler({ dbStore }) {
  return async function analyzeNovel(task, ctx) {
    const p = task.payload || {}
    const channel = resolveChannelConfig(dbStore, p.channelId)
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
    const chapters = Array.isArray(prevCp.chapters) && prevCp.chapters.length
      ? prevCp.chapters
      : splitNovelIntoChapters(rawText, { maxChapterChars: 2800 })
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
    const episodesByVolume = { ...(prevCp.episodesByVolume || {}) }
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
    const totalSteps = chapters.length + volumes.length + 1 + volumes.length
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
      checkpoint: { projectId, chapters, analyzed, volumeSummaries, worldBible, episodesByVolume },
    })

    // Map 阶段：逐章提取事件、人物、地点、伏笔（每章写 checkpoint）
    for (let i = 0; i < chapters.length; i++) {
      if (ctx.isCancelled()) return { cancelled: true, projectId }
      const ch = chapters[i]
      if (analyzed[String(ch.index)]) continue
      saveCp(`分析第 ${ch.index}/${chapters.length} 章：${ch.title}`)

      const raw = await serverChatCompletion(channel, model, [
        {
          role: 'system',
          content: '你是专业小说改编策划。请分析当前章节并严格输出 JSON：{ "summary": "120字内剧情摘要", "events": ["关键事件"], "characters": [{"name":"姓名","aliases":["别名"],"state":"本章状态"}], "locations": ["地点名"], "props": ["关键道具"], "foreshadows": ["伏笔"] }。',
        },
        { role: 'user', content: `【${ch.title}】\n\n${ch.text}` },
      ], { temperature: 0.3, maxTokens: 4096 })

      const parsed = parseLlmJson(raw)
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

    if (ctx.isCancelled()) return { cancelled: true, projectId }

    // Reduce 阶段 1：按卷递归汇总（每卷 12 章），确保超长小说绝不丢弃后半部剧情
    const budget = computeTokenBudget({ contextWindow: 32768, maxOutputTokens: 8192, reasoningReserve: 1024 })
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
        { role: 'user', content: `书名：《${title}》第 ${vol.volumeNum} 卷（第 ${vol.chapterRange[0]}~${vol.chapterRange[1]} 章）：\n\n${trimToTokenBudget(volDigest, Math.floor(budget.availableInput * 0.72))}` },
      ], { temperature: 0.3, maxTokens: 4096 })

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
      let volLines = volumeOutline.map((v) => `第${v.volumeNum}卷《${v.title}》（第${v.chapterRange[0]}~${v.chapterRange[1]}章）：${v.summary} | 关键事件：${v.majorEvents.join('；')} | 人物变化：${v.characterArcs.join('；')}`)
      let fullVolText = volLines.join('\n')
      if (estimateTokens(fullVolText) > Math.floor(budget.availableInput * 0.7)) {
        // 极端超长书（例如 50+ 卷）：先每卷压缩到 90 字再汇总，确保覆盖从第 1 卷到终卷
        fullVolText = volumeOutline.map((v) => `第${v.volumeNum}卷（${v.chapterRange[0]}~${v.chapterRange[1]}章）：${v.summary.slice(0, 90)}`).join('\n')
      }
      const wbRaw = await serverChatCompletion(channel, model, [
        {
          role: 'system',
          content: '你是短剧总编剧。请根据全书各卷摘要提炼统一的世界观与人物关系，严格输出 JSON：{ "era": "时代背景", "tone": "整体基调", "coreConflict": "核心冲突", "mainCharacters": [{"name":"姓名","role":"定位","relation":"关系"}], "timeline": ["阶段性主线节点"] }。',
        },
        { role: 'user', content: `书名：《${title}》（共 ${chapters.length} 章，${volumes.length} 卷）：\n\n${fullVolText}` },
      ], { temperature: 0.3, maxTokens: 4096 })
      worldBible = parseLlmJson(wbRaw) || {}
      dbStore.upsertNovelProject({ id: projectId, title, worldBible, volumeOutline })
      saveCp('全书世界观已生成，准备按卷分批规划分集大纲…')
    }

    // Reduce 阶段 3：按卷分批规划分集大纲（每卷单次规划，永不因 60+ 集爆输出 Token）
    const totalTargetEps = targetEpisodes > 0
      ? targetEpisodes
      : Math.max(1, Math.min(80, Math.ceil(chapters.length / 1.5)))

    let assignedEps = 0
    let nextEpOffset = 1
    for (let vi = 0; vi < volumes.length; vi++) {
      if (ctx.isCancelled()) return { cancelled: true, projectId }
      const vol = volumes[vi]
      const volMeta = volumeSummaries[String(vol.volumeNum)]
      const remainVols = volumes.length - vi
      const volEpCount = remainVols === 1
        ? Math.max(1, totalTargetEps - assignedEps)
        : Math.max(1, Math.round((vol.chapters.length / chapters.length) * totalTargetEps))
      assignedEps += volEpCount

      if (!Array.isArray(episodesByVolume[String(vol.volumeNum)])) {
        saveCp(`规划第 ${vol.volumeNum}/${volumes.length} 卷分集大纲（第 ${nextEpOffset}~${nextEpOffset + volEpCount - 1} 集）…`)
        const prevVolSummary = vi > 0 ? (volumeSummaries[String(vol.volumeNum - 1)]?.summary || '') : ''
        const volChapDigest = vol.chapters.map((c) => {
          const a = analyzed[String(c.index)]
          return `第${c.index}章《${c.title}》：${a?.summary || ''} | 事件：${(a?.events || []).join('；')}`
        }).join('\n')

        const epRaw = await serverChatCompletion(channel, model, [
          {
            role: 'system',
            content: `你是短剧总编剧。请为当前卷规划 ${volEpCount} 集短剧大纲（集号从第 ${nextEpOffset} 集连续编号到第 ${nextEpOffset + volEpCount - 1} 集），严格输出 JSON：
{
  "episodes": [
    { "episodeNum": ${nextEpOffset}, "title": "第 ${nextEpOffset} 集", "summary": "本集核心冲突与结尾钩子", "chapterIndexes": [${vol.chapterRange[0]}], "scenes": [{"sceneNum":1,"title":"场次名","outline":"场次任务"}] }
  ]
}`,
          },
          {
            role: 'user',
            content: `书名：《${title}》\n世界观：${trimToTokenBudget(JSON.stringify(worldBible), 600)}\n${prevVolSummary ? `上一卷结尾摘要：${prevVolSummary}\n` : ''}当前第 ${vol.volumeNum} 卷《${volMeta?.title || ''}》摘要：${volMeta?.summary || ''}\n\n本卷各章明细：\n${trimToTokenBudget(volChapDigest, Math.floor(budget.availableInput * 0.65))}`,
          },
        ], { temperature: 0.4, maxTokens: 8192 })

        const epParsed = parseLlmJson(epRaw)
        const volEps = Array.isArray(epParsed?.episodes) && epParsed.episodes.length
          ? epParsed.episodes.map((e, idx) => ({
            ...e,
            episodeNum: nextEpOffset + idx,
            title: e.title || `第 ${nextEpOffset + idx} 集`,
          }))
          : vol.chapters.map((c, idx) => ({
            episodeNum: nextEpOffset + idx,
            title: `第 ${nextEpOffset + idx} 集`,
            summary: analyzed[String(c.index)]?.summary || '',
            chapterIndexes: [c.index],
            scenes: [],
          }))
        episodesByVolume[String(vol.volumeNum)] = volEps
        saveCp(`已完成第 ${vol.volumeNum}/${volumes.length} 卷分集规划`)
      }
      nextEpOffset += episodesByVolume[String(vol.volumeNum)].length
    }

    const episodesPlan = volumes.flatMap((v) => episodesByVolume[String(v.volumeNum)] || [])
    dbStore.upsertNovelProject({ id: projectId, title, worldBible, volumeOutline, episodeOutline: episodesPlan })

    // 可选：直接生成对应的短剧项目（dramas 表），每集预填对应章节原文，方便直接在短剧工坊继续制作
    let dramaId = String(p.dramaId || '')
    if (p.createDrama !== false) {
      dramaId = dramaId || makeId('drama')
      const dramaEpisodes = episodesPlan.map((ep, idx) => {
        const epNum = Number(ep.episodeNum) || (idx + 1)
        const idxs = Array.isArray(ep.chapterIndexes) && ep.chapterIndexes.length ? ep.chapterIndexes : [Math.min(chapters.length, idx + 1)]
        const sourceText = idxs
          .map((ci) => chapters.find((c) => c.index === Number(ci)))
          .filter(Boolean)
          .map((c) => `【${c.title}】\n${c.text}`)
          .join('\n\n')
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

      dbStore.upsertCollectionItem('dramas', {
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
      checkpoint: { projectId, dramaId, done: true },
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
    const channel = resolveChannelConfig(dbStore, p.channelId)
    const model = String(p.model || '').trim()
    if (!model) throw new Error('未指定文本模型')

    const sourceText = String(p.sourceText || '').trim()
    if (!sourceText) throw new Error('原始内容为空，无法扩写')

    const aspect = String(p.aspect || '9:16')
    const maxShotSeconds = Math.max(3, Number(p.maxShotSeconds) || 10)
    const stylePrompt = String(p.stylePrompt || '')
    const skillBody = p.skillBody || loadLocalSkillBody(skillsDir, p.skillId, 'rewrite')

    const budget = computeTokenBudget({ contextWindow: 32768, maxOutputTokens: 12288, reasoningReserve: 1536 })
    const maxChunkChars = Math.max(1200, Math.min(2800, Math.floor(budget.availableInput * 0.45)))

    const prevCp = task.checkpoint && typeof task.checkpoint === 'object' ? task.checkpoint : {}
    const chunks = Array.isArray(prevCp.chunks) && prevCp.chunks.length
      ? prevCp.chunks
      : (sourceText.length <= maxChunkChars ? [sourceText] : splitNovelIntoChapters(sourceText, { maxChapterChars: maxChunkChars }).map((c) => c.text))

    const parts = { ...(prevCp.parts || {}) }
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
          const assembled = assembleSceneContext(dbStore, { projectId, episodeNum: epNum, sceneNum: scNum, budget })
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
        const states = dbStore.listStoryStates(projectId, { upToEpisode: epNum })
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
    ].filter(Boolean).join('\n')

    for (let i = 0; i < chunks.length; i++) {
      if (ctx.isCancelled()) return { cancelled: true }
      if (parts[String(i)]) continue

      ctx.updateProgress({
        current: Object.keys(parts).length,
        total: chunks.length,
        msg: chunks.length > 1 ? `扩写第 ${i + 1}/${chunks.length} 段（携带滚动前情记忆）…` : 'AI 正在扩写剧本…',
        checkpoint: { chunks, parts, rollingSummary },
      })

      const prevTail = i > 0 && parts[String(i - 1)] ? `\n【上一段剧本结尾（仅衔接，勿重复）】\n${parts[String(i - 1)].slice(-350)}` : ''
      const memBlock = rollingSummary ? `\n【前情提要】\n${trimToTokenBudget(rollingSummary, 450)}` : ''

      const out = await serverChatCompletion(channel, model, [
        { role: 'system', content: system },
        { role: 'user', content: `请按规范改写以下原始内容为分场剧本：${memBlock}${prevTail}\n\n【当前原文】\n${chunks[i]}` },
      ], { temperature: 0.7, maxTokens: 12288 })

      parts[String(i)] = String(out || '').trim()
      // 更新滚动记忆（轻量压缩尾部）
      rollingSummary = `${rollingSummary ? rollingSummary.slice(-260) + '\n' : ''}${parts[String(i)].slice(0, 220)}`

      ctx.updateProgress({
        current: Object.keys(parts).length,
        total: chunks.length,
        msg: chunks.length > 1 ? `已完成 ${Object.keys(parts).length}/${chunks.length} 段扩写` : '扩写完成，正在写入数据库…',
        checkpoint: { chunks, parts, rollingSummary },
      })
    }

    const finalScript = chunks.map((_, i) => parts[String(i)] || '').filter(Boolean).join('\n\n')
    if (projectId) {
      // 轻量抽取本集/本场的人物状态变化与伏笔写入 story_states，供后续场次精确查询
      let memSummary = finalScript.slice(0, 200)
      let memStates = []
      let memForeshadows = []
      if (p.extractMemory !== false) {
        try {
          const mRaw = await serverChatCompletion(channel, model, [
            {
              role: 'system',
              content: '从以下剧本中提炼本场/本集摘要、人物状态变化与新埋伏笔，严格输出 JSON：{ "summary": "100字内摘要", "states": [{"entityCode":"角色名","content":"状态变化"}], "foreshadows": ["未解伏笔"] }。',
            },
            { role: 'user', content: trimToTokenBudget(finalScript, 2500) },
          ], { temperature: 0.2, maxTokens: 1024 })
          const mp = parseLlmJson(mRaw)
          if (mp?.summary) memSummary = String(mp.summary).trim()
          if (Array.isArray(mp?.states)) memStates = mp.states
          if (Array.isArray(mp?.foreshadows)) memForeshadows = mp.foreshadows
        } catch {}
      }
      recordSceneMemory(dbStore, {
        projectId,
        episodeNum: epNum,
        sceneNum: scNum,
        title: String(p.episodeTitle || ''),
        scriptText: finalScript,
        summary: memSummary,
        states: memStates,
        foreshadows: memForeshadows,
      })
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
      chunkCount: chunks.length,
    }
  }
}

/* ============================== 3. asset.extract ============================== */

export function createExtractAssetsHandler({ dbStore, skillsDir }) {
  return async function extractAssets(task, ctx) {
    const p = task.payload || {}
    const channel = resolveChannelConfig(dbStore, p.channelId)
    const model = String(p.model || '').trim()
    if (!model) throw new Error('未指定文本模型')

    const scriptText = String(p.scriptText || '').trim()
    if (!scriptText) throw new Error('剧本内容为空，无法提取资产')

    const stylePrompt = String(p.stylePrompt || '')
    const skillBody = p.skillBody || loadLocalSkillBody(skillsDir, p.skillId, 'extract')
    const existingAssets = Array.isArray(p.existingAssets) ? [...p.existingAssets] : []

    const prevCp = task.checkpoint && typeof task.checkpoint === 'object' ? task.checkpoint : {}
    const chunks = Array.isArray(prevCp.chunks) && prevCp.chunks.length
      ? prevCp.chunks
      : (scriptText.length <= 4500 ? [scriptText] : splitNovelIntoChapters(scriptText, { maxChapterChars: 3600 }).map((c) => c.text))

    const extractedByChunk = { ...(prevCp.extractedByChunk || {}) }
    let runningAssets = [...existingAssets]

    for (let i = 0; i < chunks.length; i++) {
      if (ctx.isCancelled()) return { cancelled: true }
      if (Array.isArray(extractedByChunk[String(i)])) {
        for (const item of extractedByChunk[String(i)]) {
          if (!runningAssets.some((a) => a.type === item.type && a.name === item.name)) runningAssets.push(item)
        }
        continue
      }

      ctx.updateProgress({
        current: Object.keys(extractedByChunk).length,
        total: chunks.length,
        msg: chunks.length > 1 ? `增量提取资产 ${i + 1}/${chunks.length} 块…` : 'AI 正在提取角色、场景与道具…',
        checkpoint: { chunks, extractedByChunk },
      })

      const existingSummary = runningAssets.length
        ? `\n# 项目已有资产（同名或别名请复用已有名称与编号，禁止重复创建；换装/昼夜变化可写入 variants）\n${runningAssets.map((a) => `- [${a.type}] ${a.name}：${assetDescription(a)}`).join('\n')}`
        : ''

      const system = [
        skillBody || '从剧本中提取角色、场景和道具，严格输出 JSON：{ "characters": [], "scenes": [], "props": [] }。',
        stylePrompt ? `\n# 全局画风（请融入每条 imagePrompt）\n${stylePrompt}` : '',
        existingSummary,
      ].filter(Boolean).join('\n')

      const raw = await serverChatCompletion(channel, model, [
        { role: 'system', content: system },
        { role: 'user', content: `请提取以下剧本中的全部角色、场景与关键道具（严格输出 JSON）：\n\n${chunks[i]}` },
      ], { temperature: 0.3, maxTokens: 16384 })

      const normalized = normalizeExtractedAssets(parseLlmJson(raw), runningAssets)
      extractedByChunk[String(i)] = normalized
      for (const item of normalized) {
        if (!runningAssets.some((a) => a.type === item.type && a.name === item.name)) runningAssets.push(item)
      }

      ctx.updateProgress({
        current: Object.keys(extractedByChunk).length,
        total: chunks.length,
        msg: `已提取 ${Object.keys(extractedByChunk).length}/${chunks.length} 块`,
        checkpoint: { chunks, extractedByChunk },
      })
    }

    const allExtracted = chunks.flatMap((_, i) => extractedByChunk[String(i)] || [])
    const projectId = String(p.projectId || p.dramaId || '')
    if (projectId) syncAssetsToStoryTables(dbStore, projectId, allExtracted)

    let added = 0
    let totalCount = allExtracted.length
    if (p.dramaId) {
      const updatedDrama = updateDramaInDb(dbStore, p.dramaId, (drama) => {
        if (!Array.isArray(drama.assets)) drama.assets = []
        for (const item of allExtracted) {
          const exists = drama.assets.find((a) => a.type === item.type && a.name === item.name)
          if (exists) {
            for (const key of ['appearance', 'imagePrompt', 'summary', 'subjectNo', 'aliases', 'voice', 'outfit', 'owner']) {
              if ((!exists[key] || (Array.isArray(exists[key]) && !exists[key].length)) && item[key]) exists[key] = item[key]
            }
          } else {
            drama.assets.push({
              ...item,
              id: makeId('dasset'),
              assetId: '',
              src: '',
              createdAt: nowIso(),
            })
            added++
          }
        }
        totalCount = drama.assets.length
      })
      if (updatedDrama) totalCount = updatedDrama.assets.length
    }

    return {
      dramaId: p.dramaId || '',
      added,
      totalCount,
      extracted: allExtracted,
    }
  }
}
