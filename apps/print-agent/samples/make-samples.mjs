// Writes the binary ESC/POS samples next to this file, so the bytes can be
// reviewed here instead of in a hex editor. Run: node apps/print-agent/samples/make-samples.mjs
// The receipt is a hardware test only: it must never look like a TRA fiscal receipt.
import { writeFileSync } from 'node:fs'

const ESC = 0x1b
const GS = 0x1d
const LF = 0x0a
const WIDTH = 48 // characters per line, Font A on 80 mm paper (576 dots)

const bytes = (...b) => Buffer.from(b)
const text = (s) => Buffer.from(s, 'ascii')
const line = (s = '') => Buffer.concat([text(s), bytes(LF)])
const cols = (left, right) => line(left + right.padStart(WIDTH - left.length))

const init = bytes(ESC, 0x40) // ESC @
const align = (n) => bytes(ESC, 0x61, n) // ESC a n: 0 left, 1 centre
const bold = (on) => bytes(ESC, 0x45, on ? 1 : 0) // ESC E n
const size = (n) => bytes(GS, 0x21, n) // GS ! n: 0x00 normal, 0x11 double width and height
const feed = (n) => bytes(ESC, 0x64, n) // ESC d n
const partialCut = bytes(GS, 0x56, 0x42, 0x00) // GS V 66 0: feed to cutter, partial cut

const receipt = Buffer.concat([
  init,
  align(1),
  bold(true), size(0x11), line('HOLA POS'), size(0x00), bold(false),
  line('HARDWARE TEST / JARIBIO LA VIFAA'),
  bold(true),
  line('NOT A FISCAL RECEIPT'),
  line('SI RISITI YA KODI'),
  bold(false),
  align(0),
  line('-'.repeat(WIDTH)),
  line('Width check: the next line must fit on one line'),
  line('123456789012345678901234567890123456789012345678'),
  line('-'.repeat(WIDTH)),
  cols('DEMO ITEM A  x2', '3,000'),
  cols('  Batch DEMO-B2411  Exp 30 NOV 2027', ''),
  cols('DEMO ITEM B  x1', '12,500'),
  line('-'.repeat(WIDTH)),
  bold(true), cols('TOTAL / JUMLA (TZS)', '15,500'), bold(false),
  line(),
  align(1),
  line('Demo data only / Data ya majaribio tu'),
  feed(4),
  partialCut,
])

// ESC p m t1 t2: pulse the drawer connector. t1 = 25 x 2 ms on, t2 = 250 x 2 ms off.
// Most drawers are wired to pin 2 (m = 0); some to pin 5 (m = 1).
const drawerPin2 = bytes(ESC, 0x70, 0x00, 25, 250)
const drawerPin5 = bytes(ESC, 0x70, 0x01, 25, 250)

const here = new URL('./', import.meta.url)
writeFileSync(new URL('test-receipt.bin', here), receipt)
writeFileSync(new URL('drawer-kick-pin2.bin', here), drawerPin2)
writeFileSync(new URL('drawer-kick-pin5.bin', here), drawerPin5)
console.log(`test-receipt.bin ${receipt.length} bytes, drawer-kick-pin2.bin, drawer-kick-pin5.bin written`)
