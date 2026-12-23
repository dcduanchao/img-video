import test from 'node:test'
import assert from 'node:assert/strict'
import { acquireLiveComfyHost, getConcurrencySnapshot } from '../src/lib/concurrency.js'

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
