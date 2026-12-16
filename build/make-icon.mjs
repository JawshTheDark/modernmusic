// Generates build/icon.ico, build/icon.png and build/icon-mac.png — the app mark: a rounded square with a
// pink→orange gradient and a white play triangle. No image libraries: raw RGBA → PNG (zlib)
// → ICO (a PNG-payload entry, valid on Windows Vista+).

import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const dir = dirname(fileURLToPath(import.meta.url))

function draw(SIZE, inset, radius) {
// --- draw into an RGBA buffer ---
const px = Buffer.alloc(SIZE * SIZE * 4)
const lerp = (a, b, t) => a + (b - a) * t
const A = [0xff, 0x4d, 0x6d] // --accent
const B = [0xff, 0x8a, 0x4c] // --accent-2

// rounded-rect coverage with a little anti-aliasing
const cover = (x, y) => {
  const lo = inset
  const hi = SIZE - inset
  const dx = Math.max(lo - x, 0, x - hi)
  const dy = Math.max(lo - y, 0, y - hi)
  // distance from the rounded-rect edge (negative = inside)
  const cx = Math.min(Math.max(x, lo + radius), hi - radius)
  const cy = Math.min(Math.max(y, lo + radius), hi - radius)
  const d = Math.hypot(x - cx, y - cy) - radius
  if (dx === 0 && dy === 0) return Math.max(0, Math.min(1, 0.5 - d))
  return Math.max(0, Math.min(1, 0.5 - d))
}

// play triangle, centred, slightly right of optical centre
const tri = (x, y) => {
  const p = { x: x / SIZE, y: y / SIZE }
  const a = { x: 0.37, y: 0.28 }
  const b = { x: 0.37, y: 0.72 }
  const c = { x: 0.73, y: 0.5 }
  const sign = (p1, p2, p3) => (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
  const d1 = sign(p, a, b)
  const d2 = sign(p, b, c)
  const d3 = sign(p, c, a)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4
    const t = (x + y) / (2 * SIZE)
    let r = lerp(A[0], B[0], t)
    let g = lerp(A[1], B[1], t)
    let b = lerp(A[2], B[2], t)
    const a = cover(x + 0.5, y + 0.5)
    if (tri(x + 0.5, y + 0.5)) {
      r = g = b = 255
    }
    px[i] = r
    px[i + 1] = g
    px[i + 2] = b
    px[i + 3] = Math.round(a * 255)
  }
}

// --- encode PNG ---
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc32 = (buf) => {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // RGBA
// filter byte 0 per scanline
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1))
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0
  px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4)
}
return Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])
}

const png = draw(256, 10, 56)
writeFileSync(join(dir, 'icon.png'), png)
// Mac icons are larger and leave a margin around the square.
writeFileSync(join(dir, 'icon-mac.png'), draw(1024, 100, 185))

// --- wrap the PNG in an ICO ---
const ico = Buffer.alloc(6 + 16)
ico.writeUInt16LE(0, 0) // reserved
ico.writeUInt16LE(1, 2) // type: icon
ico.writeUInt16LE(1, 4) // count
ico[6] = 0 // width 256 → 0
ico[7] = 0 // height 256 → 0
ico[8] = 0 // palette
ico[9] = 0
ico.writeUInt16LE(1, 10) // planes
ico.writeUInt16LE(32, 12) // bpp
ico.writeUInt32LE(png.length, 14) // size
ico.writeUInt32LE(6 + 16, 18) // offset
writeFileSync(join(dir, 'icon.ico'), Buffer.concat([ico, png]))

console.log('wrote icon.png and icon.ico (' + png.length + ' byte image)')
