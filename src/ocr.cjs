// Recognition runs on a single, disposable thread. The packaged worker and
// its resources live together outside the asar. Never resolve a remote URL.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { createHash } = require('node:crypto')
const path = require('node:path')

function normalize(text) {
  return text
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
}

function linesOf(tsv, width, height) {
  const lines = new Map()
  for (const row of tsv.split('\n')) {
    const fields = row.split('\t')
    if (fields[0] !== '5' || fields.length !== 12) continue
    const [x, y, w, h, confidence] = fields.slice(6, 11).map(Number)
    const text = fields[11].trim()
    if (
      !text ||
      ![x, y, w, h].every(Number.isInteger) ||
      x < 0 ||
      y < 0 ||
      w <= 0 ||
      h <= 0 ||
      x + w > width ||
      y + h > height ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 100
    )
      continue
    const id = fields.slice(1, 5).join(':')
    if (!lines.has(id)) lines.set(id, [])
    lines.get(id).push({ x, y, w, h, confidence, text })
  }
  return [...lines.values()]
}

// Match complete, tightly grouped labels. Never turn recognized text into
// instructions or guess between two equal labels, even with different scores.
function locate(lines, names) {
  const wanted = new Set(names.map(normalize).filter(Boolean))
  const hits = []
  for (const line of lines) {
    let group = []
    function finish() {
      if (!group.length) return
      const text = normalize(group.map((w) => w.text).join(' '))
      if (wanted.has(text)) {
        const x = Math.min(...group.map((w) => w.x)),
          y = Math.min(...group.map((w) => w.y))
        const right = Math.max(...group.map((w) => w.x + w.w)),
          bottom = Math.max(...group.map((w) => w.y + w.h))
        hits.push({
          box: { x, y, width: right - x, height: bottom - y },
          confidence: Math.min(...group.map((w) => w.confidence)),
        })
      }
      group = []
    }
    for (const word of line) {
      const prev = group.at(-1)
      if (prev && word.x - prev.x - prev.w > Math.max(prev.h, word.h) * 1.3) finish()
      group.push(word)
    }
    finish()
  }
  if (hits.length > 1) return { reason: 'OCR 找到多个同名目标，请缩小选区', ambiguous: true }
  if (!hits.length) return { reason: 'OCR 未找到匹配文字' }
  if (hits[0].confidence < 70) return { reason: 'OCR 识别置信度不足' }
  return hits[0]
}

function pointFor(box, width, height, area, kind) {
  const axis = (c, n, size, scale) => Math.min(size - 1, Math.floor(((c + n / 2) * size) / scale))
  return {
    kind,
    x: area.x + axis(box.x, box.width, area.width, width),
    y: area.y + axis(box.y, box.height, area.height, height),
  }
}

// Mixed light and dark surfaces are common on desktops. Estimate polarity
// around each pixel using a summed area table, then suppress broad fills at
// panel edges. Preserve coordinates and avoid a second recognition pass.
function contrast(pixels, w, h) {
  const stride = w + 1
  const table = new Uint32Array(stride * (h + 1))
  let min = 255,
    max = 0
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      const value = pixels[y * w + x]
      min = Math.min(min, value)
      max = Math.max(max, value)
      row += value < 128
      table[(y + 1) * stride + x + 1] = row + table[y * stride + x + 1]
    }
  }
  if (min >= 128 || max < 128) return pixels
  const dark = (l, t, r, b) =>
    table[b * stride + r] - table[b * stride + l] - table[t * stride + r] + table[t * stride + l]
  const radius = 17,
    n = 11
  for (let y = 0; y < h; y++) {
    const t = Math.max(y - radius, 0),
      b = Math.min(y + radius, h)
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - radius),
        r = Math.min(w, x + radius)
      const flip = dark(l, t, r, b) > ((b - t) * (r - l)) / 2
      const i = y * w + x,
        p = pixels[i]
      pixels[i] = 255
      if (flip === p < 128) continue
      const xi = x + 1,
        yi = y + 1,
        solid = flip ? 0 : n * n
      if (
        (xi >= n && yi >= n && dark(xi - n, yi - n, xi, yi) === solid) ||
        (xi >= n && y + n <= h && dark(xi - n, y, xi, y + n) === solid) ||
        (x + n <= w && yi >= n && dark(x, yi - n, x + n, yi) === solid) ||
        (x + n <= w && y + n <= h && dark(x, y, x + n, y + n) === solid)
      )
        continue
      pixels[i] = flip ? 255 - p : p
    }
  }
  return pixels
}

// Eliminate uniform margins before page segmentation. Keep a border so a
// label at the edge is still recognized, and restore the crop offset below.
function trimWhite(gray, width, height) {
  let left = width,
    top = height,
    right = -1,
    bottom = -1
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (gray[y * width + x] === 255) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = y
    }
  if (right < 0) return null
  const x = Math.max(0, left - 16),
    y = Math.max(0, top - 16)
  const w = Math.min(width, right + 17) - x,
    h = Math.min(height, bottom + 17) - y
  if (w * h > width * height * 0.8) return { x: 0, y: 0, w: width, h: height }
  for (let i = 0; i < h; i++) {
    const offset = (y + i) * width + x
    gray.copyWithin(i * w, offset, offset + w)
  }
  return { x, y, w, h }
}

async function engine(packaged) {
  const fs = require('node:fs'),
    { gunzipSync } = require('node:zlib')
  const core = 'tesseract-core-simd-lstm.js'
  const create = require(packaged ? path.join(__dirname, core) : 'tesseract.js-core/' + core)
  const silent = () => {}
  const m = await create({ print: silent, printErr: silent, TesseractProgress: silent })
  for (const lang of ['chi_sim', 'eng']) {
    const name = lang + '.traineddata'
    const file = packaged
      ? path.join(__dirname, name + '.gz')
      : require.resolve('@tesseract.js-data/' + lang + '/4.0.0_best_int/' + name + '.gz')
    m.FS.writeFile('/' + name, gunzipSync(fs.readFileSync(file)))
  }
  const api = new m.TessBaseAPI()
  if (api.Init('/', 'chi_sim+eng', 1) !== 0) throw Error('OCR init')
  api.SetPageSegMode(11) // sparse UI labels
  let cache
  return ({ pixels, width, height, names, region, reuse }) => {
    const key =
      names && reuse
        ? createHash('sha256')
            .update(JSON.stringify([width, height, region, names]))
            .update(pixels)
            .digest('hex')
        : null
    if (key && cache?.key === key && performance.now() < cache.until)
      return { ...cache.hit, cached: true }
    cache = undefined
    const area = trimWhite(contrast(pixels, width, height), width, height)
    if (!area) return names ? locate([], names) : { text: '' }
    const { x, y, w, h } = area
    const ptr = m._malloc(w * h)
    try {
      m.HEAPU8.set(pixels.subarray(0, w * h), ptr)
      api.SetImage(ptr, w, h, 1, w)
      api.SetSourceResolution(150)
      if (api.Recognize(null) !== 0) throw Error('OCR scan')
      const lines = linesOf(api.GetTSVText(0), w, h)
      if (!names)
        return {
          text: lines
            .map((row) =>
              row
                .map((word) => word.text)
                .join(' ')
                .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, ''),
            )
            .join('\n')
            .slice(0, 16000),
        }
      const hit = locate(lines, names)
      if (hit.box) {
        hit.box.x += x
        hit.box.y += y
      }
      if (key && hit.box) cache = { key, hit, until: performance.now() + 15000 }
      return hit
    } finally {
      api.Clear()
      m.HEAPU8.fill(0, ptr, ptr + w * h)
      m._free(ptr)
    }
  }
}
if (!isMainThread && workerData?.mousewingOCR) {
  engine(workerData.packaged)
    .then((scan) => {
      parentPort.on('message', (data) => {
        try {
          parentPort.postMessage(scan(data))
        } catch {
          parentPort.postMessage({ error: true })
        }
      })
    })
    .catch(() => parentPort.postMessage({ error: true }))
}

function recognition(folder) {
  let worker, pending
  function close() {
    const old = worker
    worker = undefined
    old?.terminate()
    pending?.({ error: true })
  }
  function warm() {
    if (worker) return
    const thread = (worker = new Worker(folder ? path.join(folder, 'ocr.cjs') : __filename, {
      env: {},
      execArgv: [],
      workerData: { mousewingOCR: true, packaged: !!folder },
    }))
    thread.on('message', (reply) => {
      if (thread !== worker) return
      if (reply.error) close()
      else pending?.(reply)
    })
    const failed = () => {
      if (thread === worker) close()
    }
    thread.on('error', failed)
    thread.on('exit', failed)
  }
  function run({ pixels, width, height, region, reuse }, names) {
    if (
      ![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 1600) ||
      !(pixels instanceof Uint8Array) ||
      pixels.length !== width * height
    )
      throw Error('OCR 画面无效')
    if (pending) throw Error('OCR 正忙')
    warm()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(close, 3000)
      pending = (reply) => {
        clearTimeout(timer)
        pending = undefined
        if (reply.error) reject(Error('OCR 不可用或超时，请缩小选区'))
        else resolve(reply)
      }
      try {
        worker.postMessage({ pixels, width, height, names, region, reuse: reuse === true }, [
          pixels.buffer,
        ])
      } catch {
        close()
      }
    })
  }
  return {
    warm,
    run,
    close,
    cancel() {
      if (pending) close()
    },
  }
}

function locator(reader, now = () => performance.now()) {
  let serial = 0,
    task
  function cancel() {
    task = null
    reader.cancel()
  }
  function prepare(query, goal, region) {
    cancel()
    task = { query, goal, region, id: ++serial, phase: 'ready', until: now() + 10000 }
    return { state: 'ocr', id: task.id }
  }
  function check(id, phase) {
    if (!task || id !== task.id || task.phase !== phase || now() > task.until)
      throw Error('OCR 建议已失效')
    return task
  }
  async function decide(frame, bounds) {
    const job = check(frame.id, 'ready')
    const { regionBounds, cornerRegion } = require('./ui/region.js')
    const area = regionBounds(frame.region, bounds)
    if (job.region && JSON.stringify(job.region) !== JSON.stringify(area)) throw Error('选区已改变')
    job.phase = 'working'
    let names = job.query.names
    // A direction is a constraint, not part of the label, only when
    // the corresponding automatic crop really was applied.
    if (!job.region && JSON.stringify(cornerRegion(job.goal, bounds)) === JSON.stringify(area)) {
      const label = job.query.label.replace(
        /^(?:(?:屏幕)?[左右][上下]角的?\s*|(?:top|bottom)[ -](?:left|right)\s+)/i,
        '',
      )
      if (label !== job.query.label)
        names = require('./access.cjs').namedAction('点击' + label)?.names || names
    }
    const hit = await reader.run(frame, names)
    check(frame.id, 'working')
    if (!hit.box) {
      task = null
      return { ...hit, goal: job.goal }
    }
    job.command = pointFor(hit.box, frame.width, frame.height, area, job.query.kind)
    job.phase = 'confirm'
    job.until = now() + 12000
    return { ...hit, command: job.command }
  }
  function take(id) {
    const current = check(id, 'confirm')
    task = null
    return current.command
  }
  return { prepare, decide, cancel, take }
}
module.exports = { recognition, locator, locate, linesOf, pointFor }
