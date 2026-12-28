// Client-side LAN remote controller for desktop-to-desktop pairing, playback control,
// handoff, and optional library/session sharing (e.g. a Surface controlling a main PC).

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import { hostname } from 'os'
import { MdnsBrowser, sendWakeOnLan } from './mdns'
import { WsConnection } from './ws'
import type {
  DiscoveredHost,
  LinkCookie,
  Lyrics,
  PairedHost,
  PlaylistEntryRef,
  PlaylistMove,
  Privacy,
  RemoteClientState,
  RemoteCommand,
  RemoteLibrarySnapshot,
  RemoteMetaAction,
  RemoteMetaSnapshot,
  RemotePeerStatus,
  RemotePlaybackSnapshot,
  RemoteRole,
  SearchFilter,
  SharedLinkInfo
} from '../shared/types'

interface StoredPeers {
  deviceId: string
  deviceName: string
  pairedHosts: PairedHost[]
}

export interface ParsedPairUri {
  hosts: string[]
  port: number
  code: string
  serverId?: string
  serverName?: string
  role?: RemoteRole
  macs?: string[]
}

export interface RemotePeerClientDeps {
  storage: {
    read: () => Promise<unknown>
    write: (data: unknown) => Promise<void>
  }
  getOwnServerId: () => string | null
  applyCookies: (cookies: LinkCookie[]) => Promise<number>
  onState: (state: RemoteClientState) => void
  onCommand: (deviceId: string, deviceName: string, command: RemoteCommand) => void
  onTarget: (activeTarget: 'desktop' | string, handoff: RemotePlaybackSnapshot | null) => void
  onError?: (error: string) => void
  onVizSub?: (wanted: boolean) => void
  onVizFrame?: (bins: number[] | null, wave?: number[] | null) => void
}

const hmac = (code: string, msg: string): string => createHmac('sha256', code).update(msg).digest('base64url')

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

function defaultDeviceName(): string {
  const raw = hostname().replace(/\.local$/i, '').trim()
  return raw || 'Modern Music Desktop'
}

export function parseRemotePairUri(raw: string): ParsedPairUri | null {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'modernmusic:' || (u.hostname !== 'remote' && u.pathname.replace(/^\/+/, '') !== 'remote')) return null
  const hostsRaw = u.searchParams.get('hosts') ?? u.searchParams.get('host') ?? ''
  const hosts = hostsRaw
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  const port = Number(u.searchParams.get('port') ?? 8810)
  const code = (u.searchParams.get('code') ?? '').trim()
  if (hosts.length === 0 || !Number.isInteger(port) || port < 1 || port > 65535 || !/^\d{6}$/.test(code)) return null
  const roleParam = u.searchParams.get('role')?.trim()
  const macsRaw = u.searchParams.get('macs') ?? u.searchParams.get('mac') ?? ''
  const macs = macsRaw
    .split(',')
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean)
  return {
    hosts,
    port,
    code,
    serverId: u.searchParams.get('id')?.trim() || undefined,
    serverName: u.searchParams.get('name')?.trim() || undefined,
    role: roleParam === 'guest' ? 'guest' : undefined,
    macs: macs.length > 0 ? macs : undefined
  }
}

export const PEER_RECONNECT_MAX_ATTEMPTS = 3
export const PEER_QUIET_PROBE_TIMEOUT_MS = 1500

export class RemotePeerClient {
  private persisted: StoredPeers = {
    deviceId: randomUUID(),
    deviceName: defaultDeviceName(),
    pairedHosts: []
  }
  private browser: MdnsBrowser | null = null
  private discovered: DiscoveredHost[] = []
  private ws: WsConnection | null = null
  private activeHost: PairedHost | null = null
  private activeIp: string | null = null
  private status: RemotePeerStatus = 'disconnected'
  private controlMode: 'local' | 'remote' = 'local'
  private hostPlayback: RemotePlaybackSnapshot | null = null
  private hostLibrary: RemoteLibrarySnapshot | null = null
  private hostMeta: RemoteMetaSnapshot | null = null
  private hostActiveTarget: 'desktop' | string = 'desktop'
  private hostRole: RemoteRole = 'owner'
  private error: string | null = null
  private intentionalClose = false
  private reconnectTimer: NodeJS.Timeout | null = null
  private attempt = 0
  private reconnectAttempts = 0
  private hostWantsViz = false
  private remoteVizWanted = false
  private lastVizSentAt = 0
  private localAudioActive = false
  private explicitLocalStay = false
  private readonly pendingCommands: RemoteCommand[] = []

  constructor(private readonly deps: RemotePeerClientDeps) {}

  async init(options?: { mdns?: boolean }): Promise<void> {
    const raw = (await this.deps.storage.read()) as Partial<StoredPeers> | null
    if (raw && typeof raw === 'object') {
      this.persisted = {
        deviceId: typeof raw.deviceId === 'string' && raw.deviceId.length >= 4 ? raw.deviceId : this.persisted.deviceId,
        deviceName: typeof raw.deviceName === 'string' && raw.deviceName.trim() ? raw.deviceName.trim().slice(0, 60) : this.persisted.deviceName,
        pairedHosts: Array.isArray(raw.pairedHosts)
          ? raw.pairedHosts.filter(
              (h): h is PairedHost =>
                !!h &&
                typeof h.serverId === 'string' &&
                typeof h.serverName === 'string' &&
                Array.isArray(h.hosts) &&
                typeof h.port === 'number' &&
                typeof h.token === 'string'
            )
          : []
      }
    }
    await this.save()

    if (options?.mdns !== false) {
      this.browser = new MdnsBrowser(this.deps.getOwnServerId, (list) => {
        this.discovered = list
        this.emitState()
        const target = this.activeHost ?? this.persisted.pairedHosts[0]
        if (target && !this.intentionalClose && !this.ws && this.status !== 'connecting') {
          const hit = list.find((d) => d.serverId === target.serverId)
          if (hit) {
            const updated: PairedHost = {
              ...target,
              hosts: [...new Set([hit.host, ...target.hosts])],
              port: hit.port
            }
            this.clearReconnect()
            this.reconnectAttempts = 0
            void this.connectHost(updated, hit.host, { quiet: true, timeoutMs: PEER_QUIET_PROBE_TIMEOUT_MS }).catch(() => undefined)
          }
        }
      })
      this.browser.start()
    }
    this.emitState()

    // Quietly probe once at launch; settle into standalone local mode if the home host isn't reachable.
    const latest = this.persisted.pairedHosts[0]
    if (latest) {
      void this.connectHost(latest, undefined, { quiet: true, timeoutMs: PEER_QUIET_PROBE_TIMEOUT_MS }).catch(() => undefined)
    }
  }

  stop(): void {
    this.disconnect()
    this.browser?.stop()
    this.browser = null
  }

  private async save(): Promise<void> {
    await this.deps.storage.write(this.persisted)
  }

  state(): RemoteClientState {
    return {
      deviceId: this.persisted.deviceId,
      deviceName: this.persisted.deviceName,
      discovered: this.discovered,
      saved: this.persisted.pairedHosts,
      connectedServerId: this.activeHost?.serverId ?? null,
      connectedServerName: this.activeHost?.serverName ?? null,
      status: this.status,
      controlMode: this.controlMode,
      hostPlayback: this.hostPlayback,
      hostLibrary: this.hostLibrary,
      hostMeta: this.hostMeta,
      hostActiveTarget: this.hostActiveTarget,
      hostRole: this.activeHost ? this.hostRole : undefined,
      error: this.error
    }
  }

  isRemoteControlling(): boolean {
    return this.status === 'connected' && this.controlMode === 'remote' && !!this.ws
  }

  isConnected(): boolean {
    return this.status === 'connected' && !!this.activeHost && !!this.activeIp
  }

  private emitState(): void {
    this.deps.onState(this.state())
  }

  discover(): DiscoveredHost[] {
    this.browser?.query()
    this.discovered = this.browser?.snapshot() ?? this.discovered
    this.emitState()
    return this.discovered
  }

  async pairUri(raw: string): Promise<RemoteClientState> {
    const parsed = parseRemotePairUri(raw)
    if (!parsed) throw new Error('Invalid pairing link')
    return this.pair(parsed)
  }

  async pair(input: { hosts: string[]; port: number; code: string; serverId?: string; serverName?: string; role?: RemoteRole; macs?: string[] }): Promise<RemoteClientState> {
    const cleanCode = input.code.trim()
    if (!/^\d{6}$/.test(cleanCode)) throw new Error('Enter the 6-digit PIN shown on the other computer')
    const ownId = this.deps.getOwnServerId()
    if (input.serverId && ownId && input.serverId === ownId) throw new Error('Cannot pair this computer with itself')

    const hosts = input.hosts.map((h) => h.trim()).filter(Boolean)
    if (hosts.length === 0) throw new Error('Enter an IP address or host name')

    this.error = null
    this.status = 'connecting'
    this.emitState()

    try {
      const ping = await this.probeFirst(hosts, input.port, input.serverId)
      if (ownId && ping.serverId === ownId) throw new Error('Cannot pair this computer with itself')
      const base = `http://${ping.ip}:${ping.port}`
      const cnonce = randomBytes(16).toString('base64url')

      const proveRes = await this.postJson(`${base}/api/pair/prove`, { nonce: ping.nonce, cnonce })
      const expectedSmac = hmac(cleanCode, `${ping.nonce}.${cnonce}`)
      const matchesOwner = typeof proveRes.smac === 'string' && safeEqual(expectedSmac, proveRes.smac)
      const matchesGuest = typeof proveRes.gsmac === 'string' && safeEqual(expectedSmac, proveRes.gsmac)
      if (!matchesOwner && !matchesGuest) {
        throw new Error('Pairing PIN does not match that computer')
      }

      const cmac = hmac(cleanCode, `${cnonce}.${ping.nonce}`)
      const confirmRes = await this.postJson(`${base}/api/pair/confirm`, {
        nonce: ping.nonce,
        cnonce,
        cmac,
        deviceId: this.persisted.deviceId,
        deviceName: this.persisted.deviceName,
        platform: 'desktop'
      })
      if (typeof confirmRes.token !== 'string' || !confirmRes.token) {
        throw new Error('Desktop did not issue a pairing token')
      }

      const serverMacs = Array.isArray(confirmRes.macs)
        ? confirmRes.macs.filter((m): m is string => typeof m === 'string')
        : ping.macs
      const macs = [...new Set([...(serverMacs ?? []), ...(input.macs ?? [])].filter(Boolean))]
      const role: RemoteRole = confirmRes.role === 'guest' || input.role === 'guest' || (matchesGuest && !matchesOwner) ? 'guest' : 'owner'

      const paired: PairedHost = {
        serverId: typeof confirmRes.serverId === 'string' ? confirmRes.serverId : ping.serverId,
        serverName: typeof confirmRes.serverName === 'string' ? confirmRes.serverName : ping.serverName || input.serverName || 'Remote Desktop',
        hosts: [...new Set([ping.ip, ...hosts])],
        port: ping.port,
        token: confirmRes.token,
        lastConnectedAt: Date.now(),
        ...(macs.length > 0 ? { macs } : {}),
        role
      }
      this.persisted.pairedHosts = [paired, ...this.persisted.pairedHosts.filter((h) => h.serverId !== paired.serverId)]
      await this.save()

      this.hostRole = role
      this.controlMode = 'remote'
      this.explicitLocalStay = false
      await this.connectHost(paired, ping.ip)
      return this.state()
    } catch (err) {
      this.status = 'disconnected'
      this.error = err instanceof Error ? err.message : 'Pairing failed'
      this.emitState()
      throw err
    }
  }

  async connectById(serverId: string): Promise<RemoteClientState> {
    const saved = this.persisted.pairedHosts.find((h) => h.serverId === serverId)
    if (!saved) throw new Error('Saved computer not found')
    this.controlMode = 'remote'
    this.explicitLocalStay = false
    await this.connectHost(saved)
    return this.state()
  }

  private async connectHost(
    host: PairedHost,
    preferredIp?: string,
    options?: { quiet?: boolean; timeoutMs?: number; preserveOnFail?: boolean }
  ): Promise<void> {
    this.clearReconnect()
    this.intentionalClose = true
    this.ws?.close(1000, 'switching')
    this.ws = null

    this.intentionalClose = false
    this.activeHost = host
    this.status = 'connecting'
    this.error = null
    this.emitState()

    try {
      const mDnsMatch = this.discovered.find((d) => d.serverId === host.serverId)
      const candidates = [...new Set([preferredIp, mDnsMatch?.host, ...host.hosts].filter((x): x is string => !!x))]
      const ping = await this.probeFirst(candidates, mDnsMatch?.port ?? host.port, host.serverId, options?.timeoutMs)
      if (this.intentionalClose) return

      const mergedMacs = [...new Set([...(ping.macs ?? []), ...(host.macs ?? [])])]
      const updated: PairedHost = {
        ...host,
        serverName: ping.serverName || host.serverName,
        hosts: [...new Set([ping.ip, ...host.hosts])],
        port: ping.port,
        lastConnectedAt: Date.now(),
        ...(mergedMacs.length > 0 ? { macs: mergedMacs } : {})
      }
      this.persisted.pairedHosts = [updated, ...this.persisted.pairedHosts.filter((h) => h.serverId !== updated.serverId)]
      await this.save()

      this.activeHost = updated
      this.hostRole = updated.role ?? 'owner'
      this.activeIp = ping.ip

      const conn = await WsConnection.connect(
        `ws://${ping.ip}:${ping.port}/ws?deviceId=${encodeURIComponent(this.persisted.deviceId)}&token=${encodeURIComponent(updated.token)}`,
        {},
        {
          onText: (text) => this.handleWsMessage(text),
          onClose: () => {
            if (this.ws !== conn) return
            this.ws = null
            if (this.hostWantsViz) {
              this.hostWantsViz = false
              this.deps.onVizSub?.(false)
            }
            if (this.intentionalClose) {
              this.status = 'disconnected'
              this.emitState()
            } else {
              this.status = 'reconnecting'
              this.emitState()
              this.scheduleReconnect()
            }
          }
        }
      )
      this.ws = conn
      this.attempt = 0
      this.reconnectAttempts = 0
      this.status = 'connected'
      this.error = null
      this.emitState()
    } catch (err) {
      this.ws = null
      if (options?.preserveOnFail && !this.intentionalClose) {
        this.status = 'reconnecting'
        this.error = null
      } else {
        this.status = 'disconnected'
        this.activeHost = null
        this.activeIp = null
        this.error = options?.quiet ? null : err instanceof Error ? err.message : 'Could not connect'
      }
      this.emitState()
      throw err
    }
  }

  disconnect(): RemoteClientState {
    this.intentionalClose = true
    this.clearReconnect()
    this.ws?.close(1000, 'disconnected')
    this.ws = null
    this.activeIp = null
    this.status = 'disconnected'
    this.controlMode = 'local'
    this.pendingCommands.length = 0
    if (this.hostWantsViz) {
      this.hostWantsViz = false
      this.deps.onVizSub?.(false)
    }
    this.remoteVizWanted = false
    this.emitState()
    return this.state()
  }

  async forget(serverId: string): Promise<RemoteClientState> {
    if (this.activeHost?.serverId === serverId) {
      this.disconnect()
      this.activeHost = null
      this.hostPlayback = null
      this.hostLibrary = null
      this.hostMeta = null
    }
    this.persisted.pairedHosts = this.persisted.pairedHosts.filter((h) => h.serverId !== serverId)
    await this.save()
    this.emitState()
    return this.state()
  }

  async wakeHost(serverId: string): Promise<number> {
    const saved = this.persisted.pairedHosts.find((h) => h.serverId === serverId)
    if (!saved) throw new Error('Saved computer not found')
    const macs = saved.macs ?? []
    if (macs.length === 0) throw new Error('No MAC address saved for this computer yet (connect once while awake)')
    return sendWakeOnLan(macs)
  }

  setControlMode(mode: 'local' | 'remote', transfer = true, handoffSnapshot?: RemotePlaybackSnapshot): RemoteClientState {
    if (this.hostRole === 'guest' && transfer && mode === 'local') {
      throw new Error('Guest mode cannot pull playback onto this device')
    }
    if (mode === 'remote' && !this.isConnected()) throw new Error('Not connected to a host computer')
    this.controlMode = mode
    if (mode === 'remote') {
      this.explicitLocalStay = false
      if (transfer && handoffSnapshot) {
        this.hostPlayback = handoffSnapshot
      }
      this.ws?.sendJson({
        type: 'request_target',
        target: 'desktop',
        transfer,
        handoff: transfer ? handoffSnapshot : undefined
      })
    } else {
      this.explicitLocalStay = !transfer
      if (this.ws && transfer) {
        this.ws.sendJson({ type: 'request_target', target: 'phone', transfer: true })
      }
    }
    this.emitState()
    return this.state()
  }

  wantsLocalViz(): boolean {
    return this.hostWantsViz && this.controlMode === 'local'
  }

  setRemoteVizSub(enabled: boolean): void {
    this.remoteVizWanted = enabled
    if (this.ws && this.status === 'connected') {
      this.ws.sendJson({ type: 'viz_sub', enabled })
    }
  }

  pushVizFrame(bins: number[] | null, wave?: number[] | null): void {
    if (!this.ws || this.status !== 'connected' || !this.hostWantsViz || this.controlMode !== 'local') return
    const now = Date.now()
    if (now - this.lastVizSentAt < 30) return
    this.lastVizSentAt = now
    this.ws.sendJson({ type: 'viz_frame', bins, wave: wave ?? null })
  }

  sendCommand(command: RemoteCommand): void {
    if (this.ws && this.status === 'connected' && this.ws.sendJson({ type: 'desktop_command', command })) {
      return
    }
    if (this.activeHost && !this.intentionalClose) {
      this.pendingCommands.push(command)
      if (this.pendingCommands.length > 16) this.pendingCommands.shift()
      return
    }
    throw new Error('Not connected to a host computer')
  }

  sendMetaAction(action: RemoteMetaAction): void {
    if (this.hostRole === 'guest') return
    if (this.ws && this.status === 'connected') {
      this.ws.sendJson({ type: 'meta_action', action })
    }
  }

  pushLocalPlayback(snapshot: RemotePlaybackSnapshot): void {
    this.localAudioActive =
      snapshot.status === 'playing' || snapshot.status === 'loading' || snapshot.status === 'buffering'
    if (this.hostRole === 'guest') return
    if (!this.ws || this.status !== 'connected' || this.controlMode !== 'local') return
    this.ws.sendJson({ type: 'phone_state', state: snapshot })
  }

  private handleWsMessage(text: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    const type = msg.type
    if (type === 'command_rejected' && typeof msg.error === 'string') {
      this.error = msg.error
      this.deps.onError?.(msg.error)
      this.emitState()
      return
    }
    if (type === 'hello') {
      const prevTarget = this.hostActiveTarget
      if (msg.role === 'guest' || msg.role === 'owner') {
        this.hostRole = msg.role
        if (this.activeHost && this.activeHost.role !== msg.role) {
          this.activeHost = { ...this.activeHost, role: msg.role }
          this.persisted.pairedHosts = this.persisted.pairedHosts.map((h) =>
            h.serverId === this.activeHost?.serverId ? this.activeHost : h
          )
          void this.save()
        }
      }
      if (Array.isArray(msg.macs) && this.activeHost) {
        const macs = msg.macs.filter((m): m is string => typeof m === 'string')
        if (macs.length > 0) {
          const merged = [...new Set([...macs, ...(this.activeHost.macs ?? [])])]
          this.activeHost = { ...this.activeHost, macs: merged }
        }
      }
      if (typeof msg.serverName === 'string' && this.activeHost) {
        this.activeHost = { ...this.activeHost, serverName: msg.serverName }
      }
      if (typeof msg.activeTarget === 'string') this.hostActiveTarget = msg.activeTarget
      if (msg.desktopState && typeof msg.desktopState === 'object') this.hostPlayback = msg.desktopState as RemotePlaybackSnapshot
      if (msg.library && typeof msg.library === 'object') this.hostLibrary = msg.library as RemoteLibrarySnapshot
      if (msg.meta && typeof msg.meta === 'object') this.hostMeta = msg.meta as RemoteMetaSnapshot
      const target = this.hostActiveTarget
      const desktopPlaying =
        !!this.hostPlayback &&
        (this.hostPlayback.status === 'playing' || this.hostPlayback.status === 'loading' || this.hostPlayback.status === 'buffering')
      const hasRemoteQueue = !!this.hostPlayback && this.hostPlayback.queue.length > 0
      if (target === this.persisted.deviceId && this.hostRole !== 'guest') {
        this.controlMode = 'local'
      } else if (
        this.hostRole === 'guest' ||
        (this.controlMode === 'local' &&
          !this.localAudioActive &&
          !this.explicitLocalStay &&
          (prevTarget === this.persisted.deviceId || target !== 'desktop' || desktopPlaying || hasRemoteQueue))
      ) {
        this.controlMode = 'remote'
      }
      if (this.remoteVizWanted && this.controlMode === 'remote') {
        this.ws?.sendJson({ type: 'viz_sub', enabled: true })
      }
      if (this.pendingCommands.length > 0 && this.ws && this.status === 'connected') {
        const queued = this.pendingCommands.splice(0)
        for (const cmd of queued) {
          if (!this.ws.sendJson({ type: 'desktop_command', command: cmd })) break
        }
      }
      this.emitState()
      return
    }
    if (type === 'desktop_state' && msg.state && typeof msg.state === 'object') {
      this.hostPlayback = msg.state as RemotePlaybackSnapshot
      const desktopPlaying =
        this.hostPlayback.status === 'playing' || this.hostPlayback.status === 'loading' || this.hostPlayback.status === 'buffering'
      if (
        this.controlMode === 'local' &&
        !this.localAudioActive &&
        !this.explicitLocalStay &&
        this.hostActiveTarget !== this.persisted.deviceId &&
        desktopPlaying
      ) {
        this.controlMode = 'remote'
      }
      this.emitState()
      return
    }
    if (type === 'library' && msg.library && typeof msg.library === 'object') {
      this.hostLibrary = msg.library as RemoteLibrarySnapshot
      this.emitState()
      return
    }
    if (type === 'meta' && msg.meta && typeof msg.meta === 'object') {
      this.hostMeta = msg.meta as RemoteMetaSnapshot
      this.emitState()
      return
    }
    if (type === 'target_changed' && typeof msg.activeTarget === 'string') {
      this.hostActiveTarget = msg.activeTarget
      const handoff = msg.handoff && typeof msg.handoff === 'object' ? (msg.handoff as RemotePlaybackSnapshot) : null
      if (msg.activeTarget === this.persisted.deviceId) {
        this.controlMode = 'local'
      } else if (msg.activeTarget === 'desktop') {
        this.controlMode = 'remote'
      }
      this.emitState()
      this.deps.onTarget(msg.activeTarget, handoff)
      return
    }
    if (type === 'phone_command' && msg.command && typeof msg.command === 'object') {
      this.deps.onCommand(
        this.activeHost?.serverId ?? 'host',
        this.activeHost?.serverName ?? 'Host Desktop',
        msg.command as RemoteCommand
      )
      return
    }
    if (type === 'viz_sub') {
      this.hostWantsViz = msg.enabled === true
      this.deps.onVizSub?.(this.hostWantsViz)
      return
    }
    if (type === 'viz_frame' && this.controlMode === 'remote') {
      const bins = Array.isArray(msg.bins) ? (msg.bins as unknown[]).slice(0, 128).map((n) => (typeof n === 'number' ? n : 0)) : null
      const wave = Array.isArray(msg.wave) ? (msg.wave as unknown[]).slice(0, 512).map((n) => (typeof n === 'number' ? n : 0)) : null
      this.deps.onVizFrame?.(bins, wave)
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnect()
    const host = this.activeHost
    if (!host || this.intentionalClose || this.reconnectAttempts >= PEER_RECONNECT_MAX_ATTEMPTS) {
      this.attempt = 0
      this.reconnectAttempts = 0
      this.activeHost = null
      this.activeIp = null
      this.status = 'disconnected'
      this.controlMode = 'local'
      this.error = null
      this.emitState()
      return
    }
    this.reconnectAttempts += 1
    this.status = 'reconnecting'
    this.emitState()
    const wait = Math.min(1000 * Math.pow(1.5, this.attempt++), 4_000)
    this.reconnectTimer = setTimeout(() => {
      if (!this.intentionalClose && this.activeHost?.serverId === host.serverId) {
        void this.connectHost(host, undefined, {
          quiet: true,
          timeoutMs: PEER_QUIET_PROBE_TIMEOUT_MS,
          preserveOnFail: true
        }).catch(() => this.scheduleReconnect())
      }
    }, wait)
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  // ---- Host HTTP API Proxies ----

  private authBase(): { base: string; id: string; token: string } {
    if (!this.activeHost || !this.activeIp) throw new Error('Not connected to a host computer')
    return { base: `http://${this.activeIp}:${this.activeHost.port}`, id: this.persisted.deviceId, token: this.activeHost.token }
  }

  async importSession(): Promise<number> {
    const res = (await this.hostPost('/api/session-cookies', {})) as { cookies?: LinkCookie[] }
    const cookies = Array.isArray(res.cookies) ? res.cookies : []
    return this.deps.applyCookies(cookies)
  }

  async lookupLyrics(song: { title: string; artist: string; album?: string; duration?: number }): Promise<Lyrics | null> {
    const qs = new URLSearchParams({ title: song.title, artist: song.artist })
    if (song.album) qs.set('album', song.album)
    if (song.duration) qs.set('duration', String(song.duration))
    const res = (await this.hostGet(`/api/lyrics?${qs.toString()}`)) as { lyrics?: Lyrics | null }
    return res.lyrics ?? null
  }

  async shareLookup(url: string): Promise<SharedLinkInfo> {
    return (await this.hostPost('/api/share/lookup', { url })) as SharedLinkInfo
  }

  async ytProxy(method: string, args: unknown[]): Promise<unknown> {
    switch (method) {
      case 'home': {
        const qs = typeof args[0] === 'string' && args[0] ? `?params=${encodeURIComponent(args[0])}` : ''
        return this.hostGet(`/api/yt/home${qs}`)
      }
      case 'search': {
        const qs = new URLSearchParams({ q: String(args[0] ?? '') })
        if (typeof args[1] === 'string' && args[1]) qs.set('filter', args[1] as SearchFilter)
        return this.hostGet(`/api/yt/search?${qs.toString()}`)
      }
      case 'suggest':
        return this.hostGet(`/api/yt/suggest?input=${encodeURIComponent(String(args[0] ?? ''))}`)
      case 'libraryPlaylists':
        return this.hostGet('/api/yt/playlists')
      case 'history':
        return this.hostGet('/api/yt/history')
      case 'playlist':
        return this.hostGet(`/api/yt/playlist/${encodeURIComponent(String(args[0] ?? ''))}`)
      case 'album':
        return this.hostGet(`/api/yt/album/${encodeURIComponent(String(args[0] ?? ''))}`)
      case 'artist':
        return this.hostGet(`/api/yt/artist/${encodeURIComponent(String(args[0] ?? ''))}`)
      case 'radio':
        return this.hostGet(`/api/yt/radio/${encodeURIComponent(String(args[0] ?? ''))}`)
      case 'track':
        return this.hostGet(`/api/yt/track/${encodeURIComponent(String(args[0] ?? ''))}`)
      case 'like':
        return this.hostPost('/api/yt/like', { videoId: String(args[0] ?? ''), liked: args[1] === true })
      case 'dislike':
        return this.hostPost('/api/yt/dislike', { videoId: String(args[0] ?? '') })
      case 'playlistAdd':
        return this.hostPost('/api/yt/playlist/add', { id: String(args[0] ?? ''), videoIds: args[1] })
      case 'playlistRemove':
        return this.hostPost('/api/yt/playlist/remove', { id: String(args[0] ?? ''), items: args[1] as PlaylistEntryRef[] })
      case 'playlistMove':
        return this.hostPost('/api/yt/playlist/move', { id: String(args[0] ?? ''), moves: args[1] as PlaylistMove[] })
      case 'playlistCreate': {
        const res = (await this.hostPost('/api/yt/playlist/create', {
          title: String(args[0] ?? ''),
          description: String(args[1] ?? ''),
          privacy: (args[2] ?? 'PRIVATE') as Privacy,
          videoIds: args[3]
        })) as { id?: string }
        return res.id ?? ''
      }
      case 'playlistEdit':
        return this.hostPost('/api/yt/playlist/edit', { id: String(args[0] ?? ''), ...(args[1] as object) })
      case 'playlistDelete':
        return this.hostPost('/api/yt/playlist/delete', { id: String(args[0] ?? '') })
      case 'removeFromLibrary':
        return this.hostPost('/api/yt/library/remove', { id: String(args[0] ?? '') })
      case 'account':
        return this.hostLibrary?.account ?? { signedIn: true, premium: true, name: this.activeHost?.serverName }
      case 'isSong':
        return true
      default:
        throw new Error('Unsupported proxied YouTube request: ' + method)
    }
  }

  private async probeFirst(
    hosts: string[],
    port: number,
    expectedServerId?: string,
    timeoutMs = 3500
  ): Promise<{ ip: string; port: number; nonce: string; serverId: string; serverName: string; macs?: string[] }> {
    let lastErr: Error | null = null
    for (const ip of hosts) {
      try {
        const res = await fetch(`http://${ip}:${port}/api/ping`, { signal: AbortSignal.timeout(timeoutMs) })
        const body = (await res.json()) as {
          app?: string
          nonce?: string
          serverId?: string
          serverName?: string
          port?: number
          macs?: unknown
        }
        if (res.ok && body.app === 'modern-music' && typeof body.nonce === 'string' && typeof body.serverId === 'string') {
          if (expectedServerId && body.serverId !== expectedServerId) continue
          const macs = Array.isArray(body.macs)
            ? body.macs.filter((m): m is string => typeof m === 'string')
            : undefined
          return {
            ip,
            port: typeof body.port === 'number' && body.port > 0 ? body.port : port,
            nonce: body.nonce,
            serverId: body.serverId,
            serverName: typeof body.serverName === 'string' ? body.serverName : 'Modern Music Desktop',
            macs
          }
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err))
      }
    }
    throw lastErr ?? new Error(`Could not reach Modern Music on port ${port}`)
  }

  private async hostGet(path: string): Promise<unknown> {
    const { base, id, token } = this.authBase()
    const res = await fetch(`${base}${path}`, {
      signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}`, 'x-device-id': id }
    })
    const body = (await res.json()) as { error?: string }
    if (!res.ok) throw new Error(body.error || `Host returned HTTP ${res.status}`)
    return body
  }

  private async hostPost(path: string, payload: unknown): Promise<unknown> {
    const { base, id, token } = this.authBase()
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      signal: AbortSignal.timeout(20_000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-device-id': id
      },
      body: JSON.stringify(payload)
    })
    const body = (await res.json()) as { error?: string }
    if (!res.ok) throw new Error(body.error || `Host returned HTTP ${res.status}`)
    return body
  }

  private async postJson(url: string, payload: unknown): Promise<Record<string, unknown>> {
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const body = (await res.json()) as Record<string, unknown>
    if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`)
    return body
  }
}
