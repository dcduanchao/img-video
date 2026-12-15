<script setup>
import { computed, reactive, ref, watch } from 'vue'
import {
  Shirt, Sparkles, Upload, X, Check, Loader2, ChevronRight, User, Layers, Accessibility,
  RefreshCw, Download, FolderPlus, ArrowUpRight, Wand2, Eye, AlertCircle, Search, RotateCcw, Play,
  Maximize2, Copy, Trash2, Info, LibraryBig, ExternalLink, Images as ImagesIcon,
} from 'lucide-vue-next'
import {
  state, imageGroups, resolveChoice, uid, runImageGeneration, srcOf, openLightbox, toast, downloadCurrent,
  addHistoryToCanvas, addHistoryToGallery, importImageFiles, findChannel,
} from '../store.js'
import ModelPicker from './ModelPicker.vue'
import {
  loadOutfitGallery, refreshOutfitGallery, OUTFIT_GALLERY_HOME, OUTFIT_GALLERY_SITE,
  OUTFIT_ORIGINS, kindLabel,
} from '../lib/outfitGallery.js'

const mode = ref('role') // tryon | role
const human = ref(null)
const garments = ref([])
const pose = ref(null)
const scene = ref('AI 推荐 · 极简影棚')
const ratio = ref('3:4')
const quality = ref('2k')
const extra = ref('')
const modelChoice = computed({
  get: () => resolveChoice(imageGroups.value, { channelId: state.settings.defaultImage.channelId, model: state.settings.defaultImage.model }, state.settings.defaultImage),
  set: (v) => { state.settings.defaultImage = { channelId: v.channelId, model: v.model } },
})
const generating = ref(false)
const preparing = ref(false)
const previewReady = ref(false)
const previewPrompt = ref('')
const error = ref('')
const results = ref([])
const currentId = ref('')

const scenes = ['AI 推荐 · 极简影棚', '城市街拍 · 自然光', '法式咖啡馆 · 午后', '海边度假 · 日落', '纯白电商棚拍', '复古胶片 · 室内']
const ratios = [{ id: '3:4', label: '3:4 标准竖图' }, { id: '4:5', label: '4:5 社交媒体' }, { id: '9:16', label: '9:16 竖屏' }, { id: '1:1', label: '1:1 方图' }]

/* ---------------------- 真实参考素材图库 ---------------------- */
const libraryOpen = ref(false)
const libraryTab = ref('portrait') // portrait | costume | pose
const librarySearch = ref('')
const libraryCategory = ref('all')
const librarySource = ref('all')
const libraryAngle = ref('all')
const librarySensitive = ref(false)
const libraryLimit = ref(36)
const galleryState = reactive({ items: [], errors: [], revision: '', loading: false, loaded: false, failed: '' })
const imgFailed = reactive({})

async function ensureGallery(force = false) {
  if (galleryState.loading) return
  galleryState.loading = true; galleryState.failed = ''
  try {
    const res = await (force ? refreshOutfitGallery() : loadOutfitGallery())
    galleryState.items = res.items
    galleryState.errors = res.errors || []
    galleryState.revision = res.revision || ''
    galleryState.loaded = true
    if (force) { for (const k of Object.keys(imgFailed)) delete imgFailed[k] }
  } catch (e) {
    galleryState.failed = String(e?.message || e)
  } finally { galleryState.loading = false }
}
const tabRawItems = computed(() => galleryState.items.filter((item) => item.kind === libraryTab.value))
const tabItems = computed(() => tabRawItems.value.filter((item) => !item.sensitive || librarySensitive.value))
const hiddenSensitiveCount = computed(() => tabRawItems.value.filter((item) => item.sensitive).length)
const tabSources = computed(() => {
  const counts = new Map()
  for (const item of tabItems.value) counts.set(item.source, (counts.get(item.source) || 0) + 1)
  return [...counts.entries()].map(([id, count]) => ({ id, label: OUTFIT_ORIGINS[id]?.label || id, count }))
})
const tabCategories = computed(() => {
  const counts = new Map()
  for (const item of tabItems.value) counts.set(item.category, (counts.get(item.category) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
})
const tabAngles = computed(() => [...new Set(tabItems.value.map((item) => item.angle).filter(Boolean))])
const libraryFiltered = computed(() => {
  const tokens = librarySearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return tabItems.value.filter((item) => {
    if (libraryCategory.value !== 'all' && item.category !== libraryCategory.value) return false
    if (librarySource.value !== 'all' && item.source !== librarySource.value) return false
    if (libraryTab.value === 'pose' && libraryAngle.value !== 'all' && item.angle !== libraryAngle.value) return false
    return !tokens.length || tokens.every((t) => item.searchText.includes(t))
  })
})
const libraryShown = computed(() => libraryFiltered.value.slice(0, libraryLimit.value))
const libraryKindCounts = computed(() => ({
  portrait: galleryState.items.filter((item) => item.kind === 'portrait' && (!item.sensitive || librarySensitive.value)).length,
  costume: galleryState.items.filter((item) => item.kind === 'costume' && (!item.sensitive || librarySensitive.value)).length,
  pose: galleryState.items.filter((item) => item.kind === 'pose' && (!item.sensitive || librarySensitive.value)).length,
}))
watch(libraryTab, () => {
  libraryCategory.value = 'all'; librarySource.value = 'all'; libraryAngle.value = 'all'; librarySearch.value = ''; libraryLimit.value = 36
})
watch([librarySearch, libraryCategory, librarySource, libraryAngle, librarySensitive], () => { libraryLimit.value = 36 })

function openLibrary(kind = 'portrait') {
  libraryTab.value = kind
  libraryOpen.value = true
  ensureGallery()
}

function chooseFromLibrary(item, viewId = '') {
  const view = (viewId && item.views.find((v) => v.id === viewId))
    || item.views.find((v) => v.id === item.viewId) || item.views[0] || null
  const ref = {
    id: uid('ref'), name: item.title, src: view?.thumbnailUrl || item.thumbnailUrl, imageSrc: view?.imageUrl || item.imageUrl,
    galleryKey: item.key, gallerySource: item.source, sourceUrl: item.sourceUrl, category: item.category,
    views: item.views, viewId: view?.id || '', viewLabel: view?.label || '', sourceLabel: OUTFIT_ORIGINS[item.source]?.label || item.source,
  }
  if (item.kind === 'portrait') {
    human.value = ref
  } else if (item.kind === 'costume') {
    if (garments.value.length >= 4) { toast('服装参考最多 4 张，请先移除一张', 'info'); return }
    if (garments.value.some((g) => g.galleryKey === item.key && g.viewId === ref.viewId)) { toast('这套服装已在搭配中', 'info'); return }
    garments.value = [...garments.value, ref]
  } else {
    pose.value = ref
  }
  libraryOpen.value = false
  toast(`已选择：${item.title}${view && item.views.length > 1 ? ' · ' + view.label : ''}`)
}

function cycleRefView(ref) {
  if (!ref?.views || ref.views.length < 2) return
  const index = Math.max(0, ref.views.findIndex((v) => v.id === ref.viewId))
  const next = ref.views[(index + 1) % ref.views.length]
  ref.src = next.thumbnailUrl; ref.imageSrc = next.imageUrl; ref.viewId = next.id; ref.viewLabel = next.label
  previewReady.value = false
  toast(`已切换视角：${next.label}`, 'info', 1300)
}
function refSourceLine(ref, fallback) {
  if (ref?.sourceLabel) return `${ref.sourceLabel}${ref.viewLabel ? ' · ' + ref.viewLabel : ''}${ref.views?.length > 1 ? ' · 可换视角' : ''}`
  return fallback
}

const allRefs = computed(() => [human.value, ...garments.value, pose.value].filter(Boolean))
const currentResult = computed(() => results.value.find((r) => r.id === currentId.value) || results.value[0] || null)
const capacityText = computed(() => `人物 ${human.value ? 1 : 0}/1 · 服装 ${garments.value.length}/4 · 姿势 ${pose.value ? 1 : 0}/1`)
watch([human, garments, pose, mode, scene, ratio, quality, extra, () => modelChoice.value.model], () => { previewReady.value = false }, { deep: true })

const garmentInput = ref(null)
const humanInput = ref(null)
const poseInput = ref(null)
async function onSingleFile(e, target) {
  const refs = await importImageFiles(e.target.files, { max: 1 })
  e.target.value = ''
  if (refs[0]) { target.value = refs[0]; previewReady.value = false; toast('已添加参考图片') }
}
async function onHumanFile(e) { await onSingleFile(e, human) }
async function onPoseFile(e) { await onSingleFile(e, pose) }
async function onGarmentFiles(e) {
  const remain = 4 - garments.value.length
  e.target.value = ''
  if (remain <= 0) { toast('服装参考最多 4 张', 'info'); return }
  const refs = await importImageFiles(e.target.files, { max: remain })
  if (refs.length) { garments.value = [...garments.value, ...refs]; toast(`已添加 ${refs.length} 张服装参考`) }
}
function clearAll() { human.value = null; garments.value = []; pose.value = null; previewReady.value = false; toast('已清空参考素材', 'info', 1300) }
function composePrompt() {
  const refList = []
  let idx = 0
  if (human.value) refList.push(`图${++idx} 为人物参考`)
  garments.value.forEach((g) => refList.push(`图${++idx} 为服装参考“${g.name}”`))
  if (pose.value) refList.push(`图${++idx} 为姿势参考`)
  let p = ''
  if (mode.value === 'tryon') {
    p = `电商商品试穿图。${refList.join('，')}。请让图1中的人物模特完整试穿服装参考中的商品，严格保留服装的版型、颜色、图案、材质、扣子与细节；人物面部、发型与自然体态保持一致，不要改变商品设计。场景：${scene.value}。画面要求：真实摄影质感，柔和自然光，干净高级的商业画册构图，${ratio.value} 画幅，高清细节。`
  } else {
    p = `角色搭配策划图。${refList.join('，')}。请为人物参考中的角色搭配服装参考中的单品，整体造型风格统一、比例协调，服装的版型与颜色要清晰准确；${
      pose.value ? '姿势参考仅作为人物的姿态与构图参考，不要复制其中的线稿风格。' : '不指定特殊姿势，保持自然放松。'
    }场景：${scene.value}。画面要求：真实时尚摄影质感，人物与服装细节清晰，构图干净，${ratio.value} 画幅，高级杂志大片光感。`
  }
  if (extra.value.trim()) p += `\n补充要求：${extra.value.trim()}。`
  return p
}
function preparePreview() {
  if (!human.value && !garments.value.length && !pose.value.length) { toast('请先选择至少一个参考素材', 'info'); return }
  if (mode.value === 'tryon' && (!human.value || !garments.value.length)) { error.value = '商品试穿需要 1 张人物参考和至少 1 张服装参考'; toast(error.value, 'info'); return }
  error.value = ''
  preparing.value = true
  setTimeout(() => {
    previewPrompt.value = composePrompt()
    previewReady.value = true; preparing.value = false
    toast('参考图预览已就绪，确认后将调用模型生成', 'success')
  }, 380)
}
const refPreviewList = computed(() => {
  let idx = 0; const out = []
  if (human.value) out.push({ tag: `图${++idx} 人物`, ref: human.value })
  garments.value.forEach((g, i) => out.push({ tag: `图${++idx} 服装 ${i + 1}`, ref: g }))
  if (pose.value) out.push({ tag: `图${++idx} 姿势`, ref: pose.value })
  return out
})
async function confirmGenerate() {
  if (!previewReady.value) { toast('请先准备参考图预览', 'info'); return }
  if (generating.value) return
  generating.value = true; error.value = ''
  try {
    const refs = [human.value, ...garments.value, pose.value].filter(Boolean)
    const [item] = await runImageGeneration({
      prompt: previewPrompt.value, ratio: ratio.value, quality: quality.value, count: 1, channelId: modelChoice.value.channelId, model: modelChoice.value.model,
      refs, mode: 'edit', source: 'outfit', gallery: true,
    })
    results.value.unshift({ id: item.id, src: item.src, assetId: item.assetId, prompt: previewPrompt.value, model: item.model, channelName: item.channelName || '服饰穿戴', ratio: ratio.value, createdAt: item.createdAt, mode: mode.value, scene: scene.value, thumbnail: { human: human.value?.src, garments: garments.value.map((g) => g.src), pose: pose.value?.src } })
    currentId.value = item.id
    previewReady.value = false
    toast(`服饰${mode.value === 'tryon' ? '试穿' : '搭配'}图已生成`)
  } catch (e) {
    error.value = String(e.message || e); toast(error.value, 'error', 4200)
  } finally { generating.value = false }
}
function selectHistory(r) { currentId.value = r.id }
function reuseRecipe(r) {
  // 把历史结果的参考图配方恢复到左侧（仅本会话中可用的缩略图）
  toast('已复用当次提示词，可调整素材后再生成', 'info', 1500)
  extra.value = ''
  previewPrompt.value = r.prompt; previewReady.value = true
}
function openResult(r) {
  if (!r) return
  openLightbox({ kind: 'image', src: srcOf(r), assetId: r.assetId, prompt: r.prompt, model: r.model, channelName: r.channelName, ratio: r.ratio, width: 0, height: 0, id: r.id })
}
function copyPrompt() {
  const text = previewReady.value ? previewPrompt.value : composePrompt()
  navigator.clipboard?.writeText(text).then(() => toast('提示词已复制', 'info', 1300)).catch(() => toast('复制失败', 'error'))
}
function fmtTime(iso) { return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }
</script>

<template>
  <div class="outfit page">
    <div class="page-head">
      <div>
        <h1 class="page-title">服饰穿戴</h1>
        <p class="page-sub">把人物、服装与姿势三类参考素材拼成一次编辑请求：先看预览，再提交生成。人物 1 张、服装最多 4 张、姿势 1 张。</p>
      </div>
      <div class="outfit-head-right"><span class="cap-chip"><Sparkles :size="12" /> 已接入 anhao/ai-pose-gallery-zh 真实素材库 · 人物 / 服装 / 姿势</span></div>
    </div>

    <div class="outfit-layout">
      <!-- 左：配方 -->
      <section class="outfit-left">
        <div class="mode-tabs">
          <button :class="{ active: mode === 'tryon' }" @click="mode = 'tryon'"><Shirt :size="14" /> 商品试穿</button>
          <button :class="{ active: mode === 'role' }" @click="mode = 'role'"><Sparkles :size="14" /> 角色搭配</button>
        </div>
        <div class="left-scroll">
          <p class="mode-desc">{{ mode === 'tryon' ? '保留真实商品图的版型、颜色、图案与材质。人物与至少一张服装图为必选。' : '把参考服装设计穿到人物身上；三类素材任选其一以上，也可以混合自己的图片。' }}</p>

          <!-- 人物 -->
          <div class="slot-card">
            <div class="slot-head"><div><span class="slot-no">01</span><strong>人物参考</strong><small>上传一张人物照片作为外观与气质基准</small></div><span class="counter">{{ human ? 1 : 0 }}/1</span></div>
            <div v-if="human" class="picked-one">
              <img :src="srcOf(human)" alt="" />
              <div class="picked-info"><strong>{{ human.name || '人物参考' }}</strong><span>{{ refSourceLine(human, '作为图 1 · 人物外观与气质基准') }}</span></div>
              <button v-if="human.views && human.views.length > 1" class="view-cycle" title="切换视角" @click="cycleRefView(human)"><RefreshCw :size="12" /> {{ human.viewLabel || '视角' }}</button>
              <button class="picked-x" @click="human = null"><X :size="14" /></button>
            </div>
            <div v-else class="library-actions">
              <button class="slot-add-main" @click="openLibrary('portrait')"><LibraryBig :size="15" /><span>浏览人物图库</span></button>
              <button class="slot-add-main" @click="humanInput?.click()"><Upload :size="15" /><span>上传人物照片</span></button>
              <input ref="humanInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onHumanFile" />
            </div>
          </div>

          <!-- 服装 -->
          <div class="slot-card">
            <div class="slot-head"><div><span class="slot-no">02</span><strong>服装参考</strong><small>最多 4 张，越清晰越能保留版型</small></div><span class="counter">{{ garments.length }}/4</span></div>
            <div class="garment-grid">
              <div v-for="(g, i) in garments" :key="g.id" class="garment-thumb" :title="g.name">
                <img :src="srcOf(g)" alt="" />
                <span class="g-no">{{ i + 1 }}</span>
                <button class="g-x" @click="garments = garments.filter(x => x.id !== g.id)"><X :size="12" /></button>
                <button v-if="g.views && g.views.length > 1" class="g-view" title="切换视角" @click="cycleRefView(g)"><RefreshCw :size="10" /> {{ g.viewLabel || '视角' }}</button>
                <div class="g-name">{{ g.name }}</div>
              </div>
            </div>
            <div class="inline-upload-row">
              <button class="slot-mini" style="flex: 1; justify-content: center" @click="openLibrary('costume')"><LibraryBig :size="13" /> 浏览服装图库</button>
              <button class="slot-mini" style="flex: 1; justify-content: center" @click="garmentInput?.click()"><Upload :size="13" /> 本地上传</button>
              <input ref="garmentInput" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden @change="onGarmentFiles" />
            </div>
          </div>

          <!-- 姿势 -->
          <div class="slot-card">
            <div class="slot-head"><div><span class="slot-no">03</span><strong>姿势参考 <small class="opt">可选</small></strong><small>不选则沿用人物原图的姿势</small></div><span class="counter">{{ pose ? 1 : 0 }}/1</span></div>
            <div v-if="pose" class="picked-one">
              <img :src="srcOf(pose)" alt="" />
              <div class="picked-info"><strong>{{ pose.name || '姿势参考' }}</strong><span>{{ refSourceLine(pose, '仅作姿态与构图参考，不改变画风') }}</span></div>
              <button v-if="pose.views && pose.views.length > 1" class="view-cycle" title="切换视角" @click="cycleRefView(pose)"><RefreshCw :size="12" /> {{ pose.viewLabel || '视角' }}</button>
              <button class="picked-x" @click="pose = null"><X :size="14" /></button>
            </div>
            <div v-else class="library-actions">
              <button class="slot-add-main" @click="openLibrary('pose')"><LibraryBig :size="15" /><span>浏览姿势图库</span></button>
              <button class="slot-add-main" @click="poseInput?.click()"><Upload :size="15" /><span>上传姿势参考</span></button>
              <input ref="poseInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onPoseFile" />
            </div>
          </div>

          <!-- 场景 -->
          <div class="field-block">
            <div class="field-label"><span>场景</span></div>
            <div class="chip-grid"><button v-for="s in scenes" :key="s" class="chip chip-soft" :class="{ active: scene === s }" @click="scene = s">{{ s }}</button></div>
          </div>
          <div class="two-col">
            <div class="field-block"><div class="field-label"><span>画幅比例</span></div><div class="chip-row"><button v-for="r in ratios" :key="r.id" class="chip chip-soft" :class="{ active: ratio === r.id }" @click="ratio = r.id">{{ r.id }}</button></div></div>
            <div class="field-block"><div class="field-label"><span>清晰度</span></div><div class="chip-row"><button v-for="q in ['1k','2k','4k']" :key="q" class="chip chip-soft" :class="{ active: quality === q }" @click="quality = q">{{ q.toUpperCase() }}</button></div></div>
          </div>
          <div class="field-block">
            <div class="field-label"><span>补充要求 <small>可选</small></span></div>
            <textarea v-model="extra" class="textarea" rows="2" placeholder="例如：保留模特的短发造型；整体色调偏暖；不要改变鞋子的颜色…"></textarea>
          </div>
          <div class="field-block">
            <div class="field-label"><span>生成模型</span><button class="tiny-link" @click="state.view = 'settings'">管理渠道</button></div>
            <ModelPicker v-model="modelChoice" :groups="imageGroups" />
          </div>
          <div v-if="error" class="outfit-error"><AlertCircle :size="14" /><span>{{ error }}</span></div>
        </div>
        <div class="left-bottom">
          <div class="left-bottom-row">
            <button class="btn btn-lg" :disabled="preparing" @click="preparePreview"><Loader2 v-if="preparing" :size="15" class="spin" /><Eye v-else :size="15" /> 准备参考图预览</button>
            <button class="btn btn-lg" :disabled="!previewReady || generating" @click="confirmGenerate"><Loader2 v-if="generating" :size="15" class="spin" /><Sparkles v-else :size="15" /> {{ generating ? '生成中…' : '确认生成' }}</button>
          </div>
          <div class="capacity-row"><span><Info :size="11" /> {{ capacityText }}</span><button class="clear-link" v-if="allRefs.length" @click="clearAll">清空素材</button></div>
        </div>
      </section>

      <!-- 中：预览 / 结果 -->
      <main class="outfit-center">
        <div class="center-scroll">
          <!-- 预览 -->
          <div v-if="previewReady" class="preview-pane">
            <div class="pane-head">
              <div><h2><Eye :size="17" /> 提交前预览 <span class="badge badge-accent">待确认</span></h2><p>右侧是本次实际会发送给模型的全部参考图与完整提示词。更换模型或修改素材后需要重新准备预览。</p></div>
              <button class="btn btn-sm" @click="copyPrompt"><Copy :size="13" /> 复制提示词</button>
            </div>
            <div class="preview-refs">
              <div v-for="r in refPreviewList" :key="r.tag" class="preview-ref"><img :src="srcOf(r.ref)" alt="" /><span>{{ r.tag }}</span></div>
            </div>
            <div class="preview-prompt-card"><div class="pp-label">完整提示词</div><p>{{ previewPrompt }}</p></div>
            <div class="model-line"><span>模型</span><strong>{{ modelChoice.model }}</strong><span>·</span><span>{{ ratio }}</span><span>·</span><span>{{ quality.toUpperCase() }}</span></div>
            <div class="preview-cta"><button class="btn btn-dark btn-lg" :disabled="generating" @click="confirmGenerate"><Loader2 v-if="generating" :size="15" class="spin" /><Sparkles v-else :size="15" /> {{ generating ? '正在生成…' : '确认无误，开始生成' }}</button></div>
          </div>

          <!-- 空状态 -->
          <div v-else-if="!currentResult" class="outfit-empty">
            <div class="empty-copy"><span class="empty-kicker"><Sparkles :size="12" /> Lookbook Studio</span><h2>先搭配，<br />再让画面发生。</h2><p>从人物、服装、姿势三类素材开始，拼出你的造型配方。点击「准备参考图预览」可先确认实际发送的素材与提示词。</p><div class="empty-points"><span><Check :size="12" /> 保留真实商品版型</span><span><Check :size="12" /> 姿势只作参考不控图</span><span><Check :size="12" /> 超限自动拼成编号图</span></div></div>
            <div class="empty-visual"><div class="empty-ghost"><Shirt :size="46" /><strong>从一张真实素材开始</strong><span>上传人物、服装或姿势参考后，这里会展示你的生成结果。</span></div></div>
          </div>

          <!-- 结果 -->
          <div v-else class="result-pane">
            <div class="result-main">
              <div class="result-media" @click="openResult(currentResult)">
                <img :src="srcOf(currentResult)" alt="" />
                <span class="result-badge">{{ currentResult.mode === 'tryon' ? '商品试穿' : '角色搭配' }} · {{ currentResult.ratio }}</span>
                <div class="result-hover"><Maximize2 :size="16" /> 点击全屏预览</div>
              </div>
              <div class="result-actions">
                <div><span class="done-dot"></span> 生成完成 · {{ currentResult.model }} · {{ fmtTime(currentResult.createdAt) }}</div>
                <div class="ra-btns">
                  <button class="btn btn-sm" @click="openResult(currentResult)"><Maximize2 :size="13" /> 全屏</button>
                  <button class="btn btn-sm" @click="downloadCurrent(srcOf(currentResult), 'outfit-' + currentResult.id)"><Download :size="13" /> 下载</button>
                  <button class="btn btn-sm" @click="addHistoryToCanvas(currentResult)"><ArrowUpRight :size="13" /> 加入画布</button>
                </div>
              </div>
            </div>
            <div class="result-side">
              <div class="result-prompt-title"><span>当次提示词</span><button class="tiny-link" @click="reuseRecipe(currentResult)"><RotateCcw :size="12" /> 复用配方</button></div>
              <p class="result-prompt">{{ currentResult.prompt }}</p>
              <div class="recipe-refs" v-if="currentResult.thumbnail">
                <div class="rr-title">当次参考图</div>
                <div class="rr-row">
                  <div v-if="currentResult.thumbnail.human" class="rr-item"><img :src="currentResult.thumbnail.human" alt="" /><span>人物</span></div>
                  <div v-for="(g, i) in currentResult.thumbnail.garments" :key="i" class="rr-item"><img :src="g" alt="" /><span>服装 {{ i + 1 }}</span></div>
                  <div v-if="currentResult.thumbnail.pose" class="rr-item"><img :src="currentResult.thumbnail.pose" alt="" /><span>姿势</span></div>
                </div>
              </div>
              <div class="result-side-actions">
                <button class="btn btn-sm" @click="reuseRecipe(currentResult)"><RefreshCw :size="13" /> 照着改一版</button>
                <button class="btn btn-sm" @click="state.ui.templateDrawer = true"><Wand2 :size="13" /> 换个提示词</button>
              </div>
            </div>
          </div>

          <!-- 历史 -->
          <div v-if="results.length" class="outfit-history">
            <div class="oh-head"><h3>试穿记录 <span>{{ results.length }}</span></h3><span>点击回看当次配方与成片</span></div>
            <div class="oh-row">
              <button v-for="r in results" :key="r.id" class="oh-card" :class="{ active: currentResult?.id === r.id }" @click="selectHistory(r)">
                <div class="oh-art"><img :src="srcOf(r)" alt="" /><span>{{ r.mode === 'tryon' ? '试穿' : '搭配' }}</span></div>
                <p>{{ r.prompt.slice(0, 36) }}…</p><small>{{ fmtTime(r.createdAt) }} · {{ r.model }}</small>
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- 真实素材图库：anhao/ai-pose-gallery-zh -->
    <Transition name="fade">
      <div v-if="libraryOpen" class="lib-layer" @click.self="libraryOpen = false">
        <div class="lib-modal">
          <div class="lib-head">
            <div>
              <h3><LibraryBig :size="18" /> 参考素材图库</h3>
              <p>姿势、服装、人物三合一真实图库 · 数据来自 anhao/ai-pose-gallery-zh（固定版本 {{ galleryState.revision ? galleryState.revision.slice(0, 8) : '48893913' }}），图片按需缓存到本机。</p>
            </div>
            <button class="icon-btn" @click="libraryOpen = false"><X :size="18" /></button>
          </div>
          <div class="lib-tabs">
            <button :class="{ active: libraryTab === 'portrait' }" @click="libraryTab = 'portrait'"><User :size="14" /> 人物图库 <em>{{ libraryKindCounts.portrait }}</em></button>
            <button :class="{ active: libraryTab === 'costume' }" @click="libraryTab = 'costume'"><Shirt :size="14" /> 服装图库 <em>{{ libraryKindCounts.costume }}</em></button>
            <button :class="{ active: libraryTab === 'pose' }" @click="libraryTab = 'pose'"><Accessibility :size="14" /> 姿势图库 <em>{{ libraryKindCounts.pose }}</em></button>
            <div class="lib-search"><Search :size="14" /><input v-model="librarySearch" placeholder="搜索名称、分类、标签或编号…" /></div>
          </div>
          <div class="lib-filters">
            <select v-model="libraryCategory" class="lib-select"><option value="all">全部分类</option><option v-for="[c, n] in tabCategories" :key="c" :value="c">{{ c }}（{{ n }}）</option></select>
            <select v-model="librarySource" class="lib-select"><option value="all">全部来源</option><option v-for="s in tabSources" :key="s.id" :value="s.id">{{ s.label }}（{{ s.count }}）</option></select>
            <select v-if="libraryTab === 'pose'" v-model="libraryAngle" class="lib-select"><option value="all">全部视角</option><option v-for="a in tabAngles" :key="a" :value="a">{{ a }}</option></select>
            <label v-if="hiddenSensitiveCount" class="lib-adult"><input v-model="librarySensitive" type="checkbox" /><span class="lib-adult-box"><Check :size="10" /></span>显示 18+ 素材（已隐藏 {{ hiddenSensitiveCount }} 条）</label>
            <button class="lib-refresh" :disabled="galleryState.loading" title="重新读取图库索引" @click="ensureGallery(true)"><RefreshCw :size="13" :class="{ spin: galleryState.loading }" /> 刷新</button>
          </div>
          <div v-if="galleryState.loading && !galleryState.loaded" class="lib-state"><Loader2 :size="24" class="spin" /><strong>正在载入真实图库索引…</strong><span>共 6 个来源、约 6100 条素材，仅本地读取索引，不下载整库图片。</span></div>
          <div v-else-if="galleryState.failed" class="lib-state error"><AlertCircle :size="24" /><strong>{{ galleryState.failed }}</strong><button class="btn btn-sm btn-dark" @click="ensureGallery(true)">重试</button></div>
          <template v-else>
            <div v-if="galleryState.errors.length" class="lib-warning"><AlertCircle :size="13" /> 部分来源索引读取失败：{{ galleryState.errors.join('；') }}</div>
            <div class="lib-grid">
              <article v-for="item in libraryShown" :key="item.key" class="lib-card">
                <button class="lib-hit" @click="chooseFromLibrary(item)">
                  <div class="lib-art">
                    <img v-if="!imgFailed[item.thumbnailUrl]" :src="item.thumbnailUrl" loading="lazy" alt="" @error="imgFailed[item.thumbnailUrl] = true" />
                    <div v-else class="lib-img-fail"><ImagesIcon :size="22" /><span>图片加载失败</span></div>
                    <span class="lib-view">{{ item.sourceLabel }}</span>
                    <span v-if="item.views.length > 1" class="lib-views-count">{{ item.views.length }} 视角</span>
                    <span v-if="item.sensitive" class="lib-sensitive">18+</span>
                    <div class="lib-pick"><Check :size="14" /> 使用</div>
                  </div>
                  <div class="lib-info">
                    <strong>{{ item.title }}</strong>
                    <span class="lib-cat">{{ kindLabel(item.kind) }} · {{ item.category }}<template v-if="item.angle"> · {{ item.angle }}</template></span>
                    <div><span v-for="t in item.tags.slice(0, 3)" :key="t" class="badge"># {{ t }}</span></div>
                  </div>
                </button>
                <div v-if="item.views.length > 1" class="lib-view-chips">
                  <button v-for="v in item.views" :key="v.id" @click="chooseFromLibrary(item, v.id)">{{ v.label }}</button>
                </div>
              </article>
              <div v-if="!libraryShown.length" class="lib-empty"><Search :size="28" /><strong>没有匹配的素材</strong><span>换一个关键词，或清除分类 / 来源筛选。</span></div>
            </div>
            <div class="lib-more">
              <span>已显示 {{ libraryShown.length }} / {{ libraryFiltered.length }} 条 · 当前视图共 {{ tabRawItems.length }} 条</span>
              <button v-if="libraryShown.length < libraryFiltered.length" class="btn btn-sm btn-dark" @click="libraryLimit += 36">加载更多</button>
            </div>
          </template>
          <div class="lib-foot">
            <span><Info :size="12" /> 图片版权归各来源原作者所有，不适用本程序代码许可证；选中后提交生成时才会读取高分辨率原图。</span>
            <div class="lib-links">
              <a :href="OUTFIT_GALLERY_HOME" target="_blank" rel="noopener noreferrer"><ExternalLink :size="12" /> GitHub 项目</a>
              <a :href="OUTFIT_GALLERY_SITE" target="_blank" rel="noopener noreferrer"><ExternalLink :size="12" /> 原始站点</a>
            </div>
          </div>
        </div>
      </div>
    </Transition>

  </div>
</template>

<style scoped>
.outfit { background: #f7f6f3; }
.outfit-head-right { flex-shrink: 0; }
.cap-chip { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: #8d6a55; background: #fff8f3; border: 1px solid #ffe5d6; border-radius: 99px; padding: 5px 10px; }
.outfit-layout { flex: 1; min-height: 0; display: flex; gap: 16px; padding: 2px 24px 22px; overflow: hidden; }
.outfit-left { width: 350px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; overflow: hidden; }
.mode-tabs { display: flex; gap: 4px; padding: 11px 12px; border-bottom: 1px solid #f2efea; flex-shrink: 0; }
.mode-tabs button { flex: 1; height: 35px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; font-size: 12.5px; color: var(--muted); }
.mode-tabs button:hover { background: #f8f6f3; color: var(--ink); }
.mode-tabs button.active { background: #171614; color: #fff; font-weight: 600; box-shadow: 0 4px 10px rgba(20,18,15,.14); }
.left-scroll { flex: 1; overflow-y: auto; padding: 12px 13px 8px; display: flex; flex-direction: column; gap: 11px; }
.mode-desc { margin: 0; font-size: 11px; color: var(--muted); line-height: 1.6; }
.slot-card { border: 1px solid #efebe5; border-radius: 12px; padding: 11px; }
.slot-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 9px; }
.slot-head > div { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.slot-no { font-size: 9px; font-weight: 800; color: var(--accent-deep); }
.slot-head strong { font-size: 12.5px; font-weight: 700; display: inline-flex; align-items: center; gap: 5px; }
.slot-head small { width: 100%; font-size: 10px; color: var(--muted-2); }
.opt { font-size: 9px; font-weight: 500; color: var(--muted); background: #f4f1ed; border-radius: 4px; padding: 1px 5px; }
.counter { font-size: 10px; color: var(--muted-2); background: #f7f4ef; border-radius: 6px; padding: 2px 6px; flex-shrink: 0; }
.slot-empty-row { display: flex; align-items: center; gap: 6px; }
.slot-add-main { flex: 1; height: 36px; border: 1px dashed #d9d2c8; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 11.5px; color: var(--ink-2); background: #fcfbf9; transition: .15s; }
.slot-add-main:hover { border-color: #ffb596; color: var(--accent-deep); background: #fff7f3; }
.slot-mini { height: 31px; padding: 0 9px; border: 1px solid var(--line); border-radius: 8px; font-size: 10.5px; color: var(--ink-2); background: #fff; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; flex-shrink: 0; }
.slot-mini:hover { background: #f8f6f2; }
.picked-one { display: flex; align-items: center; gap: 9px; background: #fbf9f6; border: 1px solid #f0ece6; border-radius: 10px; padding: 6px; margin-bottom: 7px; }
.picked-one img { width: 48px; height: 48px; object-fit: cover; border-radius: 8px; flex-shrink: 0; }
.picked-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.picked-info strong { font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picked-info span { font-size: 9.5px; color: var(--muted); line-height: 1.4; }
.picked-x { width: 24px; height: 24px; border-radius: 7px; display: grid; place-items: center; color: var(--muted); flex-shrink: 0; }
.picked-x:hover { background: #fdeeee; color: var(--red); }
.garment-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 7px; }
.garment-thumb, .garment-add { aspect-ratio: 1; border-radius: 9px; position: relative; overflow: hidden; }
.garment-thumb { background: #f2eee9; border: 1px solid #eae5de; }
.garment-thumb img { width: 100%; height: 100%; object-fit: cover; }
.g-no { position: absolute; left: 4px; top: 4px; width: 16px; height: 16px; border-radius: 5px; background: rgba(15,14,12,.62); color: #fff; font-size: 9px; display: grid; place-items: center; }
.g-x { position: absolute; right: 3px; top: 3px; width: 17px; height: 17px; border-radius: 50%; background: rgba(15,14,12,.65); color: #fff; display: grid; place-items: center; opacity: 0; transition: .15s; }
.garment-thumb:hover .g-x { opacity: 1; }
.g-name { position: absolute; left: 0; right: 0; bottom: 0; padding: 10px 4px 3px; font-size: 8px; color: #fff; background: linear-gradient(transparent, rgba(0,0,0,.65)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.garment-add { border: 1.5px dashed #d9d2c8; background: #fcfbf9; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; font-size: 8.5px; color: var(--muted); text-align: center; padding: 4px; transition: .15s; }
.garment-add:hover { border-color: #ffb596; color: var(--accent-deep); background: #fff7f3; }
.inline-upload-row { display: flex; gap: 5px; align-items: flex-start; }
.inline-upload-row > :first-child { flex: 1; min-width: 0; }
.inline-upload-row :deep(.ru-add) { height: 31px; flex-direction: row; gap: 4px; width: 100%; font-size: 10px; }
.inline-upload-row :deep(.ru-thumb) { height: 31px; width: 38px; }
.field-block .chip-grid .chip { height: 27px; font-size: 10.5px; padding: 0 8px; }
.field-block .two-col .chip { padding: 0 7px; }
.field-block .textarea { font-size: 11.5px; padding: 8px 9px; border-radius: 9px; }
.left-bottom { border-top: 1px solid #f2efea; padding: 9px 13px 11px; flex-shrink: 0; background: #fff; }
.left-bottom-row { display: flex; gap: 6px; }
.left-bottom-row .btn { flex: 1; height: 38px; padding: 0 8px; font-size: 11.5px; border-radius: 10px; }
.left-bottom-row .btn:last-child { background: #171614; color: #fff; border-color: #171614; }
.left-bottom-row .btn:last-child:hover:not(:disabled) { background: #2b2925; }
.capacity-row { display: flex; justify-content: space-between; align-items: center; margin-top: 7px; font-size: 9.5px; color: var(--muted-2); gap: 8px; }
.capacity-row span { display: inline-flex; align-items: center; gap: 4px; }
.clear-link { font-size: 9.5px; color: var(--muted); }
.clear-link:hover { color: var(--accent-deep); }
.outfit-error { display: flex; gap: 6px; font-size: 11px; color: #b1393d; background: #fdf1f1; border-radius: 9px; padding: 8px 9px; line-height: 1.5; }
.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
.two-col .chip-row { gap: 4px; }
.two-col .chip { padding: 0 6px; font-size: 10px; height: 27px; }
.tiny-link { font-size: 10.5px; color: var(--accent-deep); font-weight: 500; }
.tiny-link:hover { text-decoration: underline; }
.field-label { font-size: 11px; margin-bottom: 6px; }
.field-label small { font-size: 9.5px; }

.outfit-center { flex: 1; min-width: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow: hidden; display: flex; }
.center-scroll { flex: 1; overflow-y: auto; padding: 20px 22px 24px; }
.outfit-empty { min-height: 100%; display: flex; align-items: center; gap: 30px; padding: 10px 14px 30px; }
.empty-copy { flex: 1; min-width: 260px; }
.empty-kicker { display: inline-flex; align-items: center; gap: 5px; font-size: 10px; font-weight: 700; color: var(--accent-deep); letter-spacing: .08em; text-transform: uppercase; background: #fff1e8; border-radius: 99px; padding: 4px 9px; margin-bottom: 14px; }
.empty-copy h2 { margin: 0 0 12px; font-size: 34px; line-height: 1.18; font-weight: 800; letter-spacing: -.04em; color: #1a1714; }
.empty-copy > p { margin: 0 0 16px; font-size: 12.5px; line-height: 1.8; color: var(--muted); max-width: 340px; }
.empty-points { display: flex; flex-direction: column; gap: 7px; font-size: 11.5px; color: var(--ink-2); }
.empty-points span { display: inline-flex; align-items: center; gap: 6px; }
.empty-points svg { color: #22a05b; }
.empty-visual { flex: 0 0 42%; position: relative; min-width: 240px; padding: 12px 12px 32px 0; }
.empty-ghost { aspect-ratio: 4/5; border-radius: 16px; border: 1.5px dashed var(--line-strong); background: linear-gradient(160deg, #fbf9f6, #f4f0ea); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; text-align: center; padding: 26px; color: var(--muted); box-shadow: 0 12px 30px rgba(30,24,16,.05); }
.empty-ghost svg { color: #c7b9a9; margin-bottom: 4px; }
.empty-ghost strong { font-size: 13px; color: var(--ink-2); }
.empty-ghost span { font-size: 10.5px; color: var(--muted-2); line-height: 1.6; max-width: 190px; }
.empty-card-float { position: absolute; left: -26px; bottom: 0; width: 150px; background: #fff; border-radius: 13px; padding: 6px; box-shadow: 0 12px 34px rgba(30,24,16,.18); border: 1px solid #f0ece5; transform: rotate(-3deg); }
.empty-card-float img { width: 100%; aspect-ratio: 3/4; object-fit: cover; border-radius: 8px; }
.empty-card-float span { display: block; font-size: 9.5px; color: var(--muted); padding: 6px 3px 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.preview-pane { max-width: 760px; margin: 0 auto 20px; }
.pane-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 13px; }
.pane-head h2 { margin: 0; font-size: 17px; font-weight: 800; display: flex; align-items: center; gap: 7px; }
.pane-head p { margin: 5px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.6; max-width: 560px; }
.preview-refs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 11px; }
.preview-ref { position: relative; border-radius: 11px; overflow: hidden; background: #f2eee9; border: 1px solid var(--line); aspect-ratio: 1; }
.preview-ref img { width: 100%; height: 100%; object-fit: cover; display: block; }
.preview-ref span { position: absolute; left: 5px; bottom: 5px; background: rgba(16,14,12,.64); color: #fff; border-radius: 5px; padding: 2px 6px; font-size: 9px; backdrop-filter: blur(5px); }
.preview-prompt-card { background: #fbf9f6; border: 1px solid #f0ece6; border-radius: 12px; padding: 13px; }
.pp-label { font-size: 10px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .05em; margin-bottom: 6px; }
.preview-prompt-card p { margin: 0; font-size: 12.5px; line-height: 1.78; color: var(--ink-2); white-space: pre-wrap; }
.model-line { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--muted-2); margin: 10px 2px 14px; flex-wrap: wrap; }
.model-line strong { color: var(--ink-2); font-weight: 600; }
.preview-cta { display: flex; justify-content: center; }

.result-pane { display: flex; gap: 18px; margin-bottom: 20px; align-items: flex-start; }
.result-main { flex: 1; min-width: 0; }
.result-media { position: relative; border-radius: 16px; overflow: hidden; background: #f0ece6; cursor: zoom-in; max-width: 480px; margin: 0 auto; }
.result-media img { width: 100%; max-height: 620px; object-fit: contain; display: block; }
.result-badge { position: absolute; left: 11px; top: 11px; background: rgba(17,15,13,.6); color: #fff; backdrop-filter: blur(7px); border-radius: 7px; padding: 4px 8px; font-size: 10px; font-weight: 600; }
.result-hover { position: absolute; inset: 0; background: rgba(15,12,10,.24); display: flex; align-items: center; justify-content: center; gap: 6px; color: #fff; font-size: 12px; opacity: 0; transition: .2s; }
.result-media:hover .result-hover { opacity: 1; }
.result-actions { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
.result-actions > div:first-child { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 5px; }
.done-dot { width: 6px; height: 6px; border-radius: 50%; background: #20ac5a; }
.ra-btns { display: flex; gap: 5px; }
.result-side { width: 226px; flex-shrink: 0; background: #fbfaf8; border: 1px solid #f0ece6; border-radius: 13px; padding: 13px; }
.result-prompt-title { display: flex; justify-content: space-between; align-items: center; font-size: 10.5px; font-weight: 700; color: var(--muted); margin-bottom: 7px; }
.result-prompt-title .tiny-link { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; }
.result-prompt { margin: 0; font-size: 11px; line-height: 1.7; color: var(--ink-2); max-height: 185px; overflow-y: auto; white-space: pre-wrap; padding-right: 3px; }
.recipe-refs { border-top: 1px solid #ede8e1; margin-top: 11px; padding-top: 10px; }
.rr-title { font-size: 10px; font-weight: 700; color: var(--muted); margin-bottom: 6px; }
.rr-row { display: flex; gap: 5px; flex-wrap: wrap; }
.rr-item { width: 58px; }
.rr-item img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 7px; border: 1px solid #eae4dc; display: block; }
.rr-item span { display: block; font-size: 8.5px; color: var(--muted-2); text-align: center; margin-top: 2px; }
.result-side-actions { display: flex; flex-direction: column; gap: 5px; margin-top: 11px; }
.result-side-actions .btn { justify-content: flex-start; font-size: 10.5px; height: 31px; }
.outfit-history { border-top: 1px solid #f0ece7; padding-top: 14px; }
.oh-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 9px; }
.oh-head h3 { margin: 0; font-size: 13px; font-weight: 800; }
.oh-head h3 span { font-size: 10px; color: var(--muted-2); background: #f4f1ec; border-radius: 99px; padding: 1px 6px; margin-left: 4px; font-weight: 500; }
.oh-head > span { font-size: 10px; color: var(--muted-2); }
.oh-row { display: flex; gap: 9px; overflow-x: auto; padding-bottom: 4px; }
.oh-card { width: 130px; flex-shrink: 0; text-align: left; background: #fff; border: 1.5px solid var(--line); border-radius: 11px; padding: 5px; transition: .15s; }
.oh-card:hover { border-color: #ffbea3; }
.oh-card.active { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(255,106,61,.1); }
.oh-art { position: relative; border-radius: 7px; overflow: hidden; aspect-ratio: 1; background: #f0ece6; }
.oh-art img { width: 100%; height: 100%; object-fit: cover; }
.oh-art span { position: absolute; left: 4px; bottom: 4px; font-size: 8px; background: rgba(15,12,10,.62); color: #fff; border-radius: 4px; padding: 1px 4px; }
.oh-card p { margin: 6px 2px 2px; font-size: 10px; color: var(--ink-2); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 29px; }
.oh-card small { display: block; font-size: 8.5px; color: var(--muted-2); margin: 0 2px 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.library-actions { display: flex; gap: 6px; }
.library-actions .slot-add-main { height: 38px; }
.view-cycle { flex-shrink: 0; height: 24px; padding: 0 6px; border: 1px solid var(--line); border-radius: 7px; display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; color: var(--ink-2); background: #fff; margin-right: 2px; }
.view-cycle:hover { border-color: #ffb596; color: var(--accent-deep); }
.g-view { position: absolute; right: 3px; bottom: 14px; height: 18px; padding: 0 4px; border-radius: 5px; background: rgba(255,255,255,.92); color: var(--ink-2); font-size: 8px; display: inline-flex; align-items: center; gap: 2px; z-index: 2; box-shadow: 0 1px 4px rgba(0,0,0,.12); }
.g-view:hover { background: #fff; color: var(--accent-deep); }

.lib-layer { position: fixed; inset: 0; z-index: 430; background: rgba(20,18,15,.42); backdrop-filter: blur(5px); display: grid; place-items: center; padding: 22px; }
.lib-modal { width: min(1080px, 100%); height: min(90vh, 900px); background: #fff; border-radius: 18px; box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; }
.lib-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 17px 20px 12px; }
.lib-head h3 { margin: 0; font-size: 16px; font-weight: 800; display: flex; align-items: center; gap: 6px; }
.lib-head p { margin: 4px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; }
.lib-tabs { display: flex; align-items: center; gap: 4px; padding: 0 20px 11px; border-bottom: 1px solid var(--line); flex-wrap: wrap; flex-shrink: 0; }
.lib-tabs button { height: 33px; padding: 0 11px; border-radius: 9px; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
.lib-tabs button:hover { background: #f8f6f3; color: var(--ink); }
.lib-tabs button.active { background: #171614; color: #fff; font-weight: 600; }
.lib-tabs em { font-style: normal; font-size: 9.5px; opacity: .65; }
.lib-search { margin-left: auto; display: flex; align-items: center; gap: 5px; height: 33px; padding: 0 9px; background: #f8f6f3; border-radius: 9px; color: var(--muted); flex: 1; min-width: 190px; max-width: 280px; }
.lib-search:focus-within { background: #fff; box-shadow: 0 0 0 3px rgba(255,106,61,.08); }
.lib-search input { border: 0; background: transparent; outline: none; font-size: 11.5px; width: 100%; }
.lib-filters { display: flex; align-items: center; gap: 7px; padding: 9px 20px; background: #fcfbf9; border-bottom: 1px solid var(--line); flex-wrap: wrap; flex-shrink: 0; }
.lib-select { height: 30px; border: 1px solid var(--line); border-radius: 8px; background: #fff; padding: 0 6px; font-size: 11px; color: var(--ink-2); outline: none; max-width: 240px; }
.lib-adult { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--muted); cursor: pointer; margin-left: auto; white-space: nowrap; }
.lib-adult input { display: none; }
.lib-adult-box { width: 15px; height: 15px; border: 1.5px solid #d4cec4; border-radius: 4px; display: grid; place-items: center; color: transparent; background: #fff; flex-shrink: 0; }
.lib-adult input:checked + .lib-adult-box { background: #171614; border-color: #171614; color: #fff; }
.lib-refresh { height: 29px; padding: 0 8px; border-radius: 8px; display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--ink-2); border: 1px solid var(--line); background: #fff; flex-shrink: 0; }
.lib-refresh:hover { border-color: #ffb596; color: var(--accent-deep); }
.lib-refresh:disabled { opacity: .6; }
.lib-state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; padding: 50px 20px; color: var(--muted); text-align: center; font-size: 11.5px; }
.lib-state strong { font-size: 13.5px; color: var(--ink-2); }
.lib-state.error { color: #b13a3e; }
.lib-warning { display: flex; align-items: flex-start; gap: 6px; margin: 10px 20px 0; padding: 8px 10px; border-radius: 9px; background: #fff8f0; border: 1px solid #ffead8; color: #966b4d; font-size: 10.5px; line-height: 1.5; flex-shrink: 0; }
.lib-grid { flex: 1; overflow-y: auto; padding: 13px 20px 8px; display: grid; grid-template-columns: repeat(auto-fill, minmax(172px, 1fr)); grid-auto-rows: max-content; align-items: start; gap: 11px; align-content: start; min-height: 180px; }
.lib-card { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; background: #fff; transition: .18s; display: flex; flex-direction: column; }
.lib-card:hover { border-color: #ffb79a; box-shadow: var(--shadow); transform: translateY(-2px); }
.lib-hit { display: block; width: 100%; text-align: left; flex: 1; }
.lib-art { position: relative; aspect-ratio: 4 / 5; overflow: hidden; background: #f2eee9; }
.lib-art img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .35s ease; }
.lib-card:hover .lib-art img { transform: scale(1.03); }
.lib-img-fail { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; color: var(--muted-2); font-size: 10px; background: repeating-linear-gradient(45deg, #f7f4ef, #f7f4ef 8px, #f2eee7 8px, #f2eee7 16px); }
.lib-view { position: absolute; left: 7px; top: 7px; background: rgba(255,255,255,.88); color: var(--ink-2); backdrop-filter: blur(5px); font-size: 9px; font-weight: 600; border-radius: 5px; padding: 2px 6px; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lib-views-count { position: absolute; right: 7px; top: 7px; background: rgba(255,106,61,.92); color: #fff; font-size: 9px; font-weight: 600; border-radius: 5px; padding: 2px 6px; backdrop-filter: blur(5px); }
.lib-sensitive { position: absolute; left: 7px; bottom: 7px; background: rgba(170,45,55,.9); color: #fff; font-size: 9px; font-weight: 700; border-radius: 5px; padding: 2px 6px; }
.lib-pick { position: absolute; right: 7px; bottom: 7px; background: rgba(255,255,255,.95); color: var(--ink); border-radius: 8px; padding: 5px 9px; font-size: 10.5px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; opacity: 0; transform: translateY(4px); transition: .18s; }
.lib-card:hover .lib-pick { opacity: 1; transform: translateY(0); }
.lib-info { padding: 9px 10px 10px; }
.lib-info strong { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 12px; line-height: 1.45; min-height: 35px; margin-bottom: 4px; }
.lib-cat { display: block; font-size: 9.5px; color: var(--muted); margin-bottom: 5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lib-info > div { display: flex; gap: 4px; flex-wrap: wrap; }
.lib-info .badge { font-size: 9px; padding: 1px 5px; }
.lib-view-chips { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 8px 8px; }
.lib-view-chips button { height: 23px; padding: 0 7px; border: 1px solid var(--line); border-radius: 6px; font-size: 9.5px; color: var(--ink-2); background: #fbfaf8; }
.lib-view-chips button:hover { border-color: #ffb596; color: var(--accent-deep); background: #fff7f3; }
.lib-empty { grid-column: 1/-1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 50px 20px; color: var(--muted-2); font-size: 11px; text-align: center; }
.lib-empty strong { font-size: 13px; color: var(--ink-2); }
.lib-more { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 20px 10px; border-top: 1px solid #f4f1ed; font-size: 10px; color: var(--muted-2); flex-wrap: wrap; flex-shrink: 0; }
.lib-more .btn { height: 29px; font-size: 10.5px; }
.lib-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 20px; border-top: 1px solid var(--line); background: #fcfbf9; font-size: 10.5px; color: var(--muted-2); flex-wrap: wrap; flex-shrink: 0; }
.lib-foot > span { display: inline-flex; align-items: flex-start; gap: 5px; flex: 1; min-width: 240px; line-height: 1.55; }
.lib-links { display: flex; gap: 11px; align-items: center; flex-shrink: 0; }
.lib-links a { display: inline-flex; align-items: center; gap: 3px; color: var(--ink-2); font-weight: 500; text-decoration: none; }
.lib-links a:hover { color: var(--accent-deep); }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 1180px) { .outfit-left { width: 325px; } .nav-ellipsis .result-side { width: 200px; } }
@media (max-width: 1000px) {
  .outfit-layout { padding: 0 14px 18px; flex-direction: column; overflow-y: auto; }
  .outfit-left { width: 100%; flex: none; }
  .outfit-center { overflow: visible; flex: none; }
  .center-scroll { overflow: visible; }
  .outfit-empty { flex-direction: column; align-items: flex-start; }
  .empty-visual { width: 100%; flex: none; padding: 0 0 28px 0; }
  .empty-visual > img { max-height: 420px; object-fit: cover; }
  .result-pane { flex-direction: column; }
  .result-side { width: 100%; }
  .result-media { max-width: 100%; }
  .outfit-head-right { display: none; }
}
@media (max-width: 600px) { .preview-refs { grid-template-columns: repeat(2, 1fr); } .garment-grid { grid-template-columns: repeat(4, 1fr); } .lib-tabs { gap: 3px; } .lib-search { margin-left: 0; width: 100%; } }
@media (max-width: 820px) {
  .lib-layer { padding: 0; align-items: end; }
  .lib-modal { width: 100%; height: 96vh; border-radius: 18px 18px 0 0; }
  .lib-head { padding: 14px 14px 10px; }
  .lib-head p { font-size: 10.5px; }
  .lib-tabs, .lib-filters { padding-left: 14px; padding-right: 14px; }
  .lib-grid { padding: 12px 14px 8px; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
  .lib-more, .lib-foot { padding-left: 14px; padding-right: 14px; }
  .lib-search { flex-basis: 100%; max-width: none; }
  .lib-adult { margin-left: 0; }
  .lib-warning { margin-left: 14px; margin-right: 14px; }
}
</style>
