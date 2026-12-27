// Minimal RFC 6455 WebSocket connection wrapper over Node's HTTP upgrade socket.
// Handles fragmentation, masking, ping/pong, close frames, and 7/16/64-bit lengths
// without pulling native optional addons into the Electron bundle.

import { createHash, randomBytes } from 'crypto'
import type { IncomingMessage } from 'http'
import net from 'net'
import type { Duplex } from 'stream'

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_FRAME_BYTES = 8 * 1024 * 1024
const MAX_BUFFER_BYTES = 10 * 1024 * 1024

export interface WebSocketHandlers {
  onText: (text: string) => void
  onClose: () => void
}

export class WsConnection {
  private buffer: Buffer = Buffer.alloc(0)
  private fragOpcode: number | null = null
  private fragChunks: Buffer[] = []
  private fragBytes = 0
  private closed = false
  private pingTimer: NodeJS.Timeout | null = null
  private lastPong = Date.now()

  private constructor(
    private readonly socket: Duplex,
    private readonly handlers: WebSocketHandlers,
    private readonly maskOutgoing = false
  ) {
    const rawSock = socket as Partial<net.Socket>
    rawSock.setNoDelay?.(true)
    rawSock.setKeepAlive?.(true, 10_000)
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.on('close', () => this.cleanup())
    socket.on('error', () => {
      this.cleanup()
      this.socket.destroy()
    })
    socket.on('end', () => {
      this.cleanup()
      this.socket.end()
    })
    this.pingTimer = setInterval(() => {
      if (this.closed) return
      if (Date.now() - this.lastPong > 20_000) {
        this.close(1001, 'timeout')
        return
      }
      this.sendFrame(0x9, Buffer.alloc(0))
    }, 8_000)
    this.pingTimer.unref?.()
  }

  lastActivity(): number {
    return this.lastPong
  }

  static upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, handlers: WebSocketHandlers): WsConnection | null {
    const upgrade = String(req.headers.upgrade ?? '').toLowerCase()
    const key = req.headers['sec-websocket-key']
    if (upgrade !== 'websocket' || typeof key !== 'string' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return null
    }
    const accept = createHash('sha1').update(key.trim() + WS_MAGIC).digest('base64')
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n'
      ].join('\r\n')
    )
    const conn = new WsConnection(socket, handlers, false)
    if (head && head.length > 0) conn.onData(head)
    return conn
  }

  static connect(urlStr: string, headers: Record<string, string>, handlers: WebSocketHandlers): Promise<WsConnection> {
    const u = new URL(urlStr)
    const port = Number(u.port) || 80
    const path = `${u.pathname || '/'}${u.search || ''}`
    const wsKey = randomBytes(16).toString('base64')
    const expectAccept = createHash('sha1').update(wsKey + WS_MAGIC).digest('base64')

    return new Promise((resolve, reject) => {
      let settled = false
      const sock = net.createConnection({ host: u.hostname, port })
      let headBuf: Buffer = Buffer.alloc(0)
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        sock.destroy()
        reject(new Error('WebSocket handshake timed out'))
      }, 6000)

      const cleanupFail = (err: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.destroy()
        reject(err)
      }

      const onData = (chunk: Buffer): void => {
        headBuf = headBuf.length === 0 ? chunk : Buffer.concat([headBuf, chunk])
        const idx = headBuf.indexOf('\r\n\r\n')
        if (idx < 0) {
          if (headBuf.length > 16384) cleanupFail(new Error('Handshake response too large'))
          return
        }
        clearTimeout(timer)
        sock.off('data', onData)
        sock.off('error', onError)
        sock.off('close', onEarlyClose)

        const rawHead = headBuf.subarray(0, idx).toString('latin1')
        const rest = headBuf.subarray(idx + 4)
        const lines = rawHead.split('\r\n')
        if (!/^HTTP\/1\.[01] 101\b/i.test(lines[0] ?? '')) {
          settled = true
          sock.destroy()
          return reject(new Error(lines[0] || 'WebSocket upgrade rejected'))
        }
        const acceptLine = lines.find((l) => /^sec-websocket-accept:/i.test(l))
        const acceptVal = acceptLine?.split(':').slice(1).join(':').trim()
        if (acceptVal !== expectAccept) {
          settled = true
          sock.destroy()
          return reject(new Error('Invalid WebSocket accept header'))
        }
        settled = true
        const conn = new WsConnection(sock, handlers, true)
        if (rest.length > 0) conn.onData(rest)
        resolve(conn)
      }

      const onError = (err: Error): void => cleanupFail(err)
      const onEarlyClose = (): void => cleanupFail(new Error('Socket closed during WebSocket handshake'))

      sock.on('error', onError)
      sock.on('close', onEarlyClose)
      sock.on('data', onData)

      sock.on('connect', () => {
        const headerLines = [
          `GET ${path} HTTP/1.1`,
          `Host: ${u.hostname}:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
          '\r\n'
        ]
        sock.write(headerLines.join('\r\n'))
      })
    })
  }

  sendText(text: string): boolean {
    if (this.closed || this.socket.destroyed) return false
    return this.sendFrame(0x1, Buffer.from(text, 'utf8'))
  }

  sendJson(payload: unknown): boolean {
    return this.sendText(JSON.stringify(payload))
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return
    const reasonBuf = Buffer.from(reason, 'utf8')
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
    payload.writeUInt16BE(code, 0)
    reasonBuf.copy(payload, 2)
    this.sendFrame(0x8, payload)
    this.cleanup()
    try {
      this.socket.end()
    } catch {
      /* ignore */
    }
  }

  private cleanup(): void {
    if (this.closed) return
    this.closed = true
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    this.buffer = Buffer.alloc(0)
    this.fragChunks = []
    this.handlers.onClose()
  }

  private sendFrame(opcode: number, payload: Buffer): boolean {
    if (this.closed || this.socket.destroyed) return false
    const len = payload.length
    const maskBit = this.maskOutgoing ? 0x80 : 0
    let header: Buffer
    if (len < 126) {
      header = Buffer.allocUnsafe(2)
      header[0] = 0x80 | opcode
      header[1] = maskBit | len
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4)
      header[0] = 0x80 | opcode
      header[1] = maskBit | 126
      header.writeUInt16BE(len, 2)
    } else {
      header = Buffer.allocUnsafe(10)
      header[0] = 0x80 | opcode
      header[1] = maskBit | 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    let body = payload
    if (this.maskOutgoing) {
      const mask = randomBytes(4)
      const masked = Buffer.allocUnsafe(len)
      for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3]
      body = Buffer.concat([mask, masked])
    }
    try {
      this.socket.write(Buffer.concat([header, body]))
      return true
    } catch {
      this.cleanup()
      return false
    }
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return
    if (this.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
      this.close(1009, 'too large')
      return
    }
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])

    while (this.buffer.length >= 2 && !this.closed) {
      const b0 = this.buffer[0]
      const b1 = this.buffer[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return
        payloadLen = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return
        const bigLen = this.buffer.readBigUInt64BE(2)
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          this.close(1009, 'frame too big')
          return
        }
        payloadLen = Number(bigLen)
        offset = 10
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.close(1009, 'frame too big')
        return
      }
      const maskLen = masked ? 4 : 0
      const frameEnd = offset + maskLen + payloadLen
      if (this.buffer.length < frameEnd) return

      let payload = this.buffer.subarray(offset + maskLen, frameEnd)
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4)
        const unmasked = Buffer.allocUnsafe(payloadLen)
        for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i & 3]
        payload = unmasked
      } else {
        payload = Buffer.from(payload)
      }
      this.buffer = this.buffer.subarray(frameEnd)
      this.handleFrame(fin, opcode, payload)
    }
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    this.lastPong = Date.now()
    if (opcode === 0x8) {
      this.close(1000, 'bye')
      return
    }
    if (opcode === 0x9) {
      this.sendFrame(0xA, payload)
      return
    }
    if (opcode === 0xA) return

    if (opcode === 0x0) {
      if (this.fragOpcode === null) {
        this.close(1002, 'unexpected continuation')
        return
      }
      this.fragBytes += payload.length
      if (this.fragBytes > MAX_FRAME_BYTES) {
        this.close(1009, 'message too large')
        return
      }
      this.fragChunks.push(payload)
      if (fin) {
        const full = Buffer.concat(this.fragChunks)
        const kind = this.fragOpcode
        this.fragOpcode = null
        this.fragChunks = []
        this.fragBytes = 0
        if (kind === 0x1) this.emitText(full)
      }
      return
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        this.fragOpcode = opcode
        this.fragChunks = [payload]
        this.fragBytes = payload.length
      } else if (opcode === 0x1) {
        this.emitText(payload)
      }
    }
  }

  private emitText(buf: Buffer): void {
    try {
      this.handlers.onText(buf.toString('utf8'))
    } catch {
      /* listener errors must not kill socket parser */
    }
  }
}
