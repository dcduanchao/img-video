<script setup>
import { computed, ref, reactive } from 'vue'
import {
  Search, LayoutGrid, Columns3, CheckSquare, Square, Heart, Download, Trash2, FolderPlus,
  Image as ImageIcon, Film, Play, X, Plus, SlidersHorizontal, Maximize2, Images, Tag, Sparkles,
  ArrowUpRight, Check, ChevronDown, Clock3, Star, Filter, Eraser, Upload,
} from 'lucide-vue-next'
import {
  state, srcOf, openLightbox, toggleGalleryFavorite, removeGalleryItem, updateGalleryTags,
  addHistoryToCanvas, downloadCurrent, srcOf as resolveSrc, toast, formatElapsed,
} from '../store.js'

const search = ref('')
const category = ref('all')
const model = ref('all')
const ratio = ref('all')
const tag = ref('all')
const sort = ref('newest')
const layout = ref('masonry')
const selectMode = ref(false)
const selectedIds = ref(new Set())
const showClearConfirm = ref(false)
const tagModal = reactive({ open: false, text: '', items: [] })
const detailId = ref(null)

const items = computed(() => state.gallery)
const models = computed(() => {
  const map = new Map()
  for (const g of items.value) map.set(g.model, (map.get(g.model) || 0) + 1)
  return [...map.entries()].sort((a, b) => b[1] - a[1])
})
const ratios = computed(() => {
  const map = new Map()
  for (const g of items.value) if (g.ratio) map.set(g.ratio, (map.get(g.ratio) || 0) + 1)
  return [...map.entries()]
})
const allTags = computed(() => {
  const map = new Map()
  for (const g of items.value) for (const t of g.tags || []) map.set(t, (map.get(t) || 0) + 1)
  return [...map.entries()].sort((a, b) => b[1] - a[1])
})
const counts = computed(() => ({
  all: items.value.length,
  image: items.value.filter((g) => g.kind !== 'video').length,
  video: items.value.filter((g) => g.kind === 'video').length,
  text: items.value.filter((g) => g.kind !== 'video' && g.mode !== 'edit').length,
  edit: items.value.filter((g) => g.mode === 'edit').length,
}))

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  let list = items.value.filter((g) => {
    if (category.value === 'video' && g.kind !== 'video') return false
    if (category.value === 'image' && g.kind === 'video') return false
    if (category.value === 'text' && (g.kind === 'video' || g.mode === 'edit')) return false
    if (category.value === 'edit' && g.mode !== 'edit') return false
    if (model.value !== 'all' && g.model !== model.value) return false
    if (ratio.value !== 'all' && g.ratio !== ratio.value) return false
    if (tag.value !== 'all' && !(g.tags || []).includes(tag.value)) return false
    if (q && !(`${g.prompt} ${g.model} ${g.channelName || ''} ${(g.tags || []).join(' ')}`.toLowerCase().includes(q))) return false
    return true
  })
  if (sort.value === 'newest') list = [...list].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
  else if (sort.value === 'oldest') list = [...list].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
  else if (sort.value === 'favorite') list = [...list].sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite) || new Date(b.createdAt) - new Date(a.createdAt))
  else if (sort.value === 'model') list = [...list].sort((a, b) => String(a.model).localeCompare(String(b.model)))
  return list
})
const selectedItems = computed(() => items.value.filter((g) => selectedIds.value.has(g.id)))
const detail = computed(() => items.value.find((g) => g.id === detailId.value) || null)

function aspectOf(g) {
  if (g.width && g.height) return `${g.width} / ${g.height}`
  const [a, b] = String(g.ratio || '1:1').split(':').map(Number)
  if (a && b) return `${a} / ${b}`
  return '1 / 1'
}
function fmtDate(iso) {
  const d = new Date(iso)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}
function toggleSelect(id) {
  const next = new Set(selectedIds.value)
  next.has(id) ? next.delete(id) : next.add(id)
  selectedIds.value = next
}
function selectAll() {
  selectedIds.value = new Set(filtered.value.map((g) => g.id))
}
function clearSelection() {
  selectedIds.value = new Set()
  selectMode.value = false
}
function setAsRef(item) {
  if (item.kind === 'video') { toast('视频不能设为图片参考，可加入画布拼接', 'info'); return }
  if (state.studio.refs.length >= state.settings.autoRefLimit) { toast(`参考图已达上限 ${state.settings.autoRefLimit} 张`, 'info'); return }
  state.studio.refs.push({ id: `ref_${Date.now()}_${Math.random()}`, assetId: item.assetId, src: item.src, name: item.prompt?.slice(0, 24) || '素材库图片' })
  state.view = 'studio'; state.studioTab = 'edit'; state.studio.mode = 'edit'
  toast('已设为图生图参考图')
}
function useAsPrompt(item) {
  if (item.kind === 'video') { state.view = 'studio'; state.studioTab = 'video'; state.studio.mode = 'video'; state.studio.videoPrompt = item.prompt }
  else { state.view = 'studio'; state.studioTab = 'text'; state.studio.mode = 'text'; state.studio.prompt = item.prompt }
  toast('提示词已带入工作台', 'info', 1500)
}
function deleteOne(item) {
  if (!window.confirm('从素材库移除这件作品？原始历史记录不会受影响。')) return
  removeGalleryItem(item)
  const next = new Set(selectedIds.value); next.delete(item.id); selectedIds.value = next
  if (detailId.value === item.id) detailId.value = null
  toast('已从素材库移除')
}
function openTagEditor(list) {
  if (!list.length) { toast('先选择要编辑标签的作品', 'info'); return }
  tagModal.open = true; tagModal.text = ''; tagModal.items = list.map((x) => x.id)
}
function saveTags() {
  const tags = tagModal.text.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
  for (const id of tagModal.items) {
    const g = items.value.find((x) => x.id === id)
    if (!g) continue
    if (tags.length) updateGalleryTags(g, [...new Set([...(g.tags || []), ...tags])])
  }
  tagModal.open = false
  toast(tags.length ? `已为 ${tagModal.items.length} 件作品添加标签` : '未输入标签', tags.length ? 'success' : 'info')
}
function bulkFavorite() {
  for (const g of selectedItems.value) if (!g.favorite) g.favorite = true
  toast(`已收藏 ${selectedItems.value.length} 件作品`)
}
function bulkDelete() {
  if (!selectedItems.value.length) return
  if (!window.confirm(`从素材库移除选中的 ${selectedItems.value.length} 件作品？`)) return
  for (const g of selectedItems.value) removeGalleryItem(g)
  clearSelection()
  toast('已移除选中作品')
}
function bulkCanvas() {
  for (const g of selectedItems.value) addHistoryToCanvas(g)
  state.view = 'canvas'
}
function clearGallery() {
  items.value.splice(0, items.value.length)
  showClearConfirm.value = false
  clearSelection()
  toast('素材库已清空')
}
function resetFilters() {
  search.value = ''; category.value = 'all'; model.value = 'all'; ratio.value = 'all'; tag.value = 'all'; sort.value = 'newest'
}
function removeTag(g, t) {
  updateGalleryTags(g, (g.tags || []).filter((x) => x !== t))
}
</script>

<template>
  <div class="gallery page">
    <div class="gallery-top">
      <div class="title-line">
        <h1 class="page-title">素材库 <span class="title-count">· 共 {{ items.length }} 件</span></h1>
        <div class="title-actions">
          <div class="g-search"><Search :size="15" /><input v-model="search" placeholder="搜索提示词、模型或标签…" /></div>
          <button class="btn btn-sm" :class="{ 'btn-dark': selectMode }" :disabled="!items.length" @click="selectMode = !selectMode; if (!selectMode) clearSelection()"><CheckSquare :size="14" /> {{ selectMode ? '退出多选' : '选择作品' }}</button>
          <div class="layout-toggle">
            <button :class="{ active: layout === 'masonry' }" title="瀑布流" @click="layout = 'masonry'"><Columns3 :size="15" /></button>
            <button :class="{ active: layout === 'grid' }" title="整齐网格" @click="layout = 'grid'"><LayoutGrid :size="15" /></button>
          </div>
          <select v-model="sort" class="sort-select">
            <option value="newest">最新发布</option><option value="oldest">最早发布</option><option value="favorite">收藏优先</option><option value="model">按模型</option>
          </select>
          <button class="btn btn-sm" title="清空素材库" @click="showClearConfirm = true"><Eraser :size="14" /> 清空</button>
        </div>
      </div>
    </div>

    <div class="gallery-body">
      <aside class="gallery-filters">
        <div class="filter-title"><Filter :size="14" /> 分类</div>
        <div class="filter-list">
          <button :class="{ active: category === 'all' }" @click="category = 'all'"><span>全部作品</span><em>{{ counts.all }}</em></button>
          <button :class="{ active: category === 'text' }" @click="category = 'text'"><span>文生图</span><em>{{ counts.text }}</em></button>
          <button :class="{ active: category === 'edit' }" @click="category = 'edit'"><span>图生图</span><em>{{ counts.edit }}</em></button>
          <button :class="{ active: category === 'video' }" @click="category = 'video'"><span>视频作品</span><em>{{ counts.video }}</em></button>
        </div>
        <div class="filter-title" style="margin-top: 22px">模型</div>
        <div class="filter-list">
          <button :class="{ active: model === 'all' }" @click="model = 'all'"><span>全部模型</span><em>{{ counts.all }}</em></button>
          <button v-for="[name, n] in models" :key="name" :class="{ active: model === name }" :title="name" @click="model = name"><span>{{ name }}</span><em>{{ n }}</em></button>
        </div>
        <div class="filter-title" style="margin-top: 22px">画面比例</div>
        <div class="tag-cloud">
          <button class="chip chip-soft" :class="{ active: ratio === 'all' }" @click="ratio = 'all'">全部</button>
          <button v-for="[r, n] in ratios" :key="r" class="chip chip-soft" :class="{ active: ratio === r }" @click="ratio = r">{{ r }}</button>
        </div>
        <div class="filter-title" style="margin-top: 22px">标签</div>
        <div class="tag-cloud">
          <button class="chip chip-soft" :class="{ active: tag === 'all' }" @click="tag = 'all'">全部</button>
          <button v-for="[t, n] in allTags" :key="t" class="chip chip-soft" :class="{ active: tag === t }" @click="tag = t">{{ t }} · {{ n }}</button>
        </div>
        <button v-if="search || category !== 'all' || model !== 'all' || ratio !== 'all' || tag !== 'all'" class="reset-filters" @click="resetFilters"><X :size="12" /> 清除全部筛选</button>
        <div class="filter-tip">
          <Sparkles :size="14" />
          <p>收藏的图片可在生图工作台被设为参考图，也可以拖入无限画布继续生成与拼接。</p>
        </div>
      </aside>

      <main class="gallery-main">
        <div v-if="selectMode" class="select-bar">
          <span>已选 <strong>{{ selectedItems.length }}</strong> 件</span>
          <button class="link" @click="selectAll">全选当前 {{ filtered.length }} 件</button>
          <button class="btn btn-sm" :disabled="!selectedItems.length" @click="openTagEditor(selectedItems)"><Tag :size="13" /> 批量标签</button>
          <button class="btn btn-sm" :disabled="!selectedItems.length" @click="bulkFavorite"><Heart :size="13" /> 收藏</button>
          <button class="btn btn-sm" :disabled="!selectedItems.length" @click="bulkCanvas"><ArrowUpRight :size="13" /> 加入画布</button>
          <button class="btn btn-sm danger" :disabled="!selectedItems.length" @click="bulkDelete"><Trash2 :size="13" /> 移除</button>
          <button class="icon-btn" style="margin-left: auto" @click="clearSelection"><X :size="16" /></button>
        </div>

        <div v-if="!items.length" class="empty-gallery">
          <div class="empty-art"><Images :size="34" /></div>
          <h3>素材库还是空的</h3>
          <p>在生图工作台生成作品后，点击卡片上的「加入素材库」就会出现在这里。</p>
          <button class="btn btn-dark" @click="state.view = 'studio'; state.studioTab = 'text'"><Sparkles :size="14" /> 去创作第一张</button>
        </div>
        <div v-else-if="!filtered.length" class="empty-gallery">
          <div class="empty-art"><Search :size="30" /></div>
          <h3>没有找到匹配的作品</h3>
          <p>换一个关键词，或清除筛选条件再看看。</p>
          <button class="btn" @click="resetFilters"><X :size="14" /> 清除筛选</button>
        </div>

        <template v-else>
          <div class="grid-caption"><span>共 {{ filtered.length }} 件</span><span class="dot"></span><span>{{ layout === 'masonry' ? '瀑布流' : '整齐网格' }}</span></div>
          <div class="works" :class="[layout]">
            <article v-for="g in filtered" :key="g.id" class="work-card" :class="{ selected: selectedIds.has(g.id), detail: detailId === g.id }" @click="selectMode ? toggleSelect(g.id) : (detailId = g.id)">
              <div class="work-art" :style="{ aspectRatio: aspectOf(g), cursor: selectMode ? 'pointer' : 'zoom-in' }" @click.stop="selectMode ? toggleSelect(g.id) : openLightbox(g, filtered)">
                <video v-if="g.kind === 'video'" :src="srcOf(g)" muted playsinline preload="metadata"></video>
                <img v-else :src="srcOf(g)" alt="" loading="lazy" />
                <div class="work-shade"></div>
                <span class="type-pill"><Film v-if="g.kind === 'video'" :size="11" /><ImageIcon v-else :size="11" /> {{ g.kind === 'video' ? '视频' : (g.mode === 'edit' ? '图生图' : '文生图') }}</span>
                <button v-if="selectMode" class="check-pill" :class="{ on: selectedIds.has(g.id) }" @click.stop="toggleSelect(g.id)"><Check v-if="selectedIds.has(g.id)" :size="13" /></button>
                <button v-else class="heart-btn" :class="{ on: g.favorite }" @click.stop="toggleGalleryFavorite(g)"><Heart :size="15" :fill="g.favorite ? 'currentColor' : 'none'" /></button>
                <span v-if="g.kind === 'video'" class="video-play"><Play :size="22" fill="currentColor" /></span>
                <div class="work-hover">
                  <button title="加入画布" @click.stop="addHistoryToCanvas(g)"><ArrowUpRight :size="15" /></button>
                  <button title="设为参考图" :disabled="g.kind === 'video'" @click.stop="setAsRef(g)"><ImageIcon :size="15" /></button>
                  <button title="下载" @click.stop="downloadCurrent(srcOf(g), 'wanxiang-gallery-' + g.id)"><Download :size="15" /></button>
                  <button title="删除" @click.stop="deleteOne(g)"><Trash2 :size="15" /></button>
                </div>
              </div>
              <div class="work-body">
                <p class="work-prompt">{{ g.prompt }}</p>
                <div class="work-meta">
                  <span class="work-model">{{ g.model }}</span>
                  <span class="work-date"><Clock3 :size="11" /> {{ fmtDate(g.createdAt) }}</span>
                </div>
                <div v-if="(g.tags || []).length" class="work-tags">
                  <button v-for="t in g.tags" :key="t" class="work-tag" @click.stop="tag = t"># {{ t }}<X :size="10" class="tag-x" @click.stop="removeTag(g, t)" /></button>
                </div>
              </div>
            </article>
          </div>
        </template>
      </main>

      <!-- 右侧详情 -->
      <Transition name="fade">
        <aside v-if="detail" class="detail-panel">
          <div class="detail-head">
            <div><h3>作品详情</h3><span class="badge">{{ detail.kind === 'video' ? '视频' : (detail.mode === 'edit' ? '图生图' : '文生图') }}</span></div>
            <button class="icon-btn" @click="detailId = null"><X :size="16" /></button>
          </div>
          <div class="detail-media" @click="openLightbox(detail, filtered)">
            <video v-if="detail.kind === 'video'" :src="srcOf(detail)" controls playsinline></video>
            <img v-else :src="srcOf(detail)" alt="" />
          </div>
          <div class="detail-info">
            <div class="detail-tags">
              <span v-if="detail.favorite" class="badge badge-accent"><Star :size="10" fill="currentColor" /> 已收藏</span>
            </div>
            <p class="detail-prompt">{{ detail.prompt }}</p>
            <div class="detail-rows">
              <div><span>模型</span><strong>{{ detail.model }}</strong></div>
              <div><span>渠道</span><strong>{{ detail.channelName || '—' }}</strong></div>
              <div><span>比例</span><strong>{{ detail.ratio || '—' }}</strong></div>
              <div v-if="detail.elapsedMs"><span>执行耗时</span><strong>{{ formatElapsed(detail.elapsedMs) }}</strong></div>
              <div><span>创建时间</span><strong>{{ fmtDate(detail.createdAt) }}</strong></div>
            </div>
            <div class="detail-tag-edit">
              <div class="field-label"><span>标签</span><button class="link" @click="openTagEditor([detail])"><Plus :size="11" /> 编辑标签</button></div>
              <div class="detail-tag-list">
                <span v-for="t in detail.tags || []" :key="t" class="badge">{{ t }}</span>
                <span v-if="!(detail.tags || []).length" class="muted small">还没有标签</span>
              </div>
            </div>
            <div class="detail-actions">
              <button class="btn btn-sm" @click="useAsPrompt(detail)"><Sparkles :size="13" /> 复用提示词</button>
              <button class="btn btn-sm" :disabled="detail.kind === 'video'" @click="setAsRef(detail)"><ImageIcon :size="13" /> 设为参考</button>
              <button class="btn btn-sm" @click="downloadCurrent(srcOf(detail), 'wanxiang-gallery-' + detail.id)"><Download :size="13" /> 下载</button>
              <button class="btn btn-sm" @click="addHistoryToCanvas(detail)"><ArrowUpRight :size="13" /> 加入画布</button>
              <button class="btn btn-sm" @click="toggleGalleryFavorite(detail)"><Heart :size="13" :fill="detail.favorite ? 'currentColor' : 'none'" /> {{ detail.favorite ? '取消收藏' : '收藏' }}</button>
              <button class="btn btn-sm danger" @click="deleteOne(detail)"><Trash2 :size="13" /> 移除</button>
            </div>
          </div>
        </aside>
      </Transition>
    </div>

    <!-- 标签弹窗 -->
    <Transition name="fade">
      <div v-if="tagModal.open" class="modal-layer" @click.self="tagModal.open = false">
        <div class="mini-modal">
          <div class="mini-modal-head"><h3><Tag :size="15" /> 添加标签</h3><button class="icon-btn" @click="tagModal.open = false"><X :size="16" /></button></div>
          <p class="muted small">为选中的 {{ tagModal.items.length }} 件作品添加标签，多个标签用空格或逗号分隔。</p>
          <input v-model="tagModal.text" class="input" placeholder="例如：海报 电商 秋日" autofocus @keyup.enter="saveTags" />
          <div class="mini-modal-actions"><button class="btn" @click="tagModal.open = false">取消</button><button class="btn btn-dark" @click="saveTags">添加标签</button></div>
        </div>
      </div>
    </Transition>

    <!-- 清空确认 -->
    <Transition name="fade">
      <div v-if="showClearConfirm" class="modal-layer" @click.self="showClearConfirm = false">
        <div class="mini-modal">
          <div class="mini-modal-head"><h3><Trash2 :size="15" /> 清空素材库？</h3><button class="icon-btn" @click="showClearConfirm = false"><X :size="16" /></button></div>
          <p class="muted small" style="line-height: 1.7">素材库中的 {{ items.length }} 件作品会全部移除；已生成的历史记录与画布里的作品仍会保留。</p>
          <div class="mini-modal-actions"><button class="btn" @click="showClearConfirm = false">取消</button><button class="btn danger-solid" @click="clearGallery">确认清空</button></div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.gallery { background: #f7f6f3; }
.gallery-top { padding: 18px 24px 12px; flex-shrink: 0; }
.title-line { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.title-count { font-size: 13px; font-weight: 500; color: var(--muted); letter-spacing: 0; margin-left: 4px; }
.title-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.g-search { display: flex; align-items: center; gap: 6px; height: 34px; width: 208px; padding: 0 10px; background: #fff; border: 1px solid var(--line); border-radius: 9px; color: var(--muted); }
.g-search input { border: 0; outline: none; background: transparent; width: 100%; font-size: 12px; }
.g-search:focus-within { border-color: #ffb69e; box-shadow: 0 0 0 3px rgba(255,106,61,.08); }
.layout-toggle { display: flex; background: #efebe5; padding: 3px; border-radius: 9px; gap: 2px; }
.layout-toggle button { width: 29px; height: 27px; border-radius: 7px; display: grid; place-items: center; color: var(--muted); }
.layout-toggle button.active { background: #fff; color: var(--ink); box-shadow: 0 1px 4px rgba(0,0,0,.1); }
.sort-select { height: 32px; border: 1px solid var(--line); border-radius: 9px; background: #fff; padding: 0 8px; font-size: 12px; color: var(--ink-2); outline: none; }
.gallery-body { flex: 1; min-height: 0; display: flex; gap: 16px; padding: 0 24px 22px; overflow: hidden; }
.gallery-filters { width: 206px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 15px; padding: 16px 13px; overflow-y: auto; box-shadow: var(--shadow-sm); align-self: flex-start; max-height: 100%; }
.filter-title { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700; color: var(--muted-2); letter-spacing: .04em; text-transform: uppercase; margin-bottom: 8px; padding: 0 5px; }
.filter-list { display: flex; flex-direction: column; gap: 1px; }
.filter-list button { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 31px; padding: 0 9px; border-radius: 8px; font-size: 12px; color: var(--ink-2); text-align: left; }
.filter-list button:hover { background: #f8f6f2; }
.filter-list button.active { background: #fff3ec; color: var(--accent-deep); font-weight: 600; }
.filter-list button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.filter-list button em { font-style: normal; font-size: 10.5px; color: var(--muted-2); flex-shrink: 0; }
.filter-list button.active em { color: var(--accent-deep); }
.tag-cloud { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 4px; }
.tag-cloud .chip { height: 26px; padding: 0 8px; font-size: 10.5px; }
.reset-filters { display: flex; align-items: center; gap: 4px; margin: 16px 4px 0; font-size: 11px; color: var(--muted); }
.reset-filters:hover { color: var(--accent-deep); }
.filter-tip { display: flex; gap: 7px; margin-top: 20px; padding: 10px; border-radius: 10px; background: #fbf7f2; color: #a88165; }
.filter-tip p { margin: 0; font-size: 10.5px; line-height: 1.6; }
.gallery-main { flex: 1; min-width: 0; overflow-y: auto; padding: 1px 4px 14px 2px; }
.grid-caption { display: flex; align-items: center; gap: 7px; font-size: 11px; color: var(--muted-2); margin: 1px 0 10px 2px; }
.grid-caption .dot { width: 3px; height: 3px; border-radius: 50%; background: #cbc5bc; }
.select-bar { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; background: #fff; border: 1px solid var(--line); padding: 8px 10px; border-radius: 12px; margin-bottom: 11px; box-shadow: var(--shadow-sm); font-size: 12px; }
.select-bar .link { color: var(--accent-deep); font-size: 11.5px; font-weight: 500; }
.select-bar .link:hover { text-decoration: underline; }
.btn.danger { color: #c4393e; }
.btn.danger:hover { background: #fff1f1; border-color: #ffd2d3; }
.danger-solid { background: #d9484d; color: #fff; border-color: #d9484d; }
.danger-solid:hover { background: #c43d42; color: #fff; }
.works.masonry { column-count: 4; column-gap: 13px; }
.works.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; align-items: start; }
.work-card { break-inside: avoid; margin-bottom: 13px; background: #fff; border: 1px solid var(--line); border-radius: 14px; overflow: hidden; box-shadow: var(--shadow-sm); cursor: pointer; transition: .18s; }
.works.grid .work-card { margin-bottom: 0; }
.work-card:hover { box-shadow: var(--shadow); border-color: #e0d9cf; transform: translateY(-2px); }
.work-card.selected { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(255,106,61,.16); }
.work-card.detail { border-color: #ffcaa9; box-shadow: 0 0 0 2px rgba(255,106,61,.13); }
.works.grid .work-art { aspect-ratio: 4 / 3 !important; }
.work-art { position: relative; overflow: hidden; background: #eeeae4; width: 100%; }
.work-art img, .work-art video { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .45s ease; }
.work-card:hover .work-art img, .work-card:hover .work-art video { transform: scale(1.035); }
.work-shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,.14) 0%, transparent 28%, transparent 65%, rgba(0,0,0,.25) 100%); opacity: .55; pointer-events: none; }
.type-pill { position: absolute; left: 9px; top: 9px; display: inline-flex; align-items: center; gap: 3px; padding: 3px 7px; border-radius: 6px; font-size: 10px; font-weight: 600; color: #fff; background: rgba(20,18,15,.55); backdrop-filter: blur(7px); }
.heart-btn { position: absolute; right: 9px; top: 9px; width: 27px; height: 27px; border-radius: 50%; background: rgba(255,255,255,.84); color: var(--ink-2); display: grid; place-items: center; backdrop-filter: blur(7px); transition: .15s; }
.heart-btn:hover { background: #fff; transform: scale(1.06); }
.heart-btn.on { color: #f05454; background: #fff; }
.check-pill { position: absolute; right: 9px; top: 9px; width: 25px; height: 25px; border-radius: 8px; background: rgba(255,255,255,.86); border: 1.5px solid rgba(0,0,0,.18); display: grid; place-items: center; color: #fff; backdrop-filter: blur(7px); }
.check-pill.on { background: var(--accent); border-color: var(--accent); box-shadow: 0 3px 10px rgba(255,106,61,.3); }
.video-play { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 46px; height: 46px; border-radius: 50%; background: rgba(255,255,255,.9); color: #171614; display: grid; place-items: center; padding-left: 3px; box-shadow: 0 5px 18px rgba(0,0,0,.24); }
.work-hover { position: absolute; right: 8px; bottom: 8px; display: flex; gap: 4px; opacity: 0; transform: translateY(4px); transition: .18s; }
.work-card:hover .work-hover { opacity: 1; transform: translateY(0); }
.work-hover button { width: 28px; height: 28px; border-radius: 8px; background: rgba(255,255,255,.94); color: var(--ink); display: grid; place-items: center; backdrop-filter: blur(7px); box-shadow: 0 2px 8px rgba(0,0,0,.16); }
.work-hover button:hover { background: #fff; transform: translateY(-1px); }
.work-hover button:disabled { opacity: .4; }
.work-body { padding: 10px 11px 11px; }
.work-prompt { margin: 0; font-size: 11.5px; color: var(--ink-2); line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.work-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; font-size: 10px; color: var(--muted-2); }
.work-model { background: #f5f2ed; border-radius: 5px; padding: 2px 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 135px; font-weight: 500; color: var(--muted); }
.work-date { display: inline-flex; align-items: center; gap: 3px; flex-shrink: 0; white-space: nowrap; }
.work-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 7px; }
.work-tag { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; color: var(--accent-deep); background: #fff3ec; border-radius: 5px; padding: 2px 6px; }
.work-tag:hover { background: #ffe7da; }
.tag-x { opacity: .45; }
.work-tag:hover .tag-x { opacity: .9; }

.detail-panel { width: 286px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 15px; overflow-y: auto; box-shadow: var(--shadow-sm); align-self: flex-start; max-height: 100%; }
.detail-head { display: flex; align-items: center; justify-content: space-between; padding: 13px 13px 10px; }
.detail-head > div { display: flex; align-items: center; gap: 7px; }
.detail-head h3 { margin: 0; font-size: 13.5px; font-weight: 800; }
.detail-media { margin: 0 11px; border-radius: 11px; overflow: hidden; background: #f2eee9; cursor: zoom-in; }
.detail-media img, .detail-media video { width: 100%; max-height: 260px; object-fit: cover; }
.detail-info { padding: 12px 13px 15px; }
.detail-tags { display: flex; gap: 5px; margin-bottom: 7px; }
.detail-prompt { margin: 0 0 11px; font-size: 12px; color: var(--ink-2); line-height: 1.65; }
.detail-rows { display: flex; flex-direction: column; gap: 7px; background: #fbf9f6; border-radius: 10px; padding: 10px; }
.detail-rows > div { display: flex; justify-content: space-between; gap: 10px; font-size: 11px; }
.detail-rows span { color: var(--muted-2); }
.detail-rows strong { font-weight: 500; color: var(--ink-2); word-break: break-all; text-align: right; }
.detail-tag-edit { margin-top: 12px; }
.detail-tag-list { display: flex; flex-wrap: wrap; gap: 5px; }
.detail-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 14px; }
.detail-actions .btn { justify-content: flex-start; font-size: 11.5px; padding: 0 9px; }
.empty-gallery { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 9px; padding: 70px 20px; background: #fff; border: 1px dashed var(--line-strong); border-radius: 16px; }
.empty-art { width: 72px; height: 72px; border-radius: 22px; background: linear-gradient(135deg, #fff0e5, #ffe2d2); color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 4px; }
.empty-gallery h3 { margin: 0; font-size: 16px; font-weight: 800; }
.empty-gallery p { margin: 0 0 8px; font-size: 12px; color: var(--muted); max-width: 360px; line-height: 1.65; }

.modal-layer { position: fixed; inset: 0; background: rgba(20, 18, 15, .34); backdrop-filter: blur(3px); z-index: 500; display: grid; place-items: center; padding: 20px; }
.mini-modal { width: min(420px, 100%); background: #fff; border-radius: 17px; padding: 18px; box-shadow: var(--shadow-lg); }
.mini-modal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.mini-modal-head h3 { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 15px; font-weight: 800; }
.mini-modal .input { margin-top: 10px; }
.mini-modal-actions { display: flex; justify-content: flex-end; gap: 7px; margin-top: 14px; }
@media (max-width: 1400px) { .works.masonry { column-count: 3; } }
@media (max-width: 1220px) { .detail-panel { display: none; } .gallery-filters { width: 188px; } }
@media (max-width: 980px) { .works.masonry { column-count: 2; } .gallery-filters { display: none; } .gallery-body { padding: 0 14px 18px; } .gallery-top { padding: 16px 14px 10px; } .g-search { width: 170px; } }
@media (max-width: 560px) { .works.masonry { column-count: 1; } .works.grid { grid-template-columns: 1fr 1fr; } .title-actions { width: 100%; } .g-search { flex: 1; width: auto; } }
</style>
