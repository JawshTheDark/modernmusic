import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, shell, Tray, type IpcMainInvokeEvent } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import { randomInt } from 'crypto'
import { spawn, type ChildProcess } from 'child_process'
import { PlayerHost, chromeUserAgent } from './player'
import { createYt } from './yt'
import { LinkServer } from './link'
import { readStore, writeStore } from './store'
import type { AppEvent, AppInfo, LinkCookie, LinkInfo, NowPlayingMeta, YtApi } from '../shared/types'

// Development switches (ignored in a packaged build).
const dev = !app.isPackaged
const env = (name: string): string | undefined => (dev ? process.env[name] : undefined)
const GUEST = env('MYM_GUEST') === '1' // browse without signing in
const MUTED = env('MYM_MUTE') === '1' // keep the player silent
if (env('MYM_USER_DATA')) app.setPath('userData', env('MYM_USER_DATA') as string)
if (env('MYM_DEBUG_PORT')) app.commandLine.appendSwitch('remote-debugging-port', env('MYM_DEBUG_PORT') as string)

// The app starts playback itself (from its own queue), so the page must be allowed to play
// without a click landing inside it.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.userAgentFallback = chromeUserAgent()

let win: BrowserWindow | null = null
let player: PlayerHost | null = null
let yt: YtApi | null = null
let link: LinkServer | null = null
let tray: Tray | null = null
let vizProc: ChildProcess | null = null

const EVENT_TYPES = new Set(['state', 'tick', 'ended', 'error', 'media', 'audio'])

function send(event: AppEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('event', event)
}

/** Where the companion extension's unpacked files live. */
function extensionDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'extension') : join(app.getAppPath(), 'extension')
}

function iconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'build', 'icon.png')
}

function showWindow(): void {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function media(action: 'next' | 'prev' | 'playpause'): void {
  send({ type: 'media', action })
}

/** A tray icon with transport controls, plus global media-key shortcuts that work when the
 *  app is in the background. */
function setupTrayAndShortcuts(): void {
  try {
    const img = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 })
    tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img)
    tray.setToolTip('Modern Music')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Modern Music', click: showWindow },
        { type: 'separator' },
        { label: 'Play / Pause', click: () => media('playpause') },
        { label: 'Previous', click: () => media('prev') },
        { label: 'Next', click: () => media('next') },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() }
      ])
    )
    tray.on('click', showWindow)
    tray.on('double-click', showWindow)
  } catch {
    /* tray may be unavailable */
  }
  globalShortcut.register('MediaPlayPause', () => media('playpause'))
  globalShortcut.register('MediaNextTrack', () => media('next'))
  globalShortcut.register('MediaPreviousTrack', () => media('prev'))
}

/** Path to the native per-app audio-capture helper. */
function vizExe(): string {
  return app.isPackaged ? join(process.resourcesPath, 'visualizer_tap.exe') : join(app.getAppPath(), 'native', 'visualizer_tap.exe')
}

/** Start the helper capturing this app's own audio (process-tree loopback) and forward the
 *  spectrum + waveform it prints to the renderer. */
function startViz(): void {
  if (vizProc || process.platform !== 'win32') return
  try {
    const proc = spawn(vizExe(), [String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    vizProc = proc
    let buf = ''
    proc.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        const semi = line.indexOf(';')
        if (semi < 0) continue
        const bins = line.slice(0, semi).split(',').map(Number)
        const wave = line.slice(semi + 1).split(',').map(Number)
        send({ type: 'audio', bins, wave })
      }
    })
    const clear = (): void => {
      if (vizProc === proc) vizProc = null
    }
    proc.on('exit', clear)
    proc.on('error', clear)
  } catch {
    vizProc = null
  }
}

function stopViz(): void {
  if (vizProc) {
    try {
      vizProc.kill()
    } catch {
      /* already gone */
    }
    vizProc = null
  }
}

/** A stable 6-digit pairing code, kept across launches so a configured extension keeps working. */
async function pairingCode(): Promise<string> {
  const saved = (await readStore('link')) as { code?: unknown } | null
  if (saved && typeof saved.code === 'string' && /^\d{6}$/.test(saved.code)) return saved.code
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await writeStore('link', { code })
  return code
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: '#0b0b10',
    title: 'Modern Music',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#c8c8d4', height: 44 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    link?.stop()
    stopViz()
    win = null
    player = null
    yt = null
    link = null
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  player = new PlayerHost(win, send, { muted: MUTED })
  const host = player
  yt = createYt((endpoint, body, query) => host.request(endpoint, body, query))

  void pairingCode().then(async (code) => {
    link = new LinkServer({
      code,
      onCookies: (cookies: LinkCookie[]) => host.applyCookies(cookies),
      onLinked: () => send({ type: 'linked' })
    })
    await link.start()
  })

  if (dev && process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** Only the app's own interface may call these handlers. */
function fromApp(event: IpcMainInvokeEvent): void {
  if (!win || event.sender !== win.webContents) throw new Error('Unexpected caller')
}

function registerIpc(): void {
  ipcMain.handle('yt', async (event, method: string, args: unknown[]) => {
    fromApp(event)
    if (!yt || !Object.prototype.hasOwnProperty.call(yt, method)) throw new Error('Unknown request: ' + method)
    const fn = (yt as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]
    return fn.apply(yt, Array.isArray(args) ? args : [])
  })

  ipcMain.handle('player', async (event, command: string, args: unknown[]) => {
    fromApp(event)
    if (!player) throw new Error('Player is not running')
    const a = Array.isArray(args) ? args : []
    switch (command) {
      case 'load':
        return player.load(String(a[0]), Number(a[1]) || 0, a[2] !== false, (a[3] as NowPlayingMeta | undefined) ?? null)
      case 'play':
        return player.play()
      case 'pause':
        return player.pause()
      case 'seek':
        return player.seek(Number(a[0]) || 0)
      case 'volume':
        return player.volume(Number(a[0]) || 0)
      case 'mute':
        return player.mute(a[0] === true)
      case 'rate':
        return player.rate(Number(a[0]) || 1)
      case 'spectrum':
        return player.spectrum(a[0] === true)
      case 'stop':
        return player.stop()
      default:
        throw new Error('Unknown player command: ' + command)
    }
  })

  ipcMain.handle('auth', async (event, command: string) => {
    fromApp(event)
    if (!player) throw new Error('Player is not running')
    switch (command) {
      case 'state':
        return player.state()
      case 'showWeb':
        return player.showWeb()
      case 'hideWeb':
        return player.hideWeb()
      case 'signOut':
        return player.signOut()
      case 'reload':
        return player.reload()
      default:
        throw new Error('Unknown auth command: ' + command)
    }
  })

  ipcMain.handle('link', async (event, command: string): Promise<unknown> => {
    fromApp(event)
    if (!player) throw new Error('Player is not running')
    const host = player
    switch (command) {
      case 'info': {
        const info: LinkInfo = {
          code: link ? (await pairingCode()) : '',
          port: link?.port ?? 0,
          linked: link?.linked ?? false,
          signedIn: host.state().loggedIn
        }
        return info
      }
      case 'unlink':
        if (link) link.linked = false
        return host.signOut()
      case 'openFolder':
        return shell.openPath(extensionDir())
      default:
        throw new Error('Unknown link command: ' + command)
    }
  })

  ipcMain.handle('backup', async (event, command: string, payload?: unknown): Promise<unknown> => {
    fromApp(event)
    if (!win) throw new Error('No window')
    if (command === 'export') {
      const res = await dialog.showSaveDialog(win, {
        title: 'Back up Modern Music',
        defaultPath: `modern-music-backup-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (res.canceled || !res.filePath) return { ok: false }
      await fs.writeFile(res.filePath, JSON.stringify(payload ?? {}, null, 2), 'utf8')
      return { ok: true, path: res.filePath }
    }
    if (command === 'import') {
      const res = await dialog.showOpenDialog(win, {
        title: 'Restore a Modern Music backup',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (res.canceled || res.filePaths.length === 0) return null
      return JSON.parse(await fs.readFile(res.filePaths[0], 'utf8'))
    }
    throw new Error('Unknown backup command: ' + command)
  })

  ipcMain.handle('viz', (event, command: string) => {
    fromApp(event)
    if (command === 'start') startViz()
    else stopViz()
  })

  ipcMain.handle('store:read', (event, name: string) => {
    fromApp(event)
    return readStore(String(name))
  })
  ipcMain.handle('store:write', (event, name: string, data: unknown) => {
    fromApp(event)
    return writeStore(String(name), data)
  })
  ipcMain.handle('app:info', (event): AppInfo => {
    fromApp(event)
    return { guest: GUEST, version: app.getVersion() }
  })
  ipcMain.handle('app:open', (event, url: string) => {
    fromApp(event)
    if (typeof url === 'string' && /^https:\/\/(music|www)\.youtube\.com\//.test(url)) void shell.openExternal(url)
  })

  // Playback events from the controller inside the YouTube Music page. That page is not ours,
  // so accept only the known event types and copy out only the expected fields.
  ipcMain.on('player:event', (event, type: unknown, data: unknown) => {
    if (!player || event.sender !== player.view.webContents) return
    if (typeof type !== 'string' || !EVENT_TYPES.has(type)) return
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const videoId = typeof d.videoId === 'string' ? d.videoId : undefined
    if (type === 'state') send({ type, state: num(d.state), videoId, time: num(d.time), duration: num(d.duration) })
    else if (type === 'tick') send({ type, state: num(d.state), time: num(d.time), duration: num(d.duration), loaded: num(d.loaded), ad: d.ad === true, videoId })
    else if (type === 'ended') send({ type, videoId })
    else if (type === 'error') send({ type, code: num(d.code), videoId })
    else if (type === 'media' && (d.action === 'next' || d.action === 'prev')) send({ type, action: d.action })
    else if (type === 'audio') send({ type, bins: Array.isArray(d.bins) ? (d.bins as unknown[]).slice(0, 128).map((n) => (typeof n === 'number' ? n : 0)) : null })
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  void app.whenReady().then(() => {
    registerIpc()
    createWindow()
    setupTrayAndShortcuts()
  })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    tray?.destroy()
    tray = null
  })
  app.on('window-all-closed', () => app.quit())
}
