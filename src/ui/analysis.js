importScripts('./frames.js')
const width = 96,
  height = 54
const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
let previous
self.onmessage = ({ data: frame }) => {
  const start = performance.now()
  try {
    ctx.drawImage(frame, 0, 0, width, height)
    const pixels = ctx.getImageData(0, 0, width, height).data
    const delta = previous
      ? comparePixels(previous, pixels, width, height)
      : { box: null, ratio: 0 }
    previous = pixels
    self.postMessage({ ...delta, ms: performance.now() - start })
  } catch {
    self.postMessage({ error: true })
  } finally {
    frame.close()
  }
}
