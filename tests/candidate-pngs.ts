import { crc32, deflateSync } from 'node:zlib'

export const candidatePngs = [
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMwzPAEIgYIBQAYZgOJpOMJrQAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGOYaWMKRAwQCgAetgQpeTYLlQAAAABJRU5ErkJggg==',
].map((base64) => Buffer.from(base64, 'base64'))

export const portraitPng = solidPng(2, 3)

export function solidPng(width: number, height: number, sample = 0) {
  const header = Buffer.from(candidatePngs[0].subarray(16, 29))
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  const row = Buffer.alloc(1 + width * 3, sample)
  row[0] = 0
  return Buffer.concat([
    candidatePngs[0].subarray(0, 8),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(row.length * height, row))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function chunk(type: string, bytes: Buffer) {
  const result = Buffer.alloc(bytes.length + 12)
  result.writeUInt32BE(bytes.length)
  result.write(type, 4)
  bytes.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}
