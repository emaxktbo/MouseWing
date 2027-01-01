const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { gzipSync } = require('node:zlib')
const { channel } = require('../src/transport.cjs')
const { complete } = require('../src/chat.cjs')

async function fixture(t, handler, idleMs) {
  const sockets = [],
    requests = []
  const server = http.createServer(async (req, res) => {
    requests.push(req.socket)
    for await (const chunk of req) void chunk
    handler(req, res)
  })
  server.on('connection', (s) => sockets.push(s))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = new URL('http://127.0.0.1:' + server.address().port + '/v1/chat/completions')
  const client = channel(url, { idleMs })
  t.after(() => {
    client.close()
    server.close()
    server.closeAllConnections()
  })
  async function send(signal = new AbortController().signal) {
    const timing = {}
    const result = await complete(
      { url, model: 'fixture', key: require('node:crypto').randomUUID(), channel: client },
      [],
      signal,
      () => {},
      true,
      timing,
    )
    assert.equal(result, '["done"]')
    assert.ok(timing.firstMs >= timing.connectMs)
    return timing.kind
  }
  return { sockets, requests, server, client, send }
}
function respond(_, res) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
  res.end(gzipSync(JSON.stringify({ choices: [{ message: { content: '["done"]' } }] })))
}
const stream =
  'data: ' +
  JSON.stringify({ choices: [{ delta: { content: '["done"]' } }] }) +
  '\n\ndata: [DONE]\n\n'

test('preconnect sends zero HTTP bytes and repeated requests use the same TCP connection', async (t) => {
  const { server, sockets, requests, client, send } = await fixture(t, respond)
  const connected = once(server, 'connection')
  client.warm()
  client.warm()
  await connected
  assert.equal(requests.length, 0)
  assert.equal(sockets[0].bytesRead, 0)
  assert.equal(await send(), 'warm')
  client.warm()
  assert.equal(await send(), 'reuse')
  assert.equal(sockets.length, 1)
  assert.equal(requests.length, 2)
  assert.equal(requests[0], requests[1])
  assert.throws(() => client.post(new URL('https://example.invalid')), /服务已变更/)
})
test('an in-progress warm socket is claimed without a second connection', async (t) => {
  const { client, sockets, send } = await fixture(t, respond)
  client.warm()
  assert.equal(await send(), 'warm')
  assert.equal(sockets.length, 1)
})
test('idle speculative connections expire and a fresh request still succeeds', async (t) => {
  const { client, server, send, requests } = await fixture(t, respond, 100)
  const connected = once(server, 'connection')
  client.warm()
  const [socket] = await connected
  await once(socket, 'close')
  assert.equal(requests.length, 0)
  assert.equal(await send(), 'cold')
})
test('remote close falls back to a new socket and failed POSTs are never replayed', async (t) => {
  let i = 0
  const { client, send, server, requests } = await fixture(t, (req, res) => {
    if (++i === 2) return req.socket.destroy()
    res.setHeader('Connection', 'close')
    respond(req, res)
  })
  const connected = once(server, 'connection')
  client.warm()
  const [socket] = await connected
  socket.destroy()
  await sleep(30)
  assert.equal(await send(), 'cold')
  await assert.rejects(send())
  assert.equal(requests.length, 2)
  assert.equal(await send(), 'cold')
})
test('SSE returns on DONE even if the final HTTP chunk is delayed, then reuses the socket', async (t) => {
  let pending
  const { send, sockets } = await fixture(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (pending) return res.end(stream)
    pending = res
    res.write(stream)
  })
  assert.equal(await send(AbortSignal.timeout(1000)), 'cold')
  pending.end()
  await sleep(30)
  assert.equal(await send(), 'reuse')
  assert.equal(await send(), 'reuse')
  assert.equal(sockets.length, 1)
})
test('redirects are not followed and canceling a stalled stream releases its socket', async (t) => {
  let i = 0
  const { send, requests } = await fixture(t, (req, res) => {
    if (!i++) {
      res.writeHead(307, { Location: '/other' })
      return res.end()
    }
    if (i === 2) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      return res.write('data: ')
    }
    respond(req, res)
  })
  await assert.rejects(send(), /HTTP 307/)
  assert.equal(requests.length, 1)
  await assert.rejects(send(AbortSignal.timeout(100)), { name: 'TimeoutError' })
  assert.equal(await send(), 'cold')
  assert.equal(requests.length, 3)
})
test('a disconnected SSE response cannot authorize a partial decision', async (t) => {
  const { send } = await fixture(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(stream.split('data: [DONE]')[0])
  })
  await assert.rejects(send(), /中断/)
})
