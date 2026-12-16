// Listening together: one person hosts, and everyone else's player follows theirs. Each person
// plays the songs from their own YouTube Music, so nothing but "this song, at this point" goes
// between them, and that only between people with the invite (see src/main/together.ts).
//
// The host's queue is the queue. Guests can add songs to it, and, unless the host turns that
// off, pause, skip and seek for everyone.

import { create } from 'zustand'
import type { TogetherEvent, Track } from '../../../shared/types'
import { errText } from '../lib/api'
import { artistNames, plural } from '../lib/util'
import { addToQueue, exactTime, follow, jumpTo, next, playNext, prev, seek, startFollowing, stopFollowing, toggle, usePlayer } from './player'
import { setPrefs, usePrefs } from './prefs'
import { toast } from './ui'

export interface Person {
  id: string
  name: string
}

interface TogetherState {
  role: 'none' | 'host' | 'guest'
  busy: boolean
  invite: string
  /** hosted on this computer, so for people on the same network only */
  local: boolean
  me: string
  /** everyone, the host first */
  people: Person[]
  /** guests may pause, skip and seek */
  control: boolean
  /** the connection is down and being retried */
  away: boolean
}

const NOBODY: TogetherState = { role: 'none', busy: false, invite: '', local: false, me: '', people: [], control: true, away: false }
export const useTogether = create<TogetherState>(() => NOBODY)
const set = useTogether.setState
const get = useTogether.getState

type Ask = 'toggle' | 'next' | 'prev' | 'seek' | 'jump'
type Message =
  | { t: 'hello'; name: string }
  | { t: 'bye' }
  | { t: 'people'; people: Person[]; control: boolean }
  /** the songs around the current one, and where the host is in them */
  | { t: 'queue'; v: number; tracks: Track[]; index: number; first: number; at: Position }
  | { t: 'at'; v: number; at: Position }
  | { t: 'add'; tracks: Track[]; next: boolean }
  | { t: 'ask'; action: Ask; value?: number }
  | { t: 'ping'; n: number }
  | { t: 'pong'; n: number }
interface Position {
  playing: boolean
  steady: boolean
  time: number
  rate: number
}

const send = (message: Message): void => void window.api.together.send(message).catch(() => undefined)
const nameOf = (id: string): string => get().people.find((p) => p.id === id)?.name ?? 'Someone'

// ---------- reading what others send ----------
//
// It comes from another computer, so only what is expected is copied out of it.

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const number = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const personName = (v: unknown): string => text(v, 40).trim() || 'A friend'

function readTrack(raw: unknown): Track | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof r.videoId !== 'string' || !/^[\w-]{11}$/.test(r.videoId)) return null
  const ref = (v: unknown): { name: string; id?: string } | null => {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const name = text(o.name, 200)
    return name ? { name, ...(typeof o.id === 'string' && /^[\w-]{6,64}$/.test(o.id) ? { id: o.id } : {}) } : null
  }
  const album = ref(r.album)
  const picture = text(r.thumb, 600)
  return {
    videoId: r.videoId,
    title: text(r.title, 300) || 'Untitled',
    artists: (Array.isArray(r.artists) ? r.artists.slice(0, 20) : []).map(ref).filter((a) => a !== null),
    ...(album ? { album } : {}),
    ...(number(r.duration) > 0 ? { duration: number(r.duration) } : {}),
    // pictures only from where YouTube keeps them, so a message can't make the app call elsewhere
    ...(/^https:\/\/([\w-]+\.)*(googleusercontent|ggpht|ytimg)\.com\//.test(picture) ? { thumb: picture } : {}),
    ...(r.explicit === true ? { explicit: true } : {}),
    ...(r.isVideo === true ? { isVideo: true } : {})
  }
}
const readTracks = (raw: unknown, max: number): Track[] => (Array.isArray(raw) ? raw.slice(0, max) : []).map(readTrack).filter((t) => t !== null)
const readPosition = (raw: unknown): Position => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return { playing: r.playing === true, steady: r.steady === true, time: Math.max(0, number(r.time)), rate: Math.max(0.25, Math.min(2, number(r.rate, 1))) }
}

/** A song as it is sent: what it takes to show and play it, and nothing about the sender's playlists. */
const slim = (t: Track): Track => ({ videoId: t.videoId, title: t.title, artists: t.artists, album: t.album, duration: t.duration, thumb: t.thumb, explicit: t.explicit, isVideo: t.isVideo })

// ---------- hosting ----------

const BEHIND = 5
const AHEAD = 150
let version = 0
let stopWatching: (() => void) | null = null

function position(): Position {
  const s = usePlayer.getState()
  return { playing: s.status !== 'paused' && s.status !== 'idle', steady: s.status === 'playing' && !s.ad, time: exactTime(), rate: s.rate }
}

function sendQueue(): void {
  const s = usePlayer.getState()
  const first = Math.max(0, s.index - BEHIND)
  version++
  send({ t: 'queue', v: version, tracks: s.queue.slice(first, s.index + AHEAD).map((q) => slim(q.track)), index: s.index - first, first, at: position() })
}
const sendPeople = (): void => send({ t: 'people', people: get().people, control: usePrefs.getState().guestsControl })

function watchPlayer(): () => void {
  let soon: ReturnType<typeof setTimeout> | undefined
  let queueToo = false
  const tell = (queue: boolean): void => {
    queueToo ||= queue
    // a click often changes several things in a row; send where they end up
    soon ??= setTimeout(() => {
      soon = undefined
      if (queueToo) sendQueue()
      else send({ t: 'at', v: version, at: position() })
      queueToo = false
    }, 120)
  }
  const stop = usePlayer.subscribe((now, before) => {
    if (now.queue !== before.queue || now.index !== before.index) {
      // the player fills in a song's length as it starts, which is no news to anyone
      const same = now.index === before.index && now.queue.length === before.queue.length && now.queue.every((q, i) => q.uid === before.queue[i].uid)
      if (!same) return tell(true)
    }
    if (now.status !== before.status || now.rate !== before.rate || now.ad !== before.ad || Math.abs(now.time - before.time) > 2) tell(false)
  })
  const beat = setInterval(() => tell(false), 2000)
  return () => {
    stop()
    clearInterval(beat)
    clearTimeout(soon)
  }
}

export async function openRoom(name: string, relay: string): Promise<void> {
  if (get().role !== 'none') leaveRoom()
  set({ busy: true })
  void setPrefs({ togetherName: name, relay })
  try {
    const room = await window.api.together.host(relay)
    set({ role: 'host', invite: room.invite, local: room.local, me: room.me, people: [{ id: room.me, name: personName(name) }], control: true, away: false })
    stopWatching = watchPlayer()
    sendQueue()
  } catch (err) {
    toast('Could not open a room: ' + errText(err), { kind: 'error' })
  } finally {
    set({ busy: false })
  }
}

export function allowControl(on: boolean): void {
  void setPrefs({ guestsControl: on }).then(sendPeople)
}

function hostHears(who: string, m: Record<string, unknown>): void {
  switch (m.t) {
    case 'hello': {
      const person = { id: who, name: personName(m.name) }
      const known = get().people.some((p) => p.id === who)
      set({ people: [...get().people.filter((p) => p.id !== who), person] })
      if (!known) toast(`${person.name} joined`)
      sendPeople()
      sendQueue()
      return
    }
    case 'ping':
      send({ t: 'pong', n: number(m.n) })
      return
    case 'add': {
      if (!get().people.some((p) => p.id === who)) return
      const tracks = readTracks(m.tracks, 100)
      if (tracks.length === 0) return
      if (m.next === true) playNext(tracks)
      else addToQueue(tracks, { quiet: true })
      toast(`${nameOf(who)} added ${tracks.length === 1 ? `“${tracks[0].title}”` : plural(tracks.length, 'song')}`)
      return
    }
    case 'ask': {
      if (!usePrefs.getState().guestsControl || !get().people.some((p) => p.id === who)) return
      const value = number(m.value, -1)
      if (m.action === 'toggle') toggle()
      else if (m.action === 'next') next()
      else if (m.action === 'prev') prev()
      else if (m.action === 'seek' && value >= 0) seek(value)
      else if (m.action === 'jump') {
        const item = usePlayer.getState().queue[value]
        if (item) jumpTo(item.uid)
      }
    }
  }
}

// ---------- being a guest ----------

let hostId = ''
let heardVersion = -1
/** where the part of the queue we were sent starts in the host's queue */
let first = 0
let waiting: ReturnType<typeof setTimeout> | undefined
let pinging: ReturnType<typeof setInterval> | undefined
/** how long a message takes to get here, in seconds */
let delay = 0.1
let pinged = 0

export async function joinRoom(invite: string, name: string): Promise<void> {
  if (get().role !== 'none') leaveRoom()
  set({ busy: true })
  void setPrefs({ togetherName: name })
  try {
    const room = await window.api.together.join(invite)
    hostId = ''
    heardVersion = -1
    delay = 0.1
    set({ role: 'guest', invite: room.invite, local: false, me: room.me, people: [], away: false })
    startFollowing({
      add: (tracks, after) => {
        const list = tracks.filter((t) => !t.unavailable).slice(0, 100)
        if (list.length === 0) return
        send({ t: 'add', tracks: list.map(slim), next: after })
        toast(`Added ${list.length === 1 ? `“${list[0].title}”${artistNames(list[0]) ? ' · ' + artistNames(list[0]) : ''}` : plural(list.length, 'song')} to the shared queue`)
      },
      ask: (action, value) => {
        if (!get().control) return void toast('The host is the only one who can do that', { id: 'together' })
        send({ t: 'ask', action, value: action === 'jump' && value !== undefined ? value + first : value })
      },
      refuse: () => void toast('Only the host can change that. You can add songs to the queue.', { id: 'together' }),
      leave: leaveRoom
    })
    send({ t: 'hello', name: personName(name) })
    waiting = setTimeout(() => {
      leaveRoom()
      toast('Nobody is hosting that room any more', { kind: 'error' })
    }, 10000)
    const ping = (): void => send({ t: 'ping', n: (pinged = performance.now()) })
    pinging = setInterval(ping, 20000)
    ping()
  } catch (err) {
    toast('Could not join: ' + errText(err), { kind: 'error' })
  } finally {
    set({ busy: false })
  }
}

function guestHears(who: string, m: Record<string, unknown>): void {
  if (m.t === 'hello' || m.t === 'add' || m.t === 'ask' || m.t === 'ping') return // for the host
  if (hostId && who !== hostId) return
  if (m.t === 'people' || m.t === 'queue') {
    hostId = who
    clearTimeout(waiting)
  }
  if (who !== hostId) return
  const place = (raw: unknown): Position => {
    const p = readPosition(raw)
    return p.playing && p.steady ? { ...p, time: p.time + delay * p.rate } : p
  }
  switch (m.t) {
    case 'people':
      set({
        people: (Array.isArray(m.people) ? m.people.slice(0, 30) : []).map((p: { id?: unknown; name?: unknown }) => ({ id: text(p?.id, 16), name: personName(p?.name) })),
        control: m.control === true
      })
      return
    case 'queue': {
      const tracks = readTracks(m.tracks, 400)
      heardVersion = number(m.v)
      first = Math.max(0, number(m.first))
      follow({ queue: tracks, index: Math.min(tracks.length - 1, Math.max(-1, number(m.index, -1))), ...place(m.at) })
      return
    }
    case 'at':
      if (number(m.v) === heardVersion) follow({ index: usePlayer.getState().index, ...place(m.at) })
      else send({ t: 'hello', name: personName(usePrefs.getState().togetherName) }) // missed a change: ask again
      return
    case 'pong': {
      const took = (performance.now() - pinged) / 1000
      // replies go to everyone, so it may be the answer to someone else
      if (number(m.n) === pinged && took < 5) delay = delay * 0.5 + (took / 2) * 0.5
      return
    }
    case 'bye':
      leaveRoom()
      toast('The host ended the room')
  }
}

// ---------- both ----------

export function leaveRoom(): void {
  const { role } = get()
  if (role === 'none') return
  clearTimeout(waiting)
  clearInterval(pinging)
  stopWatching?.()
  stopWatching = null
  set(NOBODY)
  if (role === 'host') {
    // let the goodbye out before closing the door
    void window.api.together
      .send({ t: 'bye' } satisfies Message)
      .catch(() => undefined)
      .then(() => {
        if (get().role === 'none' && !get().busy) void window.api.together.leave()
      })
  } else {
    stopFollowing()
    void window.api.together.leave()
  }
}

export function handleTogether(event: TogetherEvent): void {
  const { role } = get()
  if (role === 'none') return
  switch (event.kind) {
    case 'message': {
      const m = (event.message && typeof event.message === 'object' ? event.message : {}) as Record<string, unknown>
      if (role === 'host') hostHears(event.who, m)
      else guestHears(event.who, m)
      return
    }
    case 'left':
      if (role === 'host') {
        if (!get().people.some((p) => p.id === event.who)) return
        toast(`${nameOf(event.who)} left`)
        set({ people: get().people.filter((p) => p.id !== event.who) })
        sendPeople()
      } else if (event.who === hostId) {
        // perhaps only their connection: give them a little while
        clearTimeout(waiting)
        waiting = setTimeout(() => {
          leaveRoom()
          toast('The host has gone, so the room is closed')
        }, 30000)
      }
      return
    case 'away':
      set({ away: true })
      return
    case 'back':
      set({ away: false })
      if (role === 'host') {
        sendPeople()
        sendQueue()
      } else send({ t: 'hello', name: personName(usePrefs.getState().togetherName) })
      return
    case 'lost':
      leaveRoom()
      toast('Lost the connection to the room', { kind: 'error' })
  }
}

/** An invite in either form it is passed around in. */
export function isInvite(value: string): boolean {
  const t = value.trim()
  return /^https?:\/\/\S+\/join\/?#[\w-]{22}$/.test(t) || /^modernmusic:\/*together\/?\?\S+$/.test(t)
}

/** The computer an invite would connect to. */
export function inviteHost(invite: string): string {
  try {
    const u = new URL(invite.trim())
    return u.protocol === 'modernmusic:' ? new URL(u.searchParams.get('relay') ?? '').host : u.host
  } catch {
    return ''
  }
}
