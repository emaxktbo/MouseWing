const $ = (selector) => document.querySelector(selector)
const input = $('#input'),
  panel = $('#panel'),
  send = $('#submit')
const media = matchMedia('(prefers-color-scheme: dark)')
const tabs = { desktop: '屏幕与控制', history: '历史记录', sessions: '会话管理', settings: '设置' }
let data,
  page = '',
  busy = false,
  index = -1,
  draft = ''
const current = () => data.sessions.find((s) => s.id === data.active)
const title = (s) => s.name || s.entries.at(-1)?.input.slice(0, 25) || '新会话'
const time = (at) =>
  new Date(at).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
function el(tag, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
function icon(node, name, label) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  node.prepend(svg)
  node.title = label
  node.setAttribute('aria-label', label)
}
function button(label, fn, symbol, cls = '') {
  const b = el('button', cls || (symbol ? 'icon' : ''), symbol && !cls ? '' : label)
  if (symbol) icon(b, symbol, label)
  b.onclick = fn
  return b
}
function applyTheme() {
  const mode = data.settings.theme
  document.documentElement.classList.toggle(
    'dark',
    mode === 'dark' || (mode === 'system' && media.matches),
  )
}
media.onchange = applyTheme
new ResizeObserver(() =>
  wing.call('size', Math.ceil($('main').getBoundingClientRect().height) + 16),
).observe($('main'))

function display(next = '') {
  if (page === 'desktop') closeDesktop()
  if (page === 'provider')
    panel.querySelectorAll('input[type=password]').forEach((c) => {
      c.value = ''
    })
  page = next
  panel.replaceChildren()
  panel.hidden = !next
  panel.scrollTop = 0
  document
    .querySelectorAll('nav button')
    .forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === next))
  if (!next) input.focus()
}
function heading(label, ...actions) {
  const box = el('div', 'head')
  const name = el('span', 'fill', label)
  name.title = label
  box.append(name, ...actions)
  if (!busy) box.append(button('收起', () => display(), 'close'))
  panel.append(box)
}
function answer(label, text, error = false) {
  display('answer')
  heading(label)
  const body = el('div', 'answer' + (error ? ' danger' : ''), text)
  body.setAttribute('role', 'status')
  panel.append(body)
}
async function update(action, value) {
  const result = await wing.call(action, value)
  if (result.error) {
    answer('未完成', result.error, true)
    return false
  }
  data = result.data
  applyTheme()
  index = -1
  return true
}
function confirmAction(message, action, back) {
  display('confirm')
  heading(message)
  const row = el('div', 'footer')
  row.append(button('取消', back), button('确认删除', action, null, 'danger'))
  panel.append(row)
}
function historyView(filter = '') {
  display('history')
  heading('历史记录 · 全部会话')
  const search = el('input')
  search.id = 'filter'
  search.placeholder = '搜索内容或会话名称'
  search.value = filter
  search.setAttribute('aria-label', search.placeholder)
  const list = el('div', 'list')
  const entries = data.sessions
    .flatMap((s) => s.entries.map((e) => ({ ...e, session: s })))
    .sort((a, b) => b.at - a.at)
  function render() {
    const query = search.value.trim().toLowerCase()
    list.replaceChildren()
    const matches = entries.filter(
      (e) =>
        !query ||
        [e.input, e.output, title(e.session)].some((v) => v.toLowerCase().includes(query)),
    )
    if (!matches.length)
      list.append(el('div', 'empty', query ? '没有匹配的记录' : '还没有历史记录'))
    function more(start) {
      for (const entry of matches.slice(start, start + 30)) {
        const row = el('div', 'row')
        const body = button(
          '',
          async () => {
            if (entry.session.id !== data.active && !(await update('switch', entry.session.id)))
              return
            input.value = entry.input
            answer(title(entry.session), entry.kind === 'note' ? entry.input : entry.output)
            input.focus()
            input.select()
          },
          null,
          'body',
        )
        body.append(
          el('span', '', entry.input),
          el(
            'small',
            '',
            time(entry.at) +
              '  ·  ' +
              title(entry.session) +
              (entry.kind === 'note' ? '' : '  ·  ' + entry.output.slice(0, 100)),
          ),
        )
        const remove = button(
          '删除记录',
          () =>
            confirmAction(
              '删除这条记录？',
              async () => {
                if (await update('forget', { session: entry.session.id, id: entry.id }))
                  historyView(search.value)
              },
              () => historyView(search.value),
            ),
          'delete',
        )
        row.append(body, remove)
        list.append(row)
      }
      if (matches.length > start + 30) {
        const next = button('加载更多', () => {
          next.remove()
          more(start + 30)
        })
        list.append(next)
      }
    }
    more(0)
  }
  search.oninput = render
  panel.append(search, list)
  render()
  search.focus()
}
async function newSession() {
  if (!(await update('new'))) return
  input.value = ''
  display()
}
function sessionsView() {
  display('sessions')
  heading('会话管理', button('新会话', newSession, 'plus', 'soft'))
  const list = el('div', 'list')
  for (const s of data.sessions) {
    const active = s.id === data.active
    const row = el('div', 'row' + (active ? ' active' : ''))
    const body = button(
      '',
      async () => {
        if (await update('switch', s.id)) {
          input.value = ''
          historyForSession()
        }
      },
      null,
      'body',
    )
    body.append(
      el('span', '', title(s)),
      el(
        'small',
        '',
        (active ? '当前会话  ·  ' : '') +
          s.entries.length +
          ' 条记录 · ' +
          taskLevels[s.ai.permission][0] +
          ' · 思考 ' +
          thinkingTitles[s.ai.thinking],
      ),
    )
    const edit = button(
      '重命名',
      () => {
        const name = el('input')
        name.maxLength = 60
        name.value = title(s)
        name.setAttribute('aria-label', '会话名称')
        const save = async () => {
          if (await update('rename', { id: s.id, name: name.value })) sessionsView()
        }
        name.onkeydown = (e) => {
          if (!e.isComposing && e.key === 'Enter') save()
        }
        row.replaceChildren(
          name,
          button('保存', save, 'tick'),
          button('取消', sessionsView, 'close'),
        )
        name.select()
      },
      'edit',
    )
    const remove = button(
      '删除会话',
      () =>
        confirmAction(
          '删除「' + title(s) + '」和其中的记录？',
          async () => {
            if (await update('remove', s.id)) {
              input.value = ''
              sessionsView()
            }
          },
          sessionsView,
        ),
      'delete',
    )
    const ai = button('AI 设置', () => sessionSettings(s.id), null, 'session-ai')
    ai.title = '配置「' + title(s) + '」的权限和思考等级'
    row.append(body, ai, edit, remove)
    list.append(row)
  }
  panel.append(list)
}
function historyForSession() {
  const s = current()
  display('session')
  heading(
    title(s),
    button('AI 设置', () => sessionSettings(s.id), null, 'session-ai'),
    button('所有会话', sessionsView),
  )
  const list = el('div', 'list')
  if (!s.entries.length) list.append(el('div', 'empty', '输入第一条指令或笔记'))
  for (const e of s.entries) {
    const row = el('div', 'row')
    const body = button(
      '',
      () => {
        input.value = e.input
        answer(title(s), e.kind === 'note' ? e.input : e.output)
        input.focus()
        input.select()
      },
      null,
      'body',
    )
    body.append(
      el('span', '', e.input),
      el('small', '', time(e.at) + (e.kind === 'note' ? '' : '  ·  ' + e.output.slice(0, 100))),
    )
    row.append(body)
    list.append(row)
  }
  panel.append(list)
  input.focus()
}
const taskLevels = [
  ['仅建议', '只显示建议，不执行鼠标或键盘操作。'],
  ['逐步确认', '每次发送画面和执行动作前都要确认。'],
  ['自动浏览', '自动移动和滚动，点击或按键前需要确认。'],
  ['自动导航', '允许导航点击、受限按键和指定的搜索输入。'],
]

const thinkingTitles = {
  default: '模型默认',
  auto: '自动调节',
  low: '低',
  medium: '中',
  high: '高',
}
function saveSessionOption(id, key, value) {
  return update('session:ai', { id, key, value })
}
function sessionSettings(id) {
  const s = data.sessions.find((item) => item.id === id)
  if (!s) return sessionsView()
  display('session-settings')
  heading('AI 设置 · ' + title(s), button('返回会话', sessionsView))
  sessionOptions(id)
  panel.append(
    el(
      'div',
      'muted session-hint',
      '更改会自动保存，只对这个会话生效。自动调节会根据任务复杂度和重试情况调整思考等级。',
    ),
  )
}
function sessionOptions(id) {
  function group(label, key, items, descriptions) {
    const row = el('div', 'choice permission-choice')
    const options = el('div', 'segments')
    options.setAttribute('role', 'group')
    options.setAttribute('aria-label', label)
    const note = el('small')
    note.setAttribute('aria-live', 'polite')
    function refresh() {
      const s = data.sessions.find((item) => item.id === id)
      if (!s) return
      const selected = s.ai[key]
      for (const b of options.children)
        b.setAttribute('aria-pressed', b.dataset[key] === String(selected))
      if (descriptions) note.textContent = descriptions(selected)
    }
    for (const [value, name] of items) {
      const b = button(name, async () => {
        if (await saveSessionOption(id, key, value)) refresh()
      })
      b.dataset[key] = value
      if (descriptions) b.title = descriptions(value)
      options.append(b)
    }
    row.append(el('strong', '', label), options)
    if (descriptions) row.append(note)
    refresh()
    panel.append(row)
  }
  group(
    'AI 操作权限',
    'permission',
    taskLevels.map(([name], i) => [i, name]),
    (v) => taskLevels[v][1] + ' 自动操作每次都需授权。',
  )
  group('思考等级', 'thinking', Object.entries(thinkingTitles))
}
function settingsView() {
  display('settings')
  heading('设置', button('会话管理', sessionsView))
  panel.append(el('small', 'scope-name', '仅当前会话 · ' + title(current())))
  sessionOptions(data.active)
  panel.append(el('small', 'scope-name', '所有会话共用'))
  function choice(label, key, options, note) {
    const row = el('label', 'choice')
    const name = el('span', '', label)
    if (note) name.append(el('small', '', note))
    const control = el(options ? 'select' : 'input')
    if (options) {
      for (const [key, value] of Object.entries(options)) control.add(new Option(value, key))
      control.value = data.settings[key]
    } else {
      control.type = 'checkbox'
      control.checked = data.settings[key]
    }
    control.onchange = async () => {
      const value = options ? control.value : control.checked
      if (await update('setting', { key, value })) settingsView()
    }
    control.setAttribute('aria-label', label)
    row.append(name, control)
    panel.append(row)
  }
  const row = el('div', 'choice')
  const name = el('span', '', '模型服务')
  const info = data.provider
  for (const [role, label] of [['vision', '视觉']]) {
    const profile = info[role]
    name.append(
      el(
        'small',
        '',
        label +
          ' · ' +
          (profile.warning ||
            (profile.url ? profile.model + ' · ' + new URL(profile.url).host : '未配置')),
      ),
    )
  }
  row.append(
    name,
    button('API 设置', () => providerView(), null, 'soft configure'),
  )
  panel.append(row)
  const mod = data.mac ? '⌘' : 'Ctrl'
  const appearance = el('div', 'choice')
  const themes = el('div', 'segments')
  for (const [key, label] of [
    ['light', '白色'],
    ['dark', '黑色'],
    ['system', '跟随系统'],
  ]) {
    const item = button(label, async () => {
      if (await update('setting', { key: 'theme', value: key })) settingsView()
    })
    item.dataset.theme = key
    item.setAttribute('aria-pressed', key === data.settings.theme)
    themes.append(item)
  }
  appearance.append(el('span', '', '外观'), themes)
  panel.append(appearance)
  choice(
    '全局唤起',
    'shortcut',
    {
      'CommandOrControl+Shift+Space': mod + ' + Shift + Space',
      'Alt+Space': 'Alt + Space',
      'CommandOrControl+Alt+M': mod + ' + Alt + M',
      off: '关闭',
    },
    !data.registered && data.settings.shortcut !== 'off'
      ? '注册失败，快捷键可能被占用或系统不支持'
      : '',
  )
  choice('窗口置顶', 'top')
  choice('保存历史记录', 'record', null, '仅保存在本机，每个会话保留最近 200 条')
  const timing = el('div', 'choice')
  timing.append(
    el('span', '', '最近操作'),
    el('span', 'muted', lastTiming || '执行桌面指令后显示耗时'),
  )
  panel.append(timing)
  const foot = el('div', 'footer')
  foot.append(
    button(
      '清空历史记录',
      () =>
        confirmAction(
          '清空所有会话中的记录？会话名称将保留。',
          async () => {
            if (await update('clear')) {
              input.value = ''
              settingsView()
            }
          },
          settingsView,
        ),
      null,
      'danger',
    ),
    button('退出 MouseWing', () => wing.call('quit')),
  )
  panel.append(foot)
}
function toggle(tab) {
  if (busy) return
  if (page === tab) return display()
  ;({ desktop: desktopView, history: historyView, sessions: sessionsView, settings: settingsView })[
    tab
  ]()
}
function working(value) {
  busy = value
  input.readOnly = value
  document.querySelectorAll('nav button').forEach((b) => (b.disabled = value))
  send.replaceChildren()
  icon(send, value ? 'stop' : 'send', value ? '停止' : '提交')
}
async function submit() {
  if (busy) return wing.call('stop')
  if (page === 'desktop') return desktopSubmit()
  const text = input.value.trim()
  if (/^\/(?:do|screen|move|right|click|scroll|key|type)(?:\s|$)/i.test(text)) {
    input.value = ''
    return desktopView(text.replace(/^\/(?:screen|do)(?:\s+|$)/i, ''))
  }
  if (!text) return input.focus()
  working(true)
  answer('正在处理…', '')
  const result = await wing.call('run', text)
  working(false)
  if (result.data?.task) {
    input.value = ''
    return desktopView(text, true)
  }
  if (result.error) answer('未完成', result.error, true)
  else {
    data = result.data
    input.value = ''
    index = -1
    answer(title(current()), data.output)
  }
  input.focus()
}
input.oninput = () => {
  if (page === 'desktop') live?.decision?.cancel()
  index = -1
  if (page && !busy && page !== 'desktop') display()
}
input.onkeydown = (e) => {
  if (e.isComposing || busy) return
  if (e.key === 'Enter') submit()
  if (page === 'desktop') return
  if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault()
    if (index === -1) draft = input.value
    index = Math.min(
      current().entries.length - 1,
      Math.max(-1, index + (e.key === 'ArrowUp' ? 1 : -1)),
    )
    input.value = index < 0 ? draft : current().entries[index].input
  }
}
document.onkeydown = (e) => {
  if (e.isComposing || !data) return
  if (e.key === 'Escape') {
    if (busy) wing.call('stop')
    else if (page) display()
    else wing.call('hide')
  }
  if ((!e.ctrlKey && !e.metaKey) || busy) return
  const action = {
    n: newSession,
    d: () => toggle('desktop'),
    ',': () => toggle('settings'),
    k: () => toggle('history'),
    j: () => toggle('sessions'),
  }[e.key.toLowerCase()]
  if (action) {
    e.preventDefault()
    action()
  }
}
wing.clearForm(() => {
  if (page === 'provider') display()
})
wing.focus(() => {
  if (!busy) input.focus()
})
async function init() {
  if (!(await update('state'))) return
  for (const [tab, label] of Object.entries(tabs)) {
    const b = button(label, () => toggle(tab), tab)
    b.dataset.tab = tab
    $('nav').append(b)
  }
  send.onclick = submit
  input.focus()
  if (data.startInSettings) settingsView()
  document.body.dataset.ready = 'true'
}
init()
