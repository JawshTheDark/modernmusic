// Screens that show one collection from YouTube: a playlist, an album or an artist.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowDownAZ,
  ArrowLeftRight,
  ArrowUpAZ,
  CopyMinus,
  CopyPlus,
  ExternalLink,
  FolderInput,
  ListEnd,
  ListPlus,
  ListStart,
  MoreHorizontal,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Save,
  Search,
  Shuffle,
  Tag as TagIcon,
  TextCursorInput,
  Trash2
} from 'lucide-react'
import type { Track } from '../../../shared/types'
import { Art, Notice, ShelfRow, Spinner } from '../components/Basics'
import { askText } from '../components/Dialogs'
import { openTransfer } from '../components/Spotify'
import { TrackList } from '../components/TrackList'
import { folderSubmenu, playlistSubmenu, tagSubmenu } from '../lib/actions'
import { yt } from '../lib/api'
import { useAsync } from '../lib/hooks'
import { artistNames, cx, fmtTotal, plural } from '../lib/util'
import { createPlaylist, deletePlaylist, editPlaylist, LIKED, loadPlaylist, removeDuplicates, saveOrder, useLibrary } from '../state/library'
import { addToQueue, playNext, playTracks, startMix } from '../state/player'
import { useMeta } from '../state/meta'
import { navigate, openMenuAt, type MenuItem } from '../state/ui'

const I = 15

export function Hero(props: {
  art?: string
  round?: boolean
  artNode?: ReactNode
  kind: string
  title: string
  meta?: ReactNode
  description?: string
  children?: ReactNode
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  return (
    <header className="hero">
      {props.artNode ?? <Art src={props.art} size={208} round={props.round} className="hero-art" />}
      <div className="hero-text">
        <div className="hero-kind">{props.kind}</div>
        <h1 title={props.title}>{props.title}</h1>
        {props.meta && <div className="hero-meta">{props.meta}</div>}
        {props.description && (
          <p className={cx('hero-desc', expanded && 'expanded')} onClick={() => setExpanded(!expanded)}>
            {props.description}
          </p>
        )}
        <div className="hero-actions">{props.children}</div>
      </div>
    </header>
  )
}

export function PlayButtons(props: { tracks: Track[]; children?: ReactNode }): ReactNode {
  const none = props.tracks.length === 0
  return (
    <>
      <button className="btn primary big" disabled={none} onClick={() => playTracks(props.tracks)}>
        <Play size={18} fill="currentColor" /> Play
      </button>
      <button className="btn big" disabled={none} onClick={() => playTracks(props.tracks, 0, { shuffle: true })}>
        <Shuffle size={17} /> Shuffle
      </button>
      {props.children}
    </>
  )
}

type SortKey = 'custom' | 'title' | 'artist' | 'album' | 'duration' | 'plays' | 'last'
type ShowKey = 'all' | 'liked' | 'unplayed' | 'unavailable'

const text = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' })
const SORTS: Record<Exclude<SortKey, 'custom' | 'plays' | 'last'>, (a: Track, b: Track) => number> = {
  title: (a, b) => text(a.title, b.title),
  artist: (a, b) => text(artistNames(a), artistNames(b)) || text(a.album?.name ?? '', b.album?.name ?? '') || text(a.title, b.title),
  album: (a, b) => text(a.album?.name ?? '', b.album?.name ?? '') || text(a.title, b.title),
  duration: (a, b) => (a.duration ?? 0) - (b.duration ?? 0)
}

export function ListToolbar(props: {
  filter: string
  setFilter: (v: string) => void
  sort: string
  setSort: (v: string) => void
  sorts: { id: string; label: string }[]
  desc: boolean
  setDesc: (v: boolean) => void
  children?: ReactNode
}): ReactNode {
  return (
    <div className="toolbar">
      <div className="filter">
        <Search size={15} />
        <input placeholder="Filter this list" value={props.filter} onChange={(e) => props.setFilter(e.target.value)} />
      </div>
      <select className="select" value={props.sort} onChange={(e) => props.setSort(e.target.value)} aria-label="Sort by">
        {props.sorts.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <button className="icon-btn" title={props.desc ? 'Reversed' : 'Reverse order'} aria-pressed={props.desc} onClick={() => props.setDesc(!props.desc)}>
        {props.desc ? <ArrowUpAZ size={17} /> : <ArrowDownAZ size={17} />}
      </button>
      <div className="grow" />
      {props.children}
    </div>
  )
}

export function PlaylistView(props: { id: string }): ReactNode {
  const { id } = props
  const detail = useLibrary((s) => s.details[id])
  const loading = useLibrary((s) => !!s.loading[id])
  const failed = useLibrary((s) => s.failed[id])
  const inLibrary = useLibrary((s) => s.playlists.some((p) => p.id === id))
  const signedIn = useLibrary((s) => !!s.account?.signedIn)
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<SortKey>('custom')
  const [desc, setDesc] = useState(false)
  const [saving, setSaving] = useState(false)
  const [show, setShow] = useState<ShowKey>('all')
  const stats = useMeta((s) => s.stats)
  const liked = useLibrary((s) => s.liked)

  useEffect(() => {
    // Show the cached copy at once, and quietly refresh it when it is more than a few minutes old.
    void loadPlaylist(id).then((d) => {
      if (d && Date.now() - d.fetchedAt > 5 * 60 * 1000) void loadPlaylist(id, true)
    })
  }, [id])

  const shown = useMemo(() => {
    let list = detail?.tracks ?? []
    const q = filter.trim().toLowerCase()
    if (q) list = list.filter((t) => `${t.title}\n${artistNames(t)}\n${t.album?.name ?? ''}`.toLowerCase().includes(q))
    if (show === 'liked') list = list.filter((t) => liked[t.videoId])
    else if (show === 'unplayed') list = list.filter((t) => !stats[t.videoId])
    else if (show === 'unavailable') list = list.filter((t) => t.unavailable)
    // most played, and most recently played, first
    if (sort === 'plays') list = list.slice().sort((a, b) => (stats[b.videoId]?.plays ?? 0) - (stats[a.videoId]?.plays ?? 0))
    else if (sort === 'last') list = list.slice().sort((a, b) => (stats[b.videoId]?.last ?? 0) - (stats[a.videoId]?.last ?? 0))
    else if (sort !== 'custom') list = list.slice().sort(SORTS[sort])
    if (desc) list = list.slice().reverse()
    return list
  }, [detail, filter, sort, desc, show, stats, liked])

  if (!detail) {
    if (failed) return <Notice title="Could not open this playlist">{failed}</Notice>
    return <Spinner label="Loading playlist…" />
  }

  const editable = detail.editable && id !== LIKED
  const reordered = sort !== 'custom' || desc
  const total = detail.tracks.reduce((sum, t) => sum + (t.duration ?? 0), 0)
  const key = 'pl:' + id

  const more = (): MenuItem[] => {
    const items: MenuItem[] = [
      { label: 'Play next', icon: <ListStart size={I} />, onClick: () => playNext(shown) },
      { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => addToQueue(shown) },
      { label: 'Start a mix', icon: <Radio size={I} />, hint: 'radio', onClick: () => void startMix(shown) },
      { label: 'Add a mix to the queue', icon: <Radio size={I} />, onClick: () => void startMix(shown, { append: true }) },
      { label: 'Add all to playlist', icon: <ListPlus size={I} />, children: playlistSubmenu(shown) },
      { label: 'Tag all', icon: <TagIcon size={I} />, children: tagSubmenu(shown) },
      { separator: true }
    ]
    if (editable) {
      items.push(
        {
          label: 'Rename…',
          icon: <TextCursorInput size={I} />,
          onClick: async () => {
            const title = await askText({ title: 'Rename playlist', initial: detail.title })
            if (title && title !== detail.title) await editPlaylist(id, { title })
          }
        },
        {
          label: 'Edit description…',
          icon: <Pencil size={I} />,
          onClick: async () => {
            const description = await askText({ title: 'Playlist description', initial: detail.description ?? '', multiline: true })
            if (description !== null) await editPlaylist(id, { description })
          }
        },
        { label: 'Remove duplicates', icon: <CopyMinus size={I} />, onClick: () => void removeDuplicates(id) }
      )
    }
    if (inLibrary) {
      items.push(
        { label: 'Move to folder', icon: <FolderInput size={I} />, children: folderSubmenu(key) },
        { label: 'Copy to Spotify…', icon: <ArrowLeftRight size={I} />, onClick: () => openTransfer({ direction: 'toSpotify', ids: [id] }) }
      )
    }
    if (signedIn && !editable) {
      items.push({ label: 'Save a copy to my playlists', icon: <CopyPlus size={I} />, onClick: () => void createPlaylist(detail.title, detail.tracks) })
    }
    items.push(
      { label: 'Refresh from YouTube', icon: <RefreshCw size={I} />, onClick: () => void loadPlaylist(id, true) },
      {
        label: 'Open in YouTube Music',
        icon: <ExternalLink size={I} />,
        onClick: () => void window.api.openExternal('https://music.youtube.com/playlist?list=' + id)
      }
    )
    if (editable) items.push({ separator: true }, { label: 'Delete playlist', icon: <Trash2 size={I} />, danger: true, onClick: () => void deletePlaylist(id) })
    return items
  }

  return (
    <div className="view">
      <Hero
        art={detail.thumb}
        kind={id === LIKED ? 'Your likes' : editable ? 'Your playlist' : 'Playlist'}
        title={detail.title}
        description={detail.description}
        meta={
          <>
            {detail.author && <span>{detail.author}</span>}
            <span>{plural(detail.tracks.length, 'song')}</span>
            {total > 0 && <span>{fmtTotal(total)}</span>}
            {detail.privacy && <span>{detail.privacy.charAt(0) + detail.privacy.slice(1).toLowerCase()}</span>}
            {loading && <span className="muted">Refreshing…</span>}
          </>
        }
      >
        <PlayButtons tracks={shown}>
          <button className="icon-btn" aria-label="More" onClick={(e) => openMenuAt(e.currentTarget, more())}>
            <MoreHorizontal size={20} />
          </button>
        </PlayButtons>
      </Hero>

      <ListToolbar
        filter={filter}
        setFilter={setFilter}
        sort={sort}
        setSort={(v) => setSort(v as SortKey)}
        sorts={[
          { id: 'custom', label: 'Playlist order' },
          { id: 'title', label: 'Title' },
          { id: 'artist', label: 'Artist' },
          { id: 'album', label: 'Album' },
          { id: 'duration', label: 'Length' },
          { id: 'plays', label: 'Most played' },
          { id: 'last', label: 'Recently played' }
        ]}
        desc={desc}
        setDesc={setDesc}
      >
        <select className="select" value={show} onChange={(e) => setShow(e.target.value as ShowKey)} aria-label="Show">
          <option value="all">All songs</option>
          <option value="liked">Liked</option>
          <option value="unplayed">Never played here</option>
          <option value="unavailable">Unavailable</option>
        </select>
        {editable && reordered && !filter && show === 'all' && (
          <button
            className="btn"
            disabled={saving}
            title="Rewrite the playlist on YouTube in the order shown"
            onClick={async () => {
              setSaving(true)
              const ok = await saveOrder(id, shown)
              setSaving(false)
              if (ok) {
                setSort('custom')
                setDesc(false)
              }
            }}
          >
            <Save size={15} /> Save this order to YouTube
          </button>
        )}
      </ListToolbar>

      {shown.length === 0 ? (
        <div className="empty">{filter || show !== 'all' ? 'No songs match.' : 'This playlist is empty. Drag songs onto it in the sidebar, or use “Add to playlist” on any song.'}</div>
      ) : (
        <TrackList tracks={shown} playlistId={id} editable={editable} reorderable={editable && !reordered && !filter && show === 'all'} />
      )}
    </div>
  )
}

export function AlbumView(props: { id: string }): ReactNode {
  const { data: album, error } = useAsync(() => yt.album(props.id), [props.id])
  if (error) return <Notice title="Could not open this album">{error}</Notice>
  if (!album) return <Spinner label="Loading album…" />
  const tracks = album.tracks
  return (
    <div className="view">
      <Hero
        art={album.thumb}
        kind={album.kind ?? 'Album'}
        title={album.title}
        description={album.description}
        meta={
          <>
            <span>
              {album.artists.map((a, i) => (
                <span key={i}>
                  {i > 0 && ', '}
                  {a.id ? <a onClick={() => navigate({ name: 'artist', id: a.id as string })}>{a.name}</a> : a.name}
                </span>
              ))}
            </span>
            {album.year && <span>{album.year}</span>}
            {album.info && <span>{album.info}</span>}
          </>
        }
      >
        <PlayButtons tracks={tracks}>
          <button
            className="icon-btn"
            aria-label="More"
            onClick={(e) =>
              openMenuAt(e.currentTarget, [
                { label: 'Play next', icon: <ListStart size={I} />, onClick: () => playNext(tracks) },
                { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => addToQueue(tracks) },
                { label: 'Start a mix', icon: <Radio size={I} />, hint: 'radio', onClick: () => void startMix(tracks) },
                { label: 'Add a mix to the queue', icon: <Radio size={I} />, onClick: () => void startMix(tracks, { append: true }) },
                { label: 'Add all to playlist', icon: <ListPlus size={I} />, children: playlistSubmenu(tracks) },
                { label: 'Tag all', icon: <TagIcon size={I} />, children: tagSubmenu(tracks) }
              ])
            }
          >
            <MoreHorizontal size={20} />
          </button>
        </PlayButtons>
      </Hero>
      <TrackList tracks={tracks} numbered />
    </div>
  )
}

export function ArtistView(props: { id: string }): ReactNode {
  const { data: artist, error } = useAsync(() => yt.artist(props.id), [props.id])
  if (error) return <Notice title="Could not open this artist">{error}</Notice>
  if (!artist) return <Spinner label="Loading artist…" />
  const songsId = artist.songsPlaylistId
  return (
    <div className="view">
      <Hero art={artist.thumb} round kind="Artist" title={artist.name} description={artist.description} meta={artist.audience && <span>{artist.audience}</span>}>
        <PlayButtons tracks={artist.topSongs}>
          {artist.topSongs[0] && (
            <button className="btn big" onClick={() => void startMix(artist.topSongs)}>
              <Radio size={17} /> Radio
            </button>
          )}
        </PlayButtons>
      </Hero>
      {artist.topSongs.length > 0 && (
        <section className="shelf">
          <div className="shelf-head">
            <h2>Top songs</h2>
            {songsId && (
              <button className="btn small" onClick={() => navigate({ name: 'playlist', id: songsId })}>
                Show all
              </button>
            )}
          </div>
          <TrackList tracks={artist.topSongs} hideHeader />
        </section>
      )}
      {artist.shelves.map((shelf) => (
        <ShelfRow key={shelf.title} shelf={shelf} />
      ))}
    </div>
  )
}
