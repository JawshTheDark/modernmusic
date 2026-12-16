// The parts of a video that aren't music (talking, skits, long intros), marked by volunteers in
// SponsorBlock's public database. Only the first four characters of a hash of the video's id are
// sent, which a great many videos share, so the service can't tell which one is playing.

import { createHash } from 'crypto'
import { devEnv } from './prefs'
import type { SkipPart } from '../shared/types'

const CATEGORIES = ['music_offtopic', 'sponsor', 'selfpromo', 'interaction']
const known = new Map<string, SkipPart[]>()

export async function skipParts(videoId: string): Promise<SkipPart[]> {
  if (!/^[\w-]{11}$/.test(videoId)) return []
  const hit = known.get(videoId)
  if (hit) return hit
  const hash = createHash('sha256').update(videoId).digest('hex').slice(0, 4)
  const query = new URLSearchParams({ categories: JSON.stringify(CATEGORIES), actionTypes: '["skip"]' })
  const api = devEnv('MYM_SPONSOR_API') ?? 'https://sponsor.ajay.app'
  const res = await fetch(`${api}/api/skipSegments/${hash}?${query.toString()}`, { signal: AbortSignal.timeout(10000) })
  if (!res.ok && res.status !== 404) throw new Error('SponsorBlock answered ' + res.status)
  const rows = res.ok ? ((await res.json()) as unknown) : []
  const mine = (Array.isArray(rows) ? (rows as { videoID?: unknown; segments?: unknown }[]) : []).find((r) => r?.videoID === videoId)
  const parts: SkipPart[] = []
  for (const s of Array.isArray(mine?.segments) ? (mine.segments as { segment?: unknown }[]) : []) {
    if (!Array.isArray(s?.segment)) continue
    const from = Number(s.segment[0])
    const to = Number(s.segment[1])
    if (from >= 0 && to > from + 0.5) parts.push({ from, to })
  }
  parts.sort((a, b) => a.from - b.from)
  // overlapping marks become one
  const out: SkipPart[] = []
  for (const p of parts) {
    const last = out[out.length - 1]
    if (last && p.from <= last.to + 0.5) last.to = Math.max(last.to, p.to)
    else out.push(p)
  }
  if (known.size > 500) known.clear()
  known.set(videoId, out)
  return out
}
