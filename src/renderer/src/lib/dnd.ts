// What is being dragged. Browsers hide drag data until the drop, so the payload is kept
// here for drop targets to inspect while the pointer is still moving.

import type { Track } from '../../../shared/types'

export type DragPayload =
  | { kind: 'tracks'; tracks: Track[]; playlistId?: string; keys?: string[] }
  | { kind: 'queue'; uids: string[] }
  | { kind: 'sidebar'; key: string }

let payload: DragPayload | null = null

export const getDrag = (): DragPayload | null => payload

export function startDrag(event: React.DragEvent, data: DragPayload, label: string): void {
  payload = data
  event.dataTransfer.effectAllowed = 'copyMove'
  event.dataTransfer.setData('text/plain', label)
  const ghost = document.createElement('div')
  ghost.className = 'drag-ghost'
  ghost.textContent = label
  document.body.appendChild(ghost)
  event.dataTransfer.setDragImage(ghost, 14, 14)
  setTimeout(() => ghost.remove(), 0)
}

export function endDrag(): void {
  payload = null
}
