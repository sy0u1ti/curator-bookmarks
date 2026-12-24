import assert from 'node:assert/strict'
import { cp, copyFile, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { extensionCommand } from './ego-extension-command.mjs'

const sites = {
  x: { title: 'Home / X', url: 'https://x.com/', text: 'Read posts and follow conversations on the public social timeline.' },
  ip: { title: 'Quartz console', url: 'https://quartz.example/', text: 'Run an ASN lookup to identify the network operator for a public IP address.' }
}
const members = [
  { title: 'Opal console', url: 'https://opal.example/member-only/opal', summary: 'ASN lookup identifies the network operator of a public IP address.', topic: 'Diagnostics' },
  { title: 'Basalt DNS diagnostics', url: 'https://basalt.example/member-only/basalt' },
  { title: 'Kiln firing log', url: 'https://clay.example/member-only/kiln', summary: 'Porcelain glazes and kiln temperatures for studio pottery.', topic: 'Ceramics' }
]
const collection = ['工具', '网络']
const decoyName = 'x.com'
const newFolderName = 'X'
const privateMarker = 'qa-private-scope-marker'
const classifyButton = '#smart-classifier:not([hidden]) [data-smart-action="classify"]:not(:disabled)'
const model = 'fixture-folder-reader'

function startProvider(receipts) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    try {
      let raw = ''
      for await (const chunk of request) raw += chunk
      const body = JSON.parse(raw)
      assert.equal(body.model, model)
      const message = body.messages.find(item => item.role === 'user').content
      const prompt = JSON.parse(message.slice(message.indexOf('{'), message.lastIndexOf('}') + 1))
      const { current_page: page, existing_folders: folders } = prompt
      const isX = page.url === sites.x.url
      const matches = folders.filter(folder => !isX && /ASN lookup/i.test(JSON.stringify(page.page_context)) &&
        folder.member_profile?.examples.some(example => /ASN lookup/i.test(example.excerpt || '')))
      const result = {
        title: 'Fixture verdict: ' + page.title, summary: null, content_type: null, topics: [], tags: [], aliases: [], confidence: 0.95,
        existing_folders: matches.map(folder => ({ folder_id: folder.folder_id, folder_path: folder.folder_path,
          reason: 'The page and a saved member both describe ASN lookup.', confidence: 0.95 })),
        new_folder: isX ? { folder_path: newFolderName, reason: 'A new folder for the social timeline.', confidence: 0.93 } : null
      }
      for (const key of body.response_format?.json_schema?.schema?.required || []) assert.ok(Object.hasOwn(result, key), 'Missing schema field ' + key)
      receipts.push({ page, folders, raw, result })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'qa-classifier', object: 'chat.completion', created: 1700000000, model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(result) } }]
      }))
    } catch (error) {
      console.error('Mock provider could not read the production request:', error.message)
      response.writeHead(400).end(error.message)
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

export function installPermissionProbe() {
  if (!chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('Expected isolated QA extension')
  globalThis.qaPermissionRequests = []
  chrome.permissions.request = (query, callback) => {
    globalThis.qaPermissionRequests.push(structuredClone(query))
    if (callback) return queueMicrotask(() => callback(false))
    return Promise.resolve(false)
  }
}

export function installSiteFixture(sites, origin) {
  const site = sites[new URL(location.href).searchParams.get('fixture')]
  if (!site || !chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('Not a classifier fixture page')
  const tab = { id: 61, active: true, windowId: 1, title: site.title, url: site.url }
  chrome.tabs.query = (query, callback) => {
    const result = query.active ? [tab] : []
    if (callback) return queueMicrotask(() => callback(result))
    return Promise.resolve(result)
  }
  window.qaMemberScans = []
  window.qaSaveRequests = []
  const send = chrome.runtime.sendMessage.bind(chrome.runtime)
  chrome.runtime.sendMessage = (message, ...rest) => {
    if (message?.type === 'bookmark:save') {
      window.qaSaveRequests.push(message)
      const receipt = { ok: false, error: 'QA recorded save intent without writing' }
      if (typeof rest[0] === 'function') return queueMicrotask(() => rest[0](receipt))
      return Promise.resolve(receipt)
    }
    return send(message, ...rest)
  }
  for (const method of ['getTree', 'getSubTree']) {
    const read = chrome.bookmarks[method]
    chrome.bookmarks[method] = (...args) => {
      if (window.qaClassifying) window.qaMemberScans.push('bookmarks.' + method)
      return read(...args)
    }
  }
  for (const prototype of [IDBObjectStore.prototype, IDBIndex.prototype]) {
    for (const method of ['getAll', 'getAllKeys', 'openCursor', 'openKeyCursor']) {
      const read = prototype[method]
      prototype[method] = function (...args) {
        const store = this.objectStore || this
        if (window.qaClassifying && store.name === 'members' && (!this.objectStore || this.name !== 'urlKey' || args[0] == null)) {
          window.qaMemberScans.push(this.name + '.' + method)
        }
        return read.apply(this, args)
      }
    }
  }
  const fetchLocal = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    if (url.href === site.url) {
      return Promise.resolve(new Response('<html><head><title>' + site.title + '</title><meta name="description" content="' +
        site.text + '"></head><body><main><p>' + site.text + '</p></main></body></html>', { headers: { 'content-type': 'text/html' } }))
    }
    if (url.origin === origin || url.origin === location.origin) return fetchLocal(input, init)
    throw Error('Blocked non-fixture fetch: ' + url.origin)
  }
}

async function prepareExtension(build, root, origin) {
  const extension = path.join(root, 'extension')
  await cp(build, extension, { recursive: true })
  const manifestFile = path.join(extension, 'manifest.json')
  const { options_ui } = JSON.parse(await readFile(manifestFile, 'utf8'))
  assert.ok(options_ui?.page, 'Build must declare its real Settings entry')
  await writeFile(manifestFile, JSON.stringify({
    manifest_version: 3, version: '1.0', name: 'Curator QA smart classification', permissions: ['storage', 'favicon', 'alarms'],
    options_ui,
    background: { service_worker: 'qa-index-worker.js', type: 'module' },
    host_permissions: ['http://127.0.0.1/*', ...Object.values(sites).map(site => new URL(site.url).origin + '/*')],
    optional_host_permissions: ['https://*/*']
  }))
  await copyFile(new URL('./isolated-extension-bookmarks.js', import.meta.url), path.join(extension, 'qa-bookmarks.js'))
  await copyFile(path.join(root, 'qa-index-body.js'), path.join(extension, 'qa-index-body.js'))
  await writeFile(path.join(extension, 'qa-permissions.js'), '(' + installPermissionProbe + ')()')
  await writeFile(path.join(extension, 'qa-index-worker.js'), "import './qa-bookmarks.js'; import './qa-permissions.js'; import './qa-index-body.js';")
  const bookmarksScript = '<script src="/qa-bookmarks.js"></script>'
  await writeFile(path.join(extension, 'qa-seed.html'), '<!doctype html><title>Classifier seed</title>' + bookmarksScript)
  await writeFile(path.join(extension, 'qa-site.js'), '(' + installSiteFixture + ')(' + JSON.stringify(sites) + ',' + JSON.stringify(origin) + ')')
  for (const entry of ['src/popup/popup.html', 'src/sidepanel/sidepanel.html', options_ui.page]) {
    const file = path.join(extension, entry)
    const html = await readFile(file, 'utf8')
    assert.ok(html.includes('<head>'), 'Missing production entry: ' + entry)
    const siteScript = entry === options_ui.page ? '' : '<script src="/qa-site.js"></script>'
    await writeFile(file, html.replace('<head>', '<head>' + bookmarksScript + '<script src="/qa-permissions.js"></script>' + siteScript))
  }
  return extension
}

async function seed(page, base, origin) {
  await page.goto(base + '/qa-seed.html')
  return page.evaluate(async ({ members, collection, decoyName, privateMarker, model, origin }) => {
    const [tree] = await chrome.bookmarks.getTree()
    if (tree.children[0].title !== 'QA Bookmarks Bar') throw Error('Refusing to seed non-fixture bookmarks')
    const parentId = tree.children[0].id
    await chrome.runtime.sendMessage('qa-hold-index')
    const decoy = await chrome.bookmarks.create({ parentId, title: decoyName })
    const twin = await chrome.bookmarks.create({ parentId: decoy.id, title: collection[1] })
    const tools = await chrome.bookmarks.create({ parentId, title: collection[0] })
    const folder = await chrome.bookmarks.create({ parentId: tools.id, title: collection[1] })
    const locked = await chrome.bookmarks.create({ parentId, title: 'Managed' })
    await chrome.bookmarks.create({ parentId: locked.id, title: collection[1] })
    const treeKey = 'curatorQa:bookmarkTree'
    const fixtureTree = (await chrome.storage.local.get(treeKey))[treeKey]
    fixtureTree.tree[0].children[0].children.find(node => node.id === locked.id).unmodifiable = 'managed'
    await chrome.storage.local.set({ [treeKey]: fixtureTree })
    const records = {}
    for (const { title, url, summary, topic } of members) {
      const member = await chrome.bookmarks.create({ parentId: topic === 'Ceramics' ? twin.id : folder.id, title, url })
      if (summary) records[member.id] = { bookmarkId: member.id, url, title, summary, topics: [topic], updatedAt: 1700000000000 }
    }
    await chrome.bookmarks.create({ parentId: folder.id, title: privateMarker, url: 'chrome://settings/' + privateMarker })
    await chrome.storage.local.set({
      curatorBookmarkTagIndex: { version: 1, updatedAt: 1700000000000, records },
      curatorBookmarkOnboardingState: { completed: true, dismissed: true },
      curatorBookmarkAiNamingSettings: { model, baseUrl: origin + '/v1', apiStyle: 'chat_completions', allowRemoteParsing: false, autoAnalyzeBookmarks: false },
      curatorBookmarkContentSnapshotSettings: { enabled: true, autoCaptureOnBookmarkCreate: true, localOnlyNoAiUpload: false }
    })
    const seededTree = await chrome.bookmarks.getTree()
    const writable = {}
    function collectPaths(nodes, parent) {
      for (const node of nodes) {
        if (node.url || node.unmodifiable === 'managed') continue
        writable[node.id] = [...parent, node.title]
        collectPaths(node.children || [], writable[node.id])
      }
    }
    collectPaths(seededTree[0].children, [])
    const settings = chrome.runtime.getURL(chrome.runtime.getManifest().options_ui.page)
    return { folderId: folder.id, twinId: twin.id, decoyId: decoy.id, writable, tree: seededTree, settings }
  }, { members, collection, decoyName, privateMarker, model, origin })
}

const settingsIndex = '#general [data-folder-index-status]'

function classifierIndexLeak() {
  const marker = document.querySelector('[data-folder-index-status], [aria-label="全局后台索引"], [data-smart-action="read-folder-sites"]')
  if (marker) return marker.outerHTML.slice(0, 140)
  return document.body.textContent.match(/全局后台索引|已参考\s*\d+\s*条已有书签|没有可参考的已有书签|部分目录资料尚未就绪|已有位置仅作本地备选|有正文或摘要\s*[:：]?\s*\d+|授权(?:后台)?补读/)?.[0] || null
}

async function assertSettingsIndex(page, state) {
  const status = await page.evaluate(() => chrome.runtime.sendMessage('qa-folder-index-status'))
  assert.equal(status?.state, state, 'worker did not reach ' + state)
  const { total, processed, pending, withContent, missingPermission } = status.counts
  assert.equal(total, members.length, 'only the three public bookmarks are eligible')
  assert.equal(processed + pending, total)
  if (state === 'preparing') assert.ok(pending > 0 && withContent >= 0 && withContent <= processed)
  else assert.deepEqual([processed, pending, withContent, missingPermission], [members.length, 0, members.filter(member => member.summary).length, 1])

  const selector = '#general [data-folder-index-status="' + state + '"]'
  await page.waitForSelector(selector, { timeout: 5000 })
  const text = await page.evaluate(selector => {
    const node = document.querySelector(selector)
    node.scrollIntoView({ block: 'center', behavior: 'instant' })
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) throw Error('Settings status is hidden')
    return node.innerText
  }, selector)
  assert.match(text, state === 'preparing' ? /正在准备/ : /已就绪/)
  const ratio = text.match(/已处理\s*[:：]?\s*(\d+)\s*[/／]\s*(\d+)/)
  const waiting = text.match(/待处理\s*[:：]?\s*(\d+)/)
  const content = text.match(/有正文或摘要\s*[:：]?\s*(\d+)/)
  assert.deepEqual([ratio?.[1], ratio?.[2], waiting?.[1], content?.[1]], [processed, total, pending, withContent].map(String), text)
  console.log('settings/' + state, JSON.stringify(status.counts))
}

async function assertSettingsRecovery(page) {
  const button = settingsIndex + ' button:not(:disabled)'
  await page.waitForSelector(button, { timeout: 3000 })
  assert.match(await page.evaluate(selector => document.querySelector(selector).innerText, button), /授权.*补读.*1\s*个站点/)
  assert.deepEqual(await page.evaluate(() => window.qaPermissionRequests), [], 'Settings must wait for a click')
  await page.click(button, { label: 'Request missing site permission' })
  await page.waitForFunction(() => window.qaPermissionRequests.length > 0, undefined, { timeout: 3000 })
  assert.deepEqual(await page.evaluate(() => window.qaPermissionRequests), [{ origins: [new URL(members[1].url).origin + '/*'] }])
}

// Results keep the same pulse layer as loading, so this check is independent
// of the model response time and the browser's animation frame rate.
function readPulseLayout() {
  const shell = document.querySelector('#popup-app-shell')
  const pulse = shell.querySelector('.popup-smart-pulse')
  const foreground = shell.querySelector('.popup-smart-content')
  const light = pulse.querySelector('.curator-ai-shockwave')
  const bounds = shell.getBoundingClientRect()
  const coversShell = element => {
    const rect = element.getBoundingClientRect()
    return rect.left === bounds.left + shell.clientLeft && rect.top === bounds.top + shell.clientTop &&
      rect.width === shell.clientWidth && rect.height === shell.clientHeight
  }
  const root = document.documentElement
  const theme = root.dataset.theme
  const solidColor = () => {
    const style = getComputedStyle(light)
    return style.backgroundImage === 'none' ? style.backgroundColor : style.backgroundImage
  }
  try {
    root.dataset.theme = 'dark'
    const dark = solidColor()
    root.dataset.theme = 'light'
    return {
      fullSize: coversShell(pulse) && coversShell(foreground),
      includesHeader: !!foreground.querySelector('.hero') && !!foreground.querySelector('#smart-classifier'),
      mask: getComputedStyle(pulse).maskImage,
      dark, light: solidColor()
    }
  } finally {
    root.dataset.theme = theme
  }
}

function readResult() {
  const input = document.querySelector('#smart-title-input')
  if (!input) throw Error('Classification did not reach results: ' + document.querySelector('#smart-classifier')?.innerText)
  const card = input.closest('article')
  const save = card.querySelector('[data-smart-action="save"]')
  const recommendations = Array.from(card.querySelectorAll('[data-smart-recommendation]'), button => ({
    id: button.dataset.smartRecommendation, selected: button.getAttribute('aria-pressed') === 'true', text: button.innerText,
    selectable: !button.disabled && button.checkVisibility({ visibilityProperty: true })
  }))
  return { title: input.value, recommendations, selected: recommendations.filter(option => option.selected).map(option => option.id),
    canSave: !save.disabled, saveLabel: save.innerText.trim(),
    permissionRequests: window.qaPermissionRequests, memberScans: window.qaMemberScans, saveRequests: window.qaSaveRequests }
}

export async function classify(page, url, timeout = 15000) {
  if (url) await page.goto(url)
  await page.waitForSelector(classifyButton)
  const homeLeak = await page.evaluate(classifierIndexLeak)
  await page.evaluate(() => { window.qaClassifying = true })
  await page.click(classifyButton, { label: 'Classify fixture page' })
  await page.waitForFunction(() => document.querySelector('#smart-title-input, [data-smart-action="grant-permission"], [data-smart-action="open-ai-settings"]'), undefined, { timeout })
  await page.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('[data-smart-recommendation]'))
    return rows.length > 0 && rows.every(row => {
      const rect = row.getBoundingClientRect()
      return row.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        Number(getComputedStyle(row).opacity) >= 0.99 && !row.getAnimations().some(animation => animation.pending || animation.playState === 'running') &&
        row.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    })
  }, undefined, { timeout: 3500 })
  return { ...await page.evaluate(readResult), homeLeak, resultLeak: await page.evaluate(classifierIndexLeak) }
}

function cleanScore(option, parts) {
  assert.ok(parts?.length && option.selectable, 'not a visible writable choice: ' + option.id)
  const text = option.text.replace(/\s*[/\\>›»]\s*/g, '/').replace(/\s+/g, ' ').trim()
  const scores = text.match(/\d+\s*%/g) || []
  assert.equal(scores.length, 1, 'expected one bare percent: ' + text)
  let rest = text.replace(scores[0], '')
  const fields = [parts.at(-1)]
  if (parts.length > 1) fields.unshift(parts.join('/'))
  if (option.id === 'new-folder') fields.push('新建')
  for (const field of fields) {
    assert.ok(rest.includes(field), 'missing ' + field + ' in ' + text)
    rest = rest.replace(field, '')
  }
  assert.equal(rest.trim(), '', 'unexpected visible card text: ' + text)
  return parseInt(scores[0], 10)
}

function assertCards(ui, seeded, isX) {
  const existing = ui.recommendations.filter(option => option.id.startsWith('folder:'))
  const ids = existing.map(option => option.id)
  assert.ok(existing.length >= 2 && existing.length <= (isX ? 2 : 3), 'wrong number of existing choices: ' + ids)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(ui.recommendations.map(option => option.id), [...ids, ...(isX ? ['new-folder'] : [])])
  for (const [index, option] of existing.entries()) {
    const score = cleanScore(option, seeded.writable[option.id.slice('folder:'.length)])
    if (isX || index > 0) assert.ok(score < 93, 'weak choice inherited a strong score: ' + option.text)
    else { assert.equal(option.id, 'folder:' + seeded.folderId); assert.equal(score, 95) }
  }
  if (isX) assert.equal(cleanScore(ui.recommendations[2], [newFolderName]), 93)
  assert.deepEqual(ui.selected, isX ? [] : ['folder:' + seeded.folderId])
  assert.equal(ui.canSave, !isX)
  assert.equal(ui.saveLabel, isX ? '先选文件夹' : '确认保存')
}

async function chooseManually(page, { folderId, twinId }) {
  await page.click('#smart-classifier [data-smart-action="manual-folder"]', { label: 'Choose a folder manually' })
  await page.waitForSelector('[role="dialog"] #smart-folder-search-input')
  await page.fill('#smart-folder-search-input', collection[1])
  const choice = '[data-smart-select-folder="' + folderId + '"]'
  await page.waitForSelector(choice)
  await page.waitForSelector('[data-smart-select-folder="' + twinId + '"]')
  await page.click(choice, { label: 'Select network tools folder' })
  await page.waitForFunction(() => /工具\s*[/>›»]\s*网络/.test(document.querySelector('#smart-folder-selected-path')?.textContent) &&
    !document.querySelector('#save-smart-folder-button')?.disabled)
  const title = await page.evaluate(() => document.getElementById('smart-folder-title-input').value)
  await page.click('#close-smart-folder-modal', { label: 'Leave manual choice unsaved' })
  return title
}

export async function clickChoices(page, options) {
  for (const option of options) {
    assert.ok(option.selectable, option.id + ' is not selectable')
    await page.click('[data-smart-recommendation="' + option.id + '"]', { label: option.id === 'new-folder' ? 'Choose new X folder' : 'Choose existing folder' })
    const state = await page.evaluate(readResult)
    assert.deepEqual(state.selected, [option.id], 'click must select only ' + option.id)
    assert.equal(state.canSave, true, 'explicit choice must enable confirm-save')
    assert.equal(state.saveLabel, state.selected[0] === 'new-folder' ? '新建并保存' : '确认保存')
    assert.deepEqual(state.saveRequests, [], 'selecting a folder must not save it')
  }
}

export async function isolatedWorkspace(root, profile) {
  const task = await taskSpace('Curator smart classification regression')
  assert.equal(task.ownership, 'agent', 'Refusing to use a non-agent Ego workspace')
  await writeFile(path.join(root, 'space.json'), JSON.stringify(task.spaceId))
  const page = task.page('p1')
  await page.goto('chrome://version/')
  const info = await page.evaluate(() => ({ profile: document.getElementById('profile_path').textContent.trim(), command: document.getElementById('command_line').textContent }))
  assert.equal(path.dirname(await realpath(info.profile)), await realpath(profile), 'Not the disposable Ego profile')
  assert.match(info.command, /--headless\b/, 'Refusing to use a visible Ego window')
  return { task, page }
}

/** @dynamic-entry */
export async function runChecks({ root, profile, build, buildId, screenshotDir }) {
  const { task, page } = await isolatedWorkspace(root, profile)
  const receipts = []
  const server = await startProvider(receipts)
  try {
    const origin = 'http://127.0.0.1:' + server.address().port
    const extension = await prepareExtension(build, root, origin)
    await page.goto('chrome://extensions/')
    const { id } = await extensionCommand(task, page, 'Extensions.loadUnpacked', { path: extension })
    const base = 'chrome-extension://' + id
    const seeded = await seed(page, base, origin)
    const failures = []
    const check = async (label, verify) => {
      try { await verify(); return true } catch (error) { failures.push(label + ': ' + error.message); return false }
    }
    const widths = { popup: 800, sidepanel: 390 }
    const viewport = surface => page.cdp('Emulation.setDeviceMetricsOverride', { width: widths[surface], height: 700, deviceScaleFactor: 1, mobile: false })
    const entry = (surface, key) => base + '/src/' + surface + '/' + surface + '.html?fixture=' + key
    await page.waitForFunction(async () => await chrome.runtime.sendMessage('qa-index-waiting') === true, undefined, { timeout: 20000 })
    for (const surface of ['popup', 'sidepanel']) {
      await viewport(surface)
      await page.goto(entry(surface, 'x'))
      await page.waitForSelector(classifyButton)
      await check(surface + '/pending home', async () => assert.equal(await page.evaluate(classifierIndexLeak), null))
      assert.deepEqual(await page.evaluate(() => window.qaPermissionRequests), [])
    }
    assert.equal(receipts.length, 0, 'opening a classifier must not call the model')
    const cold = await classify(page)
    await check('sidepanel/pending results', () => { assert.equal(cold.resultLeak, null); assertCards(cold, seeded, true) })
    assert.equal(await page.evaluate(() => chrome.runtime.sendMessage('qa-index-waiting')), true)
    assert.equal(receipts.length, 1, 'classification must finish while the cold site is still waiting')
    assert.deepEqual(cold.memberScans, []); assert.deepEqual(cold.permissionRequests, []); assert.deepEqual(cold.saveRequests, [])

    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.goto(seeded.settings + '#general')
    const settingsDocument = await page.evaluate(() => performance.timeOrigin)
    await check('settings/pending', () => assertSettingsIndex(page, 'preparing'))
    await page.evaluate(() => chrome.runtime.sendMessage('qa-release-index'))
    await page.waitForFunction(async () => (await chrome.runtime.sendMessage('qa-folder-index-status'))?.state === 'ready', undefined, { timeout: 20000 })
    await check('settings/live ready', () => assertSettingsIndex(page, 'ready'))
    assert.equal(await page.evaluate(() => performance.timeOrigin), settingsDocument, 'Settings must update without reloading')
    await check('settings/scoped permission', () => assertSettingsRecovery(page))
    assert.equal(receipts.length, 1, 'opening Settings, indexing and permission recovery must not call the model')
    const addressSpace = await page.evaluate(() => {
      const url = 'https://probe.example/'
      const property = String(new Request(url, { targetAddressSpace: 'public' }).targetAddressSpace)
      let readsOption = false, rejectsInvalid = false
      new Request(url, { get targetAddressSpace() { readsOption = true; return 'public' } })
      try { new Request(url, { targetAddressSpace: 'not-an-address-space' }) } catch (error) { rejectsInvalid = error instanceof TypeError }
      return { property, readsOption, rejectsInvalid }
    })
    console.log('Headless Ego classifier build:', buildId, 'Request.targetAddressSpace:', JSON.stringify(addressSpace))
    for (const surface of ['popup', 'sidepanel']) {
      await viewport(surface)
      for (const key of ['ip', 'x']) {
        const label = surface + '/' + key, site = sites[key], isX = key === 'x'
        const first = receipts.length
        const ui = await classify(page, entry(surface, key))
        if (key === 'ip') {
          await check(label + '/full-window classification pulse', async () => {
            assert.deepEqual(await page.evaluate(readPulseLayout), {
              fullSize: true, includesHeader: true, mask: 'none',
              dark: 'rgb(255, 255, 255)', light: 'rgb(57, 47, 50)'
            })
          })
        }
        assert.equal(receipts.length - first, 1, label + ' must send one provider request')
        const { page: target, folders, raw, result } = receipts[first]
        const existing = ui.recommendations.filter(option => option.id.startsWith('folder:'))
        const expectedTitle = 'Fixture verdict: ' + site.title
        console.log(label, JSON.stringify({ modelFolders: result.existing_folders.map(folder => folder.folder_id), modelNew: result.new_folder,
          choices: ui.recommendations.map(({ id, text }) => ({ id, text })), selected: ui.selected, canSave: ui.canSave,
          memberScans: ui.memberScans, permissionRequests: ui.permissionRequests }))
        await check(label + '/home', () => assert.equal(ui.homeLeak, null))
        await check(label + '/results', () => assert.equal(ui.resultLeak, null))
        await check(label + '/scope', () => {
          assert.equal(target.url, site.url)
          assert.ok(JSON.stringify(target.page_context).includes(site.text), 'provider did not receive fixture page content')
          const candidate = folders.find(folder => folder.folder_id === seeded.folderId)
          const twin = folders.find(folder => folder.folder_id === seeded.twinId)
          assert.match(candidate?.folder_path || '', /工具\s*[/>›»]\s*网络/)
          assert.match(twin?.folder_path || '', /x\.com\s*[/>›»]\s*网络/)
          const profile = candidate.member_profile
          assert.deepEqual([profile.bookmark_count, profile.content_count], [2, 1])
          assert.ok(profile.topics.length && profile.examples.some(example => example.title === members[0].title &&
            example.domain === new URL(members[0].url).hostname && /ASN lookup/i.test(example.excerpt)), 'missing positive member evidence')
          assert.ok(twin.member_profile.examples.some(example => /pottery/i.test(example.excerpt)), 'the same-named folder must have different evidence')
          assert.ok(!folders.find(folder => folder.folder_id === seeded.decoyId)?.member_profile?.examples.length, 'empty x.com folder must not borrow evidence')
          assert.ok(!folders.some(folder => !Object.hasOwn(seeded.writable, folder.folder_id)), 'provider must only see writable folders')
          assert.ok(!raw.includes(privateMarker) && !members.some(({ url }) => raw.includes(new URL(url).origin) || raw.includes(new URL(url).pathname)), 'private bookmark or full member URL leaked')
          assert.deepEqual(result.existing_folders.map(folder => folder.folder_id), isX ? [] : [seeded.folderId])
          assert.equal(result.new_folder?.folder_path || null, isX ? newFolderName : null)
          assert.equal(ui.title, expectedTitle)
        })
        const cleanCards = await check(label + '/cards and default', () => assertCards(ui, seeded, isX))
        await check(label + '/no automatic work', () => {
          assert.deepEqual(ui.memberScans, [], 'classifying must not scan all stored members or refetch the bookmark tree')
          assert.deepEqual(ui.permissionRequests, [], 'classification must not request site permissions')
          assert.deepEqual(ui.saveRequests, [], 'classification must not submit a save')
        })
        if (isX) {
          if (cleanCards && !ui.resultLeak) {
            const file = path.join(screenshotDir, surface + '-x-' + widths[surface] + '.png')
            await page.mouse.move(1, 1)
            await page.evaluate(async () => { await document.fonts.ready })
            await page.screenshot({ path: file }).then(() => console.log('Synthetic X result:', file), error => console.warn('Screenshot skipped:', error.message))
          }
          await check(label + '/click weak and new choices', async () => {
            const proposed = ui.recommendations.find(option => option.id === 'new-folder')
            assert.ok(proposed, 'the new option must be an actual button')
            const choices = surface === 'sidepanel' ? [proposed, ...existing, proposed] : ui.recommendations
            await clickChoices(page, choices)
            assert.deepEqual((await page.evaluate(readResult)).selected, ['new-folder'], 'new option must be selectable')
          })
          await check(label + '/manual picker', async () => assert.equal(await chooseManually(page, seeded), expectedTitle))
        }
        assert.deepEqual(await page.evaluate(() => window.qaMemberScans), [], label + ' choices must not scan members')
        assert.deepEqual(await page.evaluate(() => window.qaPermissionRequests), [], label + ' choices must not request permissions')
        assert.equal(receipts.length - first, 1, label + ' choices must not classify again')
        const tree = await page.evaluate(() => { window.qaClassifying = false; return chrome.bookmarks.getTree() })
        assert.deepEqual(tree, seeded.tree, label + ' must not move a bookmark or create a folder without confirmation')
      }
    }
    await check('sidepanel/x/explicit save intent', async () => {
      const state = await page.evaluate(readResult)
      const proposed = state.recommendations.find(option => option.id === 'new-folder')
      assert.ok(proposed, 'no new option to confirm'); await clickChoices(page, [proposed])
      await page.click('[data-smart-action="save"]', { label: 'Confirm fixture save intent' })
      await page.waitForFunction(() => window.qaSaveRequests.length === 1, undefined, { timeout: 3000 })
      const [save] = await page.evaluate(() => window.qaSaveRequests)
      assert.equal(save.url, sites.x.url); assert.equal(save.folderPath, newFolderName); assert.ok(!save.parentId)
    })
    assert.deepEqual(await page.evaluate(() => chrome.runtime.sendMessage('qa-worker-permission-requests')), [], 'the indexer must never request permissions')
    assert.equal(failures.length, 0, failures.join('\n'))
    console.log('Passed live General Settings and the isolated popup/sidepanel classification cases.')
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}
