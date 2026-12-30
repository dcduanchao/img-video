<script setup>
import { computed, reactive, ref, watch } from 'vue'
import {
  Settings2, Plus, Pencil, Trash2, Check, Star, KeyRound, Globe, Eye, EyeOff, Copy, Download,
  RotateCcw, Server, Activity, AlertTriangle, X, CheckCircle2, Loader2, PlugZap, Bot, Database,
  Sparkles, ChevronRight, Layers, Film, Image as ImageIcon, Wand2, ShieldCheck, Clock3, CircleDot,
  RefreshCw, ListFilter, MessageSquareText, Search, Workflow, Upload,
} from 'lucide-vue-next'
import { state, imageGroups, videoGroups, textGroups, findChannel, resolveChoice, isComfyVideoWorkflow, toast, persistAll, clearAllData, uid, saveComfySettings } from '../store.js'
import { proxied, authHeaders } from '../lib/api.js'
import { classifyModelIds, extractModelIds } from '../lib/modelClassifier.js'
import {
  ALL_ENHANCE_SYSTEM_PRESETS, ENHANCE_SYSTEM_PRESETS, CUSTOM_SYSTEM_PRESET,
  MAX_SYSTEM_PROMPT_LENGTH,
} from '../lib/promptPresets.js'
import { CHANNEL_PRESETS } from '../lib/presets.js'
import {
  COMFY_CHANNEL_ID, SAMPLE_QWEN_WORKFLOW, parseWorkflowJson, extractWorkflowFields,
  autoDetectMapping, testComfyConnection, freeComfyMemory, rebootComfy,
  fetchComfyWorkflows, fetchComfyUserdataWorkflow,
} from '../lib/comfyui.js'
import { normalizeComfyUrls, parseComfyEndpoints, normalizeComfyEndpointAuth, isComfyChannelId, invalidateComfyHealth } from '../lib/concurrency.js'
import ModelPicker from './ModelPicker.vue'

const tabs = [
  { id: 'channels', name: '渠道配置', icon: PlugZap },
  { id: 'defaults', name: '默认模型', icon: Star },
  { id: 'enhance', name: '提示词增强', icon: Bot },
  { id: 'sysprompts', name: '系统提示词', icon: MessageSquareText },
  { id: 'comfyui', name: 'ComfyUI 工作流', icon: Workflow },
  { id: 'data', name: '数据与诊断', icon: Database },
]
const tab = computed({
  get: () => state.ui.settingsTab || 'channels',
  set: (v) => { state.ui.settingsTab = v },
})

const channelModal = reactive({ open: false, mode: 'add', draft: null, showKey: false, testing: false, pullingModels: false, testResult: '', pullSummary: null, saving: false })
const modelPickerModal = reactive({
  open: false,
  query: '',
  typeFilter: 'all', // 'all' | 'text' | 'image' | 'video' | 'selected'
  items: [], // [{ id, checked, type: 'text' | 'image' | 'video' }]
})
const deleteTarget = ref(null)
const copiedDiag = ref(false)
const resetConfirm = ref(false)

function maskKey(k) { if (!k) return '未填写'; if (k.length <= 8) return '••••••••'; return k.slice(0, 4) + '••••••••' + k.slice(-4) }
function protocolName(p) {
  return { auto: '自动识别', openai: 'OpenAI 兼容', agnes: 'Agnes', dashscope: 'DashScope', google: 'Google 原生', seedream: 'Seedream', minimax: 'MiniMax' }[p] || p || '自动识别'
}
function defaultBadge(c) {
  const out = []
  if (state.settings.defaultImage.channelId === c.id && c.models?.length) out.push('默认生图')
  if (state.settings.defaultVideo.channelId === c.id && c.videoModels?.length) out.push('默认视频')
  if (state.settings.promptEnhance.channelId === c.id && c.textModels?.includes(state.settings.promptEnhance.model)) out.push('默认增强')
  return out
}

const EXTRA_PARAM_PRESETS = [
  { key: 'background', value: 'transparent', label: 'background' },
  { key: 'output_format', value: 'webp', label: 'output_format' },
  { key: 'style', value: 'vivid', label: 'style' },
  { key: 'moderation', value: 'low', label: 'moderation' },
  { key: 'watermark', value: 'false', label: 'watermark' },
  { key: 'guidance_scale', value: '7.5', label: 'guidance_scale' },
  { key: 'steps', value: '28', label: 'steps' },
  { key: 'seed', value: '42', label: 'seed' },
  { key: 'negative_prompt', value: '', label: 'negative_prompt' },
]

function normalizeExtraParamRows(raw) {
  if (Array.isArray(raw)) {
    return raw.filter((r) => r && typeof r === 'object').map((r) => ({
      id: r.id || uid('ep'),
      key: String(r.key || ''),
      value: r.value === undefined || r.value === null ? '' : (typeof r.value === 'object' ? JSON.stringify(r.value) : String(r.value)),
      enabled: r.enabled !== false,
    }))
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([k, v]) => ({
      id: uid('ep'),
      key: String(k),
      value: typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''),
      enabled: true,
    }))
  }
  return []
}

function addChannelExtraParam(key = '', value = '') {
  if (!channelModal.draft) return
  if (!Array.isArray(channelModal.draft.imageExtraParams)) channelModal.draft.imageExtraParams = []
  channelModal.draft.imageExtraParams.push({ id: uid('ep'), key, value, enabled: true })
}

function removeChannelExtraParam(idx) {
  channelModal.draft?.imageExtraParams?.splice(idx, 1)
}

function activeExtraCount(c) {
  return normalizeExtraParamRows(c?.imageExtraParams).filter((r) => r.enabled !== false && r.key.trim()).length
}

function openAdd() {
  const p = CHANNEL_PRESETS[0]
  channelModal.mode = 'add'
  channelModal.draft = {
    id: uid('ch'), name: '自定义 OpenAI', apiUrl: p.apiUrl, apiKey: '',
    protocol: p.protocol || 'auto', modelsText: (p.models || []).join('\n'), videoModelsText: (p.videoModels || []).join('\n'),
    textModelsText: (p.textModels || []).join('\n'), refLimit: 0, maxConcurrent: 3, textContextWindow:32768, textMaxOutputTokens:16384, modelConcurrencyText:'', enabled: true, apiFormat: 'auto',
    imageExtraParams: [],
  }
  channelModal.showKey = false; channelModal.testResult = ''; channelModal.pullSummary = null; channelModal.open = true
}
function openEdit(c) {
  channelModal.mode = 'edit'; channelModal.draft = {
    id: c.id, name: c.name, apiUrl: c.apiUrl || '', apiKey: c.apiKey || '', protocol: c.protocol || 'auto',
    modelsText: (c.models || []).join('\n'), videoModelsText: (c.videoModels || []).join('\n'),
    textModelsText: (c.textModels || []).join('\n'), refLimit: c.refLimit || 0, maxConcurrent: Number(c.maxConcurrent) || 3, textContextWindow:c.textContextWindow||32768, textMaxOutputTokens:c.textMaxOutputTokens||16384, modelLimits:c.modelLimits, modelConcurrencyText:Object.entries(c.modelLimits||{}).filter(([,v])=>Number(v?.maxConcurrent)>0).map(([m,v])=>m+' | '+v.maxConcurrent).join('\n'), enabled: c.enabled !== false,
    imageExtraParams: normalizeExtraParamRows(c.imageExtraParams),
  }
  channelModal.showKey = false; channelModal.testResult = ''; channelModal.pullSummary = null; channelModal.open = true
}
function parseLines(text) { return [...new Set(String(text || '').split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean))] }

function saveChannel() {
  const d = channelModal.draft
  if (!d.name.trim()) { toast('请填写渠道名称', 'error'); return }
  if (!d.apiUrl.trim()) { toast('请填写 API 地址', 'error'); return }
  const models = parseLines(d.modelsText); const videoModels = parseLines(d.videoModelsText); const textModels = parseLines(d.textModelsText)
  if (!models.length && !videoModels.length && !textModels.length) { toast('至少填写一个图像、视频或文本模型', 'error'); return }
  const imageExtraParams = (Array.isArray(d.imageExtraParams) ? d.imageExtraParams : [])
    .map((r) => ({ id: r.id || uid('ep'), key: String(r.key || '').trim(), value: String(r.value ?? ''), enabled: r.enabled !== false }))
    .filter((r) => r.key)
  const modelLimits=Object.fromEntries(Object.entries(d.modelLimits||{}).map(([name,limits])=>{
    const {maxConcurrent,...rest}=limits||{};return [name,rest]
  }))
  for(const line of String(d.modelConcurrencyText||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)){
    const [name,count,...rest]=line.split(/[|｜]/).map(x=>x.trim())
    if(rest.length||![...models,...videoModels,...textModels].includes(name)||!Number.isInteger(Number(count))||Number(count)<1||Number(count)>32){
      toast('模型并发格式错误：请填写已配置模型名称 | 1~32','error');return
    }
    modelLimits[name]={...(modelLimits[name]||{}),maxConcurrent:Number(count)}
  }
  const payload = {
    id: d.id, name: d.name.trim(), apiUrl: d.apiUrl.trim().replace(/\/+$/, ''), apiKey: d.apiKey.trim(), protocol: d.protocol,
    models, videoModels, textModels, refLimit: Number(d.refLimit) || 8, maxConcurrent: Math.max(1, Math.min(32, Math.floor(Number(d.maxConcurrent) || 3))), enabled: d.enabled !== false,
    imageExtraParams,
    textContextWindow:Math.max(2048,Number(d.textContextWindow)||32768), textMaxOutputTokens:Math.max(512,Number(d.textMaxOutputTokens)||16384), modelLimits,
  }
  const idx = state.settings.channels.findIndex((c) => c.id === d.id)
  if (idx >= 0) state.settings.channels[idx] = payload
  else state.settings.channels.push(payload)
  // 提示词增强若选中了被移除的文本模型，自动修复选择
  if (state.settings.promptEnhance.channelId === payload.id && !payload.textModels.includes(state.settings.promptEnhance.model)) {
    state.settings.promptEnhance = {
      ...state.settings.promptEnhance,
      channelId: payload.textModels.length ? payload.id : '',
      model: payload.textModels.length ? payload.textModels[0] : '',
    }
  }
  // 修复默认模型
  if (payload.models.length) {
    const g = imageGroups.value.find((x) => x.id === payload.id)
    if (g && !g.models.includes(state.settings.defaultImage.model)) {
      const dg = imageGroups.value.find((x) => x.id === state.settings.defaultImage.channelId && x.models.includes(state.settings.defaultImage.model))
      if (!dg) state.settings.defaultImage = { channelId: g.id, model: g.models[0] }
    }
  }
  if (payload.videoModels.length) {
    const g = videoGroups.value.find((x) => x.id === payload.id)
    if (g && !g.models.includes(state.settings.defaultVideo.model)) {
      const dg = videoGroups.value.find((x) => x.id === state.settings.defaultVideo.channelId && x.models.includes(state.settings.defaultVideo.model))
      if (!dg) state.settings.defaultVideo = { channelId: g.id, model: g.models[0] }
    }
  }
  channelModal.open = false
  persistAll()
  toast(idx >= 0 ? '渠道已更新' : '渠道已添加')
}

function removeChannel(c) {
  deleteTarget.value = c
}
function confirmRemove() {
  const c = deleteTarget.value
  if (!c) return
  const idx = state.settings.channels.findIndex((x) => x.id === c.id)
  if (idx >= 0) state.settings.channels.splice(idx, 1)
  if (state.settings.defaultImage.channelId === c.id) {
    const g = imageGroups.value[0]; state.settings.defaultImage = g ? { channelId: g.id, model: g.models[0] } : { channelId: '', model: '' }
  }
  if (state.settings.defaultVideo.channelId === c.id) {
    const g = videoGroups.value[0]; state.settings.defaultVideo = g ? { channelId: g.id, model: g.models[0] } : { channelId: '', model: '' }
  }
  if (state.settings.promptEnhance.channelId === c.id) state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId: '', model: '' }
  deleteTarget.value = null
  persistAll()
  toast('渠道已删除')
}

const defaultImageChoice = computed({
  get: () => state.settings.defaultImage,
  set: (v) => { state.settings.defaultImage = { channelId: v.channelId, model: v.model }; if (state.studio.imageChannelId === '' || !findChannel(state.studio.imageChannelId)) { state.studio.imageChannelId = v.channelId; state.studio.imageModel = v.model } persistAll(); toast('默认生图模型已保存') },
})
const defaultVideoChoice = computed({
  get: () => state.settings.defaultVideo,
  set: (v) => { state.settings.defaultVideo = { channelId: v.channelId, model: v.model }; persistAll(); toast('默认视频模型已保存') },
})
const enhanceEnabled = computed(() => textGroups.value.some((g) => g.id === state.settings.promptEnhance.channelId && g.models.includes(state.settings.promptEnhance.model)))
const enhanceChoice = computed({
  get: () => ({ channelId: state.settings.promptEnhance.channelId || '', model: state.settings.promptEnhance.model || '' }),
  set: (v) => { state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId: v.channelId, model: v.model }; persistAll(); toast('提示词增强模型已保存') },
})
const enhanceChannel = computed(() => findChannel(enhanceChoice.value.channelId))
const enhanceChannelKinds = computed(() => {
  const c = enhanceChannel.value
  if (!c) return []
  const kinds = []
  if (c.models?.length) kinds.push(`图像生图（${c.models.length}）`)
  if (c.videoModels?.length) kinds.push(`视频生成（${c.videoModels.length}）`)
  if (c.textModels?.length) kinds.push(`提示词增强（${c.textModels.length}）`)
  return kinds
})
function enableEnhance() {
  const first = textGroups.value[0]
  if (!first) { toast('请先在渠道配置里为渠道拉取或填写文本 / 增强模型', 'info'); return }
  state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId: first.id, model: first.models[0] }
  persistAll()
  toast('已启用对话模型增强，可在上方切换渠道与文本模型')
}

/* ---------------------- 多份系统提示词管理（主 + 辅组合开启） ---------------------- */
const systemPrompts = computed(() => {
  if (!Array.isArray(state.settings.promptEnhance.systemPrompts)) {
    state.settings.promptEnhance.systemPrompts = ENHANCE_SYSTEM_PRESETS.map((p) => ({ ...p, builtin: true }))
  }
  return state.settings.promptEnhance.systemPrompts
})
const activeSysPromptId = computed(() => state.settings.promptEnhance.activeSystemPromptId || '')
const secondarySysPromptId = computed(() => state.settings.promptEnhance.secondarySystemPromptId || '')
const activeSysPrompt = computed(() => systemPrompts.value.find((p) => p.id === activeSysPromptId.value) || null)
const secondarySysPrompt = computed(() => {
  const sid = secondarySysPromptId.value
  if (!sid || sid === activeSysPromptId.value) return null
  return systemPrompts.value.find((p) => p.id === sid) || null
})
const hasActiveSysPrompt = computed(() => !!(activeSysPrompt.value || secondarySysPrompt.value))
const activeSysSummary = computed(() => {
  if (activeSysPrompt.value && secondarySysPrompt.value) {
    return `主:${activeSysPrompt.value.name} + 辅:${secondarySysPrompt.value.name}`
  }
  if (activeSysPrompt.value) return `主:${activeSysPrompt.value.name} · 已开启`
  if (secondarySysPrompt.value) return `辅:${secondarySysPrompt.value.name} · 已开启`
  return '内置默认 · 未开启'
})

const sysModal = reactive({
  open: false,
  mode: 'add', // 'add' | 'edit'
  draft: null,
  saveRole: 'none', // 'none' | 'primary' | 'secondary'
})

function togglePrimarySysPrompt(item) {
  const pe = state.settings.promptEnhance
  if (pe.activeSystemPromptId === item.id) {
    pe.activeSystemPromptId = ''
    pe.systemPromptEnabled = !!(pe.activeSystemPromptId || pe.secondarySystemPromptId)
    persistAll()
    toast(`已取消主提示词「${item.name}」`, 'info', 1600)
  } else {
    pe.activeSystemPromptId = item.id
    if (pe.secondarySystemPromptId === item.id) pe.secondarySystemPromptId = ''
    pe.systemPromptEnabled = true
    persistAll()
    toast(`已设为主提示词「${item.name}」`, 'success', 1600)
  }
}

function toggleSecondarySysPrompt(item) {
  const pe = state.settings.promptEnhance
  if (pe.secondarySystemPromptId === item.id) {
    pe.secondarySystemPromptId = ''
    pe.systemPromptEnabled = !!(pe.activeSystemPromptId || pe.secondarySystemPromptId)
    persistAll()
    toast(`已取消辅提示词「${item.name}」`, 'info', 1600)
  } else {
    pe.secondarySystemPromptId = item.id
    if (pe.activeSystemPromptId === item.id) pe.activeSystemPromptId = ''
    pe.systemPromptEnabled = true
    persistAll()
    toast(`已设为辅提示词「${item.name}」（使用时与主提示词拼接）`, 'success', 1800)
  }
}

function openAddSysPrompt() {
  sysModal.mode = 'add'
  sysModal.draft = { id: uid('sp'), name: '', hint: '', prompt: '', builtin: false }
  sysModal.saveRole = !activeSysPromptId.value ? 'primary' : (!secondarySysPromptId.value ? 'secondary' : 'none')
  sysModal.open = true
}

function openEditSysPrompt(item) {
  sysModal.mode = 'edit'
  sysModal.draft = { id: item.id, name: item.name, hint: item.hint || '', prompt: item.prompt || '', builtin: !!item.builtin }
  sysModal.saveRole = activeSysPromptId.value === item.id
    ? 'primary'
    : (secondarySysPromptId.value === item.id ? 'secondary' : 'none')
  sysModal.open = true
}

function saveSysPrompt() {
  const d = sysModal.draft
  if (!d) return
  const name = d.name.trim()
  const prompt = d.prompt.trim().slice(0, MAX_SYSTEM_PROMPT_LENGTH)
  if (!name) { toast('请填写系统提示词名称', 'error'); return }
  if (!prompt) { toast('请填写系统提示词内容', 'error'); return }
  const list = systemPrompts.value
  const idx = list.findIndex((x) => x.id === d.id)
  const payload = { id: d.id, name, hint: d.hint.trim(), prompt, builtin: !!d.builtin }
  if (idx >= 0) list[idx] = payload
  else list.push(payload)
  const pe = state.settings.promptEnhance
  if (sysModal.saveRole === 'primary') {
    pe.activeSystemPromptId = payload.id
    if (pe.secondarySystemPromptId === payload.id) pe.secondarySystemPromptId = ''
  } else if (sysModal.saveRole === 'secondary') {
    pe.secondarySystemPromptId = payload.id
    if (pe.activeSystemPromptId === payload.id) pe.activeSystemPromptId = ''
  } else {
    if (pe.activeSystemPromptId === payload.id) pe.activeSystemPromptId = ''
    if (pe.secondarySystemPromptId === payload.id) pe.secondarySystemPromptId = ''
  }
  pe.systemPromptEnabled = !!(pe.activeSystemPromptId || pe.secondarySystemPromptId)
  sysModal.open = false
  persistAll()
  toast(idx >= 0 ? '系统提示词已更新' : '系统提示词已添加')
}

function duplicateSysPrompt(item) {
  const copy = {
    id: uid('sp'),
    name: `${item.name}（副本）`,
    hint: item.hint || '',
    prompt: item.prompt || '',
    builtin: false,
  }
  systemPrompts.value.push(copy)
  persistAll()
  toast(`已复制「${copy.name}」`, 'info', 1400)
}

function resetBuiltinSysPrompt(item) {
  const orig = ENHANCE_SYSTEM_PRESETS.find((p) => p.id === item.id)
  if (!orig) return
  item.name = orig.name
  item.hint = orig.hint || ''
  item.prompt = orig.prompt
  persistAll()
  toast(`已恢复默认：${orig.name}`, 'info', 1400)
}

function deleteSysPrompt(item) {
  const list = systemPrompts.value
  const idx = list.findIndex((x) => x.id === item.id)
  if (idx < 0) return
  list.splice(idx, 1)
  const pe = state.settings.promptEnhance
  if (pe.activeSystemPromptId === item.id) pe.activeSystemPromptId = ''
  if (pe.secondarySystemPromptId === item.id) pe.secondarySystemPromptId = ''
  pe.systemPromptEnabled = !!(pe.activeSystemPromptId || pe.secondarySystemPromptId)
  persistAll()
  toast(`已删除「${item.name}」`, 'info', 1400)
}

const sysPromptFileInput = ref(null)
const sysExportModal = reactive({
  open: false,
  selectedIds: [],
})

function openExportSysPrompts() {
  const list = systemPrompts.value
  if (!list.length) { toast('暂无可导出的系统提示词', 'info'); return }
  const customIds = list.filter((p) => !p.builtin).map((p) => p.id)
  sysExportModal.selectedIds = customIds.length ? customIds : list.map((p) => p.id)
  sysExportModal.open = true
}

function toggleExportSysId(id) {
  const idx = sysExportModal.selectedIds.indexOf(id)
  if (idx >= 0) sysExportModal.selectedIds.splice(idx, 1)
  else sysExportModal.selectedIds.push(id)
}

function selectExportSysPreset(mode) {
  const list = systemPrompts.value
  if (mode === 'all') sysExportModal.selectedIds = list.map((p) => p.id)
  else if (mode === 'custom') sysExportModal.selectedIds = list.filter((p) => !p.builtin).map((p) => p.id)
  else if (mode === 'active') sysExportModal.selectedIds = [activeSysPromptId.value, secondarySysPromptId.value].filter((id) => id && list.some((p) => p.id === id))
  else if (mode === 'none') sysExportModal.selectedIds = []
}

function confirmExportSysPrompts() {
  const selectedSet = new Set(sysExportModal.selectedIds)
  const picked = systemPrompts.value.filter((p) => selectedSet.has(p.id))
  if (!picked.length) { toast('请至少选择 1 条系统提示词', 'info'); return }
  const pe = state.settings.promptEnhance
  const payload = {
    type: 'wanxiang-system-prompts',
    version: 1,
    exportedAt: new Date().toISOString(),
    activeSystemPromptId: selectedSet.has(pe.activeSystemPromptId) ? pe.activeSystemPromptId : '',
    secondarySystemPromptId: selectedSet.has(pe.secondarySystemPromptId) ? pe.secondarySystemPromptId : '',
    systemPrompts: picked.map((p) => ({
      id: p.id,
      name: p.name,
      hint: p.hint || '',
      prompt: p.prompt || '',
      builtin: !!p.builtin,
    })),
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `wanxiang-system-prompts-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
  sysExportModal.open = false
  toast(`已导出 ${picked.length} 条系统提示词`, 'success')
}

function triggerImportSysPrompts() {
  sysPromptFileInput.value?.click()
}

async function onSysPromptsFileSelected(e) {
  const file = e.target?.files?.[0]
  if (e.target) e.target.value = ''
  if (!file) return
  try {
    const raw = JSON.parse(await file.text())
    let incoming = null
    let importedPrimary = ''
    let importedSecondary = ''
    if (Array.isArray(raw)) {
      incoming = raw
    } else if (Array.isArray(raw?.systemPrompts)) {
      incoming = raw.systemPrompts
      importedPrimary = String(raw.activeSystemPromptId || '')
      importedSecondary = String(raw.secondarySystemPromptId || '')
    } else if (Array.isArray(raw?.settings?.promptEnhance?.systemPrompts)) {
      const peRaw = raw.settings.promptEnhance
      incoming = peRaw.systemPrompts
      importedPrimary = String(peRaw.activeSystemPromptId || '')
      importedSecondary = String(peRaw.secondarySystemPromptId || '')
    }
    if (!incoming || !incoming.length) {
      toast('未在文件中找到有效的系统提示词列表', 'error', 3200)
      return
    }
    const list = systemPrompts.value
    const idMap = new Map()
    let added = 0
    let updated = 0
    for (const item of incoming) {
      if (!item || typeof item !== 'object') continue
      const name = String(item.name || '').trim()
      const prompt = String(item.prompt || '').trim().slice(0, MAX_SYSTEM_PROMPT_LENGTH)
      if (!name || !prompt) continue
      const hint = String(item.hint || '').trim()
      const oldId = String(item.id || '').trim()
      const existing = (oldId && list.find((x) => x.id === oldId)) || list.find((x) => x.name === name)
      if (existing) {
        existing.name = name
        existing.hint = hint
        existing.prompt = prompt
        if (oldId) idMap.set(oldId, existing.id)
        updated++
      } else {
        const newId = oldId && !list.some((x) => x.id === oldId) ? oldId : uid('sp')
        list.push({ id: newId, name, hint, prompt, builtin: false })
        if (oldId) idMap.set(oldId, newId)
        added++
      }
    }
    if (!added && !updated) {
      toast('文件中没有可导入的有效系统提示词', 'error', 3200)
      return
    }
    const pe = state.settings.promptEnhance
    if (importedPrimary) {
      const mappedP = idMap.get(importedPrimary) || importedPrimary
      if (list.some((x) => x.id === mappedP)) pe.activeSystemPromptId = mappedP
    }
    if (importedSecondary) {
      const mappedS = idMap.get(importedSecondary) || importedSecondary
      if (mappedS !== pe.activeSystemPromptId && list.some((x) => x.id === mappedS)) {
        pe.secondarySystemPromptId = mappedS
      }
    }
    pe.systemPromptEnabled = !!(pe.activeSystemPromptId || pe.secondarySystemPromptId)
    persistAll()
    toast(`导入完成：新增 ${added} 条，更新 ${updated} 条`, 'success', 2600)
  } catch (err) {
    toast(`导入失败：${String(err?.message || err)}`, 'error', 3600)
  }
}

/* ---------------------- ComfyUI 配置与固定工作流 ---------------------- */
const comfyConfig = computed(() => {
  if (!state.settings.comfyui) {
    state.settings.comfyui = { enabled: true, apiUrl: 'http://127.0.0.1:8188', workflows: [] }
  }
  return state.settings.comfyui
})
const comfyTest = reactive({ testing: false, freeing: false, rebooting: false, ok: false, message: '' })

async function doFreeComfy(targetUrl = '') {
  if (comfyTest.freeing) return
  comfyTest.freeing = true
  try {
    const url = targetUrl || comfyConfig.value.apiUrl
    await freeComfyMemory(url)
    comfyTest.ok = true
    comfyTest.message = `已卸载模型并释放显存（${url}）`
    toast('已释放 ComfyUI 显存', 'success')
  } catch (e) {
    comfyTest.ok = false
    comfyTest.message = String(e.message || e)
    toast(comfyTest.message, 'error', 4000)
  } finally {
    comfyTest.freeing = false
  }
}

async function doRebootComfy(targetUrl = '') {
  if (comfyTest.rebooting) return
  const url = targetUrl || comfyConfig.value.apiUrl
  if (!confirm(`确定要重启 ComfyUI（${url}）吗？当前正在执行的任务会被中断。`)) return
  comfyTest.rebooting = true
  comfyTest.ok = false
  comfyTest.message = `正在发送重启指令（${url}）…`
  try {
    const res = await rebootComfy(url, (msg) => { comfyTest.message = msg })
    comfyTest.ok = true
    const parts = [`ComfyUI 已重启并恢复在线（${url}）`]
    if (res.version) parts.push(`ComfyUI ${res.version}`)
    if (res.device) parts.push(res.device)
    comfyTest.message = parts.join(' · ')
    toast('ComfyUI 重启完成', 'success')
  } catch (e) {
    comfyTest.ok = false
    comfyTest.message = String(e.message || e)
    toast(comfyTest.message, 'error', 4800)
  } finally {
    comfyTest.rebooting = false
  }
}
const comfyFileInput = ref(null)
const comfyPull = reactive({
  open: false,
  loading: false,
  error: '',
  historyWorkflows: [],
  savedFiles: [],
  importingFile: '',
})

async function openPullComfyWorkflows() {
  comfyPull.open = true
  comfyPull.loading = true
  comfyPull.error = ''
  try {
    const res = await fetchComfyWorkflows(comfyConfig.value.apiUrl)
    comfyPull.historyWorkflows = res.historyWorkflows
    comfyPull.savedFiles = res.savedFiles
  } catch (e) {
    comfyPull.error = String(e.message || e)
  } finally {
    comfyPull.loading = false
  }
}

function importPulledWorkflowDirect(item, silent = false) {
  const list = comfyConfig.value.workflows
  let name = item.name || 'ComfyUI 工作流'
  const exists = list.find((w) => w.name === name)
  if (exists) {
    exists.jsonText = item.jsonText
    exists.mapping = { ...item.mapping }
    exists.enabled = true
  } else {
    list.push({
      id: uid('wf'),
      name,
      enabled: true,
      randomizeSeed: true,
      jsonText: item.jsonText,
      mapping: { ...item.mapping },
    })
  }
  comfyConfig.value.enabled = true
  persistAll()
  if (!silent) toast(exists ? `已更新工作流「${name}」` : `已导入工作流「${name}」`, 'success')
}

function importAllPulledWorkflows() {
  if (!comfyPull.historyWorkflows.length) return
  for (const item of comfyPull.historyWorkflows) importPulledWorkflowDirect(item, true)
  comfyPull.open = false
  toast(`已一键导入 ${comfyPull.historyWorkflows.length} 个 ComfyUI 工作流`, 'success')
}

function previewPulledWorkflow(item) {
  comfyPull.open = false
  openAddComfyWorkflow(item.name, item.jsonText)
}

async function importSavedComfyFile(relPath) {
  comfyPull.importingFile = relPath
  try {
    const res = await fetchComfyUserdataWorkflow(comfyConfig.value.apiUrl, relPath)
    if (res.isUiFormat) {
      toast('该文件是 ComfyUI 画布格式（非 API 格式）：请在 ComfyUI 中点一次运行，再刷新上方「最近运行」即可一键拉取！', 'info', 4800)
      return
    }
    importPulledWorkflowDirect({ name: res.name, jsonText: res.jsonText, mapping: res.mapping || {} })
  } catch (e) {
    toast(String(e.message || e), 'error', 3600)
  } finally {
    comfyPull.importingFile = ''
  }
}
const comfyModal = reactive({
  open: false,
  mode: 'add',
  draft: null,
  parseError: '',
  fields: [],
})

const comfyUrlsDraft = ref(parseComfyEndpoints(state.settings.comfyui).map((e) => e.raw).join('\n'))
const comfyEndpoints = computed(() => parseComfyEndpoints(comfyConfig.value))
const comfyPoolCount = computed(() => comfyEndpoints.value.length)
const comfyAuthRows = computed(() => comfyEndpoints.value.map(ep => ({
  ...ep, auth: comfyConfig.value.endpointAuth?.find(a => a.url === ep.url),
})))
watch(() => comfyConfig.value.apiUrls, () => {
  comfyUrlsDraft.value = comfyEndpoints.value.map(e => e.raw).join('\n')
}, { deep: true })

function commitComfyUrls() {
  const oldUrls = new Set(comfyEndpoints.value.map(e => e.url))
  const eps = parseComfyEndpoints({ apiUrls: comfyUrlsDraft.value })
  const auth = normalizeComfyEndpointAuth(comfyConfig.value, eps)
  // New nodes are independent and unauthenticated until the user sets a mode.
  for (const a of auth) if (!oldUrls.has(a.url)) a.mode = 'none'
  comfyConfig.value.endpointAuth = auth
  comfyConfig.value.apiUrls = eps.map((e) => e.raw)
  comfyConfig.value.apiUrl = eps[0]?.url || 'http://127.0.0.1:8188'
  comfyUrlsDraft.value = eps.map((e) => e.raw).join('\n')
  persistAll()
}

function changeComfyAuth(url) {
  comfyConfig.value.endpointAuth = normalizeComfyEndpointAuth(comfyConfig.value)
  invalidateComfyHealth(url)
  persistAll()
}

async function saveNodeAuth(url) {
  try {
    changeComfyAuth(url)
    await saveComfySettings()
    toast('该节点认证已保存', 'success')
  } catch (e) {
    toast(String(e.message || e), 'error')
  }
}

async function doTestComfy(targetUrl = '') {
  commitComfyUrls()
  comfyTest.testing = true
  comfyTest.message = ''
  try {
    await saveComfySettings()
    const urls = targetUrl ? [targetUrl] : normalizeComfyUrls(comfyConfig.value)
    urls.forEach(invalidateComfyHealth)
    const results = await Promise.allSettled(urls.map(async (u) => ({ url: u, ...(await testComfyConnection(u)) })))
    const okList = results.filter((r) => r.status === 'fulfilled').map((r) => r.value)
    const failList = results.map((r, i) => (r.status === 'rejected' ? `${urls[i]} (${r.reason?.message || '失败'})` : null)).filter(Boolean)
    if (okList.length === urls.length) {
      comfyTest.ok = true
      const first = okList[0]
      comfyTest.message = urls.length === 1
        ? `连接成功${first.version ? ` · ComfyUI ${first.version}` : ''}${first.device ? ` · ${first.device}` : ''}`
        : `全部 ${okList.length} 台 ComfyUI 在线（总并发 ${okList.length * (Number(comfyConfig.value.perHostConcurrent) || 1)}）`
      toast('ComfyUI 连接成功')
    } else if (okList.length > 0) {
      comfyTest.ok = true
      comfyTest.message = `在线 ${okList.length}/${urls.length} 台；离线：${failList.join('；')}`
    } else {
      comfyTest.ok = false
      comfyTest.message = `全部连接失败：${failList.join('；')}`
    }
  } catch (e) {
    comfyTest.ok = false
    comfyTest.message = `连接失败：${String(e.message || e)}`
  } finally {
    comfyTest.testing = false
  }
}

function refreshComfyModalFields(autoMap = false) {
  const d = comfyModal.draft
  if (!d) return
  if (!d.jsonText?.trim()) {
    comfyModal.parseError = ''
    comfyModal.fields = []
    return
  }
  try {
    const obj = parseWorkflowJson(d.jsonText)
    comfyModal.parseError = ''
    comfyModal.fields = extractWorkflowFields(obj)
    const detected = autoDetectMapping(obj)
    if (autoMap || !d.mapping?.promptPath) {
      d.mapping = detected
    } else {
      d.mapping.imagePaths = detected.imagePaths
      d.mapping.dynamicImageSlot = detected.dynamicImageSlot
    }
  } catch (e) {
    comfyModal.parseError = String(e.message || e)
    comfyModal.fields = []
  }
}

function openAddComfyWorkflow(initialName = '', initialJson = '') {
  comfyModal.mode = 'add'
  comfyModal.draft = {
    id: uid('wf'),
    name: initialName,
    kind: '',
    enabled: true,
    randomizeSeed: true,
    jsonText: initialJson,
    mapping: { promptPath: '', negativePromptPath: '', seedPath: '', batchSizePath: '', aspectRatioPath: '', widthPath: '', heightPath: '', imagePath: '', durationPath: '', framesPath: '', firstFramePath: '', lastFramePath: '' },
  }
  refreshComfyModalFields(true)
  comfyModal.open = true
}

function openEditComfyWorkflow(wf) {
  comfyModal.mode = 'edit'
  comfyModal.draft = {
    id: wf.id,
    name: wf.name,
    kind: wf.kind || '',
    enabled: wf.enabled !== false,
    randomizeSeed: wf.randomizeSeed !== false,
    jsonText: wf.jsonText || '',
    mapping: { promptPath: '', negativePromptPath: '', seedPath: '', batchSizePath: '', aspectRatioPath: '', widthPath: '', heightPath: '', imagePath: '', durationPath: '', framesPath: '', firstFramePath: '', lastFramePath: '', ...(wf.mapping || {}) },
  }
  refreshComfyModalFields(false)
  comfyModal.open = true
}

function loadSampleQwenWorkflow() {
  openAddComfyWorkflow('Qwen Image 2.1 文生图', JSON.stringify(SAMPLE_QWEN_WORKFLOW, null, 2))
}

function triggerImportComfyJson() {
  comfyFileInput.value?.click()
}

async function onComfyFileSelected(e) {
  const file = e.target?.files?.[0]
  if (e.target) e.target.value = ''
  if (!file) return
  try {
    const text = await file.text()
    const baseName = file.name.replace(/\.json$/i, '').replace(/\s*\(\d+\)\s*$/, '').trim() || '新建工作流'
    if (comfyModal.open && comfyModal.draft) {
      if (!comfyModal.draft.name.trim()) comfyModal.draft.name = baseName
      comfyModal.draft.jsonText = text
      refreshComfyModalFields(true)
      toast('已导入工作流 JSON 并自动识别节点字段', 'info', 1800)
    } else {
      openAddComfyWorkflow(baseName, text)
    }
  } catch (err) {
    toast(`读取文件失败：${String(err.message || err)}`, 'error')
  }
}

function saveComfyWorkflow() {
  const d = comfyModal.draft
  if (!d) return
  const name = d.name.trim()
  if (!name) { toast('请填写工作流名称', 'error'); return }
  try {
    parseWorkflowJson(d.jsonText)
  } catch (e) {
    comfyModal.parseError = String(e.message || e)
    toast(comfyModal.parseError, 'error', 3600)
    return
  }
  const list = comfyConfig.value.workflows
  const payload = {
    id: d.id,
    name,
    kind: d.kind || '',
    enabled: d.enabled !== false,
    randomizeSeed: d.randomizeSeed !== false,
    jsonText: d.jsonText.trim(),
    mapping: { ...d.mapping },
  }
  const idx = list.findIndex((x) => x.id === d.id)
  if (idx >= 0) list[idx] = payload
  else list.push(payload)
  comfyModal.open = false
  persistAll()
  toast(idx >= 0 ? '工作流已更新' : '工作流已添加到 ComfyUI 本地分组')
}

function duplicateComfyWorkflow(wf) {
  comfyConfig.value.workflows.push({
    ...JSON.parse(JSON.stringify(wf)),
    id: uid('wf'),
    name: `${wf.name}（副本）`,
  })
  persistAll()
  toast('已复制工作流', 'info', 1400)
}

function deleteComfyWorkflow(wf) {
  const list = comfyConfig.value.workflows
  const idx = list.findIndex((x) => x.id === wf.id)
  if (idx >= 0) list.splice(idx, 1)
  if (state.settings.defaultImage.channelId === COMFY_CHANNEL_ID && state.settings.defaultImage.model === wf.name) {
    const g = imageGroups.value[0]
    state.settings.defaultImage = g ? { channelId: g.id, model: g.models[0] } : { channelId: '', model: '' }
  }
  persistAll()
  toast(`已删除工作流「${wf.name}」`, 'info', 1400)
}

function setComfyAsDefault(wf) {
  comfyConfig.value.enabled = true
  wf.enabled = true
  state.settings.defaultImage = { channelId: COMFY_CHANNEL_ID, model: wf.name }
  state.studio.imageChannelId = COMFY_CHANNEL_ID
  state.studio.imageModel = wf.name
  persistAll()
  toast(`已将「${wf.name}」设为默认生图模型`)
}

function comfyNodeCount(wf) {
  try { return Object.keys(JSON.parse(wf.jsonText || '{}')).length } catch { return 0 }
}

function enableManualDynamicSlot() {
  const d = comfyModal.draft
  if (!d) return
  let firstNodeId = ''
  try {
    const obj = parseWorkflowJson(d.jsonText)
    const entries = Object.entries(obj)
    const found = entries.find(([, n]) => /conditioning|referencetovideo|edit|r2v/i.test(n?.class_type || '')) || entries[0]
    firstNodeId = found ? found[0] : ''
  } catch {}
  d.mapping.dynamicImageSlot = { nodeId: firstNodeId, title: '', prefix: 'images.image_', base: 1, existingCount: 1 }
}

const comfyModalNodeList = computed(() => {
  if (!comfyModal.draft?.jsonText) return []
  try {
    const obj = parseWorkflowJson(comfyModal.draft.jsonText)
    return Object.entries(obj).map(([id, n]) => ({
      id,
      label: `#${id} ${n?._meta?.title || n?.class_type || '节点'}`,
    }))
  } catch {
    return []
  }
})

function comfyMapSummary(wf) {
  const m = wf.mapping || {}
  const tags = []
  const short = (p) => (p && p !== '__off__' ? `#${p.split('.')[0]}` : '')
  if (short(m.promptPath)) tags.push(`提示词 ${short(m.promptPath)}`)
  if (short(m.seedPath)) tags.push(`种子 ${short(m.seedPath)}`)
  if (short(m.durationPath)) tags.push(`时长 ${short(m.durationPath)}`)
  else if (short(m.framesPath)) tags.push(`帧数 ${short(m.framesPath)}`)
  if (short(m.aspectRatioPath)) tags.push(`比例 ${short(m.aspectRatioPath)}`)
  else if (short(m.widthPath || m.heightPath)) tags.push(`宽高 ${short(m.widthPath || m.heightPath)}`)
  if (short(m.batchSizePath)) tags.push(`张数 ${short(m.batchSizePath)}`)
  if (short(m.firstFramePath)) tags.push(`首帧 ${short(m.firstFramePath)}`)
  if (short(m.lastFramePath)) tags.push(`尾帧 ${short(m.lastFramePath)}`)
  if (m.dynamicImageSlot?.nodeId) tags.push(`动态多图 #${m.dynamicImageSlot.nodeId} (1~9张)`)
  else if (Array.isArray(m.imagePaths) && m.imagePaths.length > 1) tags.push(`多图 (${m.imagePaths.length}张)`)
  else if (short(m.imagePath)) tags.push(`参考图 ${short(m.imagePath)}`)
  return tags
}

async function testChannel() {
  const d = channelModal.draft
  if (!d.apiUrl) { channelModal.testResult = '请先填写 API 地址'; return }
  channelModal.testing = true; channelModal.testResult = ''
  try {
    const r = await proxied(`${d.apiUrl.replace(/\/+$/, '')}/models`, { headers: authHeaders({ ...d, apiKey: d.apiKey }) }, 20000)
    if (r.ok) channelModal.testResult = `连接成功 · HTTP ${r.status} · 返回 ${extractModelIds(r.json).length} 个模型`
    else channelModal.testResult = `上游返回 HTTP ${r.status}：${r.json?.error?.message || r.bodyText?.slice(0, 100) || '请检查密钥或地址'}`
  } catch (e) { channelModal.testResult = `连接失败：${String(e.message || e)}` }
  finally { channelModal.testing = false }
}

/** 通过 {apiUrl}/models 拉取模型，弹出可视化模型选择器，支持勾选并逐个指定类型（文本 / 图片 / 视频）。 */
async function pullChannelModels() {
  const d = channelModal.draft
  if (!d.apiUrl.trim()) { toast('请先填写 API 地址', 'info'); return }
  if (channelModal.pullingModels) return
  channelModal.pullingModels = true; channelModal.testResult = ''; channelModal.pullSummary = null
  try {
    const r = await proxied(`${d.apiUrl.replace(/\/+$/, '')}/models`, { headers: authHeaders({ ...d, apiKey: d.apiKey }) }, 30000)
    if (!r.ok) throw new Error(`上游返回 HTTP ${r.status}：${r.json?.error?.message || r.bodyText?.slice(0, 120) || '请检查密钥或地址'}`)
    const ids = extractModelIds(r.json)
    if (!ids.length) throw new Error('上游 /models 没有返回任何模型，请确认地址是否指向兼容 /v1/models 的网关')

    const existingImg = new Set(parseLines(d.modelsText))
    const existingVid = new Set(parseLines(d.videoModelsText))
    const existingTxt = new Set(parseLines(d.textModelsText))
    const classified = classifyModelIds(ids)
    const imgGuess = new Set(classified.image)
    const vidGuess = new Set(classified.video)

    const mergedIds = [...new Set([...ids, ...existingImg, ...existingVid, ...existingTxt])]
    modelPickerModal.items = mergedIds.map((id) => {
      if (existingImg.has(id)) return { id, checked: true, type: 'image' }
      if (existingVid.has(id)) return { id, checked: true, type: 'video' }
      if (existingTxt.has(id)) return { id, checked: true, type: 'text' }
      const guessed = vidGuess.has(id) ? 'video' : (imgGuess.has(id) ? 'image' : 'text')
      return { id, checked: false, type: guessed }
    })
    modelPickerModal.query = ''
    modelPickerModal.typeFilter = 'all'
    modelPickerModal.open = true
  } catch (e) {
    channelModal.testResult = `拉取模型失败：${String(e.message || e)}`
  } finally { channelModal.pullingModels = false }
}

const filteredPickerItems = computed(() => {
  const q = modelPickerModal.query.trim().toLowerCase()
  return modelPickerModal.items.filter((item) => {
    if (modelPickerModal.typeFilter === 'selected' && !item.checked) return false
    if (['text', 'image', 'video'].includes(modelPickerModal.typeFilter) && item.type !== modelPickerModal.typeFilter) return false
    if (q && !item.id.toLowerCase().includes(q)) return false
    return true
  })
})

const pickerCounts = computed(() => {
  let total = 0, image = 0, video = 0, text = 0
  for (const item of modelPickerModal.items) {
    if (!item.checked) continue
    total++
    if (item.type === 'image') image++
    else if (item.type === 'video') video++
    else text++
  }
  return { total, image, video, text }
})

const allFilteredSelected = computed(() => (
  filteredPickerItems.value.length > 0 && filteredPickerItems.value.every((i) => i.checked)
))

function toggleSelectAllFiltered() {
  const target = !allFilteredSelected.value
  for (const item of filteredPickerItems.value) item.checked = target
}

function setPickerItemType(item, type) {
  item.type = type
  item.checked = true
}

function applyPickedModels() {
  const d = channelModal.draft
  if (!d) return
  const images = [], videos = [], texts = []
  for (const item of modelPickerModal.items) {
    if (!item.checked) continue
    if (item.type === 'image') images.push(item.id)
    else if (item.type === 'video') videos.push(item.id)
    else texts.push(item.id)
  }
  d.modelsText = images.join('\n')
  d.videoModelsText = videos.join('\n')
  d.textModelsText = texts.join('\n')
  channelModal.pullSummary = {
    total: modelPickerModal.items.length,
    image: images.length,
    video: videos.length,
    text: texts.length,
    skipped: 0,
    skippedSamples: [],
  }
  channelModal.testResult = `已更新模型列表：图片 ${images.length} 个、视频 ${videos.length} 个、文本 ${texts.length} 个。`
  modelPickerModal.open = false
  toast(`已更新模型列表（共 ${images.length + videos.length + texts.length} 个）`)
}

function copyDiag() {
  const text = state.diagnostics.length
    ? state.diagnostics.map((d) => `[${d.time}] ${d.kind} · ${d.channel || ''} · ${d.model || ''}\n${d.message}`).join('\n\n')
    : '暂无失败诊断记录。'
  navigator.clipboard?.writeText(text).then(() => { copiedDiag.value = true; toast('诊断信息已复制', 'info', 1400); setTimeout(() => copiedDiag.value = false, 1800) }).catch(() => toast('复制失败', 'error'))
}
function exportData() {
  const data = {
    exportedAt: new Date().toISOString(), app: 'wanxiang-studio', settings: state.settings,
    gallery: state.gallery, history: state.history.map((h) => ({ ...h, src: h.src?.startsWith('data:') ? '[data-url]' : h.src })),
    canvases: state.canvases, usage: state.usage,
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `wanxiang-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
  toast('备份文件已导出')
}
function doReset() {
  resetConfirm.value = false
  clearAllData()
  tab.value = 'channels'
  state.studio.imageChannelId = 'local-channel'; state.studio.imageModel = 'gpt-image-2'
  state.studio.vChannelId = ''; state.studio.vModel = ''
}
function keyPresent(c) { return !!(c.apiKey && c.apiKey.length) }
</script>

<template>
  <div class="settings page">
    <div class="page-head">
      <div>
        <h1 class="page-title">设置</h1>
        <p class="page-sub">管理模型渠道、默认模型、提示词增强与本地数据。所有配置保存在当前浏览器。</p>
      </div>
      <div class="head-right"><span class="local-pill"><ShieldCheck :size="13" /> 本机存储 · 密钥不上传</span></div>
    </div>

    <div class="settings-layout">
      <aside class="set-tabs">
        <button v-for="t in tabs" :key="t.id" :class="{ active: tab === t.id }" @click="tab = t.id">
          <span class="tab-ico"><component :is="t.icon" :size="16" /></span><span>{{ t.name }}</span><ChevronRight :size="14" class="chev" />
        </button>
        <div class="set-help">
          <strong>三步开始创作</strong>
          <ol><li>添加模型服务并填写 API Key，可从 /v1/models 拉取并筛选</li><li>分别指定图像、视频与文本（增强）模型</li><li>回到工作台保存并开始生成</li></ol>
        </div>
        <div class="set-server">
          <div><Server :size="14" /> 本地服务</div>
          <span :class="{ ok: state.server.ok }"><i></i>{{ state.server.ok ? '运行中' : '未连接' }}</span>
          <div class="server-line">ffmpeg：{{ state.server.ffmpeg ? '已就绪（视频拼接可用）' : '未检测到' }}</div>
          <div class="server-line">端口：8787 / Vite 代理 5188</div>
        </div>
      </aside>

      <main class="set-main">
        <!-- 渠道 -->
        <template v-if="tab === 'channels'">
          <div class="sec-head">
            <div><h2>模型渠道</h2><p>图像、视频与文本（提示词增强）模型分开管理，同一渠道可同时提供多类模型；每类任务使用各自指定的模型。</p></div>
            <button class="btn btn-dark" @click="openAdd"><Plus :size="15" /> 添加渠道</button>
          </div>
          <div class="channel-grid">
            <article v-for="c in state.settings.channels" :key="c.id" class="channel-card" :class="{ disabled: c.enabled === false }">
              <div class="ch-head">
                <div class="ch-logo" :style="{ background: 'linear-gradient(135deg,#2d2a26,#161412)' }">{{ (c.name || '渠').slice(0, 1) }}</div>
                <div class="ch-title">
                  <h3>{{ c.name }} <span v-if="c.builtin" class="badge">内置</span></h3>
                  <div class="ch-url">{{ c.apiUrl || '未填写 API 地址' }}</div>
                </div>
                <button class="icon-btn" title="编辑渠道" @click="openEdit(c)"><Pencil :size="15" /></button>
              </div>
              <div class="ch-badges">
                <span class="badge">{{ protocolName(c.protocol) }}</span>
                <span v-if="activeExtraCount(c)" class="badge">扩展参数 {{ activeExtraCount(c) }}</span>
                <span v-for="b in defaultBadge(c)" :key="b" class="badge badge-accent"><Star :size="10" fill="currentColor" /> {{ b }}</span>
                <span v-if="c.enabled === false" class="badge badge-red">已停用</span>
              </div>
              <div class="ch-models">
                <div class="ch-model-row"><span class="ch-label"><ImageIcon :size="12" /> 图像模型</span><span class="ch-count">{{ (c.models || []).length }}</span></div>
                <div class="ch-chips">
                  <span v-for="m in (c.models || []).slice(0, 5)" :key="m" class="model-chip">{{ m }}</span>
                  <span v-if="(c.models || []).length > 5" class="model-more">+{{ c.models.length - 5 }}</span>
                  <span v-if="!(c.models || []).length" class="muted small">未配置图像模型</span>
                </div>
                <div class="ch-model-row" style="margin-top: 11px"><span class="ch-label"><Film :size="12" /> 视频模型</span><span class="ch-count">{{ (c.videoModels || []).length }}</span></div>
                <div class="ch-chips">
                  <span v-for="m in (c.videoModels || []).slice(0, 3)" :key="m" class="model-chip video">{{ m }}</span>
                  <span v-if="(c.videoModels || []).length > 3" class="model-more">+{{ c.videoModels.length - 3 }}</span>
                  <span v-if="!(c.videoModels || []).length" class="muted small">未配置视频模型</span>
                </div>
                <div class="ch-model-row" style="margin-top: 11px"><span class="ch-label"><MessageSquareText :size="12" /> 文本 / 增强模型</span><span class="ch-count">{{ (c.textModels || []).length }}</span></div>
                <div class="ch-chips">
                  <span v-for="m in (c.textModels || []).slice(0, 3)" :key="m" class="model-chip text">{{ m }}</span>
                  <span v-if="(c.textModels || []).length > 3" class="model-more">+{{ c.textModels.length - 3 }}</span>
                  <span v-if="!(c.textModels || []).length" class="muted small">未配置文本模型（可在编辑渠道里从 /v1/models 拉取筛选）</span>
                </div>
              </div>
              <div class="ch-foot">
                <div class="key-state" :class="{ has: keyPresent(c) }"><KeyRound :size="12" /> {{ keyPresent(c) ? maskKey(c.apiKey) : '未填写 API Key' }}</div>
                <div class="ch-actions">
                  <button v-if="(c.models || []).length" class="mini-action" title="设为默认生图渠道" @click="state.settings.defaultImage = { channelId: c.id, model: c.models[0] }; persistAll(); toast('已设为默认生图渠道')">设默认生图</button>
                  <button v-if="(c.videoModels || []).length" class="mini-action" title="设为默认视频渠道" @click="state.settings.defaultVideo = { channelId: c.id, model: c.videoModels[0] }; persistAll(); toast('已设为默认视频渠道')">设默认视频</button>
                  <button v-if="(c.textModels || []).length" class="mini-action" title="设为提示词增强渠道（使用其第一个文本模型）" @click="state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId: c.id, model: c.textModels[0] }; persistAll(); toast('已设为默认提示词增强渠道')">设默认增强</button>
                  <button v-if="!c.builtin" class="mini-action danger" title="删除渠道" @click="removeChannel(c)"><Trash2 :size="12" /></button>
                </div>
              </div>
            </article>
            <button class="channel-add-card" @click="openAdd"><Plus :size="22" /><span>添加自定义 OpenAI 渠道</span><small>自建网关、One-API / New API / LiteLLM 等 OpenAI 兼容服务</small></button>
          </div>
        </template>

        <!-- 默认模型 -->
        <template v-else-if="tab === 'defaults'">
          <div class="sec-head"><div><h2>默认模型</h2><p>工作台与画布新建任务时优先使用这里的默认选择。</p></div></div>
          <div class="default-grid">
            <div class="default-card">
              <div class="dc-icon warm"><ImageIcon :size="22" /></div>
              <h3>默认图像模型</h3>
              <p>文生图、图生图、电商套图、服饰穿戴与画布出图默认使用。</p>
              <ModelPicker v-model="defaultImageChoice" :groups="imageGroups" placeholder="选择一个图像模型" />
              <div class="dc-summary"><span>当前渠道</span><strong>{{ findChannel(defaultImageChoice.channelId)?.name || '未选择' }}</strong></div>
              <div class="dc-summary"><span>当前模型</span><strong>{{ defaultImageChoice.model || '未选择' }}</strong></div>
            </div>
            <div class="default-card">
              <div class="dc-icon cool"><Film :size="22" /></div>
              <h3>默认视频模型</h3>
              <p>文生视频、图生视频、首尾帧与画布视频配置节点默认使用。</p>
              <ModelPicker v-model="defaultVideoChoice" :groups="videoGroups" placeholder="选择一个视频模型" />
              <div class="dc-summary"><span>当前渠道</span><strong>{{ findChannel(defaultVideoChoice.channelId)?.name || '未选择' }}</strong></div>
              <div class="dc-summary"><span>当前模型</span><strong>{{ defaultVideoChoice.model || '未选择' }}</strong></div>
            </div>
          </div>
          <div class="info-banner"><Sparkles :size="16" /><div><strong>提示</strong><span>如果当前默认模型所属渠道被停用或删除，系统会自动回退到第一个可用模型；也可以随时在工作台的模型选择器中为单次任务改用其他模型。</span></div></div>
          <div class="sec-head" style="margin-top: 26px"><div><h2>参考图容量</h2><p>渠道未单独设置时，图生图编辑最多发送的参考图张数。</p></div></div>
          <div class="inline-setting"><label>默认参考图上限</label><div class="stepper"><button @click="state.settings.autoRefLimit = Math.max(1, state.settings.autoRefLimit - 1); persistAll()">−</button><span>{{ state.settings.autoRefLimit }} 张</span><button @click="state.settings.autoRefLimit = Math.min(20, state.settings.autoRefLimit + 1); persistAll()">+</button></div><small>单张 ≤10MB、合计 ≤16MB 的限制保持不变</small></div>
        </template>

        <!-- 提示词增强 -->
        <template v-else-if="tab === 'enhance'">
          <div class="sec-head"><div><h2>提示词增强模型</h2><p>渠道可与生图 / 视频共用，但提示词增强使用渠道自己的文本模型目录，独立选择模型、互不冲突。</p></div></div>
          <div class="enhance-card">
            <div class="enhance-left">
              <div class="ec-icon"><Bot :size="22" /></div>
              <h3>对话模型配置</h3>
              <p>选择任意一个支持 <code>/chat/completions</code> 的渠道，并从该渠道的「文本 / 增强模型」里指定模型。未启用时，工作台会回退到本地规则润色，不消耗任何额度。</p>
              <template v-if="enhanceEnabled">
                <div class="form-row">
                  <label>渠道与增强模型 <span class="muted">· 仅显示文本 / 增强模型</span></label>
                  <ModelPicker v-model="enhanceChoice" :groups="textGroups" placeholder="选择提示词增强模型" />
                </div>
                <div class="enhance-channel-box">
                  <div class="ecb-head"><strong>{{ enhanceChannel?.name }}</strong><span>{{ enhanceChannel?.apiUrl }}</span></div>
                  <div class="ecb-kinds"><span v-for="k in enhanceChannelKinds" :key="k" class="chip chip-soft">{{ k }}</span></div>
                  <p v-if="enhanceChannelKinds.length > 1">同一渠道可同时服务多类任务：生图、视频与提示词增强各自使用对应模型目录里的模型，互不影响。</p>
                  <p v-else>在渠道配置里为它添加图像 / 视频模型后，也可以继续用同一渠道做生图或视频。</p>
                </div>
              </template>
              <div v-else class="enhance-empty">
                <p>当前未启用对话模型增强，工作台「智能增强」会使用本地规则润色。</p>
                <div class="enhance-empty-actions">
                  <button class="btn btn-dark" :disabled="!textGroups.length" @click="enableEnhance"><Bot :size="14" /> 启用对话模型增强</button>
                  <button class="btn" @click="tab = 'channels'"><PlugZap :size="14" /> 去渠道配置 / 拉取文本模型</button>
                </div>
                <small v-if="!textGroups.length">还没有渠道包含文本模型：在「渠道配置」添加或编辑渠道时，点击「从 /v1/models 拉取并筛选」，或在「文本 / 增强模型」里手动填写。</small>
                <small v-else>已发现 {{ textGroups.length }} 个可用渠道、{{ textGroups.reduce((n, g) => n + g.models.length, 0) }} 个文本模型，点击上方按钮选择。</small>
              </div>

              <div v-if="enhanceEnabled" class="enhance-actions"><button class="btn btn-dark" @click="toast('提示词增强配置已保存')"><Check :size="14" /> 保存配置</button><button class="btn" @click="state.settings.promptEnhance = { ...state.settings.promptEnhance, channelId: '', model: '' }; persistAll(); toast('已停用对话模型增强，使用本地规则润色', 'info')"><RotateCcw :size="14" /> 停用并恢复本地润色</button></div>
            </div>
            <div class="enhance-right">
              <div class="preview-label">增强效果预览</div>
              <div class="preview-card">
                <span class="pv-tag">输入</span>
                <p>雨夜东京街头，撑伞的人</p>
                <div class="pv-arrow"><Wand2 :size="16" /></div>
                <span class="pv-tag accent">{{ enhanceEnabled ? '对话模型增强后' : '本地润色示例' }}</span>
                <p class="pv-result">雨夜东京街头，撑着透明雨伞的独行者走过湿润的斑马线，珊瑚色与青色霓虹倒映在积水里，低机位广角构图，浅景深，电影级冷暖对比光线，赛博朋克动画电影质感，高细节，35mm 胶片颗粒。</p>
              </div>
              <div class="status-line"><span :class="{ on: enhanceEnabled }"><i></i>{{ enhanceEnabled ? `已启用对话模型增强 · ${enhanceChoice.model}` : '当前使用本地规则润色' }}</span></div>
              <div class="sys-status-line">
                <MessageSquareText :size="12" />
                <span>系统提示词：</span>
                <strong :class="{ on: hasActiveSysPrompt }">{{ activeSysSummary }}</strong>
                <button class="tiny-link" style="margin-left: auto" @click="tab = 'sysprompts'">管理 →</button>
              </div>
            </div>
          </div>
        </template>

        <!-- 系统提示词（独立管理多份，支持 主 + 辅 组合开启） -->
        <template v-else-if="tab === 'sysprompts'">
          <div class="sec-head">
            <div>
              <h2>系统提示词</h2>
              <p>支持同时开启 1 条<strong>主</strong>提示词和 1 条<strong>辅</strong>提示词；「智能增强」时会按 <code>主 + 辅</code> 顺序合并作为 <code>system</code> 消息发送（单次无记忆），全部关闭时使用内置默认。</p>
            </div>
            <div class="comfy-head-actions">
              <button class="btn" title="选择要导出的系统提示词为 JSON" @click="openExportSysPrompts"><Download :size="14" /> 导出</button>
              <button class="btn" title="从 JSON 文件导入并合并系统提示词" @click="triggerImportSysPrompts"><Upload :size="14" /> 导入</button>
              <button class="btn btn-dark" @click="openAddSysPrompt"><Plus :size="15" /> 添加系统提示词</button>
            </div>
          </div>
          <input ref="sysPromptFileInput" type="file" accept=".json,application/json" hidden @change="onSysPromptsFileSelected" />

          <div class="sp-banner" :class="{ active: hasActiveSysPrompt }">
            <MessageSquareText :size="15" />
            <div v-if="activeSysPrompt && secondarySysPrompt">
              当前生效：<strong>主「{{ activeSysPrompt.name }}」</strong> + <strong>辅「{{ secondarySysPrompt.name }}」</strong>
              <span>（请求增强时自动按 主 + 辅 拼接，单次无记忆）</span>
            </div>
            <div v-else-if="activeSysPrompt">
              当前生效：<strong>主「{{ activeSysPrompt.name }}」</strong>
              <span>（可再选 1 条设为「辅」组合使用）</span>
            </div>
            <div v-else-if="secondarySysPrompt">
              当前生效：<strong>辅「{{ secondarySysPrompt.name }}」</strong>
              <span>（可再选 1 条设为「主」组合使用）</span>
            </div>
            <div v-else>
              当前未开启自定义系统提示词 <span>（将使用内置默认系统提示词）</span>
            </div>
          </div>

          <div class="sp-grid">
            <article v-for="item in systemPrompts" :key="item.id" class="sp-card" :class="{ active: activeSysPromptId === item.id, secondary: secondarySysPromptId === item.id }">
              <div class="sp-card-head">
                <div class="sp-card-title">
                  <h3>{{ item.name }}</h3>
                  <div class="sp-badges">
                    <span v-if="activeSysPromptId === item.id" class="badge badge-green">主 · 生效</span>
                    <span v-if="secondarySysPromptId === item.id" class="badge badge-blue">辅 · 生效</span>
                    <span v-if="item.builtin" class="badge">预置</span>
                  </div>
                </div>
                <div class="sp-role-btns">
                  <button
                    type="button"
                    class="sp-role-btn primary"
                    :class="{ active: activeSysPromptId === item.id }"
                    :title="activeSysPromptId === item.id ? '点击取消主提示词' : '设为主提示词（排在前面）'"
                    @click="togglePrimarySysPrompt(item)"
                  >主</button>
                  <button
                    type="button"
                    class="sp-role-btn secondary"
                    :class="{ active: secondarySysPromptId === item.id }"
                    :title="secondarySysPromptId === item.id ? '点击取消辅提示词' : '设为辅提示词（追加在主提示词后面）'"
                    @click="toggleSecondarySysPrompt(item)"
                  >辅</button>
                </div>
              </div>
              <p v-if="item.hint" class="sp-hint">{{ item.hint }}</p>
              <div class="sp-preview mono">{{ item.prompt }}</div>
              <div class="sp-foot">
                <span class="sp-len">{{ (item.prompt || '').length }} 字符</span>
                <div class="sp-actions">
                  <button class="mini-action" @click="openEditSysPrompt(item)"><Pencil :size="11" /> 编辑</button>
                  <button class="mini-action" @click="duplicateSysPrompt(item)"><Copy :size="11" /> 复制</button>
                  <button v-if="item.builtin" class="mini-action" title="恢复预置原文" @click="resetBuiltinSysPrompt(item)"><RotateCcw :size="11" /></button>
                  <button v-else class="mini-action danger" title="删除" @click="deleteSysPrompt(item)"><Trash2 :size="11" /></button>
                </div>
              </div>
            </article>
            <button class="channel-add-card sp-add-card" @click="openAddSysPrompt">
              <Plus :size="22" />
              <span>添加新的系统提示词</span>
              <small>按风格 / 规范拆分为主、辅两份，随时组合开启</small>
            </button>
          </div>
        </template>

        <!-- ComfyUI 工作流 -->
        <template v-else-if="tab === 'comfyui'">
          <div class="sec-head">
            <div>
              <h2>ComfyUI 本地工作流</h2>
              <p>配置本地 ComfyUI 服务并管理固定 API 工作流（Export API Format）；启用后可直接出现在工作台模型选择器「ComfyUI 本地」分组中。</p>
            </div>
            <div class="comfy-head-actions">
              <button class="btn" @click="openPullComfyWorkflows"><RefreshCw :size="14" /> 拉取 ComfyUI 工作流</button>
              <button class="btn" @click="triggerImportComfyJson"><Upload :size="14" /> 导入 JSON</button>
              <button class="btn btn-dark" @click="openAddComfyWorkflow()"><Plus :size="15" /> 添加工作流</button>
            </div>
          </div>

          <div class="comfy-server-card">
            <div class="comfy-server-top">
              <div class="form-row" style="flex: 1; margin: 0">
                <label>ComfyUI 服务地址 <span class="muted">· 每行一个，支持「别名 | 地址」（当前 {{ comfyPoolCount }} 台 · 全部在线时最多并发 {{ comfyPoolCount * (Number(comfyConfig.perHostConcurrent) || 1) }}）</span></label>
                <textarea
                  v-model="comfyUrlsDraft"
                  class="textarea mono"
                  rows="2"
                  placeholder="主卡 | http://192.168.1.10:8188&#10;副卡 | http://192.168.1.11:8188"
                  @blur="commitComfyUrls"
                  @change="commitComfyUrls"
                ></textarea>
              </div>
              <div class="form-row" style="width: 108px; margin: 0">
                <label>单机并发</label>
                <input v-model.number="comfyConfig.perHostConcurrent" type="number" min="1" max="8" class="input" title="每台 ComfyUI 同时执行的任务数（默认 1 防爆显存）" @change="persistAll()" />
              </div>
              <div class="comfy-server-ctrl">
                <label class="toggle-row" style="margin-top: 20px">
                  <input v-model="comfyConfig.enabled" type="checkbox" @change="persistAll()" />
                  <span class="toggle-ui"></span>
                  <span>{{ comfyConfig.enabled ? '已启用（显示在模型列表）' : '已停用' }}</span>
                </label>
                <button class="btn" style="margin-top: 20px" :disabled="comfyTest.testing || comfyTest.rebooting" @click="doTestComfy()">
                  <Loader2 v-if="comfyTest.testing" :size="14" class="spin" />
                  <Globe v-else :size="14" />
                  测试连接
                </button>
                <button class="btn" style="margin-top: 20px" :disabled="comfyTest.freeing || comfyTest.rebooting" title="卸载主节点已加载模型并清理显存缓存" @click="doFreeComfy()">
                  <Loader2 v-if="comfyTest.freeing" :size="14" class="spin" />
                  <Sparkles v-else :size="14" />
                  释放显存
                </button>
                <button class="btn" style="margin-top: 20px" :disabled="comfyTest.rebooting" title="重启主节点 ComfyUI 服务" @click="doRebootComfy()">
                  <Loader2 v-if="comfyTest.rebooting" :size="14" class="spin" />
                  <RotateCcw v-else :size="14" />
                  {{ comfyTest.rebooting ? '重启中…' : '重启 ComfyUI' }}
                </button>
              </div>
            </div>
            <div class="muted small" style="margin-top: 12px">每个节点独立认证。旧配置可沿用 .env；新节点默认无需认证。公网地址建议使用 HTTPS，测试连接可能唤醒云 GPU。</div>
            <div v-for="ep in comfyAuthRows" :key="ep.url" style="margin-top: 10px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg)">
              <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
                <strong>#{{ ep.index + 1 }} {{ ep.name }}</strong>
                <span class="muted mono" style="font-size: 11px; overflow-wrap: anywhere">{{ ep.url }}</span>
                <div style="margin-left: auto; display: flex; flex-wrap: wrap; gap: 6px">
                  <button class="mini-action" :disabled="comfyTest.testing || comfyTest.rebooting" @click="doTestComfy(ep.url)">测试此节点</button>
                  <button class="mini-action" :disabled="comfyTest.freeing" @click="doFreeComfy(ep.url)">清显存</button>
                  <button class="mini-action" :disabled="comfyTest.rebooting" @click="doRebootComfy(ep.url)">重启</button>
                </div>
              </div>
              <template v-if="ep.auth">
                <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; margin-top: 10px">
                  <div class="form-row" style="min-width: 150px; margin: 0">
                    <label>认证方式</label>
                    <select v-model="ep.auth.mode" class="input" @change="changeComfyAuth(ep.url)">
                      <option value="none">无需认证</option>
                      <option value="basic">Basic Auth</option>
                      <option value="bearer">Bearer Token</option>
                      <option value="headers">自定义请求头</option>
                      <option value="legacy">兼容旧 .env / URL 配置</option>
                    </select>
                  </div>
                  <template v-if="ep.auth.mode === 'basic'">
                    <div class="form-row" style="flex: 1; min-width: 130px; margin: 0"><label>用户名</label><input v-model="ep.auth.username" class="input" autocomplete="off" @change="changeComfyAuth(ep.url)" /></div>
                    <div class="form-row" style="flex: 1; min-width: 130px; margin: 0"><label>密码</label><input v-model="ep.auth.password" class="input" type="password" autocomplete="new-password" @change="changeComfyAuth(ep.url)" /></div>
                  </template>
                  <div v-if="ep.auth.mode === 'bearer'" class="form-row" style="flex: 1; min-width: 200px; margin: 0">
                    <label>Token（自动添加 Bearer 前缀）</label>
                    <input v-model="ep.auth.token" class="input" type="password" autocomplete="new-password" placeholder="wk-... 或 Bearer wk-..." @change="changeComfyAuth(ep.url)" />
                  </div>
                  <div v-if="ep.auth.mode === 'headers'" class="form-row" style="flex: 1; min-width: 240px; margin: 0">
                    <label>请求头（每行 Name: Value，勿共享配置备份）</label>
                    <textarea v-model="ep.auth.headers" class="textarea mono" rows="2" autocomplete="off" placeholder="Modal-Key: wk-...&#10;Modal-Secret: ws-..." @change="changeComfyAuth(ep.url)"></textarea>
                  </div>
                  <button class="btn" @click="saveNodeAuth(ep.url)"><Check :size="14" /> 保存认证</button>
                </div>
              </template>
            </div>
            <div v-if="comfyTest.message" class="test-result" :class="{ ok: comfyTest.ok }" style="margin: 10px 0 0">{{ comfyTest.message }}</div>
          </div>

          <div class="comfy-list-head">
            <h3>固定工作流 <span class="badge">{{ comfyConfig.workflows.length }}</span></h3>
            <button class="tiny-link" @click="loadSampleQwenWorkflow">+ 载入示例：Qwen Image 2.1 文生图</button>
          </div>

          <div class="sp-grid">
            <article v-for="wf in comfyConfig.workflows" :key="wf.id" class="sp-card" :class="{ active: wf.enabled !== false && comfyConfig.enabled }">
              <div class="sp-card-head">
                <div class="sp-card-title">
                  <h3>{{ wf.name }}</h3>
                  <div class="sp-badges">
                    <span class="badge" :class="isComfyVideoWorkflow(wf) ? 'badge-accent' : ''">{{ isComfyVideoWorkflow(wf) ? '视频' : '图片' }}</span>
                    <span class="badge">{{ comfyNodeCount(wf) }} 节点</span>
                    <span v-if="isComfyChannelId(state.settings.defaultImage.channelId) && state.settings.defaultImage.model === wf.name" class="badge badge-accent"><Star :size="10" fill="currentColor" /> 默认生图</span>
                    <span v-if="wf.enabled === false" class="badge badge-red">已停用</span>
                  </div>
                </div>
                <label class="toggle-row sp-toggle" title="启用或停用此工作流">
                  <input v-model="wf.enabled" type="checkbox" @change="persistAll()" />
                  <span class="toggle-ui"></span>
                </label>
              </div>
              <div class="comfy-tags">
                <span v-for="tag in comfyMapSummary(wf)" :key="tag" class="model-chip">{{ tag }}</span>
                <span v-if="!comfyMapSummary(wf).length" class="muted small">未绑定字段映射（将按占位符替换）</span>
              </div>
              <div class="sp-foot">
                <span class="sp-len">{{ wf.randomizeSeed !== false ? '随机种子' : '固定种子' }}</span>
                <div class="sp-actions">
                  <button class="mini-action" @click="setComfyAsDefault(wf)">设默认生图</button>
                  <button class="mini-action" @click="openEditComfyWorkflow(wf)"><Pencil :size="11" /> 编辑</button>
                  <button class="mini-action" @click="duplicateComfyWorkflow(wf)"><Copy :size="11" /></button>
                  <button class="mini-action danger" @click="deleteComfyWorkflow(wf)"><Trash2 :size="11" /></button>
                </div>
              </div>
            </article>
            <button class="channel-add-card sp-add-card" @click="triggerImportComfyJson">
              <Upload :size="22" />
              <span>导入 ComfyUI API 工作流 (.json)</span>
              <small>在 ComfyUI 开启 Dev Mode 后点击 Export (API Format) 导出</small>
            </button>
          </div>
          <input ref="comfyFileInput" type="file" accept=".json,application/json" hidden @change="onComfyFileSelected" />
        </template>

        <!-- 数据与诊断 -->
        <template v-else>
          <div class="sec-head"><div><h2>数据与诊断</h2><p>历史、素材库、画布与配置都保存在当前浏览器；失败请求会记录在本页诊断缓冲中。</p></div></div>
          <div class="data-grid">
            <div class="data-card">
              <div class="data-card-head"><div><h3>本地数据</h3><p>共 {{ state.history.length }} 条历史 · {{ state.gallery.length }} 件素材 · {{ state.canvases.length }} 张画布</p></div><Database :size="18" /></div>
              <div class="data-actions">
                <button class="btn" @click="exportData"><Download :size="14" /> 导出 JSON 备份</button>
                <a v-if="state.server.db" class="btn" style="text-decoration: none" href="/api/backup/db" download><Database :size="14" /> 下载 SQLite 数据库</a>
                <button class="btn" @click="resetConfirm = true"><RotateCcw :size="14" /> 清空全部数据</button>
              </div>
              <div class="data-stat-row"><div><span>历史记录</span><strong>{{ state.history.length }}</strong></div><div><span>素材库</span><strong>{{ state.gallery.length }}</strong></div><div><span>画布</span><strong>{{ state.canvases.length }}</strong></div><div><span>已用资产</span><strong>{{ Object.keys(state.assets).length }}</strong></div></div>
            </div>
            <div class="data-card">
              <div class="data-card-head"><div><h3>运行环境</h3><p>本地代理与本机 ffmpeg 检测结果</p></div><Activity :size="18" /></div>
              <div class="env-row"><span>本地 API 服务（8787）</span><span class="status-dot" :class="{ on: state.server.ok }"><i></i>{{ state.server.ok ? '在线' : '未连接' }}</span></div>
              <div class="env-row"><span>ffmpeg 视频拼接</span><span class="status-dot" :class="{ on: state.server.ffmpeg }"><i></i>{{ state.server.ffmpeg ? '可用' : '未安装' }}</span></div>
              <div class="env-row"><span>浏览器</span><span class="muted small">IndexedDB + localStorage</span></div>
              <div class="env-row"><span>上传体积限制</span><span class="muted small">图片单张 10MB · 视频片段 80MB</span></div>
            </div>
          </div>

          <div class="diag-head"><div><h3>失败请求诊断 <span class="badge">{{ state.diagnostics.length }}</span></h3><p>只记录失败请求的渠道、模型与错误摘要，最多 100 条，刷新页面后清空。</p></div><div class="diag-actions"><button class="btn btn-sm" :disabled="!state.diagnostics.length" @click="copyDiag"><Check v-if="copiedDiag" :size="13" /><Copy v-else :size="13" /> {{ copiedDiag ? '已复制' : '复制全部' }}</button><button class="btn btn-sm" :disabled="!state.diagnostics.length" @click="state.diagnostics.splice(0)"><Trash2 :size="13" /> 清空</button></div></div>
          <div class="diag-list">
            <div v-if="!state.diagnostics.length" class="diag-empty"><CheckCircle2 :size="20" /><span>暂无失败请求，一切顺利。</span></div>
            <div v-for="d in state.diagnostics" :key="d.id" class="diag-row">
              <div class="diag-ico"><AlertTriangle :size="15" /></div>
              <div class="diag-main"><div class="diag-title"><span class="badge">{{ d.kind === 'video' ? '视频' : '图像' }}</span><strong>{{ d.channel }}</strong><span>{{ d.model }}</span><time>{{ new Date(d.time).toLocaleTimeString('zh-CN') }}</time></div><p>{{ d.message }}</p></div>
            </div>
          </div>
        </template>
      </main>
    </div>

    <!-- 渠道编辑 -->
    <Transition name="fade">
      <div v-if="channelModal.open" class="modal-scrim" @click.self="channelModal.open = false">
        <div class="channel-modal">
          <div class="modal-head"><div><h3>{{ channelModal.mode === 'edit' ? '编辑渠道' : '添加渠道' }}</h3><p>一个渠道可同时用于图像、视频与提示词增强，每类模型独立指定、互不影响。API 密钥只保存在当前浏览器。</p></div><button class="icon-btn" @click="channelModal.open = false"><X :size="18" /></button></div>
          <div class="modal-body">
            <div class="form-grid two">
              <div class="form-row"><label>渠道名称</label><input v-model="channelModal.draft.name" class="input" placeholder="例如：我的 OpenAI 网关" /></div>
              <div class="form-row"><label>接口协议</label><select v-model="channelModal.draft.protocol" class="select"><option value="auto">自动识别（按模型 ID）</option><option value="openai">通用 OpenAI 兼容</option><option value="agnes">Agnes</option><option value="dashscope">阿里云百炼 DashScope</option><option value="seedream">火山 Seedream</option><option value="minimax">MiniMax 原生</option><option value="google">Google Gemini 原生</option></select></div>
            </div>
            <div class="form-grid two">
              <div class="form-row"><label>API 地址</label><input v-model="channelModal.draft.apiUrl" class="input mono" placeholder="https://api.example.com/v1" /></div>
              <div class="form-row"><label>API Key <span class="muted">· 可选（本地网关可留空）</span></label><div class="key-input"><input v-model="channelModal.draft.apiKey" :type="channelModal.showKey ? 'text' : 'password'" class="input" placeholder="sk-…" autocomplete="off" /><button class="icon-btn" @click="channelModal.showKey = !channelModal.showKey"><EyeOff v-if="channelModal.showKey" :size="15" /><Eye v-else :size="15" /></button></div></div>
            </div>
            <div class="pull-row">
              <button class="btn btn-sm" :disabled="channelModal.pullingModels" @click="pullChannelModels"><Loader2 v-if="channelModal.pullingModels" :size="13" class="spin" /><ListFilter v-else :size="13" /> {{ channelModal.pullingModels ? '正在拉取 /v1/models…' : '从 /v1/models 选择模型' }}</button>
              <span>拉取全部可用模型，勾选并指定每个模型的类型（文本 / 图片 / 视频），使用时自动按类型过滤</span>
            </div>
            <div class="form-grid two">
              <div class="form-row"><label>图像模型 <span class="muted">· 每行一个，可留空</span></label><textarea v-model="channelModal.draft.modelsText" class="textarea mono" rows="5" placeholder="gpt-image-2&#10;gpt-image-2.6"></textarea></div>
              <div class="form-row"><label>视频模型 <span class="muted">· 每行一个，可留空</span></label><textarea v-model="channelModal.draft.videoModelsText" class="textarea mono" rows="5" placeholder="doubao-seedance-2-0-260128"></textarea></div>
            </div>
            <div class="form-row text-model-row"><label><MessageSquareText :size="13" /> 文本 / 提示词增强模型 <span class="muted">· 每行一个；与图像、视频模型分开指定，供提示词增强选择</span></label><textarea v-model="channelModal.draft.textModelsText" class="textarea mono" rows="4" placeholder="gpt-4o-mini&#10;qwen-plus&#10;deepseek-chat"></textarea></div>
            <div class="form-grid two">
              <div class="form-row"><label>参考图上限 <span class="muted">· 0 表示使用全局默认</span></label><input v-model.number="channelModal.draft.refLimit" type="number" min="0" max="20" class="input" /></div>
              <div class="form-row"><label>最大并发数 <span class="muted">· 同一渠道的并发上限（后台文本拆镜也遵守）</span></label><input v-model.number="channelModal.draft.maxConcurrent" type="number" min="1" max="32" class="input" /></div>
              <div class="form-row"><label>文本模型上下文上限（tokens）</label><input v-model.number="channelModal.draft.textContextWindow" type="number" min="2048" class="input" /></div>
              <div class="form-row"><label>文本模型单次输出上限（tokens）</label><input v-model.number="channelModal.draft.textMaxOutputTokens" type="number" min="512" class="input" /></div>
            </div>
            <div class="form-row"><label>按模型单独限制并发 <span class="muted">· 可选，每行 模型名称 | 并发数；未填写则沿用渠道上限</span></label><textarea v-model="channelModal.draft.modelConcurrencyText" class="textarea mono" rows="3" placeholder="gpt-image-2.6-flare | 4&#10;deepseek-v4-flash | 8"></textarea></div>
            <div class="form-grid two">
              <div class="form-row"><label>渠道状态</label><label class="toggle-row"><input v-model="channelModal.draft.enabled" type="checkbox" /><span class="toggle-ui"></span><span>{{ channelModal.draft.enabled ? '启用，可在工作台选择' : '停用，隐藏在工作台之外' }}</span></label></div>
            </div>

            <div class="ch-extra-box">
              <div class="ch-extra-head">
                <div>
                  <strong>生图扩展参数 <span class="muted">· 按供应商默认透传</span></strong>
                  <p>每次用此渠道生图时自动合并到请求 JSON / 表单（支持数字、布尔、JSON 对象；工作台同名参数可单次覆盖）。</p>
                </div>
                <button type="button" class="btn btn-sm" @click="addChannelExtraParam()"><Plus :size="12" /> 添加参数</button>
              </div>
              <div class="ch-extra-presets">
                <span>快捷添加：</span>
                <button v-for="p in EXTRA_PARAM_PRESETS" :key="p.key" type="button" class="preset-pill" @click="addChannelExtraParam(p.key, p.value)">+ {{ p.label }}</button>
              </div>
              <div v-if="channelModal.draft.imageExtraParams?.length" class="ch-extra-list">
                <div v-for="(row, idx) in channelModal.draft.imageExtraParams" :key="row.id || idx" class="ch-extra-row" :class="{ off: row.enabled === false }">
                  <input v-model="row.enabled" type="checkbox" class="ch-extra-chk" title="启用/停用" />
                  <input v-model="row.key" class="input mono" placeholder="参数名，如 background / watermark" />
                  <input v-model="row.value" class="input mono" placeholder="参数值，如 transparent / false / 7.5" />
                  <button type="button" class="icon-btn" title="删除" @click="removeChannelExtraParam(idx)"><X :size="14" /></button>
                </div>
              </div>
            </div>
            <div v-if="channelModal.testResult" class="test-result" :class="{ ok: /成功|无需/.test(channelModal.testResult) }">{{ channelModal.testResult }}</div>
            <div v-if="channelModal.pullSummary" class="pull-summary">
              <span class="badge badge-accent">图像 {{ channelModal.pullSummary.image }}</span>
              <span class="badge">视频 {{ channelModal.pullSummary.video }}</span>
              <span class="badge">文本 / 增强 {{ channelModal.pullSummary.text }}</span>
              <span class="badge">已过滤 {{ channelModal.pullSummary.skipped }}</span>
              <span v-if="channelModal.pullSummary.skippedSamples.length" class="muted small">忽略示例：{{ channelModal.pullSummary.skippedSamples.join('、') }}</span>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" :disabled="channelModal.testing" @click="testChannel"><Loader2 v-if="channelModal.testing" :size="14" class="spin" /><Globe v-else :size="14" /> {{ channelModal.testing ? '测试中…' : '测试连接' }}</button>
            <div><button class="btn" @click="channelModal.open = false">取消</button><button class="btn btn-dark" @click="saveChannel"><Check :size="14" /> 保存渠道</button></div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 选择模型弹窗 -->
    <Transition name="fade">
      <div v-if="modelPickerModal.open" class="modal-scrim picker-scrim" @click.self="modelPickerModal.open = false">
        <div class="mpick-modal" role="dialog" aria-label="选择模型">
          <div class="mpick-head">
            <div>
              <h3>选择模型</h3>
              <p>以下是模型提供商的可用模型，勾选的模型即为模型列表，并可在右侧指定类型（文本 / 图片 / 视频）。</p>
            </div>
            <button class="icon-btn" @click="modelPickerModal.open = false"><X :size="18" /></button>
          </div>
          <div class="mpick-toolbar">
            <div class="mpick-search">
              <Search :size="14" />
              <input v-model="modelPickerModal.query" placeholder="搜索模型" autofocus />
              <button v-if="modelPickerModal.query" class="mpick-clear" @click="modelPickerModal.query = ''"><X :size="13" /></button>
            </div>
            <button class="mpick-select-all" @click="toggleSelectAllFiltered">{{ allFilteredSelected ? '取消全选' : '全选' }}</button>
          </div>
          <div class="mpick-tabs">
            <button :class="{ active: modelPickerModal.typeFilter === 'all' }" @click="modelPickerModal.typeFilter = 'all'">全部 <em>{{ modelPickerModal.items.length }}</em></button>
            <button :class="{ active: modelPickerModal.typeFilter === 'text' }" @click="modelPickerModal.typeFilter = 'text'">文本 <em>{{ modelPickerModal.items.filter((i) => i.type === 'text').length }}</em></button>
            <button :class="{ active: modelPickerModal.typeFilter === 'image' }" @click="modelPickerModal.typeFilter = 'image'">图片 <em>{{ modelPickerModal.items.filter((i) => i.type === 'image').length }}</em></button>
            <button :class="{ active: modelPickerModal.typeFilter === 'video' }" @click="modelPickerModal.typeFilter = 'video'">视频 <em>{{ modelPickerModal.items.filter((i) => i.type === 'video').length }}</em></button>
            <button :class="{ active: modelPickerModal.typeFilter === 'selected' }" @click="modelPickerModal.typeFilter = 'selected'">已选 <em>{{ pickerCounts.total }}</em></button>
          </div>
          <div class="mpick-list">
            <div v-if="!filteredPickerItems.length" class="mpick-empty">没有匹配的模型</div>
            <div v-for="item in filteredPickerItems" :key="item.id" class="mpick-row" :class="{ checked: item.checked }">
              <label class="mpick-left">
                <input v-model="item.checked" type="checkbox" />
                <span class="mpick-box"><Check v-if="item.checked" :size="11" /></span>
                <span class="mpick-id mono" :title="item.id">{{ item.id }}</span>
              </label>
              <div class="mpick-types" role="radiogroup" :aria-label="item.id + ' 类型'">
                <button type="button" :class="{ active: item.type === 'text' }" @click="setPickerItemType(item, 'text')">文本</button>
                <button type="button" :class="{ active: item.type === 'image' }" @click="setPickerItemType(item, 'image')">图片</button>
                <button type="button" :class="{ active: item.type === 'video' }" @click="setPickerItemType(item, 'video')">视频</button>
              </div>
            </div>
          </div>
          <div class="mpick-foot">
            <span class="mpick-summary">
              已选 <strong>{{ pickerCounts.total }}</strong> 个
              <small v-if="pickerCounts.total">（文本 {{ pickerCounts.text }} · 图片 {{ pickerCounts.image }} · 视频 {{ pickerCounts.video }}）</small>
            </span>
            <div class="mpick-actions">
              <button class="btn" @click="modelPickerModal.open = false">取消</button>
              <button class="btn btn-dark" @click="applyPickedModels">更新列表</button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 添加/编辑系统提示词弹窗 -->
    <Transition name="fade">
      <div v-if="sysModal.open" class="modal-scrim" @click.self="sysModal.open = false">
        <div class="channel-modal sp-modal" role="dialog" aria-label="系统提示词编辑">
          <div class="modal-head">
            <div>
              <h3>{{ sysModal.mode === 'edit' ? '编辑系统提示词' : '添加系统提示词' }}</h3>
              <p>开启后，提示词增强请求会把这段内容作为 <code>system</code> 消息发给对话模型。</p>
            </div>
            <button class="icon-btn" @click="sysModal.open = false"><X :size="18" /></button>
          </div>
          <div class="modal-body">
            <div class="form-grid two">
              <div class="form-row"><label>名称</label><input v-model="sysModal.draft.name" class="input" placeholder="例如：二次元插画扩写 / 电商白底图" /></div>
              <div class="form-row"><label>简介 <span class="muted">· 可选</span></label><input v-model="sysModal.draft.hint" class="input" placeholder="简短说明适用场景" /></div>
            </div>
            <div class="form-row">
              <label>系统提示词内容 <span class="muted">· {{ (sysModal.draft.prompt || '').length }} / {{ MAX_SYSTEM_PROMPT_LENGTH }}</span></label>
              <textarea v-model="sysModal.draft.prompt" class="textarea mono" rows="8" :maxlength="MAX_SYSTEM_PROMPT_LENGTH" placeholder="你是顶级视觉导演和提示词工程师…"></textarea>
            </div>
            <div class="form-row" style="margin-bottom: 6px">
              <label>保存后启用位置 <span class="muted">· 使用时按「主 + 辅」合并发送</span></label>
              <div class="sp-modal-roles">
                <button type="button" class="sp-role-btn" :class="{ active: sysModal.saveRole === 'none' }" @click="sysModal.saveRole = 'none'">暂不启用</button>
                <button type="button" class="sp-role-btn primary" :class="{ active: sysModal.saveRole === 'primary' }" @click="sysModal.saveRole = 'primary'">设为主提示词</button>
                <button type="button" class="sp-role-btn secondary" :class="{ active: sysModal.saveRole === 'secondary' }" @click="sysModal.saveRole = 'secondary'">设为辅提示词</button>
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <span class="muted small">保存在当前浏览器本地</span>
            <div>
              <button class="btn" @click="sysModal.open = false">取消</button>
              <button class="btn btn-dark" @click="saveSysPrompt"><Check :size="14" /> 保存</button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 选择导出系统提示词弹窗 -->
    <Transition name="fade">
      <div v-if="sysExportModal.open" class="modal-scrim" @click.self="sysExportModal.open = false">
        <div class="channel-modal sp-export-modal" role="dialog" aria-label="选择导出系统提示词">
          <div class="modal-head">
            <div>
              <h3>选择要导出的系统提示词</h3>
              <p>勾选需要迁移的系统提示词，导出为 JSON 文件（若包含当前生效的主/辅提示词，导入时会自动恢复启用状态）。</p>
            </div>
            <button class="icon-btn" @click="sysExportModal.open = false"><X :size="18" /></button>
          </div>
          <div class="modal-body">
            <div class="sp-export-bar">
              <div class="sp-export-quick">
                <button type="button" class="mini-action" @click="selectExportSysPreset('all')">全选</button>
                <button type="button" class="mini-action" @click="selectExportSysPreset('custom')">仅自定义</button>
                <button type="button" class="mini-action" @click="selectExportSysPreset('active')">仅当前生效</button>
                <button type="button" class="mini-action" @click="selectExportSysPreset('none')">清空</button>
              </div>
              <span class="muted small">已选 {{ sysExportModal.selectedIds.length }} / {{ systemPrompts.length }} 条</span>
            </div>
            <div class="sp-export-list">
              <label
                v-for="item in systemPrompts"
                :key="item.id"
                class="sp-export-row"
                :class="{ checked: sysExportModal.selectedIds.includes(item.id) }"
              >
                <input
                  type="checkbox"
                  :checked="sysExportModal.selectedIds.includes(item.id)"
                  @change="toggleExportSysId(item.id)"
                />
                <div class="sp-export-info">
                  <div class="sp-export-title">
                    <strong>{{ item.name }}</strong>
                    <span v-if="activeSysPromptId === item.id" class="badge badge-green">主</span>
                    <span v-if="secondarySysPromptId === item.id" class="badge badge-blue">辅</span>
                    <span v-if="item.builtin" class="badge">预置</span>
                    <span class="sp-export-len">{{ (item.prompt || '').length }} 字符</span>
                  </div>
                  <p class="sp-export-snippet">{{ item.hint || item.prompt }}</p>
                </div>
              </label>
            </div>
          </div>
          <div class="modal-foot">
            <span class="muted small">导出为 UTF-8 JSON 文件</span>
            <div>
              <button class="btn" @click="sysExportModal.open = false">取消</button>
              <button class="btn btn-dark" :disabled="!sysExportModal.selectedIds.length" @click="confirmExportSysPrompts">
                <Download :size="14" /> 导出已选 ({{ sysExportModal.selectedIds.length }})
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 从 ComfyUI 直接拉取工作流弹窗 -->
    <Transition name="fade">
      <div v-if="comfyPull.open" class="modal-scrim" @click.self="comfyPull.open = false">
        <div class="channel-modal comfy-modal" role="dialog" aria-label="从本地 ComfyUI 拉取工作流">
          <div class="modal-head">
            <div>
              <h3>从本地 ComfyUI 拉取工作流</h3>
              <p>直接读取 <code>{{ comfyConfig.apiUrl }}</code> 最近运行过的标准 API 工作流，自动识别提示词与单图/多图槽位，一键导入。</p>
            </div>
            <button class="icon-btn" @click="comfyPull.open = false"><X :size="18" /></button>
          </div>
          <div class="modal-body" style="max-height: 62vh; overflow-y: auto">
            <div v-if="comfyPull.loading" class="test-result" style="display: flex; align-items: center; gap: 8px">
              <Loader2 :size="15" class="spin" /> 正在从 {{ comfyConfig.apiUrl }} 拉取工作流列表…
            </div>
            <div v-else-if="comfyPull.error" class="test-result">{{ comfyPull.error }}</div>
            <template v-else>
              <div class="comfy-list-head" style="margin-top: 0">
                <h3>最近运行的工作流（API 格式 · 可直接导入）<span class="badge">{{ comfyPull.historyWorkflows.length }}</span></h3>
                <button class="tiny-link" @click="openPullComfyWorkflows">刷新列表</button>
              </div>
              <div v-if="!comfyPull.historyWorkflows.length" class="test-result">
                ComfyUI 历史记录为空：请先在 ComfyUI 网页里运行一次你想接入的工作流，再点「刷新列表」即可直接拉取。
              </div>
              <div v-else style="display: flex; flex-direction: column; gap: 9px; margin-bottom: 16px">
                <div v-for="item in comfyPull.historyWorkflows" :key="item.promptId" class="sp-card" style="padding: 12px">
                  <div class="sp-card-head" style="margin-bottom: 6px">
                    <div class="sp-card-title">
                      <h3>{{ item.name }}</h3>
                      <div class="sp-badges">
                        <span class="badge" :class="item.mapping?.kind === 'video' ? 'badge-accent' : ''">{{ item.mapping?.kind === 'video' ? '视频' : '图片' }}</span>
                        <span class="badge">{{ item.nodeCount }} 节点</span>
                        <span v-if="item.mapping?.dynamicImageSlot" class="badge badge-accent">动态多图 #{{ item.mapping.dynamicImageSlot.nodeId }} (1~9张)</span>
                        <span v-else-if="item.mapping?.imagePaths?.length > 1" class="badge">多图 ({{ item.mapping.imagePaths.length }}张)</span>
                        <span v-else-if="item.mapping?.imagePath" class="badge">单图</span>
                      </div>
                    </div>
                    <div style="display: flex; gap: 6px; flex-shrink: 0">
                      <button class="btn btn-sm" @click="previewPulledWorkflow(item)">编辑导入</button>
                      <button class="btn btn-dark btn-sm" @click="importPulledWorkflowDirect(item)"><Check :size="13" /> 一键导入</button>
                    </div>
                  </div>
                  <div v-if="item.samplePrompt" class="muted small" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                    上次提示词：{{ item.samplePrompt }}
                  </div>
                </div>
              </div>

              <template v-if="comfyPull.savedFiles.length">
                <div class="comfy-list-head">
                  <h3>ComfyUI 已保存文件（user/default/workflows）<span class="badge">{{ comfyPull.savedFiles.length }}</span></h3>
                </div>
                <div style="display: flex; flex-wrap: wrap; gap: 7px">
                  <button
                    v-for="f in comfyPull.savedFiles"
                    :key="f"
                    class="btn btn-sm"
                    :disabled="comfyPull.importingFile === f"
                    @click="importSavedComfyFile(f)"
                  >
                    <Loader2 v-if="comfyPull.importingFile === f" :size="12" class="spin" />
                    <Download v-else :size="12" />
                    {{ f }}
                  </button>
                </div>
                <p class="muted small" style="margin-top: 8px">注：ComfyUI 默认保存的是画布格式 JSON，如提示非 API 格式，在 ComfyUI 里点一次运行后刷新上方「最近运行」即可一键拉取。</p>
              </template>
            </template>
          </div>
          <div class="modal-foot">
            <span class="muted small">同名工作流导入时会自动更新配置，不会重复</span>
            <div>
              <button class="btn" @click="comfyPull.open = false">关闭</button>
              <button v-if="comfyPull.historyWorkflows.length" class="btn btn-dark" @click="importAllPulledWorkflows">
                <Check :size="14" /> 一键导入全部 ({{ comfyPull.historyWorkflows.length }})
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 添加/编辑 ComfyUI 工作流弹窗 -->
    <Transition name="fade">
      <div v-if="comfyModal.open" class="modal-scrim" @click.self="comfyModal.open = false">
        <div class="channel-modal comfy-modal" role="dialog" aria-label="编辑 ComfyUI 工作流">
          <div class="modal-head">
            <div>
              <h3>{{ comfyModal.mode === 'edit' ? '编辑 ComfyUI 工作流' : '添加 ComfyUI 工作流' }}</h3>
              <p>粘贴或导入 ComfyUI <strong>Export (API Format)</strong> JSON，自动识别可替换字段；生图时会自动注入提示词、比例、张数、随机种子与参考图。</p>
            </div>
            <button class="icon-btn" @click="comfyModal.open = false"><X :size="18" /></button>
          </div>
          <div class="modal-body">
            <div class="form-grid two">
              <div class="form-row"><label>工作流名称 <span class="muted">· 将作为模型名显示在工作台</span></label><input v-model="comfyModal.draft.name" class="input" placeholder="例如：Qwen Image 2.1 文生图" /></div>
              <div class="form-row">
                <label>运行选项</label>
                <div class="comfy-opt-row">
                  <label class="toggle-row"><input v-model="comfyModal.draft.enabled" type="checkbox" /><span class="toggle-ui"></span><span>启用</span></label>
                  <label class="toggle-row"><input v-model="comfyModal.draft.randomizeSeed" type="checkbox" /><span class="toggle-ui"></span><span>自动随机种子</span></label>
                </div>
              </div>
            </div>

              <div class="form-row">
                <label>工作流用途</label>
                <select v-model="comfyModal.draft.kind" class="select">
                  <option value="">自动识别（当前：{{ comfyModal.draft.mapping?.kind === 'video' ? '视频生成' : '图像生成' }}）</option>
                  <option value="image">图像生成（显示在图片模型列表）</option>
                  <option value="video">视频生成（显示在视频模型列表）</option>
                </select>
              </div>
              <div class="comfy-json-bar">
              <label>工作流 JSON（API Format）</label>
              <div class="comfy-json-btns">
                <button class="btn btn-sm" @click="triggerImportComfyJson"><Upload :size="12" /> 导入 .json 文件</button>
                <button class="btn btn-sm" @click="refreshComfyModalFields(true)"><Wand2 :size="12" /> 自动识别字段</button>
              </div>
            </div>
            <textarea
              v-model="comfyModal.draft.jsonText"
              class="textarea mono"
              rows="7"
              placeholder='粘贴 ComfyUI Export (API Format) 导出的 JSON，例如：{ "485": { "class_type": "TextEncodeQwenImage21", "inputs": { "prompt": "" } } }'
              @input="refreshComfyModalFields(false)"
            ></textarea>
            <div v-if="comfyModal.parseError" class="test-result" style="margin-top: 8px">{{ comfyModal.parseError }}</div>

            <div v-if="comfyModal.fields.length" class="comfy-map-box">
              <div class="comfy-map-head">
                <strong>字段替换映射</strong>
                <span>已解析 {{ comfyModal.fields.length }} 个可编辑节点字段（也支持在 JSON 中使用 <code>&#123;&#123;prompt&#125;&#125;</code> 等占位符）</span>
              </div>
              <div class="form-grid two">
                <div class="form-row">
                  <label>正向提示词（prompt）</label>
                  <select v-model="comfyModal.draft.mapping.promptPath" class="select">
                    <option value="">不自动替换</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>随机种子（seed）</label>
                  <select v-model="comfyModal.draft.mapping.seedPath" class="select">
                    <option value="">不自动替换</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>尺寸比例（aspect_ratio）</label>
                  <select v-model="comfyModal.draft.mapping.aspectRatioPath" class="select">
                    <option value="">不自动替换</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>生成张数（batch_size）</label>
                  <select v-model="comfyModal.draft.mapping.batchSizePath" class="select">
                    <option value="">不自动替换（多张时循环请求）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>宽度（width，固定数值节点时选）</label>
                  <select v-model="comfyModal.draft.mapping.widthPath" class="select">
                    <option value="">不自动替换</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>高度（height，固定数值节点时选）</label>
                  <select v-model="comfyModal.draft.mapping.heightPath" class="select">
                    <option value="">不自动替换</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>参考图（LoadImage，图生图）</label>
                  <select v-model="comfyModal.draft.mapping.imagePath" class="select">
                    <option value="">自动识别</option>
                    <option value="__off__">禁用（不自动替换）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>负向提示词（negative_prompt）</label>
                  <select v-model="comfyModal.draft.mapping.negativePromptPath" class="select">
                    <option value="">自动识别 / 无</option>
                    <option value="__off__">禁用（不自动替换）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>视频时长（秒 / duration）</label>
                  <select v-model="comfyModal.draft.mapping.durationPath" class="select">
                    <option value="">自动识别 / 无</option>
                    <option value="__off__">禁用（不自动替换）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>视频帧数（length / frames）</label>
                  <select v-model="comfyModal.draft.mapping.framesPath" class="select">
                    <option value="">自动识别 / 无</option>
                    <option value="__off__">禁用（不自动替换）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>首帧图（first_frame，视频）</label>
                  <select v-model="comfyModal.draft.mapping.firstFramePath" class="select">
                    <option value="">自动识别 / 无</option>
                    <option value="__off__">禁用（不自动替换）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
                <div class="form-row">
                  <label>尾帧图（last_frame，视频）</label>
                  <select v-model="comfyModal.draft.mapping.lastFramePath" class="select">
                    <option value="">自动识别 / 无</option>
                    <option value="__off__">禁用（不自动替换）</option>
                    <option v-for="f in comfyModal.fields" :key="f.path" :value="f.path">{{ f.label }}</option>
                  </select>
                </div>
              </div>
              <div v-if="comfyModal.draft.mapping.dynamicImageSlot" class="test-result" style="margin-top: 8px; background: rgba(34, 197, 94, .08); border-color: rgba(34, 197, 94, .3); color: #166534; display: flex; flex-direction: column; gap: 8px">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
                  <span>动态多图自动扩缩已启用（传 1~9 张参考图时自动增删 <code>LoadImage</code> 与连线）：</span>
                  <button type="button" class="tiny-link" @click="comfyModal.draft.mapping.dynamicImageSlot = false">关闭动态扩缩</button>
                </div>
                <div style="display: grid; grid-template-columns: 1.4fr 1.2fr 0.7fr; gap: 8px">
                  <select v-model="comfyModal.draft.mapping.dynamicImageSlot.nodeId" class="select" title="接收多图的节点">
                    <option v-for="nd in comfyModalNodeList" :key="nd.id" :value="nd.id">{{ nd.label }}</option>
                  </select>
                  <input v-model="comfyModal.draft.mapping.dynamicImageSlot.prefix" class="input mono" placeholder="前缀如 images.image_" title="输入槽位前缀" />
                  <select v-model.number="comfyModal.draft.mapping.dynamicImageSlot.base" class="select" title="起始编号">
                    <option :value="1">从 1 开始</option>
                    <option :value="0">从 0 开始</option>
                  </select>
                </div>
              </div>
              <div v-else-if="comfyModal.draft.mapping.imagePaths?.length > 1" class="test-result" style="margin-top: 8px; background: rgba(59, 130, 246, .08); border-color: rgba(59, 130, 246, .28); color: #1d4ed8; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
                <span>已自动识别多图工作流：共 {{ comfyModal.draft.mapping.imagePaths.length }} 个 LoadImage 节点（{{ comfyModal.draft.mapping.imagePaths.map((p) => '#' + p.split('.')[0]).join('、') }}），将按顺序自动注入多张参考图。</span>
                <button type="button" class="tiny-link" @click="enableManualDynamicSlot">改为动态扩缩</button>
              </div>
              <div v-else style="margin-top: 8px; display: flex; justify-content: flex-end">
                <button type="button" class="tiny-link" @click="enableManualDynamicSlot">+ 若工作流只有 1 张图但节点支持多图，点此手动开启自动扩缩</button>
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <span class="muted small">请求通过本地服务转发到 {{ comfyConfig.apiUrl }}</span>
            <div>
              <button class="btn" @click="comfyModal.open = false">取消</button>
              <button class="btn btn-dark" @click="saveComfyWorkflow"><Check :size="14" /> 保存工作流</button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 删除渠道 -->
    <div v-if="deleteTarget" class="modal-scrim" @click.self="deleteTarget = null">
      <div class="mini-confirm"><h3>删除渠道「{{ deleteTarget.name }}」？</h3><p>该渠道的 API 地址、密钥与模型目录会被移除；历史记录和素材不受影响。</p><div class="confirm-actions"><button class="btn" @click="deleteTarget = null">取消</button><button class="btn danger-btn" @click="confirmRemove">确认删除</button></div></div>
    </div>

    <!-- 清空全部数据 -->
    <div v-if="resetConfirm" class="modal-scrim" @click.self="resetConfirm = false">
      <div class="mini-confirm"><h3>清空全部本地数据？</h3><p>当前渠道配置、API Key、历史记录、素材库、画布、用量与已生成资产都会被删除，且不可恢复，建议先导出备份。</p><div class="confirm-actions"><button class="btn" @click="resetConfirm = false">取消</button><button class="btn danger-btn" @click="doReset">确认清空</button></div></div>
    </div>
  </div>
</template>

<style scoped>
.settings { background: #f7f6f3; }
.head-right { flex-shrink: 0; }
.local-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: #397957; background: #eef8f1; border: 1px solid #d4eddc; border-radius: 99px; padding: 5px 10px; }
.settings-layout { flex: 1; min-height: 0; display: flex; gap: 18px; padding: 2px 24px 24px; overflow: hidden; }
.set-tabs { width: 218px; flex-shrink: 0; background: #fff; border: 1px solid var(--line); border-radius: 15px; padding: 11px 9px; height: fit-content; box-shadow: var(--shadow-sm); }
.set-tabs > button { width: 100%; height: 40px; display: flex; align-items: center; gap: 9px; padding: 0 9px; border-radius: 10px; font-size: 13px; color: var(--ink-2); text-align: left; margin-bottom: 2px; }
.set-tabs > button:hover { background: #f8f6f2; }
.set-tabs > button.active { background: #fff3ec; color: var(--accent-deep); font-weight: 700; }
.tab-ico { width: 27px; height: 27px; border-radius: 8px; background: #f5f2ed; display: grid; place-items: center; color: var(--muted); }
.set-tabs > button.active .tab-ico { background: #ffe5d6; color: var(--accent-deep); }
.set-tabs .chev { margin-left: auto; opacity: .3; }
.set-help { margin-top: 16px; padding: 12px 10px; background: #fbf9f6; border-radius: 11px; border: 1px solid #f1ede6; }
.set-help strong { font-size: 11.5px; }
.set-help ol { margin: 7px 0 0; padding-left: 16px; color: var(--muted); font-size: 11px; line-height: 1.85; }
.set-server { margin-top: 12px; padding: 12px 10px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted); }
.set-server > div:first-child { display: flex; align-items: center; gap: 5px; font-weight: 600; color: var(--ink-2); margin-bottom: 6px; }
.set-server > span { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); margin-bottom: 6px; }
.set-server > span i { width: 6px; height: 6px; border-radius: 50%; background: #c9c3ba; }
.set-server > span.ok { color: #1b8a50; }
.set-server > span.ok i { background: #1eaf59; }
.server-line { color: var(--muted-2); font-size: 10.5px; line-height: 1.7; }
.set-main { flex: 1; min-width: 0; overflow-y: auto; padding: 1px 4px 20px 2px; }
.sec-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.sec-head h2 { margin: 0; font-size: 17px; font-weight: 800; letter-spacing: -.02em; }
.sec-head p { margin: 4px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; }
.channel-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(315px, 1fr)); gap: 12px; }
.channel-card { background: #fff; border: 1px solid var(--line); border-radius: 15px; padding: 14px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; transition: .18s; }
.channel-card:hover { box-shadow: var(--shadow); border-color: #e0d9d0; }
.channel-card.disabled { opacity: .62; }
.ch-head { display: flex; align-items: flex-start; gap: 9px; }
.ch-logo { width: 37px; height: 37px; border-radius: 11px; color: #fff; font-size: 14px; font-weight: 800; display: grid; place-items: center; flex-shrink: 0; }
.ch-title { flex: 1; min-width: 0; }
.ch-title h3 { margin: 0; font-size: 13.5px; font-weight: 800; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ch-title h3 .badge { font-size: 9.5px; padding: 1px 6px; font-weight: 600; }
.ch-url { font-size: 10.5px; color: var(--muted-2); margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-mono, monospace); }
.ch-badges { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 11px; }
.ch-models { margin-top: 12px; padding-top: 11px; border-top: 1px solid #f3f0eb; flex: 1; }
.ch-model-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
.ch-label { display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; font-weight: 600; color: var(--muted); }
.ch-count { font-size: 10px; color: var(--muted-2); background: #f5f2ed; border-radius: 99px; padding: 0 6px; line-height: 17px; }
.ch-chips { display: flex; flex-wrap: wrap; gap: 4px; min-height: 22px; }
.model-chip { font-size: 10px; color: var(--ink-2); background: #f8f5f0; border: 1px solid #f0ece5; border-radius: 6px; padding: 2px 6px; max-width: 165px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-chip.video { color: #3f5c8a; background: #f1f6fd; border-color: #e2edfa; }
.model-chip.text { color: #5d478f; background: #f4f0fd; border-color: #e8defa; }
.model-more { font-size: 10px; color: var(--muted); padding: 2px 4px; }
.ch-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 13px; padding-top: 10px; border-top: 1px solid #f3f0eb; flex-wrap: wrap; }
.key-state { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: var(--muted-2); }
.key-state.has { color: #19824a; }
.ch-actions { display: flex; gap: 4px; margin-left: auto; }
.mini-action { font-size: 10px; color: var(--ink-2); background: #f7f4ef; border-radius: 6px; padding: 3px 7px; transition: .15s; }
.mini-action:hover { background: #ece7df; color: var(--ink); }
.mini-action.danger:hover { background: #fdecec; color: #c53a3e; }
.channel-add-card { min-height: 242px; border: 1.5px dashed #d8d1c7; border-radius: 15px; background: rgba(255,255,255,.45); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--muted); transition: .18s; padding: 20px; text-align: center; }
.channel-add-card:hover { border-color: #ffad8c; background: #fff7f3; color: var(--accent-deep); }
.channel-add-card span { font-size: 13px; font-weight: 600; }
.channel-add-card small { font-size: 10.5px; color: var(--muted-2); max-width: 240px; line-height: 1.6; }
.default-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.default-card { background: #fff; border: 1px solid var(--line); border-radius: 16px; padding: 20px; box-shadow: var(--shadow-sm); }
.dc-icon { width: 44px; height: 44px; border-radius: 13px; display: grid; place-items: center; margin-bottom: 12px; }
.dc-icon.warm { background: #fff0e6; color: var(--accent-deep); }
.dc-icon.cool { background: #edf3fd; color: #3d6dcc; }
.default-card h3 { margin: 0; font-size: 15px; font-weight: 800; }
.default-card > p { margin: 4px 0 14px; font-size: 11.5px; color: var(--muted); line-height: 1.6; }
.dc-summary { display: flex; justify-content: space-between; gap: 10px; padding: 9px 0; border-top: 1px solid #f2efea; font-size: 11.5px; margin-top: 8px; }
.dc-summary span { color: var(--muted-2); }
.dc-summary strong { font-weight: 500; color: var(--ink-2); text-align: right; word-break: break-all; }
.info-banner { display: flex; gap: 9px; margin-top: 14px; padding: 12px 14px; border-radius: 12px; background: #fff8f3; border: 1px solid #ffe5d6; color: #a25637; }
.info-banner strong { display: block; font-size: 11.5px; margin-bottom: 2px; }
.info-banner span { font-size: 11px; line-height: 1.65; }
.inline-setting { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; background: #fff; border: 1px solid var(--line); border-radius: 13px; padding: 13px 15px; }
.inline-setting label { font-size: 12.5px; font-weight: 600; color: var(--ink-2); }
.inline-setting small { color: var(--muted-2); font-size: 10.5px; margin-left: auto; }
.stepper { display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 9px; overflow: hidden; background: #fbfaf8; }
.stepper button { width: 29px; height: 29px; font-size: 16px; color: var(--muted); }
.stepper button:hover { background: #f0ece5; color: var(--ink); }
.stepper span { min-width: 48px; text-align: center; font-size: 12px; font-weight: 600; border-left: 1px solid var(--line); border-right: 1px solid var(--line); line-height: 29px; }
.enhance-card { display: grid; grid-template-columns: 1.1fr .9fr; gap: 18px; background: #fff; border: 1px solid var(--line); border-radius: 16px; padding: 20px; box-shadow: var(--shadow-sm); }
.ec-icon { width: 44px; height: 44px; border-radius: 13px; background: #f1edff; color: #6b54c9; display: grid; place-items: center; margin-bottom: 12px; }
.enhance-left h3 { margin: 0; font-size: 15px; font-weight: 800; }
.enhance-left > p { margin: 5px 0 15px; font-size: 11.5px; color: var(--muted); line-height: 1.65; }
.enhance-left code { font-family: Consolas, monospace; font-size: 10.5px; background: #f5f2ed; padding: 1px 4px; border-radius: 4px; }
.form-row { margin-bottom: 12px; }
.form-row label { display: flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; color: var(--ink-2); margin-bottom: 6px; }
.form-row .input, .form-row .select { height: 38px; padding: 8px 10px; font-size: 12.5px; }
.model-suggest { margin-top: 2px; }
.model-suggest > span { font-size: 10.5px; color: var(--muted); display: block; margin-bottom: 6px; }
.model-suggest .chips { display: flex; flex-wrap: wrap; gap: 5px; }
.enhance-actions { display: flex; gap: 7px; margin-top: 16px; flex-wrap: wrap; }
.enhance-channel-box { margin-top: 12px; padding: 11px 12px; border-radius: 11px; border: 1px solid #ece7f8; background: #faf8ff; }
.ecb-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.ecb-head strong { font-size: 12px; font-weight: 700; }
.ecb-head span { font-size: 10px; color: var(--muted-2); word-break: break-all; }
.ecb-kinds { display: flex; gap: 5px; flex-wrap: wrap; margin: 8px 0 6px; }
.ecb-kinds .chip { height: 25px; padding: 0 8px; font-size: 10px; }
.enhance-channel-box p { margin: 0; font-size: 10.5px; line-height: 1.6; color: var(--muted); }
.enhance-empty { margin-top: 4px; padding: 13px; border: 1px dashed var(--line-strong); border-radius: 11px; background: #fbfaf8; }
.enhance-empty p { margin: 0 0 10px; font-size: 11.5px; color: var(--muted); line-height: 1.65; }
.enhance-empty-actions { display: flex; gap: 7px; flex-wrap: wrap; margin-bottom: 8px; }
.enhance-empty small { display: block; font-size: 10px; line-height: 1.6; color: var(--muted-2); }
.sys-prompt-card { margin-top: 14px; border: 1px solid #e9e2f5; background: #faf8ff; border-radius: 12px; padding: 12px; transition: .2s; }
.sys-prompt-card.enabled { border-color: #bfe5d0; background: #f7fdf9; }
.sys-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
.sys-title { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-2); }
.sys-title strong { font-size: 12.5px; }
.sys-title .badge { display: inline-flex; align-items: center; gap: 4px; font-size: 9.5px; padding: 2px 7px; }
.sys-dot { width: 5px; height: 5px; border-radius: 50%; background: #aaa; display: inline-block; }
.sys-prompt-card.enabled .sys-dot { background: #1eaf59; }
.sys-prompt-card.enabled .badge { background: #e9f8ef; color: #197f4a; }
.sys-switch { display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--ink-2); cursor: pointer; }
.sys-switch input { display: none; }
.sys-switch .switch { width: 28px; height: 16px; border-radius: 99px; background: #ddd7cd; position: relative; transition: .18s; flex-shrink: 0; }
.sys-switch .switch::after { content: ''; position: absolute; width: 12px; height: 12px; border-radius: 50%; background: #fff; top: 2px; left: 2px; transition: .18s; box-shadow: 0 1px 3px rgba(0,0,0,.2); }
.sys-switch input:checked + .switch { background: #171614; }
.sys-switch input:checked + .switch::after { left: 14px; }
.sys-desc { margin: 0 0 9px; font-size: 10.5px; color: var(--muted); line-height: 1.6; }
.sys-desc code { font-family: Consolas, monospace; background: #f1ede8; padding: 1px 4px; border-radius: 4px; font-size: 10px; }
.sys-preset-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-bottom: 8px; }
.sys-preset-row label { font-size: 10.5px; font-weight: 600; color: var(--ink-2); flex-shrink: 0; }
.sys-preset-row .select { height: 32px; font-size: 11.5px; width: 170px; padding: 0 7px; border-radius: 8px; flex-shrink: 0; }
.sys-preset-hint { font-size: 10px; color: var(--muted-2); line-height: 1.5; flex: 1; min-width: 150px; }
.sys-textarea { width: 100%; font-size: 11.5px; line-height: 1.65; resize: vertical; background: #fff; border-radius: 9px; min-height: 112px; }
.sys-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 6px; font-size: 10px; color: var(--muted-2); flex-wrap: wrap; }
.sys-foot .tiny-link { font-size: 10px; color: var(--accent-deep); font-weight: 500; }
.sys-status-line { display: flex; align-items: center; gap: 5px; margin-top: 5px; font-size: 10.5px; color: var(--muted); flex-wrap: wrap; }
.sys-status-line strong { font-weight: 600; color: var(--muted); }
.sys-status-line strong.on { color: #19824a; }
.enhance-right { background: #fbfaf8; border: 1px solid #f0ece6; border-radius: 13px; padding: 14px; display: flex; flex-direction: column; }
.preview-label { font-size: 10.5px; font-weight: 700; color: var(--muted-2); text-transform: uppercase; letter-spacing: .05em; margin-bottom: 9px; }
.preview-card { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 13px; flex: 1; }
.pv-tag { display: inline-block; font-size: 9.5px; font-weight: 700; color: var(--muted); background: #f4f1ec; border-radius: 5px; padding: 1px 6px; margin-bottom: 6px; }
.pv-tag.accent { background: #fff0e6; color: var(--accent-deep); }
.preview-card p { margin: 0; font-size: 12px; line-height: 1.75; color: var(--ink-2); }
.preview-card .pv-result { color: var(--ink); }
.pv-arrow { color: var(--accent); padding: 8px 0; }
.status-line { margin-top: 10px; font-size: 10.5px; color: var(--muted); display: flex; align-items: center; gap: 5px; }
.status-line span { display: inline-flex; align-items: center; gap: 5px; }
.status-line i { width: 6px; height: 6px; border-radius: 50%; background: #c6c0b7; }
.status-line span.on { color: #19824a; }
.status-line span.on i { background: #1eaf59; }
.data-grid { display: grid; grid-template-columns: 1.1fr .9fr; gap: 13px; }
.data-card { background: #fff; border: 1px solid var(--line); border-radius: 15px; padding: 16px; box-shadow: var(--shadow-sm); }
.data-card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; color: var(--muted); margin-bottom: 12px; }
.data-card-head h3 { margin: 0; font-size: 14px; font-weight: 800; color: var(--ink); }
.data-card-head p { margin: 3px 0 0; font-size: 11px; color: var(--muted); }
.data-actions { display: flex; gap: 7px; flex-wrap: wrap; }
.data-stat-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 14px; }
.data-stat-row > div { background: #fbf9f6; border: 1px solid #f2eee8; border-radius: 10px; padding: 9px 10px; }
.data-stat-row span { display: block; font-size: 10px; color: var(--muted-2); }
.data-stat-row strong { display: block; font-size: 18px; font-weight: 800; margin-top: 2px; letter-spacing: -.03em; }
.env-row { display: flex; justify-content: space-between; gap: 12px; padding: 9px 0; border-top: 1px solid #f3f0eb; font-size: 11.5px; color: var(--ink-2); }
.status-dot { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font-size: 11px; }
.status-dot i { width: 6px; height: 6px; border-radius: 50%; background: #c9c3ba; }
.status-dot.on { color: #19824a; }
.status-dot.on i { background: #1eaf59; }
.diag-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin: 22px 0 10px; }
.diag-head h3 { margin: 0; font-size: 15px; font-weight: 800; display: flex; align-items: center; gap: 7px; }
.diag-head p { margin: 4px 0 0; font-size: 11px; color: var(--muted); }
.diag-actions { display: flex; gap: 5px; flex-shrink: 0; }
.diag-list { display: flex; flex-direction: column; gap: 7px; }
.diag-empty { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 36px; border: 1px dashed var(--line-strong); border-radius: 13px; color: var(--muted); font-size: 12px; background: rgba(255,255,255,.5); }
.diag-empty svg { color: #27a35e; }
.diag-row { display: flex; gap: 10px; background: #fff; border: 1px solid #f5dede; border-radius: 12px; padding: 11px 12px; }
.diag-ico { color: #cf4b4f; padding-top: 2px; }
.diag-main { min-width: 0; flex: 1; }
.diag-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11px; }
.diag-title strong { font-size: 12px; }
.diag-title span { color: var(--muted); }
.diag-title time { margin-left: auto; color: var(--muted-2); font-size: 10px; }
.diag-main p { margin: 4px 0 0; font-size: 11.5px; color: #8c3a3e; line-height: 1.55; word-break: break-word; }

.sp-banner {
  display: flex; align-items: center; gap: 9px; padding: 11px 14px; border-radius: 12px;
  border: 1px solid var(--line); background: var(--panel); color: var(--ink-2);
  font-size: 12px; margin-bottom: 14px;
}
.sp-banner.active { border-color: rgba(24, 160, 88, .32); background: rgba(24, 160, 88, .08); color: var(--ink); }
.sp-banner.active svg { color: var(--green); }
.sp-banner span { color: var(--muted); }
.sp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 13px; }
.sp-card {
  background: var(--panel); border: 1px solid var(--line); border-radius: 15px;
  padding: 15px 16px; display: flex; flex-direction: column; gap: 9px;
  box-shadow: var(--shadow-sm); transition: border-color .16s ease, box-shadow .16s ease;
}
.sp-card:hover { border-color: var(--line-strong); box-shadow: var(--shadow); }
.sp-card.active { border-color: rgba(24, 160, 88, .48); box-shadow: 0 0 0 2px rgba(24, 160, 88, .12), var(--shadow-sm); }
.sp-card.secondary { border-color: rgba(59, 130, 246, .45); box-shadow: 0 0 0 2px rgba(59, 130, 246, .12), var(--shadow-sm); }
.sp-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sp-card-title { min-width: 0; }
.sp-card-title h3 { margin: 0; font-size: 14.5px; font-weight: 800; color: var(--ink); line-height: 1.35; }
.sp-badges { display: flex; gap: 5px; margin-top: 5px; flex-wrap: wrap; }
.badge-blue { background: rgba(59, 130, 246, .12); color: #2563eb; border-color: rgba(59, 130, 246, .28); }
.sp-role-btns { display: inline-flex; gap: 4px; flex-shrink: 0; }
.sp-modal-roles { display: flex; gap: 6px; flex-wrap: wrap; }
.sp-role-btn {
  height: 26px; padding: 0 9px; border-radius: 7px; font-size: 11.5px; font-weight: 600;
  border: 1px solid var(--line); background: var(--panel-soft); color: var(--muted);
  transition: .14s ease; cursor: pointer;
}
.sp-role-btn:hover { border-color: var(--line-strong); color: var(--ink); background: var(--panel); }
.sp-role-btn.active { border-color: var(--ink); background: var(--ink); color: #fff; }
.sp-role-btn.primary.active { border-color: #18a058; background: #18a058; color: #fff; }
.sp-role-btn.secondary.active { border-color: #2563eb; background: #2563eb; color: #fff; }
.sp-toggle { height: auto; }
.sp-hint { margin: 0; font-size: 11.5px; color: var(--muted); line-height: 1.5; }
.sp-preview {
  flex: 1; font-size: 11.5px; line-height: 1.65; color: var(--ink-2);
  background: var(--panel-soft); border: 1px solid var(--line-soft); border-radius: 10px;
  padding: 10px 11px; white-space: pre-wrap; word-break: break-word;
  display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden;
}
.sp-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 8px; border-top: 1px solid var(--line-soft); }
.sp-len { font-size: 11px; color: var(--muted-2); }
.sp-actions { display: flex; align-items: center; gap: 5px; }
.sp-actions .mini-action { display: inline-flex; align-items: center; gap: 3px; }
.sp-add-card { min-height: 190px; }
.comfy-head-actions { display: flex; gap: 7px; flex-shrink: 0; }
.comfy-server-card { background: var(--panel); border: 1px solid var(--line); border-radius: 15px; padding: 15px 16px; box-shadow: var(--shadow-sm); margin-bottom: 18px; }
.comfy-server-top { display: flex; align-items: flex-start; gap: 14px; flex-wrap: wrap; }
.comfy-server-ctrl { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.comfy-list-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 11px; }
.comfy-list-head h3 { margin: 0; font-size: 14.5px; font-weight: 800; display: flex; align-items: center; gap: 7px; }
.comfy-tags { display: flex; flex-wrap: wrap; gap: 5px; min-height: 26px; align-items: center; }
.comfy-modal { width: min(760px, 100%); }
.comfy-opt-row { display: flex; align-items: center; gap: 16px; }
.comfy-json-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 4px 0 6px; }
.comfy-json-bar label { font-size: 12px; font-weight: 600; color: var(--ink-2); }
.comfy-json-btns { display: flex; gap: 6px; }
.comfy-map-box { margin: 12px 0 6px; padding: 12px 13px 2px; border-radius: 12px; border: 1px solid var(--line); background: var(--panel-soft); }
.comfy-map-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.comfy-map-head strong { font-size: 12.5px; color: var(--ink); }
.comfy-map-head span { font-size: 11px; color: var(--muted); }
.comfy-map-head code { font-family: monospace; background: var(--panel); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; font-size: 10.5px; }

.sp-modal { width: min(640px, 100%); }
.sp-export-modal { width: min(560px, 100%); }
.sp-export-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.sp-export-quick { display: flex; gap: 5px; flex-wrap: wrap; }
.sp-export-list { display: flex; flex-direction: column; gap: 6px; max-height: 52vh; overflow-y: auto; padding-right: 2px; }
.sp-export-row {
  display: flex; align-items: flex-start; gap: 10px; padding: 9px 11px;
  border-radius: 10px; border: 1px solid var(--line); background: var(--panel-soft);
  cursor: pointer; transition: .14s;
}
.sp-export-row:hover { border-color: var(--line-strong); background: var(--panel); }
.sp-export-row.checked { border-color: rgba(24, 160, 88, .42); background: rgba(24, 160, 88, .06); }
.sp-export-row input[type="checkbox"] { margin-top: 3px; accent-color: var(--accent); width: 15px; height: 15px; flex-shrink: 0; }
.sp-export-info { flex: 1; min-width: 0; }
.sp-export-title { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.sp-export-title strong { font-size: 13px; color: var(--ink); }
.sp-export-len { margin-left: auto; font-size: 10.5px; color: var(--muted-2); }
.sp-export-snippet { margin: 3px 0 0; font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.modal-scrim { position: fixed; inset: 0; z-index: 420; background: var(--scrim); backdrop-filter: blur(4px); display: grid; place-items: center; padding: 22px; }
.picker-scrim { z-index: 480; }
.mpick-modal {
  width: min(560px, 100%); max-height: min(640px, 86vh);
  background: var(--panel); border: 1px solid var(--line); border-radius: 18px;
  box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden;
}
.mpick-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 20px 12px; }
.mpick-head h3 { margin: 0; font-size: 16.5px; font-weight: 800; color: var(--ink); }
.mpick-head p { margin: 5px 0 0; font-size: 12px; color: var(--muted); line-height: 1.55; }
.mpick-toolbar { display: flex; align-items: center; gap: 10px; padding: 4px 20px 10px; }
.mpick-search {
  flex: 1; display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 12px;
  border: 1px solid var(--line); border-radius: 11px; background: var(--panel); color: var(--muted); transition: .15s;
}
.mpick-search:focus-within { border-color: var(--accent-border); box-shadow: 0 0 0 3px rgba(255, 106, 61, .1); }
.mpick-search input { flex: 1; border: 0; background: transparent; outline: none; font-size: 13px; color: var(--ink); }
.mpick-clear { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; color: var(--muted); }
.mpick-clear:hover { background: var(--panel-hover); color: var(--ink); }
.mpick-select-all { font-size: 12.5px; font-weight: 600; color: var(--ink-2); padding: 6px 8px; border-radius: 8px; white-space: nowrap; transition: .15s; }
.mpick-select-all:hover { background: var(--panel-hover); color: var(--ink); }
.mpick-tabs { display: flex; gap: 6px; padding: 0 20px 10px; border-bottom: 1px solid var(--line-soft); overflow-x: auto; scrollbar-width: none; }
.mpick-tabs button {
  height: 27px; padding: 0 10px; border-radius: 99px; border: 1px solid var(--line);
  background: var(--panel); font-size: 11.5px; color: var(--ink-2);
  display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; transition: .14s;
}
.mpick-tabs button:hover { border-color: var(--line-strong); color: var(--ink); }
.mpick-tabs button.active { background: var(--ink); color: var(--panel); border-color: var(--ink); font-weight: 600; }
.mpick-tabs button em { font-style: normal; font-size: 10.5px; opacity: .7; }
.mpick-list { flex: 1; overflow-y: auto; padding: 8px 14px; display: flex; flex-direction: column; gap: 2px; }
.mpick-empty { padding: 44px 12px; text-align: center; color: var(--muted); font-size: 12.5px; }
.mpick-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 8px; border-radius: 10px; transition: background-color .12s ease;
}
.mpick-row:hover { background: var(--panel-soft); }
.mpick-row.checked { background: var(--accent-soft); }
.mpick-left { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; cursor: pointer; }
.mpick-left input { display: none; }
.mpick-box {
  width: 17px; height: 17px; border-radius: 5px; border: 1.5px solid var(--line-strong);
  background: var(--panel); display: grid; place-items: center; flex-shrink: 0; color: #fff; transition: .14s;
}
.mpick-row.checked .mpick-box { background: var(--ink); border-color: var(--ink); color: var(--panel); }
.mpick-id { font-size: 12.5px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mpick-types {
  display: inline-flex; align-items: center; gap: 2px; padding: 2px;
  border-radius: 8px; background: var(--panel-soft); border: 1px solid var(--line); flex-shrink: 0;
}
.mpick-types button {
  height: 22px; padding: 0 7px; border-radius: 6px; font-size: 11px; font-weight: 500;
  color: var(--muted); transition: all .14s ease;
}
.mpick-types button:hover { color: var(--ink); }
.mpick-types button.active { background: var(--ink); color: var(--panel); font-weight: 600; }
.mpick-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 12px 20px; border-top: 1px solid var(--line); background: var(--panel-soft); flex-wrap: wrap;
}
.mpick-summary { font-size: 12px; color: var(--ink-2); }
.mpick-summary small { color: var(--muted); font-size: 11px; margin-left: 3px; }
.mpick-actions { display: flex; gap: 8px; }
.preset-modal, .channel-modal { background: #fff; border-radius: 18px; box-shadow: var(--shadow-lg); width: min(860px, 100%); max-height: 88vh; display: flex; flex-direction: column; overflow: hidden; }
.channel-modal { width: min(730px, 100%); }
.modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 20px 14px; border-bottom: 1px solid var(--line); }
.modal-head h3 { margin: 0; font-size: 16px; font-weight: 800; }
.modal-head p { margin: 3px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; }
.preset-grid { overflow-y: auto; padding: 15px 20px 20px; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.preset-item { border: 1px solid var(--line); border-radius: 12px; padding: 12px; text-align: left; transition: .18s; background: #fff; display: flex; flex-direction: column; }
.preset-item:hover { border-color: #ffb699; background: #fffaf7; box-shadow: var(--shadow-sm); }
.preset-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.preset-top strong { font-size: 12.5px; }
.preset-item p { margin: 5px 0 8px; font-size: 11px; color: var(--muted); line-height: 1.55; flex: 1; }
.preset-meta { display: flex; align-items: center; gap: 9px; font-size: 10px; color: var(--muted-2); }
.preset-meta svg { margin-left: auto; color: var(--accent-deep); }
.modal-body { padding: 15px 20px 5px; overflow-y: auto; }
.form-grid { display: grid; gap: 12px; }
.form-grid.two { grid-template-columns: 1fr 1fr; }
.form-grid .form-row { margin-bottom: 11px; }
.form-row .textarea { resize: vertical; padding: 9px 10px; font-size: 11.5px; line-height: 1.6; }
.key-input { position: relative; display: flex; align-items: center; }
.key-input .input { padding-right: 38px; }
.key-input .icon-btn { position: absolute; right: 3px; }
.toggle-row { display: flex; align-items: center; gap: 7px; height: 38px; font-size: 12px; font-weight: 400; color: var(--ink-2); cursor: pointer; }
.toggle-row input { display: none; }
.toggle-ui { width: 32px; height: 18px; border-radius: 99px; background: #ddd7ce; position: relative; transition: .18s; flex-shrink: 0; }
.toggle-ui::after { content: ''; position: absolute; width: 14px; height: 14px; border-radius: 50%; background: #fff; top: 2px; left: 2px; transition: .18s; box-shadow: 0 1px 3px rgba(0,0,0,.18); }
.toggle-row input:checked + .toggle-ui { background: var(--ink); }
.toggle-row input:checked + .toggle-ui::after { left: 16px; }
.test-result { font-size: 11.5px; border-radius: 9px; padding: 9px 11px; background: #fdf1f1; color: #a73b3f; border: 1px solid #f5d8d9; margin-bottom: 10px; line-height: 1.55; word-break: break-word; }
.test-result.ok { background: #eef8f1; color: #197949; border-color: #cfebd8; }
.pull-row { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; margin: -2px 0 13px; padding: 9px 10px; border: 1px solid #efeaf6; background: #faf8ff; border-radius: 10px; }
.pull-row .btn { height: 31px; font-size: 11.5px; border-color: #e2d8f3; background: #fff; color: #5d478f; flex-shrink: 0; }
.pull-row .btn:hover { border-color: #c9b6ea; background: #f6f1ff; }
.pull-row .btn:disabled { opacity: .6; }
.pull-row > span { font-size: 10.5px; line-height: 1.5; color: var(--muted); flex: 1; min-width: 200px; }
.text-model-row label { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.pull-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-bottom: 10px; }
.pull-summary .muted { flex-basis: 100%; font-size: 10px; line-height: 1.5; word-break: break-word; }
.ch-extra-box { margin: 4px 0 12px; padding: 11px 12px; border: 1px solid var(--line); border-radius: 11px; background: var(--panel-soft); }
.ch-extra-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.ch-extra-head strong { font-size: 12px; color: var(--ink); }
.ch-extra-head p { margin: 3px 0 0; font-size: 10.5px; color: var(--muted); line-height: 1.5; }
.ch-extra-presets { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 8px; font-size: 10.5px; color: var(--muted); }
.preset-pill { font-size: 10.5px; padding: 2px 7px; border-radius: 99px; border: 1px solid var(--line); background: var(--panel); color: var(--ink-2); transition: .14s; }
.preset-pill:hover { border-color: var(--accent-border); color: var(--accent-deep); background: var(--accent-soft); }
.ch-extra-list { display: flex; flex-direction: column; gap: 6px; margin-top: 9px; }
.ch-extra-row { display: grid; grid-template-columns: 18px minmax(110px, .85fr) minmax(120px, 1.15fr) 30px; align-items: center; gap: 6px; }
.ch-extra-row.off { opacity: .5; }
.ch-extra-chk { width: 15px; height: 15px; accent-color: var(--accent); cursor: pointer; }
.ch-extra-row .input { height: 32px; padding: 4px 8px; font-size: 11.5px; }
.ch-extra-row .icon-btn { width: 28px; height: 28px; }
.modal-foot { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 13px 20px; border-top: 1px solid var(--line); background: #fcfbf9; flex-wrap: wrap; }
.modal-foot > div { display: flex; gap: 7px; }
.mini-confirm { width: min(420px, 100%); background: #fff; border-radius: 17px; padding: 20px; box-shadow: var(--shadow-lg); }
.mini-confirm h3 { margin: 0 0 7px; font-size: 15px; font-weight: 800; }
.mini-confirm p { margin: 0 0 15px; font-size: 12px; color: var(--muted); line-height: 1.7; }
.confirm-actions { display: flex; justify-content: flex-end; gap: 7px; }
.danger-btn { background: #d9484d; color: #fff; border-color: #d9484d; }
.danger-btn:hover { background: #c33e43; color: #fff; }
.spin { animation: rot 1s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (max-width: 1100px) { .default-grid, .data-grid, .enhance-card { grid-template-columns: 1fr; } }
@media (max-width: 900px) {
  .settings-layout { padding: 0 12px calc(18px + env(safe-area-inset-bottom, 0px)); flex-direction: column; overflow-y: auto; -webkit-overflow-scrolling: touch; gap: 12px; }
  .set-tabs { width: 100%; display: flex; gap: 4px; overflow-x: auto; padding: 6px; flex-shrink: 0; }
  .set-tabs > button { width: auto; white-space: nowrap; flex-shrink: 0; margin: 0; height: 35px; font-size: 12px; }
  .set-tabs .chev, .set-help, .set-server { display: none; }
  .set-main { overflow: visible; flex: none; padding: 0; }
  .sec-head { flex-wrap: wrap; gap: 10px; }
  .channel-grid, .sp-grid { grid-template-columns: 1fr; }
  .data-stat-row { grid-template-columns: repeat(2, 1fr); }
  .preset-grid, .form-grid.two { grid-template-columns: 1fr; }
  .modal-scrim { padding: 10px; }
  .modal-head, .modal-body, .modal-foot { padding-left: 14px; padding-right: 14px; }
}
</style>
