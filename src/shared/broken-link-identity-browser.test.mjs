import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const name = 'Curator QA Broken Link Identity'
const historyKey = 'curatorBookmarkDetectionHistory', pendingKey = 'curatorBookmarkPendingAvailabilityResults'
const original = 'https://example.com/Library?q=manual#old', edited = 'https://example.com/Library?q=manual#new'
const snapshotUrl = 'https://web.archive.org/web/20240510120000/https://example.com/Library?q=manual'
const peek = '#bookmark-peek-popover'
const labels = ['Changed', 'Live', 'Recovered', 'Twin', 'Legacy', 'Pending']

function installProbe() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Broken Link Identity') throw new Error('Wrong extension')
  const qa = window.qaIdentity = { queries: [], updates: [], writes: 0, patchKeys: [], rejectWrite: false }
  const request = chrome.permissions.request.bind(chrome.permissions)
  chrome.permissions.request = (details, callback) => details.origins?.includes('https://archive.org/*') ?
    (callback ? queueMicrotask(() => callback(true)) : Promise.resolve(true)) : request(details, callback)
  const fetchPage = window.fetch.bind(window)
  window.fetch = (resource, options) => {
    const url = new URL(resource instanceof Request ? resource.url : resource, location.href)
    if (url.origin !== 'https://archive.org') return fetchPage(resource, options)
    if (url.pathname !== '/wayback/available') throw new Error('Unexpected archive request')
    const target = url.searchParams.get('url')
    qa.queries.push(target)
    return Promise.resolve(Response.json({ archived_snapshots: { closest: { available: true, status: '200',
      timestamp: '20240510120000', url: 'https://web.archive.org/web/20240510120000/' + target } } }))
  }
  const update = chrome.bookmarks.update.bind(chrome.bookmarks)
  chrome.bookmarks.update = (id, changes, ...args) => { if (changes.url) qa.updates.push([id, changes.url]); return update(id, changes, ...args) }
  const set = chrome.storage.local.set.bind(chrome.storage.local)
  chrome.storage.local.set = (values, ...args) => {
    if ('curatorBookmarkDetectionHistory' in values || 'curatorBookmarkPendingAvailabilityResults' in values) {
      qa.writes++
      qa.patchKeys.push(Object.keys(values).sort())
      if (qa.rejectWrite) throw new Error('QA: 检测存储拒写')
    }
    return set(values, ...args)
  }
}

async function seedTree(seed) {
  return seed.evaluate(async ({ name, original, edited, labels }) => {
    const [root] = await chrome.bookmarks.getTree()
    if (chrome.runtime.getManifest().name !== name || root.children[0].title !== 'QA Bookmarks Bar') throw new Error('QA isolation missing')
    const ids = {}
    for (const label of labels) ids[label] = (await chrome.bookmarks.create({ parentId: label === 'Twin' ? '2' : '1', title: 'R82 ' + label,
      url: label === 'Changed' || label === 'Pending' ? edited : original })).id
    await chrome.storage.local.set({ curatorBookmarkOnboardingState: { version: 1, completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkNewTabSearchSettings: { enabled: true, webSearchEnabled: false },
      curatorBookmarkNewTabFolderSettings: { browseMode: 'expanded', sourceIds: ['1', '2'] } })
    return ids
  }, { name, original, edited, labels })
}

const row = (id, url, reason = 'HTTP 404') => ({ id, url, status: 'failed', streak: 2, reason })
const run = (runId, folderId, completedAt, results, recoveredResults = []) => ({ runId, scope: { key: 'folder:' + folderId, type: 'folder', folderId },
  completedAt, results, newResults: [...results], recoveredResults, summary: { totalAbnormal: results.length, newCount: results.length,
    persistentCount: 0, recoveredCount: recoveredResults.length, failedCount: results.length, reviewCount: 0 } })
const write = (seed, values) => seed.evaluate(values => chrome.storage.local.set(values), values)
const compact = surface => surface !== 'newtab'
const inputFor = surface => compact(surface) ? '#search-input' : '.newtab-search-input'
const resultsFor = surface => compact(surface) ? '#popup-search-results li[data-bookmark-id]' : '#newtab-search-suggestions .newtab-search-suggestion'

async function open(page, base, surface, width, step) {
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.goto(base + '/src/' + surface + '/' + surface + '.html?qa=' + step)
  await page.waitForSelector(inputFor(surface))
}

async function expectResults(page, surface, query, expected) {
  const input = inputFor(surface), results = resultsFor(surface)
  await page.focus(input)
  await page.fill(input, query)
  await page.waitForFunction(({ results, expected }) => {
    const rows = [...document.querySelectorAll(results)].filter(node => node.getClientRects().length)
    return rows.length === expected.length && expected.every(label => rows.some(node => node.textContent.includes('R82 ' + label)))
  }, { results, expected }, { timeout: 7000 }).catch(async () => {
    const shown = await page.evaluate(results => [...document.querySelectorAll(results)].map(node => node.innerText), results)
    throw new Error(surface + ' ' + query + ': expected ' + expected + ', got ' + JSON.stringify(shown))
  })
}

async function openPeek(page, surface, label, id, reason) {
  if (compact(surface)) {
    await expectResults(page, surface, 'R82 ' + label, [label])
    await page.focus(inputFor(surface))
  } else {
    await page.fill(inputFor(surface), '')
    await page.keyboard.press('Escape')
    const tile = 'a.bookmark-tile[data-bookmark-id="' + id + '"]'
    await page.waitForSelector(tile)
    await page.focus(tile)
  }
  await page.keyboard.press('Alt+i')
  await page.waitForFunction(({ peek, label }) => {
    const view = document.querySelector(peek)
    return view?.innerText.includes('R82 ' + label) && view.querySelector('[data-peek-action="edit-notes"]') && !view.querySelector('.animate-pulse')
  }, { peek, label })
  const broken = await page.evaluate(peek => document.querySelector(peek + ' [data-peek-broken]')?.innerText ?? null, peek)
  if (reason) assert.ok(broken?.includes(reason), surface + ' ' + label + ': ' + broken)
  else assert.equal(broken, null, surface + ' ' + label)
}

async function closePeek(page) {
  await page.keyboard.press('Escape')
  await page.waitForFunction(peek => !document.querySelector(peek)?.getClientRects().length, peek)
}

async function checkFilters(page, seed, base, ids, surface, width) {
  await seed.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url }), { id: ids.Live, url: original })
  const first = run('A', '1', 10, [row(ids.Twin, original)])
  const last = run('B', '1', 20, [row(ids.Changed, original), row(ids.Live, original), row(ids.Recovered, original), row(ids.Legacy), row(ids.Pending, edited)],
    [row(ids.Live, edited), row(ids.Live), row(ids.Recovered, original), row(ids.Pending, edited)])
  await write(seed, { [historyKey]: { version: 2, runs: [first, last] }, [pendingKey]: { results: [row(ids.Changed, original), row(ids.Legacy), row(ids.Pending, edited, 'HTTP 410')] } })
  await open(page, base, surface, width, surface + '-filters')
  await expectResults(page, surface, 'is:broken', ['Live', 'Pending'])
  await expectResults(page, surface, '-is:broken', ['Changed', 'Recovered', 'Twin', 'Legacy'])
  for (const [label, reason] of [['Changed', null], ['Live', 'HTTP 404'], ['Legacy', null], ['Recovered', null], ['Pending', 'HTTP 410']]) {
    await openPeek(page, surface, label, ids[label], reason)
    await closePeek(page)
  }
  await expectResults(page, surface, 'is:broken', ['Live', 'Pending'])
  await seed.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url }), { id: ids.Live, url: edited })
  await expectResults(page, surface, 'is:broken', ['Pending'])
  await seed.evaluate(async ({ id, edited, last, historyKey }) => {
    const { finalizeAvailabilityHistoryRun } = await import(chrome.runtime.getURL('qa-finalize.js'))
    const checked = finalizeAvailabilityHistoryRun({ completedAt: 30, scope: { type: 'folder', folderId: '1' },
      currentEntries: [{ id, title: 'R82 Live', url: edited, status: 'failed' }] })
    await chrome.storage.local.set({ [historyKey]: { version: 2, runs: [last, checked] } })
  }, { id: ids.Live, edited, last, historyKey })
  await expectResults(page, surface, 'is:broken', ['Live', 'Pending'])
  await openPeek(page, surface, 'Live', ids.Live, '最近检测不可访问')
  await closePeek(page)
}

async function checkRecovery(page, seed, base, ids, surface, width, kind, screenshot) {
  const fail = kind === 'denied', ambiguous = kind === 'ambiguous', replaced = kind === 'new-observation'
  const newerAtOpen = kind === 'linked' || kind === 'unlinked' || ambiguous
  await seed.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url }), { id: ids.Live, url: original })
  const dead = { ...row(ids.Live, original), checkId: 'qa-check-A', checkedAt: 17 }, newer = row(ids.Live, edited), other = row(ids.Twin, original)
  const source = run('A', '1', 20, [dead, newer]), unrelated = run('B', '2', 40, ambiguous ? [other, { ...dead, checkId: 'qa-check-B', checkedAt: 35 }] : [other])
  const displayed = ambiguous ? { ...row(ids.Live, original, 'pending-10'), checkedAt: 10 } : dead
  const pending = { marker: 'keep', ...(kind === 'linked' ? { runId: 'A', scopeKey: 'folder:1' } : {}), results: [replaced ? { ...displayed, runId: 'A' } : displayed, newer, other, { id: ids.Live, status: 'failed' }] }
  const latest = { version: 2, runs: [unrelated, source] }
  await write(seed, { [historyKey]: newerAtOpen ? latest : { version: 2, runs: [source] }, [pendingKey]: pending })
  await open(page, base, surface, width, surface + '-' + kind)
  await openPeek(page, surface, 'Live', ids.Live, ambiguous ? 'pending-10' : 'HTTP 404')
  await page.focus('[data-peek-action="wayback-lookup"]')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-peek-action="wayback-apply"]')
  const newPending = { ...pending, results: [{ ...row(ids.Live, original, 'later-900'), checkedAt: 900 }, ...pending.results.slice(1)] }
  if (!newerAtOpen) await write(seed, { [historyKey]: latest, ...(replaced ? { [pendingKey]: newPending } : {}) })
  await page.evaluate(fail => { window.qaIdentity.rejectWrite = fail }, fail)
  await page.focus('[data-peek-action="wayback-apply"]')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.qaIdentity.writes === 1)
  if (replaced) await seed.waitForFunction(async key => (await chrome.storage.local.get(key))[key].runs[1].recoveredResults.length === 1, historyKey)
  else if (!fail) await seed.waitForFunction(async ({ key, id, original }) => !(await chrome.storage.local.get(key))[key].results.some(row => row.id === id && row.url === original), { key: pendingKey, id: ids.Live, original })
  const state = await seed.evaluate(async ({ id, keys }) => ({ bookmark: (await chrome.bookmarks.get(id))[0].url, stored: await chrome.storage.local.get(keys) }), { id: ids.Live, keys: [historyKey, pendingKey] })
  assert.equal(state.bookmark, snapshotUrl)
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.updates), [[ids.Live, snapshotUrl]])
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.queries), [original.split('#')[0]])
  if (fail) {
    assert.deepEqual(state.stored, { [historyKey]: latest, [pendingKey]: pending })
    await page.waitForFunction(peek => document.querySelector(peek)?.innerText.includes('网址已替换，检测记录未同步'), peek)
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-peek-action="wayback-apply"]'))), false)
    assert.ok(await page.evaluate(peek => {
      const view = document.querySelector(peek), bounds = view.getBoundingClientRect()
      return bounds.left >= -1 && bounds.right <= innerWidth + 1 && view.scrollWidth <= view.clientWidth + 1
    }, peek))
    if (screenshot) await page.screenshot({ path: screenshot })
  } else {
    assert.deepEqual(state.stored[pendingKey], replaced ? newPending : { ...pending, results: pending.results.slice(1) })
    const onlyPending = kind === 'unlinked' || ambiguous
    assert.deepEqual(await page.evaluate(() => window.qaIdentity.patchKeys), [onlyPending ? [pendingKey] : replaced ? [historyKey] : [pendingKey, historyKey].sort()])
    if (onlyPending) { assert.deepEqual(state.stored[historyKey], latest); return }
    const [unchanged, updated] = state.stored[historyKey].runs
    assert.deepEqual(unchanged, unrelated)
    assert.deepEqual(updated.results, [newer]); assert.deepEqual(updated.newResults, [newer])
    assert.deepEqual(updated.recoveredResults.map(item => [item.id, item.url]), [[ids.Live, original]])
    assert.deepEqual(updated.summary, { ...source.summary, totalAbnormal: 1, failedCount: 1, newCount: 1, recoveredCount: 1 })
  }
}

async function checkHistoryBindings(page, seed, base, ids, surface, width, kind) {
  await seed.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url }), { id: ids.Live, url: original })
  const bare = { id: ids.Live, url: original, status: 'failed' }, sibling = row(ids.Twin, edited)
  const checked = { ...bare, checkId: 'check-1', checkedAt: 10, reason: 'HTTP 404' }
  const claimA = { ...checked, runId: 'A', scopeKey: 'folder:1' }, claimB = { ...checked, runId: 'B', scopeKey: 'folder:2' }
  const source = run('A', '1', 20, [kind === 'row-conflict' ? { ...bare, runId: 'B' } : bare, sibling])
  source.newResults = [sibling, kind === 'projection-conflict' ? claimB : checked]
  const competing = kind === 'opposed-duplicates', duplicates = kind === 'same-duplicates' || competing
  const other = run('B', '2', 40, [competing ? checked : sibling])
  const pending = { keep: 'queue', results: [claimA, ...(duplicates ? [competing ? claimB : { ...claimA }] : []), sibling] }
  let history = { version: 2, runs: [other, source] }
  await write(seed, { [historyKey]: history, [pendingKey]: pending })
  await open(page, base, surface, width, surface + '-' + kind)
  await openPeek(page, surface, 'Live', ids.Live, 'HTTP 404')
  await page.focus('[data-peek-action="wayback-lookup"]'); await page.keyboard.press('Enter')
  await page.waitForSelector('[data-peek-action="wayback-apply"]')
  if (kind === 'new-projection') {
    history = { version: 2, runs: [other, { ...source, newResults: [sibling, { ...checked, checkId: 'check-2', checkedAt: 900, reason: 'later' }] }] }
    await write(seed, { [historyKey]: history })
  }
  await page.focus('[data-peek-action="wayback-apply"]'); await page.keyboard.press('Enter')
  await page.waitForFunction(peek => {
    const view = document.querySelector(peek)
    return view?.innerText.includes('已替换') && !view.querySelector('[data-peek-action="wayback-apply"]')
  }, peek)
  const state = await seed.evaluate(async ({ keys, id }) => ({ bookmark: (await chrome.bookmarks.get(id))[0].url, stored: await chrome.storage.local.get(keys) }), { keys: [historyKey, pendingKey], id: ids.Live })
  assert.equal(state.bookmark, snapshotUrl)
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.updates), [[ids.Live, snapshotUrl]])
  const expectedKeys = competing ? [] : [[duplicates ? historyKey : pendingKey]]
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.patchKeys), expectedKeys)
  assert.deepEqual(state.stored[pendingKey], duplicates ? pending : { ...pending, results: [sibling] })
  if (kind === 'same-duplicates') {
    assert.deepEqual(state.stored[historyKey], { ...history, runs: [other, { ...source, results: [sibling], newResults: [sibling], recoveredResults: [bare],
      summary: { ...source.summary, totalAbnormal: 1, failedCount: 1, newCount: 1, recoveredCount: 1 } }] })
  } else assert.deepEqual(state.stored[historyKey], history)
}

async function checkPendingRivals(page, seed, base, ids, surface, width, kind) {
  await seed.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url }), { id: ids.Live, url: original })
  const measured = { id: ids.Live, url: original, status: 'failed', checkedAt: 10 }
  const late = kind === 'legacy-late-rival', distinct = kind === 'legacy-times-reverse'
  const first = { ...measured, reason: 'HTTP 404', ...(late ? { checkId: 'observed-check' } : {}) }
  const second = kind === 'legacy-streak' ? { ...first, streak: 1 } : kind === 'legacy-hidden' ? { ...first, extra: 'not displayed' } :
    distinct ? { ...first, checkedAt: 20 } : { ...measured, error: 'HTTP 404' }
  const ordered = kind.endsWith('-reverse') ? [second, first] : [first, second], sibling = row(ids.Twin, edited)
  const pending = { keep: 'header', results: [ordered[0], sibling, ordered[1]] }
  const history = { version: 2, runs: [run('A', '1', 30, [measured]), run('B', '2', 40, [measured])] }
  await write(seed, { [historyKey]: history, [pendingKey]: late ? { ...pending, results: [first, sibling] } : pending })
  await open(page, base, surface, width, kind)
  await openPeek(page, surface, 'Live', ids.Live, 'HTTP 404')
  await page.focus('[data-peek-action="wayback-lookup"]'); await page.keyboard.press('Enter')
  await page.waitForSelector('[data-peek-action="wayback-apply"]')
  if (late) await write(seed, { [pendingKey]: pending })
  await page.focus('[data-peek-action="wayback-apply"]'); await page.keyboard.press('Enter')
  await page.waitForFunction(peek => {
    const view = document.querySelector(peek)
    return view?.innerText.includes('已替换') && !view.querySelector('[data-peek-action="wayback-apply"]')
  }, peek)
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.updates), [[ids.Live, snapshotUrl]])
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.queries), [original.split('#')[0]])
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.patchKeys), distinct ? [[pendingKey]] : [])
  const stored = await seed.evaluate(keys => chrome.storage.local.get(keys), [historyKey, pendingKey])
  assert.deepEqual(stored, { [historyKey]: history, [pendingKey]: distinct ? { ...pending, results: [sibling, ordered[1]] } : pending })
}

async function checkHttpEvidence(page, seed, base, ids, surface, width, kind) {
  const scenarios = {
    'http-mismatch': [{ reason: 'HTTP 404' }, [{ statusCode: 410 }], 'HTTP 410', [pendingKey]],
    'http-peer-conflict': [{}, [{ reason: 'HTTP 404' }, {}, { httpStatus: 410 }], 'HTTP 404', []],
    'http-equivalent': [{ reason: 'HTTP 404' }, [{ statusCode: 404 }, { httpStatus: '404' }], 'HTTP 404', [historyKey]],
    'http-equivalent-reverse': [{ reason: 'HTTP 404' }, [{ httpStatus: '404' }, { statusCode: 404 }], 'HTTP 404', [historyKey]],
    'http-internal-conflict': [{ reason: 'HTTP 404', statusCode: 410 }, [{ message: 'HTTP 404' }], 'HTTP 404', [pendingKey]],
    'http-match': [{ statusCode: 404, httpStatus: '404' }, [{ reason: 'HTTP 404' }], 'HTTP 404', [historyKey, pendingKey]],
    'http-cause-and-code': [{ reason: 'upstream unavailable', httpStatus: '503' }, [{ reason: 'upstream unavailable', error: 'HTTP 503' }], 'upstream unavailable', [historyKey, pendingKey]],
    'http-cause-code-only': [{ reason: 'upstream unavailable' }, [{ message: 'HTTP 503' }], 'HTTP 503', [historyKey, pendingKey]],
    'http-cause-unscoped': [{ reason: 'upstream unavailable' }, [{ message: 'HTTP 503' }], 'HTTP 503', [pendingKey]],
    'http-cause-rivals': [{ reason: 'upstream unavailable', httpStatus: '503' }, [{ statusCode: 503 }, { error: 'HTTP 503' }], 'HTTP 503', [historyKey]],
    'http-cause-rivals-reverse': [{ reason: 'upstream unavailable', httpStatus: '503' }, [{ error: 'HTTP 503' }, { statusCode: 503 }], 'HTTP 503', [historyKey]],
    'http-cause-conflict': [{ reason: 'upstream unavailable', httpStatus: '503' }, [{ reason: 'connection reset', error: 'HTTP 503' }], 'connection reset', [pendingKey]]
  }
  const [historyFields, pendingFields, displayed, keys] = scenarios[kind]
  const observed = { id: ids.Live, url: original, status: 'failed', checkedAt: 10, ...(kind === 'http-equivalent-reverse' ? {} : { checkId: 'one' }) }
  const failure = { ...observed, ...historyFields }, sibling = row(ids.Twin, edited)
  const source = run('A', '1', 20, [failure, sibling]), other = run('B', '2', 40, [sibling])
  const history = { version: 2, runs: [other, source] }
  const origin = kind === 'http-cause-unscoped' ? {} : { runId: 'A' }
  const pending = { keep: 'envelope', results: [...pendingFields.map(fields => ({ ...observed, ...fields, ...origin })), sibling] }
  await seed.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url }), { id: ids.Live, url: original })
  await write(seed, { [historyKey]: history, [pendingKey]: pending })
  await open(page, base, surface, width, kind)
  await openPeek(page, surface, 'Live', ids.Live, displayed)
  await page.focus('[data-peek-action="wayback-lookup"]'); await page.keyboard.press('Enter')
  await page.waitForSelector('[data-peek-action="wayback-apply"]')
  await page.focus('[data-peek-action="wayback-apply"]'); await page.keyboard.press('Enter')
  await page.waitForFunction(peek => {
    const view = document.querySelector(peek)
    return view?.innerText.includes('已替换') && !view.querySelector('[data-peek-action="wayback-apply"]')
  }, peek)
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.updates), [[ids.Live, snapshotUrl]])
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.patchKeys), keys.length ? [[...keys].sort()] : [])
  const stored = await seed.evaluate(keys => chrome.storage.local.get(keys), [historyKey, pendingKey])
  const restored = { ...source, results: [sibling], newResults: [sibling], recoveredResults: [failure],
    summary: { ...source.summary, totalAbnormal: 1, failedCount: 1, newCount: 1, recoveredCount: 1 } }
  assert.deepEqual(stored[historyKey], keys.includes(historyKey) ? { ...history, runs: [other, restored] } : history)
  assert.deepEqual(stored[pendingKey], keys.includes(pendingKey) ? { ...pending, results: pending.results.slice(1) } : pending)
}

async function checkReceiptReplay(page, seed, base, id) {
  await page.goto(base + '/qa-receipt.html')
  await page.evaluate(async ({ historyKey, pendingKey, original, id }) => {
    const api = await import(chrome.runtime.getURL('qa-evidence.js'))
    const qa = window.qaIdentity
    qa.pendingEvents = 0
    chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[pendingKey]) qa.pendingEvents++ })
    qa.capture = async () => {
      const stored = await api.readAvailabilityEvidence()
      const detail = api.extractBookmarkBrokenDetail({ bookmarkId: id, url: original, detectionHistory: stored[historyKey], pendingAvailabilityResults: stored[pendingKey] })
      if (!detail?.pendingReceipt) throw new Error('No observable pending receipt')
      qa.receipt = structuredClone(detail)
    }
    qa.replay = () => api.markBookmarkRecoveredInAvailabilityStorage({ bookmarkId: id, url: original, title: 'R82', brokenDetail: structuredClone(qa.receipt) })
  }, { historyKey, pendingKey, original, id })
  const capture = () => page.evaluate(() => window.qaIdentity.capture())
  const replay = () => page.evaluate(() => window.qaIdentity.replay())
  const queue = async values => {
    const before = await page.evaluate(() => window.qaIdentity.pendingEvents)
    await write(seed, values)
    await page.waitForFunction(before => window.qaIdentity.pendingEvents > before, before)
  }
  const stored = () => seed.evaluate(keys => chrome.storage.local.get(keys), [historyKey, pendingKey])
  const failure = row(id, original), seen = { ...failure, runId: 'A', checkedAt: 10 }, later = { ...failure, checkedAt: 900, reason: 'new pending' }
  await queue({ [historyKey]: { runs: [run('A', '1', 20, [failure])] }, [pendingKey]: [seen] })
  await capture(); await replay()
  let state = await stored()
  assert.deepEqual(state[pendingKey], [])
  assert.deepEqual(state[historyKey].runs[0].recoveredResults, [failure])
  await queue({ [pendingKey]: [later] })
  state = await stored()
  await replay()
  assert.deepEqual(await stored(), state)
  await capture()
  await queue({ [pendingKey]: [] }); await queue({ [pendingKey]: [later] })
  await replay()
  assert.deepEqual(await stored(), state)
  await capture(); await replay()
  assert.deepEqual((await stored())[pendingKey], [])
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.patchKeys), [[historyKey, pendingKey].sort(), [pendingKey]])
  assert.deepEqual(await page.evaluate(() => window.qaIdentity.updates), [])
}

export async function checkBrokenIdentity(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const base = 'chrome-extension://' + id, seed = await task.newPage(), page = await task.newPage()
  let active = ''
  try {
    await seed.goto(base + '/qa-seed.html')
    const ids = await seedTree(seed)
    const cases = [['popup', 800, 'filters'], ['sidepanel', 320, 'filters'], ['newtab', 1440, 'filters'],
      ['popup', 800, 'restore'], ['newtab', 768, 'restore'], ['popup', 800, 'linked'], ['sidepanel', 320, 'unlinked'],
      ['sidepanel', 390, 'denied'], ['popup', 800, 'ambiguous'], ['newtab', 768, 'new-observation'],
      ['storage', 0, 'replay'], ['sidepanel', 390, 'row-conflict'], ['popup', 800, 'projection-conflict'], ['popup', 800, 'new-projection'],
      ['newtab', 768, 'same-duplicates'], ['newtab', 1440, 'opposed-duplicates'],
      ['popup', 800, 'legacy-alias'], ['sidepanel', 390, 'legacy-alias-reverse'], ['newtab', 768, 'legacy-streak'],
      ['sidepanel', 320, 'legacy-hidden'], ['popup', 800, 'legacy-late-rival'], ['newtab', 1440, 'legacy-times-reverse'],
      ['popup', 800, 'http-mismatch'], ['newtab', 768, 'http-peer-conflict'], ['sidepanel', 390, 'http-equivalent'],
      ['popup', 800, 'http-equivalent-reverse'], ['sidepanel', 320, 'http-internal-conflict'], ['newtab', 1440, 'http-match'],
      ['popup', 800, 'http-cause-and-code'], ['sidepanel', 390, 'http-cause-code-only'], ['newtab', 768, 'http-cause-unscoped'],
      ['newtab', 1440, 'http-cause-rivals'], ['popup', 800, 'http-cause-rivals-reverse'], ['sidepanel', 320, 'http-cause-conflict']].filter(([surface,,kind]) => !config.only || surface + '-' + kind === config.only)
    assert.ok(cases.length)
    for (const [surface, width, kind] of cases) {
      active = surface + '-' + kind
      if (kind === 'replay') await checkReceiptReplay(page, seed, base, ids.Live)
      else if (kind === 'filters') await checkFilters(page, seed, base, ids, surface, width)
      else if (kind.startsWith('legacy-')) await checkPendingRivals(page, seed, base, ids, surface, width, kind)
      else if (kind.startsWith('http-')) await checkHttpEvidence(page, seed, base, ids, surface, width, kind)
      else if (['row-conflict', 'projection-conflict', 'new-projection', 'same-duplicates', 'opposed-duplicates'].includes(kind)) {
        await checkHistoryBindings(page, seed, base, ids, surface, width, kind)
      }
      else await checkRecovery(page, seed, base, ids, surface, width, kind, config.screenshot)
      assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
      console.log('R8-2:', active, width, 'verified')
    }
    return { cases: cases.length, isolatedBookmarks: true, offlineWayback: true }
  } catch (error) {
    const info = await page.evaluate(() => ({ peek: document.querySelector('#bookmark-peek-popover')?.innerText, probe: window.qaIdentity,
      results: [...document.querySelectorAll('#popup-search-results li,.newtab-search-suggestion')].map(row => row.innerText), active: document.activeElement?.outerHTML?.slice(0, 180), errors: window.__curatorQa?.errors }))
    throw new Error(active + ': ' + error.message + ' ' + JSON.stringify(info), { cause: error })
  } finally { await extensionCommand(task, management, 'Extensions.uninstall', { id }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const parent = path.resolve('.tmp-test'); await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'broken-identity-'))
  const extension = await prepareIsolatedQaExtension({ name, root, entries: ['popup', 'sidepanel', 'newtab'] })
  await build({ entryPoints: ['src/options/sections/history.ts'], bundle: true, platform: 'browser', format: 'esm', outfile: path.join(extension, 'qa-finalize.js') })
  await build({ stdin: { contents: "export { extractBookmarkBrokenDetail, markBookmarkRecoveredInAvailabilityStorage } from './src/shared/bookmark-broken-rescue.ts'; export { readAvailabilityEvidence } from './src/shared/bookmark-availability-read.ts'", resolveDir: process.cwd() },
    bundle: true, platform: 'browser', format: 'esm', outfile: path.join(extension, 'qa-evidence.js') })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + installProbe.toString() + ')();\n')
  await writeFile(path.join(extension, 'qa-seed.html'), '<!doctype html><script src="/qa-bookmarks.js"></script><title>Isolated test bookmarks</title>')
  await writeFile(path.join(extension, 'qa-receipt.html'), '<!doctype html><script src="/qa-bookmarks.js"></script><script src="/qa-page.js"></script><title>Isolated receipt replay</title>')
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: name, scenarioFile: process.argv[1], exportName: 'checkBrokenIdentity',
    config: { extension, only: process.argv.includes('--case') ? process.argv[process.argv.indexOf('--case') + 1] : null,
      screenshot: process.argv.includes('--screenshots') ? path.join(parent, 'r8-2-warning-390.png') : null } })
}
