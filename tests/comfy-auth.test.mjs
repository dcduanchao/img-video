import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createDatabase} from '../server/db.mjs'
import {prepareComfyUpstream, authHeadersForNode} from '../server/comfyAuth.mjs'
import {normalizeComfyEndpointAuth, parseComfyEndpoints} from '../server/comfyEndpoints.mjs'

test('认证按地址及路径配置，显式 none 禁用旧全局认证，不泄漏到其他服务', () => {
  const config = {apiUrls: ['local | http://localhost:8188', 'outer | https://example.test', 'inner | https://example.test/comfy', 'other | https://other.test'],
    endpointAuth: [
      {url:'http://localhost:8188',mode:'none'},
      {url:'https://example.test',mode:'basic',username:'u',password:'p'},
      {url:'https://example.test/comfy',mode:'bearer',token:'Bearer wk-test'},
      {url:'https://other.test',mode:'headers',headers:'Modal-Key: wk-test\nModal-Secret: ws-test'},
    ]}
  const get = url => prepareComfyUpstream(url, {}, config, 'Basic legacy')
  assert.equal(get('http://localhost:8188/system_stats').headers.get('authorization'), null)
  assert.equal(get('https://example.test/prompt').headers.get('authorization'), 'Basic dTpw')
  assert.equal(get('https://example.test/comfy/history/123').headers.get('authorization'), 'Bearer wk-test')
  assert.equal(get('https://example.test/comfy/v1/images').headers.get('authorization'), null)
  assert.equal(get('https://unknown.test/view').headers.get('authorization'), null)
  assert.equal(get('https://other.test/view').headers.get('Modal-Key'), 'wk-test')
  assert.equal(get('https://other.test/view').headers.get('Modal-Secret'), 'ws-test')
  assert.equal(get('https://other.test/view').redirect, 'error')
  assert.equal(get('https://other.test:8443/view').headers.get('Modal-Key'), null)
  assert.equal(get('https://other.test.evil.test/view').headers.get('Modal-Key'), null)
  assert.equal(get('https://example.test/comfy-evil/view').headers.get('authorization'), null)
  assert.throws(()=>authHeadersForNode({mode:'headers',headers:'Host: sneaky.test'}), /不允许/)
  assert.throws(()=>authHeadersForNode({mode:'headers',headers:'Authorization: x\nauthorization: y'}), /重复/)
  assert.throws(()=>authHeadersForNode({mode:'bearer',token:'  '}), /Token/)
  assert.equal(prepareComfyUpstream('https://example.test/system_stats',{}, {apiUrl:'https://example.test'}, 'Basic legacy').headers.get('authorization'),'Basic legacy')
  assert.equal(prepareComfyUpstream('https://a:b@example.test/system_stats',{}, {apiUrl:'https://a:b@example.test'}).headers.get('authorization'),'Basic YTpi')
})

test('旧节点保留兼容配置、改名重排不串用认证，删除节点后不保留凭据', () => {
  const a='https://a.test', b='https://b.test'
  const config={apiUrls:['A | '+a,'B | '+b],endpointAuth:[{url:b,mode:'bearer',token:'b-token'}]}
  const rows=normalizeComfyEndpointAuth(config)
  assert.equal(rows[0].mode,'legacy')
  assert.equal(rows[1].token,'b-token')
  const edited=parseComfyEndpoints({apiUrls:['New B | '+b,'New A | '+a]})
  const next=normalizeComfyEndpointAuth(config,edited)
  assert.equal(next[0].token,'b-token');assert.equal(next[1].token,'')
  assert.equal(normalizeComfyEndpointAuth(config,[edited[1]]).length,1)
})

test('实际 HTTP 代理：节点健康检查、上传、生成、轮询、下载分别携带各节点认证',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'comfy-auth-http-'))
  const requests=[]
  const upstream=http.createServer((req,res)=>{
    requests.push({url:req.url,method:req.method,headers:req.headers})
    req.resume()
    req.on('end',()=>{
      if(req.url==='/custom/queue'){res.writeHead(302,{Location:'/outside/view'});res.end();return}
      if(req.url.includes('/view')){res.writeHead(200,{'Content-Type':'image/png'});res.end('mock-image');return}
      res.writeHead(200,{'Content-Type':'application/json'})
      res.end(JSON.stringify({system:{comfyui_version:'mock'},devices:[],prompt_id:'job',name:'a.png'}))
    })
  }).listen(0,'127.0.0.1');await once(upstream,'listening')
  const origin='http://127.0.0.1:'+upstream.address().port
  const reserve=http.createServer().listen(0,'127.0.0.1');await once(reserve,'listening')
  const port=reserve.address().port;await new Promise(r=>reserve.close(r))
  const dbPath=path.join(dir,'test.db'),db=createDatabase(dbPath,dir)
  const conf={apiUrls:['local | '+origin+'/none','basic | '+origin+'/basic','bearer | '+origin+'/bearer','custom | '+origin+'/custom'],
    endpointAuth:[{url:origin+'/none',mode:'none'},{url:origin+'/basic',mode:'basic',username:'node1',password:'secret1'},{url:origin+'/bearer',mode:'bearer',token:'wk-example'},{url:origin+'/custom',mode:'headers',headers:'Modal-Key: wk-example\nModal-Secret: ws-example'}]}
  db.setKv('settings',{comfyui:conf});db.close()
  const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,HOST:'127.0.0.1',PORT:String(port),STORAGE_DIR:dir,DB_PATH:dbPath,SKILLS_DIR:path.resolve('skills'),ACCESS_TOKEN:'',COMFYUI_BASIC_AUTH:'true',COMFYUI_AUTH_USER:'legacy',COMFYUI_AUTH_PASS:'legacy'},stdio:['ignore','pipe','pipe']})
  let log='';child.stdout.on('data',s=>log+=s);child.stderr.on('data',s=>log+=s)
  t.after(async()=>{child.kill();await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,1000))]);upstream.closeAllConnections();upstream.close();fs.rmSync(dir,{recursive:true,force:true})})
  const base='http://127.0.0.1:'+port
  let ok=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok){ok=true;break}}catch{};await new Promise(r=>setTimeout(r,30))}
  assert.ok(ok,log)
  const call=(url,method='GET',extra={})=>fetch(base+'/api/proxy',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:origin+url,method,...extra})})
  for(const endpoint of ['none','basic','bearer','custom']){
    assert.equal((await (await call('/'+endpoint+'/system_stats')).json()).ok,true)
    assert.equal((await (await call('/'+endpoint+'/object_info/LoadImage')).json()).ok,true)
    assert.equal((await (await call('/'+endpoint+'/upload/image','POST',{headers:{'Content-Type':'multipart/form-data; boundary=test'},body:'mock'})).json()).ok,true)
    assert.equal((await (await call('/'+endpoint+'/prompt','POST',{body:{prompt:{}}})).json()).ok,true)
    assert.equal((await (await call('/'+endpoint+'/history/job')).json()).ok,true)
    const img=await fetch(base+'/api/download?comfy=1&url='+encodeURIComponent(origin+'/'+endpoint+'/view?filename=x'))
    assert.equal(img.status,200);assert.equal(await img.text(),'mock-image')
  }
  assert.equal((await call('/custom/queue')).status,502)
  assert.equal((await call('/outside/view')).status,200)
  for(const r of requests){
    if(r.url.startsWith('/basic/')) assert.equal(r.headers.authorization,'Basic '+Buffer.from('node1:secret1').toString('base64'))
    else if(r.url.startsWith('/bearer/')) assert.equal(r.headers.authorization,'Bearer wk-example')
    else assert.equal(r.headers.authorization,undefined)
    if(r.url.startsWith('/custom/')){
      assert.equal(r.headers['modal-key'],'wk-example');assert.equal(r.headers['modal-secret'],'ws-example')
    }else{
      assert.equal(r.headers['modal-key'],undefined);assert.equal(r.headers['modal-secret'],undefined)
    }
  }
  assert.equal(requests.filter(r=>r.url==='/outside/view').length,1,'redirect did not reach unrelated endpoint')
  conf.endpointAuth.find(a=>a.mode==='bearer').token='new-token'
  const saved=await fetch(base+'/api/state/kv/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({value:{comfyui:conf}})})
  assert.equal(saved.status,200)
  await call('/bearer/system_stats')
  assert.equal(requests.at(-1).headers.authorization,'Bearer new-token')
})
