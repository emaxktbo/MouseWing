// Durations only. Never retain a goal, model response or screen in telemetry.
let lastTiming = ''
function elapsed(ms) {
  return ms < 1 ? ms.toFixed(2) : ms < 100 ? ms.toFixed(1) : String(Math.round(ms))
}
function networkLabel(network) {
  return (
    { warm: '预热', reuse: '复用', cold: '新建' }[network.kind] +
    ' ' +
    elapsed(network.connectMs) +
    ' ms'
  )
}
function recordTiming(timing, result) {
  const total = performance.now() - timing.start
  const parts = ['总计 ' + elapsed(total)]
  if (result.localMs != null) parts.push('本机解析 ' + elapsed(result.localMs))
  if (result.focusMs != null) parts.push('焦点 ' + elapsed(result.focusMs))
  if (timing.coverage) parts.push('预测范围 ' + timing.coverage + '%')
  if (timing.ocr != null) parts.push('OCR ' + elapsed(timing.ocr))
  if (timing.lookup != null) parts.push('查找 ' + elapsed(timing.lookup))
  if (result.verifyMs != null) parts.push('复核 ' + elapsed(result.verifyMs))
  if (timing.hits) parts.push('缓存 ' + timing.hits + ' 次')
  if (timing.model != null || timing.lookup != null || timing.hits) {
    parts.push(
      '扣除等待 ' + elapsed(total - timing.wait),
      ...(timing.model != null ? ['模型 ' + elapsed(timing.model)] : []),
      '等待确认 ' + elapsed(timing.wait),
    )
  }
  timing.native = (timing.native || 0) + result.ms
  parts.push('原生输入 ' + elapsed(timing.native))
  lastTiming = parts.join(' · ') + ' ms'
  return lastTiming
}

function providerView(message = '') {
  display('provider')
  const saved = data.provider
  const mode = { env: '环境变量', disk: '已保存', session: '仅本次' }[saved.source] || '未配置'
  const back = button('返回设置', () => settingsView())
  heading('模型服务 · ' + mode, back)
  const box = el('div', 'provider')
  function field(name, label, placeholder, initial = '', type = 'text') {
    const row = el('label', 'provider-field')
    const control = el('input')
    control.id = 'provider-' + name
    control.type = type
    control.autocomplete = 'off'
    control.spellcheck = false
    control.maxLength = type === 'password' ? 4096 : name === 'url' ? 2048 : 200
    control.placeholder = placeholder
    control.value = initial
    row.append(el('span', '', label), control)
    box.append(row)
    return control
  }
  function option(name, label, on) {
    const row = el('label')
    const control = el('input')
    control.type = 'checkbox'
    control.id = 'provider-' + name
    control.checked = !!on
    row.append(control, document.createTextNode(label))
    flags.append(row)
    return control
  }
  const url = field('url', 'API 地址', 'https://…/v1 或完整的 /chat/completions 地址', saved.url)
  const key = field(
    'key',
    'API Key',
    saved.hasKey ? '已配置 · 同一地址留空沿用，输入可替换' : '仅在此处填写，保存后不回显',
    '',
    'password',
  )
  const model = field('model', '视觉模型', '支持图像输入的模型 ID', saved.model)
  const text = field(
    'text',
    '问答模型',
    '留空使用视觉模型',
    saved.text === saved.model ? '' : saved.text,
  )
  const flags = el('div', 'provider-options')
  const withoutKey = option('anonymous', '无 Key', false)
  const temporary = option(
    'temporary',
    '仅本次',
    saved.source === 'session' || saved.source === 'env',
  )
  const preheat = option('preheat', '预热连接', saved.preheat !== false)
  preheat.title = '应用配置或准备视觉任务时提前建立连接，不发送 Key、画面或指令。'
  withoutKey.onchange = () => {
    key.value = ''
    key.disabled = withoutKey.checked
  }
  const status = el(
    'div',
    'provider-status',
    message || saved.warning || '兼容 Chat Completions · 默认使用系统加密保存 Key',
  )
  status.setAttribute('role', 'status')
  box.oninput = (event) => {
    if (event.target === url && key.value) key.value = ''
    status.classList.remove('danger')
    status.textContent =
      event.target === url
        ? '核对地址后再填写 Key · 更换地址不会沿用旧 Key'
        : '尚未保存 · 可先测试当前填写的参数'
  }
  const actions = el('div', 'provider-actions')
  const test = button('测试连接', () => request('test'), null, 'soft probe')
  const move = button('实测移鼠', () => request('measure'), null, 'soft measure')
  const save = button('保存并应用', () => request('save'), null, 'primary-save')
  const clear = button(
    '清除配置',
    () =>
      confirmAction(
        '移除本机配置和 Key？如有环境变量将恢复使用。',
        () => request('clear'),
        () => providerView(),
      ),
    null,
    'danger',
  )
  if (saved.source === 'disk' || saved.source === 'session' || saved.warning) flags.append(clear)
  actions.append(test, move, save)
  const hint = el(
    'div',
    'muted',
    '预热仅建连。测试会发送合成图，可能计费。实测会移鼠至面板中心，不点击。',
  )
  panel.append(box, flags, hint, actions, status)
  async function request(action) {
    if (busy) return
    const clearAll = action === 'clear'
    const testing = action === 'test' || action === 'measure'
    const start = performance.now()
    const value = clearAll
      ? undefined
      : {
          url: url.value,
          model: model.value,
          text: text.value,
          key: key.value,
          temporary: temporary.checked,
          withoutKey: withoutKey.checked,
          preheat: preheat.checked,
        }
    const controls = Array.from(panel.querySelectorAll('input,button')).filter((c) => !c.disabled)
    for (const item of controls) item.disabled = true
    working(true)
    status.classList.remove('danger')
    status.textContent = testing ? '正在测试，保持鼠标不动 · Esc 停止' : '正在应用配置…'
    const response = await wing.call('provider:' + action, value)
    const total = performance.now() - start
    if (value) value.key = ''
    working(false)
    for (const item of controls) item.disabled = false
    if (!response.error && !testing) data.provider = response.data
    if (clearAll) return providerView(response.error || '本机配置已清除')
    if (!box.isConnected) return
    if (response.error) {
      status.textContent =
        response.error +
        (/HTTP 401|HTTP 403/.test(response.error)
          ? ' · 请检查 Key 和权限'
          : /HTTP 404/.test(response.error)
            ? ' · 请检查地址和模型 ID'
            : '')
      status.classList.add('danger')
      return
    }
    if (!testing) {
      key.value = ''
      return providerView(
        temporary.checked ? '已应用 · 退出后恢复之前的配置' : '已保存并应用 · 无需重启',
      )
    }
    const { hit, ms, move, network } = response.data
    status.classList.toggle('danger', !hit)
    status.textContent =
      (hit ? '连接成功 · 定位正确' : '已连接 · 定位未命中，未移动') +
      ' · ' +
      networkLabel(network) +
      ' · 首字 ' +
      elapsed(network.firstMs) +
      ' ms · 模型 ' +
      elapsed(ms) +
      ' ms' +
      (move == null ? '' : ' · 移动与读回 ' + elapsed(move) + ' ms') +
      ' · 总计 ' +
      elapsed(total) +
      ' ms'
  }
  if (!saved.url) url.focus()
}
