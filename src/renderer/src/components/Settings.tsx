// The app's own settings, in one place: how it plays, how it behaves on the desktop, the
// services it can tell about what is playing, the data it keeps, and its version. (Things that
// belong to the account — connecting, Spotify, signing out — stay in the account menu.)

import { useEffect, useState, type ReactNode } from 'react'
import { Download, Keyboard, RefreshCw, Smartphone, Upload } from 'lucide-react'
import type { DiscordState, ScrobbleStatus } from '../../../shared/types'
import { errText } from '../lib/api'
import { exportBackup, importBackup } from '../lib/backup'
import { checkForUpdate } from '../lib/update'
import { cx, plural } from '../lib/util'
import { setBlend, setLevel, usePlayer } from '../state/player'
import { setPrefs, usePrefs } from '../state/prefs'
import { closeModal, navigate, openModal, toast, useUI } from '../state/ui'
import { openConnect } from './ConnectDialog'
import { Modal } from './Dialogs'
import { openShortcuts } from './Shortcuts'

function Row(props: { title: string; note?: ReactNode; children?: ReactNode; below?: ReactNode }): ReactNode {
  return (
    <div className={cx('setting', !!props.below && 'tall')}>
      <div className="setting-text">
        <div className="setting-title">{props.title}</div>
        {props.note && <div className="setting-note">{props.note}</div>}
      </div>
      <div className="setting-control">{props.children}</div>
      {props.below && <div className="setting-below">{props.below}</div>}
    </div>
  )
}

export function Switch(props: { label: string; on: boolean; set: (on: boolean) => void }): ReactNode {
  return (
    <button className={cx('switch', props.on && 'on')} role="switch" aria-checked={props.on} aria-label={props.label} onClick={() => props.set(!props.on)}>
      <span />
    </button>
  )
}

const Link = (props: { to: string; children: ReactNode }): ReactNode => <a className="text-link" onClick={() => void window.api.openExternal(props.to)}>{props.children}</a>

// ---------- Discord ----------

const DISCORD_SAYS: Record<DiscordState, string> = {
  off: 'Shows the song, its picture and how far along it is on your profile, for friends to see.',
  'needs-id': 'One thing to set up first:',
  'bad-id': 'Discord doesn’t know that application ID. Check it and enter it again.',
  'no-discord': 'Waiting for Discord. Its desktop app has to be running on this computer.',
  connected: 'Connected. Your profile shows what you play.'
}

function DiscordRow(): ReactNode {
  const { discord, discordAppId } = usePrefs()
  const [state, setState] = useState<DiscordState>('off')
  const [ownId, setOwnId] = useState(false)
  const [id, setId] = useState(discordAppId)
  useEffect(() => {
    void window.api.discordState().then((s) => {
      setState(s.state)
      setOwnId(s.needsOwnId)
    })
    return window.api.onEvent((e) => e.type === 'discord' && setState(e.state))
  }, [])
  return (
    <Row
      title="Show what you play on Discord"
      note={DISCORD_SAYS[discord ? state : 'off']}
      below={
        discord && ownId ? (
          <>
            <div className="together-row">
              <input className="input" value={id} inputMode="numeric" placeholder="Discord application ID" aria-label="Discord application ID" onChange={(e) => setId(e.target.value)} />
              <button className="btn" disabled={!/^\s*\d{17,20}\s*$/.test(id) || id.trim() === discordAppId} onClick={() => void setPrefs({ discordAppId: id.trim() })}>
                Save
              </button>
            </div>
            <div className="setting-note">
              At <Link to="https://discord.com/developers/applications">discord.com/developers</Link>, create an application named “Modern Music” (that name is what friends see) and copy its Application ID. It is free.
            </div>
          </>
        ) : undefined
      }
    >
      <Switch label="Show what you play on Discord" on={discord} set={(on) => void setPrefs({ discord: on })} />
    </Row>
  )
}

// ---------- scrobbling ----------

function Scrobbling(): ReactNode {
  const [status, setStatus] = useState<ScrobbleStatus | null>(null)
  const [open, setOpen] = useState<'lastfm' | 'listenbrainz' | null>(null)
  const [step, setStep] = useState<'keys' | 'allow'>('keys')
  const [key, setKey] = useState('')
  const [secret, setSecret] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.api.scrobble('status').then(setStatus)
  }, [])
  const run = async (job: () => Promise<ScrobbleStatus>, then?: () => void): Promise<void> => {
    setBusy(true)
    try {
      setStatus(await job())
      then?.()
    } catch (err) {
      toast(errText(err), { kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const button = (which: 'lastfm' | 'listenbrainz'): ReactNode =>
    status?.[which] ? (
      <button className="btn" disabled={busy} onClick={() => void run(() => window.api.scrobble('disconnect', which))}>
        Disconnect
      </button>
    ) : (
      <button className="btn" onClick={() => setOpen(open === which ? null : which)}>
        {open === which ? 'Cancel' : 'Connect…'}
      </button>
    )
  const close = (): void => {
    setOpen(null)
    setStep('keys')
    setKey('')
    setSecret('')
    setToken('')
  }
  const waiting = status && status.waiting > 0 ? ` ${plural(status.waiting, 'listen')} waiting to be sent.` : ''
  return (
    <>
      <Row
        title="Last.fm"
        note={status?.lastfm ? `Connected as ${status.lastfm}.${waiting}` : 'Adds every song you play to your Last.fm profile.'}
        below={
          open === 'lastfm' && !status?.lastfm ? (
            step === 'keys' ? (
              <>
                <input className="input" value={key} placeholder="API key" aria-label="Last.fm API key" onChange={(e) => setKey(e.target.value)} />
                <input className="input" type="password" value={secret} placeholder="Shared secret" aria-label="Last.fm shared secret" onChange={(e) => setSecret(e.target.value)} />
                <div className="setting-note">
                  Last.fm needs a key of your own: fill in a name at <Link to="https://www.last.fm/api/account/create">last.fm/api</Link> (the other boxes can stay empty) and copy the two codes it gives you.
                </div>
                <button className="btn primary" disabled={busy || !key || !secret} onClick={() => void run(() => window.api.scrobble('lastfmStart', key, secret), () => setStep('allow'))}>
                  Continue in the browser
                </button>
              </>
            ) : (
              <>
                <div className="setting-note">Press “Yes, allow access” on the Last.fm page that opened, then come back here.</div>
                <button className="btn primary" disabled={busy} onClick={() => void run(() => window.api.scrobble('lastfmFinish'), close)}>
                  I’ve allowed it
                </button>
              </>
            )
          ) : undefined
        }
      >
        {button('lastfm')}
      </Row>
      <Row
        title="ListenBrainz"
        note={status?.listenbrainz ? `Connected as ${status.listenbrainz}.${status.lastfm ? '' : waiting}` : 'The same, on an open and free service.'}
        below={
          open === 'listenbrainz' && !status?.listenbrainz ? (
            <>
              <div className="together-row">
                <input className="input" type="password" value={token} placeholder="User token" aria-label="ListenBrainz user token" onChange={(e) => setToken(e.target.value)} />
                <button className="btn primary" disabled={busy || !token} onClick={() => void run(() => window.api.scrobble('listenbrainz', token), close)}>
                  Connect
                </button>
              </div>
              <div className="setting-note">
                Your token is on <Link to="https://listenbrainz.org/settings/">your ListenBrainz settings page</Link>.
              </div>
            </>
          ) : undefined
        }
      >
        {button('listenbrainz')}
      </Row>
    </>
  )
}

// ---------- the dialog ----------

function SettingsDialog(): ReactNode {
  const level = usePlayer((s) => s.level)
  const blend = usePlayer((s) => s.blend)
  const { skipNonMusic, notify, startWithSystem, canStartWithSystem, experimentalSongs } = usePrefs()
  const [version, setVersion] = useState('')
  useEffect(() => {
    void window.api.info().then((i) => setVersion(i.version))
  }, [])

  return (
    <Modal title="Settings" onClose={closeModal}>
      <h3 className="setting-group">Playback</h3>
      <Row title="Volume levelling" note="Plays every song at the same loudness.">
        <Switch label="Volume levelling" on={level} set={setLevel} />
      </Row>
      <Row title="Between songs" note="Crossfade and gapless start the next song on a second player.">
        <select className="select" aria-label="Between songs" value={String(blend)} onChange={(e) => setBlend(Number(e.target.value))}>
          <option value="-1">Plain</option>
          <option value="0">Gapless</option>
          <option value="3">Crossfade 3 seconds</option>
          <option value="6">Crossfade 6 seconds</option>
          <option value="9">Crossfade 9 seconds</option>
          <option value="12">Crossfade 12 seconds</option>
        </select>
      </Row>
      <Row title="Skip what isn’t music" note="Jumps over the talking and skits in music videos, as marked by volunteers at SponsorBlock.">
        <Switch label="Skip what isn’t music" on={skipNonMusic} set={(on) => void setPrefs({ skipNonMusic: on })} />
      </Row>

      <h3 className="setting-group">Desktop</h3>
      <Row title="Announce new songs" note="A notification when the song changes and the app isn’t in front.">
        <Switch label="Announce new songs" on={notify} set={(on) => void setPrefs({ notify: on })} />
      </Row>
      {canStartWithSystem && (
        <Row title="Start with the computer" note="Opens minimized when you sign in.">
          <Switch label="Start with the computer" on={startWithSystem} set={(on) => void setPrefs({ startWithSystem: on })} />
        </Row>
      )}
      <Row title="Keyboard shortcuts" note="Press ? anywhere to see them.">
        <button className="btn" onClick={openShortcuts}>
          <Keyboard size={15} /> Show
        </button>
      </Row>
      <Row title="Phone, tablet & desktop remote" note="Pair your phone, tablet, or another PC (like a Surface) to control playback either way over Wi-Fi.">
        <button className="btn" onClick={openConnect}>
          <Smartphone size={15} /> Connect…
        </button>
      </Row>

      <h3 className="setting-group">Experimental</h3>
      <Row title="Song list view" note="Flattens your playlists into one song list to sort and filter by artist, genre, or category.">
        <Switch
          label="Song list view"
          on={experimentalSongs}
          set={(on) => {
            void setPrefs({ experimentalSongs: on })
            if (!on && useUI.getState().route.name === 'songs') navigate({ name: 'library' })
          }}
        />
      </Row>

      <h3 className="setting-group">Share what you play</h3>
      <DiscordRow />
      <Scrobbling />

      <h3 className="setting-group">Your data</h3>
      <Row title="Back up" note="Folders, tags, smart playlists and listening history, saved to a file.">
        <button className="btn" onClick={() => void exportBackup()}>
          <Download size={15} /> Back up…
        </button>
      </Row>
      <Row title="Restore" note="Replaces them with a backup. Playlists on YouTube are not changed.">
        <button
          className="btn"
          onClick={() => {
            closeModal() // restoring asks its own question
            void importBackup()
          }}
        >
          <Upload size={15} /> Restore…
        </button>
      </Row>

      <h3 className="setting-group">About</h3>
      <Row title="Modern Music" note={version ? 'Version ' + version : undefined}>
        <button className="btn" onClick={() => void checkForUpdate()}>
          <RefreshCw size={15} /> Check for updates
        </button>
      </Row>
    </Modal>
  )
}

export const openSettings = (): void => openModal(<SettingsDialog />)
