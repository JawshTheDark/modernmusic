// Small JSON documents kept in the app's data folder (folders, tags, smart playlists,
// the library cache and the saved queue).

import { app } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import type { StoreName } from '../shared/types'

const NAMES: ReadonlySet<string> = new Set<StoreName>(['meta', 'library', 'session', 'link', 'plays', 'remote', 'peers'])
const dir = (): string => join(app.getPath('userData'), 'data')
const fileFor = (name: string): string => {
  if (!NAMES.has(name)) throw new Error('Unknown store: ' + name)
  return join(dir(), name + '.json')
}

export async function readStore(name: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(fileFor(name), 'utf8'))
  } catch {
    return null
  }
}

const queues = new Map<string, Promise<void>>()

/** Writes go through a temp file and a rename so a crash can't leave half a document. */
export function writeStore(name: string, data: unknown): Promise<void> {
  const file = fileFor(name)
  const json = JSON.stringify(data)
  const next = (queues.get(name) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await fs.mkdir(dir(), { recursive: true })
      const tmp = file + '.tmp'
      await fs.writeFile(tmp, json, 'utf8')
      await fs.rename(tmp, file)
    })
  queues.set(name, next)
  return next
}
