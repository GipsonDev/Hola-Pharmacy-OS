// PLACEHOLDER app icons for the POS PWA until real branding exists.
// Writes public/icons/icon-192.png and icon-512.png: theme-green square, white "H".
// The square is full-bleed and the letter stays inside the central 80% circle,
// so the same files work as "any" and "maskable" icons.
// Run: node apps/pos/scripts/make-placeholder-icons.mjs  (Node built-ins only)
import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'

const GREEN = [0x14, 0x7b, 0x61, 0xff] // theme_color in vite.config.ts
const WHITE = [0xff, 0xff, 0xff, 0xff]

// The "H" as rectangles in fractions of the icon size: [x0, y0, x1, y1].
// Bounding box 0.32–0.68, so its corners stay well inside the safe-zone circle (radius 0.40).
const H = [
  [0.32, 0.32, 0.41, 0.68], // left bar
  [0.59, 0.32, 0.68, 0.68], // right bar
  [0.41, 0.46, 0.59, 0.54], // crossbar
]

function pixel(size, x, y) {
  const fx = (x + 0.5) / size
  const fy = (y + 0.5) / size
  return H.some(([x0, y0, x1, y1]) => fx >= x0 && fx < x1 && fy >= y0 && fy < y1) ? WHITE : GREEN
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function png(size) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0) // width
  header.writeUInt32BE(size, 4) // height
  header[8] = 8 // bit depth
  header[9] = 6 // colour type RGBA
  const raw = Buffer.alloc(size * (1 + size * 4)) // each row: filter byte 0 + RGBA pixels
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4)
    for (let x = 0; x < size; x++) raw.set(pixel(size, x, y), row + 1 + x * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const out = new URL('../public/icons/', import.meta.url)
mkdirSync(out, { recursive: true })
for (const size of [192, 512]) {
  const file = new URL(`icon-${size}.png`, out)
  const data = png(size)
  writeFileSync(file, data)
  console.log(`icon-${size}.png ${data.length} bytes`)
}
