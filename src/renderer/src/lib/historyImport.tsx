// Bringing in plays that happened outside this app: on the phone, the website, or before the
// app existed. Two sources, with different strengths:
//
//  - YouTube Music's own history page: one click, but it lists each song once (its latest
//    play) under rough headings such as "Last week", so the times are approximate.
//  - A Google Takeout export: every play with its exact time, for the whole life of the
//    account, but the user has to request the file from Google first.

import type { Track } from '../../../shared/types'
import { askConfirm } from '../components/Dialogs'
import { importPlays } from '../state/meta'
import { dismissToast, toast } from '../state/ui'
import { errText, yt } from './api'
import { plural } from './util'

const DAY = 86400000
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** Roughly when a history heading refers to: "Yesterday", "Last week", "November 2025"…
 *  Null when the heading is not one of the known kinds. */
export function headingTime(heading: string, now = Date.now()): number | null {
  const h = heading.trim().toLowerCase()
  if (h === 'today') return now
  if (h === 'yesterday') return now - DAY
  if (h === 'this week') return now - 3 * DAY
  if (h === 'last week') return now - 9 * DAY
  if (h === 'this month') return now - 16 * DAY
  if (h === 'last month') return now - 40 * DAY
  const m = MONTHS.findIndex((name) => h.startsWith(name))
  if (m >= 0) {
    const today = new Date(now)
    const named = /\b(\d{4})\b/.exec(h)
    // the middle of that month; with no year given, the most recent one that is not in the future
    let year = named ? Number(named[1]) : today.getFullYear()
    if (!named && new Date(year, m, 15).getTime() > now) year--
    return new Date(year, m, 15, 12).getTime()
  }
  return null
}

/** Turns YouTube Music's history sections into plays with approximate times, newest first
 *  within each section. */
export function sectionsToPlays(sections: { heading: string; tracks: Track[] }[], now = Date.now()): { track: Track; time: number }[] {
  const out: { track: Track; time: number }[] = []
  let previous = now
  for (const section of sections) {
    // an unrecognised heading still comes after the one before it
    const at = Math.min(headingTime(section.heading, now) ?? previous - 30 * DAY, previous)
    section.tracks.forEach((track, i) => out.push({ track, time: at - i * 60000 }))
    previous = at - section.tracks.length * 60000
  }
  return out
}

export async function importFromYouTube(): Promise<void> {
  const note = toast('Reading your YouTube Music history…', { sticky: true })
  try {
    const sections = await yt.history()
    dismissToast(note)
    const plays = sectionsToPlays(sections)
    if (plays.length === 0) {
      toast('YouTube Music showed no history. It only has one when you are signed in and history is turned on.', { kind: 'error' })
      return
    }
    const added = importPlays('y', plays)
    toast(`Added ${plural(added, 'song')} from YouTube Music’s history (${plural(plays.length - added, 'other')} already here)`)
  } catch (err) {
    dismissToast(note)
    toast('Could not read YouTube Music’s history: ' + errText(err), { kind: 'error' })
  }
}

export async function importFromTakeout(): Promise<void> {
  const go = await askConfirm({
    title: 'Import your full history from Google',
    body: (
      <div className="bulk-confirm">
        <p>Google keeps every play on your account, from every device. You can ask it for a copy:</p>
        <ol className="steps">
          <li>
            Go to <strong>takeout.google.com</strong> and choose <strong>Deselect all</strong>.
          </li>
          <li>
            Tick <strong>YouTube and YouTube Music</strong>, open <strong>All YouTube data included</strong> and keep only <strong>history</strong>.
          </li>
          <li>
            Open <strong>Multiple formats</strong> and set History to <strong>JSON</strong>.
          </li>
          <li>Create the export. Google emails a link, usually within a few minutes.</li>
          <li>
            Unzip it and find <strong>watch-history.json</strong> (under Takeout → YouTube and YouTube Music → history).
          </li>
        </ol>
        <p>The file stays on this computer. Only its YouTube Music plays are read.</p>
      </div>
    ),
    confirm: 'Choose the file…'
  })
  if (!go) return
  let note = ''
  try {
    const found = await window.api.takeout()
    if (!found) return
    note = toast('Adding plays…', { sticky: true })
    if (found.plays.length === 0) {
      dismissToast(note)
      toast('That file has no YouTube Music plays in it.', { kind: 'error' })
      return
    }
    const plays = found.plays.map((p) => ({
      time: p.time,
      track: { videoId: p.videoId, title: p.title, artists: p.artist ? [{ name: p.artist }] : [], thumb: `https://i.ytimg.com/vi/${p.videoId}/mqdefault.jpg` } as Track
    }))
    const added = importPlays('t', plays)
    dismissToast(note)
    const first = new Date(Math.min(...found.plays.map((p) => p.time))).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })
    toast(`Added ${plural(added, 'play')} going back to ${first}`)
  } catch (err) {
    if (note) dismissToast(note)
    toast(errText(err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), { kind: 'error' })
  }
}
