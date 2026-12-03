// Preload for the hidden YouTube Music page. It exposes exactly one function: a way for the
// injected controller to report playback events. The main process validates everything sent.

import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('__mymBridge', {
  emit: (type: unknown, data: unknown): void => {
    ipcRenderer.send('player:event', type, data)
  }
})
