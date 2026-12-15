<script setup>
import { computed, ref, reactive, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import {
  MousePointer2, Hand, Image as ImageIcon, Type, Settings2, Video, FileUp, PencilRuler, Clapperboard,
  Box, Undo2, Redo2, Maximize, LayoutTemplate, Trash2, Plus, Minus, Map as MapIcon, ChevronDown,
  Play, Loader2, Copy, Lock, Unlock, ArrowUpToLine, ArrowDownToLine, X, Download, FolderPlus,
  Sparkles, Film, FileText, Clock3, RefreshCw, Layers, MoreHorizontal, Check, AlertCircle, Camera,
  Scissors, Frame, SquareDashed, Crosshair, ScanEye, ImagePlus, Upload, ExternalLink, Wand2,
  Save, PanelRightClose, PanelRightOpen, RotateCcw,
} from 'lucide-vue-next'
import {
  state, activeCanvas, createCanvas, updateCanvasTitle, deleteCanvas, setActiveCanvas, persistCanvases,
  uid, nowIso, srcOf, resolveChoice, imageGroups, videoGroups, findChannel, runImageGeneration,
  runVideoGeneration, registerAsset, storeDataUrl, addHistoryToGallery, openLightbox, downloadCurrent,
  toast, uploadBlobToServer, srcOf as getSrc, pushGalleryItem, persistAll,
} from '../store.js'
import ModelPicker from './ModelPicker.vue'
import CanvasDialogs from './CanvasDialogs.vue'

const canvas = computed(() => activeCanvas.value)
const stage = ref(null)
const stageW = ref(1000), stageH = ref(700)
const zoom = ref(0.86)
const pan = reactive({ x: 40, y: 40 })
const tool = ref('select')
const selectedIds = ref(new Set())
const selectedEdgeId = ref('')
const inspectorOpen = ref(true)
const showMini = ref(true)
const dropdownOpen = ref(false)
const historyVersion = ref(0)
const undoStack = ref([])
const redoStack = ref([])
const contextMenu = ref(null)
const dialog = ref(null)
const renameMode = ref(false)
const titleDraft = ref('')
const fileInput = ref(null)
const imageInput = ref(null)
const videoInput = ref(null)
const connecting = ref(null)
const marquee = ref(null)
const spaceHeld = ref(false)
let dragState = null, panState = null, pendingUndo = null

const nodes = computed(() => canvas.value?.nodes || [])
const edges = computed(() => canvas.value?.edges || [])
const selectedNode = computed(() => selectedIds.value.size === 1 ? nodes.value.find((n) => selectedIds.value.has(n.id)) : null)
const selectedNodes = computed(() => nodes.value.filter((n) => selectedIds.value.has(n.id)))
const selectedVideos = computed(() => selectedNodes.value.filter((n) => n.type === 'video' && srcOf(n)))
const composing = ref(false)
const selectedVideoCount = computed(() => selectedVideos.value.length)
const configKind = computed(() => selectedNode.value?.meta?.kind || (selectedNode.value?.model && /video/.test(selectedNode.value.model) ? 'video' : 'image'))
const configGroups = computed(() => configKind.value === 'video' ? videoGroups.value : imageGroups.value)
const configChoice = computed({
  get: () => ({ channelId: selectedNode.value?.channelId || '', model: selectedNode.value?.model || '' }),
  set: (v) => { if (selectedNode.value) { selectedNode.value.channelId = v.channelId; selectedNode.value.model = v.model; touch() } },
})
const canUndo = computed(() => { historyVersion.value; return undoStack.value.length > 0 })
const canRedo = computed(() => { historyVersion.value; return redoStack.value.length > 0 })
const stageClass = computed(() => ({ grabbing: tool.value === 'pan' || spaceHeld.value, connecting: !!connecting.value, marquee: !!marquee.value }))
const menuStyle = computed(() => contextMenu.value ? {
  left: Math.max(8, Math.min(contextMenu.value.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 210)) + 'px',
  top: Math.max(8, Math.min(contextMenu.value.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 360)) + 'px',
} : {})

const worldStyle = computed(() => ({ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom.value})` }))
const gridStyle = computed(() => ({
  backgroundSize: `${24 * zoom.value}px ${24 * zoom.value}px`,
  backgroundPosition: `${pan.x % (24 * zoom.value)}px ${pan.y % (24 * zoom.value)}px`,
}))

/* ---------------- 基础几何 ---------------- */
function snap() { return JSON.stringify({ title: canvas.value.title, nodes: canvas.value.nodes, edges: canvas.value.edges }) }
function applySnap(s) {
  const d = JSON.parse(s)
  canvas.value.title = d.title; canvas.value.nodes = d.nodes; canvas.value.edges = d.edges
}
function bump() { historyVersion.value++ }
function pushUndo(before) {
  undoStack.value.push(before || snap())
  if (undoStack.value.length > 80) undoStack.value.shift()
  redoStack.value = []
  bump()
}
function mutate(fn) {
  if (!canvas.value) return
  const before = snap()
  fn()
  pushUndo(before)
  touch()
}
function touch() { if (canvas.value) { canvas.value.updatedAt = nowIso(); persistCanvases() } }
function undo() {
  if (!undoStack.value.length) return
  redoStack.value.push(snap())
  applySnap(undoStack.value.pop())
  selectedIds.value = new Set(); selectedEdgeId.value = ''
  touch(); bump(); toast('已撤销', 'info', 1100)
}
function redo() {
  if (!redoStack.value.length) return
  undoStack.value.push(snap())
  applySnap(redoStack.value.pop())
  selectedIds.value = new Set(); selectedEdgeId.value = ''
  touch(); bump(); toast('已重做', 'info', 1100)
}
function selectOnly(ids) { selectedIds.value = new Set(ids); selectedEdgeId.value = ''; if (ids.length) inspectorOpen.value = true }
function toggleSelectNode(id) {
  const s = new Set(selectedIds.value)
  s.has(id) ? s.delete(id) : s.add(id)
  selectedIds.value = s; selectedEdgeId.value = ''
  if (s.size) inspectorOpen.value = true
}
function selectEdge(id) { selectedEdgeId.value = id; selectedIds.value = new Set() }
function stagePoint(e) { const r = stage.value.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
function toWorld(e) { const p = stagePoint(e); return { x: (p.x - pan.x) / zoom.value, y: (p.y - pan.y) / zoom.value } }
function viewportCenter() {
  const r = stage.value.getBoundingClientRect()
  return { x: (r.width / 2 - pan.x) / zoom.value, y: (r.height / 2 - pan.y) / zoom.value }
}
function spawnPos(w, h) {
  const c = viewportCenter()
  const k = nodes.value.length % 5
  return { x: Math.round(c.x - w / 2 + (k - 2) * 26), y: Math.round(c.y - h / 2 + (k - 2) * 22) }
}
function fitView() {
  if (!stage.value) return
  stageW.value = stage.value.clientWidth; stageH.value = stage.value.clientHeight
  const list = nodes.value
  if (!list.length) { zoom.value = 1; pan.x = 0; pan.y = 0; return }
  const minX = Math.min(...list.map((n) => n.x)), minY = Math.min(...list.map((n) => n.y))
  const maxX = Math.max(...list.map((n) => n.x + (n.w || 240))), maxY = Math.max(...list.map((n) => n.y + (n.h || 180)))
  const padX = 74, padY = 105
  const rightPad = inspectorOpen.value && selectedIds.value.size ? 306 : 0
  const availW = Math.max(280, stageW.value - padX - rightPad)
  const z = Math.max(0.2, Math.min(1.15, Math.min(availW / (maxX - minX), (stageH.value - padY * 2) / (maxY - minY))))
  zoom.value = Math.round(z * 100) / 100
  pan.x = Math.round(padX + (availW - (maxX - minX) * zoom.value) / 2 - minX * zoom.value)
  pan.y = Math.round((stageH.value - (maxY - minY) * zoom.value) / 2 - minY * zoom.value - 6)
}
function zoomAt(factor, cx, cy) {
  const newZ = Math.max(0.2, Math.min(2.2, Math.round(zoom.value * factor * 100) / 100))
  if (newZ === zoom.value) return
  const wx = (cx - pan.x) / zoom.value, wy = (cy - pan.y) / zoom.value
  zoom.value = newZ
  pan.x = cx - wx * newZ; pan.y = cy - wy * newZ
}
function zoomBy(f) { if (!stage.value) return; zoomAt(f, stageW.value / 2, stageH.value / 2) }
function onWheel(e) {
  if (!stage.value) return
  e.preventDefault()
  const p = stagePoint(e)
  if (e.ctrlKey || e.metaKey) zoomAt(e.deltaY > 0 ? 0.92 : 1.08, p.x, p.y)
  else { pan.x -= e.deltaX; pan.y -= e.deltaY }
}

/* ---------------- 边与节点外观 ---------------- */
function portPos(n, side) { return side === 'out' ? { x: n.x + (n.w || 240), y: n.y + (n.h || 160) / 2 } : { x: n.x, y: n.y + (n.h || 160) / 2 } }
function edgePath(ed) {
  const a = nodes.value.find((n) => n.id === ed.from), b = nodes.value.find((n) => n.id === ed.to)
  if (!a || !b) return ''
  const p1 = portPos(a, 'out'), p2 = portPos(b, 'in')
  const dx = Math.max(46, Math.abs(p2.x - p1.x) * 0.45)
  return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`
}
const tempPath = computed(() => {
  if (!connecting.value) return ''
  const a = nodes.value.find((n) => n.id === connecting.value.from)
  if (!a) return ''
  const p1 = portPos(a, 'out'), p2 = connecting.value
  const dx = Math.max(42, Math.abs(p2.x - p1.x) * 0.45)
  return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`
})
function ratioAspect(r) { const [a, b] = String(r || '1:1').split(':').map(Number); return a && b ? a / b : 1 }
function nodeChildren(type) {
  if (type === 'text') return []
  return []
}
function connectedCount(n) { return edges.value.filter((e) => e.from === n.id || e.to === n.id).length }
function nodeTypeName(n) { return { text: '文本', image: '图片', video: '视频', config: n.meta?.kind === 'video' ? '视频配置' : '生成配置', file: '文件', storyboard: '分镜', stage: '导演台', sketch: '草图画板' }[n.type] || '节点' }
function nodeBadge(n) {
  if (n.type === 'config') return n.meta?.kind === 'video' ? '视频生成' : '图像生成'
  if (n.type === 'text') return '文本节点'
  if (n.type === 'video') return '视频片段'
  if (n.type === 'image') return n.meta?.source === 'generated' ? '本次生成' : (n.meta?.fromHistory ? '历史图片' : '图片节点')
  if (n.type === 'storyboard') return `分镜 · ${(n.meta?.shots || []).length} 镜`
  if (n.type === 'stage') return '3D 导演台'
  if (n.type === 'sketch') return '手绘画板'
  return nodeTypeName(n)
}
function openNode(n, e) {
  if (n.type === 'config') { if (e?.detail >= 2) return; return }
  if (n.type === 'image' || n.type === 'video') {
    if (e?.detail >= 2 || n.type === 'video' && e?.target?.closest('.play-hit')) openLightbox({ ...n, kind: n.type, src: n.src, prompt: n.meta?.prompt || n.title, model: n.model, ratio: n.meta?.ratio })
    return
  }
  if (n.type === 'storyboard') { if (e?.detail >= 2) dialog.value = { type: 'storyboard', node: n } }
  if (n.type === 'stage') { if (e?.detail >= 2) openDirector(n) }
  if (n.type === 'sketch' && e?.detail >= 2) dialog.value = { type: 'sketch', node: n }
}

/* ---------------- 指针交互 ---------------- */
function onStageDown(e) {
  contextMenu.value = null
  const targetEmpty = e.target === stage.value || e.target.classList?.contains('cv-grid') || e.target.classList?.contains('world') || e.target.classList?.contains('edge-svg')
  if (e.button === 1 || (tool.value === 'pan' && targetEmpty) || (spaceHeld.value && targetEmpty)) {
    e.preventDefault(); startPan(e); return
  }
  if (!targetEmpty) return
  if (tool.value !== 'select') return
  const p = stagePoint(e)
  if (!e.shiftKey) { selectedIds.value = new Set(); selectedEdgeId.value = ''; inspectorOpen.value = false }
  marquee.value = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.shiftKey }
  attachWindow()
}
function startPan(e) {
  panState = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y }
  attachWindow()
}
function attachWindow() { window.addEventListener('pointermove', onWindowMove); window.addEventListener('pointerup', onWindowUp) }
function detachWindow() { window.removeEventListener('pointermove', onWindowMove); window.removeEventListener('pointerup', onWindowUp) }

function onNodeDown(e, n) {
  if (e.button !== 0) return
  e.stopPropagation()
  contextMenu.value = null
  if (tool.value === 'pan' || spaceHeld.value) { startPan(e); return }
  selectedEdgeId.value = ''
  if (!selectedIds.value.has(n.id)) {
    if (e.shiftKey || e.metaKey || e.ctrlKey) toggleSelectNode(n.id)
    else selectOnly([n.id])
  } else if (e.shiftKey || e.metaKey || e.ctrlKey) {
    toggleSelectNode(n.id); return
  }
  const ids = [...selectedIds.value].filter((id) => !nodes.value.find((x) => x.id === id)?.meta?.locked)
  if (!ids.length) return
  const originals = Object.fromEntries(nodes.value.filter((x) => ids.includes(x.id)).map((x) => [x.id, { x: x.x, y: x.y }]))
  pendingUndo = snap()
  dragState = { ids, originals, sx: e.clientX, sy: e.clientY, moved: false }
  attachWindow()
}
function onOutputDown(e, n) {
  e.stopPropagation(); e.preventDefault()
  const w = toWorld(e)
  connecting.value = { from: n.id, x: w.x, y: w.y }
  attachWindow()
}
function onWindowMove(e) {
  if (dragState) {
    const dx = (e.clientX - dragState.sx) / zoom.value, dy = (e.clientY - dragState.sy) / zoom.value
    if (!dragState.moved && Math.hypot(e.clientX - dragState.sx, e.clientY - dragState.sy) < 3) return
    dragState.moved = true
    for (const id of dragState.ids) {
      const n = nodes.value.find((x) => x.id === id), o = dragState.originals[id]
      if (!n || !o) continue
      n.x = Math.round(o.x + dx); n.y = Math.round(o.y + dy)
    }
    return
  }
  if (panState) {
    pan.x = Math.round(panState.px + e.clientX - panState.sx)
    pan.y = Math.round(panState.py + e.clientY - panState.sy)
    return
  }
  if (marquee.value) {
    const p = stagePoint(e)
    marquee.value.x1 = p.x; marquee.value.y1 = p.y
    return
  }
  if (connecting.value) {
    const w = toWorld(e); connecting.value.x = w.x; connecting.value.y = w.y
    return
  }
}
function onWindowUp(e) {
  if (dragState) {
    if (dragState.moved) { pushUndo(pendingUndo); touch() }
    dragState = null; pendingUndo = null; detachWindow(); return
  }
  if (panState) { panState = null; detachWindow(); return }
  if (marquee.value) {
    const m = marquee.value
    const ax = Math.min(m.x0, m.x1), ay = Math.min(m.y0, m.y1), bx = Math.max(m.x0, m.x1), by = Math.max(m.y0, m.y1)
    if (bx - ax > 3 || by - ay > 3) {
      const wx1 = (ax - pan.x) / zoom.value, wy1 = (ay - pan.y) / zoom.value, wx2 = (bx - pan.x) / zoom.value, wy2 = (by - pan.y) / zoom.value
      const hits = nodes.value.filter((n) => n.x + n.w > wx1 && n.x < wx2 && n.y + n.h > wy1 && n.y < wy2).map((n) => n.id)
      const s = new Set(m.add ? selectedIds.value : [])
      hits.forEach((id) => s.add(id))
      selectedIds.value = s
      if (s.size) inspectorOpen.value = true
    }
    marquee.value = null; detachWindow(); return
  }
  if (connecting.value) {
    const from = connecting.value.from
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-node-id]')
    const targetId = el?.getAttribute('data-node-id')
    if (targetId && targetId !== from) {
      const exists = edges.value.some((x) => x.from === from && x.to === targetId)
      if (!exists) {
        mutate(() => { canvas.value.edges.push({ id: uid('e'), from, to: targetId, role: 'input' }) })
        toast('已连接节点')
      } else toast('这两个节点已经连接', 'info', 1400)
    }
    connecting.value = null; detachWindow()
  }
}

/* ---------------- 节点增删 ---------------- */
function addNode(nodeObj, connectFrom = null) {
  let created = null
  mutate(() => {
    const n = {
      id: uid('n'), title: nodeObj.title || nodeTypeName(nodeObj), status: 'idle', meta: {}, ...nodeObj,
    }
    canvas.value.nodes.push(n)
    if (connectFrom) canvas.value.edges.push({ id: uid('e'), from: connectFrom, to: n.id, role: 'input' })
    created = n
  })
  if (created) selectOnly([created.id])
  return created
}
function addTextNode() {
  if (!canvas.value) return
  const pos = spawnPos(248, 148)
  const n = addNode({ type: 'text', x: pos.x, y: pos.y, w: 248, h: 148, title: '文本节点', text: '' })
  nextTick(() => { const el = document.querySelector('.inspector textarea'); el?.focus() })
}
function addConfigNode(kind = 'image') {
  const pos = spawnPos(284, 192)
  let choice
  if (kind === 'video') choice = resolveChoice(videoGroups.value, { channelId: state.settings.defaultVideo.channelId, model: state.settings.defaultVideo.model }, state.settings.defaultVideo)
  else choice = resolveChoice(imageGroups.value, { channelId: state.settings.defaultImage.channelId, model: state.settings.defaultImage.model }, state.settings.defaultImage)
  addNode({
    type: 'config', x: pos.x, y: pos.y, w: 284, h: 192, title: kind === 'video' ? '生成配置 · 视频' : '生成配置',
    prompt: '', model: choice.model, channelId: choice.channelId, meta: { kind, ratio: kind === 'video' ? '16:9' : '1:1', count: 1, duration: 5 },
  })
}
function addStoryboardNode() {
  const pos = spawnPos(310, 230)
  addNode({
    type: 'storyboard', x: pos.x, y: pos.y, w: 310, h: 230, title: '分镜 · 1 镜',
    meta: { shots: [{ id: uid('shot'), prompt: '', duration: 5 }], model: '', channelId: '' },
  })
  nextTick(() => { if (selectedNode.value?.type === 'storyboard') dialog.value = { type: 'storyboard', node: selectedNode.value } })
}
function openDirector(node = null) { dialog.value = { type: 'director', node } }
function openSketch(node = null) { dialog.value = { type: 'sketch', node } }
function addFromDialog(obj) {
  const keepOpen = !!obj.keepOpen
  const connectFrom = obj.connectFrom || null
  const payload = { ...obj }
  delete payload.keepOpen; delete payload.connectFrom
  if (payload.x === undefined || payload.y === undefined) Object.assign(payload, spawnPos(payload.w || 280, payload.h || 220))
  const node = addNode(payload, connectFrom)
  if (!keepOpen) dialog.value = null
  return node
}
function updateNodeFromDialog({ id, patch, keepOpen = false }) {
  mutate(() => { const n = canvas.value.nodes.find((x) => x.id === id); if (n) Object.assign(n, patch) })
  if (!keepOpen) dialog.value = null
}

/* ---------------- 选择操作 ---------------- */
function deleteSelected() {
  if (selectedEdgeId.value) {
    mutate(() => { canvas.value.edges = canvas.value.edges.filter((e) => e.id !== selectedEdgeId.value) })
    selectedEdgeId.value = ''; return
  }
  const deletable = selectedNodes.value.filter((n) => !n.meta?.locked)
  if (!deletable.length) { if (selectedNodes.value.length) toast('已锁定的节点需要先解锁再删除', 'info'); return }
  const ids = new Set(deletable.map((n) => n.id))
  mutate(() => {
    canvas.value.nodes = canvas.value.nodes.filter((n) => !ids.has(n.id))
    canvas.value.edges = canvas.value.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to))
  })
  selectedIds.value = new Set()
  toast(`已删除 ${ids.size} 个节点`, 'info', 1300)
}
function duplicateSelected() {
  const list = selectedNodes.value
  if (!list.length) return
  const idMap = new Map()
  const copies = list.map((n) => {
    const id = uid('n'); idMap.set(n.id, id)
    return { ...JSON.parse(JSON.stringify(n)), id, x: n.x + 32, y: n.y + 32, title: n.title, meta: { ...(n.meta || {}), locked: false } }
  })
  mutate(() => {
    canvas.value.nodes.push(...copies)
    for (const e of edges.value) {
      if (idMap.has(e.from) && idMap.has(e.to)) canvas.value.edges.push({ ...e, id: uid('e'), from: idMap.get(e.from), to: idMap.get(e.to) })
    }
  })
  selectOnly(copies.map((c) => c.id))
  toast(`已创建 ${copies.length} 个副本`, 'info', 1300)
}
function layerSelected(mode) {
  if (!selectedNodes.value.length) return
  const ids = new Set(selectedNodes.value.map((n) => n.id))
  mutate(() => {
    const rest = canvas.value.nodes.filter((n) => !ids.has(n.id))
    const picked = canvas.value.nodes.filter((n) => ids.has(n.id))
    canvas.value.nodes = mode === 'front' ? [...rest, ...picked] : [...picked, ...rest]
  })
  toast(mode === 'front' ? '已置顶' : '已置底', 'info', 1100)
}
function toggleLock() {
  const n = selectedNode.value
  if (!n) return
  mutate(() => { n.meta = { ...(n.meta || {}), locked: !n.meta?.locked } })
  toast(n.meta.locked ? '节点已锁定，不能再拖动或删除' : '节点已解锁', 'info', 1400)
}
function clearCanvas() {
  if (!nodes.value.length) return
  if (!window.confirm('清空当前画布上的所有节点与连线？可以用撤销找回。')) return
  mutate(() => { canvas.value.nodes = []; canvas.value.edges = [] })
  selectedIds.value = new Set(); selectedEdgeId.value = ''
}

/* ---------------- 右键菜单 ---------------- */
function onNodeContext(e, n) {
  e.preventDefault(); e.stopPropagation()
  if (!selectedIds.value.has(n.id)) selectOnly([n.id])
  contextMenu.value = { x: e.clientX, y: e.clientY, nodeId: n.id }
}
function menuAction(action) {
  const n = nodes.value.find((x) => x.id === contextMenu.value?.nodeId)
  contextMenu.value = null
  if (!n) return
  if (action === 'run') runConfig(n)
  else if (action === 'duplicate') duplicateSelected()
  else if (action === 'front') layerSelected('front')
  else if (action === 'back') layerSelected('back')
  else if (action === 'lock') toggleLock()
  else if (action === 'delete') deleteSelected()
  else if (action === 'poster') openPoster(n)
  else if (action === 'editStoryboard') dialog.value = { type: 'storyboard', node: n }
  else if (action === 'openStage') openDirector(n)
  else if (action === 'gallery') addCanvasNodeToGallery(n)
  else if (action === 'download') downloadCurrent(srcOf(n), 'wanxiang-' + n.id)
  else if (action === 'copyTwin') copyFromNode(n)
}
function copyFromNode(n) { /* 轻量语义：复用提示词新建同配置 */ }
function addCanvasNodeToGallery(n) {
  const g = pushGalleryItem({ kind: n.type === 'video' ? 'video' : 'image', src: n.src, assetId: n.assetId, prompt: n.meta?.prompt || n.prompt || n.text || n.title, model: n.model || '画布作品', channelName: '无限画布', ratio: n.meta?.ratio || '1:1', width: 0, height: 0, tags: ['画布'] })
  toast('已加入素材库')
  return g
}
function openPoster(n) {
  if (!n || !srcOf(n)) { toast('需要一张图片节点才能编辑海报', 'info'); return }
  dialog.value = { type: 'poster', node: n }
}
function openLightboxForNode(n) {
  openLightbox({ ...n, kind: n.type === 'video' ? 'video' : 'image', src: srcOf(n), prompt: n.meta?.prompt || n.meta?.text || n.title, model: n.model, ratio: n.meta?.ratio || '1:1' })
}

/* ---------------- 配置节点执行 ---------------- */
const runningIds = reactive(new Set())
async function runConfig(node) {
  if (!node || node.type !== 'config' || runningIds.has(node.id)) return
  const kind = node.meta?.kind || 'image'
  const incoming = edges.value.filter((e) => e.to === node.id)
  const sources = incoming.map((e) => nodes.value.find((n) => n.id === e.from)).filter(Boolean)
  const texts = sources.filter((n) => n.type === 'text').map((n) => n.text || n.prompt || '').filter(Boolean)
  const prompt = String(node.prompt || texts.join('\n') || '').trim()
  if (!prompt) { toast('请在生成配置里填写提示词，或连接一个文本节点', 'info'); return }
  const refNodes = sources.filter((n) => n.type === 'image' || n.type === 'sketch').filter((n) => srcOf(n))
  const refs = refNodes.map((n) => ({ assetId: n.assetId, src: n.src, name: n.title || '参考图' }))
  runningIds.add(node.id); node.status = 'running'; node.meta = { ...(node.meta || {}), error: '' }
  try {
    let result
    if (kind === 'video') {
      const fallback = resolveChoice(videoGroups.value, { channelId: node.channelId, model: node.model }, state.settings.defaultVideo)
      result = await runVideoGeneration({
        prompt, mode: refs.length ? (refs.length >= 2 ? 'references' : 'image') : 'text', channelId: fallback.channelId, model: fallback.model,
        seconds: Number(node.meta?.duration || 5), resolution: '720p', aspect: node.meta?.ratio || '16:9',
        firstFrame: refs[0] || null, references: refs.slice(1), source: 'canvas',
      })
      const before = snap()
      const childIds = new Set(edges.value.filter((e) => e.from === node.id).map((e) => e.to))
      const children = nodes.value.filter((n) => childIds.has(n.id))
      const pos = { x: node.x + 8, y: children.length ? Math.max(...children.map((c) => c.y + (c.h || 200))) + 34 : node.y + (node.h || 190) + 54 }
      const child = { id: uid('n'), type: 'video', x: pos.x, y: pos.y, w: 320, h: 230, title: '视频片段', src: result.src, status: 'done', model: result.model, meta: { prompt: result.prompt, ratio: node.meta?.ratio || '16:9', duration: result.duration, source: 'generated' } }
      canvas.value.nodes.push(child); canvas.value.edges.push({ id: uid('e'), from: node.id, to: child.id, role: 'input' })
      pushUndo(before); touch(); selectOnly([child.id]); nextTick(() => setTimeout(fitView, 25))
    } else {
      const fallback = resolveChoice(imageGroups.value, { channelId: node.channelId, model: node.model }, state.settings.defaultImage)
      const items = await runImageGeneration({
        prompt, ratio: node.meta?.ratio || '1:1', quality: 'auto', count: Math.min(4, Number(node.meta?.count || 1)), channelId: fallback.channelId,
        model: fallback.model, refs, mode: refs.length ? 'edit' : 'text', source: 'canvas',
      })
      const before = snap()
      const ids = []
      const childIds0 = new Set(edges.value.filter((e) => e.from === node.id).map((e) => e.to))
      const children0 = nodes.value.filter((n) => childIds0.has(n.id))
      let nextY = children0.length ? Math.max(...children0.map((c) => c.y + (c.h || 220))) + 34 : node.y + (node.h || 190) + 54
      items.forEach((item, i) => {
        const w = 300, ratio = ratioAspect(item.ratio || '1:1'), h = Math.max(160, Math.round(w / ratio) + 32)
        const child = {
          id: uid('n'), type: 'image', x: node.x + 8, y: nextY, w, h,
          title: item.prompt.slice(0, 18) || '生成图片', assetId: item.assetId, src: item.src, status: 'done', model: item.model,
          meta: { prompt: item.prompt, ratio: item.ratio, source: 'generated', historyId: item.id },
        }
        nextY += h + 26
        canvas.value.nodes.push(child); canvas.value.edges.push({ id: uid('e'), from: node.id, to: child.id, role: 'input' })
        ids.push(child.id)
      })
      pushUndo(before); touch(); selectOnly(ids.slice(0, 1)); nextTick(() => setTimeout(fitView, 25))
    }
    toast(kind === 'video' ? '视频已生成并落成节点' : '图片已生成并落成节点')
  } catch (e) {
    node.meta = { ...(node.meta || {}), error: String(e.message || e) }
    toast(String(e.message || e), 'error', 4500)
  } finally {
    node.status = 'idle'; runningIds.delete(node.id)
  }
}

/* ---------------- 上传与选择器 ---------------- */
function openImagePicker() { dialog.value = { type: 'imagePicker' } }
function openVideoPicker() { dialog.value = { type: 'videoPicker' } }
function triggerImageUpload() { imageInput.value?.click() }
function triggerVideoUpload() { videoInput.value?.click() }
function triggerFileUpload() { fileInput.value?.click() }
async function onImageFile(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  let idx = 0
  for (const file of files) {
    if (!/^image\//.test(file.type)) continue
    if (file.size > 20 * 1024 * 1024) { toast(`图片过大：${file.name}`, 'error'); continue }
    try {
      const assetId = await registerAsset(file, { name: file.name, mime: file.type })
      const c = viewportCenter(); const x = Math.round(c.x - 150 + idx * 24), y = Math.round(c.y - 120 + idx * 24)
      addNode({ type: 'image', x, y, w: 300, h: 250, title: file.name, assetId, status: 'done', meta: { ratio: '4:3', source: 'upload', prompt: file.name } })
      idx++
    } catch (err) { toast('添加图片失败：' + (err.message || err), 'error') }
  }
  if (idx) toast(`已添加 ${idx} 张图片`)
}
async function onVideoFile(e) {
  const files = Array.from(e.target.files || []); e.target.value = ''
  for (const file of files) {
    if (!/^video\//.test(file.type)) { toast(`不是视频文件：${file.name}`, 'error'); continue }
    if (file.size > 80 * 1024 * 1024) { toast(`视频超过 80MB：${file.name}`, 'error'); continue }
    const t = toast('正在上传视频…', 'info', 60000)
    try {
      const up = await uploadBlobToServer(file, file.name)
      const c = viewportCenter()
      addNode({ type: 'video', x: Math.round(c.x - 160), y: Math.round(c.y - 110), w: 320, h: 230, title: file.name, src: up.url, status: 'done', meta: { ratio: '16:9', source: 'upload', prompt: file.name } })
      toast('视频已添加到画布')
    } catch (err) { toast(String(err.message || err), 'error') }
  }
}
async function onAnyFile(e) {
  const file = e.target.files?.[0]; e.target.value = ''
  if (!file) return
  if (file.size > 50 * 1024 * 1024) { toast('单个文件不能超过 50MB', 'error'); return }
  if (/^image\//.test(file.type)) { await onImageFile({ target: { files: [file], value: '' } }); return }
  if (/^video\//.test(file.type)) { await onVideoFile({ target: { files: [file], value: '' } }); return }
  let text = ''
  if (/^text\/|json|javascript|xml|csv|markdown/.test(file.type) || /\.(txt|md|json|js|ts|css|html|py|csv)$/i.test(file.name)) {
    try { text = (await file.text()).slice(0, 20000) } catch {}
  }
  const c = viewportCenter()
  addNode({ type: 'file', x: Math.round(c.x - 130), y: Math.round(c.y - 90), w: 260, h: 150, title: file.name, meta: { name: file.name, size: file.size, mime: file.type, text } })
  toast('文件已添加到画布')
}

/* ---------------- 画布项目 ---------------- */
function switchCanvas(id) { setActiveCanvas(id); dropdownOpen.value = false; selectedIds.value = new Set(); selectedEdgeId.value = '' }
function newCanvas() {
  const c = createCanvas('未命名画布')
  dropdownOpen.value = false; selectedIds.value = new Set(); selectedEdgeId.value = ''; inspectorOpen.value = false
  nextTick(() => { zoom.value = 1; pan.x = 0; pan.y = 0 })
  toast('已新建画布')
}
function removeCanvas(c, e) {
  e?.stopPropagation()
  if (state.canvases.length <= 1) { toast('至少保留一张画布', 'info'); return }
  if (!window.confirm(`删除画布「${c.title}」？其中的节点不会影响历史与素材库。`)) return
  deleteCanvas(c.id); toast('画布已删除')
}
function startRename() {
  renameMode.value = true; titleDraft.value = canvas.value?.title || ''
  nextTick(() => document.querySelector('.title-input')?.select())
}
function finishRename() {
  renameMode.value = false
  const t = titleDraft.value.trim()
  if (t && canvas.value && t !== canvas.value.title) { mutate(() => { canvas.value.title = t }) }
}
/* ---------------- 视频片段拼接 ---------------- */
async function composeSelected() {
  if (composing.value) return
  const clips = [...selectedVideos.value].sort((a, b) => (a.y - b.y) || (a.x - b.x))
  if (clips.length < 2) { toast('先选中至少两段视频再拼接', 'info'); return }
  if (!state.server.ffmpeg) { toast('本机未检测到 ffmpeg，无法拼接视频片段', 'error', 3600); return }
  composing.value = true
  try {
    const res = await fetch('/api/compose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clips: clips.map((c) => srcOf(c)) }) })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || `拼接失败 (${res.status})`)
    const before = snap()
    const maxX = Math.max(...nodes.value.map((n) => n.x + (n.w || 280)))
    const newX = nodes.value.length ? maxX + 80 : 100, newY = clips[0].y
    const newNode = {
      id: uid('n'), type: 'video', x: newX, y: newY, w: 330, h: 240, title: `拼接成片 · ${clips.length} 段`,
      src: data.url, status: 'done', meta: { prompt: clips.map((c) => c.meta?.prompt || c.title).join(' → '), ratio: '16:9', duration: data.duration, source: 'compose', clipIds: clips.map((c) => c.id) },
    }
    canvas.value.nodes.push(newNode)
    for (const c of clips) canvas.value.edges.push({ id: uid('e'), from: c.id, to: newNode.id, role: 'input' })
    pushUndo(before); touch(); selectOnly([newNode.id]); nextTick(() => setTimeout(fitView, 25))
    toast(`已拼接 ${clips.length} 段视频 · ${Math.round(data.duration || 0)} 秒`, 'success')
  } catch (e) { toast(String(e.message || e), 'error', 4200) }
  finally { composing.value = false }
}

/* ---------------- 图片 / 视频节点快捷动作 ---------------- */
function setNodeAsReference(n) {
  if (!n || !srcOf(n)) return
  const st = state.studio
  if (st.refs.length >= state.settings.autoRefLimit) { toast('参考图已达上限', 'info'); return }
  st.refs.push({ id: uid('ref'), assetId: n.assetId, src: n.src, name: n.title })
  state.view = 'studio'; state.studioTab = 'edit'; state.studio.mode = 'edit'
  toast('已设为图生图参考图')
}
async function grabLastFrame(n) {
  if (n.type !== 'video') return
  try {
    const video = document.createElement('video')
    video.src = srcOf(n); video.crossOrigin = 'anonymous'; video.muted = true; video.preload = 'auto'
    await new Promise((res, rej) => { video.onloadedmetadata = res; video.onerror = () => rej(new Error('视频加载失败')); video.load() })
    const t = Math.max(0, (video.duration || 5) - 0.08)
    await new Promise((res, rej) => { video.onseeked = res; video.onerror = () => rej(new Error('截取尾帧失败')); video.currentTime = t })
    const c = document.createElement('canvas'); c.width = video.videoWidth || 1280; c.height = video.videoHeight || 720
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height)
    const assetId = await storeDataUrl(c.toDataURL('image/jpeg', 0.92), { name: '尾帧.jpg' })
    const choice = resolveChoice(videoGroups.value, {}, state.settings.defaultVideo)
    addNode({ type: 'image', x: n.x + (n.w || 320) + 70, y: n.y, w: 280, h: 220, title: '尾帧 · 续拍起点', assetId, model: n.model, status: 'done', meta: { prompt: '从上一镜尾帧继续：', ratio: n.meta?.ratio || '16:9', source: 'frame' } })
    const child = nodes.value[nodes.value.length - 1]
    addNode({ type: 'config', x: child.x + 80, y: child.y + 260, w: 280, h: 190, title: '续拍配置', prompt: '从上一镜尾帧继续：', channelId: choice.channelId, model: choice.model, meta: { kind: 'video', ratio: n.meta?.ratio || '16:9', duration: 5 } }, child.id)
    toast('已取尾帧并搭好续拍配置')
  } catch (e) { toast(String(e.message || e), 'error') }
}

/* ---------------- 全局键盘 ---------------- */
function isTyping(e) { const t = e.target; return t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA' || t?.tagName === 'SELECT' || t?.isContentEditable }
function onKeyDown(e) {
  if (state.view !== 'canvas') return
  const mod = e.ctrlKey || e.metaKey
  if (e.code === 'Space' && !isTyping(e)) { spaceHeld.value = true }
  if (isTyping(e)) return
  const key = e.key.toLowerCase()
  if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return }
  if (mod && key === 'y') { e.preventDefault(); redo(); return }
  if (mod && key === 'd') { e.preventDefault(); duplicateSelected(); return }
  if (mod && key === 'a') { e.preventDefault(); selectOnly(nodes.value.map((n) => n.id)); return }
  if (key === 'delete' || key === 'backspace') { if (selectedIds.value.size || selectedEdgeId.value) { e.preventDefault(); deleteSelected() } return }
  if (key === 'escape') { selectedIds.value = new Set(); selectedEdgeId.value = ''; connecting.value = null; contextMenu.value = null; dialog.value = null; return }
  if (key === 'f') { fitView(); return }
  if (key === 'm') { showMini.value = !showMini.value; return }
  if (key === 'v') { tool.value = 'select'; return }
  if (key === 'h') { tool.value = 'pan'; return }
}
function onKeyUp(e) { if (e.code === 'Space') spaceHeld.value = false }
function onDocClick(e) {
  if (dropdownOpen.value && !e.target.closest?.('.cv-project-wrap')) dropdownOpen.value = false
  if (contextMenu.value && !e.target.closest?.('.node-menu')) contextMenu.value = null
}
function syncStageSize() { if (stage.value) { stageW.value = stage.value.clientWidth; stageH.value = stage.value.clientHeight } }
watch(() => state.activeCanvasId, async () => {
  undoStack.value = []; redoStack.value = []; bump()
  selectedIds.value = new Set(); selectedEdgeId.value = ''; connecting.value = null; inspectorOpen.value = false
  await nextTick(); setTimeout(fitView, 30)
})
onMounted(async () => {
  await nextTick()
  syncStageSize(); fitView()
  window.addEventListener('keydown', onKeyDown); window.addEventListener('keyup', onKeyUp)
  document.addEventListener('pointerdown', onDocClick, true)
  window.addEventListener('resize', syncStageSize)
  if (!canvas.value) newCanvas()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown); window.removeEventListener('keyup', onKeyUp)
  document.removeEventListener('pointerdown', onDocClick, true)
  window.removeEventListener('resize', syncStageSize)
  detachWindow()
  persistCanvases()
})

/* minimap */
const minimap = computed(() => {
  historyVersion.value; selectedIds.value
  const list = nodes.value
  if (!list.length) return { rects: [], view: null }
  const vx = -pan.x / zoom.value, vy = -pan.y / zoom.value, vw = stageW.value / zoom.value, vh = stageH.value / zoom.value
  const minX = Math.min(...list.map((n) => n.x), vx), minY = Math.min(...list.map((n) => n.y), vy)
  const maxX = Math.max(...list.map((n) => n.x + n.w), vx + vw), maxY = Math.max(...list.map((n) => n.y + n.h), vy + vh)
  const W = 168, H = 104, pad = 7
  const s = Math.min((W - pad * 2) / (maxX - minX || 1), (H - pad * 2) / (maxY - minY || 1))
  const ox = pad - minX * s + (W - pad * 2 - (maxX - minX) * s) / 2, oy = pad - minY * s + (H - pad * 2 - (maxY - minY) * s) / 2
  return {
    rects: list.filter((n) => !n.meta?.hidden).map((n) => ({ id: n.id, x: ox + n.x * s, y: oy + n.y * s, w: Math.max(3, n.w * s), h: Math.max(3, n.h * s), type: n.type, selected: selectedIds.value.has(n.id) })),
    view: { x: ox + vx * s, y: oy + vy * s, w: vw * s, h: vh * s },
  }
})
function miniClick(e) {
  if (!minimap.value.rects.length) return
  const r = e.currentTarget.getBoundingClientRect()
  const x = e.clientX - r.left, y = e.clientY - r.top
  const list = nodes.value
  const vx = -pan.x / zoom.value, vy = -pan.y / zoom.value, vw = stageW.value / zoom.value, vh = stageH.value / zoom.value
  const minX = Math.min(...list.map((n) => n.x), vx), minY = Math.min(...list.map((n) => n.y), vy)
  const maxX = Math.max(...list.map((n) => n.x + n.w), vx + vw), maxY = Math.max(...list.map((n) => n.y + n.h), vy + vh)
  const W = 168, H = 104, pad = 7
  const s = Math.min((W - pad * 2) / (maxX - minX || 1), (H - pad * 2) / (maxY - minY || 1))
  const ox = pad - minX * s + (W - pad * 2 - (maxX - minX) * s) / 2, oy = pad - minY * s + (H - pad * 2 - (maxY - minY) * s) / 2
  const wx = (x - ox) / s, wy = (y - oy) / s
  pan.x = Math.round(stageW.value / 2 - wx * zoom.value); pan.y = Math.round(stageH.value / 2 - wy * zoom.value)
}
function ratioOptionsFor(kind) { return kind === 'video' ? ['16:9', '9:16', '1:1', '4:3', '3:4'] : ['auto', '1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '21:9'] }
function promptOfSelected(e) { if (!selectedNode.value) return; selectedNode.value.prompt = e.target.value; selectedNode.value.meta = { ...(selectedNode.value.meta || {}), edited: true }; touch() }
function setRatio(r) { if (selectedNode.value) { selectedNode.value.meta = { ...(selectedNode.value.meta || {}), ratio: r }; touch() } }
</script>

<template>
  <div class="canvas-view">
    <div v-if="!canvas" class="empty-card">正在载入画布…</div>
    <template v-else>
      <div class="cv-stage" ref="stage" :class="stageClass" :style="{ backgroundSize: '24px 24px' }" @pointerdown="onStageDown" @wheel="onWheel" @contextmenu.self.prevent>
        <div class="cv-grid" :style="gridStyle"></div>

        <!-- 顶栏 -->
        <div class="cv-top">
          <div class="cv-project-wrap">
            <button class="project-btn" @click="dropdownOpen = !dropdownOpen"><Layers :size="14" /><span>画布项目</span><ChevronDown :size="13" /></button>
            <Transition name="fade">
              <div v-if="dropdownOpen" class="project-menu" @pointerdown.stop>
                <div class="pm-head">全部画布 <span>{{ state.canvases.length }}</span></div>
                <div class="pm-list">
                  <button v-for="c in state.canvases" :key="c.id" class="pm-item" :class="{ active: c.id === state.activeCanvasId }" @click="switchCanvas(c.id)">
                    <div><strong>{{ c.title }}</strong><small>{{ c.nodes.length }} 个节点 · {{ new Date(c.updatedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) }}</small></div>
                    <Check v-if="c.id === state.activeCanvasId" :size="14" />
                    <span v-else class="pm-del" title="删除画布" @click.stop="removeCanvas(c, $event)"><Trash2 :size="12" /></span>
                  </button>
                </div>
                <button class="pm-new" @click="newCanvas"><Plus :size="14" /> 新建空白画布</button>
              </div>
            </Transition>
          </div>
          <input v-if="renameMode" v-model="titleDraft" class="title-input" @blur="finishRename" @keyup.enter="finishRename" @pointerdown.stop />
          <button v-else class="canvas-title" title="双击重命名画布" @dblclick="startRename">{{ canvas.title }}</button>
          <span class="saved-pill"><span class="saved-dot"></span> 已保存</span>
        </div>

        <!-- 世界 -->
        <div class="world" :style="worldStyle">
          <svg class="edge-svg" width="8000" height="6000" viewBox="0 0 8000 6000" aria-hidden="true">
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="#9b948a" /></marker>
              <marker id="arrowSel" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="#ff6a3d" /></marker>
              <marker id="arrowTemp" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="#ff6a3d" /></marker>
            </defs>
            <g v-for="ed in edges" :key="ed.id">
              <path :d="edgePath(ed)" class="edge-line" :class="{ selected: selectedEdgeId === ed.id }" :marker-end="selectedEdgeId === ed.id ? 'url(#arrowSel)' : 'url(#arrow)'" />
              <path :d="edgePath(ed)" class="edge-hit" @pointerdown.stop="selectEdge(ed.id)" />
            </g>
            <path v-if="connecting && tempPath" :d="tempPath" class="edge-temp" marker-end="url(#arrowTemp)" />
          </svg>

          <!-- 节点 -->
          <div v-for="n in nodes" :key="n.id" class="node" :class="[`node-${n.type}`, { selected: selectedIds.has(n.id), locked: n.meta?.locked, running: n.status === 'running', error: n.status === 'error' }]" :data-node-id="n.id" :style="{ left: n.x + 'px', top: n.y + 'px', width: (n.w || 240) + 'px', height: (n.h || 160) + 'px' }"
            @pointerdown="onNodeDown($event, n)" @dblclick="openNode(n, $event)" @contextmenu.prevent="onNodeContext($event, n)">
            <span class="port port-in" v-if="n.type !== 'text'"></span>
            <span class="port port-out" v-if="n.type !== 'storyboard' && n.type !== 'video' && n.type !== 'file'" title="拖动到另一个节点建立连线" @pointerdown="onOutputDown($event, n)"></span>

            <!-- 文本 -->
            <template v-if="n.type === 'text'">
              <div class="node-head"><span class="nh-dot text"></span><span class="nh-label">文本节点</span><span class="nh-kind">TEXT</span></div>
              <div class="text-body"><span v-if="!n.text" class="placeholder-text">在这里输入文本，或选中后在右侧编辑…</span><template v-else>{{ n.text }}</template></div>
              <div class="node-foot"><span>输出 · 提示词</span><MoreHorizontal :size="14" /></div>
            </template>

            <!-- 配置 -->
            <template v-else-if="n.type === 'config'">
              <div class="node-head"><span class="nh-dot config"></span><span class="nh-label">{{ n.meta?.kind === 'video' ? '视频生成配置' : '生成配置' }}</span><span class="nh-kind">{{ n.meta?.kind === 'video' ? 'VIDEO' : 'IMAGE' }}</span></div>
              <div class="config-body">
                <span class="linked-pill"><span></span>{{ connectedCount(n) ? `已连接 ${connectedCount(n)} 个节点` : '等待连接输入节点' }}</span>
                <p v-if="n.meta?.error" class="config-error">{{ n.meta.error }}</p>
                <p v-else class="config-hint">{{ n.prompt || '把图片节点连线到左侧作为参考图，文本节点连线过来作为提示词；选中后在右侧输入并生成。' }}</p>
              </div>
              <div class="config-foot">
                <div class="config-meta"><strong>{{ n.model || '未选择模型' }}</strong><span>{{ n.meta?.ratio || '1:1' }} · {{ n.meta?.kind === 'video' ? `${n.meta?.duration || 5}s` : `${n.meta?.count || 1} 张` }}</span></div>
                <button class="run-btn" :disabled="runningIds.has(n.id)" title="运行这个配置" @pointerdown.stop @click.stop="runConfig(n)">
                  <Loader2 v-if="runningIds.has(n.id)" :size="15" class="spin" /><Play v-else :size="14" fill="currentColor" />
                </button>
              </div>
            </template>

            <!-- 图片 -->
            <template v-else-if="n.type === 'image' || n.type === 'sketch'">
              <div class="media-body">
                <img v-if="srcOf(n)" :src="srcOf(n)" alt="" draggable="false" />
                <div v-else class="media-empty"><ImageIcon :size="26" /><span>空图片节点</span></div>
                <span class="node-badge">{{ nodeBadge(n) }}</span>
                <span v-if="n.meta?.ratio" class="node-dim">{{ n.meta.ratio }}</span>
                <div v-if="n.status === 'running'" class="node-loading"><Loader2 :size="20" class="spin" /><span>生成中…</span></div>
                <div class="node-hover-tools">
                  <button title="全屏预览" @pointerdown.stop @click.stop="openLightboxForNode(n)"><Maximize :size="13" /></button>
                  <button title="海报编辑" @pointerdown.stop @click.stop="openPoster(n)"><Type :size="13" /></button>
                  <button title="加入素材库" @pointerdown.stop @click.stop="addCanvasNodeToGallery(n)"><FolderPlus :size="13" /></button>
                  <button title="下载" @pointerdown.stop @click.stop="downloadCurrent(srcOf(n), 'wanxiang-' + n.id)"><Download :size="13" /></button>
                </div>
              </div>
            </template>

            <!-- 视频 -->
            <template v-else-if="n.type === 'video'">
              <div class="media-body video-body">
                <video v-if="srcOf(n)" :src="srcOf(n)" muted playsinline preload="metadata"></video>
                <div v-else class="media-empty"><Film :size="26" /><span>空视频节点</span></div>
                <span class="node-badge">{{ nodeBadge(n) }}</span>
                <span v-if="n.meta?.duration" class="node-dim">{{ n.meta.duration }}s · {{ n.meta?.ratio || '16:9' }}</span>
                <button class="play-hit" title="打开预览" @pointerdown.stop @click.stop="openLightboxForNode(n)"><Play :size="22" fill="currentColor" /></button>
                <div class="node-hover-tools">
                  <button title="取尾帧续拍" @pointerdown.stop @click.stop="grabLastFrame(n)"><Camera :size="13" /></button>
                  <button title="加入素材库" @pointerdown.stop @click.stop="addCanvasNodeToGallery(n)"><FolderPlus :size="13" /></button>
                  <button title="下载" @pointerdown.stop @click.stop="downloadCurrent(srcOf(n), 'wanxiang-' + n.id)"><Download :size="13" /></button>
                </div>
              </div>
            </template>

            <!-- 分镜 -->
            <template v-else-if="n.type === 'storyboard'">
              <div class="node-head"><span class="nh-dot story"></span><span class="nh-label">分镜节点</span><span class="nh-kind">{{ (n.meta?.shots || []).length }} SHOTS</span></div>
              <div class="story-body">
                <div v-for="(s, i) in (n.meta?.shots || []).slice(0, 3)" :key="s.id || i" class="story-shot">
                  <span class="shot-index">{{ String(i + 1).padStart(2, '0') }}</span>
                  <p>{{ s.prompt }}</p>
                  <em>{{ s.duration }}s</em>
                </div>
                <div v-if="(n.meta?.shots || []).length > 3" class="story-more">还有 {{ n.meta.shots.length - 3 }} 个镜头…</div>
              </div>
              <div class="node-foot"><span>双击编辑分镜并批量生成</span><Clapperboard :size="14" /></div>
            </template>

            <!-- 导演台 -->
            <template v-else-if="n.type === 'stage'">
              <div class="stage-preview">
                <div class="sp-sky"></div><div class="sp-floor"></div>
                <div class="sp-figure f1"></div><div class="sp-figure f2"></div>
                <div class="sp-sun"></div>
                <span class="node-badge">3D 导演台</span>
                <div class="stage-overlay"><span><Camera :size="13" /> 机位 1</span><span>30 fps</span></div>
              </div>
              <div class="node-foot"><span>双击打开导演台，摆放角色与机位</span><Box :size="14" /></div>
            </template>

            <!-- 文件 -->
            <template v-else>
              <div class="file-body">
                <div class="file-ico"><FileText :size="24" /></div>
                <strong>{{ n.meta?.name || n.title }}</strong>
                <span>{{ n.meta?.mime || '文件' }} · {{ Math.max(1, Math.round((n.meta?.size || 0) / 1024)) }} KB</span>
              </div>
            </template>

            <span v-if="n.meta?.locked" class="lock-badge"><Lock :size="10" /></span>
          </div>
        </div>

        <!-- 框选 -->
        <div v-if="marquee" class="marquee" :style="{ left: Math.min(marquee.x0, marquee.x1) + 'px', top: Math.min(marquee.y0, marquee.y1) + 'px', width: Math.abs(marquee.x1 - marquee.x0) + 'px', height: Math.abs(marquee.y1 - marquee.y0) + 'px' }"></div>

        <!-- 空画布 -->
        <div v-if="!nodes.length" class="canvas-empty" @pointerdown.stop>
          <div class="ce-icon"><Sparkles :size="24" /></div>
          <h2>从一个想法开始</h2>
          <p>添加文本、图片与生成配置节点，从空白画布开始搭建属于你的创作流。</p>
          <div class="ce-cards">
            <button @click="addTextNode"><Type :size="17" /><strong>文本节点</strong><span>写下提示词或创意</span></button>
            <button @click="openImagePicker"><ImageIcon :size="17" /><strong>添加图片</strong><span>从素材库或本地上传</span></button>
            <button @click="addConfigNode('image')"><Settings2 :size="17" /><strong>生成配置</strong><span>连接输入并运行出图</span></button>
            <button @click="addConfigNode('video')"><Film :size="17" /><strong>视频配置</strong><span>生成镜头片段</span></button>
            <button @click="addStoryboardNode"><Clapperboard :size="17" /><strong>分镜节点</strong><span>一列镜头一次生成</span></button>
            <button @click="openDirector()"><Box :size="17" /><strong>3D 导演台</strong><span>摆放角色与机位</span></button>
          </div>
        </div>
      </div>

      <!-- 顶部操作（画布外浮层） -->
      <div class="cv-top-actions">
        <button class="float-btn" title="撤销 (Ctrl/⌘+Z)" :disabled="!canUndo" @click="undo"><Undo2 :size="15" /></button>
        <button class="float-btn" title="重做 (Ctrl/⌘+Shift+Z)" :disabled="!canRedo" @click="redo"><Redo2 :size="15" /></button>
        <div class="float-sep"></div>
        <button class="float-btn" title="适应全部内容 (F)" @click="fitView"><Maximize :size="15" /></button>
        <button class="float-btn" :class="{ active: showMini }" title="缩略图 (M)" @click="showMini = !showMini"><MapIcon :size="15" /></button>
        <button class="float-btn" :class="{ active: inspectorOpen && !!selectedNode }" title="节点属性" @click="inspectorOpen = !inspectorOpen"><PanelRightOpen v-if="!inspectorOpen" :size="15" /><PanelRightClose v-else :size="15" /></button>
        <button class="float-btn" title="清空画布" :disabled="!nodes.length" @click="clearCanvas"><Trash2 :size="15" /></button>
      </div>

      <!-- 缩略图 -->
      <Transition name="fade">
        <div v-if="showMini" class="minimap" @click="miniClick">
          <div class="mini-head"><span><MapIcon :size="11" /> 缩略图</span><span>{{ nodes.length }} 节点</span></div>
          <div class="mini-canvas">
            <div v-for="r in minimap.rects" :key="r.id" class="mini-node" :class="[r.type, { sel: r.selected }]" :style="{ left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }"></div>
            <div v-if="minimap.view" class="mini-view" :style="{ left: minimap.view.x + 'px', top: minimap.view.y + 'px', width: minimap.view.w + 'px', height: minimap.view.h + 'px' }"></div>
          </div>
        </div>
      </Transition>

      <!-- 缩放 -->
      <div class="zoom-bar">
        <button @click="zoomBy(0.9)" title="缩小"><Minus :size="14" /></button>
        <input type="range" min="20" max="220" :value="Math.round(zoom * 100)" @input="zoomAt($event.target.value / (zoom * 100), stageW / 2, stageH / 2)" />
        <span>{{ Math.round(zoom * 100) }}%</span>
        <button @click="zoomBy(1.1)" title="放大"><Plus :size="14" /></button>
      </div>

      <!-- 底部工具栏 -->
      <div class="dock">
        <button class="dock-btn" :class="{ active: tool === 'select' }" title="选择 / 移动节点 (V)" @click="tool = 'select'"><MousePointer2 :size="17" /></button>
        <button class="dock-btn" :class="{ active: tool === 'pan' }" title="拖动画布 (H / 空格 + 拖动)" @click="tool = 'pan'"><Hand :size="17" /></button>
        <div class="dock-sep"></div>
        <button class="dock-btn" title="添加图片（素材库 / 上传）" @click="openImagePicker"><ImagePlus :size="17" /></button>
        <button class="dock-btn" title="添加文本节点" @click="addTextNode"><Type :size="17" /></button>
        <button class="dock-btn" title="添加生成配置（图像）" @click="addConfigNode('image')"><Settings2 :size="17" /></button>
        <button class="dock-btn" title="添加视频（历史 / 上传）" @click="openVideoPicker"><Video :size="17" /></button>
        <button class="dock-btn" title="添加视频配置" @click="addConfigNode('video')"><Film :size="17" /></button>
        <button class="dock-btn" title="添加文件节点" @click="triggerFileUpload"><FileUp :size="17" /></button>
        <button class="dock-btn" title="手绘画板" @click="openSketch()"><PencilRuler :size="17" /></button>
        <button class="dock-btn" title="添加分镜节点" @click="addStoryboardNode"><Clapperboard :size="17" /></button>
        <button class="dock-btn" title="3D 导演台" @click="openDirector()"><Box :size="17" /></button>
        <div class="dock-sep"></div>
        <button class="dock-btn" title="提示词模板库" @click="state.ui.templateDrawer = true"><LayoutTemplate :size="17" /></button>
        <button class="dock-btn danger" title="删除选中 (Delete)" :disabled="!selectedNodes.length && !selectedEdgeId" @click="deleteSelected"><Trash2 :size="17" /></button>
        <button class="dock-btn" title="快捷键 (?)" @click="state.ui.shortcutHelp = true"><MoreHorizontal :size="17" /></button>
      </div>

      <!-- 右侧属性 -->
      <Transition name="slide">
        <aside v-if="selectedNode && inspectorOpen" class="inspector" @pointerdown.stop>
          <div class="insp-head">
            <div><span class="insp-type">{{ nodeTypeName(selectedNode) }}</span><span class="insp-id">{{ selectedNode.model || selectedNode.type }}</span></div>
            <button class="icon-btn" @click="inspectorOpen = false"><X :size="15" /></button>
          </div>
          <div class="insp-body">
            <div class="form-row"><label>节点标题</label><input v-model="selectedNode.title" class="input" @change="touch" /></div>

            <template v-if="selectedNode.type === 'text'">
              <div class="form-row"><label>文本内容 <span class="muted">· 可作为提示词连接到配置节点</span></label><textarea v-model="selectedNode.text" class="textarea" rows="7" placeholder="输入文本内容…" @change="touch"></textarea></div>
              <div class="insp-tip"><Type :size="13" /><span>连接方式：从这个节点右侧的圆点拖到生成配置节点的任意位置。</span></div>
            </template>

            <template v-else-if="selectedNode.type === 'config'">
              <div class="form-row"><label>生成提示词</label><textarea :value="selectedNode.prompt" class="textarea" rows="4" placeholder="留空时会读取已连接文本节点的内容…" @input="promptOfSelected"></textarea></div>
              <div class="form-row"><label>模型</label><ModelPicker v-model="configChoice" :groups="configGroups" compact /></div>
              <div class="form-row"><label>{{ configKind === 'video' ? '画幅' : '尺寸比例' }}</label><div class="mini-chips"><button v-for="r in ratioOptionsFor(configKind)" :key="r" class="chip chip-soft" :class="{ active: (selectedNode.meta?.ratio || '1:1') === r }" @click="setRatio(r)">{{ r }}</button></div></div>
              <div class="form-row" v-if="configKind === 'image'"><label>生成数量</label><div class="mini-chips"><button v-for="n in 4" :key="n" class="chip chip-soft" :class="{ active: Number(selectedNode.meta?.count || 1) === n }" @click="selectedNode.meta = { ...selectedNode.meta, count: n }; touch()">{{ n }} 张</button></div></div>
              <div class="form-row" v-else><label>时长</label><div class="mini-chips"><button v-for="s in [5, 8, 10, 15]" :key="s" class="chip chip-soft" :class="{ active: Number(selectedNode.meta?.duration || 5) === s }" @click="selectedNode.meta = { ...selectedNode.meta, duration: s }; touch()">{{ s }} 秒</button></div></div>
              <div class="insp-info-row"><span>已连接输入</span><strong>{{ connectedCount(selectedNode) }} 个节点</strong></div>
              <button class="btn btn-dark btn-lg" style="width: 100%" :disabled="runningIds.has(selectedNode.id)" @click="runConfig(selectedNode)"><Loader2 v-if="runningIds.has(selectedNode.id)" :size="15" class="spin" /><Play v-else :size="15" fill="currentColor" /> {{ runningIds.has(selectedNode.id) ? '正在生成…' : '运行这个配置' }}</button>
              <div v-if="selectedNode.meta?.error" class="insp-error"><AlertCircle :size="14" /><span>{{ selectedNode.meta.error }}</span></div>
            </template>

            <template v-else-if="selectedNode.type === 'image' || selectedNode.type === 'sketch'">
              <div class="insp-preview" @click="openLightboxForNode(selectedNode)"><img :src="srcOf(selectedNode)" alt="" /></div>
              <div class="form-row"><label>提示词</label><textarea v-model="selectedNode.meta.prompt" class="textarea" rows="3" @change="touch"></textarea></div>
              <div class="insp-btn-grid">
                <button class="btn btn-sm" @click="openPoster(selectedNode)"><Type :size="13" /> 海报编辑</button>
                <button class="btn btn-sm" @click="addCanvasNodeToGallery(selectedNode)"><FolderPlus :size="13" /> 加入素材库</button>
                <button class="btn btn-sm" @click="setNodeAsReference(selectedNode)"><ImageIcon :size="13" /> 设为参考图</button>
                <button class="btn btn-sm" @click="downloadCurrent(srcOf(selectedNode), 'wanxiang-' + selectedNode.id)"><Download :size="13" /> 下载原图</button>
              </div>
            </template>

            <template v-else-if="selectedNode.type === 'video'">
              <div class="insp-preview video" @click="openLightboxForNode(selectedNode)"><video :src="srcOf(selectedNode)" muted preload="metadata"></video><span><Play :size="20" fill="currentColor" /></span></div>
              <div class="form-row"><label>提示词</label><textarea v-model="selectedNode.meta.prompt" class="textarea" rows="3" @change="touch"></textarea></div>
              <div class="insp-btn-grid">
                <button class="btn btn-sm" @click="grabLastFrame(selectedNode)"><Camera :size="13" /> 取尾帧续拍</button>
                <button class="btn btn-sm" @click="addCanvasNodeToGallery(selectedNode)"><FolderPlus :size="13" /> 加入素材库</button>
                <button class="btn btn-sm" @click="downloadCurrent(srcOf(selectedNode), 'wanxiang-' + selectedNode.id)"><Download :size="13" /> 下载视频</button>
                <button class="btn btn-sm" @click="openLightboxForNode(selectedNode)"><Maximize :size="13" /> 全屏播放</button>
              </div>
            </template>

            <template v-else-if="selectedNode.type === 'storyboard'">
              <p class="insp-desc">{{ (selectedNode.meta?.shots || []).length }} 个镜头 · 每镜独立生成或接上一镜尾帧，成品是普通视频节点。</p>
              <button class="btn btn-dark btn-lg" style="width: 100%" @click="dialog = { type: 'storyboard', node: selectedNode }"><Clapperboard :size="15" /> 编辑分镜并生成</button>
            </template>

            <template v-else-if="selectedNode.type === 'stage'">
              <p class="insp-desc">导演台保存了角色、机位、天空与地面设置。打开后可重新摆位并导出画面为图片节点。</p>
              <button class="btn btn-dark btn-lg" style="width: 100%" @click="openDirector(selectedNode)"><Box :size="15" /> 打开 3D 导演台</button>
            </template>

            <template v-else>
              <div class="insp-info-row"><span>文件名</span><strong>{{ selectedNode.meta?.name || '—' }}</strong></div>
              <div class="insp-info-row"><span>大小</span><strong>{{ Math.max(1, Math.round((selectedNode.meta?.size || 0) / 1024)) }} KB</strong></div>
              <div v-if="selectedNode.meta?.text" class="file-text-preview">{{ selectedNode.meta.text.slice(0, 900) }}</div>
            </template>
          </div>
          <div class="insp-actions">
            <button class="btn btn-sm" @click="duplicateSelected"><Copy :size="13" /> 创建副本</button>
            <button class="btn btn-sm" @click="toggleLock"><Lock v-if="!selectedNode.meta?.locked" :size="13" /><Unlock v-else :size="13" /> {{ selectedNode.meta?.locked ? '解锁' : '锁定' }}</button>
            <button class="btn btn-sm void-btn" @click="deleteSelected"><Trash2 :size="13" /> 删除</button>
          </div>
        </aside>
      </Transition>

      <!-- 多选提示 -->
      <div v-if="selectedIds.size > 1" class="multi-bar">
        <span>已选 {{ selectedIds.size }} 个节点</span>
        <button v-if="selectedVideoCount >= 2" class="compose-action" :disabled="composing" @click="composeSelected"><Loader2 v-if="composing" :size="13" class="spin" /><Scissors v-else :size="13" /> {{ composing ? '拼接中…' : `拼接这 ${selectedVideoCount} 段` }}</button>
        <button @click="layerSelected('front')"><ArrowUpToLine :size="13" /> 置顶</button>
        <button @click="layerSelected('back')"><ArrowDownToLine :size="13" /> 置底</button>
        <button @click="duplicateSelected"><Copy :size="13" /> 副本</button>
        <button class="danger" @click="deleteSelected"><Trash2 :size="13" /> 删除</button>
      </div>

      <!-- 右键菜单 -->
      <Transition name="fade">
        <div v-if="contextMenu" class="node-menu" :style="menuStyle" @pointerdown.stop>
          <template v-if="nodes.find(n => n.id === contextMenu.nodeId)?.type === 'config'">
            <button @click="menuAction('run')"><Play :size="14" /> 运行生成</button>
          </template>
          <template v-else-if="nodes.find(n => n.id === contextMenu.nodeId)?.type === 'image'">
            <button @click="menuAction('poster')"><Type :size="14" /> 海报编辑</button>
            <button @click="menuAction('gallery')"><FolderPlus :size="14" /> 加入素材库</button>
            <button @click="menuAction('download')"><Download :size="14" /> 下载</button>
          </template>
          <template v-else-if="nodes.find(n => n.id === contextMenu.nodeId)?.type === 'video'">
            <button @click="menuAction('gallery')"><FolderPlus :size="14" /> 加入素材库</button>
            <button @click="menuAction('download')"><Download :size="14" /> 下载</button>
          </template>
          <template v-else-if="nodes.find(n => n.id === contextMenu.nodeId)?.type === 'storyboard'">
            <button @click="menuAction('editStoryboard')"><Clapperboard :size="14" /> 编辑分镜</button>
          </template>
          <template v-else-if="nodes.find(n => n.id === contextMenu.nodeId)?.type === 'stage'">
            <button @click="menuAction('openStage')"><Box :size="14" /> 打开导演台</button>
          </template>
          <div class="menu-sep"></div>
          <button @click="menuAction('duplicate')"><Copy :size="14" /> 创建副本</button>
          <button @click="menuAction('front')"><ArrowUpToLine :size="14" /> 置顶</button>
          <button @click="menuAction('back')"><ArrowDownToLine :size="14" /> 置底</button>
          <button @click="menuAction('lock')"><Lock :size="14" /> {{ nodes.find(n => n.id === contextMenu.nodeId)?.meta?.locked ? '解锁' : '锁定' }}</button>
          <div class="menu-sep"></div>
          <button class="danger" @click="menuAction('delete')"><Trash2 :size="14" /> 删除</button>
        </div>
      </Transition>

      <input ref="imageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden @change="onImageFile" />
      <input ref="videoInput" type="file" accept="video/mp4,video/webm,video/quicktime" hidden @change="onVideoFile" />
      <input ref="fileInput" type="file" hidden @change="onAnyFile" />

      <CanvasDialogs v-if="dialog" :dialog="dialog" :canvas="canvas" @close="dialog = null" @add-node="addFromDialog" @update-node="updateNodeFromDialog" />
    </template>
  </div>
</template>

<style scoped>
.canvas-view { height: 100%; position: relative; overflow: hidden; background: #fbfaf8; }
.cv-stage { position: absolute; inset: 0; overflow: hidden; background-color: #fbfaf8; background-image: radial-gradient(circle, #ded8cf 1px, transparent 1.2px); cursor: default; touch-action: none; }
.cv-stage.grabbing { cursor: grab; }
.cv-stage.marquee { cursor: crosshair; }
.cv-grid { position: absolute; inset: 0; pointer-events: none; background-image: radial-gradient(circle, #d9d3ca 1px, transparent 1.2px); }
.world { position: absolute; left: 0; top: 0; transform-origin: 0 0; width: 0; height: 0; }
.edge-svg { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.edge-line { fill: none; stroke: #b7b0a6; stroke-width: 1.7; transition: stroke .15s; }
.edge-line.selected { stroke: var(--accent); stroke-width: 2.2; }
.edge-hit { fill: none; stroke: transparent; stroke-width: 14; pointer-events: stroke; cursor: pointer; }
.edge-temp { fill: none; stroke: var(--accent); stroke-width: 1.8; stroke-dasharray: 5 5; pointer-events: none; }

.node { position: absolute; background: #fff; border: 1px solid #e7e2da; border-radius: 15px; box-shadow: 0 2px 5px rgba(30,24,16,.05), 0 8px 24px rgba(30,24,16,.06); user-select: none; cursor: grab; transition: box-shadow .16s, border-color .16s; display: flex; flex-direction: column; overflow: visible; }
.node:active { cursor: grabbing; }
.node:hover { box-shadow: 0 4px 10px rgba(30,24,16,.07), 0 14px 34px rgba(30,24,16,.1); }
.node.selected { border-color: #ff8f65; box-shadow: 0 0 0 3px rgba(255,106,61,.13), 0 10px 30px rgba(30,24,16,.1); }
.node.locked { border-color: #cfc8be; }
.node.running { border-color: #ffab8d; }
.node.error { border-color: #efb2b4; }
.node-head { display: flex; align-items: center; gap: 6px; padding: 10px 12px 7px; flex-shrink: 0; }
.nh-dot { width: 7px; height: 7px; border-radius: 50%; background: #c9c2b8; flex-shrink: 0; }
.nh-dot.text { background: #d0a54a; } .nh-dot.config { background: var(--accent); } .nh-dot.story { background: #6c8fd6; }
.nh-label { font-size: 11px; font-weight: 700; color: var(--muted); letter-spacing: .01em; }
.nh-kind { margin-left: auto; font-size: 8.5px; color: var(--muted-2); letter-spacing: .07em; font-weight: 600; }
.node-foot { display: flex; align-items: center; justify-content: space-between; padding: 7px 12px 9px; font-size: 9.5px; color: var(--muted-2); border-top: 1px solid #f5f2ee; margin-top: auto; flex-shrink: 0; }
.port { position: absolute; width: 13px; height: 13px; border-radius: 50%; background: #fff; border: 2px solid #c9c2b8; z-index: 4; transition: .15s; }
.port:hover { border-color: var(--accent); background: #fff3ed; transform: translateY(-50%) scale(1.25); }
.port-in { left: -7px; top: 50%; transform: translateY(-50%); }
.port-out { right: -7px; top: 50%; transform: translateY(-50%); cursor: crosshair; background: #d8d2c8; border-color: #fff; box-shadow: 0 0 0 1.5px #c9c2b8; }
.port-out:hover { transform: translateY(-50%) scale(1.3); background: var(--accent); box-shadow: 0 0 0 2px #ffd2c0; }
.lock-badge { position: absolute; right: -6px; top: -6px; width: 19px; height: 19px; border-radius: 50%; background: #6d665e; color: #fff; display: grid; place-items: center; box-shadow: 0 2px 5px rgba(0,0,0,.2); z-index: 5; }

.text-body { padding: 2px 13px 10px; font-size: 12.5px; line-height: 1.65; color: var(--ink-2); flex: 1; overflow: hidden; white-space: pre-wrap; word-break: break-word; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; }
.node-text { background: #fffdf9; }
.placeholder-text { color: var(--muted-2); font-style: italic; }
.config-body { padding: 0 13px 8px; flex: 1; overflow: hidden; }
.linked-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 9.5px; font-weight: 600; color: #6f685f; background: #f4f1ec; border-radius: 99px; padding: 3px 8px; margin-bottom: 7px; }
.linked-pill span { width: 5px; height: 5px; border-radius: 50%; background: #9f978d; }
.config-hint, .config-error { margin: 0; font-size: 11px; line-height: 1.55; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
.config-error { color: #b33d41; }
.config-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; border-top: 1px solid #f5f2ee; padding: 8px 10px 9px 13px; flex-shrink: 0; }
.config-meta { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.config-meta strong { font-size: 10.5px; font-weight: 600; color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.config-meta span { font-size: 9px; color: var(--muted-2); margin-top: 1px; }
.run-btn { width: 30px; height: 30px; border-radius: 9px; background: var(--ink); color: #fff; display: grid; place-items: center; flex-shrink: 0; box-shadow: 0 3px 8px rgba(20,18,15,.2); transition: .15s; }
.run-btn:hover:not(:disabled) { background: var(--accent); transform: translateY(-1px); }
.run-btn:disabled { opacity: .7; }
.media-body { position: relative; flex: 1; overflow: hidden; border-radius: 14px; background: #f1ede7; min-height: 0; }
.media-body img, .media-body video { width: 100%; height: 100%; object-fit: cover; pointer-events: none; display: block; }
.media-empty { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; color: var(--muted-2); font-size: 11px; }
.node-badge { position: absolute; left: 9px; top: 9px; background: rgba(17,15,13,.55); color: #fff; backdrop-filter: blur(7px); border-radius: 6px; padding: 2px 6px; font-size: 9px; font-weight: 600; line-height: 1.55; pointer-events: none; }
.node-dim { position: absolute; right: 9px; top: 9px; background: rgba(255,255,255,.86); color: #4a443d; backdrop-filter: blur(7px); border-radius: 5px; padding: 1px 5px; font-size: 8.5px; font-weight: 600; pointer-events: none; }
.node-loading { position: absolute; inset: 0; background: rgba(255,252,248,.75); backdrop-filter: blur(2px); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; color: #9b6a51; font-size: 11px; z-index: 3; }
.node-hover-tools { position: absolute; right: 8px; bottom: 8px; display: flex; gap: 4px; opacity: 0; transform: translateY(4px); transition: .18s; z-index: 6; }
.node:hover .node-hover-tools, .node.selected .node-hover-tools { opacity: 1; transform: translateY(0); }
.node-hover-tools button { width: 27px; height: 27px; border-radius: 8px; background: rgba(255,255,255,.94); color: var(--ink); display: grid; place-items: center; box-shadow: 0 2px 8px rgba(0,0,0,.18); }
.play-hit { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 44px; height: 44px; border-radius: 50%; background: rgba(255,255,255,.9); color: #171614; display: grid; place-items: center; padding-left: 3px; box-shadow: 0 5px 18px rgba(0,0,0,.25); z-index: 4; }
.story-body { padding: 0 12px 8px; flex: 1; overflow: hidden; display: flex; flex-direction: column; gap: 5px; }
.story-shot { display: flex; align-items: flex-start; gap: 7px; background: #f9f7f4; border: 1px solid #f1ede7; border-radius: 8px; padding: 6px 8px; }
.shot-index { font-size: 9px; font-weight: 800; color: var(--accent-deep); background: #ffece2; border-radius: 4px; padding: 1px 4px; flex-shrink: 0; margin-top: 1px; }
.story-shot p { margin: 0; flex: 1; font-size: 10px; line-height: 1.45; color: var(--ink-2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.story-shot em { font-style: normal; font-size: 9px; color: var(--muted-2); flex-shrink: 0; }
.story-more { font-size: 9.5px; color: var(--muted-2); padding-left: 4px; }
.stage-preview { position: relative; flex: 1; overflow: hidden; border-radius: 14px; background: linear-gradient(180deg, #b7c6e2 0%, #e7d2c1 55%, #b79f86 56%, #927b66 100%); }
.sp-sky { position: absolute; inset: 0 0 44% 0; background: linear-gradient(180deg, rgba(255,255,255,.25), transparent); }
.sp-floor { position: absolute; left: -10%; right: -10%; bottom: 0; height: 44%; background: repeating-linear-gradient(90deg, transparent 0 28px, rgba(60,42,28,.14) 29px 30px), linear-gradient(180deg, #b79f86, #8a725d); transform: perspective(180px) rotateX(35deg); transform-origin: top center; }
.sp-sun { position: absolute; right: 18%; top: 15%; width: 34px; height: 34px; border-radius: 50%; background: #ffe5b8; box-shadow: 0 0 28px rgba(255,223,170,.8); }
.sp-figure { position: absolute; bottom: 25%; width: 26px; height: 74px; background: #3f3b3c; border-radius: 40% 40% 30% 30%; box-shadow: inset 0 -12px 0 #6d6669; }
.sp-figure::before { content: ''; position: absolute; left: 50%; top: -22px; transform: translateX(-50%); width: 25px; height: 25px; border-radius: 50%; background: #5b5558; }
.sp-figure.f1 { left: 38%; } .sp-figure.f2 { left: 60%; bottom: 22%; transform: scale(.86); opacity: .75; }
.stage-overlay { position: absolute; left: 9px; right: 9px; bottom: 8px; display: flex; justify-content: space-between; color: rgba(255,255,255,.86); font-size: 9px; text-shadow: 0 1px 4px rgba(0,0,0,.3); }
.stage-overlay span { display: inline-flex; align-items: center; gap: 3px; }
.file-body { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 10px; text-align: center; }
.file-ico { width: 46px; height: 46px; border-radius: 13px; background: #f5f1eb; color: var(--muted); display: grid; place-items: center; }
.file-body strong { font-size: 12px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-body span { font-size: 10px; color: var(--muted-2); }

.cv-top { position: absolute; left: 16px; top: 14px; display: flex; align-items: center; gap: 9px; z-index: 20; pointer-events: none; }
.cv-top > * { pointer-events: auto; }
.cv-project-wrap { position: relative; }
.project-btn { height: 34px; display: inline-flex; align-items: center; gap: 6px; padding: 0 11px; background: #fff; border: 1px solid var(--line); border-radius: 10px; font-size: 11.5px; font-weight: 600; color: var(--ink-2); box-shadow: var(--shadow-sm); }
.project-btn:hover { background: #fbfaf8; }
.project-menu { position: absolute; left: 0; top: 40px; width: 280px; background: #fff; border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow-lg); padding: 7px; z-index: 30; }
.pm-head { font-size: 10px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .05em; padding: 5px 8px 6px; display: flex; justify-content: space-between; }
.pm-list { max-height: 250px; overflow-y: auto; }
.pm-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 7px 8px; border-radius: 9px; text-align: left; color: var(--ink-2); }
.pm-item:hover { background: #f8f6f2; }
.pm-item.active { background: #fff3ec; color: var(--accent-deep); }
.pm-item > div { min-width: 0; display: flex; flex-direction: column; }
.pm-item strong { font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pm-item small { font-size: 10px; color: var(--muted-2); margin-top: 1px; }
.pm-del { width: 24px; height: 24px; border-radius: 6px; display: grid; place-items: center; color: var(--muted-2); }
.pm-del:hover { background: #fdecec; color: var(--red); }
.pm-new { width: 100%; display: flex; align-items: center; gap: 6px; padding: 8px; margin-top: 4px; border-top: 1px solid var(--line); font-size: 12px; color: var(--ink-2); font-weight: 500; }
.pm-new:hover { color: var(--accent-deep); }
.canvas-title { max-width: 320px; font-size: 14px; font-weight: 800; letter-spacing: -.01em; background: rgba(251,250,248,.75); border-radius: 8px; padding: 5px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; backdrop-filter: blur(6px); }
.title-input { width: 260px; height: 31px; padding: 0 9px; border: 1px solid #ffb69e; border-radius: 8px; background: #fff; font-size: 14px; font-weight: 700; outline: none; box-shadow: 0 0 0 3px rgba(255,106,61,.1); }
.saved-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--muted); background: rgba(251,250,248,.8); border-radius: 99px; padding: 4px 9px; backdrop-filter: blur(6px); }
.saved-dot { width: 5px; height: 5px; border-radius: 50%; background: #20ad5a; }

.cv-top-actions { position: absolute; right: 16px; top: 14px; display: flex; align-items: center; gap: 4px; z-index: 20; background: #fff; border: 1px solid var(--line); border-radius: 11px; padding: 4px; box-shadow: var(--shadow-sm); }
.float-btn { width: 29px; height: 29px; border-radius: 8px; display: grid; place-items: center; color: var(--ink-2); transition: .15s; }
.float-btn:hover:not(:disabled) { background: #f5f2ee; color: var(--ink); }
.float-btn.active { background: #171614; color: #fff; }
.float-btn:disabled { opacity: .32; }
.float-sep { width: 1px; height: 18px; background: var(--line); margin: 0 3px; }

.minimap { position: absolute; left: 16px; bottom: 86px; width: 184px; background: #fff; border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); padding: 7px; z-index: 20; }
.mini-head { display: flex; justify-content: space-between; align-items: center; font-size: 9px; color: var(--muted-2); padding: 1px 3px 5px; }
.mini-head span:first-child { display: inline-flex; align-items: center; gap: 3px; }
.mini-canvas { position: relative; width: 168px; height: 104px; background: #f8f6f2; border-radius: 7px; overflow: hidden; cursor: pointer; }
.mini-node { position: absolute; border-radius: 2px; background: #d7d0c6; border: .5px solid #c8c0b5; }
.mini-node.config { background: #ffc7ae; border-color: #ffb293; } .mini-node.image { background: #b8c0cb; border-color: #a6b0bc; } .mini-node.video { background: #aeccd6; border-color: #98bdc9; } .mini-node.text { background: #e4d6b7; border-color: #d9c9a5; } .mini-node.sel { background: var(--accent); border-color: var(--accent); }
.mini-view { position: absolute; border: 1.5px solid #4e86ff; background: rgba(78,134,255,.08); border-radius: 2px; pointer-events: none; }
.zoom-bar { position: absolute; left: 16px; bottom: 42px; height: 32px; display: flex; align-items: center; gap: 5px; background: #fff; border: 1px solid var(--line); border-radius: 10px; padding: 0 6px; box-shadow: var(--shadow-sm); z-index: 20; }
.zoom-bar button { width: 23px; height: 23px; display: grid; place-items: center; border-radius: 6px; color: var(--ink-2); }
.zoom-bar button:hover { background: #f5f2ee; }
.zoom-bar input[type=range] { width: 80px; accent-color: #1b1a18; height: 4px; cursor: pointer; }
.zoom-bar span { font-size: 10px; color: var(--ink-2); min-width: 32px; text-align: right; font-variant-numeric: tabular-nums; }

.dock { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; align-items: center; gap: 2px; background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 5px 7px; box-shadow: 0 8px 30px rgba(30,24,16,.13); z-index: 25; max-width: calc(100vw - 300px); overflow-x: auto; scrollbar-width: none; }
.dock::-webkit-scrollbar { display: none; }
.dock-btn { width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center; color: var(--ink-2); flex-shrink: 0; transition: .15s; }
.dock-btn:hover:not(:disabled) { background: #f5f2ee; color: var(--ink); }
.dock-btn.active { background: #171614; color: #fff; }
.dock-btn.danger:hover:not(:disabled) { background: #fdeeee; color: var(--red); }
.dock-btn:disabled { opacity: .3; }
.dock-sep { width: 1px; height: 20px; background: var(--line); margin: 0 4px; flex-shrink: 0; }

.inspector { position: absolute; right: 14px; top: 64px; bottom: 72px; width: 286px; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-lg); z-index: 30; display: flex; flex-direction: column; overflow: hidden; }
.insp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 11px 12px 9px 14px; border-bottom: 1px solid #f2efea; flex-shrink: 0; }
.insp-head > div { display: flex; align-items: center; gap: 6px; min-width: 0; }
.insp-type { font-size: 12.5px; font-weight: 800; }
.insp-id { font-size: 9.5px; color: var(--muted-2); background: #f7f5f1; border-radius: 5px; padding: 2px 6px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.insp-body { flex: 1; overflow-y: auto; padding: 12px 13px 6px; }
.insp-body .form-row { margin-bottom: 10px; }
.insp-body .form-row label { font-size: 10.5px; }
.insp-body .input, .insp-body .textarea { font-size: 12px; border-radius: 9px; padding: 8px 9px; }
.form-row label { display: flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600; color: var(--ink-2); margin-bottom: 5px; }
.mini-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.mini-chips .chip { height: 25px; padding: 0 7px; font-size: 10px; border-radius: 7px; }
.insp-tip { display: flex; gap: 6px; font-size: 10.5px; line-height: 1.55; color: #8c765e; background: #fbf7f1; border-radius: 9px; padding: 8px 9px; margin-bottom: 10px; }
.insp-tip svg { flex-shrink: 0; margin-top: 1px; }
.insp-info-row { display: flex; justify-content: space-between; gap: 10px; font-size: 11px; padding: 8px 0; border-top: 1px solid #f3f0eb; margin-bottom: 10px; }
.insp-info-row span { color: var(--muted-2); }
.insp-info-row strong { font-weight: 500; color: var(--ink-2); }
.insp-error { display: flex; gap: 6px; font-size: 11px; color: #b23a3f; background: #fdf0f0; border-radius: 9px; padding: 8px 9px; margin-top: 8px; line-height: 1.5; }
.insp-preview { border-radius: 11px; overflow: hidden; border: 1px solid var(--line); margin-bottom: 11px; background: #f2eee9; cursor: zoom-in; position: relative; }
.insp-preview img, .insp-preview video { width: 100%; max-height: 170px; object-fit: cover; display: block; }
.insp-preview.video > span { position: absolute; inset: 0; display: grid; place-items: center; background: rgba(0,0,0,.22); color: #fff; }
.insp-btn-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; margin-bottom: 8px; }
.insp-btn-grid .btn { height: 31px; font-size: 10.5px; padding: 0 7px; border-radius: 8px; justify-content: flex-start; }
.insp-desc { margin: 0 0 11px; font-size: 11.5px; line-height: 1.65; color: var(--muted); }
.file-text-preview { font-size: 10.5px; font-family: Consolas, monospace; background: #faf8f5; border: 1px solid #f0ece6; border-radius: 9px; padding: 9px; white-space: pre-wrap; max-height: 180px; overflow: auto; color: var(--muted); line-height: 1.6; }
.insp-actions { display: flex; align-items: center; gap: 5px; padding: 9px 12px; border-top: 1px solid var(--line); background: #fcfbf9; flex-shrink: 0; flex-wrap: wrap; }
.insp-actions .btn { height: 29px; padding: 0 7px; font-size: 10.5px; border-radius: 8px; gap: 4px; }
.void-btn { color: #c33d42; }
.void-btn:hover { background: #fdf0f0; border-color: #f1c9ca; }

.multi-bar { position: absolute; left: 50%; bottom: 74px; transform: translateX(-50%); display: flex; align-items: center; gap: 4px; background: #1c1a17; color: #fff; border-radius: 12px; padding: 6px 8px 6px 13px; box-shadow: 0 10px 30px rgba(0,0,0,.25); font-size: 11.5px; z-index: 26; }
.multi-bar span { margin-right: 6px; font-weight: 600; }
.multi-bar button { display: inline-flex; align-items: center; gap: 4px; height: 27px; padding: 0 8px; border-radius: 7px; font-size: 11px; color: rgba(255,255,255,.82); }
.multi-bar button:hover { background: rgba(255,255,255,.12); color: #fff; }
.multi-bar button.danger:hover { background: #8c2e32; }
.multi-bar button.compose-action { background: linear-gradient(135deg, #ff7a45, #ff5b35); color: #fff; font-weight: 600; padding: 0 10px; box-shadow: 0 3px 10px rgba(255,96,52,.3); }
.multi-bar button.compose-action:hover { background: linear-gradient(135deg, #ff8a55, #ff6a3d); }
.multi-bar button.compose-action:disabled { opacity: .65; }

.marquee { position: absolute; border: 1px solid var(--accent); background: rgba(255,106,61,.08); z-index: 15; pointer-events: none; border-radius: 2px; }
.node-menu { position: fixed; z-index: 450; width: 190px; background: #fff; border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-lg); padding: 6px; }
.node-menu button { width: 100%; display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 9px; border-radius: 8px; font-size: 12px; color: var(--ink-2); text-align: left; }
.node-menu button:hover { background: #f8f6f2; color: var(--ink); }
.node-menu button.danger { color: #c33c41; }
.node-menu button.danger:hover { background: #fdeeee; }
.menu-sep { height: 1px; background: var(--line); margin: 4px 0; }

.canvas-empty { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); text-align: center; max-width: 690px; width: calc(100% - 40px); padding: 20px; z-index: 10; }
.ce-icon { width: 52px; height: 52px; border-radius: 16px; background: linear-gradient(135deg, #fff1e6, #ffe1d0); color: var(--accent-deep); display: grid; place-items: center; margin: 0 auto 12px; box-shadow: 0 8px 22px rgba(255,106,61,.16); }
.canvas-empty h2 { margin: 0; font-size: 21px; font-weight: 800; letter-spacing: -.02em; }
.canvas-empty > p { margin: 7px auto 17px; font-size: 12.5px; color: var(--muted); line-height: 1.65; max-width: 460px; }
.ce-cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 9px; text-align: left; }
.ce-cards button { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 13px 12px; display: flex; flex-direction: column; gap: 4px; box-shadow: var(--shadow-sm); transition: .18s; color: var(--ink-2); }
.ce-cards button:hover { border-color: #ffb699; box-shadow: var(--shadow); transform: translateY(-2px); }
.ce-cards button svg { color: var(--accent-deep); margin-bottom: 3px; }
.ce-cards button strong { font-size: 12.5px; color: var(--ink); }
.ce-cards button span { font-size: 10.5px; color: var(--muted); line-height: 1.45; }
.ce-cards button.ce-example { background: #fff8f3; border-color: #ffe2d2; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }

@media (max-width: 1100px) {
  .inspector { width: 260px; }
  .dock { max-width: calc(100vw - 40px); bottom: 12px; }
  .minimap { bottom: 74px; }
  .zoom-bar { bottom: 72px; }
}
@media (max-width: 760px) {
  .inspector { width: min(280px, calc(100vw - 28px)); top: 56px; bottom: 78px; }
  .minimap { display: none; }
  .zoom-bar { bottom: 68px; left: 10px; }
  .zoom-bar input[type=range] { width: 50px; }
  .ce-cards { grid-template-columns: 1fr 1fr; }
  .cv-top-actions { top: 56px; right: 10px; }
  .saved-pill { display: none; }
  .canvas-title { max-width: 130px; font-size: 12px; }
  .cv-top { left: 10px; top: 10px; gap: 5px; flex-wrap: wrap; }
  .project-btn span { display: none; }
  .multi-bar { bottom: 66px; max-width: calc(100vw - 20px); overflow-x: auto; }
}
</style>
