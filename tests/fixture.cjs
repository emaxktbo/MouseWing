// The smoke run only shares this generated page. No access to the user's screen or input devices.
module.exports = (BrowserWindow) => {
  const source = new BrowserWindow({
    show: false,
    width: 800,
    height: 450,
    frame: false,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  source.webContents.setFrameRate(60)
  const html =
    '<body style="background:#11253c;color:#93efe4;font:26px system-ui;padding:32px">MouseWing · 本地测试画面<div style="position:absolute;left:48px;top:90px;padding:8px 20px;background:white;color:#32516a;border-radius:12px;font:20px system-ui;width:295px">搜索</div><div style="width:100px;height:70px;border-radius:18px;background:#46d6b9;position:absolute;top:42%;animation:slide 2s infinite alternate linear"></div><style>@keyframes slide{from{left:10%}to{left:70%}}</style>'
  const ready = source.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  const events = []
  let pos = [0, 0]
  const driver = {
    mouseMove(x, y) {
      pos = [x, y]
      events.push(['move', x, y])
    },
    getMousePosition: () => pos,
  }
  for (const name of ['mouseClick', 'keyDown', 'keyUp', 'keyPress', 'typeText', 'scrollVertical']) {
    driver[name] = (value) => events.push([name, value])
  }
  const frames = []
  const network = { connections: 0, requests: 0 }
  const server = require('node:http').createServer(async (req, res) => {
    network.requests++
    let raw = ''
    for await (const chunk of req) raw += chunk
    const chat = req.url.startsWith('/qa/')
    if (!req.headers.authorization?.startsWith('Bearer ')) {
      res.writeHead(401)
      return res.end()
    }
    if (req.method === 'GET' && req.url === (chat ? '/qa/models' : '/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: chat ? 'Text' : 'Vision' }, { id: 'Other' }] }))
    }
    const { messages, model, reasoning_effort } = JSON.parse(raw)
    if (
      model === 'Unauthorized' ||
      req.url !== (model === 'Text' ? '/qa/chat/completions' : '/v1/chat/completions')
    ) {
      res.writeHead(401)
      return res.end()
    }
    if (model === 'Slow') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: ')
      return
    }
    if (model === 'Text') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
    }
    const [text, image] = messages[1].content
    const { goal, executed, crop } = JSON.parse(text.text)
    const bytes = Buffer.from(image.image_url.url.split(',')[1], 'base64')
    const { width, height } = require('electron').nativeImage.createFromBuffer(bytes).getSize()
    frames.push({
      width,
      height,
      goal,
      executed,
      model,
      crop,
      bytes: bytes.length,
      effort: reasoning_effort,
    })
    const decision = executed.length
      ? ['done']
      : [
          goal.startsWith('把鼠标') ? 'move' : goal.includes('蓝色图标') ? 'navigate' : 'click',
          155,
          250,
        ]
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(decision) } }] }))
  })
  server.on('connection', () => network.connections++)
  const controls = { answer: 'OK 9000001 7 48 90 336 44 2 0', calls: 0, warmed: 0 }
  return {
    controls,
    network,
    async lookup(query) {
      if (query === null) {
        controls.warmed++
        return 'READY'
      }
      controls.calls++
      if (query.focused) return controls.focused || 'MISS'
      return query.names.includes('搜索') ? controls.answer : 'MISS'
    },
    frames,
    async vision() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      source.once('closed', () => server.close())
      return { url: new URL('http://127.0.0.1:' + server.address().port), model: 'Mock' }
    },
    ready,
    source,
    driver,
    events,
    display: {
      id: 42,
      label: '测试屏幕',
      bounds: { x: 0, y: 0, width: 800, height: 450 },
      scaleFactor: 1,
    },
  }
}
