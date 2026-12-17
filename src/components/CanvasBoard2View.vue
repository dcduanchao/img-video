<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue'
import { App, Rect, Text, Image as LeaferImage, Ellipse, Frame, EditorEvent } from 'leafer-editor'
import {
  MousePointer2, Hand, Type, Square, Circle, Frame as FrameIcon, Image as ImageIcon,
  FolderOpen, Sparkles, Loader2, Maximize, Trash2, Copy, Download, MessageSquare,
  X, Send, ChevronDown, Plus, Pencil, Check, Layers, ZoomIn, ZoomOut, ArrowUpToLine,
  ArrowDownToLine, Eraser, FolderPlus, RotateCcw,
} from 'lucide-vue-next'
import ModelPicker from './ModelPicker.vue'
import {
  state, uid, nowIso, toast, srcOf, imageGroups, textGroups, resolveChoice, findChannel,
  runImageGeneration, registerAsset, pushGalleryItem, downloadCurrent,
} from '../store.js'
import { chatCompletion } from '../lib/api.js'

const LS_KEY = 'wanxiang.leaferBoards.v1'

/* ------------------------------ 多画板状态 ------------------------------ */

function loadBoards() {
  try {
    const raw = localStorage.getItem(LS_KEY)
    const arr = raw ? JSON.parse(raw) : []
    if (Array.isArray(arr) && arr.length) return arr
  } catch {}
  return [{ id: uid('board'), title: '自由画板 1', items: [], updatedAt: nowIso() }]
}

const boards = ref(loadBoards())
const activeBoardId = ref(boards.value[0]?.id || '')
const activeBoard = computed(() => boards.value.find((b) => b.id === activeBoardId.value) || boards.value[0])
const dropdownOpen = ref(false)
const renameMode = ref(false)
const titleDraft = ref('')

let saveTimer = null
function persistBoards(delay = 250) {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(boards.value)) } catch (e) { console.warn('[board2]', e) }
  }, delay)
}

/* ------------------------------ LeaferJS 实例 ------------------------------ */

const stageEl = ref(null)
const imageInput = ref(null)
const tool = ref('select') // select | pan
const zoomPct = ref(100)
const selectedItems = ref([]) // [{ id, kind, name, assetId, src, el }]
const showGallery = ref(false)

let app = null
const nodeMetaMap = new Map() // leafer element id -> item metadata

function syncToolMode() {
  if (!app) return
  const isPan = tool.value === 'pan'
  app.config.move = { ...(app.config.move || {}), drag: isPan }
  if (app.editor) {
    app.editor.hittable = !isPan
    if (isPan) app.editor.cancel()
  }
}

watch(tool, syncToolMode)

function snapshotBoard() {
  if (!app || !activeBoard.value) return
  const children = app.tree?.children || []
  const items = []
  for (const el of children) {
    const meta = nodeMetaMap.get(el.id)
    if (!meta) continue
    items.push({
      id: el.id,
      kind: meta.kind,
      name: meta.name || '',
      assetId: meta.assetId || '',
      src: meta.src || '',
      x: Math.round(el.x || 0),
      y: Math.round(el.y || 0),
      width: Math.round(el.width || 200),
      height: Math.round(el.height || 200),
      rotation: Math.round((el.rotation || 0) * 10) / 10,
      fill: typeof el.fill === 'string' ? el.fill : meta.fill || '',
      stroke: typeof el.stroke === 'string' ? el.stroke : meta.stroke || '',
      text: el.tag === 'Text' ? String(el.text || '') : '',
      fontSize: el.tag === 'Text' ? Number(el.fontSize || 24) : 24,
      cornerRadius: Number(el.cornerRadius || 0),
      prompt: meta.prompt || '',
      ratio: meta.ratio || '',
    })
  }
  activeBoard.value.items = items
  activeBoard.value.updatedAt = nowIso()
  persistBoards()
}

function syncSelection() {
  if (!app?.editor) { selectedItems.value = []; return }
  const list = Array.isArray(app.editor.list) ? app.editor.list : (app.editor.element ? [app.editor.element] : [])
  selectedItems.value = list
    .map((el) => {
      const meta = nodeMetaMap.get(el.id)
      if (!meta) return null
      return {
        id: el.id,
        kind: meta.kind,
        name: meta.name || (meta.kind === 'image' ? '图片' : meta.kind),
        assetId: meta.assetId || '',
        src: meta.src || '',
        prompt: meta.prompt || '',
        el,
      }
    })
    .filter(Boolean)
}

function addElementFromItem(item, selectAfter = false) {
  if (!app?.tree) return null
  const id = item.id || uid('lf')
  let el = null

  if (item.kind === 'image') {
    const resolvedUrl = srcOf({ assetId: item.assetId, src: item.src })
    if (!resolvedUrl) return null
    el = new LeaferImage({
      id,
      url: resolvedUrl,
      x: item.x ?? 100,
      y: item.y ?? 100,
      width: item.width || 320,
      height: item.height || 320,
      rotation: item.rotation || 0,
      cornerRadius: item.cornerRadius ?? 12,
      editable: true,
      shadow: { x: 0, y: 8, blur: 24, color: 'rgba(15, 23, 42, 0.14)' },
      stroke: 'rgba(0,0,0,0.06)',
      strokeWidth: 1,
    })
  } else if (item.kind === 'text') {
    el = new Text({
      id,
      text: item.text || '双击编辑文本',
      x: item.x ?? 160,
      y: item.y ?? 160,
      fontSize: item.fontSize || 26,
      fontWeight: 'bold',
      fill: item.fill || '#18181b',
      editable: true,
      padding: [6, 10],
    })
  } else if (item.kind === 'rect') {
    el = new Rect({
      id,
      x: item.x ?? 140,
      y: item.y ?? 140,
      width: item.width || 240,
      height: item.height || 160,
      rotation: item.rotation || 0,
      fill: item.fill || '#ffffff',
      stroke: item.stroke || '#d4d0c8',
      strokeWidth: 1.5,
      cornerRadius: item.cornerRadius ?? 14,
      editable: true,
      shadow: { x: 0, y: 4, blur: 14, color: 'rgba(15, 23, 42, 0.08)' },
    })
  } else if (item.kind === 'ellipse') {
    el = new Ellipse({
      id,
      x: item.x ?? 180,
      y: item.y ?? 180,
      width: item.width || 160,
      height: item.height || 160,
      rotation: item.rotation || 0,
      fill: item.fill || '#ff6a3d',
      editable: true,
    })
  } else if (item.kind === 'frame') {
    el = new Frame({
      id,
      x: item.x ?? 80,
      y: item.y ?? 80,
      width: item.width || 540,
      height: item.height || 720,
      fill: item.fill || '#ffffff',
      stroke: '#e5e2dc',
      strokeWidth: 1,
      cornerRadius: 10,
      editable: true,
      overflow: 'hide',
      shadow: { x: 0, y: 12, blur: 32, color: 'rgba(15, 23, 42, 0.1)' },
    })
  }

  if (!el) return null
  nodeMetaMap.set(id, {
    kind: item.kind,
    name: item.name || '',
    assetId: item.assetId || '',
    src: item.src || '',
    fill: item.fill || '',
    stroke: item.stroke || '',
    prompt: item.prompt || '',
    ratio: item.ratio || '',
  })
  app.tree.add(el)
  if (selectAfter && app.editor) {
    tool.value = 'select'
    app.editor.select(el)
    syncSelection()
  }
  return el
}

function renderActiveBoard() {
  if (!app?.tree) return
  app.editor?.cancel()
  app.tree.clear()
  nodeMetaMap.clear()
  const items = activeBoard.value?.items || []
  for (const it of items) addElementFromItem(it, false)
  syncSelection()
  if (items.length) {
    nextTick(() => setTimeout(zoomFit, 40))
  } else {
    zoomReset()
  }
}

function getViewportCenter(w = 300, h = 300) {
  if (!app?.tree || !stageEl.value) return { x: 120, y: 120 }
  const rect = stageEl.value.getBoundingClientRect()
  const pt = app.tree.getInnerPoint({ x: rect.width / 2, y: rect.height / 2 })
  const jitter = ((app.tree.children?.length || 0) % 5) * 26
  return { x: Math.round(pt.x - w / 2 + jitter), y: Math.round(pt.y - h / 2 + jitter) }
}

function updateZoomLabel() {
  if (!app?.tree) return
  const s = Number(app.tree.scaleX || app.tree.scale || 1)
  zoomPct.value = Math.round(s * 100)
}

function zoomFit() {
  if (!app?.tree) return
  try {
    if (app.tree.children?.length) app.tree.zoom('fit', 80)
    else app.tree.zoom(1)
  } catch {}
  updateZoomLabel()
}
function zoomIn() { try { app?.tree?.zoom('in') } catch {} updateZoomLabel() }
function zoomOut() { try { app?.tree?.zoom('out') } catch {} updateZoomLabel() }
function zoomReset() { try { app?.tree?.zoom(1) } catch {} updateZoomLabel() }

onMounted(() => {
  if (!stageEl.value) return
  app = new App({
    view: stageEl.value,
    fill: 'transparent',
    tree: { type: 'viewport' },
    sky: { type: 'draw', usePartRender: false },
    editor: {
      stroke: '#ff6a3d',
      pointFill: '#ffffff',
      pointStroke: '#ff6a3d',
      boxSelect: true,
      rotateGap: 15,
    },
    wheel: { zoomMode: true, zoomSpeed: 0.5 },
    zoom: { min: 0.08, max: 6 },
    move: { drag: false },
  })

  app.editor.on(EditorEvent.SELECT, syncSelection)
  app.editor.on('drag.end', () => snapshotBoard())
  app.editor.on('scale.end', () => snapshotBoard())
  app.editor.on('rotate.end', () => snapshotBoard())
  app.tree.on('zoom', updateZoomLabel)
  app.on('pointer.up', () => snapshotBoard())

  renderActiveBoard()
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('paste', onPaste)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('paste', onPaste)
  if (app) { app.destroy(); app = null }
})

watch(activeBoardId, () => {
  renderActiveBoard()
})

/* ------------------------------ 添加元素 / 上传 / 拖拽 ------------------------------ */

function addShape(kind) {
  const sizes = { text: [200, 44], rect: [240, 160], ellipse: [160, 160], frame: [540, 720] }
  const [w, h] = sizes[kind] || [200, 200]
  const pos = getViewportCenter(w, h)
  addElementFromItem({ kind, x: pos.x, y: pos.y, width: w, height: h }, true)
  snapshotBoard()
}

function measureImage(url) {
  return new Promise((resolve) => {
    const img = new window.Image()
    img.onload = () => resolve({ w: img.naturalWidth || 512, h: img.naturalHeight || 512 })
    img.onerror = () => resolve({ w: 512, h: 512 })
    img.src = url
  })
}

async function addImageToBoard({ assetId = '', src = '', name = '图片', prompt = '', ratio = '', at = null }, select = true) {
  const url = srcOf({ assetId, src })
  if (!url) return null
  const dim = await measureImage(url)
  const maxEdge = 380
  const scale = Math.min(1, maxEdge / Math.max(dim.w, dim.h))
  const w = Math.max(120, Math.round(dim.w * scale))
  const h = Math.max(120, Math.round(dim.h * scale))
  const pos = at || getViewportCenter(w, h)
  const el = addElementFromItem({ kind: 'image', assetId, src, name, prompt, ratio, x: pos.x, y: pos.y, width: w, height: h }, select)
  snapshotBoard()
  return el
}

async function importFiles(files, at = null) {
  let idx = 0
  for (const file of Array.from(files || [])) {
    if (!/^image\//.test(file.type)) continue
    if (file.size > 20 * 1024 * 1024) { toast(`图片过大：${file.name}`, 'error'); continue }
    const assetId = await registerAsset(file, { name: file.name || 'image.png', mime: file.type })
    const pos = at ? { x: at.x + idx * 36, y: at.y + idx * 36 } : null
    await addImageToBoard({ assetId, name: file.name || '上传图片', at: pos }, idx === 0)
    idx++
  }
  if (idx) toast(`已添加 ${idx} 张图片到自由画板`, 'success', 1400)
}

async function onImageFile(e) { await importFiles(e.target.files); e.target.value = '' }
async function onDrop(e) {
  e.preventDefault()
  const files = Array.from(e.dataTransfer?.files || [])
  if (!files.length || !stageEl.value || !app?.tree) return
  const r = stageEl.value.getBoundingClientRect()
  const pt = app.tree.getInnerPoint({ x: e.clientX - r.left, y: e.clientY - r.top })
  await importFiles(files, { x: Math.round(pt.x - 160), y: Math.round(pt.y - 160) })
}
async function onPaste(e) {
  if (state.view !== 'canvas2') return
  const tag = e.target?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return
  const files = Array.from(e.clipboardData?.files || []).filter((f) => /^image\//.test(f.type))
  if (files.length) await importFiles(files)
}

/* ------------------------------ 选中元素操作 ------------------------------ */

function deleteSelected() {
  if (!selectedItems.value.length || !app) return
  for (const it of selectedItems.value) {
    nodeMetaMap.delete(it.id)
    it.el.remove()
  }
  app.editor.cancel()
  syncSelection()
  snapshotBoard()
}

function duplicateSelected() {
  if (!selectedItems.value.length || !app) return
  const created = []
  for (const it of selectedItems.value) {
    const meta = nodeMetaMap.get(it.id) || {}
    const el = addElementFromItem({
      kind: it.kind,
      name: meta.name,
      assetId: meta.assetId,
      src: meta.src,
      prompt: meta.prompt,
      ratio: meta.ratio,
      x: (it.el.x || 0) + 40,
      y: (it.el.y || 0) + 40,
      width: it.el.width,
      height: it.el.height,
      rotation: it.el.rotation || 0,
      fill: typeof it.el.fill === 'string' ? it.el.fill : meta.fill,
      text: it.el.tag === 'Text' ? it.el.text : '',
      fontSize: it.el.tag === 'Text' ? it.el.fontSize : 24,
    }, false)
    if (el) created.push(el)
  }
  if (created.length) {
    app.editor.select(created.length === 1 ? created[0] : created)
    syncSelection()
    snapshotBoard()
  }
}

function bringToFront() {
  for (const it of selectedItems.value) it.el.zIndex = (it.el.zIndex || 0) + 10
  snapshotBoard()
}
function sendToBack() {
  for (const it of selectedItems.value) it.el.zIndex = (it.el.zIndex || 0) - 10
  snapshotBoard()
}
function saveSelectedToGallery() {
  const imgs = selectedItems.value.filter((x) => x.kind === 'image')
  if (!imgs.length) return
  for (const it of imgs) {
    pushGalleryItem({ kind: 'image', assetId: it.assetId, src: it.src, prompt: it.prompt || it.name, model: '自由画板', channelName: '无限画布 2', ratio: 'auto' })
  }
  toast(`已将 ${imgs.length} 张图片存入素材库`, 'success', 1400)
}
async function exportBoardPng() {
  if (!app?.tree) return
  try {
    const target = selectedItems.value.length === 1 ? selectedItems.value[0].el : app.tree
    const res = await target.export('png', { screenshot: selectedItems.value.length !== 1 })
    if (res?.data) {
      downloadCurrent(res.data, `${activeBoard.value?.title || 'board'}-${Date.now()}`)
      toast('已导出 PNG', 'success', 1400)
    }
  } catch (err) {
    toast('导出失败：' + (err.message || err), 'error')
  }
}
function clearBoard() {
  if (!app?.tree?.children?.length) return
  if (!confirm('确定清空当前自由画板？')) return
  app.editor.cancel()
  app.tree.clear()
  nodeMetaMap.clear()
  syncSelection()
  snapshotBoard()
}

/* ------------------------------ 底部悬浮 AI 生图条（basketikun / Lovart 风格） ------------------------------ */

const genPrompt = ref('')
const genRatio = ref('auto')
const genCount = ref(1)
const genModel = ref({ ...(state.settings.defaultImage || { channelId: '', model: '' }) })
const generating = ref(false)

const resolvedGenModel = computed(() => resolveChoice(imageGroups.value, genModel.value, state.settings.defaultImage))
const selectedRefImages = computed(() => selectedItems.value.filter((x) => x.kind === 'image'))

async function doGenerate(overridePrompt = '') {
  if (generating.value) return
  const prompt = String(overridePrompt || genPrompt.value || '').trim()
  if (!prompt) { toast('请输入生图或改图提示词', 'info'); return }
  const choice = resolvedGenModel.value
  if (!choice.channelId || !choice.model) { toast('请先在底部栏选择图像模型', 'error'); return }

  const refs = selectedRefImages.value.map((x) => ({ assetId: x.assetId, src: x.src, name: x.name || '参考图' }))
  generating.value = true
  try {
    const items = await runImageGeneration({
      prompt,
      ratio: genRatio.value,
      quality: 'auto',
      count: genCount.value,
      channelId: choice.channelId,
      model: choice.model,
      refs,
      mode: refs.length ? 'edit' : 'text',
      source: 'canvas2',
      label: refs.length ? `自由画板 · ${refs.length}图参考` : '自由画板生成',
    })

    // 计算落位：如果选中了参考图，紧贴最右侧参考图排开；否则放视口中央
    let startX = null
    let startY = null
    if (selectedRefImages.value.length) {
      const rightMost = Math.max(...selectedRefImages.value.map((x) => (x.el.x || 0) + (x.el.width || 300)))
      const topMost = Math.min(...selectedRefImages.value.map((x) => x.el.y || 0))
      startX = rightMost + 48
      startY = topMost
    } else {
      const c = getViewportCenter(items.length * 360, 360)
      startX = c.x
      startY = c.y
    }

    const createdEls = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const el = await addImageToBoard({
        assetId: it.assetId || '',
        src: it.src || '',
        name: prompt.slice(0, 18),
        prompt: it.prompt || prompt,
        ratio: it.ratio || genRatio.value,
        at: { x: startX + i * 390, y: startY },
      }, false)
      if (el) createdEls.push(el)
    }
    if (createdEls.length && app?.editor) {
      tool.value = 'select'
      app.editor.select(createdEls.length === 1 ? createdEls[0] : createdEls)
      syncSelection()
    }
    toast(`已生成 ${items.length} 张图片并放入画板`, 'success')
  } catch (err) {
    toast('生成失败：' + (err.message || err), 'error', 4200)
  } finally {
    generating.value = false
  }
}

/* ------------------------------ 右侧 AI 对话助手 ------------------------------ */

const chatOpen = ref(false)
const chatModel = ref({ ...(state.settings.promptEnhance || { channelId: '', model: '' }) })
const resolvedChatModel = computed(() => resolveChoice(textGroups.value, chatModel.value, state.settings.promptEnhance))
const chatInput = ref('')
const chatBusy = ref(false)
const chatMessages = ref([
  { id: 'sys0', role: 'assistant', text: '我是你的画布视觉助手。告诉我你想画什么，或选中画布上的参考图让我帮你写改图提示词；生成后可直接点「填入生图栏」或「直接生图」。' },
])

async function sendChat() {
  const q = chatInput.value.trim()
  if (!q || chatBusy.value) return
  const choice = resolvedChatModel.value
  const channel = findChannel(choice.channelId)
  if (!channel || !choice.model) { toast('请先选择对话文本模型', 'error'); return }

  const refHint = selectedRefImages.value.length
    ? `\n（用户当前在画布上选中了 ${selectedRefImages.value.length} 张参考图：${selectedRefImages.value.map((r, i) => `图${i + 1}:${r.name}`).join('、')}）`
    : ''

  chatMessages.value.push({ id: uid('m'), role: 'user', text: q })
  chatInput.value = ''
  chatBusy.value = true
  try {
    const history = chatMessages.value.slice(-8).map((m) => ({ role: m.role, content: m.text }))
    history[history.length - 1] = { role: 'user', content: q + refHint }
    const reply = await chatCompletion(channel, choice.model, [
      { role: 'system', content: '你是专业的 AI 绘画与视觉设计提示词顾问。请根据用户的想法（以及选中的图1/图2参考图数量），直接给出高质量、可直接用于生图的中文提示词正文，尽量简洁精准，不要说多余客套话。' },
      ...history,
    ], { temperature: 0.7, maxTokens: 1024 })
    chatMessages.value.push({ id: uid('m'), role: 'assistant', text: String(reply || '').trim() })
  } catch (err) {
    toast('对话失败：' + (err.message || err), 'error', 3600)
  } finally {
    chatBusy.value = false
  }
}

/* ------------------------------ 画板切换与快捷键 ------------------------------ */

function newBoard() {
  const b = { id: uid('board'), title: `自由画板 ${boards.value.length + 1}`, items: [], updatedAt: nowIso() }
  boards.value.unshift(b)
  activeBoardId.value = b.id
  dropdownOpen.value = false
  persistBoards()
}
function removeBoard(b) {
  if (boards.value.length <= 1) { toast('至少保留一个画板', 'info'); return }
  if (!confirm(`删除「${b.title}」？`)) return
  boards.value = boards.value.filter((x) => x.id !== b.id)
  if (activeBoardId.value === b.id) activeBoardId.value = boards.value[0].id
  persistBoards()
}
function startRename() { renameMode.value = true; titleDraft.value = activeBoard.value?.title || '' }
function finishRename() {
  renameMode.value = false
  const t = titleDraft.value.trim()
  if (t && activeBoard.value) { activeBoard.value.title = t; persistBoards() }
}

function onKeyDown(e) {
  if (state.view !== 'canvas2') return
  const tag = e.target?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return
  const k = e.key.toLowerCase()
  if (k === 'v') tool.value = 'select'
  else if (k === 'h') tool.value = 'pan'
  else if (k === 't') addShape('text')
  else if (k === 'r') addShape('rect')
  else if (k === 'o') addShape('ellipse')
  else if (k === 'f') zoomFit()
  else if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelected() }
  else if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); duplicateSelected() }
}
</script>

<template>
  <div class="b2-root" @click="dropdownOpen = false" @dragover.prevent @drop="onDrop">
    <!-- 背景点阵 + LeaferJS 60fps 渲染层 -->
    <div ref="stageEl" class="b2-stage" :class="{ pan: tool === 'pan' }"></div>

    <!-- 左上角：画板切换与缩放 -->
    <div class="b2-top-left" @click.stop>
      <div class="b2-dd-wrap">
        <template v-if="renameMode">
          <input v-model="titleDraft" class="b2-title-in" autofocus @keyup.enter="finishRename" @blur="finishRename" />
          <button class="b2-ibtn" @click="finishRename"><Check :size="13" /></button>
        </template>
        <template v-else>
          <button class="b2-title-btn" @click="dropdownOpen = !dropdownOpen">
            <strong>{{ activeBoard?.title }}</strong>
            <span class="b2-badge">LeaferJS</span>
            <ChevronDown :size="13" />
          </button>
          <button class="b2-ibtn" title="重命名" @click="startRename"><Pencil :size="12" /></button>
        </template>
        <div v-if="dropdownOpen" class="b2-menu">
          <div v-for="b in boards" :key="b.id" class="b2-menu-item" :class="{ active: b.id === activeBoardId }" @click="activeBoardId = b.id; dropdownOpen = false">
            <span>{{ b.title }}</span>
            <button v-if="boards.length > 1" class="b2-ibtn sm danger" @click.stop="removeBoard(b)"><Trash2 :size="11" /></button>
          </div>
          <button class="b2-menu-add" @click="newBoard"><Plus :size="12" /> 新建自由画板</button>
        </div>
      </div>

      <span class="b2-sep"></span>
      <button class="b2-ibtn" title="缩小" @click="zoomOut"><ZoomOut :size="14" /></button>
      <button class="b2-zoom-btn" title="重置 100%" @click="zoomReset">{{ zoomPct }}%</button>
      <button class="b2-ibtn" title="放大" @click="zoomIn"><ZoomIn :size="14" /></button>
      <button class="b2-ibtn" title="适配全屏 (F)" @click="zoomFit"><Maximize :size="14" /></button>
      <span class="b2-sep"></span>
      <button class="b2-ibtn" title="导出 PNG" @click="exportBoardPng"><Download :size="14" /></button>
      <button class="b2-ibtn danger" title="清空画板" @click="clearBoard"><Eraser :size="14" /></button>
    </div>

    <!-- 右上角：选中快捷操作 + AI 助手开关 -->
    <div class="b2-top-right" @click.stop>
      <div v-if="selectedItems.length" class="b2-sel-bar">
        <span>已选 {{ selectedItems.length }}</span>
        <button class="b2-ibtn" title="置顶" @click="bringToFront"><ArrowUpToLine :size="13" /></button>
        <button class="b2-ibtn" title="置底" @click="sendToBack"><ArrowDownToLine :size="13" /></button>
        <button class="b2-ibtn" title="复制 (Ctrl+D)" @click="duplicateSelected"><Copy :size="13" /></button>
        <button v-if="selectedRefImages.length" class="b2-ibtn" title="存入素材库" @click="saveSelectedToGallery"><FolderPlus :size="13" /></button>
        <button class="b2-ibtn danger" title="删除 (Del)" @click="deleteSelected"><Trash2 :size="13" /></button>
      </div>
      <button class="b2-chat-toggle" :class="{ active: chatOpen }" @click="chatOpen = !chatOpen">
        <MessageSquare :size="14" /> AI 助手
      </button>
    </div>

    <!-- 左侧悬浮工具条（Figma 风格） -->
    <div class="b2-left-rail" @click.stop>
      <button class="rail-btn" :class="{ active: tool === 'select' }" title="选择 / 框选 / 旋转缩放 (V)" @click="tool = 'select'"><MousePointer2 :size="16" /></button>
      <button class="rail-btn" :class="{ active: tool === 'pan' }" title="抓手拖动画布 (H)" @click="tool = 'pan'"><Hand :size="16" /></button>
      <span class="rail-sep"></span>
      <button class="rail-btn" title="添加文本 (T)" @click="addShape('text')"><Type :size="16" /></button>
      <button class="rail-btn" title="添加矩形 (R)" @click="addShape('rect')"><Square :size="16" /></button>
      <button class="rail-btn" title="添加圆形 (O)" @click="addShape('ellipse')"><Circle :size="16" /></button>
      <button class="rail-btn" title="添加画框" @click="addShape('frame')"><FrameIcon :size="16" /></button>
      <span class="rail-sep"></span>
      <button class="rail-btn" title="上传图片" @click="imageInput?.click()"><ImageIcon :size="16" /></button>
      <button class="rail-btn" title="从素材库添加" @click="showGallery = true"><FolderOpen :size="16" /></button>
    </div>

    <!-- 底部悬浮 AI 生图/改图栏（basketikun / Lovart 同款交互） -->
    <div class="b2-prompt-dock" @click.stop>
      <div v-if="selectedRefImages.length" class="b2-ref-strip">
        <span class="ref-label">参考图（{{ selectedRefImages.length }}）：</span>
        <div v-for="(r, i) in selectedRefImages.slice(0, 9)" :key="r.id" class="ref-chip">
          <img :src="srcOf(r)" alt="" />
          <span>图{{ i + 1 }}</span>
        </div>
        <button class="ref-clear" @click="app?.editor?.cancel(); syncSelection()">取消选中</button>
      </div>
      <div class="b2-prompt-row">
        <input
          v-model="genPrompt"
          class="b2-prompt-in"
          :placeholder="selectedRefImages.length ? `已选中 ${selectedRefImages.length} 张参考图，输入改图指令（如：把图1衣服换成图2）…` : '输入画面描述直接生图，或选中画布上的图片作为参考图…'"
          @keyup.enter="doGenerate()"
        />
        <div class="b2-mp-wrap">
          <ModelPicker v-model="genModel" :groups="imageGroups" placeholder="图像模型" compact align="right" />
        </div>
        <select v-model="genRatio" class="b2-sel" title="画幅比例">
          <option value="auto">默认</option>
          <option value="1:1">1:1</option>
          <option value="3:4">3:4</option>
          <option value="4:3">4:3</option>
          <option value="9:16">9:16</option>
          <option value="16:9">16:9</option>
        </select>
        <select v-model.number="genCount" class="b2-sel" title="生成张数">
          <option :value="1">1 张</option>
          <option :value="2">2 张</option>
          <option :value="4">4 张</option>
        </select>
        <button class="b2-gen-btn" :disabled="generating" @click="doGenerate()">
          <Loader2 v-if="generating" :size="14" class="spin" />
          <Sparkles v-else :size="14" />
          {{ generating ? '生成中…' : '生成' }}
        </button>
      </div>
    </div>

    <!-- 右侧可折叠 AI 对话助手 -->
    <Transition name="fade">
      <aside v-if="chatOpen" class="b2-chat" @click.stop>
        <div class="chat-head">
          <strong>AI 视觉助手</strong>
          <div style="display: flex; align-items: center; gap: 4px">
            <div style="width: 155px">
              <ModelPicker v-model="chatModel" :groups="textGroups" placeholder="文本模型" compact align="right" />
            </div>
            <button class="b2-ibtn" @click="chatOpen = false"><X :size="15" /></button>
          </div>
        </div>
        <div class="chat-body">
          <div v-for="m in chatMessages" :key="m.id" class="chat-msg" :class="m.role">
            <p>{{ m.text }}</p>
            <div v-if="m.role === 'assistant' && m.id !== 'sys0'" class="chat-msg-actions">
              <button @click="genPrompt = m.text; toast('已填入底部生图栏', 'info', 1200)">填入生图栏</button>
              <button class="accent" @click="genPrompt = m.text; doGenerate(m.text)">直接生图</button>
            </div>
          </div>
          <div v-if="chatBusy" class="chat-msg assistant"><Loader2 :size="13" class="spin" /> 思考中…</div>
        </div>
        <div class="chat-foot">
          <input v-model="chatInput" class="chat-in" placeholder="描述你想画的画面或改图想法…" @keyup.enter="sendChat" />
          <button class="chat-send" :disabled="chatBusy" @click="sendChat"><Send :size="14" /></button>
        </div>
      </aside>
    </Transition>

    <!-- 素材库选图弹窗 -->
    <div v-if="showGallery" class="b2-modal-mask" @click.self="showGallery = false">
      <div class="b2-modal">
        <div class="b2-modal-head">
          <strong>从素材库添加到自由画板</strong>
          <button class="b2-ibtn" @click="showGallery = false"><X :size="15" /></button>
        </div>
        <div class="b2-modal-grid">
          <button
            v-for="g in state.gallery.filter((x) => x.kind !== 'video')"
            :key="g.id"
            class="b2-gitem"
            @click="addImageToBoard({ assetId: g.assetId, src: g.src, name: g.prompt?.slice(0, 16) || '素材', prompt: g.prompt }); showGallery = false"
          >
            <img :src="srcOf(g)" alt="" />
          </button>
          <div v-if="!state.gallery.filter((x) => x.kind !== 'video').length" class="muted small" style="padding: 32px; grid-column: 1 / -1; text-align: center">素材库暂无图片</div>
        </div>
      </div>
    </div>

    <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="onImageFile" />
  </div>
</template>

<style scoped>
.b2-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background-color: var(--bg, #f4f3ef);
  background-image: radial-gradient(var(--line-strong, #d5d0c7) 1.1px, transparent 1.1px);
  background-size: 22px 22px;
}
.b2-stage {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.b2-stage.pan { cursor: grab; }
.b2-stage.pan:active { cursor: grabbing; }

/* 左上角 */
.b2-top-left {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 5px 7px;
  border-radius: 12px;
  background: var(--panel, #fff);
  border: 1px solid var(--line, #e5e2dc);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.08);
}
.b2-dd-wrap { position: relative; display: flex; align-items: center; gap: 2px; }
.b2-title-btn { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; border-radius: 8px; border: none; background: transparent; color: var(--ink); font-size: 13px; cursor: pointer; }
.b2-title-btn:hover { background: var(--panel-soft); }
.b2-badge { font-size: 10px; padding: 1px 6px; border-radius: 999px; background: rgba(34, 197, 94, 0.14); color: #15803d; font-weight: 600; }
.b2-title-in { height: 28px; width: 120px; border: 1px solid var(--accent-border); border-radius: 7px; padding: 0 8px; font-size: 12.5px; outline: none; background: var(--bg); color: var(--ink); }
.b2-zoom-btn { border: none; background: transparent; color: var(--ink-2); font-size: 11.5px; min-width: 42px; height: 26px; border-radius: 6px; cursor: pointer; font-weight: 600; }
.b2-zoom-btn:hover { background: var(--panel-soft); }
.b2-sep { width: 1px; height: 18px; background: var(--line, #e5e2dc); margin: 0 3px; }
.b2-ibtn { width: 28px; height: 28px; border-radius: 8px; border: none; background: transparent; color: var(--ink-2); display: grid; place-items: center; cursor: pointer; }
.b2-ibtn.sm { width: 20px; height: 20px; }
.b2-ibtn:hover { background: var(--panel-soft); color: var(--ink); }
.b2-ibtn.danger:hover { color: #dc2626; background: rgba(239, 68, 68, 0.12); }

.b2-menu { position: absolute; top: 36px; left: 0; min-width: 185px; background: var(--panel); border: 1px solid var(--line); border-radius: 11px; box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14); padding: 5px; display: flex; flex-direction: column; gap: 2px; }
.b2-menu-item { display: flex; justify-content: space-between; align-items: center; padding: 6px 9px; border-radius: 7px; font-size: 12.5px; cursor: pointer; }
.b2-menu-item:hover { background: var(--panel-soft); }
.b2-menu-item.active { background: var(--panel-soft); color: var(--accent, #ff6a3d); font-weight: 600; }
.b2-menu-add { display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 7px; border: none; border-top: 1px solid var(--line); margin-top: 3px; background: transparent; color: var(--ink); font-size: 12px; cursor: pointer; }
.b2-menu-add:hover { background: var(--panel-soft); }

/* 右上角 */
.b2-top-right { position: absolute; top: 12px; right: 12px; z-index: 20; display: flex; align-items: center; gap: 8px; }
.b2-sel-bar { display: flex; align-items: center; gap: 3px; padding: 4px 8px; border-radius: 11px; background: var(--panel); border: 1px solid var(--line); box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08); font-size: 12px; color: var(--muted); }
.b2-chat-toggle { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 13px; border-radius: 11px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); font-size: 12.5px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08); }
.b2-chat-toggle.active { background: var(--ink); color: var(--bg); border-color: var(--ink); }

/* 左侧 Figma 工具条 */
.b2-left-rail {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 6px;
  border-radius: 14px;
  background: var(--panel, #fff);
  border: 1px solid var(--line, #e5e2dc);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
}
.rail-btn { width: 34px; height: 34px; border-radius: 9px; border: none; background: transparent; color: var(--ink-2); display: grid; place-items: center; cursor: pointer; }
.rail-btn:hover { background: var(--panel-soft); color: var(--ink); }
.rail-btn.active { background: var(--ink); color: var(--bg); }
.rail-sep { width: 20px; height: 1px; background: var(--line); margin: 2px 0; }

/* 底部悬浮 AI 生图栏 */
.b2-prompt-dock {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 25;
  width: min(860px, calc(100vw - 120px));
  background: var(--panel, #fff);
  border: 1px solid var(--line, #e5e2dc);
  border-radius: 16px;
  box-shadow: 0 14px 38px rgba(15, 23, 42, 0.16);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.b2-ref-strip { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
.ref-label { font-size: 11.5px; color: var(--muted); }
.ref-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px 2px 3px; border-radius: 999px; background: var(--panel-soft); border: 1px solid var(--line); font-size: 11px; font-weight: 600; }
.ref-chip img { width: 20px; height: 20px; border-radius: 999px; object-fit: cover; }
.ref-clear { margin-left: auto; border: none; background: transparent; color: var(--muted); font-size: 11px; cursor: pointer; }
.ref-clear:hover { color: var(--ink); }

.b2-prompt-row { display: flex; align-items: center; gap: 7px; }
.b2-prompt-in { flex: 1; min-width: 0; height: 34px; border: none; outline: none; background: transparent; color: var(--ink); font-size: 13px; padding: 0 6px; }
.b2-mp-wrap { width: 190px; flex-shrink: 0; }
.b2-sel { height: 32px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); font-size: 12px; padding: 0 7px; outline: none; }
.b2-gen-btn { height: 34px; padding: 0 14px; border-radius: 10px; border: none; background: var(--accent, #ff6a3d); color: #fff; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; white-space: nowrap; }
.b2-gen-btn:disabled { opacity: 0.7; cursor: wait; }

/* 右侧 AI 助手抽屉 */
.b2-chat {
  position: absolute;
  top: 58px;
  right: 12px;
  bottom: 96px;
  width: 320px;
  z-index: 22;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.chat-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-bottom: 1px solid var(--line); font-size: 13px; }
.chat-body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.chat-msg { max-width: 92%; padding: 8px 11px; border-radius: 11px; font-size: 12.5px; line-height: 1.55; }
.chat-msg p { margin: 0; white-space: pre-wrap; }
.chat-msg.user { align-self: flex-end; background: var(--ink); color: var(--bg); }
.chat-msg.assistant { align-self: flex-start; background: var(--panel-soft); color: var(--ink); border: 1px solid var(--line); }
.chat-msg-actions { display: flex; gap: 6px; margin-top: 7px; }
.chat-msg-actions button { border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 6px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
.chat-msg-actions button.accent { background: var(--accent, #ff6a3d); color: #fff; border-color: transparent; }
.chat-foot { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid var(--line); }
.chat-in { flex: 1; height: 32px; border: 1px solid var(--line); border-radius: 8px; padding: 0 9px; font-size: 12.5px; outline: none; background: var(--bg); color: var(--ink); }
.chat-send { width: 32px; height: 32px; border-radius: 8px; border: none; background: var(--ink); color: var(--bg); display: grid; place-items: center; cursor: pointer; }

/* 素材库弹窗 */
.b2-modal-mask { position: fixed; inset: 0; z-index: 200; background: rgba(0, 0, 0, 0.45); display: grid; place-items: center; padding: 20px; }
.b2-modal { width: min(640px, 92vw); max-height: 78vh; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; display: flex; flex-direction: column; overflow: hidden; }
.b2-modal-head { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--line); font-size: 13.5px; }
.b2-modal-grid { padding: 12px; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 10px; }
.b2-gitem { aspect-ratio: 1; border-radius: 9px; overflow: hidden; border: 1px solid var(--line); padding: 0; cursor: pointer; background: var(--bg); }
.b2-gitem img { width: 100%; height: 100%; object-fit: cover; }

.spin { animation: b2-spin 1s linear infinite; }
@keyframes b2-spin { to { transform: rotate(360deg); } }
</style>
