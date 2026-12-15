<script setup>
import { computed, reactive, ref } from 'vue'
import {
  Presentation, Upload, Image as ImageIcon, Sparkles, Loader2, Download, Plus, Trash2, X, Check,
  ChevronLeft, ChevronRight, LayoutTemplate, Type, List, Eye, RefreshCw, Wand2, FileText, Palette,
  Layers, GripVertical, Play, AlertCircle, FolderOpen, Save,
} from 'lucide-vue-next'
import { state, srcOf, importImageFiles, toast, uid } from '../store.js'
import { blobToDataUrl } from '../lib/api.js'

const refs = ref([])
const deckTitle = ref('把灵感，讲成一页一页的故事')
const deckSubtitle = ref('由万象放映局 · 图片转可编辑 PPT 生成')
const outline = ref([])
const selectedId = ref('')
const generating = ref(false)
const exporting = ref(false)
const dragging = ref(false)
const fileInput = ref(null)
const previewMode = ref(false)
const currentSlide = ref(0)
const palettes = [
  ['#F5EFE7', '#2B2520', '#FF6A3D'], ['#EEF3F8', '#1E2B3A', '#3D7BFF'], ['#F3F0F8', '#2A223A', '#7C5BD6'],
  ['#EEF6F0', '#1F3229', '#1F9D63'], ['#FBF1E8', '#35261A', '#D9773F'], ['#F2F2F2', '#1B1B1B', '#6B6B6B'],
]
const palette = ref(palettes[0])
const previewSlide = computed(() => outline.value[currentSlide.value] || null)
const hasDeck = computed(() => outline.value.length > 0)

async function addFiles(files) {
  const remain = 12 - refs.value.length
  if (remain <= 0) { toast('最多上传 12 张图片，每张一页', 'info'); return }
  const added = await importImageFiles(files, { max: remain })
  if (added.length) {
    refs.value = [...refs.value, ...added]
    outline.value = []
    toast(`已添加 ${added.length} 张图片，可自动整理页面或先调整顺序`)
  }
}
function onDrop(e) { dragging.value = false; addFiles(e.dataTransfer?.files) }
function removeRef(id) { refs.value = refs.value.filter((r) => r.id !== id); outline.value = outline.value.filter((s) => s.refId !== id) }
function moveRef(i, dir) {
  const j = i + dir; if (j < 0 || j >= refs.value.length) return
  const arr = [...refs.value]; [arr[i], arr[j]] = [arr[j], arr[i]]; refs.value = arr
}
async function dominantColor(ref) {
  try {
    const src = srcOf(ref)
    const img = new Image(); await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = src })
    const c = document.createElement('canvas'); c.width = 40; c.height = 40
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 40, 40)
    const d = ctx.getImageData(0, 0, 40, 40).data; let r = 0, g = 0, b = 0, n = 0
    for (let i = 0; i < d.length; i += 16) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++ }
    r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n)
    return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`
  } catch { return '#7a6a5a' }
}
function fallbackOutline() {
  const generic = [
    ['画面主题', '用一句话说清这页想传达的核心', '观察：画面中的主体与氛围\n亮点：最打动人的细节\n启发：可以延伸到什么'],
    ['内容拆解', '从视觉元素到信息结构', '主体是什么：\n场景与色彩：\n情绪与叙事：'],
    ['延伸思考', '把图片里的想法变成可执行的行动', '我们看到了什么\n为什么重要\n下一步可以怎么做'],
  ]
  return refs.value.map((ref, i) => {
    const base = generic[i % generic.length]
    const name = (ref.name || `第 ${i + 1} 页`).replace(/\.[a-z0-9]+$/i, '')
    return { id: uid('slide'), refId: ref.id, title: i === 0 ? name || base[0] : `${name || base[0]}`, subtitle: base[1], bullets: base[2], accent: palettes[i % palettes.length][2] }
  })
}
async function generateOutline() {
  if (!refs.value.length) { toast('请先上传至少 1 张图片', 'info'); return }
  generating.value = true
  try {
    const old = new Map(outline.value.map((s) => [s.refId, s]))
    const next = []
    for (let i = 0; i < refs.value.length; i++) {
      const ref = refs.value[i]
      const prev = old.get(ref.id)
      const color = await dominantColor(ref)
      if (prev) { next.push({ ...prev, accent: color }); continue }
      const name = (ref.name || `灵感页 ${i + 1}`).replace(/\.[a-z0-9]+$/i, '')
      next.push({
        id: uid('slide'), refId: ref.id, accent: color, imageColor: color,
        title: refs.value.length === 1 ? '视觉灵感拆解' : (i === 0 ? name : `第 ${i + 1} 页 · ${name}`),
        subtitle: '从图片中提炼观点，让每一页都有一条清晰的主线',
        bullets: i === 0 ? '这张图最想传达的核心信息\n它打动人的视觉细节\n可以延展出的故事或观点' : '观察：画面的主体、色彩与构图\n解读：它带来的情绪与联想\n行动：我们下一步可以做什么',
      })
    }
    outline.value = next
    if (!selectedId.value || !next.some((s) => s.id === selectedId.value)) selectedId.value = next[0].id
    palette.value = palettes[next.length % palettes.length]
    toast(`大纲已生成：${next.length} 页内容 + 1 页封面，可逐页编辑`, 'success')
  } finally { generating.value = false }
}
const selectedSlide = computed(() => outline.value.find((s) => s.id === selectedId.value) || null)
function refOfSlide(s) { return refs.value.find((r) => r.id === s.refId) }
function selectSlide(s) { selectedId.value = s.id; currentSlide.value = outline.value.findIndex((x) => x.id === s.id); previewMode.value = false }
function addBlankSlide() {
  if (!refs.value.length) { toast('先上传一张图片，每页需要一个视觉参考', 'info'); return }
  const ref = refs.value[outline.value.length % refs.value.length]
  const s = { id: uid('slide'), refId: ref.id, accent: palette.value[2], title: '新增内容页', subtitle: '点击右侧文字即可编辑', bullets: '要点一\n要点二\n要点三' }
  outline.value.push(s); selectSlide(s)
}
function deleteSlide(s) { outline.value = outline.value.filter((x) => x.id !== s.id); if (!outline.value.length) previewMode.value = false; if (selectedId.value === s.id) selectedId.value = outline.value[0]?.id || '' }
function moveSlide(s, dir) {
  const i = outline.value.findIndex((x) => x.id === s.id), j = i + dir
  if (j < 0 || j >= outline.value.length) return
  const arr = [...outline.value]; [arr[i], arr[j]] = [arr[j], arr[i]]; outline.value = arr
}
async function toDataUrl(ref) {
  const src = srcOf(ref)
  // PptxGenJS 只接受带 base64 头的 data URL；SVG 示例与远程图片统一经 Blob 转换
  if (src.startsWith('data:') && src.includes(';base64,')) return src
  const blob = await (await fetch(src)).blob()
  return await blobToDataUrl(blob)
}
async function exportPptx() {
  if (!hasDeck.value) { toast('请先生成大纲', 'info'); return }
  if (exporting.value) return
  exporting.value = true
  try {
    const mod = await import('pptxgenjs')
    const PptxGenJS = mod.default || mod
    const pptx = new PptxGenJS()
    pptx.layout = 'LAYOUT_16x9'
    pptx.author = '万象放映局'
    pptx.title = deckTitle.value
    const [bg, ink, accent] = palette.value
    // 封面
    const cover = pptx.addSlide()
    cover.background = { color: bg }
    cover.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.18, h: 5.63, fill: { color: accent.replace('#', '') }, line: { color: accent.replace('#', '') } })
    cover.addText('WANXIANG STUDIO · PICTURE TO DECK', { x: 0.75, y: 0.65, w: 8, h: 0.3, fontSize: 10, bold: true, color: accent.replace('#', ''), charSpacing: 2, fontFace: 'Microsoft YaHei' })
    cover.addText(deckTitle.value || '未命名文稿', { x: 0.75, y: 1.55, w: 8.8, h: 1.6, fontSize: 34, bold: true, color: ink.replace('#', ''), fontFace: 'Microsoft YaHei', breakLine: false })
    cover.addText(deckSubtitle.value || '', { x: 0.75, y: 3.25, w: 8.2, h: 0.8, fontSize: 15, color: '7A6C5E', fontFace: 'Microsoft YaHei' })
    cover.addShape(pptx.ShapeType.rect, { x: 0.78, y: 4.35, w: 0.9, h: 0.06, fill: { color: accent.replace('#', '') }, line: { color: accent.replace('#', '') } })
    cover.addText(`${new Date().toLocaleDateString('zh-CN')} · 共 ${outline.value.length + 1} 页`, { x: 0.78, y: 4.65, w: 5, h: 0.3, fontSize: 10, color: '9A8C7C', fontFace: 'Microsoft YaHei' })
    // 内容页
    for (let i = 0; i < outline.value.length; i++) {
      const s = outline.value[i]
      const ref = refOfSlide(s)
      const slide = pptx.addSlide()
      slide.background = { color: 'FBF9F6' }
      const ac = (s.accent || accent).replace('#', '')
      slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 0.12, h: 5.63, fill: { color: ac }, line: { color: ac } })
      slide.addText(String(i + 1).padStart(2, '0'), { x: 0.5, y: 0.42, w: 0.7, h: 0.4, fontSize: 13, bold: true, color: ac, fontFace: 'Microsoft YaHei' })
      slide.addText(s.title || '内容页', { x: 0.5, y: 0.82, w: 5.0, h: 0.85, fontSize: 25, bold: true, color: '201C18', fontFace: 'Microsoft YaHei' })
      slide.addText(s.subtitle || '', { x: 0.5, y: 1.7, w: 4.95, h: 0.55, fontSize: 11.5, color: '7D7165', fontFace: 'Microsoft YaHei' })
      slide.addShape(pptx.ShapeType.rect, { x: 0.52, y: 2.4, w: 0.65, h: 0.055, fill: { color: ac }, line: { color: ac } })
      const bullets = String(s.bullets || '').split(/\n/).map((t) => t.trim()).filter(Boolean)
      if (bullets.length) {
        slide.addText(bullets.map((t) => ({ text: t, options: { bullet: { characterCode: '2022' }, breakLine: true } })), { x: 0.5, y: 2.72, w: 4.95, h: 2.45, fontSize: 13, color: '3F3832', lineSpacingMultiple: 1.25, fontFace: 'Microsoft YaHei' })
      }
      // 图片作为右侧视觉参考（非整页铺底，文字与形状保持可编辑）
      if (ref) {
        try {
          const data = await toDataUrl(ref)
          slide.addImage({ data, x: 5.82, y: 0.55, w: 3.58, h: 4.55, rounding: true, sizing: { type: 'cover', w: 3.58, h: 4.55 } })
        } catch (e) { /* 跳过无法读取的图片 */ }
      }
      slide.addShape(pptx.ShapeType.rect, { x: 5.82, y: 0.55, w: 3.58, h: 4.55, fill: { color: '000000', transparency: 100 }, line: { color: 'E7E1D9', width: 1 } })
      slide.addText('万象放映局 · 图片转可编辑 PPT', { x: 5.82, y: 5.2, w: 3.4, h: 0.22, fontSize: 8, color: 'AA9F93', align: 'right', fontFace: 'Microsoft YaHei' })
    }
    const safeName = (deckTitle.value || '万象放映局作品').replace(/[\\/:*?"<>|]/g, '').slice(0, 28)
    await pptx.writeFile({ fileName: `${safeName}.pptx` })
    toast('可编辑 PPTX 已导出', 'success')
  } catch (e) {
    console.error(e); toast('导出失败：' + (e.message || e), 'error', 4000)
  } finally { exporting.value = false }
}
function resetAll() { refs.value = []; outline.value = []; selectedId.value = ''; previewMode.value = false; fileInput.value && (fileInput.value.value = '') }
</script>

<template>
  <div class="ppt page">
    <div class="page-head">
      <div>
        <h1 class="page-title">图片转 PPT <span class="badge badge-accent" style="vertical-align: middle; margin-left: 6px">可编辑</span></h1>
        <p class="page-sub">上传最多 12 张图片，自动生成可编辑的标题、正文与矢量形状，图片作为右侧视觉参考，整页不以原图铺底。</p>
      </div>
      <div class="ppt-head-actions">
        <button class="btn btn-sm" @click="resetAll"><Trash2 :size="13" /> 清空</button>
      </div>
    </div>

    <div class="ppt-layout">
      <!-- 素材 -->
      <aside class="ppt-left">
        <div class="ppt-sec-title"><span><ImageIcon :size="14" /> 图片素材</span><em>{{ refs.length }}/12</em></div>
        <div class="ppt-drop" :class="{ dragging }" @click="fileInput?.click()" @dragover.prevent="dragging = true" @dragleave.prevent="dragging = false" @drop.prevent="onDrop">
          <Upload :size="20" /><strong>点击或拖入图片</strong><span>每张图片对应一页内容，最多 12 张</span>
        </div>
        <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden @change="addFiles($event.target.files); $event.target.value = ''" />
        <div class="ppt-ref-list">
          <div v-for="(r, i) in refs" :key="r.id" class="ppt-ref" :class="{ active: outline.find(x => x.refId === r.id)?.id === selectedId }" @click="outline.find(x => x.refId === r.id) && selectSlide(outline.find(x => x.refId === r.id))">
            <span class="pr-order">{{ String(i + 1).padStart(2, '0') }}</span>
            <img :src="srcOf(r)" alt="" />
            <div class="pr-name">{{ r.name || '图片 ' + (i + 1) }}</div>
            <div class="pr-actions"><button title="上移" @click.stop="moveRef(i, -1)"><ChevronLeft :size="12" /></button><button title="下移" @click.stop="moveRef(i, 1)"><ChevronRight :size="12" /></button><button title="移除" @click.stop="removeRef(r.id)"><X :size="12" /></button></div>
          </div>
          <div v-if="!refs.length" class="ppt-ref-empty"><ImageIcon :size="24" /><span>还没有图片</span></div>
        </div>
        <div class="ppt-deck-form">
          <div class="ppt-sec-title"><span><Type :size="14" /> 文稿信息</span></div>
          <label>文稿标题</label><input v-model="deckTitle" class="input" maxlength="60" />
          <label style="margin-top: 9px">副标题</label><input v-model="deckSubtitle" class="input" maxlength="80" />
          <div class="ppt-palettes"><span>主题配色</span><div><button v-for="(p, i) in palettes" :key="i" class="palette-btn" :class="{ active: palette === p }" :style="{ background: `linear-gradient(135deg, ${p[0]} 0 55%, ${p[2]} 55% 100%)` }" @click="palette = p"></button></div></div>
        </div>
        <div class="ppt-left-bottom">
          <button class="btn btn-dark btn-lg" style="width: 100%" :disabled="generating || !refs.length" @click="generateOutline"><Loader2 v-if="generating" :size="15" class="spin" /><Wand2 v-else :size="15" /> {{ hasDeck ? '重新整理大纲' : '生成可编辑大纲' }}</button>
        </div>
      </aside>

      <!-- 大纲 / 预览 -->
      <main class="ppt-main">
        <div v-if="!hasDeck" class="ppt-empty">
          <div class="ppt-empty-art"><Presentation :size="36" /></div>
          <h2>把一组图片，变成可以讲述的幻灯片</h2>
          <p>图片只提供视觉参考，标题、正文与形状都是原生可编辑元素。上传图片后生成大纲，再一键导出真正的 <code>.pptx</code> 文件。</p>
          <div class="ppt-features">
            <div><span><Type :size="16" /></span><strong>原生文字</strong><small>标题、正文、项目符号均可编辑</small></div>
            <div><span><LayoutTemplate :size="16" /></span><strong>16:9 版式</strong><small>封面 + 内容页，自动配色</small></div>
            <div><span><Download :size="16" /></span><strong>真实 PPTX</strong><small>在本地浏览器生成并下载</small></div>
          </div>
          <button class="btn btn-dark" @click="fileInput?.click()"><Upload :size="14" /> 上传图片开始</button>
        </div>

        <template v-else>
          <div class="ppt-main-head">
            <div class="pm-tabs">
              <button :class="{ active: !previewMode }" @click="previewMode = false"><FileText :size="14" /> 编辑大纲 <span>{{ outline.length }}</span></button>
              <button :class="{ active: previewMode }" @click="previewMode = true"><Eye :size="14" /> 幻灯片预览</button>
            </div>
            <div class="pm-actions"><button class="btn btn-sm" @click="addBlankSlide"><Plus :size="13" /> 添加页面</button><button class="btn btn-dark btn-sm" :disabled="exporting" @click="exportPptx"><Loader2 v-if="exporting" :size="13" class="spin" /><Download v-else :size="13" /> {{ exporting ? '正在生成 PPTX…' : '导出 .pptx' }}</button></div>
          </div>

          <div v-if="!previewMode" class="ppt-edit">
            <div class="ppt-slide-list">
              <div class="ppt-cover-mini" @click="selectedId = '__cover__'; previewMode = false">
                <div class="pcm-preview" :style="{ background: palette[0], color: palette[1] }"><i :style="{ background: palette[2] }"></i><strong>{{ deckTitle || '未命名文稿' }}</strong><span>{{ deckSubtitle }}</span></div>
                <div class="pcm-info"><strong>封面页</strong><span>标题页 · 自动生成</span></div>
              </div>
              <div v-for="(s, i) in outline" :key="s.id" class="ppt-slide-card" :class="{ active: selectedId === s.id }" @click="selectSlide(s)">
                <div class="psc-preview"><img :src="srcOf(refOfSlide(s))" alt="" /><div class="psc-shade"></div><span class="psc-no">{{ String(i + 1).padStart(2, '0') }}</span><div class="psc-text"><strong>{{ s.title }}</strong><small>{{ s.subtitle }}</small></div><i :style="{ background: s.accent || palette[2] }"></i></div>
                <div class="psc-foot"><div><strong>{{ s.title || '未命名页面' }}</strong><span>内容页 {{ i + 1 }}</span></div><div class="psc-btns"><button title="上移" @click.stop="moveSlide(s, -1)"><ChevronLeft :size="12" /></button><button title="下移" @click.stop="moveSlide(s, 1)"><ChevronRight :size="12" /></button><button title="删除" @click.stop="deleteSlide(s)"><Trash2 :size="12" /></button></div></div>
              </div>
              <button class="ppt-add-slide" @click="addBlankSlide"><Plus :size="16" /> 添加一页</button>
            </div>
            <div class="ppt-editor">
              <template v-if="selectedId === '__cover__'">
                <div class="edit-head"><span class="badge">封面页</span><h3>封面设置</h3></div>
                <div class="form-row"><label>主标题</label><input v-model="deckTitle" class="input" /></div>
                <div class="form-row"><label>副标题</label><input v-model="deckSubtitle" class="input" /></div>
                <div class="edit-tip"><Palette :size="14" /><span>主题配色会应用到封面与所有内容页的色条、序号与项目符号。</span></div>
                <div class="cover-preview" :style="{ background: palette[0], color: palette[1] }"><i :style="{ background: palette[2] }"></i><span class="cp-kicker" :style="{ color: palette[2] }">WANXIANG STUDIO · PICTURE TO DECK</span><h2>{{ deckTitle }}</h2><p>{{ deckSubtitle }}</p></div>
              </template>
              <template v-else-if="selectedSlide">
                <div class="edit-head"><span class="badge">内容页 {{ outline.findIndex(x => x.id === selectedSlide.id) + 1 }} / {{ outline.length }}</span><h3>编辑这一页</h3></div>
                <div class="form-row"><label>页面标题</label><input v-model="selectedSlide.title" class="input" /></div>
                <div class="form-row"><label>副标题 / 一句话说明</label><input v-model="selectedSlide.subtitle" class="input" /></div>
                <div class="form-row"><label>正文要点 <span class="muted">· 每行一条，自动生成项目符号</span></label><textarea v-model="selectedSlide.bullets" class="textarea" rows="6"></textarea></div>
                <div class="color-row"><label>本页强调色</label><input v-model="selectedSlide.accent" type="color" class="color-input" /><span class="color-code">{{ selectedSlide.accent }}</span></div>
                <div class="edit-tip"><ImageIcon :size="14" /><span>右侧会保留原图作为视觉参考，原图不会被铺成整页背景；文字与色块是 PPT 原生对象。</span></div>
              </template>
              <div v-else class="edit-empty"><FileText :size="24" /><span>从左侧选择一页开始编辑</span></div>
            </div>
          </div>

          <div v-else class="ppt-preview">
            <div class="slide-big" :style="{ background: palette[0], color: palette[1] }">
              <template v-if="currentSlide === 0 && !outline[0]">
                <div class="sb-cover"><span :style="{ color: palette[2] }">WANXIANG STUDIO · PICTURE TO DECK</span><h1>{{ deckTitle }}</h1><p>{{ deckSubtitle }}</p><i :style="{ background: palette[2] }"></i></div>
              </template>
              <template v-else-if="previewSlide">
                <div class="sb-accent" :style="{ background: previewSlide.accent || palette[2] }"></div>
                <div class="sb-content"><span class="sb-no" :style="{ color: previewSlide.accent || palette[2] }">{{ String(currentSlide + (outline[0]?.id === previewSlide.id ? 1 : 1)).padStart(2, '0') }}</span><h1>{{ previewSlide.title }}</h1><p class="sb-sub">{{ previewSlide.subtitle }}</p><i class="sb-line" :style="{ background: previewSlide.accent || palette[2] }"></i><ul><li v-for="(b, i) in (previewSlide.bullets || '').split('\n').filter(Boolean)" :key="i">{{ b }}</li></ul></div>
                <div class="sb-image"><img :src="srcOf(refOfSlide(previewSlide))" alt="" /></div>
                <div class="sb-foot">万象放映局 · 图片转可编辑 PPT</div>
              </template>
            </div>
            <div class="preview-nav"><button class="btn btn-sm" :disabled="currentSlide === 0" @click="currentSlide--"><ChevronLeft :size="14" /> 上一页</button><span>{{ currentSlide + 1 }} / {{ outline.length }}</span><button class="btn btn-sm" :disabled="currentSlide >= outline.length - 1" @click="currentSlide++">下一页 <ChevronRight :size="14" /></button></div>
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.ppt { background: #f7f6f3; }
.ppt-head-actions { display: flex; gap: 6px; flex-shrink: 0; }
.ppt-layout { flex: 1; min-height: 0; display: flex; gap: 16px; padding: 2px 24px 22px; overflow: hidden; }
.ppt-left { width: 286px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; padding: 14px 13px 0; overflow: hidden; }
.ppt-sec-title { display: flex; align-items: center; justify-content: space-between; font-size: 11px; font-weight: 700; color: var(--ink-2); margin-bottom: 8px; }
.ppt-sec-title span { display: inline-flex; align-items: center; gap: 5px; }
.ppt-sec-title em { font-style: normal; font-size: 10px; color: var(--muted-2); font-weight: 500; }
.ppt-drop { border: 1.5px dashed #d7cfc4; border-radius: 11px; background: #fbfaf8; padding: 15px 10px; display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; cursor: pointer; color: var(--muted); transition: .15s; }
.ppt-drop:hover, .ppt-drop.dragging { border-color: #ffb395; background: #fff7f2; color: var(--accent-deep); }
.ppt-drop strong { font-size: 11.5px; color: var(--ink-2); }
.ppt-drop span { font-size: 10px; color: var(--muted-2); }
.ppt-ref-list { flex: 1; overflow-y: auto; margin: 10px -3px 10px; padding: 0 3px; display: flex; flex-direction: column; gap: 6px; min-height: 90px; }
.ppt-ref { display: flex; align-items: center; gap: 7px; padding: 5px; border: 1px solid #f0ece6; border-radius: 10px; cursor: pointer; background: #fff; transition: .15s; }
.ppt-ref:hover { border-color: #e3dbd1; }
.ppt-ref.active { border-color: #ffb596; background: #fff8f4; }
.pr-order { font-size: 9px; font-weight: 800; color: var(--accent-deep); width: 19px; text-align: center; flex-shrink: 0; }
.ppt-ref img { width: 46px; height: 34px; object-fit: cover; border-radius: 6px; flex-shrink: 0; background: #f0ece6; }
.pr-name { flex: 1; min-width: 0; font-size: 10.5px; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pr-actions { display: flex; gap: 1px; opacity: 0; transition: .15s; }
.ppt-ref:hover .pr-actions { opacity: 1; }
.pr-actions button { width: 20px; height: 20px; border-radius: 5px; display: grid; place-items: center; color: var(--muted); }
.pr-actions button:hover { background: #f0ece7; color: var(--ink); }
.ppt-ref-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 20px 0; color: var(--muted-2); font-size: 10.5px; }
.ppt-deck-form { border-top: 1px solid #f2efea; padding-top: 11px; flex-shrink: 0; }
.ppt-deck-form label { display: block; font-size: 10px; color: var(--muted); margin-bottom: 4px; }
.ppt-deck-form .input { height: 33px; font-size: 11.5px; padding: 6px 8px; border-radius: 8px; }
.ppt-palettes { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; font-size: 10px; color: var(--muted); }
.ppt-palettes > div { display: flex; gap: 4px; }
.palette-btn { width: 21px; height: 21px; border-radius: 6px; border: 2px solid #fff; box-shadow: 0 0 0 1px #ddd7ce; }
.palette-btn.active { box-shadow: 0 0 0 2px var(--ink); transform: scale(1.08); }
.ppt-left-bottom { border-top: 1px solid #f2efea; padding: 9px 0 11px; margin-top: 10px; flex-shrink: 0; }
.ppt-main { flex: 1; min-width: 0; background: #fff; border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; }
.ppt-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 30px; }
.ppt-empty-art { width: 76px; height: 76px; border-radius: 23px; background: linear-gradient(135deg, #eef1fb, #e4e9f9); color: #5670c9; display: grid; place-items: center; margin-bottom: 13px; }
.ppt-empty h2 { margin: 0; font-size: 21px; font-weight: 800; letter-spacing: -.02em; }
.ppt-empty > p { margin: 8px auto 18px; font-size: 12px; color: var(--muted); line-height: 1.75; max-width: 480px; }
.ppt-empty code { background: #f4f0eb; border-radius: 4px; padding: 1px 5px; font-size: 11px; }
.ppt-features { display: flex; gap: 10px; margin-bottom: 19px; flex-wrap: wrap; justify-content: center; }
.ppt-features > div { width: 160px; background: #fbfaf8; border: 1px solid #f0ece5; border-radius: 12px; padding: 12px; text-align: left; display: flex; flex-direction: column; gap: 3px; }
.ppt-features span { width: 29px; height: 29px; border-radius: 9px; background: #fff; display: grid; place-items: center; color: #5b72c7; margin-bottom: 4px; }
.ppt-features strong { font-size: 12px; }
.ppt-features small { font-size: 10px; color: var(--muted); line-height: 1.5; }
.ppt-main-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 13px 18px; border-bottom: 1px solid var(--line); flex-shrink: 0; flex-wrap: wrap; }
.pm-tabs { display: flex; gap: 4px; }
.pm-tabs button { height: 31px; padding: 0 10px; border-radius: 8px; display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--muted); }
.pm-tabs button:hover { background: #f8f6f3; color: var(--ink); }
.pm-tabs button.active { background: #171614; color: #fff; font-weight: 600; }
.pm-tabs button span { font-size: 9.5px; opacity: .7; }
.pm-actions { display: flex; gap: 5px; }
.ppt-edit { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.ppt-slide-list { flex: 1; min-width: 0; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 9px; background: #fbfaf8; }
.ppt-cover-mini, .ppt-slide-card { border: 1.5px solid var(--line); border-radius: 12px; background: #fff; overflow: hidden; cursor: pointer; transition: .16s; display: flex; align-items: stretch; gap: 10px; padding: 7px; }
.ppt-cover-mini:hover, .ppt-slide-card:hover { border-color: #e1d6ca; }
.ppt-slide-card.active { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(255,106,61,.1); }
.pcm-preview { width: 140px; flex-shrink: 0; aspect-ratio: 16/9; border-radius: 7px; padding: 12px 10px; display: flex; flex-direction: column; justify-content: center; position: relative; overflow: hidden; }
.pcm-preview i { position: absolute; left: 0; top: 0; bottom: 0; width: 4px; }
.pcm-preview strong { font-size: 10.5px; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.pcm-preview span { font-size: 7px; opacity: .6; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pcm-info, .psc-foot { display: flex; flex-direction: column; justify-content: center; gap: 2px; min-width: 0; flex: 1; }
.pcm-info strong, .psc-foot strong { font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pcm-info span, .psc-foot span { font-size: 9.5px; color: var(--muted-2); }
.psc-preview { width: 140px; flex-shrink: 0; aspect-ratio: 16/9; border-radius: 7px; overflow: hidden; position: relative; background: #f0ece6; }
.psc-preview img { width: 100%; height: 100%; object-fit: cover; }
.psc-shade { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(15,12,10,.72), rgba(15,12,10,.14)); }
.psc-no { position: absolute; left: 8px; top: 6px; font-size: 8px; font-weight: 800; color: rgba(255,255,255,.8); }
.psc-text { position: absolute; left: 8px; right: 8px; bottom: 7px; color: #fff; display: flex; flex-direction: column; gap: 1px; }
.psc-text strong { font-size: 9.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.psc-text small { font-size: 7px; opacity: .65; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.psc-preview > i { position: absolute; left: 0; top: 0; bottom: 0; width: 3px; }
.psc-foot { flex-direction: row; align-items: center; justify-content: space-between; gap: 6px; padding: 0 3px; }
.psc-foot > div:first-child { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.psc-btns { display: flex; gap: 1px; flex-shrink: 0; }
.psc-btns button { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; color: var(--muted); }
.psc-btns button:hover { background: #f2eee8; color: var(--ink); }
.ppt-add-slide { height: 36px; border: 1.5px dashed #d8d1c7; border-radius: 10px; display: flex; align-items: center; justify-content: center; gap: 5px; font-size: 11px; color: var(--muted); background: transparent; flex-shrink: 0; }
.ppt-add-slide:hover { border-color: #ffb596; color: var(--accent-deep); background: #fff7f3; }
.ppt-editor { width: 316px; flex-shrink: 0; border-left: 1px solid var(--line); padding: 16px 15px; overflow-y: auto; background: #fff; }
.edit-head { margin-bottom: 13px; }
.edit-head h3 { margin: 6px 0 0; font-size: 15px; font-weight: 800; }
.form-row { margin-bottom: 11px; }
.form-row label { display: block; font-size: 10.5px; font-weight: 600; color: var(--ink-2); margin-bottom: 5px; }
.form-row .input, .form-row .textarea { font-size: 12px; padding: 8px 9px; border-radius: 9px; }
.color-row { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.color-row label { font-size: 10.5px; font-weight: 600; color: var(--ink-2); }
.color-input { width: 44px; height: 29px; border: 1px solid var(--line); border-radius: 7px; padding: 2px; background: #fff; cursor: pointer; }
.color-code { font-size: 10px; color: var(--muted); font-family: Consolas, monospace; }
.edit-tip { display: flex; gap: 6px; font-size: 10.5px; line-height: 1.6; color: #8c765e; background: #fbf7f1; border-radius: 9px; padding: 8px 9px; }
.edit-tip svg { flex-shrink: 0; margin-top: 2px; }
.cover-preview { margin-top: 12px; border-radius: 10px; padding: 16px 14px 16px 20px; position: relative; overflow: hidden; aspect-ratio: 16/10; display: flex; flex-direction: column; justify-content: center; }
.cover-preview > i { position: absolute; left: 0; top: 0; bottom: 0; width: 7px; }
.cp-kicker { font-size: 7px; font-weight: 700; letter-spacing: .08em; margin-bottom: 5px; }
.cover-preview h2 { margin: 0 0 5px; font-size: 16px; font-weight: 800; line-height: 1.25; }
.cover-preview p { margin: 0; font-size: 9px; opacity: .62; }
.edit-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; height: 220px; color: var(--muted-2); font-size: 11.5px; }
.ppt-preview { flex: 1; min-height: 0; overflow-y: auto; padding: 22px; background: #f5f2ed; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; }
.slide-big { width: min(100%, 760px); aspect-ratio: 16/9; border-radius: 13px; position: relative; overflow: hidden; box-shadow: 0 18px 46px rgba(30,24,16,.18); display: flex; }
.sb-cover { padding: 0 50px; display: flex; flex-direction: column; justify-content: center; height: 100%; }
.sb-cover > span { font-size: 9px; font-weight: 700; letter-spacing: .12em; margin-bottom: 12px; }
.sb-cover h1 { margin: 0 0 10px; font-size: clamp(20px, 3vw, 34px); font-weight: 800; line-height: 1.2; max-width: 80%; letter-spacing: -.02em; }
.sb-cover p { margin: 0 0 18px; font-size: 12px; opacity: .6; }
.sb-cover i { width: 44px; height: 4px; border-radius: 2px; display: block; }
.sb-accent { width: 9px; flex-shrink: 0; }
.sb-content { flex: 1; padding: 34px 24px 28px 30px; display: flex; flex-direction: column; min-width: 0; }
.sb-no { font-size: 11px; font-weight: 800; margin-bottom: 10px; }
.sb-content h1 { margin: 0; font-size: clamp(18px, 2.2vw, 27px); font-weight: 800; line-height: 1.25; letter-spacing: -.02em; }
.sb-sub { margin: 7px 0 0; font-size: 11px; opacity: .6; line-height: 1.5; }
.sb-line { width: 30px; height: 3px; border-radius: 2px; margin: 15px 0 12px; display: block; }
.sb-content ul { margin: 0; padding-left: 15px; font-size: 11.5px; line-height: 1.9; opacity: .82; }
.sb-image { width: 36%; flex-shrink: 0; padding: 24px 24px 24px 0; }
.sb-image img { width: 100%; height: 100%; object-fit: cover; border-radius: 8px; box-shadow: 0 8px 22px rgba(30,24,16,.16); }
.sb-foot { position: absolute; right: 24px; bottom: 10px; font-size: 7px; opacity: .35; }
.preview-nav { display: flex; align-items: center; gap: 12px; font-size: 11.5px; color: var(--muted); }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 1100px) { .ppt-editor { width: 270px; } .ppt-left { width: 260px; } }
@media (max-width: 950px) {
  .ppt-layout { padding: 0 14px 18px; flex-direction: column; overflow-y: auto; }
  .ppt-left { width: 100%; flex: none; }
  .ppt-main { overflow: visible; flex: none; min-height: 500px; }
  .ppt-edit { flex-direction: column; }
  .ppt-slide-list { overflow: visible; }
  .ppt-editor { width: 100%; border-left: 0; border-top: 1px solid var(--line); }
  .ppt-preview { padding: 14px; }
}
</style>
