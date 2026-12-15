// Screens for finding things across the whole library: every play you have made, songs that
// sit in more than one playlist, songs YouTube has pulled, and a search over your own
// playlists.

import { useMemo, useState, type ReactNode } from 'react'
import { CopyMinus, Download, History, ListMusic, Search, Wrench, X } from 'lucide-react'
import type { PlaylistDetail, Track } from '../../../shared/types'
import { Art, Spinner } from '../components/Basics'
import { askConfirm } from '../components/Dialogs'
import { trackMenu } from '../lib/actions'
import { errText, yt } from '../lib/api'
import { mapLimit, matchOnYouTube } from '../lib/match'
import { artistNames, cx, plural } from '../lib/util'
import { LIKED, loadPlaylist, removeFromPlaylist, useLibrary } from '../state/library'
import { useMeta, type Play } from '../state/meta'
import { playTracks } from '../state/player'
import { navigate, openMenu, openMenuAt, toast } from '../state/ui'
import { importFromTakeout, importFromYouTube } from '../lib/historyImport'
import { Hero, PlayButtons } from './Collection'

const hay = (t: Track): string => `${t.title}\n${artistNames(t)}\n${t.album?.name ?? ''}`.toLowerCase()

/** The user's own playlists (ones they can edit), with their songs. */
function useOwnPlaylists(): PlaylistDetail[] {
  const playlists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  return useMemo(() => playlists.map((p) => details[p.id]).filter((d): d is PlaylistDetail => !!d && d.editable && d.id !== LIKED), [playlists, details])
}

// ---------- history: every play ----------

const dayOf = (time: number): string => {
  const d = new Date(time)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dayLabel = (day: string): string => {
  const today = dayOf(Date.now())
  const yesterday = dayOf(Date.now() - 86400000)
  if (day === today) return 'Today'
  if (day === yesterday) return 'Yesterday'
  return new Date(day + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
}

export function HistoryView(): ReactNode {
  const plays = useMeta((s) => s.plays)
  const stats = useMeta((s) => s.stats)
  const known = useMeta((s) => s.known)
  const [filter, setFilter] = useState('')
  const [day, setDay] = useState('')
  const [shown, setShown] = useState(400)

  // Plays made before the app kept a full log only left "last played" behind; show those too,
  // as the one play each that is known about.
  const entries = useMemo(() => {
    const logged = new Set(plays.map(([id]) => id))
    const old: Play[] = Object.entries(stats)
      .filter(([id]) => !logged.has(id))
      .map(([id, s]) => [id, s.last])
    return [...old, ...plays].sort((a, b) => b[1] - a[1])
  }, [plays, stats])

  const q = filter.trim().toLowerCase()
  const matching = useMemo(
    () =>
      entries.filter(([id, time]) => {
        const t = known[id]
        if (!t) return false
        if (day && dayOf(time) !== day) return false
        return !q || hay(t).includes(q)
      }),
    [entries, known, q, day]
  )
  const groups = useMemo(() => {
    const out: { day: string; rows: { track: Track; time: number; rough: boolean }[] }[] = []
    for (const [id, time, source] of matching.slice(0, shown)) {
      const d = dayOf(time)
      if (out.length === 0 || out[out.length - 1].day !== d) out.push({ day: d, rows: [] })
      out[out.length - 1].rows.push({ track: known[id], time, rough: source === 'y' })
    }
    return out
  }, [matching, known, shown])
  const all = useMemo(() => matching.slice(0, shown).map(([id]) => known[id]), [matching, known, shown])

  return (
    <div className="view">
      <Hero
        artNode={
          <div className={cx('hero-art glyph history')}>
            <History size={68} />
          </div>
        }
        kind="On this computer"
        title="History"
        meta={<span>{plural(matching.length, 'play')}</span>}
      >
        <PlayButtons tracks={all} />
      </Hero>
      <div className="toolbar">
        <div className="filter">
          <Search size={15} />
          <input placeholder="Search your history" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <input className="select" type="date" aria-label="Jump to a day" value={day} max={dayOf(Date.now())} onChange={(e) => setDay(e.target.value)} />
        {day && (
          <button className="btn small" onClick={() => setDay('')}>
            <X size={14} /> All days
          </button>
        )}
        <div className="grow" />
        <button
          className="btn"
          onClick={(e) =>
            openMenuAt(e.currentTarget, [
              { label: 'From YouTube Music', icon: <Download size={15} />, hint: 'quick, rough dates', onClick: () => void importFromYouTube() },
              { label: 'From a Google Takeout file…', icon: <Download size={15} />, hint: 'every play, exact times', onClick: () => void importFromTakeout() }
            ])
          }
        >
          <Download size={15} /> Import
        </button>
      </div>
      {entries.length === 0 ? (
        <div className="empty">Songs you play in this app show up here, every play, with the day and time.</div>
      ) : groups.length === 0 ? (
        <div className="empty">{day ? 'Nothing was played that day.' : 'No plays match that search.'}</div>
      ) : (
        groups.map((g) => (
          <section key={g.day} className="history-day">
            <h2>
              {dayLabel(g.day)} <span className="muted">{plural(g.rows.length, 'play')}</span>
            </h2>
            {g.rows.map((r, i) => (
              <div
                key={r.track.videoId + r.time + i}
                className="find-row"
                role="button"
                tabIndex={0}
                onDoubleClick={() => playTracks([r.track])}
                onContextMenu={(e) => openMenu(e, trackMenu([r.track]))}
              >
                <span className="history-time" title={r.rough ? 'From YouTube Music’s history, which only says roughly when' : undefined}>
                  {r.rough ? 'around then' : new Date(r.time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </span>
                <Art src={r.track.thumb} size={36} />
                <div className="find-text">
                  <div className="find-title">{r.track.title}</div>
                  <div className="find-sub">{artistNames(r.track)}</div>
                </div>
              </div>
            ))}
          </section>
        ))
      )}
      {matching.length > shown && (
        <button className="btn" onClick={() => setShown(shown + 400)}>
          Show earlier plays
        </button>
      )}
    </div>
  )
}

// ---------- search inside the library ----------

/** Songs in the user's playlists that match the search, each with the playlists holding it. */
export function LibraryMatches(props: { q: string }): ReactNode {
  const playlists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  const [all, setAll] = useState(false)
  const found = useMemo(() => {
    const words = props.q.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) return []
    const byId = new Map<string, { track: Track; lists: { id: string; title: string }[] }>()
    for (const p of playlists) {
      const d = details[p.id]
      if (!d) continue
      for (const t of d.tracks) {
        const text = hay(t)
        if (!words.every((w) => text.includes(w))) continue
        const row = byId.get(t.videoId) ?? { track: t, lists: [] }
        if (!row.lists.some((l) => l.id === p.id)) row.lists.push({ id: p.id, title: p.id === LIKED ? 'Liked Music' : d.title })
        byId.set(t.videoId, row)
      }
    }
    return [...byId.values()]
  }, [props.q, playlists, details])
  if (found.length === 0) return null
  const rows = all ? found : found.slice(0, 6)
  return (
    <section className="shelf">
      <h2>
        In your library <span className="muted">{plural(found.length, 'song')}</span>
      </h2>
      {rows.map((r) => (
        <div key={r.track.videoId} className="find-row" role="button" tabIndex={0} onDoubleClick={() => playTracks([r.track])} onContextMenu={(e) => openMenu(e, trackMenu([r.track]))}>
          <Art src={r.track.thumb} size={36} />
          <div className="find-text">
            <div className="find-title">{r.track.title}</div>
            <div className="find-sub">{artistNames(r.track)}</div>
          </div>
          <div className="find-lists">
            {r.lists.map((l) => (
              <button key={l.id} className="list-chip" title={'Open ' + l.title} onClick={() => navigate({ name: 'playlist', id: l.id })}>
                <ListMusic size={12} /> {l.title}
              </button>
            ))}
          </div>
        </div>
      ))}
      {found.length > 6 && (
        <button className="btn small" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${found.length}`}
        </button>
      )}
    </section>
  )
}

// ---------- songs in more than one playlist ----------

export function DuplicatesView(): ReactNode {
  const own = useOwnPlaylists()
  const [filter, setFilter] = useState('')
  const rows = useMemo(() => {
    const byId = new Map<string, { track: Track; lists: { id: string; title: string; entry: Track }[] }>()
    for (const d of own) {
      for (const t of d.tracks) {
        const row = byId.get(t.videoId) ?? { track: t, lists: [] }
        if (!row.lists.some((l) => l.id === d.id)) row.lists.push({ id: d.id, title: d.title, entry: t })
        byId.set(t.videoId, row)
      }
    }
    return [...byId.values()].filter((r) => r.lists.length > 1).sort((a, b) => b.lists.length - a.lists.length || a.track.title.localeCompare(b.track.title))
  }, [own])
  const q = filter.trim().toLowerCase()
  const shown = q ? rows.filter((r) => hay(r.track).includes(q) || r.lists.some((l) => l.title.toLowerCase().includes(q))) : rows

  return (
    <div className="view">
      <Hero
        artNode={
          <div className={cx('hero-art glyph history')}>
            <CopyMinus size={68} />
          </div>
        }
        kind="Across your playlists"
        title="In more than one playlist"
        meta={<span>{plural(rows.length, 'song')}</span>}
      />
      <div className="toolbar">
        <div className="filter">
          <Search size={15} />
          <input placeholder="Filter by song or playlist" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="empty">No song is in more than one of your own playlists.</div>
      ) : (
        shown.slice(0, 500).map((r) => (
          <div key={r.track.videoId} className="find-row" onDoubleClick={() => playTracks([r.track])} onContextMenu={(e) => openMenu(e, trackMenu([r.track]))}>
            <Art src={r.track.thumb} size={36} />
            <div className="find-text">
              <div className="find-title">{r.track.title}</div>
              <div className="find-sub">{artistNames(r.track)}</div>
            </div>
            <div className="find-lists">
              {r.lists.map((l) => (
                <span key={l.id} className="list-chip">
                  <button title={'Open ' + l.title} onClick={() => navigate({ name: 'playlist', id: l.id })}>
                    {l.title}
                  </button>
                  <button aria-label={`Remove from ${l.title}`} title={`Remove from “${l.title}”`} onClick={() => void removeFromPlaylist(l.id, [l.entry])}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  )
}

// ---------- songs YouTube has pulled ----------

interface Dead {
  playlistId: string
  playlist: string
  track: Track
}

export function RepairView(): ReactNode {
  const own = useOwnPlaylists()
  const dead = useMemo(() => {
    const out: Dead[] = []
    for (const d of own) for (const t of d.tracks) if (t.unavailable && t.setVideoId) out.push({ playlistId: d.id, playlist: d.title, track: t })
    return out
  }, [own])
  const [found, setFound] = useState<Record<string, Track | null>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const key = (d: Dead): string => d.playlistId + ':' + d.track.setVideoId

  const look = async (): Promise<void> => {
    setBusy('Looking for replacements…')
    try {
      const todo = dead.filter((d) => !(key(d) in found))
      const hits = await mapLimit(todo, 3, async (d) => {
        try {
          return await matchOnYouTube({ id: '', uri: '', url: '', name: d.track.title, artists: d.track.artists.map((a) => a.name), album: d.track.album?.name, durationMs: d.track.duration ? d.track.duration * 1000 : undefined })
        } catch {
          return null
        }
      })
      const next = { ...found }
      todo.forEach((d, i) => {
        const hit = hits[i] ?? null
        // the same upload is no replacement
        next[key(d)] = hit && hit.videoId !== d.track.videoId && !hit.unavailable ? hit : null
      })
      setFound(next)
    } finally {
      setBusy(null)
    }
  }

  /** Puts the replacement where the dead song sits, then removes the dead one. Nothing is
   *  removed unless the replacement was added. */
  const replace = async (d: Dead, hit: Track): Promise<boolean> => {
    const [added] = await yt.playlistAdd(d.playlistId, [hit.videoId])
    if (!added?.setVideoId) throw new Error('YouTube did not add the replacement')
    await yt.playlistMove(d.playlistId, [{ setVideoId: added.setVideoId, before: d.track.setVideoId }])
    await yt.playlistRemove(d.playlistId, [{ videoId: d.track.videoId, setVideoId: d.track.setVideoId as string }])
    return true
  }
  const run = async (list: Dead[]): Promise<void> => {
    const pairs = list.map((d) => ({ d, hit: found[key(d)] })).filter((p): p is { d: Dead; hit: Track } => !!p.hit)
    if (pairs.length === 0) return
    if (pairs.length > 1) {
      const ok = await askConfirm({
        title: `Replace ${plural(pairs.length, 'song')}?`,
        body: 'Each unavailable song is swapped for the match shown beside it, in the same spot in its playlist, on your YouTube account.',
        confirm: `Replace ${plural(pairs.length, 'song')}`
      })
      if (!ok) return
    }
    let done = 0
    let failed = ''
    const touched = new Set<string>()
    for (const p of pairs) {
      setBusy(`Replacing ${done + 1} of ${pairs.length}…`)
      try {
        await replace(p.d, p.hit)
        done++
      } catch (err) {
        failed = errText(err)
      }
      touched.add(p.d.playlistId)
    }
    for (const id of touched) await loadPlaylist(id, true)
    setBusy(null)
    if (done > 0) toast(`Replaced ${plural(done, 'song')}`)
    if (failed) toast('Some could not be replaced: ' + failed, { kind: 'error' })
  }

  const ready = dead.filter((d) => found[key(d)])
  return (
    <div className="view">
      <Hero
        artNode={
          <div className={cx('hero-art glyph history')}>
            <Wrench size={68} />
          </div>
        }
        kind="Across your playlists"
        title="Unavailable songs"
        meta={<span>{plural(dead.length, 'song')} YouTube no longer plays</span>}
      />
      <div className="toolbar">
        <button className="btn" disabled={!!busy || dead.length === 0} onClick={() => void look()}>
          <Search size={15} /> Find replacements
        </button>
        <button className="btn" disabled={!!busy || ready.length === 0} onClick={() => void run(ready)}>
          <Wrench size={15} /> Replace all {ready.length > 0 ? `(${ready.length})` : ''}
        </button>
        {busy && <Spinner size={16} label={busy} />}
      </div>
      {dead.length === 0 ? (
        <div className="empty">Every song in your own playlists is still available.</div>
      ) : (
        dead.map((d) => {
          const hit = found[key(d)]
          return (
            <div key={key(d)} className="find-row repair">
              <Art src={d.track.thumb} size={36} />
              <div className="find-text">
                <div className="find-title dead">{d.track.title}</div>
                <div className="find-sub">
                  {artistNames(d.track)} · in {d.playlist}
                </div>
              </div>
              <div className="find-text">
                {hit ? (
                  <>
                    <div className="find-title">{hit.title}</div>
                    <div className="find-sub">
                      {artistNames(hit)}
                      {hit.album ? ' · ' + hit.album.name : ''}
                    </div>
                  </>
                ) : (
                  <div className="find-sub">{key(d) in found ? 'No confident match found' : ''}</div>
                )}
              </div>
              {hit && (
                <>
                  <button className="btn small" onClick={() => playTracks([hit])}>
                    Listen
                  </button>
                  <button className="btn small" disabled={!!busy} onClick={() => void run([d])}>
                    Replace
                  </button>
                </>
              )}
            </div>
          )
        })
      )}
      {dead.length > 0 && <TrackListNote />}
    </div>
  )
}

function TrackListNote(): ReactNode {
  return <p className="muted find-note">Matches are made on title, artist and length. Use Listen before replacing if you are not sure.</p>
}
