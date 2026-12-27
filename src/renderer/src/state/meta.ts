// Everything YouTube has no concept of: folders, tags, smart playlists and listening stats.
// It lives only on this computer (meta.json in the app's data folder).

import { create } from 'zustand'
import type { RemoteMetaAction, Track } from '../../../shared/types'
import { debounce, uid } from '../lib/util'

export interface Folder {
  id: string
  name: string
  open: boolean
}

export interface Tag {
  id: string
  name: string
  color: string
}

export type RuleField = 'title' | 'artist' | 'album' | 'tag' | 'playlist' | 'liked' | 'duration' | 'plays' | 'lastPlayed' | 'explicit'

export interface Rule {
  id: string
  field: RuleField
  op: string
  value: string
}

export type SmartSort = 'title' | 'artist' | 'album' | 'duration' | 'plays' | 'lastPlayed' | 'random'

export interface SmartPlaylist {
  id: string
  name: string
  match: 'all' | 'any'
  rules: Rule[]
  sort: SmartSort
  desc: boolean
  /** 0 means no limit */
  limit: number
  /** YouTube playlist this smart playlist was last saved to */
  linkedId?: string
}

export interface Stat {
  plays: number
  last: number
}

export const TAG_COLORS = ['#ff5c7a', '#ff9f43', '#ffd166', '#5ad1a0', '#4cc9f0', '#7c9cff', '#b388ff', '#f78fe6']

interface MetaState {
  folders: Folder[]
  /** sidebar item key ("pl:<id>" or "smart:<id>") -> folder id */
  placement: Record<string, string>
  tags: Tag[]
  /** videoId -> tag ids */
  trackTags: Record<string, string[]>
  smart: SmartPlaylist[]
  stats: Record<string, Stat>
  /** tracks the app has tagged or played, so they can be shown without a playlist around them */
  known: Record<string, Track>
  /** ids of library playlists/mixes the user has hidden from this app's view */
  hidden: string[]
  /** every play, oldest first. The newest PLAY_LOG_MAX are kept. */
  plays: Play[]
  /** videoId -> primary genre label (user-assigned or catalog lookup) */
  genres: Record<string, string>
}

/** One play: the song, when, and where the record came from when not from this app —
 *  't' a Google Takeout export (exact time), 'y' YouTube Music's history page (the time is
 *  only as good as its "Last week" style headings). */
export type Play = [videoId: string, time: number, source?: 't' | 'y']

const PLAY_LOG_MAX = 300000

const initial: MetaState = { folders: [], placement: {}, tags: [], trackTags: {}, smart: [], stats: {}, known: {}, hidden: [], plays: [], genres: {} }

export const useMeta = create<MetaState>(() => initial)
const set = useMeta.setState
const get = useMeta.getState

let remoteMetaHook: ((action: RemoteMetaAction) => void) | null = null
let suppressRemoteHook = false

export function registerRemoteMetaHook(fn: ((action: RemoteMetaAction) => void) | null): void {
  remoteMetaHook = fn
}

function emitMetaAction(action: RemoteMetaAction): void {
  if (!suppressRemoteHook) remoteMetaHook?.(action)
}

export async function hydrateMeta(): Promise<void> {
  const saved = (await window.api.readStore('meta')) as Partial<MetaState> | null
  if (saved && typeof saved === 'object') set({ ...initial, ...saved })
  // The play log can run to hundreds of thousands of entries, so it lives in a file of its
  // own and is only rewritten when a play is added. (It used to sit inside 'meta'.)
  const log = (await window.api.readStore('plays')) as Play[] | null
  if (Array.isArray(log)) set({ plays: log })
  const saveMeta = debounce(() => {
    const { plays: _log, ...rest } = get()
    void window.api.writeStore('meta', rest)
  }, 500)
  const savePlays = debounce(() => void window.api.writeStore('plays', get().plays), 1500)
  useMeta.subscribe((now, before) => {
    if (now.plays !== before.plays) savePlays()
    if (Object.keys(now).some((k) => k !== 'plays' && now[k as keyof MetaState] !== before[k as keyof MetaState])) saveMeta()
  })
}

/** Adds plays that happened elsewhere (a Takeout export, YouTube Music's history page).
 *  Importing the same source again replaces what it brought last time, so nothing doubles
 *  up. A play this app already recorded itself around the same moment is not added twice. */
export function importPlays(source: 't' | 'y', found: { track: Track; time: number }[]): number {
  const s = get()
  const kept = s.plays.filter((p) => p[2] !== source)
  // what is already on record: exact for Takeout (within ten minutes), by day for the rough page
  const window = source === 't' ? 600000 : 86400000
  const have = new Map<string, number[]>()
  for (const [id, time] of kept) {
    const list = have.get(id)
    if (list) list.push(time)
    else have.set(id, [time])
  }
  const added: Play[] = []
  const known = { ...s.known }
  for (const f of found) {
    const id = f.track.videoId
    if ((have.get(id) ?? []).some((t) => Math.abs(t - f.time) < window)) continue
    added.push([id, f.time, source])
    if (!known[id]) known[id] = bare(f.track)
  }
  const plays = [...kept, ...added].sort((a, b) => a[1] - b[1]).slice(-PLAY_LOG_MAX)
  // play counts and "last played" follow the fuller record, and never go down
  const count = new Map<string, { plays: number; last: number }>()
  for (const [id, time] of plays) {
    const c = count.get(id) ?? { plays: 0, last: 0 }
    c.plays++
    if (time > c.last) c.last = time
    count.set(id, c)
  }
  const stats = { ...s.stats }
  for (const [id, c] of count) {
    const old = stats[id]
    stats[id] = { plays: Math.max(old?.plays ?? 0, c.plays), last: Math.max(old?.last ?? 0, c.last) }
  }
  set({ plays, known, stats })
  return added.length
}

const bare = (t: Track): Track => {
  const { setVideoId: _drop, ...rest } = t
  return rest
}

export function remember(tracks: Track[]): void {
  const known = get().known
  let next: Record<string, Track> | null = null
  for (const t of tracks) {
    const old = known[t.videoId]
    if (old && (old.duration !== undefined || t.duration === undefined)) continue
    next ??= { ...known }
    next[t.videoId] = { ...old, ...bare(t) }
  }
  if (next) {
    set({ known: next })
    emitMetaAction({ type: 'remember', tracks: tracks.map(bare) })
  }
}

export function recordPlay(track: Track, at = Date.now()): void {
  remember([track])
  const stats = get().stats
  const old = stats[track.videoId]
  set({
    stats: { ...stats, [track.videoId]: { plays: (old?.plays ?? 0) + 1, last: Math.max(old?.last ?? 0, at) } },
    plays: [...get().plays.slice(-(PLAY_LOG_MAX - 1)), [track.videoId, at]]
  })
  emitMetaAction({ type: 'recordPlay', track: bare(track), at })
}

// ---- folders ----

export function addFolder(name: string): string {
  const folder: Folder = { id: uid(), name, open: true }
  set({ folders: [...get().folders, folder] })
  emitMetaAction({ type: 'setFolder', folder })
  return folder.id
}

export function renameFolder(id: string, name: string): void {
  let updated: Folder | undefined
  set({
    folders: get().folders.map((f) => {
      if (f.id !== id) return f
      updated = { ...f, name }
      return updated
    })
  })
  if (updated) emitMetaAction({ type: 'setFolder', folder: updated })
}

export function toggleFolder(id: string): void {
  let updated: Folder | undefined
  set({
    folders: get().folders.map((f) => {
      if (f.id !== id) return f
      updated = { ...f, open: !f.open }
      return updated
    })
  })
  if (updated) emitMetaAction({ type: 'setFolder', folder: updated })
}

export function deleteFolder(id: string): void {
  const placement = Object.fromEntries(Object.entries(get().placement).filter(([, folderId]) => folderId !== id))
  set({ folders: get().folders.filter((f) => f.id !== id), placement })
  emitMetaAction({ type: 'deleteFolder', id })
}

export function place(key: string, folderId: string | null): void {
  const placement = { ...get().placement }
  if (folderId) placement[key] = folderId
  else delete placement[key]
  set({ placement })
  emitMetaAction({ type: 'place', key, folderId })
}

// ---- tags ----

export function addTag(name: string): string {
  const tags = get().tags
  const existing = tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
  if (existing) return existing.id
  const tag: Tag = { id: uid(), name, color: TAG_COLORS[tags.length % TAG_COLORS.length] }
  set({ tags: [...tags, tag] })
  emitMetaAction({ type: 'addTag', tag })
  return tag.id
}

export function updateTag(id: string, patch: Partial<Pick<Tag, 'name' | 'color'>>): void {
  set({ tags: get().tags.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
  emitMetaAction({ type: 'updateTag', id, patch })
}

export function deleteTag(id: string): void {
  const trackTags: Record<string, string[]> = {}
  for (const [videoId, ids] of Object.entries(get().trackTags)) {
    const rest = ids.filter((t) => t !== id)
    if (rest.length) trackTags[videoId] = rest
  }
  set({ tags: get().tags.filter((t) => t.id !== id), trackTags })
  emitMetaAction({ type: 'deleteTag', id })
}

export function setTag(tracks: Track[], tagId: string, on: boolean): void {
  remember(tracks)
  const trackTags = { ...get().trackTags }
  for (const t of tracks) {
    const ids = trackTags[t.videoId] ?? []
    const has = ids.includes(tagId)
    if (on && !has) trackTags[t.videoId] = [...ids, tagId]
    else if (!on && has) {
      const rest = ids.filter((x) => x !== tagId)
      if (rest.length) trackTags[t.videoId] = rest
      else delete trackTags[t.videoId]
    }
  }
  set({ trackTags })
  emitMetaAction({ type: 'setTag', tracks: tracks.map(bare), tagId, on })
}

// ---- smart playlists ----

export function saveSmart(playlist: SmartPlaylist): void {
  const smart = get().smart
  set({ smart: smart.some((s) => s.id === playlist.id) ? smart.map((s) => (s.id === playlist.id ? playlist : s)) : [...smart, playlist] })
  emitMetaAction({ type: 'saveSmart', playlist })
}

export function deleteSmart(id: string): void {
  const placement = { ...get().placement }
  delete placement['smart:' + id]
  set({ smart: get().smart.filter((s) => s.id !== id), placement })
  emitMetaAction({ type: 'deleteSmart', id })
}

// ---- hidden playlists / mixes ----

/** Hide a library playlist or auto-generated mix from this app (kept on YouTube). */
export function hidePlaylist(id: string): void {
  if (get().hidden.includes(id)) return
  set({ hidden: [...get().hidden, id] })
  emitMetaAction({ type: 'setHidden', id, hidden: true })
}

export function unhidePlaylist(id: string): void {
  set({ hidden: get().hidden.filter((x) => x !== id) })
  emitMetaAction({ type: 'setHidden', id, hidden: false })
}

// ---- genres ----

export function setGenre(tracks: Track[], genre: string | null): void {
  remember(tracks)
  const clean = genre?.trim().slice(0, 48) ?? ''
  const genres = { ...get().genres }
  for (const t of tracks) {
    if (clean) genres[t.videoId] = clean
    else delete genres[t.videoId]
  }
  set({ genres })
  emitMetaAction({ type: 'setGenre', tracks: tracks.map(bare), genre })
}

export function mergeGenres(patch: Record<string, string>): void {
  if (Object.keys(patch).length === 0) return
  set({ genres: { ...get().genres, ...patch } })
  emitMetaAction({ type: 'mergeGenres', patch })
}

/** Applies a metadata mutation synced from a paired device without re-emitting back. */
export function applyRemoteMetaAction(action: RemoteMetaAction): void {
  suppressRemoteHook = true
  try {
    switch (action.type) {
      case 'recordPlay': {
        const at = typeof action.at === 'number' && action.at > 0 ? action.at : Date.now()
        const prevPlays = get().plays
        const duplicate = prevPlays.some(([vid, ts]) => vid === action.track.videoId && Math.abs(ts - at) < 8_000)
        if (!duplicate) recordPlay(action.track, at)
        else remember([action.track])
        return
      }
      case 'remember':
        remember(action.tracks)
        return
      case 'setFolder': {
        const folders = get().folders
        const exists = folders.some((f) => f.id === action.folder.id)
        set({
          folders: exists
            ? folders.map((f) => (f.id === action.folder.id ? action.folder : f))
            : [...folders, action.folder]
        })
        return
      }
      case 'deleteFolder':
        deleteFolder(action.id)
        return
      case 'place':
        place(action.key, action.folderId)
        return
      case 'addTag': {
        const tags = get().tags
        if (!tags.some((t) => t.id === action.tag.id)) set({ tags: [...tags, action.tag] })
        return
      }
      case 'updateTag':
        updateTag(action.id, action.patch)
        return
      case 'deleteTag':
        deleteTag(action.id)
        return
      case 'setTag':
        setTag(action.tracks, action.tagId, action.on)
        return
      case 'saveSmart':
        saveSmart(action.playlist as SmartPlaylist)
        return
      case 'deleteSmart':
        deleteSmart(action.id)
        return
      case 'setHidden':
        if (action.hidden) hidePlaylist(action.id)
        else unhidePlaylist(action.id)
        return
      case 'setGenre':
        setGenre(action.tracks, action.genre)
        return
      case 'mergeGenres':
        mergeGenres(action.patch)
        return
    }
  } finally {
    suppressRemoteHook = false
  }
}
