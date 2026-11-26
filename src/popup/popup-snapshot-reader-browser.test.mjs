import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-snapshot-reader-'))
let context

async function selectParagraphText(page, paragraphIndex, startOffset, endOffset) {
  return await page.evaluate(({ pIdx, start, end }) => {
    const paragraphs = document.querySelectorAll('#bookmark-snapshot-dialog article [data-snapshot-paragraph]')
    const paragraph = paragraphs[pIdx]
    if (!paragraph) throw new Error('Target paragraph not found: ' + pIdx)
    const textContainer = paragraph.querySelector('p') || paragraph
    const walker = document.createTreeWalker(textContainer, NodeFilter.SHOW_TEXT)
    const node = walker.nextNode()
    if (!node || !node.textContent) throw new Error('Text node not found in paragraph: ' + pIdx)
    const range = document.createRange()
    const safeStart = Math.max(0, Math.min(start, node.textContent.length))
    const safeEnd = Math.max(safeStart, Math.min(end, node.textContent.length))
    range.setStart(node, safeStart)
    range.setEnd(node, safeEnd)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const article = document.querySelector('#bookmark-snapshot-dialog article')
    article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    return selection.toString().replace(/\s+/g, ' ').trim()
  }, { pIdx: paragraphIndex, start: startOffset, end: endOffset })
}

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: process.env.CURATOR_HEADLESS === '1',
    viewport: { width: 800, height: 640 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  const worker = context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: 6_000 })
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
    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'Snapshot QA' })
    const fullBm = await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'Curator Architecture Guide',
      url: 'https://docs.example.test/curator-arch'
    })
    const summaryBm = await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'Summary Only Note',
      url: 'https://docs.example.test/summary-only'
    })
    const captureBm = await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'On Demand Capture Note',
      url: 'https://docs.example.test/on-demand-capture'
    })
    const plainBm = await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'No Snapshot Bookmark',
      url: 'https://docs.example.test/plain'
    })

    const longBody = [
      'Overview',
      'Curator indexes local bookmark snapshots cleanly for instant recall and offline reading across desktop and narrow panels.',
      'Local-first architecture keeps user data responsive even when upstream pages disappear or require login.',
      'Typography Design',
      'A focused reading measure around 62ch prevents eye fatigue during long technical reviews and design critiques.',
      'Minimal chrome lets headings, code concepts, and saved highlights carry the visual hierarchy without heavy card borders.',
      'Offline Storage',
      'IndexedDB stores fulltext paragraphs for instant offline reading while keeping extension storage quotas lean.',
      'Curator coordinates snapshot lookup with fulltext highlights so repeated lookups jump straight to the matching section.',
      'Verification Notes',
      'Every reading interaction preserves keyboard ergonomics, accessible focus restoration, and smooth scroll progress tracking.',
      'Long-form technical essays require sustained vertical scrolling so progress hairlines stay calibrated from top to bottom.',
      'Section anchors align cleanly with each heading without injecting decorative chrome or distracting borders around links.',
      'Text fragments captured during reading survive browser restarts because notes stay synchronized with the bookmark record.',
      'Compact side panels adapt line length smoothly while preserving readable measure and zero horizontal overflow on narrow viewports.',
      'Glass surfaces on the new tab page inherit shared backdrop filters and contrast tokens automatically across theme changes.',
      'Keyboard users step through matches using Enter and Shift+Enter without losing focus inside the inline search strip.',
      'Pressing Escape follows strict precedence: dismiss floating selection actions first, then close inline search, then close the reader.',
      'On-demand network capture falls back cleanly with visible HTTP status details whenever remote hosts refuse requests.'
    ].join('\n\n')

    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkContentSnapshotIndex: {
        version: 1,
        updatedAt: now,
        records: {
          [fullBm.id]: {
            bookmarkId: fullBm.id,
            snapshotId: 'snap-full-1',
            url: fullBm.url,
            finalUrl: fullBm.url,
            title: fullBm.title,
            headings: ['Overview', 'Typography Design', 'Offline Storage'],
            summary: 'Offline reader architecture summary.',
            fullText: longBody,
            hasFullText: true,
            fullTextBytes: longBody.length,
            extractionStatus: 'ready',
            fullTextStorage: 'local',
            fullTextRef: '',
            extractedAt: now,
            warnings: []
          },
          [summaryBm.id]: {
            bookmarkId: summaryBm.id,
            snapshotId: 'snap-summary-1',
            url: summaryBm.url,
            finalUrl: summaryBm.url,
            title: summaryBm.title,
            headings: [],
            summary: 'Only summary was extracted for this bookmark.',
            fullText: '',
            hasFullText: false,
            fullTextBytes: 0,
            extractionStatus: 'ready',
            fullTextStorage: 'none',
            fullTextRef: '',
            extractedAt: now,
            warnings: []
          },
          [captureBm.id]: {
            bookmarkId: captureBm.id,
            snapshotId: 'snap-capture-1',
            url: captureBm.url,
            finalUrl: captureBm.url,
            title: captureBm.title,
            headings: [],
            summary: 'Summary placeholder before on-demand capture.',
            fullText: '',
            hasFullText: false,
            fullTextBytes: 0,
            extractionStatus: 'ready',
            fullTextStorage: 'none',
            fullTextRef: '',
            extractedAt: now,
            warnings: []
          }
        }
      }
    })
    return { folderId: folder.id, fullId: fullBm.id, summaryId: summaryBm.id, captureId: captureBm.id, plainId: plainBm.id }
  })

  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_|status of 401/.test(msg.text())) {
      errors.push(`console: ${msg.text()}`)
    }
  })

  await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await page.locator('#search-input').waitFor({ state: 'visible', timeout: 6_000 })
  await page.waitForTimeout(350)

  // Search for a snapshot keyword and open context menu on the matched result
  await page.locator('#search-input').fill('IndexedDB')
  const fullRow = page.locator(`[data-bookmark-id="${seeded.fullId}"]`).first()
  await fullRow.waitFor({ state: 'visible', timeout: 5_000 })
  await fullRow.click({ button: 'right' })

  const readSnapMenuItem = page.locator('[data-bookmark-context-action="read-snapshot"]')
  await readSnapMenuItem.waitFor({ state: 'visible', timeout: 4_000 })
  await readSnapMenuItem.click()

  const dialog = page.locator('#bookmark-snapshot-dialog')
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.waitForFunction(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    return Boolean(dlg && dlg.querySelectorAll('[data-snapshot-paragraph]').length >= 4)
  }, { timeout: 5_000 })

  const dialogMetrics = await page.evaluate(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    if (!dlg) return null
    const marks = Array.from(dlg.querySelectorAll('mark')).map((m) => m.textContent)
    const matchedParagraphs = dlg.querySelectorAll('[data-snapshot-matched="true"]').length
    const scrollBody = dlg.querySelector('[data-snapshot-scroll-body="true"]')
    const anchorButtons = Array.from(dlg.querySelectorAll('nav[aria-label="快照章节锚点"] button'))
    const metaText = dlg.querySelector('[data-snapshot-meta="true"]')?.textContent || ''
    const firstAnchorStyle = anchorButtons[0] ? getComputedStyle(anchorButtons[0]) : null
    const firstAnchorBorder = firstAnchorStyle ? firstAnchorStyle.borderTopWidth : ''
    const firstAnchorLineHeight = firstAnchorStyle ? parseFloat(firstAnchorStyle.lineHeight) : 0
    const firstH3 = dlg.querySelector('article h3')
    const firstBodyP = dlg.querySelector('article p')
    const h3Weight = firstH3 ? Number(getComputedStyle(firstH3).fontWeight) : 0
    const pWeight = firstBodyP ? Number(getComputedStyle(firstBodyP).fontWeight) : 0
    return {
      overflowX: dlg.scrollWidth > dlg.clientWidth + 1,
      bodyOverflowX: scrollBody ? scrollBody.scrollWidth > scrollBody.clientWidth + 1 : true,
      width: Math.round(dlg.getBoundingClientRect().width),
      viewportWidth: window.innerWidth,
      marks,
      matchedParagraphs,
      headingsCount: anchorButtons.length,
      metaText,
      firstAnchorBorder,
      firstAnchorLineHeight,
      h3Weight,
      pWeight
    }
  })
  console.log('POPUP 800px SNAPSHOT DIALOG:', JSON.stringify(dialogMetrics))
  assert.ok(dialogMetrics && !dialogMetrics.overflowX && !dialogMetrics.bodyOverflowX, 'Snapshot dialog and scroll body must not overflow horizontally in popup')
  assert.ok(dialogMetrics.width <= 800, 'Popup snapshot dialog must fit inside 800px popup')
  assert.ok(dialogMetrics.matchedParagraphs >= 1 && dialogMetrics.marks.length >= 1, 'Search query must be highlighted in snapshot reader')
  assert.ok(dialogMetrics.headingsCount >= 3, 'Multiple headings must render anchor jump buttons')
  assert.match(dialogMetrics.metaText, /docs\.example\.test.*约 \d+ 分钟/)
  assert.equal(dialogMetrics.firstAnchorBorder, '0px', 'Chapter anchor pills must be borderless')
  assert.ok(dialogMetrics.firstAnchorLineHeight > 12, 'Chapter anchor pills must not clip descenders')
  assert.ok(dialogMetrics.h3Weight >= 600 && dialogMetrics.pWeight === 400, 'Section headings must be semibold while body paragraphs stay normal weight')

  // Scroll progress hairline updates on scroll
  const progressUpdate = await page.evaluate(async () => {
    const body = document.querySelector('#bookmark-snapshot-dialog [data-snapshot-scroll-body="true"]')
    const bar = document.querySelector('#bookmark-snapshot-dialog [data-snapshot-progress-bar="true"]')
    if (!body || !bar) return null
    body.scrollTop = 0
    body.dispatchEvent(new Event('scroll'))
    await new Promise((r) => requestAnimationFrame(r))
    const before = bar.style.transform
    body.scrollTop = body.scrollHeight
    body.dispatchEvent(new Event('scroll'))
    await new Promise((r) => requestAnimationFrame(r))
    const after = bar.style.transform
    const match = /scaleX\(([^)]+)\)/.exec(after)
    return { before, after, ratio: match ? Number(match[1]) : 0, scrollable: body.scrollHeight > body.clientHeight }
  })
  console.log('SCROLL PROGRESS:', JSON.stringify(progressUpdate))
  assert.ok(progressUpdate && progressUpdate.scrollable && progressUpdate.ratio > 0.5, 'Reading progress hairline must track scroll progress')

  // Font scale toggle Aa updates body scale and persists to localStorage
  await page.locator('#snapshot-reader-font-toggle').click()
  const fontScaleState = await page.evaluate(() => ({
    attr: document.querySelector('#bookmark-snapshot-dialog article')?.getAttribute('data-snapshot-font-scale'),
    stored: window.localStorage.getItem('curator:snapshot-reader-font-scale')
  }))
  assert.equal(fontScaleState.attr, 'large')
  assert.equal(fontScaleState.stored, 'large')

  // Ctrl+F inline find, 1/N cycling, selection pill + 3-level Escape priority
  await page.keyboard.press('Control+f')
  const findInput = page.locator('#snapshot-reader-find-input')
  await findInput.waitFor({ state: 'visible', timeout: 3_000 })
  await page.waitForFunction(() => document.activeElement?.id === 'snapshot-reader-find-input', { timeout: 3_000 })
  await findInput.fill('Curator')
  await page.waitForFunction(() => document.querySelector('[data-snapshot-match-counter="true"]')?.textContent?.trim() === '1/2', { timeout: 3_000 })
  const firstActiveId = await page.locator('[data-snapshot-active-match="true"]').getAttribute('data-snapshot-paragraph')
  await page.locator('#snapshot-reader-match-next').click()
  await page.waitForFunction(() => document.querySelector('[data-snapshot-match-counter="true"]')?.textContent?.trim() === '2/2', { timeout: 3_000 })
  const secondActiveId = await page.locator('[data-snapshot-active-match="true"]').getAttribute('data-snapshot-paragraph')
  assert.notEqual(firstActiveId, secondActiveId, 'Match navigation must advance active paragraph')

  // Select text inside article -> floating pill appears -> Escape level 1 dismisses pill only
  await page.evaluate(async () => {
    const body = document.querySelector('#bookmark-snapshot-dialog [data-snapshot-scroll-body="true"]')
    if (body) body.scrollTo({ top: 0, behavior: 'instant' })
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  await selectParagraphText(page, 2, 0, 32)
  const pill = page.locator('#snapshot-selection-highlight-pill')
  await pill.waitFor({ state: 'visible', timeout: 3_000 })
  await page.keyboard.press('Escape')
  await pill.waitFor({ state: 'hidden', timeout: 3_000 })
  assert.equal(await dialog.isVisible(), true, 'Escape level 1 must dismiss only the selection pill')

  // Click pill to save highlight and verify saved highlight renders + persists in tag index
  const expectedClip = await selectParagraphText(page, 1, 0, 34)
  await pill.waitFor({ state: 'visible', timeout: 3_000 })
  await pill.click()
  await page.locator('[data-snapshot-status-notice="success"]').waitFor({ state: 'visible', timeout: 4_000 })
  await page.locator('#bookmark-snapshot-dialog [data-snapshot-saved-highlight="true"]').first().waitFor({ state: 'visible', timeout: 4_000 })
  const savedHighlightCheck = await page.evaluate(async (bmId) => {
    return await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData', 1)
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction(['bookmarkTags'], 'readonly')
        const getReq = tx.objectStore('bookmarkTags').get(bmId)
        getReq.onerror = () => reject(getReq.error)
        getReq.onsuccess = () => {
          const val = String(getReq.result?.notes || '')
          db.close()
          resolve(val)
        }
      }
    })
  }, seeded.fullId)
  assert.ok(expectedClip.length >= 10 && savedHighlightCheck.includes(expectedClip), 'Saved highlight clip must persist in bookmark notes: ' + savedHighlightCheck)

  // Verify notes-full error preserves scrollTop and does not overwrite notes
  const fullNotesPayload = '满'.repeat(999)
  await page.evaluate(async ({ bmId, notesText }) => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData', 1)
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction(['bookmarkTags'], 'readwrite')
        const store = tx.objectStore('bookmarkTags')
        const getReq = store.get(bmId)
        getReq.onerror = () => reject(getReq.error)
        getReq.onsuccess = () => {
          const existing = getReq.result || { bookmarkId: bmId, url: 'https://docs.example.test/curator-arch', title: 'Curator Architecture Guide' }
          store.put({ ...existing, notes: notesText, notesUpdatedAt: Date.now(), updatedAt: Date.now() })
        }
        tx.oncomplete = () => { db.close(); resolve(undefined) }
        tx.onerror = () => reject(tx.error)
      }
    })
  }, { bmId: seeded.fullId, notesText: fullNotesPayload })
  const scrollBeforeFull = await page.evaluate(async () => {
    const body = document.querySelector('#bookmark-snapshot-dialog [data-snapshot-scroll-body="true"]')
    body.scrollTop = 90
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return body.scrollTop
  })
  await selectParagraphText(page, 2, 0, 28)
  await pill.waitFor({ state: 'visible', timeout: 3_000 })
  await pill.click()
  await page.locator('[data-snapshot-status-notice="error"]').waitFor({ state: 'visible', timeout: 4_000 })
  const notesFullCheck = await page.evaluate(() => ({
    notice: document.querySelector('[data-snapshot-status-notice="error"]')?.textContent || '',
    scrollTop: document.querySelector('#bookmark-snapshot-dialog [data-snapshot-scroll-body="true"]')?.scrollTop || 0
  }))
  assert.match(notesFullCheck.notice, /上限/)
  assert.ok(Math.abs(notesFullCheck.scrollTop - scrollBeforeFull) <= 4, 'notes-full error must preserve scroll position')
  const intactNotes = await page.evaluate(async (bmId) => {
    return await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData', 1)
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction(['bookmarkTags'], 'readonly')
        const getReq = tx.objectStore('bookmarkTags').get(bmId)
        getReq.onerror = () => reject(getReq.error)
        getReq.onsuccess = () => { const v = String(getReq.result?.notes || ''); db.close(); resolve(v) }
      }
    })
  }, seeded.fullId)
  assert.equal(intactNotes, fullNotesPayload, 'notes-full error must not overwrite existing notes')

  // Escape level 2 (find bar focused) closes find bar only; Escape level 3 closes dialog
  await findInput.focus()
  await page.keyboard.press('Escape')
  await findInput.waitFor({ state: 'hidden', timeout: 3_000 })
  assert.equal(await dialog.isVisible(), true, 'Escape level 2 must close only the find bar')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Open snapshot via row action-menu trigger button (must also preserve highlightQuery & close on single Esc)
  await fullRow.hover()
  const rowMenuBtn = fullRow.locator('button[aria-haspopup="menu"]').first()
  await rowMenuBtn.waitFor({ state: 'visible', timeout: 5_000 })
  await rowMenuBtn.click()
  await page.locator('[data-bookmark-context-action="read-snapshot"]').click()
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.waitForFunction(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    return Boolean(dlg && dlg.querySelectorAll('mark[data-snapshot-search-match="true"]').length >= 1)
  }, { timeout: 5_000 })
  const triggerMenuMarks = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#bookmark-snapshot-dialog mark[data-snapshot-search-match="true"]')).map((m) => m.textContent)
  )
  console.log('POPUP TRIGGER MENU MARKS:', JSON.stringify(triggerMenuMarks))
  assert.ok(triggerMenuMarks.some((t) => /IndexedDB/i.test(t || '')), 'Row action button must propagate highlightQuery to snapshot reader')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Summary-only bookmark shows summary-only notice & enable button
  await page.locator('#search-input').fill('Summary Only Note')
  const summaryRow = page.locator(`[data-bookmark-id="${seeded.summaryId}"]`).first()
  await summaryRow.waitFor({ state: 'visible', timeout: 5_000 })
  await summaryRow.click({ button: 'right' })
  await page.locator('[data-bookmark-context-action="read-snapshot"]').click()
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.getByText('仅保存摘要（未启用完整正文）').waitFor({ state: 'visible', timeout: 5_000 })
  await page.getByRole('button', { name: '开启完整正文' }).waitFor({ state: 'visible', timeout: 5_000 })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // On-demand single-bookmark capture from summary-only + HTTP 401 error exposure
  let captureRouteMode = 'ok'
  let releasePendingCapture = null
  await page.route('https://docs.example.test/on-demand-capture', async (route) => {
    if (captureRouteMode === 'hang') {
      await new Promise((resolve) => { releasePendingCapture = resolve })
      await route.abort('aborted')
      return
    }
    if (captureRouteMode === 'ok') {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><title>On Demand Full Article</title></head><body><article>
          <h1>Captured Heading</h1>
          <p>On-demand capture parses live HTML directly through native browser DOMParser and stores full text locally.</p>
          <h2>Second Section</h2>
          <p>Subsequent offline sessions open this full article immediately without hitting the network again.</p>
        </article></body></html>`
      })
    } else {
      await route.fulfill({ status: 401, contentType: 'text/plain', body: 'Unauthorized' })
    }
  })
  await page.evaluate(() => {
    chrome.permissions.request = (_query, cb) => {
      if (typeof cb === 'function') cb(true)
      return Promise.resolve(true)
    }
  })
  await page.locator('#search-input').fill('On Demand Capture Note')
  const captureRow = page.locator(`[data-bookmark-id="${seeded.captureId}"]`).first()
  await captureRow.waitFor({ state: 'visible', timeout: 5_000 })
  await captureRow.click({ button: 'right' })
  await page.locator('[data-bookmark-context-action="read-snapshot"]').click()
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.locator('#snapshot-reader-capture-btn').click()
  await page.locator('[data-snapshot-status-notice="success"]').waitFor({ state: 'visible', timeout: 6_000 })
  await page.waitForFunction(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    return Boolean(dlg && /native browser DOMParser/.test(dlg.textContent || ''))
  }, { timeout: 5_000 })
  assert.equal(await page.getByText('仅保存摘要（未启用完整正文）').count(), 0, 'Summary-only banner must clear after full capture')

  captureRouteMode = '401'
  await page.locator('#snapshot-reader-refresh').click()
  await page.locator('[data-snapshot-status-notice="error"]').waitFor({ state: 'visible', timeout: 5_000 })
  const captureErrMetrics = await page.evaluate(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    const notice = dlg?.querySelector('[data-snapshot-status-notice="error"]')
    return {
      text: notice?.textContent || '',
      overflowX: dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : true
    }
  })
  assert.match(captureErrMetrics.text, /HTTP 401/)
  assert.equal(captureErrMetrics.overflowX, false, 'Capture error banner must not overflow dialog')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Error phase (detail === null): refresh error must surface via statusNotice, and retrying during in-flight capture must not deadlock capturing
  await page.evaluate(() => {
    const origGet = chrome.storage.local.get.bind(chrome.storage.local)
    const origTx = IDBDatabase.prototype.transaction
    window.__restoreSnapshotFault = () => {
      chrome.storage.local.get = origGet
      IDBDatabase.prototype.transaction = origTx
    }
    IDBDatabase.prototype.transaction = () => { throw new Error('Simulated IDB tx failure') }
    chrome.storage.local.get = () => { throw new Error('Simulated storage read failure') }
  })
  await captureRow.click({ button: 'right' })
  await page.locator('[data-bookmark-context-action="read-snapshot"]').click()
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.getByText('读取本地快照失败').waitFor({ state: 'visible', timeout: 5_000 })
  await page.evaluate(() => { window.__restoreSnapshotFault?.() })

  captureRouteMode = '401'
  await page.locator('#snapshot-reader-refresh').click()
  await page.locator('[data-snapshot-status-notice="error"]').waitFor({ state: 'visible', timeout: 5_000 })
  const errorPhaseNotice = await page.locator('[data-snapshot-status-notice="error"]').textContent()
  assert.match(errorPhaseNotice || '', /HTTP 401/, 'Capture failure during error phase must surface in statusNotice')

  captureRouteMode = 'hang'
  await page.locator('#snapshot-reader-refresh').click()
  await page.waitForFunction(() => Boolean(document.getElementById('snapshot-reader-refresh')?.hasAttribute('disabled')), { timeout: 3_000 })
  await dialog.getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    const btn = document.getElementById('snapshot-reader-refresh')
    return Boolean(dlg && dlg.querySelectorAll('[data-snapshot-paragraph]').length >= 2 && btn && !btn.hasAttribute('disabled'))
  }, { timeout: 5_000 })
  releasePendingCapture?.()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Plain bookmark without snapshot must NOT show read-snapshot action
  await page.locator('#search-input').fill('No Snapshot Bookmark')
  const plainRow = page.locator(`[data-bookmark-id="${seeded.plainId}"]`).first()
  await plainRow.waitFor({ state: 'visible', timeout: 5_000 })
  await plainRow.click({ button: 'right' })
  await page.locator('[data-bookmark-context-action="copy-url"]').waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await page.locator('[data-bookmark-context-action="read-snapshot"]').count(), 0)

  // Real narrow 390px Sidepanel and ultra-narrow 320px Popup must fit cleanly with zero horizontal overflow
  for (const vp of [
    { label: 'SIDEPANEL 390px', width: 390, height: 640, url: `chrome-extension://${extensionId}/src/sidepanel/sidepanel.html` },
    { label: 'SIDEPANEL 320px', width: 320, height: 600, url: `chrome-extension://${extensionId}/src/sidepanel/sidepanel.html` }
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.goto(vp.url, { waitUntil: 'domcontentloaded' })
    await page.locator('#search-input').waitFor({ state: 'visible', timeout: 6_000 })
    await page.waitForTimeout(300)
    await page.locator('#search-input').fill('IndexedDB')
    const row = page.locator(`[data-bookmark-id="${seeded.fullId}"]`).first()
    await row.waitFor({ state: 'visible', timeout: 5_000 })
    await row.click({ button: 'right' })
    await page.locator('[data-bookmark-context-action="read-snapshot"]').click()
    await dialog.waitFor({ state: 'visible', timeout: 5_000 })
    await page.waitForFunction(() => {
      const dlg = document.getElementById('bookmark-snapshot-dialog')
      return Boolean(dlg && dlg.querySelectorAll('[data-snapshot-paragraph]').length >= 4)
    }, { timeout: 5_000 })
    const narrowMetrics = await page.evaluate(() => {
      const dlg = document.getElementById('bookmark-snapshot-dialog')
      if (!dlg) return null
      const rect = dlg.getBoundingClientRect()
      const scrollBody = dlg.querySelector('[data-snapshot-scroll-body="true"]')
      const titleRect = dlg.querySelector('h2')?.getBoundingClientRect()
      const metaRect = dlg.querySelector('[data-snapshot-meta="true"]')?.getBoundingClientRect()
      const actionsRect = dlg.querySelector('[data-snapshot-header-actions="true"]')?.getBoundingClientRect()
      return {
        overflowX: dlg.scrollWidth > dlg.clientWidth + 1,
        bodyOverflowX: scrollBody ? scrollBody.scrollWidth > scrollBody.clientWidth + 1 : true,
        width: Math.round(rect.width),
        viewportWidth: window.innerWidth,
        fitsViewport: rect.left >= 0 && rect.right <= window.innerWidth + 1,
        titleWidth: Math.round(titleRect?.width || 0),
        metaWidth: Math.round(metaRect?.width || 0),
        headerTwoRows: Boolean(titleRect && actionsRect && actionsRect.top >= titleRect.bottom - 2),
        fontScale: dlg.querySelector('article')?.getAttribute('data-snapshot-font-scale')
      }
    })
    console.log(`${vp.label} SNAPSHOT DIALOG:`, JSON.stringify(narrowMetrics))
    assert.ok(narrowMetrics && !narrowMetrics.overflowX && !narrowMetrics.bodyOverflowX && narrowMetrics.fitsViewport, `Snapshot dialog and scroll body must fit cleanly at ${vp.width}px`)
    const minReadableWidth = vp.width <= 320 ? 160 : 220
    assert.ok(narrowMetrics.titleWidth >= minReadableWidth && narrowMetrics.metaWidth >= minReadableWidth, `Header title/meta must remain readable at ${vp.width}px`)
    assert.equal(narrowMetrics.headerTwoRows, true, `Narrow header at ${vp.width}px must wrap tools onto a second row`)
    assert.equal(narrowMetrics.fontScale, 'large', 'Saved font scale must persist across surfaces')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
  }

  // New Tab 1440px: open via Bookmark Peek Alt+I -> 读全文 and verify glass surface material
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`chrome-extension://${extensionId}/src/newtab/newtab.html`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(600)
  const newtabCard = page.locator(`[data-bookmark-id="${seeded.fullId}"]`).first()
  if (await newtabCard.count() === 0) {
    const folderTile = page.locator(`[data-folder-id="${seeded.folderId}"], [data-bookmark-id="${seeded.folderId}"]`).first()
    if (await folderTile.count() > 0) {
      await folderTile.click()
      await page.waitForTimeout(300)
    }
  }
  await newtabCard.waitFor({ state: 'visible', timeout: 6_000 })
  await newtabCard.focus()
  await page.keyboard.press('Alt+i')
  const peekReadBtn = page.locator('[data-peek-action="read-snapshot"]')
  await peekReadBtn.waitFor({ state: 'visible', timeout: 5_000 })
  await peekReadBtn.click()
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.waitForFunction(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    return Boolean(dlg && dlg.querySelectorAll('[data-snapshot-paragraph]').length >= 4)
  }, { timeout: 5_000 })
  const newtabMetrics = await page.evaluate(() => {
    const dlg = document.getElementById('bookmark-snapshot-dialog')
    if (!dlg) return null
    const cs = getComputedStyle(dlg)
    const scrollBody = dlg.querySelector('[data-snapshot-scroll-body="true"]')
    const articleWidth = Math.round(dlg.querySelector('article')?.getBoundingClientRect().width || 0)
    return {
      hasGlassClass: dlg.classList.contains('newtab-glass'),
      glassTone: dlg.getAttribute('data-glass-tone'),
      backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || '',
      width: Math.round(dlg.getBoundingClientRect().width),
      articleWidth,
      overflowX: dlg.scrollWidth > dlg.clientWidth + 1,
      bodyOverflowX: scrollBody ? scrollBody.scrollWidth > scrollBody.clientWidth + 1 : true
    }
  })
  console.log('NEWTAB 1440px GLASS SNAPSHOT DIALOG:', JSON.stringify(newtabMetrics))
  assert.ok(newtabMetrics && newtabMetrics.hasGlassClass && newtabMetrics.glassTone === 'panel', 'New Tab snapshot dialog must inherit panel glass surface')
  assert.match(newtabMetrics.backdropFilter, /blur/i, 'New Tab glass panel must apply backdrop blur')
  assert.equal(newtabMetrics.overflowX, false)
  assert.equal(newtabMetrics.bodyOverflowX, false)
  assert.ok(newtabMetrics.articleWidth >= 520, 'New Tab desktop reading measure must not collapse into a skinny column')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

  // Options #bookmarks embedded manager: clicking 开启完整正文 must navigate & focus #settings-full-text
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html#bookmarks`, { waitUntil: 'domcontentloaded' })
  await page.locator('#search-input').waitFor({ state: 'visible', timeout: 8_000 })
  await page.waitForTimeout(300)
  await page.locator('#search-input').fill('Summary Only Note')
  const optSummaryRow = page.locator(`[data-bookmark-id="${seeded.summaryId}"]`).first()
  await optSummaryRow.waitFor({ state: 'visible', timeout: 5_000 })
  await optSummaryRow.click({ button: 'right' })
  await page.locator('[data-bookmark-context-action="read-snapshot"]').click()
  await dialog.waitFor({ state: 'visible', timeout: 5_000 })
  await page.getByRole('button', { name: '开启完整正文' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
  await page.locator('#settings-full-text').waitFor({ state: 'visible', timeout: 5_000 })
  await page.waitForFunction(() => {
    const el = document.getElementById('settings-full-text')
    return Boolean(el && document.activeElement === el && el.hasAttribute('data-settings-target'))
  }, { timeout: 5_000 })
  const optNavState = await page.evaluate(() => ({
    hash: window.location.hash,
    activeId: document.activeElement?.id || '',
    highlighted: document.getElementById('settings-full-text')?.hasAttribute('data-settings-target') || false
  }))
  console.log('OPTIONS ENABLE FULL TEXT NAV:', JSON.stringify(optNavState))
  assert.equal(optNavState.hash, '#general:full-text')
  assert.equal(optNavState.activeId, 'settings-full-text')
  assert.equal(optNavState.highlighted, true)

  assert.deepEqual(errors, [], `Unexpected runtime errors: ${errors.join('; ')}`)
  console.log('POPUP SNAPSHOT READER BROWSER TEST PASSED.')
} finally {
  await context?.close()
  await rm(profilePath, { recursive: true, force: true })
}
