import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const optionsRail = '[role="tablist"][aria-label="整理与净化工具模式"]'
const spacesRail = '#newtab-spaces-tabs'

async function checkSlide(page, first, second, reduced) {
  const target = await page.evaluate(({ first, second }) => document.querySelector(first).getAttribute('aria-selected') === 'true' ? second : first, { first, second })
  console.log('CHECK slide:', target, reduced ? 'reduced' : 'normal')
  await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center', inline: 'nearest' }), target)
  await page.waitForFunction(selector => {
    const list = document.querySelector(selector)?.closest('[role="tablist"]')
    const pill = list?.querySelector('.curator-tab-indicator'), active = list?.querySelector('[aria-selected="true"]')
    return pill && active && !pill.hidden && Math.abs(pill.getBoundingClientRect().left - active.getBoundingClientRect().left) <= 1 && !pill.getAnimations().length
  }, target)
  await page.evaluate(selector => {
    const tab = document.querySelector(selector), list = tab.closest('[role="tablist"]'), pill = list.querySelector('.curator-tab-indicator')
    const trace = window.__widgetSlide = { initial: parseFloat(getComputedStyle(pill).getPropertyValue('--active-tab-left')), initialWidth: pill.getBoundingClientRect().width, properties: [] }
    const sample = () => {
      if (tab.getAttribute('aria-selected') !== 'true') return
      const animations = pill.getAnimations().filter(animation => animation instanceof CSSTransition)
      if (animations.some(animation => animation.transitionProperty === 'transform')) {
        trace.properties = animations.map(animation => animation.transitionProperty)
        for (const animation of animations) { animation.pause(); animation.currentTime = animation.effect.getTiming().duration / 2 }
        trace.mid = new DOMMatrixReadOnly(getComputedStyle(pill).transform).m41
        trace.midWidth = pill.getBoundingClientRect().width
        trace.targetWidth = tab.getBoundingClientRect().width
        for (const animation of animations) animation.play()
      }
      trace.target = parseFloat(getComputedStyle(pill).getPropertyValue('--active-tab-left'))
      if (trace.properties.length || matchMedia('(prefers-reduced-motion: reduce)').matches) observer.disconnect()
    }
    const observer = new MutationObserver(sample)
    observer.observe(pill, { attributes: true, attributeFilter: ['style'] })
  }, target)
  await page.click(target)
  await page.waitForFunction(selector => {
    const tab = document.querySelector(selector), pill = tab.closest('[role="tablist"]').querySelector('.curator-tab-indicator')
    const rect = tab.getBoundingClientRect(), indicator = pill.getBoundingClientRect()
    return tab.getAttribute('aria-selected') === 'true' && !pill.hidden && Math.abs(rect.left - indicator.left) <= 1 && Math.abs(rect.width - indicator.width) <= 1 && !pill.getAnimations().length
  }, target)
  const trace = await page.evaluate(() => window.__widgetSlide)
  if (reduced) assert.deepEqual(trace.properties, [])
  else {
    assert.deepEqual(trace.properties, ['transform'])
    assert.ok(trace.mid > Math.min(trace.initial, trace.target) && trace.mid < Math.max(trace.initial, trace.target), target + ': ' + JSON.stringify(trace))
    if (Math.abs(trace.initialWidth - trace.targetWidth) > 1) assert.ok(trace.midWidth > Math.min(trace.initialWidth, trace.targetWidth) && trace.midWidth < Math.max(trace.initialWidth, trace.targetWidth))
  }
}

async function checkRail(page, selector) {
  console.log('CHECK overflow:', selector)
  await page.evaluate(selector => { const rail = document.querySelector(selector); rail.scrollIntoView({ block: 'center' }); rail.scrollLeft = 0 }, selector)
  await page.waitForFunction(selector => document.querySelector(selector)?.dataset.overflowLeft === 'false', selector)
  const measure = () => page.evaluate(selector => {
    const rail = document.querySelector(selector), style = getComputedStyle(rail), rect = rail.getBoundingClientRect()
    return { range: rail.scrollWidth - rail.clientWidth, left: rail.dataset.overflowLeft, right: rail.dataset.overflowRight, mask: style.maskImage, scrollbar: style.scrollbarWidth, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }, selector)
  const start = await measure()
  assert.equal(start.scrollbar, 'none'); assert.equal(start.right, String(start.range > 1))
  if (start.range <= 1) { assert.equal(start.mask, 'none'); return 0 }
  assert.match(start.mask, /16px/)
  await page.mouse.move(start.x, start.y)
  await page.mouse.wheel(0, Math.max(2, Math.min(60, Math.floor(start.range / 2))))
  await page.waitForFunction(selector => document.querySelector(selector).dataset.overflowLeft === 'true', selector)
  const middle = await measure(); assert.equal(middle.right, 'true'); assert.match(middle.mask, /16px/)
  await page.mouse.wheel(0, start.range + 200)
  await page.waitForFunction(selector => document.querySelector(selector).dataset.overflowRight === 'false', selector)
  assert.match((await measure()).mask, /16px/)
  return start.range
}

async function checkVisibleSpace(page, name) {
  await page.waitForFunction(({ selector, name }) => {
    const rail = document.querySelector(selector), tab = rail.querySelector('[aria-selected="true"]')
    if (tab?.textContent !== name) return false
    const bounds = rail.getBoundingClientRect(), tabBox = tab.getBoundingClientRect(), indicator = rail.querySelector('.curator-tab-indicator').getBoundingClientRect()
    return tabBox.left >= bounds.left - 1 && tabBox.right <= bounds.right + 1 && Math.abs(indicator.left - tabBox.left) <= 1 && Math.abs(indicator.right - tabBox.right) <= 1
  }, { selector: spacesRail, name })
}

async function checkTimer(page, coarse) {
  console.log('CHECK timer:', coarse ? 'touch' : 'mouse')
  const headerGeometry = () => page.evaluate(() => {
    const title = document.querySelector('#newtab-focus-heading'), reset = document.querySelector('button[aria-label="重置番茄钟"]')
    const group = reset.parentElement, bounds = group.getBoundingClientRect(), header = title.closest('header').getBoundingClientRect()
    const geometry = node => { const rect = node.getBoundingClientRect(); return [rect.left - header.left, rect.width] }
    const overhead = bounds.width - [...group.children].reduce((width, node) => width + node.getBoundingClientRect().width, 0)
    return { title: geometry(title), controls: geometry(group.parentElement), group: geometry(group), overhead }
  })
  const mouseGeometry = await headerGeometry()
  await page.cdp('Emulation.setTouchEmulationEnabled', coarse ? { enabled: true, maxTouchPoints: 1 } : { enabled: false })
  const geometry = await headerGeometry()
  assert.deepEqual(geometry, mouseGeometry, 'Pointer type changed the title or timer control bounds')
  assert.equal(geometry.overhead, 16, 'Baseline timer chrome: 14px spacing plus two 1px borders')
  for (const [label, nextLabel] of [['开始番茄钟', '暂停番茄钟'], ['重置番茄钟', '开始番茄钟']]) {
    const selector = 'button[aria-label="' + label + '"]'
    await page.waitForFunction(selector => document.querySelector(selector)?.disabled === false, selector)
    await page.evaluate(({ selector, running }) => {
      const button = document.querySelector(selector)
      button.scrollIntoView({ block: 'center', behavior: 'instant' })
      const trace = window.__curatorQa.timerAction = { expected: button.getAttribute('aria-label'), saved: false }
      document.addEventListener('click', event => {
        trace.received = event.target.closest('button')?.getAttribute('aria-label'); trace.trusted = event.isTrusted
      }, { capture: true, once: true })
      const changed = (changes, area) => {
        if (area !== 'local' || changes.curatorBookmarkNewTabFocus?.newValue?.timer?.running !== running) return
        trace.saved = true; chrome.storage.onChanged.removeListener(changed)
      }
      chrome.storage.onChanged.addListener(changed)
    }, { selector, running: nextLabel === '暂停番茄钟' })
    const point = await page.evaluate(({ selector, coarse }) => {
      const button = document.querySelector(selector), rect = button.getBoundingClientRect(), hit = getComputedStyle(button, '::after')
      const width = parseFloat(hit.width), height = parseFloat(hit.height), top = rect.top + parseFloat(hit.top)
      const left = hit.left === 'auto' ? rect.right - parseFloat(hit.right) - width : rect.left + parseFloat(hit.left)
      const phase = button.parentElement.firstElementChild, phaseBox = phase.getBoundingClientRect()
      const misses = []
      for (const dx of [1, width / 2, width - 1]) for (const dy of [1, height / 2, height - 1]) {
        const node = document.elementFromPoint(left + dx, top + dy)
        if (!button.contains(node)) misses.push([left + dx, top + dy, node?.closest('button')?.getAttribute('aria-label') || node?.tagName])
      }
      const x = rect.left + rect.width / 2, y = top + 1
      return { x, y, height, width, left, top, misses, phaseClear: phase.disabled || phase.contains(document.elementFromPoint(phaseBox.right - 1, phaseBox.top + phaseBox.height / 2)), correctPointer: matchMedia('(pointer: coarse)').matches === coarse }
    }, { selector, coarse })
    assert.ok(point.correctPointer && !point.misses.length && point.phaseClear && point.height >= (coarse ? 32 : 24) && point.width >= (coarse ? 32 : 24), label + ': ' + JSON.stringify(point))
    if (coarse) {
      await page.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] })
      await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else await page.mouse.click(point.x, point.y)
    await page.waitForSelector('button[aria-label="' + nextLabel + '"]', { state: 'visible' })
    await page.waitForFunction(() => window.__curatorQa.timerAction.saved)
    const result = await page.evaluate(async () => ({ ...window.__curatorQa.timerAction, running: (await chrome.storage.local.get('curatorBookmarkNewTabFocus')).curatorBookmarkNewTabFocus.timer.running }))
    assert.deepEqual([result.received, result.trusted, result.running], [label, true, nextLabel === '暂停番茄钟'])
  }
  await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: false })
}

async function checkLabels(page, ids) {
  for (const id of ids) {
    console.log('CHECK label:', id)
    const selector = 'label[for="' + id + '"]'
    await page.waitForFunction(id => document.getElementById(id)?.disabled === false, id)
    const before = await page.evaluate(id => {
      const node = document.getElementById(id), label = document.querySelector('label[for="' + id + '"]')
      if (label.control !== node) throw Error('Wrong label target: ' + id)
      if (document.activeElement === node) node.blur()
      window.__fieldFocused = false
      node.addEventListener('focus', () => { window.__fieldFocused = true }, { once: true })
      return node.getAttribute('aria-checked')
    }, id)
    const clickTarget = before === null ? selector : selector + ' > span[id]'
    await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }), clickTarget)
    await page.waitForFunction(selector => {
      const label = document.querySelector(selector), rect = label.getBoundingClientRect()
      return label.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }, clickTarget)
    await page.click(clickTarget)
    assert.ok(await page.evaluate(() => window.__fieldFocused), 'Label did not focus ' + id)
    if (before !== null) assert.notEqual(await page.evaluate(id => document.getElementById(id).getAttribute('aria-checked'), id), before)
    if (await page.evaluate(id => document.getElementById(id).getAttribute('aria-expanded') === 'true', id)) await page.keyboard.press('Escape')
  }
}

async function checkCards(page, width, output) {
  await page.waitForSelector('#settings-bulk-link-import', { state: 'visible' })
  for (const [card, field] of [['#settings-bulk-link-import', '#bulk-link-paste-input'], ['#settings-startpage-export', '#startpage-export-page-title']]) {
    if (!await page.evaluate(id => Boolean(document.querySelector(id)), field)) await page.click(card + ' button[aria-expanded="false"]')
    await page.waitForSelector(field, { state: 'visible' })
  }
  await checkLabels(page, ['bulk-link-paste-input', 'bulk-link-target-folder-control', 'bulk-link-batch-tags', 'bulk-link-clean-tracking', 'bulk-link-skip-existing', 'startpage-export-scope-control', 'startpage-export-page-title', 'startpage-export-include-tags', 'startpage-export-include-notes'])
  await page.waitForSelector('loc=role:group[name="默认主题"]', { state: 'visible' })
  const themes = [['dark','深色'], ['light','浅色'], ['system','跟随系统']]
  for (const [value, name] of themes) {
    await page.click('loc=role:button[name="' + name + '"]')
    for (const [option, optionName] of themes) {
      await page.focus('loc=role:button[name="' + optionName + '"]')
      assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.activeElement.getAttribute('aria-pressed')]), ['startpage-theme-' + option, String(option === value)])
    }
    await checkLabels(page, ['startpage-theme-' + value])
  }
  await page.evaluate(() => document.querySelector('#bulk-link-paste-input').scrollIntoView({ block: 'center', behavior: 'instant' }))
  await page.fill('#bulk-link-paste-input', '[Reference A](https://guide.example/a?utm_source=qa)\n[Reference B](https://guide.example/b)')
  await page.waitForFunction(() => document.querySelectorAll('#settings-bulk-link-import li').length === 2)
  const audit = await page.evaluate(() => {
    const shell = document.querySelector('#settings-bulk-link-import li').closest('ul').parentElement
    const toggles = document.querySelector('label[for="bulk-link-clean-tracking"]').parentElement
    const controls = document.querySelector('#startpage-theme-label').parentElement.parentElement
    const summary = controls.nextElementSibling
    const properties = ['paddingTop','paddingBottom','paddingLeft','paddingRight','rowGap','columnGap','marginTop','marginBottom']
    const issues = []
    for (const node of [shell, shell.firstElementChild, shell.querySelector('li'), toggles, controls, summary, ...document.querySelectorAll('#settings-bulk-link-import .base-input, #settings-bulk-link-import [data-control-size="sm"], #settings-startpage-export [data-control-size="sm"]')]) {
      const style = getComputedStyle(node)
      for (const property of properties) if (parseFloat(style[property]) % 4) issues.push([node.tagName, property, style[property]])
    }
    return { issues, boxes: [shell, toggles, controls, summary].map(node => getComputedStyle(node).borderLeftWidth), overflows: document.documentElement.scrollWidth > innerWidth }
  })
  assert.deepEqual(audit.issues, []); assert.deepEqual(audit.boxes, ['0px','0px','0px','0px']); assert.equal(audit.overflows, false)
  await page.evaluate(() => document.querySelector('#bulk-link-paste-input').scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: path.join(output, 'import-' + width + '.png') })
  await page.evaluate(() => document.querySelector('#startpage-export-scope-control').scrollIntoView({ block: 'center', behavior: 'instant' }))
  await page.click('#startpage-export-scope-control')
  await page.click('loc=role:option[name="全部书签"]')
  await page.evaluate(() => document.querySelector('#startpage-export-preview').scrollIntoView({ block: 'center', behavior: 'instant' }))
  await page.click('#startpage-export-preview'); await page.waitForSelector('#startpage-preview-dialog article', { state: 'visible' })
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#startpage-preview-dialog article')).borderLeftWidth), '0px')
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('#startpage-preview-dialog .curator-dialog-footer button')].every(button => {
    const range = document.createRange(), walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
    const text = walker.nextNode(); if (!text) return false
    range.selectNodeContents(text)
    return range.getClientRects().length === 1 && button.getBoundingClientRect().right <= innerWidth
  })), 'Export actions must remain readable on one line')
  await page.screenshot({ path: path.join(output, 'export-' + width + '.png') })
  await page.click('loc=role:button[name="关闭导航页预览"]')
}

export async function checkWidgetAndCardControls(task, { extension, output }) {
  const manager = task.page('p1'); await manager.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, manager, 'Extensions.loadUnpacked', { path: extension })
  const page = await task.newPage(), base = 'chrome-extension://' + id + '/src/'
  const report = []
  try {
    await page.goto(base + 'options/options.html#general')
    await page.evaluate(async () => {
      if (!chrome.runtime.getManifest().name.startsWith('Curator QA ') || (await chrome.bookmarks.getTree())[0]?.children[0]?.title !== 'QA Bookmarks Bar') throw Error('Expected QA bookmarks')
      const spaces = Array.from({ length: 5 }, (_, index) => ({ id: 'qa-' + index, name: '研究项目工作区 ' + index, items: [], createdAt: 1, updatedAt: 1 }))
      await chrome.storage.local.set({ curatorBookmarkOnboardingState: { version: 1, completed: true }, curatorBookmarkNewTabModuleSettings: { version: 2, spaces: true, digest: true, focus: true, notes: true }, curatorNewtabSpaces: { activeSpaceId: 'qa-0', spaces }, curatorBookmarkContentSnapshotSettings: { autoCaptureOnBookmarkCreate: false } })
      await chrome.bookmarks.create({ parentId: '1', title: 'Widget QA bookmark', url: 'https://qa.example/guide' })
    })
    for (const width of [390,768,1440]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await page.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
      await page.goto(base + 'newtab/newtab.html')
      await page.waitForSelector('#newtab-spaces-tabs [data-space-tab-id="qa-0"]', { state: 'visible' })
      const pairs = [['#newtab-notes-tab-notes','#newtab-notes-tab-snippets'], ['#newtab-digest-tab-inbox','#newtab-digest-tab-rediscover'], ['#newtab-focus-tab-todos','#newtab-focus-tab-habits'], ['#newtab-spaces-tab-pinned','#newtab-spaces-tab-read-later']]
      for (const reduced of [false,true]) {
        await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
        for (const [first,second] of pairs) { await page.waitForSelector(first, { state: 'visible' }); await checkSlide(page, first, second, reduced) }
      }
      const spacesOverflow = await checkRail(page, spacesRail)
      await page.press('#newtab-spaces-tab-read-later', 'Home')
      await page.waitForFunction(() => document.activeElement?.id === 'newtab-spaces-tab-pinned' && document.activeElement.getAttribute('aria-selected') === 'true')
      if (width === 390) {
        assert.ok(spacesOverflow > 1)
        await page.evaluate(() => {
          const trace = window.__curatorQa.spaceChanges = []
          chrome.storage.onChanged.addListener(changes => {
            const state = changes.curatorNewtabSpaces?.newValue
            if (state) trace.push(['storage', state.activeSpaceId, state.spaces.map(space => space.id)])
          })
        })
        await page.click('#newtab-space-create-trigger'); await page.fill('input[aria-label="新场景名称"]', 'QA 新场景'); await page.press('input[aria-label="新场景名称"]', 'Enter')
        await checkVisibleSpace(page, 'QA 新场景')
        const createdId = await page.evaluate(selector => document.querySelector(selector + ' [aria-selected="true"]').dataset.spaceTabId, spacesRail)
        assert.ok(await page.evaluate(selector => document.querySelector(selector).scrollLeft > 0, spacesRail), 'Creating from Home must reveal the appended tab')
        await page.focus('#newtab-focus-sound-toggle')
        for (const [key, name] of [['1','研究项目工作区 0'], ['6','QA 新场景']]) {
          await page.keyboard.press('Alt+Shift+' + key)
          await checkVisibleSpace(page, name)
          assert.equal(await page.evaluate(() => document.activeElement?.id), 'newtab-focus-sound-toggle', 'Revealing a scene stole focus')
        }
        await page.click('loc=role:button[name="删除场景：QA 新场景"]')
        await page.waitForFunction(async () => document.querySelectorAll('#newtab-spaces-tabs [role="tab"]').length === 7 && (await chrome.storage.local.get('curatorNewtabSpaces')).curatorNewtabSpaces.spaces.length === 5)
        const savedIds = await page.evaluate(async () => (await chrome.storage.local.get('curatorNewtabSpaces')).curatorNewtabSpaces.spaces.map(space => space.id))
        assert.deepEqual(savedIds, ['qa-0','qa-1','qa-2','qa-3','qa-4'], 'Only the newly created scene may be deleted')
        const savedScenes = await page.evaluate(() => window.__curatorQa.spaceChanges.filter(([, , ids]) => ids.length === 6))
        assert.ok(savedScenes.length && savedScenes.every(([, , ids]) => ids[5] === createdId), 'Live scene and saved scene must share one ID')
      }
      await checkTimer(page, width === 390)
      await page.goto(base + 'options/options.html#url-cleaner'); await page.waitForSelector(optionsRail, { state: 'visible' })
      const optionsOverflow = await checkRail(page, optionsRail)
      if (width === 390) assert.ok(optionsOverflow > 1)
      await page.screenshot({ path: path.join(output, 'tabs-' + width + '.png') })
      let largeTextOverflow
      if (width === 768) {
        const standard = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
        try {
          await page.cdp('Page.setFontSizes', { fontSizes: { standard: 24 } })
          await page.waitForFunction(selector => { const rail = document.querySelector(selector); return rail.scrollWidth > rail.clientWidth + 1 && rail.dataset.overflowRight === 'true' }, optionsRail)
          largeTextOverflow = await checkRail(page, optionsRail)
          assert.ok(largeTextOverflow > 1)
        } finally { await page.cdp('Page.setFontSizes', { fontSizes: { standard } }) }
      }
      await page.goto(base + 'options/options.html#backup'); await checkCards(page, width, output)
      report.push({ width, spacesOverflow, optionsOverflow, largeTextOverflow }); console.log('PASS widget tabs and data cards at ' + width)
    }
    return report
  } catch (error) {
    const evidence = await page.evaluate(async () => ({ url: location.href, focus: document.activeElement?.id, trace: window.__widgetSlide, errors: window.__curatorQa?.errors, spaceChanges: window.__curatorQa?.spaceChanges, timerAction: window.__curatorQa?.timerAction, savedTimer: (await chrome.storage.local.get('curatorBookmarkNewTabFocus')).curatorBookmarkNewTabFocus?.timer,
      lists: [...document.querySelectorAll('[role="tablist"]')].filter(list => list.offsetWidth).map(list => {
        const active = list.querySelector('[aria-selected="true"]'), indicator = list.querySelector('.curator-tab-indicator')
        const rect = node => node && [node.getBoundingClientRect().x, node.getBoundingClientRect().width]
        return [list.getAttribute('aria-label'), active?.id, active?.textContent, rect(active), rect(indicator), indicator?.style.cssText, list.scrollLeft, list.scrollWidth, list.clientWidth, list.dataset.overflowLeft, list.dataset.overflowRight]
      }) }))
    console.error('Widget and data card failure:', JSON.stringify(evidence))
    throw error
  } finally { await extensionCommand(task, manager, 'Extensions.uninstall', { id }) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { prepareIsolatedQaExtension, runEgoScenario } = await import('../testing/ego-qa-extension.mjs')
  const temp = path.resolve('.tmp'); await mkdir(temp, { recursive: true })
  const root = await mkdtemp(path.join(temp, 'widget-tabs-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Widget Tabs', root })
  await runEgoScenario({ root, title: 'Curator widget tabs ' + Date.now(), scenarioFile: fileURLToPath(import.meta.url), exportName: 'checkWidgetAndCardControls', config: { extension, output: root } })
}
