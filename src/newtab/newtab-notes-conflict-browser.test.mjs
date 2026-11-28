import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const name = 'Curator QA Notes Conflict'
const key = 'curatorBookmarkNewTabNotes'
const lock = 'curator:local-storage-transaction'
const editor = '#newtab-notes-panel textarea[aria-label="速记便签内容"]'
const acknowledgement = '已用当前内容覆盖保存'
const baseText = '两页读到的同一份便签'
const firstText = '甲页：明天带好材料'
const localDraft = '乙页：我的草稿不能丢'
const thirdText = '丙页：第三次修订'

function installProbe(key) {
  const probe = window.qaNotes = { paused: true, queue: [], committed: [], announcements: [], lifecycle: [],
    failGet: false, failSet: false, holdAck: false, release: null }
  const changed = chrome.storage.onChanged
  const add = changed.addListener.bind(changed)
  const remove = changed.removeListener.bind(changed)
  const wrappers = new Map()
  changed.addListener = listener => {
    const wrapper = (changes, area) => {
      if (!probe.paused || area !== 'local' || !Object.hasOwn(changes, key)) return listener(changes, area)
      const { [key]: note, ...others } = changes
      if (Object.keys(others).length) listener(others, area)
      probe.queue.push(() => { if (wrappers.get(listener) === wrapper) listener({ [key]: note }, area) })
    }
    wrappers.set(listener, wrapper)
    return add(wrapper)
  }
  changed.removeListener = listener => {
    const wrapper = wrappers.get(listener)
    wrappers.delete(listener)
    return remove(wrapper ?? listener)
  }
  const local = chrome.storage.local
  const get = local.get.bind(local)
  const set = local.set.bind(local)
  local.get = (keys, ...args) => {
    if (probe.failGet && (keys === key || (keys && Object.hasOwn(keys, key)))) {
      probe.failGet = false
      throw new Error('QA: note read rejected')
    }
    return get(keys, ...args)
  }
  local.set = (values, ...args) => {
    if (!Object.hasOwn(values, key)) return set(values, ...args)
    if (probe.failSet) { probe.failSet = false; throw new Error('QA: note write rejected') }
    const [callback] = args
    return set(values, () => {
      if (chrome.runtime.lastError) return callback()
      probe.committed.push(values[key].content)
      if (!probe.holdAck) return callback()
      probe.holdAck = false
      probe.release = () => { probe.release = null; callback() }
    })
  }
  new MutationObserver(() => {
    const message = document.querySelector('#newtab-notes-module .sr-only[role="status"]')?.textContent
    if (message && message !== probe.announcements.at(-1)) probe.announcements.push(message)
  }).observe(document.documentElement, { childList: true, characterData: true, subtree: true })
  document.addEventListener('visibilitychange', change => {
    probe.lifecycle.push({ visibility: document.visibilityState, trusted: change.isTrusted })
  })
}

const draft = (page, value) => page.waitForFunction(({ editor, value }) => {
  const field = document.querySelector(editor)
  return field?.value === value && !field.readOnly && field.getClientRects().length > 0
}, { editor, value })
const writes = page => page.evaluate(() => window.qaNotes.committed)
const disk = page => page.evaluate(async key => (await chrome.storage.local.get(key))[key].content, key)
const waitDisk = (page, value) => page.waitForFunction(async ({ key, value }) => (
  (await chrome.storage.local.get(key))[key].content === value
), { key, value })
const flag = (page, flag) => page.evaluate(flag => { window.qaNotes[flag] = true }, flag)
const announce = (page, value) => page.waitForFunction(value => (
  document.querySelector('#newtab-notes-module .sr-only[role="status"]')?.textContent === value
), value)
const sync = page => page.evaluate(() => {
  const probe = window.qaNotes
  probe.paused = false
  const pending = probe.queue.splice(0).reverse()
  for (const deliver of pending) deliver()
  return pending.length
})
const editAndBlur = async (page, text) => { await page.fill(editor, text); await page.press(editor, 'Tab') }
const viewport = (page, width) => page.cdp('Emulation.setDeviceMetricsOverride', {
  width, height: 900, deviceScaleFactor: 1, mobile: false
})

async function conflict(page, external, message) {
  await page.waitForFunction(({ external, message }) => {
    const hint = document.querySelector('#newtab-notes-module [role="status"] span[title], #newtab-notes-module [role="alert"] span[title]')
    const box = hint?.parentElement
    return hint?.title === external && hint.textContent === message && box.getAttribute('aria-busy') !== 'true'
      && [...box.querySelectorAll('button')].map(button => button.innerText).join('/') === '载入最新/覆盖保存'
  }, { external, message })
}

async function choose(page, action) {
  await page.focus(editor)
  await page.keyboard.press('Tab')
  if (action === '覆盖保存') await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement?.innerText), action)
  await page.keyboard.press('Enter')
}

async function race(seed, first, second, left, right, initial) {
  await seed.evaluate(lock => {
    void navigator.locks.request(lock, () => new Promise(resolve => { window.releaseNotesLock = resolve }))
  }, lock)
  await seed.waitForFunction(() => typeof window.releaseNotesLock === 'function')
  try {
    for (const [page, text, count] of [[first, left, 1], [second, right, 2]]) {
      await editAndBlur(page, text)
      await seed.waitForFunction(async ({ lock, count }) => new Set((await navigator.locks.query()).pending
        .filter(item => item.name === lock).map(item => item.clientId)).size >= count, { lock, count })
    }
    assert.equal(await disk(seed), initial)
  } finally {
    await seed.evaluate(() => { window.releaseNotesLock(); delete window.releaseNotesLock })
  }
  await seed.evaluate(lock => navigator.locks.request(lock, () => {}), lock)
  await waitDisk(seed, left)
}

async function inspectConflict(page, screenshots) {
  for (const width of [1440, 768, 390]) {
    await viewport(page, width)
    await page.waitForFunction(width => innerWidth === width, width)
    await page.focus(editor)
    const metrics = await page.evaluate(() => {
      const hint = document.querySelector('#newtab-notes-module [role="status"] span[title]')
      const box = hint.parentElement
      box.scrollIntoView({ block: 'center' })
      const rect = box.getBoundingClientRect()
      const buttons = [...box.querySelectorAll('button')]
      return { preview: hint.clientWidth > 0, visible: rect.left >= 0 && rect.right <= innerWidth + 1
        && rect.top >= 0 && rect.bottom <= innerHeight + 1, overflow: document.documentElement.scrollWidth > innerWidth + 1,
        buttons: buttons.map(button => {
          const range = document.createRange()
          range.selectNodeContents(button)
          const text = range.getBoundingClientRect()
          const bounds = button.getBoundingClientRect()
          return text.width > 0 && text.left >= bounds.left && text.right <= bounds.right + 1
            && document.elementFromPoint(text.x + text.width / 2, text.y + text.height / 2)?.closest('button') === button
        }) }
    })
    assert.deepEqual(metrics, { preview: true, visible: true, overflow: false, buttons: [true, true] }, 'conflict at ' + width)
    if (screenshots) await page.screenshot({ path: path.join(screenshots, 'r7-3-conflict-' + width + '.png') })
  }
}

async function checkPrivacyRoundTrip(trigger, second, external, expectedFeedback) {
  const before = await writes(second)
  await second.evaluate(editor => { window.qaNotes.oldEditor = document.querySelector(editor) }, editor)
  await trigger.press('#newtab-notes-tab-notes', 'Alt+p')
  await second.waitForSelector('#newtab-privacy-exit-pill')
  await second.waitForSelector('#newtab-notes-module', { state: 'detached' })
  assert.equal(await second.evaluate(draft => !window.qaNotes.oldEditor.isConnected
    && !document.body.innerText.includes(draft), localDraft), true)
  await trigger.click('#newtab-privacy-exit-pill')
  await second.waitForFunction(editor => document.querySelector(editor)?.readOnly === false, editor)
  assert.equal(await second.evaluate(editor => document.querySelector(editor).value, editor), localDraft,
    'reopening the widget in the same document must retain the unresolved draft')
  await conflict(second, external, expectedFeedback)
  assert.deepEqual(await writes(second), before)
}

async function verifyOverwrite(seed, second, third) {
  await third.fill(editor, thirdText)
  await third.waitForFunction(({ editor, thirdText }) => document.activeElement.matches(editor)
    && window.qaNotes.committed.includes(thirdText), { editor, thirdText })
  await waitDisk(seed, thirdText)
  await conflict(second, firstText, '外部便签：' + firstText)
  await choose(second, '覆盖保存')
  await conflict(second, thirdText, '再次更新：' + thirdText)
  await draft(second, localDraft)
  assert.deepEqual(await writes(second), [])
  for (const failure of ['failGet', 'failSet']) {
    await flag(second, failure)
    await choose(second, '覆盖保存')
    await conflict(second, thirdText, '覆盖保存失败，草稿已保留')
    await draft(second, localDraft)
    assert.equal(await second.evaluate(failure => window.qaNotes[failure], failure), false)
    assert.equal(await disk(seed), thirdText)
    assert.deepEqual(await writes(second), [])
  }
  await checkPrivacyRoundTrip(third, second, thirdText, '覆盖保存失败，草稿已保留')
  await flag(second, 'holdAck')
  await choose(second, '覆盖保存')
  await second.waitForFunction(() => typeof window.qaNotes.release === 'function')
  await announce(second, '正在覆盖保存便签')
  assert.equal(await disk(seed), localDraft)
  assert.equal(await second.evaluate(message => window.qaNotes.announcements.includes(message), acknowledgement), false)
  await second.evaluate(() => window.qaNotes.release())
  await announce(second, acknowledgement)
  assert.deepEqual(await writes(second), [localDraft])
  assert.equal(await second.evaluate(editor => document.activeElement.matches(editor), editor), true)
}

async function verifyLoad(seed, first, second, third) {
  const before = await writes(second)
  const external = '第一份准备载入的版本'
  const latest = '用户按键时的最新版'
  const mine = '尚未保存的另一份本地草稿'
  await flag(second, 'paused')
  await editAndBlur(first, external)
  await waitDisk(seed, external)
  await draft(third, external)
  await editAndBlur(second, mine)
  await conflict(second, external, '外部便签：' + external)
  await editAndBlur(third, latest)
  await waitDisk(seed, latest)
  await flag(second, 'failGet')
  await choose(second, '载入最新')
  await conflict(second, external, '载入最新失败，草稿已保留')
  await draft(second, mine)
  await choose(second, '载入最新')
  await announce(second, '已载入其他标签页的最新便签')
  await draft(second, latest)
  assert.deepEqual(await writes(second), before)
  assert.equal(await disk(seed), latest)
  assert.ok(await sync(second) > 0)
  await draft(first, latest)
  return latest
}

async function verifyNewerEdit(seed, page, otherPage) {
  const before = (await writes(page)).length
  const submitted = '先写入，但回执还未回来'
  const final = '连打未停：这句必须留下来'
  await flag(page, 'holdAck')
  await editAndBlur(page, submitted)
  await page.waitForFunction(() => typeof window.qaNotes.release === 'function')
  await page.fill(editor, '连打未停')
  await editAndBlur(page, '卸下便签卡时还没收到回执')
  const toggleNotes = enabled => seed.evaluate(async enabled => {
    const key = 'curatorBookmarkNewTabModuleSettings'
    const current = (await chrome.storage.local.get(key))[key]
    await chrome.storage.local.set({ [key]: { ...current, notes: enabled } })
  }, enabled)
  await page.evaluate(editor => { window.qaNotes.oldEditor = document.querySelector(editor) }, editor)
  await toggleNotes(false)
  await page.waitForSelector('#newtab-notes-module', { state: 'detached' })
  await toggleNotes(true)
  await draft(page, '卸下便签卡时还没收到回执')
  assert.equal(await page.evaluate(() => window.qaNotes.oldEditor.isConnected), false)
  await editAndBlur(page, final)
  assert.equal(await disk(seed), submitted)
  const editingId = await page.evaluate(async () => (await chrome.tabs.getCurrent()).id)
  const inspectTabs = async id => {
    const [current, other] = await Promise.all([chrome.tabs.getCurrent(), chrome.tabs.get(id)])
    return { id: current.id, selected: current.active, otherSelected: other.active, sameWindow: current.windowId === other.windowId }
  }
  const away = await otherPage.evaluate(inspectTabs, editingId)
  assert.deepEqual([away.selected, away.otherSelected, away.sameWindow], [true, false, true])
  await page.focus(editor)
  const back = await page.evaluate(inspectTabs, away.id)
  assert.deepEqual(back, { id: editingId, selected: true, otherSelected: false, sameWindow: true })
  const lifecycle = await page.evaluate(() => {
    const probe = window.qaNotes
    const start = probe.lifecycle.length
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    try { document.dispatchEvent(new Event('visibilitychange')) } finally { delete document.visibilityState }
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    return probe.lifecycle.slice(start)
  })
  assert.deepEqual(lifecycle, [{ visibility: 'hidden', trusted: false }])
  await draft(page, final)
  await page.evaluate(() => window.qaNotes.release())
  await waitDisk(seed, final)
  await seed.evaluate(lock => navigator.locks.request(lock, () => {}), lock)
  await draft(page, final)
  assert.deepEqual((await writes(page)).slice(before), [submitted, final])
  return lifecycle
}

export async function checkNotesConflict(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const base = 'chrome-extension://' + id
  try {
    const seed = await task.newPage()
    await seed.goto(base + '/qa-notes-seed.html')
    await seed.evaluate(({ name, key, baseText }) => {
      if (chrome.runtime.getManifest().name !== name) throw new Error('Wrong QA extension')
      return chrome.storage.local.set({ [key]: { content: baseText, updatedAt: 1 },
        curatorBookmarkOnboardingState: { version: 1, completed: true },
        curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
        curatorBookmarkNewTabModuleSettings: { version: 2, notes: true, placement: { notes: 'below' } } })
    }, { name, key, baseText })
    const openNotes = async value => {
      const page = await task.newPage()
      await viewport(page, 1440)
      await page.goto(base + '/src/newtab/newtab.html')
      await draft(page, value)
      return page
    }
    const first = await openNotes(baseText)
    const second = await openNotes(baseText)
    await race(seed, first, second, firstText, localDraft, baseText)
    await conflict(second, firstText, '外部便签：' + firstText)
    await draft(second, localDraft)
    assert.deepEqual([await writes(first), await writes(second)], [[firstText], []])
    assert.ok(await second.evaluate(() => window.qaNotes.paused && window.qaNotes.queue.length > 0))
    console.log('R7-3: two pending clients, one committed write, loser retains its local draft')
    await inspectConflict(second, config.screenshots)
    await checkPrivacyRoundTrip(first, second, firstText, '外部便签：' + firstText)
    const third = await openNotes(firstText)
    await verifyOverwrite(seed, second, third)
    for (const page of [first, second, third]) { assert.ok(await sync(page) > 0); await draft(page, localDraft) }
    console.log('R7-3: third version, denied read/write and held overwrite acknowledgement verified')
    const initial = await verifyLoad(seed, first, second, third)
    for (const page of [first, second]) await flag(page, 'paused')
    const same = '两页输入完全相同的正文'
    const before = [await writes(first), await writes(second)]
    await race(seed, first, second, same, same, initial)
    assert.deepEqual(await writes(first), [...before[0], same])
    assert.deepEqual(await writes(second), before[1])
    for (const page of [first, second]) {
      await draft(page, same)
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('#newtab-notes-module span[title]'))), false)
      await sync(page)
    }
    console.log('R7-3: load latest, equal-content race and stale notification delivery verified')
    const lifecycle = await verifyNewerEdit(seed, first, third).catch(async error => {
      console.error('Pending-save state:', await first.evaluate(editor => ({
        draft: document.querySelector(editor)?.value, text: document.querySelector('#newtab-notes-module')?.innerText,
        held: Boolean(window.qaNotes.release), armed: window.qaNotes.holdAck, committed: window.qaNotes.committed,
        lifecycle: window.qaNotes.lifecycle, announcements: window.qaNotes.announcements, errors: window.__curatorQa.errors
      }), editor))
      throw error
    })
    for (const page of [first, second, third]) assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
    return { competingWriters: 2, writesOnConflict: 1, rejectedOverwriteWrites: 0, loadedLatestWrites: 0,
      privacyRemountPreserved: ['conflicted draft', 'rejected overwrite'], widgetRemountDuringPendingAck: true,
      overwriteAnnouncedAfterAck: true, equalContentWrites: 1, retainedNewerDraft: true, checkedActiveTabIds: true,
      controlledVisibilityEvent: lifecycle, widths: [1440, 768, 390] }
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'notes-conflict-'))
  const extension = await prepareIsolatedQaExtension({ name, root, entries: ['newtab'] })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + installProbe.toString() + ')(' + JSON.stringify(key) + ');\n')
  await writeFile(path.join(extension, 'qa-notes-seed.html'), '<!doctype html><title>QA notes seed</title>')
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: name, scenarioFile: process.argv[1],
    exportName: 'checkNotesConflict', config: { extension, screenshots: process.argv.includes('--screenshots') ? parent : null } })
}
