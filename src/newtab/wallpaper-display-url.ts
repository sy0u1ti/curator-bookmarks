// The classic boot script and React share this document's decoded image.
// A large base64 string can exceed Chromium's CSS variable expansion limit.
declare global {
  var __CURATOR_WALLPAPER_DISPLAY__: { source: string; url: string } | undefined
}

export function wallpaperDisplayUrl(source: string): string {
  if (!source.startsWith('data:image/')) return source
  const current = globalThis.__CURATOR_WALLPAPER_DISPLAY__
  if (current?.source === source) return current.url
  const header = /^data:(image\/[\w.+-]+);base64,/i.exec(source)
  if (!header) return source
  try {
    const bytes = decodeImage(source.slice(header[0].length))
    const url = URL.createObjectURL(new Blob([bytes], { type: header[1] }))
    globalThis.__CURATOR_WALLPAPER_DISPLAY__ = { source, url }
    if (current) URL.revokeObjectURL(current.url)
    return url
  } catch {
    return source
  }
}

function decodeImage(encoded: string): Uint8Array<ArrayBuffer> {
  const typedArray = Uint8Array as typeof Uint8Array & { fromBase64?(value: string): Uint8Array<ArrayBuffer> }
  if (typedArray.fromBase64) return typedArray.fromBase64(encoded)
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}
