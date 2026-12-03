// Real audio for the visualizer. We can't reliably read YouTube's own media element (its
// stream is protected), so instead we capture the system audio OUTPUT via loopback (granted
// in the main process) and analyse that — the final mix, immune to DRM, and read-only so
// playback is untouched. Exposes both a log-frequency spectrum and the time-domain waveform.
// Kept outside React so ~60fps updates never re-render.

let bins: number[] | null = null
let binsAt = 0
let wave: number[] | null = null
let waveAt = 0

export function setSpectrum(value: number[] | null): void {
  bins = value
  binsAt = performance.now()
}

/** Latest frequency bins (0–255), or null when no capture is running. */
export function getSpectrum(): number[] | null {
  if (!bins || performance.now() - binsAt > 500) return null
  return bins
}

/** Latest time-domain waveform (0–255, centred on 128), or null. */
export function getWaveform(): number[] | null {
  if (!wave || performance.now() - waveAt > 500) return null
  return wave
}

const BINS = 72
const WAVE = 256
const MIN_HZ = 30
const MAX_HZ = 16000

let audioCtx: AudioContext | null = null
let stream: MediaStream | null = null
let analyser: AnalyserNode | null = null
let raf = 0

export async function startSpectrum(): Promise<void> {
  if (analyser) return
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
    stream.getVideoTracks().forEach((t) => t.stop()) // we only want the audio
    if (stream.getAudioTracks().length === 0) {
      stopSpectrum()
      return
    }
    audioCtx = new AudioContext()
    const src = audioCtx.createMediaStreamSource(stream)
    analyser = audioCtx.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0.8
    // Pull the graph through a muted sink so the analyser runs, without playing audio back.
    const sink = audioCtx.createGain()
    sink.gain.value = 0
    src.connect(analyser)
    analyser.connect(sink)
    sink.connect(audioCtx.destination)

    const freq = new Uint8Array(analyser.frequencyBinCount)
    const time = new Uint8Array(analyser.fftSize)
    const outBins = new Array(BINS).fill(0)
    const outWave = new Array(WAVE).fill(128)
    const loop = (): void => {
      if (!analyser || !audioCtx) return
      raf = requestAnimationFrame(loop)
      analyser.getByteFrequencyData(freq)
      const nyq = audioCtx.sampleRate / 2
      const len = freq.length
      for (let i = 0; i < BINS; i++) {
        const f0 = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, i / BINS)
        const f1 = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, (i + 1) / BINS)
        const lo = Math.max(0, Math.min(len - 1, Math.floor((f0 / nyq) * len)))
        const hi = Math.max(lo + 1, Math.min(len, Math.floor((f1 / nyq) * len)))
        let sum = 0
        for (let j = lo; j < hi; j++) sum += freq[j]
        outBins[i] = sum / (hi - lo)
      }
      bins = outBins
      binsAt = performance.now()

      analyser.getByteTimeDomainData(time)
      const step = time.length / WAVE
      for (let i = 0; i < WAVE; i++) outWave[i] = time[Math.floor(i * step)]
      wave = outWave
      waveAt = performance.now()
    }
    raf = requestAnimationFrame(loop)
  } catch {
    stopSpectrum()
  }
}

export function stopSpectrum(): void {
  cancelAnimationFrame(raf)
  raf = 0
  if (stream) {
    stream.getTracks().forEach((t) => t.stop())
    stream = null
  }
  if (audioCtx) {
    void audioCtx.close()
    audioCtx = null
  }
  analyser = null
  bins = null
  wave = null
}
