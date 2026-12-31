const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createScanner } = require('../src/prediction.cjs')

// Synthetic detector: a single dark pixel anchors a label. Its coordinates
// are local to each crop, as they would be for the actual OCR engine.
const width = 901,
  height = 503
const old = [104, 88],
  moved = [710, 372],
  animation = [445, 260]
function fixture() {
  let time = 0,
    id = 0
  const reads = []
  const scanner = createScanner(
    (pixels, w, h) => {
      reads.push([w, h])
      const pos = pixels.indexOf(0)
      if (pos < 0) return { reason: 'miss' }
      if (pixels.lastIndexOf(0) !== pos) return { reason: 'duplicate', ambiguous: true }
      const box = { x: pos % w, y: Math.floor(pos / w), width: 30, height: 14 }
      return { box, confidence: 96 }
    },
    () => time,
  )
  function run(points = [old], change, options = {}) {
    const pixels = new Uint8Array(width * height).fill(255)
    for (const [x, y] of points) pixels[y * width + x] = 0
    if (change) pixels[change[1] * width + change[0]] = 155
    reads.length = 0
    return scanner.run({
      pixels,
      width,
      height,
      id: ++id,
      region: { x: 4, y: 8, width, height },
      names: ['Save'],
      reuse: true,
      predict: true,
      ...options,
    })
  }
  const confirm = (value = id) => scanner.confirm(value)
  function seed() {
    run()
    confirm()
  }
  return {
    run,
    confirm,
    seed,
    reads,
    tick(ms) {
      time += ms
    },
  }
}

test('only a timely, successful execution seeds prediction, including approval of an exact cache hit', () => {
  const f = fixture()
  f.run()
  f.confirm(99)
  assert.ok(!f.run([old], animation).regions)
  f.tick(12001)
  f.confirm()
  assert.ok(!f.run().regions)
  assert.ok(f.run().cached)
  f.confirm()
  assert.ok(f.run([old], animation).stable)
})
test('stable label reuse checks distant changes and rejects a new duplicate', () => {
  const f = fixture()
  f.seed()
  const found = f.run([old], animation)
  assert.ok(found.stable)
  assert.equal(found.regions.length, 2)
  assert.equal(f.reads.length, 1)
  assert.ok(f.reads[0][0] < width)
  assert.ok(f.run([old, moved]).ambiguous)
  assert.ok(!f.run([old], animation).regions)
})
test('changed target is re-read and can move between disjoint regions', () => {
  const f = fixture()
  f.seed()
  const hit = f.run([moved], animation)
  assert.equal(hit.regions.length, 3)
  assert.ok(!hit.stable)
  assert.deepEqual(hit.box, { x: moved[0], y: moved[1], width: 30, height: 14 })
  assert.ok(f.reads.every(([w, h]) => w < width && h < height))
  f.confirm()
  assert.ok(f.run([moved]).stable)
})
test('a miss retries the original scope once and a page transition skips prediction', () => {
  const f = fixture()
  f.seed()
  assert.ok(f.run([]).reason)
  assert.deepEqual(f.reads.at(-1), [width, height])
  assert.equal(f.reads.length, 2)
  f.seed()
  assert.ok(!f.run([old], null, { pixels: new Uint8Array(width * height).fill(150) }).regions)
  assert.deepEqual(f.reads, [[width, height]])
})
test('cache TTL never slides, and confirmed predictions require a new baseline after 90 seconds', () => {
  const f = fixture()
  f.seed()
  f.tick(10000)
  assert.ok(f.run([old], animation).stable)
  f.confirm()
  f.tick(5100)
  const refreshed = f.run([old], animation)
  assert.ok(refreshed.regions && !refreshed.stable && !refreshed.cached)
  f.confirm()
  f.tick(75000)
  assert.ok(!f.run([old], animation).regions)
  assert.deepEqual(f.reads, [[width, height]])
})
test('changed origins, queries, disabled prediction, extraction and small selections bypass prediction', () => {
  const f = fixture()
  f.seed()
  for (const options of [
    { region: { x: 5, y: 8, width, height } },
    { names: ['Other'] },
    { predict: false },
    { reuse: false },
    { names: undefined },
  ]) {
    const result = f.run([old], animation, options)
    assert.ok(!result.regions)
    assert.deepEqual(f.reads, [[width, height]])
  }
  const small = { width: 300, height: 200, pixels: new Uint8Array(60000).fill(255) }
  small.pixels[900] = 0
  f.run([], null, small)
  f.confirm()
  small.pixels[2000] = 140
  assert.ok(!f.run([], null, small).regions)
})
test('bounded history evicts older targets and handles bottom-right partial tiles', () => {
  const f = fixture()
  f.seed()
  const corner = f.run([old], [width - 1, height - 1])
  assert.ok(corner.stable)
  assert.ok(corner.regions.some((r) => r.x + r.width === width && r.y + r.height === height))
  for (let i = 0; i < 8; i++) {
    f.run([old], null, { names: [String(i)] })
    f.confirm()
  }
  assert.ok(!f.run([old], animation).regions)
})
test('labels clipped by a predicted edge must be checked at full size', () => {
  const widths = []
  const scanner = createScanner((pixels, w) => {
    widths.push(w)
    return { box: { x: w === width ? 430 : 1, y: 38, width: 50, height: 14 }, confidence: 90 }
  })
  const pixels = new Uint8Array(width * height)
  const data = { pixels, width, height, predict: true, reuse: true, names: ['Open'], id: 1 }
  scanner.run(data)
  scanner.confirm(1)
  pixels[45 * width + 434]++
  const result = scanner.run({ ...data, id: 2 })
  assert.ok(result.expanded)
  assert.equal(result.box.x, 430)
  assert.equal(widths.length, 3)
})
