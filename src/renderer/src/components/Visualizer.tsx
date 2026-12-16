// A full-screen visualizer for the now-playing track. It captures ONLY this app's audio (see
// lib/spectrum) and draws a range of styles, from clean analysers to Windows-Media-Player-style
// swirling tunnels and particle bursts. Falls back to gentle procedural motion with no signal.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, AudioLines, CircleDashed, LayoutGrid, Pause, Play, SkipBack, SkipForward, Sparkles, Sun, Tornado, Waves, X, MicVocal } from 'lucide-react'
import { useLyrics } from './Lyrics'
import { useVolumeWheel } from './VolumeWheel'
import { artistNames, cx, thumb } from '../lib/util'
import { getSpectrum, getWaveform, startSpectrum, stopSpectrum } from '../lib/spectrum'
import { next, prev, toggle, usePlayer } from '../state/player'
import { closeVisual } from '../state/ui'

const STYLES = ['bars', 'mirror', 'scope', 'ring', 'fur', 'tunnel', 'particles', 'spectro'] as const
type Style = (typeof STYLES)[number]

const STYLE_ICON: Record<Style, ReactNode> = {
  bars: <Activity size={18} />,
  mirror: <AudioLines size={18} />,
  scope: <Waves size={18} />,
  ring: <CircleDashed size={18} />,
  fur: <Sun size={18} />,
  tunnel: <Tornado size={18} />,
  particles: <Sparkles size={18} />,
  spectro: <LayoutGrid size={18} />
}

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  hue: number
  r: number
}

const PINK = '#ff4d6d'
const ORANGE = '#ff8a4c'
function avg(a: number[], lo: number, hi: number): number {
  let s = 0
  let c = 0
  for (let i = lo; i < hi && i < a.length; i++) {
    s += a[i]
    c++
  }
  return c ? s / c : 0
}
function heat(v: number): string {
  if (v <= 0.001) return 'rgb(12,12,18)'
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
  const s: [number, number, number][] = v < 0.5 ? [[22, 22, 32], [255, 77, 109]] : [[255, 77, 109], [255, 210, 140]]
  const f = v < 0.5 ? v / 0.5 : (v - 0.5) / 0.5
  return `rgb(${lerp(s[0][0], s[1][0], f) | 0},${lerp(s[0][1], s[1][1], f) | 0},${lerp(s[0][2], s[1][2], f) | 0})`
}

function drawBars(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number, k: number): void {
  const n = bins ? bins.length : 64
  const gap = W / n
  const bw = gap * 0.55
  for (let i = 0; i < n; i++) {
    const v = bins ? bins[i] / 255 : (Math.sin(t * 2.1 + i * 0.5) * 0.4 + 0.5) * 0.6 * k
    const h = Math.max(1, H * 0.012 + v * H * 0.9)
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

function drawMirror(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number, dpr: number): void {
  const mid = H * 0.5
  const n = bins ? bins.length : 32
  const step = Math.max(2, Math.round(3 * dpr))
  ctx.lineWidth = Math.max(1, step * 0.7)
  ctx.shadowBlur = 14 * dpr
  for (let x = 0; x < W; x += step) {
    const p = x / W
    const fb = p * (n - 1)
    const i = Math.floor(fb)
    const f = fb - i
    const v = bins ? (bins[i] * (1 - f) + bins[Math.min(n - 1, i + 1)] * f) / 255 : (Math.sin(p * 10 + t * 2) * 0.5 + 0.5) * 0.35
    const h = v * H * 0.42
    const col = `hsl(${(205 + p * 130) | 0}, 90%, 62%)`
    ctx.strokeStyle = col
    ctx.shadowColor = col
    ctx.beginPath()
    ctx.moveTo(x, mid - h)
    ctx.lineTo(x, mid)
    ctx.stroke()
    ctx.globalAlpha = 0.4
    ctx.beginPath()
    ctx.moveTo(x, mid)
    ctx.lineTo(x, mid + h * 0.72)
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  ctx.shadowBlur = 0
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

function drawRing(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number, dpr: number): void {
  const cx = W / 2
  const cy = H / 2
  const R = Math.min(W, H) * 0.26
  const n = bins ? bins.length : 64
  ctx.save()
  ctx.translate(cx, cy)
  ctx.lineWidth = 2.5 * dpr
  ctx.shadowBlur = 22 * dpr
  for (let pass = 0; pass < 2; pass++) {
    const rr = R + pass * Math.min(W, H) * 0.012
    const col = pass === 0 ? '#5ad1ff' : '#b388ff'
    ctx.strokeStyle = col
    ctx.shadowColor = col
    ctx.globalAlpha = pass === 0 ? 1 : 0.5
    ctx.beginPath()
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2 + t * 0.1
      const v = bins ? bins[i % n] / 255 : 0.15 + 0.1 * Math.sin(t * 2 + i)
      const r = rr + v * Math.min(W, H) * 0.07
      const x = Math.cos(a) * r
      const y = Math.sin(a) * r
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.closePath()
    ctx.stroke()
  }
  ctx.globalAlpha = 1
  ctx.shadowBlur = 0
  ctx.restore()
}

function drawFur(ctx: CanvasRenderingContext2D, W: number, H: number, bins: number[] | null, t: number): void {
  const cx = W / 2
  const cy = H / 2
  const min = Math.min(W, H)
  const base = min * 0.11
  const n = bins ? bins.length : 72
  const spikes = 200
  ctx.lineWidth = 1.6
  for (let i = 0; i < spikes; i++) {
    const a = (i / spikes) * Math.PI * 2 + t * 0.06
    const v = bins ? bins[Math.floor((i / spikes) * n)] / 255 : 0.15 + 0.1 * Math.sin(t * 2 + i * 0.3)
    const len = base + v * min * 0.3 + Math.random() * 7
    const hue = ((i / spikes) * 360 + t * 25) % 360
    ctx.strokeStyle = `hsl(${hue | 0}, 85%, 57%)`
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a) * base, cy + Math.sin(a) * base)
    ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len)
    ctx.stroke()
  }
}

export function Visualizer(): ReactNode {
  const item = usePlayer((s) => s.queue[s.index])
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering' || s.status === 'loading')
  const [style, setStyle] = useState<Style>('bars')
  const [reactive, setReactive] = useState(false)
  const [words, setWords] = useState(() => localStorage.getItem('visual-lyrics') !== 'off')
  const { lines, current, lyrics } = useLyrics()
  const canvas = useRef<HTMLCanvasElement>(null)
  const playingRef = useRef(playing)
  const styleRef = useRef(style)
  const reactiveRef = useRef(false)
  playingRef.current = playing
  styleRef.current = style
  const track = item?.track

  useEffect(() => {
    startSpectrum()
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
    const parts: Particle[] = []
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
      const bass = bins ? avg(bins, 0, 8) / 255 : (0.35 + 0.25 * Math.sin(t * 3)) * k
      const energy = bins ? avg(bins, 0, bins.length) / 255 : 0.22 * k
      const s = styleRef.current
      if (s !== prevStyle) {
        ctx.globalAlpha = 1
        ctx.shadowBlur = 0
        ctx.globalCompositeOperation = 'source-over'
        ctx.clearRect(0, 0, W, H)
        parts.length = 0
        prevStyle = s
      }
      const grad = ctx.createLinearGradient(0, 0, W, 0)
      grad.addColorStop(0, PINK)
      grad.addColorStop(1, ORANGE)

      if (s === 'spectro') {
        const scroll = Math.max(1, Math.round(1.6 * dpr))
        ctx.globalCompositeOperation = 'copy'
        ctx.drawImage(cv, -scroll, 0)
        ctx.globalCompositeOperation = 'source-over'
        const n = bins ? bins.length : 40
        for (let i = 0; i < n; i++) {
          const v = bins ? bins[i] / 255 : (Math.sin(t * 2 + i * 0.3) * 0.5 + 0.5) * 0.18 * k
          ctx.fillStyle = heat(v)
          ctx.fillRect(W - scroll, H - ((i + 1) / n) * H, scroll, H / n + 1)
        }
      } else if (s === 'tunnel') {
        // Feedback zoom + rotate for the classic swirling tunnel, with a new ring in the centre.
        const z = 0.955 - bass * 0.03
        const sw = W * z
        const sh = H * z
        ctx.save()
        ctx.translate(W / 2, H / 2)
        ctx.rotate(0.012 + energy * 0.05)
        ctx.translate(-W / 2, -H / 2)
        ctx.globalAlpha = 0.9
        ctx.drawImage(cv, (W - sw) / 2, (H - sh) / 2, sw, sh, 0, 0, W, H)
        ctx.restore()
        ctx.globalAlpha = 1
        ctx.fillStyle = 'rgba(0,0,0,0.06)'
        ctx.fillRect(0, 0, W, H)
        const n = bins ? bins.length : 48
        ctx.save()
        ctx.translate(W / 2, H / 2)
        ctx.lineWidth = 2 + bass * 6
        ctx.strokeStyle = `hsl(${(t * 50) % 360 | 0}, 90%, 60%)`
        ctx.beginPath()
        for (let i = 0; i <= n; i++) {
          const a = (i / n) * Math.PI * 2
          const v = bins ? bins[i % n] / 255 : 0.3
          const r = (0.05 + v * 0.13) * Math.min(W, H)
          const x = Math.cos(a) * r
          const y = Math.sin(a) * r
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.closePath()
        ctx.stroke()
        ctx.restore()
      } else if (s === 'particles') {
        ctx.globalCompositeOperation = 'source-over'
        ctx.fillStyle = 'rgba(0,0,0,0.16)'
        ctx.fillRect(0, 0, W, H)
        const spawn = Math.round(energy * 10)
        for (let i = 0; i < spawn; i++) {
          const a = Math.random() * Math.PI * 2
          const sp = (0.6 + bass * 5) * (1 + Math.random() * 2.5) * dpr
          parts.push({ x: W / 2, y: H / 2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, hue: (t * 50 + Math.random() * 80) % 360, r: (1.5 + Math.random() * 2.5) * dpr })
        }
        ctx.globalCompositeOperation = 'lighter'
        for (let i = parts.length - 1; i >= 0; i--) {
          const p = parts[i]
          p.x += p.vx
          p.y += p.vy
          p.vx *= 0.985
          p.vy *= 0.985
          p.life -= 0.012
          if (p.life <= 0) {
            parts.splice(i, 1)
            continue
          }
          ctx.globalAlpha = Math.max(0, p.life)
          ctx.fillStyle = `hsl(${p.hue | 0}, 90%, 62%)`
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
          ctx.fill()
        }
        if (parts.length > 700) parts.splice(0, parts.length - 700)
        ctx.globalAlpha = 0.35 + bass * 0.5
        ctx.fillStyle = `hsl(${(t * 50) % 360 | 0}, 90%, 60%)`
        ctx.beginPath()
        ctx.arc(W / 2, H / 2, (10 + bass * 45) * dpr, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = 1
        ctx.globalCompositeOperation = 'source-over'
      } else {
        ctx.clearRect(0, 0, W, H)
        ctx.fillStyle = grad
        ctx.strokeStyle = grad
        if (s === 'bars') drawBars(ctx, W, H, bins, t, k)
        else if (s === 'mirror') drawMirror(ctx, W, H, bins, t, dpr)
        else if (s === 'scope') drawScope(ctx, W, H, getWaveform(), t, k)
        else if (s === 'ring') drawRing(ctx, W, H, bins, t, dpr)
        else drawFur(ctx, W, H, bins, t)
      }
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  const art = thumb(track?.thumb, 512)
  const wheel = useVolumeWheel()
  const ringLike = style === 'ring' || style === 'fur' || style === 'tunnel' || style === 'particles'
  return (
    <div className="visual" onWheel={wheel.onWheel}>
      {wheel.note}
      {art && <div className="visual-bg" style={{ backgroundImage: `url("${art}")` }} />}
      <canvas ref={canvas} className="visual-canvas" />
      <button className="visual-close icon-btn" aria-label="Close visualizer" onClick={closeVisual}>
        <X size={22} />
      </button>
      <div className={cx('visual-center', ringLike && 'compact', words && lines.length > 0 && 'lyrics-on')}>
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
      {words && lines.length > 0 && (
        <div className="visual-lyrics" aria-live="off">
          <div className="visual-lyric before">{current > 0 ? lines[current - 1].text : ''}</div>
          {/* keyed by line, so each new line fades in */}
          <div className="visual-lyric now" key={current}>
            {current >= 0 ? lines[current].text || '♪' : '♪'}
          </div>
          <div className="visual-lyric after">{current + 1 < lines.length ? lines[current + 1].text : ''}</div>
        </div>
      )}
      <div className="visual-bar">
        {STYLES.map((s) => (
          <button key={s} className={cx('visual-style icon-btn', s === style && 'active')} title={s} aria-label={s} onClick={() => setStyle(s)}>
            {STYLE_ICON[s]}
          </button>
        ))}
        <button
          className={cx('visual-style icon-btn', words && lines.length > 0 && 'active')}
          title={lines.length > 0 ? (words ? 'Hide lyrics' : 'Show lyrics') : lyrics === undefined ? 'Looking for lyrics…' : 'No timed lyrics for this song'}
          aria-label="Lyrics"
          aria-pressed={words}
          onClick={() => {
            localStorage.setItem('visual-lyrics', words ? 'off' : 'on')
            setWords(!words)
          }}
        >
          <MicVocal size={18} />
        </button>
        <span className={cx('visual-live', reactive && 'on')}>{reactive ? 'Live audio' : 'No signal'}</span>
      </div>
    </div>
  )
}
