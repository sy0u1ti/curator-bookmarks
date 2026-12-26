import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import {
  holdMenuExit,
  auditNetLogFile,
  runDomainRulesAuditLifecycle,
  withIsolatedTempDir
} from './domain-rules-semantics-harness.mjs'

function createFakeAuditContext(workers = []) {
  const ctx = new EventEmitter()
  ctx.pages = () => []
  ctx.serviceWorkers = () => workers
  ctx.browser = () => ({
    newBrowserCDPSession: async () => {
      const cdp = new EventEmitter()
      cdp.send = async (method) => (method === 'Target.getTargets' ? { targetInfos: [] } : {})
      cdp.detach = async () => {}
      return cdp
    }
  })
  return ctx
}

test('auditNetLogFile validates empty, missing, corrupt, empty-events, missing-probe, dirty, and valid NetLog files', async () => {
  await withIsolatedTempDir('t12b-netlog-audit', async (tmpDir) => {
    const probeUrl = 'http://127.0.0.1:45681/fixture/probe'
    const badJsonPath = path.join(tmpDir, 'bad.json')
    const emptyEventsPath = path.join(tmpDir, 'empty.json')
    const missingProbePath = path.join(tmpDir, 'missing-probe.json')
    const validPath = path.join(tmpDir, 'valid.json')
    const dirtyPath = path.join(tmpDir, 'dirty.json')

    await writeFile(badJsonPath, '{not-json', 'utf8')
    await writeFile(emptyEventsPath, JSON.stringify({ constants: { logEventTypes: {} }, events: [] }), 'utf8')
    await writeFile(
      missingProbePath,
      JSON.stringify({
        constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
        events: [{ source: { id: 1 }, type: 10, phase: 1, params: { url: 'http://127.0.0.1:45681/other' } }]
      }),
      'utf8'
    )
    await writeFile(
      validPath,
      JSON.stringify({
        constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
        events: [
          { source: { id: 1 }, type: 10, phase: 1, params: { url: probeUrl } },
          { source: { id: 2 }, type: 10, phase: 1, params: { url: 'chrome-extension://abc/options.html' } }
        ]
      }),
      'utf8'
    )
    await writeFile(
      dirtyPath,
      JSON.stringify({
        constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
        events: [
          { source: { id: 1 }, type: 10, phase: 1, params: { url: probeUrl } },
          { source: { id: 2 }, type: 10, phase: 1, params: { url: 'https://telemetry.example.com/ping' } }
        ]
      }),
      'utf8'
    )

    for (const [label, file, pattern] of [
      ['empty-path', '', /requires a non-empty netLogPath/],
      ['missing-file', path.join(tmpDir, 'absent.json'), /netlog missing/],
      ['invalid-json', badJsonPath, /Failed to parse Chromium netlog/],
      ['empty-events', emptyEventsPath, /no recorded events/],
      ['missing-probe', missingProbePath, /expected local fixture request/]
    ]) {
      const runtimeErrors = []
      await auditNetLogFile({
        netLogPath: file,
        browserEngine: 'ego-lite',
        expectedLocalUrl: probeUrl,
        recordOutboundRequest: () => {},
        recordRuntimeError: (msg) => runtimeErrors.push(msg)
      })
      assert.equal(runtimeErrors.length, 1, `${label}: expected 1 error`)
      assert.match(runtimeErrors[0], pattern)
    }

    const validErrors = []
    const validOutbound = []
    await auditNetLogFile({
      netLogPath: validPath,
      browserEngine: 'ego-lite',
      expectedLocalUrl: probeUrl,
      recordOutboundRequest: (url) => validOutbound.push(url),
      recordRuntimeError: (msg) => validErrors.push(msg)
    })
    assert.deepEqual(validErrors, [])
    assert.deepEqual(validOutbound, [])

    const dirtyErrors = []
    const dirtyOutbound = []
    await auditNetLogFile({
      netLogPath: dirtyPath,
      browserEngine: 'ego-lite',
      expectedLocalUrl: probeUrl,
      recordOutboundRequest: (url) => dirtyOutbound.push(url),
      recordRuntimeError: (msg) => dirtyErrors.push(msg)
    })
    assert.deepEqual(dirtyErrors, [])
    assert.deepEqual(dirtyOutbound, ['https://telemetry.example.com/ping'])
  })
})

test('withIsolatedTempDir preserves falsy primary errors, cleanup errors, and cleanup-only failures', async () => {
  await assert.rejects(
    withIsolatedTempDir(
      't12b-falsy',
      async () => {
        throw 0
      },
      {
        createDir: async () => '/virtual/dir-1',
        cleanupDir: async () => {}
      }
    ),
    (err) => err === 0
  )

  await assert.rejects(
    withIsolatedTempDir(
      't12b-falsy-agg',
      async () => {
        throw ''
      },
      {
        createDir: async () => '/virtual/dir-2',
        cleanupDir: async () => {
          throw new Error('TMP_CLEANUP_ERR')
        }
      }
    ),
    (err) => err instanceof AggregateError && err.errors[0] === '' && err.errors[1].message === 'TMP_CLEANUP_ERR'
  )

  await assert.rejects(
    withIsolatedTempDir(
      't12b-cleanup-only',
      async () => 'ok',
      {
        createDir: async () => '/virtual/dir-3',
        cleanupDir: async () => {
          throw new Error('CLEANUP_ONLY_ERR')
        }
      }
    ),
    /CLEANUP_ONLY_ERR/
  )
})

test('runDomainRulesAuditLifecycle preserves falsy errors, failure-path probe audit, exact 4-case matrix, and full concurrent aggregation', async () => {
  const probeUrl = 'http://127.0.0.1:45682/fixture/probe'

  // 1. Falsy primary error (0) + session.close error + strict pre-close collect / post-close drain order.
  const order = []
  await assert.rejects(
    runDomainRulesAuditLifecycle({
      startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => order.push('proxy.close') }),
      startFixture: async () => ({
        url: probeUrl,
        wasPageServed: () => true,
        close: async () => order.push('fixture.close')
      }),
      createSwMonitor: () => ({
        attachWorker: () => {},
        attachBrowserCdp: async () => {},
        collect: async () => order.push('sw.collect'),
        waitForPendingInstalls: async () => order.push('sw.waitForPendingInstalls')
      }),
      launchSession: async () => ({
        context: createFakeAuditContext(),
        close: async () => {
          order.push('session.close')
          throw new Error('session-close-boom')
        }
      }),
      runScenario: async () => {
        throw 0
      }
    }),
    (err) => err instanceof AggregateError && err.errors[0] === 0 && err.errors[1].message === 'session-close-boom'
  )
  assert.deepEqual(order, ['sw.collect', 'session.close', 'sw.waitForPendingInstalls', 'proxy.close', 'fixture.close'])

  // 2. Failure path (PROBE_NAV_FAILURE): unconditionally checks wasPageServed() & passes exact fixture.url, asserting all 3 errors!
  let navFailWasPageServedCalls = 0
  let navFailAuditExpectedUrl = null
  await assert.rejects(
    runDomainRulesAuditLifecycle({
      startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => {} }),
      startFixture: async () => ({
        url: 'http://127.0.0.1:50001/probe',
        wasPageServed: () => {
          navFailWasPageServedCalls += 1
          return false
        },
        close: async () => {}
      }),
      createSwMonitor: () => ({
        attachWorker: () => {},
        attachBrowserCdp: async () => {},
        collect: async () => {},
        waitForPendingInstalls: async () => {}
      }),
      auditNetLog: async ({ expectedLocalUrl, recordRuntimeError }) => {
        navFailAuditExpectedUrl = expectedLocalUrl
        recordRuntimeError('netlog missing probe')
      },
      launchSession: async ({ onBeforeCleanup }) => ({
        context: createFakeAuditContext(),
        close: async () => {
          await onBeforeCleanup({ netLogPath: '/virtual/netlog.json', browser: { engine: 'ego-lite' } })
        }
      }),
      runScenario: async () => {
        throw new Error('PROBE_NAV_FAILURE')
      }
    }),
    (err) => {
      assert.ok(err instanceof AggregateError)
      const messages = err.errors.map((item) => item?.message ?? String(item)).join(' | ')
      assert.match(messages, /PROBE_NAV_FAILURE/)
      assert.match(messages, /Local fixture probe was not served/)
      assert.match(messages, /netlog missing probe/)
      return true
    }
  )
  assert.equal(navFailWasPageServedCalls, 1)
  assert.equal(navFailAuditExpectedUrl, 'http://127.0.0.1:50001/probe')

  // 3. Throwing wasPageServed() is captured independently and auditNetLog still runs with exact fixture.url.
  let throwingServedAuditUrl = null
  await assert.rejects(
    runDomainRulesAuditLifecycle({
      startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => {} }),
      startFixture: async () => ({
        url: 'http://127.0.0.1:50002/probe',
        wasPageServed: () => {
          throw new Error('probe-check-exploded')
        },
        close: async () => {}
      }),
      createSwMonitor: () => ({
        attachWorker: () => {},
        attachBrowserCdp: async () => {},
        collect: async () => {},
        waitForPendingInstalls: async () => {}
      }),
      auditNetLog: async ({ expectedLocalUrl }) => {
        throwingServedAuditUrl = expectedLocalUrl
      },
      launchSession: async ({ onBeforeCleanup }) => ({
        context: createFakeAuditContext(),
        close: async () => {
          await onBeforeCleanup({ netLogPath: '/virtual/netlog.json', browser: { engine: 'ego-lite' } })
        }
      }),
      runScenario: async () => {}
    }),
    (err) => err instanceof Error && err.message.includes('probe-check-exploded')
  )
  assert.equal(throwingServedAuditUrl, 'http://127.0.0.1:50002/probe')

  // 4. Independent wasPageServed + exact NetLog URL 4-case matrix with per-clause single-error exclusivity.
  await withIsolatedTempDir('t12b-probe-matrix', async (tmpDir) => {
    const otherLocalNetLog = path.join(tmpDir, 'other-local.json')
    const exactProbeNetLog = path.join(tmpDir, 'exact-probe.json')
    const writeNetLog = (file, url) =>
      writeFile(
        file,
        JSON.stringify({
          constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
          events: [{ source: { id: 1 }, type: 10, phase: 1, params: { url } }]
        }),
        'utf8'
      )
    await writeNetLog(otherLocalNetLog, 'http://127.0.0.1:45682/other')
    await writeNetLog(exactProbeNetLog, probeUrl)

    const runProbeCase = ({ served, netLogPath }) =>
      runDomainRulesAuditLifecycle({
        startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => {} }),
        startFixture: async () => ({ url: probeUrl, wasPageServed: () => served, close: async () => {} }),
        launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
          const ctx = createFakeAuditContext()
          await onContextCreated(ctx)
          return {
            context: ctx,
            extensionId: 'fake-ext',
            close: async () => onBeforeCleanup({ netLogPath, browser: { engine: 'ego-lite' } })
          }
        },
        runScenario: async () => {}
      })

    await assert.rejects(runProbeCase({ served: true, netLogPath: otherLocalNetLog }), (err) => {
      assert.match(err.message, /expected local fixture request/)
      assert.doesNotMatch(err.message, /Local fixture probe was not served/)
      return true
    })
    await assert.rejects(runProbeCase({ served: false, netLogPath: exactProbeNetLog }), (err) => {
      assert.match(err.message, /Local fixture probe was not served/)
      assert.doesNotMatch(err.message, /expected local fixture request/)
      return true
    })
    await assert.rejects(runProbeCase({ served: false, netLogPath: otherLocalNetLog }), (err) => {
      assert.match(err.message, /Local fixture probe was not served/)
      assert.match(err.message, /expected local fixture request/)
      return true
    })
    const okOutcome = await runProbeCase({ served: true, netLogPath: exactProbeNetLog })
    assert.deepEqual(okOutcome.runtimeErrors, [])
  })

  // 5. Full concurrent aggregation: main + pre-close SW collect + close + post-close SW drain + fixture + proxy + NetLog leak.
  let resolveSlowSwInstall
  let drainedAfterClose = false
  let closeFinished = false
  let workerEvalCalls = 0
  const existingWorker = new EventEmitter()
  existingWorker.url = () => 'chrome-extension://fake-ext/sw.js'
  existingWorker.evaluate = async () =>
    ++workerEvalCalls === 1 ? undefined : { installed: true, errors: [{ seq: 1, detail: 'PRE_CLOSE_SW_ERR' }] }
  const fakeContext = createFakeAuditContext([existingWorker])

  await assert.rejects(
    runDomainRulesAuditLifecycle({
      startProxy: async ({ onBlocked, onError }) => ({
        url: 'http://127.0.0.1:1',
        close: async () => {
          onBlocked({ method: 'GET', url: 'https://blocked.example/t12b' })
          onError(new Error('PROXY_SOCKET_ERR'))
        }
      }),
      startFixture: async () => ({
        url: probeUrl,
        wasPageServed: () => true,
        close: async () => {
          throw new Error('FIXTURE_CLOSE_ERR')
        }
      }),
      launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
        await onContextCreated(fakeContext)
        return {
          context: fakeContext,
          extensionId: 'fake-ext',
          close: async () => {
            const lateWorker = new EventEmitter()
            lateWorker.url = () => 'chrome-extension://fake-ext/late-sw.js'
            lateWorker.evaluate = () =>
              new Promise((_, reject) => {
                resolveSlowSwInstall = () => {
                  drainedAfterClose = closeFinished
                  reject(new Error('POST_CLOSE_SW_DRAIN_ERR'))
                }
              })
            fakeContext.emit('serviceworker', lateWorker)
            await onBeforeCleanup({ netLogPath: '/fake/netlog.json', browser: { engine: 'ego-lite' } })
            closeFinished = true
            setImmediate(() => resolveSlowSwInstall?.())
          }
        }
      },
      auditNetLog: async ({ recordOutboundRequest }) => {
        recordOutboundRequest('https://leaked.example/netlog')
      },
      runScenario: async () => {
        throw new Error('MAIN_SCENARIO_ERR')
      }
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      const messages = error.errors.map((err) => err.message).join(' | ')
      assert.match(messages, /MAIN_SCENARIO_ERR/)
      assert.match(messages, /PRE_CLOSE_SW_ERR/)
      assert.match(messages, /POST_CLOSE_SW_DRAIN_ERR/)
      assert.match(messages, /FIXTURE_CLOSE_ERR/)
      assert.match(messages, /PROXY_SOCKET_ERR/)
      assert.match(messages, /https:\/\/blocked\.example\/t12b/)
      assert.match(messages, /https:\/\/leaked\.example\/netlog/)
      return true
    }
  )
  assert.equal(drainedAfterClose, true)
})

function fakeMenuPage(t, popup) {
  const frames = new Map()
  const timers = new Map()
  let nextId = 0
  const fakes = {
    window: {},
    requestAnimationFrame: (run) => { frames.set(++nextId, run); return nextId },
    cancelAnimationFrame: (id) => { frames.delete(id) },
    setTimeout: (run, ms) => { timers.set(++nextId, { run, ms }); return nextId },
    clearTimeout: (id) => { timers.delete(id) }
  }
  const start = (limitMs) => {
    const originals = Object.keys(fakes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    for (const [key, value] of Object.entries(fakes)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    t.after(() => {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    })
    holdMenuExit(popup, limitMs)
  }
  const runFrame = () => {
    const due = [...frames.values()]
    frames.clear()
    due.forEach((run) => run())
  }
  const expire = () => {
    const due = [...timers.values()]
    timers.clear()
    due.forEach(({ run }) => run())
  }
  const outcome = () => Promise.race([
    fakes.window.__menuExit.then((exits) => ({ exits }), (error) => ({ error })),
    new Promise((resolve) => setImmediate(() => resolve({ pending: true })))
  ])
  return { frames, timers, start, runFrame, expire, outcome }
}

function fakePopup({ connected = true, ending = false, animations = [] } = {}) {
  return { isConnected: connected, ending, animations, hasAttribute() { return this.ending }, getAnimations() { return this.animations } }
}

test('holdMenuExit gives up within its limit when the menu never starts or never animates its exit', async (t) => {
  for (const ending of [false, true]) {
    await t.test(ending ? 'marked as ending without an animation' : 'still open', async (t) => {
      const page = fakeMenuPage(t, fakePopup({ ending }))
      page.start(30_000)
      for (let i = 0; i < 100; i += 1) page.runFrame()
      assert.deepEqual(await page.outcome(), { pending: true }, 'The limit must not cut a slow exit short')
      page.expire()
      const { error } = await page.outcome()
      assert.match(error?.message ?? 'still pending', /did not start an animated exit within 30000ms/)
      assert.equal(page.frames.size, 0, 'No further frame may be queued after giving up')
      page.runFrame()
      assert.equal(page.frames.size, 0)
    })
  }
})

test('holdMenuExit pauses a late exit, reports a menu that is already gone, and leaves no timer behind', async (t) => {
  const calls = []
  const popup = fakePopup({ animations: [{ pause: () => calls.push('pause') }] })
  const page = fakeMenuPage(t, popup)
  page.start(30_000)
  page.runFrame()
  assert.deepEqual(calls, [], 'An open menu may be animating its entrance')
  popup.ending = true
  page.runFrame()
  assert.deepEqual((await page.outcome()).exits, popup.animations)
  assert.deepEqual([calls, page.frames.size, page.timers.size], [['pause'], 0, 0])

  popup.isConnected = false
  holdMenuExit(popup, 30_000)
  assert.deepEqual(await page.outcome(), { exits: [] })
  assert.deepEqual([page.frames.size, page.timers.size], [0, 0])
})
