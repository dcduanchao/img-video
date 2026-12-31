<script setup>
import { computed, ref, watch, nextTick } from 'vue'
import { resolveReferenceSlots, bindShotReferences, setReferenceSlot } from '../../server/referenceBindings.mjs'
import { needsSequentialVideo, executeVideoQueue } from '../lib/dramaVideoQueue.js'
import { textTaskState, finishTextTask, updateTextTaskProgress } from '../lib/dramaTextTasks.js'
import { projectAssetScripts, mergeExtractedAssets, replaceExtractedAssets } from '../../server/assetExtraction.mjs'
import {
  ArrowLeft, Plus, Trash2, Sparkles, Wand2, FileText, Users, Video, Download, Check,
  Loader2, Play, Square, Image as ImageIcon, RefreshCw, Upload, Copy, Edit3, Film,
  ChevronUp, ChevronDown, Scissors, FolderOpen, Layers, AlertCircle, Link2, Shirt,
} from 'lucide-vue-next'
import { isComfyChannelId, runBounded } from '../lib/concurrency.js'
import { useDramaProduction } from '../lib/useDramaProduction.js'
import { scriptScenes, replaceScene, scriptRevision } from '../../server/productionScenes.mjs'
import DramaTextProgress from './DramaTextProgress.vue'
import DramaControls from './DramaControls.vue'
import DramaBatchPanel from './DramaBatchPanel.vue'
import { activeLook, currentLook, makeLook, BASE_LOOK, hasImage, buildRedrawSpec, resolveShotLook, applyLookRange, wardrobePromptLocks } from '../lib/wardrobe.js'
import { getBatch, beginBatch, forgetBatch, batchRecord, taskActive, updateBatchTask, endBatch, phaseLabels } from '../lib/dramaBatch.js'
import ModelPicker from './ModelPicker.vue'
import {
  state, uid, nowIso, toast, srcOf, openLightbox, openOutfitPicker, downloadCurrent,
  textGroups, imageGroups, videoGroups, resolveChoice, findChannel,
  runImageGeneration, runVideoGeneration, generationConcurrency, registerAsset, pushGalleryItem,
  addAssetObjectToCanvas, createDramaProject, createDramaEpisode, deleteDramaProject,
  persistDramas, acceptExtractedAssets, clearProjectAssets, clearProjectEpisodeShots, openSkillInWorkshop, formatElapsed, syncCollectionsFromServer,
} from '../store.js'
import {
  runTaskWithProgress, waitForTask, listBackgroundTasks, retryBackgroundTask, cancelBackgroundTask,
} from '../lib/taskClient.js'
import { findSkill } from '../lib/dramaSkills.js'
import {
  DRAMA_STYLE_PRESETS, MAX_ENDFRAME_CHAIN_DEPTH, countScriptParagraphs, parseMultimodalShots,
  runDramaRewrite, runDramaExtractAssets, runDramaBreakStoryboards, runDramaOptimizeVideoPrompt,
  sameSceneContinuation, checkShotReferences, requireDriveFrame,
  prepareShotVideoPayload, extractVideoFrame, composeEpisodeVideos,
} from '../lib/dramaRunner.js'

/* ------------------------------ 项目与分集状态 ------------------------------ */

const showNewProject = ref(false)
const newForm = ref({ title: '', styleId: 'cinematic', aspect: '9:16', maxShotSeconds: 10 })

// 长篇整本小说导入（走后端 novel.analyze 后台任务）
const showNovelImport = ref(false)
const novelFileInput = ref(null)
const novelForm = ref({ title: '', styleId: 'cinematic', aspect: '9:16', maxShotSeconds: 10, targetEpisodes: 0, rawText: '' })
const novelAnalyzing = ref(false)
const novelProgress = ref('')
const novelTaskId = ref('')
const novelModelChoice = ref({ channelId: '', model: '' })
const resolvedNovelText = computed(() => resolveChoice(textGroups.value, novelModelChoice.value, state.settings.promptEnhance))

async function onNovelFile(e) {
  const file = e.target.files?.[0]; e.target.value = ''
  if (!file) return
  if (file.size > 12 * 1024 * 1024) { toast('小说文件不能超过 12MB', 'error'); return }
  const text = await file.text()
  novelForm.value.rawText = text.trim()
  if (!novelForm.value.title.trim()) {
    novelForm.value.title = file.name.replace(/\.(txt|md|text)$/i, '').trim()
  }
  toast(`已载入《${novelForm.value.title || file.name}》（${novelForm.value.rawText.length} 字）`, 'success', 1800)
}

async function submitNovelAnalyze() {
  if (novelAnalyzing.value) return
  if (!state.server.ok || !state.server.db) { toast('长篇小说分析需要服务端 SQLite 在线', 'error'); return }
  const choice = resolvedNovelText.value
  if (!choice?.channelId || !choice?.model) { toast('请先选择文本模型', 'error'); return }
  if (!novelForm.value.rawText.trim()) { toast('请先上传或粘贴小说原文', 'info'); return }
  const preset = DRAMA_STYLE_PRESETS.find((p) => p.id === novelForm.value.styleId) || DRAMA_STYLE_PRESETS[0]
  novelAnalyzing.value = true
  novelProgress.value = '正在提交后台分析任务…'
  try {
    const done = await runTaskWithProgress({
      projectId: 'novel_import',
      kind: 'novel.analyze',
      payload: {
        title: novelForm.value.title.trim() || `长篇短剧 ${state.dramas.length + 1}`,
        rawText: novelForm.value.rawText,
        channelId: choice.channelId,
        model: choice.model,
        styleId: preset.id,
        stylePrompt: preset.prompt,
        aspect: novelForm.value.aspect,
        maxShotSeconds: novelForm.value.maxShotSeconds,
        targetEpisodes: Number(novelForm.value.targetEpisodes) || 0,
        createDrama: true,
      },
      onTaskCreated: (t) => { novelTaskId.value = t.id },
      onProgress: (t) => { novelProgress.value = t.progressMsg || `分析中 (${t.progressCurrent}/${t.progressTotal})…` },
    })
    await syncCollectionsFromServer(true)
    showNovelImport.value = false
    novelForm.value.rawText = ''
    toast(`全书分析完成：${done.result?.chapterCount || 0} 章 → 生成 ${done.result?.episodeCount || 0} 集短剧项目`, 'success', 3600)
  } catch (err) {
    if (!err?.cancelled) toast('小说分析失败：' + (err.message || err), 'error', 4500)
  } finally {
    novelAnalyzing.value = false
    novelProgress.value = ''
    novelTaskId.value = ''
  }
}

function episodeOrderNum(ep, fallbackIdx = 0) {
  const t = String(ep?.title || '')
  const m = t.match(/第\s*(\d+)\s*集/) || t.match(/(?:ep|e)\s*0*(\d+)/i) || t.match(/(\d+)/)
  return m ? Number(m[1]) : 100000 + fallbackIdx
}

function sortedEpisodes(drama) {
  const list = Array.isArray(drama?.episodes) ? drama.episodes : []
  return list
    .map((ep, idx) => ({ ep, idx, num: episodeOrderNum(ep, idx) }))
    .sort((a, b) => (a.num !== b.num ? a.num - b.num : a.idx - b.idx))
    .map((x) => x.ep)
}

function exportedCountOf(drama) {
  return (drama?.episodes || []).filter((e) => Boolean(e?.exportedUrl)).length
}

// 项目全集中心 & FFmpeg 选集合并
const projectHubDramaId = ref('')
const projectHubDrama = computed(() => state.dramas.find((d) => d.id === projectHubDramaId.value) || null)
const hubSelectedIds = ref([])
const mergingEpisodes = ref(false)

const hubSortedEpisodes = computed(() => sortedEpisodes(projectHubDrama.value))
const hubExportedEpisodes = computed(() => hubSortedEpisodes.value.filter((e) => Boolean(e.exportedUrl)))
const hubSelectedEpisodes = computed(() => {
  const set = new Set(hubSelectedIds.value)
  return hubExportedEpisodes.value.filter((e) => set.has(e.id))
})

function openProjectHub(drama) {
  if (!drama) return
  state.activeDramaId = drama.id
  state.activeEpisodeId = ''
  projectHubDramaId.value = drama.id
  hubSelectedIds.value = sortedEpisodes(drama).filter((e) => Boolean(e.exportedUrl)).map((e) => e.id)
}

function closeProjectHub() {
  projectHubDramaId.value = ''
  hubSelectedIds.value = []
}

function toggleHubEpisode(ep) {
  if (!ep?.exportedUrl) return
  const idx = hubSelectedIds.value.indexOf(ep.id)
  if (idx >= 0) hubSelectedIds.value.splice(idx, 1)
  else hubSelectedIds.value.push(ep.id)
}

function selectAllHubExported() {
  hubSelectedIds.value = hubExportedEpisodes.value.map((e) => e.id)
}

function clearHubSelection() {
  hubSelectedIds.value = []
}

function previewEpisodeVideo(drama, ep) {
  if (!ep?.exportedUrl) return
  const list = sortedEpisodes(drama)
    .filter((e) => Boolean(e.exportedUrl))
    .map((e) => ({
      id: `ep_${e.id}`,
      kind: 'video',
      src: e.exportedUrl,
      prompt: `${drama.title} · ${e.title}`,
      model: 'ffmpeg-compose',
      channelName: drama.title,
      ratio: drama.aspect || '9:16',
      duration: Math.round(e.exportedDuration || 0),
    }))
  const cur = list.find((x) => x.id === `ep_${ep.id}`) || list[0]
  if (cur) openLightbox(cur, list)
}

function previewMergedVideo(drama, mv) {
  if (!mv?.url) return
  openLightbox({
    id: mv.id,
    kind: 'video',
    src: mv.url,
    prompt: `${drama.title} · ${mv.title}`,
    model: 'ffmpeg-merge',
    channelName: drama.title,
    ratio: drama.aspect || '9:16',
    duration: Math.round(mv.duration || 0),
    elapsedMs: mv.elapsedMs || 0,
    createdAt: mv.createdAt,
  })
}

async function doMergeSelectedEpisodes() {
  const drama = projectHubDrama.value
  if (!drama || mergingEpisodes.value) return
  const picked = hubSelectedEpisodes.value
  if (picked.length < 2) {
    toast('请至少勾选 2 集已导出的剧集进行合并', 'info')
    return
  }
  const clips = picked.map((e) => e.exportedUrl).filter(Boolean)
  mergingEpisodes.value = true
  const t0 = Date.now()
  try {
    const res = await composeEpisodeVideos(clips, drama.aspect || '9:16')
    const elapsedMs = Math.max(1, Date.now() - t0)
    if (!Array.isArray(drama.mergedVideos)) drama.mergedVideos = []
    const firstTitle = picked[0].title
    const lastTitle = picked[picked.length - 1].title
    const title = picked.length === 2 ? `${firstTitle} + ${lastTitle}` : `${firstTitle} ～ ${lastTitle}（共 ${picked.length} 集）`
    drama.mergedVideos.unshift({
      id: uid('merge'),
      title,
      episodeTitles: picked.map((e) => e.title),
      url: res.url,
      duration: res.duration || 0,
      elapsedMs,
      createdAt: nowIso(),
    })
    persistDramas()
    toast(`FFmpeg 选集合并完成（${picked.length} 集 · 耗时 ${formatElapsed(elapsedMs)}）`, 'success', 3200)
  } catch (err) {
    toast('FFmpeg 合并失败：' + (err.message || err), 'error', 4800)
  } finally {
    mergingEpisodes.value = false
  }
}

function deleteMergedVideo(drama, mv) {
  if (!drama?.mergedVideos) return
  drama.mergedVideos = drama.mergedVideos.filter((x) => x.id !== mv.id)
  persistDramas()
  toast('已移除合并记录', 'info', 1400)
}

function sendMergedToGallery(drama, mv) {
  if (!mv?.url) return
  pushGalleryItem({
    kind: 'video',
    src: mv.url,
    prompt: `${drama?.title || '短剧'} · ${mv.title}`,
    ratio: drama?.aspect || '9:16',
    duration: mv.duration || 0,
    elapsedMs: mv.elapsedMs || 0,
    channelName: '短剧多集合并',
    model: 'ffmpeg-merge',
  })
  toast('已加入素材库', 'success')
}

const activeDrama = computed(() => state.dramas.find((d) => d.id === state.activeDramaId) || null)
const activeEpisode = computed(() => {
  if (!activeDrama.value || !state.activeEpisodeId) return null
  return activeDrama.value.episodes.find((e) => e.id === state.activeEpisodeId) || null
})

// 旧项目可能从服务端直接恢复到剧集页面，不一定触发 openEpisode。
watch(activeEpisode, ep => {
  if (ep?.rewriteSkillId === 'drama-minimax-h3') ep.rewriteSkillId = 'drama-script-rewriter'
}, { immediate: true })

function openEpisode(drama, ep) {
  projectHubDramaId.value = ''
  state.activeDramaId = drama.id
  state.activeEpisodeId = ep.id
  if (!ep.step) ep.step = 'source'
}
function backToProjects() {
  state.activeEpisodeId = ''
}
function submitNewProject() {
  const drama = createDramaProject({
    title: newForm.value.title || `短剧项目 ${state.dramas.length + 1}`,
    styleId: newForm.value.styleId,
    aspect: newForm.value.aspect,
    maxShotSeconds: newForm.value.maxShotSeconds,
  })
  newForm.value.title = ''
  showNewProject.value = false
  openEpisode(drama, drama.episodes[0])
  toast(`已创建项目「${drama.title}」`, 'success')
}
function addEpisode(drama) {
  const ep = createDramaEpisode(drama)
  openEpisode(drama, ep)
  toast(`已新建 ${ep.title}`, 'info', 1400)
}
function removeDrama(drama) {
  if (!confirm(`确定删除项目「${drama.title}」及其全部分集？`)) return
  deleteDramaProject(drama.id)
  toast('已删除项目', 'info', 1400)
}

/* ------------------------------ 技能与模型解析 ------------------------------ */

const rewriteSkills = computed(() => state.localSkills.filter((s) => s.stage === 'rewrite'))
const extractSkills = computed(() => state.localSkills.filter((s) => s.stage === 'extract'))
const storyboardSkills = computed(() => state.localSkills.filter((s) => s.stage === 'storyboard'))
const videoPromptSkills = computed(() => state.localSkills.filter((s) => s.stage === 'video_prompt'))

const resolvedText = computed(() => resolveChoice(textGroups.value, activeEpisode.value?.textModel, state.settings.promptEnhance))
const poolChoice = c => isComfyChannelId(c?.channelId) ? {...c,channelId:'__comfyui__'} : c
const dramaImageGroups = computed(()=>imageGroups.value.filter(g=>g.id==='__comfyui__'||!isComfyChannelId(g.id)))
const dramaVideoGroups = computed(()=>videoGroups.value.filter(g=>g.id==='__comfyui__'||!isComfyChannelId(g.id)))
const resolvedImage = computed(() => resolveChoice(dramaImageGroups.value, poolChoice(activeEpisode.value?.imageModel), poolChoice(state.settings.defaultImage)))
const resolvedVideo = computed(() => resolveChoice(dramaVideoGroups.value, poolChoice(activeEpisode.value?.videoModel), poolChoice(state.settings.defaultVideo)))

const prod = useDramaProduction(activeDrama, activeEpisode, resolvedText, resolvedImage)
const { hosts } = prod
const assetBatch = computed(()=>getBatch(activeDrama.value?.id,'','asset'))
const keyframeBatch = computed(()=>getBatch(activeDrama.value?.id,activeEpisode.value?.id,'keyframe'))
const videoBatch = computed(()=>getBatch(activeDrama.value?.id,activeEpisode.value?.id,'video'))
const assetRecord = id=>batchRecord(assetBatch.value,id)
function ensureLookId(look){if(look&&!look.id)look.id=uid('look');return look}
const targetFor=a=>ensureLookId(currentLook(a))
const cardAssetRecord=a=>assetRecord(targetFor(a).id)
const assetGroupBusy=a=>assetInBatch(a.id)||a.looks?.some(l=>assetInBatch(l.id)||working(l))||working(a)
function addWardrobe(a){
  const name=prompt('新服装造型名称，例如「红色礼服」')
  if(!name)return
  const outfit=prompt('服装款式、颜色及配饰（也可之后上传服装参考图）','')
  if(outfit==null)return
  try{const v=makeLook(a,name,uid('look'),outfit);a.looks||=[];a.looks.push(v);a.activeLookName=v.name;persistDramas(true)}
  catch(err){toast(err.message,'error')}
}
function setShotWardrobe(shot,asset,value,idx){
  const ep=activeEpisode.value
  if(!ep||working(shot)||shotInBatch(shot.id)||shot.pendingJob)return
  if(value){applyLookRange(ep,asset,value,idx+1,idx+1,x=>working(x)||shotInBatch(x.id))}
  else {
    const before=resolveShotLook(asset,shot).look
    shot.looks={...shot.looks};delete shot.looks[asset.id]
    if(before!==resolveShotLook(asset,shot).look){
      shot.wardrobeFrameStale=!!(shot.keyframeAssetId||shot.keyframeSrc)
      shot.wardrobeVideoStale=!!shot.videoUrl
      if(shot.driveMode==='prev_frame')shot.driveMode='reference'
    }
  }
  persistDramas(true)
}
function applyCurrentWardrobe(a){
  const ep=activeEpisode.value
  if(!ep?.shots?.length)return toast('请先拆解本集镜头','info')
  const range=prompt(`将「${activeLook(a)?.name||'基础造型'}」应用到本集哪些镜头？输入起止镜号（例：12-28）`,`1-${ep.shots.length}`)
  if(!range)return
  const m=range.match(/^\s*(\d+)\s*(?:[-–~至]\s*(\d+)\s*)?$/)
  if(!m)return toast('请输入有效镜号范围','error')
  const start=Number(m[1]),end=Number(m[2]||m[1])
  if(start<1||end<start||end>ep.shots.length)return toast('镜号范围无效','error')
  const result=applyLookRange(ep,a,activeLook(a)?.name||BASE_LOOK,start,end,x=>working(x)||shotInBatch(x.id))
  persistDramas(true)
  toast(`已绑定 ${result.changed} 镜，跳过 ${result.skipped} 镜${result.existingMedia?'，'+result.existingMedia+' 镜已有素材需重新生成':''}`,'success',3500)
}
const keyframeRecord = id=>batchRecord(keyframeBatch.value,id)
const videoRecord = id=>batchRecord(videoBatch.value,id)
const assetInBatch = id=>taskActive(assetRecord(id))
const shotInBatch = id=>taskActive(keyframeRecord(id))||taskActive(videoRecord(id))
const reportBatch = (batch,id,msg,meta={})=>updateBatchTask(batch,id,meta.phase||'preparing',msg,meta)
async function locateBatchItem(id) {
  if(activeEpisode.value?.step==='assets')assetFilter.value='all'
  await nextTick()
  const selector=Array.from(document.querySelectorAll('[data-batch-owner]')).find(el=>el.dataset.batchOwner===String(id))
  selector?.scrollIntoView({behavior:'smooth',block:'center'})
}
const characters = computed(() => (activeDrama.value?.assets || []).filter(a => a.type === 'character' && a.looks?.length))
function working(owner) {
  return prod.busy.has(owner.id) || !!assetBusyMap.value[owner.id] ||
    ['vid_', 'kf_', 'opt_', 'ext_'].some(prefix => shotBusyMap.value[prefix + owner.id])
}
async function inspectAll() {
  const ep = activeEpisode.value
  for (const s of ep.shots) {
    if (ep !== activeEpisode.value) break
    if (s.videoUrl && !s.review && !working(s)) await prod.inspect(s)
  }
}

function setEpTextModel(v) { if (activeEpisode.value) { activeEpisode.value.textModel = v; persistDramas() } }
function setEpImageModel(v) { if (activeEpisode.value) { activeEpisode.value.imageModel = v; persistDramas() } }
function setEpVideoModel(v) { if (activeEpisode.value) { activeEpisode.value.videoModel = v; persistDramas() } }

/* ------------------------------ 顶栏进度与步骤导航 ------------------------------ */

const epStats = computed(() => {
  const drama = activeDrama.value
  const ep = activeEpisode.value
  if (!drama || !ep) return { chars: 0, paras: 0, doneSteps: 0 }
  const chars = (drama.assets || []).filter((a) => a.type === 'character').length
  const paras = scriptScenes(ep.rewrittenScript).length
  const doneSteps = Object.keys(stepMeta).filter(stepDone).length
  return { chars, paras, doneSteps }
})

const stepMeta = {
  source: { num: '01', group: '剧本阶段', label: '原始内容' },
  rewrite: { num: '02', group: '剧本阶段', label: 'AI 改写' },
  assets: { num: '03', group: '制作阶段', label: '资产提取' },
  storyboard: { num: '04', group: '制作阶段', label: '分镜拆解' },
  video: { num: '05', group: '制作阶段', label: '视频制作' },
  export: { num: '06', group: '导出阶段', label: '拼接导出' },
}

const currentStepMeta = computed(() => stepMeta[activeEpisode.value?.step || 'source'] || stepMeta.source)

function stepDone(key) {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama) return false
  if (key === 'source') return Boolean(ep.sourceText?.trim())
  if (key === 'rewrite') return Boolean(ep.rewrittenScript?.trim())
  if (key === 'assets') return (drama.assets?.length || 0) > 0
  if (key === 'storyboard') return Boolean(ep.shots?.length&&!storyboardStale.value)
  if (key === 'video') return Boolean(!storyboardStale.value && ep.shots?.length && ep.shots.every(s=>s.videoUrl&&!s.wardrobeVideoStale))
  if (key === 'export') return Boolean(ep.exportedUrl)
  return false
}

function goStep(key) {
  if (!activeEpisode.value) return
  activeEpisode.value.step = key
  persistDramas()
}

/* ------------------------------ 01 原始内容 ------------------------------ */

const sourceFileInput = ref(null)
async function onSourceFile(e) {
  const file = e.target.files?.[0]; e.target.value = ''
  if (!file || !activeEpisode.value) return
  if (file.size > 2 * 1024 * 1024) { toast('文本文件不能超过 2MB', 'error'); return }
  const text = await file.text()
  activeEpisode.value.sourceText = activeEpisode.value.sourceText
    ? `${activeEpisode.value.sourceText.trim()}\n\n${text.trim()}`
    : text.trim()
  persistDramas()
  toast(`已导入「${file.name}」`, 'success', 1500)
}

function onStylePresetChange(styleId) {
  if (!activeDrama.value) return
  activeDrama.value.styleId = styleId
  const preset = DRAMA_STYLE_PRESETS.find((p) => p.id === styleId)
  if (preset && preset.prompt) activeDrama.value.stylePrompt = preset.prompt
  persistDramas()
}

/* ------------------------------ 02 AI 改写 ------------------------------ */

const rewritingState = computed(()=>textTaskState(activeDrama.value?.id,activeEpisode.value?.id,'scene.expand'))
const rewriting = computed(()=>rewritingState.value.running)
const rewritingProgress = computed(()=>rewritingState.value.progress)
const rewritingTaskId = computed(()=>rewritingState.value.id)
const storyboardStale=computed(()=>{const ep=activeEpisode.value;return Boolean(ep?.shots?.length&&ep.storyboardRevision&&ep.storyboardRevision!==scriptRevision(ep.rewrittenScript||ep.sourceText))})
const rewriteScenes=computed(()=>scriptScenes(activeEpisode.value?.rewrittenScript,activeEpisode.value?.id))
const rawRewrite=ref(false)
const sceneEdit=ref(null)
const sceneDraft=ref('')
const sourceSceneIndex=ref('all')
const filteredStoryboard=computed(()=>{
  const shots=activeEpisode.value?.shots||[]
  return shots.map((shot,index)=>({shot,index})).filter(({shot})=>sourceSceneIndex.value==='all'||String(shot.sceneNum||1)===sourceSceneIndex.value)
})
watch(activeEpisode,()=>{sceneEdit.value=null;rawRewrite.value=false;sourceSceneIndex.value='all'})
function editScene(scene){sceneEdit.value=scene.index;sceneDraft.value=scene.scriptText}
function saveScene(){
  try{
    activeEpisode.value.rewrittenScript=replaceScene(activeEpisode.value.rewrittenScript,sceneEdit.value,sceneDraft.value)
    sceneEdit.value=null;persistDramas()
    toast('已保存场次，原有资产及视频保留，请按需更新分镜','success')
  }catch(err){toast(err.message,'error')}
}
function setProgress(job,t){updateTextTaskProgress(job,t)}
function failedTextTask(job,err){
  if(!err?.cancelled){job.error=err.message;job.resumable=err.task||job.resumable||null}
}
async function retryTextStage(kind){
  const drama=activeDrama.value,ep=activeEpisode.value
  const job=textTaskState(drama.id,ep.id,kind),task=job.resumable
  if(!task||job.running)return
  job.running=true;job.id=task.id;job.error=''
  try{
    await retryBackgroundTask(task.id)
    const done=await waitForTask(task.id,{onProgress:t=>setProgress(job,t)})
    if(kind==='scene.expand'&&done.result?.rewrittenScript)ep.rewrittenScript=done.result.rewrittenScript
    if(kind==='asset.extract'&&Array.isArray(done.result?.assets))await acceptExtractedAssets(drama.id,done.result.assets)
    job.resumable=null;job.error='';toast('失败分块重试完成','success')
  }catch(err){failedTextTask(job,err);toast(err.message,'error')}
  finally{finishTextTask(job)}
}
async function doRewrite(sceneIndex=null) {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama || rewriting.value) return
  const job = rewritingState.value
  const targeted=Number.isInteger(sceneIndex)
  const baseScript=ep.rewrittenScript||''
  const source=targeted?rewriteScenes.value.find(s=>s.index===sceneIndex)?.scriptText:ep.sourceText
  if(!source?.trim())return toast('请先录入原始内容','info')
  const choice = resolvedText.value
  const channel = findChannel(choice.channelId)
  if (!channel || !choice.model) {
    toast('请先在顶栏选择文本模型（或在设置中配置文本渠道）', 'error')
    return
  }
  const skill = findSkill(state.localSkills, ep.rewriteSkillId, 'rewrite')
  job.running = true
  job.error='';job.resumable=null;job.parts={};job.total=0;job.completed=0
  job.progress = '提交后台扩写任务…'
  try {
    if (state.server.ok && state.server.db) {
      if (!await persistDramas(true, drama)) throw new Error('项目尚未成功同步，请刷新后重试')
      const done = await runTaskWithProgress({
        projectId: drama.id,
        kind: 'scene.expand',
        payload: {
          dramaId: drama.id,
          episodeId: ep.id,
          projectId: drama.novelProjectId || drama.id,
          episodeNum: episodeOrderNum(ep, 0),
          episodeTitle: ep.title,
          channelId: choice.channelId,
          model: choice.model,
          sourceText: source,
          targetDuration:ep.targetDuration||0,
          outlineSummary:ep.outlineSummary||'',
          ...(targeted?{targetSceneIndex:sceneIndex,sceneNum:sceneIndex,baseScript}:{}),
          skillId: ep.rewriteSkillId || '',
          skillBody: skill?.body || '',
          stylePrompt: drama.stylePrompt,
          aspect: drama.aspect,
          maxShotSeconds: drama.maxShotSeconds,
        },
        onTaskCreated: (t) => { job.id = t.id },
        onProgress: t => setProgress(job,t),
      })
      if (done.result?.rewrittenScript) {
        ep.rewrittenScript = done.result.rewrittenScript
        ep.updatedAt = nowIso()
      }
      toast(`AI 改写完成（后台已落库 · ${skill?.name || '默认'}）`, 'success')
    } else {
      const out = await runDramaRewrite({
        channel,
        model: choice.model,
        sourceText: source,
        skillBody: skill?.body || '',
        stylePrompt: drama.stylePrompt,
        aspect: drama.aspect,
        maxShotSeconds: drama.maxShotSeconds,
      })
      ep.rewrittenScript = targeted?replaceScene(baseScript,sceneIndex,out):out
      ep.updatedAt = nowIso()
      persistDramas(true,drama)
      toast(`AI 改写完成（使用技能：${skill?.name || '默认'}）`, 'success')
    }
  } catch (err) {
    failedTextTask(job,err)
    if (!err?.cancelled) toast('改写失败：' + (err.message || err), 'error', 4200)
  } finally {
    finishTextTask(job)
  }
}

async function copyText(str, label = '已复制') {
  try { await navigator.clipboard.writeText(String(str || '')); toast(label, 'info', 1300) } catch { toast('复制失败', 'error') }
}

/* ------------------------------ 03 资产制作 ------------------------------ */

const assetFilter = ref('all')
const extractingState = computed(()=>textTaskState(activeDrama.value?.id,activeEpisode.value?.id,'asset.extract'))
const extracting = computed(()=>extractingState.value.running)
const clearingState = computed(()=>textTaskState(activeDrama.value?.id,activeEpisode.value?.id,'asset.clear'))
const clearing = computed(()=>clearingState.value.running)
const assetEditingLocked = computed(()=>extracting.value||clearing.value)
const extractingProgress = computed(()=>extractingState.value.progress)
const extractingTaskId = computed(()=>extractingState.value.id)
const batchAssetRunning = computed(()=>Boolean(assetBatch.value?.running))
const assetBusyMap = ref({})
const assetUploadTarget = ref(null)
const assetFileInput = ref(null)
const galleryPickerFor = ref(null)

const filteredAssets = computed(() => {
  const list = activeDrama.value?.assets || []
  if (assetFilter.value === 'all') return list
  return list.filter((a) => a.type === assetFilter.value)
})

const assetTypeLabel = (t) => ({ character: '角色', scene: '场景', prop: '道具' }[t] || '资产')

async function doClearAssets(){
  const drama=activeDrama.value
  if(!drama?.assets?.length||assetEditingLocked.value)return
  if(batchAssetRunning.value||drama.assets.some(a=>assetGroupBusy(a))||
    drama.episodes.some(ep=>textTaskState(drama.id,ep.id,'scene.expand').running||
      textTaskState(drama.id,ep.id,'storyboard.split').running||
      getBatch(drama.id,ep.id,'keyframe')?.running||getBatch(drama.id,ep.id,'video')?.running||
      ep.shots?.some(s=>working(s))))return toast('请先完成本项目正在进行的任务','info')
  const count=drama.assets.length
  if(!confirm(`清空「${drama.title}」全剧的 ${count} 项资产（包含角色、场景、道具、服装造型及参考图绑定）？清空后可自行重新提取。剧本、分镜、已生成视频和素材库文件不会删除；旧镜头可能需要重新绑定资产；清空不会取消已提交的远程任务。`))return
  const job=clearingState.value
  job.running=true
  try{
    const removed=await clearProjectAssets(drama)
    if(activeDrama.value?.id===drama.id)assetFilter.value='all'
    toast(`「${drama.title}」已清空 ${removed} 项资产，请按需重新提取`,'success')
  }catch(err){toast(err.message||'清空资产失败','error')}
  finally{finishTextTask(job)}
}

async function doExtractAssets() {
  const ep=activeEpisode.value,drama=activeDrama.value
  if(!ep||!drama||assetEditingLocked.value)return
  if(batchAssetRunning.value||drama.assets.some(a=>assetGroupBusy(a)||a.pendingJob||a.looks?.some(l=>l.pendingJob)))return toast('请先完成资产生图或解除旧任务关联','info')
  const scripts=projectAssetScripts(drama)
  if(!scripts.length)return toast('请先录入剧本','info')
  const choice=resolvedText.value,channel=findChannel(choice.channelId)
  if(!channel||!choice.model)return toast('请先在顶栏选择文本模型','error')
  const skill=findSkill(state.localSkills,ep.extractSkillId,'extract')
  const job=extractingState.value
  job.running=true;job.error='';job.resumable=null;job.parts={};job.total=0;job.completed=0;job.progress='准备全剧资产重新提取…'
  try{
    if(state.server.ok&&state.server.db){
      if(!await persistDramas(true,drama))throw Error('项目尚未成功同步，请刷新后重试')
      const done=await runTaskWithProgress({
        projectId:drama.id,kind:'asset.extract',
        payload:{dramaId:drama.id,episodeId:ep.id,channelId:choice.channelId,model:choice.model,skillId:ep.extractSkillId||'',skillBody:skill?.body||'',stylePrompt:drama.stylePrompt},
        onTaskCreated:t=>{job.id=t.id},
        onProgress:t=>setProgress(job,t),
      })
      if(!Array.isArray(done.result?.assets))throw Error('后台未返回完整资产列表')
      await acceptExtractedAssets(drama.id,done.result.assets)
      toast(`「${drama.title}」提取完成：共 ${done.result.assets.length} 项资产`,'success')
    }else{
      let extracted=[]
      const chunks=(drama.episodes||[]).flatMap(episode=>scriptScenes(episode.rewrittenScript?.trim()||episode.sourceText,episode.id).flatMap(scene=>Array.from({length:Math.ceil(scene.scriptText.length/2400)},(_,i)=>({text:scene.scriptText.slice(i*2400,(i+1)*2400),source:{episodeId:episode.id,episodeTitle:episode.title,sceneIndex:scene.index,title:scene.title}}))))
      for(let i=0;i<chunks.length;i++){
        job.progress=`重新提取资产 ${i+1}/${chunks.length} 块…`
        const next=await runDramaExtractAssets({channel,model:choice.model,scriptText:chunks[i].text,existingAssets:extracted,skillBody:skill?.body||'',stylePrompt:drama.stylePrompt})
        extracted=mergeExtractedAssets([...extracted,...next.map(a=>({...a,sources:[chunks[i].source]}))])
      }
      if(!extracted.length)throw Error('未提取到有效资产，旧资产未修改')
      const current=state.dramas.find(d=>d.id===drama.id)
      if(!current)return
      if(JSON.stringify(projectAssetScripts(current))!==JSON.stringify(scripts))throw Error('提取期间剧本已修改，请重新提取')
      current.assets=replaceExtractedAssets(extracted,current.assets,uid,nowIso)
      await persistDramas(true,current)
      toast(`「${current.title}」提取完成：共 ${current.assets.length} 项资产`,'success')
    }
  }catch(err){failedTextTask(job,err);if(!err?.cancelled)toast('提取资产失败：'+(err.message||err),'error',4200)}
  finally{finishTextTask(job)}
}

function addManualAsset(type = 'character') {
  if (!activeDrama.value) return
  activeDrama.value.assets.unshift({
    id: uid('dasset'),
    type,
    name: type === 'character' ? '新角色' : type === 'scene' ? '新场景' : '新道具',
    summary: '',
    appearance: '',
    imagePrompt: '',
    assetId: '',
    src: '',
    createdAt: nowIso(),
  })
  persistDramas()
}

function canEditTimeline(ep) {
  if (breaking.value || clearingShots.value || batchVideoRunning.value || batchKeyframeRunning.value || ep.shots.some(s => working(s) || s.pendingJob)) {
    toast('请先完成或恢复任务，再调整分镜', 'info')
    return false
  }
  return true
}

function removeDramaAsset(id) {
  if (!activeDrama.value) return
  const asset = activeDrama.value.assets.find(a => a.id === id)
  if (asset && (assetGroupBusy(asset)||asset.pendingJob||asset.looks?.some(l=>l.pendingJob))) return toast('请先完成任务或解除旧任务关联','info')
  activeDrama.value.assets = activeDrama.value.assets.filter((a) => a.id !== id)
  persistDramas()
}

async function generateAssetImage(asset,batch=null,selectedTarget=undefined) {
  const drama=activeDrama.value
  if(!drama||!asset)return false
  const target=ensureLookId(selectedTarget===undefined?currentLook(asset):selectedTarget||asset)
  const id=target.id
  if(working(target)||target.pendingJob||(!batch&&assetGroupBusy(asset))){
    updateBatchTask(batch,id,'skipped','已有执行中或旧任务关联');toast('该造型已有任务，旧任务可在卡片解除关联','info');return false
  }
  updateBatchTask(batch,id,'preparing','准备身份与服装参考…')
  assetBusyMap.value={...assetBusyMap.value,[id]:true}
  try{
    const spec=buildRedrawSpec(asset,target,drama.stylePrompt)
    const choice=prod.route(asset,resolveAssetImageChoice(asset),{count:spec.refs.length})
    if(!choice?.model)throw Error('请先选择图片模型')
    reportBatch(batch,id,'准备生成参数…',{phase:'preparing',model:choice.model})
    const ratio=asset.type==='scene'?'16:9':asset.type==='prop'?'1:1':'3:4'
    const items=await runImageGeneration({
      onSubmitted:prod.checkpoint(target,'asset',choice),prompt:spec.prompt,ratio,count:1,
      channelId:choice.channelId,comfyHostUrls:choice.comfyHostUrls,model:choice.model,
      refs:spec.refs,mode:spec.mode,source:'drama',label:`短剧资产 · ${asset.name}${target===asset?'':' · '+target.name}`,
      onProgress:(msg,meta)=>reportBatch(batch,id,msg,meta)
    })
    if(!items[0])throw Error('模型未返回图片')
    prod.applyOutput(target,'asset',items[0])
    persistDramas()
    updateBatchTask(batch,id,'done','参考图已保存',{host:items[0].channelName,model:items[0].model})
    toast(`已生成「${asset.name}${target===asset?'':' · '+target.name}」参考图`,'success',1600)
    return true
  }catch(err){updateBatchTask(batch,id,'failed',err.message||String(err));toast(`「${asset.name}」生图失败：${err.message||err}`,'error',4200);return false}
  finally{const next={...assetBusyMap.value};delete next[id];assetBusyMap.value=next}
}
function resolveShotImageChoice(){return resolvedImage.value}
function resolveShotVideoChoice(){return resolvedVideo.value}
function resolveAssetImageChoice(){return resolvedImage.value}

async function batchGenerateAssets(){
  const drama=activeDrama.value
  if(!drama||batchAssetRunning.value)return
  const groups=drama.assets.map(a=>({asset:a,targets:[a,...(a.type==='character'?(a.looks||[]).map(ensureLookId):[])].filter(t=>!hasImage(t)&&!working(t))})).filter(g=>g.targets.length)
  const jobs=groups.flatMap(g=>g.targets.map(t=>({id:t.id,ownerId:g.asset.id,label:g.asset.name+(t===g.asset?' · 基础造型':' · '+t.name),model:resolvedImage.value?.model})))
  if(!jobs.length){toast('没有待生成的资产或服装造型','info');return}
  const batch=beginBatch(drama.id,'','asset',jobs)
  if(!batch)return
  let ok=0,failure
  try{
    await runBounded(groups,await generationConcurrency(resolvedImage.value,drama.imageHosts),async ({asset,targets})=>{
      for(const target of targets){
        if(activeDrama.value!==drama){updateBatchTask(batch,target.id,'skipped','已切换项目');continue}
        if(target.pendingJob){updateBatchTask(batch,target.id,'skipped','旧任务未确认，请在造型卡解除关联');continue}
        if(target!==asset&&!hasImage(asset)&&!hasImage(asset.faceRef)){updateBatchTask(batch,target.id,'skipped','先生成基础定妆或上传人脸');continue}
        if(await generateAssetImage(asset,batch,target))ok++
      }
    })
    toast(`批量生成完成：成功 ${ok}/${jobs.length}`,'success')
  }catch(err){failure=err.message||'批量生成失败';toast(failure,'error')}
  finally{endBatch(batch,failure?{phase:'failed',message:failure}:undefined)}
}

function triggerAssetUpload(asset,kind='anchor'){
  assetUploadTarget.value={asset,target:targetFor(asset),kind}
  assetFileInput.value?.click()
}
async function onAssetFileSelected(e){
  const file=e.target.files?.[0];e.target.value=''
  const selection=assetUploadTarget.value;assetUploadTarget.value=null
  if(!file||!selection)return
  const {asset,target,kind}=selection
  try{
    const assetId=await registerAsset(file,{name:file.name,mime:file.type})
    const ref={assetId,src:'',name:file.name}
    if(kind==='face')asset.faceRef=ref
    else if(kind==='outfit')target.outfitRef=ref
    else Object.assign(target,{assetId,src:'',sheet:null,useSheet:false,expression:null})
    persistDramas(true)
    toast(kind==='face'?'已上传人脸身份参考':kind==='outfit'?'已上传服装参考，点击重绘即可换装':'已绑定整张造型图','success',1500)
  }catch(err){toast('上传参考图失败：'+(err.message||err),'error')}
}

function pickGalleryImage(item) {
  if (!galleryPickerFor.value) return
  galleryPickerFor.value.sheet = null
  galleryPickerFor.value.useSheet = false
  galleryPickerFor.value.expression = null
  galleryPickerFor.value.assetId = item.assetId || ''
  galleryPickerFor.value.src = item.src || ''
  galleryPickerFor.value = null
  persistDramas()
  toast('已从素材库选定参考图', 'success', 1400)
}
function pickOutfitForAsset(asset) {
  const target=targetFor(asset)
  openOutfitPicker({
    max:1,initialTab:'costume',title:`为「${asset.name}」选服装参考`,
    onSelect:picked=>{
      const r=picked?.[0];if(!r)return
      const ref={assetId:'',src:r.imageSrc||r.src,name:r.name||'服装参考'}
      if(asset.type==='character')target.outfitRef=ref
      else Object.assign(target,{assetId:'',src:ref.src,sheet:null,useSheet:false,expression:null})
      persistDramas(true);toast('已设置参考图；可使用当前模型重绘','success',1400)
    }
  })
}

/* ------------------------------ 05 视频制作（分镜 + 首帧图 + 批量生成） ------------------------------ */

const breakingState = computed(()=>textTaskState(activeDrama.value?.id,activeEpisode.value?.id,'storyboard.split'))
const breaking = computed(()=>breakingState.value.running)
const clearingShotsState=computed(()=>textTaskState(activeDrama.value?.id,activeEpisode.value?.id,'storyboard.clear'))
const clearingShots=computed(()=>clearingShotsState.value.running)
const breakingProgress = computed(()=>breakingState.value.progress)
const breakingTaskId = computed(()=>breakingState.value.id)
const resumableBreakTask = computed(()=>breakingState.value.resumable)
const batchVideoRunning = computed(()=>Boolean(videoBatch.value?.running))
const shotBusyMap = ref({})

function normalizeNewShot(raw, idx) {
  return {
    id: uid('shot'),
    clipId: raw.clipId, clipDuration: raw.clipDuration, startAt: raw.startAt,
    referenceImages: raw.referenceImages || [], referenceBindings: raw.referenceBindings || [], transition: raw.transition || '',
    title: raw.title || `镜头 ${idx + 1}`,
    sceneName: raw.sceneName || '',
    characters: Array.isArray(raw.characters) ? raw.characters : [],
    characterLooks:raw.characterLooks||{},characterVariantIds:raw.characterVariantIds||[],
    props: Array.isArray(raw.props) ? raw.props : [],
    duration: Number(raw.duration) || 5,
    shotSize: raw.shotSize || '中景',
    cameraMove: raw.cameraMove || '平稳运镜',
    blocking: raw.blocking || '',
    dialogue: raw.dialogue || '',
    description: raw.description || '',
    keyframePrompt: raw.keyframePrompt || raw.description || '',
    videoPrompt: raw.videoPrompt || raw.description || '',
    driveMode: 'reference', // reference | keyframe | prev_frame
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

function applyAutoChainModes(ep) {
  if (!ep || !Array.isArray(ep.shots)) return
  const enabled = ep.autoChainSameScene !== false
  for (let i = 0; i < ep.shots.length; i++) {
    const s = ep.shots[i]
    if (i === 0) {
      if (s.driveMode === 'prev_frame') s.driveMode = 'reference'
      continue
    }
    if (!enabled) {
      if (s.driveMode === 'prev_frame') s.driveMode = 'reference'
      continue
    }
    if (sameSceneContinuation(ep.shots[i - 1], s)) {
      if (!s.keyframeAssetId && !s.keyframeSrc) s.driveMode = 'prev_frame'
    } else if (s.driveMode === 'prev_frame') {
      s.driveMode = 'reference'
    }
  }
}

function toggleAutoChain(e) {
  const ep = activeEpisode.value
  if (!ep || clearingShots.value || batchVideoRunning.value || batchKeyframeRunning.value || ep.shots.some(working)) return
  ep.autoChainSameScene = !!e.target.checked
  applyAutoChainModes(ep)
  persistDramas()
  toast(ep.autoChainSameScene ? '已开启顺序接戏（整集逐镜生成，切场自动断开）' : '已关闭自动尾帧接戏，可按镜头手动选择', 'info', 2000)
}

async function attachTaskIfActive(drama,ep) {
  if(!state.server.ok||!state.server.db||!drama?.id||!ep?.id)return
  const rewriteJob=textTaskState(drama.id,ep.id,'scene.expand')
  const extractJob=textTaskState(drama.id,ep.id,'asset.extract')
  const breakJob=textTaskState(drama.id,ep.id,'storyboard.split')
  const clearJob=textTaskState(drama.id,ep.id,'storyboard.clear'),clearRevision=clearJob.revision||0
  try{
    const tasks=await listBackgroundTasks({projectId:drama.id,limit:200})
    const active=kind=>tasks.find(t=>t.projectId===drama.id&&t.kind===kind&&(kind==='asset.extract'||t.payload?.episodeId===ep.id)&&['queued','running'].includes(t.status))
    function attach(job,task,onDone,onFailure){
      if(!task||job.running)return
      job.running=true;job.id=task.id;job.progress=task.progressMsg||'后台执行中…'
      waitForTask(task.id,{onProgress:t=>setProgress(job,t)}).then(onDone).catch(err=>{
        failedTextTask(job,err)
        onFailure?.(err)
        if(!err.cancelled)toast(err.message,'error')
      }).finally(()=>finishTextTask(job))
    }
    attach(rewriteJob,active('scene.expand'),done=>{
      if(done.result?.rewrittenScript)ep.rewrittenScript=done.result.rewrittenScript
    })
    attach(extractJob,active('asset.extract'),async done=>{
      if(Array.isArray(done.result?.assets))await acceptExtractedAssets(drama.id,done.result.assets)
    })
    if(clearJob.running||(clearJob.revision||0)!==clearRevision)return
    for(const [kind,job] of [['scene.expand',rewriteJob],['asset.extract',extractJob]]){
      const latest=tasks.find(t=>t.kind===kind&&(kind==='asset.extract'||t.payload?.episodeId===ep.id))
      if(!job.running&&latest?.status==='failed'){job.resumable=latest;setProgress(job,latest);job.error=latest.error||'上次任务失败'}
    }
    const split=active('storyboard.split')
    attach(breakJob,split,done=>{
      if(done.result?.shots?.length){ep.shots=done.result.shots;ep.storyboardRevision=scriptRevision(ep.rewrittenScript||ep.sourceText)}
    },err=>{if(err.task?.checkpoint?.completedChunks&&Object.keys(err.task.checkpoint.completedChunks).length)breakJob.resumable=err.task})
    if(!split&&!breakJob.running){const latest=tasks.find(t=>t.kind==='storyboard.split'&&t.payload?.episodeId===ep.id);breakJob.resumable=latest?.status==='failed'?latest:null;if(breakJob.resumable){setProgress(breakJob,latest);breakJob.error=latest.error||'上次拆镜失败'}}
  }catch{}
}

watch(() => state.server.ok && state.server.db, async ready => {
  if(!ready||novelAnalyzing.value)return
  try {
    const tasks=await listBackgroundTasks({projectId:'novel_import',limit:20})
    const active=tasks.find(t=>t.kind==='novel.analyze'&&['queued','running'].includes(t.status))
    if(!active)return
    novelAnalyzing.value=true;novelTaskId.value=active.id;showNovelImport.value=true
    novelProgress.value=active.progressMsg||'恢复后台小说分析…'
    await waitForTask(active.id,{onProgress:t=>{novelProgress.value=t.progressMsg}})
    await syncCollectionsFromServer(true)
    showNovelImport.value=false;toast('后台小说分析完成','success')
  } catch(err) { if(!err?.cancelled)toast(err.message,'error') }
  finally {novelAnalyzing.value=false;novelTaskId.value='';novelProgress.value=''}
},{immediate:true})

watch(activeEpisode, (ep) => {
  if (ep && activeDrama.value) attachTaskIfActive(activeDrama.value, ep)
}, { immediate: true })

async function resumeFailedStoryboard() {
  const t = resumableBreakTask.value
  const ep = activeEpisode.value
  if (!t || !ep || breaking.value || clearingShots.value) return
  const job = breakingState.value
  job.running = true
  job.id = t.id
  job.progress = '正在重试失败分块…';job.error=''
  try {
    await retryBackgroundTask(t.id)
    const done = await waitForTask(t.id, { onProgress: x=>setProgress(job,x) })
    job.resumable = null;job.error=''
    if (Array.isArray(done.result?.shots) && done.result.shots.length) {
      ep.shots = done.result.shots
      ep.storyboardRevision=scriptRevision(ep.rewrittenScript||ep.sourceText)
      toast(`断点续跑完成：共 ${ep.shots.length} 个分镜`, 'success')
    }
  } catch (err) {
    failedTextTask(job,err)
    if (!err?.cancelled) toast('断点续跑失败：' + (err.message || err), 'error', 4200)
  } finally {
    finishTextTask(job)
  }
}

async function cancelActiveBreakTask() {
  if (!breakingTaskId.value) return
  try {
    await cancelBackgroundTask(breakingTaskId.value)
    toast('已发送取消拆镜请求', 'info', 1600)
  } catch (err) {
    toast('取消失败：' + (err.message || err), 'error')
  }
}

async function doBreakStoryboards() {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama || breaking.value || clearingShots.value) return
  const job = breakingState.value
  const choice = resolvedText.value
  const channel = findChannel(choice.channelId)
  if (!channel || !choice.model) { toast('请先在顶栏选择文本模型', 'error'); return }
  const skill = findSkill(state.localSkills, ep.storyboardSkillId, 'storyboard')
  if (!canEditTimeline(ep)) return
  if(ep.shots.some(s=>s.videoUrl||s.keyframeAssetId||s.keyframeSrc)&&!confirm('重新拆镜会替换本集旧镜头绑定，已有素材文件保留。确认重新拆镜？'))return
  job.error='';job.parts={};job.total=0;job.completed=0
  job.running = true
  job.progress = '提交后台拆镜任务…'
  job.resumable = null
  try {
    if (state.server.ok && state.server.db) {
      if (!await persistDramas(true, drama)) throw new Error('项目尚未成功同步，请刷新后重试')
      const done = await runTaskWithProgress({
        projectId: drama.id,
        kind: 'storyboard.split',
        payload: {
          dramaId: drama.id,
          episodeId: ep.id,
          projectId: drama.novelProjectId || drama.id,
          episodeNum: episodeOrderNum(ep, 0),
          channelId: choice.channelId,
          model: choice.model,
          scriptText: ep.rewrittenScript || ep.sourceText,
          expectedScript:ep.rewrittenScript||ep.sourceText,
          assets: drama.assets || [],
          maxShotSeconds: drama.maxShotSeconds || 10,
          skillId: ep.storyboardSkillId || '',
          skillBody: skill?.body || '',
          stylePrompt: drama.stylePrompt,
          aspect: drama.aspect,
          autoChainSameScene: ep.autoChainSameScene !== false,
        },
        onTaskCreated: (t) => { job.id = t.id },
        onProgress:t=>setProgress(job,t),
      })
      const list = Array.isArray(done.result?.shots) ? done.result.shots : []
      if (!list.length) { toast('未解析到有效分镜，请重试', 'error'); return }
      ep.shots = list
      ep.storyboardRevision=scriptRevision(ep.rewrittenScript||ep.sourceText)
      if (ep.autoChainSameScene === undefined) ep.autoChainSameScene = true
      toast(`后台拆镜完成：共 ${ep.shots.length} 个分镜（已逐块落库 SQLite）`, 'success')
    } else {
      const list = await runDramaBreakStoryboards({
        channel,
        model: choice.model,
        scriptText: ep.rewrittenScript || ep.sourceText,
        assets: drama.assets || [],
        maxShotSeconds: drama.maxShotSeconds || 10,
        skillBody: skill?.body || '',
        stylePrompt: drama.stylePrompt,
        aspect: drama.aspect,
        onProgress: text => { job.progress = text },
      })
      if (!list.length) { toast('未解析到有效分镜，请重试', 'error'); return }
      ep.shots = list.map(normalizeNewShot)
      ep.storyboardRevision=scriptRevision(ep.rewrittenScript||ep.sourceText)
      if (ep.autoChainSameScene === undefined) ep.autoChainSameScene = true
      applyAutoChainModes(ep)
      persistDramas(true, drama)
      toast(`已拆解出 ${ep.shots.length} 个分镜`, 'success')
    }
  } catch (err) {
    failedTextTask(job,err)
    if (err?.task&&!err.cancelled) {
      job.resumable = err.task
    }
    if (!err?.cancelled) toast('拆解分镜失败：' + (err.message || err), 'error', 4200)
  } finally {
    finishTextTask(job)
  }
}

async function doClearShots(){
  const ep=activeEpisode.value,drama=activeDrama.value
  if(!ep||!drama||clearingShots.value)return
  if(breaking.value||batchVideoRunning.value||batchKeyframeRunning.value||exporting.value||ep.shots.some(working)){
    return toast('请先完成本集正在执行的任务','info')
  }
  if(!confirm(`清空「${drama.title} · ${ep.title}」的 ${ep.shots.length} 个旧分镜、首尾帧及视频绑定和拆镜断点？原剧本、AI 改写、角色资产及素材文件不会删除。清空后可手动重新拆镜；不会取消已提交的远程任务。`))return
  const job=clearingShotsState.value,splitJob=breakingState.value
  job.running=true;job.revision=(job.revision||0)+1
  try{
    const removed=await clearProjectEpisodeShots(drama,ep)
    splitJob.resumable=null;splitJob.error='';splitJob.parts={}
    forgetBatch(drama.id,ep.id,'keyframe');forgetBatch(drama.id,ep.id,'video')
    toast(`已清空本集 ${removed} 镜及旧断点，请重新 AI 拆解分镜`,'success')
  }catch(err){toast(err.message||'清空分镜失败','error')}
  finally{finishTextTask(job)}
}

function quickParseShotTags() {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama) return
  if(ep.shots.some(s=>s.videoUrl||s.keyframeSrc||s.keyframeAssetId)&&!confirm('解析会替换现有镜头绑定，已有素材文件保留。继续？'))return
  const parsed = parseMultimodalShots(ep.rewrittenScript || ep.sourceText, drama.maxShotSeconds || 10)
  if (!parsed.length) {
    toast('剧本中未检测到 [Shot N] 标记，请使用「AI 拆解分镜」', 'info', 2600)
    return
  }
  if (!canEditTimeline(ep)) return
  ep.shots = parsed.map(normalizeNewShot)
  ep.storyboardRevision=scriptRevision(ep.rewrittenScript||ep.sourceText)
  if (ep.autoChainSameScene === undefined) ep.autoChainSameScene = true
  applyAutoChainModes(ep)
  persistDramas()
  toast(`已直接解析 ${ep.shots.length} 个 [Shot] 分镜`, 'success')
}

function addManualShot() {
  if (!activeEpisode.value || clearingShots.value || !canEditTimeline(activeEpisode.value)) return
  activeEpisode.value.shots.push(normalizeNewShot({}, activeEpisode.value.shots.length))
  persistDramas()
}
function removeShot(id) {
  if (!activeEpisode.value) return
  if (!canEditTimeline(activeEpisode.value)) return
  activeEpisode.value.shots = activeEpisode.value.shots.filter((s) => s.id !== id)
  persistDramas()
}
function moveShot(idx, delta) {
  const arr = activeEpisode.value?.shots
  if (!arr || !canEditTimeline(activeEpisode.value)) return
  const next = idx + delta
  if (next < 0 || next >= arr.length) return
  const [item] = arr.splice(idx, 1)
  arr.splice(next, 0, item)
  persistDramas()
}

async function optimizeShotPrompt(shot, idx) {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama) return
  const choice = resolvedText.value
  const channel = findChannel(choice.channelId)
  if (!channel || !choice.model) { toast('请先在顶栏选择文本模型', 'error'); return }
  const skill = findSkill(state.localSkills, ep.videoPromptSkillId, 'video_prompt')
  shotBusyMap.value = { ...shotBusyMap.value, [`opt_${shot.id}`]: true }
  try {
    const prev = idx > 0 ? ep.shots[idx - 1] : null
    bindShotReferences(shot,drama.assets||[])
    const pictures = prepareShotVideoPayload({ shot, assets: drama.assets, forVideo: true }).linkedAssets
    const prompt = await runDramaOptimizeVideoPrompt({
      channel,
      model: choice.model,
      shot,
      assets: drama.assets || [],
      skillBody: skill?.body || '',
      stylePrompt: drama.stylePrompt,
      prevShot: prev,
    })
    shot.pictureIds = pictures.map(a => a.id)
    if (!shot.referenceImages?.length && pictures.length && /<Picture\s+\d+>/i.test(prompt)) {
      shot.referenceImages = pictures.map(a => a.name)
      shot.referenceBindings=pictures.map(a=>({label:a.name,dramaAssetId:String(a.id)}))
    }
    shot.videoPrompt = prompt
    persistDramas()
    toast(`镜头 ${idx + 1} 提示词已优化`, 'success', 1500)
  } catch (err) {
    toast('优化失败：' + (err.message || err), 'error', 3600)
  } finally {
    const next = { ...shotBusyMap.value }; delete next[`opt_${shot.id}`]; shotBusyMap.value = next
  }
}

async function generateShotKeyframe(shot, idx, batch=null, parentProgress=null) {
  const drama = activeDrama.value
  if (!drama || !shot) return false
  if (shot.pendingJob||shotBusyMap.value['kf_' + shot.id]||prod.busy.has(shot.id)||(!batch&&!parentProgress&&shotInBatch(shot.id))) {
    updateBatchTask(batch,shot.id,'skipped','已有任务关联或正在执行');return false
  }
  const report=(msg,meta)=>{reportBatch(batch,shot.id,msg,meta);parentProgress?.('首帧：'+msg,meta)}
  report('准备生成首帧…',{phase:'preparing'})

  shotBusyMap.value = { ...shotBusyMap.value, [`kf_${shot.id}`]: true }
  try {
    bindShotReferences(shot,drama.assets||[])
    const payload = prepareShotVideoPayload({ shot, assets: drama.assets || [] })
    const { references } = payload
    if (payload.missing.length) throw new Error(`缺少指定参考图：${payload.missing.join('、')}`)
    const choice = prod.route(shot, resolveShotImageChoice(shot), { count: references.length })
    const base = (shot.keyframePrompt || shot.description || shot.videoPrompt).trim()
    const lock=wardrobePromptLocks(drama.assets,shot)
    const style=drama.stylePrompt&&!base.includes(drama.stylePrompt.slice(0,8))?'，'+drama.stylePrompt:''
    const prompt=(lock?'【本镜服装锁定，以参考图与以下服装为准】\n'+lock+'\n':'')+base+style
    const items = await runImageGeneration({
      onSubmitted: prod.checkpoint(shot, 'keyframe', choice),
      prompt,
      ratio: drama.aspect || '9:16',
      count: 1,
      channelId: choice.channelId,
      comfyHostUrls:choice.comfyHostUrls,
      model: choice.model,
      refs: references,
      mode: references.length ? 'edit' : 'text',
      source: 'drama',
      label: `分镜首帧 #${idx + 1}`,
      onProgress:report,
    })
    if (items[0]) {
      prod.applyOutput(shot, 'keyframe', items[0])
      persistDramas()
      updateBatchTask(batch,shot.id,'done','首帧已保存',{host:items[0].channelName,model:items[0].model})
      toast(`镜头 ${idx + 1} 首帧图已生成`, 'success', 1500)
      return true
    }
    throw new Error('模型未返回首帧')
  } catch (err) {
    updateBatchTask(batch,shot.id,'failed',err.message||String(err))
    toast(`镜头 ${idx + 1} 首帧图失败：${err.message || err}`, 'error', 4200)
    return false
  } finally {
    const next = { ...shotBusyMap.value }; delete next[`kf_${shot.id}`]; shotBusyMap.value = next
  }
}

async function generateShotVideo(shot, idx, batch=null) {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama || !shot || ep.shots[idx] !== shot) return false
  if(!batch&&needsSequentialVideo(ep)&&ep.shots.some(working)){toast('顺序接戏模式，请等待当前镜头完成','info');return false}
  if (working(shot) || shot.pendingJob || (!batch&&(batchVideoRunning.value||shotInBatch(shot.id)))) {
    updateBatchTask(batch,shot.id,'skipped','镜头已有旧任务关联或正在执行')
    toast('该镜头已有任务，旧任务可在卡片解除关联', 'info')
    return false
  }
  shot.status = 'running'
  shot.error = ''
  shot.progressText = '准备素材与参考图…'
  const report=(msg,meta={})=>{shot.progressText=msg;reportBatch(batch,shot.id,msg,meta)}
  report(shot.progressText,{phase:'preparing'})
  shotBusyMap.value = { ...shotBusyMap.value, [`vid_${shot.id}`]: true }

  try {
    bindShotReferences(shot,drama.assets||[])
    const prevShot = idx > 0 ? ep.shots[idx - 1] : null
    if(shot.driveMode==='prev_frame'&&(!prevShot?.videoUrl||working(prevShot)||prevShot.pendingJob))throw Error('请等待上一镜视频生成及尾帧准备完成')
    if(shot.driveMode==='keyframe'&&shot.wardrobeFrameStale)throw Error('该镜头服装已修改，请重新生成首帧')
    if(shot.driveMode==='prev_frame'&&prevShot?.wardrobeVideoStale)throw Error('上一镜服装已修改，请先重新生成上一镜视频或改为参考图模式')
    const degraded = shot.driveMode === 'prev_frame' && prevShot?.chainDepth >= MAX_ENDFRAME_CHAIN_DEPTH
    const count = prepareShotVideoPayload({ shot, assets: drama.assets, forVideo: true }).references.length
    if (shot.targetFrame && (shot.driveMode === 'reference' || degraded)) throw new Error('目标尾帧需要有效的首帧模式')
    const choice = prod.route(shot, resolveShotVideoChoice(shot), {
      video: true, count: count + Number(!!degraded), first: shot.driveMode !== 'reference' && !degraded, last: !!shot.targetFrame,
    })
    if (!choice?.model) throw new Error('请先选择视频模型')
    shot.lastWorkflow = choice.model
    const payload = prepareShotVideoPayload({
      shot,
      assets: drama.assets || [],
      stylePrompt: drama.stylePrompt,
      videoModel: choice.pictureTags ? 'minimax' : choice.model, forVideo: true,
    })

    checkShotReferences(payload, shot)
    let firstFrame = null
    let refs = payload.references
    let mode = refs.length ? 'reference' : 'text'
    let nextDepth = 0

    if (shot.driveMode === 'prev_frame' && prevShot) {
      if (!prevShot.lastFrameUrl && prevShot.videoUrl && state.server.ffmpeg) {
        report('正在抽取上一镜尾帧…',{phase:'preparing'})
        prevShot.lastFrameUrl = await extractVideoFrame(prevShot.videoUrl, 'last')
      }
    }

    if (shot.driveMode === 'prev_frame' && prevShot?.lastFrameUrl) {
      if (shot.frameOnly && (prevShot.chainDepth || 0) >= MAX_ENDFRAME_CHAIN_DEPTH) {
        throw new Error('已达两代接戏上限，请重新生成首帧或改用多图参考')
      }
      if ((prevShot.chainDepth || 0) >= MAX_ENDFRAME_CHAIN_DEPTH) {
        // 防劣化：连续尾帧超过 2 代自动降级为参考图模式
        refs = [...refs, { src: prevShot.lastFrameUrl, name: '上一镜尾帧' }]
        mode = 'reference'
        nextDepth = 0
        report('接戏已达 2 代防劣化上限，改作参考图提交…',{phase:'preparing'})
      } else {
        firstFrame = { src: prevShot.lastFrameUrl, name: '上一镜尾帧' }
        mode = 'first-frame'
        nextDepth = (prevShot.chainDepth || 0) + 1
      }
    } else if (shot.driveMode === 'keyframe') {
      if (!shot.keyframeAssetId && !shot.keyframeSrc) {
        report('正在先生成分镜首帧图…',{phase:'preparing'})
        if (activeEpisode.value !== ep) throw new Error('剧集已切换，已暂停自动出图')
        await generateShotKeyframe(shot, idx, null, report)
      }
      if (shot.keyframeAssetId || shot.keyframeSrc) {
        firstFrame = { assetId: shot.keyframeAssetId, src: shot.keyframeSrc, name: `首帧_${idx + 1}` }
        mode = 'first-frame'
      }
    }

    requireDriveFrame(shot, prevShot)
    const item = await runVideoGeneration({
      onSubmitted: prod.checkpoint(shot, 'video', choice, nextDepth),
      lastFrame: shot.targetFrame || null,
      prompt: payload.prompt,
      mode,
      channelId: choice.channelId,
      comfyHostUrls:choice.comfyHostUrls,
      model: choice.model,
      seconds: shot.duration || 5,
      resolution: '720p',
      aspect: drama.aspect || '9:16',
      firstFrame,
      references: refs,
      source: 'drama',
      onProgress: report,
    })

    prod.applyOutput(shot, 'video', item, nextDepth)
    ep.exportedUrl = ''
    report('已出片，正在抽取尾帧…',{phase:'saving'})

    if (state.server.ffmpeg && shot.videoUrl) {
      try {
        shot.lastFrameUrl = await extractVideoFrame(shot.videoUrl, 'last')
      } catch {}
    }
    const nextShot=ep.shots[idx+1]
    if(nextShot?.driveMode==='prev_frame'&&!nextShot.videoUrl&&!shot.lastFrameUrl)throw Error('本镜视频已保存，但尾帧抽取失败，请先抽尾帧再继续接戏')
    shot.progressText = ''
    if(!await persistDramas(true,drama))throw Error('视频已生成，但尾帧/项目保存失败，请同步后继续')
    if (ep.autoReview && activeEpisode.value === ep) await prod.inspect(shot, drama, ep)
    updateBatchTask(batch,shot.id,'done','视频已保存',{host:item.channelName,model:item.model})
    toast(`镜头 ${idx + 1} 视频已生成`, 'success', 1800)
    return true
  } catch (err) {
    shot.status = 'failed'
    shot.error = String(err.message || err)
    updateBatchTask(batch,shot.id,'failed',shot.error)
    shot.progressText = ''
    persistDramas(true,drama)
    toast(`镜头 ${idx + 1} 生成失败：${shot.error}`, 'error', 4200)
    return false
  } finally {
    const next = { ...shotBusyMap.value }; delete next[`vid_${shot.id}`]; shotBusyMap.value = next
  }
}

const batchKeyframeRunning = computed(()=>Boolean(keyframeBatch.value?.running))
async function batchGenerateKeyframes() {
  const ep=activeEpisode.value,drama=activeDrama.value
  if(!ep||!drama||clearingShots.value||batchKeyframeRunning.value||batchVideoRunning.value)return
  const targets=ep.shots.map((s,i)=>({s,i})).filter(({s})=>!working(s)&&!s.keyframeAssetId&&!s.keyframeSrc)
  if(!targets.length){toast('所有镜头都已有首帧图','info');return}
  const batch=beginBatch(drama.id,ep.id,'keyframe',targets.map(({s,i})=>({id:s.id,label:`#${i+1} ${s.title||'镜头'}`,model:resolvedImage.value?.model})))
  if(!batch)return
  let ok=0,failure
  try{
    const ready=targets.filter(({s})=>!s.pendingJob)
    for(const {s} of targets.filter(({s})=>s.pendingJob)) updateBatchTask(batch,s.id,'skipped','旧任务未确认，请在卡片解除关联后重试')
    if(ready.length)await runBounded(ready,await generationConcurrency(resolvedImage.value,drama.imageHosts),async ({s,i})=>{
      if(activeEpisode.value!==ep){updateBatchTask(batch,s.id,'skipped','已切换剧集');return}
      if(await generateShotKeyframe(s,i,batch))ok++
    })
    toast(`批量首帧完成：成功 ${ok}/${targets.length}`,'success')
  }catch(err){failure=err.message||'批量首帧失败';toast(failure,'error')}
  finally{endBatch(batch,failure?{phase:'failed',message:failure}:undefined)}
}

const sequentialVideo=computed(()=>needsSequentialVideo(activeEpisode.value))
const sequentialVideoBusy=computed(()=>sequentialVideo.value&&Boolean(activeEpisode.value?.shots.some(working)))
async function batchGenerateVideos() {
  const ep=activeEpisode.value,drama=activeDrama.value
  if(!ep||!drama||clearingShots.value||batchVideoRunning.value||batchKeyframeRunning.value)return
  if(ep.shots.some(working))return toast('请先等待本集正在执行的镜头任务','info')
  const pending=ep.shots.map((s,i)=>({s,i})).filter(({s})=>!s.videoUrl)
  if(!pending.length)return toast('所有镜头均已出片','info')
  const serial=needsSequentialVideo(ep)
  const batch=beginBatch(drama.id,ep.id,'video',pending.map(({s,i})=>({id:s.id,label:`#${i+1} ${s.title||'镜头'}`,model:resolvedVideo.value?.model})))
  if(!batch)return
  batch.stopRequested=false;batch.serial=serial
  let ok=0,failure
  try{
    const parallelism=serial?1:await generationConcurrency(resolvedVideo.value,drama.videoHosts)
    if(serial)toast('接戏模式：按镜头顺序逐条生成，前一镜完成后再开始下一镜','info',3000)
    await executeVideoQueue(pending,{
      serial,parallelism,
      stopReason:()=>batch.stopRequested?'批次已停止':ep!==activeEpisode.value?'已切换剧集':'',
      onSkip:({s},reason)=>updateBatchTask(batch,s.id,'skipped',reason),
      run:async({s,i})=>{
        if(s.pendingJob||working(s)){updateBatchTask(batch,s.id,'skipped','已有旧任务关联或正在执行');return false}
        const success=await generateShotVideo(s,i,batch)
        if(success)ok++
        else updateBatchTask(batch,s.id,'failed',s.error||'生成失败')
        return success
      }
    })
    if(batch.stopRequested)toast('已停止后续镜头提交','info')
    else toast(`本批完成 ${ok}/${pending.length} 个镜头`,ok>0?'success':'info')
  }catch(err){failure=err.message||'生视频失败';toast(failure,'error')}
  finally{endBatch(batch,failure?{phase:'failed',message:failure}:{phase:'skipped',message:batch.stopRequested?'批次已停止':'未启动'})}
}
function useNextFrame(s, i) {
  if(batchVideoRunning.value||working(s))return
  const next = activeEpisode.value.shots[i + 1]
  s.targetFrame = { assetId: next.keyframeAssetId, src: next.keyframeSrc }
  if (s.driveMode === 'reference') s.driveMode = 'keyframe'
}

function stopBatchVideos() { if(videoBatch.value)videoBatch.value.stopRequested=true }

const editingReference=ref(null)
function referenceSlots(shot){return resolveReferenceSlots(shot,activeDrama.value?.assets||[])}
function editReferenceLabels(shot,value){
  if(batchVideoRunning.value||batchKeyframeRunning.value||working(shot)||shot.pendingJob)return
  shot.referenceImages=value.split(/[,，]/).map(x=>x.trim()).filter(Boolean)
  shot.referenceBindings=[]
  bindShotReferences(shot,activeDrama.value?.assets||[])
  persistDramas(true)
}
function chooseReferenceSlot(shot,index,id){
  if(batchVideoRunning.value||batchKeyframeRunning.value||working(shot)||shot.pendingJob)return
  if(setReferenceSlot(shot,activeDrama.value?.assets||[],index,id)){editingReference.value=null;persistDramas(true)}
}
async function repairEpisodeReferences(){
  const ep=activeEpisode.value,drama=activeDrama.value
  if(!ep||!drama||clearingShots.value||batchVideoRunning.value||batchKeyframeRunning.value)return
  let changed=0,unresolved=0
  for(const shot of ep.shots){
    if(working(shot)||shot.pendingJob)continue
    const before=JSON.stringify(shot.referenceBindings||[])
    const slots=bindShotReferences(shot,drama.assets||[])
    if(before!==JSON.stringify(shot.referenceBindings||[]))changed++
    unresolved+=slots.filter(s=>!s.asset).length
  }
  if(!await persistDramas(true,drama))return
  toast(`已绑定 ${changed} 镜；${unresolved?unresolved+' 个引用需手动选择':'名称匹配已完成'}`,'success',3500)
}
/** 计算某分镜提交生成时会实际带入的全部图片（用于卡片缩略图预览与点击放大） */
function getShotInputPreviews(shot, idx) {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!shot || !drama) return []
  const list = []
  const prev = idx > 0 && ep ? ep.shots[idx - 1] : null

  if (shot.driveMode === 'prev_frame' && prev?.lastFrameUrl) {
    const degraded = (prev.chainDepth || 0) >= MAX_ENDFRAME_CHAIN_DEPTH
    list.push({
      key: `prev_${prev.id}`,
      src: prev.lastFrameUrl,
      badge: degraded ? `接#${idx}尾帧(参考)` : `接#${idx}尾帧(首帧)`,
      title: `上一镜（#${idx}）抽取的尾帧`,
      tone: 'chain',
    })
  } else if (shot.driveMode === 'keyframe' && (shot.keyframeAssetId || shot.keyframeSrc)) {
    list.push({
      key: `kf_${shot.id}`,
      src: srcOf({ assetId: shot.keyframeAssetId, src: shot.keyframeSrc }),
      badge: '本镜首帧',
      title: shot.keyframePrompt || '本镜首帧图',
      tone: 'kf',
    })
  }

  const { linkedAssets } = prepareShotVideoPayload({ shot, assets: drama.assets || [], forVideo: true })
  linkedAssets.forEach((a, i) => {
    const url = srcOf(a)
    if (!url) return
    list.push({
      key: `asset_${a.id}_${a.referenceSlot||i+1}`,
      src: url,
      badge: `图${a.referenceSlot||i+1} ${a.name}`,
      title: `${a.name}（<Picture ${a.referenceSlot||i+1}>）`,
      tone: 'asset',
    })
  })
  if (shot.driveMode === 'prev_frame' && prev?.lastFrameUrl && prev.chainDepth >= MAX_ENDFRAME_CHAIN_DEPTH) {
    list.push(list.shift())
  }
  return list
}

async function manualExtractLastFrame(shot, idx) {
  const drama=activeDrama.value
  if (!shot?.videoUrl || !drama || batchVideoRunning.value || working(shot)) return
  shotBusyMap.value = { ...shotBusyMap.value, [`ext_${shot.id}`]: true }
  try {
    shot.lastFrameUrl = await extractVideoFrame(shot.videoUrl, 'last')
    persistDramas(true,drama)
    toast(`已抽取镜头 #${idx + 1} 尾帧`, 'success', 1400)
  } catch (err) {
    toast('抽尾帧失败：' + (err.message || err), 'error', 3600)
  } finally {
    const next = { ...shotBusyMap.value }; delete next[`ext_${shot.id}`]; shotBusyMap.value = next
  }
}

/* ------------------------------ 06 拼接导出 ------------------------------ */

const exporting = ref(false)
const exportableShots = computed(() => {
  const list=(activeEpisode.value?.shots||[]).filter(s=>s.videoUrl)
  const order=activeEpisode.value?.exportOrder||[]
  const map=new Map(list.map(s=>[s.id,s]))
  return [...order.map(id=>map.get(id)).filter(Boolean),...list.filter(s=>!order.includes(s.id))]
})
function moveExportShot(index,delta){
  const list=exportableShots.value.map(s=>s.id)
  if(index+delta<0||index+delta>=list.length)return
  ;[list[index],list[index+delta]]=[list[index+delta],list[index]]
  activeEpisode.value.exportOrder=list;persistDramas()
}

async function doExportEpisode() {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep || !drama || exporting.value || clearingShots.value) return
  const clips = exportableShots.value.filter((s) => s.videoUrl && s.includeExport !== false).map((s) => s.videoUrl)
  if (!clips.length) { toast('请至少勾选 1 个已出片的分镜', 'info'); return }
  exporting.value = true
  try {
    const res = await composeEpisodeVideos(clips, drama.aspect || '9:16')
    ep.exportedUrl = res.url
    ep.exportedDuration = res.duration || 0
    persistDramas()
    toast(`整集拼接完成（${res.clips} 段，约 ${Math.round(res.duration || 0)} 秒）`, 'success')
  } catch (err) {
    toast('拼接导出失败：' + (err.message || err), 'error', 4500)
  } finally {
    exporting.value = false
  }
}

function sendExportToGallery() {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep?.exportedUrl) return
  pushGalleryItem({
    kind: 'video',
    src: ep.exportedUrl,
    prompt: `${drama?.title || '短剧'} · ${ep.title}`,
    ratio: drama?.aspect || '9:16',
    duration: ep.exportedDuration || 0,
    channelName: '短剧工坊导出',
    model: 'ffmpeg-compose',
  })
  toast('成片已加入素材库', 'success')
}

function sendExportToCanvas() {
  const ep = activeEpisode.value
  const drama = activeDrama.value
  if (!ep?.exportedUrl) return
  addAssetObjectToCanvas({
    type: 'video',
    title: `${drama?.title || '短剧'} · ${ep.title}`,
    src: ep.exportedUrl,
    meta: { duration: ep.exportedDuration, ratio: drama?.aspect },
  })
}
</script>

<template>
  <div class="drama-root">
    <!-- ==================== 视图 C：项目全集成片 & FFmpeg 选集合并 ==================== -->
    <div v-if="!activeEpisode && projectHubDrama" class="drama-projects hub-view">
      <div class="dp-head">
        <div>
          <button class="ep-back" style="margin-bottom: 10px" @click="closeProjectHub"><ArrowLeft :size="14" /> 返回项目列表</button>
          <h1 class="dp-title">{{ projectHubDrama.title }} · 全集视频与合并</h1>
          <p class="dp-sub">
            共 {{ hubSortedEpisodes.length }} 集 · 已导出 {{ hubExportedEpisodes.length }} 集 · 按集数升序排列 · 画幅 {{ projectHubDrama.aspect || '9:16' }}
          </p>
        </div>
        <div class="dp-head-actions">
          <button class="btn btn-sm" @click="addEpisode(projectHubDrama)"><Plus :size="14" /> 新增分集</button>
        </div>
      </div>

      <!-- FFmpeg 选集合并操作条 -->
      <div class="hub-merge-bar">
        <div class="hub-merge-left">
          <div class="hub-merge-title">
            <Scissors :size="15" />
            <strong>FFmpeg 选集合并</strong>
            <span class="pill">已选 {{ hubSelectedEpisodes.length }} / {{ hubExportedEpisodes.length }} 集</span>
          </div>
          <div v-if="hubSelectedEpisodes.length" class="hub-order-chips">
            <span v-for="(ep, idx) in hubSelectedEpisodes" :key="ep.id" class="hub-order-chip">
              <em>{{ idx + 1 }}</em>
              {{ ep.title }}
              <button type="button" title="取消选择" @click="toggleHubEpisode(ep)">×</button>
            </span>
          </div>
          <p v-else class="hub-merge-hint">在下方勾选 2 集及以上「已导出」剧集，将严格按集数顺序由本机 FFmpeg 拼接为一部完整成片。</p>
        </div>
        <div class="hub-merge-actions">
          <button class="btn btn-sm" :disabled="!hubExportedEpisodes.length" @click="selectAllHubExported">全选已导出</button>
          <button class="btn btn-sm" :disabled="!hubSelectedEpisodes.length" @click="clearHubSelection">清空选择</button>
          <button
            class="btn btn-dark btn-sm"
            :disabled="mergingEpisodes || hubSelectedEpisodes.length < 2"
            @click="doMergeSelectedEpisodes"
          >
            <Loader2 v-if="mergingEpisodes" :size="14" class="spin" />
            <Film v-else :size="14" />
            {{ mergingEpisodes ? 'FFmpeg 合并中…' : `FFmpeg 合并所选 (${hubSelectedEpisodes.length} 集)` }}
          </button>
        </div>
      </div>

      <!-- 本项目已合并的多集成片 -->
      <section v-if="projectHubDrama.mergedVideos?.length" class="hub-section">
        <div class="hub-sec-head">
          <h2>已合并成片 <span class="pill">{{ projectHubDrama.mergedVideos.length }}</span></h2>
        </div>
        <div class="hub-merged-grid">
          <article v-for="mv in projectHubDrama.mergedVideos" :key="mv.id" class="hub-merged-card">
            <video :src="mv.url" controls playsinline preload="metadata" class="hub-merged-video"></video>
            <div class="hub-merged-body">
              <div class="hub-merged-title">
                <strong>{{ mv.title }}</strong>
                <span class="pill">{{ Math.round(mv.duration || 0) }}s</span>
                <span v-if="mv.elapsedMs" class="pill pill-green">耗时 {{ formatElapsed(mv.elapsedMs) }}</span>
              </div>
              <div class="hub-merged-eps">{{ (mv.episodeTitles || []).join(' → ') }}</div>
              <div class="hub-merged-actions">
                <button class="btn btn-sm" @click="previewMergedVideo(projectHubDrama, mv)"><Play :size="12" /> 全屏</button>
                <button class="btn btn-dark btn-sm" @click="downloadCurrent(mv.url, `${projectHubDrama.title}-${mv.title}`)">
                  <Download :size="12" /> 下载
                </button>
                <button class="btn btn-sm" @click="sendMergedToGallery(projectHubDrama, mv)"><Layers :size="12" /> 存素材库</button>
                <button class="icon-btn" title="删除记录" @click="deleteMergedVideo(projectHubDrama, mv)"><Trash2 :size="13" /></button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 全部剧集（按集数升序） -->
      <section class="hub-section">
        <div class="hub-sec-head">
          <h2>全部剧集（按集排序） <span class="pill">{{ hubSortedEpisodes.length }}</span></h2>
        </div>
        <div class="hub-ep-grid">
          <article
            v-for="ep in hubSortedEpisodes"
            :key="ep.id"
            class="hub-ep-card"
            :class="{ selected: hubSelectedIds.includes(ep.id), unexported: !ep.exportedUrl }"
          >
            <div class="hub-ep-media" @click="ep.exportedUrl ? previewEpisodeVideo(projectHubDrama, ep) : openEpisode(projectHubDrama, ep)">
              <video v-if="ep.exportedUrl" :src="ep.exportedUrl" muted playsinline preload="metadata"></video>
              <div v-else class="hub-ep-empty">
                <Film :size="24" />
                <span>尚未导出成片</span>
              </div>
              <label v-if="ep.exportedUrl" class="hub-ep-check" @click.stop>
                <input
                  type="checkbox"
                  :checked="hubSelectedIds.includes(ep.id)"
                  @change="toggleHubEpisode(ep)"
                />
                <span>参与合并</span>
              </label>
              <span v-if="ep.exportedUrl" class="hub-ep-play"><Play :size="18" fill="currentColor" /></span>
              <span v-if="ep.exportedUrl && ep.exportedDuration" class="hub-ep-dur">{{ Math.round(ep.exportedDuration) }}s</span>
            </div>
            <div class="hub-ep-body">
              <div class="hub-ep-top">
                <strong>{{ ep.title }}</strong>
                <span class="pill" :class="ep.exportedUrl ? 'pill-green' : ''">{{ ep.exportedUrl ? '已导出' : '未导出' }}</span>
              </div>
              <div class="hub-ep-sub">{{ ep.shots?.length || 0 }} 分镜 · {{ ep.rewrittenScript ? '已改写' : '草稿' }}</div>
              <div class="hub-ep-actions">
                <button v-if="ep.exportedUrl" class="btn btn-sm" @click="previewEpisodeVideo(projectHubDrama, ep)"><Play :size="12" /> 播放</button>
                <button v-if="ep.exportedUrl" class="btn btn-sm" @click="downloadCurrent(ep.exportedUrl, `${projectHubDrama.title}-${ep.title}`)"><Download :size="12" /> 下载</button>
                <button class="btn btn-sm" style="margin-left: auto" @click="openEpisode(projectHubDrama, ep)"><Edit3 :size="12" /> 编辑</button>
              </div>
            </div>
          </article>
        </div>
      </section>
    </div>

    <!-- ==================== 视图 A：短剧项目列表 ==================== -->
    <div v-else-if="!activeEpisode" class="drama-projects">
      <div class="dp-head">
        <div>
          <h1 class="dp-title">短剧工坊</h1>
          <p class="dp-sub">基于本地 <code>SKILL.md</code> 技能驱动：原始内容 → AI 改写 → 资产定妆 → 分镜/首帧/生视频 → FFmpeg 拼接导出</p>
        </div>
        <div class="dp-head-actions">
          <button class="btn btn-sm" @click="openSkillInWorkshop('')"><Wand2 :size="14" /> 管理短剧 Skills ({{ state.localSkills.length }})</button>
          <button class="btn btn-sm" @click="showNovelImport = !showNovelImport; showNewProject = false"><FileText :size="14" /> 导入整本小说</button>
          <button class="btn btn-dark btn-sm" @click="showNewProject = !showNewProject; showNovelImport = false"><Plus :size="14" /> 新建短剧项目</button>
        </div>
      </div>

      <!-- 整本小说后台分析 & 自动分集卡片（novel.analyze） -->
      <div v-if="showNovelImport" class="dp-create-card">
        <div class="dp-form-grid">
          <label>
            <span>书名 / 剧名</span>
            <input v-model="novelForm.title" class="input" placeholder="例如：簪上雪（留空取文件名）" />
          </label>
          <label>
            <span>视觉画风</span>
            <select v-model="novelForm.styleId" class="input">
              <option v-for="p in DRAMA_STYLE_PRESETS" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
          <label>
            <span>画幅比例</span>
            <select v-model="novelForm.aspect" class="input">
              <option value="9:16">9:16 竖屏短剧</option>
              <option value="16:9">16:9 横屏电影</option>
              <option value="1:1">1:1 方形</option>
            </select>
          </label>
          <label>
            <span>目标集数（0 自动）</span>
            <input v-model.number="novelForm.targetEpisodes" type="number" min="0" max="120" class="input" />
          </label>
        </div>
        <div style="margin-top: 10px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
          <button class="btn btn-sm" @click="novelFileInput?.click()"><Upload :size="13" /> 上传整本 txt / md</button>
          <input ref="novelFileInput" type="file" accept=".txt,.md,.text" hidden @change="onNovelFile" />
          <div style="min-width: 220px">
            <ModelPicker :groups="textGroups" :model-value="resolvedNovelText" placeholder="选择分析用文本模型" compact @update:model-value="v => novelModelChoice = v" />
          </div>
          <span class="ep-info">当前已载入 {{ novelForm.rawText.length }} 字（后台分章 Map-Reduce 分析，关页面不中断）</span>
        </div>
        <textarea
          v-model="novelForm.rawText"
          class="textarea"
          rows="4"
          style="margin-top: 10px; width: 100%"
          placeholder="可直接粘贴长篇小说原文，或点击上方「上传整本 txt / md」…"
        ></textarea>
        <div class="dp-create-foot">
          <span v-if="novelProgress" class="ep-info" style="margin-right: auto">{{ novelProgress }}</span>
          <button class="btn btn-sm" :disabled="novelAnalyzing" @click="showNovelImport = false">取消</button>
          <button class="btn btn-dark btn-sm" :disabled="novelAnalyzing || !novelForm.rawText.trim()" @click="submitNovelAnalyze">
            <Loader2 v-if="novelAnalyzing" :size="14" class="spin" />
            <Sparkles v-else :size="14" />
            {{ novelAnalyzing ? '后台分析中…' : '后台分析并自动分集' }}
          </button>
        </div>
      </div>

      <div v-if="showNewProject" class="dp-create-card">
        <div class="dp-form-grid">
          <label>
            <span>剧名</span>
            <input v-model="newForm.title" class="input" placeholder="例如：雨夜回响 / 22" @keyup.enter="submitNewProject" />
          </label>
          <label>
            <span>视觉画风</span>
            <select v-model="newForm.styleId" class="input">
              <option v-for="p in DRAMA_STYLE_PRESETS" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
          <label>
            <span>画幅比例</span>
            <select v-model="newForm.aspect" class="input">
              <option value="9:16">9:16 竖屏短剧</option>
              <option value="16:9">16:9 横屏电影</option>
              <option value="1:1">1:1 方形</option>
              <option value="3:4">3:4 竖版</option>
              <option value="4:3">4:3 横版</option>
            </select>
          </label>
          <label>
            <span>单镜上限（秒）</span>
            <input v-model.number="newForm.maxShotSeconds" type="number" min="3" max="30" class="input" />
          </label>
        </div>
        <div class="dp-create-foot">
          <button class="btn btn-sm" @click="showNewProject = false">取消</button>
          <button class="btn btn-dark btn-sm" @click="submitNewProject"><Check :size="14" /> 创建并进入第 1 集</button>
        </div>
      </div>

      <div v-if="!state.dramas.length" class="dp-empty">
        <Film :size="36" />
        <h3>还没有短剧项目</h3>
        <p>新建一个项目，即可用本地 <code>skills/</code> 里的剧本改写、资产提取、分镜拆解技能一站式生成整集视频。</p>
        <button class="btn btn-dark" @click="showNewProject = true"><Plus :size="15" /> 创建第一个短剧项目</button>
      </div>

      <div v-else class="dp-grid">
        <article v-for="d in state.dramas" :key="d.id" class="dp-card">
          <div class="dp-card-top">
            <div>
              <h3>{{ d.title }}</h3>
              <div class="dp-meta">
                <span class="pill">{{ d.aspect }}</span>
                <span class="pill">{{ DRAMA_STYLE_PRESETS.find((p) => p.id === d.styleId)?.name || '自定义画风' }}</span>
                <span class="pill">{{ d.assets?.length || 0 }} 资产</span>
                <span class="pill">单镜 ≤{{ d.maxShotSeconds || 10 }}s</span>
              </div>
            </div>
            <div class="dp-card-actions">
              <button class="btn btn-sm" title="按集查看本项目全部视频并用 FFmpeg 选集合并" @click="openProjectHub(d)">
                <Film :size="13" /> 全集/合并 ({{ exportedCountOf(d) }}/{{ d.episodes?.length || 0 }})
              </button>
              <button class="icon-btn" title="删除项目" @click="removeDrama(d)"><Trash2 :size="14" /></button>
            </div>
          </div>
          <div class="dp-ep-list">
            <div v-for="ep in sortedEpisodes(d)" :key="ep.id" class="dp-ep-row">
              <button class="dp-ep-btn" @click="openEpisode(d, ep)">
                <span class="ep-tag">{{ ep.title }}</span>
                <span class="ep-info">
                  {{ ep.shots?.length || 0 }} 分镜 ·
                  <em :class="{ exported: !!ep.exportedUrl }">{{ ep.exportedUrl ? '已导出' : ep.rewrittenScript ? '已改写' : '草稿' }}</em>
                </span>
              </button>
              <button v-if="ep.exportedUrl" class="dp-ep-play" title="全屏播放本集成片" @click.stop="previewEpisodeVideo(d, ep)">
                <Play :size="12" fill="currentColor" />
              </button>
            </div>
            <button class="dp-ep-add" @click="addEpisode(d)"><Plus :size="13" /> 新增分集</button>
          </div>
        </article>
      </div>
    </div>

    <!-- ==================== 视图 B：单集 6 步工作台（对齐 hail-drama 交互） ==================== -->
    <div v-else class="ep-shell">
      <!-- 顶栏：返回 + 剧集信息 + 文本/图片/视频三模型选择器 -->
      <header class="ep-topbar">
        <div class="ep-top-left">
          <button class="ep-back" @click="backToProjects"><ArrowLeft :size="14" /> 返回项目</button>
          <button class="ep-back" @click="openProjectHub(activeDrama)"><Film :size="14" /> 全集/合并</button>
          <div class="ep-title-block">
            <div class="ep-title-row">
              <strong>{{ activeDrama.title }}</strong>
              <span class="ep-badge-green">{{ activeEpisode.title }}</span>
            </div>
            <div class="ep-sub-row">
              <span class="ep-stage-pill">{{ currentStepMeta.group }} · {{ currentStepMeta.label }}</span>
              <span class="ep-stat-pill">{{ epStats.doneSteps }}/6</span>
              <span class="ep-stat-text">{{ epStats.chars }} 角色 · {{ epStats.paras }} 场 · {{ activeEpisode.shots.length }} 镜</span>
            </div>
          </div>
        </div>
        <div class="ep-model-bar">
          <div class="ep-model-slot">
            <span class="ms-label">文本</span>
            <ModelPicker :groups="textGroups" :model-value="resolvedText" placeholder="选择文本模型" compact align="right" @update:model-value="setEpTextModel" />
          </div>
          <div class="ep-model-slot">
            <span class="ms-label">图片</span>
            <ModelPicker :groups="dramaImageGroups" :model-value="resolvedImage" placeholder="选择图片模型" compact align="right" @update:model-value="setEpImageModel" />
          </div>
          <div class="ep-model-slot">
            <span class="ms-label">视频</span>
            <ModelPicker :groups="dramaVideoGroups" :model-value="resolvedVideo" placeholder="选择视频模型" compact align="right" @update:model-value="setEpVideoModel" />
          </div>
        </div>
      </header>

      <!-- 主体：左侧 6 步导航 + 右侧工作区 -->
      <div class="ep-body">
        <aside class="ep-rail">
          <div class="rail-group">
            <div class="rail-g-head"><span class="dot" :class="{ ok: stepDone('source') && stepDone('rewrite') }"><Check :size="10" /></span> 剧本</div>
            <button class="rail-item" :class="{ active: activeEpisode.step === 'source' }" @click="goStep('source')">
              <span class="ri-dot" :class="{ ok: stepDone('source') }"><Check :size="10" /></span>
              <span>01 · 原始内容</span>
            </button>
            <button class="rail-item" :class="{ active: activeEpisode.step === 'rewrite' }" @click="goStep('rewrite')">
              <span class="ri-dot" :class="{ ok: stepDone('rewrite') }"><Check :size="10" /></span>
              <span>02 · AI 改写</span>
            </button>
          </div>

          <div class="rail-group">
            <div class="rail-g-head"><span class="dot" :class="{ ok: stepDone('assets') && stepDone('storyboard') && stepDone('video') }"><Check :size="10" /></span> 制作</div>
            <button class="rail-item" :class="{ active: activeEpisode.step === 'assets' }" @click="goStep('assets')">
              <span class="ri-dot" :class="{ ok: stepDone('assets') }"><Check :size="10" /></span>
              <span>03 · 资产提取</span>
              <em v-if="activeDrama.assets.length">{{ activeDrama.assets.length }}</em>
            </button>
            <button class="rail-item" :class="{active:activeEpisode.step==='storyboard'}" @click="goStep('storyboard')">
              <span class="ri-dot" :class="{ok:stepDone('storyboard')}"><Check :size="10" /></span><span>04 · 分镜拆解</span>
              <em v-if="activeEpisode.shots.length">{{ activeEpisode.shots.length }}</em>
            </button>
            <button class="rail-item" :class="{ active: activeEpisode.step === 'video' }"  @click="goStep('video')">
              <span class="ri-dot" :class="{ ok: stepDone('video') }"><Check :size="10" /></span>
              <span>05 · 视频制作</span>
              <em v-if="activeEpisode.shots.length">{{ activeEpisode.shots.length }}</em>
            </button>
          </div>

          <div class="rail-group">
            <div class="rail-g-head"><span class="dot" :class="{ ok: stepDone('export') }"><Check :size="10" /></span> 导出</div>
            <button class="rail-item" :class="{ active: activeEpisode.step === 'export' }" @click="goStep('export')">
              <span class="ri-dot" :class="{ ok: stepDone('export') }"><Download :size="10" /></span>
              <span>06 · 拼接导出</span>
            </button>
          </div>
        </aside>

        <section class="ep-main">
          <!-- ==================== 01 原始内容 ==================== -->
          <div v-if="activeEpisode.step === 'source'" class="stage-card">
            <div class="stage-head">
              <div class="sh-left">
                <span class="step-num">01</span>
                <h2>原始内容</h2>
              </div>
              <div class="sh-right">
                <button class="btn btn-sm" @click="sourceFileInput?.click()"><Upload :size="13" /> 导入 txt / md</button>
                <input ref="sourceFileInput" type="file" accept=".txt,.md,.text" hidden @change="onSourceFile" />
                <button class="btn btn-dark btn-sm" @click="goStep('rewrite')">下一步：AI 改写 →</button>
              </div>
            </div>

            <div class="style-strip">
              <label>
                <span>全局画风</span>
                <select :value="activeDrama.styleId" class="input sm" @change="onStylePresetChange($event.target.value)">
                  <option v-for="p in DRAMA_STYLE_PRESETS" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select>
              </label>
              <label class="grow">
                <span>画风锁提示词</span>
                <input v-model="activeDrama.stylePrompt" class="input sm" placeholder="将注入改写、资产出图与视频生成全流程…" />
              </label>
              <label>
                <span>画幅</span>
                <select v-model="activeDrama.aspect" class="input sm">
                  <option value="9:16">9:16</option>
                  <option value="16:9">16:9</option>
                  <option value="1:1">1:1</option>
                  <option value="3:4">3:4</option>
                  <option value="4:3">4:3</option>
                </select>
              </label>
              <label>
                <span>目标集长（秒，选填）</span><input v-model.number="activeEpisode.targetDuration" type="number" min="0" class="input sm num" placeholder="自动" /></label><label><span>单镜 ≤ 秒</span>
                <input v-model.number="activeDrama.maxShotSeconds" type="number" min="3" max="30" class="input sm num" />
              </label>
            </div>

            <div class="production-summary source-outline">
              <label>本集大纲 <textarea v-model="activeEpisode.outlineSummary" rows="2" class="sc-textarea" :disabled="rewriting" placeholder="本集主要冲突、情节走向、结尾钩子（可选）"></textarea></label>
              <details v-if="activeEpisode.sceneOutlines?.length"><summary>小说分析生成的场次规划（{{activeEpisode.sceneOutlines.length}} 场）</summary><pre>{{ JSON.stringify(activeEpisode.sceneOutlines,null,2) }}</pre></details>
            </div>
            <textarea
              v-model="activeEpisode.sourceText"
              :disabled="rewriting||breaking||extracting"
              class="script-editor"
              placeholder="在此粘贴小说原文、故事梗概、分场大纲或镜头想法……&#10;&#10;提示：写完后点击右上角「下一步：AI 改写」，可选择「多模态音画分镜 (H3 格式)」或「标准分场剧本」Skill 自动生成专业脚本。"
            ></textarea>
            <div class="stage-foot">
              <span>字数：{{ (activeEpisode.sourceText || '').length }}</span>
              <button class="btn btn-dark btn-sm" @click="goStep('rewrite'); doRewrite()">
                <Sparkles :size="13" /> 直接去 AI 改写
              </button>
            </div>
          </div>

          <!-- ==================== 02 AI 改写（截图核心区） ==================== -->
          <div v-else-if="activeEpisode.step === 'rewrite'" class="stage-card">
            <div class="stage-head">
              <div class="sh-left">
                <span class="step-num">02</span>
                <h2>AI 改写</h2>
              </div>
              <div class="sh-right">
                <select v-model="activeEpisode.rewriteSkillId" class="input sm skill-select" title="选择改写 Skill">
                  <option v-for="s in rewriteSkills" :key="s.id" :value="s.id">{{ s.name }}</option>
                  <option v-if="!rewriteSkills.length" value="drama-script-rewriter">标准分场剧本</option>
                </select>
                <button class="btn btn-sm" title="在技能工坊编辑当前 SKILL.md" @click="openSkillInWorkshop(activeEpisode.rewriteSkillId)">
                  <Edit3 :size="13" /> 编辑 Skill
                </button>
                <button class="btn btn-dark btn-sm" :disabled="rewriting" @click="doRewrite()">
                  <Loader2 v-if="rewriting" :size="13" class="spin" />
                  <Sparkles v-else :size="13" />
                  {{ rewriting ? (rewritingProgress || '后台改写中…') : 'AI 改写' }}
                </button>
                <button class="btn btn-sm" :disabled="!activeEpisode.rewrittenScript" @click="copyText(activeEpisode.rewrittenScript, '已复制改写剧本')">
                  <Copy :size="13" /> 复制
                </button>
                <button class="btn btn-sm" @click="goStep('assets')">下一步：资产制作 →</button>
              </div>
            </div>

            <DramaTextProgress :job="rewritingState" kind="rewrite" />
            <div class="production-summary">
              <strong>{{ rewriteScenes.length }} 场 · {{ rewriteScenes.reduce((n,s)=>n+s.dialogue.length,0) }} 句对白</strong>
              <button v-if="rewritingState.resumable" :disabled="rewriting" class="btn btn-sm" @click="retryTextStage('scene.expand')">重试失败分块</button>
              <button class="btn btn-sm" @click="rawRewrite=!rawRewrite">{{ rawRewrite?'场次卡片':'原始文本编辑' }}</button>
            </div>
            <div class="stage-scroll">
              <textarea v-if="rawRewrite || !rewriteScenes.length" v-model="activeEpisode.rewrittenScript" :disabled="rewriting" class="script-editor rewrite-editor" placeholder="AI 改写后按场次展示，也可直接粘贴或编辑剧本。"></textarea>
              <div v-else class="scene-cards">
                <article v-for="scene in rewriteScenes" :key="scene.id" class="scene-card">
                  <div class="scene-heading"><strong>第 {{ scene.index }} 场 · {{ scene.title }}</strong><div class="foot-btns">
                    <button class="btn btn-xs" :disabled="rewriting" @click="editScene(scene)">编辑</button>
                    <button class="btn btn-xs" :disabled="rewriting || sceneEdit!==null" @click="doRewrite(scene.index)">单场改写</button>
                  </div></div>
                  <div class="scene-tags"><span v-if="scene.location">{{ scene.location }}</span><span v-if="scene.time">{{ scene.time }}</span><span v-if="scene.interior">{{scene.interior}}</span><span v-if="scene.cast.length">出场人物：{{ scene.cast.join('、') }}</span></div>
                  <template v-if="sceneEdit===scene.index"><textarea v-model="sceneDraft" rows="8" class="sc-textarea" :disabled="rewriting"></textarea><div class="foot-btns"><button class="btn btn-dark btn-xs" @click="saveScene">保存本场</button><button class="btn btn-xs" @click="sceneEdit=null">取消</button></div></template>
                  <template v-else><pre>{{ scene.scriptText }}</pre></template>
                </article>
              </div>
            </div>
            <div class="stage-foot">
              <span>字数：{{ (activeEpisode.rewrittenScript || '').length }} · {{ rewriteScenes.length }} 场</span>
              <div class="foot-btns">
                <button class="btn btn-sm" @click="goStep('assets')">去资产制作</button>
                <button class="btn btn-dark btn-sm" @click="goStep('storyboard'); quickParseShotTags()">直接按 [Shot] 进入分镜 →</button>
              </div>
            </div>
          </div>

          <!-- ==================== 03 资产制作 ==================== -->
          <div v-else-if="activeEpisode.step === 'assets'" class="stage-card">
            <div class="stage-head">
              <div class="sh-left">
                <span class="step-num">03</span>
                <h2>资产提取与确认</h2>
                <div class="mini-tabs">
                  <button v-for="t in [{id:'all',l:'全部'},{id:'character',l:'角色'},{id:'scene',l:'场景'},{id:'prop',l:'道具'}]" :key="t.id" :class="{ active: assetFilter === t.id }" @click="assetFilter = t.id">{{ t.l }}</button>
                </div>
              </div>
              <div class="sh-right">
                <select v-model="activeEpisode.extractSkillId" class="input sm skill-select">
                  <option v-for="s in extractSkills" :key="s.id" :value="s.id">{{ s.name }}</option>
                </select>
                <button class="btn btn-sm" @click="openSkillInWorkshop(activeEpisode.extractSkillId)"><Edit3 :size="13" /> 编辑 Skill</button>
                <button class="btn btn-sm danger" :disabled="assetEditingLocked || batchAssetRunning || !activeDrama.assets.length" @click="doClearAssets">
                  <Loader2 v-if="clearing" :size="13" class="spin" /><Trash2 v-else :size="13" />
                  {{ clearing ? '清空中…' : '清空资产' }}
                </button>
                <button class="btn btn-dark btn-sm" :disabled="assetEditingLocked" @click="doExtractAssets">
                  <Loader2 v-if="extracting" :size="13" class="spin" />
                  <Users v-else :size="13" />
                  {{ extracting ? (extractingProgress || '后台提取中…') : 'AI 重新提取全剧资产' }}
                </button>
                <button class="btn btn-sm" :disabled="assetEditingLocked || batchAssetRunning || !activeDrama.assets.length" @click="batchGenerateAssets">
                  <Loader2 v-if="batchAssetRunning" :size="13" class="spin" />
                  <ImageIcon v-else :size="13" />
                  {{ batchAssetRunning ? '并发生成中…' : '批量并发生定妆图' }}
                </button>
                <button class="btn btn-sm" :disabled="assetEditingLocked" @click="addManualAsset('character')"><Plus :size="13" /> 手动新增</button>
              </div>
            </div>

            <DramaTextProgress :job="extractingState" kind="assets" />
            <div class="production-summary"><strong>{{ activeDrama.assets.length }} 项 · {{ activeDrama.assets.filter(a=>a.locked).length }} 项已确认锁定</strong><button v-if="extractingState.resumable" :disabled="extracting" class="btn btn-sm" @click="retryTextStage('asset.extract')">重试失败分块</button><button class="btn btn-dark btn-sm" @click="goStep('storyboard')">下一步：分镜拆解 →</button></div>
            <div class="stage-scroll">
              <DramaControls :project="activeDrama" :episode="activeEpisode" :hosts="hosts"
                :text="resolvedText" :image="resolvedImage" :video="resolvedVideo" @inspect-all="inspectAll" />
              <DramaBatchPanel :batch="assetBatch" title="批量资产生图" @locate="locateBatchItem" />

              <div v-if="!filteredAssets.length" class="inner-empty">
                <Users :size="28" />
                <strong>还没有资产</strong>
                <p>点击右上角「AI 重新提取全剧资产」从项目所有分集剧本中提取角色、场景和道具，并批量生成一致性定妆参考图。</p>
              </div>
              <div v-else class="asset-grid" :inert="assetEditingLocked">
                <article v-for="a in filteredAssets" :key="a.id" :data-batch-owner="a.id" class="asset-card">
                  <div class="ac-thumb" @click="srcOf(currentLook(a)) && openLightbox({ kind: 'image', src: srcOf(currentLook(a)), prompt: currentLook(a).imagePrompt })">
                    <img v-if="srcOf(currentLook(a))" :src="srcOf(currentLook(a))" :alt="a.name" />
                    <div v-else class="ac-placeholder">
                      <ImageIcon :size="24" />
                      <span>待生成定妆图</span>
                    </div>
                    <span class="ac-type" :class="a.type">{{ assetTypeLabel(a.type) }}</span>
                    <span v-if="cardAssetRecord(a)" class="asset-task-badge" :class="cardAssetRecord(a).phase">{{ phaseLabels[cardAssetRecord(a).phase] }}</span>
                  </div>
                  <div class="ac-body">
                    <div class="ac-title-row">
                      <input v-model="a.name" class="ac-name-input" placeholder="资产名称" />
                      <select v-model="a.type" class="ac-type-sel">
                        <option value="character">角色</option>
                        <option value="scene">场景</option>
                        <option value="prop">道具</option>
                      </select>
                      <button class="icon-btn sm" title="删除" @click="removeDramaAsset(a.id)"><Trash2 :size="13" /></button>
                    </div>
                    <label class="asset-confirm"><input type="checkbox" v-model="a.locked" /> 已确认 · 重新提取保留手动设定与身份</label>
                    <small v-if="a.sources?.length">出现：{{ a.sources.slice(0,6).map(s=>(s.episodeTitle||'本集')+' · 第'+s.sceneIndex+'场').join('；') }}{{ a.sources.length>6?' 等 '+a.sources.length+' 场':'' }}</small>
                    <textarea v-model="a.summary" rows="2" class="ac-prompt" placeholder="叙事作用 / 介绍"></textarea>
                    <textarea v-model="a.appearance" rows="2" class="ac-prompt" placeholder="外观设定"></textarea>
                    <template v-if="a.type==='prop'"><small>允许状态：{{ a.states?.join('；') || '未声明' }}</small><small>禁止状态：{{ a.forbiddenStates?.join('；') || '未声明' }}</small><small v-if="a.textPolicy">{{ a.textPolicy }}</small><small v-if="a.sizeAnchor">{{ a.sizeAnchor }}</small></template>
                    <template v-if="a.type === 'character'">
                      <small v-if="a.subjectNo">角色 #{{ a.subjectNo }}</small>
                      <input v-model="currentLook(a).outfit" class="input sm" placeholder="服装与配饰" />
                      <input v-model="a.voice" class="input sm" placeholder="音色与语速" />
                      <div class="wardrobe-panel">
                        <strong>造型版本 · {{ a.activeLookName || '基础造型' }}</strong>
                        <div class="prod-row">
                          <select v-if="a.looks?.length" class="input sm" :value="a.activeLookName||''" @change="prod.selectLook(a,$event.target.value)">
                            <option value="">基础造型</option><option v-for="v in a.looks" :key="v.name" :value="v.name">{{ v.name }}{{ hasImage(v)?'':' · 待生成' }}</option>
                          </select>
                          <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="addWardrobe(a)">新增服装造型</button>
                          <button class="btn btn-xs" :disabled="!activeEpisode.shots.length || assetGroupBusy(a)" @click="applyCurrentWardrobe(a)">应用到镜头范围</button>
                        </div>
                        <div class="wardrobe-refs">
                          <div class="wardrobe-ref">
                            <img v-if="hasImage(a.faceRef)" :src="srcOf(a.faceRef)" @click="openLightbox({kind:'image',src:srcOf(a.faceRef)})" />
                            <span v-else>未上传人脸</span>
                            <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="triggerAssetUpload(a,'face')">上传人脸</button>
                            <button v-if="hasImage(a.faceRef)" class="tiny-btn" :disabled="assetGroupBusy(a)" @click="a.faceRef=null;persistDramas()">移除</button>
                          </div>
                          <div class="wardrobe-ref">
                            <img v-if="hasImage(currentLook(a).outfitRef)" :src="srcOf(currentLook(a).outfitRef)" @click="openLightbox({kind:'image',src:srcOf(currentLook(a).outfitRef)})" />
                            <span v-else>未上传服装</span>
                            <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="triggerAssetUpload(a,'outfit')">上传服装</button>
                            <button v-if="hasImage(currentLook(a).outfitRef)" class="tiny-btn" :disabled="assetGroupBusy(a)" @click="currentLook(a).outfitRef=null;persistDramas()">移除</button>
                          </div>
                        </div>
                        <small>人脸全角色共享，服装参考只属于当前造型。</small>
                      </div>
                    </template>
                    <div class="prod-row">
                      <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="prod.compileAsset(a)">Skill 编译{{ assetTypeLabel(a.type) }}提示词</button>
                      <template v-if="a.type === 'character' && srcOf(currentLook(a))">
                        <button class="btn btn-xs" :disabled="working(targetFor(a)) || !!targetFor(a).pendingJob || assetGroupBusy(a)" @click="prod.extraImage(a, 'sheet')">生成三视图设定图</button>
                        <button class="btn btn-xs" :disabled="working(targetFor(a)) || !!targetFor(a).pendingJob || assetGroupBusy(a)" @click="prod.extraImage(a, 'expression')">生成表情九宫格</button>
                        <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="prod.saveLook(a)">保存服装版本</button>

                        <label v-if="currentLook(a).sheet"><input type="checkbox" v-model="currentLook(a).useSheet" /> 分镜使用设定图</label>
                        <img v-if="currentLook(a).sheet" class="prod-thumb" :src="srcOf(currentLook(a).sheet)" alt="三视图设定图" @click="openLightbox({ kind:'image', src:srcOf(currentLook(a).sheet) })" />
                        <img v-if="currentLook(a).expression" class="prod-thumb" :src="srcOf(currentLook(a).expression)" alt="表情九宫格" @click="openLightbox({ kind:'image', src:srcOf(currentLook(a).expression) })" />
                      </template>
                    </div>
                    <div v-if="cardAssetRecord(a)" class="batch-card-status">
                      <small :class="cardAssetRecord(a).phase">{{ phaseLabels[cardAssetRecord(a).phase] }} · {{ cardAssetRecord(a).host || cardAssetRecord(a).model || '等待分配' }}</small>
                      <small :title="cardAssetRecord(a).message">{{ cardAssetRecord(a).message }}</small>
                    </div>
                    <div v-if="targetFor(a).pendingJob && !working(targetFor(a)) && !assetInBatch(targetFor(a).id)" class="old-task-note">
                      <span>旧任务仍有关联</span><button class="btn btn-xs" @click="prod.forget(targetFor(a))">解除后可重试</button>
                    </div>
                    <textarea v-model="currentLook(a).imagePrompt" rows="3" class="ac-prompt" placeholder="定妆/空镜参考图提示词…"></textarea>
                    <div class="ac-actions">
                      <button class="btn btn-dark btn-xs" :disabled="assetBusyMap[targetFor(a).id] || assetGroupBusy(a) || !!targetFor(a).pendingJob" @click="generateAssetImage(a)">
                        <Loader2 v-if="assetBusyMap[targetFor(a).id]" :size="12" class="spin" />
                        <Sparkles v-else :size="12" />
                        {{ srcOf(currentLook(a)) || hasImage(a.faceRef) || hasImage(currentLook(a).outfitRef) ? '参考图重绘' : '生成定妆图' }}
                      </button>
                      <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="triggerAssetUpload(a,'anchor')"><Upload :size="12" /> 上传整图</button>
                      <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="galleryPickerFor = targetFor(a)"><FolderOpen :size="12" /> 素材库</button>
                      <button class="btn btn-xs" :disabled="assetGroupBusy(a)" @click="pickOutfitForAsset(a)"><Shirt :size="12" /> 服装图库</button>
                    </div>
                  </div>
                </article>
              </div>
            </div>
            <input ref="assetFileInput" type="file" accept="image/*" hidden @change="onAssetFileSelected" />
          </div>

          <!-- 04 独立分镜工作台：无需生图或视频即可审阅 -->
          <div v-else-if="activeEpisode.step==='storyboard'" class="stage-card">
            <div class="stage-head"><div class="sh-left"><span class="step-num">04</span><h2>分镜拆解</h2></div><div class="sh-right">
                <select v-model="activeEpisode.storyboardSkillId" class="input sm skill-select">
                  <option v-for="s in storyboardSkills" :key="s.id" :value="s.id">{{ s.name }}</option>
                </select>
                <button class="btn btn-sm" @click="openSkillInWorkshop(activeEpisode.storyboardSkillId)"><Edit3 :size="13" /> 编辑 Skill</button>
                <button class="btn btn-sm danger" :disabled="clearingShots || breaking || batchVideoRunning || batchKeyframeRunning" @click="doClearShots">
                  <Loader2 v-if="clearingShots" :size="13" class="spin" /><Trash2 v-else :size="13" />
                  {{ clearingShots ? '清空中…' : '清空分镜' }}
                </button>
                <button class="btn btn-dark btn-sm" :disabled="clearingShots || breaking || batchVideoRunning || batchKeyframeRunning" @click="doBreakStoryboards">
                  <Loader2 v-if="breaking" :size="13" class="spin" />
                  <Scissors v-else :size="13" />
                  {{ breaking ? (breakingProgress || '后台拆镜中…') : 'AI 拆解分镜' }}
                </button>
                <button v-if="breaking && breakingTaskId" class="btn btn-sm danger" title="取消当前后台拆镜任务（已完成分块会保留在断点中）" @click="cancelActiveBreakTask">
                  <Square :size="12" /> 取消
                </button>
                <button v-else-if="resumableBreakTask" :disabled="clearingShots" class="btn btn-sm" style="border-color: rgba(24,160,88,.45); color: #19824a" title="从上次已落库的分块继续，不重做已完成块" @click="resumeFailedStoryboard">
                  <RefreshCw :size="12" /> 重试失败分块 ({{ resumableBreakTask.checkpoint?.completedChunkCount || 0 }}/{{ resumableBreakTask.progressTotal || '?' }} 块)
                </button>
                <button class="btn btn-sm" :disabled="clearingShots" title="直接按 [Shot N] 标记解析" @click="quickParseShotTags">按 [Shot] 秒拆</button>

              <button class="btn btn-sm" :disabled="breaking||clearingShots" @click="addManualShot"><Plus :size="13"/> 新增镜头</button>
              <button class="btn btn-sm" :disabled="breaking||clearingShots||!activeEpisode.shots.length" @click="repairEpisodeReferences">绑定本集参考图</button>
              <button class="btn btn-dark btn-sm" @click="goStep('video')">下一步：视频制作 →</button>
            </div></div>
            <DramaTextProgress :job="breakingState" kind="storyboard" />
            <div class="production-summary"><strong>{{ activeEpisode.shots.length }} 镜 · {{ activeEpisode.shots.reduce((n,s)=>n+(Number(s.duration)||0),0) }} 秒</strong>
              <select v-model="sourceSceneIndex" class="input sm"><option value="all">全部场次</option><option v-for="n in [...new Set(activeEpisode.shots.map(s=>s.sceneNum||1))]" :key="n" :value="String(n)">第 {{ n }} 场</option></select>
            </div>
            <div v-if="storyboardStale" class="production-summary sc-err">剧本内容已修改，旧分镜与成片保留，请核对后决定是否重新拆镜。</div>
            <div class="stage-scroll">
              <div v-if="!activeEpisode.shots.length" class="inner-empty"><Scissors :size="28"/><strong>暂无分镜</strong><p>先完成剧本改写与资产提取，再按场次拆解；不会启动视频模型。</p></div>
              <div v-else class="storyboard-table-wrap"><table class="storyboard-table"><thead><tr><th>镜号 / 场次</th><th>镜头 / 秒数</th><th>动作与对白</th><th>场景 / 资产参考</th><th>衔接</th><th>调整</th></tr></thead>
                <tbody :inert="breaking||clearingShots||batchVideoRunning||batchKeyframeRunning"><tr v-for="{shot:s,index:idx} in filteredStoryboard" :key="s.id">
                  <td><strong>#{{idx+1}}</strong><small>第 {{s.sceneNum||1}} 场</small></td>
                  <td><input v-model="s.title" class="input sm"/><input v-model="s.shotSize" class="input sm" placeholder="景别"/><input v-model="s.cameraMove" class="input sm" placeholder="运镜"/><label>时长 <input v-model.number="s.duration" type="number" min="3" :max="activeDrama.maxShotSeconds||10" class="input sm num"/> s</label></td>
                  <td><textarea v-model="s.description" rows="3" class="sc-textarea" placeholder="动作"/><textarea v-model="s.dialogue" rows="2" class="sc-textarea" placeholder="对白"/><details><summary>生成提示词（编辑动作后请同步确认）</summary><textarea v-model="s.keyframePrompt" rows="2" class="sc-textarea" placeholder="首帧提示词"/><textarea v-model="s.videoPrompt" rows="3" class="sc-textarea" placeholder="视频提示词"/></details></td>
                  <td><input v-model="s.sceneName" class="input sm" placeholder="场景"/><small>{{s.characters?.join('、')}}</small><small>道具：{{s.props?.join('、')||'无'}}</small><input class="input sm" :value="(s.referenceImages||[]).join('，')" @change="editReferenceLabels(s,$event.target.value)"/><small v-for="(slot,i) in referenceSlots(s)" :key="i" :class="{'sc-err':!slot.asset}">图{{i+1}} · {{slot.asset?.name||'未匹配：'+slot.label}}</small><small v-if="s.propLedger">{{ JSON.stringify(s.propLedger) }}</small></td>
                  <td><select v-model="s.driveMode" class="input sm"><option value="reference">参考图</option><option value="keyframe">首帧</option><option value="prev_frame" :disabled="idx===0">接上一镜尾帧</option></select><small>{{s.transition||'未指定'}}</small><small v-if="s.videoUrl">已有视频</small></td>
                  <td><button class="btn btn-xs" :disabled="idx===0" @click="moveShot(idx,-1)">上移</button><button class="btn btn-xs" :disabled="idx===activeEpisode.shots.length-1" @click="moveShot(idx,1)">下移</button><button class="btn btn-xs danger" @click="removeShot(s.id)">删除</button></td>
                </tr></tbody></table></div>
            </div>
          </div>

          <!-- ==================== 05 视频制作 ==================== -->
          <div v-else-if="activeEpisode.step === 'video'" class="stage-card">
            <div class="stage-head">
              <div class="sh-left">
                <span class="step-num">05</span>
                <h2>视频制作</h2>
              </div>
              <div class="sh-right">
                <select v-model="activeEpisode.videoPromptSkillId" class="input sm skill-select" title="视频提示词 Skill">
                  <option v-for="skill in videoPromptSkills" :key="skill.id" :value="skill.id">{{ skill.name }}</option>
                </select>
                <label class="chain-toggle" title="同场景相邻镜头自动使用上一镜尾帧做首帧（超过2代防劣化自动降级为参考图），切换场景自动断开">
                  <input type="checkbox" :checked="activeEpisode.autoChainSameScene !== false" :disabled="batchVideoRunning || batchKeyframeRunning" @change="toggleAutoChain" />
                  <span>同场景自动尾帧接戏</span>
                </label>
                <button class="btn btn-sm" :disabled="clearingShots || batchKeyframeRunning || batchVideoRunning || !activeEpisode.shots.length" title="按各镜头选定的图片模型并发生成首帧图" @click="batchGenerateKeyframes">
                  <Loader2 v-if="batchKeyframeRunning" :size="13" class="spin" />
                  <ImageIcon v-else :size="13" />
                  {{ batchKeyframeRunning ? '生首帧中…' : '批量并发生首帧' }}
                </button>
                <button v-if="!batchVideoRunning" class="btn btn-accent btn-sm" :disabled="clearingShots || batchKeyframeRunning || !activeEpisode.shots.length" :title="sequentialVideo ? '按镜头顺序执行，前一镜完成才开始下一镜' : '独立镜头按模型配置并发'" @click="batchGenerateVideos">
                  <Play :size="13" /> {{ sequentialVideo ? '顺序生视频' : '批量并发生视频' }}
                </button>
                <button v-else class="btn btn-sm danger" @click="stopBatchVideos"><Square :size="12" /> {{ videoBatch?.serial ? '停止顺序生成' : '停止批量' }}</button>
                <button class="btn btn-sm" :disabled="clearingShots || batchVideoRunning || batchKeyframeRunning || breaking || !activeEpisode.shots.length" @click="repairEpisodeReferences"><Link2 :size="13" /> 绑定本集参考图</button>
                <button class="btn btn-sm" @click="goStep('storyboard')">编辑分镜</button>
              </div>
            </div>

            <div class="stage-scroll">
              <DramaControls :project="activeDrama" :episode="activeEpisode" :hosts="hosts"
                :text="resolvedText" :image="resolvedImage" :video="resolvedVideo" @inspect-all="inspectAll" />
              <DramaBatchPanel :batch="keyframeBatch" title="批量首帧" @locate="locateBatchItem" />
              <DramaBatchPanel :batch="videoBatch" :title="videoBatch?.serial ? '顺序生视频' : '批量生视频'" @locate="locateBatchItem" />
              <div v-if="!activeEpisode.shots.length" class="inner-empty">
                <Video :size="28" />
                <strong>还没有分镜</strong>
                <p>先在「分镜拆解」步骤确认镜头，再回来生成视频。 <button class="btn btn-sm" @click="goStep('storyboard')">去分镜拆解</button></p>
              </div>
              <div v-else class="shot-list" :inert="clearingShots">
                <article v-for="(s, idx) in activeEpisode.shots" :key="s.id" :data-batch-owner="s.id" class="shot-card" :class="s.status">
                  <div class="sc-head">
                    <div class="sc-title-row">
                      <span class="shot-idx">#{{ idx + 1 }}</span>
                      <input v-model="s.title" class="sc-title-input" placeholder="镜头标题" />
                      <span class="pill">{{ s.shotSize }}</span>
                      <span class="pill">{{ s.cameraMove }}</span>
                      <label class="dur-chip">时长 <input v-model.number="s.duration" :disabled="batchVideoRunning || working(s)" type="number" min="3" max="30" /> s</label>
                      <select v-model="s.driveMode" :disabled="batchVideoRunning || working(s)" class="mode-sel" title="画面驱动方式">
                        <option value="reference">资产多图参考</option>
                        <option value="keyframe">先出首帧图 → I2V</option>
                        <option value="prev_frame" :disabled="idx === 0">上一镜尾帧接戏</option>
                      </select>
                    </div>

                  </div>

                  <div class="prod-row">
                    <span v-if="keyframeRecord(s.id)" class="shot-task-chip" :class="keyframeRecord(s.id).phase" :title="keyframeRecord(s.id).message">首帧 · {{ phaseLabels[keyframeRecord(s.id).phase] }} {{ keyframeRecord(s.id).host }}</span>
                    <span v-if="videoRecord(s.id)" class="shot-task-chip" :class="videoRecord(s.id).phase" :title="videoRecord(s.id).message">视频 · {{ phaseLabels[videoRecord(s.id).phase] }} {{ videoRecord(s.id).host }}</span>
                    <template v-if="s.pendingJob && !working(s) && !shotInBatch(s.id)">
                      <span class="old-task-note">旧任务仍有关联</span><button class="btn btn-xs" @click="prod.forget(s)">解除后可重试</button>
                    </template>
                    <span v-if="s.clipId != null">Clip {{ s.clipId }} · {{ s.startAt }}</span>
                    <button v-if="s.parts || (s.clipId != null && activeEpisode.shots[idx+1]?.clipId === s.clipId)"
                      :disabled="working(s) || !!s.pendingJob || batchVideoRunning || batchKeyframeRunning" class="btn btn-xs" @click="canEditTimeline(activeEpisode) && prod.group(s, idx)">
                      {{ s.parts ? '拆回原镜头' : '合并后续同组镜头' }}
                    </button>
                    <label v-for="a in characters" :key="a.id">{{ a.name }}
                      <select class="input sm" :value="s.looks?.[a.id] || ''" :disabled="working(s)||shotInBatch(s.id)||!!s.pendingJob" @change="setShotWardrobe(s,a,$event.target.value,idx)">
                        <option value="">自动 · {{ resolveShotLook(a,s).label }}</option><option :value="BASE_LOOK">基础造型</option>
                        <option v-for="v in a.looks" :key="v.name">{{ v.name }}</option>
                      </select>
                    </label>
                    <small v-if="s.wardrobeVideoStale || s.wardrobeFrameStale" class="sc-err">造型已变更，旧首帧/视频需重新生成</small>
                    <small v-if="s.lastWorkflow">最近选择 · {{ s.lastWorkflow }}</small>
                  </div>
                  <label v-if="s.driveMode !== 'reference'"><input type="checkbox" v-model="s.frameOnly" :disabled="batchVideoRunning || working(s)" /> 视频只传首尾帧（FL2VA），资产图仅用于生成首帧</label>
                  <div class="sc-field">指定参考图（按 Picture 顺序，资产 ID 绑定）
                    <input class="input sm" :disabled="batchVideoRunning || batchKeyframeRunning || working(s) || !!s.pendingJob" :value="(s.referenceImages || []).join('，')" @change="editReferenceLabels(s,$event.target.value)" />
                    <div v-for="(slot,i) in referenceSlots(s)" :key="i" class="prod-row">
                      <small>图{{ i+1 }}</small>
                      <span v-if="slot.asset">{{ slot.asset.name }}</span><small v-else class="sc-err">未匹配：{{ slot.label }}</small>
                      <select v-if="editingReference?.shotId===s.id && editingReference?.index===i" class="input sm" :value="slot.asset ? String(slot.asset.id) : ''" :disabled="batchVideoRunning || batchKeyframeRunning || working(s) || !!s.pendingJob" @change="chooseReferenceSlot(s,i,$event.target.value)">
                        <option value="" disabled>请选择真实资产</option>
                        <option v-for="a in activeDrama.assets" :key="a.id" :value="String(a.id)">{{ a.name }}{{ hasImage(a)?'':'（待生图）' }}</option>
                      </select>
                      <button class="btn btn-xs" :disabled="batchVideoRunning || batchKeyframeRunning || working(s) || !!s.pendingJob" @click="editingReference=editingReference?.shotId===s.id&&editingReference?.index===i?null:{shotId:s.id,index:i}">{{ slot.asset?'更换':'选择资产' }}</button>
                    </div>
                  </div>
                  <div class="sc-body">
                    <div class="sc-left">
                      <div class="sc-field">
                        <div class="sc-field-head">
                          <span>分镜首帧</span>
                          <button class="tiny-btn" :disabled="working(s)" @click="prod.compileFrame(s)">Skill 编译首帧</button>
                          <button class="tiny-btn" :disabled="shotBusyMap[`kf_${s.id}`] || shotInBatch(s.id) || !!s.pendingJob" @click="generateShotKeyframe(s, idx)">
                            <Loader2 v-if="shotBusyMap[`kf_${s.id}`]" :size="11" class="spin" />
                            <ImageIcon v-else :size="11" />
                            {{ (s.keyframeAssetId || s.keyframeSrc) ? '重绘首帧' : '生成首帧图' }}
                          </button>
                        </div>
                        <textarea v-model="s.keyframePrompt" rows="2" class="sc-textarea"></textarea>
                      </div>

                      <div class="sc-field">
                        <div class="sc-field-head">
                          <span>目标尾帧（可选）</span>
                          <button class="tiny-btn" :disabled="working(s)" @click="prod.compileFrame(s, true)">Skill 编译尾帧</button>
                          <button class="tiny-btn" :disabled="batchVideoRunning || working(s) || !!s.pendingJob || shotInBatch(s.id)" @click="prod.extraImage(s, 'targetFrame')">生成尾帧</button>
                        </div>
                        <textarea class="sc-textarea" v-model="s.endPrompt" rows="2" placeholder="描述动作结束时的静态画面"></textarea>
                        <div class="prod-row">
                          <button v-if="activeEpisode.shots[idx+1]?.keyframeAssetId || activeEpisode.shots[idx+1]?.keyframeSrc" class="tiny-btn" :disabled="batchVideoRunning || working(s)" @click="useNextFrame(s, idx)">用下一镜首帧</button>
                          <template v-if="s.targetFrame">
                            <img class="prod-thumb" :src="srcOf(s.targetFrame)" alt="目标尾帧" @click="openLightbox({kind:'image',src:srcOf(s.targetFrame)})" />
                            <button class="tiny-btn" :disabled="batchVideoRunning || working(s)" @click="s.targetFrame = null">移除目标尾帧</button>
                          </template>
                        </div>
                      </div>
                      <div class="sc-field">
                        <div class="sc-field-head">
                          <span>视频提示词（支持 @角色名 自动映射参考图）</span>
                          <button class="tiny-btn" :disabled="shotBusyMap[`opt_${s.id}`]" @click="optimizeShotPrompt(s, idx)">
                            <Loader2 v-if="shotBusyMap[`opt_${s.id}`]" :size="11" class="spin" />
                            <Wand2 v-else :size="11" />
                            Skill 优化提示词
                          </button>
                        </div>
                        <textarea v-model="s.videoPrompt" rows="3" class="sc-textarea"></textarea>
                      </div>

                      <div class="sc-refs-box">
                        <span class="sc-refs-label">本镜引用图（{{ getShotInputPreviews(s, idx).length }}）</span>
                        <div v-if="getShotInputPreviews(s, idx).length" class="sc-refs-strip">
                          <button
                            v-for="img in getShotInputPreviews(s, idx)"
                            :key="img.key"
                            type="button"
                            class="sc-ref-thumb"
                            :class="img.tone"
                            :title="`${img.title}（点击放大确认）`"
                            @click="openLightbox({ kind: 'image', src: img.src, prompt: img.title })"
                          >
                            <img :src="img.src" :alt="img.badge" />
                            <span>{{ img.badge }}</span>
                          </button>
                        </div>
                        <span v-else class="sc-refs-empty">
                          {{ s.driveMode === 'prev_frame' && idx > 0 ? '待上一镜生成并抽尾帧后显示；' : '' }}在提示词中写 <code>@角色名</code> 可自动关联资产定妆图
                        </span>
                      </div>

                      <div v-if="s.error" class="sc-err"><AlertCircle :size="13" /> {{ s.error }}</div>
                      <div v-if="s.progressText" class="sc-prog"><Loader2 :size="12" class="spin" /> {{ s.progressText }}</div>
                    </div>

                    <div class="sc-right">
                      <div class="sc-video-box">
                        <video v-if="s.videoUrl" :src="s.videoUrl" controls playsinline preload="metadata"></video>
                        <div v-else class="sc-video-empty">
                          <Video :size="22" />
                          <span>待生成视频</span>
                        </div>
                      </div>
                      <div v-if="(s.keyframeAssetId || s.keyframeSrc) || s.lastFrameUrl" class="sc-frames-row">
                        <div
                          v-if="s.keyframeAssetId || s.keyframeSrc"
                          class="sc-frame-card"
                          title="点击放大查看首帧图"
                          @click="openLightbox({ kind: 'image', src: srcOf({ assetId: s.keyframeAssetId, src: s.keyframeSrc }), prompt: `镜头 #${idx + 1} 首帧图：${s.keyframePrompt || ''}` })"
                        >
                          <img :src="srcOf({ assetId: s.keyframeAssetId, src: s.keyframeSrc })" alt="首帧图" />
                          <span>首帧图</span>
                        </div>
                        <div
                          v-if="s.lastFrameUrl"
                          class="sc-frame-card last"
                          title="点击放大确认抽取的尾帧（供下一镜接戏）"
                          @click="openLightbox({ kind: 'image', src: s.lastFrameUrl, prompt: `镜头 #${idx + 1} 抽取尾帧` })"
                        >
                          <img :src="s.lastFrameUrl" alt="抽取尾帧" />
                          <span><Link2 :size="9" /> 尾帧</span>
                          <button
                            type="button"
                            class="sc-frame-re"
                            title="重新抽取尾帧"
                            :disabled="batchVideoRunning || working(s)"
                            @click.stop="manualExtractLastFrame(s, idx)"
                          >
                            <Loader2 v-if="shotBusyMap[`ext_${s.id}`]" :size="10" class="spin" />
                            <RefreshCw v-else :size="10" />
                          </button>
                        </div>
                      </div>
                      <div v-if="s.videoUrl" class="prod-review">
                        <button class="btn btn-xs" :disabled="working(s)" title="将抽样画面和参考图发送至所选视觉模型" @click="prod.inspect(s)">五帧画面质检</button>
                        <template v-if="s.review">
                          <strong>{{ s.review.pass ? '抽检通过' : '建议重绘' }}</strong>
                          <p v-for="issue in s.review.issues" :key="issue">{{ issue }}</p>
                          <p>{{ s.review.hint }}</p>
                        </template>
                      </div>
                      <div class="sc-vid-actions">
                        <button class="btn btn-dark btn-xs full" :disabled="batchVideoRunning || sequentialVideoBusy || shotBusyMap[`vid_${s.id}`] || shotInBatch(s.id) || !!s.pendingJob" @click="generateShotVideo(s, idx)">
                          <Loader2 v-if="shotBusyMap[`vid_${s.id}`]" :size="12" class="spin" />
                          <Play v-else :size="12" />
                          {{ s.videoUrl ? '重新生成视频' : '生成本镜视频' }}
                        </button>
                        <button
                          v-if="s.videoUrl && !s.lastFrameUrl"
                          type="button"
                          class="btn btn-xs"
                          :disabled="batchVideoRunning || working(s)"
                          title="使用 FFmpeg 抽取本镜最后一帧"
                          @click="manualExtractLastFrame(s, idx)"
                        >
                          <Loader2 v-if="shotBusyMap[`ext_${s.id}`]" :size="11" class="spin" />
                          抽尾帧
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              </div>
            </div>
          </div>

          <!-- ==================== 06 拼接导出 ==================== -->
          <div v-else-if="activeEpisode.step === 'export'" class="stage-card">
            <div class="stage-head">
              <div class="sh-left">
                <span class="step-num">06</span>
                <h2>拼接导出</h2>
              </div>
              <div class="sh-right">
                <span class="ff-pill" :class="{ ok: state.server.ffmpeg }">FFmpeg {{ state.server.ffmpeg ? '就绪' : '未检测到' }}</span>
                <button class="btn btn-dark btn-sm" :disabled="exporting || !exportableShots.length" @click="doExportEpisode">
                  <Loader2 v-if="exporting" :size="13" class="spin" />
                  <Download v-else :size="13" />
                  {{ exporting ? '拼接中…' : `拼接导出 (${exportableShots.filter((s) => s.includeExport !== false).length} 段)` }}
                </button>
              </div>
            </div>

            <div class="export-layout">
              <div class="export-list">
                <h3>已出片镜头（勾选参与拼接）</h3>
                <div v-if="!exportableShots.length" class="inner-empty">
                  <Film :size="26" />
                  <strong>还没有可导出的分镜视频</strong>
                  <p>请先到「05 视频制作」生成至少 1 个镜头的视频。</p>
                </div>
                <div v-for="(s, i) in exportableShots" :key="s.id" class="exp-item">
                  <input v-model="s.includeExport" type="checkbox" />
                  <video :src="s.videoUrl" muted preload="metadata"></video>
                  <div class="exp-info">
                    <strong>#{{ i + 1 }} {{ s.title }}</strong>
                    <span>{{ s.duration }}s · {{ s.shotSize }}</span>
                  </div>
                  <button class="btn btn-xs" :disabled="exporting||i===0" @click="moveExportShot(i,-1)">上移</button><button class="btn btn-xs" :disabled="exporting||i===exportableShots.length-1" @click="moveExportShot(i,1)">下移</button>
                </div>
              </div>

              <div class="export-preview">
                <h3>整集成片预览</h3>
                <div v-if="activeEpisode.exportedUrl" class="exp-player">
                  <video :src="activeEpisode.exportedUrl" controls playsinline></video>
                  <div class="exp-actions">
                    <button class="btn btn-dark btn-sm" @click="downloadCurrent(activeEpisode.exportedUrl, `${activeDrama.title}-${activeEpisode.title}`)">
                      <Download :size="13" /> 下载成片
                    </button>
                    <button class="btn btn-sm" @click="sendExportToGallery"><Layers :size="13" /> 存到素材库</button>
                    <button class="btn btn-sm" @click="sendExportToCanvas"><Film :size="13" /> 发送到画布</button>
                  </div>
                </div>
                <div v-else class="inner-empty">
                  <Play :size="26" />
                  <strong>尚未导出成片</strong>
                  <p>点击右上角「拼接导出」，将由本机 FFmpeg 按 {{ activeDrama.aspect }} 画幅统一转码并无缝拼接。</p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 素材库选图弹窗 -->
    <div v-if="galleryPickerFor" class="modal-mask" @click.self="galleryPickerFor = null">
      <div class="modal-box">
        <div class="modal-head">
          <strong>为「{{ galleryPickerFor.name }}」选择参考图</strong>
          <button class="btn btn-xs" @click="galleryPickerFor = null">关闭</button>
        </div>
        <div class="modal-gallery">
          <button
            v-for="g in state.gallery.filter((x) => x.kind !== 'video')"
            :key="g.id"
            class="mg-item"
            @click="pickGalleryImage(g)"
          >
            <img :src="srcOf(g)" alt="" />
          </button>
          <div v-if="!state.gallery.filter((x) => x.kind !== 'video').length" class="inner-empty">素材库暂无图片</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.prod-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px; font-size:12px; }
.prod-row select { width:auto; max-width:180px; }
.prod-thumb { width:110px; max-height:90px; object-fit:contain; cursor:zoom-in; border-radius:6px; }
.prod-review { padding:8px; font-size:12px; overflow-wrap:anywhere; }
.prod-review strong { margin-left:8px; }
.drama-root { height: 100%; display: flex; flex-direction: column; overflow: hidden; background: var(--bg); color: var(--ink); }

/* 项目列表 */
.drama-projects { flex: 1; overflow-y: auto; padding: 24px 28px; max-width: 1200px; width: 100%; margin: 0 auto; }
.dp-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.dp-title { font-size: 22px; font-weight: 700; margin: 0 0 6px; }
.dp-sub { font-size: 13px; color: var(--muted); margin: 0; }
.dp-sub code { background: var(--panel-soft); padding: 1px 6px; border-radius: 5px; font-size: 12px; }
.dp-head-actions { display: flex; gap: 8px; flex-shrink: 0; }

.dp-create-card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 16px; margin-bottom: 20px; }
.dp-form-grid { display: grid; grid-template-columns: 2fr 1.4fr 1fr 0.9fr; gap: 12px; }
.dp-form-grid label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--muted); }
.dp-create-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }

.dp-empty { background: var(--panel); border: 1px dashed var(--line); border-radius: 16px; padding: 56px 24px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px; color: var(--muted); }
.dp-empty h3 { margin: 0; color: var(--ink); font-size: 16px; }
.dp-empty p { margin: 0 0 8px; font-size: 13px; max-width: 480px; }

.dp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; }
.dp-card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.dp-card-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.dp-card-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.dp-card-top h3 { margin: 0 0 6px; font-size: 15px; }
.dp-meta { display: flex; flex-wrap: wrap; gap: 6px; }
.pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--panel-soft); color: var(--ink-2); }
.pill-green { background: rgba(24, 160, 88, .12); color: #19824a; font-weight: 600; }
.dp-ep-list { display: flex; flex-direction: column; gap: 6px; }
.dp-ep-row { display: flex; align-items: center; gap: 6px; }
.dp-ep-btn { flex: 1; min-width: 0; display: flex; justify-content: space-between; align-items: center; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--bg); cursor: pointer; text-align: left; transition: .15s; }
.dp-ep-btn:hover { border-color: var(--accent-border); background: var(--panel-soft); }
.dp-ep-play { width: 32px; height: 32px; border-radius: 9px; border: 1px solid var(--line); background: var(--bg); color: #19824a; display: grid; place-items: center; cursor: pointer; flex-shrink: 0; transition: .15s; }
.dp-ep-play:hover { background: rgba(24, 160, 88, .12); border-color: rgba(24, 160, 88, .4); }
.ep-tag { font-size: 13px; font-weight: 600; color: var(--ink); }
.ep-info { font-size: 11.5px; color: var(--muted); }
.ep-info em { font-style: normal; }
.ep-info em.exported { color: #19824a; font-weight: 600; }
.dp-ep-add { align-self: flex-start; display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--muted); background: transparent; border: none; cursor: pointer; padding: 4px 6px; }
.dp-ep-add:hover { color: var(--ink); }

/* 项目全集中心 & FFmpeg 选集合并 */
.hub-view { max-width: 1280px; }
.hub-merge-bar {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; margin-bottom: 20px;
}
.hub-merge-left { flex: 1; min-width: 240px; }
.hub-merge-title { display: flex; align-items: center; gap: 7px; font-size: 14px; margin-bottom: 8px; }
.hub-merge-hint { margin: 0; font-size: 12px; color: var(--muted); }
.hub-order-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.hub-order-chip {
  display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600;
  padding: 3px 8px 3px 5px; border-radius: 999px;
  background: rgba(24, 160, 88, .1); border: 1px solid rgba(24, 160, 88, .3); color: #146c3d;
}
.hub-order-chip em {
  font-style: normal; width: 17px; height: 17px; border-radius: 50%;
  background: #18a058; color: #fff; font-size: 10px; display: grid; place-items: center;
}
.hub-order-chip button { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 13px; line-height: 1; padding: 0 2px; opacity: .7; }
.hub-order-chip button:hover { opacity: 1; }
.hub-merge-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }

.hub-section { margin-bottom: 24px; }
.hub-sec-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.hub-sec-head h2 { margin: 0; font-size: 15.5px; font-weight: 800; display: flex; align-items: center; gap: 8px; }

.hub-merged-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; }
.hub-merged-card { background: var(--panel); border: 1px solid rgba(24, 160, 88, .32); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; }
.hub-merged-video { width: 100%; max-height: 260px; background: #111; object-fit: contain; }
.hub-merged-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 7px; }
.hub-merged-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13.5px; }
.hub-merged-eps { font-size: 11.5px; color: var(--muted); line-height: 1.5; }
.hub-merged-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }

.hub-ep-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 13px; }
.hub-ep-card { background: var(--panel); border: 1px solid var(--line); border-radius: 13px; overflow: hidden; display: flex; flex-direction: column; transition: .15s; }
.hub-ep-card.selected { border-color: #18a058; box-shadow: 0 0 0 2px rgba(24, 160, 88, .15); }
.hub-ep-card.unexported { opacity: .78; }
.hub-ep-media { position: relative; aspect-ratio: 16 / 10; background: #161513; overflow: hidden; cursor: pointer; display: grid; place-items: center; }
.hub-ep-media video { width: 100%; height: 100%; object-fit: cover; }
.hub-ep-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; color: rgba(255,255,255,.5); font-size: 12px; }
.hub-ep-check {
  position: absolute; left: 8px; top: 8px; z-index: 2;
  display: inline-flex; align-items: center; gap: 5px;
  padding: 3px 8px; border-radius: 999px;
  background: rgba(15, 14, 12, .72); color: #fff; font-size: 11px; backdrop-filter: blur(6px); cursor: pointer;
}
.hub-ep-check input { accent-color: #18a058; margin: 0; }
.hub-ep-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 40px; height: 40px; border-radius: 50%;
  background: rgba(255,255,255,.88); color: #161513; display: grid; place-items: center; padding-left: 2px;
  opacity: .85; transition: .15s;
}
.hub-ep-media:hover .hub-ep-play { opacity: 1; transform: translate(-50%, -50%) scale(1.06); }
.hub-ep-dur { position: absolute; right: 8px; bottom: 8px; padding: 2px 7px; border-radius: 6px; background: rgba(0,0,0,.68); color: #fff; font-size: 11px; font-variant-numeric: tabular-nums; }
.hub-ep-body { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 6px; flex: 1; }
.hub-ep-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 13.5px; }
.hub-ep-sub { font-size: 11.5px; color: var(--muted); }
.hub-ep-actions { display: flex; align-items: center; gap: 5px; margin-top: auto; padding-top: 4px; }

/* 单集 6 步工作台 */
.ep-shell { flex: 1; display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.ep-topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--panel); flex-shrink: 0; flex-wrap: wrap; }
.ep-top-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.ep-back { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); font-size: 12.5px; cursor: pointer; }
.ep-back:hover { background: var(--panel-soft); }
.ep-title-block { display: flex; flex-direction: column; gap: 3px; }
.ep-title-row { display: flex; align-items: center; gap: 8px; font-size: 14px; }
.ep-badge-green { font-size: 11px; padding: 1px 8px; border-radius: 999px; background: rgba(34, 197, 94, .14); color: #15803d; font-weight: 600; }
.ep-sub-row { display: flex; align-items: center; gap: 8px; font-size: 11.5px; }
.ep-stage-pill { padding: 1px 8px; border-radius: 999px; background: rgba(34, 197, 94, .12); color: #166534; }
.ep-stat-pill { padding: 1px 6px; border-radius: 6px; background: rgba(234, 179, 8, .18); color: #854d0e; font-weight: 600; }
.ep-stat-text { color: var(--muted); }

.ep-model-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ep-model-slot { display: flex; align-items: center; gap: 6px; width: 205px; }
.ms-label { font-size: 12px; color: var(--muted); white-space: nowrap; }

.ep-body { flex: 1; display: flex; min-height: 0; overflow: hidden; }
.ep-rail { width: 196px; flex-shrink: 0; border-right: 1px solid var(--line); background: var(--panel); padding: 14px 10px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; }
.rail-group { display: flex; flex-direction: column; gap: 4px; }
.rail-g-head { display: flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 600; color: var(--muted); padding: 2px 8px 6px; }
.rail-g-head .dot, .ri-dot { width: 16px; height: 16px; border-radius: 999px; border: 1px solid var(--line); display: grid; place-items: center; color: transparent; flex-shrink: 0; }
.rail-g-head .dot.ok, .ri-dot.ok { border-color: #22c55e; background: rgba(34, 197, 94, .14); color: #16a34a; }
.rail-item { display: flex; align-items: center; gap: 9px; padding: 9px 10px; border-radius: 10px; border: none; background: transparent; color: var(--ink-2); font-size: 13px; cursor: pointer; text-align: left; transition: .14s; }
.rail-item:hover { background: var(--panel-soft); color: var(--ink); }
.rail-item.active { background: var(--panel-soft); color: var(--ink); font-weight: 600; box-shadow: inset 0 0 0 1px var(--line); }
.rail-item.active .ri-dot { background: var(--ink); border-color: var(--ink); color: var(--bg); }
.rail-item em { margin-left: auto; font-style: normal; font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--bg); color: var(--muted); }

.ep-main { flex: 1; min-width: 0; padding: 16px; overflow: hidden; display: flex; flex-direction: column; }
.stage-card { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
.stage-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.sh-left { display: flex; align-items: center; gap: 10px; }
.step-num { font-size: 12px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(34, 197, 94, .14); color: #15803d; }
.sh-left h2 { margin: 0; font-size: 15px; font-weight: 700; }
.sh-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.skill-select { max-width: 220px; }

.style-strip { display: flex; align-items: flex-end; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--bg); flex-wrap: wrap; }
.style-strip label { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--muted); }
.style-strip label.grow { flex: 1; min-width: 220px; }
.input.sm { height: 32px; font-size: 12.5px; padding: 0 9px; }
.input.sm.num { width: 70px; }

.script-editor { flex: 1; min-height: 0; width: 100%; border: none; outline: none; resize: none; padding: 18px 22px; font-size: 14.5px; line-height: 1.85; background: var(--panel); color: var(--ink); font-family: inherit; }
.stage-foot { display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; border-top: 1px solid var(--line); font-size: 12px; color: var(--muted); background: var(--bg); }
.foot-btns { display: flex; gap: 8px; }

.stage-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 16px; }
.inner-empty { padding: 48px 20px; text-align: center; color: var(--muted); display: flex; flex-direction: column; align-items: center; gap: 8px; }
.inner-empty strong { color: var(--ink); font-size: 14px; }
.inner-empty p { margin: 0; font-size: 12.5px; max-width: 440px; }

/* 03 资产卡片 */
.mini-tabs { display: flex; gap: 4px; margin-left: 8px; }
.mini-tabs button { border: 1px solid var(--line); background: var(--bg); color: var(--muted); border-radius: 8px; padding: 3px 9px; font-size: 12px; cursor: pointer; }
.mini-tabs button.active { background: var(--ink); color: var(--bg); border-color: var(--ink); }

.asset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
.asset-card { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; background: var(--bg); display: flex; flex-direction: column; }
.ac-thumb { position: relative; aspect-ratio: 4 / 3; background: var(--panel-soft); cursor: pointer; overflow: hidden; }
.ac-thumb img { width: 100%; height: 100%; object-fit: cover; }
.ac-placeholder { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; color: var(--muted); font-size: 12px; }
.ac-type { position: absolute; top: 8px; left: 8px; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(0, 0, 0, .62); color: #fff; }
.ac-body { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.ac-title-row { display: flex; align-items: center; gap: 6px; }
.ac-name-input { flex: 1; min-width: 0; height: 28px; border: 1px solid var(--line); border-radius: 7px; padding: 0 8px; font-size: 13px; font-weight: 600; background: var(--panel); color: var(--ink); }
.ac-type-sel { height: 28px; border: 1px solid var(--line); border-radius: 7px; font-size: 11.5px; background: var(--panel); color: var(--ink); }
.ac-prompt { width: 100%; border: 1px solid var(--line); border-radius: 8px; padding: 7px 8px; font-size: 12px; line-height: 1.5; resize: vertical; background: var(--panel); color: var(--ink); font-family: inherit; }
.ac-actions { display: flex; gap: 6px; flex-wrap: wrap; }

/* 04 分镜列表 */
.shot-list { display: flex; flex-direction: column; gap: 12px; }
.shot-card { border: 1px solid var(--line); border-radius: 12px; background: var(--bg); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.shot-card.running { border-color: var(--accent-border); }
.shot-card.failed { border-color: rgba(239, 68, 68, .45); }
.sc-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.sc-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; flex: 1; }
.shot-idx { font-size: 12px; font-weight: 700; padding: 2px 8px; border-radius: 6px; background: var(--ink); color: var(--bg); }
.sc-title-input { height: 28px; border: 1px solid var(--line); border-radius: 7px; padding: 0 8px; font-size: 13px; font-weight: 600; background: var(--panel); color: var(--ink); width: 150px; }
.dur-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--muted); background: var(--panel); border: 1px solid var(--line); border-radius: 7px; padding: 2px 7px; }
.dur-chip input { width: 36px; border: none; background: transparent; color: var(--ink); font-size: 12px; text-align: center; }
.mode-sel { height: 28px; border: 1px solid var(--line); border-radius: 7px; padding: 0 8px; font-size: 12px; background: var(--panel); color: var(--ink); }
.sc-head-btns { display: flex; gap: 4px; }

.sc-body { display: grid; grid-template-columns: 1fr 270px; gap: 14px; }
.sc-model-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 2px 0; }
.sc-model-slot { display: flex; align-items: center; gap: 6px; width: 230px; }
.sc-model-slot > span { font-size: 11px; color: var(--muted); white-space: nowrap; }
.ac-model-row { width: 100%; }
.sc-left { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.sc-field { display: flex; flex-direction: column; gap: 4px; }
.sc-field-head { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; color: var(--muted); }
.sc-textarea { width: 100%; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font-size: 12.5px; line-height: 1.55; background: var(--panel); color: var(--ink); font-family: inherit; resize: vertical; }
.tiny-btn { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); cursor: pointer; }
.tiny-btn:hover { background: var(--panel-soft); }
.sc-err { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #dc2626; background: rgba(239, 68, 68, .08); padding: 6px 10px; border-radius: 8px; }
.sc-prog { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--accent); }

.sc-right { display: flex; flex-direction: column; gap: 8px; }
.sc-refs-box { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 9px; border: 1px dashed var(--line); background: var(--panel); }
.sc-refs-label { font-size: 11px; font-weight: 600; color: var(--muted); }
.sc-refs-empty { font-size: 11px; color: var(--muted); }
.sc-refs-empty code { background: var(--panel-soft); padding: 0 4px; border-radius: 4px; }
.sc-refs-strip { display: flex; flex-wrap: wrap; gap: 8px; }
.sc-ref-thumb { position: relative; width: 68px; height: 68px; padding: 0; border-radius: 8px; overflow: hidden; border: 1.5px solid var(--line); background: var(--panel-soft); cursor: pointer; flex-shrink: 0; transition: transform .12s, border-color .12s; }
.sc-ref-thumb:hover { transform: translateY(-1px); border-color: var(--accent, #ff6a3d); }
.sc-ref-thumb.chain { border-color: #16a34a; }
.sc-ref-thumb.kf { border-color: #2563eb; }
.sc-ref-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.sc-ref-thumb span { position: absolute; left: 0; right: 0; bottom: 0; font-size: 9.5px; line-height: 1.3; padding: 2px 3px; background: rgba(0, 0, 0, .68); color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; }

.sc-frames-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); gap: 6px; }
.sc-frame-card { position: relative; height: 74px; border-radius: 8px; overflow: hidden; border: 1px solid var(--line); background: var(--panel-soft); cursor: pointer; }
.sc-frame-card.last { border-color: rgba(22, 163, 74, .55); }
.sc-frame-card img { width: 100%; height: 100%; object-fit: cover; display: block; }
.sc-frame-card > span { position: absolute; left: 5px; bottom: 5px; display: inline-flex; align-items: center; gap: 3px; font-size: 10px; padding: 1px 6px; border-radius: 4px; background: rgba(0, 0, 0, .68); color: #fff; }
.sc-frame-re { position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; border-radius: 999px; border: none; background: rgba(0, 0, 0, .6); color: #fff; display: grid; place-items: center; cursor: pointer; }
.sc-frame-re:hover { background: var(--accent, #ff6a3d); }
.sc-video-box { aspect-ratio: 16 / 10; border-radius: 9px; overflow: hidden; background: #0d0f14; border: 1px solid var(--line); display: flex; align-items: center; justify-content: center; }
.sc-video-box video { width: 100%; height: 100%; object-fit: contain; }
.sc-video-empty { display: flex; flex-direction: column; align-items: center; gap: 5px; color: #71717a; font-size: 12px; }
.sc-vid-actions { display: flex; align-items: center; gap: 6px; }
.chain-ok { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: #16a34a; white-space: nowrap; }
.chain-toggle { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); font-size: 12px; color: var(--ink); cursor: pointer; user-select: none; }
.chain-toggle input { accent-color: #16a34a; cursor: pointer; }

/* 05 导出 */
.ff-pill { font-size: 11.5px; padding: 3px 9px; border-radius: 999px; background: rgba(239, 68, 68, .12); color: #dc2626; }
.ff-pill.ok { background: rgba(34, 197, 94, .14); color: #15803d; }
.export-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: 320px 1fr; overflow: hidden; }
.export-list { border-right: 1px solid var(--line); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
.export-list h3, .export-preview h3 { margin: 0 0 8px; font-size: 13px; color: var(--muted); }
.exp-item { display: flex; align-items: center; gap: 10px; padding: 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); cursor: pointer; }
.exp-item video { width: 64px; height: 42px; object-fit: cover; border-radius: 6px; background: #000; }
.exp-info { display: flex; flex-direction: column; gap: 2px; font-size: 12.5px; }
.exp-info span { font-size: 11px; color: var(--muted); }
.export-preview { padding: 16px; overflow-y: auto; display: flex; flex-direction: column; }
.exp-player { display: flex; flex-direction: column; gap: 12px; max-width: 720px; }
.exp-player video { width: 100%; max-height: 460px; border-radius: 12px; background: #000; }
.exp-actions { display: flex; gap: 8px; flex-wrap: wrap; }

/* 通用按钮微调 */
.btn-xs { height: 28px; padding: 0 9px; font-size: 12px; }
.btn-xs.full { flex: 1; justify-content: center; }
.btn-accent { background: var(--accent, #ff6a3d); color: #fff; border-color: transparent; }
.btn.danger { color: #dc2626; border-color: rgba(239, 68, 68, .4); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

/* 素材库选图弹窗 */
.modal-mask { position: fixed; inset: 0; z-index: 300; background: rgba(0, 0, 0, .5); display: grid; place-items: center; padding: 20px; }
.modal-box { width: min(680px, 94vw); max-height: 80vh; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; display: flex; flex-direction: column; overflow: hidden; }
.modal-head { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--line); }
.modal-gallery { padding: 14px; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 10px; }
.mg-item { border: 1px solid var(--line); border-radius: 9px; overflow: hidden; aspect-ratio: 1; padding: 0; cursor: pointer; background: var(--bg); }
.mg-item img { width: 100%; height: 100%; object-fit: cover; }

@media (max-width: 960px) {
  .ep-rail { width: 148px; }
  .sc-body { grid-template-columns: 1fr; }
  .export-layout { grid-template-columns: 1fr; }
  .dp-form-grid { grid-template-columns: 1fr 1fr; }
}

.asset-task-badge{position:absolute;right:7px;bottom:7px;border-radius:5px;padding:4px 8px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600}
.batch-card-status{display:flex;flex-direction:column;gap:3px;border:1px solid var(--line);border-radius:6px;padding:5px 7px;margin-top:5px}
.batch-card-status small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--muted)}
.shot-task-chip{border-radius:5px;padding:4px 7px;font-size:11px;background:#fef3c7;color:#92400e}
.asset-task-badge.running,.asset-task-badge.saving,.shot-task-chip.running,.shot-task-chip.saving{background:#dbeafe;color:#1d4ed8}
.asset-task-badge.done,.shot-task-chip.done{background:#dcfce7;color:#166534}
.asset-task-badge.failed,.shot-task-chip.failed{background:#fee2e2;color:#b91c1c}
.asset-task-badge.skipped,.shot-task-chip.skipped{background:#ddd;color:#555}
.batch-card-status .running,.batch-card-status .saving{color:#2563eb}.batch-card-status .done{color:#15935d}.batch-card-status .failed{color:#dc2626}
.old-task-note{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:11px}

.wardrobe-panel{border:1px solid var(--line);padding:7px;border-radius:6px;display:flex;flex-direction:column;gap:6px}
.wardrobe-panel strong{font-size:12px}.wardrobe-refs{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.wardrobe-ref{border:1px dashed var(--line);border-radius:6px;padding:5px;display:flex;align-items:center;flex-direction:column;gap:3px;min-width:0}
.wardrobe-ref img{width:100%;height:78px;object-fit:contain;cursor:pointer}.wardrobe-ref span{font-size:11px;color:var(--muted);height:30px}

.production-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 16px;border-bottom:1px solid var(--line,#ddd);font-size:13px}
.source-outline label{width:100%}.source-outline pre{white-space:pre-wrap;max-height:180px;overflow:auto}
.scene-cards{display:grid;gap:12px;padding:12px}
.scene-card{border:1px solid var(--line,#ddd);border-radius:10px;padding:14px;min-width:0}
.scene-heading{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.scene-tags{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0;font-size:12px;opacity:.8}
.scene-card pre{font:inherit;font-size:13px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}
.asset-confirm{font-size:12px;display:flex;gap:5px;align-items:center}
.storyboard-table-wrap{overflow:auto;padding:12px;max-width:100%}
.storyboard-table{width:100%;min-width:920px;table-layout:fixed;border-collapse:collapse;font-size:12px}
.storyboard-table th,.storyboard-table td{border-bottom:1px solid var(--line,#ccc);padding:9px;vertical-align:top;text-align:left}
.storyboard-table th{position:sticky;top:0;background:var(--panel-soft,#eee);color:var(--ink,#333)}
.storyboard-table th:nth-child(1){width:7%}.storyboard-table th:nth-child(2){width:22%}.storyboard-table th:nth-child(3){width:29%}.storyboard-table th:nth-child(4){width:21%}.storyboard-table th:nth-child(5){width:14%}.storyboard-table th:nth-child(6){width:7%}
.production-summary select{width:auto;min-width:130px;max-width:300px}
.storyboard-table td input,.storyboard-table td textarea,.storyboard-table td select{width:100%;margin-bottom:4px;box-sizing:border-box}
.storyboard-table small{display:block;overflow-wrap:anywhere;margin:3px 0}
.storyboard-table td:last-child button{display:block;margin-bottom:4px}
</style>
