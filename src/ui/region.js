// All regions use logical, display-relative coordinates with exclusive right
// and bottom edges. Never widen a user selection to make a request succeed.
function regionBounds(region, display) {
  if (region === undefined || region === null)
    return { x: 0, y: 0, width: display.width, height: display.height }
  const { x, y, width, height } = region
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 16 ||
    height < 16 ||
    x + width > display.width ||
    y + height > display.height
  )
    throw Error('选区无效，请重新框选')
  return { x, y, width, height }
}

function dragRegion(rect, start, end, display) {
  const axis = (p, origin, size, extent) =>
    Math.round(Math.min(1, Math.max(0, (p - origin) / size)) * extent)
  const x = (p) => axis(p.x, rect.left, rect.width, display.width)
  const y = (p) => axis(p.y, rect.top, rect.height, display.height)
  const width = Math.abs(x(start) - x(end)),
    height = Math.abs(y(start) - y(end))
  if (width < 16 || height < 16) return null
  return { x: Math.min(x(start), x(end)), y: Math.min(y(start), y(end)), width, height }
}

function cornerRegion(goal, display) {
  const corners = goal.match(/[左右][上下]角|\b(?:top|bottom)[ -](?:left|right)\b/gi)
  if (corners?.length !== 1 || /然后|接着|再点击|\bthen\b/i.test(goal)) return null
  const part = corners[0].toLowerCase()
  const width = Math.ceil(display.width * 0.5),
    height = Math.ceil(display.height * 0.5)
  return {
    x: /右|right/.test(part) ? display.width - width : 0,
    y: /下|bottom/.test(part) ? display.height - height : 0,
    width,
    height,
  }
}

function imagePlan(display, region, source, profile, goal, slow = false) {
  const area = regionBounds(region, display)
  const xRatio = source.width / display.width,
    yRatio = source.height / display.height
  // Crop inward at fractional DPI, before scaling and encoding.
  const left = Math.ceil(area.x * xRatio),
    top = Math.ceil(area.y * yRatio)
  const w = Math.floor((area.x + area.width) * xRatio) - left
  const h = Math.floor((area.y + area.height) * yRatio) - top
  if (w < 2 || h < 2 || !Number.isFinite(w + h)) throw Error('画面尺寸不可用')
  const detail = /小字|细节|图标|文字|表格|精确|tiny|small|icon|text|table/i.test(goal)
  const adaptive = profile === 'auto' && !detail
  const limit = profile === 'fast' ? 720 : profile === 'detail' ? 1600 : detail ? 1440 : 1280
  // Keep one stable pixel budget for a goal so repeats share the same cache key.
  const pixelBudget = slow ? 360000 : 589824
  const scale = Math.min(1, limit / Math.max(w, h), adaptive ? Math.sqrt(pixelBudget / (w * h)) : 1)
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale))
  const quality = profile === 'fast' ? 0.68 : profile === 'detail' || detail ? 0.88 : 0.78
  return { area, left, top, w, h, width, height, quality }
}
if (typeof module !== 'undefined')
  module.exports = { regionBounds, dragRegion, cornerRegion, imagePlan }

// The green overlay belongs to local motion analysis. Only the amber frame
// controls the image sent to the model.
function visionArea(d, viewport, video, selected) {
  const bar = el('div', 'vision-band')
  bar.hidden = true
  const box = el('div', 'vision-box')
  viewport.append(box)
  box.hidden = true
  const summary = el('span')
  const profile = el('select')
  profile.setAttribute('aria-label', '视觉分辨率')
  for (const [label, key] of [
    ['自适应', 'auto'],
    ['极速', 'fast'],
    ['精细', 'detail'],
  ])
    profile.add(new Option(label, key))
  const reuse = el('input')
  reuse.type = 'checkbox'
  reuse.checked = true
  reuse.setAttribute('aria-label', '视觉缓存')
  const cacheLabel = el('label')
  cacheLabel.append(reuse, document.createTextNode('缓存'))
  cacheLabel.title = '相同指令与画面可短时复用定位。取消勾选会清除缓存。'
  const reset = button(
    '整屏',
    () => {
      auto = !active && !auto
      manual = null
      refresh()
      changed()
    },
    null,
    'scope-toggle',
  )
  const ocr = el('input')
  ocr.type = 'checkbox'
  ocr.checked = true
  ocr.setAttribute('aria-label', '本机 OCR')
  const ocrLabel = el('label')
  ocrLabel.append(ocr, document.createTextNode('OCR'))
  ocrLabel.title = '系统控件未命中时，在本机识别文字并定位，无需模型'
  const predict = el('input')
  predict.type = 'checkbox'
  predict.checked = true
  predict.setAttribute('aria-label', '智能区域预测')
  const predictionLabel = el('label')
  predictionLabel.append(predict, document.createTextNode('预测'))
  predictionLabel.title =
    '需开启缓存和 OCR。根据本次预览中已执行的操作和画面变化优先识别局部，蓝框标出识别范围。'
  function syncPrediction() {
    predict.disabled = !reuse.checked || !ocr.checked
  }
  predict.onchange = () => {
    d.decision.cancel()
    wing.call('desktop:ocr-close')
    if (ocr.checked) wing.call('desktop:ocr-warm')
    d.announce(
      predict.checked
        ? '已开启智能区域预测 · 仅在本次预览有效'
        : '已清除预测记录 · OCR 将扫描当前完整范围',
    )
  }
  ocr.onchange = () => {
    syncPrediction()
    d.decision.cancel()
    wing.call(ocr.checked ? 'desktop:ocr-warm' : 'desktop:ocr-close')
    d.announce(ocr.checked ? '本机 OCR 定位已开启' : '自动 OCR 定位已关闭')
  }
  const extract = button('提取文字', () => d.decision.extract(), null, 'extract')
  extract.title = '仅识别当前范围内的文字，无需启用控制'
  bar.append(summary, reset, profile, cacheLabel, ocrLabel, predictionLabel, extract)
  let manual = null,
    active = null,
    auto = true,
    goal = '',
    drag = null,
    suppress = false,
    slow = false,
    lastMs = 0
  function paint(region) {
    box.hidden = !region
    if (!region) return
    const display = selected()
    for (const [attr, size] of [
      ['left', 'x'],
      ['top', 'y'],
      ['width', 'width'],
      ['height', 'height'],
    ]) {
      const extent = attr === 'left' || attr === 'width' ? display.width : display.height
      box.style[attr] = (region[size] * 100) / extent + '%'
    }
  }
  function highlight(frame, rects = []) {
    viewport.querySelectorAll('.prediction-box').forEach((node) => node.remove())
    for (const rect of rects) {
      const outline = el('div', 'prediction-box')
      const display = selected()
      const { area, width, height } = frame
      outline.style.left = (100 * (area.x + (rect.x * area.width) / width)) / display.width + '%'
      outline.style.top = (100 * (area.y + (rect.y * area.height) / height)) / display.height + '%'
      outline.style.width = (100 * rect.width * area.width) / width / display.width + '%'
      outline.style.height = (100 * rect.height * area.height) / height / display.height + '%'
      viewport.append(outline)
    }
  }
  function refresh() {
    active = manual || (auto ? cornerRegion(goal, selected()) : null)
    paint(active)
    reset.textContent = active ? '恢复整屏' : auto ? '忽略方位' : '自动方位'
    reset.title = '可按指令中的左上角、右上角等方位自动框选'
    const source = { width: video.videoWidth, height: video.videoHeight }
    const title = manual ? '手动选区' : active ? '方位选区' : '整屏'
    summary.textContent = title
    if (d.streaming && source.width && source.height) {
      try {
        const size = imagePlan(selected(), active, source, profile.value, goal, slow)
        summary.textContent = title + ' · ' + size.width + ' × ' + size.height
      } catch {
        summary.textContent = title + ' · 请调整选区'
      }
    }
    summary.title = '在预览里拖动框选 · 显示预计发送的图像尺寸'
  }
  function changed() {
    d.decision?.scopeChanged()
    d.announce(active ? '仅截取橙框内的画面 · 请核对选区' : '整屏模式 · 在预览里拖动可框选局部')
  }
  profile.onchange = () => {
    refresh()
    changed()
  }
  reuse.onchange = () => {
    syncPrediction()
    if (!reuse.checked) wing.call('desktop:clear-cache')
    d.decision?.scopeChanged()
    d.announce(reuse.checked ? '已启用 15 秒本地定位缓存' : '定位缓存与预测记录已清除')
  }
  function coords(e) {
    return { x: e.clientX, y: e.clientY }
  }
  function valid() {
    const b = selected()
    return Math.abs(video.videoWidth / video.videoHeight / (b.width / b.height) - 1) <= 0.025
  }
  viewport.onpointerdown = (e) => {
    if (e.button !== 0 || !d.streaming || !valid() || drag) return
    suppress = false
    drag = { id: e.pointerId, start: coords(e), rect: video.getBoundingClientRect() }
    if (e.isTrusted) viewport.setPointerCapture(e.pointerId)
  }
  function update(e) {
    if (drag?.id !== e.pointerId) return
    const p = coords(e)
    if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 5 && !suppress) return
    suppress = true
    drag.region = dragRegion(drag.rect, drag.start, p, selected())
    paint(drag.region || active)
  }
  viewport.onpointermove = update
  viewport.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return
    update(e)
    const next = drag.region
    drag = null
    if (!suppress) return
    if (!next) {
      paint(active)
      d.decision?.cancel()
      return d.warn('选区太小，原范围未更改。请重新框选。')
    }
    manual = next
    refresh()
    changed()
  }
  viewport.onpointercancel = viewport.onlostpointercapture = () => {
    if (drag) {
      drag = null
      paint(active)
    }
  }
  video.onresize = refresh
  return {
    bar,
    highlight,
    skipClick() {
      const skip = suppress
      suppress = false
      return skip
    },
    show() {
      bar.hidden = false
      refresh()
    },
    setGoal(text) {
      if (goal !== text) slow = lastMs > 1600
      goal = text
      refresh()
    },
    note(ms) {
      lastMs = ms
    },
    ocr() {
      return ocr.checked
    },
    manual() {
      return manual
    },
    read() {
      if (drag) throw Error('请先完成框选')
      return {
        region: active,
        profile: profile.value,
        goal,
        slow,
        useCache: reuse.checked,
        predict: predict.checked && !predict.disabled,
      }
    },
    stop() {
      manual = active = drag = null
      goal = ''
      lastMs = 0
      slow = false
      auto = true
      suppress = false
      bar.hidden = box.hidden = true
      wing.call('desktop:clear-cache')
    },
  }
}
