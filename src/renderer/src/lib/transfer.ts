// Copying playlists between Spotify and YouTube Music, song by song. Each song is looked up on
// the other service and only confident matches are copied; everything that could not be found
// is reported back rather than guessed at. Spotify's lists are read fresh each time and never
// stored.

import type { SpTrack, Track } from '../../../shared/types'
import { createPlaylist, loadPlaylist } from '../state/library'
import { errText, spotify } from './api'
import { mapLimit, matchOnSpotify, matchOnYouTube } from './match'
import { artistNames } from './util'

export interface TransferSource {
  /** playlist id on the source service; 'liked' for Spotify's Liked Songs */
  id: string
  /** name to give the copy */
  name: string
}

export interface TransferResult {
  name: string
  total: number
  copied: number
  /** "Title — Artist" for every song that had no confident match */
  missing: string[]
  link?: { kind: 'youtube'; id: string } | { kind: 'spotify'; url: string }
  error?: string
}

export interface TransferProgress {
  /** which playlist, 1-based, of how many */
  index: number
  count: number
  name: string
  phase: 'reading' | 'matching' | 'saving'
  done: number
  total: number
}

type Report = (p: TransferProgress) => void

/** Wraps a lookup so one failed search counts as "not found", but a run of failures stops the job. */
function tolerant<T, R>(fn: (item: T) => Promise<R | null>): (item: T) => Promise<R | null> {
  let failures = 0
  return async (item) => {
    try {
      const result = await fn(item)
      failures = 0
      return result
    } catch (err) {
      if (++failures >= 5) throw err
      return null
    }
  }
}

export async function spotifyToYouTube(sources: TransferSource[], report: Report, cancelled: () => boolean): Promise<TransferResult[]> {
  const results: TransferResult[] = []
  for (let n = 0; n < sources.length && !cancelled(); n++) {
    const src = sources[n]
    const at = { index: n + 1, count: sources.length, name: src.name }
    try {
      report({ ...at, phase: 'reading', done: 0, total: 0 })
      const tracks: SpTrack[] = src.id === 'liked' ? await spotify.likedTracks() : await spotify.playlistTracks(src.id)
      report({ ...at, phase: 'matching', done: 0, total: tracks.length })
      const matches = await mapLimit(tracks, 3, tolerant(matchOnYouTube), (done) => report({ ...at, phase: 'matching', done, total: tracks.length }), cancelled)
      if (cancelled()) break
      const seen = new Set<string>()
      const found: Track[] = []
      const missing: string[] = []
      tracks.forEach((t, i) => {
        const m = matches[i]
        if (!m) missing.push(`${t.name} — ${t.artists.join(', ')}`)
        else if (!seen.has(m.videoId)) {
          seen.add(m.videoId)
          found.push(m)
        }
      })
      let id: string | null = null
      if (found.length > 0) {
        report({ ...at, phase: 'saving', done: tracks.length, total: tracks.length })
        id = await createPlaylist(src.name, found, 'Copied from Spotify with Modern Music')
      }
      results.push({
        name: src.name,
        total: tracks.length,
        copied: id ? found.length : 0,
        missing,
        link: id ? { kind: 'youtube', id } : undefined,
        error: tracks.length === 0 ? 'This playlist is empty' : found.length === 0 ? 'None of its songs were found on YouTube Music' : id ? undefined : 'YouTube did not create the playlist'
      })
    } catch (err) {
      results.push({ name: src.name, total: 0, copied: 0, missing: [], error: errText(err) })
    }
  }
  return results
}

export async function youTubeToSpotify(sources: TransferSource[], report: Report, cancelled: () => boolean): Promise<TransferResult[]> {
  const results: TransferResult[] = []
  for (let n = 0; n < sources.length && !cancelled(); n++) {
    const src = sources[n]
    const at = { index: n + 1, count: sources.length, name: src.name }
    try {
      report({ ...at, phase: 'reading', done: 0, total: 0 })
      const detail = await loadPlaylist(src.id)
      if (!detail) throw new Error('Could not load this playlist from YouTube Music')
      const tracks = detail.tracks.filter((t) => !t.unavailable)
      report({ ...at, phase: 'matching', done: 0, total: tracks.length })
      const matches = await mapLimit(tracks, 2, tolerant(matchOnSpotify), (done) => report({ ...at, phase: 'matching', done, total: tracks.length }), cancelled)
      if (cancelled()) break
      const seen = new Set<string>()
      const uris: string[] = []
      const missing: string[] = []
      tracks.forEach((t, i) => {
        const m = matches[i]
        if (!m || !m.uri) missing.push(`${t.title} — ${artistNames(t)}`)
        else if (!seen.has(m.uri)) {
          seen.add(m.uri)
          uris.push(m.uri)
        }
      })
      let url: string | undefined
      if (uris.length > 0) {
        report({ ...at, phase: 'saving', done: tracks.length, total: tracks.length })
        const created = await spotify.createPlaylist(src.name, 'Copied from YouTube Music with Modern Music')
        await spotify.addToPlaylist(created.id, uris)
        url = created.url
      }
      results.push({
        name: src.name,
        total: tracks.length,
        copied: uris.length,
        missing,
        link: url ? { kind: 'spotify', url } : undefined,
        error: tracks.length === 0 ? 'This playlist is empty' : uris.length === 0 ? 'None of its songs were found on Spotify' : undefined
      })
    } catch (err) {
      results.push({ name: src.name, total: 0, copied: 0, missing: [], error: errText(err) })
    }
  }
  return results
}
