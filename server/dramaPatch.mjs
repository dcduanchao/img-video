// Stable ID based, optimistic per-field changes. No full-project overwrite when
// browser and worker edit different episodes, assets or shots concurrently.
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k)
const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x))
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const entities=x=>Array.isArray(x)&&x.every(v=>plain(v)&&typeof v.id==='string'&&v.id)
export function diffDrama(before,after,path=[],out=[]) {
  if(eq(before,after))return out
  if(plain(before)&&plain(after)){
    for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
      if(key==='updatedAt')continue
      diffDrama(before[key],after[key],[...path,key],out)
    }
  } else if(entities(before)&&entities(after)&&(before.length||after.length)){
    const prev=new Map(before.map(x=>[x.id,x])),next=new Map(after.map(x=>[x.id,x]))
    for(const id of new Set([...prev.keys(),...next.keys()])) diffDrama(prev.get(id),next.get(id),[...path,{id}],out)
    const order=after.map(x=>x.id), original=before.map(x=>x.id)
    if(!eq(order,original))out.push({path,order,oldOrder:original})
  } else {
    out.push({path,had:before!==undefined,old:clone(before),has:after!==undefined,value:clone(after)})
  }
  return out
}
function locate(root,path) {
  let parent=null,key=null,current=root
  for(const segment of path){
    parent=current
    if(typeof segment==='object'){
      if(!Array.isArray(parent)||!segment?.id)throw Error('项目结构已改变，请刷新后重试')
      key=parent.findIndex(x=>x?.id===segment.id);current=key<0?undefined:parent[key]
    }else{
      if(!plain(parent)||['__proto__','constructor','prototype'].includes(segment))throw Error('无效项目修改路径')
      key=segment;current=own(parent,key)?parent[key]:undefined
    }
  }
  return {parent,key,current}
}
export function applyDramaPatch(original,operations) {
  const root=clone(original)
  for(const op of operations){
    if(!Array.isArray(op.path)||!op.path.length||op.path.length>14||op.path[0]==='id')throw Error('无效项目修改')
    const {parent,key,current}=locate(root,op.path)
    if(op.order){
      if(!Array.isArray(current)||!Array.isArray(op.order)||new Set(op.order).size!==op.order.length)throw Error('无效项目顺序')
      const mapped=new Map(current.map(x=>[x.id,x])), reordered=op.order.map(id=>mapped.get(id)).filter(Boolean)
      const ids=new Set(op.order)
      reordered.push(...current.filter(x=>!ids.has(x.id)))
      parent[key]=reordered;continue
    }
    const desired=op.has?op.value:undefined
    if(eq(current,desired))continue
    if((current!==undefined)!==Boolean(op.had)||!eq(current,op.old))throw Error('项目内容已在后台或另一页面更新，请刷新后重试')
    if(Array.isArray(parent)){
      if(key===-1){if(op.has)parent.push(clone(op.value))}
      else if(op.has)parent[key]=clone(op.value)
      else parent.splice(key,1)
    }else if(op.has)parent[key]=clone(op.value)
    else delete parent[key]
  }
  root.updatedAt=new Date().toISOString()
  return root
}
