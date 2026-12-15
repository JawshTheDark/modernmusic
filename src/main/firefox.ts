// The Firefox edition of the companion extension.
//
// The extension's scripts are the same for every browser; only the manifest differs (Firefox
// runs the background script as an event page and wants an add-on id). Rather than keep a
// second copy of the extension in step, the Firefox package is made from the one in
// `extension/` whenever the app starts: same files, a rewritten manifest, zipped into a single
// .xpi that Firefox can load from about:debugging — or that can be sent to Mozilla for signing.
//
// This file avoids Electron imports so it can be exercised on its own.

import { promises as fs } from 'fs'
import { dirname, join } from 'path'
import { crc32 } from 'zlib'

/** The id Firefox knows the add-on by. Not a real address: `.invalid` never resolves. */
export const FIREFOX_ADDON_ID = 'modern-music-link@modern-music.invalid'
export const FIREFOX_ADDON_FILE = 'modern-music-link-firefox.xpi'

type Json = Record<string, unknown>

/** The extension's manifest as Firefox wants it. */
export function firefoxManifest(manifest: Json): Json {
  const background = (manifest.background ?? {}) as Json
  const worker = typeof background.service_worker === 'string' ? background.service_worker : 'background.js'
  return {
    ...manifest,
    // Firefox has no extension service workers; the same script runs as an event page.
    background: { scripts: [worker] },
    browser_specific_settings: {
      gecko: {
        id: FIREFOX_ADDON_ID,
        strict_min_version: '115.0',
        // What the add-on passes on, as Mozilla asks add-ons to declare it: the YouTube
        // sign-in cookies, which go to the app on this computer and nowhere else.
        data_collection_permissions: { required: ['authenticationInfo'] }
      }
    }
  }
}

/** A zip archive with the files stored as they are (an .xpi is a zip). */
export function zipStore(files: Array<{ name: string; data: Buffer }>): Buffer {
  // A fixed timestamp (1 January 2026) so the same input always gives the same archive.
  const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1
  const TIME = 0
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const sum = crc32(file.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // names are UTF-8
    local.writeUInt16LE(0, 8) // stored, not compressed
    local.writeUInt16LE(TIME, 10)
    local.writeUInt16LE(DATE, 12)
    local.writeUInt32LE(sum, 14)
    local.writeUInt32LE(file.data.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, file.data)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4) // version made by
    entry.writeUInt16LE(20, 6) // version needed
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt16LE(TIME, 12)
    entry.writeUInt16LE(DATE, 14)
    entry.writeUInt32LE(sum, 16)
    entry.writeUInt32LE(file.data.length, 20)
    entry.writeUInt32LE(file.data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42) // where this file's local header starts
    central.push(entry, name)

    offset += local.length + name.length + file.data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

/** Builds the Firefox .xpi from the extension folder. Returns the bytes written. */
export async function buildFirefoxAddon(extensionDir: string, outFile: string): Promise<number> {
  const files: Array<{ name: string; data: Buffer }> = []
  for (const entry of (await fs.readdir(extensionDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile()) continue
    let data = await fs.readFile(join(extensionDir, entry.name))
    if (entry.name === 'manifest.json') data = Buffer.from(JSON.stringify(firefoxManifest(JSON.parse(data.toString('utf8')) as Json), null, 2) + '\n', 'utf8')
    files.push({ name: entry.name, data })
  }
  if (!files.some((f) => f.name === 'manifest.json')) throw new Error('The extension folder has no manifest')
  const archive = zipStore(files)
  await fs.mkdir(dirname(outFile), { recursive: true })
  // Leave an identical file alone: Firefox may be holding it open.
  const current = await fs.readFile(outFile).catch(() => null)
  if (!current || !current.equals(archive)) {
    const temp = outFile + '.new'
    await fs.writeFile(temp, archive)
    await fs.rename(temp, outFile)
  }
  return archive.length
}
