// Listening together: one person hosts, and everyone else's player follows theirs. Each person
// plays the songs from their own YouTube Music, so nothing but "this song, at this point" goes
// between them, and that only between people with the invite (see src/main/together.ts).
//
// The host's queue is the queue. Guests can put songs anywhere in it, and move or remove the
// ones they added. Unless the host turns it off they also have the host's controls: pause, skip,
// seek, shuffle, and moving or removing anyone's songs. The host's copy checks all of that itself.
//
// Entries are named by an id that stays with them, never by position, because the queue may
// have changed while a message was on its way. A guest's own change shows at once, and the host's
// queue, which follows a moment later, has the last word.

import { create } from 'zustand'
import type { TogetherEvent, Track } from '../../../shared/types'
import { errText } from '../lib/api'
import { artistNames, plural, uid } from '../lib/util'
import {
  clearUpcoming,
  currentItem,
  cycleRepeat,
  exactTime,
  follow,
  jumpTo,
  moveTo,
  next,
  playTracks,
  prev,
  putIn,
  removeFromQueue,
  seek,
  startFollowing,
  stopFollowing,
  takeOut,
  toggle,
  toggleShuffle,
  restoreQueue,
  toItems,
  usePlayer,
  type Place,
  type QueueItem,
  type Repeat
} from './player'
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

/** What this version can do in a room. Version 0.5 sent no number and counts as 1: it knows
 *  nothing of ids, and of places only "next" and "end". */
const API = 2
/** the most songs added in one go */
const MOST = 500

type Ask = 'toggle' | 'next' | 'prev' | 'seek' | 'jump' | 'shuffle' | 'repeat'
type Message =
  | { t: 'hello'; name: string }
  | { t: 'bye' }
  | { t: 'people'; people: Person[]; control: boolean; api: number }
  /** the songs around the current one, and where the host is in them */
  | { t: 'queue'; v: number; tracks: Track[]; ids: string[]; by: (Person | null)[]; auto: boolean[]; index: number; first: number; at: Position }
  | { t: 'at'; v: number; at: Position }
  | { t: 'add'; tracks: Track[]; ids?: string[]; next: boolean; place?: Place }
  | { t: 'ask'; action: Ask; value?: number; id?: string }
  | { t: 'remove'; ids: string[] }
  | { t: 'move'; ids: string[]; place: Place }
  | { t: 'clear' }
  /** the host turned down what `to` asked for */
  | { t: 'no'; to: string }
  | { t: 'ping'; n: number }
  | { t: 'pong'; n: number }
interface Position {
  playing: boolean
  steady: boolean
  time: number
  rate: number
  shuffle: boolean
  repeat: Repeat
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
const readId = (v: unknown): string | null => (typeof v === 'string' && /^[\w-]{6,40}$/.test(v) ? v : null)
const readIds = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, MOST) : []).map(readId).filter((id) => id !== null)
const readPerson = (raw: unknown): Person | null => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return typeof r.id === 'string' && /^[0-9a-f]{16}$/.test(r.id) ? { id: r.id, name: personName(r.name) } : null
}
function readPlace(raw: unknown): Place | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (r.at === 'next' || r.at === 'end') return { at: r.at }
  return r.at === 'spot' ? { at: 'spot', after: readId(r.after), before: readId(r.before) } : null
}
/** Songs sent with their ids, as queue entries. One without a usable id gets a new one. */
function readItems(m: Record<string, unknown>, max: number): QueueItem[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  const [ids, by, auto] = [list(m.ids), list(m.by), list(m.auto)]
  const seen = new Set<string>()
  return list(m.tracks)
    .slice(0, max)
    .flatMap((raw, i) => {
      const track = readTrack(raw)
      if (!track) return []
      const item = toItems([track], auto[i] === true)[0]
      const id = readId(ids[i])
      if (id && !seen.has(id)) item.uid = id
      seen.add(item.uid)
      const person = readPerson(by[i])
      if (person) item.by = person
      return [item]
    })
}
const readPosition = (raw: unknown): Position => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return { playing: r.playing === true, steady: r.steady === true, time: Math.max(0, number(r.time)), rate: Math.max(0.25, Math.min(2, number(r.rate, 1))), shuffle: r.shuffle === true, repeat: r.repeat === 'all' || r.repeat === 'one' ? r.repeat : 'off' }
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
  return { playing: s.status !== 'paused' && s.status !== 'idle', steady: s.status === 'playing' && !s.ad, time: exactTime(), rate: s.rate, shuffle: s.shuffle, repeat: s.repeat }
}

function sendQueue(): void {
  const s = usePlayer.getState()
  const first = Math.max(0, s.index - BEHIND)
  version++
  const part = s.queue.slice(first, s.index + AHEAD)
  send({
    t: 'queue',
    v: version,
    tracks: part.map((q) => slim(q.track)),
    ids: part.map((q) => q.uid),
    by: part.map((q) => q.by ?? null),
    auto: part.map((q) => !!q.auto),
    index: s.index - first,
    first,
    at: position()
  })
}
const sendPeople = (): void => send({ t: 'people', people: get().people, control: usePrefs.getState().guestsControl, api: API })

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
    if (now.status !== before.status || now.rate !== before.rate || now.ad !== before.ad || now.shuffle !== before.shuffle || now.repeat !== before.repeat || Math.abs(now.time - before.time) > 2) tell(false)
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
  const person = get().people.find((p) => p.id === who)
  const control = usePrefs.getState().guestsControl
  const no = (): void => {
    send({ t: 'no', to: who })
    sendQueue() // and show them how it really stands
  }
  /** The entries among these that this guest may move or remove. */
  const theirs = (ids: string[]): string[] => {
    const s = usePlayer.getState()
    const playing = currentItem(s)?.uid
    return s.queue.filter((q) => ids.includes(q.uid) && (control || (q.by?.id === who && q.uid !== playing))).map((q) => q.uid)
  }
  switch (m.t) {
    case 'hello': {
      const hello = { id: who, name: personName(m.name) }
      set({ people: [...get().people.filter((p) => p.id !== who), hello] })
      if (!person) toast(`${hello.name} joined`)
      sendPeople()
      sendQueue()
      return
    }
    case 'ping':
      send({ t: 'pong', n: number(m.n) })
      return
    case 'add': {
      if (!person) return
      const here = new Set(usePlayer.getState().queue.map((q) => q.uid))
      const items = readItems({ tracks: m.tracks, ids: m.ids }, MOST).map((q) => ({ ...q, by: person, ...(here.has(q.uid) ? { uid: uid() } : {}) }))
      if (items.length === 0) return
      if (here.size === 0) playTracks(items.map((q) => q.track))
      else putIn(items, readPlace(m.place) ?? { at: m.next === true ? 'next' : 'end' })
      toast(`${person.name} added ${items.length === 1 ? `“${items[0].track.title}”` : plural(items.length, 'song')}`)
      return
    }
    case 'remove': {
      const ids = theirs(readIds(m.ids))
      if (!person || ids.length === 0) return no()
      const first = usePlayer.getState().queue.find((q) => q.uid === ids[0])
      removeFromQueue(ids)
      toast(`${person.name} removed ${ids.length === 1 ? `“${first?.track.title}”` : plural(ids.length, 'song')}`, { id: 'removed' })
      return
    }
    case 'move': {
      const ids = theirs(readIds(m.ids))
      const place = readPlace(m.place)
      if (!person || ids.length === 0 || !place) return no()
      moveTo(ids, place)
      sendQueue() // even if that left it as it was: the guest is waiting to hear
      return
    }
    case 'clear':
      if (!person || !control) return no()
      clearUpcoming()
      toast(`${person.name} cleared what was up next`, { action: { label: 'Undo', run: () => restoreQueue() } })
      return
    case 'ask': {
      if (!person) return
      if (!control) return no()
      const value = number(m.value, -1)
      if (m.action === 'toggle') toggle()
      else if (m.action === 'next') next()
      else if (m.action === 'prev') prev()
      else if (m.action === 'seek' && value >= 0) seek(value)
      else if (m.action === 'jump') {
        const queue = usePlayer.getState().queue
        const item = m.id === undefined ? queue[value] : queue.find((q) => q.uid === m.id)
        if (item) jumpTo(item.uid)
      } else if (m.action === 'shuffle') toggleShuffle()
      else if (m.action === 'repeat') cycleRepeat()
    }
  }
}

// ---------- being a guest ----------

let hostId = ''
/** what the host's version can do */
let hostApi = 1
let heardVersion = -1
/** where the part of the queue we were sent starts in the host's queue */
let first = 0
let waiting: ReturnType<typeof setTimeout> | undefined
let pinging: ReturnType<typeof setInterval> | undefined
/** how long a message takes to get here, in seconds */
let delay = 0.1
let pinged = 0

const tell = (message: string): void => void toast(message, { id: 'together' })
/** Says why not, if the host's version or settings stand in the way. */
function blocked(needsControl: boolean): boolean {
  if (hostApi < 2) tell('The host has an older version. Once they update, guests can do that too.')
  else if (needsControl && !get().control) tell('The host has turned that off for guests')
  else return false
  return true
}
/** A change was made here ahead of the host. If nothing comes back, the next message from them
 *  no longer matches, and that makes this copy ask for the queue again. */
const unsure = (): void => void (heardVersion = -1)

/** Those of these entries a guest may touch: all of them, or only their own. */
function mine(uids: string[]): string[] {
  const s = usePlayer.getState()
  const playing = currentItem(s)?.uid
  return s.queue.filter((q) => uids.includes(q.uid) && (get().control || (q.by?.id === get().me && q.uid !== playing))).map((q) => q.uid)
}

export async function joinRoom(invite: string, name: string): Promise<void> {
  if (get().role !== 'none') leaveRoom()
  set({ busy: true })
  void setPrefs({ togetherName: name })
  try {
    const room = await window.api.together.join(invite)
    hostId = ''
    hostApi = 1
    heardVersion = -1
    delay = 0.1
    set({ role: 'guest', invite: room.invite, local: false, me: room.me, people: [], away: false })
    startFollowing({
      add: (tracks, place) => {
        const all = tracks.filter((t) => !t.unavailable)
        const list = all.slice(0, hostApi < 2 ? 100 : MOST)
        if (list.length === 0) return
        const items = toItems(list.map(slim)).map((q) => ({ ...q, by: { id: get().me, name: nameOf(get().me) } }))
        const s = usePlayer.getState()
        // an older host knows two places only; right after this song is one of them
        const after = place.at === 'next' || (place.at === 'spot' && place.after !== null && place.after === currentItem(s)?.uid)
        send({ t: 'add', tracks: items.map((q) => q.track), ids: items.map((q) => q.uid), next: after, place })
        if (hostApi >= 2 && s.queue.length > 0) {
          putIn(items, place)
          unsure()
        }
        const what = list.length === 1 ? `“${list[0].title}”${artistNames(list[0]) ? ' · ' + artistNames(list[0]) : ''}` : plural(list.length, 'song')
        const end = hostApi < 2 && place.at === 'spot' && !after ? ', at the end: the host’s older version can’t place it' : ''
        toast(`Added ${list.length < all.length ? 'the first ' : ''}${what} to the shared queue${end}`)
      },
      remove: (uids) => {
        if (blocked(false)) return
        const ids = mine(uids)
        if (ids.length === 0) return tell('You can remove the songs you added. The host has turned off the rest for guests.')
        send({ t: 'remove', ids })
        // (taking out the playing song starts another, which is for the host to say)
        takeOut(ids)
        unsure()
      },
      move: (uids, place) => {
        if (blocked(false)) return
        const ids = mine(uids)
        if (ids.length === 0) return tell('You can move the songs you added. The host has turned off the rest for guests.')
        send({ t: 'move', ids, place })
        moveTo(ids, place)
        unsure()
      },
      clearUpcoming: () => {
        if (!blocked(true)) send({ t: 'clear' })
      },
      jump: (uid) => {
        if (!get().control) return tell('The host has turned that off for guests')
        send({ t: 'ask', action: 'jump', id: uid, value: first + usePlayer.getState().queue.findIndex((q) => q.uid === uid) })
      },
      ask: (action, value) => {
        if (action === 'shuffle' || action === 'repeat' ? blocked(true) : !get().control && (tell('The host has turned that off for guests'), true)) return
        send({ t: 'ask', action, value })
      },
      refuse: () => tell('Only the host can do that'),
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
  if (m.t !== 'people' && m.t !== 'queue' && m.t !== 'at' && m.t !== 'pong' && m.t !== 'bye' && m.t !== 'no') return // for the host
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
      hostApi = number(m.api, 1)
      set({
        people: (Array.isArray(m.people) ? m.people.slice(0, 30) : []).map(readPerson).filter((p) => p !== null),
        control: m.control === true
      })
      return
    case 'queue': {
      const queue = readItems(m, 400)
      if (!Array.isArray(m.ids)) {
        // an older host sends no ids: keep the ones already given to the same songs
        const old = usePlayer.getState().queue.slice()
        for (const q of queue) {
          const i = old.findIndex((o) => o.track.videoId === q.track.videoId)
          if (i >= 0) q.uid = old.splice(i, 1)[0].uid
        }
      }
      heardVersion = number(m.v)
      first = Math.max(0, number(m.first))
      follow({ queue, index: Math.min(queue.length - 1, Math.max(-1, number(m.index, -1))), ...place(m.at) })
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
    case 'no':
      if (m.to === get().me) tell('The host did not allow that')
      return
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
