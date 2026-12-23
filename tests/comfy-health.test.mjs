import test from 'node:test'
import assert from 'node:assert/strict'
import { acquireLiveComfyHost, getConcurrencySnapshot, selectComfyPoolConfig, acquireModelLane, modelConcurrencyLimit } from '../src/lib/concurrency.js'

const stats = { system: { comfyui_version: 'mock' }, devices: [{ name: 'mock GPU' }] }
function response(status, body) {
  return Response.json({ status, ok: status === 200, body: JSON.stringify(body) })
}

test('GPU1 未启动：只使用在线 GPU0，排队不向离线实例提交任务，恢复后重新加入', async t => {
  const gpu0 = 'http://healthy-test-gpu0:8188'
  const gpu1 = 'http://healthy-test-gpu1:8188'
  const config = { apiUrls: [gpu0, gpu1] }
  let gpu1Online = false
  let now = 100_000
  t.mock.method(Date, 'now', () => now)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const req = JSON.parse(opts.body)
    calls.push(req)
    assert.match(req.url, /\/system_stats$/)
    assert.equal(req.method, 'GET')
    assert.ok(req.timeoutMs <= 4000)
    return req.url.startsWith(gpu0) || gpu1Online
      ? response(200, stats) : response(502, {error: 'offline'})
  })
  const first = await acquireLiveComfyHost(config, 1)
  assert.equal(first.url, gpu0)
  const secondPromise = acquireLiveComfyHost(config, 1)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(getConcurrencySnapshot().comfyWaiting, 1)
  assert.equal(getConcurrencySnapshot().comfy[gpu1], undefined)
  assert.equal(calls.length, 2, '重复请求共享健康检查结果')
  // 先让 GPU1 健康缓存失效，并将第二个实例启动。
  now += 11_000
  gpu1Online = true
  // 新请求触发排队检查，先前等待的任务应优先在 GPU1 上获槽。
  const thirdPromise = acquireLiveComfyHost(config, 1)
  const second = await secondPromise
  assert.equal(second.url, gpu1)
  first.release()
  const third = await thirdPromise
  assert.equal(third.url, gpu0)
  second.release()
  third.release()
  assert.equal(getConcurrencySnapshot().comfyWaiting, 0)
})
test('两个实例均离线，立即提示，不无限排队；显式选定离线 GPU 时不改绑', async t => {
  const online = 'http://pinned-test-gpu0:8188'
  const offline = 'http://pinned-test-gpu1:8188'
  const other = 'http://pinned-test-gpu2:8188'
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const {url} = JSON.parse(opts.body)
    calls.push(url)
    return url.startsWith(online) ? response(200, stats) : response(502, {})
  })
  await assert.rejects(acquireLiveComfyHost({ apiUrls: [offline, other] }), /没有在线/)
  await assert.rejects(acquireLiveComfyHost({ apiUrls: [offline] }), /pinned-test-gpu1/)
  assert.ok(calls.every(u => !u.startsWith(online)))
  assert.equal(getConcurrencySnapshot().comfyWaiting, 0)
})
test('代理返回 200 但不是有效 ComfyUI system_stats，不能判定在线', async t => {
  const a = 'http://fake-health-html:8188'
  const b = 'http://fake-health-real:8188'
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const {url} = JSON.parse(opts.body)
    return response(200, url.startsWith(a) ? {message: '登录页面'} : stats)
  })
  const slot = await acquireLiveComfyHost({apiUrls:[a,b]})
  assert.equal(slot.url,b)
  slot.release()
})

test('选一台只检查选定实例；选两台在线则两个槽位并行',async t=>{
  const gpu0='http://select-test-gpu0:8188',gpu1='http://select-test-gpu1:8188'
  const cfg={apiUrls:['GPU0 | '+gpu0,'GPU1 | '+gpu1]},calls=[]
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const {url}=JSON.parse(opts.body);calls.push(url);return response(200,stats)
  })
  const one=selectComfyPoolConfig(cfg,[gpu1])
  const a=await acquireLiveComfyHost(one,1)
  assert.equal(a.url,gpu1);assert.equal(a.selectedCount,1)
  assert.ok(calls.every(url=>url.startsWith(gpu1)))
  const second=acquireLiveComfyHost(one,1)
  await new Promise(r=>setTimeout(r,5))
  assert.equal(getConcurrencySnapshot().comfy[gpu0],undefined)
  a.release();(await second).release()
  const both=selectComfyPoolConfig(cfg,[gpu0,gpu1])
  const leases=await Promise.all([acquireLiveComfyHost(both,1),acquireLiveComfyHost(both,1)])
  assert.deepEqual(new Set(leases.map(x=>x.url)),new Set([gpu0,gpu1]))
  leases.forEach(x=>x.release())
  assert.throws(()=>selectComfyPoolConfig(cfg,['http://removed:8188']),/已移除/)
})

test('在线但缺少工作流节点的实例不接任务，健康且兼容的实例独占渲染槽位',async t=>{
  const a='http://node-test-gpu0:8188',b='http://node-test-gpu1:8188',c='http://node-test-down:8188'
  const cfg={apiUrls:[a,b,c]},calls=[]
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const {url}=JSON.parse(opts.body);calls.push(url)
    if(url.endsWith('/system_stats'))return url.startsWith(c)?response(502,{}):response(200,stats)
    const type=decodeURIComponent(url.split('/').at(-1))
    return response(200,url.startsWith(b)&&type==='MieTelaRef2VASamplerV2'?{}:{[type]:{input:{}}})
  })
  const nodes=['LoadImage','MieTelaRef2VASamplerV2']
  const first=await acquireLiveComfyHost(cfg,1,null,'Ref2VA',nodes)
  assert.equal(first.url,a);assert.equal(first.onlineCount,2);assert.equal(first.compatibleCount,1)
  const second=acquireLiveComfyHost(cfg,1,null,'Ref2VA',nodes)
  await new Promise(r=>setTimeout(r,5))
  assert.equal(getConcurrencySnapshot().comfy[b],undefined)
  assert.ok(!calls.some(url=>url.startsWith(c)&&url.includes('/object_info/')))
  assert.equal(calls.filter(url=>url.includes('/object_info/')).length,4)
  first.release();(await second).release()
  await assert.rejects(acquireLiveComfyHost({apiUrls:[b]},1,null,'Ref2VA',nodes),/MieTelaRef2VASamplerV2/)
})

test('渠道共享并发与模型独立并发同时约束，不因图片视频分开而突破渠道上限',async()=>{
  const c={id:'model-cap-test',maxConcurrent:2,modelLimits:{image:{maxConcurrent:1},video:{maxConcurrent:2}}}
  const img=await acquireModelLane(c,'image')
  let image2Ready=false
  const img2=acquireModelLane(c,'image').then(r=>{image2Ready=true;return r})
  const vid=await acquireModelLane(c,'video')
  let video2Ready=false
  const vid2=acquireModelLane(c,'video').then(r=>{video2Ready=true;return r})
  await Promise.resolve()
  assert.equal(image2Ready,false);assert.equal(video2Ready,false)
  img();(await img2)()
  const videoRelease=await vid2
  vid();videoRelease()
  assert.equal(modelConcurrencyLimit(c,'image'),1)
  assert.equal(modelConcurrencyLimit(c,'video'),2)
})
