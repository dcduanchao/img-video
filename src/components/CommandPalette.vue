<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import {
  Search, Sparkles, Clapperboard, Workflow, Images, LibraryBig, Wand2, ShoppingBag, Shirt,
  Presentation, Flame, Settings, Gauge, Plus, Sun, Moon, PanelLeftClose, PanelLeftOpen,
  Keyboard, LayoutGrid, CornerDownLeft, X,
} from 'lucide-vue-next'
import { state, toggleTheme, toggleSidebar, createCanvas, setActiveCanvas, openLightbox } from '../store.js'

const query = ref('')
const activeIdx = ref(0)
const inputEl = ref(null)

function close() {
  state.ui.commandOpen = false
}

const baseCommands = computed(() => [
  {
    id: 'act-new', group: '快捷操作', title: '开始新创作（清空提示词）', hint: '生图工作台', icon: Plus,
    run: () => { state.view = 'studio'; state.studioTab = 'text'; state.studio.mode = 'text'; state.studio.prompt = '' },
  },
  {
    id: 'act-new-canvas', group: '快捷操作', title: '新建无限画布', hint: '画布', icon: Workflow,
    run: () => { createCanvas('未命名画布'); state.view = 'canvas' },
  },
  {
    id: 'act-templates', group: '快捷操作', title: '打开提示词模板库', hint: '3774 条', icon: LibraryBig,
    run: () => { state.ui.templateDrawer = true },
  },
  {
    id: 'act-theme', group: '外观与布局', title: state.ui.theme === 'dark' ? '切换到暖白工作室（浅色模式）' : '切换到暗夜放映厅（深色模式）', hint: '主题', icon: state.ui.theme === 'dark' ? Sun : Moon,
    run: () => toggleTheme(),
  },
  {
    id: 'act-sidebar', group: '外观与布局', title: state.ui.sidebarCollapsed ? '展开左侧边栏' : '折叠左侧边栏', hint: 'Ctrl+B', icon: state.ui.sidebarCollapsed ? PanelLeftOpen : PanelLeftClose,
    run: () => toggleSidebar(),
  },
  {
    id: 'act-shortcuts', group: '外观与布局', title: '查看全部快捷键', hint: '?', icon: Keyboard,
    run: () => { state.ui.shortcutHelp = true },
  },
  { id: 'nav-studio', group: '工作区导航', title: '生图工作台 · 文生图', hint: 'Studio', icon: Sparkles, run: () => { state.view = 'studio'; state.studioTab = 'text'; state.studio.mode = 'text' } },
  { id: 'nav-edit', group: '工作区导航', title: '生图工作台 · 图生图', hint: 'Studio', icon: Sparkles, run: () => { state.view = 'studio'; state.studioTab = 'edit'; state.studio.mode = 'edit' } },
  { id: 'nav-video', group: '工作区导航', title: '视频生成工作台', hint: 'Video', icon: Clapperboard, run: () => { state.view = 'studio'; state.studioTab = 'video'; state.studio.mode = 'video' } },
  { id: 'nav-canvas', group: '工作区导航', title: '无限画布', hint: `${state.canvases.length} 个`, icon: Workflow, run: () => { state.view = 'canvas' } },
  { id: 'nav-gallery', group: '工作区导航', title: '素材库', hint: `${state.gallery.length} 件`, icon: Images, run: () => { state.view = 'gallery' } },
  { id: 'nav-ecommerce', group: '垂直工具', title: '电商套图', hint: 'Beta', icon: ShoppingBag, run: () => { state.view = 'ecommerce' } },
  { id: 'nav-outfit', group: '垂直工具', title: '服饰穿戴 · 真实参考图库', hint: 'Outfit', icon: Shirt, run: () => { state.view = 'outfit' } },
  { id: 'nav-ppt', group: '垂直工具', title: '图片转 PPT', hint: '.pptx', icon: Presentation, run: () => { state.view = 'ppt' } },
  { id: 'nav-suite', group: '垂直工具', title: '爆款复刻 / 详情页套件', hint: 'Suite', icon: Flame, run: () => { state.view = 'suite' } },
  { id: 'nav-skills', group: '垂直工具', title: '技能工坊', hint: 'Skills', icon: Wand2, run: () => { state.view = 'skills' } },
  { id: 'nav-usage', group: '系统', title: '用量与诊断', hint: 'Usage', icon: Gauge, run: () => { state.view = 'usage' } },
  { id: 'nav-settings', group: '系统', title: '设置与模型渠道', hint: 'Settings', icon: Settings, run: () => { state.view = 'settings' } },
])

const dynamicCommands = computed(() => {
  const list = []
  for (const c of state.canvases.slice(0, 6)) {
    list.push({
      id: `canvas-${c.id}`, group: '我的画布', title: c.title || '未命名画布', hint: `${c.nodes.length} 节点`, icon: LayoutGrid,
      run: () => { setActiveCanvas(c.id); state.view = 'canvas' },
    })
  }
  for (const h of state.history.slice(0, 5)) {
    list.push({
      id: `hist-${h.id}`, group: '最近生成', title: (h.prompt || '无标题作品').slice(0, 48), hint: h.model || '', icon: h.kind === 'video' ? Clapperboard : Images,
      run: () => openLightbox(h, state.history),
    })
  }
  return list
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const all = [...baseCommands.value, ...dynamicCommands.value]
  if (!q) return all.slice(0, 14)
  return all.filter((item) => `${item.title} ${item.group} ${item.hint}`.toLowerCase().includes(q)).slice(0, 16)
})

const grouped = computed(() => {
  const groups = []
  const map = new Map()
  filtered.value.forEach((item, flatIndex) => {
    if (!map.has(item.group)) {
      const g = { name: item.group, items: [] }
      map.set(item.group, g)
      groups.push(g)
    }
    map.get(item.group).items.push({ ...item, flatIndex })
  })
  return groups
})

watch(query, () => { activeIdx.value = 0 })

function execute(item) {
  if (!item) return
  close()
  item.run()
}

function onKeydown(e) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (filtered.value.length) activeIdx.value = (activeIdx.value + 1) % filtered.value.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (filtered.value.length) activeIdx.value = (activeIdx.value - 1 + filtered.value.length) % filtered.value.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    execute(filtered.value[activeIdx.value])
  } else if (e.key === 'Escape') {
    e.preventDefault()
    close()
  }
}

onMounted(() => {
  nextTick(() => inputEl.value?.focus())
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="cmd-backdrop" @click.self="close">
    <div class="cmd-modal" role="dialog" aria-label="快速命令面板">
      <div class="cmd-search">
        <Search :size="17" class="cmd-search-icon" />
        <input ref="inputEl" v-model="query" placeholder="搜索功能、切换页面、打开画布或执行操作…" />
        <button v-if="query" class="cmd-clear" @click="query = ''"><X :size="14" /></button>
        <kbd>Esc</kbd>
      </div>
      <div class="cmd-body">
        <div v-if="!filtered.length" class="cmd-empty">没有找到匹配「{{ query }}」的操作</div>
        <div v-for="g in grouped" :key="g.name" class="cmd-group">
          <div class="cmd-group-title">{{ g.name }}</div>
          <button
            v-for="item in g.items"
            :key="item.id"
            class="cmd-item"
            :class="{ active: item.flatIndex === activeIdx }"
            @mouseenter="activeIdx = item.flatIndex"
            @click="execute(item)"
          >
            <span class="cmd-item-icon"><component :is="item.icon" :size="15" /></span>
            <span class="cmd-item-title">{{ item.title }}</span>
            <span v-if="item.hint" class="cmd-item-hint">{{ item.hint }}</span>
            <CornerDownLeft v-if="item.flatIndex === activeIdx" :size="13" class="cmd-enter" />
          </button>
        </div>
      </div>
      <div class="cmd-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>↵</kbd> 执行</span>
        <span><kbd>Ctrl</kbd>+<kbd>K</kbd> 随时唤起</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cmd-backdrop {
  position: fixed; inset: 0; z-index: 700;
  background: var(--scrim); backdrop-filter: blur(6px);
  display: flex; align-items: flex-start; justify-content: center;
  padding: min(12vh, 96px) 16px 24px;
  animation: fadein .16s ease;
}
@keyframes fadein { from { opacity: 0; } }
.cmd-modal {
  width: min(580px, 100%); max-height: min(520px, 76vh);
  background: var(--panel); border: 1px solid var(--line); border-radius: 18px;
  box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden;
  animation: cmdpop .18s cubic-bezier(.2,.8,.2,1);
}
@keyframes cmdpop { from { opacity: 0; transform: translateY(-8px) scale(.98); } }
.cmd-search {
  display: flex; align-items: center; gap: 10px; padding: 14px 16px;
  border-bottom: 1px solid var(--line); background: var(--panel);
}
.cmd-search-icon { color: var(--muted); flex-shrink: 0; }
.cmd-search input {
  flex: 1; border: 0; background: transparent; outline: none;
  font-size: 14.5px; color: var(--ink);
}
.cmd-search input::placeholder { color: var(--muted-2); }
.cmd-clear { width: 24px; height: 24px; border-radius: 6px; display: grid; place-items: center; color: var(--muted); }
.cmd-clear:hover { background: var(--panel-hover); color: var(--ink); }
.cmd-search kbd, .cmd-foot kbd {
  font-family: var(--sans); font-size: 10px; font-weight: 600;
  color: var(--muted); background: var(--panel-soft); border: 1px solid var(--line);
  border-radius: 5px; padding: 1px 6px;
}
.cmd-body { flex: 1; overflow-y: auto; padding: 8px; }
.cmd-empty { padding: 36px 16px; text-align: center; color: var(--muted); font-size: 13px; }
.cmd-group + .cmd-group { margin-top: 8px; }
.cmd-group-title {
  font-size: 10.5px; font-weight: 700; color: var(--muted-2);
  text-transform: uppercase; letter-spacing: .05em; padding: 6px 10px 4px;
}
.cmd-item {
  width: 100%; display: flex; align-items: center; gap: 10px;
  padding: 9px 10px; border-radius: 10px; text-align: left;
  color: var(--ink-2); font-size: 13px; transition: background-color .12s ease, color .12s ease;
}
.cmd-item.active { background: var(--accent-soft); color: var(--accent-deep); font-weight: 600; }
.cmd-item-icon {
  width: 28px; height: 28px; border-radius: 8px; background: var(--panel-soft);
  border: 1px solid var(--line); display: grid; place-items: center; flex-shrink: 0;
  color: var(--ink-2);
}
.cmd-item.active .cmd-item-icon { background: var(--panel); border-color: var(--accent-border); color: var(--accent-deep); }
.cmd-item-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cmd-item-hint { font-size: 11px; color: var(--muted-2); flex-shrink: 0; }
.cmd-item.active .cmd-item-hint { color: var(--accent-deep); opacity: .75; }
.cmd-enter { flex-shrink: 0; opacity: .7; }
.cmd-foot {
  display: flex; align-items: center; gap: 14px; padding: 9px 14px;
  border-top: 1px solid var(--line); background: var(--panel-soft);
  font-size: 11px; color: var(--muted);
}
.cmd-foot span { display: inline-flex; align-items: center; gap: 4px; }
</style>
