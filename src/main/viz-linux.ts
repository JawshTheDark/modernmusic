// Linux counterpart of native/visualizer_tap.exe: real audio for the visualizer, taken from this
// app's own playback and nothing else on the system.
//
// PulseAudio — and PipeWire's PulseAudio server, which is what most current desktops run — can
// record one single playback stream, the same per-app tap that WASAPI process loopback gives on
// Windows. So there is nothing native to build here: `pactl` finds the app's playback stream,
// `parec --monitor-stream` records it, and the spectrum and waveform are computed in this
// process with the same numbers the Windows helper uses, so every visualizer style looks alike
// on both systems. Both tools come with the pulseaudio-utils package.
//
// This file avoids Electron imports so it can be exercised on its own.

import { execFile, spawn, type ChildProcess } from 'child_process'

const FFT_N = 2048
const BINS = 72
const WAVE = 256
const RATE = 48000
const MIN_HZ = 30
const MAX_HZ = 16000
const MIN_DB = -100
const MAX_DB = -30

export interface PlaybackStream {
  index: number
  corked: boolean
  pid: number
  name: string
}

/** Reads the playback streams out of `pactl list sink-inputs` (run with LC_ALL=C). */
export function parseSinkInputs(text: string): PlaybackStream[] {
  const out: PlaybackStream[] = []
  const blocks = text.split(/^Sink Input #/m)
  for (const block of blocks.slice(1)) {
    const index = Number(/^(\d+)/.exec(block)?.[1])
    if (!Number.isInteger(index)) continue
    out.push({
      index,
      corked: /^\s*Corked:\s*yes/m.test(block),
      pid: Number(/application\.process\.id = "(\d+)"/.exec(block)?.[1] ?? -1),
      name: /application\.name = "([^"]*)"/.exec(block)?.[1] ?? ''
    })
  }
  return out
}

/** The app's own stream: one opened by any of its processes (or, where process ids are hidden
 *  from the sound server, one carrying the app's name). A playing stream wins over a paused
 *  one, and the newest wins among equals. */
export function pickStream(streams: PlaybackStream[], pids: Set<number>, appName: string): PlaybackStream | null {
  const mine = streams.filter((s) => pids.has(s.pid) || (appName !== '' && s.name === appName))
  mine.sort((a, b) => Number(a.corked) - Number(b.corked) || b.index - a.index)
  return mine[0] ?? null
}

/** Turns 48 kHz 16-bit stereo PCM into the 72 log-spaced bins (0–255) and the 256-point
 *  waveform (0–255, centred on 128) that the visualizer draws. */
export function createAnalyser(): {
  push(chunk: Buffer): void
  silence(): void
  frame(): { bins: number[]; wave: number[] }
} {
  const ring = new Float32Array(FFT_N)
  let pos = 0
  let carry: Buffer = Buffer.alloc(0)

  const hann = new Float32Array(FFT_N)
  for (let i = 0; i < FFT_N; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_N - 1)))

  // Which FFT outputs feed each bar, spaced evenly in pitch between MIN_HZ and MAX_HZ.
  const half = FFT_N / 2
  const nyquist = RATE / 2
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
  const ranges: Array<[number, number]> = []
  for (let b = 0; b < BINS; b++) {
    const f0 = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, b / BINS)
    const f1 = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, (b + 1) / BINS)
    const lo = clamp(Math.floor((f0 / nyquist) * half), 0, half - 1)
    const hi = Math.max(lo + 1, Math.min(half, Math.floor((f1 / nyquist) * half)))
    ranges.push([lo, hi])
  }

  const re = new Float32Array(FFT_N)
  const im = new Float32Array(FFT_N)

  const fft = (): void => {
    for (let i = 1, j = 0; i < FFT_N; i++) {
      let bit = FFT_N >> 1
      for (; j & bit; bit >>= 1) j ^= bit
      j ^= bit
      if (i < j) {
        const tr = re[i]
        re[i] = re[j]
        re[j] = tr
        const ti = im[i]
        im[i] = im[j]
        im[j] = ti
      }
    }
    for (let len = 2; len <= FFT_N; len <<= 1) {
      const angle = (-2 * Math.PI) / len
      const wr = Math.cos(angle)
      const wi = Math.sin(angle)
      for (let i = 0; i < FFT_N; i += len) {
        let cr = 1
        let ci = 0
        for (let k = 0; k < len / 2; k++) {
          const a = i + k
          const b = a + len / 2
          const vr = re[b] * cr - im[b] * ci
          const vi = re[b] * ci + im[b] * cr
          re[b] = re[a] - vr
          im[b] = im[a] - vi
          re[a] += vr
          im[a] += vi
          const next = cr * wr - ci * wi
          ci = cr * wi + ci * wr
          cr = next
        }
      }
    }
  }

  return {
    push(chunk) {
      // A frame is four bytes (left and right, 16 bits each) and a chunk can end mid-frame.
      const data = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk
      const frames = data.length >> 2
      for (let i = Math.max(0, frames - FFT_N); i < frames; i++) {
        const o = i * 4
        ring[pos] = (data.readInt16LE(o) + data.readInt16LE(o + 2)) / 65536
        pos = (pos + 1) % FFT_N
      }
      carry = Buffer.from(data.subarray(frames * 4))
    },

    silence() {
      ring.fill(0)
      carry = Buffer.alloc(0)
    },

    frame() {
      for (let i = 0; i < FFT_N; i++) {
        re[i] = ring[(pos + i) % FFT_N] * hann[i]
        im[i] = 0
      }
      fft()
      const bins: number[] = []
      for (const [lo, hi] of ranges) {
        let peak = 0
        for (let j = lo; j < hi; j++) {
          const m = (Math.hypot(re[j], im[j]) * 2) / FFT_N
          if (m > peak) peak = m
        }
        const db = 20 * Math.log10(peak + 1e-9)
        bins.push(clamp(Math.trunc(((db - MIN_DB) / (MAX_DB - MIN_DB)) * 255), 0, 255))
      }
      const wave: number[] = []
      for (let i = 0; i < WAVE; i++) {
        const sample = ring[(pos + Math.floor((i * FFT_N) / WAVE)) % FFT_N]
        wave.push(clamp(128 + Math.trunc(sample * 127), 0, 255))
      }
      return { bins, wave }
    }
  }
}

export interface LinuxVizOptions {
  /** every process id that belongs to the app right now */
  pids: () => number[]
  /** the name the app's playback stream carries */
  appName: string
  onFrame: (bins: number[], wave: number[]) => void
}

/** Starts following the app's playback stream. Returns the function that stops it. Frames
 *  arrive about 30 times a second while a stream exists, and not at all otherwise — which the
 *  visualizer shows as "No signal". */
export function startLinuxViz(opts: LinuxVizOptions): () => void {
  const analyser = createAnalyser()
  let stopped = false
  let unavailable = false
  let rec: ChildProcess | null = null
  let recIndex = -1
  let lastData = 0
  let timer: NodeJS.Timeout | null = null

  const schedule = (ms: number): void => {
    if (timer) clearTimeout(timer)
    timer = stopped || unavailable ? null : setTimeout(check, ms)
  }

  const stopRec = (): void => {
    const proc = rec
    rec = null
    recIndex = -1
    if (proc) {
      try {
        proc.kill()
      } catch {
        /* already gone */
      }
    }
  }

  const record = (index: number): void => {
    let proc: ChildProcess
    try {
      proc = spawn(
        'parec',
        [
          '--monitor-stream=' + index,
          '--format=s16le',
          '--rate=' + RATE,
          '--channels=2',
          '--raw',
          '--latency-msec=40',
          '--client-name=' + opts.appName + ' visualizer',
          // If the stream it is listening to goes away, this recording must end rather than
          // be moved to some other source (PipeWire would otherwise reconnect it).
          '--property=node.dont-reconnect=true'
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] }
      )
    } catch {
      unavailable = true
      return
    }
    rec = proc
    recIndex = index
    lastData = Date.now()
    analyser.silence()
    proc.stdout?.on('data', (chunk: Buffer) => {
      if (rec !== proc) return
      lastData = Date.now()
      analyser.push(chunk)
    })
    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') unavailable = true // parec is not installed
      if (rec === proc) {
        rec = null
        recIndex = -1
        schedule(900)
      }
    })
    proc.on('exit', () => {
      // The stream it followed ended (a new song often opens a new one): look again soon.
      if (rec === proc) {
        rec = null
        recIndex = -1
        schedule(300)
      }
    })
  }

  // Keep checking which stream is the app's, including while recording: the recording is
  // dropped the moment its stream is no longer the app's current one.
  function check(): void {
    timer = null
    if (stopped || unavailable) return
    execFile('pactl', ['list', 'sink-inputs'], { env: { ...process.env, LC_ALL: 'C' }, timeout: 4000, maxBuffer: 8 << 20 }, (err, stdout) => {
      if (stopped) return
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        unavailable = true // pactl is not installed
        stopRec()
        return
      }
      const best = err ? null : pickStream(parseSinkInputs(String(stdout)), new Set(opts.pids()), opts.appName)
      if (rec && (!best || best.index !== recIndex)) stopRec()
      if (!rec && best) record(best.index)
      schedule(rec ? 2000 : 900)
    })
  }

  const ticker = setInterval(() => {
    if (!rec) return
    // A paused stream delivers nothing; let the picture settle to silence instead of freezing.
    if (Date.now() - lastData > 200) analyser.silence()
    const { bins, wave } = analyser.frame()
    opts.onFrame(bins, wave)
  }, 33)

  check()

  return () => {
    stopped = true
    clearInterval(ticker)
    if (timer) clearTimeout(timer)
    timer = null
    stopRec()
  }
}
