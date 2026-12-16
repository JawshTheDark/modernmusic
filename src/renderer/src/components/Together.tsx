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
          This room is on your computer. It works for people on the same network, or on a shared VPN such as Tailscale if they swap the address for yours there. Your computer may ask to let Modern Music through its firewall.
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
            <div className="setting-title">Guests share the controls</div>
            <div className="setting-note">Pause, skip, seek, shuffle, and move or remove any song. Without this they can still add songs, and move or remove their own.</div>
          </div>
          <Switch label="Guests share the controls" on={allow} set={allowControl} />
        </div>
      ) : (
        <p className="setting-note">You hear what the host plays. {control ? 'You share the controls: what you pause, skip, move or remove changes for everyone.' : 'You can add songs anywhere in the queue, and move or remove the ones you added.'} Your own queue comes back when you leave.</p>
      )}
    </>
  )
}

function Lobby(props: { invite?: string }): ReactNode {
  const account = useLibrary((s) => s.account?.name)
  const saved = usePrefs()
  const busy = useTogether((s) => s.busy)
  const [name, setName] = useState(saved.togetherName || account?.split(' ')[0] || '')
  const [where, setWhere] = useState<'usual' | 'relay' | 'local'>(/^(https:\/\/)?(listen\.irc\.so\/?)?$/.test(saved.relay) ? 'usual' : saved.relay === 'local' ? 'local' : 'relay')
  const [relay, setRelay] = useState(saved.relay === 'local' ? '' : saved.relay)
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
          <input type="radio" name="where" checked={where === 'usual'} onChange={() => setWhere('usual')} /> Online, for friends anywhere
        </label>
        <label>
          <input type="radio" name="where" checked={where === 'local'} onChange={() => setWhere('local')} /> On this computer, for people on the same network
        </label>
        <label>
          <input type="radio" name="where" checked={where === 'relay'} onChange={() => setWhere('relay')} /> Online, on a relay of your own
        </label>
        {where === 'relay' && (
          <>
            <input className="input" value={relay} placeholder="https://music.example.com" aria-label="Relay address" onChange={(e) => setRelay(e.target.value)} />
            <p className="setting-note">
              A small program you run on a server. It is in the <code>relay</code> folder of the project, with instructions.
            </p>
          </>
        )}
        {where === 'usual' && <p className="setting-note">Rooms go through listen.irc.so. It sees the IP addresses of the people in a room, but what you play and your names are encrypted.</p>}
      </div>
      <button className="btn" disabled={busy || (where === 'relay' && !relay.trim())} onClick={() => void openRoom(name, where === 'usual' ? '' : where === 'local' ? 'local' : relay)}>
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
