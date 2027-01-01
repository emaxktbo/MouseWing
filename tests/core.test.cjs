const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { Store } = require('../src/store.cjs')
const { local } = require('../src/commands.cjs')
const { chat, config } = require('../src/chat.cjs')

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mousewing-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'data.json')
}

test('only predefined folders are allowed', () => {
  assert.equal(local('打开下载').folder, 'downloads')
  assert.equal(local(' Open  Documents ').folder, 'documents')
  for (const input of [
    'open .',
    '打开下载; rm',
    'open https://example.com',
    'open ../../etc',
    'open file:///',
  ]) {
    assert.equal(local(input), null)
  }
})

test('calculations never evaluate scripts', () => {
  assert.equal(local('0.1 + 0.2').text, '0.3')
  assert.equal(local('5 × -3').text, '-15')
  assert.equal(local('=22 ÷ 2').text, '11')
  assert.throws(() => local('0 / 0'))
  assert.equal(local('process.exit()'), null)
})

test('sessions persist independently, rename, switch and forget', (t) => {
  const file = temp(t)
  const store = new Store(file)
  store.append('one', 'first', 'note')
  const id = store.current.id
  store.change('rename', { id, name: '  工作  ' })
  store.change('new')
  store.append('two', 'second', 'note')
  const restored = new Store(file)
  assert.equal(restored.current.entries[0].input, 'two')
  restored.change('switch', id)
  assert.equal(restored.current.name, '工作')
  assert.equal(restored.current.entries[0].input, 'one')
  restored.change('forget', { session: id, id: restored.current.entries[0].id })
  assert.equal(restored.current.entries.length, 0)
  restored.change('remove', id)
  assert.equal(restored.current.entries[0].input, 'two')
  restored.change('remove', restored.current.id)
  assert.equal(restored.data.sessions.length, 1)
  assert.equal(restored.current.entries.length, 0)
})

test('retention, opt out, clear history and setting validation', (t) => {
  const file = temp(t)
  const store = new Store(file)
  for (let n = 0; n < 201; n++) store.append(String(n), 'test', 'note')
  assert.equal(store.current.entries.length, 200)
  assert.equal(store.current.entries.at(-1).input, '1')
  store.change('setting', { key: 'record', value: false })
  store.append('secret', 'this should not be saved', 'note')
  assert.ok(!fs.readFileSync(file, 'utf8').includes('secret'))
  store.change('clear')
  assert.equal(new Store(file).current.entries.length, 0)
  assert.throws(() => store.change('setting', { key: 'theme', value: 'other' }))
  assert.throws(() => store.change('switch', 'missing'))
  assert.equal(store.data.settings.theme, 'light')
  for (const value of ['dark', 'system', 'light']) {
    store.change('setting', { key: 'theme', value })
    assert.equal(new Store(file).data.settings.theme, value)
  }
})

test('invalid files are preserved', (t) => {
  const file = temp(t)
  fs.writeFileSync(file, 'invalid')
  assert.throws(() => new Store(file))
  assert.equal(fs.readFileSync(file, 'utf8'), 'invalid')
})

test('no default provider, remote plaintext disallowed', () => {
  assert.equal(config({}), null)
  assert.throws(() => config({ MOUSEWING_CHAT_URL: 'http://example.com', MOUSEWING_MODEL: 'mock' }))
})

test('stream responses and limit context to explicit questions', async (t) => {
  let sent
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    sent = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\n')
    const offset = bytes.indexOf('你') + 1
    res.write(bytes.subarray(0, offset))
    res.write(bytes.subarray(offset))
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const env = {
    MOUSEWING_CHAT_URL: 'http://127.0.0.1:' + server.address().port,
    MOUSEWING_MODEL: 'test',
  }
  env.MOUSEWING_API_KEY = require('node:crypto').randomUUID()
  const opts = config(env)
  const chunks = []
  const result = await chat(
    opts,
    'next',
    [
      { kind: 'note', input: 'private note' },
      { kind: 'chat', input: '/ask first', output: 'ok' },
    ],
    new AbortController().signal,
    (text) => chunks.push(text),
  )
  assert.deepEqual(
    sent.messages.map((m) => m.content),
    ['first', 'ok', 'next'],
  )
  assert.equal(result, '你好')
  assert.deepEqual(chunks, ['你好'])
  await assert.rejects(
    chat(opts, 'stop', [], AbortSignal.abort(), () => {}),
    { name: 'AbortError' },
  )
})

test('AI preferences follow session IDs across renames, switches, deletion and restarts', (t) => {
  const file = temp(t)
  const store = new Store(file)
  const a = store.current.id
  const defaults = { permission: 1, thinking: 'default' }
  assert.deepEqual(store.current.ai, defaults)
  const set = (id, key, value) => store.change('session:ai', { id, key, value })
  set(a, 'permission', 3)
  set(a, 'thinking', 'high')
  store.change('new')
  const b = store.current.id
  assert.deepEqual(store.current.ai, defaults)
  set(b, 'permission', 0)
  set(b, 'thinking', 'low')
  set(a, 'thinking', 'auto')
  assert.equal(store.current.id, b)
  store.change('rename', { id: a, name: 'A' })
  store.change('clear')
  const restored = new Store(file)
  assert.deepEqual(restored.current.ai, { permission: 0, thinking: 'low' })
  restored.change('switch', a)
  assert.deepEqual(restored.current.ai, { permission: 3, thinking: 'auto' })
  restored.change('remove', a)
  assert.deepEqual(restored.current.ai, { permission: 0, thinking: 'low' })
  restored.change('remove', b)
  assert.deepEqual(restored.current.ai, defaults)
  assert.throws(() => restored.change('session:ai', { id: a, key: 'permission', value: 1 }))
  for (const value of ['3', 4, -1, null, undefined])
    assert.throws(() => set(b, 'permission', value))
  assert.throws(() => set(b, 'thinking', 'extra'))
  assert.throws(() => set(b, 'model', 'x'))
  assert.throws(() => store.change('setting', { key: 'taskPermission', value: 3 }))
})
test('legacy shared choices only seed the active session once', (t) => {
  const file = temp(t)
  const old = new Store(file)
  old.change('new')
  for (const s of old.data.sessions) delete s.ai
  old.data.settings.taskPermission = 3
  fs.writeFileSync(file, JSON.stringify(old.data))
  const migrated = new Store(file, 'high')
  assert.deepEqual(migrated.current.ai, { permission: 3, thinking: 'high' })
  assert.deepEqual(new Store(file).current.ai, migrated.current.ai)
  assert.deepEqual(migrated.data.sessions[1].ai, { permission: 1, thinking: 'default' })
  assert.ok(!('taskPermission' in migrated.data.settings))
  migrated.change('switch', migrated.data.sessions[1].id)
  const restart = new Store(file, 'high')
  assert.deepEqual(restart.current.ai, { permission: 1, thinking: 'default' })
  restart.current.ai = { permission: 9, thinking: 'invalid' }
  fs.writeFileSync(file, JSON.stringify(restart.data))
  assert.deepEqual(new Store(file, 'high').current.ai, { permission: 1, thinking: 'default' })
})
