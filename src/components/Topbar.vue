<script setup>
import {
  Menu, LibraryBig, Keyboard, Sparkles, Images, Workflow, ShoppingBag, Shirt, Presentation, Flame,
  Search, Sun, Moon, PanelLeftClose, PanelLeftOpen, Settings, Film, LogOut,
} from 'lucide-vue-next'
import { state, toggleTheme, toggleSidebar, logoutSession } from '../store.js'

const items = [
  { id: 'studio', label: '影像创作', icon: Sparkles },
  { id: 'drama', label: '短剧工坊', icon: Film, badge: 'New' },
  { id: 'gallery', label: '素材库', icon: Images },
  { id: 'canvas', label: '无限画布', icon: Workflow },
  { id: 'ecommerce', label: '电商模式', icon: ShoppingBag, badge: 'Beta' },
  { id: 'outfit', label: '服饰穿戴', icon: Shirt },
  { id: 'ppt', label: '图片转 PPT', icon: Presentation },
  { id: 'suite', label: '爆款复刻', icon: Flame },
]
function open(item) {
  state.view = item.id
  state.mobileSidebar = false
}
const active = (id) => state.view === id
</script>

<template>
  <header class="topbar">
    <button class="icon-btn menu-btn" title="打开导航" @click="state.mobileSidebar = !state.mobileSidebar"><Menu :size="19" /></button>
    <button
      class="icon-btn collapse-btn"
      :title="state.ui.sidebarCollapsed ? '展开侧边栏 (Ctrl+B)' : '折叠侧边栏 (Ctrl+B)'"
      @click="toggleSidebar"
    >
      <PanelLeftOpen v-if="state.ui.sidebarCollapsed" :size="17" />
      <PanelLeftClose v-else :size="17" />
    </button>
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
      <button class="cmd-trigger" title="快速命令与搜索 (Ctrl+K)" @click="state.ui.commandOpen = true">
        <Search :size="14" />
        <span>搜索 / 命令</span>
        <kbd>⌘K</kbd>
      </button>
      <button class="action-btn" title="提示词模板库" @click="state.ui.templateDrawer = true">
        <LibraryBig :size="15" /><span>模板库</span>
      </button>
      <button
        class="icon-btn"
        :title="state.ui.theme === 'dark' ? '切换浅色模式' : '切换暗夜模式'"
        @click="toggleTheme"
      >
        <Sun v-if="state.ui.theme === 'dark'" :size="16" />
        <Moon v-else :size="16" />
      </button>
      <button class="icon-btn shortcut-btn" title="快捷键 (?)" @click="state.ui.shortcutHelp = true"><Keyboard :size="16" /></button>
      <button v-if="state.auth.required && state.auth.authenticated" class="icon-btn" title="退出登录" @click="logoutSession"><LogOut :size="16" /></button>
      <button
        class="conn-pill"
        :class="{ ok: state.server.ok }"
        :title="state.server.ok ? '本地服务已连接 · 点击查看用量与诊断' : '本地服务未连接 · 点击检查设置'"
        @click="state.view = state.server.ok ? 'usage' : 'settings'"
      >
        <i></i><span>{{ state.server.ok ? '在线' : '离线' }}</span>
      </button>
      <button class="avatar" title="设置与工作台配置" @click="state.view = 'settings'">
        <Settings :size="14" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  height: 58px; flex-shrink: 0; display: flex; align-items: center; gap: 10px;
  padding: 0 18px; background: var(--panel); border-bottom: 1px solid var(--line);
  position: relative; z-index: 50; transition: background-color .2s ease, border-color .2s ease;
}
.menu-btn { display: none; }
.collapse-btn { flex-shrink: 0; }
.top-left { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
.workspace-name { font-size: 14.5px; font-weight: 800; letter-spacing: -.02em; color: var(--ink); }
.workspace-name span { font-weight: 500; color: var(--ink-2); margin-left: 3px; }
.version-pill { font-size: 10px; font-weight: 600; color: var(--accent-deep); background: var(--accent-soft); border-radius: 5px; padding: 1px 5px; }
.top-nav { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: center; gap: 3px; overflow-x: auto; scrollbar-width: none; }
.top-nav::-webkit-scrollbar { display: none; }
.nav-pill {
  height: 33px; padding: 0 11px; border-radius: 99px;
  display: inline-flex; align-items: center; gap: 5px;
  color: var(--ink-2); font-size: 12.5px; font-weight: 500; white-space: nowrap;
  transition: background-color .16s ease, color .16s ease, box-shadow .16s ease, transform .12s ease;
  flex-shrink: 0;
}
.nav-pill:hover { background: var(--panel-hover); color: var(--ink); }
.nav-pill:active { transform: scale(.97); }
.nav-pill.active { background: var(--ink); color: var(--panel); font-weight: 600; box-shadow: 0 4px 12px rgba(0, 0, 0, .14); }
.nav-pill em {
  font-style: normal; font-size: 9px; font-weight: 700; letter-spacing: .02em;
  background: linear-gradient(135deg, #ff8a4c, #ff5a33); color: #fff;
  border-radius: 4px; padding: 1px 4px; line-height: 1.35;
}
.top-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.cmd-trigger {
  height: 33px; padding: 0 9px 0 10px; border-radius: 9px;
  border: 1px solid var(--line); background: var(--panel-soft);
  display: inline-flex; align-items: center; gap: 7px;
  font-size: 12px; color: var(--muted); transition: all .15s ease;
}
.cmd-trigger:hover { border-color: var(--line-strong); color: var(--ink); background: var(--panel-hover); }
.cmd-trigger kbd {
  font-family: var(--sans); font-size: 10px; font-weight: 600;
  color: var(--muted); background: var(--panel); border: 1px solid var(--line);
  border-radius: 5px; padding: 0 5px; line-height: 18px;
}
.action-btn {
  height: 33px; padding: 0 11px; border-radius: 9px; border: 1px solid var(--line);
  display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500;
  color: var(--ink-2); transition: all .15s ease; background: var(--panel);
}
.action-btn:hover { background: var(--panel-hover); border-color: var(--line-strong); color: var(--ink); }
.conn-pill {
  height: 28px; padding: 0 9px; border-radius: 99px;
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 11px; font-weight: 500; color: var(--muted);
  background: var(--panel-soft); border: 1px solid var(--line); white-space: nowrap;
  transition: all .15s ease;
}
.conn-pill:hover { border-color: var(--line-strong); color: var(--ink); }
.conn-pill i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted-2); }
.conn-pill.ok i { background: var(--green); box-shadow: 0 0 0 3px rgba(30, 175, 89, .18); }
.avatar {
  width: 31px; height: 31px; border-radius: 50%;
  background: var(--ink); color: var(--panel);
  display: grid; place-items: center; transition: transform .15s ease, opacity .15s ease;
}
.avatar:hover { transform: scale(1.06); opacity: .9; }

@media (max-width: 1360px) {
  .cmd-trigger span, .cmd-trigger kbd { display: none; }
  .cmd-trigger { width: 33px; padding: 0; justify-content: center; }
}
@media (max-width: 1220px) {
  .action-btn span { display: none; }
  .action-btn { width: 33px; padding: 0; justify-content: center; }
}
@media (max-width: 900px) {
  .topbar { height: 52px; padding: 0 10px; gap: 6px; }
  .menu-btn { display: inline-flex; }
  .collapse-btn { display: none; }
  .top-left { display: none; }
  .top-nav { justify-content: flex-start; gap: 2px; }
  .nav-pill { height: 30px; padding: 0 9px; font-size: 12px; }
  .conn-pill { display: none; }
}
@media (max-width: 640px) {
  .shortcut-btn { display: none; }
  .top-actions { gap: 3px; }
  .cmd-trigger, .action-btn { width: 31px; height: 31px; }
  .avatar { width: 29px; height: 29px; }
}
</style>
