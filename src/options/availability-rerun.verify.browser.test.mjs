import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
  createDeferred,
  createFakeAuditContext,
  formatError,
  installAvailabilityTestHarness,
  runAvailabilityRerunAuditLifecycle,
  withIsolatedTempDir,
  writeFakeNetLog
} from './availability-rerun-harness.mjs'

const COPY = Object.freeze({
  purposeTitle: '站点访问权限说明',
  purposeScoped2: '开始检测时，将仅针对当前范围内 2 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。',
  purposeScoped3: '开始检测时，将仅针对当前范围内 3 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。',
  purposeScoped4: '开始检测时，将仅针对当前范围内 4 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。',
  statusGrantedAll: '当前已授权所有 HTTP/HTTPS 站点，可直接执行完整的多层失效检测。',
  statusGranted2: '当前已授权 2 个站点，已覆盖本次检测范围，可直接开始检测。',
  statusGranted3: '当前已授权 3 个站点，已覆盖本次检测范围，可直接开始检测。',
  statusPartial0of3: '当前已授权 0 / 3 个站点；点击开始检测时将为其余 3 个站点请求授权。',
  statusPartial1of3: '当前已授权 1 / 3 个站点；点击开始检测时将为其余 2 个站点请求授权。',
  statusPartial1of2: '当前已授权 1 / 2 个站点；点击开始检测时将为其余 1 个站点请求授权。',
  statusPartial2of4: '当前已授权 2 / 4 个站点；点击开始检测时将为其余 2 个站点请求授权。',
  statusPartial3of4: '当前已授权 3 / 4 个站点；点击开始检测时将为其余 1 个站点请求授权。',
  revokeGuide: '如需撤回站点权限，请打开浏览器「扩展程序」管理页（chrome://extensions）→ 找到 Curator → 点击「详细信息」→ 在「网站访问权限」中随时修改或移除授权。',
  revokeTrigger: '如何撤回权限',
  deniedNotice: '未授予站点访问权限，已取消本次检测，未修改任何书签。如需检测，可重新点击开始并在浏览器弹窗中允许授权。',
  preparingLabel: '正在准备本轮检测…',
  preparingDetail: '正在整理检测范围、核对忽略规则并初始化本轮检测队列，请稍候…'
})

const PERM_CARD = '[data-availability-permission-card="true"]'
const PERM_BADGE = '[data-availability-permission-badge="true"]'
const PERM_PURPOSE = '[data-availability-permission-purpose="true"]'
const PERM_STATUS_LIVE = '[data-availability-permission-status="true"] .curator-status-message-live'
const REVOKE_TRIGGER = '[data-availability-revoke-trigger="true"]'
const REVOKE_HOST = '#availability-permission-revoke-guide'
const REVOKE_PANEL = `${REVOKE_HOST} .t-acc-panel`
const DECISION_PANEL = '[aria-label="可用性检测决策概览"]'
const PROGRESS_BAR = '[role="progressbar"][aria-label="可用性检测进度"]'
const PROGRESS_FILL = `${PROGRESS_BAR} .sheen-progress-bar`
const FILTER_TOOLBAR = '[role="toolbar"][aria-label="筛选可用性检测结果"]'

test('withIsolatedTempDir preserves falsy throw 0 alone and aggregates with cleanup errors', async () => {
  await assert.rejects(
    withIsolatedTempDir('availability-falsy-solo', async () => { throw 0 }, {
      createDir: async () => '/fake-dir',
      cleanupDir: async () => {}
    }),
    (error) => {
      assert.strictEqual(error, 0)
      return true
    }
  )

  let caught = null
  try {
    await withIsolatedTempDir('availability-falsy-cleanup', async () => { throw 0 }, {
      createDir: async () => '/fake-dir',
      cleanupDir: async () => { throw new Error('cleanup-boom') }
    })
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof AggregateError)
  assert.strictEqual(caught.errors[0], 0)
  assert.match(formatError(caught.errors[1]), /cleanup-boom/)
})

test('audit lifecycle independently verifies fixture probe and exact NetLog URL on both success and failing paths', async () => {
  await withIsolatedTempDir('availability-probe-matrix', async (tmpDir) => {
    const probeUrl = 'http://127.0.0.1:43210/fixture/probe'
    const otherNetLog = path.join(tmpDir, 'other-local.json')
    const exactNetLog = path.join(tmpDir, 'exact-probe.json')
    const violationNetLog = path.join(tmpDir, 'violation.json')
    await writeFakeNetLog(otherNetLog, 'http://127.0.0.1:43210/other')
    await writeFakeNetLog(exactNetLog, probeUrl)
    await writeFakeNetLog(violationNetLog, [probeUrl, 'https://leak.example.com/pixel'])

    const runCase = ({ served, netLogPath, scenarioError, hasScenarioError = false, onSessionClose }) => {
      const { options } = createFakeAuditContext({ fixtureUrl: probeUrl, netLogPath, wasPageServed: served, onSessionClose })
      return runAvailabilityRerunAuditLifecycle({
        ...options,
        runScenario: async ({ openManagedPage }) => {
          await openManagedPage('probe')
          await openManagedPage('app')
          if (hasScenarioError) throw scenarioError
        }
      })
    }

    await assert.rejects(runCase({ served: true, netLogPath: otherNetLog }), /expected local fixture request .* was not observed/)
    await assert.rejects(runCase({ served: false, netLogPath: exactNetLog }), /Local fixture probe was not served/)
    await assert.rejects(runCase({ served: false, netLogPath: otherNetLog }), (error) => {
      assert.match(formatError(error), /Local fixture probe was not served/)
      assert.match(formatError(error), /expected local fixture request .* was not observed/)
      return true
    })
    await runCase({ served: true, netLogPath: exactNetLog })

    const expectAggregate = async (promise, checks) => {
      let caught = null
      try {
        await promise
      } catch (error) {
        caught = error
      }
      assert.ok(caught instanceof AggregateError, `expected AggregateError, got ${formatError(caught)}`)
      checks(caught)
    }

    await expectAggregate(
      runCase({ served: true, netLogPath: violationNetLog, hasScenarioError: true, scenarioError: new Error('PRIMARY') }),
      (agg) => {
        const msgs = agg.errors.map(formatError)
        assert.ok(msgs.some((m) => m.includes('PRIMARY')))
        assert.ok(msgs.some((m) => m.includes('https://leak.example.com/pixel')))
      }
    )
    await expectAggregate(
      runCase({ served: false, netLogPath: exactNetLog, hasScenarioError: true, scenarioError: new Error('PRIMARY') }),
      (agg) => {
        const msgs = agg.errors.map(formatError)
        assert.ok(msgs.some((m) => m.includes('PRIMARY')))
        assert.ok(msgs.some((m) => m.includes('Local fixture probe was not served')))
      }
    )
    await expectAggregate(
      runCase({ served: true, netLogPath: otherNetLog, hasScenarioError: true, scenarioError: new Error('PRIMARY') }),
      (agg) => {
        const msgs = agg.errors.map(formatError)
        assert.ok(msgs.some((m) => m.includes('PRIMARY')))
        assert.ok(msgs.some((m) => /expected local fixture request .* was not observed/.test(m)))
      }
    )
    await assert.rejects(
      runCase({ served: true, netLogPath: exactNetLog, hasScenarioError: true, scenarioError: 0 }),
      (error) => (assert.strictEqual(error, 0), true)
    )
    await expectAggregate(
      runCase({
        served: false,
        netLogPath: violationNetLog,
        hasScenarioError: true,
        scenarioError: 0,
        onSessionClose: async () => { throw new Error('close-boom') }
      }),
      (agg) => {
        assert.strictEqual(agg.errors[0], 0)
        const msgs = agg.errors.map(formatError)
        assert.ok(msgs.some((m) => m.includes('close-boom')))
        assert.ok(msgs.some((m) => m.includes('Local fixture probe was not served')))
        assert.ok(msgs.some((m) => m.includes('https://leak.example.com/pixel')))
      }
    )
  })
})

test('audit lifecycle aggregates primary error with probePage, appPage, and session cleanup errors into AggregateError', async () => {
  await withIsolatedTempDir('availability-dual-close', async (tmpDir) => {
    const probeUrl = 'http://127.0.0.1:43210/fixture/probe'
    const netLogPath = path.join(tmpDir, 'netlog.json')
    await writeFakeNetLog(netLogPath, probeUrl)
    const { events, options } = createFakeAuditContext({
      fixtureUrl: probeUrl,
      netLogPath,
      wasPageServed: true,
      onProbeClose: async () => { throw new Error('probe-page-close-failed') },
      onAppClose: async () => { throw new Error('app-page-close-failed') },
      onSessionClose: async () => { throw new Error('session-close-failed') }
    })
    let caught = null
    try {
      await runAvailabilityRerunAuditLifecycle({
        ...options,
        createSwMonitor: () => ({
          attachWorker: () => {},
          attachBrowserCdp: async () => {},
          collect: async () => { events.push('swMonitor.collect') },
          waitForPendingInstalls: async () => { events.push('swMonitor.waitForPendingInstalls') }
        }),
        runScenario: async ({ openManagedPage }) => {
          await openManagedPage('probe')
          await openManagedPage('app')
          throw new Error('scenario-boom')
        }
      })
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof AggregateError)
    const messages = caught.errors.map(formatError)
    for (const expected of ['scenario-boom', 'probe-page-close-failed', 'app-page-close-failed', 'session-close-failed']) {
      assert.ok(messages.some((m) => m.includes(expected)), `missing ${expected}`)
    }
    assert.deepEqual(events, [
      'close-probe-page',
      'close-app-page',
      'swMonitor.collect',
      'session.close',
      'swMonitor.waitForPendingInstalls'
    ])
  })
})

test('audit lifecycle collects SW errors before close and releases late pending install via explicit deferred gate after close', async () => {
  await withIsolatedTempDir('availability-sw-order', async (tmpDir) => {
    const probeUrl = 'http://127.0.0.1:43210/fixture/probe'
    const netLogPath = path.join(tmpDir, 'netlog.json')
    await writeFakeNetLog(netLogPath, probeUrl)
    const order = []
    const drainEntered = createDeferred()
    const releaseLateInstall = createDeferred()
    const { options } = createFakeAuditContext({
      fixtureUrl: probeUrl,
      netLogPath,
      wasPageServed: true,
      onSessionClose: async () => { order.push('session.close') }
    })
    const lifecyclePromise = runAvailabilityRerunAuditLifecycle({
      ...options,
      createSwMonitor: (runtimeErrors) => ({
        attachWorker: () => {},
        attachBrowserCdp: async () => {},
        collect: async () => {
          order.push('swMonitor.collect')
          runtimeErrors.push('sw-pre-close-error')
        },
        waitForPendingInstalls: async () => {
          order.push('swMonitor.drain-entered')
          drainEntered.resolve()
          await releaseLateInstall.promise
          order.push('swMonitor.late-install-captured')
          runtimeErrors.push('sw-late-install-error')
        }
      }),
      runScenario: async ({ openManagedPage }) => {
        await openManagedPage('probe')
        await openManagedPage('app')
      }
    })
    await drainEntered.promise
    assert.deepEqual(order, ['swMonitor.collect', 'session.close', 'swMonitor.drain-entered'])
    releaseLateInstall.resolve()
    await assert.rejects(lifecyclePromise, (error) => {
      const msg = formatError(error)
      assert.match(msg, /sw-pre-close-error/)
      assert.match(msg, /sw-late-install-error/)
      return true
    })
    assert.deepEqual(order, [
      'swMonitor.collect',
      'session.close',
      'swMonitor.drain-entered',
      'swMonitor.late-install-captured'
    ])
  })
})

test('E2E isolated Ego Lite browser: permission fallback stability, redirect sync, pointer-driven transition inert, visual zero-roll, filter/selection lock, and full R1 rerun contracts', async () => {
  await runAvailabilityRerunAuditLifecycle({
    runScenario: async ({ session, fixture, openManagedPage }) => {
      const probePage = await openManagedPage('probe')
      await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
      assert.equal(fixture.wasPageServed(), true, 'local fixture probe page must be served')
      await probePage.close()

      const page = await openManagedPage('app')
      await page.setViewportSize({ width: 1440, height: 1000 })
      const seedUrl = `chrome-extension://${session.extensionId}/src/options/options.html?seed=1`
      await page.goto(seedUrl, { waitUntil: 'domcontentloaded' })
      const seeded = await page.evaluate(async () => {
        await chrome.storage.local.set({
          curatorBookmarkAvailabilitySettings: { concurrency: 2, navigationTimeoutMs: 5000 },
          curatorBookmarkContentSnapshotSettings: { enabled: false, autoCaptureOnBookmarkCreate: false },
          curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
          curatorBookmarkInboxSettings: { autoAnalyzeEnabled: false }
        })
        const tree = await chrome.bookmarks.getTree()
        for (const rootFolder of tree[0]?.children || []) {
          for (const child of rootFolder.children || []) await chrome.bookmarks.removeTree(child.id)
        }
        const folderA = await chrome.bookmarks.create({ parentId: '1', title: '检测子目录A' })
        const folderB = await chrome.bookmarks.create({ parentId: '1', title: '检测子目录B' })
        await chrome.bookmarks.create({ parentId: folderA.id, title: 'Alpha 文章', url: 'https://alpha.example.net/article' })
        await chrome.bookmarks.create({ parentId: folderA.id, title: 'Beta 指南', url: 'https://beta.example.net/guide' })
        await chrome.bookmarks.create({ parentId: folderB.id, title: 'Gamma 缺失页', url: 'https://gamma.example.net/missing' })
        const afterTree = await chrome.bookmarks.getTree()
        return afterTree[0]?.children?.[0]?.children?.length || 0
      })
      assert.equal(seeded, 2)

      await installAvailabilityTestHarness(page)
      const optionsUrl = `chrome-extension://${session.extensionId}/src/options/options.html#availability`
      await page.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('#options-root[data-options-hydrated="true"]', { timeout: 15000 })
      await page.waitForSelector(PERM_CARD, { state: 'visible', timeout: 15000 })

      const waitText = (selector, expected) =>
        page.waitForFunction(
          ({ sel, text }) => document.querySelector(sel)?.textContent?.trim() === text,
          { sel: selector, text: expected },
          { timeout: 10000 }
        )
      const selectScope = async (label) => {
        await page.locator('button[data-scope-picker-trigger="availability"]').click()
        await page.locator('#scope-folder-results').getByText(label, { exact: false }).first().click()
        // The closing picker hands focus back to its opener; later focus checks must start after that.
        await page.waitForFunction(
          () => document.activeElement?.getAttribute('data-scope-picker-trigger') === 'availability',
          null,
          { timeout: 10000 }
        )
      }
      const waitStatusText = (expected) => waitText(PERM_STATUS_LIVE, expected)
      const waitFullProgressBar = async () => {
        await page.waitForFunction(
          ({ barSel, fillSel }) => {
            const trackWidth = document.querySelector(barSel)?.getBoundingClientRect().width || 0
            const fillWidth = document.querySelector(fillSel)?.getBoundingClientRect().width || 0
            return trackWidth > 100 && fillWidth >= trackWidth * 0.95
          },
          { barSel: PROGRESS_BAR, fillSel: PROGRESS_FILL },
          { timeout: 5000 }
        )
        const fullBarWidth = await page.locator(PROGRESS_FILL).evaluate((el) => el.getBoundingClientRect().width)
        assert.ok(fullBarWidth > 100, `progress bar must be visibly full before rerun, got ${fullBarWidth}px`)
      }
      const waitCollapsedGuide = () =>
        page.waitForFunction(
          ({ trigSel, hostSel, panelSel }) => {
            const host = document.querySelector(hostSel)
            const panel = document.querySelector(panelSel)
            return (
              document.querySelector(trigSel)?.getAttribute('aria-expanded') === 'false' &&
              document.querySelectorAll(hostSel).length === 1 &&
              Boolean(host) &&
              host.getBoundingClientRect().height < 1 &&
              (!panel || panel.hasAttribute('inert'))
            )
          },
          { trigSel: REVOKE_TRIGGER, hostSel: REVOKE_HOST, panelSel: REVOKE_PANEL },
          { timeout: 5000 }
        )
      const sampleOverview = () =>
        page.evaluate(({ barSel, fillSel, panelSel, filterSel }) => {
          const panel = document.querySelector(panelSel)
          const bar = document.querySelector(barSel)
          const fill = document.querySelector(fillSel)
          const rollCells = [
            ...(panel?.querySelectorAll('dl dd .t-roll-cell') || []),
            ...document.querySelectorAll(`${filterSel} button .t-roll-cell`)
          ]
          const rollCurrents = [
            ...(panel?.querySelectorAll('dl dd .t-roll-current') || []),
            ...document.querySelectorAll(`${filterSel} button .t-roll-current`)
          ]
          return {
            ariaValueNow: bar?.getAttribute('aria-valuenow') || '',
            fillWidth: fill ? fill.getBoundingClientRect().width : -1,
            ariaBusy: panel?.getAttribute('aria-busy') || '',
            panelText: panel?.innerText || '',
            metrics: [...(panel?.querySelectorAll('dl dd') || [])].map((el) => el.textContent?.trim() || ''),
            filters: [...document.querySelectorAll(`${filterSel} button`)].map((btn) => btn.textContent?.trim() || ''),
            filterDisabledAll: [...document.querySelectorAll(`${filterSel} button`)].every((btn) => btn.disabled),
            ghostRollCells: rollCells.filter((cell) => cell.hasAttribute('data-prev') || cell.hasAttribute('data-roll')).length,
            rollCurrentStates: rollCurrents.map((el) => ({
              text: el.textContent?.trim() || '',
              opacity: getComputedStyle(el).opacity
            })),
            pendingPermission: window.__t11aHarness.hasPendingRequest()
          }
        }, { barSel: PROGRESS_BAR, fillSel: PROGRESS_FILL, panelSel: DECISION_PANEL, filterSel: FILTER_TOOLBAR })

      // 1. Initial 3 explicit sites show scoped 3-site purpose copy and 0 / 3 status.
      assert.equal(await page.locator(`${PERM_CARD} strong`).first().innerText(), COPY.purposeTitle)
      await waitText(PERM_PURPOSE, COPY.purposeScoped3)
      await waitStatusText(COPY.statusPartial0of3)
      assert.equal((await page.locator(PERM_BADGE).innerText()).trim(), '待授权')

      // 2a. With a working getAll, the very first onAdded event alone must move 0 / 3 to 1 / 3 before any scope switch.
      await page.evaluate(() => window.__t11aHarness.setGrantedOrigins(['https://alpha.example.net/*'], 'added'))
      await waitStatusText(COPY.statusPartial1of3)

      // 2b. Blocker #1 live E2E: in 2-site Folder A, inject getAll failure + contains(alpha)=true, contains(beta)=false -> persists 1 / 2 across rerenders.
      await page.evaluate(() => {
        window.__t11aHarness.setGetAllError('simulated-getAll-failure')
        window.__t11aHarness.setGrantedOrigins(['https://alpha.example.net/*'], 'added')
      })
      await selectScope('检测子目录A')
      await waitText(PERM_PURPOSE, COPY.purposeScoped2)
      await waitStatusText(COPY.statusPartial1of2)
      const settingsTrigger = page.getByRole('button', { name: '检测设置', exact: true })
      await settingsTrigger.click()
      await page.locator('#availability-concurrency-input').waitFor({ state: 'visible', timeout: 5000 })
      await page.keyboard.press('Escape')
      await page.locator('#availability-concurrency-input').waitFor({ state: 'hidden', timeout: 5000 })
      const statusAfterTwoFrames = () => page.evaluate(
        (sel) =>
          new Promise((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(document.querySelector(sel)?.textContent?.trim() || ''))
            )
          ),
        PERM_STATUS_LIVE
      )
      const persistedFallbackStatus = await statusAfterTwoFrames()
      assert.equal(persistedFallbackStatus, COPY.statusPartial1of2, 'getAll fallback 1 / 2 must persist across renderAvailabilitySection and frames')
      await page.evaluate(() => window.__t11aHarness.setGetAllError(''))

      // 3. Grant remaining Folder A site -> 2 covered; wildcard grant on all -> granted-all; live onRemoved -> 0 / 3.
      await page.evaluate(() => window.__t11aHarness.setGrantedOrigins(['https://alpha.example.net/*', 'https://beta.example.net/*'], 'added'))
      await waitStatusText(COPY.statusGranted2)
      assert.equal((await page.locator(PERM_BADGE).innerText()).trim(), '已授权')
      await page.evaluate(() => window.__t11aHarness.setGrantedOrigins(['http://*/*', 'https://*/*'], 'added'))
      await selectScope('全部书签')
      await waitText(PERM_PURPOSE, COPY.purposeScoped3)
      await waitStatusText(COPY.statusGrantedAll)
      await page.evaluate(() => window.__t11aHarness.setGrantedOrigins([], 'removed'))
      await waitStatusText(COPY.statusPartial0of3)
      assert.equal((await page.locator(PERM_BADGE).innerText()).trim(), '待授权')

      // 4. Must-Fix #1 & #2: permanent aria-controls host + real pointer click collapse observing live transitioning panel with height > 0, grid-template-rows transition, and inert.
      const trigger = page.locator(REVOKE_TRIGGER)
      assert.equal((await trigger.innerText()).trim(), COPY.revokeTrigger)
      assert.equal(await trigger.getAttribute('aria-controls'), 'availability-permission-revoke-guide')
      await waitCollapsedGuide()
      await trigger.focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(
        ({ trigSel, panelSel }) =>
          document.querySelector(trigSel)?.getAttribute('aria-expanded') === 'true' &&
          !document.querySelector(panelSel)?.hasAttribute('inert') &&
          (document.querySelector(panelSel)?.getBoundingClientRect().height || 0) > 16,
        { trigSel: REVOKE_TRIGGER, panelSel: REVOKE_PANEL },
        { timeout: 5000 }
      )
      assert.equal(await page.locator(REVOKE_HOST).innerText(), COPY.revokeGuide)
      assert.equal(await trigger.evaluate((node) => node === document.activeElement), true)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }))
        assert.ok(overflow.scrollWidth <= overflow.innerWidth + 2, `viewport ${width}px overflow: ${JSON.stringify(overflow)}`)
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.evaluate((panelSel) => {
        window.__t11aCollapseFrames = []
        let active = true
        const tick = () => {
          const panel = document.querySelector(panelSel)
          if (panel) {
            window.__t11aCollapseFrames.push({
              present: true,
              inert: panel.hasAttribute('inert'),
              height: panel.getBoundingClientRect().height,
              transitionProperty: getComputedStyle(panel).transitionProperty
            })
          }
          if (active && window.__t11aCollapseFrames.length < 40) requestAnimationFrame(tick)
        }
        window.__stopT11aCollapseObserver = () => { active = false }
        requestAnimationFrame(tick)
      }, REVOKE_PANEL)
      await trigger.click()
      await waitCollapsedGuide()
      const collapseFrames = await page.evaluate(() => {
        window.__stopT11aCollapseObserver?.()
        return window.__t11aCollapseFrames || []
      })
      assert.ok(
        collapseFrames.some(
          (f) => f.present && f.inert && f.height > 0 && f.transitionProperty.includes('grid-template-rows')
        ),
        `expected a real closing transition frame with inert & height > 0 & grid-template-rows, got ${JSON.stringify(collapseFrames)}`
      )

      const waitPanelMessage = (expected) =>
        page.waitForFunction(
          ({ panelSel, text }) => {
            const panel = document.querySelector(panelSel)
            return panel?.getAttribute('aria-busy') === 'false' && panel.innerText.includes(text)
          },
          { panelSel: DECISION_PANEL, text: expected },
          { timeout: 10000 }
        )
      const waitPanelCompleted = () =>
        page.waitForFunction(
          ({ barSel, panelSel }) => {
            const bar = document.querySelector(barSel)
            const panel = document.querySelector(panelSel)
            return bar?.getAttribute('aria-valuenow') === '100' && panel?.getAttribute('aria-busy') === 'false' && panel.innerText.includes('已完成 3 / 3')
          },
          { barSel: PROGRESS_BAR, panelSel: DECISION_PANEL },
          { timeout: 15000 }
        )

      // 4b. getAll fails and an already granted site is bookmarked while authorization is pending: cancel must re-verify the new scope.
      await page.evaluate(() => {
        window.__t11aHarness.setGetAllError('simulated-getAll-failure')
        window.__t11aHarness.setGrantedOrigins(['https://alpha.example.net/*', 'https://delta.example.net/*'], 'added')
        window.__t11aHarness.setRequestMode('hold')
      })
      await waitStatusText(COPY.statusPartial1of3)
      await page.getByRole('button', { name: '开始检测全部书签', exact: true }).click()
      await page.waitForFunction(() => window.__t11aHarness.hasPendingRequest(), null, { timeout: 5000 })
      const deltaId = await page.evaluate(async () => {
        window.__t11aHarness.resetContainsHistory()
        const [folder] = await chrome.bookmarks.search({ title: '检测子目录B' })
        const observed = new Promise((resolve) => {
          chrome.bookmarks.onCreated.addListener(function listener(id) {
            chrome.bookmarks.onCreated.removeListener(listener)
            resolve(id)
          })
        })
        await chrome.bookmarks.create({ parentId: folder.id, title: 'Delta 新增', url: 'https://delta.example.net/new' })
        return observed
      })
      await page.getByRole('button', { name: '停止本次检测', exact: true }).click()
      await page.waitForFunction(
        (panelSel) => document.querySelector(panelSel)?.innerText.includes('正在取消本次检测。'),
        DECISION_PANEL,
        { timeout: 5000 }
      )
      await page.evaluate(() => window.__t11aHarness.releasePendingRequest(false))
      await waitPanelMessage('已取消本次检测。')
      await waitText(PERM_PURPOSE, COPY.purposeScoped4)
      await waitStatusText(COPY.statusPartial2of4)
      assert.ok(
        (await page.evaluate(() => window.__t11aHarness.getContainsHistory())).includes('https://delta.example.net/*'),
        'the newly bookmarked site must be checked after the catalog refresh'
      )
      assert.equal(await statusAfterTwoFrames(), COPY.statusPartial2of4)
      await settingsTrigger.click()
      await page.locator('#availability-concurrency-input').waitFor({ state: 'visible', timeout: 5000 })
      await page.keyboard.press('Escape')
      await page.locator('#availability-concurrency-input').waitFor({ state: 'hidden', timeout: 5000 })
      assert.equal(await statusAfterTwoFrames(), COPY.statusPartial2of4)

      // 4c. An older check that answers late must not overwrite the newer result.
      await page.evaluate(() => {
        window.__t11aHarness.holdNextContains()
        window.__t11aHarness.setGrantedOrigins(['https://alpha.example.net/*', 'https://delta.example.net/*'], 'added')
      })
      await page.waitForFunction(() => window.__t11aHarness.hasHeldContains(), null, { timeout: 5000 })
      await page.evaluate(() =>
        window.__t11aHarness.setGrantedOrigins(['https://alpha.example.net/*', 'https://beta.example.net/*', 'https://delta.example.net/*'], 'added'))
      await waitStatusText(COPY.statusPartial3of4)
      await page.evaluate(() => window.__t11aHarness.releaseHeldContains(false))
      assert.equal(await statusAfterTwoFrames(), COPY.statusPartial3of4)
      assert.equal((await page.locator(PERM_BADGE).innerText()).trim(), '待授权')

      await page.evaluate(async (id) => {
        window.__t11aHarness.setGetAllError('')
        window.__t11aHarness.setGrantedOrigins([], 'removed')
        await chrome.bookmarks.remove(id)
      }, deltaId)
      await waitText(PERM_PURPOSE, COPY.purposeScoped3)
      await waitStatusText(COPY.statusPartial0of3)

      // 5. Permission denial cancels cleanly with 0 writes, leaves preparing state, and matches exact 3-site request origins.
      await page.evaluate(() => {
        window.__t11aHarness.resetBookmarkWriteCount()
        window.__t11aHarness.setRequestMode('deny')
      })
      const startBtn = page.getByRole('button', { name: '开始检测全部书签', exact: true })
      await startBtn.click()
      await waitPanelMessage(COPY.deniedNotice)
      const deniedOrigins = await page.evaluate(() => window.__t11aHarness.getLastRequestedOrigins())
      assert.deepEqual([...deniedOrigins].sort(), [
        'https://alpha.example.net/*',
        'https://beta.example.net/*',
        'https://gamma.example.net/*'
      ])
      assert.equal(await startBtn.isEnabled(), true)
      assert.equal(await page.evaluate(() => window.__t11aHarness.getBookmarkWriteCount()), 0)
      assert.equal(
        await page.locator(DECISION_PANEL).evaluate((el, label) => el.innerText.includes(label), COPY.preparingLabel),
        false,
        'denied run must not remain stuck in preparing state'
      )

      // 6. First full detection completes to visibly full bar (>100px & >=95%), hits ungranted-redirect -> syncs to 4 sites (3 / 4).
      await page.evaluate(() => window.__t11aHarness.setRequestMode('allow'))
      await startBtn.click()
      const rerunBtn = page.getByRole('button', { name: '重新检测全部书签', exact: true })
      await rerunBtn.waitFor({ state: 'visible', timeout: 15000 })
      await waitPanelCompleted()
      await waitFullProgressBar()
      await waitText(PERM_PURPOSE, COPY.purposeScoped4)
      await waitStatusText(COPY.statusPartial3of4)
      assert.equal((await page.locator(PERM_BADGE).innerText()).trim(), '待授权')

      // 7. Blocker #3 setup: select 无法访问 filter and check 1 failed bookmark before triggering rerun.
      const failedFilterBtn = page.locator(`${FILTER_TOOLBAR} button`, { hasText: '无法访问' })
      const reviewFilterBtn = page.locator(`${FILTER_TOOLBAR} button`, { hasText: '待确认' })
      await failedFilterBtn.click()
      await page.waitForFunction(
        (sel) =>
          [...document.querySelectorAll(`${sel} button`)]
            .find((btn) => btn.textContent?.includes('无法访问'))
            ?.getAttribute('aria-pressed') === 'true',
        FILTER_TOOLBAR,
        { timeout: 5000 }
      )
      const failedCard = page.locator('[data-availability-result]').first()
      await failedCard.waitFor({ state: 'visible', timeout: 5000 })
      const selectedBookmarkId = await failedCard.getAttribute('data-availability-result')
      assert.ok(selectedBookmarkId, 'failed result card should expose bookmark id')
      await failedCard.locator('[role="checkbox"]').click()
      await page.waitForFunction(
        (id) => document.querySelector(`[data-availability-result="${id}"]`)?.getAttribute('data-selected') === 'true',
        selectedBookmarkId,
        { timeout: 5000 }
      )
      const beforeRerun = await sampleOverview()
      assert.equal(beforeRerun.metrics[0], '1')
      assert.ok(beforeRerun.filters.some((f) => f.includes('无法访问') && f.includes('1')))
      assert.ok(beforeRerun.filters.some((f) => f.includes('待确认') && f.includes('1')))

      // 8. Blocker #2 & #4: rerun under hold gate zeros bar AND eliminates visual RollingNumber ghosts on frame1 & frame2, requesting exact 4-site union.
      await page.evaluate(() => {
        window.__t11aHarness.resetBookmarkWriteCount()
        window.__t11aHarness.setRequestMode('hold')
      })
      const firstFrames = await rerunBtn.evaluate(
        async (button, { barSel, fillSel, panelSel, filterSel }) => {
          button.click()
          const sample = () => {
            const panel = document.querySelector(panelSel)
            const bar = document.querySelector(barSel)
            const fill = document.querySelector(fillSel)
            const rollCells = [
              ...(panel?.querySelectorAll('dl dd .t-roll-cell') || []),
              ...document.querySelectorAll(`${filterSel} button .t-roll-cell`)
            ]
            const rollCurrents = [
              ...(panel?.querySelectorAll('dl dd .t-roll-current') || []),
              ...document.querySelectorAll(`${filterSel} button .t-roll-current`)
            ]
            return {
              ariaValueNow: bar?.getAttribute('aria-valuenow') || '',
              fillWidth: fill ? fill.getBoundingClientRect().width : -1,
              ariaBusy: panel?.getAttribute('aria-busy') || '',
              panelText: panel?.innerText || '',
              metrics: [...(panel?.querySelectorAll('dl dd') || [])].map((el) => el.textContent?.trim() || ''),
              filters: [...document.querySelectorAll(`${filterSel} button`)].map((btn) => btn.textContent?.trim() || ''),
              filterDisabledAll: [...document.querySelectorAll(`${filterSel} button`)].every((btn) => btn.disabled),
              ghostRollCells: rollCells.filter((cell) => cell.hasAttribute('data-prev') || cell.hasAttribute('data-roll')).length,
              rollCurrentStates: rollCurrents.map((el) => ({ text: el.textContent?.trim() || '', opacity: getComputedStyle(el).opacity })),
              pendingPermission: window.__t11aHarness.hasPendingRequest()
            }
          }
          const frame1 = await new Promise((resolve) => requestAnimationFrame(() => resolve(sample())))
          const frame2 = await new Promise((resolve) => requestAnimationFrame(() => resolve(sample())))
          return { frame1, frame2 }
        },
        { barSel: PROGRESS_BAR, fillSel: PROGRESS_FILL, panelSel: DECISION_PANEL, filterSel: FILTER_TOOLBAR }
      )
      for (const [tag, frame] of [['frame1', firstFrames.frame1], ['frame2', firstFrames.frame2]]) {
        assert.equal(frame.pendingPermission, true, `${tag}: permission gate pending`)
        assert.equal(frame.ariaValueNow, '0', `${tag}: aria-valuenow === 0`)
        assert.equal(frame.fillWidth, 0, `${tag}: fillWidth === 0px`)
        assert.equal(frame.ariaBusy, 'true', `${tag}: aria-busy === true`)
        assert.ok(frame.panelText.includes(COPY.preparingLabel), `${tag}: preparing label`)
        assert.ok(frame.panelText.includes(COPY.preparingDetail), `${tag}: preparing detail`)
        assert.ok(frame.panelText.includes('未开始'), `${tag}: duration cleared`)
        assert.equal(frame.panelText.includes('已完成 3 / 3'), false, `${tag}: must not show stale completed count`)
        assert.deepEqual(frame.metrics, ['0', '0', '0', '0'], `${tag}: prior metrics isolated`)
        assert.deepEqual(frame.filters, ['全部0', '无法访问0', '待确认0', '重定向0'], `${tag}: prior filters isolated`)
        assert.equal(frame.filterDisabledAll, true, `${tag}: filter buttons must be disabled during preparing`)
        assert.equal(frame.ghostRollCells, 0, `${tag}: visual RollingNumber must not show prior digit ghosts`)
        assert.ok(frame.rollCurrentStates.length >= 8, `${tag}: expected 8 visual rolling cells`)
        assert.ok(
          frame.rollCurrentStates.every((c) => c.text === '0' && c.opacity === '1'),
          `${tag}: all visual 0 cells must be immediately opacity=1: ${JSON.stringify(frame.rollCurrentStates)}`
        )
      }
      const rerunRequestedOrigins = await page.evaluate(() => window.__t11aHarness.getLastRequestedOrigins())
      assert.deepEqual([...rerunRequestedOrigins].sort(), [
        'https://alpha.example.net/*',
        'https://beta.example.net/*',
        'https://gamma.example.net/*',
        'https://redirect-target.example.org/*'
      ])

      // 9. Blocker #3 negative E2E: click 停止本次检测 while held, attempt clicking 待确认 filter, then cancel -> 无法访问 filter & selected bookmark stay 100% intact.
      await page.getByRole('button', { name: '停止本次检测', exact: true }).click()
      await page.waitForFunction(
        (panelSel) => document.querySelector(panelSel)?.innerText.includes('正在取消本次检测。'),
        DECISION_PANEL,
        { timeout: 5000 }
      )
      await reviewFilterBtn.click({ force: true })
      const whileStopping = await sampleOverview()
      assert.equal(whileStopping.ariaValueNow, '0')
      assert.equal(whileStopping.fillWidth, 0)
      assert.equal(whileStopping.panelText.includes('正在停止 3 / 3'), false)
      assert.deepEqual(whileStopping.metrics, ['0', '0', '0', '0'])
      assert.deepEqual(whileStopping.filters, ['全部0', '无法访问0', '待确认0', '重定向0'])
      assert.equal(whileStopping.filterDisabledAll, true)
      assert.equal(whileStopping.ghostRollCells, 0)
      await page.evaluate(() => window.__t11aHarness.releasePendingRequest(false))
      await waitPanelMessage('已取消本次检测。')
      await waitFullProgressBar()
      const afterStopCancel = await sampleOverview()
      assert.deepEqual(afterStopCancel.metrics, beforeRerun.metrics)
      assert.deepEqual(afterStopCancel.filters, beforeRerun.filters)
      assert.equal(await failedFilterBtn.getAttribute('aria-pressed'), 'true', 'active filter must survive preparing/stop click attempt')
      assert.equal(await reviewFilterBtn.getAttribute('aria-pressed'), 'false')
      assert.equal(
        await page.locator(`[data-availability-result="${selectedBookmarkId}"]`).getAttribute('data-selected'),
        'true',
        'selected bookmark must survive preparing/stop click attempt'
      )
      assert.equal(await page.evaluate(() => window.__t11aHarness.getBookmarkWriteCount()), 0)

      // 10. Hold -> deny restores full bar, prior metrics/filters/selection, leaves preparing state, writes 0 bookmarks.
      await page.evaluate(() => window.__t11aHarness.resetBookmarkWriteCount())
      await rerunBtn.click()
      await page.waitForFunction(() => window.__t11aHarness.hasPendingRequest(), null, { timeout: 5000 })
      await page.evaluate(() => window.__t11aHarness.releasePendingRequest(false))
      await waitPanelMessage(COPY.deniedNotice)
      assert.equal(await rerunBtn.isEnabled(), true)
      assert.equal(await page.evaluate(() => window.__t11aHarness.getBookmarkWriteCount()), 0)
      assert.equal(
        await page.locator(DECISION_PANEL).evaluate((el, label) => el.innerText.includes(label), COPY.preparingLabel),
        false
      )
      await waitFullProgressBar()
      const afterDeniedRerun = await sampleOverview()
      assert.deepEqual(afterDeniedRerun.metrics, beforeRerun.metrics)
      assert.deepEqual(afterDeniedRerun.filters, beforeRerun.filters)

      // 11. Hold -> verify 0% / 0px reset again -> allow -> completes full rerun to 100% & 3 covered sites.
      await rerunBtn.click()
      await page.waitForFunction(() => window.__t11aHarness.hasPendingRequest(), null, { timeout: 5000 })
      const secondRunZeroCheck = await page.evaluate(({ barSel, fillSel }) => ({
        ariaValueNow: document.querySelector(barSel)?.getAttribute('aria-valuenow'),
        fillWidth: document.querySelector(fillSel)?.getBoundingClientRect().width
      }), { barSel: PROGRESS_BAR, fillSel: PROGRESS_FILL })
      assert.equal(secondRunZeroCheck.ariaValueNow, '0')
      assert.equal(secondRunZeroCheck.fillWidth, 0)
      await page.evaluate(() => window.__t11aHarness.releasePendingRequest(true))
      await waitPanelCompleted()
      await waitFullProgressBar()
      await waitText(PERM_PURPOSE, COPY.purposeScoped3)
      await waitStatusText(COPY.statusGranted3)

      // 12. Reduced-motion enabled BEFORE page load: keyboard Enter/Space expands & collapses guide cleanly with focus preserved.
      const rmUrl = `chrome-extension://${session.extensionId}/src/options/options.html?rm=1#availability`
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(rmUrl, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('#options-root[data-options-hydrated="true"]', { timeout: 15000 })
      await page.waitForSelector(REVOKE_TRIGGER, { state: 'visible', timeout: 15000 })
      assert.equal(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches), true)
      const rmTrigger = page.locator(REVOKE_TRIGGER)
      await waitCollapsedGuide()
      await rmTrigger.focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(
        ({ trigSel, panelSel }) =>
          document.querySelector(trigSel)?.getAttribute('aria-expanded') === 'true' &&
          !document.querySelector(panelSel)?.hasAttribute('inert') &&
          (document.querySelector(panelSel)?.getBoundingClientRect().height || 0) > 16,
        { trigSel: REVOKE_TRIGGER, panelSel: REVOKE_PANEL },
        { timeout: 5000 }
      )
      assert.equal(await page.locator(REVOKE_HOST).innerText(), COPY.revokeGuide)
      assert.equal(await rmTrigger.evaluate((node) => node === document.activeElement), true)
      await page.keyboard.press('Space')
      await waitCollapsedGuide()
      assert.equal(await rmTrigger.evaluate((node) => node === document.activeElement), true)
    }
  })
})
