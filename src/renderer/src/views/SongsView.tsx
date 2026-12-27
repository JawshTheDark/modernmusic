// Experimental flat Song List view: extracts songs across your playlists so you can ignore
// playlist containers and slice, sort and filter by artist, genre, tag, album and more.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Disc3, Download, Filter, ListMusic, Pause, Radio, Sparkles, X } from 'lucide-react'
import type { PlaylistSummary, Track } from '../../../shared/types'
import { Notice, Spinner } from '../components/Basics'
import { TrackList } from '../components/TrackList'
import { artistNames, cx, fmtTotal, plural } from '../lib/util'
import { LIKED, loadPlaylist, refreshLibrary, useLibrary } from '../state/library'
import { mergeGenres, useMeta } from '../state/meta'
import { startMix } from '../state/player'
import { useRemote } from '../state/remote'
import { toast } from '../state/ui'
import { Hero, ListToolbar, PlayButtons } from './Collection'

type SortField = 'artist' | 'genre' | 'tag' | 'title' | 'album' | 'plays' | 'last' | 'duration' | 'playlists'
type CategoryMode = 'none' | 'genre' | 'artist' | 'tag' | 'album' | 'playlist'

const SORTS: { id: SortField; label: string }[] = [
  { id: 'artist', label: 'Artist' },
  { id: 'genre', label: 'Genre' },
  { id: 'tag', label: 'Tag / Category' },
  { id: 'title', label: 'Title' },
  { id: 'album', label: 'Album' },
  { id: 'plays', label: 'Most played' },
  { id: 'last', label: 'Recently played' },
  { id: 'duration', label: 'Duration' },
  { id: 'playlists', label: 'Playlist count' }
]

const CATEGORIES: { id: CategoryMode; label: string }[] = [
  { id: 'none', label: 'All songs' },
  { id: 'genre', label: 'By Genre' },
  { id: 'artist', label: 'By Artist' },
  { id: 'tag', label: 'By Tag' },
  { id: 'album', label: 'By Album' },
  { id: 'playlist', label: 'By Source Playlist' }
]

const UNCATEGORIZED = '__none__'
const cmpText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' })

export function SongsView(): ReactNode {
  const playlists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  const liked = useLibrary((s) => s.liked)
  const signedIn = useLibrary((s) => !!s.account?.signedIn)
  const remoteConnected = useRemote((s) => s.peer?.status === 'connected')
  const syncing = useLibrary((s) => s.sync)

  const tags = useMeta((s) => s.tags)
  const trackTags = useMeta((s) => s.trackTags)
  const genres = useMeta((s) => s.genres)
  const stats = useMeta((s) => s.stats)
  const known = useMeta((s) => s.known)
  const hidden = useMeta((s) => s.hidden)

  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<SortField>('artist')
  const [desc, setDesc] = useState(false)
  const [categoryMode, setCategoryMode] = useState<CategoryMode>('none')
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)

  const [includeLiked, setIncludeLiked] = useState(true)
  const [includeHidden, setIncludeHidden] = useState(false)
  const [includeKnown, setIncludeKnown] = useState(false)
  const [likedOnly, setLikedOnly] = useState(false)
  const [audioOnly, setAudioOnly] = useState(false)
  const [unheardOnly, setUnheardOnly] = useState(false)
  const [excludedPlaylists, setExcludedPlaylists] = useState<Set<string>>(() => new Set())
  const [sourceOpen, setSourceOpen] = useState(false)

  const [fetchingGenres, setFetchingGenres] = useState<{ done: number; total: number } | null>(null)
  const cancelGenres = useRef(false)
  const scopeRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!sourceOpen) return
    const onDown = (e: MouseEvent): void => {
      if (scopeRef.current && !scopeRef.current.contains(e.target as Node)) setSourceOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [sourceOpen])

  useEffect(() => {
    return () => {
      cancelGenres.current = true
    }
  }, [])

  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags])
  const hiddenSet = useMemo(() => new Set(hidden), [hidden])

  const eligiblePlaylists = useMemo<PlaylistSummary[]>(
    () =>
      playlists.filter((p) => {
        if (p.id === LIKED && !includeLiked) return false
        if (hiddenSet.has(p.id) && !includeHidden) return false
        return true
      }),
    [playlists, includeLiked, includeHidden, hiddenSet]
  )

  const activePlaylists = useMemo(
    () => eligiblePlaylists.filter((p) => !excludedPlaylists.has(p.id)),
    [eligiblePlaylists, excludedPlaylists]
  )

  const unloadedCount = useMemo(
    () => activePlaylists.filter((p) => !details[p.id] || details[p.id].found === false).length,
    [activePlaylists, details]
  )

  // Flatten and deduplicate tracks across active playlists cleanly.
  const extracted = useMemo(() => {
    const byId = new Map<string, Track>()
    const membership = new Map<string, Set<string>>()

    for (const p of activePlaylists) {
      const d = details[p.id]
      if (!d) continue
      for (const t of d.tracks) {
        if (t.unavailable) continue
        const existing = byId.get(t.videoId)
        if (!existing || (existing.duration === undefined && t.duration !== undefined) || (!existing.album && t.album)) {
          const { setVideoId: _drop, ...bare } = t
          byId.set(t.videoId, bare)
        }
        let set = membership.get(t.videoId)
        if (!set) membership.set(t.videoId, (set = new Set()))
        set.add(p.id)
      }
    }

    if (includeKnown) {
      for (const t of Object.values(known)) {
        if (!t.unavailable && !byId.has(t.videoId)) byId.set(t.videoId, t)
      }
    }

    return { tracks: [...byId.values()], membership }
  }, [activePlaylists, details, includeKnown, known])

  const tagLabel = (videoId: string): string => {
    const ids = trackTags[videoId] ?? []
    return ids.map((id) => tagById.get(id)?.name).filter(Boolean).join(', ')
  }

  // Category chips computed over extracted base tracks (after likedOnly / audioOnly quick filters).
  const baseTracks = useMemo(
    () =>
      extracted.tracks.filter((t) => {
        if (likedOnly && !liked[t.videoId]) return false
        if (audioOnly && t.isVideo) return false
        if (unheardOnly && (stats[t.videoId]?.plays ?? 0) > 0) return false
        return true
      }),
    [extracted.tracks, likedOnly, audioOnly, unheardOnly, liked, stats]
  )

  const categoryBuckets = useMemo(() => {
    if (categoryMode === 'none') return []
    const counts = new Map<string, { key: string; label: string; count: number; color?: string }>()
    const bump = (key: string, label: string, color?: string): void => {
      const cur = counts.get(key)
      if (cur) cur.count++
      else counts.set(key, { key, label, count: 1, color })
    }

    for (const t of baseTracks) {
      if (categoryMode === 'genre') {
        const g = genres[t.videoId]
        bump(g ?? UNCATEGORIZED, g ?? 'Uncategorized')
      } else if (categoryMode === 'artist') {
        const first = t.artists[0]?.name?.trim() || 'Unknown artist'
        bump(first.toLowerCase(), first)
      } else if (categoryMode === 'tag') {
        const ids = trackTags[t.videoId] ?? []
        if (ids.length === 0) bump(UNCATEGORIZED, 'Untagged')
        else {
          for (const id of ids) {
            const tag = tagById.get(id)
            if (tag) bump(tag.id, tag.name, tag.color)
          }
        }
      } else if (categoryMode === 'album') {
        const alb = t.album?.name?.trim()
        bump(alb ? alb.toLowerCase() : UNCATEGORIZED, alb || 'Single / No album')
      } else if (categoryMode === 'playlist') {
        const memberIds = extracted.membership.get(t.videoId)
        if (!memberIds || memberIds.size === 0) bump(UNCATEGORIZED, 'History / Played')
        else {
          for (const pid of memberIds) {
            const pl = playlists.find((p) => p.id === pid)
            bump(pid, pid === LIKED ? 'Liked Music' : (pl?.title ?? pid))
          }
        }
      }
    }

    return [...counts.values()].sort((a, b) => {
      if (a.key === UNCATEGORIZED) return 1
      if (b.key === UNCATEGORIZED) return -1
      return b.count - a.count || cmpText(a.label, b.label)
    })
  }, [categoryMode, baseTracks, genres, trackTags, tagById, extracted.membership, playlists])

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const filtered = baseTracks.filter((t) => {
      if (selectedCategory) {
        if (categoryMode === 'genre') {
          const g = genres[t.videoId] ?? UNCATEGORIZED
          if (g !== selectedCategory) return false
        } else if (categoryMode === 'artist') {
          const first = (t.artists[0]?.name?.trim() || 'Unknown artist').toLowerCase()
          if (first !== selectedCategory) return false
        } else if (categoryMode === 'tag') {
          const ids = trackTags[t.videoId] ?? []
          if (selectedCategory === UNCATEGORIZED ? ids.length > 0 : !ids.includes(selectedCategory)) return false
        } else if (categoryMode === 'album') {
          const alb = t.album?.name?.trim()?.toLowerCase() || UNCATEGORIZED
          if (alb !== selectedCategory) return false
        } else if (categoryMode === 'playlist') {
          const m = extracted.membership.get(t.videoId)
          if (selectedCategory === UNCATEGORIZED ? !!m?.size : !m?.has(selectedCategory)) return false
        }
      }
      if (!q) return true
      const genre = genres[t.videoId] ?? ''
      const tl = tagLabel(t.videoId)
      return (
        t.title.toLowerCase().includes(q) ||
        artistNames(t).toLowerCase().includes(q) ||
        (t.album?.name ?? '').toLowerCase().includes(q) ||
        genre.toLowerCase().includes(q) ||
        tl.toLowerCase().includes(q)
      )
    })

    const sorted = filtered.slice().sort((a, b) => {
      let c = 0
      if (sort === 'title') c = cmpText(a.title, b.title)
      else if (sort === 'artist') c = cmpText(artistNames(a), artistNames(b)) || cmpText(a.album?.name ?? '', b.album?.name ?? '') || cmpText(a.title, b.title)
      else if (sort === 'album') c = cmpText(a.album?.name ?? '\uffff', b.album?.name ?? '\uffff') || cmpText(artistNames(a), artistNames(b)) || cmpText(a.title, b.title)
      else if (sort === 'genre') {
        const ga = genres[a.videoId] ?? ''
        const gb = genres[b.videoId] ?? ''
        if (!!ga !== !!gb) c = ga ? -1 : 1
        else c = cmpText(ga, gb) || cmpText(artistNames(a), artistNames(b)) || cmpText(a.title, b.title)
      } else if (sort === 'tag') {
        const ta = tagLabel(a.videoId)
        const tb = tagLabel(b.videoId)
        if (!!ta !== !!tb) c = ta ? -1 : 1
        else c = cmpText(ta, tb) || cmpText(artistNames(a), artistNames(b)) || cmpText(a.title, b.title)
      } else if (sort === 'plays') c = (stats[b.videoId]?.plays ?? 0) - (stats[a.videoId]?.plays ?? 0) || cmpText(a.title, b.title)
      else if (sort === 'last') c = (stats[b.videoId]?.last ?? 0) - (stats[a.videoId]?.last ?? 0) || cmpText(a.title, b.title)
      else if (sort === 'duration') c = (a.duration ?? 0) - (b.duration ?? 0) || cmpText(a.title, b.title)
      else if (sort === 'playlists') c = (extracted.membership.get(b.videoId)?.size ?? 0) - (extracted.membership.get(a.videoId)?.size ?? 0) || cmpText(a.title, b.title)
      return desc ? -c : c
    })

    return sorted
  }, [baseTracks, filter, sort, desc, selectedCategory, categoryMode, genres, trackTags, stats, extracted.membership, tagById])

  const uniqueArtists = useMemo(() => {
    const s = new Set<string>()
    for (const t of baseTracks) {
      const name = t.artists[0]?.name?.trim()
      if (name) s.add(name.toLowerCase())
    }
    return s.size
  }, [baseTracks])

  const missingGenreTracks = useMemo(
    () => extracted.tracks.filter((t) => !genres[t.videoId]),
    [extracted.tracks, genres]
  )

  const totalSecs = useMemo(() => shown.reduce((sum, t) => sum + (t.duration ?? 0), 0), [shown])

  const runGenreLookup = async (): Promise<void> => {
    const queue = missingGenreTracks.slice()
    if (queue.length === 0) {
      toast('All extracted songs already have a genre')
      return
    }
    cancelGenres.current = false
    setFetchingGenres({ done: 0, total: queue.length })
    let foundCount = 0
    let done = 0
    const batch: Record<string, string> = {}

    const flushBatch = (): void => {
      if (Object.keys(batch).length > 0) {
        mergeGenres({ ...batch })
        for (const k of Object.keys(batch)) delete batch[k]
      }
    }

    try {
      const worker = async (): Promise<void> => {
        for (;;) {
          if (cancelGenres.current) return
          const next = queue.shift()
          if (!next) return
          const genre = await window.api.genre({ title: next.title, artist: next.artists[0]?.name ?? '' }).catch(() => null)
          if (genre) {
            batch[next.videoId] = genre
            foundCount++
          }
          done++
          if (done % 10 === 0) flushBatch()
          setFetchingGenres({ done, total: done + queue.length })
          // Gentle pacing avoids iTunes Search API 403 throttling on large libraries.
          await new Promise((r) => setTimeout(r, 250))
        }
      }
      await Promise.all([worker(), worker()])
      flushBatch()
      toast(cancelGenres.current ? `Stopped genre lookup (${foundCount} tagged)` : `Identified genres for ${plural(foundCount, 'song')}`)
    } finally {
      setFetchingGenres(null)
    }
  }

  const togglePlaylistSource = (id: string): void => {
    setExcludedPlaylists((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="view">
      <Hero
        artNode={
          <div className={cx('hero-art glyph history')}>
            <ListMusic size={68} />
          </div>
        }
        kind="Experimental · Extracted from playlists"
        title="Song List"
        meta={
          <>
            <span>{plural(shown.length, 'song')}</span>
            <span>{plural(uniqueArtists, 'artist')}</span>
            <span>{plural(activePlaylists.length, 'playlist')}</span>
            {totalSecs > 0 && <span>{fmtTotal(totalSecs)}</span>}
          </>
        }
        description="Flattens your playlists into one sortable, filterable song list so you can browse without playlist containers by artist, genre, tag, album, or play history."
      >
        <PlayButtons tracks={shown}>
          <button
            className="btn big"
            disabled={shown.length === 0}
            title="Start a radio mix seeded from the current filtered list"
            onClick={() => void startMix(shown)}
          >
            <Radio size={15} /> Mix
          </button>
          <div className="scope-wrap" ref={scopeRef}>
            <button className="btn big" onClick={() => setSourceOpen((v) => !v)}>
              <Filter size={15} /> Sources ({activePlaylists.length}/{eligiblePlaylists.length}) <ChevronDown size={14} />
            </button>
            {sourceOpen && (
              <div className="scope-pop">
                <div className="scope-head">
                  <strong>Extract songs from</strong>
                  <div className="scope-actions">
                    <button className="btn small" onClick={() => setExcludedPlaylists(new Set())}>All</button>
                    <button className="btn small" onClick={() => setExcludedPlaylists(new Set(eligiblePlaylists.map((p) => p.id)))}>None</button>
                  </div>
                </div>
                <label className="scope-opt">
                  <input type="checkbox" checked={includeLiked} onChange={(e) => setIncludeLiked(e.target.checked)} />
                  <span>Include Liked Music</span>
                </label>
                <label className="scope-opt">
                  <input type="checkbox" checked={includeHidden} onChange={(e) => setIncludeHidden(e.target.checked)} />
                  <span>Include hidden playlists</span>
                </label>
                <label className="scope-opt">
                  <input type="checkbox" checked={includeKnown} onChange={(e) => setIncludeKnown(e.target.checked)} />
                  <span>Include listening history outside playlists</span>
                </label>
                <div className="scope-divider" />
                <div className="scope-list">
                  {eligiblePlaylists.map((p) => {
                    const checked = !excludedPlaylists.has(p.id)
                    const count = details[p.id]?.tracks.length
                    return (
                      <button key={p.id} className="scope-row" onClick={() => togglePlaylistSource(p.id)}>
                        <span className={cx('scope-check', checked && 'on')}>{checked && <Check size={12} />}</span>
                        <span className="scope-title">{p.id === LIKED ? 'Liked Music' : p.title}</span>
                        {count !== undefined && <span className="scope-count">{count}</span>}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {unloadedCount > 0 && (signedIn || remoteConnected) && !syncing && (
            <button
              className="btn big"
              onClick={() => {
                const missing = activePlaylists.filter((p) => !details[p.id] || details[p.id].found === false)
                void (signedIn && missing.length === playlists.length ? refreshLibrary(false) : Promise.all(missing.map((p) => loadPlaylist(p.id, true))))
              }}
            >
              <Download size={15} /> Load {unloadedCount} unloaded
            </button>
          )}
          {syncing && <Spinner size={16} label={`Syncing ${syncing.done}/${syncing.total}…`} />}

          {fetchingGenres ? (
            <button className="btn big" onClick={() => { cancelGenres.current = true }}>
              <Pause size={15} /> Stop ({fetchingGenres.done}/{fetchingGenres.total})
            </button>
          ) : (
            <button
              className="btn big"
              disabled={missingGenreTracks.length === 0}
              title="Look up song genres via Apple/iTunes catalog search and save locally"
              onClick={() => void runGenreLookup()}
            >
              <Sparkles size={15} /> {missingGenreTracks.length > 0 ? `Fetch genres (${missingGenreTracks.length})` : 'Genres synced'}
            </button>
          )}
        </PlayButtons>
      </Hero>

      <ListToolbar filter={filter} setFilter={setFilter} sort={sort} setSort={(v) => setSort(v as SortField)} sorts={SORTS} desc={desc} setDesc={setDesc}>
        <button className={cx('chip', likedOnly && 'on')} onClick={() => setLikedOnly(!likedOnly)}>
          Liked only
        </button>
        <button className={cx('chip', audioOnly && 'on')} onClick={() => setAudioOnly(!audioOnly)}>
          Audio only
        </button>
        <button
          className={cx('chip', unheardOnly && 'on')}
          title="Songs in your playlists with zero recorded plays yet"
          onClick={() => setUnheardOnly(!unheardOnly)}
        >
          Unheard gems
        </button>
      </ListToolbar>

      <div className="chips wrap category-tabs">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            className={cx('chip', categoryMode === c.id && 'on')}
            onClick={() => {
              setCategoryMode(c.id)
              setSelectedCategory(null)
              if (c.id === 'genre') setSort('genre')
              else if (c.id === 'artist') setSort('artist')
              else if (c.id === 'tag') setSort('tag')
              else if (c.id === 'album') setSort('album')
            }}
          >
            {c.label}
          </button>
        ))}
      </div>

      {categoryMode !== 'none' && categoryBuckets.length > 0 && (
        <div className="category-bar">
          {selectedCategory && (
            <button className="chip on" onClick={() => setSelectedCategory(null)}>
              <X size={13} /> Clear filter
            </button>
          )}
          {categoryBuckets.slice(0, 60).map((b) => (
            <button
              key={b.key}
              className={cx('cat-pill', selectedCategory === b.key && 'on')}
              style={b.color ? ({ '--tag': b.color } as React.CSSProperties) : undefined}
              onClick={() => setSelectedCategory(selectedCategory === b.key ? null : b.key)}
            >
              {b.color && <span className="dot" />}
              <span>{b.label}</span>
              <span className="cat-count">{b.count}</span>
            </button>
          ))}
        </div>
      )}

      {extracted.tracks.length === 0 ? (
        signedIn || remoteConnected ? (
          <div className="empty">No songs extracted from the selected playlists yet.</div>
        ) : (
          <Notice title="Sign in or pick playlists">Connect your account or enable history to extract songs into the Song List.</Notice>
        )
      ) : shown.length === 0 ? (
        <div className="empty">
          <Disc3 size={20} /> Nothing matches the current filter.
        </div>
      ) : (
        <TrackList
          tracks={shown}
          showGenre
          onGenreClick={(g) => {
            setCategoryMode('genre')
            setSelectedCategory(g)
            setSort('genre')
          }}
        />
      )}
    </div>
  )
}
