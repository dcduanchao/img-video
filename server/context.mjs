/**
 * 上下文组装器与动态 Token 预算计算（Phase 1）
 * - 轻量精准估算中英文 / JSON Token，不引入重型 WASM 依赖
 * - 严格计算可用输入与单批镜头数（兼容思考模型的 reasoning_tokens 预留）
 * - 按场次精确查询 SQLite 资产/变体/状态，按优先级截断保护，避免爆上下文
 */

/**
 * 估算文本 Token 数（偏保守 10~15% 余量，确保不触发上游截断）。
 * 中文/全角字符按 ~1.6 tokens，ASCII/数字按 ~0.28 tokens，JSON 标点按 ~0.5 tokens。
 */
export function estimateTokens(input) {
  const text = typeof input === 'string' ? input : JSON.stringify(input ?? '')
  if (!text) return 0
  let cjk = 0
  let punct = 0
  let ascii = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x4e00 && code <= 0x9fff || code >= 0x3000 && code <= 0x303f || code >= 0xff00 && code <= 0xffef) {
      cjk++
    } else if (code === 123 || code === 125 || code === 91 || code === 93 || code === 34 || code === 58 || code === 44) {
      punct++
    } else {
      ascii++
    }
  }
  return Math.ceil(cjk * 1.6 + punct * 0.55 + ascii * 0.28)
}

/** 估算 OpenAI messages 数组的总输入 Token 数（含每条消息封装开销）。 */
export function estimateMessagesTokens(messages = []) {
  let total = 4
  for (const m of messages) {
    total += 6 + estimateTokens(m?.content || '')
  }
  return total
}

/**
 * 动态计算单次 LLM 调用的输入/输出 Token 预算。
 * 公式：
 *   availableInput  = contextWindow - maxOutputTokens - safetyMargin
 *   effectiveOutput = maxOutputTokens - reasoningReserve
 *   shotsPerBatch   = clamp(minShots, maxShots, floor(effectiveOutput / avgTokensPerShot))
 */
export function computeTokenBudget({
  contextWindow = 32768,
  maxOutputTokens = 16384,
  reasoningReserve = 2048,
  safetyMargin = 1536,
  avgTokensPerShot = 420,
  minShots = 8,
  maxShots = 16,
} = {}) {
  const integer = (value, fallback) => Number.isFinite(Number(value)) ? Math.floor(Number(value)) : fallback
  const ctx = Math.max(2048, integer(contextWindow, 32768))
  const margin = Math.min(Math.floor(ctx / 4), Math.max(128, integer(safetyMargin, 1536)))
  const reservedInput = Math.max(512, Math.min(1024, Math.floor(ctx / 4)))
  const out = Math.max(512, Math.min(ctx - margin - reservedInput, integer(maxOutputTokens, 16384)))
  const reasoning = Math.max(0, Math.min(out - 256, integer(reasoningReserve, 2048)))
  const availableInput = ctx - out - margin
  const effectiveOutput = out - reasoning
  const rawBatch = Math.floor(effectiveOutput / Math.max(120, integer(avgTokensPerShot, 420)))
  const shotsPerBatch = Math.max(1, Math.min(Math.max(1, integer(maxShots, 16)), rawBatch))
  return {
    contextWindow: ctx,
    maxOutputTokens: out,
    reasoningReserve: reasoning,
    safetyMargin: margin,
    availableInput,
    effectiveOutput,
    shotsPerBatch,
  }
}

/** 按目标 Token 上限在句号/换行处安全裁剪文本。 */
export function trimToTokenBudget(text, maxTokens) {
  const s = String(text || '').trim()
  if (!s || maxTokens <= 0) return ''
  if (estimateTokens(s) <= maxTokens) return s
  // 混合中英文时字符比例并不可靠，二分查找满足实际估算预算的前缀。
  let lo = 0, hi = s.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimateTokens(s.slice(0, mid) + '…') <= maxTokens) lo = mid
    else hi = mid - 1
  }
  let end = lo
  if (end && /[\uD800-\uDBFF]/.test(s[end - 1])) end--
  const slice = s.slice(0, end)
  const cut = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'))
  if (cut >= slice.length * 0.7) end = cut + 1
  const result = s.slice(0, end).trim() + '…'
  return estimateTokens(result) <= maxTokens ? result : ''

}

/**
 * 精确组装单个场次的上下文（按预算严格控量，仅加载本场相关资产与状态）。
 */
export function assembleSceneContext(dbStore, {
  projectId,
  episodeNum,
  sceneNum,
  budget = computeTokenBudget(),
  systemReserveTokens = 1500,
  sourceText = '',
} = {}) {
  const project = dbStore.getNovelProject(projectId)
  if (!project) throw new Error(`未找到长篇项目：${projectId}`)

  const scene = dbStore.getStoryScene(projectId, episodeNum, sceneNum)
  const prevScene = dbStore.getPreviousStoryScene(projectId, episodeNum, sceneNum)

  const allAssets = dbStore.listStoryAssets(projectId)
  const wantedCodes = new Set([
    ...(scene?.characterVariantIds || []),
    ...(scene?.propIds || []),
    scene?.locationVariantId || '',
  ].filter(Boolean))

  const haystack = `${scene?.title || ''} ${scene?.outline || ''} ${scene?.scriptText || ''} ${sourceText}`
  const matchedAssets = allAssets.filter((a) => {
    if (wantedCodes.has(a.code) || a.variants.some((v) => wantedCodes.has(v.code))) return true
    if (a.name && haystack.includes(a.name)) return true
    return (a.aliases || []).some((al) => al && haystack.includes(al))
  })

  const entityCodes = new Set(matchedAssets.map((a) => a.code))
  const states = dbStore.listStoryStates(projectId, { beforeEpisode: episodeNum, beforeScene: sceneNum })
  const relevantStates = states.filter((st) => st.stateType === 'foreshadow' ? !st.resolved : (!entityCodes.size || entityCodes.has(st.entityCode) || matchedAssets.some(a => a.name === st.entityCode || a.aliases?.includes(st.entityCode))))

  const epOutline = Array.isArray(project.episodeOutline)
    ? project.episodeOutline.find((e) => Number(e.episodeNum || e.index) === Number(episodeNum))
    : null

  const usable = Math.max(0, budget.availableInput - systemReserveTokens)
  const allocations = {
    worldAndEpisode: Math.floor(usable * 0.16),
    assets: Math.floor(usable * 0.24),
    memoryAndPrev: Math.floor(usable * 0.14),
    sceneContent: Math.floor(usable * 0.46),
  }

  const worldText = trimToTokenBudget(
    JSON.stringify({ title: project.title, style: project.stylePrompt, worldBible: project.worldBible, episodeOutline: epOutline || null }),
    allocations.worldAndEpisode,
  )
  const assetsText = trimToTokenBudget(
    JSON.stringify(matchedAssets.map((a) => ({
      code: a.code,
      kind: a.kind,
      name: a.name,
      basePrompt: a.basePrompt,
      variants: a.variants.map((v) => ({ code: v.code, label: v.label, delta: v.promptDelta })),
    }))),
    allocations.assets,
  )
  const memoryText = trimToTokenBudget(
    JSON.stringify({
      previousSceneSummary: prevScene?.summary || '',
      activeStates: relevantStates.slice(-16).map((s) => ({ ep: s.episodeNum, entity: s.entityCode, type: s.stateType, content: s.content })),
    }),
    allocations.memoryAndPrev,
  )
  const sceneText = trimToTokenBudget(
    scene ? (scene.scriptText || scene.outline || '') : '',
    allocations.sceneContent,
  )

  const sections = { worldText, assetsText, memoryText, sceneText }
  const totalTokens = estimateTokens(worldText) + estimateTokens(assetsText) + estimateTokens(memoryText) + estimateTokens(sceneText)

  return {
    projectId,
    episodeNum,
    sceneNum,
    matchedAssetCount: matchedAssets.length,
    totalAssetCount: allAssets.length,
    budget,
    allocations,
    sections,
    totalTokens,
  }
}
