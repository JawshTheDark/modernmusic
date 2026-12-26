// Menus and actions shared by every place that shows songs, albums or playlists.

import {
  CirclePlus,
  Copy,
  Disc3,
  ExternalLink,
  Heart,
  HeartOff,
  ThumbsDown,
  ListEnd,
  ListPlus,
  ListStart,
  Play,
  Plus,
  Radio,
  Share2,
  Shuffle,
  Tag as TagIcon,
  Trash2,
  User
} from 'lucide-react'
import type { Card, Track } from '../../../shared/types'
import { askText } from '../components/Dialogs'
import { addToPlaylist, createPlaylist, editablePlaylists, LIKED, loadPlaylist, removeFromPlaylist, setDisliked, setLiked, useLibrary } from '../state/library'
import { addTag, setGenre, setTag, useMeta } from '../state/meta'
import { addToQueue, playNext, playTracks, startMix } from '../state/player'
import { navigate, toast, type MenuItem } from '../state/ui'
import { errText, yt } from './api'
import { openInSpotify, shareTrack } from './share'
import { spotifyConnected } from '../state/spotify'

const I = 15

export async function newPlaylistFrom(tracks: Track[]): Promise<void> {
  const name = await askText({ title: 'New playlist', label: 'Name', placeholder: 'My playlist', confirm: 'Create' })
  if (name) await createPlaylist(name, tracks)
}

export function playlistSubmenu(tracks: Track[]): MenuItem[] {
  const lists = editablePlaylists()
  return [
    { label: 'New playlist…', icon: <Plus size={I} />, onClick: () => void newPlaylistFrom(tracks) },
    ...(lists.length ? [{ separator: true } as MenuItem] : []),
    ...lists.map((p): MenuItem => ({ label: p.title, onClick: () => void addToPlaylist(p.id, tracks) }))
  ]
}

export function tagSubmenu(tracks: Track[]): MenuItem[] {
  const { tags, trackTags } = useMeta.getState()
  const items: MenuItem[] = tags.map((tag) => {
    const all = tracks.every((t) => (trackTags[t.videoId] ?? []).includes(tag.id))
    return { label: tag.name, color: tag.color, checked: all, onClick: () => setTag(tracks, tag.id, !all) }
  })
  if (items.length) items.push({ separator: true })
  items.push({
    label: 'New tag…',
    icon: <Plus size={I} />,
    onClick: async () => {
      const name = await askText({ title: 'New tag', label: 'Tag name', placeholder: 'e.g. workout', confirm: 'Create' })
      if (name) setTag(tracks, addTag(name), true)
    }
  })
  return items
}

/** Copy a link a friend can open: on Spotify, on whatever app they use, or on YouTube Music. */
export function shareSubmenu(track: Track): MenuItem[] {
  return [
    { label: 'Copy link for any app', icon: <Copy size={I} />, hint: 'song.link', onClick: () => void shareTrack(track, 'universal') },
    { label: 'Copy Spotify link', icon: <Copy size={I} />, hint: spotifyConnected() ? 'exact track' : 'search', onClick: () => void shareTrack(track, 'spotify') },
    { label: 'Copy YouTube Music link', icon: <Copy size={I} />, onClick: () => void shareTrack(track, 'youtube') },
    { separator: true },
    { label: 'Open in Spotify', icon: <ExternalLink size={I} />, onClick: () => void openInSpotify(track) }
  ]
}

export function trackMenu(tracks: Track[], ctx: { playlistId?: string; editable?: boolean } = {}): MenuItem[] {
  if (tracks.length === 0) return []
  const one = tracks.length === 1 ? tracks[0] : null
  const liked = one ? !!useLibrary.getState().liked[one.videoId] : false
  const items: MenuItem[] = []
  if (!one) items.push({ label: `${tracks.length} songs selected`, heading: true })
  items.push(
    { label: 'Play now', icon: <Play size={I} />, onClick: () => playTracks(tracks) },
    { label: 'Play next', icon: <ListStart size={I} />, onClick: () => playNext(tracks) },
    { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => addToQueue(tracks) }
  )
  // A mix: one song seeds a radio; several seed a blend drawn from across the selection.
  items.push(
    { label: one ? 'Start radio' : 'Start a mix from these', icon: <Radio size={I} />, onClick: () => void startMix(tracks) },
    { label: 'Add a mix to the queue', icon: <Radio size={I} />, onClick: () => void startMix(tracks, { append: true }) }
  )
  items.push(
    { separator: true },
    { label: 'Add to playlist', icon: <ListPlus size={I} />, children: playlistSubmenu(tracks) },
    { label: 'Tags', icon: <TagIcon size={I} />, children: tagSubmenu(tracks) },
    {
      label: 'Set genre…',
      icon: <TagIcon size={I} />,
      onClick: async () => {
        const curGenre = one ? (useMeta.getState().genres[one.videoId] ?? '') : ''
        const next = await askText({
          title: one ? `Genre for “${one.title}”` : `Genre for ${tracks.length} songs`,
          label: 'Genre (leave blank to clear)',
          initial: curGenre,
          placeholder: 'e.g. Rock, Electronic, Indie Pop',
          confirm: 'Save'
        })
        if (next !== null) setGenre(tracks, next || null)
      }
    }
  )
  if (one) {
    items.push({
      label: liked ? 'Remove like' : 'Like',
      icon: liked ? <HeartOff size={I} /> : <Heart size={I} />,
      onClick: () => void setLiked(one, !liked)
    })
    const disliked = !!useLibrary.getState().disliked[one.videoId]
    items.push({
      label: disliked ? 'Remove thumbs down' : 'Thumbs down',
      icon: <ThumbsDown size={I} />,
      onClick: () => void setDisliked(one, !disliked)
    })
    const album = one.album
    const artist = one.artists.find((a) => a.id)
    if (album?.id || artist) items.push({ separator: true })
    if (album?.id) items.push({ label: 'Go to album', icon: <Disc3 size={I} />, onClick: () => navigate({ name: 'album', id: album.id as string }) })
    if (artist) items.push({ label: 'Go to artist', icon: <User size={I} />, onClick: () => navigate({ name: 'artist', id: artist.id as string }) })
    items.push({ label: 'Share', icon: <Share2 size={I} />, children: shareSubmenu(one) })
  }
  if (ctx.playlistId && (ctx.editable || ctx.playlistId === LIKED)) {
    const id = ctx.playlistId
    items.push(
      { separator: true },
      {
        label: id === LIKED ? 'Remove from liked' : 'Remove from this playlist',
        icon: <Trash2 size={I} />,
        danger: true,
        onClick: () => void removeFromPlaylist(id, tracks)
      }
    )
  }
  return items
}

/** The songs behind a tile, fetched on demand. */
export async function tracksOfCard(card: Card): Promise<Track[]> {
  if (card.kind === 'track') return card.track ? [card.track] : []
  if (card.kind === 'album') return (await yt.album(card.id)).tracks
  if (card.kind === 'artist') return (await yt.artist(card.id)).topSongs
  const detail = await loadPlaylist(card.id)
  if (!detail) throw new Error('Could not load the playlist')
  return detail.tracks
}

export async function playCard(card: Card, mode: 'play' | 'shuffle' | 'next' | 'queue'): Promise<void> {
  try {
    const tracks = await tracksOfCard(card)
    if (mode === 'play') playTracks(tracks)
    else if (mode === 'shuffle') playTracks(tracks, 0, { shuffle: true })
    else if (mode === 'next') playNext(tracks)
    else addToQueue(tracks)
  } catch (err) {
    toast(errText(err), { kind: 'error' })
  }
}

/** Start (or queue) a mix seeded from a playlist, album or artist. */
export async function mixFromCard(card: Card, append = false): Promise<void> {
  try {
    await startMix(await tracksOfCard(card), { append })
  } catch (err) {
    toast(errText(err), { kind: 'error' })
  }
}

export function openCard(card: Card): void {
  if (card.kind === 'album') navigate({ name: 'album', id: card.id })
  else if (card.kind === 'artist') navigate({ name: 'artist', id: card.id })
  else if (card.kind === 'playlist') navigate({ name: 'playlist', id: card.id })
  else void playCard(card, 'play')
}

export function cardMenu(card: Card): MenuItem[] {
  if (card.kind === 'track' && card.track) return trackMenu([card.track])
  const withTracks = (fn: (tracks: Track[]) => void) => async (): Promise<void> => {
    try {
      fn(await tracksOfCard(card))
    } catch (err) {
      toast(errText(err), { kind: 'error' })
    }
  }
  return [
    { label: 'Play', icon: <Play size={I} />, onClick: () => void playCard(card, 'play') },
    { label: 'Shuffle', icon: <Shuffle size={I} />, onClick: () => void playCard(card, 'shuffle') },
    { label: 'Play next', icon: <ListStart size={I} />, onClick: () => void playCard(card, 'next') },
    { label: 'Add to queue', icon: <ListEnd size={I} />, onClick: () => void playCard(card, 'queue') },
    { label: 'Start a mix', icon: <Radio size={I} />, hint: 'radio', onClick: () => void mixFromCard(card) },
    { label: 'Add a mix to the queue', icon: <Radio size={I} />, onClick: () => void mixFromCard(card, true) },
    { separator: true },
    {
      label: card.kind === 'artist' ? 'Save top songs as playlist…' : 'Save as new playlist…',
      icon: <CirclePlus size={I} />,
      onClick: withTracks((tracks) => void createPlaylist(card.title, tracks))
    },
    {
      label: 'Add all to playlist',
      icon: <ListPlus size={I} />,
      children: editablePlaylists().map((p): MenuItem => ({ label: p.title, onClick: withTracks((tracks) => void addToPlaylist(p.id, tracks)) }))
    }
  ]
}

// ---------- folders ----------

import { FolderPlus, FolderX } from 'lucide-react'
import { addFolder, place } from '../state/meta'

/** "Move to folder" choices for a sidebar item ("pl:<id>" or "smart:<id>"). */
export function folderSubmenu(key: string): MenuItem[] {
  const { folders, placement } = useMeta.getState()
  const currentFolder = placement[key]
  return [
    ...folders.map((f): MenuItem => ({ label: f.name, checked: currentFolder === f.id, onClick: () => place(key, f.id) })),
    ...(folders.length ? [{ separator: true } as MenuItem] : []),
    {
      label: 'New folder…',
      icon: <FolderPlus size={I} />,
      onClick: async () => {
        const name = await askText({ title: 'New folder', label: 'Folder name', confirm: 'Create' })
        if (name) place(key, addFolder(name))
      }
    },
    ...(currentFolder ? [{ label: 'Remove from folder', icon: <FolderX size={I} />, onClick: () => place(key, null) } as MenuItem] : [])
  ]
}
