// One channel per applied provider. A speculative socket has no HTTP request,
// headers or user content. Hand it to the normal Agent only for this endpoint.
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')

function channel(url, { idleMs = 15000, ca } = {}) {
  const endpoint = url.href
  const secure = url.protocol === 'https:'
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const port = url.port ? Number(url.port) : secure ? 443 : 80
  const protocol = secure ? https : http
  const agent = new protocol.Agent({
    keepAlive: true,
    maxSockets: 2,
    maxFreeSockets: 1,
    timeout: idleMs,
    ...(secure ? { ca, rejectUnauthorized: true } : {}),
  })
  const connect = agent.createConnection.bind(agent)
  let spare,
    closed = false
  const warmed = new WeakSet()

  agent.createConnection = (options, callback) => {
    const socket = spare?.claim()
    if (!socket) return connect(options, callback)
    warmed.add(socket)
    return socket
  }

  function warm() {
    if (
      closed ||
      spare ||
      Object.values(agent.freeSockets).some((list) => list.length) ||
      Object.values(agent.sockets).some((list) => list.length)
    )
      return
    let socket
    try {
      socket = secure
        ? tls.connect({
            host,
            port,
            ca,
            servername: net.isIP(host) ? undefined : host,
            rejectUnauthorized: true,
          })
        : net.connect({ host, port })
    } catch {
      return
    }
    socket.unref()
    const timer = setTimeout(drop, idleMs)
    timer.unref()
    const entry = (spare = { claim, drop })
    function detach() {
      if (spare === entry) spare = undefined
      clearTimeout(timer)
      socket.off('readable', drop)
      socket.off('close', drop)
      socket.off('error', drop)
    }
    function drop() {
      detach()
      socket.destroy()
    }
    function claim() {
      if (socket.destroyed || socket.readableEnded || socket.readableLength) {
        drop()
        return
      }
      detach()
      socket.ref()
      return socket
    }
    socket.once('readable', drop)
    socket.once('close', drop)
    socket.once('error', drop)
  }

  function close() {
    closed = true
    spare?.drop()
    agent.destroy()
  }

  function post(target, headers, body, signal, timing) {
    if (closed || target.href !== endpoint) throw Error('服务已变更')
    signal.throwIfAborted()
    const start = performance.now()
    return new Promise((resolve, reject) => {
      const req = protocol.request(
        target,
        {
          agent,
          method: 'POST',
          signal,
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
        },
        resolve,
      )
      req.once('error', reject)
      req.once('socket', (socket) => {
        timing.kind = req.reusedSocket ? 'reuse' : warmed.has(socket) ? 'warm' : 'cold'
        const ready = () => {
          timing.connectMs = performance.now() - start
        }
        if (socket.connecting || (secure && socket.secureConnecting))
          socket.once(secure ? 'secureConnect' : 'connect', ready)
        else ready()
      })
      req.end(body)
    })
  }
  return { warm, close, post }
}
module.exports = { channel }
