// Snapshot only on explicit request. Bound image cost on high-DPI displays.
function snapshotFrame(video, display, mask, scope) {
  const source = { width: video.videoWidth, height: video.videoHeight }
  const track = video.srcObject?.getVideoTracks()[0]
  const ready = () =>
    track &&
    track.readyState === 'live' &&
    !track.muted &&
    source.width === video.videoWidth &&
    source.height === video.videoHeight &&
    video.readyState >= 2 &&
    !video.paused &&
    video.srcObject?.getVideoTracks()[0] === track &&
    Math.abs(video.videoWidth / video.videoHeight / (display.width / display.height) - 1) < 0.025
  if (!ready()) throw Error('请先共享所选的整块屏幕，等待实时画面')
  const { area, left, top, w, h, width, height, quality } = imagePlan(
    display,
    scope.region,
    source,
    scope.profile,
    scope.goal,
    scope.slow,
  )
  const sx = width / area.width,
    sy = height / area.height
  const saved = new OffscreenCanvas(width, height)
  const ctx = saved.getContext('2d', { willReadFrequently: true })
  // Isolate the exact source pixels before resampling to avoid bleeding
  // pixels across the edge of a user-selected region.
  if (scope.region && (w !== width || h !== height)) {
    const isolated = new OffscreenCanvas(w, h)
    isolated.getContext('2d').drawImage(video, left, top, w, h, 0, 0, w, h)
    ctx.drawImage(isolated, 0, 0, width, height)
  } else ctx.drawImage(video, left, top, w, h, 0, 0, width, height)
  const cover = mask && {
    x: Math.floor((mask.x - area.x) * sx) - 2,
    y: Math.floor((mask.y - area.y) * sy) - 2,
    width: Math.ceil(mask.width * sx) + 4,
    height: Math.ceil(mask.height * sy) + 4,
  }
  if (cover) ctx.fillRect(cover.x, cover.y, cover.width, cover.height)
  const localX = (c) => (c.x - area.x) * sx,
    localY = (c) => (c.y - area.y) * sy
  return {
    area,
    width,
    height,
    zoom(command) {
      const crop = el('canvas')
      crop.width = 264
      crop.height = 168
      const draw = crop.getContext('2d', { willReadFrequently: true })
      draw.drawImage(saved, localX(command) - 66, localY(command) - 42, 132, 84, 0, 0, 264, 168)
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
    gray() {
      const rgba = ctx.getImageData(0, 0, width, height).data
      const gray = new Uint8Array(width * height)
      for (let i = 0, j = 0; i < gray.length; i++, j += 4)
        gray[i] = (77 * rgba[j] + 150 * rgba[j + 1] + 29 * rgba[j + 2]) >> 8
      return gray
    },
    unchanged(box) {
      if (!ready()) return false
      const { x, y, width: bw, height: bh } = box
      const fresh = new OffscreenCanvas(bw, bh).getContext('2d', { willReadFrequently: true })
      fresh.drawImage(
        video,
        left + (x * w) / width,
        top + (y * h) / height,
        (bw * w) / width,
        (bh * h) / height,
        0,
        0,
        bw,
        bh,
      )
      const a = ctx.getImageData(x, y, bw, bh).data,
        b = fresh.getImageData(0, 0, bw, bh).data
      return comparePixels(a, b, bw, bh).ratio < 0.01
    },
    async fingerprint() {
      // Only hash the actual, masked model input. Preflight can avoid JPEG
      // encoding and copying the image to the main process on a cache hit.
      if (!crypto.subtle) return null
      const pixels = ctx.getImageData(0, 0, width, height).data
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels))
      return width + 'x' + height + ':' + quality + ':' + bytes.toHex()
    },
    async encode() {
      const blob = await saved.convertToBlob({ type: 'image/jpeg', quality })
      return new Uint8Array(await blob.arrayBuffer())
    },
    check(command) {
      if (!ready()) return false
      const point = 'x' in command
      const side = point ? 48 : 96
      const diff = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true })
      const cx = localX(command),
        cy = localY(command)
      if (point && (cx < 0 || cy < 0 || cx >= width || cy >= height)) return false
      if (
        point &&
        cover &&
        cx >= cover.x &&
        cx < cover.x + cover.width &&
        cy >= cover.y &&
        cy < cover.y + cover.height
      )
        return false
      const sw = point ? Math.min(side, width) : width,
        sh = point ? Math.min(side, height) : height
      const x = point ? Math.max(0, Math.min(width - sw, Math.floor(cx) - 24)) : 0
      const y = point ? Math.max(0, Math.min(height - sh, Math.floor(cy) - 24)) : 0
      function pixels(image, ox, oy, fx, fy) {
        diff.drawImage(image, ox + x * fx, oy + y * fy, sw * fx, sh * fy, 0, 0, side, side)
        if (cover)
          diff.fillRect(
            ((cover.x - x) * side) / sw - 1,
            ((cover.y - y) * side) / sh - 1,
            (cover.width * side) / sw + 2,
            (cover.height * side) / sh + 2,
          )
        return diff.getImageData(0, 0, side, side).data
      }
      const a = pixels(saved, 0, 0, 1, 1)
      const b = pixels(video, left, top, w / width, h / height)
      return comparePixels(a, b, side, side).ratio < 0.06
    },
  }
}

function decisionPanel(d, video, selected, showPoint) {
  const row = el('div', 'decision')
  const label = el('span')
  const accept = button('', null, null, 'soft')
  const dismiss = button('取消', () => cancel())
  const permission = el('select', 'task-permission')
  permission.setAttribute('aria-label', '本次任务权限')
  for (const [i, [name]] of taskLevels.entries()) permission.add(new Option(name, i))
  row.append(label, permission, accept, dismiss)
  row.hidden = true
  const output = el('textarea', 'ocr-text')
  output.readOnly = true
  output.spellcheck = false
  output.hidden = true
  output.setAttribute('aria-label', '本机 OCR 识别结果')
  video.closest('.desktop-stage').append(output)
  let task, expiry, frameCallback
  function reset() {
    if (frameCallback != null) video.cancelVideoFrameCallback(frameCallback)
    frameCallback = null
    task = null
    d.scope.highlight()
    output.hidden = true
    output.value = ''
    permission.hidden = true
    permission.onchange = null
    label.title = ''
    dismiss.textContent = '取消'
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
  function resume(state, next, delay = 150) {
    if (task === state && live === d && input.value === state.goal && d.enabled && d.streaming)
      begin({ ...next, goal: state.goal, timing: state.timing, delay })
    else if (task === state) cancel()
  }
  async function stale(message) {
    const state = task
    wing.call('desktop:clear-cache')
    if (state?.permission >= 2) {
      accept.hidden = true
      clearTimeout(expiry)
      const reply = await wing.call('desktop:retry', state.id)
      if (task !== state) return
      if (!reply.error) return resume(state, reply.data, 250)
      message = reply.error
    }
    fail(message)
  }
  function fail(error) {
    cancel()
    d.warn(error)
  }
  function extract() {
    if (d.sending || !d.streaming) return
    cancel()
    return begin({ state: 'extract' })
  }
  async function recognize(state) {
    const reading = state.state === 'extract'
    label.textContent = reading ? '正在提取文字…' : '正在定位文字…'
    label.title = '本机 OCR'
    accept.hidden = true
    d.announce('仅在本机识别 · 不发送画面')
    try {
      if (!reading) d.scope.setGoal(state.goal)
      const scope = d.scope.read()
      const mask = await wing.call('desktop:mask')
      if (task !== state) return
      if (mask.error) return fail(mask.error)
      // Keep small type legible. OCR uses a grayscale crop, not a JPEG.
      const frame = snapshotFrame(video, selected(), mask.data, { ...scope, profile: 'detail' })
      const result = await wing.call(reading ? 'desktop:extract' : 'desktop:ocr', {
        id: state.id,
        region: frame.area,
        pixels: frame.gray(),
        width: frame.width,
        height: frame.height,
        reuse: scope.useCache,
        predict: !reading && scope.predict,
      })
      if (task !== state) return
      if (result.error) return fail(result.error)
      const hit = result.data
      const cost = performance.now() - state.ready
      if (reading) {
        if (!hit.text) return fail('未识别到文字，请尝试框选清晰区域')
        output.value = hit.text
        output.hidden = false
        output.focus()
        output.select()
        label.textContent = '本机 OCR · ' + elapsed(cost) + ' ms'
        dismiss.textContent = '关闭'
        d.announce('可选择并复制文字 · 不保存到历史')
        return
      }
      state.timing.ocr = cost
      if (hit.state === 'ready') return begin({ ...hit, goal: state.goal, timing: state.timing })
      const c = hit.command
      if (!frame.check(c) || !frame.unchanged(hit.box))
        return stale('目标文字已变化或被遮挡，请重新提交')
      state.box = hit.box
      if (hit.cached || hit.stable) state.timing.hits = 1
      showPoint(c, frame.zoom(c), null, true)
      let route = ''
      if (hit.regions && !hit.cached) {
        const pixels = hit.regions.reduce((total, r) => total + r.width * r.height, 0)
        state.timing.coverage = Math.max(
          1,
          Math.round((100 * pixels) / (frame.width * frame.height)),
        )
        route = '预测 ' + state.timing.coverage + '% · '
        label.title = '蓝框为本机 OCR 扫描区域，百分比为占当前范围的面积比例'
        d.scope.highlight(frame, hit.regions)
      } else if (hit.expanded) route = '已扩大识别 · '
      label.textContent = '本机 OCR · ' + route + 'X ' + c.x + '   Y ' + c.y
      accept.textContent = '确认' + { click: '单击', right: '右击', move: '移动' }[c.kind]
      accept.hidden = false
      accept.onclick = (e) => {
        if (e.detail < 2) return approve(state, frame, c)
      }
      d.announce(
        (hit.cached ? '缓存命中 · ' : hit.stable ? '目标未变 · ' : '') +
          '识别 ' +
          elapsed(cost) +
          ' ms · 置信度 ' +
          Math.round(hit.confidence) +
          '% · 未发送画面 · 12 秒内确认',
      )
      state.ready = performance.now()
      expiry = setTimeout(() => cancel('建议已过期，请重新提交'), 12000)
    } catch {
      if (task === state) fail('本机 OCR 未完成，请检查预览或缩小选区')
    }
  }
  function begin(state) {
    reset()
    state.ready = performance.now()
    task = state
    row.hidden = false
    if (state.state === 'ocr' || state.state === 'extract') return recognize(state)
    if (state.state === 'native') {
      const c = state.command
      label.textContent = '本机定位 · X ' + c.x + '   Y ' + c.y
      label.title = state.label
      accept.hidden = false
      accept.textContent = state.fill
        ? '确认点击并输入'
        : '确认' + { click: '单击', move: '移动', right: '右击' }[c.kind]
      accept.onclick = (event) => {
        if (event.detail < 2) approve(state, null, c)
      }
      showPoint(c, null, state)
      d.announce(
        state.fill
          ? '本机填框 · 请核对上方原文 · 不按回车 · 12 秒内确认'
          : '查找 ' + elapsed(state.ms) + ' ms · 未发送画面 · 12 秒内确认，执行前将再次核对',
      )
      expiry = setTimeout(() => cancel('建议已过期，请重新提交'), 12000)
      return
    }
    d.scope.setGoal(state.goal)
    state.editable = true
    // Apply a default only before the first frame. A continuation must keep its own grant.
    if (!state.locked && state.step === 1) {
      const preferred = data.settings.taskPermission
      state.permission = preferred >= 2 && !d.emergency ? 1 : preferred
    }
    if (!d.enabled) state.permission = 0
    label.textContent = '第 ' + state.step + ' 步 · ' + state.host
    label.title = state.host
    if (state.locked && state.permission >= 2) {
      accept.hidden = true
      dismiss.textContent = '停止'
      d.announce('自动操作中 · 等待画面更新')
      // Never evaluate the frame that preceded the last action.
      const resumeAt = performance.now() + (state.delay ?? 150)
      frameCallback = video.requestVideoFrameCallback(() => {
        if (task !== state) return
        frameCallback = null
        clearTimeout(expiry)
        expiry = setTimeout(() => decide(state), Math.max(0, resumeAt - performance.now()))
      })
      expiry = setTimeout(() => cancel('未收到新的屏幕画面，任务已停止'), 2500)
      return
    }
    permission.hidden = false
    permission.value = String(state.permission)
    permission.disabled = state.locked || !d.enabled
    permission.options[2].disabled = permission.options[3].disabled = !d.emergency
    permission.onchange = () => {
      state.permission = Number(permission.value)
      updateLabel()
    }
    accept.hidden = false
    updateLabel()
    accept.onclick = (event) => {
      if (event.detail < 2) return decide(state)
    }
    expiry = setTimeout(() => cancel('任务已过期，请重新提交'), 60000)
  }
  function updateLabel() {
    const area = d.scope.read().region ? '选区' : '全屏'
    const level = task.permission
    accept.textContent =
      level >= 2 ? '授权并开始' : area === '选区' ? '发送选区和指令' : '发送一帧和指令'
    const notice = [
      '发送一帧，仅显示建议' + (d.enabled ? '' : ' · 启用控制可选其他权限'),
      '仅发送一帧，动作需确认' + (d.emergency ? '' : ' · 自动操作需要全局停止键及受支持的桌面'),
      '最多 12 帧 · 自动移动和滚动，其余需确认',
      '最多 12 帧 · 自动移动、滚动、导航点击、按键和指定搜索输入',
    ]
    d.announce(
      (task.reason ? task.reason + ' · ' : '') + area + ' · ' + notice[level] + ' · 请避开敏感内容',
    )
  }
  function scopeChanged() {
    if (task?.editable && !task.locked) updateLabel()
    else if (task) cancel('范围或设置已改变，任务已停止')
  }
  async function decide(state) {
    if (state !== task || !state.editable) return
    state.editable = false
    permission.hidden = true
    if (state.permission >= 2) dismiss.textContent = '停止'
    accept.hidden = true
    clearTimeout(expiry)
    const started = performance.now()
    if (!(state.locked && state.permission >= 2))
      state.timing.wait = (state.timing.wait || 0) + started - state.ready
    d.announce('正在分析当前画面…')
    try {
      const scope = d.scope.read()
      const mask = await wing.call('desktop:mask', state.id)
      if (task !== state) return
      if (mask.error) return fail(mask.error)
      const frame = snapshotFrame(video, selected(), mask.data, scope)
      const request = {
        id: state.id,
        region: frame.area,
        width: frame.width,
        height: frame.height,
        permission: state.permission,
        useCache: scope.useCache && state.permission === 1 && state.protocol === 'chat',
      }
      let reply, jpeg
      if (request.useCache && state.step === 1) {
        if (state.mayReuse) {
          request.fingerprint = await frame.fingerprint()
          if (task !== state) return
          if (request.fingerprint) reply = await wing.call('desktop:cache', request)
        } else {
          ;[request.fingerprint, jpeg] = await Promise.all([frame.fingerprint(), frame.encode()])
        }
      }
      if (task !== state) return
      if (reply?.error) return fail(reply.error)
      if (!reply?.data) {
        jpeg ??= await frame.encode()
        if (task !== state) return
        reply = await wing.call('desktop:decide', { ...request, jpeg })
      }
      if (task !== state) return
      if (reply.error) return fail(reply.error)
      const choice = reply.data
      if (choice.state === 'retry') return resume(state, choice.next, 250)
      if (choice.state !== 'confirm') {
        if (choice.state === 'done') {
          state.timing.model = (state.timing.model || 0) + choice.ms
          recordTiming(state.timing, { ms: 0 })
        }
        reset()
        return d.announce(
          choice.state === 'done'
            ? '模型判断目标已完成，请核对画面 · 总计 ' +
                elapsed(performance.now() - state.timing.start) +
                ' ms'
            : '无法确定下一步，已停止',
        )
      }
      if (!choice.cached) d.scope.note(choice.ms)
      if (choice.cached) state.timing.hits = (state.timing.hits || 0) + 1
      else state.timing.model = (state.timing.model || 0) + choice.ms
      const c = choice.command
      if (!frame.check(c)) return stale('画面已变化或目标被遮挡，请重新提交')
      if ('x' in c) showPoint(c, frame.zoom(c), null, choice.cached)
      const name = {
        wait: '等待',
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
      const thinking = choice.level
        ? '思考' + { low: '低', medium: '中', high: '高' }[choice.level] + ' · '
        : ''
      if (state.permission === 0) {
        label.textContent = '建议' + name + ' · ' + label.textContent
        dismiss.textContent = '关闭'
        d.announce(thinking + '仅建议 · 未操作电脑')
        wing.call('desktop:cancel')
        return
      }
      if (choice.auto && (!['type', 'key'].includes(c.kind) || !document.hasFocus())) {
        d.announce(thinking + '正在自动' + name)
        return approve(state, frame, c, true)
      }
      accept.hidden = false
      accept.textContent = state.fill ? '确认点击并输入' : '确认' + name
      // Move focus away from the send button before changing its meaning.
      accept.blur()
      state.ready = performance.now()
      accept.onclick = (event) => {
        if (event.detail < 2) approve(state, frame, c)
      }
      expiry = setTimeout(() => cancel('建议已过期，请重新提交'), 12000)
      const info = choice.cached
        ? '缓存命中 · 未发送'
        : networkLabel(choice.network) +
          ' · 模型 ' +
          Math.round(choice.ms) +
          ' ms · ' +
          (jpeg.byteLength / 1024).toFixed(1) +
          ' KB'
      d.announce(
        thinking +
          info +
          ' · ' +
          frame.width +
          ' × ' +
          frame.height +
          ' · 含截帧 ' +
          Math.round(performance.now() - started) +
          ' ms · 12 秒内确认',
      )
    } catch {
      if (task === state) fail('无法获取最新画面，请先开始感知并共享整块屏幕')
    }
  }
  async function approve(state, frame, command, automatic = false) {
    if (task !== state || d.sending) return
    try {
      if (frame && (!frame.check(command) || (state.box && !frame.unchanged(state.box))))
        return stale('目标附近画面已变化，已取消执行')
    } catch {
      return fail('实时画面不可用，已取消执行')
    }
    if (!automatic) state.timing.wait = (state.timing.wait || 0) + performance.now() - state.ready
    const local = state.state === 'native'
    clearTimeout(expiry)
    const held = local || state.permission >= 2
    if (held) {
      accept.hidden = true
      if (local) d.announce('正在核对控件位置…')
    } else reset()
    d.sending = true
    const result = await wing.call(
      local
        ? 'desktop:confirm-control'
        : state.state === 'ocr'
          ? 'desktop:confirm-ocr'
          : automatic
            ? 'desktop:auto'
            : 'desktop:approve',
      state.id,
    )
    const duration = result.data ? recordTiming(state.timing, result.data) : ''
    if (held) {
      if (task !== state) {
        d.sending = false
        return
      }
      reset()
    }
    d.sending = false
    if (live !== d) return
    if (result.error) {
      if (result.error.includes('控制已停用')) d.setEnabled(false)
      return d.warn(result.error)
    }
    if (result.data.handoff) return display()
    if (result.data.next && d.enabled && input.value === state.goal) {
      begin({
        ...result.data.next,
        goal: state.goal,
        timing: state.timing,
        delay: command.kind === 'wait' ? 500 : 150,
      })
      d.announce((result.data.next.permission >= 2 ? '自动操作中 · ' : '已执行 · ') + duration)
    } else {
      if (input.value === state.goal) input.value = ''
      d.announce((state.permission >= 2 ? '已到任务上限，请核对结果 · ' : '本轮结束 · ') + duration)
    }
  }
  return { row, begin, cancel, scopeChanged, extract }
}
