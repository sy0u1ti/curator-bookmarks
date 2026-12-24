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
import { withIsolatedT19Session } from './t19-browser-harness.mjs'

const DESKTOP_NAV = 'aside[aria-label="设置导航"]'

async function resetLibraryState(page, spec) {
  await page.evaluate(async (config) => {
    const token = `t19-seed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const beginResp = await chrome.runtime.sendMessage({
      type: 'curator:suppress-auto-bookmark-mutations',
      action: 'begin',
      token,
      reason: 't19-test-seed',
      ttlMs: 30_000,
      suppressRemovalCleanup: true
    })
    if (!beginResp?.ok) throw new Error(`Failed to begin auto-mutation suppression: ${JSON.stringify(beginResp)}`)
    try {
      const tree = await chrome.bookmarks.getTree()
      for (const root of tree) {
        for (const bar of root.children ?? []) {
          for (const child of [...(bar.children ?? [])]) {
            await chrome.bookmarks.removeTree(child.id)
          }
        }
      }

      const records = {}
      const now = Date.now()
      for (const item of config.bookmarks ?? []) {
        const created = await chrome.bookmarks.create({
          parentId: '1',
          title: item.title,
          url: item.url
        })
        if (item.manualTags?.length || item.aiTags?.length) {
          records[created.id] = {
            schemaVersion: 1,
            bookmarkId: created.id,
            url: item.url,
            normalizedUrl: item.url,
            duplicateKey: item.url,
            title: item.title,
            path: '书签栏',
            summary: '',
            contentType: 'article',
            topics: [],
            tags: item.aiTags ?? [],
            manualTags: item.manualTags ?? [],
            manualUpdatedAt: item.manualTags?.length ? now : undefined,
            aliases: [],
            confidence: 0.9,
            source: item.aiTags?.length ? 'ai_naming' : 'manual',
            model: 'test-model',
            extraction: { status: 'ok', source: 'test', warnings: [] },
            generatedAt: now,
            updatedAt: now
          }
        }
      }

      await new Promise((resolve, reject) => {
        const req = indexedDB.deleteDatabase('curatorData')
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error || new Error('Failed to delete curatorData IDB'))
        req.onblocked = () => resolve()
      })

      await chrome.storage.local.set({
        curatorBookmarkTagIndex: { version: 1, updatedAt: now, records },
        curatorBookmarkRoutingRules: config.routingRules ?? []
      })
    } finally {
      await chrome.runtime.sendMessage({
        type: 'curator:suppress-auto-bookmark-mutations',
        action: 'end',
        token
      })
    }
  }, spec)
}

function optionsUrl(session, hash) {
  return `${session.extensionBaseUrl}/src/options/options.html${hash}`
}

test('T19 browser: tag manager avoids flash-0 during suspended initial load, populates accurately, and preserves counts across silent refresh', async () => {
  await withIsolatedT19Session(async (session) => {
    const page = await session.context.newPage()
    try {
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
        let pendingGates = []
        let pausedCount = 0

        window.__t19PauseNextRoutingRead = () => {
          pauseRoutingReads = true
        }
        window.__t19GetPausedCount = () => pausedCount
        window.__t19ReleaseTagsLoad = () => {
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
          const loadingCard = Boolean(main.querySelector('[data-tag-manager-state="loading"]'))
          const emptyCard = Boolean(main.querySelector('[data-tag-manager-state="empty"]'))
          const errorCard = Boolean(main.querySelector('[data-tag-manager-state="error"]'))
          window.__t19Samples.push({
            source,
            metrics,
            badgeText,
            loadingCard,
            emptyCard,
            errorCard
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
      await page.locator('[data-tag-manager-state="loading"]').waitFor({ state: 'visible' })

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
        const samples = [...window.__t19Samples]
        return { metrics, badgeText, bodyText, skeletonLabel, samples }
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

      assert.ok(preReleaseCheck.samples.length > 0, 'must collect mutation/rAF samples during initial load')
      for (const sample of preReleaseCheck.samples) {
        assert.equal(sample.emptyCard, false, `empty state flashed during ${sample.source}`)
        assert.equal(sample.errorCard, false, `error state flashed during ${sample.source}`)
        if (sample.badgeText !== null) {
          assert.ok(!sample.badgeText.includes('0 个标签'), `badge flashed 0 个标签 during ${sample.source}: ${sample.badgeText}`)
          assert.equal(sample.badgeText, T19_LOADING_BADGE_PLACEHOLDER)
        }
        for (const m of sample.metrics) {
          assert.notEqual(m.text, '0', `metric ${m.key} flashed 0 during ${sample.source}`)
          assert.equal(m.text, T19_LOADING_METRIC_PLACEHOLDER)
        }
      }

      await page.evaluate(() => {
        window.__t19StopSampling()
        window.__t19ReleaseTagsLoad()
      })

      await page.waitForFunction(() => {
        const badge = document.querySelector('#options-main [data-tag-list-badge="true"]')
        return badge && badge.textContent && badge.textContent.includes('3 个标签')
      })

      const loadedMetrics = await page.evaluate(() => {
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
        const text = main.textContent || ''
        return { metrics, text }
      })

      assert.equal(loadedMetrics.metrics.total.text, '3')
      assert.equal(loadedMetrics.metrics.tagged.text, '2')
      assert.equal(loadedMetrics.metrics.manual.text, '1')
      assert.equal(loadedMetrics.metrics.ai.text, '1')
      assert.equal(loadedMetrics.metrics.total.ariaLabel, null)
      assert.ok(loadedMetrics.text.includes('frontend'))
      assert.ok(loadedMetrics.text.includes('architecture'))
      assert.ok(loadedMetrics.text.includes('automation'))

      const beforeRefreshCount = await page.evaluate(() => {
        window.__t19PauseNextRoutingRead()
        return window.__t19GetPausedCount()
      })
      await page.locator('#options-main button', { hasText: '刷新' }).click()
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
        return { metrics, badgeText }
      })
      assert.equal(duringSilentRefresh.metrics.total, '3', 'silent refresh must keep real total count')
      assert.equal(duringSilentRefresh.metrics.tagged, '2', 'silent refresh must keep real tagged count')
      assert.equal(duringSilentRefresh.badgeText, '3 个标签', 'silent refresh must not revert badge to placeholder')

      await page.evaluate(() => window.__t19ReleaseTagsLoad())
      await page.locator('#options-main button', { hasText: '刷新' }).waitFor({ state: 'visible' })
    } finally {
      await page.close()
    }
  })
})

test('T19 browser: tag manager distinguishes confirmed empty state (with navigation actions) from initial load error (with retry recovery)', async () => {
  await withIsolatedT19Session(async (session) => {
    const page = await session.context.newPage()
    try {
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })
      await resetLibraryState(page, { bookmarks: [], routingRules: [] })

      await page.goto(optionsUrl(session, '#tags'), { waitUntil: 'domcontentloaded' })
      await page.locator('[data-tag-manager-state="empty"]').waitFor({ state: 'visible' })

      const emptyStateSnapshot = await page.evaluate(() => {
        const main = document.querySelector('#options-main')
        const metrics = [...main.querySelectorAll('[data-tag-metric]')].map((el) => (el.textContent || '').trim())
        return { metrics, text: main.textContent || '' }
      })
      assert.deepEqual(emptyStateSnapshot.metrics, ['0', '0', '0', '0'])
      assert.ok(emptyStateSnapshot.text.includes(T19_EMPTY_TITLE))
      assert.ok(emptyStateSnapshot.text.includes(T19_EMPTY_DESC))

      await page.locator('[data-tag-manager-state="empty"] button', { hasText: T19_EMPTY_ACTION_BOOKMARKS }).click()
      await page.waitForFunction(() => window.location.hash.startsWith('#bookmarks'))

      await page.locator(`${DESKTOP_NAV} a[href="#tags"]`).click()
      await page.locator('[data-tag-manager-state="empty"]').waitFor({ state: 'visible' })
      await page.locator('[data-tag-manager-state="empty"] button', { hasText: T19_EMPTY_ACTION_AI }).click()
      await page.waitForFunction(() => window.location.hash === '#ai')

      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })

      await page.evaluate(() => {
        const storage = chrome.storage.local
        const origGet = storage.get.bind(storage)
        window.__t19FailRoutingRead = true
        window.__t19RestoreStorageGet = () => {
          window.__t19FailRoutingRead = false
          storage.get = origGet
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
      await page.locator('[data-tag-manager-state="error"]').waitFor({ state: 'visible' })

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
      await resetLibraryState(page, {
        bookmarks: [{ title: 'Recovered Bookmark', url: 'https://example.test/recovered', manualTags: ['recovered'] }],
        routingRules: []
      })
      await page.locator('[data-tag-manager-state="error"] button', { hasText: T19_LOAD_ERROR_RETRY }).click()
      await page.waitForFunction(() => {
        const badge = document.querySelector('#options-main [data-tag-list-badge="true"]')
        return badge && badge.textContent && badge.textContent.includes('1 个标签')
      })

      const recoveredText = await page.locator('#options-main').textContent()
      assert.ok(recoveredText.includes('recovered'))
    } finally {
      await page.close()
    }
  })
})

test('T19 browser: reduced-motion theme switch skips startViewTransition cleanly while normal mode switches normally', async () => {
  await withIsolatedT19Session(async (session) => {
    const page = await session.context.newPage()
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-theme-mode-control').waitFor({ state: 'visible' })

      await page.evaluate(() => {
        window.__t19VtCalls = 0
        if (typeof document.startViewTransition === 'function') {
          const orig = document.startViewTransition.bind(document)
          document.startViewTransition = function wrappedStartViewTransition(...args) {
            window.__t19VtCalls += 1
            return orig(...args)
          }
        }
      })

      await page.locator('#options-theme-mode-control [role="radio"]', { hasText: '亮色' }).click()
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
      await page.locator('#options-theme-mode-control [role="radio"]', { hasText: '暗色' }).click()
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')

      const reducedResult = await page.evaluate(() => ({
        vtCalls: window.__t19VtCalls,
        theme: document.documentElement.dataset.theme,
        transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
        reducedMedia: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      }))
      assert.equal(reducedResult.reducedMedia, true)
      assert.equal(reducedResult.vtCalls, 0, 'reduced motion must never invoke document.startViewTransition')
      assert.equal(reducedResult.theme, 'dark')
      assert.equal(reducedResult.transitioning, false)

      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.evaluate(() => {
        window.__t19VtCalls = 0
      })

      await page.locator('#options-theme-mode-control [role="radio"]', { hasText: '亮色' }).click()
      await page.waitForFunction(() =>
        document.documentElement.dataset.theme === 'light' &&
        !document.documentElement.hasAttribute('data-theme-transitioning')
      )

      const normalResult = await page.evaluate(() => ({
        vtCalls: window.__t19VtCalls,
        hasApi: typeof document.startViewTransition === 'function',
        theme: document.documentElement.dataset.theme,
        transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
        reducedMedia: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      }))
      assert.equal(normalResult.reducedMedia, false)
      assert.equal(normalResult.theme, 'light')
      assert.equal(normalResult.transitioning, false)
      if (normalResult.hasApi) {
        assert.ok(normalResult.vtCalls >= 1, 'normal motion should use document.startViewTransition when supported')
      }
    } finally {
      await page.close()
    }
  })
})

test('T19 browser: options section switch prevents ghost/incoming overlap, isolates inert ghost, cleans up rapid switches, and skips ghost on keyboard/reduced-motion', async () => {
  await withIsolatedT19Session(async (session) => {
    const page = await session.context.newPage()
    try {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.goto(optionsUrl(session, '#general'), { waitUntil: 'domcontentloaded' })
      await page.locator('#options-main[data-section-key="general"]').waitFor({ state: 'visible' })

      await page.evaluate(() => {
        const origAnimate = Element.prototype.animate
        window.__t19AnimLog = []
        window.__t19OverlapViolations = []
        window.__t19GhostIntegrityViolations = []
        window.__t19MaxGhostCount = 0
        window.__t19GhostSeenCount = 0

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

        const sample = () => {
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
              if (mainOpacity > 0.02) {
                window.__t19OverlapViolations.push({ ghostOpacity, mainOpacity })
              }
            }
          }
          if (window.__t19SamplerRunning) requestAnimationFrame(sample)
        }
        window.__t19SamplerRunning = true
        requestAnimationFrame(sample)
      })

      await page.locator(`${DESKTOP_NAV} a[href="#backup"]`).click()
      await page.waitForFunction(() =>
        document.querySelector('#options-main')?.dataset.sectionKey === 'backup' &&
        document.querySelectorAll('.options-section-ghost').length === 0 &&
        !document.documentElement.hasAttribute('data-section-swap')
      )

      const singleSwitch = await page.evaluate(() => ({
        animLog: [...window.__t19AnimLog],
        overlapViolations: [...window.__t19OverlapViolations],
        ghostIntegrityViolations: [...window.__t19GhostIntegrityViolations],
        maxGhostCount: window.__t19MaxGhostCount,
        ghostCountAfter: document.querySelectorAll('.options-section-ghost').length,
        hasSwapAttr: document.documentElement.hasAttribute('data-section-swap'),
        paneOpacity: parseFloat(getComputedStyle(document.querySelector('#options-main')).opacity)
      }))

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

      await page.evaluate(() => {
        window.__t19AnimLog = []
        window.__t19OverlapViolations = []
        window.__t19GhostIntegrityViolations = []
        window.__t19MaxGhostCount = 0
      })

      await page.locator(`${DESKTOP_NAV} a[href="#rules"]`).click()
      await page.locator(`${DESKTOP_NAV} a[href="#tags"]`).click()
      await page.locator(`${DESKTOP_NAV} a[href="#general"]`).click()
      await page.waitForFunction(() =>
        document.querySelector('#options-main')?.dataset.sectionKey === 'general' &&
        document.querySelectorAll('.options-section-ghost').length === 0 &&
        !document.documentElement.hasAttribute('data-section-swap') &&
        parseFloat(getComputedStyle(document.querySelector('#options-main')).opacity) === 1
      )

      const rapidSwitch = await page.evaluate(() => ({
        overlapViolations: [...window.__t19OverlapViolations],
        ghostIntegrityViolations: [...window.__t19GhostIntegrityViolations],
        maxGhostCount: window.__t19MaxGhostCount,
        ghostCountAfter: document.querySelectorAll('.options-section-ghost').length,
        hasSwapAttr: document.documentElement.hasAttribute('data-section-swap'),
        sectionKey: document.querySelector('#options-main')?.dataset.sectionKey
      }))
      assert.equal(rapidSwitch.sectionKey, 'general')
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
        window.__t19SamplerRunning = false
        return {
          ghostAnims: window.__t19AnimLog.filter((e) => e.target === 'ghost').length,
          ghostSeen: window.__t19GhostSeenCount,
          ghostCountAfter: document.querySelectorAll('.options-section-ghost').length
        }
      })
      assert.equal(reducedSwitch.ghostAnims, 0, 'reduced-motion section switch must not create ghost')
      assert.equal(reducedSwitch.ghostSeen, 0)
      assert.equal(reducedSwitch.ghostCountAfter, 0)
    } finally {
      await page.close()
    }
  })
})
