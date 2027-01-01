// Only loopback, no desktop, real service, input driver or application secrets.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { channel } = require('../src/transport.cjs')
const { planner } = require('../src/vision.cjs')

async function benchmark(tls) {
  const http = tls ? require('node:https') : require('node:http')
  let calls = 0,
    connections = 0
  const server = http.createServer(tls || {}, async (req, res) => {
    calls++
    let body = ''
    for await (const chunk of req) body += chunk
    assert.equal(JSON.parse(body).max_tokens, 32)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      'data: ' +
        JSON.stringify({
          choices: [{ delta: { content: '["move",500,500]' }, finish_reason: 'stop' }],
        }) +
        '\n\ndata: [DONE]\n\n',
    )
  })
  const connected = tls ? 'secureConnection' : 'connection'
  server.on(connected, () => connections++)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = new URL(
    (tls ? 'https://localhost:' : 'http://127.0.0.1:') +
      server.address().port +
      '/v1/chat/completions',
  )
  const rows = { cold: [], warm: [], reuse: [] }
  const jpeg = Buffer.alloc(16384)
  jpeg.set([255, 216])
  jpeg.set([255, 217], jpeg.length - 2)
  const count = 20
  try {
    for (let i = 0; i < count; i++) {
      for (const mode of i % 2 ? ['warm', 'cold'] : ['cold', 'warm']) {
        const client = channel(url, { ca: tls?.cert })
        const plan = planner({
          url,
          model: 'synthetic',
          key: require('node:crypto').randomUUID(),
          channel: client,
        })
        async function sample(kind) {
          const start = performance.now()
          const step = plan.prepare('移动到中心')
          const result = await plan.decide(
            { ...step, jpeg, useCache: false },
            { width: 800, height: 450 },
          )
          const ms = performance.now() - start
          assert.equal(result.network.kind, kind)
          assert.equal(result.command.kind, 'move')
          assert.equal(result.cached, false)
          rows[kind].push({ ms, ...result.network })
          plan.cancel()
        }
        try {
          if (mode === 'warm') {
            const ready = once(server, connected, { signal: AbortSignal.timeout(3000) })
            const n = calls
            client.warm()
            await ready
            assert.equal(calls, n)
          }
          await sample(mode)
          if (mode === 'warm') await sample('reuse')
        } finally {
          client.close()
        }
      }
    }
    assert.equal(calls, count * 3)
    assert.equal(connections, count * 2)
    console.log(
      tls ? 'HTTPS' : 'HTTP',
      'loopback mock,',
      calls,
      'requests,',
      connections,
      'connections,',
      count,
      'samples per mode, milliseconds',
    )
    for (const [kind, values] of Object.entries(rows)) {
      function percentile(field, n) {
        return values
          .map((v) => v[field])
          .sort((a, b) => a - b)
          [Math.ceil(count * n) - 1].toFixed(2)
      }
      console.log(
        kind,
        'connect p50',
        percentile('connectMs', 0.5),
        'first content p50',
        percentile('firstMs', 0.5),
        'decision p50',
        percentile('ms', 0.5),
        'p95',
        percentile('ms', 0.95),
      )
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
if (require.main === module)
  benchmark().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
module.exports = benchmark
