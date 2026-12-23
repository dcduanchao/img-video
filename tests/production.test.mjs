import test from 'node:test'
import assert from 'node:assert/strict'
import { combineShots, snapshotLook, parseReview, routeWorkflow, resolveDramaRoute } from '../src/lib/dramaProduction.js'
import { prepareShotVideoPayload } from '../src/lib/dramaRunner.js'
import { waitForComfyImages, waitForComfyVideo, SAMPLE_QWEN_WORKFLOW } from '../src/lib/comfyui.js'
import { acquireComfyHost } from '../src/lib/concurrency.js'

const config = { enabled: true, apiUrls: ['http://gpu0:8188','http://gpu1:8189'], workflows: [
  ['Qwen', 'image', SAMPLE_QWEN_WORKFLOW],
  ['H3 Image', 'image', { 1: { class_type: 'MieTelaImageV2', inputs: {} } }],
  ['Ref2VA', 'video', { 1: { class_type: 'MieTelaRef2VAReferences', inputs: {} } }],
  ['FL2VA', 'video', { 1: { class_type: 'LoadImage', inputs: { image: 'sample' } },
    2: { class_type: 'MieTelaFL2VAReferences', inputs: { first_frame: ['1',0] } } }],
].map(([name,kind,graph]) => ({ name, kind, jsonText: JSON.stringify(graph) })) }
const project = { autoRoute: true, imageHost: config.apiUrls[1], videoHost: config.apiUrls[0] }
test('顶栏非 ComfyUI 模型绝不进入自动选流，ComfyUI 使用独立实例多选池', () => {
  const external = { channelId:'cloud-api', model:'gpt-image-2.6-flare' }
  const externalVideo = { channelId:'video-api', model:'seedance' }
  // 即使开启自动选流且本地 ComfyUI 关闭，也不应访问或校验 ComfyUI。
  assert.deepEqual(resolveDramaRoute(config, project, external, {count:0}),external)
  assert.deepEqual(resolveDramaRoute({enabled:false}, {autoRoute:true,imageHost:'old-gpu'}, external, {count:0}),external)
  assert.deepEqual(resolveDramaRoute({enabled:false}, {autoRoute:true}, externalVideo, {video:true,count:2}),externalVideo)
  assert.equal(resolveDramaRoute({enabled:false}, {autoRoute:true}, null, {}),null)
  const primary = {channelId:'__comfyui__::1',model:'Qwen'}
  assert.deepEqual(resolveDramaRoute({enabled:false}, {autoRoute:false,imageHosts:[config.apiUrls[1]]},primary,{}),{channelId:'__comfyui__',model:'Qwen',comfyHostUrls:[config.apiUrls[1]]})
  assert.deepEqual(resolveDramaRoute(config, {...project,imageHosts:config.apiUrls}, {channelId:'__comfyui__::0',model:'Qwen'},{}),{channelId:'__comfyui__',model:'Qwen',comfyHostUrls:config.apiUrls})
  assert.equal(resolveDramaRoute(config,project,{channelId:'__comfyui__',model:'Qwen'},{count:2}).model,'H3 Image')
})

test('按输入选择四种工作流并绑定双实例', () => {
  assert.deepEqual(routeWorkflow(config, project, {}), { channelId: '__comfyui__::1', model: 'Qwen' })
  assert.equal(routeWorkflow(config, project, { count: 2 }).model,'H3 Image')
  assert.equal(routeWorkflow(config, project, { video:true, count:2 }).model,'Ref2VA')
  assert.deepEqual(routeWorkflow(config, project, { video:true, first:true, last:true }),
    { channelId:'__comfyui__::0', model:'FL2VA' })
  assert.throws(() => routeWorkflow(config, { ...project, videoHost: 'missing' }, {video:true, count:1}))
  assert.equal(routeWorkflow(config, {}, {}), null)
})
test('两个实例可并行，同一实例额外工作排队', async () => {
  const a = await acquireComfyHost(config)
  const b = await acquireComfyHost(config)
  assert.notEqual(a.url, b.url)
  let wait = 0
  const next = acquireComfyHost(config, 1, () => wait++)
  assert.equal(wait,1)
  a.release()
  const c = await next
  assert.equal(c.url,a.url)
  b.release()
  c.release()
})
test('多镜头合并只占一段，可还原；已出片与超长拒绝合并', () => {
  const shots = [1,2].map(i => ({ id:i, clipId:1, videoPrompt:'动作'+i, duration:4, referenceImages:['图'+i] }))
  const group = combineShots(shots, 'g')
  assert.equal(group.duration,8)
  assert.match(group.videoPrompt, /00:04.000/)
  assert.deepEqual(group.parts, shots)
  assert.deepEqual(group.referenceImages,['图1','图2'])
  assert.throws(() => combineShots([shots[0], {...shots[1],videoUrl:'done'}]))
  assert.throws(() => combineShots([shots[0], {...shots[1],duration:12}]))
})
test('镜头锁定历史服装与设定表，不受当前服装影响', () => {
  const a = { id:'a', name:'甲', outfit:'外套', src:'coat', useSheet:true, sheet:{src:'sheet'} }
  a.looks = [snapshotLook(a,'冬')]
  Object.assign(a,{outfit:'短袖',src:'summer',useSheet:false})
  const p = prepareShotVideoPayload({shot:{characters:['甲'],looks:{a:'冬'}},assets:[a]})
  assert.equal(p.references[0].src,'sheet')
  assert.equal(p.linkedAssets[0].outfit,'外套')
  assert.equal(a.src,'summer')
})
test('质检仅使用当前片段，问题非空不能判定通过', () => {
  assert.equal(parseReview('{"results":[{"clipId":2,"pass":true,"issues":["换脸"]}]}',2).pass,false)
  assert.throws(() => parseReview('{"results":[]}',2))
})
test('断点恢复只查询原 history，不重新提交 prompt', async t => {
  const paths = []
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const { url } = JSON.parse(opts.body)
    paths.push(url)
    return Response.json({ok:true,body:JSON.stringify({p:{outputs:{1:{images:[{filename:'a.png'}],videos:[{filename:'v.mp4'}]}}}})})
  })
  const job = {base:'http://gpu0:8188',promptId:'p',seconds:8}
  const [images,video] = await Promise.all([waitForComfyImages(job),waitForComfyVideo(job)])
  assert.match(images[0].url,/a\.png/)
  assert.equal(video.duration,8)
  assert.deepEqual(paths, Array(2).fill(job.base+'/history/p'))
})

test('同负载优先复用最近执行该模型的实例，忙碌时仍会分流', async () => {
  const pinned = await acquireComfyHost({ apiUrl:config.apiUrls[1] },1,null,'H3')
  pinned.release()
  const warm = await acquireComfyHost(config,1,null,'H3')
  const other = await acquireComfyHost(config,1,null,'H3')
  assert.equal(warm.url,config.apiUrls[1])
  assert.equal(other.url,config.apiUrls[0])
  warm.release()
  other.release()
})

test('合并拒绝冲突服装和未恢复任务', () => {
  const s = { clipId: 3, duration: 4, videoPrompt: '起身', looks: { a:'夏装' } }
  assert.throws(() => combineShots([s, { ...s, looks:{ a:'冬装' } }]), /服装/)
  assert.throws(() => combineShots([s, { ...s, pendingJob:{promptId:'q'} }]), /待恢复/)
})
