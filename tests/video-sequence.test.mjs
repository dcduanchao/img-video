import test from 'node:test'
import assert from 'node:assert/strict'
import {needsSequentialVideo,executeVideoQueue} from '../src/lib/dramaVideoQueue.js'
import {requireDriveFrame} from '../src/lib/dramaRunner.js'

test('有接戏/首尾帧任务时强制顺序，关闭接戏的独立镜头才可并发',()=>{
  const shots=[{driveMode:'reference'},{driveMode:'reference'}]
  assert.equal(needsSequentialVideo({shots}),true)
  assert.equal(needsSequentialVideo({shots,autoChainSameScene:false}),false)
  for(const s of [{driveMode:'prev_frame'},{targetFrame:{src:'next.png'}},{frameOnly:true}]){
    assert.equal(needsSequentialVideo({shots:[...shots,s],autoChainSameScene:false}),true)
  }
})
test('即使配置 8 路并发，接戏视频必须等待上一条保存完尾帧，失败停止后续',async()=>{
  const order=[],skipped=[]
  const items=[1,2,3,4]
  await executeVideoQueue(items,{serial:true,parallelism:8,run:async i=>{
    order.push('start'+i)
    await new Promise(r=>setTimeout(r,5))
    order.push('tail'+i)
    return i!==2
  },onSkip:i=>skipped.push(i)})
  assert.deepEqual(order,['start1','tail1','start2','tail2'])
  assert.deepEqual(skipped,[3,4])
})
test('独立镜头可以并发，某个失败不停止独立任务；停止后不会提交新镜头',async()=>{
  const order=[],submitted=[]
  let active=0,peak=0
  await executeVideoQueue([1,2,3,4],{serial:false,parallelism:3,run:async i=>{
    active++;peak=Math.max(peak,active);submitted.push(i)
    await new Promise(r=>setTimeout(r,5));active--;return i!==2
  }})
  assert.equal(peak,3);assert.equal(submitted.length,4)
  let halted=false
  await executeVideoQueue([1,2,3],{serial:true,parallelism:8,stopReason:()=>halted?'停止':'',run:async i=>{order.push(i);halted=true;return true}})
  assert.deepEqual(order,[1])
})
test('旧尾帧无对应视频或服装已变更不得用作接戏输入',()=>{
  const shot={driveMode:'prev_frame'}
  assert.throws(()=>requireDriveFrame(shot,{lastFrameUrl:'old.png'}))
  assert.throws(()=>requireDriveFrame(shot,{videoUrl:'old.mp4',lastFrameUrl:'old.png',wardrobeVideoStale:true}))
  assert.doesNotThrow(()=>requireDriveFrame(shot,{videoUrl:'old.mp4',lastFrameUrl:'old.png'}))
})
