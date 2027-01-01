const { contextBridge, ipcRenderer } = require('electron');

// Only the native window controls are exposed. Audio stays in the renderer,
// and the optional inference server listens only on the loopback interface.
contextBridge.exposeInMainWorld('mascot', {
  setCompact: compact => ipcRenderer.invoke('set-compact', Boolean(compact)),
  setIgnoreMouse: ignore => ipcRenderer.send('set-ignore-mouse', Boolean(ignore)),
  moveWindowBy: (dx, dy) => ipcRenderer.send('move-window-by', { dx, dy }),
  quit: () => ipcRenderer.send('quit-app')
});
