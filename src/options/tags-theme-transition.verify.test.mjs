import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import {
  clickThemeOptionSynchronously,
  formatError,
  resetLibraryState,
  withIsolatedT19Session,
  withManagedPage
} from './t19-browser-harness.mjs'

test('T19: tag manager loading state machine distinguishes deferred, loading, error, empty, and populated states with verbatim copy', async () => {
  const mod = await import('./components/tag-manager-loading-state.ts')

  assert.equal(mod.T19_DEFERRED_STATUS, '进入「标签管理」后将自动加载标签清单…')
  assert.equal(mod.T19_LOADING_STATUS, '正在统计书签与自动归类规则中的标签…')
  assert.equal(mod.T19_LOADING_METRIC_PLACEHOLDER, '—')
  assert.equal(mod.T19_LOADING_METRIC_ARIA, '标签数量尚未加载')
  assert.equal(mod.T19_LOADING_BADGE_PLACEHOLDER, '读取中…')
  assert.equal(mod.T19_LOADING_CARD_TITLE, '正在准备标签清单')
  assert.equal(mod.T19_LOADING_CARD_DESC, '正在读取全部书签与自动归类规则中的标签数据，请稍候片刻。')
  assert.equal(mod.T19_LOADING_SKELETON_LABEL, '正在加载标签清单…')
  assert.equal(mod.T19_EMPTY_TITLE, '暂无可管理的书签标签')
  assert.equal(
    mod.T19_EMPTY_DESC,
    '当前全部书签与自动归类规则中还没有任何标签。你可以在「全部书签」中手动添加标签，或使用「书签智能分析」批量生成标签后再来这里统一管理。'
  )
  assert.equal(mod.T19_EMPTY_ACTION_BOOKMARKS, '前往全部书签')
  assert.equal(mod.T19_EMPTY_ACTION_AI, '前往书签智能分析')
  assert.equal(mod.T19_LOAD_ERROR_TITLE, '标签清单加载失败')
  assert.equal(mod.T19_LOAD_ERROR_DESC, '暂时无法读取书签或自动归类规则中的标签数据，请点击重新加载。')
  assert.equal(mod.T19_LOAD_ERROR_RETRY, '重新加载')

  // 1. Deferred before activation: never reports 0 or empty state.
  let state = mod.createInitialTagManagerLoadState(false)
  assert.equal(state.phase, 'deferred')
  assert.equal(state.hasLoadedOnce, false)
  let view = mod.deriveTagManagerPresentation(state, {
    inventoryCount: 0,
    filteredCount: 0,
    taggedBookmarkCount: 0,
    manualTagTypeCount: 0,
    aiTagTypeCount: 0,
    statusMessage: '',
    statusTone: 'neutral'
  })
  assert.equal(view.metricsLoaded, false)
  assert.equal(view.badgeText, mod.T19_LOADING_BADGE_PLACEHOLDER)
  assert.equal(view.statusText, mod.T19_DEFERRED_STATUS)
  assert.equal(view.bodyMode, 'loading')

  // 2. Initial loading starts (version 1): still placeholder metrics & badge, loading status.
  state = mod.reduceTagManagerLoadState(state, { type: 'start', version: 1 })
  assert.equal(state.phase, 'loading')
  assert.equal(state.activeVersion, 1)
  view = mod.deriveTagManagerPresentation(state, {
    inventoryCount: 0,
    filteredCount: 0,
    taggedBookmarkCount: 0,
    manualTagTypeCount: 0,
    aiTagTypeCount: 0,
    statusMessage: '',
    statusTone: 'neutral'
  })
  assert.equal(view.metricsLoaded, false)
  assert.equal(view.badgeText, mod.T19_LOADING_BADGE_PLACEHOLDER)
  assert.equal(view.statusText, mod.T19_LOADING_STATUS)
  assert.equal(view.bodyMode, 'loading')

  // 3. Initial load fails: enters 'error' (never empty, never flashes 0, never exposes raw error text).
  const failedState = mod.reduceTagManagerLoadState(state, { type: 'error', version: 1 })
  assert.equal(failedState.phase, 'error')
  assert.equal(failedState.hasLoadedOnce, false)
  const failedView = mod.deriveTagManagerPresentation(failedState, {
    inventoryCount: 0,
    filteredCount: 0,
    taggedBookmarkCount: 0,
    manualTagTypeCount: 0,
    aiTagTypeCount: 0,
    statusMessage: '',
    statusTone: 'neutral'
  })
  assert.equal(failedView.metricsLoaded, false)
  assert.equal(failedView.bodyMode, 'error')
  assert.equal(failedView.statusTone, 'neutral')
  assert.equal(failedView.statusText, mod.TAG_MANAGER_RESTING_STATUS)

  // 4. Stale version response from an older request is ignored (cannot overwrite newer loading/error/loaded state).
  const retryState = mod.reduceTagManagerLoadState(failedState, { type: 'start', version: 2 })
  assert.equal(retryState.phase, 'loading')
  const afterStaleSuccess = mod.reduceTagManagerLoadState(retryState, { type: 'success', version: 1 })
  assert.equal(afterStaleSuccess, retryState)
  const afterStaleError = mod.reduceTagManagerLoadState(retryState, { type: 'error', version: 1 })
  assert.equal(afterStaleError, retryState)

  // 5. Retry succeeds with 0 tags -> true empty state only after confirmed load.
  const emptyLoaded = mod.reduceTagManagerLoadState(retryState, { type: 'success', version: 2 })
  assert.equal(emptyLoaded.phase, 'loaded')
  assert.equal(emptyLoaded.hasLoadedOnce, true)
  const emptyView = mod.deriveTagManagerPresentation(emptyLoaded, {
    inventoryCount: 0,
    filteredCount: 0,
    taggedBookmarkCount: 0,
    manualTagTypeCount: 0,
    aiTagTypeCount: 0,
    statusMessage: '',
    statusTone: 'neutral'
  })
  assert.equal(emptyView.metricsLoaded, true)
  assert.equal(emptyView.bodyMode, 'empty')
  assert.equal(emptyView.badgeText, '0 个标签')

  // 6. Populated library + background silent refresh retains real numbers and does not regress to '—' or 0.
  const bgRefresh = mod.reduceTagManagerLoadState(emptyLoaded, { type: 'start', version: 3 })
  assert.equal(bgRefresh.hasLoadedOnce, true)
  assert.equal(bgRefresh.refreshing, true)
  const bgView = mod.deriveTagManagerPresentation(bgRefresh, {
    inventoryCount: 5,
    filteredCount: 2,
    taggedBookmarkCount: 12,
    manualTagTypeCount: 3,
    aiTagTypeCount: 2,
    statusMessage: '',
    statusTone: 'neutral'
  })
  assert.equal(bgView.metricsLoaded, true)
  assert.equal(bgView.bodyMode, 'list')
  assert.equal(bgView.badgeText, '2 / 5 个')

  // 7. Background refresh failure after data exists stays in 'loaded' and never wipes real data into empty/error card.
  const bgFailed = mod.reduceTagManagerLoadState(bgRefresh, { type: 'error', version: 3 })
  assert.equal(bgFailed.phase, 'loaded')
  assert.equal(bgFailed.hasLoadedOnce, true)
  assert.equal(bgFailed.refreshing, false)
})

test('T19: options-section-transition enforces zero-overlap opacity timing, inert ghost, rapid-switch cleanup, and reduced/keyboard bypass', async () => {
  const source = await readFile(
    path.resolve(process.cwd(), 'src/options/options-section-transition.ts'),
    'utf8'
  )
  assert.equal(source.includes('\r'), false, 'options-section-transition.ts must be pure LF')

  const mod = await import('./options-section-transition-timing.ts')
  const timing = mod.computeSectionSwapTiming(190)
  assert.ok(timing.ghostFadeOutMs > 0, 'ghostFadeOutMs must be positive')
  assert.ok(timing.enterFadeInMs > 0, 'enterFadeInMs must be positive')
  assert.ok(
    timing.enterDelayMs >= timing.ghostFadeOutMs,
    `entering section delay (${timing.enterDelayMs}ms) must be >= ghost fade-out (${timing.ghostFadeOutMs}ms) for zero overlap`
  )
  assert.equal(timing.totalMs, timing.enterDelayMs + timing.enterFadeInMs)

  // Verify reduced-motion and keyboard bypass produce zero duration / no ghost phase.
  assert.equal(mod.shouldUseSectionGhostSwap({ reducedMotion: true, keyboardInput: false, durationMs: 190 }), false)
  assert.equal(mod.shouldUseSectionGhostSwap({ reducedMotion: false, keyboardInput: true, durationMs: 0 }), false)
  assert.equal(mod.shouldUseSectionGhostSwap({ reducedMotion: false, keyboardInput: false, durationMs: 190 }), true)

  // Verify production transition file wires computeSectionSwapTiming and keeps ghost non-interactive.
  assert.match(source, /computeSectionSwapTiming/)
  assert.match(source, /ghost\.inert\s*=\s*true/)
  assert.match(source, /ghost\.setAttribute\('aria-hidden',\s*'true'\)/)
  assert.match(source, /pointerEvents\s*=\s*'none'|pointer-events:\s*none/)
})

test('T19 harness: waits on external gate after close and SW drain before catching late Route is already handled rejection', async () => {
  let triggerRoute = null
  let rejectRoute = null
  let closeDone = false
  let swDrainCount = 0
  let resolveAfterPostCloseSwDrain = null
  const postCloseSwDrainReached = new Promise((resolve) => {
    resolveAfterPostCloseSwDrain = resolve
  })
  let sessionSettled = false

  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {
      swDrainCount += 1
      if (closeDone) resolveAfterPostCloseSwDrain()
    },
    async collect() {}
  }

  const runPromise = withIsolatedT19Session(
    async () => {
      triggerRoute({
        request: () => ({ url: () => 'http://127.0.0.1:1/local' }),
        continue: () => new Promise((_resolve, reject) => { rejectRoute = reject })
      })
    },
    {
      swMonitor: mockSwMonitor,
      startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
      startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
      launchContext: async ({ onContextCreated }) => {
        const fakeContext = {
          setDefaultTimeout() {},
          pages: () => [],
          serviceWorkers: () => [],
          on() {},
          async route(_pattern, handler) { triggerRoute = handler },
          async newPage() {
            return { async goto() {}, async close() {} }
          }
        }
        await onContextCreated(fakeContext)
        return {
          context: fakeContext,
          serviceWorker: {},
          async close() { closeDone = true }
        }
      }
    }
  )
  runPromise.then(
    () => { sessionSettled = true },
    () => { sessionSettled = true }
  )

  await postCloseSwDrainReached
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(closeDone, true, 'session.close() must complete before route drain check')
  assert.ok(swDrainCount >= 2, 'post-close SW install drain must complete')
  assert.equal(sessionSettled, false, 'session wrapper must wait for in-flight route before settling')

  rejectRoute(new Error('Route is already handled'))
  let caught = null
  try {
    await runPromise
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error)
  assert.ok(formatError(caught).includes('Route is already handled'))
})

test('T19 harness: preserves primary and cleanup failures together in AggregateError', async () => {
  let caught = null
  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {},
    async collect() { throw new Error('sw-collect-err') }
  }
  try {
    await withIsolatedT19Session(
      async () => {},
      {
        swMonitor: mockSwMonitor,
        startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
        startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
        launchContext: async ({ onContextCreated }) => {
          const fakeContext = {
            setDefaultTimeout() {},
            pages: () => [],
            serviceWorkers: () => [],
            on() {},
            async route() {},
            async newPage() {
              return {
                async goto() { throw new Error('probe-goto-err') },
                async close() { throw new Error('probe-close-err') }
              }
            }
          }
          await onContextCreated(fakeContext)
          return { context: fakeContext, serviceWorker: {}, async close() {} }
        }
      }
    )
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof AggregateError)
  const msgs = caught.errors.map(formatError)
  assert.ok(msgs.some((m) => m.includes('probe-goto-err')))
  assert.ok(msgs.some((m) => m.includes('probe-close-err')))
  assert.ok(msgs.some((m) => m.includes('sw-collect-err')))
})

test('T19 harness: cleans up proxy when probe startup fails and preserves AggregateError', async () => {
  let proxyClosed = false
  let caught = null
  try {
    await withIsolatedT19Session(
      async () => {},
      {
        startProxy: async () => ({
          url: 'http://127.0.0.1:0',
          async close() {
            proxyClosed = true
            throw new Error('proxy-close-err')
          }
        }),
        startProbe: async () => { throw new Error('probe-start-err') }
      }
    )
  } catch (error) {
    caught = error
  }
  assert.equal(proxyClosed, true)
  assert.ok(caught instanceof AggregateError)
  const msgs = caught.errors.map(formatError)
  assert.ok(msgs.some((m) => m.includes('probe-start-err')))
  assert.ok(msgs.some((m) => m.includes('proxy-close-err')))
})

test('T19 harness: withManagedPage + withIsolatedT19Session preserves APP_NAV_FAILURE and APP_CLOSE_FAILURE together in AggregateError', async () => {
  let caught = null
  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {},
    async collect() {}
  }
  try {
    await withIsolatedT19Session(
      async (session) => {
        await withManagedPage(session.context, async () => {
          throw new Error('APP_NAV_FAILURE')
        })
      },
      {
        swMonitor: mockSwMonitor,
        startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
        startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
        launchContext: async ({ onContextCreated }) => {
          let pageIndex = 0
          const fakeContext = {
            setDefaultTimeout() {},
            pages: () => [],
            serviceWorkers: () => [],
            on() {},
            async route() {},
            async newPage() {
              pageIndex += 1
              if (pageIndex === 1) {
                return { async goto() {}, async close() {} }
              }
              return {
                async close() { throw new Error('APP_CLOSE_FAILURE') }
              }
            }
          }
          await onContextCreated(fakeContext)
          return { context: fakeContext, serviceWorker: {}, async close() {} }
        }
      }
    )
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof AggregateError, `expected AggregateError, got ${caught}`)
  const msgs = caught.errors.flatMap((entry) =>
    entry instanceof AggregateError ? entry.errors.map(formatError) : [formatError(entry)]
  )
  assert.ok(msgs.some((m) => m.includes('APP_NAV_FAILURE')), `missing APP_NAV_FAILURE in ${JSON.stringify(msgs)}`)
  assert.ok(msgs.some((m) => m.includes('APP_CLOSE_FAILURE')), `missing APP_CLOSE_FAILURE in ${JSON.stringify(msgs)}`)
})

test('T19 harness: preserves falsy primary error without dropping it', async () => {
  let caught = 'NOT_CAUGHT'
  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {},
    async collect() {}
  }
  try {
    await withIsolatedT19Session(
      async () => {
        throw ''
      },
      {
        swMonitor: mockSwMonitor,
        startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
        startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
        launchContext: async ({ onContextCreated }) => {
          const fakeContext = {
            setDefaultTimeout() {},
            pages: () => [],
            serviceWorkers: () => [],
            on() {},
            async route() {},
            async newPage() {
              return { async goto() {}, async close() {} }
            }
          }
          await onContextCreated(fakeContext)
          return { context: fakeContext, serviceWorker: {}, async close() {} }
        }
      }
    )
  } catch (error) {
    caught = error
  }
  assert.notEqual(caught, 'NOT_CAUGHT', 'falsy primary error must not be swallowed')
})

test('T19 contracts: loadPowerToolboxLibrarySnapshot reads fresh tree and TagManagerPanel hides raw English refresh errors', async () => {
  const powerToolboxSource = await readFile(
    path.resolve(process.cwd(), 'src/options/sections/power-toolbox.ts'),
    'utf8'
  )
  const panelSource = await readFile(
    path.resolve(process.cwd(), 'src/options/components/TagManagerPanel.tsx'),
    'utf8'
  )
  const snapshotBody = powerToolboxSource.slice(
    powerToolboxSource.indexOf('export async function loadPowerToolboxLibrarySnapshot'),
    powerToolboxSource.indexOf('export function buildEffectiveTagsByBookmarkId')
  )
  assert.ok(snapshotBody.includes('getFreshBookmarkTree()'), 'loadPowerToolboxLibrarySnapshot must call getFreshBookmarkTree()')
  assert.ok(!snapshotBody.includes('getBookmarkTree()'), 'loadPowerToolboxLibrarySnapshot must not call stale coalesced getBookmarkTree()')

  const loadCatchBlock = panelSource.slice(
    panelSource.indexOf('const loadInventory = useCallback'),
    panelSource.indexOf('useEffect(() => {\n    activeRef.current = active')
  )
  assert.ok(!loadCatchBlock.includes('formatErrorReason('), 'TagManagerPanel refresh catch must not leak raw English error text')
  assert.ok(loadCatchBlock.includes('T19_LOAD_ERROR_DESC'), 'TagManagerPanel refresh catch must use approved Chinese copy')
})

test('T19 harness: withManagedPage rejects when fn succeeds but page.close throws and returns fn value otherwise', async () => {
  const okValue = await withManagedPage(
    { async newPage() { return { async close() {} } } },
    async () => 'managed-ok'
  )
  assert.equal(okValue, 'managed-ok')

  let caught = null
  try {
    await withManagedPage(
      {
        async newPage() {
          return {
            async close() {
              throw new Error('APP_CLOSE_FAILURE')
            }
          }
        }
      },
      async () => 'fn-succeeded'
    )
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error, `expected close failure to reject, got ${caught}`)
  assert.ok(formatError(caught).includes('APP_CLOSE_FAILURE'), `unexpected error: ${formatError(caught)}`)
})

test('T19 harness: resetLibraryState enforces strict ok === true and rebuilds AggregateError on dual seed + end failure', async () => {
  const prevChrome = globalThis.chrome
  const prevIndexedDb = globalThis.indexedDB
  const runWithMockedBrowser = async ({ sendMessage, getTree }) => {
    globalThis.chrome = {
      runtime: { sendMessage },
      bookmarks: {
        getTree: getTree ?? (async () => []),
        removeTree: async () => {},
        create: async () => ({ id: 'b1' })
      },
      storage: { local: { set: async () => {} } }
    }
    globalThis.indexedDB = {
      deleteDatabase() {
        const req = {}
        queueMicrotask(() => req.onsuccess?.())
        return req
      }
    }
    const fakePage = {
      async evaluate(fn, arg) {
        return await fn(arg)
      }
    }
    return resetLibraryState(fakePage, { bookmarks: [], routingRules: [] })
  }

  try {
    await assert.rejects(
      () => runWithMockedBrowser({ sendMessage: async () => ({ ok: 'false' }) }),
      /Failed to begin auto-mutation suppression/
    )

    await assert.rejects(
      () =>
        runWithMockedBrowser({
          sendMessage: async (msg) => (msg.action === 'begin' ? { ok: true } : { ok: 'false' })
        }),
      /Failed to end auto-mutation suppression/
    )

    let dualCaught = null
    try {
      await runWithMockedBrowser({
        sendMessage: async (msg) => (msg.action === 'begin' ? { ok: true } : { ok: false }),
        getTree: async () => {
          throw new Error('SEED_FAILURE')
        }
      })
    } catch (error) {
      dualCaught = error
    }
    assert.ok(dualCaught instanceof AggregateError, `expected AggregateError, got ${dualCaught}`)
    assert.equal(dualCaught.errors.length, 2)
    const msgs = dualCaught.errors.map(formatError)
    assert.ok(msgs.some((m) => m.includes('SEED_FAILURE')), `missing SEED_FAILURE in ${JSON.stringify(msgs)}`)
    assert.ok(
      msgs.some((m) => m.includes('Failed to end auto-mutation suppression')),
      `missing suppression end failure in ${JSON.stringify(msgs)}`
    )
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = prevChrome
    if (prevIndexedDb === undefined) delete globalThis.indexedDB
    else globalThis.indexedDB = prevIndexedDb
  }
})

test('T19 harness: records early route handler rejection alone and aggregates with primary error', async () => {
  const runEarlyRouteCase = async (fn) => {
    let triggerRoute = null
    const mockSwMonitor = {
      attachWorker() {},
      async attachBrowserCdp() {},
      async waitForPendingInstalls() {},
      async collect() {}
    }
    return withIsolatedT19Session(
      async () => {
        triggerRoute({
          request() {
            throw new Error('ROUTE_REQUEST_FAILURE')
          }
        })
        await new Promise((resolve) => setImmediate(resolve))
        await fn()
      },
      {
        swMonitor: mockSwMonitor,
        startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
        startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
        launchContext: async ({ onContextCreated }) => {
          const fakeContext = {
            setDefaultTimeout() {},
            pages: () => [],
            serviceWorkers: () => [],
            on() {},
            async route(_pattern, handler) {
              triggerRoute = handler
            },
            async newPage() {
              return { async goto() {}, async close() {} }
            }
          }
          await onContextCreated(fakeContext)
          return { context: fakeContext, serviceWorker: {}, async close() {} }
        }
      }
    )
  }

  let soloCaught = null
  try {
    await runEarlyRouteCase(async () => {})
  } catch (error) {
    soloCaught = error
  }
  assert.ok(soloCaught instanceof Error, `expected early route rejection to fail session, got ${soloCaught}`)
  assert.ok(formatError(soloCaught).includes('ROUTE_REQUEST_FAILURE'), `unexpected error: ${formatError(soloCaught)}`)

  let dualCaught = null
  try {
    await runEarlyRouteCase(async () => {
      throw new Error('PRIMARY_TEST_FAILURE')
    })
  } catch (error) {
    dualCaught = error
  }
  assert.ok(dualCaught instanceof AggregateError, `expected AggregateError, got ${dualCaught}`)
  const msgs = dualCaught.errors.map(formatError)
  assert.ok(msgs.some((m) => m.includes('PRIMARY_TEST_FAILURE')), `missing PRIMARY_TEST_FAILURE in ${JSON.stringify(msgs)}`)
  assert.ok(msgs.some((m) => m.includes('ROUTE_REQUEST_FAILURE')), `missing ROUTE_REQUEST_FAILURE in ${JSON.stringify(msgs)}`)
})

test('T19 harness: clickThemeOptionSynchronously rejects microtask-deferred theme updates and passes synchronous updates', async () => {
  const prevDocument = globalThis.document
  const prevWindow = globalThis.window
  const installDomStub = (onClick) => {
    const attrs = new Set()
    const dataset = { theme: 'light' }
    const button = {
      click() {
        onClick(dataset, attrs)
      }
    }
    globalThis.window = { __t19VtCalls: 0 }
    globalThis.document = {
      documentElement: {
        dataset,
        hasAttribute: (name) => attrs.has(name)
      },
      querySelector: (selector) => (selector.includes('data-theme-option="dark"') ? button : null)
    }
    return dataset
  }

  try {
    // Counterexample: deferring dataset.theme update to queueMicrotask must fail synchronous check.
    const deferredDataset = installDomStub((dataset) => {
      queueMicrotask(() => {
        dataset.theme = 'dark'
      })
    })
    const deferredSnap = clickThemeOptionSynchronously('dark')
    assert.throws(
      () => assert.equal(deferredSnap.theme, 'dark'),
      /AssertionError/,
      'microtask-deferred theme update must fail synchronous assertion'
    )
    assert.equal(deferredSnap.theme, 'light')
    await Promise.resolve()
    assert.equal(deferredDataset.theme, 'dark', 'deferred update should only apply after microtask flush')

    // Positive control: synchronous update inside click() passes immediately before any microtask.
    installDomStub((dataset) => {
      dataset.theme = 'dark'
    })
    const syncSnap = clickThemeOptionSynchronously('dark')
    assert.deepEqual(syncSnap, {
      option: 'dark',
      theme: 'dark',
      transitioning: false,
      vtCalls: 0
    })
  } finally {
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})
