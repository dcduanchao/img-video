import { reactive, watch } from 'vue'
import { uid, findChannel, runImageGeneration, runVideoGeneration, srcOf } from '../store.js'
import { chatCompletion } from '../lib/api.js'

const KEY = 'wanxiang.film.v1'
let saved
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') } catch { saved = {} }
export const film = reactive({
  projects: Array.isArray(saved?.projects) ? saved.projects : [],
  activeId: saved?.activeId || '',
  busy: false, progress: '', error: '', storageError: ''
})
watch(() => [film.projects, film.activeId], () => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ projects: film.projects, activeId: film.activeId }))
    film.storageError = ''
  } catch (e) { film.storageError = '项目保存失败：' + e.message }
}, { deep: true, flush: 'sync' })

export function newProject() {
  const p = { id: uid('film'), title: '未命名影视项目', style: '电影写实', aspect: '16:9', script: '', assets: [], shots: [], output: '', textChoice: '', imageChoice: '', videoChoice: '' }
  film.projects.push(p); film.activeId = p.id
}
export function newAsset(kind = 'character') {
  return { id: uid('fa'), kind, name: '', description: '', image: null }
}
export function newShot() {
  return { id: uid('shot'), title: '', scene: '', action: '', camera: '', dialogue: '', seconds: 5, imagePrompt: '', videoPrompt: '', assetIds: [], image: null, video: null, continuity: false, status: '', error: '' }
}
const str = v => typeof v === 'string' ? v.trim() : ''
export function choice(value) {
  let c
  try { c = JSON.parse(value) } catch { throw new Error('请先选择对应模型') }
  if (!c.channelId || !c.model || !findChannel(c.channelId)) throw new Error('请选择有效模型')
  return c
}
async function ask(p, instruction, input) {
  const c = choice(p.textChoice)
  return chatCompletion(findChannel(c.channelId), c.model, [
    { role: 'system', content: instruction },
    { role: 'user', content: input }
  ], { temperature: 0.3, maxTokens: 8192 })
}
function arrayResult(raw) {
  const t = str(raw).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')
  const v = JSON.parse(t)
  if (!Array.isArray(v) || !v.length || v.length > 100 || v.some(x => !x || typeof x !== 'object' || Array.isArray(x))) throw new Error('模型应返回 1～100 个 JSON 对象')
  return v
}
export async function writeScript(p) {
  if (!str(p.script)) throw new Error('请先输入故事梗概')
  const result = str(await ask(p, '你是影视编剧。把用户故事改写为可拍摄剧本，包含场景、人物动作、对白；仅输出剧本正文。', p.script))
  if (!result) throw new Error('模型返回空剧本')
  p.script = result
}
export async function extractAssets(p) {
  if (!str(p.script)) throw new Error('请先编写剧本')
  const rows = arrayResult(await ask(p, '提取影视剧本中需要保持一致的角色、场景、道具。仅返回 JSON 数组，每项包含 kind（character、scene 或 prop）、name、description（具体视觉外观）。', p.script))
  const next = rows.map(x => {
    if (!['character','scene','prop'].includes(x.kind) || !str(x.name)) throw new Error('资产 JSON 格式错误')
    return { ...newAsset(x.kind), name: str(x.name), description: str(x.description) }
  })
  for (const a of next) if (!p.assets.some(x => x.kind === a.kind && x.name === a.name)) p.assets.push(a)
}
export async function splitShots(p) {
  if (!str(p.script)) throw new Error('请先编写剧本')
  const context = JSON.stringify(p.assets.map(({ id, kind, name, description }) => ({ id, kind, name, description })))
  const rows = arrayResult(await ask(p, '你是影视分镜导演。按叙事顺序拆分为独立可生成的短镜头。仅返回 JSON 数组，每项包含 title, scene, action, camera, dialogue, seconds（整数1至15）, imagePrompt, videoPrompt, assetIds（只能引用给定资产ID）, continuity（仅连续同机位动作才为true）。不得编造资产ID。', '视觉风格：'+p.style+'\n画幅：'+p.aspect+'\n资产：'+context+'\n剧本：'+p.script))
  const next = rows.map(x => {
    if (!str(x.videoPrompt) || !str(x.imagePrompt)) throw new Error('分镜缺少生成提示词')
    const s = newShot()
    for (const k of ['title','scene','action','camera','dialogue','imagePrompt','videoPrompt']) s[k] = str(x[k])
    s.seconds = Math.max(1, Math.min(15, Math.round(Number(x.seconds) || 5)))
    s.assetIds = Array.isArray(x.assetIds) ? [...new Set(x.assetIds.filter(id => p.assets.some(a => a.id === id)))] : []
    s.continuity = x.continuity === true
    return s
  })
  p.shots = next; p.output = ''
}
const imageRef = item => item && (item.assetId || item.src) ? { assetId: item.assetId || '', src: item.src || '', name: 'reference.png' } : null
function bound(p,s) { return p.assets.filter(a => s.assetIds.includes(a.id)) }
function prompt(p,s,base) {
  return [base, '视觉风格：'+p.style, ...bound(p,s).map(a => a.name+'：'+a.description)].filter(Boolean).join('\n')
}
function imageResult(items) {
  const item = items?.[0]
  if (!imageRef(item)) throw new Error('未获得有效图片')
  return imageRef(item)
}
export async function generateAsset(p,a) {
  const c = choice(p.imageChoice)
  if (!str(a.name) || !str(a.description)) throw new Error('请填写资产名称和描述')
  a.image = imageResult(await runImageGeneration({ ...c, prompt: [a.name,a.description,p.style].join('\n'), ratio: p.aspect, source: 'film', gallery: true }))
}
export async function generateShotImage(p,s) {
  const c = choice(p.imageChoice)
  const refs = bound(p,s).map(a => imageRef(a.image)).filter(Boolean)
  if (!str(s.imagePrompt)) throw new Error('请填写生图提示词')
  s.image = imageResult(await runImageGeneration({ ...c, prompt: prompt(p,s,s.imagePrompt), ratio: p.aspect, refs, mode: refs.length ? 'edit' : 'text', source: 'film', gallery: true }))
}
async function lastFrame(video) {
  const url = srcOf(video)
  if (!url?.startsWith('/storage/')) throw new Error('自动接戏需要已保存到本地服务的视频')
  const r = await fetch('/api/film/last-frame', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({url}) })
  const j = await r.json()
  if (!r.ok || !j.url) throw new Error(j.error || '尾帧提取失败')
  return {src:j.url,name:'last-frame.jpg'}
}
export async function generateShotVideo(p,s) {
  const c = choice(p.videoChoice)
  if (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15) throw new Error('镜头时长必须为 1～15 秒的整数')
  if (!str(s.videoPrompt)) throw new Error('请填写视频提示词')
  s.status = 'running'; s.error = ''
  try {
    const previous = p.shots[p.shots.indexOf(s)-1]
    let firstFrame = imageRef(s.image)
    if (s.continuity && previous) {
      if (!previous.video) throw new Error('请先生成上一镜头')
      firstFrame = await lastFrame(previous.video)
    }
    const references = bound(p,s).map(a => imageRef(a.image)).filter(Boolean)
    const v = await runVideoGeneration({ ...c, prompt: prompt(p,s,[s.videoPrompt,s.camera,s.action,s.dialogue && '对白：'+s.dialogue].filter(Boolean).join('\n')), mode: firstFrame ? 'image' : references.length ? 'reference' : 'text', seconds:s.seconds, aspect:p.aspect, firstFrame, references, source:'film', gallery:true, onProgress:t=>film.progress=t })
    if (!v?.src) throw new Error('未获得视频')
    s.video = {src:v.src,duration:v.duration}; s.status = 'done'; p.output = ''
  } catch(e) { s.status = 'failed'; s.error = String(e.message || e); throw e }
}
export async function compose(p) {
  if (p.shots.length > 30) throw new Error('当前拼接接口最多支持 30 个镜头')
  if (!p.shots.length || p.shots.some(s => !s.video?.src)) throw new Error('请先生成全部镜头')
  const r = await fetch('/api/compose', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({clips:p.shots.map(s=>s.video.src),aspect:p.aspect}) })
  const j = await r.json()
  if (!r.ok || !j.url) throw new Error(j.error || '拼接失败')
  p.output = j.url
}
