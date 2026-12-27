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
  /** the small line YouTube Music prints above some titles ("NEW ALBUM", "SIMILAR TO", your name) */
  strapline?: string
  /** the picture beside the heading (an artist, or your account) */
  thumb?: string
}

/** One of the mood buttons across the top of the home page ("Relax", "Workout", …). */
export interface HomeChip {
  title: string
  params: string
}

export interface HomePage {
  chips: HomeChip[]
  shelves: Shelf[]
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
  /** false when YouTube answered without a playlist in it (no name, no songs): a playlist it
   *  will not show, or one it has not finished creating. That is not the same as empty. */
  found?: boolean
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
  /** the home page; `params` picks one of its moods */
  home(params?: string): Promise<HomePage>
  libraryPlaylists(): Promise<PlaylistSummary[]>
  playlist(id: string): Promise<PlaylistDetail>
  album(id: string): Promise<AlbumDetail>
  artist(id: string): Promise<ArtistDetail>
  radio(videoId: string): Promise<Track[]>
  track(videoId: string): Promise<Track | null>
  /** YouTube Music's own history page: its headings ("Today", "Last week", a month…) with the songs under each */
  history(): Promise<{ heading: string; tracks: Track[] }[]>
  /** true when YouTube Music files this video as an audio track rather than a video */
  isSong(videoId: string): Promise<boolean>
  like(videoId: string, liked: boolean): Promise<void>
  /** thumbs down: tells YouTube not to recommend it (undone with `like(id, false)`) */
  dislike(videoId: string): Promise<void>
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
  | { type: 'media'; action: 'next' | 'prev' | 'playpause' | 'play' | 'pause' }
  | { type: 'audio'; bins: number[] | null; wave?: number[] | null }
  | { type: 'web'; visible: boolean }
  | { type: 'linked' }
  /** a link arrived from outside the app; collect it with `takeLink` */
  | { type: 'open-link' }
  /** something pressed in the mini player, for the main window to carry out */
  | { type: 'do'; action: MiniAction; value?: number }
  /** what is playing, for the mini player to show */
  | { type: 'now'; now: NowPlaying | null }
  | { type: 'mini'; open: boolean }
  | { type: 'discord'; state: DiscordState }
  | { type: 'update'; progress: UpdateProgress }
  | { type: 'together'; event: TogetherEvent }
  /** something the main process needs to tell the user */
  | { type: 'notice'; text: string }
  | { type: 'remote-info'; info: RemoteInfo }
  | { type: 'remote-command'; deviceId: string; deviceName: string; command: RemoteCommand }
  | { type: 'remote-target'; target: 'desktop' | string; deviceName?: string; handoff?: boolean }
  | { type: 'remote-playback'; deviceId: string; state: RemotePlaybackSnapshot }
  | { type: 'remote-sync-prompt'; deviceId: string; deviceName: string }
  | { type: 'peer-state'; state: RemoteClientState }
  | { type: 'peer-target'; activeTarget: 'desktop' | string; handoff: RemotePlaybackSnapshot | null }
  | { type: 'remote-meta-action'; action: RemoteMetaAction }
  | { type: 'remote-error'; error: string }

/** What is playing right now, as the interface tells the main process (for the mini player,
 *  Discord, notifications, scrobbling and the taskbar buttons). */
export interface NowPlaying {
  videoId: string
  title: string
  /** everyone credited, joined */
  artist: string
  artists: string[]
  album?: string
  thumb?: string
  /** seconds */
  duration: number
  time: number
  status: 'playing' | 'paused' | 'loading'
  rate: number
  ad: boolean
  liked: boolean
  volume: number
  muted: boolean
  target?: string
}

export type MiniAction = 'toggle' | 'next' | 'prev' | 'seek' | 'volume' | 'mute' | 'like' | 'target'

/** Settings the main process acts on. */
export interface Prefs {
  discord: boolean
  /** the user's own Discord application, when the app ships without one */
  discordAppId: string
  notify: boolean
  skipNonMusic: boolean
  startWithSystem: boolean
  /** false in a development run, which must not register itself */
  canStartWithSystem: boolean
  /** what friends see in a shared room */
  togetherName: string
  /** what rooms are opened on: empty for the app's own relay, 'local' for this computer, or
   *  the address of another relay */
  relay: string
  /** whether guests may pause, skip and seek for everyone */
  guestsControl: boolean
  /** experimental library-wide Song List view ignoring playlist boundaries */
  experimentalSongs: boolean
}

export type DiscordState = 'off' | 'needs-id' | 'bad-id' | 'no-discord' | 'connected'

/** Who is connected to each service (null when nobody is), and how many listens are unsent. */
export interface ScrobbleStatus {
  lastfm: string | null
  listenbrainz: string | null
  waiting: number
}

/** A stretch of a video that isn't music, in seconds. */
export interface SkipPart {
  from: number
  to: number
}

export interface UpdateProgress {
  percent: number
  /** downloaded and checked: it only needs a restart */
  ready: boolean
}

export interface TogetherRoom {
  invite: string
  /** this copy's id in the room */
  me: string
  /** the room is on this computer, so only people on the same network can reach it */
  local: boolean
}

export type TogetherEvent =
  | { kind: 'message'; who: string; message: unknown }
  | { kind: 'left'; who: string }
  /** the connection dropped and is being retried / came back / was given up on */
  | { kind: 'away' }
  | { kind: 'back' }
  | { kind: 'lost' }

/** Lyrics for one song. `synced` is in LRC form ("[01:23.45] line"); either may be missing. */
export interface Lyrics {
  synced?: string
  plain?: string
  /** true when the song is marked as having no words */
  instrumental?: boolean
}

/** Plays read from a Google Takeout history file. */
export interface TakeoutImport {
  plays: { videoId: string; title: string; artist: string; time: number }[]
  /** entries that were not YouTube Music songs */
  skipped: number
}

/** What a look at the project's GitHub releases found. */
export interface UpdateInfo {
  current: string
  latest: string
  newer: boolean
  /** the release's page, where the installers are */
  url: string
  /** this copy can download and install it by itself */
  canInstall: boolean
}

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
  /** the folder to pick for "Load unpacked" in the browser */
  extensionPath: string
  /** the .xpi to pick for "Load Temporary Add-on" in Firefox */
  firefoxPath: string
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

export type StoreName = 'meta' | 'library' | 'session' | 'link' | 'plays' | 'remote' | 'peers'

// ---------- Phone App & Two-Way Remote Control ----------

export type RemoteStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering'
export type RemoteRepeat = 'off' | 'all' | 'one'

export interface RemoteQueueItem {
  uid: string
  track: Track
  auto?: boolean
}

export interface RemotePlaybackSnapshot {
  status: RemoteStatus
  queue: RemoteQueueItem[]
  index: number
  time: number
  duration: number
  loaded: number
  volume: number
  muted: boolean
  shuffle: boolean
  repeat: RemoteRepeat
  autoplay: boolean
  rate: number
  ad: boolean
  sleepUntil: number | null
  sleepTrackEnd: boolean
  updatedAt: number
}

export type RemoteRole = 'owner' | 'guest'

export interface RemoteDevice {
  id: string
  name: string
  platform: 'android' | 'desktop' | 'unknown'
  role?: RemoteRole
  connected: boolean
  pairedAt: number
  lastSeen: number
  playback?: RemotePlaybackSnapshot
}

export interface DiscoveredHost {
  serviceName: string
  serverId?: string
  displayName: string
  host: string
  port: number
}

export interface PairedHost {
  serverId: string
  serverName: string
  hosts: string[]
  port: number
  token: string
  lastConnectedAt: number
  macs?: string[]
  role?: RemoteRole
}

export type RemotePeerStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'

export interface RemoteClientState {
  deviceId: string
  deviceName: string
  discovered: DiscoveredHost[]
  saved: PairedHost[]
  connectedServerId: string | null
  connectedServerName: string | null
  status: RemotePeerStatus
  controlMode: 'local' | 'remote'
  hostPlayback: RemotePlaybackSnapshot | null
  hostLibrary: RemoteLibrarySnapshot | null
  hostMeta: RemoteMetaSnapshot | null
  hostActiveTarget: 'desktop' | string
  hostRole?: RemoteRole
  error: string | null
}

export interface RemoteInfo {
  enabled: boolean
  port: number
  serverId: string
  serverName: string
  addresses: string[]
  macs?: string[]
  code: string
  qrPayload: string
  guestEnabled?: boolean
  guestCode?: string
  guestQrPayload?: string
  devices: RemoteDevice[]
  activeTarget: 'desktop' | string
  allowSessionSync: boolean
}

export type RemoteCommand =
  | { type: 'toggle' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'seek'; time: number }
  | { type: 'volume'; volume: number }
  | { type: 'mute'; muted?: boolean }
  | { type: 'shuffle' }
  | { type: 'repeat' }
  | { type: 'autoplay' }
  | { type: 'rate'; rate: number }
  | { type: 'sleep'; spec: number | 'track' | null }
  | { type: 'jump'; uid?: string; index?: number }
  | { type: 'playTracks'; tracks: Track[]; startIndex?: number; shuffle?: boolean }
  | { type: 'playNext'; tracks: Track[] }
  | { type: 'addToQueue'; tracks: Track[] }
  | { type: 'playNow'; tracks: Track[] }
  | { type: 'removeFromQueue'; uids: string[] }
  | { type: 'moveInQueue'; uids: string[]; beforeUid: string | null }
  | { type: 'clearUpcoming' }
  | { type: 'clearQueue' }
  | { type: 'startMix'; seeds: Track[]; append?: boolean }
  | { type: 'playCard'; card: Card; mode: 'play' | 'shuffle' | 'next' | 'queue' }
  | { type: 'setLiked'; track: Track; liked: boolean }
  | { type: 'setDisliked'; track: Track; disliked: boolean }
  | { type: 'loadSnapshot'; snapshot: RemotePlaybackSnapshot; autoplay?: boolean }

export interface RemoteLibrarySnapshot {
  account: Account | null
  playlists: PlaylistSummary[]
  details: Record<string, PlaylistDetail>
  liked: string[]
  disliked: string[]
}

export interface RemoteMetaSnapshot {
  folders: Array<{ id: string; name: string; open: boolean }>
  placement: Record<string, string>
  tags: Array<{ id: string; name: string; color: string }>
  trackTags: Record<string, string[]>
  smart: Array<{
    id: string
    name: string
    match: 'all' | 'any'
    rules: Array<{ id: string; field: string; op: string; value: string }>
    sort: string
    desc: boolean
    limit: number
    linkedId?: string
  }>
  stats: Record<string, { plays: number; last: number }>
  known: Record<string, Track>
  hidden: string[]
  genres?: Record<string, string>
}

export type RemoteMetaAction =
  | { type: 'recordPlay'; track: Track; at?: number }
  | { type: 'remember'; tracks: Track[] }
  | { type: 'setFolder'; folder: { id: string; name: string; open: boolean } }
  | { type: 'deleteFolder'; id: string }
  | { type: 'place'; key: string; folderId: string | null }
  | { type: 'addTag'; tag: { id: string; name: string; color: string } }
  | { type: 'updateTag'; id: string; patch: { name?: string; color?: string } }
  | { type: 'deleteTag'; id: string }
  | { type: 'setTag'; tracks: Track[]; tagId: string; on: boolean }
  | { type: 'saveSmart'; playlist: RemoteMetaSnapshot['smart'][number] }
  | { type: 'deleteSmart'; id: string }
  | { type: 'setHidden'; id: string; hidden: boolean }
  | { type: 'setGenre'; tracks: Track[]; genre: string | null }
  | { type: 'mergeGenres'; patch: Record<string, string> }

/** What the preload script exposes on `window.api`. */
export interface Bridge {
  /** the operating system the app is running on ('win32', 'linux', …) */
  platform: string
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
  /** looks the song's lyrics up on LRCLIB (an open lyrics database) by title, artist, album and length */
  lyrics(song: { title: string; artist: string; album?: string; duration?: number }): Promise<Lyrics | null>
  /** looks up a song's primary genre via public catalog metadata */
  genre(song: { title: string; artist: string }): Promise<string | null>
  /** lets the user pick a Takeout watch-history.json and reads the YouTube Music plays out of it; null if they cancel */
  takeout(): Promise<TakeoutImport | null>
  /** asks GitHub for the latest release and compares it with this copy */
  checkUpdate(): Promise<UpdateInfo>
  /** downloads the newest version (progress arrives as `update` events) */
  downloadUpdate(): Promise<void>
  /** restarts into the version that was downloaded */
  installUpdate(): Promise<void>
  /** whether closing the app also puts a downloaded update in place */
  updatesOnQuit(): Promise<boolean>
  prefs(): Promise<Prefs>
  setPrefs(patch: Partial<Prefs>): Promise<Prefs>
  discordState(): Promise<{ state: DiscordState; needsOwnId: boolean }>
  scrobble(command: 'status' | 'lastfmStart' | 'lastfmFinish' | 'listenbrainz' | 'disconnect', ...args: string[]): Promise<ScrobbleStatus>
  /** the stretches of this video that aren't music, from SponsorBlock */
  skipParts(videoId: string): Promise<SkipPart[]>
  nowPlaying(now: NowPlaying | null): void
  mini(command: 'open' | 'close' | 'expand' | 'ready'): Promise<void>
  miniDo(action: MiniAction, value?: number): void
  together: {
    host(relay: string): Promise<TogetherRoom>
    join(invite: string): Promise<TogetherRoom>
    leave(): Promise<void>
    send(message: unknown): Promise<void>
  }
  remote: {
    info(): Promise<RemoteInfo>
    setEnabled(enabled: boolean): Promise<RemoteInfo>
    newCode(): Promise<RemoteInfo>
    setGuestEnabled(enabled: boolean): Promise<RemoteInfo>
    newGuestCode(): Promise<RemoteInfo>
    setAllowSessionSync(allow: boolean): Promise<RemoteInfo>
    unpair(deviceId: string): Promise<RemoteInfo>
    selectTarget(target: 'desktop' | string, handoffSnapshot?: RemotePlaybackSnapshot): Promise<RemoteInfo>
    sendCommand(deviceId: string, command: RemoteCommand): Promise<void>
    pushState(state: RemotePlaybackSnapshot): void
    pushLibrary(snapshot: RemoteLibrarySnapshot): void
    pushMeta(snapshot: RemoteMetaSnapshot): void
    respondSessionSync(deviceId: string, allow: boolean): Promise<void>
    peerState(): Promise<RemoteClientState>
    peerDiscover(): Promise<DiscoveredHost[]>
    peerPair(input: { hosts: string[]; port: number; code: string; serverId?: string; serverName?: string; macs?: string[] }): Promise<RemoteClientState>
    peerPairUri(uri: string): Promise<RemoteClientState>
    peerConnect(serverId: string): Promise<RemoteClientState>
    peerDisconnect(): Promise<RemoteClientState>
    peerForget(serverId: string): Promise<RemoteClientState>
    peerWake(serverId: string): Promise<number>
    peerControl(mode: 'local' | 'remote', transfer?: boolean, handoffSnapshot?: RemotePlaybackSnapshot): Promise<RemoteClientState>
    peerCommand(command: RemoteCommand): Promise<void>
    peerPushPlayback(snapshot: RemotePlaybackSnapshot): void
    peerMetaAction(action: RemoteMetaAction): void
    peerImportSession(): Promise<number>
  }
  openExternal(url: string): Promise<void>
  /** the link waiting to be opened (from the browser extension, a modernmusic:// link or the
   *  command line), if any; it is handed over once */
  takeLink(): Promise<string | null>
  /** tells the main process whether a link from the browser could be opened right now */
  linksReady(ready: boolean): Promise<void>
  onEvent(listener: (event: AppEvent) => void): () => void
}
