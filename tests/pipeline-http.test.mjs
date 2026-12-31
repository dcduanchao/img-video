import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'
import {createDatabase} from '../server/db.mjs'

test('真实 HTTP 后台拆镜/SSE/结果接口：无原文重复传输，增量修改不覆盖后台结果',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pipeline-http-'))
 const provider=http.createServer((req,res)=>{
   req.resume();req.on('end',()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({clips:[{clipId:1,duration:5,shots:[{sceneName:'客栈',description:'人物走入',videoPrompt:'人物走入',duration:5}]}]})}}]}))})
 }).listen(0,'127.0.0.1')
 await once(provider,'listening')
 const reserve=http.createServer().listen(0,'127.0.0.1');await once(reserve,'listening')
 const port=reserve.address().port;await new Promise(r=>reserve.close(r))
 const dbPath=path.join(dir,'test.db'),db=createDatabase(dbPath,dir)
 db.setKv('settings',{channels:[{id:'mock',apiUrl:`http://127.0.0.1:${provider.address().port}/v1`}]})
 db.upsertCollectionItem('dramas',{id:'drama',title:'测试',episodes:[{id:'ep1',title:'一',shots:[]},{id:'ep2',title:'二',shots:[]}],assets:[{id:'a',name:'旧角色',type:'character',assetId:'old-ref',looks:[{id:'oldlook',name:'旧服装'}]}]})
 db.upsertCollectionItem('dramas',{id:'other',title:'另一个项目',episodes:[],assets:[{id:'b',type:'prop',name:'保留道具'}]})
 db.close()
 const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,HOST:'127.0.0.1',PORT:String(port),STORAGE_DIR:dir,DB_PATH:dbPath,SKILLS_DIR:path.resolve('skills'),ACCESS_TOKEN:''},stdio:['ignore','pipe','pipe']})
 let log='';child.stdout.on('data',s=>{log+=s});child.stderr.on('data',s=>{log+=s})
 t.after(async()=>{child.kill();await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,1000))]);provider.closeAllConnections();provider.close();fs.rmSync(dir,{recursive:true,force:true})})
 const base='http://127.0.0.1:'+port
 let ok=false
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok){ok=true;break}}catch{};await new Promise(r=>setTimeout(r,50))}
 assert.ok(ok,log)
 const post=async(url,payload)=>(await fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}))
 const submitted=await post('/api/tasks',{projectId:'drama',kind:'storyboard.split',payload:{dramaId:'drama',episodeId:'ep1',projectId:'drama',channelId:'mock',model:'mock',scriptText:'第一场：客栈\n人物走入。',concurrency:1}})
 assert.equal(submitted.status,201);const {task}=await submitted.json()
 assert.equal(task.payload.scriptText,undefined)
 const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),5000)
 let found=false
 try{
   const sse=await fetch(base+'/api/tasks/stream?taskId='+task.id,{signal:ac.signal});assert.equal(sse.status,200)
   const reader=sse.body.getReader(),decoder=new TextDecoder()
   let buffer=''
   while(!found){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});assert.doesNotMatch(buffer,/scriptText|videoPrompt/);found=buffer.includes('"status":"done"')}
   await reader.cancel()
 }finally{clearTimeout(timer);ac.abort()}
 assert.ok(found,log)
 const done=await (await fetch(base+'/api/tasks/'+task.id+'?result=1')).json()
 assert.equal(done.task.result.shotCount,1)
 const parts=await (await fetch(base+'/api/tasks/'+task.id+'/parts')).json();assert.deepEqual(parts.keys,['0'])
 const part=await (await fetch(base+'/api/tasks/'+task.id+'/parts?key=0')).json();assert.equal(part.part[0].description,'人物走入')
 const res=await post('/api/state/collection/dramas/item',{id:'drama',patch:[{path:['episodes',{id:'ep2'},'title'],had:true,old:'二',has:true,value:'二修改'}]})
 assert.equal(res.status,200)
 const state=await (await fetch(base+'/api/state/collection/dramas')).json()
 const d=state.items.find(x=>x.id==='drama')
 assert.equal(d.episodes[0].shots.length,1);assert.equal(d.episodes[1].title,'二修改')
 assert.equal(d.assets.length,1)
 const edit=await post('/api/state/collection/dramas/item',{id:'drama',patch:[{path:['episodes',{id:'ep2'},'rewrittenScript'],had:false,has:true,value:'### 场次 1 · 客栈 · 日 · 内\n人物走入。'}]})
 assert.equal(edit.status,200,await edit.text())
 d.episodes[1].rewrittenScript='### 场次 1 · 客栈 · 日 · 内\n人物走入。'
 const cleared=await post('/api/dramas/drama/assets/clear',{})
 assert.equal(cleared.status,200);assert.equal((await cleared.json()).removed,1)
 const after=await (await fetch(base+'/api/state/collection/dramas')).json()
 assert.deepEqual(after.items.find(x=>x.id==='drama').assets,[])
 assert.deepEqual(after.items.find(x=>x.id==='drama').episodes,d.episodes)
 assert.equal(after.items.find(x=>x.id==='other').assets.length,1)
 assert.equal((await post('/api/dramas/missing/assets/clear',{})).status,404)
 const clearShots=await post('/api/dramas/drama/episodes/ep1/shots/clear',{})
 assert.equal(clearShots.status,200);assert.equal((await clearShots.json()).removed,1)
 const afterShots=await (await fetch(base+'/api/state/collection/dramas')).json()
 assert.deepEqual(afterShots.items.find(x=>x.id==='drama').episodes[0].shots,[])
 assert.deepEqual(afterShots.items.find(x=>x.id==='drama').episodes[1],d.episodes[1])
 assert.equal((await fetch(base+'/api/tasks/'+task.id)).status,404)
 assert.equal((await post('/api/tasks/'+task.id+'/retry',{})).status,404)
 assert.equal((await post('/api/dramas/drama/episodes/missing/shots/clear',{})).status,404)

})
