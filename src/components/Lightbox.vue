<script setup>
import { computed } from 'vue'
import {
  X, Download, FolderPlus, ArrowUpRight, Image as ImageIcon, Sparkles, Copy, Heart, Trash2,
  Clock3, Film, Box, RotateCcw,
} from 'lucide-vue-next'
import {
  state, srcOf, closeLightbox, downloadCurrent, addHistoryToGallery, addHistoryToCanvas, toast,
} from '../store.js'

const item = computed(() => state.ui.lightbox)
const src = computed(() => item.value ? (item.value.src || srcOf(item.value)) : '')
const isVideo = computed(() => item.value?.kind === 'video')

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
function fmt(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
</script>

<template>
  <div v-if="item" class="lb-backdrop" @click.self="closeLightbox">
    <div class="lb-shell">
      <div class="lb-media" @click.self="closeLightbox">
        <button class="lb-close" @click="closeLightbox"><X :size="20" /></button>
        <video v-if="isVideo" :src="src" controls autoplay playsinline class="lb-video"></video>
        <img v-else :src="src" alt="" class="lb-img" />
        <div class="lb-media-foot">
          <span><Film v-if="isVideo" :size="12" /><ImageIcon v-else :size="12" /> {{ isVideo ? '视频作品' : '高清原图' }}</span>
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
            <button class="btn" @click="addGallery"><FolderPlus :size="14" /> 加入素材库</button>
            <button class="btn" :disabled="isVideo" @click="setAsRef"><ImageIcon :size="14" /> 设为参考图</button>
            <button class="btn" @click="openCanvas"><ArrowUpRight :size="14" /> 加入画布</button>
          </div>
          <div class="lb-bottom">
            <button class="lb-fav" @click="toggleFav"><Heart :size="14" :fill="item.favorite ? 'currentColor' : 'none'" /> {{ item.favorite ? '已收藏' : '收藏作品' }}</button>
            <span class="muted small">Esc 关闭</span>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.lb-backdrop { position: fixed; inset: 0; z-index: 600; background: rgba(14, 12, 10, .78); backdrop-filter: blur(10px); display: flex; align-items: center; justify-content: center; padding: 26px; animation: fadein .18s ease; }
@keyframes fadein { from { opacity: 0; } }
.lb-shell { width: min(1180px, 100%); height: min(780px, 100%); background: #151311; border-radius: 20px; overflow: hidden; display: flex; box-shadow: 0 34px 100px rgba(0,0,0,.55); animation: rise .22s ease; }
@keyframes rise { from { opacity: 0; transform: translateY(12px) scale(.985); } }
.lb-media { flex: 1; min-width: 0; position: relative; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle at 50% 40%, #2a2622, #11100e); padding: 26px 26px 44px; }
.lb-img, .lb-video { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 8px; box-shadow: 0 20px 50px rgba(0,0,0,.4); }
.lb-close { position: absolute; right: 14px; top: 14px; z-index: 3; width: 36px; height: 36px; border-radius: 50%; background: rgba(255,255,255,.12); color: #fff; display: grid; place-items: center; backdrop-filter: blur(8px); transition: .15s; }
.lb-close:hover { background: rgba(255,255,255,.22); }
.lb-media-foot { position: absolute; left: 24px; right: 24px; bottom: 14px; display: flex; justify-content: space-between; font-size: 11px; color: rgba(255,255,255,.55); }
.lb-media-foot span { display: inline-flex; align-items: center; gap: 5px; }
.lb-panel { width: 340px; flex-shrink: 0; background: #fff; display: flex; flex-direction: column; overflow: hidden; }
.lb-head { display: flex; justify-content: space-between; align-items: flex-start; padding: 20px 20px 14px; border-bottom: 1px solid var(--line); }
.lb-head h3 { margin: 8px 0 0; font-size: 18px; font-weight: 800; letter-spacing: -.02em; }
.lb-body { flex: 1; overflow-y: auto; padding: 16px 20px; }
.lb-label { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .04em; margin-bottom: 8px; }
.copy-link { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--accent-deep); font-weight: 500; }
.lb-prompt { margin: 0 0 14px; font-size: 13px; line-height: 1.75; color: var(--ink-2); white-space: pre-wrap; word-break: break-word; }
.lb-rows { background: #faf8f5; border: 1px solid #f0ece6; border-radius: 12px; padding: 11px 12px; display: flex; flex-direction: column; gap: 8px; }
.lb-rows div { display: flex; justify-content: space-between; gap: 10px; font-size: 11.5px; }
.lb-rows span { color: var(--muted-2); flex-shrink: 0; }
.lb-rows strong { font-weight: 500; color: var(--ink-2); text-align: right; word-break: break-all; }
.lb-tags { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 12px; }
.lb-actions { padding: 14px 18px 16px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }
.lb-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.lb-grid .btn { font-size: 11.5px; padding: 0 8px; height: 35px; }
.lb-bottom { display: flex; justify-content: space-between; align-items: center; margin-top: 3px; }
.lb-fav { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink-2); font-weight: 500; padding: 4px 2px; }
.lb-fav:hover { color: #e44848; }
@media (max-width: 780px) {
  .lb-backdrop { padding: 0; }
  .lb-shell { flex-direction: column; height: 100%; border-radius: 0; }
  .lb-media { flex: 0 0 52%; padding: 12px 12px 32px; }
  .lb-panel { width: 100%; flex: 1; }
}
</style>
