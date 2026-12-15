/** 根据 /v1/models 返回的模型 ID 做保守分类：图像 / 视频 / 文本（对话/增强）/ 忽略。 */

const SKIP_RE = /(embed|embedding|whisper|(^|[-_/])tts([-_/]|$)|text-to-speech|speech|transcribe|moderation|rerank|realtime|audio|voice|music|suno|stable-audio|midi|bge-|nomic-embed)/i

const VIDEO_RE = /(video|sora|veo(?:[-_.]?\d|$)|seedance|kling|hailuo|runway|gen-?3|pika|luma|ray-?2|wan2|wan-?2|wan-?3|wan-3-0|zhimeng-h3|minimax.*h3|cogvideo|mochi|vidu|hunyuan.*video|muse-ai-video|vela-ai-video|grok-(?:1\.5-lite|lower))/i

const IMAGE_RE = /(gpt-image|dall-?e|chatgpt-image|image-gen|imagegen|text-to-image|(^|[-_/])image([-_/.]|$)|flux|stable-diffusion|sdxl|sd-?3|midjourney|(^|[-_/])mj[-_/]|imagen|seedream|seededit|qwen-image|agnes-image|grok.*imagine-image|grok.*image|glm-image|nano-?banana|gemini.*image|image-0?1|moss-image|z-image|ideogram|recraft|kandinsky|kolors|cogview|hidream|janus|playground.*image|photon|wanx.*image|image-preview|flux-kontext)/i

/**
 * @param {string[]} ids /v1/models 返回的模型 id 列表
 * @returns {{image: string[], video: string[], text: string[], skipped: string[], all: string[]}}
 */
export function classifyModelIds(ids) {
  const all = [...new Set((Array.isArray(ids) ? ids : []).map((v) => String(v ?? '').trim()).filter(Boolean))]
  const out = { image: [], video: [], text: [], skipped: [], all }
  for (const id of all) {
    if (SKIP_RE.test(id)) { out.skipped.push(id); continue }
    if (VIDEO_RE.test(id)) { out.video.push(id); continue }
    if (IMAGE_RE.test(id)) { out.image.push(id); continue }
    out.text.push(id)
  }
  return out
}

/** 仅保留适合作为提示词增强的文本/对话模型（用于向用户解释筛选结果）。 */
export function isLikelyTextModel(id) {
  const value = String(id || '')
  return Boolean(value) && !SKIP_RE.test(value) && !VIDEO_RE.test(value) && !IMAGE_RE.test(value)
}

/** 从不同 OpenAI 兼容网关的 /models 响应里提取 id：支持 {data:[{id}]} 与 {models:[{id|name|model}]}。 */
export function extractModelIds(body) {
  const list = Array.isArray(body?.data) ? body.data
    : Array.isArray(body?.models) ? body.models
      : Array.isArray(body) ? body
        : []
  const ids = []
  for (const entry of list) {
    const id = typeof entry === 'string' ? entry : entry?.id ?? entry?.name ?? entry?.model
    if (typeof id === 'string' && id.trim()) ids.push(id.trim())
  }
  return [...new Set(ids)]
}
