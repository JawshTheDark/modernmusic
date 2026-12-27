// The queue belongs to this app, not to the YouTube Music page. The page's player is told
// which single video to load; when it reports the end, the next queue entry is loaded.

import { create } from 'zustand'
import type { AppEvent, NowPlayingMeta, RemoteCommand, RemotePlaybackSnapshot, Track } from '../../../shared/types'
import { errText, yt } from '../lib/api'
import { artistNames, debounce, shuffled, songKey, thumb, uid } from '../lib/util'
import { recordPlay, remember } from './meta'
import { setSpectrum, setWaveform } from '../lib/spectrum'
import { dismissToast, toast, useUI } from './ui'

export interface QueueItem {
  uid: string
  track: Track
  /** insertion order, used to undo shuffle */
  order: number
  /** added automatically by radio/autoplay */
  auto?: boolean
  /** who added it, in a shared room */
  by?: { id: string; name: string }
}

export type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering'
export type Repeat = 'off' | 'all' | 'one'

interface PlayerState {
  queue: QueueItem[]
  index: number
  status: Status
  time: number
  duration: number
  loaded: number
  volume: number
  muted: boolean
  shuffle: boolean
  repeat: Repeat
  autoplay: boolean
  ad: boolean
  engineReady: boolean
  /** playback speed, 1 = normal */
  rate: number
  /** play every song at the same loudness */
  level: boolean
  /** how one song leads into the next: -1 plain, 0 gapless, otherwise seconds of crossfade */
  blend: number
  /** epoch ms when the sleep timer pauses playback, or null */
  sleepUntil: number | null
  /** stop when the current track ends */
  sleepTrackEnd: boolean
  /** there is an earlier queue to go back to */
  canRestore: boolean
}

export const usePlayer = create<PlayerState>(() => ({
  queue: [],
  index: -1,
  status: 'idle',
  time: 0,
  duration: 0,
  loaded: 0,
  volume: 80,
  muted: false,
  shuffle: false,
  repeat: 'off',
  autoplay: true,
  ad: false,
  engineReady: false,
  rate: 1,
  level: false,
  blend: -1,
  sleepUntil: null,
  sleepTrackEnd: false,
  canRestore: false
}))
const set = usePlayer.setState
const get = usePlayer.getState

let orderCounter = 0
let countedFor: string | null = null
let errorStreak = 0
/** when the player last said anything about the current song */
let heardAt = 0
/** the last place a song was picked up again after an error */
let stumble = { uid: '', at: 0 }
let rescues = { uid: '', count: 0 }
let extending = false
let sleepHandle: ReturnType<typeof setTimeout> | null = null
// queue entries the next song has already been cued for / blended out of
let cuedFor: string | null = null
let crossedFor: string | null = null

const engine = (command: string, ...args: unknown[]): void => {
  window.api.player(command, ...args).catch((err) => toast(errText(err), { kind: 'error' }))
}

// ---------- remote phone output ("Play on Phone") ----------

export interface RemoteOutputAdapter {
  deviceId: string
  deviceName: string
  send: (command: RemoteCommand) => void
}

let remoteOutput: RemoteOutputAdapter | null = null
let remoteSeekHoldUntil = 0
let remoteVolumeHoldUntil = 0
let savedDesktop: {
  queue: QueueItem[]
  index: number
  time: number
  volume: number
  muted: boolean
  shuffle: boolean
  repeat: Repeat
  autoplay: boolean
  rate: number
} | null = null

export const isRemoteOutput = (): boolean => remoteOutput !== null

export function exportPlaybackSnapshot(): RemotePlaybackSnapshot {
  const s = get()
  return {
    status: s.status,
    queue: s.queue.slice(0, 500).map((q) => ({ uid: q.uid, track: q.track, ...(q.auto ? { auto: true } : {}) })),
    index: s.index,
    time: s.time,
    duration: s.duration,
    loaded: s.loaded,
    volume: s.volume,
    muted: s.muted,
    shuffle: s.shuffle,
    repeat: s.repeat,
    autoplay: s.autoplay,
    rate: s.rate,
    ad: s.ad,
    sleepUntil: s.sleepUntil,
    sleepTrackEnd: s.sleepTrackEnd,
    updatedAt: Date.now()
  }
}

export function loadSnapshot(snapshot: RemotePlaybackSnapshot, autoplay?: boolean): void {
  const queue: QueueItem[] = (snapshot.queue ?? []).map((q) => ({
    uid: q.uid || uid(),
    track: q.track,
    order: orderCounter++,
    ...(q.auto ? { auto: true } : {})
  }))
  const index = queue.length > 0 ? Math.max(0, Math.min(snapshot.index ?? 0, queue.length - 1)) : -1
  const shouldPlay = autoplay ?? (snapshot.status === 'playing' || snapshot.status === 'loading' || snapshot.status === 'buffering')
  set({
    queue,
    index,
    shuffle: !!snapshot.shuffle,
    repeat: snapshot.repeat === 'all' || snapshot.repeat === 'one' ? snapshot.repeat : 'off',
    autoplay: snapshot.autoplay !== false,
    rate: Math.max(0.25, Math.min(2, snapshot.rate || 1)),
    volume: Math.max(0, Math.min(100, Math.round(snapshot.volume ?? get().volume))),
    muted: !!snapshot.muted
  })
  if (index >= 0) {
    start(index, { autoplay: shouldPlay, at: Math.max(0, snapshot.time || 0) })
    engine('volume', get().volume)
    engine('mute', get().muted)
    engine('rate', get().rate)
  } else {
    engine('stop')
    set({ status: 'idle', time: 0, duration: 0, loaded: 0, ad: false })
  }
}

export function applyRemoteSnapshot(snapshot: RemotePlaybackSnapshot): void {
  if (!remoteOutput) return
  const prev = get()
  const now = Date.now()
  const queue: QueueItem[] = (snapshot.queue ?? []).map((q, i) => ({
    uid: q.uid || `rem-${i}`,
    track: q.track,
    order: i,
    ...(q.auto ? { auto: true } : {})
  }))
  const index = queue.length > 0 ? Math.max(-1, Math.min(snapshot.index ?? -1, queue.length - 1)) : -1
  set({
    queue,
    index,
    status: snapshot.status ?? 'idle',
    time: now < remoteSeekHoldUntil ? prev.time : Math.max(0, snapshot.time || 0),
    duration: Math.max(0, snapshot.duration || 0),
    loaded: Math.max(0, Math.min(1, snapshot.loaded || 0)),
    volume: now < remoteVolumeHoldUntil ? prev.volume : Math.max(0, Math.min(100, Math.round(snapshot.volume ?? 80))),
    muted: now < remoteVolumeHoldUntil ? prev.muted : !!snapshot.muted,
    shuffle: !!snapshot.shuffle,
    repeat: snapshot.repeat === 'all' || snapshot.repeat === 'one' ? snapshot.repeat : 'off',
    autoplay: snapshot.autoplay !== false,
    rate: Math.max(0.25, Math.min(2, snapshot.rate || 1)),
    ad: !!snapshot.ad,
    sleepUntil: snapshot.sleepUntil ?? null,
    sleepTrackEnd: !!snapshot.sleepTrackEnd
  })
}

export function setRemoteOutput(
  adapter: RemoteOutputAdapter | null,
  options?: { restoreSnapshot?: RemotePlaybackSnapshot; autoplay?: boolean; skipRestore?: boolean }
): void {
  if (adapter) {
    if (!remoteOutput) {
      const s = get()
      savedDesktop = {
        queue: s.queue,
        index: s.index,
        time: s.time,
        volume: s.volume,
        muted: s.muted,
        shuffle: s.shuffle,
        repeat: s.repeat,
        autoplay: s.autoplay,
        rate: s.rate
      }
    }
    engine('stop')
    remoteOutput = adapter
    return
  }
  if (!remoteOutput && !options?.restoreSnapshot) return
  remoteOutput = null
  remoteSeekHoldUntil = 0
  remoteVolumeHoldUntil = 0
  if (options?.restoreSnapshot) {
    savedDesktop = null
    loadSnapshot(options.restoreSnapshot, options.autoplay)
    return
  }
  const back = savedDesktop
  savedDesktop = null
  if (options?.skipRestore) return
  if (back) {
    set({
      queue: back.queue,
      index: back.index,
      time: back.time,
      volume: back.volume,
      muted: back.muted,
      shuffle: back.shuffle,
      repeat: back.repeat,
      autoplay: back.autoplay,
      rate: back.rate,
      status: back.index >= 0 ? 'paused' : 'idle',
      duration: back.index >= 0 ? (back.queue[back.index]?.track.duration ?? 0) : 0
    })
    if (back.index >= 0) start(back.index, { autoplay: false, at: back.time })
    else engine('stop')
  }
}

/** New queue entries for these songs. */
export const toItems = (tracks: Track[], auto = false): QueueItem[] =>
  tracks.map((track) => ({ uid: uid(), track, order: orderCounter++, ...(auto ? { auto: true } : {}) }))

const playable = (tracks: Track[]): Track[] => tracks.filter((t) => !t.unavailable)

const metaOf = (t: Track): NowPlayingMeta => ({
  title: t.title,
  artist: artistNames(t),
  album: t.album?.name,
  artwork: thumb(t.thumb, 256)
})

// ---------- listening together ----------
//
// In a room someone else hosts, this player follows theirs. The functions below that change the
// queue or the playback then pass the wish on to the host instead of acting on it.

/** Where in a queue something goes. A spot is named by its neighbours rather than by a number,
 *  so it is still the right spot if the queue has moved on by the time the host hears of it. */
export type Place = { at: 'next' } | { at: 'end' } | { at: 'spot'; after: string | null; before: string | null }

export interface Guest {
  add(tracks: Track[], place: Place): void
  remove(uids: string[]): void
  move(uids: string[], place: Place): void
  clearUpcoming(): void
  jump(uid: string): void
  ask(action: 'toggle' | 'next' | 'prev' | 'seek' | 'shuffle' | 'repeat', value?: number): void
  /** something only the host can do */
  refuse(): void
  leave(): void
}
let guest: Guest | null = null
/** what this player had before joining, to go back to afterwards */
let own: Pick<PlayerState, 'queue' | 'index' | 'time' | 'rate' | 'shuffle' | 'repeat'> | null = null

export function startFollowing(as: Guest): void {
  const { queue, index, time, rate, shuffle, repeat } = get()
  own = { queue, index, time, rate, shuffle, repeat }
  guest = as
}

export function stopFollowing(): void {
  if (!guest) return
  guest = null
  const back = own
  own = null
  steady()
  engine('stop')
  set({ queue: back?.queue ?? [], index: -1, status: 'idle', time: 0, duration: 0, loaded: 0, ad: false, shuffle: back?.shuffle ?? false, repeat: back?.repeat ?? 'off' })
  if (back && back.rate !== get().rate) {
    set({ rate: back.rate })
    engine('rate', back.rate)
  }
  if (back && back.index >= 0) start(back.index, { autoplay: false, at: back.time })
}

let tickedAt = 0
/** The position right now; the player itself only reports it four times a second. */
export function exactTime(): number {
  const s = get()
  return s.status === 'playing' && !s.ad && tickedAt > 0 ? s.time + (Math.min(2000, Date.now() - tickedAt) / 1000) * s.rate : s.time
}

export interface Shared {
  /** present when the list itself changed */
  queue?: QueueItem[]
  index: number
  playing: boolean
  /** false while the host is still loading the song, when its position means little */
  steady: boolean
  time: number
  rate: number
  shuffle: boolean
  repeat: Repeat
}

// Starting or moving within a song takes a moment, by which the host is ahead again. How long
// is learned from how far off the last correction turned out to be.
let lead = 0.3
let correctedAt = 0

// A small difference is made up by playing very slightly faster or slower, which can't be
// heard; only a large one is worth the gap that jumping makes.
const NUDGE = 0.06
let nudging: ReturnType<typeof setTimeout> | null = null

function nudge(off: number): void {
  if (nudging) clearTimeout(nudging)
  engine('rate', get().rate * (off > 0 ? 1 + NUDGE : 1 - NUDGE))
  nudging = setTimeout(steady, Math.min(4000, (Math.abs(off) / NUDGE) * 1000))
}
/** Back to the ordinary speed. */
function steady(): void {
  if (!nudging) return
  clearTimeout(nudging)
  nudging = null
  engine('rate', get().rate)
}

/** Brings this player in line with the host's. */
export function follow(to: Shared): void {
  if (!guest) return
  const before = currentItem()
  if (to.queue) set({ queue: to.queue, index: to.index })
  if (get().shuffle !== to.shuffle || get().repeat !== to.repeat) set({ shuffle: to.shuffle, repeat: to.repeat })
  const item = get().queue[to.index]
  if (!item) {
    steady()
    if (before) engine('stop')
    set({ index: -1, status: 'idle', time: 0, duration: 0 })
    return
  }
  if (get().rate !== to.rate) {
    steady()
    set({ rate: to.rate })
    engine('rate', to.rate)
  }
  if (!before || before.track.videoId !== item.track.videoId) {
    steady()
    correctedAt = Date.now()
    // The next song was made ready on the second player, so it can start at once.
    if (to.playing && to.time < 2 && before && cuedFor === before.uid + item.uid) crossTo(to.index, 0)
    else start(to.index, { autoplay: to.playing, at: to.time > 1 ? to.time + lead : 0 })
    return
  }
  if (before.uid !== item.uid) countedFor = null // the same song twice in a row is two listens
  set({ index: to.index })
  const s = get()
  if (to.playing && (s.status === 'paused' || s.status === 'idle')) {
    set({ status: 'loading' })
    engine('play')
  } else if (!to.playing && s.status !== 'paused') {
    steady()
    set({ status: 'paused' })
    engine('pause')
  }
  if (s.ad || !to.steady) return
  const off = to.time - exactTime()
  const apart = Math.abs(off)
  const since = Date.now() - correctedAt
  if (!to.playing) {
    if (apart > 0.3 && since > 1500) move(to.time)
  } else if (s.status === 'playing') {
    if (apart > 1.2 && since > 2500) {
      if (since < 20000 && apart < 5) lead = Math.max(0, Math.min(3, lead + off))
      move(to.time + lead)
    } else if (apart > 0.1 && apart <= 1.2) nudge(off)
    else steady()
  }
  function move(time: number): void {
    steady()
    correctedAt = Date.now()
    set({ time })
    engine('seek', time)
  }
}

/** Makes the song after this one ready a little ahead, so it starts when the host's does. */
function readyNext(s: PlayerState, item: QueueItem, time: number, duration: number): void {
  if (s.status !== 'playing' || duration <= 0 || duration - time > 20) return
  const next = s.queue[followingIndex(s)]
  if (!next || next.track.videoId === item.track.videoId || cuedFor === item.uid + next.uid) return
  cuedFor = item.uid + next.uid
  engine('cue', next.track.videoId, metaOf(next.track))
}

// ---------- going back to the queue before ----------

const past: { queue: QueueItem[]; index: number; time: number }[] = []

/** Remembers the queue as it is, before something replaces or empties it. */
function keepQueue(): void {
  const s = get()
  if (s.queue.length === 0) return
  past.push({ queue: s.queue, index: s.index, time: s.time })
  if (past.length > 20) past.shift()
  set({ canRestore: true })
}

/** Brings back the queue that was last replaced or cleared, at the song and place it was at. */
export function restoreQueue(options: { autoplay?: boolean } = {}): void {
  if (guest) return guest.refuse()
  if (remoteOutput) return
  const back = past.pop()
  if (!back) return
  const s = get()
  const autoplay = options.autoplay ?? (s.status === 'playing' || s.status === 'loading' || s.status === 'buffering')
  set({ canRestore: past.length > 0 })
  const item = back.queue[back.index]
  const current = currentItem(s)
  if (item && current && underway(item.track.videoId)) {
    // that song is the one playing anyway: leave it be and change what is around it
    const queue = back.queue.slice()
    queue[back.index] = { ...item, uid: current.uid }
    set({ queue, index: back.index })
    return
  }
  set({ queue: back.queue })
  start(Math.max(0, back.index), { autoplay, at: back.time })
}

export const currentItem = (s: PlayerState = get()): QueueItem | undefined => s.queue[s.index]

function start(index: number, options: { autoplay?: boolean; at?: number } = {}): void {
  if (remoteOutput) return
  const item = get().queue[index]
  if (!item) return
  const autoplay = options.autoplay !== false
  const at = options.at ?? 0
  countedFor = null
  crossedFor = null
  cuedFor = null
  heardAt = Date.now()
  set({ index, status: autoplay ? 'loading' : 'paused', time: at, duration: item.track.duration ?? 0, loaded: 0, ad: false })
  remember([item.track])
  engine('load', item.track.videoId, at, autoplay, metaOf(item.track))
}

/** Like `start`, but the song comes in on the second player while the current one fades out. */
function crossTo(index: number, seconds: number): void {
  if (remoteOutput) return
  const item = get().queue[index]
  if (!item) return
  countedFor = null
  heardAt = Date.now()
  set({ index, status: 'loading', time: 0, duration: item.track.duration ?? 0, loaded: 0, ad: false })
  remember([item.track])
  engine('cross', item.track.videoId, metaOf(item.track), seconds)
}

/** Where playback goes by itself when this song ends, or -1 when it stops or a blend makes no
 *  sense (repeating one song, a sleep timer waiting for the end, nothing queued). */
function followingIndex(s: PlayerState): number {
  if (s.repeat === 'one' || s.sleepTrackEnd) return -1
  if (s.index < s.queue.length - 1) return s.index + 1
  return s.repeat === 'all' && s.queue.length > 1 ? 0 : -1
}

/** Called as the song plays: cues the next one a little ahead, then hands over to it. */
function blendAhead(s: PlayerState, item: QueueItem, time: number, duration: number): void {
  if (s.blend < 0 || s.status !== 'playing' || duration <= 0) return
  const left = (duration - time) / (s.rate || 1)
  const fade = Math.min(s.blend, Math.max(0, duration / 3)) // a short song gets a short fade
  // radio that tops the queue up has to do so in time for there to be a next song
  if (left < 25 && s.index === s.queue.length - 1 && s.repeat === 'off' && s.autoplay && !s.sleepTrackEnd) void extendWithRadio()
  const to = followingIndex(s)
  if (to < 0) return
  const next = s.queue[to]
  if (left <= fade + 10 && cuedFor !== item.uid + next.uid) {
    cuedFor = item.uid + next.uid
    engine('cue', next.track.videoId, metaOf(next.track))
  }
  // 0.8 s early: about what the second player takes to start sounding
  if (left <= fade + 0.8 && crossedFor !== item.uid) {
    crossedFor = item.uid
    crossTo(to, fade)
  }
}

// ---------- building the queue ----------

/** Is this the song in the player right now, part-way through (playing, or paused in the middle)? */
function underway(videoId: string): boolean {
  const s = get()
  if (currentItem(s)?.track.videoId !== videoId) return false
  if (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading') return true
  return s.status === 'paused' && s.time > 0 && s.time < s.duration - 0.5
}

/** Replaces the queue and plays it. When it opens with the song that is already playing, that
 *  song carries on from where it is and only what follows it changes. `keep` says whether to do
 *  that; left out, it applies to a list, but not to one song on its own or to the list that is
 *  already queued, where the only thing the click can mean is "from the top". */
export function playTracks(tracks: Track[], at?: number, options: { shuffle?: boolean; keep?: boolean } = {}): void {
  const startIndex = at ?? 0
  // one song picked out of a list is that song; a Play button is the whole list
  if (guest) return guest.add(options.shuffle ? shuffled(tracks) : at !== undefined ? [tracks[at]] : tracks, { at: 'end' })
  if (remoteOutput) {
    const list = playable(tracks)
    if (list.length === 0) return void toast('Nothing playable here', { kind: 'error' })
    remoteOutput.send({ type: 'playTracks', tracks: list, startIndex: Math.max(0, list.indexOf(tracks[startIndex])), shuffle: options.shuffle })
    return
  }
  const list = playable(tracks)
  if (list.length === 0) {
    toast('Nothing playable here', { kind: 'error' })
    return
  }
  const wanted = tracks[startIndex]
  let first = Math.max(0, list.indexOf(wanted))
  const shuffle = options.shuffle ?? get().shuffle
  let items = toItems(list)
  if (shuffle) {
    if (options.shuffle) first = Math.floor(Math.random() * items.length)
    const head = items[first]
    items = [head, ...shuffled(items.filter((i) => i !== head))]
    first = 0
  }
  errorStreak = 0
  const old = currentItem()
  const again = alreadyQueued(list)
  const keep = options.keep ?? (list.length > 1 && !again)
  if (!again) keepQueue()
  if (keep && old && underway(items[first].track.videoId)) {
    // Same entry id, so the listen is still counted once and a fade already begun still belongs to it.
    const track = { ...items[first].track, duration: items[first].track.duration ?? old.track.duration }
    items[first] = { ...items[first], uid: old.uid, track }
    set({ queue: items, shuffle, index: first })
    if (get().status === 'paused') toggle()
    return
  }
  set({ queue: items, shuffle })
  start(first)
}

/** Whether the queue is already these songs (in any order, leaving out what radio added). */
function alreadyQueued(list: Track[]): boolean {
  const queued = get().queue.filter((q) => !q.auto).map((q) => q.track.videoId)
  if (queued.length !== list.length) return false
  const ids = new Set(queued)
  return list.every((t) => ids.has(t.videoId))
}

export function playNext(tracks: Track[]): void {
  if (guest) return guest.add(tracks, { at: 'next' })
  const list = playable(tracks)
  if (list.length === 0) return
  if (remoteOutput) {
    remoteOutput.send({ type: 'playNext', tracks: list })
    toast(list.length === 1 ? `“${list[0].title}” plays next on ${remoteOutput.deviceName}` : `${list.length} songs play next on ${remoteOutput.deviceName}`)
    return
  }
  const s = get()
  if (s.queue.length === 0) return playTracks(list)
  const queue = s.queue.slice()
  queue.splice(s.index + 1, 0, ...toItems(list))
  set({ queue })
  toast(list.length === 1 ? `“${list[0].title}” plays next` : `${list.length} songs play next`)
}

export function addToQueue(tracks: Track[], options: { quiet?: boolean } = {}): void {
  if (guest) return guest.add(tracks, { at: 'end' })
  const list = playable(tracks)
  if (list.length === 0) return
  if (remoteOutput) {
    remoteOutput.send({ type: 'addToQueue', tracks: list })
    if (!options.quiet) toast(list.length === 1 ? `Added “${list[0].title}” to ${remoteOutput.deviceName}` : `Added ${list.length} songs to ${remoteOutput.deviceName}`)
    return
  }
  const s = get()
  if (s.queue.length === 0) return playTracks(list)
  set({ queue: [...s.queue, ...toItems(list)] })
  if (!options.quiet) toast(list.length === 1 ? `Added “${list[0].title}” to the queue` : `Added ${list.length} songs to the queue`)
}

/** Plays these straight away without throwing the queue away: they go in right after the
 *  current song and playback jumps to the first of them. */
export function playNow(tracks: Track[]): void {
  if (guest) return guest.add(tracks, { at: 'next' })
  const list = playable(tracks)
  if (list.length === 0) return
  if (remoteOutput) {
    remoteOutput.send({ type: 'playNow', tracks: list })
    return
  }
  const s = get()
  if (s.queue.length === 0) return playTracks(list)
  const queue = s.queue.slice()
  const at = s.index + 1
  queue.splice(at, 0, ...toItems(list))
  errorStreak = 0
  set({ queue })
  start(at)
}

/** Insert at a queue position (used by drag and drop). */
export function insertAt(tracks: Track[], position: number): void {
  const s = get()
  const at = Math.max(0, Math.min(position, s.queue.length))
  const place: Place = { at: 'spot', after: s.queue[at - 1]?.uid ?? null, before: s.queue[at]?.uid ?? null }
  if (guest) return guest.add(tracks, place)
  const list = playable(tracks)
  if (list.length === 0) return
  if (remoteOutput) {
    remoteOutput.send({ type: 'addToQueue', tracks: list })
    return
  }
  if (s.queue.length === 0) return playTracks(list)
  putIn(toItems(list), place)
}

function resolve(queue: QueueItem[], index: number, place: Place): number {
  if (place.at === 'next') return index + 1
  if (place.at === 'end') return queue.length
  const after = place.after === null ? -1 : queue.findIndex((q) => q.uid === place.after)
  if (after >= 0) return after + 1
  const before = place.before === null ? -1 : queue.findIndex((q) => q.uid === place.before)
  return before >= 0 ? before : queue.length
}

/** Puts entries into the queue as it is here, without starting anything. */
export function putIn(items: QueueItem[], place: Place): void {
  const s = get()
  const at = resolve(s.queue, s.index, place)
  const queue = s.queue.slice()
  queue.splice(at, 0, ...items)
  set({ queue, index: at <= s.index ? s.index + items.length : s.index })
}

/** Candidates that are not already queued — by video, or as the same song in another upload
 *  (YouTube often has both an audio and a music-video version) — and not repeated among themselves. */
function fresh(existing: QueueItem[], candidates: Track[]): Track[] {
  const ids = new Set(existing.map((i) => i.track.videoId))
  const songs = new Set(existing.map((i) => songKey(i.track)))
  const out: Track[] = []
  for (const t of candidates) {
    const key = songKey(t)
    if (ids.has(t.videoId) || songs.has(key)) continue
    ids.add(t.videoId)
    songs.add(key)
    out.push(t)
  }
  return out
}

export async function startRadio(track: Track): Promise<void> {
  if (remoteOutput) {
    const out = remoteOutput
    out.send({ type: 'playTracks', tracks: [track] })
    try {
      const more = await yt.radio(track.videoId)
      if (more.length > 0 && remoteOutput === out) out.send({ type: 'addToQueue', tracks: fresh(get().queue, more) })
    } catch (err) {
      toast('Could not build a radio: ' + errText(err), { kind: 'error' })
    }
    return
  }
  playTracks([track], 0, { keep: true })
  try {
    const more = await yt.radio(track.videoId)
    const s = get()
    if (currentItem(s)?.track.videoId !== track.videoId) return
    set({ queue: [...s.queue, ...toItems(fresh(s.queue, more), true)] })
  } catch (err) {
    toast('Could not build a radio: ' + errText(err), { kind: 'error' })
  }
}

/** Build a mix in the queue. One seed behaves like a radio; several seeds (a selection, a
 *  playlist, an album) are sampled and their radios interleaved, so the mix reflects the whole
 *  set rather than one song. `append` adds the mix after what is already queued instead of
 *  replacing it. */
export async function startMix(seeds: Track[], options: { append?: boolean } = {}): Promise<void> {
  const pool = playable(seeds)
  if (pool.length === 0) {
    toast('Nothing here to build a mix from', { kind: 'error' })
    return
  }
  // in someone else's room a mix joins the queue; it can't replace it
  const append = !!guest || (!!options.append && get().queue.length > 0)
  if (!append && pool.length === 1) return startRadio(pool[0])
  let picks = pool.length === 1 ? pool : shuffled(pool).slice(0, 4)
  // If one of these songs is playing already, the mix grows out of it instead of cutting it off.
  const playing = append ? undefined : pool.find((t) => underway(t.videoId))
  if (playing) picks = [playing, ...picks.filter((t) => t.videoId !== playing.videoId)].slice(0, 4)
  const first = picks[0]
  if (!append) playTracks([first], 0, { keep: true })
  const progress = append ? toast('Building a mix…', { sticky: true }) : null
  try {
    const lists = await Promise.all(picks.map((t) => yt.radio(t.videoId).catch(() => [] as Track[])))
    if (progress) dismissToast(progress)
    const s = get()
    if (!append && currentItem(s)?.track.videoId !== first.videoId) return
    // Round-robin across the seeds' radios so no single seed dominates.
    const interleaved: Track[] = append ? [...picks] : picks.slice(1)
    const longest = lists.reduce((m, l) => Math.max(m, l.length), 0)
    for (let i = 0; i < longest; i++) for (const list of lists) if (list[i]) interleaved.push(list[i])
    const mixed = fresh(s.queue, interleaved).slice(0, 60)
    if (mixed.length === 0) {
      toast('Could not build a mix from that', { kind: 'error' })
      return
    }
    if (guest) return guest.add(mixed, { at: 'end' })
    if (remoteOutput) {
      remoteOutput.send({ type: 'addToQueue', tracks: mixed })
      toast(`Added ${mixed.length} mix songs on ${remoteOutput.deviceName}`)
      return
    }
    set({ queue: [...s.queue, ...toItems(mixed, true)] })
    toast(append ? `Added a ${mixed.length}-song mix to the queue` : `Mix ready — ${mixed.length} songs up next`)
  } catch (err) {
    if (progress) dismissToast(progress)
    toast('Could not build a mix: ' + errText(err), { kind: 'error' })
  }
}

async function extendWithRadio(): Promise<boolean> {
  if (extending) return false
  const seed = currentItem()?.track
  if (!seed) return false
  extending = true
  try {
    const more = await yt.radio(seed.videoId)
    const s = get()
    const add = fresh(s.queue, more).slice(0, 25)
    if (add.length === 0) return false
    set({ queue: [...s.queue, ...toItems(add, true)] })
    return true
  } catch {
    return false
  } finally {
    extending = false
  }
}

// ---------- transport ----------

export function next(auto = false): void {
  if (guest) return auto ? undefined : guest.ask('next')
  if (remoteOutput) {
    if (!auto) remoteOutput.send({ type: 'next' })
    return
  }
  const s = get()
  if (s.queue.length === 0) return
  if (s.index < s.queue.length - 1) return start(s.index + 1)
  if (s.repeat === 'all') return start(0)
  if (s.autoplay) {
    void extendWithRadio().then((extended) => {
      const now = get()
      if (extended && now.index === s.index) start(now.index + 1)
      else if (!extended && auto) set({ status: 'paused' })
    })
    return
  }
  if (auto) set({ status: 'paused', time: s.duration })
}

export function prev(): void {
  if (guest) return guest.ask('prev')
  if (remoteOutput) {
    remoteOutput.send({ type: 'prev' })
    return
  }
  const s = get()
  if (s.queue.length === 0) return
  if (s.time > 4 || s.index === 0) return seek(0)
  start(s.index - 1)
}

export function toggle(): void {
  if (guest) return guest.ask('toggle')
  if (remoteOutput) {
    remoteOutput.send({ type: 'toggle' })
    return
  }
  const s = get()
  if (!currentItem(s)) return
  if (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading') {
    set({ status: 'paused' })
    engine('pause')
  } else if (s.duration > 0 && s.time >= s.duration - 0.5) {
    start(s.index)
  } else {
    set({ status: 'loading' })
    engine('play')
  }
}

export function seek(seconds: number): void {
  const s = get()
  if (!currentItem(s)) return
  if (guest) return guest.ask('seek', seconds)
  if (remoteOutput) {
    const t = Math.max(0, Math.min(seconds, s.duration > 0 ? s.duration - 0.25 : seconds))
    remoteSeekHoldUntil = Date.now() + 1200
    set({ time: t })
    remoteOutput.send({ type: 'seek', time: t })
    return
  }
  const t = Math.max(0, Math.min(seconds, s.duration > 0 ? s.duration - 0.25 : seconds))
  set({ time: t })
  engine('seek', t)
}

export function setVolume(volume: number): void {
  const v = Math.max(0, Math.min(100, Math.round(volume)))
  if (remoteOutput) {
    remoteVolumeHoldUntil = Date.now() + 1200
    set({ volume: v, muted: v === 0 ? get().muted : false })
    remoteOutput.send({ type: 'volume', volume: v })
    return
  }
  if (v > 0 && get().muted) engine('mute', false) // or the second player would stay muted
  set({ volume: v, muted: v === 0 ? get().muted : false })
  engine('volume', v)
}

export function toggleMute(): void {
  const muted = !get().muted
  set({ muted })
  if (remoteOutput) {
    remoteVolumeHoldUntil = Date.now() + 1200
    remoteOutput.send({ type: 'mute', muted })
    return
  }
  engine('mute', muted)
}

export function jumpTo(itemUid: string): void {
  const i = get().queue.findIndex((q) => q.uid === itemUid)
  if (remoteOutput && i >= 0) {
    remoteOutput.send({ type: 'jump', uid: itemUid, index: i })
    return
  }
  if (i >= 0 && guest) return guest.jump(itemUid)
  if (i >= 0) start(i)
}

export function removeFromQueue(uids: string[]): void {
  if (guest) return guest.remove(uids)
  if (remoteOutput) {
    remoteOutput.send({ type: 'removeFromQueue', uids })
    return
  }
  const s = get()
  const gone = new Set(uids)
  const current = currentItem(s)
  const queue = s.queue.filter((q) => !gone.has(q.uid))
  if (current && !gone.has(current.uid)) {
    set({ queue, index: queue.indexOf(current) })
    return
  }
  // The playing entry was removed: carry on with whatever now sits in its place.
  const before = s.queue.slice(0, s.index).filter((q) => !gone.has(q.uid)).length
  const index = Math.min(before, queue.length - 1)
  set({ queue, index })
  if (index < 0) {
    engine('stop')
    set({ status: 'idle', time: 0, duration: 0 })
  } else {
    start(index, { autoplay: s.status !== 'paused' && s.status !== 'idle' })
  }
}

export function moveInQueue(uids: string[], beforeUid: string | null): void {
  if (remoteOutput) {
    remoteOutput.send({ type: 'moveInQueue', uids, beforeUid })
    return
  }
  const moving = new Set(uids)
  const rest = get().queue.filter((q) => !moving.has(q.uid))
  const at = beforeUid ? rest.findIndex((q) => q.uid === beforeUid) : -1
  const place: Place = { at: 'spot', after: rest[(at < 0 ? rest.length : at) - 1]?.uid ?? null, before: at < 0 ? null : beforeUid }
  if (guest) guest.move(uids, place)
  else moveTo(uids, place)
}

/** Moves entries within the queue as it is here. */
export function moveTo(uids: string[], place: Place): void {
  const s = get()
  const moving = new Set(uids)
  const current = currentItem(s)
  const moved = s.queue.filter((q) => moving.has(q.uid))
  const rest = s.queue.filter((q) => !moving.has(q.uid))
  // "next" counts from the song that is playing, wherever that is once the others are lifted out
  const at = resolve(rest, current ? rest.indexOf(current) : -1, place)
  const queue = [...rest.slice(0, at), ...moved, ...rest.slice(at)]
  set({ queue, index: current ? queue.indexOf(current) : s.index })
}

/** Takes out entries other than the playing one, here only. */
export function takeOut(uids: string[]): void {
  const s = get()
  const current = currentItem(s)
  const queue = s.queue.filter((q) => q === current || !uids.includes(q.uid))
  set({ queue, index: current ? queue.indexOf(current) : s.index })
}

/** Drops everything after the song that is playing. */
export function clearUpcoming(): void {
  if (guest) return guest.clearUpcoming()
  if (remoteOutput) {
    remoteOutput.send({ type: 'clearUpcoming' })
    return
  }
  const s = get()
  keepQueue()
  set({ queue: s.queue.slice(0, s.index + 1) })
}

/** Empties the queue and stops playback. The toast can put it all back. */
export function clearQueue(): void {
  if (guest) return guest.refuse()
  if (remoteOutput) {
    remoteOutput.send({ type: 'clearQueue' })
    return
  }
  const s = get()
  if (s.queue.length === 0) return
  keepQueue()
  engine('stop')
  set({ queue: [], index: -1, status: 'idle', time: 0, duration: 0, loaded: 0, ad: false })
  toast(`Cleared ${s.queue.length === 1 ? '1 song' : s.queue.length + ' songs'} from the queue`, {
    action: {
      label: 'Undo',
      run: () => {
        if (get().queue.length > 0) return // something else is playing by now
        restoreQueue({ autoplay: false }) // paused: it was stopped on purpose
      }
    }
  })
}

export function toggleShuffle(): void {
  if (guest) return guest.ask('shuffle')
  if (remoteOutput) {
    remoteOutput.send({ type: 'shuffle' })
    return
  }
  const s = get()
  const head = s.queue.slice(0, s.index + 1)
  const tail = s.queue.slice(s.index + 1)
  if (!s.shuffle) set({ shuffle: true, queue: [...head, ...shuffled(tail)] })
  else set({ shuffle: false, queue: [...head, ...tail.slice().sort((a, b) => a.order - b.order)] })
}

export function cycleRepeat(): void {
  if (guest) return guest.ask('repeat')
  if (remoteOutput) {
    remoteOutput.send({ type: 'repeat' })
    return
  }
  const order: Repeat[] = ['off', 'all', 'one']
  set({ repeat: order[(order.indexOf(get().repeat) + 1) % order.length] })
}

export const toggleAutoplay = (): void => {
  if (remoteOutput) {
    remoteOutput.send({ type: 'autoplay' })
    return
  }
  set({ autoplay: !get().autoplay })
}

export function setBlend(seconds: number): void {
  set({ blend: seconds })
}

export function setLevel(on: boolean): void {
  set({ level: on })
  engine('level', on)
}

export function setRate(value: number): void {
  if (guest) return guest.refuse()
  const rate = Math.max(0.25, Math.min(2, value))
  if (remoteOutput) {
    set({ rate })
    remoteOutput.send({ type: 'rate', rate })
    return
  }
  set({ rate })
  engine('rate', rate)
}

/** minutes until sleep, 'track' to stop at the end of this song, or null to cancel. */
export function setSleep(spec: number | 'track' | null): void {
  if (remoteOutput) {
    remoteOutput.send({ type: 'sleep', spec })
    return
  }
  if (sleepHandle) {
    clearTimeout(sleepHandle)
    sleepHandle = null
  }
  if (spec === null) {
    set({ sleepUntil: null, sleepTrackEnd: false })
    return
  }
  if (spec === 'track') {
    set({ sleepUntil: null, sleepTrackEnd: true })
    return
  }
  const ms = spec * 60000
  set({ sleepUntil: Date.now() + ms, sleepTrackEnd: false })
  sleepHandle = setTimeout(() => {
    sleepHandle = null
    set({ sleepUntil: null })
    if (guest) return guest.leave() // the host would only start it again
    const s = get()
    if (currentItem(s) && (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading')) {
      set({ status: 'paused' })
      engine('pause')
    }
  }, ms)
}

// ---------- events from the YouTube player ----------

const ERRORS: Record<number, string> = {
  2: 'YouTube rejected this video',
  5: 'This track cannot be played right now',
  100: 'This track was removed or is private',
  101: 'The owner does not allow playback here',
  150: 'The owner does not allow playback here'
}

export function handlePlayerEvent(event: AppEvent): void {
  if (remoteOutput && (event.type === 'state' || event.type === 'tick' || event.type === 'ended' || event.type === 'error')) {
    return
  }
  const s = get()
  const item = currentItem(s)
  switch (event.type) {
    case 'page': {
      set({ engineReady: event.ready })
      if (!event.ready) return
      engine('volume', s.volume)
      if (s.muted) engine('mute', true)
      if (s.rate !== 1) engine('rate', s.rate)
      if (s.level) engine('level', true)
      cuedFor = null
      crossedFor = null
      if (remoteOutput) {
        engine('stop')
        return
      }
      // A fresh page has no idea what was playing; put the current song back where it was.
      if (item) start(s.index, { autoplay: s.status === 'playing' || s.status === 'buffering' || s.status === 'loading', at: s.time })
      return
    }
    case 'state': {
      if (!item || event.videoId !== item.track.videoId) return
      heardAt = Date.now()
      if (event.state === 1) {
        errorStreak = 0
        set({ status: 'playing', duration: event.duration || s.duration })
      } else if (event.state === 2) set({ status: 'paused' })
      else if (event.state === 3 && s.status !== 'paused') set({ status: s.status === 'loading' ? 'loading' : 'buffering' })
      return
    }
    case 'tick': {
      if (!item || event.videoId !== item.track.videoId) return
      heardAt = Date.now()
      const patch: Partial<PlayerState> = { time: event.time, loaded: event.loaded, ad: event.ad }
      // it is moving, so it is playing, whether or not the word that it began came through
      if (event.state === 1 && (s.status === 'loading' || s.status === 'buffering')) patch.status = 'playing'
      if (event.duration > 0) patch.duration = event.duration
      set(patch)
      tickedAt = Date.now()
      if (event.ad) return
      if (item.track.duration === undefined && event.duration > 0) {
        const track = { ...item.track, duration: Math.round(event.duration) }
        set({ queue: get().queue.map((q) => (q.uid === item.uid ? { ...q, track } : q)) })
        remember([track])
      }
      // Count a listen once half the song (or 30 seconds) has gone by.
      if (countedFor !== item.uid && event.duration > 0 && event.time >= Math.min(30, event.duration / 2)) {
        countedFor = item.uid
        recordPlay(item.track)
      }
      if (event.state === 1) (guest ? readyNext : blendAhead)(get(), item, event.time, event.duration)
      return
    }
    case 'ended': {
      if (!item || event.videoId !== item.track.videoId) return
      if (s.sleepTrackEnd) {
        set({ sleepTrackEnd: false, status: 'paused' })
        guest?.leave()
        return
      }
      if (guest) return // the host says what comes next
      if (s.repeat === 'one') start(s.index)
      else next(true)
      return
    }
    case 'error': {
      if (!item) return
      // 5 is the player stumbling (a stream cut short, say), not YouTube saying no: pick the song
      // up where it stopped, unless that was tried just before this very spot.
      if (event.code === 5 && !(stumble.uid === item.uid && s.time < stumble.at + 5)) {
        stumble = { uid: item.uid, at: s.time }
        start(s.index, { at: s.time, autoplay: s.status !== 'paused' })
        return
      }
      toast(`Can’t play “${item.track.title}”: ${ERRORS[event.code] ?? 'playback error'}`, { kind: 'error' })
      if (guest) return
      errorStreak++
      if (errorStreak < 4 && s.index < s.queue.length - 1) start(s.index + 1)
      else set({ status: 'paused' })
      return
    }
    case 'media': {
      if (event.action === 'next') next()
      else if (event.action === 'prev') prev()
      else if (event.action === 'play') {
        if (remoteOutput) remoteOutput.send({ type: 'play' })
        else if (s.status !== 'playing' && s.status !== 'buffering' && s.status !== 'loading') toggle()
      } else if (event.action === 'pause') {
        if (remoteOutput) remoteOutput.send({ type: 'pause' })
        else if (s.status === 'playing' || s.status === 'buffering' || s.status === 'loading') toggle()
      } else toggle()
      return
    }
    case 'audio':
      setSpectrum(event.bins)
      setWaveform(event.wave ?? null)
      return
    case 'web':
      useUI.setState({ webVisible: event.visible })
      return
  }
}

/** If a song has been about to start for a long while and the player says nothing of it, asks
 *  for it again. The player page retries by itself first, so this is the last resort. */
function rescue(): void {
  if (remoteOutput || guest) return
  const s = get()
  const item = currentItem(s)
  if (!item || !s.engineReady || (s.status !== 'loading' && s.status !== 'buffering')) return
  if (Date.now() - heardAt < 20000) return
  if (rescues.uid !== item.uid) rescues = { uid: item.uid, count: 0 }
  if (rescues.count >= 3) return
  rescues.count++
  start(s.index, { at: s.time })
}

// ---------- remembering the session ----------

interface Saved {
  queue: Track[]
  index: number
  time: number
  volume: number
  muted: boolean
  shuffle: boolean
  repeat: Repeat
  autoplay: boolean
  rate: number
  level: boolean
  blend: number
  queueOpen: boolean
}

const snapshot = (): Saved => {
  const s = get()
  const mine = own ?? (remoteOutput && savedDesktop ? { ...s, ...savedDesktop } : s) // keep own desktop queue intact while controlling another device
  return {
    queue: mine.queue.slice(0, 2000).map((q) => q.track),
    index: mine.index,
    time: mine.time,
    volume: s.volume,
    muted: s.muted,
    shuffle: mine.shuffle,
    repeat: mine.repeat,
    autoplay: s.autoplay,
    rate: mine.rate,
    level: s.level,
    blend: s.blend,
    queueOpen: useUI.getState().queueOpen
  }
}

export async function hydratePlayer(): Promise<void> {
  const saved = (await window.api.readStore('session')) as Partial<Saved> | null
  if (saved && typeof saved === 'object') {
    const queue = toItems(Array.isArray(saved.queue) ? saved.queue : [])
    const index = queue.length ? Math.max(0, Math.min(saved.index ?? 0, queue.length - 1)) : -1
    set({
      queue,
      index,
      time: index >= 0 ? (saved.time ?? 0) : 0,
      duration: index >= 0 ? (queue[index].track.duration ?? 0) : 0,
      status: index >= 0 ? 'paused' : 'idle',
      volume: saved.volume ?? 80,
      muted: saved.muted ?? false,
      shuffle: saved.shuffle ?? false,
      repeat: saved.repeat ?? 'off',
      autoplay: saved.autoplay ?? true,
      rate: saved.rate ?? 1,
      level: saved.level ?? false,
      blend: typeof saved.blend === 'number' ? saved.blend : -1
    })
    if (typeof saved.queueOpen === 'boolean') useUI.setState({ queueOpen: saved.queueOpen })
  }
  const save = (): void => void window.api.writeStore('session', snapshot())
  const saveSoon = debounce(save, 800)
  usePlayer.subscribe((now, before) => {
    if (
      now.queue !== before.queue ||
      now.index !== before.index ||
      now.volume !== before.volume ||
      now.muted !== before.muted ||
      now.shuffle !== before.shuffle ||
      now.repeat !== before.repeat ||
      now.autoplay !== before.autoplay ||
      now.rate !== before.rate ||
      now.level !== before.level ||
      now.blend !== before.blend ||
      now.status !== before.status
    )
      saveSoon()
  })
  useUI.subscribe((now, before) => now.queueOpen !== before.queueOpen && saveSoon())
  setInterval(rescue, 3000)
  // Smooth remote playback progress between 1s LAN state snapshots so synced lyrics & seek bars glide smoothly.
  setInterval(() => {
    if (!remoteOutput) return
    const s = get()
    if (s.status !== 'playing' || s.ad || s.index < 0) return
    if (Date.now() < remoteSeekHoldUntil) return
    const step = 0.25 * (s.rate || 1)
    const nextTime = s.duration > 0 ? Math.min(s.duration, s.time + step) : s.time + step
    if (nextTime !== s.time) set({ time: nextTime })
  }, 250)
  // Playback position changes four times a second; saving it every few seconds is plenty.
  setInterval(() => !remoteOutput && get().status === 'playing' && save(), 5000)
}
