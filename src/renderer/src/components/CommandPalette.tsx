// A Ctrl+K command palette: jump to any screen or playlist, run playback and library
// actions, or fall through to a YouTube search — all from the keyboard.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, AudioLines, BarChart3, Download, FolderPlus, History, Home, Library, Link2, ListMusic, Play, Plus, Repeat, Search, Shuffle, SkipBack, SkipForward, Smartphone, Sparkles, Upload, Settings, Keyboard, PictureInPicture2, Undo2, Users } from 'lucide-react'
import { newPlaylistFrom } from '../lib/actions'
import { exportBackup, importBackup } from '../lib/backup'
import { isMusicLink, openSharedLink } from '../lib/share'
import { openCompare } from './PlaylistCompare'
import { openConnect } from './ConnectDialog'
import { openSpotify, openTransfer } from './Spotify'
import { cx, scrollWithin } from '../lib/util'
import { LIKED, useLibrary } from '../state/library'
import { addFolder, useMeta } from '../state/meta'
import { cycleRepeat, next, prev, restoreQueue, toggle, toggleShuffle } from '../state/player'
import { closePalette, navigate, openVisual, toggleQueue, useUI, type Route } from '../state/ui'
import { checkForUpdate } from '../lib/update'
import { openSettings } from './Settings'
import { openShortcuts } from './Shortcuts'
import { openTogether } from './Together'
import { openSmartEditor } from '../views/Local'
import { askText } from './Dialogs'

interface Command {
  id: string
  title: string
  hint?: string
  icon: ReactNode
  run: () => void
}

export function CommandPalette(): ReactNode {
  const playlists = useLibrary((s) => s.playlists)
  const hidden = useMeta((s) => s.hidden)
  const smart = useMeta((s) => s.smart)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => input.current?.focus(), [])

  const commands = useMemo<Command[]>(() => {
    const go = (route: Route) => () => {
      navigate(route)
      closePalette()
    }
    const act = (fn: () => void) => () => {
      fn()
      closePalette()
    }
    const base: Command[] = [
      { id: 'home', title: 'Go to Home', icon: <Home size={16} />, run: go({ name: 'home' }) },
      { id: 'library', title: 'Go to Library', icon: <Library size={16} />, run: go({ name: 'library' }) },
      { id: 'songs', title: 'Go to Song list', hint: 'experimental · all songs', icon: <ListMusic size={16} />, run: go({ name: 'songs' }) },
      { id: 'recent', title: 'Go to Recently played', icon: <History size={16} />, run: go({ name: 'recent' }) },
      { id: 'stats', title: 'Go to Listening stats', icon: <BarChart3 size={16} />, run: go({ name: 'stats' }) },
      { id: 'playpause', title: 'Play / Pause', icon: <Play size={16} />, run: act(toggle) },
      { id: 'next', title: 'Next track', icon: <SkipForward size={16} />, run: act(() => next()) },
      { id: 'prev', title: 'Previous track', icon: <SkipBack size={16} />, run: act(prev) },
      { id: 'shuffle', title: 'Toggle shuffle', icon: <Shuffle size={16} />, run: act(toggleShuffle) },
      { id: 'repeat', title: 'Cycle repeat', icon: <Repeat size={16} />, run: act(cycleRepeat) },
      { id: 'queue', title: 'Toggle the queue', icon: <ListMusic size={16} />, run: act(toggleQueue) },
      { id: 'visual', title: 'Open visualizer', icon: <AudioLines size={16} />, run: act(openVisual) },
      { id: 'mini', title: 'Mini player', icon: <PictureInPicture2 size={16} />, run: act(() => void window.api.mini('open')) },
      { id: 'connect', title: 'Connect phone, tablet or another PC…', icon: <Smartphone size={16} />, run: act(openConnect) },
      { id: 'together', title: 'Listen together…', icon: <Users size={16} />, run: act(() => openTogether()) },
      { id: 'lastqueue', title: 'Bring back the last queue', icon: <Undo2 size={16} />, run: act(() => restoreQueue()) },
      { id: 'newpl', title: 'New playlist…', icon: <Plus size={16} />, run: act(() => void newPlaylistFrom([])) },
      { id: 'newsmart', title: 'New smart playlist…', icon: <Sparkles size={16} />, run: act(() => openSmartEditor()) },
      { id: 'compare', title: 'Compare playlists…', icon: <ArrowLeftRight size={16} />, run: act(() => openCompare()) },
      {
        id: 'openlink',
        title: 'Open a shared link…',
        hint: 'Spotify, Apple Music, YouTube',
        icon: <Link2 size={16} />,
        run: act(async () => {
          const link = await askText({ title: 'Open a shared link', label: 'Paste a Spotify, Apple Music, song.link or YouTube link', confirm: 'Open' })
          if (link) void openSharedLink(link)
        })
      },
      {
        id: 'newfolder',
        title: 'New folder…',
        icon: <FolderPlus size={16} />,
        run: act(async () => {
          const name = await askText({ title: 'New folder', label: 'Folder name', confirm: 'Create' })
          if (name) addFolder(name)
        })
      },
      { id: 'spotify', title: 'Spotify: connect…', icon: <ArrowLeftRight size={16} />, run: act(() => openSpotify()) },
      { id: 'transfer', title: 'Copy playlists between Spotify and YouTube Music…', icon: <ArrowLeftRight size={16} />, run: act(() => openTransfer()) },
      { id: 'backup', title: 'Back up to a file…', icon: <Download size={16} />, run: act(() => void exportBackup()) },
      { id: 'restore', title: 'Restore from a file…', icon: <Upload size={16} />, run: act(() => void importBackup()) },
      { id: 'settings', title: 'Settings…', icon: <Settings size={16} />, run: act(() => openSettings()) },
      { id: 'keys', title: 'Keyboard shortcuts', hint: '?', icon: <Keyboard size={16} />, run: act(() => openShortcuts()) },
      { id: 'update', title: 'Check for updates', icon: <Download size={16} />, run: act(() => void checkForUpdate()) }
    ]
    const dyn: Command[] = playlists
      .filter((p) => !hidden.includes(p.id))
      .map((p) => ({ id: 'pl' + p.id, title: p.id === LIKED ? 'Liked Music' : p.title, hint: 'Playlist', icon: <ListMusic size={16} />, run: go({ name: 'playlist', id: p.id }) }))
    const sm: Command[] = smart.map((s) => ({ id: 'sm' + s.id, title: s.name, hint: 'Smart playlist', icon: <Sparkles size={16} />, run: go({ name: 'smart', id: s.id }) }))
    return [...base, ...dyn, ...sm]
  }, [playlists, hidden, smart])

  const query = q.trim().toLowerCase()
  const results = useMemo(() => {
    const list = query ? commands.filter((c) => c.title.toLowerCase().includes(query) || c.hint?.toLowerCase().includes(query)) : commands
    const out = list.slice(0, 40)
    const typed = q.trim()
    // A pasted link opens in the player; anything else falls through to a search.
    if (isMusicLink(typed)) out.unshift({ id: 'link', title: 'Open this link in the player', hint: 'shared link', icon: <Link2 size={16} />, run: () => (void openSharedLink(typed), closePalette()) })
    else if (typed) out.push({ id: 'search', title: `Search for “${typed}”`, hint: 'YouTube', icon: <Search size={16} />, run: () => (navigate({ name: 'search', q: typed }), closePalette()) })
    return out
  }, [commands, query, q])

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    scrollWithin(listRef.current, '.palette-item.active', 'nearest')
  }, [active])

  const run = (i: number): void => results[i]?.run()

  return (
    <div className="palette-backdrop" onMouseDown={closePalette}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={18} />
          <input
            ref={input}
            value={q}
            placeholder="Type a command or search…"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((a) => Math.min(a + 1, results.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                run(active)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                closePalette()
              }
            }}
          />
        </div>
        <div className="palette-list" ref={listRef}>
          {results.length === 0 && <div className="palette-empty">No matching commands</div>}
          {results.map((c, i) => (
            <button key={c.id} className={cx('palette-item', i === active && 'active')} onMouseMove={() => setActive(i)} onClick={() => run(i)}>
              <span className="palette-icon">{c.icon}</span>
              <span className="palette-title">{c.title}</span>
              {c.hint && <span className="palette-hint">{c.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
