// Connecting to Spotify (through the user's own developer app) and copying playlists between
// Spotify and YouTube Music. Spotify's data is shown only inside these dialogs, labelled as
// Spotify's and linked back to Spotify, and is not kept.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, Check, Copy, ExternalLink, LoaderCircle } from 'lucide-react'
import type { SpPlaylist } from '../../../shared/types'
import { errText, spotify } from '../lib/api'
import { spotifyToYouTube, youTubeToSpotify, type TransferProgress, type TransferResult } from '../lib/transfer'
import { cx, plural } from '../lib/util'
import { LIKED, useLibrary } from '../state/library'
import { useMeta } from '../state/meta'
import { refreshSpotify, setSpotifyStatus, spotifyConnected, useSpotify } from '../state/spotify'
import { closeModal, navigate, openModal } from '../state/ui'
import { Spinner } from './Basics'
import { Modal } from './Dialogs'

export type Direction = 'toYouTube' | 'toSpotify'

export function openSpotify(): void {
  openModal(<SpotifyDialog />)
}

/** Opens the playlist copier, or the connect screen first when Spotify isn't connected yet. */
export function openTransfer(initial?: { direction: Direction; ids?: string[] }): void {
  if (!spotifyConnected()) openSpotify()
  else openModal(<TransferDialog initial={initial} />)
}

const open = (url: string): void => void window.api.openExternal(url)

// ---------- connect ----------

function SpotifyDialog(): ReactNode {
  const status = useSpotify((s) => s.status)
  const [clientId, setClientId] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<'save' | 'connect' | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    void refreshSpotify()
  }, [])

  const run = async (kind: 'save' | 'connect', fn: () => Promise<Parameters<typeof setSpotifyStatus>[0]>): Promise<boolean> => {
    setBusy(kind)
    setError('')
    try {
      setSpotifyStatus(await fn())
      return true
    } catch (err) {
      setError(errText(err))
      return false
    } finally {
      setBusy(null)
    }
  }

  let body: ReactNode
  let footer: ReactNode = (
    <button className="btn" onClick={closeModal}>
      Close
    </button>
  )

  if (!status) {
    body = <Spinner label="Checking Spotify…" />
  } else if (!status.clientId || editing) {
    body = (
      <>
        <p className="modal-text">
          Spotify only lets apps in through a developer app that belongs to you. It is free, takes a couple of minutes, and you only do it once. (The owner needs
          Spotify Premium.)
        </p>
        <ol className="sp-steps">
          <li>
            Open the{' '}
            <button className="link-inline" onClick={() => open('https://developer.spotify.com/dashboard')}>
              <ExternalLink size={13} /> Spotify developer dashboard
            </button>
            , sign in, and choose <strong>Create app</strong>.
          </li>
          <li>
            Name it <strong>Modern Music</strong> (Spotify doesn’t allow “Spotify” in the name) and give it any description.
          </li>
          <li>
            Under <strong>Redirect URIs</strong> add exactly:
            <span className="sp-code">
              <code>{status.redirectUri}</code>
              <button
                className="btn small"
                onClick={() => {
                  void navigator.clipboard.writeText(status.redirectUri)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
              </button>
            </span>
          </li>
          <li>
            Tick <strong>Web API</strong>, accept the terms, and save.
          </li>
          <li>
            Open the new app’s <strong>Settings</strong>, copy its <strong>Client ID</strong>, and paste it here:
          </li>
        </ol>
        <input className="input" autoFocus spellCheck={false} placeholder="Client ID (32 letters and digits)" value={clientId} onChange={(e) => setClientId(e.target.value)} />
      </>
    )
    footer = (
      <>
        {editing && (
          <button className="btn" onClick={() => setEditing(false)}>
            Back
          </button>
        )}
        <button className="btn" onClick={closeModal}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={busy !== null || !clientId.trim()}
          onClick={async () => {
            if (await run('save', () => spotify.setClientId(clientId))) setEditing(false)
          }}
        >
          Save
        </button>
      </>
    )
  } else if (!status.connected) {
    body =
      busy === 'connect' ? (
        <>
          <Spinner label="Waiting for you to approve in your browser…" />
          <p className="modal-text">Spotify’s sign-in page has opened in your browser. Approve it there and this screen moves on by itself.</p>
        </>
      ) : (
        <p className="modal-text">
          Your developer app is set up. Connect to sign in to Spotify in your browser — Modern Music never sees your password, and the sign-in is kept encrypted on this
          computer.
        </p>
      )
    footer =
      busy === 'connect' ? (
        <button className="btn" onClick={() => void spotify.disconnect()}>
          Cancel
        </button>
      ) : (
        <>
          <button
            className="btn"
            onClick={() => {
              setClientId(status.clientId ?? '')
              setEditing(true)
            }}
          >
            Change client ID
          </button>
          <button className="btn" onClick={closeModal}>
            Close
          </button>
          <button className="btn primary" onClick={() => void run('connect', () => spotify.connect())}>
            Connect to Spotify
          </button>
        </>
      )
  } else {
    body = (
      <>
        <p className="modal-text">
          Connected to Spotify as <strong>{status.user ?? 'your account'}</strong>.
        </p>
        <ul className="sp-uses">
          <li>
            <strong>Share → Copy Spotify link</strong> now copies the exact track on Spotify.
          </li>
          <li>
            <strong>Copy playlists</strong> between Spotify and YouTube Music, in either direction.
          </li>
        </ul>
        <p className="modal-note">Spotify’s rules don’t allow its music to be played or mixed inside another service’s player, so songs still play from YouTube Music here.</p>
      </>
    )
    footer = (
      <>
        <button className="btn" onClick={() => void run('save', () => spotify.disconnect())}>
          Disconnect
        </button>
        <button className="btn" onClick={closeModal}>
          Close
        </button>
        <button className="btn primary" onClick={() => openTransfer()}>
          <ArrowLeftRight size={15} /> Copy playlists…
        </button>
      </>
    )
  }

  return (
    <Modal title="Spotify" onClose={closeModal} footer={footer}>
      {body}
      {error && <p className="sp-error">{error}</p>}
    </Modal>
  )
}

// ---------- copy playlists ----------

interface Row {
  id: string
  /** shown in the list */
  label: string
  /** name given to the copy */
  copyName: string
  count?: number
  note?: string
  disabled?: boolean
  url?: string
}

function TransferDialog(props: { initial?: { direction: Direction; ids?: string[] } }): ReactNode {
  const [direction, setDirection] = useState<Direction>(props.initial?.direction ?? 'toYouTube')
  const [picked, setPicked] = useState<Set<string>>(() => new Set(props.initial?.ids ?? []))
  const [phase, setPhase] = useState<'pick' | 'running' | 'done'>('pick')
  const [progress, setProgress] = useState<TransferProgress | null>(null)
  const [results, setResults] = useState<TransferResult[]>([])
  const [sp, setSp] = useState<{ playlists: SpPlaylist[]; liked: number } | null>(null)
  const [spError, setSpError] = useState('')
  const [reload, setReload] = useState(0)
  const cancel = useRef(false)
  const ytPlaylists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  const hidden = useMeta((s) => s.hidden)

  // Stop quietly if the dialog is closed mid-copy.
  useEffect(
    () => () => {
      cancel.current = true
    },
    []
  )

  // Read the Spotify side when it is first needed, and again on "Try again". The playlists and
  // the Liked Songs count are separate requests; whichever one works is shown.
  const loaded = useRef(false)
  useEffect(() => {
    if (direction !== 'toYouTube' || loaded.current) return
    let live = true
    setSpError('')
    void Promise.allSettled([spotify.myPlaylists(), spotify.likedCount()]).then(([lists, liked]) => {
      if (!live) return
      if (lists.status === 'rejected' && liked.status === 'rejected') {
        setSpError(errText(lists.reason))
        return
      }
      loaded.current = lists.status === 'fulfilled' && liked.status === 'fulfilled'
      setSp({ playlists: lists.status === 'fulfilled' ? lists.value : [], liked: liked.status === 'fulfilled' ? liked.value : -1 })
      if (lists.status === 'rejected') setSpError('Couldn’t read your playlists. ' + errText(lists.reason))
      else if (liked.status === 'rejected') setSpError('Couldn’t read your Liked Songs. ' + errText(liked.reason))
    })
    return () => {
      live = false
    }
  }, [direction, reload])

  const rows: Row[] =
    direction === 'toYouTube'
      ? sp
        ? [
            ...(sp.liked >= 0 ? [{ id: 'liked', label: 'Liked Songs', copyName: 'Liked Songs (Spotify)', count: sp.liked, url: 'https://open.spotify.com/collection/tracks' } as Row] : []),
            ...sp.playlists.map(
              (p): Row => ({
                id: p.id,
                label: p.name,
                copyName: p.name,
                count: p.count,
                url: p.url,
                disabled: !p.mine,
                note: p.mine ? undefined : `by ${p.owner ?? 'someone else'} — Spotify only shares playlists you own`
              })
            )
          ]
        : []
      : ytPlaylists
          .filter((p) => !hidden.includes(p.id))
          .map((p): Row => ({ id: p.id, label: p.id === LIKED ? 'Liked Music' : p.title, copyName: p.id === LIKED ? 'Liked Music (YouTube)' : p.title, count: details[p.id]?.tracks.length }))

  const chosen = rows.filter((r) => picked.has(r.id) && !r.disabled)
  const toggle = (id: string): void =>
    setPicked((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const start = async (): Promise<void> => {
    cancel.current = false
    setPhase('running')
    setProgress(null)
    const sources = chosen.map((r) => ({ id: r.id, name: r.copyName }))
    const run = direction === 'toYouTube' ? spotifyToYouTube : youTubeToSpotify
    const out = await run(sources, setProgress, () => cancel.current)
    setResults(out)
    setPhase('done')
  }

  const from = direction === 'toYouTube' ? 'Spotify' : 'YouTube Music'
  const to = direction === 'toYouTube' ? 'YouTube Music' : 'Spotify'

  let body: ReactNode
  let footer: ReactNode

  if (phase === 'pick') {
    body = (
      <>
        <div className="chips">
          {(['toYouTube', 'toSpotify'] as Direction[]).map((d) => (
            <button
              key={d}
              className={cx('chip', direction === d && 'on')}
              onClick={() => {
                if (d === direction) return
                setDirection(d)
                setPicked(new Set())
              }}
            >
              {d === 'toYouTube' ? 'Spotify → YouTube Music' : 'YouTube Music → Spotify'}
            </button>
          ))}
        </div>
        <p className="modal-note sp-lead">
          Each song is looked up on {to} and copied into a new private playlist there. Songs without a confident match are listed at the end instead of being guessed.
          Nothing is removed from {from}.
        </p>
        <div className="sp-source">{direction === 'toYouTube' ? 'From your Spotify library' : 'From your YouTube Music library'}</div>
        {direction === 'toYouTube' && !sp && !spError && <Spinner label="Reading your Spotify playlists…" />}
        {direction === 'toYouTube' && spError && (
          <div className="sp-error">
            <p>{spError}</p>
            <button
              className="btn small"
              onClick={() => {
                loaded.current = false
                setSpError('')
                setSp(null)
                setReload((n) => n + 1)
              }}
            >
              Try again
            </button>
          </div>
        )}
        <div className="sp-list">
          {rows.map((r) => (
            <label key={r.id} className={cx('sp-row', r.disabled && 'disabled')}>
              <input type="checkbox" disabled={r.disabled} checked={picked.has(r.id) && !r.disabled} onChange={() => toggle(r.id)} />
              <span className="sp-row-text">
                <span className="sp-row-name">{r.label}</span>
                <span className="sp-row-sub">{r.note ?? (r.count !== undefined ? plural(r.count, 'song') : 'Playlist')}</span>
              </span>
              {r.url && (
                <button
                  className="link-inline"
                  title="Open in Spotify"
                  onClick={(e) => {
                    e.preventDefault()
                    open(r.url as string)
                  }}
                >
                  <ExternalLink size={13} /> Open in Spotify
                </button>
              )}
            </label>
          ))}
        </div>
      </>
    )
    footer = (
      <>
        <span className="modal-note">{chosen.length ? `${plural(chosen.length, 'playlist')} selected` : 'Choose what to copy'}</span>
        <button className="btn" onClick={closeModal}>
          Cancel
        </button>
        <button className="btn primary" disabled={chosen.length === 0} onClick={() => void start()}>
          Copy to {to}
        </button>
      </>
    )
  } else if (phase === 'running') {
    const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0
    body = (
      <div className="sp-running">
        <LoaderCircle size={22} className="spin" />
        {progress ? (
          <>
            <div className="sp-run-title">
              {progress.count > 1 ? `Playlist ${progress.index} of ${progress.count}: ` : ''}“{progress.name}”
            </div>
            <div className="sp-run-sub">
              {progress.phase === 'reading' ? `Reading it from ${from}…` : progress.phase === 'saving' ? `Saving to ${to}…` : `Finding songs on ${to}: ${progress.done} of ${progress.total}`}
            </div>
            <div className="sp-bar">
              <div className="sp-bar-fill" style={{ width: `${progress.phase === 'saving' ? 100 : pct}%` }} />
            </div>
          </>
        ) : (
          <div className="sp-run-sub">Starting…</div>
        )}
      </div>
    )
    footer = (
      <button
        className="btn"
        onClick={() => {
          cancel.current = true
        }}
      >
        Stop
      </button>
    )
  } else {
    body = (
      <div className="sp-report">
        {results.length === 0 && <p className="modal-text">Stopped before anything was copied.</p>}
        {results.map((r, i) => (
          <div key={i} className="sp-result">
            <div className="sp-result-head">
              <span className="sp-result-name">{r.name}</span>
              {r.link?.kind === 'youtube' && (
                <button
                  className="btn small"
                  onClick={() => {
                    const id = (r.link as { id: string }).id
                    closeModal()
                    navigate({ name: 'playlist', id })
                  }}
                >
                  Open
                </button>
              )}
              {r.link?.kind === 'spotify' && (
                <button className="btn small" onClick={() => open((r.link as { url: string }).url)}>
                  <ExternalLink size={13} /> Open in Spotify
                </button>
              )}
            </div>
            <div className={cx('sp-result-sub', r.error && 'bad')}>{r.error ?? `${r.copied} of ${plural(r.total, 'song')} copied to ${to}`}</div>
            {r.missing.length > 0 && (
              <details className="sp-missing">
                <summary>{plural(r.missing.length, 'song')} not found</summary>
                <ul>
                  {r.missing.map((m, j) => (
                    <li key={j}>{m}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
      </div>
    )
    footer = (
      <>
        <button
          className="btn"
          onClick={() => {
            setPhase('pick')
            setPicked(new Set())
            setResults([])
          }}
        >
          Copy more
        </button>
        <button className="btn primary" onClick={closeModal}>
          Done
        </button>
      </>
    )
  }

  return (
    <Modal wide title="Copy playlists" onClose={closeModal} footer={footer}>
      {body}
    </Modal>
  )
}
