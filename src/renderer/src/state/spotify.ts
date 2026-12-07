// Whether Modern Music is connected to the user's Spotify account (through their own
// developer app). Only the connection status lives here; nothing from Spotify is stored.

import { create } from 'zustand'
import type { SpotifyStatus } from '../../../shared/types'
import { spotify } from '../lib/api'

export const useSpotify = create<{ status: SpotifyStatus | null }>(() => ({ status: null }))

export const setSpotifyStatus = (status: SpotifyStatus): void => useSpotify.setState({ status })

export async function refreshSpotify(): Promise<void> {
  try {
    setSpotifyStatus(await spotify.status())
  } catch {
    /* leave the status unknown */
  }
}

export const spotifyConnected = (): boolean => !!useSpotify.getState().status?.connected
