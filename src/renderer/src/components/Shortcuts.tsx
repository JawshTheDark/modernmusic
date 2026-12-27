// Keyboard shortcuts, in one table that both runs them and lists them ("?").

import { useEffect } from 'react'
import { setLiked, useLibrary } from '../state/library'
import { currentItem, cycleRepeat, next, prev, restoreQueue, seek, setVolume, toggle, toggleMute, toggleShuffle, usePlayer } from '../state/player'
import { closeModal, closeVisual, goBack, goForward, openModal, openVisual, toast, togglePalette, toggleQueue, useUI } from '../state/ui'
import { quickToggleOutputTarget } from '../state/remote'
import { openConnect } from './ConnectDialog'
import { Modal } from './Dialogs'

interface Shortcut {
  /** as it is shown */
  keys: string
  what: string
  match: (e: KeyboardEvent) => boolean
  run?: () => void
  /** works while a dialog or the palette is open too */
  anywhere?: boolean
}

const MAC = window.api.platform === 'darwin'
/** Ctrl, or Cmd on a Mac (where Ctrl with the arrows belongs to the system). */
export const mainKey = (e: { ctrlKey: boolean; metaKey: boolean }): boolean => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
/** A shortcut as this computer's keyboard prints it. */
export const keyName = (keys: string): string => (MAC ? keys.replace('Ctrl', '⌘').replace('Alt', '⌥') : keys)

const plain = (key: string) => (e: KeyboardEvent) => !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === key
const ctrl = (key: string) => (e: KeyboardEvent) => mainKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === key
const ctrlShift = (key: string) => (e: KeyboardEvent) => mainKey(e) && !e.altKey && e.shiftKey && e.key.toLowerCase() === key
const alt = (key: string) => (e: KeyboardEvent) => e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === key

const nudge = (seconds: number): void => {
  const s = usePlayer.getState()
  if (s.duration > 0 && !s.ad) seek(Math.max(0, s.time + seconds))
}
const louder = (by: number): void => {
  const s = usePlayer.getState()
  setVolume((s.muted ? 0 : s.volume) + by)
  toast(`Volume ${usePlayer.getState().volume}%`, { id: 'volume' })
}

const GROUPS: { title: string; list: Shortcut[] }[] = [
  {
    title: 'Playing',
    list: [
      { keys: 'Space', what: 'Play or pause', match: (e) => e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && !(e.target as HTMLElement).closest('button'), run: toggle },
      { keys: 'Ctrl + →', what: 'Next song', match: ctrl('arrowright'), run: () => next() },
      { keys: 'Ctrl + ←', what: 'Previous song', match: ctrl('arrowleft'), run: prev },
      { keys: '→', what: 'Forward 5 seconds', match: plain('arrowright'), run: () => nudge(5) },
      { keys: '←', what: 'Back 5 seconds', match: plain('arrowleft'), run: () => nudge(-5) },
      { keys: 'Ctrl + ↑', what: 'Louder', match: ctrl('arrowup'), run: () => louder(5) },
      { keys: 'Ctrl + ↓', what: 'Quieter', match: ctrl('arrowdown'), run: () => louder(-5) },
      { keys: 'M', what: 'Mute', match: plain('m'), run: toggleMute },
      { keys: 'S', what: 'Shuffle', match: plain('s'), run: toggleShuffle },
      { keys: 'R', what: 'Repeat', match: plain('r'), run: cycleRepeat },
      {
        keys: 'L',
        what: 'Like the song',
        match: plain('l'),
        run: () => {
          const track = currentItem()?.track
          if (!track) return
          const liked = !useLibrary.getState().liked[track.videoId]
          void setLiked(track, liked)
        }
      }
    ]
  },
  {
    title: 'Getting around',
    list: [
      { keys: 'Ctrl + K', what: 'Find any command or playlist', match: ctrl('k'), run: togglePalette, anywhere: true },
      { keys: '/', what: 'Search', match: () => false }, // the search box listens for this itself
      { keys: 'Alt + ←', what: 'Back', match: alt('arrowleft'), run: goBack },
      { keys: 'Alt + →', what: 'Forward', match: alt('arrowright'), run: goForward },
      { keys: 'Q', what: 'Show or hide the queue', match: plain('q'), run: toggleQueue },
      { keys: 'Y', what: 'Lyrics', match: plain('y'), run: () => useUI.setState((s) => ({ queueOpen: true, lyricsOpen: !(s.queueOpen && s.lyricsOpen) })) },
      { keys: 'V', what: 'Visualizer', match: plain('v'), run: () => (useUI.getState().visualOpen ? closeVisual() : openVisual()) },
      { keys: 'I', what: 'Mini player', match: plain('i'), run: () => void window.api.mini('open') },
      { keys: 'Ctrl + Shift + D', what: 'Switch output device', match: ctrlShift('d'), run: () => void quickToggleOutputTarget().then((ok) => { if (!ok) openConnect() }) },
      { keys: 'Ctrl + Z', what: 'Bring back the last queue', match: ctrl('z'), run: () => restoreQueue() },
      { keys: '?', what: 'This list', match: (e) => e.key === '?' && !e.ctrlKey && !e.altKey, run: () => openShortcuts() }
    ]
  }
]
const ALL = GROUPS.flatMap((g) => g.list)

export function openShortcuts(): void {
  openModal(
    <Modal title="Keyboard shortcuts" onClose={closeModal} wide>
      <div className="shortcuts">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="setting-group">{g.title}</h3>
            {g.list.map((s) => (
              <div key={s.keys} className="shortcut">
                <span>{s.what}</span>
                <kbd>{keyName(s.keys)}</kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  )
}

/** Listens for the shortcuts for as long as the app is open. */
export function useShortcuts(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      const typing = !!(e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')
      const s = useUI.getState()
      const covered = !!s.modal || s.paletteOpen || !!s.menu
      const hit = ALL.find((k) => k.run && (k.anywhere || (!typing && !covered)) && k.match(e))
      if (!hit) return
      e.preventDefault()
      hit.run?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])
}
