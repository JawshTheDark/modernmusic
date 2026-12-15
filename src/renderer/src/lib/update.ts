// Looking for a newer version. The app asks GitHub what the latest release is and, when that
// is newer than this copy, says so and offers to open its download page. Nothing is downloaded
// or installed by the app itself.

import { toast } from '../state/ui'

/** `quiet` is for the check at start-up: it only speaks when there is something newer. */
export async function checkForUpdate(quiet = false): Promise<void> {
  try {
    const found = await window.api.checkUpdate()
    if (found.newer) {
      toast(`Modern Music ${found.latest} is available (you have ${found.current})`, {
        sticky: true,
        id: 'update',
        action: { label: 'Get it', run: () => void window.api.openExternal(found.url) }
      })
    } else if (!quiet) toast(`You have the latest version (${found.current})`)
  } catch (err) {
    if (!quiet) toast('Could not check for updates: ' + (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)), { kind: 'error' })
  }
}
