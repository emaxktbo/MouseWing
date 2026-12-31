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
    '<body style="background:#11253c;color:#93efe4;font:26px system-ui;padding:32px">MouseWing · 本地测试画面<div style="width:100px;height:70px;border-radius:18px;background:#46d6b9;position:absolute;top:42%;animation:slide 2s infinite alternate linear"></div><style>@keyframes slide{from{left:10%}to{left:70%}}</style>'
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
  return {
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
