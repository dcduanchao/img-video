<script setup>
import { computed, onMounted, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { state, initStore, srcOf } from './store.js'
import AppSidebar from './components/AppSidebar.vue'
import Topbar from './components/Topbar.vue'
import StudioView from './components/StudioView.vue'
import GalleryView from './components/GalleryView.vue'
import CanvasView from './components/CanvasView.vue'
import EcommerceView from './components/EcommerceView.vue'
import OutfitView from './components/OutfitView.vue'
import SettingsView from './components/SettingsView.vue'
import PptView from './components/PptView.vue'
import SuiteView from './components/SuiteView.vue'
import SkillsView from './components/SkillsView.vue'
import UsageView from './components/UsageView.vue'
import TemplateDrawer from './components/TemplateDrawer.vue'
import Lightbox from './components/Lightbox.vue'
import ToastHost from './components/ToastHost.vue'
import ShortcutHelp from './components/ShortcutHelp.vue'

const views = {
  studio: StudioView, gallery: GalleryView, canvas: CanvasView, ecommerce: EcommerceView, outfit: OutfitView,
  settings: SettingsView, ppt: PptView, suite: SuiteView, skills: SkillsView, usage: UsageView,
}
const currentView = computed(() => views[state.view] || StudioView)

function onKey(e) {
  const tag = e.target?.tagName?.toLowerCase()
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable
  if (e.key === 'Escape') {
    if (state.ui.lightbox) state.ui.lightbox = null
    else if (state.ui.templateDrawer) state.ui.templateDrawer = false
    else if (state.ui.shortcutHelp) state.ui.shortcutHelp = false
    state.mobileSidebar = false
  }
  if ((e.key === '?' || e.key === 'F1') && !typing) { e.preventDefault(); state.ui.shortcutHelp = !state.ui.shortcutHelp }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); state.ui.shortcutHelp = false; if (!typing) state.ui.commandOpen = true }
}
onMounted(() => { initStore(); window.addEventListener('keydown', onKey) })
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="app-shell">
    <div v-if="state.mobileSidebar" class="mobile-scrim" @click="state.mobileSidebar = false"></div>
    <AppSidebar />
    <div class="main-shell">
      <Topbar />
      <main class="view-host">
        <div v-if="!state.ready" class="boot-screen">
          <div class="boot-logo">团</div>
          <p>正在加载万象放映局工作台…</p>
        </div>
        <component v-else :is="currentView" :key="state.view" />
      </main>
    </div>
    <TemplateDrawer v-if="state.ui.templateDrawer" />
    <Lightbox v-if="state.ui.lightbox" />
    <ShortcutHelp v-if="state.ui.shortcutHelp" />
    <ToastHost />
  </div>
</template>

<style scoped>
.app-shell { display: flex; height: 100%; width: 100%; background: var(--bg); position: relative; }
.main-shell { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.view-host { flex: 1; min-height: 0; overflow: hidden; position: relative; }
.boot-screen { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; color: var(--muted); }
.boot-logo { width: 54px; height: 54px; border-radius: 16px; background: var(--ink); color: #fff; font-weight: 800; font-size: 24px; display: grid; place-items: center; box-shadow: var(--shadow); animation: pop .8s ease infinite alternate; }
@keyframes pop { from { transform: translateY(0); } to { transform: translateY(-6px); } }
.mobile-scrim { display: none; }
@media (max-width: 900px) {
  .mobile-scrim { display: block; position: fixed; inset: 0; background: rgba(0,0,0,.32); z-index: 80; }
}
</style>
