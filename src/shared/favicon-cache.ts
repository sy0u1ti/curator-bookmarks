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
const DEFAULT_FAVICON_SIGNATURE_STORAGE_KEY = 'curatorChromeDefaultFaviconSignatures'
const DEFAULT_FAVICON_SIGNATURE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const FAVICON_FAILURE_TTL_MS = 5 * 60 * 1000
const FAVICON_FAILURE_CACHE_LIMIT = 1200

const faviconFailureAt = new Map<string, number>()

export function isFaviconKnownMissing(source: unknown, now = Date.now()): boolean {
  const normalized = normalizeFaviconFailureSource(source)
  if (!normalized) return false
  const failedAt = faviconFailureAt.get(normalized)
  if (!failedAt) return false
  if (now - failedAt >= FAVICON_FAILURE_TTL_MS) {
    faviconFailureAt.delete(normalized)
    return false
  }
  return true
}

export function markFaviconMissing(source: unknown, now = Date.now()): void {
  const normalized = normalizeFaviconFailureSource(source)
  if (!normalized) return
  if (faviconFailureAt.has(normalized)) faviconFailureAt.delete(normalized)
  while (faviconFailureAt.size >= FAVICON_FAILURE_CACHE_LIMIT) {
    const oldestSource = faviconFailureAt.keys().next().value
    if (typeof oldestSource !== 'string') break
    faviconFailureAt.delete(oldestSource)
  }
  faviconFailureAt.set(normalized, now)
}

export function clearFaviconMissing(source: unknown): void {
  const normalized = normalizeFaviconFailureSource(source)
  if (normalized) faviconFailureAt.delete(normalized)
}

function normalizeFaviconFailureSource(source: unknown): string {
  const normalized = String(source ?? '').trim()
  return normalized.length <= 4096 ? normalized : ''
}

interface DefaultFaviconSignature {
  height: number
  signature: number
  width: number
  updatedAt?: number
}

let signatureCanvas: HTMLCanvasElement | null = null

const defaultSignatureCache = new Map<string, DefaultFaviconSignature>()
const defaultSignaturePromises = new Map<string, Promise<DefaultFaviconSignature | null>>()
let hydratedSignatureStorage = false

function hydrateDefaultSignatureCacheFromStorage(): void {
  if (hydratedSignatureStorage) return
  hydratedSignatureStorage = true
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis) || !globalThis.localStorage) {
      return
    }
    const raw = globalThis.localStorage.getItem(DEFAULT_FAVICON_SIGNATURE_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    for (const [key, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue
      const candidate = entry as Partial<DefaultFaviconSignature>
      if (
        Number.isInteger(candidate.width) && (candidate.width as number) > 0 &&
        Number.isInteger(candidate.height) && (candidate.height as number) > 0 &&
        typeof candidate.signature === 'number' && Number.isFinite(candidate.signature)
      ) {
        defaultSignatureCache.set(key, {
          width: candidate.width as number,
          height: candidate.height as number,
          signature: candidate.signature,
          updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : 0
        })
      }
    }
  } catch {
    // Ignore storage read failures in restricted contexts.
  }
}

function persistDefaultSignatureCacheToStorage(): void {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis) || !globalThis.localStorage) {
      return
    }
    const payload: Record<string, DefaultFaviconSignature> = {}
    for (const [key, value] of defaultSignatureCache) {
      payload[key] = value
    }
    globalThis.localStorage.setItem(DEFAULT_FAVICON_SIGNATURE_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Ignore quota or storage write failures.
  }
}

function getCachedDefaultFaviconSignature(size: number): DefaultFaviconSignature | null {
  hydrateDefaultSignatureCacheFromStorage()
  const key = String(size)
  const cached = defaultSignatureCache.get(key) ?? null
  if (cached && (!cached.updatedAt || Date.now() - cached.updatedAt > DEFAULT_FAVICON_SIGNATURE_TTL_MS)) {
    // Refresh stale signature lazily in background without blocking frame 0.
    void refreshDefaultFaviconSignatureInBackground(size)
  }
  return cached
}

function refreshDefaultFaviconSignatureInBackground(size: number): Promise<DefaultFaviconSignature | null> {
  const key = String(size)
  let pending = defaultSignaturePromises.get(key)
  if (!pending) {
    pending = loadDefaultFaviconSignatureUncached(size)
      .then((result) => {
        if (result) {
          defaultSignatureCache.set(key, result)
          persistDefaultSignatureCacheToStorage()
        }
        return result
      })
      .catch(() => null)
    defaultSignaturePromises.set(key, pending)
  }
  return pending
}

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

/**
 * Synchronous check against the persisted default-globe pixel signature.
 * Returns:
 * - `false` if not a Chrome favicon URL or confirmed real site favicon
 * - `true` if confirmed Chrome default placeholder globe
 * - `null` if image has no pixels yet or signature is not yet cached (caller falls back to async check)
 */
export function matchesChromeDefaultFaviconSync(source: string, image: HTMLImageElement): boolean | null {
  if (!isChromeFaviconSource(source)) {
    return false
  }
  if (typeof document === 'undefined' || !image.naturalWidth || !image.naturalHeight) {
    return null
  }
  const reference = getCachedDefaultFaviconSignature(getChromeFaviconSourceSize(source))
  if (!reference) {
    return null
  }
  if (image.src !== source || reference.width !== image.naturalWidth || reference.height !== image.naturalHeight) {
    return false
  }
  const signature = readFaviconSignature(image)
  return signature !== null && signature === reference.signature
}

export function warmChromeDefaultFaviconSignature(size = FAVICON_SIZE_FALLBACK): void {
  if (typeof document === 'undefined') return
  const cached = getCachedDefaultFaviconSignature(size)
  if (!cached) {
    void refreshDefaultFaviconSignatureInBackground(size)
  }
}

export async function matchesChromeDefaultFavicon(source: string, image: HTMLImageElement): Promise<boolean> {
  if (typeof document === 'undefined' || !isChromeFaviconSource(source) || !image.naturalWidth || !image.naturalHeight) {
    return false
  }
  const syncResult = matchesChromeDefaultFaviconSync(source, image)
  if (syncResult !== null) {
    return syncResult
  }
  const reference = await loadDefaultFaviconSignature(getChromeFaviconSourceSize(source))
  if (!reference || image.src !== source || reference.width !== image.naturalWidth || reference.height !== image.naturalHeight) {
    return false
  }
  const signature = readFaviconSignature(image)
  return signature !== null && signature === reference.signature
}

function loadDefaultFaviconSignature(size: number): Promise<DefaultFaviconSignature | null> {
  const cached = getCachedDefaultFaviconSignature(size)
  if (cached) {
    return Promise.resolve(cached)
  }
  return refreshDefaultFaviconSignatureInBackground(size)
}

async function loadDefaultFaviconSignatureUncached(size: number): Promise<DefaultFaviconSignature | null> {
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.getURL !== 'function') {
    return null
  }
  const source = buildChromeFaviconUrl(chrome.runtime.getURL(FAVICON_SOURCE_PATH), DEFAULT_PROBE_PAGE_URL, { size })
  const image = await loadFaviconImage(source)
  if (!image) {
    return null
  }
  const signature = readFaviconSignature(image)
  if (signature === null) {
    return null
  }
  return { height: image.naturalHeight, signature, width: image.naturalWidth, updatedAt: Date.now() }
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
