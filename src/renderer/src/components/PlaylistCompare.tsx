// Compare two playlists: what they share, what each has that the other doesn't, and merge
// them — add one's unique songs to the other, or save the union as a new playlist. All edits
// go through the normal playlist operations, so they're written to YouTube.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import type { PlaylistDetail, Track } from '../../../shared/types'
import { artistNames, plural } from '../lib/util'
import { addToPlaylist, createPlaylist, LIKED, loadPlaylist, useLibrary } from '../state/library'
import { useMeta } from '../state/meta'
import { closeModal, navigate, openModal } from '../state/ui'
import { Spinner } from './Basics'
import { Modal } from './Dialogs'

export function openCompare(): void {
  openModal(<PlaylistCompare />)
}

function useDetail(id: string): { detail: PlaylistDetail | null; loading: boolean } {
  const cached = useLibrary((s) => (id ? s.details[id] : undefined))
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!id || cached) {
      setLoading(false)
      return
    }
    let live = true
    setLoading(true)
    loadPlaylist(id).finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [id, cached])
  return { detail: cached ?? null, loading }
}

function TrackMini(props: { track: Track }): ReactNode {
  return (
    <div className="compare-track">
      <span className="compare-track-title" title={props.track.title}>
        {props.track.title}
      </span>
      <span className="compare-track-artist">{artistNames(props.track)}</span>
    </div>
  )
}

function PlaylistCompare(): ReactNode {
  const playlists = useLibrary((s) => s.playlists)
  const details = useLibrary((s) => s.details)
  const hidden = useMeta((s) => s.hidden)
  const signedIn = useLibrary((s) => !!s.account?.signedIn)
  const options = playlists.filter((p) => !hidden.includes(p.id))
  const [aId, setAId] = useState('')
  const [bId, setBId] = useState('')
  const a = useDetail(aId)
  const b = useDetail(bId)

  const titleOf = (id: string): string => (id === LIKED ? 'Liked Music' : (playlists.find((p) => p.id === id)?.title ?? 'playlist'))
  const writable = (id: string): boolean => id === LIKED || details[id]?.editable === true

  const diff = useMemo(() => {
    if (!a.detail || !b.detail) return null
    const aIds = new Set(a.detail.tracks.map((t) => t.videoId))
    const bIds = new Set(b.detail.tracks.map((t) => t.videoId))
    const onlyA = a.detail.tracks.filter((t) => !bIds.has(t.videoId))
    const onlyB = b.detail.tracks.filter((t) => !aIds.has(t.videoId))
    const both = a.detail.tracks.filter((t) => bIds.has(t.videoId))
    const seen = new Set<string>()
    const union: Track[] = []
    for (const t of [...a.detail.tracks, ...b.detail.tracks]) {
      if (!seen.has(t.videoId)) {
        seen.add(t.videoId)
        union.push(t)
      }
    }
    return { onlyA, onlyB, both, union }
  }, [a.detail, b.detail])

  const swap = (): void => {
    setAId(bId)
    setBId(aId)
  }

  const picker = (value: string, onChange: (v: string) => void, other: string): ReactNode => (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose a playlist…</option>
      {options.map((p) => (
        <option key={p.id} value={p.id} disabled={p.id === other}>
          {p.id === LIKED ? 'Liked Music' : p.title}
        </option>
      ))}
    </select>
  )

  const loading = (aId && a.loading) || (bId && b.loading)

  return (
    <Modal
      wide
      title="Compare playlists"
      onClose={closeModal}
      footer={
        <>
          <span className="modal-note">{diff ? `${diff.both.length} shared · ${diff.union.length} combined` : 'Pick two playlists'}</span>
          <button className="btn" onClick={closeModal}>
            Close
          </button>
          <button
            className="btn primary"
            disabled={!diff || !signedIn || diff.union.length === 0}
            onClick={async () => {
              if (!diff) return
              const id = await createPlaylist(`${titleOf(aId)} + ${titleOf(bId)}`, diff.union, 'Merged with Modern Music')
              if (id) {
                closeModal()
                navigate({ name: 'playlist', id })
              }
            }}
          >
            Save union as new playlist
          </button>
        </>
      }
    >
      <div className="compare-pickers">
        {picker(aId, setAId, bId)}
        <button className="icon-btn" aria-label="Swap" title="Swap" disabled={!aId && !bId} onClick={swap}>
          <ArrowLeftRight size={18} />
        </button>
        {picker(bId, setBId, aId)}
      </div>

      {loading && <Spinner label="Loading playlists…" />}

      {diff && (
        <>
          <div className="compare-summary">
            <div className="stat-tile">
              <div className="stat-num">{diff.both.length}</div>
              <div className="stat-label">in both</div>
            </div>
            <div className="stat-tile">
              <div className="stat-num">{diff.onlyA.length}</div>
              <div className="stat-label">only in {titleOf(aId)}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-num">{diff.onlyB.length}</div>
              <div className="stat-label">only in {titleOf(bId)}</div>
            </div>
          </div>

          <div className="compare-cols">
            <div className="compare-col">
              <div className="compare-col-head">
                <h4>Only in {titleOf(aId)}</h4>
                <button className="btn small" disabled={!writable(bId) || diff.onlyA.length === 0} onClick={() => void addToPlaylist(bId, diff.onlyA)}>
                  Add {plural(diff.onlyA.length, 'song')} to {titleOf(bId)}
                </button>
              </div>
              <div className="compare-list">
                {diff.onlyA.length === 0 ? <div className="compare-empty">Nothing unique</div> : diff.onlyA.map((t) => <TrackMini key={t.videoId} track={t} />)}
              </div>
            </div>
            <div className="compare-col">
              <div className="compare-col-head">
                <h4>Only in {titleOf(bId)}</h4>
                <button className="btn small" disabled={!writable(aId) || diff.onlyB.length === 0} onClick={() => void addToPlaylist(aId, diff.onlyB)}>
                  Add {plural(diff.onlyB.length, 'song')} to {titleOf(aId)}
                </button>
              </div>
              <div className="compare-list">
                {diff.onlyB.length === 0 ? <div className="compare-empty">Nothing unique</div> : diff.onlyB.map((t) => <TrackMini key={t.videoId} track={t} />)}
              </div>
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}
