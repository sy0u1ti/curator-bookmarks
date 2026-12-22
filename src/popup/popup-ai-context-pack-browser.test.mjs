import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-ai-context-pack-'))
let context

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
    ?? await context.waitForEvent('serviceworker', { timeout: 10_000 })
  const extensionId = new URL(worker.url()).host
  const base = `chrome-extension://${extensionId}/src/`

  const page = await context.newPage()
  await page.goto(`${base}options/options.html#general`)

  // Seed a large bookmark set with gzipped IDB full-text snapshots (~600k chars).
  await page.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkPopupPreferences: { naturalSearchEnabled: false }
    })

    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'AI 研究资料' })
    const now = Date.now()
    const tagRecords = {}
    const snapRecords = {}
    const fullTextsToStore = []
    const sampleParagraph = '这是一段用于验证本地打包性能与流畅交互的中文与 English 混合长文。Local-first architecture keeps bookmark research responsive, private, and instantly exportable without freezing the popup UI. '

    for (let i = 0; i < 320; i++) {
      const bm = await chrome.bookmarks.create({
        parentId: folder.id,
        title: `研究资料 #${i + 1} - Local-First Notes`,
        url: `https://research.example.test/pack/${i + 1}?ref=curator`
      })
      if (i < 48) {
        tagRecords[bm.id] = {
          schemaVersion: 1,
          bookmarkId: bm.id,
          url: bm.url,
          normalizedUrl: bm.url,
          duplicateKey: bm.url,
          title: bm.title,
          path: '书签栏 / AI 研究资料',
          summary: `第 ${i + 1} 条摘要：关键架构取舍与工程验证结论。`,
          contentType: '文章',
          topics: ['架构', '性能'],
          tags: ['研究', 'AI'],
          manualTags: i % 4 === 0 ? ['必读'] : [],
          notes: i % 3 === 0 ? `> 关键摘录 ${i + 1}：弹窗打开与关闭必须始终即时响应。\n${bm.url}#:~:text=note\n\n个人批注：用于压测验证。` : '',
          aliases: [],
          confidence: 0.9,
          source: 'manual',
          model: '',
          extraction: { status: 'ok', source: 'live-tab', warnings: [] },
          generatedAt: now,
          updatedAt: now
        }
      }
      if (i < 36) {
        const snapId = `snap-pack-${i + 1}`
        const repeatCount = i < 12 ? 180 : 25
        const body = Array.from({ length: repeatCount }, (_, p) => `第 ${p + 1} 节：${sampleParagraph}`).join('\n\n')
        snapRecords[bm.id] = {
          snapshotId: snapId,
          bookmarkId: bm.id,
          url: bm.url,
          finalUrl: bm.url,
          title: bm.title,
          summary: `快照摘要 ${i + 1}`,
          headings: ['背景', '细节', '结论'],
          canonicalUrl: bm.url,
          contentType: 'text/html',
          source: 'live-tab',
          extractionStatus: 'ok',
          extractedAt: now,
          hasFullText: true,
          fullTextBytes: body.length * 2,
          fullTextStorage: 'idb',
          fullTextRef: snapId,
          warnings: []
        }
        fullTextsToStore.push({ snapshotId: snapId, bookmarkId: bm.id, text: body, bytes: body.length * 2, savedAt: now })
      }
    }

    const encoded = await Promise.all(fullTextsToStore.map(async (rec) => {
      const raw = new TextEncoder().encode(rec.text)
      const buf = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      return {
        snapshotId: rec.snapshotId,
        bookmarkId: rec.bookmarkId,
        encoding: 'gzip',
        compressed: new Uint8Array(buf),
        bytes: raw.byteLength,
        compressedBytes: buf.byteLength,
        savedAt: rec.savedAt
      }
    }))

    await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorBookmarkHeavyUserData', 2)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('autoBackups')) db.createObjectStore('autoBackups', { keyPath: 'backupId' })
        if (!db.objectStoreNames.contains('contentFullText')) db.createObjectStore('contentFullText', { keyPath: 'snapshotId' })
      }
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('contentFullText', 'readwrite')
        for (const rec of encoded) tx.objectStore('contentFullText').put(rec)
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
      req.onerror = () => reject(req.error)
    })

    await chrome.storage.local.set({
      curatorBookmarkTagIndex: { version: 1, updatedAt: now, records: tagRecords },
      curatorBookmarkContentSnapshotIndex: { version: 1, updatedAt: now, records: snapRecords }
    })
  })

  // 1. Cold open -> renders inline inside the lower workspace overlay while keeping top bar & search interactive,
  // and immediate close while loading must respond promptly.
  await page.goto(`${base}popup/popup.html`)
  await page.waitForSelector('#open-ai-context-pack', { state: 'visible' })
  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog[data-popup-ai-context-pack-panel="true"]', { state: 'visible' })
  const workspaceState = await page.evaluate(() => {
    const shell = document.getElementById('popup-app-shell')
    const trigger = document.getElementById('open-ai-context-pack')
    const search = document.getElementById('search-input')
    const panel = document.getElementById('ai-context-pack-dialog')
    const searchRect = search?.getBoundingClientRect()
    const panelRect = panel?.getBoundingClientRect()
    return {
      shellInert: shell?.inert ?? null,
      triggerPressed: trigger?.getAttribute('aria-pressed'),
      searchAbovePanel: Boolean(searchRect && panelRect && searchRect.bottom <= panelRect.top + 1)
    }
  })
  assert.equal(workspaceState.shellInert, false, 'workspace AI pack panel must keep top chrome interactive')
  assert.equal(workspaceState.triggerPressed, 'true', 'trigger button must expose active pressed state while open')
  assert.equal(workspaceState.searchAbovePanel, true, 'search bar must remain visible above the AI pack workspace panel')
  const tCloseStart = await page.evaluate(() => performance.now())
  await page.locator('#ai-context-pack-dialog button[aria-label="关闭 AI 资料打包"]').click()
  const closeTriggerMs = Math.round((await page.evaluate(() => performance.now())) - tCloseStart)
  const shellInertAfterClose = await page.evaluate(() => document.getElementById('popup-app-shell')?.inert ?? null)
  assert.equal(shellInertAfterClose, false, 'popup shell must remain unlocked on close click')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'hidden', timeout: 3_000 })
  const closeDuringLoadMs = Math.round((await page.evaluate(() => performance.now())) - tCloseStart)
  assert.ok(closeDuringLoadMs < 1_500, `closing while loading should finish promptly without waiting for full-text load, got ${closeDuringLoadMs}ms (unlock ${closeTriggerMs}ms)`)

  // Clicking trigger again toggles the workspace panel closed, and typing in search closes it too.
  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'visible' })
  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'hidden', timeout: 3_000 })

  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'visible' })
  await page.fill('#search-input', '研究资料')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'hidden', timeout: 3_000 })
  assert.equal(await page.inputValue('#search-input'), '研究资料')

  // Switching directly to Open Tabs swaps panels with mutual exclusion.
  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'visible' })
  await page.click('#popup-open-tabs-toggle')
  await page.waitForSelector('#popup-open-tabs-panel', { state: 'visible', timeout: 3_000 })
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'hidden', timeout: 3_000 })
  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'visible', timeout: 3_000 })
  await page.waitForSelector('#popup-open-tabs-panel', { state: 'hidden', timeout: 3_000 })
  await page.keyboard.press('Escape')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'hidden', timeout: 3_000 })
  assert.equal(await page.inputValue('#search-input'), '研究资料', 'Escape inside panel must not clear popup search')

  // 3. Cold open -> switching to compact preset mid-load aborts full-text loading and renders outline quickly.
  await page.goto(`${base}popup/popup.html`)
  await page.waitForSelector('#open-ai-context-pack', { state: 'visible' })
  await page.click('#open-ai-context-pack')
  await page.waitForSelector('#ai-context-pack-dialog', { state: 'visible' })
  await page.locator('#ai-context-pack-dialog button', { hasText: '精简大纲' }).click()
  await page.waitForSelector('[data-ai-pack-preview="true"]', { state: 'visible', timeout: 5_000 })
  const compactStats = await page.locator('[data-ai-pack-stats="true"]').textContent()
  assert.match(compactStats || '', /含正文\s*0/, 'compact preset must omit full text snapshots')

  // 4. Switching to full research + unlimited budget keeps preview windowed while copying 100% full text.
  await page.evaluate(() => {
    window.__copiedAiPackText = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedAiPackText = String(text || '')
        }
      }
    })
  })
  await page.locator('#ai-context-pack-dialog button', { hasText: '完整研究' }).click()
  await page.waitForFunction(() => {
    const stats = document.querySelector('[data-ai-pack-stats="true"]')?.textContent || ''
    return /含正文\s*[1-9]\d*/.test(stats) && Boolean(document.querySelector('[data-ai-pack-preview="true"]'))
  }, { timeout: 15_000 })

  const rollUpProbe = await page.evaluate(() => {
    const upCells = Array.from(document.querySelectorAll('[data-ai-pack-stats="true"] .t-roll-cell[data-roll="up"]'))
    const sampleCell = upCells[0]
    const current = sampleCell?.querySelector('.t-roll-current')
    return {
      upCount: upCells.length,
      animationName: current ? getComputedStyle(current).animationName : '',
      statsText: document.querySelector('[data-ai-pack-stats="true"]')?.textContent || ''
    }
  })
  assert.ok(rollUpProbe.upCount > 0, `switching from compact to full preset must trigger upward digit rolling, got ${rollUpProbe.upCount}`)
  assert.equal(rollUpProbe.animationName, 'curator-roll-in-up', `expected curator-roll-in-up animation, got ${rollUpProbe.animationName}`)
  assert.doesNotMatch(rollUpProbe.statsText, /含正文\s*0\d/, 'rolling digits must never duplicate previous digits into textContent')

  const controlsLayout = await page.evaluate(() => {
    const controls = document.querySelector('[data-ai-pack-controls="true"]')
    const statItems = Array.from(document.querySelectorAll('[data-ai-pack-stats="true"] dl > div'))
    const tops = new Set(statItems.map((el) => Math.round(el.getBoundingClientRect().top)))
    return {
      overflowY: controls ? controls.scrollHeight - controls.clientHeight : null,
      statRowCount: tops.size
    }
  })
  assert.equal(controlsLayout.statRowCount, 1, `all workspace stats should stay on a single row at 800px width, got ${controlsLayout.statRowCount} rows`)
  assert.ok((controlsLayout.overflowY ?? 999) <= 2, `left workspace controls should fit without clipping at 800x640, got ${controlsLayout.overflowY}px overflow`)

  // 4b. Toggling options (e.g. 标签) must never insert transient text that shifts the char-count right edge or stat columns.
  await page.evaluate(() => {
    const charEl = document.querySelector('[data-ai-pack-char-count="true"]')
    const summaryEl = document.querySelector('[data-ai-pack-stat="summary"]')
    const highlightsEl = document.querySelector('[data-ai-pack-stat="highlights"]')
    const fulltextEl = document.querySelector('[data-ai-pack-stat="fulltext"]')
    const capture = () => ({
      charRight: charEl ? Math.round(charEl.getBoundingClientRect().right * 10) / 10 : null,
      summaryX: summaryEl ? Math.round(summaryEl.getBoundingClientRect().left * 10) / 10 : null,
      highlightsX: highlightsEl ? Math.round(highlightsEl.getBoundingClientRect().left * 10) / 10 : null,
      fulltextX: fulltextEl ? Math.round(fulltextEl.getBoundingClientRect().left * 10) / 10 : null,
      hasUpdatingInline: (document.querySelector('[data-ai-pack-stats="true"]')?.textContent || '').includes('更新中')
    })
    window.__aiPackShiftSamples = [capture()]
    window.__aiPackShiftStop = false
    const tick = () => {
      window.__aiPackShiftSamples.push(capture())
      if (!window.__aiPackShiftStop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const tagsCheckbox = page.locator('#ai-context-pack-dialog').getByRole('checkbox', { name: '标签' })
  await tagsCheckbox.click()
  await page.waitForFunction(() => document.querySelector('[data-ai-pack-stats="true"]')?.getAttribute('data-ai-pack-building') === 'false', { timeout: 10_000 })
  await page.waitForTimeout(120)
  await tagsCheckbox.click()
  await page.waitForFunction(() => document.querySelector('[data-ai-pack-stats="true"]')?.getAttribute('data-ai-pack-building') === 'false', { timeout: 10_000 })
  await page.waitForTimeout(120)
  const shiftCheck = await page.evaluate(() => {
    window.__aiPackShiftStop = true
    const samples = window.__aiPackShiftSamples || []
    const base = samples[0]
    let maxCharRightDelta = 0
    let maxColDelta = 0
    let sawUpdatingInline = false
    for (const sample of samples) {
      if (sample.hasUpdatingInline) sawUpdatingInline = true
      if (base?.charRight != null && sample.charRight != null) {
        maxCharRightDelta = Math.max(maxCharRightDelta, Math.abs(sample.charRight - base.charRight))
      }
      for (const key of ['summaryX', 'highlightsX', 'fulltextX']) {
        if (base?.[key] != null && sample[key] != null) {
          maxColDelta = Math.max(maxColDelta, Math.abs(sample[key] - base[key]))
        }
      }
    }
    return { sampleCount: samples.length, maxCharRightDelta, maxColDelta, sawUpdatingInline }
  })
  assert.equal(shiftCheck.sawUpdatingInline, false, 'stats header must never flash inline 更新中 text next to the char count')
  assert.ok(shiftCheck.maxCharRightDelta <= 1, `char count right edge must stay anchored during option toggles, drifted ${shiftCheck.maxCharRightDelta}px`)
  assert.ok(shiftCheck.maxColDelta <= 1, `stat columns must not shift horizontally during option toggles, drifted ${shiftCheck.maxColDelta}px`)

  await page.locator('#ai-context-pack-dialog [aria-label="单篇正文长度上限"]').click()
  const beforeTruncateCols = await page.evaluate(() => ({
    summaryX: document.querySelector('[data-ai-pack-stat="summary"]')?.getBoundingClientRect().left ?? null,
    highlightsX: document.querySelector('[data-ai-pack-stat="highlights"]')?.getBoundingClientRect().left ?? null,
    fulltextX: document.querySelector('[data-ai-pack-stat="fulltext"]')?.getBoundingClientRect().left ?? null
  }))
  await page.locator('[role="option"]', { hasText: '完整不截断' }).click()
  await page.waitForFunction(() => {
    const statsEl = document.querySelector('[data-ai-pack-stats="true"]')
    const stats = statsEl?.textContent || ''
    return statsEl?.getAttribute('data-ai-pack-building') === 'false' && !stats.includes('已截断')
  }, { timeout: 10_000 })
  const afterTruncateCols = await page.evaluate(() => ({
    summaryX: document.querySelector('[data-ai-pack-stat="summary"]')?.getBoundingClientRect().left ?? null,
    highlightsX: document.querySelector('[data-ai-pack-stat="highlights"]')?.getBoundingClientRect().left ?? null,
    fulltextX: document.querySelector('[data-ai-pack-stat="fulltext"]')?.getBoundingClientRect().left ?? null
  }))
  assert.ok(
    Math.abs((afterTruncateCols.summaryX ?? 0) - (beforeTruncateCols.summaryX ?? 0)) <= 1 &&
    Math.abs((afterTruncateCols.highlightsX ?? 0) - (beforeTruncateCols.highlightsX ?? 0)) <= 1 &&
    Math.abs((afterTruncateCols.fulltextX ?? 0) - (beforeTruncateCols.fulltextX ?? 0)) <= 1,
    `removing 已截断 column must keep first 3 stat columns fixed: before=${JSON.stringify(beforeTruncateCols)} after=${JSON.stringify(afterTruncateCols)}`
  )

  const previewInfo = await page.evaluate(() => {
    const pre = document.querySelector('[data-ai-pack-preview="true"]')
    const notice = document.querySelector('[data-ai-pack-preview-notice="true"]')
    return {
      chars: pre?.textContent?.length ?? 0,
      truncatedAttr: pre?.getAttribute('data-ai-pack-preview-truncated'),
      noticeText: notice?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    }
  })
  assert.equal(previewInfo.truncatedAttr, 'true', 'huge pack preview must be windowed to keep popup smooth')
  assert.ok(previewInfo.chars > 0 && previewInfo.chars <= 12_000, `initial preview must stay <= 12000 chars, got ${previewInfo.chars}`)
  assert.match(previewInfo.noticeText, /复制与导出含全部内容/)

  // Expanding preview increases rendered preview chunk cleanly.
  await page.locator('#ai-context-pack-dialog button', { hasText: '再看' }).click()
  const expandedChars = await page.locator('[data-ai-pack-preview="true"]').evaluate((el) => el.textContent?.length ?? 0)
  assert.ok(expandedChars > previewInfo.chars && expandedChars <= 24_000, `expanded preview should grow by one step, got ${expandedChars}`)

  // Copy button must still export the complete untruncated text and animate button/footer status smoothly.
  await page.click('#ai-context-pack-copy')
  await page.waitForFunction(() => window.__copiedAiPackText.length > 0, { timeout: 5_000 })
  const copiedLen = await page.evaluate(() => window.__copiedAiPackText.length)
  assert.ok(copiedLen > 200_000, `copied text must contain complete untruncated pack, got ${copiedLen} chars`)

  const copyFeedbackProbe = await page.evaluate(() => {
    const label = document.querySelector('#ai-context-pack-copy .curator-stable-label-text')
    const statusBox = document.querySelector('#ai-context-pack-dialog .curator-status-message')
    const statusContent = statusBox?.querySelector('.curator-status-message-content')
    return {
      labelText: label?.textContent?.trim() || '',
      labelSwap: label?.getAttribute('data-swap'),
      labelPrev: label?.getAttribute('data-prev'),
      labelAnim: label ? getComputedStyle(label).animationName : '',
      statusSwap: statusContent?.getAttribute('data-swap'),
      statusAnim: statusContent ? getComputedStyle(statusContent).animationName : '',
      statusOverflow: statusBox ? statusBox.scrollHeight - statusBox.clientHeight : null
    }
  })
  assert.equal(copyFeedbackProbe.labelText, '已复制')
  assert.equal(copyFeedbackProbe.labelSwap, 'true')
  assert.equal(copyFeedbackProbe.labelPrev, '一键复制给 AI')
  assert.equal(copyFeedbackProbe.labelAnim, 'curator-text-enter')
  assert.equal(copyFeedbackProbe.statusSwap, 'true')
  assert.equal(copyFeedbackProbe.statusAnim, 'curator-status-arrive')
  assert.equal(
    await page.getByRole('button', { name: '已复制', exact: true }).count(),
    1,
    'StableLabel ::before exit ghost must never pollute button accessible name'
  )

  // 5. Switching back to compact triggers downward digit rolling and honors reduced motion + keyboard instant commit.
  await page.locator('#ai-context-pack-dialog button', { hasText: '精简大纲' }).click()
  await page.waitForFunction(() => {
    const stats = document.querySelector('[data-ai-pack-stats="true"]')?.textContent || ''
    return /含正文\s*0/.test(stats)
  }, { timeout: 10_000 })
  const rollDownCount = await page.locator('[data-ai-pack-stats="true"] .t-roll-cell[data-roll="down"]').count()
  assert.ok(rollDownCount > 0, `switching back to compact preset must trigger downward digit rolling, got ${rollDownCount}`)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  const reducedProbe = await page.evaluate(() => {
    const cell = document.querySelector('[data-ai-pack-stats="true"] .t-roll-cell[data-roll][data-prev]')
    const current = cell?.querySelector('.t-roll-current')
    return {
      beforeDisplay: cell ? getComputedStyle(cell, '::before').display : null,
      currentAnim: current ? getComputedStyle(current).animationName : null
    }
  })
  assert.equal(reducedProbe.beforeDisplay, 'none', 'reduced motion must hide rolling ::before ghost')
  assert.ok(
    reducedProbe.currentAnim === 'none' || reducedProbe.currentAnim === 'curator-value-fade',
    `reduced motion must disable spatial rolling animations, got ${reducedProbe.currentAnim}`
  )
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  await page.evaluate(() => {
    document.documentElement.dataset.motionInput = 'keyboard'
  })
  const keyboardProbe = await page.evaluate(() => {
    const current = document.querySelector('[data-ai-pack-stats="true"] .t-roll-cell[data-roll] .t-roll-current')
    const beforeOpacity = document.querySelector('[data-ai-pack-stats="true"] .t-roll-cell[data-roll][data-prev]')
    const beforeStyle = beforeOpacity ? getComputedStyle(beforeOpacity, '::before') : null
    const label = document.querySelector('#ai-context-pack-copy .curator-stable-label-text')
    return {
      rollAnim: current ? getComputedStyle(current).animationName : null,
      rollBeforeHidden: beforeStyle ? beforeStyle.display === 'none' || beforeStyle.opacity === '0' : false,
      labelAnim: label ? getComputedStyle(label).animationName : null
    }
  })
  assert.equal(keyboardProbe.rollAnim, 'none', 'keyboard input must commit rolling digits without animation')
  assert.equal(keyboardProbe.rollBeforeHidden, true, 'keyboard input must keep outgoing rolling ::before hidden')
  assert.equal(keyboardProbe.labelAnim, 'none', 'keyboard input must commit StableLabel without animation')

  console.log(JSON.stringify({
    ok: true,
    closeDuringLoadMs,
    initialPreviewChars: previewInfo.chars,
    expandedPreviewChars: expandedChars,
    copiedLen,
    rollUpCount: rollUpProbe.upCount,
    rollDownCount
  }))
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true }).catch(() => {})
}
