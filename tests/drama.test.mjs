import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizeStoryboard, normalizeAssets, prepareShotVideoPayload, sameSceneContinuation,
  checkShotReferences, requireDriveFrame } from '../src/lib/dramaRunner.js'
import { findSkill } from '../src/lib/dramaSkills.js'
import { validateImageBindings, autoDetectMapping, SAMPLE_QWEN_WORKFLOW, buildComfyPrompt } from '../src/lib/comfyui.js'

test('内置 Skill 样例能拆镜，保留片段属性，兼容旧格式', () => {
  const md = readFileSync('skills/drama-storyboard-breaker/SKILL.md', 'utf8')
  const sample = JSON.parse(md.match(/\x60{3}json([\s\S]*?)\x60{3}/)[1])
  const [s] = normalizeStoryboard(sample)
  assert.equal(s.clipId, 1)
  assert.equal(s.clipDuration, 10)
  assert.equal(s.startAt, '00:00.000')
  assert.deepEqual(s.referenceImages, sample.clips[0].referenceImages)
  assert.equal(normalizeStoryboard([s])[0].title, s.title)
  assert.equal(normalizeStoryboard({ shots: [s] })[0].title, s.title)
  assert.throws(() => normalizeStoryboard({ clips: [sample.clips[0], {}] }))
})

test('改写阶段不调用视频 Skill', () => {
  const skills = [{ id: 'h3', stage: 'video_prompt' }, { id: 'script', stage: 'rewrite' }]
  assert.equal(findSkill(skills, 'h3', 'rewrite').id, 'script')
})

test('保留服装音色，跨集复用角色编号并防止冲突', () => {
  const [a, b] = normalizeAssets({ characters: [
    { name: '甲', subjectNo: 2, outfit: '白衣', voice: '低沉' },
    { name: '乙', subjectNo: 1 },
  ] }, [{ type: 'character', name: '甲', subjectNo: 1 }])
  assert.equal(a.outfit, '白衣')
  assert.equal(a.voice, '低沉')
  assert.equal(a.subjectNo, 1)
  assert.equal(b.subjectNo, 2)
})

const assets = [{ name: '咖啡厅', id: 1, src: 'scene' }, { name: '林晚', id: 2, src: 'girl' }]
const shot = { videoPrompt: '@林晚 走入 @咖啡厅', referenceImages: ['林晚设定表', '咖啡厅空镜图'] }
test('参考图编号跟随分镜顺序，缺图及旧编号拦截', () => {
  const p = prepareShotVideoPayload({ shot, assets, videoModel: 'Tela Ref2VA' })
  assert.equal(p.prompt, '林晚(<Picture 1>) 走入 咖啡厅(<Picture 2>)')
  assert.deepEqual(p.references.map(x => x.src), ['girl', 'scene'])
  assert.throws(() => checkShotReferences(p, { pictureIds: [1, 2] }))
  assert.throws(() => checkShotReferences(prepareShotVideoPayload({ shot, assets: [] }), shot))
})

test('FL2VA 只传首帧不影响首帧出图时的资产绑定', () => {
  const args = { assets, shot: { ...shot, frameOnly: true, driveMode: 'keyframe' } }
  assert.equal(prepareShotVideoPayload(args).references.length, 2)
  assert.equal(prepareShotVideoPayload({ ...args, forVideo: true }).references.length, 0)
})

test('空场景、反打不接戏，缺帧不降级为文生视频', () => {
  assert.equal(sameSceneContinuation({}, {}), false)
  const prev = { sceneName: '室内' }
  assert.equal(sameSceneContinuation(prev, { ...prev, transition: 'CUT' }), false)
  assert.equal(sameSceneContinuation(prev, { ...prev, transition: 'CONTINUE' }), true)
  assert.throws(() => requireDriveFrame({ driveMode: 'prev_frame' }, prev))
  assert.throws(() => requireDriveFrame({ driveMode: 'keyframe' }))
})

test('纯文生图不能静默丢弃图片，单图不能吞掉多余参考图', () => {
  assert.throws(() => validateImageBindings(SAMPLE_QWEN_WORKFLOW, {}, [{}]))
  const g = { 1: { class_type: 'LoadImage', inputs: { image: 'test' } } }
  assert.throws(() => validateImageBindings(g, {}, [{}, {}]))
})

test('Tela Ref2VA 锁定首帧和 9 张独立参考图', () => {
  const g = { 1: { class_type: 'MieTelaRef2VAReferences', inputs: {} } }
  const m = autoDetectMapping(g)
  const refs = Array.from({ length: 9 }, (_, i) => 'r' + i)
  validateImageBindings(g, m, { first: {}, references: refs }, true)
  const out = buildComfyPrompt(g, m, { imageNames: ['first', ...refs], refOnlyNames: refs, firstFrameName: 'first' })
  const input = key => out[out[1].inputs[key][0]].inputs.image
  assert.equal(input('lock_first_frame'), 'first')
  assert.equal(input('reference_images.ref_image_8'), 'r8')
})

test('旧工作流自动识别 FL2VA 首帧，禁止误用角色图或丢弃额外参考图', () => {
  const g = {
    1: { class_type: 'LoadImage', inputs: { image: 'first.png' } },
    2: { class_type: 'MieTelaFL2VAReferences', inputs: { first_frame: ['1', 0] } },
  }
  assert.throws(() => validateImageBindings(g, {}, { references: [{}] }, true), /需要首帧/)
  assert.throws(() => validateImageBindings(g, {}, { first: {}, references: [{}] }, true), /未绑定/)
  validateImageBindings(g, {}, { first: {} }, true)
})

test('显式参考图列表覆盖自动匹配，角色名前缀不抢占更长名称', () => {
  const people = [{ id: 1, name: '林', src: '1' }, { id: 2, name: '林晚', src: '2' }]
  const args = { shot: { videoPrompt: '@林晚', characters: ['林', '林晚'] }, assets: people, videoModel: 'h3' }
  assert.equal(prepareShotVideoPayload(args).prompt, '林晚(<Picture 2>)')
  args.shot.referenceImages = ['林晚']
  assert.equal(prepareShotVideoPayload(args).references.length, 1)
})
