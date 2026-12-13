import { Buffer } from 'buffer'

function toBuffer(value: string | Uint8Array, encoding: BufferEncoding) {
  if (typeof value === 'string') return Buffer.from(value, encoding)
  if (value instanceof Uint8Array) return value
  throw new TypeError('Expected a Git string or byte array')
}

export = toBuffer
