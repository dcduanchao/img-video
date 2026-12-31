import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { makeLook } from '../src/lib/wardrobe.js'
import { snapshotLook } from '../src/lib/dramaProduction.js'

test('新造型版本带空的表情九宫格槽位', () => {
  const look = makeLook({ looks: [] }, '便装', 'look_plain', '蓝衣')
  assert.equal(look.sheet, null)
  assert.equal(look.expression, null)
})

test('保存服装版本时三视图与表情九宫格一并快照', () => {
  const asset = { name: '林晚', assetId: 'a1', src: '', outfit: '米色开衫', imagePrompt: 'p',
    sheet: { assetId: 's1' }, useSheet: true, expression: { assetId: 'e1' }, outfitRef: null, looks: [] }
  const snap = snapshotLook(asset, '基础版')
  assert.equal(snap.sheet.assetId, 's1')
  assert.equal(snap.expression.assetId, 'e1')
})

test('新建三视图 skill 写死三视图面板与九宫格逐格清单', () => {
  const skill = fs.readFileSync(new URL('../skills/drama-character-sheet/SKILL.md', import.meta.url), 'utf8')
  assert.match(skill, /exactly three equal vertical panels/)
  assert.match(skill, /full-body back view/)
  assert.match(skill, /strict 3x3 grid of nine equal cells/)
  assert.doesNotMatch(skill, /signature props and color palette/)
})
