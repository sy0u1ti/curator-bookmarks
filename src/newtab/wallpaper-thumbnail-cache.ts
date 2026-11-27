export interface ThumbnailDimensions {
  width: number
  height: number
}

export interface ResolvedGalleryThumbnail {
  src: string
  isObjectUrl: boolean
}

export interface WallpaperThumbnailCacheOptions {
  maxEntries?: number
  maxConcurrency?: number
  targetMaxDimension?: number
  fetchTimeoutMs?: number
  fetchImpl?: typeof fetch
  createImageBitmapImpl?: (
    blob: Blob,
    options?: ImageBitmapOptions
  ) => Promise<ImageBitmap>
  encodeBitmapToBlob?: (bitmap: ImageBitmap) => Promise<Blob | null>
  createObjectUrl?: (blob: Blob) => string
  revokeObjectUrl?: (url: string) => void
}

export interface AcquireThumbnailOptions {
  priority?: 'high' | 'normal'
}

export interface WallpaperThumbnailCache {
  peek: (url: string) => ResolvedGalleryThumbnail | null
  retain: (url: string, expectedSrc?: string) => () => void
  release: (url: string) => void
  invalidate: (url: string, expectedSrc?: string) => void
  isObjectUrlRevealed: (url: string, src: string) => boolean
  markObjectUrlRevealed: (url: string, src: string) => boolean
  acquire: (
    url: string,
    signal?: AbortSignal,
    options?: AcquireThumbnailOptions
  ) => Promise<ResolvedGalleryThumbnail>
  setPaused: (paused: boolean) => void
  clear: () => void
  getStats: () => {
    cachedEntries: number
    activeTasks: number
    queuedTasks: number
    paused: boolean
  }
}

interface CacheEntry {
  url: string
  src: string
  isObjectUrl: boolean
  refCount: number
  evicted: boolean
  revealed: boolean
  invalidated: boolean
}

interface Waiter {
  resolve: (result: ResolvedGalleryThumbnail) => void
  reject: (error: unknown) => void
  signal?: AbortSignal
  abortHandler?: () => void
}

interface PendingThumbnailTask {
  url: string
  generation: number
  started: boolean
  priority: 'high' | 'normal'
  controller: AbortController
  waiters: Set<Waiter>
}

const DEFAULT_MAX_ENTRIES = 96
const DEFAULT_MAX_CONCURRENCY = 2
const DEFAULT_FETCH_TIMEOUT_MS = 12_000
const MIN_THUMBNAIL_DIMENSION = 384
const MAX_THUMBNAIL_DIMENSION = 480
const WIKIMEDIA_LARGE_THUMB_PATTERN = /\/(\d+)px-[^/?#]+/i
const WIKIMEDIA_DOWNSAMPLE_THRESHOLD_PX = 1280
const HEADER_SNIFF_BYTES = 65_536

function createAbortError(): Error {
  const error = new Error('Thumbnail request aborted')
  error.name = 'AbortError'
  return error
}

export function resolveDefaultThumbnailMaxDimension(): number {
  const rawDpr =
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as { devicePixelRatio?: number }).devicePixelRatio === 'number' &&
    Number.isFinite((globalThis as { devicePixelRatio?: number }).devicePixelRatio)
      ? (globalThis as { devicePixelRatio: number }).devicePixelRatio
      : 1
  const scaled = Math.round(280 * Math.min(Math.max(rawDpr, 1), 2))
  return Math.min(MAX_THUMBNAIL_DIMENSION, Math.max(MIN_THUMBNAIL_DIMENSION, scaled))
}

export function shouldDownsampleGalleryThumbnail(imageSrc: string, fullUrl: string): boolean {
  const trimmedSrc = typeof imageSrc === 'string' ? imageSrc.trim() : ''
  const trimmedFull = typeof fullUrl === 'string' ? fullUrl.trim() : ''
  if (!trimmedSrc || !trimmedSrc.startsWith('https://')) {
    return false
  }
  if (trimmedFull && trimmedSrc === trimmedFull) {
    return true
  }
  const wikimediaThumbMatch = trimmedSrc.match(WIKIMEDIA_LARGE_THUMB_PATTERN)
  if (wikimediaThumbMatch?.[1]) {
    const thumbWidth = Number.parseInt(wikimediaThumbMatch[1], 10)
    if (Number.isFinite(thumbWidth) && thumbWidth > WIKIMEDIA_DOWNSAMPLE_THRESHOLD_PX) {
      return true
    }
  }
  return false
}

export function parseImageHeaderDimensions(bytes: Uint8Array): ThumbnailDimensions | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24) {
    return null
  }

  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : null
  }

  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk0 = bytes[12]
    const chunk1 = bytes[13]
    const chunk2 = bytes[14]
    const chunk3 = bytes[15]

    if (chunk0 === 0x56 && chunk1 === 0x50 && chunk2 === 0x38 && chunk3 === 0x58) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      return width > 0 && height > 0 ? { width, height } : null
    }

    if (chunk0 === 0x56 && chunk1 === 0x50 && chunk2 === 0x38 && chunk3 === 0x20) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : null
    }

    if (chunk0 === 0x56 && chunk1 === 0x50 && chunk2 === 0x38 && chunk3 === 0x4c) {
      const bits =
        bytes[21] |
        (bytes[22] << 8) |
        (bytes[23] << 16) |
        (bytes[24] << 24)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >>> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { width, height } : null
    }
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1
      }
      if (offset >= bytes.length) {
        break
      }
      const marker = bytes[offset]
      offset += 1
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > bytes.length) {
        break
      }
      const segmentLength = (bytes[offset] << 8) | bytes[offset + 1]
      if (segmentLength < 2 || offset + segmentLength > bytes.length) {
        break
      }
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
        if (offset + 7 <= bytes.length) {
          const height = (bytes[offset + 3] << 8) | bytes[offset + 4]
          const width = (bytes[offset + 5] << 8) | bytes[offset + 6]
          return width > 0 && height > 0 ? { width, height } : null
        }
        break
      }
      offset += segmentLength
    }
  }

  return null
}

export function computeThumbnailTargetDimensions(
  width: number,
  height: number,
  maxDimension: number
): ThumbnailDimensions | null {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(maxDimension) ||
    width <= 0 ||
    height <= 0 ||
    maxDimension <= 0
  ) {
    return null
  }
  const longestEdge = Math.max(width, height)
  if (longestEdge <= maxDimension) {
    return null
  }
  const scale = maxDimension / longestEdge
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}

function createSerializedSoftwareBitmapEncoder(): (bitmap: ImageBitmap) => Promise<Blob | null> {
  let sharedOffscreenCanvas: OffscreenCanvas | null = null
  let sharedOffscreenContext: OffscreenCanvasRenderingContext2D | null = null
  let sharedHtmlCanvas: HTMLCanvasElement | null = null
  let sharedHtmlContext: CanvasRenderingContext2D | null = null
  let encodeQueue: Promise<void> = Promise.resolve()

  async function encodeOnce(bitmap: ImageBitmap): Promise<Blob | null> {
    const width = Math.max(1, Math.round(bitmap.width))
    const height = Math.max(1, Math.round(bitmap.height))

    if (typeof OffscreenCanvas !== 'undefined') {
      if (!sharedOffscreenCanvas || !sharedOffscreenContext) {
        sharedOffscreenCanvas = new OffscreenCanvas(width, height)
        sharedOffscreenContext = sharedOffscreenCanvas.getContext('2d', {
          alpha: false,
          willReadFrequently: true
        })
      }
      if (!sharedOffscreenContext) {
        return null
      }
      if (sharedOffscreenCanvas.width !== width || sharedOffscreenCanvas.height !== height) {
        sharedOffscreenCanvas.width = width
        sharedOffscreenCanvas.height = height
      }
      sharedOffscreenContext.drawImage(bitmap, 0, 0, width, height)
      try {
        return await sharedOffscreenCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
      } catch {
        try {
          return await sharedOffscreenCanvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
        } catch {
          return null
        }
      }
    }

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      if (!sharedHtmlCanvas || !sharedHtmlContext) {
        sharedHtmlCanvas = document.createElement('canvas')
        sharedHtmlContext = sharedHtmlCanvas.getContext('2d', {
          alpha: false,
          willReadFrequently: true
        })
      }
      if (!sharedHtmlContext) {
        return null
      }
      if (sharedHtmlCanvas.width !== width || sharedHtmlCanvas.height !== height) {
        sharedHtmlCanvas.width = width
        sharedHtmlCanvas.height = height
      }
      sharedHtmlContext.drawImage(bitmap, 0, 0, width, height)
      return new Promise<Blob | null>((resolve) => {
        try {
          sharedHtmlCanvas!.toBlob(
            (jpegBlob) => {
              if (jpegBlob) {
                resolve(jpegBlob)
                return
              }
              try {
                sharedHtmlCanvas!.toBlob((webpBlob) => resolve(webpBlob), 'image/webp', 0.8)
              } catch {
                resolve(null)
              }
            },
            'image/jpeg',
            0.8
          )
        } catch {
          resolve(null)
        }
      })
    }

    return null
  }

  return (bitmap: ImageBitmap): Promise<Blob | null> => {
    const run = encodeQueue.then(() => encodeOnce(bitmap))
    encodeQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}

function yieldToNextPaint(): Promise<void> {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) {
          return
        }
        settled = true
        globalThis.clearTimeout(fallbackTimer)
        resolve()
      }
      const fallbackTimer = globalThis.setTimeout(finish, 32)
      const rafId = globalThis.requestAnimationFrame(() => {
        finish()
      })
      if (typeof rafId !== 'number') {
        finish()
      }
    })
  }
  return Promise.resolve()
}

export function createWallpaperThumbnailCache(
  options: WallpaperThumbnailCacheOptions = {}
): WallpaperThumbnailCache {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES))
  const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY))
  const fetchTimeoutMs = Math.max(
    100,
    Math.floor(options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS)
  )
  const targetMaxDimension = Math.max(
    64,
    Math.floor(options.targetMaxDimension ?? resolveDefaultThumbnailMaxDimension())
  )
  const fetchImpl =
    options.fetchImpl ??
    (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined)
  const createImageBitmapImpl =
    options.createImageBitmapImpl ??
    (typeof globalThis.createImageBitmap === 'function'
      ? globalThis.createImageBitmap.bind(globalThis)
      : undefined)
  const usesCustomEncoder = typeof options.encodeBitmapToBlob === 'function'
  const encodeBitmapToBlob = options.encodeBitmapToBlob ?? createSerializedSoftwareBitmapEncoder()
  const createObjectUrl =
    options.createObjectUrl ??
    (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL.bind(URL)
      : undefined)
  const revokeObjectUrl =
    options.revokeObjectUrl ??
    (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function'
      ? URL.revokeObjectURL.bind(URL)
      : undefined)

  const cache = new Map<string, CacheEntry>()
  const retainedEvictedEntries = new Map<string, CacheEntry[]>()
  const tasksByUrl = new Map<string, PendingThumbnailTask>()
  const activeTasks = new Set<PendingThumbnailTask>()
  const queue: PendingThumbnailTask[] = []
  let activeTaskCount = 0
  let cacheGeneration = 0
  let isPaused = false

  function safelyRevoke(entry: CacheEntry): void {
    if (!entry.isObjectUrl || !revokeObjectUrl) {
      return
    }
    try {
      revokeObjectUrl(entry.src)
    } catch {
    }
  }

  function touchEntry(url: string, entry: CacheEntry): void {
    cache.delete(url)
    cache.set(url, entry)
  }

  function retainEvictedEntry(entry: CacheEntry): void {
    if (!entry.isObjectUrl) {
      return
    }
    const list = retainedEvictedEntries.get(entry.url) ?? []
    if (!list.includes(entry)) {
      list.push(entry)
      retainedEvictedEntries.set(entry.url, list)
    }
  }

  function detachRetainedEvictedEntry(entry: CacheEntry): void {
    const list = retainedEvictedEntries.get(entry.url)
    if (!list) {
      return
    }
    const entryIndex = list.indexOf(entry)
    if (entryIndex >= 0) {
      list.splice(entryIndex, 1)
      if (list.length === 0) {
        retainedEvictedEntries.delete(entry.url)
      }
    }
  }

  function releaseCacheEntry(entry: CacheEntry): void {
    if (!entry.isObjectUrl) {
      return
    }
    entry.refCount = Math.max(0, entry.refCount - 1)
    if (entry.evicted && entry.refCount === 0) {
      detachRetainedEvictedEntry(entry)
      safelyRevoke(entry)
    }
  }

  function evictIfNeeded(protectedKey?: string): void {
    while (cache.size > maxEntries) {
      let oldestKey: string | undefined
      for (const [candidateKey, candidateEntry] of cache.entries()) {
        if (candidateKey !== protectedKey && candidateEntry.refCount <= 0) {
          oldestKey = candidateKey
          break
        }
      }
      if (oldestKey === undefined) {
        for (const candidateKey of cache.keys()) {
          if (candidateKey !== protectedKey) {
            oldestKey = candidateKey
            break
          }
        }
      }
      if (oldestKey === undefined) {
        break
      }
      const oldestEntry = cache.get(oldestKey)
      cache.delete(oldestKey)
      if (!oldestEntry) {
        continue
      }
      oldestEntry.evicted = true
      if (oldestEntry.refCount <= 0) {
        safelyRevoke(oldestEntry)
      } else if (oldestEntry.isObjectUrl) {
        retainEvictedEntry(oldestEntry)
      }
    }
  }

  function storeEntry(url: string, src: string, isObjectUrl: boolean): CacheEntry {
    const existing = cache.get(url)
    if (existing) {
      if (existing.src === src && existing.isObjectUrl === isObjectUrl) {
        touchEntry(url, existing)
        return existing
      }
      existing.evicted = true
      if (existing.refCount <= 0) {
        safelyRevoke(existing)
      } else if (existing.isObjectUrl) {
        retainEvictedEntry(existing)
      }
      cache.delete(url)
    }

    const nextEntry: CacheEntry = {
      url,
      src,
      isObjectUrl,
      refCount: 0,
      evicted: false,
      revealed: false,
      invalidated: false
    }
    cache.set(url, nextEntry)
    evictIfNeeded(url)
    return nextEntry
  }

  function peek(url: string): ResolvedGalleryThumbnail | null {
    const entry = cache.get(url)
    if (!entry) {
      return null
    }
    touchEntry(url, entry)
    return {
      src: entry.src,
      isObjectUrl: entry.isObjectUrl
    }
  }

  function findEntryForRetain(url: string, expectedSrc?: string): CacheEntry | undefined {
    const cached = cache.get(url)
    if (cached && cached.isObjectUrl && (!expectedSrc || cached.src === expectedSrc)) {
      return cached
    }
    if (expectedSrc) {
      const evictedList = retainedEvictedEntries.get(url)
      if (evictedList) {
        return evictedList.find((entry) => entry.isObjectUrl && entry.src === expectedSrc)
      }
    }
    return undefined
  }

  function retain(url: string, expectedSrc?: string): () => void {
    const entry = findEntryForRetain(url, expectedSrc)
    if (!entry) {
      return () => {}
    }
    entry.refCount += 1
    if (!entry.evicted && cache.get(url) === entry) {
      touchEntry(url, entry)
    }
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      releaseCacheEntry(entry)
    }
  }

  function release(url: string): void {
    const evictedList = retainedEvictedEntries.get(url)
    if (evictedList && evictedList.length > 0) {
      const oldestRetained = evictedList[0]
      if (oldestRetained) {
        releaseCacheEntry(oldestRetained)
        return
      }
    }

    const entry = cache.get(url)
    if (entry && entry.isObjectUrl) {
      releaseCacheEntry(entry)
    }
  }

  function invalidate(url: string, expectedSrc?: string): void {
    const entry = cache.get(url)
    if (entry && (!expectedSrc || entry.src === expectedSrc)) {
      cache.delete(url)
      entry.evicted = true
      entry.invalidated = true
      entry.revealed = false
      if (entry.refCount <= 0) {
        safelyRevoke(entry)
      } else if (entry.isObjectUrl) {
        retainEvictedEntry(entry)
      }
      return
    }
    if (expectedSrc) {
      const evictedList = retainedEvictedEntries.get(url)
      const evictedMatch = evictedList?.find(
        (candidate) => candidate.isObjectUrl && candidate.src === expectedSrc
      )
      if (evictedMatch) {
        evictedMatch.invalidated = true
        evictedMatch.revealed = false
      }
    }
  }

  function isObjectUrlRevealed(url: string, src: string): boolean {
    if (!url || !src) {
      return false
    }
    const entry = cache.get(url)
    return Boolean(
      entry &&
        entry.isObjectUrl &&
        entry.src === src &&
        !entry.invalidated &&
        entry.revealed
    )
  }

  function markObjectUrlRevealed(url: string, src: string): boolean {
    if (!url || !src) {
      return false
    }
    const entry = findEntryForRetain(url, src)
    if (!entry || entry.invalidated) {
      return false
    }
    entry.revealed = true
    return true
  }

  function detachWaiter(task: PendingThumbnailTask, waiter: Waiter): void {
    if (waiter.signal && waiter.abortHandler) {
      waiter.signal.removeEventListener('abort', waiter.abortHandler)
    }
    task.waiters.delete(waiter)
  }

  function settleTask(task: PendingThumbnailTask, result: ResolvedGalleryThumbnail): void {
    if (tasksByUrl.get(task.url) === task) {
      tasksByUrl.delete(task.url)
    }
    const waiters = [...task.waiters]
    task.waiters.clear()
    for (const waiter of waiters) {
      if (waiter.signal && waiter.abortHandler) {
        waiter.signal.removeEventListener('abort', waiter.abortHandler)
      }
      if (waiter.signal?.aborted) {
        waiter.reject(createAbortError())
      } else {
        waiter.resolve(result)
      }
    }
  }

  function cancelTaskIfUnused(task: PendingThumbnailTask): void {
    if (task.waiters.size > 0) {
      return
    }
    if (tasksByUrl.get(task.url) === task) {
      tasksByUrl.delete(task.url)
    }
    if (!task.started) {
      const queueIndex = queue.indexOf(task)
      if (queueIndex >= 0) {
        queue.splice(queueIndex, 1)
      }
    } else {
      task.controller.abort()
    }
  }

  async function generateDownsampledThumbnail(
    url: string,
    signal: AbortSignal
  ): Promise<{ result: ResolvedGalleryThumbnail; cacheable: boolean }> {
    if (!fetchImpl || !createImageBitmapImpl || !createObjectUrl) {
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: true
      }
    }

    const requestController = new AbortController()
    let timedOut = false
    const handleOuterAbort = () => {
      requestController.abort()
    }
    if (signal.aborted) {
      throw createAbortError()
    }
    signal.addEventListener('abort', handleOuterAbort, { once: true })
    const timeoutHandle = globalThis.setTimeout(() => {
      timedOut = true
      requestController.abort()
    }, fetchTimeoutMs)

    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: requestController.signal
      })
    } catch (error) {
      globalThis.clearTimeout(timeoutHandle)
      signal.removeEventListener('abort', handleOuterAbort)
      if (signal.aborted) {
        throw createAbortError()
      }
      if (timedOut) {
        return {
          result: { src: url, isObjectUrl: false },
          cacheable: false
        }
      }
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: error instanceof TypeError
      }
    }

    if (signal.aborted) {
      globalThis.clearTimeout(timeoutHandle)
      signal.removeEventListener('abort', handleOuterAbort)
      throw createAbortError()
    }

    if (response.type === 'opaque') {
      globalThis.clearTimeout(timeoutHandle)
      signal.removeEventListener('abort', handleOuterAbort)
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: true
      }
    }

    if (!response.ok) {
      globalThis.clearTimeout(timeoutHandle)
      signal.removeEventListener('abort', handleOuterAbort)
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: false
      }
    }

    let blob: Blob
    try {
      blob = await response.blob()
    } catch {
      if (signal.aborted) {
        throw createAbortError()
      }
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: false
      }
    } finally {
      globalThis.clearTimeout(timeoutHandle)
      signal.removeEventListener('abort', handleOuterAbort)
    }

    if (signal.aborted) {
      throw createAbortError()
    }

    if (
      !blob ||
      blob.size <= 0 ||
      (blob.type &&
        !blob.type.startsWith('image/') &&
        blob.type !== 'application/octet-stream')
    ) {
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: false
      }
    }

    let parsedDimensions: ThumbnailDimensions | null = null
    try {
      const headerBuffer = await blob.slice(0, HEADER_SNIFF_BYTES).arrayBuffer()
      parsedDimensions = parseImageHeaderDimensions(new Uint8Array(headerBuffer))
    } catch {
      parsedDimensions = null
    }

    if (signal.aborted) {
      throw createAbortError()
    }

    let bitmapOptions: ImageBitmapOptions = {
      resizeWidth: targetMaxDimension,
      resizeQuality: 'medium'
    }

    if (parsedDimensions) {
      const target = computeThumbnailTargetDimensions(
        parsedDimensions.width,
        parsedDimensions.height,
        targetMaxDimension
      )
      if (!target) {
        return {
          result: { src: createObjectUrl(blob), isObjectUrl: true },
          cacheable: true
        }
      }
      bitmapOptions = {
        resizeWidth: target.width,
        resizeHeight: target.height,
        resizeQuality: 'medium'
      }
    }

    let bitmap: ImageBitmap | null = null
    try {
      bitmap = await createImageBitmapImpl(blob, bitmapOptions)
      if (signal.aborted) {
        throw createAbortError()
      }
      if (!usesCustomEncoder) {
        await yieldToNextPaint()
        if (signal.aborted) {
          throw createAbortError()
        }
      }
      const encodedBlob = await encodeBitmapToBlob(bitmap)
      if (signal.aborted) {
        throw createAbortError()
      }
      if (!encodedBlob || encodedBlob.size <= 0) {
        return {
          result: { src: url, isObjectUrl: false },
          cacheable: false
        }
      }
      return {
        result: { src: createObjectUrl(encodedBlob), isObjectUrl: true },
        cacheable: true
      }
    } catch {
      if (signal.aborted) {
        throw createAbortError()
      }
      return {
        result: { src: url, isObjectUrl: false },
        cacheable: false
      }
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try {
          bitmap.close()
        } catch {
        }
      }
    }
  }

  function pumpQueue(): void {
    if (isPaused) {
      return
    }
    while (!isPaused && activeTaskCount < maxConcurrency && queue.length > 0) {
      const nextTask = queue.shift()
      if (!nextTask || nextTask.waiters.size === 0) {
        continue
      }
      nextTask.started = true
      activeTasks.add(nextTask)
      activeTaskCount += 1
      let slotReleased = false
      const releaseActiveSlot = () => {
        if (slotReleased) {
          return
        }
        slotReleased = true
        activeTasks.delete(nextTask)
        activeTaskCount = Math.max(0, activeTaskCount - 1)
      }

      void generateDownsampledThumbnail(nextTask.url, nextTask.controller.signal)
        .then(({ result, cacheable }) => {
          releaseActiveSlot()
          if (
            nextTask.generation !== cacheGeneration ||
            nextTask.controller.signal.aborted ||
            nextTask.waiters.size === 0
          ) {
            if (result.isObjectUrl && revokeObjectUrl) {
              try {
                revokeObjectUrl(result.src)
              } catch {
              }
            }
            if (tasksByUrl.get(nextTask.url) === nextTask) {
              tasksByUrl.delete(nextTask.url)
            }
            return
          }
          if (cacheable) {
            storeEntry(nextTask.url, result.src, result.isObjectUrl)
          }
          settleTask(nextTask, result)
        })
        .catch(() => {
          releaseActiveSlot()
          if (
            nextTask.generation !== cacheGeneration ||
            nextTask.controller.signal.aborted ||
            nextTask.waiters.size === 0
          ) {
            if (tasksByUrl.get(nextTask.url) === nextTask) {
              tasksByUrl.delete(nextTask.url)
            }
            return
          }
          settleTask(nextTask, { src: nextTask.url, isObjectUrl: false })
        })
        .finally(() => {
          releaseActiveSlot()
          pumpQueue()
        })
    }
  }

  function enqueueTask(task: PendingThumbnailTask): void {
    if (task.priority === 'high') {
      const firstNormalIndex = queue.findIndex((entry) => entry.priority !== 'high')
      if (firstNormalIndex >= 0) {
        queue.splice(firstNormalIndex, 0, task)
      } else {
        queue.push(task)
      }
      return
    }
    queue.push(task)
  }

  function promoteTaskIfQueued(task: PendingThumbnailTask): void {
    if (task.started || task.priority === 'high') {
      return
    }
    const existingIndex = queue.indexOf(task)
    if (existingIndex < 0) {
      return
    }
    queue.splice(existingIndex, 1)
    task.priority = 'high'
    enqueueTask(task)
  }

  function acquire(
    url: string,
    signal?: AbortSignal,
    acquireOptions?: AcquireThumbnailOptions
  ): Promise<ResolvedGalleryThumbnail> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError())
    }

    const cached = peek(url)
    if (cached) {
      return Promise.resolve(cached)
    }

    const priority = acquireOptions?.priority === 'high' ? 'high' : 'normal'

    return new Promise<ResolvedGalleryThumbnail>((resolve, reject) => {
      let task = tasksByUrl.get(url)
      if (!task) {
        task = {
          url,
          generation: cacheGeneration,
          started: false,
          priority,
          controller: new AbortController(),
          waiters: new Set()
        }
        tasksByUrl.set(url, task)
        enqueueTask(task)
      } else if (priority === 'high') {
        promoteTaskIfQueued(task)
      }

      const waiter: Waiter = { resolve, reject, signal }
      if (signal) {
        const abortHandler = () => {
          detachWaiter(task!, waiter)
          reject(createAbortError())
          cancelTaskIfUnused(task!)
        }
        waiter.abortHandler = abortHandler
        signal.addEventListener('abort', abortHandler, { once: true })
      }

      task.waiters.add(waiter)
      pumpQueue()
    })
  }

  function setPaused(paused: boolean): void {
    const nextPaused = Boolean(paused)
    if (isPaused === nextPaused) {
      return
    }
    isPaused = nextPaused
    if (!isPaused) {
      pumpQueue()
    }
  }

  function clear(): void {
    cacheGeneration += 1
    isPaused = false
    const tasksToAbort = new Set<PendingThumbnailTask>([
      ...tasksByUrl.values(),
      ...activeTasks.values()
    ])
    for (const task of tasksToAbort) {
      task.controller.abort()
      const waiters = [...task.waiters]
      task.waiters.clear()
      for (const waiter of waiters) {
        if (waiter.signal && waiter.abortHandler) {
          waiter.signal.removeEventListener('abort', waiter.abortHandler)
        }
        waiter.reject(createAbortError())
      }
    }
    tasksByUrl.clear()
    queue.length = 0

    for (const [url, entry] of cache.entries()) {
      entry.evicted = true
      if (entry.refCount <= 0) {
        safelyRevoke(entry)
      } else if (entry.isObjectUrl) {
        retainEvictedEntry(entry)
      }
    }
    cache.clear()
  }

  function getStats() {
    return {
      cachedEntries: cache.size,
      activeTasks: activeTaskCount,
      queuedTasks: queue.length,
      paused: isPaused
    }
  }

  return {
    peek,
    retain,
    release,
    invalidate,
    isObjectUrlRevealed,
    markObjectUrlRevealed,
    acquire,
    setPaused,
    clear,
    getStats
  }
}

export const defaultWallpaperThumbnailCache = createWallpaperThumbnailCache()

export type WallpaperThumbnailRevealState = 'pending' | 'rehydrating' | 'revealed' | 'cached'

export interface WallpaperThumbnailMountDecision {
  initialState: WallpaperThumbnailRevealState
  skipReveal: boolean
  directHit: boolean
  capturedEpoch: number
}

export type WallpaperThumbnailObjectUrlRegistry = Pick<
  WallpaperThumbnailCache,
  'isObjectUrlRevealed' | 'markObjectUrlRevealed'
>

export interface WallpaperThumbnailRevealTracker {
  getDirectUrlEpoch: (url: string) => number
  isDirectImageLoaded: (url: string) => boolean
  isDirectUrlRevealed: (url: string) => boolean
  isBlobSourceRevealed: (sourceKey: string) => boolean
  resolveMountDecision: (options: {
    sourceKey: string
    displaySrc: string
    isObjectUrl: boolean
  }) => WallpaperThumbnailMountDecision
  recordSettled: (options: {
    sourceKey: string
    displaySrc: string
    isObjectUrl: boolean
    capturedEpoch: number
    wasWarmHit: boolean
  }) => boolean
  invalidateDirectUrl: (url: string, expectedEpoch: number, sourceKey?: string) => boolean
}

function touchBoundedSet(set: Set<string>, key: string, maxEntries: number): void {
  if (!key) {
    return
  }
  set.delete(key)
  set.add(key)
  if (set.size > maxEntries) {
    const oldest = set.values().next().value
    if (oldest !== undefined) {
      set.delete(oldest)
    }
  }
}

export function resolveWallpaperThumbnailMountDecision(options: {
  sourceKey: string
  displaySrc: string
  isObjectUrl: boolean
  isDirectImageLoaded: (src: string) => boolean
  isDirectUrlRevealed: (url: string) => boolean
  isBlobSourceRevealed: (sourceKey: string) => boolean
  isObjectUrlRevealed?: (sourceKey: string, displaySrc: string) => boolean
  directUrlEpoch?: number
}): WallpaperThumbnailMountDecision {
  if (options.isObjectUrl) {
    const instanceRevealed = Boolean(
      options.sourceKey &&
        options.displaySrc &&
        options.isObjectUrlRevealed?.(options.sourceKey, options.displaySrc)
    )
    const sourceRevealed = Boolean(options.sourceKey) && options.isBlobSourceRevealed(options.sourceKey)
    const skipReveal = instanceRevealed || sourceRevealed
    return {
      initialState: skipReveal ? 'rehydrating' : 'pending',
      skipReveal,
      directHit: false,
      capturedEpoch: 0
    }
  }

  const directHit = Boolean(options.displaySrc) && options.isDirectImageLoaded(options.displaySrc)
  const skipReveal =
    directHit ||
    (Boolean(options.displaySrc) && options.isDirectUrlRevealed(options.displaySrc)) ||
    (Boolean(options.sourceKey) && options.isDirectUrlRevealed(options.sourceKey))
  return {
    initialState: directHit ? 'cached' : skipReveal ? 'rehydrating' : 'pending',
    skipReveal,
    directHit,
    capturedEpoch: options.displaySrc ? (options.directUrlEpoch ?? 0) : 0
  }
}

export function resolveWallpaperThumbnailSettledState(skipReveal: boolean): 'cached' | 'revealed' {
  return skipReveal ? 'cached' : 'revealed'
}

export function createWallpaperThumbnailRevealTracker(
  maxEntries = 240,
  objectUrlRegistry?: WallpaperThumbnailObjectUrlRegistry
): WallpaperThumbnailRevealTracker {
  const limit = Math.max(1, Math.floor(maxEntries))
  const loadedDirectUrls = new Set<string>()
  const revealedDirectUrls = new Set<string>()
  const revealedBlobSourceKeys = new Set<string>()
  const directUrlEpochs = new Map<string, number>()

  function getDirectUrlEpoch(url: string): number {
    return url ? (directUrlEpochs.get(url) ?? 0) : 0
  }

  function isDirectImageLoaded(url: string): boolean {
    return Boolean(url) && loadedDirectUrls.has(url)
  }

  function isDirectUrlRevealed(url: string): boolean {
    return Boolean(url) && revealedDirectUrls.has(url)
  }

  function isBlobSourceRevealed(sourceKey: string): boolean {
    return Boolean(sourceKey) && revealedBlobSourceKeys.has(sourceKey)
  }

  function resolveMountDecision(options: {
    sourceKey: string
    displaySrc: string
    isObjectUrl: boolean
  }): WallpaperThumbnailMountDecision {
    return resolveWallpaperThumbnailMountDecision({
      ...options,
      isDirectImageLoaded,
      isDirectUrlRevealed,
      isBlobSourceRevealed,
      isObjectUrlRevealed: objectUrlRegistry
        ? (sourceKey, displaySrc) => objectUrlRegistry.isObjectUrlRevealed(sourceKey, displaySrc)
        : undefined,
      directUrlEpoch: getDirectUrlEpoch(options.displaySrc)
    })
  }

  function recordSettled(options: {
    sourceKey: string
    displaySrc: string
    isObjectUrl: boolean
    capturedEpoch: number
    wasWarmHit: boolean
  }): boolean {
    if (options.isObjectUrl) {
      if (objectUrlRegistry) {
        if (!objectUrlRegistry.markObjectUrlRevealed(options.sourceKey, options.displaySrc)) {
          return false
        }
      }
      touchBoundedSet(revealedBlobSourceKeys, options.sourceKey, limit)
      return true
    }
    if (!options.displaySrc || getDirectUrlEpoch(options.displaySrc) !== options.capturedEpoch) {
      return false
    }
    if (options.wasWarmHit) {
      const stillLoaded = loadedDirectUrls.has(options.displaySrc)
      if (stillLoaded) {
        touchBoundedSet(loadedDirectUrls, options.displaySrc, limit)
      }
      if (revealedDirectUrls.has(options.displaySrc)) {
        touchBoundedSet(revealedDirectUrls, options.displaySrc, limit)
      }
      if (options.sourceKey && options.sourceKey !== options.displaySrc && revealedDirectUrls.has(options.sourceKey)) {
        touchBoundedSet(revealedDirectUrls, options.sourceKey, limit)
      }
      return stillLoaded
    }
    touchBoundedSet(loadedDirectUrls, options.displaySrc, limit)
    touchBoundedSet(revealedDirectUrls, options.displaySrc, limit)
    if (options.sourceKey && options.sourceKey !== options.displaySrc) {
      touchBoundedSet(revealedDirectUrls, options.sourceKey, limit)
    }
    return true
  }

  function invalidateDirectUrl(url: string, expectedEpoch: number, sourceKey?: string): boolean {
    if (!url || getDirectUrlEpoch(url) !== expectedEpoch) {
      return false
    }
    directUrlEpochs.set(url, expectedEpoch + 1)
    loadedDirectUrls.delete(url)
    revealedDirectUrls.delete(url)
    if (sourceKey && sourceKey !== url) {
      revealedDirectUrls.delete(sourceKey)
    }
    return true
  }

  return {
    getDirectUrlEpoch,
    isDirectImageLoaded,
    isDirectUrlRevealed,
    isBlobSourceRevealed,
    resolveMountDecision,
    recordSettled,
    invalidateDirectUrl
  }
}
