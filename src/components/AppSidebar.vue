<script setup>
import { computed } from 'vue'
import {
  Plus, Sparkles, Clapperboard, Workflow, Images, LibraryBig, Wand2, ShoppingBag, Shirt,
  Presentation, Flame, Settings, Gauge, Image as ImageIcon, Video, LayoutGrid, ChevronRight,
} from 'lucide-vue-next'
import { state, srcOf, openLightbox, createCanvas, activeCanvas, setActiveCanvas } from '../store.js'

const recent = computed(() => state.history.slice(0, 3))
const totalCreated = computed(() => state.usage.images + state.usage.videos)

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
  <aside class="sidebar" :class="{ open: state.mobileSidebar }">
    <div class="brand-row">
      <div class="brand">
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
        <div class="brand-text">
          <div class="brand-name">万象放映局</div>
          <div class="brand-sub">AI 影像创作台</div>
        </div>
      </div>
      <span class="vue-tag">Vue 3</span>
    </div>

    <button class="new-btn" @click="newCreation"><Plus :size="16" /> 开始新创作</button>

    <div class="side-scroll">
      <div class="side-label">创作</div>
      <nav class="side-nav">
        <button :class="{ active: active('studio') && state.studioTab !== 'video' }" @click="goStudio('text')"><Sparkles :size="16" /><span>生图工作台</span><ChevronRight :size="14" class="chev" /></button>
        <button :class="{ active: active('studio') && state.studioTab === 'video' }" @click="goStudio('video')"><Clapperboard :size="16" /><span>视频生成</span><ChevronRight :size="14" class="chev" /></button>
        <button :class="{ active: active('canvas') }" @click="go('canvas')"><Workflow :size="16" /><span>无限画布</span><span class="count-pill">{{ state.canvases.length }}</span></button>
        <button :class="{ active: active('gallery') }" @click="go('gallery')"><Images :size="16" /><span>素材库</span><span class="count-pill">{{ state.gallery.length }}</span></button>
      </nav>

      <div class="side-label" style="margin-top: 18px">工具箱</div>
      <nav class="side-nav compact">
        <button :class="{ active: state.ui.templateDrawer }" @click="state.ui.templateDrawer = true"><LibraryBig :size="15" /><span>提示词模板库</span><span class="mini-badge">3774</span></button>
        <button :class="{ active: active('skills') }" @click="go('skills')"><Wand2 :size="15" /><span>技能工坊</span></button>
        <button :class="{ active: active('ecommerce') }" @click="go('ecommerce')"><ShoppingBag :size="15" /><span>电商套图</span></button>
        <button :class="{ active: active('outfit') }" @click="go('outfit')"><Shirt :size="15" /><span>服饰穿戴</span></button>
        <button :class="{ active: active('ppt') }" @click="go('ppt')"><Presentation :size="15" /><span>图片转 PPT</span></button>
        <button :class="{ active: active('suite') }" @click="go('suite')"><Flame :size="15" /><span>爆款复刻 / 详情页</span></button>
      </nav>

      <div class="side-label recent-label">
        <span>最近生成</span>
        <button class="link-btn" @click="go('studio', { tab: 'text' })">全部</button>
      </div>
      <div class="recent-list">
        <button v-for="item in recent" :key="item.id" class="recent-item" @click="openLightbox(item)">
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
    </div>

    <div class="side-footer">
      <button class="usage-card" @click="go('usage')">
        <div class="usage-top"><span><Gauge :size="14" /> 用量与诊断</span><strong>{{ totalCreated }} 件</strong></div>
        <div class="usage-track"><div class="usage-fill" :style="{ width: Math.min(100, Math.max(4, totalCreated * 4)) + '%' }"></div></div>
        <div class="usage-note">本月已生成 {{ state.usage.images }} 张图片 · {{ state.usage.videos }} 段视频</div>
      </button>
      <div class="footer-row">
        <button class="settings-btn" :class="{ active: active('settings') }" @click="go('settings')"><Settings :size="16" /> 设置</button>
        <span class="server-state" :class="{ ok: state.server.ok }"><i></i>{{ state.server.ok ? '服务在线' : '服务离线' }}</span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 236px; flex-shrink: 0; height: 100%; background: #fff; border-right: 1px solid var(--line);
  display: flex; flex-direction: column; padding: 16px 14px 12px; z-index: 90;
}
.brand-row { display: flex; align-items: center; justify-content: space-between; padding: 2px 4px 14px; }
.brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
.brand-mark { display: grid; place-items: center; filter: drop-shadow(0 4px 8px rgba(255, 95, 55, .22)); }
.brand-name { font-size: 17.5px; font-weight: 800; letter-spacing: -.035em; line-height: 1.15; white-space: nowrap; }
.brand-sub { font-size: 10.5px; color: var(--muted); letter-spacing: .06em; margin-top: 2px; }
.vue-tag { font-size: 10px; font-weight: 700; color: #13804a; background: #e9f8ef; border: 1px solid #c5ecd5; border-radius: 6px; padding: 2px 6px; white-space: nowrap; }
.new-btn { width: 100%; height: 39px; border-radius: 11px; background: var(--ink); color: #fff; font-weight: 600; font-size: 13px; display: flex; align-items: center; justify-content: center; gap: 7px; box-shadow: 0 5px 14px rgba(20, 18, 15, .16); transition: .16s; margin-bottom: 16px; }
.new-btn:hover { background: #2c2a26; transform: translateY(-1px); }
.side-scroll { flex: 1; overflow-y: auto; overflow-x: hidden; margin: 0 -4px; padding: 0 4px 6px; }
.side-label { font-size: 11px; font-weight: 600; color: var(--muted-2); letter-spacing: .06em; text-transform: uppercase; padding: 0 8px 6px; }
.side-nav { display: flex; flex-direction: column; gap: 2px; }
.side-nav button { width: 100%; height: 36px; display: flex; align-items: center; gap: 9px; padding: 0 10px; border-radius: 10px; color: var(--ink-2); font-size: 13px; font-weight: 500; text-align: left; transition: .15s; }
.side-nav button:hover { background: #f6f4f0; color: var(--ink); }
.side-nav button.active { background: #171614; color: #fff; font-weight: 600; box-shadow: 0 4px 12px rgba(20, 18, 15, .15); }
.side-nav button.active .count-pill { background: rgba(255,255,255,.16); color: #fff; }
.side-nav.compact button { height: 33px; font-size: 12.5px; }
.side-nav.compact button.active { background: var(--accent-soft); color: var(--accent-deep); box-shadow: none; }
.chev { margin-left: auto; opacity: .35; }
.count-pill { margin-left: auto; font-size: 11px; background: #f1efeb; color: var(--muted); border-radius: 99px; padding: 1px 7px; font-weight: 600; }
.mini-badge { margin-left: auto; font-size: 10px; font-weight: 600; color: var(--muted); background: #f4f1ec; border-radius: 5px; padding: 0 5px; line-height: 17px; }
.recent-label { display: flex; align-items: center; justify-content: space-between; margin-top: 18px; }
.link-btn { font-size: 11px; color: var(--muted); font-weight: 500; padding: 0 2px; }
.link-btn:hover { color: var(--accent-deep); }
.recent-list { display: flex; flex-direction: column; gap: 4px; }
.recent-item { display: flex; align-items: center; gap: 9px; padding: 5px 6px; border-radius: 9px; text-align: left; transition: .15s; }
.recent-item:hover { background: #f7f5f1; }
.recent-thumb { width: 38px; height: 38px; border-radius: 7px; overflow: hidden; background: #efebe5; flex-shrink: 0; position: relative; }
.recent-thumb img, .recent-thumb video { width: 100%; height: 100%; object-fit: cover; }
.thumb-play { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; background: rgba(0,0,0,.28); }
.recent-info { min-width: 0; }
.recent-prompt { font-size: 12px; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }
.recent-meta { font-size: 10.5px; color: var(--muted-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; margin-top: 1px; }
.recent-empty { font-size: 12px; color: var(--muted-2); padding: 8px 8px 2px; }
.canvas-quick { display: flex; flex-direction: column; gap: 2px; }
.canvas-mini { display: flex; align-items: center; gap: 8px; padding: 6px 9px; border-radius: 8px; font-size: 12px; color: var(--ink-2); text-align: left; transition: .15s; }
.canvas-mini:hover { background: #f6f4f0; }
.canvas-mini.active { background: #fff4ee; color: var(--accent-deep); font-weight: 600; }
.canvas-mini span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.canvas-mini small { color: var(--muted-2); font-size: 10.5px; }
.canvas-mini.new { color: var(--muted); border: 1px dashed var(--line); margin-top: 4px; justify-content: center; }
.side-footer { border-top: 1px solid var(--line); padding-top: 11px; margin-top: 4px; }
.usage-card { display: block; width: 100%; text-align: left; background: #faf8f5; border: 1px solid #f0ece6; border-radius: 11px; padding: 10px 11px; margin-bottom: 9px; transition: .15s; }
.usage-card:hover { border-color: #e6dfd5; background: #fbf7f2; }
.usage-top { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ink-2); }
.usage-top span { display: inline-flex; align-items: center; gap: 5px; }
.usage-top strong { font-size: 11.5px; color: var(--ink); }
.usage-track { height: 4px; background: #ebe6de; border-radius: 99px; margin: 8px 0 6px; overflow: hidden; }
.usage-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #ffb24a, #ff6a3d); transition: width .4s; }
.usage-note { font-size: 10.5px; color: var(--muted); }
.footer-row { display: flex; align-items: center; justify-content: space-between; }
.settings-btn { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; color: var(--ink-2); padding: 6px 8px; border-radius: 8px; }
.settings-btn:hover, .settings-btn.active { background: #f4f1ed; color: var(--ink); }
.server-state { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--muted); }
.server-state i { width: 6px; height: 6px; border-radius: 50%; background: #c5c0b8; }
.server-state.ok i { background: #20b15a; box-shadow: 0 0 0 3px rgba(32,177,90,.12); }
@media (max-width: 900px) {
  .sidebar { position: fixed; left: 0; top: 0; bottom: 0; transform: translateX(-102%); transition: transform .25s ease; box-shadow: var(--shadow-lg); z-index: 90; }
  .sidebar.open { transform: translateX(0); }
}
</style>
