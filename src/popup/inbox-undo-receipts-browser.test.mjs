import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { extensionCommand } from '../testing/ego-extension-command.mjs'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'

function observeWorkerMoves() {
  if (typeof document !== 'undefined') return
  if (chrome.runtime.getManifest().name !== 'Curator QA Inbox Receipts') throw new Error('Expected isolated inbox worker')
  let fault = null
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return
    if (msg?.type === 'qa:arm-inbox-fault') { fault = { id: msg.id, kind: msg.kind, hits: [] }; respond(true) }
    if (msg?.type === 'qa:read-inbox-fault') respond(fault?.hits || [])
  })
  function reply(promise, callback) {
    if (typeof callback !== 'function') return promise
    void promise.then(callback, error => {
      const previous = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError')
      Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: error.message } })
      try { callback(undefined) } finally {
        if (previous) Object.defineProperty(chrome.runtime, 'lastError', previous)
        else delete chrome.runtime.lastError
      }
    })
  }
  const get = chrome.bookmarks.get.bind(chrome.bookmarks)
  chrome.bookmarks.get = (id, callback) => {
    if (fault?.id === id && ['get', 'get-and-tree'].includes(fault.kind) && !fault.hits.includes('get')) {
      fault.hits.push('get')
      return reply(Promise.reject(new Error('QA 书签读取暂时失败')), callback)
    }
    return callback ? get(id, callback) : get(id)
  }
  const tree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
  chrome.bookmarks.getTree = callback => {
    if (fault?.hits.includes('get') && !fault.hits.includes('tree')) {
      fault.hits.push('tree')
      if (fault.kind === 'get-and-tree') return reply(Promise.reject(new Error('QA 独立读树失败')), callback)
    }
    return callback ? tree(callback) : tree()
  }
  const set = chrome.storage.local.set.bind(chrome.storage.local)
  chrome.storage.local.set = (payload, callback) => {
    const state = payload.curatorBookmarkInboxState
    if (state && fault && !fault.hits.includes('write') &&
        ((fault.kind === 'before-write' && !state.lastUndoMove) || (fault.kind === 'post-write' && fault.hits.includes('move')))) {
      fault.hits.push('write')
      return reply(Promise.reject(new Error('QA 回执写入失败')), callback)
    }
    return callback ? set(payload, callback) : set(payload)
  }
  const move = chrome.bookmarks.move.bind(chrome.bookmarks)
  chrome.bookmarks.move = (id, destination, callback) => {
    const perform = async () => {
      const stored = await chrome.storage.local.get(['qaInboxMoves', 'qaRefuseUndo'])
      await chrome.storage.local.set({ qaInboxMoves: [...(stored.qaInboxMoves || []), { id, parentId: destination.parentId }] })
      if (stored.qaRefuseUndo === id) {
        await chrome.storage.local.remove('qaRefuseUndo')
        throw new Error('QA 拒绝移动书签')
      }
      const node = await move(id, destination)
      if (fault?.id === id && ['before-write', 'post-write'].includes(fault.kind)) fault.hits.push('move')
      return node
    }
    return reply(perform(), callback)
  }
  if (chrome.notifications) chrome.notifications.create = (id, _options, callback) => {
    if (typeof callback === 'function') { queueMicrotask(() => callback(id)); return }
    return Promise.resolve(id)
  }
}

function observeInboxMessages() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Inbox Receipts') throw new Error('Expected isolated inbox page')
  const send = chrome.runtime.sendMessage.bind(chrome.runtime)
  const qa = window.qaInbox = { traffic: [], holdReview: false, release: null }
  chrome.runtime.sendMessage = (message, ...rest) => {
    if (!['inbox:review', 'inbox:undo-move', 'inbox:undo-last-move'].includes(message?.type) || rest.length) return send(message, ...rest)
    const record = { message: structuredClone(message) }
    qa.traffic.push(record)
    return send(message).then(reply => {
      record.reply = structuredClone(reply)
      if (qa.holdReview && message.type === 'inbox:review') {
        qa.holdReview = false
        return new Promise(resolve => { qa.release = () => { qa.release = null; resolve(reply) } })
      }
      return reply
    })
  }
}

async function seed(page, label) {
  return page.evaluate(async label => {
    const bar = (await chrome.bookmarks.getTree())[0].children[0]
    if (bar.title !== 'QA Bookmarks Bar' || chrome.runtime.getManifest().name !== 'Curator QA Inbox Receipts') throw new Error('QA bookmark isolation missing')
    const inbox = await chrome.bookmarks.create({ parentId: '1', title: '待整理 ' + label })
    const target = await chrome.bookmarks.create({ parentId: '1', title: '目标 ' + label })
    const make = key => chrome.bookmarks.create({ parentId: inbox.id, title: label + ' ' + key, url: 'https://inbox-qa.invalid/' + label + '/' + key })
    const first = await make('A'), second = await make('B'), now = Date.now()
    const items = [first, second].map((item, index) => ({ bookmarkId: item.id, captureId: 'cap-' + item.id, url: item.url,
      title: item.title, status: 'needs-review', inboxFolderId: inbox.id, originalParentId: inbox.id, recommendedFolderId: target.id,
      recommendedFolderPath: bar.title + ' / ' + target.title, createdAt: now - index, updatedAt: now }))
    await chrome.storage.local.set({ curatorBookmarkInboxSettings: { enabled: true, autoAnalyzeEnabled: false, notifyOnClassified: false },
      curatorBookmarkOnboardingState: { completed: true }, curatorBookmarkNewTabModuleSettings: { version: 2, digest: true, placement: { digest: 'above' } },
      curatorBookmarkNewTabFolderSettings: { browseMode: 'expanded', sourceIds: ['2'] },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkInboxState: { version: 1, folderId: inbox.id, items }, qaInboxMoves: [] })
    return { first, second, inbox: inbox.id, target: target.id }
  }, label)
}

const activityRoot = surface => surface === 'options' ? '[data-toast-id^="options-undo-"]:not([data-ending-style])' : surface === 'newtab' ? '#newtab-inbox-popover' : '#popup-activity'
const undoButton = (surface, retry = false) => {
  // The options toast renders its text inside StableLabel.
  if (surface === 'options') return activityRoot(surface) + ' button:enabled:has-text("撤销")'
  const label = retry ? '重试撤销' : '撤销'
  return activityRoot(surface) + (['popup', 'sidepanel'].includes(surface) ? ' #popup-activity-action' : ' button') + ':text-is("' + label + '")'
}
const moveButton = (surface, item) => surface === 'options' ? 'article:has(a[href="' + item.url + '"]) button[data-variant="primary"]'
  : surface === 'newtab' ? '[data-digest-inbox-row="' + item.id + '"] [data-digest-inbox-action="accept"]'
    : '[data-popup-inbox-row="' + item.id + '"] [data-popup-inbox-action="accept"]'

async function openSurface(page, base, surface, tag) {
  const width = { options: 1100, popup: 800, sidepanel: 390, newtab: 1440 }[surface]
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: surface === 'popup' ? 600 : 900, deviceScaleFactor: 1, mobile: false })
  await page.goto(base + '/src/' + surface + '/' + surface + '.html?qa=' + tag + (surface === 'options' ? '#inbox' : ''))
  if (surface === 'newtab') {
    await page.waitForSelector('#newtab-inbox-trigger')
    await page.click('#newtab-inbox-trigger')
    await page.waitForSelector('#newtab-inbox-tab-inbox')
    await page.click('#newtab-inbox-tab-inbox')
  }
  if (surface === 'popup' || surface === 'sidepanel') { await page.waitForSelector('#popup-inbox-toggle'); await page.click('#popup-inbox-toggle') }
}

const readState = (page, data) => page.evaluate(async ({ first, second }) => {
  const saved = await chrome.storage.local.get(['curatorBookmarkInboxState', 'qaInboxMoves'])
  const parents = await Promise.all([first.id, second.id].map(async id => (await chrome.bookmarks.get(id))[0].parentId))
  return { parents, slot: saved.curatorBookmarkInboxState.lastUndoMove ?? null, calls: saved.qaInboxMoves }
}, data)

async function review(page, surface, item, held = false) {
  const before = await page.evaluate(held => { window.qaInbox.holdReview = held; return window.qaInbox.traffic.length }, held)
  await page.waitForSelector(moveButton(surface, item) + ':enabled')
  await page.click(moveButton(surface, item))
  await page.waitForFunction(({ before, id }) => window.qaInbox.traffic.slice(before).some(entry => entry.message.type === 'inbox:review' && entry.message.bookmarkId === id && entry.reply), { before, id: item.id })
  const reply = await page.evaluate(before => window.qaInbox.traffic.slice(before).find(entry => entry.message.type === 'inbox:review').reply, before)
  assert.equal(reply.ok, true, JSON.stringify(reply))
  assert.ok(reply.result.undo?.moveId)
  if (!held) {
    if (['popup', 'sidepanel'].includes(surface) && await page.evaluate(() => Boolean(document.querySelector('#popup-inbox-close')?.getClientRects().length))) await page.click('#popup-inbox-close')
    await page.waitForSelector(undoButton(surface))
  }
  return reply.result.undo.moveId
}

async function undo(page, surface, moveId, options = {}) {
  const before = await page.evaluate(() => window.qaInbox.traffic.length)
  const button = options.latest ? 'loc=role:button[name="撤销最近一次移动"]' : undoButton(surface, options.retry)
  if (surface === 'newtab') await page.evaluate(() => document.querySelector('#newtab-inbox-popover')?.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await page.waitForSelector(button)
  await page.click(button)
  await page.waitForFunction(before => window.qaInbox.traffic.slice(before).some(entry => entry.message.type.startsWith('inbox:undo-') && entry.reply), before)
  const step = await page.evaluate(before => window.qaInbox.traffic.slice(before).find(entry => entry.message.type.startsWith('inbox:undo-')), before)
  assert.deepEqual(step.message, options.latest ? { type: 'inbox:undo-last-move' } : { type: 'inbox:undo-move', moveId })
  assert.equal(step.reply.ok, !options.error, JSON.stringify(step.reply))
  if (options.error) {
    assert.ok(step.reply.error.includes(options.error), step.reply.error)
    await page.waitForFunction(({ root, error }) => [...document.querySelectorAll(root)].some(node => node.getClientRects().length && node.innerText.includes(error)), { root: activityRoot(surface), error: options.error })
  }
  return step.reply
}

async function verifyUndoFaults(control, owner, base) {
  const arm = (id, kind) => control.evaluate(({ id, kind }) => chrome.runtime.sendMessage({ type: 'qa:arm-inbox-fault', id, kind }), { id, kind })
  const hits = () => control.evaluate(() => chrome.runtime.sendMessage({ type: 'qa:read-inbox-fault' }))
  for (const kind of ['post-write', 'before-write', 'get-and-tree', 'get', 'blank-scoped', 'blank-latest']) {
    const sample = await seed(control, kind)
    await openSurface(owner, base, 'options', kind)
    const moveId = await review(owner, 'options', sample.first, true)
    const before = await readState(control, sample)
    assert.equal(before.slot.moveId, moveId)
    assert.equal(await arm(sample.first.id, kind), true)
    if (kind.startsWith('blank-')) await control.evaluate(async id => {
      await chrome.bookmarks.update(id, { title: '   ' })
      if ((await chrome.bookmarks.get(id))[0].title !== '   ') throw new Error('QA blank title not installed')
    }, sample.first.id)
    await owner.evaluate(() => window.qaInbox.release())
    if (kind === 'post-write') {
      await undo(owner, 'options', moveId, { error: '书签已移回原目录' })
      const moved = await readState(control, sample)
      assert.equal(moved.parents[0], sample.inbox)
      assert.deepEqual(await hits(), ['move', 'write'])
      await control.evaluate(({ first, target }) => chrome.bookmarks.move(first.id, { parentId: target }), sample)
      const replay = await control.evaluate(async moveId => {
        const latest = await chrome.runtime.sendMessage({ type: 'inbox:undo-last-move' })
        const scoped = await chrome.runtime.sendMessage({ type: 'inbox:undo-move', moveId })
        return [latest, scoped]
      }, moveId)
      const final = await readState(control, sample)
      assert.deepEqual(final.calls.slice(before.calls.length), [{ id: sample.first.id, parentId: sample.inbox }], 'manual reposition must not rearm a spent receipt')
      assert.equal(final.parents[0], sample.target)
      assert.equal(moved.slot, null)
      assert.ok(replay.every(result => result.ok === false && result.undoUnavailable === true))
    } else if (kind === 'before-write' || kind === 'get-and-tree') {
      const failed = await undo(owner, 'options', moveId, { error: kind === 'before-write' ? 'QA 回执写入失败' : '无法确认书签是否存在' })
      assert.notEqual(failed.undoUnavailable, true)
      assert.deepEqual(await readState(control, sample), before)
      assert.deepEqual(await hits(), kind === 'before-write' ? ['write'] : ['get', 'tree'])
      await undo(owner, 'options', moveId, { retry: true })
    } else {
      const success = await undo(owner, 'options', moveId, { latest: kind === 'blank-latest' })
      if (kind === 'get') assert.deepEqual(await hits(), ['get', 'tree'])
      else assert.equal(success.result.title, '未命名网页')
    }
    if (kind !== 'post-write') {
      const after = await readState(control, sample)
      assert.equal(after.slot, null)
      assert.equal(after.parents[0], sample.inbox)
      assert.deepEqual(after.calls.slice(before.calls.length), [{ id: sample.first.id, parentId: sample.inbox }])
    }
  }
}

export async function checkInboxReceipts(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const base = 'chrome-extension://' + id
  let stage = 'setup', owner, other
  try {
    const control = await task.newPage()
    await control.goto(base + '/qa-inbox-seed.html')
    owner = await task.newPage()
    other = await task.newPage()
    const surfaces = ['options', 'popup', 'sidepanel', 'newtab']
    for (const surface of surfaces) {
      stage = surface + ' move A then B'
      const data = await seed(control, surface)
      await openSurface(other, base, 'options', 'B-' + surface)
      await openSurface(owner, base, surface, 'A-' + surface)
      await other.waitForSelector(moveButton('options', data.second) + ':enabled')
      const moveA = await review(owner, surface, data.first)
      // The second window must finish removing A before clicking B in its new position.
      await other.waitForSelector(moveButton('options', data.first), { state: 'detached' })
      const moveB = await review(other, 'options', data.second, true)
      assert.notEqual(moveA, moveB)
      const before = await readState(control, data)
      assert.equal(before.slot.moveId, moveB)
      assert.deepEqual(before.parents, [data.target, data.target])
      stage = surface + ' stale undo'
      await undo(owner, surface, moveA, { error: '这次移动已失效' })
      assert.deepEqual(await readState(control, data), before, 'old action must make zero move calls and preserve B slot')
      if (config.screenshots) await owner.screenshot({ path: path.join(config.screenshots, surface + '-expired.png') })
      await other.evaluate(() => window.qaInbox.release())
      await undo(other, 'options', moveB)
      const afterB = await readState(control, data)
      assert.deepEqual(afterB.parents, [data.target, data.inbox])
      assert.equal(afterB.slot, null)
      assert.deepEqual(afterB.calls.slice(before.calls.length), [{ id: data.second.id, parentId: data.inbox }])

      stage = surface + ' retry the same failed move'
      await openSurface(owner, base, surface, 'retry-' + surface)
      const retryId = await review(owner, surface, data.second)
      await control.evaluate(id => chrome.storage.local.set({ qaRefuseUndo: id }), data.second.id)
      await undo(owner, surface, retryId, { error: 'QA 拒绝移动书签' })
      const failed = await readState(control, data)
      assert.equal(failed.slot.moveId, retryId)
      assert.equal(failed.parents[1], data.target)
      await undo(owner, surface, retryId, { retry: true })
      const recovered = await readState(control, data)
      assert.deepEqual(recovered.parents, [data.target, data.inbox])
      assert.equal(recovered.slot, null)
      assert.deepEqual(recovered.calls.slice(failed.calls.length), [{ id: data.second.id, parentId: data.inbox }])
      for (const page of [owner, other]) assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
    }

    stage = 'same bookmark, old review reply delivered after a second move'
    const data = await seed(control, 'same-bookmark')
    await openSurface(other, base, 'options', 'same-B')
    await openSurface(owner, base, 'options', 'same-A')
    const oldId = await review(owner, 'options', data.first, true)
    await undo(other, 'options', null, { latest: true })
    const newId = await review(other, 'options', data.first, true)
    assert.notEqual(oldId, newId)
    const current = await readState(control, data)
    assert.equal(current.slot.moveId, newId)
    await owner.evaluate(() => window.qaInbox.release())
    await undo(owner, 'options', oldId, { error: '这次移动已失效' })
    assert.deepEqual(await readState(control, data), current)
    const missing = await control.evaluate(() => chrome.runtime.sendMessage({ type: 'inbox:undo-move' }))
    assert.ok(!missing.ok && missing.undoUnavailable, 'a malformed scoped message cannot fall through to latest')
    assert.deepEqual(await readState(control, data), current)
    await other.evaluate(() => window.qaInbox.release())
    await undo(other, 'options', newId)
    assert.equal((await readState(control, data)).parents[0], data.inbox)
    for (const change of ['expired', 'manual']) {
      stage = change + ' after the move'
      const sample = await seed(control, change)
      await openSurface(owner, base, 'options', change)
      const receipt = await review(owner, 'options', sample.first)
      await control.evaluate(async ({ change, id }) => {
        if (change === 'manual') { await chrome.bookmarks.move(id, { parentId: '2' }); return }
        const key = 'curatorBookmarkInboxState'
        const state = (await chrome.storage.local.get(key))[key]
        await chrome.storage.local.set({ [key]: { ...state, lastUndoMove: { ...state.lastUndoMove, expiresAt: Date.now() - 1 } } })
      }, { change, id: sample.first.id })
      const before = await readState(control, sample)
      await undo(owner, 'options', receipt, { error: change === 'expired' ? '这次移动已失效' : '已保留当前整理结果' })
      const after = await readState(control, sample)
      assert.deepEqual(after.calls, before.calls)
      assert.deepEqual(after.parents, [change === 'expired' ? sample.target : '2', sample.inbox])
    }
    stage = 'undo storage, lookup and blank-title boundaries'
    await verifyUndoFaults(control, owner, base)
    return { surfaces, staleMoveCalls: 0, matchingUndoCalls: 1, retriesBound: true, sameBookmarkLateReceipt: true,
      explicitGlobalUndo: true, expiredAndManualPreserved: true, postWriteReplay: false, readFailureRetry: true, blankTitlesSafe: true }
  } catch (error) {
    const inspect = page => page?.evaluate(() => ({ text: document.body.innerText.slice(-1400), traffic: window.qaInbox?.traffic.slice(-3) }))
    throw new Error(stage + ': ' + error.message + '; ' + JSON.stringify([await inspect(owner), await inspect(other)]), { cause: error })
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'inbox-undo-receipts-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Inbox Receipts', root, entries: ['options', 'popup', 'sidepanel', 'newtab'] })
  await appendFile(path.join(extension, 'qa-bookmarks.js'), '\n;(' + observeWorkerMoves.toString() + ')();\n')
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + observeInboxMessages.toString() + ')();\n')
  await writeFile(path.join(extension, 'qa-inbox-seed.html'), '<!doctype html><meta charset="utf-8"><script src="/qa-bookmarks.js"></script><title>QA inbox seed</title>')
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r7-2-views') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Inbox Receipts', scenarioFile: process.argv[1],
    exportName: 'checkInboxReceipts', config: { extension, screenshots } })
}
