// Two hidden YouTube Music players, so one song can fade into the next.
//
// YouTube's player plays one thing at a time, so a crossfade needs a second player: the next
// song is cued there shortly before the current one ends, started silently, and the two
// volumes are slid across each other. Then the players swap roles. The first player is also
// the page the app uses for data and sign-in; the second is created only when blending is
// first used, and does nothing but play.
//
// Only one player is "live" at a time: its events are the ones the interface hears. The other
// is either idle, or fading out.

import type { BrowserWindow, WebContents } from 'electron'
import { PlayerHost } from './player'
import type { AppEvent, NowPlayingMeta } from '../shared/types'

interface Blend {
  from: PlayerHost
  to: PlayerHost
  seconds: number
  timer: NodeJS.Timeout | null
}

export class Decks {
  /** the page used for data requests and sign-in; also the player until the first blend */
  readonly main: PlayerHost
  private second: PlayerHost | null = null
  private live: PlayerHost
  private blend: Blend | null = null
  private cued: string | null = null
  private settings = { volume: 80, muted: false, rate: 1, level: false }

  constructor(
    private readonly win: BrowserWindow,
    private readonly send: (event: AppEvent) => void,
    private readonly options: { muted: boolean }
  ) {
    this.main = new PlayerHost(win, send, options)
    this.live = this.main
  }

  /** Which player a page event came from, or null if it is not one of ours. */
  deckOf(sender: WebContents): PlayerHost | null {
    if (sender === this.main.view.webContents) return this.main
    if (this.second && sender === this.second.view.webContents) return this.second
    return null
  }

  isLive(deck: PlayerHost): boolean {
    return deck === this.live
  }

  private other(): PlayerHost {
    if (!this.second) {
      // The second player keeps its page events to itself; it only needs its settings applied
      // whenever its page (re)loads.
      this.second = new PlayerHost(
        this.win,
        (event) => {
          if (event.type === 'page' && event.ready) void this.applySettings(this.second as PlayerHost)
        },
        this.options
      )
    }
    return this.live === this.main ? this.second : this.main
  }

  private async applySettings(deck: PlayerHost): Promise<void> {
    const s = this.settings
    await deck.volume(s.volume).catch(() => undefined)
    await deck.mute(s.muted).catch(() => undefined)
    await deck.rate(s.rate).catch(() => undefined)
    await deck.level(s.level).catch(() => undefined)
  }

  private both(fn: (deck: PlayerHost) => Promise<void>): Promise<void> {
    const jobs = [fn(this.main)]
    if (this.second) jobs.push(fn(this.second).catch(() => undefined))
    return Promise.all(jobs).then(() => undefined)
  }

  // ---- ordinary playback: always the live player ----

  /** A plain start (a click, skip or jump): no blending, and any blend under way is dropped. */
  async load(videoId: string, start: number, autoplay: boolean, meta: NowPlayingMeta | null): Promise<void> {
    this.settle()
    this.cued = null
    await this.live.fade(1).catch(() => undefined)
    await this.live.load(videoId, start, autoplay, meta)
  }
  play(): Promise<void> {
    return this.live.play()
  }
  async pause(): Promise<void> {
    this.settle() // pausing mid-blend lands on the new song
    await this.live.pause()
  }
  seek(seconds: number): Promise<void> {
    return this.live.seek(seconds)
  }
  setRemoteSilenced(silenced: boolean): void {
    this.live.setExternalMute(silenced)
    this.other().setExternalMute(silenced)
  }

  async stop(): Promise<void> {
    this.settle()
    this.cued = null
    await Promise.allSettled([this.live.stop(), this.other().stop()])
  }
  spectrum(on: boolean): Promise<void> {
    return this.live.spectrum(on)
  }

  // ---- settings: every player ----

  volume(value: number): Promise<void> {
    this.settings.volume = value
    return this.both((d) => d.volume(value))
  }
  mute(muted: boolean): Promise<void> {
    this.settings.muted = muted
    return this.both((d) => d.mute(muted))
  }
  rate(value: number): Promise<void> {
    this.settings.rate = value
    return this.both((d) => d.rate(value))
  }
  level(on: boolean): Promise<void> {
    this.settings.level = on
    return this.both((d) => d.level(on))
  }

  // ---- blending ----

  /** Gets the next song ready on the idle player, silently and paused. */
  async cue(videoId: string, meta: NowPlayingMeta | null): Promise<void> {
    if (this.blend) return
    const deck = this.other()
    this.cued = videoId
    await deck.fade(0)
    await deck.load(videoId, 0, false, meta)
  }

  /** Starts the next song on the idle player and makes it the live one. Its sound comes up
   *  (and the old one's goes down) once it is actually playing: see `playing`. */
  async cross(videoId: string, meta: NowPlayingMeta | null, seconds: number): Promise<void> {
    this.settle()
    const from = this.live
    const to = this.other()
    const ready = this.cued === videoId
    this.cued = null
    this.blend = { from, to, seconds: Math.max(0, Math.min(15, seconds)), timer: null }
    this.live = to
    await to.fade(0)
    if (ready) await to.play()
    else await to.load(videoId, 0, true, meta)
    // Until the new song sounds, the old one plays on. Don't leave it at that for long.
    const blend = this.blend
    setTimeout(() => {
      if (blend && this.blend === blend && !blend.timer) void to.load(videoId, 0, true, meta).catch(() => undefined)
    }, 4000)
  }

  /** The live player reports that its song (not an advert) is sounding. */
  playing(deck: PlayerHost): void {
    const b = this.blend
    if (!b || deck !== b.to || b.timer) return
    const length = Math.max(150, b.seconds * 1000)
    const began = Date.now()
    b.timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - began) / length)
      // equal-power curves, so the pair never dips in loudness half way
      void b.to.fade(Math.sin((t * Math.PI) / 2)).catch(() => undefined)
      void b.from.fade(Math.cos((t * Math.PI) / 2)).catch(() => undefined)
      if (t >= 1) this.settle()
    }, 50)
  }

  /** The player that is fading out reached the end of its song. */
  ended(deck: PlayerHost): void {
    if (this.blend && deck === this.blend.from) this.settle()
  }

  /** Ends any blend at once: the new song at full, the old one stopped. */
  private settle(): void {
    const b = this.blend
    if (!b) return
    this.blend = null
    if (b.timer) clearInterval(b.timer)
    void b.to.fade(1).catch(() => undefined)
    void b.from.stop().catch(() => undefined)
  }
}
