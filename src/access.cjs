// One bounded query per named pointer action, no snapshot or provider required.
const { execFile } = require('node:child_process')
const path = require('node:path')

const roles = ['', '按钮', '输入框', '链接', '复选框', '标签页']
const aliases = [
  ['搜索', '搜索框', 'Search', 'Search box', 'Search field'],
  ['地址', '地址栏', 'Address', 'Address bar', 'Address and search bar', '地址栏和搜索栏'],
  ['设置', 'Settings'],
  ['确定', 'OK'],
  ['取消', 'Cancel'],
  ['保存', 'Save'],
  ['下一步', 'Next'],
  ['返回', 'Back'],
  ['刷新', 'Refresh'],
  ['关闭', 'Close'],
]

function namedAction(raw) {
  const request = raw
    .trim()
    .match(
      /^(?:(?:请|帮我|把|将)\s*)*(?:鼠标|光标)?\s*(点击|单击|点一下|右击|右键点击|移到|移动到|(?:please )?(?:click|right click|move(?: mouse)? to)\s+)\s*(?:the )?(.+?)\s*[。！!]?$/i,
    )
  if (!request) return null
  let label = request[2].trim()
  if (
    !label ||
    label.length > 80 ||
    /[\x00-\x1f\x7f]/.test(label) ||
    /然后|接着|并且|并输入|再点|再按|[,，;；]|\b(?:then|and)\b/i.test(label)
  )
    return null
  const verb = request[1].toLowerCase()
  const kind = /右|right/.test(verb) ? 'right' : /移|move/.test(verb) ? 'move' : 'click'
  const suffix = label.match(
    /(按钮|输入框|文本框|链接|复选框|标签页| button| input| text field| link| checkbox| tab)$/i,
  )
  let role = 0
  if (suffix) {
    const tail = suffix[1].toLowerCase().trim()
    role = roles.indexOf(tail)
    if (role < 0)
      role = { button: 1, input: 2, 'text field': 2, 文本框: 2, link: 3, checkbox: 4, tab: 5 }[tail]
    label = label.slice(0, -suffix[0].length).trim()
  }
  label = label.replace(/^[「『“"](.+)[」』”"]$/, '$1')
  if (!label || /^\d+\s+\d+$/.test(label)) return null
  if (!role && /^(搜索框|地址栏|search (box|field)|address bar)$/i.test(label)) role = 2
  const group = aliases.find((words) => words.some((s) => s.toLowerCase() === label.toLowerCase()))
  return { kind, role, label, names: group || [label] }
}

function lookupPath(packaged, platform = process.platform) {
  const folder = packaged ? process.resourcesPath : path.join(__dirname, '..', 'dist', 'dev')
  return path.join(folder, 'mousewing-lookup' + (platform === 'win32' ? '.exe' : ''))
}

function scan(executable, query, signal) {
  // Do not inherit API credentials or pass user strings on a command line.
  const env = {}
  for (const k of [
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'USER',
    'DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'LANG',
    'LC_ALL',
  ]) {
    if (process.env[k]) env[k] = process.env[k]
  }
  if (signal.aborted) return Promise.resolve('SKIP')
  const input =
    query === null
      ? 'warm\n'
      : [process.pid + ' ' + query.role + ' ' + query.names.length, ...query.names, ''].join('\n')
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      [],
      {
        env,
        windowsHide: true,
        signal,
        timeout: query === null ? 6000 : 550,
        maxBuffer: 1024,
        killSignal: 'SIGKILL',
      },
      (err, output) => resolve(err ? 'SKIP' : output.trim()),
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

function locate(line, query, display, convert) {
  const parts =
    /^OK ([1-9]\d{0,9}) ([1-9]\d{0,19}) (-?\d{1,6}) (-?\d{1,6}) (\d{1,5}) (\d{1,5}) ([1-5]) ([0-7])$/.exec(
      line,
    )
  if (!parts) return null
  const [, pid, , left, top, width, height, role, index] = parts
  if (
    Number(pid) === process.pid ||
    !query.names[index] ||
    (query.role && query.role !== Number(role))
  )
    return null
  if (+width < 3 || +height < 3 || +width > 32768 || +height > 32768) return null
  const center = convert({ x: +left + Math.floor(width / 2), y: +top + Math.floor(height / 2) })
  const x = center.x - display.x,
    y = center.y - display.y
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= display.width ||
    y >= display.height
  )
    return null
  return { command: { kind: query.kind, x, y }, label: query.names[index], role: roles[role] }
}

// The renderer gets a single-use reference. The process and window identity
// never leave the main process. Re-query before input, even after a quick OK.
function controlFinder(read, convert, now = () => performance.now()) {
  let pending,
    serial = 0
  function cancel() {
    pending?.controller.abort()
    pending = null
  }
  function ensure(job) {
    if (job !== pending || now() > job.expires) throw Error('控件建议已失效，请重新提交')
  }
  async function find(query, bounds) {
    cancel()
    const start = now()
    const job = (pending = {
      controller: new AbortController(),
      id: ++serial,
      query,
      expires: start + 12000,
    })
    const line = await read(query, job.controller.signal)
    ensure(job)
    const match = locate(line, query, bounds, convert)
    const ms = now() - start
    if (!match) {
      cancel()
      return {
        reason:
          line === 'MANY'
            ? '存在多个同名控件'
            : line === 'SKIP'
              ? '系统控件查询不可用或超时'
              : '未找到可见控件',
        ms,
      }
    }
    job.line = line
    job.command = match.command
    job.expires = now() + 12000
    return { ...match, id: job.id, state: 'native', ms }
  }
  async function take(id) {
    const job = pending
    if (!job || !job.command || job.id !== id || job.verifying)
      throw Error('控件建议已失效，请重新提交')
    ensure(job)
    job.verifying = true
    try {
      const start = now()
      const latest = await read(job.query, job.controller.signal)
      ensure(job)
      if (latest !== job.line) throw Error('窗口或控件已变化，已取消操作')
      return { command: job.command, verifyMs: now() - start }
    } finally {
      if (job === pending) cancel()
    }
  }
  return { find, take, cancel }
}
module.exports = { namedAction, lookupPath, scan, locate, controlFinder }
