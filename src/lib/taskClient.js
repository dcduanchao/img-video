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
export function subscribeTaskStream({ taskId = '', projectId = '', onSnapshot, onTask, onError, onOpen } = {}) {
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
  es.onopen = () => onOpen?.()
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
    let settled = false, finishing = false, pollTimer = null, unsub = () => {}, polling = false
    const stopPoll = () => { if (pollTimer) clearInterval(pollTimer); pollTimer = null }
    const cleanup = () => { stopPoll(); unsub() }
    const missingTask=()=>{
      if(settled)return
      settled=true;cleanup()
      const error=new Error('任务已清空或不存在');error.cancelled=true;reject(error)
    }
    const handle = async (t) => {
      if (!t || t.id !== taskId || settled || finishing) return
      onProgress?.(t)
      if (t.status === 'done') {
        finishing = true
        try {
          const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}?result=1`, { cache:'no-store' })
          if(r.status===404)return missingTask()
          const j = await r.json()
          if (!r.ok || !j?.task?.result) throw new Error(j?.error || '任务结果暂未读取成功')
          settled = true; cleanup(); resolve(j.task)
        } catch { finishing = false; startPoll() }
      } else if (t.status === 'failed' || t.status === 'cancelled') {
        settled = true; cleanup()
        const err = new Error(t.status === 'cancelled' ? '任务已取消' : t.error || '后台任务执行失败')
        err.cancelled = t.status === 'cancelled'; err.task = t; reject(err)
      }
    }
    async function poll() {
      if (settled || finishing || polling) return
      polling = true
      try {
        const r = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { cache:'no-store' })
        if(r.status===404)return missingTask()
        if (!r.ok) return
        const j = await r.json(); if (j.task) await handle(j.task)
      } catch {} finally { polling = false }
    }
    function startPoll() { if (!pollTimer && !settled) { pollTimer = setInterval(poll, 3000); poll() } }
    unsub = subscribeTaskStream({
      taskId, onSnapshot: list => { const t=list.find(x=>x.id===taskId); if(t){stopPoll();handle(t)}else startPoll() },
      onTask:t => { stopPoll(); handle(t) }, onError:startPoll,
    })
    // 连接建立或收到 EventSource 事件后关掉轮询，断连自动恢复。
    startPoll()
  })
}
