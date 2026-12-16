// Installing a newer version without a trip to the downloads page. Nothing is fetched until the
// user asks for it. The file comes from the project's own GitHub release, and its SHA-512 has to
// match the one published with it.
//
// Only copies that can replace themselves offer this: the Windows installer's and the AppImage.
// A Mac only lets an app replace itself when it is signed with a paid Apple certificate, which this
// one isn't. The portable program is a loose file, and .deb and Arch packages belong to the system's package
// manager, so those get a link to the release instead.

import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import electronUpdater from 'electron-updater'
import type { UpdateProgress } from '../shared/types'

const { autoUpdater } = electronUpdater

export function canInstallUpdates(): boolean {
  if (!app.isPackaged || !existsSync(join(process.resourcesPath, 'app-update.yml'))) return false
  if (process.platform === 'win32') return !process.env['PORTABLE_EXECUTABLE_FILE']
  return process.platform === 'linux' && !!process.env['APPIMAGE']
}

let ready = false
let busy: Promise<void> | null = null

/** Downloads the newest release, reporting how far along it is. */
export function downloadUpdate(report: (progress: UpdateProgress) => void): Promise<void> {
  if (!canInstallUpdates()) return Promise.reject(new Error('This copy can’t update itself'))
  busy ??= (async () => {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.logger = null
    const progress = (p: { percent: number }): void => report({ percent: Math.round(p.percent), ready: false })
    autoUpdater.on('download-progress', progress)
    try {
      const found = await autoUpdater.checkForUpdates()
      if (!found?.isUpdateAvailable) throw new Error('There is nothing newer to install')
      await autoUpdater.downloadUpdate()
      ready = true
      report({ percent: 100, ready: true })
    } finally {
      autoUpdater.off('download-progress', progress)
      busy = null
    }
  })()
  return busy
}

/** Closes the app, puts the new version in place and starts it. */
export function installUpdate(): void {
  if (ready) autoUpdater.quitAndInstall(true, true)
}
