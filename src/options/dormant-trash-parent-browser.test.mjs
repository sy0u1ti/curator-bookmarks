import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const name = 'Curator QA Dormant Trash Parent'
const panel = '#url-dormant-bookmarks-panel'
const status = panel + ' .curator-status-message-live'
const actionButtons = panel + ' button'
const box = id => panel + ' [role="checkbox"][aria-label="选择书签 QA ' + id + '"]'
const binKey = 'curatorBookmarkRecycleBin'
const journalKey = 'curatorDormantRecycleJournal'
const urlOf = id => 'https://qa.invalid/old/' + id
const skipped = count => count + ' 条已不在所选位置或网址已变，已跳过'
const saved = count => '已将 ' + count + ' 条书签移入回收站'
const undoHint = '已自动备份并支持一键撤销'

function installDormantProbe() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Dormant Trash Parent') throw new Error('Unexpected extension')
  const permissions = chrome.permissions.contains.bind(chrome.permissions)
  chrome.permissions.contains = (request, ...args) => {
    if (!request.permissions?.includes('history')) return permissions(request, ...args)
    if (typeof args[0] === 'function') { queueMicrotask(() => args[0](false)); return }
    return Promise.resolve(false)
  }
  const qa = window.qaDormant = { armBackup: false, releaseBackup: null, heldBackup: '', backupWrites: 0,
    failGet: '', failTree: false, treeDenials: 0, treeReads: 0, failRemove: '', removes: [], binWrites: [],
    holdLastRead: '', reads: {}, releaseRead: null, capturedParent: '', moved: [], changed: [],
    refusePublishes: 0, refused: 0, refuseSeal: false, sealRefused: 0, refreshTimers: 0,
    recycleWrites: 0, recycleChanges: 0, viewReads: 0, holdView: false, releaseView: null, failView: false,
    holdPublish: false, releasePublish: null, created: [] }
  const bin = 'curatorBookmarkRecycleBin', journal = 'curatorDormantRecycleJournal'
  const send = chrome.runtime.sendMessage.bind(chrome.runtime)
  qa.restoreRequests = []
  chrome.runtime.sendMessage = (message, ...args) => {
    if (message?.type !== 'backup:restore') return send(message, ...args)
    qa.restoreRequests.push(structuredClone(message))
    if (qa.loseRestoreReply && typeof args[0] === 'function') {
      qa.loseRestoreReply = false
      return send(message, response => { qa.lostReceipt = response; args[0]({ ok: false, error: 'QA: 已丢失后台回执' }) })
    }
    if (!qa.holdRestore) return send(message, ...args)
    qa.holdRestore = false
    qa.releaseRestore = () => { qa.releaseRestore = null; send(message, ...args) }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes[bin] || changes[journal])) qa.recycleChanges++
  })
  const read = chrome.storage.local.get.bind(chrome.storage.local)
  chrome.storage.local.get = (keys, ...args) => {
    if (!Array.isArray(keys) || !keys.includes(bin) || !keys.includes(journal) || typeof args[0] !== 'function') return read(keys, ...args)
    qa.viewReads++
    if (qa.failView) { qa.failView = false; throw new Error('QA: recycle view unavailable') }
    if (!qa.holdView) return read(keys, ...args)
    qa.holdView = false
    return read(keys, stored => { qa.releaseView = () => { qa.releaseView = null; args[0](stored) } })
  }
  const create = chrome.bookmarks.create.bind(chrome.bookmarks)
  chrome.bookmarks.create = (details, ...args) => { qa.created.push(details.url); return create(details, ...args) }
  const timers = new Set()
  let delivering = false
  for (const event of ['onMoved', 'onChanged', 'onCreated', 'onRemoved', 'onChildrenReordered']) {
    const channel = chrome.bookmarks[event], fire = channel.fire.bind(channel)
    channel.fire = args => { delivering = true; try { return fire(args) } finally { delivering = false } }
  }
  const schedule = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window)
  window.setTimeout = (fn, delay, ...args) => {
    if (!delivering || typeof fn !== 'function') return schedule(fn, delay, ...args)
    const timer = schedule(() => { try { fn(...args) } finally { timers.delete(timer); qa.refreshTimers = timers.size } }, delay)
    timers.add(timer); qa.refreshTimers = timers.size
    return timer
  }
  window.clearTimeout = timer => { timers.delete(timer); qa.refreshTimers = timers.size; cancel(timer) }
  const marked = new WeakSet()
  const put = IDBObjectStore.prototype.put
  const listen = IDBTransaction.prototype.addEventListener
  IDBObjectStore.prototype.put = function (value, ...args) {
    if (this.name === 'autoBackups' && value.kind === 'batch-delete') {
      qa.backupWrites++
      if (qa.armBackup) { marked.add(this.transaction); qa.armBackup = false; qa.heldBackup = value.backupId }
    }
    return put.call(this, value, ...args)
  }
  IDBTransaction.prototype.addEventListener = function (type, callback, ...args) {
    if (type !== 'complete' || !marked.has(this)) return listen.call(this, type, callback, ...args)
    marked.delete(this)
    return listen.call(this, type, event => {
      qa.releaseBackup = () => { qa.releaseBackup = null; callback.call(this, event) }
    }, ...args)
  }
  chrome.bookmarks.onMoved.addListener((id, info) => qa.moved.push([id, info.parentId]))
  chrome.bookmarks.onChanged.addListener((id, info) => qa.changed.push([id, info.url]))
  const get = chrome.bookmarks.get.bind(chrome.bookmarks)
  chrome.bookmarks.get = (id, ...args) => {
    if (typeof args[0] !== 'function' || !['A', 'B'].includes(id)) return get(id, ...args)
    qa.reads[id] = (qa.reads[id] ?? 0) + 1
    if (qa.failGet === id) { qa.failGet = ''; qa.failTree = true; throw new Error('QA: failed to read bookmark') }
    if (qa.holdLastRead === id && qa.reads[id] === 2) {
      qa.holdLastRead = ''
      return get(id, nodes => {
        qa.capturedParent = nodes[0].parentId
        qa.releaseRead = () => { qa.releaseRead = null; args[0](nodes) }
      })
    }
    return get(id, ...args)
  }
  const tree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
  chrome.bookmarks.getTree = (...args) => {
    qa.treeReads++
    if (qa.failTree) { qa.failTree = false; qa.treeDenials++; throw new Error('QA: independent tree read also failed') }
    return tree(...args)
  }
  const remove = chrome.bookmarks.remove.bind(chrome.bookmarks)
  chrome.bookmarks.remove = (id, ...args) => {
    qa.removes.push(id)
    if (qa.failRemove === id) { qa.failRemove = ''; throw new Error('QA: deletion refused') }
    return remove(id, ...args)
  }
  const set = chrome.storage.local.set.bind(chrome.storage.local)
  chrome.storage.local.set = (values, ...args) => {
    if (bin in values || journal in values) qa.recycleWrites++
    if (Array.isArray(values.curatorBookmarkRecycleBin)) {
      const ids = values.curatorBookmarkRecycleBin.map(entry => entry.bookmarkId)
      qa.binWrites.push(ids)
      if (qa.refusePublishes > 0 && ids.includes('B') && !ids.includes('A')) {
        qa.refusePublishes--; qa.refused++; throw new Error('QA: public recycle write rejected')
      }
      if (qa.holdPublish && ids.includes('B') && typeof args[0] === 'function') {
        qa.holdPublish = false
        qa.releasePublish = () => { qa.releasePublish = null; set(values, ...args) }
        return
      }
    }
    if (qa.refuseSeal && values.curatorDormantRecycleJournal?.some(stage => stage.phase === 'confirmed')) {
      qa.refuseSeal = false; qa.sealRefused++; throw new Error('QA: confirmation write rejected')
    }
    return set(values, ...args)
  }
}

async function seedTree(page, distinctNames) {
  await page.evaluate(({ name, binKey, journalKey, distinctNames }) => {
    if (chrome.runtime.getManifest().name !== name) throw new Error('Wrong QA extension')
    const dateAdded = Date.now() - 500 * 86400000
    const children = ['A', 'B'].map((id, index) => ({ id, index, parentId: 'old', title: 'QA ' + id, dateAdded, url: 'https://qa.invalid/old/' + id }))
    return chrome.storage.local.set({ 'curatorQa:bookmarkTree': { next: 100, tree: [{ id: '0', title: '', children: [
      { id: '1', parentId: '0', index: 0, folderType: 'bookmarks-bar', title: '书签栏', children: [
        { id: 'old', index: 0, parentId: '1', title: distinctNames ? '原目录' : '同名目录', children },
        { id: 'manual', index: 1, parentId: '1', title: distinctNames ? '手排目录' : '同名目录', children: [] }] },
      { id: '2', parentId: '0', index: 1, folderType: 'other', title: '其他书签', children: [] }] }] },
      [binKey]: [{ recycleId: 'keep', bookmarkId: 'previous', title: 'QA Previous', url: 'https://qa.invalid/previous', parentId: '1', deletedAt: 1 }], [journalKey]: [],
      curatorBookmarkOnboardingState: { version: 1, completed: true } })
  }, { name, binKey, journalKey, distinctNames })
}

async function state(page) {
  return page.evaluate(async ({ binKey, journalKey }) => {
    const rows = async id => (await chrome.bookmarks.getChildren(id)).map(node => ({ id: node.id, url: node.url, title: node.title, parent: node.parentId }))
    const [old, manual, stored] = await Promise.all([rows('old'), rows('manual'), chrome.storage.local.get([binKey, journalKey])])
    if (!Array.isArray(stored[binKey]) || !Array.isArray(stored[journalKey])) throw new Error('Could not read QA recycle state')
    return { old, manual, bin: stored[binKey].map(entry => ({ id: entry.bookmarkId, parent: entry.parentId, recycleId: entry.recycleId })),
      journal: stored[journalKey].map(batch => ({ phase: batch.phase, ids: batch.entries.map(entry => entry.bookmarkId) })) }
  }, { binKey, journalKey })
}

async function clickReady(page, selector, text = '') {
  await page.waitForFunction(({ selector, text }) => {
    const node = [...document.querySelectorAll(selector)].find(element => !text || element.innerText === text)
    if (!node || node.disabled || node.getAttribute('aria-disabled') === 'true' || window.qaDormant.refreshTimers) return false
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }, { selector, text })
  await page.click(text ? selector + ':has-text("' + text + '")' : selector)
}

async function select(page, id, checked = true) {
  const selector = box(id)
  await page.waitForSelector(selector)
  await clickReady(page, selector)
  await page.waitForFunction(({ selector, checked }) => document.querySelector(selector)?.getAttribute('aria-checked') === String(checked), { selector, checked })
}

async function relocate(page, seed, id) {
  await seed.evaluate(id => chrome.bookmarks.move(id, { parentId: 'manual' }), id)
  await page.waitForFunction(id => window.qaDormant.moved.some(([key, parent]) => key === id && parent === 'manual'), id)
}

const waitStatus = (page, text, canUndo) => page.waitForFunction(({ panel, status, text, canUndo }) => {
  const buttons = [...document.querySelectorAll(panel + ' button')]
  const undo = buttons.find(button => button.innerText === '撤销上次操作')
  return document.querySelector(status)?.innerText === text && undo?.disabled === !canUndo
    && buttons.some(button => button.innerText === '重新扫描' && !button.disabled)
}, { panel, status, text, canUndo })

async function activateWithKeyboard(page, root, label) {
  await page.waitForFunction(({ root, label }) => {
    const button = [...document.querySelectorAll(root + ' button')].find(node => node.innerText === label || node.getAttribute('aria-label') === label)
    if (!button || button.disabled || !button.getClientRects().length || window.qaDormant.refreshTimers) return false
    button.scrollIntoView({ block: 'center', behavior: 'instant' })
    button.focus({ preventScroll: true })
    return document.activeElement === button
  }, { root, label })
  await page.keyboard.press('Enter')
}

async function undoOne(page, seed, id, parent) {
  await activateWithKeyboard(page, panel, '撤销上次操作')
  await waitStatus(page, '已恢复 1 条书签。', false)
  const restored = await state(seed)
  assert.deepEqual(restored.bin.map(entry => entry.recycleId), ['keep'])
  const matching = restored[parent].filter(node => node.url === urlOf(id))
  assert.equal(matching.length, 1)
  assert.notEqual(matching[0].id, id)
  return restored
}

async function ready(page) {
  await page.waitForFunction(({ panel, selector }) => {
    const buttons = [...document.querySelectorAll(panel + ' button')]
    return document.querySelector(selector)?.getAttribute('aria-disabled') !== 'true'
      && Boolean(document.querySelector(selector)) && buttons.some(button => button.innerText === '重新扫描' && !button.disabled)
  }, { panel, selector: box('A') })
}

async function layout(page, screenshot) {
  const result = await page.evaluate(status => {
    const slot = document.querySelector(status)
    slot.scrollIntoView({ block: 'center', behavior: 'instant' })
    const bounds = slot.getBoundingClientRect()
    return { visible: bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth + 1,
      readable: slot.scrollWidth <= slot.clientWidth + 1 && (slot.scrollHeight <= slot.clientHeight + 1 || slot.tabIndex === 0),
      overflow: document.documentElement.scrollWidth > innerWidth + 1 }
  }, status)
  assert.deepEqual(result, { visible: true, readable: true, overflow: false })
  if (screenshot) await page.screenshot({ path: screenshot })
}

async function checkDeferred(page, seed, base, scenario, screenshot) {
  const memoryOnly = scenario === 'partial-memory'
  const live = scenario === 'partial-live'
  const previous = live ? [] : ['keep']
  await waitStatus(page, '已删除 1 条书签；' + skipped(1) + '；回收站记录尚未同步，存储恢复后可撤销已删除的条目。', true)
  const pending = await state(seed)
  assert.deepEqual(pending.old, [])
  assert.deepEqual(pending.manual.map(node => [node.id, node.url]), [['A', urlOf('A')]])
  assert.deepEqual(pending.bin.map(entry => entry.recycleId), previous)
  assert.deepEqual(pending.journal, [{ phase: memoryOnly ? 'prepared' : 'confirmed', ids: memoryOnly ? ['A', 'B'] : ['B'] }])
  const trace = await page.evaluate(() => ({ removes: window.qaDormant.removes, refused: window.qaDormant.refused,
    seal: window.qaDormant.sealRefused, exposedA: window.qaDormant.binWrites.some(ids => ids.includes('A')) }))
  assert.deepEqual(trace, { removes: ['B'], refused: 2, seal: Number(memoryOnly), exposedA: false })
  await seed.evaluate(() => chrome.bookmarks.update('A', { url: 'https://qa.invalid/edited-after-skip' }))
  await layout(page, scenario === 'partial-undo' && screenshot ? path.join(path.dirname(screenshot), 'r8-1-pending-390.png') : null)
  if (live) {
    const reader = await seed.evaluate(() => ({ changes: window.qaDormant.recycleChanges, writes: window.qaDormant.recycleWrites,
      text: document.querySelector('#recycle')?.innerText }))
    assert.equal(reader.writes, 0)
    await seed.waitForFunction(() => document.querySelectorAll('#recycle button[aria-label="恢复书签：QA B"]').length === 1
      && document.querySelector('#recycle').innerText.includes('重试同步'), null, { timeout: 5000 })
      .catch(() => { throw new Error('Confirmed B missing from already-open recycle page: ' + JSON.stringify(reader)) })
    assert.equal(await seed.evaluate(() => document.querySelectorAll('#recycle button[aria-label="恢复书签：QA A"]').length), 0)
    assert.equal(await seed.evaluate(() => window.qaDormant.recycleWrites), 0)
    const start = await seed.evaluate(() => window.qaDormant.viewReads)
    for (const revision of [1, 2, 3]) {
      await page.evaluate(async ({ key, revision }) => {
        const rows = (await chrome.storage.local.get(key))[key]
        await chrome.storage.local.set({ [key]: rows.map(row => ({ ...row, revision })) })
      }, { key: journalKey, revision })
      await seed.waitForFunction(count => window.qaDormant.viewReads >= count, start + revision)
    }
    assert.equal(await seed.evaluate(() => window.qaDormant.recycleWrites), 0)
    if (screenshot) await seed.screenshot({ path: path.join(path.dirname(screenshot), 'r8-1-live-390.png') })
    await activateWithKeyboard(seed, '#recycle', '重试同步')
    await seed.waitForFunction(count => window.qaDormant.refused === 1 && window.qaDormant.viewReads > count, start + 3)
    await seed.evaluate(() => { window.qaDormant.refusePublishes = 0; window.qaDormant.holdPublish = true })
    await activateWithKeyboard(seed, '#recycle', '重试同步')
    await seed.waitForFunction(() => Boolean(window.qaDormant.releasePublish))
    await activateWithKeyboard(seed, '#recycle', '重试同步')
    assert.equal(await seed.evaluate(() => window.qaDormant.recycleWrites), 2)
    await seed.evaluate(() => window.qaDormant.releasePublish())
    await page.waitForFunction(async key => !(await chrome.storage.local.get(key))[key].length, journalKey)
    await activateWithKeyboard(seed, '#recycle', '恢复书签：QA B')
    await seed.waitForFunction(() => document.querySelector('#recycle')?.innerText.includes('回收站为空'))
    assert.deepEqual(await seed.evaluate(() => window.qaDormant.created), [urlOf('B')])
  } else if (scenario === 'partial-reopen') {
    await page.goto(base + '/src/options/options.html?qa=new-document#general')
    await seed.goto(base + '/src/options/options.html?qa=reopen-bin#recycle')
    const restoreB = '#recycle button[aria-label="恢复书签：QA B"]'
    await seed.waitForSelector(restoreB)
    assert.equal(await seed.evaluate(() => Boolean(document.querySelector('#recycle button[aria-label="恢复书签：QA A"]'))), false)
    await page.waitForFunction(async key => (await chrome.storage.local.get(key))[key].some(row => row.bookmarkId === 'B'), binKey)
    assert.deepEqual((await state(page)).bin.filter(entry => entry.recycleId !== 'keep').map(entry => entry.id), ['B'])
    await activateWithKeyboard(seed, '#recycle', '恢复书签：QA B')
    await page.waitForFunction(async key => (await chrome.bookmarks.getChildren('old')).length === 1
      && (await chrome.storage.local.get(key))[key].every(row => row.recycleId === 'keep'), binKey)
  } else {
    if (memoryOnly) {
      await seed.goto(base + '/src/options/options.html?qa=unsealed#recycle')
      await seed.waitForSelector('#recycle button[aria-label="恢复书签：QA Previous"]')
      assert.equal(await seed.evaluate(() => Boolean(document.querySelector('#recycle [aria-label="恢复书签：QA A"], #recycle [aria-label="恢复书签：QA B"]'))), false)
    }
    await page.evaluate(() => { window.qaDormant.refusePublishes = 1 })
    await activateWithKeyboard(page, panel, '撤销上次操作')
    await waitStatus(page, '回收站记录尚未同步，未恢复任何书签。存储恢复后可再次撤销。', true)
    assert.deepEqual((await state(seed)).old, [])
    assert.deepEqual(await page.evaluate(() => window.qaDormant.removes), ['B'])
    await undoOne(page, seed, 'B', 'old')
    assert.deepEqual(await page.evaluate(() => window.qaDormant.removes), ['B'])
  }
  const restored = await state(seed)
  assert.deepEqual(restored.old.map(node => node.url), [urlOf('B')])
  assert.notEqual(restored.old[0].id, 'B')
  assert.deepEqual(restored.manual.map(node => [node.id, node.url]), [['A', 'https://qa.invalid/edited-after-skip']])
  assert.deepEqual(restored.bin.map(row => row.recycleId), previous)
  assert.deepEqual(restored.journal, [])
}

async function runCase(page, seed, base, scenario, width, screenshot) {
  const partial = scenario.startsWith('partial-')
  const beforeClick = scenario === 'refresh-bulk' || scenario === 'reselect'
  const onlyA = ['read-retry', 'reselect', 'last-read'].includes(scenario)
  await seedTree(seed, beforeClick)
  if (scenario === 'partial-live') {
    await seed.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
    await seed.goto(base + '/src/options/options.html?qa=already-open#recycle')
    await seed.waitForSelector('#recycle button[aria-label="恢复书签：QA Previous"]')
    await seed.evaluate(key => chrome.storage.local.set({ [key]: [] }), binKey)
    await seed.waitForFunction(() => document.querySelector('#recycle')?.innerText.includes('回收站为空'))
    await seed.evaluate(() => { window.qaDormant.refusePublishes = 100; window.qaDormant.recycleWrites = 0 })
  }
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.goto(base + '/src/options/options.html?qa=' + scenario + '#url-cleaner:dormant')
  await ready(page)
  if (scenario === 'all-moved') await clickReady(page, actionButtons, '全选当前页')
  else {
    await select(page, 'A')
    if (!onlyA && !beforeClick) await select(page, 'B')
  }
  if (beforeClick) {
    await relocate(page, seed, 'A')
    await page.waitForFunction(selector => document.querySelector(selector)?.closest('li')?.innerText.includes('手排目录'), box('A'))
    await ready(page)
    assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-checked'), box('A')), 'true')
    if (scenario === 'reselect') { await select(page, 'A', false); await select(page, 'A') }
    else await clickReady(page, actionButtons, '全选当前页')
  }
  for (const id of onlyA ? ['A'] : ['A', 'B']) {
    await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-checked') === 'true', box(id))
  }
  await page.evaluate(() => { window.qaDormant.armBackup = true })
  await clickReady(page, actionButtons, '移入回收站')
  await page.waitForFunction(() => window.qaDormant.heldBackup && typeof window.qaDormant.releaseBackup === 'function')
  assert.deepEqual(await page.evaluate(() => window.qaDormant.removes), [])
  const previous = scenario === 'partial-live' ? [] : ['keep']
  assert.deepEqual((await state(seed)).bin.map(row => row.recycleId), previous)
  if (scenario === 'mixed' || scenario === 'all-moved') await relocate(page, seed, 'A')
  if (scenario === 'all-moved') await relocate(page, seed, 'B')
  if (scenario === 'url-change') {
    await seed.evaluate(() => chrome.bookmarks.update('A', { url: 'https://qa.invalid/changed' }))
    await page.waitForFunction(() => window.qaDormant.changed.some(([id, url]) => id === 'A' && url === 'https://qa.invalid/changed'))
  }
  await page.evaluate(scenario => {
    const probe = window.qaDormant
    probe.reads = {}
    if (scenario === 'read-retry') probe.failGet = 'A'
    if (scenario === 'delete-denied') probe.failRemove = 'A'
    if (scenario === 'last-read' || scenario.startsWith('partial-')) probe.holdLastRead = 'A'
    if (scenario.startsWith('partial-')) { probe.refusePublishes = 2; probe.refuseSeal = scenario === 'partial-memory' }
    probe.releaseBackup()
  }, scenario)
  if (scenario === 'last-read' || partial) {
    await page.waitForFunction(() => typeof window.qaDormant.releaseRead === 'function')
    assert.equal(await page.evaluate(() => window.qaDormant.capturedParent), 'old')
    const prepared = await state(seed)
    assert.deepEqual(prepared.bin.map(row => row.recycleId), previous)
    assert.deepEqual(prepared.journal, [{ phase: 'prepared', ids: partial ? ['A', 'B'] : ['A'] }])
    assert.deepEqual(await page.evaluate(() => window.qaDormant.removes), [])
    await relocate(page, seed, 'A')
    await page.evaluate(() => window.qaDormant.releaseRead())
  }
  if (partial) { await checkDeferred(page, seed, base, scenario, screenshot); return }

  const removed = ['mixed', 'refresh-bulk', 'url-change', 'delete-denied'].includes(scenario) ? 'B' : scenario === 'reselect' ? 'A' : null
  const details = []
  if (removed) details.push(saved(1))
  if (scenario === 'read-retry') details.push('1 条读取失败，请重新扫描后再选')
  else if (scenario === 'delete-denied') details.push('1 条未能移入回收站')
  else if (scenario !== 'reselect') details.push(skipped(scenario === 'all-moved' ? 2 : 1))
  if (removed) details.push(undoHint)
  await waitStatus(page, details.join('；') + '。', Boolean(removed))
  const observed = await state(seed)
  const added = observed.bin.filter(row => row.recycleId !== 'keep')
  assert.ok(observed.bin.some(row => row.recycleId === 'keep'))
  assert.deepEqual(added.map(row => [row.id, row.parent]), removed ? [[removed, scenario === 'reselect' ? 'manual' : 'old']] : [])
  assert.deepEqual(await page.evaluate(() => window.qaDormant.removes), scenario === 'delete-denied' ? ['A', 'B'] : removed ? [removed] : [])
  if (['mixed','all-moved','last-read','refresh-bulk'].includes(scenario)) {
    assert.deepEqual(observed.manual.map(node => node.id), scenario === 'all-moved' ? ['A', 'B'] : ['A'])
    assert.equal(observed.manual[0].url, urlOf('A'))
    assert.deepEqual(observed.old.map(node => node.id), scenario === 'last-read' ? ['B'] : [])
    if (scenario !== 'last-read') assert.ok(await page.evaluate(() => window.qaDormant.binWrites.every(ids => !ids.includes('A'))))
  } else if (scenario === 'reselect') {
    assert.deepEqual(observed.manual, []); assert.deepEqual(observed.old.map(node => node.id), ['B'])
  } else {
    assert.deepEqual(observed.old.map(node => node.id), removed ? ['A'] : ['A', 'B'])
    assert.equal(observed.old[0].url, scenario === 'url-change' ? 'https://qa.invalid/changed' : urlOf('A'))
  }
  await layout(page, scenario === 'mixed' ? screenshot : null)
  if (removed) {
    const restored = await undoOne(page, seed, removed, scenario === 'reselect' ? 'manual' : 'old')
    if (scenario === 'mixed' || scenario === 'refresh-bulk') assert.deepEqual(restored.manual, observed.manual)
  }
  if (scenario === 'read-retry') {
    assert.equal(await page.evaluate(() => window.qaDormant.treeDenials), 1)
    const reads = await page.evaluate(() => window.qaDormant.treeReads)
    await activateWithKeyboard(page, panel, '重新扫描')
    await page.waitForFunction(before => window.qaDormant.treeReads > before, reads)
    await ready(page)
    await select(page, 'A')
    await clickReady(page, actionButtons, '移入回收站')
    await waitStatus(page, saved(1) + '；' + undoHint + '。', true)
    assert.deepEqual(await page.evaluate(() => window.qaDormant.removes), ['A'])
    assert.deepEqual((await state(seed)).bin.filter(row => row.recycleId !== 'keep').map(row => row.id), ['A'])
    await undoOne(page, seed, 'A', 'old')
  }
  assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
}

function recycleFixture() {
  const row = id => ({ recycleId: 'dormant-recycle-' + id, bookmarkId: id, title: 'QA ' + id, parentId: 'old', url: urlOf(id), deletedAt: 1 })
  const prepared = { id: 'fixture-prepared', phase: 'prepared', entries: [row('A')] }
  const confirmed = { id: 'fixture-confirmed', phase: 'confirmed', entries: [row('B')] }
  return { prepared, confirmed, deleted: row('B') }
}

async function checkLiveReads(page, seed, base, width) {
  await seed.goto(base + '/src/options/options.html?qa=other-writer#general')
  await seedTree(seed, false)
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.goto(base + '/src/options/options.html?qa=view-order#recycle')
  await page.waitForSelector('#recycle button[aria-label="恢复书签：QA Previous"]')
  const { prepared, confirmed, deleted } = recycleFixture()
  const trace = () => page.evaluate(() => ({ reads: window.qaDormant.viewReads, changes: window.qaDormant.recycleChanges, writes: window.qaDormant.recycleWrites }))
  const update = async values => {
    const { changes } = await trace()
    await seed.evaluate(values => chrome.storage.local.set(values), values)
    await page.waitForFunction(before => window.qaDormant.recycleChanges > before, changes)
  }
  const stopped = async values => {
    const { reads } = await trace()
    await page.evaluate(() => { window.qaDormant.holdView = true })
    await update(values)
    await page.waitForFunction(() => Boolean(window.qaDormant.releaseView))
    assert.equal((await trace()).reads, reads + 1)
    return reads
  }
  const matchRows = (ids, label) => page.waitForFunction(({ ids, label }) => {
    const root = document.querySelector('#recycle')
    if (!root?.innerText.includes(label)) return false
    const rows = [...root.querySelectorAll('article')].map(row => row.querySelector('strong')?.textContent)
    return JSON.stringify(rows) === JSON.stringify(ids.map(id => 'QA ' + id))
  }, { ids, label })
  const reads = await stopped({ [binKey]: [], [journalKey]: [prepared] })
  await update({ [journalKey]: [prepared, confirmed] })
  assert.equal((await trace()).reads, reads + 1)
  await page.evaluate(() => window.qaDormant.releaseView())
  await matchRows(['B'], '重试同步')
  assert.equal((await trace()).reads, reads + 2)
  await clickReady(page, '#recycle [role="checkbox"][aria-label="选择回收站书签：QA B"]')
  await page.waitForFunction(() => document.querySelector('#recycle [role="checkbox"]')?.getAttribute('aria-checked') === 'true')
  await page.evaluate(() => { window.qaDormant.failView = true })
  await update({ [binKey]: [{ ...deleted, restoringAt: 3 }], [journalKey]: [confirmed] })
  await matchRows(['B'], '重试读取')
  assert.equal(await page.evaluate(() => document.querySelector('#recycle [role="checkbox"]').getAttribute('aria-checked')), 'true')
  await activateWithKeyboard(page, '#recycle', '重试读取')
  await matchRows(['B'], '重试同步')
  const beforeClear = await stopped({ [binKey]: [], [journalKey]: [confirmed, prepared] })
  await update({ [journalKey]: [] })
  assert.equal((await trace()).reads, beforeClear + 1)
  await page.evaluate(() => window.qaDormant.releaseView())
  await matchRows([], '回收站为空')
  assert.equal((await trace()).reads, beforeClear + 2)
  assert.equal((await trace()).writes, 0)
}

async function checkBackupWarning(page, seed, base, config, scenario) {
  await seed.goto(base + '/src/options/options.html?qa=writer-' + scenario + '#general')
  await seedTree(seed, false)
  await seed.evaluate(() => chrome.bookmarks.remove('B'))
  const { prepared, confirmed } = recycleFixture()
  await seed.evaluate(values => chrome.storage.local.set(values), { [binKey]: [], [journalKey]: [prepared] })
  await page.goto(base + '/src/options/options.html?qa=confirm-' + scenario + '#backup')
  const exportBin = async file => {
    const pending = page.waitForEvent('download', { timeout: 15000 })
    await clickReady(page, 'button[aria-label="备份到文件"]')
    await (await pending).saveAs(file)
    const result = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(JSON.stringify(result).includes(journalKey), false)
    return result.storage.recycleBin.map(row => row.bookmarkId)
  }
  const file = path.join(config.root, 'empty-backup.json')
  assert.deepEqual(await exportBin(file), [])
  const impact = '[aria-label="完整恢复影响范围"]', restore = 'button[aria-label="从备份预览恢复全部可安全恢复的数据"]'
  const dialog = '[aria-labelledby="confirm-modal-title"]', count = '回收站（备份为空，将清空当前 1 条）'
  const importEmpty = async () => {
    await page.setInputFiles('input[aria-label="导入完整备份文件"]', [file])
    await page.waitForSelector(impact)
  }
  await importEmpty()
  assert.equal(await page.evaluate(selector => document.querySelector(selector).textContent.includes('空的回收站'), impact), true)
  const confirmedOnly = { [binKey]: [], [journalKey]: [prepared, confirmed] }
  if (scenario === 'backup-identities') {
    const other = { ...confirmed.entries[0], bookmarkId: 'C', recycleId: 'dormant-recycle-C', title: 'QA C', url: urlOf('C') }
    const keys = [binKey, journalKey, 'curatorBookmarkAutoBackupIndex', 'curatorBookmarkBackupRestoredAt']
    const readKeys = () => seed.evaluate(keys => chrome.storage.local.get(keys), keys)
    const accept = () => clickReady(page, dialog + ' button', '恢复全部可安全恢复的数据')
    await seed.evaluate(values => chrome.storage.local.set(values), { [binKey]: [other], [journalKey]: [prepared] })
    await clickReady(page, restore)
    await page.waitForFunction(text => document.querySelector('#confirm-modal-copy')?.textContent.includes(text), count)
    await seed.evaluate(values => chrome.storage.local.set(values), confirmedOnly)
    const current = await readKeys()
    await accept()
    await page.waitForFunction(text => { const copy = document.querySelector('#confirm-modal-copy')?.textContent; return copy?.includes('上次确认未执行') && copy.includes('即使条数相同') && copy.includes(text) }, count)
    assert.deepEqual(await readKeys(), current)
    await seed.evaluate(values => chrome.storage.local.set(values), { [binKey]: confirmed.entries, [journalKey]: [prepared] })
    await page.evaluate(() => { window.qaDormant.loseRestoreReply = true })
    await accept()
    await page.waitForFunction(() => window.qaDormant.lostReceipt?.ok && document.querySelector('#backup-restore-preview')?.closest('[role="dialog"]')?.textContent.includes('已丢失后台回执'))
    assert.deepEqual((await readKeys())[binKey], [])
    await seed.evaluate(values => chrome.storage.local.set(values), { [binKey]: [other] })
    const committed = await readKeys()
    assert.ok(committed.curatorBookmarkBackupRestoredAt > 0)
    const priorPoints = new Set((current.curatorBookmarkAutoBackupIndex ?? []).map(point => point.backupId))
    const newPoints = committed.curatorBookmarkAutoBackupIndex.filter(point => !priorPoints.has(point.backupId))
    assert.deepEqual(newPoints.map(point => point.kind), ['restore'])
    await clickReady(page, restore)
    await page.waitForFunction(text => document.querySelector('#confirm-modal-copy')?.textContent.includes(text), count)
    await accept()
    await page.waitForFunction(() => document.querySelector('#backup-restore-preview')?.closest('[role="dialog"]')?.textContent.includes('恢复完成'))
    const requests = await page.evaluate(() => window.qaDormant.restoreRequests)
    assert.deepEqual(requests.map(message => message.expectedRecycleIds), [[other.recycleId], ['dormant-recycle-B'], [other.recycleId]])
    assert.equal(requests[1].operationId, requests[2].operationId)
    assert.deepEqual(await readKeys(), committed)
    return
  }
  if (scenario === 'backup-stale' || scenario === 'backup-queued') {
    const keys = [binKey, journalKey, 'curatorBookmarkAutoBackupIndex']
    const before = await seed.evaluate(keys => chrome.storage.local.get(keys), keys)
    const accept = () => clickReady(page, dialog + ' button', '恢复全部可安全恢复的数据')
    await clickReady(page, restore)
    await page.waitForFunction(() => document.querySelector('#confirm-modal-copy')?.textContent.includes('空的回收站'))
    if (scenario === 'backup-queued') {
      await page.evaluate(() => { window.qaDormant.holdRestore = true })
      await accept()
      await page.waitForFunction(() => Boolean(window.qaDormant.releaseRestore))
    }
    await seed.evaluate(values => chrome.storage.local.set(values), confirmedOnly)
    if (scenario === 'backup-queued') await page.evaluate(() => window.qaDormant.releaseRestore())
    else await accept()
    await page.waitForFunction(async ({ key, count }) => document.querySelector('#confirm-modal-copy')?.textContent.includes(count)
      || (await chrome.storage.local.get(key))[key]?.length === 0, { key: journalKey, count })
    assert.deepEqual(await seed.evaluate(keys => chrome.storage.local.get(keys), keys), { ...before, ...confirmedOnly }, 'old confirmation may not clear B or publish a restore point')
    await page.waitForFunction(text => document.querySelector('#confirm-modal-copy')?.textContent.includes(text), count)
    assert.equal(await page.evaluate(() => window.qaDormant.restoreRequests.length), 1)
    if (config.screenshot && scenario === 'backup-stale') {
      await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        await Promise.allSettled(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished))
      })
      assert.equal(await page.evaluate(() => {
        const copy = document.querySelector('#confirm-modal-copy'), box = copy.getBoundingClientRect()
        return box.width > 0 && box.left >= 0 && box.right <= innerWidth && copy.scrollWidth <= copy.clientWidth + 1
      }), true)
      await page.screenshot({ path: path.join(path.dirname(config.screenshot), 'r8-1-reconfirm-390.png') })
    }
    assert.deepEqual(await page.evaluate(() => window.qaDormant.restoreRequests[0].expectedRecycleIds), [])
    await clickReady(page, dialog + ' button', '取消')
    assert.deepEqual(await seed.evaluate(keys => chrome.storage.local.get(keys), keys), { ...before, ...confirmedOnly })
    await clickReady(page, restore)
    await page.waitForFunction(text => document.querySelector('#confirm-modal-copy')?.textContent.includes(text), count)
    await accept()
    await seed.waitForFunction(async key => (await chrome.storage.local.get(key))[key]?.length === 0, journalKey)
    assert.deepEqual(await page.evaluate(() => window.qaDormant.restoreRequests.map(message => message.expectedRecycleIds)), [[], ['dormant-recycle-B']])
    await page.waitForFunction(() => document.querySelector('#backup-restore-preview')?.closest('[role="dialog"]')?.textContent.includes('恢复完成'))
    return
  }
  await seed.evaluate(values => chrome.storage.local.set(values), confirmedOnly)
  await clickReady(page, restore)
  await page.waitForFunction(text => document.querySelector('#confirm-modal-copy')?.textContent.includes(text), count)
  await clickReady(page, dialog + ' button', '取消')
  assert.deepEqual(await seed.evaluate(keys => chrome.storage.local.get(keys), [binKey, journalKey]), confirmedOnly)
  assert.equal(await page.evaluate(() => window.qaDormant.recycleWrites), 0)
  await clickReady(page, 'button[aria-label="关闭恢复预览"]')
  assert.deepEqual(await exportBin(path.join(config.root, 'confirmed-backup.json')), ['B'])
  await importEmpty()
  await page.waitForFunction(({ impact, count }) => document.querySelector(impact)?.textContent.includes(count), { impact, count })
  await clickReady(page, restore)
  await page.waitForFunction(text => document.querySelector('#confirm-modal-copy')?.textContent.includes(text), count)
  if (config.screenshot) {
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await Promise.allSettled(document.getAnimations().filter(effect => Number.isFinite(effect.effect?.getComputedTiming().endTime)).map(effect => effect.finished))
    })
    await page.screenshot({ path: path.join(path.dirname(config.screenshot), 'r8-1-clear-warning.png') })
  }
  await clickReady(page, dialog + ' button', '恢复全部可安全恢复的数据')
  await seed.waitForFunction(async keys => (await chrome.storage.local.get(keys))[keys[1]]?.length === 0, [binKey, journalKey])
  assert.deepEqual(await seed.evaluate(keys => chrome.storage.local.get(keys), [binKey, journalKey]), { [binKey]: [], [journalKey]: [] })
  await page.waitForFunction(() => document.querySelector('#backup-restore-preview')?.closest('[role="dialog"]')?.textContent.includes('恢复完成'))
  await page.goto(base + '/src/options/options.html?qa=after-full#recycle')
  await page.waitForFunction(() => document.querySelector('#recycle')?.innerText.includes('回收站为空'))
}

export async function checkDormantTrash(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const base = 'chrome-extension://' + id
  const seed = await task.newPage(), page = await task.newPage()
  let stage = 'seed'
  try {
    await seed.goto(base + '/src/options/options.html?qa=other#general')
    const cases = [['mixed',390], ['all-moved',768], ['url-change',1440], ['read-retry',390], ['delete-denied',768],
      ['last-read',1440], ['refresh-bulk',390], ['reselect',768], ['partial-undo',390], ['partial-reopen',768],
      ['partial-memory',1440], ['partial-live',390], ['live-reads',768], ['backup-warning',1440], ['backup-stale',390], ['backup-queued',768], ['backup-identities',1440]].filter(([scenario]) => !config.only || scenario === config.only)
    assert.ok(cases.length, 'Unknown test case')
    for (const [scenario, width] of cases) {
      stage = scenario
      if (scenario === 'live-reads') await checkLiveReads(page, seed, base, width)
      else if (scenario.startsWith('backup-')) {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await checkBackupWarning(page, seed, base, config, scenario)
      } else await runCase(page, seed, base, scenario, width, config.screenshot)
      assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
      console.log('R8-1:', scenario, width, 'verified')
    }
    return { cases: cases.map(([scenario]) => scenario), privateBookmarkTree: true, realBackup: true }
  } catch (error) {
    const context = await page.evaluate(({ panel, status }) => ({ status: document.querySelector(status)?.innerText,
      confirm: document.querySelector('#confirm-modal-copy')?.textContent, preview: document.querySelector('#backup-restore-preview')?.closest('[role="dialog"]')?.innerText?.slice(-450),
      held: Boolean(window.qaDormant?.releaseRestore), requests: window.qaDormant?.restoreRequests?.map(message => [message.operationId, message.expectedRecycleIds]),
      controls: [...document.querySelectorAll(panel + ' button')].map(button => [button.innerText, button.disabled]),
      checks: [...document.querySelectorAll(panel + ' [role="checkbox"]')].map(item => [item.getAttribute('aria-label'), item.getAttribute('aria-checked')]),
      removes: window.qaDormant?.removes, backup: window.qaDormant?.heldBackup, writes: window.qaDormant?.binWrites, errors: window.__curatorQa?.errors }), { panel, status })
    throw new Error(stage + ': ' + error.message + '; ' + JSON.stringify(context), { cause: error })
  } finally { await extensionCommand(task, management, 'Extensions.uninstall', { id }) }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'dormant-trash-'))
  const extension = await prepareIsolatedQaExtension({ name, root, entries: ['options'] })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + installDormantProbe.toString() + ')();\n')
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: name, scenarioFile: process.argv[1], exportName: 'checkDormantTrash',
    config: { extension, root, only: process.argv.includes('--case') ? process.argv[process.argv.indexOf('--case') + 1] : null,
      screenshot: process.argv.includes('--screenshots') ? path.join(parent, 'r8-1-mixed-390.png') : null } })
}
