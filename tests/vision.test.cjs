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
async function service(t, handler) {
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
  return planner({ url: new URL('http://127.0.0.1:' + server.address().port), model: 'synthetic' })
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
