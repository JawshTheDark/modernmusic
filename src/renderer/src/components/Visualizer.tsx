// A full-screen visualizer for the now-playing track. It captures the system audio output
// (see lib/spectrum) and draws several real, audio-reactive styles. When no signal is
// available it falls back to procedural motion so it still looks alive.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, AudioLines, LayoutGrid, Pause, Play, Radar, SkipBack, SkipForward, Waves, X } from 'lucide-react'
import { artistNames, cx, thumb } from '../lib/util'
import { getSpectrum, getWaveform, startSpectrum, stopSpectrum } from '../lib/spectrum'
import { next, prev, toggle, usePlayer } from '../state/player'
import { closeVisual } from '../state/ui'

const STYLES = ['bars', 'scope', 'radial', 'wave', 'spectro'] as const
type Style = (typeof STYLES)[number]

const STYLE_ICON: Record<Style, ReactNode> = {
  bars: <Activity size={16} />,
  scope: <Waves size={16} />,
  radial: <Radar size={16} />,
  wave: <AudioLines size={16} />,
  spectro: <LayoutGrid size={16} />
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
function heat(v: number): string {
  if (v <= 0.001) return 'rgb(12,12,18)'
  const s: [number, number, number][] = v < 0.5 ? [[22, 22, 32], [255, 77, 109]] : [[255, 77, 109], [255, 210, 140]]
  const f = v < 0.5 ? v / 0.5 : (v - 0.5) / 0.5
  return `rgb(${lerp(s[0][0], s[1][0], f) | 0},${lerp(s[0][1], s[1][1], f) | 0},${lerp(s[0][2], s[1][2], f) | 0})`
}

function bar(ctx: CanvasRenderingContext2D, x: number, bw: number, h: number, H: number): void {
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

function drawBars(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number, k: number): void {
  const n = bins ? bins.length : 64
  const gap = W / n
  const bw = gap * 0.55
  const base = H * 0.012
  for (let i = 0; i < n; i++) {
    const v = bins ? bins[i] / 255 : (Math.sin(t * 2.1 + i * 0.5) * 0.5 + Math.sin(t * 3.7 + i * 0.27) * 0.3 + Math.sin(t * 1.3 + i * 0.9) * 0.2) * 0.5 + 0.5
    const h = base + v * H * (bins ? 0.9 : 0.6 * k)
    bar(ctx, i * gap + (gap - bw) / 2, bw, Math.max(1, h), H)
  }
}

function drawWave(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number, k: number): void {
  const n = bins ? bins.length : 0
  ctx.lineWidth = Math.max(2, H * 0.004)
  for (let layer = 0; layer < 3; layer++) {
    ctx.globalAlpha = 0.22 + layer * 0.3
    ctx.beginPath()
    for (let x = 0; x <= W; x += 6) {
      const p = x / W
      const amp = bins ? (bins[Math.min(n - 1, Math.floor(p * n))] / 255) * H * 0.3 : H * 0.16 * k
      const y = H / 2 + Math.sin(p * (bins ? 12 : 9) + t * (bins ? 3 : 2) + layer * 0.8) * amp * Math.sin(p * Math.PI)
      if (x === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
  ctx.globalAlpha = 1
}

function drawScope(ctx: CanvasRenderingContext2D, W: number, H: number, w: number[] | null, t: number, k: number): void {
  const n = w ? w.length : 256
  ctx.lineWidth = Math.max(2, H * 0.005)
  ctx.lineJoin = 'round'
  ctx.beginPath()
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * W
    const v = w ? (w[i] - 128) / 128 : Math.sin(i * 0.08 + t * 4) * 0.3 * k
    const y = H / 2 + v * H * 0.4
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
}

function drawRadial(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number, k: number): void {
  const cx2 = W / 2
  const cy = H / 2
  const min = Math.min(W, H)
  const R = min * 0.2
  const n = bins ? bins.length : 72
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(2, ((2 * Math.PI * R) / n) * 0.55)
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2 - Math.PI / 2 + t * 0.08
    const v = bins ? bins[i] / 255 : (Math.sin(t * 2 + i * 0.4) * 0.5 + 0.5) * 0.5 * k
    const outer = R + min * 0.02 + v * min * 0.22
    const c = Math.cos(ang)
    const s = Math.sin(ang)
    ctx.beginPath()
    ctx.moveTo(cx2 + c * R, cy + s * R)
    ctx.lineTo(cx2 + c * outer, cy + s * outer)
    ctx.stroke()
  }
  ctx.lineCap = 'butt'
}

export function Visualizer(): ReactNode {
  const item = usePlayer((s) => s.queue[s.index])
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering' || s.status === 'loading')
  const [style, setStyle] = useState<Style>('bars')
  const [reactive, setReactive] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const playingRef = useRef(playing)
  const styleRef = useRef(style)
  const reactiveRef = useRef(false)
  playingRef.current = playing
  styleRef.current = style
  const track = item?.track

  useEffect(() => {
    void startSpectrum()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeVisual()
    }
    window.addEventListener('keydown', onKey)
    const badge = setInterval(() => setReactive(reactiveRef.current), 600)
    return () => {
      window.removeEventListener('keydown', onKey)
      clearInterval(badge)
      stopSpectrum()
    }
  }, [])

  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    let raf = 0
    let k = 0
    let prevStyle: Style | null = null
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const resize = (): void => {
      cv.width = Math.max(1, Math.floor(cv.clientWidth * dpr))
      cv.height = Math.max(1, Math.floor(cv.clientHeight * dpr))
      prevStyle = null
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(cv)
    const start = performance.now()
    const draw = (now: number): void => {
      raf = requestAnimationFrame(draw)
      const t = (now - start) / 1000
      k += ((playingRef.current ? 1 : 0) - k) * 0.04
      const W = cv.width
      const H = cv.height
      const bins = getSpectrum()
      reactiveRef.current = !!bins
      const s = styleRef.current
      if (s !== prevStyle) {
        ctx.clearRect(0, 0, W, H)
        prevStyle = s
      }
      if (s === 'spectro') {
        const scroll = Math.max(1, Math.round(1.6 * dpr))
        ctx.globalCompositeOperation = 'copy'
        ctx.drawImage(cv, -scroll, 0)
        ctx.globalCompositeOperation = 'source-over'
        const n = bins ? bins.length : 40
        for (let i = 0; i < n; i++) {
          const v = bins ? bins[i] / 255 : (Math.sin(t * 2 + i * 0.3) * 0.5 + 0.5) * 0.18 * k
          const y = H - ((i + 1) / n) * H
          ctx.fillStyle = heat(v)
          ctx.fillRect(W - scroll, y, scroll, H / n + 1)
        }
      } else {
        ctx.clearRect(0, 0, W, H)
        const grad = ctx.createLinearGradient(0, 0, W, 0)
        grad.addColorStop(0, '#ff4d6d')
        grad.addColorStop(1, '#ff8a4c')
        ctx.fillStyle = grad
        ctx.strokeStyle = grad
        if (s === 'bars') drawBars(ctx, W, H, bins, t, k)
        else if (s === 'wave') drawWave(ctx, W, H, bins, t, k)
        else if (s === 'scope') drawScope(ctx, W, H, getWaveform(), t, k)
        else drawRadial(ctx, W, H, bins, t, k)
      }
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
        <span className={cx('visual-live', reactive && 'on')}>{reactive ? 'Live audio' : 'No signal'}</span>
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
