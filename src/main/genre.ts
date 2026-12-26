// Lightweight public-catalog genre lookup via the iTunes Search API (no API key or user data).

export interface ItunesSongResult {
  artistName?: unknown
  trackName?: unknown
  primaryGenreName?: unknown
}

const cache = new Map<string, string | null>()

export function cleanSearchQuery(raw: string): string {
  return raw
    .replace(/\((?:[^)]*(?:remaster|official|lyric|audio|video|version|edit|feat\.?|ft\.?|live|acoustic|deluxe)[^)]*)\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(?:feat\.?|ft\.)\s+[^-,]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const norm = (s: string): string =>
  cleanSearchQuery(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export function pickBestGenre(title: string, artist: string, results: ItunesSongResult[]): string | null {
  const wantTitle = norm(title)
  const wantArtist = norm(artist.split(',')[0] ?? artist)
  let bestScore = -1
  let bestGenre: string | null = null

  for (const item of results) {
    const genre = typeof item.primaryGenreName === 'string' ? item.primaryGenreName.trim() : ''
    if (!genre) continue
    const gotTitle = typeof item.trackName === 'string' ? norm(item.trackName) : ''
    const gotArtist = typeof item.artistName === 'string' ? norm(item.artistName) : ''
    let score = 0
    if (wantTitle && gotTitle) {
      if (gotTitle === wantTitle) score += 4
      else if (gotTitle.includes(wantTitle) || wantTitle.includes(gotTitle)) score += 2
    }
    if (wantArtist && gotArtist) {
      if (gotArtist === wantArtist) score += 4
      else if (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist)) score += 2
    }
    if (score < 2 && wantArtist) continue
    if (genre.toLowerCase() !== 'music') score += 1
    if (score > bestScore) {
      bestScore = score
      bestGenre = genre
    }
  }
  return bestGenre
}

export async function fetchGenre(raw: unknown): Promise<string | null> {
  const s = (raw && typeof raw === 'object' ? raw : {}) as { title?: unknown; artist?: unknown }
  const title = typeof s.title === 'string' ? s.title.trim() : ''
  const artist = typeof s.artist === 'string' ? s.artist.trim() : ''
  if (!title) return null

  const cleanTitle = cleanSearchQuery(title) || title
  const cleanArtist = cleanSearchQuery(artist.split(',')[0] ?? artist) || artist
  const key = `${norm(cleanArtist)}|${norm(cleanTitle)}`
  if (cache.has(key)) return cache.get(key) ?? null

  const term = [cleanArtist, cleanTitle].filter(Boolean).join(' ')
  try {
    const qs = new URLSearchParams({ media: 'music', entity: 'song', limit: '5', term })
    const res = await fetch(`https://itunes.apple.com/search?${qs.toString()}`, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' }
    })
    if (!res.ok) return null
    const body = (await res.json()) as { results?: unknown }
    const list = Array.isArray(body.results) ? (body.results as ItunesSongResult[]) : []
    const genre = pickBestGenre(title, artist, list)
    cache.set(key, genre)
    return genre
  } catch {
    return null
  }
}
