// The Listen together dialog: open a room, join one, and see who is in it.

import { useState, type ReactNode } from 'react'
import { Copy, Crown, User, Users } from 'lucide-react'
import { useLibrary } from '../state/library'
import { usePrefs } from '../state/prefs'
import { allowControl, inviteHost, isInvite, joinRoom, leaveRoom, openRoom, useTogether } from '../state/together'
import { closeModal, openModal, toast } from '../state/ui'
import { cx } from '../lib/util'
import { Modal } from './Dialogs'
import { Switch } from './Settings'

function Room(): ReactNode {
  const { role, people, invite, local, me, control, away } = useTogether()
  const allow = usePrefs((s) => s.guestsControl)
  const host = role === 'host'
  const copy = (): void => {
    void navigator.clipboard.writeText(invite).then(() => toast('Invite copied. Send it to your friends.'))
  }
  return (
    <>
      {away && <p className="together-away">Connection lost. Trying to get it back…</p>}
      <label className="field-label">Invite</label>
      <div className="together-row">
        <input className="input" readOnly value={invite} onFocus={(e) => e.target.select()} aria-label="Invite" />
        <button className="btn primary" onClick={copy}>
          <Copy size={15} /> Copy
        </button>
      </div>
      {host && local && (
        <p className="setting-note">
          This room is on your computer. It works for people on the same network, or on a shared VPN such as Tailscale if they swap the address for yours there. Windows may ask to let Modern Music through the firewall. For friends
          elsewhere, use a relay.
        </p>
      )}
      <h3 className="setting-group">In the room</h3>
      {people.length === 0 && <p className="setting-note">Joining…</p>}
      {people.map((p, i) => (
        <div key={p.id} className="together-person">
          {i === 0 ? <Crown size={15} /> : <User size={15} />}
          <span>{p.name}</span>
          {i === 0 && <span className="muted">host</span>}
          {p.id === me && <span className="muted">you</span>}
        </div>
      ))}
      {host ? (
        <div className="setting">
          <div className="setting-text">
            <div className="setting-title">Guests can pause, skip and seek</div>
            <div className="setting-note">They can always add songs to the queue.</div>
          </div>
          <Switch label="Guests can pause, skip and seek" on={allow} set={allowControl} />
        </div>
      ) : (
        <p className="setting-note">You hear what the host plays. {control ? 'You can add songs, pause, skip and seek for everyone.' : 'You can add songs to the queue.'} Your own queue comes back when you leave.</p>
      )}
    </>
  )
}

function Lobby(props: { invite?: string }): ReactNode {
  const account = useLibrary((s) => s.account?.name)
  const saved = usePrefs()
  const busy = useTogether((s) => s.busy)
  const [name, setName] = useState(saved.togetherName || account?.split(' ')[0] || '')
  const [where, setWhere] = useState<'relay' | 'local'>(saved.relay ? 'relay' : 'local')
  const [relay, setRelay] = useState(saved.relay)
  const [invite, setInvite] = useState(props.invite ?? '')
  const valid = isInvite(invite)
  return (
    <>
      <p className="modal-text">Hear the same song at the same moment as your friends. Everyone plays it from their own YouTube Music, and needs Modern Music 0.5 or newer.</p>
      <label className="field-label">Your name, as friends see it</label>
      <input className="input" value={name} maxLength={40} aria-label="Your name" onChange={(e) => setName(e.target.value)} />

      <h3 className="setting-group">Join a friend</h3>
      <div className="together-row">
        <input className="input" value={invite} placeholder="Paste their invite" aria-label="Invite" autoFocus={!!props.invite} onChange={(e) => setInvite(e.target.value)} />
        <button className={cx('btn', valid && 'primary')} disabled={!valid || busy} onClick={() => void joinRoom(invite, name)}>
          Join
        </button>
      </div>
      {valid && <p className="setting-note">Connects to {inviteHost(invite)}, which will see your IP address. Only join people you know.</p>}

      <h3 className="setting-group">Or host</h3>
      <div className="together-where">
        <label>
          <input type="radio" name="where" checked={where === 'relay'} onChange={() => setWhere('relay')} /> A relay on the internet, for friends anywhere
        </label>
        {where === 'relay' && (
          <>
            <input className="input" value={relay} placeholder="https://music.example.com" aria-label="Relay address" onChange={(e) => setRelay(e.target.value)} />
            <p className="setting-note">
              A small free program that one of you runs on a server. It is in the <code>relay</code> folder of the project, with instructions. It can’t see what you play.
            </p>
          </>
        )}
        <label>
          <input type="radio" name="where" checked={where === 'local'} onChange={() => setWhere('local')} /> This computer, for people on the same network
        </label>
      </div>
      <button className="btn" disabled={busy || (where === 'relay' && !relay.trim())} onClick={() => void openRoom(name, where === 'relay' ? relay : '')}>
        <Users size={15} /> {busy ? 'One moment…' : 'Open a room'}
      </button>
    </>
  )
}

function TogetherDialog(props: { invite?: string }): ReactNode {
  const role = useTogether((s) => s.role)
  return (
    <Modal
      title="Listen together"
      onClose={closeModal}
      footer={
        role === 'none' ? undefined : (
          <>
            <button
              className="btn danger"
              onClick={() => {
                leaveRoom()
                closeModal()
              }}
            >
              {role === 'host' ? 'Close the room' : 'Leave'}
            </button>
            <button className="btn" onClick={closeModal}>
              Done
            </button>
          </>
        )
      }
    >
      {role === 'none' ? <Lobby invite={props.invite} /> : <Room />}
    </Modal>
  )
}

/** With an invite, the dialog opens ready to join; joining still takes a click. */
export const openTogether = (invite?: string): void => openModal(<TogetherDialog invite={invite} />)
