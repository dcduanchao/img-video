import test from 'node:test'
import assert from 'node:assert/strict'
import {waitForTask} from '../src/lib/taskClient.js'
test('任务已被清空时 404 终止轮询，不再无限等待',async t=>{
  const f=t.mock.method(globalThis,'fetch',async()=>Response.json({error:'任务不存在'},{status:404}))
  await assert.rejects(waitForTask('deleted'),e=>e.cancelled&&/清空/.test(e.message))
  assert.equal(f.mock.callCount(),1)
})
