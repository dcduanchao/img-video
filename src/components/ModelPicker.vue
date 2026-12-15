<script setup>
import { computed, ref, nextTick, onBeforeUnmount, watch } from 'vue'
import { ChevronDown, Check, Search, Layers } from 'lucide-vue-next'
import { resolveChoice } from '../store.js'

const props = defineProps({
  groups: { type: Array, default: () => [] },
  modelValue: { type: Object, default: () => ({ channelId: '', model: '' }) },
  placeholder: { type: String, default: '选择模型' },
  compact: { type: Boolean, default: false },
  align: { type: String, default: 'left' },
})
const emit = defineEmits(['update:modelValue'])
const open = ref(false)
const query = ref('')
const trigger = ref(null)
const menu = ref(null)
const pos = ref({ left: 0, top: 0, width: 300, above: false })
const resolved = computed(() => resolveChoice(props.groups, props.modelValue))
const activeGroup = computed(() => props.groups.find((g) => g.id === resolved.value.channelId))
const filteredGroups = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.groups
  return props.groups.map((g) => ({ ...g, models: g.models.filter((m) => m.toLowerCase().includes(q) || g.name.toLowerCase().includes(q)) })).filter((g) => g.models.length)
})

function toggle() {
  if (open.value) { open.value = false; return }
  if (!props.groups.length) return
  const r = trigger.value.getBoundingClientRect()
  const width = Math.max(286, Math.min(360, window.innerWidth - 16))
  const left = props.align === 'right' ? Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)) : Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
  const estimated = 380
  const above = r.bottom + estimated > window.innerHeight && r.top > estimated
  pos.value = { left, top: above ? r.top - 6 : r.bottom + 6, width, above }
  query.value = ''
  open.value = true
  nextTick(() => {
    document.addEventListener('pointerdown', onDocDown, true)
    window.addEventListener('keydown', onWindowKey, true)
  })
}
function close() {
  if (!open.value) return
  open.value = false
  document.removeEventListener('pointerdown', onDocDown, true)
  window.removeEventListener('keydown', onWindowKey, true)
}
function onDocDown(e) {
  if (trigger.value?.contains(e.target) || menu.value?.contains(e.target)) return
  close()
}
function onWindowKey(e) {
  if (e.key !== 'Escape') return
  e.preventDefault(); e.stopPropagation()
  close()
  trigger.value?.focus()
}
function choose(group, model) {
  emit('update:modelValue', { channelId: group.id, model })
  close()
}
function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close() } }
watch(() => props.groups.length, (n) => { if (!n) close() })
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocDown, true)
  window.removeEventListener('keydown', onWindowKey, true)
})
</script>

<template>
  <div class="mp">
    <button ref="trigger" type="button" class="mp-trigger" :class="{ open, compact }" @click="toggle">
      <span class="mp-icon"><Layers :size="15" /></span>
      <span class="mp-text">
        <span class="mp-model">{{ resolved.model || placeholder }}</span>
        <span v-if="!compact" class="mp-channel">{{ activeGroup?.name || '未选择渠道' }}</span>
      </span>
      <ChevronDown :size="15" class="mp-chev" :class="{ flip: open }" />
    </button>
    <Teleport to="body">
      <Transition name="zoom">
        <div v-if="open" ref="menu" class="mp-menu" :style="{ left: pos.left + 'px', top: pos.top + 'px', width: pos.width + 'px', transform: pos.above ? 'translateY(-100%)' : 'none' }" role="menu" @keydown="onKey">
          <div class="mp-search">
            <Search :size="14" />
            <input v-model="query" placeholder="搜索渠道或模型…" autofocus />
          </div>
          <div class="mp-list">
            <div v-if="!filteredGroups.length" class="mp-empty">没有匹配的模型</div>
            <div v-for="g in filteredGroups" :key="g.id" class="mp-group">
              <div class="mp-group-name">{{ g.name }}</div>
              <button v-for="m in g.models" :key="m" type="button" class="mp-option" :class="{ selected: g.id === resolved.channelId && m === resolved.model }" @click="choose(g, m)">
                <span>{{ m }}</span>
                <Check v-if="g.id === resolved.channelId && m === resolved.model" :size="14" />
              </button>
            </div>
          </div>
          <div class="mp-foot">渠道与模型在「设置 → 渠道配置」中管理</div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.mp { position: relative; width: 100%; }
.mp-trigger { width: 100%; display: flex; align-items: center; gap: 9px; height: 40px; padding: 0 10px; border-radius: 11px; border: 1px solid var(--line); background: var(--panel); text-align: left; transition: .15s; }
.mp-trigger:hover, .mp-trigger.open { border-color: var(--accent-border); box-shadow: 0 0 0 3px rgba(255,106,61,.1); }
.mp-trigger.compact { height: 32px; border-radius: 8px; padding: 0 8px; }
.mp-icon { width: 25px; height: 25px; border-radius: 7px; background: var(--panel-soft); display: grid; place-items: center; color: var(--ink-2); flex-shrink: 0; }
.mp-text { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
.mp-model { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mp-channel { font-size: 10.5px; color: var(--muted); margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mp-chev { color: var(--muted); transition: transform .18s; flex-shrink: 0; }
.mp-chev.flip { transform: rotate(180deg); }
</style>

<style>
.mp-menu { position: fixed; z-index: 400; background: var(--panel-elev); border: 1px solid var(--line); border-radius: 13px; box-shadow: var(--shadow-lg); overflow: hidden; padding: 8px; }
.mp-search { display: flex; align-items: center; gap: 7px; padding: 0 8px; height: 34px; background: var(--panel-soft); border-radius: 9px; color: var(--muted); margin-bottom: 6px; }
.mp-search input { border: 0; background: transparent; outline: none; width: 100%; font-size: 12.5px; color: var(--ink); }
.mp-list { max-height: 290px; overflow-y: auto; padding-right: 2px; }
.mp-group { margin-bottom: 6px; }
.mp-group-name { font-size: 10.5px; color: var(--muted-2); font-weight: 700; letter-spacing: .04em; text-transform: uppercase; padding: 5px 8px 3px; }
.mp-option { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 9px; border-radius: 8px; font-size: 12.5px; color: var(--ink-2); text-align: left; transition: .12s; }
.mp-option:hover { background: var(--panel-hover); color: var(--ink); }
.mp-option.selected { background: var(--accent-soft); color: var(--accent-deep); font-weight: 600; }
.mp-empty { padding: 20px; text-align: center; color: var(--muted); font-size: 12px; }
.mp-foot { border-top: 1px solid var(--line); padding: 8px 8px 2px; font-size: 10.5px; color: var(--muted-2); margin-top: 4px; }
</style>
