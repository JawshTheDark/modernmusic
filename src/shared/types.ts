// Types shared by the main process, the preload scripts and the renderer.

export interface ArtistRef {
  name: string
  id?: string
}

export interface AlbumRef {
  name: string
  id?: string
}

export interface Track {
  videoId: string
  title: string
  artists: ArtistRef[]
  album?: AlbumRef
  /** seconds */
  duration?: number
  thumb?: string
  explicit?: boolean
  /** true for music videos / uploads rather than album audio */
  isVideo?: boolean
  /** identifies one entry inside a playlist (a playlist can hold the same video twice) */
  setVideoId?: string
  unavailable?: boolean
}

export type CardKind = 'album' | 'playlist' | 'artist' | 'track'

export interface Card {
  kind: CardKind
  id: string
  title: string
  subtitle?: string
  thumb?: string
  track?: Track
}

export interface Shelf {
  title: string
  items: Card[]
}

export interface PlaylistSummary {
  id: string
  title: string
  subtitle?: string
  thumb?: string
}

export type Privacy = 'PRIVATE' | 'UNLISTED' | 'PUBLIC'

export interface PlaylistDetail extends PlaylistSummary {
  description?: string
  author?: string
  info?: string
  editable: boolean
  privacy?: string
  tracks: Track[]
  fetchedAt: number
}

export interface AlbumDetail {
  id: string
  title: string
  artists: ArtistRef[]
  year?: string
  kind?: string
  info?: string
  thumb?: string
  description?: string
  playlistId?: string
  tracks: Track[]
}

export interface ArtistDetail {
  id: string
  name: string
  thumb?: string
  description?: string
  audience?: string
  topSongs: Track[]
  songsPlaylistId?: string
  shelves: Shelf[]
}

export interface SearchResults {
  top?: Card
  tracks: Track[]
  videos: Track[]
  albums: Card[]
  artists: Card[]
  playlists: Card[]
}

export type SearchFilter = 'songs' | 'videos' | 'albums' | 'artists' | 'playlists'

export interface Account {
  signedIn: boolean
  premium: boolean
  name?: string
  handle?: string
  photo?: string
}

export interface AddResult {
  videoId: string
  setVideoId?: string
}

export interface PlaylistEntryRef {
  videoId: string
  setVideoId: string
}

export interface PlaylistMove {
  setVideoId: string
  /** setVideoId of the entry this one should sit directly before; omit to move to the end */
  before?: string
}

/** The YouTube Music operations the renderer can call. */
export interface YtApi {
  account(): Promise<Account>
  search(query: string, filter?: SearchFilter): Promise<SearchResults>
  suggest(input: string): Promise<string[]>
  home(): Promise<Shelf[]>
  libraryPlaylists(): Promise<PlaylistSummary[]>
  playlist(id: string): Promise<PlaylistDetail>
  album(id: string): Promise<AlbumDetail>
  artist(id: string): Promise<ArtistDetail>
  radio(videoId: string): Promise<Track[]>
  track(videoId: string): Promise<Track | null>
  like(videoId: string, liked: boolean): Promise<void>
  playlistAdd(id: string, videoIds: string[]): Promise<AddResult[]>
  playlistRemove(id: string, items: PlaylistEntryRef[]): Promise<void>
  playlistMove(id: string, moves: PlaylistMove[]): Promise<void>
  playlistCreate(title: string, description: string, privacy: Privacy, videoIds: string[]): Promise<string>
  playlistDelete(id: string): Promise<void>
  playlistEdit(id: string, patch: { title?: string; description?: string; privacy?: Privacy }): Promise<void>
  removeFromLibrary(playlistId: string): Promise<void>
}

export interface NowPlayingMeta {
  title: string
  artist: string
  album?: string
  artwork?: string
}

/** Events the main process pushes to the renderer. */
export type AppEvent =
  | { type: 'page'; ready: boolean; loggedIn: boolean }
  | { type: 'state'; state: number; videoId?: string; time: number; duration: number }
  | { type: 'tick'; state: number; time: number; duration: number; loaded: number; ad: boolean; videoId?: string }
  | { type: 'ended'; videoId?: string }
  | { type: 'error'; code: number; videoId?: string }
  | { type: 'media'; action: 'next' | 'prev' | 'playpause' }
  | { type: 'audio'; bins: number[] | null; wave?: number[] | null }
  | { type: 'web'; visible: boolean }
  | { type: 'linked' }

export interface AppInfo {
  guest: boolean
  version: string
}

/** A cookie handed over by the companion browser extension. */
export interface LinkCookie {
  name: string
  value: string
  domain: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  hostOnly?: boolean
  session?: boolean
  expirationDate?: number
  sameSite?: string
}

export interface LinkInfo {
  /** pairing code the user types into the extension */
  code: string
  /** loopback port the extension connects to */
  port: number
  /** the extension has handed over a session at least once this run */
  linked: boolean
  /** the hidden page is currently signed in */
  signedIn: boolean
}

// ---------- Spotify (the user's own developer app) ----------

export interface SpTrack {
  /** empty for local files, which Spotify lists without an id */
  id: string
  uri: string
  name: string
  artists: string[]
  album?: string
  durationMs?: number
  /** link back to the track on Spotify */
  url: string
}

export interface SpPlaylist {
  id: string
  name: string
  count: number
  owner?: string
  /** Spotify only lets an app read the songs of playlists the user owns or collaborates on */
  mine: boolean
  url: string
}

export interface SpotifyStatus {
  clientId: string | null
  connected: boolean
  /** display name of the connected account */
  user: string | null
  /** the redirect URI to register in the Spotify developer dashboard */
  redirectUri: string
}

/** Spotify operations, all performed in the main process; tokens never reach the renderer. */
export interface SpotifyApi {
  status(): Promise<SpotifyStatus>
  setClientId(clientId: string): Promise<SpotifyStatus>
  connect(): Promise<SpotifyStatus>
  disconnect(): Promise<SpotifyStatus>
  searchTracks(query: string): Promise<SpTrack[]>
  myPlaylists(): Promise<SpPlaylist[]>
  likedCount(): Promise<number>
  playlistTracks(playlistId: string): Promise<SpTrack[]>
  likedTracks(): Promise<SpTrack[]>
  createPlaylist(name: string, description: string): Promise<{ id: string; url: string }>
  addToPlaylist(playlistId: string, uris: string[]): Promise<void>
}

/** What a shared music link (Spotify, Apple Music, …) says about itself in its page preview. */
export interface SharedLinkInfo {
  host: string
  /** path and query of the final page */
  path: string
  title?: string
  description?: string
  /** OpenGraph type, e.g. "music.song" or "music.album" */
  type?: string
}

export type StoreName = 'meta' | 'library' | 'session' | 'link'

/** What the preload script exposes on `window.api`. */
export interface Bridge {
  yt(method: string, ...args: unknown[]): Promise<unknown>
  player(command: string, ...args: unknown[]): Promise<unknown>
  auth(command: string, ...args: unknown[]): Promise<unknown>
  link(command: string, ...args: unknown[]): Promise<unknown>
  viz(command: 'start' | 'stop'): Promise<void>
  shareLookup(url: string): Promise<SharedLinkInfo>
  spotify(method: string, ...args: unknown[]): Promise<unknown>
  backup(command: 'export' | 'import', data?: unknown): Promise<unknown>
  readStore(name: StoreName): Promise<unknown>
  writeStore(name: StoreName, data: unknown): Promise<void>
  info(): Promise<AppInfo>
  openExternal(url: string): Promise<void>
  onEvent(listener: (event: AppEvent) => void): () => void
}
