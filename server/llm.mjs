/**
 * 服务端 LLM 调用封装与本地 Skill 读取（供 taskRunner 各业务处理器共用）
 */
import fs from 'node:fs'
import path from 'node:path'
import { computeTokenBudget, estimateMessagesTokens } from './context.mjs'

/** 从 SQLite settings 读取渠道配置 */
export function resolveChannelConfig(dbStore, channelId) {
  const settings = dbStore.getKv('settings', {}) || {}
  const channels = Array.isArray(settings.channels) ? settings.channels : []
  const ch = channels.find((c) => c && c.id === channelId && c.enabled !== false)
    || channels.find((c) => c && c.id === channelId)
  if (!ch) throw new Error(`未找到渠道配置：${channelId || '(空)'}`)
  if (!ch.apiUrl) throw new Error(`渠道「${ch.name || channelId}」未配置 API 地址`)
  if (ch.enabled === false) throw new Error('渠道已禁用：' + ch.name)
  return { ...ch }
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

// 同时限制整个进程及每个渠道的文本请求，避免两级并发相乘。
const waiting = [], activeByChannel = new Map(), activeByModel=new Map()
let activeText = 0
const clampConcurrency = (value, fallback) => Math.max(1,Math.min(32,Math.floor(Number(value)||fallback)))
// Default channel concurrency is still 3. The process cap is a guardrail, not a
// hidden 3-request throttle on an explicitly configured 8/16-request model.
const globalTextLimit = clampConcurrency(process.env.TEXT_CONCURRENCY,32)
export function getTextConcurrencyLimit(channel,model){
  const channelLimit=Math.min(globalTextLimit,clampConcurrency(channel?.maxConcurrent,3))
  return Math.min(channelLimit,clampConcurrency(channel?.modelLimits?.[model]?.maxConcurrent,channelLimit))
}
function drainTextQueue() {
  for(let i=0;i<waiting.length && activeText<globalTextLimit;) {
    const w=waiting[i]
    if(w.signal?.aborted) {waiting.splice(i,1);w.reject(new Error('任务已取消'));continue}
    if((activeByChannel.get(w.key)||0)>=w.limit||(activeByModel.get(w.modelKey)||0)>=w.modelLimit) {i++;continue}
    waiting.splice(i,1);w.signal?.removeEventListener('abort',w.abort);activeText++
    activeByChannel.set(w.key,(activeByChannel.get(w.key)||0)+1);activeByModel.set(w.modelKey,(activeByModel.get(w.modelKey)||0)+1)
    let released=false
    w.resolve(()=>{if(released)return;released=true;activeText--;const n=(activeByChannel.get(w.key)||1)-1;if(n)activeByChannel.set(w.key,n);else activeByChannel.delete(w.key);const m=(activeByModel.get(w.modelKey)||1)-1;if(m)activeByModel.set(w.modelKey,m);else activeByModel.delete(w.modelKey);drainTextQueue()})
  }
}
function acquireTextSlot(channel, model, signal) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(new Error('任务已取消'));return}
    const key=String(channel.id||channel.apiUrl)
    const limit=Math.min(globalTextLimit,clampConcurrency(channel.maxConcurrent,3))
    const w={key,limit,modelKey:key+'\n'+model,modelLimit:getTextConcurrencyLimit(channel,model),signal,resolve,reject}
    w.abort=()=>{const i=waiting.indexOf(w);if(i>=0)waiting.splice(i,1);reject(new Error('任务已取消'));drainTextQueue()}
    signal?.addEventListener('abort',w.abort,{once:true})
    waiting.push(w);drainTextQueue()
  })
}
export function getModelBudget(channel,model,options={}) {
  const modelLimits=channel?.modelLimits?.[model]||{}
  return computeTokenBudget({
    ...options,
    contextWindow:Math.min(Number(options.contextWindow)||Infinity,Number(modelLimits.contextWindow||channel.textContextWindow)||32768),
    maxOutputTokens:Math.min(Number(options.maxOutputTokens)||16384,Number(modelLimits.maxOutputTokens||channel.textMaxOutputTokens)||16384),
    reasoningReserve:options.reasoningReserve ?? (Number(modelLimits.reasoningReserve??channel.textReasoningReserve)||0),
  })
}

/**
 * 服务端直连 OpenAI 兼容 /chat/completions（无 CORS，支持 store:false、截断检测与 400 兼容回退）
 */
export async function serverChatCompletion(channel, model, messages, {
  temperature = 0.5,
  maxTokens = 16384,
  requireComplete = true,
  stateless = true,
  timeoutMs = 240000,
  signal = channel.signal,
  onPhase = null,
} = {}) {
  const budget=getModelBudget(channel,model,{maxOutputTokens:maxTokens})
  if(estimateMessagesTokens(messages)>budget.availableInput) throw new Error('模型输入预算不足，请缩小当前分块或调整渠道参数')
  maxTokens=budget.maxOutputTokens
  const notifyPhase=phase=>{try{onPhase?.(phase)}catch{}}
  notifyPhase('queued')
  const release=await acquireTextSlot(channel,model,signal)
  try {
  notifyPhase('running')
  const baseUrl = String(channel.apiUrl || '').replace(/\/+$/, '')
  const url = `${baseUrl}/chat/completions`
  const headers = { 'Content-Type': 'application/json' }
  if (channel.apiKey) headers.Authorization = `Bearer ${channel.apiKey}`

  async function doCall({ includeStore, tokenField='max_tokens' }) {
    const body = { model, messages, temperature }
    if (Number(maxTokens) > 0) body[tokenField] = Number(maxTokens)
    if (includeStore && stateless) body.store = false

    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal,ac.signal]) : ac.signal,
      })
      const rawText = await r.text()
      let json = null
      try { json = JSON.parse(rawText) } catch {}
      return { ok: r.ok, status: r.status, json, rawText }
    } finally {
      clearTimeout(timer)
    }
  }

  let includeStore=true
  let r=await doCall({includeStore})
  const errorBody=()=>String(r.json?.error?.message||r.rawText||'')
  if(!r.ok && r.status===400 && /store|unknown.*field|extra.*field|unrecognized/i.test(errorBody())) {
    includeStore=false;r=await doCall({includeStore})
  }
  if(!r.ok && r.status===400 && /max_completion_tokens|unsupported.*max_tokens|unknown.*max_tokens/i.test(errorBody())) {
    r=await doCall({includeStore,tokenField:'max_completion_tokens'})
  }
  // 不移除输出限制来重试：防止不受控的输出及额度消耗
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
  } finally { release() }
}

/** 同步回写 dramas 集合中的单个剧集（避免整表覆盖） */
export function updateDramaInDb(dbStore, dramaId, mutator) {
  if (!dramaId) return null
  const drama = dbStore.getDramaItem(dramaId)
  if (!drama) return null
  mutator(drama)
  drama.updatedAt = new Date().toISOString()
  dbStore.upsertCollectionItem('dramas', drama)
  return drama
}
