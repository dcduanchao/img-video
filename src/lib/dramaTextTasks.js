import { reactive } from 'vue'

// The captured record belongs to the original project/episode, not whichever
// project is selected when an asynchronous callback finishes.
const records=reactive(new Map())
export function textTaskScope(projectId,episodeId,kind){
  return JSON.stringify([projectId||'',['asset.extract','asset.clear'].includes(kind)?'':episodeId||'',kind])
}
export function textTaskState(projectId,episodeId,kind){
  const key=textTaskScope(projectId,episodeId,kind)
  if(!records.has(key))records.set(key,{running:false,progress:'',id:'',resumable:null,parts:{},total:0,completed:0,previewTaskId:'',error:''})
  return records.get(key)
}
export function finishTextTask(record){record.running=false;record.progress='';record.id='';if(!record.error){record.parts={};record.previewTaskId='';record.pendingPreview=null;record.previewVersion=''}}

// Fetch completed keys only when progress changes, then each new result once.
// Out-of-order worker completions are sorted by index at display time.
export function updateTextTaskProgress(job,task){
  job.progress=task.progressMsg||'后台执行中…'
  job.total=task.progressTotal||0
  job.completed=task.progressCurrent||0
  if(job.previewTaskId!==task.id){job.previewTaskId=task.id;job.parts={};job.previewVersion='';job.error=''}
  // Rewrite text can become readable before its memory extraction finishes.
  const version=task.status+':'+task.progressCurrent+(task.kind==='scene.expand'&&task.progressMsg?.includes('正文已生成')?':body':'')
  job.pendingPreview={task,version}
  if(job.previewVersion===version||job.fetchingParts)return
  loadPreview(job)
}
async function loadPreview(job){
  const {task,version}=job.pendingPreview
  job.previewVersion=version;job.fetchingParts=true
  const id=task.id,url='/api/tasks/'+encodeURIComponent(id)+'/parts'
  try{
    const res=await fetch(url,{cache:'no-store'})
    if(!res.ok)throw Error('读取分块失败')
    const {keys}=await res.json()
    for(const key of keys||[]){
      if(job.previewTaskId!==id)return
      if(Object.hasOwn(job.parts,key))continue
      const r=await fetch(url+'?key='+encodeURIComponent(key),{cache:'no-store'})
      if(!r.ok)throw Error('读取分块失败')
      const {part}=await r.json()
      if(job.previewTaskId===id&&part!=null)job.parts[key]=part
    }
  }catch{if(job.previewTaskId===id)job.previewVersion=''}
  finally{
    job.fetchingParts=false
    if(job.pendingPreview&&(job.pendingPreview.task.id!==id||job.pendingPreview.version!==version))loadPreview(job)
  }
}
