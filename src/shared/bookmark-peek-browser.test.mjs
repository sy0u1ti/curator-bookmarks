import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'bookmark-peek-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 800, height: 640 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  let [worker] = context.serviceWorkers()
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 15_000 })
  }
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { version: 1, completed: true, completedAt: now },
      curatorBookmarkContentSnapshotSettings: {
        version: 1,
        enabled: true,
        autoCaptureOnBookmarkCreate: false,
        saveFullText: true,
        fullTextSearchEnabled: true,
        localOnlyNoAiUpload: true
      },
      curatorBookmarkNewTabSearchSettings: {
        enabled: true,
        webSearchEnabled: true,
        autoVerticalCenter: false,
        width: 44,
        height: 40,
        offsetY: 0
      },
      curatorBookmarkNewTabFolderSettings: {
        browseMode: 'expanded',
        sourceIds: ['1']
      }
    })
    const rich = await chrome.bookmarks.create({
      parentId: '1',
      title: 'Raft Consensus Guide',
      url: 'https://peek-qa.test/raft-guide'
    })
    let secondId = ''
    for (let i = 1; i <= 30; i += 1) {
      const created = await chrome.bookmarks.create({
        parentId: '1',
        title: `Filler Bookmark ${i}`,
        url: `https://filler-${i}.peek-qa.test/`
      })
      if (i === 1) secondId = created.id
    }
    await chrome.storage.local.set({
      curatorBookmarkTagIndex: {
        version: 1,
        updatedAt: now,
        records: {
          [rich.id]: {
            bookmarkId: rich.id,
            url: rich.url,
            manualTags: ['architecture', 'raft'],
            tags: ['architecture', 'raft'],
            notes: '> Quorum replication guarantees safety under partitions.\nhttps://peek-qa.test/raft-guide#:~:text=Quorum\n\n初版笔记内容',
            updatedAt: now
          }
        }
      },
      curatorBookmarkContentSnapshotIndex: {
        version: 1,
        updatedAt: now,
        records: {
          [rich.id]: {
            snapshotId: `snap-${rich.id}`,
            bookmarkId: rich.id,
            url: rich.url,
            title: rich.title,
            summary: '系统拆解 Raft 领导选举与日志复制机制的工程文档。',
            headings: ['Leader Election', 'Log Replication'],
            canonicalUrl: rich.url,
            finalUrl: rich.url,
            contentType: 'text/html',
            source: 'local',
            extractionStatus: 'ok',
            extractedAt: now,
            hasFullText: true,
            fullTextBytes: 512,
            fullTextStorage: 'local',
            fullText: 'Leader Election\n\nRaft achieves consensus by electing a distinguished leader.\n\nLog Replication\n\nThe leader accepts log entries from clients and replicates them across servers.',
            warnings: []
          }
        }
      },
      curatorBookmarkRemindersState: {
        version: 1,
        updatedAt: now,
        items: [
          {
            id: 'rem-raft-1',
            bookmarkId: rich.id,
            title: rich.title,
            url: rich.url,
            remindAt: now + 2 * 3600_000,
            status: 'pending',
            note: '下周评审复读',
            createdAt: now,
            updatedAt: now
          }
        ]
      }
    })
    const broken = await chrome.bookmarks.create({
      parentId: '1',
      title: 'Lost Archive Article',
      url: 'https://127.0.0.1/private-dead-link'
    })
    await chrome.storage.local.set({
      curatorBookmarkDetectionHistory: {
        version: 2,
        runs: [{
          runId: 'run-peek-qa',
          completedAt: now,
          scope: { key: 'all' },
          results: [{ id: broken.id, title: broken.title, url: broken.url, path: '书签栏', status: 'failed', reason: 'HTTP 404', streak: 2 }],
          newResults: [],
          recoveredResults: [],
          summary: { totalAbnormal: 1, newCount: 0, persistentCount: 1, recoveredCount: 0, reviewCount: 0, failedCount: 1 }
        }]
      }
    })
    return { richId: rich.id, secondId, brokenId: broken.id }
  })

  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`console: ${msg.text()}`)
    }
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  // Scenario 1: 800px Popup 700ms hover intent, focus isolation + keyboard nav, note editing guard, snapshot reader jump, help suppression
  await page.setViewportSize({ width: 800, height: 640 })
  await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  const richRow = page.locator(`li[data-bookmark-id="${seeded.richId}"]`).first()
  const secondRow = page.locator(`li[data-bookmark-id="${seeded.secondId}"]`).first()
  await richRow.waitFor({ state: 'visible', timeout: 10_000 })
  await secondRow.waitFor({ state: 'visible', timeout: 10_000 })

  const searchInput = page.locator('#search-input')
  await searchInput.focus()
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'search-input')

  const peek = page.locator('#bookmark-peek-popover')
  await richRow.hover()
  await page.waitForTimeout(200)
  assert.equal(await peek.count(), 0, 'Peek popover must NOT open before 700ms hover intent')
  await peek.waitFor({ state: 'visible', timeout: 3_000 })
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'search-input',
    'Hover peek must NOT steal focus from #search-input'
  )
  await page.keyboard.press('ArrowDown')
  const firstActiveId = await page.evaluate(
    () => document.querySelector('#popup-search-results li[data-active="true"]')?.getAttribute('data-bookmark-id') || ''
  )
  await page.keyboard.press('ArrowDown')
  const secondActiveId = await page.evaluate(
    () => document.querySelector('#popup-search-results li[data-active="true"]')?.getAttribute('data-bookmark-id') || ''
  )
  assert.ok(secondActiveId && secondActiveId !== firstActiveId, 'ArrowDown navigation must keep working while passive hover peek is open')

  await peek.locator('[data-peek-tag="architecture"]').waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-reminder="true"]').waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-summary="true"]').waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-highlights="true"]').waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-notes="true"]').waitFor({ state: 'visible', timeout: 3_000 })

  // Move pointer into popover -> stays open
  await peek.hover()
  await page.waitForTimeout(300)
  assert.equal(await peek.isVisible(), true, 'Peek popover must stay open while hovered')

  // Inline note editing guard: hovering neighbor or clicking outside keeps draft; Escape restores focus to edit-notes button
  await peek.locator('[data-peek-action="edit-notes"]').click()
  const notesInput = page.locator('#bookmark-peek-notes-input')
  await notesInput.waitFor({ state: 'visible', timeout: 3_000 })
  const currentDraft = await notesInput.inputValue()
  assert.equal(currentDraft, '初版笔记内容', 'Inline notes editor must contain only plainNotes and never raw highlight clip syntax')
  assert.equal(await peek.locator('[data-peek-broken="true"]').count(), 0, 'Healthy bookmark must mount zero broken-rescue DOM')
  await notesInput.fill('未保存草稿保护检查')
  await secondRow.hover()
  await page.waitForTimeout(550)
  assert.equal(await peek.getAttribute('data-peek-bookmark-id'), seeded.richId, 'Hovering adjacent row while editing notes must NOT replace peek target')
  assert.equal(await notesInput.inputValue(), '未保存草稿保护检查', 'Unsaved draft must remain intact after hovering adjacent row')
  await page.mouse.click(20, 20)
  await page.waitForTimeout(150)
  assert.equal(await notesInput.isVisible(), true, 'Outside click while editing notes must NOT dismiss popover')
  assert.equal(await notesInput.inputValue(), '未保存草稿保护检查', 'Unsaved draft must survive outside click')
  await notesInput.focus()
  await page.keyboard.press('Escape')
  await notesInput.waitFor({ state: 'hidden', timeout: 3_000 })
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('data-peek-action') === 'edit-notes',
    undefined,
    { timeout: 3_000 }
  )

  // Inline note editing & persistence
  await peek.locator('[data-peek-action="edit-notes"]').click()
  await notesInput.waitFor({ state: 'visible', timeout: 3_000 })
  await notesInput.fill(`${currentDraft}\n速览新增一行笔记`)
  await page.locator('#bookmark-peek-notes-save').click()
  await peek.locator('[data-peek-notes="true"]', { hasText: '速览新增一行笔记' }).waitFor({ state: 'visible', timeout: 5_000 })
  await peek.locator('[data-peek-highlights="true"]').waitFor({ state: 'visible', timeout: 3_000 })
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('data-peek-action') === 'edit-notes',
    undefined,
    { timeout: 3_000 }
  )

  // Launch Target 1 offline snapshot reader from Peek "读全文"
  await peek.locator('[data-peek-action="read-snapshot"]').click()
  await peek.waitFor({ state: 'hidden', timeout: 3_000 })
  const snapshotDialog = page.locator('#bookmark-snapshot-dialog')
  await snapshotDialog.waitFor({ state: 'visible', timeout: 6_000 })
  await page.keyboard.press('Escape')
  await snapshotDialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Un-snapshotted bookmark still offers one-click capture entry into BookmarkSnapshotDialog
  await secondRow.hover()
  await peek.waitFor({ state: 'visible', timeout: 3_000 })
  const captureTrigger = peek.locator('[data-peek-action="read-snapshot"][data-peek-has-snapshot="false"]')
  await captureTrigger.waitFor({ state: 'visible', timeout: 3_000 })
  await captureTrigger.click()
  await peek.waitFor({ state: 'hidden', timeout: 3_000 })
  await snapshotDialog.waitFor({ state: 'visible', timeout: 6_000 })
  await snapshotDialog.getByText('立即抓取正文').waitFor({ state: 'visible', timeout: 4_000 })
  await page.keyboard.press('Escape')
  await snapshotDialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Clicking #tag pill in Peek jumps directly to Popup tag filter
  await page.evaluate(() => { const list = document.getElementById('popup-search-results'); if (list) list.scrollTop = 0 })
  await page.waitForTimeout(220)
  await richRow.hover()
  await peek.waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-tag="architecture"]').click()
  await peek.waitFor({ state: 'hidden', timeout: 3_000 })
  await page.waitForFunction(() => (document.getElementById('search-input')?.value || '').includes('tag:architecture'), undefined, { timeout: 3_000 })

  // Broken bookmark exposes single-row diagnosis & Wayback rescue guard without card overflow
  await searchInput.fill('Lost Archive Article')
  const brokenRow = page.locator(`li[data-bookmark-id="${seeded.brokenId}"]`).first()
  await brokenRow.waitFor({ state: 'visible', timeout: 5_000 })
  await brokenRow.hover()
  await peek.waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-broken="true"]', { hasText: 'HTTP 404' }).waitFor({ state: 'visible', timeout: 3_000 })
  await peek.locator('[data-peek-action="wayback-lookup"]').click()
  await peek.locator('[data-peek-broken="true"]', { hasText: '内网或本机地址' }).waitFor({ state: 'visible', timeout: 3_000 })
  const brokenWidthAudit = await page.evaluate(() => {
    const el = document.getElementById('bookmark-peek-popover')
    return Boolean(el && el.scrollWidth <= el.clientWidth + 1)
  })
  assert.equal(brokenWidthAudit, true, 'Long broken-rescue error must not overflow peek card')
  await page.keyboard.press('Escape')
  await peek.waitFor({ state: 'hidden', timeout: 3_000 })

  // Alt+I opens peek over search results and Esc closes ONLY peek without clearing #search-input
  await searchInput.fill('Raft')
  await richRow.waitFor({ state: 'visible', timeout: 5_000 })
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 4_000 })
  await page.keyboard.press('Escape')
  await peek.waitFor({ state: 'hidden', timeout: 4_000 })
  assert.equal(await searchInput.inputValue(), 'Raft', 'Escape on open Peek must not clear search input')

  // Scroll immunity: hover row then scroll list immediately -> Peek must stay suppressed
  await searchInput.fill('')
  await page.waitForTimeout(200)
  const firstFiller = page.locator('li[data-bookmark-id]').nth(2)
  await firstFiller.hover()
  await page.waitForTimeout(100)
  await page.evaluate(() => {
    const list = document.getElementById('popup-search-results')
    if (list) list.scrollTop = 260
  })
  await page.waitForTimeout(500)
  assert.equal(await peek.count(), 0, 'Scrolling must suppress hover peek popover')

  // Keyboard help dialog suppresses Peek and blocks Alt+I
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 4_000 })
  await page.locator('#popup-keyboard-help').click()
  await page.locator('#popup-keyboard-help-dialog').waitFor({ state: 'visible', timeout: 4_000 })
  await peek.waitFor({ state: 'hidden', timeout: 3_000 })
  await page.keyboard.press('Alt+i')
  await page.waitForTimeout(200)
  assert.equal(await peek.count(), 0, 'Alt+I must stay suppressed while keyboard help dialog is open')
  await page.keyboard.press('Escape')
  await page.locator('#popup-keyboard-help-dialog').waitFor({ state: 'hidden', timeout: 3_000 })

  // Options #bookmarks -> switch away to #general auto-closes Peek and blocks hidden Alt+I
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html#bookmarks`, { waitUntil: 'domcontentloaded' })
  await page.locator(`li[data-bookmark-id="${seeded.richId}"]`).first().waitFor({ state: 'visible', timeout: 10_000 })
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 4_000 })
  await page.evaluate(() => { window.location.hash = '#general' })
  await peek.waitFor({ state: 'hidden', timeout: 4_000 })
  await page.keyboard.press('Alt+i')
  await page.waitForTimeout(200)
  assert.equal(await peek.count(), 0, 'Alt+I must NOT open floating peek when Options bookmarks panel is hidden')

  // Scenario 2: 390px Sidepanel Alt+I peek stays within viewport with zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 720 })
  await page.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await page.locator(`li[data-bookmark-id="${seeded.richId}"]`).first().waitFor({ state: 'visible', timeout: 10_000 })
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 5_000 })
  const sidepanelAudit = await page.evaluate(() => {
    const rect = document.getElementById('bookmark-peek-popover')?.getBoundingClientRect()
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      inViewport: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth + 1)
    }
  })
  assert.equal(sidepanelAudit.overflowX, false, 'Sidepanel peek must have zero horizontal overflow at 390px')
  assert.equal(sidepanelAudit.inViewport, true, 'Sidepanel peek must stay within 390px viewport')
  await page.setViewportSize({ width: 320, height: 640 })
  await page.waitForTimeout(120)
  const sidepanel320Audit = await page.evaluate(() => {
    const rect = document.getElementById('bookmark-peek-popover')?.getBoundingClientRect()
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      inViewport: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth + 1)
    }
  })
  assert.equal(sidepanel320Audit.overflowX, false, 'Sidepanel peek must have zero horizontal overflow at 320px')
  assert.equal(sidepanel320Audit.inViewport, true, 'Sidepanel peek must stay within 320px viewport')

  // Scenario 3: 1440px New Tab glass peek via hover + read snapshot + Alt+I/Esc + privacy shield suppression
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => performance.getEntriesByName('newtab.searchReady', 'mark').length > 0, undefined, { timeout: 15_000 })
  const richTile = page.locator(`a.bookmark-tile[data-bookmark-id="${seeded.richId}"]`).first()
  await richTile.waitFor({ state: 'visible', timeout: 10_000 })

  await page.evaluate(() => {
    window.__peekMotionLog = []
    window.__peekSawEndingStyle = false
    if (window.__peekMotionListener) {
      document.removeEventListener('transitionrun', window.__peekMotionListener)
    }
    window.__peekMotionListener = (event) => {
      const el = event.target
      if (!(el instanceof HTMLElement) || el.id !== 'bookmark-peek-popover') return
      const style = getComputedStyle(el)
      window.__peekMotionLog.push({
        property: event.propertyName,
        ending: el.hasAttribute('data-ending-style'),
        transitionDuration: style.transitionDuration,
        transitionTimingFunction: style.transitionTimingFunction
      })
    }
    document.addEventListener('transitionrun', window.__peekMotionListener)
    if (window.__peekObserver) window.__peekObserver.disconnect()
    window.__peekObserver = new MutationObserver(() => {
      const el = document.getElementById('bookmark-peek-popover')
      if (el?.hasAttribute('data-ending-style')) {
        window.__peekSawEndingStyle = true
      }
    })
    window.__peekObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-ending-style']
    })
  })

  await richTile.hover()
  await page.waitForTimeout(200)
  assert.equal(await peek.count(), 0, 'New Tab peek must not open before 450ms hover intent')
  await peek.waitFor({ state: 'visible', timeout: 3_000 })
  await page.waitForTimeout(80)
  const enterMotionAudit = await page.evaluate(() => {
    const el = document.getElementById('bookmark-peek-popover')
    const log = window.__peekMotionLog || []
    return {
      glassTone: el?.getAttribute('data-glass-tone'),
      hasPanelClass: Boolean(el?.classList.contains('curator-overlay-panel')),
      hasPopoverVariant: Boolean(el?.classList.contains('curator-overlay-panel--popover')),
      ranOpacity: log.some((entry) => !entry.ending && entry.property === 'opacity'),
      ranTransform: log.some((entry) => !entry.ending && entry.property === 'transform'),
      durations: log.filter((entry) => !entry.ending).map((entry) => entry.transitionDuration)
    }
  })
  assert.equal(enterMotionAudit.glassTone, 'panel', 'New Tab peek must render using glass panel surface')
  assert.equal(enterMotionAudit.hasPanelClass, true, 'Peek popover must use shared curator-overlay-panel class')
  assert.equal(enterMotionAudit.hasPopoverVariant, true, 'Peek popover must use curator-overlay-panel--popover variant')
  assert.equal(enterMotionAudit.ranOpacity, true, 'Peek popover enter must animate opacity')
  assert.equal(enterMotionAudit.ranTransform, true, 'Peek popover enter must animate transform')
  await peek.locator('[data-peek-notes="true"]', { hasText: '速览新增一行笔记' }).waitFor({ state: 'visible', timeout: 3_000 })

  // Launch offline snapshot reader from New Tab peek and verify glass material parity
  await peek.locator('[data-peek-action="read-snapshot"]').click()
  await peek.waitFor({ state: 'hidden', timeout: 3_000 })
  await snapshotDialog.waitFor({ state: 'visible', timeout: 6_000 })
  const ntSnapshotGlass = await page.evaluate(() => {
    const el = document.getElementById('bookmark-snapshot-dialog')
    return {
      glassTone: el?.getAttribute('data-glass-tone'),
      hasNewtabGlass: Boolean(el?.classList.contains('newtab-glass'))
    }
  })
  assert.equal(ntSnapshotGlass.glassTone, 'panel', 'New Tab snapshot dialog must render with glass panel surface')
  assert.equal(ntSnapshotGlass.hasNewtabGlass, true, 'New Tab snapshot dialog must carry newtab-glass class')
  await page.keyboard.press('Escape')
  await snapshotDialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Pointer hover-away triggers full exit transition before Base UI unmounts
  await richTile.hover()
  await peek.waitFor({ state: 'visible', timeout: 3_000 })
  await page.waitForTimeout(220)
  await page.evaluate(() => {
    window.__peekMotionLog = []
    window.__peekSawEndingStyle = false
  })
  await page.mouse.move(10, 10)
  await peek.waitFor({ state: 'hidden', timeout: 4_000 })
  const exitMotionAudit = await page.evaluate(() => {
    const log = window.__peekMotionLog || []
    return {
      sawEndingStyle: Boolean(window.__peekSawEndingStyle),
      ranExitOpacity: log.some((entry) => entry.ending && entry.property === 'opacity'),
      ranExitTransform: log.some((entry) => entry.ending && entry.property === 'transform')
    }
  })
  assert.equal(exitMotionAudit.sawEndingStyle, true, 'Peek popover pointer close must enter data-ending-style before unmounting')
  assert.equal(exitMotionAudit.ranExitOpacity, true, 'Peek popover pointer exit must animate opacity')
  assert.equal(exitMotionAudit.ranExitTransform, true, 'Peek popover pointer exit must animate transform')

  // Keyboard Alt+I on focused tile + Esc commits cleanly and restores focus
  await richTile.focus()
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 4_000 })
  assert.equal(await peek.getAttribute('data-peek-trigger'), 'keyboard')
  await page.keyboard.press('Escape')
  await peek.waitFor({ state: 'hidden', timeout: 4_000 })

  // Privacy Shield suppresses Alt+I peek
  await page.keyboard.press('Alt+p')
  await page.waitForTimeout(200)
  await page.keyboard.press('Alt+i')
  await page.waitForTimeout(200)
  assert.equal(await peek.count(), 0, 'Privacy Shield must suppress New Tab peek')

  // Scenario 4: 768px New Tab peek fits cleanly inside viewport
  await page.keyboard.press('Alt+p')
  await page.waitForTimeout(200)
  await page.setViewportSize({ width: 768, height: 900 })
  await richTile.waitFor({ state: 'visible', timeout: 5_000 })
  await richTile.focus()
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 4_000 })
  const nt768Audit = await page.evaluate(() => {
    const rect = document.getElementById('bookmark-peek-popover')?.getBoundingClientRect()
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      inViewport: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth + 1)
    }
  })
  assert.equal(nt768Audit.overflowX, false, 'New Tab peek must have zero horizontal overflow at 768px')
  assert.equal(nt768Audit.inViewport, true, 'New Tab peek must stay inside 768px viewport')
  await page.keyboard.press('Escape')
  await peek.waitFor({ state: 'hidden', timeout: 4_000 })

  // Scenario 5: Disable Bookmark Peek in New Tab settings -> syncs across Popup & Options -> re-enable live
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator('#newtab-settings-trigger').click()
  await page.locator('#newtab-settings-drawer [role="tab"]', { hasText: '高级设置' }).click()
  const newtabPeekSwitch = page.locator('[role="switch"][aria-labelledby="general-bookmark-peek-label"]')
  await newtabPeekSwitch.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await newtabPeekSwitch.getAttribute('aria-checked'), 'true', 'Bookmark peek toggle must default on')
  await newtabPeekSwitch.click()
  await page.waitForFunction(
    () => document.querySelector('[role="switch"][aria-labelledby="general-bookmark-peek-label"]')?.getAttribute('aria-checked') === 'false',
    undefined,
    { timeout: 3_000 }
  )

  // Hover & Alt+I on New Tab are now blocked while switch is off
  await richTile.hover()
  await page.waitForTimeout(650)
  assert.equal(await peek.count(), 0, 'Disabled peek toggle must block New Tab hover peek')
  await richTile.focus()
  await page.keyboard.press('Alt+i')
  await page.waitForTimeout(250)
  assert.equal(await peek.count(), 0, 'Disabled peek toggle must block New Tab Alt+I peek')

  // Popup also honors the disabled switch
  const popupPage = await context.newPage()
  popupPage.on('pageerror', (err) => errors.push(err.message))
  await popupPage.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popupPage.locator(`li[data-bookmark-id="${seeded.richId}"]`).first().waitFor({ state: 'visible', timeout: 10_000 })
  await popupPage.locator(`li[data-bookmark-id="${seeded.richId}"]`).first().hover()
  await popupPage.waitForTimeout(850)
  assert.equal(await popupPage.locator('#bookmark-peek-popover').count(), 0, 'Disabled peek toggle must block Popup hover peek')
  await popupPage.keyboard.press('Alt+i')
  await popupPage.waitForTimeout(250)
  assert.equal(await popupPage.locator('#bookmark-peek-popover').count(), 0, 'Disabled peek toggle must block Popup Alt+I peek')
  await popupPage.close()

  // Options General panel reflects disabled state and re-enables live without reloading New Tab
  const optionsPage = await context.newPage()
  optionsPage.on('pageerror', (err) => errors.push(err.message))
  await optionsPage.goto(`chrome-extension://${extensionId}/src/options/options.html#general`, { waitUntil: 'domcontentloaded' })
  const optionsPeekSwitch = optionsPage.locator('#settings-bookmark-peek [role="switch"]')
  await optionsPeekSwitch.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await optionsPeekSwitch.getAttribute('aria-checked'), 'false', 'Options switch must sync disabled state from New Tab')
  await optionsPeekSwitch.click()
  await optionsPage.waitForFunction(
    () => document.querySelector('#settings-bookmark-peek [role="switch"]')?.getAttribute('aria-checked') === 'true',
    undefined,
    { timeout: 3_000 }
  )
  await optionsPage.close()

  // New Tab live-syncs back to enabled and opens peek again
  await page.waitForFunction(
    () => document.querySelector('[role="switch"][aria-labelledby="general-bookmark-peek-label"]')?.getAttribute('aria-checked') === 'true',
    undefined,
    { timeout: 4_000 }
  )
  await page.locator('#newtab-settings-close').click()
  await richTile.focus()
  await page.keyboard.press('Alt+i')
  await peek.waitFor({ state: 'visible', timeout: 4_000 })
  await page.keyboard.press('Escape')
  await peek.waitFor({ state: 'hidden', timeout: 4_000 })

  assert.deepEqual(errors, [], `Unexpected errors: ${errors.join('; ')}`)
  console.log('Bookmark Peek Popover browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
