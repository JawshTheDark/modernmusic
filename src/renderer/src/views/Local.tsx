// Screens built from data that only exists in this app: smart playlists, tags and listening history.

import { useMemo, useState, type ReactNode } from 'react'
import {
  CloudUpload,
  FolderInput,
  History,
  ListEnd,
  ListPlus,
  ListStart,
  MoreHorizontal,
  Palette,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Tag as TagIcon,
  TextCursorInput,
  Trash2,
  X
} from 'lucide-react'
import type { Track } from '../../../shared/types'
import { Art, Notice } from '../components/Basics'
import { askConfirm, askText, Modal } from '../components/Dialogs'
import { TrackList } from '../components/TrackList'
import { folderSubmenu, playlistSubmenu } from '../lib/actions'
import { errText, yt } from '../lib/api'
import { buildIndex, describe, evaluate, fieldDef, FIELDS, opDef, type LibraryIndex, type RuleContext } from '../lib/smart'
import { artistNames, cx, fmtTotal, plural, uid } from '../lib/util'
import { createPlaylist, loadPlaylist, useLibrary } from '../state/library'
import { deleteSmart, deleteTag, saveSmart, TAG_COLORS, updateTag, useMeta, type Rule, type RuleField, type SmartPlaylist, type SmartSort, type Stat } from '../state/meta'
import { addToQueue, playNext } from '../state/player'
import { closeModal, navigate, openMenuAt, openModal, toast, type MenuItem } from '../state/ui'
import { Hero, PlayButtons } from './Collection'

const I = 15

export function useLibraryIndex(): LibraryIndex {
  const playlists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  const known = useMeta((s) => s.known)
  return useMemo(() => buildIndex(playlists, details, known), [playlists, details, known])
}

function useRuleContext(): RuleContext {
  const trackTags = useMeta((s) => s.trackTags)
  const stats = useMeta((s) => s.stats)
  const liked = useLibrary((s) => s.liked)
  return useMemo(() => ({ trackTags, stats, liked }), [trackTags, stats, liked])
}

const totalOf = (tracks: Track[]): number => tracks.reduce((sum, t) => sum + (t.duration ?? 0), 0)

// ---------- smart playlists ----------

/** Writes the smart playlist's current songs to a normal playlist on YouTube. */
async function publishSmart(playlist: SmartPlaylist, tracks: Track[]): Promise<void> {
  if (tracks.length === 0) {
    toast('There are no songs to save yet')
    return
  }
  const linked = playlist.linkedId && useLibrary.getState().playlists.some((p) => p.id === playlist.linkedId) ? playlist.linkedId : null
  if (!linked) {
    const id = await createPlaylist(playlist.name, tracks, 'Saved from a smart playlist')
    if (id) saveSmart({ ...playlist, linkedId: id })
    return
  }
  const detail = await loadPlaylist(linked, true)
  if (!detail) {
    toast('Could not read the linked playlist', { kind: 'error' })
    return
  }
  const want = new Set(tracks.map((t) => t.videoId))
  const have = new Set(detail.tracks.map((t) => t.videoId))
  const remove = detail.tracks.filter((t) => !want.has(t.videoId) && t.setVideoId)
  const add = tracks.filter((t) => !have.has(t.videoId))
  if (remove.length === 0 && add.length === 0) {
    toast(`“${detail.title}” already matches`)
    return
  }
  const ok = await askConfirm({
    title: `Update “${detail.title}” on YouTube?`,
    body: `${plural(add.length, 'song')} will be added and ${plural(remove.length, 'song')} removed so it matches this smart playlist.`,
    confirm: 'Update playlist'
  })
  if (!ok) return
  try {
    if (remove.length) await yt.playlistRemove(linked, remove.map((t) => ({ videoId: t.videoId, setVideoId: t.setVideoId as string })))
    if (add.length) await yt.playlistAdd(linked, add.map((t) => t.videoId))
    await loadPlaylist(linked, true)
    toast(`Updated “${detail.title}”`, { action: { label: 'Open', run: () => navigate({ name: 'playlist', id: linked }) } })
  } catch (err) {
    void loadPlaylist(linked, true)
    toast('Could not update the playlist: ' + errText(err), { kind: 'error' })
  }
}

export function SmartView(props: { id: string }): ReactNode {
  const playlist = useMeta((s) => s.smart.find((x) => x.id === props.id))
  const tags = useMeta((s) => s.tags)
  const playlists = useLibrary((s) => s.playlists)
  const syncing = useLibrary((s) => !!s.sync)
  const index = useLibraryIndex()
  const ctx = useRuleContext()
  const tracks = useMemo(() => (playlist ? evaluate(playlist, index, ctx) : []), [playlist, index, ctx])

  if (!playlist) return <Notice title="This smart playlist no longer exists" />

  const linked = playlist.linkedId ? playlists.find((p) => p.id === playlist.linkedId) : undefined
  const summary = describe(
    playlist,
    (id) => tags.find((t) => t.id === id)?.name ?? 'deleted tag',
    (id) => playlists.find((p) => p.id === id)?.title ?? 'deleted playlist'
  )
  const more: MenuItem[] = [
    { label: 'Play next', icon: <ListStart size={I} />, onClick: () => playNext(tracks) },
    { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => addToQueue(tracks) },
    { label: 'Add all to playlist', icon: <ListPlus size={I} />, children: playlistSubmenu(tracks) },
    { separator: true },
    { label: 'Move to folder', icon: <FolderInput size={I} />, children: folderSubmenu('smart:' + playlist.id) },
    {
      label: 'Delete smart playlist',
      icon: <Trash2 size={I} />,
      danger: true,
      onClick: async () => {
        const ok = await askConfirm({
          title: `Delete “${playlist.name}”?`,
          body: 'Only the rules are deleted. Your songs and YouTube playlists are not touched.',
          confirm: 'Delete',
          danger: true
        })
        if (ok) {
          deleteSmart(playlist.id)
          navigate({ name: 'library' })
        }
      }
    }
  ]

  return (
    <div className="view">
      <Hero
        artNode={
          <div className="hero-art glyph smart">
            <Sparkles size={72} />
          </div>
        }
        kind="Smart playlist"
        title={playlist.name}
        description={summary}
        meta={
          <>
            <span>{plural(tracks.length, 'song')}</span>
            {totalOf(tracks) > 0 && <span>{fmtTotal(totalOf(tracks))}</span>}
            {linked && (
              <span>
                Saved to <a onClick={() => navigate({ name: 'playlist', id: linked.id })}>{linked.title}</a>
              </span>
            )}
            {syncing && <span className="muted">Library still syncing…</span>}
          </>
        }
      >
        <PlayButtons tracks={tracks}>
          <button className="btn big" onClick={() => openSmartEditor(playlist)}>
            <SlidersHorizontal size={16} /> Edit rules
          </button>
          <button className="btn big" onClick={() => void publishSmart(playlist, tracks)}>
            <CloudUpload size={16} /> {linked ? 'Update on YouTube' : 'Save to YouTube'}
          </button>
          <button className="icon-btn" aria-label="More" onClick={(e) => openMenuAt(e.currentTarget, more)}>
            <MoreHorizontal size={20} />
          </button>
        </PlayButtons>
      </Hero>
      {tracks.length === 0 ? (
        <div className="empty">No songs match these rules yet. Smart playlists look through every playlist in your library, plus anything you have tagged or played here.</div>
      ) : (
        <TrackList tracks={tracks} />
      )}
    </div>
  )
}

const newRule = (): Rule => ({ id: uid(), field: 'artist', op: 'contains', value: '' })

const SORT_LABELS: Record<SmartSort, string> = {
  artist: 'Artist',
  title: 'Title',
  album: 'Album',
  duration: 'Length',
  plays: 'Plays here',
  lastPlayed: 'Last played',
  random: 'Random'
}

function SmartEditor(props: { initial?: SmartPlaylist }): ReactNode {
  const [draft, setDraft] = useState<SmartPlaylist>(
    () => props.initial ?? { id: uid(), name: '', match: 'all', rules: [newRule()], sort: 'artist', desc: false, limit: 0 }
  )
  const tags = useMeta((s) => s.tags)
  const playlists = useLibrary((s) => s.playlists)
  const index = useLibraryIndex()
  const ctx = useRuleContext()
  const count = useMemo(() => evaluate({ ...draft, limit: 0 }, index, ctx).length, [draft, index, ctx])

  const patchRule = (id: string, patch: Partial<Rule>): void => setDraft((d) => ({ ...d, rules: d.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) }))
  const save = (): void => {
    const name = draft.name.trim()
    if (!name) return
    saveSmart({ ...draft, name })
    closeModal()
    navigate({ name: 'smart', id: draft.id })
  }

  return (
    <Modal
      wide
      title={props.initial ? 'Edit smart playlist' : 'New smart playlist'}
      onClose={closeModal}
      footer={
        <>
          <span className="modal-note">
            {plural(count, 'song')} match{count === 1 ? 'es' : ''}
            {draft.limit > 0 && count > draft.limit ? `, showing ${draft.limit}` : ''}
          </span>
          <button className="btn" onClick={closeModal}>
            Cancel
          </button>
          <button className="btn primary" disabled={!draft.name.trim()} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <label className="field-label">Name</label>
      <input className="input" autoFocus value={draft.name} placeholder="e.g. Unplayed favourites" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />

      <div className="rule-match">
        Include songs that match
        <select className="select" value={draft.match} onChange={(e) => setDraft({ ...draft, match: e.target.value as 'all' | 'any' })}>
          <option value="all">all of these rules</option>
          <option value="any">any of these rules</option>
        </select>
      </div>

      <div className="rules">
        {draft.rules.map((rule) => {
          const field = fieldDef(rule.field)
          const op = opDef(rule)
          return (
            <div className="rule" key={rule.id}>
              <select
                className="select"
                value={rule.field}
                onChange={(e) => {
                  const next = fieldDef(e.target.value as RuleField)
                  patchRule(rule.id, { field: next.id, op: next.ops[0].id, value: '' })
                }}
              >
                {FIELDS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select
                className="select"
                value={op.id}
                onChange={(e) => {
                  const next = field.ops.find((o) => o.id === e.target.value) ?? field.ops[0]
                  patchRule(rule.id, { op: next.id, value: next.input === op.input ? rule.value : '' })
                }}
              >
                {field.ops.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
              {op.input === 'text' && <input className="input" value={rule.value} placeholder="text" onChange={(e) => patchRule(rule.id, { value: e.target.value })} />}
              {op.input === 'number' && (
                <div className="rule-number">
                  <input className="input" type="number" min={0} value={rule.value} placeholder="0" onChange={(e) => patchRule(rule.id, { value: e.target.value })} />
                  <span>{op.unit}</span>
                </div>
              )}
              {op.input === 'tag' && (
                <select className="select grow" value={rule.value} onChange={(e) => patchRule(rule.id, { value: e.target.value })}>
                  <option value="">{tags.length ? 'Choose a tag' : 'No tags yet'}</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
              {op.input === 'playlist' && (
                <select className="select grow" value={rule.value} onChange={(e) => patchRule(rule.id, { value: e.target.value })}>
                  <option value="">Choose a playlist</option>
                  {playlists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              )}
              {op.input === 'none' && <div className="grow" />}
              <button className="icon-btn small" aria-label="Remove rule" onClick={() => setDraft({ ...draft, rules: draft.rules.filter((r) => r.id !== rule.id) })}>
                <X size={15} />
              </button>
            </div>
          )
        })}
        <button className="btn small" onClick={() => setDraft({ ...draft, rules: [...draft.rules, newRule()] })}>
          <Plus size={14} /> Add rule
        </button>
      </div>

      <div className="rule-options">
        <div>
          <label className="field-label">Order by</label>
          <div className="rule-row">
            <select className="select" value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value as SmartSort })}>
              {(Object.keys(SORT_LABELS) as SmartSort[]).map((s) => (
                <option key={s} value={s}>
                  {SORT_LABELS[s]}
                </option>
              ))}
            </select>
            <select className="select" value={draft.desc ? 'desc' : 'asc'} onChange={(e) => setDraft({ ...draft, desc: e.target.value === 'desc' })}>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </div>
        </div>
        <div>
          <label className="field-label">Limit (0 for none)</label>
          <input className="input" type="number" min={0} value={draft.limit} onChange={(e) => setDraft({ ...draft, limit: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
        </div>
      </div>
    </Modal>
  )
}

export function openSmartEditor(existing?: SmartPlaylist): void {
  openModal(<SmartEditor initial={existing} />)
}

// ---------- tags ----------

export function TagView(props: { id: string }): ReactNode {
  const tag = useMeta((s) => s.tags.find((t) => t.id === props.id))
  const trackTags = useMeta((s) => s.trackTags)
  const index = useLibraryIndex()
  const tracks = useMemo(
    () =>
      index.tracks
        .filter((t) => (trackTags[t.videoId] ?? []).includes(props.id))
        .sort((a, b) => artistNames(a).localeCompare(artistNames(b)) || a.title.localeCompare(b.title)),
    [index, trackTags, props.id]
  )
  if (!tag) return <Notice title="This tag no longer exists" />

  const more: MenuItem[] = [
    {
      label: 'Rename…',
      icon: <TextCursorInput size={I} />,
      onClick: async () => {
        const name = await askText({ title: 'Rename tag', initial: tag.name })
        if (name) updateTag(tag.id, { name })
      }
    },
    {
      label: 'Colour',
      icon: <Palette size={I} />,
      children: TAG_COLORS.map((color): MenuItem => ({ label: color === tag.color ? 'Current' : ' ', color, onClick: () => updateTag(tag.id, { color }) }))
    },
    { label: 'Add all to playlist', icon: <ListPlus size={I} />, children: playlistSubmenu(tracks) },
    { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => addToQueue(tracks) },
    { separator: true },
    {
      label: 'Delete tag',
      icon: <Trash2 size={I} />,
      danger: true,
      onClick: async () => {
        const ok = await askConfirm({ title: `Delete the tag “${tag.name}”?`, body: `It will be taken off ${plural(tracks.length, 'song')}. The songs themselves stay.`, confirm: 'Delete tag', danger: true })
        if (ok) {
          deleteTag(tag.id)
          navigate({ name: 'library' })
        }
      }
    }
  ]

  return (
    <div className="view">
      <Hero
        artNode={
          <div className="hero-art glyph" style={{ '--tag': tag.color } as React.CSSProperties}>
            <TagIcon size={68} />
          </div>
        }
        kind="Tag"
        title={tag.name}
        meta={
          <>
            <span>{plural(tracks.length, 'song')}</span>
            {totalOf(tracks) > 0 && <span>{fmtTotal(totalOf(tracks))}</span>}
          </>
        }
      >
        <PlayButtons tracks={tracks}>
          <button className="btn big" disabled={tracks.length === 0} onClick={() => void createPlaylist(tag.name, tracks, 'Songs tagged ' + tag.name)}>
            <CloudUpload size={16} /> Save as YouTube playlist
          </button>
          <button className="icon-btn" aria-label="More" onClick={(e) => openMenuAt(e.currentTarget, more)}>
            <MoreHorizontal size={20} />
          </button>
        </PlayButtons>
      </Hero>
      {tracks.length === 0 ? (
        <div className="empty">Nothing is tagged “{tag.name}” yet. Right-click any song, or select several, and choose Tags.</div>
      ) : (
        <TrackList tracks={tracks} />
      )}
    </div>
  )
}

// ---------- listening history ----------

export function RecentView(): ReactNode {
  const stats = useMeta((s) => s.stats)
  const known = useMeta((s) => s.known)
  const tracks = useMemo(
    () =>
      Object.entries(stats)
        .sort((a, b) => b[1].last - a[1].last)
        .slice(0, 300)
        .map(([videoId]) => known[videoId])
        .filter((t): t is Track => !!t),
    [stats, known]
  )
  return (
    <div className="view">
      <Hero
        artNode={
          <div className={cx('hero-art glyph history')}>
            <History size={68} />
          </div>
        }
        kind="On this computer"
        title="Recently played"
        meta={<span>{plural(tracks.length, 'song')}</span>}
      >
        <PlayButtons tracks={tracks} />
      </Hero>
      {tracks.length === 0 ? <div className="empty">Songs you play in this app show up here.</div> : <TrackList tracks={tracks} />}
    </div>
  )
}

// ---------- listening stats ----------

export function StatsView(): ReactNode {
  const stats = useMeta((s) => s.stats)
  const known = useMeta((s) => s.known)

  const data = useMemo(() => {
    const entries = Object.entries(stats)
      .map(([videoId, st]) => ({ st, track: known[videoId] }))
      .filter((e): e is { st: Stat; track: Track } => !!e.track)
    const totalPlays = entries.reduce((n, e) => n + e.st.plays, 0)
    const estSeconds = entries.reduce((n, e) => n + e.st.plays * (e.track.duration ?? 0), 0)
    const topTracks = [...entries].sort((a, b) => b.st.plays - a.st.plays).slice(0, 25).map((e) => e.track)
    const artistMap = new Map<string, { name: string; id?: string; plays: number; thumb?: string }>()
    for (const e of entries) {
      const artists = e.track.artists.length ? e.track.artists : [{ name: 'Unknown artist' }]
      for (const a of artists) {
        const key = a.id ?? a.name.toLowerCase()
        const cur = artistMap.get(key) ?? { name: a.name, id: a.id, plays: 0, thumb: e.track.thumb }
        cur.plays += e.st.plays
        if (!cur.thumb) cur.thumb = e.track.thumb
        artistMap.set(key, cur)
      }
    }
    const topArtists = [...artistMap.values()].sort((a, b) => b.plays - a.plays).slice(0, 8)
    return { count: entries.length, totalPlays, estSeconds, topTracks, topArtists }
  }, [stats, known])

  if (data.count === 0) {
    return (
      <div className="view">
        <h1 className="page-title">Listening stats</h1>
        <div className="empty">Play some songs in the app and your stats build up here.</div>
      </div>
    )
  }

  const maxArtist = data.topArtists[0]?.plays || 1
  return (
    <div className="view">
      <h1 className="page-title">Listening stats</h1>
      <p className="stats-note">Counted from what you’ve played in Modern Music.</p>
      <div className="stat-tiles">
        <div className="stat-tile">
          <div className="stat-num">{data.totalPlays.toLocaleString()}</div>
          <div className="stat-label">plays</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{data.count.toLocaleString()}</div>
          <div className="stat-label">unique songs</div>
        </div>
        <div className="stat-tile">
          <div className="stat-num">{fmtTotal(data.estSeconds) || '0m'}</div>
          <div className="stat-label">listening time (est.)</div>
        </div>
      </div>

      {data.topArtists.length > 0 && (
        <section className="shelf">
          <h2>Top artists</h2>
          <div className="stat-bars">
            {data.topArtists.map((a) => (
              <button key={a.name} className="stat-bar" disabled={!a.id} onClick={() => a.id && navigate({ name: 'artist', id: a.id })}>
                <Art src={a.thumb} size={36} round />
                <span className="stat-bar-name">{a.name}</span>
                <span className="stat-bar-track">
                  <span className="stat-bar-fill" style={{ width: `${(a.plays / maxArtist) * 100}%` }} />
                </span>
                <span className="stat-bar-count">{plural(a.plays, 'play')}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="shelf">
        <h2>Most played</h2>
        <TrackList tracks={data.topTracks} />
      </section>
    </div>
  )
}
