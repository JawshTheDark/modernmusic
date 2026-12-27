import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, shell, Tray, type IpcMainInvokeEvent } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import { randomInt } from 'crypto'
import { spawn, type ChildProcess } from 'child_process'
import { PlayerHost, chromeUserAgent } from './player'
import { Decks } from './decks'
import { parseTakeout } from './takeout'
import { createYt } from './yt'
import { LinkServer } from './link'
import { readStore, writeStore } from './store'
import { createSpotify } from './spotify'
import { startLinuxViz } from './viz-linux'
import { buildFirefoxAddon, FIREFOX_ADDON_FILE } from './firefox'
import { changePrefs, prefs, publicPrefs, savePrefs, WITH_SYSTEM } from './prefs'
import { MiniPlayer, onMoved, SongNotifier, TaskbarButtons, usableBox } from './desktop'
import { DISCORD_APP_ID, DiscordStatus } from './discord'
import { Scrobbler } from './scrobble'
import { skipParts } from './sponsor'
import { canInstallUpdates, downloadUpdate, installUpdate, updatesOnQuit } from './updater'
import { readInvite, Together } from './together'
import { fetchGenre } from './genre'
import { RemoteServer } from './remote'
import { parseRemotePairUri, RemotePeerClient } from './remoteClient'
import type { AppEvent, AppInfo, LinkCookie, LinkInfo, Lyrics, MiniAction, NowPlaying, NowPlayingMeta, RemoteCommand, RemoteLibrarySnapshot, RemoteMetaSnapshot, RemotePlaybackSnapshot, SharedLinkInfo, SpotifyApi, TakeoutImport, UpdateInfo, YtApi } from '../shared/types'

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
let decks: Decks | null = null
let yt: YtApi | null = null
let link: LinkServer | null = null
let remote: RemoteServer | null = null
let remoteClient: RemotePeerClient | null = null
let tray: Tray | null = null
let vizProc: ChildProcess | null = null
let vizStop: (() => void) | null = null
let localVizWanted = false
let spotify: SpotifyApi | null = null

const EVENT_TYPES = new Set(['state', 'tick', 'ended', 'error', 'media', 'audio'])

function send(event: AppEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send('event', event)
}

const LINUX = process.platform === 'linux'
const MAC = process.platform === 'darwin'
/** the app is really closing, not just its window (on a Mac those are different things) */
let quitting = false

// ---- what the app does outside its own window ----

let now: NowPlaying | null = null
const mini = new MiniPlayer((open) => {
  send({ type: 'mini', open })
  // closed on its own (Alt+F4, say) while the main window was put away: don't leave nothing on screen
  if (!open && !quitting && (win?.isMinimized() || (MAC && win && !win.isVisible()))) showWindow()
})
const taskbar = new TaskbarButtons(() => win, (action) => media(action))
const notifier = new SongNotifier(() => !!win?.isFocused() || mini.isOpen, () => showWindow())
const discord = new DiscordStatus((state) => send({ type: 'discord', state }))
const scrobbler = new Scrobbler((text) => send({ type: 'notice', text }))
const together = new Together((event) => send({ type: 'together', event }))

function setNow(next: NowPlaying | null): void {
  now = next
  mini.send({ type: 'now', now })
  taskbar.update(now)
  notifier.update(now)
  discord.update(now)
  scrobbler.update(now)
}

const STATUSES = new Set(['playing', 'paused', 'loading'])
const MINI_ACTIONS = new Set<string>(['toggle', 'next', 'prev', 'seek', 'volume', 'mute', 'like', 'target'] satisfies MiniAction[])

/** Where the companion extension's unpacked files ship. */
function bundledExtensionDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'extension') : join(app.getAppPath(), 'extension')
}

/** The folder the user loads into their browser. On Linux and the Mac the shipped copy is no
 *  good for that: a Mac app is a closed package in file dialogs, and an AppImage is mounted at a different temporary path on every launch, and the browser
 *  reads an unpacked extension from its folder each time it starts. So the extension is copied
 *  into the user's own data folder, which stays put, and refreshed on every launch. */
async function extensionDir(): Promise<string> {
  const bundled = bundledExtensionDir()
  if (!(LINUX || MAC) || !app.isPackaged) return bundled
  const stable = join(app.getPath('userData'), 'extension')
  try {
    await fs.cp(bundled, stable, { recursive: true, force: true })
    return stable
  } catch {
    return bundled
  }
}

/** The Firefox edition of the extension: a single .xpi in the user's data folder, made from
 *  the bundled extension so the two can never drift apart (see firefox.ts). */
async function firefoxAddonPath(): Promise<string> {
  const file = join(app.getPath('userData'), 'firefox', FIREFOX_ADDON_FILE)
  try {
    await buildFirefoxAddon(bundledExtensionDir(), file)
  } catch {
    /* keep whatever was built before */
  }
  return file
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

// ---- links handed to the app from outside ----
//
// No desktop system lets an app claim one website's links (only a browser receives https
// links), so YouTube Music links reach the app three other ways: the companion extension
// passes on the ones the browser is about to open, the system starts the app for
// `modernmusic://open?url=…` links, and a link can be given on the command line.

/** Where releases are published. */
const REPO = 'JawshTheDark/modernmusic'

/** Whether version `a` is later than `b`, comparing the dotted numbers ("0.10.0" is later than "0.9.3"). */
function newerVersion(a: string, b: string): boolean {
  const parts = (v: string): number[] => v.split(/[.+-]/).map((n) => parseInt(n, 10) || 0)
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}

const SCHEME = 'modernmusic'
const LINK_HOST = /^(music\.youtube\.com|www\.youtube\.com|m\.youtube\.com|youtube\.com|youtu\.be|song\.link|album\.link|odesli\.co)$/i
/** song.link pages: the "opens anywhere" links this app shares, and the same for albums. */
const SONG_LINK_HOST = /^(song\.link|album\.link|odesli\.co)$/i
let pendingLink: string | null = null
/** whether the interface is past its sign-in screens and can open a link right now */
let takingLinks = false

/** The music link inside whatever arrived, or null. This comes from outside the app, so only
 *  https links to YouTube's own sites and song.link get through, and the interface only ever
 *  uses them to look up a song, album, artist or playlist. */
function incomingLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null
  // an invite to listen together; joining is confirmed in the app, as it means connecting to someone
  if (raw.startsWith(SCHEME + ':') && (readInvite(raw) || parseRemotePairUri(raw))) return raw
  try {
    let u = new URL(raw)
    if (u.protocol === SCHEME + ':') u = new URL(u.searchParams.get('url') ?? '')
    return u.protocol === 'https:' && LINK_HOST.test(u.hostname) ? u.href : null
  } catch {
    return null
  }
}

const linkFromArgs = (argv: string[]): string | null => argv.slice(1).map(incomingLink).find((link) => link !== null) ?? null

/** Holds the link until the interface collects it (it may still be starting up). */
function deliverLink(link: string): void {
  pendingLink = link
  send({ type: 'open-link' })
  showWindow()
}

/** A tray icon with transport controls, plus global media-key shortcuts that work when the
 *  app is in the background. */
function setupTrayAndShortcuts(): void {
  try {
    // Linux panels draw tray icons larger than the Windows notification area does.
    const size = LINUX ? 24 : 16
    const img = nativeImage.createFromPath(iconPath()).resize({ width: size, height: size })
    tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img)
    tray.setToolTip('Modern Music')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Modern Music', click: showWindow },
        {
          label: 'Mini player',
          click: openMini
        },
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
  // On Linux desktops the media keys usually arrive through the desktop's own media controls
  // (MPRIS), which the player page answers by itself; these shortcuts cover the rest, and may
  // simply be refused where the desktop keeps the keys. A Mac's media keys arrive the same way
  // as Linux's, and asking for them here would bring up a request for accessibility access.
  if (MAC) return
  try {
    globalShortcut.register('MediaPlayPause', () => media('playpause'))
    globalShortcut.register('MediaNextTrack', () => media('next'))
    globalShortcut.register('MediaPreviousTrack', () => media('prev'))
  } catch {
    /* shortcuts unavailable */
  }
}

/** The menu bar. Without an Edit menu, copy and paste would not work in text boxes on a Mac. */
function macMenu(): Menu {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'Controls',
      submenu: [
        { label: 'Play or Pause', click: () => media('playpause') },
        { label: 'Next', accelerator: 'Cmd+Right', registerAccelerator: false, click: () => media('next') },
        { label: 'Previous', accelerator: 'Cmd+Left', registerAccelerator: false, click: () => media('prev') },
        { type: 'separator' },
        { label: 'Mini Player', click: () => openMini() }
      ]
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, { role: 'close' }, { type: 'separator' }, { label: 'Modern Music', click: showWindow }]
    }
  ])
}

function openMini(): void {
  mini.open()
  // put away, rather than shrunk into the Dock
  if (MAC) win?.hide()
  else win?.minimize()
}

/** Music sites whose shared links the app will read a preview from. */
const SHARE_HOSTS = ['open.spotify.com', 'spotify.link', 'music.apple.com', 'song.link', 'album.link', 'odesli.co', 'tidal.com', 'deezer.com', 'deezer.page.link', 'soundcloud.com', 'bandcamp.com']
const shareHostOk = (host: string): boolean => SHARE_HOSTS.some((h) => host === h || host.endsWith('.' + h))

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (whole, name: string) => {
    const k = name.toLowerCase()
    if (k === 'amp') return '&'
    if (k === 'quot') return '"'
    if (k === 'apos') return "'"
    if (k === 'lt') return '<'
    if (k === 'gt') return '>'
    if (k === 'nbsp') return ' '
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
    try {
      return String.fromCodePoint(code)
    } catch {
      return whole
    }
  })
}

/** Path to the native per-app audio-capture helper. */
function vizExe(): string {
  return app.isPackaged ? join(process.resourcesPath, 'visualizer_tap.exe') : join(app.getAppPath(), 'native', 'visualizer_tap.exe')
}

/** Start the helper capturing this app's own audio (process-tree loopback) and forward the
 *  spectrum + waveform it prints to the renderer and any subscribed remote controller. */
function emitVizFrame(bins: number[] | null, wave?: number[] | null): void {
  const localAllowed = (!remote || remote.info().activeTarget === 'desktop') && (!remoteClient || !remoteClient.isRemoteControlling())
  if (localVizWanted && localAllowed) send({ type: 'audio', bins, wave })
  if (localAllowed) {
    if (remote?.hasVizSubscribers()) remote.pushVizFrame(bins, wave)
    if (remoteClient?.wantsLocalViz()) remoteClient.pushVizFrame(bins, wave)
  }
}

function syncVizState(): void {
  const localAllowed = (!remote || remote.info().activeTarget === 'desktop') && (!remoteClient || !remoteClient.isRemoteControlling())
  const shouldCapture =
    localAllowed && (localVizWanted || (remote?.hasVizSubscribers() ?? false) || (remoteClient?.wantsLocalViz() ?? false))
  if (shouldCapture) startViz()
  else stopViz()

  if (!localAllowed && localVizWanted) {
    if (remoteClient?.isRemoteControlling()) {
      remote?.setControllerVizSub(null, false)
      remoteClient.setRemoteVizSub(true)
    } else if (remote && remote.info().activeTarget !== 'desktop') {
      remoteClient?.setRemoteVizSub(false)
      remote.setControllerVizSub(remote.info().activeTarget, true)
    }
  } else {
    remoteClient?.setRemoteVizSub(false)
    remote?.setControllerVizSub(null, false)
  }
}

function startViz(): void {
  if (LINUX) {
    // No helper program on Linux: the sound server can record one app's stream (viz-linux.ts).
    vizStop ??= startLinuxViz({
      pids: () => [process.pid, ...app.getAppMetrics().map((m) => m.pid)],
      appName: app.getName(),
      onFrame: (bins, wave) => emitVizFrame(bins, wave)
    })
    return
  }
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
        emitVizFrame(bins, wave)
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
  if (vizStop) {
    vizStop()
    vizStop = null
  }
  if (vizProc) {
    try {
      vizProc.kill()
    } catch {
      /* already gone */
    }
    vizProc = null
  }
}

async function lookupShareUrl(raw: string): Promise<SharedLinkInfo> {
  let url: URL
  try {
    url = new URL(String(raw).trim())
  } catch {
    throw new Error('That is not a link')
  }
  if (url.protocol !== 'https:' || !shareHostOk(url.hostname)) throw new Error('Links from that site are not supported yet')
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ModernMusic link preview)', Accept: 'text/html,application/xhtml+xml' }
  })
  if (!res.ok) throw new Error('That link returned an error (' + res.status + ')')
  const final = new URL(res.url)
  if (!shareHostOk(final.hostname)) throw new Error('That link led somewhere unexpected')
  const html = (await res.text()).slice(0, 600000)
  const meta = (prop: string): string | undefined => {
    const m =
      html.match(new RegExp('<meta[^>]*(?:property|name)=["\']' + prop + '["\'][^>]*content="([^"]*)"', 'i')) ??
      html.match(new RegExp('<meta[^>]*content="([^"]*)"[^>]*(?:property|name)=["\']' + prop + '["\']', 'i'))
    return m ? decodeEntities(m[1]).trim() : undefined
  }
  const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i)
  return {
    host: final.hostname,
    path: final.pathname + final.search,
    title: meta('og:title') ?? meta('twitter:title') ?? (titleTag ? decodeEntities(titleTag[1]).trim() : undefined),
    description: meta('og:description') ?? meta('twitter:description'),
    type: meta('og:type')
  }
}

async function fetchLyrics(song: unknown): Promise<Lyrics | null> {
  const s = (song && typeof song === 'object' ? song : {}) as Record<string, unknown>
  const title = typeof s.title === 'string' ? s.title.slice(0, 200) : ''
  const artist = typeof s.artist === 'string' ? s.artist.slice(0, 200) : ''
  if (!title) return null
  const headers = { 'User-Agent': 'ModernMusic (https://github.com/' + REPO + ')' }
  const pick = (row: Record<string, unknown> | null | undefined): Lyrics | null => {
    if (!row) return null
    const synced = typeof row.syncedLyrics === 'string' && row.syncedLyrics.trim() ? row.syncedLyrics : undefined
    const plain = typeof row.plainLyrics === 'string' && row.plainLyrics.trim() ? row.plainLyrics : undefined
    const instrumental = row.instrumental === true
    return synced || plain || instrumental ? { synced, plain, instrumental } : null
  }
  if (artist && typeof s.duration === 'number' && s.duration > 0) {
    const q = new URLSearchParams({ track_name: title, artist_name: artist, duration: String(Math.round(s.duration)) })
    if (typeof s.album === 'string' && s.album) q.set('album_name', s.album.slice(0, 200))
    const res = await fetch('https://lrclib.net/api/get?' + q.toString(), { headers, signal: AbortSignal.timeout(12000) })
    if (res.ok) {
      const hit = pick((await res.json()) as Record<string, unknown>)
      if (hit) return hit
    }
  }
  const q = new URLSearchParams({ track_name: title })
  if (artist) q.set('artist_name', artist)
  const res = await fetch('https://lrclib.net/api/search?' + q.toString(), { headers, signal: AbortSignal.timeout(12000) })
  if (!res.ok) return null
  const rows = (await res.json()) as Array<Record<string, unknown>>
  if (!Array.isArray(rows) || rows.length === 0) return null
  const want = typeof s.duration === 'number' ? s.duration : 0
  const score = (r: Record<string, unknown>): number => (want && typeof r.duration === 'number' ? Math.abs(r.duration - want) : 5) + (typeof r.syncedLyrics === 'string' && r.syncedLyrics ? 0 : 3)
  const plain = (v: unknown): string => String(v ?? '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const same = (a: string, b: string): boolean => a !== '' && b !== '' && (a.includes(b) || b.includes(a))
  const wantTitle = plain(title)
  const wantArtist = plain(artist.split(/,|&| feat/i)[0])
  const fits = rows.filter((r) => same(plain(r.trackName ?? r.name), wantTitle) && (wantArtist === '' || same(plain(r.artistName), wantArtist)))
  if (fits.length === 0 || wantTitle.length < 2) return null
  const best = fits.slice().sort((a, b) => score(a) - score(b))[0]
  const far = want && typeof best.duration === 'number' && Math.abs(best.duration - want) > 4
  const out = pick(best)
  return out && far ? { ...out, synced: undefined, plain: out.plain ?? out.synced?.replace(/^\[[^\]]*\]\s?/gm, '') } : out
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
    ...usableBox(prefs().window),
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: '#0b0b10',
    title: 'Modern Music',
    titleBarStyle: 'hidden',
    ...(MAC ? { trafficLightPosition: { x: 16, y: 15 } } : { titleBarOverlay: { color: '#00000000', symbolColor: '#c8c8d4', height: 44 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  win.once('ready-to-show', () => {
    // started along with the computer: be ready, but stay out of the way
    if (process.argv.includes(WITH_SYSTEM) || (MAC && app.getLoginItemSettings().wasOpenedAtLogin)) win?.minimize()
    else if (prefs().window?.maximized) win?.maximize()
    else win?.show()
    taskbar.update(now, true)
  })
  win.on('show', () => taskbar.update(now, true))
  onMoved(win, (box, maximized) => savePrefs({ window: { ...box, maximized } }))
  // On a Mac the red button puts the window away and the music plays on; the Dock icon brings
  // it back, and Cmd+Q quits.
  win.on('close', (event) => {
    if (!MAC || quitting) return
    event.preventDefault()
    if (win?.isFullScreen()) {
      win.once('leave-full-screen', () => win?.hide())
      win.setFullScreen(false)
    } else win?.hide()
  })
  win.on('closed', () => {
    takingLinks = false
    link?.stop()
    remote?.stop()
    stopViz()
    together.leave()
    discord.drop()
    mini.close()
    win = null
    player = null
    decks = null
    yt = null
    link = null
    remote = null
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  decks = new Decks(win, send, { muted: MUTED })
  player = decks.main
  const host = player
  yt = createYt((endpoint, body, query) => host.request(endpoint, body, query))

  void pairingCode().then(async (code) => {
    link = new LinkServer({
      code,
      onCookies: (cookies: LinkCookie[]) => host.applyCookies(cookies),
      onLinked: () => send({ type: 'linked' }),
      onOpen: async (url) => {
        const found = incomingLink(url)
        // On a sign-in screen the link could only wait unseen, so leave it with the browser.
        if (!found?.startsWith('https:') || !takingLinks) return false
        // YouTube Music and song.link links are always taken. A plain YouTube link is taken
        // only when it is a song — a shared song often arrives that way (Discord's preview
        // card links to youtube.com) — and anything else on YouTube is left for the browser.
        const u = new URL(found)
        if (u.hostname !== 'music.youtube.com' && !SONG_LINK_HOST.test(u.hostname)) {
          const id = u.hostname === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v')
          if (!id || !/^[\w-]{11}$/.test(id) || !yt) return false
          if (!(await yt.isSong(id).catch(() => false))) return false
        }
        deliverLink(found)
        return true
      }
    })
    await link.start()
  })

  const isLocalOutputAllowed = (): boolean =>
    (!remote || remote.info().activeTarget === 'desktop') && (!remoteClient || !remoteClient.isRemoteControlling())

  const syncOutputSilence = (): void => {
    const allowed = isLocalOutputAllowed()
    decks?.setRemoteSilenced(!allowed)
    if (!allowed) void decks?.stop()
    syncVizState()
  }

  remote = new RemoteServer({
    storage: {
      read: () => readStore('remote'),
      write: (data) => writeStore('remote', data)
    },
    getYt: () => yt,
    getCookies: async () => {
      const cookies = await host.currentCookies()
      return cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain ?? 'youtube.com',
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        hostOnly: c.hostOnly,
        session: c.session,
        expirationDate: c.expirationDate,
        sameSite: c.sameSite
      }))
    },
    lookupLyrics: (song) => fetchLyrics(song),
    lookupShare: (raw) => lookupShareUrl(raw),
    onInfo: (info) => send({ type: 'remote-info', info }),
    onCommand: (deviceId, deviceName, command) => send({ type: 'remote-command', deviceId, deviceName, command }),
    onTarget: (target, deviceName, handoff) => {
      syncOutputSilence()
      send({ type: 'remote-target', target, deviceName, handoff })
    },
    onPhonePlayback: (deviceId, state) => send({ type: 'remote-playback', deviceId, state }),
    onSyncPrompt: (deviceId, deviceName) => send({ type: 'remote-sync-prompt', deviceId, deviceName }),
    onMetaAction: (_deviceId, _deviceName, action) => send({ type: 'remote-meta-action', action }),
    onVizSub: () => syncVizState(),
    onVizFrame: (bins, wave) => {
      if (localVizWanted && !isLocalOutputAllowed()) send({ type: 'audio', bins, wave })
    }
  })
  void remote.init()

  remoteClient = new RemotePeerClient({
    storage: {
      read: () => readStore('peers'),
      write: (data) => writeStore('peers', data)
    },
    getOwnServerId: () => remote?.info().serverId ?? null,
    applyCookies: async (cookies) => (player ? player.applyCookies(cookies) : 0),
    onState: (state) => {
      syncOutputSilence()
      send({ type: 'peer-state', state })
    },
    onCommand: (deviceId, deviceName, command) => send({ type: 'remote-command', deviceId, deviceName, command }),
    onTarget: (activeTarget, handoff) => {
      syncOutputSilence()
      send({ type: 'peer-target', activeTarget, handoff })
    },
    onError: (error) => send({ type: 'remote-error', error }),
    onVizSub: () => syncVizState(),
    onVizFrame: (bins, wave) => {
      if (localVizWanted && !isLocalOutputAllowed()) send({ type: 'audio', bins, wave })
    }
  })
  void remoteClient.init()

  if (dev && process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** Only the app's own interface may call these handlers. */
function fromApp(event: IpcMainInvokeEvent): void {
  if (!win || event.sender !== win.webContents) throw new Error('Unexpected caller')
}

/** The same, or the mini player. */
function fromAppOrMini(event: IpcMainInvokeEvent): void {
  if (!mini.isSender(event.sender)) fromApp(event)
}

function registerIpc(): void {
  ipcMain.handle('yt', async (event, method: string, args: unknown[]) => {
    fromApp(event)
    const cleanArgs = Array.isArray(args) ? args : []
    const localLoggedIn = player?.state().loggedIn ?? false
    if (remoteClient?.isConnected() && (remoteClient.isRemoteControlling() || !localLoggedIn)) {
      return remoteClient.ytProxy(method, cleanArgs)
    }
    if (!yt || !Object.prototype.hasOwnProperty.call(yt, method)) throw new Error('Unknown request: ' + method)
    const fn = (yt as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]
    return fn.apply(yt, cleanArgs)
  })

  const localPlaybackAllowed = (): boolean =>
    (!remote || remote.info().activeTarget === 'desktop') && (!remoteClient || !remoteClient.isRemoteControlling())

  ipcMain.handle('player', async (event, command: string, args: unknown[]) => {
    fromApp(event)
    if (!player || !decks) throw new Error('Player is not running')
    if ((command === 'cue' || command === 'cross' || command === 'load' || command === 'play') && !localPlaybackAllowed()) {
      decks.setRemoteSilenced(true)
      await decks.stop()
      return
    }
    const a = Array.isArray(args) ? args : []
    const meta = (v: unknown): NowPlayingMeta | null => (v as NowPlayingMeta | undefined) ?? null
    switch (command) {
      case 'cue':
        return decks.cue(String(a[0]), meta(a[1]))
      case 'cross':
        return decks.cross(String(a[0]), meta(a[1]), Number(a[2]) || 0)
      case 'load':
        return decks.load(String(a[0]), Number(a[1]) || 0, a[2] !== false, meta(a[3]))
      case 'play':
        return decks.play()
      case 'pause':
        return decks.pause()
      case 'seek':
        return decks.seek(Number(a[0]) || 0)
      case 'volume':
        return decks.volume(Number(a[0]) || 0)
      case 'mute':
        return decks.mute(a[0] === true)
      case 'rate':
        return decks.rate(Number(a[0]) || 1)
      case 'level':
        return decks.level(a[0] === true)
      case 'spectrum':
        return decks.spectrum(a[0] === true)
      case 'stop':
        return decks.stop()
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
          signedIn: host.state().loggedIn,
          extensionPath: await extensionDir(),
          firefoxPath: await firefoxAddonPath()
        }
        return info
      }
      case 'unlink':
        if (link) link.linked = false
        return host.signOut()
      case 'openFolder':
        return shell.openPath(await extensionDir())
      case 'showFirefox':
        return shell.showItemInFolder(await firefoxAddonPath())
      default:
        throw new Error('Unknown link command: ' + command)
    }
  })

  // A Google Takeout history file: read here (it can be tens of megabytes) and only the
  // YouTube Music plays are passed on.
  ipcMain.handle('history:takeout', async (event): Promise<TakeoutImport | null> => {
    fromApp(event)
    if (!win) throw new Error('No window')
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose watch-history.json from your Google Takeout',
      properties: ['openFile'],
      filters: [{ name: 'Takeout history', extensions: ['json', 'html'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return null
    const stat = await fs.stat(res.filePaths[0])
    if (stat.size > 600 * 1024 * 1024) throw new Error('That file is too large to be a history file')
    return parseTakeout(await fs.readFile(res.filePaths[0], 'utf8'))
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
    localVizWanted = command === 'start'
    syncVizState()
  })

  // Spotify, through the user's own developer app. Tokens stay in this process.
  ipcMain.handle('spotify', async (event, method: string, args: unknown[]) => {
    fromApp(event)
    spotify ??= createSpotify()
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(spotify, method)) throw new Error('Unknown Spotify request: ' + method)
    const fn = (spotify as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]
    return fn.apply(spotify, Array.isArray(args) ? args : [])
  })

  // Opening a link a friend shared from another service: read the page's own preview tags
  // (the title/description every link preview uses) so the app can find the same song on
  // YouTube Music. Only known music sites are fetched, and nothing about the user is sent.
  ipcMain.handle('share:lookup', async (event, raw: string): Promise<SharedLinkInfo> => {
    fromApp(event)
    return lookupShareUrl(raw)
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

  ipcMain.handle('prefs', async (event, patch?: unknown) => {
    fromApp(event)
    if (patch === undefined) return publicPrefs()
    const changed = await changePrefs(patch)
    discord.configure(changed.discord, changed.discordAppId)
    return changed
  })
  ipcMain.handle('discord:state', (event) => {
    fromApp(event)
    return { state: discord.state(), needsOwnId: DISCORD_APP_ID === '' }
  })
  ipcMain.handle('scrobble', (event, command: string, args: unknown[]) => {
    fromApp(event)
    const [a, b] = Array.isArray(args) ? args : []
    switch (command) {
      case 'status':
        return scrobbler.status()
      case 'lastfmStart':
        return scrobbler.lastfmStart(a, b).then(() => scrobbler.status())
      case 'lastfmFinish':
        return scrobbler.lastfmFinish()
      case 'listenbrainz':
        return scrobbler.listenbrainz(a)
      case 'disconnect':
        return scrobbler.disconnect(a)
      default:
        throw new Error('Unknown scrobbling command: ' + command)
    }
  })
  ipcMain.handle('skipParts', (event, videoId: unknown) => {
    fromApp(event)
    return skipParts(String(videoId))
  })
  ipcMain.handle('update', (event, command: string) => {
    fromApp(event)
    if (command === 'download') return downloadUpdate((progress) => send({ type: 'update', progress }))
    if (command === 'install') installUpdate((text) => send({ type: 'notice', text }))
    if (command === 'onQuit') return updatesOnQuit()
  })
  ipcMain.handle('together', (event, command: string, arg: unknown) => {
    fromApp(event)
    if (command === 'host') return together.host(arg)
    if (command === 'join') return together.join(arg)
    if (command === 'send') return together.send(arg)
    if (command === 'leave') together.leave()
  })

  ipcMain.handle('remote', (event, command: string, ...args: unknown[]) => {
    fromApp(event)
    switch (command) {
      case 'info':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.info()
      case 'setEnabled':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.setEnabled(args[0] === true)
      case 'newCode':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.newCode()
      case 'setGuestEnabled':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.setGuestEnabled(args[0] === true)
      case 'newGuestCode':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.newGuestCode()
      case 'setAllowSessionSync':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.setAllowSessionSync(args[0] === true)
      case 'unpair':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.unpair(String(args[0] ?? ''))
      case 'selectTarget':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.selectTarget(String(args[0] ?? 'desktop'), args[1] as RemotePlaybackSnapshot | undefined)
      case 'sendCommand':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.sendCommandToDevice(String(args[0] ?? ''), args[1] as RemoteCommand)
      case 'respondSessionSync':
        if (!remote) throw new Error('Remote service unavailable')
        return remote.respondSessionSync(String(args[0] ?? ''), args[1] === true)
      case 'peerState':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.state()
      case 'peerDiscover':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.discover()
      case 'peerPair':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.pair(args[0] as { hosts: string[]; port: number; code: string; serverId?: string; serverName?: string })
      case 'peerPairUri':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.pairUri(String(args[0] ?? ''))
      case 'peerConnect':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.connectById(String(args[0] ?? ''))
      case 'peerDisconnect':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.disconnect()
      case 'peerForget':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.forget(String(args[0] ?? ''))
      case 'peerWake':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.wakeHost(String(args[0] ?? ''))
      case 'peerControl':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.setControlMode(args[0] === 'remote' ? 'remote' : 'local', args[1] !== false, args[2] as RemotePlaybackSnapshot | undefined)
      case 'peerCommand':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.sendCommand(args[0] as RemoteCommand)
      case 'peerImportSession':
        if (!remoteClient) throw new Error('Remote client unavailable')
        return remoteClient.importSession()
      default:
        throw new Error('Unknown remote command: ' + command)
    }
  })
  ipcMain.on('remote:state', (event, snapshot: RemotePlaybackSnapshot) => {
    if (!win || event.sender !== win.webContents || !remote) return
    remote.pushDesktopState(snapshot)
  })
  ipcMain.on('remote:peerPlayback', (event, snapshot: RemotePlaybackSnapshot) => {
    if (!win || event.sender !== win.webContents || !remoteClient) return
    remoteClient.pushLocalPlayback(snapshot)
  })
  ipcMain.on('remote:library', (event, snapshot: RemoteLibrarySnapshot) => {
    if (!win || event.sender !== win.webContents || !remote) return
    remote.pushLibrary(snapshot)
  })
  ipcMain.on('remote:meta', (event, snapshot: RemoteMetaSnapshot) => {
    if (!win || event.sender !== win.webContents || !remote) return
    remote.pushMeta(snapshot)
  })
  ipcMain.on('remote:peerMetaAction', (event, action) => {
    if (!win || event.sender !== win.webContents || !remoteClient) return
    if (action && typeof action === 'object') {
      remoteClient.sendMetaAction(action as import('../shared/types').RemoteMetaAction)
    }
  })

  ipcMain.on('now', (event, raw: NowPlaying | null) => {
    if (!win || event.sender !== win.webContents) return
    setNow(raw && typeof raw === 'object' && STATUSES.has(raw.status) ? raw : null)
  })
  ipcMain.on('mini:do', (event, action: unknown, value: unknown) => {
    if (!mini.isSender(event.sender) || typeof action !== 'string' || !MINI_ACTIONS.has(action)) return
    send({ type: 'do', action: action as MiniAction, value: typeof value === 'number' && Number.isFinite(value) ? value : undefined })
  })
  ipcMain.handle('mini', (event, command: string) => {
    fromAppOrMini(event)
    if (command === 'open') openMini()
    else if (command === 'expand') {
      showWindow()
      mini.close()
    } else if (command === 'close') mini.close()
    // the mini player asks for this once it is ready to draw
    else if (command === 'ready') mini.send({ type: 'now', now })
  })
  // Lyrics come from LRCLIB, an open lyrics database with no account or key. Only the song's
  // title, artist, album and length are sent.
  ipcMain.handle('lyrics', async (event, song: unknown): Promise<Lyrics | null> => {
    fromAppOrMini(event)
    let hit: Lyrics | null = null
    try {
      hit = await fetchLyrics(song)
    } catch (err) {
      if (!remoteClient?.isConnected()) throw err
    }
    if (hit) return hit
    if (remoteClient?.isConnected() && song && typeof song === 'object') {
      const s = song as { title?: unknown; artist?: unknown; album?: unknown; duration?: unknown }
      if (typeof s.title === 'string' && typeof s.artist === 'string') {
        return remoteClient.lookupLyrics({
          title: s.title,
          artist: s.artist,
          album: typeof s.album === 'string' ? s.album : undefined,
          duration: typeof s.duration === 'number' ? s.duration : undefined
        })
      }
    }
    return null
  })
  ipcMain.handle('genre', (event, song: unknown): Promise<string | null> => {
    fromAppOrMini(event)
    return fetchGenre(song)
  })

  // Is there a newer release? One anonymous request to GitHub's public API; nothing about the
  // user or this computer is sent beyond what any web request carries.
  ipcMain.handle('app:checkUpdate', async (event): Promise<UpdateInfo> => {
    fromApp(event)
    const res = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
      signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'ModernMusic-update-check', Accept: 'application/vnd.github+json' }
    })
    if (res.status === 404) throw new Error('No release has been published yet')
    if (!res.ok) throw new Error('GitHub answered ' + res.status)
    const body = (await res.json()) as { tag_name?: unknown; html_url?: unknown }
    const latest = String(body.tag_name ?? '').replace(/^v/i, '')
    if (!/^\d+(\.\d+)*/.test(latest)) throw new Error('GitHub gave no version number')
    const current = app.getVersion()
    const page = 'https://github.com/' + REPO + '/releases/'
    const url = typeof body.html_url === 'string' && body.html_url.startsWith(page) ? body.html_url : page + 'latest'
    return { current, latest, newer: newerVersion(latest, current), url, canInstall: canInstallUpdates() }
  })
  ipcMain.handle('app:open', (event, url: string) => {
    fromApp(event)
    const ownRelease = typeof url === 'string' && url.startsWith('https://github.com/' + REPO + '/releases/')
    if (typeof url !== 'string' || (!ownRelease && !/^https:\/\/(music\.youtube\.com|www\.youtube\.com|open\.spotify\.com|developer\.spotify\.com|www\.last\.fm|listenbrainz\.org|discord\.com)\//.test(url))) return
    // The companion extension sends YouTube Music links back to this app. One the app opens
    // itself is meant for the browser, so it is marked for the extension to leave alone.
    const marked = url.startsWith('https://music.youtube.com/') && !url.includes('#') ? url + '#in-browser' : url
    void shell.openExternal(marked)
  })
  ipcMain.handle('app:linksReady', (event, ready: unknown) => {
    fromApp(event)
    takingLinks = ready === true
  })
  ipcMain.handle('app:takeLink', (event): string | null => {
    fromApp(event)
    const link = pendingLink
    pendingLink = null
    return link
  })

  // Playback events from the controller inside the YouTube Music page. That page is not ours,
  // so accept only the known event types and copy out only the expected fields.
  ipcMain.on('player:event', (event, type: unknown, data: unknown) => {
    const deck = decks?.deckOf(event.sender)
    if (!decks || !deck) return
    // Two players can exist while one song blends into the next; the interface hears only
    // the live one. From the other, all that matters is that its song ran out.
    if (!decks.isLive(deck)) {
      if (type === 'ended') decks.ended(deck)
      return
    }
    const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    // (a tick, not a state change: only ticks say whether it is an advert that is playing)
    if (type === 'tick' && raw.state === 1 && raw.ad !== true) decks.playing(deck)
    if (typeof type !== 'string' || !EVENT_TYPES.has(type)) return
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const videoId = typeof d.videoId === 'string' ? d.videoId : undefined
    if (!localPlaybackAllowed() && (type === 'state' || type === 'tick' || type === 'ended' || type === 'error')) return
    if (type === 'state') send({ type, state: num(d.state), videoId, time: num(d.time), duration: num(d.duration) })
    else if (type === 'tick') send({ type, state: num(d.state), time: num(d.time), duration: num(d.duration), loaded: num(d.loaded), ad: d.ad === true, videoId })
    else if (type === 'ended') send({ type, videoId })
    else if (type === 'error') send({ type, code: num(d.code), videoId })
    else if (type === 'media' && (d.action === 'next' || d.action === 'prev' || d.action === 'play' || d.action === 'pause')) send({ type, action: d.action })
    else if (type === 'audio') send({ type, bins: Array.isArray(d.bins) ? (d.bins as unknown[]).slice(0, 128).map((n) => (typeof n === 'number' ? n : 0)) : null })
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (!win) return
    // Started again with a link (a modernmusic:// link, or one on the command line): open it
    // in the copy that is already running.
    const link = linkFromArgs(argv)
    if (link) deliverLink(link)
    else showWindow()
  })
  pendingLink = linkFromArgs(process.argv)
  // A Mac hands links over as an event instead of on the command line.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    const link = incomingLink(url)
    if (link && win) deliverLink(link)
    else pendingLink = link ?? pendingLink
  })
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('activate', showWindow)
  void app.whenReady().then(() => {
    // Ask the system to start this app for modernmusic:// links. (Not from a development
    // run, which would register the bare Electron binary.)
    if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME)
    // Windows files notifications under this id, the one the installer's shortcut carries.
    if (app.isPackaged) app.setAppUserModelId('com.modernmusic.app')
    if (MAC) Menu.setApplicationMenu(macMenu())
    registerIpc()
    createWindow()
    setupTrayAndShortcuts()
    discord.configure(prefs().discord, prefs().discordAppId)
    void scrobbler.load()
  })
  app.on('will-quit', () => {
    remote?.stop()
    remoteClient?.stop()
    globalShortcut.unregisterAll()
    tray?.destroy()
    tray = null
  })
  app.on('window-all-closed', () => app.quit())
}
