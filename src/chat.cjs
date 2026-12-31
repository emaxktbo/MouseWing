function config(env) {
  if (!env.MOUSEWING_CHAT_URL || !env.MOUSEWING_MODEL) return null
  const url = new URL(env.MOUSEWING_CHAT_URL)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
  ) {
    throw Error('模型地址须使用 HTTPS 或本地 HTTP')
  }
  return { url, model: env.MOUSEWING_MODEL, key: env.MOUSEWING_API_KEY }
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

async function complete(options, messages, cancel, onText, vision = false) {
  const headers = { 'Content-Type': 'application/json' }
  if (options.key) headers.Authorization = 'Bearer ' + options.key
  const response = await fetch(options.url, {
    method: 'POST',
    headers,
    redirect: 'error',
    signal: AbortSignal.any([cancel, AbortSignal.timeout(vision ? 15000 : 90000)]),
    body: JSON.stringify({
      model: options.model,
      messages,
      stream: true,
      ...(vision ? { max_tokens: 96, temperature: 0 } : {}),
    }),
  })
  if (!response.ok) throw Error('模型请求失败 · HTTP ' + response.status)
  let output = ''
  let bytes = 0
  async function* chunks() {
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      bytes += chunk.length
      if (bytes > (vision ? 65536 : 4000000)) throw Error('模型响应过大')
      yield chunk
    }
  }
  function add(text) {
    if (typeof text !== 'string' || !text) return
    if (output.length + text.length > 32000) throw Error('回复超过 32000 字符')
    output += text
    onText(text)
  }
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    let body = ''
    for await (const chunk of chunks()) body += chunk
    add(JSON.parse(body).choices?.[0]?.message?.content)
  } else {
    let buffer = ''
    function consume(line) {
      if (!line.startsWith('data:')) return
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return true
      if (payload) add(JSON.parse(payload).choices?.[0]?.delta?.content)
    }
    stream: for await (const chunk of chunks()) {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) if (consume(line)) break stream
      if (buffer.length > 200000) throw Error('模型响应格式异常')
    }
    if (buffer) consume(buffer)
  }
  if (!output.trim()) throw Error('模型没有返回文本')
  return output
}
module.exports = { config, chat, complete }
