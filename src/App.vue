<script setup>
import { computed, onMounted, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { state, initStore, toggleSidebar } from './store.js'
import AppSidebar from './components/AppSidebar.vue'
import Topbar from './components/Topbar.vue'
import StudioView from './components/StudioView.vue'
const GalleryView = defineAsyncComponent(() => import('./components/GalleryView.vue'))
const CanvasView = defineAsyncComponent(() => import('./components/CanvasView.vue'))
const EcommerceView = defineAsyncComponent(() => import('./components/EcommerceView.vue'))
const OutfitView = defineAsyncComponent(() => import('./components/OutfitView.vue'))
const SettingsView = defineAsyncComponent(() => import('./components/SettingsView.vue'))
const PptView = defineAsyncComponent(() => import('./components/PptView.vue'))
const SuiteView = defineAsyncComponent(() => import('./components/SuiteView.vue'))
const SkillsView = defineAsyncComponent(() => import('./components/SkillsView.vue'))
const DramaView = defineAsyncComponent(() => import('./components/DramaView.vue'))
const UsageView = defineAsyncComponent(() => import('./components/UsageView.vue'))
const TemplateDrawer = defineAsyncComponent(() => import('./components/TemplateDrawer.vue'))
const OutfitGalleryPicker = defineAsyncComponent(() => import('./components/OutfitGalleryPicker.vue'))
import Lightbox from './components/Lightbox.vue'
import ToastHost from './components/ToastHost.vue'
import ShortcutHelp from './components/ShortcutHelp.vue'
import CommandPalette from './components/CommandPalette.vue'
import LoginGate from './components/LoginGate.vue'

const views = {
  studio: StudioView, gallery: GalleryView, canvas: CanvasView, drama: DramaView, ecommerce: EcommerceView, outfit: OutfitView,
  settings: SettingsView, ppt: PptView, suite: SuiteView, skills: SkillsView, usage: UsageView,
}
const currentView = computed(() => views[state.view] || StudioView)

function onKey(e) {
  const tag = e.target?.tagName?.toLowerCase()
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable
  if (e.key === 'Escape') {
    if (state.ui.commandOpen) state.ui.commandOpen = false
    else if (state.ui.lightbox) state.ui.lightbox = null
    else if (state.ui.templateDrawer) state.ui.templateDrawer = false
    else if (state.ui.shortcutHelp) state.ui.shortcutHelp = false
    state.mobileSidebar = false
  }
  if ((e.key === '?' || e.key === 'F1') && !typing) { e.preventDefault(); state.ui.shortcutHelp = !state.ui.shortcutHelp }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    state.ui.shortcutHelp = false
    state.ui.commandOpen = !state.ui.commandOpen
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b' && !typing) {
    e.preventDefault()
    toggleSidebar()
  }
}
onMounted(() => { initStore(); window.addEventListener('keydown', onKey) })
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <LoginGate v-if="state.auth.required && !state.auth.authenticated && state.ready" />
  <div v-else class="app-shell">
    <div v-if="state.mobileSidebar" class="mobile-scrim" @click="state.mobileSidebar = false"></div>
    <AppSidebar />
    <div class="main-shell">
      <Topbar />
      <main class="view-host">
        <div v-if="!state.ready" class="boot-screen">
          <div class="boot-logo">
            <svg viewBox="0 0 40 40" width="44" height="44" aria-hidden="true">
              <defs><linearGradient id="bootmark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb24a"/><stop offset="0.55" stop-color="#ff7a45"/><stop offset="1" stop-color="#ff4f2e"/></linearGradient></defs>
              <rect x="2" y="2" width="36" height="36" rx="12" fill="url(#bootmark)"/>
              <circle cx="19" cy="21" r="8.4" fill="none" stroke="#fff" stroke-width="2" opacity=".95"/>
              <path d="M19 12.6 L22.4 18 L19 21 L15.6 18 Z" fill="#fff"/>
              <path d="M27.2 25.2 L21.3 24.5 L19 21 L24.2 20.6 Z" fill="rgba(255,255,255,.9)"/>
              <path d="M10.8 25.2 L15.8 21.2 L19 21 L15.6 26.6 Z" fill="rgba(255,255,255,.8)"/>
              <circle cx="19" cy="21" r="2.2" fill="#fff2c9"/>
            </svg>
          </div>
          <p>正在加载万象放映局工作台…</p>
        </div>
        <Transition v-else name="view-fade" mode="out-in">
          <component :is="currentView" :key="state.view" />
        </Transition>
      </main>
    </div>
    <TemplateDrawer v-if="state.ui.templateDrawer" />
    <OutfitGalleryPicker v-if="state.ui.outfitPicker" />
    <Lightbox v-if="state.ui.lightbox" />
    <ShortcutHelp v-if="state.ui.shortcutHelp" />
    <CommandPalette v-if="state.ui.commandOpen" />
    <ToastHost />
  </div>
</template>

<style scoped>
.app-shell { display: flex; height: 100%; width: 100%; background: var(--bg); position: relative; }
.main-shell { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.view-host { flex: 1; min-height: 0; overflow: hidden; position: relative; }
.boot-screen { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; color: var(--muted); }
.boot-logo { width: 58px; height: 58px; border-radius: 18px; display: grid; place-items: center; filter: drop-shadow(0 10px 22px rgba(255, 95, 55, .28)); animation: pop .9s ease-in-out infinite alternate; }
@keyframes pop { from { transform: translateY(0) scale(1); } to { transform: translateY(-6px) scale(1.04); } }
.mobile-scrim { display: none; }
@media (max-width: 900px) {
  .mobile-scrim { display: block; position: fixed; inset: 0; background: var(--scrim); backdrop-filter: blur(2px); z-index: 80; }
}
</style>
