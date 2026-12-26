// Settings the main process keeps (see src/main/prefs.ts), mirrored here for the interface.

import { create } from 'zustand'
import type { Prefs } from '../../../shared/types'
import { errText } from '../lib/api'
import { toast } from './ui'

export const usePrefs = create<Prefs>(() => ({
  discord: false,
  discordAppId: '',
  notify: false,
  skipNonMusic: false,
  startWithSystem: false,
  canStartWithSystem: false,
  togetherName: '',
  relay: '',
  guestsControl: true,
  experimentalSongs: true
}))

export async function hydratePrefs(): Promise<void> {
  usePrefs.setState(await window.api.prefs())
}

export async function setPrefs(patch: Partial<Prefs>): Promise<void> {
  usePrefs.setState(patch) // at once, so a switch doesn't lag behind the click
  try {
    usePrefs.setState(await window.api.setPrefs(patch))
  } catch (err) {
    toast('Could not save that setting: ' + errText(err), { kind: 'error' })
    void hydratePrefs()
  }
}
