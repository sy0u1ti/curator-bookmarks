import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

async function loadStorageRefreshModule() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export * from './src/options/components/storage-refresh-state';
        export { STORAGE_KEYS } from './src/shared/constants';
      `,
      loader: 'ts',
      resolveDir: process.cwd()
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm'
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
}

const mod = await loadStorageRefreshModule()

test('storage refresh approved Chinese copy matches specification verbatim', () => {
  assert.equal(mod.STORAGE_REFRESH_COPY.buttonLabel, '刷新用量')
  assert.equal(mod.STORAGE_REFRESH_COPY.refreshing, '正在刷新…')
  assert.equal(mod.STORAGE_REFRESH_COPY.neverRefreshed, '尚未刷新用量')
  assert.equal(mod.STORAGE_REFRESH_COPY.refreshFailedFirst, '用量读取失败，请点击「刷新用量」重试。')
  assert.equal(mod.formatStorageLastRefreshed('14:05:09'), '上次刷新：14:05:09')
  assert.equal(
    mod.formatStorageRefreshFailed('14:05:09'),
    '用量刷新失败，请稍后重试（上次刷新：14:05:09）。'
  )
  assert.deepEqual(mod.STORAGE_REFRESH_BUTTON_RESERVE, ['刷新用量', '正在刷新…', '扩展管理'])
  assert.ok(mod.STORAGE_KEYS.storageUsageRefreshedAt)
})

test('storage refresh state transitions across never-refreshed, refreshing, same-minute updates, and failures', () => {
  const baseDay = new Date(2026, 3, 18, 14, 5, 9).getTime()
  const twoSecondsLater = baseDay + 2000
  const nextDay = new Date(2026, 3, 19, 8, 0, 0).getTime()
  const nextYear = new Date(2027, 0, 1, 9, 0, 0).getTime()

  let state = mod.createInitialStorageRefreshState()
  assert.deepEqual(mod.deriveStorageRefreshFeedback(state, baseDay), {
    text: '尚未刷新用量',
    tone: 'neutral'
  })

  state = mod.beginStorageRefresh(state)
  assert.deepEqual(mod.deriveStorageRefreshFeedback(state, baseDay), {
    text: '正在刷新…',
    tone: 'neutral'
  })

  state = mod.completeStorageRefresh(state, baseDay)
  const firstFeedback = mod.deriveStorageRefreshFeedback(state, baseDay)
  assert.deepEqual(firstFeedback, { text: '上次刷新：14:05:09', tone: 'neutral' })

  state = mod.beginStorageRefresh(state)
  assert.deepEqual(mod.deriveStorageRefreshFeedback(state, twoSecondsLater), {
    text: '正在刷新…',
    tone: 'neutral'
  })

  state = mod.completeStorageRefresh(state, twoSecondsLater)
  const secondFeedback = mod.deriveStorageRefreshFeedback(state, twoSecondsLater)
  assert.deepEqual(secondFeedback, { text: '上次刷新：14:05:11', tone: 'neutral' })
  assert.notEqual(secondFeedback.text, firstFeedback.text)

  assert.equal(mod.formatStorageRefreshTime(baseDay, nextDay), '04-18 14:05:09')
  assert.equal(mod.formatStorageRefreshTime(baseDay, nextYear), '2026-04-18 14:05:09')

  state = mod.failStorageRefresh(state)
  assert.deepEqual(mod.deriveStorageRefreshFeedback(state, twoSecondsLater), {
    text: '用量刷新失败，请稍后重试（上次刷新：14:05:11）。',
    tone: 'error'
  })
  assert.equal(state.lastRefreshedAt, twoSecondsLater)

  const firstFailed = mod.failStorageRefresh(mod.beginStorageRefresh(mod.createInitialStorageRefreshState()))
  assert.deepEqual(mod.deriveStorageRefreshFeedback(firstFailed, baseDay), {
    text: '用量读取失败，请点击「刷新用量」重试。',
    tone: 'error'
  })
  assert.equal(firstFailed.lastRefreshedAt, null)
})

test('persisted timestamp restores across reopen and never overwrites a fresher live refresh', async () => {
  const oldTs = new Date(2026, 3, 18, 10, 0, 1).getTime()
  const liveTs = new Date(2026, 3, 18, 10, 0, 5).getTime()
  const store = {}
  const storage = {
    async get(key) {
      return { [key]: store[key] }
    },
    async set(items) {
      Object.assign(store, items)
    }
  }

  const saved = await mod.writePersistedStorageRefreshTime(oldTs, storage)
  assert.equal(saved, true)
  assert.equal(store[mod.STORAGE_KEYS.storageUsageRefreshedAt], oldTs)

  const restoredTs = await mod.readPersistedStorageRefreshTime(storage)
  assert.equal(restoredTs, oldTs)
  const reopened = mod.hydratePersistedStorageRefreshTime(mod.createInitialStorageRefreshState(), restoredTs)
  assert.deepEqual(mod.deriveStorageRefreshFeedback(reopened, oldTs), {
    text: '上次刷新：10:00:01',
    tone: 'neutral'
  })

  const reopenedFailed = mod.failStorageRefresh(mod.beginStorageRefresh(reopened))
  assert.deepEqual(mod.deriveStorageRefreshFeedback(reopenedFailed, liveTs), {
    text: '用量刷新失败，请稍后重试（上次刷新：10:00:01）。',
    tone: 'error'
  })
  assert.equal(store[mod.STORAGE_KEYS.storageUsageRefreshedAt], oldTs)

  const completedLive = mod.completeStorageRefresh(mod.beginStorageRefresh(mod.createInitialStorageRefreshState()), liveTs)
  const afterLateGet = mod.hydratePersistedStorageRefreshTime(completedLive, restoredTs)
  assert.equal(afterLateGet.lastRefreshedAt, liveTs)
  assert.equal(afterLateGet.hasLiveRefresh, true)

  const afterInvalidComplete = mod.completeStorageRefresh(completedLive, Number.NaN)
  assert.equal(afterInvalidComplete.lastRefreshedAt, liveTs)
  assert.equal(afterInvalidComplete.status, 'idle')
})

test('corrupted persisted values and storage read/write failures log warnings without breaking UI state', async () => {
  const warnings = []
  const logger = { warn: (...args) => warnings.push(args) }

  const maxValidTs = 8_640_000_000_000_000
  assert.equal(mod.isValidRefreshTimestamp(maxValidTs), true)
  const maxFormatted = mod.formatStorageRefreshTime(maxValidTs, maxValidTs)
  assert.equal(maxFormatted.includes('NaN'), false)

  for (const corrupted of [
    '',
    'not-a-time',
    0,
    -5,
    1_700_000_000_000.5,
    8_640_000_000_000_001,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_VALUE,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    {},
    []
  ]) {
    assert.equal(mod.isValidRefreshTimestamp(corrupted), false, `must reject invalid timestamp ${String(corrupted)}`)
    warnings.length = 0
    const parsed = await mod.readPersistedStorageRefreshTime(
      {
        async get(key) {
          return { [key]: corrupted }
        },
        async set() {}
      },
      logger
    )
    assert.equal(parsed, null, `corrupted value ${JSON.stringify(corrupted)} must resolve to null`)
    assert.equal(warnings.length, 1, `corrupted value ${String(corrupted)} must log a warning`)
    assert.match(String(warnings[0][0]), /^\[Curator\]/)

    const hydrated = mod.hydratePersistedStorageRefreshTime(mod.createInitialStorageRefreshState(), corrupted)
    const firstFail = mod.failStorageRefresh(mod.beginStorageRefresh(hydrated))
    const feedback = mod.deriveStorageRefreshFeedback(firstFail, new Date(2026, 3, 18, 12, 0, 0).getTime())
    assert.deepEqual(feedback, {
      text: '用量读取失败，请点击「刷新用量」重试。',
      tone: 'error'
    })
    assert.equal(feedback.text.includes('NaN'), false)
  }

  for (const invalidWrite of [0, -1, 1_700_000_000_000.5, 8_640_000_000_000_001, Number.MAX_VALUE, Number.NaN]) {
    warnings.length = 0
    let setCalled = false
    const wrote = await mod.writePersistedStorageRefreshTime(
      invalidWrite,
      {
        async get() {
          return {}
        },
        async set() {
          setCalled = true
        }
      },
      logger
    )
    assert.equal(wrote, false)
    assert.equal(setCalled, false)
    assert.equal(warnings.length, 1)
    assert.match(String(warnings[0][0]), /^\[Curator\]/)
  }

  warnings.length = 0
  const readFailed = await mod.readPersistedStorageRefreshTime(
    {
      async get() {
        throw new Error('READ_STORAGE_DENIED')
      },
      async set() {}
    },
    logger
  )
  assert.equal(readFailed, null)
  assert.equal(warnings.length, 1)
  assert.match(String(warnings[0][0]), /^\[Curator\]/)

  warnings.length = 0
  const validTs = new Date(2026, 3, 18, 12, 30, 45).getTime()
  const writeFailed = await mod.writePersistedStorageRefreshTime(
    validTs,
    {
      async get() {
        return {}
      },
      async set() {
        throw new Error('QUOTA_BYTES_EXCEEDED')
      }
    },
    logger
  )
  assert.equal(writeFailed, false)
  assert.equal(warnings.length, 1)
  assert.match(String(warnings[0][0]), /^\[Curator\]/)

  const inMemory = mod.completeStorageRefresh(mod.beginStorageRefresh(mod.createInitialStorageRefreshState()), validTs)
  assert.deepEqual(mod.deriveStorageRefreshFeedback(inMemory, validTs), {
    text: '上次刷新：12:30:45',
    tone: 'neutral'
  })
})

test('property check: state machine preserves live timestamps, never erases lastRefreshedAt on failure, and only emits approved copy', () => {
  let seed = 0x517cc1b7
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const approvedPatterns = [
    /^尚未刷新用量$/,
    /^正在刷新…$/,
    /^上次刷新：(?:\d{4}-)?(?:\d{2}-\d{2} )?\d{2}:\d{2}:\d{2}$/,
    /^用量刷新失败，请稍后重试（上次刷新：(?:\d{4}-)?(?:\d{2}-\d{2} )?\d{2}:\d{2}:\d{2}）。$/,
    /^用量读取失败，请点击「刷新用量」重试。$/
  ]

  for (let trial = 0; trial < 40; trial += 1) {
    let state = mod.createInitialStorageRefreshState()
    let clock = new Date(2026, 3, 18, 9, 0, 0).getTime() + trial * 60_000
    for (let step = 0; step < 30; step += 1) {
      const prev = state
      const op = Math.floor(nextRand() * 5)
      if (op === 0) {
        state = mod.hydratePersistedStorageRefreshTime(state, clock - 50_000)
        if (prev.hasLiveRefresh) {
          assert.equal(state.lastRefreshedAt, prev.lastRefreshedAt)
        }
      } else if (op === 1) {
        state = mod.beginStorageRefresh(state)
        assert.equal(state.lastRefreshedAt, prev.lastRefreshedAt)
      } else if (op === 2) {
        clock += 2000
        state = mod.completeStorageRefresh(state, clock)
        assert.equal(state.lastRefreshedAt, clock)
        assert.equal(state.hasLiveRefresh, true)
      } else if (op === 3) {
        state = mod.failStorageRefresh(state)
        assert.equal(state.lastRefreshedAt, prev.lastRefreshedAt)
      } else {
        state = mod.settleStorageRefreshIdle(state)
        assert.equal(state.lastRefreshedAt, prev.lastRefreshedAt)
      }
      const feedback = mod.deriveStorageRefreshFeedback(state, clock)
      assert.ok(
        approvedPatterns.some((pattern) => pattern.test(feedback.text)),
        `unexpected copy emitted: ${feedback.text}`
      )
      assert.equal(feedback.text.includes('NaN') || feedback.text.includes('Invalid'), false)
    }
  }
})

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

async function loadStorageManagementHarness() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export { StorageManagement } from './src/options/components/StorageManagement';
        export { STORAGE_KEYS } from './src/shared/constants';
        export { formatStorageRefreshTime } from './src/options/components/storage-refresh-state';
      `,
      loader: 'tsx',
      resolveDir: process.cwd()
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    plugins: [
      {
        name: 'storage-management-unit-stubs',
        setup(buildApi) {
          const resolveVirtual = (name) => ({ path: name, namespace: 'virtual-stub' })
          buildApi.onResolve({ filter: /^react$/ }, () => resolveVirtual('react'))
          buildApi.onResolve({ filter: /^react\/jsx-runtime$/ }, () => resolveVirtual('jsx-runtime'))
          buildApi.onResolve({ filter: /shared\/messages(\.js)?$/ }, () => resolveVirtual('messages'))
          buildApi.onResolve({ filter: /shared\/background-runtime(\.js)?$/ }, () => resolveVirtual('bg-runtime'))
          buildApi.onResolve({ filter: /shared\/storage-maintenance(\.js)?$/ }, () => resolveVirtual('maintenance'))
          buildApi.onResolve({ filter: /options-section-store(\.js)?$/ }, () => resolveVirtual('section-store'))
          buildApi.onResolve({ filter: /options-focus-target-store(\.js)?$/ }, () => resolveVirtual('focus-store'))
          buildApi.onResolve({ filter: /\/ui\// }, () => resolveVirtual('ui-stubs'))
          buildApi.onResolve({ filter: /ai-settings-card-classes(\.js)?$/ }, () => resolveVirtual('card-classes'))
          buildApi.onResolve({ filter: /BackupRow(\.js)?$/ }, () => resolveVirtual('backup-row'))

          buildApi.onLoad({ filter: /^react$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              export const useState = (init) => globalThis.__smHooks.useState(init);
              export const useRef = (init) => globalThis.__smHooks.useRef(init);
              export const useCallback = (fn, deps) => globalThis.__smHooks.useCallback(fn, deps);
              export const useEffect = (fn, deps) => globalThis.__smHooks.useEffect(fn, deps);
            `,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^jsx-runtime$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              const make = (type, props) => ({ type, props: props || {} });
              export const jsx = make;
              export const jsxs = make;
              export const Fragment = 'Fragment';
            `,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^messages$/, namespace: 'virtual-stub' }, () => ({
            contents: `export const requestStorageUsage = () => globalThis.__smRuntime.requestStorageUsage();`,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^bg-runtime$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              export const ensureBackgroundReady = () => globalThis.__smRuntime.ensureBackgroundReady();
              export const isBackgroundRuntimeError = (err) => Boolean(err && err.__bgRuntimeError);
              export const openExtensionManager = () => globalThis.__smRuntime.openExtensionManager();
            `,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^maintenance$/, namespace: 'virtual-stub' }, () => ({
            contents: `export const cleanStorageCategory = (c) => globalThis.__smRuntime.cleanStorageCategory(c);`,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^section-store$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              export const readOptionsSectionKey = () => 'backup';
              export const readOptionsSectionKeyFromHash = () => 'backup';
              export const subscribeToOptionsSectionChanges = () => () => {};
            `,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^focus-store$/, namespace: 'virtual-stub' }, () => ({
            contents: `export const useOptionsFocusTargetRef = () => ({ current: null });`,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^ui-stubs$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              export const AiProviderCard = 'AiProviderCard';
              export const Button = 'Button';
              export const StableLabel = 'StableLabel';
              export const StatusMessage = 'StatusMessage';
              export const Icon = 'Icon';
              export const RollingNumber = 'RollingNumber';
            `,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^card-classes$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              export const AI_SETTINGS_BODY_CLASS = '';
              export const AI_SETTINGS_CARD_CLASS = '';
              export const AI_SETTINGS_HEADER_BORDERLESS_CLASS = '';
              export const AI_SETTINGS_HEADER_CLASS = '';
              export const AI_SETTINGS_SUBTITLE_CLASS = '';
              export const AI_SETTINGS_TITLE_CLASS = '';
            `,
            loader: 'js'
          }))
          buildApi.onLoad({ filter: /^backup-row$/, namespace: 'virtual-stub' }, () => ({
            contents: `
              export const BACKUP_CARD_COPY_CLASS = '';
              export const BACKUP_ROW_DETAIL_CLASS = '';
              export const BackupRow = 'BackupRow';
            `,
            loader: 'js'
          }))
        }
      }
    ]
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
}

const smMod = await loadStorageManagementHarness()

function findNode(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const hit = findNode(item, predicate)
      if (hit) return hit
    }
    return null
  }
  if (predicate(tree)) return tree
  const props = tree.props
  if (props && typeof props === 'object') {
    for (const value of Object.values(props)) {
      const hit = findNode(value, predicate)
      if (hit) return hit
    }
  }
  return null
}

function mountStorageManagement({ storageGet, storageSet, requestStorageUsage }) {
  const slots = []
  let cursor = 0
  let rendering = false
  let dirty = false
  let mounted = true
  let tree = null
  const pendingEffects = []

  const depsChanged = (prev, next) =>
    !prev || !next || prev.length !== next.length || next.some((v, idx) => !Object.is(v, prev[idx]))

  const render = () => {
    if (!mounted) return
    if (rendering) {
      dirty = true
      return
    }
    do {
      dirty = false
      rendering = true
      cursor = 0
      tree = smMod.StorageManagement({ onRequestConfirmation: async () => false })
      rendering = false
      while (pendingEffects.length > 0) {
        const slot = pendingEffects.shift()
        if (typeof slot.cleanup === 'function') slot.cleanup()
        slot.cleanup = slot.effect()
      }
    } while (dirty && mounted)
  }

  globalThis.__smHooks = {
    useState(init) {
      const idx = cursor++
      if (!(idx in slots)) {
        slots[idx] = { value: typeof init === 'function' ? init() : init }
      }
      const slot = slots[idx]
      const setState = (next) => {
        const resolved = typeof next === 'function' ? next(slot.value) : next
        if (!Object.is(resolved, slot.value)) {
          slot.value = resolved
          render()
        }
      }
      return [slot.value, setState]
    },
    useRef(init) {
      const idx = cursor++
      if (!(idx in slots)) slots[idx] = { current: init }
      return slots[idx]
    },
    useCallback(fn, deps) {
      const idx = cursor++
      const slot = slots[idx]
      if (!slot || depsChanged(slot.deps, deps)) {
        slots[idx] = { fn, deps }
      }
      return slots[idx].fn
    },
    useEffect(effect, deps) {
      const idx = cursor++
      const slot = slots[idx]
      if (!slot || depsChanged(slot.deps, deps)) {
        const nextSlot = { effect, deps, cleanup: slot?.cleanup }
        slots[idx] = nextSlot
        pendingEffects.push(nextSlot)
      }
    }
  }

  globalThis.__smRuntime = {
    ensureBackgroundReady: async () => {},
    openExtensionManager: async () => {},
    cleanStorageCategory: async () => '',
    requestStorageUsage
  }

  const prevChrome = globalThis.chrome
  globalThis.chrome = {
    storage: {
      local: {
        get: storageGet,
        set: storageSet
      }
    }
  }

  render()

  const readView = () => {
    const refreshStatus = findNode(tree, (n) => n.type === 'StatusMessage' && n.props?.['data-storage-refresh-status'] === 'true')
    const refreshButton = findNode(tree, (n) => n.type === 'Button' && n.props?.['aria-label'] === '刷新用量')
    const buttonLabel = findNode(refreshButton, (n) => n.type === 'StableLabel')
    return {
      ariaBusy: tree?.props?.['aria-busy'],
      buttonDisabled: Boolean(refreshButton?.props?.disabled),
      buttonText: buttonLabel?.props?.text || '',
      statusText: String(refreshStatus?.props?.children || ''),
      statusTone: refreshStatus?.props?.tone || 'neutral',
      clickRefresh: () => refreshButton?.props?.onClick?.()
    }
  }

  return {
    readView,
    unmount() {
      mounted = false
      for (const slot of slots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup()
      }
      globalThis.chrome = prevChrome
      delete globalThis.__smHooks
      delete globalThis.__smRuntime
    }
  }
}

const SAMPLE_USAGE = {
  localBytes: 4096,
  originBytes: 12288,
  icons: { count: 1, bytes: 1024, unused: 0, removed: 0 },
  missingIcons: 0,
  autoBackups: { count: 1, bytes: 512, rawBytes: 1024 },
  sync: { profiles: 0, bytes: 0, logBytes: 0, logLines: 0 },
  fullText: { count: 0, bytes: 0 }
}

test('StorageManagement pure refresh failure unlocks immediately even while startup persisted get is still pending', async () => {
  const origDateNow = Date.now
  const baseTs = new Date(2026, 3, 18, 12, 0, 0).getTime()
  let fakeNow = baseTs
  Date.now = () => fakeNow

  const startupGet = createDeferred()
  let usageCalls = 0
  const usageQueue = [createDeferred(), createDeferred(), createDeferred()]
  const setCalls = []

  const instance = mountStorageManagement({
    storageGet: (key) => {
      if (key === smMod.STORAGE_KEYS.storageUsageRefreshedAt) return startupGet.promise
      return Promise.resolve({})
    },
    storageSet: async (items) => {
      setCalls.push(items)
    },
    requestStorageUsage: () => {
      const entry = usageQueue[usageCalls++]
      return entry.promise
    }
  })

  try {
    await flushMicrotasks()
    assert.equal(usageCalls, 1)
    assert.equal(instance.readView().buttonDisabled, true)
    assert.equal(instance.readView().statusText, '正在刷新…')

    // First refresh succeeds while startup persisted get is still pending.
    fakeNow = baseTs + 1000
    usageQueue[0].resolve(SAMPLE_USAGE)
    await flushMicrotasks()
    const time1 = smMod.formatStorageRefreshTime(baseTs + 1000, fakeNow)
    assert.equal(instance.readView().buttonDisabled, false)
    assert.equal(instance.readView().statusText, `上次刷新：${time1}`)
    assert.equal(setCalls.length, 1)

    // Second refresh rejects immediately while startup get is STILL pending: must report failure and unlock now.
    fakeNow = baseTs + 4000
    instance.readView().clickRefresh()
    await flushMicrotasks()
    assert.equal(usageCalls, 2)
    usageQueue[1].reject(new Error('RAW_FAILURE_2'))
    await flushMicrotasks()

    const afterSecondFail = instance.readView()
    assert.equal(afterSecondFail.buttonDisabled, false, 'pure refresh failure must unlock without waiting for startup get')
    assert.equal(afterSecondFail.buttonText, '刷新用量')
    assert.equal(afterSecondFail.statusTone, 'error')
    assert.equal(afterSecondFail.statusText, `用量刷新失败，请稍后重试（上次刷新：${time1}）。`)
    assert.equal(setCalls.length, 1, 'failed refresh must not call storage.set')

    // Third retry must fire immediately (not swallowed by stuck pending ref).
    fakeNow = baseTs + 7000
    instance.readView().clickRefresh()
    await flushMicrotasks()
    assert.equal(usageCalls, 3, 'third retry must not be swallowed while startup get is still pending')
    usageQueue[2].resolve(SAMPLE_USAGE)
    await flushMicrotasks()
    const time3 = smMod.formatStorageRefreshTime(baseTs + 7000, fakeNow)
    assert.equal(instance.readView().statusText, `上次刷新：${time3}`)

    // Releasing stale startup get afterwards must never overwrite live timestamp.
    startupGet.resolve({ [smMod.STORAGE_KEYS.storageUsageRefreshedAt]: baseTs - 60_000 })
    await flushMicrotasks()
    assert.equal(instance.readView().statusText, `上次刷新：${time3}`)
  } finally {
    instance.unmount()
    Date.now = origDateNow
  }
})

test('StorageManagement first refresh failure unlocks immediately and late persisted hydrate enriches failed copy with last time', async () => {
  const origDateNow = Date.now
  const baseTs = new Date(2026, 3, 18, 12, 10, 0).getTime()
  const persistedOldTs = new Date(2026, 3, 18, 11, 45, 30).getTime()
  Date.now = () => baseTs

  const startupGet = createDeferred()
  let usageCalls = 0
  const usageQueue = [createDeferred(), createDeferred()]

  const instance = mountStorageManagement({
    storageGet: (key) => {
      if (key === smMod.STORAGE_KEYS.storageUsageRefreshedAt) return startupGet.promise
      return Promise.resolve({})
    },
    storageSet: async () => {},
    requestStorageUsage: () => usageQueue[usageCalls++].promise
  })

  try {
    await flushMicrotasks()
    assert.equal(usageCalls, 1)

    usageQueue[0].reject(new Error('RAW_FIRST_FAILURE'))
    await flushMicrotasks()

    const beforeLateHydrate = instance.readView()
    assert.equal(beforeLateHydrate.buttonDisabled, false, 'first failure must unlock immediately even before startup get resolves')
    assert.equal(beforeLateHydrate.buttonText, '刷新用量')
    assert.equal(beforeLateHydrate.statusTone, 'error')
    assert.equal(beforeLateHydrate.statusText, '用量读取失败，请点击「刷新用量」重试。')

    // Late startup get resolves with a valid historical timestamp -> enriches error state with last refreshed time.
    startupGet.resolve({ [smMod.STORAGE_KEYS.storageUsageRefreshedAt]: persistedOldTs })
    await flushMicrotasks()

    const afterLateHydrate = instance.readView()
    const expectedOldTime = smMod.formatStorageRefreshTime(persistedOldTs, baseTs)
    assert.equal(afterLateHydrate.statusTone, 'error')
    assert.equal(afterLateHydrate.statusText, `用量刷新失败，请稍后重试（上次刷新：${expectedOldTime}）。`)

    // Retry still works immediately.
    instance.readView().clickRefresh()
    await flushMicrotasks()
    assert.equal(usageCalls, 2)
  } finally {
    instance.unmount()
    Date.now = origDateNow
  }
})

test('StorageManagement treats out-of-range persisted timestamps as missing with warning and shows first-failure copy without NaN', async () => {
  const origDateNow = Date.now
  const origWarn = console.warn
  const baseTs = new Date(2026, 3, 18, 12, 20, 0).getTime()
  Date.now = () => baseTs
  const warnings = []
  console.warn = (...args) => warnings.push(args)

  try {
    for (const invalidPersisted of [8_640_000_000_000_001, Number.MAX_VALUE, 1_700_000_000_000.5]) {
      warnings.length = 0
      const usageDeferred = createDeferred()
      const instance = mountStorageManagement({
        storageGet: async (key) =>
          key === smMod.STORAGE_KEYS.storageUsageRefreshedAt ? { [key]: invalidPersisted } : {},
        storageSet: async () => {},
        requestStorageUsage: () => usageDeferred.promise
      })
      try {
        await flushMicrotasks()
        usageDeferred.reject(new Error('RAW_BACKEND_ERR'))
        await flushMicrotasks()
        const view = instance.readView()
        assert.equal(view.statusTone, 'error')
        assert.equal(view.statusText, '用量读取失败，请点击「刷新用量」重试。')
        assert.equal(view.statusText.includes('NaN'), false)
        assert.equal(warnings.length, 1)
        assert.match(String(warnings[0][0]), /^\[Curator\]/)
      } finally {
        instance.unmount()
      }
    }
  } finally {
    console.warn = origWarn
    Date.now = origDateNow
  }
})
