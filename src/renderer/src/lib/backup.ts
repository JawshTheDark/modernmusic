// Export and restore everything that only lives on this computer: folders, tags, smart
// playlists, hidden items and listening history, plus a snapshot of your playlists and their
// order (a record you can inspect, and insurance against a bad bulk edit). Restoring only
// touches local app data — nothing is written to your YouTube account.

import { askConfirm } from '../components/Dialogs'
import { useLibrary } from '../state/library'
import { useMeta } from '../state/meta'
import { toast } from '../state/ui'

interface Backup {
  app: 'modern-music'
  kind: 'backup'
  version: 1
  exportedAt: string
  meta: ReturnType<typeof useMeta.getState>
  library: { playlists: unknown; details: unknown }
}

export async function exportBackup(): Promise<void> {
  const meta = useMeta.getState()
  const lib = useLibrary.getState()
  const bundle: Backup = {
    app: 'modern-music',
    kind: 'backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    meta: { folders: meta.folders, placement: meta.placement, tags: meta.tags, trackTags: meta.trackTags, smart: meta.smart, stats: meta.stats, known: meta.known, hidden: meta.hidden, plays: meta.plays, genres: meta.genres },
    library: { playlists: lib.playlists, details: lib.details }
  }
  try {
    const res = (await window.api.backup('export', bundle)) as { ok: boolean; path?: string }
    if (res?.ok) toast('Backup saved')
  } catch {
    toast('Could not save the backup', { kind: 'error' })
  }
}

export async function importBackup(): Promise<void> {
  let data: Partial<Backup> | null
  try {
    data = (await window.api.backup('import')) as Partial<Backup> | null
  } catch {
    toast('Could not read that file', { kind: 'error' })
    return
  }
  if (!data) return
  if (data.app !== 'modern-music' || !data.meta) {
    toast('That file is not a Modern Music backup', { kind: 'error' })
    return
  }
  const ok = await askConfirm({
    title: 'Restore from backup?',
    body: 'Your folders, tags, smart playlists, hidden items and listening history will be replaced by the backup. Playlists on your YouTube account are not changed.',
    confirm: 'Restore'
  })
  if (!ok) return
  const m = data.meta
  useMeta.setState({
    folders: m.folders ?? [],
    placement: m.placement ?? {},
    tags: m.tags ?? [],
    trackTags: m.trackTags ?? {},
    smart: m.smart ?? [],
    stats: m.stats ?? {},
    known: m.known ?? {},
    hidden: m.hidden ?? [],
    plays: m.plays ?? [],
    genres: m.genres ?? {}
  })
  toast('Backup restored')
}
