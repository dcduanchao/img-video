<script setup>
import { computed, reactive, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import {
  X, Image as ImageIcon, Film, Upload, Check, Search, Play, Pause, Plus, Minus, Trash2, Camera,
  Box, RotateCcw, Download, Clapperboard, Loader2, ChevronLeft, ChevronRight, Eraser, Pencil,
  PaintBucket, Type, Layers, Settings2, Wand2, CircleDot, Save, Video, Copy, Square, SkipBack,
  SkipForward, Clock3, Sparkles, AlertCircle, RefreshCw, Maximize2, FolderOpen,
} from 'lucide-vue-next'
import {
  state, srcOf, uid, toast, registerAsset, storeDataUrl, uploadBlobToServer, runVideoGeneration,
  videoGroups, resolveChoice, findChannel,
} from '../store.js'
import ModelPicker from './ModelPicker.vue'

const props = defineProps({ dialog: { type: Object, required: true }, canvas: { type: Object, required: true } })
const emit = defineEmits(['close', 'add-node', 'update-node'])
const type = computed(() => props.dialog.type)

function close() { emit('close') }
function autoPos(w = 290, h = 230) {
  const n = props.canvas.nodes.length
  return { x: 120 + (n % 4) * 310, y: 120 + (n % 3) * 40 }
}

/* =========================================================
   素材选择器
   ========================================================= */
const pickTab = ref('gallery')
const pickKind = computed(() => type.value === 'videoPicker' ? 'video' : 'image')
const pickItems = computed(() => {
  const source = pickTab.value === 'gallery' ? state.gallery : state.history
  return source.filter((x) => pickKind.value === 'video' ? x.kind === 'video' : x.kind !== 'video')
})
const pickSelected = ref('')
const pickSearch = ref('')
const pickFiltered = computed(() => {
  const q = pickSearch.value.trim().toLowerCase()
  return pickItems.value.filter((x) => !q || `${x.prompt} ${x.model || ''}`.toLowerCase().includes(q))
})
const pickFile = ref(null)
const draggingFile = ref(false)
function pickItem(item) {
  pickSelected.value = item.id
}
function addPickedItem(item = null) {
  const it = item || pickItems.value.find((x) => x.id === pickSelected.value)
  if (!it) { toast('请先选择一件作品', 'info'); return }
  const isVideo = pickKind.value === 'video'
  emit('add-node', {
    type: isVideo ? 'video' : 'image', w: isVideo ? 320 : 280, h: isVideo ? 218 : 220, title: isVideo ? '历史视频' : (it.kind === 'video' ? '历史视频' : '历史图片'),
    src: it.src, assetId: it.assetId, status: 'done', model: it.model,
    meta: { prompt: it.prompt, ratio: it.ratio || (isVideo ? '16:9' : '1:1'), source: 'history', fromHistory: true, duration: it.duration },
    ...autoPos(),
  })
}
function addPickedFromCard(item) { pickSelected.value = item.id; addPickedItem(item) }
async function onPickFile(file) {
  if (!file) return
  try {
    if (pickKind.value === 'video') {
      if (!/^video\//.test(file.type)) { toast('请选择视频文件', 'error'); return }
      if (file.size > 80 * 1024 * 1024) { toast('视频不能超过 80MB', 'error'); return }
      toast('正在上传视频…', 'info', 3000)
      const up = await uploadBlobToServer(file, file.name)
      emit('add-node', { type: 'video', w: 320, h: 218, title: file.name, src: up.url, status: 'done', meta: { prompt: file.name, ratio: '16:9', source: 'upload' }, ...autoPos() })
      toast('视频已加入画布')
    } else {
      if (!/^image\//.test(file.type)) { toast('请选择图片文件', 'error'); return }
      if (file.size > 20 * 1024 * 1024) { toast('图片不能超过 20MB', 'error'); return }
      const assetId = await registerAsset(file, { name: file.name, mime: file.type })
      emit('add-node', { type: 'image', w: 290, h: 240, title: file.name, assetId, status: 'done', meta: { prompt: file.name, ratio: '4:3', source: 'upload' }, ...autoPos() })
      toast('图片已加入画布')
    }
  } catch (e) { toast(String(e.message || e), 'error') }
}
function pickLocalClick() { pickFile.value?.click() }

/* =========================================================
   手绘画板
   ========================================================= */
const sketchCanvas = ref(null)
const sketchColor = ref('#1c1a17')
const sketchSize = ref(5)
const sketchEraser = ref(false)
const sketchStrokes = ref([])
let sketching = false, currentStroke = null
const sketchColors = ['#1c1a17', '#ff6a3d', '#ffb24a', '#3d7bff', '#22a06b', '#8e5cd9', '#e5484d', '#ffffff']
const sketchSizes = [2, 5, 10, 18]
function initSketch() {
  nextTick(() => { drawSketch() })
}
function drawSketch() {
  const c = sketchCanvas.value; if (!c) return
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height)
  for (const s of sketchStrokes.value) {
    ctx.strokeStyle = s.eraser ? '#ffffff' : s.color
    ctx.lineWidth = s.size; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    ctx.beginPath()
    s.points.forEach((p, i) => i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y))
    ctx.stroke()
  }
}
function sketchPoint(e) {
  const c = sketchCanvas.value, r = c.getBoundingClientRect()
  return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) }
}
function sketchDown(e) {
  const p = sketchPoint(e)
  sketching = true
  currentStroke = { color: sketchColor.value, size: sketchSize.value, eraser: sketchEraser.value, points: [p] }
  sketchStrokes.value.push(currentStroke)
  drawSketch(); c2dLine(p, p, currentStroke)
}
function c2dLine(a, b, s) {
  const ctx = sketchCanvas.value.getContext('2d')
  ctx.strokeStyle = s.eraser ? '#ffffff' : s.color; ctx.lineWidth = s.size; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
}
function sketchMove(e) {
  if (!sketching || !currentStroke) return
  const p = sketchPoint(e), prev = currentStroke.points[currentStroke.points.length - 1]
  currentStroke.points.push(p); c2dLine(prev, p, currentStroke)
}
function sketchUp() { sketching = false; currentStroke = null }
function sketchUndo() { sketchStrokes.value.pop(); drawSketch() }
function sketchClear() { sketchStrokes.value = []; drawSketch() }
async function sketchConfirm() {
  if (!sketchStrokes.value.length) { toast('画板还是空的，先画几笔吧', 'info'); return }
  const dataUrl = sketchCanvas.value.toDataURL('image/png')
  const assetId = await storeDataUrl(dataUrl, { name: '手绘草图.png' })
  emit('add-node', { type: 'sketch', w: 300, h: 238, title: '手绘草图', assetId, status: 'done', meta: { prompt: '手绘草图', ratio: '16:9', source: 'sketch' }, ...autoPos() })
  toast('画板已加入画布')
}

/* =========================================================
   3D 导演台
   ========================================================= */
const dir = reactive({
  sky: '#aebfe0', sky2: '#f0d4c3', floorColor: '#a58d74', fog: 0.2, cameraView: false,
  camera: { name: '机位 1', x: 50, zoom: 1.05, height: 1.7 },
  actors: [],
})
const dirTime = ref(0), dirPlaying = ref(false), dirSelected = ref(''), dirSeconds = 5
const dirKeyframes = ref([])
const stagePresets = [
  { name: '黄昏', sky: '#aebfe0', sky2: '#f6c9b2', floorColor: '#a58d74' },
  { name: '暖阳', sky: '#f4d7b1', sky2: '#f8e8d2', floorColor: '#b79a7d' },
  { name: '冷调', sky: '#8fa6c9', sky2: '#d6dce8', floorColor: '#8f8b8a' },
  { name: '夜晚', sky: '#1e2237', sky2: '#4a4262', floorColor: '#3a3445' },
]
let dirTimer = null
function initDirector() {
  const saved = props.dialog.node?.meta?.director
  if (saved) {
    Object.assign(dir, JSON.parse(JSON.stringify(saved)))
    dir.cameraView = false
  } else {
    dir.sky = '#aebfe0'; dir.sky2 = '#f0d4c3'; dir.floorColor = '#a58d74'
    dir.camera = { name: '机位 1', x: 50, zoom: 1.05, height: 1.7 }
    dir.actors = [
      { id: uid('act'), name: '角色 1', x: 37, z: 18, scale: 1, color: '#dbc9b7', pose: 'stand', visible: true },
      { id: uid('act'), name: '角色 2', x: 64, z: 8, scale: 0.92, color: '#8a7d76', pose: 'walk', visible: true },
    ]
    dirSelected.value = dir.actors[0].id
    dirKeyframes.value = [{ t: 0, actors: dir.actors.map((a) => ({ id: a.id, x: a.x, z: a.z })) }]
  }
  if (!dirSelected.value && dir.actors.length) dirSelected.value = dir.actors[0].id
}
const selectedActor = computed(() => dir.actors.find((a) => a.id === dirSelected.value) || null)
const dirStyle = computed(() => ({
  background: `linear-gradient(180deg, ${dir.sky} 0%, ${dir.sky2} 57%, ${dir.floorColor} 58%, ${dir.floorColor} 100%)`,
  '--floor': dir.floorColor, '--sky': dir.sky, '--sky2': dir.sky2,
  filter: dir.cameraView ? 'contrast(1.04) saturate(1.04)' : 'none',
}))
function addActor() {
  const n = dir.actors.length + 1
  dir.actors.push({ id: uid('act'), name: `角色 ${n}`, x: 30 + (n * 13) % 45, z: 12, scale: 1, color: ['#dbc9b7', '#8a7d76', '#b4a594', '#d0b9a8'][n % 4], visible: true })
  dirSelected.value = dir.actors[dir.actors.length - 1].id
}
function removeActor(id) {
  dir.actors = dir.actors.filter((a) => a.id !== id)
  if (dirSelected.value === id) dirSelected.value = dir.actors[0]?.id || ''
}
function applyPreset(p) { dir.sky = p.sky; dir.sky2 = p.sky2; dir.floorColor = p.floorColor }
function startActorDrag(e, actor) {
  e.stopPropagation(); e.preventDefault()
  dirSelected.value = actor.id
  const stageEl = e.currentTarget.closest('.dir-viewport'); if (!stageEl) return
  const r = stageEl.getBoundingClientRect()
  const move = (ev) => {
    const nx = Math.max(4, Math.min(96, ((ev.clientX - r.left) / r.width) * 100))
    const nz = Math.max(0, Math.min(60, (1 - (ev.clientY - r.top) / r.height) * 70 - 8))
    actor.x = Math.round(nx); actor.z = Math.round(nz)
  }
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
}
function actorStyle(a) {
  const base = 0.66 + (a.z / 60) * 0.2
  return { left: a.x + '%', bottom: (6 + a.z * 0.55) + '%', transform: `translateX(-50%) scale(${(a.scale * base * 1.38 * (dir.cameraView ? dir.camera.zoom : 1)).toFixed(3)})`, opacity: a.visible === false ? 0.25 : 1, zIndex: Math.round(100 - a.z) }
}
function addKeyframe() {
  const t = Number(dirTime.value.toFixed(2))
  dirKeyframes.value = [...dirKeyframes.value.filter((k) => k.t !== t), { t, actors: dir.actors.map((a) => ({ id: a.id, x: a.x, z: a.z })) }].sort((a, b) => a.t - b.t)
  toast(`已在 ${t.toFixed(1)}s 添加关键帧`, 'info', 1400)
}
function removeKeyframe(t) { if (t === 0) return; dirKeyframes.value = dirKeyframes.value.filter((k) => k.t !== t) }
function sampleKeyframes(t) {
  const ks = dirKeyframes.value
  if (!ks.length) return
  let a = ks[0], b = ks[ks.length - 1]
  for (let i = 0; i < ks.length - 1; i++) if (t >= ks[i].t && t <= ks[i + 1].t) { a = ks[i]; b = ks[i + 1]; break }
  if (t <= ks[0].t) { a = b = ks[0] } else if (t >= ks[ks.length - 1].t) { a = b = ks[ks.length - 1] }
  const span = b.t - a.t, p = span > 0 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0
  for (const actor of dir.actors) {
    const pa = a.actors.find((x) => x.id === actor.id), pb = b.actors.find((x) => x.id === actor.id)
    if (pa && pb) { actor.x = pa.x + (pb.x - pa.x) * p; actor.z = pa.z + (pb.z - pa.z) * p }
  }
}
function togglePlay() {
  if (dirPlaying.value) { dirPlaying.value = false; clearInterval(dirTimer); dirTimer = null; return }
  dirPlaying.value = true
  if (dirTime.value >= dirSeconds) dirTime.value = 0
  const started = performance.now() - dirTime.value * 1000
  dirTimer = setInterval(() => {
    const t = (performance.now() - started) / 1000
    if (t >= dirSeconds) { dirTime.value = dirSeconds; sampleKeyframes(dirSeconds); dirPlaying.value = false; clearInterval(dirTimer); dirTimer = null; return }
    dirTime.value = t; sampleKeyframes(t)
  }, 60)
}
function seekDir(t) { dirTime.value = Number(t); sampleKeyframes(Number(t)) }
function stepDir(delta) { seekDir(Math.max(0, Math.min(dirSeconds, dirTime.value + delta))) }
function dirPayload() {
  return { sky: dir.sky, sky2: dir.sky2, floorColor: dir.floorColor, fog: dir.fog, camera: { ...dir.camera }, actors: dir.actors.map((a) => ({ ...a })), keyframes: dirKeyframes.value.map((k) => ({ t: k.t, actors: k.actors.map((a) => ({ ...a })) })), seconds: dirSeconds }
}
function saveDirector() {
  const payload = dirPayload()
  const existing = props.dialog.node
  if (existing) { emit('update-node', { id: existing.id, patch: { meta: { ...(existing.meta || {}), director: payload } } }) }
  else {
    emit('add-node', { type: 'stage', w: 310, h: 236, title: '3D 导演台', status: 'done', meta: { director: payload, ratio: '16:9', prompt: '3D 导演台场景' }, ...autoPos() })
  }
  toast('导演台配置已保存')
}
function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath(); ctx.moveTo(x + rr, y); ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr); ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath()
}
function drawDirectorFigure(ctx, cx, baseY, s, color, pose = 'stand') {
  // 简易人形：头、躯干、手臂、腿
  ctx.save()
  ctx.fillStyle = color
  const bw = 24 * s, bh = 68 * s, headR = 13 * s
  ctx.beginPath(); ctx.arc(cx, baseY - bh - headR, headR, 0, Math.PI * 2); ctx.fill()
  roundRect(ctx, cx - bw / 2, baseY - bh, bw, bh * 0.6, 9 * s); ctx.fill()
  // legs
  ctx.strokeStyle = '#4d4844'; ctx.lineWidth = 8 * s; ctx.lineCap = 'round'
  const spread = pose === 'walk' ? 0.42 : 0.24
  ctx.beginPath(); ctx.moveTo(cx - bw * 0.22, baseY - bh * 0.44); ctx.lineTo(cx - bw * spread, baseY); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(cx + bw * 0.22, baseY - bh * 0.44); ctx.lineTo(cx + bw * spread, baseY); ctx.stroke()
  // arms
  ctx.strokeStyle = color; ctx.lineWidth = 7 * s
  ctx.beginPath(); ctx.moveTo(cx - bw / 2, baseY - bh * 0.86); ctx.lineTo(cx - bw * 0.86, baseY - bh * 0.38); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(cx + bw / 2, baseY - bh * 0.86); ctx.lineTo(cx + bw * 0.86, baseY - bh * 0.38); ctx.stroke()
  ctx.restore()
}
function exportDirectorFrame() {
  const W = 1280, H = 720
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const ctx = c.getContext('2d')
  // 天空
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.58); sky.addColorStop(0, dir.sky); sky.addColorStop(1, dir.sky2)
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H * 0.58)
  // 太阳
  const sun = ctx.createRadialGradient(W * 0.78, H * 0.2, 5, W * 0.78, H * 0.2, 120); sun.addColorStop(0, 'rgba(255,245,224,.95)'); sun.addColorStop(1, 'rgba(255,235,200,0)')
  ctx.fillStyle = sun; ctx.beginPath(); ctx.arc(W * 0.78, H * 0.2, 120, 0, Math.PI * 2); ctx.fill()
  // 地面
  const floor = ctx.createLinearGradient(0, H * 0.58, 0, H); floor.addColorStop(0, dir.floorColor); floor.addColorStop(1, '#5f4f40')
  ctx.fillStyle = floor; ctx.fillRect(0, H * 0.58, W, H * 0.42)
  // 透视地面线
  ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.lineWidth = 1
  for (let i = 0; i < 13; i++) { ctx.beginPath(); ctx.moveTo(W * 0.5 + (i - 6) * 120, H * 0.58); ctx.lineTo(W * 0.5 + (i - 6) * 320, H); ctx.stroke() }
  for (let i = 0; i < 6; i++) { const y = H * 0.58 + Math.pow(i / 6, 1.8) * H * 0.42; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke() }
  // 雾化
  const fog = ctx.createLinearGradient(0, H * 0.44, 0, H * 0.66); fog.addColorStop(0, 'rgba(255,255,255,0)'); fog.addColorStop(0.55, `rgba(255,255,255,${dir.fog * 0.52})`); fog.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = fog; ctx.fillRect(0, H * 0.44, W, H * 0.24)
  // 角色按远近排序
  const actors = dir.actors.filter((a) => a.visible !== false).sort((a, b) => b.z - a.z)
  for (const a of actors) {
    const cx = (a.x / 100) * W, baseY = H * (0.69 + (a.z / 60) * 0.27) * 0.9 + 30, s = (0.92 + (a.z / 60) * 0.34) * a.scale * (W / 1280)
    // 影子
    ctx.save(); ctx.fillStyle = 'rgba(30,22,16,.22)'; ctx.beginPath(); ctx.ellipse(cx, baseY + 4, 32 * s, 8 * s, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore()
    drawDirectorFigure(ctx, cx, baseY, s, a.color, a.pose)
  }
  // 文字层
  ctx.fillStyle = 'rgba(20,16,12,.28)'; ctx.fillRect(0, H - 56, W, 56)
  ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.font = '600 20px "Microsoft YaHei", sans-serif'; ctx.fillText('万象放映局 · 3D 导演台', 32, H - 22)
  ctx.textAlign = 'right'; ctx.font = '500 16px "Microsoft YaHei", sans-serif'; ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillText(`机位 ${dir.camera.name} · ${dir.cameraView ? '机位视角' : '导演视角'} · 16:9`, W - 32, H - 22); ctx.textAlign = 'left'
  c.toBlob(async (blob) => {
    const assetId = await registerAsset(blob, { name: '导演台画面.png' })
    emit('add-node', { type: 'image', w: 340, h: 224, title: '导演台画面', assetId, status: 'done', meta: { prompt: '3D 导演台画面', ratio: '16:9', source: 'director' }, ...autoPos(340, 224) })
    toast('导演台画面已导出为图片节点')
  }, 'image/png')
}

/* =========================================================
   海报编辑
   ========================================================= */
const poster = reactive({
  headline: '雨后的黄昏', subline: '一只橘猫安静地坐在窗边看雨', badge: 'WANXIANG STUDIO', footer: 'AI CREATED · 2026',
  color: '#ffffff', accent: '#ffb24a', align: 'left', scale: 1, overlay: 0.62, showBadge: true, showFooter: true,
})
const posterNode = computed(() => props.dialog.node)
function initPoster() {
  const n = props.dialog.node
  Object.assign(poster, JSON.parse(JSON.stringify(n?.meta?.poster || {
    headline: (n?.meta?.prompt || '雨后的黄昏').split(/[，。,]/)[0].slice(0, 14) || '雨后的黄昏',
    subline: (n?.meta?.prompt || '一只橘猫安静地坐在窗边看雨').split(/[，。,]/).slice(1).join('，').slice(0, 30) || '一只橘猫安静地坐在窗边看雨',
    badge: 'WANXIANG STUDIO', footer: 'AI CREATED · 2026', color: '#ffffff', accent: '#ffb24a', align: 'left', scale: 1, overlay: 0.62, showBadge: true, showFooter: true,
  })))
}
const posterPreviewStyle = computed(() => ({
  backgroundImage: `url("${srcOf(posterNode.value)}")`, backgroundSize: 'cover', backgroundPosition: 'center',
}))
function loadImage(src) { return new Promise((res, rej) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => res(im); im.onerror = () => rej(new Error('图片加载失败')); im.src = src }) }
function wrapLines(ctx, text, maxWidth) {
  const lines = []; let line = ''
  for (const ch of String(text || '')) {
    if (ch === '\n') { lines.push(line); line = ''; continue }
    if (ctx.measureText(line + ch).width > maxWidth && line) { lines.push(line); line = ch } else line += ch
  }
  if (line) lines.push(line)
  return lines.slice(0, 3)
}
async function exportPoster() {
  try {
    const n = posterNode.value
    const src = srcOf(n); if (!src) throw new Error('缺少底图')
    const img = await loadImage(src)
    const ratio = (() => { const [a, b] = String(n.meta?.ratio || '1:1').split(':').map(Number); return a && b ? a / b : img.width / img.height })()
    const W = ratio >= 1 ? 1440 : Math.round(1440 * Math.max(ratio, 0.56)), H = ratio >= 1 ? Math.round(1440 / ratio) : 1440
    const c = document.createElement('canvas'); c.width = W; c.height = H
    const ctx = c.getContext('2d')
    // cover draw
    const ir = img.width / img.height, br = W / H; let sw = img.width, sh = img.height, sx = 0, sy = 0
    if (ir > br) { sw = img.height * br; sx = (img.width - sw) / 2 } else { sh = img.width / br; sy = (img.height - sh) / 2 }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H)
    // overlay
    const g = ctx.createLinearGradient(0, H * 0.26, 0, H); g.addColorStop(0, 'rgba(10,8,6,0)'); g.addColorStop(0.48, `rgba(10,8,6,${poster.overlay * 0.45})`); g.addColorStop(1, `rgba(10,8,6,${poster.overlay})`)
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
    const pad = Math.round(W * 0.065)
    const left = poster.align === 'center' ? W / 2 : pad
    ctx.textAlign = poster.align === 'center' ? 'center' : 'left'
    // badge
    if (poster.showBadge) {
      const fs = Math.max(14, Math.round(W * 0.018))
      ctx.font = `700 ${fs}px "Microsoft YaHei", sans-serif`
      ctx.fillStyle = poster.accent
      ctx.beginPath(); ctx.arc(poster.align === 'center' ? W / 2 - ctx.measureText(poster.badge).width / 2 - fs * 0.9 : pad + fs * 0.4, H * 0.085, fs * 0.26, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fillText(poster.badge, left + (poster.align === 'center' ? fs * 0.4 : fs * 0.9), H * 0.085 + fs * 0.32)
    }
    // headline
    const hfs = Math.round(Math.min(W, H) * 0.092 * poster.scale)
    ctx.font = `800 ${hfs}px "Microsoft YaHei", "PingFang SC", sans-serif`
    const lines = wrapLines(ctx, poster.headline, W - pad * 2)
    let y = H - H * 0.19 - (lines.length - 1) * hfs * 1.25
    ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4
    lines.forEach((line, i) => { ctx.fillStyle = poster.color; ctx.fillText(line, left, y + i * hfs * 1.25) })
    ctx.shadowColor = 'transparent'
    // subline
    const sfs = Math.round(hfs * 0.3)
    ctx.font = `500 ${sfs}px "Microsoft YaHei", sans-serif`; ctx.fillStyle = 'rgba(255,255,255,.82)'
    ctx.fillText(poster.subline, left, y + (lines.length - 1) * hfs * 1.25 + sfs * 1.9)
    // accent line
    ctx.fillStyle = poster.accent; const lw = Math.round(W * 0.06)
    ctx.fillRect(poster.align === 'center' ? W / 2 - lw / 2 : pad, y + (lines.length - 1) * hfs * 1.25 + sfs * 2.6, lw, Math.max(3, Math.round(W * 0.004)))
    if (poster.showFooter) {
      ctx.font = `500 ${Math.max(12, Math.round(W * 0.016))}px "Microsoft YaHei", sans-serif`; ctx.fillStyle = 'rgba(255,255,255,.62)'
      ctx.textAlign = 'left'; ctx.fillText(poster.footer, pad, H - pad * 0.6)
    }
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9))
    const assetId = await registerAsset(blob, { name: '海报.png' })
    emit('add-node', {
      type: 'image', w: 320, h: Math.max(200, Math.round(320 / (W / H)) + 20), title: '海报 · ' + poster.headline.slice(0, 12), assetId, status: 'done', model: n.model,
      meta: { prompt: `${poster.headline}。${poster.subline}（基于 ${n.title} 的海报排版）`, ratio: n.meta?.ratio || '1:1', source: 'poster', poster: { ...poster }, ratioOut: `${W}x${H}` },
      ...autoPos(),
    })
    toast('海报已导出为新的图片节点')
  } catch (e) { toast(String(e.message || e), 'error') }
}

/* =========================================================
   分镜节点
   ========================================================= */
const shots = ref([])
const sbGenerating = ref(false)
const sbAspect = ref('16:9')
const sbChoice = reactive({ channelId: '', model: '' })
const sbNode = computed(() => props.dialog.node)
const sbChoiceModel = computed({
  get: () => sbChoice,
  set: (v) => { sbChoice.channelId = v.channelId; sbChoice.model = v.model },
})
function initStoryboard() {
  const n = props.dialog.node
  shots.value = JSON.parse(JSON.stringify(n?.meta?.shots || []))
  if (!shots.value.length) shots.value = [{ id: uid('shot'), prompt: '', duration: 5 }]
  sbAspect.value = n?.meta?.ratio || '16:9'
  const resolved = resolveChoice(videoGroups.value, { channelId: n?.meta?.channelId, model: n?.meta?.model }, state.settings.defaultVideo)
  sbChoice.channelId = resolved.channelId; sbChoice.model = resolved.model
}
function addShot() { shots.value.push({ id: uid('shot'), prompt: '', duration: 5 }) }
function removeShot(id) { if (shots.value.length <= 1) { toast('至少保留一个镜头', 'info'); return } shots.value = shots.value.filter((s) => s.id !== id) }
function saveStoryboard() {
  const n = sbNode.value
  emit('update-node', { id: n.id, patch: { title: `分镜 · ${shots.value.length} 镜`, meta: { ...(n.meta || {}), shots: JSON.parse(JSON.stringify(shots.value)), ratio: sbAspect.value, channelId: sbChoice.channelId, model: sbChoice.model } } })
  toast('分镜已保存')
}
async function generateShot(index, silent = false) {
  const n = sbNode.value
  const shot = shots.value[index]
  if (!shot.prompt.trim()) { toast(`第 ${index + 1} 镜还没有提示词`, 'info'); return false }
  if (!sbChoice.model) { toast('请选择视频模型', 'info'); return false }
  shots.value[index].status = 'running'; shots.value[index].error = ''
  try {
    const item = await runVideoGeneration({
      prompt: shot.prompt, mode: 'text', channelId: sbChoice.channelId, model: sbChoice.model, seconds: Number(shot.duration || 5),
      resolution: '720p', aspect: sbAspect.value, source: 'storyboard',
    })
    shots.value[index].status = 'done'; shots.value[index].src = item.src; shots.value[index].historyId = item.id
    const child = {
      type: 'video', w: 310, h: 216, title: `镜头 ${index + 1}`, src: item.src, status: 'done', model: item.model,
      meta: { prompt: shot.prompt, ratio: sbAspect.value, duration: item.duration || shot.duration, source: 'storyboard', shotIndex: index }, keepOpen: true,
      x: Math.round((n.x || 0) + (n.w || 310) + 80), y: Math.round((n.y || 0) + index * 238),
    }
    emit('add-node', { ...child, connectFrom: n.id })
    // keep local node meta in sync
    emit('update-node', { id: n.id, keepOpen: true, patch: { meta: { ...(n.meta || {}), shots: JSON.parse(JSON.stringify(shots.value)), ratio: sbAspect.value, channelId: sbChoice.channelId, model: sbChoice.model } } })
    if (!silent) toast(`第 ${index + 1} 镜已生成`)
    return true
  } catch (e) {
    shots.value[index].status = 'error'; shots.value[index].error = String(e.message || e)
    if (!silent) toast(String(e.message || e), 'error', 4200)
    return false
  }
}
async function generateAllShots() {
  if (sbGenerating.value) return
  const pending = shots.value.map((s, i) => ({ s, i })).filter(({ s }) => s.status !== 'done' && s.prompt.trim())
  if (!pending.length) { toast('所有镜头都已生成或还未填写提示词', 'info'); return }
  sbGenerating.value = true
  for (const { i } of pending) await generateShot(i, true)
  sbGenerating.value = false
  const done = shots.value.filter((s) => s.status === 'done').length
  toast(`分镜生成完成：${done} / ${shots.value.length} 镜成功`, done === shots.value.length ? 'success' : 'info', 3000)
}

/* =========================================================
   生命周期
   ========================================================= */
function initByType() {
  if (type.value === 'sketch') initSketch()
  else if (type.value === 'director') initDirector()
  else if (type.value === 'poster') initPoster()
  else if (type.value === 'storyboard') initStoryboard()
  else { pickTab.value = 'gallery'; pickSelected.value = ''; pickSearch.value = '' }
}
onMounted(initByType)
watch(type, () => initByType())
onBeforeUnmount(() => { if (dirTimer) clearInterval(dirTimer) })
</script>

<template>
  <div class="dlg-layer" @click.self="close">
    <!-- 素材选择器 -->
    <div v-if="type === 'imagePicker' || type === 'videoPicker'" class="dlg picker-dlg" @pointerdown.stop>
      <div class="dlg-head">
        <div><h3><component :is="pickKind === 'video' ? Film : ImageIcon" :size="18" /> {{ pickKind === 'video' ? '添加视频' : '添加图片' }}</h3><p>从素材库、历史记录中选择，或上传本地文件。</p></div>
        <button class="icon-btn" @click="close"><X :size="18" /></button>
      </div>
      <div class="pick-tabs">
        <button :class="{ active: pickTab === 'gallery' }" @click="pickTab = 'gallery'"><Layers :size="14" /> 素材库</button>
        <button :class="{ active: pickTab === 'history' }" @click="pickTab = 'history'"><Clock3 :size="14" /> 历史记录</button>
        <button :class="{ active: pickTab === 'upload' }" @click="pickTab = 'upload'"><Upload :size="14" /> 本地上传</button>
      </div>
      <template v-if="pickTab !== 'upload'">
        <div class="pick-toolbar"><div class="pick-search"><Search :size="14" /><input v-model="pickSearch" :placeholder="`搜索${pickKind === 'video' ? '视频' : '图片'}提示词或模型…`" /></div><span class="muted small">共 {{ pickFiltered.length }} 件</span></div>
        <div class="pick-grid">
          <button v-for="it in pickFiltered" :key="it.id" class="pick-card" :class="{ selected: pickSelected === it.id }" @click="pickItem(it)" @dblclick="addPickedFromCard(it)">
            <div class="pick-art">
              <video v-if="it.kind === 'video'" :src="srcOf(it)" muted preload="metadata"></video>
              <img v-else :src="srcOf(it)" alt="" loading="lazy" />
              <span class="pick-check"><Check v-if="pickSelected === it.id" :size="13" /></span>
              <span v-if="it.kind === 'video'" class="pick-video"><Play :size="16" fill="currentColor" /></span>
            </div>
            <div class="pick-info"><p>{{ it.prompt }}</p><span>{{ it.model }} · {{ it.ratio || '1:1' }}</span></div>
          </button>
          <div v-if="!pickFiltered.length" class="pick-empty"><component :is="pickKind === 'video' ? Film : ImageIcon" :size="26" /><span>这里还没有{{ pickKind === 'video' ? '视频' : '图片' }}，可以切换到「本地上传」添加。</span></div>
        </div>
        <div class="dlg-foot"><span class="muted small">单击选中，双击直接加入画布</span><div><button class="btn" @click="close">取消</button><button class="btn btn-dark" :disabled="!pickSelected" @click="addPickedItem()"><Check :size="14" /> 加入画布</button></div></div>
      </template>
      <template v-else>
        <div class="upload-pick-area">
          <div class="upload-drop" :class="{ dragging: draggingFile }" @click="pickLocalClick" @dragover.prevent="draggingFile = true" @dragleave.prevent="draggingFile = false" @drop.prevent="draggingFile = false; onPickFile($event.dataTransfer?.files?.[0])">
            <div class="up-ico"><component :is="pickKind === 'video' ? Film : ImageIcon" :size="26" /></div>
            <strong>{{ pickKind === 'video' ? '上传本地视频片段' : '上传本地图片' }}</strong>
            <span>{{ pickKind === 'video' ? '支持 MP4 / WebM / MOV，单个不超过 80MB' : '支持 PNG / JPG / WEBP / GIF，单个不超过 20MB' }}</span>
            <button class="btn btn-dark btn-sm"><Upload :size="13" /> 选择文件</button>
          </div>
          <input ref="pickFile" type="file" :accept="pickKind === 'video' ? 'video/mp4,video/webm,video/quicktime' : 'image/png,image/jpeg,image/webp,image/gif'" hidden @change="onPickFile($event.target.files?.[0])" />
          <p class="muted small" style="margin-top: 10px">上传的{{ pickKind === 'video' ? '视频会保存到本地存储，可直接用于拼接与时间线' : '图片会存入本地资产库，画布内外都可继续使用' }}。</p>
        </div>
      </template>
    </div>

    <!-- 手绘画板 -->
    <div v-else-if="type === 'sketch'" class="dlg sketch-dlg" @pointerdown.stop>
      <div class="dlg-head"><div><h3><Pencil :size="18" /> 手绘画板</h3><p>自由绘制草图，完成后作为画板节点加入画布，可连线到生成配置作为参考图。</p></div><button class="icon-btn" @click="close"><X :size="18" /></button></div>
      <div class="sketch-toolbar">
        <div class="sk-colors"><button v-for="c in sketchColors" :key="c" class="sk-color" :class="{ active: !sketchEraser && sketchColor === c }" :style="{ background: c }" @click="sketchColor = c; sketchEraser = false"></button></div>
        <div class="sk-divider"></div>
        <div class="sk-sizes"><button v-for="s in sketchSizes" :key="s" class="sk-size" :class="{ active: sketchSize === s }" @click="sketchSize = s"><i :style="{ width: Math.min(18, s + 2) + 'px', height: Math.min(18, s + 2) + 'px' }"></i></button></div>
        <div class="sk-divider"></div>
        <button class="sk-tool" :class="{ active: sketchEraser }" @click="sketchEraser = !sketchEraser"><Eraser :size="14" /> 橡皮擦</button>
        <button class="sk-tool" @click="sketchUndo"><RotateCcw :size="14" /> 撤销</button>
        <button class="sk-tool" @click="sketchClear"><Trash2 :size="14" /> 清空</button>
      </div>
      <div class="sketch-board"><canvas ref="sketchCanvas" width="760" height="440" @pointerdown="sketchDown" @pointermove="sketchMove" @pointerup="sketchUp" @pointerleave="sketchUp" @pointercancel="sketchUp"></canvas></div>
      <div class="dlg-foot"><span class="muted small">草图会作为参考图发送，不会上传到第三方，除非你运行生成。</span><div><button class="btn" @click="close">取消</button><button class="btn btn-dark" @click="sketchConfirm"><Check :size="14" /> 添加到画布</button></div></div>
    </div>

    <!-- 3D 导演台 -->
    <div v-else-if="type === 'director'" class="dlg director-dlg" @pointerdown.stop>
      <div class="dlg-head"><div><h3><Box :size="18" /> 3D 导演台</h3><p>摆放角色与机位，在时间线上打关键帧，导出画面为图片节点或保存场景。</p></div><button class="icon-btn" @click="close"><X :size="18" /></button></div>
      <div class="dir-layout">
        <aside class="dir-side">
          <div class="dir-sec-title">场景</div>
          <div class="scene-presets"><button v-for="p in stagePresets" :key="p.name" :class="{ active: dir.sky === p.sky }" @click="applyPreset(p)"><i :style="{ background: `linear-gradient(135deg, ${p.sky}, ${p.sky2})` }"></i>{{ p.name }}</button></div>
          <div class="dir-range"><label>雾气 <span>{{ Math.round(dir.fog * 100) }}%</span></label><input v-model.number="dir.fog" type="range" min="0" max="1" step="0.05" /></div>
          <div class="dir-sec-title" style="margin-top: 12px">机位</div>
          <div class="dir-camera-box"><Camera :size="14" /><strong>{{ dir.camera.name }}</strong><span>焦距 {{ (dir.camera.zoom * 24).toFixed(0) }}mm</span></div>
          <div class="dir-range"><label>缩放 <span>{{ dir.camera.zoom.toFixed(2) }}x</span></label><input v-model.number="dir.camera.zoom" type="range" min="0.8" max="1.5" step="0.01" /></div>
          <div class="dir-sec-title" style="margin-top: 12px">角色 <button class="add-actor" @click="addActor"><Plus :size="12" /> 添加</button></div>
          <div class="actor-list">
            <div v-for="a in dir.actors" :key="a.id" class="actor-row" :class="{ active: dirSelected === a.id }" @click="dirSelected = a.id">
              <span class="actor-swatch" :style="{ background: a.color }"></span>
              <input v-model="a.name" class="actor-name" @click.stop />
              <button title="显示 / 隐藏" @click.stop="a.visible = a.visible === false"><i :class="{ off: a.visible === false }"></i></button>
              <button class="actor-del" title="删除角色" @click.stop="removeActor(a.id)"><Trash2 :size="12" /></button>
            </div>
          </div>
          <template v-if="selectedActor">
            <div class="actor-sliders">
              <div class="dir-range"><label>水平位置 <span>{{ Math.round(selectedActor.x) }}%</span></label><input v-model.number="selectedActor.x" type="range" min="4" max="96" /></div>
              <div class="dir-range"><label>纵深位置 <span>{{ Math.round(selectedActor.z) }}%</span></label><input v-model.number="selectedActor.z" type="range" min="0" max="60" /></div>
              <div class="dir-range"><label>大小 <span>{{ selectedActor.scale.toFixed(2) }}x</span></label><input v-model.number="selectedActor.scale" type="range" min="0.6" max="1.5" step="0.01" /></div>
            </div>
          </template>
        </aside>
        <div class="dir-main">
          <div class="dir-topline">
            <div class="view-switch"><button :class="{ active: !dir.cameraView }" @click="dir.cameraView = false">导演视角</button><button :class="{ active: dir.cameraView }" @click="dir.cameraView = true"><Camera :size="12" /> 机位视角</button></div>
            <div class="dir-top-actions"><button class="btn btn-sm" @click="dir.cameraView = false; dir.camera.zoom = 1.05; dirTime = 0; dirKeyframes = dirKeyframes.slice(0, 1)"><RotateCcw :size="12" /> 重置</button></div>
          </div>
          <div class="dir-viewport" :style="dirStyle">
            <div class="dir-sun"></div>
            <div class="dir-floor"><div class="floor-grid"></div></div>
            <div class="dir-horizon"></div>
            <div v-for="a in dir.actors" :key="a.id" class="dir-actor-wrap" :style="actorStyle(a)">
              <div class="dir-actor" :class="{ selected: dirSelected === a.id, walking: a.pose === 'walk' }" @pointerdown="startActorDrag($event, a)" @click.stop="dirSelected = a.id">
                <span class="da-head"></span><span class="da-body" :style="{ background: a.color }"></span><span class="da-legs"></span>
                <span class="da-shadow"></span>
              </div>
              <label class="actor-label">{{ a.name }}</label>
            </div>
            <div v-if="dir.cameraView" class="camera-frame"><span></span><span></span><span></span><span></span><em>机位 1 · 录制视角</em></div>
            <div class="dir-hint">拖动角色可摆位 · 双击右侧属性微调</div>
          </div>
          <!-- 时间线 -->
          <div class="dir-timeline">
            <div class="tl-controls"><button @click="stepDir(-0.1)"><SkipBack :size="14" /></button><button class="tl-play" @click="togglePlay"><Pause v-if="dirPlaying" :size="15" fill="currentColor" /><Play v-else :size="15" fill="currentColor" /></button><button @click="stepDir(0.1)"><SkipForward :size="14" /></button><span class="tl-time">{{ dirTime.toFixed(1) }}s / {{ dirSeconds }}s</span><button class="tl-key" @click="addKeyframe"><Plus :size="12" /> 关键帧</button></div>
            <div class="tl-track" @click="seekDir($event.offsetX / $event.currentTarget.clientWidth * dirSeconds)">
              <div class="tl-progress" :style="{ width: (dirTime / dirSeconds * 100) + '%' }"></div>
              <div v-for="k in dirKeyframes" :key="k.t" class="tl-keyframe" :style="{ left: (k.t / dirSeconds * 100) + '%' }" :title="`${k.t.toFixed(1)}s · 双击删除`" @dblclick.stop="removeKeyframe(k.t)"><i></i></div>
              <div class="tl-playhead" :style="{ left: (dirTime / dirSeconds * 100) + '%' }"></div>
            </div>
            <div class="tl-scale"><span>0s</span><span>1s</span><span>2s</span><span>3s</span><span>4s</span><span>5s</span></div>
          </div>
        </div>
      </div>
      <div class="dlg-foot">
        <span class="muted small">导出画面为 1280×720 PNG，不调用任何模型。</span>
        <div><button class="btn" @click="saveDirector"><Save :size="14" /> 保存导演台配置</button><button class="btn btn-dark" @click="exportDirectorFrame"><Download :size="14" /> 生成参考图并加入画布</button></div>
      </div>
    </div>

    <!-- 海报编辑 -->
    <div v-else-if="type === 'poster'" class="dlg poster-dlg" @pointerdown.stop>
      <div class="dlg-head"><div><h3><Type :size="18" /> 海报编辑</h3><p>在图片上叠加文字与版式，纯本地 Canvas 2D 渲染，导出为新图片节点，底图与配方都会保留。</p></div><button class="icon-btn" @click="close"><X :size="18" /></button></div>
      <div class="poster-layout">
        <aside class="poster-form">
          <div class="form-row"><label>主标题</label><input v-model="poster.headline" class="input" /></div>
          <div class="form-row"><label>副标题</label><textarea v-model="poster.subline" class="textarea" rows="2"></textarea></div>
          <div class="form-row"><label>顶部标签</label><input v-model="poster.badge" class="input" /></div>
          <div class="form-row"><label>底部落款</label><input v-model="poster.footer" class="input" /></div>
          <div class="two-fields">
            <div class="form-row"><label>文字颜色</label><input v-model="poster.color" type="color" class="color-input" /></div>
            <div class="form-row"><label>强调色</label><input v-model="poster.accent" type="color" class="color-input" /></div>
          </div>
          <div class="form-row"><label>对齐方式</label><div class="mini-chips"><button class="chip chip-soft" :class="{ active: poster.align === 'left' }" @click="poster.align = 'left'">左对齐</button><button class="chip chip-soft" :class="{ active: poster.align === 'center' }" @click="poster.align = 'center'">居中</button></div></div>
          <div class="poster-slider"><label>标题大小 <span>{{ poster.scale.toFixed(2) }}x</span></label><input v-model.number="poster.scale" type="range" min="0.6" max="1.5" step="0.02" /></div>
          <div class="poster-slider"><label>底部遮罩 <span>{{ Math.round(poster.overlay * 100) }}%</span></label><input v-model.number="poster.overlay" type="range" min="0.2" max="0.92" step="0.02" /></div>
          <div class="poster-checks"><label><input v-model="poster.showBadge" type="checkbox" /> 显示顶部标签</label><label><input v-model="poster.showFooter" type="checkbox" /> 显示底部落款</label></div>
        </aside>
        <div class="poster-preview-wrap">
          <div class="poster-preview" :style="posterPreviewStyle">
            <div class="pp-shade" :style="{ opacity: poster.overlay }"></div>
            <div class="pp-content" :class="poster.align">
              <div v-if="poster.showBadge" class="pp-badge"><i :style="{ background: poster.accent }"></i>{{ poster.badge }}</div>
              <h2 :style="{ color: poster.color, fontSize: Math.round(42 * poster.scale) + 'px' }">{{ poster.headline }}</h2>
              <p>{{ poster.subline }}</p>
              <div class="pp-line" :style="{ background: poster.accent }"></div>
              <div v-if="poster.showFooter" class="pp-footer">{{ poster.footer }}</div>
            </div>
          </div>
          <p class="muted small" style="margin-top: 8px">实时预览 · 导出时按原图比例输出高清海报</p>
        </div>
      </div>
      <div class="dlg-foot"><span class="muted small">导出后将创建新的图片节点，原始图片节点保持不变。</span><div><button class="btn" @click="close">取消</button><button class="btn btn-dark" @click="exportPoster"><Download :size="14" /> 导出海报节点</button></div></div>
    </div>

    <!-- 分镜 -->
    <div v-else-if="type === 'storyboard'" class="dlg storyboard-dlg" @pointerdown.stop>
      <div class="dlg-head"><div><h3><Clapperboard :size="18" /> 分镜节点</h3><p>一个镜头一段视频，顺序即片序。每镜独立生成，成品是普通视频节点，可以继续预览、收藏和拼接。</p></div><button class="icon-btn" @click="close"><X :size="18" /></button></div>
      <div class="sb-topline">
        <div class="sb-field"><label>视频模型</label><ModelPicker v-model="sbChoiceModel" :groups="videoGroups" compact /></div>
        <div class="sb-field"><label>画幅比例</label><select v-model="sbAspect" class="select"><option>16:9</option><option>9:16</option><option>1:1</option><option>4:3</option><option>3:4</option></select></div>
        <div class="sb-field"><label>镜头数</label><div class="sb-count">{{ shots.length }} 镜 · {{ shots.reduce((s, x) => s + Number(x.duration || 5), 0) }} 秒</div></div>
      </div>
      <div class="sb-shots">
        <div v-for="(s, i) in shots" :key="s.id" class="sb-shot" :class="{ done: s.status === 'done', running: s.status === 'running', error: s.status === 'error' }">
          <div class="sb-index"><strong>{{ String(i + 1).padStart(2, '0') }}</strong><span>镜头</span><div class="sb-thumb"><video v-if="s.src" :src="s.src" muted preload="metadata"></video><Film v-else :size="17" /></div></div>
          <div class="sb-shot-main">
            <textarea v-model="s.prompt" class="textarea" rows="3" placeholder="描述这一镜的画面、主体动作与运镜…"></textarea>
            <div class="sb-shot-meta">
              <label>时长 <select v-model.number="s.duration" class="mini-sel"><option :value="5">5 秒</option><option :value="8">8 秒</option><option :value="10">10 秒</option></select></label>
              <span v-if="s.status === 'done'" class="badge badge-green"><Check :size="10" /> 已生成</span>
              <span v-else-if="s.status === 'running'" class="badge badge-accent"><Loader2 :size="10" class="spin" /> 生成中…</span>
              <span v-else-if="s.status === 'error'" class="badge badge-red" :title="s.error"><AlertCircle :size="10" /> 失败</span>
              <span v-else class="badge">待生成</span>
              <div class="sb-shot-actions">
                <button class="btn btn-sm" @click="generateShot(i)" :disabled="sbGenerating || s.status === 'running'"><RefreshCw v-if="s.status === 'done'" :size="12" /><Play v-else :size="12" /> {{ s.status === 'done' ? '重新生成' : '生成这一镜' }}</button>
                <button class="icon-btn" title="删除镜头" @click="removeShot(s.id)"><Trash2 :size="14" /></button>
              </div>
            </div>
          </div>
        </div>
        <button class="add-shot-btn" @click="addShot"><Plus :size="15" /> 添加一个镜头</button>
      </div>
      <div class="dlg-foot">
        <span class="muted small">已生成 {{ shots.filter(x => x.status === 'done').length }} / {{ shots.length }} 镜</span>
        <div><button class="btn" @click="saveStoryboard"><Save :size="14" /> 保存分镜</button><button class="btn btn-dark" :disabled="sbGenerating" @click="generateAllShots"><Loader2 v-if="sbGenerating" :size="14" class="spin" /><Clapperboard v-else :size="14" /> {{ sbGenerating ? '正在逐镜生成…' : '生成全部待生成镜头' }}</button></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dlg-layer { position: fixed; inset: 0; z-index: 460; background: rgba(18,16,13,.42); backdrop-filter: blur(5px); display: grid; place-items: center; padding: 22px; }
.dlg { background: #fff; border-radius: 18px; box-shadow: 0 28px 80px rgba(0,0,0,.28); display: flex; flex-direction: column; max-height: 90vh; overflow: hidden; width: min(760px, 100%); animation: rise .2s ease; }
@keyframes rise { from { opacity: 0; transform: translateY(10px) scale(.985); } }
.picker-dlg { width: min(900px, 100%); }
.sketch-dlg { width: min(860px, 100%); }
.director-dlg { width: min(1100px, 100%); height: min(800px, 92vh); }
.poster-dlg { width: min(980px, 100%); }
.storyboard-dlg { width: min(860px, 100%); }
.dlg-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 20px 13px; border-bottom: 1px solid var(--line); flex-shrink: 0; }
.dlg-head h3 { margin: 0; font-size: 16px; font-weight: 800; display: flex; align-items: center; gap: 7px; letter-spacing: -.01em; }
.dlg-head p { margin: 4px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; }
.dlg-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 20px; border-top: 1px solid var(--line); background: #fcfbf9; flex-shrink: 0; flex-wrap: wrap; }
.dlg-foot > div { display: flex; gap: 7px; margin-left: auto; }
.pick-tabs { display: flex; gap: 5px; padding: 12px 20px 0; flex-shrink: 0; }
.pick-tabs button { height: 32px; padding: 0 11px; border-radius: 9px; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); transition: .15s; }
.pick-tabs button:hover { background: #f7f4ef; color: var(--ink); }
.pick-tabs button.active { background: #171614; color: #fff; font-weight: 600; }
.pick-toolbar { display: flex; align-items: center; gap: 10px; padding: 11px 20px 9px; }
.pick-search { flex: 1; max-width: 340px; display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 9px; background: #f8f6f3; border-radius: 9px; color: var(--muted); }
.pick-search input { border: 0; background: transparent; outline: none; width: 100%; font-size: 12px; }
.pick-grid { padding: 4px 20px 14px; overflow-y: auto; flex: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; align-content: start; min-height: 250px; }
.pick-card { text-align: left; border: 1.5px solid var(--line); border-radius: 11px; overflow: hidden; background: #fff; transition: .15s; padding: 0; }
.pick-card:hover { border-color: #ffbea4; box-shadow: var(--shadow-sm); }
.pick-card.selected { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(255,106,61,.13); }
.pick-art { position: relative; aspect-ratio: 4/3; background: #f0ece6; overflow: hidden; }
.pick-art img, .pick-art video { width: 100%; height: 100%; object-fit: cover; display: block; }
.pick-check { position: absolute; right: 7px; top: 7px; width: 21px; height: 21px; border-radius: 7px; background: rgba(255,255,255,.86); border: 1.5px solid rgba(0,0,0,.14); display: grid; place-items: center; color: #fff; }
.pick-card.selected .pick-check { background: var(--accent); border-color: var(--accent); }
.pick-video { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); width: 34px; height: 34px; border-radius: 50%; background: rgba(255,255,255,.9); color: #171614; display: grid; place-items: center; padding-left: 2px; }
.pick-info { padding: 7px 8px 9px; }
.pick-info p { margin: 0; font-size: 10.5px; line-height: 1.45; color: var(--ink-2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 30px; }
.pick-info span { display: block; font-size: 9.5px; color: var(--muted-2); margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pick-empty { grid-column: 1/-1; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 54px 20px; color: var(--muted-2); font-size: 12px; text-align: center; }
.upload-pick-area { padding: 10px 20px 20px; }
.upload-drop { border: 1.5px dashed #d7cfc4; border-radius: 15px; background: #fbfaf8; padding: 42px 20px; display: flex; flex-direction: column; align-items: center; gap: 7px; text-align: center; cursor: pointer; transition: .16s; }
.upload-drop:hover, .upload-drop.dragging { border-color: #ffb496; background: #fff8f3; }
.up-ico { width: 54px; height: 54px; border-radius: 16px; background: #fff0e6; color: var(--accent-deep); display: grid; place-items: center; margin-bottom: 3px; }
.upload-drop strong { font-size: 13.5px; }
.upload-drop span { font-size: 11px; color: var(--muted); margin-bottom: 6px; }

/* sketch */
.sketch-toolbar { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; padding: 10px 20px; border-bottom: 1px solid var(--line); flex-shrink: 0; }
.sk-colors { display: flex; gap: 5px; }
.sk-color { width: 21px; height: 21px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 0 1px #ddd7ce; transition: .15s; }
.sk-color.active { box-shadow: 0 0 0 2px var(--ink); transform: scale(1.1); }
.sk-divider { width: 1px; height: 20px; background: var(--line); margin: 0 2px; }
.sk-sizes { display: flex; gap: 3px; align-items: center; }
.sk-size { width: 27px; height: 27px; border-radius: 7px; display: grid; place-items: center; }
.sk-size:hover { background: #f5f2ed; }
.sk-size.active { background: #fff0e6; }
.sk-size i { display: block; border-radius: 50%; background: #2e2a25; }
.sk-tool { height: 29px; padding: 0 8px; border-radius: 8px; display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--ink-2); }
.sk-tool:hover { background: #f6f3ee; }
.sk-tool.active { background: #fff0e6; color: var(--accent-deep); }
.sketch-board { padding: 14px 20px; overflow: auto; background: #f5f2ed; display: flex; justify-content: center; }
.sketch-board canvas { width: 100%; max-width: 760px; aspect-ratio: 760 / 440; background: #fff; border-radius: 11px; box-shadow: 0 2px 12px rgba(30,24,16,.1); cursor: crosshair; touch-action: none; }

/* director */
.dir-layout { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.dir-side { width: 226px; flex-shrink: 0; border-right: 1px solid var(--line); padding: 13px 13px 16px; overflow-y: auto; background: #fcfbf9; }
.dir-sec-title { display: flex; align-items: center; justify-content: space-between; font-size: 10px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .05em; margin-bottom: 7px; }
.add-actor { display: inline-flex; align-items: center; gap: 2px; font-size: 10px; color: var(--accent-deep); font-weight: 500; text-transform: none; letter-spacing: 0; }
.scene-presets { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
.scene-presets button { height: 30px; border: 1px solid var(--line); border-radius: 8px; display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--ink-2); background: #fff; padding: 0 6px; }
.scene-presets button.active { border-color: #ffb496; background: #fff5ef; color: var(--accent-deep); font-weight: 600; }
.scene-presets i { width: 16px; height: 16px; border-radius: 5px; flex-shrink: 0; }
.dir-range { margin-top: 9px; }
.dir-range label { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--muted); margin-bottom: 3px; }
.dir-range input { width: 100%; accent-color: #1c1a17; height: 4px; }
.dir-camera-box { display: flex; align-items: center; gap: 5px; background: #fff; border: 1px solid var(--line); border-radius: 9px; padding: 8px 9px; font-size: 11px; color: var(--ink-2); }
.dir-camera-box strong { font-weight: 600; }
.dir-camera-box span { margin-left: auto; font-size: 9.5px; color: var(--muted-2); }
.actor-list { display: flex; flex-direction: column; gap: 4px; }
.actor-row { display: flex; align-items: center; gap: 5px; padding: 5px 6px; border-radius: 9px; border: 1px solid transparent; cursor: pointer; }
.actor-row:hover { background: #f4f1ec; }
.actor-row.active { background: #fff4ee; border-color: #ffd8c6; }
.actor-swatch { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; border: 1px solid rgba(0,0,0,.08); }
.actor-name { border: 0; background: transparent; outline: none; width: 100%; min-width: 0; flex: 1; font-size: 11px; font-weight: 500; color: var(--ink-2); }
.actor-row button { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; color: var(--muted); flex-shrink: 0; }
.actor-row button:hover { background: #fff; color: var(--ink); }
.actor-row button i { width: 9px; height: 9px; border-radius: 50%; background: #28aa60; display: block; }
.actor-row button i.off { background: #c7c1b8; }
.actor-del:hover { color: var(--red) !important; }
.actor-sliders { margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--line); }
.dir-main { flex: 1; min-width: 0; display: flex; flex-direction: column; background: #171513; }
.dir-topline { height: 46px; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; background: #1e1b18; flex-shrink: 0; }
.view-switch { display: flex; gap: 3px; background: rgba(255,255,255,.08); border-radius: 8px; padding: 3px; }
.view-switch button { height: 26px; padding: 0 9px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; color: rgba(255,255,255,.65); }
.view-switch button.active { background: #fff; color: #171513; font-weight: 600; }
.dir-top-actions .btn { background: rgba(255,255,255,.08); border-color: transparent; color: rgba(255,255,255,.8); height: 28px; font-size: 10.5px; }
.dir-top-actions .btn:hover { background: rgba(255,255,255,.15); color: #fff; }
.dir-viewport { flex: 1; position: relative; overflow: hidden; min-height: 0; }
.dir-sun { position: absolute; right: 17%; top: 11%; width: 62px; height: 62px; border-radius: 50%; background: #ffedcd; box-shadow: 0 0 70px 24px rgba(255,235,200,.45); transition: background .3s; }
.dir-floor { position: absolute; left: -15%; right: -15%; bottom: 0; height: 43%; background: linear-gradient(180deg, var(--floor), #3d3026); overflow: hidden; }
.floor-grid { position: absolute; inset: 0; background: repeating-linear-gradient(90deg, transparent 0 56px, rgba(255,255,255,.08) 57px 58px), repeating-linear-gradient(180deg, transparent 0 38px, rgba(255,255,255,.07) 39px 40px); transform: perspective(240px) rotateX(38deg) scale(1.4); transform-origin: top center; }
.dir-horizon { position: absolute; left: 0; right: 0; bottom: 43%; height: 18%; background: linear-gradient(180deg, transparent, rgba(255,255,255,.24), transparent); pointer-events: none; filter: blur(2px); }
.dir-actor-wrap { position: absolute; transform-origin: center bottom; transition: filter .2s; }
.dir-actor { position: relative; width: 46px; height: 132px; cursor: grab; user-select: none; touch-action: none; }
.dir-actor:active { cursor: grabbing; }
.da-head { position: absolute; left: 50%; top: 0; transform: translateX(-50%); width: 24px; height: 24px; border-radius: 50%; background: #e3d6c9; box-shadow: inset -4px -4px 8px rgba(0,0,0,.12); z-index: 2; }
.da-body { position: absolute; left: 50%; top: 22px; transform: translateX(-50%); width: 28px; height: 48px; border-radius: 12px 12px 8px 8px; box-shadow: inset -4px -3px 8px rgba(0,0,0,.16); z-index: 2; }
.da-legs { position: absolute; left: 50%; top: 64px; transform: translateX(-50%); width: 22px; height: 66px; border-left: 7px solid #4b4540; border-right: 7px solid #4b4540; box-sizing: border-box; }
.dir-actor.walking .da-body { transform: translateX(-50%) rotate(2deg); }
.dir-actor.selected .da-body { outline: 2px solid rgba(255,255,255,.75); outline-offset: 3px; }
.da-shadow { position: absolute; left: 50%; bottom: -4px; transform: translateX(-50%); width: 34px; height: 8px; border-radius: 50%; background: rgba(20,14,10,.28); filter: blur(2px); }
.actor-label { position: absolute; left: 50%; bottom: -25px; transform: translateX(-50%); font-size: 9px; color: rgba(255,255,255,.86); background: rgba(20,16,12,.45); backdrop-filter: blur(4px); border-radius: 4px; padding: 1px 5px; white-space: nowrap; pointer-events: none; }
.camera-frame span { position: absolute; width: 22px; height: 22px; border-color: rgba(255,255,255,.7); border-style: solid; z-index: 15; pointer-events: none; }
.camera-frame span:nth-child(1) { left: 22px; top: 20px; border-width: 1.5px 0 0 1.5px; }
.camera-frame span:nth-child(2) { right: 22px; top: 20px; border-width: 1.5px 1.5px 0 0; }
.camera-frame span:nth-child(3) { left: 22px; bottom: 20px; border-width: 0 0 1.5px 1.5px; }
.camera-frame span:nth-child(4) { right: 22px; bottom: 20px; border-width: 0 1.5px 1.5px 0; }
.camera-frame em { position: absolute; left: 28px; top: 26px; font-style: normal; font-size: 9px; color: rgba(255,255,255,.75); background: rgba(20,16,12,.3); border-radius: 4px; padding: 2px 6px; z-index: 15; }
.dir-hint { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); font-size: 9.5px; color: rgba(255,255,255,.55); background: rgba(20,16,12,.38); backdrop-filter: blur(4px); border-radius: 99px; padding: 4px 10px; white-space: nowrap; }
.dir-timeline { flex-shrink: 0; height: 108px; background: #1e1b18; border-top: 1px solid rgba(255,255,255,.08); padding: 10px 16px 8px; }
.tl-controls { display: flex; align-items: center; gap: 5px; }
.tl-controls > button { width: 25px; height: 25px; border-radius: 7px; display: grid; place-items: center; color: rgba(255,255,255,.7); }
.tl-controls > button:hover { background: rgba(255,255,255,.1); color: #fff; }
.tl-controls .tl-play { background: #fff; color: #171513; }
.tl-controls .tl-play:hover { background: #fff; color: #171513; }
.tl-time { font-size: 10.5px; color: rgba(255,255,255,.65); font-variant-numeric: tabular-nums; margin: 0 5px; }
.tl-controls .tl-key { width: auto; padding: 0 8px; font-size: 10px; display: inline-flex; gap: 3px; color: #ffb496; margin-left: auto; }
.tl-track { position: relative; height: 25px; margin-top: 8px; background: rgba(255,255,255,.08); border-radius: 6px; cursor: pointer; overflow: visible; }
.tl-progress { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(255,106,61,.28); border-radius: 6px 0 0 6px; pointer-events: none; }
.tl-keyframe { position: absolute; top: 50%; transform: translate(-50%, -50%); width: 16px; height: 16px; display: grid; place-items: center; z-index: 2; }
.tl-keyframe i { width: 7px; height: 7px; background: #ffb496; transform: rotate(45deg); border-radius: 1px; display: block; }
.tl-playhead { position: absolute; top: -5px; bottom: -5px; width: 2px; background: #fff; transform: translateX(-1px); pointer-events: none; z-index: 3; border-radius: 2px; }
.tl-playhead::before { content: ''; position: absolute; left: -4px; top: -3px; width: 10px; height: 10px; border-radius: 50%; background: #fff; }
.tl-scale { display: flex; justify-content: space-between; margin-top: 7px; font-size: 8.5px; color: rgba(255,255,255,.38); }

/* poster */
.poster-layout { display: flex; flex: 1; min-height: 0; overflow: hidden; }
.poster-form { width: 280px; flex-shrink: 0; padding: 15px 16px; overflow-y: auto; border-right: 1px solid var(--line); }
.poster-form .form-row { margin-bottom: 11px; }
.poster-form .form-row label { display: block; font-size: 10.5px; font-weight: 600; color: var(--ink-2); margin-bottom: 5px; }
.poster-form .input, .poster-form .textarea { font-size: 12px; padding: 8px 9px; border-radius: 9px; }
.two-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
.color-input { width: 100%; height: 34px; border: 1px solid var(--line); border-radius: 8px; padding: 3px; background: #fff; cursor: pointer; }
.poster-slider { margin-bottom: 9px; }
.poster-slider label { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--muted); margin-bottom: 3px; }
.poster-slider input { width: 100%; accent-color: #1c1a17; }
.poster-checks { display: flex; flex-direction: column; gap: 5px; font-size: 11px; color: var(--ink-2); }
.poster-checks label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.poster-checks input { accent-color: var(--ink); }
.poster-preview-wrap { flex: 1; min-width: 0; background: #f5f2ed; padding: 18px; display: flex; flex-direction: column; align-items: center; justify-content: center; overflow: auto; }
.poster-preview { position: relative; width: min(100%, 480px); aspect-ratio: 4/3; border-radius: 12px; overflow: hidden; box-shadow: 0 16px 40px rgba(30,24,16,.18); background-color: #333; }
.pp-shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(10,8,6,0) 25%, rgba(10,8,6,.5) 58%, #0a0806 100%); }
.pp-content { position: absolute; left: 30px; right: 30px; bottom: 25px; color: #fff; }
.pp-content.center { text-align: center; }
.pp-badge { display: flex; align-items: center; gap: 7px; font-size: 10px; font-weight: 700; letter-spacing: .05em; opacity: .92; margin-bottom: 9px; }
.pp-content.center .pp-badge { justify-content: center; }
.pp-badge i { width: 7px; height: 7px; border-radius: 50%; display: block; }
.pp-content h2 { margin: 0 0 6px; line-height: 1.15; font-weight: 800; letter-spacing: -.02em; text-shadow: 0 2px 14px rgba(0,0,0,.35); overflow-wrap: anywhere; }
.pp-content p { margin: 0 0 10px; font-size: 12px; opacity: .82; line-height: 1.5; }
.pp-line { width: 34px; height: 3px; border-radius: 2px; margin-bottom: 12px; }
.pp-content.center .pp-line { margin-left: auto; margin-right: auto; }
.pp-footer { font-size: 8.5px; letter-spacing: .04em; opacity: .55; }

/* storyboard */
.sb-topline { display: flex; gap: 12px; padding: 12px 20px; border-bottom: 1px solid var(--line); flex-shrink: 0; align-items: flex-end; }
.sb-field { flex: 1; min-width: 0; }
.sb-field > label { display: block; font-size: 10px; font-weight: 600; color: var(--muted); margin-bottom: 5px; }
.sb-field .select { height: 32px; font-size: 11.5px; padding: 0 7px; border-radius: 8px; }
.sb-count { height: 32px; display: flex; align-items: center; font-size: 11.5px; color: var(--ink-2); background: #f8f6f3; border-radius: 8px; padding: 0 10px; white-space: nowrap; }
.sb-shots { flex: 1; overflow-y: auto; padding: 14px 20px; display: flex; flex-direction: column; gap: 9px; background: #fbfaf8; }
.sb-shot { display: flex; gap: 10px; background: #fff; border: 1px solid var(--line); border-radius: 13px; padding: 10px; transition: .15s; }
.sb-shot.running { border-color: #ffb799; background: #fffbf8; }
.sb-shot.done { border-color: #cfe9d9; }
.sb-shot.error { border-color: #f2c8ca; }
.sb-index { width: 54px; flex-shrink: 0; display: flex; flex-direction: column; align-items: center; gap: 1px; }
.sb-index strong { font-size: 15px; font-weight: 800; color: var(--ink); letter-spacing: -.02em; }
.sb-index > span { font-size: 9px; color: var(--muted-2); }
.sb-thumb { width: 50px; height: 36px; border-radius: 7px; background: #f1ede7; overflow: hidden; display: grid; place-items: center; color: var(--muted-2); margin-top: 5px; }
.sb-thumb video { width: 100%; height: 100%; object-fit: cover; }
.sb-shot-main { flex: 1; min-width: 0; }
.sb-shot-main .textarea { font-size: 12px; padding: 8px 9px; border-radius: 9px; background: #fcfbfa; min-height: 66px; resize: vertical; }
.sb-shot-meta { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-top: 7px; }
.sb-shot-meta > label { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: var(--muted); }
.mini-sel { height: 25px; border: 1px solid var(--line); border-radius: 6px; background: #fff; font-size: 10px; padding: 0 4px; outline: none; }
.sb-shot-actions { display: flex; align-items: center; gap: 3px; margin-left: auto; }
.sb-shot-actions .btn { height: 27px; font-size: 10px; padding: 0 7px; border-radius: 7px; gap: 3px; }
.sb-shot-actions .icon-btn { width: 27px; height: 27px; }
.add-shot-btn { border: 1.5px dashed #d8d1c7; border-radius: 12px; height: 42px; display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; color: var(--muted); background: rgba(255,255,255,.4); transition: .15s; flex-shrink: 0; }
.add-shot-btn:hover { border-color: #ffb394; color: var(--accent-deep); background: #fff6f1; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 820px) {
  .dlg-layer { padding: 0; align-items: end; }
  .dlg { width: 100% !important; max-height: 94vh; border-radius: 18px 18px 0 0; height: auto; }
  .director-dlg { height: 94vh; }
  .pick-grid { grid-template-columns: repeat(2, 1fr); padding: 4px 14px 12px; }
  .dir-side { width: 190px; }
  .poster-layout, .dir-layout { flex-direction: column; }
  .poster-form { width: 100%; border-right: 0; border-bottom: 1px solid var(--line); max-height: 250px; }
  .dir-side { width: 100%; border-right: 0; border-bottom: 1px solid var(--line); max-height: 210px; display: flex; flex-wrap: wrap; gap: 8px; overflow-y: auto; }
  .dir-side .dir-sec-title { width: 100%; margin: 0; }
  .dir-side .scene-presets { width: 100%; grid-template-columns: repeat(4, 1fr); }
  .dir-side .dir-range, .dir-camera-box, .actor-list, .actor-sliders { width: calc(50% - 4px); }
}
</style>
