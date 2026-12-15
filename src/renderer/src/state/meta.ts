// Everything YouTube has no concept of: folders, tags, smart playlists and listening stats.
// It lives only on this computer (meta.json in the app's data folder).

import { create } from 'zustand'
import type { Track } from '../../../shared/types'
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
  /** every play, oldest first: [videoId, time]. The newest PLAY_LOG_MAX are kept. */
  plays: Array<[string, number]>
}

const PLAY_LOG_MAX = 20000

const initial: MetaState = { folders: [], placement: {}, tags: [], trackTags: {}, smart: [], stats: {}, known: {}, hidden: [], plays: [] }

export const useMeta = create<MetaState>(() => initial)
const set = useMeta.setState
const get = useMeta.getState

export async function hydrateMeta(): Promise<void> {
  const saved = (await window.api.readStore('meta')) as Partial<MetaState> | null
  if (saved && typeof saved === 'object') set({ ...initial, ...saved })
  useMeta.subscribe(debounce(() => void window.api.writeStore('meta', get()), 500))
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
  if (next) set({ known: next })
}

export function recordPlay(track: Track): void {
  remember([track])
  const stats = get().stats
  const old = stats[track.videoId]
  const now = Date.now()
  set({
    stats: { ...stats, [track.videoId]: { plays: (old?.plays ?? 0) + 1, last: now } },
    plays: [...get().plays.slice(-(PLAY_LOG_MAX - 1)), [track.videoId, now]]
  })
}

// ---- folders ----

export function addFolder(name: string): string {
  const folder: Folder = { id: uid(), name, open: true }
  set({ folders: [...get().folders, folder] })
  return folder.id
}

export function renameFolder(id: string, name: string): void {
  set({ folders: get().folders.map((f) => (f.id === id ? { ...f, name } : f)) })
}

export function toggleFolder(id: string): void {
  set({ folders: get().folders.map((f) => (f.id === id ? { ...f, open: !f.open } : f)) })
}

export function deleteFolder(id: string): void {
  const placement = Object.fromEntries(Object.entries(get().placement).filter(([, folderId]) => folderId !== id))
  set({ folders: get().folders.filter((f) => f.id !== id), placement })
}

export function place(key: string, folderId: string | null): void {
  const placement = { ...get().placement }
  if (folderId) placement[key] = folderId
  else delete placement[key]
  set({ placement })
}

// ---- tags ----

export function addTag(name: string): string {
  const tags = get().tags
  const existing = tags.find((t) => t.name.toLowerCase() === name.toLowerCase())
  if (existing) return existing.id
  const tag: Tag = { id: uid(), name, color: TAG_COLORS[tags.length % TAG_COLORS.length] }
  set({ tags: [...tags, tag] })
  return tag.id
}

export function updateTag(id: string, patch: Partial<Pick<Tag, 'name' | 'color'>>): void {
  set({ tags: get().tags.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
}

export function deleteTag(id: string): void {
  const trackTags: Record<string, string[]> = {}
  for (const [videoId, ids] of Object.entries(get().trackTags)) {
    const rest = ids.filter((t) => t !== id)
    if (rest.length) trackTags[videoId] = rest
  }
  set({ tags: get().tags.filter((t) => t.id !== id), trackTags })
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
}

// ---- smart playlists ----

export function saveSmart(playlist: SmartPlaylist): void {
  const smart = get().smart
  set({ smart: smart.some((s) => s.id === playlist.id) ? smart.map((s) => (s.id === playlist.id ? playlist : s)) : [...smart, playlist] })
}

export function deleteSmart(id: string): void {
  const placement = { ...get().placement }
  delete placement['smart:' + id]
  set({ smart: get().smart.filter((s) => s.id !== id), placement })
}

// ---- hidden playlists / mixes ----

/** Hide a library playlist or auto-generated mix from this app (kept on YouTube). */
export function hidePlaylist(id: string): void {
  if (get().hidden.includes(id)) return
  set({ hidden: [...get().hidden, id] })
}

export function unhidePlaylist(id: string): void {
  set({ hidden: get().hidden.filter((x) => x !== id) })
}
