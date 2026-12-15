// Deleting several playlists at once, and finding the empty ones.
//
// Deleting a playlist on YouTube cannot be undone, and the app's own copy of a playlist can be
// out of date — a playlist that was read the moment it was created looks empty here while it
// is full on the account. So nothing in this file trusts the cached copy: every playlist is
// read again from YouTube first, and the confirmation shows what each one holds right now.

import type { PlaylistDetail, Track } from '../../../shared/types'
import { askConfirm } from '../components/Dialogs'
import { LIKED, forgetPlaylists, loadPlaylist, useLibrary } from '../state/library'
import { dismissToast, toast } from '../state/ui'
import { errText, yt } from './api'
import { cx, plural } from './util'

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** How many songs YouTube's own header says the playlist has ("12 songs • 40 minutes"), when it says. */
function statedCount(detail: PlaylistDetail): number | null {
  for (const line of [detail.info, detail.subtitle]) {
    const m = line ? /(\d[\d.,   ]*)\s*(songs?|tracks?|videos?)\b/i.exec(line) : null
    if (m) return Number(m[1].replace(/\D/g, ''))
  }
  return null
}

/** Reads the given playlists again from YouTube, a few at a time. */
async function readAgain(ids: string[], label: string): Promise<void> {
  if (ids.length === 0) return
  const queue = ids.slice()
  let done = 0
  const note = toast(`${label} 0 of ${ids.length}…`, { sticky: true })
  const worker = async (): Promise<void> => {
    for (;;) {
      const id = queue.shift()
      if (!id) return
      await loadPlaylist(id, true)
      done++
      toast(`${label} ${done} of ${ids.length}…`, { sticky: true, id: note })
    }
  }
  await Promise.all([worker(), worker(), worker()])
  dismissToast(note)
}

interface Row {
  id: string
  title: string
  /** songs in it right now; null when YouTube would not show it */
  songs: number | null
  /** false when it belongs to someone else (it is only saved in the library); null when unknown */
  mine: boolean | null
}

function rowsFor(ids: string[]): Row[] {
  const s = useLibrary.getState()
  return ids.map((id) => {
    const detail = s.details[id]
    // "Not found" is how a playlist YouTube will not show comes back: no error, just nothing
    // in it. It must never be mistaken for a playlist that is empty.
    const unread = !detail || !!s.failed[id] || detail.found === false
    return {
      id,
      title: detail?.title || s.playlists.find((p) => p.id === id)?.title || 'Playlist',
      songs: unread ? null : Math.max(detail.tracks.length, statedCount(detail) ?? 0),
      mine: unread ? null : detail.editable
    }
  })
}

/** The user's own playlists that are empty on the account right now. Anything the cached copy
 *  shows as empty is read again — twice, a moment apart, because YouTube can briefly report a
 *  playlist it is still filling as empty — and only those empty both times are returned.
 *  Playlists that are someone else's, or that YouTube would not show, are never counted:
 *  those can still be removed by selecting them. */
export async function findEmptyPlaylists(candidates: string[]): Promise<string[]> {
  const cachedEmpty = (): string[] => {
    const s = useLibrary.getState()
    return candidates.filter((id) => id !== LIKED && (!s.details[id] || s.details[id].tracks.length === 0))
  }
  const emptyNow = (ids: string[]): string[] => rowsFor(ids).filter((r) => r.songs === 0 && r.mine === true).map((r) => r.id)

  const suspects = cachedEmpty()
  await readAgain(suspects, 'Checking playlists:')
  const first = emptyNow(suspects)
  if (first.length === 0) return []
  await pause(2500)
  await readAgain(first, 'Checking again:')
  return emptyNow(first)
}

/** Deletes the given playlists from the account after showing what is in each. Playlists made
 *  by someone else are removed from the library instead. Returns the ids that are gone. */
export async function deletePlaylists(ids: string[], options: { justRead?: boolean } = {}): Promise<string[]> {
  const targets = [...new Set(ids)].filter((id) => id !== LIKED)
  if (targets.length === 0) return []
  if (!options.justRead) await readAgain(targets, 'Checking what is in them:')

  const rows = rowsFor(targets)
  const full = rows.filter((r) => (r.songs ?? 0) > 0)
  const unread = rows.filter((r) => r.songs === null)
  const foreign = rows.filter((r) => r.mine === false)
  const songs = full.reduce((sum, r) => sum + (r.songs ?? 0), 0)
  const what = plural(rows.length, 'playlist')

  const ok = await askConfirm({
    title: `Delete ${what}?`,
    body: (
      <div className="bulk-confirm">
        <p>This deletes {rows.length === 1 ? 'it' : 'them'} from your YouTube account, on every device. It cannot be undone.</p>
        {full.length > 0 ? (
          <p className="bulk-warn">
            {full.length === rows.length ? (rows.length === 1 ? 'It has' : 'All of them have') : `${full.length} of them ${full.length === 1 ? 'has' : 'have'}`} songs in{' '}
            {full.length === 1 ? 'it' : 'them'}: {plural(songs, 'song')} in all.
          </p>
        ) : (
          unread.length === 0 && <p>{rows.length === 1 ? 'It is' : 'All of them are'} empty.</p>
        )}
        {unread.length > 0 && <p className="bulk-warn">{plural(unread.length, 'playlist')} could not be read, so what {unread.length === 1 ? 'it holds' : 'they hold'} is unknown.</p>}
        {foreign.length > 0 && (
          <p>
            {plural(foreign.length, 'playlist')} {foreign.length === 1 ? 'was' : 'were'} made by someone else and will only be removed from your library.
          </p>
        )}
        <ul className="bulk-list">
          {rows.map((r) => (
            <li key={r.id}>
              <span className="bulk-name">{r.title}</span>
              <span className={cx('bulk-count', (r.songs ?? 0) > 0 && 'full', r.songs === null && 'unread')}>{r.songs === null ? 'could not read' : plural(r.songs, 'song')}</span>
            </li>
          ))}
        </ul>
      </div>
    ),
    confirm: `Delete ${what}`,
    danger: true
  })
  if (!ok) return []

  const gone: string[] = []
  const failed: string[] = []
  let lastError = ''
  const note = toast(`Deleting 0 of ${rows.length}…`, { sticky: true })
  for (const r of rows) {
    try {
      if (r.mine === false) await yt.removeFromLibrary(r.id)
      else {
        try {
          await yt.playlistDelete(r.id)
        } catch (err) {
          // Ownership unknown (it would not load): it may be a saved playlist rather than ours.
          if (r.mine !== null) throw err
          await yt.removeFromLibrary(r.id)
        }
      }
      gone.push(r.id)
    } catch (err) {
      failed.push(r.title)
      lastError = errText(err)
    }
    toast(`Deleting ${gone.length + failed.length} of ${rows.length}…`, { sticky: true, id: note })
  }
  dismissToast(note)
  forgetPlaylists(gone)
  if (gone.length > 0) toast(`Deleted ${plural(gone.length, 'playlist')}`)
  if (failed.length > 0) {
    toast(`Could not delete ${failed.length === 1 ? `“${failed[0]}”` : plural(failed.length, 'playlist')}: ${lastError}`, { kind: 'error' })
  }
  return gone
}

// ---------- merging ----------

const nameKey = (title: string): string => title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/** Sets of playlists (two or more) that share a name, ignoring capitals and spacing. */
export function sameNameGroups(ids: string[]): string[][] {
  const s = useLibrary.getState()
  const byName = new Map<string, string[]>()
  for (const id of ids) {
    if (id === LIKED) continue
    const key = nameKey(s.playlists.find((p) => p.id === id)?.title ?? '')
    if (key) byName.set(key, [...(byName.get(key) ?? []), id])
  }
  return [...byName.values()].filter((group) => group.length > 1)
}

interface MergePlan {
  keep: { id: string; title: string; songs: number }
  /** the playlists folded into it, which are deleted afterwards */
  sources: { id: string; title: string; tracks: Track[] }[]
  /** songs the kept playlist does not have yet, each once */
  add: Track[]
  /** songs YouTube no longer offers, which cannot be carried over */
  dead: number
}

/** Works out one merge: the playlist with the most songs stays, and receives every song the
 *  others have that it lacks. Only the user's own, readable playlists take part. */
function planMerge(ids: string[]): MergePlan | null {
  const s = useLibrary.getState()
  const members = ids
    .filter((id) => id !== LIKED && s.details[id] && !s.failed[id] && s.details[id].found !== false && s.details[id].editable)
    .map((id) => s.details[id])
  if (members.length < 2) return null
  const keep = members.reduce((best, d) => (d.tracks.length > best.tracks.length ? d : best))
  const have = new Set(keep.tracks.map((t) => t.videoId))
  const add: Track[] = []
  let dead = 0
  const sources = members.filter((d) => d !== keep)
  for (const source of sources) {
    for (const t of source.tracks) {
      if (have.has(t.videoId)) continue
      if (t.unavailable) {
        dead++
        continue
      }
      have.add(t.videoId)
      add.push(t)
    }
  }
  return {
    keep: { id: keep.id, title: keep.title, songs: keep.tracks.length },
    sources: sources.map((d) => ({ id: d.id, title: d.title, tracks: d.tracks })),
    add,
    dead
  }
}

/** Which of these songs the playlist holds on YouTube right now. Read more than once if need
 *  be: songs that were only just added can take a moment to show up. */
async function confirmedIn(playlistId: string, wanted: string[]): Promise<Set<string>> {
  let present = new Set<string>()
  for (const wait of [0, 2000, 5000, 10000]) {
    if (wait > 0) await pause(wait)
    const detail = await loadPlaylist(playlistId, true)
    present = new Set((detail?.tracks ?? []).map((t) => t.videoId))
    if (detail && wanted.every((id) => present.has(id))) break
  }
  return present
}

/** Merges each set of playlists into one: the fullest stays and gains the songs it lacks, each
 *  once; the others are deleted — but only after their songs are confirmed to be in the one
 *  that stays. Returns how many playlists were deleted. */
export async function mergePlaylists(groups: string[][]): Promise<number> {
  await readAgain([...new Set(groups.flat())], 'Reading playlists:')
  const plans = groups.map(planMerge).filter((p): p is MergePlan => p !== null)
  if (plans.length === 0) {
    toast('Nothing to merge: it takes at least two of your own playlists that YouTube will show', { kind: 'error' })
    return 0
  }
  const removing = plans.reduce((n, p) => n + p.sources.length, 0)
  const adding = plans.reduce((n, p) => n + p.add.length, 0)
  const dead = plans.reduce((n, p) => n + p.dead, 0)
  const single = plans.length === 1

  const ok = await askConfirm({
    title: single ? `Merge ${plural(plans[0].sources.length + 1, 'playlist')} into “${plans[0].keep.title}”?` : `Merge ${plural(plans.length, 'set')} of same-named playlists?`,
    body: (
      <div className="bulk-confirm">
        <p>
          {single ? 'The playlist with the most songs stays' : 'In each set the playlist with the most songs stays'} and gets every song the{' '}
          {removing === 1 ? 'other has' : 'others have'} that it lacks, each song once. {adding === 0 ? 'Nothing needs adding: it already has them all.' : `${plural(adding, 'song')} will be added.`}
        </p>
        <p className="bulk-warn">
          Then {plural(removing, 'playlist')} {removing === 1 ? 'is' : 'are'} deleted from your YouTube account, on every device. That cannot be undone.
        </p>
        <p>A playlist is only deleted once its songs are confirmed to be in the one that stays.</p>
        {dead > 0 && <p>{plural(dead, 'song')} YouTube no longer offers cannot be carried over.</p>}
        <ul className="bulk-list">
          {plans.map((p) => (
            <li key={p.keep.id}>
              <span className="bulk-name">{p.keep.title}</span>
              <span className="bulk-count">
                {plural(p.keep.songs, 'song')}
                {p.add.length > 0 ? ` + ${p.add.length}` : ''} · deletes {p.sources.length} ({p.sources.map((x) => plural(x.tracks.length, 'song')).join(', ')})
              </span>
            </li>
          ))}
        </ul>
      </div>
    ),
    confirm: `Merge and delete ${plural(removing, 'playlist')}`,
    danger: true
  })
  if (!ok) return 0

  const gone: string[] = []
  const kept: string[] = []
  let added = 0
  let lastError = ''
  const note = toast(`Merging 0 of ${plans.length}…`, { sticky: true })
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i]
    try {
      if (p.add.length > 0) await yt.playlistAdd(p.keep.id, p.add.map((t) => t.videoId))
      const present = await confirmedIn(p.keep.id, p.add.map((t) => t.videoId))
      added += p.add.filter((t) => present.has(t.videoId)).length
      for (const source of p.sources) {
        // Safe to delete only if everything playable in it now lives in the kept playlist.
        const safe = source.tracks.every((t) => t.unavailable || present.has(t.videoId))
        if (!safe) {
          kept.push(source.title)
          continue
        }
        await yt.playlistDelete(source.id)
        gone.push(source.id)
      }
    } catch (err) {
      lastError = errText(err)
      for (const source of p.sources) if (!gone.includes(source.id)) kept.push(source.title)
    }
    toast(`Merging ${i + 1} of ${plans.length}…`, { sticky: true, id: note })
  }
  dismissToast(note)
  forgetPlaylists(gone)
  if (gone.length > 0) toast(`Merged: ${plural(added, 'song')} added, ${plural(gone.length, 'playlist')} deleted`)
  if (kept.length > 0) {
    toast(
      `${kept.length === 1 ? `“${kept[0]}” was` : `${plural(kept.length, 'playlist')} were`} left in place because not every song could be copied${lastError ? ` (${lastError})` : ''}`,
      { kind: 'error' }
    )
  }
  return gone.length
}
