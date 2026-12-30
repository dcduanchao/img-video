import { diffDrama } from '../server/dramaPatch.mjs'
import { preferredDramaVideo } from './lib/dramaProduction.js'
import { reactive, computed, watch, nextTick } from 'vue'
import { putAsset, loadAllAssets, clearAssets } from './lib/db.js'
import {
  RATIOS, requestImages, requestVideo, dataUrlToBlob, blobToDataUrl,
  chatCompletion, localVideoPlan, downloadRemote,
} from './lib/api.js'
import {
  ALL_ENHANCE_SYSTEM_PRESETS, ENHANCE_SYSTEM_PRESETS, DEFAULT_ENHANCE_SYSTEM_PROMPT, DEFAULT_ENHANCE_SYSTEM_PRESET_ID, MAX_SYSTEM_PROMPT_LENGTH,
} from './lib/promptPresets.js'
import {
  COMFY_CHANNEL_ID, SAMPLE_QWEN_WORKFLOW, autoDetectMapping, detectWorkflowKind, parseWorkflowJson,
  requestComfyImages, requestComfyVideo, waitForComfyImages, waitForComfyVideo,
} from './lib/comfyui.js'
import { fetchLocalSkills } from './lib/dramaSkills.js'
import { DRAMA_STYLE_PRESETS } from './lib/dramaRunner.js'
import { acquireModelLane, modelConcurrencyLimit, acquireLiveComfyHost, parseComfyEndpoints, normalizeComfyEndpointAuth, selectComfyPoolConfig, isComfyHostAlive, isComfyChannelId, comfyEndpointIndexOf } from './lib/concurrency.js'

const LS = {
  settings: 'wanxiang.settings.v2', history: 'wanxiang.history.v4', gallery: 'wanxiang.gallery.v4',
  canvases: 'wanxiang.canvases.v4', activeCanvas: 'wanxiang.activeCanvas.v4',
  templatesRecent: 'wanxiang.templatesRecent.v3', usage: 'wanxiang.usage.v3', skills: 'wanxiang.skills.v3',
  dramas: 'wanxiang.dramas.v1', activeDrama: 'wanxiang.activeDrama.v1', activeEpisode: 'wanxiang.activeEpisode.v1',
  studio: 'wanxiang.studioDraft.v4',
  theme: 'wanxiang.theme.v1',
  sidebarCollapsed: 'wanxiang.sidebarCollapsed.v1',
  historyCollapsed: 'wanxiang.historyCollapsed.v1',
}
/** 继承旧品牌下的渠道配置：只迁移真实渠道，演示渠道与演示模型会被过滤掉。 */
const LEGACY_SETTINGS_KEY = 'tuantuan.settings.v1'

function load(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback } catch { return fallback }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch (e) { console.warn('[persist]', e) }
}
/** 修复历史 persist() 漏查 LS[key] 导致误写裸 key（如 'dramas' / 'canvases'）的问题，并自动恢复数据。 */
function recoverRawArray(lsKey, rawKey) {
  const primary = load(lsKey, null)
  const raw = localStorage.getItem(rawKey)
  if (!raw) return Array.isArray(primary) ? primary : []
  let legacy = null
  try { legacy = JSON.parse(raw) } catch {}
  if (!Array.isArray(legacy) || !legacy.length) return Array.isArray(primary) ? primary : []
  const primaryList = Array.isArray(primary) ? primary : []
  const primaryLen = JSON.stringify(primaryList).length
  const legacyLen = raw.length
  if (!primaryList.length || legacyLen > primaryLen) {
    save(lsKey, legacy)
    try { localStorage.removeItem(rawKey) } catch {}
    return legacy
  }
  try { localStorage.removeItem(rawKey) } catch {}
  return primaryList
}
export const uid = (prefix = 'id') => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const nowIso = () => new Date().toISOString()

export const DEFAULT_CHANNELS = [
  {
    id: 'local-channel', name: '本地网关', apiUrl: 'http://127.0.0.1:38650/v1', apiKey: '', protocol: 'auto', enabled: true,
    models: ['gpt-image-2', 'gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'], videoModels: [], textModels: [],
  },
  {
    id: 'hf-channel', name: 'HF Space', apiUrl: 'https://duan0320-hf-spaces-openai-gateway.hf.space/v1', apiKey: '', protocol: 'auto', enabled: true,
    models: ['moss-image-8', 'moss-image-nsfw', 'mosss-image-4', 'z-image-turbo', 'a-qwen-image-2.1', 'a-qwen-image-2.1-2', 'a-qwen-image-2.1-6'], videoModels: [], textModels: [],
  },
]

const defaultSystemPrompts = () => ENHANCE_SYSTEM_PRESETS.map((p) => ({
  id: p.id, name: p.name, hint: p.hint || '', prompt: p.prompt, builtin: true,
}))

const defaultComfyui = () => ({
  enabled: true,
  apiUrl: 'http://127.0.0.1:8188',
  workflows: [
    {
      id: 'wf_qwen_21_t2i',
      name: 'Qwen Image 2.1 文生图',
      enabled: true,
      randomizeSeed: true,
      jsonText: JSON.stringify(SAMPLE_QWEN_WORKFLOW, null, 2),
      mapping: autoDetectMapping(SAMPLE_QWEN_WORKFLOW),
    },
  ],
})

const defaultSettings = () => ({
  channels: JSON.parse(JSON.stringify(DEFAULT_CHANNELS)),
  comfyui: defaultComfyui(),
  defaultImage: { channelId: 'local-channel', model: 'gpt-image-2' },
  defaultVideo: { channelId: '', model: '' },
  promptEnhance: {
    channelId: '', model: '',
    systemPrompts: defaultSystemPrompts(),
    activeSystemPromptId: '',
    secondarySystemPromptId: '',
    systemPrompt: DEFAULT_ENHANCE_SYSTEM_PROMPT,
    systemPromptEnabled: false,
    systemPromptPreset: DEFAULT_ENHANCE_SYSTEM_PRESET_ID,
  },
  autoRefLimit: 6,
})

/** 清除旧数据里的演示模式渠道 / 演示模型，并修复失效的默认选择。 */
function sanitizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? JSON.parse(JSON.stringify(raw)) : defaultSettings()
  const isDemoModel = (m) => /^tuantuan-demo/.test(String(m || ''))
  const cleanChannel = (c) => {
    if (!c || typeof c !== 'object') return null
    if (c.id === 'demo-channel' || c.protocol === 'demo' || c.name === '演示模式') return null
    const models = (Array.isArray(c.models) ? c.models : []).filter((m) => m && !isDemoModel(m))
    const videoModels = (Array.isArray(c.videoModels) ? c.videoModels : []).filter((m) => m && !isDemoModel(m))
    const textModels = (Array.isArray(c.textModels) ? c.textModels : []).filter((m) => m && !isDemoModel(m))
    if (!models.length && !videoModels.length && !textModels.length) return null
    return {
      ...c,
      protocol: c.protocol === 'demo' ? 'auto' : (c.protocol || 'auto'),
      maxConcurrent: Math.max(1, Math.min(32, Math.floor(Number(c.maxConcurrent) || 3))),
      models, videoModels, textModels,
    }
  }
  s.channels = (Array.isArray(s.channels) ? s.channels : []).map(cleanChannel).filter(Boolean)
  if (!s.channels.length) s.channels = JSON.parse(JSON.stringify(DEFAULT_CHANNELS))
  const rawComfy = s.comfyui && typeof s.comfyui === 'object' ? s.comfyui : defaultComfyui()
  const rawComfyEps = parseComfyEndpoints(rawComfy)
  s.comfyui = {
    enabled: rawComfy.enabled !== false,
    apiUrl: rawComfyEps[0]?.url || 'http://127.0.0.1:8188',
    apiUrls: rawComfyEps.map((e) => e.raw),
    endpointAuth: normalizeComfyEndpointAuth(rawComfy, rawComfyEps),
    perHostConcurrent: Math.max(1, Math.min(8, Math.floor(Number(rawComfy.perHostConcurrent) || 1))),
    maxOnlineHosts: Math.max(0, Math.floor(Number(rawComfy.maxOnlineHosts) || 0)),
    workflows: Array.isArray(rawComfy.workflows)
      ? rawComfy.workflows
        .filter((w) => w && typeof w === 'object' && typeof w.jsonText === 'string')
        .map((w) => ({
          id: String(w.id || uid('wf')),
          name: String(w.name || '未命名工作流').trim() || '未命名工作流',
          kind: w.kind === 'video' ? 'video' : (w.kind === 'image' ? 'image' : ''),
          enabled: w.enabled !== false,
          randomizeSeed: w.randomizeSeed !== false,
          jsonText: w.jsonText,
          mapping: w.mapping && typeof w.mapping === 'object' ? w.mapping : {},
        }))
      : defaultComfyui().workflows,
  }
  const comfyEnabledImgModels = s.comfyui.enabled ? s.comfyui.workflows.filter((w) => w.enabled !== false && !isComfyVideoWorkflow(w)).map((w) => w.name) : []
  const comfyEnabledVidModels = s.comfyui.enabled ? s.comfyui.workflows.filter((w) => w.enabled !== false && isComfyVideoWorkflow(w)).map((w) => w.name) : []
  const comfyIds = [COMFY_CHANNEL_ID, ...(rawComfyEps.length > 1 ? rawComfyEps.map(e => e.id) : [])]
  const imageChannels = [
    ...s.channels.filter((c) => c.enabled !== false && c.models.length),
    ...(comfyEnabledImgModels.length ? comfyIds.map((id) => ({ id, models: comfyEnabledImgModels })) : []),
  ]
  const videoChannels = [
    ...s.channels.filter((c) => c.enabled !== false && c.videoModels.length),
    ...(comfyEnabledVidModels.length ? comfyIds.map((id) => ({ id, videoModels: comfyEnabledVidModels })) : []),
  ]
  const valid = (choice, list, field) => choice && list.some((c) => c.id === choice.channelId && c[field].includes(choice.model))
  if (!valid(s.defaultImage, imageChannels, 'models')) {
    s.defaultImage = imageChannels[0] ? { channelId: imageChannels[0].id, model: imageChannels[0].models[0] } : { channelId: '', model: '' }
  }
  if (!valid(s.defaultVideo, videoChannels, 'videoModels')) {
    const fallback = videoChannels[0] ? { channelId: videoChannels[0].id, model: videoChannels[0].videoModels[0] } : { channelId: '', model: '' }
    s.defaultVideo = isComfyChannelId(fallback.channelId) ? preferredDramaVideo(s.comfyui.workflows, fallback) : fallback
  }
  // 旧版本的提示词增强模型是自由文本：迁移到所属渠道的文本模型目录里。
  const pe = s.promptEnhance && typeof s.promptEnhance === 'object' ? s.promptEnhance : { channelId: '', model: '' }
  const peChannel = s.channels.find((c) => c.id === pe.channelId)
  const presetIds = new Set(ALL_ENHANCE_SYSTEM_PRESETS.map((p) => p.id))
  const systemPromptPreset = presetIds.has(pe.systemPromptPreset) ? pe.systemPromptPreset : DEFAULT_ENHANCE_SYSTEM_PRESET_ID
  const systemPrompt = typeof pe.systemPrompt === 'string' && pe.systemPrompt.trim()
    ? pe.systemPrompt.slice(0, MAX_SYSTEM_PROMPT_LENGTH)
    : DEFAULT_ENHANCE_SYSTEM_PROMPT
  const systemPromptEnabled = pe.systemPromptEnabled === true
  let systemPrompts = Array.isArray(pe.systemPrompts) && pe.systemPrompts.length
    ? pe.systemPrompts
      .filter((x) => x && typeof x === 'object' && typeof x.prompt === 'string')
      .map((x) => ({
        id: String(x.id || uid('sp')),
        name: String(x.name || '未命名系统提示词').trim() || '未命名系统提示词',
        hint: String(x.hint || '').trim(),
        prompt: String(x.prompt || '').slice(0, MAX_SYSTEM_PROMPT_LENGTH),
        builtin: !!x.builtin,
      }))
    : defaultSystemPrompts()
  if (!systemPrompts.length) systemPrompts = defaultSystemPrompts()

  let activeSystemPromptId = typeof pe.activeSystemPromptId === 'string' ? pe.activeSystemPromptId : ''
  // 从旧版单条配置迁移：如果旧版开启了系统提示词且尚无 activeSystemPromptId
  if (!Array.isArray(pe.systemPrompts) && systemPromptEnabled) {
    if (systemPromptPreset === 'custom' && systemPrompt.trim()) {
      const migratedId = 'custom_migrated'
      systemPrompts.unshift({ id: migratedId, name: '自定义系统提示词', hint: '从旧版配置迁移', prompt: systemPrompt, builtin: false })
      activeSystemPromptId = migratedId
    } else if (systemPrompts.some((p) => p.id === systemPromptPreset)) {
      activeSystemPromptId = systemPromptPreset
    }
  }
  if (activeSystemPromptId && !systemPrompts.some((p) => p.id === activeSystemPromptId)) activeSystemPromptId = ''
  let secondarySystemPromptId = typeof pe.secondarySystemPromptId === 'string' ? pe.secondarySystemPromptId : ''
  if (secondarySystemPromptId && (secondarySystemPromptId === activeSystemPromptId || !systemPrompts.some((p) => p.id === secondarySystemPromptId))) {
    secondarySystemPromptId = ''
  }

  let peChannelId = '', peModel = ''
  if (peChannel && pe.model && !isDemoModel(pe.model)) {
    if (!peChannel.textModels.includes(pe.model)) peChannel.textModels.push(pe.model)
    peChannelId = peChannel.id; peModel = pe.model
  }
  s.promptEnhance = {
    channelId: peChannelId, model: peModel,
    systemPrompts, activeSystemPromptId, secondarySystemPromptId,
    systemPrompt, systemPromptEnabled: !!(activeSystemPromptId || secondarySystemPromptId), systemPromptPreset,
  }
  s.autoRefLimit = Number.isFinite(Number(s.autoRefLimit)) ? Math.max(1, Math.min(20, Number(s.autoRefLimit))) : 6
  return s
}

function freshStudioDraft() {
  const defaults = defaultSettings()
  return {
    mode: 'text', prompt: '', refs: [], ratio: '1:1', quality: '1k', count: 1, detail: 'auto', compare: false, compareModels: [], customParams: [],
    imageChannelId: defaults.defaultImage.channelId, imageModel: defaults.defaultImage.model,
    videoPrompt: '', videoMode: 'text', videoRefs: [], firstFrame: null, lastFrame: null, seconds: 5, vResolution: '720p', vAspect: '16:9',
    vChannelId: defaults.defaultVideo.channelId, vModel: defaults.defaultVideo.model, directorPlan: true, videoPlan: null,
  }
}

function normalizeStudioDraft(draft, settings) {
  const d = { ...freshStudioDraft(), ...(draft && typeof draft === 'object' ? draft : {}) }
  const isDemo = (v) => /^tuantuan-demo/.test(String(v || '')) || v === 'demo-channel'
  if (!d.imageModel || isDemo(d.imageModel) || isDemo(d.imageChannelId)) {
    d.imageChannelId = settings.defaultImage.channelId
    d.imageModel = settings.defaultImage.model
  }
  if (!d.vModel || isDemo(d.vModel) || isDemo(d.vChannelId)) {
    d.vChannelId = settings.defaultVideo.channelId
    d.vModel = settings.defaultVideo.model
  }
  if (!Array.isArray(d.compareModels)) d.compareModels = []
  d.compareModels = d.compareModels.filter((k) => !String(k).includes('demo-channel') && !String(k).includes('tuantuan-demo'))
  if (!Array.isArray(d.refs)) d.refs = []
  if (!Array.isArray(d.customParams)) d.customParams = []
  if (!Array.isArray(d.videoRefs)) d.videoRefs = []
  if (typeof d.directorPlan !== 'boolean') d.directorPlan = true
  return d
}

const initialSettings = sanitizeSettings(load(LS.settings, null) || load(LEGACY_SETTINGS_KEY, null) || defaultSettings())
const initialStudio = normalizeStudioDraft(load(LS.studio, null), initialSettings)

export const state = reactive({
  ready: false,
  view: 'studio',
  studioTab: ['text', 'edit', 'video'].includes(initialStudio.mode) ? initialStudio.mode : 'text',
  mobileSidebar: false,
  mobileInspector: false,
  assets: {},
  settings: initialSettings,
  history: load(LS.history, []),
  gallery: load(LS.gallery, []),
  canvases: load(LS.canvases, []),
  activeCanvasId: load(LS.activeCanvas, ''),
  suiteTab: 'replica',
  suiteTitleSeed: '',
  templatesRecent: load(LS.templatesRecent, []),
  usage: load(LS.usage, { images: 0, videos: 0, byDay: {} }),
  diagnostics: [],
  tasks: [],
  skills: load(LS.skills, []),
  localSkills: [],
  dramas: recoverRawArray(LS.dramas, 'dramas'),
  activeDramaId: load(LS.activeDrama, ''),
  activeEpisodeId: load(LS.activeEpisode, ''),
  skillEditorId: '',
  studio: initialStudio,
  ui: {
    templateDrawer: false, templateSource: 'all', settingsTab: 'channels', outfitPicker: null,
    lightbox: null, lightboxList: [], confirm: null, posterEditor: null, stageOpen: null,
    shortcutHelp: false, commandOpen: false,
    studioSlots: [],
    theme: load(LS.theme, 'light'),
    sidebarCollapsed: !!load(LS.sidebarCollapsed, false),
    historyCollapsed: !!load(LS.historyCollapsed, false),
  },
  toast: null,
  server: { ok: false, ffmpeg: false, db: false },
  auth: { checked: false, required: false, authenticated: true },
})

/* ------------------------------ 计算属性 ------------------------------ */

export function isComfyVideoWorkflow(wf) {
  if (!wf) return false
  if (wf.kind === 'video') return true
  if (wf.kind === 'image') return false
  if (wf.mapping?.kind === 'video') return true
  if (wf.mapping?.kind === 'image') return false
  try {
    return detectWorkflowKind(JSON.parse(wf.jsonText || '{}')) === 'video'
  } catch {
    return false
  }
}

function buildComfyGroups(comfy, models) {
  if (!models.length) return []
  const eps = parseComfyEndpoints(comfy)
  if (eps.length <= 1) {
    return [{ id: COMFY_CHANNEL_ID, name: eps[0] ? `ComfyUI · ${eps[0].name}` : 'ComfyUI 本地', models }]
  }
  return [{ id: COMFY_CHANNEL_ID, name: `ComfyUI 自动 · 在线实例 (${eps.length}台已配置)`, models },
    ...eps.map((ep) => ({ id: ep.id, name: `ComfyUI #${ep.index + 1} · ${ep.name}`, models }))]
}

export const imageGroups = computed(() => {
  const groups = state.settings.channels
    .filter((c) => c.enabled !== false && Array.isArray(c.models) && c.models.length)
    .map((c) => ({ id: c.id, name: c.name, models: [...c.models] }))
  const comfy = state.settings.comfyui
  if (comfy?.enabled && Array.isArray(comfy.workflows)) {
    const models = comfy.workflows.filter((w) => w.enabled !== false && w.name && !isComfyVideoWorkflow(w)).map((w) => w.name)
    groups.push(...buildComfyGroups(comfy, models))
  }
  return groups
})

export const videoGroups = computed(() => {
  const groups = state.settings.channels
    .filter((c) => c.enabled !== false && Array.isArray(c.videoModels) && c.videoModels.length)
    .map((c) => ({ id: c.id, name: c.name, models: [...c.videoModels] }))
  const comfy = state.settings.comfyui
  if (comfy?.enabled && Array.isArray(comfy.workflows)) {
    const models = comfy.workflows.filter((w) => w.enabled !== false && w.name && isComfyVideoWorkflow(w)).map((w) => w.name)
    groups.push(...buildComfyGroups(comfy, models))
  }
  return groups
})

export const textGroups = computed(() => state.settings.channels
  .filter((c) => c.enabled !== false && Array.isArray(c.textModels) && c.textModels.length)
  .map((c) => ({ id: c.id, name: c.name, models: [...c.textModels] })))

export const activeCanvas = computed(() => state.canvases.find((c) => c.id === state.activeCanvasId) || state.canvases[0] || null)

export function resolveChoice(groups, value, fallback) {
  const model = value?.model?.trim?.() || ''
  const g = groups.find((x) => x.id === value?.channelId && x.models.includes(model))
    || groups.find((x) => x.id === fallback?.channelId && x.models.includes(fallback?.model))
    || groups.find((x) => x.models.includes(model))
    || groups.find((x) => x.id === value?.channelId)
    || groups.find((x) => x.id === fallback?.channelId)
    || groups[0]
  return { channelId: g?.id || '', model: g && g.models.includes(model) ? model : (g?.models[0] || '') }
}

export function findChannel(id) {
  if (isComfyChannelId(id)) {
    const c = state.settings.comfyui || defaultComfyui()
    const eps = parseComfyEndpoints(c)
    const idx = comfyEndpointIndexOf(id)
    const pinned = idx >= 0 ? eps[idx] : null
    if (idx >= 0 && !pinned) return null
    return {
      id: pinned ? pinned.id : COMFY_CHANNEL_ID,
      name: pinned ? `ComfyUI #${pinned.index + 1} · ${pinned.name}` : (eps.length > 1 ? `ComfyUI 自动 (${eps.length}台)` : `ComfyUI · ${eps[0]?.name || '本地'}`),
      apiUrl: pinned ? pinned.url : (eps[0]?.url || 'http://127.0.0.1:8188'),
      pinnedComfyUrl: pinned ? pinned.url : '',
      apiKey: '',
      protocol: 'comfyui',
      refLimit: 9,
      enabled: c.enabled !== false,
    }
  }
  return state.settings.channels.find((c) => c.id === id)
}

export function srcOf(item) {
  if (!item) return ''
  if (item.src) return item.src
  if (item.assetId) return state.assets[item.assetId]?.url || ''
  return ''
}

/* ------------------------------ 本地 + SQLite 持久化 ------------------------------ */

let hydrating = false
const canSyncServer = () => !hydrating && state.server.ok && state.server.db && state.auth.authenticated
const kvTimers = {}
const colTimers = {}

function handlePossible401(res) {
  if (res && res.status === 401 && state.auth.required) {
    state.auth.authenticated = false
  }
}

function syncKvToServer(key, value, delay = 350) {
  if (!canSyncServer()) return
  clearTimeout(kvTimers[key])
  const run = async () => {
    if (!canSyncServer()) return
    try {
      const r = await fetch(`/api/state/kv/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: typeof value === 'function' ? value() : value }),
      })
      handlePossible401(r)
    } catch {}
  }
  if (delay <= 0) run()
  else kvTimers[key] = setTimeout(run, delay)
}

// Wait for the backend to save newly edited credentials before connection testing.
export async function saveComfySettings() {
  save(LS.settings, state.settings)
  if (!canSyncServer()) throw new Error('本地服务尚未连接，无法保存 ComfyUI 认证')
  clearTimeout(kvTimers.settings)
  const r = await fetch('/api/state/kv/settings', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: state.settings }),
  })
  handlePossible401(r)
  if (!r.ok) throw new Error('保存 ComfyUI 认证失败，请检查本地服务登录状态')
}

function syncCollectionToServer(name, items, delay = 450) {
  if (!canSyncServer()) return
  clearTimeout(colTimers[name])
  const run = async () => {
    if (!canSyncServer()) return
    try {
      const r = await fetch(`/api/state/collection/${encodeURIComponent(name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: typeof items === 'function' ? items() : items }),
      })
      handlePossible401(r)
    } catch {}
  }
  if (delay <= 0) run()
  else colTimers[name] = setTimeout(run, delay)
}

async function syncCollectionItemToServer(name, item) {
  if (!canSyncServer() || !item?.id) return
  try {
    const r = await fetch(`/api/state/collection/${encodeURIComponent(name)}/item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item }),
    })
    handlePossible401(r)
  } catch {}
}

async function deleteCollectionItemFromServer(name, id) {
  if (!canSyncServer() || !id) return
  try {
    const r = await fetch(`/api/state/collection/${encodeURIComponent(name)}/item/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    handlePossible401(r)
  } catch {}
}

async function clearCollectionOnServer(name) {
  if (!canSyncServer()) return
  try {
    const r = await fetch(`/api/state/collection/${encodeURIComponent(name)}`, { method: 'DELETE' })
    handlePossible401(r)
  } catch {}
}

const itemSyncTimers = {}
function syncCollectionItemDebounced(name, getItem, delay = 450) {
  if (!canSyncServer()) return
  clearTimeout(itemSyncTimers[name])
  const run = () => {
    const item = typeof getItem === 'function' ? getItem() : getItem
    if (item?.id) syncCollectionItemToServer(name, item)
  }
  if (delay <= 0) run()
  else itemSyncTimers[name] = setTimeout(run, delay)
}

function syncHistoryItemToServer(item) { return syncCollectionItemToServer('history', item) }
function deleteHistoryItemFromServer(id) { return deleteCollectionItemFromServer('history', id) }
function clearHistoryOnServer() { return clearCollectionOnServer('history') }

let lastHistoryPullAt = 0
let historyPullInFlight = null
export async function syncHistoryFromServer(force = false) {
  if (!canSyncServer() || hydrating) return false
  const now = Date.now()
  if (!force && now - lastHistoryPullAt < 1500) return false
  if (historyPullInFlight) return historyPullInFlight
  lastHistoryPullAt = now
  historyPullInFlight = (async () => {
    try {
      const r = await fetch('/api/state/collection/history', { cache: 'no-store' })
      handlePossible401(r)
      if (!r.ok) return false
      const data = await r.json()
      if (Array.isArray(data?.assets)) {
        for (const a of data.assets) {
          const prev = state.assets[a.id]
          state.assets[a.id] = { url: a.url, blob: prev?.blob || null, mime: a.mime || prev?.mime || '', name: a.name || prev?.name || '' }
        }
      }
      if (Array.isArray(data?.items)) {
        state.history = data.items
        save(LS.history, state.history)
      }
      return true
    } catch {
      return false
    } finally {
      historyPullInFlight = null
    }
  })()
  return historyPullInFlight
}

let lastColPullAt = 0
export async function syncCollectionsFromServer(force = false) {
  if (!canSyncServer() || hydrating) return false
  const now = Date.now()
  if (!force && now - lastColPullAt < 2000) return false
  lastColPullAt = now
  try {
    const [gr, dr] = await Promise.all([
      fetch('/api/state/collection/gallery', { cache: 'no-store' }),
      !state.activeEpisodeId && !dramaSaveChains.size && !dramaSaveTimers.size ? fetch('/api/state/collection/dramas', { cache: 'no-store' }) : Promise.resolve(null),
    ])
    if (gr) {
      handlePossible401(gr)
      if (gr.ok) {
        const gd = await gr.json()
        if (Array.isArray(gd?.assets)) {
          for (const a of gd.assets) {
            const prev = state.assets[a.id]
            state.assets[a.id] = { url: a.url, blob: prev?.blob || null, mime: a.mime || prev?.mime || '', name: a.name || prev?.name || '' }
          }
        }
        if (Array.isArray(gd?.items)) {
          hydrating = true
          try {
            state.gallery = gd.items
            await nextTick()
          } finally { hydrating = false }
          save(LS.gallery, state.gallery)
        }
      }
    }
    if (dr && !state.activeEpisodeId && !dramaSaveChains.size && !dramaSaveTimers.size) {
      handlePossible401(dr)
      if (dr.ok) {
        const dd = await dr.json()
        if (Array.isArray(dd?.items)) {
          hydrating = true
          try {
            state.dramas = dd.items
            resetDramaBaselines(dd.items)
            await nextTick()
          } finally { hydrating = false }
          save(LS.dramas, state.dramas)
        }
      }
    }
    return true
  } catch {
    return false
  }
}

const timers = {}
function persist(key, value, delay = 250) {
  if (hydrating) return
  clearTimeout(timers[key])
  const storageKey = LS[key] || key
  timers[key] = setTimeout(() => {
    const val = typeof value === 'function' ? value() : value
    save(storageKey, val)
    if (['settings', 'studio', 'usage', 'templatesRecent', 'skills', 'activeCanvas', 'activeDrama', 'activeEpisode'].includes(key)) {
      syncKvToServer(key, val, 0)
    }
  }, delay)
}
export function persistAll(immediate = false) {
  if (hydrating) return
  save(LS.settings, state.settings)
  save(LS.history, state.history)
  save(LS.gallery, state.gallery)
  save(LS.canvases, state.canvases)
  save(LS.activeCanvas, state.activeCanvasId)
  save(LS.templatesRecent, state.templatesRecent)
  save(LS.usage, state.usage)
  save(LS.studio, state.studio)
  save(LS.skills, state.skills)
  save(LS.dramas, state.dramas)
  save(LS.activeDrama, state.activeDramaId)
  save(LS.activeEpisode, state.activeEpisodeId)
  if (canSyncServer()) {
    const d = immediate ? 0 : 120
    syncKvToServer('settings', state.settings, d)
    syncKvToServer('studio', state.studio, d)
    syncKvToServer('usage', state.usage, d)
    syncKvToServer('templatesRecent', state.templatesRecent, d)
    syncKvToServer('skills', state.skills, d)
    syncKvToServer('activeCanvas', state.activeCanvasId, d)
    syncKvToServer('activeDrama', state.activeDramaId, d)
    syncKvToServer('activeEpisode', state.activeEpisodeId, d)
    // 所有集合（history / gallery / canvases / dramas）均按单条原子同步，禁止在 persistAll 中整表覆盖
  }
}
const dramaBaselines=new Map(), dramaSaveTimers=new Map(), dramaSaveChains=new Map()
const dramaClone=x=>JSON.parse(JSON.stringify(x))
function resetDramaBaselines(items) {
  dramaBaselines.clear()
  for(const d of items||[])dramaBaselines.set(d.id,dramaClone(d))
}
async function flushDrama(target) {
  const id=target.id
  const prior=dramaSaveChains.get(id)||Promise.resolve()
  const saveTask=prior.catch(()=>{}).then(async()=>{
    const snapshot=dramaClone(target), base=dramaBaselines.get(id)
    const patch=base?diffDrama(base,snapshot):null
    if(patch&&!patch.length)return true
    const payload=base?{id,patch}:{item:snapshot,createOnly:true}
    try {
      const r=await fetch('/api/state/collection/dramas/item',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
      handlePossible401(r)
      if(!r.ok){const j=await r.json().catch(()=>({}));throw new Error(j.error||'项目同步失败')}
      dramaBaselines.set(id,snapshot)
      return true
    } catch(err) {
      toast(err.message||'项目同步失败，请刷新后重试','error',5200)
      return false
    }
  })
  dramaSaveChains.set(id,saveTask)
  try{return await saveTask}finally{if(dramaSaveChains.get(id)===saveTask)dramaSaveChains.delete(id)}
}
// Asset extraction already committed an authoritative snapshot on the server.
export async function acceptExtractedAssets(projectId,assets){
  await dramaSaveChains.get(projectId)?.catch(()=>{})
  const target=state.dramas.find(d=>d.id===projectId)
  if(!target)return
  const baseline=dramaBaselines.get(projectId)
  if(baseline)baseline.assets=dramaClone(assets)
  target.assets=assets
  save(LS.dramas,state.dramas)
}
export async function clearProjectAssets(drama){
  if(!drama?.id)throw Error('项目不存在')
  if(canSyncServer()){
    if(!await persistDramas(true,drama))throw Error('项目尚未成功同步，请刷新后重试')
    const r=await fetch('/api/dramas/'+encodeURIComponent(drama.id)+'/assets/clear',{method:'POST'})
    handlePossible401(r)
    const result=await r.json().catch(()=>({}))
    if(!r.ok||!Array.isArray(result.assets))throw Error(result.error||'清空资产失败')
    await acceptExtractedAssets(drama.id,result.assets)
    return result.removed
  }
  const removed=drama.assets?.length||0
  drama.assets=[]
  await persistDramas(true,drama)
  return removed
}
export async function clearProjectEpisodeShots(drama,episode){
  if(!drama?.id||!episode?.id)throw Error('项目或剧集不存在')
  if(canSyncServer()){
    if(!await persistDramas(true,drama))throw Error('项目尚未成功同步，请刷新后重试')
    const r=await fetch('/api/dramas/'+encodeURIComponent(drama.id)+'/episodes/'+encodeURIComponent(episode.id)+'/shots/clear',{method:'POST'})
    handlePossible401(r)
    const result=await r.json().catch(()=>({}))
    if(!r.ok||!Array.isArray(result.shots)||result.episodeId!==episode.id)throw Error(result.error||'清空分镜失败')
    await dramaSaveChains.get(drama.id)?.catch(()=>{})
    const target=state.dramas.find(d=>d.id===drama.id)?.episodes?.find(e=>e.id===episode.id)
    const baseline=dramaBaselines.get(drama.id)?.episodes?.find(e=>e.id===episode.id)
    const values={shots:[],exportedUrl:result.exportedUrl,exportedDuration:result.exportedDuration,updatedAt:result.updatedAt}
    if(baseline)Object.assign(baseline,dramaClone(values))
    if(target)Object.assign(target,values)
    save(LS.dramas,state.dramas)
    return result.removed
  }
  if(state.server.db)throw Error('服务端暂不可用，无法安全清空旧拆镜断点')
  const removed=episode.shots?.length||0
  Object.assign(episode,{shots:[],exportedUrl:'',exportedDuration:0,updatedAt:nowIso()})
  await persistDramas(true,drama)
  return removed
}
export function persistDramas(immediate = false, targetDrama = null) {
  if (hydrating) return Promise.resolve(true)
  const target=targetDrama||state.dramas.find(d=>d.id===state.activeDramaId)
  if(!canSyncServer()) {save(LS.dramas,state.dramas);return Promise.resolve(true)}
  if (!target?.id) return Promise.resolve(true)
  clearTimeout(dramaSaveTimers.get(target.id))
  if(immediate===true)return flushDrama(target)
  dramaSaveTimers.set(target.id,setTimeout(()=>{dramaSaveTimers.delete(target.id);flushDrama(target)},450))
  return Promise.resolve(true)
}
export function persistCanvases(immediate = false, targetCanvas = null) {
  if (hydrating) return
  save(LS.canvases, state.canvases)
  const target = targetCanvas || state.canvases.find((c) => c.id === state.activeCanvasId) || null
  if (target?.id) {
    syncCollectionItemDebounced('canvases', () => target, immediate === true ? 0 : 350)
  }
}
export function persistHistory() {
  if (hydrating) return
  save(LS.history, state.history)
}
export function persistGallery() {
  if (hydrating) return
  save(LS.gallery, state.gallery)
}
export function persistStudio() { persist('studio', () => state.studio, 400) }
export function persistUsage() {
  if (hydrating) return
  save(LS.usage, state.usage)
  syncKvToServer('usage', () => state.usage, 250)
}
watch(() => state.studio, () => persistStudio(), { deep: true })
watch(() => state.studioTab, (tab) => {
  const mode = tab === 'video' ? 'video' : (tab === 'edit' ? 'edit' : 'text')
  if (state.studio.mode !== mode) state.studio.mode = mode
})
watch(() => state.settings, () => persist('settings', () => state.settings, 300), { deep: true })
watch(() => state.canvases, () => persistCanvases(), { deep: true })
watch(() => state.dramas, () => persistDramas(), { deep: true })
watch(() => state.activeCanvasId, (v) => { if (!hydrating) { save(LS.activeCanvas, v); syncKvToServer('activeCanvas', v, 200) } })
watch(() => state.activeDramaId, (v) => { if (!hydrating) { save(LS.activeDrama, v); syncKvToServer('activeDrama', v, 200) } })
watch(() => state.activeEpisodeId, (v) => { if (!hydrating) { save(LS.activeEpisode, v); syncKvToServer('activeEpisode', v, 200) } })
watch(() => state.templatesRecent, () => { if (!hydrating) { save(LS.templatesRecent, state.templatesRecent); syncKvToServer('templatesRecent', state.templatesRecent, 300) } }, { deep: true })

/* ------------------------------ 启动与资产 ------------------------------ */

export function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light'
  state.ui.theme = t
  document.documentElement.setAttribute('data-theme', t)
  save(LS.theme, t)
}
export function toggleTheme() {
  applyTheme(state.ui.theme === 'dark' ? 'light' : 'dark')
}
export function toggleSidebar() {
  state.ui.sidebarCollapsed = !state.ui.sidebarCollapsed
  save(LS.sidebarCollapsed, state.ui.sidebarCollapsed)
}
export function toggleHistoryPanel() {
  state.ui.historyCollapsed = !state.ui.historyCollapsed
  save(LS.historyCollapsed, state.ui.historyCollapsed)
}

async function uploadAssetBlob(id, blob, meta = {}) {
  const r = await fetch('/api/assets', {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || meta.mime || 'application/octet-stream',
      'X-Asset-Id': encodeURIComponent(id),
      'X-Filename': encodeURIComponent(meta.name || `${id}.png`),
    },
    body: blob,
  })
  handlePossible401(r)
  if (!r.ok) throw new Error(`上传资产失败 (${r.status})`)
  const j = await r.json()
  return j.asset
}

async function migrateLocalToServer(localAssets) {
  try {
    for (const a of localAssets || []) {
      if (!a?.id || !a?.blob) continue
      try {
        const rec = await uploadAssetBlob(a.id, a.blob, { name: a.name, mime: a.mime })
        if (rec) state.assets[a.id] = { url: rec.url, blob: a.blob, mime: rec.mime, name: rec.name }
      } catch {}
    }
    const pushKv = (k, v) => fetch(`/api/state/kv/${encodeURIComponent(k)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: v }),
    }).catch(() => {})
    const pushCol = (c, items) => fetch(`/api/state/collection/${encodeURIComponent(c)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
    }).catch(() => {})
    await Promise.all([
      pushKv('settings', state.settings),
      pushKv('studio', state.studio),
      pushKv('usage', state.usage),
      pushKv('templatesRecent', state.templatesRecent),
      pushKv('skills', state.skills),
      pushKv('activeCanvas', state.activeCanvasId),
      pushKv('activeDrama', state.activeDramaId),
      pushKv('activeEpisode', state.activeEpisodeId),
      pushCol('history', state.history),
      pushCol('gallery', state.gallery),
      pushCol('canvases', state.canvases),
      pushCol('dramas', state.dramas),
    ])
    toast('已将当前浏览器本地数据自动迁移至服务端 SQLite', 'info', 3600)
  } catch (e) {
    console.warn('[migrate] failed', e)
  }
}

async function hydrateFromServer() {
  let localAssets = []
  try {
    localAssets = await loadAllAssets()
    for (const a of localAssets) state.assets[a.id] = { url: URL.createObjectURL(a.blob), blob: a.blob, mime: a.mime, name: a.name }
  } catch (e) { console.warn('load assets failed', e) }

  if (state.server.ok && state.server.db && state.auth.authenticated) {
    try {
      const br = await fetch('/api/state/bootstrap', { cache: 'no-store' })
      if (br.status === 401) {
        state.auth.authenticated = false
        return
      }
      if (br.ok) {
        const boot = await br.json()
        const hasLocalData = Boolean(
          localStorage.getItem(LS.settings)
          || state.history.length
          || state.gallery.length
          || state.canvases.length
          || state.dramas.length
          || localAssets.length,
        )
        if (boot.hasData) {
          hydrating = true
          try {
            const kv = boot.kv || {}
            if (kv.settings) state.settings = sanitizeSettings(kv.settings)
            if (kv.studio) Object.assign(state.studio, normalizeStudioDraft(kv.studio, state.settings))
            state.studioTab = ['text', 'edit', 'video'].includes(state.studio.mode) ? state.studio.mode : 'text'
            if (kv.usage) state.usage = kv.usage
            if (Array.isArray(kv.templatesRecent)) state.templatesRecent = kv.templatesRecent
            if (Array.isArray(kv.skills)) state.skills = kv.skills
            if (typeof kv.activeCanvas === 'string') state.activeCanvasId = kv.activeCanvas
            if (typeof kv.activeDrama === 'string') state.activeDramaId = kv.activeDrama
            if (typeof kv.activeEpisode === 'string') state.activeEpisodeId = kv.activeEpisode
            state.history = Array.isArray(boot.history) ? boot.history : []
            state.gallery = Array.isArray(boot.gallery) ? boot.gallery : []
            state.canvases = Array.isArray(boot.canvases) ? boot.canvases : []
            state.dramas = Array.isArray(boot.dramas) ? boot.dramas : []
            resetDramaBaselines(state.dramas)
            for (const a of boot.assets || []) {
              const prev = state.assets[a.id]
              state.assets[a.id] = { url: a.url, blob: prev?.blob || null, mime: a.mime || prev?.mime || '', name: a.name || prev?.name || '' }
            }
            // 等待 Vue 异步 watch 微任务全部刷完再解除 hydrating，防止刚拉取就反向写回服务端
            await nextTick()
          } finally {
            hydrating = false
          }
          // 同步刷新一份 localStorage 缓存用于离线兜底
          save(LS.settings, state.settings)
          save(LS.history, state.history)
          save(LS.gallery, state.gallery)
          save(LS.canvases, state.canvases)
          save(LS.dramas, state.dramas)
          save(LS.usage, state.usage)
          save(LS.studio, state.studio)
        } else if (hasLocalData) {
          await migrateLocalToServer(localAssets)
          resetDramaBaselines(state.dramas)
        }
      }
    } catch (e) {
      console.warn('[bootstrap] failed', e)
    }
  }

  await refreshLocalSkills()
  if (!state.canvases.some((c) => c.id === state.activeCanvasId)) state.activeCanvasId = state.canvases[0]?.id || ''
}

let liveSyncBound = false
function bindLiveSync() {
  if (typeof window === 'undefined' || liveSyncBound) return
  liveSyncBound = true
  const pullAll = () => {
    syncHistoryFromServer()
    syncCollectionsFromServer()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullAll()
  })
  window.addEventListener('focus', () => {
    pullAll()
  })
  window.addEventListener('storage', (e) => {
    if (e.key === LS.history) syncHistoryFromServer(true)
    if (e.key === LS.gallery || e.key === LS.dramas) syncCollectionsFromServer(true)
  })
  setInterval(() => {
    if (document.visibilityState === 'visible') pullAll()
  }, 15000)
}

export async function loginWithPassword(password) {
  const r = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || '访问密码错误')
  state.auth.authenticated = true
  state.ready = false
  await hydrateFromServer()
  bindLiveSync()
  state.ready = true
  return true
}

export async function logoutSession() {
  try { await fetch('/api/auth/logout', { method: 'POST' }) } catch {}
  state.auth.authenticated = false
}

export async function initStore() {
  document.documentElement.setAttribute('data-theme', state.ui.theme === 'dark' ? 'dark' : 'light')
  try {
    const r = await fetch('/api/health', { cache: 'no-store' })
    const j = await r.json()
    state.server = { ok: !!j.ok, ffmpeg: !!j.ffmpeg, db: !!j.db }
    state.auth = { checked: true, required: !!j.authRequired, authenticated: !j.authRequired || !!j.authenticated }
  } catch {
    state.server = { ok: false, ffmpeg: false, db: false }
    state.auth = { checked: true, required: false, authenticated: true }
  }

  if (state.auth.required && !state.auth.authenticated) {
    state.ready = true
    return
  }

  await hydrateFromServer()
  bindLiveSync()
  state.ready = true
}

export async function refreshLocalSkills() {
  try {
    state.localSkills = await fetchLocalSkills()
  } catch (e) {
    console.warn('load local skills failed', e)
  }
  return state.localSkills
}

export function createDramaEpisode(drama, title = '') {
  const num = (drama.episodes?.length || 0) + 1
  const ep = {
    id: uid('ep'),
    index: num,
    title: title || `第 ${num} 集`,
    step: 'source',
    sourceText: '',
    rewrittenScript: '',
    rewriteSkillId: 'drama-script-rewriter',
    extractSkillId: 'drama-asset-extractor',
    storyboardSkillId: 'drama-storyboard-breaker',
    videoPromptSkillId: 'drama-video-prompt',
    textModel: { ...(state.settings.promptEnhance || { channelId: '', model: '' }) },
    imageModel: { ...(state.settings.defaultImage || { channelId: '', model: '' }) },
    videoModel: isComfyChannelId(state.settings.defaultVideo?.channelId)
      ? preferredDramaVideo(state.settings.comfyui?.workflows, { ...state.settings.defaultVideo, channelId: COMFY_CHANNEL_ID })
      : { ...(state.settings.defaultVideo || { channelId: '', model: '' }) },
    autoChainSameScene: true,
    shots: [],
    exportedUrl: '',
    exportedDuration: 0,
    updatedAt: nowIso(),
  }
  if (!Array.isArray(drama.episodes)) drama.episodes = []
  drama.episodes.push(ep)
  drama.updatedAt = nowIso()
  persistDramas(false, drama)
  return ep
}

export function createDramaProject({ title = '未命名短剧', styleId = 'cinematic', aspect = '9:16', maxShotSeconds = 10 } = {}) {
  const preset = DRAMA_STYLE_PRESETS.find((p) => p.id === styleId) || DRAMA_STYLE_PRESETS[0]
  const drama = {
    id: uid('drama'),
    title: String(title || '未命名短剧').trim() || '未命名短剧',
    styleId: preset.id,
    stylePrompt: preset.prompt,
    aspect,
    maxShotSeconds: Number(maxShotSeconds) || 10,
    assets: [],
    episodes: [],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  }
  createDramaEpisode(drama, '第 1 集')
  state.dramas.unshift(drama)
  state.activeDramaId = drama.id
  persistDramas(true, drama)
  return drama
}

export function deleteDramaProject(id) {
  const idx = state.dramas.findIndex((d) => d.id === id)
  if (idx >= 0) state.dramas.splice(idx, 1)
  if (state.activeDramaId === id) {
    state.activeDramaId = state.dramas[0]?.id || ''
    state.activeEpisodeId = ''
  }
  save(LS.dramas, state.dramas)
  clearTimeout(dramaSaveTimers.get(id)); dramaSaveTimers.delete(id); dramaBaselines.delete(id)
  deleteCollectionItemFromServer('dramas', id)
}

export function openSkillInWorkshop(skillId) {
  state.skillEditorId = skillId || ''
  state.view = 'skills'
}

export async function registerAsset(blob, meta = {}) {
  const id = uid('asset')
  if (state.server.ok && state.server.db && state.auth.authenticated) {
    try {
      const rec = await uploadAssetBlob(id, blob, meta)
      if (rec?.url) {
        state.assets[id] = { url: rec.url, blob, mime: rec.mime || blob.type || meta.mime || '', name: rec.name || meta.name || '' }
        putAsset(id, blob, meta).catch(() => {})
        return id
      }
    } catch (e) {
      console.warn('[registerAsset] server upload failed, fallback to IndexedDB:', e)
    }
  }
  await putAsset(id, blob, meta)
  state.assets[id] = { url: URL.createObjectURL(blob), blob, mime: blob.type || meta.mime || '', name: meta.name || '' }
  return id
}

export async function storeDataUrl(dataUrl, meta = {}) {
  const blob = dataUrlToBlob(dataUrl)
  return await registerAsset(blob, meta)
}

async function refToPayload(ref) {
  let blob = null, dataUrl = ref.dataUrl || ''
  if (ref.assetId && state.assets[ref.assetId]) {
    blob = state.assets[ref.assetId].blob || null
    if (!blob && state.assets[ref.assetId].url) {
      const r = await fetch(state.assets[ref.assetId].url)
      if (!r.ok) throw new Error(`读取参考图失败：${ref.name || ref.assetId}`)
      blob = await r.blob()
      state.assets[ref.assetId].blob = blob
    }
  } else if (ref.imageSrc || ref.src) {
    // 图库素材：缩略图用于界面预览，提交生成时读取高分辨率原图
    const source = ref.imageSrc || ref.src
    if (source.startsWith('data:')) {
      blob = dataUrlToBlob(source)
    } else {
      const r = await fetch(source)
      if (!r.ok) throw new Error(`读取参考图失败：${ref.name || source}`)
      const fetched = await r.blob()
      if (!/^image\//.test(fetched.type || '') || !fetched.size) throw new Error(`参考图不是有效图片：${ref.name || ''}`)
      blob = fetched
    }
  }
  if (!blob && dataUrl) blob = dataUrlToBlob(dataUrl)
  if (!blob) throw new Error('参考图素材无法读取')
  if (!dataUrl) dataUrl = await blobToDataUrl(blob)
  return { blob, dataUrl, mimeType: blob.type || 'image/png', name: ref.name || 'reference.png' }
}

export async function importImageFiles(files, { max = 5, maxBytes = 10 * 1024 * 1024 } = {}) {
  const out = []
  for (const file of Array.from(files || [])) {
    if (!/^image\/(png|jpeg|webp|gif)/.test(file.type)) { toast(`不支持的图片格式：${file.name}`, 'error'); continue }
    if (file.size > maxBytes) { toast(`单张图片不能超过 10MB：${file.name}`, 'error'); continue }
    if (out.length >= max) { toast(`最多添加 ${max} 张参考图`, 'info'); break }
    const assetId = await registerAsset(file, { name: file.name, mime: file.type })
    out.push({ id: uid('ref'), assetId, name: file.name, size: file.size, type: file.type })
  }
  return out
}

export async function uploadBlobToServer(blob, filename = 'clip.mp4') {
  const r = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(filename) }, body: blob })
  if (!r.ok) throw new Error('上传失败')
  return await r.json()
}

export async function persistRemoteVideo(url, { comfy = false } = {}) {
  if (!url || url.startsWith('/')) return url
  try {
    const qs = `${comfy ? 'comfy=1&' : ''}url=${encodeURIComponent(url)}`
    const r = await fetch(`/api/download?${qs}`)
    if (!r.ok) throw new Error(`下载失败 (${r.status})`)
    const blob = await r.blob()
    if (blob.size > 150 * 1024 * 1024) throw new Error('视频过大')
    const up = await uploadBlobToServer(blob, 'generated-video.mp4')
    return up.url
  } catch (e) {
    console.warn('persistRemoteVideo', e)
    if (comfy) throw new Error(`拉取 ComfyUI 生成视频失败：${e.message || e}`)
    return url
  }
}

/* ------------------------------ 提示、诊断、用量 ------------------------------ */

let toastTimer = null
export function toast(message, type = 'success', ms = 2800) {
  state.toast = { message, type, id: Date.now() }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { state.toast = null }, ms)
}

export function pushDiagnostic(entry) {
  state.diagnostics.unshift({ id: uid('diag'), time: nowIso(), ...entry })
  if (state.diagnostics.length > 100) state.diagnostics.length = 100
}

function trackUsage(kind, count = 1) {
  const day = new Date().toISOString().slice(0, 10)
  if (kind === 'image') state.usage.images += count
  if (kind === 'video') state.usage.videos += count
  state.usage.byDay[day] = (state.usage.byDay[day] || 0) + count
  if (Object.keys(state.usage.byDay).length > 60) {
    const keys = Object.keys(state.usage.byDay).sort().slice(-60)
    state.usage.byDay = Object.fromEntries(keys.map((k) => [k, state.usage.byDay[k]]))
  }
  save(LS.usage, state.usage)
}

/* ------------------------------ 历史与画廊 ------------------------------ */

export function formatElapsed(ms) {
  const n = Number(ms || 0)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1000) return `${Math.round(n)}ms`
  const sec = n / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return s ? `${m}m${s}s` : `${m}m`
}

export function pushHistory(item) {
  state.history.unshift(item)
  if (state.history.length > 300) state.history.length = 300
  save(LS.history, state.history)
  syncHistoryItemToServer(item)
  return item
}

export function removeHistory(item) {
  const i = state.history.findIndex((x) => x.id === item.id)
  if (i >= 0) state.history.splice(i, 1)
  save(LS.history, state.history)
  if (item?.id) deleteHistoryItemFromServer(item.id)
  toast('已删除历史记录')
}

export function clearHistory() {
  state.history.splice(0, state.history.length)
  save(LS.history, state.history)
  clearHistoryOnServer()
  toast('历史记录已清空')
}

export function addHistoryToGallery(item) {
  if (state.gallery.some((g) => g.historyId === item.id)) { toast('已在素材库中', 'info'); return state.gallery.find((g) => g.historyId === item.id) }
  const g = {
    id: uid('g'), kind: item.kind, src: item.src, assetId: item.assetId, prompt: item.prompt, model: item.model,
    channelName: item.channelName, ratio: item.ratio, width: item.width, height: item.height, duration: item.duration,
    elapsedMs: item.elapsedMs || 0,
    tags: [], favorite: false, createdAt: nowIso(), historyId: item.id,
  }
  state.gallery.unshift(g)
  save(LS.gallery, state.gallery)
  syncCollectionItemToServer('gallery', g)
  toast('已加入素材库')
  return g
}

export function pushGalleryItem(item) {
  const g = { id: uid('g'), kind: item.kind || 'image', tags: [], favorite: false, createdAt: nowIso(), ...item }
  state.gallery.unshift(g)
  save(LS.gallery, state.gallery)
  syncCollectionItemToServer('gallery', g)
  return g
}

export function removeGalleryItem(item) {
  const i = state.gallery.findIndex((x) => x.id === item.id)
  if (i >= 0) state.gallery.splice(i, 1)
  save(LS.gallery, state.gallery)
  if (item?.id) deleteCollectionItemFromServer('gallery', item.id)
}

export function toggleGalleryFavorite(item) {
  item.favorite = !item.favorite
  const h = state.history.find((x) => x.id === item.historyId)
  if (h) h.favorite = item.favorite
  save(LS.gallery, state.gallery)
  syncCollectionItemToServer('gallery', item)
  toast(item.favorite ? '已收藏' : '已取消收藏', 'info', 1400)
}

export function updateGalleryTags(item, tags) {
  item.tags = tags
  save(LS.gallery, state.gallery)
  syncCollectionItemToServer('gallery', item)
}

export async function generationConcurrency(choice, selectedHosts = []) {
  const channel = findChannel(choice?.channelId)
  if (!channel) return 1
  if (!isComfyChannelId(choice.channelId)) return modelConcurrencyLimit(channel,choice.model)
  const config = state.settings.comfyui
  const endpoints = parseComfyEndpoints(selectComfyPoolConfig(config,selectedHosts,channel.pinnedComfyUrl))
  const online=(await Promise.all(endpoints.map(async e=>await isComfyHostAlive(e.url)))).filter(Boolean).length
  if(!online)throw new Error('所选 ComfyUI 实例均离线，请先启动或重新选择实例')
  // 保留已选实例的排队容量；真正的在线槽位由 acquireLiveComfyHost 动态检查。
  return Math.max(1,Math.min(endpoints.length,Number(config.maxOnlineHosts)||endpoints.length)*(Number(config.perHostConcurrent)||1))
}

/* ------------------------------ 图像生成 ------------------------------ */

export async function runImageGeneration({ onSubmitted, prompt, ratio = '1:1', quality = 'auto', count = 1, detail = 'auto', channelId, model, refs = [], mode = 'text', source = 'studio', gallery = false, label = '', comfyOverrides = null, comfyHostUrls = [], extraParams = null, onProgress = null }) {
  const clean = String(prompt || '').trim()
  if (!clean) throw new Error('请输入画面描述')
  if (clean.length > 4000) throw new Error('提示词超过 4000 字符，请精简描述')
  const channel = findChannel(channelId)
  if (!channel) throw new Error('没有可用的生成渠道，请先到设置中添加并配置 API')
  if (!model) throw new Error('请先选择图像模型，再到设置中配置对应渠道')
  if (!channel.apiUrl) throw new Error(`渠道「${channel.name}」尚未配置 API 地址`)
  const limit = Math.min(20, Number(channel.refLimit || state.settings.autoRefLimit || 5))
  if (refs.length > limit) throw new Error(`当前模型最多支持 ${limit} 张参考图，已选 ${refs.length} 张`)
  const apiKey = channel.apiKey || ''
  const taskId = uid('imgtask')
  state.tasks.unshift({ id: taskId, kind: 'image', status: 'running', prompt: clean, model, channelName: channel.name, startedAt: Date.now(), count })
  try {
    onProgress?.('准备输入素材…',{phase:'preparing',model})
    const payloadRefs = await Promise.all(refs.map(refToPayload))
    let results = []
    const batchStart = Date.now()
    if (isComfyChannelId(channelId)) {
      const comfy = state.settings.comfyui
      const wf = comfy?.workflows?.find((w) => w.enabled !== false && (w.name === model || w.id === model))
      if (!wf) throw new Error(`未找到已启用的 ComfyUI 工作流「${model}」`)
      const poolCfg = selectComfyPoolConfig(comfy, comfyHostUrls, channel.pinnedComfyUrl)
      const requiredNodeTypes = Object.values(parseWorkflowJson(wf.jsonText)).map(n=>n.class_type).filter(Boolean)
      const eps = parseComfyEndpoints(comfy)
      const labelOf = (u) => {
        const hit = eps.find((e) => e.url === u)
        return hit ? `ComfyUI #${hit.index + 1} · ${hit.name}` : u
      }
      const hasBatchMap = Boolean(wf.mapping?.batchSizePath || String(wf.jsonText || '').includes('{{batch_size}}'))
      const runOneComfy = async (n) => {
        onProgress?.('正在检测在线 ComfyUI 实例及所需节点…',{phase:'preparing',model})
        const slot = await acquireLiveComfyHost(poolCfg, comfy.perHostConcurrent || 1, (pos, total) => {
          onProgress?.(`排队等待空闲 ComfyUI（第 ${pos} 位 / ${total} 台）…`,{phase:'queued',model})
        }, model, requiredNodeTypes)
        try {
          const startedAt = Date.now(), usedChannelName = labelOf(slot.url)
          onProgress?.(`在线 ${slot.onlineCount} 台 / 兼容 ${slot.compatibleCount} 台 / 使用最多 ${slot.selectedCount} 台，已分配 ${usedChannelName}…`,{phase:'running',host:usedChannelName,model})
          const images = await requestComfyImages({ ...comfy, apiUrl: slot.url }, wf, clean, { ratio, quality, count: n, detail, comfyOverrides, onSubmitted }, payloadRefs)
          return images.map(r=>({...r, usedChannelName, elapsedMs:Math.max(1,Date.now()-startedAt)}))
        } finally {
          slot.release()
        }
      }
      if ((hasBatchMap && (channel.pinnedComfyUrl || parseComfyEndpoints(poolCfg).length===1 || Number(comfy.maxOnlineHosts)===1)) || count === 1) {
        results = await runOneComfy(count)
      } else {
        const parts = await Promise.all(Array.from({ length: count }, () => runOneComfy(1)))
        results = parts.flat()
      }
    } else {
      if (!apiKey && !/127\.0\.0\.1|localhost/.test(channel.apiUrl)) throw new Error(`请先在设置中填写渠道「${channel.name}」的 API Key`)
      const maxConc = modelConcurrencyLimit(channel, model)
      const runOneCloud = async () => {
        const release = await acquireModelLane(channel, model, (pos) => {
          onProgress?.(`排队等待并发槽位（第 ${pos} 位，上限 ${maxConc}）…`,{phase:'queued',host:channel.name,model})
        })
        try {
          const startedAt = Date.now()
          onProgress?.('正在生图…',{phase:'running',host:channel.name,model})
          const arr = await requestImages(channel, model, clean, { ratio, quality, count: 1, detail, extraParams }, payloadRefs)
          return {...arr[0], usedChannelName:channel.name, elapsedMs:Math.max(1,Date.now()-startedAt)}
        } finally {
          release()
        }
      }
      results = await Promise.all(Array.from({ length: count }, () => runOneCloud()))
    }
    const elapsedMs = Math.max(1, Date.now() - batchStart)
    onProgress?.('生成成功，正在下载并保存图片…',{phase:'saving',model})
    const items = []
    for (const res of results) {
      let assetId = '', src = '', width = 0, height = 0
      if (res.dataUrl) {
        const blob = dataUrlToBlob(res.dataUrl)
        assetId = await registerAsset(blob, { name: `${model}-${taskId}.png`, mime: blob.type })
        try { width = await imageDim(assetId, 'w'); height = await imageDim(assetId, 'h') } catch {}
      } else if (res.url) {
        const isComfy = isComfyChannelId(channelId)
        try {
          const blob = await downloadRemote(res.url, { comfy: isComfy })
          assetId = await registerAsset(blob, { name: `${model}-${taskId}.png`, mime: blob.type })
          try { width = await imageDim(assetId, 'w'); height = await imageDim(assetId, 'h') } catch {}
        } catch (err) {
          if (isComfy) throw new Error(`拉取 ComfyUI 生成图片失败（请检查该 ComfyUI 节点的认证配置）：${err.message || err}`)
          src = res.url
        }
      }
      const finalRatio = ratio && ratio !== 'auto' ? ratio : inferRatioFromWH(width, height)
      const item = pushHistory({
        id: uid('h'), kind: 'image', assetId, src, prompt: clean, enhancedPrompt: label || undefined, model,
        channelName: res.usedChannelName || channel.name, ratio: finalRatio, width, height, createdAt: nowIso(), mode,
        status: 'done', refsCount: refs.length, elapsedMs:res.elapsedMs || elapsedMs,
      })
      if (gallery) addHistoryToGallery(item)
      items.push(item)
    }
    trackUsage('image', items.length)
    const task = state.tasks.find((t) => t.id === taskId)
    if (task) { task.status = 'done'; task.finishedAt = Date.now(); task.elapsedMs = elapsedMs }
    if (source === 'studio') toast(`已生成 ${items.length} 张图片 · 耗时 ${formatElapsed(elapsedMs)}`)
    return items
  } catch (e) {
    pushDiagnostic({ kind: 'image', channel: channel.name, model, message: String(e.message || e) })
    const task = state.tasks.find((t) => t.id === taskId)
    if (task) { task.status = 'failed'; task.error = String(e.message || e); task.finishedAt = Date.now() }
    throw e
  }
}

function inferRatioFromWH(w, h) {
  if (!w || !h) return '1:1'
  const val = w / h
  const known = [
    ['1:1', 1], ['3:4', 3 / 4], ['4:3', 4 / 3], ['2:3', 2 / 3], ['3:2', 3 / 2],
    ['9:16', 9 / 16], ['16:9', 16 / 9], ['21:9', 21 / 9],
  ]
  for (const [label, target] of known) {
    if (Math.abs(val - target) / target < 0.04) return label
  }
  const gcd = (a, b) => (b ? gcd(b, a % b) : a)
  const g = gcd(Math.round(w), Math.round(h))
  return `${Math.round(w / g)}:${Math.round(h / g)}`
}

async function imageDim(assetId, which) {
  const asset = state.assets[assetId]
  if (!asset) return 0
  const url = asset.url
  const img = new Image()
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url })
  return which === 'w' ? img.naturalWidth : img.naturalHeight
}

/** 获取「设置 → 系统提示词」中当前已开启的系统提示词（未开启则返回 null）。 */
/** 获取当前生效的「主 + 辅」系统提示词组合（用于智能增强与短剧工坊等）。 */
export function getActiveSystemPrompt() {
  const cfg = state.settings.promptEnhance
  if (!Array.isArray(cfg?.systemPrompts)) return null
  const primary = cfg.activeSystemPromptId
    ? cfg.systemPrompts.find((p) => p.id === cfg.activeSystemPromptId && p.prompt?.trim())
    : null
  const secondary = cfg.secondarySystemPromptId && cfg.secondarySystemPromptId !== cfg.activeSystemPromptId
    ? cfg.systemPrompts.find((p) => p.id === cfg.secondarySystemPromptId && p.prompt?.trim())
    : null
  if (!primary && !secondary) return null
  const parts = []
  const names = []
  if (primary) {
    parts.push(primary.prompt.trim())
    names.push(`主:${primary.name || '主提示词'}`)
  }
  if (secondary) {
    parts.push(secondary.prompt.trim())
    names.push(`辅:${secondary.name || '辅提示词'}`)
  }
  return {
    id: [primary?.id, secondary?.id].filter(Boolean).join('+'),
    primaryId: primary?.id || '',
    secondaryId: secondary?.id || '',
    name: names.join(' + '),
    prompt: parts.join('\n\n').slice(0, MAX_SYSTEM_PROMPT_LENGTH * 2),
  }
}

export async function enhancePromptText(prompt, override = null) {
  const clean = String(prompt || '').trim()
  if (!clean) throw new Error('请先输入提示词')
  const cfg = state.settings.promptEnhance
  const useLocal = override && override.channelId === '__local__'
  const channelId = useLocal ? '' : (override?.channelId || cfg?.channelId || '')
  const model = useLocal ? '' : (override?.model || cfg?.model || '')
  const channel = channelId ? findChannel(channelId) : null
  if (channel && model) {
    const active = getActiveSystemPrompt()
    const systemPrompt = active?.prompt || DEFAULT_ENHANCE_SYSTEM_PROMPT
    const t0 = Date.now()
    // 严格单次无记忆请求：仅发送当前一条 system + user，不携带历史对话，并传 store: false
    const text = await chatCompletion(channel, model, [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: clean },
    ], { stateless: true })
    return {
      prompt: text.trim().slice(0, 4000),
      source: `对话模型 · ${model}${active ? ` · ${active.name}` : ''}`,
      systemPromptSource: active ? 'custom' : 'default',
      elapsedMs: Math.max(1, Date.now() - t0),
    }
  }
  const local = `${clean}，主体清晰突出，电影感构图，柔和而富有层次的光线，细腻材质与真实细节，高级视觉质感，高分辨率，画面干净克制。`
  return { prompt: local.slice(0, 4000), source: '本地润色' }
}

/* ------------------------------ 视频生成 ------------------------------ */

export async function runVideoGeneration({ onSubmitted, prompt, mode = 'text', channelId, model, seconds = 5, resolution = '720p', aspect = '16:9', firstFrame = null, lastFrame = null, references = [], source = 'studio', gallery = false, comfyHostUrls = [], onProgress = null }) {
  const clean = String(prompt || '').trim()
  if (!clean) throw new Error('请输入视频描述')
  if (clean.length > 4000) throw new Error('视频描述超过 4000 字符，请精简')
  const channel = findChannel(channelId)
  if (!channel) throw new Error('没有可用的视频渠道，请先到设置中添加视频模型')
  if (!model) throw new Error('请先选择视频模型，再到设置中配置支持视频的渠道')
  if (!channel.apiUrl) throw new Error(`渠道「${channel.name}」尚未配置 API 地址`)
  const task = { id: uid('vidtask'), kind: 'video', status: 'running', prompt: clean, model, channelName: channel.name, startedAt: Date.now(), mode }
  state.tasks.unshift(task)
  try {
    onProgress?.('准备输入素材…',{phase:'preparing',model})
    const refs = {}
    if (firstFrame) refs.first = await refToPayload(firstFrame)
    if (lastFrame) refs.last = await refToPayload(lastFrame)
    if (references.length) refs.references = await Promise.all(references.map(refToPayload))
    let res
    let usedVidChannelName = channel.name
    let execStart = Date.now()
    if (isComfyChannelId(channelId)) {
      const comfy = state.settings.comfyui
      const wf = comfy?.workflows?.find((w) => w.enabled !== false && (w.name === model || w.id === model))
      if (!wf) throw new Error(`未找到已启用的 ComfyUI 视频工作流「${model}」`)
      const poolCfg = selectComfyPoolConfig(comfy, comfyHostUrls, channel.pinnedComfyUrl)
      const requiredNodeTypes = Object.values(parseWorkflowJson(wf.jsonText)).map(n=>n.class_type).filter(Boolean)
      const eps = parseComfyEndpoints(comfy)
      onProgress?.('正在检测在线 ComfyUI 实例及所需节点…',{phase:'preparing',model})
      const slot = await acquireLiveComfyHost(poolCfg, comfy.perHostConcurrent || 1, (pos, total) => {
        onProgress?.(`排队等待空闲 ComfyUI（第 ${pos} 位 / ${total} 台）…`,{phase:'queued',model})
      }, model, requiredNodeTypes)
      try {
        execStart = Date.now()
        const hit = eps.find((e) => e.url === slot.url)
        usedVidChannelName = hit ? `ComfyUI #${hit.index + 1} · ${hit.name}` : slot.url
        onProgress?.(`在线 ${slot.onlineCount} 台 / 兼容 ${slot.compatibleCount} 台 / 使用最多 ${slot.selectedCount} 台，已分配 ${usedVidChannelName}，等待渲染…`,{phase:'running',host:usedVidChannelName,model})
        res = await requestComfyVideo({ ...comfy, apiUrl: slot.url }, wf, clean, { seconds, resolution, aspect, onSubmitted }, refs)
      } finally {
        slot.release()
      }
    } else {
      const maxConc = modelConcurrencyLimit(channel, model)
      const release = await acquireModelLane(channel, model, (pos) => {
        onProgress?.(`排队等待并发槽位（第 ${pos} 位，上限 ${maxConc}）…`,{phase:'queued',host:channel.name,model})
      })
      try {
        execStart = Date.now()
        onProgress?.('已分配模型并发槽位，等待上游渲染…',{phase:'running',host:channel.name,model})
        res = await requestVideo(channel, model, clean, { seconds, resolution, aspect }, refs)
      } finally {
        release()
      }
    }
    const elapsedMs = Math.max(1, Date.now() - execStart)
    onProgress?.('渲染完成，正在下载并保存视频…',{phase:'saving',host:usedVidChannelName,model})
    const url = await persistRemoteVideo(res.url, { comfy: isComfyChannelId(channelId) })
    const duration = res.duration || seconds
    const item = pushHistory({
      id: uid('h'), kind: 'video', src: url, prompt: clean, model, channelName: usedVidChannelName, ratio: aspect,
      createdAt: nowIso(), mode, status: 'done', duration, resolution, elapsedMs,
    })
    if (gallery) addHistoryToGallery(item)
    trackUsage('video', 1)
    task.status = 'done'; task.finishedAt = Date.now(); task.elapsedMs = elapsedMs
    if (source === 'studio') toast(`视频已生成 · 耗时 ${formatElapsed(elapsedMs)}`)
    return item
  } catch (e) {
    pushDiagnostic({ kind: 'video', channel: channel.name, model, message: String(e.message || e) })
    task.status = 'failed'; task.error = String(e.message || e); task.finishedAt = Date.now()
    throw e
  }
}

export function planVideo(prompt, opts = {}) {
  return localVideoPlan(prompt, opts)
}

/* ------------------------------ 画布 ------------------------------ */

export function setActiveCanvas(id) { state.activeCanvasId = id; save(LS.activeCanvas, id) }

export function createCanvas(title = '未命名画布', nodes = [], edges = []) {
  const c = { id: uid('canvas'), title, nodes, edges, updatedAt: nowIso() }
  state.canvases.unshift(c)
  setActiveCanvas(c.id)
  save(LS.canvases, state.canvases)
  syncCollectionItemToServer('canvases', c)
  return c
}

export function updateCanvasTitle(id, title) {
  const c = state.canvases.find((x) => x.id === id)
  if (c) { c.title = title; c.updatedAt = nowIso(); save(LS.canvases, state.canvases); syncCollectionItemToServer('canvases', c) }
}

export function deleteCanvas(id) {
  const i = state.canvases.findIndex((c) => c.id === id)
  if (i >= 0) state.canvases.splice(i, 1)
  if (state.activeCanvasId === id) setActiveCanvas(state.canvases[0]?.id || '')
  save(LS.canvases, state.canvases)
  deleteCollectionItemFromServer('canvases', id)
}

export function openCanvas() { state.view = 'canvas'; state.mobileSidebar = false }

export function addHistoryToCanvas(item, opts = {}) {
  let canvas = activeCanvas.value
  if (!canvas) canvas = createCanvas('灵感画布')
  const count = canvas.nodes.length
  const node = {
    id: uid('n'), type: item.kind === 'video' ? 'video' : 'image', x: opts.x ?? (80 + (count % 4) * 330), y: opts.y ?? (100 + Math.floor(count / 4) * 270),
    w: 300, h: 250, title: item.kind === 'video' ? '视频片段' : '历史图片', src: item.src, assetId: item.assetId,
    status: 'done', model: item.model, meta: { prompt: item.prompt, ratio: item.ratio, duration: item.duration, sourceHistoryId: item.id, createdAt: item.createdAt },
  }
  canvas.nodes.push(node)
  canvas.updatedAt = nowIso()
  save(LS.canvases, state.canvases)
  state.view = 'canvas'
  toast('已加入画布')
  return node
}

export function addAssetObjectToCanvas(obj = {}) {
  let canvas = activeCanvas.value
  if (!canvas) canvas = createCanvas('灵感画布')
  const count = canvas.nodes.length
  canvas.nodes.push({
    id: uid('n'), type: obj.type || 'image', x: obj.x ?? (100 + (count % 4) * 320), y: obj.y ?? (110 + Math.floor(count / 4) * 260),
    w: obj.w || 280, h: obj.h || 240, title: obj.title || '图片节点', src: obj.src, assetId: obj.assetId, text: obj.text,
    prompt: obj.prompt, model: obj.model, channelId: obj.channelId, status: obj.status || 'done', meta: obj.meta || {},
  })
  canvas.updatedAt = nowIso()
  save(LS.canvases, state.canvases)
  state.view = 'canvas'
  return canvas.nodes[canvas.nodes.length - 1]
}

export function applyTemplateToPrompt(prompt, mode = 'replace') {
  const text = String(prompt ?? '')
  if (state.view !== 'studio') state.view = 'studio'
  const activeTab = ['text', 'edit', 'video'].includes(state.studioTab) ? state.studioTab : 'text'
  if (state.studioTab !== activeTab) state.studioTab = activeTab
  const isVideo = activeTab === 'video'
  if (state.studio.mode !== activeTab) state.studio.mode = activeTab
  if (isVideo) {
    state.studio.videoPrompt = mode === 'append' && state.studio.videoPrompt ? `${state.studio.videoPrompt}\n${text}` : text
    state.studio.videoPlan = null
  } else {
    state.studio.prompt = mode === 'append' && state.studio.prompt ? `${state.studio.prompt}\n${text}` : text
  }
  const targetLabel = isVideo ? '视频工作台' : '生图工作台'
  toast(mode === 'append' ? `提示词已追加到${targetLabel}` : `提示词已替换到${targetLabel}`)
}

/* ------------------------------ 全局操作 ------------------------------ */

export function openOutfitPicker(opts = {}) {
  state.ui.outfitPicker = {
    max: Math.max(1, Number(opts.max || 1)),
    initialTab: opts.initialTab || 'costume',
    title: opts.title || '穿戴服饰 · 参考素材图库',
    onSelect: typeof opts.onSelect === 'function' ? opts.onSelect : null,
  }
}
export function closeOutfitPicker() {
  state.ui.outfitPicker = null
}

export function openLightbox(item, list = null) {
  if (!item) return
  state.ui.lightbox = { ...item, src: srcOf(item) }
  if (Array.isArray(list) && list.length) {
    state.ui.lightboxList = list
  } else if (state.history.some((h) => h.id === item.id)) {
    state.ui.lightboxList = state.history
  } else if (state.gallery.some((g) => g.id === item.id)) {
    state.ui.lightboxList = state.gallery
  } else {
    state.ui.lightboxList = [item]
  }
}

export function closeLightbox() { state.ui.lightbox = null; state.ui.lightboxList = [] }

export function downloadCurrent(src, name = 'wanxiang-art') {
  if (!src) return
  const a = document.createElement('a')
  a.href = src
  const ext = src.startsWith('data:video') ? 'mp4' : src.includes('.mp4') ? 'mp4' : (src.includes('data:image/png') ? 'png' : 'jpg')
  a.download = `${name}.${ext}`
  a.target = '_blank'
  a.rel = 'noopener'
  document.body.appendChild(a); a.click(); a.remove()
}

/** 清空当前浏览器里的全部创作数据与配置，恢复到干净的初始状态。 */
export function clearAllData() {
  state.settings = defaultSettings()
  state.history = []
  state.gallery = []
  state.canvases = []
  state.activeCanvasId = ''
  Object.assign(state.studio, freshStudioDraft())
  state.studioTab = 'text'
  state.templatesRecent = []
  state.usage = { images: 0, videos: 0, byDay: {} }
  state.skills = []
  state.dramas = []
  state.activeDramaId = ''
  state.activeEpisodeId = ''
  state.diagnostics = []
  state.tasks = []
  state.assets = {}
  clearAssets().catch(() => {})
  for (const key of Object.keys(localStorage)) if (key.startsWith('wanxiang.') || key.startsWith('tuantuan.')) localStorage.removeItem(key)
  if (state.server.ok && state.server.db && state.auth.authenticated) {
    fetch('/api/state/clear', { method: 'POST' }).catch(() => {}).finally(() => persistAll(true))
  } else {
    persistAll()
  }
  toast('已清空全部数据')
}

export { RATIOS, nowIso }


export async function recoverDramaJob(job) {
  const endpoint = parseComfyEndpoints(state.settings.comfyui).find(e => e.url === job.base)
  if (!endpoint || !job.promptId) throw new Error('原 ComfyUI 地址不可用，请先恢复实例配置')
  if (job.kind === 'video') {
    const result = await waitForComfyVideo(job)
    return { src: await persistRemoteVideo(result.url, { comfy: true }) }
  }
  const [result] = await waitForComfyImages(job)
  const blob = await downloadRemote(result.url, { comfy: true })
  return { assetId: await registerAsset(blob, { name: `${job.promptId}.png`, mime: blob.type }), src: '' }
}
