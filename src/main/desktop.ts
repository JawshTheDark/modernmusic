// The app's presence outside its own window: the mini player, the buttons on the Windows taskbar
// preview, the song-change notification, and remembering where the windows were.

import { app, BrowserWindow, nativeImage, Notification, screen, type NativeImage, type Rectangle } from 'electron'
import { join } from 'path'
import { prefs, savePrefs, type Box } from './prefs'
import type { AppEvent, NowPlaying } from '../shared/types'

// ---------- where windows were ----------

/** A remembered position, unless no screen shows enough of it any more (a monitor was unplugged). */
export function usableBox(box: Box | undefined): Box | undefined {
  if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)) return undefined
  const seen = screen.getAllDisplays().some(({ workArea: a }) => {
    const wide = Math.min(box.x + box.width, a.x + a.width) - Math.max(box.x, a.x)
    const tall = Math.min(box.y + box.height, a.y + a.height) - Math.max(box.y, a.y)
    return wide >= Math.min(120, box.width) && tall >= Math.min(80, box.height)
  })
  return seen ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined
}

/** Calls back with the window's ordinary (not maximized) bounds shortly after they change. */
export function onMoved(win: BrowserWindow, save: (box: Rectangle, maximized: boolean) => void): void {
  let timer: NodeJS.Timeout | undefined
  const now = (): void => {
    clearTimeout(timer)
    if (!win.isDestroyed() && !win.isMinimized()) save(win.getNormalBounds(), win.isMaximized())
  }
  const soon = (): void => {
    clearTimeout(timer)
    timer = setTimeout(now, 600)
  }
  win.on('resize', soon)
  win.on('move', soon)
  win.on('close', now)
}

// ---------- the mini player ----------

export class MiniPlayer {
  private win: BrowserWindow | null = null

  constructor(private readonly changed: (open: boolean) => void) {}

  isSender(sender: Electron.WebContents): boolean {
    return !!this.win && !this.win.isDestroyed() && sender === this.win.webContents
  }

  get isOpen(): boolean {
    return !!this.win
  }

  open(): void {
    if (this.win) return void this.win.show()
    const size = { width: 380, height: 148 }
    const area = screen.getPrimaryDisplay().workArea
    const corner = { x: area.x + area.width - size.width - 24, y: area.y + area.height - size.height - 24 }
    const win = new BrowserWindow({
      ...size,
      ...corner,
      ...usableBox(prefs().mini),
      minWidth: 300,
      minHeight: 120,
      maxWidth: 720,
      maxHeight: 420,
      show: false,
      frame: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      backgroundColor: '#0b0b10',
      title: 'Modern Music mini player',
      webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
    })
    this.win = win
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true)
    win.once('ready-to-show', () => win.show())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    onMoved(win, (mini) => savePrefs({ mini }))
    win.on('closed', () => {
      this.win = null
      this.changed(false)
    })
    const dev = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
    if (dev) void win.loadURL(dev + '/?mini')
    else void win.loadFile(join(__dirname, '../renderer/index.html'), { search: 'mini' })
    this.changed(true)
  }

  close(): void {
    this.win?.close()
  }

  send(event: AppEvent): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('event', event)
  }
}

// ---------- buttons on the taskbar preview (Windows) ----------

type Glyph = 'prev' | 'play' | 'pause' | 'next'

/** Draws a button's picture, as Windows takes only bitmaps here. `x` and `y` run from 0 to 1. */
function glyph(name: Glyph): NativeImage {
  const right = (x: number, y: number, from: number, to: number): boolean => x >= from && x <= to && Math.abs(y - 0.5) <= 0.34 * (1 - (x - from) / (to - from))
  const bar = (x: number, y: number, from: number, to: number): boolean => x >= from && x <= to && Math.abs(y - 0.5) <= 0.34
  const inside: Record<Glyph, (x: number, y: number) => boolean> = {
    play: (x, y) => right(x, y, 0.24, 0.84),
    pause: (x, y) => bar(x, y, 0.22, 0.42) || bar(x, y, 0.58, 0.78),
    next: (x, y) => right(x, y, 0.16, 0.7) || bar(x, y, 0.72, 0.84),
    prev: (x, y) => right(1 - x, y, 0.16, 0.7) || bar(1 - x, y, 0.72, 0.84)
  }
  const image = nativeImage.createEmpty()
  for (const scale of [1, 1.5, 2]) {
    const size = 16 * scale
    const pixels = Buffer.alloc(size * size * 4)
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        let hits = 0 // sixteen samples a pixel, for smooth edges
        for (let i = 0; i < 16; i++) if (inside[name]((px + ((i % 4) + 0.5) / 4) / size, (py + (Math.floor(i / 4) + 0.5) / 4) / size)) hits++
        pixels.fill(Math.round((hits / 16) * 255), (py * size + px) * 4, (py * size + px) * 4 + 4) // white, premultiplied
      }
    }
    image.addRepresentation({ scaleFactor: scale, width: size, height: size, buffer: pixels })
  }
  return image
}

export class TaskbarButtons {
  private images: Record<Glyph, NativeImage> | null = null
  private shown = ''

  constructor(
    private readonly win: () => BrowserWindow | null,
    private readonly press: (action: 'prev' | 'playpause' | 'next') => void
  ) {}

  /** `again` redraws them even if nothing changed: Windows forgets them when a window is hidden. */
  update(now: NowPlaying | null, again = false): void {
    const win = this.win()
    if (process.platform !== 'win32' || !win) return
    const playing = now?.status === 'playing' || now?.status === 'loading'
    const key = !now ? 'none' : playing ? 'playing' : 'paused'
    if (key === this.shown && !again) return
    this.shown = key
    this.images ??= { prev: glyph('prev'), play: glyph('play'), pause: glyph('pause'), next: glyph('next') }
    const flags = now ? [] : ['disabled' as const]
    win.setThumbarButtons([
      { tooltip: 'Previous', icon: this.images.prev, flags, click: () => this.press('prev') },
      { tooltip: playing ? 'Pause' : 'Play', icon: playing ? this.images.pause : this.images.play, flags, click: () => this.press('playpause') },
      { tooltip: 'Next', icon: this.images.next, flags, click: () => this.press('next') }
    ])
  }
}

// ---------- the song-change notification ----------

export class SongNotifier {
  private last: string | null = null
  private current: Notification | null = null

  constructor(
    private readonly watching: () => boolean,
    private readonly clicked: () => void
  ) {}

  update(now: NowPlaying | null): void {
    if (!now || now.status !== 'playing' || now.ad || now.videoId === this.last) return
    const first = this.last === null
    this.last = now.videoId
    // not for the song that starts the session, nor while the app is being looked at
    if (first || !prefs().notify || this.watching() || !Notification.isSupported()) return
    void this.show(now)
  }

  private async show(now: NowPlaying): Promise<void> {
    let icon: NativeImage | undefined
    if (now.thumb?.startsWith('https://')) {
      try {
        const res = await fetch(now.thumb, { signal: AbortSignal.timeout(4000) })
        const image = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()))
        if (res.ok && !image.isEmpty()) icon = image
      } catch {
        /* no picture, then */
      }
    }
    if (this.last !== now.videoId) return // skipped on already
    this.current?.close()
    const note = new Notification({ title: now.title, body: now.artist + (now.album ? ' · ' + now.album : ''), icon, silent: true })
    note.on('click', this.clicked)
    note.show()
    this.current = note
  }
}
