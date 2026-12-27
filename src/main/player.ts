// Hosts the real YouTube Music page in a hidden view. Playback always happens in YouTube's
// own player on that page, signed in with the user's account; this class only tells it what
// to load and relays its state. The same page performs the API requests (see inject.js).

import { BrowserWindow, WebContentsView, session, shell, type Cookie } from 'electron'
import { join } from 'path'
import injectSource from './inject.js?raw'
import type { AppEvent, LinkCookie, NowPlayingMeta } from '../shared/types'

const HOME = 'https://music.youtube.com/'
const PARTITION = 'persist:ytmusic'
/** Height of the app's own chrome kept visible above the web view while it is shown. */
const WEB_TOP = 96

const TRUSTED_HOST = /(^|\.)(youtube\.com|google\.com|google\.[a-z]{2,3}(\.[a-z]{2})?|gstatic\.com|youtube-nocookie\.com|googleusercontent\.com)$/i
const VIDEO_ID = /^[\w-]{11}$/
const ENDPOINT = /^[a-z_]+(\/[a-z_]+)?$/

const isHome = (url: string): boolean => {
  try {
    return new URL(url).hostname === 'music.youtube.com'
  } catch {
    return false
  }
}
const isTrusted = (url: string): boolean => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && TRUSTED_HOST.test(u.hostname)
  } catch {
    return false
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function chromeUserAgent(): string {
  const major = process.versions.chrome.split('.')[0]
  // Say what Chrome itself says on this system, so the page sees a consistent browser.
  const system = process.platform === 'linux' ? 'X11; Linux x86_64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'Windows NT 10.0; Win64; x64'
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

export class PlayerHost {
  readonly view: WebContentsView
  private readonly win: BrowserWindow
  private readonly send: (event: AppEvent) => void
  private readonly ses: Electron.Session
  private readonly baseMuted: boolean
  private externalMuted = false
  private ready = false
  private loggedIn = false
  private webVisible = false
  private waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
  private probe = 0

  constructor(win: BrowserWindow, send: (event: AppEvent) => void, options: { muted: boolean }) {
    this.win = win
    this.send = send
    this.baseMuted = options.muted

    this.ses = session.fromPartition(PARTITION)
    this.ses.setUserAgent(chromeUserAgent())
    this.ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))

    this.view = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        preload: join(__dirname, '../preload/player.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    const wc = this.view.webContents
    wc.setAudioMuted(options.muted)
    win.contentView.addChildView(this.view)
    this.view.setBounds({ x: 0, y: WEB_TOP, width: 1280, height: 720 })
    this.view.setVisible(false)

    wc.setWindowOpenHandler(({ url }) => {
      if (isTrusted(url)) void wc.loadURL(url)
      else if (url.startsWith('https://')) void shell.openExternal(url)
      return { action: 'deny' }
    })
    // Newer Electron versions carry navigation details on the event object; older ones pass
    // them as extra arguments. Read both.
    wc.on('will-navigate', (event, legacyUrl) => {
      const url = (event as { url?: string }).url ?? legacyUrl
      if (!isTrusted(url)) event.preventDefault()
    })
    // The page is gone once another has taken its place, and not before: one it only set out
    // for may never come (the server can answer with nothing), and the old one plays on.
    wc.on('did-navigate', () => this.setReady(false))
    wc.on('dom-ready', () => void this.onDomReady())
    wc.on('render-process-gone', () => {
      this.setReady(false)
      setTimeout(() => void wc.loadURL(HOME), 1000)
    })
    win.on('resize', () => this.layout())

    void wc.loadURL(HOME)
  }

  private setReady(ready: boolean): void {
    if (this.ready === ready) return
    this.ready = ready
    if (!ready) this.probe++
    this.send({ type: 'page', ready, loggedIn: this.loggedIn })
    if (ready) {
      for (const w of this.waiters.splice(0)) w.resolve()
    }
  }

  private async onDomReady(): Promise<void> {
    const wc = this.view.webContents
    if (!isHome(wc.getURL())) return
    const probe = ++this.probe
    try {
      await wc.executeJavaScript(injectSource, true)
      for (let i = 0; i < 120; i++) {
        if (probe !== this.probe) return
        const info = (await wc.executeJavaScript('window.__mym ? window.__mym.info() : null', true)) as { hasPlayer: boolean; loggedIn: boolean } | null
        if (info?.hasPlayer) {
          this.loggedIn = info.loggedIn
          this.ready = false
          this.setReady(true)
          return
        }
        await sleep(250)
      }
    } catch {
      /* navigated away mid-probe; the next dom-ready starts over */
    }
  }

  private whenReady(): Promise<void> {
    if (this.ready) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject }
      this.waiters.push(waiter)
      setTimeout(() => {
        const i = this.waiters.indexOf(waiter)
        if (i >= 0) {
          this.waiters.splice(i, 1)
          reject(new Error('YouTube Music is still loading. Try again in a moment.'))
        }
      }, 45000)
    })
  }

  private async call<T>(expression: string): Promise<T> {
    await this.whenReady()
    return (await this.view.webContents.executeJavaScript(expression, true)) as T
  }

  state(): { ready: boolean; loggedIn: boolean; webVisible: boolean } {
    return { ready: this.ready, loggedIn: this.loggedIn, webVisible: this.webVisible }
  }

  /** Silences and locks this deck when playback ownership moves to a remote device. */
  setExternalMute(muted: boolean): void {
    this.externalMuted = muted
    if (!this.view.webContents.isDestroyed()) {
      this.view.webContents.setAudioMuted(this.baseMuted || this.externalMuted)
    }
  }

  // ---- playback ----

  async load(videoId: string, start: number, autoplay: boolean, meta: NowPlayingMeta | null): Promise<void> {
    if (this.externalMuted) return
    if (!VIDEO_ID.test(videoId)) throw new Error('Not a valid video id')
    const args = [JSON.stringify(videoId), Number(start) || 0, autoplay ? 'true' : 'false', JSON.stringify(meta ?? null)].join(', ')
    await this.call(`window.__mym.load(${args})`)
  }
  play(): Promise<void> {
    if (this.externalMuted) return Promise.resolve()
    return this.call('void window.__mym.play()')
  }
  pause(): Promise<void> {
    return this.call('void window.__mym.pause()')
  }
  seek(seconds: number): Promise<void> {
    return this.call(`void window.__mym.seek(${Math.max(0, Number(seconds) || 0)})`)
  }
  volume(value: number): Promise<void> {
    return this.call(`void window.__mym.volume(${Math.min(100, Math.max(0, Math.round(Number(value) || 0)))})`)
  }
  mute(muted: boolean): Promise<void> {
    return this.call(`void window.__mym.mute(${muted ? 'true' : 'false'})`)
  }
  rate(value: number): Promise<void> {
    const r = Math.max(0.25, Math.min(2, Number(value) || 1))
    return this.call(`void window.__mym.rate(${r})`)
  }
  /** 0..1 on top of the volume, for blending one song into the next */
  fade(mult: number): Promise<void> {
    return this.call(`void (window.__mym && window.__mym.fade(${Math.max(0, Math.min(1, Number(mult) || 0))}))`)
  }
  level(on: boolean): Promise<void> {
    return this.call(`void (window.__mym && window.__mym.level(${on ? 'true' : 'false'}))`)
  }
  spectrum(on: boolean): Promise<void> {
    return this.call(`void (window.__mym && window.__mym.spectrum(${on ? 'true' : 'false'}))`)
  }
  stop(): Promise<void> {
    return this.call('void window.__mym.stop()')
  }

  // ---- data ----

  async request(endpoint: string, body: Record<string, unknown>, query?: Record<string, string>): Promise<unknown> {
    if (!ENDPOINT.test(endpoint)) throw new Error('Unexpected endpoint')
    const expression = `window.__mym.request(${JSON.stringify(endpoint)}, ${JSON.stringify(body)}, ${JSON.stringify(query ?? null)})`
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('YouTube took too long to answer')), 30000))
    const raw = await Promise.race([this.call<string>(expression), timeout])
    try {
      return JSON.parse(raw)
    } catch {
      throw new Error('YouTube sent an unreadable answer')
    }
  }

  // ---- showing the real page (sign-in, account settings) ----

  private layout(): void {
    if (!this.webVisible) return
    const [width, height] = this.win.getContentSize()
    this.view.setBounds({ x: 0, y: WEB_TOP, width, height: Math.max(0, height - WEB_TOP) })
  }

  showWeb(): void {
    this.webVisible = true
    this.layout()
    this.view.setVisible(true)
    const wc = this.view.webContents
    if (!isHome(wc.getURL())) void wc.loadURL(HOME)
    this.send({ type: 'web', visible: true })
  }

  hideWeb(): void {
    if (!this.webVisible) return
    this.webVisible = false
    this.view.setVisible(false)
    const wc = this.view.webContents
    // Anything the user did in the real page (navigating, starting its own queue) is discarded
    // so the page's state can't fight the app's queue.
    if (wc.getURL() !== HOME) void wc.loadURL(HOME)
    this.send({ type: 'web', visible: false })
  }

  /** Loads YouTube Music's home page. YouTube often redirects on the way (a consent or
   *  sign-in check), which Electron reports as the load being "aborted" even though the page
   *  arrives; the page announces itself through dom-ready either way, so that is not an error. */
  private async goHome(): Promise<void> {
    await this.view.webContents.loadURL(HOME).catch(() => undefined)
  }

  async signOut(): Promise<void> {
    this.setReady(false)
    this.loggedIn = false
    await this.ses.clearStorageData()
    await this.goHome()
  }

  reload(): void {
    void this.view.webContents.loadURL(HOME)
  }

  // ---- linking a signed-in session from the companion extension ----

  /** Writes the user's own YouTube cookies (handed over by the browser extension) into the
   *  hidden player's session, then reloads it so it comes up signed in. */
  async applyCookies(cookies: LinkCookie[]): Promise<number> {
    let applied = 0
    for (const c of cookies) {
      if (!c || typeof c.name !== 'string' || typeof c.value !== 'string' || typeof c.domain !== 'string') continue
      const host = c.domain.replace(/^\./, '')
      // Only the service this app is for; never anything else the extension might send.
      if (!/(^|\.)youtube\.com$/i.test(host)) continue
      const secure = c.secure !== false
      const url = `${secure ? 'https' : 'http'}://${host}${c.path || '/'}`
      const details: Electron.CookiesSetDetails = {
        url,
        name: c.name,
        value: c.value,
        path: c.path || '/',
        secure,
        httpOnly: !!c.httpOnly
      }
      if (!c.hostOnly) details.domain = c.domain
      if (!c.session && typeof c.expirationDate === 'number') details.expirationDate = c.expirationDate
      const sameSite = (c.sameSite || '').toLowerCase()
      details.sameSite =
        sameSite === 'strict' ? 'strict' : sameSite === 'lax' ? 'lax' : sameSite === 'no_restriction' ? 'no_restriction' : 'unspecified'
      try {
        await this.ses.cookies.set(details)
        applied++
      } catch {
        /* a single malformed cookie should not sink the whole hand-off */
      }
    }
    if (applied > 0) {
      await this.ses.cookies.flushStore().catch(() => undefined)
      // Reload to pick up the new session only when we are not already signed in — so the
      // extension's periodic token refreshes never interrupt playback. The live page sends
      // the refreshed cookies on its own next request.
      if (!this.webVisible && !this.loggedIn) await this.goHome()
    }
    return applied
  }

  async currentCookies(): Promise<Cookie[]> {
    return this.ses.cookies.get({ domain: 'youtube.com' })
  }
}
