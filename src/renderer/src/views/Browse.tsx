// Home, search and the library overview.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, ChevronDown, CopyMinus, Eraser, Wrench, ListChecks, ListMusic, Merge, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import type { Card, HomeChip, SearchFilter, Track } from '../../../shared/types'
import { Art, CardTile, Notice, ShelfRow, Spinner } from '../components/Basics'
import { openCompare } from '../components/PlaylistCompare'
import { TrackList } from '../components/TrackList'
import { cardMenu, newPlaylistFrom, openCard, playCard } from '../lib/actions'
import { yt } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { deletePlaylists, findEmptyPlaylists, mergePlaylists, sameNameGroups } from '../lib/playlistBulk'
import { artistNames, cx, plural } from '../lib/util'
import { LIKED, useLibrary } from '../state/library'
import { useMeta } from '../state/meta'
import { usePrefs } from '../state/prefs'
import { useRemote } from '../state/remote'
import { navigate, openMenu, openMenuAt, toast } from '../state/ui'
import { openSmartEditor } from './Local'
import { LibraryMatches } from './Tools'

const trackCard = (t: Track): Card => ({ kind: 'track', id: t.videoId, title: t.title, subtitle: artistNames(t), thumb: t.thumb, track: t })

export function HomeView(): ReactNode {
  const accountName = useLibrary((s) => s.account?.name)
  const allPlaylists = useLibrary((s) => s.playlists)
  const hidden = useMeta((s) => s.hidden)
  const playlists = useMemo(() => allPlaylists.filter((p) => !hidden.includes(p.id)), [allPlaylists, hidden])
  const stats = useMeta((s) => s.stats)
  const known = useMeta((s) => s.known)
  // one of YouTube Music's moods ("Relax", "Workout", …), or the ordinary home page
  const [mood, setMood] = useState<string | null>(null)
  const { data: home, error, loading } = useAsync(() => yt.home(mood ?? undefined), [accountName, mood])
  // the mood buttons only come with the ordinary page, so keep them while a mood is showing
  const [chips, setChips] = useState<HomeChip[]>([])
  useEffect(() => {
    if (home && home.chips.length > 0) setChips(home.chips)
  }, [home])
  const shelves = home?.shelves

  const recent = useMemo(
    () =>
      Object.entries(stats)
        .sort((a, b) => b[1].last - a[1].last)
        .slice(0, 12)
        .map(([videoId]) => known[videoId])
        .filter((t): t is Track => !!t)
        .map(trackCard),
    [stats, known]
  )
  const hour = new Date().getHours()
  const greeting = hour < 5 ? 'Late night listening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const first = accountName?.split(' ')[0]

  return (
    <div className="view">
      <h1 className="page-title">
        {greeting}
        {first ? `, ${first}` : ''}
      </h1>
      {chips.length > 0 && (
        <div className="chips wrap">
          {chips.map((c) => (
            <button key={c.title} className={cx('chip', mood === c.params && 'on')} onClick={() => setMood(mood === c.params ? null : c.params)}>
              {c.title}
            </button>
          ))}
        </div>
      )}
      {!mood && recent.length > 0 && <ShelfRow shelf={{ title: 'Jump back in', items: recent }} />}
      {!mood && playlists.length > 0 && (
        <ShelfRow
          shelf={{
            title: 'Your playlists',
            items: playlists.slice(0, 14).map((p): Card => ({ kind: 'playlist', id: p.id, title: p.title, subtitle: p.subtitle, thumb: p.thumb }))
          }}
        />
      )}
      {loading && <Spinner label="Loading recommendations…" />}
      {error && <Notice title="Could not load recommendations">{error}</Notice>}
      {shelves?.map((shelf, i) => <ShelfRow key={shelf.title + i} shelf={shelf} />)}
    </div>
  )
}

const FILTERS: { id: 'all' | SearchFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'songs', label: 'Songs' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'videos', label: 'Videos' }
]

function TopResult(props: { card: Card }): ReactNode {
  const { card } = props
  return (
    <div className="top-result" role="button" tabIndex={0} onClick={() => openCard(card)} onContextMenu={(e) => openMenu(e, cardMenu(card))}>
      <Art src={card.thumb} size={96} round={card.kind === 'artist'} />
      <div className="top-text">
        <div className="hero-kind">Top result</div>
        <div className="top-title">{card.title}</div>
        {card.subtitle && <div className="card-sub">{card.subtitle}</div>}
      </div>
      <button
        className="btn primary"
        onClick={(e) => {
          e.stopPropagation()
          void playCard(card, 'play')
        }}
      >
        Play
      </button>
    </div>
  )
}

function CardGrid(props: { cards: Card[] }): ReactNode {
  return (
    <div className="grid">
      {props.cards.map((card) => (
        <CardTile key={card.kind + card.id} card={card} />
      ))}
    </div>
  )
}

export function SearchView(props: { q: string }): ReactNode {
  const [filter, setFilter] = useState<'all' | SearchFilter>('all')
  const { data, error, loading } = useAsync(() => yt.search(props.q, filter === 'all' ? undefined : filter), [props.q, filter])
  const empty = data && !data.top && data.tracks.length + data.videos.length + data.albums.length + data.artists.length + data.playlists.length === 0

  return (
    <div className="view">
      <h1 className="page-title">
        <Search size={24} /> {props.q}
      </h1>
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.id} className={cx('chip', filter === f.id && 'on')} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      {loading && <Spinner label="Searching…" />}
      {error && <Notice title="Search failed">{error}</Notice>}
      {empty && <div className="empty">Nothing found for “{props.q}”.</div>}
      {data && filter === 'all' && (
        <>
          <LibraryMatches q={props.q} />
          {data.top && <TopResult card={data.top} />}
          {data.tracks.length > 0 && (
            <section className="shelf">
              <h2>Songs</h2>
              <TrackList tracks={data.tracks} hideHeader />
            </section>
          )}
          {data.albums.length > 0 && <ShelfRow shelf={{ title: 'Albums', items: data.albums }} />}
          {data.artists.length > 0 && <ShelfRow shelf={{ title: 'Artists', items: data.artists }} />}
          {data.playlists.length > 0 && <ShelfRow shelf={{ title: 'Playlists', items: data.playlists }} />}
          {data.videos.length > 0 && (
            <section className="shelf">
              <h2>Videos</h2>
              <TrackList tracks={data.videos} hideHeader hideAlbum />
            </section>
          )}
        </>
      )}
      {data && filter === 'songs' && <TrackList tracks={data.tracks} />}
      {data && filter === 'videos' && <TrackList tracks={data.videos} hideAlbum />}
      {data && filter === 'albums' && <CardGrid cards={data.albums} />}
      {data && filter === 'artists' && <CardGrid cards={data.artists} />}
      {data && filter === 'playlists' && <CardGrid cards={data.playlists} />}
    </div>
  )
}

export function LibraryView(): ReactNode {
  const playlists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  const signedIn = useLibrary((s) => !!s.account?.signedIn)
  const canUseLibrary = signedIn || useRemote((s) => s.peer?.status === 'connected')
  const smart = useMeta((s) => s.smart)
  const hidden = useMeta((s) => s.hidden)
  const experimentalSongs = usePrefs((s) => s.experimentalSongs)
  const [filter, setFilter] = useState('')
  const q = filter.trim().toLowerCase()
  const hiddenSet = new Set(hidden)
  const shownPlaylists = playlists.filter((p) => !hiddenSet.has(p.id) && (!q || p.title.toLowerCase().includes(q)))
  const shownSmart = smart.filter((s) => !q || s.name.toLowerCase().includes(q))

  // Choosing several playlists, to delete them together. Liked Music cannot be deleted, so it
  // is never part of a selection.
  const [choosing, setChoosing] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const anchor = useRef<string | null>(null)
  const choosable = shownPlaylists.filter((p) => p.id !== LIKED).map((p) => p.id)
  const chosen = choosable.filter((id) => picked.has(id))

  const stopChoosing = (): void => {
    setChoosing(false)
    setPicked(new Set())
    anchor.current = null
  }
  const toggle = (id: string, range: boolean): void => {
    setChoosing(true)
    // Read the previous tile now: by the time React runs the update below, it has moved on.
    const from = anchor.current ? choosable.indexOf(anchor.current) : -1
    const to = choosable.indexOf(id)
    setPicked((before) => {
      const next = new Set(before)
      if (range && from >= 0 && to >= 0) {
        // Shift-click: everything between the last tile clicked and this one.
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(choosable[i])
      } else if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    anchor.current = id
  }
  const removeChosen = async (): Promise<void> => {
    setBusy(true)
    try {
      const gone = await deletePlaylists(chosen)
      if (gone.length > 0) stopChoosing()
    } finally {
      setBusy(false)
    }
  }
  const pruneEmpty = async (): Promise<void> => {
    setBusy(true)
    try {
      const empty = await findEmptyPlaylists(choosable)
      if (empty.length === 0) toast('None of these playlists are empty')
      else await deletePlaylists(empty, { justRead: true })
    } finally {
      setBusy(false)
    }
  }
  const mergeChosen = async (): Promise<void> => {
    setBusy(true)
    try {
      if ((await mergePlaylists([chosen])) > 0) stopChoosing()
    } finally {
      setBusy(false)
    }
  }
  const mergeSameNamed = async (): Promise<void> => {
    setBusy(true)
    try {
      const groups = sameNameGroups(choosable)
      if (groups.length === 0) toast('No two of these playlists share a name')
      else await mergePlaylists(groups)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!choosing) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') stopChoosing()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [choosing])

  return (
    <div className="view">
      <h1 className="page-title">Library</h1>
      <div className="toolbar">
        <div className="filter">
          <Search size={15} />
          <input placeholder="Filter playlists" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <div className="grow" />
        <button className="btn" disabled={!signedIn} onClick={() => void newPlaylistFrom([])}>
          <Plus size={15} /> New playlist
        </button>
        <button className="btn" onClick={() => openSmartEditor()}>
          <Sparkles size={15} /> New smart playlist
        </button>
        <button className="btn" onClick={openCompare}>
          <ArrowLeftRight size={15} /> Compare
        </button>
        {experimentalSongs && (
          <button className="btn" onClick={() => navigate({ name: 'songs' })}>
            <ListMusic size={15} /> Song list
          </button>
        )}
        <button className={cx('btn', choosing && 'on')} disabled={!signedIn || choosable.length === 0} title={`Choose several playlists (or ${window.api.platform === 'darwin' ? 'Cmd' : 'Ctrl'}-click one)`} onClick={() => (choosing ? stopChoosing() : setChoosing(true))}>
          <ListChecks size={15} /> {choosing ? 'Done' : 'Select'}
        </button>
        <button
          className="btn"
          disabled={!signedIn || busy || choosable.length === 0}
          onClick={(e) =>
            openMenuAt(e.currentTarget, [
              { label: 'Merge same-named playlists…', icon: <Merge size={15} />, onClick: () => void mergeSameNamed() },
              { label: 'Delete empty playlists…', icon: <Eraser size={15} />, onClick: () => void pruneEmpty() },
              { separator: true },
              { label: 'Songs in more than one playlist', icon: <CopyMinus size={15} />, onClick: () => navigate({ name: 'dupes' }) },
              { label: 'Unavailable songs…', icon: <Wrench size={15} />, onClick: () => navigate({ name: 'repair' }) }
            ])
          }
        >
          <Eraser size={15} /> Tidy up <ChevronDown size={14} />
        </button>
      </div>

      {shownSmart.length > 0 && (
        <section className="shelf">
          <h2>Smart playlists</h2>
          <div className="grid">
            {shownSmart.map((s) => (
              <div key={s.id} className="card" role="button" tabIndex={0} onClick={() => navigate({ name: 'smart', id: s.id })}>
                <div className="card-art">
                  <div className="art glyph smart">
                    <Sparkles size={48} />
                  </div>
                </div>
                <div className="card-title">{s.name}</div>
                <div className="card-sub">{plural(s.rules.length, 'rule')}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="shelf">
        <h2>Playlists</h2>
        {shownPlaylists.length === 0 ? (
          <div className="empty">
            <ListMusic size={22} /> {canUseLibrary ? (q ? 'No playlists match.' : 'Your YouTube Music playlists will appear here.') : 'Sign in to see your playlists.'}
          </div>
        ) : (
          <div className="grid">
            {shownPlaylists.map((p) => {
              const d = details[p.id]
              // No count for a playlist YouTube has not shown us: "0 songs" would be a guess.
              const sub = d && d.found !== false ? plural(d.tracks.length, 'song') : p.subtitle
              const card: Card = { kind: 'playlist', id: p.id, title: p.id === LIKED ? 'Liked Music' : p.title, subtitle: sub, thumb: p.thumb }
              return (
                <CardTile
                  key={card.kind + card.id}
                  card={card}
                  pick={signedIn ? { active: choosing, picked: picked.has(p.id), locked: p.id === LIKED, toggle: (range) => toggle(p.id, range) } : undefined}
                />
              )
            })}
          </div>
        )}
      </section>

      {choosing && (
        <div className="selection-bar">
          <strong>{chosen.length} selected</strong>
          <button className="btn small" onClick={() => setPicked(new Set(chosen.length === choosable.length ? [] : choosable))}>
            {chosen.length === choosable.length ? 'Select none' : q ? 'Select all shown' : 'Select all'}
          </button>
          <button className="btn small" disabled={chosen.length < 2 || busy} title="Combine them into one playlist with every song once" onClick={() => void mergeChosen()}>
            <Merge size={14} /> Merge
          </button>
          <button className="btn small danger" disabled={chosen.length === 0 || busy} onClick={() => void removeChosen()}>
            <Trash2 size={14} /> Delete
          </button>
          <button className="icon-btn small" aria-label="Stop selecting" onClick={stopChoosing}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  )
}
