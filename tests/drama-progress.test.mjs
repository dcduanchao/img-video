import test from 'node:test'
import assert from 'node:assert/strict'
import {beginBatch,getBatch,forgetBatch,updateBatchTask,endBatch,batchRecord,taskActive,summarizeBatch} from '../src/lib/dramaBatch.js'

test('批量任务初始排队，只有获取模型/实例槽位后进入执行中，终态不被迟到通知覆盖',()=>{
  const batch=beginBatch('p','e','asset',[{id:'1',label:'角色A',model:'GPT-Image'},{id:'2',label:'角色B'}])
  assert.equal(summarizeBatch(batch).queued,2)
  updateBatchTask(batch,'1','preparing','探测在线实例')
  updateBatchTask(batch,'2','queued','排队等待槽位')
  assert.equal(summarizeBatch(batch).active,0)
  updateBatchTask(batch,'1','running','开始生图',{host:'GPU0',model:'Qwen'})
  assert.equal(summarizeBatch(batch).active,1)
  assert.equal(batchRecord(batch,'1').host,'GPU0')
  updateBatchTask(batch,'1','saving','下载图片')
  updateBatchTask(batch,'1','done','图片保存成功')
  updateBatchTask(batch,'1','running','迟到进度')
  assert.equal(batchRecord(batch,'1').phase,'done')
  assert.equal(taskActive(batchRecord(batch,'1')),false)
  endBatch(batch,{phase:'skipped',message:'批次结束'})
  assert.equal(summarizeBatch(batch).finished,2)
  assert.equal(batchRecord(batch,'2').phase,'skipped')
  assert.equal(batch.running,false)
})

test('批次按项目、剧集、阶段区分，避免重复提交并支持组件重新进入',()=>{
  const a=beginBatch('p2','e1','asset',[{id:'a'}])
  assert.equal(getBatch('p2','e2','asset'),a)
  assert.equal(beginBatch('p2','e2','asset',[{id:'a'}]),null)
  const video=beginBatch('p2','e1','video',[{id:'s'}])
  const frame=beginBatch('p2','e1','keyframe',[{id:'s'}])
  assert.notEqual(video,frame)
  assert.equal(getBatch('p2','e2','video'),null)
  endBatch(video,{phase:'failed',message:'选定 GPU 离线'})
  assert.equal(batchRecord(video,'s').message,'选定 GPU 离线')
  assert.equal(summarizeBatch(video).failed,1)
  endBatch(a);endBatch(frame)
})


test('清空只移除本集已结束的视频和首帧批次，运行中批次不删除',()=>{
  const first=beginBatch('clear-batches','e1','video',[{id:'a'}])
  const second=beginBatch('clear-batches','e2','video',[{id:'b'}])
  assert.equal(forgetBatch('clear-batches','e1','video'),false)
  endBatch(first)
  assert.equal(forgetBatch('clear-batches','e1','video'),true)
  assert.equal(getBatch('clear-batches','e1','video'),null)
  assert.equal(getBatch('clear-batches','e2','video'),second)
  endBatch(second)
})
