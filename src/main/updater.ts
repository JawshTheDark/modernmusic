// Installing a newer version without a trip to the downloads page. Nothing is fetched until the
// user asks for it. The file comes from the project's own GitHub release, and its SHA-512 has to
// match the one published with it.
//
// Copies that can be replaced offer this: the Windows installer's, the AppImage, and the .deb and
// Arch packages, which go through the system's package manager and so ask for the password. A Mac
// only lets an app replace itself when it is signed with a paid Apple certificate, which this one
// isn't, and the portable program is a loose file; those get a link to the release instead.

import { app } from 'electron'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import electronUpdater, { type AppUpdater } from 'electron-updater'
import type { UpdateProgress } from '../shared/types'

const { autoUpdater, DebUpdater, PacmanUpdater } = electronUpdater

/** 'deb' or 'pacman' when this copy came from such a package (the packager leaves a note). */
function packageType(): string | null {
  if (process.platform !== 'linux' || process.env['APPIMAGE']) return null
  try {
    const type = readFileSync(join(process.resourcesPath, 'package-type'), 'utf8').trim()
    return type === 'deb' || type === 'pacman' ? type : null
  } catch {
    return null
  }
}

// How the packages are installed, in place of the updater's own way. When that fails, which
// includes the user closing the password box, it goes on to try other things that ask again, and
// on Arch one of them refreshes the package lists without upgrading, which can break a system.
type Run = (command: string[]) => unknown
Object.assign(PacmanUpdater, { installWithCommandRunner: (file: string, run: Run) => void run(['pacman', '-U', '--noconfirm', file]) })
Object.assign(DebUpdater, { installWithCommandRunner: (_manager: string, file: string, run: Run) => void run(['apt-get', 'install', '-y', '--allow-downgrades', file]) })

export function canInstallUpdates(): boolean {
  if (!app.isPackaged || !existsSync(join(process.resourcesPath, 'app-update.yml'))) return false
  if (process.platform === 'win32') return !process.env['PORTABLE_EXECUTABLE_FILE']
  return process.platform === 'linux' && (!!process.env['APPIMAGE'] || packageType() !== null)
}

/** Whether a downloaded update is also put in place when the app is closed. */
export const updatesOnQuit = (): boolean => packageType() === null

let ready = false
let busy: Promise<void> | null = null

/** Downloads the newest release, reporting how far along it is. */
export function downloadUpdate(report: (progress: UpdateProgress) => void): Promise<void> {
  if (!canInstallUpdates()) return Promise.reject(new Error('This copy can’t update itself'))
  busy ??= (async () => {
    autoUpdater.autoDownload = false
    // a package needs the password, which would be odd to be asked for on closing the app
    autoUpdater.autoInstallOnAppQuit = updatesOnQuit()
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

/** Puts the new version in place and starts it. `failed` hears if that did not work, in which
 *  case this version simply keeps running. */
export function installUpdate(failed: (message: string) => void): void {
  if (!ready) return
  const updater: AppUpdater = autoUpdater
  updater.once('error', () => failed(packageType() ? 'The update was not installed. It needs your password, and a desktop that can ask for it.' : 'The update could not be installed'))
  updater.quitAndInstall(true, true)
}
