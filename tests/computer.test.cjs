const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { randomUUID } = require('node:crypto')
const { nativeCall, effort } = require('../src/computer.cjs')
const { planner } = require('../src/vision.cjs')
const { endpoint, providers } = require('../src/provider.cjs')
const screen = { width: 800, height: 450 }
const jpeg = Uint8Array.from([255, 216, 255, 217])
const request = (plan, { id }, permission = 3, region) =>
  plan.decide({ id, permission, jpeg, region, ...screen }, screen)
function call(action) {
  return {
    status: 'completed',
    id: 'resp_123',
    output: [{ type: 'computer_call', status: 'completed', call_id: 'call_1', actions: [action] }],
  }
}
async function model(t, replies, { protocol = 'chat', now } = {}) {
  const bodies = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push({ url: req.url, ...JSON.parse(raw) })
    const item = replies.shift()
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify(
        protocol === 'chat' ? { choices: [{ message: { content: JSON.stringify(item) } }] } : item,
      ),
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = endpoint('http://127.0.0.1:' + server.address().port + '/v1', protocol)
  const plan = planner({ url, protocol, model: 'mock', key: randomUUID(), thinking: 'auto' }, now)
  return { plan, bodies }
}
test('task grants are checked when accepting actions and cannot be reused', async (t) => {
  const { plan } = await model(t, Array(7).fill(['navigate', 600, 300]))
  assert.equal(plan.continuous(undefined), false)
  for (const permission of [0, 1, 2, 3]) {
    const job = plan.prepare('打开图标')
    const choice = await request(plan, job, permission)
    if (!permission) assert.throws(() => plan.take(job.id), /授权/)
    if (permission < 3) assert.throws(() => plan.take(job.id, true), /授权/)
    else {
      assert.ok(choice.auto)
      const pending = plan.take(job.id, true)
      assert.throws(() => plan.take(job.id, true))
      plan.cancel()
      assert.equal(pending.next(), null)
    }
  }
  const risky = await request(plan, plan.prepare('删除记录'))
  assert.equal(risky.auto, false)
  assert.throws(() => plan.take(risky.id, true), /授权/)
  await assert.rejects(request(plan, plan.prepare('图标'), 4), /权限/)
})
test('browse moves and scrolls but cannot auto-click or type', async (t) => {
  const { plan } = await model(t, [
    ['move', 10, 10],
    ['scroll', 12, 12, 3],
    ['click', 200, 300],
    ['type'],
  ])
  let job = plan.prepare('输入「Hello」')
  for (const allowed of [true, true, false, false]) {
    const choice = await request(plan, job, 2)
    assert.equal(choice.auto, allowed)
    if (!allowed) assert.throws(() => plan.take(job.id, true), /授权/)
    job = plan.take(job.id, allowed).next()
    assert.ok(job.locked)
  }
})
test('navigation can only type and enter an explicitly quoted search after a click', async (t) => {
  const { plan } = await model(t, [
    ['type'],
    ['navigate', 500, 200],
    ['type'],
    ['key', 'enter'],
    ['key', 'enter'],
  ])
  const start = () => plan.prepare('搜索「MouseWing」')
  assert.ok(!(await request(plan, start())).auto)
  let job = start()
  for (const expected of ['/click 400 90', '/type MouseWing', '/key enter']) {
    const result = await request(plan, job)
    assert.equal(result.raw, expected)
    job = plan.take(job.id, true).next()
  }
  assert.ok(!(await request(plan, start())).auto)
})
test('scope, permission, request budget and time are bound to a task', async (t) => {
  let clock = 0
  const { plan } = await model(
    t,
    Array.from({ length: 16 }, (_, i) => ['move', 100 + i * 10, 100]),
    { now: () => clock },
  )
  async function advance() {
    const choice = await request(plan, plan.prepare('浏览'), 2)
    return plan.take(choice.id, true).next()
  }
  await assert.rejects(request(plan, await advance(), 3), /权限/)
  await assert.rejects(
    request(plan, await advance(), 2, { x: 0, y: 0, width: 100, height: 100 }),
    /选区/,
  )
  const next = await advance()
  clock += 120001
  await assert.rejects(request(plan, next, 2), /上限/)
  let job = plan.prepare('浏览')
  for (let n = 0; n < 12; n++) {
    const choice = await request(plan, job, 2)
    job = plan.take(choice.id, true).next()
  }
  assert.equal(job, null)
})
test('same action is not replayed, corrections use higher effort and stop after two retries', async (t) => {
  const { plan, bodies } = await model(t, Array(4).fill(['navigate', 500, 500]))
  const first = await request(plan, plan.prepare('打开图标'))
  const next = plan.take(first.id, true).next()
  const second = await request(plan, next)
  assert.equal(second.state, 'retry')
  const third = await request(plan, second.next)
  await assert.rejects(request(plan, third.next), /停止自动重试/)
  assert.deepEqual(
    bodies.map((b) => b.reasoning_effort),
    ['low', 'low', 'high', 'high'],
  )
  assert.ok(JSON.parse(bodies[2].messages[1].content[0].text).feedback)
  assert.equal(effort('auto', '浏览然后返回', 0, 0), 'medium')
  assert.equal(effort('default', '浏览', 0, 0), undefined)
  assert.equal(effort('low', '浏览', 10, 1), 'low')
  assert.throws(() => effort('unknown', '', 0, 0))
})
test('Responses sends a single computer tool and continues with the fresh screenshot', async (t) => {
  const { plan, bodies } = await model(
    t,
    [
      call({ type: 'click', button: 'left', x: 400, y: 225 }),
      {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'DONE' }] }],
      },
    ],
    { protocol: 'responses' },
  )
  const start = plan.prepare('打开图标')
  const first = await request(plan, start)
  assert.equal(first.raw, '/click 400 225')
  const next = plan.take(start.id, true).next()
  assert.equal((await request(plan, next)).state, 'done')
  const [a, b] = bodies
  assert.equal(a.url, '/v1/responses')
  assert.deepEqual(a.tools, [{ type: 'computer' }])
  assert.equal(a.reasoning.effort, 'low')
  assert.equal(a.input[0].content[1].type, 'input_image')
  assert.equal(b.previous_response_id, 'resp_123')
  assert.equal(b.input[0].call_id, 'call_1')
  assert.equal(b.input[0].output.type, 'computer_screenshot')
  assert.ok(!plan.continuous(next.id))
})
test('batches, unapproved text, pending checks, invalid targets and unsupported actions stop', () => {
  for (const a of [
    { type: 'click', x: 800, y: 0, button: 'left' },
    { type: 'type', text: 'model generated' },
    { type: 'shell' },
    { type: 'keypress', keys: ['ctrl', 'c'] },
  ]) {
    assert.throws(() => nativeCall(call(a), 800, 450, '搜索「说明」'))
  }
  const many = call({ type: 'wait' })
  many.output[0].actions.push({ type: 'screenshot' })
  assert.throws(() => nativeCall(many, 800, 450, ''))
  const pending = call({ type: 'wait' })
  pending.output[0].pending_safety_checks = [{}]
  assert.deepEqual(nativeCall(pending, 800, 450, ''), { item: ['stop'] })
})
test('desktop only settings isolate disabled chat and validate effort and protocol', async (t) => {
  const env = { MOUSEWING_CHAT_URL: 'https://example.invalid/v1', MOUSEWING_MODEL: 'legacy' }
  env.MOUSEWING_API_KEY = randomUUID()
  const service = providers('', {}, env, { desktopOnly: true })
  t.after(() => service.close())
  await service.load()
  assert.equal(service.chat(), null)
  const profile = {
    url: 'https://example.invalid/v1/chat/completions',
    role: 'vision',
    key: randomUUID(),
    model: 'vision',
    temporary: true,
    protocol: 'responses',
    thinking: 'medium',
  }
  await service.save(profile)
  const saved = service.status().vision
  assert.equal(saved.url, 'https://example.invalid/v1/responses')
  assert.equal(saved.thinking, 'medium')
  assert.equal(saved.protocol, 'responses')
  assert.ok(!saved.key)
  assert.throws(() => service.draft({ ...profile, thinking: 'other' }))
  assert.throws(() => service.draft({ ...profile, protocol: 'other' }))
})
