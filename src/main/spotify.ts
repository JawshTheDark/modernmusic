// Spotify, through the user's own developer app. Sign-in happens in the user's normal browser
// (Authorization Code with PKCE — no client secret, and the app never sees the password); the
// tokens are kept encrypted on this computer and never leave the main process. Only the calls
// the app needs are here: finding a track, reading the user's own playlists and liked songs,
// and creating a playlist. Nothing from Spotify is cached on disk.

import { app, safeStorage, shell } from 'electron'
import { createServer, type Server } from 'http'
import { createHash, randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'
import type { SpPlaylist, SpTrack, SpotifyApi, SpotifyStatus } from '../shared/types'

const PORT = 8798
const REDIRECT = `http://127.0.0.1:${PORT}/callback`
const API = 'https://api.spotify.com/v1'
const SCOPES = ['playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-private', 'playlist-modify-public', 'user-library-read', 'user-read-private']

interface Tokens {
  access: string
  refresh: string
  expiresAt: number
}
interface Saved {
  clientId?: string
  /** encrypted with the OS keystore, base64 */
  tokens?: string
  user?: { id: string; name: string }
}
type J = any // eslint-disable-line @typescript-eslint/no-explicit-any

const file = (): string => join(app.getPath('userData'), 'data', 'spotify.json')
const b64url = (buf: Buffer): string => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function createSpotify(): SpotifyApi {
  let saved: Saved | null = null
  let tokens: Tokens | null = null
  let refreshing: Promise<void> | null = null
  let pending: { server: Server; timer: ReturnType<typeof setTimeout>; reject: (err: Error) => void } | null = null

  async function load(): Promise<Saved> {
    if (saved) return saved
    try {
      saved = JSON.parse(await fs.readFile(file(), 'utf8')) as Saved
    } catch {
      saved = {}
    }
    if (saved.tokens && safeStorage.isEncryptionAvailable()) {
      try {
        tokens = JSON.parse(safeStorage.decryptString(Buffer.from(saved.tokens, 'base64'))) as Tokens
      } catch {
        tokens = null
      }
    }
    return saved
  }

  async function persist(): Promise<void> {
    const s = await load()
    const out: Saved = { clientId: s.clientId, user: s.user }
    // Without OS encryption the tokens stay in memory only, and the user reconnects next launch.
    if (tokens && safeStorage.isEncryptionAvailable()) out.tokens = safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
    saved = out
    await fs.mkdir(dirname(file()), { recursive: true })
    await fs.writeFile(file(), JSON.stringify(out), 'utf8')
  }

  const status = async (): Promise<SpotifyStatus> => {
    const s = await load()
    return { clientId: s.clientId ?? null, connected: !!tokens, user: tokens ? (s.user?.name ?? null) : null, redirectUri: REDIRECT }
  }

  async function tokenRequest(params: Record<string, string>): Promise<Tokens> {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(20000)
    })
    const data: J = await res.json().catch(() => ({}))
    if (!res.ok || !data.access_token) {
      const err = new Error(data.error_description || data.error || 'Spotify sign-in failed') as Error & { code?: string }
      err.code = data.error
      throw err
    }
    return { access: data.access_token, refresh: data.refresh_token || params.refresh_token || '', expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000 }
  }

  async function accessToken(): Promise<string> {
    const s = await load()
    if (!tokens || !s.clientId) throw new Error('Not connected to Spotify')
    if (Date.now() > tokens.expiresAt - 60000) {
      refreshing ??= (async () => {
        try {
          tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: (tokens as Tokens).refresh, client_id: s.clientId as string })
          await persist()
        } catch (err) {
          // An expired or revoked sign-in (Spotify's refresh tokens last six months): start over.
          if ((err as { code?: string }).code === 'invalid_grant') {
            tokens = null
            await persist()
            throw new Error('Spotify needs you to connect again')
          }
          throw err
        } finally {
          refreshing = null
        }
      })()
      await refreshing
    }
    if (!tokens) throw new Error('Not connected to Spotify')
    return tokens.access
  }

  async function call(method: string, path: string, opts: { query?: Record<string, string | number>; body?: unknown } = {}, attempt = 0): Promise<J> {
    const token = await accessToken()
    const url = new URL(API + path)
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v))
    // Reads are safe to repeat, so brief Spotify hiccups (5xx, dropped connections) are retried
    // with a growing pause. Writes are not repeated: a retry could create a playlist twice.
    const repeatable = method === 'GET' && attempt < 3
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers: { Authorization: 'Bearer ' + token, ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(25000)
      })
    } catch {
      if (repeatable) {
        await sleep(900 * 2 ** attempt)
        return call(method, path, opts, attempt + 1)
      }
      throw new Error('Could not reach Spotify. Check your connection and try again.')
    }
    if (res.status === 401 && attempt === 0 && tokens) {
      tokens.expiresAt = 0
      return call(method, path, opts, 1)
    }
    if (res.status >= 500 && repeatable) {
      void res.body?.cancel()
      await sleep(900 * 2 ** attempt)
      return call(method, path, opts, attempt + 1)
    }
    if (res.status === 429 && attempt < 5) {
      // Spotify says how long to wait; long waits mean the app's quota is spent for now.
      const wait = Number(res.headers.get('retry-after')) || 2
      if (wait > 60) throw new Error('Spotify is rate-limiting this app. Try again in ' + Math.ceil(wait / 60) + ' minutes.')
      await sleep(wait * 1000 + 250)
      return call(method, path, opts, attempt + 1)
    }
    const text = await res.text()
    let data: J = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const message = data?.error?.message || res.statusText || 'request failed'
      const what = `${method} ${path.replace(/\/[A-Za-z0-9]{16,}/g, '/…')}`
      const listed = 'make sure the Spotify account you signed in with is listed under User Management in your developer app’s settings'
      if (res.status === 403) {
        throw new Error(`Spotify refused that (403: ${message}, ${what}). For a personal app this happens when reading a playlist you don’t own, or when the account isn’t allowed yet — ${listed}.`)
      }
      if (res.status >= 500) {
        throw new Error(`Spotify isn’t answering right now (${res.status}: ${message}, ${what}). Try again in a moment. If it keeps happening, ${listed}.`)
      }
      throw new Error(`Spotify: ${message} (${res.status}, ${what})`)
    }
    return data
  }

  /** The connected account (needed to tell which playlists are the user's own); read once and remembered. */
  async function me(): Promise<{ id: string; name: string }> {
    const s = await load()
    if (s.user?.id) return s.user
    const data = await call('GET', '/me')
    s.user = { id: String(data?.id ?? ''), name: String(data?.display_name || data?.id || 'Spotify') }
    await persist()
    return s.user
  }

  async function pages(path: string, query: Record<string, string | number> = {}): Promise<J[]> {
    const out: J[] = []
    for (let offset = 0; out.length < 20000; ) {
      const page = await call('GET', path, { query: { ...query, limit: 50, offset } })
      const items: J[] = page?.items ?? []
      out.push(...items)
      offset += items.length
      if (items.length === 0 || !page?.next) break
    }
    return out
  }

  const toTrack = (t: J): SpTrack | null => {
    if (!t || !t.name || (t.type && t.type !== 'track')) return null
    return {
      id: t.id ?? '',
      uri: t.uri ?? '',
      name: t.name,
      artists: (t.artists ?? []).map((a: J) => a?.name).filter(Boolean),
      album: t.album?.name || undefined,
      durationMs: typeof t.duration_ms === 'number' ? t.duration_ms : undefined,
      url: t.external_urls?.spotify ?? (t.id ? 'https://open.spotify.com/track/' + t.id : '')
    }
  }
  const tracksOf = (rows: J[]): SpTrack[] => rows.map((row) => toTrack(row?.item ?? row?.track)).filter((t): t is SpTrack => !!t)
  const idOk = (id: string): string => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{8,64}$/.test(id)) throw new Error('Not a Spotify id')
    return id
  }
  /** Ends a sign-in that is waiting on the browser; with a reason, the waiting connect() fails with it. */
  const stopPending = (reason?: Error): void => {
    if (!pending) return
    const p = pending
    pending = null
    clearTimeout(p.timer)
    p.server.close()
    if (reason) p.reject(reason)
  }

  const page = (heading: string, body: string): string =>
    `<!doctype html><meta charset="utf-8"><title>Modern Music</title><body style="font:16px system-ui;background:#0b0b10;color:#f2f2f6;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${heading}</h2><p style="color:#a4a4b3">${body}</p></div></body>`

  return {
    status,

    async setClientId(clientId: string): Promise<SpotifyStatus> {
      const id = String(clientId).trim()
      if (!/^[0-9a-f]{32}$/i.test(id)) throw new Error('A Spotify client ID is 32 letters and digits — copy it from your app’s settings page')
      const s = await load()
      if (s.clientId !== id) {
        tokens = null
        s.user = undefined
      }
      s.clientId = id
      await persist()
      return status()
    },

    async connect(): Promise<SpotifyStatus> {
      const s = await load()
      const clientId = s.clientId
      if (!clientId) throw new Error('Add your Spotify client ID first')
      stopPending(new Error('The Spotify sign-in was restarted'))
      const verifier = b64url(randomBytes(64))
      const challenge = b64url(createHash('sha256').update(verifier).digest())
      const state = b64url(randomBytes(16))
      const authorize = new URL('https://accounts.spotify.com/authorize')
      authorize.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: REDIRECT,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state,
        scope: SCOPES.join(' ')
      }).toString()

      const code = await new Promise<string>((resolve, reject) => {
        const server = createServer((req, res) => {
          const u = new URL(req.url ?? '/', REDIRECT)
          if (u.pathname !== '/callback') {
            res.writeHead(404).end()
            return
          }
          const got = u.searchParams.get('code')
          const ok = !!got && u.searchParams.get('state') === state
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(ok ? page('Connected to Spotify', 'You can close this tab and go back to Modern Music.') : page('Not connected', 'Spotify did not approve the connection. Go back to Modern Music to try again.'))
          stopPending()
          if (ok) resolve(got as string)
          else reject(new Error(u.searchParams.get('error') === 'access_denied' ? 'Spotify sign-in was cancelled' : 'Spotify sign-in failed'))
        })
        server.on('error', (err: NodeJS.ErrnoException) => {
          stopPending()
          reject(new Error(err.code === 'EADDRINUSE' ? `Port ${PORT} is busy, so Spotify can’t hand the sign-in back. Close whatever is using it and try again.` : 'Could not start the sign-in listener'))
        })
        const timer = setTimeout(() => stopPending(new Error('Timed out waiting for the Spotify sign-in')), 5 * 60 * 1000)
        pending = { server, timer, reject }
        server.listen(PORT, '127.0.0.1', () => void shell.openExternal(authorize.toString()))
      })

      tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier })
      s.user = undefined
      // The sign-in itself succeeded, so keep it even if the profile can't be read right now.
      await persist()
      await me().catch(() => undefined)
      return status()
    },

    async disconnect(): Promise<SpotifyStatus> {
      stopPending(new Error('The Spotify sign-in was cancelled'))
      const s = await load()
      tokens = null
      s.user = undefined
      await persist()
      return status()
    },

    async searchTracks(query: string): Promise<SpTrack[]> {
      const q = String(query).trim().slice(0, 200)
      if (!q) return []
      const data = await call('GET', '/search', { query: { q, type: 'track', limit: 5 } })
      return ((data?.tracks?.items ?? []) as J[]).map(toTrack).filter((t): t is SpTrack => !!t)
    },

    async myPlaylists(): Promise<SpPlaylist[]> {
      const mine = (await me()).id
      return (await pages('/me/playlists'))
        .filter((p) => p?.id)
        .map((p) => ({
          id: p.id,
          name: p.name || 'Untitled playlist',
          count: p.items?.total ?? p.tracks?.total ?? 0,
          owner: p.owner?.display_name || undefined,
          mine: p.owner?.id === mine || !!p.collaborative,
          url: p.external_urls?.spotify ?? 'https://open.spotify.com/playlist/' + p.id
        }))
    },

    async likedCount(): Promise<number> {
      const data = await call('GET', '/me/tracks', { query: { limit: 1 } })
      return Number(data?.total) || 0
    },

    async playlistTracks(playlistId: string): Promise<SpTrack[]> {
      return tracksOf(await pages(`/playlists/${idOk(playlistId)}/items`, { additional_types: 'track' }))
    },

    async likedTracks(): Promise<SpTrack[]> {
      return tracksOf(await pages('/me/tracks'))
    },

    async createPlaylist(name: string, description: string): Promise<{ id: string; url: string }> {
      const data = await call('POST', '/me/playlists', {
        body: { name: String(name).slice(0, 100) || 'Playlist', description: String(description ?? '').slice(0, 300), public: false }
      })
      if (!data?.id) throw new Error('Spotify did not create the playlist')
      return { id: data.id, url: data.external_urls?.spotify ?? 'https://open.spotify.com/playlist/' + data.id }
    },

    async addToPlaylist(playlistId: string, uris: string[]): Promise<void> {
      const list = (Array.isArray(uris) ? uris : []).filter((u) => typeof u === 'string' && /^spotify:track:[A-Za-z0-9]+$/.test(u))
      for (let i = 0; i < list.length; i += 100) {
        await call('POST', `/playlists/${idOk(playlistId)}/items`, { body: { uris: list.slice(i, i + 100) } })
      }
    }
  }
}
