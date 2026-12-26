import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  T19_DEFERRED_STATUS,
  T19_EMPTY_ACTION_AI,
  T19_EMPTY_ACTION_BOOKMARKS,
  T19_EMPTY_DESC,
  T19_EMPTY_TITLE,
  T19_LOAD_ERROR_DESC,
  T19_LOAD_ERROR_RETRY,
  T19_LOAD_ERROR_TITLE,
  T19_LOADING_BADGE_PLACEHOLDER,
  T19_LOADING_CARD_DESC,
  T19_LOADING_CARD_TITLE,
  T19_LOADING_METRIC_ARIA,
  T19_LOADING_METRIC_PLACEHOLDER,
  T19_LOADING_SKELETON_LABEL,
  T19_LOADING_STATUS
} from './components/tag-manager-loading-state.ts'
import {
  clickThemeOptionSynchronously,
  installSuspenseSwapHold,
  resetLibraryState,
  withIsolatedT19Session,
  withManagedPage,
  withRouteGate
} from './t19-browser-harness.mjs'

const DESKTOP_NAV = 'aside[aria-label="设置导航"]'

/** The live panel only: the fading copy of a section the user is leaving loses every id. */
const tagManagerState = (page, state) => page.locator(`#insights-tags-panel [data-tag-manager-state="${state}"]`)

/** Keeps a duplicate of the next fading copy that shows the empty state, so both exist however fast the fade is. */
function keepNextEmptyStateGhost(page) {
  return page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const ghost = document.querySelector('.options-section-ghost:has([data-tag-manager-state="empty"])')
      if (!ghost) return
      observer.disconnect()
      const kept = ghost.cloneNode(true)
      kept.dataset.keptGhost = ''
      ghost.after(kept)
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
}

function optionsUrl(session, hash) {
  return `${session.extensionBaseUrl}/src/options/options.html${hash}`
}

async function waitForRefreshButtonIdle(page) {
  await page.waitForFunction(() => {
    const buttons = [...document.querySelectorAll('#options-main button')]
    return buttons.some((button) => {
      const label = (
        button.querySelector('.curator-stable-label-active .curator-stable-label-text')?.textContent ||
        button.textContent ||
        ''
      ).trim()
      return label === '刷新' && !button.disabled
    })
  })
}

async function clickIdleRefreshButton(page) {
  const label = page.locator('.curator-stable-label-active .curator-stable-label-text', { hasText: /^\s*刷新\s*$/ })
  await page.locator('#options-main button:enabled').filter({ has: label }).click()
}

test('T19 browser: tag manager avoids flash-0 through full release lifecycle, populates accurately, and preserves counts across silent refresh and refresh failure', async () => {
  await withIsolatedT19Session(async (session) => {
    await withManagedPage(session.context, async (page) => {
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })

      await resetLibraryState(page, {
        bookmarks: [
          { title: 'Frontend Docs', url: 'https://example.test/frontend', manualTags: ['frontend'] },
          { title: 'Architecture Notes', url: 'https://example.test/arch', aiTags: ['architecture'] }
        ],
        routingRules: [
          {
            id: 'rule-t19-1',
            enabled: true,
            name: 'Automation Rule',
            field: 'domain',
            operator: 'equals',
            pattern: 'auto.example.test',
            targetFolderPath: '',
            addTags: ['automation'],
            createdAt: Date.now()
          }
        ]
      })

      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })

      await page.evaluate(() => {
        const storage = chrome.storage.local
        const origGet = storage.get.bind(storage)
        let pauseRoutingReads = true
        let failNextRoutingRead = false
        let pendingGates = []
        let routingReadCount = 0
        let pausedCount = 0
        let failedCount = 0
        const migrationEvents = []

        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName !== 'local') return
          const tagChange = changes.curatorBookmarkTagIndex
          if (tagChange?.newValue?.migratedTo === 'indexedDB') {
            migrationEvents.push({
              changedBookmarkIds: Array.isArray(tagChange.newValue.changedBookmarkIds)
                ? [...tagChange.newValue.changedBookmarkIds]
                : null
            })
          }
        })

        window.__t19PauseNextRoutingRead = () => {
          pauseRoutingReads = true
        }
        window.__t19FailNextRoutingRead = () => {
          failNextRoutingRead = true
        }
        window.__t19GetRoutingReadCount = () => routingReadCount
        window.__t19GetPausedCount = () => pausedCount
        window.__t19GetFailedCount = () => failedCount
        window.__t19GetMigrationEvents = () => migrationEvents.map((event) => ({ ...event }))
        window.__t19ReleaseTagsLoad = () => {
          window.__t19SamplePhase = 'post-release'
          pauseRoutingReads = false
          const gates = pendingGates
          pendingGates = []
          for (const fn of gates) fn()
        }

        storage.get = function patchedGet(keys, callback) {
          const keyList = Array.isArray(keys)
            ? keys
            : typeof keys === 'string'
              ? [keys]
              : keys && typeof keys === 'object'
                ? Object.keys(keys)
                : []
          const touchesRules = keyList.includes('curatorBookmarkRoutingRules')
          if (touchesRules) routingReadCount += 1
          if (touchesRules && failNextRoutingRead) {
            failNextRoutingRead = false
            failedCount += 1
            return Promise.reject(new Error('RAW_BACKGROUND_REFRESH_ENGLISH_ERROR_999'))
          }
          if (touchesRules && pauseRoutingReads) {
            pausedCount += 1
            const gate = new Promise((resolve) => {
              pendingGates.push(resolve)
            })
            if (typeof callback === 'function') {
              void gate.then(() => origGet(keys, callback))
              return undefined
            }
            return gate.then(() => origGet(keys))
          }
          return origGet(keys, callback)
        }

        window.__t19SamplePhase = 'pre-release'
        window.__t19Samples = []
        const sampleNow = (source) => {
          const main = document.querySelector('#options-main')
          if (!main || main.dataset.sectionKey !== 'tags') return
          const metrics = [...main.querySelectorAll('[data-tag-metric]')].map((el) => ({
            key: el.getAttribute('data-tag-metric'),
            text: (el.textContent || '').trim(),
            ariaLabel: el.getAttribute('aria-label') || ''
          }))
          const badgeEl = main.querySelector('[data-tag-list-badge="true"]')
          const badgeText = badgeEl ? (badgeEl.textContent || '').trim() : null
          const mainText = main.textContent || ''
          window.__t19Samples.push({
            phase: window.__t19SamplePhase,
            source,
            metrics,
            badgeText,
            hasLoadedTags:
              mainText.includes('frontend') &&
              mainText.includes('architecture') &&
              mainText.includes('automation'),
            loadingCard: Boolean(main.querySelector('[data-tag-manager-state="loading"]')),
            emptyCard: Boolean(main.querySelector('[data-tag-manager-state="empty"]')),
            errorCard: Boolean(main.querySelector('[data-tag-manager-state="error"]'))
          })
        }

        const observer = new MutationObserver(() => sampleNow('mutation'))
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
        window.__t19StopSampling = () => {
          observer.disconnect()
          window.__t19SamplingActive = false
        }
        window.__t19SamplingActive = true
        const rafTick = () => {
          if (!window.__t19SamplingActive) return
          sampleNow('raf')
          requestAnimationFrame(rafTick)
        }
        requestAnimationFrame(rafTick)
      })

      await page.locator(`${DESKTOP_NAV} a[href="#tags"]`).click()
      await page.locator('#options-main[data-section-key="tags"]').waitFor({ state: 'visible' })
      await page.waitForFunction(() => window.__t19GetPausedCount() >= 1)
      await tagManagerState(page, 'loading').waitFor({ state: 'visible' })

      await page.evaluate(() => new Promise((resolve) => {
        let frames = 0
        const step = () => {
          frames += 1
          if (frames >= 6) resolve()
          else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }))

      const preReleaseCheck = await page.evaluate(() => {
        const main = document.querySelector('#options-main')
        const metrics = [...main.querySelectorAll('[data-tag-metric]')].map((el) => ({
          key: el.getAttribute('data-tag-metric'),
          text: (el.textContent || '').trim(),
          ariaLabel: el.getAttribute('aria-label') || ''
        }))
        const badgeText = (main.querySelector('[data-tag-list-badge="true"]')?.textContent || '').trim()
        const bodyText = main.innerText || ''
        const skeleton = main.querySelector('[data-tag-manager-state="loading"] [role="status"][aria-busy="true"]')
        const skeletonLabel = (skeleton?.querySelector('.sr-only')?.textContent || '').trim()
        return { metrics, badgeText, bodyText, skeletonLabel }
      })

      assert.equal(preReleaseCheck.metrics.length, 4)
      for (const m of preReleaseCheck.metrics) {
        assert.equal(m.text, T19_LOADING_METRIC_PLACEHOLDER, `metric ${m.key} must display em-dash while loading`)
        assert.equal(m.ariaLabel, T19_LOADING_METRIC_ARIA)
      }
      assert.equal(preReleaseCheck.badgeText, T19_LOADING_BADGE_PLACEHOLDER)
      assert.ok(preReleaseCheck.bodyText.includes(T19_LOADING_STATUS))
      assert.ok(preReleaseCheck.bodyText.includes(T19_LOADING_CARD_TITLE))
      assert.ok(preReleaseCheck.bodyText.includes(T19_LOADING_CARD_DESC))
      assert.equal(preReleaseCheck.skeletonLabel, T19_LOADING_SKELETON_LABEL)
      assert.ok(!preReleaseCheck.bodyText.includes(T19_EMPTY_TITLE), 'must not flash empty state while loading')
      assert.ok(!preReleaseCheck.bodyText.includes(T19_DEFERRED_STATUS), 'active tags view must move from deferred to loading')

      // Keep sampling continuously through release until real counts and tag rows finish settling.
      await page.evaluate(() => window.__t19ReleaseTagsLoad())
      await page.waitForFunction(() => {
        const main = document.querySelector('#options-main')
        if (!main) return false
        const badge = main.querySelector('[data-tag-list-badge="true"]')?.textContent || ''
        const total = (main.querySelector('[data-tag-metric="total"]')?.textContent || '').trim()
        const text = main.textContent || ''
        return badge.includes('3 个标签') && total === '3' && text.includes('frontend') && text.includes('automation')
      })

      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

      const fullLifecycle = await page.evaluate(() => {
        window.__t19StopSampling()
        const main = document.querySelector('#options-main')
        const metrics = Object.fromEntries(
          [...main.querySelectorAll('[data-tag-metric]')].map((el) => [
            el.getAttribute('data-tag-metric'),
            {
              text: (el.textContent || '').trim(),
              ariaLabel: el.getAttribute('aria-label')
            }
          ])
        )
        return {
          samples: [...window.__t19Samples],
          metrics,
          text: main.textContent || ''
        }
      })

      const preSamples = fullLifecycle.samples.filter((s) => s.phase === 'pre-release')
      const postSamples = fullLifecycle.samples.filter((s) => s.phase === 'post-release')
      const preRafSamples = preSamples.filter((s) => s.source === 'raf')
      const preMutationSamples = preSamples.filter((s) => s.source === 'mutation')
      const postRafSamples = postSamples.filter((s) => s.source === 'raf')
      const postMutationSamples = postSamples.filter((s) => s.source === 'mutation')
      assert.ok(preRafSamples.length > 0, `must collect rAF samples while initial load is paused (mutation=${preMutationSamples.length})`)
      assert.ok(postRafSamples.length > 0, `must collect rAF samples after release through settled render (mutation=${postMutationSamples.length})`)
      assert.ok(
        preRafSamples.some((s) => s.badgeText === T19_LOADING_BADGE_PLACEHOLDER && s.metrics.length === 4),
        'pre-release rAF samples must observe placeholder badge and all 4 placeholder metrics'
      )
      const settledPostRafSample = postRafSamples.find((s) => {
        if (s.badgeText !== '3 个标签' || !s.hasLoadedTags || s.metrics.length !== 4) return false
        const byKey = Object.fromEntries(s.metrics.map((m) => [m.key, m.text]))
        return byKey.total === '3' && byKey.tagged === '2' && byKey.manual === '1' && byKey.ai === '1'
      })
      assert.ok(settledPostRafSample, 'post-release rAF samples must observe settled real counts and populated tag rows')

      for (const sample of fullLifecycle.samples) {
        assert.equal(sample.emptyCard, false, `empty state flashed during ${sample.phase}/${sample.source}`)
        assert.equal(sample.errorCard, false, `error state flashed during ${sample.phase}/${sample.source}`)
        if (sample.badgeText !== null && sample.badgeText !== '') {
          if (sample.phase === 'pre-release') {
            assert.equal(
              sample.badgeText,
              T19_LOADING_BADGE_PLACEHOLDER,
              `pre-release badge must equal placeholder during ${sample.source}, got ${sample.badgeText}`
            )
          } else {
            assert.ok(!sample.badgeText.includes('0 个标签'), `badge flashed 0 个标签 during ${sample.phase}/${sample.source}: ${sample.badgeText}`)
            assert.ok(!sample.badgeText.startsWith('0 /'), `badge flashed 0 / during ${sample.phase}/${sample.source}: ${sample.badgeText}`)
          }
        }
        for (const m of sample.metrics) {
          assert.notEqual(m.text, '0', `metric ${m.key} flashed 0 during ${sample.phase}/${sample.source}`)
          if (sample.phase === 'pre-release') {
            assert.equal(m.text, T19_LOADING_METRIC_PLACEHOLDER)
          }
        }
      }

      assert.equal(fullLifecycle.metrics.total.text, '3')
      assert.equal(fullLifecycle.metrics.tagged.text, '2')
      assert.equal(fullLifecycle.metrics.manual.text, '1')
      assert.equal(fullLifecycle.metrics.ai.text, '1')
      assert.equal(fullLifecycle.metrics.total.ariaLabel, null)
      assert.ok(fullLifecycle.text.includes('frontend'))
      assert.ok(fullLifecycle.text.includes('architecture'))
      assert.ok(fullLifecycle.text.includes('automation'))

      await waitForRefreshButtonIdle(page)
      await page.waitForFunction(() => window.__t19GetMigrationEvents().length >= 1)

      const afterInitialMigration = await page.evaluate(() => ({
        migrationEvents: window.__t19GetMigrationEvents(),
        routingReadCount: window.__t19GetRoutingReadCount(),
        pausedCount: window.__t19GetPausedCount()
      }))
      assert.equal(afterInitialMigration.migrationEvents.length, 1, 'initial load must migrate legacy local tag index once')
      assert.deepEqual(afterInitialMigration.migrationEvents[0].changedBookmarkIds, [])
      assert.equal(afterInitialMigration.routingReadCount, 1, 'initial-load migration must not trigger a second loadInventory')
      assert.equal(afterInitialMigration.pausedCount, 1, 'initial-load migration must not swallow an extra pause gate')

      const beforeRefreshCount = await page.evaluate(() => {
        window.__t19PauseNextRoutingRead()
        return window.__t19GetPausedCount()
      })
      await clickIdleRefreshButton(page)
      await page.waitForFunction((prev) => window.__t19GetPausedCount() > prev, beforeRefreshCount)

      const duringSilentRefresh = await page.evaluate(() => {
        const main = document.querySelector('#options-main')
        const metrics = Object.fromEntries(
          [...main.querySelectorAll('[data-tag-metric]')].map((el) => [
            el.getAttribute('data-tag-metric'),
            (el.textContent || '').trim()
          ])
        )
        const badgeText = (main.querySelector('[data-tag-list-badge="true"]')?.textContent || '').trim()
        return {
          metrics,
          badgeText,
          routingReadCount: window.__t19GetRoutingReadCount(),
          pausedCount: window.__t19GetPausedCount()
        }
      })
      assert.equal(duringSilentRefresh.metrics.total, '3', 'silent refresh must keep real total count')
      assert.equal(duringSilentRefresh.metrics.tagged, '2', 'silent refresh must keep real tagged count')
      assert.equal(duringSilentRefresh.badgeText, '3 个标签', 'silent refresh must not revert badge to placeholder')
      assert.equal(duringSilentRefresh.routingReadCount, 2)
      assert.equal(duringSilentRefresh.pausedCount, 2)

      await page.evaluate(() => window.__t19ReleaseTagsLoad())
      await waitForRefreshButtonIdle(page)

      // Verify post-loaded refresh failure preserves populated list, real counts, and hides raw English errors.
      const beforeFailedCount = await page.evaluate(() => {
        window.__t19FailNextRoutingRead()
        return window.__t19GetFailedCount()
      })
      await clickIdleRefreshButton(page)
      await page.waitForFunction((prev) => window.__t19GetFailedCount() > prev, beforeFailedCount)
      await page.locator('#options-main [role="alert"] .curator-status-message-live').waitFor({ state: 'visible' })
      await waitForRefreshButtonIdle(page)

      const afterRefreshFailure = await page.evaluate(() => {
        const main = document.querySelector('#options-main')
        const metrics = Object.fromEntries(
          [...main.querySelectorAll('[data-tag-metric]')].map((el) => [
            el.getAttribute('data-tag-metric'),
            (el.textContent || '').trim()
          ])
        )
        const badgeText = (main.querySelector('[data-tag-list-badge="true"]')?.textContent || '').trim()
        const liveAlertText = (main.querySelector('[role="alert"] .curator-status-message-live')?.textContent || '').trim()
        return {
          metrics,
          badgeText,
          liveAlertText,
          text: main.textContent || '',
          hasErrorCard: Boolean(main.querySelector('[data-tag-manager-state="error"]')),
          hasEmptyCard: Boolean(main.querySelector('[data-tag-manager-state="empty"]')),
          routingReadCount: window.__t19GetRoutingReadCount(),
          pausedCount: window.__t19GetPausedCount(),
          failedCount: window.__t19GetFailedCount()
        }
      })

      assert.equal(afterRefreshFailure.hasErrorCard, false, 'post-loaded refresh failure must not wipe list into error card')
      assert.equal(afterRefreshFailure.hasEmptyCard, false)
      assert.equal(afterRefreshFailure.metrics.total, '3')
      assert.equal(afterRefreshFailure.metrics.tagged, '2')
      assert.equal(afterRefreshFailure.metrics.manual, '1')
      assert.equal(afterRefreshFailure.metrics.ai, '1')
      assert.equal(afterRefreshFailure.badgeText, '3 个标签')
      assert.ok(afterRefreshFailure.text.includes('frontend'))
      assert.ok(afterRefreshFailure.text.includes('architecture'))
      assert.ok(afterRefreshFailure.text.includes('automation'))
      assert.equal(afterRefreshFailure.liveAlertText, T19_LOAD_ERROR_DESC)
      assert.ok(!afterRefreshFailure.liveAlertText.includes('RAW_BACKGROUND_REFRESH_ENGLISH_ERROR_999'), 'live alert must never leak raw English message')
      assert.ok(!afterRefreshFailure.text.includes('RAW_BACKGROUND_REFRESH_ENGLISH_ERROR_999'), 'refresh error must never leak raw English message')
      assert.equal(afterRefreshFailure.routingReadCount, 3)
      assert.equal(afterRefreshFailure.pausedCount, 2)
      assert.equal(afterRefreshFailure.failedCount, 1)
    })
  })
})

test('T19 browser: tag manager distinguishes confirmed empty state from initial load error and recovers strictly via retry button without storage writes', async () => {
  await withIsolatedT19Session(async (session) => {
    await withManagedPage(session.context, async (page) => {
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })
      await resetLibraryState(page, { bookmarks: [], routingRules: [] })

      await page.goto(optionsUrl(session, '#tags'), { waitUntil: 'domcontentloaded' })
      await tagManagerState(page, 'empty').waitFor({ state: 'visible' })

      const emptyStateSnapshot = await page.evaluate(() => {
        const main = document.querySelector('#options-main')
        const metrics = [...main.querySelectorAll('[data-tag-metric]')].map((el) => (el.textContent || '').trim())
        return { metrics, text: main.textContent || '' }
      })
      assert.deepEqual(emptyStateSnapshot.metrics, ['0', '0', '0', '0'])
      assert.ok(emptyStateSnapshot.text.includes(T19_EMPTY_TITLE))
      assert.ok(emptyStateSnapshot.text.includes(T19_EMPTY_DESC))

      await keepNextEmptyStateGhost(page)
      await tagManagerState(page, 'empty').locator('button', { hasText: T19_EMPTY_ACTION_BOOKMARKS }).click()
      await page.waitForFunction(() => window.location.hash.startsWith('#bookmarks'))

      const keptGhost = page.locator('[data-kept-ghost] [data-tag-manager-state="empty"]')
      await keptGhost.waitFor({ state: 'attached' })
      await page.locator(`${DESKTOP_NAV} a[href="#tags"]`).click()
      await tagManagerState(page, 'empty').waitFor({ state: 'visible' })
      assert.equal(await keptGhost.count(), 1, 'the leaving copy and the live panel must exist together')

      // A second empty state inside the live panel is a real defect and must stay a strict failure.
      await page.evaluate(() => {
        const live = document.querySelector('#insights-tags-panel [data-tag-manager-state="empty"]')
        live.after(Object.assign(live.cloneNode(true), { id: 't19-duplicate' }))
      })
      await assert.rejects(tagManagerState(page, 'empty').waitFor({ state: 'visible' }), /strict mode violation/)
      await page.evaluate(() => document.getElementById('t19-duplicate').remove())
      await tagManagerState(page, 'empty').locator('button', { hasText: T19_EMPTY_ACTION_AI }).click()
      await page.waitForFunction(() => window.location.hash === '#ai')
      await page.locator('#options-main[data-section-key="ai"]').waitFor({ state: 'visible' })
      assert.equal(await keptGhost.count(), 1)
      assert.equal(await tagManagerState(page, 'empty').count(), 0, 'a leaving copy alone must never count as the panel')
      await page.evaluate(() => document.querySelector('[data-kept-ghost]').remove())

      // Seed real tagged bookmark and warm IDB migration BEFORE initial failure so recovery has zero storage writes.
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })
      await resetLibraryState(page, {
        bookmarks: [{ title: 'Recovered Bookmark', url: 'https://example.test/recovered', manualTags: ['recovered'] }],
        routingRules: []
      })
      await page.goto(optionsUrl(session, '#tags'), { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => {
        const badge = document.querySelector('#options-main [data-tag-list-badge="true"]')
        return badge && badge.textContent && badge.textContent.includes('1 个标签')
      })
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })

      await page.evaluate(() => {
        const storage = chrome.storage.local
        const origGet = storage.get.bind(storage)
        const origSet = storage.set.bind(storage)
        window.__t19FailRoutingRead = true
        window.__t19RecoveryWrites = 0
        window.__t19RecoveryStorageEvents = 0
        chrome.storage.onChanged.addListener(() => {
          if (!window.__t19FailRoutingRead) window.__t19RecoveryStorageEvents += 1
        })
        window.__t19RestoreStorageGet = () => {
          window.__t19FailRoutingRead = false
          storage.get = origGet
          storage.set = function trackedSet(...args) {
            window.__t19RecoveryWrites += 1
            return origSet(...args)
          }
        }
        storage.get = function failingGet(keys, callback) {
          const keyList = Array.isArray(keys)
            ? keys
            : typeof keys === 'string'
              ? [keys]
              : keys && typeof keys === 'object'
                ? Object.keys(keys)
                : []
          if (window.__t19FailRoutingRead && keyList.includes('curatorBookmarkRoutingRules')) {
            return Promise.reject(new Error('RAW_INTERNAL_ENGLISH_STORAGE_FAILURE_XYZ'))
          }
          return origGet(keys, callback)
        }
      })

      await page.locator(`${DESKTOP_NAV} a[href="#tags"]`).click()
      await tagManagerState(page, 'error').waitFor({ state: 'visible' })

      const errorSnapshot = await page.evaluate(() => {
        const main = document.querySelector('#options-main')
        const metrics = [...main.querySelectorAll('[data-tag-metric]')].map((el) => ({
          text: (el.textContent || '').trim(),
          ariaLabel: el.getAttribute('aria-label') || ''
        }))
        return {
          metrics,
          text: main.textContent || '',
          hasEmpty: Boolean(main.querySelector('[data-tag-manager-state="empty"]'))
        }
      })

      assert.equal(errorSnapshot.hasEmpty, false, 'initial load failure must never misreport empty state')
      assert.ok(errorSnapshot.text.includes(T19_LOAD_ERROR_TITLE))
      assert.ok(errorSnapshot.text.includes(T19_LOAD_ERROR_DESC))
      assert.ok(!errorSnapshot.text.includes('RAW_INTERNAL_ENGLISH_STORAGE_FAILURE_XYZ'), 'must never leak raw English error text')
      assert.ok(!errorSnapshot.text.includes(T19_EMPTY_TITLE))
      for (const m of errorSnapshot.metrics) {
        assert.equal(m.text, T19_LOADING_METRIC_PLACEHOLDER)
        assert.equal(m.ariaLabel, T19_LOADING_METRIC_ARIA)
      }

      await page.evaluate(() => window.__t19RestoreStorageGet())
      await tagManagerState(page, 'error').locator('button', { hasText: T19_LOAD_ERROR_RETRY }).click()
      await page.waitForFunction(() => {
        const badge = document.querySelector('#options-main [data-tag-list-badge="true"]')
        return badge && badge.textContent && badge.textContent.includes('1 个标签')
      })

      const recoveryResult = await page.evaluate(() => ({
        text: document.querySelector('#options-main')?.textContent || '',
        total: (document.querySelector('#options-main [data-tag-metric="total"]')?.textContent || '').trim(),
        writesDuringRecovery: window.__t19RecoveryWrites,
        storageEventsDuringRecovery: window.__t19RecoveryStorageEvents
      }))
      assert.equal(recoveryResult.total, '1')
      assert.ok(recoveryResult.text.includes('recovered'))
      assert.equal(recoveryResult.writesDuringRecovery, 0, 'recovery must be triggered solely by retry read without storage writes')
      assert.equal(recoveryResult.storageEventsDuringRecovery, 0, 'recovery must not rely on storage.onChanged')
    })
  })
})

test('T19 browser: reduced-motion theme switch applies synchronously without startViewTransition while normal mode invokes startViewTransition', async () => {
  await withIsolatedT19Session(async (session) => {
    await withManagedPage(session.context, async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-theme-mode-control').waitFor({ state: 'visible' })

      const hasStartViewTransition = await page.evaluate(() => {
        const supported = typeof document.startViewTransition === 'function'
        window.__t19VtCalls = 0
        window.__t19TransitioningEverSeen = false
        window.__t19SyncClickSnapshots = []
        const observer = new MutationObserver(() => {
          if (document.documentElement.hasAttribute('data-theme-transitioning')) {
            window.__t19TransitioningEverSeen = true
          }
        })
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-transitioning'] })
        window.addEventListener('click', (event) => {
          const radio = event.target instanceof Element
            ? event.target.closest('#options-theme-mode-control [role="radio"]')
            : null
          if (!radio) return
          window.__t19SyncClickSnapshots.push({
            option: radio.getAttribute('data-theme-option'),
            theme: document.documentElement.dataset.theme,
            transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
            vtCalls: window.__t19VtCalls
          })
        })
        if (supported) {
          const orig = document.startViewTransition.bind(document)
          document.startViewTransition = function wrappedStartViewTransition(...args) {
            window.__t19VtCalls += 1
            return orig(...args)
          }
        }
        return supported
      })
      assert.equal(hasStartViewTransition, true, 'target Ego Lite build must expose document.startViewTransition')

      await page.locator('#options-theme-mode-control [role="radio"]', { hasText: '亮色' }).click()
      const immediateLight = await page.evaluate(() => ({
        syncSnapshot: window.__t19SyncClickSnapshots.at(-1) ?? null,
        theme: document.documentElement.dataset.theme,
        transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
        transitioningEverSeen: window.__t19TransitioningEverSeen,
        vtCalls: window.__t19VtCalls
      }))
      assert.deepEqual(
        immediateLight.syncSnapshot,
        { option: 'light', theme: 'light', transitioning: false, vtCalls: 0 },
        'reduced-motion switch to light must apply synchronously in the click call stack'
      )
      assert.equal(immediateLight.theme, 'light')
      assert.equal(immediateLight.transitioning, false)
      assert.equal(immediateLight.transitioningEverSeen, false)
      assert.equal(immediateLight.vtCalls, 0)

      await page.locator('#options-theme-mode-control [role="radio"]', { hasText: '暗色' }).click()
      const immediateDark = await page.evaluate(() => ({
        syncSnapshot: window.__t19SyncClickSnapshots.at(-1) ?? null,
        theme: document.documentElement.dataset.theme,
        transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
        transitioningEverSeen: window.__t19TransitioningEverSeen,
        vtCalls: window.__t19VtCalls,
        reducedMedia: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      }))
      assert.equal(immediateDark.reducedMedia, true)
      assert.deepEqual(
        immediateDark.syncSnapshot,
        { option: 'dark', theme: 'dark', transitioning: false, vtCalls: 0 },
        'reduced-motion switch to dark must apply synchronously in the click call stack'
      )
      assert.equal(immediateDark.theme, 'dark')
      assert.equal(immediateDark.transitioning, false)
      assert.equal(immediateDark.transitioningEverSeen, false)
      assert.equal(immediateDark.vtCalls, 0, 'reduced motion must never invoke document.startViewTransition')

      // Verify inside a non-async page function that HTMLElement.click() updates theme before any microtask.
      const sameStackLight = await page.evaluate(clickThemeOptionSynchronously, 'light')
      assert.deepEqual(
        sameStackLight,
        { option: 'light', theme: 'light', transitioning: false, vtCalls: 0 },
        'reduced-motion click handler must commit light theme synchronously before any microtask'
      )
      await page.locator('#options-theme-mode-control [role="radio"][data-theme-option="light"][aria-checked="true"]').waitFor({ state: 'visible' })
      const sameStackDark = await page.evaluate(clickThemeOptionSynchronously, 'dark')
      assert.deepEqual(
        sameStackDark,
        { option: 'dark', theme: 'dark', transitioning: false, vtCalls: 0 },
        'reduced-motion click handler must commit dark theme synchronously before any microtask'
      )
      await page.locator('#options-theme-mode-control [role="radio"][data-theme-option="dark"][aria-checked="true"]').waitFor({ state: 'visible' })
      assert.equal(await page.evaluate(() => window.__t19TransitioningEverSeen), false)

      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.evaluate(() => {
        window.__t19VtCalls = 0
        window.__t19SyncClickSnapshots = []
      })

      await page.locator('#options-theme-mode-control [role="radio"]', { hasText: '亮色' }).click()
      await page.waitForFunction(() =>
        document.documentElement.dataset.theme === 'light' &&
        !document.documentElement.hasAttribute('data-theme-transitioning')
      )

      const normalResult = await page.evaluate(() => ({
        syncSnapshot: window.__t19SyncClickSnapshots.at(-1) ?? null,
        vtCalls: window.__t19VtCalls,
        theme: document.documentElement.dataset.theme,
        transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
        reducedMedia: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      }))
      assert.equal(normalResult.reducedMedia, false)
      assert.equal(normalResult.syncSnapshot?.option, 'light')
      assert.ok((normalResult.syncSnapshot?.vtCalls ?? 0) > 0, 'normal click must start view transition in click stack')
      assert.equal(normalResult.theme, 'light')
      assert.equal(normalResult.transitioning, false)
      assert.ok(normalResult.vtCalls > 0, `normal motion must invoke document.startViewTransition, got ${normalResult.vtCalls}`)
    })
  })
})

test('T19 browser: options section switch samples visible ghost frames, keeps zero overlap across Suspense replacement and rapid interruption, and skips ghost on keyboard/reduced-motion', async () => {
  await withIsolatedT19Session(async (session) => {
    await withManagedPage(session.context, async (page) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })

      await page.evaluate(() => {
        const origAnimate = Element.prototype.animate
        window.__t19AnimLog = []
        window.__t19OverlapViolations = []
        window.__t19GhostIntegrityViolations = []
        window.__t19MaxGhostCount = 0
        window.__t19VisibleGhostFrames = 0
        window.__t19GhostSeenCount = 0
        window.__t19SuspenseOutputWhileGhostVisible = false
        window.__t19SuspenseSectionWhileGhostVisible = false
        window.__t19InterruptedSwapClicks = 0
        window.__t19ObservedSectionKeys = []

        const recordSectionKey = () => {
          const key = document.querySelector('#options-main')?.dataset.sectionKey
          if (key && window.__t19ObservedSectionKeys.at(-1) !== key) {
            window.__t19ObservedSectionKeys.push(key)
          }
        }

        const desktopNav = document.querySelector('aside[aria-label="设置导航"]')
        desktopNav?.addEventListener('click', () => {
          if (
            document.querySelector('.options-section-ghost') ||
            document.documentElement.hasAttribute('data-section-swap')
          ) {
            window.__t19InterruptedSwapClicks += 1
          }
        }, true)

        Element.prototype.animate = function patchedAnimate(keyframes, options) {
          const isGhost = this.classList?.contains('options-section-ghost')
          const isPane = this.id === 'options-main'
          if (isGhost || isPane) {
            window.__t19AnimLog.push({
              target: isGhost ? 'ghost' : 'pane',
              keyframes,
              duration: typeof options === 'object' ? options.duration : options,
              delay: typeof options === 'object' ? (options.delay ?? 0) : 0
            })
          }
          return origAnimate.call(this, keyframes, options)
        }

        const inspectOverlapAndSuspense = () => {
          recordSectionKey()
          const ghosts = [...document.querySelectorAll('.options-section-ghost')]
          if (ghosts.length > window.__t19MaxGhostCount) {
            window.__t19MaxGhostCount = ghosts.length
          }
          const main = document.querySelector('#options-main')
          for (const ghost of ghosts) {
            window.__t19GhostSeenCount += 1
            const ghostStyle = getComputedStyle(ghost)
            const ghostOpacity = parseFloat(ghostStyle.opacity)
            if (ghost.inert !== true || ghost.getAttribute('aria-hidden') !== 'true' || ghostStyle.pointerEvents !== 'none') {
              window.__t19GhostIntegrityViolations.push({
                inert: ghost.inert,
                ariaHidden: ghost.getAttribute('aria-hidden'),
                pointerEvents: ghostStyle.pointerEvents
              })
            }
            if (main && ghostOpacity > 0.02) {
              const mainOpacity = parseFloat(getComputedStyle(main).opacity)
              if (main.querySelector(':scope > output')) {
                window.__t19SuspenseOutputWhileGhostVisible = true
              }
              if (window.__t19SuspenseOutputWhileGhostVisible && window.__t19HasArrivingSection()) {
                window.__t19SuspenseSectionWhileGhostVisible = true
              }
              if (mainOpacity > 0.02) {
                window.__t19OverlapViolations.push({ ghostOpacity, mainOpacity })
              }
            }
          }
          return ghosts.some((g) => parseFloat(getComputedStyle(g).opacity) > 0.02)
        }

        const mainEl = document.querySelector('#options-main')
        const mainObserver = new MutationObserver(() => {
          inspectOverlapAndSuspense()
        })
        if (mainEl) {
          mainObserver.observe(mainEl, { childList: true, attributes: true, attributeFilter: ['data-section-key'] })
        }
        window.__t19StopObservers = () => {
          window.__t19SamplerRunning = false
          mainObserver.disconnect()
        }

        const sample = () => {
          if (inspectOverlapAndSuspense()) {
            window.__t19VisibleGhostFrames += 1
          }
          if (window.__t19SamplerRunning) requestAnimationFrame(sample)
        }
        window.__t19SamplerRunning = true
        requestAnimationFrame(sample)
      })

      // Single switch into a lazy-loaded section with real Suspense fallback -> section swap during visible ghost.
      await page.evaluate(installSuspenseSwapHold, 'url-cleaner-title')
      const chunkIntercepted = await withRouteGate(page, '**/assets/UrlCleanerSection*.js', async (chunkGate) => {
        await page.locator(`${DESKTOP_NAV} a[href="#url-cleaner"]`).click()
        await page.waitForFunction(() => window.__t19SwapHold.held)
        const duringHold = await page.evaluate(() => ({
          sectionKey: document.querySelector('#options-main')?.dataset.sectionKey,
          hasFallback: Boolean(document.querySelector('#options-main > output')),
          hasGhost: Boolean(document.querySelector('.options-section-ghost')),
          hasArrivingSection: window.__t19HasArrivingSection()
        }))
        assert.deepEqual(duringHold, {
          sectionKey: 'url-cleaner',
          hasFallback: true,
          hasGhost: true,
          hasArrivingSection: false
        })
        chunkGate.release()

        await page.waitForFunction(() =>
          document.querySelector('#options-main')?.dataset.sectionKey === 'url-cleaner' &&
          window.__t19HasArrivingSection() &&
          document.querySelectorAll('.options-section-ghost').length === 0 &&
          !document.documentElement.hasAttribute('data-section-swap')
        )
        return chunkGate.interceptedCount() > 0
      })

      const singleSwitch = await page.evaluate(() => ({
        animLog: [...window.__t19AnimLog],
        overlapViolations: [...window.__t19OverlapViolations],
        ghostIntegrityViolations: [...window.__t19GhostIntegrityViolations],
        visibleGhostFrames: window.__t19VisibleGhostFrames,
        suspenseOutputWhileGhostVisible: window.__t19SuspenseOutputWhileGhostVisible,
        suspenseSectionWhileGhostVisible: window.__t19SuspenseSectionWhileGhostVisible,
        swapHold: window.__t19SwapHold,
        maxGhostCount: window.__t19MaxGhostCount,
        ghostCountAfter: document.querySelectorAll('.options-section-ghost').length,
        hasSwapAttr: document.documentElement.hasAttribute('data-section-swap'),
        paneOpacity: parseFloat(getComputedStyle(document.querySelector('#options-main')).opacity)
      }))

      assert.equal(chunkIntercepted, true, 'lazy UrlCleanerSection chunk must be intercepted for Suspense verification')
      assert.ok(singleSwitch.visibleGhostFrames >= 1, `must sample >= 1 visible ghost frame, got ${singleSwitch.visibleGhostFrames}`)
      assert.equal(singleSwitch.suspenseOutputWhileGhostVisible, true, 'Suspense fallback must render during visible ghost window')
      assert.equal(singleSwitch.suspenseSectionWhileGhostVisible, true, 'Suspense section swap must complete during visible ghost window with zero overlap')
      assert.deepEqual(singleSwitch.swapHold, { held: true, released: true, heldTimers: 1 })
      assert.equal(singleSwitch.ghostCountAfter, 0)
      assert.equal(singleSwitch.hasSwapAttr, false)
      assert.equal(singleSwitch.paneOpacity, 1)
      assert.equal(singleSwitch.ghostIntegrityViolations.length, 0, `ghost integrity violation: ${JSON.stringify(singleSwitch.ghostIntegrityViolations)}`)
      assert.equal(singleSwitch.overlapViolations.length, 0, `ghost/incoming overlap detected: ${JSON.stringify(singleSwitch.overlapViolations)}`)
      assert.ok(singleSwitch.maxGhostCount <= 1, `at most 1 ghost at a time, got ${singleSwitch.maxGhostCount}`)

      const ghostAnim = singleSwitch.animLog.find((entry) => entry.target === 'ghost')
      const paneAnim = singleSwitch.animLog.find((entry) => entry.target === 'pane')
      assert.ok(ghostAnim && paneAnim, 'normal pointer switch must animate ghost fade-out and incoming pane fade-in')
      assert.ok(paneAnim.delay >= ghostAnim.duration, `incoming delay (${paneAnim.delay}) must be >= ghost duration (${ghostAnim.duration})`)

      // Rapid consecutive switches that genuinely interrupt an in-flight swap.
      await page.evaluate(() => {
        window.__t19AnimLog = []
        window.__t19OverlapViolations = []
        window.__t19GhostIntegrityViolations = []
        window.__t19MaxGhostCount = 0
        window.__t19VisibleGhostFrames = 0
        window.__t19InterruptedSwapClicks = 0
        window.__t19ObservedSectionKeys = []
      })

      await page.evaluate(() => {
        const nav = document.querySelector('aside[aria-label="设置导航"]')
        const clickHref = (href) => {
          const link = nav.querySelector(`a[href="${href}"]`)
          link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        }
        clickHref('#rules')
        requestAnimationFrame(() => {
          clickHref('#tags')
          requestAnimationFrame(() => {
            clickHref('#general')
          })
        })
      })

      await page.waitForFunction(() =>
        document.querySelector('#options-main')?.dataset.sectionKey === 'general' &&
        document.querySelectorAll('.options-section-ghost').length === 0 &&
        !document.documentElement.hasAttribute('data-section-swap') &&
        parseFloat(getComputedStyle(document.querySelector('#options-main')).opacity) === 1
      )

      const rapidSwitch = await page.evaluate(() => ({
        overlapViolations: [...window.__t19OverlapViolations],
        ghostIntegrityViolations: [...window.__t19GhostIntegrityViolations],
        visibleGhostFrames: window.__t19VisibleGhostFrames,
        interruptedSwapClicks: window.__t19InterruptedSwapClicks,
        observedSectionKeys: [...window.__t19ObservedSectionKeys],
        maxGhostCount: window.__t19MaxGhostCount,
        ghostCountAfter: document.querySelectorAll('.options-section-ghost').length,
        hasSwapAttr: document.documentElement.hasAttribute('data-section-swap'),
        sectionKey: document.querySelector('#options-main')?.dataset.sectionKey
      }))

      assert.equal(rapidSwitch.sectionKey, 'general')
      assert.ok(rapidSwitch.interruptedSwapClicks >= 1, `rapid clicks must interrupt an active swap, got ${rapidSwitch.interruptedSwapClicks}`)
      assert.ok(rapidSwitch.observedSectionKeys.includes('rules'), `missing intermediate key rules in ${JSON.stringify(rapidSwitch.observedSectionKeys)}`)
      assert.ok(rapidSwitch.observedSectionKeys.includes('tags'), `missing intermediate key tags in ${JSON.stringify(rapidSwitch.observedSectionKeys)}`)
      assert.equal(rapidSwitch.observedSectionKeys.at(-1), 'general')
      assert.ok(rapidSwitch.visibleGhostFrames >= 1, `rapid switch must sample >= 1 visible ghost frame, got ${rapidSwitch.visibleGhostFrames}`)
      assert.equal(rapidSwitch.ghostCountAfter, 0)
      assert.equal(rapidSwitch.hasSwapAttr, false)
      assert.ok(rapidSwitch.maxGhostCount <= 1, `rapid switch mounted multiple ghosts: ${rapidSwitch.maxGhostCount}`)
      assert.equal(rapidSwitch.ghostIntegrityViolations.length, 0)
      assert.equal(rapidSwitch.overlapViolations.length, 0, `rapid switch overlap: ${JSON.stringify(rapidSwitch.overlapViolations)}`)

      await page.evaluate(() => {
        window.__t19AnimLog = []
        window.__t19GhostSeenCount = 0
      })
      await page.locator(`${DESKTOP_NAV} a[href="#backup"]`).focus()
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.querySelector('#options-main')?.dataset.sectionKey === 'backup')
      const keyboardSwitch = await page.evaluate(() => ({
        ghostAnims: window.__t19AnimLog.filter((e) => e.target === 'ghost').length,
        ghostSeen: window.__t19GhostSeenCount,
        ghostCountAfter: document.querySelectorAll('.options-section-ghost').length
      }))
      assert.equal(keyboardSwitch.ghostAnims, 0, 'keyboard section switch must not create ghost')
      assert.equal(keyboardSwitch.ghostSeen, 0)
      assert.equal(keyboardSwitch.ghostCountAfter, 0)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.evaluate(() => {
        window.__t19AnimLog = []
        window.__t19GhostSeenCount = 0
      })
      await page.locator(`${DESKTOP_NAV} a[href="#general"]`).click()
      await page.waitForFunction(() => document.querySelector('#options-main')?.dataset.sectionKey === 'general')
      const reducedSwitch = await page.evaluate(() => {
        window.__t19StopObservers()
        return {
          ghostAnims: window.__t19AnimLog.filter((e) => e.target === 'ghost').length,
          ghostSeen: window.__t19GhostSeenCount,
          ghostCountAfter: document.querySelectorAll('.options-section-ghost').length
        }
      })
      assert.equal(reducedSwitch.ghostAnims, 0, 'reduced-motion section switch must not create ghost')
      assert.equal(reducedSwitch.ghostSeen, 0)
      assert.equal(reducedSwitch.ghostCountAfter, 0)
    })
  })
})
