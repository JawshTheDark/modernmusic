// YouTube Music data layer: turns the internal API's nested "renderer" JSON into the
// plain shapes in shared/types. It only needs a transport that performs one request,
// so it can run against the signed-in player page (in the app) or plain fetch (in tests).
//
// Keep this file free of non-erasable TypeScript (enums, parameter properties): the
// parser tests run it directly under Node's type stripping.

import type {
  Account,
  AddResult,
  AlbumDetail,
  AlbumRef,
  ArtistDetail,
  ArtistRef,
  Card,
  HomeChip,
  HomePage,
  PlaylistDetail,
  PlaylistEntryRef,
  PlaylistMove,
  PlaylistSummary,
  Privacy,
  SearchFilter,
  SearchResults,
  Shelf,
  Track,
  YtApi
} from '../shared/types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any

export type Transport = (endpoint: string, body: Record<string, unknown>, query?: Record<string, string>) => Promise<J>

const FILTER_PARAMS: Record<SearchFilter, string> = {
  songs: 'EgWKAQIIAWoSEAUQCRADEA4QChAEEBAQFRAR',
  videos: 'EgWKAQIQAWoSEAUQCRADEA4QChAEEBAQFRAR',
  albums: 'EgWKAQIYAWoSEAUQCRADEA4QChAEEBAQFRAR',
  artists: 'EgWKAQIgAWoSEAUQCRADEA4QChAEEBAQFRAR',
  playlists: 'EgeKAQQoAEABahIQBRAJEAMQDhAKEAQQEBAVEBE%3D'
}

const PAGE_ARTIST = 'MUSIC_PAGE_TYPE_ARTIST'
const PAGE_ALBUM = 'MUSIC_PAGE_TYPE_ALBUM'
const PAGE_PLAYLIST = 'MUSIC_PAGE_TYPE_PLAYLIST'
const PAGE_CHANNEL = 'MUSIC_PAGE_TYPE_USER_CHANNEL'
const AUDIO_TRACK = 'MUSIC_VIDEO_TYPE_ATV'

// ---------- generic helpers ----------

export function findAll(node: J, key: string, out: J[] = []): J[] {
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, key, out)
  } else if (node && typeof node === 'object') {
    for (const k in node) {
      if (k === key) out.push(node[k])
      else findAll(node[k], key, out)
    }
  }
  return out
}

export function findFirst(node: J, key: string): J {
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findFirst(item, key)
      if (hit !== undefined) return hit
    }
  } else if (node && typeof node === 'object') {
    if (key in node) return node[key]
    for (const k in node) {
      const hit = findFirst(node[k], key)
      if (hit !== undefined) return hit
    }
  }
  return undefined
}

const text = (x: J): string => {
  if (!x) return ''
  if (typeof x === 'string') return x
  if (typeof x.simpleText === 'string') return x.simpleText
  if (Array.isArray(x.runs)) return x.runs.map((r: J) => r.text ?? '').join('')
  if (typeof x.content === 'string') return x.content
  return ''
}

const pageType = (nav: J): string | undefined =>
  nav?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType

const thumbOf = (node: J): string | undefined => {
  const list = findFirst(node, 'thumbnails')
  return Array.isArray(list) && list.length ? list[list.length - 1].url : undefined
}

const stripVL = (id: string): string => (id.startsWith('VL') ? id.slice(2) : id)

const DURATION = /^(\d+:)?\d{1,2}:\d{2}$/
export function parseDuration(value: string): number | undefined {
  const s = value.trim()
  if (!DURATION.test(s)) return undefined
  return s.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

// ---------- reading "Artist • Album • 3:45" style run lists ----------

const TYPE_LABEL = /^(song|video|episode|single|ep|album|playlist|artist|podcast|profile|station|audiobook)$/i
const STAT = /\b(views?|plays?|likes?|subscribers?|monthly|listeners|audience|tracks?|songs?|episodes?)\b/i
const JOINER = /^(,|&|and|x|feat\.?|ft\.?)$/i

function segments(runs: J[]): J[][] {
  const out: J[][] = [[]]
  for (const run of runs) {
    if ((run.text ?? '').trim() === '•') out.push([])
    else out[out.length - 1].push(run)
  }
  return out.filter((s) => s.length > 0)
}

interface Meta {
  artists: ArtistRef[]
  album?: AlbumRef
  duration?: number
  /** leading type word in mixed results, lower-cased: "song", "video", ... */
  label?: string
}

function readMeta(runLists: J[][]): Meta {
  const artists: ArtistRef[] = []
  const plain: string[] = []
  let album: AlbumRef | undefined
  let duration: number | undefined
  let label: string | undefined
  for (const runs of runLists) {
    for (const seg of segments(runs)) {
      const types = seg.map((r) => pageType(r.navigationEndpoint))
      if (types.includes(PAGE_ARTIST) || types.includes(PAGE_CHANNEL)) {
        for (const run of seg) {
          const name = String(run.text ?? '')
            .replace(/^\s*[,&]\s*/, '')
            .replace(/\s*[,&]\s*$/, '')
            .trim()
          if (!name || JOINER.test(name)) continue
          artists.push({ name, id: run.navigationEndpoint?.browseEndpoint?.browseId })
        }
      } else if (types.includes(PAGE_ALBUM)) {
        const run = seg[types.indexOf(PAGE_ALBUM)]
        album = { name: run.text, id: run.navigationEndpoint?.browseEndpoint?.browseId }
      } else {
        const s = seg.map((r) => r.text ?? '').join('').trim()
        const d = parseDuration(s)
        if (d !== undefined) duration = d
        else if (TYPE_LABEL.test(s)) label ??= s.toLowerCase()
        else if (s && !STAT.test(s) && !/^\d{4}$/.test(s)) plain.push(s)
      }
    }
  }
  if (artists.length === 0 && plain.length > 0) artists.push({ name: plain[0] })
  return { artists, album, duration, label }
}

// ---------- item parsers ----------

type Parsed = { track: Track } | { card: Card } | null

/** A row in a list: a song/video, or a link to an album, artist or playlist. */
export function parseListItem(r: J): Parsed {
  if (!r) return null
  const flex: J[][] = (r.flexColumns ?? []).map((c: J) => c?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
  const title = (flex[0] ?? []).map((run) => run.text ?? '').join('')
  const thumb = thumbOf(r.thumbnail)
  const videoId: string | undefined = r.playlistItemData?.videoId ?? findFirst(flex[0], 'videoId') ?? findFirst(r.overlay, 'videoId')

  if (videoId) {
    const meta = readMeta(flex.slice(1))
    const fixed = text(r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text)
    const videoType = findFirst(flex[0], 'musicVideoType') ?? findFirst(r.overlay, 'musicVideoType')
    const track: Track = { videoId, title, artists: meta.artists }
    if (meta.album) track.album = meta.album
    const duration = parseDuration(fixed) ?? meta.duration
    if (duration !== undefined) track.duration = duration
    if (thumb) track.thumb = thumb
    if ((r.badges ?? []).some((b: J) => b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE')) track.explicit = true
    // Mixed search results say "Song"/"Video" outright; otherwise go by the video type.
    const isVideo = meta.label === 'song' ? false : meta.label === 'video' ? true : !!videoType && videoType !== AUDIO_TRACK
    if (isVideo) track.isVideo = true
    if (r.playlistItemData?.playlistSetVideoId) track.setVideoId = r.playlistItemData.playlistSetVideoId
    if (r.musicItemRendererDisplayPolicy === 'MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT') track.unavailable = true
    return { track }
  }

  const nav = r.navigationEndpoint
  const id: string | undefined = nav?.browseEndpoint?.browseId
  const type = pageType(nav)
  if (!id || !title) return null
  const subtitle = (flex[1] ?? []).map((run) => run.text ?? '').join('')
  if (type === PAGE_ALBUM) return { card: { kind: 'album', id, title, subtitle, thumb } }
  if (type === PAGE_ARTIST) return { card: { kind: 'artist', id, title, subtitle, thumb } }
  if (type === PAGE_PLAYLIST) return { card: { kind: 'playlist', id: stripVL(id), title, subtitle, thumb } }
  return null
}

/** A square tile: album, playlist, artist, or a directly playable song. */
export function parseTwoRow(r: J): Card | null {
  if (!r) return null
  const nav = r.navigationEndpoint
  const title = text(r.title)
  const subtitle = text(r.subtitle)
  const thumb = thumbOf(r.thumbnailRenderer)
  const type = pageType(nav)
  const id: string | undefined = nav?.browseEndpoint?.browseId
  if (id && type === PAGE_ALBUM) return { kind: 'album', id, title, subtitle, thumb }
  if (id && type === PAGE_ARTIST) return { kind: 'artist', id, title, subtitle, thumb }
  if (id && type === PAGE_PLAYLIST) return { kind: 'playlist', id: stripVL(id), title, subtitle, thumb }
  const videoId: string | undefined = nav?.watchEndpoint?.videoId
  if (videoId) {
    const meta = readMeta([r.subtitle?.runs ?? []])
    const track: Track = { videoId, title, artists: meta.artists }
    if (meta.album) track.album = meta.album
    if (thumb) track.thumb = thumb
    const videoType = findFirst(nav, 'musicVideoType')
    if (videoType && videoType !== AUDIO_TRACK) track.isVideo = true
    return { kind: 'track', id: videoId, title, subtitle, thumb, track }
  }
  return null
}

function parsePanelVideo(v: J): Track | null {
  if (!v?.videoId) return null
  const meta = readMeta([v.longBylineText?.runs ?? []])
  const track: Track = { videoId: v.videoId, title: text(v.title), artists: meta.artists }
  if (meta.album) track.album = meta.album
  const duration = parseDuration(text(v.lengthText))
  if (duration !== undefined) track.duration = duration
  const thumb = thumbOf(v.thumbnail)
  if (thumb) track.thumb = thumb
  const videoType = findFirst(v.navigationEndpoint, 'musicVideoType')
  if (videoType && videoType !== AUDIO_TRACK) track.isVideo = true
  return track
}

function parseShelves(node: J): Shelf[] {
  const shelves: Shelf[] = []
  for (const shelf of findAll(node, 'musicCarouselShelfRenderer')) {
    const title = text(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title)
    const items: Card[] = []
    for (const entry of shelf.contents ?? []) {
      if (entry.musicTwoRowItemRenderer) {
        const card = parseTwoRow(entry.musicTwoRowItemRenderer)
        if (card) items.push(card)
      } else if (entry.musicResponsiveListItemRenderer) {
        const parsed = parseListItem(entry.musicResponsiveListItemRenderer)
        if (parsed && 'card' in parsed) items.push(parsed.card)
        else if (parsed && 'track' in parsed) {
          const t = parsed.track
          items.push({ kind: 'track', id: t.videoId, title: t.title, subtitle: t.artists.map((a) => a.name).join(', '), thumb: t.thumb, track: t })
        }
      }
    }
    if (title && items.length > 0) {
      const head = shelf.header?.musicCarouselShelfBasicHeaderRenderer
      const row: Shelf = { title, items }
      const strapline = text(head?.strapline)
      if (strapline) row.strapline = strapline
      const thumb = thumbOf(head?.thumbnail)
      if (thumb) row.thumb = thumb
      shelves.push(row)
    }
  }
  return shelves
}

// ---------- continuations ----------

type Token = { token: string; legacy: boolean }

function nextToken(node: J): Token | null {
  const modern = findFirst(node, 'continuationItemRenderer')?.continuationEndpoint?.continuationCommand?.token
  if (modern) return { token: modern, legacy: false }
  const legacy = findFirst(node, 'nextContinuationData')?.continuation
  if (legacy) return { token: legacy, legacy: true }
  return null
}

const privacyValue = (p: Privacy): string => p

// ---------- the API ----------

export function createYt(transport: Transport): YtApi {
  const api = async (endpoint: string, body: Record<string, unknown>, query?: Record<string, string>): Promise<J> => {
    const res = await transport(endpoint, body, query)
    if (res?.error) {
      const code = res.error.code
      const message = res.error.message || 'Request failed'
      throw new Error(code === 401 ? 'YouTube says you are signed out. Sign in again.' : `YouTube: ${message}`)
    }
    return res
  }

  const more = (endpoint: string, t: Token): Promise<J> =>
    t.legacy ? api(endpoint, {}, { ctoken: t.token, continuation: t.token, type: 'next' }) : api(endpoint, { continuation: t.token })

  const edit = async (playlistId: string, actions: J[]): Promise<J> => {
    const res = await api('browse/edit_playlist', { playlistId: stripVL(playlistId), actions })
    if (res?.status && res.status !== 'STATUS_SUCCEEDED') throw new Error('YouTube rejected the playlist change')
    return res
  }

  /** The "up next" queue YouTube builds for a song: the song itself, then its radio. */
  const watchQueue = async (videoId: string): Promise<Track[]> => {
    const res = await api('next', {
      videoId,
      playlistId: 'RDAMVM' + videoId,
      isAudioOnly: true,
      enablePersistentPlaylistPanel: true
    })
    // Each queue entry can carry a "counterpart": the music-video (or audio) twin of the same
    // song. Collect only the primary renderers, or every such song would be listed twice.
    const panels: J[] = []
    const walk = (node: J): void => {
      if (Array.isArray(node)) {
        for (const item of node) walk(item)
      } else if (node && typeof node === 'object') {
        for (const k in node) {
          if (k === 'counterpart') continue
          if (k === 'playlistPanelVideoRenderer') panels.push(node[k])
          else walk(node[k])
        }
      }
    }
    walk(res)
    const tracks: Track[] = []
    const seen = new Set<string>()
    for (const v of panels) {
      const t = parsePanelVideo(v)
      if (!t || seen.has(t.videoId)) continue
      seen.add(t.videoId)
      tracks.push(t)
    }
    return tracks
  }

  const chunks = <T>(list: T[], size: number): T[][] => {
    const out: T[][] = []
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
    return out
  }

  return {
    async account(): Promise<Account> {
      const res = await api('account/account_menu', {})
      const header = findFirst(res, 'activeAccountHeaderRenderer')
      if (!header) return { signedIn: false, premium: false }
      // Accounts without Premium get an upsell entry pointing at this browse id.
      const premium = !JSON.stringify(res).includes('SPunlimited')
      return {
        signedIn: true,
        premium,
        name: text(header.accountName) || undefined,
        handle: text(header.channelHandle) || undefined,
        photo: thumbOf(header.accountPhoto)
      }
    },

    async search(query: string, filter?: SearchFilter): Promise<SearchResults> {
      const body: Record<string, unknown> = { query }
      if (filter) body.params = FILTER_PARAMS[filter]
      const res = await api('search', body)
      const out: SearchResults = { tracks: [], videos: [], albums: [], artists: [], playlists: [] }
      const seen = new Set<string>()

      const card = findFirst(res, 'musicCardShelfRenderer')
      if (card) {
        const run = card.title?.runs?.[0]
        const nav = run?.navigationEndpoint
        const type = pageType(nav)
        const id: string | undefined = nav?.browseEndpoint?.browseId
        const title = text(card.title)
        const subtitle = text(card.subtitle)
        const thumb = thumbOf(card.thumbnail)
        if (id && type === PAGE_ARTIST) out.top = { kind: 'artist', id, title, subtitle, thumb }
        else if (id && type === PAGE_ALBUM) out.top = { kind: 'album', id, title, subtitle, thumb }
        else if (id && type === PAGE_PLAYLIST) out.top = { kind: 'playlist', id: stripVL(id), title, subtitle, thumb }
        else if (nav?.watchEndpoint?.videoId) {
          const meta = readMeta([card.subtitle?.runs ?? []])
          const track: Track = { videoId: nav.watchEndpoint.videoId, title, artists: meta.artists }
          if (meta.album) track.album = meta.album
          if (meta.duration !== undefined) track.duration = meta.duration
          if (thumb) track.thumb = thumb
          out.top = { kind: 'track', id: track.videoId, title, subtitle, thumb, track }
        }
      }

      // Songs listed inside an artist's top card omit the artist, since the card names them.
      const cardItems = new Set<J>(card ? findAll(card.contents, 'musicResponsiveListItemRenderer') : [])
      for (const item of findAll(res, 'musicResponsiveListItemRenderer')) {
        const parsed = parseListItem(item)
        if (!parsed) continue
        if ('track' in parsed) {
          if (parsed.track.artists.length === 0 && cardItems.has(item) && out.top?.kind === 'artist') {
            parsed.track.artists = [{ name: out.top.title, id: out.top.id }]
          }
          const key = 't:' + parsed.track.videoId
          if (seen.has(key)) continue
          seen.add(key)
          if (parsed.track.isVideo) out.videos.push(parsed.track)
          else out.tracks.push(parsed.track)
        } else {
          const key = parsed.card.kind + ':' + parsed.card.id
          if (seen.has(key)) continue
          seen.add(key)
          if (parsed.card.kind === 'album') out.albums.push(parsed.card)
          else if (parsed.card.kind === 'artist') out.artists.push(parsed.card)
          else if (parsed.card.kind === 'playlist') out.playlists.push(parsed.card)
        }
      }
      return out
    },

    async suggest(input: string): Promise<string[]> {
      if (!input.trim()) return []
      const res = await api('music/get_search_suggestions', { input })
      return findAll(res, 'searchSuggestionRenderer')
        .map((s) => text(s.suggestion))
        .filter(Boolean)
        .slice(0, 8)
    },

    async home(params?: string): Promise<HomePage> {
      let res = await api('browse', params ? { browseId: 'FEmusic_home', params } : { browseId: 'FEmusic_home' })
      const chips: HomeChip[] = []
      for (const chip of findAll(res, 'chipCloudChipRenderer')) {
        const title = text(chip.text)
        const to = chip.navigationEndpoint?.browseEndpoint
        if (title && to?.browseId === 'FEmusic_home' && typeof to.params === 'string' && !chips.some((c) => c.title === title)) chips.push({ title, params: to.params })
      }
      const shelves = parseShelves(res)
      // YouTube Music's home page arrives a few rows at a time; keep going to the end of it
      // (it runs to four or five instalments), so the lower rows are not cut off.
      for (let page = 0; page < 8; page++) {
        const token = nextToken(res)
        if (!token) break
        res = await more('browse', token)
        shelves.push(...parseShelves(res))
      }
      // the same row can come round twice; keep the first of each
      const seen = new Set<string>()
      return { chips, shelves: shelves.filter((s) => (seen.has(s.title) ? false : (seen.add(s.title), true))) }
    },

    async libraryPlaylists(): Promise<PlaylistSummary[]> {
      const out: PlaylistSummary[] = []
      const seen = new Set<string>()
      const collect = (node: J): void => {
        for (const item of findAll(node, 'musicTwoRowItemRenderer')) {
          const card = parseTwoRow(item)
          if (!card || card.kind !== 'playlist' || seen.has(card.id)) continue
          seen.add(card.id)
          out.push({ id: card.id, title: card.title, subtitle: card.subtitle, thumb: card.thumb })
        }
      }
      let res = await api('browse', { browseId: 'FEmusic_liked_playlists' })
      collect(res)
      for (let page = 0; page < 40; page++) {
        const t = nextToken(res)
        if (!t) break
        res = await more('browse', t)
        collect(res)
      }
      return out
    },

    async playlist(id: string): Promise<PlaylistDetail> {
      const playlistId = stripVL(id)
      const res = await api('browse', { browseId: 'VL' + playlistId })
      const shelf = findFirst(res, 'musicPlaylistShelfRenderer') ?? findFirst(res, 'musicShelfRenderer')
      const tracks: Track[] = []
      const collect = (items: J[]): Token | null => {
        let token: Token | null = null
        for (const item of items ?? []) {
          if (item.musicResponsiveListItemRenderer) {
            const parsed = parseListItem(item.musicResponsiveListItemRenderer)
            if (parsed && 'track' in parsed) tracks.push(parsed.track)
          } else if (item.continuationItemRenderer) {
            const tok = item.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token
            if (tok) token = { token: tok, legacy: false }
          }
        }
        return token
      }
      let token = collect(shelf?.contents)
      const legacyFirst = shelf?.continuations?.[0]?.nextContinuationData?.continuation
      if (!token && legacyFirst) token = { token: legacyFirst, legacy: true }
      for (let page = 0; token && page < 200; page++) {
        const next: J = await more('browse', token)
        const appended = next.onResponseReceivedActions?.[0]?.appendContinuationItemsAction?.continuationItems
        const legacy = next.continuationContents?.musicPlaylistShelfContinuation
        token = collect(appended ?? legacy?.contents ?? [])
        const legacyNext = legacy?.continuations?.[0]?.nextContinuationData?.continuation
        if (!token && legacyNext) token = { token: legacyNext, legacy: true }
      }

      const editableHeader = findFirst(res, 'musicEditablePlaylistDetailHeaderRenderer')
      const header = findFirst(res, 'musicResponsiveHeaderRenderer') ?? findFirst(res, 'musicDetailHeaderRenderer') ?? {}
      return {
        // Empty for a just-created playlist YouTube hasn't populated yet; the caller keeps the
        // name it already knows instead of overwriting it with a placeholder.
        id: playlistId,
        title: text(header.title) || '',
        subtitle: text(header.subtitle) || undefined,
        info: text(header.secondSubtitle) || undefined,
        author: text(header.straplineTextOne) || text(header.facepile?.avatarStackViewModel?.text) || undefined,
        description: text(header.description?.musicDescriptionShelfRenderer?.description) || undefined,
        thumb: thumbOf(header.thumbnail),
        editable: !!editableHeader,
        privacy: editableHeader?.editHeader?.musicPlaylistEditHeaderRenderer?.privacy,
        tracks,
        fetchedAt: Date.now(),
        found: tracks.length > 0 || !!text(header.title)
      }
    },

    async album(id: string): Promise<AlbumDetail> {
      const res = await api('browse', { browseId: id })
      const header = findFirst(res, 'musicResponsiveHeaderRenderer') ?? findFirst(res, 'musicDetailHeaderRenderer') ?? {}
      const shelf = findFirst(res, 'musicShelfRenderer')
      const title = text(header.title)
      const thumb = thumbOf(header.thumbnail)
      const artists = readMeta([header.straplineTextOne?.runs ?? []]).artists
      const subtitleParts = segments(header.subtitle?.runs ?? []).map((seg) => seg.map((r) => r.text ?? '').join('').trim())
      const tracks: Track[] = []
      for (const item of shelf?.contents ?? []) {
        const parsed = parseListItem(item.musicResponsiveListItemRenderer)
        if (!parsed || !('track' in parsed)) continue
        const t = parsed.track
        t.album = { name: title, id }
        if (!t.thumb && thumb) t.thumb = thumb
        if (t.artists.length === 0) t.artists = artists
        // Album rows link to the music video when one exists; they are still album audio.
        delete t.isVideo
        delete t.setVideoId
        tracks.push(t)
      }
      return {
        id,
        title,
        artists,
        kind: subtitleParts[0],
        year: subtitleParts.find((p) => /^\d{4}$/.test(p)),
        info: text(header.secondSubtitle) || undefined,
        thumb,
        description: text(header.description?.musicDescriptionShelfRenderer?.description) || undefined,
        playlistId: findFirst(shelf, 'playlistId'),
        tracks
      }
    },

    async artist(id: string): Promise<ArtistDetail> {
      const res = await api('browse', { browseId: id })
      const header = res.header?.musicImmersiveHeaderRenderer ?? res.header?.musicVisualHeaderRenderer ?? res.header?.musicHeaderRenderer ?? {}
      const shelf = findFirst(res.contents, 'musicShelfRenderer')
      const topSongs: Track[] = []
      for (const item of shelf?.contents ?? []) {
        const parsed = parseListItem(item.musicResponsiveListItemRenderer)
        if (parsed && 'track' in parsed) topSongs.push(parsed.track)
      }
      const allSongs: string | undefined =
        shelf?.bottomEndpoint?.browseEndpoint?.browseId ?? shelf?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId
      return {
        id,
        name: text(header.title),
        thumb: thumbOf(header.thumbnail ?? header.foregroundThumbnail),
        description: text(header.description) || undefined,
        audience: text(header.monthlyListenerCount) || undefined,
        topSongs,
        songsPlaylistId: allSongs ? stripVL(allSongs) : undefined,
        shelves: parseShelves(res.contents)
      }
    },

    async radio(videoId: string): Promise<Track[]> {
      return (await watchQueue(videoId)).filter((t) => t.videoId !== videoId)
    },

    /** Details of a single song from its id (used when opening a shared link). */
    async track(videoId: string): Promise<Track | null> {
      const queue = await watchQueue(videoId)
      return queue.find((t) => t.videoId === videoId) ?? queue[0] ?? null
    },

    /** YouTube Music's history page, section by section. It lists each song once, under a
     *  heading that says roughly when it was last played. Signed-in accounts only. */
    async history(): Promise<{ heading: string; tracks: Track[] }[]> {
      const out: { heading: string; tracks: Track[] }[] = []
      const collect = (node: J): void => {
        for (const shelf of findAll(node, 'musicShelfRenderer')) {
          const heading = text(shelf.title) || ''
          const tracks: Track[] = []
          for (const item of shelf.contents ?? []) {
            const parsed = parseListItem(item.musicResponsiveListItemRenderer)
            if (parsed && 'track' in parsed) {
              const { setVideoId: _entry, ...track } = parsed.track
              tracks.push(track)
            }
          }
          if (tracks.length === 0) continue
          const last = out[out.length - 1]
          // a later instalment can carry on the section the previous one ended in
          if (last && (heading === '' || heading === last.heading)) last.tracks.push(...tracks)
          else out.push({ heading, tracks })
        }
      }
      let res = await api('browse', { browseId: 'FEmusic_history' })
      collect(res)
      for (let page = 0; page < 60; page++) {
        const token = nextToken(res)
        if (!token) break
        res = await more('browse', token)
        collect(res)
      }
      return out
    },

    /** Whether YouTube Music files this video as an audio track (the "Artist - Topic" uploads
     *  behind its songs) rather than a music video or an ordinary YouTube video. Used to
     *  decide whether a plain youtube.com link is a song that belongs in this app. */
    async isSong(videoId: string): Promise<boolean> {
      const res = await api('next', { videoId, playlistId: 'RDAMVM' + videoId, isAudioOnly: true, enablePersistentPlaylistPanel: true })
      for (const v of findAll(res, 'playlistPanelVideoRenderer')) {
        if (v?.videoId === videoId) return findFirst(v.navigationEndpoint, 'musicVideoType') === AUDIO_TRACK
      }
      return false
    },

    /** Thumbs down. YouTube stops recommending the song and drops any like; removing the
     *  rating again is the same call that removes a like. */
    async dislike(videoId: string): Promise<void> {
      await api('like/dislike', { target: { videoId } })
    },

    async like(videoId: string, liked: boolean): Promise<void> {
      await api(liked ? 'like/like' : 'like/removelike', { target: { videoId } })
    },

    /** Remove a saved playlist, album or mix from the library (the "Remove from library"
     *  action): clears the library "like" that keeps it saved on the account. */
    async removeFromLibrary(playlistId: string): Promise<void> {
      await api('like/removelike', { target: { playlistId: stripVL(playlistId) } })
    },

    async playlistAdd(id: string, videoIds: string[]): Promise<AddResult[]> {
      const added: AddResult[] = []
      for (const part of chunks(videoIds, 50)) {
        const res = await edit(
          id,
          part.map((videoId) => ({ action: 'ACTION_ADD_VIDEO', addedVideoId: videoId, dedupeOption: 'DEDUPE_OPTION_SKIP' }))
        )
        const results: J[] = (res.playlistEditResults ?? []).map((r: J) => r.playlistEditVideoAddedResultData).filter(Boolean)
        part.forEach((videoId, i) => {
          const match = results[i]?.videoId === videoId ? results[i] : results.find((r) => r.videoId === videoId)
          added.push({ videoId, setVideoId: match?.setVideoId })
        })
      }
      return added
    },

    async playlistRemove(id: string, items: PlaylistEntryRef[]): Promise<void> {
      for (const part of chunks(items, 50)) {
        await edit(
          id,
          part.map((item) => ({ action: 'ACTION_REMOVE_VIDEO', setVideoId: item.setVideoId, removedVideoId: item.videoId }))
        )
      }
    },

    async playlistMove(id: string, moves: PlaylistMove[]): Promise<void> {
      const toAction = (m: PlaylistMove): J => {
        const action: J = { action: 'ACTION_MOVE_VIDEO_BEFORE', setVideoId: m.setVideoId }
        if (m.before) action.movedSetVideoIdSuccessor = m.before
        return action
      }
      for (const part of chunks(moves, 20)) {
        try {
          await edit(id, part.map(toAction))
        } catch (err) {
          // Batched moves are order-sensitive; if YouTube refuses the batch, replay one by one.
          if (part.length === 1) throw err
          for (const move of part) await edit(id, [toAction(move)])
        }
      }
    },

    async playlistCreate(title: string, description: string, privacy: Privacy, videoIds: string[]): Promise<string> {
      const first = videoIds.slice(0, 50)
      const res = await api('playlist/create', { title, description, privacyStatus: privacyValue(privacy), videoIds: first })
      const playlistId: string | undefined = res.playlistId
      if (!playlistId) throw new Error('YouTube did not create the playlist')
      const rest = videoIds.slice(50)
      if (rest.length > 0) await this.playlistAdd(playlistId, rest)
      return playlistId
    },

    async playlistDelete(id: string): Promise<void> {
      await api('playlist/delete', { playlistId: stripVL(id) })
    },

    async playlistEdit(id: string, patch: { title?: string; description?: string; privacy?: Privacy }): Promise<void> {
      const actions: J[] = []
      if (patch.title !== undefined) actions.push({ action: 'ACTION_SET_PLAYLIST_NAME', playlistName: patch.title })
      if (patch.description !== undefined) actions.push({ action: 'ACTION_SET_PLAYLIST_DESCRIPTION', playlistDescription: patch.description })
      if (patch.privacy !== undefined) actions.push({ action: 'ACTION_SET_PLAYLIST_PRIVACY', playlistPrivacy: privacyValue(patch.privacy) })
      if (actions.length > 0) await edit(id, actions)
    }
  }
}
