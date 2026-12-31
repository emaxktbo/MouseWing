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
  text: 'chat',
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
  assert.ok(!fs.readFileSync(file, 'utf8').includes(details.key))
  assert.ok(!JSON.stringify(p.status()).includes(details.key))
  const after = providers(file, osStore)
  await after.load()
  assert.equal(after.status().hasKey, true)
  assert.equal(after.vision().model, 'vision')
  assert.equal(after.chat().model, 'chat')
  assert.ok(after.chat().key === details.key)
  const old = after.chat().context
  await after.save({ ...details, key: '', text: '', model: 'vision-v2' })
  assert.equal(after.chat().model, 'vision-v2')
  assert.equal(after.chat().context, old)
  assert.ok(after.vision().key === details.key)
  const changed = { ...details, key: '', url: 'https://example.org/other' }
  assert.throws(() => after.draft(changed), /重新输入/)
  await after.save({ ...changed, withoutKey: true })
  assert.equal(after.status().hasKey, false)
  assert.notEqual(after.chat().context, old)
  await after.clear()
  assert.equal(fs.existsSync(file), false)
  assert.equal(after.chat(), null)
})
test('mismatched encrypted endpoint disables provider, no silent fallback to environment', async (t) => {
  const file = sandbox(t),
    api = storage()
  await providers(file, api).save(sample())
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  saved.url = 'https://other.example/'
  fs.writeFileSync(file, JSON.stringify(saved))
  const p = providers(file, api, { MOUSEWING_CHAT_URL: sample().url, MOUSEWING_MODEL: 'model' })
  await p.load()
  assert.ok(p.status().warning)
  assert.equal(p.vision(), null)
  assert.equal(p.chat(), null)
})
test('temporary credentials do not overwrite saved settings and failure is atomic', async (t) => {
  const file = sandbox(t)
  const p = providers(file, {})
  await p.save({ ...sample(), key: '' })
  const before = fs.readFileSync(file, 'utf8')
  await assert.rejects(p.save(sample()), /系统密钥/)
  assert.equal(p.status().hasKey, false)
  await p.save({ ...sample(), temporary: true })
  assert.equal(p.status().hasKey, true)
  assert.equal(p.status().source, 'session')
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})
test('environment profile remains available after clearing user overrides', async (t) => {
  const file = sandbox(t),
    cfg = sample()
  const env = { MOUSEWING_CHAT_URL: cfg.url, MOUSEWING_VISION_MODEL: cfg.model }
  env.MOUSEWING_API_KEY = cfg.key
  const p = providers(file, storage(), env)
  await p.load()
  assert.equal(p.status().source, 'env')
  assert.equal(p.chat(), null)
  await assert.rejects(p.save({ ...cfg, key: '' }), /环境变量/)
  await p.save({ ...cfg, key: '', temporary: true })
  await assert.rejects(p.save({ ...cfg, key: '' }), /环境变量/)
  await p.save({ ...cfg, withoutKey: true })
  await p.clear()
  assert.equal(p.status().source, 'env')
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
  await p.load()
  assert.equal(p.status().preheat, false)
  const active = p.vision().channel
  assert.equal(p.probe(opts).channel, active)
  assert.equal(p.chat().channel, active)
  assert.equal(p.probe({ ...opts, key: randomUUID() }).channel, undefined)
  assert.equal(p.probe({ ...opts, url: 'https://example.invalid/changed' }).channel, undefined)
  assert.ok(!('channel' in p.status()))
  const url = p.vision().url
  await p.clear()
  assert.throws(() => active.post(url), /服务已变更/)
})
