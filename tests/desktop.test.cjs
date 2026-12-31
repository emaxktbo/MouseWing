const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseAction, targetPoint, perform, nativeTarget } = require('../src/control.cjs')
const { mapPoint, comparePixels } = require('../src/ui/frames.js')

test('input adapters load on the host without emitting an event', () => {
  for (const [os, arch, expected] of [
    ['darwin', 'arm64', 'darwin-arm64'],
    ['linux', 'x64', 'linux-x64-gnu'],
    ['win32', 'x64', 'win32-x64-msvc'],
  ]) {
    assert.equal(nativeTarget(os, arch), expected)
  }
  const { Enigo } = require('@touchifyapp/enigo-' + nativeTarget(process.platform, process.arch))
  for (const name of [
    'getMousePosition',
    'mouseMove',
    'mouseClick',
    'scrollVertical',
    'keyDown',
    'keyUp',
    'keyPress',
    'typeText',
  ]) {
    assert.equal(typeof Enigo.prototype[name], 'function')
  }
})

test('strict grammar for bounded one-step actions', () => {
  for (const raw of [
    '/move -1 0',
    '/right 12',
    '/click 1 2 3',
    '/type a\nb',
    '/type ' + 'x'.repeat(257),
    '/key ctrl+ctrl+f',
    '/key something',
    '/key shift+b+c',
    '/scroll -21',
    '/scroll 0',
    '/scroll 3 -5 12',
    '/exec calc',
    null,
  ]) {
    assert.throws(() => parseAction(raw))
  }
  assert.deepEqual(parseAction('/type 中文 + Space'), { kind: 'type', text: '中文 + Space' })
  assert.equal(parseAction('/key ctrl+v', 'win32').key, 'V')
  assert.equal(parseAction('/key ctrl+2', 'win32').key, 'num2')
  assert.deepEqual(parseAction('/key cmd+shift+v', 'darwin'), {
    kind: 'key',
    key: 'v',
    mods: ['meta', 'shift'],
  })
  assert.deepEqual(parseAction('/scroll -2 0 50'), { kind: 'scroll', x: 0, y: 50, steps: -2 })
})

test('preview maps pixels to display-relative DIP with no letterbox clicks', () => {
  const view = { left: 100, top: 30, width: 500, height: 250 }
  const screen = { width: 2000, height: 1000 }
  assert.deepEqual(mapPoint(view, 350, 155, screen), { x: 1000, y: 500 })
  assert.deepEqual(mapPoint(view, 599.9, 279.9, screen), { x: 1999, y: 999 })
  for (const p of [
    [99, 50],
    [350, 280],
    [600, 155],
  ])
    assert.equal(mapPoint(view, ...p, screen), null)
})

test('physical conversion happens once after offset and bounds checks', () => {
  const bounds = { x: -900, y: -100, width: 900, height: 600 }
  const convert = ({ x, y }) => ({ x: x * 2, y: y * 2 })
  const covered = { x: -820, y: -10, width: 200, height: 100 }
  const resolve = (raw) => targetPoint(parseAction(raw), bounds, convert, covered)
  assert.deepEqual(resolve('/move 100 100'), { x: -1600, y: 0 })
  assert.deepEqual(resolve('/click 899 599'), { x: -2, y: 998 })
  for (const raw of ['/move 900 0', '/right 100 100', '/click 0 600', '/scroll 3 90 100'])
    assert.throws(() => resolve(raw))
})

test('motion settling, physical takeover and cancellation', async () => {
  const events = []
  let positions = [
    [0, 0],
    [0, 0],
    [20, 30],
  ]
  const driver = {
    getMousePosition: () => positions.shift(),
    mouseMove() {},
    mouseClick: (b) => events.push(b),
  }
  const click = () => perform(driver, parseAction('/right 20 30'), { x: 20, y: 30 })
  await click()
  assert.deepEqual(events, ['right'])
  positions = [
    [0, 0],
    [10, 30],
  ]
  await assert.rejects(click())
  positions = [[0, 0]]
  await assert.rejects(perform(driver, parseAction('/click 20 30'), { x: 20, y: 30 }, () => false))
  assert.equal(events.length, 1)
})

test('modifier keys released in reverse order after an error', async () => {
  const events = []
  const driver = {
    keyDown: (k) => events.push('+' + k),
    keyUp: (k) => events.push('-' + k),
    keyPress() {
      throw Error('test')
    },
  }
  await assert.rejects(perform(driver, parseAction('/key Ctrl+Shift+a')))
  assert.deepEqual(events, ['+control', '+shift', '-shift', '-control'])
})

test('frame changes highlight the actual bounds and suppress low-level noise', () => {
  const before = new Uint8ClampedArray(10 * 10 * 4)
  const after = new Uint8ClampedArray(before)
  after[0] = 15
  assert.deepEqual(comparePixels(before, after, 10, 10), { ratio: 0, box: null })
  for (const i of [23, 24, 44]) after[i * 4] = 255
  assert.deepEqual(comparePixels(before, after, 10, 10), {
    ratio: 0.03,
    box: { left: 3, top: 2, width: 2, height: 3 },
  })
})

test('Unicode typing yields between chunks and can be interrupted', async () => {
  const command = parseAction('/type ' + '你🖱'.repeat(45))
  const parts = []
  const driver = { typeText: (chunk) => parts.push(chunk) }
  await perform(driver, command)
  assert.equal(parts.join(''), command.text)
  assert.ok(parts.every((part) => part.isWellFormed()))
  parts.length = 0
  await assert.rejects(perform(driver, command, null, () => parts.length === 0))
  assert.equal(parts.length, 1)
})
