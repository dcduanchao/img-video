/**
 * 轻量并发调度器：
 * 1. acquireLane(key, limit)：按渠道/主机限制最大并发数（FIFO 排队）。
 * 2. acquireComfyHost(urls, perHostLimit)：多 ComfyUI 地址负载均衡池，每个地址最多同时跑 perHostLimit 个（默认 1）。
 */

import { proxied } from './api.js'

const lanes = new Map() // key -> { active: number, queue: Array<() => void> }

function getLane(key) {
  let l = lanes.get(key)
  if (!l) {
    l = { active: 0, queue: [] }
    lanes.set(key, l)
  }
  return l
}

function pump(key, limit) {
  const l = getLane(key)
  while (l.active < limit && l.queue.length > 0) {
    l.active++
    const next = l.queue.shift()
    next()
  }
  if (l.active === 0 && l.queue.length === 0) lanes.delete(key)
}

/**
 * 申请一个并发槽位，返回 release() 回调（务必在 finally 中调用）。
 * onWait(position) 可选：排队等待时触发一次。
 */
export async function acquireLane(key, limit = 1, onWait = null) {
  const max = Math.max(1, Math.min(32, Math.floor(Number(limit) || 1)))
  const laneKey = String(key || 'default')
  const l = getLane(laneKey)

  if (l.active < max) {
    l.active++
  } else {
    onWait?.(l.queue.length + 1)
    await new Promise((resolve) => {
      l.queue.push(resolve)
    })
  }

  let released = false
  return () => {
    if (released) return
    released = true
    const cur = getLane(laneKey)
    cur.active = Math.max(0, cur.active - 1)
    pump(laneKey, max)
  }
}

export function isComfyChannelId(id) {
  return id === '__comfyui__' || String(id || '').startsWith('__comfyui__::')
}

export function comfyEndpointIndexOf(id) {
  const s = String(id || '')
  if (!s.startsWith('__comfyui__::')) return -1
  const n = Number(s.slice('__comfyui__::'.length))
  return Number.isInteger(n) && n >= 0 ? n : -1
}

function shortHostLabel(url) {
  try {
    const u = new URL(url)
    return u.host || url
  } catch {
    return url.replace(/^https?:\/\//i, '')
  }
}

/**
 * 解析 ComfyUI 地址列表（支持 `http://...` 或 `别名 | http://...` 写法）。
 * 返回 [{ index, id, name, url, raw }]
 */
export function parseComfyEndpoints(comfyConfig) {
  const rawList = []
  if (Array.isArray(comfyConfig?.apiUrls)) rawList.push(...comfyConfig.apiUrls)
  else if (typeof comfyConfig?.apiUrls === 'string') rawList.push(...comfyConfig.apiUrls.split(/[\r\n,]+/))
  if (comfyConfig?.apiUrl && !rawList.some((x) => String(x || '').includes(comfyConfig.apiUrl))) {
    rawList.unshift(comfyConfig.apiUrl)
  }

  const seen = new Set()
  const out = []
  for (const item of rawList) {
    const line = String(item || '').trim()
    if (!line) continue
    let alias = ''
    let urlPart = line
    const sepIdx = line.search(/[|｜]/)
    if (sepIdx > 0) {
      const left = line.slice(0, sepIdx).trim()
      const right = line.slice(sepIdx + 1).trim()
      if (/^https?:\/\//i.test(right)) {
        alias = left
        urlPart = right
      }
    }
    const cleanUrl = urlPart.replace(/\/+$/, '')
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) continue
    const key = cleanUrl.toLowerCase().replace('://localhost', '://127.0.0.1')
    if (seen.has(key)) continue
    seen.add(key)
    const index = out.length
    out.push({
      index,
      id: `__comfyui__::${index}`,
      name: alias || shortHostLabel(cleanUrl),
      url: cleanUrl,
      raw: alias ? `${alias} | ${cleanUrl}` : cleanUrl,
    })
  }
  if (!out.length) {
    out.push({ index: 0, id: '__comfyui__::0', name: '127.0.0.1:8188', url: 'http://127.0.0.1:8188', raw: 'http://127.0.0.1:8188' })
  }
  return out
}

/** 规范化多 ComfyUI 地址 URL 字符串列表（去重、去尾部斜杠） */
export function normalizeComfyUrls(comfyConfig) {
  return parseComfyEndpoints(comfyConfig).map((e) => e.url)
}

const comfyWaiters = [] // Array<{ urls, max, resolve }>
const comfyActive = new Map() // normalizedUrl -> activeCount

// 只用于空闲程度相同的实例，不能假定模型仍然驻留显存。
const recentWorkflow = new Map()
function pickFreeComfy(urls, max, workflow) {
  let best = null
  let bestLoad = Infinity
  for (const u of urls) {
    const load = comfyActive.get(u) || 0
    if (load < max && (load < bestLoad || (load === bestLoad && workflow && recentWorkflow.get(u) === workflow))) {
      best = u
      bestLoad = load
    }
  }
  return best
}

function pumpComfyWaiters() {
  for (let i = 0; i < comfyWaiters.length; ) {
    const w = comfyWaiters[i]
    const free = pickFreeComfy(w.urls, w.max, w.workflow)
    if (free) {
      comfyWaiters.splice(i, 1)
      comfyActive.set(free, (comfyActive.get(free) || 0) + 1)
      w.resolve(free)
    } else {
      i++
    }
  }
}

/**
 * 从多个 ComfyUI 地址池中分配一个当前空闲的地址（每个地址最多 perHostLimit 个并发，默认 1）。
 * 返回 { url, release }。
 */
export async function acquireComfyHost(comfyConfig, perHostLimit = 1, onWait = null, workflow = '') {
  const urls = normalizeComfyUrls(comfyConfig)
  const max = Math.max(1, Math.min(8, Math.floor(Number(perHostLimit ?? comfyConfig?.perHostConcurrent ?? 1) || 1)))

  let chosen = pickFreeComfy(urls, max, workflow)
  if (chosen) {
    comfyActive.set(chosen, (comfyActive.get(chosen) || 0) + 1)
  } else {
    onWait?.(comfyWaiters.length + 1, urls.length)
    chosen = await new Promise((resolve) => {
      comfyWaiters.push({ urls, max, resolve, workflow })
    })
  }

  return comfyLease(chosen, workflow)
}

function comfyLease(chosen, workflow) {
  if (workflow) recentWorkflow.set(chosen, workflow)
  else recentWorkflow.delete(chosen)
  let released = false
  return {
    url: chosen,
    release: () => {
      if (released) return
      released = true
      const cur = Math.max(0, (comfyActive.get(chosen) || 1) - 1)
      if (cur === 0) comfyActive.delete(chosen)
      else comfyActive.set(chosen, cur)
      pumpComfyWaiters()
      void pumpLiveComfyWaiters()
    },
  }
}

// 健康探测通过同源代理（保留 ComfyUI Basic Auth），短缓存并合并并发探测。
const health = new Map()
const HEALTHY_TTL = 5000
const OFFLINE_TTL = 10000
const HEALTH_CHECK_TIMEOUT = 4000

export async function isComfyHostAlive(url) {
  const previous = health.get(url)
  if (previous?.pending) return previous.pending
  if (previous && Date.now() < previous.expiresAt) return previous.alive
  const check = (async () => {
    let timer
    let alive = false
    try {
      const result = await Promise.race([
        proxied(`${url}/system_stats`, { method: 'GET', timeoutMs: HEALTH_CHECK_TIMEOUT }),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), HEALTH_CHECK_TIMEOUT + 500) }),
      ])
      alive = Boolean(result?.ok && result.json?.system && typeof result.json.system === 'object' && Array.isArray(result.json.devices))
    } catch { /* 断线、认证错误、非 JSON 代理错误页均不是在线实例 */ }
    finally { clearTimeout(timer) }
    health.set(url, { alive, expiresAt: Date.now() + (alive ? HEALTHY_TTL : OFFLINE_TTL) })
    return alive
  })()
  health.set(url, { pending: check })
  return check
}

// 正在等待的任务共享检查结果，按入队顺序挑可用实例；离线实例不占槽位。
// 有任务排队时定时刷新，GPU1 恢复后不必等 GPU0 渲染完再加入调度。
const liveComfyWaiters = []
let livePumping = false
let liveTimer = null
async function pumpLiveComfyWaiters() {
  if (livePumping || !liveComfyWaiters.length) return
  clearTimeout(liveTimer)
  liveTimer = null
  livePumping = true
  const batch = [...liveComfyWaiters]
  try {
    const urls = [...new Set(batch.flatMap(w => w.urls))]
    const online = new Set((await Promise.all(urls.map(async url => [url, await isComfyHostAlive(url)])))
      .filter(([, alive]) => alive).map(([url]) => url))
    for (const w of batch) {
      const available = w.urls.filter(url => online.has(url))
      const index = liveComfyWaiters.indexOf(w)
      if (index < 0) continue
      if (!available.length) {
        liveComfyWaiters.splice(index, 1)
        w.reject(new Error(`没有在线的 ComfyUI 实例（${w.urls.map(shortHostLabel).join('、')}），请确认服务已启动或检查代理/鉴权`))
        continue
      }
      const free = pickFreeComfy(available, w.max, w.workflow)
      if (free) {
        liveComfyWaiters.splice(index, 1)
        comfyActive.set(free, (comfyActive.get(free) || 0) + 1)
        w.resolve(comfyLease(free, w.workflow))
      } else if (!w.waiting) {
        w.waiting = true
        // 进度通知不能阻止调度队列继续运行。
        try { w.onWait?.(index + 1, available.length) } catch {}
      }
    }
  } finally {
    livePumping = false
    if (liveComfyWaiters.length) {
      // 新任务可能在本轮探测期间入队；下一轮重新包含它们。
      const hasNew = liveComfyWaiters.some(w => !batch.includes(w))
      liveTimer = setTimeout(() => { void pumpLiveComfyWaiters() }, hasNew ? 0 : HEALTHY_TTL)
    }
  }
}

/** 生图/视频正式入口：只对检测在线的实例申请槽位。 */
export function acquireLiveComfyHost(comfyConfig, perHostLimit = 1, onWait = null, workflow = '') {
  const urls = normalizeComfyUrls(comfyConfig)
  const max = Math.max(1, Math.min(8, Math.floor(Number(perHostLimit ?? comfyConfig?.perHostConcurrent ?? 1) || 1)))
  return new Promise((resolve, reject) => {
    liveComfyWaiters.push({ urls, max, resolve, reject, workflow, onWait, waiting: false })
    void pumpLiveComfyWaiters()
  })
}

/** 获取当前并发池快照（用于调试或界面展示） */
export function getConcurrencySnapshot() {
  return {
    lanes: Object.fromEntries([...lanes.entries()].map(([k, v]) => [k, { active: v.active, waiting: v.queue.length }])),
    comfy: Object.fromEntries([...comfyActive.entries()].map(([k, v]) => [k, v])),
    comfyWaiting: comfyWaiters.length + liveComfyWaiters.length,
  }
}
