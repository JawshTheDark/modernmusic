// Connect & Remote Control dialog:
//   - Switch playback between This Computer, paired Phones/Tablets, or another Desktop/Surface.
//   - Pair with & control any other Modern Music desktop on the network (e.g. from a Surface).
//   - Share QR code / 6-digit PIN so other phones, tablets, or computers can connect here.

import { useEffect, useState, type ReactNode } from 'react'
import { Check, Copy, KeyRound, Laptop, Link2, Monitor, Power, RefreshCw, Smartphone, Trash2, Unplug, Users, Wifi } from 'lucide-react'
import QRCode from 'qrcode'
import type { RemoteInfo } from '../../../shared/types'
import { errText } from '../lib/api'
import { cx } from '../lib/util'
import { useLibrary } from '../state/library'
import {
  connectPeerDesktop,
  disconnectPeerDesktop,
  forgetPeerDesktop,
  importPeerSession,
  pairPeerDesktop,
  pairPeerUri,
  refreshPeerDiscovery,
  switchOutputTarget,
  useRemote,
  wakePeerDesktop
} from '../state/remote'
import { closeModal, openModal, toast } from '../state/ui'
import { Modal } from './Dialogs'
import { Switch } from './Settings'

function QrPreview(props: { value: string }): ReactNode {
  const [svg, setSvg] = useState('')
  useEffect(() => {
    let live = true
    if (!props.value) return
    void QRCode.toString(props.value, {
      type: 'svg',
      margin: 2,
      width: 172,
      color: { dark: '#0a0a0f', light: '#ffffff' }
    })
      .then((markup) => {
        if (live) setSvg(markup)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [props.value])
  if (!svg) return null
  return <div className="remote-qr" aria-label="QR code to pair another device" dangerouslySetInnerHTML={{ __html: svg }} />
}

function ConnectDialog(): ReactNode {
  const storeInfo = useRemote((s) => s.info)
  const peer = useRemote((s) => s.peer)
  const activeTarget = useRemote((s) => s.activeTarget)
  const signedIn = useLibrary((s) => !!s.account?.signedIn)

  const [info, setInfo] = useState<RemoteInfo | null>(storeInfo)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  // Peer pairing inputs (for controlling another desktop/Surface)
  const [manualHost, setManualHost] = useState('')
  const [manualPort, setManualPort] = useState('8810')
  const [manualPin, setManualPin] = useState('')
  const [pairTargetLabel, setPairTargetLabel] = useState<string | null>(null)
  const [pairServerId, setPairServerId] = useState<string | undefined>(undefined)
  const [uriInput, setUriInput] = useState('')

  useEffect(() => {
    setInfo(storeInfo)
  }, [storeInfo])

  useEffect(() => {
    void window.api.remote.info().then(setInfo).catch(() => undefined)
    void refreshPeerDiscovery().catch(() => undefined)
  }, [])

  const runServer = async (job: Promise<RemoteInfo>): Promise<void> => {
    setBusy(true)
    try {
      const next = await job
      setInfo(next)
      useRemote.setState({ info: next })
    } catch (err) {
      toast(errText(err), { kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const runPeer = async (job: Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await job
      setManualPin('')
      setUriInput('')
    } catch (err) {
      toast(errText(err), { kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const onlineDevices = info?.devices.filter((d) => d.connected || d.id === activeTarget) ?? []
  const peerConnected = peer?.status === 'connected' && !!peer.connectedServerId
  const controllingPeer = activeTarget.startsWith('peer:')

  return (
    <Modal title="Connect & Remote Control" onClose={closeModal} wide>
      <div className="remote-section">
        <div className="remote-head">
          <div>
            <h3>Where music plays</h3>
            <p className="setting-note">
              Play on this computer, hand off to a paired phone/tablet or another PC, or switch to remote-control another computer on your network.
            </p>
          </div>
        </div>

        <div className="remote-targets">
          <button
            className={cx('remote-target', activeTarget === 'desktop' && 'active')}
            onClick={() => void switchOutputTarget('desktop', true)}
          >
            <Laptop size={18} />
            <div className="remote-target-text">
              <div className="remote-target-name">This Computer ({info?.serverName ?? 'Desktop'})</div>
              <div className="remote-target-sub">
                {activeTarget === 'desktop'
                  ? 'Currently playing here'
                  : 'Take over here — move queue & song position to this computer'}
              </div>
            </div>
            {activeTarget === 'desktop' ? <span className="remote-pill">Active</span> : <span className="remote-pill ghost">Take over</span>}
          </button>

          {peerConnected && peer && (
            <button
              className={cx('remote-target', controllingPeer && 'active')}
              onClick={() => void switchOutputTarget('peer', true)}
            >
              <Monitor size={18} />
              <div className="remote-target-text">
                <div className="remote-target-name">{peer.connectedServerName ?? 'Remote Computer'}</div>
                <div className="remote-target-sub">
                  {controllingPeer
                    ? 'Synced controller active — pause, queue, lyrics & visualizer work here too'
                    : 'Connected host · Send playback back to this computer'}
                </div>
              </div>
              {controllingPeer ? <span className="remote-pill">Controlling</span> : <span className="remote-pill ghost">Send here</span>}
            </button>
          )}

          {onlineDevices.map((d) => {
            const isTarget = activeTarget === d.id
            const isGuest = d.role === 'guest'
            const track = d.playback && d.playback.index >= 0 ? d.playback.queue[d.playback.index]?.track : undefined
            const Icon = isGuest ? Users : d.platform === 'desktop' ? Monitor : Smartphone
            return (
              <button
                key={d.id}
                className={cx('remote-target', isTarget && 'active')}
                disabled={isGuest}
                onClick={() => { if (!isGuest) void switchOutputTarget(d.id, true) }}
              >
                <Icon size={18} />
                <div className="remote-target-text">
                  <div className="remote-target-name">
                    {d.name} {isGuest && <span className="remote-pill ghost">Guest</span>}
                  </div>
                  <div className="remote-target-sub">
                    {isGuest
                      ? 'Queue-only guest controller · Can add tracks to Play Next / Queue'
                      : isTarget
                      ? !d.connected
                        ? 'Reconnecting over Wi-Fi…'
                        : track
                          ? `Playing “${track.title}”`
                          : `Playback active on this ${d.platform === 'desktop' ? 'computer' : 'device'}`
                      : `Connected · Click to play on this ${d.platform === 'desktop' ? 'computer' : 'device'}`}
                  </div>
                </div>
                {isGuest ? (
                  <span className="remote-pill ghost">Queue only</span>
                ) : isTarget ? (
                  <span className="remote-pill">{d.connected ? 'Active' : 'Reconnecting'}</span>
                ) : (
                  <span className="remote-pill ghost">Online</span>
                )}
              </button>
            )
          })}

          {onlineDevices.length === 0 && !peerConnected && (
            <div className="remote-empty">
              No other device connected yet. Connect to a computer on Wi-Fi below, or scan this computer’s QR / PIN from your phone, tablet, or another PC.
            </div>
          )}
        </div>
      </div>

      <h3 className="setting-group">Control another computer on Wi-Fi</h3>
      <div className="peer-panel">
        <div className="peer-row-head">
          <div className="remote-pair-meta">
            <Wifi size={14} />
            <span>
              {peer?.discovered.length
                ? `Found ${peer.discovered.length} Modern Music computer${peer.discovered.length === 1 ? '' : 's'} on LAN`
                : 'Searching LAN for Modern Music computers…'}
            </span>
          </div>
          <button className="btn small" disabled={busy} onClick={() => void refreshPeerDiscovery()}>
            <RefreshCw size={13} /> Scan
          </button>
        </div>

        {peer && peer.discovered.length > 0 && (
          <div className="remote-devices">
            {peer.discovered.map((host) => (
              <div key={host.serverId ?? `${host.host}:${host.port}`} className="remote-device-row">
                <Monitor size={16} />
                <div className="remote-device-info">
                  <div>{host.displayName}</div>
                  <div className="muted">
                    {host.host}:{host.port}
                  </div>
                </div>
                <button
                  className="btn small primary"
                  disabled={busy}
                  onClick={() => {
                    setManualHost(host.host)
                    setManualPort(String(host.port))
                    setPairTargetLabel(host.displayName)
                    setPairServerId(host.serverId)
                  }}
                >
                  Pair
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="peer-form">
          <div className="peer-form-title">
            {pairTargetLabel ? `Enter 6-digit PIN for ${pairTargetLabel}` : 'Connect by IP address & PIN'}
          </div>
          <div className="peer-inputs">
            <input
              className="input grow"
              placeholder="IP address (e.g. 192.168.1.42)"
              value={manualHost}
              onChange={(e) => {
                setManualHost(e.target.value)
                setPairTargetLabel(null)
                setPairServerId(undefined)
              }}
            />
            <input
              className="input peer-port"
              placeholder="Port"
              value={manualPort}
              onChange={(e) => setManualPort(e.target.value)}
            />
            <input
              className="input peer-pin"
              placeholder="6-digit PIN"
              maxLength={6}
              value={manualPin}
              onChange={(e) => setManualPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <button
              className="btn primary"
              disabled={busy || !manualHost.trim() || manualPin.trim().length !== 6}
              onClick={() =>
                void runPeer(
                  pairPeerDesktop({
                    hosts: [manualHost.trim()],
                    port: Number(manualPort) || 8810,
                    code: manualPin.trim(),
                    serverId: pairServerId,
                    serverName: pairTargetLabel ?? undefined
                  })
                )
              }
            >
              Connect
            </button>
          </div>

          <div className="peer-inputs">
            <input
              className="input grow"
              placeholder="Or paste modernmusic://remote?... pairing link"
              value={uriInput}
              onChange={(e) => setUriInput(e.target.value)}
            />
            <button
              className="btn"
              disabled={busy || !uriInput.trim()}
              onClick={() => void runPeer(pairPeerUri(uriInput.trim()))}
            >
              <Link2 size={14} /> Pair link
            </button>
          </div>

          {peer?.error && <div className="peer-error">{peer.error}</div>}
        </div>

        {peer && peer.saved.length > 0 && (
          <div className="remote-devices">
            {peer.saved.map((h) => {
              const isThisHost = peer.connectedServerId === h.serverId && peer.status === 'connected'
              const isGuestRole = (isThisHost ? peer.hostRole : h.role) === 'guest'
              return (
                <div key={h.serverId} className="remote-device-row">
                  <Monitor size={16} />
                  <div className="remote-device-info">
                    <div>
                      {h.serverName} {isGuestRole && <span className="remote-pill ghost">Guest</span>}
                    </div>
                    <div className="muted">
                      {isThisHost
                        ? isGuestRole
                          ? 'Connected · Guest mode (Play Next / Queue only)'
                          : peer.controlMode === 'remote'
                            ? `Connected · Remote control active`
                            : `Connected · Local playback`
                        : `${h.hosts[0] ?? 'LAN'}:${h.port} · Standalone / offline`}
                    </div>
                  </div>
                  {isThisHost ? (
                    <>
                      {!signedIn && !isGuestRole && (
                        <button
                          className="btn small"
                          disabled={busy}
                          title="Copy YouTube sign-in from this computer so playback works locally too"
                          onClick={() => void runPeer(importPeerSession())}
                        >
                          <KeyRound size={13} /> Import YouTube session
                        </button>
                      )}
                      {!isGuestRole && (
                        <button
                          className="btn small"
                          disabled={busy}
                          onClick={() => void switchOutputTarget(peer.controlMode === 'remote' ? 'desktop' : 'peer', true)}
                        >
                          {peer.controlMode === 'remote' ? 'Take over here' : 'Relinquish'}
                        </button>
                      )}
                      <button className="btn small" disabled={busy} onClick={() => void disconnectPeerDesktop()}>
                        <Unplug size={13} />
                      </button>
                    </>
                  ) : (
                    <>
                      {(h.macs?.length ?? 0) > 0 && (
                        <button
                          className="btn small"
                          disabled={busy}
                          title="Send Wake-on-LAN magic packet to turn this PC on"
                          onClick={() => void runPeer(wakePeerDesktop(h.serverId))}
                        >
                          <Power size={13} /> Wake PC
                        </button>
                      )}
                      <button className="btn small primary" disabled={busy} onClick={() => void runPeer(connectPeerDesktop(h.serverId))}>
                        Connect
                      </button>
                    </>
                  )}
                  <button
                    className="btn small danger"
                    disabled={busy}
                    title="Forget computer"
                    onClick={() => void runPeer(forgetPeerDesktop(h.serverId))}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <h3 className="setting-group">Accept remote connections on this computer</h3>
      <div className="setting">
        <div className="setting-text">
          <div className="setting-title">Allow phones, tablets & other computers to connect</div>
          <div className="setting-note">
            {info?.enabled
              ? info.port > 0
                ? `Advertising on Wi-Fi (port ${info.port}${info.addresses.length ? ` · ${info.addresses[0]}` : ''}).`
                : 'Starting local server…'
              : 'Disabled. Other devices cannot reach this computer.'}
          </div>
        </div>
        <div className="setting-control">
          <Switch label="Allow connections on Wi-Fi" on={info?.enabled ?? true} set={(on) => void runServer(window.api.remote.setEnabled(on))} />
        </div>
      </div>

      {info?.enabled && info.port > 0 && (
        <div className="remote-pair-box">
          <QrPreview value={info.qrPayload} />
          <div className="remote-pair-info">
            <div className="remote-pair-label">6-digit pairing PIN</div>
            <div className="remote-pair-pin-row">
              <span className="remote-pin">{info.code}</span>
              <button
                className="btn small"
                onClick={() => {
                  void navigator.clipboard.writeText(info.code)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
              </button>
              <button className="btn small" disabled={busy} onClick={() => void runServer(window.api.remote.newCode())}>
                <RefreshCw size={14} /> New PIN
              </button>
              <button
                className="btn small"
                title="Copy full modernmusic://remote pairing link"
                onClick={() => {
                  void navigator.clipboard.writeText(info.qrPayload)
                  toast('Pairing link copied')
                }}
              >
                <Link2 size={14} /> Copy link
              </button>
            </div>
            <div className="remote-pair-meta">
              <Wifi size={14} />
              <span>
                {info.addresses.length > 0 ? `${info.addresses.join(', ')} : ${info.port}` : `Port ${info.port}`}
              </span>
            </div>
            <p className="setting-note">
              Open Modern Music on a phone, tablet, or another computer (like a Surface) on the same network and pick this computer, scan the QR, or enter the PIN.
            </p>
          </div>
        </div>
      )}

      <div className="setting">
        <div className="setting-text">
          <div className="setting-title">Party / Guest QR mode (queue-only)</div>
          <div className="setting-note">
            Let friends add songs with Play Next / Add to Queue using a separate Guest PIN & QR, without pause, skip, volume, target takeover, or account access.
          </div>
        </div>
        <div className="setting-control">
          <Switch
            label="Party / Guest QR mode"
            on={info?.guestEnabled ?? false}
            set={(on) => void runServer(window.api.remote.setGuestEnabled(on))}
          />
        </div>
      </div>

      {info?.enabled && info.guestEnabled && info.guestQrPayload && info.guestCode && (
        <div className="remote-pair-box">
          <QrPreview value={info.guestQrPayload} />
          <div className="remote-pair-info">
            <div className="remote-pair-label">Guest / Party queue-only PIN</div>
            <div className="remote-pair-pin-row">
              <span className="remote-pin">{info.guestCode}</span>
              <button
                className="btn small"
                onClick={() => {
                  void navigator.clipboard.writeText(info.guestCode ?? '')
                  toast('Guest PIN copied')
                }}
              >
                <Copy size={14} /> Copy
              </button>
              <button className="btn small" disabled={busy} onClick={() => void runServer(window.api.remote.newGuestCode())}>
                <RefreshCw size={14} /> New PIN
              </button>
              <button
                className="btn small"
                title="Copy full guest pairing link"
                onClick={() => {
                  void navigator.clipboard.writeText(info.guestQrPayload ?? '')
                  toast('Guest pairing link copied')
                }}
              >
                <Link2 size={14} /> Copy link
              </button>
            </div>
            <p className="setting-note">
              Guests can search your library and queue songs onto this PC, while full transport and settings stay locked.
            </p>
          </div>
        </div>
      )}

      <div className="setting">
        <div className="setting-text">
          <div className="setting-title">Share YouTube sign-in with paired devices</div>
          <div className="setting-note">Lets paired phones, tablets, or another computer import your YouTube Music session without prompting each time.</div>
        </div>
        <div className="setting-control">
          <Switch
            label="Share YouTube sign-in with paired devices"
            on={info?.allowSessionSync ?? false}
            set={(on) => void runServer(window.api.remote.setAllowSessionSync(on))}
          />
        </div>
      </div>

      {info && info.devices.length > 0 && (
        <>
          <h3 className="setting-group">Paired devices connected to this PC</h3>
          <div className="remote-devices">
            {info.devices.map((d) => {
              const Icon = d.platform === 'desktop' ? Monitor : Smartphone
              return (
                <div key={d.id} className="remote-device-row">
                  <Icon size={16} />
                  <div className="remote-device-info">
                    <div>
                      {d.name} <span className="muted">({d.platform === 'desktop' ? 'Desktop' : d.platform === 'android' ? 'Android' : 'Device'}{d.role === 'guest' ? ' · Guest' : ''})</span>
                    </div>
                    <div className="muted">
                      {d.connected ? 'Online now' : `Last seen ${new Date(d.lastSeen).toLocaleString()}`}
                    </div>
                  </div>
                  <button
                    className="btn small danger"
                    disabled={busy}
                    title="Forget this device"
                    onClick={() => void runServer(window.api.remote.unpair(d.id))}
                  >
                    <Trash2 size={14} /> Remove
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}
    </Modal>
  )
}

export const openConnect = (): void => openModal(<ConnectDialog />)
