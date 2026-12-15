<script setup>
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-vue-next'
import { state } from '../store.js'
</script>

<template>
  <Teleport to="body">
    <Transition name="toast">
      <div v-if="state.toast" :key="state.toast.id" class="toast" :class="state.toast.type">
        <CheckCircle2 v-if="state.toast.type === 'success'" :size="16" />
        <AlertCircle v-else-if="state.toast.type === 'error'" :size="16" />
        <Info v-else :size="16" />
        <span>{{ state.toast.message }}</span>
        <button @click="state.toast = null"><X :size="13" /></button>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.toast {
  position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%); z-index: 900;
  display: flex; align-items: center; gap: 9px;
  max-width: min(520px, calc(100vw - 32px));
  background: rgba(24, 23, 21, .94); backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, .1);
  color: #fff; padding: 11px 13px 11px 14px; border-radius: 13px;
  box-shadow: 0 16px 42px rgba(0, 0, 0, .34); font-size: 12.5px; font-weight: 500; line-height: 1.45;
}
.toast.error { background: rgba(143, 38, 42, .96); border-color: rgba(255, 180, 180, .2); }
.toast.success svg:first-child { color: #6ee7a0; flex-shrink: 0; }
.toast.error svg:first-child { color: #ffd0d1; flex-shrink: 0; }
.toast.info svg:first-child { color: #ffd08b; flex-shrink: 0; }
.toast button { color: rgba(255, 255, 255, .6); display: grid; place-items: center; padding: 2px; margin-left: 3px; border-radius: 5px; transition: .14s; }
.toast button:hover { color: #fff; background: rgba(255, 255, 255, .12); }
.toast-enter-active, .toast-leave-active { transition: all .22s cubic-bezier(.2, .8, .2, 1); }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, 14px) scale(.96); }
</style>
