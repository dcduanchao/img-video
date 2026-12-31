import { autoDetectMapping, parseWorkflowJson, validateImageBindings } from './comfyui.js'
import { isComfyChannelId, parseComfyEndpoints } from './concurrency.js'
import { chatCompletion } from './api.js'
import { parseLlmJson } from './dramaRunner.js'

// 新短剧默认优先支持多参考图的单镜 Ref2VA；忽略禁用或多段专用工作流。
export function preferredDramaVideo(workflows = [], fallback = {}) {
  const wf = workflows.find(w => {
    if (w.enabled === false || !w.name) return false
    try {
      const graph = parseWorkflowJson(w.jsonText)
      const nodes = Object.values(graph).map(n => n.class_type || '')
      return nodes.filter(n => /Ref2VASampler|ReferenceToVideo/i.test(n)).length === 1 &&
        !nodes.some(n => /SegmentSampler|TailPins|JoinH3Segments/i.test(n))
    } catch { return false }
  })
  return wf ? { ...fallback, model: wf.name } : { ...fallback }
}

export function workflowProfile(wf) {
  const graph = parseWorkflowJson(wf.jsonText)
  const mapping = autoDetectMapping(graph)
  const nodes = Object.values(graph).map(n => n.class_type).join(' ')
  const video = (wf.kind || wf.mapping?.kind || mapping.kind) === 'video'
  const ref = /ref2va|referencetovideo/i.test(nodes)
  const fl = /fl2va/i.test(nodes)
  const edit = Boolean(mapping.dynamicImageSlot || mapping.imagePath || /LoadImage/i.test(nodes) || /\{\{image_\d+}}/.test(wf.jsonText))
  return { wf, graph, video, ref, fl, edit, nodes }
}

// 只有显式选择 ComfyUI 渠道且开启自动选流时，才按输入选择工作流。自动模式只选已启用、能绑定实际输入的工作流。
export function routeWorkflow(config, project, { video = false, count = 0, first = false, last = false }) {
  if (!project.autoRoute) return null
  if (!config?.enabled) throw new Error('请启用 ComfyUI 或关闭自动选流')
  const candidates = []
  for (const wf of config.workflows || []) {
    if (wf.enabled === false) continue
    try {
      const p = workflowProfile(wf)
      if (p.video !== video) continue
      const pics = Array.from({ length: count }, () => ({}))
      if (video) {
        if (!first && p.fl) continue
        if (count && !p.ref && p.fl) continue
        if (first && p.ref && !/MieTelaRef2VA(?:References|Sampler)/i.test(p.nodes)) continue
        if (last && !p.fl && !p.ref && !wf.mapping?.lastFramePath) continue
      } else if (!count && p.edit) continue
      validateImageBindings(p.graph, wf.mapping, video ? { first, last, references: pics } : pics, video)
      const score = video ? (count ? Number(p.ref) : Number(p.fl)) :
        Number((count ? /h3|tela|minimax/i : /qwen/i).test(p.nodes + ' ' + wf.name))
      candidates.push({ wf, score, pictureTags: p.ref })
    } catch { /* 格式错误或输入不兼容的工作流不可参与自动选择 */ }
  }
  candidates.sort((a, b) => b.score - a.score)
  const wf = candidates[0]?.wf
  if (!wf) throw new Error(`没有兼容的${video ? '视频' : '图片'}工作流（${count} 张参考图${first ? '、首帧' : ''}${last ? '、尾帧' : ''}）`)
  const url = project[video ? 'videoHost' : 'imageHost']
  const host = parseComfyEndpoints(config).find(e => e.url === url)
  if (url && !host) throw new Error('绑定的 ComfyUI 实例已移除，请重新分配')
  return { channelId: host?.id || '__comfyui__', model: wf.name, ...(candidates[0].pictureTags ? { pictureTags: true } : {}) }
}

/** 顶栏渠道是硬约束：云端/API 模型不能被自动选流切到 ComfyUI。 */
export function resolveDramaRoute(config, project, primary, inputs = {}) {
  if (!primary?.channelId || !primary?.model || !isComfyChannelId(primary.channelId)) return primary
  const key = inputs.video ? 'videoHosts' : 'imageHosts'
  const selected = Array.isArray(project?.[key]) ? [...project[key]] : []
  // 短剧顶栏负责选模型，实例选择交给独立的在线多选池；兼容历史单卡配置，
  // 但旧单选键不再暗中将新任务锁在 GPU0 上。
  const choice = {...primary, channelId:'__comfyui__'}
  const workflow = project?.autoRoute
    ? routeWorkflow(config,{...project, imageHost:'',videoHost:''},inputs) || choice
    : choice
  return {...workflow,channelId:'__comfyui__',comfyHostUrls:selected}
}

export function combineShots(shots, id) {
  if (shots.length < 2 || shots.some(s => s.parts || s.videoUrl || s.pendingJob || s.clipId !== shots[0].clipId)) {
    throw new Error('只能合并同一 Clip 内尚未出片且无待恢复任务的连续分镜')
  }
  if (shots.some((s,i) => i && (s.keyframeSrc || s.keyframeAssetId) ||
      i < shots.length - 1 && s.targetFrame || /<Picture\s+\d+>/i.test(s.videoPrompt))) {
    throw new Error('请在生成中间帧和编译 Picture 编号之前合并，以免丢失约束')
  }
  if(shots.some(s=>s.unresolvedLooks?.length))throw Error('先确认未建档的服装版本再合并镜头')
  const automaticLooks=new Map()
  for(const shot of shots)for(const code of shot.characterVariantIds||[]){
    const key=String(code).replace(/_V\d+$/,'')
    if(automaticLooks.has(key)&&automaticLooks.get(key)!==code)throw new Error('片段内自动服装版本不同，请在换装处保持独立镜头')
    automaticLooks.set(key,code)
  }
  const looks = {}
  for (const key of new Set(shots.flatMap(s => Object.keys(s.looks || {})))) {
    const versions = new Set(shots.map(s => s.looks?.[key] || ''))
    if (versions.size > 1) throw new Error('片段内服装版本不同，请统一服装或分开生成')
    looks[key] = shots[0].looks?.[key] || ''
  }
  let duration = 0
  const lines = shots.map((s, i) => {
    const time = new Date(Math.round(duration * 1000)).toISOString().slice(14, 23)
    const body = String(s.videoPrompt || s.description || '').replace(/^\s*\[Shot\s*\d+\]\s*/i, '')
    if (!body || !(Number(s.duration) > 0)) throw new Error('每镜都需要提示词和时长')
    duration += Number(s.duration)
    return `[Shot ${i+1}] ${i ? 'At ' + time + ', the camera cuts to ' : ''}${body}`
  })
  if (duration > 15) throw new Error('合并总时长不可超过 15 秒，请先调整单镜时长')
  const unique = key => [...new Set(shots.flatMap(s => s[key] || []))]
  const referenceOrder=s=>s.referenceBindings?.length?s.referenceBindings.map(v=>v.dramaAssetId||v.label):(s.referenceImages||[])
  if(shots.some(s=>/<Picture\s+\d+>|<IMAGE_\d+>/i.test(s.videoPrompt||''))&&shots.some(s=>JSON.stringify(referenceOrder(s))!==JSON.stringify(referenceOrder(shots[0])))){
    throw Error('镜头参考图编号顺序不同，请先统一参考图再合并')
  }
  const refs = unique('referenceImages')
  if (refs.length && shots.some(s => !s.referenceImages?.length)) {
    throw new Error('请统一使用自动绑定或显式参考图，再合并镜头')
  }
  if (refs.length > 9) throw new Error('合并后超过 9 张参考图')
  const prompt = lines.join('\n')
  if (prompt.length > 3500) throw new Error('合并提示词过长，请精简')
  return { ...shots[0], id, looks, parts: shots, duration, clipDuration: duration, title: `Clip ${shots[0].clipId} · ${shots.length} 镜`,
    videoPrompt: prompt, description: prompt, characters: unique('characters'), characterVariantIds:[...automaticLooks.values()], characterLooks:Object.assign({},...shots.map(s=>s.characterLooks||{})), props: unique('props'),
    dialogue: shots.map(s => s.dialogue).filter(Boolean).join('\n'), referenceImages: refs,
    referenceBindings:refs.map(label=>shots.flatMap(s=>s.referenceBindings||[]).find(v=>v.label===label)||{label,dramaAssetId:''}),
    targetFrame: shots.at(-1).targetFrame, endPrompt: shots.at(-1).endPrompt,
    pictureIds: null, status: 'idle', error: '' }
}

export function snapshotLook(asset, name) {
  if (!name.trim() || (!asset.assetId && !asset.src)) throw new Error('需要版本名称和已确认的角色图')
  if (asset.looks?.some(x => x.name === name.trim())) throw new Error('版本名已存在，请换一个名称')
  const { assetId, src, outfit, imagePrompt, sheet, useSheet, expression, outfitRef } = asset
  return { name: name.trim(), assetId, src, outfit, imagePrompt, sheet: sheet || null, useSheet: !!useSheet, expression: expression || null, outfitRef:outfitRef||null }
}

export function parseReview(raw, clipId) {
  const data = parseLlmJson(raw)
  const result = data?.results?.find(r => String(r.clipId) === String(clipId))
  if (typeof result?.pass !== 'boolean' || !Array.isArray(result.issues)) throw new Error('质检结果缺少对应片段或格式错误')
  return { pass: result.pass && !result.issues.length, issues: result.issues.map(String), hint: String(result.rerunHint || '') }
}

export async function skillText(channel, model, skill, context) {
  if (!skill?.body) throw new Error('缺少所需的生图 Skill，请检查技能工坊')
  const response = await chatCompletion(channel, model, [
    { role: 'system', content: skill.body + '\n本次只生成指定的一张图。只输出一段可直接生图的提示词，不含文件名、尺寸、列表、解释或 Markdown。' },
    { role: 'user', content: JSON.stringify(context) },
  ], { temperature: 0.35, maxTokens: 2048 })
  const prompt = String(response || '').trim()
  if (!prompt) throw new Error('Skill 未返回提示词')
  return prompt
}

function waitEvent(el, event, start) {
  return new Promise((resolve, reject) => {
    const finish = ok => {
      clearTimeout(timer)
      el.removeEventListener(event, done)
      el.removeEventListener('error', fail)
      ok ? resolve() : reject(new Error('无法读取质检画面，请检查本地视频和浏览器解码支持'))
    }
    const done = () => finish(true)
    const fail = () => finish(false)
    const timer = setTimeout(fail, 20000)
    el.addEventListener(event, done)
    el.addEventListener('error', fail)
    start()
  })
}

function thumbnail(media) {
  const w = media.videoWidth || media.naturalWidth
  const h = media.videoHeight || media.naturalHeight
  const scale = Math.min(1, 640 / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  canvas.getContext('2d').drawImage(media, 0, 0, canvas.width, canvas.height)
  return { type: 'image_url', image_url: { url: canvas.toDataURL('image/jpeg', 0.8) } }
}

export async function reviewVideo(channel, model, skill, shot, refs) {
  if (!skill?.body || skill.stage !== 'qc') throw new Error('请安装视频质检 Skill')
  const clipId = shot.clipId ?? 1
  const content = [{ type: 'text', text: JSON.stringify({ clipId, plan: shot.videoPrompt, dialogue: shot.dialogue }) }]
  for (const ref of refs.slice(0, 4)) {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    await waitEvent(image, 'load', () => { image.src = ref.src })
    content.push({ type: 'text', text: '对照图 ' + ref.name }, thumbnail(image))
  }
  const video = document.createElement('video')
  video.muted = true
  video.crossOrigin = 'anonymous'
  try {
    await waitEvent(video, 'loadeddata', () => { video.src = shot.videoUrl })
    if (!Number.isFinite(video.duration)) throw new Error('视频时长无效')
    for (const fraction of [0, 0.25, 0.5, 0.75, 0.99]) {
      if (fraction) await waitEvent(video, 'seeked', () => { video.currentTime = video.duration * fraction })
      content.push({ type: 'text', text: `视频 ${video.currentTime.toFixed(2)} 秒` }, thumbnail(video))
    }
  } finally {
    video.removeAttribute('src')
    video.load()
  }
  const raw = await chatCompletion(channel, model, [
    { role: 'system', content: skill.body + '\n仅评估所提供的五帧画面。未提供声音，不判断音色、对白、口型或采样之间的动作。只返回指定 clipId。' },
    { role: 'user', content },
  ], { temperature: 0.1, maxTokens: 2048 })
  return parseReview(raw, clipId)
}
