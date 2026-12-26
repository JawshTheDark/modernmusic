import { useState, type ReactNode } from 'react'
import {
  ArrowLeftRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  Heart,
  History,
  Home,
  Library,
  ListEnd,
  ListMusic,
  ListStart,
  Palette,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  TextCursorInput,
  Trash2
} from 'lucide-react'
import type { Card, PlaylistSummary } from '../../../shared/types'
import { folderSubmenu, mixFromCard, newPlaylistFrom, playCard } from '../lib/actions'
import { endDrag, getDrag, startDrag } from '../lib/dnd'
import { cx } from '../lib/util'
import { addToPlaylist, deletePlaylist, editPlaylist, LIKED, loadPlaylist, refreshLibrary, removeFromLibrary, useLibrary } from '../state/library'
import {
  addFolder,
  deleteFolder,
  deleteSmart,
  deleteTag,
  hidePlaylist,
  place,
  renameFolder,
  TAG_COLORS,
  toggleFolder,
  unhidePlaylist,
  updateTag,
  useMeta,
  type Folder,
  type SmartPlaylist
} from '../state/meta'
import { navigate, openMenu, openMenuAt, toast, useUI, type MenuItem, type Route } from '../state/ui'
import { usePrefs } from '../state/prefs'
import { openSmartEditor } from '../views/Local'
import { Art } from './Basics'
import { askConfirm, askText } from './Dialogs'
import { openTransfer } from './Spotify'

const I = 15

function NavLink(props: { route: Route; icon: ReactNode; label: string; badge?: string }): ReactNode {
  const active = useUI((s) => s.route.name === props.route.name)
  return (
    <button className={cx('nav-link', active && 'active')} onClick={() => navigate(props.route)}>
      {props.icon}
      <span>{props.label}</span>
      {props.badge && <span className="exp-badge">{props.badge}</span>}
    </button>
  )
}

const asCard = (p: PlaylistSummary): Card => ({ kind: 'playlist', id: p.id, title: p.title, thumb: p.thumb })

function PlaylistRow(props: { playlist: PlaylistSummary }): ReactNode {
  const p = props.playlist
  const active = useUI((s) => s.route.name === 'playlist' && s.route.id === p.id)
  // No count for a playlist YouTube has not shown us: "0 songs" would be a guess.
  const count = useLibrary((s) => (s.details[p.id]?.found === false ? undefined : s.details[p.id]?.tracks.length))
  const editable = useLibrary((s) => s.details[p.id]?.editable)
  const [over, setOver] = useState(false)
  const key = 'pl:' + p.id
  const liked = p.id === LIKED
  const canDrop = liked || editable !== false

  const menu = (): MenuItem[] => {
    const items: MenuItem[] = [
      { label: 'Play', icon: <Play size={I} />, onClick: () => void playCard(asCard(p), 'play') },
      { label: 'Shuffle', icon: <Shuffle size={I} />, onClick: () => void playCard(asCard(p), 'shuffle') },
      { label: 'Play next', icon: <ListStart size={I} />, onClick: () => void playCard(asCard(p), 'next') },
      { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => void playCard(asCard(p), 'queue') },
      { label: 'Start a mix', icon: <Radio size={I} />, hint: 'radio', onClick: () => void mixFromCard(asCard(p)) },
      { separator: true },
      { label: 'Move to folder', icon: <FolderInput size={I} />, children: folderSubmenu(key) },
      { label: 'Copy to Spotify…', icon: <ArrowLeftRight size={I} />, onClick: () => openTransfer({ direction: 'toSpotify', ids: [p.id] }) },
      { label: 'Refresh from YouTube', icon: <RefreshCw size={I} />, onClick: () => void loadPlaylist(p.id, true) }
    ]
    if (!liked && editable) {
      items.push(
        {
          label: 'Rename…',
          icon: <TextCursorInput size={I} />,
          onClick: async () => {
            const title = await askText({ title: 'Rename playlist', initial: p.title })
            if (title && title !== p.title) await editPlaylist(p.id, { title })
          }
        },
        { separator: true },
        { label: 'Delete playlist', icon: <Trash2 size={I} />, danger: true, onClick: () => void deletePlaylist(p.id) }
      )
    } else if (!liked) {
      // Playlists you don't own (saved playlists, auto-generated mixes): send YouTube the real
      // "Remove from library", plus a local hide for mixes YouTube keeps re-recommending.
      items.push(
        { separator: true },
        { label: 'Remove from library', icon: <Trash2 size={I} />, danger: true, onClick: () => void removeFromLibrary(p.id) },
        {
          label: 'Hide from this app',
          icon: <EyeOff size={I} />,
          onClick: () => {
            hidePlaylist(p.id)
            toast(`Hidden “${p.title}”`, { action: { label: 'Undo', run: () => unhidePlaylist(p.id) } })
          }
        }
      )
    }
    return items
  }

  return (
    <button
      className={cx('side-item', active && 'active', over && 'drop')}
      draggable
      onClick={() => navigate({ name: 'playlist', id: p.id })}
      onContextMenu={(e) => openMenu(e, menu())}
      onDragStart={(e) => startDrag(e, { kind: 'sidebar', key }, p.title)}
      onDragEnd={endDrag}
      onDragOver={(e) => {
        if (getDrag()?.kind !== 'tracks' || !canDrop) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const d = getDrag()
        setOver(false)
        if (d?.kind !== 'tracks' || !canDrop) return
        e.preventDefault()
        endDrag()
        void addToPlaylist(p.id, d.tracks)
      }}
    >
      {liked ? (
        <span className="side-glyph liked">
          <Heart size={15} fill="currentColor" />
        </span>
      ) : (
        <Art src={p.thumb} size={32} />
      )}
      <span className="side-text">
        <span className="side-title">{liked ? 'Liked Music' : p.title}</span>
        <span className="side-sub">{count !== undefined ? `${count} songs` : (p.subtitle ?? 'Playlist')}</span>
      </span>
    </button>
  )
}

function SmartRow(props: { playlist: SmartPlaylist }): ReactNode {
  const s = props.playlist
  const active = useUI((u) => u.route.name === 'smart' && u.route.id === s.id)
  const key = 'smart:' + s.id
  return (
    <button
      className={cx('side-item', active && 'active')}
      draggable
      onClick={() => navigate({ name: 'smart', id: s.id })}
      onDragStart={(e) => startDrag(e, { kind: 'sidebar', key }, s.name)}
      onDragEnd={endDrag}
      onContextMenu={(e) =>
        openMenu(e, [
          { label: 'Edit rules…', icon: <SlidersHorizontal size={I} />, onClick: () => openSmartEditor(s) },
          { label: 'Move to folder', icon: <FolderInput size={I} />, children: folderSubmenu(key) },
          { separator: true },
          {
            label: 'Delete smart playlist',
            icon: <Trash2 size={I} />,
            danger: true,
            onClick: async () => {
              if (await askConfirm({ title: `Delete “${s.name}”?`, body: 'Only the rules are deleted.', confirm: 'Delete', danger: true })) deleteSmart(s.id)
            }
          }
        ])
      }
    >
      <span className="side-glyph smart">
        <Sparkles size={15} />
      </span>
      <span className="side-text">
        <span className="side-title">{s.name}</span>
        <span className="side-sub">Smart playlist</span>
      </span>
    </button>
  )
}

/** Accepts sidebar items dragged onto it (a folder, or the "no folder" area). */
function useFolderDrop(folderId: string | null): { over: boolean; handlers: Record<string, (e: React.DragEvent) => void> } {
  const [over, setOver] = useState(false)
  return {
    over,
    handlers: {
      onDragOver: (e) => {
        if (getDrag()?.kind !== 'sidebar') return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      },
      onDragLeave: (e) => {
        if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (e) => {
        const d = getDrag()
        setOver(false)
        if (d?.kind !== 'sidebar') return
        e.preventDefault()
        endDrag()
        place(d.key, folderId)
      }
    }
  }
}

function FolderBlock(props: { folder: Folder; children: ReactNode; count: number }): ReactNode {
  const f = props.folder
  const drop = useFolderDrop(f.id)
  return (
    <div className={cx('folder', drop.over && 'drop')} {...drop.handlers}>
      <button
        className="folder-head"
        onClick={() => toggleFolder(f.id)}
        onContextMenu={(e) =>
          openMenu(e, [
            {
              label: 'Rename…',
              icon: <TextCursorInput size={I} />,
              onClick: async () => {
                const name = await askText({ title: 'Rename folder', initial: f.name })
                if (name) renameFolder(f.id, name)
              }
            },
            {
              label: 'Delete folder',
              icon: <Trash2 size={I} />,
              danger: true,
              onClick: async () => {
                const ok = await askConfirm({ title: `Delete the folder “${f.name}”?`, body: 'The playlists inside it are kept and move back to the main list.', confirm: 'Delete folder', danger: true })
                if (ok) deleteFolder(f.id)
              }
            }
          ])
        }
      >
        {f.open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <FolderIcon size={15} />
        <span className="folder-name">{f.name}</span>
        <span className="folder-count">{props.count}</span>
      </button>
      {f.open && <div className="folder-body">{props.count === 0 ? <div className="folder-empty">Drag playlists here</div> : props.children}</div>}
    </div>
  )
}

export function Sidebar(): ReactNode {
  const playlists = useLibrary((s) => s.playlists)
  const experimentalSongs = usePrefs((s) => s.experimentalSongs)
  const sync = useLibrary((s) => s.sync)
  const signedIn = useLibrary((s) => !!s.account?.signedIn)
  const folders = useMeta((s) => s.folders)
  const placement = useMeta((s) => s.placement)
  const smart = useMeta((s) => s.smart)
  const hidden = useMeta((s) => s.hidden)
  const tags = useMeta((s) => s.tags)
  const trackTags = useMeta((s) => s.trackTags)
  const tagRoute = useUI((s) => (s.route.name === 'tag' ? s.route.id : null))
  const [filter, setFilter] = useState('')
  const loose = useFolderDrop(null)

  const q = filter.trim().toLowerCase()
  const hiddenSet = new Set(hidden)
  const visiblePlaylists = playlists.filter((p) => !hiddenSet.has(p.id) && (!q || p.title.toLowerCase().includes(q)))
  const visibleSmart = smart.filter((s) => !q || s.name.toLowerCase().includes(q))
  const hiddenPlaylists = hidden.map((id) => playlists.find((p) => p.id === id)).filter((p): p is PlaylistSummary => !!p)
  const folderIds = new Set(folders.map((f) => f.id))
  const inFolder = (key: string): string | null => (placement[key] && folderIds.has(placement[key]) ? placement[key] : null)
  const liked = visiblePlaylists.find((p) => p.id === LIKED)

  const rowsFor = (folderId: string | null): ReactNode[] => [
    ...visibleSmart.filter((s) => inFolder('smart:' + s.id) === folderId).map((s) => <SmartRow key={'s' + s.id} playlist={s} />),
    ...visiblePlaylists.filter((p) => p.id !== LIKED && inFolder('pl:' + p.id) === folderId).map((p) => <PlaylistRow key={p.id} playlist={p} />)
  ]

  const tagCounts = new Map<string, number>()
  for (const ids of Object.values(trackTags)) for (const id of ids) tagCounts.set(id, (tagCounts.get(id) ?? 0) + 1)

  const addMenu: MenuItem[] = [
    { label: 'New playlist…', icon: <Plus size={I} />, disabled: !signedIn, onClick: () => void newPlaylistFrom([]) },
    { label: 'New smart playlist…', icon: <Sparkles size={I} />, onClick: () => openSmartEditor() },
    {
      label: 'New folder…',
      icon: <FolderPlus size={I} />,
      onClick: async () => {
        const name = await askText({ title: 'New folder', label: 'Folder name', confirm: 'Create' })
        if (name) addFolder(name)
      }
    }
  ]

  return (
    <aside className="sidebar">
      <nav className="nav">
        <NavLink route={{ name: 'home' }} icon={<Home size={18} />} label="Home" />
        <NavLink route={{ name: 'library' }} icon={<Library size={18} />} label="Library" />
        {experimentalSongs && <NavLink route={{ name: 'songs' }} icon={<ListMusic size={18} />} label="Song list" badge="Exp" />}
        <NavLink route={{ name: 'recent' }} icon={<History size={18} />} label="History" />
        <NavLink route={{ name: 'stats' }} icon={<BarChart3 size={18} />} label="Listening stats" />
      </nav>

      <div className="side-head">
        <span>Playlists</span>
        <button className="icon-btn small" aria-label="Add" title="New playlist, smart playlist or folder" onClick={(e) => openMenuAt(e.currentTarget, addMenu)}>
          <Plus size={16} />
        </button>
      </div>
      {playlists.length + smart.length > 10 && (
        <div className="filter side-filter">
          <Search size={14} />
          <input placeholder="Filter playlists" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      )}

      <div className="side-scroll">
        {liked && <PlaylistRow playlist={liked} />}
        {folders.map((f) => {
          const rows = rowsFor(f.id)
          if (q && rows.length === 0) return null
          return (
            <FolderBlock key={f.id} folder={f} count={rows.length}>
              {rows}
            </FolderBlock>
          )
        })}
        <div className={cx('loose', loose.over && 'drop')} {...loose.handlers}>
          {rowsFor(null)}
          {playlists.length === 0 && smart.length === 0 && <div className="side-empty">{signedIn ? 'No playlists yet.' : 'Sign in to see your playlists.'}</div>}
        </div>

        {hiddenPlaylists.length > 0 && (
          <button
            className="side-hidden"
            onClick={(e) =>
              openMenuAt(e.currentTarget, [
                { label: 'Hidden from this app', heading: true },
                ...hiddenPlaylists.map((p): MenuItem => ({ label: p.title, icon: <Eye size={I} />, onClick: () => unhidePlaylist(p.id) })),
                { separator: true },
                { label: 'Show all', icon: <Eye size={I} />, onClick: () => hiddenPlaylists.forEach((p) => unhidePlaylist(p.id)) }
              ])
            }
          >
            <EyeOff size={13} /> Show hidden ({hiddenPlaylists.length})
          </button>
        )}

        {tags.length > 0 && (
          <>
            <div className="side-head tags-head">
              <span>Tags</span>
            </div>
            <div className="side-tags">
              {tags.map((tag) => (
                <button
                  key={tag.id}
                  className={cx('side-tag', tagRoute === tag.id && 'active')}
                  style={{ '--tag': tag.color } as React.CSSProperties}
                  onClick={() => navigate({ name: 'tag', id: tag.id })}
                  onContextMenu={(e) =>
                    openMenu(e, [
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
                      { separator: true },
                      {
                        label: 'Delete tag',
                        icon: <Trash2 size={I} />,
                        danger: true,
                        onClick: async () => {
                          if (await askConfirm({ title: `Delete the tag “${tag.name}”?`, body: 'It is removed from every song. The songs stay.', confirm: 'Delete tag', danger: true })) deleteTag(tag.id)
                        }
                      }
                    ])
                  }
                >
                  <span className="dot" />
                  <span className="side-tag-name">{tag.name}</span>
                  <span className="side-tag-count">{tagCounts.get(tag.id) ?? 0}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="side-foot">
        {sync ? (
          <span className="sync">
            <RefreshCw size={13} className="spin" /> Syncing library {sync.done}/{sync.total}
          </span>
        ) : signedIn ? (
          <button className="link-btn" onClick={() => void refreshLibrary(true)}>
            <RefreshCw size={13} /> Refresh library
          </button>
        ) : null}
      </div>
    </aside>
  )
}
