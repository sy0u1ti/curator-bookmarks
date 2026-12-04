import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getLocalStorage,
  removeLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction
} from './storage.js'

class TestLockManager {
  private queue = Promise.resolve()

  request<T>(
    _name: string,
    _options: LockOptions,
    callback: (lock: Lock | null) => T | PromiseLike<T>
  ): Promise<T> {
    const result = this.queue.then(() => callback({ name: 'test-lock', mode: 'exclusive' }))
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }
}

const writes: string[] = []
let runtimeError = ''

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: new TestLockManager()
  }
})

Object.defineProperty(globalThis, 'chrome', {
  configurable: true,
  value: {
    runtime: {
      get lastError() {
        return runtimeError ? { message: runtimeError } : undefined
      }
    },
    storage: {
      local: {
        get(_keys: unknown, callback: (items: Record<string, unknown>) => void) {
          callback({})
        },
        set(payload: Record<string, unknown>, callback: () => void) {
          writes.push(`set:${Object.keys(payload).join(',')}`)
          callback()
        },
        remove(keys: string | string[], callback: () => void) {
          writes.push(`remove:${Array.isArray(keys) ? keys.join(',') : keys}`)
          callback()
        }
      }
    }
  } as unknown as typeof chrome
})

test('holds standalone writes behind a multi-step cross-context transaction', async () => {
  writes.length = 0
  let releaseTransaction: () => void = () => {}
  let markTransactionStarted: () => void = () => {}
  const transactionStarted = new Promise<void>((resolve) => {
    markTransactionStarted = resolve
  })
  const transactionGate = new Promise<void>((resolve) => {
    releaseTransaction = resolve
  })

  const transaction = withLocalStorageTransaction(async (token) => {
    await setLocalStorage({ first: 1 }, { transaction: token })
    markTransactionStarted()
    await transactionGate
    await removeLocalStorage('first', { transaction: token })
  })
  await transactionStarted

  const queuedWrite = setLocalStorage({ second: 2 })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(writes, ['set:first'])

  releaseTransaction()
  await Promise.all([transaction, queuedWrite])
  assert.deepEqual(writes, ['set:first', 'remove:first', 'set:second'])
})

test('a failed transaction does not poison later storage writes', async () => {
  writes.length = 0
  await assert.rejects(
    withLocalStorageTransaction(async () => {
      throw new Error('simulated transaction failure')
    }),
    /simulated transaction failure/
  )

  runtimeError = ''
  await setLocalStorage({ recovered: true })
  assert.deepEqual(writes, ['set:recovered'])
})

test('supports Promise-returning chrome.storage.local implementations without hanging', async () => {
  const previousLocal = chrome.storage.local
  const store: Record<string, unknown> = { existing: 'ok' }
  ;(chrome.storage as { local: unknown }).local = {
    async get(keys: string | string[]) {
      if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {}
      const out: Record<string, unknown> = {}
      for (const k of keys) if (k in store) out[k] = store[k]
      return out
    },
    async set(payload: Record<string, unknown>) {
      if ('fail' in payload) throw new Error('promise write failed')
      Object.assign(store, payload)
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k]
    }
  }
  try {
    assert.deepEqual(await getLocalStorage(['existing']), { existing: 'ok' })
    await setLocalStorage({ added: 42 })
    assert.equal(store.added, 42)
    await assert.rejects(setLocalStorage({ fail: true }), /promise write failed/)
    await removeLocalStorage('added')
    assert.equal('added' in store, false)
  } finally {
    ;(chrome.storage as { local: unknown }).local = previousLocal
  }
})
