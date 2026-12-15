// Sharing in both directions with friends on other services.
//
// Out: copy a link they can open. A song.link page offers the song on Spotify, Apple Music,
//      YouTube and the rest and is built locally. The Spotify link is the exact track when
//      the app is connected to Spotify (it searches Spotify for the song), and otherwise a
//      Spotify search link built locally.
// In:  paste a link they sent (Spotify, Apple Music, song.link, Tidal, Deezer, SoundCloud,
//      Bandcamp, or YouTube). YouTube links play directly; for the others the app reads the
//      link's own preview title and finds the same song on YouTube Music.

import type { SharedLinkInfo, Track } from '../../../shared/types'
import { addToQueue, insertAt, playNow, usePlayer } from '../state/player'
import { spotifyConnected } from '../state/spotify'
import { dismissToast, navigate, toast } from '../state/ui'
import { errText, yt } from './api'
import { matchOnSpotify } from './match'
import { artistNames } from './util'

// ---------- out ----------

async function copy(text: string, message: string): Promise<void> {
  await navigator.clipboard.writeText(text)
  toast(message)
}

const spotifySearchUrl = (track: Track): string => 'https://open.spotify.com/search/' + encodeURIComponent(`${track.title} ${artistNames(track)}`.trim())

/** The song's own page on Spotify when the app is connected and finds it; otherwise a Spotify search for it. */
async function spotifyUrl(track: Track): Promise<{ url: string; exact: boolean }> {
  if (!spotifyConnected()) return { url: spotifySearchUrl(track), exact: false }
  const progress = toast('Finding it on Spotify…', { sticky: true })
  try {
    const hit = await matchOnSpotify(track)
    return hit?.url ? { url: hit.url, exact: true } : { url: spotifySearchUrl(track), exact: false }
  } catch {
    return { url: spotifySearchUrl(track), exact: false }
  } finally {
    dismissToast(progress)
  }
}

export async function shareTrack(track: Track, kind: 'universal' | 'spotify' | 'youtube'): Promise<void> {
  if (kind === 'universal') return copy('https://song.link/y/' + track.videoId, 'Link copied — it opens in Spotify, Apple Music, YouTube…')
  if (kind === 'youtube') return copy('https://music.youtube.com/watch?v=' + track.videoId, 'YouTube Music link copied')
  const found = await spotifyUrl(track)
  const connected = spotifyConnected()
  return copy(found.url, found.exact ? 'Spotify link copied' : connected ? 'No exact match on Spotify — copied a Spotify search link' : 'Spotify search link copied')
}

export async function openInSpotify(track: Track): Promise<void> {
  void window.api.openExternal((await spotifyUrl(track)).url)
}

// ---------- in ----------

const OTHER_HOSTS = ['open.spotify.com', 'spotify.link', 'music.apple.com', 'song.link', 'album.link', 'odesli.co', 'tidal.com', 'deezer.com', 'deezer.page.link', 'soundcloud.com', 'bandcamp.com']
const YT_HOSTS = ['youtube.com', 'music.youtube.com', 'youtu.be']
const hostIn = (host: string, list: string[]): boolean => list.some((h) => host === h || host.endsWith('.' + h))

function parseUrl(text: string): URL | null {
  try {
    const u = new URL(text.trim())
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null
  } catch {
    return null
  }
}

/** True when the text is a link this app knows how to open. */
export function isMusicLink(text: string): boolean {
  if (/\s/.test(text.trim())) return false
  const u = parseUrl(text)
  return !!u && (hostIn(u.hostname, YT_HOSTS) || hostIn(u.hostname, OTHER_HOSTS))
}

const ID = /^[\w-]{6,64}$/

type YtTarget = { videoId: string } | { playlistId: string } | { albumId: string } | { artistId: string } | null

function youTubeTarget(u: URL): YtTarget {
  if (hostIn(u.hostname, ['youtu.be'])) {
    const id = u.pathname.split('/')[1] ?? ''
    return ID.test(id) ? { videoId: id } : null
  }
  const v = u.searchParams.get('v')
  if (v && ID.test(v)) return { videoId: v }
  const list = u.searchParams.get('list')
  if (list && ID.test(list) && !list.startsWith('RD')) return { playlistId: list }
  const browse = u.pathname.match(/^\/browse\/([\w-]+)/)?.[1]
  if (browse?.startsWith('MPRE')) return { albumId: browse }
  if (browse?.startsWith('VL')) return { playlistId: browse.slice(2) }
  if (browse?.startsWith('UC')) return { artistId: browse }
  const channel = u.pathname.match(/^\/channel\/([\w-]+)/)?.[1]
  if (channel) return { artistId: channel }
  const clip = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1]
  if (clip && ID.test(clip)) return { videoId: clip }
  return null
}

/** Strip the site's own wording from a preview title, leaving "Title Artist". `splitBy` also
 *  drops the last " by " ("Stand by Me by Ben E. King" → "Stand by Me Ben E. King"); it is off
 *  for sites whose title is the bare song name. */
function tidy(title: string, splitBy: boolean): string {
  let t = title
    .replace(/^[‎‏]+/, '')
    .replace(/\s*[|–—-]\s*(?:Spotify|Apple Music|TIDAL|Deezer|SoundCloud|Bandcamp|Songlink|Odesli)\b.*$/i, '')
    .replace(/\s+on\s+(?:Apple Music|TIDAL|Deezer|SoundCloud|Spotify)\s*$/i, '')
    .replace(/\s*[–—-]\s*(?:Song|Single|Album|EP)(?:\s+with Lyrics)?\s+by\s+/i, ' ')
    .replace(/^Listen to\s+/i, '')
  if (splitBy) {
    const at = t.toLowerCase().lastIndexOf(' by ')
    if (at > 0) t = t.slice(0, at) + ' ' + t.slice(at + 4)
  }
  return t.replace(/\s+/g, ' ').trim()
}

/** What to look for on YouTube Music, worked out from a link's preview. */
export function describeLink(info: SharedLinkInfo): { query: string; kind: 'song' | 'album' | 'unsupported'; site: string } {
  const title = info.title ?? ''
  if (hostIn(info.host, ['spotify.com', 'spotify.link'])) {
    const kind = /\/album\//.test(info.path) || info.type === 'music.album' ? 'album' : /\/(?:playlist|artist|show|episode|user)\//.test(info.path) ? 'unsupported' : 'song'
    // Spotify's description reads "Artist · Album · Song · Year".
    const artist = (info.description ?? '').split(' · ')[0]?.trim() ?? ''
    const base = tidy(title, false)
    return { query: base.toLowerCase().includes(artist.toLowerCase()) ? base : `${base} ${artist}`.trim(), kind, site: 'Spotify' }
  }
  if (hostIn(info.host, ['music.apple.com'])) {
    const song = /[?&]i=\d+/.test(info.path) || /\/song\//.test(info.path)
    const kind = /\/(?:playlist|artist|station|curator)\//.test(info.path) ? 'unsupported' : !song && /\/album\//.test(info.path) ? 'album' : 'song'
    return { query: tidy(title, true), kind, site: 'Apple Music' }
  }
  const site = hostIn(info.host, ['tidal.com']) ? 'TIDAL' : hostIn(info.host, ['deezer.com', 'deezer.page.link']) ? 'Deezer' : hostIn(info.host, ['soundcloud.com']) ? 'SoundCloud' : hostIn(info.host, ['bandcamp.com']) ? 'Bandcamp' : 'the link'
  return { query: tidy(title, true), kind: 'song', site }
}

/** Opens a music link in the player. A link the user pasted in (`'queue'`) joins the end of
 *  the queue, so whatever is lined up carries on; a link they clicked somewhere else
 *  (`'play'`) plays now, slotted in after the current song. Either way the queue is kept. */
export async function openSharedLink(text: string, how: 'queue' | 'play' = 'queue', at?: number): Promise<void> {
  const url = parseUrl(text)
  if (!url) {
    toast('That doesn’t look like a link', { kind: 'error' })
    return
  }
  const put = (track: Track, quiet = false): 'playing' | 'queued' => {
    if (how === 'play' || usePlayer.getState().queue.length === 0) {
      playNow([track])
      return 'playing'
    }
    // dropped onto the queue at a particular spot, rather than pasted
    if (at !== undefined) insertAt([track], at)
    else addToQueue([track], { quiet })
    return 'queued'
  }
  const progress = toast('Opening the link…', { sticky: true })
  try {
    // A song.link page made from a YouTube id — the kind this app hands out — names the song
    // outright, so there is nothing to look up or guess.
    const viaSongLink = hostIn(url.hostname, ['song.link', 'odesli.co']) ? url.pathname.match(/^\/(?:[a-z]{2}\/)?y\/([\w-]{11})\/?$/)?.[1] : undefined
    if (viaSongLink) {
      const track = (await yt.track(viaSongLink)) ?? { videoId: viaSongLink, title: 'Shared song', artists: [] }
      dismissToast(progress)
      put(track)
      return
    }
    if (hostIn(url.hostname, YT_HOSTS)) {
      const target = youTubeTarget(url)
      dismissToast(progress)
      if (!target) toast('Couldn’t tell what that YouTube link points to', { kind: 'error' })
      else if ('playlistId' in target) navigate({ name: 'playlist', id: target.playlistId })
      else if ('albumId' in target) navigate({ name: 'album', id: target.albumId })
      else if ('artistId' in target) navigate({ name: 'artist', id: target.artistId })
      else {
        const track = (await yt.track(target.videoId)) ?? { videoId: target.videoId, title: 'Shared song', artists: [] }
        put(track)
      }
      return
    }
    if (!hostIn(url.hostname, OTHER_HOSTS)) {
      dismissToast(progress)
      toast('Links from that site aren’t supported yet', { kind: 'error' })
      return
    }
    const want = describeLink(await window.api.shareLookup(url.href))
    if (want.kind === 'unsupported' || !want.query) {
      dismissToast(progress)
      toast(want.query ? 'Only song and album links can be opened — not playlists or artists yet' : 'Couldn’t read that link', { kind: 'error' })
      return
    }
    const results = await yt.search(want.query, want.kind === 'album' ? 'albums' : 'songs')
    dismissToast(progress)
    const browse = (): void => navigate({ name: 'search', q: want.query })
    if (want.kind === 'album') {
      const album = results.albums[0]
      if (!album) return browse()
      navigate({ name: 'album', id: album.id })
      toast(`Opened “${album.title}” — matched from ${want.site}`, { action: { label: 'Not it?', run: browse } })
      return
    }
    const hit = results.tracks[0]
    if (!hit) return browse()
    const did = put(hit, true)
    toast(`${did === 'playing' ? 'Playing' : 'Added to the queue:'} “${hit.title}” · ${artistNames(hit)} — matched from ${want.site}`, { action: { label: 'Not it?', run: browse } })
  } catch (err) {
    dismissToast(progress)
    toast('Couldn’t open that link: ' + errText(err), { kind: 'error' })
  }
}

/** The links in something dragged in from outside the app (a browser's address bar, a link in
 *  a chat): the ones this app can open, in order. */
export function droppedLinks(data: DataTransfer): string[] {
  const raw = data.getData('text/uri-list') || data.getData('text/plain') || ''
  const out: string[] = []
  for (const line of raw.split(/\s+/)) {
    if (line && !line.startsWith('#') && isMusicLink(line) && !out.includes(line)) out.push(line)
  }
  return out
}
