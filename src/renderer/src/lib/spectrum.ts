// Real audio spectrum for the visualizer. We can't reliably read YouTube's own media element
// (its stream is protected), so instead we capture the system audio OUTPUT via loopback
// (granted in the main process) and analyse that — it's the final mix, immune to DRM, and
// read-only so playback is untouched. Kept outside React so ~60fps updates never re-render.

let latest: number[] | null = null
let lastAt = 0

export function setSpectrum(bins: number[] | null): void {
  latest = bins
  lastAt = performance.now()
}

/** Latest bins (0–255), or null when no capture is running or it failed. */
export function getSpectrum(): number[] | null {
  if (!latest || performance.now() - lastAt > 500) return null
  return latest
}

const BINS = 64
const MIN_HZ = 30
const MAX_HZ = 16000

let audioCtx: AudioContext | null = null
let stream: MediaStream | null = null
let analyser: AnalyserNode | null = null
let raf = 0

export async function startSpectrum(): Promise<void> {
  if (analyser) return
  try {
    const media = navigator.mediaDevices
    stream = await media.getDisplayMedia({ video: true, audio: true })
    // We only want the audio; stop the screen video track immediately.
    stream.getVideoTracks().forEach((t) => t.stop())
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

    const data = new Uint8Array(analyser.frequencyBinCount)
    const out = new Array(BINS).fill(0)
    const loop = (): void => {
      if (!analyser || !audioCtx) return
      raf = requestAnimationFrame(loop)
      analyser.getByteFrequencyData(data)
      const nyq = audioCtx.sampleRate / 2
      const len = data.length
      for (let i = 0; i < BINS; i++) {
        const f0 = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, i / BINS)
        const f1 = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, (i + 1) / BINS)
        const lo = Math.max(0, Math.min(len - 1, Math.floor((f0 / nyq) * len)))
        const hi = Math.max(lo + 1, Math.min(len, Math.floor((f1 / nyq) * len)))
        let sum = 0
        for (let j = lo; j < hi; j++) sum += data[j]
        out[i] = sum / (hi - lo)
      }
      setSpectrum(out)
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
  setSpectrum(null)
}
