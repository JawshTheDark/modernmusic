// A full-screen visualizer for the now-playing track. The audio itself plays inside a separate
// hidden view, so these are procedural animations driven by the play/pause state and time
// (not a live frequency analysis) — smooth, lightweight, and risk-free for playback.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, AudioLines, Circle, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react'
import { artistNames, cx, thumb } from '../lib/util'
import { next, prev, toggle, usePlayer } from '../state/player'
import { closeVisual } from '../state/ui'

const STYLES = ['bars', 'wave', 'blobs'] as const
type Style = (typeof STYLES)[number]

const STYLE_ICON: Record<Style, ReactNode> = {
  bars: <Activity size={16} />,
  wave: <AudioLines size={16} />,
  blobs: <Circle size={16} />
}

function drawBars(ctx: CanvasRenderingContext2D, W: number, H: number, t: number, k: number): void {
  const n = 56
  const gap = W / n
  const bw = gap * 0.5
  const base = H * 0.06
  for (let i = 0; i < n; i++) {
    const a = Math.sin(t * 2.1 + i * 0.5) * 0.5 + Math.sin(t * 3.7 + i * 0.27) * 0.3 + Math.sin(t * 1.3 + i * 0.9) * 0.2
    const h = base + (a * 0.5 + 0.5) * H * 0.62 * k
    const x = i * gap + (gap - bw) / 2
    const y = H - h
    const r = Math.min(bw / 2, h / 2)
    ctx.beginPath()
    ctx.moveTo(x, H)
    ctx.lineTo(x, y + r)
    ctx.arcTo(x, y, x + r, y, r)
    ctx.lineTo(x + bw - r, y)
    ctx.arcTo(x + bw, y, x + bw, y + r, r)
    ctx.lineTo(x + bw, H)
    ctx.closePath()
    ctx.fill()
  }
}

function drawWave(ctx: CanvasRenderingContext2D, W: number, H: number, t: number, k: number): void {
  ctx.lineWidth = Math.max(2, H * 0.004)
  for (let layer = 0; layer < 3; layer++) {
    ctx.globalAlpha = 0.2 + layer * 0.3
    ctx.beginPath()
    for (let x = 0; x <= W; x += 6) {
      const p = x / W
      const y = H / 2 + Math.sin(p * 9 + t * 2 + layer * 0.8) * H * 0.16 * k * Math.sin(p * Math.PI)
      if (x === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
  ctx.globalAlpha = 1
}

function drawBlobs(ctx: CanvasRenderingContext2D, W: number, H: number, t: number, k: number): void {
  const min = Math.min(W, H)
  for (let i = 0; i < 6; i++) {
    const x = W * (0.14 + 0.145 * i) + Math.sin(t * 0.7 + i) * W * 0.05
    const y = H / 2 + Math.cos(t * 0.9 + i * 1.3) * H * 0.22
    const r = (0.05 + 0.035 * Math.sin(t * 2 + i)) * min * (0.5 + k)
    const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, r))
    g.addColorStop(0, 'rgba(255,90,120,0.45)')
    g.addColorStop(1, 'rgba(255,138,76,0)')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(x, y, Math.max(1, r), 0, Math.PI * 2)
    ctx.fill()
  }
}

export function Visualizer(): ReactNode {
  const item = usePlayer((s) => s.queue[s.index])
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering' || s.status === 'loading')
  const [style, setStyle] = useState<Style>('bars')
  const canvas = useRef<HTMLCanvasElement>(null)
  const playingRef = useRef(playing)
  const styleRef = useRef(style)
  playingRef.current = playing
  styleRef.current = style
  const track = item?.track

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeVisual()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    let raf = 0
    let k = 0
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const resize = (): void => {
      cv.width = Math.max(1, Math.floor(cv.clientWidth * dpr))
      cv.height = Math.max(1, Math.floor(cv.clientHeight * dpr))
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(cv)
    const start = performance.now()
    const draw = (now: number): void => {
      const t = (now - start) / 1000
      k += ((playingRef.current ? 1 : 0) - k) * 0.04
      const W = cv.width
      const H = cv.height
      ctx.clearRect(0, 0, W, H)
      const grad = ctx.createLinearGradient(0, 0, W, 0)
      grad.addColorStop(0, '#ff4d6d')
      grad.addColorStop(1, '#ff8a4c')
      ctx.fillStyle = grad
      ctx.strokeStyle = grad
      if (styleRef.current === 'bars') drawBars(ctx, W, H, t, k)
      else if (styleRef.current === 'wave') drawWave(ctx, W, H, t, k)
      else drawBlobs(ctx, W, H, t, k)
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  const art = thumb(track?.thumb, 512)
  return (
    <div className="visual">
      {art && <div className="visual-bg" style={{ backgroundImage: `url("${art}")` }} />}
      <canvas ref={canvas} className="visual-canvas" />
      <button className="visual-close icon-btn" aria-label="Close visualizer" onClick={closeVisual}>
        <X size={22} />
      </button>
      <div className="visual-styles">
        {STYLES.map((s) => (
          <button key={s} className={cx('visual-style icon-btn', s === style && 'active')} title={s} aria-label={s} onClick={() => setStyle(s)}>
            {STYLE_ICON[s]}
          </button>
        ))}
      </div>
      <div className="visual-center">
        {track ? (
          <>
            <img className={cx('visual-art', playing && 'playing')} src={art} alt="" referrerPolicy="no-referrer" draggable={false} />
            <div className="visual-title">{track.title}</div>
            <div className="visual-artist">{artistNames(track)}</div>
            <div className="visual-controls">
              <button className="icon-btn" aria-label="Previous" onClick={prev}>
                <SkipBack size={22} fill="currentColor" />
              </button>
              <button className="play-main" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>
                {playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
              </button>
              <button className="icon-btn" aria-label="Next" onClick={() => next()}>
                <SkipForward size={22} fill="currentColor" />
              </button>
            </div>
          </>
        ) : (
          <div className="visual-idle">Play something to see it move.</div>
        )}
      </div>
    </div>
  )
}
