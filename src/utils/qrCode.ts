/**
 * Pure TypeScript QR Code matrix generator (ISO/IEC 18004 Byte mode, Level L, versions 1..8)
 * supporting up to ~154 UTF-8 bytes so LAN/public SecondScreen URLs scan reliably on phones & iPads.
 */

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
;(function initGalois() {
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(deg: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1])
  for (let i = 0; i < deg; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const res = new Uint8Array(data.length + ecCount)
  res.set(data)
  for (let i = 0; i < data.length; i++) {
    const coef = res[i]
    if (coef === 0) continue
    for (let j = 0; j < gen.length; j++) {
      res[i + j] ^= gfMul(gen[j], coef)
    }
  }
  return res.slice(data.length)
}

// Level L specs: [dataCodewords, ecPerBlock, blocksG1, dataG1, blocksG2, dataG2]
const VERSION_SPECS: Record<number, [number, number, number, number, number, number]> = {
  1: [19, 7, 1, 19, 0, 0],
  2: [34, 10, 1, 34, 0, 0],
  3: [55, 15, 1, 55, 0, 0],
  4: [80, 20, 1, 80, 0, 0],
  5: [108, 26, 1, 108, 0, 0],
  6: [136, 18, 2, 68, 0, 0],
  7: [156, 20, 2, 78, 0, 0],
  8: [194, 24, 2, 97, 0, 0],
  9: [232, 30, 2, 116, 0, 0],
  10: [274, 18, 2, 68, 2, 69],
}

const ALIGN_CENTERS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  let version = 1
  for (let v = 1; v <= 10; v++) {
    const maxBytes = VERSION_SPECS[v][0] - (v >= 10 ? 3 : 2)
    if (bytes.length <= maxBytes) {
      version = v
      break
    }
    if (v === 10) version = 10
  }

  const [totalDataCw, ecPerBlock, b1, d1, b2, d2] = VERSION_SPECS[version]
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }

  // Mode: Byte (0100), Length
  pushBits(0b0100, 4)
  pushBits(bytes.length, version >= 10 ? 16 : 8)
  for (const b of bytes) pushBits(b, 8)

  const maxBits = totalDataCw * 8
  const termLen = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < termLen; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (bits.length < maxBits) {
    pushBits(padBytes[padIdx % 2], 8)
    padIdx++
  }

  const codewords = new Uint8Array(totalDataCw)
  for (let i = 0; i < totalDataCw; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]
    codewords[i] = byte
  }

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let pos = 0
  for (let i = 0; i < b1; i++) {
    const blk = codewords.slice(pos, pos + d1)
    pos += d1
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }
  for (let i = 0; i < b2; i++) {
    const blk = codewords.slice(pos, pos + d2)
    pos += d2
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }

  const finalBytes: number[] = []
  const maxD = Math.max(d1, d2)
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalBytes.push(blk[i])
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) finalBytes.push(blk[i])
  }

  const size = 17 + version * 4
  const grid: (boolean | null)[][] = Array.from({ length: size }, () => Array(size).fill(null))
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false))

  const placeFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr
        const c = c0 + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inOuter &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        grid[r][c] = dark
        reserved[r][c] = true
      }
    }
  }

  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  // Alignment patterns
  const centers = ALIGN_CENTERS[version] || []
  for (const cr of centers) {
    for (const cc of centers) {
      if (
        (cr <= 8 && cc <= 8) ||
        (cr <= 8 && cc >= size - 9) ||
        (cr >= size - 9 && cc <= 8)
      ) {
        continue
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          grid[cr + dr][cc + dc] = dark
          reserved[cr + dr][cc + dc] = true
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0
    if (!reserved[6][i]) {
      grid[6][i] = dark
      reserved[6][i] = true
    }
    if (!reserved[i][6]) {
      grid[i][6] = dark
      reserved[i][6] = true
    }
  }

  // Dark module & reserve format info areas
  grid[size - 8][8] = true
  reserved[size - 8][8] = true
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = true
      reserved[i][8] = true
    }
  }
  for (let i = size - 8; i < size; i++) {
    reserved[8][i] = true
    reserved[i][8] = true
  }
  if (version >= 7) {
    for (let r = 0; r < 6; r++) {
      for (let c = size - 11; c < size - 8; c++) {
        reserved[r][c] = true
        reserved[c][r] = true
      }
    }
  }

  // Place data bits (mask pattern 0: (r + c) % 2 === 0)
  let bitIndex = 0
  const totalBits = finalBytes.length * 8
  let col = size - 1
  let dir = -1
  while (col > 0) {
    if (col === 6) col--
    for (let step = 0; step < size; step++) {
      const r = dir === -1 ? size - 1 - step : step
      for (const dc of [0, -1]) {
        const c = col + dc
        if (reserved[r][c]) continue
        let bit = false
        if (bitIndex < totalBits) {
          bit = ((finalBytes[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1) === 1
          bitIndex++
        }
        if ((r + c) % 2 === 0) bit = !bit
        grid[r][c] = bit
      }
    }
    col -= 2
    dir = -dir
  }

  // Format information for ECC Level L (01) + Mask 0 (000) -> 15-bit BCH + 0x5412 mask = 0x77C4 (MSB first)
  const fmtBits = 0x77c4
  const bitAt = (idx: number) => ((fmtBits >> idx) & 1) === 1
  for (let i = 0; i <= 5; i++) grid[8][i] = bitAt(14 - i)
  grid[8][7] = bitAt(8)
  grid[8][8] = bitAt(7)
  grid[7][8] = bitAt(6)
  for (let i = 0; i <= 5; i++) grid[5 - i][8] = bitAt(5 - i)
  for (let i = 0; i <= 6; i++) grid[size - 1 - i][8] = bitAt(14 - i)
  for (let i = 0; i <= 7; i++) grid[8][size - 8 + i] = bitAt(7 - i)

  return grid.map((row) => row.map((v) => Boolean(v)))
}
