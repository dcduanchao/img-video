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

/** 判断 ComfyUI 工作流是生图还是生视频 */
export function detectWorkflowKind(workflowObj) {
  if (!workflowObj || typeof workflowObj !== 'object') return 'image'
  const nodes = Object.values(workflowObj)
  // Mie-Tela 纯生图节点（优先排除，避免被通用正则误判）
  const hasVideoSave = nodes.some((n) => /savevideo|vhs_videocombine|createvideo|videocombine|mietelarender|mietelavideoupscaler|mietelaviggle/i.test(String(n?.class_type || '')))
  if (hasVideoSave) return 'video'
  const videoNodeRe = /imagetovideo|texttovideo|referencetovideo|minimaxh3.*video|mietela(?:fl2va|ref2va|segment)sampler|wan.*imagetovideo|wan.*video|hunyuan.*video|ltxv|cogvideo|animatediff|svd_img2vid/i
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    if (videoNodeRe.test(String(node.class_type || ''))) return 'video'
  }
  return 'image'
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

  // 1. 正向 / 负向提示词（兼容 PrimitiveStringMultiline 等 value 节点及 sampler.prompt 连线追溯）
  const promptField = fields.find((f) => /textencode|prompt|conditioning/i.test(f.classType) && f.field === 'prompt')
    || fields.find((f) => /cliptextencode/i.test(f.classType) && f.field === 'text' && !/neg|负面|反向/i.test(f.title))
    || fields.find((f) => /primitivestring|string/i.test(f.classType) && f.field === 'value' && /prompt|提示词/i.test(f.title) && !/neg|负面|反向/i.test(f.title))
    || fields.find((f) => /^(prompt|positive|text)$/i.test(f.field) && typeof f.value === 'string')
  if (promptField) {
    mapping.promptPath = promptField.path
  } else {
    for (const node of Object.values(workflowObj || {})) {
      if (Array.isArray(node?.inputs?.prompt)) {
        const upId = String(node.inputs.prompt[0] ?? '')
        const up = workflowObj[upId]
        if (up?.inputs && typeof up.inputs.value === 'string') {
          mapping.promptPath = `${upId}.inputs.value`
          break
        }
      }
    }
  }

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

  // 5. 参考图（LoadImage，支持单图、多图及动态多图槽位自动识别）
  const imgFields = fields
    .filter((f) => /^loadimage/i.test(f.classType) && f.field === 'image')
    .sort((a, b) => Number(a.nodeId) - Number(b.nodeId))
  if (imgFields.length) {
    mapping.imagePath = imgFields[0].path
    mapping.imagePaths = imgFields.map((f) => f.path)
  }

  // 5.5 首尾帧 / 视频时长（秒数 & 帧数）自动识别（适配 Tela FL2VA / Ref2VA lock_first_frame 等）
  mapping.firstFramePath = ''
  mapping.lastFramePath = ''
  for (const node of Object.values(workflowObj || {})) {
    if (!node?.inputs) continue
    if (!mapping.firstFramePath && Array.isArray(node.inputs.first_frame)) {
      const up = traceUpstreamLoadImage(workflowObj, node.inputs.first_frame)
      if (up) mapping.firstFramePath = `${up}.inputs.image`
    }
    if (!mapping.firstFramePath && Array.isArray(node.inputs.lock_first_frame)) {
      const up = traceUpstreamLoadImage(workflowObj, node.inputs.lock_first_frame)
      if (up) mapping.firstFramePath = `${up}.inputs.image`
    }
    if (!mapping.lastFramePath && Array.isArray(node.inputs.last_frame)) {
      const up = traceUpstreamLoadImage(workflowObj, node.inputs.last_frame)
      if (up) mapping.lastFramePath = `${up}.inputs.image`
    }
    if (!mapping.lastFramePath && Array.isArray(node.inputs.lock_last_frame)) {
      const up = traceUpstreamLoadImage(workflowObj, node.inputs.lock_last_frame)
      if (up) mapping.lastFramePath = `${up}.inputs.image`
    }
  }
  if (mapping.firstFramePath && !mapping.imagePath) mapping.imagePath = mapping.firstFramePath

  const durField = fields.find((f) => /^(duration|seconds|video_duration|length_sec)$/i.test(f.field) && typeof f.value === 'number')
    || fields.find((f) => /primitivefloat|primitiveint|float|int/i.test(f.classType) && f.field === 'value' && /duration|时长|秒/i.test(f.title) && typeof f.value === 'number')
  if (durField) mapping.durationPath = durField.path

  const framesField = fields.find((f) => /latent|video|sampler/i.test(f.classType) && /^(length|num_frames|frame_count|frames)$/i.test(f.field) && typeof f.value === 'number')
    || fields.find((f) => /primitiveint|int/i.test(f.classType) && f.field === 'value' && /frames|帧数/i.test(f.title) && typeof f.value === 'number')
  if (framesField) mapping.framesPath = framesField.path

  // 6. 自动识别动态多图槽位节点（如 images.image_1..N / ref_images.ref_image_0..N / image1..N）
  const dyn = detectDynamicImageSlot(workflowObj)
  mapping.dynamicImageSlot = dyn
    ? { nodeId: dyn.nodeId, classType: dyn.classType, title: dyn.title, prefix: dyn.prefix, base: dyn.base, existingCount: dyn.slots.length }
    : null

  // 7. 自动识别工作流类型（image / video）
  mapping.kind = detectWorkflowKind(workflowObj)

  return mapping
}

/**
 * 通用动态多图槽位识别器（导入 JSON 时自动执行）：
 * 1. 优先识别已知节点/前缀：images.image_<N>（1-based）、ref_images.ref_image_<N>（0-based）
 * 2. 泛化识别任意包含数字后缀且上游连到 LoadImage 的输入槽位（如 image1/image2、ref_1/ref_2 等）
 */
export function detectDynamicImageSlot(graph) {
  if (!graph || typeof graph !== 'object') return null

  const known = [
    // ComfyUI-Mie-Tela (MieTelaImage / MieTelaImageV2 / MieTelaRef2VAReferences / MieTelaRef2VASampler): Autogrow reference_images.ref_image_0..8
    { regex: /^reference_images\.ref_image_(\d+)$/, prefix: 'reference_images.ref_image_', base: 0 },
    // ComfyUI 原生 MiniMaxH3ImageConditioning: images.image_1..N
    { regex: /^images\.image_(\d+)$/, prefix: 'images.image_', base: 1 },
    // ComfyUI 原生 MiniMaxH3ReferenceToVideo: ref_images.ref_image_0..8
    { regex: /^ref_images\.ref_image_(\d+)$/, prefix: 'ref_images.ref_image_', base: 0 },
  ]
  const isTelaMultiNode = (ct) => /^MieTela(?:Image|ImageV2|Ref2VAReferences|Ref2VASampler|Render)$/i.test(String(ct || ''))
  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object' || !node.inputs) continue
    for (const pat of known) {
      const slots = Object.keys(node.inputs)
        .map((k) => { const m = k.match(pat.regex); return m ? { key: k, num: Number(m[1]) } : null })
        .filter(Boolean)
        .sort((a, b) => a.num - b.num)
      if (
        slots.length
        || (isTelaMultiNode(node.class_type) && pat.prefix === 'reference_images.ref_image_')
        || (node.class_type === 'MiniMaxH3ImageConditioning' && pat.prefix === 'images.image_')
        || (/minimaxh3referencetovideo|r2v/i.test(node.class_type || '') && pat.prefix === 'ref_images.ref_image_')
      ) {
        return {
          nodeId,
          classType: node.class_type || '',
          title: node._meta?.title || node.class_type || `节点 ${nodeId}`,
          prefix: pat.prefix,
          base: pat.base,
          slots,
        }
      }
    }
  }

  // 泛化识别：任意节点上存在 ≥2 个「同前缀 + 数字后缀」且上游可追溯到 LoadImage 的输入
  const genericRe = /^([a-z0-9_.-]*?(?:image|img|ref|frame)[a-z0-9_.-]*?)(\d+)$/i
  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object' || !node.inputs) continue
    const groups = new Map()
    for (const [k, v] of Object.entries(node.inputs)) {
      if (!Array.isArray(v)) continue
      const m = k.match(genericRe)
      if (!m) continue
      if (!traceUpstreamLoadImage(graph, v)) continue
      const prefix = m[1]
      const num = Number(m[2])
      if (!groups.has(prefix)) groups.set(prefix, [])
      groups.get(prefix).push({ key: k, num })
    }
    for (const [prefix, slots] of groups.entries()) {
      if (slots.length >= 2) {
        slots.sort((a, b) => a.num - b.num)
        return {
          nodeId,
          classType: node.class_type || '',
          title: node._meta?.title || node.class_type || `节点 ${nodeId}`,
          prefix,
          base: slots[0].num === 0 ? 0 : 1,
          slots,
        }
      }
    }
  }
  return null
}

/** 沿节点连线向上追溯对应的 LoadImage 节点 ID（穿透 Resize/Scale 等预处理节点） */
function traceUpstreamLoadImage(graph, link, depth = 0) {
  if (!Array.isArray(link) || depth > 6) return ''
  const targetId = String(link[0] ?? '')
  const node = graph[targetId]
  if (!node || typeof node !== 'object') return ''
  if (/^loadimage$/i.test(node.class_type || '')) return targetId
  const inputs = node.inputs || {}
  for (const key of ['image', 'input', 'images', 'image_1']) {
    if (Array.isArray(inputs[key])) {
      const found = traceUpstreamLoadImage(graph, inputs[key], depth + 1)
      if (found) return found
    }
  }
  for (const val of Object.values(inputs)) {
    if (Array.isArray(val)) {
      const found = traceUpstreamLoadImage(graph, val, depth + 1)
      if (found) return found
    }
  }
  return ''
}

/** 生成工作流中尚未占用的新节点 ID */
function allocateNodeId(graph) {
  let maxId = 9000
  for (const k of Object.keys(graph)) {
    const n = Number(k)
    if (Number.isFinite(n) && n >= maxId) maxId = n + 1
  }
  while (graph[String(maxId)]) maxId++
  return String(maxId)
}

/** 判断某节点是否仍被工作流中其他节点引用 */
function isNodeReferenced(graph, nodeId) {
  for (const [id, node] of Object.entries(graph)) {
    if (id === nodeId || !node?.inputs) continue
    for (const val of Object.values(node.inputs)) {
      if (Array.isArray(val) && String(val[0]) === String(nodeId)) return true
    }
  }
  return false
}

/**
 * 动态多图槽位适配：
 * 支持导入时识别的任意动态槽位节点（images.image_1..N、ref_images.ref_image_0..N、image1..N 等）。
 * - 传图数量 > 现有槽位：自动新增 LoadImage 节点并挂接到对应槽位；
 * - 传图数量 < 现有槽位：自动移除多余槽位及孤立的 LoadImage，避免 ComfyUI 报示例文件缺失。
 */
function applyDynamicImageSlots(graph, imageNames, mapping = {}) {
  if (!Array.isArray(imageNames) || !imageNames.length) return false

  let target = null
  const saved = mapping?.dynamicImageSlot
  if (saved === false) return false
  if (saved?.nodeId && saved?.prefix && graph[saved.nodeId]?.inputs) {
    const escaped = saved.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`^${escaped}(\\d+)$`)
    const slots = Object.keys(graph[saved.nodeId].inputs)
      .map((k) => { const m = k.match(re); return m ? { key: k, num: Number(m[1]) } : null })
      .filter(Boolean)
      .sort((a, b) => a.num - b.num)
    target = { nodeId: saved.nodeId, prefix: saved.prefix, base: Number(saved.base) === 0 ? 0 : 1, slots }
  } else {
    target = detectDynamicImageSlot(graph)
  }
  if (!target || !graph[target.nodeId]?.inputs) return false

  const node = graph[target.nodeId]
  const existing = target.slots || []
  const slotMap = new Map(existing.map((e) => [e.num, e.key]))

  // 1. 按上传图片数量绑定已有槽位或动态扩展新槽位
  for (let i = 0; i < imageNames.length; i++) {
    const slotNum = target.base + i
    const key = `${target.prefix}${slotNum}`
    if (slotMap.has(slotNum)) {
      const loadId = traceUpstreamLoadImage(graph, node.inputs[key])
      if (loadId && graph[loadId]?.inputs) {
        graph[loadId].inputs.image = imageNames[i]
      } else {
        const newId = allocateNodeId(graph)
        graph[newId] = {
          inputs: { image: imageNames[i] },
          class_type: 'LoadImage',
          _meta: { title: `自动加载图像 ${i + 1}` },
        }
        node.inputs[key] = [newId, 0]
      }
    } else {
      const newId = allocateNodeId(graph)
      graph[newId] = {
        inputs: { image: imageNames[i] },
        class_type: 'LoadImage',
        _meta: { title: `自动加载图像 ${i + 1}` },
      }
      node.inputs[key] = [newId, 0]
    }
  }

  // 2. 清理超出当前传图数量的多余槽位（支持单图模式）
  for (const e of existing) {
    const idx = e.num - target.base
    if (idx >= imageNames.length) {
      const orphanLoadId = traceUpstreamLoadImage(graph, node.inputs[e.key])
      delete node.inputs[e.key]
      if (orphanLoadId && !isNodeReferenced(graph, orphanLoadId)) {
        delete graph[orphanLoadId]
      }
    }
  }
  return true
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

function effectiveMapping(workflowObj, mapping) {
  const detectedNow = autoDetectMapping(workflowObj)
  return {
    ...detectedNow,
    ...Object.fromEntries(Object.entries(mapping || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined)),
  }
}

/** 克隆工作流并注入动态参数（支持占位符 + 字段映射） */
export function buildComfyPrompt(workflowObj, mapping = {}, params = {}) {
  const cloned = JSON.parse(JSON.stringify(workflowObj))
  const ratio = params.ratio && params.ratio !== 'auto' ? params.ratio : '1:1'
  const [width, height] = ratioToWH(ratio)
  const seed = params.seed ?? Math.floor(Math.random() * 900719925474000)
  const batchSize = Math.max(1, Number(params.count || 1))
  const imageNames = Array.isArray(params.imageNames) && params.imageNames.length
    ? params.imageNames.filter(Boolean)
    : (params.imageName ? [params.imageName] : [])
  const uploadedName = imageNames[0] || ''

  // Step 1: 递归替换占位符（{{prompt}}, {{seed}}, {{width}}, {{height}}, {{batch_size}}, {{ratio}}, {{image_1}}..{{image_9}}）
  let usedImagePlaceholder = false
  const replacePlaceholders = (node) => {
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') {
        if (v === '{{seed}}') node[k] = seed
        else if (v === '{{width}}') node[k] = width
        else if (v === '{{height}}') node[k] = height
        else if (v === '{{batch_size}}') node[k] = batchSize
        else if (v.includes('{{')) {
          let next = v
            .replaceAll('{{prompt}}', params.prompt || '')
            .replaceAll('{{negative_prompt}}', params.negativePrompt || '')
            .replaceAll('{{ratio}}', ratio)
            .replaceAll('{{width}}', String(width))
            .replaceAll('{{height}}', String(height))
            .replaceAll('{{seed}}', String(seed))
            .replaceAll('{{batch_size}}', String(batchSize))
          if (/\{\{image_\d+\}\}/.test(next)) {
            usedImagePlaceholder = true
            next = next.replace(/\{\{image_(\d+)\}\}/g, (_, n) => imageNames[Number(n) - 1] || '')
          }
          node[k] = next
        }
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        replacePlaceholders(v)
      }
    }
  }
  replacePlaceholders(cloned)

  // Step 2: 应用可视化字段映射（与实时 autoDetectMapping 合并，确保旧导入的工作流也能生效）
  mapping = effectiveMapping(workflowObj, mapping)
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
  const hasTelaImage = Object.values(cloned).some((n) => /^MieTelaImage/i.test(n?.class_type || ''))
  const alignDim = (v) => (hasTelaImage ? Math.max(32, Math.round(v / 32) * 32) : v)
  if (mapping.widthPath) setByPath(cloned, mapping.widthPath, alignDim(Number(co?.width) || width))
  if (mapping.heightPath) setByPath(cloned, mapping.heightPath, alignDim(Number(co?.height) || height))

  // 视频时长（秒 / 帧数）注入
  const seconds = Number(params.seconds || 0)
  if (seconds > 0) {
    if (mapping.durationPath) {
      setByPath(cloned, mapping.durationPath, seconds)
    } else if (mapping.framesPath) {
      const fpsNode = Object.values(cloned).find((n) => n?.inputs && typeof n.inputs.fps === 'number' && n.inputs.fps > 0)
      const fps = Number(fpsNode?.inputs?.fps || 24)
      setByPath(cloned, mapping.framesPath, Math.max(5, Math.round(seconds * fps) + 1))
    }
  }

  // Step 2.5: 单图 / 多图 / 首尾帧注入（兼容 Tela FL2VA 与 Ref2VA 同时传参考图 + lock_first_frame / lock_last_frame）
  const firstFrameName = params.firstFrameName || ''
  const lastFrameName = params.lastFrameName || ''
  const refOnlyNames = Array.isArray(params.refOnlyNames) ? params.refOnlyNames.filter(Boolean) : []
  const hasRef2vaNode = Object.values(cloned).some((n) => /^MieTelaRef2VA(?:References|Sampler)/i.test(n?.class_type || ''))
  let handledFirstLast = false

  if (hasRef2vaNode) {
    // Tela Ref2VA：参考图进 reference_images.ref_image_0..8，首尾帧进 lock_first_frame / lock_last_frame
    const refTarget = Object.values(cloned).find((n) => /^MieTelaRef2VAReferences$/i.test(n?.class_type || ''))
      || Object.values(cloned).find((n) => /^MieTelaRef2VASampler/i.test(n?.class_type || ''))
    const pics = refOnlyNames.length ? refOnlyNames : (firstFrameName ? [] : imageNames)
    if (pics.length) applyDynamicImageSlots(cloned, pics, mapping)
    if (refTarget?.inputs) {
      if (firstFrameName && mapping.firstFramePath !== '__off__') {
        const up = traceUpstreamLoadImage(cloned, refTarget.inputs.lock_first_frame)
        if (up && cloned[up]?.inputs) cloned[up].inputs.image = firstFrameName
        else {
          const nid = allocateNodeId(cloned)
          cloned[nid] = { inputs: { image: firstFrameName }, class_type: 'LoadImage', _meta: { title: '自动加载锁定首帧' } }
          refTarget.inputs.lock_first_frame = [nid, 0]
        }
      }
      if (lastFrameName && mapping.lastFramePath !== '__off__') {
        const up = traceUpstreamLoadImage(cloned, refTarget.inputs.lock_last_frame)
        if (up && cloned[up]?.inputs) cloned[up].inputs.image = lastFrameName
        else {
          const nid = allocateNodeId(cloned)
          cloned[nid] = { inputs: { image: lastFrameName }, class_type: 'LoadImage', _meta: { title: '自动加载锁定尾帧' } }
          refTarget.inputs.lock_last_frame = [nid, 0]
        }
      }
    }
    handledFirstLast = Boolean(pics.length || firstFrameName || lastFrameName)
  } else {
    if (mapping.firstFramePath && mapping.firstFramePath !== '__off__' && (firstFrameName || imageNames.length)) {
      setByPath(cloned, mapping.firstFramePath, firstFrameName || imageNames[0])
      handledFirstLast = true
    }
    if (lastFrameName && mapping.lastFramePath !== '__off__') {
      if (mapping.lastFramePath) {
        setByPath(cloned, mapping.lastFramePath, lastFrameName)
        handledFirstLast = true
      } else {
        const refNode = Object.values(cloned).find((n) => n?.inputs && ('first_frame' in n.inputs || /fl2vareferences/i.test(n.class_type || '')))
        if (refNode) {
          const newId = allocateNodeId(cloned)
          cloned[newId] = { inputs: { image: lastFrameName }, class_type: 'LoadImage', _meta: { title: '自动加载尾帧' } }
          refNode.inputs.last_frame = [newId, 0]
          handledFirstLast = true
        }
      }
    }
    if (!imageNames.length && !firstFrameName && params.stripUnusedFirstFrame) {
      for (const node of Object.values(cloned)) {
        if (node?.inputs && Array.isArray(node.inputs.first_frame)) {
          const orphan = traceUpstreamLoadImage(cloned, node.inputs.first_frame)
          delete node.inputs.first_frame
          if (orphan && !isNodeReferenced(cloned, orphan)) delete cloned[orphan]
        }
      }
    }
  }

  if (imageNames.length && !handledFirstLast) {
    const handledDynamic = applyDynamicImageSlots(cloned, imageNames, mapping)
    if (!handledDynamic && !usedImagePlaceholder) {
      const loadNodes = Object.entries(cloned)
        .filter(([, n]) => n && /^loadimage$/i.test(n.class_type || '') && n.inputs && 'image' in n.inputs)
        .map(([id]) => `${id}.inputs.image`)
        .sort((a, b) => Number(a.split('.')[0]) - Number(b.split('.')[0]))
      const orderedPaths = []
      if (mapping.imagePath) orderedPaths.push(mapping.imagePath)
      for (const p of loadNodes) if (!orderedPaths.includes(p)) orderedPaths.push(p)
      for (let i = 0; i < Math.min(imageNames.length, orderedPaths.length); i++) {
        setByPath(cloned, orderedPaths[i], imageNames[i])
      }
    }
  } else if (!handledFirstLast && mapping.imagePath && uploadedName) {
    setByPath(cloned, mapping.imagePath, uploadedName)
  }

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
  if ([401, 403].includes(r.status)) throw new Error(`HTTP ${r.status}：认证失败，请检查此节点的认证配置`)
  if (!r.ok) throw new Error(`HTTP ${r.status}：${r.bodyText?.slice(0, 120) || '无法访问 ComfyUI'}`)
  const j = r.json || {}
  if (!j.system || !Array.isArray(j.devices)) throw new Error('未返回有效的 ComfyUI 系统信息')
  const ver = j.system?.comfyui_version || ''
  const dev = j.devices?.[0]?.name || ''
  return { ok: true, version: ver, device: dev, raw: j }
}

/** 卸载模型并释放 ComfyUI 显存（POST /free，ComfyUI 原生内置接口） */
export async function freeComfyMemory(apiUrl) {
  const base = cleanBase(apiUrl)
  const r = await proxied(`${base}/free`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { unload_models: true, free_memory: true },
    timeoutMs: 15000,
  })
  if (!r.ok) throw new Error(`释放显存失败 (HTTP ${r.status})：${r.bodyText?.slice(0, 120) || ''}`)
  return { ok: true }
}

/** 重启 ComfyUI（POST /api/manager/reboot，并轮询 /system_stats 等待恢复在线） */
export async function rebootComfy(apiUrl, onProgress = null) {
  const base = cleanBase(apiUrl)
  try {
    const r = await proxied(`${base}/api/manager/reboot`, { method: 'POST', timeoutMs: 10000 })
    if (!r.ok && r.status !== 502) {
      throw new Error(`重启 ComfyUI 失败 (HTTP ${r.status})：${r.bodyText?.slice(0, 120) || '请检查 ComfyUI-Manager 状态'}`)
    }
  } catch (err) {
    // 明确 HTTP 状态报错则抛出；网络断开/连接重置说明 ComfyUI 正在重启
    if (/HTTP \d{3}/.test(String(err?.message || ''))) throw err
  }

  onProgress?.('已发送重启指令，正在等待 ComfyUI 重新启动…')
  await new Promise((r) => setTimeout(r, 2500))

  const start = Date.now()
  const maxMs = 90000
  let attempt = 0
  while (Date.now() - start < maxMs) {
    attempt++
    onProgress?.(`等待 ComfyUI 恢复在线（${Math.round((Date.now() - start) / 1000)}s）…`)
    try {
      const info = await testComfyConnection(base)
      if (info.ok) return info
    } catch {}
    await new Promise((r) => setTimeout(r, attempt < 5 ? 2000 : 3000))
  }
  throw new Error('已发送重启指令，但 90 秒内未检测到 ComfyUI 恢复在线，请查看 ComfyUI 日志')
}

function guessWorkflowName(promptObj, fallback = 'ComfyUI 工作流') {
  const nodes = Object.values(promptObj || {})
  for (const n of nodes) {
    if (/saveimage|savevideo|vhs_videocombine/i.test(n?.class_type || '')) {
      const prefix = String(n.inputs?.filename_prefix || '').trim()
      if (prefix && prefix !== 'ComfyUI') return prefix.replace(/[/\\]+/g, ' · ')
    }
  }
  for (const n of nodes) {
    if (/unetloader|checkpointloader|diffusionmodelloader/i.test(n?.class_type || '')) {
      const m = String(n.inputs?.unet_name || n.inputs?.ckpt_name || '').trim()
      if (m) return m.replace(/^.*[/\\]/, '').replace(/\.(safetensors|ckpt|gguf|pt)$/i, '')
    }
  }
  return fallback
}

function workflowSignature(promptObj) {
  const keys = Object.entries(promptObj || {})
    .filter(([, n]) => n && typeof n === 'object' && n.class_type)
    .map(([id, n]) => `${id}:${n.class_type}`)
    .sort()
  const model = Object.values(promptObj || {})
    .map((n) => n?.inputs?.unet_name || n?.inputs?.ckpt_name || n?.inputs?.filename_prefix || '')
    .filter(Boolean)
    .sort()
    .join('|')
  return `${keys.join(',')}|${model}`
}

/**
 * 直接从本地 ComfyUI 拉取工作流：
 * 1. /history?max_items=60：最近运行过的全部标准 API Format 工作流（可直接一键导入）
 * 2. /api/userdata?dir=workflows：ComfyUI 本地保存的 workflow 文件列表
 */
export async function fetchComfyWorkflows(apiUrl) {
  const base = cleanBase(apiUrl)
  const hr = await proxied(`${base}/history?max_items=60`, { method: 'GET', timeoutMs: 20000 })
  if (!hr.ok) throw new Error(`拉取 ComfyUI 历史失败 (HTTP ${hr.status})：${hr.bodyText?.slice(0, 120) || '请检查服务地址'}`)

  const rawHist = hr.json && typeof hr.json === 'object' ? hr.json : {}
  const entries = Object.entries(rawHist)
    .map(([promptId, entry]) => ({
      promptId,
      seq: Number(entry?.prompt?.[0] || 0),
      promptObj: entry?.prompt?.[2],
      status: entry?.status?.status_str || 'success',
    }))
    .filter((e) => e.promptObj && typeof e.promptObj === 'object' && !Array.isArray(e.promptObj))
    .sort((a, b) => b.seq - a.seq)

  const seen = new Set()
  const historyWorkflows = []
  for (const e of entries) {
    const validNodes = Object.values(e.promptObj).filter((n) => n && typeof n === 'object' && typeof n.class_type === 'string')
    if (!validNodes.length) continue
    const sig = workflowSignature(e.promptObj)
    if (seen.has(sig)) continue
    seen.add(sig)
    const mapping = autoDetectMapping(e.promptObj)
    let samplePrompt = ''
    if (mapping.promptPath) {
      const [nid, , field] = mapping.promptPath.split('.')
      samplePrompt = String(e.promptObj[nid]?.inputs?.[field] || '').trim().slice(0, 90)
    }
    historyWorkflows.push({
      promptId: e.promptId,
      name: guessWorkflowName(e.promptObj, `ComfyUI 工作流 #${historyWorkflows.length + 1}`),
      nodeCount: validNodes.length,
      mapping,
      samplePrompt,
      status: e.status,
      jsonText: JSON.stringify(e.promptObj, null, 2),
    })
  }

  // 尝试拉取 user/default/workflows 目录列表（可选，失败不影响历史拉取）
  let savedFiles = []
  for (const ep of [`${base}/api/userdata?dir=workflows&recurse=true`, `${base}/userdata?dir=workflows`]) {
    try {
      const ur = await proxied(ep, { method: 'GET', timeoutMs: 8000 })
      if (ur.ok && Array.isArray(ur.json)) {
        savedFiles = ur.json
          .map((item) => (typeof item === 'string' ? item : item?.path || item?.name || ''))
          .filter((p) => /\.json$/i.test(p))
        break
      }
    } catch {}
  }

  return { historyWorkflows, savedFiles }
}

/** 读取 ComfyUI user/default/workflows 里的单个文件 */
export async function fetchComfyUserdataWorkflow(apiUrl, relPath) {
  const base = cleanBase(apiUrl)
  const cleanRel = String(relPath || '').replace(/^\/+/, '')
  const fullKey = cleanRel.startsWith('workflows/') ? cleanRel : `workflows/${cleanRel}`
  const encoded = encodeURIComponent(fullKey)
  for (const ep of [`${base}/api/userdata/${encoded}`, `${base}/userdata/${encoded}`]) {
    const r = await proxied(ep, { method: 'GET', timeoutMs: 15000 })
    if (!r.ok) continue
    const text = r.bodyText || (r.json ? JSON.stringify(r.json, null, 2) : '')
    if (!text.trim()) continue
    const obj = JSON.parse(text)
    const isUiFormat = Array.isArray(obj?.nodes) && Array.isArray(obj?.links)
    return {
      isUiFormat,
      name: cleanRel.replace(/^.*[/\\]/, '').replace(/\.json$/i, ''),
      jsonText: JSON.stringify(obj, null, 2),
      mapping: isUiFormat ? null : autoDetectMapping(obj),
    }
  }
  throw new Error(`无法读取 ComfyUI 文件：${cleanRel}`)
}

function safeComfyFilename(ref) {
  const mime = String(ref?.blob?.type || '').toLowerCase().split(';')[0].trim()
  const extByMime = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
  }
  const orig = String(ref?.name || '').trim()
  const extMatch = orig.match(/\.(png|jpe?g|webp|gif|bmp)$/i)
  const ext = extByMime[mime] || (extMatch ? `.${extMatch[1].toLowerCase().replace('jpeg', 'jpg')}` : '.png')
  // 使用纯 ASCII 安全文件名 + 正确扩展名，避免中文/全角符号或无后缀导致 ComfyUI LoadImage 校验失败
  return `wx_ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}${ext}`
}

/** 上传参考图到 ComfyUI（POST /upload/image） */
export async function uploadComfyImage(base, ref) {
  if (!ref?.blob?.size) throw new Error('参考图为空，请重新绑定有效图片')
  // 同一张图的重试始终使用同一文件名，只重试上传，不重试 /prompt。
  const filename = safeComfyFilename(ref)
  let lastError
  for (let attempt = 0; attempt <= 3; attempt++) {
    const fd = new FormData()
    fd.append('image', ref.blob, filename)
    fd.append('overwrite', 'true')
    try {
      const r = await proxied(`${base}/upload/image`, { method: 'POST', binaryBody: fd, timeoutMs: 30000 })
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}：${r.bodyText?.slice(0, 160)}`), { status: r.status })
      const name = r.json?.name
      if (!name) throw new Error('ComfyUI /upload/image 未返回文件名')
      return r.json?.subfolder ? `${r.json.subfolder}/${name}` : name
    } catch (err) {
      lastError = err
      const transient = [408, 429, 500, 502, 503, 504].includes(Number(err.status)) ||
        !err.status && (err instanceof TypeError || /timeout|timed out|超时|fetch failed|network|socket|ECONN|502|503|504/i.test(err.message || ''))
      if (!transient || attempt === 3) break
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
  let host = '当前实例'
  try { host = new URL(base).host } catch {}
  throw new Error(`参考图上传失败（ComfyUI ${host}）：${lastError?.message || lastError}；请检查该实例/反向代理后重试`)
}

export function validateLoadImages(graph) {
  for (const [id, node] of Object.entries(graph || {})) {
    if (!/^LoadImage$/i.test(node?.class_type || '')) continue
    const image = node.inputs?.image
    if (typeof image === 'string' && image.trim() && !/[/\\]$/.test(image.trim()) && !/^\.{1,2}$/.test(image.trim())) continue
    if (Array.isArray(image)) continue
    throw new Error(`工作流 LoadImage 节点 ${id} 未绑定有效图片，请补充对应参考图/首尾帧，或选用不需要图片的文生视频工作流`)
  }
}

// 用唯一测试文件名预演实际映射，避免多图落到同一输入或被无声截断。
export function validateImageBindings(graph, mapping = {}, refs = [], video = false) {
  const structured = !Array.isArray(refs)
  const pictures = structured ? refs.references || [] : refs
  const firstFrameName = structured && refs.first ? '__first_frame__.png' : ''
  const lastFrameName = structured && refs.last ? '__last_frame__.png' : ''
  const refOnlyNames = pictures.map((_, i) => `__reference_${i}__.png`)
  const imageNames = [firstFrameName, ...refOnlyNames, lastFrameName].filter(Boolean)
  if (!imageNames.length) validateLoadImages(graph)
  if (pictures.length > 9) throw new Error('工作流最多支持 9 张参考图')
  mapping = effectiveMapping(graph, mapping)
  const tela = Object.values(graph).some(n => /^MieTelaRef2VA(?:References|Sampler)/i.test(n.class_type))
  if (video && ((firstFrameName && mapping.firstFramePath === '__off__')
    || (lastFrameName && mapping.lastFramePath === '__off__'))) throw new Error('工作流已关闭所需首帧或尾帧输入')
  if (video && structured && !tela && mapping.firstFramePath && mapping.firstFramePath !== '__off__'
    && !firstFrameName && pictures.length) {
    throw new Error('此工作流需要首帧，请使用首帧模式或切换至 Ref2VA')
  }
  const built = buildComfyPrompt(graph, mapping, { imageNames, refOnlyNames, firstFrameName, lastFrameName, stripUnusedFirstFrame: video && !firstFrameName && !imageNames.length })
  validateLoadImages(built)
  const inputs = JSON.stringify(Object.values(built).map(n => n.inputs))
  if (imageNames.some(name => !inputs.includes(name))) {
    throw new Error('工作流未绑定全部图片，请检查参考图槽位、首尾帧映射，或选择支持多图的工作流')
  }
}

/** 提交 ComfyUI 工作流并轮询 /history/{prompt_id} 返回生成图片列表 [{ url }] */
export async function requestComfyImages(comfyConfig, workflow, prompt, opts = {}, refs = []) {
  const base = cleanBase(comfyConfig?.apiUrl)
  const workflowObj = parseWorkflowJson(workflow.jsonText)

  const imageNames = []
  validateImageBindings(workflowObj, workflow.mapping, refs)
  if (refs.length) {
    for (const ref of refs.slice(0, 9)) {
      imageNames.push(await uploadComfyImage(base, ref))
    }
  }

  const built = buildComfyPrompt(workflowObj, workflow.mapping || {}, {
    prompt,
    ratio: opts.ratio,
    count: opts.count,
    randomizeSeed: workflow.randomizeSeed !== false,
    imageName: imageNames[0] || '',
    imageNames,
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
  const job = { promptId, base, kind: 'image', seconds: opts.seconds, submittedAt: Date.now() }
  opts.onSubmitted?.(job)
  return waitForComfyImages(job)
}

export async function waitForComfyImages({ promptId, base }) {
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

/** 提交 ComfyUI 视频工作流并轮询 /history/{prompt_id}，返回 { url, duration } */
export async function requestComfyVideo(comfyConfig, workflow, prompt, opts = {}, refs = []) {
  const base = cleanBase(comfyConfig?.apiUrl)
  const workflowObj = parseWorkflowJson(workflow.jsonText)

  validateImageBindings(workflowObj, workflow.mapping, refs, true)
  const isStructuredRefs = refs && !Array.isArray(refs) && typeof refs === 'object'
  let firstFrameName = ''
  let lastFrameName = ''
  const refOnlyNames = []
  const imageNames = []
  if (isStructuredRefs) {
    if (refs.first) {
      firstFrameName = await uploadComfyImage(base, refs.first)
      imageNames.push(firstFrameName)
    }
    for (const ref of (refs.references || []).slice(0, 9)) {
      if (ref) {
        const uploaded = await uploadComfyImage(base, ref)
        refOnlyNames.push(uploaded)
        imageNames.push(uploaded)
      }
    }
    if (refs.last) {
      lastFrameName = await uploadComfyImage(base, refs.last)
      imageNames.push(lastFrameName)
    }
  } else if (Array.isArray(refs) && refs.length) {
    for (const ref of refs.slice(0, 9)) {
      if (ref) imageNames.push(await uploadComfyImage(base, ref))
    }
  }

  const built = buildComfyPrompt(workflowObj, workflow.mapping || {}, {
    prompt,
    ratio: opts.aspect || opts.ratio || '16:9',
    seconds: Number(opts.seconds || 0),
    count: 1,
    randomizeSeed: workflow.randomizeSeed !== false,
    imageName: imageNames[0] || '',
    imageNames,
    refOnlyNames,
    firstFrameName,
    lastFrameName,
    stripUnusedFirstFrame: !firstFrameName && !imageNames.length,
    comfyOverrides: opts.comfyOverrides || null,
  })

  validateLoadImages(built)
  const clientId = `wanxiang_vid_${Date.now().toString(36)}`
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
    throw new Error(`ComfyUI 提交视频任务失败 (HTTP ${submit.status})：${detail || '请检查工作流与模型文件'}`)
  }
  const promptId = submit.json?.prompt_id
  if (!promptId) throw new Error('ComfyUI 未返回 prompt_id')

  const job = { promptId, base, kind: 'video', seconds: opts.seconds, submittedAt: Date.now() }
  opts.onSubmitted?.(job)
  return waitForComfyVideo(job)
}

export async function waitForComfyVideo({ promptId, base, seconds }) {
  const start = Date.now()
  const maxMs = 1200000 // 20 分钟
  while (Date.now() - start < maxMs) {
    await new Promise((resolve) => setTimeout(resolve, 2500))
    const hr = await proxied(`${base}/history/${encodeURIComponent(promptId)}`, { method: 'GET', timeoutMs: 20000 })
    if (!hr.ok) continue
    const entry = hr.json?.[promptId]
    if (!entry) continue

    if (entry.status?.status_str === 'error') {
      const msg = (entry.status?.messages || []).find((m) => m[0] === 'execution_error')?.[1]
      throw new Error(`ComfyUI 视频执行出错：${msg?.exception_message || msg?.node_type || '请查看 ComfyUI 日志'}`)
    }

    const outputs = entry.outputs || {}
    for (const nodeOut of Object.values(outputs)) {
      const candidates = [
        ...(Array.isArray(nodeOut?.videos) ? nodeOut.videos : []),
        ...(Array.isArray(nodeOut?.gifs) ? nodeOut.gifs : []),
        ...(Array.isArray(nodeOut?.images) ? nodeOut.images.filter((f) => /\.(mp4|webm|mov|mkv)$/i.test(f?.filename || '') || /^video\//i.test(f?.format || '')) : []),
      ]
      for (const vid of candidates) {
        if (!vid?.filename) continue
        const q = new URLSearchParams({
          filename: vid.filename,
          subfolder: vid.subfolder || '',
          type: vid.type || 'output',
        })
        return { url: `${base}/view?${q.toString()}`, duration: Number(seconds || 5) }
      }
    }
    if (entry.status?.completed) {
      throw new Error('ComfyUI 视频任务已完成，但未检测到输出视频（请确认工作流包含 SaveVideo / VHS_VideoCombine 节点）')
    }
  }
  throw new Error('ComfyUI 视频生成超时（超过 20 分钟），请检查 ComfyUI 队列状态')
}
