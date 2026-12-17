<script setup>
import { computed } from 'vue'
import {
  Plus, Sparkles, Clapperboard, Workflow, Images, LibraryBig, Wand2, ShoppingBag, Shirt,
  Presentation, Flame, Settings, Gauge, Video, LayoutGrid, ChevronRight, Film,
} from 'lucide-vue-next'
import { state, srcOf, openLightbox, createCanvas, setActiveCanvas } from '../store.js'

const recent = computed(() => state.history.slice(0, 3))
const totalCreated = computed(() => state.usage.images + state.usage.videos)
const collapsed = computed(() => state.ui.sidebarCollapsed)

function go(view, opts = {}) {
  state.view = view
  state.mobileSidebar = false
  if (opts.tab) state.studioTab = opts.tab
  if (opts.studioMode) state.studio.mode = opts.studioMode
  if (opts.suiteTab) state.suiteTab = opts.suiteTab
  if (opts.settingsTab) state.ui.settingsTab = opts.settingsTab
}
function goStudio(tab) {
  state.view = 'studio'
  state.studioTab = tab
  if (tab === 'video') state.studio.mode = 'video'
  else if (tab === 'edit') state.studio.mode = 'edit'
  else state.studio.mode = 'text'
  state.mobileSidebar = false
}
function newCreation() {
  state.view = 'studio'; state.studioTab = 'text'; state.studio.mode = 'text'; state.studio.prompt = ''
  state.mobileSidebar = false
}
function newCanvas() {
  createCanvas('未命名画布'); state.view = 'canvas'; state.mobileSidebar = false
}
const active = (name) => state.view === name
</script>

<template>
  <aside class="sidebar" :class="{ open: state.mobileSidebar, collapsed }">
    <div class="brand-row">
      <div class="brand" :title="collapsed ? '万象放映局 · AI 影像创作台' : ''">
        <div class="brand-mark">
          <svg viewBox="0 0 40 40" width="34" height="34" aria-hidden="true">
            <defs><linearGradient id="wxmark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb24a"/><stop offset="0.55" stop-color="#ff7a45"/><stop offset="1" stop-color="#ff4f2e"/></linearGradient></defs>
            <rect x="2" y="2" width="36" height="36" rx="12" fill="url(#wxmark)"/>
            <circle cx="19" cy="21" r="8.4" fill="none" stroke="#fff" stroke-width="2" opacity=".95"/>
            <path d="M19 12.6 L22.4 18 L19 21 L15.6 18 Z" fill="#fff"/>
            <path d="M27.2 25.2 L21.3 24.5 L19 21 L24.2 20.6 Z" fill="rgba(255,255,255,.9)"/>
            <path d="M10.8 25.2 L15.8 21.2 L19 21 L15.6 26.6 Z" fill="rgba(255,255,255,.8)"/>
            <circle cx="19" cy="21" r="2.2" fill="#fff2c9"/>
            <path d="M28.8 9.2 l1.1 2.5 2.5 1.1 -2.5 1.1 -1.1 2.5 -1.1-2.5 -2.5-1.1 2.5-1.1 z" fill="#fff" opacity=".95"/>
          </svg>
        </div>
        <div v-if="!collapsed" class="brand-text">
          <div class="brand-name">万象放映局</div>
          <div class="brand-sub">AI 影像创作台</div>
        </div>
      </div>
      <span v-if="!collapsed" class="vue-tag">Vue 3</span>
    </div>

    <button class="new-btn" :title="collapsed ? '开始新创作' : ''" @click="newCreation">
      <Plus :size="16" />
      <span v-if="!collapsed">开始新创作</span>
    </button>

    <div class="side-scroll">
      <div v-if="!collapsed" class="side-label">创作</div>
      <nav class="side-nav">
        <button :class="{ active: active('studio') && state.studioTab !== 'video' }" title="生图工作台" @click="goStudio('text')">
          <Sparkles :size="16" /><span v-if="!collapsed">生图工作台</span><ChevronRight v-if="!collapsed" :size="14" class="chev" />
        </button>
        <button :class="{ active: active('studio') && state.studioTab === 'video' }" title="视频生成" @click="goStudio('video')">
          <Clapperboard :size="16" /><span v-if="!collapsed">视频生成</span><ChevronRight v-if="!collapsed" :size="14" class="chev" />
        </button>
        <button :class="{ active: active('drama') }" title="短剧工坊" @click="go('drama')">
          <Film :size="16" /><span v-if="!collapsed">短剧工坊</span><span v-if="!collapsed" class="count-pill">{{ state.dramas.length }}</span>
        </button>
        <button :class="{ active: active('canvas') }" title="无限画布" @click="go('canvas')">
          <Workflow :size="16" /><span v-if="!collapsed">无限画布</span><span v-if="!collapsed" class="count-pill">{{ state.canvases.length }}</span>
        </button>
        <button :class="{ active: active('canvas2') }" title="无限画布 2（自由设计板 · LeaferJS）" @click="go('canvas2')">
          <LayoutGrid :size="16" /><span v-if="!collapsed">无限画布 2</span><span v-if="!collapsed" class="mini-badge">自由</span>
        </button>
        <button :class="{ active: active('gallery') }" title="素材库" @click="go('gallery')">
          <Images :size="16" /><span v-if="!collapsed">素材库</span><span v-if="!collapsed" class="count-pill">{{ state.gallery.length }}</span>
        </button>
      </nav>

      <div v-if="!collapsed" class="side-label" style="margin-top: 18px">工具箱</div>
      <div v-else class="rail-divider"></div>
      <nav class="side-nav compact">
        <button :class="{ active: state.ui.templateDrawer }" title="提示词模板库 (3774)" @click="state.ui.templateDrawer = true">
          <LibraryBig :size="15" /><span v-if="!collapsed">提示词模板库</span><span v-if="!collapsed" class="mini-badge">3774</span>
        </button>
        <button :class="{ active: active('skills') }" title="技能工坊" @click="go('skills')">
          <Wand2 :size="15" /><span v-if="!collapsed">技能工坊</span>
        </button>
        <button :class="{ active: active('ecommerce') }" title="电商套图" @click="go('ecommerce')">
          <ShoppingBag :size="15" /><span v-if="!collapsed">电商套图</span>
        </button>
        <button :class="{ active: active('outfit') }" title="服饰穿戴" @click="go('outfit')">
          <Shirt :size="15" /><span v-if="!collapsed">服饰穿戴</span>
        </button>
        <button :class="{ active: active('ppt') }" title="图片转 PPT" @click="go('ppt')">
          <Presentation :size="15" /><span v-if="!collapsed">图片转 PPT</span>
        </button>
        <button :class="{ active: active('suite') }" title="爆款复刻 / 详情页" @click="go('suite')">
          <Flame :size="15" /><span v-if="!collapsed">爆款复刻 / 详情页</span>
        </button>
      </nav>

      <template v-if="!collapsed">
        <div class="side-label recent-label">
          <span>最近生成</span>
          <button class="link-btn" @click="go('studio', { tab: 'text' })">全部</button>
        </div>
        <div class="recent-list">
          <button v-for="item in recent" :key="item.id" class="recent-item" @click="openLightbox(item, state.history)">
            <div class="recent-thumb">
              <video v-if="item.kind === 'video'" :src="srcOf(item)" muted />
              <img v-else :src="srcOf(item)" alt="" loading="lazy" />
              <span v-if="item.kind === 'video'" class="thumb-play"><Video :size="11" /></span>
            </div>
            <div class="recent-info">
              <div class="recent-prompt">{{ item.prompt }}</div>
              <div class="recent-meta">{{ item.kind === 'video' ? '视频' : '图片' }} · {{ item.model }}</div>
            </div>
          </button>
          <div v-if="!recent.length" class="recent-empty">还没有作品，开始第一次创作吧</div>
        </div>

        <div class="side-label" style="margin-top: 16px">我的画布</div>
        <div class="canvas-quick">
          <button v-for="c in state.canvases.slice(0, 3)" :key="c.id" class="canvas-mini" :class="{ active: c.id === state.activeCanvasId }" @click="setActiveCanvas(c.id); go('canvas')">
            <LayoutGrid :size="14" /><span>{{ c.title }}</span><small>{{ c.nodes.length }}</small>
          </button>
          <button class="canvas-mini new" @click="newCanvas"><Plus :size="14" /><span>新建画布</span></button>
        </div>
      </template>
    </div>

    <div class="side-footer">
      <button v-if="!collapsed" class="usage-card" @click="go('usage')">
        <div class="usage-top"><span><Gauge :size="14" /> 用量与诊断</span><strong>{{ totalCreated }} 件</strong></div>
        <div class="usage-track"><div class="usage-fill" :style="{ width: Math.min(100, Math.max(4, totalCreated * 4)) + '%' }"></div></div>
        <div class="usage-note">本月已生成 {{ state.usage.images }} 张图片 · {{ state.usage.videos }} 段视频</div>
      </button>
      <button v-else class="rail-icon-btn" :class="{ active: active('usage') }" title="用量与诊断" @click="go('usage')">
        <Gauge :size="16" />
      </button>
      <div class="footer-row" :class="{ center: collapsed }">
        <button class="settings-btn" :class="{ active: active('settings') }" title="设置" @click="go('settings')">
          <Settings :size="16" /><span v-if="!collapsed">设置</span>
        </button>
        <span v-if="!collapsed" class="server-state" :class="{ ok: state.server.ok }"><i></i>{{ state.server.ok ? '服务在线' : '服务离线' }}</span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 236px; flex-shrink: 0; height: 100%; background: var(--panel); border-right: 1px solid var(--line);
  display: flex; flex-direction: column; padding: 15px 13px 12px; z-index: 90;
  transition: width .22s cubic-bezier(.2,.8,.2,1), background-color .2s ease, border-color .2s ease;
}
.sidebar.collapsed { width: 66px; padding: 15px 10px 12px; align-items: center; }
.brand-row { display: flex; align-items: center; justify-content: space-between; padding: 2px 4px 14px; width: 100%; }
.sidebar.collapsed .brand-row { justify-content: center; padding: 2px 0 14px; }
.brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
.brand-mark { display: grid; place-items: center; filter: drop-shadow(0 4px 8px rgba(255, 95, 55, .24)); flex-shrink: 0; }
.brand-name { font-size: 17px; font-weight: 800; letter-spacing: -.035em; line-height: 1.15; white-space: nowrap; color: var(--ink); }
.brand-sub { font-size: 10.5px; color: var(--muted); letter-spacing: .06em; margin-top: 2px; }
.vue-tag { font-size: 10px; font-weight: 700; color: var(--green); background: rgba(24, 160, 88, .12); border: 1px solid rgba(24, 160, 88, .24); border-radius: 6px; padding: 2px 6px; white-space: nowrap; }
.new-btn {
  width: 100%; height: 39px; border-radius: 11px;
  background: var(--ink); color: var(--panel); font-weight: 600; font-size: 13px;
  display: flex; align-items: center; justify-content: center; gap: 7px;
  box-shadow: 0 5px 14px rgba(0, 0, 0, .14); transition: all .16s ease; margin-bottom: 14px; flex-shrink: 0;
}
.sidebar.collapsed .new-btn { width: 42px; height: 40px; border-radius: 11px; }
.new-btn:hover { opacity: .92; transform: translateY(-1px); }
.new-btn:active { transform: scale(.97); }
.side-scroll { flex: 1; width: 100%; overflow-y: auto; overflow-x: hidden; margin: 0 -4px; padding: 0 4px 6px; }
.sidebar.collapsed .side-scroll { margin: 0; padding: 0 0 6px; display: flex; flex-direction: column; align-items: center; }
.side-label { font-size: 11px; font-weight: 600; color: var(--muted-2); letter-spacing: .06em; text-transform: uppercase; padding: 0 8px 6px; }
.rail-divider { width: 26px; height: 1px; background: var(--line); margin: 10px auto; }
.side-nav { display: flex; flex-direction: column; gap: 2px; width: 100%; }
.side-nav button {
  width: 100%; height: 36px; display: flex; align-items: center; gap: 9px; padding: 0 10px;
  border-radius: 10px; color: var(--ink-2); font-size: 13px; font-weight: 500; text-align: left;
  transition: background-color .15s ease, color .15s ease, transform .12s ease;
}
.sidebar.collapsed .side-nav button { width: 42px; height: 38px; padding: 0; justify-content: center; margin: 0 auto; }
.side-nav button:hover { background: var(--panel-hover); color: var(--ink); }
.side-nav button.active { background: var(--ink); color: var(--panel); font-weight: 600; box-shadow: 0 4px 12px rgba(0, 0, 0, .14); }
.side-nav button.active .count-pill { background: rgba(128, 128, 128, .24); color: var(--panel); }
.side-nav.compact button { height: 33px; font-size: 12.5px; }
.sidebar.collapsed .side-nav.compact button { height: 36px; }
.side-nav.compact button.active { background: var(--accent-soft); color: var(--accent-deep); box-shadow: none; }
.chev { margin-left: auto; opacity: .35; }
.count-pill { margin-left: auto; font-size: 11px; background: var(--panel-hover); color: var(--muted); border-radius: 99px; padding: 1px 7px; font-weight: 600; }
.mini-badge { margin-left: auto; font-size: 10px; font-weight: 600; color: var(--muted); background: var(--panel-hover); border-radius: 5px; padding: 0 5px; line-height: 17px; }
.recent-label { display: flex; align-items: center; justify-content: space-between; margin-top: 18px; }
.link-btn { font-size: 11px; color: var(--muted); font-weight: 500; padding: 0 2px; }
.link-btn:hover { color: var(--accent-deep); }
.recent-list { display: flex; flex-direction: column; gap: 4px; }
.recent-item { display: flex; align-items: center; gap: 9px; padding: 5px 6px; border-radius: 9px; text-align: left; transition: .15s; }
.recent-item:hover { background: var(--panel-hover); }
.recent-thumb { width: 38px; height: 38px; border-radius: 7px; overflow: hidden; background: var(--panel-soft); flex-shrink: 0; position: relative; }
.recent-thumb img, .recent-thumb video { width: 100%; height: 100%; object-fit: cover; }
.thumb-play { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; background: rgba(0,0,0,.28); }
.recent-info { min-width: 0; }
.recent-prompt { font-size: 12px; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }
.recent-meta { font-size: 10.5px; color: var(--muted-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; margin-top: 1px; }
.recent-empty { font-size: 12px; color: var(--muted-2); padding: 8px 8px 2px; }
.canvas-quick { display: flex; flex-direction: column; gap: 2px; }
.canvas-mini { display: flex; align-items: center; gap: 8px; padding: 6px 9px; border-radius: 8px; font-size: 12px; color: var(--ink-2); text-align: left; transition: .15s; }
.canvas-mini:hover { background: var(--panel-hover); }
.canvas-mini.active { background: var(--accent-soft); color: var(--accent-deep); font-weight: 600; }
.canvas-mini span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.canvas-mini small { color: var(--muted-2); font-size: 10.5px; }
.canvas-mini.new { color: var(--muted); border: 1px dashed var(--line); margin-top: 4px; justify-content: center; }
.side-footer { border-top: 1px solid var(--line); padding-top: 11px; margin-top: 4px; width: 100%; display: flex; flex-direction: column; gap: 6px; }
.usage-card { display: block; width: 100%; text-align: left; background: var(--panel-soft); border: 1px solid var(--line); border-radius: 11px; padding: 10px 11px; margin-bottom: 3px; transition: .15s; }
.usage-card:hover { border-color: var(--line-strong); background: var(--panel-hover); }
.usage-top { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ink-2); }
.usage-top span { display: inline-flex; align-items: center; gap: 5px; }
.usage-top strong { font-size: 11.5px; color: var(--ink); }
.usage-track { height: 4px; background: var(--line); border-radius: 99px; margin: 8px 0 6px; overflow: hidden; }
.usage-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #ffb24a, #ff6a3d); transition: width .4s; }
.usage-note { font-size: 10.5px; color: var(--muted); }
.rail-icon-btn { width: 42px; height: 36px; border-radius: 9px; display: grid; place-items: center; color: var(--ink-2); margin: 0 auto; transition: .15s; }
.rail-icon-btn:hover, .rail-icon-btn.active { background: var(--panel-hover); color: var(--ink); }
.footer-row { display: flex; align-items: center; justify-content: space-between; }
.footer-row.center { justify-content: center; }
.settings-btn { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; color: var(--ink-2); padding: 6px 8px; border-radius: 8px; transition: .15s; }
.settings-btn:hover, .settings-btn.active { background: var(--panel-hover); color: var(--ink); }
.server-state { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--muted); }
.server-state i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted-2); }
.server-state.ok i { background: var(--green); box-shadow: 0 0 0 3px rgba(32, 177, 90, .14); }
@media (max-width: 900px) {
  .sidebar { position: fixed; left: 0; top: 0; bottom: 0; width: 248px !important; transform: translateX(-102%); transition: transform .25s ease; box-shadow: var(--shadow-lg); z-index: 90; align-items: stretch !important; }
  .sidebar.open { transform: translateX(0); }
}
</style>
