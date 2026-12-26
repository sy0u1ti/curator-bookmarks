import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import {
  createIsolatedRunSession,
  DEFAULT_ALLOWED_HOST,
  isAllowedObservedPageRequestUrl
} from './aria-hidden-focus-harness.mjs'
import {
  assertNoWarnings,
  assertOperableFocus,
  getActiveSummary
} from './aria-hidden-focus-browser-helpers.mjs'
import {
  runMoveModalRejectionAndLockedScenario,
  runRoutingPickerAndThemeRingsScenario,
  runSettingsPopoverExactIdentityScenario
} from './aria-hidden-focus-picker-scenarios.mjs'
import {
  runActiveVersusSelectedRowRingScenario,
  runLongTreeTabRevealScenario,
  runScopeKeyboardConfirmScenario,
  runScopeModalAiRejectionScenario,
  runScopeModalKeyboardAndA11yScenario
} from './aria-hidden-focus-scope-scenarios.mjs'

const REPO_ROOT = process.cwd()

let holdBrokenRequests = false
const pendingBrokenResponses = []
function releasePendingBrokenResponses() {
  holdBrokenRequests = false
  while (pendingBrokenResponses.length > 0) {
    const res = pendingBrokenResponses.shift()
    if (!res.writableEnded) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
    }
  }
}

function createFixtureServer() {
  return createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    if (reqUrl.pathname === '/ok') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><title>Healthy</title><p>ok</p>')
      return
    }
    if (reqUrl.pathname === '/broken' || reqUrl.pathname === '/broken-reject') {
      if (holdBrokenRequests) {
        pendingBrokenResponses.push(res)
        return
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    if (reqUrl.pathname === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ data: [{ id: 'demo-text' }] }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('fixture-default')
  })
}

async function seedFixtureState(page, fixtureOrigin) {
  return page.evaluate(async (origin) => {
    const apiBase = origin.replace('options-focus.example.net', '127.0.0.1')
    await chrome.storage.local.set({
      curatorModelsDevSync: { autoUpdate: false, failures: 0, lastAttemptAt: 0 },
      curatorBookmarkContentSnapshotSettings: { enabled: false, autoCaptureOnBookmarkCreate: false },
      curatorBookmarkInboxSettings: { autoAnalyzeEnabled: false },
      curatorBookmarkAiNamingSettings: {
        baseUrl: apiBase,
        apiKey: 'demo-key-initial',
        model: 'demo-text',
        apiStyle: 'auto',
        autoAnalyzeBookmarks: false
      },
      curatorBookmarkAvailabilitySettings: { concurrency: 1, navigationTimeoutMs: 10000 }
    })

    const tree = await chrome.bookmarks.getTree()
    const root = tree[0]
    const bar = root.children[0]
    for (const child of [...(bar.children || [])]) {
      await chrome.bookmarks.removeTree(child.id)
    }

    const barFolder = await chrome.bookmarks.create({ parentId: bar.id, title: 'Bar' })
    const twinFolderIds = []
    for (const title of ['Folder A', 'Folder A']) {
      twinFolderIds.push((await chrome.bookmarks.create({ parentId: bar.id, title })).id)
    }
    await chrome.bookmarks.create({ parentId: bar.id, title: '常用工具集' })
    await chrome.bookmarks.create({ parentId: bar.id, title: 'A/B 不支持路径' })
    const groupFolder = await chrome.bookmarks.create({ parentId: barFolder.id, title: 'Group' })
    const needleFolder = await chrome.bookmarks.create({ parentId: groupFolder.id, title: 'Needle' })
    const okBookmark = await chrome.bookmarks.create({
      parentId: barFolder.id,
      title: 'Healthy Fixture',
      url: `${origin}/ok`
    })
    const brokenBookmark = await chrome.bookmarks.create({
      parentId: barFolder.id,
      title: 'Broken Fixture',
      url: `${origin}/broken`
    })
    const brokenRejectBookmark = await chrome.bookmarks.create({
      parentId: barFolder.id,
      title: 'Broken Reject Fixture',
      url: `${origin}/broken-reject`
    })

    return {
      rootFolderId: bar.id,
      paths: {
        root: bar.title,
        bar: `${bar.title} / Bar`,
        needle: `${bar.title} / Bar / Group / Needle`,
        slash: `${bar.title} / A / B 不支持路径`,
        tools: `${bar.title} / 常用工具集`,
        twin: `${bar.title} / Folder A`
      },
      twinFolderIds,
      barFolderId: barFolder.id,
      groupFolderId: groupFolder.id,
      needleFolderId: needleFolder.id,
      okBookmarkId: okBookmark.id,
      brokenBookmarkId: brokenBookmark.id,
      brokenRejectBookmarkId: brokenRejectBookmark.id
    }
  }, fixtureOrigin)
}

async function readRunActionSlotState(page) {
  return page.evaluate(() => {
    const slot = document.querySelector('#availability .options-run-action-slot')
    if (!slot) return null
    const panes = Array.from(slot.children)
    const primaryPane = panes[0] || null
    const secondaryPane = panes[1] || null
    const primaryBtn = primaryPane?.querySelector('button') || null
    const stopBtn = secondaryPane
      ? Array.from(secondaryPane.querySelectorAll('button')).find((b) =>
          (b.textContent || '').includes('停止')
        ) || null
      : null
    return {
      primaryInert: primaryPane ? Boolean(primaryPane.inert) : null,
      primaryAriaHidden: primaryPane?.getAttribute('aria-hidden') ?? null,
      primaryHasOpacity100: primaryPane ? primaryPane.classList.contains('opacity-100') : null,
      primaryVisibility: primaryBtn ? getComputedStyle(primaryBtn).visibility : null,
      primaryDisabled: primaryBtn ? Boolean(primaryBtn.disabled) : null,
      primaryAriaDisabled: primaryBtn?.getAttribute('aria-disabled') || '',
      primaryText: (primaryBtn?.textContent || '').trim(),
      secondaryInert: secondaryPane ? Boolean(secondaryPane.inert) : null,
      secondaryAriaHidden: secondaryPane?.getAttribute('aria-hidden') ?? null,
      activeIsPrimary: Boolean(primaryBtn && document.activeElement === primaryBtn),
      activeIsStop: Boolean(stopBtn && document.activeElement === stopBtn),
      activeInPrimary: Boolean(primaryPane && document.activeElement && primaryPane.contains(document.activeElement)),
      activeInSecondary: Boolean(secondaryPane && document.activeElement && secondaryPane.contains(document.activeElement))
    }
  })
}

async function runAiSettingsSaveIntermediateAndUpgradeScenario(page, cdp, consoleWarnings) {
  await page.locator('nav [href="#ai-settings"]').first().click()
  const baseUrlInput = page.locator('#ai-base-url')
  await baseUrlInput.waitFor({ state: 'visible' })
  await page.waitForFunction(
    () => (document.getElementById('ai-base-url')?.value || '').startsWith('http://127.0.0.1:'),
    null,
    { timeout: 6000 }
  )
  const initialBaseUrl = await baseUrlInput.inputValue()
  await baseUrlInput.fill(`${initialBaseUrl}/v1`)

  const saveButton = page.locator('#ai-provider-settings button[aria-label="保存自定义 AI 服务设置"]')
  await saveButton.waitFor({ state: 'visible' })

  // 1a. Delayed save failure keeps focus on Save button (focusableWhenDisabled), then remains visible & focused.
  await page.evaluate(() => {
    const origSet = chrome.storage.local.set.bind(chrome.storage.local)
    window.__t06RestoreAiStorageSet = () => {
      chrome.storage.local.set = origSet
    }
    window.__t06AiSaveGate = null
    window.__t06AiSaveShouldFail = true
    chrome.storage.local.set = (items, cb) => {
      if (items && Object.prototype.hasOwnProperty.call(items, 'curatorBookmarkAiNamingSettings')) {
        return new Promise((resolve, reject) => {
          window.__t06AiSaveGate = () => {
            if (window.__t06AiSaveShouldFail) {
              reject(new Error('模拟保存失败'))
            } else {
              Promise.resolve(origSet(items)).then((res) => {
                resolve(res)
              }, reject)
            }
          }
        })
      }
      return origSet(items, cb)
    }
  })

  await saveButton.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => Boolean(window.__t06AiSaveGate), null, { timeout: 6000 })
  await cdp.send('Accessibility.getFullAXTree')

  const duringDelayedSave = await page.evaluate(() => {
    const saveBtn = document.querySelector('#ai-provider-settings button[aria-label="保存自定义 AI 服务设置"]')
    return {
      isSave: document.activeElement === saveBtn,
      ariaDisabled: saveBtn?.getAttribute('aria-disabled') || '',
      inAriaHidden: Boolean(document.activeElement?.closest('[aria-hidden="true"]'))
    }
  })
  assert.equal(duringDelayedSave.isSave, true, 'Delayed save must keep focus on Save button')
  assert.equal(duringDelayedSave.ariaDisabled, 'true')
  assert.equal(duringDelayedSave.inAriaHidden, false)

  await page.evaluate(() => {
    const gate = window.__t06AiSaveGate
    window.__t06AiSaveGate = null
    gate?.()
  })
  await page.waitForFunction(() => {
    const saveBtn = document.querySelector('#ai-provider-settings button[aria-label="保存自定义 AI 服务设置"]')
    return Boolean(saveBtn && !saveBtn.disabled && saveBtn.getAttribute('aria-disabled') !== 'true')
  }, null, { timeout: 6000 })
  const afterFailedSave = await page.evaluate(() => {
    const saveBtn = document.querySelector('#ai-provider-settings button[aria-label="保存自定义 AI 服务设置"]')
    return {
      isSave: document.activeElement === saveBtn,
      saveVisible: !saveBtn.closest('[inert]') && getComputedStyle(saveBtn).visibility === 'visible'
    }
  })
  assert.equal(afterFailedSave.saveVisible, true, 'Failed AI save must keep the Save button visible')
  assert.equal(afterFailedSave.isSave, true, 'Failed AI save must keep focus on the Save button')
  await page.evaluate(() => window.__t06RestoreAiStorageSet?.())

  // 1b: Pause permission readback to observe hidden-phase temporary focus landing.
  await page.evaluate(() => {
    const origContains = chrome.permissions.contains.bind(chrome.permissions)
    window.__t06RestorePermContains = () => {
      chrome.permissions.contains = origContains
    }
    window.__t06PermHolders = []
    chrome.permissions.contains = (details, cb) => {
      const promise = new Promise((resolve) => {
        window.__t06PermHolders.push(() => {
          Promise.resolve(origContains(details)).then((res) => {
            cb?.(res)
            resolve(res)
          })
        })
      })
      return promise
    }
  })

  await saveButton.focus()
  await page.keyboard.press('Enter')

  // Wait until Save button becomes hidden/inert while permission readback is still held.
  await page.waitForFunction(() => {
    const saveBtn = document.querySelector('#ai-provider-settings button[aria-label="保存自定义 AI 服务设置"]')
    return Boolean(saveBtn && saveBtn.closest('[inert]') && window.__t06PermHolders.length > 0)
  }, null, { timeout: 6000 })
  await cdp.send('Accessibility.getFullAXTree')

  const intermediateState = await page.evaluate(() => {
    const el = document.activeElement
    const testBtn = document.querySelector('#ai-provider-settings button[aria-label="测试自定义 AI 服务连接"]')
    return {
      inAiSettings: Boolean(el && el.closest('#ai-provider-settings')),
      tag: el?.tagName || '',
      disabled: el && 'disabled' in el ? Boolean(el.disabled) : false,
      ariaDisabled: el?.getAttribute('aria-disabled') || '',
      inInert: Boolean(el?.closest('[inert]')),
      inAriaHidden: Boolean(el?.closest('[aria-hidden="true"]')),
      testDisabled: Boolean(testBtn && (testBtn.disabled || testBtn.getAttribute('aria-disabled') === 'true'))
    }
  })
  assert.equal(intermediateState.testDisabled, true, 'Test button should still be disabled during paused permission readback')
  assert.equal(intermediateState.inAiSettings, true, `Intermediate focus must stay inside #ai-provider-settings: ${JSON.stringify(intermediateState)}`)
  assert.notEqual(intermediateState.tag, 'BODY', 'Intermediate focus must not fall to document.body')
  assert.equal(intermediateState.inInert, false, 'Intermediate focus must not remain in inert subtree')
  assert.equal(intermediateState.inAriaHidden, false, 'Intermediate focus must not remain in aria-hidden subtree')
  assert.equal(intermediateState.disabled, false, 'Intermediate focus must land on an operable control')
  assert.notEqual(intermediateState.ariaDisabled, 'true', 'Intermediate focus must not be aria-disabled')

  // Release permission readback -> focus MUST upgrade cleanly to the operable Test button.
  await page.evaluate(() => {
    const holders = window.__t06PermHolders.splice(0)
    window.__t06RestorePermContains?.()
    for (const release of holders) release()
  })

  await page.waitForFunction(() => {
    const testBtn = document.querySelector('#ai-provider-settings button[aria-label="测试自定义 AI 服务连接"]')
    return Boolean(
      testBtn &&
      document.activeElement === testBtn &&
      !testBtn.disabled &&
      testBtn.getAttribute('aria-disabled') !== 'true'
    )
  }, null, { timeout: 6000 })
  await cdp.send('Accessibility.getFullAXTree')

  await assertOperableFocus(page, 'AI save upgraded focus on test button')
  assert.equal(
    await saveButton.evaluate((el) => Boolean(el.closest('[inert]'))),
    true,
    'Hidden AI save button must use native inert'
  )
  assertNoWarnings(consoleWarnings, 'AI settings save intermediate + upgrade')
}

async function runAvailabilitySlotAndFinalizingScenario(page, cdp, consoleWarnings) {
  await page.locator('nav [href="#availability"]').first().click()
  const primaryStartBtn = page.locator('#availability .options-run-action-slot button', { hasText: /检测/ }).first()
  await primaryStartBtn.waitFor({ state: 'visible' })

  // Part A: Pause permission request -> verify authorizing focus lands on Stop and primary pane has inert=true.
  await page.evaluate(() => {
    const origRequest = chrome.permissions.request.bind(chrome.permissions)
    window.__t06RestorePermReq = () => {
      chrome.permissions.request = origRequest
    }
    window.__t06ReleaseAuth = null
    chrome.permissions.request = (_query, callback) => {
      const promise = new Promise((resolve) => {
        window.__t06ReleaseAuth = () => resolve(true)
      })
      if (typeof callback === 'function') {
        promise.then((value) => callback(value))
        return
      }
      return promise
    }
  })

  holdBrokenRequests = true
  await primaryStartBtn.focus()
  await page.keyboard.press('Enter')

  await page.waitForFunction(() => Boolean(window.__t06ReleaseAuth), null, { timeout: 6000 })
  await page.waitForFunction(() => {
    const slot = document.querySelector('#availability .options-run-action-slot')
    const panes = slot ? Array.from(slot.children) : []
    return Boolean(panes[0]?.inert && panes[1] && !panes[1].inert && panes[1].contains(document.activeElement))
  }, null, { timeout: 8000 })
  await cdp.send('Accessibility.getFullAXTree')

  const authorizingSlot = await readRunActionSlotState(page)
  assert.equal(authorizingSlot.primaryInert, true, 'Primary pane must have inert=true during authorizing')
  assert.equal(authorizingSlot.primaryAriaHidden, null, 'Primary pane must not carry aria-hidden="true"')
  assert.equal(authorizingSlot.secondaryInert, false, 'Secondary pane must be active (inert=false)')
  assert.equal(authorizingSlot.activeIsStop, true, 'Authorizing focus must skip disabled Pause and land on operable Stop button')
  await assertOperableFocus(page, 'availability authorizing secondary pane')

  // Release authorization so run enters running phase, verify primaryInert still true, then stop via Stop button.
  await page.evaluate(() => {
    window.__t06ReleaseAuth?.()
    window.__t06RestorePermReq?.()
  })
  await page.waitForFunction(() => {
    const buttons = document.querySelectorAll('#availability .options-run-secondary-actions button')
    return Boolean(buttons[0] && !buttons[0].disabled && buttons[0].getAttribute('aria-disabled') !== 'true')
  }, null, { timeout: 6000 })

  const runningSlot = await readRunActionSlotState(page)
  assert.equal(runningSlot.primaryInert, true, 'Primary pane must have inert=true during running')
  assert.equal(runningSlot.primaryAriaHidden, null, 'Primary pane must not carry aria-hidden="true" during running')

  // Stop the held scan via keyboard and verify the primary button recovers.
  await page.keyboard.press('Enter')
  releasePendingBrokenResponses()

  await page.waitForFunction(() => {
    const slot = document.querySelector('#availability .options-run-action-slot')
    const primaryPane = slot?.children?.[0]
    const primaryBtn = primaryPane?.querySelector('button')
    return Boolean(
      primaryPane &&
      !primaryPane.inert &&
      primaryBtn &&
      !primaryBtn.disabled &&
      primaryBtn.getAttribute('aria-disabled') !== 'true' &&
      document.activeElement === primaryBtn
    )
  }, null, { timeout: 10000 })
  await cdp.send('Accessibility.getFullAXTree')

  const afterStopSlot = await readRunActionSlotState(page)
  assert.equal(afterStopSlot.primaryInert, false, 'Primary pane must restore inert=false after stop')
  assert.equal(afterStopSlot.primaryHasOpacity100, true, 'Primary pane must restore opacity-100 after stop')
  assert.equal(afterStopSlot.primaryVisibility, 'visible', 'Primary button must have computed visibility=visible after stop')
  assert.equal(afterStopSlot.primaryDisabled, false, 'Primary button must be enabled after stop')
  assert.equal(afterStopSlot.secondaryInert, true, 'Secondary pane must be inert=true after stop')
  assert.equal(afterStopSlot.activeIsPrimary, true, 'Focus must return to primary button after stop')
  assertNoWarnings(consoleWarnings, 'availability stop and primary recovery')

  // Part B: Pause history persistence to observe intermediate finalizing focus landing and post-release upgrade.
  await page.evaluate(() => {
    const origSet = chrome.storage.local.set.bind(chrome.storage.local)
    window.__t06RestoreStorageSet = () => {
      chrome.storage.local.set = origSet
    }
    window.__t06HistoryHolders = []
    chrome.storage.local.set = (items, cb) => {
      if (items && Object.prototype.hasOwnProperty.call(items, 'curatorBookmarkDetectionHistory')) {
        return new Promise((resolve, reject) => {
          window.__t06HistoryHolders.push(() => {
            Promise.resolve(origSet(items)).then((res) => {
              resolve(res)
            }, reject)
          })
        })
      }
      return origSet(items, cb)
    }
  })

  await primaryStartBtn.focus()
  await page.keyboard.press('Enter')

  // Wait for finalizing intermediate phase: secondary pane inert, primary pane visible with busy aria-disabled button focused.
  await page.waitForFunction(() => {
    const slot = document.querySelector('#availability .options-run-action-slot')
    const primaryPane = slot?.children?.[0]
    const secondaryPane = slot?.children?.[1]
    const primaryBtn = primaryPane?.querySelector('button')
    return Boolean(
      window.__t06HistoryHolders.length > 0 &&
      primaryPane &&
      !primaryPane.inert &&
      secondaryPane?.inert &&
      primaryBtn &&
      primaryBtn.getAttribute('aria-disabled') === 'true'
    )
  }, null, { timeout: 12000 })

  const finalizingSlot = await readRunActionSlotState(page)
  const finalizingFocus = await getActiveSummary(page)
  assert.equal(finalizingSlot.primaryInert, false, 'Finalizing primary pane must be inert=false')
  assert.equal(finalizingSlot.secondaryInert, true, 'Finalizing secondary pane must be inert=true')
  assert.match(finalizingSlot.primaryText, /正在保存检测结果/)
  assert.equal(finalizingSlot.primaryAriaDisabled, 'true', 'Finalizing primary button should be aria-disabled while persisting history')
  assert.equal(finalizingSlot.activeIsPrimary, true, `Intermediate finalizing focus must land on primary button, got ${JSON.stringify(finalizingFocus)}`)
  assert.equal(finalizingFocus.inInert, false, 'Finalizing focus must not be inside inert')
  assert.equal(finalizingFocus.inAriaHidden, false, 'Finalizing focus must not be inside aria-hidden')

  // Release history persistence -> primary button upgrades to fully operable while keeping focus.
  await page.evaluate(() => {
    const holders = window.__t06HistoryHolders.splice(0)
    window.__t06RestoreStorageSet?.()
    for (const release of holders) release()
  })

  await page.waitForFunction(() => {
    const slot = document.querySelector('#availability .options-run-action-slot')
    const primaryBtn = slot?.children?.[0]?.querySelector('button')
    return Boolean(
      primaryBtn &&
      !primaryBtn.disabled &&
      primaryBtn.getAttribute('aria-disabled') !== 'true' &&
      document.activeElement === primaryBtn
    )
  }, null, { timeout: 10000 })

  const completedSlot = await readRunActionSlotState(page)
  assert.equal(completedSlot.primaryInert, false)
  assert.equal(completedSlot.primaryHasOpacity100, true)
  assert.equal(completedSlot.primaryVisibility, 'visible')
  assert.equal(completedSlot.activeIsPrimary, true)
  await assertOperableFocus(page, 'availability finalizing upgraded focus')
  assertNoWarnings(consoleWarnings, 'availability normal scan finalizing + upgrade')
}

/** Runs every scenario; rootTitle replaces the bookmark bar name the page reads, as another browser locale would. */
async function runSuite(rootTitle) {
  const runSession = createIsolatedRunSession({
    repoRoot: REPO_ROOT,
    prefix: 'aria-hidden-focus',
    allowedHost: DEFAULT_ALLOWED_HOST,
    createFixtureServer
  })

  const result = await runSession(async ({
    context,
    extensionId,
    fixturePort,
    allowedHost,
    origin,
    recordExternalRequest,
    setExpectedFixtureUrl
  }) => {
    setExpectedFixtureUrl(`${origin}/ok`)
    const consoleWarnings = []
    const pageErrors = []
    const recordWarning = (text) => {
      if (String(text || '').includes('Blocked aria-hidden')) {
        consoleWarnings.push(String(text))
      }
    }

    const page = await context.newPage()
    await page.addInitScript((title) => {
      if (!globalThis.chrome?.bookmarks) return
      const getTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
      chrome.bookmarks.getTree = async () => {
        const tree = await getTree()
        tree[0].children[0].title = title
        return tree
      }
    }, rootTitle)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Log.enable')
    await cdp.send('Accessibility.enable')
    await cdp.send('Network.enable')
    cdp.on('Log.entryAdded', (event) => recordWarning(event.entry?.text || ''))
    cdp.on('Network.requestWillBeSent', (event) => {
      for (const rawUrl of [event.request?.url, event.redirectResponse?.url]) {
        if (rawUrl && !isAllowedObservedPageRequestUrl(rawUrl, { allowedHost, allowedPort: fixturePort })) {
          recordExternalRequest(`CDP ${rawUrl}`)
        }
      }
    })
    cdp.on('Network.webSocketCreated', (event) => {
      if (event.url && !isAllowedObservedPageRequestUrl(event.url, { allowedHost, allowedPort: fixturePort })) {
        recordExternalRequest(`WS ${event.url}`)
      }
    })
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('console', (msg) => recordWarning(msg.text()))
    page.on('request', (req) => {
      const url = req.url()
      if (!isAllowedObservedPageRequestUrl(url, { allowedHost, allowedPort: fixturePort })) {
        recordExternalRequest(`PAGE ${req.method()} ${url}`)
      }
    })

    await page.goto(`chrome-extension://${extensionId}/src/options/options.html#availability`, {
      waitUntil: 'domcontentloaded'
    })
    await page.waitForSelector('#options-root[data-options-hydrated="true"]', { timeout: 12000 })
    const seed = await seedFixtureState(page, origin)
    assert.equal(seed.paths.root, rootTitle)
    await page.waitForFunction(() => {
      const count = document.getElementById('availability-scope-count')?.textContent || ''
      return count.includes('3 条可检测')
    }, null, { timeout: 8000 })

    // Scenario 1: AI Settings save hidden-phase intermediate focus landing + upgrade after permission readback.
    await runAiSettingsSaveIntermediateAndUpgradeScenario(page, cdp, consoleWarnings)

    // Scenario 2: Availability RunActionSlot (restored R1 assertions + finalizing intermediate focus landing + upgrade).
    await runAvailabilitySlotAndFinalizingScenario(page, cdp, consoleWarnings)

    // Scenario 3: Settings Popover exact === trigger focus return on single Escape.
    await runSettingsPopoverExactIdentityScenario(page, consoleWarnings)

    // Scenario 4: ScopeModal keyboard a11y (restored 3+ control order, toggles, search/clear, focused-item-removed recovery, single Escape).
    await runScopeModalKeyboardAndA11yScenario(page, consoleWarnings, { fixture: seed })

    // Scenario 5: MoveModal 0-selected rejection + unlocked non-empty-query wrap + locked interleaved actions retention.
    await runMoveModalRejectionAndLockedScenario(page, consoleWarnings, { fixture: seed })

    // Scenario 6: ScopeModal AI rejection during active availability scan + positive AI scope update.
    await runScopeModalAiRejectionScenario(page, consoleWarnings, {
      fixture: seed,
      startAndHoldAvailabilityScan: async () => {
        await page.locator('nav [href="#availability"]').first().click()
        const startBtn = page.locator('#availability .options-run-action-slot button', { hasText: /检测/ }).first()
        await startBtn.waitFor({ state: 'visible' })
        holdBrokenRequests = true
        await startBtn.click()
        await page.waitForFunction(() => {
          const slot = document.querySelector('#availability .options-run-action-slot')
          return Boolean(slot?.children?.[0]?.inert)
        }, null, { timeout: 8000 })
      },
      releaseAvailabilityScan: async () => {
        await page.locator('nav [href="#availability"]').first().click()
        const stopBtn = page.locator('#availability .options-run-action-slot button', { hasText: '停止本次检测' }).first()
        if (await stopBtn.isVisible()) {
          await stopBtn.click()
        }
        releasePendingBrokenResponses()
        await page.waitForFunction(() => {
          const slot = document.querySelector('#availability .options-run-action-slot')
          const primaryBtn = slot?.children?.[0]?.querySelector('button')
          return Boolean(
            slot?.children?.[0] &&
            !slot.children[0].inert &&
            primaryBtn &&
            !primaryBtn.disabled &&
            primaryBtn.getAttribute('aria-disabled') !== 'true'
          )
        }, null, { timeout: 10000 })
      }
    })

    // Scenario 7: RoutingFolderPicker (empty-query single-input wrap + query wrap + select) & light/dark/forced-colors focus rings.
    await runRoutingPickerAndThemeRingsScenario(page, consoleWarnings, { fixture: seed })

    // Scenario 8: arrow keys + Enter confirm a scope (runs late because a scope change clears scan results).
    await runScopeKeyboardConfirmScenario(page, consoleWarnings, { fixture: seed })

    // Scenario 9: active row versus selected row, compared side by side in every theme.
    await runActiveVersusSelectedRowRingScenario(page, consoleWarnings)

    // Scenario 10: Tab and Shift+Tab into a long scrolled tree reveal the active row.
    await runLongTreeTabRevealScenario(page, consoleWarnings, { fixture: seed })

    assert.deepEqual(pageErrors, [], `Expected zero pageerror events, got ${JSON.stringify(pageErrors)}`)
    assertNoWarnings(consoleWarnings, 'entire browser E2E suite')
  })

  console.log(
    `aria-hidden-focus browser verification passed (root=${rootTitle}, engine=${result.browserEngine}, blockedRequests=0, netLogDisallowed=0, allowedFixtureRequests=${result.allowedRequests.length})`
  )
}

async function main() {
  for (const rootTitle of ['Bookmarks bar', '书签栏']) await runSuite(rootTitle)
}

main().catch((error) => {
  releasePendingBrokenResponses()
  console.error(error)
  process.exit(1)
})
