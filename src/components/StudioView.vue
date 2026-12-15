<script setup>
import { computed, ref, reactive, onMounted, watch } from 'vue'
import {
  Sparkles, Loader2, LibraryBig, Wand2, Download, Trash2, RefreshCw, Maximize2, Plus, X, Check,
  Image as ImageIcon, Video, Film, Clock, RotateCcw, FolderPlus, ChevronDown, Play, SlidersHorizontal,
  Lightbulb, AlertCircle, Search, Copy, ArrowUpRight, Shuffle,
} from 'lucide-vue-next'
import {
  state, imageGroups, videoGroups, resolveChoice, srcOf, runImageGeneration, runVideoGeneration,
  enhancePromptText, planVideo, addHistoryToGallery, removeHistory, clearHistory, openLightbox,
  downloadCurrent, toast, addHistoryToCanvas, RATIOS, nowIso,
} from '../store.js'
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
const imageChannel = computed(() => state.settings.channels.find((c) => c.id === imageChoice.value.channelId))
const maxRefs = computed(() => Math.min(20, Number(imageChannel.value?.refLimit || state.settings.autoRefLimit || 5)))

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

async function doEnhance() {
  if (!studio.prompt.trim()) { toast('请先输入提示词', 'info'); return }
  enhancing.value = true
  try {
    const res = await enhancePromptText(studio.prompt)
    studio.prompt = res.prompt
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
      const items = await runImageGeneration({
        prompt: studio.prompt, ratio: studio.ratio, quality: studio.quality, count: Number(studio.count || 1), detail: studio.detail,
        channelId: imageChoice.value.channelId, model: imageChoice.value.model,
        refs: prevTab === 'edit' ? [...studio.refs] : [], mode: prevTab === 'edit' ? 'edit' : 'text', source: 'studio',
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
            <div class="field-label"><span>画面描述</span><small>{{ studio.prompt.length }}/2000</small></div>
            <div class="prompt-box">
              <textarea v-model="studio.prompt" class="textarea prompt-area" maxlength="2000" placeholder="描述你想要的画面，例如：一只戴着宇航员头盔的橘猫，在月球上举起望远镜，水彩风格，柔和光线…"></textarea>
            </div>
            <div class="prompt-tools">
              <button class="tool-chip" @click="state.ui.templateDrawer = true"><LibraryBig :size="13" /> 模板库</button>
              <button class="tool-chip" :disabled="enhancing" @click="doEnhance">
                <Loader2 v-if="enhancing" :size="13" class="spin" /><Wand2 v-else :size="13" /> {{ enhancing ? '增强中…' : '智能增强' }}
              </button>
            </div>
          </div>

          <div class="field-block">
            <div class="field-label"><span>尺寸比例</span><small>{{ studio.ratio }}</small></div>
            <div class="chip-grid">
              <button v-for="r in RATIOS.slice(0, 6)" :key="r.id" class="chip chip-soft" :class="{ active: studio.ratio === r.id }" @click="studio.ratio = r.id">{{ r.label }}</button>
            </div>
            <div class="chip-grid" style="margin-top: 7px">
              <button v-for="r in RATIOS.slice(6)" :key="r.id" class="chip chip-soft" :class="{ active: studio.ratio === r.id }" @click="studio.ratio = r.id">{{ r.label }}</button>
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
            <div class="field-label"><span>视频描述</span><small>{{ studio.videoPrompt.length }}/4000</small></div>
            <textarea v-model="studio.videoPrompt" class="textarea prompt-area video-prompt" maxlength="4000" placeholder="描述画面内容、主体动作、运镜与情绪，例如：镜头从窗外的雨缓慢推近到橘猫的侧脸，雨滴滑落，暖色胶片光影…"></textarea>
            <div class="prompt-tools">
              <button class="tool-chip" :disabled="planning" @click="doPlan"><Loader2 v-if="planning" :size="13" class="spin" /><Sparkles v-else :size="13" /> 预览导演规划</button>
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
          {{ generating ? (isVideo ? '视频渲染中…' : '正在生成…') : (isVideo ? '开始生成视频' : (studio.compare ? `对比生成 · ${compareSelected.length} 个模型` : '开始生成')) }}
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
              <div class="result-art" @click="openLightbox(item)">
                <img :src="srcOf(item)" alt="" />
                <div class="art-badges"><span class="badge">{{ item.model }}</span></div>
                <div class="art-actions">
                  <button title="全屏预览" @click.stop="openLightbox(item)"><Maximize2 :size="15" /></button>
                  <button title="下载" @click.stop="downloadCurrent(srcOf(item), 'wanxiang-' + item.id)"><Download :size="15" /></button>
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
          <p>{{ isVideo ? '在左侧输入主体动作、运镜与氛围，选择已配置的视频模型后开始生成。生成记录只会来自你的真实任务。' : '在左侧输入画面描述并选择已配置的图像模型，生成结果会自动出现在这里和历史记录中。需要灵感时，可以从模板库挑选提示词。' }}</p>
          <div class="blank-actions">
            <button class="btn btn-dark" @click="state.ui.templateDrawer = true"><LibraryBig :size="14" /> 打开提示词模板库</button>
            <button class="btn" @click="state.view = 'settings'; state.ui.settingsTab = 'channels'"><SlidersHorizontal :size="14" /> 配置模型渠道</button>
          </div>
          <div v-if="isVideo" class="video-tip"><Lightbulb :size="15" /><div><strong>导演规划</strong><span>开启「提交前先规划」后，系统会先把一句话拆成镜头、运镜与时长，再发给视频模型；规划失败时自动回退到本地规则。</span></div></div>
        </div>
      </div>
    </section>

    <!-- 右侧历史 -->
    <aside class="history-panel">
      <div class="history-head">
        <div><h3>历史记录</h3><span>{{ filteredHistory.length }} / {{ state.history.length }}</span></div>
        <button class="tiny-link danger" :disabled="!state.history.length" @click="clearHistory(); clearResults()">清空</button>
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
          <button class="h-thumb" @click="openLightbox(item)">
            <video v-if="item.kind === 'video'" :src="srcOf(item)" muted preload="metadata"></video>
            <img v-else :src="srcOf(item)" alt="" loading="lazy" />
            <span v-if="item.kind === 'video'" class="h-video"><Play :size="13" fill="currentColor" /></span>
            <span class="h-kind">{{ item.kind === 'video' ? '视频' : (item.mode === 'edit' ? '图生图' : '文生图') }}</span>
          </button>
          <div class="h-body">
            <button class="h-prompt" @click="openLightbox(item)">{{ item.prompt }}</button>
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
  </div>
</template>

<style scoped>
.studio { height: 100%; display: flex; gap: 14px; padding: 14px 16px 16px 16px; overflow: hidden; background: linear-gradient(180deg, #f7f6f3 0%, #f5f3ef 100%); }
.studio-left { width: 326px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; display: flex; flex-direction: column; box-shadow: var(--shadow-sm); overflow: hidden; }
.seg-tabs { display: flex; gap: 4px; padding: 12px 12px 10px; border-bottom: 1px solid #f2efea; background: #fff; flex-shrink: 0; }
.seg-tabs button { flex: 1; height: 34px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; font-size: 12.5px; font-weight: 500; color: var(--muted); transition: .15s; }
.seg-tabs button:hover { color: var(--ink); background: #f8f6f3; }
.seg-tabs button.active { background: #171614; color: #fff; font-weight: 600; box-shadow: 0 4px 10px rgba(20,18,15,.14); }
.left-scroll { flex: 1; overflow-y: auto; padding: 14px 14px 8px; display: flex; flex-direction: column; gap: 15px; }
.field-block { display: block; }
.prompt-box { position: relative; }
.prompt-area { min-height: 112px; resize: vertical; font-size: 13px; padding: 11px 12px; background: #fcfbfa; line-height: 1.7; }
.video-prompt { min-height: 118px; }
.prompt-tools { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.tool-chip { display: inline-flex; align-items: center; gap: 5px; height: 29px; border: 1px solid var(--line); background: #fff; border-radius: 99px; padding: 0 11px; font-size: 11.5px; font-weight: 500; color: var(--ink-2); transition: .15s; }
.tool-chip:hover { border-color: #ffc0a8; color: var(--accent-deep); background: #fff8f4; }
.tool-chip:disabled { opacity: .6; }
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
.compare-box { border: 1px solid var(--line); border-radius: 11px; padding: 10px 11px; background: #fcfbf9; }
.compare-toggle { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; font-size: 12.5px; font-weight: 600; color: var(--ink-2); }
.compare-toggle small { font-weight: 400; font-size: 10.5px; color: var(--muted-2); margin-left: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.check-box { width: 17px; height: 17px; border: 1.5px solid #d4cec4; border-radius: 5px; display: grid; place-items: center; background: #fff; flex-shrink: 0; transition: .15s; }
.check-box.on { background: var(--ink); border-color: var(--ink); color: #fff; }
.compare-list { margin-top: 10px; display: grid; grid-template-columns: 1fr 1fr; gap: 5px 10px; }
.compare-item { display: flex; align-items: center; gap: 5px; font-size: 11px; cursor: pointer; min-width: 0; }
.compare-item input { display: none; }
.fake-check { width: 14px; height: 14px; border: 1px solid #d3cdc3; border-radius: 4px; display: grid; place-items: center; color: transparent; background: #fff; flex-shrink: 0; }
.compare-item input:checked + .fake-check { background: var(--ink); border-color: var(--ink); color: #fff; }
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
.left-bottom { padding: 10px 14px 12px; border-top: 1px solid #f2efea; background: #fff; flex-shrink: 0; }
.generate-btn { width: 100%; height: 43px; border-radius: 12px; background: linear-gradient(135deg, #24221f, #11100e); color: #fff; font-weight: 600; font-size: 13.5px; display: flex; align-items: center; justify-content: center; gap: 7px; box-shadow: 0 7px 18px rgba(20, 18, 15, .2); transition: .16s; }
.generate-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 9px 22px rgba(20,18,15,.24); }
.generate-btn:disabled { opacity: .72; }
.gen-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 7px; font-size: 10px; color: var(--muted-2); gap: 8px; }
.gen-foot span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gen-foot i { width: 5px; height: 5px; border-radius: 50%; background: #26b45f; display: inline-block; }

/* stage */
.studio-stage { flex: 1; min-width: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow: hidden; display: flex; }
.stage-scroll { flex: 1; overflow-y: auto; padding: 22px 22px 26px; }
.stage-section { max-width: 1040px; margin: 0 auto; }
.stage-blank { min-height: 68vh; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 30px 20px; }
.blank-art { width: 68px; height: 68px; border-radius: 20px; background: linear-gradient(135deg, #fff1e6, #ffe1d0); color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 14px; }
.stage-blank h2 { margin: 0; font-size: 21px; font-weight: 800; letter-spacing: -.02em; }
.stage-blank > p { margin: 8px auto 18px; max-width: 480px; font-size: 12.5px; line-height: 1.75; color: var(--muted); }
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
.result-card { border-radius: 14px; overflow: hidden; background: #fff; border: 1px solid var(--line); box-shadow: var(--shadow-sm); min-width: 0; transition: .2s; }
.result-card:hover { box-shadow: var(--shadow); border-color: #e1dbd2; }
.result-art { position: relative; background: #f2eee9; overflow: hidden; cursor: zoom-in; }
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
.history-panel { width: 268px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; display: flex; flex-direction: column; overflow: hidden; box-shadow: var(--shadow-sm); }
.history-head { display: flex; align-items: center; justify-content: space-between; padding: 15px 14px 10px; }
.history-head h3 { margin: 0; font-size: 14px; font-weight: 800; letter-spacing: -.01em; display: inline; }
.history-head span { font-size: 10.5px; color: var(--muted-2); margin-left: 6px; }
.history-filters { padding: 0 12px 10px; display: flex; flex-direction: column; gap: 7px; border-bottom: 1px solid #f3f0eb; }
.search-box { display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 9px; background: #f8f6f3; border-radius: 9px; color: var(--muted-2); }
.search-box input { border: 0; background: transparent; outline: none; width: 100%; font-size: 11.5px; color: var(--ink); }
.filter-row { display: flex; gap: 5px; }
.mini-select { flex: 1; min-width: 0; height: 28px; border: 1px solid var(--line); border-radius: 8px; background: #fff; font-size: 10.5px; padding: 0 5px; color: var(--ink-2); outline: none; }
.history-list { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 5px; }
.history-empty { display: flex; flex-direction: column; align-items: center; gap: 7px; padding: 36px 10px; color: var(--muted-2); font-size: 11.5px; }
.history-card { display: flex; gap: 8px; padding: 7px; border-radius: 11px; border: 1px solid transparent; transition: .15s; }
.history-card:hover { background: #faf8f5; }
.history-card.selected { background: #fff8f4; border-color: #ffdccd; }
.h-thumb { width: 54px; height: 54px; border-radius: 9px; overflow: hidden; position: relative; flex-shrink: 0; background: #efebe5; }
.h-thumb img, .h-thumb video { width: 100%; height: 100%; object-fit: cover; }
.h-video { position: absolute; inset: 0; display: grid; place-items: center; background: rgba(0,0,0,.25); color: #fff; }
.h-kind { position: absolute; left: 2px; bottom: 2px; font-size: 8px; font-weight: 600; color: #fff; background: rgba(0,0,0,.55); border-radius: 3px; padding: 0 3px; line-height: 13px; backdrop-filter: blur(4px); }
.h-body { min-width: 0; flex: 1; display: flex; flex-direction: column; }
.h-prompt { font-size: 11.5px; color: var(--ink-2); line-height: 1.45; text-align: left; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 33px; }
.h-prompt:hover { color: var(--ink); }
.h-meta { font-size: 9.5px; color: var(--muted-2); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.h-actions { display: flex; align-items: center; gap: 3px; margin-top: 4px; opacity: .25; transition: .15s; }
.history-card:hover .h-actions, .history-card.selected .h-actions { opacity: 1; }
.h-actions button { display: inline-flex; align-items: center; gap: 2px; font-size: 9.5px; color: var(--muted); padding: 2px 4px; border-radius: 5px; transition: .15s; }
.h-actions button:hover { background: #f1ede8; color: var(--ink); }
.h-actions button.danger { margin-left: auto; }
.h-actions button.danger:hover { color: var(--red); background: #fdeeee; }
.history-foot { padding: 9px 12px; border-top: 1px solid #f3f0eb; font-size: 10px; color: var(--muted-2); display: flex; align-items: center; }
.history-foot span { display: inline-flex; align-items: center; gap: 5px; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }

@media (max-width: 1260px) {
  .history-panel { width: 236px; }
  .studio-left { width: 306px; }
  .studio { gap: 10px; padding: 10px; }
}
@media (max-width: 1080px) {
  .history-panel { display: none; }
}
@media (max-width: 760px) {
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
