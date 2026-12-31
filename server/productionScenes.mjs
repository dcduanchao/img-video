// Shared, lossless scene projection for old Markdown scripts and new scene cards.
// The episode script remains canonical; no second editable copy can drift.
export const sceneHeading = /^\s*(?:#{1,6}\s*|\*\*)?(?:(?:第\s*)?[\d一二三四五六七八九十百零两]+\s*场(?:\s|[:：、.．·]|$)|场(?:次|景)?\s*[\d一二三四五六七八九十百零两]+(?:\s|[:：、.．·]|$)|Scene\s+\d+\b|\d+[-－]\d+\s|(?:INT|EXT)\.\s)/i

export function scriptScenes(script, episodeId='') {
  const scenes=[]
  let lines=[], heading=''
  function flush(){
    const scriptText=lines.join('\n').trim()
    if(!scriptText)return
    const index=scenes.length+1
    const title=heading.replace(/^\s*(?:#{1,6}\s*|\*\*)/,'').replace(/\*\*$/,'').trim() || '未标注场次'
    const fields=title.split(/\s*[·｜|]\s*/)
    const body=heading?lines.slice(1):lines
    const dialogue=[],actions=[],cast=[]
    for(const line of body.map(s=>s.trim()).filter(Boolean)){
      const participants=line.match(/^(?:\*\*)?(?:出场人物|人物|角色)[：:]\s*(.*)$/)
      if(participants){cast.push(...participants[1].split(/[、，,；;]/).map(x=>x.trim()).filter(Boolean));continue}
      const match=line.match(/^(?:\*\*)?([^：:\n]{1,40})[：:]\s*(?:\*\*)?[「“"『](.*)$/)
      if(match)dialogue.push({speaker:match[1].replace(/（.*?）|\(.*?\)/g,'').trim(),text:match[2].replace(/[」”"』]$/,'')})
      else actions.push(line)
    }
    scenes.push({id:episodeId+':scene:'+index,index,title,location:fields[1]||'',time:fields[2]||'',interior:fields[3]||'',cast:[...new Set([...cast,...dialogue.map(d=>d.speaker)])],dialogue,actions,scriptText})
  }
  for(const line of String(script||'').split('\n')){
    if(sceneHeading.test(line)){flush();lines=[];heading=line.trim()}
    lines.push(line)
  }
  flush()
  return scenes
}

export function replaceScene(script, index, replacement){
  const scenes=scriptScenes(script)
  if(!scenes[index-1])throw Error('场次不存在')
  let text=String(replacement||'').trim()
  if(scriptScenes(text).length!==1)throw Error('单场编辑必须保留一个完整场次')
  const originalHeading=scenes[index-1].scriptText.split('\n')[0]
  // 正文式编辑/模型输出没有标题时，保留原场次边界，避免被并入前一场。
  if(sceneHeading.test(originalHeading)&&!sceneHeading.test(text.split('\n')[0])){
    text=originalHeading+'\n'+text
  }
  scenes[index-1].scriptText=text
  const merged=scenes.map(s=>s.scriptText).join('\n\n')
  const parsed=scriptScenes(merged)
  if(parsed.length!==scenes.length||parsed.some((s,i)=>s.scriptText!==scenes[i].scriptText)){
    throw Error('单场编辑不能改变其他场次或场次边界')
  }
  return merged
}

export function assetDetails(x){
  const array=v=>Array.isArray(v)?v.map(String).filter(Boolean):v?[String(v)]:[]
  return {states:array(x.states),forbiddenStates:array(x.forbiddenStates),textPolicy:String(x.textPolicy||''),sizeAnchor:String(x.sizeAnchor||''),sources:Array.isArray(x.sources)?x.sources:[]}
}

// Non-security fingerprint for detecting stale derived storyboard results.
export function scriptRevision(text){
  let hash=2166136261
  const value=String(text||'').trim()
  for(let i=0;i<value.length;i++)hash=Math.imul(hash^value.charCodeAt(i),16777619)
  return value.length+':'+(hash>>>0).toString(16)
}
