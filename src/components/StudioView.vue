<script setup>
import { computed, ref, reactive, onMounted, watch } from 'vue'
import {
  Sparkles, Loader2, LibraryBig, Wand2, Download, Trash2, RefreshCw, Maximize2, Plus, X, Check,
  Image as ImageIcon, Video, Film, Clock, RotateCcw, FolderPlus, ChevronDown, Play, SlidersHorizontal,
  Lightbulb, AlertCircle, Search, Copy, ArrowUpRight, Shuffle, PanelRightClose, PanelRightOpen, Eraser,
} from 'lucide-vue-next'
import {
  state, imageGroups, videoGroups, textGroups, findChannel, resolveChoice, srcOf, runImageGeneration, runVideoGeneration,
  enhancePromptText, planVideo, addHistoryToGallery, removeHistory, clearHistory, openLightbox,
  downloadCurrent, toast, addHistoryToCanvas, RATIOS, nowIso, registerAsset, toggleHistoryPanel, persistAll,
} from '../store.js'
import {
  COMFY_CHANNEL_ID, COMFY_ASPECT_OPTIONS, COMFY_SIZE_GROUPS, COMFY_SIZE_FLAT, COMFY_SAMPLERS, COMFY_SCHEDULERS, extractComfyStudioParams,
} from '../lib/comfyui.js'
import ModelPicker from './ModelPicker.vue'
import ReferenceUploader from './ReferenceUploader.vue'

const studio = state.studio
const tab = computed({
  get: () => state.studioTab,
  set: (v) => { state.studioTab = v; if (v === 'video') studio.mode = 'video'; else if (v === 'edit') studio.mode = 'edit'; else studio.mode = 'text' },
})
const isVideo = computed(() => tab.value === 'video')
const generating = ref(false)
const error = ref('')
const enhancing = ref(false)
const planning = ref(false)
const historySearch = ref('')
const historyType = ref('all')
const historyModel = ref('all')
const resultIds = ref([])
const videoEls = reactive({})

const imageChoice = computed({
  get: () => resolveChoice(imageGroups.value, { channelId: studio.imageChannelId, model: studio.imageModel }, state.settings.defaultImage),
  set: (v) => { studio.imageChannelId = v.channelId; studio.imageModel = v.model },
})
const videoChoice = computed({
  get: () => resolveChoice(videoGroups.value, { channelId: studio.vChannelId, model: studio.vModel }, state.settings.defaultVideo),
  set: (v) => { studio.vChannelId = v.channelId; studio.vModel = v.model },
})
const imageChannel = computed(() => findChannel(imageChoice.value.channelId))
const maxRefs = computed(() => Math.min(20, Number(imageChannel.value?.refLimit || state.settings.autoRefLimit || 5)))

const isComfy = computed(() => imageChoice.value.channelId === COMFY_CHANNEL_ID)
const activeComfyWorkflow = computed(() => {
  if (!isComfy.value) return null
  return state.settings.comfyui?.workflows?.find((w) => w.enabled !== false && (w.name === imageChoice.value.model || w.id === imageChoice.value.model)) || null
})
const comfyParams = reactive(extractComfyStudioParams(null))

function syncComfyParams() {
  Object.assign(comfyParams, extractComfyStudioParams(activeComfyWorkflow.value))
}
watch(() => [activeComfyWorkflow.value?.id, activeComfyWorkflow.value?.jsonText], syncComfyParams, { immediate: true })

const comfySamplerOptions = computed(() => {
  const cur = comfyParams.samplerName
  return cur && !COMFY_SAMPLERS.includes(cur) ? [cur, ...COMFY_SAMPLERS] : COMFY_SAMPLERS
})
const comfySchedulerOptions = computed(() => {
  const cur = comfyParams.scheduler
  return cur && !COMFY_SCHEDULERS.includes(cur) ? [cur, ...COMFY_SCHEDULERS] : COMFY_SCHEDULERS
})
function randomizeComfySeed() {
  comfyParams.seed = Math.floor(Math.random() * 900719925474000)
}
const comfySizeKey = computed({
  get: () => {
    const exact = COMFY_SIZE_FLAT.find((o) => o.megapixels === Number(comfyParams.megapixels) && (o.aspectRatio === comfyParams.aspectRatio || o.ratioId === comfyParams.aspectRatio))
    if (exact) return exact.key
    const byRatio = COMFY_SIZE_FLAT.find((o) => o.aspectRatio === comfyParams.aspectRatio || o.ratioId === comfyParams.aspectRatio)
    return byRatio ? byRatio.key : COMFY_SIZE_FLAT[0].key
  },
  set: (key) => {
    const opt = COMFY_SIZE_FLAT.find((o) => o.key === key)
    if (!opt) return
    comfyParams.aspectRatio = opt.aspectRatio
    comfyParams.megapixels = opt.megapixels
    comfyParams.width = opt.width
    comfyParams.height = opt.height
  },
})
const activeComfySizeOpt = computed(() => COMFY_SIZE_FLAT.find((o) => o.key === comfySizeKey.value) || COMFY_SIZE_FLAT[0])

const enhanceModelKey = computed({
  get: () => {
    const pe = state.settings.promptEnhance
    if (pe?.channelId && pe?.model && textGroups.value.some((g) => g.id === pe.channelId && g.models.includes(pe.model))) {
      return `${pe.channelId}::${pe.model}`
    }
    return '__local__'
  },
  set: (val) => {
    if (!val || val === '__local__') {
      state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId: '', model: '' }
      persistAll()
      return
    }
    const [channelId, ...rest] = String(val).split('::')
    const model = rest.join('::')
    state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId, model }
    persistAll()
  },
})

watch(() => studio.videoPrompt, () => { studio.videoPlan = null })
watch(() => [studio.vAspect, studio.seconds], () => { studio.videoPlan = null })

const allImageModels = computed(() => imageGroups.value.flatMap((g) => g.models.map((m) => ({ key: `${g.id}::${m}`, channelId: g.id, model: m, groupName: g.name }))))
const compareSelected = computed({
  get: () => studio.compareModels || [],
  set: (v) => { studio.compareModels = v },
})

const resultItems = computed(() => resultIds.value.map((id) => state.history.find((h) => h.id === id)).filter(Boolean))
const historyModels = computed(() => {
  const set = new Set(state.history.map((h) => h.model).filter(Boolean))
  return [...set]
})
const filteredHistory = computed(() => {
  const q = historySearch.value.trim().toLowerCase()
  return state.history.filter((h) => {
    if (historyType.value !== 'all' && h.kind !== historyType.value) return false
    if (historyModel.value !== 'all' && h.model !== historyModel.value) return false
    if (q && !(`${h.prompt} ${h.model}`.toLowerCase().includes(q))) return false
    return true
  })
})

function fmtTime(iso) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
}
function ratioLabel(r) { return RATIOS.find((x) => x.id === r)?.id || r || '1:1' }

function ratioBoxStyle(id) {
  const parts = String(id || '1:1').split(':').map(Number)
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { width: '11px', height: '11px' }
  const [w, h] = parts
  const max = 12
  if (w >= h) return { width: `${max}px`, height: `${Math.max(5, Math.round((h / w) * max))}px` }
  return { height: `${max}px`, width: `${Math.max(5, Math.round((w / h) * max))}px` }
}

const quickImagePrompts = [
  { label: '胶片人像', prompt: '午后金色阳光穿过咖啡馆落地窗，年轻女孩低头翻书，柯达 Portra 400 胶片质感，柔和景深，电影级布光' },
  { label: '赛博霓虹', prompt: '雨夜赛博朋克都市街道，霓虹招牌倒映在积水路面，雾气弥漫，广角电影构图，超高细节，8K 写实' },
  { label: '国风水墨', prompt: '云雾缭绕的江南山水古亭，一叶扁舟停泊岸边，宋代青绿山水与留白水墨结合，淡雅宣纸质感' },
  { label: '产品摄影', prompt: '极简磨砂玻璃香水瓶置于温润天然石材底座上，清晨柔和侧逆光，水珠微光，高级商业静物摄影' },
]
const quickVideoPrompts = [
  { label: '雨窗推镜', prompt: '镜头从雨滴滑落的复古木窗缓慢推近，室内暖黄台灯下橘猫安静打盹，胶片颗粒感，治愈慢节奏' },
  { label: '航拍日出', prompt: '无人机低空掠过金色云海与雪山山脊，晨光逐渐点亮山峰，宏大史诗级电影运镜，丝滑流畅' },
  { label: '霓虹穿行', prompt: '第一视角夜晚穿梭于东京繁华小巷，灯笼与霓虹光斑在镜头边缘流淌，浅景深，氛围感拉满' },
  { label: '微距绽放', prompt: '延时微距摄影，清晨沾满露珠的白茶花在柔和阳光下缓缓绽放，花瓣纹理清晰，自然呼吸感' },
]

function applyStarter(p) {
  if (isVideo.value) studio.videoPrompt = p.prompt
  else studio.prompt = p.prompt
  toast(`已填入「${p.label}」灵感提示词`, 'info', 1400)
}

function onPromptKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault()
    generate()
  }
}

async function onPromptPaste(e) {
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type?.startsWith('image/'))
  if (!files.length) return
  e.preventDefault()
  let added = 0
  for (const file of files) {
    if (studio.refs.length >= maxRefs.value) {
      toast(`参考图已达上限 ${maxRefs.value} 张`, 'info')
      break
    }
    try {
      const assetId = await registerAsset(file, { name: file.name || '剪贴板图片', mime: file.type })
      studio.refs.push({ id: `ref_${Date.now()}_${Math.random()}`, assetId, name: file.name || '剪贴板图片' })
      added++
    } catch { /* ignore */ }
  }
  if (added) {
    if (tab.value === 'text') tab.value = 'edit'
    toast(`已粘贴 ${added} 张参考图并切换到图生图`, 'success')
  }
}

function setAsReference(item) {
  if (!item || item.kind === 'video') return
  if (studio.refs.length >= maxRefs.value) { toast(`参考图已达上限 ${maxRefs.value} 张`, 'info'); return }
  studio.refs.push({ id: `ref_${Date.now()}_${Math.random()}`, assetId: item.assetId, src: item.src, name: item.prompt?.slice(0, 24) || '参考图' })
  tab.value = 'edit'
  toast('已设为参考图')
}
function restoreHistory(item) {
  if (item.kind === 'video') {
    tab.value = 'video'
    studio.videoPrompt = item.prompt
    studio.vAspect = item.ratio || '16:9'
    studio.vModel = item.model
    studio.vChannelId = state.settings.channels.find((c) => c.models?.includes(item.model) || c.videoModels?.includes(item.model))?.id || studio.vChannelId
    toast('已恢复视频提示词与设置', 'info')
    return
  }
  tab.value = 'text'
  studio.prompt = item.prompt
  studio.ratio = item.ratio || '1:1'
  if (imageGroups.value.some((g) => g.models.includes(item.model))) {
    const g = imageGroups.value.find((x) => x.models.includes(item.model))
    studio.imageChannelId = g.id; studio.imageModel = item.model
  }
  toast('已恢复提示词与参数', 'info')
}

async function doEnhance(target = 'image') {
  const current = target === 'video' ? studio.videoPrompt : studio.prompt
  if (!current.trim()) { toast('请先输入提示词', 'info'); return }
  enhancing.value = true
  try {
    const key = enhanceModelKey.value
    const override = key === '__local__'
      ? { channelId: '__local__', model: '' }
      : { channelId: key.split('::')[0], model: key.split('::').slice(1).join('::') }
    const res = await enhancePromptText(current, override)
    if (target === 'video') studio.videoPrompt = res.prompt
    else studio.prompt = res.prompt
    toast(`提示词已增强 · ${res.source}`, 'success')
  } catch (e) { toast(String(e.message || e), 'error') }
  finally { enhancing.value = false }
}

function doPlan() {
  if (!studio.videoPrompt.trim()) { toast('请先输入视频描述', 'info'); return }
  planning.value = true
  try {
    studio.videoPlan = planVideo(studio.videoPrompt, { seconds: studio.seconds, aspect: studio.vAspect })
    toast('导演规划已生成 · 本地规则', 'success')
  } catch (e) { toast(String(e.message || e), 'error') }
  finally { planning.value = false }
}

async function generate() {
  if (generating.value) return
  error.value = ''
  if (isVideo.value) return generateVideo()
  if (!studio.prompt.trim()) { error.value = '请先描述你想生成的画面'; toast('请先输入提示词', 'info'); return }
  if (tab.value === 'edit' && !studio.refs.length) { toast('图生图需要至少 1 张参考图', 'info'); return }
  generating.value = true
  const prevTab = tab.value
  try {
    if (studio.compare && compareSelected.value.length >= 2) {
      const chosen = compareSelected.value.map((k) => allImageModels.value.find((x) => x.key === k)).filter(Boolean)
      const settled = await Promise.allSettled(chosen.map((c) => runImageGeneration({
        prompt: studio.prompt, ratio: studio.ratio, quality: studio.quality, count: 1, detail: studio.detail,
        channelId: c.channelId, model: c.model, refs: prevTab === 'edit' ? [...studio.refs] : [], mode: prevTab === 'edit' ? 'edit' : 'text',
        source: 'studio', label: c.model,
      })))
      const items = settled.filter((s) => s.status === 'fulfilled').flatMap((s) => s.value)
      if (!items.length) throw new Error(settled.find((s) => s.status === 'rejected')?.reason?.message || '全部模型生成失败')
      resultIds.value = items.map((i) => i.id)
      const failed = settled.length - items.length
      toast(`多模型对比完成：${items.length} 张${failed ? `，${failed} 个模型失败` : ''}`, failed ? 'info' : 'success')
    } else {
      const ratioForRun = isComfy.value && comfyParams.hasAspectRatio
        ? (COMFY_ASPECT_OPTIONS.find((x) => x.value === comfyParams.aspectRatio)?.id || studio.ratio)
        : studio.ratio
      const items = await runImageGeneration({
        prompt: studio.prompt, ratio: ratioForRun, quality: studio.quality, count: Number(studio.count || 1), detail: studio.detail,
        channelId: imageChoice.value.channelId, model: imageChoice.value.model,
        refs: prevTab === 'edit' ? [...studio.refs] : [], mode: prevTab === 'edit' ? 'edit' : 'text', source: 'studio',
        comfyOverrides: isComfy.value ? { ...comfyParams } : null,
      })
      resultIds.value = items.map((i) => i.id)
    }
  } catch (e) {
    error.value = String(e.message || e)
    toast(error.value, 'error', 4200)
  } finally { generating.value = false }
}

async function generateVideo() {
  if (!studio.videoPrompt.trim()) { error.value = '请先描述你想生成的视频'; toast('请先输入视频描述', 'info'); return }
  let promptToSend = studio.videoPrompt
  if (studio.directorPlan) {
    const plan = studio.videoPlan && studio.videoPlan.sourcePrompt === undefined ? studio.videoPlan : (studio.videoPlan || planVideo(studio.videoPrompt, { seconds: studio.seconds, aspect: studio.vAspect }))
    if (plan && plan.prompt) promptToSend = plan.prompt
  }
  if (studio.videoMode === 'image' && !studio.firstFrame) { toast('图生视频需要先上传首帧', 'info'); return }
  if (studio.videoMode === 'keyframe' && (!studio.firstFrame || !studio.lastFrame)) { toast('首尾帧模式需要同时上传首帧和尾帧', 'info'); return }
  if (studio.videoMode === 'reference' && !studio.videoRefs.length) { toast('多参考图模式需要至少 1 张参考图', 'info'); return }
  generating.value = true
  error.value = ''
  try {
    const item = await runVideoGeneration({
      prompt: promptToSend, mode: studio.videoMode, channelId: videoChoice.value.channelId, model: videoChoice.value.model,
      seconds: studio.seconds, resolution: studio.vResolution, aspect: studio.vAspect,
      firstFrame: ['image', 'keyframe'].includes(studio.videoMode) ? studio.firstFrame : null,
      lastFrame: studio.videoMode === 'keyframe' ? studio.lastFrame : null,
      references: studio.videoMode === 'reference' ? [...studio.videoRefs] : [],
      source: 'studio', onProgress: (msg) => { state.ui.stageProgress = msg },
    })
    resultIds.value = [item.id]
    state.ui.stageProgress = ''
  } catch (e) {
    error.value = String(e.message || e)
    toast(error.value, 'error', 4800)
  } finally { generating.value = false }
}

function addAllResultsToGallery() {
  let n = 0
  for (const item of resultItems.value) {
    if (!state.gallery.some((g) => g.historyId === item.id)) { addHistoryToGallery(item); n++ }
  }
  if (!n) toast('本次结果已在素材库中', 'info')
}
function deleteResult(item) {
  removeHistory(item)
  resultIds.value = resultIds.value.filter((id) => id !== item.id)
}
function clearResults() { resultIds.value = [] }
function useResultAsPrompt(item) {
  if (item.kind === 'video') { tab.value = 'video'; studio.videoPrompt = item.prompt } else { tab.value = 'text'; studio.prompt = item.prompt }
}
function regenerate() {
  if (isVideo.value) { resultIds.value = []; generateVideo() } else generate()
}
async function copyPrompt(prompt) {
  try { await navigator.clipboard.writeText(prompt); toast('提示词已复制', 'info', 1400) } catch { toast('复制失败', 'error') }
}
function toggleCompare() {
  studio.compare = !studio.compare
  if (studio.compare && (!studio.compareModels || !studio.compareModels.length)) {
    const all = allImageModels.value
    const primary = all.find((x) => x.channelId === imageChoice.value.channelId && x.model === imageChoice.value.model)
    const list = []
    if (primary) list.push(primary.key)
    for (const x of all) { if (x.key !== primary?.key && list.length < 3) list.push(x.key) }
    studio.compareModels = list
  }
}
onMounted(() => {
  if (!videoGroups.value.length) studio.videoMode = 'text'
})
</script>

<template>
  <div class="studio">
    <!-- 左侧创作面板 -->
    <section class="studio-left">
      <div class="seg-tabs" role="tablist">
        <button :class="{ active: tab === 'text' }" @click="tab = 'text'"><ImageIcon :size="14" /> 文生图</button>
        <button :class="{ active: tab === 'edit' }" @click="tab = 'edit'"><Sparkles :size="14" /> 图生图</button>
        <button :class="{ active: tab === 'video' }" @click="tab = 'video'"><Film :size="14" /> 生视频</button>
      </div>

      <div class="left-scroll">
        <!-- 图片 -->
        <template v-if="!isVideo">
          <ReferenceUploader v-if="tab === 'edit'" v-model="studio.refs" :max="maxRefs" title="参考图片" hint="可多选、拖拽或粘贴；首张会作为主要参考，其余作为补充素材" />

          <div class="field-block">
            <div class="field-label">
              <span>画面描述</span>
              <span class="label-right">
                <button v-if="studio.prompt" class="clear-mini" title="清空提示词" @click="studio.prompt = ''"><Eraser :size="11" /> 清空</button>
                <small>{{ studio.prompt.length }}/2000</small>
              </span>
            </div>
            <div class="prompt-box">
              <textarea
                v-model="studio.prompt"
                class="textarea prompt-area"
                maxlength="2000"
                placeholder="描述你想要的画面，支持 Ctrl+Enter 快速生成，或直接粘贴图片作为参考图…"
                @keydown="onPromptKeydown"
                @paste="onPromptPaste"
              ></textarea>
            </div>
            <div class="prompt-tools">
              <button class="tool-chip" @click="state.ui.templateDrawer = true"><LibraryBig :size="13" /> 模板库</button>
              <div class="enhance-group">
                <select v-model="enhanceModelKey" class="enhance-select" title="选择用于提示词增强的文本模型">
                  <option value="__local__">本地润色</option>
                  <optgroup v-for="g in textGroups" :key="g.id" :label="g.name">
                    <option v-for="m in g.models" :key="`${g.id}::${m}`" :value="`${g.id}::${m}`">{{ m }}</option>
                  </optgroup>
                </select>
                <button class="tool-chip enhance-btn" :disabled="enhancing" @click="doEnhance('image')">
                  <Loader2 v-if="enhancing" :size="13" class="spin" /><Wand2 v-else :size="13" /> {{ enhancing ? '增强中…' : '智能增强' }}
                </button>
              </div>
            </div>
          </div>

          <!-- ComfyUI 专属参数面板 -->
          <template v-if="isComfy">
            <div v-if="comfyParams.hasNegativePrompt" class="field-block">
              <div class="field-label">
                <span>负向提示词</span>
                <button v-if="comfyParams.negativePrompt" class="clear-mini" @click="comfyParams.negativePrompt = ''"><Eraser :size="11" /> 清空</button>
              </div>
              <textarea v-model="comfyParams.negativePrompt" class="textarea comfy-neg" rows="2" placeholder="不想出现在画面里的元素（可选）…"></textarea>
            </div>

            <div v-if="comfyParams.hasAspectRatio" class="field-block">
              <div class="field-label">
                <span>尺寸与比例（ComfyUI）</span>
                <small>{{ activeComfySizeOpt.width }}×{{ activeComfySizeOpt.height }} · {{ activeComfySizeOpt.megapixels }}MP</small>
              </div>
              <select v-model="comfySizeKey" class="select comfy-size-select">
                <optgroup v-for="g in COMFY_SIZE_GROUPS" :key="g.mp" :label="g.title">
                  <option v-for="opt in g.options" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
                </optgroup>
              </select>
            </div>

            <div v-else-if="comfyParams.hasWH" class="field-block">
              <div class="field-label"><span>画布尺寸（px）</span><small>{{ comfyParams.width }} × {{ comfyParams.height }}</small></div>
              <select v-model="comfySizeKey" class="select comfy-size-select" style="margin-bottom: 7px">
                <optgroup v-for="g in COMFY_SIZE_GROUPS" :key="g.mp" :label="g.title">
                  <option v-for="opt in g.options" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
                </optgroup>
              </select>
              <div class="two-col">
                <label class="comfy-num-field"><span>宽度</span><input v-model.number="comfyParams.width" type="number" step="8" min="256" max="4096" class="input" /></label>
                <label class="comfy-num-field"><span>高度</span><input v-model.number="comfyParams.height" type="number" step="8" min="256" max="4096" class="input" /></label>
              </div>
            </div>

            <div class="field-block">
              <div class="field-label"><span>生成数量（Batch）</span></div>
              <div class="chip-row">
                <button v-for="n in 4" :key="n" class="chip chip-soft" :class="{ active: Number(studio.count) === n }" @click="studio.count = n">{{ n }} 张</button>
              </div>
            </div>

            <div v-if="comfyParams.hasSampler || comfyParams.hasSeed" class="comfy-params-card">
              <div class="comfy-params-head">
                <span>采样器参数</span>
                <div class="comfy-head-links">
                  <button class="tiny-link" @click="syncComfyParams(); toast('已恢复工作流默认参数', 'info', 1300)">恢复默认</button>
                  <button class="tiny-link" @click="state.view = 'settings'; state.ui.settingsTab = 'comfyui'">编辑工作流</button>
                </div>
              </div>

              <div v-if="comfyParams.hasSampler" class="comfy-num-grid">
                <label class="comfy-num-field">
                  <span>步数 Steps</span>
                  <input v-model.number="comfyParams.steps" type="number" min="1" max="150" class="input" />
                </label>
                <label class="comfy-num-field">
                  <span>CFG</span>
                  <input v-model.number="comfyParams.cfg" type="number" step="0.5" min="0" max="30" class="input" />
                </label>
                <label v-if="comfyParams.hasDenoise" class="comfy-num-field">
                  <span>降噪 Denoise</span>
                  <input v-model.number="comfyParams.denoise" type="number" step="0.05" min="0.05" max="1" class="input" />
                </label>
              </div>

              <div v-if="comfyParams.hasSampler" class="two-col" style="margin-top: 8px">
                <label class="comfy-num-field">
                  <span>采样器</span>
                  <select v-model="comfyParams.samplerName" class="select comfy-select">
                    <option v-for="s in comfySamplerOptions" :key="s" :value="s">{{ s }}</option>
                  </select>
                </label>
                <label class="comfy-num-field">
                  <span>调度器</span>
                  <select v-model="comfyParams.scheduler" class="select comfy-select">
                    <option v-for="s in comfySchedulerOptions" :key="s" :value="s">{{ s }}</option>
                  </select>
                </label>
              </div>

              <div v-if="comfyParams.hasSeed" class="comfy-seed-row">
                <div class="chip-row">
                  <button class="chip chip-soft" :class="{ active: comfyParams.seedMode === 'random' }" @click="comfyParams.seedMode = 'random'">随机种子</button>
                  <button class="chip chip-soft" :class="{ active: comfyParams.seedMode === 'fixed' }" @click="comfyParams.seedMode = 'fixed'">固定种子</button>
                </div>
                <div v-if="comfyParams.seedMode === 'fixed'" class="seed-input-wrap">
                  <input v-model.number="comfyParams.seed" type="number" class="input mono" placeholder="输入种子数值" />
                  <button class="icon-btn mini-icon-btn" title="随机一个种子" @click="randomizeComfySeed"><Shuffle :size="13" /></button>
                </div>
              </div>
            </div>
          </template>

          <!-- 常规模型参数面板 -->
          <template v-else>
            <div class="field-block">
              <div class="field-label"><span>尺寸比例</span><small>{{ studio.ratio }}</small></div>
              <div class="chip-grid">
                <button v-for="r in RATIOS.slice(0, 6)" :key="r.id" class="chip chip-soft ratio-chip" :class="{ active: studio.ratio === r.id }" @click="studio.ratio = r.id">
                  <span class="ratio-box" :style="ratioBoxStyle(r.id)"></span>{{ r.label }}
                </button>
              </div>
              <div class="chip-grid" style="margin-top: 7px">
                <button v-for="r in RATIOS.slice(6)" :key="r.id" class="chip chip-soft ratio-chip" :class="{ active: studio.ratio === r.id }" @click="studio.ratio = r.id">
                  <span class="ratio-box" :style="ratioBoxStyle(r.id)"></span>{{ r.label }}
                </button>
              </div>
            </div>

            <div class="two-col">
              <div class="field-block">
                <div class="field-label"><span>清晰度</span></div>
                <div class="chip-row">
                  <button v-for="q in [{id:'auto',l:'自动'},{id:'1k',l:'1K'},{id:'2k',l:'2K'},{id:'4k',l:'4K'}]" :key="q.id" class="chip chip-soft" :class="{ active: studio.quality === q.id }" @click="studio.quality = q.id">{{ q.l }}</button>
                </div>
              </div>
              <div class="field-block">
                <div class="field-label"><span>生成数量</span></div>
                <div class="chip-row">
                  <button v-for="n in 4" :key="n" class="chip chip-soft" :class="{ active: Number(studio.count) === n }" @click="studio.count = n">{{ n }} 张</button>
                </div>
              </div>
            </div>

            <div class="field-block">
              <div class="field-label"><span>细节与质感</span><small>透传参数由模型支持情况决定</small></div>
              <div class="chip-row">
                <button v-for="d in [{id:'auto',l:'自动'},{id:'standard',l:'标准'},{id:'high',l:'高清'}]" :key="d.id" class="chip chip-soft" :class="{ active: studio.detail === d.id }" @click="studio.detail = d.id">{{ d.l }}</button>
                <span class="model-kind">{{ imageChannel?.name || '未配置渠道' }}</span>
              </div>
            </div>
          </template>

          <div class="field-block">
            <div class="field-label"><span>渠道 / 模型</span><button class="tiny-link" @click="state.view = 'settings'">管理渠道</button></div>
            <ModelPicker v-model="imageChoice" :groups="imageGroups" />
          </div>

          <div class="compare-box">
            <button class="compare-toggle" @click="toggleCompare">
              <span class="check-box" :class="{ on: studio.compare }"><Check v-if="studio.compare" :size="11" /></span>
              <span>多模型对比</span>
              <small>同一提示词并排查看不同模型的结果</small>
            </button>
            <div v-if="studio.compare" class="compare-list">
              <label v-for="m in allImageModels.slice(0, 14)" :key="m.key" class="compare-item">
                <input v-model="studio.compareModels" type="checkbox" :value="m.key" />
                <span class="fake-check"><Check :size="10" /></span>
                <span class="compare-model">{{ m.model }}</span>
                <small>{{ m.groupName }}</small>
              </label>
              <div class="compare-note">已选 {{ compareSelected.length }} 个模型 · 每个模型出 1 张</div>
            </div>
          </div>
        </template>

        <!-- 视频 -->
        <template v-else>
          <div class="field-block">
            <div class="field-label"><span>生成模式</span></div>
            <div class="mode-chips">
              <button v-for="m in [{id:'text',l:'文生视频'},{id:'image',l:'图生视频'},{id:'keyframe',l:'首尾帧'},{id:'reference',l:'参考图'}]" :key="m.id" class="chip" :class="{ active: studio.videoMode === m.id }" @click="studio.videoMode = m.id">{{ m.l }}</button>
            </div>
          </div>
          <div v-if="studio.videoMode !== 'text'" class="field-block">
            <ReferenceUploader v-if="studio.videoMode === 'image'" :model-value="studio.firstFrame ? [studio.firstFrame] : []" :max="1" title="首帧图片" hint="将作为视频第一帧，镜头从这里开始运动" compact @update:model-value="studio.firstFrame = $event[0] || null" />
            <template v-else-if="studio.videoMode === 'keyframe'">
              <div class="frame-pair">
                <div class="frame-one">
                  <div class="field-label"><span>首帧</span></div>
                  <ReferenceUploader :model-value="studio.firstFrame ? [studio.firstFrame] : []" :max="1" compact @update:model-value="studio.firstFrame = $event[0] || null" />
                </div>
                <div class="frame-one">
                  <div class="field-label"><span>尾帧</span></div>
                  <ReferenceUploader :model-value="studio.lastFrame ? [studio.lastFrame] : []" :max="1" compact @update:model-value="studio.lastFrame = $event[0] || null" />
                </div>
              </div>
            </template>
            <ReferenceUploader v-else v-model="studio.videoRefs" :max="9" title="多参考图" hint="最多 9 张，可作为角色、风格与场景参考" />
          </div>
          <div class="field-block">
            <div class="field-label">
              <span>视频描述</span>
              <span class="label-right">
                <button v-if="studio.videoPrompt" class="clear-mini" title="清空描述" @click="studio.videoPrompt = ''"><Eraser :size="11" /> 清空</button>
                <small>{{ studio.videoPrompt.length }}/4000</small>
              </span>
            </div>
            <textarea
              v-model="studio.videoPrompt"
              class="textarea prompt-area video-prompt"
              maxlength="4000"
              placeholder="描述画面内容、主体动作、运镜与情绪，支持 Ctrl+Enter 快速生成…"
              @keydown="onPromptKeydown"
            ></textarea>
            <div class="prompt-tools">
              <button class="tool-chip" :disabled="planning" @click="doPlan"><Loader2 v-if="planning" :size="13" class="spin" /><Sparkles v-else :size="13" /> 预览导演规划</button>
              <div class="enhance-group">
                <select v-model="enhanceModelKey" class="enhance-select" title="选择用于提示词增强的文本模型">
                  <option value="__local__">本地润色</option>
                  <optgroup v-for="g in textGroups" :key="g.id" :label="g.name">
                    <option v-for="m in g.models" :key="`${g.id}::${m}`" :value="`${g.id}::${m}`">{{ m }}</option>
                  </optgroup>
                </select>
                <button class="tool-chip enhance-btn" :disabled="enhancing" @click="doEnhance('video')">
                  <Loader2 v-if="enhancing" :size="13" class="spin" /><Wand2 v-else :size="13" /> {{ enhancing ? '增强中…' : '智能增强' }}
                </button>
              </div>
              <label class="switch-inline"><input v-model="studio.directorPlan" type="checkbox" /><span class="switch"></span> 提交前先规划</label>
            </div>
            <div v-if="studio.videoPlan" class="plan-card">
              <div class="plan-head"><Sparkles :size="13" /> 导演规划 · {{ studio.videoPlan.source }}</div>
              <div class="plan-shots">
                <div v-for="s in studio.videoPlan.shots" :key="s.index" class="plan-shot">
                  <span class="shot-no">镜头 {{ s.index }}</span><span class="shot-dur">{{ s.duration }}s</span>
                  <p>{{ s.description }}</p>
                  <small>{{ s.camera }}</small>
                </div>
              </div>
            </div>
          </div>
          <div class="field-block">
            <div class="field-label"><span>画幅比例</span></div>
            <div class="chip-row">
              <button v-for="r in ['16:9','9:16','1:1','4:3','3:4']" :key="r" class="chip chip-soft" :class="{ active: studio.vAspect === r }" @click="studio.vAspect = r">{{ r }}</button>
            </div>
          </div>
          <div class="field-block">
            <div class="field-label"><span>分辨率</span></div>
            <div class="chip-row">
              <button v-for="r in ['480p','720p','1080p']" :key="r" class="chip chip-soft" :class="{ active: studio.vResolution === r }" @click="studio.vResolution = r">{{ r.toUpperCase() }}</button>
            </div>
          </div>
          <div class="field-block">
            <div class="field-label"><span>时长</span></div>
            <div class="chip-row">
              <button v-for="s in [5, 8, 10, 15]" :key="s" class="chip chip-soft" :class="{ active: Number(studio.seconds) === s }" @click="studio.seconds = s">{{ s }} 秒</button>
            </div>
          </div>
          <div class="field-block">
            <div class="field-label"><span>视频渠道 / 模型</span><button class="tiny-link" @click="state.view = 'settings'">管理视频模型</button></div>
            <ModelPicker v-model="videoChoice" :groups="videoGroups" placeholder="选择视频模型" />
          </div>
        </template>

        <div v-if="error" class="gen-error"><AlertCircle :size="15" /><span>{{ error }}</span></div>
      </div>

      <div class="left-bottom">
        <button class="generate-btn" :disabled="generating" @click="generate">
          <Loader2 v-if="generating" :size="17" class="spin" />
          <Sparkles v-else :size="16" />
          <span>{{ generating ? (isVideo ? '视频渲染中…' : '正在生成…') : (isVideo ? '开始生成视频' : (studio.compare ? `对比生成 · ${compareSelected.length} 个模型` : '开始生成')) }}</span>
          <kbd v-if="!generating" class="gen-kbd">⌘↵</kbd>
        </button>
        <div class="gen-foot">
          <span><i></i>{{ (isVideo ? videoChoice.model : imageChoice.model) ? '请求经本地服务转发' : '请先到设置配置模型渠道' }}</span>
          <span v-if="!isVideo && tab === 'edit'">{{ studio.refs.length }}/{{ maxRefs }} 参考图</span>
        </div>
      </div>
    </section>

    <!-- 中间结果 / 灵感 -->
    <section class="studio-stage">
      <div class="stage-scroll">
        <!-- 加载态 -->
        <div v-if="generating" class="stage-section">
          <div class="stage-head">
            <div><h2>{{ isVideo ? '正在生成视频' : '正在生成图片' }}</h2><p>{{ isVideo ? (state.ui.stageProgress || '视频渲染可能需要数分钟，可以先去逛逛素材库…') : (studio.compare ? `正在并行请求 ${compareSelected.length} 个模型…` : '正在把灵感变成画面…') }}</p></div>
            <span class="badge badge-accent"><Loader2 :size="12" class="spin" /> 生成中</span>
          </div>
          <div v-if="!isVideo" class="results-grid loading-grid">
            <div v-for="n in Math.min(4, studio.compare ? Math.max(2, compareSelected.length) : Number(studio.count || 1))" :key="n" class="result-card skeleton-card">
              <div class="skeleton-art"><div class="orb"></div><div class="shimmer"></div><Sparkles :size="26" class="sk-icon" /></div>
              <div class="skeleton-line"></div><div class="skeleton-line short"></div>
            </div>
          </div>
          <div v-else class="video-loading">
            <div class="film-frame"><div class="film-bars"></div><Film :size="36" /><span>导演正在安排镜头…</span></div>
            <p>上游渲染通常需要数分钟，本页会自动等待结果返回。</p>
          </div>
        </div>

        <!-- 结果 -->
        <div v-else-if="resultItems.length" class="stage-section">
          <div class="stage-head">
            <div>
              <h2>{{ isVideo ? '本次生成视频' : '本次生成' }} <span class="result-count">{{ resultItems.length }} 件</span></h2>
              <p>{{ isVideo ? '成片已保存到历史记录，可直接播放、下载或送往画布继续创作。' : '点击图片可全屏查看；每一张都已写入右侧历史记录。' }}</p>
            </div>
            <div class="head-actions">
              <button class="btn btn-sm" @click="addAllResultsToGallery"><FolderPlus :size="14" /> 全部加入素材库</button>
              <button class="btn btn-sm" @click="regenerate"><RefreshCw :size="14" /> 再来一组</button>
              <button class="icon-btn" title="收起结果" @click="clearResults"><X :size="16" /></button>
            </div>
          </div>
          <div v-if="!isVideo" class="results-grid" :class="{ 'one': resultItems.length === 1 }">
            <article v-for="item in resultItems" :key="item.id" class="result-card">
              <div class="result-art" @click="openLightbox(item, resultItems)">
                <img :src="srcOf(item)" alt="" />
                <div class="art-badges"><span class="badge">{{ item.model }}</span></div>
                <div class="art-actions">
                  <button title="全屏预览" @click.stop="openLightbox(item, resultItems)"><Maximize2 :size="15" /></button>
                  <button title="下载" @click.stop="downloadCurrent(srcOf(item), 'wanxiang-' + item.id)"><Download :size="15" /></button>
                  <button title="复制提示词" @click.stop="copyPrompt(item.prompt)"><Copy :size="15" /></button>
                  <button title="设为参考图" @click.stop="setAsReference(item)"><ImageIcon :size="15" /></button>
                  <button title="加入素材库" @click.stop="addHistoryToGallery(item)"><FolderPlus :size="15" /></button>
                  <button title="删除" @click.stop="deleteResult(item)"><Trash2 :size="15" /></button>
                </div>
              </div>
              <div class="result-meta">
                <p class="result-prompt">{{ item.prompt }}</p>
                <div class="result-tags">
                  <span>{{ ratioLabel(item.ratio) }}</span><span>{{ item.mode === 'edit' ? '图生图' : '文生图' }}</span>
                  <button class="meta-link" @click="useResultAsPrompt(item)">复用提示词</button>
                  <button class="meta-link" @click="addHistoryToCanvas(item)">加入画布</button>
                </div>
              </div>
            </article>
          </div>
          <div v-else class="video-results">
            <article v-for="item in resultItems" :key="item.id" class="video-result-card">
              <div class="video-frame">
                <video :src="srcOf(item)" controls playsinline preload="metadata"></video>
                <span class="video-badge"><Film :size="12" /> {{ item.duration || 5 }}s · {{ item.ratio }}</span>
              </div>
              <div class="video-info">
                <div>
                  <p>{{ item.prompt }}</p>
                  <div class="result-tags"><span>{{ item.model }}</span><span>{{ item.channelName }}</span></div>
                </div>
                <div class="video-actions">
                  <button class="btn btn-sm" @click="downloadCurrent(srcOf(item), 'wanxiang-video-' + item.id)"><Download :size="13" /> 下载</button>
                  <button class="btn btn-sm" @click="addHistoryToGallery(item)"><FolderPlus :size="13" /> 收藏</button>
                  <button class="btn btn-sm btn-dark" @click="addHistoryToCanvas(item)"><Plus :size="13" /> 加入画布</button>
                </div>
              </div>
            </article>
          </div>
        </div>

        <!-- 空状态 -->
        <div v-else class="stage-section stage-blank">
          <div class="blank-art"><Sparkles :size="28" /></div>
          <h2>{{ isVideo ? '写下你的第一个镜头' : '描述你的第一张画面' }}</h2>
          <p>{{ isVideo ? '在左侧输入主体动作、运镜与氛围，选择已配置的视频模型后开始生成。生成记录只会来自你的真实任务。' : '在左侧输入画面描述并选择已配置的图像模型，生成结果会自动出现在这里和历史记录中。支持直接 Ctrl+V 粘贴参考图。' }}</p>
          <div class="starter-wrap">
            <div class="starter-label">一键试试灵感提示词</div>
            <div class="starter-grid">
              <button
                v-for="p in (isVideo ? quickVideoPrompts : quickImagePrompts)"
                :key="p.label"
                class="starter-card"
                @click="applyStarter(p)"
              >
                <strong>{{ p.label }}</strong>
                <span>{{ p.prompt }}</span>
              </button>
            </div>
          </div>
          <div class="blank-actions">
            <button class="btn btn-dark" @click="state.ui.templateDrawer = true"><LibraryBig :size="14" /> 打开提示词模板库</button>
            <button class="btn" @click="state.view = 'settings'; state.ui.settingsTab = 'channels'"><SlidersHorizontal :size="14" /> 配置模型渠道</button>
          </div>
          <div v-if="isVideo" class="video-tip"><Lightbulb :size="15" /><div><strong>导演规划</strong><span>开启「提交前先规划」后，系统会先把一句话拆成镜头、运镜与时长，再发给视频模型；规划失败时自动回退到本地规则。</span></div></div>
        </div>
      </div>
    </section>

    <!-- 右侧历史 -->
    <aside v-if="!state.ui.historyCollapsed" class="history-panel">
      <div class="history-head">
        <div><h3>历史记录</h3><span>{{ filteredHistory.length }} / {{ state.history.length }}</span></div>
        <div class="history-head-right">
          <button class="tiny-link danger" :disabled="!state.history.length" @click="clearHistory(); clearResults()">清空</button>
          <button class="icon-btn mini-icon-btn" title="收起历史面板" @click="toggleHistoryPanel"><PanelRightClose :size="15" /></button>
        </div>
      </div>
      <div class="history-filters">
        <div class="search-box"><Search :size="14" /><input v-model="historySearch" placeholder="搜索提示词或模型…" /></div>
        <div class="filter-row">
          <select v-model="historyType" class="mini-select"><option value="all">全部类型</option><option value="image">图片</option><option value="video">视频</option></select>
          <select v-model="historyModel" class="mini-select"><option value="all">全部模型</option><option v-for="m in historyModels" :key="m" :value="m">{{ m }}</option></select>
        </div>
      </div>
      <div class="history-list">
        <div v-if="!filteredHistory.length" class="history-empty"><Clock :size="20" /><span>没有匹配的历史记录</span></div>
        <article v-for="item in filteredHistory" :key="item.id" class="history-card" :class="{ selected: resultIds.includes(item.id) }">
          <button class="h-thumb" @click="openLightbox(item, filteredHistory)">
            <video v-if="item.kind === 'video'" :src="srcOf(item)" muted preload="metadata"></video>
            <img v-else :src="srcOf(item)" alt="" loading="lazy" />
            <span v-if="item.kind === 'video'" class="h-video"><Play :size="13" fill="currentColor" /></span>
            <span class="h-kind">{{ item.kind === 'video' ? '视频' : (item.mode === 'edit' ? '图生图' : '文生图') }}</span>
          </button>
          <div class="h-body">
            <button class="h-prompt" @click="openLightbox(item, filteredHistory)">{{ item.prompt }}</button>
            <div class="h-meta">{{ item.kind === 'video' ? '视频' : (item.mode === 'edit' ? '图生图' : '文生图') }} · {{ item.model }} · {{ fmtTime(item.createdAt) }}</div>
            <div class="h-actions">
              <button @click="restoreHistory(item)"><RotateCcw :size="11" /> 恢复</button>
              <button @click="addHistoryToGallery(item)"><FolderPlus :size="11" /> 画廊</button>
              <button @click="addHistoryToCanvas(item)"><ArrowUpRight :size="11" /> 画布</button>
              <button class="danger" @click="deleteResult(item)"><Trash2 :size="11" /></button>
            </div>
          </div>
        </article>
      </div>
      <div class="history-foot"><span><Clock :size="12" /> 自动保存在本机，最多保留 300 条</span></div>
    </aside>
    <aside v-else class="history-rail">
      <button class="rail-expand" title="展开历史记录" @click="toggleHistoryPanel">
        <PanelRightOpen :size="16" />
        <span class="rail-text">历史</span>
        <span class="rail-count">{{ state.history.length }}</span>
      </button>
    </aside>
  </div>
</template>

<style scoped>
.studio { height: 100%; display: flex; gap: 14px; padding: 14px 16px 16px 16px; overflow: hidden; background: var(--bg-grad); }
.studio-left { width: 326px; flex-shrink: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 16px; display: flex; flex-direction: column; box-shadow: var(--shadow-sm); overflow: hidden; }
.seg-tabs { display: flex; gap: 4px; padding: 12px 12px 10px; border-bottom: 1px solid var(--line-soft); background: var(--panel); flex-shrink: 0; }
.seg-tabs button { flex: 1; height: 34px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; font-size: 12.5px; font-weight: 500; color: var(--muted); transition: .15s; }
.seg-tabs button:hover { color: var(--ink); background: var(--panel-hover); }
.seg-tabs button.active { background: var(--ink); color: var(--panel); font-weight: 600; box-shadow: 0 4px 10px rgba(0, 0, 0, .14); }
.left-scroll { flex: 1; overflow-y: auto; padding: 14px 14px 8px; display: flex; flex-direction: column; gap: 15px; }
.field-block { display: block; }
.label-right { display: inline-flex; align-items: center; gap: 8px; }
.clear-mini { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; color: var(--muted); padding: 1px 5px; border-radius: 5px; transition: .14s; }
.clear-mini:hover { background: var(--panel-hover); color: var(--ink); }
.prompt-box { position: relative; }
.prompt-area { min-height: 112px; resize: vertical; font-size: 13px; padding: 11px 12px; background: var(--panel-soft); line-height: 1.7; }
.video-prompt { min-height: 118px; }
.prompt-tools { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.enhance-group { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; }
.enhance-select {
  height: 29px; max-width: 122px; padding: 0 7px; border-radius: 99px;
  border: 1px solid var(--line); background: var(--panel-soft); color: var(--ink-2);
  font-size: 11px; outline: none; cursor: pointer; transition: .15s;
}
.enhance-select:hover, .enhance-select:focus { border-color: var(--accent-border); color: var(--ink); background: var(--panel); }
.tool-chip { display: inline-flex; align-items: center; gap: 5px; height: 29px; border: 1px solid var(--line); background: var(--panel); border-radius: 99px; padding: 0 11px; font-size: 11.5px; font-weight: 500; color: var(--ink-2); transition: .15s; }
.tool-chip:hover { border-color: var(--accent-border); color: var(--accent-deep); background: var(--accent-soft); }
.tool-chip:disabled { opacity: .6; }
.ratio-chip { gap: 6px; }
.ratio-box { display: inline-block; border: 1.5px solid currentColor; border-radius: 2px; opacity: .65; flex-shrink: 0; }
.ratio-chip.active .ratio-box { opacity: 1; }
.comfy-neg { min-height: 54px; font-size: 12px; padding: 8px 10px; background: var(--panel-soft); }
.comfy-size-select { height: 36px; padding: 0 10px; font-size: 12.5px; font-weight: 500; border-radius: 10px; }
.comfy-params-card { border: 1px solid var(--line); border-radius: 12px; padding: 10px 11px; background: var(--panel-soft); }
.comfy-params-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; font-size: 12px; font-weight: 700; color: var(--ink-2); }
.comfy-head-links { display: flex; align-items: center; gap: 8px; }
.comfy-num-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; }
.comfy-num-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.comfy-num-field span { font-size: 10.5px; color: var(--muted); font-weight: 600; }
.comfy-num-field .input, .comfy-select { height: 32px; padding: 0 8px; font-size: 12px; border-radius: 8px; }
.comfy-seed-row { display: flex; flex-direction: column; gap: 7px; margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--line); }
.seed-input-wrap { display: flex; align-items: center; gap: 5px; }
.seed-input-wrap .input { height: 30px; padding: 0 8px; font-size: 11.5px; border-radius: 8px; }
.chip-grid { display: flex; flex-wrap: wrap; gap: 6px; }
.chip-grid .chip { height: 29px; padding: 0 9px; font-size: 11.5px; }
.chip-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.chip-row .chip { height: 29px; padding: 0 10px; font-size: 11.5px; }
.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.two-col .chip-row .chip { padding: 0 8px; }
.model-kind { margin-left: auto; font-size: 10px; color: var(--muted-2); background: #f7f5f1; border-radius: 5px; padding: 2px 6px; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tiny-link { font-size: 11px; color: var(--accent-deep); font-weight: 500; }
.tiny-link:hover { text-decoration: underline; }
.tiny-link.danger { color: var(--muted); }
.tiny-link.danger:hover { color: var(--red); }
.tiny-link:disabled { opacity: .4; }
.compare-box { border: 1px solid var(--line); border-radius: 11px; padding: 10px 11px; background: var(--panel-soft); }
.compare-toggle { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; font-size: 12.5px; font-weight: 600; color: var(--ink-2); }
.compare-toggle small { font-weight: 400; font-size: 10.5px; color: var(--muted-2); margin-left: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.check-box { width: 17px; height: 17px; border: 1.5px solid var(--line-strong); border-radius: 5px; display: grid; place-items: center; background: var(--panel); flex-shrink: 0; transition: .15s; }
.check-box.on { background: var(--ink); border-color: var(--ink); color: var(--panel); }
.compare-list { margin-top: 10px; display: grid; grid-template-columns: 1fr 1fr; gap: 5px 10px; }
.compare-item { display: flex; align-items: center; gap: 5px; font-size: 11px; cursor: pointer; min-width: 0; }
.compare-item input { display: none; }
.fake-check { width: 14px; height: 14px; border: 1px solid var(--line-strong); border-radius: 4px; display: grid; place-items: center; color: transparent; background: var(--panel); flex-shrink: 0; }
.compare-item input:checked + .fake-check { background: var(--ink); border-color: var(--ink); color: var(--panel); }
.compare-model { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.compare-item small { color: var(--muted-2); font-size: 9.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: none; }
.compare-note { grid-column: 1 / -1; font-size: 10.5px; color: var(--muted); margin-top: 3px; }
.mode-chips { display: flex; gap: 5px; flex-wrap: wrap; }
.frame-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.frame-one { min-width: 0; }
.switch-inline { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--ink-2); cursor: pointer; }
.switch-inline input { display: none; }
.switch { width: 28px; height: 16px; border-radius: 99px; background: #ddd7cd; position: relative; transition: .18s; flex-shrink: 0; }
.switch::after { content: ''; position: absolute; width: 12px; height: 12px; border-radius: 50%; background: #fff; top: 2px; left: 2px; transition: .18s; box-shadow: 0 1px 3px rgba(0,0,0,.2); }
.switch-inline input:checked + .switch { background: var(--ink); }
.switch-inline input:checked + .switch::after { left: 14px; }
.plan-card { margin-top: 10px; border: 1px solid #ffe0d2; background: #fff8f4; border-radius: 10px; padding: 9px 10px; }
.plan-head { display: flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: var(--accent-deep); margin-bottom: 7px; }
.plan-shots { display: flex; flex-direction: column; gap: 5px; }
.plan-shot { font-size: 10.5px; color: var(--ink-2); background: rgba(255,255,255,.72); border-radius: 7px; padding: 6px 8px; }
.shot-no { font-weight: 700; color: var(--ink); margin-right: 5px; }
.shot-dur { color: var(--muted); }
.plan-shot p { margin: 2px 0; line-height: 1.45; }
.plan-shot small { color: var(--muted); font-size: 10px; }
.gen-error { display: flex; gap: 7px; align-items: flex-start; font-size: 11.5px; color: #b33136; background: #fff1f1; border: 1px solid #ffd7d8; border-radius: 9px; padding: 8px 10px; line-height: 1.5; }
.left-bottom { padding: 10px 14px 12px; border-top: 1px solid var(--line-soft); background: var(--panel); flex-shrink: 0; }
.generate-btn { width: 100%; height: 43px; border-radius: 12px; background: linear-gradient(135deg, #ff7a45, #ff5430); color: #fff; font-weight: 600; font-size: 13.5px; display: flex; align-items: center; justify-content: center; gap: 7px; box-shadow: 0 7px 20px rgba(255, 92, 48, .28); transition: all .16s ease; }
.generate-btn:hover:not(:disabled) { transform: translateY(-1px); filter: brightness(1.04); box-shadow: 0 10px 24px rgba(255, 92, 48, .36); }
.generate-btn:active:not(:disabled) { transform: scale(.985); }
.generate-btn:disabled { opacity: .72; }
.gen-kbd { font-family: var(--sans); font-size: 10px; font-weight: 600; background: rgba(255,255,255,.18); border: 1px solid rgba(255,255,255,.24); border-radius: 5px; padding: 1px 5px; margin-left: 2px; }
.gen-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 7px; font-size: 10px; color: var(--muted-2); gap: 8px; }
.gen-foot span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gen-foot i { width: 5px; height: 5px; border-radius: 50%; background: var(--green); display: inline-block; }

/* stage */
.studio-stage { flex: 1; min-width: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow: hidden; display: flex; }
.stage-scroll { flex: 1; overflow-y: auto; padding: 22px 22px 26px; }
.stage-section { max-width: 1040px; margin: 0 auto; }
.stage-blank { min-height: 68vh; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 26px 20px; }
.blank-art { width: 64px; height: 64px; border-radius: 20px; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 14px; }
.stage-blank h2 { margin: 0; font-size: 21px; font-weight: 800; letter-spacing: -.02em; }
.stage-blank > p { margin: 8px auto 18px; max-width: 490px; font-size: 12.5px; line-height: 1.75; color: var(--muted); }
.starter-wrap { width: min(640px, 100%); margin-bottom: 18px; text-align: left; }
.starter-label { font-size: 11px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .05em; margin-bottom: 8px; text-align: center; }
.starter-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.starter-card {
  display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: 12px;
  border: 1px solid var(--line); background: var(--panel-soft); text-align: left;
  transition: all .16s ease;
}
.starter-card:hover { border-color: var(--accent-border); background: var(--accent-soft); transform: translateY(-1px); }
.starter-card strong { font-size: 12px; font-weight: 700; color: var(--ink); }
.starter-card span { font-size: 11px; color: var(--muted); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.blank-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.stage-blank .video-tip { max-width: 560px; text-align: left; margin-top: 22px; }
.stage-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 17px; }
.stage-head h2 { margin: 0; font-size: 19px; font-weight: 800; letter-spacing: -.02em; }
.stage-head p { margin: 5px 0 0; color: var(--muted); font-size: 12px; max-width: 560px; line-height: 1.55; }
.result-count { font-size: 11px; font-weight: 600; background: #f2efea; color: var(--muted); border-radius: 99px; padding: 2px 8px; margin-left: 5px; vertical-align: middle; }
.head-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }
.inspo-grid { display: grid; grid-template-columns: 1.08fr 0.85fr 1fr; grid-auto-rows: 146px; gap: 11px; }
.inspo-card { position: relative; border-radius: 13px; overflow: hidden; background: #ebe7e1; text-align: left; isolation: isolate; }
.inspo-card.wide { grid-column: span 2; }
.inspo-card.tall { grid-row: span 2; }
.inspo-card.square { grid-column: span 1; }
.inspo-card img { width: 100%; height: 100%; object-fit: cover; transition: transform .5s cubic-bezier(.2,.8,.2,1); }
.inspo-card:hover img { transform: scale(1.055); }
.inspo-shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0) 42%, rgba(0,0,0,.72) 100%); opacity: .9; transition: .2s; }
.inspo-card:hover .inspo-shade { opacity: 1; }
.inspo-text { position: absolute; left: 13px; right: 13px; bottom: 11px; color: #fff; display: flex; flex-direction: column; gap: 2px; }
.inspo-text strong { font-size: 14px; font-weight: 700; letter-spacing: -.01em; text-shadow: 0 1px 8px rgba(0,0,0,.3); }
.inspo-text span { font-size: 10.5px; opacity: .82; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.inspo-cta { position: absolute; top: 10px; right: 10px; background: rgba(255,255,255,.92); color: var(--ink); border-radius: 99px; padding: 4px 9px; font-size: 10.5px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; opacity: 0; transform: translateY(-3px); transition: .18s; backdrop-filter: blur(6px); }
.inspo-card:hover .inspo-cta, .vinspo-card:hover .inspo-cta { opacity: 1; transform: translateY(0); }
.inspo-cta.static { position: static; opacity: 1; transform: none; width: fit-content; margin-top: 7px; background: #fff4ee; color: var(--accent-deep); }
.inspo-footer { display: flex; flex-direction: column; align-items: center; gap: 7px; margin-top: 16px; }
.inspo-footer span { font-size: 10.5px; color: var(--muted-2); }

.video-results { display: flex; flex-direction: column; gap: 16px; }
.video-result-card { border: 1px solid var(--line); border-radius: 15px; overflow: hidden; background: #fff; box-shadow: var(--shadow-sm); }
.video-frame { position: relative; background: #0e0d0c; display: flex; justify-content: center; }
.video-frame video { width: 100%; max-height: 520px; object-fit: contain; background: #0e0d0c; }
.video-badge { position: absolute; left: 12px; top: 12px; background: rgba(0,0,0,.62); color: #fff; backdrop-filter: blur(8px); border-radius: 99px; padding: 4px 9px; font-size: 11px; display: inline-flex; gap: 4px; align-items: center; }
.video-info { padding: 14px 16px; display: flex; gap: 14px; align-items: center; justify-content: space-between; }
.video-info p { margin: 0 0 6px; font-size: 13px; line-height: 1.6; color: var(--ink-2); }
.video-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }

.results-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.results-grid.one { grid-template-columns: minmax(0, 620px); }
.result-card { border-radius: 14px; overflow: hidden; background: var(--panel); border: 1px solid var(--line); box-shadow: var(--shadow-sm); min-width: 0; transition: .2s; }
.result-card:hover { box-shadow: var(--shadow); border-color: var(--line-strong); }
.result-art { position: relative; background: var(--panel-soft); overflow: hidden; cursor: zoom-in; }
.result-art img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; transition: transform .45s ease; }
.result-card:hover .result-art img { transform: scale(1.02); }
.art-badges { position: absolute; left: 10px; top: 10px; display: flex; gap: 5px; flex-wrap: wrap; }
.art-badges .badge { background: rgba(255,255,255,.9); backdrop-filter: blur(8px); color: var(--ink); box-shadow: 0 2px 6px rgba(0,0,0,.08); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.art-actions { position: absolute; right: 10px; bottom: 10px; display: flex; gap: 5px; opacity: 0; transform: translateY(5px); transition: .18s; }
.result-art:hover .art-actions { opacity: 1; transform: translateY(0); }
.art-actions button { width: 32px; height: 32px; border-radius: 9px; background: rgba(255,255,255,.94); color: var(--ink); display: grid; place-items: center; backdrop-filter: blur(8px); box-shadow: 0 3px 10px rgba(0,0,0,.14); transition: .15s; }
.art-actions button:hover { background: #fff; transform: translateY(-1px); }
.result-meta { padding: 10px 12px 11px; }
.result-prompt { margin: 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 34px; }
.result-tags { display: flex; align-items: center; gap: 7px; margin-top: 7px; font-size: 10.5px; color: var(--muted-2); flex-wrap: wrap; }
.result-tags > span + span::before { content: '·'; margin-right: 7px; color: #d2ccc3; }
.meta-link { font-size: 10.5px; color: var(--ink-2); font-weight: 500; margin-left: auto; }
.meta-link + .meta-link { margin-left: 0; }
.meta-link:hover { color: var(--accent-deep); }

.skeleton-card { padding-bottom: 0; }
.skeleton-art { position: relative; aspect-ratio: 4 / 3; background: linear-gradient(135deg, #f1ede7, #e8e2d9); overflow: hidden; display: grid; place-items: center; color: #d6cec3; }
.skeleton-art .orb { position: absolute; width: 55%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle at 35% 30%, #ffe6cf, #ffbe8e 55%, transparent 72%); filter: blur(8px); opacity: .7; animation: float 3s ease-in-out infinite alternate; }
.skeleton-art .shimmer { position: absolute; inset: 0; background: linear-gradient(100deg, transparent 20%, rgba(255,255,255,.55) 50%, transparent 80%); transform: translateX(-100%); animation: shimmer 1.6s infinite; }
.sk-icon { position: relative; color: #c4aa93; opacity: .8; }
@keyframes shimmer { to { transform: translateX(100%); } }
@keyframes float { from { transform: translateY(-6px) scale(.98); } to { transform: translateY(6px) scale(1.04); } }
.skeleton-line { height: 10px; border-radius: 6px; background: #f1ede8; margin: 12px 13px 0; }
.skeleton-line.short { width: 42%; margin-bottom: 14px; }
.video-loading { border: 1px solid var(--line); border-radius: 15px; padding: 28px; display: flex; flex-direction: column; align-items: center; background: #fbfaf8; }
.film-frame { width: min(100%, 540px); aspect-ratio: 16/9; border-radius: 13px; background: linear-gradient(135deg, #1d1a17, #2d2823); color: rgba(255,255,255,.75); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; position: relative; overflow: hidden; margin-bottom: 14px; }
.film-bars { position: absolute; left: 0; right: 0; top: 14px; height: 6px; background: repeating-linear-gradient(90deg, rgba(255,255,255,.16) 0 10px, transparent 10px 18px); }
.film-frame span { font-size: 12px; }
.video-loading p { margin: 0; color: var(--muted); font-size: 11.5px; }

.video-inspo-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 13px; }
.vinspo-card { text-align: left; border: 1px solid var(--line); border-radius: 14px; overflow: hidden; background: #fff; transition: .2s; box-shadow: var(--shadow-sm); }
.vinspo-card:hover { box-shadow: var(--shadow); transform: translateY(-2px); }
.vinspo-art { position: relative; aspect-ratio: 16/9; overflow: hidden; background: #1a1714; }
.vinspo-art img, .vinspo-art video { width: 100%; height: 100%; object-fit: cover; transition: transform .5s; }
.vinspo-card:hover .vinspo-art img, .vinspo-card:hover .vinspo-art video { transform: scale(1.04); }
.play-bubble { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 44px; height: 44px; border-radius: 50%; background: rgba(255,255,255,.9); color: var(--ink); display: grid; place-items: center; padding-left: 2px; box-shadow: 0 6px 20px rgba(0,0,0,.25); }
.vinspo-dur { position: absolute; right: 10px; bottom: 10px; background: rgba(0,0,0,.6); color: #fff; border-radius: 6px; padding: 2px 7px; font-size: 10.5px; font-variant-numeric: tabular-nums; }
.vinspo-info { padding: 11px 13px 13px; }
.vinspo-info strong { font-size: 13.5px; }
.vinspo-info p { margin: 4px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.video-tip { display: flex; gap: 9px; margin-top: 16px; padding: 11px 13px; border-radius: 12px; background: #fff8f3; border: 1px solid #ffe4d5; color: #a45a3c; }
.video-tip strong { display: block; font-size: 12px; margin-bottom: 2px; color: #8c472d; }
.video-tip span { font-size: 11px; line-height: 1.55; }

/* history */
.history-panel { width: 268px; flex-shrink: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 16px; display: flex; flex-direction: column; overflow: hidden; box-shadow: var(--shadow-sm); }
.history-head { display: flex; align-items: center; justify-content: space-between; padding: 13px 12px 10px 14px; }
.history-head h3 { margin: 0; font-size: 14px; font-weight: 800; letter-spacing: -.01em; display: inline; }
.history-head span { font-size: 10.5px; color: var(--muted-2); margin-left: 6px; }
.history-head-right { display: inline-flex; align-items: center; gap: 4px; }
.mini-icon-btn { width: 28px; height: 28px; border-radius: 7px; }
.history-rail { width: 42px; flex-shrink: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; align-items: center; padding: 10px 0; }
.rail-expand { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 6px; border-radius: 10px; color: var(--ink-2); transition: .15s; }
.rail-expand:hover { background: var(--panel-hover); color: var(--ink); }
.rail-text { writing-mode: vertical-rl; font-size: 11.5px; font-weight: 600; letter-spacing: .12em; }
.rail-count { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 99px; background: var(--panel-hover); color: var(--muted); }
.history-filters { padding: 0 12px 10px; display: flex; flex-direction: column; gap: 7px; border-bottom: 1px solid var(--line-soft); }
.search-box { display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 9px; background: var(--panel-soft); border: 1px solid transparent; border-radius: 9px; color: var(--muted-2); transition: .15s; }
.search-box:focus-within { border-color: var(--accent-border); background: var(--panel); }
.search-box input { border: 0; background: transparent; outline: none; width: 100%; font-size: 11.5px; color: var(--ink); }
.filter-row { display: flex; gap: 5px; }
.mini-select { flex: 1; min-width: 0; height: 28px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); font-size: 10.5px; padding: 0 5px; color: var(--ink-2); outline: none; }
.history-list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 5px; }
.history-empty { display: flex; flex-direction: column; align-items: center; gap: 7px; padding: 36px 10px; color: var(--muted-2); font-size: 11.5px; }
.history-card { display: flex; gap: 8px; padding: 7px; border-radius: 11px; border: 1px solid transparent; transition: .15s; }
.history-card:hover { background: var(--panel-soft); }
.history-card.selected { background: var(--accent-soft); border-color: var(--accent-border); }
.h-thumb { width: 54px; height: 54px; border-radius: 9px; overflow: hidden; position: relative; flex-shrink: 0; background: var(--panel-soft); }
.h-thumb img, .h-thumb video { width: 100%; height: 100%; object-fit: cover; }
.h-video { position: absolute; inset: 0; display: grid; place-items: center; background: rgba(0,0,0,.25); color: #fff; }
.h-kind { position: absolute; left: 2px; bottom: 2px; font-size: 8px; font-weight: 600; color: #fff; background: rgba(0,0,0,.55); border-radius: 3px; padding: 0 3px; line-height: 13px; backdrop-filter: blur(4px); }
.h-body { min-width: 0; flex: 1; display: flex; flex-direction: column; }
.h-prompt { font-size: 11.5px; color: var(--ink-2); line-height: 1.45; text-align: left; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 33px; }
.h-prompt:hover { color: var(--ink); }
.h-meta { font-size: 9.5px; color: var(--muted-2); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.h-actions { display: flex; align-items: center; gap: 3px; margin-top: 4px; opacity: .35; transition: .15s; }
.history-card:hover .h-actions, .history-card.selected .h-actions { opacity: 1; }
.h-actions button { display: inline-flex; align-items: center; gap: 2px; font-size: 9.5px; color: var(--muted); padding: 2px 4px; border-radius: 5px; transition: .15s; }
.h-actions button:hover { background: var(--panel-hover); color: var(--ink); }
.h-actions button.danger { margin-left: auto; }
.h-actions button.danger:hover { color: var(--red); background: rgba(229, 72, 77, .12); }
.history-foot { padding: 9px 12px; border-top: 1px solid var(--line-soft); font-size: 10px; color: var(--muted-2); display: flex; align-items: center; }
.history-foot span { display: inline-flex; align-items: center; gap: 5px; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }

@media (max-width: 1260px) {
  .history-panel { width: 236px; }
  .studio-left { width: 306px; }
  .studio { gap: 10px; padding: 10px; }
}
@media (max-width: 1080px) {
  .history-panel, .history-rail { display: none; }
}
@media (max-width: 760px) {
  .starter-grid { grid-template-columns: 1fr; }
  .studio { flex-direction: column; overflow-y: auto; height: 100%; }
  .studio-left { width: 100%; flex-shrink: 0; }
  .studio-stage { flex: 1; min-height: 520px; }
  .inspo-grid { grid-template-columns: 1fr 1fr; grid-auto-rows: 132px; }
  .inspo-card.tall { grid-row: span 1; }
  .video-inspo-grid, .results-grid { grid-template-columns: 1fr; }
  .video-info { flex-direction: column; align-items: flex-start; }
  .stage-head { flex-direction: column; }
}
</style>
