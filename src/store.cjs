const fs = require('node:fs')
const { randomUUID } = require('node:crypto')

const preferences = {
  theme: ['system', 'light', 'dark'],
  shortcut: ['CommandOrControl+Shift+Space', 'Alt+Space', 'CommandOrControl+Alt+M', 'off'],
  top: [true, false],
  record: [true, false],
  taskPermission: [0, 1, 2, 3],
}
const session = () => ({ id: randomUUID(), name: '', entries: [] })
function initial() {
  const first = session()
  return {
    version: 1,
    active: first.id,
    sessions: [first],
    settings: {
      theme: 'light',
      shortcut: preferences.shortcut[0],
      record: true,
      top: true,
      taskPermission: 1,
    },
  }
}

function change(state, action, value) {
  const find = (id) => {
    const s = state.sessions.find((item) => item.id === id)
    if (!s) throw Error('会话不存在')
    return s
  }
  switch (action) {
    case 'new': {
      const next = session()
      state.sessions.unshift(next)
      state.active = next.id
      break
    }
    case 'switch':
      state.active = find(value).id
      break
    case 'rename': {
      if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 60)
        throw Error('会话名须为 1 到 60 个字符')
      find(value.id).name = value.name.trim()
      break
    }
    case 'remove':
      state.sessions.splice(state.sessions.indexOf(find(value)), 1)
      if (!state.sessions.length) state.sessions.push(session())
      if (state.active === value) state.active = state.sessions[0].id
      break
    case 'forget': {
      const s = find(value.session)
      s.entries = s.entries.filter((entry) => entry.id !== value.id)
      break
    }
    case 'clear':
      for (const s of state.sessions) s.entries = []
      break
    case 'setting':
      if (!Object.hasOwn(preferences, value.key) || !preferences[value.key].includes(value.value))
        throw Error('不支持的设置')
      state.settings[value.key] = value.value
      break
    default:
      throw Error('未知操作')
  }
}

class Store {
  constructor(file) {
    this.file = file
    this.data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : initial()
    if (this.data.version !== 1 || !this.current) throw Error('无法读取会话文件')
    if (!preferences.taskPermission.includes(this.data.settings.taskPermission))
      this.data.settings.taskPermission = 1
  }
  get current() {
    return this.data.sessions.find((s) => s.id === this.data.active)
  }
  save(update) {
    const next = structuredClone(this.data)
    update(next)
    const temp = this.file + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(temp, this.file)
    this.data = next
  }
  change(action, value) {
    this.save((state) => change(state, action, value))
  }
  append(input, output, kind, context) {
    if (!this.data.settings.record) return
    this.save((state) => {
      const s = state.sessions.find((s) => s.id === state.active)
      s.entries.unshift({
        id: randomUUID(),
        input,
        output,
        kind,
        ...(context ? { context } : {}),
        at: Date.now(),
      })
      s.entries.length = Math.min(s.entries.length, 200)
    })
  }
}
module.exports = { Store, preferences }
