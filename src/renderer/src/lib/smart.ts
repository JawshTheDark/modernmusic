// Smart playlists: rules evaluated over every song the app knows about (all of the user's
// playlists, plus anything they have tagged or played).

import type { PlaylistDetail, PlaylistSummary, Track } from '../../../shared/types'
import type { Rule, RuleField, SmartPlaylist, Stat } from '../state/meta'
import { artistNames } from './util'

export interface LibraryIndex {
  tracks: Track[]
  /** videoId -> ids of the playlists that contain it */
  membership: Map<string, Set<string>>
}

export function buildIndex(playlists: PlaylistSummary[], details: Record<string, PlaylistDetail>, known: Record<string, Track>): LibraryIndex {
  const byId = new Map<string, Track>()
  const membership = new Map<string, Set<string>>()
  for (const p of playlists) {
    for (const t of details[p.id]?.tracks ?? []) {
      if (t.unavailable) continue
      const existing = byId.get(t.videoId)
      if (!existing || (existing.duration === undefined && t.duration !== undefined)) {
        const { setVideoId: _drop, ...bare } = t
        byId.set(t.videoId, bare)
      }
      let set = membership.get(t.videoId)
      if (!set) membership.set(t.videoId, (set = new Set()))
      set.add(p.id)
    }
  }
  for (const t of Object.values(known)) if (!byId.has(t.videoId)) byId.set(t.videoId, t)
  return { tracks: [...byId.values()], membership }
}

export interface RuleContext {
  trackTags: Record<string, string[]>
  stats: Record<string, Stat>
  liked: Record<string, true>
}

export interface OpDef {
  id: string
  label: string
  /** what kind of value editor the rule needs */
  input: 'text' | 'number' | 'tag' | 'playlist' | 'none'
  unit?: string
}

export const FIELDS: { id: RuleField; label: string; ops: OpDef[] }[] = [
  {
    id: 'title',
    label: 'Title',
    ops: [
      { id: 'contains', label: 'contains', input: 'text' },
      { id: 'notContains', label: 'does not contain', input: 'text' },
      { id: 'is', label: 'is exactly', input: 'text' }
    ]
  },
  {
    id: 'artist',
    label: 'Artist',
    ops: [
      { id: 'contains', label: 'contains', input: 'text' },
      { id: 'notContains', label: 'does not contain', input: 'text' },
      { id: 'is', label: 'is exactly', input: 'text' }
    ]
  },
  {
    id: 'album',
    label: 'Album',
    ops: [
      { id: 'contains', label: 'contains', input: 'text' },
      { id: 'notContains', label: 'does not contain', input: 'text' },
      { id: 'is', label: 'is exactly', input: 'text' }
    ]
  },
  {
    id: 'tag',
    label: 'Tag',
    ops: [
      { id: 'has', label: 'is', input: 'tag' },
      { id: 'hasNot', label: 'is not', input: 'tag' },
      { id: 'any', label: 'has any tag', input: 'none' },
      { id: 'none', label: 'has no tags', input: 'none' }
    ]
  },
  {
    id: 'playlist',
    label: 'Playlist',
    ops: [
      { id: 'in', label: 'includes it', input: 'playlist' },
      { id: 'notIn', label: 'does not include it', input: 'playlist' },
      { id: 'none', label: 'is in no playlist', input: 'none' }
    ]
  },
  {
    id: 'liked',
    label: 'Liked',
    ops: [
      { id: 'yes', label: 'is liked', input: 'none' },
      { id: 'no', label: 'is not liked', input: 'none' }
    ]
  },
  {
    id: 'plays',
    label: 'Plays here',
    ops: [
      { id: 'gt', label: 'more than', input: 'number', unit: 'plays' },
      { id: 'lt', label: 'fewer than', input: 'number', unit: 'plays' },
      { id: 'never', label: 'never played', input: 'none' }
    ]
  },
  {
    id: 'lastPlayed',
    label: 'Last played',
    ops: [
      { id: 'within', label: 'in the last', input: 'number', unit: 'days' },
      { id: 'notWithin', label: 'not in the last', input: 'number', unit: 'days' }
    ]
  },
  {
    id: 'duration',
    label: 'Length',
    ops: [
      { id: 'lt', label: 'shorter than', input: 'number', unit: 'min' },
      { id: 'gt', label: 'longer than', input: 'number', unit: 'min' }
    ]
  },
  {
    id: 'explicit',
    label: 'Explicit',
    ops: [
      { id: 'yes', label: 'is explicit', input: 'none' },
      { id: 'no', label: 'is not explicit', input: 'none' }
    ]
  }
]

export const fieldDef = (field: RuleField): (typeof FIELDS)[number] => FIELDS.find((f) => f.id === field) ?? FIELDS[0]
export const opDef = (rule: Rule): OpDef => fieldDef(rule.field).ops.find((o) => o.id === rule.op) ?? fieldDef(rule.field).ops[0]

const DAY = 24 * 60 * 60 * 1000

function matches(rule: Rule, t: Track, index: LibraryIndex, ctx: RuleContext): boolean {
  const value = rule.value.trim().toLowerCase()
  const number = Number(rule.value) || 0
  const textOp = (haystack: string): boolean => {
    const h = haystack.toLowerCase()
    if (rule.op === 'is') return h === value
    if (rule.op === 'notContains') return !value || !h.includes(value)
    return !value || h.includes(value)
  }
  switch (rule.field) {
    case 'title':
      return textOp(t.title)
    case 'artist':
      return textOp(artistNames(t))
    case 'album':
      return textOp(t.album?.name ?? '')
    case 'tag': {
      const tags = ctx.trackTags[t.videoId] ?? []
      if (rule.op === 'any') return tags.length > 0
      if (rule.op === 'none') return tags.length === 0
      return rule.op === 'hasNot' ? !tags.includes(rule.value) : tags.includes(rule.value)
    }
    case 'playlist': {
      const lists = index.membership.get(t.videoId)
      if (rule.op === 'none') return !lists || lists.size === 0
      const inIt = !!lists && lists.has(rule.value)
      return rule.op === 'notIn' ? !inIt : inIt
    }
    case 'liked':
      return rule.op === 'no' ? !ctx.liked[t.videoId] : !!ctx.liked[t.videoId]
    case 'plays': {
      const plays = ctx.stats[t.videoId]?.plays ?? 0
      if (rule.op === 'never') return plays === 0
      return rule.op === 'lt' ? plays < number : plays > number
    }
    case 'lastPlayed': {
      const last = ctx.stats[t.videoId]?.last ?? 0
      const recent = last > 0 && Date.now() - last <= number * DAY
      return rule.op === 'notWithin' ? !recent : recent
    }
    case 'duration': {
      if (t.duration === undefined) return false
      return rule.op === 'gt' ? t.duration > number * 60 : t.duration < number * 60
    }
    case 'explicit':
      return rule.op === 'no' ? !t.explicit : !!t.explicit
  }
}

// A fixed per-launch seed keeps "random" order stable while the user looks at the list.
const seed = Math.floor(Math.random() * 1e9)
const hash = (s: string): number => {
  let h = seed
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0
  return h
}

export function evaluate(playlist: SmartPlaylist, index: LibraryIndex, ctx: RuleContext): Track[] {
  const rules = playlist.rules
  const out = index.tracks.filter((t) => {
    if (rules.length === 0) return true
    return playlist.match === 'any' ? rules.some((r) => matches(r, t, index, ctx)) : rules.every((r) => matches(r, t, index, ctx))
  })
  const text = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' })
  const compare: Record<SmartPlaylist['sort'], (a: Track, b: Track) => number> = {
    title: (a, b) => text(a.title, b.title),
    artist: (a, b) => text(artistNames(a), artistNames(b)) || text(a.album?.name ?? '', b.album?.name ?? '') || text(a.title, b.title),
    album: (a, b) => text(a.album?.name ?? '', b.album?.name ?? '') || text(a.title, b.title),
    duration: (a, b) => (a.duration ?? 0) - (b.duration ?? 0),
    plays: (a, b) => (ctx.stats[a.videoId]?.plays ?? 0) - (ctx.stats[b.videoId]?.plays ?? 0),
    lastPlayed: (a, b) => (ctx.stats[a.videoId]?.last ?? 0) - (ctx.stats[b.videoId]?.last ?? 0),
    random: (a, b) => hash(a.videoId) - hash(b.videoId)
  }
  out.sort(compare[playlist.sort])
  if (playlist.desc) out.reverse()
  return playlist.limit > 0 ? out.slice(0, playlist.limit) : out
}

export function describe(playlist: SmartPlaylist, tagName: (id: string) => string, playlistName: (id: string) => string): string {
  if (playlist.rules.length === 0) return 'Every song in your library'
  const parts = playlist.rules.map((r) => {
    const field = fieldDef(r.field)
    const op = opDef(r)
    if (op.input === 'none') return op.label
    const value = op.input === 'tag' ? tagName(r.value) : op.input === 'playlist' ? `“${playlistName(r.value)}”` : op.input === 'number' ? `${r.value || 0} ${op.unit ?? ''}`.trim() : `“${r.value}”`
    if (r.field === 'tag') return `tag ${op.label} ${value}`
    if (r.field === 'playlist') return `${value} ${op.label}`
    return `${field.label.toLowerCase()} ${op.label} ${value}`
  })
  return parts.join(playlist.match === 'any' ? ' or ' : ' and ')
}
