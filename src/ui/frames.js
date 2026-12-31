// The video element owns the full-resolution frames. Retain only a tiny sample.
function comparePixels(previous, pixels, width, height) {
  let changed = 0,
    left = width,
    top = height,
    right = -1,
    bottom = -1
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (
        Math.abs(previous[i] - pixels[i]) +
          Math.abs(previous[i + 1] - pixels[i + 1]) +
          Math.abs(previous[i + 2] - pixels[i + 2]) <
        72
      )
        continue
      changed++
      if (x < left) left = x
      if (y < top) top = y
      if (x > right) right = x
      if (y > bottom) bottom = y
    }
  }
  return {
    ratio: changed / (width * height),
    box: changed < 3 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 },
  }
}

function mapPoint(rect, clientX, clientY, display) {
  const x = (clientX - rect.left) / rect.width,
    y = (clientY - rect.top) / rect.height
  if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return null
  return { x: Math.floor(x * display.width), y: Math.floor(y * display.height) }
}

function observeVideo(video, overlay, report) {
  const worker = new Worker('./analysis.js')
  const mark = overlay.getContext('2d')
  let request,
    frameCount = 0,
    peak = 0,
    cost = 0,
    last = performance.now(),
    next = 0
  let busy = false,
    lastBox = 0,
    failed = false
  worker.onerror = () => {
    failed = true
  }
  worker.onmessage = ({ data }) => {
    busy = false
    if (data.error) {
      failed = true
      return
    }
    const { box, ratio, ms } = data
    peak = Math.max(peak, ratio)
    cost = Math.max(cost, ms)
    if (box) {
      lastBox = performance.now()
      mark.clearRect(0, 0, overlay.width, overlay.height)
      const sx = overlay.width / 96,
        sy = overlay.height / 54
      mark.strokeStyle = '#25e2bd'
      mark.lineWidth = 3
      mark.strokeRect(box.left * sx, box.top * sy, box.width * sx, box.height * sy)
    }
  }
  function frame(now) {
    request = video.requestVideoFrameCallback(frame)
    frameCount++
    // Transfer frame ownership. No encoding, IPC or readback on the UI thread.
    if (failed || busy || now < next || !video.videoWidth) return
    next = now + 30
    let sample
    try {
      sample = new VideoFrame(video)
      worker.postMessage(sample, [sample])
      busy = true
    } catch {
      sample?.close()
      failed = true
    }
  }
  request = video.requestVideoFrameCallback(frame)
  const ticker = setInterval(() => {
    const now = performance.now()
    if (now - lastBox > 180) mark.clearRect(0, 0, overlay.width, overlay.height)
    report({
      fps: Math.round((1000 * frameCount) / (now - last)),
      change: peak * 100,
      ms: cost,
      failed,
    })
    frameCount = peak = cost = 0
    last = now
  }, 500)
  return () => {
    clearInterval(ticker)
    video.cancelVideoFrameCallback(request)
    worker.terminate()
    mark.clearRect(0, 0, overlay.width, overlay.height)
  }
}
if (typeof module !== 'undefined') module.exports = { mapPoint, comparePixels }
