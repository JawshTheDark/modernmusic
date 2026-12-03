import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { closeModal, openModal } from '../state/ui'
import { cx } from '../lib/util'

export function Modal(props: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; footer?: ReactNode }): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') props.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={cx('modal', props.wide && 'wide')} role="dialog" aria-label={props.title}>
        <div className="modal-head">
          <h2>{props.title}</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  )
}

function TextDialog(props: {
  title: string
  label?: string
  initial?: string
  placeholder?: string
  confirm?: string
  multiline?: boolean
  done: (value: string | null) => void
}): ReactNode {
  const [value, setValue] = useState(props.initial ?? '')
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const submit = (): void => {
    const v = value.trim()
    if (v || props.multiline) props.done(v)
  }
  return (
    <Modal
      title={props.title}
      onClose={() => props.done(null)}
      footer={
        <>
          <button className="btn" onClick={() => props.done(null)}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={!props.multiline && !value.trim()}>
            {props.confirm ?? 'Save'}
          </button>
        </>
      }
    >
      {props.label && <label className="field-label">{props.label}</label>}
      {props.multiline ? (
        <textarea ref={ref} className="input" rows={4} value={value} placeholder={props.placeholder} onChange={(e) => setValue(e.target.value)} />
      ) : (
        <input
          ref={ref}
          className="input"
          value={value}
          placeholder={props.placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
      )}
    </Modal>
  )
}

export function askText(options: {
  title: string
  label?: string
  initial?: string
  placeholder?: string
  confirm?: string
  multiline?: boolean
}): Promise<string | null> {
  return new Promise((resolve) => {
    openModal(
      <TextDialog
        {...options}
        done={(value) => {
          closeModal()
          resolve(value)
        }}
      />
    )
  })
}

export interface Choice<T extends string> {
  id: T
  label: string
  primary?: boolean
  danger?: boolean
}

export function askChoice<T extends string>(options: { title: string; body?: ReactNode; choices: Choice<T>[] }): Promise<T | null> {
  return new Promise((resolve) => {
    const done = (value: T | null): void => {
      closeModal()
      resolve(value)
    }
    openModal(
      <Modal
        title={options.title}
        onClose={() => done(null)}
        footer={
          <>
            <button className="btn" onClick={() => done(null)}>
              Cancel
            </button>
            {options.choices.map((c) => (
              <button key={c.id} className={cx('btn', c.primary && 'primary', c.danger && 'danger')} onClick={() => done(c.id)}>
                {c.label}
              </button>
            ))}
          </>
        }
      >
        {options.body && <div className="modal-text">{options.body}</div>}
      </Modal>
    )
  })
}

export async function askConfirm(options: { title: string; body?: ReactNode; confirm?: string; danger?: boolean }): Promise<boolean> {
  const answer = await askChoice({
    title: options.title,
    body: options.body,
    choices: [{ id: 'yes', label: options.confirm ?? 'Confirm', primary: !options.danger, danger: options.danger }]
  })
  return answer === 'yes'
}
