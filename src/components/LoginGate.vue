<script setup>
import { ref } from 'vue'
import { Lock, Eye, EyeOff, Loader2, ArrowRight } from 'lucide-vue-next'
import { loginWithPassword } from '../store.js'

const password = ref('')
const show = ref(false)
const busy = ref(false)
const error = ref('')

async function submit() {
  if (!password.value.trim() || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await loginWithPassword(password.value.trim())
    password.value = ''
  } catch (e) {
    error.value = String(e.message || '验证失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="login-gate">
    <form class="login-card" @submit.prevent="submit">
      <div class="login-logo">
        <svg viewBox="0 0 40 40" width="46" height="46" aria-hidden="true">
          <defs><linearGradient id="lgmark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb24a"/><stop offset="0.55" stop-color="#ff7a45"/><stop offset="1" stop-color="#ff4f2e"/></linearGradient></defs>
          <rect x="2" y="2" width="36" height="36" rx="12" fill="url(#lgmark)"/>
          <circle cx="19" cy="21" r="8.4" fill="none" stroke="#fff" stroke-width="2" opacity=".95"/>
          <path d="M19 12.6 L22.4 18 L19 21 L15.6 18 Z" fill="#fff"/>
          <path d="M27.2 25.2 L21.3 24.5 L19 21 L24.2 20.6 Z" fill="rgba(255,255,255,.9)"/>
          <path d="M10.8 25.2 L15.8 21.2 L19 21 L15.6 26.6 Z" fill="rgba(255,255,255,.8)"/>
          <circle cx="19" cy="21" r="2.2" fill="#fff2c9"/>
        </svg>
      </div>
      <h1>万象放映局</h1>
      <p class="login-sub">当前服务已开启访问鉴权，请输入访问密码进入工作台。</p>

      <div class="login-field">
        <Lock :size="15" class="field-ico" />
        <input
          v-model="password"
          :type="show ? 'text' : 'password'"
          class="login-input"
          placeholder="输入访问密码 (ACCESS_TOKEN)"
          autocomplete="current-password"
          autofocus
        />
        <button type="button" class="eye-btn" :title="show ? '隐藏' : '显示'" @click="show = !show">
          <EyeOff v-if="show" :size="15" />
          <Eye v-else :size="15" />
        </button>
      </div>

      <p v-if="error" class="login-error">{{ error }}</p>

      <button type="submit" class="btn btn-accent btn-lg login-submit" :disabled="busy || !password.trim()">
        <Loader2 v-if="busy" :size="16" class="spin" />
        <template v-else>
          <span>进入工作台</span>
          <ArrowRight :size="15" />
        </template>
      </button>

      <div class="login-foot">会话通过 HttpOnly Cookie 保存 · 服务端 SQLite 持久化</div>
    </form>
  </div>
</template>

<style scoped>
.login-gate {
  position: fixed; inset: 0; z-index: 950;
  background: var(--bg-grad);
  display: grid; place-items: center; padding: 20px;
}
.login-card {
  width: min(390px, 100%);
  background: var(--panel); border: 1px solid var(--line); border-radius: 22px;
  padding: 32px 28px 24px; box-shadow: var(--shadow-lg);
  display: flex; flex-direction: column; align-items: center; text-align: center;
}
.login-logo { filter: drop-shadow(0 8px 18px rgba(255, 95, 55, .28)); margin-bottom: 14px; }
.login-card h1 { margin: 0; font-size: 21px; font-weight: 800; letter-spacing: -.03em; color: var(--ink); }
.login-sub { margin: 6px 0 22px; font-size: 12.5px; color: var(--muted); line-height: 1.6; }
.login-field {
  width: 100%; position: relative; display: flex; align-items: center;
  border: 1px solid var(--line); border-radius: 12px; background: var(--panel-soft);
  padding: 0 10px 0 12px; height: 44px; transition: .15s;
}
.login-field:focus-within { border-color: var(--accent-border); background: var(--panel); box-shadow: 0 0 0 3px rgba(255, 106, 61, .12); }
.field-ico { color: var(--muted); flex-shrink: 0; margin-right: 8px; }
.login-input { flex: 1; border: 0; background: transparent; outline: none; font-size: 13.5px; color: var(--ink); }
.eye-btn { width: 28px; height: 28px; border-radius: 7px; display: grid; place-items: center; color: var(--muted); }
.eye-btn:hover { background: var(--panel-hover); color: var(--ink); }
.login-error { width: 100%; margin: 10px 0 0; font-size: 12px; color: var(--red); text-align: left; }
.login-submit { width: 100%; margin-top: 16px; }
.login-foot { margin-top: 16px; font-size: 11px; color: var(--muted-2); }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
</style>
