/** 本地 ComfyUI API 适配：工作流解析、字段自动映射、占位符替换、任务提交与轮询 */
import { proxied, ratioToWH } from './api.js'

export const COMFY_CHANNEL_ID = '__comfyui__'

export const COMFY_ASPECT_OPTIONS = [
  { id: '1:1', label: '1:1 方图', value: '1:1 (Square)' },
  { id: '3:4', label: '3:4 竖图', value: '3:4 (Portrait Standard)' },
  { id: '4:3', label: '4:3 横图', value: '4:3 (Standard)' },
  { id: '2:3', label: '2:3 竖图', value: '2:3 (Portrait Photo)' },
  { id: '3:2', label: '3:2 横图', value: '3:2 (Photo)' },
  { id: '9:16', label: '9:16 竖屏', value: '9:16 (Portrait Widescreen)' },
  { id: '16:9', label: '16:9 宽屏', value: '16:9 (Widescreen)' },
  { id: '21:9', label: '21:9 超宽', value: '21:9 (Ultrawide)' },
]

function calcMpWH(ratioId, mp, multiple = 8) {
  const [rw, rh] = String(ratioId).split(':').map(Number)
  const total = mp * 1024 * 1024
  const w = Math.round(Math.sqrt((total * rw) / rh) / multiple) * multiple
  const h = Math.round(Math.sqrt((total * rh) / rw) / multiple) * multiple
  return [w, h]
}

/** 合并比例与像素规模的 ComfyUI 尺寸下拉分组（覆盖 0.5MP / 1MP / 1.5MP / 2MP） */
export const COMFY_SIZE_GROUPS = [
  { mp: 1, title: '标准 · 1MP（推荐）', ratios: ['1:1', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9', '21:9'] },
  { mp: 1.5, title: '高清 · 1.5MP', ratios: ['1:1', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9', '21:9'] },
  { mp: 2, title: '超清 · 2MP', ratios: ['1:1', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9', '21:9'] },
  { mp: 0.5, title: '快速预览 · 0.5MP', ratios: ['1:1', '3:4', '4:3', '9:16', '16:9'] },
].map((g) => ({
  mp: g.mp,
  title: g.title,
  options: g.ratios.map((rid) => {
    const meta = COMFY_ASPECT_OPTIONS.find((x) => x.id === rid)
    const [w, h] = calcMpWH(rid, g.mp, 8)
    return {
      key: `${g.mp}::${meta.value}`,
      ratioId: rid,
      aspectRatio: meta.value,
      megapixels: g.mp,
      width: w,
      height: h,
      label: `${meta.label} (${w}×${h})`,
    }
  }),
}))

export const COMFY_SIZE_FLAT = COMFY_SIZE_GROUPS.flatMap((g) => g.options)

export const COMFY_SAMPLERS = [
  'euler', 'euler_ancestral', 'heun', 'dpm_2', 'dpm_2_ancestral', 'lms',
  'dpmpp_2s_ancestral', 'dpmpp_sde', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde',
  'ddim', 'uni_pc', 'lcm', 'res_multistep',
]

export const COMFY_SCHEDULERS = [
  'simple', 'normal', 'karras', 'exponential', 'sgm_uniform', 'ddim_uniform', 'beta',
]

/** 将常见比例 ID 映射到 ComfyUI ResolutionSelector 的选项格式 */
const ASPECT_RATIO_LABELS = Object.fromEntries(COMFY_ASPECT_OPTIONS.map((x) => [x.id, x.value]))

/** 预置示例：Qwen Image 2.1 文生图工作流（API Format） */
export const SAMPLE_QWEN_WORKFLOW = {
  '13': {
    inputs: { aspect_ratio: '1:1 (Square)', megapixels: 1, multiple: 8 },
    class_type: 'ResolutionSelector',
    _meta: { title: '分辨率选择器', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '461': {
    inputs: {
      filename_prefix: 'Qwen_image_2.1',
      format: 'png',
      'format.bit_depth': '8-bit',
      'format.input_color_space': 'sRGB',
      'format.channels': 'auto',
      images: ['489', 0],
    },
    class_type: 'SaveImageAdvanced',
    _meta: { title: '保存图像（高级）', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '484': {
    inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors', weight_dtype: 'default' },
    class_type: 'UNETLoader',
    _meta: { title: 'UNet加载器', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '485': {
    inputs: { prompt: '', negative_prompt: '', resolution: 1024, clip: ['486', 0] },
    class_type: 'TextEncodeQwenImage21',
    _meta: { title: '文本编码 Qwen Image 2.1', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '486': {
    inputs: { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image', device: 'default' },
    class_type: 'CLIPLoader',
    _meta: { title: '加载CLIP', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '487': {
    inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' },
    class_type: 'VAELoader',
    _meta: { title: '加载VAE', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '488': {
    inputs: { width: ['13', 0], height: ['13', 1], batch_size: 1 },
    class_type: 'EmptyLatentImage',
    _meta: { title: '空Latent图像', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '489': {
    inputs: { samples: ['490', 0], vae: ['487', 0] },
    class_type: 'VAEDecode',
    _meta: { title: 'VAE解码', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
  '490': {
    inputs: {
      seed: 447606998181262,
      steps: 25,
      cfg: 1,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1,
      model: ['484', 0],
      positive: ['485', 0],
      negative: ['485', 1],
      latent_image: ['488', 0],
    },
    class_type: 'KSampler',
    _meta: { title: 'K采样器', cnr_id: 'comfy-core', ver: '0.46.0' },
  },
}

/** 校验并解析 ComfyUI API Format 工作流 JSON */
export function parseWorkflowJson(jsonText) {
  let obj
  try {
    obj = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText
  } catch (e) {
    throw new Error(`工作流 JSON 语法错误：${e.message}`)
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('工作流必须是 JSON 对象')
  }
  if (Array.isArray(obj.nodes) && Array.isArray(obj.links)) {
    throw new Error('检测到这是 ComfyUI 普通画布格式 JSON，请在 ComfyUI 设置中开启 Dev Mode，使用「Export (API Format)」重新导出')
  }
  const entries = Object.entries(obj).filter(([, v]) => v && typeof v === 'object' && typeof v.class_type === 'string')
  if (!entries.length) {
    throw new Error('未识别到有效的 ComfyUI API 节点（缺少 class_type）')
  }
  return obj
}

/** 提取工作流中所有可替换的标量字段（自动跳过节点连线数组如 ["13", 0]） */
export function extractWorkflowFields(workflowObj) {
  const fields = []
  if (!workflowObj || typeof workflowObj !== 'object') return fields
  for (const [nodeId, node] of Object.entries(workflowObj)) {
    if (!node || typeof node !== 'object' || !node.inputs || typeof node.inputs !== 'object') continue
    const title = node._meta?.title || node.class_type || `节点 ${nodeId}`
    const classType = node.class_type || ''
    for (const [field, val] of Object.entries(node.inputs)) {
      if (Array.isArray(val) || (val !== null && typeof val === 'object')) continue
      fields.push({
        path: `${nodeId}.inputs.${field}`,
        nodeId,
        classType,
        title,
        field,
        value: val,
        label: `#${nodeId} ${title} · ${field}`,
      })
    }
  }
  return fields
}

/** 根据常见 ComfyUI 节点类型与字段名，自动推断映射路径 */
export function autoDetectMapping(workflowObj) {
  const fields = extractWorkflowFields(workflowObj)
  const mapping = {
    promptPath: '',
    negativePromptPath: '',
    seedPath: '',
    batchSizePath: '',
    aspectRatioPath: '',
    widthPath: '',
    heightPath: '',
    imagePath: '',
  }

  // 1. 正向 / 负向提示词
  const promptField = fields.find((f) => /textencode|prompt/i.test(f.classType) && f.field === 'prompt')
    || fields.find((f) => /cliptextencode/i.test(f.classType) && f.field === 'text' && !/neg|负面|反向/i.test(f.title))
    || fields.find((f) => /^(prompt|positive|text)$/i.test(f.field) && typeof f.value === 'string')
  if (promptField) mapping.promptPath = promptField.path

  const negField = fields.find((f) => f.field === 'negative_prompt')
    || fields.find((f) => /cliptextencode/i.test(f.classType) && f.field === 'text' && /neg|负面|反向/i.test(f.title))
  if (negField) mapping.negativePromptPath = negField.path

  // 2. 随机种子
  const seedField = fields.find((f) => /sampler|noise/i.test(f.classType) && /^(seed|noise_seed)$/i.test(f.field))
    || fields.find((f) => /^(seed|noise_seed)$/i.test(f.field) && typeof f.value === 'number')
  if (seedField) mapping.seedPath = seedField.path

  // 3. 批量张数
  const batchField = fields.find((f) => /latent/i.test(f.classType) && f.field === 'batch_size')
    || fields.find((f) => f.field === 'batch_size' && typeof f.value === 'number')
  if (batchField) mapping.batchSizePath = batchField.path

  // 4. 比例选择器（如 ResolutionSelector）或固定宽高
  const ratioField = fields.find((f) => /resolution|aspect/i.test(f.classType) && f.field === 'aspect_ratio')
    || fields.find((f) => f.field === 'aspect_ratio')
  if (ratioField) {
    mapping.aspectRatioPath = ratioField.path
  } else {
    const wField = fields.find((f) => /latent|resolution|image/i.test(f.classType) && f.field === 'width' && typeof f.value === 'number')
    const hField = fields.find((f) => /latent|resolution|image/i.test(f.classType) && f.field === 'height' && typeof f.value === 'number')
    if (wField) mapping.widthPath = wField.path
    if (hField) mapping.heightPath = hField.path
  }

  // 5. 参考图（LoadImage）
  const imgField = fields.find((f) => /^loadimage/i.test(f.classType) && f.field === 'image')
  if (imgField) mapping.imagePath = imgField.path

  return mapping
}

function setByPath(obj, path, value) {
  if (!path) return
  const parts = String(path).split('.')
  if (parts.length !== 3 || parts[1] !== 'inputs') return
  const [nodeId, , field] = parts
  if (obj[nodeId]?.inputs && field in obj[nodeId].inputs) {
    obj[nodeId].inputs[field] = value
  }
}

function formatAspectForNode(ratio, currentVal) {
  const r = ratio && ratio !== 'auto' ? ratio : '1:1'
  const cur = String(currentVal || '')
  if (cur.includes('(')) return ASPECT_RATIO_LABELS[r] || `${r} (Square)`
  return r
}

/** 克隆工作流并注入动态参数（支持占位符 + 字段映射） */
export function buildComfyPrompt(workflowObj, mapping = {}, params = {}) {
  const cloned = JSON.parse(JSON.stringify(workflowObj))
  const ratio = params.ratio && params.ratio !== 'auto' ? params.ratio : '1:1'
  const [width, height] = ratioToWH(ratio)
  const seed = params.seed ?? Math.floor(Math.random() * 900719925474000)
  const batchSize = Math.max(1, Number(params.count || 1))
  const uploadedName = params.imageName || ''

  // Step 1: 递归替换占位符（{{prompt}}, {{seed}}, {{width}}, {{height}}, {{batch_size}}, {{ratio}}, {{image_1}}）
  const replacePlaceholders = (node) => {
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') {
        if (v === '{{seed}}') node[k] = seed
        else if (v === '{{width}}') node[k] = width
        else if (v === '{{height}}') node[k] = height
        else if (v === '{{batch_size}}') node[k] = batchSize
        else if (v.includes('{{')) {
          node[k] = v
            .replaceAll('{{prompt}}', params.prompt || '')
            .replaceAll('{{negative_prompt}}', params.negativePrompt || '')
            .replaceAll('{{ratio}}', ratio)
            .replaceAll('{{width}}', String(width))
            .replaceAll('{{height}}', String(height))
            .replaceAll('{{seed}}', String(seed))
            .replaceAll('{{batch_size}}', String(batchSize))
            .replaceAll('{{image_1}}', uploadedName)
        }
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        replacePlaceholders(v)
      }
    }
  }
  replacePlaceholders(cloned)

  // Step 2: 应用可视化字段映射
  const co = params.comfyOverrides || null
  if (mapping.promptPath && params.prompt !== undefined) {
    setByPath(cloned, mapping.promptPath, params.prompt)
  }
  const negPrompt = co?.negativePrompt !== undefined ? co.negativePrompt : params.negativePrompt
  if (mapping.negativePromptPath && negPrompt !== undefined) {
    setByPath(cloned, mapping.negativePromptPath, negPrompt)
  }
  if (mapping.seedPath) {
    if (co && co.seedMode === 'fixed' && Number.isFinite(Number(co.seed))) {
      setByPath(cloned, mapping.seedPath, Math.max(0, Math.floor(Number(co.seed))))
    } else if (params.randomizeSeed !== false) {
      setByPath(cloned, mapping.seedPath, seed)
    }
  }
  if (mapping.batchSizePath) {
    setByPath(cloned, mapping.batchSizePath, batchSize)
  }
  if (mapping.aspectRatioPath) {
    const [nodeId, , field] = mapping.aspectRatioPath.split('.')
    const curVal = cloned[nodeId]?.inputs?.[field]
    const targetAspect = co?.aspectRatio || formatAspectForNode(ratio, curVal)
    setByPath(cloned, mapping.aspectRatioPath, targetAspect)
    if (co?.megapixels !== undefined && cloned[nodeId]?.inputs && 'megapixels' in cloned[nodeId].inputs) {
      cloned[nodeId].inputs.megapixels = Number(co.megapixels) || 1
    }
  }
  if (mapping.widthPath) setByPath(cloned, mapping.widthPath, Number(co?.width) || width)
  if (mapping.heightPath) setByPath(cloned, mapping.heightPath, Number(co?.height) || height)
  if (mapping.imagePath && uploadedName) setByPath(cloned, mapping.imagePath, uploadedName)

  // Step 3: 应用 KSampler 等采样器覆盖参数
  if (co?.samplerNodeId && cloned[co.samplerNodeId]?.inputs) {
    const sInputs = cloned[co.samplerNodeId].inputs
    if (co.steps !== undefined && 'steps' in sInputs) sInputs.steps = Math.max(1, Math.min(150, Math.round(Number(co.steps) || 20)))
    if (co.cfg !== undefined && 'cfg' in sInputs) sInputs.cfg = Math.max(0, Math.min(30, Number(co.cfg)))
    if (co.denoise !== undefined && 'denoise' in sInputs) sInputs.denoise = Math.max(0.01, Math.min(1, Number(co.denoise)))
    if (co.samplerName && 'sampler_name' in sInputs) sInputs.sampler_name = co.samplerName
    if (co.scheduler && 'scheduler' in sInputs) sInputs.scheduler = co.scheduler
  }

  return cloned
}

/** 从已保存的工作流中提取可在工作台直接调节的参数元信息与默认值 */
export function extractComfyStudioParams(workflow) {
  const empty = {
    hasNegativePrompt: false,
    negativePrompt: '',
    hasAspectRatio: false,
    aspectRatio: '1:1 (Square)',
    hasMegapixels: false,
    megapixels: 1,
    hasWH: false,
    width: 1024,
    height: 1024,
    hasSampler: false,
    samplerNodeId: '',
    steps: 20,
    cfg: 7,
    hasDenoise: false,
    denoise: 1,
    samplerName: 'euler',
    scheduler: 'simple',
    hasSeed: false,
    seedMode: workflow?.randomizeSeed === false ? 'fixed' : 'random',
    seed: 0,
  }
  if (!workflow?.jsonText) return empty
  let obj
  try { obj = parseWorkflowJson(workflow.jsonText) } catch { return empty }
  const mapping = workflow.mapping || autoDetectMapping(obj)
  const out = { ...empty }

  if (mapping.negativePromptPath) {
    const [nid, , f] = mapping.negativePromptPath.split('.')
    if (obj[nid]?.inputs && typeof obj[nid].inputs[f] === 'string') {
      out.hasNegativePrompt = true
      out.negativePrompt = obj[nid].inputs[f]
    }
  }
  if (mapping.aspectRatioPath) {
    const [nid, , f] = mapping.aspectRatioPath.split('.')
    if (obj[nid]?.inputs && f in obj[nid].inputs) {
      out.hasAspectRatio = true
      out.aspectRatio = String(obj[nid].inputs[f] || '1:1 (Square)')
      if (typeof obj[nid].inputs.megapixels === 'number') {
        out.hasMegapixels = true
        out.megapixels = obj[nid].inputs.megapixels
      }
    }
  } else if (mapping.widthPath && mapping.heightPath) {
    const [wn, , wf] = mapping.widthPath.split('.')
    const [hn, , hf] = mapping.heightPath.split('.')
    if (typeof obj[wn]?.inputs?.[wf] === 'number' && typeof obj[hn]?.inputs?.[hf] === 'number') {
      out.hasWH = true
      out.width = obj[wn].inputs[wf]
      out.height = obj[hn].inputs[hf]
    }
  }

  // 查找采样器节点（优先 seedPath 所在节点，其次 KSampler）
  let samplerNodeId = mapping.seedPath ? mapping.seedPath.split('.')[0] : ''
  if (!samplerNodeId || !obj[samplerNodeId]?.inputs || !('steps' in obj[samplerNodeId].inputs)) {
    const found = Object.entries(obj).find(([, n]) => n?.inputs && typeof n.inputs.steps === 'number' && /sampler/i.test(n.class_type || ''))
    if (found) samplerNodeId = found[0]
  }
  if (samplerNodeId && obj[samplerNodeId]?.inputs) {
    const inp = obj[samplerNodeId].inputs
    if (typeof inp.steps === 'number') {
      out.hasSampler = true
      out.samplerNodeId = samplerNodeId
      out.steps = inp.steps
      if (typeof inp.cfg === 'number') out.cfg = inp.cfg
      if (typeof inp.denoise === 'number') { out.hasDenoise = true; out.denoise = inp.denoise }
      if (typeof inp.sampler_name === 'string') out.samplerName = inp.sampler_name
      if (typeof inp.scheduler === 'string') out.scheduler = inp.scheduler
    }
  }

  if (mapping.seedPath) {
    const [sn, , sf] = mapping.seedPath.split('.')
    if (typeof obj[sn]?.inputs?.[sf] === 'number') {
      out.hasSeed = true
      out.seed = obj[sn].inputs[sf]
    }
  }
  return out
}

function cleanBase(apiUrl) {
  return String(apiUrl || 'http://127.0.0.1:8188').trim().replace(/\/+$/, '')
}

/** 测试本地 ComfyUI 连接（GET /system_stats） */
export async function testComfyConnection(apiUrl) {
  const base = cleanBase(apiUrl)
  const r = await proxied(`${base}/system_stats`, { method: 'GET', timeoutMs: 12000 })
  if (!r.ok) throw new Error(`HTTP ${r.status}：${r.bodyText?.slice(0, 120) || '无法访问 ComfyUI'}`)
  const j = r.json || {}
  const ver = j.system?.comfyui_version || ''
  const dev = j.devices?.[0]?.name || ''
  return { ok: true, version: ver, device: dev, raw: j }
}

/** 上传参考图到 ComfyUI（POST /upload/image） */
async function uploadComfyImage(base, ref) {
  const fd = new FormData()
  fd.append('image', ref.blob, ref.name || 'reference.png')
  fd.append('overwrite', 'true')
  const r = await proxied(`${base}/upload/image`, { method: 'POST', binaryBody: fd, timeoutMs: 30000 })
  if (!r.ok) throw new Error(`上传参考图到 ComfyUI 失败 (HTTP ${r.status})：${r.bodyText?.slice(0, 160)}`)
  const name = r.json?.name
  if (!name) throw new Error('ComfyUI /upload/image 未返回文件名')
  return r.json?.subfolder ? `${r.json.subfolder}/${name}` : name
}

/** 提交 ComfyUI 工作流并轮询 /history/{prompt_id} 返回生成图片列表 [{ url }] */
export async function requestComfyImages(comfyConfig, workflow, prompt, opts = {}, refs = []) {
  const base = cleanBase(comfyConfig?.apiUrl)
  const workflowObj = parseWorkflowJson(workflow.jsonText)

  let imageName = ''
  if (refs.length && (workflow.mapping?.imagePath || String(workflow.jsonText || '').includes('{{image_1}}'))) {
    imageName = await uploadComfyImage(base, refs[0])
  }

  const built = buildComfyPrompt(workflowObj, workflow.mapping || {}, {
    prompt,
    ratio: opts.ratio,
    count: opts.count,
    randomizeSeed: workflow.randomizeSeed !== false,
    imageName,
    comfyOverrides: opts.comfyOverrides || null,
  })

  const clientId = `wanxiang_${Date.now().toString(36)}`
  const submit = await proxied(`${base}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { prompt: built, client_id: clientId },
    timeoutMs: 30000,
  })
  if (!submit.ok) {
    const errObj = submit.json?.error
    const nodeErrs = submit.json?.node_errors
    const detail = errObj?.message || (nodeErrs ? JSON.stringify(nodeErrs).slice(0, 260) : submit.bodyText?.slice(0, 260))
    throw new Error(`ComfyUI 提交任务失败 (HTTP ${submit.status})：${detail || '请检查工作流与模型文件'}`)
  }
  const promptId = submit.json?.prompt_id
  if (!promptId) throw new Error('ComfyUI 未返回 prompt_id')

  // 轮询 /history/{promptId}
  const start = Date.now()
  const maxMs = 600000 // 10 分钟
  while (Date.now() - start < maxMs) {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const hr = await proxied(`${base}/history/${encodeURIComponent(promptId)}`, { method: 'GET', timeoutMs: 20000 })
    if (!hr.ok) continue
    const entry = hr.json?.[promptId]
    if (!entry) continue

    if (entry.status?.status_str === 'error') {
      const msg = (entry.status?.messages || []).find((m) => m[0] === 'execution_error')?.[1]
      throw new Error(`ComfyUI 执行出错：${msg?.exception_message || msg?.node_type || '请查看 ComfyUI 控制台日志'}`)
    }

    const outputs = entry.outputs || {}
    const images = []
    for (const nodeOut of Object.values(outputs)) {
      for (const img of nodeOut?.images || []) {
        if (!img?.filename) continue
        const q = new URLSearchParams({
          filename: img.filename,
          subfolder: img.subfolder || '',
          type: img.type || 'output',
        })
        images.push({ url: `${base}/view?${q.toString()}` })
      }
    }
    if (images.length) return images
    if (entry.status?.completed) {
      throw new Error('ComfyUI 任务已完成，但未检测到输出图像（请确认工作流包含 SaveImage / SaveImageAdvanced 节点）')
    }
  }
  throw new Error('ComfyUI 生成超时（超过 10 分钟），请检查本地 ComfyUI 队列状态')
}
