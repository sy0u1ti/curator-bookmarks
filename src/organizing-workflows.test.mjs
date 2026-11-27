import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const root = path.resolve('.tmp-test')
await mkdir(root, { recursive: true })
const profile = await mkdtemp(path.join(root, 'organizing-workflows-'))
const output = path.resolve('output/playwright/organizing-workflows')
await mkdir(output, { recursive: true })
const extension = path.resolve('dist')
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1440, height: 1000 },
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
})
context.setDefaultTimeout(15000)
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const origin = `chrome-extension://${new URL(worker.url()).host}`
  const seed = await worker.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
      curatorBookmarkContentSnapshotSettings: { enabled: false },
      curatorBookmarkInboxSettings: { autoAnalyzeEnabled: false }
    })
    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'Inbox 审核' })
    const items = []
    for (let i = 0; i < 230; i++) {
      const bookmark = await chrome.bookmarks.create({ parentId: folder.id, title: `待办 ${i}`, url: `https://example.com/item/${i}/detail` })
      items.push({ captureId: `capture-${i}`, bookmarkId: bookmark.id, title: bookmark.title, url: bookmark.url,
        inboxFolderId: folder.id, originalParentId: folder.id, status: 'needs-review', createdAt: i + 1, updatedAt: i + 1 })
    }
    await chrome.storage.local.set({
      curatorBookmarkInboxState: { version: 1, folderId: folder.id, items },
      curatorBookmarkNewTabFolderSettings: { selectedFolderIds: [folder.id] },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013' },
      curatorBookmarkNewTabGlassSettings: { tint: 17, blur: 7 }
    })
    return items
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin + '/src/options/options.html#inbox')
  await page.getByRole('heading', { name: '待整理 230 条', exact: true }).waitFor()
  assert.equal(await page.locator('#inbox article').count(), 20)
  assert.equal(await page.locator('aside[aria-label="设置导航"] [aria-label="230 条待整理"]').count(), 1)
  await page.getByRole('textbox', { name: '搜索待整理书签' }).fill(seed[0].url)
  assert.equal(await page.locator('#inbox article').count(), 1)
  await page.getByRole('button', { name: '保留原位', exact: true }).click()
  await page.getByRole('heading', { name: '待整理 229 条', exact: true }).waitFor()
  await page.getByRole('textbox', { name: '搜索待整理书签' }).fill(seed[1].url)
  await page.evaluate(id => chrome.bookmarks.update(id, { url: 'https://changed.example/updated' }), seed[1].bookmarkId)
  await page.getByRole('button', { name: '结清待办', exact: true }).click()
  await page.getByRole('heading', { name: '待整理 228 条', exact: true }).waitFor()
  await page.evaluate(id => chrome.bookmarks.remove(id), seed[2].bookmarkId)
  await page.getByRole('heading', { name: '待整理 227 条', exact: true }).waitFor()
  await page.getByRole('textbox', { name: '搜索待整理书签' }).fill('')
  await page.screenshot({ path: path.join(output, 'inbox.png') })

  await page.goto(origin + '/src/options/options.html#general')
  const workflow = page.getByRole('combobox', { name: '保存到待整理后的整理方式' })
  await workflow.waitFor()
  await page.waitForFunction(() => document.querySelector('[aria-label="保存到待整理后的整理方式"]')?.textContent.includes('只保存'))
  await workflow.click()
  await page.getByRole('option', { name: '生成整理建议，由我决定是否移动', exact: true }).click()
  await page.waitForFunction(async () => (await chrome.storage.local.get('curatorBookmarkInboxSettings')).curatorBookmarkInboxSettings?.autoAnalyzeEnabled === true)
  await workflow.click()
  await page.getByRole('option', { name: '只保存，暂不分析', exact: true }).click()
  await page.waitForFunction(async () => (await chrome.storage.local.get('curatorBookmarkInboxSettings')).curatorBookmarkInboxSettings?.autoAnalyzeEnabled === false)
  await page.screenshot({ path: path.join(output, 'general.png') })

  await page.goto(origin + '/src/options/options.html#general:ai-provider')
  await page.locator('#ai-api-key').waitFor({ state: 'visible' })
  await page.getByRole('heading', { name: 'AI 服务配置', exact: true }).waitFor()
  assert.equal(await page.locator('aside[aria-label="设置导航"] [data-options-section="ai-settings"][aria-current="page"]').count(), 1)

  // Cross-page selections must retain their exact scope, including hidden rows.
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkRecycleBin: Array.from({ length: 65 }, (_, index) => ({
        recycleId: `recycle-${index}`, bookmarkId: `removed-${index}`,
        title: `回收测试 ${index}`, url: `https://example.com/recycled/${index}/detail`,
        parentId: '1', path: '书签栏', index, source: '测试删除', deletedAt: index + 1
      }))
    })
  })
  await page.goto(origin + '/src/options/options.html#recycle')
  await page.reload() // Hydrate the externally seeded fixture into the options controller.
  const recycle = page.locator('#recycle')
  await recycle.getByText('第 1 / 3 页，共 65 条', { exact: true }).waitFor()
  assert.equal(await recycle.locator('article').count(), 30)
  await writeFile(path.join(output, 'recycle-pagination.txt'), await recycle.ariaSnapshot())
  await recycle.getByRole('checkbox', { name: '选择回收站书签：回收测试 64', exact: true }).check()
  await recycle.getByRole('button', { name: '下一页', exact: true }).click()
  await recycle.getByRole('checkbox', { name: '选择回收站书签：回收测试 34', exact: true }).check()
  await recycle.getByRole('status').filter({ hasText: '当前页已选 1 条，其他页或筛选外已选 1 条。' }).waitFor()
  const recycleSearch = recycle.getByRole('textbox', { name: '搜索回收站记录' })
  await recycleSearch.fill('https://example.com/recycled/0/detail')
  assert.equal(await recycle.locator('article').count(), 1)
  await recycle.getByRole('status').filter({ hasText: '当前页已选 0 条，其他页或筛选外已选 2 条。' }).waitFor()
  // Selection actions float in a portaled dock outside the section.
  const recycleDock = page.getByRole('region', { name: '已选回收站条目操作', exact: true })
  await recycleDock.getByRole('button', { name: '清除回收站已选记录', exact: true }).click()
  const clearDialog = page.getByRole('dialog', { name: '清除 2 条回收站记录？', exact: true })
  await clearDialog.getByRole('button', { name: '清除记录', exact: true }).click()
  await clearDialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(async () => (await chrome.storage.local.get('curatorBookmarkRecycleBin')).curatorBookmarkRecycleBin.length === 63)
  const retainedRecycleIds = await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkRecycleBin')).curatorBookmarkRecycleBin.map(entry => entry.recycleId))
  assert.ok(!retainedRecycleIds.includes('recycle-64') && !retainedRecycleIds.includes('recycle-34'))
  assert.ok(retainedRecycleIds.includes('recycle-0'), 'clearing hidden selections must preserve the visible unselected row')
  await recycle.getByRole('button', { name: '全选回收站条目', exact: true }).click()
  await recycle.getByRole('status').filter({ hasText: '当前页已选 1 条，其他页或筛选外已选 62 条。' }).waitFor()
  await recycleDock.getByRole('button', { name: '取消选择回收站书签', exact: true }).click()
  await recycleSearch.fill('')
  await recycle.getByRole('button', { name: '下一页', exact: true }).click()
  await recycle.getByRole('button', { name: '下一页', exact: true }).click()
  assert.equal(await recycle.locator('article').count(), 3)
  await page.screenshot({ path: path.join(output, 'recycle-pagination.png') })

  await page.goto(origin + '/src/newtab/newtab.html')
  await page.getByRole('button', { name: '打开设置', exact: true }).click()
  await page.getByRole('tab', { name: '玻璃', exact: true }).click()
  const custom = await page.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkNewTabGlassSettings')).curatorBookmarkNewTabGlassSettings)
  const blur = page.getByRole('slider', { name: '玻璃模糊', exact: true })
  await blur.waitFor()
  await blur.press('Home')
  await page.waitForFunction(async () => (await chrome.storage.local.get('curatorBookmarkNewTabGlassSettings')).curatorBookmarkNewTabGlassSettings?.blur === 0)
  await page.getByRole('button', { name: '撤销本次调整', exact: true }).click()
  await page.waitForFunction(async expected => {
    const settings = (await chrome.storage.local.get('curatorBookmarkNewTabGlassSettings')).curatorBookmarkNewTabGlassSettings
    return settings?.blur === expected.blur && settings.tint === expected.tint
  }, custom)
  await page.getByRole('slider', { name: '底色深浅', exact: true }).press('End')
  await page.waitForFunction(async () => (await chrome.storage.local.get('curatorBookmarkNewTabGlassSettings')).curatorBookmarkNewTabGlassSettings?.tint === 60)
  await page.screenshot({ path: path.join(output, 'glass-controls.png') })
  await page.reload()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('curator-newtab-glass-v1')).tint), 60)

  // R4-5: New Tab command palette & Digest widget both open #inbox, triage same item, show empty state, and retry failed opens
  const r45Item = await worker.evaluate(async () => {
    const r45Folder = await chrome.bookmarks.create({ parentId: '1', title: 'R4-5 待整理夹' })
    const bm = await chrome.bookmarks.create({ parentId: r45Folder.id, title: 'R4-5 队列验证书签', url: 'https://r4-5.invalid/triage-single' })
    const item = {
      captureId: 'r45-capture-1',
      bookmarkId: bm.id,
      title: bm.title,
      url: bm.url,
      inboxFolderId: r45Folder.id,
      originalParentId: r45Folder.id,
      status: 'needs-review',
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    await chrome.storage.local.set({
      curatorBookmarkInboxState: { version: 1, folderId: r45Folder.id, items: [item] },
      curatorBookmarkAddHistory: [],
      curatorBookmarkNewTabModuleSettings: { digest: true }
    })
    return item
  })
  await page.reload()
  const searchBox = page.locator('[role="combobox"]').first()
  await searchBox.waitFor()
  await searchBox.click()
  await searchBox.fill('>待整理')
  const openInboxOption = page.locator('#newtab-search-suggestions [role="option"]').filter({ hasText: '打开待整理' }).first()
  await openInboxOption.waitFor()
  const optionText = await openInboxOption.innerText()
  assert.match(optionText, /待整理队列/)
  assert.doesNotMatch(optionText, /自动分析记录/)
  await searchBox.press('ArrowDown')
  await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions [role="option"][aria-selected="true"]')?.textContent?.includes('打开待整理'))
  const [cmdInboxPage] = await Promise.all([
    context.waitForEvent('page'),
    searchBox.press('Enter')
  ])
  await cmdInboxPage.waitForLoadState('domcontentloaded')
  assert.equal(cmdInboxPage.url(), origin + '/src/options/options.html#inbox')
  await cmdInboxPage.getByRole('heading', { name: '待整理 1 条', exact: true }).waitFor()
  await cmdInboxPage.getByText(r45Item.title, { exact: true }).waitFor()
  await cmdInboxPage.close()

  // Simulate string rejection, cross-target success not clearing #inbox notice, callback-only lastError, and single-tab retry
  await page.evaluate(() => {
    const origCreate = chrome.tabs.create.bind(chrome.tabs)
    let releaseOther = null
    window.__r45TabsState = {
      inboxCalls: 0,
      otherPending: false,
      mode: 'string-reject',
      releaseOther() { releaseOther?.() },
      restore() { chrome.tabs.create = origCreate }
    }
    chrome.tabs.create = (opts, cb) => {
      if (opts?.url?.includes('#bookmarks')) {
        window.__r45TabsState.otherPending = true
        return new Promise((resolve) => {
          releaseOther = () => resolve(origCreate(opts))
        })
      }
      window.__r45TabsState.inboxCalls += 1
      if (window.__r45TabsState.mode === 'string-reject') {
        window.__r45TabsState.mode = 'callback-last-error'
        return Promise.reject('策略限制')
      }
      if (window.__r45TabsState.mode === 'callback-last-error') {
        window.__r45TabsState.mode = 'succeed'
        setTimeout(() => {
          const prev = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError')
          Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, get: () => ({ message: '回调通道受限' }) })
          try { cb?.(undefined) } finally {
            if (prev) Object.defineProperty(chrome.runtime, 'lastError', prev)
            else delete chrome.runtime.lastError
          }
        }, 15)
        return undefined
      }
      return origCreate(opts)
    }
  })
  const pagesBeforeRetry = context.pages().length
  // Start an unrelated #bookmarks open that hangs
  await searchBox.click()
  await searchBox.fill('>打开书签管理')
  await page.locator('#newtab-search-suggestions [role="option"]').filter({ hasText: '打开书签管理' }).first().waitFor()
  await searchBox.press('ArrowDown')
  await searchBox.press('Enter')
  await page.waitForFunction(() => Boolean(window.__r45TabsState?.otherPending))

  // Trigger #inbox which fails with string rejection '策略限制'
  await searchBox.click()
  await searchBox.fill('>待整理')
  await openInboxOption.waitFor()
  await searchBox.press('ArrowDown')
  await searchBox.press('Enter')
  const noticeToast = page.locator('[data-toast-id="newtab-notice-toast"]')
  await noticeToast.waitFor()
  assert.match(await noticeToast.innerText(), /无法打开待整理/)
  assert.match(await noticeToast.innerText(), /策略限制/)
  assert.equal(context.pages().length, pagesBeforeRetry, 'failed open must not create a tab')

  // Let unrelated #bookmarks open succeed -> must NOT dismiss #inbox error notice!
  const [otherBookmarksPage] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(() => window.__r45TabsState.releaseOther())
  ])
  await otherBookmarksPage.waitForLoadState('domcontentloaded')
  await otherBookmarksPage.close()
  assert.equal(await noticeToast.isVisible(), true, 'unrelated target success must keep #inbox failure notice visible')
  assert.match(await noticeToast.innerText(), /策略限制/)

  // Click Retry -> hits callback-only lastError -> toast re-surfaces with callback error reason
  await noticeToast.getByRole('button', { name: '重试', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('[data-toast-id="newtab-notice-toast"]')?.textContent?.includes('回调通道受限'))
  assert.equal(context.pages().length, pagesBeforeRetry, 'callback error must not count as success or open a tab')

  // Click Retry again -> succeeds and opens exactly 1 #inbox tab
  const [retriedInboxPage] = await Promise.all([
    context.waitForEvent('page'),
    noticeToast.getByRole('button', { name: '重试', exact: true }).click()
  ])
  await noticeToast.waitFor({ state: 'hidden' })
  await retriedInboxPage.waitForLoadState('domcontentloaded')
  assert.equal(retriedInboxPage.url(), origin + '/src/options/options.html#inbox')
  assert.equal(context.pages().length, pagesBeforeRetry + 1, 'retry must open exactly one target tab')
  assert.equal(await page.evaluate(() => window.__r45TabsState.inboxCalls), 3)
  await retriedInboxPage.getByRole('heading', { name: '待整理 1 条', exact: true }).waitFor()
  await retriedInboxPage.close()
  await page.evaluate(() => { window.__r45TabsState?.restore?.(); delete window.__r45TabsState })

  // Verify wallpaper settings #background-status was never polluted by the failed open
  await page.getByRole('button', { name: '打开设置', exact: true }).click()
  await page.getByRole('tab', { name: '外观', exact: true }).click()
  const bgStatusText = await page.locator('#background-status').innerText()
  assert.doesNotMatch(bgStatusText, /打开失败|模拟标签页受限|设置页/)
  await page.keyboard.press('Escape')
  await page.locator('#background-status').waitFor({ state: 'hidden' })

  // Digest widget entry opens the same #inbox queue, completes triage, and shows empty state
  const inboxWidgetTab = page.locator('#newtab-digest-tab-inbox')
  await inboxWidgetTab.waitFor()
  await inboxWidgetTab.click()
  const [widgetInboxPage] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('button', { name: '前往整理', exact: true }).click()
  ])
  await widgetInboxPage.waitForLoadState('domcontentloaded')
  assert.equal(widgetInboxPage.url(), origin + '/src/options/options.html#inbox')
  await widgetInboxPage.getByRole('heading', { name: '待整理 1 条', exact: true }).waitFor()
  await widgetInboxPage.getByText(r45Item.title, { exact: true }).waitFor()
  await widgetInboxPage.getByRole('button', { name: '保留原位', exact: true }).click()
  await widgetInboxPage.getByRole('heading', { name: '待整理 0 条', exact: true }).waitFor()
  await widgetInboxPage.getByText('没有待整理的书签', { exact: true }).waitFor()
  await widgetInboxPage.close()

  // Re-opening via command palette when queue is empty shows the inbox empty state
  await searchBox.click()
  await searchBox.fill('>待整理')
  await openInboxOption.waitFor()
  await searchBox.press('ArrowDown')
  const [emptyInboxPage] = await Promise.all([
    context.waitForEvent('page'),
    searchBox.press('Enter')
  ])
  await emptyInboxPage.waitForLoadState('domcontentloaded')
  assert.equal(emptyInboxPage.url(), origin + '/src/options/options.html#inbox')
  await emptyInboxPage.getByText('没有待整理的书签', { exact: true }).waitFor()
  await emptyInboxPage.close()

  assert.deepEqual(errors, [])
  console.log('Organizing workflows passed: 230 pending items, pagination, stale records, live counts, capture mode, legacy AI link, backup disclosure, cross-page recycle selection and clearing, glass controls and undo.')
} finally {
  await context.close()
  if (path.dirname(profile) === root) await rm(profile, { recursive: true, force: true })
}
