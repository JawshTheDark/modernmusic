import type { Track } from '../../../shared/types'

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

export function fmtTime(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return ''
  const s = Math.floor(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export function fmtTotal(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} hr ${m} min` : `${h} hr`
}

export const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

export const artistNames = (t: Track): string => t.artists.map((a) => a.name).join(', ')

/** Identifies "the same song" across its audio and music-video uploads: title plus lead artist.
 *  ("GRiZ, CloZee" and "GRiZ & Clozee" both lead with "griz".) */
export function songKey(t: Track): string {
  const lead = (t.artists[0]?.name ?? '')
    .toLowerCase()
    .split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\band\b)\s*/)[0]
    .trim()
  if (!lead) return 'id:' + t.videoId
  return t.title.toLowerCase().replace(/\s+/g, ' ').trim() + '|' + lead
}

/** Google-hosted artwork can be requested at any size; ask for what the slot needs. */
export function thumb(url: string | undefined, size: number): string | undefined {
  if (!url) return undefined
  const px = Math.round(size * Math.min(2, window.devicePixelRatio || 1))
  if (/googleusercontent\.com|ggpht\.com/.test(url)) {
    if (/=w\d+-h\d+/.test(url)) return url.replace(/=w\d+-h\d+/, `=w${px}-h${px}`)
    if (/=s\d+/.test(url)) return url.replace(/=s\d+/, `=s${px}`)
  }
  return url
}

export function shuffled<T>(list: T[]): T[] {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Positions (in `seq`) of one longest strictly increasing subsequence. */
export function lisPositions(seq: number[]): Set<number> {
  const tails: number[] = [] // tails[k] = position in seq of the smallest tail of an increasing run of length k+1
  const prev: number[] = new Array(seq.length).fill(-1)
  for (let i = 0; i < seq.length; i++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (seq[tails[mid]] < seq[i]) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  }
  const keep = new Set<number>()
  let at = tails.length ? tails[tails.length - 1] : -1
  while (at >= 0) {
    keep.add(at)
    at = prev[at]
  }
  return keep
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return (...args: A) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

export const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(' ')

/**
 * Scrolls a list so one of its rows is in view, moving only that list. (scrollIntoView also
 * scrolls every box above it, the window included, which shoves the whole app up the screen.)
 */
export function scrollWithin(box: HTMLElement | null, selector: string, where: 'center' | 'nearest'): void {
  const el = box?.querySelector<HTMLElement>(selector)
  if (!box || !el) return
  const b = box.getBoundingClientRect()
  const e = el.getBoundingClientRect()
  const top = e.top - b.top + box.scrollTop // the row's place in the list's own content
  let to = box.scrollTop
  if (where === 'center') to = top - (box.clientHeight - e.height) / 2
  else if (e.top < b.top) to = top - 8
  else if (e.bottom > b.bottom) to = top - box.clientHeight + e.height + 8
  else return
  box.scrollTo({ top: Math.max(0, to), behavior: 'smooth' })
}
