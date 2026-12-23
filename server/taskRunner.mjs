/**
 * 持久化后台任务队列 + 断点续跑 + SSE 实时进度中心（Phase 1）
 * - 所有任务与进度断点写入 SQLite pipeline_tasks 表
 * - 容器/进程重启时自动把中断的 running 任务恢复为 queued，从 checkpoint 续跑
 * - 前端通过 GET /api/tasks/stream (SSE) 实时订阅进度，关浏览器不影响执行
 */

export function createTaskRunner(dbStore, { concurrency = 2 } = {}) {
  const handlers = new Map() // kind -> async (task, ctx) => result
  const cancelledIds = new Set()
  const sseClients = new Set() // { res, taskId, projectId, heartbeat }
  const maxConcurrent = Math.max(1, Math.min(8, Number(concurrency) || 2))

  let running = 0
  let started = false
  let pumpScheduled = false

  function broadcast(eventName, payload) {
    if (!sseClients.size) return
    const dataStr = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const client of sseClients) {
      if (client.taskId && payload?.id && payload.id !== client.taskId) continue
      if (client.projectId && payload?.projectId && payload.projectId !== client.projectId) continue
      try {
        client.res.write(dataStr)
      } catch {
        detachClient(client)
      }
    }
  }

  function detachClient(client) {
    if (!sseClients.has(client)) return
    sseClients.delete(client)
    clearInterval(client.heartbeat)
    try { client.res.end() } catch {}
  }

  function attachSseClient(req, res, { taskId = '', projectId = '' } = {}) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.write(': connected\n\n')

    // 推送初始快照
    const snapshot = taskId
      ? [dbStore.getPipelineTask(taskId)].filter(Boolean)
      : dbStore.listPipelineTasks({ projectId, limit: 30 })
    res.write(`event: snapshot\ndata: ${JSON.stringify({ tasks: snapshot })}\n\n`)

    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n') } catch { detachClient(client) }
    }, 20000)
    const client = { res, taskId: String(taskId || ''), projectId: String(projectId || ''), heartbeat }
    sseClients.add(client)

    req.on('close', () => detachClient(client))
    req.on('error', () => detachClient(client))
  }

  function registerHandler(kind, fn) {
    handlers.set(String(kind), fn)
  }

  function schedulePump() {
    if (!started || pumpScheduled) return
    pumpScheduled = true
    setImmediate(() => {
      pumpScheduled = false
      pump()
    })
  }

  function pump() {
    if (!started) return
    while (running < maxConcurrent) {
      const task = dbStore.claimNextQueuedTask()
      if (!task) break
      running++
      broadcast('task', task)
      executeTask(task).finally(() => {
        running = Math.max(0, running - 1)
        schedulePump()
      })
    }
  }

  async function executeTask(task) {
    const handler = handlers.get(task.kind)
    if (!handler) {
      const failed = dbStore.updatePipelineTask(task.id, {
        status: 'failed',
        error: `未注册的任务类型：${task.kind}`,
        finishedAt: new Date().toISOString(),
      })
      broadcast('task', failed)
      return
    }

    const ctx = {
      dbStore,
      isCancelled: () => cancelledIds.has(task.id),
      updateProgress: ({ current, total, msg, checkpoint } = {}) => {
        const updated = dbStore.updatePipelineTask(task.id, {
          ...(current !== undefined ? { progressCurrent: current } : {}),
          ...(total !== undefined ? { progressTotal: total } : {}),
          ...(msg !== undefined ? { progressMsg: msg } : {}),
          ...(checkpoint !== undefined ? { checkpoint } : {}),
        })
        if (updated) broadcast('task', updated)
        return updated
      },
    }

    try {
      const result = await handler(task, ctx)
      if (cancelledIds.has(task.id)) {
        cancelledIds.delete(task.id)
        const cancelled = dbStore.updatePipelineTask(task.id, {
          status: 'cancelled',
          progressMsg: '已取消',
          finishedAt: new Date().toISOString(),
        })
        broadcast('task', cancelled)
        return
      }
      const done = dbStore.updatePipelineTask(task.id, {
        status: 'done',
        result: result ?? { ok: true },
        progressMsg: '已完成',
        error: '',
        finishedAt: new Date().toISOString(),
      })
      broadcast('task', done)
    } catch (err) {
      const msg = String(err?.message || err || '执行失败')
      if (cancelledIds.has(task.id)) {
        cancelledIds.delete(task.id)
        const cancelled = dbStore.updatePipelineTask(task.id, {
          status: 'cancelled',
          progressMsg: '已取消',
          finishedAt: new Date().toISOString(),
        })
        broadcast('task', cancelled)
        return
      }
      const latest = dbStore.getPipelineTask(task.id)
      const canAutoRetry = latest && latest.attempts < latest.maxAttempts && !/不支持|缺少|无效/.test(msg)
      const next = dbStore.updatePipelineTask(task.id, {
        status: canAutoRetry ? 'queued' : 'failed',
        error: msg,
        progressMsg: canAutoRetry ? `失败待重试 (${latest.attempts}/${latest.maxAttempts})：${msg}` : `失败：${msg}`,
        ...(canAutoRetry ? {} : { finishedAt: new Date().toISOString() }),
      })
      broadcast('task', next)
    }
  }

  function enqueueTask({ projectId = '', kind, payload = {}, priority = 0, maxAttempts = 3 }) {
    if (!kind) throw new Error('缺少任务类型 kind')
    if (!handlers.has(String(kind))) throw new Error(`不支持的任务类型：${kind}`)
    const task = dbStore.createPipelineTask({ projectId, kind, payload, priority, maxAttempts })
    broadcast('task', task)
    schedulePump()
    return task
  }

  function cancelTask(id) {
    const task = dbStore.getPipelineTask(id)
    if (!task) return null
    if (task.status === 'queued') {
      const updated = dbStore.updatePipelineTask(id, {
        status: 'cancelled',
        progressMsg: '已取消',
        finishedAt: new Date().toISOString(),
      })
      broadcast('task', updated)
      return updated
    }
    if (task.status === 'running') {
      cancelledIds.add(id)
      const updated = dbStore.updatePipelineTask(id, { progressMsg: '正在取消…' })
      broadcast('task', updated)
      return updated
    }
    return task
  }

  function retryTask(id) {
    const task = dbStore.getPipelineTask(id)
    if (!task) return null
    if (task.status === 'running' || task.status === 'queued') return task
    cancelledIds.delete(id)
    const updated = dbStore.updatePipelineTask(id, {
      status: 'queued',
      attempts: 0,
      error: '',
      finishedAt: '',
      progressMsg: '手动重试，等待执行…',
    })
    broadcast('task', updated)
    schedulePump()
    return updated
  }

  function start() {
    if (started) return
    started = true
    const recovered = dbStore.requeueInterruptedTasks()
    if (recovered > 0) {
      console.log(`[taskRunner] 启动恢复 ${recovered} 个中断的后台任务`)
    }
    schedulePump()
  }

  function stop() {
    started = false
    for (const client of [...sseClients]) detachClient(client)
  }

  // 内置自检任务处理器（用于验证队列、断点更新与 SSE 推送）
  registerHandler('system.ping', async (task, ctx) => {
    const steps = Math.max(1, Math.min(10, Number(task.payload?.steps) || 2))
    const startStep = Number(task.checkpoint?.lastStep) || 0
    for (let i = startStep + 1; i <= steps; i++) {
      if (ctx.isCancelled()) return { cancelledAt: i }
      ctx.updateProgress({ current: i, total: steps, msg: `执行步骤 ${i}/${steps}`, checkpoint: { lastStep: i } })
      await new Promise((r) => setTimeout(r, 40))
    }
    return { pong: true, steps, nodeVersion: process.version }
  })

  return {
    registerHandler,
    enqueueTask,
    cancelTask,
    retryTask,
    attachSseClient,
    getTask: (id) => dbStore.getPipelineTask(id),
    listTasks: (opts) => dbStore.listPipelineTasks(opts),
    start,
    stop,
  }
}
