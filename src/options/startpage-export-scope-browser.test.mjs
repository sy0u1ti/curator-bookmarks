import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { extensionCommand } from '../testing/ego-extension-command.mjs'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'

const card = '#settings-startpage-export'
const scope = '#startpage-export-scope-control'
const preview = '#startpage-export-preview'
const dialog = '#startpage-preview-dialog'
const download = '#startpage-export-download'
const status = '#startpage-export-status .curator-status-message-live'
const longName = '将要分享的目录-' + 'CurrentProject'.repeat(9) + '-资料'

function installExportProbe() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Startpage Scope') throw new Error('Expected isolated QA extension')
  const qa = window.qaExport = { hold: false, release: null, oldRead: false, oldReply: null, delayEvents: false, events: [], files: [], previews: 0 }
  const read = chrome.bookmarks.getTree.bind(chrome.bookmarks)
  const pending = []
  chrome.bookmarks.getTree = (...args) => {
    if (qa.malformed) {
      if (typeof args[0] !== 'function') return Promise.resolve(undefined)
      queueMicrotask(() => args[0](undefined))
      return
    }
    if (qa.oldRead && typeof args[0] === 'function') {
      qa.oldRead = false
      return read(tree => { qa.oldReply = () => { qa.oldReply = null; args[0](tree) } })
    }
    if (!qa.hold) return read(...args)
    let promise
    if (typeof args[0] === 'function') pending.push(args[0])
    else promise = new Promise((resolve, reject) => pending.push(tree => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(tree)))
    qa.release = async failure => {
      qa.hold = false
      qa.release = null
      const callbacks = pending.splice(0)
      if (!failure) { const tree = await read(); callbacks.forEach(deliver => deliver(tree)); return }
      const previous = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError')
      Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: 'QA 读取当前书签树失败' } })
      try { callbacks.forEach(deliver => deliver(undefined)) } finally {
        if (previous) Object.defineProperty(chrome.runtime, 'lastError', previous)
        else delete chrome.runtime.lastError
      }
    }
    return promise
  }
  for (const name of ['onCreated', 'onRemoved']) {
    const event = chrome.bookmarks[name]
    const fire = event.fire.bind(event)
    event.fire = args => qa.delayEvents ? qa.events.push(() => fire(args)) : fire(args)
  }
  const blobs = new Map()
  const createUrl = URL.createObjectURL.bind(URL)
  URL.createObjectURL = blob => {
    const url = createUrl(blob)
    if (blob.type.startsWith('text/html')) blobs.set(url, blob)
    return url
  }
  const click = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) return click.call(this)
    const file = blobs.get(this.href)
    if (!file) throw new Error('Unknown QA download')
    qa.files.push(file)
    blobs.delete(this.href)
  }
  new MutationObserver(records => {
    for (const entry of records) for (const node of entry.addedNodes) {
      if (node.nodeType === 1 && (node.id === 'startpage-preview-dialog' || node.querySelector('#startpage-preview-dialog'))) qa.previews++
    }
  }).observe(document.documentElement, { subtree: true, childList: true })
}

async function selectScope(page, name, keyboard = false) {
  if (keyboard) await page.keyboard.press('Enter')
  else await page.click(scope)
  await page.waitForFunction(name => [...document.querySelectorAll('[role="listbox"] [role="option"]')]
    .some(option => !option.hasAttribute('data-disabled') && option.textContent.trim().endsWith(name)), name)
  if (keyboard) {
    const limit = await page.evaluate(() => document.querySelectorAll('[role="listbox"] [role="option"]').length + 1)
    await page.keyboard.press('Home')
    let reached = false
    for (let step = 0; step < limit; step++) {
      reached = await page.evaluate(async name => {
        await new Promise(resolve => requestAnimationFrame(resolve))
        return document.querySelector('[role="option"][data-highlighted]')?.textContent.trim().endsWith(name) === true
      }, name)
      if (reached) break
      await page.keyboard.press('ArrowDown')
    }
    assert.ok(reached, 'keyboard could not highlight ' + name)
    await page.keyboard.press('Enter')
  } else {
    const matches = await page.evaluate(name => [...document.querySelectorAll('[role="listbox"] [role="option"]')]
      .flatMap((node, index) => !node.hasAttribute('data-disabled') && node.textContent.trim().endsWith(name) ? [index] : []), name)
    assert.equal(matches.length, 1)
    await page.click('[role="listbox"] [role="option"] >> nth=' + matches[0])
  }
  await page.waitForFunction(({ scope, name }) => document.querySelector(scope)?.textContent.trim().endsWith(name) &&
    !document.querySelector('[role="listbox"]'), { scope, name })
}

const counts = page => page.evaluate(() => [window.qaExport.files.length, window.qaExport.previews])
const waitReady = page => page.waitForSelector(download + ':enabled')
const waitForChoice = page => page.waitForFunction(({ scope, preview, download }) =>
  document.querySelector(scope)?.textContent === '请选择导出范围' && !document.querySelector(scope).disabled &&
  document.querySelector(preview)?.disabled && document.querySelector(download)?.disabled, { scope, preview, download })
const waitInvalid = page => page.waitForFunction(({ scope, preview, download, status, dialog }) =>
  document.querySelector(scope)?.textContent === '重新选择目录' && !document.querySelector(scope).disabled &&
  document.querySelector(preview)?.disabled && document.querySelector(download)?.disabled &&
  document.querySelector(status)?.textContent.includes('原目录已不可用') && !document.querySelector(dialog), { scope, preview, download, status, dialog })

const replaceFolder = (page, id) => page.evaluate(async ({ id, name }) => {
  await chrome.bookmarks.removeTree(id)
  const next = await chrome.bookmarks.create({ parentId: '1', title: name })
  const child = await chrome.bookmarks.create({ parentId: next.id, title: '替代目录专有书签', url: 'https://scope.example.test/' + next.id })
  return { folder: next.id, child: child.id }
}, { id, name: longName })

const lastFileIds = page => page.evaluate(async () => {
  const html = await window.qaExport.files.at(-1).text()
  const data = new DOMParser().parseFromString(html, 'text/html').getElementById('curator-startpage-data')
  return JSON.parse(data.textContent).bookmarks.map(bookmark => bookmark.id)
})

async function checkDisabledLabel(page, screenshot) {
  const bounds = await page.evaluate(({ card, download }) => {
    document.querySelector(card).scrollIntoView({ block: 'center', behavior: 'instant' })
    const button = document.querySelector(download), range = document.createRange()
    range.selectNodeContents(button.querySelector('span'))
    const rect = range.getBoundingClientRect()
    return { x: Math.ceil(rect.left), y: Math.ceil(rect.top), width: Math.floor(rect.width), height: Math.floor(rect.height),
      disabled: button.disabled, transition: getComputedStyle(button).transitionProperty }
  }, { card, download })
  assert.ok(bounds.disabled && bounds.transition === 'none', 'disabled foreground and background must not crossfade past each other')
  const { data } = await page.cdp('Page.captureScreenshot', { format: 'png' })
  if (screenshot) await writeFile(screenshot, Buffer.from(data, 'base64'))
  const ratio = await page.evaluate(async ({ data, bounds }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), byte => byte.charCodeAt(0))], { type: 'image/png' }))
    const { x, y, width, height } = bounds
    const ctx = new OffscreenCanvas(width, height).getContext('2d')
    ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height)
    bitmap.close()
    const pixels = ctx.getImageData(0, 0, width, height).data, levels = []
    const linear = value => value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4
    for (let pos = 0; pos < pixels.length; pos += 4) levels.push(0.2126 * linear(pixels[pos]) + 0.7152 * linear(pixels[pos + 1]) + 0.0722 * linear(pixels[pos + 2]))
    levels.sort((left, right) => left - right)
    return (levels[Math.floor(levels.length * 0.97)] + 0.05) / (levels[Math.floor(levels.length * 0.03)] + 0.05)
  }, { data, bounds })
  assert.ok(ratio >= 3, 'rendered disabled download label is too faint: ' + ratio)
  return Number(ratio.toFixed(2))
}

async function checkDownload(page, expectedIds, double = false) {
  const before = (await counts(page))[0]
  if (double) await page.evaluate(selector => { const node = document.querySelector(selector); node.click(); node.click() }, download)
  else await page.click(download)
  await page.waitForFunction(before => window.qaExport.files.length === before + 1, before)
  await waitReady(page)
  const ids = await lastFileIds(page)
  assert.deepEqual(ids.sort(), [...expectedIds].sort())
  assert.equal((await counts(page))[0], before + 1)
}

export async function checkStartpageScope(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  let page
  let stage = 'setup'
  try {
    page = await task.newPage()
    const base = 'chrome-extension://' + id
    await page.goto(base + '/qa-scope-seed.html')
    const seeded = await page.evaluate(async name => {
      if ((await chrome.bookmarks.getTree())[0].children[0].title !== 'QA Bookmarks Bar') throw new Error('QA bookmark isolation missing')
      const folder = await chrome.bookmarks.create({ parentId: '1', title: name })
      const nested = await chrome.bookmarks.create({ parentId: folder.id, title: '子目录' })
      const add = (parentId, title) => chrome.bookmarks.create({ parentId, title, url: 'https://scope.example.test/' + encodeURIComponent(title) })
      const inside = await add(folder.id, '目录内'), descendant = await add(nested.id, '子目录内'), outside = await add('2', '不应分享')
      return { folder: folder.id, ids: [inside.id, descendant.id], outside: outside.id }
    }, longName)
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.goto(base + '/src/options/options.html#backup:startpage')
    await waitForChoice(page)
    await selectScope(page, longName)
    await page.click(preview)
    await page.waitForSelector(dialog + ' article[data-bookmark-id]')
    const previewIds = await page.evaluate(dialog => [...document.querySelectorAll(dialog + ' article')].map(node => node.dataset.bookmarkId), dialog)
    assert.deepEqual(previewIds.sort(), [...seeded.ids].sort())
    await page.click(dialog + ' button[aria-label="关闭导航页预览"]')
    await page.waitForSelector(dialog, { state: 'detached' })
    await checkDownload(page, seeded.ids)

    const validCounts = await counts(page)
    stage = 'delete D while the panel stays mounted'
    let current = await replaceFolder(page, seeded.folder)
    assert.notEqual(current.folder, seeded.folder)
    await waitInvalid(page)
    await page.evaluate(({ preview, download }) => { document.querySelector(preview).click(); document.querySelector(download).click() }, { preview, download })
    assert.deepEqual(await counts(page), validCounts)
    for (const width of [1440, 768, 390]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await page.waitForFunction(width => innerWidth === width, width)
      assert.deepEqual(await page.evaluate(({ card, status, scope, name }) => {
        const row = document.querySelector(card), feedback = document.querySelector(status), trigger = document.querySelector(scope)
        const action = document.getElementById('startpage-export-download').getBoundingClientRect(), copy = feedback.getBoundingClientRect()
        return { oldName: feedback.textContent.includes(name), overflow: row.scrollWidth > row.clientWidth + 1 || feedback.scrollWidth > feedback.clientWidth + 1,
          overlap: copy.left < action.right && copy.right > action.left && copy.top < action.bottom && copy.bottom > action.top,
          reselectClipped: trigger.querySelector('.base-select-value').scrollWidth > trigger.querySelector('.base-select-value').clientWidth + 1 }
      }, { card, status, scope, name: longName }), { oldName: true, overflow: false, overlap: false, reselectClipped: false }, 'invalid scope at ' + width)
    }
    const labelContrast = await checkDisabledLabel(page, config.screenshot)
    stage = 'reselect same-name replacement by keyboard'
    await page.focus(card + ' button[aria-expanded="true"]')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(scope => document.activeElement === document.querySelector(scope), scope), true, 'Tab reaches scope after the header controls')
    await selectScope(page, longName, true)
    await checkDownload(page, [current.child], true)

    await page.evaluate(() => { window.qaExport.delayEvents = true })
    const previewDownload = dialog + ' .curator-dialog-footer button:last-child'
    for (const action of [preview, download, previewDownload]) {
      stage = 'folder removed before read: ' + action
      if (action === preview) {
        await page.evaluate(async child => {
          window.qaExport.oldRead = true
          await chrome.bookmarks.update(child, { title: '已更新的书签标题' })
        }, current.child)
        await page.waitForFunction(() => typeof window.qaExport.oldReply === 'function')
      }
      if (action === previewDownload) {
        await page.click(preview)
        await page.waitForSelector(dialog + ' article[data-bookmark-id="' + current.child + '"]')
      }
      const before = await counts(page)
      await page.evaluate(() => { window.qaExport.hold = true })
      await page.click(action)
      await page.waitForFunction(() => typeof window.qaExport.release === 'function' && document.querySelector('#settings-startpage-export')?.getAttribute('aria-busy') === 'true')
      assert.equal(await page.evaluate(scope => document.querySelector(scope).textContent.trim().endsWith('资料'), scope), true)
      current = await replaceFolder(page, current.folder)
      await page.evaluate(() => window.qaExport.release())
      await waitInvalid(page)
      if (action === preview) {
        stage = 'new background refresh while the older snapshot is still in flight'
        await page.evaluate(async child => {
          window.qaExport.hold = true
          await chrome.bookmarks.update(child, { title: '新目录内再次更新' })
        }, current.child)
        await page.waitForFunction(() => typeof window.qaExport.release === 'function' && typeof window.qaExport.oldReply === 'function')
        await page.evaluate(() => window.qaExport.release())
        await waitInvalid(page)
        await page.evaluate(async () => {
          window.qaExport.oldReply()
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        })
        await waitInvalid(page)
      }
      assert.deepEqual(await counts(page), before, 'a lost scope must produce neither a new preview nor a file')
      await selectScope(page, longName)
    }
    const beforeErrors = await counts(page)
    for (const action of [preview, download]) {
      stage = 'reject and recover read: ' + action
      await page.evaluate(() => { window.qaExport.hold = true })
      await page.click(action)
      await page.waitForFunction(() => typeof window.qaExport.release === 'function' && document.querySelector('#settings-startpage-export')?.getAttribute('aria-busy') === 'true')
      await page.evaluate(() => window.qaExport.release(true))
      await page.waitForFunction(status => document.querySelector(status)?.textContent.includes('QA 读取当前书签树失败'), status)
      assert.deepEqual(await counts(page), beforeErrors)
      await page.click('#startpage-export-retry')
      await waitReady(page)
    }
    stage = 'explicit recovery and full-library export'
    await selectScope(page, '全部书签')
    await selectScope(page, longName)
    await checkDownload(page, [current.child], true)
    await selectScope(page, '全部书签')
    stage = 'malformed tree receipt must not become an empty full-library export'
    const beforeMalformed = await counts(page)
    for (const entry of ['refresh', 'preview', 'download']) {
      stage = 'malformed receipt: ' + entry
      await page.evaluate(() => { window.qaExport.malformed = true })
      if (entry === 'refresh') await page.evaluate(async child => { await chrome.bookmarks.update(child, { title: '后台重读' }) }, current.child)
      else await page.click(entry === 'download' ? download : preview)
      await page.waitForFunction(({ status, download }) => document.querySelector(status)?.textContent.includes('书签树数据无效') &&
        document.querySelector(download)?.disabled && document.getElementById('startpage-export-retry') && !document.querySelector('#settings-startpage-export[aria-busy="true"]'), { status, download })
      assert.deepEqual(await counts(page), beforeMalformed)
      await page.evaluate(() => { window.qaExport.malformed = false })
      await page.click('#startpage-export-retry')
      await waitReady(page)
    }
    await checkDownload(page, [current.child, seeded.outside])
    await page.evaluate(() => { const qa = window.qaExport; qa.delayEvents = false; qa.events.splice(0).forEach(emit => emit()) })
    assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
    await page.evaluate(() => { location.hash = 'bookmarks' })
    await page.waitForSelector(card, { state: 'detached' })
    await page.evaluate(() => { location.hash = 'backup:startpage' })
    await waitReady(page)
    assert.equal(await page.evaluate(scope => document.querySelector(scope).textContent, scope), '全部书签')
    stage = 'remove D in bookmark management, then return in the same document'
    await selectScope(page, longName)
    const beforeRemount = await counts(page)
    await page.evaluate(() => { location.hash = 'bookmarks' })
    await page.waitForSelector(card, { state: 'detached' })
    const replacement = await replaceFolder(page, current.folder)
    assert.notEqual(replacement.folder, current.folder)
    await page.evaluate(() => { location.hash = 'backup:startpage' })
    await page.waitForSelector(scope + ':enabled')
    if (await page.evaluate(download => !document.querySelector(download).disabled, download)) {
      await page.click(download)
      await page.waitForFunction(before => window.qaExport.files.length > before, beforeRemount[0])
      assert.fail('unapproved full-library download after remount: ' + JSON.stringify(await lastFileIds(page)))
    }
    await waitInvalid(page)
    assert.deepEqual(await counts(page), beforeRemount)
    await selectScope(page, longName)
    await checkDownload(page, [replacement.child])
    const independent = await task.newPage()
    await independent.goto(base + '/src/options/options.html#backup:startpage')
    await waitForChoice(independent)
    return { initialSubtreeIds: seeded.ids, explicitAllIds: [current.child, seeded.outside], invalidOutputs: 0, retainedInDocument: true,
      blockedReads: ['preview', 'download', 'preview footer download'], independentBackgroundRead: true, readFailures: 2, malformedFailures: 3, keyboardReselectionWidth: 390, labelContrast }
  } catch (error) {
    const state = page && await page.evaluate(({ scope, status }) => ({
      scope: document.querySelector(scope)?.textContent, status: document.querySelector(status)?.textContent,
      options: [...document.querySelectorAll('[role="option"]')].map(node => node.textContent),
      focused: document.activeElement?.id, paused: Boolean(window.qaExport?.release),
      downloads: window.qaExport?.files.length, previews: window.qaExport?.previews
    }), { scope, status })
    throw new Error(stage + ': ' + error.message + '; ' + JSON.stringify(state), { cause: error })
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'startpage-scope-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Startpage Scope', root, entries: ['options'] })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + installExportProbe.toString() + ')();\n')
  await writeFile(path.join(extension, 'qa-scope-seed.html'), '<!doctype html><meta charset="utf-8"><script src="/qa-bookmarks.js"></script><title>QA scope seed</title>')
  const screenshot = process.argv.includes('--screenshots') ? path.join(parent, 'r7-1-missing-390.png') : null
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Startpage Scope', scenarioFile: process.argv[1],
    exportName: 'checkStartpageScope', config: { extension, screenshot } })
}
