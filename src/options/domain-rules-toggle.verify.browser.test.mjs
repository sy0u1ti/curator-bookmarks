import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertAligned,
  measureScopeToggleAlignment,
  T12A_SCOPE_ALL_ARIA,
  T12A_SCOPE_GROUP_ARIA,
  T12A_SCOPE_INBOX_ARIA,
  withIsolatedOptionsSession
} from './domain-rules-toggle-harness.mjs'

async function seedRulesAndBookmarks(page, rules) {
  return page.evaluate(async (seedRules) => {
    const token = 't12a-seed-' + Date.now()
    const beginRes = await chrome.runtime.sendMessage({
      type: 'curator:suppress-auto-bookmark-mutations',
      action: 'begin',
      token,
      ttlMs: 15000
    })
    if (!beginRes?.ok) {
      throw new Error('Failed to begin auto-mutation suppression: ' + JSON.stringify(beginRes))
    }
    try {
      const tree = await chrome.bookmarks.getTree()
      for (const root of tree[0]?.children || []) {
        for (const child of root.children || []) {
          if (child.children) await chrome.bookmarks.removeTree(child.id)
          else await chrome.bookmarks.remove(child.id)
        }
      }
      const inboxBm = await chrome.bookmarks.create({
        parentId: '1',
        title: 'Inbox GitHub Repo',
        url: 'https://github.com/curator-t12a/inbox-repo'
      })
      const regularBm = await chrome.bookmarks.create({
        parentId: '1',
        title: 'Regular GitHub Repo',
        url: 'https://github.com/curator-t12a/regular-repo'
      })
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkTagIndex: { version: 1, updatedAt: now, records: {} },
        curatorBookmarkRoutingRules: seedRules.map((r) => ({ ...r, createdAt: now })),
        curatorBookmarkInboxState: {
          items: [
            {
              bookmarkId: inboxBm.id,
              captureId: 'cap-t12a-1',
              url: inboxBm.url,
              title: inboxBm.title,
              status: 'needs-review',
              createdAt: now,
              updatedAt: now
            }
          ]
        }
      })
      return { inboxId: inboxBm.id, regularId: regularBm.id }
    } finally {
      await chrome.runtime.sendMessage({
        type: 'curator:suppress-auto-bookmark-mutations',
        action: 'end',
        token
      })
    }
  }, rules)
}

async function readStoredManualTags(page, bookmarkId) {
  return page.evaluate(async (id) => {
    const tags = new Set()
    const stored = await chrome.storage.local.get(['curatorBookmarkTagIndex'])
    for (const t of stored.curatorBookmarkTagIndex?.records?.[id]?.manualTags || []) tags.add(t)
    const idbTags = await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('bookmarkTags')) { db.close(); resolve([]); return }
        const tx = db.transaction('bookmarkTags', 'readonly')
        const getReq = tx.objectStore('bookmarkTags').get(id)
        getReq.onerror = () => { db.close(); reject(getReq.error) }
        getReq.onsuccess = () => { db.close(); resolve(getReq.result?.manualTags || []) }
      }
    })
    for (const t of idbTags) tags.add(t)
    return Array.from(tags)
  }, bookmarkId)
}

const DEFAULT_RULE = {
  id: 'rule-t12a-github',
  enabled: true,
  name: 'GitHub 仓库',
  field: 'domain',
  operator: 'contains',
  pattern: 'github.com',
  targetFolderPath: '代码仓库',
  addTags: ['开发']
}

const TAG_ONLY_RULE = { ...DEFAULT_RULE, id: 'rule-t12a-tagonly', targetFolderPath: '', addTags: ['仅打标'] }
const STORAGE_LOCK = 'curator:local-storage-transaction'

const runText = (page) => page.locator('section[aria-labelledby="rules-run-title"]').innerText()

async function waitForRunText(page, text) {
  await page.waitForFunction((expected) => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes(expected), text)
}

async function waitForPreviewIdle(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-labelledby="rules-run-title"] button')]
    .some((button) => !button.disabled && button.getAttribute('aria-busy') !== 'true' && button.textContent.includes('预览匹配')))
  await page.getByRole('button', { name: '预览匹配' }).waitFor({ state: 'visible' })
}

/** Resolves only after every earlier listener, the app's included, has seen the change. */
function installStorageSetter() {
  window.__t12aSet = async (payload) => {
    const seen = new Promise((resolve) => {
      chrome.storage.onChanged.addListener(function onChanged(changes) {
        if (!Object.keys(payload).some((key) => key in changes)) return
        chrome.storage.onChanged.removeListener(onChanged)
        resolve()
      })
    })
    await chrome.storage.local.set(payload)
    await seen
  }
}

/** Seeds before the final load, so no late library event can cancel the first preview. */
async function openRules({ context, extensionId }, rules = [DEFAULT_RULE], folderTitles = []) {
  const page = await context.newPage()
  await page.addInitScript(installStorageSetter)
  const url = `chrome-extension://${extensionId}/src/options/options.html#rules`
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const ids = await seedRulesAndBookmarks(page, rules)
  const folderIds = await page.evaluate(async (titles) => {
    const created = []
    for (const title of titles) created.push((await chrome.bookmarks.create({ parentId: '1', title })).id)
    return created
  }, folderTitles)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#rules-run-title').waitFor({ state: 'visible' })
  return {
    page,
    ...ids,
    folderIds,
    previewBtn: page.getByRole('button', { name: '预览匹配' }),
    executeBtn: page.getByRole('button', { name: '执行归类' })
  }
}

async function previewInbox(page, previewBtn, hits = 1) {
  const inboxBtn = page.locator(`[aria-label="${T12A_SCOPE_GROUP_ARIA}"] button`).nth(1)
  await inboxBtn.click()
  await page.locator('#rules-scope-desc .curator-status-message-content', { hasText: `当前范围：仅待整理书签（共 ${hits} 条）` }).waitFor({ state: 'visible' })
  await previewBtn.click()
  await waitForRunText(page, `预览完成：命中 ${hits} 条书签`)
}

function setInboxItems(page, bookmarkIds) {
  return page.evaluate(async (ids) => {
    const now = Date.now()
    const items = await Promise.all(ids.map(async (bookmarkId, index) => {
      const [{ title, url }] = await chrome.bookmarks.get(bookmarkId)
      return { bookmarkId, captureId: `cap-${now}-${index}`, url, title, status: 'needs-review', createdAt: now, updatedAt: now }
    }))
    await window.__t12aSet({ curatorBookmarkInboxState: { items } })
  }, bookmarkIds)
}

/** Occupies the storage lock just as the app queues its first real write, once the restore point is marked as writing. */
function armWriteBoundary(page) {
  return page.evaluate((lockName) => {
    const request = navigator.locks.request.bind(navigator.locks)
    const isWriting = async () => {
      const { curatorBookmarkAutoBackupIndex: entries = [] } = await chrome.storage.local.get('curatorBookmarkAutoBackupIndex')
      return entries.some((entry) => entry.stagePhase === 'writing')
    }
    let armed = true
    window.__t12aBoundary = new Promise((reached) => {
      navigator.locks.request = async (name, ...rest) => {
        if (armed && name === lockName && await isWriting()) {
          armed = false
          await new Promise((held) => {
            request(name, () => new Promise((release) => {
              window.__t12aReleaseLock = release
              held()
            }))
          })
          const write = request(name, ...rest)
          reached()
          return write
        }
        return request(name, ...rest)
      }
    })
  }, STORAGE_LOCK)
}

/** Resolves once the app's write is provably waiting in the lock queue behind the test's holder. */
async function reachWriteBoundary(page) {
  const queue = await page.evaluate(async (lockName) => {
    await window.__t12aBoundary
    const { held, pending } = await navigator.locks.query()
    return { held: held.filter((lock) => lock.name === lockName).length, pending: pending.filter((lock) => lock.name === lockName).length }
  }, STORAGE_LOCK)
  assert.equal(queue.held, 1)
  assert.ok(queue.pending >= 1, 'the app write must be queued behind the held lock')
}

function readLibrary(page) {
  return page.evaluate(async () => {
    const byId = {}
    const visit = (node, path) => {
      byId[node.id] = path
      for (const child of node.children || []) visit(child, node.id === '0' ? '' : `${path}/${node.title}`)
    }
    const [root] = await chrome.bookmarks.getTree()
    visit(root, '')
    const titles = []
    const collect = (node) => { titles.push(node.title); (node.children || []).forEach(collect) }
    collect(root)
    return { folderCreated: titles.includes('代码仓库'), byId }
  })
}

test('T12a: domain rules scope toggle aligns vertically across themes, zoom, fonts, keyboard focus, and scope filtering', async (t) => {
  await withIsolatedOptionsSession(async ({ context, extensionId }) => {
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html#rules`, {
      waitUntil: 'domcontentloaded'
    })

    const { inboxId, regularId } = await seedRulesAndBookmarks(page, [DEFAULT_RULE])
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#rules-run-title').waitFor({ state: 'visible' })
    const scopeGroup = page.locator(`[aria-label="${T12A_SCOPE_GROUP_ARIA}"]`)
    await scopeGroup.waitFor({ state: 'visible' })
    const allBtn = scopeGroup.locator('button').nth(0)
    const inboxBtn = scopeGroup.locator('button').nth(1)

    await page.evaluate(() => document.fonts.ready)

    const waitForPressed = (index) => page.waitForFunction(
      ({ aria, nth }) => document.querySelectorAll(`[aria-label="${aria}"] button`)[nth]?.getAttribute('aria-pressed') === 'true',
      { aria: T12A_SCOPE_GROUP_ARIA, nth: index }
    )
    const recordAlignment = async (label) => {
      const measurement = await measureScopeToggleAlignment(page)
      assertAligned(measurement, label)
      const worst = Math.max(...measurement.items.map((item) => Math.abs(item.deltaTextVsGroup)))
      t.diagnostic(`${label}: max text-vs-container deviation ${worst.toFixed(3)}px`)
    }
    const checkMatrixState = async (label) => {
      for (const [index, selected] of [[1, 'inbox'], [0, 'all']]) {
        await scopeGroup.locator('button').nth(index).click()
        await waitForPressed(index)
        await page.evaluate(() => document.activeElement?.blur())
        await recordAlignment(`${label} ${selected} selected, unfocused`)
        await page.keyboard.press('Shift')
        for (const [focusIndex, focused] of [[1, 'inbox'], [0, 'all']]) {
          const button = scopeGroup.locator('button').nth(focusIndex)
          await button.focus()
          assert.equal(await button.evaluate((node) => node.matches(':focus-visible')), true, `${label}: keyboard focus`)
          await recordAlignment(`${label} ${selected} selected, ${focused} focused`)
        }
      }
    }

    // 1. Dark & Light themes at 100% scale.
    for (const theme of ['dark', 'light']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
      await checkMatrixState(`theme=${theme} scale=100%`)
    }

    await page.getByText('当前范围：全部书签（共 2 条），将先预览匹配结果再执行。').waitFor({ state: 'visible' })
    assert.equal(await allBtn.getAttribute('aria-label'), T12A_SCOPE_ALL_ARIA)
    assert.equal(await inboxBtn.getAttribute('aria-label'), T12A_SCOPE_INBOX_ARIA)

    // 2-3. 100%, a real 1.25 device scale and 1.25 CSS zoom, each with the default, a mono and a larger serif font.
    const scales = {
      '100%': [async () => {}, async () => {}],
      'dpr=1.25': [
        () => cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1.25, mobile: false }),
        () => cdp.send('Emulation.clearDeviceMetricsOverride')
      ],
      'css-zoom=125%': [
        () => page.evaluate(() => { document.documentElement.style.zoom = '1.25' }),
        () => page.evaluate(() => { document.documentElement.style.zoom = '' })
      ]
    }
    const fonts = {
      default: ['', ''],
      mono: ['"Maple Mono CN", "Helix Mono", monospace', ''],
      'serif-14px': ['"SimSun", "Times New Roman", Georgia, serif', '14px']
    }
    const setFont = ([fontFamily, fontSize]) => scopeGroup.evaluate((group, style) => {
      for (const button of group.querySelectorAll('button')) Object.assign(button.style, style)
    }, { fontFamily, fontSize })
    for (const [scale, [enter, leave]] of Object.entries(scales)) {
      await enter()
      for (const [font, style] of Object.entries(fonts)) {
        await setFont(style)
        await checkMatrixState(`scale=${scale} font=${font}`)
      }
      await setFont(fonts.default)
      await leave()
    }

    // 4. Keyboard focus (:focus-visible), ArrowRight/ArrowLeft switching, opaque focus ring, and aria-live.
    const unfocusedStyles = await page.evaluate((aria) => {
      return Array.from(document.querySelectorAll(`[aria-label="${aria}"] button`)).map((btn) => {
        const s = getComputedStyle(btn)
        return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, boxShadow: s.boxShadow }
      })
    }, T12A_SCOPE_GROUP_ARIA)

    await page.evaluate((aria) => {
      const firstBtn = document.querySelector(`[aria-label="${aria}"] button`)
      let focusables = Array.from(
        document.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null)
      const idx = focusables.indexOf(firstBtn)
      if (idx > 0) focusables[idx - 1].focus()
    }, T12A_SCOPE_GROUP_ARIA)
    await page.keyboard.press('Tab')

    const inspectFocusedButton = async (expectedIndex) => {
      return page.evaluate(({ aria, idx }) => {
        const buttons = Array.from(document.querySelectorAll(`[aria-label="${aria}"] button`))
        const btn = buttons[idx]
        const s = getComputedStyle(btn)
        const rect = btn.getBoundingClientRect()
        const outlineW = parseFloat(s.outlineWidth) || 0
        const outlineOff = parseFloat(s.outlineOffset) || 0
        const pad = s.outlineStyle !== 'none' ? outlineW + Math.max(0, outlineOff) : 4
        const ringRect = {
          top: rect.top - pad,
          bottom: rect.bottom + pad,
          left: rect.left - pad,
          right: rect.right + pad
        }
        let clippedBy = null
        let el = btn.parentElement
        while (el && el !== document.body) {
          const cs = getComputedStyle(el)
          const clips = ['hidden', 'clip'].includes(cs.overflowX) || ['hidden', 'clip'].includes(cs.overflowY)
          if (clips) {
            const cr = el.getBoundingClientRect()
            if (
              ringRect.top < cr.top - 0.5 ||
              ringRect.bottom > cr.bottom + 0.5 ||
              ringRect.left < cr.left - 0.5 ||
              ringRect.right > cr.right + 0.5
            ) {
              clippedBy = `${el.tagName}.${el.className}`
              break
            }
          }
          el = el.parentElement
        }
        const parseAlpha = (colorStr) => {
          if (!colorStr || colorStr === 'transparent') return 0
          const rgba = colorStr.match(/rgba?\([^)]+\)/)
          if (!rgba) return 1
          const parts = rgba[0].replace(/^rgba?\(|\)$/g, '').split(/[\s,/]+/).filter(Boolean)
          return parts.length >= 4 ? parseFloat(parts[3]) : 1
        }
        return {
          isActive: document.activeElement === btn,
          focusVisible: btn.matches(':focus-visible'),
          outlineStyle: s.outlineStyle,
          outlineWidth: s.outlineWidth,
          outlineColor: s.outlineColor,
          outlineAlpha: parseAlpha(s.outlineColor),
          boxShadow: s.boxShadow,
          zIndex: parseInt(s.zIndex, 10) || 0,
          clippedBy
        }
      }, { aria: T12A_SCOPE_GROUP_ARIA, idx: expectedIndex })
    }

    const assertVisibleFocusRing = (info, unfocusedShadow, label) => {
      const hasOpaqueOutline = info.outlineStyle !== 'none' && parseFloat(info.outlineWidth) >= 1 && info.outlineAlpha > 0
      const hasDistinctShadow = info.boxShadow !== 'none' && info.boxShadow !== unfocusedShadow && !/^rgba\([^)]*,\s*0\)/.test(info.boxShadow)
      assert.equal(hasOpaqueOutline || hasDistinctShadow, true, `${label}: focus ring must be opaque and visible: ${JSON.stringify(info)}`)
      assert.ok(info.zIndex >= 2, `${label}: focused toggle z-index (${info.zIndex}) must sit above sliding indicator`)
      assert.equal(info.clippedBy, null, `${label}: focus ring must not be clipped: ${info.clippedBy}`)
    }

    const focus0 = await inspectFocusedButton(0)
    assert.equal(focus0.isActive, true)
    assert.equal(focus0.focusVisible, true, 'Tab focus must activate :focus-visible')
    assertVisibleFocusRing(focus0, unfocusedStyles[0].boxShadow, 'keyboard-focus-0')
    assertAligned(await measureScopeToggleAlignment(page), 'keyboard-focus-0')

    await page.keyboard.press('ArrowRight')
    const focus1 = await inspectFocusedButton(1)
    assert.equal(focus1.isActive, true, 'ArrowRight must move focus to second toggle button')
    assert.equal(focus1.focusVisible, true)
    assertVisibleFocusRing(focus1, unfocusedStyles[1].boxShadow, 'keyboard-focus-1')

    if ((await inboxBtn.getAttribute('aria-pressed')) !== 'true') {
      await page.keyboard.press('Space')
    }
    await page.waitForFunction(
      (aria) => document.querySelector(`[aria-label="${aria}"] button:nth-child(2)`)?.getAttribute('aria-pressed') === 'true',
      T12A_SCOPE_GROUP_ARIA
    )
    assert.equal((await page.locator('[data-rules-scope-live="true"]').innerText()).trim(), '已将整理范围切换为待整理。')
    await page.getByText('当前范围：仅待整理书签（共 1 条），不会改动其他文件夹中的书签。').waitFor({ state: 'visible' })
    assertAligned(await measureScopeToggleAlignment(page), 'keyboard-focus-1-selected')

    // 5. Functional scope filtering: 待整理 matches 1 bookmark, 全部书签 matches 2 bookmarks.
    const runSection = page.locator('section[aria-labelledby="rules-run-title"]')
    const previewBtn = page.getByRole('button', { name: '预览匹配' })
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：'))
    assert.ok((await runSection.innerText()).includes('预览完成：命中 1 条书签'))
    assert.equal(await page.locator('ul[aria-label="匹配预览"] > li').count(), 1)

    await inboxBtn.focus()
    await page.keyboard.press('ArrowLeft')
    assert.equal((await inspectFocusedButton(0)).isActive, true)
    if ((await allBtn.getAttribute('aria-pressed')) !== 'true') {
      await page.keyboard.press('Space')
    }
    await page.waitForFunction(
      (aria) => document.querySelector(`[aria-label="${aria}"] button:nth-child(1)`)?.getAttribute('aria-pressed') === 'true',
      T12A_SCOPE_GROUP_ARIA
    )
    assert.equal((await page.locator('[data-rules-scope-live="true"]').innerText()).trim(), '已将整理范围切换为全部书签。')
    await page.getByText('当前范围：全部书签（共 2 条），将先预览匹配结果再执行。').waitFor({ state: 'visible' })
    await page.waitForFunction(() => !(document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：'))
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：'))
    assert.ok((await runSection.innerText()).includes('预览完成：命中 2 条书签'))
    assert.equal(await page.locator('ul[aria-label="匹配预览"] > li').count(), 2)

    // 6a. No-reload live inbox clear updates description to empty copy & invalidates preview.
    await inboxBtn.click()
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：命中 1 条书签'))
    const executeBtn = page.getByRole('button', { name: '执行归类' })
    assert.equal(await executeBtn.isDisabled(), false)
    await page.evaluate(async () => {
      await chrome.storage.local.set({ curatorBookmarkInboxState: { items: [] } })
    })
    await page.waitForFunction(() =>
      (document.querySelector('#rules-scope-desc .curator-status-message-content')?.textContent || '').trim() ===
      '当前范围：待整理（0 条），暂无可扫描的待整理书签。'
    )
    await page.waitForFunction(() => !(document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：'))
    assert.equal(await executeBtn.isDisabled(), true, 'live inbox clear must invalidate stale preview and disable 执行归类')

    // 6b. No-reload live equal-count member swap invalidates preview immediately.
    await page.evaluate(async (bmId) => {
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkInboxState: {
          items: [{ bookmarkId: bmId, captureId: 'cap-6b-1', url: 'https://github.com/curator-t12a/inbox-repo', title: 'Inbox GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
        }
      })
    }, inboxId)
    await page.waitForFunction(() =>
      (document.querySelector('#rules-scope-desc .curator-status-message-content')?.textContent || '').includes('共 1 条')
    )
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：命中 1 条书签'))
    await page.evaluate(async (bmId) => {
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkInboxState: {
          items: [{ bookmarkId: bmId, captureId: 'cap-6b-2', url: 'https://github.com/curator-t12a/regular-repo', title: 'Regular GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
        }
      })
    }, regularId)
    await page.waitForFunction(() => !(document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：'))
    assert.equal(await executeBtn.isDisabled(), true, 'live same-count member swap must invalidate stale preview')

    // 7. Auto-height ToggleGroup caller control check on archive.html (default py-1.5 preserved).
    await page.goto(`chrome-extension://${extensionId}/src/archive/archive.html`, {
      waitUntil: 'domcontentloaded'
    })
    await page.locator('[aria-label="选择离线存档模式"]').waitFor({ state: 'visible' })
    const archiveControl = await page.evaluate(() => {
      const group = document.querySelector('[aria-label="选择离线存档模式"]')
      const groupRect = group.getBoundingClientRect()
      return Array.from(group.querySelectorAll('button')).map((btn) => {
        const s = getComputedStyle(btn)
        const r = btn.getBoundingClientRect()
        return {
          paddingTop: parseFloat(s.paddingTop) || 0,
          paddingBottom: parseFloat(s.paddingBottom) || 0,
          overflows: r.bottom > groupRect.bottom + 0.5 || r.top < groupRect.top - 0.5
        }
      })
    })
    assert.ok(archiveControl.length >= 2)
    for (const btn of archiveControl) {
      assert.ok(btn.paddingTop >= 5 && btn.paddingBottom >= 5, `auto-height ToggleGroup must keep default py-1.5: ${JSON.stringify(btn)}`)
      assert.equal(btn.overflows, false)
    }
  })
})

test('T12a: inbox preview failures abort strictly with approved copy, and a pending scan clears on drift', async () => {
  await withIsolatedOptionsSession(async ({ context, extensionId }) => {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html#rules`, {
      waitUntil: 'domcontentloaded'
    })

    const { inboxId, regularId } = await seedRulesAndBookmarks(page, [DEFAULT_RULE])
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#rules-run-title').waitFor({ state: 'visible' })

    const scopeGroup = page.locator(`[aria-label="${T12A_SCOPE_GROUP_ARIA}"]`)
    const inboxBtn = scopeGroup.locator('button').nth(1)
    const previewBtn = page.getByRole('button', { name: '预览匹配' })
    const executeBtn = page.getByRole('button', { name: '执行归类' })
    const runSection = page.locator('section[aria-labelledby="rules-run-title"]')

    await inboxBtn.click()
    await page.waitForFunction(
      (aria) => document.querySelector(`[aria-label="${aria}"] button:nth-child(2)`)?.getAttribute('aria-pressed') === 'true',
      T12A_SCOPE_GROUP_ARIA
    )

    // A. First in-flight inbox preview invalidated mid-scan clears scanning status cleanly.
    await page.evaluate(() => {
      const origGet = chrome.storage.local.get.bind(chrome.storage.local)
      window.__t12aOrigGet = origGet
      let pausedOnce = false
      window.__t12aReleaseScan = null
      chrome.storage.local.get = (keys, cb) => {
        const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys || {})
        if (!pausedOnce && list.includes('curatorBookmarkInboxState')) {
          pausedOnce = true
          return new Promise((resolve) => {
            window.__t12aReleaseScan = () => {
              origGet(keys, (items) => {
                if (typeof cb === 'function') cb(items)
                resolve(items)
              })
            }
          })
        }
        return origGet(keys, cb)
      }
    })
    await previewBtn.click()
    await page.waitForFunction(() => typeof window.__t12aReleaseScan === 'function')
    assert.ok((await runSection.innerText()).includes('正在按当前启用规则扫描书签库…'))
    await page.evaluate(async () => {
      await chrome.storage.local.set({ curatorBookmarkInboxState: { items: [] } })
    })
    await page.waitForFunction(() => !(document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('正在按当前启用规则扫描书签库…'))
    await page.evaluate(() => {
      chrome.storage.local.get = window.__t12aOrigGet
      window.__t12aReleaseScan?.()
    })
    await waitForPreviewIdle(page)
    const postStaleText = await runSection.innerText()
    assert.equal(postStaleText.includes('正在按当前启用规则扫描书签库…'), false, 'stale scanning status must stay cleared')
    assert.equal(await executeBtn.isDisabled(), true)

    // Restore inbox item and verify strict preview failure on single inbox loader rejections.
    await page.evaluate(async (bmId) => {
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkInboxState: {
          items: [{ bookmarkId: bmId, captureId: 'cap-r3-1', url: 'https://github.com/curator-t12a/inbox-repo', title: 'Inbox GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
        }
      })
    }, inboxId)
    await page.getByText('当前范围：仅待整理书签（共 1 条），不会改动其他文件夹中的书签。').waitFor({ state: 'visible' })

    // B. Single & dual failures on inboxState / inboxSettings abort preview and never show "已扫描 0 条待整理书签".
    for (const failKeys of [
      ['curatorBookmarkInboxState'],
      ['curatorBookmarkInboxSettings'],
      ['curatorBookmarkInboxState', 'curatorBookmarkInboxSettings']
    ]) {
      const tag = failKeys.join('+')
      await page.evaluate((keysToFail) => {
        const origGet = chrome.storage.local.get.bind(chrome.storage.local)
        window.__t12aOrigGet = origGet
        chrome.storage.local.get = (keys, cb) => {
          const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys || {})
          const hit = keysToFail.find((k) => list.includes(k))
          if (hit) {
            return Promise.reject(new Error(`injected-${hit}-fail`))
          }
          return origGet(keys, cb)
        }
      }, failKeys)
      await previewBtn.click()
      await page.waitForFunction(
        () => {
          const txt = document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || ''
          return txt.includes('预览匹配失败，请稍后重试。')
        },
        null
      )
      await waitForPreviewIdle(page)
      const failText = await runSection.innerText()
      assert.equal((await page.locator('body').innerText()).includes('injected-'), false, `raw error must not reach the UI on ${tag} failure`)
      assert.equal(failText.includes('已扫描 0 条待整理书签'), false, `must not report 0 scanned on ${tag} failure`)
      assert.equal(await executeBtn.isDisabled(), true, `执行归类 must stay disabled on ${tag} failure`)
      await page.evaluate(() => { chrome.storage.local.get = window.__t12aOrigGet })
    }

    await page.evaluate(() => {
      window.__t12aOrigGetTree = chrome.bookmarks.getTree
      chrome.bookmarks.getTree = () => Promise.reject(new Error('injected-tree-fail'))
    })
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览匹配失败，请稍后重试。'))
    await waitForPreviewIdle(page)
    assert.equal((await page.locator('body').innerText()).includes('injected-'), false, 'raw tree error must not reach the UI')
    assert.equal(await executeBtn.isDisabled(), true)
    await page.evaluate(() => { chrome.bookmarks.getTree = window.__t12aOrigGetTree })

    // Recovery after loader failure succeeds.
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：命中 1 条书签'))
    assert.equal(await executeBtn.isDisabled(), false)

  })
})

test('T12a: mid-execution swaps do zero out-of-scope writes', async () => {
  await withIsolatedOptionsSession(async ({ context, extensionId }) => {
    const { page, inboxId, regularId, previewBtn, executeBtn } = await openRules({ context, extensionId })
    await previewInbox(page, previewBtn)

    // C1. Mid-execution equal-count swap A->B right after initial getBookmarkTree -> 0 folders, 0 moves, 0 tags.
    await page.evaluate((swapToId) => {
      const origGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
      window.__t12aOrigGetTree = origGetTree
      let swappedOnce = false
      chrome.bookmarks.getTree = (cb) => {
        if (!swappedOnce) {
          swappedOnce = true
          const task = new Promise((resolve) => {
            origGetTree((tree) => {
              const now = Date.now()
              chrome.storage.local.set({
                curatorBookmarkInboxState: {
                  items: [{ bookmarkId: swapToId, captureId: 'cap-swap-exec', url: 'https://github.com/curator-t12a/regular-repo', title: 'Regular GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
                }
              }).then(() => {
                if (typeof cb === 'function') cb(tree)
                resolve(tree)
              })
            })
          })
          return typeof cb === 'function' ? undefined : task
        }
        return origGetTree(cb)
      }
    }, regularId)
    await executeBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('批量归类已完成：已跳过 1 条已变更或已删除的书签'))
    await page.evaluate(() => { chrome.bookmarks.getTree = window.__t12aOrigGetTree })

    const afterC1 = await page.evaluate(async (bmId) => {
      const tree = await chrome.bookmarks.getTree()
      const bar = tree[0]?.children?.find((n) => n.id === '1')
      const targetFolder = (bar?.children || []).find((n) => n.title === '代码仓库')
      const inboxNode = (bar?.children || []).find((n) => n.id === bmId)
      return {
        folderCreated: Boolean(targetFolder),
        stillInBar: Boolean(inboxNode)
      }
    }, inboxId)
    assert.equal(afterC1.folderCreated, false, 'mid-execution A->B swap must create 0 folders')
    assert.equal(afterC1.stillInBar, true, 'mid-execution A->B swap must not move stale bookmark A')
    assert.deepEqual(await readStoredManualTags(page, inboxId), [], 'mid-execution A->B swap must write 0 tags to stale bookmark A')

    // C1b. Mid-execution inbox clear right after initial getBookmarkTree -> 0 folders, 0 moves, 0 tags.
    await page.evaluate(async (bmId) => {
      const now = Date.now()
      await window.__t12aSet({
        curatorBookmarkInboxState: {
          items: [{ bookmarkId: bmId, captureId: 'cap-c1b', url: 'https://github.com/curator-t12a/inbox-repo', title: 'Inbox GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
        }
      })
    }, inboxId)
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：命中 1 条书签'))
    await page.evaluate(() => {
      const origGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
      window.__t12aOrigGetTree = origGetTree
      let clearedOnce = false
      chrome.bookmarks.getTree = (cb) => {
        if (!clearedOnce) {
          clearedOnce = true
          const task = new Promise((resolve) => {
            origGetTree((tree) => {
              chrome.storage.local.set({ curatorBookmarkInboxState: { items: [] } }).then(() => {
                if (typeof cb === 'function') cb(tree)
                resolve(tree)
              })
            })
          })
          return typeof cb === 'function' ? undefined : task
        }
        return origGetTree(cb)
      }
    })
    await executeBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('批量归类已完成：已跳过 1 条已变更或已删除的书签'))
    await page.evaluate(() => { chrome.bookmarks.getTree = window.__t12aOrigGetTree })
    const afterC1b = await page.evaluate(async (bmId) => {
      const tree = await chrome.bookmarks.getTree()
      const bar = tree[0]?.children?.find((n) => n.id === '1')
      return {
        folderCreated: Boolean((bar?.children || []).find((n) => n.title === '代码仓库')),
        stillInBar: Boolean((bar?.children || []).find((n) => n.id === bmId))
      }
    }, inboxId)
    assert.equal(afterC1b.folderCreated, false, 'mid-execution clear must create 0 folders')
    assert.equal(afterC1b.stillInBar, true, 'mid-execution clear must not move stale bookmark A')
    assert.deepEqual(await readStoredManualTags(page, inboxId), [], 'mid-execution clear must write 0 tags')

    // C2. Pure-tag rule: mid-execution swap during Gate-2 tag index read -> 0 tags written to A.
    await page.evaluate(async ({ bmId }) => {
      const now = Date.now()
      await window.__t12aSet({
        curatorBookmarkRoutingRules: [{
          id: 'rule-t12a-tagonly',
          enabled: true,
          name: 'GitHub 仅打标',
          field: 'domain',
          operator: 'contains',
          pattern: 'github.com',
          targetFolderPath: '',
          addTags: ['仅打标'],
          createdAt: now
        }],
        curatorBookmarkInboxState: {
          items: [{ bookmarkId: bmId, captureId: 'cap-tagonly', url: 'https://github.com/curator-t12a/inbox-repo', title: 'Inbox GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
        }
      })
    }, { bmId: inboxId })
    await page.getByText('当前范围：仅待整理书签（共 1 条），不会改动其他文件夹中的书签。').waitFor({ state: 'visible' })
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：命中 1 条书签'))

    await page.evaluate((swapToId) => {
      const origGet = chrome.storage.local.get.bind(chrome.storage.local)
      window.__t12aOrigGet = origGet
      let swappedOnTagRead = false
      chrome.storage.local.get = (keys, cb) => {
        const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys || {})
        if (!swappedOnTagRead && list.includes('curatorBookmarkTagIndex')) {
          swappedOnTagRead = true
          const now = Date.now()
          return chrome.storage.local.set({
            curatorBookmarkInboxState: {
              items: [{ bookmarkId: swapToId, captureId: 'cap-tagswap', url: 'https://github.com/curator-t12a/regular-repo', title: 'Regular GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
            }
          }).then(() => new Promise((resolve) => {
            origGet(keys, (items) => {
              if (typeof cb === 'function') cb(items)
              resolve(items)
            })
          }))
        }
        return origGet(keys, cb)
      }
    }, regularId)
    await executeBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('批量归类已完成：已跳过 1 条已变更或已删除的书签'))
    await page.evaluate(() => { chrome.storage.local.get = window.__t12aOrigGet })

    assert.deepEqual(await readStoredManualTags(page, inboxId), [], 'pure-tag mid-execution swap must write 0 tags to stale bookmark A')

    // C3. Stable inbox control: normal move + tag writes succeed for A while leaving non-inbox B untouched.
    await page.evaluate(async ({ rule, bmId }) => {
      const now = Date.now()
      await window.__t12aSet({
        curatorBookmarkRoutingRules: [{ ...rule, createdAt: now }],
        curatorBookmarkInboxState: {
          items: [{ bookmarkId: bmId, captureId: 'cap-stable', url: 'https://github.com/curator-t12a/inbox-repo', title: 'Inbox GitHub Repo', status: 'needs-review', createdAt: now, updatedAt: now }]
        }
      })
    }, { rule: DEFAULT_RULE, bmId: inboxId })
    await previewBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('预览完成：命中 1 条书签'))
    await executeBtn.click()
    await page.waitForFunction(() => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes('批量归类完成：移动 1 条书签'))

    const afterC3 = await page.evaluate(async ({ aId, bId }) => {
      const tree = await chrome.bookmarks.getTree()
      const bar = tree[0]?.children?.find((n) => n.id === '1')
      const targetFolder = (bar?.children || []).find((n) => n.title === '代码仓库')
      const aInFolder = Boolean((targetFolder?.children || []).find((n) => n.id === aId))
      const bStillInBar = Boolean((bar?.children || []).find((n) => n.id === bId))
      return { aInFolder, bStillInBar }
    }, { aId: inboxId, bId: regularId })
    assert.equal(afterC3.aInFolder, true, 'stable inbox bookmark A must move into target folder')
    assert.deepEqual(await readStoredManualTags(page, inboxId), ['开发'], 'stable inbox bookmark A must receive rule tag')
    assert.equal(afterC3.bStillInBar, true, 'non-inbox bookmark B must stay untouched in Bookmarks Bar')
    assert.deepEqual(await readStoredManualTags(page, regularId), [], 'non-inbox bookmark B must not receive rule tag')
  })
})

const SKIPPED_ONE = '批量归类已完成：已跳过 1 条已变更或已删除的书签'

for (const [boundary, rule, folderExists] of [
  ['creating the target folder', DEFAULT_RULE, false],
  ['moving into an existing folder', DEFAULT_RULE, true],
  ['committing tags', TAG_ONLY_RULE, false]
]) {
  test(`T12a write boundary: leaving the scope while ${boundary} waits for the lock writes nothing`, async () => {
    await withIsolatedOptionsSession(async (session) => {
      const { page, inboxId, regularId, folderIds: [inboxFolderId], previewBtn, executeBtn } =
        await openRules(session, [rule], folderExists ? ['我的收集箱', '代码仓库'] : ['我的收集箱'])

      // By list: the entry disappears from 待整理.
      await previewInbox(page, previewBtn)
      let before = await readLibrary(page)
      await armWriteBoundary(page)
      await executeBtn.click()
      await reachWriteBoundary(page)
      await setInboxItems(page, [regularId])
      await page.evaluate(() => window.__t12aReleaseLock())
      await waitForRunText(page, SKIPPED_ONE)
      assert.deepEqual(await readLibrary(page), before, 'no folder and no move')
      assert.deepEqual(await readStoredManualTags(page, inboxId), [], 'no tags')

      // By folder: the bookmark is moved out and the lock is released at once, inside the 180ms UI debounce.
      await page.evaluate(async ({ id, folderId }) => {
        await chrome.bookmarks.move(id, { parentId: folderId })
        await chrome.storage.local.set({ curatorBookmarkInboxState: { folderId, items: [] } })
      }, { id: inboxId, folderId: inboxFolderId })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('#rules-run-title').waitFor({ state: 'visible' })
      await previewInbox(page, previewBtn)
      await armWriteBoundary(page)
      await executeBtn.click()
      await reachWriteBoundary(page)
      await page.evaluate(async (id) => {
        await chrome.bookmarks.move(id, { parentId: '2' })
        window.__t12aReleaseLock()
      }, inboxId)
      await waitForRunText(page, SKIPPED_ONE)
      const after = await readLibrary(page)
      assert.equal(after.folderCreated, folderExists, 'no folder')
      assert.equal(await page.evaluate(async (id) => (await chrome.bookmarks.get(id))[0].parentId, inboxId), '2', 'the user move must win')
      assert.deepEqual(await readStoredManualTags(page, inboxId), [], 'no tags')

      // Control: an unchanged scope passes the very same boundary.
      await setInboxItems(page, [inboxId])
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('#rules-run-title').waitFor({ state: 'visible' })
      await previewInbox(page, previewBtn)
      await armWriteBoundary(page)
      await executeBtn.click()
      await reachWriteBoundary(page)
      await page.evaluate(() => window.__t12aReleaseLock())
      await waitForRunText(page, '批量归类完成：')
      assert.deepEqual(await readStoredManualTags(page, inboxId), rule.addTags)
      if (rule.targetFolderPath) assert.match((await readLibrary(page)).byId[inboxId], /代码仓库$/)
      assert.deepEqual(await readStoredManualTags(page, regularId), [], 'the bookmark outside the scope stays untouched')
    })
  })
}

test('T12a write boundary: a failing tree read ends the whole batch and only shows approved copy', async () => {
  await withIsolatedOptionsSession(async (session) => {
    const { page, inboxId, regularId, previewBtn, executeBtn } = await openRules(session)
    await setInboxItems(page, [inboxId, regularId])
    await previewInbox(page, previewBtn, 2)
    const before = await readLibrary(page)

    await armWriteBoundary(page)
    await executeBtn.click()
    await reachWriteBoundary(page)
    await page.evaluate(() => {
      const getTree = chrome.bookmarks.getTree
      window.__t12aTreeReads = 0
      window.__t12aRestoreTree = () => { chrome.bookmarks.getTree = getTree }
      chrome.bookmarks.getTree = () => {
        window.__t12aTreeReads += 1
        return Promise.reject(new Error('TREE_BOOM'))
      }
      window.__t12aReleaseLock()
    })
    await waitForRunText(page, '批量归类执行失败，请稍后重试。')
    await waitForPreviewIdle(page)
    assert.equal(await page.evaluate(() => { window.__t12aRestoreTree(); return window.__t12aTreeReads }), 1, 'the second bookmark must not be tried')
    assert.equal((await page.locator('body').innerText()).includes('TREE_BOOM'), false)
    assert.deepEqual(await readLibrary(page), before, 'no folder and no move')

    // Failing after one real move keeps that move undoable and stops before the second one.
    await previewBtn.click()
    await waitForRunText(page, '预览完成：命中 2 条书签')
    await page.evaluate(() => {
      const { getTree, move } = chrome.bookmarks
      window.__t12aRestoreTree = () => Object.assign(chrome.bookmarks, { getTree, move })
      chrome.bookmarks.move = (...args) => {
        chrome.bookmarks.getTree = () => Promise.reject(new Error('TREE_BOOM'))
        return move(...args)
      }
    })
    await executeBtn.click()
    await waitForRunText(page, '批量归类中断（已完成：移动 1 条书签，新建 1 个目录，可一键撤销已完成项）：无法完成后续归类；请重新点击“预览匹配”后再处理剩余书签。')
    await page.evaluate(() => window.__t12aRestoreTree())
    assert.equal((await runText(page)).includes('TREE_BOOM'), false)
    const { byId } = await readLibrary(page)
    assert.deepEqual([inboxId, regularId].filter((id) => byId[id].endsWith('代码仓库')).length, 1)
    await page.getByRole('button', { name: '撤销上次归类' }).click()
    await waitForRunText(page, '撤销上次批量归类：还原 1 条书签位置，清理 1 个新建空目录')
    assert.deepEqual(await readLibrary(page), before)
  })
})

test('T12a: 全部书签 still moves and tags every match without consulting the inbox', async () => {
  await withIsolatedOptionsSession(async (session) => {
    const { page, inboxId, regularId, previewBtn, executeBtn } = await openRules(session)
    await previewBtn.click()
    await waitForRunText(page, '预览完成：命中 2 条书签')
    await setInboxItems(page, [])
    assert.ok((await runText(page)).includes('预览完成：命中 2 条书签'), 'an inbox change must not drop an all-bookmarks preview')
    await executeBtn.click()
    await waitForRunText(page, '批量归类完成：移动 2 条书签，新建 1 个目录，为 2 条书签补充标签')
    const { byId } = await readLibrary(page)
    for (const id of [inboxId, regularId]) {
      assert.match(byId[id], /代码仓库$/)
      assert.deepEqual(await readStoredManualTags(page, id), ['开发'])
    }
  })
})
