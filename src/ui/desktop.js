// The desktop panel has its own ephemeral draft. It never invokes run or chat.
let live
function closeDesktop() {
  const d = live
  if (!d) return
  live = null
  d.stop?.()
  input.placeholder = d.placeholder
  input.value = d.draft
  wing.call('desktop:end')
}
wing.desktopEnded(() => {
  if (live) display()
})

async function desktopSubmit(command) {
  const d = live
  if (!d || d.sending || !d.status) return
  const text = command || input.value.trimStart()
  const ai = !command && (d.ai || (!d.enabled && d.streaming))
  if (ai && !d.streaming) return d.warn('请先开始感知，核对画面后再选择任务权限')
  if (!d.enabled && !ai) {
    d.warn('请先启用控制。指令不会保存到历史。')
    return
  }
  if (!text) {
    d.warn('试试「鼠标移到屏幕中央」「全选」或「输入 你好」')
    return
  }
  const timing = { start: performance.now() }
  d.decision.cancel()
  const initial = input.value
  d.sending = true
  const region = d.scope.manual()
  const ocr = d.streaming && d.scope.ocr()
  const result = await wing.call(
    'desktop:input',
    ai ? { text, ai: true } : region || ocr ? { text, region, ocr } : text,
  )
  const duration = result.data?.ms != null ? recordTiming(timing, result.data) : ''
  d.sending = false
  if (d !== live) return
  if (result.error) {
    if (result.error.includes('控制已停用')) d.setEnabled(false)
    return d.warn(result.error)
  }
  if (result.data.state === 'native') {
    if (!d.enabled || initial !== input.value) return wing.call('desktop:cancel')
    timing.lookup = result.data.ms
    return d.decision.begin({ ...result.data, goal: initial, timing })
  }
  if (result.data.state === 'ready' || result.data.state === 'ocr') {
    if (result.data.state === 'ocr' && !d.scope.ocr()) return wing.call('desktop:cancel')
    timing.lookup = result.data.lookup
    if ((!d.enabled && !ai) || initial !== input.value) return wing.call('desktop:cancel')
    if (!d.streaming) {
      wing.call('desktop:cancel')
      return d.warn(
        (result.data.reason ? result.data.reason + ' · ' : '') +
          '请点「开始感知」，核对屏幕后再提交视觉指令',
      )
    }
    return d.decision.begin({ ...result.data, goal: initial, timing })
  }
  if (!command && text === input.value.trimStart()) input.value = ''
  if (result.data.handoff) {
    display()
    return
  }
  d.announce('本机已执行 · ' + duration)
}

async function desktopView(prefill = '', ai = false) {
  display('desktop')
  const d = (live = { ai, placeholder: input.placeholder, draft: input.value, enabled: false })
  input.placeholder = '试试「全选」「点击 320 180」或「点击搜索框」'
  input.value = prefill
  input.focus()
  const reply = await wing.call('desktop:list')
  if (live !== d) return
  if (reply.error || !reply.data.displays.length)
    return answer('屏幕不可用', reply.error || '未发现显示器', true)
  const { displays, wayland } = reply.data
  const picker = el('select')
  picker.setAttribute('aria-label', '显示器')
  for (const item of displays)
    picker.add(
      new Option(
        item.name + ' · ' + item.width + ' × ' + item.height,
        item.id,
        false,
        item.primary,
      ),
    )
  const selected = () => displays.find((item) => item.id === picker.value)
  const share = button('开始感知', start, null, 'soft')
  const enable = button('启用控制', async () => {
    enable.disabled = true
    const on = !d.enabled
    const response = await wing.call(on ? 'desktop:enable' : 'desktop:disable')
    if (live !== d) return
    enable.disabled = false
    if (response.error) return d.warn(response.error)
    d.decision.cancel()
    d.setEnabled(on)
    d.announce(
      ai && d.streaming
        ? '按回车选择本次权限，确认后发送画面'
        : on
          ? '控制已启用 · 试试「点击搜索框」，先在本机查找控件，确认后执行'
          : '仅预览 · 未启用控制',
    )
    input.focus()
    if (ai && d.streaming && input.value.trim()) await desktopSubmit()
  })
  heading(ai ? 'AI 任务' : '屏幕', picker, share, enable)
  const layout = el('div', 'desktop-layout')
  const stage = el('div', 'desktop-stage')
  const video = el('video')
  video.muted = true
  video.autoplay = true
  video.playsInline = true
  const overlay = el('canvas')
  overlay.width = 768
  overlay.height = 432
  const viewport = el('div', 'desktop-viewport')
  const marker = el('div', 'aim')
  marker.hidden = true
  viewport.append(video, overlay, marker)
  viewport.hidden = true
  const intro = el('div', 'desktop-intro')
  icon(intro, 'desktop', '本地预览')
  intro.append(el('strong', '', '本机指令'), el('span', '', '无需截图或模型 · 点击示例填入指令'))
  const examples = el('div', 'local-examples')
  for (const sample of [
    '下一个标签页',
    '全选并复制',
    '鼠标向右移动 50 像素',
    '在搜索框输入「MouseWing」',
  ]) {
    const item = button(sample, () => {
      if (d.sending) return
      d.decision.cancel()
      input.value = sample
      input.focus()
      const pos = sample.indexOf('「')
      if (pos >= 0) input.setSelectionRange(pos + 1, sample.length - 1)
      d.announce(d.enabled ? '已填入本机指令 · 核对后按回车' : '已填入示例 · 启用控制后按回车')
    })
    item.title = '填入输入框，暂不执行'
    examples.append(item)
  }
  if (ai) {
    intro.replaceChildren(
      el('strong', '', '先检查屏幕，再授权本次任务'),
      el(
        'span',
        '',
        '默认权限 · ' +
          taskLevels[data.settings.taskPermission][0] +
          '　可在「设置 → AI 操作权限」更改',
      ),
      el('span', '', '点击上方「开始感知」预览屏幕，需要执行动作时再启用控制。'),
    )
    icon(intro, 'desktop', 'AI 任务')
  } else intro.append(examples)
  stage.append(intro, viewport)
  const tools = el('div', 'desktop-tools')
  const coords = el('strong', '', '选择目标点')
  const mode = el('span', 'muted', '点击预览选点')
  tools.append(coords, mode)
  let target = null
  const actions = []
  for (const [label, cmd] of [
    ['移动', 'move'],
    ['单击', 'click'],
    ['右键', 'right'],
    ['上滚', 'scroll -3'],
    ['下滚', 'scroll 3'],
  ]) {
    const b = button(label, () => {
      if (target) desktopSubmit('/' + cmd + ' ' + target.x + ' ' + target.y)
    })
    actions.push(b)
    tools.append(b)
  }
  function refresh() {
    for (const b of actions) b.disabled = !d.enabled || !target
    enable.classList.toggle('armed', d.enabled)
    enable.textContent = d.enabled ? '停用控制' : '启用控制'
    coords.textContent = target ? 'X ' + target.x + '   Y ' + target.y : '选择目标点'
    mode.textContent = target ? '屏幕逻辑坐标' : '点击预览选点'
  }
  d.setEnabled = (on) => {
    if (!on) d.decision?.cancel()
    d.enabled = on
    refresh()
  }
  refresh()
  layout.append(stage, tools)
  const metrics = el('div', 'desktop-metrics')
  const stats = el('span', '', '未采集')
  const escape = el('span', '', 'Esc 停止')
  metrics.append(stats, escape)
  d.status = el('div', 'desktop-status')
  d.status.setAttribute('role', 'status')
  d.warn = (msg) => {
    d.status.classList.add('danger')
    d.status.textContent = msg
  }
  d.announce = (msg) => {
    d.status.classList.remove('danger')
    d.status.textContent = msg
  }
  const zoom = el('div', 'zoom-box')
  zoom.hidden = true
  layout.append(zoom)
  const map = el('div', 'control-map')
  map.hidden = true
  stage.append(map)
  d.decision = decisionPanel(d, video, selected, (point, crop, local, cached) => {
    map.hidden = !local || d.streaming
    intro.hidden = !!local || !!d.streaming
    if (local) {
      const screen = selected()
      const dot = el('div', 'aim')
      dot.style.left = ((point.x + 0.5) / screen.width) * 100 + '%'
      dot.style.top = ((point.y + 0.5) / screen.height) * 100 + '%'
      map.style.aspectRatio = screen.width + '/' + screen.height
      map.style.width = Math.min(360, (182 * screen.width) / screen.height) + 'px'
      map.replaceChildren(dot)
    }
    zoom.hidden = !point
    tools.hidden = !!point
    zoom.replaceChildren()
    if (local)
      zoom.append(
        el('span', 'source-tag', '系统控件'),
        el('strong', 'control-label', local.label),
        el('span', 'muted', local.role + ' · ' + (d.streaming ? '实时位置' : '位置示意')),
      )
    if (crop)
      zoom.append(
        el('strong', '', '核对落点'),
        crop,
        el('span', 'muted', cached ? '当前本机画面' : '发送时的画面'),
      )
    if (point) {
      marker.hidden = false
      marker.style.left = ((point.x + 0.5) / selected().width) * 100 + '%'
      marker.style.top = ((point.y + 0.5) / selected().height) * 100 + '%'
    } else marker.hidden = true
    target = null
    refresh()
  })
  d.scope = visionArea(d, viewport, video, selected)
  panel.append(layout, d.scope.bar, metrics, d.decision.row, d.status)
  d.announce(
    ai
      ? '开始感知后可框选要发送的范围，确认前不会发送画面'
      : wayland
        ? 'Wayland · 在系统选择器中选择同一块完整屏幕'
        : '预览与控制可独立启用 · 收起面板即停止',
  )
  let stream,
    unwatch,
    revision = 0
  function stop() {
    d.decision.cancel()
    d.scope.stop()
    d.streaming = false
    revision++
    unwatch?.()
    unwatch = null
    stream?.getTracks().forEach((t) => t.stop())
    stream = null
    video.srcObject = null
    marker.hidden = viewport.hidden = true
    intro.hidden = false
    target = null
    share.textContent = '开始感知'
    share.classList.remove('armed')
    stats.textContent = '未采集'
    picker.disabled = false
    refresh()
  }
  d.stop = stop
  async function select() {
    stop()
    d.setEnabled(false)
    share.disabled = enable.disabled = picker.disabled = true
    const result = await wing.call('desktop:select', picker.value)
    if (live !== d) return
    if (result.error) return d.warn(result.error)
    share.disabled = enable.disabled = picker.disabled = false
    d.emergency = result.data.emergency
    escape.textContent =
      (result.data.emergency ? (data.mac ? '⌘' : 'Ctrl') + ' + Shift + F12 全局停止 · ' : '') +
      'Esc 收起'
  }
  picker.onchange = select
  async function start() {
    d.decision.cancel()
    if (stream) {
      stop()
      return
    }
    share.disabled = picker.disabled = true
    share.textContent = '正在连接…'
    const epoch = ++revision
    try {
      const media = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 60, max: 60 },
          width: { ideal: 1600 },
          height: { ideal: 900 },
        },
        audio: false,
      })
      if (live !== d || revision !== epoch) {
        media.getTracks().forEach((t) => t.stop())
        return
      }
      stream = media
      video.srcObject = media
      media.getVideoTracks()[0].onended = () => {
        if (live === d && revision === epoch) display()
      }
      await video.play()
      if (live !== d || revision !== epoch) return
      d.streaming = true
      viewport.hidden = false
      d.scope.show()
      if (d.scope.ocr()) wing.call('desktop:ocr-warm')
      intro.hidden = true
      share.textContent = '停止感知'
      share.classList.add('armed')
      stats.textContent = '实时 · ' + video.videoWidth + ' × ' + video.videoHeight
      unwatch = observeVideo(video, overlay, ({ fps, change, ms, failed }) => {
        if (failed) {
          stats.textContent = '仅预览 · 像素分析不可用'
          return
        }
        stats.textContent =
          '实时 · ' +
          fps +
          ' FPS · 变化 ' +
          change.toFixed(1) +
          '% · 分析峰值 ' +
          ms.toFixed(1) +
          ' ms'
      })
      if (ai && input.value.trim()) await desktopSubmit()
      else d.announce('拖动框选文字 · 系统控件未命中时可用本机 OCR 定位')
    } catch {
      if (live !== d || revision !== epoch) return
      stop()
      d.warn(
        data.mac
          ? '未获得屏幕。请检查系统设置 → 隐私与安全性 → 屏幕录制，授权后重启应用。'
          : '屏幕共享已取消或系统不支持此来源，请重新选择。',
      )
    } finally {
      share.disabled = false
    }
  }
  function pick(p) {
    d.decision.cancel()
    const bounds = selected()
    target = p
    marker.hidden = false
    marker.style.left = ((p.x + 0.5) / bounds.width) * 100 + '%'
    marker.style.top = ((p.y + 0.5) / bounds.height) * 100 + '%'
    refresh()
    d.announce(d.enabled ? '方向键微调目标点 · 按住 Shift 每次移动 10 像素' : '已选点 · 请启用控制')
  }
  viewport.tabIndex = 0
  viewport.setAttribute('aria-label', '预览选点，方向键微调')
  viewport.onkeydown = (e) => {
    const bounds = selected()
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      e.key
    ]
    if (!target || !delta) return
    e.preventDefault()
    const step = e.shiftKey ? 10 : 1
    pick({
      x: Math.max(0, Math.min(bounds.width - 1, target.x + delta[0] * step)),
      y: Math.max(0, Math.min(bounds.height - 1, target.y + delta[1] * step)),
    })
  }
  viewport.onclick = (e) => {
    if (d.scope.skipClick()) return
    const bounds = selected()
    if (
      Math.abs(video.videoWidth / video.videoHeight / (bounds.width / bounds.height) - 1) > 0.025
    ) {
      d.warn('画面与显示器比例不一致，无法选点。请选择整块显示器。')
      return
    }
    const p = mapPoint(video.getBoundingClientRect(), e.clientX, e.clientY, bounds)
    if (!p) return
    viewport.focus()
    pick(p)
  }
  await select()
}
