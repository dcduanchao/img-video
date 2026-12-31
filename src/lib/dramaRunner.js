import { assetDetails } from '../../server/productionScenes.mjs'
import { resolveReferenceSlots, resolveReferenceAsset, bindShotReferences } from '../../server/referenceBindings.mjs'
import { validateAssetExtraction } from '../../server/assetExtraction.mjs'
import { resolveShotLook, variantImage, hasImage, wardrobePromptLocks } from './wardrobe.js'
/** 短剧流水线执行引擎：由本地 SKILL.md 驱动改写、提取、拆镜与提示词编译。 */
import { chatCompletion } from './api.js'
import { modelConcurrencyLimit } from './modelConcurrency.js'

export const DRAMA_STYLE_PRESETS = [
  { id: 'cinematic', name: '实拍电影感', prompt: '实拍电影感，35mm 胶片质感，自然电影布光，浅景深，真实皮肤与布料纹理，克制高级色调，高细节，高清晰度' },
  { id: 'anime_2d', name: '精致日系漫剧', prompt: '高品质日系动画电影画风，干净细腻线条，柔和赛璐璐光影，通透色彩层次，高细节，高清晰度' },
  { id: 'guofeng_3d', name: '国风 3D 仙侠', prompt: '次世代国风 3D 动画电影质感，细腻丝绸与玉石材质，体积光与云雾氛围，电影级渲染，高细节，高清晰度' },
  { id: 'cyberpunk', name: '赛博霓虹夜景', prompt: '赛博朋克实拍电影感，潮湿反光街道，冷蓝与品红霓虹对比光，体积雾，电影宽银幕构图，高细节，高清晰度' },
  { id: 'urban_drama', name: '现代都市短剧', prompt: '现代都市实拍网剧质感，柔和自然光与室内暖光层次，干净画面构图，真实人物表情细节，高清晰度' },
  { id: 'custom', name: '自定义画风', prompt: '' },
]

export const MAX_ENDFRAME_CHAIN_DEPTH = 2

export function parseLlmJson(raw) {
  const text = String(raw || '').trim()
  if (!text) throw new Error('模型返回为空')
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = (fenced ? fenced[1] : text).trim()
  try { return JSON.parse(candidate) } catch {}
  const firstObj = candidate.indexOf('{')
  const lastObj = candidate.lastIndexOf('}')
  if (firstObj >= 0 && lastObj > firstObj) {
    try { return JSON.parse(candidate.slice(firstObj, lastObj + 1)) } catch {}
  }
  const firstArr = candidate.indexOf('[')
  const lastArr = candidate.lastIndexOf(']')
  if (firstArr >= 0 && lastArr > firstArr) {
    try { return JSON.parse(candidate.slice(firstArr, lastArr + 1)) } catch {}
  }
  if (/^```json/i.test(text) && !text.trim().endsWith('```')) {
    throw new Error('模型输出被截断（JSON 未闭合），常见原因是思考模型消耗了过多 reasoning tokens。请重试，或换用非思考模型 / 缩短单集剧本。')
  }
  throw new Error('模型输出不是合法 JSON，请重试或检查当前 Skill 指令')
}

/** 统计改写脚本里的段落/镜头数，用于顶栏徽章展示。 */
export function countScriptParagraphs(text) {
  const clean = String(text || '').trim()
  if (!clean) return 0
  const shotMatches = clean.match(/\[Shot\s*\d+\]/gi)
  if (shotMatches && shotMatches.length) return shotMatches.length
  return clean.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).length
}

/** 直接从 MiniMax H3 风格的 [Shot N] 文本解析分镜（无需再次调用 LLM 也能秒拆）。 */
export function parseMultimodalShots(scriptText, maxShotSeconds = 10) {
  const text = String(scriptText || '').trim()
  if (!text) return []
  const soundMatch = text.match(/overall_soundscape\s*[:：]\s*([^\n]+)/i)
  const musicMatch = text.match(/non_diegetic_music\s*[:：]\s*([^\n]+)/i)
  const soundscape = soundMatch ? soundMatch[1].trim() : ''
  const music = musicMatch ? musicMatch[1].trim() : ''

  const body = text
    .replace(/overall_soundscape\s*[:：][\s\S]*$/i, '')
    .replace(/^integrated_multimodal_description\s*[:：]\s*/i, '')
    .trim()

  const re = /\[Shot\s*(\d+)\]/gi
  const markers = []
  let m
  while ((m = re.exec(body)) !== null) {
    markers.push({ num: Number(m[1]), index: m.index, end: m.index + m[0].length })
  }
  if (!markers.length) return []

  const shots = []
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i].end
    const end = i + 1 < markers.length ? markers[i + 1].index : body.length
    const seg = body.slice(start, end).trim()
    if (!seg) continue
    const dlgMatch = seg.match(/<d>([\s\S]*?)<\/d>/i) || seg.match(/[「“"]([^」”"]+)[」”"]/)
    const dialogue = dlgMatch ? dlgMatch[1].trim() : ''
    const sizeMatch = seg.match(/(大远景|远景|全景|中景|中近景|近景|特写|大特写)/)
    const moveMatch = seg.match(/(缓慢推近|推近|拉远|横移|右移|左移|平移|跟随|固定机位|手持|微倾|上摇|下摇)/)
    const promptParts = [`[Shot ${markers[i].num}] ${seg}`]
    if (soundscape) promptParts.push(`环境音效：${soundscape}`)
    if (music) promptParts.push(`配乐氛围：${music}`)
    shots.push({
      title: `镜头 ${markers[i].num}`,
      sceneName: '',
      characters: [],
      props: [],
      duration: Math.min(Math.max(4, Math.ceil(seg.length / 26)), maxShotSeconds),
      shotSize: sizeMatch ? sizeMatch[1] : '中景',
      cameraMove: moveMatch ? moveMatch[1] : '平稳运镜',
      blocking: '',
      dialogue,
      description: seg,
      keyframePrompt: seg.replace(/<d>[\s\S]*?<\/d>/gi, '').trim(),
      videoPrompt: promptParts.join('\n'),
    })
  }
  return shots
}

/** 阶段 02：AI 剧本改写（由 rewrite 阶段 SKILL.md 驱动） */
export async function runDramaRewrite({ channel, model, sourceText, skillBody, stylePrompt = '', aspect = '9:16', maxShotSeconds = 10 }) {
  if (!channel || !model) throw new Error('请先在顶栏选择文本模型')
  const clean = String(sourceText || '').trim()
  if (!clean) throw new Error('请先在「01 原始内容」中输入小说或素材')
  const system = [
    skillBody || '你是专业短剧编剧，请将用户提供的原始内容改写为画面感强、可直接拆镜的剧本。',
    stylePrompt ? `\n# 项目视觉画风约束\n${stylePrompt}` : '',
    `\n# 制作规格\n- 画幅比例：${aspect}\n- 建议单镜时长上限：${maxShotSeconds} 秒`,
  ].filter(Boolean).join('\n')

  const text = await chatCompletion(channel, model, [
    { role: 'system', content: system },
    { role: 'user', content: `请按规范改写以下原始内容：\n\n${clean}` },
  ], { temperature: 0.7, maxTokens: Math.min(12288,Number(channel.textMaxOutputTokens)||12288), requireComplete:true })
  return String(text || '').trim()
}

/** 阶段 03：AI 资产提取（角色/场景/道具去重，由 extract 阶段 SKILL.md 驱动） */
export async function runDramaExtractAssets({ channel, model, scriptText, existingAssets = [], skillBody, stylePrompt = '' }) {
  if (!channel || !model) throw new Error('请先在顶栏选择文本模型')
  const clean = String(scriptText || '').trim()
  if (!clean) throw new Error('请先完成「02 AI 改写」或在剧本中输入内容')
  const existingSummary = existingAssets.length
    ? `\n# 本次已提取资产（同名保持一致，仍须输出当前块出现的资产）\n${existingAssets.map((a) => `- [${a.type}] ${a.name}：${assetDescription(a)}`).join('\n')}`
    : ''
  const system = [
    skillBody || '从剧本中提取角色、场景和道具，并严格输出 JSON：{ "characters": [], "scenes": [], "props": [] }。',
    stylePrompt ? `\n# 全局画风（请融入每条 imagePrompt）\n${stylePrompt}` : '',
    existingSummary,
  ].filter(Boolean).join('\n')

  const raw = await chatCompletion(channel, model, [
    { role: 'system', content: system },
    { role: 'user', content: `请提取以下剧本中的全部角色、场景与关键道具（严格输出 JSON）：\n\n${clean}` },
  ], { temperature: 0.3, maxTokens: Math.min(16384,Number(channel.textMaxOutputTokens)||16384), requireComplete:true })

  return normalizeAssets(validateAssetExtraction(parseLlmJson(raw)), existingAssets)
}

function assetDescription(a) {
  return [a.subjectNo && `<Subject ${a.subjectNo}>`, a.appearance || a.summary,
    a.outfit && `服装：${a.outfit}`, a.voice && `音色：${a.voice}`, a.owner && `所属：${a.owner}`]
    .filter(Boolean).join('，')
}

export function normalizeAssets(parsed, existingAssets = []) {
  const subjects = new Map(existingAssets.filter(a => a.type === 'character' && Number(a.subjectNo) > 0)
    .map(a => [a.name, Number(a.subjectNo)]))
  const used = new Set(subjects.values())
  function subject(name, requested) {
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
  const normalize = (arr, type) => (Array.isArray(arr) ? arr : [])
    .filter((x) => x && String(x.name || '').trim())
    .map((x) => ({
      type,
      name: String(x.name).trim(),
      ...(type === 'character' ? {
        subjectNo: subject(String(x.name).trim(), x.subjectNo),
        aliases: Array.isArray(x.aliases) ? x.aliases.map(String) : [],
        outfit: String(x.outfit || '').trim(),
        voice: String(x.voice || '').trim(),
        variants:Array.isArray(x.variants)?x.variants:[],
      } : {}),
      ...(type === 'prop' ? { owner: String(x.owner || '').trim() } : {}),
      ...assetDetails(x),
      variants:Array.isArray(x.variants)?x.variants:[],
      summary: String(x.summary || '').trim(),
      appearance: String(x.appearance || '').trim(),
      imagePrompt: String(x.imagePrompt || x.appearance || x.name).trim(),
    }))
  return [
    ...normalize(parsed.characters, 'character'),
    ...normalize(parsed.scenes, 'scene'),
    ...normalize(parsed.props, 'prop'),
  ]
}

// 尽量按场次切分；无场次标记或单场过长时按段落/句子分块。
export function splitStoryboardScript(scriptText, { maxChars = 2600, maxScenes = 2 } = {}) {
  const text = String(scriptText || '').trim()
  if (!text) return []
  const scene = /^\s*(?:#{1,6}\s*|\*\*)?(?:(?:第\s*)?[\d一二三四五六七八九十百零两]+\s*场(?:\s|[:：、.．]|$)|场(?:次|景)?\s*[\d一二三四五六七八九十百零两]+(?:\s|[:：、.．]|$)|(?:Scene|SCENE)\s+\d+\b|\d+[-－]\d+\s|(?:INT|EXT)\.\s)/i
  const scenes = []
  let buffer = ''
  let seenScene = false
  for (const line of text.split('\n')) {
    if (scene.test(line)) {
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
      const cut = Math.max(candidate.lastIndexOf('\n'), candidate.lastIndexOf('。'), candidate.lastIndexOf('！'), candidate.lastIndexOf('？'), candidate.lastIndexOf('；'))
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
      chunks.push(current.join('\n')); current = []; length = 0
    }
    current.push(unit.text); length += unit.text.length + 1
    if (unit.full) { chunks.push(current.join('\n')); current = []; length = 0 }
  }
  if (current.length) chunks.push(current.join('\n'))
  return chunks
}

/** 阶段 04：AI 拆解分镜（由 storyboard 阶段 SKILL.md 驱动）
 * 整剧拆镜 = 按场次分块 + 并发池 + 状态预计算 + 按序合并。
 * - 分块：每块 2 场 / 约 2600 字，单块输出约 4000 tokens，远离输出上限。
 * - 衔接状态不依赖上一块的拆镜结果，而是预计算上一块剧本结尾原文，
 *   因此各块可并行；合并时按块序重排镜号与 clipId，顺序与串行版一致。
 * - 单块失败只重试该块；输出截断/JSON 错误时自动切小一半再拆。
 * - 并发按当前渠道/模型设置，显式 concurrency 只能进一步降低上限。
 */
export async function runDramaBreakStoryboards({ channel, model, scriptText, assets = [], maxShotSeconds = 10, skillBody, stylePrompt = '', aspect = '9:16', onProgress = null, concurrency }) {
  if (!channel || !model) throw new Error('请先在顶栏选择文本模型')
  const clean = String(scriptText || '').trim()
  if (!clean) throw new Error('请先完成「02 AI 改写」')
  const assetList = assets.length
    ? assets.map((a) => `- [${a.type}] ${a.name}（资产ID:${a.id||a.storyCode||a.name}）：${assetDescription(a)}`).join('\n')
    : '（暂未提取资产，可直接按剧本中的角色与场景命名）'

  const system = [
    skillBody || '将剧本拆解为分镜 JSON：{ "shots": [...] }。',
    `\n# 制作参数\n- 画幅比例：${aspect}\n- 单镜时长上限：${maxShotSeconds} 秒（超过必须拆成连续镜头）`,
    stylePrompt ? `\n# 全局画风\n${stylePrompt}` : '',
    `\n# 已建档资产（referenceImages 按 Picture 顺序填写真实资产ID，禁止自造名称；videoPrompt 使用 @标准名）\n${assetList}`,
  ].filter(Boolean).join('\n')

  const chunks = splitStoryboardScript(clean)
  // 状态预计算：每块带上一块剧本结尾（人物位置/道具归属/剧情进度都在原文里），
  // 不等上一块拆完，各块因此可并行；明确禁止把结尾原文重复拆成本块镜头。
  const contexts = chunks.map((_, i) => i === 0 ? ''
    : `\n上一块剧本结尾（仅用于衔接人物位置、道具状态与剧情进度，禁止重复生成其中内容）：\n${chunks[i - 1].slice(-600)}`)

  let doneChunks = 0
  let doneShots = 0
  const report = (label, extra = '') =>
    onProgress?.(`拆镜 ${doneChunks}/${chunks.length} 块 · 已得 ${doneShots} 镜${label ? ` · 正在拆第 ${label} 块` : ''}${extra}`)

  // 纯函数：只返回本块 shots，不写共享状态，并发下不会串镜号。
  async function processChunk(chunk, label, previousContext, depth = 0) {
    let error
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) report(label, ` · 重试 ${attempt - 1}`)
      try {
        const raw = await chatCompletion(channel, model, [
          { role: 'system', content: system },
          { role: 'user', content: `只拆解当前剧本分块内的全部内容，保持原顺序、对白和动作，不重复上一块，不遗漏结尾。严格输出完整 JSON。${previousContext}\n\n${chunk}` },
        ], { temperature: 0.4, maxTokens: Math.min(16384,Number(channel.textMaxOutputTokens)||16384), requireComplete: true })
        // 拆镜不接受从残缺 JSON 内部截取出的局部对象。
        const json = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
        let parsed
        try { parsed = JSON.parse(json) } catch { throw new Error('当前块返回的 JSON 不完整或格式错误') }
        const normalized = normalizeStoryboard(parsed, maxShotSeconds)
        if (!normalized.length || normalized.some(s => !s.videoPrompt && !s.description)) throw new Error('当前块未返回有效分镜')
        for(const s of normalized)bindShotReferences(s,assets)
        return normalized
      } catch (err) {
        error = err
        if (err.code === 'OUTPUT_LIMIT' || /截断|JSON|输出额度|context.*length|token.*limit/i.test(err.message || '')) {
          if (depth < 4 && chunk.length >= 320) {
            const smaller = splitStoryboardScript(chunk, { maxChars: Math.ceil(chunk.length / 2), maxScenes: 1 })
            if (smaller.length > 1) {
              const shots = []
              for (let i = 0; i < smaller.length; i++) {
                const ctx = i === 0 ? previousContext
                  : `\n上一小块剧本结尾（仅用于衔接，禁止重复生成其中内容）：\n${smaller[i - 1].slice(-600)}`
                shots.push(...await processChunk(smaller[i], `${label}.${i + 1}`, ctx, depth + 1))
              }
              return shots
            }
          }
        }
        if (attempt < 3) {
          // 并发下撞限流时退避更久，避免三路一起重试把限流打满。
          const rateLimited = err.status === 429 || /429|rate.?limit|too many/i.test(err.message || '')
          await new Promise(resolve => setTimeout(resolve, (rateLimited ? 2000 : 250) * attempt))
        }
      }
    }
    throw new Error(`第 ${label} 块拆镜失败：${error?.message || error}`)
  }

  // 并发池：最多 pool 路同时拆；任一块最终失败则停止派发新块，
  // 等在跑的块收尾后抛错（与串行版一样整次失败，不产出半成品）。
  const limit=modelConcurrencyLimit(channel,model)
  const pool=Math.max(1,Math.min(limit,Number(concurrency)>0?Math.floor(Number(concurrency)):limit,chunks.length||1))
  const byChunk = new Array(chunks.length)
  let cursor = 0
  let failure = null
  async function worker() {
    while (!failure && cursor < chunks.length) {
      const i = cursor++
      report(String(i + 1))
      try {
        byChunk[i] = await processChunk(chunks[i], String(i + 1), contexts[i])
        doneChunks++
        doneShots += byChunk[i].length
        report('')
      } catch (err) {
        failure = failure || err
      }
    }
  }
  await Promise.all(Array.from({ length: pool }, worker))
  if (failure) throw failure

  // 按块序合并：镜号与 clipId 在这里统一重排，与串行版结果一致。
  const result = []
  let nextClipId = 1
  for (const shots of byChunk) {
    let previousLocal = null
    let globalClipId = null
    for (const shot of shots) {
      const local = shot.clipId
      if (local == null) globalClipId = nextClipId++
      else if (globalClipId == null || local !== previousLocal) globalClipId = nextClipId++
      previousLocal = local
      result.push({ ...shot, clipId: globalClipId, title: /^镜头\s*\d+$/.test(shot.title) ? `镜头 ${result.length + 1}` : shot.title })
    }
  }
  onProgress?.(`已完成 ${chunks.length} 块 · ${result.length} 镜`)
  return result
}

// 继续按单镜渲染，同时保留原始片段及其参考图顺序。
function validShotDuration(value,maxShotSeconds){
  const duration=Number(value)
  if(!Number.isFinite(duration)||duration<3||duration>maxShotSeconds)throw Error('分镜时长不合法，必须为3–'+maxShotSeconds+'秒')
  return duration
}
export function normalizeStoryboard(parsed, maxShotSeconds = 10) {
  const clips = Array.isArray(parsed?.clips) ? parsed.clips
    : [{ shots: Array.isArray(parsed) ? parsed : parsed?.shots }]
  return clips.flatMap((clip, i) => {
    if (!Array.isArray(clip?.shots) || !clip.shots.length) throw new Error(`第 ${i + 1} 个片段缺少分镜`)
    return clip.shots.map(s => {
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('分镜格式错误')
      const refs = s.referenceImages ?? clip.referenceImages
      return {
        ...s,
        clipId: clip.clipId ?? s.clipId ?? (parsed?.clips ? i + 1 : null),
        clipDuration: Number(clip.duration || s.clipDuration) || null,
        startAt: String(s.startAt || ''),
        referenceImages: Array.isArray(refs) ? refs.map(String) : [],
        transition: String(s.transition || '').trim().toUpperCase(),
      }
    })
  }).map((s, idx) => ({
    clipId: s.clipId, clipDuration: s.clipDuration, startAt: s.startAt,
    referenceImages: s.referenceImages, transition: s.transition,
    title: String(s.title || `镜头 ${idx + 1}`).trim(),
    sceneName: String(s.sceneName || s.scene || '').trim(),
    characters: Array.isArray(s.characters) ? s.characters.map(String).filter(Boolean) : [],
    characterLooks: s.characterLooks && typeof s.characterLooks==='object'&&!Array.isArray(s.characterLooks)?s.characterLooks:{},
    props: Array.isArray(s.props) ? s.props.map(String).filter(Boolean) : [],
    duration: validShotDuration(s.duration,maxShotSeconds),
    propLedger:s.propLedger||s.prop_ledger||s.ledger||null,
    shotSize: String(s.shotSize || '中景').trim(),
    cameraMove: String(s.cameraMove || '平稳运镜').trim(),
    blocking: String(s.blocking || '').trim(),
    dialogue: String(s.dialogue || '').trim(),
    description: String(s.description || '').trim(),
    keyframePrompt: String(s.keyframePrompt || s.description || '').trim(),
    videoPrompt: String(s.videoPrompt || s.description || '').trim(),
  }))
}

/** 阶段 04：单镜视频提示词 AI 编译优化（由 video_prompt 阶段 SKILL.md 驱动） */
export async function runDramaOptimizeVideoPrompt({ channel, model, shot, assets = [], skillBody, stylePrompt = '', prevShot = null }) {
  if (!channel || !model) throw new Error('请先在顶栏选择文本模型')
  const { linkedAssets, missing } = prepareShotVideoPayload({ shot, assets, forVideo: true })
  if (missing.length) throw new Error(`缺少指定参考图：${missing.join('、')}`)
  const cast = assets.filter(a => a.type === 'character' && (shot.characters || []).includes(a.name))
    .map(a => {
      const look = a.looks?.find(x => x.name === shot.looks?.[a.id])
      return `- ${a.name}：${assetDescription({ ...a, ...look })}`
    }).join('\n')
  const assetText = linkedAssets.map((a, i) => `- <Picture ${i + 1}> = @${a.name}（${a.type}）：${assetDescription(a)}`).join('\n')
  const system = [
    skillBody || '将分镜信息编译为可直接提交给视频模型的精炼中文提示词。',
    stylePrompt ? `\n# 全局画风锁定\n${stylePrompt}` : '',
  ].filter(Boolean).join('\n')

  const user = [
    `镜头标题：${shot.title || ''}`,
    `景别与运镜：${shot.shotSize || ''} / ${shot.cameraMove || ''}`,
    `时长：${shot.duration || 5} 秒`,
    shot.blocking ? `站位衔接：${shot.blocking}` : '',
    shot.dialogue ? `台词：${shot.dialogue}` : '',
    `画面描述：${shot.description || shot.videoPrompt || ''}`,
    `驱动方式：${shot.driveMode || 'reference'}。${shot.parts ? `保留全部 ${shot.parts.length} 个镜头及时间码` : '本次只编写一个镜头'}，严格按下表编号，不输出接线表。`,
    cast ? `人物设定（不代表已上传图片）：\n${cast}` : '',
    assetText ? `实际参考图：\n${assetText}` : '无参考图，禁止生成 Picture 引用。',
    prevShot ? `\n上一镜结尾参考：${prevShot.blocking || prevShot.description || ''}` : '',
  ].filter(Boolean).join('\n')

  const out = await chatCompletion(channel, model, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], { temperature: 0.5, maxTokens: 4096 })
  return String(out || '').trim()
}

/** 提交视频前：收集关联资产参考图，并按目标视频模型转换 @名字 标签。 */
export function prepareShotVideoPayload({ shot, assets = [], stylePrompt = '', videoModel = '', maxChars = 3600, forVideo = false }) {
  const frameOnly = forVideo && shot.frameOnly && shot.driveMode !== 'reference'
  const outfitLocks=wardrobePromptLocks(assets,shot)
  if (frameOnly) assets = []
  const linkedAssets = [], missing = []
  const seen = new Set()
  const requestedCodes = [shot.locationVariantId,...(shot.characterVariantIds||[]),...(shot.propIds||[])].filter(Boolean).map(String)
  const codeMatch = a=>a.storyCode&&requestedCodes.some(code=>code===a.storyCode||code.startsWith(a.storyCode+'_V'))
  const addAsset = (a,required=false,slot=0,label='') => {
    if (!a || (!slot&&seen.has(a.id))) return
    const resolved=resolveShotLook(a,shot), image=variantImage(resolved.look)
    if (!hasImage(image)) {
      // Assigned wardrobe must not fall back to base identity or an unrelated look.
      if(required||resolved.look!==a)missing.push(a.name+(resolved.look!==a?' / '+resolved.label:''))
      return
    }
    seen.add(a.id)
    const selected={...a,...resolved.look,id:a.id,name:a.name,type:a.type,storyCode:a.storyCode}
    linkedAssets.push({...selected,assetId:image.assetId,src:image.src,referenceSlot:slot||linkedAssets.length+1,referenceLabel:label})
  }
  const slots=frameOnly?[]:resolveReferenceSlots(shot,assets)
  for(const [i,slot] of slots.entries()){
    if(!slot.asset)missing.push(slot.label)
    else addAsset(slot.asset,true,i+1,slot.label)
  }
  // Automatic fallback is only used in the absence of explicit slots.
  if(!slots.length&&!frameOnly){
    const scene=resolveReferenceAsset(shot.sceneName,assets.filter(a=>a.type==='scene'),shot)
    for(const a of assets){
      if((a.type==='scene'?scene===a||(!shot.sceneName&&codeMatch(a)):codeMatch(a))
        ||(shot.characters||[]).some(n=>n===a.name||a.aliases?.includes(n)||n===a.storyCode)
        ||(shot.props||[]).includes(a.name)
        ||(shot.videoPrompt||'').includes('@'+a.name)){
        addAsset(a)
      }
    }
  }

  let prompt = String(shot.videoPrompt || shot.description || '').trim()
  if(outfitLocks)prompt='【本镜角色服装必须遵守；冲突时以对应参考图及此处服装为准】\n'+outfitLocks+'\n'+prompt
  const modelLower = String(videoModel || '').toLowerCase()
  const isGrok = /grok/.test(modelLower)
  const isMinimax = /minimax|hailuo|h3|tela|ref2va|fl2va/.test(modelLower)

  if (linkedAssets.length && (isGrok || isMinimax) && !/<Picture \d+>/i.test(prompt)) {
    // 同名开头的角色优先替换较长的名称，编号仍沿用原顺序。
    const ordered = linkedAssets.map((a, i) => ({ a, i })).sort((x, y) => y.a.name.length - x.a.name.length)
    ordered.forEach(({ a, i }) => {
      const tag = isGrok ? `<IMAGE_${a.referenceSlot}>` : `<Picture ${a.referenceSlot}>`
      const re = new RegExp(`@${a.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g')
      if (re.test(prompt)) prompt = prompt.replace(re, `${a.name}(${tag})`)
    })
  }

  if (stylePrompt && !prompt.includes(stylePrompt.slice(0, 8))) {
    prompt = `${prompt}\n【画风与质感】${stylePrompt}`
  }
  if (prompt.length > maxChars && !shot.parts) prompt = prompt.slice(0, maxChars)

  return {
    prompt,
    references: linkedAssets.map((a) => ({ assetId: a.assetId, src: a.src, name: a.name })),
    linkedAssets, missing,
  }
}

/** 调用 server.mjs 抽取视频首/尾帧，用于接戏链。 */
export async function extractVideoFrame(url, at = 'last') {
  const r = await fetch('/api/extract-frame', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, at }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `抽帧失败 (${r.status})`)
  return j.url
}

/** 调用 server.mjs 拼接整集视频。 */
export async function composeEpisodeVideos(clips, aspect = '9:16') {
  const r = await fetch('/api/compose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clips, aspect }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `拼接失败 (${r.status})`)
  return j
}

export function sameSceneContinuation(prev, shot) {
  const scene = prev?.sceneName?.trim()
  return Boolean(scene && scene === shot?.sceneName?.trim()
    && (!prev.sceneNum||!shot.sceneNum||prev.sceneNum===shot.sceneNum)
    && (!shot.transition || shot.transition === 'CONTINUE'))
}

export function checkShotReferences(payload, shot) {
  if (payload.missing.length) throw new Error(`缺少指定参考图：${payload.missing.join('、')}，请补图或调整参考图列表`)
  if (payload.references.length > 9) throw new Error('单镜最多使用 9 张参考图，请减少关联资产')
  for (const [, n] of payload.prompt.matchAll(/<Picture\s+(\d+)>/gi)) {
    if (!payload.references[Number(n) - 1]) throw new Error(`参考图 Picture ${n} 不存在，请重新优化提示词`)
  }
  if (shot.pictureIds && /<Picture\s+\d+>/i.test(payload.prompt)
      && shot.pictureIds.join(',') !== payload.linkedAssets.map(a => a.id).join(',')) {
    throw new Error('参考图已改变，请重新优化视频提示词')
  }
}

export function requireDriveFrame(shot, prev) {
  if (shot.driveMode === 'prev_frame' && (!prev?.videoUrl || !prev?.lastFrameUrl || prev.wardrobeVideoStale)) {
    throw new Error('无法接戏，请先生成上一镜视频并提取尾帧')
  }
  if (shot.driveMode === 'keyframe' && !shot.keyframeAssetId && !shot.keyframeSrc) {
    throw new Error('首帧生成失败，已停止提交视频')
  }
}
