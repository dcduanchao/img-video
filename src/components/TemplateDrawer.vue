<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import {
  X, Search, LibraryBig, Copy, Plus, Replace, Maximize2, Minimize2,
  Pencil, Trash2, Check, FolderPlus, Download, Upload,
} from 'lucide-vue-next'
import { state, applyTemplateToPrompt, toast, uid, nowIso } from '../store.js'
import {
  pickCategoryColor, loadLocalTemplateLib, saveLocalTemplateLib,
  fetchServerTemplateLib, syncServerTemplateLib,
} from '../lib/templates.js'

const initial = loadLocalTemplateLib()
const categories = ref(initial.categories) // [{ id, name, color }]
const items = ref(initial.items)           // [{ id, title, categoryId, tags, prompt, updatedAt }]

const search = ref('')
const activeCatId = ref('all') // 'all' | 'uncategorized' | category.id
const full = ref(false)
const widthPct = ref(Number(localStorage.getItem('wanxiang.templateWidth') || 72))
const importInput = ref(null)

// 分类编辑
const addingCat = ref(false)
const newCatName = ref('')
const renamingCatId = ref('')
const renameCatDraft = ref('')

// 模板新增/编辑弹窗
const editor = ref(null) // { isNew, id, title, categoryId, newCategory, tags, prompt }

let syncTimer = null
function persistLib() {
  const payload = { categories: categories.value, items: items.value }
  saveLocalTemplateLib(payload)
  clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    if (!state.server.ok) return
    syncServerTemplateLib(payload).catch(() => {})
  }, 450)
}

onMounted(async () => {
  if (!state.server.ok) return
  try {
    const remote = await fetchServerTemplateLib()
    if (!items.value.length && !categories.value.length && (remote.items.length || remote.categories.length)) {
      categories.value = remote.categories
      items.value = remote.items
      saveLocalTemplateLib(remote)
    } else if ((items.value.length || categories.value.length) && !remote.items.length && !remote.categories.length) {
      syncServerTemplateLib({ categories: categories.value, items: items.value }).catch(() => {})
    }
  } catch {}
})

watch(widthPct, (v) => localStorage.setItem('wanxiang.templateWidth', String(v)))

/* ------------------------------ 分类管理 ------------------------------ */

function catById(id) {
  return categories.value.find((c) => c.id === id) || null
}
function catNameOf(id) {
  return catById(id)?.name || '未分类'
}
function catColorOf(id) {
  return catById(id)?.color || '#eee9e2'
}
function countInCat(id) {
  if (id === 'all') return items.value.length
  if (id === 'uncategorized') return items.value.filter((x) => !x.categoryId || !catById(x.categoryId)).length
  return items.value.filter((x) => x.categoryId === id).length
}

function createCategory(rawName) {
  const name = String(rawName || '').trim()
  if (!name) return null
  const existing = categories.value.find((c) => c.name.toLowerCase() === name.toLowerCase())
  if (existing) return existing
  const cat = { id: uid('cat'), name, color: pickCategoryColor(categories.value.length) }
  categories.value.push(cat)
  persistLib()
  return cat
}

function submitNewCategory() {
  const name = newCatName.value.trim()
  if (!name) { addingCat.value = false; return }
  const exists = categories.value.some((c) => c.name.toLowerCase() === name.toLowerCase())
  const cat = createCategory(name)
  newCatName.value = ''
  addingCat.value = false
  if (cat) {
    activeCatId.value = cat.id
    toast(exists ? `分类「${cat.name}」已存在，已切换` : `已新建分类「${cat.name}」`, 'success', 1400)
  }
}

function startRenameCat(cat) {
  renamingCatId.value = cat.id
  renameCatDraft.value = cat.name
}
function finishRenameCat() {
  const cat = catById(renamingCatId.value)
  renamingCatId.value = ''
  const next = renameCatDraft.value.trim()
  if (cat && next && next !== cat.name) {
    cat.name = next
    persistLib()
    toast('分类已重命名', 'info', 1200)
  }
}

function deleteCategory(cat) {
  const cnt = countInCat(cat.id)
  const msg = cnt ? `删除分类「${cat.name}」？其中的 ${cnt} 条模板将移至「未分类」。` : `删除分类「${cat.name}」？`
  if (!confirm(msg)) return
  for (const it of items.value) {
    if (it.categoryId === cat.id) it.categoryId = ''
  }
  categories.value = categories.value.filter((c) => c.id !== cat.id)
  if (activeCatId.value === cat.id) activeCatId.value = 'all'
  persistLib()
  toast('已删除分类', 'info', 1200)
}

/* ------------------------------ 模板增删改 ------------------------------ */

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return items.value.filter((it) => {
    if (activeCatId.value === 'uncategorized') {
      if (it.categoryId && catById(it.categoryId)) return false
    } else if (activeCatId.value !== 'all' && it.categoryId !== activeCatId.value) {
      return false
    }
    if (!q) return true
    const hay = `${it.title} ${it.prompt} ${it.tags || ''} ${catNameOf(it.categoryId)}`.toLowerCase()
    return hay.includes(q)
  })
})

function openNewTemplate() {
  editor.value = {
    isNew: true,
    id: uid('tpl'),
    title: '',
    categoryId: activeCatId.value !== 'all' && activeCatId.value !== 'uncategorized' ? activeCatId.value : '',
    newCategory: '',
    tags: '',
    prompt: '',
  }
}
function openEditTemplate(it) {
  editor.value = {
    isNew: false,
    id: it.id,
    title: it.title || '',
    categoryId: it.categoryId || '',
    newCategory: '',
    tags: it.tags || '',
    prompt: it.prompt || '',
  }
}
function saveTemplate() {
  const ed = editor.value
  if (!ed) return
  const prompt = ed.prompt.trim()
  if (!prompt) { toast('请填写提示词内容', 'error'); return }
  let categoryId = ed.categoryId || ''
  if (ed.newCategory?.trim()) {
    const created = createCategory(ed.newCategory.trim())
    if (created) categoryId = created.id
  }
  const title = ed.title.trim() || prompt.slice(0, 20)
  const payload = {
    id: ed.id,
    title,
    categoryId,
    tags: ed.tags.trim(),
    prompt,
    updatedAt: nowIso(),
  }
  if (ed.isNew) {
    items.value.unshift(payload)
  } else {
    const idx = items.value.findIndex((x) => x.id === ed.id)
    if (idx >= 0) items.value[idx] = payload
    else items.value.unshift(payload)
  }
  editor.value = null
  persistLib()
  toast(ed.isNew ? `已添加模板「${title}」` : '模板已更新', 'success', 1400)
}
function deleteTemplate(it) {
  if (!confirm(`确定删除模板「${it.title}」？`)) return
  items.value = items.value.filter((x) => x.id !== it.id)
  persistLib()
  toast('已删除模板', 'info', 1200)
}

/* ------------------------------ 导入 / 导出 JSON ------------------------------ */

const exportModal = ref(null) // { selectedIds: string[] }
const importModal = ref(null) // { text: string }

function openExportModal() {
  if (!items.value.length) { toast('暂无可导出的模板', 'info'); return }
  const initialIds = activeCatId.value === 'all'
    ? items.value.map((x) => x.id)
    : filtered.value.map((x) => x.id)
  exportModal.value = { selectedIds: initialIds.length ? initialIds : items.value.map((x) => x.id) }
}

function toggleExportId(id) {
  const m = exportModal.value
  if (!m) return
  const idx = m.selectedIds.indexOf(id)
  if (idx >= 0) m.selectedIds.splice(idx, 1)
  else m.selectedIds.push(id)
}

function selectExportPreset(mode) {
  const m = exportModal.value
  if (!m) return
  if (mode === 'all') m.selectedIds = items.value.map((x) => x.id)
  else if (mode === 'current') m.selectedIds = filtered.value.map((x) => x.id)
  else if (mode === 'none') m.selectedIds = []
}

function confirmExportJson() {
  const m = exportModal.value
  if (!m || !m.selectedIds.length) { toast('请至少选择 1 条模板', 'info'); return }
  const set = new Set(m.selectedIds)
  const picked = items.value.filter((x) => set.has(x.id))
  const out = picked.map((it) => ({
    title: it.title || '',
    category: catById(it.categoryId)?.name || '',
    description: it.tags || '',
    prompt: it.prompt || '',
  }))
  const data = JSON.stringify(out, null, 2)
  const blob = new Blob([data], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `my-prompt-templates-${new Date().toISOString().slice(0, 10)}.json`
  document.body.appendChild(a); a.click(); a.remove()
  URL.revokeObjectURL(url)
  exportModal.value = null
  toast(`已导出 ${picked.length} 条模板`, 'success', 1500)
}

function openImportModal() {
  importModal.value = { text: '' }
}

function ensureCategoryBatch(rawName, createdCounter) {
  const name = String(rawName || '').trim()
  if (!name) return null
  const existing = categories.value.find((c) => c.name.toLowerCase() === name.toLowerCase())
  if (existing) return existing
  const cat = { id: uid('cat'), name, color: pickCategoryColor(categories.value.length) }
  categories.value.push(cat)
  createdCounter.count++
  return cat
}

function importTemplatesFromText(jsonText) {
  const cleanText = String(jsonText || '').trim()
  if (!cleanText) { toast('请先选择 JSON 文件或粘贴 JSON 内容', 'info'); return false }
  try {
    const parsed = JSON.parse(cleanText)
    const createdCats = { count: 0 }
    const catIdMap = new Map()
    if (Array.isArray(parsed?.categories)) {
      for (const c of parsed.categories) {
        if (!c?.name) continue
        const cat = ensureCategoryBatch(c.name, createdCats)
        if (cat && c.id) catIdMap.set(c.id, cat.id)
      }
    }
    const rawItems = Array.isArray(parsed)
      ? parsed
      : (Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed?.cases) ? parsed.cases : []))
    let added = 0
    for (const r of rawItems) {
      if (!r || typeof r !== 'object') continue
      const prompt = String(r.prompt || '').trim()
      if (!prompt) continue
      let categoryId = r.categoryId ? (catIdMap.get(r.categoryId) || (catById(r.categoryId) ? r.categoryId : '')) : ''
      if (!categoryId && (r.category || r.categoryZh)) {
        const cat = ensureCategoryBatch(r.categoryZh || r.category, createdCats)
        if (cat) categoryId = cat.id
      }
      const desc = String(r.description ?? r.tags ?? r.styles ?? '').trim()
      items.value.unshift({
        id: uid('tpl'),
        title: String(r.title || prompt.slice(0, 20)).trim(),
        categoryId,
        tags: desc,
        prompt,
        updatedAt: nowIso(),
      })
      added++
    }
    if (!added) {
      toast('未找到可导入的有效模板（需包含 prompt 字段）', 'error', 3000)
      return false
    }
    persistLib()
    const catMsg = createdCats.count ? `，新建 ${createdCats.count} 个分类` : ''
    toast(`导入完成：新增 ${added} 条模板${catMsg}`, 'success', 2400)
    return true
  } catch {
    toast('导入失败：JSON 格式无效', 'error', 3200)
    return false
  }
}

async function onImportFile(e) {
  const file = e.target.files?.[0]; e.target.value = ''
  if (!file) return
  try {
    const text = await file.text()
    if (importTemplatesFromText(text)) {
      importModal.value = null
    }
  } catch {
    toast('读取文件失败', 'error')
  }
}

function submitImportPaste() {
  if (!importModal.value) return
  if (importTemplatesFromText(importModal.value.text)) {
    importModal.value = null
  }
}

/* ------------------------------ 使用 / 抽屉交互 ------------------------------ */

function apply(item, mode) {
  applyTemplateToPrompt(item.prompt, mode)
  state.ui.templateDrawer = false
}
async function copy(item) {
  try { await navigator.clipboard.writeText(item.prompt); toast('提示词已复制', 'info', 1300) } catch { toast('复制失败', 'error') }
}
function toggleFull() { full.value = !full.value }
function close() { state.ui.templateDrawer = false }

let dragging = false
function startDrag() {
  dragging = true
  const move = (ev) => {
    const pct = 100 - (ev.clientX / window.innerWidth) * 100
    widthPct.value = Math.max(46, Math.min(98, Math.round(pct)))
  }
  const up = () => { dragging = false; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}
const initials = (name) => String(name || '模').slice(0, 2)
</script>

<template>
  <div class="tpl-layer">
    <div class="tpl-scrim" @click="close"></div>
    <aside class="tpl-drawer" :class="{ full, dragging }" :style="{ width: full ? '100vw' : widthPct + 'vw' }">
      <div class="tpl-resize" title="拖动调整宽度" @pointerdown.prevent="startDrag"></div>

      <header class="tpl-head">
        <div class="tpl-title">
          <div class="tpl-icon"><LibraryBig :size="20" /></div>
          <div>
            <h2>我的提示词模板库 <span>{{ filtered.length }} / {{ items.length }}</span></h2>
            <p>自定义分类与个人提示词 · 自动同步到本机 <code>storage/templates.json</code></p>
          </div>
        </div>
        <div class="tpl-search"><Search :size="15" /><input v-model="search" placeholder="搜索标题、提示词、分类或标签…" autofocus /></div>
        <div class="tpl-head-actions">
          <button class="btn btn-sm" title="导入 JSON 模板（支持文件或粘贴，自动新建不存在的分类）" @click="openImportModal"><Upload :size="13" /> 导入</button>
          <button class="btn btn-sm" :disabled="!items.length" title="选择要导出的模板为 JSON" @click="openExportModal"><Download :size="13" /> 导出</button>
          <button class="btn btn-dark btn-sm" @click="openNewTemplate"><Plus :size="14" /> 新建模板</button>
          <button class="icon-btn" :title="full ? '还原宽度' : '铺满工作区'" @click="toggleFull"><Minimize2 v-if="full" :size="16" /><Maximize2 v-else :size="16" /></button>
          <button class="icon-btn" title="关闭 (Esc)" @click="close"><X :size="18" /></button>
        </div>
      </header>

      <!-- 自定义分类栏 -->
      <div class="tpl-toolbar">
        <div class="cat-scroll">
          <button class="cat-chip" :class="{ active: activeCatId === 'all' }" @click="activeCatId = 'all'">
            全部分类 <em>{{ countInCat('all') }}</em>
          </button>
          <div v-for="c in categories" :key="c.id" class="cat-chip-wrap" :class="{ active: activeCatId === c.id }">
            <template v-if="renamingCatId === c.id">
              <input v-model="renameCatDraft" class="cat-inline-in" autofocus @keyup.enter="finishRenameCat" @blur="finishRenameCat" />
              <button class="cat-mini-btn" @click="finishRenameCat"><Check :size="11" /></button>
            </template>
            <template v-else>
              <button class="cat-chip-main" @click="activeCatId = c.id">
                <i class="cat-dot" :style="{ background: c.color }"></i>
                {{ c.name }} <em>{{ countInCat(c.id) }}</em>
              </button>
              <button class="cat-mini-btn" title="重命名分类" @click.stop="startRenameCat(c)"><Pencil :size="10" /></button>
              <button class="cat-mini-btn danger" title="删除分类" @click.stop="deleteCategory(c)"><Trash2 :size="10" /></button>
            </template>
          </div>
          <button v-if="countInCat('uncategorized') > 0" class="cat-chip" :class="{ active: activeCatId === 'uncategorized' }" @click="activeCatId = 'uncategorized'">
            未分类 <em>{{ countInCat('uncategorized') }}</em>
          </button>

          <div v-if="addingCat" class="cat-add-inline">
            <input v-model="newCatName" class="cat-inline-in" placeholder="输入分类名…" autofocus @keyup.enter="submitNewCategory" @keyup.esc="addingCat = false" />
            <button class="cat-mini-btn" @click="submitNewCategory"><Check :size="12" /></button>
            <button class="cat-mini-btn" @click="addingCat = false"><X :size="12" /></button>
          </div>
          <button v-else class="cat-chip add" @click="addingCat = true"><FolderPlus :size="12" /> 新建分类</button>
        </div>
      </div>

      <div class="tpl-body">
        <div v-if="!filtered.length" class="tpl-empty">
          <LibraryBig :size="30" />
          <strong>{{ items.length ? '当前筛选下没有模板' : '模板库还是空的' }}</strong>
          <span>{{ items.length ? '换一个关键词，或切换到「全部分类」' : '点下方按钮新建分类或添加你的第一条常用提示词模板（也支持导入 JSON）。' }}</span>
          <div class="empty-btns">
            <button class="btn btn-sm" @click="addingCat = true"><FolderPlus :size="13" /> 新建分类</button>
            <button class="btn btn-dark btn-sm" @click="openNewTemplate"><Plus :size="13" /> 新建模板</button>
          </div>
        </div>

        <div v-else class="tpl-grid">
          <article v-for="it in filtered" :key="it.id" class="tpl-card">
            <div class="tpl-cover" :style="{ background: catColorOf(it.categoryId) }">
              <div class="cover-mark">{{ initials(catNameOf(it.categoryId)) }}</div>
              <span class="cover-cat">{{ catNameOf(it.categoryId) }}</span>
              <div class="cover-lines"><i></i><i></i><i></i></div>
            </div>
            <div class="tpl-card-body">
              <div class="tpl-card-top">
                <h3>{{ it.title }}</h3>
                <div class="card-mini-actions">
                  <button class="copy-btn" title="复制提示词" @click="copy(it)"><Copy :size="12" /></button>
                  <button class="copy-btn" title="编辑模板" @click="openEditTemplate(it)"><Pencil :size="12" /></button>
                  <button class="copy-btn danger" title="删除模板" @click="deleteTemplate(it)"><Trash2 :size="12" /></button>
                </div>
              </div>
              <div v-if="it.tags" class="tpl-author">{{ it.tags }}</div>
              <p class="tpl-prompt">{{ it.prompt }}</p>
              <div class="tpl-card-actions">
                <button class="btn btn-sm" @click="apply(it, 'append')"><Plus :size="12" /> 追加</button>
                <button class="btn btn-sm btn-dark" @click="apply(it, 'replace')"><Replace :size="12" /> 替换并填入</button>
              </div>
            </div>
          </article>
        </div>
      </div>

      <!-- 新建 / 编辑模板弹窗 -->
      <div v-if="editor" class="tpl-modal-mask" @click.self="editor = null">
        <div class="tpl-modal">
          <div class="tm-head">
            <h3>{{ editor.isNew ? '新建提示词模板' : '编辑提示词模板' }}</h3>
            <button class="icon-btn" @click="editor = null"><X :size="16" /></button>
          </div>
          <div class="tm-body">
            <label>
              <span>模板标题</span>
              <input v-model="editor.title" class="input" placeholder="例如：实拍电影感特写 / 换装通用词" />
            </label>
            <div class="tm-row">
              <label>
                <span>选择分类</span>
                <select v-model="editor.categoryId" class="input">
                  <option value="">未分类</option>
                  <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.name }}</option>
                </select>
              </label>
              <label>
                <span>或直接新建分类（可选）</span>
                <input v-model="editor.newCategory" class="input" placeholder="填了会自动创建并归入" />
              </label>
            </div>
            <label>
              <span>标签 / 备注（可选）</span>
              <input v-model="editor.tags" class="input" placeholder="例如：人像 · 35mm · 9:16" />
            </label>
            <label>
              <span>提示词正文</span>
              <textarea v-model="editor.prompt" class="textarea" rows="7" placeholder="输入完整提示词内容…"></textarea>
            </label>
          </div>
          <div class="tm-foot">
            <button class="btn btn-sm" @click="editor = null">取消</button>
            <button class="btn btn-dark btn-sm" @click="saveTemplate"><Check :size="14" /> 保存模板</button>
          </div>
        </div>
      </div>

      <!-- 导入模板弹窗（支持选文件或直接粘贴 JSON） -->
      <div v-if="importModal" class="tpl-modal-mask" @click.self="importModal = null">
        <div class="tpl-modal">
          <div class="tm-head">
            <h3>导入提示词模板</h3>
            <button class="icon-btn" @click="importModal = null"><X :size="16" /></button>
          </div>
          <div class="tm-body">
            <div class="tm-import-bar">
              <span>支持上传 <code>.json</code> 文件或直接粘贴 JSON 数组；若 <code>category</code> 分类不存在会自动新建。</span>
              <button class="btn btn-sm" @click="importInput?.click()"><Upload :size="13" /> 选择 JSON 文件</button>
            </div>
            <label>
              <span>粘贴 JSON 数据</span>
              <textarea
                v-model="importModal.text"
                class="textarea mono"
                rows="9"
                placeholder='[
  {
    "title": "饺子2",
    "category": "人物肖像",
    "description": "",
    "prompt": "candid photo"
  }
]'
              ></textarea>
            </label>
          </div>
          <div class="tm-foot">
            <button class="btn btn-sm" @click="importModal = null">取消</button>
            <button class="btn btn-dark btn-sm" :disabled="!importModal.text.trim()" @click="submitImportPaste"><Check :size="14" /> 确认导入</button>
          </div>
        </div>
      </div>

      <!-- 选择导出模板弹窗 -->
      <div v-if="exportModal" class="tpl-modal-mask" @click.self="exportModal = null">
        <div class="tpl-modal">
          <div class="tm-head">
            <h3>选择要导出的模板</h3>
            <button class="icon-btn" @click="exportModal = null"><X :size="16" /></button>
          </div>
          <div class="tm-body">
            <div class="tm-export-bar">
              <div class="tm-export-quick">
                <button type="button" class="btn btn-sm" @click="selectExportPreset('all')">全选</button>
                <button v-if="activeCatId !== 'all'" type="button" class="btn btn-sm" @click="selectExportPreset('current')">仅当前分类</button>
                <button type="button" class="btn btn-sm" @click="selectExportPreset('none')">清空</button>
              </div>
              <span class="tm-export-count">已选 {{ exportModal.selectedIds.length }} / {{ items.length }} 条</span>
            </div>
            <div class="tm-export-list">
              <label
                v-for="it in items"
                :key="it.id"
                class="tm-export-row"
                :class="{ checked: exportModal.selectedIds.includes(it.id) }"
              >
                <input
                  type="checkbox"
                  :checked="exportModal.selectedIds.includes(it.id)"
                  @change="toggleExportId(it.id)"
                />
                <div class="tm-export-info">
                  <div class="tm-export-title">
                    <strong>{{ it.title }}</strong>
                    <span class="tm-export-cat">{{ catNameOf(it.categoryId) }}</span>
                  </div>
                  <p class="tm-export-snippet">{{ it.tags || it.prompt }}</p>
                </div>
              </label>
            </div>
          </div>
          <div class="tm-foot">
            <button class="btn btn-sm" @click="exportModal = null">取消</button>
            <button class="btn btn-dark btn-sm" :disabled="!exportModal.selectedIds.length" @click="confirmExportJson">
              <Download :size="13" /> 导出已选 ({{ exportModal.selectedIds.length }})
            </button>
          </div>
        </div>
      </div>

      <input ref="importInput" type="file" accept=".json,application/json" hidden @change="onImportFile" />
    </aside>
  </div>
</template>

<style scoped>
.tpl-layer { position: fixed; inset: 0; z-index: 300; }
.tpl-scrim { position: absolute; inset: 0; background: var(--scrim); backdrop-filter: blur(4px); }
.tpl-drawer { position: absolute; right: 0; top: 0; bottom: 0; background: var(--bg); box-shadow: -22px 0 60px rgba(0, 0, 0, .22); display: flex; flex-direction: column; z-index: 2; min-width: 0; border-left: 1px solid var(--line); }
.tpl-drawer.full { max-width: 100vw; }
.tpl-drawer.dragging { user-select: none; }
.tpl-resize { position: absolute; left: -3px; top: 0; bottom: 0; width: 7px; cursor: col-resize; z-index: 5; }
.tpl-head { display: flex; align-items: center; gap: 12px; background: var(--panel); padding: 14px 18px; border-bottom: 1px solid var(--line); flex-shrink: 0; flex-wrap: wrap; }
.tpl-title { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
.tpl-icon { width: 38px; height: 38px; border-radius: 11px; background: linear-gradient(135deg, #ff7a45, #ff5430); color: #fff; display: grid; place-items: center; }
.tpl-title h2 { margin: 0; font-size: 16px; font-weight: 800; color: var(--ink); }
.tpl-title h2 span { font-size: 11px; font-weight: 500; color: var(--muted-2); margin-left: 4px; }
.tpl-title p { margin: 2px 0 0; font-size: 10.5px; color: var(--muted); }
.tpl-title code { background: var(--panel-soft); padding: 0 4px; border-radius: 4px; }
.tpl-search { flex: 1; min-width: 160px; max-width: 380px; display: flex; align-items: center; gap: 7px; height: 34px; padding: 0 11px; background: var(--panel-soft); border: 1px solid var(--line); border-radius: 10px; color: var(--muted); margin-left: auto; }
.tpl-search input { border: 0; background: transparent; outline: none; width: 100%; font-size: 12.5px; color: var(--ink); }
.tpl-head-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

.tpl-toolbar { display: flex; align-items: center; gap: 10px; padding: 10px 18px; background: var(--panel); border-bottom: 1px solid var(--line); flex-shrink: 0; }
.cat-scroll { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cat-chip { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border-radius: 99px; border: 1px solid var(--line); background: var(--panel); font-size: 11.5px; color: var(--ink-2); cursor: pointer; }
.cat-chip.active { background: var(--ink); color: var(--panel); border-color: var(--ink); }
.cat-chip.add { border-style: dashed; color: var(--accent, #ff6a3d); border-color: var(--accent-border, #ffb69e); }
.cat-chip em, .cat-chip-main em { font-style: normal; opacity: .65; margin-left: 2px; font-size: 10.5px; }
.cat-chip-wrap { display: inline-flex; align-items: center; height: 28px; padding: 0 6px 0 9px; border-radius: 99px; border: 1px solid var(--line); background: var(--panel); gap: 2px; }
.cat-chip-wrap.active { background: var(--ink); color: var(--panel); border-color: var(--ink); }
.cat-chip-main { display: inline-flex; align-items: center; gap: 5px; border: none; background: transparent; color: inherit; font-size: 11.5px; cursor: pointer; padding: 0 2px; }
.cat-dot { width: 8px; height: 8px; border-radius: 999px; border: 1px solid rgba(0, 0, 0, .12); }
.cat-mini-btn { width: 18px; height: 18px; border-radius: 999px; border: none; background: transparent; color: inherit; opacity: .55; display: grid; place-items: center; cursor: pointer; }
.cat-mini-btn:hover { opacity: 1; background: rgba(128, 128, 128, .18); }
.cat-mini-btn.danger:hover { color: #ef4444; }
.cat-add-inline { display: inline-flex; align-items: center; gap: 3px; height: 28px; padding: 0 6px; border-radius: 99px; border: 1px solid var(--accent-border, #ffb69e); background: var(--panel); }
.cat-inline-in { width: 100px; border: none; outline: none; background: transparent; font-size: 11.5px; color: var(--ink); }

.tpl-body { flex: 1; overflow-y: auto; padding: 14px 18px 26px; }

.tpl-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 90px 20px; color: var(--muted); text-align: center; }
.tpl-empty strong { font-size: 15px; color: var(--ink); }
.tpl-empty span { font-size: 12px; max-width: 420px; }
.empty-btns { display: flex; gap: 8px; margin-top: 6px; }

.tpl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 13px; }
.tpl-card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; box-shadow: var(--shadow-sm); }
.tpl-cover { height: 64px; position: relative; overflow: hidden; padding: 10px 13px; }
.cover-mark { font-size: 34px; font-weight: 800; color: rgba(30, 24, 18, .12); line-height: 1; position: absolute; right: 12px; bottom: -2px; }
.cover-cat { position: absolute; left: 12px; bottom: 10px; font-size: 11px; font-weight: 600; color: rgba(40, 30, 20, .75); background: rgba(255, 255, 255, .6); border-radius: 6px; padding: 1px 7px; }
.cover-lines { position: absolute; right: 14px; top: 12px; display: flex; flex-direction: column; gap: 3px; opacity: .3; }
.cover-lines i { display: block; height: 2px; border-radius: 2px; background: rgba(40, 30, 20, .5); width: 28px; }
.tpl-card-body { padding: 11px 13px 13px; display: flex; flex-direction: column; flex: 1; }
.tpl-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.tpl-card-top h3 { margin: 0; font-size: 13.5px; font-weight: 700; line-height: 1.4; }
.card-mini-actions { display: flex; gap: 3px; flex-shrink: 0; }
.copy-btn { width: 24px; height: 24px; border-radius: 6px; display: grid; place-items: center; color: var(--muted); background: var(--panel-soft); border: none; cursor: pointer; }
.copy-btn:hover { color: var(--ink); background: var(--panel-hover); }
.copy-btn.danger:hover { color: #dc2626; background: rgba(239, 68, 68, .12); }
.tpl-author { font-size: 10.5px; color: var(--muted-2); margin-top: 3px; }
.tpl-prompt { margin: 8px 0 12px; font-size: 12px; line-height: 1.65; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; flex: 1; white-space: pre-wrap; word-break: break-word; }
.tpl-card-actions { display: flex; gap: 6px; justify-content: flex-end; }
.tpl-card-actions .btn { height: 28px; font-size: 11.5px; padding: 0 10px; border-radius: 8px; }

.tpl-modal-mask { position: fixed; inset: 0; z-index: 360; background: rgba(0, 0, 0, .45); display: grid; place-items: center; padding: 20px; }
.tpl-modal { width: min(560px, 94vw); background: var(--panel); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; box-shadow: 0 18px 46px rgba(0, 0, 0, .24); }
.tm-head { display: flex; align-items: center; justify-content: space-between; padding: 13px 16px; border-bottom: 1px solid var(--line); }
.tm-head h3 { margin: 0; font-size: 15px; }
.tm-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 11px; }
.tm-body label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--muted); }
.tm-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.tm-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 11px 16px; border-top: 1px solid var(--line); background: var(--bg); }
.tm-import-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted); background: var(--panel-soft); border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px; }
.tm-import-bar code { background: var(--panel); padding: 1px 4px; border-radius: 4px; font-family: monospace; }
.tm-export-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.tm-export-quick { display: flex; gap: 5px; flex-wrap: wrap; }
.tm-export-count { font-size: 11.5px; color: var(--muted); }
.tm-export-list { display: flex; flex-direction: column; gap: 6px; max-height: 48vh; overflow-y: auto; padding-right: 2px; }
.tm-export-row { display: flex !important; flex-direction: row !important; align-items: flex-start; gap: 9px !important; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--line); background: var(--panel-soft); cursor: pointer; }
.tm-export-row.checked { border-color: rgba(24, 160, 88, .42); background: rgba(24, 160, 88, .06); }
.tm-export-row input[type="checkbox"] { margin-top: 3px; accent-color: var(--accent, #ff6a3d); width: 15px; height: 15px; flex-shrink: 0; }
.tm-export-info { flex: 1; min-width: 0; }
.tm-export-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tm-export-title strong { font-size: 12.5px; color: var(--ink); }
.tm-export-cat { font-size: 10.5px; padding: 1px 6px; border-radius: 99px; background: var(--panel); border: 1px solid var(--line); color: var(--muted); }
.tm-export-snippet { margin: 2px 0 0; font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 760px) {
  .tpl-drawer { width: 100vw !important; }
  .tpl-resize { display: none; }
  .tpl-head { flex-wrap: wrap; gap: 10px; padding: 12px; }
  .tpl-title p { display: none; }
  .tpl-search { order: 3; flex: 1 1 100%; max-width: none; margin-left: 0; }
  .tpl-head-actions { margin-left: auto; }
  .tpl-body { padding: 12px 12px calc(22px + env(safe-area-inset-bottom, 0px)); }
  .tpl-grid { grid-template-columns: 1fr; }
  .tm-row { grid-template-columns: 1fr; }
}
</style>
