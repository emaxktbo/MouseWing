const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { intent } = require('../src/intent.cjs')
const { parseAction } = require('../src/control.cjs')
const { planner, decode } = require('../src/vision.cjs')
const display = { width: 1920, height: 1080 }
const jpeg = Uint8Array.from([255, 216, 255, 217])

test('Chinese and English local commands map to native keys per platform', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const local = (raw) => parseAction(intent(raw, display, platform), platform)
    assert.deepEqual(local('请帮我全选'), {
      kind: 'key',
      mods: [platform === 'darwin' ? 'meta' : 'control'],
      key: platform === 'win32' ? 'A' : 'a',
    })
    assert.deepEqual(local('Please press Shift + Tab'), {
      kind: 'key',
      mods: ['shift'],
      key: 'tab',
    })
    assert.equal(local('按下回车').key, 'enter')
    assert.equal(local('输入「Hello，世界」').text, 'Hello，世界')
    assert.equal(local('type Hello').text, 'Hello')
    assert.equal(local('往上滚动两格').steps, -2)
    assert.equal(local('scroll down 6 lines').steps, 6)
    assert.equal(local('/key Tab').key, 'tab')
    assert.deepEqual(local('把鼠标移到屏幕中央'), { kind: 'move', x: 960, y: 540 })
    assert.deepEqual(local('右键点击坐标（40，62）'), { kind: 'right', x: 40, y: 62 })
    assert.deepEqual(local('click 42 10'), { kind: 'click', x: 42, y: 10 })
  }
  assert.equal(
    intent('向下滚动三格', display, 'linux', { x: 600, y: 200, width: 700, height: 510 }),
    '/scroll 3 960 895',
  )
  assert.throws(() => intent('向下滚动30格', display))
  assert.throws(() => intent('粘贴\n确认', display))
  assert.throws(() => intent('x'.repeat(601), display))
})
test('unclear tasks never become direct actions or silently use a provider', () => {
  for (const text of [
    '点击搜索框',
    '输入框在哪里',
    '点击 20 30 再按回车',
    '不要全选',
    'copy then paste',
    '请保存到桌面',
  ]) {
    assert.equal(intent(text, display), null)
    assert.throws(() => planner(null).prepare(text), /模型/)
  }
})
test('convert model coordinates to logical pixels and only use user-provided text', () => {
  const choose = (item) => decode(JSON.stringify(item), display).command
  assert.deepEqual(choose({ action: 'click', x: 500, y: 1000 }), { kind: 'click', x: 960, y: 1079 })
  assert.deepEqual(choose({ action: 'scroll', x: 0, y: 250, steps: -2 }), {
    kind: 'scroll',
    steps: -2,
    x: 0,
    y: 270,
  })
  assert.equal(choose({ action: 'key', key: 'tab' }).key, 'tab')
  assert.equal(
    decode('{"action":"type"}', display, '点搜索框并输入「Hello」').command.text,
    'Hello',
  )
  assert.equal(decode('{"action":"stop"}', display).state, 'stop')
})
test('reject unsafe, partial, malformed and multi-action model replies', () => {
  for (const text of [
    '[{"action":"stop"}]',
    '{}',
    'null',
    'click',
    '{"action":"move"',
    '{"action":"key","key":"enter"}',
    '{"action":"type","text":"run"}',
    '{"action":"type"}',
    '{"action":"scroll","x":0,"y":100,"steps":9}',
    '{"action":"click","x":1001,"y":20}',
    '{"action":"click","x":3.2,"y":4}',
    '{"action":"click","x":"300","y":400}',
    '{"action":"click","x":1,"y":2,"extra":1}',
    '{"action":"done"}{"action":"stop"}',
  ])
    assert.throws(() => decode(text, display), /无效动作/)
})
async function service(t, handler, now) {
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    handler(JSON.parse(body), res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return planner(
    {
      url: new URL('http://127.0.0.1:' + server.address().port),
      model: 'synthetic',
      key: require('node:crypto').randomUUID(),
    },
    now,
  )
}
test('one fresh image per step, stream fragments, one-shot approval and six-step limit', async (t) => {
  const requests = []
  const p = await service(t, (body, res) => {
    requests.push(body)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const content of ['{"action":', '"move","x":0,"y":10}'])
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
    res.end('data: [DONE]\n\n')
  })
  let current = p.prepare('定位')
  for (let i = 0; i < 6; i++) {
    const { id } = current
    assert.throws(() => p.take(id))
    const choice = await p.decide({ id, jpeg }, display)
    assert.equal(choice.state, 'confirm')
    const { messages, model } = requests[i]
    assert.equal(model, 'synthetic')
    assert.equal(messages.length, 2)
    const [task, picture] = messages[1].content
    assert.equal(JSON.parse(task.text).executed.length, i)
    assert.match(picture.image_url.url, /^data:image\/jpeg;base64,/)
    await assert.rejects(p.decide({ id, jpeg }, display))
    current = p.take(id).next()
    assert.throws(() => p.take(id))
  }
  assert.equal(current, null)
  assert.equal(requests.length, 6)
})
test('cancellation aborts in-flight request and prevents stale approvals', async (t) => {
  let received
  const pending = new Promise((resolve) => {
    received = resolve
  })
  const p = await service(t, () => received())
  const { id } = p.prepare('点击')
  const request = p.decide({ id, jpeg }, display)
  await pending
  p.cancel()
  await assert.rejects(request, /已取消/)
  assert.throws(() => p.take(id))
  const updated = p.prepare('请定位')
  await assert.rejects(p.decide({ id: updated.id, jpeg: new Uint8Array(1500001) }, display), /无效/)
})
test('model errors remain private', async (t) => {
  const p = await service(t, (_body, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('bad reply with private content')
  })
  await assert.rejects(p.decide({ ...p.prepare('点击'), jpeg }, display), /请检查模型服务/)
})

function reply(res, choice) {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(choice) } }] }))
}
test('cache identity includes crop, image, display and goal; hit requires a new confirmation', async (t) => {
  let time = 0
  const calls = []
  const p = await service(
    t,
    (body, res) => {
      calls.push(JSON.parse(body.messages[1].content[0].text))
      reply(res, { action: 'click', x: 500, y: 500 })
    },
    () => time,
  )
  const region = { x: 200, y: 50, width: 120, height: 90 }
  const lookup = (goal = 'click', opts = {}, screen = display) =>
    p.decide({ ...p.prepare(goal), region, jpeg, ...opts }, screen)
  const a = await lookup()
  assert.equal(a.cached, false)
  assert.deepEqual(calls[0].crop, [200, 50, 120, 90])
  const b = await lookup()
  assert.equal(b.cached, true)
  assert.equal(calls.length, 1)
  assert.throws(() => p.take(a.id))
  assert.deepEqual(p.take(b.id).command, { kind: 'click', x: 260, y: 95 })
  assert.throws(() => p.take(b.id))
  await lookup('other')
  await lookup('click', { region: { ...region, x: 201 } })
  await lookup('click', { jpeg: Uint8Array.from([255, 216, 1, 255, 217]) })
  await lookup('click', {}, { width: 1080, height: 1920 })
  await lookup('click', { useCache: false })
  assert.equal(calls.length, 6)
  assert.equal((await lookup()).cached, true)
  time = 15000
  assert.equal((await lookup()).cached, false)
  p.clear()
  assert.equal((await lookup()).cached, false)
  await assert.rejects(lookup('click', { region: { ...region, x: -1 } }), /选区/)
  assert.equal(calls.length, 8)
})
test('only first-step pointer proposals are reusable and LRU is bounded', async (t) => {
  let calls = 0
  const p = await service(t, (body, res) => {
    calls++
    const { goal } = JSON.parse(body.messages[1].content[0].text)
    const choice = {
      key: { action: 'key', key: 'tab' },
      scroll: { action: 'scroll', steps: 1, x: 2, y: 3 },
      stop: { action: 'stop' },
      done: { action: 'done' },
      '输入「abc」': { action: 'type' },
    }[goal] || { action: 'move', x: 200, y: 300 }
    reply(res, choice)
  })
  const ask = (goal, previous) => p.decide({ ...p.prepare(goal, previous), jpeg }, display)
  for (const goal of ['key', 'scroll', 'done', 'stop', '输入「abc」']) {
    await ask(goal)
    assert.equal((await ask(goal)).cached, false)
  }
  assert.equal(calls, 10)
  for (let i = 0; i < 8; i++) await ask(String(i))
  assert.equal((await ask('0')).cached, true)
  await ask('8')
  assert.equal((await ask('1')).cached, false)
  assert.equal((await ask('0')).cached, true)
  assert.equal((await ask('0', ['/move 0 0'])).cached, false)
})
test('a pixel lookup skips JPEG and issues one fresh approval only for a matching image', async (t) => {
  const p = await service(t, (_, res) => reply(res, { action: 'move', x: 500, y: 200 }))
  const fingerprint = '400x200:0.78:' + 'a'.repeat(64)
  const start = p.prepare('find')
  assert.equal(start.mayReuse, false)
  assert.equal(p.lookup({ id: start.id, fingerprint }, display), null)
  await p.decide({ id: start.id, fingerprint, jpeg }, display)
  const repeat = p.prepare('find')
  assert.equal(repeat.mayReuse, true)
  const id = repeat.id
  assert.throws(() => p.lookup({ id, fingerprint: 'invalid' }, display), /指纹/)
  assert.equal(p.lookup({ id, fingerprint: fingerprint.replace('a', 'b') }, display), null)
  const hit = p.lookup({ id, fingerprint }, display)
  assert.equal(hit.cached, true)
  assert.equal(hit.id, id)
  assert.throws(() => p.take(start.id))
  await assert.rejects(p.decide({ id, jpeg }, display))
  assert.equal(p.take(id).command.kind, 'move')
  assert.throws(() => p.take(id))
})
test('clearing the cache while awaiting a model reply prevents a late refill', async (t) => {
  let finish
  const response = new Promise((resolve) => {
    finish = resolve
  })
  const p = await service(t, (_, res) => finish(res))
  const decision = p.decide({ ...p.prepare('find'), jpeg }, display)
  const res = await response
  p.clear()
  reply(res, { action: 'move', x: 500, y: 200 })
  await decision
  assert.equal(p.prepare('find').mayReuse, false)
})
test('short actions use the same coordinate, key and literal checks as object replies', () => {
  const choose = (a) => decode(JSON.stringify(a), display, '输入「Hello」')
  for (const action of ['click', 'move', 'right'])
    assert.deepEqual(choose([action, 500, 1000]), choose({ action, x: 500, y: 1000 }))
  assert.deepEqual(
    choose(['scroll', 8, 9, -2]),
    choose({ action: 'scroll', x: 8, y: 9, steps: -2 }),
  )
  assert.equal(choose(['key', 'tab']).command.key, 'tab')
  assert.equal(choose(['type']).command.text, 'Hello')
  for (const action of ['stop', 'done']) assert.equal(choose([action]).state, action)
  for (const bad of [
    [],
    ['stop', 'x'],
    ['type', 'hello'],
    ['key', 'enter'],
    ['key', ['tab']],
    ['click', 0],
    ['move', 1, 2, 3],
    ['click', -1, 0],
    ['right', '1', 2],
    ['scroll', 1, 1, 0],
    ['scroll', 3, 4, 12],
    [['click', 1, 2], ['done']],
  ])
    assert.throws(() => choose(bad), /无效动作/)
  assert.throws(() => decode('["type"]', display), /无效动作/)
})
test('compact request is bounded and truncated model output cannot be approved', async (t) => {
  let total = 0
  const p = await service(t, (body, res) => {
    assert.equal(body.max_tokens, 32)
    assert.match(body.messages[0].content, /JSON array/)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [
          { finish_reason: total++ ? 'stop' : 'length', message: { content: '["click",2,3]' } },
        ],
      }),
    )
  })
  const first = p.prepare('find')
  await assert.rejects(p.decide({ ...first, jpeg }, display))
  assert.throws(() => p.take(first.id))
  assert.equal((await p.decide({ ...p.prepare('find'), jpeg }, display)).command.kind, 'click')
})
