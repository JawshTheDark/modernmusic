import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Check, ChevronLeft, ChevronRight, LoaderCircle, Music2, Play, X } from 'lucide-react'
import type { Card, Shelf } from '../../../shared/types'
import { cardMenu, openCard, playCard } from '../lib/actions'
import { cx, thumb } from '../lib/util'
import { closeMenu, dismissToast, openMenu, useUI, type MenuItem } from '../state/ui'

/** The scrolling element of the current view, for virtualized lists inside it. */
export const ScrollContext = createContext<HTMLElement | null>(null)

export function Art(props: { src?: string; size: number; round?: boolean; fluid?: boolean; className?: string }): ReactNode {
  const [failed, setFailed] = useState(false)
  const url = thumb(props.src, props.size)
  useEffect(() => setFailed(false), [url])
  return (
    <div
      className={cx('art', props.round && 'round', props.className)}
      style={props.fluid ? undefined : { width: props.size, height: props.size, flex: `0 0 ${props.size}px` }}
    >
      {url && !failed ? (
        <img src={url} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <Music2 size={Math.max(14, Math.min(64, props.size * 0.38))} />
      )}
    </div>
  )
}

export function Spinner(props: { size?: number; label?: string }): ReactNode {
  return (
    <div className="spinner">
      <LoaderCircle size={props.size ?? 22} className="spin" />
      {props.label && <span>{props.label}</span>}
    </div>
  )
}

export function Notice(props: { title: string; children?: ReactNode; action?: ReactNode }): ReactNode {
  return (
    <div className="notice">
      <AlertCircle size={28} />
      <h3>{props.title}</h3>
      {props.children && <p>{props.children}</p>}
      {props.action}
    </div>
  )
}

// ---------- tiles ----------

/** Lets a grid of tiles be used for choosing several of them. While `active`, a click ticks the
 *  tile instead of opening it; Ctrl-click ticks one at any time. */
export interface TilePick {
  active: boolean
  picked: boolean
  /** this tile cannot be chosen (it still shows, dimmed, while choosing) */
  locked?: boolean
  toggle: (range: boolean) => void
}

export function CardTile(props: { card: Card; pick?: TilePick }): ReactNode {
  const { card, pick } = props
  const choosing = !!pick?.active
  const open = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): void => {
    if (pick && !pick.locked && (choosing || e.ctrlKey || e.metaKey)) pick.toggle(e.shiftKey)
    else if (!choosing) openCard(card)
  }
  return (
    <div
      className={cx('card', 'kind-' + card.kind, choosing && 'choosing', pick?.picked && 'picked', choosing && pick?.locked && 'locked')}
      role={choosing ? 'checkbox' : 'button'}
      aria-checked={choosing ? !!pick?.picked : undefined}
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => (e.key === 'Enter' || (choosing && e.key === ' ')) && (e.preventDefault(), open(e))}
      onContextMenu={(e) => (choosing ? e.preventDefault() : openMenu(e, cardMenu(card)))}
    >
      <div className="card-art">
        <Art src={card.thumb} size={220} fluid round={card.kind === 'artist'} />
        {choosing ? (
          !pick?.locked && <span className={cx('card-check', pick?.picked && 'on')}>{pick?.picked && <Check size={16} strokeWidth={3} />}</span>
        ) : (
          <button
            className="card-play"
            aria-label={'Play ' + card.title}
            onClick={(e) => {
              e.stopPropagation()
              void playCard(card, 'play')
            }}
          >
            <Play size={20} fill="currentColor" />
          </button>
        )}
      </div>
      <div className="card-title" title={card.title}>
        {card.title}
      </div>
      {card.subtitle && (
        <div className="card-sub" title={card.subtitle}>
          {card.subtitle}
        </div>
      )}
    </div>
  )
}

export function ShelfRow(props: { shelf: Shelf }): ReactNode {
  const row = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })

  const update = (): void => {
    const el = row.current
    if (!el) return
    const left = el.scrollLeft > 4
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }))
  }

  useEffect(() => {
    const el = row.current
    if (!el) return
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.shelf.items])

  const scroll = (dir: number): void => {
    const el = row.current
    if (el) el.scrollBy({ left: dir * Math.max(240, el.clientWidth * 0.8), behavior: 'smooth' })
  }

  return (
    <section className="shelf">
      {props.shelf.strapline || props.shelf.thumb ? (
        <div className="shelf-title">
          {props.shelf.thumb && <Art src={props.shelf.thumb} size={44} round />}
          <div>
            {props.shelf.strapline && <div className="shelf-strap">{props.shelf.strapline}</div>}
            <h2>{props.shelf.title}</h2>
          </div>
        </div>
      ) : (
        <h2>{props.shelf.title}</h2>
      )}
      <div className="shelf-wrap">
        {edges.left && (
          <button className="shelf-arrow left" aria-label="Scroll left" onClick={() => scroll(-1)}>
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="shelf-row" ref={row}>
          {props.shelf.items.map((card) => (
            <CardTile key={card.kind + card.id} card={card} />
          ))}
        </div>
        {edges.right && (
          <button className="shelf-arrow right" aria-label="Scroll right" onClick={() => scroll(1)}>
            <ChevronRight size={22} />
          </button>
        )}
      </div>
    </section>
  )
}

// ---------- context menu ----------

function MenuList(props: { items: MenuItem[]; x: number; y: number; flipX?: number }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: props.x, top: props.y })
  const [sub, setSub] = useState<{ index: number; x: number; y: number; flipX: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    let left = props.x
    let top = props.y
    if (left + width > window.innerWidth - 8) left = props.flipX !== undefined ? props.flipX - width : window.innerWidth - width - 8
    if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8)
    setPos({ left: Math.max(8, left), top })
  }, [props.x, props.y, props.flipX, props.items])

  return (
    <>
      <div ref={ref} className="menu" style={pos} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
        {props.items.map((item, i) => {
          if (item.separator) return <div key={i} className="menu-sep" />
          if (item.heading) {
            return (
              <div key={i} className="menu-heading">
                {item.label}
              </div>
            )
          }
          const hasChildren = !!item.children
          return (
            <button
              key={i}
              className={cx('menu-item', item.danger && 'danger', sub?.index === i && 'open')}
              disabled={item.disabled || (hasChildren && item.children?.length === 0)}
              onMouseEnter={(e) => {
                if (!hasChildren) return setSub(null)
                const rect = e.currentTarget.getBoundingClientRect()
                setSub({ index: i, x: rect.right - 2, y: rect.top - 6, flipX: rect.left + 2 })
              }}
              onClick={() => {
                if (hasChildren) return
                closeMenu()
                item.onClick?.()
              }}
            >
              <span className="menu-icon">
                {item.checked ? <Check size={15} /> : item.color ? <span className="dot" style={{ background: item.color }} /> : item.icon}
              </span>
              <span className="menu-label">{item.label}</span>
              {item.hint && <span className="menu-hint">{item.hint}</span>}
              {hasChildren && <ChevronRight size={14} className="menu-chev" />}
            </button>
          )
        })}
      </div>
      {sub && props.items[sub.index]?.children && <MenuList items={props.items[sub.index].children as MenuItem[]} x={sub.x} y={sub.y} flipX={sub.flipX} />}
    </>
  )
}

export function ContextMenu(): ReactNode {
  const menu = useUI((s) => s.menu)
  useEffect(() => {
    if (!menu) return
    const close = (): void => closeMenu()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeMenu()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])
  if (!menu) return null
  return <MenuList key={menu.x + ':' + menu.y} items={menu.items} x={menu.x} y={menu.y} />
}

// ---------- toasts ----------

export function Toasts(): ReactNode {
  const toasts = useUI((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', t.kind)}>
          {t.sticky && !t.action && <LoaderCircle size={15} className="spin" />}
          <span>{t.text}</span>
          {t.action && (
            <button
              className="toast-action"
              onClick={() => {
                dismissToast(t.id)
                t.action?.run()
              }}
            >
              {t.action.label}
            </button>
          )}
          {(!t.sticky || t.action) && (
            <button className="toast-close" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
              <X size={14} />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
