import test from 'node:test'
import assert from 'node:assert/strict'
import { splitStoryboardScript, runDramaBreakStoryboards } from '../src/lib/dramaRunner.js'
import { preferredDramaVideo } from '../src/lib/dramaProduction.js'
import { uploadComfyImage, requestComfyVideo, validateImageBindings } from '../src/lib/comfyui.js'

const channel = { apiUrl: 'http://mock/v1', apiKey: 'fixture' }
const response = (body, status = 200) => Response.json({ ok: status < 400, status, body: JSON.stringify(body) })
const chatReply = (title, finish_reason = 'stop') => response({ choices: [{
  finish_reason, message: { content: JSON.stringify({ clips: [{ clipId: 1, duration: 5, shots: [{ title, sceneName: '屋内', videoPrompt: title, duration: 5 }] }] }) },
}] })
const script = Array.from({ length: 24 }, (_, i) => `第${i + 1}场：场景${i + 1}\n角色对话与动作。`).join('\n')

test('24场完整有序地自动分12块，不漏场；无场次长稿也分块', () => {
  const chunks = splitStoryboardScript(script)
  assert.equal(chunks.length, 12)
  assert.equal(splitStoryboardScript('剧本标题\n' + script).length, 12)
  assert.equal(chunks.join('\n'), script)
  assert.ok(chunks.every(c => (c.match(/第\d+场/g) || []).length === 2))
  const long = '长镜头测试。'.repeat(1200)
  const parts = splitStoryboardScript(long)
  assert.ok(parts.length > 1)
  assert.ok(parts.every(p => p.length <= 2600))
  assert.equal(parts.join(''), long)
})

test('仅失败的块重试，重新编号 clipId，保留前一块衔接信息', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const { body } = JSON.parse(opts.body)
    const msg = JSON.parse(body).messages[1].content
    const current = msg.split('\n\n').at(-1)
    calls.push({ current, msg })
    if (calls.length === 2) return response({ error: { message: 'temporary error' } }, 503)
    return chatReply('镜头 1')
  })
  const progress = []
  const result = await runDramaBreakStoryboards({ channel, model: 'mock', scriptText: script, onProgress: x => progress.push(x) })
  assert.equal(result.length, 12)
  assert.equal(calls.length, 13)
  const retried = calls.filter(c => c.current === calls[1].current)
  assert.equal(retried.length, 2)
  assert.equal(new Set(calls.map(c=>c.current)).size, 12)
  assert.match(retried[1].msg, /上一块剧本结尾/)
  assert.deepEqual(result.map(x => x.clipId), Array.from({ length: 12 }, (_, i) => i + 1))
  assert.equal(result.at(-1).title, '镜头 12')
  assert.match(progress.at(-1), /12 镜/)
})

test('finish_reason=length 即使 JSON 可解析也不接受，缩小失败块', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => chatReply('测试镜头', ++calls === 1 ? 'length' : 'stop'))
  const text = '第一行长稿。'.repeat(80)
  const result = await runDramaBreakStoryboards({ channel, model: 'mock', scriptText: text })
  assert.ok(calls >= 3)
  assert.ok(result.length >= 2)
  assert.equal(result[0].clipId, 1)
})

test('新短剧采用启用的单镜 Ref2VA，不改变绑定主机、不选多段', () => {
  const make = (name, nodes, enabled = true) => ({
    name, enabled, jsonText: JSON.stringify(Object.fromEntries(nodes.map((class_type, i) => [String(i), { class_type, inputs: {} }]))),
  })
  const fallback = { channelId: '__comfyui__::1', model: 'FL' }
  const wfs = [make('disabled', ['MieTelaRef2VASamplerV2'], false),
    make('pins', ['MieTelaRef2VASamplerV2', 'MieTelaRef2VASamplerV2', 'MieTelaRef2VATailPins']),
    make('single', ['MieTelaRef2VASamplerV2'])]
  assert.deepEqual(preferredDramaVideo(wfs, fallback), { ...fallback, model: 'single' })
  assert.deepEqual(preferredDramaVideo(wfs.slice(0, 2), fallback), fallback)
})

const graph = {
  1: {class_type: 'LoadImage', inputs: {image: ''}},
  2: {class_type: 'MieTelaRef2VAReferences', inputs: {'reference_images.ref_image_0': ['1', 0]}},
  3: {class_type: 'MieTelaRef2VASamplerV2', inputs: {prompt: 'test', references: ['2', 0]}},
}

test('空 LoadImage 拦截在上传和 /prompt 之前；绑定参考图后验证可通过', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network action') })
  await assert.rejects(requestComfyVideo({apiUrl: 'http://gpu0'}, {jsonText: JSON.stringify(graph)}, 'test'), /未绑定有效图片/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.doesNotThrow(() => validateImageBindings(graph, {}, {references: [{}]}, true))
  assert.doesNotThrow(() => validateImageBindings({1: {class_type: 'MieTelaFL2VAReferences', inputs: {}}}, {}, {}, true))
})
test('上传遇 502/503 退避重试成功，永久 401 不重试', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const payload = JSON.parse(opts.body)
    calls.push(atob(payload.bodyBase64).match(/filename="([^"]+)"/)?.[1])
    if (calls.length <= 2) return response({}, calls.length === 1 ? 502 : 503)
    if (calls.length === 3) return response({name:'valid.png', subfolder:'test'})
    return response({}, 401)
  })
  const ref = { blob: new Blob(['image'], {type:'image/png'}), name:'x.png' }
  assert.equal(await uploadComfyImage('http://gpu0', ref), 'test/valid.png')
  assert.equal(new Set(calls).size, 1)
  await assert.rejects(uploadComfyImage('http://gpu1', ref), /gpu1.*401/)
  assert.equal(calls.length, 4)
})
