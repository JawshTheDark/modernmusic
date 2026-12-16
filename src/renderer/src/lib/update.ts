// Looking for a newer version. The app asks GitHub what the latest release is and, when that
// is newer than this copy, offers it. Copies that can replace themselves download it and
// restart into it (src/main/updater.ts); the rest open its download page. Either way nothing
// happens until the user says so.

import type { UpdateInfo } from '../../../shared/types'
import { toast } from '../state/ui'
import { errText } from './api'

let getting = false

async function install(found: UpdateInfo): Promise<void> {
  if (getting) return
  getting = true
  const say = (percent: number): void => void toast(`Downloading Modern Music ${found.latest}… ${percent}%`, { sticky: true, id: 'update' })
  say(0)
  const stop = window.api.onEvent((e) => e.type === 'update' && !e.progress.ready && say(e.progress.percent))
  try {
    await window.api.downloadUpdate()
    const later = await window.api.updatesOnQuit()
    toast(`Modern Music ${found.latest} is ready. ${later ? 'It is put in place when you close the app, or now.' : 'Installing it asks for your password.'}`, {
      sticky: true,
      id: 'update',
      action: { label: later ? 'Restart now' : 'Install and restart', run: () => void window.api.installUpdate() }
    })
  } catch (err) {
    toast('The update did not download: ' + errText(err), { sticky: true, id: 'update', kind: 'error', action: { label: 'Open its page', run: () => void window.api.openExternal(found.url) } })
  } finally {
    stop()
    getting = false
  }
}

/** `quiet` is for the check at start-up: it only speaks when there is something newer. */
export async function checkForUpdate(quiet = false): Promise<void> {
  if (getting) return
  try {
    const found = await window.api.checkUpdate()
    if (found.newer) {
      toast(`Modern Music ${found.latest} is available (you have ${found.current})`, {
        sticky: true,
        id: 'update',
        action: found.canInstall ? { label: 'Update', run: () => void install(found) } : { label: 'Get it', run: () => void window.api.openExternal(found.url) }
      })
    } else if (!quiet) toast(`You have the latest version (${found.current})`)
  } catch (err) {
    if (!quiet) toast('Could not check for updates: ' + errText(err), { kind: 'error' })
  }
}
