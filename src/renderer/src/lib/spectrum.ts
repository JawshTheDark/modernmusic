// Latest audio spectrum from the hidden player, pushed ~30×/s while the visualizer is open.
// Kept outside React so the high-frequency updates never trigger re-renders — the canvas reads
// it directly in its animation loop.

let latest: number[] | null = null
let lastAt = 0

export function setSpectrum(bins: number[] | null): void {
  latest = bins
  lastAt = performance.now()
}

/** The latest bins (0–255), or null when there's no real signal (DRM-protected audio, idle,
 *  or the tap isn't available). Stale data (no update for ~400ms) counts as none. */
export function getSpectrum(): number[] | null {
  if (!latest || performance.now() - lastAt > 400) return null
  return latest
}

export function startSpectrum(): void {
  void window.api.player('spectrum', true)
}

export function stopSpectrum(): void {
  setSpectrum(null)
  void window.api.player('spectrum', false)
}
