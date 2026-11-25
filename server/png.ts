import { crc32, inflateSync } from 'node:zlib'

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const colorFormats: Partial<Record<number, { depths: number[]; samples: number }>> = {
  0: { depths: [1, 2, 4, 8, 16], samples: 1 },
  2: { depths: [8, 16], samples: 3 },
  3: { depths: [1, 2, 4, 8], samples: 1 },
  4: { depths: [8, 16], samples: 2 },
  6: { depths: [8, 16], samples: 4 },
}
const maxPngInteger = 0x7fffffff
const straight = [[0, 0, 1, 1]]
const adam7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
]

export function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (png.length < 33 || !png.subarray(0, signature.length).equals(signature) ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR') return

  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const depth = png[24]
  const color = png[25]
  const format = colorFormats[color]
  const interlaced = png[28]
  if (!width || !height || width > maxPngInteger || height > maxPngInteger ||
      !format?.depths.includes(depth) || png[26] !== 0 || png[27] !== 0 || interlaced > 1) return

  let previous = ''
  let hasPalette = false
  const imageData: Buffer[] = []
  for (let offset = signature.length; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset)
    const end = offset + 8 + length
    if (length > maxPngInteger || end + 4 > png.length) return
    const type = png.toString('latin1', offset + 4, offset + 8)
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) ||
        crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end)) return

    switch (type) {
      case 'IHDR':
        if (offset !== signature.length) return
        break
      case 'PLTE':
        if (hasPalette || imageData.length > 0 || color === 0 || color === 4 ||
            !length || length % 3 !== 0 || length > 768 || (color === 3 && length / 3 > 2 ** depth)) return
        hasPalette = true
        break
      case 'IDAT':
        if ((imageData.length > 0 && previous !== 'IDAT') || (color === 3 && !hasPalette)) return
        imageData.push(png.subarray(offset + 8, end))
        break
      case 'IEND':
        if (length === 0 && end + 4 === png.length && imageData.length > 0 &&
            validScanlines(imageData, width, height, format.samples * depth, interlaced === 1)) {
          return { width, height }
        }
        return
      default:
        if (/^[A-Z]/.test(type)) return
    }
    previous = type
    offset = end + 4
  }
}

function validScanlines(data: Buffer[], width: number, height: number, bitsPerPixel: number, interlaced: boolean) {
  const passes = (interlaced ? adam7 : straight).map(([x, y, stepX, stepY]) => {
    const columns = Math.ceil((width - x) / stepX)
    const rows = Math.ceil((height - y) / stepY)
    // Each scanline starts with its filter byte, followed by samples packed into whole bytes.
    return { rows: columns > 0 ? rows : 0, size: 1 + Math.ceil(columns * bitsPerPixel / 8) }
  })
  const expectedLength = passes.reduce((total, pass) => total + pass.rows * pass.size, 0)
  if (!Number.isSafeInteger(expectedLength)) return false
  let scanlines: Buffer
  try {
    scanlines = inflateSync(Buffer.concat(data), { maxOutputLength: expectedLength })
  } catch {
    return false
  }
  if (scanlines.length !== expectedLength) return false

  let offset = 0
  for (const pass of passes) {
    for (let row = 0; row < pass.rows; row++) {
      if (scanlines[offset] > 4) return false
      offset += pass.size
    }
  }
  return true
}
