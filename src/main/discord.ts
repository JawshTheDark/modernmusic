// "Listening to…" on the user's Discord profile. Discord's desktop app listens on a local pipe
// for exactly this; nothing here goes over the network. (Discord itself then shows it to the
// user's friends, which is why it is off until switched on.)
//
// Discord wants every program that does this to have an application ID, which also supplies the
// name shown ("Listening to <application name>").

import { connect, type Socket } from 'net'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { devEnv } from './prefs'
import type { DiscordState, NowPlaying } from '../shared/types'

/** Modern Music's own application ID. While this is empty each user has to enter one. */
export const DISCORD_APP_ID = ''

const OP = { handshake: 0, frame: 1, close: 2, ping: 3, pong: 4 }
const RETRY_MS = 20000
/** Discord takes about five updates every twenty seconds. */
const SPACING_MS = 4000

function pipes(): string[] {
  const testing = devEnv('MYM_DISCORD_PIPE')
  if (testing) return [testing]
  const ten = [...Array(10).keys()]
  if (process.platform === 'win32') return ten.map((i) => `\\\\?\\pipe\\discord-ipc-${i}`)
  const base = process.env['XDG_RUNTIME_DIR'] || process.env['TMPDIR'] || '/tmp'
  // ordinary, Flatpak and Snap installs each keep it somewhere else
  return ['', 'app/com.discordapp.Discord', 'snap.discord'].flatMap((sub) => ten.map((i) => join(base, sub, 'discord-ipc-' + i)))
}

const open = (path: string): Promise<Socket | null> =>
  new Promise((resolve) => {
    const socket = connect(path)
    socket.once('connect', () => resolve(socket))
    socket.once('error', () => resolve(null))
  })

/** Discord insists on 2 to 128 characters. */
const text = (s: string): string => (s.length < 2 ? s + '​​' : s.slice(0, 128))

export class DiscordStatus {
  private on = false
  private appId = ''
  private socket: Socket | null = null
  private ready = false
  private refused = false
  private connecting = false
  private retry: NodeJS.Timeout | null = null
  private now: NowPlaying | null = null
  private shown = ''
  private startedAt = 0
  private lastSent = 0
  private later: NodeJS.Timeout | null = null

  constructor(private readonly changed: (state: DiscordState) => void) {}

  state(): DiscordState {
    if (!this.on) return 'off'
    if (!this.appId) return 'needs-id'
    if (this.refused) return 'bad-id'
    return this.ready ? 'connected' : 'no-discord'
  }

  configure(on: boolean, ownId: string): void {
    const id = DISCORD_APP_ID || ownId
    if (on === this.on && id === this.appId) return
    this.on = on
    this.appId = id
    this.refused = false
    this.drop()
    if (on && id) void this.connect()
    this.changed(this.state())
  }

  update(now: NowPlaying | null): void {
    this.now = now
    if (this.ready) this.push()
  }

  /** Closing the pipe is what takes the status off the profile. */
  drop(): void {
    if (this.retry) clearTimeout(this.retry)
    if (this.later) clearTimeout(this.later)
    this.retry = this.later = null
    const socket = this.socket
    this.socket = null
    this.ready = false
    this.shown = ''
    socket?.destroy()
  }

  private write(op: number, data: unknown): void {
    const body = Buffer.from(JSON.stringify(data))
    const head = Buffer.alloc(8)
    head.writeInt32LE(op, 0)
    head.writeInt32LE(body.length, 4)
    this.socket?.write(Buffer.concat([head, body]))
  }

  private async connect(): Promise<void> {
    if (this.connecting || this.socket) return
    this.connecting = true
    let socket: Socket | null = null
    for (const path of pipes()) if ((socket = await open(path))) break
    this.connecting = false
    if (!this.on || !this.appId) return void socket?.destroy()
    if (!socket) return this.tryLater()
    const pipe = socket
    this.socket = pipe
    let buffer = Buffer.alloc(0)
    pipe.on('error', () => undefined)
    pipe.on('close', () => {
      if (this.socket !== pipe) return
      this.drop()
      this.changed(this.state())
      if (!this.refused) this.tryLater()
    })
    pipe.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 8) {
        const op = buffer.readInt32LE(0)
        const length = buffer.readInt32LE(4)
        if (length < 0 || length > 1_000_000) return void pipe.destroy()
        if (buffer.length < 8 + length) return
        const body = buffer.subarray(8, 8 + length).toString('utf8')
        buffer = buffer.subarray(8 + length)
        this.heard(op, body)
      }
    })
    this.write(OP.handshake, { v: 1, client_id: this.appId })
  }

  private tryLater(): void {
    if (!this.on || this.retry) return
    this.retry = setTimeout(() => {
      this.retry = null
      void this.connect()
    }, RETRY_MS)
  }

  private heard(op: number, body: string): void {
    let data: { evt?: string; code?: number }
    try {
      data = JSON.parse(body) as typeof data
    } catch {
      return
    }
    if (op === OP.ping) this.write(OP.pong, data)
    else if (op === OP.close) {
      if (data.code === 4000) this.refused = true // not an application Discord knows
      this.socket?.destroy()
    } else if (op === OP.frame && data.evt === 'READY') {
      this.ready = true
      this.changed(this.state())
      this.push()
    }
  }

  private push(): void {
    const n = this.now
    // While a song loads or an advert runs, leave the last one up rather than flickering.
    if (n && (n.status === 'loading' || n.ad)) return
    const playing = n?.status === 'playing'
    const rate = n?.rate || 1
    const began = playing ? Date.now() - (n.time / rate) * 1000 : 0
    const moved = playing && Math.abs(began - this.startedAt) > 3000
    const key = playing ? n.videoId : 'none'
    if (key === this.shown && !moved) return
    const wait = this.lastSent + SPACING_MS - Date.now()
    if (wait > 0) {
      this.later ??= setTimeout(() => {
        this.later = null
        if (this.ready) this.push()
      }, wait)
      return
    }
    this.shown = key
    this.startedAt = began
    this.lastSent = Date.now()
    const activity = playing
      ? {
          type: 2, // "Listening to"
          details: text(n.title),
          state: text(n.artist || 'Unknown artist'),
          timestamps: { start: Math.round(began), ...(n.duration > 0 ? { end: Math.round(began + (n.duration / rate) * 1000) } : {}) },
          assets: { ...(n.thumb?.startsWith('https://') && n.thumb.length < 256 ? { large_image: n.thumb } : {}), large_text: text(n.album || n.title) },
          buttons: [{ label: 'Listen on YouTube Music', url: 'https://music.youtube.com/watch?v=' + n.videoId }]
        }
      : null
    this.write(OP.frame, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: randomUUID() })
  }
}
