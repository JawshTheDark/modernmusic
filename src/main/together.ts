// The connection behind "Listen together": joins a room on a relay (see relay/relay.mjs), and
// encrypts what goes through it. What the messages mean is the interface's business
// (state/together.ts); this only carries them.
//
// The invite is a code of 128 random bits. One hash of it names the room on the relay, and
// another is the key, so the relay can connect people without being able to read anything.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto'
import type { Server } from 'http'
import { networkInterfaces } from 'os'
import { createRelay } from '../../relay/relay.mjs'
import { devEnv } from './prefs'
import type { TogetherEvent, TogetherRoom } from '../shared/types'

/** The relay rooms are opened on unless the user picks something else. */
const DEFAULT_RELAY = 'https://listen.irc.so'
/** Where this computer's own relay listens, for friends on the same network: the first of these
 *  that is free. (8798 and 8799 up are taken by Spotify's sign-in and the browser extension.) */
const LOCAL_PORTS = [8790, 8791, 8792, 8793, 8794]
/** how long to keep trying when the connection drops */
const GIVE_UP_MS = 90000
/** The relay says something at least every 15 seconds. */
const SILENCE_MS = 40000

const CODE = /^[\w-]{22}$/

/** A relay's address, tidied; null when it isn't one. */
function relayUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  try {
    const u = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text)
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null
    return u.origin + u.pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/** Reads an invite in either form: `https://relay/join#code`, or `modernmusic://together?…`. */
export function readInvite(raw: unknown): { relay: string; code: string } | null {
  if (typeof raw !== 'string' || raw.length > 1000) return null
  try {
    const u = new URL(raw.trim())
    const own = u.protocol === 'modernmusic:' && (u.hostname === 'together' || u.pathname.replace(/\W/g, '') === 'together')
    const page = /^https?:$/.test(u.protocol) && /\/join\/?$/.test(u.pathname)
    const code = own ? u.searchParams.get('code') : page ? u.hash.slice(1) : null
    const relay = own ? relayUrl(u.searchParams.get('relay')) : page ? relayUrl(u.origin + u.pathname.replace(/\/join\/?$/, '')) : null
    return relay && code && CODE.test(code) ? { relay, code } : null
  } catch {
    return null
  }
}

/** This computer's addresses on its own networks, the likeliest one first. */
function localAddresses(): string[] {
  const found = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ name, address: a.address })))
  // virtual machines' and containers' networks are real interfaces nobody else can reach
  const rank = (n: { name: string; address: string }): number => (/vethernet|virtual|vmware|docker|wsl|br-/i.test(n.name) ? 2 : n.address.startsWith('192.168.') ? 0 : 1)
  return found.sort((a, b) => rank(a) - rank(b)).map((a) => a.address)
}

interface Session {
  relay: string
  code: string
  room: string
  key: Buffer
  stop: AbortController
}

export class Together {
  private session: Session | null = null
  private local: Server | null = null
  private readonly me = randomBytes(8).toString('hex')
  /** messages go out one at a time, so they arrive in the order they were sent */
  private line: Promise<void> = Promise.resolve()

  constructor(private readonly emit: (event: TogetherEvent) => void) {}

  /** Opens a new room: on the usual relay, on the one given, or ('local') on this computer. */
  async host(relay: unknown): Promise<TogetherRoom> {
    const remote = relay === 'local' ? null : relayUrl(relay || DEFAULT_RELAY)
    if (relay !== 'local' && !remote) throw new Error('That is not a web address')
    this.leave()
    let base = remote
    let publicBase = remote
    if (!base) {
      const port = await this.startLocal()
      base = 'http://127.0.0.1:' + port
      const address = localAddresses()[0]
      publicBase = 'http://' + (address ?? '127.0.0.1') + ':' + port
    }
    const code = randomBytes(16).toString('base64url')
    await this.enter(base, code)
    return { invite: `${publicBase}/join#${code}`, me: this.me, local: !remote }
  }

  async join(invite: unknown): Promise<TogetherRoom> {
    const found = readInvite(invite)
    if (!found) throw new Error('That is not a Listen together invite')
    this.leave()
    await this.enter(found.relay, found.code)
    return { invite: `${found.relay}/join#${found.code}`, me: this.me, local: false }
  }

  leave(): void {
    this.session?.stop.abort()
    this.session = null
    const local = this.local
    this.local = null
    if (local) {
      local.close()
      local.closeAllConnections()
    }
  }

  send(message: unknown): Promise<void> {
    const s = this.session
    if (!s) return Promise.resolve()
    const body = this.seal(s.key, JSON.stringify(message))
    this.line = this.line.then(async () => {
      if (this.session !== s) return
      // Nothing is kept for later: the next message says where things stand anyway.
      await fetch(`${s.relay}/room/${s.room}/send?who=${this.me}`, { method: 'POST', body, redirect: 'error', signal: AbortSignal.any([s.stop.signal, AbortSignal.timeout(8000)]) }).then(
        (res) => res.arrayBuffer(),
        () => undefined
      )
    })
    return this.line
  }

  private seal(key: Buffer, text: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
  }

  private unseal(key: Buffer, data: string): unknown {
    const raw = Buffer.from(data, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 })
    decipher.setAuthTag(raw.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'))
  }

  private async startLocal(): Promise<number> {
    for (const port of LOCAL_PORTS) {
      const server = createRelay()
      const up = await new Promise<boolean>((resolve) => {
        server.on('error', () => resolve(false))
        server.listen(port, devEnv('MYM_RELAY_HOST') ?? '0.0.0.0', () => resolve(true))
      })
      if (!up) continue
      this.local = server
      return port
    }
    throw new Error('Other programs are using all the ports this needs')
  }

  /** Connects, and keeps the connection up until `leave`. Resolves once it is up the first time. */
  private async enter(relay: string, code: string): Promise<void> {
    const hash = (what: string): Buffer => createHash('sha256').update(`modern-music ${what} ${code}`).digest()
    const s: Session = { relay, code, room: hash('room').toString('hex').slice(0, 32), key: hash('key'), stop: new AbortController() }
    this.session = s
    let first = true
    await new Promise<void>((resolve, reject) => {
      const up = (): void => {
        if (!first) this.emit({ kind: 'back' })
        first = false
        resolve()
      }
      const run = async (): Promise<void> => {
        let downSince = Date.now()
        for (let wait = 500; !s.stop.signal.aborted; ) {
          let reason = 'Could not reach the relay'
          try {
            await this.listen(s, () => {
              wait = 500
              downSince = 0
              up()
            })
            reason = 'The relay closed the connection'
          } catch (err) {
            if (err instanceof Error && err.message.startsWith('!')) reason = err.message.slice(1)
          }
          if (s.stop.signal.aborted) return
          if (first) {
            this.leave()
            return reject(new Error(reason))
          }
          if (downSince === 0) {
            downSince = Date.now()
            this.emit({ kind: 'away' })
          }
          if (Date.now() - downSince > GIVE_UP_MS) {
            this.leave()
            return this.emit({ kind: 'lost' })
          }
          await new Promise((r) => setTimeout(r, wait))
          wait = Math.min(8000, wait * 2)
        }
      }
      void run()
    })
  }

  /** One connection, read until it ends. */
  private async listen(s: Session, ready: () => void): Promise<void> {
    const quiet = new AbortController()
    let timer = setTimeout(() => quiet.abort(), 12000)
    try {
      const res = await fetch(`${s.relay}/room/${s.room}/events?who=${this.me}`, { redirect: 'error', signal: AbortSignal.any([s.stop.signal, quiet.signal]) })
      if (res.status === 503) throw new Error('!That room is full')
      if (!res.ok || !res.body || !res.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('!There is no Modern Music relay at that address')
      let text = ''
      const decoder = new TextDecoder()
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer)
        timer = setTimeout(() => quiet.abort(), SILENCE_MS)
        text += decoder.decode(chunk, { stream: true })
        if (text.length > 4_000_000) throw new Error('too much')
        for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
          const block = text.slice(0, end)
          text = text.slice(end + 2)
          const event = block.match(/^event: (\w+)$/m)?.[1]
          const data = block.match(/^data: (.*)$/m)?.[1]
          if (event && data) this.heard(s, event, data, ready)
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }

  private heard(s: Session, event: string, data: string, ready: () => void): void {
    if (this.session !== s) return
    try {
      const d = JSON.parse(data) as { who?: string; data?: string }
      if (event === 'ready') return ready()
      if (typeof d.who !== 'string') return
      if (event === 'left') this.emit({ kind: 'left', who: d.who })
      else if (event === 'message' && typeof d.data === 'string') this.emit({ kind: 'message', who: d.who, message: this.unseal(s.key, d.data) })
    } catch {
      /* not from someone with the invite, or damaged on the way */
    }
  }
}
