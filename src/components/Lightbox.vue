<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import {
  X, Download, FolderPlus, ArrowUpRight, Image as ImageIcon, Sparkles, Copy, Heart,
  Film, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, RotateCcw, ClipboardCopy,
  PanelRightOpen, PanelRightClose, Maximize,
} from 'lucide-vue-next'
import {
  state, srcOf, closeLightbox, downloadCurrent, addHistoryToGallery, addHistoryToCanvas, toast, formatElapsed,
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

const showInfo = ref(false)
const naturalSize = ref({ w: 0, h: 0 })
const imgEl = ref(null)

const zoom = ref(1)
const pan = ref({ x: 0, y: 0 })
const isDragging = ref(false)
let pointerDown = false
let movedDistance = 0
let dragStart = { x: 0, y: 0, px: 0, py: 0 }

const displaySize = computed(() => {
  const w = naturalSize.value.w || item.value?.width || 0
  const h = naturalSize.value.h || item.value?.height || 0
  if (w && h) return `${w} × ${h}`
  return item.value?.ratio || ''
})

function onImgLoad(e) {
  const el = e.target
  if (el?.naturalWidth && el?.naturalHeight) {
    naturalSize.value = { w: el.naturalWidth, h: el.naturalHeight }
  }
}

function resetZoom() {
  zoom.value = 1
  pan.value = { x: 0, y: 0 }
}
function zoomBy(delta) {
  const next = Math.max(0.5, Math.min(5, +(zoom.value + delta).toFixed(2)))
  zoom.value = next
  if (next <= 1) pan.value = { x: 0, y: 0 }
}
function zoomActualPixels() {
  const el = imgEl.value
  if (!el || !el.naturalWidth || !el.clientWidth) {
    zoom.value = 2
    return
  }
  const ratio = el.naturalWidth / el.clientWidth
  if (ratio <= 1.05) {
    zoom.value = zoom.value > 1 ? 1 : 2
  } else {
    zoom.value = Math.min(5, +ratio.toFixed(2))
  }
  pan.value = { x: 0, y: 0 }
}
function toggleZoom() {
  if (isVideo.value) return
  if (zoom.value !== 1) resetZoom()
  else zoom.value = 2
}
function onWheel(e) {
  if (isVideo.value) return
  if (Math.abs(e.deltaY) < 4) return
  const step = zoom.value >= 2 ? 0.35 : 0.2
  zoomBy(e.deltaY < 0 ? step : -step)
}
function onPointerDown(e) {
  if (isVideo.value || e.button !== 0) return
  pointerDown = true
  movedDistance = 0
  dragStart = { x: e.clientX, y: e.clientY, px: pan.value.x, py: pan.value.y }
  if (zoom.value > 1) {
    isDragging.value = true
    e.currentTarget?.setPointerCapture?.(e.pointerId)
  }
}
function onPointerMove(e) {
  if (!pointerDown) return
  const dx = e.clientX - dragStart.x
  const dy = e.clientY - dragStart.y
  movedDistance = Math.hypot(dx, dy)
  if (isDragging.value) {
    pan.value = { x: dragStart.px + dx, y: dragStart.py + dy }
  }
}
function onPointerUp(e) {
  if (!pointerDown) return
  const wasClick = movedDistance < 6
  pointerDown = false
  isDragging.value = false
  try { e.currentTarget?.releasePointerCapture?.(e.pointerId) } catch {}
  if (wasClick && !isVideo.value) {
    toggleZoom()
  }
}

function goDelta(delta) {
  const idx = currentIndex.value + delta
  if (idx < 0 || idx >= list.value.length) return
  const next = list.value[idx]
  state.ui.lightbox = { ...next, src: srcOf(next) }
  resetZoom()
}

watch(() => item.value?.id || item.value?.src, () => {
  resetZoom()
  naturalSize.value = { w: 0, h: 0 }
})

function onKey(e) {
  if (!item.value) return
  if (e.key === 'ArrowLeft') { e.preventDefault(); goDelta(-1) }
  else if (e.key === 'ArrowRight') { e.preventDefault(); goDelta(1) }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(0.35) }
  else if (e.key === '-') { e.preventDefault(); zoomBy(-0.35) }
  else if (e.key === '0') { e.preventDefault(); resetZoom() }
  else if (e.key === 'i' || e.key === 'I') { e.preventDefault(); showInfo.value = !showInfo.value }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function setAsRef() {
  if (!item.value || isVideo.value) return
  const st = state.studio
  if (st.refs.length >= state.settings.autoRefLimit) { toast(`参考图已达上限 ${state.settings.autoRefLimit} 张`, 'info'); return }
  st.refs.push({ id: `ref_${Date.now()}`, assetId: item.value.assetId, src: src.value, name: item.value.prompt?.slice(0, 24) || '参考图' })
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
  if (it.kind === 'video') { state.view = 'studio'; state.studioTab = 'video'; state.studio.mode = 'video'; state.studio.videoPrompt = it.prompt || '' }
  else { state.view = 'studio'; state.studioTab = 'text'; state.studio.mode = 'text'; state.studio.prompt = it.prompt || '' }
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
    <div class="lb-shell" :class="{ 'with-info': showInfo }">
      <div
        class="lb-media"
        :class="{ zoomed: zoom > 1, dragging: isDragging }"
        @click.self="closeLightbox"
        @wheel.prevent="onWheel"
      >
        <!-- 顶部悬浮栏 -->
        <div class="lb-topbar" @click.stop>
          <div class="lb-top-left">
            <span class="lb-pill-badge">
              <Film v-if="isVideo" :size="12" /><ImageIcon v-else :size="12" />
              {{ isVideo ? '视频' : (item.mode === 'edit' ? '图生图' : '全图预览') }}
            </span>
            <span v-if="list.length > 1 && currentIndex >= 0" class="lb-counter">{{ currentIndex + 1 }} / {{ list.length }}</span>
            <span v-if="displaySize" class="lb-meta-chip">{{ displaySize }}</span>
            <span v-if="item.elapsedMs" class="lb-meta-chip">耗时 {{ formatElapsed(item.elapsedMs) }}</span>
            <span v-if="item.model" class="lb-meta-chip hide-sm">{{ item.model }}</span>
          </div>
          <div class="lb-top-right">
            <button
              class="lb-top-btn"
              :class="{ active: showInfo }"
              title="展开 / 收起详情 (I)"
              @click="showInfo = !showInfo"
            >
              <PanelRightClose v-if="showInfo" :size="16" />
              <PanelRightOpen v-else :size="16" />
              <span class="hide-sm">详情</span>
            </button>
            <button class="lb-close" title="关闭 (Esc)" @click="closeLightbox"><X :size="20" /></button>
          </div>
        </div>

        <!-- 左右切换 -->
        <button v-if="hasPrev" class="lb-nav prev" title="上一张 (←)" @click.stop="goDelta(-1)">
          <ChevronLeft :size="24" />
        </button>
        <button v-if="hasNext" class="lb-nav next" title="下一张 (→)" @click.stop="goDelta(1)">
          <ChevronRight :size="24" />
        </button>

        <!-- 媒体主体：全屏无裁切展示 -->
        <video v-if="isVideo" :src="src" controls autoplay playsinline class="lb-video"></video>
        <img
          v-else
          ref="imgEl"
          :src="src"
          alt=""
          class="lb-img"
          :style="{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            cursor: isDragging ? 'grabbing' : (zoom > 1 ? 'grab' : 'zoom-in'),
          }"
          @load="onImgLoad"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          draggable="false"
        />

        <!-- 底部悬浮工具条 -->
        <div class="lb-dock" @click.stop>
          <div v-if="!isVideo" class="lb-dock-group">
            <button title="缩小 (-)" :disabled="zoom <= 0.5" @click="zoomBy(-0.35)"><ZoomOut :size="15" /></button>
            <span class="lb-zoom-val">{{ Math.round(zoom * 100) }}%</span>
            <button title="放大 (+)" :disabled="zoom >= 5" @click="zoomBy(0.35)"><ZoomIn :size="15" /></button>
            <button title="原始像素 1:1" @click="zoomActualPixels"><Maximize :size="14" /></button>
            <button v-if="zoom !== 1" title="适应窗口 (0)" @click="resetZoom"><RotateCcw :size="14" /></button>
          </div>
          <span v-if="!isVideo" class="lb-dock-sep"></span>
          <div class="lb-dock-group">
            <button title="下载原图" @click="downloadCurrent(src, 'wanxiang-' + (item.id || 'art'))"><Download :size="15" /><span class="hide-sm">下载</span></button>
            <button v-if="!isVideo" title="复制图片" @click="copyImage"><ClipboardCopy :size="15" /><span class="hide-sm">复制</span></button>
            <button v-if="!isVideo" title="设为图生图参考图" @click="setAsRef"><ImageIcon :size="15" /><span class="hide-sm">参考图</span></button>
            <button v-if="item.prompt" title="复用提示词" @click="usePrompt"><Sparkles :size="15" /><span class="hide-sm">复用</span></button>
            <button v-if="item.id" title="收藏" :class="{ fav: item.favorite }" @click="toggleFav">
              <Heart :size="15" :fill="item.favorite ? 'currentColor' : 'none'" />
            </button>
          </div>
        </div>
      </div>

      <!-- 可折叠详情抽屉 -->
      <aside v-if="showInfo" class="lb-panel" @click.stop>
        <div class="lb-head">
          <div>
            <span class="badge badge-accent">{{ isVideo ? '视频' : (item.mode === 'edit' ? '图生图' : '文生图') }}</span>
            <h3>{{ isVideo ? '视频详情' : '作品详情' }}</h3>
          </div>
          <button class="icon-btn" title="收起详情 (I)" @click="showInfo = false"><X :size="17" /></button>
        </div>
        <div class="lb-body">
          <div v-if="item.prompt" class="lb-label">提示词 <button class="copy-link" @click="copyPrompt"><Copy :size="11" /> 复制</button></div>
          <p v-if="item.prompt" class="lb-prompt">{{ item.prompt }}</p>
          <div class="lb-rows">
            <div><span>模型</span><strong>{{ item.model || '—' }}</strong></div>
            <div><span>渠道</span><strong>{{ item.channelName || '—' }}</strong></div>
            <div><span>比例</span><strong>{{ item.ratio || '—' }}</strong></div>
            <div v-if="displaySize"><span>尺寸</span><strong>{{ displaySize }}</strong></div>
            <div v-if="item.elapsedMs"><span>执行耗时</span><strong>{{ formatElapsed(item.elapsedMs) }}</strong></div>
            <div v-if="item.createdAt"><span>时间</span><strong>{{ fmt(item.createdAt) }}</strong></div>
            <div v-if="item.duration"><span>时长</span><strong>{{ item.duration }} 秒</strong></div>
          </div>
          <div v-if="(item.tags || []).length" class="lb-tags">
            <span v-for="t in item.tags" :key="t" class="badge">{{ t }}</span>
          </div>
        </div>
        <div class="lb-actions">
          <button v-if="item.prompt" class="btn btn-accent btn-lg" @click="usePrompt"><Sparkles :size="16" /> 复用提示词创作</button>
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
            <span class="muted small">点击图片缩放 · 滚轮放大</span>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.lb-backdrop {
  position: fixed; inset: 0; z-index: 600;
  background: rgba(10, 10, 11, .92);
  backdrop-filter: blur(14px);
  display: flex; align-items: stretch; justify-content: stretch;
  animation: fadein .16s ease;
}
@keyframes fadein { from { opacity: 0; } }

.lb-shell {
  width: 100%; height: 100%;
  display: flex; overflow: hidden;
}

.lb-media {
  flex: 1; min-width: 0; height: 100%;
  position: relative;
  display: flex; align-items: center; justify-content: center;
  padding: 58px 64px 72px;
  overflow: hidden; user-select: none;
  touch-action: none;
}

.lb-img, .lb-video {
  max-width: 100%; max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, .55);
  transition: transform .16s cubic-bezier(.2, .8, .2, 1);
  will-change: transform;
}
.lb-media.dragging .lb-img { transition: none; }

/* 顶部悬浮栏 */
.lb-topbar {
  position: absolute; top: 0; left: 0; right: 0; z-index: 6;
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 16px;
  background: linear-gradient(180deg, rgba(10, 10, 11, .72), transparent);
  pointer-events: none;
}
.lb-top-left, .lb-top-right {
  display: flex; align-items: center; gap: 8px;
  pointer-events: auto;
}
.lb-pill-badge {
  display: inline-flex; align-items: center; gap: 5px;
  height: 28px; padding: 0 10px; border-radius: 99px;
  background: rgba(255, 255, 255, .12); color: #fff;
  backdrop-filter: blur(10px); font-size: 12px; font-weight: 600;
}
.lb-counter {
  height: 28px; padding: 0 10px; border-radius: 99px;
  display: inline-flex; align-items: center;
  background: rgba(255, 255, 255, .16); color: #fff;
  font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums;
  backdrop-filter: blur(10px);
}
.lb-meta-chip {
  height: 28px; padding: 0 10px; border-radius: 99px;
  display: inline-flex; align-items: center;
  background: rgba(255, 255, 255, .08); color: rgba(255, 255, 255, .78);
  font-size: 11.5px; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  backdrop-filter: blur(10px);
}
.lb-top-btn {
  height: 36px; padding: 0 12px; border-radius: 99px;
  display: inline-flex; align-items: center; gap: 6px;
  background: rgba(255, 255, 255, .12); color: #fff;
  font-size: 12.5px; font-weight: 500;
  backdrop-filter: blur(10px); transition: .15s;
}
.lb-top-btn:hover { background: rgba(255, 255, 255, .22); }
.lb-top-btn.active { background: rgba(255, 106, 61, .88); color: #fff; }

.lb-close {
  width: 36px; height: 36px; border-radius: 50%;
  background: rgba(255, 255, 255, .12); color: #fff;
  display: grid; place-items: center;
  backdrop-filter: blur(10px); transition: .15s;
}
.lb-close:hover { background: rgba(255, 255, 255, .26); }

/* 左右切换 */
.lb-nav {
  position: absolute; top: 50%; transform: translateY(-50%); z-index: 5;
  width: 44px; height: 44px; border-radius: 50%;
  background: rgba(255, 255, 255, .12); color: #fff;
  display: grid; place-items: center;
  backdrop-filter: blur(10px); transition: all .15s ease;
}
.lb-nav:hover { background: rgba(255, 255, 255, .26); transform: translateY(-50%) scale(1.06); }
.lb-nav.prev { left: 16px; }
.lb-nav.next { right: 16px; }

/* 底部悬浮工具条 */
.lb-dock {
  position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 6;
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 10px; border-radius: 99px;
  background: rgba(24, 24, 27, .82);
  border: 1px solid rgba(255, 255, 255, .14);
  backdrop-filter: blur(14px);
  box-shadow: 0 12px 32px rgba(0, 0, 0, .45);
  max-width: calc(100% - 24px);
}
.lb-dock-group { display: inline-flex; align-items: center; gap: 3px; }
.lb-dock-sep { width: 1px; height: 18px; background: rgba(255, 255, 255, .16); margin: 0 3px; }
.lb-dock button {
  height: 30px; min-width: 30px; padding: 0 8px; border-radius: 99px;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  color: rgba(255, 255, 255, .9); font-size: 12px; font-weight: 500;
  transition: .14s; white-space: nowrap;
}
.lb-dock button:hover:not(:disabled) { background: rgba(255, 255, 255, .16); color: #fff; }
.lb-dock button:disabled { opacity: .32; cursor: not-allowed; }
.lb-dock button.fav { color: #ff5b69; }
.lb-zoom-val {
  min-width: 42px; text-align: center;
  color: rgba(255, 255, 255, .86); font-size: 11.5px; font-variant-numeric: tabular-nums;
}

/* 可折叠右侧详情面板 */
.lb-panel {
  width: 356px; flex-shrink: 0;
  background: var(--panel); color: var(--ink);
  display: flex; flex-direction: column; overflow: hidden;
  border-left: 1px solid var(--line);
  animation: slideIn .18s cubic-bezier(.2, .8, .2, 1);
}
@keyframes slideIn { from { opacity: 0; transform: translateX(20px); } }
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
  .lb-media { padding: 54px 12px 68px; }
  .lb-nav { width: 36px; height: 36px; }
  .lb-nav.prev { left: 8px; }
  .lb-nav.next { right: 8px; }
  .hide-sm { display: none; }
  .lb-dock { padding: 4px 8px; gap: 4px; }
  .lb-dock button { padding: 0 7px; }
  .lb-panel {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 10;
    width: 100%; max-height: 70vh;
    border-left: 0; border-top: 1px solid var(--line);
    border-radius: 18px 18px 0 0;
    box-shadow: 0 -16px 40px rgba(0, 0, 0, .4);
    animation: slideUp .2s cubic-bezier(.2, .8, .2, 1);
  }
  @keyframes slideUp { from { opacity: 0; transform: translateY(24px); } }
}
</style>
