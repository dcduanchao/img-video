<script setup>
import { ref, computed } from 'vue'
import { ImagePlus, X, UploadCloud, Loader2, Shirt } from 'lucide-vue-next'
import { importImageFiles, openOutfitPicker, openLightbox, srcOf, toast } from '../store.js'

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  max: { type: Number, default: 5 },
  title: { type: String, default: '参考图片' },
  hint: { type: String, default: '支持多选、拖拽或粘贴；单张 ≤10MB，合计 ≤16MB' },
  compact: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue'])
const input = ref(null)
const dragging = ref(false)
const busy = ref(false)
const canAdd = computed(() => props.modelValue.length < props.max)

async function addFiles(files) {
  if (!files?.length) return
  busy.value = true
  try {
    const total = props.modelValue.reduce((s, x) => s + (x.size || 0), 0)
    const remainBytes = 16 * 1024 * 1024 - total
    const list = []
    let used = 0
    for (const f of Array.from(files)) {
      if (used + f.size > remainBytes) { toast('参考图合计不能超过 16MB', 'error'); continue }
      used += f.size; list.push(f)
    }
    const added = await importImageFiles(list, { max: props.max - props.modelValue.length })
    if (added.length) emit('update:modelValue', [...props.modelValue, ...added])
  } finally { busy.value = false }
  if (input.value) input.value.value = ''
}
function onDrop(e) { dragging.value = false; addFiles(e.dataTransfer?.files) }
function onPaste(e) {
  const files = e.clipboardData?.files
  if (files?.length) { e.preventDefault(); addFiles(files) }
}
function remove(id) { emit('update:modelValue', props.modelValue.filter((x) => x.id !== id)) }
function previewRef(item) {
  const list = props.modelValue.map((r) => ({ id: r.id, kind: 'image', assetId: r.assetId, src: srcOf(r), prompt: r.name || '参考图' }))
  const current = list.find((r) => r.id === item.id) || { id: item.id, kind: 'image', assetId: item.assetId, src: srcOf(item), prompt: item.name || '参考图' }
  openLightbox(current, list)
}
function pickFromOutfit() {
  const remain = Math.max(0, props.max - props.modelValue.length)
  if (!remain) { toast(`最多选择 ${props.max} 张参考图`, 'info', 1400); return }
  openOutfitPicker({
    max: remain,
    onSelect: (picked) => {
      if (picked?.length) {
        emit('update:modelValue', [...props.modelValue, ...picked].slice(0, props.max))
        toast(`已从穿戴服饰图库添加 ${picked.length} 张`, 'success', 1400)
      }
    },
  })
}
</script>

<template>
  <div class="ru" :class="{ compact }" @dragover.prevent="dragging = true" @dragleave.prevent="dragging = false" @drop.prevent="onDrop" @paste="onPaste" tabindex="0">
    <div v-if="!compact" class="ru-head">
      <span class="field-label" style="margin: 0">{{ title }}</span>
      <span class="ru-count">{{ modelValue.length }}/{{ max }}<button v-if="modelValue.length" class="clear-link" @click="emit('update:modelValue', [])">清空</button></span>
    </div>
    <div class="ru-grid" :class="{ dragging }">
      <div v-for="(ref, i) in modelValue" :key="ref.id" class="ru-thumb" :title="(ref.name || '参考图') + '（点击全图预览）'" @click="previewRef(ref)">
        <img :src="srcOf(ref)" alt="" />
        <span class="ru-index" v-if="max > 1">{{ i + 1 }}</span>
        <button class="ru-x" @click.stop="remove(ref.id)" title="移除"><X :size="12" /></button>
      </div>
      <button v-if="canAdd" type="button" class="ru-add" :class="{ small: modelValue.length > 0 || compact }" @click="input.click()">
        <Loader2 v-if="busy" :size="18" class="spin" />
        <template v-else>
          <UploadCloud v-if="compact && !modelValue.length" :size="20" />
          <ImagePlus v-else :size="18" />
          <span>{{ compact && !modelValue.length ? '上传图片' : (modelValue.length ? '添加' : '上传参考图') }}</span>
        </template>
      </button>
      <button v-if="canAdd" type="button" class="ru-add ru-outfit" :class="{ small: modelValue.length > 0 || compact }" title="从穿戴服饰参考素材图库选择" @click="pickFromOutfit">
        <Shirt :size="18" />
        <span>穿戴服饰</span>
      </button>
    </div>
    <p v-if="!compact && hint" class="ru-hint">{{ hint }}</p>
    <input ref="input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" :multiple="max > 1" hidden @change="addFiles($event.target.files)" />
  </div>
</template>

<style scoped>
.ru { outline: none; border-radius: 10px; }
.ru:focus-visible { box-shadow: 0 0 0 3px rgba(255,106,61,.12); }
.ru-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.ru-count { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 8px; }
.clear-link { font-size: 11px; color: var(--accent-deep); font-weight: 500; }
.clear-link:hover { text-decoration: underline; }
.ru-grid { display: flex; flex-wrap: wrap; gap: 7px; padding: 3px; border-radius: 11px; transition: .15s; }
.ru-grid.dragging { background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent-border); }
.ru-thumb { width: 62px; height: 62px; border-radius: 9px; overflow: hidden; position: relative; border: 1px solid var(--line); background: var(--panel-soft); flex-shrink: 0; cursor: zoom-in; }
.compact .ru-thumb { width: 100%; height: 104px; flex: 1; min-width: 90px; }
.ru-thumb img { width: 100%; height: 100%; object-fit: cover; }
.ru-index { position: absolute; left: 4px; top: 4px; min-width: 17px; height: 17px; border-radius: 5px; background: rgba(15,14,12,.72); color: #fff; font-size: 10px; display: grid; place-items: center; padding: 0 4px; }
.ru-x { position: absolute; right: 3px; top: 3px; width: 18px; height: 18px; border-radius: 50%; background: rgba(15,14,12,.7); color: #fff; display: grid; place-items: center; opacity: 0; transition: .15s; }
.ru-thumb:hover .ru-x { opacity: 1; }
.ru-add { width: 62px; height: 62px; border-radius: 9px; border: 1.5px dashed var(--line-strong); background: var(--panel-soft); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; color: var(--muted); font-size: 10.5px; transition: .15s; flex-shrink: 0; }
.ru-add:hover { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent-deep); }
.ru-add.small { width: 44px; height: 62px; }
.ru-outfit.small { width: 58px; height: 62px; }
.compact .ru-add { width: 100%; height: 104px; flex: 1; flex-direction: row; gap: 7px; font-size: 12px; min-width: 96px; }
.compact .ru-grid:not(.compat) .ru-add.small { width: auto; }
.ru-hint { margin: 7px 0 0; font-size: 10.5px; color: var(--muted-2); line-height: 1.55; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
</style>
