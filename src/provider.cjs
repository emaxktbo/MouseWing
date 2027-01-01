// Only the main process holds a configured credential. Persist the endpoint
// with the encrypted value so changing the plaintext URL cannot redirect it.
const fs = require('node:fs/promises')
const { randomUUID, createHash } = require('node:crypto')
const { channel } = require('./transport.cjs')
const { serviceURL, requireKey } = require('./chat.cjs')

const { levels } = require('./computer.cjs')
function endpoint(raw, protocol = 'chat') {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[?#\\\s]/.test(raw.trim()))
    throw Error('请输入不含参数或凭据的 API 地址')
  let url
  try {
    url = serviceURL(raw.trim())
  } catch {
    throw Error('请用 HTTPS 或本机 HTTP 地址，不要在地址中填写密钥')
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|responses)$/, '')
  url.pathname = (path || '/v1') + (protocol === 'responses' ? '/responses' : '/chat/completions')
  return url
}
function modelId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 200 || /[\x00-\x1f\x7f]/.test(raw))
    throw Error('请填写有效的模型 ID')
  return raw.trim()
}
function fields(value) {
  const protocol = value.protocol ?? 'chat',
    thinking = value.thinking ?? 'default'
  if (!['chat', 'responses'].includes(protocol) || !levels.includes(thinking))
    throw Error('请检查模型协议和思考等级')
  const url = endpoint(value.url, protocol)
  const model = modelId(value.model)
  if (/(?:sk-|ghp_|github_pat_)[\w-]{15,}/i.test([url.href, model].join(' ')))
    throw Error('请只在 Key 栏中填写密钥')
  return { url, model, protocol, thinking, preheat: value.preheat !== false }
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

const roles = ['vision', 'chat']
function checkRole(role) {
  if (!roles.includes(role)) throw Error('未知模型用途')
  return role
}

function providers(file, storage, env = {}, { desktopOnly = false } = {}) {
  const secure = vault(storage)
  const active = {},
    warning = {},
    incomplete = {}
  let disk = {}
  function apply(role, next) {
    const other = active[role === 'vision' ? 'chat' : 'vision']
    const old = active[role]
    if (old && old.channel !== other?.channel) old.channel.close()
    const shared =
      next && other && other.url.href === next.url.href && (other.key || '') === (next.key || '')
    active[role] = next ? { ...next, channel: shared ? other.channel : channel(next.url) } : null
    warning[role] = ''
    delete incomplete[role]
  }
  // Let users repair older entries without activating them or creating a connection.
  function missing(role, base, source) {
    incomplete[role] = {
      url: base.url.href,
      model: base.model,
      protocol: base.protocol,
      thinking: base.thinking,
      source,
      hasKey: false,
      preheat: base.preheat,
    }
    warning[role] = '缺少 API Key，已停用此服务。填写后保存即可启用。'
  }
  function defaults(role) {
    apply(role, null)
    if (desktopOnly && role === 'chat') return
    const model = role === 'vision' ? env.MOUSEWING_VISION_MODEL : env.MOUSEWING_MODEL
    if (!env.MOUSEWING_CHAT_URL || !model) return
    try {
      const base = fields({
        url: env.MOUSEWING_CHAT_URL,
        model,
        preheat: env.MOUSEWING_PREHEAT !== '0',
      })
      if (!env.MOUSEWING_API_KEY?.trim()) return missing(role, base, 'env')
      apply(role, {
        ...base,
        key: requireKey(env.MOUSEWING_API_KEY),
        environmentKey: !!env.MOUSEWING_API_KEY,
        context: createHash('sha256').update(base.url.href).digest('hex'),
        source: 'env',
      })
    } catch {
      warning[role] = '环境变量配置无效，请重新填写'
    }
  }
  async function load() {
    disk = {}
    for (const role of roles) apply(role, null)
    try {
      const saved = JSON.parse(await fs.readFile(file, 'utf8'))
      if (saved.version === 2) {
        for (const role of roles) if (saved[role] != null) disk[role] = saved[role]
      } else {
        // Old versions used a single endpoint and encrypted credential.
        const { url, model, text, preheat, context, sealed } = saved
        disk.vision = { url, model, preheat, context, sealed }
        disk.chat = { ...disk.vision, model: text || model }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') {
        for (const role of roles) warning[role] = '无法读取模型配置，请检查文件和目录权限'
        return
      }
    }
    for (const role of roles) {
      if (desktopOnly && role === 'chat') continue
      const saved = disk[role]
      if (saved === undefined) {
        defaults(role)
        continue
      }
      try {
        const base = fields(saved)
        if (!saved.sealed) {
          missing(role, base, 'disk')
          continue
        }
        const plain = JSON.parse(await secure.open(Buffer.from(saved.sealed, 'base64')))
        if (plain.url !== base.url.href || (plain.role !== undefined && plain.role !== role))
          throw Error()
        const key = requireKey(plain.key)
        apply(role, { ...base, key, context: saved.context || randomUUID(), source: 'disk' })
      } catch {
        warning[role] = '无法解锁已存配置，已停用此服务。请解锁后重启或重新填写。'
      }
    }
  }
  function containsKey(text, extra) {
    return (
      typeof text === 'string' &&
      [extra, ...roles.map((role) => active[role]?.key)].some(
        (k) => k?.length >= 8 && text.includes(k),
      )
    )
  }
  function draft(value, listing = false) {
    const current = active[checkRole(value.role)]
    const base = fields(listing ? { ...value, model: 'list' } : value)
    const reuse = value.key === '' && !!current?.key
    if (reuse && base.url.href !== current.url.href) throw Error('地址已更换，请重新输入 API Key')
    const key = requireKey(reuse ? current.key : value.key)
    if (containsKey(base.url.href, key) || containsKey(base.model, key))
      throw Error('Key 只能填写在专用栏中')
    return { ...base, key, environmentKey: reuse && !!current.environmentKey }
  }
  async function persist(role, entry) {
    const next = { ...disk }
    if (entry) next[role] = entry
    else delete next[role]
    const tmp = file + '.tmp'
    try {
      if (!Object.keys(next).length) await fs.rm(file, { force: true })
      else {
        await fs.writeFile(tmp, JSON.stringify({ version: 2, ...next }), {
          mode: 0o600,
          flag: 'wx',
        })
        await fs.rename(tmp, file)
      }
      disk = next
    } catch {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw Error('保存失败，请检查目录权限或选择「仅本次」')
    }
  }
  async function save(value) {
    const base = draft(value)
    const { role } = value
    const current = active[role]
    base.context =
      current?.url.href === base.url.href && (current.key || '') === base.key
        ? current.context
        : randomUUID()
    if (!value.temporary) {
      if (base.environmentKey)
        throw Error('环境变量中的 Key 不会复制到磁盘。请重新输入或选「仅本次」')
      const saved = {
        url: base.url.href,
        model: base.model,
        protocol: base.protocol,
        thinking: base.thinking,
        context: base.context,
        preheat: base.preheat,
      }
      const sealed = await secure.seal(JSON.stringify({ role, url: saved.url, key: base.key }))
      saved.sealed = sealed.toString('base64')
      await persist(role, saved)
    }
    apply(role, { ...base, source: value.temporary ? 'session' : 'disk' })
  }
  function status() {
    return Object.fromEntries(
      (desktopOnly ? ['vision'] : roles).map((role) => {
        const p = active[role]
        return [
          role,
          p
            ? {
                url: p.url.href,
                model: p.model,
                protocol: p.protocol,
                thinking: p.thinking,
                hasKey: !!p.key,
                source: p.source,
                preheat: p.preheat,
              }
            : { ...incomplete[role], warning: warning[role] },
        ]
      }),
    )
  }
  async function clear(role) {
    await persist(checkRole(role), null)
    defaults(role)
  }
  return {
    load,
    save,
    draft,
    status,
    clear,
    containsKey,
    close: () => roles.forEach((role) => apply(role, null)),
    probe(value) {
      const options = draft(value)
      const current = active[value.role]
      if (current?.url.href === options.url.href && (current.key || '') === options.key)
        options.channel = current.channel
      return options
    },
    models(value, signal) {
      const options = draft(value, true)
      return listModels(options, signal, (id) => containsKey(id, options.key))
    },
    vision: () => active.vision || null,
    chat: () => active.chat || null,
  }
}

// Derive only the sibling Models route. No redirects, model downloads or
// forwarding of arbitrary provider response fields to the renderer.
async function listModels(options, cancel, sensitive) {
  const target = new URL(options.url)
  target.pathname = target.pathname.replace(/\/(chat\/completions|responses)$/, '/models')
  const client = target.protocol === 'https:' ? require('node:https') : require('node:http')
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(10000)])
  const headers = { Accept: 'application/json', 'Accept-Encoding': 'identity' }
  headers.Authorization = 'Bearer ' + requireKey(options.key)
  let response
  try {
    signal.throwIfAborted()
    response = await new Promise((resolve, reject) => {
      client.get(target, { headers, signal, agent: false }, resolve).once('error', reject)
    })
    if (response.statusCode !== 200) throw Error('获取模型失败 · HTTP ' + response.statusCode)
    const chunks = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > 2097152) throw Error('模型列表过大，请手动填写模型 ID')
      chunks.push(chunk)
    }
    signal.throwIfAborted()
    const { data } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!Array.isArray(data)) throw Error()
    const ids = new Set()
    for (const row of data) {
      const id = row?.id
      if (
        typeof id !== 'string' ||
        !id.trim() ||
        id.length > 200 ||
        /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|(?:sk-|ghp_|github_pat_)[\w-]{15,}/i.test(id) ||
        sensitive(id) ||
        id.includes(options.key)
      )
        continue
      ids.add(id.trim())
    }
    if (!ids.size) throw Error('未找到可用模型，请手动填写模型 ID')
    return [...ids].sort()
  } catch (err) {
    response?.destroy()
    if (cancel.aborted) throw Error('已取消')
    if (signal.aborted) throw Error('获取模型超时，请检查地址')
    if (
      /^(获取模型失败 · HTTP \d{3}|模型列表过大，请手动填写模型 ID|未找到可用模型，请手动填写模型 ID)$/.test(
        err.message,
      )
    )
      throw err
    throw Error('无法获取模型列表，请检查地址或手动填写模型 ID')
  }
}
module.exports = { providers, endpoint, vault }
