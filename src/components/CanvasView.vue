<script setup>
import { computed, ref, reactive, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { VueFlow, useVueFlow } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { MiniMap } from '@vue-flow/minimap'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/controls/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'

import {
  MousePointer2, Hand, Type, Sparkles, Clapperboard, Image as ImageIcon, Video,
  FolderOpen, Plus, ChevronDown, Trash2, Undo2, Redo2, Maximize, LayoutGrid,
  Map as MapIcon, Film, Loader2, Pencil, Check, Eraser, MessageSquare, Send, X, Shirt,
} from 'lucide-vue-next'
import {
  state, activeCanvas, createCanvas, deleteCanvas, setActiveCanvas, persistCanvases,
  uid, nowIso, srcOf, resolveChoice, imageGroups, videoGroups, textGroups, findChannel,
  getActiveSystemPrompt, runImageGeneration, runVideoGeneration, registerAsset, storeDataUrl,
  openLightbox, openOutfitPicker, downloadCurrent, toast, uploadBlobToServer, pushGalleryItem,
} from '../store.js'
import { chatCompletion } from '../lib/api.js'
import ModelPicker from './ModelPicker.vue'
import CanvasFlowNode from './CanvasFlowNode.vue'
import CanvasDialogs from './CanvasDialogs.vue'

const {
  fitView, screenToFlowCoordinate, getSelectedNodes, getSelectedEdges,
  onConnect, onNodeDragStop, onNodesChange, onEdgesChange,
} = useVueFlow()

const canvas = computed(() => activeCanvas.value)
const tool = ref('pan') // 'pan' | 'select'
const showMini = ref(true)
const dropdownOpen = ref(false)
const renameMode = ref(false)
const titleDraft = ref('')
const dialog = ref(null)
const composing = ref(false)
const contextMenu = ref(null)
const imageInput = ref(null)
const videoInput = ref(null)
const runningIds = reactive(new Set())
const selectedNodeIds = ref(new Set())
const selectedEdgeIds = ref(new Set())
const undoStack = ref([])
const redoStack = ref([])

/* ------------------------------ 持久化 & 撤销重做 ------------------------------ */

function ensureCanvas() {
  if (!canvas.value) createCanvas('灵感画布')
  if (!Array.isArray(canvas.value.nodes)) canvas.value.nodes = []
  if (!Array.isArray(canvas.value.edges)) canvas.value.edges = []
}

function snap() {
  if (!canvas.value) return ''
  return JSON.stringify({ title: canvas.value.title, nodes: canvas.value.nodes, edges: canvas.value.edges })
}
function pushUndo(before) {
  if (!before) return
  undoStack.value.push(before)
  if (undoStack.value.length > 60) undoStack.value.shift()
  redoStack.value = []
}
function touch() {
  if (!canvas.value) return
  canvas.value.updatedAt = nowIso()
  persistCanvases()
}
function mutate(fn) {
  ensureCanvas()
  const before = snap()
  fn()
  pushUndo(before)
  touch()
  syncFromStore()
}
function undo() {
  if (!undoStack.value.length || !canvas.value) return
  redoStack.value.push(snap())
  const d = JSON.parse(undoStack.value.pop())
  canvas.value.title = d.title
  canvas.value.nodes = d.nodes
  canvas.value.edges = d.edges
  touch()
  syncFromStore()
  toast('已撤销', 'info', 1000)
}
function redo() {
  if (!redoStack.value.length || !canvas.value) return
  undoStack.value.push(snap())
  const d = JSON.parse(redoStack.value.pop())
  canvas.value.title = d.title
  canvas.value.nodes = d.nodes
  canvas.value.edges = d.edges
  touch()
  syncFromStore()
  toast('已重做', 'info', 1000)
}

/* ------------------------------ Store <-> VueFlow 双向同步 ------------------------------ */

const flowNodes = ref([])
const flowEdges = ref([])

function incomingStatsFor(nodeId) {
  const c = canvas.value
  if (!c) return { texts: 0, refs: 0 }
  const sources = (c.edges || [])
    .filter((e) => (e.to || e.target) === nodeId)
    .map((e) => (c.nodes || []).find((n) => n.id === (e.from || e.source)))
    .filter(Boolean)
  const texts = sources.filter((n) => n.type === 'text' && (n.text || n.prompt)).length
  const refs = sources.filter((n) => (n.type === 'image' || n.type === 'sketch') && srcOf(n)).length
  return { texts, refs }
}

function defaultSizeOf(type) {
  if (type === 'text') return { w: 290, h: 190 }
  if (type === 'config') return { w: 300, h: 255 }
  if (type === 'video') return { w: 340, h: 250 }
  if (type === 'image' || type === 'sketch') return { w: 280, h: 260 }
  return { w: 260, h: 160 }
}

function syncFromStore() {
  const c = canvas.value
  if (!c) { flowNodes.value = []; flowEdges.value = []; return }
  const rawNodes = Array.isArray(c.nodes) ? c.nodes : []
  const rawEdges = Array.isArray(c.edges) ? c.edges : []

  flowNodes.value = rawNodes.map((n) => {
    const def = defaultSizeOf(n.type)
    const w = Math.max(200, Number(n.w) || def.w)
    const h = Math.max(120, Number(n.h) || def.h)
    return {
      id: n.id,
      type: 'studio',
      position: { x: Number(n.x) || 0, y: Number(n.y) || 0 },
      draggable: !n.meta?.locked,
      selectable: true,
      selected: selectedNodeIds.value.has(n.id),
      style: { width: `${w}px`, height: `${h}px` },
      data: {
        node: n,
        actions: nodeActions,
        stats: incomingStatsFor(n.id),
        running: runningIds.has(n.id),
      },
    }
  })

  flowEdges.value = rawEdges.map((e) => {
    const source = e.from || e.source
    const target = e.to || e.target
    const active = runningIds.has(source) || runningIds.has(target)
    return {
      id: e.id || uid('e'),
      source,
      target,
      animated: active,
      selected: selectedEdgeIds.value.has(e.id),
      style: {
        stroke: active ? 'var(--accent, #ff6a3d)' : 'var(--muted, #9ca3af)',
        strokeWidth: active ? 2.5 : 2,
      },
    }
  })
}

watch(() => canvas.value?.id, () => {
  selectedNodeIds.value = new Set()
  selectedEdgeIds.value = new Set()
  undoStack.value = []
  redoStack.value = []
  syncFromStore()
  nextTick(() => setTimeout(() => fitView({ padding: 0.22, duration: 240 }), 40))
})
watch(() => canvas.value?.nodes?.length, () => syncFromStore())
watch(() => canvas.value?.edges?.length, () => syncFromStore())

onMounted(() => {
  ensureCanvas()
  syncFromStore()
  if (canvas.value?.nodes?.length) {
    nextTick(() => setTimeout(() => fitView({ padding: 0.22 }), 50))
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('paste', onPaste)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('paste', onPaste)
})

/* ------------------------------ VueFlow 事件绑定 ------------------------------ */

onConnect((params) => {
  if (!params.source || !params.target || params.source === params.target) return
  ensureCanvas()
  const exists = canvas.value.edges.some(
    (e) => (e.from || e.source) === params.source && (e.to || e.target) === params.target,
  )
  if (exists) return
  mutate(() => {
    canvas.value.edges.push({ id: uid('e'), from: params.source, to: params.target, role: 'input' })
  })
})

onNodeDragStop(({ nodes: dragged }) => {
  if (!canvas.value || !dragged?.length) return
  let changed = false
  for (const fn of dragged) {
    const target = canvas.value.nodes.find((n) => n.id === fn.id)
    if (target) {
      const nx = Math.round(fn.position.x)
      const ny = Math.round(fn.position.y)
      if (target.x !== nx || target.y !== ny) {
        target.x = nx
        target.y = ny
        changed = true
      }
    }
  }
  if (changed) touch()
})

onNodesChange((changes) => {
  for (const ch of changes) {
    if (ch.type === 'select') {
      const next = new Set(selectedNodeIds.value)
      if (ch.selected) next.add(ch.id)
      else next.delete(ch.id)
      selectedNodeIds.value = next
    }
  }
})

onEdgesChange((changes) => {
  for (const ch of changes) {
    if (ch.type === 'select') {
      const next = new Set(selectedEdgeIds.value)
      if (ch.selected) next.add(ch.id)
      else next.delete(ch.id)
      selectedEdgeIds.value = next
    }
  }
})

function onPaneContextMenu(event) {
  event.preventDefault()
  const flowPos = screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
  contextMenu.value = { x: event.clientX, y: event.clientY, flowPos }
}

/* ------------------------------ 节点增删改与快捷动作 ------------------------------ */

function centerPos(w = 280, h = 220) {
  const el = document.querySelector('.vf-stage')
  if (!el) return { x: 120, y: 120 }
  const r = el.getBoundingClientRect()
  const p = screenToFlowCoordinate({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const jitter = ((canvas.value?.nodes?.length || 0) % 5) * 24
  return { x: Math.round(p.x - w / 2 + jitter), y: Math.round(p.y - h / 2 + jitter) }
}

function addNode(partial, connectFrom = null) {
  ensureCanvas()
  const def = defaultSizeOf(partial.type)
  const pos = partial.x !== undefined && partial.y !== undefined ? { x: partial.x, y: partial.y } : centerPos(partial.w || def.w, partial.h || def.h)
  const n = {
    id: uid('n'),
    type: partial.type || 'text',
    x: pos.x,
    y: pos.y,
    w: partial.w || def.w,
    h: partial.h || def.h,
    title: partial.title || '',
    text: partial.text || '',
    prompt: partial.prompt || '',
    src: partial.src || '',
    assetId: partial.assetId || '',
    channelId: partial.channelId || '',
    model: partial.model || '',
    status: partial.status || 'idle',
    meta: partial.meta || {},
  }
  mutate(() => {
    canvas.value.nodes.push(n)
    if (connectFrom) {
      canvas.value.edges.push({ id: uid('e'), from: connectFrom, to: n.id, role: 'input' })
    }
  })
  return n
}

function addTextNode(at = null) {
  addNode({ type: 'text', title: '提示词', ...(at || {}) })
}
function addGenNode(kind = 'image', at = null, connectFrom = null) {
  const choice = kind === 'video'
    ? resolveChoice(videoGroups.value, {}, state.settings.defaultVideo)
    : resolveChoice(imageGroups.value, {}, state.settings.defaultImage)
  addNode({
    type: 'config',
    title: kind === 'video' ? 'AI 视频生成' : 'AI 图像生成',
    channelId: choice.channelId,
    model: choice.model,
    meta: { kind, ratio: kind === 'video' ? '16:9' : '1:1', count: 1, duration: 5 },
    ...(at || {}),
  }, connectFrom)
}

function spawnDownstream(srcNode, kind = 'image') {
  const x = (srcNode.x || 0) + (srcNode.w || 280) + 90
  const y = srcNode.y || 0
  addGenNode(kind, { x, y }, srcNode.id)
}

function duplicateNode(n) {
  if (!n) return
  const copy = JSON.parse(JSON.stringify(n))
  copy.id = uid('n')
  copy.x = (n.x || 0) + 40
  copy.y = (n.y || 0) + 40
  if (copy.meta) copy.meta.locked = false
  mutate(() => { canvas.value.nodes.push(copy) })
}

function removeNode(n) {
  if (!n || n.meta?.locked) return
  mutate(() => {
    canvas.value.nodes = canvas.value.nodes.filter((x) => x.id !== n.id)
    canvas.value.edges = canvas.value.edges.filter((e) => (e.from || e.source) !== n.id && (e.to || e.target) !== n.id)
  })
  selectedNodeIds.value.delete(n.id)
}

function deleteSelected() {
  const sNodes = getSelectedNodes.value.filter((fn) => !fn.data?.node?.meta?.locked)
  const sEdges = getSelectedEdges.value
  if (!sNodes.length && !sEdges.length) return
  const nodeIdSet = new Set(sNodes.map((x) => x.id))
  const edgeIdSet = new Set(sEdges.map((x) => x.id))
  mutate(() => {
    canvas.value.nodes = canvas.value.nodes.filter((n) => !nodeIdSet.has(n.id))
    canvas.value.edges = canvas.value.edges.filter(
      (e) => !edgeIdSet.has(e.id) && !nodeIdSet.has(e.from || e.source) && !nodeIdSet.has(e.to || e.target),
    )
  })
  selectedNodeIds.value = new Set()
  selectedEdgeIds.value = new Set()
}

function toggleLock(n) {
  if (!n) return
  mutate(() => { n.meta = { ...(n.meta || {}), locked: !n.meta?.locked } })
}

function resizeNode(id, w, h) {
  const n = canvas.value?.nodes?.find((x) => x.id === id)
  if (!n) return
  n.w = w
  n.h = h
  touch()
}

function autoLayout() {
  if (!canvas.value?.nodes?.length) return
  mutate(() => {
    const nodes = canvas.value.nodes
    const edges = canvas.value.edges
    const depthMap = new Map()
    const indeg = new Map(nodes.map((n) => [n.id, 0]))
    for (const e of edges) {
      const to = e.to || e.target
      if (indeg.has(to)) indeg.set(to, indeg.get(to) + 1)
    }
    const queue = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id)
    for (const id of queue) depthMap.set(id, 0)
    while (queue.length) {
      const cur = queue.shift()
      const d = depthMap.get(cur) || 0
      for (const e of edges) {
        const from = e.from || e.source
        const to = e.to || e.target
        if (from === cur && !depthMap.has(to)) {
          depthMap.set(to, d + 1)
          queue.push(to)
        }
      }
    }
    const cols = new Map()
    for (const n of nodes) {
      const col = depthMap.has(n.id) ? depthMap.get(n.id) : 0
      if (!cols.has(col)) cols.set(col, [])
      cols.get(col).push(n)
    }
    let curX = 60
    const sortedCols = [...cols.keys()].sort((a, b) => a - b)
    for (const col of sortedCols) {
      const list = cols.get(col)
      let curY = 60
      let maxW = 280
      for (const n of list) {
        const def = defaultSizeOf(n.type)
        const w = Number(n.w) || def.w
        const h = Number(n.h) || def.h
        n.x = curX
        n.y = curY
        curY += h + 36
        if (w > maxW) maxW = w
      }
      curX += maxW + 110
    }
  })
  nextTick(() => setTimeout(() => fitView({ padding: 0.2, duration: 280 }), 40))
  toast('已一键整理布局', 'info', 1200)
}

/* ------------------------------ 执行 AI 生成节点 ------------------------------ */

function ratioAspect(r) {
  const [w, h] = String(r || '1:1').split(':').map(Number)
  return w && h ? w / h : 1
}

async function runConfig(node) {
  if (!node || node.type !== 'config' || runningIds.has(node.id)) return
  const kind = node.meta?.kind || 'image'
  const c = canvas.value
  const incoming = (c.edges || []).filter((e) => (e.to || e.target) === node.id)
  const sources = incoming.map((e) => (c.nodes || []).find((n) => n.id === (e.from || e.source))).filter(Boolean)
  const texts = sources.filter((n) => n.type === 'text').map((n) => n.text || n.prompt || '').filter(Boolean)
  const prompt = [texts.join('\n'), node.prompt || ''].filter(Boolean).join('\n').trim()
  if (!prompt) { toast('请在节点里填写提示词，或从左侧连入一个文本节点', 'info'); return }

  const refs = sources
    .filter((n) => (n.type === 'image' || n.type === 'sketch') && srcOf(n))
    .map((n) => ({ assetId: n.assetId, src: n.src, name: n.title || '参考图' }))

  runningIds.add(node.id)
  node.status = 'running'
  node.meta = { ...(node.meta || {}), error: '' }
  syncFromStore()

  try {
    const outX = (node.x || 0) + (node.w || 300) + 100
    const existingChildren = (c.edges || [])
      .filter((e) => (e.from || e.source) === node.id)
      .map((e) => c.nodes.find((n) => n.id === (e.to || e.target)))
      .filter(Boolean)
    let outY = existingChildren.length
      ? Math.max(...existingChildren.map((ch) => (ch.y || 0) + (ch.h || 220))) + 32
      : (node.y || 0)

    if (kind === 'video') {
      const choice = resolveChoice(videoGroups.value, { channelId: node.channelId, model: node.model }, state.settings.defaultVideo)
      const res = await runVideoGeneration({
        prompt,
        mode: refs.length >= 2 ? 'reference' : refs.length === 1 ? 'first-frame' : 'text',
        channelId: choice.channelId,
        model: choice.model,
        seconds: Number(node.meta?.duration || 5),
        resolution: '720p',
        aspect: node.meta?.ratio || '16:9',
        firstFrame: refs[0] || null,
        references: refs.slice(1),
        source: 'canvas',
      })
      addNode({
        type: 'video', x: outX, y: outY, w: 340, h: 250, title: '生成视频',
        src: res.src, model: res.model, status: 'done',
        meta: { prompt: res.prompt, ratio: node.meta?.ratio || '16:9', duration: res.duration, source: 'generated' },
      }, node.id)
      toast('视频已生成并自动连线', 'success')
    } else {
      const choice = resolveChoice(imageGroups.value, { channelId: node.channelId, model: node.model }, state.settings.defaultImage)
      const items = await runImageGeneration({
        prompt,
        ratio: node.meta?.ratio || '1:1',
        quality: 'auto',
        count: Math.min(4, Number(node.meta?.count || 1)),
        channelId: choice.channelId,
        model: choice.model,
        refs,
        mode: refs.length ? 'edit' : 'text',
        source: 'canvas',
      })
      const before = snap()
      for (const item of items) {
        const w = 280
        const h = Math.max(180, Math.min(440, Math.round(w / ratioAspect(item.ratio || '1:1')) + 58))
        const child = {
          id: uid('n'), type: 'image', x: outX, y: outY, w, h,
          title: item.prompt.slice(0, 16) || '生成图片',
          assetId: item.assetId, src: item.src, model: item.model, status: 'done',
          meta: { prompt: item.prompt, ratio: item.ratio, source: 'generated', historyId: item.id },
        }
        canvas.value.nodes.push(child)
        canvas.value.edges.push({ id: uid('e'), from: node.id, to: child.id, role: 'input' })
        outY += h + 28
      }
      pushUndo(before)
      touch()
      syncFromStore()
      toast(`已生成 ${items.length} 张图片并自动连线`, 'success')
    }
  } catch (err) {
    node.meta = { ...(node.meta || {}), error: String(err.message || err) }
    toast(String(err.message || err), 'error', 4200)
  } finally {
    node.status = 'idle'
    runningIds.delete(node.id)
    syncFromStore()
  }
}

/* ------------------------------ 上传 / 拖拽 / 粘贴 ------------------------------ */

async function importImageList(files, at = null) {
  let idx = 0
  for (const file of Array.from(files || [])) {
    if (!/^image\//.test(file.type)) continue
    if (file.size > 20 * 1024 * 1024) { toast(`图片过大：${file.name}`, 'error'); continue }
    const assetId = await registerAsset(file, { name: file.name || 'pasted.png', mime: file.type })
    const base = at || centerPos(280, 260)
    addNode({
      type: 'image', x: base.x + idx * 32, y: base.y + idx * 32, w: 280, h: 260,
      title: file.name || '粘贴图片', assetId, status: 'done', meta: { source: 'upload' },
    })
    idx++
  }
  if (idx) toast(`已添加 ${idx} 张图片`, 'success', 1400)
}

async function onImageFile(e) { await importImageList(e.target.files); e.target.value = '' }
function pickOutfitToCanvas() {
  openOutfitPicker({
    max: 6,
    onSelect: (picked) => {
      if (!picked?.length) return
      const base = centerPos(280, 260)
      picked.forEach((r, idx) => {
        addNode({
          type: 'image', x: base.x + idx * 32, y: base.y + idx * 32, w: 280, h: 320,
          title: r.name || '穿戴服饰素材', src: r.imageSrc || r.src, status: 'done',
          meta: { source: 'outfit', galleryKey: r.galleryKey },
        })
      })
      toast(`已添加 ${picked.length} 张穿戴服饰素材到画布`, 'success', 1400)
    },
  })
}
async function onVideoFile(e) {
  const file = e.target.files?.[0]; e.target.value = ''
  if (!file) return
  try {
    const up = await uploadBlobToServer(file, file.name)
    addNode({ type: 'video', title: file.name, src: up.url, status: 'done', meta: { source: 'upload' } })
    toast('视频已添加到画布', 'success', 1400)
  } catch (err) { toast(String(err.message || err), 'error') }
}

async function onDropFiles(e) {
  e.preventDefault()
  const files = Array.from(e.dataTransfer?.files || [])
  if (!files.length) return
  const pos = screenToFlowCoordinate({ x: e.clientX, y: e.clientY })
  const imgs = files.filter((f) => /^image\//.test(f.type))
  const vids = files.filter((f) => /^video\//.test(f.type))
  if (imgs.length) await importImageList(imgs, pos)
  for (const v of vids) {
    try {
      const up = await uploadBlobToServer(v, v.name)
      addNode({ type: 'video', x: pos.x, y: pos.y, title: v.name, src: up.url, status: 'done', meta: { source: 'upload' } })
    } catch (err) { toast(String(err.message || err), 'error') }
  }
}

async function onPaste(e) {
  if (state.view !== 'canvas') return
  const tag = e.target?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return
  const files = Array.from(e.clipboardData?.files || []).filter((f) => /^image\//.test(f.type))
  if (files.length) await importImageList(files)
}

/* ------------------------------ 视频尾帧续拍 & 拼接 ------------------------------ */

async function grabLastFrame(n) {
  if (!n || n.type !== 'video') return
  try {
    const video = document.createElement('video')
    video.src = srcOf(n); video.crossOrigin = 'anonymous'; video.muted = true; video.preload = 'auto'
    await new Promise((res, rej) => { video.onloadedmetadata = res; video.onerror = () => rej(new Error('视频加载失败')); video.load() })
    await new Promise((res, rej) => { video.onseeked = res; video.onerror = () => rej(new Error('截取尾帧失败')); video.currentTime = Math.max(0, (video.duration || 5) - 0.08) })
    const c = document.createElement('canvas'); c.width = video.videoWidth || 1280; c.height = video.videoHeight || 720
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height)
    const assetId = await storeDataUrl(c.toDataURL('image/jpeg', 0.92), { name: '尾帧.jpg' })
    const frameNode = addNode({
      type: 'image', x: (n.x || 0) + (n.w || 340) + 90, y: n.y || 0, w: 260, h: 220,
      title: '尾帧 · 续拍起点', assetId, status: 'done', meta: { source: 'frame', ratio: n.meta?.ratio || '16:9' },
    }, n.id)
    spawnDownstream(frameNode, 'video')
    toast('已抽取尾帧并创建续拍节点', 'success')
  } catch (err) { toast(String(err.message || err), 'error') }
}

const selectedVideos = computed(() => {
  const c = canvas.value
  if (!c) return []
  return c.nodes.filter((n) => selectedNodeIds.value.has(n.id) && n.type === 'video' && srcOf(n))
})

async function composeSelected() {
  if (composing.value) return
  const clips = [...selectedVideos.value].sort((a, b) => (a.x - b.x) || (a.y - b.y))
  if (clips.length < 2) { toast('请按住 Shift 选中至少 2 段视频', 'info'); return }
  composing.value = true
  try {
    const res = await fetch('/api/compose', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clips: clips.map((c) => srcOf(c)) }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || '拼接失败')
    const maxX = Math.max(...clips.map((c) => (c.x || 0) + (c.w || 340)))
    const merged = addNode({
      type: 'video', x: maxX + 100, y: clips[0].y || 0, w: 340, h: 250,
      title: `拼接成片 · ${clips.length} 段`, src: data.url, status: 'done',
      meta: { duration: data.duration, source: 'compose' },
    })
    mutate(() => {
      for (const cl of clips) canvas.value.edges.push({ id: uid('e'), from: cl.id, to: merged.id, role: 'input' })
    })
    toast(`已拼接 ${clips.length} 段视频`, 'success')
  } catch (err) { toast(String(err.message || err), 'error', 4200) }
  finally { composing.value = false }
}

/* ------------------------------ 兼容现有 CanvasDialogs ------------------------------ */

function addFromDialog(obj) {
  const payload = { ...obj }
  const keepOpen = !!payload.keepOpen
  const connectFrom = payload.connectFrom || null
  delete payload.keepOpen; delete payload.connectFrom
  addNode(payload, connectFrom)
  if (!keepOpen) dialog.value = null
}
function updateNodeFromDialog({ id, patch, keepOpen = false }) {
  mutate(() => {
    const n = canvas.value.nodes.find((x) => x.id === id)
    if (n) Object.assign(n, patch)
  })
  if (!keepOpen) dialog.value = null
}

const nodeActions = {
  touch,
  runConfig,
  spawnDownstream,
  duplicate: duplicateNode,
  remove: removeNode,
  toggleLock,
  resize: resizeNode,
  grabLastFrame,
  preview: (n) => openLightbox({ ...n, kind: n.type === 'video' ? 'video' : 'image', src: srcOf(n), prompt: n.meta?.prompt || n.title }),
  download: (n) => downloadCurrent(srcOf(n), n.title || `wanxiang-${n.id}`),
  toGallery: (n) => {
    pushGalleryItem({ kind: n.type === 'video' ? 'video' : 'image', src: n.src, assetId: n.assetId, prompt: n.meta?.prompt || n.prompt || n.title, model: n.model || '无限画布', channelName: '无限画布', ratio: n.meta?.ratio || '1:1' })
    toast('已加入素材库', 'success', 1300)
  },
  openDefault: (n) => {
    if (!n) return
    if (n.type === 'image') openLightbox({ ...n, kind: 'image', src: srcOf(n), prompt: n.meta?.prompt || n.title })
    else if (n.type === 'storyboard') dialog.value = { type: 'storyboard', node: n }
    else if (n.type === 'stage') dialog.value = { type: 'director', node: n }
    else if (n.type === 'sketch') dialog.value = { type: 'sketch', node: n }
  },
}

/* ------------------------------ 右侧 AI 视觉助手 ------------------------------ */

const chatOpen = ref(false)
const chatModel = ref({ ...(state.settings.promptEnhance || { channelId: '', model: '' }) })
const resolvedChatModel = computed(() => resolveChoice(textGroups.value, chatModel.value, state.settings.promptEnhance))
const allSysPrompts = computed(() => state.settings.promptEnhance?.systemPrompts || [])
const activeSysPrompt = computed(() => getActiveSystemPrompt())
function setActiveSysPromptId(id) {
  const pe = state.settings.promptEnhance
  if (!pe) return
  pe.activeSystemPromptId = id
  pe.systemPromptEnabled = Boolean(id)
}
const chatInput = ref('')
const chatBusy = ref(false)
const INITIAL_CHAT_MSG = { id: 'sys0', role: 'assistant', text: '我是你的画布 AI 助手。告诉我你想生成什么画面或视频，或先在画布上选中参考图节点让我帮你写改图提示词；回复可一键生成文本节点或自动连线的 AI 生图节点。' }
const chatMessages = ref([INITIAL_CHAT_MSG])
function resetChat() {
  if (chatBusy.value) return
  chatMessages.value = [INITIAL_CHAT_MSG]
  chatInput.value = ''
  toast('已清空并开启新会话', 'info', 1200)
}

const selectedImageNodes = computed(() => {
  const c = canvas.value
  if (!c) return []
  return c.nodes.filter((n) => selectedNodeIds.value.has(n.id) && (n.type === 'image' || n.type === 'sketch') && srcOf(n))
})

const singleSelectedEditable = computed(() => {
  if (selectedNodeIds.value.size !== 1 || !canvas.value) return null
  const [id] = [...selectedNodeIds.value]
  const n = canvas.value.nodes.find((x) => x.id === id)
  return n && (n.type === 'text' || n.type === 'config') ? n : null
})

async function sendChat() {
  const q = chatInput.value.trim()
  if (!q || chatBusy.value) return
  const choice = resolvedChatModel.value
  const channel = findChannel(choice.channelId)
  if (!channel || !choice.model) { toast('请先选择对话文本模型', 'error'); return }

  const refs = selectedImageNodes.value
  const refHint = refs.length
    ? `\n（用户当前在画布上选中了 ${refs.length} 张参考图节点：${refs.map((r, i) => `图${i + 1}:${r.title || '图片'}`).join('、')}）`
    : ''
  const editHint = singleSelectedEditable.value
    ? `\n（用户当前选中了节点「${singleSelectedEditable.value.title || '提示词'}」，原内容：${String(singleSelectedEditable.value.text || singleSelectedEditable.value.prompt || '').slice(0, 200)}）`
    : ''

  chatMessages.value.push({ id: uid('m'), role: 'user', text: q })
  chatInput.value = ''
  chatBusy.value = true
  try {
    const history = chatMessages.value.filter((m) => m.id !== 'sys0').slice(-8).map((m) => ({ role: m.role, content: m.text }))
    history[history.length - 1] = { role: 'user', content: q + refHint + editHint }
    const enabledSys = getActiveSystemPrompt()
    const payloadMessages = enabledSys?.prompt
      ? [{ role: 'system', content: enabledSys.prompt }, ...history]
      : history
    const reply = await chatCompletion(channel, choice.model, payloadMessages, { temperature: 0.7, maxTokens: 2048 })
    chatMessages.value.push({ id: uid('m'), role: 'assistant', text: String(reply || '').trim() })
  } catch (err) {
    toast('对话失败：' + (err.message || err), 'error', 3600)
  } finally {
    chatBusy.value = false
  }
}

function applyReplyToSelected(text) {
  const n = singleSelectedEditable.value
  if (!n) return
  mutate(() => {
    if (n.type === 'text') n.text = text
    else n.prompt = text
  })
  toast('已填入当前选中节点', 'success', 1200)
}

function spawnReplyTextNode(text) {
  addNode({ type: 'text', title: 'AI 提示词', text })
  toast('已添加到画布', 'success', 1200)
}

function spawnReplyGenNode(text, kind = 'image') {
  const refs = selectedImageNodes.value
  const choice = kind === 'video'
    ? resolveChoice(videoGroups.value, {}, state.settings.defaultVideo)
    : resolveChoice(imageGroups.value, {}, state.settings.defaultImage)
  let at = null
  if (refs.length) {
    const rightMost = Math.max(...refs.map((r) => (r.x || 0) + (r.w || 280)))
    const topMost = Math.min(...refs.map((r) => r.y || 0))
    at = { x: rightMost + 100, y: topMost }
  }
  const gen = addNode({
    type: 'config',
    title: kind === 'video' ? 'AI 视频生成' : 'AI 图像生成',
    prompt: text,
    channelId: choice.channelId,
    model: choice.model,
    meta: { kind, ratio: kind === 'video' ? '16:9' : '1:1', count: 1, duration: 5 },
    ...(at || {}),
  })
  if (refs.length) {
    mutate(() => {
      for (const r of refs) {
        canvas.value.edges.push({ id: uid('e'), from: r.id, to: gen.id, role: 'input' })
      }
    })
  }
  toast(refs.length ? `已创建生成节点并自动连入 ${refs.length} 张参考图` : '已创建生成节点', 'success', 1500)
}

/* ------------------------------ 画布切换与快捷键 ------------------------------ */

function newCanvas() {
  createCanvas(`画布 ${state.canvases.length + 1}`)
  dropdownOpen.value = false
  toast('已新建画布', 'info', 1200)
}
function switchCanvas(id) { setActiveCanvas(id); dropdownOpen.value = false }
function removeCanvas(c) {
  if (state.canvases.length <= 1) { toast('至少保留一张画布', 'info'); return }
  if (!confirm(`确定删除画布「${c.title}」？`)) return
  deleteCanvas(c.id)
}
function startRename() {
  renameMode.value = true
  titleDraft.value = canvas.value?.title || ''
}
function finishRename() {
  renameMode.value = false
  const t = titleDraft.value.trim()
  if (t && canvas.value && t !== canvas.value.title) mutate(() => { canvas.value.title = t })
}
function clearCanvas() {
  if (!canvas.value?.nodes?.length) return
  if (!confirm('确定清空当前画布所有节点与连线？')) return
  mutate(() => { canvas.value.nodes = []; canvas.value.edges = [] })
}

function onKeyDown(e) {
  if (state.view !== 'canvas') return
  const tag = e.target?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return
  const mod = e.ctrlKey || e.metaKey
  const k = e.key.toLowerCase()
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo() }
  else if (mod && k === 'y') { e.preventDefault(); redo() }
  else if (k === 'v') tool.value = 'select'
  else if (k === 'h') tool.value = 'pan'
  else if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelected() }
  else if (k === 'f') fitView({ padding: 0.2, duration: 240 })
}
</script>

<template>
  <div class="vf-root" @click="contextMenu = null; dropdownOpen = false" @dragover.prevent @drop="onDropFiles">
    <!-- 左上悬浮栏：画布切换 + 撤销重做 -->
    <div class="vf-top-left" @click.stop>
      <div class="vf-dropdown-wrap">
        <template v-if="renameMode">
          <input v-model="titleDraft" class="vf-title-input" autofocus @keyup.enter="finishRename" @blur="finishRename" />
          <button class="vf-tbtn" @click="finishRename"><Check :size="13" /></button>
        </template>
        <template v-else>
          <button class="vf-title-btn" @click="dropdownOpen = !dropdownOpen">
            <strong>{{ canvas?.title || '无限画布' }}</strong>
            <span class="vf-count">{{ canvas?.nodes?.length || 0 }}</span>
            <ChevronDown :size="13" />
          </button>
          <button class="vf-tbtn" title="重命名" @click="startRename"><Pencil :size="12" /></button>
        </template>

        <div v-if="dropdownOpen" class="vf-menu">
          <div v-for="c in state.canvases" :key="c.id" class="vf-menu-item" :class="{ active: c.id === canvas?.id }" @click="switchCanvas(c.id)">
            <span>{{ c.title }}</span>
            <button v-if="state.canvases.length > 1" class="vf-ibtn" @click.stop="removeCanvas(c)"><Trash2 :size="11" /></button>
          </div>
          <button class="vf-menu-add" @click="newCanvas"><Plus :size="12" /> 新建画布</button>
        </div>
      </div>

      <span class="vf-sep"></span>
      <button class="vf-tbtn" :disabled="!undoStack.length" title="撤销 (Ctrl+Z)" @click="undo"><Undo2 :size="14" /></button>
      <button class="vf-tbtn" :disabled="!redoStack.length" title="重做 (Ctrl+Shift+Z)" @click="redo"><Redo2 :size="14" /></button>
      <button class="vf-tbtn" title="一键整齐排列" @click="autoLayout"><LayoutGrid :size="14" /></button>
      <button class="vf-tbtn" title="适配全屏 (F)" @click="fitView({ padding: 0.2, duration: 240 })"><Maximize :size="14" /></button>
      <button class="vf-tbtn" :class="{ active: showMini }" title="开关缩略图" @click="showMini = !showMini"><MapIcon :size="14" /></button>
      <button class="vf-tbtn danger" title="清空画布" @click="clearCanvas"><Eraser :size="14" /></button>
    </div>

    <!-- 右上角：AI 助手开关 -->
    <div class="vf-top-right" @click.stop>
      <button class="vf-chat-toggle" :class="{ active: chatOpen }" @click="chatOpen = !chatOpen">
        <MessageSquare :size="14" /> AI 助手
        <span v-if="selectedImageNodes.length" class="vf-chat-badge">{{ selectedImageNodes.length }}图</span>
      </button>
    </div>

    <!-- 右侧可折叠 AI 视觉助手 -->
    <Transition name="fade">
      <aside v-if="chatOpen" class="vf-chat" @click.stop>
        <div class="chat-head">
          <strong>AI 视觉助手</strong>
          <div style="display: flex; align-items: center; gap: 4px">
            <div style="width: 140px">
              <ModelPicker v-model="chatModel" :groups="textGroups" placeholder="文本模型" compact align="right" />
            </div>
            <button class="vf-tbtn" title="清空并开启新会话" :disabled="chatBusy || chatMessages.length <= 1" @click="resetChat"><Eraser :size="14" /></button>
            <button class="vf-tbtn" title="关闭" @click="chatOpen = false"><X :size="15" /></button>
          </div>
        </div>
        <div v-if="allSysPrompts.length" class="chat-ref-bar" style="display: flex; align-items: center; gap: 6px; color: #7c3aed; background: rgba(139, 92, 246, 0.08)">
          <span style="white-space: nowrap">系统提示词：</span>
          <select
            :value="activeSysPrompt?.id || ''"
            class="chat-sys-sel"
            @change="setActiveSysPromptId($event.target.value)"
          >
            <option value="">未开启</option>
            <option v-for="p in allSysPrompts" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div v-if="selectedImageNodes.length" class="chat-ref-bar">
          <span>已关联 {{ selectedImageNodes.length }} 张选中参考图</span>
        </div>
        <div class="chat-body">
          <div v-for="m in chatMessages" :key="m.id" class="chat-msg" :class="m.role">
            <p>{{ m.text }}</p>
            <div v-if="m.role === 'assistant' && m.id !== 'sys0'" class="chat-msg-actions">
              <button v-if="singleSelectedEditable" @click="applyReplyToSelected(m.text)">填入选中节点</button>
              <button @click="spawnReplyTextNode(m.text)">建文本节点</button>
              <button class="accent" @click="spawnReplyGenNode(m.text, 'image')">建生图节点</button>
              <button @click="spawnReplyGenNode(m.text, 'video')">建生视频节点</button>
            </div>
          </div>
          <div v-if="chatBusy" class="chat-msg assistant"><Loader2 :size="13" class="spin" /> 思考中…</div>
        </div>
        <div class="chat-foot">
          <input v-model="chatInput" class="chat-in" placeholder="描述你想生成的画面或改图想法…" @keyup.enter="sendChat" />
          <button class="chat-send" :disabled="chatBusy" @click="sendChat"><Send :size="14" /></button>
        </div>
      </aside>
    </Transition>

    <!-- 主画布：Vue Flow 引擎 -->
    <VueFlow
      v-model:nodes="flowNodes"
      v-model:edges="flowEdges"
      class="vf-stage"
      :min-zoom="0.12"
      :max-zoom="2.5"
      :pan-on-drag="tool === 'pan' ? true : [1, 2]"
      :selection-on-drag="tool === 'select'"
      :pan-on-scroll="false"
      :zoom-on-scroll="true"
      :zoom-on-pinch="true"
      :delete-key-code="null"
      :connection-radius="32"
      @pane-context-menu="onPaneContextMenu"
    >
      <Background pattern-color="var(--line-strong, #d4d0c8)" :gap="22" :size="1.4" />
      <Controls position="bottom-left" />
      <MiniMap v-if="showMini" position="bottom-right" pannable zoomable />

      <template #node-studio="slotProps">
        <CanvasFlowNode v-bind="slotProps" />
      </template>
    </VueFlow>

    <!-- 空画布引导 -->
    <div v-if="!canvas?.nodes?.length" class="vf-empty-hint">
      <p>Vue Flow 无限画布已就绪 · 支持滚轮缩放、拖拽图片直传、<code>Ctrl+V</code> 粘贴图片、拖出圆点连线</p>
      <div class="vf-empty-btns">
        <button class="btn btn-sm" @click="addTextNode()"><Type :size="13" /> 添加文本</button>
        <button class="btn btn-dark btn-sm" @click="addGenNode('image')"><Sparkles :size="13" /> 添加 AI 生图节点</button>
        <button class="btn btn-sm" @click="addGenNode('video')"><Clapperboard :size="13" /> 添加 AI 生视频节点</button>
      </div>
    </div>

    <!-- 底部居中悬浮工具栏（Figma / TapNow 风格） -->
    <div class="vf-dock" @click.stop>
      <button class="dock-btn" :class="{ active: tool === 'select' }" title="框选工具 (V)" @click="tool = 'select'">
        <MousePointer2 :size="15" />
      </button>
      <button class="dock-btn" :class="{ active: tool === 'pan' }" title="抓手拖动画布 (H)" @click="tool = 'pan'">
        <Hand :size="15" />
      </button>
      <span class="vf-sep"></span>
      <button class="dock-btn label" @click="addTextNode()"><Type :size="15" /><span>文本</span></button>
      <button class="dock-btn label accent" @click="addGenNode('image')"><Sparkles :size="15" /><span>生图</span></button>
      <button class="dock-btn label" @click="addGenNode('video')"><Clapperboard :size="15" /><span>生视频</span></button>
      <span class="vf-sep"></span>
      <button class="dock-btn label" @click="imageInput?.click()"><ImageIcon :size="15" /><span>传图</span></button>
      <button class="dock-btn label" @click="videoInput?.click()"><Video :size="15" /><span>传视频</span></button>
      <button class="dock-btn label" @click="dialog = { type: 'imagePicker' }"><FolderOpen :size="15" /><span>素材库</span></button>
      <button class="dock-btn label" @click="pickOutfitToCanvas"><Shirt :size="15" /><span>穿戴服饰</span></button>
      <template v-if="selectedVideos.length >= 2">
        <span class="vf-sep"></span>
        <button class="dock-btn label accent" :disabled="composing" @click="composeSelected">
          <Loader2 v-if="composing" :size="14" class="spin" />
          <Film v-else :size="14" />
          <span>拼接 ({{ selectedVideos.length }})</span>
        </button>
      </template>
    </div>

    <!-- 右键菜单 -->
    <div v-if="contextMenu" class="vf-ctx" :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }" @click.stop>
      <button @click="addTextNode(contextMenu.flowPos); contextMenu = null"><Type :size="13" /> 在此处新建文本</button>
      <button @click="addGenNode('image', contextMenu.flowPos); contextMenu = null"><Sparkles :size="13" /> 在此处新建 AI 生图</button>
      <button @click="addGenNode('video', contextMenu.flowPos); contextMenu = null"><Clapperboard :size="13" /> 在此处新建 AI 生视频</button>
      <button @click="dialog = { type: 'imagePicker' }; contextMenu = null"><FolderOpen :size="13" /> 从素材库添加图片</button>
      <button @click="autoLayout(); contextMenu = null"><LayoutGrid :size="13" /> 一键整理布局</button>
    </div>

    <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="onImageFile" />
    <input ref="videoInput" type="file" accept="video/*" hidden @change="onVideoFile" />
    <CanvasDialogs v-if="dialog" :dialog="dialog" :canvas="canvas" @close="dialog = null" @add-node="addFromDialog" @update-node="updateNodeFromDialog" />
  </div>
</template>

<style scoped>
.vf-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg, #f6f5f1);
}
.vf-stage { width: 100%; height: 100%; }

/* 左上悬浮栏 */
.vf-top-left {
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
.vf-dropdown-wrap { position: relative; display: flex; align-items: center; gap: 2px; }
.vf-title-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
  cursor: pointer;
}
.vf-title-btn:hover { background: var(--panel-soft); }
.vf-count { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; background: var(--panel-soft); color: var(--muted); }
.vf-title-input { height: 28px; width: 130px; border: 1px solid var(--accent-border); border-radius: 7px; padding: 0 8px; font-size: 12.5px; outline: none; background: var(--bg); color: var(--ink); }

.vf-menu {
  position: absolute;
  top: 36px;
  left: 0;
  min-width: 190px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 11px;
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.14);
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.vf-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 9px;
  border-radius: 7px;
  font-size: 12.5px;
  cursor: pointer;
}
.vf-menu-item:hover { background: var(--panel-soft); }
.vf-menu-item.active { background: var(--panel-soft); font-weight: 600; color: var(--accent, #ff6a3d); }
.vf-menu-add {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 7px;
  border: none;
  border-top: 1px solid var(--line);
  margin-top: 3px;
  background: transparent;
  color: var(--ink);
  font-size: 12px;
  cursor: pointer;
}
.vf-menu-add:hover { background: var(--panel-soft); }

.vf-tbtn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--ink-2, var(--ink));
  display: grid;
  place-items: center;
  cursor: pointer;
}
.vf-tbtn:hover:not(:disabled) { background: var(--panel-soft); color: var(--ink); }
.vf-tbtn.active { background: var(--ink); color: var(--bg); }
.vf-tbtn:disabled { opacity: 0.35; cursor: not-allowed; }
.vf-tbtn.danger:hover { color: #dc2626; background: rgba(239, 68, 68, 0.1); }
.vf-ibtn { width: 20px; height: 20px; border: none; background: transparent; color: var(--muted); border-radius: 5px; display: grid; place-items: center; cursor: pointer; }
.vf-ibtn:hover { color: #dc2626; background: rgba(239, 68, 68, 0.12); }
.vf-sep { width: 1px; height: 18px; background: var(--line, #e5e2dc); margin: 0 3px; }

/* 底部悬浮 Dock */
.vf-dock {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 15px;
  background: var(--panel, #fff);
  border: 1px solid var(--line, #e5e2dc);
  box-shadow: 0 10px 30px rgba(15, 23, 42, 0.14);
}
.dock-btn {
  height: 34px;
  min-width: 34px;
  padding: 0 8px;
  border-radius: 10px;
  border: none;
  background: transparent;
  color: var(--ink-2, var(--ink));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}
.dock-btn:hover { background: var(--panel-soft); color: var(--ink); }
.dock-btn.active { background: var(--ink); color: var(--bg); }
.dock-btn.accent { background: var(--accent, #ff6a3d); color: #fff; font-weight: 600; }
.dock-btn.accent:hover { filter: brightness(0.95); }

/* 空画布引导 */
.vf-empty-hint {
  position: absolute;
  top: 44%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 5;
  text-align: center;
  pointer-events: none;
}
.vf-empty-hint p { font-size: 13px; color: var(--muted); margin: 0 0 14px; }
.vf-empty-hint code { background: var(--panel); padding: 1px 6px; border-radius: 5px; border: 1px solid var(--line); }
.vf-empty-btns { display: flex; gap: 8px; justify-content: center; pointer-events: auto; }

/* 右键菜单 */
.vf-ctx {
  position: fixed;
  z-index: 100;
  min-width: 175px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 11px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.vf-ctx button {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--ink);
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
}
.vf-ctx button:hover { background: var(--panel-soft); }

:deep(.vue-flow__minimap) {
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--line, #e5e2dc);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.08);
  background: var(--panel, #fff);
}
:deep(.vue-flow__controls) {
  border-radius: 11px;
  overflow: hidden;
  border: 1px solid var(--line, #e5e2dc);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.08);
}
:deep(.vue-flow__controls-button) {
  background: var(--panel, #fff);
  border-bottom: 1px solid var(--line, #e5e2dc);
  fill: var(--ink);
}
.spin { animation: vf-spin 1s linear infinite; }
@keyframes vf-spin { to { transform: rotate(360deg); } }

/* 右上角 AI 助手开关与抽屉 */
.vf-top-right { position: absolute; top: 12px; right: 12px; z-index: 20; }
.vf-chat-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 13px;
  border-radius: 11px;
  border: 1px solid var(--line, #e5e2dc);
  background: var(--panel, #fff);
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);
}
.vf-chat-toggle.active { background: var(--ink); color: var(--bg); border-color: var(--ink); }
.vf-chat-badge { font-size: 10px; padding: 1px 6px; border-radius: 999px; background: var(--accent, #ff6a3d); color: #fff; }

.vf-chat {
  position: absolute;
  top: 58px;
  right: 12px;
  bottom: 185px;
  width: 325px;
  z-index: 22;
  background: var(--panel, #fff);
  border: 1px solid var(--line, #e5e2dc);
  border-radius: 14px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.chat-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-bottom: 1px solid var(--line); font-size: 13px; }
.chat-ref-bar { padding: 5px 12px; font-size: 11px; color: #2563eb; background: rgba(59, 130, 246, 0.08); border-bottom: 1px solid var(--line); }
.chat-sys-sel { flex: 1; min-width: 0; height: 24px; border: 1px solid rgba(139, 92, 246, 0.3); border-radius: 6px; background: var(--panel); color: var(--ink); font-size: 11px; padding: 0 6px; outline: none; }
.chat-body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.chat-msg { max-width: 94%; padding: 8px 11px; border-radius: 11px; font-size: 12.5px; line-height: 1.55; }
.chat-msg p { margin: 0; white-space: pre-wrap; }
.chat-msg.user { align-self: flex-end; background: var(--ink); color: var(--bg); }
.chat-msg.assistant { align-self: flex-start; background: var(--panel-soft); color: var(--ink); border: 1px solid var(--line); }
.chat-msg-actions { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.chat-msg-actions button { border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 6px; padding: 2px 7px; font-size: 11px; cursor: pointer; }
.chat-msg-actions button.accent { background: var(--accent, #ff6a3d); color: #fff; border-color: transparent; }
.chat-foot { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid var(--line); }
.chat-in { flex: 1; height: 32px; border: 1px solid var(--line); border-radius: 8px; padding: 0 9px; font-size: 12.5px; outline: none; background: var(--bg); color: var(--ink); }
.chat-send { width: 32px; height: 32px; border-radius: 8px; border: none; background: var(--ink); color: var(--bg); display: grid; place-items: center; cursor: pointer; }
</style>
