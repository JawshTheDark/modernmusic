// Reading a Google Takeout "watch-history.json": the complete record of what an account has
// played, with exact times. YouTube and YouTube Music share that one file; only the YouTube
// Music entries are taken.
//
// This file avoids Electron imports so it can be exercised on its own.

export interface TakeoutPlay {
  videoId: string
  title: string
  artist: string
  /** epoch ms */
  time: number
}

export interface TakeoutResult {
  plays: TakeoutPlay[]
  /** entries in the file that were YouTube (not Music) videos, adverts, or removed */
  skipped: number
}

const VIDEO_ID = /[?&]v=([\w-]{11})(?:&|$)/

/** Throws with a message meant for the user when the file is not the right one. */
export function parseTakeout(text: string): TakeoutResult {
  const start = text.slice(0, 200).trimStart()
  if (start.startsWith('<')) {
    throw new Error('That is the web-page version of the history. In Google Takeout, set YouTube’s history format to JSON and export again.')
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('That file could not be read as a Takeout history file.')
  }
  if (!Array.isArray(data)) throw new Error('That file is not a Takeout watch history (watch-history.json).')
  const plays: TakeoutPlay[] = []
  let skipped = 0
  for (const row of data as Array<Record<string, unknown>>) {
    if (!row || typeof row !== 'object') continue
    const url = typeof row.titleUrl === 'string' ? row.titleUrl : ''
    const music = row.header === 'YouTube Music' || url.includes('music.youtube.com')
    const id = VIDEO_ID.exec(url)?.[1]
    const time = typeof row.time === 'string' ? Date.parse(row.time) : NaN
    // adverts carry a "details" note; removed videos have no link
    if (!music || !id || !Number.isFinite(time) || Array.isArray(row.details)) {
      skipped++
      continue
    }
    const subtitles = Array.isArray(row.subtitles) ? (row.subtitles as Array<Record<string, unknown>>) : []
    const channel = typeof subtitles[0]?.name === 'string' ? (subtitles[0].name as string) : ''
    plays.push({
      videoId: id,
      // "Watched <title>" in English exports; other languages word it their own way, and the
      // link's own text is not kept separately, so only the English prefix can be trimmed
      title: (typeof row.title === 'string' ? row.title : '').replace(/^Watched\s+/, '').trim() || 'Unknown song',
      artist: channel.replace(/\s+-\s+Topic$/, '').trim(),
      time
    })
  }
  return { plays, skipped }
}
