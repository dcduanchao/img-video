import { reactive } from 'vue'

// 只在当前浏览器保留进度，不把每次变化写入整剧 JSON 或 SQLite。
const batches = reactive(new Map())
const TERMINAL = new Set(['done','failed','skipped'])
export const phaseLabels = {
  queued:'排队中', preparing:'准备中', running:'执行中', saving:'保存中',
  done:'已完成', failed:'失败', skipped:'已跳过',
}
export function batchScope(projectId, episodeId, kind) {
  return JSON.stringify([projectId||'',kind==='asset'?'':episodeId||'',kind])
}
export function getBatch(projectId, episodeId, kind) {
  return batches.get(batchScope(projectId,episodeId,kind)) || null
}
export function forgetBatch(projectId,episodeId,kind){
  const key=batchScope(projectId,episodeId,kind)
  if(batches.get(key)?.running)return false
  return batches.delete(key)
}
export function beginBatch(projectId, episodeId, kind, items) {
  const key=batchScope(projectId,episodeId,kind)
  if (batches.get(key)?.running) return null
  const records=Object.fromEntries(items.map(item=>[item.id,{
    id:item.id,ownerId:item.ownerId||item.id,label:item.label||item.id,model:item.model||'',host:'',phase:'queued',
    message:'等待分配执行槽位',startedAt:0,finishedAt:0,
  }]))
  batches.set(key,{key,kind,running:true,startedAt:Date.now(),finishedAt:0,order:Object.keys(records),records})
  // 只保留每类任务最新一批；清理长时间未查看的已结束批次。
  if(batches.size>40)for(const [k,b] of batches){
    if(batches.size<=40)break
    if(k!==key&&!b.running)batches.delete(k)
  }
  return batches.get(key)
}
export function batchRecord(batch,id) { return batch?.records?.[id]||null }
export function taskActive(record) { return Boolean(record&&!TERMINAL.has(record.phase)) }
export function updateBatchTask(batch,id,phase,message,meta={}) {
  const row=batchRecord(batch,id)
  if(!row||TERMINAL.has(row.phase)||!Object.hasOwn(phaseLabels,phase))return
  if(phase==='running'&&!row.startedAt)row.startedAt=Date.now()
  if(meta.model)row.model=meta.model
  if(meta.host)row.host=meta.host
  row.phase=phase
  if(message!=null)row.message=String(message)
  if(TERMINAL.has(phase))row.finishedAt=Date.now()
}
export function endBatch(batch,{phase='skipped',message='未启动，批次已结束'}={}) {
  if(!batch)return
  for(const id of batch.order)if(taskActive(batch.records[id]))updateBatchTask(batch,id,phase,message)
  batch.running=false;batch.finishedAt=Date.now()
}
export function summarizeBatch(batch) {
  const counts={queued:0,preparing:0,running:0,saving:0,done:0,failed:0,skipped:0,total:0}
  for(const row of Object.values(batch?.records||{})){counts.total++;counts[row.phase]++}
  counts.active=counts.running+counts.saving
  counts.finished=counts.done+counts.failed+counts.skipped
  return counts
}
