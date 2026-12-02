import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'search-status-batch-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 860 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
  })
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkContentSnapshotSettings: {
        version: 1,
        enabled: true,
        autoCaptureOnBookmarkCreate: false,
        saveFullText: true,
        fullTextSearchEnabled: true,
        localOnlyNoAiUpload: false
      }
    })
    const tree = await chrome.bookmarks.getTree()
    const bar = tree[0]?.children?.[0]
    const folder = await chrome.bookmarks.create({ parentId: bar.id, title: '五维验收' })
    const bSnap = await chrome.bookmarks.create({ parentId: folder.id, title: 'Snap Guide', url: 'https://snap.example.com/guide' })
    const bClip = await chrome.bookmarks.create({ parentId: folder.id, title: 'Clip Guide', url: 'https://clip.example.com/article' })
    const bPlain = await chrome.bookmarks.create({ parentId: folder.id, title: 'Plain Note Guide', url: 'https://plain.example.com/note' })
    const bRem = await chrome.bookmarks.create({ parentId: folder.id, title: 'Reminder Guide', url: 'https://rem.example.com/task' })
    const bDup1 = await chrome.bookmarks.create({ parentId: folder.id, title: 'Dup Alpha', url: 'https://dup.example.com/doc' })
    const bDup2 = await chrome.bookmarks.create({ parentId: folder.id, title: 'Dup Beta', url: 'https://dup.example.com/doc?utm_source=feed&fbclid=xyz' })
    const bBroken = await chrome.bookmarks.create({ parentId: folder.id, title: 'Broken Guide', url: 'https://broken.example.com/dead' })
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkTagIndex: {
        version: 1,
        updatedAt: now,
        records: {
          [bClip.id]: {
            bookmarkId: bClip.id,
            url: bClip.url,
            manualTags: ['reading'],
            aiTags: [],
            topics: [],
            aliases: [],
            summary: '',
            notes: '> 这是真实的网页划词金句\nhttps://clip.example.com/article#:~:text=quote\n\n附带随手笔记',
            contentType: '',
            source: 'manual',
            updatedAt: now
          },
          [bPlain.id]: {
            bookmarkId: bPlain.id,
            url: bPlain.url,
            manualTags: [],
            aiTags: [],
            topics: [],
            aliases: [],
            summary: '',
            notes: '仅手写备注，没有划词摘录',
            contentType: '',
            source: 'manual',
            updatedAt: now
          }
        }
      },
      curatorBookmarkContentSnapshotIndex: {
        version: 1,
        updatedAt: now,
        records: {
          [bSnap.id]: {
            snapshotId: 'snap-1',
            bookmarkId: bSnap.id,
            url: bSnap.url,
            title: bSnap.title,
            summary: '离线摘要内容',
            headings: ['概览'],
            canonicalUrl: '',
            finalUrl: bSnap.url,
            contentType: 'article',
            source: 'page',
            extractionStatus: 'ok',
            extractedAt: now,
            hasFullText: true,
            fullTextBytes: 128,
            fullTextStorage: 'local',
            fullText: '本地快照正文',
            warnings: []
          }
        }
      },
      curatorBookmarkRemindersState: {
        version: 1,
        updatedAt: now,
        items: [
          {
            id: 'rem-1',
            bookmarkId: bRem.id,
            title: bRem.title,
            url: bRem.url,
            note: '今晚回看',
            remindAt: now + 3600_000,
            status: 'pending',
            notifiedAt: null,
            completedAt: null,
            createdAt: now,
            updatedAt: now
          }
        ]
      },
      curatorBookmarkDetectionHistory: {
        version: 2,
        runs: [
          {
            runId: 'run-1',
            completedAt: now,
            scope: { mode: 'all' },
            results: [{ id: bBroken.id, title: bBroken.title, url: bBroken.url, path: '书签栏 / 五维验收', status: 'failed', streak: 2 }],
            newResults: [],
            recoveredResults: [],
            summary: { totalAbnormal: 1, newCount: 0, persistentCount: 1, recoveredCount: 0, reviewCount: 0, failedCount: 1 }
          }
        ]
      }
    })
    return { bSnap, bClip, bPlain, bRem, bDup1, bDup2, bBroken }
  })

  const errors = []
  const attach = (p, label) => {
    p.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
        errors.push(`${label} console: ${msg.text()}`)
      }
    })
    p.on('pageerror', (err) => errors.push(`${label} pageerror: ${err.message}`))
  }

  const installTabGroupShim = async (page) => {
    await page.addInitScript(() => {
      let nextTabId = 900
      window.__batchGroupLog = { created: [], grouped: [], updatedGroups: [] }
      if (typeof chrome !== 'undefined' && chrome.permissions) {
        const origContains = chrome.permissions.contains.bind(chrome.permissions)
        const origRequest = chrome.permissions.request.bind(chrome.permissions)
        chrome.permissions.contains = (perms, cb) => {
          if (Array.isArray(perms?.permissions) && perms.permissions.includes('tabGroups')) {
            if (cb) { cb(true); return }
            return Promise.resolve(true)
          }
          return origContains(perms, cb)
        }
        chrome.permissions.request = (perms, cb) => {
          if (Array.isArray(perms?.permissions) && perms.permissions.includes('tabGroups')) {
            if (cb) { cb(true); return }
            return Promise.resolve(true)
          }
          return origRequest(perms, cb)
        }
      }
      if (typeof chrome !== 'undefined' && chrome.tabs) {
        chrome.tabs.create = (props, cb) => {
          const tab = { id: ++nextTabId, url: props?.url || '' }
          window.__batchGroupLog.created.push(props?.url || '')
          if (cb) { cb(tab); return }
          return Promise.resolve(tab)
        }
        chrome.tabs.group = (opts, cb) => {
          window.__batchGroupLog.grouped.push([...(opts?.tabIds || [])])
          if (cb) { cb(77); return }
          return Promise.resolve(77)
        }
      }
      if (typeof chrome !== 'undefined' && chrome.tabGroups) {
        chrome.tabGroups.update = (groupId, opts, cb) => {
          window.__batchGroupLog.updatedGroups.push({ groupId, title: opts?.title || '' })
          if (cb) { cb({ id: groupId, title: opts?.title || '' }); return }
          return Promise.resolve({ id: groupId, title: opts?.title || '' })
        }
      }
    })
  }

  // 1. Popup (800px / 380px / 320px)
  const popup = await context.newPage()
  attach(popup, 'popup')
  await installTabGroupShim(popup)
  await popup.setViewportSize({ width: 800, height: 640 })
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popup.locator('#search-input').waitFor({ state: 'visible', timeout: 10_000 })

  const checkStatusPill = async (filter, expectedTitles, forbiddenTitle) => {
    await popup.locator('#search-input').fill('')
    await popup.locator('#search-help-toggle').click()
    await popup.locator(`[data-status-filter-pill="${filter}"]`).waitFor({ state: 'visible', timeout: 5_000 })
    await popup.locator(`[data-status-filter-pill="${filter}"]`).click()
    await popup.waitForFunction(
      (titles) => {
        const rows = [...document.querySelectorAll('#popup-search-results [data-bookmark-id]')]
        const text = rows.map((el) => el.textContent || '').join(' ')
        return rows.length === titles.length && titles.every((t) => text.includes(t))
      },
      expectedTitles,
      { timeout: 6_000 }
    )
    if (forbiddenTitle) {
      const listText = await popup.locator('#popup-search-results').textContent()
      assert.equal(listText?.includes(forbiddenTitle), false, `Filter ${filter} must not match ${forbiddenTitle}`)
    }
  }

  await checkStatusPill('snapshot', ['Snap Guide'])
  await checkStatusPill('highlights', ['Clip Guide'], 'Plain Note Guide')
  await checkStatusPill('reminder', ['Reminder Guide'])
  await checkStatusPill('duplicate', ['Dup Alpha', 'Dup Beta'])
  await checkStatusPill('broken', ['Broken Guide'])
  await popup.locator('#popup-activity #search-chips [data-search-chip-value="broken"]').waitFor({ state: 'attached', timeout: 5_000 })
  assert.equal(await popup.locator('#search-chips [data-search-chip-value="broken"]').count(), 1, 'is:broken chip must render once, in the island')

  // Verify synonym query activates status pill and clicking it clears instead of duplicating
  await popup.locator('#search-input').fill('has:broken')
  await popup.waitForFunction(
    () => document.querySelectorAll('#popup-search-results [data-bookmark-id]').length === 1,
    undefined,
    { timeout: 6_000 }
  )
  await popup.locator('#search-help-toggle').click()
  const brokenPill = popup.locator('[data-status-filter-pill="broken"]')
  await brokenPill.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await brokenPill.getAttribute('aria-pressed'), 'true', 'Synonym has:broken must activate broken pill')
  await brokenPill.click()
  await popup.waitForFunction(
    () => (document.getElementById('search-input')?.value || '').trim() === '',
    undefined,
    { timeout: 5_000 }
  )

  // Verify -is:broken excludes Broken Guide
  await popup.locator('#search-input').fill('-is:broken')
  await popup.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('#popup-search-results [data-bookmark-id]')]
      const text = rows.map((el) => el.textContent || '').join(' ')
      return rows.length === 6 && !text.includes('Broken Guide')
    },
    undefined,
    { timeout: 6_000 }
  )

  // Filter is:duplicate -> enter multi-select -> select all -> press G to open in tab group & click read-later
  await popup.locator('#search-input').fill('is:duplicate')
  await popup.waitForFunction(
    () => document.querySelectorAll('#popup-search-results [data-bookmark-id]').length === 2,
    undefined,
    { timeout: 6_000 }
  )
  await popup.locator('#popup-selection-mode-toggle').click()
  await popup.locator('#popup-selection-dock').waitFor({ state: 'visible', timeout: 5_000 })
  await popup.locator('#popup-selection-toggle-all').click()
  await popup.waitForFunction(
    () => (document.getElementById('popup-selection-dock')?.textContent || '').includes('2'),
    undefined,
    { timeout: 3_000 }
  )
  await popup.evaluate(() => (document.activeElement)?.blur?.())
  await popup.keyboard.press('g')
  await popup.waitForFunction(
    () => (window.__batchGroupLog?.grouped?.length || 0) === 1,
    undefined,
    { timeout: 5_000 }
  )
  const groupLog = await popup.evaluate(() => window.__batchGroupLog)
  assert.equal(groupLog.created.length, 2, 'Pressing G must open both selected duplicate tabs')
  assert.equal(groupLog.grouped[0].length, 2, 'Both opened tabs must be grouped into one Chrome tab group')

  // Repeated G keydown events (key held down) must be ignored
  await popup.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', repeat: true, bubbles: true, cancelable: true }))
  })
  await popup.waitForTimeout(120)
  const groupLogAfterRepeat = await popup.evaluate(() => window.__batchGroupLog)
  assert.equal(groupLogAfterRepeat.grouped.length, 1, 'Repeated G keydown must not create duplicate tab groups')

  await popup.locator('#popup-selection-read-later').click()
  await popup.waitForTimeout(200)
  const rlUrls = await worker.evaluate(async () => {
    const data = await chrome.storage.local.get('curatorBookmarkReadLaterQueue')
    return (data?.curatorBookmarkReadLaterQueue?.items || []).map((i) => i.url)
  })
  assert.ok(rlUrls.includes('https://dup.example.com/doc'), `Batch read-later must persist URL, got ${JSON.stringify(rlUrls)}`)

  // Single-row dock check at Popup 800px
  const popupDockLayout = await popup.evaluate(() => {
    const dock = document.getElementById('popup-selection-dock')
    const buttons = [...(dock?.querySelectorAll('button') || [])]
    const tops = buttons.map((b) => Math.round(b.getBoundingClientRect().top))
    return {
      dockOverflow: dock ? dock.scrollWidth > dock.clientWidth + 1 : true,
      maxDelta: tops.length ? Math.max(...tops) - Math.min(...tops) : 0
    }
  })
  assert.equal(popupDockLayout.dockOverflow, false, 'Popup 800px dock must have 0px overflow')
  assert.ok(popupDockLayout.maxDelta <= 4, `Popup 800px dock buttons must stay on one row, delta=${popupDockLayout.maxDelta}`)
  await popup.close()

  // 2. Sidepanel responsive narrow widths (390px / 360px / 320px): 0px overflow + single-row icon dock
  const sp = await context.newPage()
  attach(sp, 'sidepanel')
  await sp.setViewportSize({ width: 390, height: 820 })
  await sp.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await sp.locator('#search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await sp.locator('#popup-selection-mode-toggle').click()
  await sp.locator('#popup-selection-dock').waitFor({ state: 'visible', timeout: 5_000 })
  await sp.locator('#popup-selection-toggle-all').click()
  for (const width of [390, 360, 320]) {
    await sp.setViewportSize({ width, height: 820 })
    await sp.waitForTimeout(80)
    const spLayout = await sp.evaluate(() => {
      const dock = document.getElementById('popup-selection-dock')
      const buttons = [...(dock?.querySelectorAll('button') || [])]
      const tops = buttons.map((b) => Math.round(b.getBoundingClientRect().top))
      return {
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        dockOverflow: dock ? dock.scrollWidth > dock.clientWidth + 1 : true,
        dockWidth: dock ? Math.round(dock.clientWidth) : 0,
        dockScrollWidth: dock ? Math.round(dock.scrollWidth) : 0,
        maxDelta: tops.length ? Math.max(...tops) - Math.min(...tops) : 0
      }
    })
    assert.equal(spLayout.pageOverflow, false, `Sidepanel ${width}px must have 0px page overflow`)
    assert.equal(spLayout.dockOverflow, false, `Sidepanel ${width}px dock must have 0px overflow (${spLayout.dockScrollWidth}/${spLayout.dockWidth})`)
    assert.ok(spLayout.maxDelta <= 4, `Sidepanel ${width}px dock buttons must stay on one row, delta=${spLayout.maxDelta}`)
  }
  await sp.close()

  // 3. New Tab (1440px): 5 status filters + danger chip
  const nt = await context.newPage()
  attach(nt, 'newtab')
  await nt.setViewportSize({ width: 1440, height: 900 })
  await nt.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await nt.locator('.newtab-search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await nt.locator('.newtab-search-input').click()

  const checkNewTabFilter = async (query, expectedTitles) => {
    await nt.locator('.newtab-search-input').fill(query)
    await nt.waitForFunction(
      (titles) => {
        const items = [...document.querySelectorAll('.newtab-search-suggestion')]
        const text = items.map((el) => el.textContent || '').join(' ')
        return items.length === titles.length && titles.every((t) => text.includes(t))
      },
      expectedTitles,
      { timeout: 6_000 }
    )
  }

  await checkNewTabFilter('is:broken', ['Broken Guide'])
  assert.equal(await nt.locator('.newtab-search-chips [data-search-chip-value="broken"]').count(), 1, 'New Tab must render is:broken danger chip')

  // Live storage update while is:broken panel is open must invalidate cache and repaint results
  await worker.evaluate(async ({ bBroken, bSnap }) => {
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkDetectionHistory: {
        version: 2,
        runs: [
          {
            runId: 'run-2',
            completedAt: now,
            scope: { mode: 'all' },
            results: [
              { id: bBroken.id, title: bBroken.title, url: bBroken.url, path: '书签栏 / 五维验收', status: 'failed', streak: 3 },
              { id: bSnap.id, title: bSnap.title, url: bSnap.url, path: '书签栏 / 五维验收', status: 'failed', streak: 1 }
            ],
            newResults: [],
            recoveredResults: [],
            summary: { totalAbnormal: 2, newCount: 1, persistentCount: 1, recoveredCount: 0, reviewCount: 0, failedCount: 2 }
          }
        ]
      }
    })
  }, { bBroken: seeded.bBroken, bSnap: seeded.bSnap })
  await nt.waitForFunction(
    () => {
      const items = [...document.querySelectorAll('.newtab-search-suggestion')]
      const text = items.map((el) => el.textContent || '').join(' ')
      return items.length === 2 && text.includes('Broken Guide') && text.includes('Snap Guide')
    },
    undefined,
    { timeout: 6_000 }
  )
  await checkNewTabFilter('has:highlights', ['Clip Guide'])
  await checkNewTabFilter('has:snapshot', ['Snap Guide'])
  await checkNewTabFilter('has:reminder', ['Reminder Guide'])
  await checkNewTabFilter('is:duplicate', ['Dup Alpha', 'Dup Beta'])

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Target 12 (5-axis status search + batch tab-group open) browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
