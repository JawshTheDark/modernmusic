import { useEffect, useState } from 'react'
import { errText } from './api'

export interface Async<T> {
  data: T | null
  error: string | null
  loading: boolean
}

/** Runs an async loader whenever `deps` change, ignoring answers that arrive too late. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<Async<T>>({ data: null, error: null, loading: true })
  useEffect(() => {
    let live = true
    setState({ data: null, error: null, loading: true })
    load()
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((err) => live && setState({ data: null, error: errText(err), loading: false }))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return state
}
