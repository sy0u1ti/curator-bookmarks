import assert from 'node:assert/strict'
import { mkdtemp, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCommand } from '../testing/ego-extension-command.mjs'
import { checkBulkDiffReuse, prepareBulkDiffFixture } from '../testing/bulk-replace-diff-scenario.mjs'

async function ready(page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

async function checkVisibleToken(page, kind, expected, index = 0, allowEllipsis = false) {
  const token = await page.evaluate(({ kind, index }) => {
    const preview = document.querySelector('[data-quicklink-preview], [data-newtab-quicklink-preview]')
    const node = preview.querySelectorAll('[data-quicklink-segment="' + kind + '"]')[index]
    const bounds = preview.getBoundingClientRect(), rect = node.getBoundingClientRect()
    const firstGlyph = document.createRange()
    firstGlyph.setStart(node.firstChild, 0); firstGlyph.setEnd(node.firstChild, 1)
    const glyph = firstGlyph.getBoundingClientRect()
    const hit = document.elementFromPoint(glyph.x + glyph.width / 2, glyph.y + glyph.height / 2)
    return {
      text: node.textContent, left: rect.left, right: rect.right, glyph: glyph.width, height: rect.height, hit: node.contains(hit),
      inside: glyph.right <= rect.right && rect.left >= Math.max(0, bounds.left) - 1 && rect.right <= Math.min(innerWidth, bounds.right) + 1,
      clipped: node.scrollWidth > node.clientWidth + 1, overflow: getComputedStyle(node).textOverflow
    }
  }, { kind, index })
  assert.equal(token.text, expected)
  assert.ok(token.glyph > 0 && token.height > 0 && token.inside && token.hit, 'Invisible preview text: ' + JSON.stringify(token))
  if (token.clipped) assert.ok(allowEllipsis && token.overflow === 'ellipsis', 'Unexpected token truncation: ' + JSON.stringify(token))
  return token
}

async function checkEscapeExit(page, input, anchor, reduced) {
  await page.waitForFunction(selector => {
    const panel = document.querySelector(selector)?.closest('[data-quicklink-state], .curator-overlay-panel--popover')
    return panel && getComputedStyle(panel).opacity === '1' && !panel.getAnimations().some(animation => animation.playState === 'running')
  }, input)
  await page.evaluate(({ input, anchor }) => {
    const field = document.querySelector(input)
    const panel = field.closest('[data-quicklink-state], .curator-overlay-panel--popover')
    const search = document.querySelector(anchor)
    const top = search.getBoundingClientRect().top
    const inspect = () => {
      const style = getComputedStyle(panel)
      return [document.visibilityState, panel.isConnected, panel.getBoundingClientRect().height, style.display, style.opacity, style.transform, style.transitionDuration, panel.getAnimations().map(item => [item.transitionProperty, item.playState])]
    }
    const trace = window.__quicklinkExit = { trustedEscape: false, closing: false, before: inspect(), events: [], frame: null }
    document.addEventListener('keydown', event => { trace.trustedEscape = event.isTrusted && event.key === 'Escape' }, { once: true, capture: true })
    const closing = () => panel.dataset.quicklinkState === 'closing' || panel.hasAttribute('data-ending-style')
    const observer = new MutationObserver(() => {
      if (!closing()) return
      trace.closing = true
      trace.atClose = inspect()
      sample()
      observer.disconnect()
    })
    observer.observe(panel, { attributes: true, attributeFilter: ['data-quicklink-state', 'data-ending-style'] })
    function sample() {
      if (!closing() || trace.frame) return
      const animations = panel.getAnimations().filter(animation => animation instanceof CSSTransition)
      if (!animations.length) return
      for (const animation of animations) { animation.pause(); animation.currentTime = animation.effect.getTiming().duration / 2 }
      const style = getComputedStyle(panel), matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform)
      trace.frame = {
        properties: animations.map(animation => animation.transitionProperty).sort(), durations: animations.map(animation => animation.effect.getTiming().duration),
        matrix: [matrix.a, matrix.f], opacity: Number(style.opacity), easing: style.transitionTimingFunction,
        shift: search.getBoundingClientRect().top - top, mode: document.documentElement.dataset.motionInput
      }
      for (const animation of animations) animation.play()
    }
    for (const type of ['transitionrun', 'transitionend', 'transitioncancel']) panel.addEventListener(type, event => {
      if (event.target !== panel) return
      trace.events.push([event.type, event.propertyName, event.elapsedTime]); sample()
    })
  }, { input, anchor })
  await page.press(input, 'Escape')
  await page.waitForFunction(selector => !document.querySelector(selector), input)
  const trace = await page.evaluate(() => ({ ...window.__quicklinkExit, errors: window.__curatorQa.errors }))
  assert.ok(trace.trustedEscape && trace.closing && trace.frame, 'Missing keyboard exit: ' + JSON.stringify(trace))
  const frame = trace.frame
  assert.equal(frame.mode, 'keyboard'); assert.equal(frame.shift, 0)
  assert.deepEqual(frame.properties, reduced ? ['opacity'] : ['opacity', 'transform'])
  assert.ok(frame.durations.every(duration => duration === (reduced ? 80 : 150)))
  assert.ok(frame.opacity > 0 && frame.opacity < 1)
  if (reduced) { assert.deepEqual(frame.matrix, [1, 0]); assert.equal(frame.easing, 'linear') }
  else assert.ok(frame.matrix[0] > 0 && frame.matrix[0] < 1)
  return frame
}

async function checkPairQuicklink(page, surface, output) {
  const popup = surface === 'sidepanel'
  const selector = popup ? '[data-quicklink-input=' : '[data-newtab-quicklink-input='
  const first = selector + '"project"]', second = selector + '"ticket"]'
  await page.evaluate(popup => {
    const opener = [...document.querySelectorAll(popup ? '.popup-main-row button' : 'a.bookmark-tile')].find(node => node.textContent.includes('Pair QA'))
    opener.focus(); opener.click()
  }, popup)
  await page.waitForFunction(selector => document.activeElement?.matches(selector), first)
  if (popup) {
    await page.fill(first, 'discard-me'); await page.press(first, 'Enter')
    await page.waitForSelector('#popup-quicklink-error', { state: 'visible' })
    await page.evaluate(() => {
      const bar = document.querySelector('#popup-quicklink-bar')
      const opener = [...document.querySelectorAll('.popup-main-row button')].find(button => button.textContent.includes('Pair QA'))
      const observer = new MutationObserver(() => {
        if (bar.dataset.quicklinkState !== 'closing') return
        observer.disconnect(); window.__curatorQa.reopenedWhileClosing = bar.isConnected
        opener.focus(); opener.click()
      })
      observer.observe(bar, { attributes: true, attributeFilter: ['data-quicklink-state'] })
    })
    await page.press(second, 'Escape')
    await page.waitForFunction(() => window.__curatorQa.reopenedWhileClosing && document.querySelector('#popup-quicklink-bar')?.dataset.quicklinkState === 'open')
    await ready(page)
    assert.deepEqual(await page.evaluate(first => [document.querySelector(first).value, Boolean(document.querySelector('#popup-quicklink-error')), document.activeElement.matches(first)], first), ['', false, true])
  }
  const long = '前端设计与实现规范', short = 'ENG-42'
  const fillPair = async (project, ticket) => {
    await page.fill(first, project); await page.fill(second, ticket)
    const left = await checkVisibleToken(page, 'value', encodeURIComponent(project), 0, project === long)
    const right = await checkVisibleToken(page, 'value', encodeURIComponent(ticket), 1, ticket === long)
    assert.ok(left.right <= right.left + 1)
  }
  await page.fill(first, long)
  await checkVisibleToken(page, 'value', encodeURIComponent(long), 0, true)
  await checkVisibleToken(page, 'placeholder', '{ticket}')
  await fillPair(short, long); await fillPair(long, short)
  await page.waitForFunction(selector => {
    const panel = document.querySelector(selector).closest('[data-quicklink-state], .curator-overlay-panel--popover')
    return getComputedStyle(panel).opacity === '1' && !panel.getAnimations().some(animation => animation.playState === 'running')
  }, first)
  await page.screenshot({ path: path.join(output, 'two-parameters-' + surface + '.png') })
  const fullUrl = 'https://x.test/' + encodeURIComponent(long) + '/' + short
  if (popup) {
    await page.press(second, 'Control+Enter')
    await page.waitForFunction(url => window.__curatorQa.createdTabs.at(-1)?.url === url, fullUrl)
    assert.equal(await page.evaluate(() => window.__curatorQa.createdTabs.at(-1).active), false)
  } else {
    await page.evaluate(() => {
      const original = window.open
      window.open = (url, destination) => { window.open = original; window.__curatorQa.pairOpen = [url, destination]; return null }
    })
    await page.press(second, 'Control+Enter')
    assert.deepEqual(await page.evaluate(() => window.__curatorQa.pairOpen), [fullUrl, '_blank'])
  }
  await page.waitForFunction(selector => !document.querySelector(selector), first)
}

export async function checkEditingPreviews(task, { extension, output }) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: extension })
  const base = 'chrome-extension://' + id + '/src/'
  const target = await task.newPage()
  const template = 'https://docs.example.com/engineering/handbook/issue-tracker/{ticket}'
  const report = []
  const open = async surface => {
    await target.goto(base + surface)
    await ready(target)
  }
  const status = value => target.waitForFunction(expected => document.querySelector('[data-inline-regex-status]')?.dataset.inlineRegexStatus === expected, value)
  const geometry = () => target.evaluate(() => {
    const result = document.querySelector('[aria-labelledby="bulk-replace-preview-title"]')
    const action = document.querySelector('#bulk-replace-regex-feedback').parentElement.nextElementSibling
    const top = node => { let value = node.getBoundingClientRect().top; for (let parent = node.parentElement; parent; parent = parent.parentElement) value += parent.scrollTop; return value }
    return [top(action), top(result), document.querySelector('#bulk-replace-regex-feedback').clientHeight]
  })
  const media = value => target.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
  try {
    await open('options/options.html#general')
    await target.evaluate(async template => {
      const tree = await chrome.bookmarks.getTree()
      if (!chrome.runtime.getManifest().name.startsWith('Curator QA ') || tree[0]?.children[0]?.title !== 'QA Bookmarks Bar') throw Error('Refusing to use non-QA bookmarks')
      await chrome.storage.local.set({ curatorBookmarkOnboardingState: { version: 1, completed: true }, curatorBookmarkContentSnapshotSettings: { autoCaptureOnBookmarkCreate: false }, curatorBookmarkNewTabFolderSettings: { browseMode: 'expanded', sourceIds: ['1'] } })
      await chrome.bookmarks.create({ parentId: '1', title: '(3) React 19 - 知乎', url: 'http://docs.example.com/v1/guide' })
      await chrome.bookmarks.create({ parentId: '1', title: 'Quicklink QA', url: template })
      await chrome.bookmarks.create({ parentId: '1', title: 'Pair QA', url: 'https://x.test/{project}/{ticket}' })
    }, template)
    for (const width of [390, 768, 1440]) {
      await target.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await target.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
      await media('no-preference')
      await open('options/options.html#url-cleaner:replace')
      await target.waitForSelector('#bulk-replace-find', { state: 'visible' })
      await target.waitForFunction(() => document.querySelector('#bulk-replace-regex-toggle')?.disabled === false)
      await target.click('loc=role:switch[name="正则表达式"]')
      await target.fill('#bulk-replace-find', '^http://(docs[.]example[.]com)/v1/(.*)$')
      await target.fill('#bulk-replace-target', 'https://$1/v2/$2')
      await target.click('loc=role:button[name="预览替换"]')
      await target.waitForSelector('#bulk-replace-preview-title', { state: 'visible' })
      const row = await target.evaluate(() => {
        const section = document.querySelector('[aria-labelledby="bulk-replace-preview-title"]'), item = section.querySelector('li')
        const parts = kind => Array.from(item.querySelectorAll('[data-diff-segment="' + kind + '"]'), node => node.textContent)
        return { removed: parts('removed'), added: parts('added'), padding: [section.firstElementChild, item].map(node => getComputedStyle(node).paddingTop), overflow: document.documentElement.scrollWidth - innerWidth }
      })
      assert.deepEqual(row.removed, ['1']); assert.deepEqual(row.added, ['s', '2']); assert.deepEqual(row.padding, ['12px', '12px']); assert.ok(row.overflow <= 0)
      await target.fill('#bulk-replace-regex-sample', 'https://x.test/abc')
      await target.fill('#bulk-replace-target', '$1-x')
      await target.fill('#bulk-replace-find', '(abc)')
      await status('matched'); await ready(target)
      assert.match(await target.evaluate(() => document.querySelector('[data-inline-regex-output]').textContent), /abc-x$/)
      const baseline = await geometry()
      await target.fill('#bulk-replace-find', '['); await status('invalid'); await ready(target)
      assert.match(await target.evaluate(() => document.querySelector('#bulk-replace-regex-feedback [role="alert"]').textContent), /语法/)
      assert.deepEqual(await geometry(), baseline)
      await target.fill('#bulk-replace-find', '(a)'); await target.fill('#bulk-replace-regex-sample', 'https://x.test/' + 'a'.repeat(400)); await status('matched'); await ready(target)
      const long = await target.evaluate(() => { const slot = document.querySelector('#bulk-replace-regex-feedback'); return [document.querySelector('[data-inline-regex-status]').textContent, slot.textContent.includes('前 64 处'), slot.scrollHeight > slot.clientHeight] })
      assert.deepEqual(long, ['命中 400 处', true, true]); assert.deepEqual(await geometry(), baseline)
      await target.screenshot({ path: path.join(output, 'regex-' + width + '.png') })
      await open('options/options.html#url-cleaner:titles')
      await target.waitForSelector('#url-title-cleaner-panel [data-diff-segment="removed"]', { state: 'visible' })
      const title = await target.evaluate(() => { const parts = [...document.querySelector('#url-title-cleaner-panel li').querySelectorAll('[data-diff-segment]')]; return { removed: parts.filter(node => node.dataset.diffSegment === 'removed').map(node => node.textContent), colors: parts.filter(node => node.dataset.diffSegment === 'unchanged').map(node => getComputedStyle(node).color), neutral: getComputedStyle(document.querySelector('#url-title-cleaner-panel .text-ds-text-secondary')).color } })
      assert.deepEqual(title.removed, ['(3) ', ' - 知乎']); assert.equal(title.colors.at(-1), title.neutral)
      await open(width === 390 ? 'sidepanel/sidepanel.html' : 'popup/popup.html')
      const input = '[data-quicklink-input="ticket"]'
      const show = async () => {
        await target.waitForFunction(() => [...document.querySelectorAll('.popup-main-row button')].some(button => button.textContent.includes('Quicklink QA')))
        await target.evaluate(() => [...document.querySelectorAll('.popup-main-row button')].find(button => button.textContent.includes('Quicklink QA')).click())
        await target.waitForSelector(input, { state: 'visible' })
        await target.waitForFunction(() => { const bar = document.querySelector('#popup-quicklink-bar'); return bar?.dataset.quicklinkState === 'open' && Number(getComputedStyle(bar).opacity) === 1 })
        await checkVisibleToken(target, 'placeholder', '{ticket}')
        await target.fill(input, 'ENG-42')
        await checkVisibleToken(target, 'value', 'ENG-42')
      }
      const motion = []
      for (const reduced of [false, true]) {
        await media(reduced ? 'reduce' : 'no-preference'); await show()
        if (!reduced) await target.screenshot({ path: path.join(output, 'popup-quicklink-' + width + '.png') })
        const frame = await checkEscapeExit(target, input, '#search-input', reduced)
        if (!reduced) assert.ok(frame.matrix[1] < 0 && frame.matrix[1] > -4)
        motion.push(frame)
      }
      for (const modifier of ['ctrlKey', 'metaKey']) {
        await show()
        const before = await target.evaluate(key => {
          const qa = window.__curatorQa, before = [qa.createdTabs.length, qa.updatedTabs.length]
          document.querySelector('[data-quicklink-input="ticket"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, [key]: true, bubbles: true, cancelable: true }))
          return before
        }, modifier)
        await target.waitForFunction(count => window.__curatorQa.createdTabs.length > count, before[0])
        const last = await target.evaluate(() => { const qa = window.__curatorQa, tab = qa.createdTabs.at(-1); return [tab.url, tab.active, qa.updatedTabs.length] })
        assert.deepEqual(last, [template.replace('{ticket}', 'ENG-42'), false, before[1]])
        await target.waitForFunction(() => !document.querySelector('#popup-quicklink-bar'))
      }
      if (width === 390) { await media('no-preference'); await checkPairQuicklink(target, 'sidepanel', output) }
      await open('newtab/newtab.html')
      await target.waitForFunction(() => [...document.querySelectorAll('a.bookmark-tile')].some(node => node.textContent.includes('Quicklink QA')))
      const newtabMotion = []
      for (const reduced of [false, true]) {
        await media(reduced ? 'reduce' : 'no-preference')
        await target.evaluate(() => [...document.querySelectorAll('a.bookmark-tile')].find(node => node.textContent.includes('Quicklink QA')).click())
        const newtabInput = '[data-newtab-quicklink-input="ticket"]'
        await target.waitForSelector(newtabInput, { state: 'visible' })
        await checkVisibleToken(target, 'placeholder', '{ticket}')
        await target.fill(newtabInput, 'ENG-42')
        await checkVisibleToken(target, 'value', 'ENG-42')
        if (!reduced) await target.screenshot({ path: path.join(output, 'quicklink-' + width + '.png') })
        newtabMotion.push(await checkEscapeExit(target, newtabInput, '.newtab-search-input', reduced))
      }
      if (width === 390) { await media('no-preference'); await checkPairQuicklink(target, 'newtab', output) }
      report.push({ width, row, feedbackHeight: baseline[2], anchorShift: 0, motion, newtabMotion, shortcuts: ['Ctrl+Alt', 'Meta+Alt'] })
    }
    return { viewports: report, resultDiffCalls: await checkBulkDiffReuse(target, id) }
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { prepareIsolatedQaExtension, runEgoScenario } = await import('../testing/ego-qa-extension.mjs')
  const temp = path.resolve('.tmp'); await mkdir(temp, { recursive: true })
  const root = await mkdtemp(path.join(temp, 'editing-previews-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Editing Previews', root })
  await prepareBulkDiffFixture(extension)
  await runEgoScenario({ root, title: 'Curator editing previews ' + Date.now(), scenarioFile: fileURLToPath(import.meta.url), exportName: 'checkEditingPreviews', config: { extension, output: root } })
}
