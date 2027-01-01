const { channel } = require('./transport.cjs')
const { createGunzip, createBrotliDecompress, createInflate } = require('node:zlib')

function serviceURL(raw) {
  const url = new URL(raw)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
  ) {
    throw Error('模型地址须使用 HTTPS 或本地 HTTP')
  }
  return url
}

function requireKey(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw Error('请填写 API Key')
  const key = raw.trim()
  if (raw.length > 4096 || /[^\x21-\x7e]/.test(key)) throw Error('Key 格式无效，请检查空格或换行')
  return key
}

function config(env) {
  if (!env.MOUSEWING_CHAT_URL || !env.MOUSEWING_MODEL) return null
  return {
    url: serviceURL(env.MOUSEWING_CHAT_URL),
    model: env.MOUSEWING_MODEL,
    key: requireKey(env.MOUSEWING_API_KEY),
  }
}

// Only explicitly submitted /ask messages belong to the model context.
async function chat(options, prompt, entries, cancel, onText) {
  const messages = entries
    .filter((e) => e.kind === 'chat')
    .slice(0, 6)
    .reverse()
    .flatMap((e) => [
      { role: 'user', content: e.input.replace(/^\/ask\s+/i, '') },
      { role: 'assistant', content: e.output },
    ])
  messages.push({ role: 'user', content: prompt })
  // A misconfigured gateway might echo request headers. Never render or
  // persist the credential, even if a stream splits it across deltas.
  let partial = ''
  const credential = options.key
  function deliver(delta) {
    if (!credential || credential.length < 8) return onText(delta)
    const combined = partial + delta
    if (combined.includes(credential)) throw Error('已拦截含有凭据的回复')
    let prefix = Math.min(combined.length, credential.length - 1)
    while (prefix && !combined.endsWith(credential.slice(0, prefix))) prefix--
    partial = combined.slice(combined.length - prefix)
    if (prefix < combined.length) onText(combined.slice(0, combined.length - prefix))
  }
  try {
    const result = await complete(options, messages, cancel, deliver)
    if (partial) onText(partial)
    return result
  } catch (error) {
    if (error.name === 'AbortError' || /^模型请求失败 · HTTP \d{3}$/.test(error.message))
      throw error
    throw Error(error.name === 'TimeoutError' ? '问答超时' : '模型回复异常，请检查服务和模型 ID')
  }
}

async function complete(options, messages, cancel, onText, vision = false, timing = {}) {
  const headers = { 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' }
  headers.Authorization = 'Bearer ' + requireKey(options.key)
  const body = JSON.stringify({
    model: options.model,
    messages,
    stream: true,
    ...(vision && options.level
      ? {
          reasoning_effort: options.level,
          max_completion_tokens: { low: 1024, medium: 2048, high: 4096 }[options.level],
        }
      : vision
        ? { max_tokens: 32, temperature: 0 }
        : {}),
  })
  const signal = AbortSignal.any([
    cancel,
    AbortSignal.timeout(vision ? (options.level ? 30000 : 15000) : 90000),
  ])
  const client = options.channel || channel(options.url)
  const start = performance.now()
  let response
  try {
    response = await client.post(options.url, headers, body, signal, timing)
    if (response.statusCode < 200 || response.statusCode >= 300)
      throw Error('模型请求失败 · HTTP ' + response.statusCode)
    const output = await readReply(response, vision, (text) => {
      timing.firstMs ??= performance.now() - start
      onText(text)
    })
    signal.throwIfAborted()
    return output
  } catch (error) {
    response?.destroy()
    signal.throwIfAborted()
    throw error
  } finally {
    if (!options.channel) client.close()
  }
}

async function readReply(response, vision, onText) {
  let source = response
  const encoding = response.headers['content-encoding']?.toLowerCase()
  if (encoding && encoding !== 'identity') {
    const decoder = new Map([
      ['br', createBrotliDecompress],
      ['gzip', createGunzip],
      ['deflate', createInflate],
    ]).get(encoding)
    if (!decoder) throw Error('模型响应编码不受支持')
    source = decoder()
    response.on('error', (err) => source.destroy(err))
    response.pipe(source)
  }
  let finished = false
  let output = ''
  let bytes = 0
  async function* chunks() {
    for await (const chunk of source.setEncoding('utf8').iterator({ destroyOnReturn: false })) {
      bytes += chunk.length
      if (bytes > (vision ? 65536 : 4000000)) throw Error('模型响应过大')
      yield chunk
    }
  }
  function add(choice, field) {
    if (vision && choice?.finish_reason && choice.finish_reason !== 'stop')
      throw Error('模型输出不完整')
    if (choice?.finish_reason === 'stop') finished = true
    const text = choice?.[field]?.content
    if (typeof text !== 'string' || !text) return
    if (output.length + text.length > 32000) throw Error('回复超过 32000 字符')
    output += text
    onText(text)
  }
  if ((response.headers['content-type'] || '').includes('application/json')) {
    let body = ''
    for await (const chunk of chunks()) body += chunk
    add(JSON.parse(body).choices?.[0], 'message')
  } else {
    let buffer = ''
    function consume(line) {
      if (!line.startsWith('data:')) return
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return true
      if (payload) add(JSON.parse(payload).choices?.[0], 'delta')
    }
    let done = false
    for await (const chunk of chunks()) {
      if (done) continue
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines)
        if (consume(line)) {
          done = true
          break
        }
      // A gateway can delay the terminating HTTP chunk after [DONE].
      // Drain a short tail for keep-alive without delaying the decision.
      if (done && !response.complete) {
        const timer = setTimeout(() => response.destroy(), 1000)
        timer.unref()
        source.once('end', () => clearTimeout(timer))
        source.once('error', () => response.destroy())
        source.on('data', (chunk) => {
          bytes += chunk.length
          if (bytes > (vision ? 65536 : 4000000)) response.destroy()
        })
        source.resume()
        break
      }
      if (buffer.length > 200000) throw Error('模型响应格式异常')
    }
    if (!done && buffer) done = !!consume(buffer)
    if (vision && !done && !finished) throw Error('模型流中断')
  }
  if (!output.trim()) throw Error('模型没有返回文本')
  return output
}
module.exports = { serviceURL, requireKey, config, chat, complete }
