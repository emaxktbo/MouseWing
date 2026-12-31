const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('wing', {
  call: (action, value) => ipcRenderer.invoke('mw', action, value),
  desktopEnded: (callback) => ipcRenderer.on('desktop-ended', () => callback()),
  focus: (callback) => ipcRenderer.on('focus-input', () => callback()),
  stream: (callback) => ipcRenderer.on('chunk', (_event, text) => callback(text)),
})
