import { runBounded } from './concurrency.js'

// Tail/first-last-frame workflows must not jump across the timeline. Even
// if there are multiple healthy GPUs, they cannot override this dependency.
export function needsSequentialVideo(episode){
  return Boolean(episode&&(episode.autoChainSameScene!==false||
    (episode.shots||[]).some(s=>!s.videoUrl&&(s.driveMode==='prev_frame'||s.targetFrame||s.frameOnly))))
}
export async function executeVideoQueue(pending,{serial,parallelism,run,stopReason=()=>'',onSkip=()=>{}}){
  if(serial){
    for(let i=0;i<pending.length;i++){
      const reason=stopReason()
      if(reason){for(const x of pending.slice(i))onSkip(x,reason);return}
      if(!await run(pending[i])){
        for(const x of pending.slice(i+1))onSkip(x,'前一镜未完成，顺序接戏暂停')
        return
      }
    }
    return
  }
  await runBounded(pending,parallelism,async item=>{
    const reason=stopReason()
    if(reason)onSkip(item,reason)
    else await run(item)
  })
}
