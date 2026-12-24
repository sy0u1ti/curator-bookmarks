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

  for (const corrupted of ['', 'not-a-time', 0, -5, Number.NaN, Number.POSITIVE_INFINITY, {}, []]) {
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
