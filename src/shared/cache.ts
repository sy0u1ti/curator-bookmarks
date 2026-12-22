export interface MemoryCacheOptions<K> {
  maxEntries: number
  ttlMs?: number
  staleTtlMs?: number
  version?: string
  normalizeKey?: (key: K) => K
  now?: () => number
}

interface MemoryCacheEntry<V> {
  value: V
  version: string
  updatedAt: number
}

interface InFlightEntry<V> {
  promise: Promise<V>
  generation: number
  keyVersion: number
}

export interface MemoryCacheLoadOptions {
  forceRefresh?: boolean
  staleWhileRevalidate?: boolean
}

export interface MemoryCache<K, V> {
  readonly size: number
  get(key: K): V | undefined
  peek(key: K): V | undefined
  has(key: K): boolean
  set(key: K, value: V): void
  getOrLoad(key: K, loader: () => Promise<V>, options?: MemoryCacheLoadOptions): Promise<V>
  delete(key: K): boolean
  clear(): void
  prune(): void
  keys(): IterableIterator<K>
  setVersion(version: string): void
}

export function createMemoryCache<K, V>(options: MemoryCacheOptions<K>): MemoryCache<K, V> {
  const maxEntries = Math.max(0, Math.floor(Number(options.maxEntries) || 0))
  const ttlMs = normalizeTtl(options.ttlMs)
  const staleTtlMs = normalizeTtl(options.staleTtlMs)
  const normalizeKey = options.normalizeKey || ((key: K) => key)
  const now = options.now || Date.now
  let version = String(options.version || '1')
  let generation = 0
  const entries = new Map<K, MemoryCacheEntry<V>>()
  const inFlight = new Map<K, InFlightEntry<V>>()
  const keyVersions = new Map<K, number>()

  function normalizeCacheKey(key: K): K {
    return normalizeKey(key)
  }

  function bumpKeyVersion(normalizedKey: K): number {
    const next = (keyVersions.get(normalizedKey) ?? 0) + 1
    keyVersions.set(normalizedKey, next)
    return next
  }

  function isExpired(entry: MemoryCacheEntry<V>, timestamp = now()): boolean {
    if (entry.version !== version) {
      return true
    }

    return ttlMs !== null && timestamp - entry.updatedAt >= ttlMs
  }

  function isWithinStaleWindow(entry: MemoryCacheEntry<V>, timestamp = now()): boolean {
    if (entry.version !== version || ttlMs === null) {
      return false
    }
    const maxStaleAge = staleTtlMs !== null ? ttlMs + staleTtlMs : ttlMs * 2
    return timestamp - entry.updatedAt < maxStaleAge
  }

  function evictOverflow() {
    if (maxEntries <= 0) {
      entries.clear()
      return
    }

    while (entries.size > maxEntries) {
      const oldest = entries.keys().next()
      if (oldest.done) {
        return
      }
      entries.delete(oldest.value)
    }
  }

  function startSingleflightLoad(normalizedKey: K, loader: () => Promise<V>): Promise<V> {
    const currentGeneration = generation
    const currentKeyVersion = keyVersions.get(normalizedKey) ?? 0
    const existing = inFlight.get(normalizedKey)
    if (
      existing &&
      existing.generation === currentGeneration &&
      existing.keyVersion === currentKeyVersion
    ) {
      return existing.promise
    }

    let rawPromise: Promise<V>
    try {
      rawPromise = Promise.resolve(loader())
    } catch (error) {
      rawPromise = Promise.reject(error)
    }

    const promise = rawPromise
      .then((value) => {
        // Only commit if neither clear/setVersion nor explicit delete/set invalidated this key.
        if (
          generation === currentGeneration &&
          (keyVersions.get(normalizedKey) ?? 0) === currentKeyVersion
        ) {
          entries.delete(normalizedKey)
          entries.set(normalizedKey, {
            value,
            version,
            updatedAt: now()
          })
          evictOverflow()
        }
        return value
      })
      .finally(() => {
        const active = inFlight.get(normalizedKey)
        if (active && active.promise === promise) {
          inFlight.delete(normalizedKey)
        }
      })

    inFlight.set(normalizedKey, {
      promise,
      generation: currentGeneration,
      keyVersion: currentKeyVersion
    })
    return promise
  }

  const cache: MemoryCache<K, V> = {
    get size() {
      cache.prune()
      return entries.size
    },

    get(key: K) {
      const normalizedKey = normalizeCacheKey(key)
      const entry = entries.get(normalizedKey)
      if (!entry) {
        return undefined
      }

      if (isExpired(entry)) {
        if (staleTtlMs === null || !isWithinStaleWindow(entry)) {
          entries.delete(normalizedKey)
        }
        return undefined
      }

      entries.delete(normalizedKey)
      entries.set(normalizedKey, entry)
      return entry.value
    },

    peek(key: K) {
      const normalizedKey = normalizeCacheKey(key)
      const entry = entries.get(normalizedKey)
      if (!entry || isExpired(entry)) {
        return undefined
      }
      return entry.value
    },

    has(key: K) {
      const normalizedKey = normalizeCacheKey(key)
      const entry = entries.get(normalizedKey)
      if (!entry) {
        return false
      }

      if (isExpired(entry)) {
        if (staleTtlMs === null || !isWithinStaleWindow(entry)) {
          entries.delete(normalizedKey)
        }
        return false
      }

      entries.delete(normalizedKey)
      entries.set(normalizedKey, entry)
      return true
    },

    set(key: K, value: V) {
      const normalizedKey = normalizeCacheKey(key)
      bumpKeyVersion(normalizedKey)
      inFlight.delete(normalizedKey)
      entries.delete(normalizedKey)
      entries.set(normalizedKey, {
        value,
        version,
        updatedAt: now()
      })
      evictOverflow()
    },

    getOrLoad(key: K, loader: () => Promise<V>, loadOptions: MemoryCacheLoadOptions = {}) {
      const normalizedKey = normalizeCacheKey(key)
      const entry = entries.get(normalizedKey)
      const timestamp = now()

      if (entry && !loadOptions.forceRefresh) {
        if (!isExpired(entry, timestamp)) {
          entries.delete(normalizedKey)
          entries.set(normalizedKey, entry)
          return Promise.resolve(entry.value)
        }
        if (loadOptions.staleWhileRevalidate && isWithinStaleWindow(entry, timestamp)) {
          void startSingleflightLoad(normalizedKey, loader).catch(() => {})
          return Promise.resolve(entry.value)
        }
      }

      return startSingleflightLoad(normalizedKey, loader)
    },

    delete(key: K) {
      const normalizedKey = normalizeCacheKey(key)
      bumpKeyVersion(normalizedKey)
      inFlight.delete(normalizedKey)
      return entries.delete(normalizedKey)
    },

    clear() {
      generation += 1
      entries.clear()
      inFlight.clear()
      keyVersions.clear()
    },

    prune() {
      const timestamp = now()
      for (const [key, entry] of entries) {
        if (isExpired(entry, timestamp)) {
          entries.delete(key)
        }
      }
      evictOverflow()
    },

    keys() {
      cache.prune()
      return entries.keys()
    },

    setVersion(nextVersion: string) {
      const normalizedVersion = String(nextVersion || '1')
      if (normalizedVersion === version) {
        return
      }

      version = normalizedVersion
      generation += 1
      entries.clear()
      inFlight.clear()
      keyVersions.clear()
    }
  }

  return cache
}

function normalizeTtl(value: unknown): number | null {
  const ttl = Math.floor(Number(value))
  return Number.isFinite(ttl) && ttl > 0 ? ttl : null
}
