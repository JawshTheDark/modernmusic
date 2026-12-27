// The bottom player bar and the queue panel.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AudioLines,
  ChevronsRight,
  Gauge,
  Heart,
  ThumbsDown,
  ListX,
  MicVocal,
  Infinity as InfinityIcon,
  ListMusic,
  ListPlus,
  LoaderCircle,
  Monitor,
  Moon,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Trash2,
  Undo2,
  Volume1,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import { trackMenu } from '../lib/actions'
import { endDrag, getDrag, startDrag } from '../lib/dnd'
import { artistNames, cx, fmtTime, scrollWithin } from '../lib/util'
import { useVolumeWheel } from './VolumeWheel'
import { createPlaylist, setDisliked, setLiked, useLibrary } from '../state/library'
import {
  clearQueue,
  clearUpcoming,
  cycleRepeat,
  insertAt,
  jumpTo,
  moveInQueue,
  next,
  prev,
  removeFromQueue,
  restoreQueue,
  seek,
  setRate,
  setSleep,
  setVolume,
  toggle,
  toggleAutoplay,
  toggleMute,
  toggleShuffle,
  usePlayer
} from '../state/player'
import { navigate, openMenu, openMenuAt, openVisual, toast, toggleQueue, useUI, type MenuItem } from '../state/ui'
import { droppedLinks, openSharedLink } from '../lib/share'
import { useTogether } from '../state/together'
import { switchOutputTarget, useRemote } from '../state/remote'
import { openConnect } from './ConnectDialog'
import { LyricsPanel } from './Lyrics'
import { keyName } from './Shortcuts'
import { openTogether } from './Together'
import { Art } from './Basics'
import { askText } from './Dialogs'

function SeekBar(): ReactNode {
  const time = usePlayer((s) => s.time)
  const duration = usePlayer((s) => s.duration)
  const loaded = usePlayer((s) => s.loaded)
  const ad = usePlayer((s) => s.ad)
  const has = usePlayer((s) => s.index >= 0)
  const [drag, setDrag] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const wheel = useRef<{ to: number; timer?: ReturnType<typeof setTimeout> } | null>(null)

  const at = (clientX: number): number => {
    const rect = bar.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return 0
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration
  }
  const shown = drag ?? time
  const pct = duration > 0 ? Math.min(100, (shown / duration) * 100) : 0
  const enabled = has && duration > 0 && !ad

  // Over the bar the wheel moves through the song, 5 seconds a notch, rather than the volume.
  // The player is only told once the wheel rests.
  const onWheel = (e: React.WheelEvent): void => {
    e.stopPropagation()
    if (!enabled || e.deltaY === 0 || e.ctrlKey || (drag !== null && !wheel.current)) return
    const w = (wheel.current ??= { to: time })
    w.to = Math.max(0, Math.min(duration - 1, w.to - e.deltaY / 20))
    setDrag(w.to)
    clearTimeout(w.timer)
    w.timer = setTimeout(() => {
      wheel.current = null
      seek(w.to)
      setDrag(null)
    }, 250)
  }

  return (
    <div className={cx('seek', !enabled && 'disabled', drag !== null && 'dragging')}>
      <span className="time">{has ? fmtTime(shown) || '0:00' : ''}</span>
      <div
        ref={bar}
        className="seek-track"
        onWheel={onWheel}
        onMouseMove={(e) => enabled && setHover(at(e.clientX))}
        onMouseLeave={() => setHover(null)}
        onPointerDown={(e) => {
          if (!enabled) return
          e.currentTarget.setPointerCapture(e.pointerId)
          setDrag(at(e.clientX))
        }}
        onPointerMove={(e) => drag !== null && setDrag(at(e.clientX))}
        onPointerUp={(e) => {
          if (drag === null) return
          seek(at(e.clientX))
          setDrag(null)
        }}
        onPointerCancel={() => setDrag(null)}
      >
        <div className="seek-rail">
          <div className="seek-loaded" style={{ width: `${Math.min(100, loaded * 100)}%` }} />
          <div className="seek-fill" style={{ width: `${pct}%` }} />
        </div>
        {enabled && (drag ?? hover) !== null && (
          <div className="seek-tip" style={{ left: `${(((drag ?? hover) as number) / duration) * 100}%` }}>
            {fmtTime((drag ?? hover) as number) || '0:00'}
          </div>
        )}
        <div className="seek-knob" style={{ left: `${pct}%` }} />
      </div>
      <span className="time">{ad ? 'Ad' : has ? fmtTime(duration) : ''}</span>
    </div>
  )
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

function SpeedButton(): ReactNode {
  const rate = usePlayer((s) => s.rate)
  const menu: MenuItem[] = SPEEDS.map((r) => ({
    label: r === 1 ? 'Normal' : r + '×',
    checked: Math.abs(r - rate) < 0.001,
    onClick: () => setRate(r)
  }))
  return (
    <button className={cx('icon-btn pb-speed', rate !== 1 && 'active')} title="Playback speed" onClick={(e) => openMenuAt(e.currentTarget, menu)}>
      {rate === 1 ? <Gauge size={18} /> : <span className="pb-speed-label">{rate}×</span>}
    </button>
  )
}

const SLEEP_OPTIONS: { label: string; spec: number | 'track' }[] = [
  { label: '15 minutes', spec: 15 },
  { label: '30 minutes', spec: 30 },
  { label: '45 minutes', spec: 45 },
  { label: '1 hour', spec: 60 },
  { label: 'End of this track', spec: 'track' }
]

function SleepButton(): ReactNode {
  const sleepUntil = usePlayer((s) => s.sleepUntil)
  const sleepTrackEnd = usePlayer((s) => s.sleepTrackEnd)
  const [, forceTick] = useState(0)
  const active = sleepUntil !== null || sleepTrackEnd

  useEffect(() => {
    if (sleepUntil === null) return
    const id = setInterval(() => forceTick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [sleepUntil])

  const remaining = sleepUntil ? Math.max(0, Math.ceil((sleepUntil - Date.now()) / 60000)) : 0
  const menu: MenuItem[] = [
    { label: 'Sleep timer', heading: true },
    ...SLEEP_OPTIONS.map((o): MenuItem => ({ label: o.label, checked: o.spec === 'track' ? sleepTrackEnd : false, onClick: () => setSleep(o.spec) })),
    ...(active ? [{ separator: true } as MenuItem, { label: 'Turn off', onClick: () => setSleep(null) } as MenuItem] : [])
  ]
  return (
    <button
      className={cx('icon-btn pb-sleep', active && 'active')}
      title={active ? (sleepTrackEnd ? 'Sleep: at end of track' : `Sleep in ${remaining} min`) : 'Sleep timer'}
      onClick={(e) => openMenuAt(e.currentTarget, menu)}
    >
      <Moon size={17} />
      {sleepUntil !== null && remaining > 0 && <span className="pb-sleep-badge">{remaining}</span>}
    </button>
  )
}

export function PlayerBar(): ReactNode {
  const item = usePlayer((s) => s.queue[s.index])
  const status = usePlayer((s) => s.status)
  const shuffle = usePlayer((s) => s.shuffle)
  const repeat = usePlayer((s) => s.repeat)
  const autoplay = usePlayer((s) => s.autoplay)
  const volume = usePlayer((s) => s.volume)
  const muted = usePlayer((s) => s.muted)
  const ad = usePlayer((s) => s.ad)
  const liked = useLibrary((s) => (item ? !!s.liked[item.track.videoId] : false))
  const disliked = useLibrary((s) => (item ? !!s.disliked[item.track.videoId] : false))
  const queueOpen = useUI((s) => s.queueOpen)
  const remoteTarget = useRemote((s) => s.activeTarget)
  const remoteName = useRemote((s) => s.activeTargetName)
  const remoteKind = useRemote((s) => s.activeTargetKind)
  const remoteOnline = useRemote(
    (s) => (s.info?.devices.some((d) => d.connected) ?? false) || s.peer?.status === 'connected'
  )
  const remoteTargetOnline = useRemote((s) => {
    if (s.activeTarget === 'desktop') return true
    if (s.activeTarget.startsWith('peer:')) return s.peer?.status === 'connected'
    return s.info?.devices.find((d) => d.id === s.activeTarget)?.connected ?? false
  })
  const remotePeerName = useRemote((s) => (s.peer?.status === 'connected' ? s.peer.connectedServerName : null))
  const allRemoteDevices = useRemote((s) => s.info?.devices)
  const openSwitchMenu = (e: React.MouseEvent): void => {
    const remoteDevices = (allRemoteDevices ?? []).filter((d) => d.connected)
    const items: MenuItem[] = [
      {
        label: 'This Computer (Play / Take over here)',
        checked: remoteTarget === 'desktop',
        onClick: () => void switchOutputTarget('desktop', true)
      }
    ]
    if (remotePeerName) {
      items.push({
        label: `${remoteTarget.startsWith('peer:') ? 'Controlling' : 'Send / Relinquish to'} ${remotePeerName}`,
        checked: remoteTarget.startsWith('peer:'),
        onClick: () => void switchOutputTarget('peer', true)
      })
    }
    for (const d of remoteDevices) {
      items.push({
        label: `${remoteTarget === d.id ? 'Playing on' : 'Send to'} ${d.name}`,
        checked: remoteTarget === d.id,
        onClick: () => void switchOutputTarget(d.id, true)
      })
    }
    items.push({ separator: true }, { label: 'Devices & Remote settings…', onClick: openConnect })
    openMenu(e, items)
  }
  const track = item?.track
  const busy = status === 'loading' || status === 'buffering'
  const playing = status === 'playing' || busy
  const level = muted ? 0 : volume
  const wheel = useVolumeWheel()

  return (
    <footer className="playerbar" onWheel={wheel.onWheel}>
      <div className="pb-left">
        {track ? (
          <>
            <div
              className="pb-nowplaying"
              draggable
              onDragStart={(e) => startDrag(e, { kind: 'tracks', tracks: [track] }, track.title)}
              onDragEnd={endDrag}
              onContextMenu={(e) => openMenu(e, trackMenu([track]))}
              title="Drag to a playlist to add it"
            >
              <Art src={track.thumb} size={56} />
              <div className="pb-text">
              <div className="pb-title" title={track.title}>
                {track.album?.id ? <a onClick={() => navigate({ name: 'album', id: track.album?.id as string })}>{track.title}</a> : track.title}
              </div>
              <div className="pb-artist">
                {ad
                  ? 'Advertisement from YouTube'
                  : track.artists.map((a, i) => (
                      <span key={i}>
                        {i > 0 && ', '}
                        {a.id ? <a onClick={() => navigate({ name: 'artist', id: a.id as string })}>{a.name}</a> : a.name}
                      </span>
                    ))}
              </div>
            </div>
            </div>
            <button className={cx('like', liked && 'on')} aria-label={liked ? 'Remove like' : 'Like'} onClick={() => void setLiked(track, !liked)}>
              <Heart size={17} fill={liked ? 'currentColor' : 'none'} />
            </button>
            <button
              className={cx('like', 'dislike', disliked && 'on')}
              title={disliked ? 'Remove thumbs down' : 'Thumbs down — recommend it less, and skip it'}
              aria-label={disliked ? 'Remove thumbs down' : 'Thumbs down'}
              onClick={() => {
                // like on YouTube Music: a thumbs down on the song that is playing moves on
                if (!disliked) void setDisliked(track, true).then(() => useLibrary.getState().disliked[track.videoId] && next())
                else void setDisliked(track, false)
              }}
            >
              <ThumbsDown size={16} fill={disliked ? 'currentColor' : 'none'} />
            </button>
          </>
        ) : (
          <div className="pb-idle">Pick something to play</div>
        )}
      </div>

      <div className="pb-center">
        <div className="pb-controls">
          <button className={cx('icon-btn', shuffle && 'active')} title="Shuffle" aria-pressed={shuffle} onClick={toggleShuffle}>
            <Shuffle size={17} />
          </button>
          <button className="icon-btn" title="Previous" disabled={!track} onClick={prev}>
            <SkipBack size={19} fill="currentColor" />
          </button>
          <button className="play-main" title={playing ? 'Pause' : 'Play'} disabled={!track} onClick={toggle}>
            {busy ? <LoaderCircle size={20} className="spin" /> : playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>
          <button className="icon-btn" title="Next" disabled={!track} onClick={() => next()}>
            <SkipForward size={19} fill="currentColor" />
          </button>
          <button
            className={cx('icon-btn', repeat !== 'off' && 'active')}
            title={repeat === 'off' ? 'Repeat' : repeat === 'all' ? 'Repeating the queue' : 'Repeating this song'}
            onClick={cycleRepeat}
          >
            {repeat === 'one' ? <Repeat1 size={17} /> : <Repeat size={17} />}
          </button>
        </div>
        <SeekBar />
      </div>

      <div className="pb-right">
        {wheel.note}
        {remoteTarget !== 'desktop' && (
          <button
            className="remote-bar-pill"
            title={
              (remoteKind === 'desktop' ? 'Remote desktop connected' : 'Playing on device') +
              ' — click for Devices, right-click to switch'
            }
            onClick={openConnect}
            onContextMenu={openSwitchMenu}
          >
            {remoteKind === 'desktop' ? <Monitor size={13} /> : <Smartphone size={13} />} {remoteName ?? 'Remote'}
            {!remoteTargetOnline ? ' (reconnecting…)' : ''}
          </button>
        )}
        <button
          className={cx('icon-btn', (remoteOnline || remoteTarget !== 'desktop') && 'active')}
          title={
            remoteTarget !== 'desktop'
              ? `${remoteKind === 'desktop' && remoteTarget.startsWith('peer:') ? 'Controlling' : 'Playing on'} ${remoteName ?? 'remote device'} (right-click to switch)`
              : remoteOnline
                ? 'Device connected — click for Devices, right-click to switch'
                : 'Connect phone, tablet, or another computer'
          }
          aria-label="Connect & Remote Control"
          onClick={openConnect}
          onContextMenu={openSwitchMenu}
        >
          {remoteKind === 'desktop' && remoteTarget !== 'desktop' ? <Monitor size={17} /> : <Smartphone size={17} />}
        </button>
        <button className="icon-btn" title="Mini player" aria-label="Mini player" onClick={() => void window.api.mini('open')}>
          <PictureInPicture2 size={17} />
        </button>
        <button className="icon-btn" title="Visualizer" aria-label="Visualizer" onClick={openVisual}>
          <AudioLines size={18} />
        </button>
        <SpeedButton />
        <SleepButton />
        <button
          className={cx('icon-btn', autoplay && 'active')}
          title={autoplay ? 'Autoplay is on: similar songs keep playing when the queue ends' : 'Autoplay is off'}
          aria-pressed={autoplay}
          onClick={toggleAutoplay}
        >
          <InfinityIcon size={18} />
        </button>
        <button className="icon-btn" title={muted ? 'Unmute' : 'Mute'} onClick={toggleMute}>
          {level === 0 ? <VolumeX size={18} /> : level < 50 ? <Volume1 size={18} /> : <Volume2 size={18} />}
        </button>
        <input
          className="volume"
          type="range"
          min={0}
          max={100}
          value={level}
          aria-label="Volume"
          title="Volume — or scroll anywhere on this bar"
          style={{ '--pct': `${level}%` } as React.CSSProperties}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
        <button className={cx('icon-btn', queueOpen && 'active')} title="Queue" aria-pressed={queueOpen} onClick={toggleQueue}>
          <ListMusic size={18} />
        </button>
      </div>
    </footer>
  )
}

export function QueuePanel(): ReactNode {
  const queue = usePlayer((s) => s.queue)
  const index = usePlayer((s) => s.index)
  const playing = usePlayer((s) => s.status === 'playing' || s.status === 'buffering' || s.status === 'loading')
  const signedIn = useLibrary((s) => !!s.account?.signedIn)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const currentUid = queue[index]?.uid
  const lyricsOpen = useUI((s) => s.lyricsOpen)
  const canRestore = usePlayer((s) => s.canRestore)
  const following = useTogether((s) => s.role === 'guest')
  const room = useTogether((s) => (s.role === 'none' ? null : s.away ? 'Reconnecting…' : s.role === 'guest' ? `With ${s.people[0]?.name ?? '…'}` : s.people.length < 2 ? 'Waiting for friends' : `${s.people.length} listening`))

  useEffect(() => {
    scrollWithin(list.current, '.q-item.current', 'nearest')
  }, [currentUid])

  // Something dragged from inside the app is known in full; something dragged in from
  // outside (a link from a browser or a chat) only shows what kind of thing it is until it
  // is dropped.
  const accepts = (e: React.DragEvent): boolean => {
    const kind = getDrag()?.kind
    if (kind) return kind === 'queue' || kind === 'tracks'
    const types = e.dataTransfer.types
    return types.includes('text/uri-list') || types.includes('text/plain')
  }

  const dropLinks = (e: React.DragEvent, position: number): void => {
    setDropAt(null)
    const links = droppedLinks(e.dataTransfer)
    if (links.length === 0) {
      toast('That isn’t a music link this app can open', { kind: 'error' })
      return
    }
    // one after another, so several links land in the order they were dragged
    void (async () => {
      for (let i = 0; i < links.length; i++) await openSharedLink(links[i], 'queue', position + i)
    })()
  }

  const drop = (position: number): void => {
    const d = getDrag()
    setDropAt(null)
    endDrag()
    if (d?.kind === 'tracks') insertAt(d.tracks, position)
    else if (d?.kind === 'queue') {
      const moving = new Set(d.uids)
      let i = position
      while (i < queue.length && moving.has(queue[i].uid)) i++
      moveInQueue(d.uids, i < queue.length ? queue[i].uid : null)
    }
  }

  const upcoming = queue.length - index - 1

  if (lyricsOpen) return <LyricsPanel />

  return (
    <aside className="queue">
      <div className="queue-head">
        <div>
          <h2>Queue</h2>
          {room ? (
            <button className="queue-room" title="Listening together" onClick={() => openTogether()}>
              {room}
            </button>
          ) : (
            <span className="muted">{queue.length === 0 ? 'Empty' : `${upcoming} up next`}</span>
          )}
        </div>
        <div className="queue-actions">
          <button className="icon-btn small" title="Lyrics" aria-label="Lyrics" onClick={() => useUI.setState({ lyricsOpen: true })}>
            <MicVocal size={16} />
          </button>
          <button
            className="icon-btn small"
            title="Save the queue as a playlist"
            disabled={queue.length === 0 || !signedIn}
            onClick={async () => {
              const name = await askText({ title: 'Save queue as playlist', label: 'Name', initial: 'Queue ' + new Date().toLocaleDateString(), confirm: 'Create' })
              if (name) await createPlaylist(name, queue.map((q) => q.track))
            }}
          >
            <ListPlus size={16} />
          </button>
          {canRestore && !following && (
            <button className="icon-btn small" title={`Bring back the last queue (${keyName('Ctrl + Z')})`} aria-label="Bring back the last queue" onClick={() => restoreQueue()}>
              <Undo2 size={16} />
            </button>
          )}
          <button className="icon-btn small" title="Clear everything after this song" disabled={upcoming <= 0} onClick={clearUpcoming}>
            <Trash2 size={16} />
          </button>
          <button className="icon-btn small" title="Clear the whole queue" aria-label="Clear the whole queue" disabled={queue.length === 0} onClick={clearQueue}>
            <ListX size={16} />
          </button>
          <button className="icon-btn small q-collapse" title="Collapse queue" aria-label="Collapse queue" onClick={toggleQueue}>
            <ChevronsRight size={16} />
          </button>
        </div>
      </div>

      <div
        ref={list}
        className="queue-list"
        onDragOver={(e) => {
          if (!accepts(e)) return
          e.preventDefault()
          if (!getDrag()) e.dataTransfer.dropEffect = 'copy'
          if (e.target === e.currentTarget || queue.length === 0) setDropAt(queue.length)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
        }}
        onDrop={(e) => {
          if (!accepts(e)) return
          e.preventDefault()
          if (getDrag()) drop(dropAt ?? queue.length)
          else dropLinks(e, dropAt ?? queue.length)
        }}
      >
        {queue.length === 0 && <div className="queue-empty">Songs you play show up here. Drag songs in — or a YouTube link from your browser — or use “Play next” and “Add to queue”.</div>}
        {queue.map((q, i) => (
          <div
            key={q.uid}
            className={cx('q-item', i === index && 'current', i < index && 'played', dropAt === i && 'drop-before', dropAt === i + 1 && i === queue.length - 1 && 'drop-after')}
            draggable
            onDoubleClick={() => jumpTo(q.uid)}
            onContextMenu={(e) =>
              openMenu(e, [
                { label: 'Play now', icon: <Play size={15} />, onClick: () => jumpTo(q.uid) },
                { label: 'Remove from queue', icon: <X size={15} />, onClick: () => removeFromQueue([q.uid]) },
                { separator: true },
                ...trackMenu([q.track]).slice(3)
              ])
            }
            onDragStart={(e) => startDrag(e, { kind: 'queue', uids: [q.uid] }, q.track.title)}
            onDragEnd={() => {
              endDrag()
              setDropAt(null)
            }}
            onDragOver={(e) => {
              if (!accepts(e)) return
              e.preventDefault()
              e.stopPropagation()
              if (!getDrag()) e.dataTransfer.dropEffect = 'copy'
              const rect = e.currentTarget.getBoundingClientRect()
              const position = e.clientY < rect.top + rect.height / 2 ? i : i + 1
              if (position !== dropAt) setDropAt(position)
            }}
          >
            <button className="q-art" aria-label={'Play ' + q.track.title} onClick={() => (i === index ? toggle() : jumpTo(q.uid))}>
              <Art src={q.track.thumb} size={40} />
              <span className="q-play">
                {i === index && playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
              </span>
            </button>
            <div className="q-text">
              <div className="q-title" title={q.track.title}>
                {q.track.title}
              </div>
              <div className="q-sub">
                {q.auto && <span className="q-auto">Autoplay</span>}
                {room && q.by && (
                  <span className="q-auto" title={`Added by ${q.by.name}`}>
                    {q.by.name}
                  </span>
                )}
                {artistNames(q.track)}
              </div>
            </div>
            <span className="q-dur">{fmtTime(q.track.duration)}</span>
            <button className="icon-btn small q-remove" aria-label="Remove from queue" onClick={() => removeFromQueue([q.uid])}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </aside>
  )
}
