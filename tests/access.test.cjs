const { test } = require('node:test')
const assert = require('node:assert/strict')
const { namedAction, locate, controlFinder, scan } = require('../src/access.cjs')
const query = namedAction('请帮我点击搜索框')
const screen = { x: 0, y: 0, width: 960, height: 540 }
const line = 'OK 9000002 134 50 120 100 40 2 0'
const identity = (p) => p

test('named actions retain intent, labels and roles, never split a compound task', () => {
  assert.equal(query.role, 2)
  assert.ok(query.names.includes('Search'))
  assert.equal(namedAction('请把鼠标移到「保存」按钮').kind, 'move')
  assert.equal(namedAction('请把鼠标移到「保存」按钮').role, 1)
  assert.equal(namedAction('right click the Preferences tab').role, 5)
  assert.equal(namedAction('点击设置').label, '设置')
  assert.equal(namedAction('Click the search box').role, 2)
  for (const text of [
    '点击搜索框并输入「MouseWing」',
    '点击搜索框，然后点击保存',
    '点击 20 30',
    'click search then type dog',
    '输入密码',
    '/type click 1 2',
    '点击按钮',
  ])
    assert.equal(namedAction(text), null)
})
test('convert physical coordinates once and reject off-screen or malformed hits', () => {
  const scaled = locate(line, query, { ...screen, x: -10 }, (p) => ({ x: p.x / 2, y: p.y / 2 }))
  assert.deepEqual(scaled.command, { kind: 'click', x: 60, y: 70 })
  for (const bad of [
    line + ' extra',
    line.replace(' 2 0', ' 1 0'),
    line.replace(' 2 0', ' 2 7'),
    line.replace(' 50 ', ' 1000 '),
    line.replace(' 50 ', ' -200 '),
    'OK 2 3 4 5 0 8 2 0',
    'MANY',
    'SKIP',
    'MISS',
    '',
  ])
    assert.equal(locate(bad, query, screen, identity), null)
})
test('one approval binds window, control and bounds and cannot be replayed', async () => {
  let reply = line,
    time = 0
  const f = controlFinder(
    async () => reply,
    identity,
    () => time,
  )
  const a = await f.find(query, screen)
  assert.equal(a.state, 'native')
  assert.deepEqual((await f.take(a.id)).command, { kind: 'click', x: 100, y: 140 })
  await assert.rejects(f.take(a.id))
  for (const changed of [
    line.replace('134', '132'),
    line.replace('50 ', '51 '),
    line.replace('9000002', '9000003'),
    'MISS',
    'MANY',
  ]) {
    reply = line
    const next = await f.find(query, screen)
    reply = changed
    await assert.rejects(f.take(next.id), /变化/)
  }
  reply = line
  const expiring = await f.find(query, screen)
  time = 12001
  await assert.rejects(f.take(expiring.id), /失效/)
})
test('cancellation and overlap reject stale native results', async () => {
  let finish,
    blocked = false
  const f = controlFinder(
    async () =>
      blocked
        ? new Promise((resolve) => {
            finish = resolve
          })
        : line,
    identity,
  )
  const first = await f.find(query, screen)
  blocked = true
  const pending = f.take(first.id)
  await assert.rejects(f.take(first.id))
  f.cancel()
  finish(line)
  await assert.rejects(pending)
  const lookup = f.find(query, screen)
  blocked = false
  const latest = await f.find(query, screen)
  finish(line)
  await assert.rejects(lookup)
  assert.equal((await f.take(latest.id)).command.kind, 'click')
})
test('uninstalled native backend is a bounded miss', async () => {
  const result = await scan(
    require('node:path').join(__dirname, 'missing-lookup'),
    query,
    new AbortController().signal,
  )
  assert.equal(result, 'SKIP')
})
