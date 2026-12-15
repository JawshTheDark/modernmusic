// Loopback bridge to the companion browser extension.
//
// Google refuses to sign in inside an embedded app window, so instead the user signs in
// normally in their own Chrome/Edge (where YouTube Music Premium already works) and a small
// extension hands this app the resulting YouTube cookies. This server receives them on
// 127.0.0.1 and passes them to the player session.
//
// The hand-off is gated by a short pairing code the user reads from the app and types into
// the extension. Before any cookies are sent, a challenge/response proves that whoever is
// listening on the port actually knows that code — so cookies are never handed to another
// local process that merely grabbed the port first.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import type { LinkCookie } from '../shared/types'

const PORTS = [8799, 8800, 8801, 8802, 8803, 8804, 8805, 8806, 8807, 8808, 8809]
const NONCE_TTL = 60_000
const MAX_BODY = 4 * 1024 * 1024

const hmac = (code: string, message: string): string => createHmac('sha256', code).update(message).digest('base64url')

const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

export interface LinkOptions {
  code: string
  onCookies: (cookies: LinkCookie[]) => Promise<number>
  onLinked: () => void
  /** A link the browser was about to open; returns whether the app took it. */
  onOpen: (url: string) => boolean | Promise<boolean>
}

export class LinkServer {
  private server: Server | null = null
  private readonly nonces = new Map<string, number>()
  port = 0
  linked = false

  constructor(private readonly options: LinkOptions) {}

  async start(): Promise<void> {
    for (const port of PORTS) {
      try {
        await this.listen(port)
        this.port = port
        return
      } catch {
        /* port in use; try the next */
      }
    }
    // Every candidate port was busy; the extension simply will not find us this run.
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => void this.handle(req, res))
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        this.server = server
        resolve()
      })
    })
  }

  stop(): void {
    this.server?.close()
    this.server = null
  }

  private issueNonce(): string {
    const now = Date.now()
    for (const [value, born] of this.nonces) if (now - born > NONCE_TTL) this.nonces.delete(value)
    const nonce = randomBytes(18).toString('base64url')
    this.nonces.set(nonce, now)
    return nonce
  }

  private validNonce(nonce: unknown): nonce is string {
    if (typeof nonce !== 'string') return false
    const born = this.nonces.get(nonce)
    return born !== undefined && Date.now() - born <= NONCE_TTL
  }

  private readBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let size = 0
      const parts: Buffer[] = []
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY) {
          reject(new Error('too large'))
          req.destroy()
        } else parts.push(chunk)
      })
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'))
        } catch {
          reject(new Error('bad json'))
        }
      })
      req.on('error', reject)
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin
    // Only the extension (chrome-extension:// / moz-extension://) or a headerless caller.
    if (origin && !/^(chrome|moz)-extension:\/\//.test(origin)) {
      res.writeHead(403).end()
      return
    }
    res.setHeader('Access-Control-Allow-Origin', origin || '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    // Chrome's Private Network Access gate for a request reaching 127.0.0.1.
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    const url = req.url || '/'
    const send = (status: number, body: unknown): void => {
      res.writeHead(status).end(JSON.stringify(body))
    }

    try {
      if (req.method === 'GET' && url === '/ping') {
        send(200, { app: 'modern-music', v: 1, nonce: this.issueNonce() })
        return
      }

      if (req.method === 'POST' && url === '/prove') {
        const body = (await this.readBody(req)) as { nonce?: unknown; cnonce?: unknown }
        if (!this.validNonce(body.nonce) || typeof body.cnonce !== 'string') return send(400, { error: 'bad request' })
        // Prove to the extension that we hold the pairing code, before it sends anything.
        send(200, { smac: hmac(this.options.code, `${body.nonce}.${body.cnonce}`) })
        return
      }

      if (req.method === 'POST' && url === '/link') {
        const body = (await this.readBody(req)) as { nonce?: unknown; cnonce?: unknown; cmac?: unknown; cookies?: unknown }
        if (!this.validNonce(body.nonce) || typeof body.cnonce !== 'string' || typeof body.cmac !== 'string') {
          return send(400, { error: 'bad request' })
        }
        const expected = hmac(this.options.code, `${body.cnonce}.${body.nonce}`)
        if (!safeEqual(expected, body.cmac)) return send(401, { error: 'pairing code does not match' })
        this.nonces.delete(body.nonce as string)
        const cookies = Array.isArray(body.cookies) ? (body.cookies as LinkCookie[]) : []
        const applied = await this.options.onCookies(cookies)
        if (!this.linked && applied > 0) {
          this.linked = true
          this.options.onLinked()
        }
        send(200, { ok: true, applied })
        return
      }

      // The extension passing on a YouTube Music link instead of letting the browser open it.
      // Signed with the pairing code like a hand-off, so only the paired extension can do it.
      if (req.method === 'POST' && url === '/open') {
        const body = (await this.readBody(req)) as { nonce?: unknown; cnonce?: unknown; cmac?: unknown; url?: unknown }
        if (!this.validNonce(body.nonce) || typeof body.cnonce !== 'string' || typeof body.cmac !== 'string' || typeof body.url !== 'string') {
          return send(400, { error: 'bad request' })
        }
        const expected = hmac(this.options.code, `open.${body.cnonce}.${body.nonce}.${body.url}`)
        if (!safeEqual(expected, body.cmac)) return send(401, { error: 'pairing code does not match' })
        this.nonces.delete(body.nonce as string)
        send(200, { ok: await this.options.onOpen(body.url) })
        return
      }

      send(404, { error: 'not found' })
    } catch {
      send(400, { error: 'bad request' })
    }
  }
}
