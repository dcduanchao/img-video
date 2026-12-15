<script setup>
import { Menu, LibraryBig, Keyboard, Sparkles, Images, Workflow, ShoppingBag, Shirt, Presentation, Flame, CircleHelp } from 'lucide-vue-next'
import { state } from '../store.js'

const items = [
  { id: 'studio', label: '普通生图', icon: Sparkles },
  { id: 'gallery', label: '素材库', icon: Images },
  { id: 'canvas', label: '无限画布', icon: Workflow },
  { id: 'ecommerce', label: '电商模式', icon: ShoppingBag, badge: 'Beta' },
  { id: 'outfit', label: '服饰穿戴', icon: Shirt },
  { id: 'ppt', label: '图片转 PPT', icon: Presentation },
  { id: 'suite', label: '爆款复刻', icon: Flame },
]
function open(item) {
  state.view = item.id
  if (item.id === 'studio') { state.studioTab = 'text'; state.studio.mode = 'text' }
  state.mobileSidebar = false
}
const active = (id) => state.view === id || (id === 'studio' && state.view === 'studio')
</script>

<template>
  <header class="topbar">
    <button class="icon-btn menu-btn" title="打开导航" @click="state.mobileSidebar = !state.mobileSidebar"><Menu :size="19" /></button>
    <div class="top-left">
      <span class="workspace-name">Wanxiang<span>Studio</span></span>
      <span class="version-pill">v2.0</span>
    </div>
    <nav class="top-nav" aria-label="主工作区">
      <button v-for="item in items" :key="item.id" class="nav-pill" :class="{ active: active(item.id) }" @click="open(item)">
        <component :is="item.icon" :size="14" />
        <span>{{ item.label }}</span>
        <em v-if="item.badge">{{ item.badge }}</em>
      </button>
    </nav>
    <div class="top-actions">
      <button class="action-btn" title="提示词模板库" @click="state.ui.templateDrawer = true"><LibraryBig :size="16" /><span>模板库</span></button>
      <button class="icon-btn" title="快捷键 (?)" @click="state.ui.shortcutHelp = true"><Keyboard :size="17" /></button>
      <div class="conn"><i :class="{ ok: state.server.ok }"></i><span>{{ state.server.ok ? '已连接' : '离线' }}</span></div>
      <button class="avatar" title="YG 的工作台">YG</button>
    </div>
  </header>
</template>

<style scoped>
.topbar { height: 60px; flex-shrink: 0; display: flex; align-items: center; gap: 14px; padding: 0 20px; background: #fff; border-bottom: 1px solid var(--line); position: relative; z-index: 50; }
.menu-btn { display: none; }
.top-left { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.workspace-name { font-size: 15px; font-weight: 800; letter-spacing: -.02em; }
.workspace-name span { font-weight: 500; color: var(--ink-2); margin-left: 3px; }
.version-pill { font-size: 10px; font-weight: 600; color: #a06d57; background: #fbf1ea; border-radius: 5px; padding: 1px 5px; }
.top-nav { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: center; gap: 4px; overflow-x: auto; scrollbar-width: none; }
.top-nav::-webkit-scrollbar { display: none; }
.nav-pill { height: 34px; padding: 0 12px; border-radius: 99px; display: inline-flex; align-items: center; gap: 5px; color: var(--ink-2); font-size: 12.5px; font-weight: 500; white-space: nowrap; transition: .16s; flex-shrink: 0; }
.nav-pill:hover { background: #f5f2ee; color: var(--ink); }
.nav-pill.active { background: #171614; color: #fff; font-weight: 600; box-shadow: 0 5px 14px rgba(20, 18, 15, .16); }
.nav-pill em { font-style: normal; font-size: 9px; font-weight: 700; letter-spacing: .02em; background: linear-gradient(135deg, #ff8a4c, #ff5a33); color: #fff; border-radius: 4px; padding: 1px 4px; line-height: 1.35; }
.top-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.action-btn { height: 34px; padding: 0 11px; border-radius: 9px; border: 1px solid var(--line); display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; color: var(--ink-2); transition: .15s; background: #fff; }
.action-btn:hover { background: #f8f6f2; border-color: var(--line-strong); color: var(--ink); }
.conn { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--muted); margin-left: 2px; white-space: nowrap; }
.conn i { width: 6px; height: 6px; border-radius: 50%; background: #c6c1b9; }
.conn i.ok { background: #1eaf59; box-shadow: 0 0 0 3px rgba(30,175,89,.12); }
.avatar { width: 31px; height: 31px; border-radius: 50%; background: linear-gradient(135deg, #2d2b28, #0f0e0c); color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; box-shadow: 0 2px 8px rgba(0,0,0,.16); }
@media (max-width: 1220px) { .action-btn span { display: none; } .action-btn { width: 34px; padding: 0; justify-content: center; } }
@media (max-width: 900px) {
  .topbar { padding: 0 12px; gap: 8px; }
  .menu-btn { display: inline-flex; }
  .top-left { display: none; }
  .top-nav { justify-content: flex-start; }
  .conn { display: none; }
}
</style>
