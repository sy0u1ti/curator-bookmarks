const DEFAULT_TEXT_COMPRESSION_MIN_CHARS = 512
const DEFAULT_JSON_COMPRESSION_MIN_BYTES = 1024

export function isGzipStreamSupported(): boolean {
  return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function'
}

export async function compressUtf8Gzip(
  text: string,
  minChars = DEFAULT_TEXT_COMPRESSION_MIN_CHARS
): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== 'function' || text.length < minChars) {
    return null
  }
  try {
    const raw = new TextEncoder().encode(text)
    const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))
    const buffer = await new Response(stream).arrayBuffer()
    const compressed = new Uint8Array(buffer)
    return compressed.byteLength < raw.byteLength ? compressed : null
  } catch {
    return null
  }
}

export async function decompressUtf8Gzip(compressed: Uint8Array): Promise<string> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前环境不支持 gzip 解压，无法读取已压缩数据。')
  }
  const copy = new Uint8Array(compressed.byteLength)
  copy.set(compressed)
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'))
  return await new Response(stream).text()
}

export async function compressJsonGzip(
  value: unknown,
  minBytes = DEFAULT_JSON_COMPRESSION_MIN_BYTES
): Promise<{ compressed: Uint8Array; rawBytes: number } | null> {
  if (typeof CompressionStream !== 'function') {
    return null
  }
  try {
    const json = JSON.stringify(value)
    if (!json) {
      return null
    }
    const raw = new TextEncoder().encode(json)
    if (raw.byteLength < minBytes) {
      return null
    }
    const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))
    const buffer = await new Response(stream).arrayBuffer()
    const compressed = new Uint8Array(buffer)
    if (compressed.byteLength >= raw.byteLength) {
      return null
    }
    return {
      compressed,
      rawBytes: raw.byteLength
    }
  } catch {
    return null
  }
}

export async function decompressJsonGzip(compressed: Uint8Array): Promise<unknown> {
  const json = await decompressUtf8Gzip(compressed)
  return JSON.parse(json)
}
