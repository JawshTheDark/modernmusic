// The user's YouTube Music library. YouTube is the source of truth for playlists: every edit
// here is sent to the account straight away, and the local copy is only a cache of it.

import { create } from 'zustand'
import type { Account, PlaylistDetail, PlaylistSummary, RemoteLibrarySnapshot, Track } from '../../../shared/types'
import { errText, yt } from '../lib/api'
import { debounce, lisPositions, plural } from '../lib/util'
import { askChoice, askConfirm } from '../components/Dialogs'
import { dismissToast, navigate, toast, useUI } from './ui'
import { useMeta } from './meta'

export const LIKED = 'LM'
const STALE_MS = 6 * 60 * 60 * 1000

type Phase = 'boot' | 'needsLink' | 'notPremium' | 'ready'

interface LibraryState {
  phase: Phase
  guest: boolean
  account: Account | null
  /** the user chose to continue on an account that does not look like Premium */
  allowNonPremium: boolean
  playlists: PlaylistSummary[]
  details: Record<string, PlaylistDetail>
  loading: Record<string, boolean>
  failed: Record<string, string>
  sync: { done: number; total: number } | null
  liked: Record<string, true>
  /** songs given a thumbs down. YouTube offers no list of these, so the app remembers its own. */
  disliked: Record<string, true>
}

export const useLibrary = create<LibraryState>(() => ({
  phase: 'boot',
  guest: false,
  account: null,
  allowNonPremium: false,
  playlists: [],
  details: {},
  loading: {},
  failed: {},
  sync: null,
  liked: {},
  disliked: {}
}))
const set = useLibrary.setState
const get = useLibrary.getState

const likedMap = (detail: PlaylistDetail | undefined): Record<string, true> => {
  const out: Record<string, true> = {}
  for (const t of detail?.tracks ?? []) out[t.videoId] = true
  return out
}

export async function hydrateLibrary(): Promise<void> {
  const [saved, info] = await Promise.all([window.api.readStore('library'), window.api.info()])
  const data = saved as { playlists?: PlaylistSummary[]; details?: Record<string, PlaylistDetail>; allowNonPremium?: boolean; disliked?: Record<string, true> } | null
  set({
    guest: info.guest,
    playlists: data?.playlists ?? [],
    details: data?.details ?? {},
    allowNonPremium: data?.allowNonPremium ?? false,
    liked: likedMap(data?.details?.[LIKED]),
    disliked: data?.disliked ?? {}
  })
  // Only the user's own library is cached on disk, not every playlist they happen to open.
  useLibrary.subscribe(
    debounce(() => {
      const s = get()
      const details: Record<string, PlaylistDetail> = {}
      for (const p of s.playlists) if (s.details[p.id]) details[p.id] = s.details[p.id]
      void window.api.writeStore('library', { playlists: s.playlists, details, allowNonPremium: s.allowNonPremium, disliked: s.disliked })
    }, 1200)
  )
}

/** Called whenever the hidden YouTube Music page finishes loading. */
export async function onPageReady(loggedIn: boolean): Promise<void> {
  const s = get()
  if (!loggedIn) {
    set({ phase: s.guest ? 'ready' : 'needsLink', account: null })
    return
  }
  try {
    const account = await yt.account()
    if (!account.signedIn) {
      set({ phase: s.guest ? 'ready' : 'needsLink', account: null })
      return
    }
    const ok = account.premium || s.allowNonPremium
    set({ account, phase: ok ? 'ready' : 'notPremium' })
    if (ok) void refreshLibrary()
  } catch (err) {
    toast('Could not reach YouTube Music: ' + errText(err), { kind: 'error' })
    set({ phase: s.guest ? 'ready' : 'needsLink' })
  }
}

export function continueWithoutPremium(): void {
  set({ allowNonPremium: true, phase: 'ready' })
  void refreshLibrary()
}

/** Let the user into the app without linking a browser (search and browse work; playback
 *  falls back to YouTube's ad-supported stream, and there is no personal library). */
export function browseSignedOut(): void {
  set({ phase: 'ready' })
}

/** Populates library view state from a paired remote host desktop without marking this copy
 *  as locally signed in (used when e.g. a Surface controls or browses a main PC over Wi-Fi). */
export function applyRemoteHostLibrary(lib: RemoteLibrarySnapshot): void {
  const liked: Record<string, true> = {}
  for (const id of lib.liked) liked[id] = true
  const disliked: Record<string, true> = {}
  for (const id of lib.disliked) disliked[id] = true
  set({
    phase: 'ready',
    playlists: lib.playlists,
    details: lib.details,
    liked,
    disliked
  })
}

/** Show the browser-link screen (from the account menu). */
export function showLink(): void {
  set({ phase: 'needsLink' })
}

export async function signOut(): Promise<void> {
  set({ phase: 'boot', account: null, playlists: [], details: {}, liked: {}, disliked: {}, allowNonPremium: false })
  await window.api.link('unlink')
}

export const isSignedIn = (): boolean => !!get().account?.signedIn

// ---------- reading ----------

const inflight = new Map<string, Promise<PlaylistDetail | null>>()

export function loadPlaylist(id: string, force = false): Promise<PlaylistDetail | null> {
  const cached = get().details[id]
  if (cached && !force) return Promise.resolve(cached)
  const running = inflight.get(id)
  if (running) return running
  set((s) => ({ loading: { ...s.loading, [id]: true } }))
  const job = yt
    .playlist(id)
    .then((detail) => {
      // YouTube sometimes answers with no playlist at all — for one it will not show, or one
      // it has not finished creating. That must not replace a good copy with an empty one.
      const cached = get().details[id]
      if (detail.found === false && cached && cached.found !== false) throw new Error('YouTube did not show this playlist')
      let fixed = detail
      set((s) => {
        const failed = { ...s.failed }
        delete failed[id]
        const existing = s.playlists.find((p) => p.id === id)
        // A freshly created playlist can come back with no title yet; keep the name we already
        // have rather than showing a blank or placeholder.
        const title = detail.title || existing?.title || 'Playlist'
        fixed = detail.title ? detail : { ...detail, title }
        return {
          details: { ...s.details, [id]: fixed },
          failed,
          liked: id === LIKED ? likedMap(detail) : s.liked,
          // keep the sidebar's title and artwork in step with what YouTube now says
          playlists: s.playlists.map((p) => (p.id === id ? { ...p, title, thumb: detail.thumb ?? p.thumb } : p))
        }
      })
      return fixed
    })
    .catch((err) => {
      set((s) => ({ failed: { ...s.failed, [id]: errText(err) } }))
      return null
    })
    .finally(() => {
      inflight.delete(id)
      set((s) => {
        const loading = { ...s.loading }
        delete loading[id]
        return { loading }
      })
    })
  inflight.set(id, job)
  return job
}

let syncRun = 0

/** Fetches the playlist list, then the tracks of every playlist that is missing or stale. */
export async function refreshLibrary(force = false): Promise<void> {
  if (!isSignedIn()) return
  const run = ++syncRun
  try {
    const playlists = await yt.libraryPlaylists()
    if (run !== syncRun) return
    set({ playlists })
    const now = Date.now()
    const todo = playlists.filter((p) => {
      const d = get().details[p.id]
      // A copy that says "no songs" is always read again: it costs next to nothing when true,
      // and it may be the snapshot of a playlist taken before YouTube had filled it.
      return force || !d || d.tracks.length === 0 || now - d.fetchedAt > STALE_MS
    })
    if (todo.length === 0) return
    let done = 0
    set({ sync: { done, total: todo.length } })
    const queue = todo.slice()
    const worker = async (): Promise<void> => {
      for (;;) {
        const next = queue.shift()
        if (!next || run !== syncRun) return
        await loadPlaylist(next.id, true)
        done++
        if (run === syncRun) set({ sync: { done, total: todo.length } })
      }
    }
    await Promise.all([worker(), worker()])
  } catch (err) {
    toast('Could not load your library: ' + errText(err), { kind: 'error' })
  } finally {
    if (run === syncRun) set({ sync: null })
  }
}

/** Playlists the user can add to: their own, or not yet known to be someone else's. */
export function editablePlaylists(): PlaylistSummary[] {
  const s = get()
  return s.playlists.filter((p) => p.id !== LIKED && s.details[p.id]?.editable !== false)
}

const titleOf = (id: string): string => get().details[id]?.title ?? get().playlists.find((p) => p.id === id)?.title ?? 'playlist'

const patchTracks = (id: string, tracks: Track[]): void => {
  const detail = get().details[id]
  if (detail) set((s) => ({ details: { ...s.details, [id]: { ...detail, tracks } } }))
}

// ---------- likes ----------

export async function setLiked(track: Track, liked: boolean): Promise<void> {
  if (!isSignedIn()) {
    toast('Sign in to like songs', { kind: 'error' })
    return
  }
  const before = get()
  const map = { ...before.liked }
  if (liked) map[track.videoId] = true
  else delete map[track.videoId]
  const disliked = { ...before.disliked }
  if (liked) delete disliked[track.videoId]
  const detail = before.details[LIKED]
  const details = detail
    ? {
        ...before.details,
        [LIKED]: {
          ...detail,
          tracks: liked ? [{ ...track, setVideoId: undefined }, ...detail.tracks.filter((t) => t.videoId !== track.videoId)] : detail.tracks.filter((t) => t.videoId !== track.videoId)
        }
      }
    : before.details
  set({ liked: map, details, disliked })
  try {
    await yt.like(track.videoId, liked)
  } catch (err) {
    set({ liked: before.liked, details: before.details, disliked: before.disliked })
    toast('Could not update like: ' + errText(err), { kind: 'error' })
  }
}

/** Thumbs down (or taking it back). A thumbs down also removes the like, as it does on YouTube. */
export async function setDisliked(track: Track, disliked: boolean): Promise<void> {
  if (!isSignedIn()) {
    toast('Sign in to rate songs', { kind: 'error' })
    return
  }
  const before = get()
  const map = { ...before.disliked }
  if (disliked) map[track.videoId] = true
  else delete map[track.videoId]
  const liked = { ...before.liked }
  const likedDetail = before.details[LIKED]
  let details = before.details
  if (disliked && liked[track.videoId]) {
    delete liked[track.videoId]
    if (likedDetail) details = { ...details, [LIKED]: { ...likedDetail, tracks: likedDetail.tracks.filter((t) => t.videoId !== track.videoId) } }
  }
  set({ disliked: map, liked, details })
  try {
    if (disliked) await yt.dislike(track.videoId)
    else await yt.like(track.videoId, false)
    toast(disliked ? `Thumbs down for “${track.title}” — YouTube will recommend it less` : `Thumbs down removed from “${track.title}”`, {
      action: disliked ? { label: 'Undo', run: () => void setDisliked(track, false) } : undefined
    })
  } catch (err) {
    set({ disliked: before.disliked, liked: before.liked, details: before.details })
    toast('Could not save the rating: ' + errText(err), { kind: 'error' })
  }
}

// ---------- playlist edits (all written to YouTube) ----------

export async function addToPlaylist(playlistId: string, tracks: Track[]): Promise<void> {
  if (tracks.length === 0) return
  if (playlistId === LIKED) {
    for (const t of tracks) await setLiked(t, true)
    return
  }
  const title = titleOf(playlistId)
  let list = tracks
  const detail = get().details[playlistId]
  if (detail) {
    const have = new Set(detail.tracks.map((t) => t.videoId))
    const dupes = tracks.filter((t) => have.has(t.videoId))
    if (dupes.length > 0) {
      const answer = await askChoice({
        title: 'Already in this playlist',
        body:
          dupes.length === tracks.length
            ? `“${title}” already has ${tracks.length === 1 ? 'this song' : `all ${tracks.length} of these songs`}.`
            : `“${title}” already has ${dupes.length} of these ${tracks.length} songs.`,
        choices:
          dupes.length === tracks.length
            ? [{ id: 'all', label: 'Add anyway' }]
            : [
                { id: 'all', label: 'Add all anyway' },
                { id: 'skip', label: `Add ${tracks.length - dupes.length} new`, primary: true }
              ]
      })
      if (!answer) return
      if (answer === 'skip') list = tracks.filter((t) => !have.has(t.videoId))
    }
  }
  try {
    const added = await yt.playlistAdd(
      playlistId,
      list.map((t) => t.videoId)
    )
    const current = get().details[playlistId]
    if (current) {
      if (added.every((a) => a.setVideoId)) {
        patchTracks(playlistId, [...current.tracks, ...list.map((t, i) => ({ ...t, setVideoId: added[i].setVideoId }))])
      } else {
        void loadPlaylist(playlistId, true)
      }
    }
    const entries = added.filter((a) => a.setVideoId).map((a) => ({ videoId: a.videoId, setVideoId: a.setVideoId as string }))
    toast(`Added ${plural(list.length, 'song')} to “${title}”`, {
      action:
        entries.length === added.length
          ? {
              label: 'Undo',
              run: () => {
                const ids = new Set(entries.map((e) => e.setVideoId))
                const d = get().details[playlistId]
                if (d) patchTracks(playlistId, d.tracks.filter((t) => !t.setVideoId || !ids.has(t.setVideoId)))
                yt.playlistRemove(playlistId, entries).catch((err) => toast('Undo failed: ' + errText(err), { kind: 'error' }))
              }
            }
          : undefined
    })
  } catch (err) {
    toast(`Could not add to “${title}”: ${errText(err)}`, { kind: 'error' })
  }
}

export async function removeFromPlaylist(playlistId: string, tracks: Track[]): Promise<void> {
  if (playlistId === LIKED) {
    for (const t of tracks) await setLiked(t, false)
    return
  }
  const entries = tracks.filter((t) => t.setVideoId).map((t) => ({ videoId: t.videoId, setVideoId: t.setVideoId as string }))
  if (entries.length === 0) return
  const detail = get().details[playlistId]
  const before = detail?.tracks ?? []
  const gone = new Set(entries.map((e) => e.setVideoId))
  if (detail) patchTracks(playlistId, before.filter((t) => !t.setVideoId || !gone.has(t.setVideoId)))
  try {
    await yt.playlistRemove(playlistId, entries)
    toast(`Removed ${plural(entries.length, 'song')} from “${titleOf(playlistId)}”`, {
      action: detail ? { label: 'Undo', run: () => void restoreRemoved(playlistId, before, gone) } : undefined
    })
  } catch (err) {
    if (detail) patchTracks(playlistId, before)
    toast('Could not remove: ' + errText(err), { kind: 'error' })
  }
}

/** Undo for a removal: add the songs back, then move each to where it used to sit. */
async function restoreRemoved(playlistId: string, before: Track[], gone: Set<string>): Promise<void> {
  try {
    const removed = before.filter((t) => t.setVideoId && gone.has(t.setVideoId))
    const added = await yt.playlistAdd(
      playlistId,
      removed.map((t) => t.videoId)
    )
    const renamed = new Map<string, string>() // old entry id -> new entry id
    removed.forEach((t, i) => {
      const fresh = added[i]?.setVideoId
      if (fresh) renamed.set(t.setVideoId as string, fresh)
    })
    const moves: { setVideoId: string; before?: string }[] = []
    for (let i = before.length - 1; i >= 0; i--) {
      const entry = before[i].setVideoId
      if (!entry || !gone.has(entry)) continue
      const fresh = renamed.get(entry)
      const successor = before[i + 1]?.setVideoId
      if (!fresh || !successor) continue // was last, and re-adding already put it at the end
      moves.push({ setVideoId: fresh, before: renamed.get(successor) ?? successor })
    }
    if (moves.length > 0) await yt.playlistMove(playlistId, moves)
    await loadPlaylist(playlistId, true)
    toast('Restored')
  } catch (err) {
    void loadPlaylist(playlistId, true)
    toast('Could not fully restore: ' + errText(err), { kind: 'error' })
  }
}

/** Drag-and-drop reorder: put the given entries, in order, directly before `beforeKey` (or at the end). */
export async function moveInPlaylist(playlistId: string, keys: string[], beforeKey: string | null): Promise<void> {
  const detail = get().details[playlistId]
  if (!detail || keys.length === 0) return
  const moving = new Set(keys)
  const moved = detail.tracks.filter((t) => t.setVideoId && moving.has(t.setVideoId))
  const rest = detail.tracks.filter((t) => !t.setVideoId || !moving.has(t.setVideoId))
  const at = beforeKey ? rest.findIndex((t) => t.setVideoId === beforeKey) : -1
  const next = at < 0 ? [...rest, ...moved] : [...rest.slice(0, at), ...moved, ...rest.slice(at)]
  if (next.every((t, i) => t === detail.tracks[i])) return
  patchTracks(playlistId, next)
  try {
    await yt.playlistMove(
      playlistId,
      moved.map((t) => ({ setVideoId: t.setVideoId as string, before: at < 0 ? undefined : (beforeKey as string) }))
    )
  } catch (err) {
    patchTracks(playlistId, detail.tracks)
    toast('Could not reorder: ' + errText(err), { kind: 'error' })
  }
}

/** Rewrites the playlist's order on YouTube with as few moves as possible. */
export async function saveOrder(playlistId: string, ordered: Track[]): Promise<boolean> {
  const detail = get().details[playlistId]
  if (!detail) return false
  const position = new Map(detail.tracks.map((t, i) => [t.setVideoId, i]))
  const seq = ordered.map((t) => position.get(t.setVideoId) ?? -1)
  if (seq.includes(-1) || ordered.length !== detail.tracks.length) {
    toast('The playlist changed while sorting. Refresh and try again.', { kind: 'error' })
    return false
  }
  const keep = lisPositions(seq)
  // Walk from the end so each song's successor is already in its final place.
  const moves: { setVideoId: string; before?: string }[] = []
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (keep.has(i)) continue
    moves.push({ setVideoId: ordered[i].setVideoId as string, before: ordered[i + 1]?.setVideoId })
  }
  if (moves.length === 0) return true
  const progress = toast(`Saving new order (${plural(moves.length, 'move')})…`, { sticky: true })
  try {
    await yt.playlistMove(playlistId, moves)
    patchTracks(playlistId, ordered)
    dismissToast(progress)
    toast(`Order saved to “${detail.title}”`)
    return true
  } catch (err) {
    dismissToast(progress)
    void loadPlaylist(playlistId, true)
    toast('Could not save the order: ' + errText(err), { kind: 'error' })
    return false
  }
}

export async function removeDuplicates(playlistId: string): Promise<void> {
  const detail = get().details[playlistId]
  if (!detail) return
  const seen = new Set<string>()
  const dupes: Track[] = []
  for (const t of detail.tracks) {
    if (seen.has(t.videoId)) dupes.push(t)
    else seen.add(t.videoId)
  }
  if (dupes.length === 0) {
    toast('No duplicates found')
    return
  }
  const names = dupes.slice(0, 4).map((t) => t.title).join(', ')
  const ok = await askConfirm({
    title: `Remove ${plural(dupes.length, 'duplicate')}?`,
    body: `The first copy of each song stays. Removing: ${names}${dupes.length > 4 ? ` and ${dupes.length - 4} more` : ''}.`,
    confirm: 'Remove duplicates',
    danger: true
  })
  if (ok) await removeFromPlaylist(playlistId, dupes)
}

/** YouTube takes a moment to fill a playlist it has just created, and reading it straight away
 *  comes back with no songs. Keep reading until they show up, so a full playlist is never
 *  recorded here as an empty one. */
async function settleNewPlaylist(id: string, expected: number): Promise<void> {
  for (const pause of [0, 1500, 4000, 9000, 20000]) {
    if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause))
    if (!get().playlists.some((p) => p.id === id)) return // deleted in the meantime
    const detail = await loadPlaylist(id, true)
    if (detail && detail.found !== false && (expected === 0 || detail.tracks.length > 0)) return
  }
}

export async function createPlaylist(title: string, tracks: Track[] = [], description = ''): Promise<string | null> {
  if (!isSignedIn()) {
    toast('Sign in to create playlists', { kind: 'error' })
    return null
  }
  try {
    const seen = new Set<string>()
    const ids = tracks.map((t) => t.videoId).filter((id) => (seen.has(id) ? false : (seen.add(id), true)))
    const id = await yt.playlistCreate(title, description, 'PRIVATE', ids)
    const summary: PlaylistSummary = { id, title, subtitle: 'Playlist', thumb: tracks[0]?.thumb }
    set((s) => {
      const at = s.playlists.findIndex((p) => p.id === LIKED) + 1
      return { playlists: [...s.playlists.slice(0, at), summary, ...s.playlists.slice(at)] }
    })
    void settleNewPlaylist(id, ids.length)
    toast(`Created “${title}”${ids.length ? ` with ${plural(ids.length, 'song')}` : ''}`, {
      action: { label: 'Open', run: () => navigate({ name: 'playlist', id }) }
    })
    return id
  } catch (err) {
    toast('Could not create the playlist: ' + errText(err), { kind: 'error' })
    return null
  }
}

export async function deletePlaylist(id: string): Promise<void> {
  const title = titleOf(id)
  const ok = await askConfirm({
    title: `Delete “${title}”?`,
    body: 'This deletes the playlist from your YouTube account, on every device. It cannot be undone.',
    confirm: 'Delete playlist',
    danger: true
  })
  if (!ok) return
  try {
    await yt.playlistDelete(id)
    set((s) => {
      const details = { ...s.details }
      delete details[id]
      return { playlists: s.playlists.filter((p) => p.id !== id), details }
    })
    const placement = { ...useMeta.getState().placement }
    delete placement['pl:' + id]
    useMeta.setState({ placement })
    const route = useUI.getState().route
    if (route.name === 'playlist' && route.id === id) navigate({ name: 'library' })
    toast(`Deleted “${title}”`)
  } catch (err) {
    toast('Could not delete: ' + errText(err), { kind: 'error' })
  }
}

/** Drops playlists that no longer exist on the account from everything the app remembers. */
export function forgetPlaylists(ids: string[]): void {
  if (ids.length === 0) return
  const gone = new Set(ids)
  set((s) => {
    const details = { ...s.details }
    for (const id of gone) delete details[id]
    return { playlists: s.playlists.filter((p) => !gone.has(p.id)), details }
  })
  const meta = useMeta.getState()
  const placement = { ...meta.placement }
  for (const id of gone) delete placement['pl:' + id]
  useMeta.setState({ placement, hidden: meta.hidden.filter((x) => !gone.has(x)) })
  const route = useUI.getState().route
  if (route.name === 'playlist' && gone.has(route.id)) navigate({ name: 'library' })
}

/** Send YouTube the real "Remove from library" for a saved playlist, album or mix. */
export async function removeFromLibrary(id: string): Promise<void> {
  const title = titleOf(id)
  const ok = await askConfirm({
    title: `Remove “${title}” from your library?`,
    body: 'This asks YouTube to remove it from your account, on every device. Auto-generated mixes can come back if YouTube keeps recommending them.',
    confirm: 'Remove from library',
    danger: true
  })
  if (!ok) return
  try {
    await yt.removeFromLibrary(id)
    set((s) => {
      const details = { ...s.details }
      delete details[id]
      return { playlists: s.playlists.filter((p) => p.id !== id), details }
    })
    const meta = useMeta.getState()
    const placement = { ...meta.placement }
    delete placement['pl:' + id]
    useMeta.setState({ placement, hidden: meta.hidden.filter((x) => x !== id) })
    const route = useUI.getState().route
    if (route.name === 'playlist' && route.id === id) navigate({ name: 'library' })
    toast(`Removed “${title}” from your library`)
  } catch (err) {
    toast('Could not remove it from YouTube: ' + errText(err), { kind: 'error' })
  }
}

export async function editPlaylist(id: string, patch: { title?: string; description?: string }): Promise<void> {
  const detail = get().details[id]
  try {
    await yt.playlistEdit(id, patch)
    set((s) => ({
      details: detail ? { ...s.details, [id]: { ...detail, ...patch } } : s.details,
      playlists: s.playlists.map((p) => (p.id === id && patch.title ? { ...p, title: patch.title } : p))
    }))
  } catch (err) {
    toast('Could not save: ' + errText(err), { kind: 'error' })
  }
}
