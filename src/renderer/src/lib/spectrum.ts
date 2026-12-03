// Real audio for the visualizer. A tiny native helper (see native/visualizer_tap.cpp) captures
// ONLY this app's own audio via WASAPI process loopback — not the rest of the system — computes
// a log-frequency spectrum and a waveform, and streams them to the main process, which forwards
// them as 'audio' events. We just hold the latest values here, outside React, so ~30fps updates
// never trigger re-renders; the canvas reads them in its animation loop.

let bins: number[] | null = null
let binsAt = 0
let wave: number[] | null = null
let waveAt = 0

export function setSpectrum(value: number[] | null): void {
  bins = value
  binsAt = performance.now()
}

export function setWaveform(value: number[] | null): void {
  wave = value
  waveAt = performance.now()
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

export function startSpectrum(): void {
  void window.api.viz('start')
}

export function stopSpectrum(): void {
  void window.api.viz('stop')
  setSpectrum(null)
  setWaveform(null)
}
