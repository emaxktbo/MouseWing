const { test } = require('node:test')
const assert = require('node:assert/strict')
const { locate, linesOf, locator, recognition, pointFor } = require('../src/ocr.cjs')
const { namedAction } = require('../src/access.cjs')
const display = { width: 800, height: 450 }
const area = { x: 400, y: 0, width: 400, height: 225 }
const sample = { box: { x: 100, y: 10, width: 36, height: 20 }, confidence: 94 }
const frame = { region: area, width: 800, height: 450 }
function row(text, x = 10, score = 90, line = 1) {
  return [5, 1, 1, 1, line, 1, x, 10, 15, 20, score, text].join('\t')
}
const lines = (...rows) => linesOf(rows.join('\n'), 300, 100)
test('OCR groups nearby tokens and matches complete labels, including CJK and fullwidth forms', () => {
  const text = lines(row('搜'), row('索', 26, 84), row('ＳＡＶＥ', 96))
  assert.deepEqual(locate(text, ['搜索']), {
    box: { x: 10, y: 10, width: 31, height: 20 },
    confidence: 84,
  })
  assert.equal(locate(text, ['save']).box.x, 96)
  const menu = lines(row('Save'), row('as', 30))
  assert.ok(!locate(menu, ['Save']).box)
  assert.ok(locate(menu, ['SAVE AS']).box)
})
test('OCR rejects uncertain, duplicate and out-of-frame labels', () => {
  const names = namedAction('点击保存按钮').names
  assert.ok(locate(lines(row('保存'), row('Save', 10, 20, 2)), names).ambiguous)
  assert.ok(!locate(lines(row('保存', 10, 69)), names).box)
  assert.deepEqual(lines(row('Save', -1), row('Save', 295), row('Save', 50, NaN), 'bad'), [])
})
test('logical coordinates include the display-relative offset and respect exclusive edges', () => {
  assert.deepEqual(pointFor(sample.box, 800, 450, area, 'right'), { kind: 'right', x: 459, y: 10 })
  assert.deepEqual(pointFor({ x: 799, y: 449, width: 1, height: 1 }, 800, 450, area, 'move'), {
    kind: 'move',
    x: 799,
    y: 224,
  })
})
test('OCR requires the same selection, valid ID, then a fresh one-shot approval', async () => {
  let time = 0
  const loc = locator(
    {
      cancel() {},
      async run() {
        return sample
      },
    },
    () => time,
  )
  const prepare = () => loc.prepare(namedAction('点击保存'), '点击保存', area).id
  const id = prepare()
  assert.throws(() => loc.take(id))
  await assert.rejects(loc.decide({ ...frame, id, region: null }, display), /选区/)
  await assert.rejects(loc.decide({ ...frame, id: id + 1 }, display), /失效/)
  const result = await loc.decide({ ...frame, id }, display)
  assert.deepEqual(loc.take(id), result.command)
  assert.throws(() => loc.take(id))
  const late = prepare()
  await loc.decide({ ...frame, id: late }, display)
  time += 12001
  assert.throws(() => loc.take(late))
})
test('corner aliases only apply in the matching crop and canceled results cannot be used', async () => {
  const goal = '右击右上角的保存按钮'
  let received
  const loc = locator({
    cancel() {},
    async run(f, names) {
      received = names
      return sample
    },
  })
  const prepare = () => loc.prepare(namedAction(goal), goal, null).id
  const id = prepare()
  await loc.decide({ ...frame, id }, display)
  assert.ok(received.includes('Save'))
  assert.equal(loc.take(id).kind, 'right')
  const pending = loc.decide({ ...frame, id: prepare(), region: null }, display)
  loc.cancel()
  await assert.rejects(pending, /失效/)
  assert.ok(!received.includes('Save'))
})
test('local worker enforces bounds, cancels, restarts and returns no text for a blank image', async () => {
  const reader = recognition()
  const blank = () => ({ pixels: new Uint8Array(8000).fill(255), width: 100, height: 80 })
  try {
    assert.throws(() => reader.run({ ...blank(), height: 2000 }), /无效/)
    assert.throws(() => reader.run({ ...blank(), width: 101 }), /无效/)
    const first = reader.run(blank())
    assert.throws(() => reader.run(blank()), /正忙/)
    reader.cancel()
    await assert.rejects(first, /不可用/)
    assert.deepEqual(await reader.run(blank()), { text: '' })
    assert.ok(!(await reader.run(blank(), ['搜索'])).box)
  } finally {
    reader.close()
  }
})
