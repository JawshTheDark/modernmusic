// Sends what was listened to to Last.fm and/or ListenBrainz, once the user has connected them.
// A song counts by the rule both services use: longer than 30 seconds, and heard for half its
// length or four minutes. Anything that can't be sent (no connection) waits on disk.
//
// Last.fm gives access through an API account, so the user enters their own key; the sign-in
// itself happens in their browser. ListenBrainz gives each user a token to paste.

import { app, safeStorage, shell } from 'electron'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'
import { devEnv } from './prefs'
import type { NowPlaying, ScrobbleStatus } from '../shared/types'

const lastfmApi = (): string => devEnv('MYM_LASTFM_API') ?? 'https://ws.audioscrobbler.com/2.0/'
const brainzApi = (): string => devEnv('MYM_LISTENBRAINZ_API') ?? 'https://api.listenbrainz.org'
/** how many unsent listens to hold on to */
const KEEP = 1000

type Service = 'lastfm' | 'listenbrainz'
interface Listen {
  videoId: string
  title: string
  /** everyone credited, as YouTube Music prints them */
  artist: string
  /** the first of them, which is what Last.fm files songs under */
  lead: string
  album?: string
  duration: number
  /** when it started, in unix seconds */
  at: number
}
interface Secrets {
  lastfm?: { key: string; secret: string; session: string }
  listenbrainz?: { token: string }
}
interface Saved {
  /** encrypted with the OS keystore, base64 */
  secrets?: string
  lastfmUser?: string
  listenbrainzUser?: string
  waiting: Record<Service, Listen[]>
}

/** The service said no for good: trying again would not help. */
class Refused extends Error {}
/** The sign-in is no longer valid. */
class SignedOut extends Error {}

const file = (): string => join(app.getPath('userData'), 'data', 'scrobble.json')

export class Scrobbler {
  private saved: Saved = { waiting: { lastfm: [], listenbrainz: [] } }
  private secrets: Secrets = {}
  private loading: Promise<void> | null = null
  private sending = false
  private pending: { key: string; secret: string; token: string } | null = null
  private song: { listen: Listen; heard: number; tickAt: number; time: number; counted: boolean } | null = null

  constructor(private readonly failed: (message: string) => void) {}

  load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const read = JSON.parse(await fs.readFile(file(), 'utf8')) as Partial<Saved>
        this.saved = { ...read, waiting: { lastfm: read.waiting?.lastfm ?? [], listenbrainz: read.waiting?.listenbrainz ?? [] } }
        if (read.secrets && safeStorage.isEncryptionAvailable()) this.secrets = JSON.parse(safeStorage.decryptString(Buffer.from(read.secrets, 'base64'))) as Secrets
      } catch {
        /* nothing saved, or it can't be read any more: connect again */
      }
      setInterval(() => void this.flush(), 5 * 60 * 1000).unref()
      void this.flush()
    })()
    return this.loading
  }

  private async persist(): Promise<void> {
    // without a keystore (a bare Linux desktop) sign-ins last until the app closes
    this.saved.secrets = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(JSON.stringify(this.secrets)).toString('base64') : undefined
    await fs.mkdir(dirname(file()), { recursive: true })
    await fs.writeFile(file() + '.tmp', JSON.stringify(this.saved))
    await fs.rename(file() + '.tmp', file())
  }

  async status(): Promise<ScrobbleStatus> {
    await this.load()
    const w = this.saved.waiting
    return {
      lastfm: this.secrets.lastfm ? (this.saved.lastfmUser ?? 'connected') : null,
      listenbrainz: this.secrets.listenbrainz ? (this.saved.listenbrainzUser ?? 'connected') : null,
      waiting: w.lastfm.length + w.listenbrainz.length
    }
  }

  // ---- connecting ----

  private async lastfm(params: Record<string, string>, account: { key: string; secret: string } | undefined = this.secrets.lastfm): Promise<Record<string, unknown>> {
    if (!account) throw new SignedOut('Last.fm is not connected')
    const all: Record<string, string> = { ...params, api_key: account.key }
    const signed =
      Object.keys(all)
        .sort()
        .map((k) => k + all[k])
        .join('') + account.secret
    const res = await fetch(lastfmApi(), {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'ModernMusic' },
      body: new URLSearchParams({ ...all, api_sig: createHash('md5').update(signed, 'utf8').digest('hex'), format: 'json' })
    })
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: number; message?: string }
    const code = body.error
    if (code === 9) throw new SignedOut('Last.fm needs connecting again')
    if (code === 8 || code === 11 || code === 16 || code === 29 || (!code && !res.ok)) throw new Error('Last.fm is not answering right now')
    if (code) throw new Refused(code === 10 ? 'Last.fm does not know that API key' : code === 13 ? 'Last.fm says the shared secret does not belong to that key' : 'Last.fm: ' + String(body.message ?? code))
    return body
  }

  /** First step: opens Last.fm in the browser for the user to allow access. */
  async lastfmStart(key: unknown, secret: unknown): Promise<void> {
    await this.load()
    const k = String(key ?? '').trim()
    const s = String(secret ?? '').trim()
    if (!/^[0-9a-f]{32}$/i.test(k) || !/^[0-9a-f]{32}$/i.test(s)) throw new Error('The API key and the shared secret are each 32 letters and digits')
    const token = (await this.lastfm({ method: 'auth.getToken' }, { key: k, secret: s })).token
    if (typeof token !== 'string') throw new Error('Last.fm gave no sign-in token')
    this.pending = { key: k, secret: s, token }
    if (!devEnv('MYM_LASTFM_API')) await shell.openExternal(`https://www.last.fm/api/auth/?api_key=${k}&token=${encodeURIComponent(token)}`)
  }

  /** Second step, once they have allowed it there. */
  async lastfmFinish(): Promise<ScrobbleStatus> {
    const p = this.pending
    if (!p) throw new Error('Start connecting Last.fm first')
    let got: { name?: string; key?: string } | undefined
    try {
      got = (await this.lastfm({ method: 'auth.getSession', token: p.token }, p)).session as typeof got
    } catch (err) {
      throw err instanceof Refused ? new Error('Last.fm has not been allowed yet. Press “Yes, allow access” on its page first.') : err
    }
    if (!got?.key) throw new Error('Last.fm gave no session')
    this.pending = null
    this.secrets.lastfm = { key: p.key, secret: p.secret, session: got.key }
    this.saved.lastfmUser = got.name
    await this.persist()
    return this.status()
  }

  async listenbrainz(token: unknown): Promise<ScrobbleStatus> {
    await this.load()
    const t = String(token ?? '').trim()
    if (!/^[\w-]{20,80}$/.test(t)) throw new Error('That does not look like a ListenBrainz token')
    const res = await fetch(brainzApi() + '/1/validate-token', { headers: { Authorization: 'Token ' + t }, signal: AbortSignal.timeout(15000) })
    const body = (await res.json().catch(() => ({}))) as { valid?: boolean; user_name?: string }
    if (!body.valid) throw new Error('ListenBrainz does not accept that token')
    this.secrets.listenbrainz = { token: t }
    this.saved.listenbrainzUser = body.user_name
    await this.persist()
    return this.status()
  }

  async disconnect(which: unknown): Promise<ScrobbleStatus> {
    await this.load()
    if (which === 'lastfm' || which === 'listenbrainz') {
      delete this.secrets[which]
      delete this.saved[which === 'lastfm' ? 'lastfmUser' : 'listenbrainzUser']
      this.saved.waiting[which] = []
      await this.persist()
    }
    return this.status()
  }

  // ---- listening ----

  update(n: NowPlaying | null): void {
    if (!this.secrets.lastfm && !this.secrets.listenbrainz) return void (this.song = null)
    const s = this.song
    if (!n || n.ad || n.status !== 'playing') {
      if (s) s.tickAt = 0
      return
    }
    const now = Date.now()
    // the same song again from the top is another listen
    const again = !!s && s.counted && n.time < 5 && s.time > 30
    if (!s || s.listen.videoId !== n.videoId || again) {
      const listen: Listen = { videoId: n.videoId, title: n.title, artist: n.artist, lead: n.artists[0] ?? n.artist, album: n.album, duration: n.duration, at: Math.round(now / 1000) }
      this.song = { listen, heard: 0, tickAt: now, time: n.time, counted: false }
      this.announce(listen)
      return
    }
    // time actually spent listening, so jumping ahead doesn't count as hearing it
    if (s.tickAt > 0) s.heard += Math.min(5, (now - s.tickAt) / 1000) * (n.rate || 1)
    s.tickAt = now
    s.time = n.time
    if (n.duration > 0) s.listen.duration = n.duration
    const length = s.listen.duration
    if (s.counted || length <= 30 || !s.listen.artist || s.heard < Math.min(length / 2, 240)) return
    s.counted = true
    for (const which of ['lastfm', 'listenbrainz'] as const) {
      if (this.secrets[which]) this.saved.waiting[which] = [...this.saved.waiting[which], { ...s.listen }].slice(-KEEP)
    }
    void this.flush()
  }

  private async brainz(kind: 'single' | 'import' | 'playing_now', listens: Listen[]): Promise<void> {
    const payload = listens.map((l) => ({
      ...(kind === 'playing_now' ? {} : { listened_at: l.at }),
      track_metadata: {
        artist_name: l.artist,
        track_name: l.title,
        ...(l.album ? { release_name: l.album } : {}),
        additional_info: {
          media_player: 'Modern Music',
          music_service: 'music.youtube.com',
          origin_url: 'https://music.youtube.com/watch?v=' + l.videoId,
          ...(l.duration > 0 ? { duration_ms: Math.round(l.duration * 1000) } : {})
        }
      }
    }))
    const res = await fetch(brainzApi() + '/1/submit-listens', {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Token ' + (this.secrets.listenbrainz?.token ?? ''), 'Content-Type': 'application/json' },
      body: JSON.stringify({ listen_type: kind, payload })
    })
    if (res.status === 401) throw new SignedOut('ListenBrainz needs connecting again')
    if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new Refused('ListenBrainz refused a listen')
    if (!res.ok) throw new Error('ListenBrainz is not answering right now')
  }

  private fields(l: Listen, suffix = ''): Record<string, string> {
    const out: Record<string, string> = { ['artist' + suffix]: l.lead, ['track' + suffix]: l.title }
    if (l.album) out['album' + suffix] = l.album
    if (l.duration > 0) out['duration' + suffix] = String(Math.round(l.duration))
    return out
  }

  /** "Now playing" on both services; it is only for show, so a failure is ignored. */
  private announce(l: Listen): void {
    if (!l.artist) return
    const fm = this.secrets.lastfm
    if (fm) void this.lastfm({ method: 'track.updateNowPlaying', sk: fm.session, ...this.fields(l) }).catch(() => undefined)
    if (this.secrets.listenbrainz) void this.brainz('playing_now', [l]).catch(() => undefined)
  }

  private async sendBatch(which: Service, batch: Listen[]): Promise<void> {
    if (which === 'listenbrainz') return this.brainz(batch.length === 1 ? 'single' : 'import', batch)
    const params: Record<string, string> = { method: 'track.scrobble', sk: this.secrets.lastfm?.session ?? '' }
    batch.forEach((l, i) => Object.assign(params, this.fields(l, `[${i}]`), { [`timestamp[${i}]`]: String(l.at) }))
    await this.lastfm(params)
  }

  /** Sends everything waiting, oldest first. */
  private async flush(): Promise<void> {
    if (this.sending) return
    this.sending = true
    const waiting = this.saved.waiting
    try {
      for (const which of ['lastfm', 'listenbrainz'] as const) {
        while (this.secrets[which] && waiting[which].length > 0) {
          const batch = waiting[which].slice(0, 50)
          try {
            await this.sendBatch(which, batch)
          } catch (err) {
            if (err instanceof SignedOut) {
              await this.disconnect(which)
              this.failed(err.message)
              break
            }
            if (!(err instanceof Refused)) break // no connection, or a busy service: later
          }
          waiting[which] = waiting[which].filter((l) => !batch.includes(l))
        }
      }
      if (this.secrets.lastfm || this.secrets.listenbrainz) await this.persist()
    } catch {
      /* the disk refused; what is waiting stays in memory */
    } finally {
      this.sending = false
    }
  }
}
