// The app's own settings, in one place: how it plays, the data it keeps on this computer,
// and its version. (Things that belong to the account — connecting, Spotify, signing out —
// stay in the account menu.)

import { useEffect, useState, type ReactNode } from 'react'
import { Download, RefreshCw, Upload } from 'lucide-react'
import { exportBackup, importBackup } from '../lib/backup'
import { checkForUpdate } from '../lib/update'
import { cx } from '../lib/util'
import { setBlend, setLevel, usePlayer } from '../state/player'
import { closeModal, openModal } from '../state/ui'
import { Modal } from './Dialogs'

function Row(props: { title: string; note?: string; children: ReactNode }): ReactNode {
  return (
    <div className="setting">
      <div className="setting-text">
        <div className="setting-title">{props.title}</div>
        {props.note && <div className="setting-note">{props.note}</div>}
      </div>
      <div className="setting-control">{props.children}</div>
    </div>
  )
}

function SettingsDialog(): ReactNode {
  const level = usePlayer((s) => s.level)
  const blend = usePlayer((s) => s.blend)
  const [version, setVersion] = useState('')
  useEffect(() => {
    void window.api.info().then((i) => setVersion(i.version))
  }, [])

  return (
    <Modal title="Settings" onClose={closeModal}>
      <h3 className="setting-group">Playback</h3>
      <Row title="Volume levelling" note="Plays every song at the same loudness.">
        <button className={cx('switch', level && 'on')} role="switch" aria-checked={level} aria-label="Volume levelling" onClick={() => setLevel(!level)}>
          <span />
        </button>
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
