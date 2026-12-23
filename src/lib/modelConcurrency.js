// 同一渠道的图片与视频共享总并发；单个模型可另设更小的并发上限。
const modelLanes = new Map()
const clampLimit = (value, fallback = 3) => Math.max(1, Math.min(32, Math.floor(Number(value) || fallback)))
export function modelConcurrencyLimit(channel, model) {
  const total = clampLimit(channel?.maxConcurrent)
  return Math.min(total, clampLimit(channel?.modelLimits?.[model]?.maxConcurrent, total))
}
export function acquireModelLane(channel, model, onWait = null) {
  const key = String(channel?.id || 'default'), modelKey = String(model || '')
  let lane = modelLanes.get(key)
  if (!lane) {
    lane = { active: 0, models: new Map(), limits: new Map(), queue: [], max: clampLimit(channel?.maxConcurrent) }
    modelLanes.set(key, lane)
  }
  // 新提交的任务使用当前配置；生效后不会因旧任务释放槽位而恢复旧上限。
  lane.max = clampLimit(channel?.maxConcurrent)
  lane.limits.set(modelKey, modelConcurrencyLimit(channel, model))
  function pump() {
    for (let i = 0; i < lane.queue.length && lane.active < lane.max;) {
      const w = lane.queue[i]
      if ((lane.models.get(w.model) || 0) >= Math.min(lane.max, lane.limits.get(w.model) || lane.max)) { i++; continue }
      lane.queue.splice(i, 1); lane.active++; lane.models.set(w.model, (lane.models.get(w.model) || 0) + 1)
      let released = false
      w.resolve(() => {
        if (released) return
        released = true; lane.active--
        const count = (lane.models.get(w.model) || 1) - 1
        if (count) lane.models.set(w.model, count); else lane.models.delete(w.model)
        pump()
        if (!lane.active && !lane.queue.length && modelLanes.get(key) === lane) modelLanes.delete(key)
      })
    }
  }
  return new Promise(resolve => {
    const w = { model: modelKey, resolve }
    lane.queue.push(w); pump()
    if (lane.queue.includes(w)) { try { onWait?.(lane.queue.indexOf(w)+1, modelConcurrencyLimit(channel,model)) } catch {} }
  })
}
