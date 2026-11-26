import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

export async function verifyBookmarkRows(task, { extension, output }) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: extension })
  const page = await task.newPage()
  const base = 'chrome-extension://' + id + '/src/'
  const results = []
  try {
    await page.goto(base + 'options/options.html#general')
    const ids = await page.evaluate(async () => {
      const firstFolder = (await chrome.bookmarks.getTree())[0].children[0]
      if (firstFolder.title !== 'QA Bookmarks Bar' || !chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('QA bookmark isolation missing')
      await chrome.storage.local.set({ curatorBookmarkOnboardingState: { completed: true }, curatorBookmarkPopupPreferences: { naturalSearchEnabled: false } })
      const live = await chrome.bookmarks.create({ parentId: '1', title: 'QA Row Open', url: 'https://qa.example.test/live' })
      const closed = await chrome.bookmarks.create({ parentId: '1', title: 'QA Row Closed', url: 'https://qa.example.test/closed' })
      await chrome.storage.local.set({ curatorBookmarkNewTabActivity: { pinnedIds: [], records: { [live.id]: { bookmarkId: live.id, title: live.title, url: live.url, openCount: 3, firstOpenedAt: Date.now(), lastOpenedAt: Date.now() } } } })
      return [live.id, closed.id]
    })
    const liveRow = '.popup-main-row[data-bookmark-id="' + ids[0] + '"]'
    const readRow = () => page.evaluate(ids => {
      const rows = ids.map(id => document.querySelector('.popup-main-row[data-bookmark-id="' + id + '"]'))
      const insets = rows.map(row => getComputedStyle(row).getPropertyValue('--popup-row-copy-rest-inset').trim())
      const copyWidths = rows.map(row => row.querySelector('.popup-row-copy').getBoundingClientRect().width)
      const actionOffsets = rows.map(row => row.getBoundingClientRect().right - row.querySelector('.popup-row-actions-trigger').getBoundingClientRect().right)
      const badge = rows.some(row => row.matches('[data-has-open-tab]') || row.querySelector('.popup-open-tab-pill, [data-action="switch-open-tab"], [aria-label^="切换到已打开的标签页"]') || [...row.querySelectorAll('button')].some(button => button.textContent.trim() === '已打开'))
      return { badge, insets, copyWidths, actionOffsets, count: rows[0].querySelector('[data-open-count-badge]')?.textContent, queries: window.__rowAudit.scans }
    }, ids)
    for (const [surface, width, entry] of [['popup', 800, 'popup/popup.html'], ['sidepanel', 390, 'sidepanel/sidepanel.html'], ['options', 1440, 'options/options.html#bookmarks']]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: surface === 'popup' ? 600 : 900, deviceScaleFactor: 1, mobile: false })
      await page.goto(base + entry)
      await page.waitForSelector(liveRow, { state: 'visible' })
      await page.waitForSelector(liveRow + ' [data-open-count-badge]', { state: 'attached' })
      const view = await readRow()
      assert.equal(view.badge, false); assert.equal(view.queries, 0); assert.equal(view.insets[0], view.insets[1]); assert.equal(view.copyWidths[0], view.copyWidths[1]); assert.equal(view.actionOffsets[0], view.actionOffsets[1]); assert.ok(Number(view.count.replace(/[^0-9]/g,'')) >= 3)
      await page.screenshot({ path: path.join(output, surface + '.png') })
      await page.fill('#search-input', 'QA Row')
      await page.waitForSelector('#popup-search-result-' + ids[0], { state: 'visible' })
      await page.waitForSelector('#popup-search-result-' + ids[1], { state: 'visible' })
      const search = await readRow(); assert.equal(search.badge, false); assert.equal(search.queries, 0); assert.equal(search.insets[0], search.insets[1]); assert.equal(search.copyWidths[0], search.copyWidths[1]); assert.equal(search.actionOffsets[0], search.actionOffsets[1])
      await page.evaluate(() => { window.__rowAudit.allowed = false })
      await page.click('#search-help-toggle')
      await page.waitForSelector('#popup-status-filter-pills', { state: 'visible' })
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('#popup-enable-open-tabs-indicator')) || document.querySelector('#search-help-popover').textContent.includes('开启“已打开”')), false)
      await page.keyboard.press('Escape')
      await page.evaluate(() => { window.__rowAudit.allowed = true })
      await page.fill('#search-input', 'has:open')
      await page.waitForFunction(ids => window.__rowAudit.scans > 0 && document.querySelector('#popup-search-result-' + ids[0]) && !document.querySelector('#popup-search-result-' + ids[1]), ids)
      await page.click('#popup-search-result-' + ids[0] + ' .popup-row-actions-trigger')
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-row-actions-trigger[aria-expanded="true"]'))), true)
      await page.click('#popup-open-tabs-toggle'); await page.waitForSelector('[data-open-tab-row="71"] [data-open-tab-switch="71"]', { state: 'visible' }); await page.click('#popup-open-tabs-close')
      await page.click('#popup-search-result-' + ids[0] + ' > [role="gridcell"]:first-child > button')
      await page.waitForFunction(() => window.__curatorQa.createdTabs.some(tab => tab.active && tab.url === 'https://qa.example.test/live'))
      assert.equal(await page.evaluate(() => window.__curatorQa.updatedTabs.length), 0)
      results.push({ surface, width, view, search, openFilter: true, normalOpen: true, tabPanel: true })
    }
    for (const [query, expected] of [['has:open', 1], ['-has:open', 0]]) {
      await page.goto(base + 'popup/popup.html?case=' + expected)
      await page.waitForSelector(liveRow + ' [data-open-count-badge]', { state: 'attached' })
      await page.evaluate(() => { window.__rowAudit.hold = true })
      await page.fill('#search-input', 'QA Row Open ' + query + ' ')
      await page.press('#search-input', 'Enter')
      await page.waitForFunction(() => typeof window.__rowAudit.release === 'function')
      assert.equal(await page.evaluate(() => window.__curatorQa.createdTabs.length), 0)
      await page.evaluate(() => window.__rowAudit.release())
      if (expected) await page.waitForFunction(() => window.__curatorQa.createdTabs.length === 1)
      else await page.waitForFunction(() => document.querySelector('#content')?.innerText.includes('未找到相关书签'))
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const opened = await page.evaluate(() => window.__curatorQa.createdTabs.map(tab => tab.url))
      assert.deepEqual(opened, expected ? ['https://qa.example.test/live'] : [])
      results.push({ immediateEnter: query, opens: opened.length })
    }
    return results
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { prepareIsolatedQaExtension, runEgoScenario } = await import('../testing/ego-qa-extension.mjs')
  const temp = path.resolve('.tmp'); await mkdir(temp, { recursive: true })
  const root = await mkdtemp(path.join(temp, 'bookmark-rows-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Bookmark Rows', root })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + function () {
    if (!chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('Expected QA extension')
    window.__rowAudit = { scans: 0, allowed: true }
    const tab = { id: 71, windowId: 1, active: true, index: 0, title: 'QA Row Open', url: 'https://qa.example.test/live' }
    const respond = (value, callback) => { if (callback) queueMicrotask(() => callback(value)); return Promise.resolve(value) }
    const contains = chrome.permissions.contains.bind(chrome.permissions)
    chrome.permissions.contains = (permissions, callback) => permissions.permissions?.includes('tabs') ? respond(window.__rowAudit.allowed, callback) : contains(permissions, callback)
    chrome.tabs.query = (query, callback) => {
      if (!Object.keys(query).length) {
        window.__rowAudit.scans++
        if (window.__rowAudit.hold) return new Promise(resolve => {
          window.__rowAudit.release = () => { window.__rowAudit.hold = false; resolve(respond([tab], callback)) }
        })
      }
      return respond([tab], callback)
    }
  }.toString() + ')();\n')
  await runEgoScenario({ root, title: 'Curator bookmark rows ' + Date.now(), scenarioFile: fileURLToPath(import.meta.url), exportName: 'verifyBookmarkRows', config: { extension, output: root } })
}
