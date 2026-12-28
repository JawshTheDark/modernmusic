import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { connect as tcpConnect, createServer } from 'node:net'
import { test } from 'node:test'
import { buildMagicPacket, buildMdnsResponse, encodeDnsName, localMacAddresses, parseMdnsResponse, parseQuestions, readDnsName, SERVICE_TYPE } from './mdns'
import { RemoteServer } from './remote'
import { parseRemotePairUri, PEER_RECONNECT_MAX_ATTEMPTS, RemotePeerClient } from './remoteClient'
import type { RemoteCommand, RemoteMetaAction, RemotePlaybackSnapshot, YtApi } from '../shared/types'

const hmac = (code: string, message: string): string =>
  createHmac('sha256', code).update(message).digest('base64url')

/** Tiny test WebSocket client over raw TCP so tests have zero external deps. */
async function openTestWs(port: number, deviceId: string, token: string): Promise<{
  nextJson: () => Promise<Record<string, unknown>>
  sendJson: (payload: unknown) => void
  close: () => void
}> {
  return new Promise((resolve, reject) => {
    const key = randomBytes(16).toString('base64')
    const socket = tcpConnect(port, '127.0.0.1')
    let buf = Buffer.alloc(0)
    let upgraded = false
    const messages: Record<string, unknown>[] = []
    const waiters: Array<(msg: Record<string, unknown>) => void> = []

    const pushMsg = (raw: string): void => {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const w = waiters.shift()
      if (w) w(parsed)
      else messages.push(parsed)
    }

    const drainFrames = (): void => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f
        let len = buf[1] & 0x7f
        let offset = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buf.length < 10) return
          len = Number(buf.readBigUInt64BE(2))
          offset = 10
        }
        if (buf.length < offset + len) return
        const payload = buf.subarray(offset, offset + len)
        buf = buf.subarray(offset + len)
        if (opcode === 0x1) pushMsg(payload.toString('utf8'))
      }
    }

    socket.on('error', reject)
    socket.on('connect', () => {
      socket.write(
        [
          `GET /ws?deviceId=${encodeURIComponent(deviceId)}&token=${encodeURIComponent(token)} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n'
        ].join('\r\n')
      )
    })

    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (!upgraded) {
        const sep = buf.indexOf('\r\n\r\n')
        if (sep < 0) return
        const head = buf.subarray(0, sep).toString('utf8')
        buf = buf.subarray(sep + 4)
        if (!head.startsWith('HTTP/1.1 101')) {
          reject(new Error(`Upgrade failed: ${head.split('\r\n')[0]}`))
          socket.destroy()
          return
        }
        upgraded = true
        drainFrames()
        resolve({
          nextJson: () => {
            const ready = messages.shift()
            if (ready) return Promise.resolve(ready)
            return new Promise((res) => waiters.push(res))
          },
          sendJson: (payload: unknown) => {
            const data = Buffer.from(JSON.stringify(payload), 'utf8')
            const mask = randomBytes(4)
            const masked = Buffer.allocUnsafe(data.length)
            for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3]
            let header: Buffer
            if (data.length < 126) {
              header = Buffer.allocUnsafe(2)
              header[0] = 0x81
              header[1] = 0x80 | data.length
            } else {
              header = Buffer.allocUnsafe(4)
              header[0] = 0x81
              header[1] = 0x80 | 126
              header.writeUInt16BE(data.length, 2)
            }
            socket.write(Buffer.concat([header, mask, masked]))
          },
          close: () => socket.destroy()
        })
      } else {
        drainFrames()
      }
    })
  })
}

test('mDNS packet encodes and parses DNS-SD query/response cleanly', () => {
  const encoded = encodeDnsName(SERVICE_TYPE)
  const decoded = readDnsName(encoded, 0)
  assert.equal(decoded?.name, SERVICE_TYPE)

  const response = buildMdnsResponse({
    instanceName: 'MyPC (abcd)',
    hostName: 'modernmusic-abcd1234',
    port: 8810,
    ip: '192.168.1.42',
    txt: ['v=2', 'id=abcd1234', 'name=MyPC', 'port=8810'],
    ttl: 120,
    includeMetaPtr: true
  })
  assert.ok(response && response.length > 40)

  // Construct a standard PTR query for _modernmusic._tcp.local
  const header = Buffer.alloc(12)
  header.writeUInt16BE(1, 4) // 1 question
  const qname = encodeDnsName(SERVICE_TYPE)
  const qtail = Buffer.alloc(4)
  qtail.writeUInt16BE(12, 0) // PTR
  qtail.writeUInt16BE(1, 2) // IN
  const qs = parseQuestions(Buffer.concat([header, qname, qtail]))
  assert.equal(qs.length, 1)
  assert.equal(qs[0].name, SERVICE_TYPE)
  assert.equal(qs[0].qtype, 12)

  const parsed = parseMdnsResponse(response)
  assert.equal(parsed?.serverId, 'abcd1234')
  assert.equal(parsed?.displayName, 'MyPC')
  assert.equal(parsed?.host, '192.168.1.42')
  assert.equal(parsed?.port, 8810)
})

test('RemoteServer handles pairing, REST proxy, and two-way WebSocket control', async () => {
  let stored: unknown = {
    enabled: true,
    serverId: 'testserver01',
    code: '654321',
    allowSessionSync: true,
    devices: []
  }

  const receivedCommands: RemoteCommand[] = []
  const receivedTargets: Array<{ target: string; handoff?: boolean }> = []
  const receivedPhoneStates: RemotePlaybackSnapshot[] = []

  const mockYt = {
    search: async (q: string) => ({
      tracks: [{ videoId: 'dQw4w9WgXcQ', title: `Hit for ${q}`, artists: [{ name: 'Artist' }] }],
      videos: [],
      albums: [],
      artists: [],
      playlists: []
    })
  } as unknown as YtApi

  const remote = new RemoteServer({
    storage: {
      read: async () => stored,
      write: async (data) => {
        stored = data
      }
    },
    getYt: () => mockYt,
    getCookies: async () => [{ name: 'SAPISID', value: 'cookie-val', domain: '.youtube.com' }],
    lookupLyrics: async () => ({ plain: 'La la la' }),
    lookupShare: async () => ({ host: 'open.spotify.com', path: '/track/1' }),
    onInfo: () => undefined,
    onCommand: (_id, _name, cmd) => receivedCommands.push(cmd),
    onTarget: (target, _name, handoff) => receivedTargets.push({ target, handoff }),
    onPhonePlayback: (_id, state) => receivedPhoneStates.push(state),
    onSyncPrompt: () => undefined
  })

  await remote.init()
  const info = remote.info()
  assert.ok(info.port >= 8810)
  const base = `http://127.0.0.1:${info.port}`

  try {
    // 1. Ping & prove pairing PIN
    const ping = (await fetch(`${base}/api/ping`).then((r) => r.json())) as { app: string; nonce: string }
    assert.equal(ping.app, 'modern-music')

    const cnonce = 'client-nonce-1'
    const prove = (await fetch(`${base}/api/pair/prove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce: ping.nonce, cnonce })
    }).then((r) => r.json())) as { smac: string }
    assert.equal(prove.smac, hmac('654321', `${ping.nonce}.${cnonce}`))

    // Wrong PIN should be rejected
    const badConfirm = await fetch(`${base}/api/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: ping.nonce,
        cnonce,
        cmac: hmac('000000', `${cnonce}.${ping.nonce}`),
        deviceId: 'phone-1',
        deviceName: 'Pixel 10a',
        platform: 'android'
      })
    })
    assert.equal(badConfirm.status, 401)

    // Correct PIN pairs device and issues bearer token
    const goodConfirm = (await fetch(`${base}/api/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: ping.nonce,
        cnonce,
        cmac: hmac('654321', `${cnonce}.${ping.nonce}`),
        deviceId: 'phone-1',
        deviceName: 'Pixel 10a',
        platform: 'android'
      })
    }).then((r) => r.json())) as { ok: boolean; token: string }
    assert.equal(goodConfirm.ok, true)
    assert.ok(goodConfirm.token.length > 20)

    // 2. Unauthenticated REST rejected, authenticated REST works
    const unauth = await fetch(`${base}/api/yt/search?q=synthwave`)
    assert.equal(unauth.status, 401)

    const search = (await fetch(`${base}/api/yt/search?q=synthwave`, {
      headers: { Authorization: `Bearer ${goodConfirm.token}`, 'X-Device-Id': 'phone-1' }
    }).then((r) => r.json())) as { tracks: Array<{ title: string }> }
    assert.equal(search.tracks[0].title, 'Hit for synthwave')

    const cookiesRes = (await fetch(`${base}/api/session-cookies`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${goodConfirm.token}`, 'X-Device-Id': 'phone-1' }
    }).then((r) => r.json())) as { ok: boolean; cookies: Array<{ name: string }> }
    assert.equal(cookiesRes.ok, true)
    assert.equal(cookiesRes.cookies[0].name, 'SAPISID')

    // 3. WebSocket two-way remote control & playback handoff
    const ws = await openTestWs(info.port, 'phone-1', goodConfirm.token)
    const hello = await ws.nextJson()
    assert.equal(hello.type, 'hello')
    assert.equal(hello.activeTarget, 'desktop')

    // Phone controls Desktop
    ws.sendJson({ type: 'desktop_command', command: { type: 'seek', time: 42 } })
    await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual(receivedCommands[0], { type: 'seek', time: 42 })

    // Desktop switches output to Phone (with handoff snapshot)
    const handoff: RemotePlaybackSnapshot = {
      status: 'playing',
      queue: [{ uid: 'q1', track: { videoId: 'dQw4w9WgXcQ', title: 'Track 1', artists: [{ name: 'Artist' }] } }],
      index: 0,
      time: 12,
      duration: 180,
      loaded: 0.5,
      volume: 80,
      muted: false,
      shuffle: false,
      repeat: 'off',
      autoplay: true,
      rate: 1,
      ad: false,
      sleepUntil: null,
      sleepTrackEnd: false,
      updatedAt: Date.now()
    }
    remote.selectTarget('phone-1', handoff)
    const targetMsg = await ws.nextJson()
    assert.equal(targetMsg.type, 'target_changed')
    assert.equal(targetMsg.activeTarget, 'phone-1')
    assert.equal((targetMsg.handoff as RemotePlaybackSnapshot).time, 12)

    // Desktop sends playback command to Phone
    remote.sendCommandToDevice('phone-1', { type: 'pause' })
    const cmdMsg = await ws.nextJson()
    assert.equal(cmdMsg.type, 'phone_command')
    assert.deepEqual(cmdMsg.command, { type: 'pause' })

    // Phone reports state back to Desktop
    ws.sendJson({ type: 'phone_state', state: { ...handoff, status: 'paused', time: 18 } })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(receivedPhoneStates.at(-1)?.status, 'paused')
    assert.equal(receivedPhoneStates.at(-1)?.time, 18)

    // Phone hands playback back to Desktop
    ws.sendJson({ type: 'request_target', target: 'desktop', handoff: { ...handoff, time: 22 } })
    const backMsg = await ws.nextJson()
    assert.equal(backMsg.type, 'target_changed')
    assert.equal(backMsg.activeTarget, 'desktop')
    assert.equal(receivedTargets.at(-1)?.target, 'desktop')
    assert.equal(receivedCommands.at(-1)?.type, 'loadSnapshot')

    ws.close()
  } finally {
    remote.stop()
  }
})

test('RemotePeerClient pairs desktop-to-desktop, controls host, proxies YtApi, and handles handoff', async () => {
  let hostStore: unknown = {
    enabled: true,
    serverId: 'hostpc001',
    code: '246810',
    allowSessionSync: true,
    devices: []
  }
  let clientStore: unknown = {
    deviceId: 'surface-1',
    deviceName: 'Surface Pro',
    pairedHosts: []
  }

  const hostCommands: RemoteCommand[] = []
  const clientCommands: RemoteCommand[] = []
  const clientTargets: Array<{ activeTarget: string; handoff: RemotePlaybackSnapshot | null }> = []

  const mockYt = {
    home: async () => ({ chips: [{ title: 'Focus', params: 'p1' }], shelves: [] }),
    libraryPlaylists: async () => [{ id: 'PL99', title: 'Host Chill' }]
  } as unknown as YtApi

  const hostServer = new RemoteServer({
    storage: { read: async () => hostStore, write: async (d) => { hostStore = d } },
    getYt: () => mockYt,
    getCookies: async () => [{ name: 'SAPISID', value: 'host-cookie', domain: '.youtube.com' }],
    lookupLyrics: async () => null,
    lookupShare: async () => ({ host: 'music.youtube.com', path: '/watch' }),
    onInfo: () => undefined,
    onCommand: (_id, _name, cmd) => hostCommands.push(cmd),
    onTarget: () => undefined,
    onPhonePlayback: () => undefined,
    onSyncPrompt: () => undefined
  })

  await hostServer.init()
  const info = hostServer.info()

  const client = new RemotePeerClient({
    storage: { read: async () => clientStore, write: async (d) => { clientStore = d } },
    getOwnServerId: () => 'different-self-id',
    applyCookies: async (cookies) => cookies.length,
    onState: () => undefined,
    onCommand: (_id, _name, cmd) => clientCommands.push(cmd),
    onTarget: (activeTarget, handoff) => clientTargets.push({ activeTarget, handoff })
  })

  try {
    await client.init({ mdns: false })
    const uri = `modernmusic://remote?hosts=127.0.0.1&port=${info.port}&code=246810&id=${info.serverId}&name=Main+PC`
    const parsed = parseRemotePairUri(uri)
    assert.equal(parsed?.port, info.port)

    const st = await client.pairUri(uri)
    assert.equal(st.status, 'connected')
    assert.equal(st.controlMode, 'remote')

    // Host sees the paired Surface as a 'desktop' device
    assert.equal(hostServer.info().devices.find((d) => d.id === 'surface-1')?.platform, 'desktop')

    // Surface controls Host playback
    client.sendCommand({ type: 'next' })
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(hostCommands[0], { type: 'next' })

    // Surface proxies YtApi & session import from Host
    const home = (await client.ytProxy('home', [])) as { chips: Array<{ title: string }> }
    assert.equal(home.chips[0].title, 'Focus')
    const cookiesApplied = await client.importSession()
    assert.equal(cookiesApplied, 1)

    // Host switches active target to Surface with queue handoff & sends command to Surface
    const handoff: RemotePlaybackSnapshot = {
      status: 'playing',
      queue: [{ uid: 'x1', track: { videoId: 'fJ9rUzIMcZQ', title: 'Bohemian Rhapsody', artists: [{ name: 'Queen' }] } }],
      index: 0,
      time: 33,
      duration: 354,
      loaded: 0.2,
      volume: 70,
      muted: false,
      shuffle: false,
      repeat: 'off',
      autoplay: true,
      rate: 1,
      ad: false,
      sleepUntil: null,
      sleepTrackEnd: false,
      updatedAt: Date.now()
    }
    hostServer.selectTarget('surface-1', handoff)
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(clientTargets.at(-1)?.activeTarget, 'surface-1')
    assert.equal(clientTargets.at(-1)?.handoff?.time, 33)
    assert.equal(client.state().controlMode, 'local')

    hostServer.sendCommandToDevice('surface-1', { type: 'volume', volume: 55 })
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(clientCommands.at(-1), { type: 'volume', volume: 55 })
  } finally {
    client.stop()
    hostServer.stop()
  }
})

test('RemoteServer preserves active target across brief WS drop and reconciles stale target after grace timeout', async () => {
  let stored: unknown = {
    enabled: true,
    serverId: 'testgrace01',
    code: '112233',
    allowSessionSync: false,
    devices: []
  }
  const targets: string[] = []
  const remote = new RemoteServer({
    storage: { read: async () => stored, write: async (d) => { stored = d } },
    getYt: () => null,
    getCookies: async () => [],
    lookupLyrics: async () => null,
    lookupShare: async () => ({ host: 'music.youtube.com', path: '/watch' }),
    onInfo: () => undefined,
    onCommand: () => undefined,
    onTarget: (target) => targets.push(target),
    onPhonePlayback: () => undefined,
    onSyncPrompt: () => undefined,
    disconnectGraceMs: 90
  })

  await remote.init()
  const port = remote.info().port
  const base = `http://127.0.0.1:${port}`

  try {
    const ping = (await fetch(`${base}/api/ping`).then((r) => r.json())) as { nonce: string }
    const cnonce = 'grace-nonce'
    const confirm = (await fetch(`${base}/api/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: ping.nonce,
        cnonce,
        cmac: hmac('112233', `${cnonce}.${ping.nonce}`),
        deviceId: 'phone-grace',
        deviceName: 'Pixel',
        platform: 'android'
      })
    }).then((r) => r.json())) as { token: string }

    const snap: RemotePlaybackSnapshot = {
      status: 'playing',
      queue: [{ uid: 'g1', track: { videoId: 'dQw4w9WgXcQ', title: 'Track', artists: [{ name: 'Artist' }] } }],
      index: 0,
      time: 5,
      duration: 180,
      loaded: 0.5,
      volume: 80,
      muted: false,
      shuffle: false,
      repeat: 'off',
      autoplay: true,
      rate: 1,
      ad: false,
      sleepUntil: null,
      sleepTrackEnd: false,
      updatedAt: Date.now()
    }

    // Brief disconnect (< 90ms): activeTarget stays on phone and reconnect keeps phone active
    let ws1 = await openTestWs(port, 'phone-grace', confirm.token)
    await ws1.nextJson() // hello
    remote.selectTarget('phone-grace', snap)
    await ws1.nextJson() // target_changed
    ws1.close()

    await new Promise((r) => setTimeout(r, 25))
    assert.equal(remote.info().activeTarget, 'phone-grace')

    let ws2 = await openTestWs(port, 'phone-grace', confirm.token)
    const hello2 = await ws2.nextJson()
    assert.equal(hello2.type, 'hello')
    assert.equal(hello2.activeTarget, 'phone-grace')
    const sync2 = await ws2.nextJson()
    assert.equal(sync2.type, 'target_changed')
    assert.equal(sync2.activeTarget, 'phone-grace')

    // Longer disconnect (> 90ms): reverts to desktop and notifies phone on next reconnect
    ws2.close()
    await new Promise((r) => setTimeout(r, 140))
    assert.equal(remote.info().activeTarget, 'desktop')
    assert.equal(targets.at(-1), 'desktop')

    const ws3 = await openTestWs(port, 'phone-grace', confirm.token)
    const hello3 = await ws3.nextJson()
    assert.equal(hello3.type, 'hello')
    assert.equal(hello3.activeTarget, 'desktop')
    const sync3 = await ws3.nextJson()
    assert.equal(sync3.type, 'target_changed')
    assert.equal(sync3.activeTarget, 'desktop')
    ws3.close()
  } finally {
    remote.stop()
  }
})

test('RemoteServer queues commands during brief reconnect and streams visualizer frames bidirectionally', async () => {
  let hostStore: unknown = {
    enabled: true,
    serverId: 'vizhost01',
    code: '135790',
    allowSessionSync: false,
    devices: []
  }
  let clientStore: unknown = {
    deviceId: 'surface-viz',
    deviceName: 'Surface',
    pairedHosts: []
  }

  const hostVizSubs: boolean[] = []
  const clientVizSubs: boolean[] = []
  const hostReceivedFrames: Array<{ bins: number[] | null; wave?: number[] | null }> = []
  const clientReceivedFrames: Array<{ bins: number[] | null; wave?: number[] | null }> = []
  const hostCommands: RemoteCommand[] = []

  const hostServer = new RemoteServer({
    storage: { read: async () => hostStore, write: async (d) => { hostStore = d } },
    getYt: () => null,
    getCookies: async () => [],
    lookupLyrics: async () => null,
    lookupShare: async () => ({ host: 'music.youtube.com', path: '/watch' }),
    onInfo: () => undefined,
    onCommand: (_id, _name, cmd) => hostCommands.push(cmd),
    onTarget: () => undefined,
    onPhonePlayback: () => undefined,
    onSyncPrompt: () => undefined,
    onVizSub: (wanted) => hostVizSubs.push(wanted),
    onVizFrame: (bins, wave) => hostReceivedFrames.push({ bins, wave }),
    disconnectGraceMs: 400
  })

  await hostServer.init()
  const info = hostServer.info()

  const client = new RemotePeerClient({
    storage: { read: async () => clientStore, write: async (d) => { clientStore = d } },
    getOwnServerId: () => 'different-viz-id',
    applyCookies: async () => 0,
    onState: () => undefined,
    onCommand: () => undefined,
    onTarget: () => undefined,
    onVizSub: (wanted) => clientVizSubs.push(wanted),
    onVizFrame: (bins, wave) => clientReceivedFrames.push({ bins, wave })
  })

  try {
    await client.init({ mdns: false })
    await client.pairUri(`modernmusic://remote?hosts=127.0.0.1&port=${info.port}&code=135790&id=${info.serverId}&name=Main`)

    // 1. Surface controls Host and subscribes to Host visualizer audio
    client.setRemoteVizSub(true)
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(hostVizSubs.at(-1), true)
    assert.equal(hostServer.hasVizSubscribers(), true)

    hostServer.pushVizFrame([10, 20, 30], [128, 140])
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(clientReceivedFrames.at(-1), { bins: [10, 20, 30], wave: [128, 140] })

    // 2. Host hands playback with position & queue to Surface and views Surface visualizer audio
    const snap: RemotePlaybackSnapshot = {
      status: 'playing',
      queue: [{ uid: 'q1', track: { videoId: 'dQw4w9WgXcQ', title: 'Song', artists: [{ name: 'Artist' }] } }],
      index: 0,
      time: 64.5,
      duration: 200,
      loaded: 0.4,
      volume: 80,
      muted: false,
      shuffle: false,
      repeat: 'off',
      autoplay: true,
      rate: 1,
      ad: false,
      sleepUntil: null,
      sleepTrackEnd: false,
      updatedAt: Date.now()
    }
    hostServer.selectTarget('surface-viz', snap)
    hostServer.setControllerVizSub('surface-viz', true)
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(clientVizSubs.at(-1), true)
    assert.equal(client.wantsLocalViz(), true)

    client.pushVizFrame([55, 66], [100, 150])
    await new Promise((r) => setTimeout(r, 40))
    assert.deepEqual(hostReceivedFrames.at(-1), { bins: [55, 66], wave: [100, 150] })

    // 3. Surface sends queue+position back to Host via setControlMode('remote', true, handoff)
    const surfSnap = { ...snap, time: 91.2 }
    client.setControlMode('remote', true, surfSnap)
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(hostServer.info().activeTarget, 'desktop')
    const loadCmd = hostCommands.at(-1)
    assert.equal(loadCmd?.type, 'loadSnapshot')
    if (loadCmd?.type === 'loadSnapshot') {
      assert.equal(loadCmd.snapshot.time, 91.2)
      assert.equal(loadCmd.snapshot.queue.length, 1)
    }
  } finally {
    client.stop()
    hostServer.stop()
  }
})

test('3-device simultaneous control: Phone + Surface mirror Desktop, forward when Surface plays, and relinquish cleanly', async () => {
  let hostStore: unknown = {
    enabled: true,
    serverId: 'meshhost01',
    code: '224466',
    allowSessionSync: false,
    devices: []
  }
  let surfaceStore: unknown = {
    deviceId: 'surface-mesh',
    deviceName: 'Linux Surface',
    pairedHosts: []
  }

  const hostCommands: RemoteCommand[] = []
  const surfaceCommands: RemoteCommand[] = []

  const hostServer = new RemoteServer({
    storage: { read: async () => hostStore, write: async (d) => { hostStore = d } },
    getYt: () => null,
    getCookies: async () => [],
    lookupLyrics: async () => null,
    lookupShare: async () => ({ host: 'music.youtube.com', path: '/watch' }),
    onInfo: () => undefined,
    onCommand: (_id, _name, cmd) => hostCommands.push(cmd),
    onTarget: () => undefined,
    onPhonePlayback: () => undefined,
    onSyncPrompt: () => undefined
  })
  await hostServer.init()
  const info = hostServer.info()
  const base = `http://127.0.0.1:${info.port}`

  const surface = new RemotePeerClient({
    storage: { read: async () => surfaceStore, write: async (d) => { surfaceStore = d } },
    getOwnServerId: () => 'surface-own-id',
    applyCookies: async () => 0,
    onState: () => undefined,
    onCommand: (_id, _name, cmd) => surfaceCommands.push(cmd),
    onTarget: () => undefined
  })

  try {
    // Pair Android Phone cleanly
    const ping = (await fetch(`${base}/api/ping`).then((r) => r.json())) as { nonce: string }
    const cnonce = 'phone-mesh-nonce'
    const phoneAuth = (await fetch(`${base}/api/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: ping.nonce,
        cnonce,
        cmac: hmac('224466', `${cnonce}.${ping.nonce}`),
        deviceId: 'phone-mesh',
        deviceName: 'Pixel Phone',
        platform: 'android'
      })
    }).then((r) => r.json())) as { token: string }

    const phoneWs = await openTestWs(info.port, 'phone-mesh', phoneAuth.token)
    await phoneWs.nextJson() // hello

    // Pair Surface via RemotePeerClient (initially host idle -> desktop starts playing -> Surface auto-syncs!)
    await surface.init({ mdns: false })
    await surface.pairUri(`modernmusic://remote?hosts=127.0.0.1&port=${info.port}&code=224466&id=${info.serverId}&name=Desktop`)

    const desktopSnap: RemotePlaybackSnapshot = {
      status: 'playing',
      queue: [{ uid: 'm1', track: { videoId: 'dQw4w9WgXcQ', title: 'Track M1', artists: [{ name: 'Artist' }] } }],
      index: 0,
      time: 40,
      duration: 210,
      loaded: 0.6,
      volume: 65,
      muted: false,
      shuffle: false,
      repeat: 'off',
      autoplay: true,
      rate: 1,
      ad: false,
      sleepUntil: null,
      sleepTrackEnd: false,
      updatedAt: Date.now()
    }

    hostServer.pushDesktopState(desktopSnap)
    const phoneStateMsg = await phoneWs.nextJson()
    assert.equal(phoneStateMsg.type, 'desktop_state')
    await new Promise((r) => setTimeout(r, 40))

    // Both Phone and Surface see Desktop state & can simultaneously send commands
    assert.equal(surface.state().controlMode, 'remote')
    assert.equal(surface.state().hostPlayback?.queue[0]?.track.title, 'Track M1')

    phoneWs.sendJson({ type: 'desktop_command', command: { type: 'volume', volume: 70 } })
    surface.sendCommand({ type: 'pause' })
    await new Promise((r) => setTimeout(r, 50))
    assert.ok(hostCommands.some((c) => c.type === 'volume' && c.volume === 70))
    assert.ok(hostCommands.some((c) => c.type === 'pause'))

    // Surface seamlessly takes over playback: Desktop routes Phone's volume/pause directly to Surface & mirrors Surface state to Phone
    surface.setControlMode('local', true)
    const surfTargetMsg = await phoneWs.nextJson()
    assert.equal(surfTargetMsg.type, 'target_changed')
    assert.equal(surfTargetMsg.activeTarget, 'surface-mesh')

    // Because transfer=true and Desktop was playing, Phone also receives desktop_state seeded from Desktop & subsequent Surface pushes
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(hostServer.info().activeTarget, 'surface-mesh')
    const surfSnap: RemotePlaybackSnapshot = { ...desktopSnap, time: 77.5, volume: 50 }
    surface.pushLocalPlayback(surfSnap)
    await new Promise((r) => setTimeout(r, 40))

    // Phone adjusts volume while Surface is playing -> forwarded straight to Surface!
    phoneWs.sendJson({ type: 'desktop_command', command: { type: 'volume', volume: 85 } })
    await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual(surfaceCommands.at(-1), { type: 'volume', volume: 85 })

    // Surface relinquishes back to Desktop with exact queue & position
    surface.setControlMode('remote', true, surfSnap)
    const relTarget = await phoneWs.nextJson()
    // Drain mirrored desktop_state frames before checking target_changed
    let gotDesktopTarget = relTarget
    while (gotDesktopTarget.type !== 'target_changed') {
      gotDesktopTarget = await phoneWs.nextJson()
    }
    assert.equal(gotDesktopTarget.activeTarget, 'desktop')
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(hostServer.info().activeTarget, 'desktop')
    const handoffLoad = hostCommands.at(-1)
    assert.equal(handoffLoad?.type, 'loadSnapshot')
    if (handoffLoad?.type === 'loadSnapshot') {
      assert.equal(handoffLoad.snapshot.time, 77.5)
    }

    phoneWs.close()
  } finally {
    surface.stop()
    hostServer.stop()
  }
})

test('Wake-on-LAN builds 102-byte magic packets and Guest QR enforces queue-only permissions', async () => {
  const pkt = buildMagicPacket('AA:BB:CC:DD:EE:FF')
  assert.ok(pkt)
  assert.equal(pkt.length, 102)
  assert.deepEqual([...pkt.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
  for (let i = 0; i < 16; i++) {
    assert.deepEqual([...pkt.subarray(6 + i * 6, 12 + i * 6)], [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])
  }
  assert.equal(buildMagicPacket('00:00:00:00:00:00'), null)
  assert.equal(buildMagicPacket('invalid-mac'), null)
  assert.ok(Array.isArray(localMacAddresses()))

  const parsedGuestUri = parseRemotePairUri(
    'modernmusic://remote?hosts=192.168.1.50&port=8810&code=998877&id=host99&name=PartyPC&role=guest&macs=aa%3Abb%3Acc%3Add%3Aee%3Aff'
  )
  assert.equal(parsedGuestUri?.role, 'guest')
  assert.deepEqual(parsedGuestUri?.macs, ['aa:bb:cc:dd:ee:ff'])

  const stored: Record<string, unknown> = {
    enabled: true,
    serverId: 'partyhost01',
    code: '112233',
    guestEnabled: false,
    guestCode: '778899',
    allowSessionSync: true,
    devices: []
  }

  const serverCmds: RemoteCommand[] = []
  const metaActions: RemoteMetaAction[] = []
  const host = new RemoteServer({
    storage: { read: async () => stored, write: async () => undefined },
    getYt: () =>
      ({
        search: async () => ({ tracks: [], videos: [], albums: [], artists: [], playlists: [] }),
        like: async () => undefined
      }) as unknown as YtApi,
    getCookies: async () => [{ name: 'SID', value: 'secret', domain: '.youtube.com' }],
    lookupLyrics: async () => ({ plain: 'hi' }),
    lookupShare: async () => ({ host: 'open.spotify.com', path: '/track/1' }),
    onInfo: () => undefined,
    onCommand: (_id, _name, cmd) => serverCmds.push(cmd),
    onTarget: () => undefined,
    onPhonePlayback: () => undefined,
    onSyncPrompt: () => undefined,
    onMetaAction: (_id, _name, action) => metaActions.push(action)
  })
  await host.init()

  const base = `http://127.0.0.1:${host.info().port}`

  const ownerPeer = new RemotePeerClient({
    storage: {
      read: async () => ({ deviceId: 'surf-owner', deviceName: 'Surface', pairedHosts: [] }),
      write: async () => undefined
    },
    getOwnServerId: () => 'surf-srv',
    applyCookies: async () => 0,
    onState: () => undefined,
    onCommand: () => undefined,
    onTarget: () => undefined
  })

  try {
    // 1. Guest code rejected when guest mode disabled
    const p1 = (await fetch(`${base}/api/ping`).then((r) => r.json())) as { nonce: string; guestEnabled: boolean }
    assert.equal(p1.guestEnabled, false)
    const badGuestRes = await fetch(`${base}/api/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: p1.nonce,
        cnonce: 'c1',
        cmac: hmac('778899', `c1.${p1.nonce}`),
        deviceId: 'guest-phone',
        deviceName: 'Friend Phone',
        platform: 'android'
      })
    })
    assert.equal(badGuestRes.status, 401)

    // 2. Enable Guest QR mode and pair with guest code
    const infoOn = await host.setGuestEnabled(true)
    assert.equal(infoOn.guestEnabled, true)
    assert.ok(infoOn.guestQrPayload?.includes('role=guest'))

    const p2 = (await fetch(`${base}/api/ping`).then((r) => r.json())) as { nonce: string; guestEnabled: boolean }
    assert.equal(p2.guestEnabled, true)
    const prove = (await fetch(`${base}/api/pair/prove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce: p2.nonce, cnonce: 'c2' })
    }).then((r) => r.json())) as { smac: string; gsmac?: string }
    assert.equal(prove.gsmac, hmac('778899', `${p2.nonce}.c2`))

    const confirmGuest = (await fetch(`${base}/api/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce: p2.nonce,
        cnonce: 'c2',
        cmac: hmac('778899', `c2.${p2.nonce}`),
        deviceId: 'guest-phone',
        deviceName: 'Friend Phone',
        platform: 'android'
      })
    }).then((r) => r.json())) as { token: string; role: string }
    assert.equal(confirmGuest.role, 'guest')

    // Guest REST: search ok, cookies & like & meta blocked with 403
    const sr = await fetch(`${base}/api/yt/search?q=test`, {
      headers: { Authorization: `Bearer ${confirmGuest.token}`, 'x-device-id': 'guest-phone' }
    })
    assert.equal(sr.status, 200)

    const cookRes = await fetch(`${base}/api/session-cookies`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${confirmGuest.token}`, 'x-device-id': 'guest-phone', 'Content-Type': 'application/json' },
      body: '{}'
    })
    assert.equal(cookRes.status, 403)

    const likeRes = await fetch(`${base}/api/yt/like`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${confirmGuest.token}`, 'x-device-id': 'guest-phone', 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: 'dQw4w9WgXcQ', liked: true })
    })
    assert.equal(likeRes.status, 403)

    // Guest WS: addToQueue works, pause/target rejected
    const gws = await openTestWs(host.info().port, 'guest-phone', confirmGuest.token)
    const hello = await gws.nextJson()
    assert.equal(hello.role, 'guest')

    gws.sendJson({ type: 'desktop_command', command: { type: 'pause' } })
    const rejected = await gws.nextJson()
    assert.equal(rejected.type, 'command_rejected')

    gws.sendJson({ type: 'request_target', target: 'phone' })
    const rejectedTarget = await gws.nextJson()
    assert.equal(rejectedTarget.type, 'command_rejected')

    gws.sendJson({
      type: 'desktop_command',
      command: { type: 'addToQueue', tracks: [{ videoId: 'dQw4w9WgXcQ', title: 'Party Track', artists: [{ name: 'DJ' }] }] }
    })
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(serverCmds.length, 1)
    assert.equal(serverCmds[0].type, 'addToQueue')

    // Owner peer pairing + two-way meta action sync
    await ownerPeer.init({ mdns: false })
    await ownerPeer.pair({ hosts: ['127.0.0.1'], port: host.info().port, code: '112233' })
    ownerPeer.sendMetaAction({
      type: 'recordPlay',
      track: { videoId: 'dQw4w9WgXcQ', title: 'Synced Play', artists: [{ name: 'Artist' }] },
      at: 1_700_000_000_000
    })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(metaActions.length, 1)
    assert.equal(metaActions[0].type, 'recordPlay')

    gws.close()
  } finally {
    ownerPeer.stop()
    host.stop()
  }
})

test('RemotePeerClient settles cleanly to standalone mode when host is unreachable and caps drop retries', async () => {
  // Reserve and immediately release a localhost port so connection refuses immediately.
  const unusedPort = await new Promise<number>((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      s.close(() => resolve(port))
    })
  })
  assert.ok(unusedPort > 0)
  assert.equal(PEER_RECONNECT_MAX_ATTEMPTS, 3)

  const persisted = {
    deviceId: 'surface-peer-standalone',
    deviceName: 'Linux Surface',
    pairedHosts: [
      {
        serverId: 'home-pc-offline',
        serverName: 'Home Studio PC',
        hosts: ['127.0.0.1'],
        port: unusedPort,
        token: 'tok-offline',
        lastConnectedAt: Date.now()
      }
    ]
  }
  const seenStatuses: string[] = []
  const peer = new RemotePeerClient({
    storage: {
      read: async () => persisted,
      write: async (data) => {
        Object.assign(persisted, data)
      }
    },
    getOwnServerId: () => 'own-surface-id',
    applyCookies: async () => 0,
    onCommand: () => undefined,
    onTarget: () => undefined,
    onState: (s) => seenStatuses.push(s.status),
    onError: () => undefined
  })

  try {
    await peer.init({ mdns: false })
    await new Promise((r) => setTimeout(r, 250))

    // Must not spin in endless connecting/reconnecting states or expose an offline error banner.
    const st = peer.state()
    assert.equal(st.status, 'disconnected')
    assert.equal(st.connectedServerId, null)
    assert.equal(st.controlMode, 'local')
    assert.equal(st.error, null)
    assert.ok(!seenStatuses.includes('reconnecting'), `unexpected reconnecting state: ${seenStatuses.join(',')}`)
  } finally {
    peer.stop()
  }

  // Also test bounded reconnect expiry after an active session drops unexpectedly.
  const dropStored: Record<string, unknown> = {
    enabled: true,
    serverId: 'drop-srv',
    code: '445566',
    allowSessionSync: true,
    devices: []
  }
  const srv = new RemoteServer({
    storage: { read: async () => dropStored, write: async () => undefined },
    getYt: () =>
      ({
        home: async () => ({ chips: [], sections: [] }),
        search: async () => ({ tracks: [], playlists: [], artists: [], albums: [] }),
        suggest: async () => [],
        libraryPlaylists: async () => [],
        history: async () => [],
        playlist: async () => ({ id: '', title: '', tracks: [] }),
        album: async () => ({ id: '', title: '', tracks: [] }),
        artist: async () => ({ id: '', name: '' }),
        radio: async () => ({ id: '', title: '', tracks: [] }),
        track: async () => null,
        like: async () => ({ ok: true }),
        dislike: async () => ({ ok: true }),
        playlistAdd: async () => ({ ok: true }),
        playlistRemove: async () => ({ ok: true }),
        playlistMove: async () => ({ ok: true }),
        playlistCreate: async () => ({ id: 'x', ok: true }),
        playlistDelete: async () => ({ ok: true }),
        playlistRename: async () => ({ ok: true })
      }) as unknown as YtApi,
    getCookies: async () => [],
    lookupLyrics: async () => null,
    lookupShare: async () => ({ host: 'music.youtube.com', path: '/' }),
    onInfo: () => undefined,
    onCommand: () => undefined,
    onTarget: () => undefined,
    onPhonePlayback: () => undefined,
    onSyncPrompt: () => undefined
  })
  await srv.init()

  const dropStatuses: string[] = []
  let dropStore: unknown = { deviceId: 'drop-peer', deviceName: 'Surface', pairedHosts: [] }
  const dropPeer = new RemotePeerClient({
    storage: {
      read: async () => dropStore,
      write: async (d) => {
        dropStore = d
      }
    },
    getOwnServerId: () => 'drop-peer-srv',
    applyCookies: async () => 0,
    onCommand: () => undefined,
    onTarget: () => undefined,
    onState: (s) => dropStatuses.push(s.status),
    onError: () => undefined
  })

  try {
    await dropPeer.init({ mdns: false })
    await dropPeer.pair({ hosts: ['127.0.0.1'], port: srv.info().port, code: '445566' })
    assert.equal(dropPeer.state().status, 'connected')
    assert.equal(dropPeer.state().controlMode, 'remote')

    // Host goes offline (user leaves home network). Bounded retries must settle cleanly to standalone.
    srv.stop()
    const deadline = Date.now() + 7500
    while (Date.now() < deadline && dropPeer.state().status !== 'disconnected') {
      await new Promise((r) => setTimeout(r, 150))
    }
    // Wait briefly beyond max backoff to confirm retries stay stopped.
    await new Promise((r) => setTimeout(r, 600))
    const finalState = dropPeer.state()
    assert.equal(finalState.status, 'disconnected')
    assert.equal(finalState.connectedServerId, null)
    assert.equal(finalState.controlMode, 'local')
    assert.equal(finalState.error, null)
    assert.ok(dropStatuses.includes('reconnecting'))
  } finally {
    dropPeer.stop()
    srv.stop()
  }
})
