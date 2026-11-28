import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const name = 'Curator QA Custom Bang Query Position', storageKey = 'curatorNewtabCustomBangs'
const trigger = '#newtab-custom-bang-trigger', label = '#newtab-custom-bang-name', template = '#newtab-custom-bang-url'
const status = '#newtab-custom-bang-status', search = '.newtab-search-input'
const terms = '发布 notes & 修复 + %2F/#?'
const cases = [
  ['plain', 1440, '/search', '/search?q={q}'],
  ['fragment', 390, '/search?lang=zh#results', '/search?lang=zh&q={q}#results'],
  ['empty', 768, '/search?q=', '/search?q={q}'],
  ['empty-middle', 390, '/search?x=%2f+%20&&%71=&x=~#r%2Fs', '/search?x=%2f+%20&&%71={q}&x=~#r%2Fs'],
  ['hash-query', 1440, '/search#results?q=local', '/search?q={q}#results?q=local'],
  ['other', 768, '/search?lang=zh', '/search?lang=zh&q={q}'],
  ['explicit-hash', 390, '/search?lang=zh#/search?q={q}', '/search?lang=zh#/search?q={q}'],
  ['explicit-path', 1440, '/find/{q}?q=fixed#docs', '/find/{q}?q=fixed#docs'],
  ['nonempty', 390, '/search?q=preset#results', '/search?q={q}#results'],
  ['duplicate', 768, '/search?q=&%71=#tail', '/search?q=preset&%71={q}#tail'],
  ['imported-repair', 320, '/search?q=imported#old', '/search?q={q}#old'],
  ['stale-read-race', 768, '/search?q=#anchor', '/search?q={q}#anchor'],
  ['refresh-error-keep', 768, '/search?q=preset#anchor', '/search?q={q}#anchor'],
  ['initial-read-error', 390, '/search?q=#anchor', '/search?q={q}#anchor'],
  ['line-separator-valid', 768, '/search?q=#anchor', '/search?q={q}#anchor'],
  ['line-separator-ambiguous', 768, '/search?q=preset#anchor', '/search?q={q}#anchor'],
  ['same-page-save-before-event', 768, '/search?q=#docs', '/search?q={q}#docs'],
  ['malformed-top-level', 390, '/search?q=preset#anchor', '/search?q={q}#anchor'],
  ['sticky-conflict-error', 768, '/search?q=preset#anchor', '/search?q={q}#anchor'],
  ['early-echo-before-set', 768, '/search?q=#early', '/search?q={q}#early'],
  ['sibling-revalidation-settle', 768, '/search?q=#sibling', '/search?q={q}#sibling']
]

function installProbe() {
  if (chrome.runtime.getManifest().name !== 'Curator QA Custom Bang Query Position') throw new Error('Not a QA extension')
  const set = chrome.storage.local.set.bind(chrome.storage.local)
  const get = chrome.storage.local.get.bind(chrome.storage.local)
  window.qaBangWrites = 0
  window.qaUnexpectedSearch = []
  window.qaBangGetCalls = 0
  window.qaBangGate = null
  window.qaBangGates = []
  window.qaFailNextBangGet = false
  window.qaHoldNextBangGet = false
  window.qaHoldBangGetCount = 0
  window.qaHoldBangChangeEvents = false
  window.qaHeldBangChangeEvents = []
  window.open = url => { window.qaUnexpectedSearch.push(String(url)); return null }
  if (chrome.search?.query) chrome.search.query = (details, done) => {
    window.qaUnexpectedSearch.push(details.text)
    return typeof done === 'function' ? queueMicrotask(done) : Promise.resolve()
  }
  const config = new URLSearchParams(location.search)
  if (config.get('holdBang') === '1') window.qaHoldNextBangGet = true
  if (config.get('holdEvents') === '1') window.qaHoldBangChangeEvents = true
  if (config.get('earlyEcho') === '1') window.qaEmitEarlyEcho = true
  window.qaFailBangCount = Number(config.get('failBang') || 0)
  const addStorageListener = chrome.storage.onChanged.addListener.bind(chrome.storage.onChanged)
  const removeStorageListener = chrome.storage.onChanged.removeListener.bind(chrome.storage.onChanged)
  const wrappedListeners = new Map()
  window.qaRegisteredStorageListeners = new Set()
  chrome.storage.onChanged.addListener = (listener) => {
    const wrapped = (changes, area) => {
      if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, 'curatorNewtabCustomBangs') && window.qaHoldBangChangeEvents) {
        window.qaHeldBangChangeEvents.push(() => listener(changes, area))
        return
      }
      return listener(changes, area)
    }
    wrappedListeners.set(listener, wrapped)
    window.qaRegisteredStorageListeners.add(listener)
    return addStorageListener(wrapped)
  }
  chrome.storage.onChanged.removeListener = (listener) => {
    const wrapped = wrappedListeners.get(listener) || listener
    wrappedListeners.delete(listener)
    window.qaRegisteredStorageListeners.delete(listener)
    return removeStorageListener(wrapped)
  }
  chrome.storage.local.get = (keys, ...args) => {
    const isBangKey = keys === 'curatorNewtabCustomBangs' || (Array.isArray(keys) && keys.includes('curatorNewtabCustomBangs'))
    if (!isBangKey) return get(keys, ...args)
    window.qaBangGetCalls++
    if (window.qaFailBangCount > 0 || window.qaFailNextBangGet) {
      if (window.qaFailBangCount > 0) window.qaFailBangCount--
      else window.qaFailNextBangGet = false
      if (typeof args[0] === 'function') {
        queueMicrotask(() => args[0](null))
        return
      }
      return Promise.reject(new Error('QA: custom bang read refused'))
    }
    if (window.qaHoldBangGetCount > 0 || window.qaHoldNextBangGet) {
      if (window.qaHoldBangGetCount > 0) window.qaHoldBangGetCount--
      else window.qaHoldNextBangGet = false
      if (typeof args[0] === 'function') {
        const cb = args[0]
        return get(keys, (snapshot) => {
          const gate = {
            release: () => cb(snapshot),
            reject: () => cb(null)
          }
          window.qaBangGate = gate
          window.qaBangGates.push(gate)
        })
      }
      const snapshot = get(keys, ...args)
      return new Promise((resolve, reject) => {
        const gate = {
          release: () => snapshot.then(resolve, reject),
          reject: () => reject(new Error('QA: late custom bang read error'))
        }
        window.qaBangGate = gate
        window.qaBangGates.push(gate)
      })
    }
    return get(keys, ...args)
  }
  chrome.storage.local.set = (values, ...args) => {
    if ('curatorNewtabCustomBangs' in values) window.qaBangWrites++
    if ('curatorNewtabCustomBangs' in values && window.qaEmitEarlyEcho && typeof args[0] === 'function') {
      window.qaEmitEarlyEcho = false
      const cb = args[0]
      const payload = structuredClone(values.curatorNewtabCustomBangs)
      return set(values, () => {
        for (const listener of [...window.qaRegisteredStorageListeners]) {
          listener({ curatorNewtabCustomBangs: { newValue: payload } }, 'local')
        }
        cb()
      })
    }
    return set(values, ...args)
  }
}

async function clickControl(page, selector) {
  await page.waitForFunction(selector => {
    const node = document.querySelector(selector)
    if (!node || node.disabled || node.getAttribute('aria-disabled') === 'true') return false
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  }, selector)
  await page.click(selector)
}

async function editor(page) {
  await clickControl(page, '#newtab-settings-trigger')
  await page.waitForFunction(() => document.querySelector('#newtab-settings-drawer')?.getAttribute('aria-hidden') === 'false'
    && document.querySelector('#settings-tab-search')?.getClientRects().length)
  await page.evaluate(async () => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    const panel = document.querySelector('#newtab-settings-drawer .settings-drawer-panel')
    await Promise.allSettled((panel?.getAnimations() ?? []).filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished))
  })
  await page.focus('#settings-tab-search'); await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('#settings-tab-search')?.getAttribute('aria-selected') === 'true')
  await page.waitForFunction(selector => { const input = document.querySelector(selector); return input && !input.disabled && input.getClientRects().length }, template)
}

async function submitDraft(page, url, title) {
  await page.fill(trigger, 'wiki'); await page.fill(label, title); await page.fill(template, url)
  await page.focus(template); await page.keyboard.press('Enter')
  await page.waitForFunction(selector => ['error', 'success'].includes(document.querySelector(selector)?.getAttribute('data-tone')), status)
}

async function navigate(page, expected, queryText = terms) {
  await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + queryText)
  await page.keyboard.press('Enter')
  await page.waitForSelector('#qa-received')
  const actual = await page.evaluate(() => ({ href: location.href, request: document.querySelector('#qa-received').textContent }))
  const wanted = new URL(expected.replaceAll('{q}', encodeURIComponent(queryText))), arrived = new URL(actual.href)
  assert.deepEqual(arrived.searchParams.getAll('q'), wanted.searchParams.getAll('q'), actual.href)
  assert.equal(arrived.hash, wanted.hash)
  assert.equal(actual.href, wanted.href)
  assert.equal(actual.request, wanted.pathname + wanted.search)
}

export async function checkCustomBangPosition(task, config) {
  if (task.ownership !== 'agent') throw new Error('An agent-owned QA space is required')
  const chosen = cases.filter(([kind]) => !config.only || config.only === kind)
  assert.ok(chosen.length)
  const reusable = (await task.tabs()).filter(tab => tab.openedBy === 'agent' && tab.label && tab.label !== 'p1' &&
    tab.title === 'Local search destination' && tab.url.startsWith('http://127.0.0.1:'))
  const testPage = async () => {
    while (reusable.length) {
      const candidate = task.page(reusable.shift().label)
      if (await candidate.evaluate(() => Boolean(document.querySelector('#qa-received')))) return candidate
    }
    return task.newPage()
  }
  const seed = await testPage(), page = await testPage()
  const previous = chosen.some(([kind]) => kind === 'nonempty' || kind === 'duplicate') ? await testPage() : null
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const base = 'chrome-extension://' + id
  const read = () => seed.evaluate(async key => (await chrome.storage.local.get(key))[key], storageKey)
  const origin = config.origin, old = { key: 'wiki', label: '原规则', urlTemplate: origin + '/old?q={q}' }
  const legacy = { key: 'legacy', label: '原有锚点位置', urlTemplate: origin + '/old?lang=zh#results&q={q}' }
  let stage = 'seed'
  try {
    await seed.goto(base + '/qa-seed.html')
    await seed.evaluate(async name => {
      const root = (await chrome.bookmarks.getTree())[0]
      if (chrome.runtime.getManifest().name !== name || root.children[0].title !== 'QA Bookmarks Bar') throw new Error('Wrong extension or bookmark tree')
      await chrome.storage.local.set({ curatorBookmarkOnboardingState: { version: 1, completed: true },
        curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
        curatorBookmarkNewTabSearchSettings: { enabled: true, webSearchEnabled: true, openInNewTab: false } })
    }, name)
    for (const [kind, width, raw, expected] of chosen) {
      stage = kind
      if (kind === 'stale-read-race') {
        await seed.evaluate(key => chrome.storage.local.set({ [key]: [] }), storageKey)
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=stale-read-race&holdBang=1')
        await page.waitForFunction(() => Boolean(window.qaBangGate))
        await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + terms)
        await page.keyboard.press('Enter')
        await page.waitForFunction(() => document.querySelector('.newtab-search-panel-content')?.innerText.includes('正在读取自定义快捷搜索'))
        assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
        assert.ok((await page.evaluate(() => location.href)).startsWith(base + '/src/newtab/newtab.html'))
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: { key: 'wiki', label: '团队文档', urlTemplate: origin + expected } })
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('团队文档'))
        await page.evaluate(() => window.qaBangGate.release())
        await page.evaluate(() => new Promise(done => setTimeout(done, 80)))
        assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'stale read ignored after storage notification')
        continue
      }
      if (kind === 'refresh-error-keep') {
        const ambiguousRule = { key: 'wiki', label: '歧义规则', urlTemplate: origin + raw }
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: ambiguousRule })
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=refresh-error-keep')
        await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + terms)
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('{q}'))
        await page.evaluate(() => { window.qaFailNextBangGet = true })
        await seed.evaluate(() => chrome.storage.local.set({ curatorBookmarkBackupRestoredAt: Date.now() }))
        await page.waitForFunction(() => window.qaFailNextBangGet === false)
        await page.evaluate(() => new Promise(done => setTimeout(done, 80)))
        await page.focus(search); await page.keyboard.press('Enter')
        await page.keyboard.press('Control+Enter')
        assert.equal(await page.evaluate(selector => document.querySelector(selector).value, search), '!wiki ' + terms)
        assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
        assert.ok((await page.evaluate(() => location.href)).startsWith(base + '/src/newtab/newtab.html'))
        assert.deepEqual(await read(), [ambiguousRule])
        console.log('R8-3:', kind, width, 'refresh error preserved ambiguous custom override')
        continue
      }
      if (kind === 'initial-read-error') {
        await seed.evaluate(key => chrome.storage.local.set({ [key]: [] }), storageKey)
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=initial-read-error&failBang=3')
        await page.waitForSelector(search)
        await page.waitForFunction(() => window.qaBangGetCalls >= 1)
        for (const keyWord of ['!wiki', '!teamonly']) {
          await page.focus(search); await page.fill(search, keyWord + ' ' + terms)
          await page.keyboard.press('Enter')
          await page.waitForFunction(() => {
            const panel = document.querySelector('.newtab-search-panel-content')?.innerText || ''
            return panel.includes('未能读取') || panel.includes('正在读取自定义快捷搜索')
          })
          assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
          assert.ok((await page.evaluate(() => location.href)).startsWith(base + '/src/newtab/newtab.html'))
        }
        await page.evaluate(() => { window.qaFailBangCount = 0 })
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: { key: 'wiki', label: '恢复后团队', urlTemplate: origin + expected } })
        await page.focus(search); await page.fill(search, '!wiki ' + terms)
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('恢复后团队'))
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'initial read failure blocked fallback until rules recovered')
        continue
      }
      if (kind === 'line-separator-valid' || kind === 'line-separator-ambiguous') {
        const sepRule = { key: 'wiki', label: '分隔符规则', urlTemplate: origin + (kind === 'line-separator-valid' ? expected : raw) }
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: sepRule })
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=' + kind)
        for (const sep of ['\u2028', '\u2029']) {
          const sepQuery = '发布 notes' + sep + '& 修复'
          if (kind === 'line-separator-valid') {
            await navigate(page, origin + expected, sepQuery)
            await page.goto(base + '/src/newtab/newtab.html?qa=' + kind + '-next')
          } else {
            await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + sepQuery)
            await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('{q}'))
            await page.keyboard.press('Enter')
            await page.keyboard.press('Control+Enter')
            assert.equal(await page.evaluate(selector => document.querySelector(selector).value, search), '!wiki ' + sepQuery)
            assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
            assert.ok((await page.evaluate(() => location.href)).startsWith(base + '/src/newtab/newtab.html'))
          }
        }
        console.log('R8-3:', kind, width, 'U+2028/U+2029 handled without web search bypass')
        continue
      }
      if (kind === 'same-page-save-before-event') {
        await seed.evaluate(key => chrome.storage.local.set({ [key]: [] }), storageKey)
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=same-page-save-before-event&holdEvents=1')
        await editor(page)
        await submitDraft(page, origin + raw, '同页团队')
        await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('已添加 !wiki'), status)
        await clickControl(page, '#newtab-settings-close')
        assert.ok(await page.evaluate(() => window.qaHeldBangChangeEvents.length >= 1), 'expected onChanged to remain held before navigation')
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'same-page save navigated to team URL before onChanged arrived')
        continue
      }
      if (kind === 'malformed-top-level') {
        const ambiguousRule = { key: 'wiki', label: '歧义规则', urlTemplate: origin + raw }
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: ambiguousRule })
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=malformed-top-level')
        await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + terms)
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('{q}'))
        for (const bad of [null, { rows: [] }, 'broken-string']) {
          await seed.evaluate(({ key, bad }) => chrome.storage.local.set({ [key]: bad }), { key: storageKey, bad })
          await page.evaluate(() => new Promise(done => setTimeout(done, 40)))
          await page.focus(search); await page.keyboard.press('Enter')
          await page.keyboard.press('Control+Enter')
          assert.equal(await page.evaluate(selector => document.querySelector(selector).value, search), '!wiki ' + terms)
          assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
          assert.ok((await page.evaluate(() => location.href)).startsWith(base + '/src/newtab/newtab.html'))
        }
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: { key: 'wiki', label: '修复后团队', urlTemplate: origin + expected } })
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('修复后团队'))
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'malformed top-level values never dropped ambiguous override to Wikipedia')
        continue
      }
      if (kind === 'sticky-conflict-error') {
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: { key: 'wiki', label: '旧团队', urlTemplate: origin + expected } })
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=sticky-conflict-error')
        await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + terms)
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('旧团队'))
        await page.evaluate(() => { window.qaFailBangCount = 4 })
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: { key: 'wiki', label: '歧义', urlTemplate: origin + raw } })
        await page.waitForFunction(() => window.qaFailBangCount <= 3)
        for (let i = 0; i < 3; i += 1) {
          await page.focus(search); await page.keyboard.press('Enter')
          assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
          assert.ok((await page.evaluate(() => location.href)).startsWith(base + '/src/newtab/newtab.html'))
        }
        await page.evaluate(() => { window.qaFailBangCount = 0 })
        await seed.evaluate(({ key, record }) => chrome.storage.local.set({ [key]: [record] }), { key: storageKey, record: { key: 'wiki', label: '恢复团队', urlTemplate: origin + expected } })
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('恢复团队'))
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'sticky conflict blocked across consecutive read failures until verified')
        continue
      }
      if (kind === 'early-echo-before-set') {
        await seed.evaluate(key => chrome.storage.local.set({ [key]: [] }), storageKey)
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=early-echo-before-set&earlyEcho=1')
        await editor(page)
        await submitDraft(page, origin + raw, '早回声团队')
        await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('已添加 !wiki'), status)
        await clickControl(page, '#newtab-settings-close')
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'early same-value echo before set callback still routed on first Enter')
        continue
      }
      if (kind === 'sibling-revalidation-settle') {
        await seed.evaluate(key => chrome.storage.local.set({ [key]: [] }), storageKey)
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.goto(base + '/src/newtab/newtab.html?qa=sibling-revalidation-settle')
        await editor(page)
        // Pause outer lock promise after A commits inside lock; let B add unrelated !foreign while holding revalidation get
        await page.evaluate(() => {
          const origRequest = navigator.locks.request.bind(navigator.locks)
          let armed = true
          window.qaReleaseOuterA = null
          navigator.locks.request = (name, opts, cb) => {
            if (armed && name === 'curator:local-storage-transaction') {
              armed = false
              return origRequest(name, opts, cb).then(async (res) => {
                await new Promise((resolve) => { window.qaReleaseOuterA = resolve })
                return res
              })
            }
            return origRequest(name, opts, cb)
          }
        })
        await page.fill(trigger, 'wiki'); await page.fill(label, '兄弟核对'); await page.fill(template, origin + raw)
        await page.focus(template); await page.keyboard.press('Enter')
        await page.waitForFunction(() => Boolean(window.qaReleaseOuterA))
        await page.evaluate(() => { window.qaHoldBangGetCount = 2; window.qaBangGates = [] })
        await seed.evaluate(({ key, foreign, wiki }) => chrome.storage.local.set({ [key]: [wiki, foreign] }), {
          key: storageKey,
          wiki: { key: 'wiki', label: '兄弟核对', urlTemplate: origin + expected },
          foreign: { key: 'foreign', label: 'Foreign', urlTemplate: origin + '/foreign?q={q}' }
        })
        await page.waitForFunction(() => window.qaBangGates.length >= 2)
        await page.evaluate(() => window.qaReleaseOuterA())
        await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('正在核对 !wiki 是否生效'), status)
        assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('data-tone'), status), 'neutral')
        assert.equal(await page.evaluate(selector => document.querySelector(selector).value, trigger), 'wiki')
        await page.evaluate(() => { while (window.qaBangGates.length) window.qaBangGates.shift().release() })
        await page.waitForFunction(selector => document.querySelector(selector)?.innerText.includes('已添加 !wiki'), status)
        assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('data-tone'), status), 'success')
        assert.equal(await page.evaluate(selector => document.querySelector(selector).value, trigger), '')
        await clickControl(page, '#newtab-settings-close')
        await navigate(page, origin + expected)
        console.log('R8-3:', kind, width, 'verifying state settled to success after sibling revalidation')
        continue
      }
      const imported = kind === 'imported-repair', invalid = kind === 'nonempty' || kind === 'duplicate'
      const before = imported ? [legacy, { ...old, urlTemplate: origin + raw }] : invalid ? [legacy, old] : [legacy]
      await seed.evaluate(({ key, before }) => chrome.storage.local.set({ [key]: before }), { key: storageKey, before })
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await page.goto(base + '/src/newtab/newtab.html?qa=' + kind)
      if (imported) {
        await page.waitForSelector(search); await page.focus(search); await page.fill(search, '!wiki ' + terms)
        await page.waitForFunction(() => document.querySelector('#newtab-search-suggestions')?.innerText.includes('{q}'))
        await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
        assert.equal(await page.evaluate(search => document.querySelector(search).value, search), '!wiki ' + terms)
        assert.deepEqual(await page.evaluate(() => window.qaUnexpectedSearch), [])
        assert.deepEqual(await read(), before)
        assert.equal(await page.evaluate(() => window.qaBangWrites), 0)
        await page.keyboard.press('Escape')
      }
      await editor(page)
      const title = '团队 Wiki ' + kind
      await submitDraft(page, origin + (imported ? expected : raw), title)
      if (invalid) {
        const form = await page.evaluate(({ trigger, label, template, status }) => ({ key: document.querySelector(trigger).value, label: document.querySelector(label).value,
          url: document.querySelector(template).value, message: document.querySelector(status).innerText, tone: document.querySelector(status).getAttribute('data-tone'),
          focused: document.activeElement.id === template.slice(1), writes: window.qaBangWrites }), { trigger, label, template, status })
        assert.equal(form.tone, 'error', JSON.stringify(form)); assert.match(form.message, /\{q\}/)
        assert.deepEqual([form.key, form.label, form.url, form.focused, form.writes], ['wiki', title, origin + raw, true, 0])
        assert.ok(await page.evaluate(({ template, status }) => {
          const field = document.querySelector(template), message = document.querySelector(status), bounds = message.getBoundingClientRect()
          return field.getAttribute('aria-invalid') === 'true' && field.getAttribute('aria-describedby') === message.id &&
            bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth + 1 && message.scrollWidth <= message.clientWidth + 1
        }, { template, status }))
        assert.deepEqual(await read(), before)
        if (config.screenshot && width === 390) await page.screenshot({ path: config.screenshot })
        await previous.goto(base + '/src/newtab/newtab.html?qa=previous-' + kind)
        await navigate(previous, old.urlTemplate)
        await page.fill(template, origin + expected); await page.focus(template); await page.keyboard.press('Enter')
      }
      await page.waitForFunction(({ status, update }) => document.querySelector(status)?.innerText.includes(update ? '已更新 !wiki' : '已添加 !wiki'), { status, update: invalid || imported })
      assert.equal(await page.evaluate(() => window.qaBangWrites), 1)
      assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
      await clickControl(page, '#newtab-settings-close')
      await navigate(page, origin + expected)
      assert.deepEqual(await read(), [legacy, { key: 'wiki', label: title, urlTemplate: origin + expected }])
      console.log('R8-3:', kind, width, 'first Enter reached expected URL and request')
    }
    return { cases: chosen.length, actualLocalNavigation: true, isolatedStorage: true }
  } catch (error) {
    const state = await page.evaluate(() => ({ href: location.href, status: document.querySelector('#newtab-custom-bang-status')?.innerText,
      drawer: document.querySelector('#newtab-settings-drawer')?.getAttribute('aria-hidden'), group: document.querySelector('#settings-tab-search')?.outerHTML?.slice(0, 180),
      focused: document.activeElement?.id, input: document.querySelector('.newtab-search-input')?.value, writes: window.qaBangWrites, errors: window.__curatorQa?.errors }))
    throw new Error(stage + ': ' + error.message + ' ' + JSON.stringify(state), { cause: error })
  } finally { await extensionCommand(task, management, 'Extensions.uninstall', { id }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const parent = path.resolve('.tmp-test'); await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'custom-bang-query-'))
  const extension = await prepareIsolatedQaExtension({ name, root, entries: ['newtab'] })
  await appendFile(path.join(extension, 'qa-page.js'), '\n;(' + installProbe.toString() + ')();\n')
  await writeFile(path.join(extension, 'qa-seed.html'), '<!doctype html><script src="/qa-bookmarks.js"></script><title>Isolated custom bangs</title>')
  const server = createServer((request, response) => {
    if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return }
    const received = request.url.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end('<!doctype html><meta charset="utf-8"><title>Local search destination</title><pre id="qa-received">' + received + '</pre>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    await runEgoScenario({ root, space: parseEgoSpaceArg(), title: name, scenarioFile: process.argv[1], exportName: 'checkCustomBangPosition',
      config: { extension, origin: 'http://127.0.0.1:' + server.address().port, only: process.argv.includes('--case') ? process.argv[process.argv.indexOf('--case') + 1] : null,
        screenshot: process.argv.includes('--screenshots') ? path.join(parent, 'r8-3-ambiguous-390.png') : null } })
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}
