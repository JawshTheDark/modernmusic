// Finding the same song on the other service. Both directions search by "title lead-artist"
// and then judge the candidates on title, artist and length, so a cover, a live take or a
// different song with the same name is not accepted just because it came back first.

import type { SpTrack, Track } from '../../../shared/types'
import { spotify, yt } from './api'

const BRACKET_NOISE = /\s*[([][^)\]]*\b(?:feat|ft|featuring|with|remaster(?:ed)?|version|edit|mono|stereo|deluxe|bonus|explicit|clean|official|video|audio|lyrics?|visuali[sz]er)\b[^)\]]*[)\]]/gi
const DASH_NOISE = /\s+[-–—]\s+[^-–—]*\b(?:remaster(?:ed)?|version|edit|mono|stereo|bonus track|feat|ft)\b.*$/i
const ARTIST_SPLIT = /\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\band\b|\bwith\b)\s*/i

/** A title without credits and edition notes: "Song (feat. X) - 2011 Remaster" → "Song". */
export function plainTitle(title: string): string {
  const plain = title.replace(BRACKET_NOISE, ' ').replace(DASH_NOISE, ' ').replace(/\s+/g, ' ').trim()
  return plain || title.trim()
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

function titleScore(a: string, b: string): number {
  const x = norm(plainTitle(a))
  const y = norm(plainTitle(b))
  if (!x || !y) return 0
  if (x === y) return 1
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length >= 4 && long.includes(short)) return 0.85
  const xs = new Set(x.split(' '))
  const ys = new Set(y.split(' '))
  let both = 0
  for (const w of xs) if (ys.has(w)) both++
  return both / (xs.size + ys.size - both)
}

const artistParts = (names: string[]): string[] => names.flatMap((n) => n.split(ARTIST_SPLIT)).map(norm).filter(Boolean)

/** 1 when an artist is shared, 0 when none is, undefined when a side lists no artist at all. */
function artistScore(a: string[], b: string[]): number | undefined {
  const x = artistParts(a)
  const y = artistParts(b)
  if (x.length === 0 || y.length === 0) return undefined
  let best = 0
  for (const p of x) {
    for (const q of y) {
      if (p === q) return 1
      const [short, long] = p.length <= q.length ? [p, q] : [q, p]
      if (short.length >= 4 && long.includes(short)) best = 0.8
    }
  }
  return best
}

function durationScore(a?: number, b?: number): number | undefined {
  if (!a || !b) return undefined
  const diff = Math.abs(a - b)
  return diff <= 3 ? 1 : diff <= 8 ? 0.7 : diff <= 20 ? 0.3 : 0
}

interface Side {
  title: string
  artists: string[]
  /** seconds */
  duration?: number
}

function judge(want: Side, got: Side): { total: number; ok: boolean } {
  const title = titleScore(want.title, got.title)
  const artist = artistScore(want.artists, got.artists)
  const length = durationScore(want.duration, got.duration)
  const a = artist ?? 0.5
  const total = length === undefined ? title * 0.65 + a * 0.35 : title * 0.6 + a * 0.3 + length * 0.1
  // Same title and artist; or an identical title and length where only the artist spelling differs.
  const ok = (title >= 0.85 && (artist === undefined || artist >= 0.8)) || (title === 1 && length === 1)
  return { total, ok }
}

function best<T>(want: Side, candidates: T[], side: (c: T) => Side): T | null {
  let pick: T | null = null
  let top = 0
  for (const c of candidates) {
    const verdict = judge(want, side(c))
    if (verdict.ok && verdict.total > top) {
      top = verdict.total
      pick = c
    }
  }
  return pick
}

const ytSide = (t: Track): Side => ({ title: t.title, artists: t.artists.map((a) => a.name), duration: t.duration })
const spSide = (t: SpTrack): Side => ({ title: t.name, artists: t.artists, duration: t.durationMs ? t.durationMs / 1000 : undefined })

/** The YouTube Music song that is the same recording as a Spotify track, or null. */
export async function matchOnYouTube(sp: SpTrack): Promise<Track | null> {
  const query = `${plainTitle(sp.name)} ${sp.artists[0] ?? ''}`.trim()
  const found = await yt.search(query, 'songs')
  return best(spSide(sp), found.tracks.slice(0, 8), ytSide)
}

/** The Spotify track that is the same recording as a YouTube Music song, or null. */
export async function matchOnSpotify(track: Track): Promise<SpTrack | null> {
  const lead = (track.artists[0]?.name ?? '').split(ARTIST_SPLIT)[0]
  const query = `${plainTitle(track.title)} ${lead}`.trim()
  const found = await spotify.searchTracks(query)
  return best(ytSide(track), found, spSide)
}

/** Run `fn` over the items a few at a time, in order of output. Stops handing out work once cancelled. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>, onDone?: (done: number) => void, cancelled?: () => boolean): Promise<(R | undefined)[]> {
  const out = new Array<R | undefined>(items.length)
  let next = 0
  let done = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++
      if (i >= items.length || cancelled?.()) return
      out[i] = await fn(items[i], i)
      onDone?.(++done)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}
