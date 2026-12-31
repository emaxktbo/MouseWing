// This runs inside the OCR worker. Compare the current masked grayscale frame
// with a confirmed one, including pixels outside the old target. A transient
// motion overlay alone could miss changes between preview samples.
const { hash } = require('node:crypto')

function crop(pixels, stride, { x, y, width, height }, out = new Uint8Array(width * height)) {
  for (let row = 0; row < height; row++) {
    const start = (row + y) * stride + x
    out.set(pixels.subarray(start, start + width), row * width)
  }
  return out.subarray(0, width * height)
}

function tiles(pixels, width, height) {
  const block = new Uint8Array(64 * 48)
  const result = []
  for (let y = 0; y < height; y += 48)
    for (let x = 0; x < width; x += 64) {
      const box = { x, y, width: Math.min(64, width - x), height: Math.min(48, height - y) }
      result.push({ box, digest: hash('sha256', crop(pixels, width, box, block)) })
    }
  return result
}

function regions(previous, current, width, height) {
  const rects = []
  const padX = Math.max(64, previous.box.width),
    padY = Math.max(20, Math.ceil(previous.box.height * 0.6))
  function add(box, stable = false) {
    let left = Math.max(0, box.x - padX),
      top = Math.max(0, box.y - padY)
    let right = Math.min(width, box.x + box.width + padX),
      bottom = Math.min(height, box.y + box.height + padY)
    // Merge again after any expansion so no word can be counted twice.
    for (let i = 0; i < rects.length;) {
      const r = rects[i]
      if (right < r.x || bottom < r.y || left > r.x + r.width || top > r.y + r.height) {
        i++
        continue
      }
      stable = false
      left = Math.min(left, r.x)
      top = Math.min(top, r.y)
      right = Math.max(right, r.x + r.width)
      bottom = Math.max(bottom, r.y + r.height)
      rects.splice(i, 1)
      i = 0
    }
    rects.push({ x: left, y: top, width: right - left, height: bottom - top, stable })
  }
  add(previous.box, true)
  for (let i = 0; i < current.length; i++) {
    if (current[i].digest !== previous.tiles[i].digest) add(current[i].box)
  }
  const pixels = rects.reduce((sum, r) => sum + r.width * r.height, 0)
  if (rects.length > 4 || pixels > width * height * 0.45) return null
  return rects
}

// A partial word (e.g. "Save" cut out of "Save as") needs a wider check.
function nearEdge(box, r, width, height) {
  const gap = Math.max(12, Math.ceil(box.height * 1.4))
  return (
    (r.x > 0 && box.x < gap) ||
    (r.y > 0 && box.y < 12) ||
    (r.x + r.width < width && box.x + box.width + gap > r.width) ||
    (r.y + r.height < height && box.y + box.height + 12 > r.height)
  )
}

function searchRegions(scan, pixels, width, height, names, rects, previous, start) {
  let found
  for (const r of rects) {
    // Any dirty tile whose padding touches the target invalidates this path.
    // Still read every other changed region to catch newly added duplicates.
    if (r.stable && previous.fresh > start) {
      found = { box: previous.box, confidence: previous.confidence, regions: rects, stable: true }
      continue
    }
    const hit = scan(crop(pixels, width, r), r.width, r.height, names)
    if (hit.ambiguous) return hit
    if (hit.uncertain) return null
    if (!hit.box) continue
    if (found) return { ambiguous: true, reason: 'OCR 找到多个同名目标，请缩小选区' }
    if (nearEdge(hit.box, r, width, height)) return null
    found = { ...hit, box: { ...hit.box, x: hit.box.x + r.x, y: hit.box.y + r.y }, regions: rects }
  }
  return found
}

function createScanner(scan, now = () => performance.now()) {
  const history = new Map()
  let cache, candidate
  function confirm(id) {
    if (!candidate || candidate.id !== id || candidate.until <= now()) return
    const { key, record } = candidate
    candidate = undefined
    history.delete(key)
    history.set(key, record)
    if (history.size > 8) history.delete(history.keys().next().value)
  }
  function run({ pixels, width, height, names, region, reuse, predict, id }) {
    candidate = undefined
    if (!names || !reuse) {
      cache = undefined
      return scan(pixels, width, height, names)
    }
    const key = hash('sha256', JSON.stringify([width, height, region, names]))
    const digest = hash('sha256', pixels)
    const start = now()
    for (const [k, entry] of history) if (entry.until <= start) history.delete(k)
    const enabled = predict && Number.isSafeInteger(id) && width * height >= 120000
    const previous = enabled && history.get(key)
    // Exact reuse stays cheaper than computing a tile map.
    if (cache?.key === key && cache.digest === digest && cache.until > start) {
      if (enabled && cache.record)
        candidate = { key, id, record: cache.record, until: start + 12000 }
      return { ...cache.hit, cached: true }
    }
    cache = undefined
    const map = enabled ? tiles(pixels, width, height) : null
    const rects = previous && regions(previous, map, width, height)
    const local = rects && searchRegions(scan, pixels, width, height, names, rects, previous, start)
    const hit = local || scan(pixels, width, height, names)
    if (!hit.box) {
      history.delete(key)
      return hit
    }
    // Rebuild from a complete read at least every 90 seconds, even when
    // the same target is approved repeatedly. Never keep pixels or labels.
    const fresh = hit.stable ? previous.fresh : now() + 15000
    const record = enabled
      ? {
          tiles: map,
          box: hit.box,
          confidence: hit.confidence,
          fresh,
          until: local ? previous.until : start + 90000,
        }
      : null
    if (record) candidate = { key, id, record, until: now() + 12000 }
    cache = { key, digest, hit, record, until: Math.min(fresh, record?.until ?? Infinity) }
    return rects && !local ? { ...hit, expanded: true } : hit
  }
  return { run, confirm }
}

module.exports = { createScanner }
