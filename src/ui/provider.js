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

function providerView() {
  display('provider')
  const session = current()
  const permissions = el('label', 'provider-permission', '本会话权限')
  const menu = el('select')
  menu.setAttribute('aria-label', '本会话 AI 操作权限')
  for (const [value, [title]] of taskLevels.entries()) menu.add(new Option(title, value))
  menu.value = String(current().ai.permission)
  menu.title = '修改后立即保存，自动操作仍需按任务授权'
  menu.onchange = async () => {
    if (await saveSessionOption(session.id, 'permission', Number(menu.value))) {
      const status = panel.querySelector('.provider-status')
      if (status && page === 'provider') {
        status.classList.remove('danger')
        status.textContent =
          '已保存本会话权限 · ' + taskLevels[current().ai.permission][1] + ' 自动操作仍需本次授权。'
      }
    }
  }
  permissions.append(menu)
  heading(
    '视觉模型 · ' + title(session),
    permissions,
    button('返回设置', () => settingsView()),
  )
  const form = el('div', 'service')
  panel.append(form)
  providerForm(form, 'vision')
}

function providerForm(form, role, message = '') {
  const saved = data.provider[role]
  const mode = { env: '环境变量', disk: '已保存', session: '仅本次' }[saved.source] || '未配置'
  const prefix = 'provider-'
  form.replaceChildren()
  const box = el('div', 'provider')
  function field(name, label, placeholder, initial = '', type = 'text') {
    const row = el('div', 'provider-field')
    const control = el('input')
    control.id = prefix + name
    const caption = el('label', '', label)
    caption.htmlFor = control.id
    control.type = type
    control.autocomplete = 'off'
    control.spellcheck = false
    control.maxLength = type === 'password' ? 4096 : name === 'url' ? 2048 : 200
    control.placeholder = placeholder
    control.value = initial
    row.append(caption, control)
    box.append(row)
    return control
  }
  const url = field('url', 'API 地址', 'https://…/v1 或完整接口地址', saved.url)
  const key = field(
    'key',
    'API Key',
    saved.hasKey ? '已配置 · 同一地址留空沿用，输入可替换' : '必填 · 保存后不回显',
    '',
    'password',
  )
  key.required = !saved.hasKey
  const model = field('model', '模型 ID', '获取模型或输入支持图像的模型 ID', saved.model)
  const models = el('select', 'model-options')
  models.setAttribute('aria-label', '选择视觉模型')
  models.hidden = true
  const edit = button(
    '手动输入',
    () => {
      manual()
      model.focus()
    },
    null,
    'edit-model',
  )
  edit.hidden = true
  function manual() {
    models.hidden = edit.hidden = true
    model.hidden = false
    fetch.textContent = '获取模型'
  }
  const fetch = button('获取模型', () => request('models'), null, 'soft fetch-models')
  model.parentElement.append(models, edit, fetch)
  const reasoning = el('div', 'reasoning')
  function select(id, caption, items, initial) {
    const field = el('label', '', caption)
    const menu = el('select')
    menu.id = prefix + id
    for (const [value, title] of items) menu.add(new Option(title, value))
    if (initial) menu.value = initial
    field.append(menu)
    reasoning.append(field)
    return menu
  }
  const protocol = select(
    'protocol',
    '接口',
    [
      ['chat', 'Chat Completions'],
      ['responses', 'Responses · Computer Use'],
    ],
    saved.protocol,
  )
  const thinking = select(
    'thinking',
    '本会话思考等级',
    Object.entries(thinkingTitles),
    current().ai.thinking,
  )
  const sessionId = data.active
  const flags = el('div', 'provider-options')
  function option(name, label, on) {
    const row = el('label')
    const control = el('input')
    control.type = 'checkbox'
    control.id = prefix + name
    control.checked = !!on
    row.append(control, document.createTextNode(label))
    flags.append(row)
    return control
  }
  const temporary = option(
    'temporary',
    '仅本次',
    saved.source === 'session' || saved.source === 'env',
  )
  const preheat = option('preheat', '预热连接', saved.preheat !== false)
  preheat.title = '提前建立连接，不发送 Key、画面或指令。'
  const status = el(
    'div',
    'provider-status',
    message || saved.warning || mode + ' · 权限和思考等级仅对本会话生效，模型服务共用',
  )
  status.setAttribute('role', 'status')
  function invalidate() {
    models.replaceChildren()
    manual()
    status.classList.remove('danger')
    status.textContent = '配置已更改 · 可重新获取模型或手动填写 ID'
  }
  thinking.onchange = async () => {
    if (await saveSessionOption(sessionId, 'thinking', thinking.value)) {
      status.classList.remove('danger')
      status.textContent =
        '已保存本会话思考等级 · ' +
        thinkingTitles[thinking.value] +
        '。接口和模型在所有会话中共用。'
    }
  }
  protocol.onchange = () => {
    status.textContent =
      protocol.value === 'responses'
        ? '需要支持 computer 工具的模型 · 改用新接口请重新填写 Key'
        : '需要支持图像输入的模型 · 改用新接口请重新填写 Key'
  }
  key.oninput = invalidate
  url.oninput = () => {
    key.value = ''
    invalidate()
    status.textContent = '核对地址后再填写 Key · 更换地址不会沿用旧 Key'
  }
  models.onchange = () => {
    if (!models.value) return
    model.value = models.value
    model.oninput()
  }
  model.oninput = () => {
    models.value = model.value
    status.classList.remove('danger')
    status.textContent = '尚未保存 · 可先测试，再保存并应用'
  }
  const actions = el('div', 'provider-actions')
  actions.append(button('测试连接', () => request('test'), null, 'soft probe'))
  actions.append(button('实测移鼠', () => request('measure'), null, 'soft measure'))
  actions.append(button('保存视觉设置', () => request('save'), null, 'primary-save'))
  if (saved.source === 'disk' || saved.source === 'session' || saved.warning) {
    const clear = button(
      '清除配置',
      () => {
        if (clear.dataset.confirm) return request('clear')
        clear.dataset.confirm = 'true'
        clear.textContent = '确认清除'
        status.textContent = '仅移除此服务的本机配置和 Key，恢复可用的环境变量。'
        clear.onblur = () => {
          delete clear.dataset.confirm
          clear.textContent = '清除配置'
        }
      },
      null,
      'danger',
    )
    flags.append(clear)
  }
  form.append(
    box,
    reasoning,
    flags,
    el('div', 'muted', '测试会发送合成图，可能计费。实测会移鼠至面板中心，不点击。'),
    actions,
    status,
  )
  async function request(action) {
    if (busy) return
    if (action !== 'clear' && !key.value.trim() && (!saved.hasKey || key.value !== '')) {
      status.classList.add('danger')
      status.textContent = '请填写 API Key'
      key.focus()
      return
    }
    const value =
      action === 'clear'
        ? { role }
        : {
            role,
            url: url.value,
            model: model.value,
            key: key.value,
            temporary: temporary.checked,
            preheat: preheat.checked,
            protocol: protocol.value,
          }
    const controls = Array.from(panel.querySelectorAll('input,button,select')).filter(
      (c) => !c.disabled,
    )
    for (const item of controls) item.disabled = true
    working(true)
    const start = performance.now()
    status.classList.remove('danger')
    status.textContent =
      action === 'models'
        ? '正在获取可用模型 · Esc 取消'
        : action === 'measure'
          ? '正在测试，保持鼠标不动 · Esc 停止'
          : action === 'test'
            ? '正在测试连接 · Esc 停止'
            : '正在应用配置…'
    const response = await wing.call('provider:' + action, value)
    const total = performance.now() - start
    value.key = ''
    working(false)
    for (const item of controls) item.disabled = false
    const saving = action === 'clear' || action === 'save'
    if (!response.error && saving) data.provider = response.data
    if (!form.isConnected) return
    if (response.error) {
      if (action === 'models') invalidate()
      status.classList.add('danger')
      status.textContent =
        response.error +
        (/HTTP 401|HTTP 403/.test(response.error)
          ? ' · 请检查 Key 和权限'
          : /HTTP 404/.test(response.error)
            ? action === 'models'
              ? ' · 服务可能不提供列表，可手动填写 ID'
              : ' · 请检查地址和模型 ID'
            : '')
      return
    }
    if (saving) {
      key.value = ''
      return providerForm(
        form,
        role,
        action === 'clear'
          ? '此服务的本机配置已清除'
          : temporary.checked
            ? '已应用 · 退出后恢复之前的配置'
            : '已保存并应用 · 无需重启',
      )
    }
    if (action === 'models') {
      const placeholder = new Option('请选择模型（' + response.data.length + '）', '')
      placeholder.disabled = true
      const options = document.createDocumentFragment()
      options.append(placeholder)
      if (model.value && !response.data.includes(model.value))
        options.append(new Option(model.value + '（手动）', model.value))
      for (const id of response.data) options.append(new Option(id, id))
      models.replaceChildren(options)
      models.value = model.value
      model.hidden = true
      models.hidden = edit.hidden = false
      fetch.textContent = '刷新'
      models.focus()
      status.textContent =
        '已获取 ' + response.data.length + ' 个模型 · ' + '请选择支持图像输入的模型'
      return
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
}
