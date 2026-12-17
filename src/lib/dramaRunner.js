/** 短剧流水线执行引擎：由本地 SKILL.md 驱动改写、提取、拆镜与提示词编译。 */
import { chatCompletion } from './api.js'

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
  ], { temperature: 0.7, maxTokens: 12288 })
  return String(text || '').trim()
}

/** 阶段 03：AI 资产提取（角色/场景/道具去重，由 extract 阶段 SKILL.md 驱动） */
export async function runDramaExtractAssets({ channel, model, scriptText, existingAssets = [], skillBody, stylePrompt = '' }) {
  if (!channel || !model) throw new Error('请先在顶栏选择文本模型')
  const clean = String(scriptText || '').trim()
  if (!clean) throw new Error('请先完成「02 AI 改写」或在剧本中输入内容')
  const existingSummary = existingAssets.length
    ? `\n# 项目已有资产（同名请保持一致，避免重复创建）\n${existingAssets.map((a) => `- [${a.type}] ${a.name}：${a.appearance || a.summary || ''}`).join('\n')}`
    : ''
  const system = [
    skillBody || '从剧本中提取角色、场景和道具，并严格输出 JSON：{ "characters": [], "scenes": [], "props": [] }。',
    stylePrompt ? `\n# 全局画风（请融入每条 imagePrompt）\n${stylePrompt}` : '',
    existingSummary,
  ].filter(Boolean).join('\n')

  const raw = await chatCompletion(channel, model, [
    { role: 'system', content: system },
    { role: 'user', content: `请提取以下剧本中的全部角色、场景与关键道具（严格输出 JSON）：\n\n${clean}` },
  ], { temperature: 0.3, maxTokens: 12288 })

  const parsed = parseLlmJson(raw)
  const normalize = (arr, type) => (Array.isArray(arr) ? arr : [])
    .filter((x) => x && String(x.name || '').trim())
    .map((x) => ({
      type,
      name: String(x.name).trim(),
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

/** 阶段 04：AI 拆解分镜（由 storyboard 阶段 SKILL.md 驱动） */
export async function runDramaBreakStoryboards({ channel, model, scriptText, assets = [], maxShotSeconds = 10, skillBody, stylePrompt = '', aspect = '9:16' }) {
  if (!channel || !model) throw new Error('请先在顶栏选择文本模型')
  const clean = String(scriptText || '').trim()
  if (!clean) throw new Error('请先完成「02 AI 改写」')
  const assetList = assets.length
    ? assets.map((a) => `- [${a.type}] ${a.name}：${a.appearance || a.summary || ''}`).join('\n')
    : '（暂未提取资产，可直接按剧本中的角色与场景命名）'

  const system = [
    skillBody || '将剧本拆解为分镜 JSON：{ "shots": [...] }。',
    `\n# 制作参数\n- 画幅比例：${aspect}\n- 单镜时长上限：${maxShotSeconds} 秒（超过必须拆成连续镜头）`,
    stylePrompt ? `\n# 全局画风\n${stylePrompt}` : '',
    `\n# 已建档资产（请在 videoPrompt 中使用 @名字 引用）\n${assetList}`,
  ].filter(Boolean).join('\n')

  const raw = await chatCompletion(channel, model, [
    { role: 'system', content: system },
    { role: 'user', content: `请将以下剧本拆解为连续可拍摄的分镜 JSON：\n\n${clean}` },
  ], { temperature: 0.4, maxTokens: 16384 })

  const parsed = parseLlmJson(raw)
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.shots) ? parsed.shots : [])
  return arr.map((s, idx) => ({
    title: String(s.title || `镜头 ${idx + 1}`).trim(),
    sceneName: String(s.sceneName || s.scene || '').trim(),
    characters: Array.isArray(s.characters) ? s.characters.map(String).filter(Boolean) : [],
    props: Array.isArray(s.props) ? s.props.map(String).filter(Boolean) : [],
    duration: Math.max(3, Math.min(Number(s.duration) || 5, maxShotSeconds)),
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
  const matchedAssets = assets.filter((a) =>
    shot.sceneName === a.name
    || (shot.characters || []).includes(a.name)
    || (shot.props || []).includes(a.name)
    || (shot.videoPrompt || '').includes(`@${a.name}`),
  )
  const assetText = matchedAssets.map((a) => `- @${a.name}（${a.type}）：${a.appearance || a.summary || ''}`).join('\n')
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
    assetText ? `\n关联资产设定：\n${assetText}` : '',
    prevShot ? `\n上一镜结尾参考：${prevShot.blocking || prevShot.description || ''}` : '',
  ].filter(Boolean).join('\n')

  const out = await chatCompletion(channel, model, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ], { temperature: 0.5, maxTokens: 4096 })
  return String(out || '').trim()
}

/** 提交视频前：收集关联资产参考图，并按目标视频模型转换 @名字 标签。 */
export function prepareShotVideoPayload({ shot, assets = [], stylePrompt = '', videoModel = '', maxChars = 3600 }) {
  const linkedAssets = []
  const seen = new Set()
  const addAsset = (a) => {
    if (!a || seen.has(a.id) || (!a.assetId && !a.src)) return
    seen.add(a.id)
    linkedAssets.push(a)
  }
  for (const a of assets) {
    if (
      shot.sceneName === a.name
      || (shot.characters || []).includes(a.name)
      || (shot.props || []).includes(a.name)
      || (shot.videoPrompt || '').includes(`@${a.name}`)
    ) {
      addAsset(a)
    }
  }

  let prompt = String(shot.videoPrompt || shot.description || '').trim()
  const modelLower = String(videoModel || '').toLowerCase()
  const isGrok = /grok/.test(modelLower)
  const isMinimax = /minimax|hailuo|h3|tela|ref2va|fl2va/.test(modelLower)

  if (linkedAssets.length && (isGrok || isMinimax)) {
    linkedAssets.forEach((a, i) => {
      const tag = isGrok ? `<IMAGE_${i + 1}>` : `<Picture ${i + 1}>`
      const re = new RegExp(`@${a.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g')
      if (re.test(prompt)) prompt = prompt.replace(re, `${a.name}(${tag})`)
    })
  }

  if (stylePrompt && !prompt.includes(stylePrompt.slice(0, 8))) {
    prompt = `${prompt}\n【画风与质感】${stylePrompt}`
  }
  if (prompt.length > maxChars) prompt = prompt.slice(0, maxChars)

  return {
    prompt,
    references: linkedAssets.map((a) => ({ assetId: a.assetId, src: a.src, name: a.name })),
    linkedAssets,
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
