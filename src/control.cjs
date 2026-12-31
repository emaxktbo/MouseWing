// Desktop commands have a separate path from notes, chat and history.
const keys = new Set(
  'enter return tab space esc escape backspace delete home end left right up down pageup pagedown'.split(
    ' ',
  ),
)
const modifiers = new Map([
  ['cmd', 'meta'],
  ['meta', 'meta'],
  ['win', 'meta'],
  ['ctrl', 'control'],
  ['control', 'control'],
  ['alt', 'alt'],
  ['option', 'alt'],
  ['shift', 'shift'],
])
function parseAction(raw, platform = process.platform) {
  if (typeof raw !== 'string' || raw.length > 600 || /[\x00-\x1f\x7f]/.test(raw))
    throw Error('只支持单行指令')
  const match = raw.match(/^\/(move|click|right|scroll|key|type) (.+)$/i)
  if (!match) throw Error('请使用 /move、/click、/right、/scroll、/key 或 /type')
  const kind = match[1].toLowerCase()
  const arg = match[2]
  if (kind === 'type') {
    if (arg.length > 256) throw Error('单次最多输入 256 个字符')
    return { kind, text: arg }
  }
  if (kind === 'key') {
    const parts = arg.trim().toLowerCase().split('+')
    let key = parts.pop()
    if (!keys.has(key) && !/^[a-z0-9]$/.test(key) && !/^f([1-9]|1[0-2])$/.test(key))
      throw Error('不支持此按键')
    const mods = parts.map((k) => modifiers.get(k))
    if (mods.length > 3 || mods.includes(undefined) || new Set(mods).size !== mods.length)
      throw Error('请检查组合键')
    if (platform === 'win32' && /^[a-z0-9]$/.test(key))
      key = /\d/.test(key) ? 'num' + key : key.toUpperCase()
    return { kind, mods, key }
  }
  if (kind === 'scroll') {
    const [steps, ...position] = arg.split(/ +/)
    if (position.length && (position.length !== 2 || !position.every((v) => /^\d{1,5}$/.test(v))))
      throw Error('请检查滚动目标坐标')
    if (!/^-?[1-9]\d?$/.test(steps) || Math.abs(Number(steps)) > 20)
      throw Error('滚动范围为 ±1 到 ±20 格')
    return {
      kind,
      steps: Number(steps),
      ...(position.length ? { x: Number(position[0]), y: Number(position[1]) } : {}),
    }
  }
  const coords = arg.trim().split(/ +/)
  if (coords.length !== 2 || !coords.every((v) => /^\d{1,5}$/.test(v)))
    throw Error('坐标格式示例 /move 320 200')
  return { kind, x: Number(coords[0]), y: Number(coords[1]) }
}

// Only locally generated navigation/copy templates can contain multiple chords.
function parseLocal(raw, platform = process.platform) {
  if (!Array.isArray(raw)) return parseAction(raw, platform)
  const keys = raw.map((step) => parseAction(step, platform))
  if (!keys.length || keys.length > 10 || keys.some((step) => step.kind !== 'key'))
    throw Error('本机组合操作无效')
  return { kind: 'keys', keys }
}

function targetPoint(action, bounds, convert, overlay) {
  const { x, y } = action
  if (x >= bounds.width || y >= bounds.height || x < 0 || y < 0) throw Error('目标超出所选屏幕')
  const p = { x: bounds.x + x, y: bounds.y + y }
  if (
    action.kind !== 'move' &&
    overlay &&
    p.x >= overlay.x &&
    p.y >= overlay.y &&
    p.x < overlay.x + overlay.width &&
    p.y < overlay.y + overlay.height
  )
    throw Error('目标被面板遮挡，请先拖开面板')
  return convert(p)
}

async function perform(driver, action, point, valid = () => true) {
  if (!valid()) throw Error('已停止')
  if (action.kind === 'keys') {
    for (const [i, chord] of action.keys.entries()) {
      if (i) await new Promise((resolve) => setImmediate(resolve))
      await perform(driver, chord, null, valid)
    }
    return
  }
  if (action.kind === 'type') {
    const chars = Array.from(action.text)
    for (let start = 0; start < chars.length; start += 24) {
      if (start) await new Promise((resolve) => setImmediate(resolve))
      if (!valid()) throw Error('已停止')
      driver.typeText(chars.slice(start, start + 24).join(''))
    }
    return
  }
  if (action.kind === 'scroll' && !point) return driver.scrollVertical(action.steps)
  if (action.kind === 'key') {
    const down = []
    try {
      for (const mod of action.mods) {
        driver.keyDown(mod)
        down.push(mod)
      }
      driver.keyPress(action.key)
    } finally {
      let failed = false
      for (const mod of down.reverse()) {
        try {
          driver.keyUp(mod)
        } catch {
          failed = true
        }
      }
      if (failed) throw Error('释放组合键失败')
    }
    return
  }
  if (action.kind === 'move') return driver.mouseMove(point.x, point.y)
  await moveVerified(driver, point, valid)
  if (!valid()) throw Error('已停止')
  if (action.kind === 'scroll') return driver.scrollVertical(action.steps)
  driver.mouseClick(action.kind === 'right' ? 'right' : 'left')
}

async function moveVerified(driver, point, valid) {
  if (!valid()) throw Error('已停止')
  const [beforeX, beforeY] = driver.getMousePosition()
  driver.mouseMove(point.x, point.y)
  // macOS posts the move asynchronously. Only wait if the old point is still
  // visible, and abort on intervention instead of moving the pointer again.
  const deadline = performance.now() + 24
  for (;;) {
    if (!valid()) throw Error('已停止')
    const [x, y] = driver.getMousePosition()
    if (Math.abs(x - point.x) <= 1 && Math.abs(y - point.y) <= 1) break
    if (x !== beforeX || y !== beforeY || performance.now() >= deadline)
      throw Error('目标位置无法确认')
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

function nativeTarget(platform, arch) {
  return platform + '-' + arch + { win32: '-msvc', linux: '-gnu', darwin: '' }[platform]
}
module.exports = { parseAction, parseLocal, targetPoint, perform, nativeTarget, moveVerified }
