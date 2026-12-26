import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { armExecutionSwap, finishExecutionSwap, formatError, withIsolatedOptionsSession } from './domain-rules-toggle-harness.mjs'

test('T12a harness: waits on external gate after close and SW drain before catching late Route is already handled rejection', async () => {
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

  const runPromise = withIsolatedOptionsSession(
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
          async close() {
            closeDone = true
          }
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
  assert.equal(closeDone, true, 'session.close() must have completed')
  assert.ok(swDrainCount >= 2, 'post-close SW install drain must have completed')
  assert.equal(sessionSettled, false, 'session wrapper must stay pending until in-flight route settles')

  rejectRoute(new Error('Route is already handled'))
  let caught = null
  try {
    await runPromise
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error, 'late route rejection must fail session')
  assert.ok(formatError(caught).includes('Route is already handled'), `expected Route is already handled, got: ${formatError(caught)}`)
})

test('T12a harness: preserves primary error alongside probe close and sw collect failures in AggregateError', async () => {
  let caught = null
  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {},
    async collect() { throw new Error('sw-collect-err') }
  }
  try {
    await withIsolatedOptionsSession(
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
  assert.ok(caught instanceof AggregateError, `expected AggregateError, got: ${caught}`)
  const msgs = caught.errors.map(formatError)
  assert.ok(msgs.some((m) => m.includes('probe-goto-err')), `missing probe-goto-err in ${msgs}`)
  assert.ok(msgs.some((m) => m.includes('probe-close-err')), `missing probe-close-err in ${msgs}`)
  assert.ok(msgs.some((m) => m.includes('sw-collect-err')), `missing sw-collect-err in ${msgs}`)
})

test('T12a harness: cleans up first resource when second startup fails and preserves AggregateError', async () => {
  let proxyClosed = false
  let caught = null
  try {
    await withIsolatedOptionsSession(
      async () => {},
      {
        startProxy: async () => ({
          url: 'http://127.0.0.1:0',
          async close() {
            proxyClosed = true
            throw new Error('proxy-close-err')
          }
        }),
        startProbe: async () => {
          throw new Error('probe-start-err')
        }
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

const productReaders = build({
  stdin: {
    contents: `
      export { getFreshBookmarkTree } from './src/shared/bookmarks-api.ts'
      export { getLocalStorage } from './src/shared/storage.ts'`,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent'
}).then(({ outputFiles }) => import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`))

const TREE = [{ id: '0', title: '', children: [] }]
const TAG_KEYS = ['curatorBookmarkTagIndex']
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))

/** Arms the real swap over an in-memory browser and collects every rejection nobody handled. */
async function withArmedSwap(at, run) {
  const saved = { chrome: globalThis.chrome, document: globalThis.document, window: globalThis.window }
  const unhandled = []
  const onUnhandled = (error) => { unhandled.push(error) }
  process.on('unhandledRejection', onUnhandled)
  const stored = { curatorBookmarkInboxState: { items: ['before'] }, curatorBookmarkTagIndex: { records: {} } }
  const failures = {}
  const reply = async (name, value, done) => {
    if (failures[name]) throw failures[name]
    done?.(value)
    return value
  }
  const listeners = new Set()
  const click = (isTrusted, textContent) => {
    for (const listener of listeners) listener({ isTrusted, target: { closest: () => ({ textContent }) } })
  }
  globalThis.window = globalThis
  globalThis.document = {
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    querySelector: () => ({ textContent: '正在执行…' })
  }
  globalThis.chrome = {
    runtime: {},
    bookmarks: { getTree: (done) => reply('read', TREE, done) },
    storage: { local: {
      get: (keys, done) => reply([keys].flat().includes(TAG_KEYS[0]) ? 'read' : 'other', Object.fromEntries([keys].flat().map((key) => [key, stored[key]])), done),
      set: (payload) => reply('write').then(() => { Object.assign(stored, payload) })
    } }
  }
  try {
    const page = { evaluate: async (work, argument) => work(argument) }
    const { getFreshBookmarkTree, getLocalStorage } = await productReaders
    await armExecutionSwap(page, at, ['after'])
    await run({
      click,
      failures,
      listed: () => stored.curatorBookmarkInboxState.items[0],
      page,
      viaProduct: () => (at === 'tree' ? getFreshBookmarkTree() : getLocalStorage(TAG_KEYS)),
      direct: (...done) => (at === 'tree' ? chrome.bookmarks.getTree(...done) : chrome.storage.local.get(TAG_KEYS, ...done)),
      value: at === 'tree' ? TREE : { curatorBookmarkTagIndex: { records: {} } }
    })
    await nextTurn()
    assert.deepEqual(unhandled, [], 'no rejection may be left unhandled')
  } finally {
    await nextTurn()
    process.off('unhandledRejection', onUnhandled)
    Object.assign(globalThis, saved)
  }
}

/** Settles within one event loop turn or counts as hanging. */
const outcomeOf = (call) => Promise.race([
  call.then((value) => ({ value }), (error) => ({ error })),
  nextTurn().then(() => 'pending')
])

for (const at of ['tree', 'tag index']) {
  for (const failing of ['read', 'write']) {
    test(`T04 swap (${at}): a rejected ${failing} reaches the product's own reader with its original error`, async () => {
      await withArmedSwap(at, async ({ click, failures, page, viaProduct }) => {
        failures[failing] = new Error(`${failing} failed`)
        click(true, '执行归类')
        const outcome = await outcomeOf(viaProduct())
        assert.notEqual(outcome, 'pending', 'the caller must not hang')
        assert.equal(outcome.error, failures[failing])
        await finishExecutionSwap(page)
      })
    })

    test(`T04 swap (${at}): a rejected ${failing} rejects a plain promise call and never runs a callback`, async () => {
      for (const withCallback of [false, true]) {
        await withArmedSwap(at, async ({ click, direct, failures, page }) => {
          failures[failing] = new Error(`${failing} failed`)
          click(true, '执行归类')
          let calls = 0
          assert.equal((await outcomeOf(Promise.resolve(withCallback ? direct(() => { calls += 1 }) : direct()))).error, failures[failing])
          assert.equal(calls, 0)
          await finishExecutionSwap(page)
        })
      }
    })
  }

  test(`T04 swap (${at}): a successful read answers once through the product, a callback or a promise`, async () => {
    for (const how of ['product', 'callback', 'promise']) {
      await withArmedSwap(at, async ({ click, direct, listed, page, value, viaProduct }) => {
        click(true, '执行归类')
        const answers = []
        const outcome = await outcomeOf(Promise.resolve(how === 'product' ? viaProduct() : how === 'callback' ? direct((answer) => answers.push(answer)) : direct()))
        if (how !== 'callback') assert.deepEqual(outcome, { value }, how)
        await nextTurn()
        assert.deepEqual(answers, how === 'callback' ? [value] : [])
        assert.equal(listed(), 'after')
        await finishExecutionSwap(page)
      })
    }
  })

  test(`T04 swap (${at}): reads outside the clicked run pass through, errors included`, async () => {
    await withArmedSwap(at, async ({ click, failures, listed, page, value, viaProduct }) => {
      click(false, '执行归类')
      click(true, '预览匹配')
      assert.deepEqual(await outcomeOf(viaProduct()), { value })
      failures.read = new Error('background read failed')
      assert.equal((await outcomeOf(viaProduct())).error, failures.read)
      delete failures.read
      assert.equal(listed(), 'before')

      click(true, '执行归类')
      if (at === 'tag index') await chrome.storage.local.get('curatorBookmarkInboxState')
      assert.equal(listed(), 'before', 'another key must not trigger the swap')
      assert.deepEqual(await outcomeOf(viaProduct()), { value })
      assert.equal(listed(), 'after')
      failures.write = new Error('must not be written twice')
      assert.deepEqual(await outcomeOf(viaProduct()), { value })
      await finishExecutionSwap(page)
    })
  })
}
