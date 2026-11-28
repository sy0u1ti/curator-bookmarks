import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const focusKey = 'curatorBookmarkNewTabFocus'
const fullMessage = '待办已满 60 条，请先删除一项或清理已完成项'
const saveError = '保存待办失败，请重试'
const moduleRoot = '#newtab-focus-module'
const pillRoot = '#newtab-today-focus-slot'
const moduleInput = moduleRoot + ' input[aria-label="添加待办"]'
const pillInput = '#newtab-today-focus-input'

async function instrument(page) {
  await page.evaluate(key => {
    const local = chrome.storage.local
    const get = local.get.bind(local)
    const set = local.set.bind(local)
    const probe = window.qaTodo = { writes: 0, hold: false, holdRead: false, fail: false, release: null }
    local.get = (keys, ...args) => {
      if (!probe.holdRead || keys !== key || typeof args[0] !== 'function') return get(keys, ...args)
      probe.holdRead = false
      probe.release = () => { probe.release = null; get(keys, ...args) }
    }
    local.set = (values, ...args) => {
      if (!Object.hasOwn(values, key)) return set(values, ...args)
      probe.writes++
      if (probe.fail) {
        probe.fail = false
        throw new Error('QA: rejected focus storage write')
      }
      if (!probe.hold) return set(values, ...args)
      probe.hold = false
      probe.release = () => {
        probe.release = null
        set(values, ...args)
      }
    }
  }, focusKey)
}

const readItems = page => page.evaluate(async key => (await chrome.storage.local.get(key))[key].items, focusKey)
const writes = page => page.evaluate(() => window.qaTodo.writes)
const submit = (page, input) => page.press(input, 'Enter')
const release = page => page.evaluate(() => window.qaTodo.release())
const waitHeld = page => page.waitForFunction(() => typeof window.qaTodo.release === 'function')
const waitDraft = (page, input, value) => page.waitForFunction(({ input, value }) => {
  const field = document.querySelector(input)
  return field?.value === value && !field.disabled && field.getClientRects().length > 0
}, { input, value })
const waitFeedback = (page, root, message) => page.waitForFunction(({ root, message }) => (
  document.querySelector(root + ' [role="alert"]')?.innerText.trim() === message
), { root, message })
const waitRows = (page, count) => page.waitForFunction(({ root, count }) => (
  document.querySelectorAll(root + ' li').length === count
), { root: moduleRoot, count })

async function geometry(page, root) {
  return page.evaluate(({ root, moduleRoot, pillRoot, moduleInput, pillInput }) => {
    const box = selector => document.querySelector(selector).getBoundingClientRect()
    const shell = box(root)
    const input = box(root === moduleRoot ? moduleInput : pillInput)
    const anchor = box(root === pillRoot ? '.newtab-search-input' : '#newtab-focus-panel ul')
    return [shell.width, shell.height, input.width, input.y - shell.y, anchor.y - shell.y].map(Math.round)
  }, { root, moduleRoot, pillRoot, moduleInput, pillInput })
}

async function checkFullFeedback(page, root, input, draft) {
  const dismiss = root + ' [aria-label="关闭提示"]'
  if (await page.evaluate(selector => Boolean(document.querySelector(selector)), dismiss)) await page.click(dismiss)
  await waitDraft(page, input, draft)
  const before = await geometry(page, root)
  const writeCount = await writes(page)
  await submit(page, input)
  await waitFeedback(page, root, fullMessage)
  await waitDraft(page, input, draft)
  assert.deepEqual(await geometry(page, root), before, 'feedback must not move the input or results')
  assert.equal(await writes(page), writeCount, 'full means no storage.set call')
  const visibility = await page.evaluate(({ root, input }) => {
    const alert = document.querySelector(root + ' [role="alert"]')
    const message = alert.querySelector('span')
    const box = alert.getBoundingClientRect()
    const field = document.querySelector(input).getBoundingClientRect()
    return { readable: message.scrollWidth <= message.clientWidth + 1 && message.scrollHeight <= message.clientHeight + 1,
      inWidth: box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1,
      clearOfInput: box.bottom <= field.top || box.top >= field.bottom,
      overflow: document.documentElement.scrollWidth > innerWidth + 1 }
  }, { root, input })
  assert.deepEqual(visibility, { readable: true, inWidth: true, clearOfInput: true, overflow: false })
}

async function checkPillToggleReceipts(modulePage, pillPage, originals) {
  const mode = value => '#newtab-today-focus-pill[data-focus-mode="' + value + '"]'
  const quickAdd = '[data-today-focus-action="quick-add"]'
  const toggle = async visible => {
    await pillPage.hover('#newtab-clock-module')
    await pillPage.click('button[aria-label="' + (visible ? '显示' : '隐藏') + '今日焦点胶囊"]')
    await pillPage.waitForSelector(pillRoot, { state: visible ? 'visible' : 'detached' })
  }
  const flushWrites = () => pillPage.evaluate(() => navigator.locks.request('curator:local-storage-transaction', () => {}))
  const seed = items => modulePage.evaluate(({ key, items }) => chrome.storage.local.set({
    [key]: { items, focusMinutes: 25, breakMinutes: 5 }
  }), { key: focusKey, items })

  await pillPage.press(pillInput, 'Escape')
  await seed([])
  await pillPage.waitForSelector(mode('empty'))
  await pillPage.click(mode('empty'))
  await pillPage.fill(pillInput, '交周报')
  const before = await writes(pillPage)
  await pillPage.evaluate(() => { window.qaTodo.hold = true })
  await submit(pillPage, pillInput)
  await waitHeld(pillPage)
  await toggle(false)
  await release(pillPage)
  await flushWrites()
  await waitRows(modulePage, 1)
  await toggle(true)
  await pillPage.waitForSelector(mode('active') + ', ' + mode('input'))
  const settled = await pillPage.evaluate(input => ({
    mode: document.getElementById('newtab-today-focus-pill')?.dataset.focusMode,
    title: document.querySelector('[data-today-focus-title]')?.textContent ?? null,
    draft: document.querySelector(input)?.value ?? null
  }), pillInput)
  assert.deepEqual(settled, { mode: 'active', title: '交周报', draft: null }, 'a save acknowledged while hidden consumes its unchanged draft')
  assert.deepEqual((await readItems(pillPage)).map(item => item.text), ['交周报'])
  assert.equal(await writes(pillPage), before + 1)

  const full = [...originals, { id: 'last-done', text: '末项', createdAt: 60, done: true }]
  await seed(full)
  await waitRows(modulePage, 60)
  await pillPage.waitForSelector(quickAdd)
  await pillPage.click(quickAdd)
  await pillPage.fill(pillInput, '保留这份草稿')
  for (const outcome of ['full', 'failure', 'dismissed', 'empty-blur']) {
    const discarded = outcome === 'dismissed' || outcome === 'empty-blur'
    const initialWrites = await writes(pillPage)
    await pillPage.evaluate(({ outcome, input }) => {
      Object.assign(window.qaTodo, { holdRead: true, fail: outcome !== 'full', previousInput: document.querySelector(input) })
    }, { outcome, input: pillInput })
    await submit(pillPage, pillInput)
    await waitHeld(pillPage)
    if (discarded) {
      if (outcome === 'empty-blur') await pillPage.fill(pillInput, '')
      await pillPage.press(pillInput, outcome === 'dismissed' ? 'Escape' : 'Tab')
      await pillPage.click(quickAdd)
      await pillPage.fill(pillInput, '明确取消后另写')
    } else {
      await toggle(false)
      await toggle(true)
      await waitDraft(pillPage, pillInput, '保留这份草稿')
    }
    assert.equal(await pillPage.evaluate(() => window.qaTodo.previousInput.isConnected), false)
    await release(pillPage)
    await flushWrites()
    await pillPage.waitForFunction(() => document.querySelector('button[aria-label="确认添加今日焦点"]')?.disabled === false)
    if (discarded) {
      await waitDraft(pillPage, pillInput, '明确取消后另写')
      assert.equal(await pillPage.evaluate(root => Boolean(document.querySelector(root + ' [role="alert"]')), pillRoot), false)
    } else {
      await waitFeedback(pillPage, pillRoot, outcome === 'full' ? fullMessage : saveError)
      await waitDraft(pillPage, pillInput, '保留这份草稿')
    }
    assert.equal(await writes(pillPage), initialWrites + (outcome === 'full' ? 0 : 1))
    assert.deepEqual(await readItems(pillPage), outcome === 'full' ? full : originals)
    if (outcome === 'full') {
      await modulePage.click(moduleRoot + ' button[aria-label="删除待办：末项"]')
      await waitRows(modulePage, 59)
      await pillPage.waitForFunction(root => !document.querySelector(root + ' [role="alert"]'), pillRoot)
    }
  }
  for (const [chord, exit] of [['Alt+z', '#newtab-zen-exit'], ['Alt+p', '#newtab-privacy-exit-pill']]) {
    await pillPage.press('button[aria-label="隐藏今日焦点胶囊"]', chord)
    await pillPage.waitForSelector(exit)
    await pillPage.waitForSelector(pillInput, { state: 'detached' })
    await pillPage.click(exit)
    await waitDraft(pillPage, pillInput, '明确取消后另写')
  }
}

export async function verifyTodoCapacity(modulePage, pillPage, inspectAtWidths) {
  const originals = Array.from({ length: 59 }, (_, index) => ({
    id: 'old-' + index, text: '原有待办 ' + index, createdAt: index + 1, done: true
  }))
  await modulePage.evaluate(({ key, items }) => chrome.storage.local.set({
    [key]: { items, focusMinutes: 25, breakMinutes: 5 }
  }), { key: focusKey, items: originals })
  await waitRows(modulePage, 59)
  await pillPage.waitForSelector('[data-today-focus-action="quick-add"]')
  await instrument(modulePage)
  await instrument(pillPage)
  await pillPage.click('[data-today-focus-action="quick-add"]')
  await pillPage.fill(pillInput, '胶囊草稿')
  await modulePage.fill(moduleInput, '模块争最后一格')
  await modulePage.evaluate(() => { window.qaTodo.hold = true })
  await submit(modulePage, moduleInput)
  await waitHeld(modulePage)
  await submit(pillPage, pillInput)
  await pillPage.waitForFunction(async () => (await navigator.locks.query()).pending.some(lock => lock.name === 'curator:local-storage-transaction'))
  assert.deepEqual(await readItems(pillPage), originals)
  await release(modulePage)
  await waitFeedback(pillPage, pillRoot, fullMessage)
  await waitRows(modulePage, 60)
  await waitDraft(modulePage, moduleInput, '')
  await waitDraft(pillPage, pillInput, '胶囊草稿')
  const full = await readItems(pillPage)
  assert.equal(full[0].text, '模块争最后一格')
  assert.deepEqual(full.slice(1), originals)
  assert.deepEqual([await writes(modulePage), await writes(pillPage)], [1, 0])
  await modulePage.fill(moduleInput, '模块草稿')
  const checkBoth = async () => {
    await checkFullFeedback(modulePage, moduleRoot, moduleInput, '模块草稿')
    await checkFullFeedback(pillPage, pillRoot, pillInput, '胶囊草稿')
    assert.deepEqual(await readItems(modulePage), full)
  }
  if (inspectAtWidths) await inspectAtWidths(checkBoth)
  else await checkBoth()

  const removeOne = async text => {
    await modulePage.click(moduleRoot + ' button[aria-label="删除待办：' + text + '"]')
    await waitRows(modulePage, 59)
    await modulePage.waitForFunction(async key => (await chrome.storage.local.get(key))[key].items.length === 59, focusKey)
    assert.deepEqual(await readItems(modulePage), originals)
  }
  await removeOne('模块争最后一格')
  await pillPage.waitForFunction(root => !document.querySelector(root + ' [role="alert"]'), pillRoot)
  await submit(pillPage, pillInput)
  await pillPage.waitForSelector('#newtab-today-focus-pill[data-focus-mode="active"]')
  await waitRows(modulePage, 60)
  assert.equal((await readItems(pillPage))[0].text, '胶囊草稿')
  assert.equal(await writes(pillPage), 1)
  await waitDraft(modulePage, moduleInput, '模块草稿')
  await removeOne('胶囊草稿')
  await pillPage.click('[data-today-focus-action="quick-add"]')

  for (const [page, input, root, submitted, next] of [
    [modulePage, moduleInput, moduleRoot, '模块草稿', '模块下一条'],
    [pillPage, pillInput, pillRoot, '胶囊第二条', '胶囊下一条']
  ]) {
    await page.fill(input, submitted)
    const before = await writes(page)
    await page.evaluate(() => { window.qaTodo.fail = true })
    await submit(page, input)
    await waitFeedback(page, root, saveError)
    await waitDraft(page, input, submitted)
    assert.deepEqual(await readItems(page), originals)
    assert.equal(await modulePage.evaluate(root => document.querySelectorAll(root + ' li').length, moduleRoot), 59)
    assert.equal(await writes(page), before + 1)
    await page.evaluate(() => { window.qaTodo.hold = true })
    await submit(page, input)
    await waitHeld(page)
    await submit(page, input)
    assert.deepEqual(await readItems(page), originals)
    assert.equal(await modulePage.evaluate(root => document.querySelectorAll(root + ' li').length, moduleRoot), 59)
    await page.fill(input, next)
    if (input === pillInput) await page.fill(input, submitted)
    await release(page)
    await waitRows(modulePage, 60)
    const button = root === pillRoot ? '#newtab-today-focus-pill button' : '#newtab-focus-panel button[type="submit"]'
    await page.waitForFunction(selector => document.querySelector(selector)?.disabled === false, button)
    await waitDraft(page, input, input === pillInput ? submitted : next)
    assert.equal(await writes(page), before + 2)
    const stored = await readItems(page)
    assert.equal(stored[0].text, submitted)
    assert.deepEqual(stored.slice(1), originals)
    assert.equal(await page.evaluate(root => Boolean(document.querySelector(root + ' [role="alert"]')), root), false)
    await removeOne(submitted)
  }
  await checkPillToggleReceipts(modulePage, pillPage, originals)
  return { originals: originals.length, concurrentAdds: 1, fullWrites: 0, retriedAfterDelete: true,
    toggleReceipts: ['saved hidden', 'full after remount', 'error after remount', 'Escape and blank blur isolated'],
    restoredDraftAfter: ['zen', 'privacy'],
    keptDraftOnRejection: ['module', 'pill'], keptEditsDuringWrite: ['module', 'pill'] }
}

export async function checkTodoCapacityInEgo(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  try {
    const modulePage = await task.newPage()
    const pillPage = await task.newPage()
    const base = 'chrome-extension://' + id
    await modulePage.goto(base + '/qa-todo-seed.html')
    await modulePage.evaluate(() => {
      if (chrome.runtime.getManifest().name !== 'Curator QA Todo Capacity') throw new Error('Wrong QA extension')
      return chrome.storage.local.set({
        curatorBookmarkOnboardingState: { completed: true },
        curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
        curatorBookmarkNewTabModuleSettings: { version: 2, clock: true, focus: true }
      })
    })
    const pages = [modulePage, pillPage]
    const viewport = (page, width) => page.cdp('Emulation.setDeviceMetricsOverride', {
      width, height: 900, deviceScaleFactor: 1, mobile: false
    })
    for (const page of pages) {
      await viewport(page, 1440)
      await page.goto(base + '/src/newtab/newtab.html')
      await page.waitForSelector(moduleInput + ':enabled')
    }
    const widths = [1440, 768, 390]
    const result = await verifyTodoCapacity(modulePage, pillPage, async check => {
      for (const width of widths) {
        for (const page of pages) {
          await viewport(page, width)
          await page.waitForFunction(width => innerWidth === width, width)
        }
        await check()
        if (config.screenshots) {
          await modulePage.screenshot({ path: path.join(config.screenshots, 'module-' + width + '.png') })
          await pillPage.screenshot({ path: path.join(config.screenshots, 'pill-' + width + '.png') })
        }
      }
      for (const page of pages) await viewport(page, 1440)
    })
    for (const page of pages) assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
    return { ...result, widths }
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'todo-capacity-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Todo Capacity', root, entries: ['newtab'] })
  await writeFile(path.join(extension, 'qa-todo-seed.html'), '<!doctype html><title>QA todo seed</title>')
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r6-3-views') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Todo Capacity',
    scenarioFile: process.argv[1], exportName: 'checkTodoCapacityInEgo', config: { extension, screenshots } })
}
