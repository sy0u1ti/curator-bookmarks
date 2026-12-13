interface FaviconUrlOptions {
  size?: number
  cacheToken?: number | string
}

export function getBookmarkInitial(title: string): string {
  const label = title.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '')
  const first = label.match(/[\p{L}\p{N}]/u)?.[0] || label.match(/\p{Extended_Pictographic}/u)?.[0] || '*'
  return first.toUpperCase()
}

// The same initial keeps its ink and paper across the startup snapshot,
// live tile, folder preview and search results. No persisted palette is needed.
export function getBookmarkInitialStyle(label: string) {
  const hue = ((label.codePointAt(0) || 0) * 137) % 360
  return {
    backgroundColor: `hsl(${hue} 44% 82%)`,
    color: `hsl(${hue} 46% 19%)`,
    textShadow: 'none'
  }
}

export function buildChromeFaviconUrl(
  faviconEndpointUrl: string,
  pageUrl: string,
  { size = 32, cacheToken = '' }: FaviconUrlOptions = {}
): string {
  const url = new URL(faviconEndpointUrl)
  url.searchParams.set('pageUrl', pageUrl)
  url.searchParams.set('size', String(clampInteger(size, 16, 128, 32)))
  url.searchParams.set('cache', '1')
  if (cacheToken) {
    url.searchParams.set('refresh', String(cacheToken))
  }
  return url.toString()
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = Math.round(Number(value))
  if (!Number.isFinite(numeric)) {
    return fallback
  }
  return Math.max(min, Math.min(max, numeric))
}

const DEFAULT_PROBE_PAGE_URL = 'https://curator-default-favicon.invalid/'
const FAVICON_SOURCE_PATH = '/_favicon/'
const FAVICON_SIZE_FALLBACK = 32

interface DefaultFaviconSignature {
  height: number
  signature: number
  width: number
}

let signatureCanvas: HTMLCanvasElement | null = null

const defaultSignaturePromises = new Map<string, Promise<DefaultFaviconSignature | null>>()

export function isChromeFaviconSource(source: unknown): boolean {
  const normalized = String(source ?? '').trim()
  if (!normalized.startsWith('chrome-extension://')) {
    return false
  }
  try {
    return new URL(normalized).pathname === FAVICON_SOURCE_PATH
  } catch {
    return false
  }
}

export function getChromeFaviconSourcePageUrl(source: unknown): string {
  if (!isChromeFaviconSource(source)) {
    return ''
  }
  try {
    return new URL(String(source)).searchParams.get('pageUrl') || ''
  } catch {
    return ''
  }
}

export function getChromeFaviconSourceSize(source: unknown): number {
  try {
    const size = Math.round(Number(new URL(String(source)).searchParams.get('size')))
    return Number.isFinite(size) && size >= 16 && size <= 128 ? size : FAVICON_SIZE_FALLBACK
  } catch {
    return FAVICON_SIZE_FALLBACK
  }
}

export async function matchesChromeDefaultFavicon(source: string, image: HTMLImageElement): Promise<boolean> {
  if (typeof document === 'undefined' || !isChromeFaviconSource(source) || !image.naturalWidth || !image.naturalHeight) {
    return false
  }
  const reference = await loadDefaultFaviconSignature(getChromeFaviconSourceSize(source))
  if (!reference || image.src !== source || reference.width !== image.naturalWidth || reference.height !== image.naturalHeight) {
    return false
  }
  const signature = readFaviconSignature(image)
  return signature !== null && signature === reference.signature
}

function loadDefaultFaviconSignature(size: number): Promise<DefaultFaviconSignature | null> {
  const key = String(size)
  let pending = defaultSignaturePromises.get(key)
  if (!pending) {
    pending = loadDefaultFaviconSignatureUncached(size).catch(() => null)
    defaultSignaturePromises.set(key, pending)
  }
  return pending
}

async function loadDefaultFaviconSignatureUncached(size: number): Promise<DefaultFaviconSignature | null> {
  const source = buildChromeFaviconUrl(chrome.runtime.getURL(FAVICON_SOURCE_PATH), DEFAULT_PROBE_PAGE_URL, { size })
  const image = await loadFaviconImage(source)
  if (!image) {
    return null
  }
  const signature = readFaviconSignature(image)
  if (signature === null) {
    return null
  }
  return { height: image.naturalHeight, signature, width: image.naturalWidth }
}

function loadFaviconImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image()
    let settled = false
    const finish = (result: HTMLImageElement | null) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(result)
    }
    const timer = setTimeout(() => finish(null), 8000)
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null)
    image.onerror = () => finish(null)
    image.src = url
  })
}

function readFaviconSignature(image: HTMLImageElement): number | null {
  try {
    signatureCanvas ||= document.createElement('canvas')
    const width = image.naturalWidth
    const height = image.naturalHeight
    signatureCanvas.width = width
    signatureCanvas.height = height
    const context = signatureCanvas.getContext('2d', { willReadFrequently: true })
    if (!context) {
      return null
    }
    context.clearRect(0, 0, width, height)
    context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, width, height).data
    let hash = 2166136261
    for (let index = 0; index < pixels.length; index += 1) {
      hash = Math.imul(hash ^ pixels[index], 16777619)
    }
    return hash >>> 0
  } catch {
    return null
  }
}
