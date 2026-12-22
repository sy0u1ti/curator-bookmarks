export const CURATOR_DATA_DB_NAME = 'curatorData'
export const CURATOR_DATA_DB_VERSION = 1

export const CURATOR_DATA_STORES = {
  bookmarkTags: 'bookmarkTags',
  contentSnapshots: 'contentSnapshots',
  activityRecords: 'activityRecords',
  metadata: 'metadata'
} as const

type CuratorDataStoreName = (typeof CURATOR_DATA_STORES)[keyof typeof CURATOR_DATA_STORES]

const STORE_KEY_PATHS: Record<CuratorDataStoreName, string> = {
  [CURATOR_DATA_STORES.bookmarkTags]: 'bookmarkId',
  [CURATOR_DATA_STORES.contentSnapshots]: 'bookmarkId',
  [CURATOR_DATA_STORES.activityRecords]: 'bookmarkId',
  [CURATOR_DATA_STORES.metadata]: 'key'
}

let curatorDataDbPromise: Promise<IDBDatabase> | null = null
let curatorDataDbFailureForTest: ((operation: string) => Error | null | undefined) | null = null

export interface CuratorDataStoreMeta {
  key: string
  version: 1
  updatedAt: number
  recordCount: number
  migratedAt: number
  compactedAt?: number
  clearedAt?: number
  revision?: string
  commitSeq?: number
  prevRevisions?: string[]
}

export const CURATOR_DATA_STORE_MAX_PREV_REVISIONS = 16

export function isCuratorDataDbAvailable(): boolean {
  const factory = getIndexedDbFactory()
  return Boolean(factory && typeof factory.open === 'function')
}

export async function readCuratorDataStore<T extends object>(
  storeName: CuratorDataStoreName
): Promise<T[]> {
  return withCuratorDataDb((db) =>
    runCuratorDataValueRequest<T[]>(db, storeName, 'readonly', (store) => store.getAll())
  )
}

export async function readCuratorDataStoreWithMeta<T extends object>(
  storeName: CuratorDataStoreName,
  metaKey: string
): Promise<{ meta: CuratorDataStoreMeta | null; records: T[]; storedCount: number }> {
  return withCuratorDataDb((db) => new Promise<{ meta: CuratorDataStoreMeta | null; records: T[]; storedCount: number }>((resolve, reject) => {
    const transaction = db.transaction([storeName, CURATOR_DATA_STORES.metadata], 'readonly')
    const metaRequest = transaction.objectStore(CURATOR_DATA_STORES.metadata).get(metaKey)
    const recordsRequest = transaction.objectStore(storeName).getAll() as IDBRequest<T[]>
    transaction.addEventListener('complete', () => {
      const rawMeta = metaRequest.result as CuratorDataStoreMeta | undefined
      const meta = rawMeta && typeof rawMeta === 'object' ? rawMeta : null
      const records = recordsRequest.result || []
      resolve({
        meta,
        records,
        storedCount: records.length
      })
    })
    transaction.addEventListener('error', () => {
      reject(transaction.error || new Error('数据仓库读取失败。'))
    })
    transaction.addEventListener('abort', () => {
      reject(transaction.error || new Error('数据仓库读取中断。'))
    })
  }))
}

export async function readExistingCuratorDataStoreWithMeta<T extends object>(
  storeName: CuratorDataStoreName,
  metaKey: string
): Promise<{ meta: CuratorDataStoreMeta | null; records: T[]; storedCount: number } | null> {
  const factory = getIndexedDbFactory()
  if (!factory) {
    throw new Error('IndexedDB is unavailable.')
  }
  if (typeof factory.databases === 'function') {
    let databases: IDBDatabaseInfo[] | null = null
    try {
      databases = await factory.databases()
    } catch {
      databases = null
    }
    if (Array.isArray(databases)) {
      const existingEntry = databases.find((entry) => entry?.name === CURATOR_DATA_DB_NAME)
      if (!existingEntry) {
        return null
      }
      if (typeof existingEntry.version === 'number' && existingEntry.version > CURATOR_DATA_DB_VERSION) {
        throw new DOMException(
          `The requested version (${CURATOR_DATA_DB_VERSION}) is less than the existing version (${existingEntry.version}).`,
          'VersionError'
        )
      }
    }
  }

  const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
    let abortedNewDb = false
    let request: IDBOpenDBRequest
    try {
      request = factory.open(CURATOR_DATA_DB_NAME)
    } catch (error) {
      reject(error)
      return
    }
    request.addEventListener('upgradeneeded', () => {
      abortedNewDb = true
      try {
        request.transaction?.abort()
      } catch {
        // Ignore abort errors when preventing accidental DB creation on read-only probes.
      }
    })
    request.addEventListener('success', () => {
      const result = request.result
      if (abortedNewDb) {
        result.close()
        resolve(null)
        return
      }
      resolve(result)
    })
    request.addEventListener('error', () => {
      if (abortedNewDb) {
        resolve(null)
        return
      }
      reject(request.error || new Error('无法打开数据仓库。'))
    })
    request.addEventListener('blocked', () => {
      reject(new Error('数据仓库升级被其他页面阻塞。'))
    })
  })
  if (!db) {
    return null
  }
  if (db.version > CURATOR_DATA_DB_VERSION) {
    db.close()
    throw new DOMException(
      `The requested version (${CURATOR_DATA_DB_VERSION}) is less than the existing version (${db.version}).`,
      'VersionError'
    )
  }

  try {
    return await new Promise<{ meta: CuratorDataStoreMeta | null; records: T[]; storedCount: number }>((resolve, reject) => {
      let transaction: IDBTransaction
      let metaRequest: IDBRequest
      let recordsRequest: IDBRequest<T[]>
      try {
        transaction = db.transaction([storeName, CURATOR_DATA_STORES.metadata], 'readonly')
        metaRequest = transaction.objectStore(CURATOR_DATA_STORES.metadata).get(metaKey)
        recordsRequest = transaction.objectStore(storeName).getAll() as IDBRequest<T[]>
      } catch (error) {
        reject(error)
        return
      }
      transaction.addEventListener('complete', () => {
        const rawMeta = metaRequest.result as CuratorDataStoreMeta | undefined
        const meta = rawMeta && typeof rawMeta === 'object' ? rawMeta : null
        const records = recordsRequest.result || []
        resolve({
          meta,
          records,
          storedCount: records.length
        })
      })
      transaction.addEventListener('error', () => {
        reject(transaction.error || new Error('数据仓库读取失败。'))
      })
      transaction.addEventListener('abort', () => {
        reject(transaction.error || new Error('数据仓库读取中断。'))
      })
    })
  } finally {
    db.close()
  }
}

export async function replaceCuratorDataStoreWithMeta<T extends object>(
  storeName: CuratorDataStoreName,
  records: T[],
  meta: CuratorDataStoreMeta
): Promise<CuratorDataStoreMeta> {
  const keyPath = STORE_KEY_PATHS[storeName]
  return withCuratorDataDb((db) => new Promise<CuratorDataStoreMeta>((resolve, reject) => {
    const transaction = db.transaction(
      [storeName, CURATOR_DATA_STORES.metadata],
      'readwrite'
    )
    const dataStore = transaction.objectStore(storeName)
    const metadataStore = transaction.objectStore(CURATOR_DATA_STORES.metadata)
    let committedMeta: CuratorDataStoreMeta | null = null

    try {
      dataStore.clear()
      for (const record of records) {
        const source = record as Record<string, unknown>
        if (record && String(source[keyPath] || '').trim()) {
          dataStore.put(record)
        }
      }
      const existingMetaRequest = metadataStore.get(meta.key)
      existingMetaRequest.addEventListener('success', () => {
        const value = existingMetaRequest.result
        const existingMeta = value && typeof value === 'object'
          ? value as CuratorDataStoreMeta
          : null
        committedMeta = buildCommittedStoreMeta(meta, existingMeta)
        metadataStore.put(committedMeta)
      })
    } catch (error) {
      transaction.abort()
      reject(error)
      return
    }

    transaction.addEventListener('complete', () => {
      if (!committedMeta) {
        reject(new Error('数据仓库元数据写入失败。'))
        return
      }
      resolve(committedMeta)
    })
    transaction.addEventListener('error', () => {
      reject(transaction.error || new Error('数据仓库写入失败。'))
    })
    transaction.addEventListener('abort', () => {
      reject(transaction.error || new Error('数据仓库写入中断。'))
    })
  }))
}

export async function applyCuratorDataStoreDeltaWithMeta<T extends object>(
  storeName: CuratorDataStoreName,
  upserts: T[],
  deletedKeys: string[],
  meta: CuratorDataStoreMeta
): Promise<CuratorDataStoreMeta> {
  const keyPath = STORE_KEY_PATHS[storeName]
  return withCuratorDataDb((db) => new Promise<CuratorDataStoreMeta>((resolve, reject) => {
    const transaction = db.transaction(
      [storeName, CURATOR_DATA_STORES.metadata],
      'readwrite'
    )
    const dataStore = transaction.objectStore(storeName)
    const metadataStore = transaction.objectStore(CURATOR_DATA_STORES.metadata)
    let committedMeta: CuratorDataStoreMeta | null = null

    try {
      for (const record of upserts) {
        const source = record as Record<string, unknown>
        if (record && String(source[keyPath] || '').trim()) {
          dataStore.put(record)
        }
      }
      for (const key of deletedKeys) {
        const normalizedKey = String(key || '').trim()
        if (normalizedKey) {
          dataStore.delete(normalizedKey)
        }
      }

      const existingMetaRequest = metadataStore.get(meta.key)
      const recordCountRequest = dataStore.count()
      let existingMeta: CuratorDataStoreMeta | null = null
      let existingMetaLoaded = false
      let recordCount: number | null = null

      const writeComputedMeta = () => {
        if (!existingMetaLoaded || recordCount === null || committedMeta) {
          return
        }
        const existingUpdatedAt = Number(existingMeta?.updatedAt) || 0
        committedMeta = buildCommittedStoreMeta(meta, existingMeta, {
          updatedAt: Math.max(existingUpdatedAt, Number(meta.updatedAt) || 0),
          recordCount,
          migratedAt: Number(existingMeta?.migratedAt) || Number(meta.migratedAt) || Date.now()
        })
        metadataStore.put(committedMeta)
      }

      existingMetaRequest.addEventListener('success', () => {
        const value = existingMetaRequest.result
        existingMeta = value && typeof value === 'object'
          ? value as CuratorDataStoreMeta
          : null
        existingMetaLoaded = true
        writeComputedMeta()
      })
      recordCountRequest.addEventListener('success', () => {
        recordCount = Number(recordCountRequest.result) || 0
        writeComputedMeta()
      })

      const injectedFailure = curatorDataDbFailureForTest?.('apply-delta-with-meta')
      if (injectedFailure) {
        throw injectedFailure
      }
    } catch (error) {
      transaction.abort()
      reject(error)
      return
    }

    transaction.addEventListener('complete', () => {
      if (!committedMeta) {
        reject(new Error('数据仓库元数据写入失败。'))
        return
      }
      resolve(committedMeta)
    })
    transaction.addEventListener('error', () => {
      reject(transaction.error || new Error('数据仓库写入失败。'))
    })
    transaction.addEventListener('abort', () => {
      reject(transaction.error || new Error('数据仓库写入中断。'))
    })
  }))
}

export async function readCuratorDataStoreMeta(key: string): Promise<CuratorDataStoreMeta | null> {
  const meta = await withCuratorDataDb((db) =>
    runCuratorDataValueRequest<CuratorDataStoreMeta | undefined>(
      db,
      CURATOR_DATA_STORES.metadata,
      'readonly',
      (store) => store.get(key)
    )
  )
  return meta && typeof meta === 'object' ? meta : null
}

export async function readCuratorRecordsById<T>(name: 'bookmarkTags' | 'contentSnapshots', ids: string[], marker: {recordCount?: number; revision?: string; updatedAt?: number}) {
  return withCuratorDataDb((db) => {
    const tx = db.transaction([name, CURATOR_DATA_STORES.metadata], 'readonly')
    const store = tx.objectStore(name), meta = tx.objectStore(CURATOR_DATA_STORES.metadata).get(name)
    const count = store.count(), reads = ids.map(id => store.get(id))
    return new Promise<T[]>((resolve, reject) => {
      tx.oncomplete = () => {
        const current: CuratorDataStoreMeta | undefined = meta.result
        if (!current || current.recordCount !== count.result || (marker.revision && marker.revision !== current.revision) ||
          (marker.recordCount !== undefined && marker.recordCount !== count.result) || (marker.updatedAt || 0) > current.updatedAt) {
          reject(new Error('源数据索引正在更新。')); return
        }
        resolve(reads.flatMap(read => read.result ? [read.result as T] : []))
      }
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('未能读取书签索引。'))
    })
  })
}

function isClosedConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = String((error as { name?: unknown }).name || '')
  const message = String((error as { message?: unknown }).message || '').toLowerCase()
  return name === 'InvalidStateError' && (message.includes('closing') || message.includes('closed') || message.includes('database'))
}

/**
 * Dexie-inspired stale connection recovery:
 * if Chrome MV3 hibernation closes the cached IDBDatabase handle right before
 * db.transaction() runs, invalidate the handle once and transparently retry.
 */
async function withCuratorDataDb<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openCuratorDataDb()
  try {
    return await operation(db)
  } catch (error) {
    if (!isClosedConnectionError(error)) {
      throw error
    }
    try {
      db.close()
    } catch {
      // Already closing/closed.
    }
    curatorDataDbPromise = null
    const freshDb = await openCuratorDataDb()
    return operation(freshDb)
  }
}

export function resetCuratorDataDbForTest(): void {
  if (curatorDataDbPromise) {
    void curatorDataDbPromise.then((db) => db.close()).catch(() => {})
  }
  curatorDataDbPromise = null
  curatorDataDbFailureForTest = null
}

export function setCuratorDataDbFailureForTest(
  failure: ((operation: string) => Error | null | undefined) | null
): void {
  curatorDataDbFailureForTest = failure
}

function openCuratorDataDb(): Promise<IDBDatabase> {
  if (curatorDataDbPromise) {
    return curatorDataDbPromise
  }

  const factory = getIndexedDbFactory()
  if (!factory) {
    return Promise.reject(new Error('IndexedDB is unavailable.'))
  }

  const openingPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest
    try {
      request = factory.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    } catch (error) {
      reject(error)
      return
    }
    request.addEventListener('upgradeneeded', () => {
      const db = request.result
      for (const [storeName, keyPath] of Object.entries(STORE_KEY_PATHS)) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath })
        }
      }
    })
    request.addEventListener('success', () => {
      const db = request.result
      const clearCachedPromise = () => {
        if (curatorDataDbPromise === openingPromise) {
          curatorDataDbPromise = null
        }
      }
      db.addEventListener?.('versionchange', () => {
        db.close()
        clearCachedPromise()
      })
      db.addEventListener?.('close', clearCachedPromise)
      resolve(db)
    })
    request.addEventListener('error', () => {
      if (curatorDataDbPromise === openingPromise) {
        curatorDataDbPromise = null
      }
      reject(request.error || new Error('无法打开数据仓库。'))
    })
    request.addEventListener('blocked', () => {
      if (curatorDataDbPromise === openingPromise) {
        curatorDataDbPromise = null
      }
      reject(new Error('数据仓库升级被其他页面阻塞。'))
    })
  }).catch((error) => {
    if (curatorDataDbPromise === openingPromise) {
      curatorDataDbPromise = null
    }
    throw error
  })
  curatorDataDbPromise = openingPromise

  return curatorDataDbPromise
}

function runCuratorDataTransaction(
  storeName: CuratorDataStoreName,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => void
): Promise<void> {
  return openCuratorDataDb().then((db) =>
    new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode)
      const store = transaction.objectStore(storeName)
      try {
        run(store)
      } catch (error) {
        reject(error)
        return
      }
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => {
        reject(transaction.error || new Error('数据仓库写入失败。'))
      })
      transaction.addEventListener('abort', () => {
        reject(transaction.error || new Error('数据仓库写入中断。'))
      })
    })
  )
}

function buildCommittedStoreMeta(
  meta: CuratorDataStoreMeta,
  existingMeta: CuratorDataStoreMeta | null,
  overrides?: Partial<CuratorDataStoreMeta>
): CuratorDataStoreMeta {
  const existingSeq = typeof existingMeta?.commitSeq === 'number' &&
    Number.isSafeInteger(existingMeta.commitSeq) &&
    existingMeta.commitSeq >= 0
    ? existingMeta.commitSeq
    : 0
  const requestedSeq = typeof meta.commitSeq === 'number' &&
    Number.isSafeInteger(meta.commitSeq) &&
    meta.commitSeq > 0
    ? meta.commitSeq
    : 1
  const existingPrev = Array.isArray(existingMeta?.prevRevisions)
    ? existingMeta.prevRevisions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  const existingRevision = typeof existingMeta?.revision === 'string' && existingMeta.revision.trim()
    ? existingMeta.revision.trim()
    : ''
  const nextPrevRevisions = existingRevision
    ? [...existingPrev, existingRevision].slice(-CURATOR_DATA_STORE_MAX_PREV_REVISIONS)
    : existingPrev.slice(-CURATOR_DATA_STORE_MAX_PREV_REVISIONS)
  return {
    ...meta,
    ...overrides,
    commitSeq: Math.max(existingSeq + 1, requestedSeq),
    ...(nextPrevRevisions.length ? { prevRevisions: nextPrevRevisions } : {})
  }
}

function runCuratorDataValueRequest<T>(
  db: IDBDatabase,
  storeName: CuratorDataStoreName,
  mode: IDBTransactionMode,
  createRequest: (store: IDBObjectStore) => IDBRequest
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode)
    const store = transaction.objectStore(storeName)
    const request = createRequest(store)
    transaction.addEventListener('complete', () => resolve(request.result as T))
    transaction.addEventListener('error', () => {
      reject(transaction.error || new Error('数据仓库读取失败。'))
    })
    transaction.addEventListener('abort', () => {
      reject(transaction.error || new Error('数据仓库读取中断。'))
    })
  })
}

function getIndexedDbFactory(): IDBFactory | null {
  try {
    return globalThis.indexedDB && typeof globalThis.indexedDB.open === 'function'
      ? globalThis.indexedDB
      : null
  } catch {
    return null
  }
}
