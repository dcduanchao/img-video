/**
 * 前端后台任务客户端：POST /api/tasks 提交 + EventSource SSE 实时进度 + 取消/重试
 */

export async function submitBackgroundTask({ projectId = '', kind, payload = {}, priority = 0, maxAttempts = 3 }) {
  const r = await fetch('/api/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, kind, payload, priority, maxAttempts }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `提交后台任务失败 (${r.status})`)
  return j.task
}

export async function listBackgroundTasks({ projectId = '', status = '', limit = 30 } = {}) {
  const qs = new URLSearchParams()
  if (projectId) qs.set('projectId', projectId)
  if (status) qs.set('status', status)
  if (limit) qs.set('limit', String(limit))
  const r = await fetch(`/api/tasks?${qs.toString()}`, { cache: 'no-store' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `查询后台任务失败 (${r.status})`)
  return Array.isArray(j.tasks) ? j.tasks : []
}

export async function cancelBackgroundTask(taskId) {
  const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `取消任务失败 (${r.status})`)
  return j.task
}

export async function retryBackgroundTask(taskId) {
  const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `重试任务失败 (${r.status})`)
  return j.task
}

/**
 * 订阅后台任务 SSE 进度流，返回关闭函数。
 */
export function subscribeTaskStream({ taskId = '', projectId = '', onSnapshot, onTask, onError } = {}) {
  if (typeof EventSource === 'undefined') return () => {}
  const qs = new URLSearchParams()
  if (taskId) qs.set('taskId', taskId)
  if (projectId) qs.set('projectId', projectId)
  const es = new EventSource(`/api/tasks/stream?${qs.toString()}`)
  es.addEventListener('snapshot', (ev) => {
    try {
      const data = JSON.parse(ev.data)
      onSnapshot?.(Array.isArray(data?.tasks) ? data.tasks : [])
    } catch {}
  })
  es.addEventListener('task', (ev) => {
    try {
      const task = JSON.parse(ev.data)
      if (task?.id) onTask?.(task)
    } catch {}
  })
  es.onerror = (err) => { onError?.(err) }
  return () => { try { es.close() } catch {} }
}

/**
 * 提交单个后台任务并通过 SSE 等待其结束（支持实时 onProgress 回调，若 SSE 断开自动轮询兜底）。
 */
export async function runTaskWithProgress({ projectId = '', kind, payload = {}, onProgress, onTaskCreated } = {}) {
  const created = await submitBackgroundTask({ projectId, kind, payload })
  onTaskCreated?.(created)
  return waitForTask(created.id, { onProgress })
}

/** 等待已存在的后台任务完成（用于刚提交或刷新页面后自动续接） */
export function waitForTask(taskId, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    let pollTimer = null
    let unsub = () => {}

    const cleanup = () => {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
      try { unsub() } catch {}
    }

    const handle = (t) => {
      if (!t || t.id !== taskId || settled) return
      onProgress?.(t)
      if (t.status === 'done') {
        settled = true
        cleanup()
        resolve(t)
      } else if (t.status === 'failed') {
        settled = true
        cleanup()
        const err = new Error(t.error || '后台任务执行失败')
        err.task = t
        reject(err)
      } else if (t.status === 'cancelled') {
        settled = true
        cleanup()
        const err = new Error('任务已取消')
        err.cancelled = true
        err.task = t
        reject(err)
      }
    }

    unsub = subscribeTaskStream({
      taskId,
      onSnapshot: (list) => { const hit = list.find((x) => x.id === taskId); if (hit) handle(hit) },
      onTask: handle,
    })

    // 兜底轮询（防止反代缓冲或短时断连漏掉终态事件）
    pollTimer = setInterval(async () => {
      if (settled) return
      try {
        const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { cache: 'no-store' })
        if (!r.ok) return
        const j = await r.json()
        if (j?.task) handle(j.task)
      } catch {}
    }, 3000)
  })
}
