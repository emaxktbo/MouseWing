const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  safeStorage,
  globalShortcut,
  ipcMain,
  screen,
  shell,
  dialog,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const { Store } = require('./store.cjs')
const { local } = require('./commands.cjs')
const { providers } = require('./provider.cjs')
const { chat } = require('./chat.cjs')

const smoke = !app.isPackaged && process.argv.includes('--smoke')
const page = path.join(__dirname, 'ui', 'index.html')
const icon = path.join(__dirname, '..', 'assets', 'wing.png')
let win,
  tray,
  store,
  pending,
  registered = false,
  quitting = false
let provider, desktopControl
app.setName('MouseWing')
if (smoke) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mousewing-test-')))
app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal')

function show() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  const area = (
    process.platform === 'linux' && process.env.WAYLAND_DISPLAY
      ? screen.getPrimaryDisplay()
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  ).workArea
  const [width, height] = win.getSize()
  win.setPosition(
    area.x + Math.round((area.width - width) / 2),
    area.y + Math.max(0, Math.min(Math.round(area.height * 0.23), area.height - height)),
  )
  if (process.platform === 'darwin' && app.isHidden()) app.show()
  win.show()
  win.focus()
  win.webContents.send('focus-input')
}

function shortcut() {
  if (smoke) return
  globalShortcut.unregisterAll()
  const key = store.data.settings.shortcut
  registered = false
  if (key !== 'off') {
    try {
      registered = globalShortcut.register(key, () => (win.isFocused() ? win.hide() : show()))
    } catch {
      registered = false
    }
  }
}
function snapshot() {
  return {
    ...store.data,
    registered,
    provider: provider.status(),
    mac: process.platform === 'darwin',
  }
}
async function run(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 4000)
    throw Error('请输入 1 到 4000 个字符')
  input = input.trim()
  if (/^\/(?:type|move|click|right|key|scroll|screen|do)(?:\s|$)/i.test(input))
    throw Error('请在屏幕面板内执行控制指令')
  const controller = new AbortController()
  pending = controller
  try {
    const question = input.match(/^\/ask\s+(.+)$/i)
    const model = provider.chat()
    let output, kind
    if (question) {
      if (!model) throw Error('请在「API 设置」中配置问答模型和 API Key。此消息未发送。')
      kind = 'chat'
      output = await chat(
        model,
        question[1],
        store.data.settings.record
          ? store.current.entries.filter((entry) => entry.context === model.context)
          : [],
        controller.signal,
        (chunk) => win.webContents.send('chunk', chunk),
      )
    } else {
      if (/^\/ask$/i.test(input)) throw Error('请在 /ask 后输入问题')
      const result = local(input)
      if (result?.folder) {
        const error = await shell.openPath(app.getPath(result.folder))
        if (error) throw Error('无法打开目录，请确认该目录存在')
      }
      kind = result ? 'local' : 'note'
      if (!result && !store.data.settings.record)
        throw Error('历史记录已关闭，未保存笔记。输入 /help 查看可用指令。')
      output = result?.text ?? '已记到当前会话'
    }
    if (controller.signal.aborted) throw Error('已停止')
    store.append(input, output, kind, kind === 'chat' ? model.context : undefined)
    return { ...snapshot(), output }
  } finally {
    pending = null
  }
}

function handle(event, action, value) {
  if (event.sender !== win.webContents || event.senderFrame.url !== pathToFileURL(page).href)
    throw Error('拒绝未知页面')
  if (action === 'desktop:input' || action === 'run' || action === 'rename') {
    const text =
      action === 'rename'
        ? value?.name
        : action === 'desktop:input' && typeof value === 'object'
          ? value?.text
          : value
    if (provider.containsKey(text)) throw Error('请勿在指令或历史中输入 API Key')
  }
  if (typeof action === 'string' && action.startsWith('desktop:'))
    return desktopControl.handle(action, value)
  if (action === 'state') return snapshot()
  if (action === 'stop') return pending?.abort()
  if (action === 'hide') return tray || registered ? win.hide() : win.minimize()
  if (action === 'quit') return app.quit()
  if (action === 'size') {
    if (!Number.isInteger(value)) return
    const bounds = win.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const height = Math.min(520, area.height, Math.max(84, value))
    win.setBounds({
      ...bounds,
      height,
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    })
    return
  }
  if (pending) throw Error('请先停止当前任务')
  if (
    [
      'provider:save',
      'provider:clear',
      'provider:test',
      'provider:measure',
      'provider:models',
    ].includes(action)
  ) {
    const controller = (pending = new AbortController())
    return (async () => {
      if (action === 'provider:save' || action === 'provider:clear') {
        if (action === 'provider:save') await provider.save(value)
        else await provider.clear(value.role)
        const applied = value.role === 'vision' ? provider.vision() : provider.chat()
        if (value.role === 'vision') desktopControl.setVision(applied)
        if (action === 'provider:save' && applied?.preheat) applied.channel.warm()
        return provider.status()
      }
      if (action === 'provider:models') return provider.models(value, controller.signal)
      const options = provider.probe(value)
      if (value.role === 'chat') {
        if (action === 'provider:measure') throw Error('问答服务不支持移鼠测试')
        const start = performance.now()
        try {
          await chat(
            options,
            'Reply with OK.',
            [],
            AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
            () => {},
          )
        } catch (error) {
          if (controller.signal.aborted) throw Error('已取消')
          throw error
        }
        return { ms: performance.now() - start }
      }
      const move =
        action === 'provider:measure' ? desktopControl.prepareMove(controller.signal) : null
      const result = await require('./vision.cjs').probe(
        options,
        nativeImage,
        controller.signal,
        !!move,
      )
      if (result.hit && move) result.move = await move()
      return result
    })().finally(() => {
      pending = null
    })
  }
  if (action === 'run') return run(value)
  store.change(action, value)
  if (action === 'setting' && value.key === 'top') win.setAlwaysOnTop(value.value)
  if (action === 'setting' && value.key === 'shortcut') shortcut()
  return snapshot()
}

async function start() {
  store = new Store(path.join(app.getPath('userData'), 'sessions.json'))
  provider = providers(
    path.join(app.getPath('userData'), 'model-provider.json'),
    safeStorage,
    smoke ? {} : process.env,
  )
  await provider.load()
  const width = Math.min(692, screen.getPrimaryDisplay().workArea.width)
  win = new BrowserWindow({
    width,
    height: 84,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: store.data.settings.top,
    icon,
    title: 'MouseWing',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      offscreen: smoke,
      backgroundThrottling: !smoke,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const fixture = smoke ? require('../tests/fixture.cjs')(BrowserWindow) : null
  if (fixture) fixture.endpoint = (await fixture.vision()).url.href
  const vision = provider.vision()
  desktopControl = require('./desktop.cjs').desktop(win, { fixture, vision })
  win.on('hide', () => {
    pending?.abort()
    if (!win.isDestroyed()) win.webContents.send('clear-form')
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('close', (event) => {
    if (!quitting && (tray || registered)) {
      event.preventDefault()
      win.hide()
    }
  })
  ipcMain.handle('mw', async (...args) => {
    try {
      return { data: await handle(...args) }
    } catch (e) {
      return { error: e.name === 'AbortError' ? '已停止' : e.message }
    }
  })
  if (!smoke) {
    Menu.setApplicationMenu(
      process.platform === 'darwin'
        ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }])
        : null,
    )
    try {
      tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 18, height: 18 }))
      tray.setToolTip('MouseWing')
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '打开 MouseWing', click: show },
          { type: 'separator' },
          { role: 'quit', label: '退出' },
        ]),
      )
      tray.on('click', show)
    } catch {
      tray = null
    }
    shortcut()
  }
  await win.loadFile(page)
  if (smoke) {
    await require('../tests/smoke.cjs')(win, fixture)
    app.exit(0)
  } else show()
}

if (!smoke && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('before-quit', () => {
    quitting = true
    provider?.close()
    pending?.abort()
  })
  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('activate', show)
  app.on('second-instance', show)
  app
    .whenReady()
    .then(start)
    .catch((e) => {
      if (smoke) console.error(e)
      else dialog.showErrorBox('MouseWing', e.message)
      app.exit(1)
    })
}
