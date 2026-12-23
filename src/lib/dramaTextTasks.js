import { reactive } from 'vue'

// The captured record belongs to the original project/episode, not whichever
// project is selected when an asynchronous callback finishes.
const records=reactive(new Map())
export function textTaskScope(projectId,episodeId,kind){
  return JSON.stringify([projectId||'',['asset.extract','asset.clear'].includes(kind)?'':episodeId||'',kind])
}
export function textTaskState(projectId,episodeId,kind){
  const key=textTaskScope(projectId,episodeId,kind)
  if(!records.has(key))records.set(key,{running:false,progress:'',id:'',resumable:null})
  return records.get(key)
}
export function finishTextTask(record){record.running=false;record.progress='';record.id=''}
