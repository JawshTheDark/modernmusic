import type { ReactNode } from 'react'
import { create } from 'zustand'
import { uid } from '../lib/util'

export type Route =
  | { name: 'home' }
  | { name: 'library' }
  | { name: 'search'; q: string }
  | { name: 'playlist'; id: string }
  | { name: 'album'; id: string }
  | { name: 'artist'; id: string }
  | { name: 'smart'; id: string }
  | { name: 'tag'; id: string }
  | { name: 'recent' }
  | { name: 'songs' }
  | { name: 'stats' }
  | { name: 'dupes' }
  | { name: 'repair' }

export interface MenuItem {
  label?: string
  icon?: ReactNode
  hint?: string
  color?: string
  onClick?: () => void
  children?: MenuItem[]
  danger?: boolean
  checked?: boolean
  disabled?: boolean
  separator?: boolean
  heading?: boolean
}

export interface Toast {
  id: string
  text: string
  kind: 'info' | 'error'
  action?: { label: string; run: () => void }
  sticky?: boolean
}

interface UIState {
  route: Route
  back: Route[]
  forward: Route[]
  queueOpen: boolean
  webVisible: boolean
  paletteOpen: boolean
  visualOpen: boolean
  /** the lyrics are showing where the queue normally is */
  lyricsOpen: boolean
  toasts: Toast[]
  menu: { x: number; y: number; items: MenuItem[] } | null
  modal: ReactNode | null
}

export const useUI = create<UIState>(() => ({
  route: { name: 'home' },
  back: [],
  forward: [],
  queueOpen: true,
  webVisible: false,
  paletteOpen: false,
  visualOpen: false,
  lyricsOpen: false,
  toasts: [],
  menu: null,
  modal: null
}))

const same = (a: Route, b: Route): boolean => JSON.stringify(a) === JSON.stringify(b)

export function navigate(route: Route): void {
  const s = useUI.getState()
  if (same(s.route, route)) return
  useUI.setState({ route, back: [...s.back, s.route].slice(-50), forward: [] })
}

export function goBack(): void {
  const s = useUI.getState()
  const prev = s.back[s.back.length - 1]
  if (!prev) return
  useUI.setState({ route: prev, back: s.back.slice(0, -1), forward: [s.route, ...s.forward] })
}

export function goForward(): void {
  const s = useUI.getState()
  const next = s.forward[0]
  if (!next) return
  useUI.setState({ route: next, back: [...s.back, s.route], forward: s.forward.slice(1) })
}

const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()

export function toast(text: string, options: { kind?: 'info' | 'error'; action?: Toast['action']; sticky?: boolean; id?: string } = {}): string {
  const id = options.id ?? uid()
  const entry: Toast = { id, text, kind: options.kind ?? 'info', action: options.action, sticky: options.sticky }
  useUI.setState((s) => ({ toasts: [...s.toasts.filter((t) => t.id !== id), entry].slice(-4) }))
  clearTimeout(toastTimers.get(id)) // one shown again under the same id gets its full time
  toastTimers.delete(id)
  if (!options.sticky) toastTimers.set(id, setTimeout(() => dismissToast(id), options.action ? 8000 : 4000))
  return id
}

export function dismissToast(id: string): void {
  clearTimeout(toastTimers.get(id))
  toastTimers.delete(id)
  useUI.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}

export function openMenu(event: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[]): void {
  event.preventDefault()
  event.stopPropagation()
  useUI.setState({ menu: { x: event.clientX, y: event.clientY, items } })
}

/** Opens a menu anchored under an element (for "more" buttons). */
export function openMenuAt(element: Element, items: MenuItem[]): void {
  const rect = element.getBoundingClientRect()
  useUI.setState({ menu: { x: rect.left, y: rect.bottom + 4, items } })
}

export const closeMenu = (): void => useUI.setState({ menu: null })
export const openModal = (modal: ReactNode): void => useUI.setState({ modal })
export const closeModal = (): void => useUI.setState({ modal: null })
export const toggleQueue = (): void => useUI.setState((s) => ({ queueOpen: !s.queueOpen }))
export const togglePalette = (): void => useUI.setState((s) => ({ paletteOpen: !s.paletteOpen, menu: null }))
export const closePalette = (): void => useUI.setState({ paletteOpen: false })
export const openVisual = (): void => useUI.setState({ visualOpen: true, menu: null })
export const closeVisual = (): void => useUI.setState({ visualOpen: false })
