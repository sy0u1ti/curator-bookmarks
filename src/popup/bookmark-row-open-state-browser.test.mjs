import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

function fitsViewport(box, width, height) {
  return box && box.width > 0 && box.height > 0 && box.left >= -0.5 && box.top >= -0.5 &&
    box.right <= width + 0.5 && box.bottom <= height + 0.5
}

async function checkHelpRow(page, surface) {
  const embedded = surface === 'options'
  const region = embedded ? '#bookmarks [data-popup-embedded="options"] .options-bookmarks-search-stage' : '#popup-app-shell header.hero'
  const helpButtons = ['#search-help-toggle', '#popup-keyboard-help']
  const order = embedded ? ['#search-input', '#popup-open-tabs-toggle', ...helpButtons] : ['.hero-logo', ...helpButtons, '#popup-open-tabs-toggle']
  const { counts, boxes, width, height } = await page.evaluate(({ region, order }) => {
    const row = document.querySelector(region)
    const counts = ['#search-help-toggle, button[aria-label="查看高级搜索语法"]', '#popup-keyboard-help, button[aria-label="查看键盘帮助"]']
      .map(selector => document.querySelectorAll(selector).length)
    const boxes = order.map(selector => {
      const element = row?.querySelector(selector)
      return element?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? element.getBoundingClientRect().toJSON() : null
    })
    return { counts, boxes, width: innerWidth, height: innerHeight }
  }, { region, order })
  assert.deepEqual(counts, [1, 1], surface + ': expected one search syntax button and one keyboard help button in the document')
  for (const [index, box] of boxes.entries()) {
    assert.ok(fitsViewport(box, width, height), surface + ': expected ' + order[index] + ' visible in ' + region + ': ' + JSON.stringify(box))
    if (!index) continue
    const previous = boxes[index - 1]
    assert.ok(previous.right <= box.left + 0.5 && Math.max(previous.top, box.top) < Math.min(previous.bottom, box.bottom),
      surface + ': expected one left-to-right row: ' + order.join(' → ') + '; got ' + JSON.stringify(boxes))
    if (helpButtons.includes(order[index])) {
      assert.ok(box.left - previous.right <= box.width, surface + ': ' + order[index] + ' is not beside ' + order[index - 1])
    }
  }
}

async function checkAndDismissHelp(page, surface, selector, screenshots) {
  await page.waitForSelector(selector, { state: 'visible' })
  await page.waitForFunction(selector => {
    const panel = document.querySelector(selector)
    return panel?.matches('[data-open]:not([data-starting-style])') && getComputedStyle(panel).opacity === '1' &&
      !panel.getAnimations().some(animation => animation.playState === 'running')
  }, selector)
  if (screenshots) await page.screenshot({ path: path.join(screenshots, surface + '-' + selector.slice(1) + '.png') })
  const { count, box, width, height } = await page.evaluate(selector => {
    const panels = document.querySelectorAll(selector)
    return { count: panels.length, box: panels[0].getBoundingClientRect().toJSON(), width: innerWidth, height: innerHeight }
  }, selector)
  assert.equal(count, 1, surface + ': expected a single ' + selector)
  assert.ok(fitsViewport(box, width, height), surface + ': ' + selector + ' escapes the viewport: ' + JSON.stringify({ box, width, height }))
  await page.keyboard.press('Escape')
  await page.waitForSelector(selector, { state: 'hidden' })
  assert.equal(await page.evaluate(() => window.__curatorQa.closed), false, surface + ': Escape must close just the help layer')
}

async function checkSearchComposition(page, [liveId, closedId]) {
  await page.focus('#search-input')
  await page.evaluate(() => {
    document.querySelector('#search-input').select()
    window.__rowAudit.beforeComposition = [...document.querySelectorAll('#popup-search-results [role="row"]')]
  })
  for (const text of ['she', 'sheji']) {
    await page.cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    assert.ok(await page.evaluate(async text => {
      await new Promise(requestAnimationFrame)
      const input = document.querySelector('#search-input')
      const list = document.querySelector('#popup-search-results')
      const rows = [...list.querySelectorAll('[role="row"]')]
      return input.value === text && !input.hasAttribute('aria-activedescendant') && list.inert &&
        rows.length === 2 && rows.every((row, index) => row === window.__rowAudit.beforeComposition[index])
    }, text), 'IME preedit must preserve the visible rows and suspend their actions')
  }
  await page.cdp('Input.insertText', { text: '设计' })
  await page.waitForFunction(({ liveId, closedId }) => {
    return document.querySelector('#search-input').value === '设计' && !document.querySelector('#popup-search-results').inert &&
      !document.getElementById('popup-search-result-' + liveId) && document.getElementById('popup-search-result-' + closedId)
  }, { liveId, closedId })
  assert.equal(await page.evaluate(() => window.__curatorQa.createdTabs.length), 0)
}

async function checkSearchRefresh(page, [liveId, closedId]) {
  await page.fill('#search-input', 'url:live')
  await page.waitForSelector('#popup-search-result-' + liveId)
  await page.evaluate(() => {
    const list = document.getElementById('popup-search-results')
    const audit = window.__rowAudit
    audit.unstableFrames = 0
    const sample = () => {
      const row = list.querySelector('[role="row"]')
      if (!row || getComputedStyle(row).transform !== 'none' || Number(getComputedStyle(row).opacity) < 0.5 ||
        Number(getComputedStyle(row.querySelector('.popup-row-copy')).opacity) < 0.5 ||
        document.querySelector('.curator-list-exit-ghost')) audit.unstableFrames++
      audit.frame = requestAnimationFrame(sample)
    }
    sample()
  })
  await page.fill('#search-input', 'url:cl')
  await page.waitForSelector('#popup-search-result-' + closedId)
  await page.evaluate(() => {
    window.__rowAudit.match = document.querySelector('#popup-search-results [role="row"]')
  })
  await page.keyboard.type('osed')
  const refresh = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(resolve))
    const audit = window.__rowAudit
    cancelAnimationFrame(audit.frame)
    return { unstableFrames: audit.unstableFrames, sameRow: audit.match.isConnected }
  })
  assert.equal(refresh.unstableFrames, 0, 'Replacing all matches must show the new result immediately at its final position')
  assert.equal(refresh.sameRow, true, 'Refining a match must keep the row mounted')

  // Pause the first status-filter read to check both sides of the loading delay.
  await page.evaluate(() => {
    const list = document.getElementById('popup-search-results')
    const audit = window.__rowAudit
    const read = chrome.storage.local.get.bind(chrome.storage.local)
    chrome.storage.local.get = (keys, ...args) => {
      if (!Array.isArray(keys) || !keys.includes('curatorBookmarkDetectionHistory')) return read(keys, ...args)
      chrome.storage.local.get = read
      requestAnimationFrame(() => {
        audit.retained = list.inert && audit.match.isConnected && !document.getElementById('view-caption').textContent
      })
      return new Promise(resolve => { audit.resumeStatus = () => resolve(read(keys)) })
    }
  })
  await page.fill('#search-input', 'url:live -is:broken')
  await page.waitForFunction(() => document.getElementById('view-caption').textContent.includes('搜索中'))
  assert.equal(await page.evaluate(() => window.__rowAudit.retained), true, 'Short waits must retain inert rows without a progress flash')
  const retained = await page.evaluate(() => document.getElementById('popup-search-results').inert &&
    window.__rowAudit.match.isConnected && !document.querySelector('#popup-search-results [aria-label="搜索中"]'))
  assert.ok(retained, 'A slow lookup should report progress in the header without replacing the last match')
  await page.press('#search-input', 'Enter')
  assert.equal(await page.evaluate(() => window.__curatorQa.createdTabs.length), 0)
  await page.evaluate(() => window.__rowAudit.resumeStatus())
  await page.waitForFunction(() => window.__curatorQa.createdTabs.length === 1)
  assert.deepEqual(await page.evaluate(() => [
    window.__curatorQa.createdTabs[0].url, document.getElementById('view-caption').textContent,
    document.getElementById('popup-search-results').inert
  ]), ['https://qa.example.test/live', '', false])
}

export async function verifyBookmarkRows(task, { extension, output, screenshots, reuseSpace }) {
  const management = reuseSpace ? await task.newPage() : task.page('p1')
  let extensionId, page
  let measurementsPassed = false
  try {
    await management.goto('chrome://extensions/')
    extensionId = (await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: extension })).id
    page = await task.newPage()
    const base = 'chrome-extension://' + extensionId + '/src/'
    const results = []
    await page.goto(base + 'options/options.html#general')
    const ids = await page.evaluate(async () => {
      const firstFolder = (await chrome.bookmarks.getTree())[0].children[0]
      if (firstFolder.title !== 'QA Bookmarks Bar' || !chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('QA bookmark isolation missing')
      await chrome.storage.local.set({ curatorBookmarkOnboardingState: { completed: true }, curatorBookmarkPopupPreferences: { naturalSearchEnabled: false } })
      const live = await chrome.bookmarks.create({ parentId: '1', title: 'QA Row Open', url: 'https://qa.example.test/live' })
      const closed = await chrome.bookmarks.create({ parentId: '1', title: 'QA Row Closed 设计', url: 'https://qa.example.test/closed' })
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
      await checkHelpRow(page, surface)
      await page.fill('#search-input', 'QA Row')
      await page.waitForSelector('#popup-search-result-' + ids[0], { state: 'visible' })
      await page.waitForSelector('#popup-search-result-' + ids[1], { state: 'visible' })
      const search = await readRow(); assert.equal(search.badge, false); assert.equal(search.queries, 0); assert.equal(search.insets[0], search.insets[1]); assert.equal(search.copyWidths[0], search.copyWidths[1]); assert.equal(search.actionOffsets[0], search.actionOffsets[1])
      await checkSearchComposition(page, ids)
      await page.evaluate(() => { window.__rowAudit.allowed = false })
      await page.click('#search-help-toggle')
      await page.waitForSelector('#popup-status-filter-pills', { state: 'visible' })
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('#popup-enable-open-tabs-indicator')) || document.querySelector('#search-help-popover').textContent.includes('开启“已打开”')), false)
      await checkAndDismissHelp(page, surface, '#search-help-popover', screenshots)
      await page.waitForFunction(() => document.activeElement?.id === 'search-help-toggle')
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'popup-keyboard-help', surface + ': Tab should reach keyboard help next')
      await page.keyboard.press('Enter')
      await checkAndDismissHelp(page, surface, '#popup-keyboard-help-dialog', screenshots)
      await page.evaluate(() => { window.__rowAudit.allowed = true })
      await page.fill('#search-input', 'has:open')
      await page.waitForFunction(ids => window.__rowAudit.scans > 0 && document.querySelector('#popup-search-result-' + ids[0]) && !document.querySelector('#popup-search-result-' + ids[1]), ids)
      await page.click('#popup-search-result-' + ids[0] + ' .popup-row-actions-trigger')
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-row-actions-trigger[aria-expanded="true"]'))), true)
      // In the narrow side panel the menu can cover the toolbar.
      await page.waitForSelector('#popup-bookmark-context-menu')
      await page.keyboard.press('Escape')
      await page.waitForSelector('#popup-bookmark-context-menu', { state: 'hidden' })
      await page.click('#popup-open-tabs-toggle')
      await page.waitForSelector('[data-open-tab-row="71"] [data-open-tab-switch="71"]', { state: 'visible' })
      await page.press('#popup-open-tabs-filter', 'ArrowUp')
      assert.ok(await page.evaluate(() => {
        const input = document.querySelector('#popup-open-tabs-filter')
        const list = document.getElementById(input.getAttribute('aria-controls'))
        const active = document.getElementById(input.getAttribute('aria-activedescendant'))
        const bounds = list?.getBoundingClientRect()
        const row = active?.getBoundingClientRect()
        return document.activeElement === input && active?.dataset.openTabRow === '95' &&
          list.scrollTop > 0 && row.top >= bounds.top && row.bottom <= bounds.bottom
      }), surface + ': wrapping to the last tab must show the whole row and keep focus in the filter')
      await page.keyboard.press('ArrowDown')
      assert.ok(await page.evaluate(() => document.querySelector('#popup-open-tabs-list').scrollTop === 0 &&
        document.querySelector('[data-open-tab-row="71"]').getAttribute('aria-selected') === 'true'))
      await page.fill('#popup-open-tabs-filter', 'QA Row')
      await page.click('#popup-open-tabs-filter')
      await page.evaluate(() => document.querySelector('#popup-open-tabs-filter').select())
      await page.cdp('Input.insertText', { text: 'Window tab' })
      await page.waitForSelector('[data-open-tab-row="72"]')
      const readable = await page.evaluate(() => {
        const row = document.querySelector('[data-open-tab-row="72"]').closest('.t-list-exit')
        return Number(getComputedStyle(row).opacity) >= 0.75 && getComputedStyle(row).transform === 'none'
      })
      assert.ok(readable, surface + ': replacing the filter by paste must keep results visible')
      await page.click('#popup-open-tabs-close')
      await page.click('#popup-search-result-' + ids[0] + ' > [role="gridcell"]:first-child > button')
      await page.waitForFunction(() => window.__curatorQa.createdTabs.some(tab => tab.active && tab.url === 'https://qa.example.test/live'))
      assert.equal(await page.evaluate(() => window.__curatorQa.updatedTabs.length), 0)
      const refresh = new URL(base + entry)
      refresh.searchParams.set('case', 'refresh')
      await page.goto(refresh.href)
      await page.waitForSelector(liveRow)
      await checkSearchRefresh(page, ids)
      results.push({ surface, width, view, search, composition: true, refresh: true, openFilter: true, normalOpen: true, tabPanel: true })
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
    measurementsPassed = true
    return results
  } finally {
    const cleanupErrors = []
    const clean = async action => {
      try { await action() } catch (error) { cleanupErrors.push(error) }
    }
    if (reuseSpace && page) await clean(() => page.close())
    if (extensionId) await clean(() => extensionCommand(task, management, 'Extensions.uninstall', { id: extensionId }))
    if (reuseSpace) await clean(() => management.close())
    if (cleanupErrors.length) {
      const message = 'Bookmark QA cleanup failed: ' + cleanupErrors.map(String).join('; ')
      if (measurementsPassed) throw new AggregateError(cleanupErrors, message)
      console.warn(message)
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } = await import('../testing/ego-qa-extension.mjs')
  const space = parseEgoSpaceArg()
  const temp = path.resolve('.tmp'); await mkdir(temp, { recursive: true })
  const root = await mkdtemp(path.join(temp, 'bookmark-rows-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Bookmark Rows', root })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + function () {
    if (!chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('Expected QA extension')
    window.__rowAudit = { scans: 0, allowed: true }
    const tab = { id: 71, windowId: 1, active: true, index: 0, title: 'QA Row Open', url: 'https://qa.example.test/live' }
    const extraTabs = Array.from({ length: 24 }, (_, index) => ({
      id: 72 + index, windowId: 1, active: false, index: index + 1,
      title: `Window tab ${index}`, url: `https://qa.example.test/tab/${index}`
    }))
    const respond = (value, callback) => { if (callback) queueMicrotask(() => callback(value)); return Promise.resolve(value) }
    const contains = chrome.permissions.contains.bind(chrome.permissions)
    chrome.permissions.contains = (permissions, callback) => permissions.permissions?.includes('tabs') ? respond(window.__rowAudit.allowed, callback) : contains(permissions, callback)
    chrome.tabs.query = (query, callback) => {
      if (query.currentWindow && !query.active) return respond([tab, ...extraTabs], callback)
      if (!Object.keys(query).length) {
        window.__rowAudit.scans++
        if (window.__rowAudit.hold) return new Promise(resolve => {
          window.__rowAudit.release = () => { window.__rowAudit.hold = false; resolve(respond([tab], callback)) }
        })
      }
      return respond([tab], callback)
    }
  }.toString() + ')();\n')
  const screenshots = process.argv.includes('--screenshots') ? path.resolve('output/popup-help-layout') : null
  if (screenshots) {
    await mkdir(screenshots, { recursive: true })
    console.log('Help layout screenshots:', screenshots)
  }
  await runEgoScenario({ root, space, title: 'Curator bookmark rows ' + Date.now(), scenarioFile: fileURLToPath(import.meta.url), exportName: 'verifyBookmarkRows', config: { extension, output: screenshots || root, screenshots, reuseSpace: space !== null } })
}
