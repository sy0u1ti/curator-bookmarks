const LOCAL_STORAGE_TRANSACTION_LOCK_NAME = 'curator:local-storage-transaction'

export interface LocalStorageTransaction {
  readonly id: symbol
}

interface LocalStorageWriteOptions {
  transaction?: LocalStorageTransaction | null
}

let fallbackTransactionQueue = Promise.resolve()

export function getLocalStorage<T extends Record<string, unknown> = Record<string, unknown>>(
  keys: string | string[] | Record<string, unknown> | null,
  { requireSnapshot = false } = {}
): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (items: unknown, error?: unknown) => {
      if (settled) return
      settled = true
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      const runtimeError = chrome.runtime?.lastError
      if (runtimeError) {
        reject(new Error(runtimeError.message))
        return
      }
      if (requireSnapshot && (!items || typeof items !== 'object' || Array.isArray(items))) {
        reject(new Error('未能读取本地存储，请重试。'))
        return
      }
      resolve((items || {}) as T)
    }

    try {
      const maybePromise = chrome.storage.local.get(keys as never, (items) => {
        finish(items)
      }) as unknown
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        ;(maybePromise as PromiseLike<unknown>).then(
          (items) => finish(items),
          (error) => finish(undefined, error)
        )
      }
    } catch (error) {
      finish(undefined, error)
    }
  })
}

export function withLocalStorageTransaction<T>(
  task: (transaction: LocalStorageTransaction) => Promise<T>
): Promise<T> {
  const lockManager = globalThis.navigator?.locks
  if (lockManager) {
    return lockManager.request(
      LOCAL_STORAGE_TRANSACTION_LOCK_NAME,
      { mode: 'exclusive' },
      () => task(createLocalStorageTransaction())
    )
  }

  const queuedTask = fallbackTransactionQueue
    .catch(() => {})
    .then(() => task(createLocalStorageTransaction()))
  fallbackTransactionQueue = queuedTask.then(() => undefined, () => undefined)
  return queuedTask
}

export function setLocalStorage(
  payload: Record<string, unknown>,
  { transaction = null }: LocalStorageWriteOptions = {}
): Promise<void> {
  if (!transaction) {
    return withLocalStorageTransaction((activeTransaction) => {
      return setLocalStorage(payload, { transaction: activeTransaction })
    })
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      const runtimeError = chrome.runtime?.lastError
      if (runtimeError) {
        reject(new Error(runtimeError.message))
        return
      }
      resolve()
    }

    try {
      const maybePromise = chrome.storage.local.set(payload, () => {
        finish()
      }) as unknown
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        ;(maybePromise as PromiseLike<unknown>).then(
          () => finish(),
          (error) => finish(error)
        )
      }
    } catch (error) {
      finish(error)
    }
  })
}

export function removeLocalStorage(
  keys: string | string[],
  { transaction = null }: LocalStorageWriteOptions = {}
): Promise<void> {
  if (!transaction) {
    return withLocalStorageTransaction((activeTransaction) => {
      return removeLocalStorage(keys, { transaction: activeTransaction })
    })
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      const runtimeError = chrome.runtime?.lastError
      if (runtimeError) {
        reject(new Error(runtimeError.message))
        return
      }
      resolve()
    }

    try {
      const maybePromise = chrome.storage.local.remove(keys, () => {
        finish()
      }) as unknown
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        ;(maybePromise as PromiseLike<unknown>).then(
          () => finish(),
          (error) => finish(error)
        )
      }
    } catch (error) {
      finish(error)
    }
  })
}

function createLocalStorageTransaction(): LocalStorageTransaction {
  return { id: Symbol(LOCAL_STORAGE_TRANSACTION_LOCK_NAME) }
}
