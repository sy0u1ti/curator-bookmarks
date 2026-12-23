import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'

const MODULE_PATH = fileURLToPath(new URL('./alarm-scheduling.ts', import.meta.url))
const SERVICE_WORKER_PATH = fileURLToPath(new URL('./service-worker.ts', import.meta.url))

let cachedServiceWorkerCode = null

async function compileProductionServiceWorker() {
  if (cachedServiceWorkerCode) return cachedServiceWorkerCode
  const bundled = await build({
    entryPoints: [SERVICE_WORKER_PATH],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    define: {
      __CURATOR_BUILD_ID__: '"verify-test-build"',
      __CURATOR_BADGE_COLORS__: JSON.stringify({
        accent: '#2563eb',
        'accent-contrast': '#ffffff',
        danger: '#dc2626',
        success: '#16a34a',
        warning: '#d97706',
        'surface-3': '#e5e7eb',
        'text-primary': '#111827'
      })
    },
    plugins: [
      {
        name: 'stub-sync-engine',
        setup(buildApi) {
          buildApi.onResolve({ filter: /^virtual:curator-sync-engine$/ }, () => ({
            path: 'virtual:curator-sync-engine',
            namespace: 'stub'
          }))
          buildApi.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export default async function loadSyncEngine() { return {} }',
            loader: 'js'
          }))
        }
      }
    ]
  })
  cachedServiceWorkerCode = bundled.outputFiles[0].text
  return cachedServiceWorkerCode
}

function createFakeEvent() {
  const listeners = new Set()
  return {
    listeners,
    addListener(fn) {
      listeners.add(fn)
    },
    removeListener(fn) {
      listeners.delete(fn)
    },
    hasListener(fn) {
      return listeners.has(fn)
    }
  }
}

function withAutoEvents(base = {}) {
  const events = new Map()
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver)
      if (typeof prop === 'string' && prop.startsWith('on')) {
        if (!events.has(prop)) events.set(prop, createFakeEvent())
        return events.get(prop)
      }
      return undefined
    }
  })
}

function readStorageKeys(store, keys) {
  if (keys == null) return structuredClone(store)
  if (typeof keys === 'string') {
    return Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {}
  }
  if (Array.isArray(keys)) {
    const out = {}
    for (const key of keys) {
      if (Object.hasOwn(store, key)) out[key] = structuredClone(store[key])
    }
    return out
  }
  const out = {}
  for (const [key, fallback] of Object.entries(keys)) {
    out[key] = Object.hasOwn(store, key) ? structuredClone(store[key]) : fallback
  }
  return out
}

async function bootProductionServiceWorker({ onAlarmCreate, initialLocalStorage = {} }) {
  const code = await compileProductionServiceWorker()
  const signalWaiters = new Set()
  const notifySignal = () => {
    for (const waiter of [...signalWaiters]) waiter()
  }
  const waitForSignal = (predicate, { timeoutMs = 3000, label = 'signal' } = {}) => {
    if (predicate()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const onSignal = () => {
        if (!predicate()) return
        signalWaiters.delete(onSignal)
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signalWaiters.delete(onSignal)
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      signalWaiters.add(onSignal)
    })
  }

  const logs = createFakeLogger()
  const timers = new Set()
  const alarmCalls = []
  const clearedAlarms = []
  const writes = { bookmarks: 0, storage: 0 }
  const onMessage = createFakeEvent()
  const onContextMenuClicked = createFakeEvent()
  const extId = 'verify-ext-id'

  const createStorageArea = (initialData = {}) => {
    const data = structuredClone(initialData)
    return {
      get(keys, cb) {
        const result = readStorageKeys(data, keys)
        if (typeof cb === 'function') {
          cb(result)
          return undefined
        }
        return Promise.resolve(result)
      },
      set(items, cb) {
        writes.storage += 1
        Object.assign(data, structuredClone(items))
        if (typeof cb === 'function') {
          cb()
          return undefined
        }
        return Promise.resolve()
      },
      remove(keys, cb) {
        writes.storage += 1
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          delete data[key]
        }
        if (typeof cb === 'function') {
          cb()
          return undefined
        }
        return Promise.resolve()
      },
      clear(cb) {
        writes.storage += 1
        for (const key of Object.keys(data)) delete data[key]
        if (typeof cb === 'function') {
          cb()
          return undefined
        }
        return Promise.resolve()
      },
      getBytesInUse(_keys, cb) {
        if (typeof cb === 'function') {
          cb(0)
          return undefined
        }
        return Promise.resolve(0)
      }
    }
  }

  const minimalTree = [
    {
      id: '0',
      title: '',
      children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [] }]
    }
  ]

  const chrome = {
    runtime: withAutoEvents({
      id: extId,
      lastError: undefined,
      getURL: (p = '') => `chrome-extension://${extId}/${String(p).replace(/^\/+/, '')}`,
      getManifest: () => ({ version: '1.6.3' }),
      onMessage,
      sendMessage: () => Promise.resolve()
    }),
    alarms: withAutoEvents({
      create(name, info, cb) {
        alarmCalls.push({ name, info })
        notifySignal()
        return onAlarmCreate(name, info, cb)
      },
      clear(name, cb) {
        clearedAlarms.push(name)
        notifySignal()
        if (typeof cb === 'function') {
          cb(true)
          return undefined
        }
        return Promise.resolve(true)
      },
      get: (_name, cb) => (typeof cb === 'function' ? cb(null) : Promise.resolve(null))
    }),
    storage: withAutoEvents({
      local: createStorageArea(initialLocalStorage),
      sync: createStorageArea(),
      session: createStorageArea()
    }),
    bookmarks: withAutoEvents({
      getTree: (cb) =>
        typeof cb === 'function'
          ? cb(structuredClone(minimalTree))
          : Promise.resolve(structuredClone(minimalTree)),
      get: (_id, cb) => (typeof cb === 'function' ? cb([]) : Promise.resolve([])),
      search: (_q, cb) => (typeof cb === 'function' ? cb([]) : Promise.resolve([])),
      create(_details, cb) {
        writes.bookmarks += 1
        const created = { id: 'new-bm', title: 'x' }
        return typeof cb === 'function' ? cb(created) : Promise.resolve(created)
      },
      remove(_id, cb) {
        writes.bookmarks += 1
        return typeof cb === 'function' ? cb() : Promise.resolve()
      },
      removeTree(_id, cb) {
        writes.bookmarks += 1
        return typeof cb === 'function' ? cb() : Promise.resolve()
      },
      move(_id, _dest, cb) {
        writes.bookmarks += 1
        return typeof cb === 'function' ? cb({ id: _id }) : Promise.resolve({ id: _id })
      },
      update(_id, _changes, cb) {
        writes.bookmarks += 1
        return typeof cb === 'function' ? cb({ id: _id }) : Promise.resolve({ id: _id })
      }
    }),
    action: {
      setBadgeText: (_details, cb) => (typeof cb === 'function' ? cb() : Promise.resolve()),
      setBadgeBackgroundColor: (_details, cb) =>
        typeof cb === 'function' ? cb() : Promise.resolve(),
      setBadgeTextColor: (_details, cb) => (typeof cb === 'function' ? cb() : Promise.resolve())
    },
    tabs: withAutoEvents({
      query: (_q, cb) => (typeof cb === 'function' ? cb([]) : Promise.resolve([])),
      get: (_id, cb) => (typeof cb === 'function' ? cb(null) : Promise.resolve(null))
    }),
    windows: withAutoEvents({}),
    webNavigation: withAutoEvents({}),
    webRequest: withAutoEvents({}),
    omnibox: withAutoEvents({ setDefaultSuggestion() {} }),
    commands: withAutoEvents({}),
    contextMenus: withAutoEvents({
      onClicked: onContextMenuClicked,
      removeAll: (cb) => cb?.(),
      create: (_props, cb) => cb?.()
    }),
    notifications: withAutoEvents({
      create: (_id, _opts, cb) => cb?.('notif-1'),
      clear: (_id, cb) => cb?.(true)
    }),
    permissions: withAutoEvents({
      contains: (_perms, cb) => (typeof cb === 'function' ? cb(false) : Promise.resolve(false))
    }),
    scripting: { executeScript: () => Promise.resolve([]) }
  }

  const sandbox = {
    chrome,
    console: {
      ...console,
      warn: (...args) => {
        logs.logger.warn(...args)
        notifySignal()
      },
      error: (...args) => {
        logs.logger.error(...args)
        notifySignal()
      }
    },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    DOMException,
    queueMicrotask,
    AbortController,
    AbortSignal,
    crypto,
    indexedDB: new IDBFactory(),
    structuredClone,
    addEventListener() {},
    removeEventListener() {},
    navigator: { locks: { request: (_name, _opts, fn) => (typeof _opts === 'function' ? _opts({}) : fn({})) } },
    setTimeout(fn, ms, ...args) {
      const id = setTimeout(() => {
        timers.delete(id)
        fn(...args)
      }, ms)
      if (typeof id.unref === 'function') id.unref()
      timers.add(id)
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
      clearTimeout(id)
    },
    setInterval(fn, ms, ...args) {
      const id = setInterval(fn, ms, ...args)
      if (typeof id.unref === 'function') id.unref()
      timers.add(id)
      return id
    },
    clearInterval(id) {
      timers.delete(id)
      clearInterval(id)
    }
  }
  sandbox.self = sandbox
  sandbox.globalThis = sandbox

  runInNewContext(code, sandbox, { filename: 'service-worker.bundle.js' })

  const dispatchContextMenuClick = (info, tab) => {
    for (const listener of onContextMenuClicked.listeners) {
      listener(info, tab)
    }
  }

  const dispatchRuntimeMessage = (message, sender) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Runtime message sendResponse timed out')), 3000)
      if (typeof timer.unref === 'function') timer.unref()
      let handled = false
      for (const listener of onMessage.listeners) {
        const ret = listener(message, sender, (response) => {
          clearTimeout(timer)
          resolve(response)
        })
        if (ret === true) handled = true
      }
      if (!handled) {
        clearTimeout(timer)
        reject(new Error(`No runtime.onMessage listener handled message type=${message?.type}`))
      }
    })

  const cleanup = () => {
    for (const id of timers) {
      clearTimeout(id)
      clearInterval(id)
    }
    timers.clear()
    signalWaiters.clear()
  }

  return {
    chrome,
    logs,
    writes,
    alarmCalls,
    clearedAlarms,
    optionsSender: { id: extId, url: `chrome-extension://${extId}/src/options/options.html` },
    waitForSignal,
    dispatchContextMenuClick,
    dispatchRuntimeMessage,
    cleanup
  }
}

async function loadAlarmSchedulingModule() {
  const bundled = await build({
    entryPoints: [MODULE_PATH],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node'
  })
  const code = bundled.outputFiles[0].text
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  return import(dataUrl)
}

function createFakeLogger() {
  const warnings = []
  const errors = []
  return {
    warnings,
    errors,
    logger: {
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args)
    }
  }
}

test('scheduleAlarmSafely succeeds for both callback and Promise MV3 forms', async () => {
  const { scheduleAlarmSafely } = await loadAlarmSchedulingModule()
  const { warnings, errors, logger } = createFakeLogger()
  const calls = []

  await scheduleAlarmSafely(
    'cb-success-alarm',
    { delayInMinutes: 1 },
    {
      alarms: {
        create(name, info, callback) {
          calls.push({ mode: 'callback', name, info })
          callback?.()
        }
      },
      runtime: { lastError: undefined },
      logger
    }
  )

  await scheduleAlarmSafely(
    'promise-success-alarm',
    { periodInMinutes: 30 },
    {
      alarms: {
        async create(name, info) {
          calls.push({ mode: 'promise', name, info })
        }
      },
      runtime: { lastError: undefined },
      logger
    }
  )

  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], { mode: 'callback', name: 'cb-success-alarm', info: { delayInMinutes: 1 } })
  assert.deepEqual(calls[1], {
    mode: 'promise',
    name: 'promise-success-alarm',
    info: { periodInMinutes: 30 }
  })
  assert.equal(warnings.length, 0)
  assert.equal(errors.length, 0)
})

test('scheduleAlarmSafely suppresses only browser-shutdown errors with alarm-scoped warning logs', async () => {
  const { scheduleAlarmSafely, isBrowserShutdownAlarmError } = await loadAlarmSchedulingModule()
  assert.equal(isBrowserShutdownAlarmError(new Error('The browser is shutting down.')), true)
  assert.equal(isBrowserShutdownAlarmError({ message: 'The browser is shutting down.' }), true)
  assert.equal(isBrowserShutdownAlarmError(new Error('Alarm quota exceeded')), false)

  // Callback lastError form during browser shutdown.
  const cbLogs = createFakeLogger()
  const cbRuntime = { lastError: undefined }
  await scheduleAlarmSafely(
    'shutdown-cb-alarm',
    { delayInMinutes: 1 },
    {
      alarms: {
        create(_name, _info, callback) {
          cbRuntime.lastError = { message: 'The browser is shutting down.' }
          callback?.()
          cbRuntime.lastError = undefined
        }
      },
      runtime: cbRuntime,
      logger: cbLogs.logger
    }
  )
  assert.equal(cbLogs.errors.length, 0)
  assert.equal(cbLogs.warnings.length, 1)
  assert.match(String(cbLogs.warnings[0][0]), /shutdown-cb-alarm/)

  // Promise rejection form during browser shutdown.
  const promiseLogs = createFakeLogger()
  await scheduleAlarmSafely(
    'shutdown-promise-alarm',
    { delayInMinutes: 1 },
    {
      alarms: {
        create() {
          return Promise.reject(new Error('The browser is shutting down.'))
        }
      },
      runtime: { lastError: undefined },
      logger: promiseLogs.logger
    }
  )
  assert.equal(promiseLogs.errors.length, 0)
  assert.equal(promiseLogs.warnings.length, 1)
  assert.match(String(promiseLogs.warnings[0][0]), /shutdown-promise-alarm/)
})

test('scheduleAlarmSafely never swallows normal runtime errors in callback or Promise forms', async () => {
  const { scheduleAlarmSafely } = await loadAlarmSchedulingModule()

  // Callback lastError form with normal runtime failure (e.g. Alarm quota exceeded).
  const cbLogs = createFakeLogger()
  const cbRuntime = { lastError: undefined }
  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'quota-cb-alarm',
        { delayInMinutes: 1 },
        {
          alarms: {
            create(_name, _info, callback) {
              cbRuntime.lastError = { message: 'Alarm quota exceeded' }
              callback?.()
              cbRuntime.lastError = undefined
            }
          },
          runtime: cbRuntime,
          logger: cbLogs.logger
        }
      ),
    (error) => {
      assert.match(error.message, /quota-cb-alarm/)
      assert.match(error.message, /Alarm quota exceeded/)
      return true
    }
  )
  assert.equal(cbLogs.warnings.length, 0)
  assert.equal(cbLogs.errors.length, 1)
  assert.match(String(cbLogs.errors[0][0]), /quota-cb-alarm/)
  assert.match(String(cbLogs.errors[0][0]), /Alarm quota exceeded/)

  // Promise rejection form with normal runtime failure.
  const promiseLogs = createFakeLogger()
  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'quota-promise-alarm',
        { periodInMinutes: 15 },
        {
          alarms: {
            create() {
              return Promise.reject(new Error('Alarm quota exceeded'))
            }
          },
          runtime: { lastError: undefined },
          logger: promiseLogs.logger
        }
      ),
    (error) => {
      assert.match(error.message, /quota-promise-alarm/)
      assert.match(error.message, /Alarm quota exceeded/)
      return true
    }
  )
  assert.equal(promiseLogs.warnings.length, 0)
  assert.equal(promiseLogs.errors.length, 1)
  assert.match(String(promiseLogs.errors[0][0]), /quota-promise-alarm/)
  assert.match(String(promiseLogs.errors[0][0]), /Alarm quota exceeded/)

  // Synchronous throw form with normal runtime failure.
  const syncLogs = createFakeLogger()
  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'sync-throw-alarm',
        { delayInMinutes: 1 },
        {
          alarms: {
            create() {
              throw new Error('Invalid alarm info')
            }
          },
          runtime: { lastError: undefined },
          logger: syncLogs.logger
        }
      ),
    (error) => {
      assert.match(error.message, /sync-throw-alarm/)
      assert.match(error.message, /Invalid alarm info/)
      return true
    }
  )
  assert.equal(syncLogs.errors.length, 1)
})

test('scheduleAlarmSafely rejects and logs error when chrome.alarms.create API is unavailable', async () => {
  const { scheduleAlarmSafely } = await loadAlarmSchedulingModule()
  const { warnings, errors, logger } = createFakeLogger()

  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'missing-api-alarm',
        { delayInMinutes: 1 },
        { alarms: undefined, runtime: undefined, logger }
      ),
    (error) => {
      assert.match(error.message, /missing-api-alarm/)
      assert.match(error.message, /chrome\.alarms\.create/)
      return true
    }
  )
  assert.equal(warnings.length, 0)
  assert.equal(errors.length, 1)
  assert.match(String(errors[0][0]), /missing-api-alarm/)
})

test('production service-worker aborts backup:restore with zero writes on alarm failure and handles all 3 background alarms with zero unhandledRejection', async () => {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  const BACKGROUND_ALARMS = [
    'curator-auto-analyze-queue',
    'curator-auto-analyze-status-clear',
    'curator-command-feedback-badge-clear'
  ]
  const TARGET_ALARMS = new Set([...BACKGROUND_ALARMS, 'curator-backup-restore-recovery'])
  const filterLogEntriesForAlarm = (entries, alarmName) =>
    entries.filter((args) => args.some((part) => String(part).includes(alarmName)))
  const makeUnexpiredAutoAnalyzeStatus = () => {
    const now = Date.now()
    return {
      curatorBookmarkAutoAnalyzeStatus: {
        version: 1,
        status: 'completed',
        bookmarkId: 'bm-status-1',
        title: 'Active Status Bookmark',
        url: 'https://example.com/status',
        badgeVisible: true,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + 60_000
      }
    }
  }
  const flushUnhandledTurn = () => new Promise((resolve) => setImmediate(resolve))

  try {
    // 1. Runtime alarm failure on real compiled service-worker.ts covering all 3 background alarms + critical backup:restore.
    const runtimeSw = await bootProductionServiceWorker({
      initialLocalStorage: makeUnexpiredAutoAnalyzeStatus(),
      onAlarmCreate: (name, _info, cb) => {
        if (TARGET_ALARMS.has(name)) {
          return Promise.reject(new Error('Alarm quota exceeded'))
        }
        cb?.()
        return Promise.resolve()
      }
    })
    try {
      // Wait via event signals for startup recovery init + startup background alarms to settle.
      await runtimeSw.waitForSignal(
        () =>
          runtimeSw.clearedAlarms.includes('curator-backup-restore-recovery') &&
          filterLogEntriesForAlarm(runtimeSw.logs.errors, 'curator-auto-analyze-queue').length >= 1 &&
          filterLogEntriesForAlarm(runtimeSw.logs.errors, 'curator-auto-analyze-status-clear').length >= 1,
        { label: 'startup recovery and background alarm error logs' }
      )
      // Trigger real contextMenus.onClicked invalid archive page -> scheduleCommandFeedbackBadgeClear.
      runtimeSw.dispatchContextMenuClick(
        { menuItemId: 'curator-context-archive-page', pageUrl: 'chrome://settings' },
        { id: 1, url: 'chrome://settings', title: 'Settings', windowId: 1 }
      )
      await runtimeSw.waitForSignal(
        () =>
          filterLogEntriesForAlarm(runtimeSw.logs.errors, 'curator-command-feedback-badge-clear')
            .length >= 1,
        { label: 'curator-command-feedback-badge-clear error log' }
      )
      await flushUnhandledTurn()

      for (const alarmName of BACKGROUND_ALARMS) {
        assert.ok(
          runtimeSw.alarmCalls.some((call) => call.name === alarmName),
          `Expected chrome.alarms.create to be called for ${alarmName}`
        )
        const matchingErrors = filterLogEntriesForAlarm(runtimeSw.logs.errors, alarmName)
        const matchingWarnings = filterLogEntriesForAlarm(runtimeSw.logs.warnings, alarmName)
        assert.equal(
          matchingErrors.length,
          1,
          `Expected exactly 1 console.error for ${alarmName}, got ${matchingErrors.length}: ${JSON.stringify(matchingErrors)}`
        )
        assert.ok(
          matchingErrors[0].some((part) => String(part).includes('Alarm quota exceeded')),
          `Expected Alarm quota exceeded in error log for ${alarmName}, got: ${JSON.stringify(matchingErrors[0])}`
        )
        assert.equal(
          matchingWarnings.length,
          0,
          `Expected 0 console.warn for ${alarmName} on runtime error, got: ${JSON.stringify(matchingWarnings)}`
        )
      }
      assert.equal(unhandled.length, 0, 'Background alarm failures must emit 0 unhandledRejection')

      // Reset write counters after startup convergence before triggering real backup:restore production entry point.
      runtimeSw.writes.bookmarks = 0
      runtimeSw.writes.storage = 0
      const restoreResponse = await runtimeSw.dispatchRuntimeMessage(
        {
          type: 'backup:restore',
          operationId: 'restore-verify-alarm-fail',
          mode: 'safeFull',
          expectedRecycleIds: [],
          backup: {
            app: 'curator-bookmarks',
            kind: 'full-backup',
            schemaVersion: 1,
            exportedAt: '2026-01-01T00:00:00.000Z',
            extensionVersion: '1.6.3',
            chromeBookmarks: { exportedAt: '2026-01-01T00:00:00.000Z', tree: [] },
            storage: {}
          }
        },
        runtimeSw.optionsSender
      )
      await flushUnhandledTurn()

      assert.ok(
        runtimeSw.alarmCalls.some((call) => call.name === 'curator-backup-restore-recovery'),
        'Expected backup:restore to invoke chrome.alarms.create for curator-backup-restore-recovery'
      )
      assert.equal(restoreResponse?.ok, false, 'backup:restore must reject when recovery alarm creation fails')
      assert.match(String(restoreResponse?.error ?? ''), /curator-backup-restore-recovery/)
      assert.match(String(restoreResponse?.error ?? ''), /Alarm quota exceeded/)
      assert.equal(runtimeSw.writes.bookmarks, 0, 'Bookmark write count must be strictly 0 when recovery alarm fails')
      assert.equal(runtimeSw.writes.storage, 0, 'Storage write count must be strictly 0 when recovery alarm fails')
      assert.equal(unhandled.length, 0, 'Critical restore failure must not leak unhandledRejection')
    } finally {
      runtimeSw.cleanup()
    }

    // 2. Browser shutdown alarm error on real compiled service-worker.ts covering all 3 background alarms.
    const shutdownSw = await bootProductionServiceWorker({
      initialLocalStorage: makeUnexpiredAutoAnalyzeStatus(),
      onAlarmCreate: (name, _info, cb) => {
        if (TARGET_ALARMS.has(name)) {
          return Promise.reject(new Error('The browser is shutting down.'))
        }
        cb?.()
        return Promise.resolve()
      }
    })
    try {
      await shutdownSw.waitForSignal(
        () =>
          filterLogEntriesForAlarm(shutdownSw.logs.warnings, 'curator-auto-analyze-queue').length >= 1 &&
          filterLogEntriesForAlarm(shutdownSw.logs.warnings, 'curator-auto-analyze-status-clear').length >= 1,
        { label: 'startup background alarm shutdown warnings' }
      )
      shutdownSw.dispatchContextMenuClick(
        { menuItemId: 'curator-context-archive-page', pageUrl: 'chrome://settings' },
        { id: 1, url: 'chrome://settings', title: 'Settings', windowId: 1 }
      )
      await shutdownSw.waitForSignal(
        () =>
          filterLogEntriesForAlarm(shutdownSw.logs.warnings, 'curator-command-feedback-badge-clear')
            .length >= 1,
        { label: 'curator-command-feedback-badge-clear shutdown warning' }
      )
      await flushUnhandledTurn()

      for (const alarmName of BACKGROUND_ALARMS) {
        assert.ok(
          shutdownSw.alarmCalls.some((call) => call.name === alarmName),
          `Expected chrome.alarms.create to be called for ${alarmName} during shutdown`
        )
        const matchingWarnings = filterLogEntriesForAlarm(shutdownSw.logs.warnings, alarmName)
        const matchingErrors = filterLogEntriesForAlarm(shutdownSw.logs.errors, alarmName)
        assert.equal(
          matchingWarnings.length,
          1,
          `Expected exactly 1 console.warn for ${alarmName} during shutdown, got ${matchingWarnings.length}: ${JSON.stringify(matchingWarnings)}`
        )
        assert.equal(
          matchingErrors.length,
          0,
          `Expected 0 console.error for ${alarmName} during shutdown, got: ${JSON.stringify(matchingErrors)}`
        )
      }
      assert.equal(unhandled.length, 0)
    } finally {
      shutdownSw.cleanup()
    }
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})
