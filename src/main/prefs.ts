// The choices made in Settings that the main process needs to know about, kept apart from the
// interface's own documents because this process acts on them before a window exists.

import { app } from 'electron'
import { mkdirSync, promises as fs, readFileSync, renameSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import type { Prefs } from '../shared/types'

/** A development switch; a packaged copy ignores them all. */
export const devEnv = (name: string): string | undefined => (app.isPackaged ? undefined : process.env[name])

export interface Box {
  x: number
  y: number
  width: number
  height: number
}
interface Saved extends Omit<Prefs, 'startWithSystem' | 'canStartWithSystem'> {
  window?: Box & { maximized?: boolean }
  mini?: Box
}

const DEFAULTS: Saved = { discord: false, discordAppId: '', notify: false, skipNonMusic: false, togetherName: '', relay: '', guestsControl: true, experimentalSongs: true }
const file = (): string => join(app.getPath('userData'), 'data', 'prefs.json')
let saved: Saved | null = null

export function prefs(): Saved {
  if (saved) return saved
  try {
    saved = { ...DEFAULTS, ...(JSON.parse(readFileSync(file(), 'utf8')) as Partial<Saved>) }
  } catch {
    saved = { ...DEFAULTS }
  }
  return saved
}

export function savePrefs(patch: Partial<Saved>): void {
  saved = { ...prefs(), ...patch }
  try {
    mkdirSync(dirname(file()), { recursive: true })
    writeFileSync(file() + '.tmp', JSON.stringify(saved, null, 2))
    renameSync(file() + '.tmp', file())
  } catch {
    /* a full or read-only disk: the choice still holds until the app closes */
  }
}

// ---- starting with the computer ----

/** What the system should run. The portable build unpacks itself somewhere new each time and an
 *  AppImage is mounted somewhere new, so for those it is the file the user actually has. */
const program = (): string => process.env['PORTABLE_EXECUTABLE_FILE'] ?? process.env['APPIMAGE'] ?? process.execPath
const autostartFile = (): string => join(process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'autostart', 'modern-music.desktop')
export const WITH_SYSTEM = '--with-system'

async function startsWithSystem(): Promise<boolean> {
  if (!app.isPackaged) return false
  if (process.platform === 'linux') {
    return fs.access(autostartFile()).then(
      () => true,
      () => false
    )
  }
  if (process.platform === 'darwin') return app.getLoginItemSettings().openAtLogin
  return app.getLoginItemSettings({ path: program(), args: [WITH_SYSTEM] }).openAtLogin
}

async function setStartWithSystem(on: boolean): Promise<void> {
  if (!app.isPackaged) return // a development run would register the bare Electron program
  if (process.platform !== 'linux') {
    app.setLoginItemSettings(process.platform === 'darwin' ? { openAtLogin: on } : { openAtLogin: on, path: program(), args: [WITH_SYSTEM] })
    return
  }
  if (!on) return fs.rm(autostartFile(), { force: true })
  const quoted = '"' + program().replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%') + '"'
  await fs.mkdir(dirname(autostartFile()), { recursive: true })
  await fs.writeFile(autostartFile(), `[Desktop Entry]\nType=Application\nName=Modern Music\nExec=${quoted} ${WITH_SYSTEM}\nX-GNOME-Autostart-enabled=true\n`)
}

// ---- what the interface sees and may change ----

export async function publicPrefs(): Promise<Prefs> {
  const { discord, discordAppId, notify, skipNonMusic, togetherName, relay, guestsControl, experimentalSongs } = prefs()
  return { discord, discordAppId, notify, skipNonMusic, togetherName, relay, guestsControl, experimentalSongs, startWithSystem: await startsWithSystem(), canStartWithSystem: app.isPackaged }
}

export async function changePrefs(raw: unknown): Promise<Prefs> {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const patch: Partial<Saved> = {}
  for (const key of ['discord', 'notify', 'skipNonMusic', 'guestsControl', 'experimentalSongs'] as const) {
    const value = p[key]
    if (typeof value === 'boolean') patch[key] = value
  }
  if (typeof p.discordAppId === 'string') patch.discordAppId = p.discordAppId.replace(/\D/g, '').slice(0, 24)
  if (typeof p.togetherName === 'string') patch.togetherName = p.togetherName.trim().slice(0, 40)
  if (typeof p.relay === 'string') patch.relay = p.relay.trim().slice(0, 300)
  if (Object.keys(patch).length > 0) savePrefs(patch)
  if (typeof p.startWithSystem === 'boolean') await setStartWithSystem(p.startWithSystem)
  return publicPrefs()
}
