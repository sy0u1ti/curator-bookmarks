import { STORAGE_KEYS } from '../shared/constants.js'
import { getLocalStorage, setLocalStorage } from '../shared/storage.js'
import { getChromeFaviconSourcePageUrl, isChromeFaviconSource, matchesChromeDefaultFavicon } from '../shared/favicon-cache.js'
export { getChromeFaviconSourcePageUrl, getChromeFaviconSourceSize, isChromeFaviconSource, matchesChromeDefaultFavicon } from '../shared/favicon-cache.js'

// Chrome 的 _favicon 端点只读取浏览器本地图标库，用户从未访问过的站点会返回
// 灰色默认地球。这里在检测到默认图标后主动访问站点自身的 favicon.ico /
// apple-touch-icon.png，并按 origin 缓存结果，避免每次打开新标签页都重复探测。

export interface ActiveFaviconEntry {
  src: string
  at: number
}

export interface ActiveFaviconStorePayload {
  version: 1
  entries: Record<string, ActiveFaviconEntry>
}

export const ACTIVE_FAVICON_POSITIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const ACTIVE_FAVICON_MISS_TTL_MS = 24 * 60 * 60 * 1000
export const ACTIVE_FAVICON_ENTRY_LIMIT = 600

const PROBE_TIMEOUT_MS = 8000
const FLUSH_DELAY_MS = 250
const CANDIDATE_PATHS = ['/favicon.ico', '/apple-touch-icon.png'] as const

type ActiveFaviconListener = (origin: string, src: string) => void

let storePayload: ActiveFaviconStorePayload | null = null
let storeLoadPromise: Promise<ActiveFaviconStorePayload> | null = null
let flushTimer: ReturnType<typeof setTimeout> | undefined
const resolvedSourcePromises = new Map<string, Promise<string | null>>()
const invalidatedAt = new Map<string, number>()
const resolutionListeners = new Set<ActiveFaviconListener>()

export function getActiveFaviconOrigin(pageUrl: unknown): string {
  const normalized = String(pageUrl ?? '').trim()
  if (!normalized) {
    return ''
  }
  try {
    const parsed = new URL(normalized)
    return /^https?:$/i.test(parsed.protocol) ? parsed.origin : ''
  } catch {
    return ''
  }
}

export function buildActiveFaviconCandidates(pageUrl: unknown): string[] {
  const origin = getActiveFaviconOrigin(pageUrl)
  if (!origin) {
    return []
  }
  return CANDIDATE_PATHS.map((path) => `${origin}${path}`)
}

export function isActiveFaviconEntryFresh(entry: ActiveFaviconEntry, now = Date.now()): boolean {
  const ttl = entry.src ? ACTIVE_FAVICON_POSITIVE_TTL_MS : ACTIVE_FAVICON_MISS_TTL_MS
  return now - entry.at < ttl
}

export function normalizeActiveFaviconStore(raw: unknown): ActiveFaviconStorePayload {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
  const rawEntries = source.entries && typeof source.entries === 'object' && !Array.isArray(source.entries)
    ? source.entries as Record<string, unknown>
    : {}
  const normalizedEntries = Object.entries(rawEntries)
    .map(([origin, value]) => [normalizeOriginKey(origin), normalizeActiveFaviconEntry(value)] as const)
    .filter((pair): pair is [string, ActiveFaviconEntry] => Boolean(pair[0] && pair[1]))
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, ACTIVE_FAVICON_ENTRY_LIMIT)
  const entries: Record<string, ActiveFaviconEntry> = {}
  for (const [origin, entry] of normalizedEntries) {
    entries[origin] = entry
  }
  return { version: 1, entries }
}

export function mergeActiveFaviconStorePayload(base: unknown, update: unknown): ActiveFaviconStorePayload {
  const merged = { ...normalizeActiveFaviconStore(base).entries }
  for (const [origin, entry] of Object.entries(normalizeActiveFaviconStore(update).entries)) {
    const existing = merged[origin]
    if (!existing || entry.at >= existing.at) {
      merged[origin] = entry
    }
  }
  return normalizeActiveFaviconStore({ version: 1, entries: merged })
}

export function getActiveFaviconSource(pageUrl: unknown): string {
  const origin = getActiveFaviconOrigin(pageUrl)
  if (!origin || !storePayload) {
    return ''
  }
  const entry = storePayload.entries[origin]
  if (!entry || !entry.src || !isActiveFaviconEntryFresh(entry)) {
    return ''
  }
  return entry.src
}

export function isActiveFaviconKnownMissing(pageUrl: unknown, now = Date.now()): boolean {
  const origin = getActiveFaviconOrigin(pageUrl)
  if (!origin || !storePayload) {
    return false
  }
  const entry = storePayload.entries[origin]
  return Boolean(entry && !entry.src && isActiveFaviconEntryFresh(entry, now))
}

export function loadActiveFaviconStore(): Promise<void> {
  return ensureActiveFaviconStore().then(() => undefined)
}

export function clearActiveFaviconSource(pageUrl: unknown): void {
  const origin = getActiveFaviconOrigin(pageUrl)
  if (!origin) {
    return
  }
  resolvedSourcePromises.delete(origin)
  const invalidate = (store: ActiveFaviconStorePayload) => {
    if (!store.entries[origin]) return
    invalidatedAt.set(origin, Date.now())
    delete store.entries[origin]
    scheduleActiveFaviconFlush()
  }
  if (storePayload) invalidate(storePayload)
  else void ensureActiveFaviconStore().then(invalidate).catch(() => {})
}

export function subscribeActiveFaviconResolution(listener: ActiveFaviconListener): () => void {
  resolutionListeners.add(listener)
  return () => {
    resolutionListeners.delete(listener)
  }
}

export async function resolveActiveFaviconSource(pageUrl: unknown): Promise<string | null> {
  const origin = getActiveFaviconOrigin(pageUrl)
  if (!origin) {
    return null
  }
  const store = await ensureActiveFaviconStore().catch(() => null)
  const entry = store?.entries[origin]
  if (entry && isActiveFaviconEntryFresh(entry)) {
    return entry.src || null
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null
  }
  const pending = resolvedSourcePromises.get(origin)
  if (pending) return pending
  const probe = probeActiveFavicon(origin).then(src => {
    if (resolvedSourcePromises.get(origin) !== probe) return null
    recordActiveFavicon(origin, src)
    return src
  }).finally(() => {
    if (resolvedSourcePromises.get(origin) === probe) resolvedSourcePromises.delete(origin)
  })
  resolvedSourcePromises.set(origin, probe)
  return probe
}

export async function resolveActiveFaviconForChromeSource(
  source: unknown,
  image?: HTMLImageElement | null
): Promise<string | null> {
  if (!isChromeFaviconSource(source)) {
    return null
  }
  const pageUrl = getChromeFaviconSourcePageUrl(source)
  if (!pageUrl) {
    return null
  }
  if (image && !(await matchesChromeDefaultFavicon(String(source), image))) {
    return null
  }
  return resolveActiveFaviconSource(pageUrl)
}

function normalizeOriginKey(value: unknown): string {
  const origin = String(value ?? '').trim()
  return getActiveFaviconOrigin(origin) === origin ? origin : ''
}

function normalizeActiveFaviconEntry(value: unknown): ActiveFaviconEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const entry = value as Record<string, unknown>
  const at = Number(entry.at)
  if (!Number.isFinite(at) || at <= 0) {
    return null
  }
  const src = String(entry.src ?? '').trim().slice(0, 4096)
  if (src && !/^https?:\/\//i.test(src)) {
    return null
  }
  return { src, at }
}

async function ensureActiveFaviconStore(): Promise<ActiveFaviconStorePayload> {
  if (storePayload) {
    return storePayload
  }
  if (!storeLoadPromise) {
    storeLoadPromise = getLocalStorage([STORAGE_KEYS.newTabActiveFavicons])
      .then((stored) => {
        storePayload = normalizeActiveFaviconStore(stored[STORAGE_KEYS.newTabActiveFavicons])
        return storePayload
      })
      .catch((error) => {
        storeLoadPromise = null
        throw error
      })
  }
  return storeLoadPromise
}

async function probeActiveFavicon(origin: string): Promise<string | null> {
  for (const candidate of CANDIDATE_PATHS) {
    const src = `${origin}${candidate}`
    if (await probeFaviconImage(src)) {
      return src
    }
  }
  return null
}

function probeFaviconImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image()
    let settled = false
    const finish = (loaded: boolean) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(loaded)
    }
    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS)
    image.decoding = 'async'
    image.referrerPolicy = 'no-referrer'
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0)
    image.onerror = () => finish(false)
    image.src = url
  })
}

function recordActiveFavicon(origin: string, src: string | null): void {
  const store = storePayload
  if (!store) {
    return
  }
  const normalizedSrc = src || ''
  store.entries[origin] = { src: normalizedSrc, at: Date.now() }
  storePayload = normalizeActiveFaviconStore(store)
  if (normalizedSrc) {
    for (const listener of resolutionListeners) {
      try {
        listener(origin, normalizedSrc)
      } catch (error) {
        console.warn('网站图标解析回调失败。', error)
      }
    }
  }
  scheduleActiveFaviconFlush()
}

function scheduleActiveFaviconFlush(): void {
  if (flushTimer !== undefined) {
    return
  }
  flushTimer = setTimeout(() => {
    flushTimer = undefined
    void flushActiveFaviconStore()
  }, FLUSH_DELAY_MS)
}

async function flushActiveFaviconStore(): Promise<void> {
  if (!storePayload) return
  try {
    const stored = await getLocalStorage([STORAGE_KEYS.newTabActiveFavicons])
    const previous = normalizeActiveFaviconStore(stored[STORAGE_KEYS.newTabActiveFavicons])
    // A merge must not resurrect the cached icon while a manual refresh is in flight.
    const invalidations = new Map(invalidatedAt)
    for (const [origin, at] of invalidations) {
      if (previous.entries[origin]?.at <= at) delete previous.entries[origin]
    }
    const merged = mergeActiveFaviconStorePayload(previous, storePayload)
    storePayload = merged
    await setLocalStorage({ [STORAGE_KEYS.newTabActiveFavicons]: merged })
    for (const [origin, at] of invalidations) {
      if (invalidatedAt.get(origin) === at) invalidatedAt.delete(origin)
    }
  } catch (error) {
    console.warn('新标签页网站图标缓存保存失败。', error)
  }
}
