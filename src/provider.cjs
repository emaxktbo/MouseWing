// Only the main process holds a configured credential. Persist the endpoint
// with the encrypted value so changing the plaintext URL cannot redirect it.
const fs = require('node:fs/promises')
const { randomUUID, createHash } = require('node:crypto')
const { channel } = require('./transport.cjs')
const { config } = require('./chat.cjs')

function endpoint(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[?#\\\s]/.test(raw.trim()))
    throw Error('请输入不含参数或凭据的 API 地址')
  let url
  try {
    url = config({ MOUSEWING_CHAT_URL: raw.trim(), MOUSEWING_MODEL: 'check' }).url
  } catch {
    throw Error('请用 HTTPS 或本机 HTTP 地址，不要在地址中填写密钥')
  }
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/chat/completions') ? path : (path || '/v1') + '/chat/completions'
  return url
}
function modelId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 200 || /[\x00-\x1f\x7f]/.test(raw))
    throw Error('请填写有效的模型 ID')
  return raw.trim()
}
function fields(value) {
  const url = endpoint(value.url)
  const model = modelId(value.model)
  const text = value.text?.trim() ? modelId(value.text) : model
  if (/(?:sk-|ghp_|github_pat_)[\w-]{15,}/i.test([url.href, model, text].join(' ')))
    throw Error('请只在 Key 栏中填写密钥')
  return { url, model, text, preheat: value.preheat !== false }
}

function vault(storage, platform = process.platform) {
  // Electron 45 only exposes the exact Linux backend for its sync API.
  // Don't accept basic_text, an unknown backend, or a locked provider.
  async function use(encrypt, input) {
    try {
      if (platform === 'linux') {
        if (
          storage.isEncryptionAvailable() &&
          ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
            storage.getSelectedStorageBackend(),
          )
        )
          return encrypt ? storage.encryptString(input) : storage.decryptString(input)
      } else if (await storage.isAsyncEncryptionAvailable()) {
        return encrypt
          ? await storage.encryptStringAsync(input)
          : (await storage.decryptStringAsync(input)).result
      }
    } catch {
      /* Keep platform errors and credential details out of IPC. */
    }
    throw Error('系统密钥存储不可用，请解锁或选择「仅本次」')
  }
  return { seal: (plain) => use(true, plain), open: (bytes) => use(false, bytes) }
}

function providers(file, storage, env = {}) {
  const secure = vault(storage)
  let current, warning
  function apply(next) {
    current?.channel.close()
    current = next ? { ...next, channel: channel(next.url) } : null
  }
  function defaults() {
    apply(null)
    warning = ''
    try {
      if (!env.MOUSEWING_CHAT_URL || !(env.MOUSEWING_VISION_MODEL || env.MOUSEWING_MODEL)) return
      const base = fields({
        url: env.MOUSEWING_CHAT_URL,
        model: env.MOUSEWING_VISION_MODEL || env.MOUSEWING_MODEL,
        text: env.MOUSEWING_MODEL,
      })
      apply({
        ...base,
        model: env.MOUSEWING_VISION_MODEL || '',
        text: env.MOUSEWING_MODEL || '',
        key: env.MOUSEWING_API_KEY,
        context: createHash('sha256').update(base.url.href).digest('hex'),
        source: 'env',
        environmentKey: !!env.MOUSEWING_API_KEY,
        preheat: env.MOUSEWING_PREHEAT !== '0',
      })
    } catch {
      warning = '环境变量配置无效，请重新填写'
    }
  }
  async function load() {
    let contents
    try {
      contents = await fs.readFile(file, 'utf8')
    } catch (e) {
      if (e.code === 'ENOENT') return defaults()
      warning = '无法读取模型配置，请检查目录权限'
      return
    }
    apply(null)
    try {
      const saved = JSON.parse(contents)
      const base = fields(saved)
      let key
      if (saved.sealed) {
        const plain = JSON.parse(await secure.open(Buffer.from(saved.sealed, 'base64')))
        if (plain.url !== base.url.href || !plain.key || typeof plain.key !== 'string')
          throw Error()
        key = plain.key
      }
      apply({ ...base, key, context: saved.context || randomUUID(), source: 'disk' })
      warning = ''
    } catch {
      warning = '无法解锁已存配置，已停用模型。请解锁后重启或重新填写。'
    }
  }
  function draft(value) {
    const base = fields(value)
    if (
      typeof value.key !== 'string' ||
      value.key.length > 4096 ||
      /[^\x21-\x7e]/.test(value.key.trim())
    )
      throw Error('Key 格式无效，请检查空格或换行')
    let key = value.key.trim()
    if (value.withoutKey) key = ''
    else if (!key && current?.key) {
      if (base.url.href !== current.url.href)
        throw Error('地址已更换，请重新输入 Key 或选择「无 Key」')
      key = current.key
    }
    if (
      [key, current?.key].some(
        (k) =>
          k &&
          k.length >= 8 &&
          [base.url.href, base.text, base.model].some((field) => field.includes(k)),
      )
    )
      throw Error('Key 只能填写在专用栏中')
    return { ...base, key, environmentKey: !!(key && !value.key.trim() && current?.environmentKey) }
  }
  async function save(value) {
    const base = draft(value)
    base.context =
      current?.url.href === base.url.href && (current.key || '') === base.key
        ? current.context
        : randomUUID()
    let source = 'session'
    if (!value.temporary) {
      if (base.environmentKey)
        throw Error('环境变量中的 Key 不会复制到磁盘。请重新输入或选「仅本次」')
      const saved = {
        url: base.url.href,
        model: base.model,
        text: base.text,
        context: base.context,
        preheat: base.preheat,
      }
      if (base.key) {
        const sealed = await secure.seal(JSON.stringify({ url: saved.url, key: base.key }))
        saved.sealed = sealed.toString('base64')
      }
      const tmp = file + '.tmp'
      try {
        await fs.writeFile(tmp, JSON.stringify(saved), { mode: 0o600, flag: 'wx' })
        await fs.rename(tmp, file)
      } catch {
        await fs.rm(tmp, { force: true }).catch(() => {})
        throw Error('保存失败，请检查目录权限或选择「仅本次」')
      }
      source = 'disk'
    }
    apply({ ...base, source })
    warning = ''
  }
  function status() {
    if (!current) return { warning }
    const { url, model, text, key, source } = current
    return { url: url.href, model, text, hasKey: !!key, source, preheat: current.preheat }
  }
  async function clear() {
    try {
      await fs.rm(file, { force: true })
    } catch {
      throw Error('无法移除本机配置')
    }
    defaults()
  }
  return {
    load,
    save,
    draft,
    status,
    clear,
    close: () => apply(null),
    probe(value) {
      const options = draft(value)
      if (current?.url.href === options.url.href && (current.key || '') === options.key)
        options.channel = current.channel
      return options
    },
    vision: () => (current?.model ? current : null),
    chat: () => (current?.text ? { ...current, model: current.text } : null),
  }
}
module.exports = { providers, endpoint, vault }
