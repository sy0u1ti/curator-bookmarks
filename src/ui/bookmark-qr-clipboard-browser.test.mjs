import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { extensionCommand } from '../testing/ego-extension-command.mjs'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'

const dialog = '#bookmark-qr-dialog'
const field = dialog + ' input[aria-label="完整链接"]'
const actions = dialog + ' .curator-dialog-footer > div:first-child'
const copy = actions + ' > button:first-child'
const download = actions + ' > button:nth-child(2)'
const slot = dialog + ' .curator-dialog-footer > div:last-child'
const manual = slot + ' button'
const linkA = 'https://qr.example.test/笔记/' + '阅读与整理'.repeat(15) + '?章节=第二章&原值=%26#页尾'
const linkB = 'https://qr.example.test/另一份文档?源=书签'
const tooLong = 'https://qr.example.test/长文/' + '不应截断'.repeat(175) + '?尾=完整'

function mockClipboard() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Bookmark QR') throw new Error('Expected isolated QR QA extension')
  const qa = window.qaQr = { mode: 'allow', legacy: false, writes: [], fallback: [], focusCount: 0, held: [], timers: [], armTimer: false }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText(value) {
      qa.writes.push(value)
      if (qa.mode === 'allow') return Promise.resolve()
      if (qa.mode === 'deny') return Promise.reject(new DOMException('QA denied clipboard', 'NotAllowedError'))
      return new Promise((resolve, reject) => qa.held.push(success => success ? resolve() : reject(new Error('Late QA denial'))))
    }
  } })
  const execCommand = document.execCommand.bind(document)
  document.execCommand = (command, ...args) => {
    if (command !== 'copy') return execCommand(command, ...args)
    const active = document.activeElement
    qa.fallback.push({ selected: active?.value?.slice(active.selectionStart, active.selectionEnd), inDialog: Boolean(active?.closest('#bookmark-qr-dialog')) })
    return qa.legacy
  }
  document.addEventListener('focusin', () => { qa.focusCount++ }, true)
  const clickAnchor = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) return clickAnchor.call(this)
    qa.download = this.download
  }
  const schedule = window.setTimeout.bind(window)
  window.setTimeout = (handler, delay, ...args) => {
    if (qa.armTimer && delay === 1800 && typeof handler === 'function') {
      qa.armTimer = false
      qa.timers.push(() => handler(...args))
      return schedule(() => {}, delay)
    }
    return schedule(handler, delay, ...args)
  }
}

const setClipboard = (page, mode, legacy = false) => page.evaluate(({ mode, legacy }) => { Object.assign(window.qaQr, { mode, legacy }) }, { mode, legacy })
const waitMessage = (page, message) => page.waitForFunction(({ slot, message }) => document.querySelector(slot)?.textContent === message, { slot, message })
const waitField = (page, value) => page.waitForFunction(({ field, value }) => {
  const node = document.querySelector(field)
  return node?.readOnly && node.value === value && node.getClientRects().length > 0
}, { field, value })

async function selectByKeyboard(page, url, start = copy) {
  await page.waitForSelector(manual)
  assert.equal(await page.evaluate(start => document.activeElement === document.querySelector(start), start), true)
  for (let index = 0; index < 3; index++) {
    if (await page.evaluate(manual => document.activeElement === document.querySelector(manual), manual)) break
    await page.keyboard.press('Tab')
  }
  assert.equal(await page.evaluate(manual => document.activeElement === document.querySelector(manual), manual), true, 'manual action must be reachable by Tab')
  await page.keyboard.press('Enter')
  await waitMessage(page, '已全选，可按 Ctrl+C 或 ⌘C 复制')
  const selection = await page.evaluate(field => {
    const node = document.querySelector(field)
    return { focused: document.activeElement === node, selected: node.value.slice(node.selectionStart, node.selectionEnd),
      visibleFocus: getComputedStyle(node).outlineStyle !== 'none' && parseFloat(getComputedStyle(node).outlineWidth) > 0 }
  }, field)
  assert.deepEqual(selection, { focused: true, selected: url, visibleFocus: true })
}

async function verifyReselection(page, url, baseline, partialScreenshot) {
  const activity = () => page.evaluate(() => [window.qaQr.writes.length, window.qaQr.fallback.length, window.qaQr.focusCount])
  for (const change of ['collapse', 'partial', 'blur']) {
    const [writes, fallbacks, focuses] = await activity()
    if (change === 'collapse') await page.click(field, { position: { x: 20, y: 8 } })
    else if (change === 'partial') await page.evaluate(field => document.querySelector(field).setSelectionRange(1, 5), field)
    else await page.keyboard.press('Tab')
    const start = change === 'blur' ? copy : field
    const readSelection = () => page.evaluate(({ field, start }) => {
      const node = document.querySelector(field)
      return { focusStayed: document.activeElement === document.querySelector(start), range: [node.selectionStart, node.selectionEnd] }
    }, { field, start })
    const state = await readSelection()
    assert.equal(state.focusStayed, true, change + ': focus must follow only the user')
    if (change === 'partial') assert.deepEqual(state.range, [1, 5])
    if (change === 'collapse') assert.equal(state.range[0], state.range[1])
    await page.waitForFunction(({ slot, manual }) => !document.querySelector(slot)?.textContent.includes('已全选') &&
      document.querySelector(manual)?.getClientRects().length > 0, { slot, manual }, { timeout: 3000 }).catch(async error => {
      const message = await page.evaluate(slot => document.querySelector(slot)?.textContent, slot)
      throw new Error(change + ': stale hint or missing manual action; range=' + state.range.join(':') + ', slot=' + message, { cause: error })
    })
    assert.deepEqual(await activity(), [writes, fallbacks, focuses + (change === 'blur' ? 1 : 0)])
    assert.deepEqual(await readSelection(), state, 'offering manual copy must not change the user selection or focus')
    assert.deepEqual(await geometry(page), baseline)
    if (partialScreenshot && change === 'partial') await page.screenshot({ path: partialScreenshot })
    await selectByKeyboard(page, url, start)
  }
}

async function geometry(page) {
  return page.evaluate(({ dialog, field, copy, download, slot }) => {
    const panel = document.querySelector(dialog)
    const qr = panel.querySelector('svg[role="img"]')?.parentElement ?? panel.querySelector('.curator-dialog-body [role="alert"]')
    const boxes = [panel, qr, ...[field, copy, download, slot].map(selector => document.querySelector(selector))].map(node =>
      node ? [node.offsetLeft, node.offsetTop, node.offsetWidth, node.offsetHeight] : null)
    const rect = panel.getBoundingClientRect()
    return { boxes, overflow: document.documentElement.scrollWidth > innerWidth + 1 || panel.scrollWidth > panel.clientWidth + 1 || rect.left < -1 || rect.right > innerWidth + 1 }
  }, { dialog, field, copy, download, slot })
}

async function openFromMenu(page, surface, id, value) {
  const row = (surface === 'newtab' ? '.bookmark-tile' : '.popup-main-row') + '[data-bookmark-id="' + id + '"]'
  await page.waitForSelector(row)
  await page.click(row, { button: 'right' })
  const command = surface === 'newtab' ? '[role="menuitem"][aria-label^="手机扫码打开"]' : '[data-bookmark-context-action="qr-code"]'
  await page.waitForSelector(command)
  await page.click(command)
  await waitField(page, value)
}

async function verifySurface(page, route, surface, width, ids, screenshots) {
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: surface === 'popup' ? 600 : 900, deviceScaleFactor: 1, mobile: false })
  await page.goto(route)
  if (surface === 'sidepanel') await page.waitForFunction(width => document.getElementById('popup-root')?.clientWidth === width, width)
  for (const [index, value] of [linkA, tooLong].entries()) {
    await openFromMenu(page, surface, ids[index], value)
    if (index === 0) await page.waitForSelector(dialog + ' svg[role="img"]')
    else await page.waitForFunction(dialog => document.querySelector(dialog + ' .curator-dialog-body [role="alert"]')?.textContent.includes('超出二维码最大容量'), dialog)
    const baseline = await geometry(page)
    assert.equal(baseline.overflow, false, surface + ' at ' + width)
    assert.equal(Boolean(baseline.boxes[4]), index === 0)
    if (index === 0) {
      await holdCopy(page)
      await page.keyboard.press('Escape')
      await page.waitForSelector(dialog, { state: 'detached' })
      await openFromMenu(page, surface, ids[0], value)
      await checkStale(page, true)
    }
    await setClipboard(page, 'allow')
    await page.press(copy, 'Enter')
    await waitMessage(page, '已复制链接')
    assert.equal(await page.evaluate(() => window.qaQr.writes.at(-1)), value)
    assert.deepEqual(await geometry(page), baseline)
    await setClipboard(page, 'deny', true)
    const previous = await page.evaluate(() => window.qaQr.fallback.length)
    await page.press(copy, 'Enter')
    await page.waitForFunction(previous => window.qaQr.fallback.length === previous + 1, previous)
    await waitMessage(page, '已复制链接')
    assert.deepEqual(await page.evaluate(() => window.qaQr.fallback.at(-1)), { selected: value, inDialog: true })
    await setClipboard(page, 'deny')
    await page.press(copy, 'Enter')
    await page.waitForSelector(manual)
    assert.deepEqual(await geometry(page), baseline)
    if (screenshots && index === 0) await page.screenshot({ path: path.join(screenshots, surface + '-' + width + '-denied.png') })
    await selectByKeyboard(page, value)
    assert.deepEqual(await geometry(page), baseline)
    await verifyReselection(page, value, baseline, screenshots && surface === 'sidepanel' && index === 0
      ? path.join(screenshots, 'sidepanel-320-partial.png') : null)
    if (screenshots && index === 1) await page.screenshot({ path: path.join(screenshots, surface + '-' + width + '-selected.png') })
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { state: 'detached' })
  }
  assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
}

async function holdCopy(page) {
  await setClipboard(page, 'hold')
  await page.press(copy, 'Enter')
  await page.waitForFunction(() => window.qaQr.held.length === 1)
}

const receiptState = page => page.evaluate(({ field, copy, slot }) => {
  const address = document.querySelector(field)
  return { feedback: document.querySelector(slot).textContent, copy: document.querySelector(copy).textContent,
    focused: document.activeElement === address, range: [address.selectionStart, address.selectionEnd],
    focuses: window.qaQr.focusCount, fallbacks: window.qaQr.fallback.length }
}, { field, copy, slot })

async function checkStale(page, success) {
  await page.focus(field)
  const before = await receiptState(page)
  assert.equal(before.focused, true)
  await page.evaluate(async success => {
    window.qaQr.held.shift()(success)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }, success)
  assert.deepEqual(await receiptState(page), before, 'stale reply changed current feedback, selection, focus or fallback')
}

async function verifyRaces(page, url) {
  await page.goto(url)
  await page.waitForFunction(() => typeof window.qaTarget === 'function')
  const target = value => page.evaluate(value => { window.qaTarget(value) }, value)
  for (const change of ['replace', 'reopen', 'newer-copy']) {
    for (const success of [false, true]) {
      await target(null)
      await target(linkA)
      await waitField(page, linkA)
      await holdCopy(page)
      if (change === 'newer-copy') {
        await setClipboard(page, 'deny')
        await page.press(copy, 'Enter')
        await selectByKeyboard(page, linkA)
      } else {
        if (change === 'reopen') await target(null)
        const next = change === 'replace' ? linkB : linkA
        await target(next)
        await waitField(page, next)
        await waitMessage(page, '')
      }
      await checkStale(page, success)
    }
  }
  await target(linkA)
  await page.evaluate(() => { window.qaQr.armTimer = true })
  await setClipboard(page, 'allow')
  await page.press(copy, 'Enter')
  await waitMessage(page, '已复制链接')
  await page.waitForFunction(() => window.qaQr.timers.length === 1)
  await target(linkB)
  await setClipboard(page, 'deny')
  await page.press(copy, 'Enter')
  await selectByKeyboard(page, linkB)
  const before = await receiptState(page)
  await page.evaluate(async () => {
    window.qaQr.timers.shift()()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.deepEqual(await receiptState(page), before, 'old timer cleared the current hint or selection')
  await holdCopy(page)
  await page.evaluate(() => { window.qaQr.armTimer = true })
  await page.click(download)
  await waitMessage(page, '已下载 SVG')
  assert.match(await page.evaluate(() => window.qaQr.download), /-qr\.svg$/)
  await checkStale(page, true)
  await page.evaluate(() => { window.qaQr.timers.shift()() })
  await waitMessage(page, '')
  assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
}

export async function checkQrClipboard(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  try {
    const page = await task.newPage()
    const base = 'chrome-extension://' + id
    await page.goto(base + '/qa-seed.html')
    const ids = await page.evaluate(async urls => {
      const root = (await chrome.bookmarks.getTree())[0].children[0]
      if (root.title !== 'QA Bookmarks Bar' || chrome.runtime.getManifest().name !== 'Curator QA Bookmark QR') throw new Error('QA isolation missing')
      await chrome.storage.local.set({ curatorBookmarkOnboardingState: { completed: true },
        curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
        curatorBookmarkNewTabFolderSettings: { browseMode: 'expanded', sourceIds: [root.id] } })
      const ids = []
      for (const [index, url] of urls.entries()) ids.push((await chrome.bookmarks.create({ parentId: root.id, title: index ? '超出容量的资料' : '阅读笔记', url })).id)
      return ids
    }, [linkA, tooLong])
    const runs = [['popup', 800], ['sidepanel', 320], ['newtab', 390], ['newtab', 768], ['newtab', 1440]]
    for (const [surface, width] of runs) {
      console.log('QR surface:', surface, width)
      await verifySurface(page, base + '/src/' + surface + '/' + surface + '.html', surface, width, ids, config.screenshots)
    }
    await verifyRaces(page, base + '/qa-targets.html')
    return { runs, longAndOverCapacity: true, nativeAndFallback: true, keyboardSelectedFullUrl: true,
      reselectedAfter: ['collapse', 'partial', 'blur'], isolatedRepliesAndTimers: true }
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'qr-clipboard-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Bookmark QR', root, entries: ['popup', 'sidepanel', 'newtab'] })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + mockClipboard.toString() + ')();\n')
  await writeFile(path.join(extension, 'qa-seed.html'), '<!doctype html><meta charset="utf-8"><script src="/qa-bookmarks.js"></script><title>QR QA seed</title>')
  const popupHtml = await readFile(path.join(extension, 'src/popup/popup.html'), 'utf8')
  const styles = popupHtml.match(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)
  assert.ok(styles?.length, 'built dialog styles required')
  await writeFile(path.join(extension, 'qa-targets.html'), '<!doctype html><meta charset="utf-8">' + styles.join('') + '<script src="/qa-page.js"></script><div id="root"></div><script type="module" src="/qa-targets.js"></script>')
  await build({ stdin: { contents: [
    "import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';",
    "import {BookmarkQrDialog} from './src/ui/components/BookmarkQrDialog';",
    "const root=createRoot(document.getElementById('root'));",
    "window.qaTarget=url=>flushSync(()=>root.render(<BookmarkQrDialog open={url!==null} title='QA' url={url??''} onOpenChange={open=>{if(!open)window.qaTarget(null)}}/>));",
    'window.qaTarget(null);'
  ].join('\n'), resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, jsx: 'automatic', format: 'esm', platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' }, outfile: path.join(extension, 'qa-targets.js') })
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r6-5-views') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Bookmark QR', scenarioFile: process.argv[1],
    exportName: 'checkQrClipboard', config: { extension, screenshots } })
}
