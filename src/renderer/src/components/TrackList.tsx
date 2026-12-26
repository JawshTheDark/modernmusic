import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Clock3, Heart, ListEnd, ListPlus, ListStart, MoreHorizontal, Pause, Play, Tag as TagIcon, Trash2, X } from 'lucide-react'
import type { Track } from '../../../shared/types'
import { playlistSubmenu, tagSubmenu, trackMenu } from '../lib/actions'
import { endDrag, getDrag, startDrag } from '../lib/dnd'
import { cx, fmtTime } from '../lib/util'
import { LIKED, moveInPlaylist, removeFromPlaylist, setLiked, useLibrary } from '../state/library'
import { useMeta } from '../state/meta'
import { addToQueue, playNext, playTracks, toggle, usePlayer } from '../state/player'
import { navigate, openMenu, openMenuAt } from '../state/ui'
import { Art, ScrollContext } from './Basics'

const ROW = 56

export interface TrackListProps {
  tracks: Track[]
  /** set when the rows are entries of this playlist */
  playlistId?: string
  /** entries can be removed from the playlist */
  editable?: boolean
  /** entries can be dragged into a new order (only meaningful in the playlist's own order) */
  reorderable?: boolean
  /** album style: track numbers instead of artwork, no album column */
  numbered?: boolean
  hideAlbum?: boolean
  hideHeader?: boolean
  showGenre?: boolean
  onGenreClick?: (genre: string) => void
  onPlay?: (index: number) => void
}

export function TrackList(props: TrackListProps): ReactNode {
  const { tracks, playlistId } = props
  const scroller = useContext(ScrollContext)
  const listRef = useRef<HTMLDivElement>(null)
  const anchor = useRef(-1)
  const [margin, setMargin] = useState(0)
  const [width, setWidth] = useState(900)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [dropAt, setDropAt] = useState<number | null>(null)

  const currentId = usePlayer((s) => s.queue[s.index]?.track.videoId)
  const isPlaying = usePlayer((s) => s.status === 'playing' || s.status === 'buffering' || s.status === 'loading')
  const liked = useLibrary((s) => s.liked)
  const tags = useMeta((s) => s.tags)
  const trackTags = useMeta((s) => s.trackTags)
  const genres = useMeta((s) => s.genres)
  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags])

  const keys = useMemo(() => tracks.map((t, i) => t.setVideoId ?? `${t.videoId}:${i}`), [tracks])
  const canRemove = !!playlistId && (props.editable || playlistId === LIKED)
  const hasTags = useMemo(() => tracks.some((t) => (trackTags[t.videoId]?.length ?? 0) > 0), [tracks, trackTags])
  const hasGenres = useMemo(() => !!props.showGenre && tracks.some((t) => !!genres[t.videoId]), [props.showGenre, tracks, genres])
  const hasAlbums = useMemo(() => tracks.some((t) => !!t.album), [tracks])
  const showAlbum = !props.numbered && !props.hideAlbum && hasAlbums && width >= 700
  const showTags = (hasTags || hasGenres) && width >= 540
  const columns = ['40px', showAlbum ? 'minmax(0, 5fr)' : 'minmax(0, 1fr)', showAlbum && 'minmax(0, 3fr)', showTags && '140px', '32px', '52px', '32px']
    .filter(Boolean)
    .join(' ')

  // Forget selected rows that are no longer in the list.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const valid = new Set(keys)
      const next = new Set([...prev].filter((k) => valid.has(k)))
      return next.size === prev.size ? prev : next
    })
  }, [keys])

  // The list sits below a header inside the view's scroller; the virtualizer needs that offset.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!scroller || !list) return
    const measure = (): void => {
      const rect = list.getBoundingClientRect()
      setMargin(rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop)
      if (rect.width > 0) setWidth(rect.width)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild)
    return () => observer.disconnect()
  }, [scroller, tracks.length])

  const virtualizer = useVirtualizer({
    count: tracks.length,
    getScrollElement: () => scroller,
    estimateSize: () => ROW,
    overscan: 12,
    scrollMargin: margin
  })

  const chosen = (): Track[] => tracks.filter((_, i) => selected.has(keys[i]))
  const play = (i: number): void => (props.onPlay ? props.onPlay(i) : playTracks(tracks, i))

  const select = (e: React.MouseEvent, i: number): void => {
    const key = keys[i]
    if (e.shiftKey && anchor.current >= 0) {
      const from = Math.min(anchor.current, i)
      const to = Math.max(anchor.current, i)
      const next = new Set(e.ctrlKey || e.metaKey ? selected : [])
      for (let j = from; j <= to; j++) next.add(keys[j])
      setSelected(next)
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      setSelected(next)
      anchor.current = i
    } else {
      setSelected(new Set([key]))
      anchor.current = i
    }
  }

  /** The rows an action on row `i` should apply to: the selection if `i` is part of it, else just `i`. */
  const targetsFor = (i: number): Track[] => {
    if (selected.has(keys[i])) return chosen()
    setSelected(new Set([keys[i]]))
    anchor.current = i
    return [tracks[i]]
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if ((e.target as HTMLElement).closest('input, textarea')) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelected(new Set(keys))
    } else if (e.key === 'Escape') {
      setSelected(new Set())
    } else if (e.key === 'Enter' && selected.size > 0) {
      play(keys.findIndex((k) => selected.has(k)))
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && canRemove && selected.size > 0) {
      void removeFromPlaylist(playlistId as string, chosen())
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const i = Math.max(0, Math.min(tracks.length - 1, anchor.current + (e.key === 'ArrowDown' ? 1 : -1)))
      anchor.current = i
      setSelected(new Set([keys[i]]))
      virtualizer.scrollToIndex(i)
    }
  }

  // ---- drag and drop ----

  const onDragStart = (e: React.DragEvent, i: number): void => {
    const dragged = targetsFor(i)
    const draggedKeys = selected.has(keys[i]) ? keys.filter((k) => selected.has(k)) : [keys[i]]
    startDrag(
      e,
      { kind: 'tracks', tracks: dragged, playlistId, keys: props.reorderable ? draggedKeys : undefined },
      dragged.length === 1 ? dragged[0].title : `${dragged.length} songs`
    )
  }

  const reorderDrag = (): string[] | null => {
    const d = getDrag()
    return props.reorderable && d?.kind === 'tracks' && d.playlistId === playlistId && d.keys ? d.keys : null
  }

  const onDragOver = (e: React.DragEvent, i: number): void => {
    if (!reorderDrag()) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const at = e.clientY < rect.top + rect.height / 2 ? i : i + 1
    if (at !== dropAt) setDropAt(at)
  }

  const onDrop = (e: React.DragEvent): void => {
    const moving = reorderDrag()
    if (!moving || dropAt === null) return
    e.preventDefault()
    const set = new Set(moving)
    let i = dropAt
    while (i < keys.length && set.has(keys[i])) i++
    void moveInPlaylist(playlistId as string, moving, i < keys.length ? keys[i] : null)
    setDropAt(null)
    endDrag()
  }

  if (tracks.length === 0) return null

  const picked = selected.size > 1 ? chosen() : []

  return (
    <div className={cx('tracks', props.numbered && 'numbered')} style={{ '--cols': columns } as React.CSSProperties} tabIndex={0} onKeyDown={onKeyDown}>
      {!props.hideHeader && (
        <div className="track-head">
          <div className="c-idx">#</div>
          <div className="c-title">Title</div>
          {showAlbum && <div className="c-album">Album</div>}
          {showTags && <div className="c-tags" />}
          <div className="c-like" />
          <div className="c-dur">
            <Clock3 size={14} />
          </div>
          <div className="c-more" />
        </div>
      )}
      <div
        ref={listRef}
        className="track-rows"
        style={{ height: virtualizer.getTotalSize() }}
        onDrop={onDrop}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
        }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const i = row.index
          const t = tracks[i]
          const key = keys[i]
          const current = t.videoId === currentId
          const rowTags = (trackTags[t.videoId] ?? []).map((id) => tagById.get(id)).filter((x) => !!x)
          const genre = props.showGenre ? genres[t.videoId] : undefined
          return (
            <div
              key={key}
              className={cx('track', selected.has(key) && 'selected', current && 'current', t.unavailable && 'unavailable')}
              style={{ transform: `translateY(${row.start - margin}px)`, height: ROW }}
              draggable
              onClick={(e) => select(e, i)}
              onDoubleClick={() => !t.unavailable && play(i)}
              onContextMenu={(e) => openMenu(e, trackMenu(targetsFor(i), { playlistId, editable: props.editable }))}
              onDragStart={(e) => onDragStart(e, i)}
              onDragOver={(e) => onDragOver(e, i)}
              onDragEnd={() => {
                endDrag()
                setDropAt(null)
              }}
            >
              <div className="c-idx">
                <span className="num">{current && isPlaying ? <span className="eq"><i /><i /><i /></span> : i + 1}</span>
                <button
                  className="row-play"
                  aria-label={current && isPlaying ? 'Pause' : 'Play'}
                  disabled={t.unavailable}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (current) toggle()
                    else play(i)
                  }}
                >
                  {current && isPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
                </button>
              </div>
              <div className="c-title">
                {!props.numbered && <Art src={t.thumb} size={40} />}
                <div className="titles">
                  <div className="t-title" title={t.title}>
                    {t.title}
                    {t.explicit && <span className="badge">E</span>}
                    {t.isVideo && <span className="badge video">Video</span>}
                  </div>
                  <div className="t-sub">
                    {t.unavailable
                      ? 'Unavailable'
                      : t.artists.map((a, n) => (
                          <span key={n}>
                            {n > 0 && ', '}
                            {a.id ? (
                              <a
                                onClick={(e) => {
                                  e.stopPropagation()
                                  navigate({ name: 'artist', id: a.id as string })
                                }}
                              >
                                {a.name}
                              </a>
                            ) : (
                              a.name
                            )}
                          </span>
                        ))}
                  </div>
                </div>
              </div>
              {showAlbum && (
                <div className="c-album" title={t.album?.name}>
                  {t.album?.id ? (
                    <a
                      onClick={(e) => {
                        e.stopPropagation()
                        navigate({ name: 'album', id: t.album?.id as string })
                      }}
                    >
                      {t.album.name}
                    </a>
                  ) : (
                    t.album?.name
                  )}
                </div>
              )}
              {showTags && <div className="c-tags">
                {genre && (
                  <span
                    className="genre-chip"
                    onClick={(e) => {
                      e.stopPropagation()
                      props.onGenreClick?.(genre)
                    }}
                  >
                    {genre}
                  </span>
                )}
                {rowTags.slice(0, genre ? 2 : 3).map((tag) => (
                  <span
                    key={tag.id}
                    className="tag-chip"
                    style={{ '--tag': tag.color } as React.CSSProperties}
                    onClick={(e) => {
                      e.stopPropagation()
                      navigate({ name: 'tag', id: tag.id })
                    }}
                  >
                    {tag.name}
                  </span>
                ))}
                {rowTags.length > (genre ? 2 : 3) && <span className="tag-more">+{rowTags.length - (genre ? 2 : 3)}</span>}
              </div>}
              <div className="c-like">
                <button
                  className={cx('like', liked[t.videoId] && 'on')}
                  aria-label={liked[t.videoId] ? 'Remove like' : 'Like'}
                  onClick={(e) => {
                    e.stopPropagation()
                    void setLiked(t, !liked[t.videoId])
                  }}
                >
                  <Heart size={15} fill={liked[t.videoId] ? 'currentColor' : 'none'} />
                </button>
              </div>
              <div className="c-dur">{fmtTime(t.duration)}</div>
              <div className="c-more">
                <button
                  className="icon-btn small"
                  aria-label="More"
                  onClick={(e) => {
                    e.stopPropagation()
                    openMenuAt(e.currentTarget, trackMenu(targetsFor(i), { playlistId, editable: props.editable }))
                  }}
                >
                  <MoreHorizontal size={16} />
                </button>
              </div>
            </div>
          )
        })}
        {dropAt !== null && <div className="drop-line" style={{ transform: `translateY(${dropAt * ROW - 1}px)` }} />}
      </div>

      {picked.length > 1 && (
        <div className="selection-bar">
          <strong>{picked.length} selected</strong>
          <button className="btn small" onClick={() => playTracks(picked)}>
            <Play size={14} /> Play
          </button>
          <button className="btn small" onClick={() => playNext(picked)}>
            <ListStart size={14} /> Next
          </button>
          <button className="btn small" onClick={() => addToQueue(picked)}>
            <ListEnd size={14} /> Queue
          </button>
          <button className="btn small" onClick={(e) => openMenuAt(e.currentTarget, playlistSubmenu(picked))}>
            <ListPlus size={14} /> Add to playlist
          </button>
          <button className="btn small" onClick={(e) => openMenuAt(e.currentTarget, tagSubmenu(picked))}>
            <TagIcon size={14} /> Tag
          </button>
          {canRemove && (
            <button className="btn small danger" onClick={() => void removeFromPlaylist(playlistId as string, picked)}>
              <Trash2 size={14} /> Remove
            </button>
          )}
          <button className="icon-btn small" aria-label="Clear selection" onClick={() => setSelected(new Set())}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  )
}
