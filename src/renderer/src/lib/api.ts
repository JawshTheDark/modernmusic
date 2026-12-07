import type { SpotifyApi, YtApi } from '../../../shared/types'

/** Typed access to the Spotify operations that live in the main process. */
export const spotify = new Proxy({} as SpotifyApi, {
  get:
    (_target, method: string) =>
    (...args: unknown[]) =>
      window.api.spotify(method, ...args)
})

/** Typed access to the YouTube Music operations that live in the main process. */
export const yt = new Proxy({} as YtApi, {
  get:
    (_target, method: string) =>
    (...args: unknown[]) =>
      window.api.yt(method, ...args)
})

/** Electron wraps errors thrown across IPC; this recovers the readable part. */
export function errText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '')
}
