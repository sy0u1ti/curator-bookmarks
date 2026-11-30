import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { getEgoExecutable } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const execute = promisify(execFile)
const panel = '#settings-bulk-link-import'
const paste = '#bulk-link-paste-input'
const submit = '#bulk-link-import-submit'
const original = 'https://docs.example.com/start?id=7&utm_source=feed'
const variant = original.replace('feed', 'mail')
const business = original.replace('id=7', 'id=8')
const chapter = original + '#chapter'
const draft = [original, variant, business, chapter].join('\n')
const cleaned = ['https://docs.example.com/start?id=7', 'https://docs.example.com/start?id=8', 'https://docs.example.com/start?id=7#chapter']

async function library(page) {
  return page.evaluate(async () => {
    const pending = [...await chrome.bookmarks.getTree()], rows = []
    while (pending.length) {
      const node = pending.pop()
      if (node.url) rows.push({ id: node.id, url: node.url, title: node.title })
      if (node.children) pending.push(...node.children)
    }
    return rows
  })
}

async function expectPreview(page, urls, checked, counts) {
  const selected = checked.filter(Boolean).length
  await page.waitForFunction(({ urls, selected, counts }) => {
    const card = document.querySelector('#settings-bulk-link-import')
    const text = card?.innerText || ''
    return card?.querySelectorAll('li [role="checkbox"]').length === urls.length &&
      card.querySelector('#bulk-link-import-submit')?.innerText.includes('导入 ' + selected + ' 条链接') &&
      ['文本去重 ', '已存在 ', '新链接 '].every((label, index) => text.includes(label + counts[index]))
  }, { urls, selected, counts })
  const rows = await page.evaluate(selector => [...document.querySelectorAll(selector + ' li')].map(row => ({
    url: row.querySelector('span.truncate[title]')?.title,
    checked: row.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true'
  })), panel)
  assert.deepEqual(rows, urls.map((url, index) => ({ url, checked: checked[index] })))
  assert.equal(await page.evaluate(selector => document.querySelector(selector).value, paste), draft)
}

async function dedupeCase(page, seed, base, rawMode, screenshots) {
  const baseline = await library(seed)
  assert.ok(!baseline.some(node => [original, variant, business, chapter, ...cleaned].includes(node.url)))
  const stored = await seed.evaluate(url => chrome.bookmarks.create({ parentId: '1', title: 'R9 original', url }), original)
  const before = await library(seed)
  assert.ok(before.some(node => node.id === stored.id && node.url === original))
  await page.goto(base + '/src/options/options.html?fixture=' + (rawMode ? 'raw' : 'default') + '#backup:bulk-links')
  await page.waitForSelector(paste)
  await page.fill(paste, draft)
  await expectPreview(page, cleaned, [false, true, true], [1, 1, 2])
  if (rawMode) {
    await page.click('#bulk-link-clean-tracking', { label: 'compare original URL strings' })
    await expectPreview(page, [original, variant, business, chapter], [false, true, true, true], [0, 1, 3])
    await page.click('#bulk-link-skip-existing', { label: 'allow an existing link' })
    await expectPreview(page, [original, variant, business, chapter], [true, true, true, true], [0, 1, 3])
    await page.click(panel + ' button:text-is("取消全选")', { label: 'clear the preview selection' })
    await page.click(panel + ' li:has(span[title="' + original + '"]) [role="checkbox"]', { label: 'select only original link' })
    await expectPreview(page, [original, variant, business, chapter], [true, false, false, false], [0, 1, 3])
  }
  if (screenshots) {
    await page.evaluate(selector => document.querySelector(selector + ' ul').scrollIntoView({ block: 'center' }), panel)
    await page.screenshot({ path: path.join(screenshots, rawMode ? 'raw-selection.png' : 'default-preview.png') })
  }
  const expected = rawMode ? [original] : cleaned.slice(1)
  await page.click(submit, { label: 'submit selected bookmark links' })
  await page.waitForFunction(count => document.querySelector('#bulk-link-import-status')?.textContent.includes('已导入 ' + count + ' 条链接'), expected.length)
  const after = await library(seed)
  const added = after.filter(node => !before.some(previous => previous.id === node.id))
  assert.deepEqual(added.map(node => node.url).sort(), [...expected].sort())
  assert.equal(new Set(added.map(node => node.id)).size, expected.length)
  assert.deepEqual(after.filter(node => before.some(previous => previous.id === node.id)), before)
  for (const node of [...added, stored]) await seed.evaluate(id => chrome.bookmarks.remove(id), node.id)
  assert.deepEqual(await library(seed), baseline)
  return { mode: rawMode ? 'raw, allow duplicate' : 'clean, skip existing', original: stored.id, added }
}

function installReadProbe() {
  const qa = window.qaBulkRead = { arm: true, held: 0, fail: null, release: null, backupReads: 0, backupWrites: 0, creates: 0 }
  const tree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
  chrome.bookmarks.getTree = (...args) => {
    if (!qa.arm) return tree(...args)
    qa.arm = false
    qa.held++
    return new Promise((resolve, reject) => {
      qa.fail = message => { qa.fail = qa.release = null; reject(new Error(message)) }
      qa.release = () => {
        qa.fail = qa.release = null
        tree().then(nodes => { if (typeof args[0] === 'function') args[0](nodes); resolve(nodes) }, reject)
      }
    })
  }
  const get = chrome.storage.local.get.bind(chrome.storage.local)
  chrome.storage.local.get = (keys, ...args) => {
    if (Array.isArray(keys) && ['curatorBookmarkPopupPreferences', 'curatorBookmarkAiRejectedSuggestions', 'curatorBookmarkAiNamingSettings'].every(key => keys.includes(key))) qa.backupReads++
    return get(keys, ...args)
  }
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value, ...args) {
    if (this.name === 'autoBackups' && value.kind === 'external-import') qa.backupWrites++
    return put.call(this, value, ...args)
  }
  const create = chrome.bookmarks.create.bind(chrome.bookmarks)
  chrome.bookmarks.create = (...args) => { qa.creates++; return create(...args) }
}

const readCounters = page => page.evaluate(() => {
  const { backupReads, backupWrites, creates } = window.qaBulkRead
  return [backupReads, backupWrites, creates]
})

async function checkPositions(page, expected) {
  const actual = await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const card = document.querySelector('#settings-bulk-link-import').getBoundingClientRect()
    return ['#bulk-link-paste-input', '#bulk-link-import-submit', '#bulk-link-batch-tags'].flatMap(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      return [rect.left - card.left, rect.top - card.top, rect.width, rect.height]
    })
  })
  if (expected) actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) <= 1.1, 'Control layout shifted: ' + JSON.stringify({ actual, expected })))
  return actual
}

async function checkBlocked(page) {
  const where = await page.evaluate(selector => {
    const button = document.querySelector(selector)
    button.scrollIntoView({ block: 'center', behavior: 'instant' })
    const rect = button.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    return { x, y, hit: button.parentElement.contains(document.elementFromPoint(x, y)), disabled: button.disabled || button.getAttribute('aria-disabled') === 'true' }
  }, submit)
  assert.equal(where.hit, true, 'The disabled action must be visible to the pointer')
  assert.equal(where.disabled, true)
  await page.mouse.click(where.x, where.y, { label: 'try the blocked import' })
  const focusable = await page.evaluate(selector => {
    document.activeElement?.blur()
    const button = document.querySelector(selector)
    button.focus()
    return document.activeElement === button
  }, submit)
  await page.keyboard.press('Enter')
  if (focusable) await page.keyboard.press('Space')
  assert.deepEqual(await readCounters(page), [0, 0, 0])
  assert.equal(await page.evaluate(() => {
    const text = document.querySelector('#settings-bulk-link-import').innerText
    return text.includes('识别 2 条') && text.includes('新链接 —') && text.includes('已存在 —') &&
      !text.includes('已存在 0') && !text.includes('新链接 2') && !document.querySelector('#bulk-link-target-folder-control').innerText.includes('书签栏')
  }), true, 'An unread catalog must not claim zero matches or a default folder')
}

async function readFailureCase(page, seed, base, width, screenshots) {
  const known = 'https://qa.invalid/bulk/' + width + '/known', fresh = known.replace('/known', '/fresh')
  const input = '[A](' + known + ')\n[B](' + fresh + ')', customTitle = '保留的标题 ' + width, tags = '本轮, 待读'
  const bTitle = panel + ' input[aria-label="编辑标题 B"]', bBox = panel + ' li:has(span[title="' + fresh + '"]) [role="checkbox"]'
  const keepSelected = width !== 768
  const old = await seed.evaluate(url => chrome.bookmarks.create({ parentId: '1', title: 'R9 A', url }), known)
  const before = await library(seed)
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 })
  await page.goto(base + '/src/options/options.html?read=' + width + '#backup')
  const expand = panel + ' button[aria-expanded="false"]'
  await page.waitForSelector(expand)
  await page.evaluate(installReadProbe)
  await page.click(expand, { label: 'open the link importer' })
  await page.waitForFunction(() => typeof window.qaBulkRead?.fail === 'function')
  for (const [selector, value] of [[paste, input], [bTitle, customTitle], ['#bulk-link-batch-tags', tags]]) {
    await page.waitForFunction(selector => !!document.querySelector(selector), selector)
    await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center', behavior: 'instant' }), selector)
    await page.fill(selector, value)
  }
  if (!keepSelected) await page.click(bBox, { label: 'preserve a deliberate deselection' })
  const geometry = await checkPositions(page)
  async function render(stage) {
    const visible = await page.evaluate(async () => {
      const input = document.querySelector('#bulk-link-paste-input'), button = document.querySelector('#bulk-link-import-submit')
      input.scrollIntoView({ block: 'center', behavior: 'instant' })
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return [input, button].every(element => {
        const rect = element.getBoundingClientRect(), hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        return element.contains(hit) || (element === button && button.disabled && button.parentElement.contains(hit))
      })
    })
    assert.ok(visible, 'Input and main action must be unobstructed: ' + stage)
    if (screenshots) {
      const frame = await page.cdp('Page.captureScreenshot', {format: 'png', fromSurface: true, captureBeyondViewport: false})
      await writeFile(path.join(screenshots, width + '-' + stage + '.png'), Buffer.from(frame.data, 'base64'))
    }
  }
  await checkBlocked(page)
  await render('pending')
  const longError = 'QA_READ_FAILURE: ' + '书签目录暂时不可读；'.repeat(50) + '错误详情末尾'
  await page.evaluate(message => window.qaBulkRead.fail(message), longError)
  const retry = '#bulk-link-retry-catalog'
  await page.waitForSelector(retry)
  assert.equal(await page.evaluate(() => {
    const live = document.querySelector('#bulk-link-import-status .curator-status-message-live')
    return live.innerText.includes('书签库未读到，草稿已保留') && live.innerText.endsWith('错误详情末尾') && live.scrollHeight > live.clientHeight && live.tabIndex === 0
  }), true, 'Long failure must remain readable in its status slot')
  await checkBlocked(page)
  await checkPositions(page, geometry)
  await render('error')
  await page.evaluate(() => { window.qaBulkRead.arm = true })
  await page.focus(paste)
  for (let step = 0; step < 16 && !await page.evaluate(selector => document.activeElement?.matches(selector), retry); step++) await page.keyboard.press('Shift+Tab')
  assert.equal(await page.evaluate(selector => document.activeElement?.matches(selector), retry), true, 'Retry must be reachable by Tab')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.qaBulkRead.held === 2 && typeof window.qaBulkRead.release === 'function')
  await checkBlocked(page)
  await checkPositions(page, geometry)
  await render('retry')
  await page.evaluate(() => window.qaBulkRead.release())
  await page.waitForFunction(() => document.querySelector('#settings-bulk-link-import')?.innerText.includes('已存在 1'))
  const state = await page.evaluate(({ bTitle, bBox, known }) => {
    const card = document.querySelector('#settings-bulk-link-import'), a = [...card.querySelectorAll('li')].find(row => row.querySelector('span.truncate')?.title === known)
    return { draft: card.querySelector('textarea').value, title: card.querySelector(bTitle).value, tags: card.querySelector('#bulk-link-batch-tags').value,
      a: a?.querySelector('[role="checkbox"]').getAttribute('aria-checked'), skipped: a?.innerText.includes('已存在'), b: document.querySelector(bBox).getAttribute('aria-checked') }
  }, { bTitle, bBox, known })
  assert.deepEqual(state, { draft: input, title: customTitle, tags, a: 'false', skipped: true, b: String(keepSelected) })
  assert.deepEqual(await readCounters(page), [0, 0, 0])
  assert.deepEqual(await library(seed), before)
  await checkPositions(page, geometry)
  await render('ready')
  if (!keepSelected) await page.click(bBox, { label: 'select the recovered draft' })
  await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center', behavior: 'instant' }), submit)
  await page.click(submit, { label: 'import the recovered draft' })
  await page.waitForFunction(() => document.querySelector('#bulk-link-import-status')?.innerText.includes('已导入 1 条链接'))
  const after = await library(seed), added = after.filter(node => !before.some(previous => previous.id === node.id))
  assert.equal(added.length, 1)
  assert.deepEqual([added[0].title, added[0].url], [customTitle, fresh])
  assert.deepEqual(after.filter(node => node.id !== added[0].id), before)
  assert.deepEqual(await readCounters(page), [1, 1, 1])
  const savedTags = await seed.evaluate(async id => {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open('curatorData'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
    try {
      return await new Promise((resolve, reject) => { const request = db.transaction('bookmarkTags').objectStore('bookmarkTags').get(id); request.onsuccess = () => resolve(request.result?.manualTags); request.onerror = () => reject(request.error) })
    } finally { db.close() }
  }, added[0].id)
  assert.deepEqual(savedTags, ['本轮', '待读'])
  await checkPositions(page, geometry)
  await render('success')
  for (const id of [old.id, added[0].id]) await seed.evaluate(key => chrome.bookmarks.remove(key), id)
  return { width, firstReadRejected: true, selectedOnRetry: keepSelected, blocked: [0, 0, 0], manual: [1, 1, 1], created: added[0].id, tags: savedTags }
}

async function emptyLibraryCase(page, seed, base) {
  assert.deepEqual(await library(seed), [], 'This case requires a genuinely empty native URL library')
  await page.goto(base + '/src/options/options.html?read=empty#backup:bulk-links')
  await page.waitForSelector(paste)
  const url = 'https://qa.invalid/empty-library'
  await page.fill(paste, url)
  await page.waitForFunction(() => document.querySelector('#settings-bulk-link-import')?.innerText.includes('已存在 0') && !document.querySelector('#bulk-link-import-submit').disabled)
  await page.click(submit, { label: 'import into the empty library' })
  await page.waitForFunction(() => document.querySelector('#bulk-link-import-status')?.innerText.includes('已导入 1 条链接'))
  const nodes = await library(seed)
  assert.deepEqual(nodes.map(node => node.url), [url])
  const parent = await seed.evaluate(async id => { const [node] = await chrome.bookmarks.get(id); return (await chrome.bookmarks.get(node.parentId))[0] }, nodes[0].id)
  assert.ok(parent.id && !parent.url)
  console.log('R9-2 empty native library:', { id: nodes[0].id, folder: parent.id })
}

export async function checkBulkImport(config) {
  const task = await taskSpace('Curator QA native bulk link import')
  await writeFile(path.join(config.root, 'space.json'), JSON.stringify(task.spaceId))
  const management = task.page('p1')
  await management.goto('chrome://version/')
  const actualProfile = await management.evaluate(() => document.querySelector('#profile_path')?.textContent.trim())
  assert.equal(path.dirname(await realpath(actualProfile)), await realpath(config.profile), 'Refusing to use bookmarks outside the disposable Ego profile')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  try {
    const base = 'chrome-extension://' + id
    const seed = await task.newPage(), page = await task.newPage()
    await seed.goto(base + '/src/options/options.html#general')
    await seed.evaluate(() => chrome.storage.local.set({ curatorAutoCleanUrlOnCreate: false }))
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    const cases = []
    for (const rawMode of [false, true]) cases.push(await dedupeCase(page, seed, base, rawMode, config.screenshots))
    console.log('R9-1 native bookmark receipts:', JSON.stringify(cases))
    for (const width of [1440, 768, 390]) {
      try { console.log('R9-2:', JSON.stringify(await readFailureCase(page, seed, base, width, config.screenshots))) }
      catch (error) {
        const detail = await page.evaluate(() => ({ status: document.querySelector('#bulk-link-import-status')?.innerText?.slice(0,95),
          focus: document.activeElement?.outerHTML.slice(0,130), held: window.qaBulkRead?.held, draft: document.querySelector('#bulk-link-paste-input')?.value }))
        throw new Error(width + 'px: ' + error.message + '; ' + JSON.stringify(detail), { cause: error })
      }
    }
    await emptyLibraryCase(page, seed, base)
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const browserPath = process.env.EGO_LITE_EXECUTABLE || (process.platform === 'win32'
    ? path.join(process.env.ProgramFiles, 'Citro Labs/ego lite/Application/ego.exe') : '')
  if (!browserPath) throw new Error('Set EGO_LITE_EXECUTABLE to the installed Ego Lite browser executable')
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'bulk-link-native-'))
  const profile = path.join(root, 'profile'), service = 'curator-qa-' + randomUUID()
  const screenshots = process.argv.includes('--screenshots') ? await mkdtemp(path.join(parent, 'bulk-link-shots-')) : null
  const env = { ...process.env, TEMP: root, TMP: root, TMPDIR: root }
  const browser = spawn(browserPath, ['--headless=new', '--user-data-dir=' + profile, '--ego-server-name=' + service,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--enable-unsafe-extension-debugging', 'about:blank'], { env, windowsHide: true, stdio: 'ignore' })
  const closed = new Promise((resolve, reject) => { browser.once('exit', resolve); browser.once('error', reject) })
  async function ego(script) {
    const { stdout, stderr } = await execute(getEgoExecutable(), ['--ego-server-name=' + service, 'nodejs', '-e', script], { env, windowsHide: true, timeout: 120000, maxBuffer: 2 * 1024 * 1024 })
    if (stdout) process.stdout.write(stdout)
    if (stderr) process.stderr.write(stderr)
  }
  try {
    await new Promise((resolve, reject) => { browser.once('spawn', resolve); browser.once('error', reject) })
    const config = { root, profile, extension: path.resolve('dist'), screenshots }
    await writeFile(path.join(root, 'scenario.mjs'), 'import { checkBulkImport } from ' + JSON.stringify(import.meta.url) + ';\nawait checkBulkImport(' + JSON.stringify(config) + ');\n')
    await ego('await import(' + JSON.stringify(pathToFileURL(path.join(root, 'scenario.mjs')).href) + ')')
    if (screenshots) console.log('Rendered screenshots:', screenshots)
  } finally {
    try {
      let space
      try { space = JSON.parse(await readFile(path.join(root, 'space.json'), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (space) await ego('const task=await taskSpace(' + space + ');console.log(await task.finish({keep:[]}))')
    } finally {
      if (browser.exitCode === null) browser.kill()
      await closed
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  }
}
