const { test } = require('node:test')
const assert = require('node:assert/strict')
const { regionBounds, dragRegion, cornerRegion, imagePlan } = require('../src/ui/region.js')
const { decode } = require('../src/vision.cjs')
const display = { width: 1920, height: 1080, x: -1920, y: 0 }
const area = { x: 600, y: 200, width: 400, height: 300 }

test('reverse dragging inside letterboxed video and clamping edges', () => {
  const rect = { top: 50, left: 80, width: 480, height: 270 }
  assert.deepEqual(dragRegion(rect, { x: 330, y: 175 }, { x: 230, y: 100 }, display), area)
  assert.deepEqual(
    dragRegion(rect, { x: 80, y: 50 }, { x: 900, y: 500 }, display),
    regionBounds(null, display),
  )
  assert.equal(dragRegion(rect, { x: 80, y: 50 }, { x: 89, y: 51 }, display), null)
})
test('directional regions require one unambiguous corner', () => {
  assert.deepEqual(cornerRegion('点右上角的图标', display), {
    x: 960,
    y: 0,
    width: 960,
    height: 540,
  })
  assert.deepEqual(cornerRegion('look bottom-left', { width: 801, height: 451 }), {
    x: 0,
    y: 225,
    width: 401,
    height: 226,
  })
  for (const text of ['左上角与右下角', '点击搜索按钮', 'top right then bottom left'])
    assert.equal(cornerRegion(text, display), null)
})
test('model coordinates are clamped within the logical crop and ignore the desktop origin', () => {
  const command = (x, y) =>
    decode(JSON.stringify({ action: 'click', x, y }), display, '', area).command
  assert.deepEqual(command(0, 0), { kind: 'click', x: 600, y: 200 })
  assert.deepEqual(command(500, 500), { kind: 'click', x: 800, y: 350 })
  assert.deepEqual(command(1000, 1000), { kind: 'click', x: 999, y: 499 })
  for (const bad of [
    { x: -1 },
    { width: 0 },
    { height: 2000 },
    { x: 1550 },
    { x: 1.5 },
    { y: NaN },
    { width: '100' },
  ])
    assert.throws(() => regionBounds({ ...area, ...bad }, display), /选区/)
})
test('adaptive sizing respects detail, recent latency, aspect ratio and native pixel bounds', () => {
  const source = { width: 1600, height: 900 }
  const plan = (mode, text = '', slow = false) => imagePlan(display, null, source, mode, text, slow)
  assert.equal(plan('fast').width, 720)
  assert.equal(plan('detail').width, 1600)
  assert.equal(plan('auto', '小字').width, 1440)
  assert.equal(plan('auto').width, 1024)
  assert.ok(plan('auto', '', true).width < plan('auto').width)
  const portrait = imagePlan(display, null, { width: 900, height: 1600 }, 'fast', '')
  assert.equal(portrait.height, 720)
  assert.equal(portrait.width, 405)
  const cropped = imagePlan(display, area, source, 'detail', '')
  assert.equal(cropped.w, cropped.width)
  assert.equal(cropped.h, cropped.height)
  assert.ok(cropped.left >= (area.x * source.width) / display.width)
  assert.ok(cropped.top >= (area.y * source.height) / display.height)
  assert.ok(cropped.left + cropped.w <= ((area.x + area.width) * source.width) / display.width)
  assert.ok(cropped.top + cropped.h <= ((area.y + area.height) * source.height) / display.height)
})
