<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import {
  LibraryBig, X, User, Shirt, Accessibility, Search, Check, RefreshCw,
  Loader2, AlertCircle, Images as ImagesIcon, Info, ExternalLink,
} from 'lucide-vue-next'
import { state, closeOutfitPicker, uid, toast } from '../store.js'
import {
  loadOutfitGallery, refreshOutfitGallery, OUTFIT_GALLERY_HOME,
  OUTFIT_ORIGINS, kindLabel,
} from '../lib/outfitGallery.js'

const opts = computed(() => state.ui.outfitPicker || {})
const maxPick = computed(() => Math.max(1, Number(opts.value.max || 1)))
const isMulti = computed(() => maxPick.value > 1)

const galleryState = reactive({
  loading: false,
  loaded: false,
  failed: '',
  errors: [],
  items: [],
  revision: '',
})
const imgFailed = reactive({})

const activeTab = ref(opts.value.initialTab || 'costume')
const search = ref('')
const category = ref('all')
const source = ref('all')
const angle = ref('all')
const showSensitive = ref(false)
const limit = ref(36)

// 多选模式下保存已选的 ref 对象
const selected = ref([])

async function ensureGallery(force = false) {
  if (galleryState.loading) return
  if (galleryState.loaded && !force) return
  galleryState.loading = true
  galleryState.failed = ''
  try {
    const res = await (force ? refreshOutfitGallery() : loadOutfitGallery())
    galleryState.items = res.items || []
    galleryState.errors = res.errors || []
    galleryState.revision = res.revision || ''
    galleryState.loaded = true
    if (force) {
      for (const k of Object.keys(imgFailed)) delete imgFailed[k]
    }
  } catch (e) {
    galleryState.failed = String(e?.message || e || '加载图库失败')
  } finally {
    galleryState.loading = false
  }
}

watch(activeTab, () => {
  category.value = 'all'
  source.value = 'all'
  angle.value = 'all'
  limit.value = 36
})
watch([search, category, source, angle, showSensitive], () => {
  limit.value = 36
})

const kindCounts = computed(() => {
  const c = { portrait: 0, costume: 0, pose: 0 }
  for (const it of galleryState.items) {
    if (c[it.kind] !== undefined) c[it.kind]++
  }
  return c
})

const tabRawItems = computed(() => galleryState.items.filter((it) => it.kind === activeTab.value))
const hiddenSensitiveCount = computed(() => showSensitive.value ? 0 : tabRawItems.value.filter((it) => it.sensitive).length)
const tabVisibleBase = computed(() => showSensitive.value ? tabRawItems.value : tabRawItems.value.filter((it) => !it.sensitive))

const tabCategories = computed(() => {
  const map = new Map()
  for (const it of tabVisibleBase.value) {
    const k = it.category || '其他'
    map.set(k, (map.get(k) || 0) + 1)
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1])
})
const tabSources = computed(() => {
  const map = new Map()
  for (const it of tabVisibleBase.value) {
    map.set(it.source, (map.get(it.source) || 0) + 1)
  }
  return [...map.entries()].map(([id, count]) => ({
    id,
    label: OUTFIT_ORIGINS[id]?.label || id,
    count,
  })).sort((a, b) => b.count - a.count)
})
const tabAngles = computed(() => {
  const set = new Set()
  for (const it of tabVisibleBase.value) {
    if (it.angle) set.add(it.angle)
  }
  return [...set].sort()
})

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return tabVisibleBase.value.filter((it) => {
    if (category.value !== 'all' && (it.category || '其他') !== category.value) return false
    if (source.value !== 'all' && it.source !== source.value) return false
    if (activeTab.value === 'pose' && angle.value !== 'all' && it.angle !== angle.value) return false
    if (q && !it.searchText.includes(q)) return false
    return true
  })
})
const shown = computed(() => filtered.value.slice(0, limit.value))

function toRef(item, viewId = '') {
  const view = viewId
    ? item.views.find((v) => v.id === viewId)
    : (item.views.find((v) => v.id === item.viewId) || item.views[0] || null)
  return {
    id: uid('ref'),
    name: item.title,
    src: view?.thumbnailUrl || item.thumbnailUrl,
    imageSrc: view?.imageUrl || item.imageUrl,
    galleryKey: item.key,
    gallerySource: item.source,
    sourceUrl: item.sourceUrl,
    category: item.category,
    views: item.views,
    viewId: view?.id || '',
    viewLabel: view?.label || '',
    sourceLabel: OUTFIT_ORIGINS[item.source]?.label || item.source,
  }
}

function selectedIndex(item, viewId = '') {
  const vKey = viewId || item.viewId || item.views?.[0]?.id || ''
  return selected.value.findIndex((s) => s.galleryKey === item.key && (s.viewId || '') === vKey)
}

function onPick(item, viewId = '') {
  const refObj = toRef(item, viewId)
  if (!isMulti.value) {
    const cb = opts.value.onSelect
    closeOutfitPicker()
    if (typeof cb === 'function') cb([refObj])
    return
  }
  const idx = selectedIndex(item, viewId)
  if (idx >= 0) {
    selected.value.splice(idx, 1)
    return
  }
  if (selected.value.length >= maxPick.value) {
    toast(`最多还可以选择 ${maxPick.value} 张`, 'info', 1500)
    return
  }
  selected.value.push(refObj)
}

function confirmMulti() {
  if (!selected.value.length) return
  const picked = [...selected.value]
  const cb = opts.value.onSelect
  closeOutfitPicker()
  if (typeof cb === 'function') cb(picked)
}

function onKey(e) {
  if (e.key === 'Escape') closeOutfitPicker()
}

onMounted(() => {
  ensureGallery()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <Teleport to="body">
    <div class="ogp-layer" @click.self="closeOutfitPicker">
      <div class="ogp-modal">
        <div class="ogp-head">
          <div>
            <h3><LibraryBig :size="18" /> {{ opts.title || '穿戴服饰 · 参考素材图库' }}</h3>
            <p>姿势、服装、人物三合一真实图库 · 数据来自 anhao/ai-pose-gallery-zh（固定版本 {{ galleryState.revision ? galleryState.revision.slice(0, 8) : '48893913' }}），图片按需缓存到本机。</p>
          </div>
          <button class="icon-btn" title="关闭 (Esc)" @click="closeOutfitPicker"><X :size="18" /></button>
        </div>

        <div class="ogp-tabs">
          <button :class="{ active: activeTab === 'portrait' }" @click="activeTab = 'portrait'"><User :size="14" /> 人物图库 <em>{{ kindCounts.portrait }}</em></button>
          <button :class="{ active: activeTab === 'costume' }" @click="activeTab = 'costume'"><Shirt :size="14" /> 服装图库 <em>{{ kindCounts.costume }}</em></button>
          <button :class="{ active: activeTab === 'pose' }" @click="activeTab = 'pose'"><Accessibility :size="14" /> 姿势图库 <em>{{ kindCounts.pose }}</em></button>
          <div class="ogp-search">
            <Search :size="14" />
            <input v-model="search" placeholder="搜索名称、分类、标签或编号…" autofocus />
          </div>
        </div>

        <div class="ogp-filters">
          <select v-model="category" class="ogp-select">
            <option value="all">全部分类</option>
            <option v-for="[c, n] in tabCategories" :key="c" :value="c">{{ c }}（{{ n }}）</option>
          </select>
          <select v-model="source" class="ogp-select">
            <option value="all">全部来源</option>
            <option v-for="s in tabSources" :key="s.id" :value="s.id">{{ s.label }}（{{ s.count }}）</option>
          </select>
          <select v-if="activeTab === 'pose'" v-model="angle" class="ogp-select">
            <option value="all">全部视角</option>
            <option v-for="a in tabAngles" :key="a" :value="a">{{ a }}</option>
          </select>
          <label v-if="hiddenSensitiveCount || showSensitive" class="ogp-adult">
            <input v-model="showSensitive" type="checkbox" />
            <span class="ogp-adult-box"><Check :size="10" /></span>
            显示 18+ 素材{{ hiddenSensitiveCount ? `（已隐藏 ${hiddenSensitiveCount} 条）` : '' }}
          </label>
          <button class="ogp-refresh" :disabled="galleryState.loading" title="重新读取图库索引" @click="ensureGallery(true)">
            <RefreshCw :size="13" :class="{ spin: galleryState.loading }" /> 刷新
          </button>
        </div>

        <div v-if="galleryState.loading && !galleryState.loaded" class="ogp-state">
          <Loader2 :size="24" class="spin" />
          <strong>正在载入真实图库索引…</strong>
          <span>共 6 个来源、约 6100 条素材，仅本地读取索引，不下载整库图片。</span>
        </div>
        <div v-else-if="galleryState.failed" class="ogp-state error">
          <AlertCircle :size="24" />
          <strong>{{ galleryState.failed }}</strong>
          <button class="btn btn-sm btn-dark" @click="ensureGallery(true)">重试</button>
        </div>
        <div v-else class="ogp-body">
          <div v-if="galleryState.errors.length" class="ogp-warning">
            <AlertCircle :size="13" /> 部分来源索引读取失败：{{ galleryState.errors.join('；') }}
          </div>
          <div class="ogp-grid">
            <article v-for="item in shown" :key="item.key" class="ogp-card" :class="{ picked: selectedIndex(item) >= 0 }">
              <button type="button" class="ogp-hit" @click="onPick(item)">
                <div class="ogp-art">
                  <img v-if="!imgFailed[item.thumbnailUrl]" :src="item.thumbnailUrl" loading="lazy" alt="" @error="imgFailed[item.thumbnailUrl] = true" />
                  <div v-else class="ogp-img-fail"><ImagesIcon :size="22" /><span>图片加载失败</span></div>
                  <span class="ogp-src">{{ item.sourceLabel }}</span>
                  <span v-if="item.views.length > 1" class="ogp-views-count">{{ item.views.length }} 视角</span>
                  <span v-if="item.sensitive" class="ogp-sensitive">18+</span>
                  <span v-if="selectedIndex(item) >= 0" class="ogp-sel-badge">{{ selectedIndex(item) + 1 }}</span>
                  <div class="ogp-pick"><Check :size="14" /> {{ isMulti ? (selectedIndex(item) >= 0 ? '取消' : '选中') : '使用' }}</div>
                </div>
                <div class="ogp-info">
                  <strong>{{ item.title }}</strong>
                  <span class="ogp-cat">{{ kindLabel(item.kind) }} · {{ item.category }}<template v-if="item.angle"> · {{ item.angle }}</template></span>
                  <div v-if="item.tags.length" class="ogp-tags"><span v-for="t in item.tags.slice(0, 3)" :key="t" class="badge"># {{ t }}</span></div>
                </div>
              </button>
              <div v-if="item.views.length > 1" class="ogp-view-chips">
                <button
                  v-for="v in item.views"
                  :key="v.id"
                  type="button"
                  :class="{ on: selectedIndex(item, v.id) >= 0 }"
                  @click="onPick(item, v.id)"
                >{{ v.label }}</button>
              </div>
            </article>
            <div v-if="!shown.length" class="ogp-empty">
              <Search :size="28" />
              <strong>没有匹配的素材</strong>
              <span>换一个关键词，或清除分类 / 来源筛选。</span>
            </div>
          </div>
          <div class="ogp-more">
            <span>已显示 {{ shown.length }} / {{ filtered.length }} 条 · 当前视图共 {{ tabRawItems.length }} 条</span>
            <button v-if="shown.length < filtered.length" class="btn btn-sm btn-dark" @click="limit += 36">加载更多</button>
          </div>
        </div>

        <div class="ogp-foot">
          <div class="ogp-foot-info">
            <Info :size="12" />
            <span>图片版权归原作者所有；选中后提交生成时才会读取高分辨率原图。</span>
            <a :href="OUTFIT_GALLERY_HOME" target="_blank" rel="noopener noreferrer"><ExternalLink :size="11" /> GitHub</a>
          </div>
          <div v-if="isMulti" class="ogp-foot-actions">
            <span class="ogp-sel-count">已选 {{ selected.length }} / {{ maxPick }}</span>
            <button v-if="selected.length" class="btn btn-sm" @click="selected = []">清空</button>
            <button class="btn btn-sm" @click="closeOutfitPicker">取消</button>
            <button class="btn btn-sm btn-dark" :disabled="!selected.length" @click="confirmMulti">
              <Check :size="13" /> 确认添加{{ selected.length ? ` (${selected.length})` : '' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ogp-layer {
  position: fixed; inset: 0; z-index: 1200;
  background: rgba(15, 14, 12, .52); backdrop-filter: blur(4px);
  display: grid; place-items: center; padding: 20px;
}
.ogp-modal {
  width: min(1120px, 100%); height: min(86vh, 840px);
  background: var(--panel); border: 1px solid var(--line); border-radius: 18px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, .28);
  display: flex; flex-direction: column; overflow: hidden;
}
.ogp-head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 14px;
  padding: 16px 20px 12px; border-bottom: 1px solid var(--line);
}
.ogp-head h3 { margin: 0; font-size: 17px; font-weight: 800; display: flex; align-items: center; gap: 8px; }
.ogp-head p { margin: 4px 0 0; font-size: 12px; color: var(--muted); }
.ogp-tabs {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 12px 20px 10px;
}
.ogp-tabs > button {
  display: inline-flex; align-items: center; gap: 6px;
  height: 34px; padding: 0 13px; border-radius: 10px;
  border: 1px solid var(--line); background: var(--panel-soft);
  font-size: 12.5px; font-weight: 600; color: var(--ink-2); transition: .15s;
}
.ogp-tabs > button em { font-style: normal; font-size: 11px; color: var(--muted); font-weight: 500; }
.ogp-tabs > button:hover { border-color: var(--line-strong); color: var(--ink); }
.ogp-tabs > button.active { background: var(--ink); border-color: var(--ink); color: var(--panel); }
.ogp-tabs > button.active em { color: rgba(255, 255, 255, .75); }
.ogp-search {
  margin-left: auto; display: flex; align-items: center; gap: 7px;
  height: 34px; padding: 0 11px; border-radius: 10px;
  border: 1px solid var(--line); background: var(--panel-soft); width: min(280px, 100%);
  color: var(--muted);
}
.ogp-search input { border: none; background: transparent; outline: none; font-size: 12.5px; color: var(--ink); width: 100%; }
.ogp-filters {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 0 20px 12px; border-bottom: 1px solid var(--line);
}
.ogp-select {
  height: 30px; padding: 0 10px; border-radius: 8px;
  border: 1px solid var(--line); background: var(--panel); color: var(--ink-2);
  font-size: 12px; max-width: 210px;
}
.ogp-adult {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 11.5px; color: var(--muted); cursor: pointer; margin-left: 4px;
}
.ogp-adult input { display: none; }
.ogp-adult-box {
  width: 14px; height: 14px; border-radius: 4px; border: 1px solid var(--line-strong);
  display: grid; place-items: center; color: transparent; background: var(--panel);
}
.ogp-adult input:checked + .ogp-adult-box { background: var(--ink); border-color: var(--ink); color: var(--panel); }
.ogp-refresh {
  margin-left: auto; display: inline-flex; align-items: center; gap: 5px;
  height: 30px; padding: 0 10px; border-radius: 8px;
  border: 1px solid var(--line); background: var(--panel); font-size: 12px; color: var(--ink-2);
}
.ogp-refresh:hover:not(:disabled) { border-color: var(--line-strong); color: var(--ink); }
.ogp-body { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 20px 20px; }
.ogp-state {
  flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; color: var(--muted); text-align: center; padding: 30px;
}
.ogp-state strong { font-size: 14px; color: var(--ink); }
.ogp-state span { font-size: 12px; }
.ogp-state.error { color: #c43b24; }
.ogp-warning {
  display: flex; align-items: center; gap: 6px; margin-bottom: 10px;
  padding: 8px 11px; border-radius: 9px; background: #fff7ed; border: 1px solid #fed7aa;
  color: #9a3412; font-size: 11.5px;
}
.ogp-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 12px;
}
.ogp-card {
  border: 1.5px solid var(--line); border-radius: 12px; overflow: hidden;
  background: var(--panel); display: flex; flex-direction: column; transition: .15s;
}
.ogp-card:hover { border-color: var(--line-strong); transform: translateY(-1px); box-shadow: var(--shadow-sm); }
.ogp-card.picked { border-color: var(--accent-deep); box-shadow: 0 0 0 2px var(--accent-soft); }
.ogp-hit { text-align: left; display: flex; flex-direction: column; flex: 1; padding: 0; background: transparent; border: none; }
.ogp-art {
  position: relative; width: 100%; aspect-ratio: 3 / 4; background: var(--panel-soft); overflow: hidden;
}
.ogp-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ogp-img-fail {
  width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 5px; color: var(--muted-2); font-size: 11px;
}
.ogp-src {
  position: absolute; left: 6px; top: 6px; padding: 2px 6px; border-radius: 6px;
  background: rgba(15, 14, 12, .62); color: #fff; font-size: 9.5px; backdrop-filter: blur(4px);
}
.ogp-views-count {
  position: absolute; left: 6px; bottom: 6px; padding: 2px 6px; border-radius: 6px;
  background: rgba(255, 255, 255, .88); color: var(--ink); font-size: 9.5px; font-weight: 600;
}
.ogp-sensitive {
  position: absolute; right: 6px; top: 6px; padding: 2px 5px; border-radius: 5px;
  background: #dc2626; color: #fff; font-size: 9.5px; font-weight: 700;
}
.ogp-sel-badge {
  position: absolute; right: 6px; bottom: 6px; width: 22px; height: 22px; border-radius: 50%;
  background: var(--accent-deep); color: #fff; font-size: 11px; font-weight: 700;
  display: grid; place-items: center; box-shadow: 0 2px 6px rgba(0, 0, 0, .25);
}
.ogp-pick {
  position: absolute; inset: 0; background: rgba(15, 14, 12, .34); color: #fff;
  display: flex; align-items: center; justify-content: center; gap: 4px;
  font-size: 12.5px; font-weight: 700; opacity: 0; transition: .15s;
}
.ogp-hit:hover .ogp-pick { opacity: 1; }
.ogp-info { padding: 8px 9px 9px; display: flex; flex-direction: column; gap: 3px; }
.ogp-info strong {
  font-size: 12px; color: var(--ink); line-height: 1.35;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.ogp-cat { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ogp-tags { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 2px; }
.ogp-tags .badge { font-size: 9.5px; padding: 1px 5px; }
.ogp-view-chips {
  display: flex; flex-wrap: wrap; gap: 4px; padding: 0 8px 8px;
}
.ogp-view-chips button {
  font-size: 10px; padding: 2px 6px; border-radius: 6px;
  border: 1px solid var(--line); background: var(--panel-soft); color: var(--ink-2);
}
.ogp-view-chips button:hover { border-color: var(--accent-border); color: var(--accent-deep); }
.ogp-view-chips button.on { background: var(--ink); border-color: var(--ink); color: var(--panel); }
.ogp-empty {
  grid-column: 1 / -1; display: flex; flex-direction: column; align-items: center; gap: 6px;
  padding: 50px 20px; color: var(--muted);
}
.ogp-more {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--line);
  font-size: 11.5px; color: var(--muted);
}
.ogp-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 11px 20px; border-top: 1px solid var(--line); background: var(--panel-soft);
}
.ogp-foot-info { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--muted); }
.ogp-foot-info a { display: inline-flex; align-items: center; gap: 3px; color: var(--ink-2); font-weight: 500; }
.ogp-foot-actions { display: flex; align-items: center; gap: 8px; }
.ogp-sel-count { font-size: 12px; font-weight: 600; color: var(--ink-2); }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
</style>
