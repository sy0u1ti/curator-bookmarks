import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FIXTURE_HOST, readLibrary } from './archive-single-page-browser-harness.mjs'

export const COPY = JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'archive-single-copy.fixture.json'), 'utf8'))
export const ORIGIN = `http://${FIXTURE_HOST}`

export const fill = (template, values) => Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, value), template)
const pattern = (template) => new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '.+')}$`)

/** Each setup runs in the archive page before its own scripts; it wraps native APIs and leaves their events alone. */
export async function openArchive({ session }, sourceUrl, { setups = [], downloadsApi = false, holdSource = false } = {}) {
  const page = await session.context.newPage()
  await page.addInitScript(({ downloadsApi, holdSource }) => {
    const probe = { requests: [], deny: false, created: [], revoked: [] }
    window.__archive = probe
    const request = chrome.permissions.request.bind(chrome.permissions)
    chrome.permissions.request = (query, callback) => {
      probe.requests.push(structuredClone(query))
      if (probe.deny) callback(false)
      else request(query, callback)
    }
    const contains = chrome.permissions.contains.bind(chrome.permissions)
    chrome.permissions.contains = (query, callback) => probe.deny ? callback(false) : contains(query, callback)
    const create = URL.createObjectURL.bind(URL)
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (blob) => { const url = create(blob); probe.created.push(url); return url }
    URL.revokeObjectURL = (url) => { probe.revoked.push(url); revoke(url) }
    if (!downloadsApi) Object.defineProperty(chrome, 'downloads', { value: undefined })
    if (holdSource) chrome.tabs.get = () => {}
  }, { downloadsApi, holdSource })
  await page.goto(`${session.extensionBaseUrl}/src/archive/archive.html`)
  const tabId = await page.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, sourceUrl)
  assert.ok(Number.isInteger(tabId), `source tab not found for ${sourceUrl}`)
  for (const [setup, value] of setups) await page.addInitScript(setup, value)
  await page.goto(`${session.extensionBaseUrl}/src/archive/archive.html?tabId=${tabId}`)
  if (!holdSource) await page.getByText(sourceUrl, { exact: true }).waitFor()
  return page
}

export const save = (page) => page.getByRole('button', { name: /^(保存离线文件|重新保存网页)$/ })
export const format = (page, name) => page.getByRole('group', { name: '选择单页存档格式' }).getByRole('button', { name })
export const status = (page, template) => page.locator('.archive-status .archive-status-copy').filter({ hasText: pattern(template) }).waitFor()
export const syncOption = (page) => page.getByText('保存时同步加入书签并生成本地可检索快照', { exact: true })
export const libraryStatus = (page, text) => page.locator('.archive-library-status').filter({ hasText: text }).waitFor()
export const probe = (page) => page.evaluate(() => window.__archive)
const syncStatus = (page, template) => page.locator('.archive-sync-status .archive-status-copy').filter({ hasText: pattern(template) }).waitFor()
const reload = (page) => page.getByRole('button', { name: '重新读取来源', exact: true })
const again = (page) => page.getByRole('button', { name: '再次下载', exact: true })
export const permissionNote = (page, name, text) => page
  .locator(`[data-permission-description="${name}"] .curator-status-message-content`)
  .filter({ hasText: text }).waitFor()

export async function saveFile(page, directory) {
  const pending = page.waitForEvent('download')
  await save(page).click()
  const download = await pending
  const file = path.join(directory, download.suggestedFilename())
  await download.saveAs(file)
  return file
}

async function openSource({ session, fixture }, name, pathname = '/article') {
  const url = `${fixture.origin}${pathname}?case=${name}`
  const page = await session.context.newPage()
  await page.goto(url)
  return { page, url }
}

export async function checkPermissionRequests(audit) {
  const { page: source, url } = await openSource(audit, 'requests')
  const page = await openArchive(audit, url)
  for (const sync of [false, true]) {
    if (sync) await syncOption(page).click()
    for (const [name, extension] of [[/MHTML 完整包/, 'mhtml'], [/独立单页 HTML/, 'html'], [/干净 Markdown/, 'md']]) {
      await format(page, name).click()
      await page.locator('.archive-status-copy').filter({ hasText: '该操作不使用 AI' }).waitFor()
      const pending = page.waitForEvent('download')
      await save(page).click()
      assert.ok((await pending).suggestedFilename().endsWith(`.${extension}`))
      await status(page, COPY.T09A_DOWNLOAD_STARTED)
      if (sync) await libraryStatus(page, '已有本地快照')
      await save(page).and(page.locator(':enabled')).waitFor()
      assert.doesNotMatch(await page.locator('.archive-status').textContent(), /下载已完成/, 'without the downloads API a finish is never claimed')
    }
  }
  const site = { origins: [`${ORIGIN}/*`] }
  const { requests } = await probe(page)
  assert.deepEqual(requests.slice(0, 3), [{ permissions: ['pageCapture'] }, site, site])
  assert.deepEqual(requests.slice(4), [site, site])
  assert.deepEqual(requests[3], { permissions: ['pageCapture'], origins: [`${audit.fixture.origin}/*`] })
  await page.close()
  await source.close()
}

export async function checkDeniedAndBrokenPermissions(audit) {
  const { page: source, url } = await openSource(audit, 'denied')
  const page = await openArchive(audit, url, {
    setups: [[() => {
      window.__permission = 'deny'
      window.__touched = []
      const answerWithError = (callback, value) => {
        Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, get: () => ({ message: 'Extension context invalidated' }) })
        try { callback(value) } finally { delete chrome.runtime.lastError }
      }
      const record = chrome.permissions.request
      chrome.permissions.request = (query, callback) => {
        if (window.__permission === 'throw') throw new Error('Permissions backend crashed')
        if (window.__permission === 'lastError') { answerWithError(callback, false); return }
        window.__archive.deny = true
        record(query, callback)
      }
      chrome.permissions.contains = (query, callback) => {
        if (window.__permission === 'contains-error') answerWithError(callback, false)
        else callback(window.__permission === 'site-only-denied' && Boolean(query.permissions?.includes('pageCapture')))
      }
      chrome.pageCapture.saveAsMHTML = () => { window.__touched.push('mhtml') }
      chrome.scripting.executeScript = () => { window.__touched.push('script') }
    }]]
  })
  let downloads = 0
  page.on('download', () => { downloads += 1 })
  const before = await readLibrary(page)
  await syncOption(page).click()
  const cases = [
    ['deny', /MHTML 完整包/, COPY.T09A_PERM_DENIED_MHTML, true],
    ['site-only-denied', /MHTML 完整包/, fill(COPY.T09A_PERM_DENIED_SITE, { origin: ORIGIN }), true],
    ['deny', /独立单页 HTML/, fill(COPY.T09A_PERM_DENIED_SITE, { origin: ORIGIN }), true],
    ['deny', /干净 Markdown/, fill(COPY.T09A_PERM_DENIED_SITE, { origin: ORIGIN }), true],
    ['throw', /独立单页 HTML/, COPY.T09A_PERM_API_ERROR, false],
    ['lastError', /干净 Markdown/, COPY.T09A_PERM_API_ERROR, false],
    ['contains-error', /MHTML 完整包/, COPY.T09A_PERM_API_ERROR, false]
  ]
  for (const [mode, name, message, guided] of cases) {
    await page.evaluate((value) => { window.__permission = value }, mode)
    await format(page, name).click()
    await save(page).click()
    await status(page, message)
    assert.equal(await page.getByRole('alert').filter({ hasText: message }).count(), 1)
    await page.getByText(COPY.T09A_PERM_DENIED_SWITCH_GUIDE, { exact: true }).waitFor({ state: guided ? 'visible' : 'hidden' })
    assert.equal(await again(page).isDisabled(), true)
    assert.equal(await save(page).isEnabled(), true)
    if (mode === 'site-only-denied') await reload(page).click()
  }
  assert.equal(downloads, 0)
  assert.deepEqual(await page.evaluate(() => window.__touched), [])
  assert.deepEqual(await readLibrary(page), before)
  await page.close()
  await source.close()
}

const trackDownloads = (slowUrl) => {
  const native = chrome.downloads
  const world = { plan: 'normal', ids: [] }
  window.__downloads = world
  Object.defineProperty(chrome, 'downloads', {
    value: {
      onChanged: native.onChanged,
      download: (options, callback) => native.download(
        world.plan === 'normal' ? options : { ...options, url: slowUrl },
        (id) => { world.ids.push(id); callback(id) }
      ),
      get search() {
        if (world.plan === 'no-search') throw new Error('Permission revoked')
        return native.search.bind(native)
      }
    }
  })
  world.cancel = () => native.cancel(world.ids.at(-1))
  world.find = async () => (await native.search({ id: world.ids.at(-1) }))[0]
}

/** The browser itself finishes, cancels, breaks and loses track of these downloads. */
export async function checkNativeDownloadStates(audit) {
  const { page: source, url } = await openSource(audit, 'states')
  const page = await openArchive(audit, url, { downloadsApi: true, setups: [[trackDownloads, `${audit.fixture.origin}/slow`]] })
  const plan = (value) => page.evaluate((name) => { window.__downloads.plan = name }, value)
  const files = {}
  for (const [name, extension] of [[/独立单页 HTML/, '.html'], [/MHTML 完整包/, '.mhtml']]) {
    await format(page, name).click()
    await save(page).click()
    await status(page, COPY.T09A_DOWNLOAD_COMPLETED)
    assert.match(await page.locator('.archive-status-copy').first().textContent(), new RegExp(`\\${extension}（`))
    const item = await page.evaluate(() => window.__downloads.find())
    assert.equal(item.state, 'complete')
    assert.ok(path.resolve(item.filename).startsWith(path.join(audit.session.runDir, 'downloads') + path.sep), item.filename)
    files[extension] = await readFile(item.filename, 'utf8')
  }
  assert.match(files['.html'], /静态正文，用于核对离线文件。/)
  assert.match(files['.mhtml'], /Content-Type: multipart\/related/i)

  await plan('slow')
  await again(page).click()
  await status(page, COPY.T09A_DOWNLOAD_STARTED)
  await page.evaluate(() => window.__downloads.cancel())
  await status(page, COPY.T09A_DOWNLOAD_CANCELLED)

  await again(page).click()
  await status(page, COPY.T09A_DOWNLOAD_STARTED)
  await audit.fixture.breakSlow()
  await status(page, COPY.T09A_DOWNLOAD_FAILED.replace('{reason}', COPY.T09A_DOWNLOAD_REASON_NETWORK_FAILED))
  assert.equal(await page.getByRole('alert').filter({ hasText: '下载失败' }).count(), 1)

  await plan('no-search')
  await again(page).click()
  await status(page, COPY.T09A_DOWNLOAD_TRACKING_ERROR)
  assert.ok(await save(page).isEnabled())
  audit.fixture.finishSlow()
  await status(page, COPY.T09A_DOWNLOAD_COMPLETED)
  const urls = await probe(page)
  assert.equal(urls.created.length, 5)
  assert.deepEqual(urls.revoked, urls.created)
  await page.close()
  await source.close()
}

export async function checkSyncFailures(audit) {
  const { page: source, url } = await openSource(audit, 'sync')
  const page = await openArchive(audit, url, {
    downloadsApi: true,
    setups: [[trackDownloads, `${audit.fixture.origin}/slow`], [() => {
      window.__break = 'bookmark'
      const send = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = (message, ...rest) => {
        if (message?.type === 'inbox:capture' && window.__break === 'bookmark') { rest.at(-1)({ ok: false, error: 'Raw inbox failure' }); return undefined }
        return send(message, ...rest)
      }
      const create = chrome.bookmarks.create.bind(chrome.bookmarks)
      chrome.bookmarks.create = (...args) => {
        if (window.__break === 'bookmark') throw new Error('Raw bookmark failure')
        return create(...args)
      }
      const read = window.fetch.bind(window)
      window.fetch = (...args) => window.__break === 'snapshot' ? Promise.reject(new Error('Raw fetch failure')) : read(...args)
      const run = chrome.scripting.executeScript.bind(chrome.scripting)
      chrome.scripting.executeScript = (request) => {
        if (window.__break === 'snapshot' && !request.args[0].includeStandaloneHtml) return Promise.reject(new Error('Raw script failure'))
        return run(request)
      }
    }]]
  })
  const before = await readLibrary(page)
  await page.evaluate(() => { window.__downloads.plan = 'slow' })
  await syncOption(page).click()
  await format(page, /独立单页 HTML/).click()
  await save(page).click()
  await status(page, COPY.T09A_DOWNLOAD_STARTED)
  await syncStatus(page, COPY.T09A_SYNC_FAILED_FILE_UNCONFIRMED)
  await audit.fixture.finishSlow()
  await status(page, COPY.T09A_DOWNLOAD_COMPLETED)
  await syncStatus(page, COPY.T09A_SYNC_FAILED_FILE_CONFIRMED)
  const retry = page.getByRole('button', { name: '重试生成快照', exact: true })
  await retry.click()
  await syncStatus(page, COPY.T09A_SYNC_FAILED_FILE_CONFIRMED)
  assert.deepEqual((await readLibrary(page)).bookmarks, before.bookmarks)

  await format(page, /干净 Markdown/).click()
  await page.locator('.archive-sync-status').filter({ hasText: '保存离线文件后，将同步加入书签' }).waitFor()
  assert.doesNotMatch(await page.locator('.archive-sync-status').textContent(), /失败/)

  await format(page, /独立单页 HTML/).click()
  await page.evaluate(() => { window.__downloads.plan = 'normal'; window.__break = 'snapshot' })
  await save(page).click()
  await status(page, COPY.T09A_DOWNLOAD_COMPLETED)
  await syncStatus(page, COPY.T09A_SYNC_SNAPSHOT_FAILED_BOOKMARK_SAVED)
  const partial = await readLibrary(page)
  const [bookmark] = partial.bookmarks.filter((item) => item.url === url)
  assert.equal(partial.bookmarks.length, before.bookmarks.length + 1)
  assert.deepEqual(partial.snapshots, before.snapshots)
  await page.evaluate(() => { window.__break = '' })
  await retry.click()
  await libraryStatus(page, '已有本地快照')
  const healed = await readLibrary(page)
  assert.deepEqual(healed.bookmarks, partial.bookmarks)
  assert.equal(healed.snapshots.filter((item) => item.bookmarkId === bookmark.id).length, 1)
  assert.doesNotMatch(await page.locator('main').textContent(), /Raw /)
  await page.close()
  await source.close()
}

export async function checkMhtmlGuardsAndLock(audit) {
  const { page: source, url } = await openSource(audit, 'mhtml')
  const page = await openArchive(audit, url, {
    setups: [[(sourceUrl) => {
      const capture = chrome.pageCapture.saveAsMHTML.bind(chrome.pageCapture)
      const file = (top, root) => new Blob([[top, 'Content-Type: multipart/related;', '\tboundary="b"', '', '', '--b', 'Content-Type: text/html', `Content-Location: ${root}`, '', 'x', '--b--', ''].filter((line) => line !== null).join('\r\n')])
      const other = sourceUrl.replace('/article', '/app')
      chrome.pageCapture.saveAsMHTML = (options, callback) => {
        const mode = window.__mhtml
        if (mode === 'missing') callback(file(null, sourceUrl))
        else if (mode === 'other-file') callback(file(`Snapshot-Content-Location: ${other}`, sourceUrl))
        else if (mode === 'other-root') callback(file(`Snapshot-Content-Location: ${sourceUrl}`, other))
        else if (mode === 'throw') throw new Error('Cannot capture tab')
        else window.__release = () => capture(options, callback)
      }
    }, url]]
  })
  let downloads = 0
  page.on('download', () => { downloads += 1 })
  const before = await readLibrary(page)
  await syncOption(page).click()
  for (const [mode, message] of [
    ['missing', COPY.T09A_CAPTURE_FAILED], ['other-file', COPY.T09A_SOURCE_CHANGED_ABORT],
    ['throw', COPY.T09A_CAPTURE_FAILED], ['other-root', COPY.T09A_SOURCE_CHANGED_ABORT]
  ]) {
    await page.evaluate((value) => { window.__mhtml = value }, mode)
    await save(page).click()
    await status(page, message)
  }
  assert.equal(downloads, 0)
  assert.deepEqual(await readLibrary(page), before)

  await syncOption(page).click()
  await page.evaluate(() => { window.__mhtml = 'hold' })
  await save(page).click()
  await page.waitForFunction(() => typeof window.__release === 'function')
  for (const name of [/MHTML 完整包/, /独立单页 HTML/, /干净 Markdown/]) assert.equal(await format(page, name).isDisabled(), true)
  const pending = page.waitForEvent('download')
  await page.evaluate(() => window.__release())
  await pending
  await status(page, COPY.T09A_DOWNLOAD_STARTED)
  assert.equal(await format(page, /独立单页 HTML/).isDisabled(), false)
  await page.close()
  await source.close()
}

/** The real tab really navigates in the middle of a save, at every wait the save has. */
export async function checkSourceMoves(audit) {
  const { page: source, url } = await openSource(audit, 'moves')
  const targets = [url.replace('/article', '/app'), url.replace('/article', '/article/')]
  const archive = await openArchive(audit, url, {
    setups: [[() => {
      const moveAt = async (moment) => {
        if (window.__moment !== moment) return
        window.__moment = ''
        await window.__moveSource()
      }
      const request = chrome.permissions.request
      chrome.permissions.request = (query, callback) => request(query, async (granted) => { await moveAt('permission'); callback(granted) })
      const run = chrome.scripting.executeScript.bind(chrome.scripting)
      chrome.scripting.executeScript = async (options) => {
        await moveAt('before-read')
        const result = await run(options)
        await moveAt('after-read')
        return result
      }
      const capture = chrome.pageCapture.saveAsMHTML.bind(chrome.pageCapture)
      chrome.pageCapture.saveAsMHTML = async (options, callback) => {
        await moveAt('before-read')
        capture(options, async (blob) => { await moveAt('after-read'); callback(blob) })
      }
    }]]
  })
  let target
  await archive.exposeFunction('__moveSource', async () => { await source.goto(target) })
  let downloads = 0
  archive.on('download', () => { downloads += 1 })
  await syncOption(archive).click()
  const before = await readLibrary(archive)
  for (target of targets) {
    for (const name of [/MHTML 完整包/, /独立单页 HTML/, /干净 Markdown/]) {
      for (const moment of ['permission', 'before-read', 'after-read']) {
        await source.goto(url)
        await reload(archive).click()
        await archive.getByText(url, { exact: true }).waitFor()
        await format(archive, name).click()
        await archive.evaluate((value) => { window.__moment = value }, moment)
        await save(archive).click()
        await status(archive, COPY.T09A_SOURCE_CHANGED_ABORT)
        await archive.getByText(target, { exact: true }).waitFor()
      }
    }
  }
  assert.equal(downloads, 0)
  assert.deepEqual(await readLibrary(archive), before)
  await archive.close()
  await source.close()
}

/** Page A first proves its real folder, tag and notes reach the file; then none may reach page B while B's lookup hangs or fails. */
export async function checkMetadataOwnership(audit) {
  const { page: source, url: urlA } = await openSource(audit, 'meta-a')
  const urlB = `${audit.fixture.origin}/app?case=meta-b`
  const page = await openArchive(audit, urlA, {
    setups: [[() => {
      const read = chrome.bookmarks.getTree.bind(chrome.bookmarks)
      window.__held = []
      chrome.bookmarks.getTree = (callback) => {
        if (window.__library === 'fail') throw new Error('Raw tree failure')
        if (window.__library === 'hold') { window.__held.push(() => read(callback)); return undefined }
        return callback ? read(callback) : read()
      }
    }]]
  })
  const secrets = ['A专属目录', '机密标签A', '页面A专属笔记', '页面A专属摘要']
  await page.evaluate(async (url) => {
    const bar = (await chrome.bookmarks.getTree())[0].children[0]
    const folder = await chrome.bookmarks.create({ parentId: bar.id, title: 'A专属目录' })
    const { id } = await chrome.bookmarks.create({ parentId: folder.id, title: 'Page A', url })
    const now = Date.now()
    await chrome.storage.local.set({ curatorBookmarkTagIndex: { schemaVersion: 1, updatedAt: now, records: { [id]: {
      schemaVersion: 1, bookmarkId: id, url, normalizedUrl: url, duplicateKey: url, title: 'Page A', path: '', contentType: 'article',
      manualTags: ['机密标签A'], tags: [], topics: [], aliases: [], confidence: 1, source: 'manual', model: '',
      extraction: { status: 'ok', source: 'live-tab', warnings: [] }, summary: '页面A专属摘要', notes: '页面A专属笔记', generatedAt: now, updatedAt: now
    } } } })
  }, urlA)
  await libraryStatus(page, 'A专属目录')
  await format(page, /干净 Markdown/).click()
  const ownText = await readFile(await saveFile(page, audit.directory), 'utf8')
  for (const secret of secrets) assert.ok(ownText.includes(secret), `page A must carry ${secret}`)

  const checkPageB = async (label) => {
    const text = await readFile(await saveFile(page, audit.directory), 'utf8')
    assert.ok(text.includes('ROUTE_A_TEXT'), label)
    for (const secret of secrets) assert.ok(!text.includes(secret), `${label}: ${secret} leaked into page B`)
  }
  await page.evaluate(() => { window.__library = 'hold' })
  await reload(page).click()
  await page.waitForFunction(() => window.__held.length === 1)
  await source.goto(urlB)
  await reload(page).click()
  await page.getByText(urlB, { exact: true }).waitFor()
  await libraryStatus(page, '正在查询书签库与本地快照状态…')
  await checkPageB('lookup pending')
  await page.evaluate(() => { window.__library = ''; window.__held.forEach((release) => release()) })
  await libraryStatus(page, '未收藏')
  await page.evaluate(() => { window.__library = 'fail' })
  await reload(page).click()
  await libraryStatus(page, '读取书签库状态失败。')
  await checkPageB('lookup failed')
  await page.close()
  await source.close()
}
