// Preload for the app's own interface.

import { contextBridge, ipcRenderer } from 'electron'
import type { AppEvent, Bridge } from '../shared/types'

const bridge: Bridge = {
  platform: process.platform,
  yt: (method, ...args) => ipcRenderer.invoke('yt', method, args),
  player: (command, ...args) => ipcRenderer.invoke('player', command, args),
  auth: (command, ...args) => ipcRenderer.invoke('auth', command, args),
  link: (command, ...args) => ipcRenderer.invoke('link', command, args),
  viz: (command) => ipcRenderer.invoke('viz', command),
  shareLookup: (url) => ipcRenderer.invoke('share:lookup', url),
  spotify: (method, ...args) => ipcRenderer.invoke('spotify', method, args),
  backup: (command, data) => ipcRenderer.invoke('backup', command, data),
  readStore: (name) => ipcRenderer.invoke('store:read', name),
  writeStore: (name, data) => ipcRenderer.invoke('store:write', name, data),
  info: () => ipcRenderer.invoke('app:info'),
  lyrics: (song) => ipcRenderer.invoke('lyrics', song),
  genre: (song) => ipcRenderer.invoke('genre', song),
  takeout: () => ipcRenderer.invoke('history:takeout'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  downloadUpdate: () => ipcRenderer.invoke('update', 'download'),
  installUpdate: () => ipcRenderer.invoke('update', 'install'),
  updatesOnQuit: () => ipcRenderer.invoke('update', 'onQuit'),
  prefs: () => ipcRenderer.invoke('prefs'),
  setPrefs: (patch) => ipcRenderer.invoke('prefs', patch),
  discordState: () => ipcRenderer.invoke('discord:state'),
  scrobble: (command, ...args) => ipcRenderer.invoke('scrobble', command, args),
  skipParts: (videoId) => ipcRenderer.invoke('skipParts', videoId),
  nowPlaying: (now) => ipcRenderer.send('now', now),
  mini: (command) => ipcRenderer.invoke('mini', command),
  miniDo: (action, value) => ipcRenderer.send('mini:do', action, value),
  together: {
    host: (relay) => ipcRenderer.invoke('together', 'host', relay),
    join: (invite) => ipcRenderer.invoke('together', 'join', invite),
    leave: () => ipcRenderer.invoke('together', 'leave'),
    send: (message) => ipcRenderer.invoke('together', 'send', message)
  },
  remote: {
    info: () => ipcRenderer.invoke('remote', 'info'),
    setEnabled: (enabled) => ipcRenderer.invoke('remote', 'setEnabled', enabled),
    newCode: () => ipcRenderer.invoke('remote', 'newCode'),
    setGuestEnabled: (enabled) => ipcRenderer.invoke('remote', 'setGuestEnabled', enabled),
    newGuestCode: () => ipcRenderer.invoke('remote', 'newGuestCode'),
    setAllowSessionSync: (allow) => ipcRenderer.invoke('remote', 'setAllowSessionSync', allow),
    unpair: (deviceId) => ipcRenderer.invoke('remote', 'unpair', deviceId),
    selectTarget: (target, handoffSnapshot) => ipcRenderer.invoke('remote', 'selectTarget', target, handoffSnapshot),
    sendCommand: (deviceId, command) => ipcRenderer.invoke('remote', 'sendCommand', deviceId, command),
    pushState: (state) => ipcRenderer.send('remote:state', state),
    pushLibrary: (snapshot) => ipcRenderer.send('remote:library', snapshot),
    pushMeta: (snapshot) => ipcRenderer.send('remote:meta', snapshot),
    respondSessionSync: (deviceId, allow) => ipcRenderer.invoke('remote:respondSessionSync', deviceId, allow),
    peerState: () => ipcRenderer.invoke('remote', 'peerState'),
    peerDiscover: () => ipcRenderer.invoke('remote', 'peerDiscover'),
    peerPair: (input) => ipcRenderer.invoke('remote', 'peerPair', input),
    peerPairUri: (uri) => ipcRenderer.invoke('remote', 'peerPairUri', uri),
    peerConnect: (serverId) => ipcRenderer.invoke('remote', 'peerConnect', serverId),
    peerDisconnect: () => ipcRenderer.invoke('remote', 'peerDisconnect'),
    peerForget: (serverId) => ipcRenderer.invoke('remote', 'peerForget', serverId),
    peerWake: (serverId) => ipcRenderer.invoke('remote', 'peerWake', serverId),
    peerControl: (mode, transfer, handoffSnapshot) => ipcRenderer.invoke('remote', 'peerControl', mode, transfer, handoffSnapshot),
    peerCommand: (command) => ipcRenderer.invoke('remote', 'peerCommand', command),
    peerPushPlayback: (snapshot) => ipcRenderer.send('remote:peerPlayback', snapshot),
    peerMetaAction: (action) => ipcRenderer.send('remote:peerMetaAction', action),
    peerImportSession: () => ipcRenderer.invoke('remote', 'peerImportSession')
  },
  openExternal: (url) => ipcRenderer.invoke('app:open', url),
  takeLink: () => ipcRenderer.invoke('app:takeLink'),
  linksReady: (ready) => ipcRenderer.invoke('app:linksReady', ready),
  onEvent: (listener) => {
    const handler = (_event: unknown, payload: AppEvent): void => listener(payload)
    ipcRenderer.on('event', handler)
    return () => {
      ipcRenderer.removeListener('event', handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', bridge)
