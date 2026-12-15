import { reactive, watch } from 'vue'
import { uid, findChannel, runImageGeneration, runVideoGeneration, srcOf } from '../store.js'
import { executeSkill } from './skillRunner.js'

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
  const p = { id: uid('film'), title: '未命名影视项目', originalScript: '', videoSkill: 'auto', style: '电影写实', aspect: '16:9', script: '', assets: [], shots: [], output: '', textChoice: '', imageChoice: '', videoChoice: '' }
  film.projects.push(p); film.activeId = p.id
}
export function newAsset(kind = 'character') {
  return { id: uid('fa'), kind, name: '', description: '', time: '', finalPrompt: '', image: null }
}
export function newShot() {
  return { id: uid('shot'), title: '', scene: '', action: '', camera: '', dialogue: '', seconds: 5, imagePrompt: '', videoPrompt: '', assetIds: [], sceneId: '', blockingStart: '', blockingEnd: '', atmosphere: '', sound: '', subshots: [], image: null, video: null, continuity: false, status: '', error: '' }
}
const str = v => typeof v === 'string' ? v.trim() : ''
export function choice(value) {
  let c
  try { c = JSON.parse(value) } catch { throw new Error('请先选择对应模型') }
  if (!c.channelId || !c.model || !findChannel(c.channelId)) throw new Error('请选择有效模型')
  return c
}
async function ask(p, id, input) {
  return executeSkill(id, choice(p.textChoice), input)
}
function arrayResult(raw) {
  const t = str(raw).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')
  const v = JSON.parse(t)
  if (!Array.isArray(v) || v.length > 100 || v.some(x => !x || typeof x !== 'object' || Array.isArray(x))) throw new Error('模型应返回 1～100 个 JSON 对象')
  return v
}
export async function writeScript(p) {
  if (!str(p.script)) throw new Error('请先输入故事梗概')
  const result = str(await ask(p, 'script-rewriter', { script:p.script, style:p.style }))
  if (!result) throw new Error('模型返回空剧本')
  p.originalScript = p.script
  p.script = result
}
const normalizeName = name => str(name).replace(/[（(].*?[）)]/g,'').replace(/\s+/g,'').toLowerCase()
export async function extractAssets(p, target = null) {
  if (!str(p.script)) throw new Error('请先编写剧本')
  const pending=[]
  for (const kind of target ? [target] : ['character','scene','prop']) {
    const rows = arrayResult(await ask(p,'extractor',{target:kind,script:p.script,existing:p.assets.filter(a=>a.kind===kind).map(({id,name,description,time})=>({id,name,description,time}))}))
    for (const x of rows) {
      if (x.kind!==kind || !str(x.name) || !str(x.description)) throw new Error('资产 JSON 格式错误：'+kind)
      if (kind==='prop' && pending.filter(a=>a.kind==='prop').length>=3) break
      pending.push({...newAsset(kind),name:str(x.name),description:str(x.description),time:str(x.time)})
    }
  }
  for (const a of pending) if (!p.assets.some(x=>x.kind===a.kind && normalizeName(x.name)===normalizeName(a.name) && (a.kind!=='scene'||str(x.time)===a.time))) p.assets.push(a)
}
export async function splitShots(p) {
  if (!str(p.script)) throw new Error('请先编写剧本')
  const rows = arrayResult(await ask(p,'storyboard-breaker',{script:p.script,style:p.style,aspect:p.aspect,maxSeconds:15,assets:p.assets.map(({id,kind,name,description,time})=>({id,kind,name,description,time}))}))
  if (!rows.length) throw new Error('分镜不能为空')
  const next = rows.map((x,i)=>{
    const s=newShot()
    for(const k of ['title','scene','action','camera','dialogue','blockingStart','blockingEnd','atmosphere','sound']) s[k]=str(x[k])
    s.seconds=Number(x.seconds)
    if(!Number.isInteger(s.seconds)||s.seconds<4||s.seconds>15) throw new Error('分镜 '+(i+1)+' 时长不合法')
    if(!Array.isArray(x.assetIds)||x.assetIds.some(id=>!p.assets.some(a=>a.id===id))) throw new Error('分镜 '+(i+1)+' 引用了未知资产')
    s.assetIds=[...new Set(x.assetIds)]
    s.sceneId=str(x.sceneId)
    if(s.sceneId && !p.assets.some(a=>a.id===s.sceneId&&a.kind==='scene')) throw new Error('场景 ID 不合法')
    if(s.sceneId&&!s.assetIds.includes(s.sceneId)) s.assetIds.push(s.sceneId)
    if(!Array.isArray(x.subshots)||x.subshots.length<1||x.subshots.length>4) throw new Error('分镜 '+(i+1)+' 缺少合法子镜头')
    let t=0
    s.subshots=x.subshots.map(sub=>{
      if(!sub||Number(sub.start)!==t||!Number.isFinite(Number(sub.end))||Number(sub.end)<=t||!str(sub.action)) throw new Error('子镜头时间轴或动作不合法')
      const row={start:t,end:Number(sub.end),framing:str(sub.framing),camera:str(sub.camera),action:str(sub.action),dialogue:str(sub.dialogue)}
      t=row.end;return row
    })
    if(t!==s.seconds) throw new Error('子镜头总时长不匹配')
    const dialogue=s.subshots.map(sub=>sub.dialogue).filter(Boolean)
    const han=dialogue.join('').match(/\p{Script=Han}/gu)?.length||0
    if(han/4.5+Math.max(0,dialogue.length-1)*0.8+1.5>s.seconds+0.5) throw new Error('分镜 '+(i+1)+' 台词过长，请重新拆分')
    s.continuity=i>0&&x.continuity===true&&!!s.sceneId&&rows[i-1].sceneId===s.sceneId
    return s
  })
  p.shots=next;p.output=''
}
export async function generateAssetPrompt(p,a) {
  a.finalPrompt=await ask(p,a.kind+'-prompt',{name:a.name,description:a.description,time:a.time,style:p.style,aspect:a.kind==='character'?'16:9':p.aspect})
}
function shotContext(p,s) {
  const {title,scene,action,camera,dialogue,seconds,blockingStart,blockingEnd,atmosphere,sound,subshots}=s
  return {title,scene,action,camera,dialogue,seconds,blockingStart,blockingEnd,atmosphere,sound,subshots,style:p.style,aspect:p.aspect,assets:bound(p,s).map(({name,kind,description,time})=>({name,kind,description,time}))}
}
export async function generateImagePrompt(p,s) {
  s.imagePrompt=await ask(p,'shot-image-prompt',shotContext(p,s))
}
export async function generateVideoPrompt(p,s) {
  const model=choice(p.videoChoice)
  const id=p.videoSkill&&p.videoSkill!=='auto'?p.videoSkill:/minimax.*h3|h3.*minimax/i.test(model.model)?'video-prompt-minimax-h3':'video-prompt'
  s.videoPrompt=await ask(p,id,{...shotContext(p,s),model:model.model,referenceMapping:[],hasFirstFrame:!!s.image||!!s.continuity})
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
  if (!str(a.finalPrompt)) await generateAssetPrompt(p,a)
  a.image = imageResult(await runImageGeneration({ ...c, prompt: a.finalPrompt, ratio: a.kind==='character'?'16:9':p.aspect, source: 'film', gallery: true }))
}
export async function generateShotImage(p,s) {
  const c = choice(p.imageChoice)
  const refs = bound(p,s).map(a => imageRef(a.image)).filter(Boolean)
  if (!str(s.imagePrompt)) await generateImagePrompt(p,s)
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
  if (!str(s.videoPrompt)) await generateVideoPrompt(p,s)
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
