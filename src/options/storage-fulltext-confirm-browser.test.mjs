import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { build as esbuild } from 'esbuild'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

async function seedFullTextSnapshots(page) {
  return page.evaluate(async () => {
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
    const bmInline = await chrome.bookmarks.create({ parentId: '1', title: 'Inline Body Doc', url: 'https://example.test/inline-doc' })
    const bmIdb = await chrome.bookmarks.create({ parentId: '1', title: 'IDB Body Doc', url: 'https://example.test/idb-doc' })
    const now = Date.now()
    const inlineBody = 'inlinebodyuniquekeyword inline content stored in local snapshot'
    const idbBody = 'idbbodyuniquekeyword indexeddb content stored in heavy db'

    const index = {
      version: 1,
      updatedAt: now,
      records: {
        [bmInline.id]: {
          snapshotId: `snap-${bmInline.id}`,
          bookmarkId: bmInline.id,
          url: bmInline.url,
          extractedAt: now,
          normalizedUrl: bmInline.url,
          title: bmInline.title,
          summary: 'Inline summary preserved after clear',
          headings: ['Inline Heading'],
          hasFullText: true,
          fullTextStorage: 'local',
          fullText: inlineBody,
          fullTextBytes: new TextEncoder().encode(inlineBody).byteLength,
          updatedAt: now
        },
        [bmIdb.id]: {
          snapshotId: `snap-${bmIdb.id}`,
          bookmarkId: bmIdb.id,
          url: bmIdb.url,
          extractedAt: now,
          normalizedUrl: bmIdb.url,
          title: bmIdb.title,
          summary: 'IDB summary preserved after clear',
          headings: ['IDB Heading'],
          hasFullText: true,
          fullTextStorage: 'idb',
          fullTextRef: `snap-${bmIdb.id}`,
          fullTextBytes: new TextEncoder().encode(idbBody).byteLength,
          updatedAt: now
        }
      }
    }

    const dataDb = await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData', 1)
      req.onupgradeneeded = () => {
        const d = req.result
        if (!d.objectStoreNames.contains('bookmarkTags')) d.createObjectStore('bookmarkTags', { keyPath: 'bookmarkId' })
        if (!d.objectStoreNames.contains('contentSnapshots')) d.createObjectStore('contentSnapshots', { keyPath: 'bookmarkId' })
        if (!d.objectStoreNames.contains('activityRecords')) d.createObjectStore('activityRecords', { keyPath: 'bookmarkId' })
        if (!d.objectStoreNames.contains('metadata')) d.createObjectStore('metadata', { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error || new Error('Failed opening curatorData'))
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = dataDb.transaction(['contentSnapshots', 'metadata'], 'readwrite')
        const snapStore = tx.objectStore('contentSnapshots')
        for (const rec of Object.values(index.records)) {
          snapStore.put(rec)
        }
        tx.objectStore('metadata').put({
          key: 'contentSnapshots',
          version: 1,
          updatedAt: now,
          recordCount: Object.keys(index.records).length,
          migratedAt: now
        })
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error || new Error('curatorData write failed'))
        tx.onabort = () => reject(tx.error || new Error('curatorData write aborted'))
      })
    } finally {
      dataDb.close()
    }

    await chrome.storage.local.set({
      curatorBookmarkContentSnapshotIndex: {
        version: 1,
        updatedAt: now,
        records: {},
        migratedTo: 'indexedDB',
        repository: 'contentSnapshots',
        recordCount: Object.keys(index.records).length,
        compactedAt: now
      }
    })

    const heavyDb = await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorBookmarkHeavyUserData', 2)
      req.onupgradeneeded = () => {
        const d = req.result
        if (!d.objectStoreNames.contains('contentFullText')) d.createObjectStore('contentFullText', { keyPath: 'snapshotId' })
        if (!d.objectStoreNames.contains('autoBackups')) d.createObjectStore('autoBackups', { keyPath: 'backupId' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error || new Error('Failed opening curatorBookmarkHeavyUserData'))
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = heavyDb.transaction('contentFullText', 'readwrite')
        tx.objectStore('contentFullText').put({
          snapshotId: `snap-${bmIdb.id}`,
          bookmarkId: bmIdb.id,
          text: idbBody,
          bytes: new TextEncoder().encode(idbBody).byteLength,
          savedAt: now
        })
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error || new Error('contentFullText write failed'))
        tx.onabort = () => reject(tx.error || new Error('contentFullText write aborted'))
      })
    } finally {
      heavyDb.close()
    }
    return { idInline: bmInline.id, idIdb: bmIdb.id }
  })
}

async function readFullTextState(page) {
  return page.evaluate(async () => {
    const heavyDb = await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorBookmarkHeavyUserData', 2)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error || new Error('Failed opening curatorBookmarkHeavyUserData'))
    })
    let idbCount = 0
    try {
      if (!heavyDb.objectStoreNames.contains('contentFullText')) {
        throw new Error('Missing store contentFullText in curatorBookmarkHeavyUserData')
      }
      const all = await new Promise((resolve, reject) => {
        const tx = heavyDb.transaction('contentFullText', 'readonly')
        const req = tx.objectStore('contentFullText').getAll()
        tx.oncomplete = () => resolve(req.result)
        req.onerror = () => reject(req.error || new Error('contentFullText getAll failed'))
        tx.onerror = () => reject(tx.error || new Error('contentFullText tx failed'))
        tx.onabort = () => reject(tx.error || new Error('contentFullText tx aborted'))
      })
      idbCount = all.length
    } finally {
      heavyDb.close()
    }

    const dataDb = await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData', 1)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error || new Error('Failed opening curatorData'))
    })
    let rows = []
    try {
      if (!dataDb.objectStoreNames.contains('contentSnapshots')) {
        throw new Error('Missing store contentSnapshots in curatorData')
      }
      rows = await new Promise((resolve, reject) => {
        const tx = dataDb.transaction('contentSnapshots', 'readonly')
        const req = tx.objectStore('contentSnapshots').getAll()
        tx.oncomplete = () => resolve(req.result)
        req.onerror = () => reject(req.error || new Error('contentSnapshots getAll failed'))
        tx.onerror = () => reject(tx.error || new Error('contentSnapshots tx failed'))
        tx.onabort = () => reject(tx.error || new Error('contentSnapshots tx aborted'))
      })
    } finally {
      dataDb.close()
    }

    const inlineCount = rows.filter(r => r.fullTextStorage === 'local' && Boolean(r.fullText)).length
    const hasFullTextCount = rows.filter(r => Boolean(r.hasFullText)).length
    const summaries = rows.map(r => r.summary).sort()
    return { idbCount, inlineCount, hasFullTextCount, summaries }
  })
}

async function assertPopupFullTextSearch(task, popupUrl, checks) {
  const popup = await task.newPage()
  try {
    await popup.goto(popupUrl)
    await popup.waitForSelector('#search-input')
    await popup.waitForFunction(() => performance.getEntriesByName('popup.searchIndexReady.end').length > 0)

    for (const { query, expectedIds } of checks) {
      await popup.fill('#search-input', query)
      await popup.waitForFunction(({ query, expectedIds }) => {
        const input = document.getElementById('search-input')
        if (!input || input.value !== query) return false
        const list = document.querySelector('#popup-search-results[aria-label="书签搜索结果"]')
        if (!list) return false
        const rows = [...list.querySelectorAll('[role="row"][data-bookmark-id]')]
          .filter(el => el.getBoundingClientRect().height > 0)
        const ids = rows.map(el => el.getAttribute('data-bookmark-id'))
        if (expectedIds.length === 0) {
          return ids.length === 0 && document.body.innerText.includes('未找到相关书签')
        }
        return ids.length === expectedIds.length && expectedIds.every((id, idx) => ids[idx] === id)
      }, { query, expectedIds }).catch(async err => {
        const diag = await popup.evaluate(() => {
          const list = document.querySelector('#popup-search-results')
          return {
            val: document.getElementById('search-input')?.value,
            ariaLabel: list?.getAttribute('aria-label'),
            ids: list ? [...list.querySelectorAll('[role="row"][data-bookmark-id]')].map(el => el.getAttribute('data-bookmark-id')) : [],
            body: document.body.innerText.slice(0, 260)
          }
        })
        throw new Error(`Strict popup search assertion failed for ${query} (expected ${JSON.stringify(expectedIds)}): ${JSON.stringify(diag)} :: ${err.message}`)
      })
    }
  } finally {
    await popup.close()
  }
}

async function runControlledReadyBarrierCheck(task, extensionId) {
  const page = await task.newPage()
  try {
    await page.goto(`chrome-extension://${extensionId}/qa-ready-barrier.html#backup`)
    await page.waitForFunction(() => {
      const btn = document.querySelector('button[aria-label="清除本地正文"]')
      return btn && btn.disabled === false
    })

    // Case 1 (negative): Enter ensureBackgroundReady (count=1, clean=0) -> leave #backup while component stays mounted -> release ready -> clean MUST remain 0!
    await page.evaluate(() => {
      window.__readyHarness.storageNode = document.getElementById('settings-storage')
      window.__readyHarness.deferNextReady = true
    })
    await page.click('button[aria-label="清除本地正文"]')
    await page.waitForFunction(() => window.__readyHarness.readyCallsAfterInit === 1 && window.__readyHarness.hasPendingReady() && document.getElementById('settings-storage')?.getAttribute('aria-busy') === 'true')
    assert.equal(await page.evaluate(() => window.__readyHarness.cleanCalls), 0)

    await page.evaluate(() => {
      window.__readyHarness.navigate('#general')
      window.__readyHarness.releaseReady()
    })
    await page.waitForFunction(() => document.querySelector('section#settings-storage')?.getAttribute('aria-busy') === null)
    const afterLeave = await page.evaluate(() => ({
      mounted: document.getElementById('settings-storage') === window.__readyHarness.storageNode,
      readyCalls: window.__readyHarness.readyCallsAfterInit,
      cleanCalls: window.__readyHarness.cleanCalls
    }))
    assert.deepEqual(afterLeave, { mounted: true, readyCalls: 1, cleanCalls: 0 }, 'leaving #backup while ensureBackgroundReady is pending must block cleanStorageCategory via authorizeBeforeClean')

    // Case 2 (positive control): Return to #backup, enter ensureBackgroundReady (count=2), STAY in #backup -> release ready -> clean MUST execute once!
    await page.evaluate(() => {
      window.__readyHarness.navigate('#backup')
      window.__readyHarness.deferNextReady = true
    })
    await page.click('button[aria-label="清除本地正文"]')
    await page.waitForFunction(() => window.__readyHarness.readyCallsAfterInit === 2 && window.__readyHarness.hasPendingReady() && document.getElementById('settings-storage')?.getAttribute('aria-busy') === 'true')
    assert.equal(await page.evaluate(() => window.__readyHarness.cleanCalls), 0)

    await page.evaluate(() => {
      window.__readyHarness.releaseReady()
    })
    await page.waitForFunction(() => window.__readyHarness.cleanCalls === 1 && document.querySelector('section#settings-storage')?.getAttribute('aria-busy') === null)
    const afterStay = await page.evaluate(() => window.__readyHarness.cleanCalls)
    assert.equal(afterStay, 1)
    return { readyLeaveClearCalls: afterLeave.cleanCalls, readyStayClearCalls: afterStay }
  } finally {
    await page.close()
  }
}

export async function runStorageFullTextConfirmChecks(task, { extension, screenshots }) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: extension })
  const optionsUrl = `chrome-extension://${id}/src/options/options.html#backup`
  const popupUrl = `chrome-extension://${id}/src/popup/popup.html`
  const page = await task.newPage()

  try {
    await page.goto(optionsUrl)
    await page.waitForSelector('#settings-storage')

    // 0 full text -> button disabled
    await page.waitForFunction(() => {
      const btn = document.querySelector('button[aria-label="清除本地正文"]')
      return btn && btn.disabled === true
    })

    // Seed 1 inline + 1 IDB full-text snapshot
    const seeded = await seedFullTextSnapshots(page)
    await page.reload()
    await page.waitForFunction(() => {
      const btn = document.querySelector('button[aria-label="清除本地正文"]')
      return btn && btn.disabled === false && document.querySelector('#settings-storage')?.textContent?.includes('2 份')
    })

    // Instrument contentFullText.clear() BEFORE all negative tests so we prove 0 physical clears across Cancel/Esc/Route-leave/Stall!
    await page.evaluate(() => {
      window.__origStoreClear = IDBObjectStore.prototype.clear
      window.__fullTextClearCalls = 0
      IDBObjectStore.prototype.clear = function patchedClear() {
        if (this.name === 'contentFullText') {
          window.__fullTextClearCalls += 1
        }
        return window.__origStoreClear.call(this)
      }
    })

    // Strict search verification BEFORE cancel/Esc: each body keyword matches ONLY its own bookmark ID, and unknown word shows settled empty state
    await assertPopupFullTextSearch(task, popupUrl, [
      { query: 'inlinebodyuniquekeyword', expectedIds: [seeded.idInline] },
      { query: 'idbbodyuniquekeyword', expectedIds: [seeded.idIdb] },
      { query: 'nonexistentfulltexttokenxyz', expectedIds: [] }
    ])

    // 1. First click opens confirm modal, default focus is Cancel, 0 clears
    await page.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.click('button[aria-label="清除本地正文"]')
    await page.waitForSelector('#confirm-modal-title')
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '取消')
    const modalInfo = await page.evaluate(() => ({
      title: document.getElementById('confirm-modal-title')?.textContent?.trim(),
      copy: document.getElementById('confirm-modal-copy')?.textContent?.trim(),
      focusedText: document.activeElement?.textContent?.trim()
    }))
    assert.equal(modalInfo.title, '清除全部本地正文？')
    assert.ok(modalInfo.copy.includes('全文搜索'))
    assert.ok(modalInfo.copy.includes('书签') && modalInfo.copy.includes('摘要'))
    assert.ok(modalInfo.copy.includes('普通备份') || modalInfo.copy.includes('常规备份'))
    assert.equal(modalInfo.focusedText, '取消')
    if (screenshots) {
      try {
        for (const width of [390, 768, 1440]) {
          await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
          await page.waitForFunction(() => {
            const panel = document.getElementById('confirm-modal-title')?.closest('[role="dialog"]')
            if (!panel) return false
            const box = panel.getBoundingClientRect()
            return box.width > 0 && box.left >= 0 && box.right <= innerWidth && panel.scrollWidth <= panel.clientWidth
          })
          await page.screenshot({ path: path.join(screenshots, 'confirm-' + width + '.png') })
        }
      } finally {
        await page.cdp('Emulation.clearDeviceMetricsOverride')
      }
    }

    // Click Cancel -> 0 clears, focus returns to Clear button
    await page.evaluate(() => {
      const dialog = document.getElementById('confirm-modal-title')?.closest('[role="dialog"]')
      const btn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '取消')
      btn.click()
    })
    await page.waitForFunction(() => {
      const title = document.getElementById('confirm-modal-title')
      return !title || title.closest('[role="dialog"]')?.hasAttribute('hidden')
    })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '清除本地正文')
    assert.equal(await page.evaluate(() => window.__fullTextClearCalls), 0)

    // 2. Click again -> press Escape -> 0 clears, focus returns to Clear button
    await page.click('button[aria-label="清除本地正文"]')
    await page.waitForSelector('#confirm-modal-title')
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === '取消')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => {
      const title = document.getElementById('confirm-modal-title')
      return !title || title.closest('[role="dialog"]')?.hasAttribute('hidden')
    })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '清除本地正文')
    assert.equal(await page.evaluate(() => window.__fullTextClearCalls), 0)

    // 2b. Cold lazy panel (#rules) held in flight via CDP Fetch:
    //     Open confirm modal -> navigate to #rules -> wait for pausedCount > 0 ->
    //     WITHOUT clicking confirm or releasing the chunk, assert confirm modal auto-closed & clear === 0!
    const runLazyRulesPageCheck = async (mode) => {
      const lazyPage = await task.newPage()
      await lazyPage.info()
      const lazyTargetId = lazyPage.targetId
      await management.evaluate(async targetId => {
        const bridge = window.curatorQaBridge
        const replies = new Map()
        let seq = 500
        let sessionId
        const send = (method, params, session) => new Promise((resolve, reject) => {
          const id = ++seq
          replies.set(id, resp => resp.error ? reject(Error(resp.error.message)) : resolve(resp.result))
          bridge.send(JSON.stringify({ id, method, params, sessionId: session }))
        })
        const pausedRules = []
        bridge.onmessage = raw => {
          const evt = JSON.parse(raw)
          if (replies.has(evt.id)) {
            replies.get(evt.id)(evt)
            replies.delete(evt.id)
          } else if (evt.sessionId === sessionId && evt.method === 'Fetch.requestPaused') {
            const { requestId, request } = evt.params
            if (request.url.includes('DomainRulesSection')) {
              pausedRules.push(requestId)
            } else {
              void send('Fetch.continueRequest', { requestId }, sessionId)
            }
          }
        }
        ;({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }))
        await send('Fetch.enable', { patterns: [{ urlPattern: '*DomainRulesSection*' }] }, sessionId)
        window.__qaLazyHold = {
          get pausedCount() { return pausedRules.length },
          async release() {
            for (const requestId of pausedRules.splice(0)) {
              await send('Fetch.continueRequest', { requestId }, sessionId)
            }
          },
          close: () => send('Target.detachFromTarget', { sessionId })
        }
      }, lazyTargetId)

      try {
        await lazyPage.goto(optionsUrl)
        await lazyPage.waitForFunction(() => {
          const btn = document.querySelector('button[aria-label="清除本地正文"]')
          return btn && btn.disabled === false
        })
        await lazyPage.evaluate(() => {
          window.__lazyClearCalls = 0
          const origClear = IDBObjectStore.prototype.clear
          IDBObjectStore.prototype.clear = function patched() {
            if (this.name === 'contentFullText') window.__lazyClearCalls += 1
            return origClear.call(this)
          }
        })
        await lazyPage.click('button[aria-label="清除本地正文"]')
        await lazyPage.waitForSelector('#confirm-modal-title')

        if (mode === 'auto-close-while-suspended') {
          // Navigate to cold #rules without touching the confirm dialog
          await lazyPage.evaluate(() => {
            const link = document.querySelector('a[href="#rules"]')
            if (link) link.click()
            else window.location.hash = '#rules'
          })
          // Wait until DomainRulesSection chunk is genuinely paused in flight (Suspense pending!)
          await management.waitForFunction(() => window.__qaLazyHold && window.__qaLazyHold.pausedCount > 0)
          assert.equal(await lazyPage.evaluate(() => location.hash), '#rules')
          // While chunk is STILL NOT released and WITHOUT clicking the dialog, confirm modal MUST already be closed!
          await lazyPage.waitForFunction(() => {
            const title = document.getElementById('confirm-modal-title')
            return !title || title.closest('[role="dialog"]')?.hasAttribute('hidden')
          })
          assert.equal(await management.evaluate(() => window.__qaLazyHold.pausedCount > 0), true, 'chunk must still be held when verifying auto-close')
          assert.equal(await lazyPage.evaluate(() => window.__lazyClearCalls), 0)
        } else {
          // Same JS task: change hash to #rules and immediately click the previously captured confirm button
          await lazyPage.evaluate(() => {
            const dialog = document.getElementById('confirm-modal-title')?.closest('[role="dialog"]')
            const confirmBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '清除正文')
            window.location.hash = '#rules'
            confirmBtn.click()
          })
          await lazyPage.waitForFunction(() => {
            const title = document.getElementById('confirm-modal-title')
            return !title || title.closest('[role="dialog"]')?.hasAttribute('hidden')
          })
          assert.equal(await lazyPage.evaluate(() => window.__lazyClearCalls), 0)
        }
        const stateAfterLazy = await readFullTextState(lazyPage)
        assert.equal(stateAfterLazy.idbCount, 1)
        assert.equal(stateAfterLazy.inlineCount, 1)
      } finally {
        try { await management.evaluate(() => window.__qaLazyHold.release()) }
        finally {
          try { await management.evaluate(() => window.__qaLazyHold.close()) }
          finally { await lazyPage.close() }
        }
      }
    }

    await runLazyRulesPageCheck('auto-close-while-suspended')
    await runLazyRulesPageCheck('same-tick-hash-and-click')
    const readyBarrierResult = await runControlledReadyBarrierCheck(task, id)

    // Navigate back to #backup
    await page.evaluate(() => { window.location.hash = '#backup' })
    await page.waitForFunction(() => {
      const btn = document.querySelector('button[aria-label="清除本地正文"]')
      return btn && btn.disabled === false
    })

    // Fresh strict popup search after ALL negative paths (Cancel, Esc, lazy #rules, background-ready leave): BOTH inline and IDB still uniquely hit!
    await assertPopupFullTextSearch(task, popupUrl, [
      { query: 'inlinebodyuniquekeyword', expectedIds: [seeded.idInline] },
      { query: 'idbbodyuniquekeyword', expectedIds: [seeded.idIdb] },
      { query: 'nonexistentfulltexttokenxyz', expectedIds: [] }
    ])

    // 3. Confirmed rapid double-click with segmented usage-refresh failure -> clears exactly once, button disables immediately
    await page.click('button[aria-label="清除本地正文"]')
    await page.waitForSelector('#confirm-modal-title')
    await page.evaluate(() => {
      window.__origSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime)
      window.__storageUsageCalls = 0
      window.__failNextUsage = true
      chrome.runtime.sendMessage = function patchedSend(msg, cb) {
        if (msg && msg.type === 'storage:usage') {
          window.__storageUsageCalls += 1
          if (window.__failNextUsage) {
            window.__failNextUsage = false
            const err = { ok: false, error: '用量查询通道暂不可用' }
            if (typeof cb === 'function') { queueMicrotask(() => cb(err)); return }
            return Promise.resolve(err)
          }
        }
        return window.__origSendMessage(msg, cb)
      }
      const dialog = document.getElementById('confirm-modal-title')?.closest('[role="dialog"]')
      const btn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '清除正文')
      btn.click()
      btn.click()
    })
    await page.waitForFunction(() => {
      const text = document.querySelector('#settings-storage')?.textContent || ''
      return text.includes('已清除本地正文，摘要与书签仍保留') && text.includes('用量刷新失败')
    })

    const immediateAfterRefreshFail = await page.evaluate(() => ({
      disabled: document.querySelector('button[aria-label="清除本地正文"]')?.disabled,
      rowText: document.querySelector('#settings-storage')?.textContent || '',
      clearCalls: window.__fullTextClearCalls,
      usageCalls: window.__storageUsageCalls
    }))
    assert.equal(immediateAfterRefreshFail.disabled, true)
    assert.ok(immediateAfterRefreshFail.rowText.includes('0 份'))
    assert.equal(immediateAfterRefreshFail.clearCalls, 1)
    assert.equal(immediateAfterRefreshFail.usageCalls, 1)

    const afterClear = await readFullTextState(page)
    assert.equal(afterClear.idbCount, 0)
    assert.equal(afterClear.inlineCount, 0)
    assert.equal(afterClear.hasFullTextCount, 0)
    assert.deepEqual(afterClear.summaries, ['IDB summary preserved after clear', 'Inline summary preserved after clear'])

    // Fresh popup search AFTER clear: interleave empty body queries with positive title queries so each empty state is independently verified
    await assertPopupFullTextSearch(task, popupUrl, [
      { query: 'inlinebodyuniquekeyword', expectedIds: [] },
      { query: 'Inline Body Doc', expectedIds: [seeded.idInline] },
      { query: 'idbbodyuniquekeyword', expectedIds: [] },
      { query: 'IDB Body Doc', expectedIds: [seeded.idIdb] }
    ])

    // Restore patches and test 3b: cleanup failure reports error, never success
    await page.evaluate(() => {
      chrome.runtime.sendMessage = window.__origSendMessage
      IDBObjectStore.prototype.clear = window.__origStoreClear
    })
    await seedFullTextSnapshots(page)
    await page.click('#settings-storage button[aria-label="刷新用量"]')
    await page.waitForFunction(() => {
      const btn = document.querySelector('button[aria-label="清除本地正文"]')
      return btn && btn.disabled === false
    })
    await page.evaluate(() => {
      window.__origTx = IDBDatabase.prototype.transaction
      IDBDatabase.prototype.transaction = function failFullTextTx(storeNames, mode) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames]
        if (names.includes('contentFullText') && mode === 'readwrite') {
          throw new DOMException('Simulated IDB write failure', 'AbortError')
        }
        return window.__origTx.call(this, storeNames, mode)
      }
    })
    await page.click('button[aria-label="清除本地正文"]')
    await page.waitForSelector('#confirm-modal-title')
    await page.evaluate(() => {
      const dialog = document.getElementById('confirm-modal-title')?.closest('[role="dialog"]')
      const btn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '清除正文')
      btn.click()
    })
    await page.waitForFunction(() => {
      const text = document.querySelector('#settings-storage')?.textContent || ''
      return text.includes('用量读取或清理失败') && !text.includes('已清除本地正文')
    })
    await page.evaluate(() => { IDBDatabase.prototype.transaction = window.__origTx })

    return {
      zeroDisabled: true,
      cancelAndEscZeroClears: true,
      lazyRulesAutoClosedWhilePaused: true,
      lazyRulesSameTickClickZeroClears: true,
      ...readyBarrierResult,
      strictSearchBeforeAndAfterClear: true,
      doubleConfirmClearCount: immediateAfterRefreshFail.clearCalls,
      disabledImmediatelyOnRefreshFailure: immediateAfterRefreshFail.disabled,
      keptBookmarksAndSummaries: true,
      cleanupFailureShownAsError: true
    }
  } finally {
    await management.goto('chrome://extensions/')
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'storage-fulltext-confirm-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Storage Confirm', root, entries: ['options', 'popup'] })
  await esbuild({
    stdin: {
      contents: `
        import React from 'react'
        import { createRoot } from 'react-dom/client'
        import { StorageManagement } from './src/options/components/StorageManagement'
        import { navigateToOptionsSectionHash } from './src/options/options-section-store'

        let initialized = false
        let pendingResolve = null
        window.__readyHarness = {
          deferNextReady: false,
          readyCallsAfterInit: 0,
          cleanCalls: 0,
          hasPendingReady: () => typeof pendingResolve === 'function',
          releaseReady: () => {
            const fn = pendingResolve
            pendingResolve = null
            fn?.()
          },
          navigate: (hash) => navigateToOptionsSectionHash(hash)
        }
        window.__r62ReadyImpl = () => {
          if (!initialized) {
            initialized = true
            return Promise.resolve()
          }
          window.__readyHarness.readyCallsAfterInit += 1
          if (window.__readyHarness.deferNextReady) {
            window.__readyHarness.deferNextReady = false
            return new Promise(resolve => { pendingResolve = resolve })
          }
          return Promise.resolve()
        }
        window.__r62CleanImpl = async () => {
          window.__readyHarness.cleanCalls += 1
          return '已清除本地正文，摘要与书签仍保留。之后采集的正文仍按当前设置保存。'
        }
        window.__r62UsageImpl = async () => ({
          localBytes: 120,
          originBytes: 120,
          icons: { count: 0, bytes: 0, unused: 0, removed: 0 },
          missingIcons: 0,
          sync: { profiles: 0, bytes: 0, logBytes: 0, logLines: 0 },
          fullText: { count: 2, bytes: 256 }
        })

        const root = createRoot(document.getElementById('root'))
        root.render(React.createElement(StorageManagement, {
          active: true,
          onRequestConfirmation: async () => true
        }))
      `,
      resolveDir: process.cwd(),
      loader: 'tsx'
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    outfile: path.join(extension, 'qa-ready-barrier.js'),
    define: { __CURATOR_BUILD_ID__: JSON.stringify('qa-barrier') },
    plugins: [{
      name: 'qa-ready-barrier-stubs',
      setup(build) {
        build.onResolve({ filter: /background-runtime(\.js)?$/ }, () => ({ path: 'bg', namespace: 'qa-stub' }))
        build.onLoad({ filter: /^bg$/, namespace: 'qa-stub' }, () => ({
          contents: 'export const ensureBackgroundReady = () => window.__r62ReadyImpl(); export const isBackgroundRuntimeError = () => false; export const openExtensionManager = () => {};',
          loader: 'js'
        }))
        build.onResolve({ filter: /storage-maintenance(\.js)?$/ }, () => ({ path: 'sm', namespace: 'qa-stub' }))
        build.onLoad({ filter: /^sm$/, namespace: 'qa-stub' }, () => ({
          contents: 'export const cleanStorageCategory = (c) => window.__r62CleanImpl(c);',
          loader: 'js'
        }))
        build.onResolve({ filter: /shared\/messages(\.js)?$/ }, () => ({ path: 'msg', namespace: 'qa-stub' }))
        build.onLoad({ filter: /^msg$/, namespace: 'qa-stub' }, () => ({
          contents: 'export const requestStorageUsage = () => window.__r62UsageImpl();',
          loader: 'js'
        }))
      }
    }]
  })
  await writeFile(
    path.join(extension, 'qa-ready-barrier.html'),
    '<!doctype html><html><head><meta charset="utf-8"><script src="/qa-bookmarks.js"></script><script src="/qa-page.js"></script></head><body><div id="root"></div><script type="module" src="/qa-ready-barrier.js"></script></body></html>',
    'utf8'
  )
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r6-2-r4-screenshots') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({
    root,
    space: parseEgoSpaceArg(),
    title: 'Curator QA Storage Confirm',
    scenarioFile: process.argv[1],
    exportName: 'runStorageFullTextConfirmChecks',
    config: { extension, screenshots }
  })
}
