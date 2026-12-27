// Lightweight RFC 6762 / 6763 mDNS (DNS-SD) responder over UDP 224.0.0.251:5353.
// Lets the Android companion app discover Modern Music automatically on Wi-Fi without
// pulling native Bonjour addons into the Electron package.

import dgram, { type Socket } from 'dgram'
import { networkInterfaces } from 'os'
import type { DiscoveredHost } from '../shared/types'

const MDNS_ADDR = '224.0.0.251'
const MDNS_PORT = 5353
export const SERVICE_TYPE = '_modernmusic._tcp.local'
const DNSSD_META = '_services._dns-sd._udp.local'

const TYPE_A = 1
const TYPE_PTR = 12
const TYPE_TXT = 16
const TYPE_SRV = 33
const TYPE_ANY = 255
const CLASS_IN = 1
const CLASS_FLUSH = 0x8001

export interface LanAddress {
  name: string
  address: string
  netmask?: string
}

/** Local IPv4 addresses ranked so real Wi-Fi/Ethernet LAN adapters come before VPN/VM adapters. */
export function localAddresses(): LanAddress[] {
  const found = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
      .map((a) => ({ name, address: a.address, netmask: a.netmask }))
  )
  const rank = (n: LanAddress): number => {
    if (/vethernet|virtual|vmware|vbox|docker|wsl|hyper-v|br-|loopback/i.test(n.name)) return 3
    if (/tailscale|wireguard|tun|tap|vpn|zerotier/i.test(n.name)) return 2
    if (n.address.startsWith('192.168.') || n.address.startsWith('10.')) return 0
    return 1
  }
  return found.sort((a, b) => rank(a) - rank(b))
}

/** Unique physical NIC MAC addresses on non-virtual adapters for Wake-on-LAN advertisement. */
export function localMacAddresses(): string[] {
  const seen = new Set<string>()
  const ranked: Array<{ mac: string; virtual: boolean }> = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    const isVirtual = /vethernet|virtual|vmware|vbox|docker|wsl|hyper-v|br-|loopback|tailscale|wireguard|tun|tap|zerotier/i.test(name)
    for (const a of list ?? []) {
      if (a.internal || !a.mac) continue
      const norm = a.mac.trim().toLowerCase()
      if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(norm) || norm === '00:00:00:00:00:00') continue
      if (seen.has(norm)) continue
      seen.add(norm)
      ranked.push({ mac: norm, virtual: isVirtual })
    }
  }
  return ranked.sort((a, b) => Number(a.virtual) - Number(b.virtual)).map((r) => r.mac)
}

/** Builds a 102-byte IEEE 802.3 Wake-on-LAN magic packet for a MAC address. */
export function buildMagicPacket(mac: string): Buffer | null {
  const hex = mac.replace(/[:\-.]/g, '').toLowerCase()
  if (!/^[0-9a-f]{12}$/.test(hex) || hex === '000000000000') return null
  const bytes = Buffer.from(hex, 'hex')
  const packet = Buffer.alloc(6 + 16 * 6, 0xff)
  for (let i = 0; i < 16; i++) {
    bytes.copy(packet, 6 + i * 6)
  }
  return packet
}

function subnetBroadcast(ip: string, netmask?: string): string | null {
  if (!netmask) return null
  const pIp = ip.split('.').map(Number)
  const pMask = netmask.split('.').map(Number)
  if (pIp.length !== 4 || pMask.length !== 4) return null
  if ([...pIp, ...pMask].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  const out = pIp.map((oct, i) => (oct | (~pMask[i] & 0xff)) & 0xff)
  const bcast = out.join('.')
  return bcast === '255.255.255.255' ? null : bcast
}

/** Sends Wake-on-LAN UDP magic packets on ports 9 and 7 to global and subnet broadcasts. */
export async function sendWakeOnLan(macs: string[]): Promise<number> {
  const packets = [...new Set(macs.map((m) => m.trim().toLowerCase()))]
    .map((m) => buildMagicPacket(m))
    .filter((p): p is Buffer => p !== null)
  if (packets.length === 0) return 0

  const targets = new Set<string>(['255.255.255.255'])
  for (const lan of localAddresses()) {
    const sub = subnetBroadcast(lan.address, lan.netmask)
    if (sub) targets.add(sub)
  }

  const sock = dgram.createSocket('udp4')
  await new Promise<void>((resolve, reject) => {
    sock.once('error', reject)
    sock.bind(0, () => {
      try {
        sock.setBroadcast(true)
      } catch {
        /* ignore */
      }
      resolve()
    })
  })

  try {
    const sends: Promise<void>[] = []
    for (const pkt of packets) {
      for (const addr of targets) {
        for (const port of [9, 7]) {
          sends.push(
            new Promise<void>((res) => {
              sock.send(pkt, port, addr, () => res())
            })
          )
        }
      }
    }
    await Promise.all(sends)
    return packets.length
  } finally {
    try {
      sock.close()
    } catch {
      /* ignore */
    }
  }
}

export function encodeDnsName(name: string): Buffer {
  const clean = name.replace(/\.+$/, '')
  if (!clean) return Buffer.from([0])
  const labels = clean.split('.').map((part) => {
    const raw = Buffer.from(part, 'utf8')
    return raw.length > 63 ? raw.subarray(0, 63) : raw
  })
  const parts: Buffer[] = []
  for (const label of labels) {
    parts.push(Buffer.from([label.length]), label)
  }
  parts.push(Buffer.from([0]))
  return Buffer.concat(parts)
}

export function readDnsName(buf: Buffer, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = []
  let offset = startOffset
  let jumped = false
  let endOffset = startOffset
  let hops = 0

  while (offset < buf.length && hops < 64) {
    hops++
    const len = buf[offset]
    if (len === 0) {
      if (!jumped) endOffset = offset + 1
      return { name: labels.join('.'), nextOffset: endOffset }
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1]
      if (!jumped) endOffset = offset + 2
      jumped = true
      offset = ptr
      continue
    }
    if (len > 63 || offset + 1 + len > buf.length) return null
    labels.push(buf.subarray(offset + 1, offset + 1 + len).toString('utf8'))
    offset += 1 + len
  }
  return null
}

export interface DnsQuestion {
  name: string
  qtype: number
  qclass: number
}

export function parseQuestions(packet: Buffer): DnsQuestion[] {
  if (packet.length < 12) return []
  const flags = packet.readUInt16BE(2)
  // Ignore responses (QR=1)
  if ((flags & 0x8000) !== 0) return []
  const qdCount = packet.readUInt16BE(4)
  const out: DnsQuestion[] = []
  let offset = 12
  for (let i = 0; i < qdCount && offset < packet.length; i++) {
    const res = readDnsName(packet, offset)
    if (!res || res.nextOffset + 4 > packet.length) break
    const qtype = packet.readUInt16BE(res.nextOffset)
    const qclass = packet.readUInt16BE(res.nextOffset + 2) & 0x7fff
    out.push({ name: res.name.toLowerCase(), qtype, qclass })
    offset = res.nextOffset + 4
  }
  return out
}

function rr(name: string, type: number, klass: number, ttl: number, rdata: Buffer): Buffer {
  const nameBuf = encodeDnsName(name)
  const head = Buffer.allocUnsafe(10)
  head.writeUInt16BE(type, 0)
  head.writeUInt16BE(klass, 2)
  head.writeUInt32BE(ttl, 4)
  head.writeUInt16BE(rdata.length, 8)
  return Buffer.concat([nameBuf, head, rdata])
}

function txtRdata(entries: string[]): Buffer {
  const parts = entries.map((e) => {
    const b = Buffer.from(e, 'utf8')
    const clipped = b.length > 255 ? b.subarray(0, 255) : b
    return Buffer.concat([Buffer.from([clipped.length]), clipped])
  })
  return Buffer.concat(parts)
}

function srvRdata(port: number, targetHost: string): Buffer {
  const head = Buffer.allocUnsafe(6)
  head.writeUInt16BE(0, 0) // priority
  head.writeUInt16BE(0, 2) // weight
  head.writeUInt16BE(port, 4)
  return Buffer.concat([head, encodeDnsName(targetHost)])
}

function ipv4Rdata(ip: string): Buffer | null {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return Buffer.from(parts)
}

export function buildMdnsResponse(opts: {
  instanceName: string
  hostName: string
  port: number
  ip: string
  txt: string[]
  ttl: number
  includeMetaPtr?: boolean
}): Buffer | null {
  const aData = ipv4Rdata(opts.ip)
  if (!aData) return null
  const instanceFqdn = `${opts.instanceName}.${SERVICE_TYPE}`
  const hostFqdn = `${opts.hostName}.local`
  const answers: Buffer[] = []
  if (opts.includeMetaPtr) {
    answers.push(rr(DNSSD_META, TYPE_PTR, CLASS_IN, opts.ttl, encodeDnsName(SERVICE_TYPE)))
  }
  answers.push(
    rr(SERVICE_TYPE, TYPE_PTR, CLASS_IN, opts.ttl, encodeDnsName(instanceFqdn)),
    rr(instanceFqdn, TYPE_SRV, CLASS_FLUSH, opts.ttl, srvRdata(opts.port, hostFqdn)),
    rr(instanceFqdn, TYPE_TXT, CLASS_FLUSH, opts.ttl, txtRdata(opts.txt)),
    rr(hostFqdn, TYPE_A, CLASS_FLUSH, opts.ttl, aData)
  )
  const header = Buffer.alloc(12)
  header.writeUInt16BE(0x8400, 2) // standard query response, authoritative
  header.writeUInt16BE(answers.length, 6)
  return Buffer.concat([header, ...answers])
}

export interface MdnsOptions {
  serverId: string
  serverName: string
  port: number
}

export class MdnsAdvertiser {
  private socket: Socket | null = null
  private timers: NodeJS.Timeout[] = []
  private periodic: NodeJS.Timeout | null = null
  private readonly joinedAddrs = new Set<string>()
  private stopped = false

  constructor(private readonly options: MdnsOptions) {}

  private instanceName(): string {
    const clean = this.options.serverName.replace(/[^a-zA-Z0-9 _()-]/g, '').trim() || 'Modern Music'
    return `${clean} (${this.options.serverId.slice(0, 4)})`.slice(0, 60)
  }

  private hostName(): string {
    return `modernmusic-${this.options.serverId.slice(0, 8).toLowerCase()}`
  }

  private txt(): string[] {
    return [`v=2`, `id=${this.options.serverId}`, `name=${this.options.serverName.slice(0, 80)}`, `port=${this.options.port}`]
  }

  start(): void {
    this.stopped = false
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      this.socket = sock

      sock.on('error', () => {
        /* mDNS is best-effort; QR/manual pairing remains available */
      })

      sock.on('message', (msg, rinfo) => {
        if (this.stopped) return
        const qs = parseQuestions(msg)
        if (qs.length === 0) return
        const instanceFqdn = `${this.instanceName()}.${SERVICE_TYPE}`.toLowerCase()
        const hostFqdn = `${this.hostName()}.local`.toLowerCase()
        const wantsService = qs.some(
          (q) =>
            (q.name === SERVICE_TYPE && (q.qtype === TYPE_PTR || q.qtype === TYPE_ANY)) ||
            (q.name === DNSSD_META && (q.qtype === TYPE_PTR || q.qtype === TYPE_ANY)) ||
            (q.name === instanceFqdn && (q.qtype === TYPE_SRV || q.qtype === TYPE_TXT || q.qtype === TYPE_ANY)) ||
            (q.name === hostFqdn && (q.qtype === TYPE_A || q.qtype === TYPE_ANY))
        )
        if (!wantsService) return
        const ip = this.pickBestIpFor(rinfo.address)
        if (!ip) return
        const packet = buildMdnsResponse({
          instanceName: this.instanceName(),
          hostName: this.hostName(),
          port: this.options.port,
          ip,
          txt: this.txt(),
          ttl: 120,
          includeMetaPtr: qs.some((q) => q.name === DNSSD_META)
        })
        if (packet) sock.send(packet, MDNS_PORT, MDNS_ADDR, () => undefined)
      })

      sock.bind(MDNS_PORT, () => {
        if (this.stopped) return
        this.refreshMemberships()
        try {
          sock.setMulticastTTL(255)
          sock.setMulticastLoopback(true)
        } catch {
          /* ignore */
        }
        this.announce(120)
        for (const delay of [1000, 3000, 7000]) {
          this.timers.push(setTimeout(() => !this.stopped && this.announce(120), delay))
        }
        this.periodic = setInterval(() => !this.stopped && this.announce(120), 30_000)
      })
    } catch {
      /* mDNS unavailable */
    }
  }

  private refreshMemberships(): void {
    const sock = this.socket
    if (!sock || this.stopped) return
    const current = localAddresses()
    const currentSet = new Set(current.map((c) => c.address))
    for (const addr of [...this.joinedAddrs]) {
      if (!currentSet.has(addr)) this.joinedAddrs.delete(addr)
    }
    for (const lan of current) {
      if (this.joinedAddrs.has(lan.address)) continue
      try {
        sock.addMembership(MDNS_ADDR, lan.address)
        this.joinedAddrs.add(lan.address)
      } catch {
        /* interface may not support multicast */
      }
    }
  }

  stop(): void {
    this.stopped = true
    this.joinedAddrs.clear()
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
    if (this.periodic) {
      clearInterval(this.periodic)
      this.periodic = null
    }
    if (this.socket) {
      this.announce(0)
      try {
        this.socket.close()
      } catch {
        /* ignore */
      }
      this.socket = null
    }
  }

  private pickBestIpFor(remoteIp: string): string | undefined {
    const addrs = localAddresses()
    if (addrs.length === 0) return undefined
    const prefix = remoteIp.split('.').slice(0, 3).join('.')
    return addrs.find((a) => a.address.startsWith(prefix + '.'))?.address ?? addrs[0].address
  }

  private announce(ttl: number): void {
    const sock = this.socket
    if (!sock) return
    if (ttl > 0) this.refreshMemberships()
    for (const lan of localAddresses().slice(0, 3)) {
      const packet = buildMdnsResponse({
        instanceName: this.instanceName(),
        hostName: this.hostName(),
        port: this.options.port,
        ip: lan.address,
        txt: this.txt(),
        ttl,
        includeMetaPtr: true
      })
      if (!packet) continue
      try {
        sock.setMulticastInterface(lan.address)
      } catch {
        /* ignore */
      }
      try {
        sock.send(packet, MDNS_PORT, MDNS_ADDR, () => undefined)
      } catch {
        /* ignore */
      }
    }
  }
}

export interface MdnsParsedRecord {
  serviceName: string
  serverId?: string
  displayName: string
  host: string
  port: number
  ttl: number
}

export function buildMdnsQuery(): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(1, 4) // QDCOUNT = 1
  const qname = encodeDnsName(SERVICE_TYPE)
  const tail = Buffer.allocUnsafe(4)
  tail.writeUInt16BE(TYPE_PTR, 0)
  tail.writeUInt16BE(CLASS_IN, 2)
  return Buffer.concat([header, qname, tail])
}

export function parseMdnsResponse(packet: Buffer, fallbackHost?: string): MdnsParsedRecord | null {
  if (packet.length < 12) return null
  const flags = packet.readUInt16BE(2)
  if ((flags & 0x8000) === 0) return null // require QR=1 response
  const qdCount = packet.readUInt16BE(4)
  const anCount = packet.readUInt16BE(6)
  const nsCount = packet.readUInt16BE(8)
  const arCount = packet.readUInt16BE(10)

  let offset = 12
  for (let i = 0; i < qdCount && offset < packet.length; i++) {
    const q = readDnsName(packet, offset)
    if (!q || q.nextOffset + 4 > packet.length) return null
    offset = q.nextOffset + 4
  }

  let serviceInstance: string | null = null
  let srvTarget: string | null = null
  let port = 0
  let ttl = 120
  const txtMap = new Map<string, string>()
  const ips = new Map<string, string>()

  const totalRr = anCount + nsCount + arCount
  for (let i = 0; i < totalRr && offset < packet.length; i++) {
    const rrName = readDnsName(packet, offset)
    if (!rrName || rrName.nextOffset + 10 > packet.length) break
    const type = packet.readUInt16BE(rrName.nextOffset)
    const rrTtl = packet.readUInt32BE(rrName.nextOffset + 4)
    const rdLen = packet.readUInt16BE(rrName.nextOffset + 8)
    const rdStart = rrName.nextOffset + 10
    const rdEnd = rdStart + rdLen
    if (rdEnd > packet.length) break

    const owner = rrName.name.toLowerCase()
    if (type === TYPE_PTR && owner === SERVICE_TYPE) {
      const target = readDnsName(packet, rdStart)
      if (target) {
        serviceInstance = target.name
        ttl = rrTtl
      }
    } else if (type === TYPE_SRV && rdLen >= 6) {
      const srvPort = packet.readUInt16BE(rdStart + 4)
      const target = readDnsName(packet, rdStart + 6)
      if (srvPort > 0 && target) {
        if (!serviceInstance || owner === serviceInstance.toLowerCase()) {
          if (!serviceInstance) serviceInstance = rrName.name
          port = srvPort
          srvTarget = target.name.toLowerCase()
          ttl = Math.min(ttl, rrTtl)
        }
      }
    } else if (type === TYPE_TXT && (!serviceInstance || owner === serviceInstance.toLowerCase())) {
      let pos = rdStart
      while (pos < rdEnd) {
        const l = packet[pos++]
        if (pos + l > rdEnd) break
        const str = packet.subarray(pos, pos + l).toString('utf8')
        pos += l
        const eq = str.indexOf('=')
        if (eq > 0) txtMap.set(str.slice(0, eq), str.slice(eq + 1))
      }
    } else if (type === TYPE_A && rdLen === 4) {
      ips.set(owner, `${packet[rdStart]}.${packet[rdStart + 1]}.${packet[rdStart + 2]}.${packet[rdStart + 3]}`)
    }
    offset = rdEnd
  }

  if (!serviceInstance) return null
  const portVal = port || Number(txtMap.get('port')) || 0
  if (portVal <= 0) return null
  const hostIp = (srvTarget ? ips.get(srvTarget) : undefined) ?? ips.values().next().value ?? fallbackHost
  if (!hostIp) return null

  const shortService = serviceInstance.replace(new RegExp(`\\.${SERVICE_TYPE}$`, 'i'), '')
  return {
    serviceName: shortService,
    serverId: txtMap.get('id') || undefined,
    displayName: txtMap.get('name') || shortService,
    host: hostIp,
    port: portVal,
    ttl
  }
}

export class MdnsBrowser {
  private socket: Socket | null = null
  private queryTimer: NodeJS.Timeout | null = null
  private readonly peers = new Map<string, DiscoveredHost & { expiresAt: number }>()
  private readonly joinedAddrs = new Set<string>()
  private stopped = false

  constructor(
    private readonly getOwnServerId: () => string | null,
    private readonly onChange: (hosts: DiscoveredHost[]) => void
  ) {}

  start(): void {
    if (this.socket) return
    this.stopped = false
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      this.socket = sock
      sock.on('error', () => undefined)
      sock.on('message', (msg, rinfo) => {
        if (this.stopped) return
        const rec = parseMdnsResponse(msg, rinfo.address)
        if (!rec) return
        const ownId = this.getOwnServerId()
        if (ownId && rec.serverId === ownId) return
        const key = rec.serverId ?? `${rec.host}:${rec.port}`
        if (rec.ttl === 0) {
          if (this.peers.delete(key)) this.emit()
          return
        }
        this.peers.set(key, {
          serviceName: rec.serviceName,
          serverId: rec.serverId,
          displayName: rec.displayName,
          host: rec.host,
          port: rec.port,
          expiresAt: Date.now() + Math.max(rec.ttl, 60) * 1000
        })
        this.emit()
      })
      sock.bind(MDNS_PORT, () => {
        if (this.stopped) return
        this.refreshMemberships()
        this.query()
        this.queryTimer = setInterval(() => {
          this.prune()
          this.query()
        }, 12_000)
      })
    } catch {
      /* mDNS browse best-effort */
    }
  }

  private refreshMemberships(): void {
    const sock = this.socket
    if (!sock || this.stopped) return
    const current = localAddresses()
    const currentSet = new Set(current.map((c) => c.address))
    for (const addr of [...this.joinedAddrs]) {
      if (!currentSet.has(addr)) this.joinedAddrs.delete(addr)
    }
    for (const lan of current) {
      if (this.joinedAddrs.has(lan.address)) continue
      try {
        sock.addMembership(MDNS_ADDR, lan.address)
        this.joinedAddrs.add(lan.address)
      } catch {
        /* ignore */
      }
    }
  }

  query(): void {
    const sock = this.socket
    if (!sock || this.stopped) return
    this.refreshMemberships()
    const q = buildMdnsQuery()
    for (const lan of localAddresses().slice(0, 3)) {
      try {
        sock.setMulticastInterface(lan.address)
      } catch {
        /* ignore */
      }
      try {
        sock.send(q, MDNS_PORT, MDNS_ADDR, () => undefined)
      } catch {
        /* ignore */
      }
    }
  }

  snapshot(): DiscoveredHost[] {
    this.prune()
    return [...this.peers.values()].map(({ expiresAt: _drop, ...rest }) => rest)
  }

  private prune(): void {
    const now = Date.now()
    let removed = false
    for (const [k, v] of this.peers) {
      if (v.expiresAt <= now) {
        this.peers.delete(k)
        removed = true
      }
    }
    if (removed) this.emit()
  }

  private emit(): void {
    this.onChange(this.snapshot())
  }

  stop(): void {
    this.stopped = true
    this.joinedAddrs.clear()
    if (this.queryTimer) {
      clearInterval(this.queryTimer)
      this.queryTimer = null
    }
    if (this.socket) {
      try {
        this.socket.close()
      } catch {
        /* ignore */
      }
      this.socket = null
    }
    this.peers.clear()
  }
}
