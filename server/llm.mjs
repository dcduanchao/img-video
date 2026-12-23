/**
 * 服务端 LLM 调用封装与本地 Skill 读取（供 taskRunner 各业务处理器共用）
 */
import fs from 'node:fs'
import path from 'node:path'

/** 从 SQLite settings 读取渠道配置 */
export function resolveChannelConfig(dbStore, channelId) {
  const settings = dbStore.getKv('settings', {}) || {}
  const channels = Array.isArray(settings.channels) ? settings.channels : []
  const ch = channels.find((c) => c && c.id === channelId && c.enabled !== false)
    || channels.find((c) => c && c.id === channelId)
  if (!ch) throw new Error(`未找到渠道配置：${channelId || '(空)'}`)
  if (!ch.apiUrl) throw new Error(`渠道「${ch.name || channelId}」未配置 API 地址`)
  return ch
}

/** 读取本地 skills 目录下的 SKILL.md 正文（剥离 YAML frontmatter） */
export function loadLocalSkillBody(skillsDir, skillId, stage = '') {
  if (!skillsDir || !fs.existsSync(skillsDir)) return ''
  const stripFrontmatter = (raw) => {
    const s = String(raw || '').replace(/^\uFEFF/, '')
    const m = s.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/)
    return (m ? m[1] : s).trim()
  }
  if (skillId) {
    const exact = path.join(skillsDir, String(skillId).replace(/[^a-zA-Z0-9._-]/g, ''), 'SKILL.md')
    if (fs.existsSync(exact)) {
      try { return stripFrontmatter(fs.readFileSync(exact, 'utf8')) } catch {}
    }
  }
  if (stage) {
    try {
      for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        const fp = path.join(skillsDir, ent.name, 'SKILL.md')
        if (!fs.existsSync(fp)) continue
        const raw = fs.readFileSync(fp, 'utf8')
        if (new RegExp(`^stage:\\s*${stage}\\b`, 'm').test(raw)) {
          return stripFrontmatter(raw)
        }
      }
    } catch {}
  }
  return ''
}

/** 解析模型返回的 JSON（容忍 markdown 代码块包裹） */
export function parseLlmJson(raw, { strict = false } = {}) {
  const text = String(raw || '').trim()
  if (!text) throw new Error('模型返回为空')
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = (fenced ? fenced[1] : text).trim()
  try { return JSON.parse(candidate) } catch {}
  if (strict) {
    const err = new Error('模型返回的 JSON 不完整或格式错误')
    err.code = 'OUTPUT_LIMIT'
    throw err
  }
  const firstObj = candidate.indexOf('{')
  const lastObj = candidate.lastIndexOf('}')
  if (firstObj >= 0 && lastObj > firstObj) {
    try { return JSON.parse(candidate.slice(firstObj, lastObj + 1)) } catch {}
  }
  const firstArr = candidate.indexOf('[')
  const lastArr = candidate.lastIndexOf(']')
  if (firstArr >= 0 && lastArr > firstArr) {
    try { return JSON.parse(candidate.slice(firstArr, lastArr + 1)) } catch {}
  }
  if (/^```json/i.test(text) && !text.trim().endsWith('```')) {
    const err = new Error('模型输出被截断（JSON 未闭合）')
    err.code = 'OUTPUT_LIMIT'
    throw err
  }
  throw new Error('模型输出不是合法 JSON')
}

/**
 * 服务端直连 OpenAI 兼容 /chat/completions（无 CORS，支持 store:false、截断检测与 400 兼容回退）
 */
export async function serverChatCompletion(channel, model, messages, {
  temperature = 0.5,
  maxTokens = 16384,
  requireComplete = false,
  stateless = true,
  timeoutMs = 240000,
} = {}) {
  const baseUrl = String(channel.apiUrl || '').replace(/\/+$/, '')
  const url = `${baseUrl}/chat/completions`
  const headers = { 'Content-Type': 'application/json' }
  if (channel.apiKey) headers.Authorization = `Bearer ${channel.apiKey}`

  async function doCall({ includeStore, includeMaxTokens }) {
    const body = { model, messages, temperature }
    if (includeMaxTokens && Number(maxTokens) > 0) body.max_tokens = Number(maxTokens)
    if (includeStore && stateless) body.store = false

    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ac.signal,
      })
      const rawText = await r.text()
      let json = null
      try { json = JSON.parse(rawText) } catch {}
      return { ok: r.ok, status: r.status, json, rawText }
    } finally {
      clearTimeout(timer)
    }
  }

  let r = await doCall({ includeStore: true, includeMaxTokens: true })
  if (!r.ok && r.status === 400) {
    r = await doCall({ includeStore: false, includeMaxTokens: true })
  }
  if (!r.ok && r.status === 400) {
    r = await doCall({ includeStore: false, includeMaxTokens: false })
  }
  if (!r.ok) {
    const msg = r.json?.error?.message || r.rawText?.slice(0, 240) || `HTTP ${r.status}`
    const err = new Error(`模型请求失败 (${r.status})：${msg}`)
    err.status = r.status
    throw err
  }

  const choice = r.json?.choices?.[0]
  const content = choice?.message?.content
  const finishReason = choice?.finish_reason || ''
  if (requireComplete && finishReason === 'length') {
    const err = new Error('模型输出触发长度上限被截断 (finish_reason=length)')
    err.code = 'OUTPUT_LIMIT'
    throw err
  }
  if (typeof content === 'string' && content.trim()) return content
  if (Array.isArray(content)) {
    const joined = content.map((p) => (typeof p === 'string' ? p : (p?.text || ''))).join('').trim()
    if (joined) return joined
  }
  throw new Error('模型未返回有效文本内容')
}

/** 同步回写 dramas 集合中的单个剧集（避免整表覆盖） */
export function updateDramaInDb(dbStore, dramaId, mutator) {
  if (!dramaId) return null
  const all = dbStore.listCollection('dramas')
  const drama = all.find((d) => d.id === dramaId)
  if (!drama) return null
  mutator(drama)
  drama.updatedAt = new Date().toISOString()
  dbStore.upsertCollectionItem('dramas', drama)
  return drama
}
