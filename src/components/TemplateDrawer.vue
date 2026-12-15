<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import {
  X, Search, LibraryBig, Clock3, Copy, Plus, Replace, Maximize2, Minimize2, Sparkles,
  Star, ChevronDown, Loader2, History, Filter, RefreshCw,
} from 'lucide-vue-next'
import { state, applyTemplateToPrompt, toast, uid } from '../store.js'
import { TEMPLATE_SOURCES, loadTemplates, getCachedTemplates, clearTemplatesCache } from '../lib/templates.js'

const sourceId = ref(state.ui.templateSource || 'all')
const search = ref('')
const category = ref('all')
const loading = ref(true)
const failed = ref('')
const limit = ref(48)
const full = ref(false)
const widthPct = ref(Number(localStorage.getItem('wanxiang.templateWidth') || 76))
const all = ref([])

const sourceTabs = [{ id: 'all', name: '全部来源', hint: '跨来源搜索' }, ...TEMPLATE_SOURCES]
const currentSource = computed(() => sourceTabs.find((s) => s.id === sourceId.value))
const sourceCases = computed(() => sourceId.value === 'all' ? all.value : all.value.filter((c) => c.sourceId === sourceId.value))

const categories = computed(() => {
  const map = new Map()
  for (const c of sourceCases.value) map.set(c.category, (map.get(c.category) || 0) + 1)
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
})
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  let list = sourceCases.value
  if (category.value !== 'all') list = list.filter((c) => c.category === category.value)
  if (q) list = list.filter((c) => `${c.title} ${c.prompt} ${c.category} ${c.sourceLabel}`.toLowerCase().includes(q))
  return list
})
const shown = computed(() => filtered.value.slice(0, limit.value))
watch([sourceId, search, category], () => { limit.value = 48 })
watch(sourceId, (v) => { state.ui.templateSource = v; full.value = false })
watch(widthPct, (v) => localStorage.setItem('wanxiang.templateWidth', String(v)))

async function loadAll(force = false) {
  loading.value = true; failed.value = ''
  try {
    if (force) clearTemplatesCache()
    const lists = await Promise.all(TEMPLATE_SOURCES.map(async (s) => {
      try { return await loadTemplates(s) } catch (e) { return getCachedTemplates(s.id) }
    }))
    // 保持来源顺序
    all.value = TEMPLATE_SOURCES.flatMap((s) => lists[TEMPLATE_SOURCES.indexOf(s)] || [])
    if (!all.value.length) failed.value = '模板库加载失败，请检查本地服务是否运行。'
  } finally { loading.value = false }
}
function cacheClear(id) { /* 仅刷新按钮使用：重新走网络即可 */ }

function apply(item, mode) {
  applyTemplateToPrompt(item.prompt, mode)
  state.ui.templateDrawer = false
}
async function copy(item) {
  try { await navigator.clipboard.writeText(item.prompt); toast('提示词已复制', 'info', 1400) } catch { toast('复制失败', 'error') }
}
function toggleFull() {
  full.value = !full.value
}
function close() { state.ui.templateDrawer = false }

let dragging = false
function startDrag(e) {
  dragging = true
  const move = (ev) => {
    const pct = 100 - (ev.clientX / window.innerWidth) * 100
    widthPct.value = Math.max(48, Math.min(98, Math.round(pct)))
  }
  const up = () => { dragging = false; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}
const colorOf = (id) => ({
  cases: '#f3e7d7', canghe: '#e9e3f5', handraw: '#fbe9e0', 'prompt-signal': '#e4f1ea',
  evolink: '#e6eef8', itgoyo: '#f6eddb', songtianlun: '#efe9e2', youart: '#fce6ef',
}[id] || '#eee9e2')
const initials = (name) => String(name || '模').slice(0, 2)
function copyRecent(r) {
  state.studio.prompt = r.prompt; state.studioTab = 'text'; state.studio.mode = 'text'; state.view = 'studio'; state.ui.templateDrawer = false
  toast('已复用历史模板', 'info', 1300)
}
onMounted(loadAll)
</script>

<template>
  <div class="tpl-layer">
    <div class="tpl-scrim" @click="close"></div>
    <aside class="tpl-drawer" :class="{ full, dragging }" :style="{ width: full ? '100vw' : widthPct + 'vw' }">
      <div class="tpl-resize" title="拖动调整宽度" @pointerdown.prevent="startDrag"></div>
      <header class="tpl-head">
        <div class="tpl-title">
          <div class="tpl-icon"><LibraryBig :size="20" /></div>
          <div>
            <h2>提示词模板库 <span>{{ filtered.length }} / {{ all.length }}</span></h2>
            <p>8 个来源 · 3774 条社区提示词 · 选中即可替换或追加到左侧提示词框</p>
          </div>
        </div>
        <div class="tpl-search"><Search :size="15" /><input v-model="search" placeholder="搜索标题、提示词、风格…" autofocus /></div>
        <div class="tpl-head-actions">
          <button class="icon-btn" :title="full ? '还原宽度' : '铺满工作区'" @click="toggleFull"><Minimize2 v-if="full" :size="16" /><Maximize2 v-else :size="16" /></button>
          <button class="icon-btn" title="关闭 (Esc)" @click="close"><X :size="18" /></button>
        </div>
      </header>

      <div class="tpl-source-tabs">
        <button v-for="s in sourceTabs" :key="s.id" class="source-tab" :class="{ active: sourceId === s.id }" @click="sourceId = s.id">
          <span class="src-dot" :style="{ background: s.id === 'all' ? '#171614' : colorOf(s.id) }"></span>
          <span>{{ s.name }}</span>
          <em v-if="s.id !== 'all'">{{ all.filter((c) => c.sourceId === s.id).length }}</em>
        </button>
      </div>

      <div class="tpl-toolbar">
        <div class="cat-scroll">
          <button class="cat-chip" :class="{ active: category === 'all' }" @click="category = 'all'">全部分类</button>
          <button v-for="[c, n] in categories" :key="c" class="cat-chip" :class="{ active: category === c }" @click="category = c">{{ c }} <em>{{ n }}</em></button>
        </div>
        <button class="refresh-btn" title="重新加载模板" @click="loadAll(true)"><RefreshCw :size="13" :class="{ spin: loading }" /> 刷新</button>
      </div>

      <div class="tpl-body">
        <div v-if="state.templatesRecent.length && !search && category === 'all'" class="recent-strip">
          <div class="recent-title"><History :size="13" /> 最近使用</div>
          <div class="recent-row">
            <button v-for="r in state.templatesRecent.slice(0, 8)" :key="r.id" class="recent-chip" @click="copyRecent(r)">{{ r.title }}<span>↗</span></button>
          </div>
        </div>

        <div v-if="loading" class="tpl-loading">
          <Loader2 :size="26" class="spin" />
          <strong>正在载入 3774 条提示词…</strong>
          <span>首次打开会按来源读取本地模板库</span>
        </div>
        <div v-else-if="failed" class="tpl-failed">
          <strong>{{ failed }}</strong>
          <button class="btn btn-dark btn-sm" @click="loadAll(true)">重试</button>
        </div>
        <div v-else-if="!filtered.length" class="tpl-loading">
          <Search :size="24" />
          <strong>没有匹配的模板</strong>
          <span>换一个关键词，或切换到「全部来源」</span>
        </div>

        <template v-else>
          <div class="tpl-grid">
            <article v-for="c in shown" :key="c.key" class="tpl-card">
              <div class="tpl-cover" :style="{ background: colorOf(c.sourceId) }">
                <div class="cover-mark">{{ initials(c.sourceName) }}</div>
                <span class="cover-src">{{ c.sourceName }}</span>
                <span class="cover-cat">{{ c.category }}</span>
                <div class="cover-lines"><i></i><i></i><i></i></div>
              </div>
              <div class="tpl-card-body">
                <div class="tpl-card-top">
                  <h3>{{ c.title }}</h3>
                  <button class="copy-btn" title="复制提示词" @click="copy(c)"><Copy :size="13" /></button>
                </div>
                <div class="tpl-author">@{{ c.sourceLabel || c.sourceName }} <span v-if="c.styles">· {{ c.styles.split(' ').slice(0, 3).join(' / ') }}</span></div>
                <p class="tpl-prompt">{{ c.prompt }}</p>
                <div class="tpl-card-actions">
                  <button class="btn btn-sm" @click="apply(c, 'append')"><Plus :size="12" /> 追加</button>
                  <button class="btn btn-sm btn-dark" @click="apply(c, 'replace')"><Replace :size="12" /> 替换并填入</button>
                </div>
              </div>
            </article>
          </div>
          <div v-if="shown.length < filtered.length" class="load-more">
            <button class="btn" @click="limit += 48">加载更多 <span class="muted">· 还有 {{ filtered.length - shown.length }} 条</span></button>
          </div>
          <div v-else class="end-note">— 已显示当前筛选下的全部 {{ filtered.length }} 条模板 —</div>
        </template>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.tpl-layer { position: fixed; inset: 0; z-index: 300; }
.tpl-scrim { position: absolute; inset: 0; background: var(--scrim); backdrop-filter: blur(4px); animation: fadein .2s ease; }
@keyframes fadein { from { opacity: 0; } }
.tpl-drawer { position: absolute; right: 0; top: 0; bottom: 0; background: var(--bg); box-shadow: -22px 0 60px rgba(0, 0, 0, .22); display: flex; flex-direction: column; animation: slidein .26s cubic-bezier(.2,.8,.2,1); z-index: 2; min-width: 0; border-left: 1px solid var(--line); }
@keyframes slidein { from { transform: translateX(30px); opacity: .5; } }
.tpl-drawer.full { max-width: 100vw; }
.tpl-drawer.dragging { user-select: none; }
.tpl-resize { position: absolute; left: -3px; top: 0; bottom: 0; width: 7px; cursor: col-resize; z-index: 5; }
.tpl-resize:hover::after { content: ''; position: absolute; left: 3px; top: 0; bottom: 0; width: 2px; background: var(--accent); opacity: .5; }
.tpl-head { display: flex; align-items: center; gap: 16px; background: var(--panel); padding: 14px 18px; border-bottom: 1px solid var(--line); flex-shrink: 0; }
.tpl-title { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.tpl-icon { width: 40px; height: 40px; border-radius: 12px; background: linear-gradient(135deg, #ff7a45, #ff5430); color: #fff; display: grid; place-items: center; box-shadow: 0 5px 14px rgba(255, 92, 48, .28); }
.tpl-title h2 { margin: 0; font-size: 16px; font-weight: 800; letter-spacing: -.02em; white-space: nowrap; color: var(--ink); }
.tpl-title h2 span { font-size: 11px; font-weight: 500; color: var(--muted-2); margin-left: 4px; }
.tpl-title p { margin: 2px 0 0; font-size: 10.5px; color: var(--muted); white-space: nowrap; }
.tpl-search { flex: 1; min-width: 160px; max-width: 460px; display: flex; align-items: center; gap: 7px; height: 36px; padding: 0 11px; background: var(--panel-soft); border: 1px solid var(--line); border-radius: 10px; color: var(--muted); margin-left: auto; transition: .15s; }
.tpl-search:focus-within { border-color: var(--accent-border); background: var(--panel); box-shadow: 0 0 0 3px rgba(255,106,61,.1); }
.tpl-search input { border: 0; background: transparent; outline: none; width: 100%; font-size: 12.5px; color: var(--ink); }
.tpl-head-actions { display: flex; gap: 3px; flex-shrink: 0; }
.tpl-source-tabs { display: flex; gap: 4px; padding: 9px 18px 0; overflow-x: auto; background: var(--panel); flex-shrink: 0; scrollbar-width: none; }
.tpl-source-tabs::-webkit-scrollbar { display: none; }
.source-tab { height: 35px; padding: 0 11px; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); border-bottom: 2px solid transparent; white-space: nowrap; flex-shrink: 0; transition: .15s; }
.source-tab:hover { color: var(--ink); }
.source-tab.active { color: var(--ink); font-weight: 700; border-bottom-color: var(--accent); }
.src-dot { width: 7px; height: 7px; border-radius: 50%; opacity: .75; }
.source-tab em { font-style: normal; font-size: 10px; color: var(--muted); background: var(--panel-hover); border-radius: 99px; padding: 0 5px; line-height: 16px; }
.tpl-toolbar { display: flex; align-items: center; gap: 10px; padding: 10px 18px; background: var(--panel); border-bottom: 1px solid var(--line); flex-shrink: 0; }
.cat-scroll { flex: 1; min-width: 0; display: flex; gap: 5px; overflow-x: auto; scrollbar-width: none; }
.cat-scroll::-webkit-scrollbar { display: none; }
.cat-chip { height: 27px; padding: 0 9px; border-radius: 99px; border: 1px solid var(--line); background: var(--panel); font-size: 11px; color: var(--ink-2); white-space: nowrap; flex-shrink: 0; transition: .14s; }
.cat-chip:hover { border-color: var(--line-strong); color: var(--ink); }
.cat-chip.active { background: var(--ink); color: var(--panel); border-color: var(--ink); }
.cat-chip em { font-style: normal; opacity: .6; margin-left: 2px; }
.refresh-btn { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--muted); padding: 4px; flex-shrink: 0; }
.refresh-btn:hover { color: var(--ink); }
.tpl-body { flex: 1; overflow-y: auto; padding: 14px 18px 26px; }
.recent-strip { margin-bottom: 13px; }
.recent-title { display: flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: var(--muted); margin-bottom: 6px; }
.recent-row { display: flex; gap: 6px; flex-wrap: wrap; }
.recent-chip { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border-radius: 8px; background: var(--panel); border: 1px solid var(--line); font-size: 11px; color: var(--ink-2); max-width: 210px; transition: .14s; }
.recent-chip span { color: var(--accent-deep); }
.recent-chip:hover { border-color: var(--accent-border); color: var(--accent-deep); }
.tpl-loading { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 90px 20px; color: var(--muted); }
.tpl-loading strong { font-size: 14px; color: var(--ink-2); }
.tpl-loading span { font-size: 11.5px; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
.tpl-failed { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 70px 20px; color: var(--red); font-size: 13px; }
.tpl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 13px; }
.tpl-card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; box-shadow: var(--shadow-sm); transition: .2s; min-width: 0; }
.tpl-card:hover { box-shadow: var(--shadow); transform: translateY(-2px); border-color: var(--line-strong); }
.tpl-cover { height: 88px; position: relative; overflow: hidden; padding: 12px 13px; }
.cover-mark { font-size: 38px; font-weight: 800; letter-spacing: -.06em; color: rgba(30,24,18,.14); line-height: 1; position: absolute; right: 12px; bottom: -3px; }
.cover-src { position: absolute; left: 13px; top: 11px; font-size: 10px; font-weight: 700; color: rgba(40,30,20,.62); text-transform: uppercase; letter-spacing: .06em; }
.cover-cat { position: absolute; left: 13px; bottom: 12px; font-size: 11px; font-weight: 600; color: rgba(40,30,20,.7); background: rgba(255,255,255,.5); border-radius: 5px; padding: 1px 6px; max-width: 66%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cover-lines { position: absolute; right: 14px; top: 14px; display: flex; flex-direction: column; gap: 4px; opacity: .35; }
.cover-lines i { display: block; height: 2px; border-radius: 2px; background: rgba(40,30,20,.5); }
.cover-lines i:nth-child(1) { width: 36px; } .cover-lines i:nth-child(2) { width: 24px; margin-left: 12px; } .cover-lines i:nth-child(3) { width: 30px; margin-left: 6px; }
.tpl-card-body { padding: 11px 13px 13px; display: flex; flex-direction: column; flex: 1; }
.tpl-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.tpl-card-top h3 { margin: 0; font-size: 13px; font-weight: 700; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.copy-btn { flex-shrink: 0; width: 26px; height: 26px; border-radius: 7px; display: grid; place-items: center; color: var(--muted); background: var(--panel-soft); }
.copy-btn:hover { color: var(--ink); background: var(--panel-hover); }
.tpl-author { font-size: 10px; color: var(--muted-2); margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tpl-prompt { margin: 8px 0 12px; font-size: 11.5px; line-height: 1.65; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; flex: 1; white-space: pre-wrap; word-break: break-word; }
.tpl-card-actions { display: flex; gap: 6px; justify-content: flex-end; }
.tpl-card-actions .btn { height: 29px; font-size: 11px; padding: 0 9px; border-radius: 8px; }
.load-more { display: flex; justify-content: center; margin-top: 18px; }
.end-note { text-align: center; font-size: 10.5px; color: var(--muted-2); margin-top: 20px; }
@media (max-width: 900px) {
  .tpl-drawer { width: 100vw !important; }
  .tpl-resize { display: none; }
  .tpl-head { flex-wrap: wrap; padding: 12px; gap: 9px; }
  .tpl-title p { display: none; }
  .tpl-search { order: 3; max-width: none; flex-basis: 100%; margin-left: 0; }
}
</style>
