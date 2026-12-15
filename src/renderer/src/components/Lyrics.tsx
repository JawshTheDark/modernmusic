// Lyrics for the song that is playing, in the queue's place. When the lyrics come with
// timings the current line is lit and kept in view, and clicking a line jumps to it.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ListMusic } from 'lucide-react'
import type { Lyrics, Track } from '../../../shared/types'
import { artistNames, cx } from '../lib/util'
import { seek, usePlayer } from '../state/player'
import { useUI } from '../state/ui'
import { Spinner } from './Basics'

interface Line {
  /** seconds from the start */
  at: number
  text: string
}

/** Reads LRC text ("[01:23.45] words") into timed lines. */
export function parseLrc(text: string): Line[] {
  const out: Line[] = []
  for (const raw of text.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)]
    if (stamps.length === 0) continue
    const words = raw.replace(/\[[^\]]*\]/g, '').trim()
    for (const m of stamps) out.push({ at: Number(m[1]) * 60 + Number(m[2]), text: words })
  }
  return out.sort((a, b) => a.at - b.at)
}

// one lookup per song per run of the app
const cache = new Map<string, Lyrics | null>()

/** The playing song's lyrics (undefined while they are being looked up), its timed lines, and
 *  which line is being sung right now (-1 before the first, or when there are no timings). */
export function useLyrics(): { track: Track | undefined; lyrics: Lyrics | null | undefined; lines: Line[]; current: number; error: boolean } {
  const track = usePlayer((s) => s.queue[s.index]?.track)
  const time = usePlayer((s) => s.time)
  const [lyrics, setLyrics] = useState<Lyrics | null | undefined>(undefined)
  const [error, setError] = useState(false)
  const id = track?.videoId

  useEffect(() => {
    setError(false)
    if (!track) return setLyrics(null)
    if (cache.has(track.videoId)) return setLyrics(cache.get(track.videoId))
    setLyrics(undefined)
    let live = true
    window.api
      .lyrics({ title: track.title, artist: artistNames(track), album: track.album?.name, duration: track.duration })
      .then((found) => {
        cache.set(track.videoId, found)
        if (live) setLyrics(found)
      })
      .catch(() => {
        if (live) {
          setError(true)
          setLyrics(null)
        }
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const lines = useMemo(() => (lyrics?.synced ? parseLrc(lyrics.synced) : []), [lyrics])
  // the line being sung: the last one whose time has come (a touch early, so it lights as it starts)
  let current = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].at <= time + 0.25) current = i
    else break
  }
  return { track, lyrics, lines, current, error }
}

export function LyricsPanel(): ReactNode {
  const { track, lyrics, lines, current, error } = useLyrics()
  const box = useRef<HTMLDivElement>(null)
  const id = track?.videoId
  useEffect(() => {
    box.current?.querySelector('.lyric.now')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [current, id])

  return (
    <aside className="queue lyrics">
      <div className="queue-head">
        <div>
          <h2>Lyrics</h2>
          <span className="muted">{track ? track.title : 'Nothing playing'}</span>
        </div>
        <div className="queue-actions">
          <button className="icon-btn small" title="Back to the queue" aria-label="Back to the queue" onClick={() => useUI.setState({ lyricsOpen: false })}>
            <ListMusic size={16} />
          </button>
        </div>
      </div>
      <div className="queue-list lyric-list" ref={box}>
        {!track ? (
          <div className="queue-empty">Play something to see its lyrics.</div>
        ) : lyrics === undefined ? (
          <Spinner label="Looking for lyrics…" />
        ) : lines.length > 0 ? (
          lines.map((l, i) => (
            <button key={i} className={cx('lyric', i === current && 'now', i < current && 'sung')} onClick={() => seek(l.at)}>
              {l.text || '♪'}
            </button>
          ))
        ) : lyrics?.plain ? (
          <>
            <div className="lyric-note">These lyrics have no timings, so they don’t follow the song.</div>
            <div className="lyric-plain">{lyrics.plain}</div>
          </>
        ) : (
          <div className="queue-empty">{error ? 'Could not reach the lyrics service.' : lyrics?.instrumental ? 'This one is instrumental.' : 'No lyrics found for this song.'}</div>
        )}
      </div>
    </aside>
  )
}
