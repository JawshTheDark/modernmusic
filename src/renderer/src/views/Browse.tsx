// Home, search and the library overview.

import { useMemo, useState, type ReactNode } from 'react'
import { ArrowLeftRight, ListMusic, Plus, Search, Sparkles } from 'lucide-react'
import type { Card, SearchFilter, Track } from '../../../shared/types'
import { Art, CardTile, Notice, ShelfRow, Spinner } from '../components/Basics'
import { openCompare } from '../components/PlaylistCompare'
import { TrackList } from '../components/TrackList'
import { cardMenu, newPlaylistFrom, openCard, playCard } from '../lib/actions'
import { yt } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { artistNames, cx, plural } from '../lib/util'
import { LIKED, useLibrary } from '../state/library'
import { useMeta } from '../state/meta'
import { navigate, openMenu } from '../state/ui'
import { openSmartEditor } from './Local'

const trackCard = (t: Track): Card => ({ kind: 'track', id: t.videoId, title: t.title, subtitle: artistNames(t), thumb: t.thumb, track: t })

export function HomeView(): ReactNode {
  const accountName = useLibrary((s) => s.account?.name)
  const allPlaylists = useLibrary((s) => s.playlists)
  const hidden = useMeta((s) => s.hidden)
  const playlists = useMemo(() => allPlaylists.filter((p) => !hidden.includes(p.id)), [allPlaylists, hidden])
  const stats = useMeta((s) => s.stats)
  const known = useMeta((s) => s.known)
  const { data: shelves, error, loading } = useAsync(() => yt.home(), [accountName])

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
      {recent.length > 0 && <ShelfRow shelf={{ title: 'Jump back in', items: recent }} />}
      {playlists.length > 0 && (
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
  const smart = useMeta((s) => s.smart)
  const hidden = useMeta((s) => s.hidden)
  const [filter, setFilter] = useState('')
  const q = filter.trim().toLowerCase()
  const hiddenSet = new Set(hidden)
  const shownPlaylists = playlists.filter((p) => !hiddenSet.has(p.id) && (!q || p.title.toLowerCase().includes(q)))
  const shownSmart = smart.filter((s) => !q || s.name.toLowerCase().includes(q))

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
            <ListMusic size={22} /> {signedIn ? (q ? 'No playlists match.' : 'Your YouTube Music playlists will appear here.') : 'Sign in to see your playlists.'}
          </div>
        ) : (
          <CardGrid
            cards={shownPlaylists.map((p): Card => {
              const d = details[p.id]
              const sub = d ? plural(d.tracks.length, 'song') : p.subtitle
              return { kind: 'playlist', id: p.id, title: p.id === LIKED ? 'Liked Music' : p.title, subtitle: sub, thumb: p.thumb }
            })}
          />
        )}
      </section>
    </div>
  )
}
