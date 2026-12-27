// The mini player: a small window that stays on top. It is the same page as the app with a
// different face. It plays nothing itself; it shows what the main window says is playing and
// passes button presses back to it.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Cast, Heart, Maximize2, Music, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX, X } from 'lucide-react'
import type { NowPlaying } from '../../../shared/types'
import { cx, fmtTime } from '../lib/util'
import { usePlayer } from '../state/player'
import { useLyrics } from './Lyrics'
import { mainKey } from './Shortcuts'

/** How far the player gets between two reports, so the bar and the lyrics move smoothly. */
function useNow(): NowPlaying | null {
  const [now, setNow] = useState<NowPlaying | null>(null)
  useEffect(() => {
    const stop = window.api.onEvent((event) => {
      if (event.type !== 'now') return
      const n = event.now
      setNow(n)
      // The lyrics read the player's state, so this window keeps a copy of the part they need.
      usePlayer.setState({
        queue: n ? [{ uid: n.videoId, order: 0, track: { videoId: n.videoId, title: n.title, artists: n.artists.map((name) => ({ name })), album: n.album ? { name: n.album } : undefined, duration: n.duration || undefined } }] : [],
        index: n ? 0 : -1,
        time: n?.time ?? 0
      })
    })
    void window.api.mini('ready')
    return stop
  }, [])
  return now
}

export function Mini(): ReactNode {
  const now = useNow()
  const { lines, current } = useLyrics()
  const [drag, setDrag] = useState<number | null>(null)
  const [level, setLevel] = useState<number | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const fade = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef(0)
  const playing = now?.status === 'playing' || now?.status === 'loading'

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && !(e.target as HTMLElement).closest('button')) {
        e.preventDefault()
        window.api.miniDo('toggle')
      } else if (mainKey(e) && e.key === 'ArrowRight') window.api.miniDo('next')
      else if (mainKey(e) && e.key === 'ArrowLeft') window.api.miniDo('prev')
      else if (e.key === 'Escape') void window.api.mini('expand')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const at = (clientX: number): number => {
    const rect = bar.current?.getBoundingClientRect()
    if (!rect || !now || rect.width === 0) return 0
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * now.duration
  }
  const onWheel = (e: React.WheelEvent): void => {
    if (!now) return
    pending.current -= e.deltaY
    const percent = Math.trunc(pending.current / 20)
    if (percent === 0) return
    pending.current -= percent * 20
    const to = Math.max(0, Math.min(100, (level ?? (now.muted ? 0 : now.volume)) + percent))
    if (!(now.muted && percent < 0)) window.api.miniDo('volume', to)
    setLevel(to)
    clearTimeout(fade.current)
    fade.current = setTimeout(() => setLevel(null), 1200)
  }

  const time = drag ?? now?.time ?? 0
  const pct = now && now.duration > 0 ? Math.min(100, (time / now.duration) * 100) : 0
  const line = current >= 0 ? lines[current]?.text : ''

  return (
    <div className="mini" onWheel={onWheel}>
      {now?.thumb && <div className="mini-bg" style={{ backgroundImage: `url("${now.thumb}")` }} />}
      <div className="mini-art">{now?.thumb ? <img src={now.thumb} alt="" referrerPolicy="no-referrer" draggable={false} /> : <Music size={30} />}</div>
      <div className="mini-main">
        <div className="mini-top">
          <div className="mini-text">
            <div className="mini-title" title={now?.title}>
              {now?.title ?? 'Nothing playing'}
            </div>
            <div className="mini-artist">{now?.ad ? 'Advertisement from YouTube' : now?.artist}</div>
          </div>
          <button
            className={cx('mini-target', now?.target && 'on')}
            title={now?.target ? `Playing on ${now.target} — click to switch back to this PC` : 'Switch output device'}
            aria-label="Switch output device"
            onClick={() => window.api.miniDo('target')}
          >
            <Cast size={12} />
            {now?.target && <span>{now.target}</span>}
          </button>
          <button className="icon-btn small" title="Back to the full window" aria-label="Back to the full window" onClick={() => void window.api.mini('expand')}>
            <Maximize2 size={14} />
          </button>
          <button className="icon-btn small" title="Close the mini player" aria-label="Close the mini player" onClick={() => void window.api.mini('close')}>
            <X size={15} />
          </button>
        </div>
        <div className="mini-line">{level !== null ? `Volume ${level}%` : lines.length > 0 ? line || '♪' : ''}</div>
        <div className="mini-controls">
          <button className={cx('icon-btn small', now?.liked && 'mini-liked')} title={now?.liked ? 'Remove like' : 'Like'} aria-label="Like" disabled={!now} onClick={() => window.api.miniDo('like')}>
            <Heart size={15} fill={now?.liked ? 'currentColor' : 'none'} />
          </button>
          <span className="grow" />
          <button className="icon-btn small" title="Previous" aria-label="Previous" disabled={!now} onClick={() => window.api.miniDo('prev')}>
            <SkipBack size={16} fill="currentColor" />
          </button>
          <button className="play-main" title={playing ? 'Pause' : 'Play'} aria-label={playing ? 'Pause' : 'Play'} disabled={!now} onClick={() => window.api.miniDo('toggle')}>
            {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <button className="icon-btn small" title="Next" aria-label="Next" disabled={!now} onClick={() => window.api.miniDo('next')}>
            <SkipForward size={16} fill="currentColor" />
          </button>
          <span className="grow" />
          <button className="icon-btn small" title={now?.muted ? 'Unmute' : 'Mute (scroll to change the volume)'} aria-label="Mute" disabled={!now} onClick={() => window.api.miniDo('mute')}>
            {now?.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
        </div>
      </div>
      <div className="mini-seek">
        <span>{now ? fmtTime(time) : ''}</span>
        <div
          ref={bar}
          className="mini-track"
          onPointerDown={(e) => {
            if (!now || now.ad || now.duration <= 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrag(at(e.clientX))
          }}
          onPointerMove={(e) => drag !== null && setDrag(at(e.clientX))}
          onPointerUp={(e) => {
            if (drag === null) return
            window.api.miniDo('seek', at(e.clientX))
            setDrag(null)
          }}
          onPointerCancel={() => setDrag(null)}
        >
          <div className="mini-rail">
            <div style={{ width: `${pct}%` }} />
          </div>
        </div>
        <span>{now ? fmtTime(now.duration) : ''}</span>
      </div>
    </div>
  )
}
