// Work that follows the player around while no view of it is needed: telling the main process
// what is playing, carrying out what the mini player asks for, and skipping the parts of music
// videos that aren't music.

import type { MiniAction, NowPlaying, SkipPart } from '../../../shared/types'
import { setLiked, useLibrary } from '../state/library'
import { currentItem, handlePlayerEvent, isRemoteOutput, next, prev, seek, setVolume, toggle, toggleMute, usePlayer } from '../state/player'
import { usePrefs } from '../state/prefs'
import { useTogether } from '../state/together'
import { toast } from '../state/ui'
import { artistNames, fmtTime, thumb } from './util'

// ---------- what is playing ----------

function nowPlaying(): NowPlaying | null {
  const s = usePlayer.getState()
  const track = currentItem(s)?.track
  if (!track || s.status === 'idle') return null
  return {
    videoId: track.videoId,
    title: track.title,
    artist: artistNames(track),
    artists: track.artists.map((a) => a.name),
    album: track.album?.name,
    thumb: thumb(track.thumb, 256),
    duration: s.duration || track.duration || 0,
    time: s.time,
    status: s.status === 'buffering' ? 'loading' : s.status,
    rate: s.rate,
    ad: s.ad,
    liked: !!useLibrary.getState().liked[track.videoId],
    volume: s.volume,
    muted: s.muted
  }
}

/** What the mini player and the taskbar buttons ask for. */
export function carryOut(action: MiniAction, value?: number): void {
  const track = currentItem()?.track
  if (action === 'toggle') toggle()
  else if (action === 'next') next()
  else if (action === 'prev') prev()
  else if (action === 'mute') toggleMute()
  else if (action === 'seek' && value !== undefined) seek(value)
  else if (action === 'volume' && value !== undefined) setVolume(value)
  else if (action === 'like' && track) void setLiked(track, !useLibrary.getState().liked[track.videoId])
}

// ---------- skipping what isn't music ----------

let song: string | null = null
let parts: SkipPart[] = []
/** parts already skipped once: going back into one means wanting to hear it */
let done = new Set<SkipPart>()

async function lookUp(uid: string, videoId: string): Promise<void> {
  try {
    const found = await window.api.skipParts(videoId)
    if (song === uid) parts = found
  } catch {
    /* the service is out of reach: the song simply plays in full */
  }
}

function skipAhead(): void {
  const s = usePlayer.getState()
  const item = currentItem(s)
  const on = usePrefs.getState().skipNonMusic && useTogether.getState().role !== 'guest' && !isRemoteOutput()
  if (!item || !on) {
    song = null
    parts = []
    return
  }
  if (song !== item.uid) {
    song = item.uid
    parts = []
    done = new Set()
    void lookUp(item.uid, item.track.videoId)
    return
  }
  if (parts.length === 0 || s.status !== 'playing' || s.ad || s.duration <= 0) return
  const part = parts.find((p) => s.time >= p.from && s.time < p.to - 1)
  if (!part || done.has(part)) return
  done.add(part)
  if (part.to >= s.duration - 2) {
    // it runs to the end, so the song is over (and repeat, sleep and autoplay apply as usual)
    handlePlayerEvent({ type: 'ended', videoId: item.track.videoId })
    return
  }
  const from = s.time
  seek(part.to)
  toast(`Skipped ${fmtTime(part.to - from)} that isn’t music`, { id: 'skipped', action: { label: 'Go back', run: () => seek(from) } })
}

export function startBackground(): void {
  let last = ''
  const tell = (): void => {
    const now = nowPlaying()
    const key = JSON.stringify(now)
    if (key === last) return
    last = key
    window.api.nowPlaying(now)
  }
  usePlayer.subscribe(() => {
    tell()
    skipAhead()
  })
  useLibrary.subscribe((now, before) => now.liked !== before.liked && tell())
  usePrefs.subscribe((now, before) => now.skipNonMusic !== before.skipNonMusic && skipAhead())
  tell()
}
