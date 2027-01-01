const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { providers, endpoint, vault } = require('../src/provider.cjs')
const { inspect } = require('../scripts/check-secrets.cjs')
const { moveVerified } = require('../src/control.cjs')

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-provider-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'model-provider.json')
}
// A fake OS vault stores random handles only, never exercises a real keychain.
function storage() {
  const rows = new Map()
  const seal = (plain) => {
    const id = randomUUID()
    rows.set(id, plain)
    return Buffer.from(id)
  }
  const open = (bytes) => rows.get(bytes.toString())
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: seal,
    decryptStringAsync: async (bytes) => ({ result: open(bytes) }),
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: seal,
    decryptString: open,
  }
}
const sample = () => ({
  url: 'https://example.org/v1',
  model: 'vision',
  role: 'vision',
  key: randomUUID(),
})
test('normalize provider URLs while rejecting plaintext, embedded authentication and query strings', () => {
  for (const raw of [
    'https://example.org',
    'https://example.org/v1/',
    'https://example.org/v1/chat/completions',
  ])
    assert.equal(endpoint(raw).href, 'https://example.org/v1/chat/completions')
  assert.equal(endpoint('http://[::1]:8888/api/v2').pathname, '/api/v2/chat/completions')
  for (const raw of [
    'http://example.org',
    'https://user@example.org',
    'https://example.org?x=1',
    'https://example.org/#section',
    'file:///tmp',
    'nonsense',
  ])
    assert.throws(() => endpoint(raw))
  assert.ok(inspect('model-provider.json', ''))
  assert.ok(inspect('nested/model-provider.json.tmp', ''))
})
test('platform providers refuse plaintext and fail closed when locked', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const api = storage()
    const test = vault(api, platform)
    const value = randomUUID()
    assert.ok((await test.open(await test.seal(value))) === value)
    api.isAsyncEncryptionAvailable = async () => false
    api.isEncryptionAvailable = () => false
    await assert.rejects(test.seal(value), /系统密钥/)
  }
  for (const backend of ['basic_text', 'unknown']) {
    await assert.rejects(
      vault({ ...storage(), getSelectedStorageBackend: () => backend }, 'linux').seal(randomUUID()),
      /系统密钥/,
    )
  }
})
test('settings survive restart, stay out of renderer state, cannot silently forward an old key', async (t) => {
  const file = sandbox(t),
    osStore = storage(),
    details = sample()
  const p = providers(file, osStore)
  await p.save(details)
  assert.equal(p.chat(), null)
  await p.save({ ...details, role: 'chat', model: 'chat' })
  assert.ok(!fs.readFileSync(file, 'utf8').includes(details.key))
  assert.ok(!JSON.stringify(p.status()).includes(details.key))
  const after = providers(file, osStore)
  await after.load()
  assert.equal(after.status().vision.hasKey, true)
  assert.equal(after.vision().model, 'vision')
  assert.equal(after.chat().model, 'chat')
  assert.ok(after.chat().key === details.key)
  const old = after.chat().context
  await after.save({ ...details, key: '', model: 'vision-v2' })
  assert.equal(after.vision().model, 'vision-v2')
  assert.equal(after.chat().model, 'chat')
  assert.equal(after.chat().context, old)
  assert.ok(after.vision().key === details.key)
  const changed = { ...details, key: '', url: 'https://example.org/other' }
  assert.throws(() => after.draft(changed), /重新输入/)
  await after.save({ ...changed, withoutKey: true })
  assert.equal(after.status().vision.hasKey, false)
  assert.equal(after.chat().context, old)
  await after.clear('vision')
  assert.ok(after.chat().key === details.key)
  await after.save({ ...changed, role: 'chat', withoutKey: true })
  assert.notEqual(after.chat().context, old)
  await after.clear('chat')
  assert.equal(fs.existsSync(file), false)
  assert.equal(after.chat(), null)
})
test('mismatched encrypted endpoint disables provider, no silent fallback to environment', async (t) => {
  const file = sandbox(t),
    api = storage()
  await providers(file, api).save(sample())
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  saved.vision.url = 'https://other.example/'
  fs.writeFileSync(file, JSON.stringify(saved))
  const p = providers(file, api, {
    MOUSEWING_CHAT_URL: sample().url,
    MOUSEWING_VISION_MODEL: 'model',
  })
  await p.load()
  assert.ok(p.status().vision.warning)
  assert.equal(p.vision(), null)
  assert.equal(p.chat(), null)
})
test('temporary credentials do not overwrite saved settings and failure is atomic', async (t) => {
  const file = sandbox(t)
  const p = providers(file, {})
  await p.save({ ...sample(), key: '' })
  const before = fs.readFileSync(file, 'utf8')
  await assert.rejects(p.save(sample()), /系统密钥/)
  assert.equal(p.status().vision.hasKey, false)
  await p.save({ ...sample(), temporary: true })
  assert.equal(p.status().vision.hasKey, true)
  assert.equal(p.status().vision.source, 'session')
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})
test('environment profile remains available after clearing user overrides', async (t) => {
  const file = sandbox(t),
    cfg = sample()
  const env = { MOUSEWING_CHAT_URL: cfg.url, MOUSEWING_VISION_MODEL: cfg.model }
  env.MOUSEWING_API_KEY = cfg.key
  const p = providers(file, storage(), env)
  await p.load()
  assert.equal(p.status().vision.source, 'env')
  assert.equal(p.chat(), null)
  await assert.rejects(p.save({ ...cfg, key: '' }), /环境变量/)
  await p.save({ ...cfg, key: '', temporary: true })
  await assert.rejects(p.save({ ...cfg, key: '' }), /环境变量/)
  await p.save({ ...cfg, withoutKey: true })
  await p.clear('vision')
  assert.equal(p.status().vision.source, 'env')
  assert.ok(p.vision().key === cfg.key)
})
test('verified movement checks cancellation and detects pointer intervention without clicking', async () => {
  let moved = 0
  const driver = { getMousePosition: () => (moved ? [1, 2] : [0, 0]), mouseMove: () => moved++ }
  const target = { x: 100, y: 100 }
  await assert.rejects(
    moveVerified(driver, target, () => false),
    /已停止/,
  )
  assert.equal(moved, 0)
  await assert.rejects(
    moveVerified(driver, target, () => true),
    /位置/,
  )
  assert.equal(moved, 1)
})

test('streamed gateway echoes do not reach the renderer or history', async (t) => {
  const http = require('node:http')
  const { chat } = require('../src/chat.cjs')
  const key = randomUUID()
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const content of ['hello ' + key.slice(0, 6), key.slice(6)])
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const opts = { url: new URL('http://127.0.0.1:' + server.address().port), key, model: 'Text' }
  let displayed = ''
  await assert.rejects(
    chat(opts, 'test', [], new AbortController().signal, (text) => (displayed += text)),
    /回复异常/,
  )
  assert.ok(!displayed.includes(key.slice(0, 6)))
})
test('preheat preference persists, drafts share only matching connections, and clearing closes them', async (t) => {
  const file = sandbox(t)
  const p = providers(file, storage())
  const opts = { ...sample(), key: '', preheat: false }
  await p.save(opts)
  await p.save({ ...opts, role: 'chat' })
  await p.load()
  assert.equal(p.status().vision.preheat, false)
  const active = p.vision().channel
  assert.equal(p.probe(opts).channel, active)
  assert.equal(p.chat().channel, active)
  assert.equal(p.probe({ ...opts, key: randomUUID() }).channel, undefined)
  assert.equal(p.probe({ ...opts, url: 'https://example.invalid/changed' }).channel, undefined)
  assert.ok(!('channel' in p.status()))
  const url = p.vision().url
  await p.clear('vision')
  assert.equal(p.chat().channel, active)
  await p.clear('chat')
  assert.throws(() => active.post(url), /服务已变更/)
})

test('legacy shared file migrates both services without writing keys or session-only overrides', async (t) => {
  const file = sandbox(t),
    api = storage()
  const previous = sample()
  const url = endpoint(previous.url).href
  const sealed = (await vault(api).seal(JSON.stringify({ url, key: previous.key }))).toString(
    'base64',
  )
  fs.writeFileSync(
    file,
    JSON.stringify({ url, model: 'Vision', text: 'Text', context: 'old', sealed }),
  )
  const p = providers(file, api)
  await p.load()
  assert.equal(p.vision().model, 'Vision')
  assert.equal(p.chat().model, 'Text')
  assert.equal(p.chat().context, 'old')
  assert.ok(p.vision().key === previous.key && p.chat().key === previous.key)
  const replacement = sample()
  await p.save({ ...replacement, temporary: true })
  await p.save({ ...sample(), role: 'chat', url: 'https://example.org/other', model: 'Assistant' })
  assert.ok(p.vision().key === replacement.key)
  assert.notEqual(p.chat().context, 'old')
  assert.ok(!fs.readFileSync(file, 'utf8').includes(previous.key))
  const fresh = providers(file, api)
  await fresh.load()
  assert.ok(fresh.vision().key === previous.key)
  assert.equal(fresh.chat().model, 'Assistant')
  assert.ok(fresh.chat().key === p.chat().key)
  assert.notEqual(fresh.chat().channel, fresh.vision().channel)
})

test('role-bound keys cannot be swapped even between models at one address', async (t) => {
  const file = sandbox(t),
    api = storage()
  const v = sample(),
    c = { ...sample(), role: 'chat' }
  const p = providers(file, api)
  await p.save(v)
  await p.save(c)
  assert.ok(!JSON.stringify(p.status()).includes(c.key))
  assert.ok(p.containsKey(v.key) && p.containsKey(c.key))
  assert.throws(() => p.draft({ ...c, model: v.key }), /专用栏/)
  assert.ok(p.draft({ ...v, key: '' }).key === v.key)
  assert.ok(p.draft({ ...c, key: '' }).key === c.key)
  assert.notEqual(p.vision().channel, p.chat().channel)
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  doc.chat.sealed = doc.vision.sealed
  fs.writeFileSync(file, JSON.stringify(doc))
  await p.load()
  assert.equal(p.chat(), null)
  assert.ok(p.vision().key === v.key)
  assert.ok(p.status().chat.warning)
})

test('model discovery uses only the matching draft credential and path; response metadata is never returned', async (t) => {
  const http = require('node:http')
  const v = sample(),
    c = { ...sample(), role: 'chat' }
  const seen = []
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization
    seen.push([
      req.method,
      req.url,
      auth === 'Bearer ' + v.key
        ? 'vision'
        : auth === 'Bearer ' + c.key
          ? 'chat'
          : auth
            ? 'other'
            : 'none',
    ])
    if (req.url === '/redirect/models') {
      res.writeHead(302, { location: '/v1/models' })
      return res.end()
    }
    if (req.url === '/empty/models') return res.end('{"data":[]}')
    if (req.url === '/malformed/models') return res.end(v.key)
    if (req.url === '/oversize/models') return res.end(' '.repeat(2097153))
    if (req.url === '/slow/models') return
    res.end(
      JSON.stringify({
        data: [
          { id: 'B' },
          { id: 'A', owner: v.key },
          { id: 'B' },
          null,
          { id: 22 },
          { id: 'bad\n' },
          { id: v.key },
          { id: c.key },
        ],
      }),
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const p = providers(sandbox(t), storage())
  await p.save({ ...v, url: base })
  await p.save({ ...c, url: base + '/other/chat/completions' })
  const controller = new AbortController()
  const list = (role, url, extra = {}) =>
    p.models({ role, url, key: '', ...extra }, controller.signal)
  assert.deepEqual(await list('vision', base), ['A', 'B'])
  assert.deepEqual(await list('chat', base + '/other/'), ['A', 'B'])
  await list('chat', base, { withoutKey: true })
  assert.throws(() => list('chat', base), /地址已更换/)
  assert.deepEqual(seen, [
    ['GET', '/v1/models', 'vision'],
    ['GET', '/other/models', 'chat'],
    ['GET', '/v1/models', 'none'],
  ])
  await assert.rejects(list('vision', base + '/redirect', { key: v.key }), /302/)
  assert.equal(seen.length, 4)
  await assert.rejects(
    list('chat', base + '/malformed', { key: c.key }),
    (e) => !e.message.includes(v.key),
  )
  await assert.rejects(list('vision', base + '/empty', { withoutKey: true }), /未找到/)
  await assert.rejects(list('vision', base + '/oversize', { withoutKey: true }), /过大/)
  const request = list('vision', base + '/slow', { withoutKey: true })
  controller.abort()
  await assert.rejects(request, /取消/)
})
