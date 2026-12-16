// Turning the mouse wheel over the player bar, or anywhere on the visualizer, changes the
// volume, with the new level shown for a moment.

import { useEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react'
import { setVolume, usePlayer } from '../state/player'

/** One notch of an ordinary wheel reports about 100 pixels, so this makes a notch 5%. A touchpad
 *  reports many small steps, which are saved up until they come to a whole percent. */
const PIXELS_PER_PERCENT = 20

export function useVolumeWheel(): { onWheel: (e: WheelEvent) => void; note: ReactNode } {
  const [shown, setShown] = useState(false)
  const volume = usePlayer((s) => (s.muted ? 0 : s.volume))
  const pending = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const onWheel = (e: WheelEvent): void => {
    if (e.ctrlKey || e.deltaY === 0) return
    const up = -(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) // deltaMode 1 counts lines
    if (up * pending.current < 0) pending.current = 0 // turned round: start afresh
    pending.current += up
    const percent = Math.trunc(pending.current / PIXELS_PER_PERCENT)
    if (percent === 0) return
    pending.current -= percent * PIXELS_PER_PERCENT
    const s = usePlayer.getState()
    // While muted the level is nothing: turning up starts from there instead of leaping back to
    // the old volume, and turning down leaves the old volume alone for when it is unmuted.
    if (!s.muted) setVolume(s.volume + percent)
    else if (percent > 0) setVolume(percent)
    setShown(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setShown(false), 1200)
  }
  return { onWheel, note: shown && <div className="volume-note">{volume}%</div> }
}
