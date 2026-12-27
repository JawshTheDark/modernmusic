// Two-way LAN connect & remote control state on the desktop renderer:
//   - As Host (`info`): accepts Android apps & peer Desktop clients over Wi-Fi/LAN.
//   - As Peer Client (`peer`): connects to another Modern Music desktop on the network
//     (e.g. a Surface controlling a main PC, or receiving queue handoff to play locally).

import { create } from 'zustand'
import type {
  AppEvent,
  DiscoveredHost,
  RemoteClientState,
  RemoteCommand,
  RemoteInfo,
  RemoteLibrarySnapshot,
  RemoteMetaSnapshot
} from '../../../shared/types'
import { askChoice } from '../components/Dialogs'
import { mixFromCard, playCard } from '../lib/actions'
import { errText } from '../lib/api'
import { debounce } from '../lib/util'
import { applyRemoteHostLibrary, setDisliked, setLiked, useLibrary } from './library'
import { applyRemoteMetaAction, registerRemoteMetaHook, useMeta } from './meta'
import {
  addToQueue,
  applyRemoteSnapshot,
  clearQueue,
  clearUpcoming,
  cycleRepeat,
  exportPlaybackSnapshot,
  isRemoteOutput,
  jumpTo,
  loadSnapshot,
  moveInQueue,
  next,
  playNext,
  playNow,
  playTracks,
  prev,
  removeFromQueue,
  seek,
  setRate,
  setRemoteOutput,
  setSleep,
  setVolume,
  startMix,
  toggle,
  toggleAutoplay,
  toggleMute,
  toggleShuffle,
  usePlayer
} from './player'
import { closeModal, toast } from './ui'

interface RemoteStore {
  info: RemoteInfo | null
  peer: RemoteClientState | null
  activeTarget: 'desktop' | string
  activeTargetName: string | null
  activeTargetKind: 'local' | 'phone' | 'desktop'
}

export const useRemote = create<RemoteStore>(() => ({
  info: null,
  peer: null,
  activeTarget: 'desktop',
  activeTargetName: null,
  activeTargetKind: 'local'
}))

const set = useRemote.setState
const get = useRemote.getState

function buildLibrarySnapshot(): RemoteLibrarySnapshot {
  const lib = useLibrary.getState()
  return {
    account: lib.account,
    playlists: lib.playlists,
    details: lib.details,
    liked: Object.keys(lib.liked),
    disliked: Object.keys(lib.disliked)
  }
}

function buildMetaSnapshot(): RemoteMetaSnapshot {
  const m = useMeta.getState()
  return {
    folders: m.folders,
    placement: m.placement,
    tags: m.tags,
    trackTags: m.trackTags,
    smart: m.smart,
    stats: m.stats,
    known: m.known,
    hidden: m.hidden,
    genres: m.genres
  }
}

function pushDesktopPlayback(): void {
  const s = get()
  if (isRemoteOutput()) {
    // Only avoid pushing host-remote playback back as local host state;
    // when playing locally while connected to a peer host, push local playback upstream.
    return
  }
  window.api.remote.pushState(exportPlaybackSnapshot())
  if (s.peer?.status === 'connected' && s.peer.controlMode === 'local') {
    window.api.remote.peerPushPlayback(exportPlaybackSnapshot())
  }
}

const pushPlaybackSoon = debounce(() => {
  pushDesktopPlayback()
}, 300)

const pushLibrarySoon = debounce(() => {
  window.api.remote.pushLibrary(buildLibrarySnapshot())
}, 400)

const pushMetaSoon = debounce(() => {
  window.api.remote.pushMeta(buildMetaSnapshot())
}, 400)

let started = false
let lastConnectedCount = 0
let lastRemoteSnapshotAt = 0
let suppressPeerHandoffUntil = 0
let skipNextRemoteTargetRestore = false
let lastPeerPlaybackRef: unknown = null

function syncOverlayMeta(meta: RemoteMetaSnapshot | null): void {
  if (!meta || useLibrary.getState().account?.signedIn) return
  useMeta.setState((prev) => ({
    folders: meta.folders ?? prev.folders,
    placement: meta.placement ?? prev.placement,
    tags: meta.tags ?? prev.tags,
    trackTags: meta.trackTags ?? prev.trackTags,
    smart: (meta.smart as typeof prev.smart) ?? prev.smart,
    stats: meta.stats ?? prev.stats,
    known: meta.known ?? prev.known,
    hidden: meta.hidden ?? prev.hidden,
    genres: { ...prev.genres, ...(meta.genres ?? {}) }
  }))
}

function applyPeerState(peer: RemoteClientState): void {
  const prevPeer = get().peer
  const serverInfo = get().info
  set({ peer })

  // Connected to a remote host and acting as its controller (e.g. Surface -> Main PC).
  if (peer.status === 'connected' && peer.controlMode === 'remote' && peer.connectedServerId) {
    const name = peer.connectedServerName ?? 'Remote Desktop'
    const enteredRemote = get().activeTarget !== 'peer:' + peer.connectedServerId
    set({
      activeTarget: 'peer:' + peer.connectedServerId,
      activeTargetName: name,
      activeTargetKind: 'desktop'
    })
    setRemoteOutput({
      deviceId: 'peer:' + peer.connectedServerId,
      deviceName: name,
      send: (cmd) => void window.api.remote.peerCommand(cmd).catch((err) => toast(errText(err), { kind: 'error' }))
    })
    if (peer.hostPlayback && (enteredRemote || peer.hostPlayback !== lastPeerPlaybackRef)) {
      lastPeerPlaybackRef = peer.hostPlayback
      applyRemoteSnapshot(peer.hostPlayback)
    }
    if (!useLibrary.getState().account?.signedIn) {
      if (peer.hostLibrary) applyRemoteHostLibrary(peer.hostLibrary)
      if (peer.hostMeta) syncOverlayMeta(peer.hostMeta)
    }
    if (prevPeer?.controlMode !== 'remote' && useLibrary.getState().phase === 'needsLink') {
      useLibrary.setState({ phase: 'ready' })
      closeModal()
    }
    return
  }

  // If we are truly no longer controlling a peer host (disconnected or local mode), restore local.
  // Keep remote output intact across brief 'connecting' / 'reconnecting' network blips!
  const wasControllingPeer = get().activeTarget.startsWith('peer:')
  if (wasControllingPeer && (peer.controlMode === 'local' || peer.status === 'disconnected') && (!serverInfo || serverInfo.activeTarget === 'desktop')) {
    lastPeerPlaybackRef = null
    set({ activeTarget: 'desktop', activeTargetName: null, activeTargetKind: 'local' })
    setRemoteOutput(null)
  }

  // Even in local playback mode, if not signed in on this PC, keep host's synced catalog browsable.
  if (peer.status === 'connected' && !useLibrary.getState().account?.signedIn) {
    if (peer.hostLibrary) applyRemoteHostLibrary(peer.hostLibrary)
    if (peer.hostMeta) syncOverlayMeta(peer.hostMeta)
  }
}

export function startRemote(): void {
  if (started) return
  started = true

  void window.api.remote
    .info()
    .then((info) => {
      const dev = info.activeTarget === 'desktop' ? undefined : info.devices.find((d) => d.id === info.activeTarget)
      set({
        info,
        activeTarget: info.activeTarget,
        activeTargetName: dev?.name ?? (info.activeTarget === 'desktop' ? null : 'Remote Device'),
        activeTargetKind: info.activeTarget === 'desktop' ? 'local' : dev?.platform === 'desktop' ? 'desktop' : 'phone'
      })
      lastConnectedCount = info.devices.filter((d) => d.connected).length
      pushDesktopPlayback()
      window.api.remote.pushLibrary(buildLibrarySnapshot())
      window.api.remote.pushMeta(buildMetaSnapshot())
    })
    .catch(() => undefined)

  void window.api.remote
    .peerState()
    .then((peer) => applyPeerState(peer))
    .catch(() => undefined)

  usePlayer.subscribe((now, before) => {
    if (isRemoteOutput()) return
    const s = get()
    const hasClients = (s.info?.devices.some((d) => d.connected) ?? false) || (s.peer?.status === 'connected' && s.peer.controlMode === 'local')
    if (!hasClients) return
    const structural =
      now.queue !== before.queue ||
      now.index !== before.index ||
      now.status !== before.status ||
      now.volume !== before.volume ||
      now.muted !== before.muted ||
      now.shuffle !== before.shuffle ||
      now.repeat !== before.repeat ||
      now.autoplay !== before.autoplay ||
      now.rate !== before.rate ||
      now.ad !== before.ad ||
      now.sleepUntil !== before.sleepUntil ||
      now.sleepTrackEnd !== before.sleepTrackEnd ||
      Math.abs(now.time - before.time) > 1.5
    if (structural) pushDesktopPlayback()
    else if (now.status !== 'playing' && now.time !== before.time) pushPlaybackSoon()
  })

  setInterval(() => {
    if (isRemoteOutput()) return
    const s = get()
    const hasClients = (s.info?.devices.some((d) => d.connected) ?? false) || (s.peer?.status === 'connected' && s.peer.controlMode === 'local')
    if (hasClients && usePlayer.getState().status === 'playing') {
      pushDesktopPlayback()
    }
  }, 1000)

  useLibrary.subscribe((now, before) => {
    if (
      now.account !== before.account ||
      now.playlists !== before.playlists ||
      now.details !== before.details ||
      now.liked !== before.liked ||
      now.disliked !== before.disliked
    ) {
      pushLibrarySoon()
    }
  })

  registerRemoteMetaHook((action) => {
    const peer = get().peer
    if (!peer || peer.status !== 'connected' || peer.hostRole === 'guest') return
    if (peer.controlMode === 'remote' || action.type === 'recordPlay') {
      window.api.remote.peerMetaAction(action)
    }
  })

  useMeta.subscribe(() => pushMetaSoon())
}

function runDesktopCommand(cmd: RemoteCommand): void {
  switch (cmd.type) {
    case 'toggle':
      return toggle()
    case 'play':
      if (usePlayer.getState().status === 'paused' || usePlayer.getState().status === 'idle') toggle()
      return
    case 'pause': {
      const st = usePlayer.getState().status
      if (st === 'playing' || st === 'loading' || st === 'buffering') toggle()
      return
    }
    case 'next':
      return next()
    case 'prev':
      return prev()
    case 'seek':
      return seek(cmd.time)
    case 'volume':
      return setVolume(cmd.volume)
    case 'mute': {
      const muted = usePlayer.getState().muted
      if (cmd.muted === undefined || cmd.muted !== muted) toggleMute()
      return
    }
    case 'shuffle':
      return toggleShuffle()
    case 'repeat':
      return cycleRepeat()
    case 'autoplay':
      return toggleAutoplay()
    case 'rate':
      return setRate(cmd.rate)
    case 'sleep':
      return setSleep(cmd.spec)
    case 'jump': {
      const q = usePlayer.getState().queue
      const uid = cmd.uid ?? (cmd.index !== undefined ? q[cmd.index]?.uid : undefined)
      if (uid) jumpTo(uid)
      return
    }
    case 'playTracks':
      return playTracks(cmd.tracks, cmd.startIndex, { shuffle: cmd.shuffle })
    case 'playNext':
      return playNext(cmd.tracks)
    case 'addToQueue':
      return addToQueue(cmd.tracks)
    case 'playNow':
      return playNow(cmd.tracks)
    case 'removeFromQueue':
      return removeFromQueue(cmd.uids)
    case 'moveInQueue':
      return moveInQueue(cmd.uids, cmd.beforeUid)
    case 'clearUpcoming':
      return clearUpcoming()
    case 'clearQueue':
      return clearQueue()
    case 'startMix':
      return void startMix(cmd.seeds, { append: cmd.append })
    case 'playCard':
      if (cmd.mode === 'play') return void playCard(cmd.card, 'play')
      if (cmd.mode === 'shuffle') return void playCard(cmd.card, 'shuffle')
      if (cmd.mode === 'next') return void playCard(cmd.card, 'next')
      return void mixFromCard(cmd.card, cmd.mode === 'queue')
    case 'setLiked':
      return void setLiked(cmd.track, cmd.liked)
    case 'setDisliked':
      return void setDisliked(cmd.track, cmd.disliked)
    case 'loadSnapshot':
      return loadSnapshot(cmd.snapshot, cmd.autoplay)
  }
}

export async function switchOutputTarget(target: 'desktop' | 'peer' | string, transfer = true): Promise<void> {
  const s = get()
  const cur = s.activeTarget
  if ((target === 'desktop' && cur === 'desktop') || target === cur) return

  try {
    if (target === 'peer') {
      const handoff = transfer ? exportPlaybackSnapshot() : undefined
      const peer = await window.api.remote.peerControl('remote', transfer, handoff)
      applyPeerState(peer)
      toast(`Controlling ${peer.connectedServerName ?? 'Remote PC'}`)
      return
    }

    if (target === 'desktop') {
      // Coming back to local computer from either a paired phone/device or a remote host PC.
      if (cur.startsWith('peer:')) {
        const hostSnap = transfer ? s.peer?.hostPlayback ?? undefined : undefined
        if (hostSnap && hostSnap.queue.length > 0) {
          suppressPeerHandoffUntil = Date.now() + 3000
        }
        const peer = await window.api.remote.peerControl('local', transfer)
        if (hostSnap && hostSnap.queue.length > 0) {
          set({ activeTarget: 'desktop', activeTargetName: null, activeTargetKind: 'local', peer })
          setRemoteOutput(null, {
            restoreSnapshot: hostSnap,
            autoplay: hostSnap.status === 'playing' || hostSnap.status === 'loading'
          })
        } else {
          applyPeerState(peer)
        }
        if (!useLibrary.getState().account?.signedIn && transfer) {
          toast('Playing locally (signed out — import session from host for ad-free playback)')
        } else {
          toast('Playing on this computer')
        }
        return
      }
      const device = s.info?.devices.find((d) => d.id === cur)
      const phoneSnap = transfer ? (device?.playback?.queue.length ? device.playback : exportPlaybackSnapshot()) : undefined
      skipNextRemoteTargetRestore = !!phoneSnap
      try {
        await window.api.remote.selectTarget('desktop')
      } finally {
        skipNextRemoteTargetRestore = false
      }
      lastRemoteSnapshotAt = 0
      setRemoteOutput(null, phoneSnap ? { restoreSnapshot: phoneSnap, autoplay: phoneSnap.status === 'playing' || phoneSnap.status === 'loading' } : undefined)
      toast('Playing on this computer')
      return
    }

    // Switching local playback to an incoming paired device (phone, tablet, or desktop).
    if (cur.startsWith('peer:')) {
      await window.api.remote.peerControl('local', false)
    }
    const handoff = transfer ? exportPlaybackSnapshot() : undefined
    await window.api.remote.selectTarget(target, handoff)
  } catch (err) {
    toast(errText(err), { kind: 'error' })
  }
}

export async function refreshPeerDiscovery(): Promise<DiscoveredHost[]> {
  return window.api.remote.peerDiscover()
}

export async function pairPeerDesktop(input: { hosts: string[]; port: number; code: string; serverId?: string; serverName?: string }): Promise<void> {
  const peer = await window.api.remote.peerPair(input)
  applyPeerState(peer)
  toast(`Connected to ${peer.connectedServerName ?? 'Remote PC'}`)
}

export async function pairPeerUri(uri: string): Promise<void> {
  const peer = await window.api.remote.peerPairUri(uri)
  applyPeerState(peer)
  toast(`Connected to ${peer.connectedServerName ?? 'Remote PC'}`)
}

export async function connectPeerDesktop(serverId: string): Promise<void> {
  const peer = await window.api.remote.peerConnect(serverId)
  applyPeerState(peer)
  toast(`Connected to ${peer.connectedServerName ?? 'Remote PC'}`)
}

export async function disconnectPeerDesktop(): Promise<void> {
  const peer = await window.api.remote.peerDisconnect()
  applyPeerState(peer)
  toast('Disconnected from remote PC')
}

export async function forgetPeerDesktop(serverId: string): Promise<void> {
  const peer = await window.api.remote.peerForget(serverId)
  applyPeerState(peer)
}

export async function wakePeerDesktop(serverId: string): Promise<void> {
  const sent = await window.api.remote.peerWake(serverId)
  toast(sent > 0 ? 'Wake-on-LAN packet sent' : 'No MAC address stored for this computer')
}

export function isRemoteGuest(): boolean {
  const p = get().peer
  return p?.status === 'connected' && p.hostRole === 'guest'
}

/** Toggles between this PC and an active paired peer/phone; returns false if nothing is connected. */
export async function quickToggleOutputTarget(): Promise<boolean> {
  const s = get()
  if (s.activeTarget !== 'desktop') {
    if (s.peer?.status === 'connected' && s.peer.hostRole === 'guest') {
      toast('Guest mode cannot pull playback off the host')
      return true
    }
    await switchOutputTarget('desktop', true)
    return true
  }
  if (s.peer?.status === 'connected' && s.peer.connectedServerId) {
    await switchOutputTarget('peer', true)
    return true
  }
  const onlineTarget = s.info?.devices.find((d) => d.connected && d.role !== 'guest')
  if (onlineTarget) {
    await switchOutputTarget(onlineTarget.id, true)
    return true
  }
  return false
}

export async function importPeerSession(): Promise<void> {
  toast('Check the other computer to approve if prompted…')
  const count = await window.api.remote.peerImportSession()
  if (count > 0) toast(`Imported YouTube sign-in (${count} cookies)`)
  else toast('No YouTube cookies returned from that computer')
}

export function handleRemoteEvent(event: AppEvent): void {
  switch (event.type) {
    case 'remote-info': {
      const info = event.info
      const connectedCount = info.devices.filter((d) => d.connected).length
      if (connectedCount > lastConnectedCount) {
        pushDesktopPlayback()
        window.api.remote.pushLibrary(buildLibrarySnapshot())
        window.api.remote.pushMeta(buildMetaSnapshot())
      }
      lastConnectedCount = connectedCount
      if (!get().activeTarget.startsWith('peer:')) {
        const dev = info.activeTarget === 'desktop' ? undefined : info.devices.find((d) => d.id === info.activeTarget)
        set({
          info,
          activeTarget: info.activeTarget,
          activeTargetName: dev?.name ?? (info.activeTarget === 'desktop' ? null : get().activeTargetName ?? 'Remote Device'),
          activeTargetKind: info.activeTarget === 'desktop' ? 'local' : dev?.platform === 'desktop' ? 'desktop' : 'phone'
        })
      } else {
        set({ info })
      }
      return
    }
    case 'remote-target': {
      lastRemoteSnapshotAt = 0
      if (event.target === 'desktop') {
        const wasServerRemote = !get().activeTarget.startsWith('peer:') && isRemoteOutput()
        if (!get().activeTarget.startsWith('peer:')) {
          set({ activeTarget: 'desktop', activeTargetName: null, activeTargetKind: 'local' })
        }
        if (wasServerRemote) setRemoteOutput(null, { skipRestore: !!event.handoff || skipNextRemoteTargetRestore })
      } else {
        const dev = get().info?.devices.find((d) => d.id === event.target)
        const name = event.deviceName ?? dev?.name ?? 'Remote Device'
        const kind = dev?.platform === 'desktop' ? 'desktop' : 'phone'
        if (!isRemoteOutput()) {
          window.api.remote.pushState({ ...exportPlaybackSnapshot(), status: 'paused', updatedAt: Date.now() })
        }
        set({ activeTarget: event.target, activeTargetName: name, activeTargetKind: kind })
        setRemoteOutput({
          deviceId: event.target,
          deviceName: name,
          send: (cmd) => void window.api.remote.sendCommand(event.target, cmd).catch((err) => toast(errText(err), { kind: 'error' }))
        })
        const snap = dev?.playback
        if (snap) applyRemoteSnapshot(snap)
        toast(`Playing on ${name}`)
      }
      return
    }
    case 'remote-playback': {
      if (get().activeTarget === event.deviceId) {
        const ts = typeof event.state.updatedAt === 'number' ? event.state.updatedAt : 0
        if (ts > 0 && lastRemoteSnapshotAt > 0 && ts < lastRemoteSnapshotAt) return
        if (ts > 0) lastRemoteSnapshotAt = ts
        applyRemoteSnapshot(event.state)
      }
      return
    }
    case 'remote-command': {
      // Execute remote commands when acting as local playback target, plus library rating actions on the signed-in host.
      if (
        get().activeTarget === 'desktop' ||
        event.command.type === 'loadSnapshot' ||
        event.command.type === 'setLiked' ||
        event.command.type === 'setDisliked'
      ) {
        runDesktopCommand(event.command)
      }
      return
    }
    case 'remote-sync-prompt': {
      void askChoice({
        title: `Share YouTube Music sign-in with ${event.deviceName}?`,
        body: 'This lets that paired device play ad-free and browse YouTube Music directly using your session.',
        choices: [
          { id: 'once', label: 'Allow once', primary: true },
          { id: 'always', label: 'Always allow paired devices' }
        ]
      }).then(async (choice) => {
        if (choice === 'always') await window.api.remote.setAllowSessionSync(true)
        await window.api.remote.respondSessionSync(event.deviceId, choice === 'once' || choice === 'always')
      })
      return
    }
    case 'peer-state': {
      applyPeerState(event.state)
      return
    }
    case 'peer-target': {
      const peer = get().peer
      if (!peer) return
      if (event.activeTarget === peer.deviceId && event.handoff && event.handoff.queue.length > 0) {
        if (Date.now() < suppressPeerHandoffUntil) {
          suppressPeerHandoffUntil = 0
          return
        }
        loadSnapshot(event.handoff, event.handoff.status === 'playing' || event.handoff.status === 'loading')
        toast(`Playback moved to ${peer.deviceName}`)
      } else if (event.activeTarget === 'desktop' && peer.controlMode === 'remote') {
        toast(`Playing on ${peer.connectedServerName ?? 'Remote PC'}`)
      }
      return
    }
    case 'remote-meta-action': {
      applyRemoteMetaAction(event.action)
      return
    }
    case 'remote-error': {
      toast(event.error, { kind: 'error' })
      return
    }
  }
}
