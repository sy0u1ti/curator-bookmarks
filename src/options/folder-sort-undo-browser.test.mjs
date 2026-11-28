import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const name = 'Curator QA Folder Sort Undo'
const panel = '#url-folder-sort-panel'
const status = panel + ' .curator-status-message-live'
const sortButton = panel + ' button:has-text("一键排序")'
const undoButton = panel + ' button:has-text("撤销本次排序")'
const expected = (folder, letters) => [...letters].map(letter => folder + '-' + letter)
const orders = page => page.evaluate(async () => Promise.all(['1', '2'].map(async id =>
  (await chrome.bookmarks.getChildren(id)).map(node => node.id))))

async function seedTree(page, single, firstOrder) {
  await page.evaluate(({ name, single, firstOrder }) => {
    if (chrome.runtime.getManifest().name !== name) throw new Error('Wrong QA extension')
    const roots = ['1', '2'].map((id, index) => ({ id, title: index ? '测试目录二' : '测试目录一',
      folderType: index ? 'other' : 'bookmarks-bar', parentId: '0', index,
      children: [...(id === '1' ? firstOrder : single ? 'PQ' : 'CAB')].map((letter, index) => ({ id: id + '-' + letter, parentId: id, index,
        title: letter, url: 'https://qa.invalid/' + id + letter })) }))
    return chrome.storage.local.set({ 'curatorQa:bookmarkTree': { next: 100, tree: [{ id: '0', title: '', children: roots }] },
      curatorBookmarkOnboardingState: { version: 1, completed: true } })
  }, { name, single, firstOrder })
}

async function installProbe(page) {
  await page.evaluate(() => {
    const qa = window.qaSort = { reads: [], moves: [], attempts: [], failRead: '', failMove: '',
      holdRead: '', captured: [], release: null, damage: null, refreshTimers: 0, readFailures: 0,
      captureListeners: false, tracked: 0, moveEvents: 0, lastMove: '', holdMove: '', releaseMove: null,
      delayNotices: false, pendingNotices: 0, releaseCallback: null }
    const notices = []
    window.releaseSortNotices = () => {
      qa.delayNotices = false
      for (const notify of notices.splice(0)) notify()
      qa.pendingNotices = 0
    }
    const retained = new Set()
    const moveEvent = chrome.bookmarks.onMoved
    const add = moveEvent.addListener.bind(moveEvent)
    const remove = moveEvent.removeListener.bind(moveEvent)
    moveEvent.addListener = fn => { if (qa.captureListeners) retained.add(fn); qa.tracked = retained.size; return add(fn) }
    moveEvent.removeListener = fn => { retained.delete(fn); qa.tracked = retained.size; return remove(fn) }
    const timers = new Set()
    let notifying = false
    for (const name of ['onCreated', 'onMoved', 'onRemoved', 'onChildrenReordered']) {
      const event = chrome.bookmarks[name]
      const fire = event.fire.bind(event)
      event.fire = args => {
        const deliver = () => {
          if (name === 'onMoved') { qa.moveEvents++; qa.lastMove = args[0] }
          notifying = true; try { return fire(args) } finally { notifying = false }
        }
        if (name === 'onMoved' && qa.holdMove === args[0]) {
          qa.holdMove = ''; qa.releaseMove = () => { qa.releaseMove = null; return deliver() }; return
        }
        if (name === 'onMoved' && qa.delayNotices) { notices.push(deliver); qa.pendingNotices = notices.length; return }
        return deliver()
      }
    }
    const schedule = window.setTimeout.bind(window)
    const cancel = window.clearTimeout.bind(window)
    window.setTimeout = (callback, delay, ...args) => {
      if (!notifying || typeof callback !== 'function') return schedule(callback, delay, ...args)
      const timer = schedule(() => {
        try { callback(...args) } finally { timers.delete(timer); qa.refreshTimers = timers.size }
      }, delay)
      timers.add(timer); qa.refreshTimers = timers.size
      return timer
    }
    window.clearTimeout = timer => { timers.delete(timer); qa.refreshTimers = timers.size; cancel(timer) }
    const read = chrome.bookmarks.getChildren.bind(chrome.bookmarks)
    const move = chrome.bookmarks.move.bind(chrome.bookmarks)
    chrome.bookmarks.getChildren = (id, ...args) => {
      qa.reads.push(id)
      if (qa.failRead === id) {
        if (qa.readFailures > 1) qa.readFailures--; else { qa.failRead = ''; qa.readFailures = 0 }
        throw new Error('QA: directory read failed')
      }
      if (qa.holdRead === id && typeof args[0] === 'function') {
        qa.holdRead = ''
        return read(id, nodes => {
          qa.captured = nodes.map(node => node.id)
          qa.release = () => { qa.release = null; args[0](nodes) }
        })
      }
      return read(id, ...args)
    }
    chrome.bookmarks.move = (id, dest, callback) => {
      qa.attempts.push(id)
      if (qa.failMove === id) { qa.failMove = ''; throw new Error('QA: sibling move failed') }
      const damage = !qa.damage?.id || qa.damage.id === id ? qa.damage : null
      if (damage?.notice === 'after-proof') qa.delayNotices = true
      const deliver = node => {
        if (damage?.unverifiable) {
          qa.failRead = '1'; qa.readFailures = damage.failures ?? 1; qa.captureListeners = true; qa.damage = null
        }
        if (damage?.stall) {
          qa.holdRead = '1'; qa.damage = null
          if (damage.stall === 'fallback') { qa.failRead = '1'; qa.readFailures = 1 }
        }
        if (damage?.kind === 'rejected') {
          const descriptor = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError')
          Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: 'QA: native move rejected' } })
          try { callback(undefined) } finally {
            if (descriptor) Object.defineProperty(chrome.runtime, 'lastError', descriptor)
            else delete chrome.runtime.lastError
          }
        } else callback(!damage || damage.kind === 'valid' ? node : damage.kind === 'absent' ? undefined : { id: 'wrong-id', parentId: '1', index: 0, title: 'QA' })
        if (damage?.stall || damage?.holdCallback) qa.delivered = { id, kind: damage.kind }
      }
      const handBack = node => {
        if (!damage?.holdCallback) return deliver(node)
        qa.releaseCallback = () => { qa.releaseCallback = null; deliver(node) }
      }
      if (damage && !damage.perform) { queueMicrotask(() => handBack(undefined)); return }
      const awaitNotice = damage?.notice === 'before-reply' && qa.holdMove !== id
      let noticed = !awaitNotice
      let delayed
      const onNotice = movedId => {
        if (movedId !== id) return
        moveEvent.removeListener(onNotice); noticed = true; delayed?.()
      }
      if (awaitNotice) moveEvent.addListener(onNotice)
      return move(id, dest, node => {
        if (chrome.runtime.lastError) { if (awaitNotice) moveEvent.removeListener(onNotice); callback(undefined); return }
        qa.moves.push({ id, destination: dest, parent: node.parentId })
        if (noticed) handBack(node); else delayed = () => handBack(node)
      })
    }
  })
}

async function settled(page, text, remaining) {
  await page.waitForFunction(({ panel, status, text, remaining }) => {
    const buttons = [...document.querySelectorAll(panel + ' button')]
    const undo = buttons.find(button => button.innerText.includes('撤销本次排序'))
    return document.querySelector(status)?.innerText === text
      && buttons.some(button => button.innerText === '重新扫描' && !button.disabled)
      && (remaining ? undo?.innerText === '撤销本次排序 (' + remaining + ')' && !undo.disabled : !undo)
  }, { panel, status, text, remaining })
}

const handSort = (seed, folder) => seed.evaluate(id => chrome.bookmarks.move(id + '-B', { parentId: id, index: 0 }), folder)
const addNew = seed => seed.evaluate(async () => (await chrome.bookmarks.create({ parentId: '2', index: 1,
  title: '新增书签', url: 'https://qa.invalid/added' })).id)
const probe = page => page.evaluate(() => window.qaSort)

async function activateUndo(page, keyboard = false) {
  await page.evaluate(panel => [...document.querySelectorAll(panel + ' button')]
    .find(button => button.innerText.includes('撤销本次排序'))?.scrollIntoView({ block: 'center', behavior: 'instant' }), panel)
  await page.waitForFunction(panel => {
    const button = [...document.querySelectorAll(panel + ' button')].find(item => item.innerText.includes('撤销本次排序'))
    if (!button || button.disabled || window.qaSort.refreshTimers) return false
    const rect = button.getBoundingClientRect()
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button
  }, panel)
  if (keyboard) await page.press(undoButton, 'Enter')
  else await page.click(undoButton)
}

async function checkLateSnapshot(page, seed, scenario) {
  await page.evaluate(() => { window.qaSort.holdRead = '1' })
  await activateUndo(page)
  await page.waitForFunction(() => typeof window.qaSort.release === 'function')
  assert.deepEqual(await page.evaluate(() => window.qaSort.captured), expected('1', 'ABC'))
  let added
  if (scenario === 'late-reorder') await handSort(seed, '1')
  if (scenario === 'late-transfer') await seed.evaluate(() => chrome.bookmarks.move('1-C', { parentId: '2', index: 1 }))
  if (scenario === 'late-insertion') added = await seed.evaluate(async () => (await chrome.bookmarks.create({ parentId: '1', index: 1,
    title: '后来插入', url: 'https://qa.invalid/late' })).id)
  const before = await orders(seed)
  assert.deepEqual(await page.evaluate(() => window.qaSort.attempts), [])
  await page.evaluate(() => window.qaSort.release())
  if (added) {
    await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    assert.deepEqual(before[0], ['1-A', added, '1-B', '1-C'])
    assert.deepEqual(await orders(seed), [['1-C', added, '1-A', '1-B'], expected('2', 'PQ')])
    assert.ok((await probe(page)).moves.every(move => move.parent === '1' && move.id !== added))
  } else {
    await settled(page, scenario === 'late-transfer' ? '目录顺序已与排序前一致，无需恢复。' : '已保留后来调整的目录：1 个。', 0)
    assert.deepEqual(before, scenario === 'late-transfer' ? [expected('1', 'AB'), ['2-P', '1-C', '2-Q']] : [expected('1', 'BAC'), expected('2', 'PQ')])
    assert.deepEqual(await orders(seed), before)
    assert.deepEqual((await probe(page)).attempts, [])
  }
}

async function releaseAfterProof(page, count) {
  await page.waitForFunction(count => window.qaSort.pendingNotices === count, count)
  await page.evaluate(() => window.releaseSortNotices())
}

async function checkReceipts(page, seed, phase, perform) {
  await page.evaluate(perform => { window.qaSort.damage = { perform, kind: perform ? 'wrong' : 'absent', notice: perform ? 'after-proof' : undefined } }, perform)
  if (phase === 'apply') await page.click(sortButton)
  else await activateUndo(page)
  if (phase === 'apply') {
    if (perform) {
      await page.waitForFunction(status => document.querySelector(status)?.innerText.startsWith('已完成排序：'), status)
      assert.deepEqual((await probe(page)).moves.map(move => move.id), ['1-A', '1-B'])
      assert.deepEqual(await orders(seed), [expected('1', 'ABC'), expected('2', 'PQ')])
      await releaseAfterProof(page, 2)
      await page.evaluate(() => { window.qaSort.damage = null })
      await activateUndo(page)
      await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    } else {
      await settled(page, '已调整 0 个文件夹（移动 0 项），另有 2 项调整失败。', 0)
      assert.deepEqual((await probe(page)).moves, [])
    }
  } else {
    if (!perform) {
      await settled(page, '1 个目录未能恢复完成，可点击撤销重试。', 1)
      assert.deepEqual(await orders(seed), [expected('1', 'ABC'), expected('2', 'PQ')])
      assert.deepEqual((await probe(page)).moves, [])
      await page.evaluate(() => { window.qaSort.damage = null })
      await activateUndo(page, true)
    }
    await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    if (perform) await releaseAfterProof(page, 1)
    assert.deepEqual((await probe(page)).moves.map(move => move.id), ['1-C'])
  }
  assert.deepEqual(await orders(seed), [expected('1', 'CAB'), expected('2', 'PQ')])
}

async function checkUnverifiedApply(page, seed, perform, screenshot) {
  await page.evaluate(perform => { window.qaSort.damage = { perform, kind: 'absent', unverifiable: true, notice: perform ? 'after-proof' : undefined } }, perform)
  await page.click(sortButton)
  await settled(page, '已确认移动 0 项；1 个目录的移动结果未能核实，可点击撤销重新核对。', 1)
  await checkFeedbackLayout(page, screenshot && !perform ? path.join(path.dirname(screenshot), 'r7-4-unconfirmed-390.png') : null)
  assert.deepEqual((await probe(page)).attempts, ['1-A'])
  assert.deepEqual(await orders(seed), [expected('1', perform ? 'ACB' : 'CAB'), expected('2', 'PQ')])
  if (perform) await releaseAfterProof(page, 1)
  await activateUndo(page, true)
  await settled(page, perform ? '已恢复 1 个目录的原始顺序。' : '目录顺序已与排序前一致，无需恢复。', 0)
  assert.deepEqual((await probe(page)).attempts, perform ? ['1-A', '1-C'] : ['1-A'])
  assert.deepEqual(await orders(seed), [expected('1', 'CAB'), expected('2', 'PQ')])
}

async function armUncertainStep(page, perform, failures = 1, hold = false) {
  await page.evaluate(({ perform, failures, hold }) => {
    if (hold) window.qaSort.holdMove = '1-A'
    window.qaSort.damage = { perform, kind: 'absent', unverifiable: true, failures, notice: perform && !hold ? 'after-proof' : undefined }
  }, { perform, failures, hold })
}

async function capturePending(page, message) {
  await settled(page, message, 1)
  await page.waitForFunction(() => window.qaSort.tracked === 1)
  await page.evaluate(() => { window.qaSort.captureListeners = false })
}

async function manualMove(page, seed, id, index) {
  const events = await page.evaluate(() => window.qaSort.moveEvents)
  await seed.evaluate(({ id, index }) => chrome.bookmarks.move(id, { parentId: '1', index }), { id, index })
  await page.waitForFunction(({ events, id }) => window.qaSort.moveEvents > events && window.qaSort.lastMove === id, { events, id })
}

async function checkApplyOwnership(page, seed, scenario, screenshot) {
  const unknown = scenario.startsWith('proof-unknown-')
  const performed = scenario === 'proof-unknown-real'
  await armUncertainStep(page, performed, unknown ? 2 : 1, performed)
  await page.click(sortButton)
  await capturePending(page, '已确认移动 0 项；1 个目录的移动结果未能核实，可点击撤销重新核对。')
  assert.deepEqual(await orders(seed), [expected('1', performed ? 'ACB' : 'CAB'), expected('2', 'PQ')])
  if (scenario === 'proof-replace') {
    await page.click(sortButton)
    await page.waitForFunction(status => document.querySelector(status)?.innerText.startsWith('已完成排序：'), status)
    assert.deepEqual((await probe(page)).attempts, ['1-A', '1-A', '1-B'])
    assert.deepEqual(await orders(seed), [expected('1', 'ABC'), expected('2', 'PQ')])
  } else if (scenario === 'proof-unmount') {
    await page.evaluate(() => { location.hash = 'url-cleaner:titles' })
    await page.waitForFunction(panel => document.querySelector(panel)?.hidden === true, panel)
    assert.equal(await page.evaluate(() => window.qaSort.tracked), 1)
    await page.evaluate(() => { location.hash = 'general' })
    await page.waitForSelector(panel, { state: 'detached' })
    assert.deepEqual((await probe(page)).attempts, ['1-A'])
  } else {
    if (performed) {
      await page.waitForFunction(() => typeof window.qaSort.releaseMove === 'function')
      await page.evaluate(() => window.qaSort.releaseMove())
    } else await manualMove(page, seed, '1-A', 0)
    assert.deepEqual(await orders(seed), [expected('1', 'ACB'), expected('2', 'PQ')])
    await activateUndo(page, true)
    await settled(page, unknown ? '有 1 个目录无法确认是谁移动的，已保留当前顺序。' : '已保留后来调整的目录：1 个。', 0)
    assert.deepEqual((await probe(page)).attempts, ['1-A'])
    assert.deepEqual(await orders(seed), [expected('1', 'ACB'), expected('2', 'PQ')])
    if (scenario === 'proof-unknown-manual') await checkFeedbackLayout(page, screenshot ? path.join(path.dirname(screenshot), 'r7-4-no-attribution-390.png') : null)
  }
  await page.waitForFunction(() => window.qaSort.tracked === 0)
}

async function checkUndoOwnership(page, seed, scenario) {
  const newcomer = await seed.evaluate(async () => (await chrome.bookmarks.create({ parentId: '1', title: 'X', url: 'https://qa.invalid/newcomer' })).id)
  await armUncertainStep(page, true)
  await activateUndo(page)
  await capturePending(page, '1 个目录未能恢复完成，可点击撤销重试。')
  await releaseAfterProof(page, 1)
  await page.waitForFunction(() => window.qaSort.lastMove === '1-D')
  assert.deepEqual(await orders(seed), [[...expected('1', 'DABC'), newcomer], expected('2', 'PQ')])
  if (scenario === 'proof-newcomer') {
    await manualMove(page, seed, newcomer, 0)
    await activateUndo(page, true)
    await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    assert.deepEqual(await orders(seed), [[newcomer, ...expected('1', 'DCBA')], expected('2', 'PQ')])
    assert.deepEqual((await probe(page)).attempts, expected('1', 'DCB'))
  } else {
    await manualMove(page, seed, '1-B', 1)
    await manualMove(page, seed, '1-B', 3)
    await activateUndo(page, true)
    await settled(page, '已保留后来调整的目录：1 个。', 0)
    assert.deepEqual(await orders(seed), [[...expected('1', 'DABC'), newcomer], expected('2', 'PQ')])
    assert.deepEqual((await probe(page)).attempts, ['1-D'])
  }
  await page.waitForFunction(() => window.qaSort.tracked === 0)
}

async function checkSettledRace(page, seed, scenario, screenshot) {
  const undo = scenario === 'settled-undo-prefix'
  const prefix = scenario === 'settled-apply-prefix'
  const rejected = scenario === 'settled-rejected' || prefix
  const valid = scenario === 'settled-valid-late'
  const sealed = scenario === 'settled-sealed-late'
  const real = valid || sealed || scenario === 'settled-real-late'
  const id = undo ? '1-C' : prefix ? '1-B' : '1-A'
  const kind = valid ? 'valid' : rejected ? 'rejected' : 'absent'
  await page.evaluate(({ id, kind, real, fallback }) => {
    window.qaSort.damage = { id, kind, perform: real, stall: fallback ? 'fallback' : 'first' }
    if (real) window.qaSort.holdMove = id
  }, { id, kind, real, fallback: scenario === 'settled-fallback' })
  if (undo) await activateUndo(page); else await page.click(sortButton)
  await page.waitForFunction(({ id, kind }) => window.qaSort.delivered?.id === id && window.qaSort.delivered.kind === kind
    && typeof window.qaSort.release === 'function', { id, kind })
  const captured = expected('1', undo ? 'DABC' : prefix ? 'ACB' : real ? 'AB' : 'BA')
  assert.deepEqual(await page.evaluate(() => window.qaSort.captured), captured)
  assert.deepEqual((await orders(seed))[0], captured)
  if (real) {
    await page.waitForFunction(() => typeof window.qaSort.releaseMove === 'function')
    if (!sealed) await page.evaluate(() => window.qaSort.releaseMove())
  } else await manualMove(page, seed, id, prefix || undo ? 1 : 0)
  await page.evaluate(() => window.qaSort.release())
  if (valid || sealed) {
    await settled(page, '已完成排序：共调整 1 个文件夹（移动 1 项），并已自动创建恢复点，支持一键撤销。', 1)
    if (sealed) await page.evaluate(() => window.qaSort.releaseMove())
    await activateUndo(page, true)
    await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    assert.deepEqual((await probe(page)).moves.map(move => move.id), ['1-A', '1-B'])
    assert.deepEqual(await orders(seed), [expected('1', 'BA'), expected('2', 'PQ')])
  } else if (undo) {
    await settled(page, '已恢复 1 个目录的原始顺序；有 1 个目录无法确认是谁移动的，已保留当前顺序。', 0)
    assert.deepEqual((await probe(page)).attempts, ['1-D', '1-C', '2-C'])
    assert.deepEqual((await probe(page)).moves.map(move => move.id), ['1-D', '2-C'])
    assert.deepEqual(await orders(seed), [expected('1', 'DCAB'), expected('2', 'CAB')])
  } else if (prefix) {
    await settled(page, '已确认移动 1 项；1 项调整失败；已保留后来调整的目录：1 个。', 0)
    assert.deepEqual((await probe(page)).attempts, ['1-A', '1-B'])
    assert.deepEqual((await probe(page)).moves.map(move => move.id), ['1-A'])
    assert.deepEqual(await orders(seed), [expected('1', 'ABC'), expected('2', 'PQ')])
  } else {
    await settled(page, rejected ? '已确认移动 0 项；1 项调整失败；已保留后来调整的目录：1 个。'
      : '已确认移动 0 项；有 1 个目录无法确认是谁移动的，已保留当前顺序。', 0)
    assert.deepEqual((await probe(page)).attempts, ['1-A'])
    assert.deepEqual((await probe(page)).moves.map(move => move.id), real ? ['1-A'] : [])
    assert.deepEqual(await orders(seed), [expected('1', 'AB'), expected('2', 'PQ')])
    await checkFeedbackLayout(page, rejected && screenshot ? path.join(path.dirname(screenshot), 'r7-4-rejected-390.png') : null)
  }
}

async function checkFolderHandoff(page, seed, scenario) {
  const single = scenario === 'takeover-single'
  const success = scenario === 'takeover-success'
  const readFailure = scenario === 'takeover-read'
  const backupFailure = scenario === 'takeover-backup'
  await manualMove(page, seed, '1-B', 0)
  await page.waitForFunction(panel => !window.qaSort.refreshTimers && [...document.querySelectorAll(panel + ' button')]
    .some(button => !button.disabled && button.innerText === '一键排序 (1 个目录)'), panel)
  await page.click(panel + ' button:has-text("重新扫描")')
  await page.waitForFunction(panel => [...document.querySelectorAll(panel + ' button')]
    .some(button => !button.disabled && button.innerText === '一键排序 (1 个目录)'), panel)
  if (backupFailure) await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'autoBackups') return put.apply(this, args)
      IDBObjectStore.prototype.put = put
      window.qaSort.blockedBackup = true
      throw new Error('QA: backup blocked before directory entry')
    }
  })
  else if (readFailure) await page.evaluate(() => { window.qaSort.failRead = '1' })
  else if (!success) await page.evaluate(() => { window.qaSort.damage = { id: '1-A', perform: false, kind: 'rejected', stall: 'first' } })
  await page.click(sortButton)
  if (!success && !readFailure && !backupFailure) {
    await page.waitForFunction(() => window.qaSort.delivered?.kind === 'rejected' && typeof window.qaSort.release === 'function')
    assert.deepEqual(await page.evaluate(() => window.qaSort.captured), expected('1', 'BA'))
    await manualMove(page, seed, '1-A', 0)
    await page.evaluate(() => window.qaSort.release())
  }
  const message = success ? '已完成排序：共调整 1 个文件夹（移动 1 项），并已自动创建恢复点，支持一键撤销。'
    : backupFailure ? '自动备份失败，已停止执行高风险操作：QA: backup blocked before directory entry'
    : readFailure ? '已调整 0 个文件夹（移动 0 项），另有 1 项调整失败。'
    : '已确认移动 0 项；1 项调整失败；已保留后来调整的目录：1 个。'
  await page.waitForFunction(({ panel, status, message }) => document.querySelector(status)?.innerText === message
    && [...document.querySelectorAll(panel + ' button')].some(button => button.innerText === '重新扫描' && !button.disabled), { panel, status, message })
  if (readFailure) await manualMove(page, seed, '1-A', 0)
  const remaining = await page.evaluate(panel => [...document.querySelectorAll(panel + ' button')]
    .find(button => button.innerText.includes('撤销本次排序'))?.innerText || '', panel)
  const secondReads = await page.evaluate(() => [...new Set(window.qaSort.reads)])
  await page.evaluate(() => { window.qaSort.reads.length = window.qaSort.attempts.length = 0 })
  if (remaining) {
    await activateUndo(page, true)
    await page.waitForFunction(panel => ![...document.querySelectorAll(panel + ' button')].some(button => button.innerText.includes('撤销'))
      && [...document.querySelectorAll(panel + ' button')].some(button => button.innerText === '重新扫描' && !button.disabled), panel)
  }
  assert.deepEqual(await orders(seed), [expected('1', success || backupFailure ? 'BA' : 'AB'), expected('2', single ? 'PQ' : 'CAB')],
    'an earlier undo must never overwrite a later user order or abandon an untouched folder')
  assert.deepEqual(secondReads, backupFailure ? [] : ['1'])
  if (backupFailure) assert.equal(await page.evaluate(() => window.qaSort.blockedBackup), true)
  assert.deepEqual((await probe(page)).attempts.slice().sort(), (success ? ['1-B', '2-C'] : single ? [] : ['2-C']).sort())
  assert.equal(remaining, single ? '' : '撤销本次排序 (' + (success || backupFailure ? 2 : 1) + ')')
}

async function checkInFlightNotice(page, seed, scenario) {
  const undo = scenario.includes('undo-prefix')
  const prefix = scenario.includes('apply-prefix')
  const valid = scenario === 'inflight-valid'
  const performed = valid || scenario.endsWith('-real')
  const id = undo ? '1-C' : prefix ? '1-B' : '1-A'
  const kind = valid ? 'valid' : scenario.includes('wrong') ? 'wrong' : 'absent'
  await page.evaluate(({ id, perform, kind }) => { window.qaSort.damage = { id, perform, kind, holdCallback: true } }, { id, perform: performed, kind })
  if (undo) await activateUndo(page); else await page.click(sortButton)
  await page.waitForFunction(() => typeof window.qaSort.releaseCallback === 'function' && !window.qaSort.delivered)
  const before = expected('1', undo ? 'DABC' : prefix ? 'ACB' : 'BA')
  const after = expected('1', undo ? 'DCAB' : prefix ? 'ABC' : 'AB')
  assert.deepEqual((await orders(seed))[0], performed ? after : before)
  if (performed) await page.waitForFunction(id => window.qaSort.lastMove === id, id)
  else await manualMove(page, seed, id, prefix || undo ? 1 : 0)
  assert.deepEqual((await orders(seed))[0], after)
  assert.equal(await page.evaluate(() => typeof window.qaSort.releaseCallback === 'function' && !window.qaSort.delivered), true)
  await page.evaluate(() => window.qaSort.releaseCallback())
  if (valid) {
    await settled(page, '已完成排序：共调整 1 个文件夹（移动 1 项），并已自动创建恢复点，支持一键撤销。', 1)
    await activateUndo(page, true)
    await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    assert.deepEqual((await probe(page)).attempts, ['1-A', '1-B'])
    assert.deepEqual((await orders(seed))[0], expected('1', 'BA'))
  } else {
    await settled(page, undo ? '已恢复 1 个目录的原始顺序；有 1 个目录无法确认是谁移动的，已保留当前顺序。'
      : '已确认移动 ' + Number(prefix) + ' 项；有 1 个目录无法确认是谁移动的，已保留当前顺序。', 0)
    const { attempts, moves } = await probe(page)
    assert.deepEqual(attempts, undo ? ['1-D', '1-C', '2-C'] : prefix ? ['1-A', '1-B'] : ['1-A'])
    assert.deepEqual(moves.map(move => move.id), attempts.filter(key => performed || key !== id))
    assert.deepEqual(await orders(seed), [after, expected('2', undo ? 'CAB' : 'PQ')])
  }
}

async function runCase(page, seed, base, scenario, width, screenshot) {
  const handoff = scenario.startsWith('takeover-')
  const inFlight = scenario.startsWith('inflight-')
  const inFlightUndo = inFlight && scenario.includes('undo-prefix')
  const readback = scenario.startsWith('settled-')
  const undoRace = scenario === 'settled-undo-prefix'
  const wide = scenario === 'proof-newcomer' || scenario === 'proof-original'
  const single = scenario.startsWith('late-') || scenario.startsWith('receipt-') || scenario.startsWith('proof-') || (readback && !undoRace) || (inFlight && !inFlightUndo) || scenario === 'takeover-single'
  const count = single ? 1 : 2
  await seedTree(seed, single, wide || undoRace || inFlightUndo ? 'DCBA' : scenario.includes('apply-prefix') ? 'CBA' : readback || handoff || inFlight ? 'BA' : 'CAB')
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.goto(base + '/src/options/options.html?qa=' + scenario + '#url-cleaner:sort')
  await page.waitForFunction(({ panel, count }) => [...document.querySelectorAll(panel + ' button')].some(button =>
    !button.disabled && button.innerText === '一键排序 (' + count + ' 个目录)'), { panel, count })
  await installProbe(page)
  if (inFlight && !inFlightUndo) { await checkInFlightNotice(page, seed, scenario); return }
  if (readback && !undoRace) { await checkSettledRace(page, seed, scenario, screenshot); return }
  if (!wide && scenario.startsWith('proof-')) { await checkApplyOwnership(page, seed, scenario, screenshot); return }
  if (scenario.startsWith('receipt-unverified-')) {
    await checkUnverifiedApply(page, seed, scenario.endsWith('performed'), screenshot)
    return
  }
  if (scenario.startsWith('receipt-apply-')) {
    await checkReceipts(page, seed, 'apply', scenario.endsWith('performed'))
    return
  }
  await page.click(sortButton)
  await page.waitForFunction(({ panel, status, count }) => document.querySelector(status)?.innerText.startsWith('已完成排序：')
    && [...document.querySelectorAll(panel + ' button')].some(button => button.innerText === '撤销本次排序 (' + count + ')' && !button.disabled), { panel, status, count })
  assert.deepEqual(await orders(seed), [expected('1', wide || undoRace || inFlightUndo ? 'ABCD' : handoff ? 'AB' : 'ABC'), expected('2', single ? 'PQ' : 'ABC')])
  await page.evaluate(() => { window.qaSort.attempts.length = window.qaSort.moves.length = window.qaSort.reads.length = 0 })
  if (inFlightUndo) { await checkInFlightNotice(page, seed, scenario); return }
  if (handoff) { await checkFolderHandoff(page, seed, scenario); return }
  if (undoRace) { await checkSettledRace(page, seed, scenario, screenshot); return }
  if (wide) { await checkUndoOwnership(page, seed, scenario); return }
  if (scenario.startsWith('late-')) { await checkLateSnapshot(page, seed, scenario); return }
  if (scenario.startsWith('receipt-undo-')) { await checkReceipts(page, seed, 'undo', scenario.endsWith('performed')); return }
  let newcomer
  if (scenario === 'mixed' || scenario === 'manual') await handSort(seed, '1')
  if (scenario === 'manual') await handSort(seed, '2')
  if (scenario === 'mixed' || scenario === 'move-failure') newcomer = await addNew(seed)
  if (scenario === 'mixed') await seed.evaluate(() => chrome.bookmarks.move('2-B', { parentId: '1', index: 1 }))
  if (scenario === 'read-failure') await page.evaluate(() => { window.qaSort.failRead = '2' })
  if (scenario === 'move-failure') await page.evaluate(() => { window.qaSort.failMove = '2-A' })
  await activateUndo(page)

  if (scenario === 'mixed') {
    await settled(page, '已恢复 1 个目录的原始顺序；已保留后来调整的目录：1 个。', 0)
    assert.deepEqual(await orders(seed), [['1-B', '2-B', '1-A', '1-C'], ['2-C', newcomer, '2-A']])
    const { moves } = await probe(page)
    assert.ok(moves.length && moves.every(move => move.parent === '2' && ['2-A', '2-C'].includes(move.id)
      && !Object.hasOwn(move.destination, 'parentId')))
  } else if (scenario === 'manual') {
    await settled(page, '已保留后来调整的目录：2 个。', 0)
    assert.deepEqual(await orders(seed), [expected('1', 'BAC'), expected('2', 'BAC')])
    assert.deepEqual((await probe(page)).moves, [])
  } else {
    await settled(page, '已恢复 1 个目录的原始顺序；1 个目录未能恢复完成，可点击撤销重试。', 1)
    assert.deepEqual(await orders(seed), [expected('1', 'CAB'), newcomer ? ['2-C', '2-A', newcomer, '2-B'] : expected('2', 'ABC')])
    await handSort(seed, '1')
    await page.evaluate(() => { window.qaSort.reads.length = 0; window.qaSort.moves.length = 0 })
    await activateUndo(page, true)
    await settled(page, '已恢复 1 个目录的原始顺序。', 0)
    assert.deepEqual(await orders(seed), [expected('1', 'BCA'), newcomer ? ['2-C', newcomer, '2-A', '2-B'] : expected('2', 'CAB')])
    const { reads, moves } = await probe(page)
    assert.deepEqual([...new Set(reads)], ['2'])
    assert.ok(moves.length && moves.every(move => move.parent === '2' && move.id !== newcomer))
  }
  await checkFeedbackLayout(page, scenario === 'mixed' ? screenshot : null)
}

async function checkFeedbackLayout(page, screenshot) {
  const visible = await page.evaluate(status => {
    const slot = document.querySelector(status)
    slot.scrollIntoView({ block: 'center' })
    const rect = slot.getBoundingClientRect()
    return { inView: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1,
      readable: slot.scrollWidth <= slot.clientWidth + 1 && (slot.scrollHeight <= slot.clientHeight + 1 || slot.tabIndex === 0),
      overflow: document.documentElement.scrollWidth > innerWidth + 1, errors: window.__curatorQa.errors }
  }, status)
  assert.deepEqual(visible, { inView: true, readable: true, overflow: false, errors: [] })
  if (screenshot) await page.screenshot({ path: screenshot })
}

export async function checkFolderSortUndo(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const base = 'chrome-extension://' + id
  const seed = await task.newPage()
  const page = await task.newPage()
  let stage = 'seed'
  try {
    await seed.goto(base + '/qa-sort-seed.html')
    const cases = [['mixed', 390], ['manual', 768], ['read-failure', 1440], ['move-failure', 390],
      ['late-reorder', 390], ['late-transfer', 768], ['late-insertion', 1440], ['receipt-apply-empty', 390],
      ['receipt-apply-performed', 768], ['receipt-undo-empty', 390], ['receipt-undo-performed', 1440],
      ['receipt-unverified-empty', 390], ['receipt-unverified-performed', 768], ['proof-manual', 390],
      ['proof-newcomer', 768], ['proof-original', 1440], ['proof-unknown-manual', 390], ['proof-unknown-real', 768],
      ['proof-replace', 390], ['proof-unmount', 1440], ['settled-rejected', 390], ['settled-missing', 768],
      ['settled-fallback', 390], ['settled-real-late', 1440], ['settled-valid-late', 768], ['settled-sealed-late', 390],
      ['settled-apply-prefix', 1440], ['settled-undo-prefix', 768], ['takeover-single', 390], ['takeover-other', 768],
      ['takeover-success', 1440], ['takeover-read', 390], ['takeover-backup', 768], ['inflight-absent-manual', 390],
      ['inflight-absent-real', 768], ['inflight-wrong-manual', 768], ['inflight-wrong-real', 390], ['inflight-valid', 1440],
      ['inflight-apply-prefix-manual', 390], ['inflight-apply-prefix-real', 768],
      ['inflight-undo-prefix-manual', 768], ['inflight-undo-prefix-real', 1440]]
    const selected = cases.filter(([scenario]) => !config.only || scenario === config.only)
    assert.ok(selected.length, 'unknown test case: ' + config.only)
    for (const [scenario, width] of selected) {
      stage = scenario
      if (config.only || scenario === 'proof-manual') await seed.goto(base + '/src/options/options.html?qa=external#general')
      await runCase(page, seed, base, scenario, width, config.screenshot)
      assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
      console.log('R7-4:', scenario, width, 'verified tree IDs, moves and feedback')
    }
    return { cases: selected.map(([scenario]) => scenario),
      widths: [...new Set(selected.map(([, width]) => width))], realSettingsControls: true, profileBookmarksUsed: false }
  } catch (error) {
    const diagnostics = await page.evaluate(({ panel, status }) => ({ status: document.querySelector(status)?.innerText,
      buttons: [...document.querySelectorAll(panel + ' button')].map(button => button.innerText), probe: window.qaSort,
      errors: window.__curatorQa?.errors }), { panel, status })
    throw new Error(stage + ': ' + error.message + '; ' + JSON.stringify(diagnostics), { cause: error })
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'folder-sort-undo-'))
  const extension = await prepareIsolatedQaExtension({ name, root, entries: ['options'] })
  await writeFile(path.join(extension, 'qa-sort-seed.html'), '<!doctype html><script src="/qa-bookmarks.js"></script><title>QA sort seed</title>')
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: name, scenarioFile: process.argv[1], exportName: 'checkFolderSortUndo',
    config: { extension, only: process.argv.includes('--case') ? process.argv[process.argv.indexOf('--case') + 1] : null,
      screenshot: process.argv.includes('--screenshots') ? path.join(parent, 'r7-4-mixed-390.png') : null } })
}
