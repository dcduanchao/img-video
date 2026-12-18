<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import {
  X, Download, FolderPlus, ArrowUpRight, Image as ImageIcon, Sparkles, Copy, Heart,
  Film, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, RotateCcw, ClipboardCopy,
} from 'lucide-vue-next'
import {
  state, srcOf, closeLightbox, downloadCurrent, addHistoryToGallery, addHistoryToCanvas, toast,
} from '../store.js'

const item = computed(() => state.ui.lightbox)
const list = computed(() => state.ui.lightboxList || [])
const currentIndex = computed(() => {
  if (!item.value || !list.value.length) return -1
  return list.value.findIndex((x) => x.id === item.value.id)
})
const hasPrev = computed(() => currentIndex.value > 0)
const hasNext = computed(() => currentIndex.value >= 0 && currentIndex.value < list.value.length - 1)
const src = computed(() => item.value ? (item.value.src || srcOf(item.value)) : '')
const isVideo = computed(() => item.value?.kind === 'video')

const zoom = ref(1)
const pan = ref({ x: 0, y: 0 })
let dragging = false
let dragStart = { x: 0, y: 0, px: 0, py: 0 }

function resetZoom() {
  zoom.value = 1
  pan.value = { x: 0, y: 0 }
}
function zoomBy(delta) {
  const next = Math.max(1, Math.min(3, +(zoom.value + delta).toFixed(2)))
  zoom.value = next
  if (next === 1) pan.value = { x: 0, y: 0 }
}
function toggleZoom() {
  if (isVideo.value) return
  if (zoom.value > 1) resetZoom()
  else zoom.value = 2
}
function onWheel(e) {
  if (isVideo.value) return
  if (Math.abs(e.deltaY) < 4) return
  zoomBy(e.deltaY < 0 ? 0.25 : -0.25)
}
function onPointerDown(e) {
  if (isVideo.value || zoom.value <= 1) return
  dragging = true
  dragStart = { x: e.clientX, y: e.clientY, px: pan.value.x, py: pan.value.y }
  e.currentTarget?.setPointerCapture?.(e.pointerId)
}
function onPointerMove(e) {
  if (!dragging) return
  pan.value = { x: dragStart.px + (e.clientX - dragStart.x), y: dragStart.py + (e.clientY - dragStart.y) }
}
function onPointerUp() { dragging = false }

function goDelta(delta) {
  const idx = currentIndex.value + delta
  if (idx < 0 || idx >= list.value.length) return
  const next = list.value[idx]
  state.ui.lightbox = { ...next, src: srcOf(next) }
  resetZoom()
}

watch(() => item.value?.id, () => resetZoom())

function onKey(e) {
  if (!item.value) return
  if (e.key === 'ArrowLeft') { e.preventDefault(); goDelta(-1) }
  else if (e.key === 'ArrowRight') { e.preventDefault(); goDelta(1) }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(0.35) }
  else if (e.key === '-') { e.preventDefault(); zoomBy(-0.35) }
  else if (e.key === '0') { e.preventDefault(); resetZoom() }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function setAsRef() {
  if (!item.value || isVideo.value) return
  const st = state.studio
  if (st.refs.length >= state.settings.autoRefLimit) { toast(`参考图已达上限 ${state.settings.autoRefLimit} 张`, 'info'); return }
  st.refs.push({ id: `ref_${Date.now()}`, assetId: item.value.assetId, src: item.value.src, name: item.value.prompt?.slice(0, 24) || '参考图' })
  state.view = 'studio'; state.studioTab = 'edit'; state.studio.mode = 'edit'
  closeLightbox()
  toast('已设为图生图参考图')
}
function addGallery() {
  if (state.gallery.some((g) => g.historyId === item.value.id || (item.value.id && g.id === item.value.id))) { toast('已在素材库中', 'info'); return }
  addHistoryToGallery(item.value)
}
function usePrompt() {
  const it = item.value
  closeLightbox()
  if (it.kind === 'video') { state.view = 'studio'; state.studioTab = 'video'; state.studio.mode = 'video'; state.studio.videoPrompt = it.prompt }
  else { state.view = 'studio'; state.studioTab = 'text'; state.studio.mode = 'text'; state.studio.prompt = it.prompt }
  toast('提示词已带入工作台', 'info', 1400)
}
function openCanvas() {
  addHistoryToCanvas(item.value)
  closeLightbox()
}
function toggleFav() {
  const it = item.value
  const g = state.gallery.find((x) => x.historyId === it.id || x.id === it.id)
  if (g) { g.favorite = !g.favorite; it.favorite = g.favorite; toast(g.favorite ? '已收藏' : '已取消收藏', 'info', 1300) }
  else { addHistoryToGallery(it); const ng = state.gallery.find((x) => x.historyId === it.id); if (ng) { ng.favorite = true; it.favorite = true } }
}
async function copyPrompt() {
  try { await navigator.clipboard.writeText(item.value.prompt || ''); toast('提示词已复制', 'info', 1400) } catch { toast('复制失败', 'error') }
}
async function copyImage() {
  if (!src.value || isVideo.value) return
  try {
    const res = await fetch(src.value)
    const blob = await res.blob()
    const pngBlob = blob.type === 'image/png' ? blob : await new Promise((resolve, reject) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        const c = document.createElement('canvas')
        c.width = img.naturalWidth; c.height = img.naturalHeight
        c.getContext('2d').drawImage(img, 0, 0)
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
      }
      img.onerror = reject
      img.src = URL.createObjectURL(blob)
    })
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
    toast('图片已复制到剪贴板', 'success', 1600)
  } catch {
    toast('当前浏览器不支持复制此图片，可直接下载', 'info')
  }
}
function fmt(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div v-if="item" class="lb-backdrop" @click.self="closeLightbox">
    <div class="lb-shell">
      <div
        class="lb-media"
        :class="{ zoomed: zoom > 1 }"
        @click.self="closeLightbox"
        @wheel.prevent="onWheel"
      >
        <button class="lb-close" title="关闭 (Esc)" @click="closeLightbox"><X :size="20" /></button>

        <button v-if="hasPrev" class="lb-nav prev" title="上一张 (←)" @click.stop="goDelta(-1)">
          <ChevronLeft :size="22" />
        </button>
        <button v-if="hasNext" class="lb-nav next" title="下一张 (→)" @click.stop="goDelta(1)">
          <ChevronRight :size="22" />
        </button>

        <video v-if="isVideo" :src="src" controls autoplay playsinline class="lb-video"></video>
        <img
          v-else
          :src="src"
          alt=""
          class="lb-img"
          :style="{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, cursor: zoom > 1 ? 'grab' : 'zoom-in' }"
          @dblclick.stop="toggleZoom"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          draggable="false"
        />

        <div class="lb-media-foot">
          <span>
            <Film v-if="isVideo" :size="12" /><ImageIcon v-else :size="12" />
            {{ isVideo ? '视频作品' : '高清原图' }}
            <em v-if="list.length > 1 && currentIndex >= 0" class="lb-counter">{{ currentIndex + 1 }} / {{ list.length }}</em>
          </span>
          <div v-if="!isVideo" class="lb-zoom-bar">
            <button title="缩小 (-)" :disabled="zoom <= 1" @click.stop="zoomBy(-0.35)"><ZoomOut :size="13" /></button>
            <span>{{ Math.round(zoom * 100) }}%</span>
            <button title="放大 (+)" :disabled="zoom >= 3" @click.stop="zoomBy(0.35)"><ZoomIn :size="13" /></button>
            <button v-if="zoom > 1" title="重置缩放 (0)" @click.stop="resetZoom"><RotateCcw :size="12" /></button>
          </div>
          <span>{{ item.width && item.height ? `${item.width} × ${item.height}` : (item.ratio || '1:1') }}</span>
        </div>
      </div>
      <aside class="lb-panel" @click.stop>
        <div class="lb-head">
          <div>
            <span class="badge badge-accent">{{ isVideo ? '视频' : (item.mode === 'edit' ? '图生图' : '文生图') }}</span>
            <h3>{{ isVideo ? '视频预览' : '作品预览' }}</h3>
          </div>
          <button class="icon-btn" @click="closeLightbox"><X :size="17" /></button>
        </div>
        <div class="lb-body">
          <div class="lb-label">提示词 <button class="copy-link" @click="copyPrompt"><Copy :size="11" /> 复制</button></div>
          <p class="lb-prompt">{{ item.prompt }}</p>
          <div class="lb-rows">
            <div><span>模型</span><strong>{{ item.model || '—' }}</strong></div>
            <div><span>渠道</span><strong>{{ item.channelName || '—' }}</strong></div>
            <div><span>比例</span><strong>{{ item.ratio || '—' }}</strong></div>
            <div v-if="item.width && item.height"><span>尺寸</span><strong>{{ item.width }} × {{ item.height }}</strong></div>
            <div><span>时间</span><strong>{{ fmt(item.createdAt) }}</strong></div>
            <div v-if="item.duration"><span>时长</span><strong>{{ item.duration }} 秒</strong></div>
          </div>
          <div v-if="(item.tags || []).length" class="lb-tags">
            <span v-for="t in item.tags" :key="t" class="badge">{{ t }}</span>
          </div>
        </div>
        <div class="lb-actions">
          <button class="btn btn-accent btn-lg" @click="usePrompt"><Sparkles :size="16" /> 复用提示词创作</button>
          <div class="lb-grid">
            <button class="btn" @click="downloadCurrent(src, 'wanxiang-' + (item.id || 'art'))"><Download :size="14" /> 下载原图</button>
            <button v-if="!isVideo" class="btn" @click="copyImage"><ClipboardCopy :size="14" /> 复制图片</button>
            <button v-else class="btn" @click="addGallery"><FolderPlus :size="14" /> 加入素材库</button>
            <button class="btn" :disabled="isVideo" @click="setAsRef"><ImageIcon :size="14" /> 设为参考图</button>
            <button class="btn" @click="openCanvas"><ArrowUpRight :size="14" /> 加入画布</button>
          </div>
          <div class="lb-bottom">
            <div class="lb-bottom-left">
              <button class="lb-fav" :class="{ active: item.favorite }" @click="toggleFav">
                <Heart :size="14" :fill="item.favorite ? 'currentColor' : 'none'" /> {{ item.favorite ? '已收藏' : '收藏' }}
              </button>
              <button v-if="!isVideo" class="lb-fav" @click="addGallery"><FolderPlus :size="14" /> 素材库</button>
            </div>
            <span class="muted small">←/→ 切换 · Esc 关闭</span>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.lb-backdrop { position: fixed; inset: 0; z-index: 600; background: rgba(12, 11, 10, .82); backdrop-filter: blur(12px); display: flex; align-items: center; justify-content: center; padding: 26px; animation: fadein .18s ease; }
@keyframes fadein { from { opacity: 0; } }
.lb-shell { width: min(1220px, 100%); height: min(800px, 100%); background: #141311; border-radius: 20px; overflow: hidden; display: flex; box-shadow: 0 34px 100px rgba(0,0,0,.6); animation: rise .22s cubic-bezier(.2,.8,.2,1); border: 1px solid rgba(255,255,255,.08); }
@keyframes rise { from { opacity: 0; transform: translateY(12px) scale(.985); } }
.lb-media { flex: 1; min-width: 0; position: relative; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle at 50% 40%, #272420, #0f0e0c); padding: 26px 56px 52px; overflow: hidden; user-select: none; }
.lb-img, .lb-video { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 8px; box-shadow: 0 20px 50px rgba(0,0,0,.45); transition: transform .16s ease; }
.lb-media.zoomed .lb-img { transition: none; }
.lb-close { position: absolute; right: 14px; top: 14px; z-index: 4; width: 36px; height: 36px; border-radius: 50%; background: rgba(255,255,255,.12); color: #fff; display: grid; place-items: center; backdrop-filter: blur(8px); transition: .15s; }
.lb-close:hover { background: rgba(255,255,255,.24); }
.lb-nav { position: absolute; top: 50%; transform: translateY(-50%); z-index: 4; width: 40px; height: 40px; border-radius: 50%; background: rgba(255,255,255,.12); color: #fff; display: grid; place-items: center; backdrop-filter: blur(8px); transition: all .15s ease; }
.lb-nav:hover { background: rgba(255,255,255,.26); transform: translateY(-50%) scale(1.06); }
.lb-nav.prev { left: 14px; }
.lb-nav.next { right: 14px; }
.lb-media-foot { position: absolute; left: 20px; right: 20px; bottom: 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 11px; color: rgba(255,255,255,.65); z-index: 4; }
.lb-media-foot span { display: inline-flex; align-items: center; gap: 6px; }
.lb-counter { font-style: normal; padding: 1px 6px; border-radius: 99px; background: rgba(255,255,255,.14); color: #fff; font-weight: 600; font-variant-numeric: tabular-nums; }
.lb-zoom-bar { display: inline-flex; align-items: center; gap: 4px; background: rgba(255,255,255,.1); backdrop-filter: blur(8px); border-radius: 99px; padding: 3px 8px; color: #fff; }
.lb-zoom-bar button { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; color: #fff; transition: .14s; }
.lb-zoom-bar button:hover:not(:disabled) { background: rgba(255,255,255,.18); }
.lb-zoom-bar button:disabled { opacity: .35; }
.lb-zoom-bar span { min-width: 36px; text-align: center; font-variant-numeric: tabular-nums; font-size: 11px; }
.lb-panel { width: 348px; flex-shrink: 0; background: var(--panel); color: var(--ink); display: flex; flex-direction: column; overflow: hidden; border-left: 1px solid var(--line); }
.lb-head { display: flex; justify-content: space-between; align-items: flex-start; padding: 20px 20px 14px; border-bottom: 1px solid var(--line); }
.lb-head h3 { margin: 8px 0 0; font-size: 18px; font-weight: 800; letter-spacing: -.02em; }
.lb-body { flex: 1; overflow-y: auto; padding: 16px 20px; }
.lb-label { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .04em; margin-bottom: 8px; }
.copy-link { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--accent-deep); font-weight: 500; }
.lb-prompt { margin: 0 0 14px; font-size: 13px; line-height: 1.75; color: var(--ink-2); white-space: pre-wrap; word-break: break-word; }
.lb-rows { background: var(--panel-soft); border: 1px solid var(--line); border-radius: 12px; padding: 11px 12px; display: flex; flex-direction: column; gap: 8px; }
.lb-rows div { display: flex; justify-content: space-between; gap: 10px; font-size: 11.5px; }
.lb-rows span { color: var(--muted); flex-shrink: 0; }
.lb-rows strong { font-weight: 500; color: var(--ink-2); text-align: right; word-break: break-all; }
.lb-tags { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 12px; }
.lb-actions { padding: 14px 18px 16px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }
.lb-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.lb-grid .btn { font-size: 11.5px; padding: 0 8px; height: 35px; }
.lb-bottom { display: flex; justify-content: space-between; align-items: center; margin-top: 3px; }
.lb-bottom-left { display: flex; align-items: center; gap: 12px; }
.lb-fav { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink-2); font-weight: 500; padding: 4px 2px; transition: color .15s; }
.lb-fav:hover { color: var(--red); }
.lb-fav.active { color: var(--red); font-weight: 600; }
@media (max-width: 780px) {
  .lb-backdrop { padding: 0; }
  .lb-shell { flex-direction: column; height: 100%; border-radius: 0; }
  .lb-media { flex: 0 0 52%; padding: 12px 12px 40px; }
  .lb-panel { width: 100%; flex: 1; }
}
</style>
