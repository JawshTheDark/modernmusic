// Authenticated LAN Remote Control & Connect Server (HTTP + WebSocket + mDNS).
//
// Lets paired Android Modern Music apps:
//   1. Discover this desktop on Wi-Fi via mDNS (_modernmusic._tcp.local.) or QR/PIN.
//   2. Browse & control this desktop's playback, queue, library, folders, smart playlists & tags.
//   3. Act as the active playback target ("Play on Phone") controlled directly from the desktop UI.
//   4. Optionally import YouTube Music session cookies with explicit user consent.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto'
import { hostname } from 'os'
import type { Duplex } from 'stream'
import { MdnsAdvertiser, localAddresses, localMacAddresses } from './mdns'
import { WsConnection } from './ws'
import type {
  LinkCookie,
  Lyrics,
  PlaylistEntryRef,
  PlaylistMove,
  Privacy,
  RemoteCommand,
  RemoteDevice,
  RemoteInfo,
  RemoteLibrarySnapshot,
  RemoteMetaAction,
  RemoteMetaSnapshot,
  RemotePlaybackSnapshot,
  RemoteRole,
  SearchFilter,
  SharedLinkInfo,
  YtApi
} from '../shared/types'

const PORTS = [8810, 8811, 8812, 8813, 8814]
const NONCE_TTL = 60_000
const MAX_BODY = 4 * 1024 * 1024

interface StoredDevice {
  id: string
  name: string
  platform: 'android' | 'desktop' | 'unknown'
  role?: RemoteRole
  tokenHash: string
  pairedAt: number
  lastSeen: number
}

interface StoredRemote {
  enabled: boolean
  serverId: string
  code: string
  guestEnabled?: boolean
  guestCode?: string
  allowSessionSync: boolean
  devices: StoredDevice[]
}

export interface RemoteServerDeps {
  storage: {
    read: () => Promise<unknown>
    write: (data: unknown) => Promise<void>
  }
  getYt: () => YtApi | null
  getCookies: () => Promise<LinkCookie[]>
  lookupLyrics: (song: { title: string; artist: string; album?: string; duration?: number }) => Promise<Lyrics | null>
  lookupShare: (raw: string) => Promise<SharedLinkInfo>
  onInfo: (info: RemoteInfo) => void
  onCommand: (deviceId: string, deviceName: string, command: RemoteCommand) => void
  onTarget: (target: 'desktop' | string, deviceName?: string, handoff?: boolean) => void
  onPhonePlayback: (deviceId: string, state: RemotePlaybackSnapshot) => void
  onSyncPrompt: (deviceId: string, deviceName: string) => void
  onMetaAction?: (deviceId: string, deviceName: string, action: RemoteMetaAction) => void
  onVizSub?: (wanted: boolean) => void
  onVizFrame?: (bins: number[] | null, wave?: number[] | null) => void
  disconnectGraceMs?: number
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
const hmac = (code: string, message: string): string => createHmac('sha256', code).update(message).digest('base64url')

function generateDistinctPin(exclude?: string): string {
  for (let i = 0; i < 8; i++) {
    const candidate = String(randomInt(0, 1_000_000)).padStart(6, '0')
    if (candidate !== exclude) return candidate
  }
  return exclude === '000000' ? '000001' : '000000'
}

function isGuestCommandAllowed(cmd: RemoteCommand): boolean {
  return (
    cmd.type === 'playNext' ||
    cmd.type === 'addToQueue' ||
    (cmd.type === 'playCard' && (cmd.mode === 'next' || cmd.mode === 'queue'))
  )
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

function defaultServerName(): string {
  const raw = hostname().replace(/\.local$/i, '').trim()
  return raw ? `${raw}` : 'Modern Music Desktop'
}

export class RemoteServer {
  private server: Server | null = null
  private mdns: MdnsAdvertiser | null = null
  private state: StoredRemote = {
    enabled: true,
    serverId: randomBytes(6).toString('hex'),
    code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
    guestEnabled: false,
    guestCode: generateDistinctPin(),
    allowSessionSync: false,
    devices: []
  }
  private port = 0
  private activeTarget: 'desktop' | string = 'desktop'
  private readonly nonces = new Map<string, number>()
  private readonly badPairAttempts = new Map<string, { count: number; windowUntil: number; blockedUntil: number }>()
  private readonly sockets = new Map<string, WsConnection>()
  private readonly phonePlayback = new Map<string, RemotePlaybackSnapshot>()
  private readonly syncWaiters = new Map<string, Array<(allow: boolean) => void>>()
  private readonly disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly staleTargetDevices = new Set<string>()
  private readonly pendingCommands = new Map<string, RemoteCommand[]>()
  private readonly lastTargetLeftAt = new Map<string, number>()
  private readonly vizSubscribers = new Set<string>()
  private activeControllerVizTarget: string | null = null
  private lastVizSentAt = 0
  private readonly graceMs: number

  private desktopState: RemotePlaybackSnapshot | null = null
  private librarySnapshot: RemoteLibrarySnapshot | null = null
  private metaSnapshot: RemoteMetaSnapshot | null = null

  constructor(private readonly deps: RemoteServerDeps) {
    this.graceMs = Math.max(0, deps.disconnectGraceMs ?? 15_000)
  }

  private clearDisconnectTimer(deviceId: string): void {
    const timer = this.disconnectTimers.get(deviceId)
    if (timer) {
      clearTimeout(timer)
      this.disconnectTimers.delete(deviceId)
    }
  }

  private clearAllDisconnectTimers(): void {
    for (const timer of this.disconnectTimers.values()) clearTimeout(timer)
    this.disconnectTimers.clear()
    this.pendingCommands.clear()
    this.lastTargetLeftAt.clear()
    const hadViz = this.vizSubscribers.size > 0
    this.vizSubscribers.clear()
    this.activeControllerVizTarget = null
    if (hadViz) this.deps.onVizSub?.(false)
  }

  hasVizSubscribers(): boolean {
    return this.vizSubscribers.size > 0
  }

  pushVizFrame(bins: number[] | null, wave?: number[] | null): void {
    if (this.vizSubscribers.size === 0) return
    const now = Date.now()
    if (now - this.lastVizSentAt < 30) return
    this.lastVizSentAt = now
    const raw = JSON.stringify({ type: 'viz_frame', bins, wave: wave ?? null })
    for (const id of this.vizSubscribers) {
      this.sockets.get(id)?.sendText(raw)
    }
  }

  setControllerVizSub(deviceId: string | null, enabled: boolean): void {
    const next = enabled ? deviceId : null
    if (this.activeControllerVizTarget && this.activeControllerVizTarget !== next) {
      this.sockets.get(this.activeControllerVizTarget)?.sendJson({ type: 'viz_sub', enabled: false })
    }
    this.activeControllerVizTarget = next
    if (next) {
      this.sockets.get(next)?.sendJson({ type: 'viz_sub', enabled: true })
    }
  }

  private noteTargetSwitch(prevTarget: string, nextTarget: string): void {
    if (prevTarget === nextTarget) return
    if (prevTarget !== 'desktop') {
      this.clearDisconnectTimer(prevTarget)
      this.pendingCommands.delete(prevTarget)
      this.lastTargetLeftAt.set(prevTarget, Date.now())
      if (!this.sockets.has(prevTarget)) {
        this.staleTargetDevices.add(prevTarget)
      }
    }
    this.clearDisconnectTimer(nextTarget)
  }

  private enqueuePendingCommand(deviceId: string, command: RemoteCommand): void {
    if (command.type === 'clearQueue') {
      this.pendingCommands.set(deviceId, [command])
      return
    }
    const list = [...(this.pendingCommands.get(deviceId) ?? [])]
    const last = list.at(-1)
    if (last && (command.type === 'seek' || command.type === 'volume' || command.type === 'rate') && last.type === command.type) {
      list[list.length - 1] = command
    } else {
      list.push(command)
      if (list.length > 16) list.shift()
    }
    this.pendingCommands.set(deviceId, list)
  }

  async init(): Promise<void> {
    const saved = (await this.deps.storage.read()) as Partial<StoredRemote> | null
    if (saved && typeof saved === 'object') {
      const code = typeof saved.code === 'string' && /^\d{6}$/.test(saved.code) ? saved.code : this.state.code
      const guestCode =
        typeof saved.guestCode === 'string' && /^\d{6}$/.test(saved.guestCode) && saved.guestCode !== code
          ? saved.guestCode
          : generateDistinctPin(code)
      this.state = {
        enabled: saved.enabled !== false,
        serverId: typeof saved.serverId === 'string' && saved.serverId.length >= 8 ? saved.serverId : this.state.serverId,
        code,
        guestEnabled: saved.guestEnabled === true,
        guestCode,
        allowSessionSync: saved.allowSessionSync === true,
        devices: Array.isArray(saved.devices)
          ? saved.devices.filter(
              (d): d is StoredDevice =>
                !!d &&
                typeof d.id === 'string' &&
                typeof d.name === 'string' &&
                typeof d.tokenHash === 'string' &&
                typeof d.pairedAt === 'number'
            )
          : []
      }
    }
    await this.save()
    if (this.state.enabled) await this.start()
    this.emitInfo()
  }

  private async save(): Promise<void> {
    await this.deps.storage.write(this.state)
  }

  async start(): Promise<void> {
    if (this.server) return
    for (const port of PORTS) {
      try {
        await this.listen(port)
        this.port = port
        this.mdns = new MdnsAdvertiser({
          serverId: this.state.serverId,
          serverName: defaultServerName(),
          port
        })
        this.mdns.start()
        return
      } catch {
        /* try next port */
      }
    }
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => void this.handleHttp(req, res))
      server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head))
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => {
        this.server = server
        resolve()
      })
    })
  }

  stop(): void {
    this.clearAllDisconnectTimers()
    this.mdns?.stop()
    this.mdns = null
    for (const ws of this.sockets.values()) ws.close(1001, 'server stopped')
    this.sockets.clear()
    this.phonePlayback.clear()
    if (this.activeTarget !== 'desktop') {
      this.activeTarget = 'desktop'
      this.deps.onTarget('desktop')
    }
    if (this.server) {
      this.server.close()
      this.server.closeAllConnections?.()
      this.server = null
    }
    this.port = 0
  }

  info(): RemoteInfo {
    const addresses = localAddresses().map((a) => a.address)
    const serverName = defaultServerName()
    const macs = localMacAddresses()
    const qrParams = new URLSearchParams({
      hosts: addresses.join(','),
      port: String(this.port),
      code: this.state.code,
      id: this.state.serverId,
      name: serverName
    })
    if (macs.length > 0) qrParams.set('macs', macs.slice(0, 4).join(','))
    const guestCode = this.state.guestCode && this.state.guestCode !== this.state.code ? this.state.guestCode : generateDistinctPin(this.state.code)
    const guestQrParams = new URLSearchParams({
      hosts: addresses.join(','),
      port: String(this.port),
      code: guestCode,
      id: this.state.serverId,
      name: serverName,
      role: 'guest'
    })
    if (macs.length > 0) guestQrParams.set('macs', macs.slice(0, 4).join(','))
    return {
      enabled: this.state.enabled,
      port: this.port,
      serverId: this.state.serverId,
      serverName,
      addresses,
      macs,
      code: this.state.code,
      qrPayload: `modernmusic://remote?${qrParams.toString()}`,
      guestEnabled: this.state.guestEnabled === true,
      guestCode,
      guestQrPayload: `modernmusic://remote?${guestQrParams.toString()}`,
      devices: this.state.devices.map(
        (d): RemoteDevice => ({
          id: d.id,
          name: d.name,
          platform: d.platform,
          role: d.role ?? 'owner',
          connected: this.sockets.has(d.id),
          pairedAt: d.pairedAt,
          lastSeen: d.lastSeen,
          playback: this.phonePlayback.get(d.id)
        })
      ),
      activeTarget: this.activeTarget,
      allowSessionSync: this.state.allowSessionSync
    }
  }

  private emitInfo(): void {
    this.deps.onInfo(this.info())
  }

  async setEnabled(enabled: boolean): Promise<RemoteInfo> {
    this.state.enabled = enabled
    await this.save()
    if (enabled) await this.start()
    else this.stop()
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  async newCode(): Promise<RemoteInfo> {
    this.state.code = generateDistinctPin(this.state.guestCode)
    await this.save()
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  async setGuestEnabled(enabled: boolean): Promise<RemoteInfo> {
    this.state.guestEnabled = enabled
    if (!this.state.guestCode || this.state.guestCode === this.state.code) {
      this.state.guestCode = generateDistinctPin(this.state.code)
    }
    await this.save()
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  async newGuestCode(): Promise<RemoteInfo> {
    this.state.guestCode = generateDistinctPin(this.state.code)
    await this.save()
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  async setAllowSessionSync(allow: boolean): Promise<RemoteInfo> {
    this.state.allowSessionSync = allow
    await this.save()
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  async unpair(deviceId: string): Promise<RemoteInfo> {
    this.clearDisconnectTimer(deviceId)
    this.staleTargetDevices.delete(deviceId)
    this.pendingCommands.delete(deviceId)
    this.lastTargetLeftAt.delete(deviceId)
    if (this.vizSubscribers.delete(deviceId)) {
      this.deps.onVizSub?.(this.vizSubscribers.size > 0)
    }
    if (this.activeControllerVizTarget === deviceId) {
      this.activeControllerVizTarget = null
    }
    this.state.devices = this.state.devices.filter((d) => d.id !== deviceId)
    const ws = this.sockets.get(deviceId)
    if (ws) {
      ws.close(4001, 'unpaired')
      this.sockets.delete(deviceId)
    }
    this.phonePlayback.delete(deviceId)
    if (this.activeTarget === deviceId) {
      this.activeTarget = 'desktop'
      this.deps.onTarget('desktop')
    }
    await this.save()
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  private currentPlaybackSnapshot(): RemotePlaybackSnapshot | null {
    return this.activeTarget === 'desktop'
      ? this.desktopState
      : (this.phonePlayback.get(this.activeTarget) ?? this.desktopState)
  }

  private broadcastDesktopStateExcept(excludeDeviceId: string | null, state: RemotePlaybackSnapshot): void {
    if (this.sockets.size === 0) return
    const raw = JSON.stringify({ type: 'desktop_state', state })
    for (const [id, ws] of this.sockets) {
      if (id !== excludeDeviceId) ws.sendText(raw)
    }
  }

  selectTarget(target: 'desktop' | string, handoffSnapshot?: RemotePlaybackSnapshot): RemoteInfo {
    if (target !== 'desktop' && !this.sockets.has(target)) {
      throw new Error('That device is not connected right now')
    }
    const prevTarget = this.activeTarget
    this.activeTarget = target
    this.noteTargetSwitch(prevTarget, target)
    if (target !== 'desktop' && handoffSnapshot) {
      this.phonePlayback.set(target, handoffSnapshot)
    }
    const deviceName = target === 'desktop' ? undefined : this.state.devices.find((d) => d.id === target)?.name
    for (const [id, ws] of this.sockets) {
      ws.sendJson({
        type: 'target_changed',
        activeTarget: target,
        handoff: id === target ? (handoffSnapshot ?? null) : null
      })
    }
    if (target !== 'desktop' && handoffSnapshot) {
      this.broadcastDesktopStateExcept(target, handoffSnapshot)
    }
    this.deps.onTarget(target, deviceName, !!handoffSnapshot)
    const next = this.info()
    this.deps.onInfo(next)
    return next
  }

  sendCommandToDevice(deviceId: string, command: RemoteCommand): void {
    const ws = this.sockets.get(deviceId)
    if (ws && ws.sendJson({ type: 'phone_command', command })) return
    if (this.activeTarget === deviceId) {
      this.enqueuePendingCommand(deviceId, command)
      return
    }
    throw new Error('Phone is not connected')
  }

  pushDesktopState(state: RemotePlaybackSnapshot): void {
    this.desktopState = state
    this.broadcast({ type: 'desktop_state', state })
  }

  pushLibrary(library: RemoteLibrarySnapshot): void {
    this.librarySnapshot = library
    this.broadcast({ type: 'library', library })
  }

  pushMeta(meta: RemoteMetaSnapshot): void {
    this.metaSnapshot = meta
    this.broadcast({ type: 'meta', meta })
  }

  respondSessionSync(deviceId: string, allow: boolean): void {
    const waiters = this.syncWaiters.get(deviceId)
    if (!waiters) return
    this.syncWaiters.delete(deviceId)
    for (const w of waiters) w(allow)
  }

  private broadcast(payload: unknown): void {
    if (this.sockets.size === 0) return
    const raw = JSON.stringify(payload)
    for (const ws of this.sockets.values()) ws.sendText(raw)
  }

  // ---- auth & pairing helpers ----

  private issueNonce(): string {
    const now = Date.now()
    for (const [k, born] of this.nonces) if (now - born > NONCE_TTL) this.nonces.delete(k)
    const nonce = randomBytes(18).toString('base64url')
    this.nonces.set(nonce, now)
    return nonce
  }

  private validNonce(nonce: unknown): nonce is string {
    if (typeof nonce !== 'string') return false
    const born = this.nonces.get(nonce)
    return born !== undefined && Date.now() - born <= NONCE_TTL
  }

  private authenticate(deviceId: unknown, token: unknown): StoredDevice | null {
    if (typeof deviceId !== 'string' || typeof token !== 'string' || !deviceId || !token) return null
    const dev = this.state.devices.find((d) => d.id === deviceId)
    if (!dev) return null
    if (!safeEqual(sha256(token), dev.tokenHash)) return null
    dev.lastSeen = Date.now()
    return dev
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

  // ---- WebSocket upgrades ----

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const deviceId = url.searchParams.get('deviceId')
    const token = url.searchParams.get('token')
    const device = this.authenticate(deviceId, token)
    if (!device) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    const old = this.sockets.get(device.id)
    if (old) old.close(1000, 'replaced')

    let wsRef: WsConnection | null = null
    this.clearDisconnectTimer(device.id)
    queueMicrotask(() => {
      const live = this.sockets.get(device.id)
      if (!live) return
      const stale = this.staleTargetDevices.delete(device.id)
      const desktopPlaying =
        this.activeTarget === 'desktop' &&
        !!this.desktopState &&
        (this.desktopState.status === 'playing' || this.desktopState.status === 'loading' || this.desktopState.status === 'buffering')
      if (this.activeTarget === device.id || this.activeTarget !== 'desktop' || stale || desktopPlaying) {
        live.sendJson({ type: 'target_changed', activeTarget: this.activeTarget, handoff: null })
      }
      if (this.activeTarget === device.id) {
        const queued = this.pendingCommands.get(device.id)
        if (queued?.length) {
          this.pendingCommands.delete(device.id)
          for (const cmd of queued) {
            if (!live.sendJson({ type: 'phone_command', command: cmd })) break
          }
        }
      } else {
        this.pendingCommands.delete(device.id)
      }
      if (this.activeControllerVizTarget === device.id) {
        live.sendJson({ type: 'viz_sub', enabled: true })
      }
    })
    const ws = WsConnection.upgrade(req, socket, head, {
      onText: (raw) => this.handleWsMessage(device, raw),
      onClose: () => {
        if (this.sockets.get(device.id) === wsRef) {
          this.sockets.delete(device.id)
          if (this.vizSubscribers.delete(device.id)) {
            this.deps.onVizSub?.(this.vizSubscribers.size > 0)
          }
          if (this.activeTarget === device.id) {
            this.staleTargetDevices.add(device.id)
            this.clearDisconnectTimer(device.id)
            const timer = setTimeout(() => {
              this.disconnectTimers.delete(device.id)
              if (!this.sockets.has(device.id) && this.activeTarget === device.id) {
                this.pendingCommands.delete(device.id)
                this.phonePlayback.delete(device.id)
                if (this.desktopState && (this.desktopState.status === 'playing' || this.desktopState.status === 'loading' || this.desktopState.status === 'buffering')) {
                  this.desktopState = { ...this.desktopState, status: 'paused' }
                }
                this.activeTarget = 'desktop'
                this.deps.onTarget('desktop')
                this.emitInfo()
              }
            }, this.graceMs)
            timer.unref?.()
            this.disconnectTimers.set(device.id, timer)
          } else {
            const leftAt = this.lastTargetLeftAt.get(device.id) ?? 0
            if (leftAt > 0 && wsRef && wsRef.lastActivity() < leftAt) {
              this.staleTargetDevices.add(device.id)
            }
            this.pendingCommands.delete(device.id)
            this.phonePlayback.delete(device.id)
          }
          this.emitInfo()
        }
      }
    })
    if (!ws) return
    wsRef = ws
    this.sockets.set(device.id, ws)
    this.emitInfo()

    ws.sendJson({
      type: 'hello',
      serverId: this.state.serverId,
      serverName: defaultServerName(),
      role: device.role ?? 'owner',
      macs: localMacAddresses(),
      activeTarget: this.activeTarget,
      desktopState: this.currentPlaybackSnapshot(),
      library: this.librarySnapshot,
      meta: this.metaSnapshot
    })
  }

  private handleWsMessage(device: StoredDevice, raw: string): void {
    let msg: Record<string, unknown>
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      msg = parsed as Record<string, unknown>
    } catch {
      return
    }
    device.lastSeen = Date.now()
    const isGuest = device.role === 'guest'
    const type = msg.type
    if (type === 'ping') {
      this.sockets.get(device.id)?.sendJson({ type: 'pong', ts: Date.now() })
      return
    }
    if (type === 'desktop_command' && msg.command && typeof msg.command === 'object') {
      const cmd = msg.command as RemoteCommand
      if (isGuest && !isGuestCommandAllowed(cmd)) {
        this.sockets.get(device.id)?.sendJson({
          type: 'command_rejected',
          error: 'Guest mode: only adding songs to the queue is allowed'
        })
        return
      }
      if (this.activeTarget === 'desktop' || cmd.type === 'setLiked' || cmd.type === 'setDisliked') {
        this.deps.onCommand(device.id, device.name, cmd)
      } else if (device.id !== this.activeTarget && cmd.type !== 'loadSnapshot') {
        try {
          this.sendCommandToDevice(this.activeTarget, cmd)
        } catch {
          /* target may have just disconnected cleanly */
        }
      }
      return
    }
    if (type === 'meta_action' && msg.action && typeof msg.action === 'object') {
      if (isGuest) return
      this.deps.onMetaAction?.(device.id, device.name, msg.action as RemoteMetaAction)
      return
    }
    if (type === 'phone_state' && msg.state && typeof msg.state === 'object') {
      if (isGuest) return
      const snap = msg.state as RemotePlaybackSnapshot
      this.phonePlayback.set(device.id, snap)
      this.deps.onPhonePlayback(device.id, snap)
      if (this.activeTarget === device.id) {
        this.broadcastDesktopStateExcept(device.id, snap)
      }
      return
    }
    if (type === 'request_target') {
      if (isGuest) {
        this.sockets.get(device.id)?.sendJson({
          type: 'command_rejected',
          error: 'Guest devices cannot switch output targets'
        })
        return
      }
      const want = msg.target === 'phone' ? device.id : 'desktop'
      const handoff =
        msg.handoff && typeof msg.handoff === 'object'
          ? (msg.handoff as RemotePlaybackSnapshot)
          : want !== 'desktop' && msg.transfer === true
            ? (this.currentPlaybackSnapshot() ?? undefined)
            : undefined
      const prevTarget = this.activeTarget
      this.activeTarget = want
      this.noteTargetSwitch(prevTarget, want)
      if (want !== 'desktop' && handoff) {
        this.phonePlayback.set(want, handoff)
      }
      for (const [id, ws] of this.sockets) {
        ws.sendJson({ type: 'target_changed', activeTarget: want, handoff: id === want ? (handoff ?? null) : null })
      }
      if (want !== 'desktop' && handoff) {
        this.broadcastDesktopStateExcept(want, handoff)
      }
      this.deps.onTarget(want, want === 'desktop' ? undefined : device.name, !!handoff)
      if (handoff && want === 'desktop') {
        this.deps.onCommand(device.id, device.name, { type: 'loadSnapshot', snapshot: handoff, autoplay: handoff.status === 'playing' || handoff.status === 'loading' })
      }
      this.emitInfo()
      return
    }
    if (type === 'viz_sub') {
      if (msg.enabled === true) this.vizSubscribers.add(device.id)
      else this.vizSubscribers.delete(device.id)
      this.deps.onVizSub?.(this.vizSubscribers.size > 0)
      return
    }
    if (type === 'viz_frame' && this.activeTarget === device.id) {
      const bins = Array.isArray(msg.bins) ? (msg.bins as unknown[]).slice(0, 128).map((n) => (typeof n === 'number' ? n : 0)) : null
      const wave = Array.isArray(msg.wave) ? (msg.wave as unknown[]).slice(0, 512).map((n) => (typeof n === 'number' ? n : 0)) : null
      this.deps.onVizFrame?.(bins, wave)
    }
  }

  // ---- HTTP REST & Pairing ----

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')

    const send = (status: number, body: unknown): void => {
      if (res.writableEnded) return
      res.writeHead(status).end(JSON.stringify(body))
    }

    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      return send(400, { error: 'bad url' })
    }

    const path = url.pathname
    const ip = req.socket.remoteAddress ?? 'unknown'

    try {
      // Unauthenticated pairing endpoints (protected by 6-digit PIN HMAC challenge/response)
      if (path === '/api/ping' || path.startsWith('/api/pair/')) {
        res.setHeader('Connection', 'close')
      }
      if (req.method === 'GET' && path === '/api/ping') {
        return send(200, {
          app: 'modern-music',
          v: 2,
          serverId: this.state.serverId,
          serverName: defaultServerName(),
          port: this.port,
          nonce: this.issueNonce(),
          macs: localMacAddresses(),
          guestEnabled: this.state.guestEnabled === true
        })
      }

      if (req.method === 'POST' && path === '/api/pair/prove') {
        const body = (await this.readBody(req)) as { nonce?: unknown; cnonce?: unknown }
        if (!this.validNonce(body.nonce) || typeof body.cnonce !== 'string') return send(400, { error: 'bad request' })
        const msg = `${body.nonce}.${body.cnonce}`
        const gsmac =
          this.state.guestEnabled && this.state.guestCode
            ? hmac(this.state.guestCode, msg)
            : undefined
        return send(200, {
          smac: hmac(this.state.code, msg),
          ...(gsmac ? { gsmac } : {})
        })
      }

      if (req.method === 'POST' && path === '/api/pair/confirm') {
        const limit = this.badPairAttempts.get(ip)
        if (limit && limit.blockedUntil > Date.now()) {
          return send(429, { error: 'Too many failed pairing attempts. Try again in a minute.' })
        }
        const body = (await this.readBody(req)) as {
          nonce?: unknown
          cnonce?: unknown
          cmac?: unknown
          deviceId?: unknown
          deviceName?: unknown
          platform?: unknown
        }
        if (
          !this.validNonce(body.nonce) ||
          typeof body.cnonce !== 'string' ||
          typeof body.cmac !== 'string' ||
          typeof body.deviceId !== 'string' ||
          body.deviceId.length < 4 ||
          body.deviceId.length > 80
        ) {
          return send(400, { error: 'bad request' })
        }
        const proofMsg = `${body.cnonce}.${body.nonce}`
        const ownerExpected = hmac(this.state.code, proofMsg)
        const guestExpected =
          this.state.guestEnabled && this.state.guestCode ? hmac(this.state.guestCode, proofMsg) : null
        let matchedRole: RemoteRole | null = null
        if (safeEqual(ownerExpected, body.cmac)) matchedRole = 'owner'
        else if (guestExpected && safeEqual(guestExpected, body.cmac)) matchedRole = 'guest'
        if (!matchedRole) {
          const prev = this.badPairAttempts.get(ip)
          const now = Date.now()
          const count = (prev && prev.windowUntil > now ? prev.count : 0) + 1
          this.badPairAttempts.set(ip, {
            count,
            windowUntil: now + 60_000,
            blockedUntil: count >= 5 ? now + 60_000 : 0
          })
          return send(401, { error: 'Pairing code does not match' })
        }
        this.badPairAttempts.delete(ip)
        this.nonces.delete(body.nonce)
        const token = randomBytes(32).toString('base64url')
        const now = Date.now()
        const name = typeof body.deviceName === 'string' && body.deviceName.trim() ? body.deviceName.trim().slice(0, 60) : 'Remote Device'
        const platform = body.platform === 'android' || body.platform === 'desktop' ? body.platform : 'unknown'
        const record: StoredDevice = {
          id: body.deviceId,
          name,
          platform,
          role: matchedRole,
          tokenHash: sha256(token),
          pairedAt: now,
          lastSeen: now
        }
        this.state.devices = [...this.state.devices.filter((d) => d.id !== record.id), record]
        await this.save()
        this.emitInfo()
        return send(200, {
          ok: true,
          token,
          role: matchedRole,
          macs: localMacAddresses(),
          serverId: this.state.serverId,
          serverName: defaultServerName()
        })
      }

      // All remaining endpoints require Bearer token + X-Device-Id
      const authHeader = String(req.headers.authorization ?? '')
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
      const deviceId = String(req.headers['x-device-id'] ?? '')
      const device = this.authenticate(deviceId, token)
      if (!device) return send(401, { error: 'Unauthorized or unpaired device' })
      const isGuest = device.role === 'guest'

      if (req.method === 'GET' && path === '/api/state') {
        return send(200, {
          serverId: this.state.serverId,
          serverName: defaultServerName(),
          role: device.role ?? 'owner',
          macs: localMacAddresses(),
          activeTarget: this.activeTarget,
          desktopState: this.desktopState,
          library: this.librarySnapshot,
          meta: this.metaSnapshot
        })
      }

      if (req.method === 'POST' && path === '/api/meta/action') {
        if (isGuest) return send(403, { error: 'Guest mode cannot modify desktop library metadata' })
        const body = (await this.readBody(req)) as { action?: unknown }
        if (body.action && typeof body.action === 'object') {
          this.deps.onMetaAction?.(device.id, device.name, body.action as RemoteMetaAction)
        }
        return send(200, { ok: true })
      }

      if (req.method === 'POST' && path === '/api/session-cookies') {
        if (isGuest) return send(403, { error: 'Guest mode cannot import account sign-in' })
        let allowed = this.state.allowSessionSync
        if (!allowed) {
          allowed = await new Promise<boolean>((resolve) => {
            const list = this.syncWaiters.get(device.id) ?? []
            list.push(resolve)
            this.syncWaiters.set(device.id, list)
            this.deps.onSyncPrompt(device.id, device.name)
            setTimeout(() => {
              const cur = this.syncWaiters.get(device.id)
              if (cur && cur.includes(resolve)) {
                this.syncWaiters.set(device.id, cur.filter((x) => x !== resolve))
                resolve(false)
              }
            }, 45_000)
          })
        }
        if (!allowed) return send(403, { error: 'Session sync was declined on the desktop' })
        const cookies = await this.deps.getCookies()
        return send(200, { ok: true, cookies })
      }

      if (req.method === 'GET' && path === '/api/lyrics') {
        const title = url.searchParams.get('title') ?? ''
        const artist = url.searchParams.get('artist') ?? ''
        const album = url.searchParams.get('album') ?? undefined
        const durRaw = Number(url.searchParams.get('duration'))
        const duration = Number.isFinite(durRaw) && durRaw > 0 ? durRaw : undefined
        return send(200, { lyrics: await this.deps.lookupLyrics({ title, artist, album, duration }) })
      }

      if (req.method === 'POST' && path === '/api/share/lookup') {
        const body = (await this.readBody(req)) as { url?: unknown }
        return send(200, await this.deps.lookupShare(String(body.url ?? '')))
      }

      // YouTube Music proxy endpoints (reusing desktop's signed-in session)
      const yt = this.deps.getYt()
      if (!yt) return send(503, { error: 'YouTube Music is still starting up on the desktop' })

      if (req.method === 'GET' && path === '/api/yt/home') {
        const params = url.searchParams.get('params') ?? undefined
        return send(200, await yt.home(params))
      }
      if (req.method === 'GET' && path === '/api/yt/search') {
        const q = url.searchParams.get('q') ?? ''
        const filter = (url.searchParams.get('filter') ?? undefined) as SearchFilter | undefined
        return send(200, await yt.search(q, filter))
      }
      if (req.method === 'GET' && path === '/api/yt/suggest') {
        const input = url.searchParams.get('input') ?? ''
        return send(200, await yt.suggest(input))
      }
      if (req.method === 'GET' && path === '/api/yt/history') {
        return send(200, await yt.history())
      }
      if (req.method === 'GET' && path.startsWith('/api/yt/playlist/')) {
        const id = decodeURIComponent(path.slice('/api/yt/playlist/'.length))
        return send(200, await yt.playlist(id))
      }
      if (req.method === 'GET' && path.startsWith('/api/yt/album/')) {
        const id = decodeURIComponent(path.slice('/api/yt/album/'.length))
        return send(200, await yt.album(id))
      }
      if (req.method === 'GET' && path.startsWith('/api/yt/artist/')) {
        const id = decodeURIComponent(path.slice('/api/yt/artist/'.length))
        return send(200, await yt.artist(id))
      }
      if (req.method === 'GET' && path.startsWith('/api/yt/radio/')) {
        const id = decodeURIComponent(path.slice('/api/yt/radio/'.length))
        return send(200, await yt.radio(id))
      }
      if (req.method === 'GET' && path.startsWith('/api/yt/track/')) {
        const id = decodeURIComponent(path.slice('/api/yt/track/'.length))
        return send(200, await yt.track(id))
      }
      if (req.method === 'POST' && path === '/api/yt/like') {
        if (isGuest) return send(403, { error: 'Guest mode: only adding songs to queue is allowed' })
        const body = (await this.readBody(req)) as { videoId?: unknown; liked?: unknown }
        await yt.like(String(body.videoId ?? ''), body.liked === true)
        return send(200, { ok: true })
      }
      if (req.method === 'POST' && path === '/api/yt/dislike') {
        if (isGuest) return send(403, { error: 'Guest mode: only adding songs to queue is allowed' })
        const body = (await this.readBody(req)) as { videoId?: unknown }
        await yt.dislike(String(body.videoId ?? ''))
        return send(200, { ok: true })
      }
      if (req.method === 'POST' && path === '/api/yt/playlist/add') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { id?: unknown; videoIds?: unknown }
        const videoIds = Array.isArray(body.videoIds) ? body.videoIds.map(String) : []
        return send(200, await yt.playlistAdd(String(body.id ?? ''), videoIds))
      }
      if (req.method === 'POST' && path === '/api/yt/playlist/remove') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { id?: unknown; items?: unknown }
        const items = Array.isArray(body.items) ? (body.items as PlaylistEntryRef[]) : []
        await yt.playlistRemove(String(body.id ?? ''), items)
        return send(200, { ok: true })
      }
      if (req.method === 'POST' && path === '/api/yt/playlist/move') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { id?: unknown; moves?: unknown }
        const moves = Array.isArray(body.moves) ? (body.moves as PlaylistMove[]) : []
        await yt.playlistMove(String(body.id ?? ''), moves)
        return send(200, { ok: true })
      }
      if (req.method === 'GET' && path === '/api/yt/playlists') {
        return send(200, await yt.libraryPlaylists())
      }
      if (req.method === 'POST' && path === '/api/yt/playlist/create') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { title?: unknown; description?: unknown; privacy?: unknown; videoIds?: unknown }
        const videoIds = Array.isArray(body.videoIds) ? body.videoIds.map(String) : []
        const privacy = (body.privacy === 'PUBLIC' || body.privacy === 'UNLISTED' ? body.privacy : 'PRIVATE') as Privacy
        const id = await yt.playlistCreate(String(body.title ?? 'Playlist'), String(body.description ?? ''), privacy, videoIds)
        return send(200, { id })
      }
      if (req.method === 'POST' && path === '/api/yt/playlist/edit') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { id?: unknown; title?: unknown; description?: unknown; privacy?: unknown }
        const patch: { title?: string; description?: string; privacy?: Privacy } = {}
        if (typeof body.title === 'string') patch.title = body.title
        if (typeof body.description === 'string') patch.description = body.description
        if (body.privacy === 'PRIVATE' || body.privacy === 'UNLISTED' || body.privacy === 'PUBLIC') patch.privacy = body.privacy
        await yt.playlistEdit(String(body.id ?? ''), patch)
        return send(200, { ok: true })
      }
      if (req.method === 'POST' && path === '/api/yt/playlist/delete') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { id?: unknown }
        await yt.playlistDelete(String(body.id ?? ''))
        return send(200, { ok: true })
      }
      if (req.method === 'POST' && path === '/api/yt/library/remove') {
        if (isGuest) return send(403, { error: 'Guest mode: cannot modify playlists' })
        const body = (await this.readBody(req)) as { id?: unknown }
        await yt.removeFromLibrary(String(body.id ?? ''))
        return send(200, { ok: true })
      }

      send(404, { error: 'Not found' })
    } catch (err) {
      send(500, { error: err instanceof Error ? err.message : 'Server error' })
    }
  }
}
