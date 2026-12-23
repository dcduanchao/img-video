import { acquireModelLane } from './modelConcurrency.js'
/** 上游协议适配：OpenAI Images / Agnes / Seedream / DashScope / Google / 通用视频 */

export const RATIOS = [
  { id: 'auto', label: '自动' },
  { id: '1:1', label: '1:1 方图' },
  { id: '3:4', label: '3:4 标准竖图' },
  { id: '4:3', label: '4:3 标准横图' },
  { id: '9:16', label: '9:16 竖屏' },
  { id: '16:9', label: '16:9 宽屏' },
  { id: '2:3', label: '2:3 竖图' },
  { id: '3:2', label: '3:2 横图' },
  { id: '21:9', label: '21:9 超宽屏' },
]

export const IMAGE_SIZES = {
  '1:1': '1024x1024', '3:4': '1024x1365', '4:3': '1365x1024', '9:16': '1024x1792',
  '16:9': '1792x1024', '2:3': '1024x1536', '3:2': '1536x1024', '21:9': '1792x768',
}
const RATIO_WH = {
  '1:1': [1024, 1024], '3:4': [1024, 1365], '4:3': [1365, 1024], '9:16': [1024, 1792],
  '16:9': [1792, 1024], '2:3': [1024, 1536], '3:2': [1536, 1024], '21:9': [1792, 768],
}
export function ratioToWH(ratio) { return RATIO_WH[ratio] || RATIO_WH['1:1'] }

export function dataUrlToBlob(dataUrl) {
  const [head, b64] = String(dataUrl).split(',')
  const mime = /data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream'
  const bin = atob(b64 || '')
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result)
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(blob)
  })
}

/** 同源代理请求。返回 { status, ok, headers, bodyText, json } */
export async function proxied(url, { method = 'GET', headers = {}, body = null, binaryBody = null, timeoutMs = 300000 } = {}) {
  const payload = { url, method, headers: { ...headers }, timeoutMs }
  if (binaryBody instanceof FormData) {
    // FormData 需要序列化为带 boundary 的 multipart 二进制，并同步 Content-Type
    const req = new Request('http://local.invalid/', { method: 'POST', body: binaryBody })
    const contentType = req.headers.get('content-type')
    if (contentType) payload.headers['Content-Type'] = contentType
    payload.bodyBase64 = await blobToBase64(await req.blob())
  } else if (binaryBody) payload.bodyBase64 = await blobToBase64(binaryBody)
  else if (body !== null && body !== undefined) payload.body = typeof body === 'string' ? body : JSON.stringify(body)
  const res = await fetch('/api/proxy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
  if (!res.ok) throw Object.assign(new Error(`本地代理异常 (${res.status})`), { status: res.status })
  const env = await res.json()
  if (env.error) throw new Error(env.error)
  let bodyText = env.body || ''
  if (env.bodyBase64) {
    const bin = atob(env.bodyBase64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    bodyText = new TextDecoder().decode(bytes)
  }
  let json = null
  try { json = JSON.parse(bodyText) } catch {}
  return { status: env.status, ok: env.ok, headers: env.headers || {}, bodyText, json }
}

async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk))
  return btoa(bin)
}

export function authHeaders(channel) {
  const h = { Authorization: `Bearer ${channel.apiKey || ''}` }
  if (channel.protocol === 'google') h['x-goog-api-key'] = channel.apiKey || ''
  return h
}

function base(channel) { return String(channel.apiUrl || '').replace(/\/+$/, '') }

function errorText(r) {
  const j = r.json
  return j?.error?.message || j?.message || j?.error || r.bodyText?.slice(0, 360) || `HTTP ${r.status}`
}

export function imageProtocol(channel, model) {
  const m = String(model || '')
  if (channel.protocol && channel.protocol !== 'auto') return channel.protocol
  if (m.startsWith('agnes-image')) return 'agnes'
  if (m.startsWith('qwen-image')) return 'dashscope'
  if (m.startsWith('doubao-seedream') || m.startsWith('seedream')) return 'seedream'
  if (m.startsWith('gemini-') || m.startsWith('imagen-')) return 'google'
  if (m === 'image-01' || m.startsWith('image-01')) return 'minimax'
  return 'openai'
}

export function videoProtocol(channel, model) {
  const m = String(model || '')
  if (m === 'wan2.2-t2v' || m === 'zhimeng-h3-local') return 'comemoe'
  if (m.startsWith('doubao-seedance')) return 'seedance'
  if (m.startsWith('grok-')) return 'grok'
  if (m.startsWith('agnes-video') || m === 'MiniMax-H3') return 'videos'
  if (m === 'wan-3-0') return 'wan3'
  return 'videos'
}

async function parseImageResponse(r) {
  if (!r.ok) throw new Error(errorText(r))
  const j = r.json || {}
  if (j.error) throw new Error(j.error.message || JSON.stringify(j.error))
  const out = []
  const pushEntry = (entry) => {
    if (!entry) return
    if (entry.b64_json) out.push({ dataUrl: `data:${entry.mime_type || 'image/png'};base64,${entry.b64_json}` })
    else if (entry.url) out.push({ url: entry.url })
    else if (entry.image) out.push({ dataUrl: entry.image })
  }
  if (Array.isArray(j.data)) j.data.forEach(pushEntry)
  // Google Gemini native
  if (Array.isArray(j.candidates)) {
    for (const c of j.candidates) for (const part of c?.content?.parts || []) {
      const d = part.inlineData || part.inline_data
      if (d?.data) out.push({ dataUrl: `data:${d.mimeType || d.mime_type || 'image/png'};base64,${d.data}` })
    }
  }
  // 千问原生 / 通用包裹
  if (Array.isArray(j.output?.choices)) {
    for (const c of j.output.choices) for (const part of c?.message?.content || []) if (part.image) out.push({ url: part.image })
  }
  if (Array.isArray(j.images)) for (const img of j.images) { if (img.url) out.push({ url: img.url }); else if (img.b64_json) pushEntry(img) }
  if (Array.isArray(j.output?.results)) for (const img of j.output.results) { if (img.url) out.push({ url: img.url }); else if (img.b64_json) pushEntry(img) }
  if (!out.length) throw new Error('上游未返回图片：' + JSON.stringify(j).slice(0, 300))
  return out
}

/**
 * 发起一次图像生成。refs: [{ dataUrl, blob, name }]
 * 返回 [{ dataUrl?, url? }]
 */
export function parseExtraParamValue(raw) {
  const s = String(raw ?? '')
  const t = s.trim()
  if (t === '') return ''
  if (t === 'true') return true
  if (t === 'false') return false
  if (t === 'null') return null
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(t)) return Number(t)
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')) || (t.startsWith('"') && t.endsWith('"'))) {
    try { return JSON.parse(t) } catch { return s }
  }
  return s
}

export function resolveExtraParams(source) {
  if (!source) return null
  if (Array.isArray(source)) {
    const out = {}
    let has = false
    for (const row of source) {
      if (!row || row.enabled === false) continue
      const k = String(row.key || '').trim()
      if (!k) continue
      out[k] = parseExtraParamValue(row.value)
      has = true
    }
    return has ? out : null
  }
  if (typeof source === 'object') {
    const entries = Object.entries(source).filter(([k, v]) => String(k || '').trim() && v !== undefined)
    return entries.length ? Object.fromEntries(entries) : null
  }
  return null
}

function mergeExtraParams(body, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return body
  for (const [k, v] of Object.entries(extra)) {
    const key = String(k || '').trim()
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype' || v === undefined) continue
    if (v && typeof v === 'object' && !Array.isArray(v) && body[key] && typeof body[key] === 'object' && !Array.isArray(body[key])) {
      body[key] = { ...body[key], ...v }
    } else {
      body[key] = v
    }
  }
  return body
}

export async function requestImages(channel, model, prompt, opts = {}, refs = []) {
  const proto = imageProtocol(channel, model)
  const ratio = opts.ratio && opts.ratio !== 'auto' ? opts.ratio : '1:1'
  const count = Number(opts.count || 1)
  const channelExtra = resolveExtraParams(channel?.imageExtraParams)
  const callExtra = resolveExtraParams(opts.extraParams)
  const extra = (channelExtra || callExtra)
    ? mergeExtraParams(channelExtra ? { ...channelExtra } : {}, callExtra)
    : null
  const api = base(channel)
  const headers = authHeaders(channel)
  let r

  if (proto === 'agnes') {
    const size = opts.quality === '4k' ? '4K' : opts.quality === '2k' ? '2K' : '1K'
    const body = { model, prompt, n: count, size, ratio }
    if (refs.length) body.extra_body = { image: refs.map((x) => x.dataUrl), response_format: 'b64_json' }
    mergeExtraParams(body, extra)
    r = await proxied(`${api}/images/generations`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
    return parseImageResponse(r)
  }

  if (proto === 'dashscope') {
    const [w, h] = ratioToWH(ratio)
    const content = refs.map((x) => ({ image: x.dataUrl }))
    content.push({ text: prompt })
    const body = { model, input: { messages: [{ role: 'user', content }] }, parameters: { n: count, size: `${w}*${h}`, watermark: false } }
    mergeExtraParams(body, extra)
    r = await proxied(`${api}/services/aigc/multimodal-generation/generation`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
    return parseImageResponse(r)
  }

  if (proto === 'google') {
    const parts = refs.map((x) => ({ inline_data: { mime_type: x.mimeType || 'image/png', data: x.dataUrl.split(',')[1] } }))
    parts.push({ text: prompt })
    const body = { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'], candidateCount: 1 } }
    mergeExtraParams(body, extra)
    r = await proxied(`${api}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
    const imgs = await parseImageResponse(r)
    // 多张通过重复请求补齐
    if (count > 1 && imgs.length === 1) {
      for (let i = 1; i < count; i++) {
        const rr = await proxied(`${api}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
        imgs.push(...(await parseImageResponse(rr)))
      }
    }
    return imgs
  }

  if (proto === 'minimax') {
    const aspect = ['1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9'].includes(ratio) ? ratio : '1:1'
    const body = { model, prompt, aspect_ratio: aspect, n: Math.min(count, 9), response_format: 'base64', prompt_optimizer: true }
    mergeExtraParams(body, extra)
    r = await proxied(`${api}/image_generation`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
    return parseImageResponse(r)
  }

  if (proto === 'seedream') {
    const body = { model, prompt, n: count, response_format: 'url', watermark: false }
    if (opts.quality === 'auto' || !opts.quality) body.size = opts.quality && opts.quality !== '1k' ? opts.quality.toUpperCase() : '2K'
    else body.size = IMAGE_SIZES[ratio] || '2048x2048'
    if (refs.length) body.image = refs.length === 1 ? refs[0].dataUrl : refs.map((x) => x.dataUrl)
    mergeExtraParams(body, extra)
    r = await proxied(`${api}/images/generations`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
    return parseImageResponse(r)
  }

  // 通用 OpenAI 兼容
  const quality = opts.quality === '4k' ? 'high' : opts.quality === '2k' ? 'medium' : undefined
  if (refs.length) {
    const fd = new FormData()
    fd.append('model', model)
    fd.append('prompt', prompt)
    if (count > 1) fd.append('n', String(count))
    if (IMAGE_SIZES[ratio]) fd.append('size', IMAGE_SIZES[ratio])
    if (quality) fd.append('quality', quality)
    if (refs.length === 1) fd.append('image', refs[0].blob, refs[0].name || 'reference.png')
    else refs.forEach((x) => fd.append('image[]', x.blob, x.name || 'reference.png'))
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        const key = String(k || '').trim()
        if (!key || v === undefined) continue
        fd.set(key, typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v))
      }
    }
    // 不能手动设置 multipart 的 Content-Type（需要 boundary）
    const headersNoCT = { ...headers }
    delete headersNoCT['Content-Type']
    r = await proxied(`${api}/images/edits`, { method: 'POST', headers: headersNoCT, binaryBody: fd })
    return parseImageResponse(r)
  }
  const body = { model, prompt, n: count, size: IMAGE_SIZES[ratio] || '1024x1024' }
  if (quality) body.quality = quality
  if (!/^gpt-image|^chatgpt-image/.test(model)) body.response_format = 'b64_json'
  mergeExtraParams(body, extra)
  r = await proxied(`${api}/images/generations`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body })
  return parseImageResponse(r)
}

export async function downloadRemote(url, { comfy = false } = {}) {
  const qs = `${comfy ? 'comfy=1&' : ''}url=${encodeURIComponent(url)}`
  const r = await fetch(`/api/download?${qs}`)
  if (!r.ok) throw new Error(`下载生成结果失败 (${r.status})`)
  return await r.blob()
}

/* ------------------------------ 视频协议 ------------------------------ */

function videoResultUrl(j) {
  if (!j) return ''
  return j.video_url || j.url || j.output_url || j.metadata?.url || j.video?.url || j.data?.[0]?.url || j.content?.video_url || j.output?.video_url || j.result?.video_url || ''
}

async function pollVideo(checkUrl, headers, { intervalMs = 6000, maxMs = 900000 } = {}) {
  const start = Date.now()
  let attempt = 0
  while (Date.now() - start < maxMs) {
    await new Promise((r) => setTimeout(r, attempt === 0 ? 2500 : intervalMs))
    attempt++
    const r = await proxied(checkUrl, { headers, timeoutMs: 30000 })
    if (!r.ok) {
      if (r.status === 404 || r.status === 202) continue
      throw new Error(errorText(r))
    }
    const j = r.json || {}
    const st = String(j.status || j.state || j.task_status || j.data?.status || '').toLowerCase()
    if (['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(st)) throw new Error(j.error?.message || j.error || j.message || '视频任务失败')
    const url = videoResultUrl(j)
    if ((['succeeded', 'success', 'completed', 'done', 'finished'].includes(st) || j.is_final === true || j.is_final === 'true' || j.output_url) && url) {
      return { url, duration: j.duration || j.video?.duration || j.metadata?.duration || 0, raw: j }
    }
    // 有些兼容端点完成时只有 url 没有 status
    if (!st && url) return { url, duration: j.duration || 0, raw: j }
  }
  throw new Error('视频任务轮询超时，可稍后到历史记录中查看')
}

/** 提交并轮询一次视频生成。返回 { url, duration } */
export async function requestVideo(channel, model, prompt, opts = {}, refs = {}) {
  const proto = videoProtocol(channel, model)
  const api = base(channel)
  const headers = authHeaders(channel)
  const jsonHeaders = { ...headers, 'Content-Type': 'application/json' }
  const seconds = Number(opts.seconds || 5)
  const resolution = String(opts.resolution || '720p').toLowerCase()
  const aspect = opts.aspect || '16:9'
  const first = refs.first?.dataUrl
  const last = refs.last?.dataUrl
  const multi = (refs.references || []).map((x) => x.dataUrl)

  if (proto === 'seedance') {
    const content = [{ type: 'text', text: prompt }]
    if (first) content.push({ type: 'image_url', image_url: { url: first }, role: 'first_frame' })
    if (last) content.push({ type: 'image_url', image_url: { url: last }, role: 'last_frame' })
    for (const u of multi) content.push({ type: 'image_url', image_url: { url: u }, role: 'reference_image' })
    const body = { model, content, ratio: aspect, resolution: resolution === '1080p' ? '1080p' : resolution === '480p' ? '480p' : '720p', duration: seconds, watermark: false }
    if (model.includes('seedance-2')) body.generate_audio = false
    const r = await proxied(`${api}/contents/generations/tasks`, { method: 'POST', headers: jsonHeaders, body })
    if (!r.ok) throw new Error(errorText(r))
    const id = r.json?.id || r.json?.data?.id
    if (!id) throw new Error('上游未返回视频任务 id')
    return await pollVideo(`${api}/contents/generations/tasks/${id}`, headers)
  }

  if (proto === 'grok') {
    const body = { model, prompt, duration: seconds, aspect_ratio: aspect, resolution }
    if (first) body.image = first
    if (multi.length) body.reference_images = multi
    if (first || last) body.image = first || last
    const r = await proxied(`${api}/videos/generations`, { method: 'POST', headers: jsonHeaders, body })
    if (!r.ok) throw new Error(errorText(r))
    const id = r.json?.id || r.json?.request_id || r.json?.data?.id
    if (!id) throw new Error('上游未返回视频任务 id')
    return await pollVideo(`${api}/videos/${id}`, headers)
  }

  if (proto === 'wan3') {
    const mode = first && last ? 'first-last' : first ? 'first-frame' : multi.length ? 'reference' : 'text-to-video'
    const images = [first, last, ...multi].filter(Boolean)
    const body = { model, prompt, mode, seconds, resolution, aspect_ratio: aspect, images }
    const r = await proxied(`${api}/videos/generations`, { method: 'POST', headers: jsonHeaders, body })
    if (!r.ok) throw new Error(errorText(r))
    const id = r.json?.id || r.json?.data?.id
    if (!id) throw new Error('上游未返回视频任务 id')
    return await pollVideo(`${api}/tasks/${id}`, headers)
  }

  // agnes / MiniMax / 通用：提交 /videos，轮询 /videos/{id}
  const mode = first && last ? 'keyframe' : first ? 'image' : multi.length ? 'reference' : 'text'
  const body = { model, prompt, mode, seconds, size: resolution.toUpperCase(), aspect_ratio: aspect }
  if (first) body.first_frame = first
  if (last) body.last_frame = last
  if (multi.length) body.reference_images = multi
  const submit = await proxied(`${api}/videos`, { method: 'POST', headers: jsonHeaders, body })
  if (!submit.ok) throw new Error(errorText(submit))
  const id = submit.json?.id || submit.json?.task_id || submit.json?.data?.id
  if (!id) throw new Error('上游未返回视频任务 id')
  return await pollVideo(`${api}/videos/${id}`, headers)
}

/* ------------------------------ 提示词增强 ------------------------------ */

export async function chatCompletion(channel, model, messages, { temperature = 0.8, maxTokens = 4096, omitMaxTokens = false, stateless = false, requireComplete = false } = {}) {
  const release=await acquireModelLane(channel,model)
  try {
  const api = base(channel)
  const headers = { ...authHeaders(channel), 'Content-Type': 'application/json' }
  const makeBody = (limit, withStoreFlag = stateless) => {
    const b = { model, messages, temperature }
    if (limit && limit > 0) b.max_tokens = limit
    if (withStoreFlag) b.store = false
    return b
  }
  let r = await proxied(`${api}/chat/completions`, {
    method: 'POST', headers, body: makeBody(omitMaxTokens ? 0 : maxTokens, stateless),
  })
  // 若上游中转站不识别 store 字段或 max_tokens 超出模型上限报 400，自动去掉后重试一次
  if (!r.ok && r.status === 400) {
    const err = errorText(r)
    const dropStore = stateless && /store|unknown|extra|unrecognized|invalid/i.test(err)
    const dropMax = !omitMaxTokens && /max_tokens|max_completion_tokens|context|range|too large/i.test(err)
    if (dropStore || dropMax) {
      r = await proxied(`${api}/chat/completions`, {
        method: 'POST', headers, body: makeBody(dropMax ? 0 : (omitMaxTokens ? 0 : maxTokens), dropStore ? false : stateless),
      })
    }
  }
  if (!r.ok) throw new Error(errorText(r))
  const choice = r.json?.choices?.[0]
  const text = choice?.message?.content
  const finishReason = choice?.finish_reason || ''
  const reasoningTokens = Number(r.json?.usage?.completion_tokens_details?.reasoning_tokens || 0)
  if (!text) {
    if (finishReason === 'length' && reasoningTokens > 0) {
      throw new Error(`模型思考过程已耗尽全部输出额度（reasoning_tokens=${reasoningTokens}），未输出正文。请换用非思考模型或缩短输入文本。`)
    }
    throw new Error('对话模型未返回内容')
  }
  if (requireComplete && finishReason === 'length') {
    const error = new Error('模型输出达到 token 上限，当前分块需要缩小后重试')
    error.code = 'OUTPUT_LIMIT'
    throw error
  }
  return typeof text === 'string' ? text : JSON.stringify(text)
  } finally { release() }
}

/** 本地导演规划：不消耗额度、离线可得。 */
export function localVideoPlan(prompt, opts = {}) {
  const seconds = Math.max(2, Math.min(Number(opts.seconds || 5), 15))
  const n = seconds >= 10 ? 3 : 2
  const shots = []
  const beat = Math.max(2, Math.round(seconds / n))
  const segments = String(prompt).split(/[，。,.；;\n]/).map((s) => s.trim()).filter(Boolean)
  for (let i = 0; i < n; i++) {
    const cue = segments[Math.min(i, Math.max(0, segments.length - 1))] || prompt
    shots.push({
      index: i + 1, duration: i === n - 1 ? seconds - beat * (n - 1) : beat,
      camera: ['缓慢推近，建立环境与氛围', '中景跟随主体动作，浅景深', '环绕运镜收束情绪，光影渐亮'][i % 3],
      description: cue,
    })
  }
  const planned = `【导演规划 · ${seconds}s / ${n} 个镜头】\n` + shots.map((s) => `镜头 ${s.index}（${s.duration}s）｜${s.camera}\n${s.description}`).join('\n') + `\n整体风格：电影感纪实光影，主体保持一致，运动连贯，${opts.aspect || '16:9'} 画幅。`
  return { prompt: planned.slice(0, 4000), shots, source: '本地规则' }
}
