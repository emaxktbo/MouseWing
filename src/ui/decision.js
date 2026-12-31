// Snapshot only on explicit request. Bound image cost on high-DPI displays.
function snapshotFrame(video, display, mask) {
  const track = video.srcObject?.getVideoTracks()[0]
  const ready = () =>
    track &&
    track.readyState === 'live' &&
    !track.muted &&
    video.readyState >= 2 &&
    !video.paused &&
    video.srcObject?.getVideoTracks()[0] === track &&
    Math.abs(video.videoWidth / video.videoHeight / (display.width / display.height) - 1) < 0.025
  if (!ready()) throw Error('请先共享所选的整块屏幕，等待实时画面')
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight))
  const width = Math.round(video.videoWidth * scale),
    height = Math.round(video.videoHeight * scale)
  const saved = new OffscreenCanvas(width, height)
  const ctx = saved.getContext('2d', { willReadFrequently: true })
  const sx = width / display.width,
    sy = height / display.height
  ctx.drawImage(video, 0, 0, width, height)
  if (mask)
    ctx.fillRect(
      Math.floor(mask.x * sx) - 2,
      Math.floor(mask.y * sy) - 2,
      Math.ceil(mask.width * sx) + 4,
      Math.ceil(mask.height * sy) + 4,
    )
  return {
    zoom(command) {
      const crop = el('canvas')
      crop.width = 264
      crop.height = 168
      const draw = crop.getContext('2d', { willReadFrequently: true })
      draw.drawImage(saved, command.x * sx - 66, command.y * sy - 42, 132, 84, 0, 0, 264, 168)
      draw.beginPath()
      draw.arc(132, 84, 11, 0, Math.PI * 2)
      draw.lineWidth = 6
      draw.strokeStyle = '#07342c'
      draw.stroke()
      draw.lineWidth = 3
      draw.strokeStyle = '#58ffcd'
      draw.stroke()
      const preview = el('img', 'target-zoom')
      preview.alt = '目标区域放大图'
      preview.src = crop.toDataURL()
      return preview
    },
    async encode() {
      const blob = await saved.convertToBlob({ type: 'image/jpeg', quality: 0.78 })
      return new Uint8Array(await blob.arrayBuffer())
    },
    check(command) {
      if (!ready()) return false
      const point = 'x' in command
      const side = point ? 48 : 96
      const diff = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })
      const x = point ? Math.floor(command.x * sx) - 24 : 0,
        y = point ? Math.floor(command.y * sy) - 24 : 0
      const w = point ? side : width,
        h = point ? side : height
      const pixels = (image, fx, fy) => {
        diff.clearRect(0, 0, side, side)
        diff.drawImage(image, x * fx, y * fy, w * fx, h * fy, 0, 0, side, side)
        if (mask)
          diff.fillRect(
            ((mask.x * sx - x) * side) / w - 2,
            ((mask.y * sy - y) * side) / h - 2,
            (mask.width * sx * side) / w + 4,
            (mask.height * sy * side) / h + 4,
          )
        return diff.getImageData(0, 0, side, side).data
      }
      const a = pixels(saved, 1, 1),
        b = pixels(video, video.videoWidth / width, video.videoHeight / height)
      return comparePixels(a, b, side, side).ratio < 0.06
    },
  }
}

function decisionPanel(d, video, selected, showPoint) {
  const row = el('div', 'decision')
  const label = el('span')
  const accept = button('', null, null, 'soft')
  const dismiss = button('取消', () => cancel())
  row.append(label, accept, dismiss)
  row.hidden = true
  let task, expiry
  function reset() {
    task = null
    clearTimeout(expiry)
    row.hidden = true
    accept.onclick = null
    showPoint(null)
  }
  function cancel(message = '已取消视觉任务') {
    if (!task) return
    reset()
    wing.call('desktop:cancel')
    d.announce(message)
  }
  function fail(error) {
    cancel()
    d.warn(error)
  }
  function begin(state) {
    reset()
    state.ready = performance.now()
    task = state
    row.hidden = false
    if (state.state === 'native') {
      const c = state.command
      label.textContent = '本机定位 · X ' + c.x + '   Y ' + c.y
      label.title = state.label
      accept.hidden = false
      accept.textContent = '确认' + { click: '单击', move: '移动', right: '右击' }[c.kind]
      accept.onclick = (event) => {
        if (event.detail < 2) approve(state, null, c)
      }
      showPoint(c, null, state)
      d.announce('查找 ' + elapsed(state.ms) + ' ms · 未发送画面 · 12 秒内确认，执行前将再次核对')
      expiry = setTimeout(() => cancel('建议已过期，请重新提交'), 12000)
      return
    }
    label.textContent = '第 ' + state.step + ' 步 · ' + state.host
    label.title = state.host
    accept.hidden = false
    accept.textContent = '发送一帧和指令'
    accept.onclick = (event) => {
      if (event.detail < 2) decide(state)
    }
    d.announce(
      (state.reason ? state.reason + ' · ' : '') + '请先检查敏感信息 · 仅发送一帧，动作需确认',
    )
    expiry = setTimeout(() => cancel('任务已过期，请重新提交'), 60000)
  }
  async function decide(state) {
    if (state !== task) return
    accept.hidden = true
    clearTimeout(expiry)
    const started = performance.now()
    state.timing.wait = (state.timing.wait || 0) + started - state.ready
    d.announce('正在分析当前画面…')
    try {
      const mask = await wing.call('desktop:mask')
      if (task !== state) return
      if (mask.error) return fail(mask.error)
      const frame = snapshotFrame(video, selected(), mask.data)
      const jpeg = await frame.encode()
      if (task !== state) return
      const reply = await wing.call('desktop:decide', { id: state.id, jpeg })
      if (task !== state) return
      if (reply.error) return fail(reply.error)
      const choice = reply.data
      if (choice.state !== 'confirm') {
        reset()
        return d.announce(
          choice.state === 'done' ? '模型判断目标已完成，请核对画面' : '无法确定下一步，已停止',
        )
      }
      state.timing.model = (state.timing.model || 0) + choice.ms
      const c = choice.command
      if (!frame.check(c)) return fail('画面已变化，请重新提交')
      if ('x' in c) showPoint(c, frame.zoom(c))
      const name = {
        click: '单击',
        move: '移动',
        type: '输入',
        right: '右击',
        scroll: '滚动 ' + c.steps + ' 格',
        key: '按 ' + c.key,
      }[c.kind]
      label.textContent =
        '第 ' +
        state.step +
        ' 步 · ' +
        ('x' in c
          ? 'X ' + c.x + '   Y ' + c.y
          : c.kind === 'type'
            ? '输入「' + c.text + '」到前台应用'
            : '返回前台应用')
      accept.hidden = false
      accept.textContent = '确认' + name
      // Move focus away from the send button before changing its meaning.
      accept.blur()
      state.ready = performance.now()
      accept.onclick = (event) => {
        if (event.detail < 2) approve(state, frame, c)
      }
      expiry = setTimeout(() => cancel('建议已过期，请重新提交'), 12000)
      d.announce(
        '请核对目标 · 决策 ' +
          Math.round(choice.ms) +
          ' ms · 含截帧 ' +
          Math.round(performance.now() - started) +
          ' ms · 12 秒内确认',
      )
    } catch {
      if (task === state) fail('无法获取最新画面，请先开始感知并共享整块屏幕')
    }
  }
  async function approve(state, frame, command) {
    if (task !== state || d.sending) return
    try {
      if (frame && !frame.check(command)) return fail('目标附近画面已变化，已取消执行')
    } catch {
      return fail('实时画面不可用，已取消执行')
    }
    state.timing.wait = (state.timing.wait || 0) + performance.now() - state.ready
    const local = state.state === 'native'
    if (local) {
      accept.hidden = true
      d.announce('正在核对控件位置…')
    } else reset()
    d.sending = true
    const result = await wing.call(local ? 'desktop:confirm-control' : 'desktop:approve', state.id)
    if (local) {
      if (task !== state) {
        d.sending = false
        return
      }
      reset()
    }
    const duration = result.data ? recordTiming(state.timing, result.data) : ''
    d.sending = false
    if (live !== d) return
    if (result.error) {
      if (result.error.includes('控制已停用')) d.setEnabled(false)
      return d.warn(result.error)
    }
    if (result.data.handoff) return display()
    if (result.data.next && d.enabled && input.value === state.goal) {
      begin({ ...result.data.next, goal: state.goal, timing: state.timing })
      d.announce('已执行 · ' + duration)
    } else {
      if (input.value === state.goal) input.value = ''
      d.announce('本轮结束 · ' + duration)
    }
  }
  return { row, begin, cancel }
}
