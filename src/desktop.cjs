const path = require('node:path')
const { app, desktopCapturer, globalShortcut, screen, systemPreferences } = require('electron')
const { parseAction, targetPoint, perform, nativeTarget, moveVerified } = require('./control.cjs')

const { namedAction, lookupPath, scan, controlFinder } = require('./access.cjs')
const { intent } = require('./intent.cjs')
const { regionBounds } = require('./ui/region.js')
const { planner } = require('./vision.cjs')

const panicKey = 'CommandOrControl+Shift+F12'
const wayland =
  process.platform === 'linux' &&
  (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
function nativeInput() {
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(true)) {
    throw Error('请在系统设置 → 隐私与安全性 → 辅助功能中允许 MouseWing，随后重试')
  }
  if (wayland && process.env.DISPLAY)
    throw Error('当前为混合 Wayland 会话，无法保证只发送一次输入。请在 X11 会话中控制。')
  try {
    const target = nativeTarget(process.platform, process.arch)
    const { Enigo } = app.isPackaged
      ? require(path.join(process.resourcesPath, 'enigo.' + target + '.node'))
      : require('@touchifyapp/enigo-' + target)
    return Enigo.create()
  } catch {
    throw Error(
      process.platform === 'linux'
        ? '输入接口不可用，请检查图形会话和 libxkbcommon，建议使用 X11'
        : '无法初始化原生输入，请检查程序和系统权限',
    )
  }
}

// This object is bound to one trusted window. No driver is created at app startup.
function desktop(win, { fixture = null, vision = null } = {}) {
  let plan = planner(vision)
  let warmed = false
  const finder = controlFinder(
    fixture ? fixture.lookup : (query, signal) => scan(lookupPath(app.isPackaged), query, signal),
    (point) => (fixture || process.platform === 'darwin' ? point : screen.screenToDipPoint(point)),
  )
  function cancel() {
    finder.cancel()
    plan.cancel()
  }
  let selected,
    driver,
    timer,
    emergency = false,
    generation = 0,
    transferring = false,
    executing = false
  const session = win.webContents.session
  const displays = () => (fixture ? [fixture.display] : screen.getAllDisplays())
  const resolve = (id) => displays().find((d) => String(d.id) === id)
  const active = () => !win.isDestroyed() && (!!fixture || (win.isVisible() && !win.isMinimized()))
  const focused = () => !!fixture || win.isFocused()
  function end(notify = true) {
    cancel()
    plan.clear()
    generation++
    selected = driver = undefined
    clearTimeout(timer)
    if (emergency) globalShortcut.unregister(panicKey)
    emergency = false
    if (notify && !win.isDestroyed()) win.webContents.send('desktop-ended')
  }
  function timeout() {
    clearTimeout(timer)
    timer = setTimeout(() => end(), 180000)
  }
  function watch() {
    if (!emergency && !fixture) {
      try {
        emergency = globalShortcut.register(panicKey, () => end())
      } catch {
        emergency = false
      }
    }
  }

  const canCapture = (wc, permission) =>
    permission === 'display-capture' && wc === win.webContents && !!selected && active()
  session.setPermissionCheckHandler(canCapture)
  session.setPermissionRequestHandler((wc, permission, reply) => reply(canCapture(wc, permission)))
  session.setDisplayMediaRequestHandler(async (request, grant) => {
    if (
      !active() ||
      !focused() ||
      !request.userGesture ||
      request.audioRequested ||
      !request.videoRequested ||
      request.frame !== win.webContents.mainFrame ||
      !selected
    )
      return grant({})
    if (fixture) return grant({ video: fixture.source.webContents.mainFrame })
    const epoch = generation
    let source
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      })
      source = wayland ? sources[0] : sources.find((s) => s.display_id === selected)
      if (!source && sources.length === 1 && displays().length === 1) source = sources[0]
    } catch {
      /* A cancelled system picker must not fall back to another screen. */
    }
    if (epoch !== generation || !source || !active()) return grant({})
    grant({ video: source })
  })
  win.on('hide', () => {
    if (!transferring && !executing) end()
  })
  for (const event of ['minimize', 'closed']) win.on(event, () => end())
  if (!fixture) {
    for (const event of ['display-added', 'display-removed']) screen.on(event, () => end())
    screen.on('display-metrics-changed', (_event, display, changed) => {
      if (
        String(display.id) === selected &&
        changed.some((k) => ['bounds', 'scaleFactor', 'rotation'].includes(k))
      )
        end()
    })
  }
  win.webContents.on('did-start-navigation', () => end(false))
  win.webContents.on('render-process-gone', () => end(false))
  app.on('before-quit', () => end(false))
  const { powerMonitor } = require('electron')
  for (const event of ['suspend', 'lock-screen']) powerMonitor.on(event, () => end())

  async function handle(action, value) {
    if (action === 'desktop:end') {
      end(false)
      return
    }
    if (action === 'desktop:list') {
      const primary = screen.getPrimaryDisplay()
      return {
        wayland,
        displays: displays().map((d) => ({
          id: String(d.id),
          name: d.label || '显示器 ' + (displays().findIndex((x) => x.id === d.id) + 1),
          primary: d.id === primary.id,
          width: d.bounds.width,
          height: d.bounds.height,
        })),
      }
    }
    if (action === 'desktop:clear-cache') return plan.clear()
    if (action === 'desktop:cancel') return cancel()
    if (!active() || !focused() || transferring || executing) throw Error('请先激活 MouseWing')
    if (action === 'desktop:select') {
      if (!resolve(value)) throw Error('屏幕已断开')
      end(false)
      selected = value
      if (vision?.preheat) vision.channel.warm()
      if (!warmed && !fixture && !wayland) {
        warmed = true
        void scan(lookupPath(app.isPackaged), null, new AbortController().signal).then(
          (reply) => {
            warmed = reply === 'READY'
          },
          () => {
            warmed = false
          },
        )
      }
      watch()
      return { emergency }
    }
    if (action === 'desktop:disable') {
      cancel()
      plan.clear()
      driver = undefined
      clearTimeout(timer)
      return
    }
    if (!selected || !resolve(selected)) throw Error('请重新选择屏幕')
    if (action === 'desktop:enable') {
      driver = fixture ? fixture.driver : nativeInput()
      timeout()
      return true
    }
    if (!driver) throw Error('请先启用控制')
    const display = resolve(selected)
    function panelRect() {
      if (fixture || wayland) return null
      const rect = win.getBounds()
      return { ...rect, x: rect.x - display.bounds.x, y: rect.y - display.bounds.y }
    }
    if (action === 'desktop:mask') return panelRect()
    if (action === 'desktop:cache') return plan.lookup(value, display.bounds)
    if (action === 'desktop:decide') return plan.decide(value, display.bounds)
    let command, next, verifyMs
    if (action === 'desktop:confirm-control') {
      const epoch = generation
      ;({ command, verifyMs } = await finder.take(value))
      if (!active() || !focused() || !driver || epoch !== generation || executing || transferring)
        throw Error('窗口状态已改变，请重新提交')
    } else if (action === 'desktop:approve') {
      ;({ command, next } = plan.take(value))
    } else if (action === 'desktop:input') {
      cancel()
      const region = value?.region ? regionBounds(value.region, display.bounds) : null
      if (region) value = value.text
      const raw = intent(value, display.bounds, process.platform, panelRect())
      if (!raw) {
        const query = namedAction(value)
        if (query && (!wayland || fixture)) {
          const result = await finder.find(query, display.bounds)
          if (!active() || !focused() || !driver) {
            cancel()
            throw Error('窗口状态已改变，请重新提交')
          }
          if (result.state === 'native') {
            const { x, y } = result.command
            if (
              !region ||
              (x >= region.x &&
                y >= region.y &&
                x < region.x + region.width &&
                y < region.y + region.height)
            )
              return result
            finder.cancel()
            result.reason = '系统控件位于选区外'
          }
          if (!vision) throw Error(result.reason + ' · 可在预览中手动选点或配置视觉模型')
          return { ...plan.prepare(value), reason: result.reason, lookup: result.ms }
        }
        return plan.prepare(value)
      }
      command = parseAction(raw)
    } else throw Error('未知操作')
    let point
    if ('x' in command) {
      if (!fixture && process.platform === 'win32' && display.id !== screen.getPrimaryDisplay().id)
        throw Error('当前 Windows 驱动仅支持在主屏定位，请切换至主屏')
      if (!fixture && wayland && command.kind !== 'move')
        throw Error('当前 Wayland 无法读回指针位置，已停止定位点击')
      if (!fixture && wayland && (displays().length !== 1 || display.scaleFactor !== 1))
        throw Error('Wayland 多屏或缩放坐标不可验证，请使用单屏 100% 缩放或 X11')
      point = targetPoint(
        command,
        display.bounds,
        (p) =>
          fixture || process.platform === 'darwin' || wayland ? p : screen.dipToScreenPoint(p),
        fixture ? null : win.getBounds(),
      )
    }
    timeout()
    const input = driver
    // Keyboard actions go to the previously active application. Never type into the bar.
    const handoff = ['key', 'type'].includes(command.kind)
    if (handoff && !fixture) {
      const epoch = generation
      transferring = true
      try {
        const blurred = new Promise((resolve) => {
          const done = (ok = true) => {
            clearTimeout(deadline)
            win.off('blur', done)
            resolve(ok)
          }
          const deadline = setTimeout(() => done(false), 200)
          win.once('blur', done)
        })
        win.hide()
        if (process.platform === 'darwin') app.hide()
        if (
          !(await blurred) ||
          epoch !== generation ||
          win.isDestroyed() ||
          win.isFocused() ||
          win.isVisible()
        )
          throw Error('焦点未转移，操作已取消')
      } catch (error) {
        end()
        if (!win.isDestroyed() && epoch + 1 === generation) {
          if (process.platform === 'darwin') app.show()
          win.show()
        }
        throw error
      } finally {
        transferring = false
      }
    }
    const started = performance.now()
    executing = true
    try {
      await perform(
        input,
        command,
        point,
        () =>
          driver === input &&
          !win.isDestroyed() &&
          (handoff ? fixture || (!win.isVisible() && !win.isFocused()) : active() && focused()),
      )
      if (handoff) end()
      return {
        ms: performance.now() - started,
        verifyMs,
        handoff,
        next: !handoff && driver === input ? next?.() : undefined,
      }
    } catch {
      driver = undefined
      if (handoff) {
        end()
        if (process.platform === 'darwin') app.show()
        win.show()
      }
      throw Error('原生输入失败或鼠标位置已变化，控制已停用')
    } finally {
      executing = false
      if (!handoff && !active()) end()
    }
  }
  // Settings benchmark is restricted to a single verified movement inside
  // this window. Never dispatch a model-provided click or enable control.
  function prepareMove(signal) {
    if (!fixture && wayland) throw Error('Wayland 无法读回指针，请在 X11 下测速')
    const epoch = generation
    const valid = () =>
      !signal.aborted && active() && focused() && epoch === generation && !selected
    if (!valid()) throw Error('请先返回设置页')
    const input = fixture ? fixture.driver : nativeInput()
    const bounds = win.getContentBounds()
    const point = {
      x: bounds.x + Math.floor(bounds.width / 2),
      y: bounds.y + Math.floor(bounds.height / 2),
    }
    if (
      !fixture &&
      process.platform === 'win32' &&
      screen.getDisplayNearestPoint(point).id !== screen.getPrimaryDisplay().id
    )
      throw Error('请将面板移到主屏后再测速')
    const target = fixture || process.platform === 'darwin' ? point : screen.dipToScreenPoint(point)
    const [x, y] = input.getMousePosition()
    if (Math.abs(x - target.x) <= 1 && Math.abs(y - target.y) <= 1)
      throw Error('指针已在目标处，请先移开')
    return async () => {
      if (!valid()) throw Error('测速已取消')
      const [a, b] = input.getMousePosition()
      const next = win.getContentBounds()
      if (a !== x || b !== y || Object.keys(bounds).some((k) => bounds[k] !== next[k]))
        throw Error('鼠标或窗口已移动，请保持不动并重试')
      const start = performance.now()
      await moveVerified(input, target, valid)
      return performance.now() - start
    }
  }
  return {
    handle,
    end,
    prepareMove,
    setVision(options) {
      end(false)
      vision = options
      plan = planner(options)
    },
  }
}
module.exports = { desktop }
