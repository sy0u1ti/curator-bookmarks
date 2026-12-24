/** @dynamic-entry */
export async function runSearchExpansionChecks(page, origin, directory) {
  const report = { checks: [], failures: [], measurements: [], recordings: [] }
  const check = (name, pass, detail) => {
    const result = { name, pass: Boolean(pass), detail }
    report.checks.push(result)
    if (!pass) report.failures.push(result)
  }
  const record = label => page.evaluate(label => {
    const rect = selector => {
      const node = document.querySelector(selector)
      if (!node) return null
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    const state = window.__searchExpansion = { label, start: performance.now(), done: false, frames: [], changes: [] }
    const shell = document.querySelector('.newtab-search-shell')
    const observer = new MutationObserver(mutations => {
      if (mutations.some(mutation => mutation.attributeName === 'data-panel-open')) {
        state.changes.push({ at: performance.now() - state.start, open: shell.dataset.panelOpen })
      }
    })
    observer.observe(shell, { attributes: true, attributeFilter: ['data-panel-open'] })
    const sample = () => {
      const panel = document.getElementById('newtab-search-suggestions-panel')
      const css = panel && getComputedStyle(panel)
      const rows = [...document.querySelectorAll('.newtab-search-panel-content [role="option"]')]
      const row = rows[0]
      state.frames.push({
        time: performance.now() - state.start,
        panel: rect('#newtab-search-suggestions-panel'),
        glass: rect('.newtab-search-surface'), form: rect('.newtab-search'),
        slot: rect('.newtab-search-slot'), bookmark: rect('.bookmark-tile'), row: rect('.newtab-search-suggestion'),
        opacity: css ? Number(css.opacity) : 0,
        transform: css?.transform,
        rowTransform: row && getComputedStyle(row).transform,
        rowTransition: row && getComputedStyle(row).transitionDuration,
        resultCount: rows.length,
        minResultOpacity: Math.min(1, ...rows.map(item => {
          const copy = item.querySelector('.newtab-search-suggestion-copy')
          return Number(getComputedStyle(item).opacity) * (copy ? Number(getComputedStyle(copy).opacity) : 1)
        })),
        movingRows: rows.some(item => getComputedStyle(item).transform !== 'none'),
        ghosts: document.querySelectorAll('.curator-list-exit-ghost').length,
        heightTransition: panel?.getAnimations().filter(animation => animation.transitionProperty === 'grid-template-rows')
          .map(animation => ({ duration: animation.effect.getTiming().duration, time: animation.currentTime, state: animation.playState })) || [],
        keyboard: document.documentElement.dataset.motionInput,
        open: shell.dataset.panelOpen,
        inert: panel?.inert,
        hidden: panel?.getAttribute('aria-hidden'),
        activeDescendant: document.querySelector('.newtab-search-input')?.getAttribute('aria-activedescendant')
      })
      if (performance.now() - state.start < 600) requestAnimationFrame(sample)
      else { state.done = true; observer.disconnect() }
    }
    requestAnimationFrame(sample)
  }, label)
  const finish = async () => {
    await page.waitForFunction(() => window.__searchExpansion.done, undefined, { timeout: 5000 })
    const value = await page.evaluate(() => window.__searchExpansion)
    report.recordings.push(value)
    return value
  }
  const reset = async () => {
    await page.fill('.newtab-search-input', '')
    await page.waitForFunction(() => !document.getElementById('newtab-search-suggestions-panel') ||
      document.getElementById('newtab-search-suggestions-panel').hidden)
  }
  const stationary = (name, frames) => {
    const first = frames[0]
    const delta = key => Math.max(0, ...frames.filter(frame => frame[key] && first[key]).flatMap(frame =>
      ['x', 'y', 'width', 'height'].map(axis => Math.abs(frame[key][axis] - first[key][axis]))
    ))
    check(`${name}/input-stays-put`, delta('form') < 0.1, delta('form'))
    check(`${name}/bookmarks-stay-put`, delta('bookmark') < 0.1, delta('bookmark'))
    check(`${name}/slot-stays-put`, delta('slot') < 0.1, delta('slot'))
    check(`${name}/no-text-stretch`, frames.every(frame =>
      (!frame.transform || frame.transform === 'none') && (!frame.rowTransform || frame.rowTransform === 'none')))
  }

  await page.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.cdp('Page.startScreencast', { format: 'jpeg', quality: 10, maxWidth: 160, maxHeight: 120, everyNthFrame: 1 })
  await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await page.goto(`${origin}/src/newtab/newtab.html?defer-index`)
  await page.waitForSelector('.bookmark-tile')
  await page.click('.newtab-search-commands', { label: 'browse search commands' })
  await page.waitForSelector('.newtab-search-suggestion')
  check('commands/browse-from-empty-input', await page.evaluate(() => {
    const input = document.querySelector('.newtab-search-input')
    return document.activeElement === input && input.value === '/' &&
      document.querySelector('.newtab-search-section-label')?.innerText === '快捷命令' &&
      document.querySelector('.newtab-search-hint')?.innerText.includes('执行') &&
      document.querySelector('.newtab-search-suggestion.command .newtab-search-suggestion-mark svg') !== null
  }))
  await page.fill('.newtab-search-input', 'work.example')
  check('cold-start/retains-inert-results', await page.evaluate(() => {
    const list = document.querySelector('#newtab-search-suggestions')
    return list?.inert && list.children.length > 0 && !list.hidden &&
      document.querySelector('.newtab-search-hint')?.innerText.includes('正在准备索引')
  }))
  await page.evaluate(() => window.__releaseIdle())
  await page.waitForFunction(() => document.querySelector('.newtab-search-suggestion')?.innerText.includes('work.example'))
  check('cold-start/shows-latest-query', await page.evaluate(() =>
    !document.querySelector('#newtab-search-suggestions').closest('[inert]') && !window.__glassFixture.errors.length))

  for (const width of [1440, 768, 390]) {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 1000, deviceScaleFactor: 1, mobile: false })
    await page.goto(`${origin}/src/newtab/newtab.html`)
    await page.waitForSelector('.bookmark-tile')
    await page.waitForFunction(() => !document.getElementById('newtab-bookmark-preboot') &&
      performance.getEntriesByName('newtab.searchReady', 'mark').length > 0)
    await page.focus('.newtab-search-input')
    await page.waitForFunction(() => {
      const css = getComputedStyle(document.querySelector('.newtab-search-shell'))
      return Math.abs(parseFloat(css.top) - parseFloat(css.getPropertyValue('--ds-hover-lift'))) < 0.01
    })
    if (width === 1440) console.log((await page.snapshot()).slice(0, 1700))
    await record(`open-${width}`)
    await page.keyboard.type('e')
    const opened = await finish()
    check(`${width}/bookmarks-first`, await page.evaluate(() =>
      document.querySelector('.newtab-search-suggestion')?.dataset.suggestionKey.startsWith('bookmark:')))
    const visible = opened.frames.filter(frame => frame.panel && frame.panel.height > 0)
    const final = visible.at(-1)?.panel.height || 0
    const intermediate = visible.filter(frame => frame.panel.height > 1 && frame.panel.height < final - 1)
    const durations = [...new Set(visible.flatMap(frame => frame.heightTransition.map(transition => transition.duration)))]
    check(`${width}/keyboard-opens-with-accordion`, final > 40 && intermediate.length >= 3 &&
      durations.some(duration => duration > 0 && duration <= 300), { final, intermediate: intermediate.length, durations })
    check(`${width}/height-grows-monotonically`, visible.every((frame, index) =>
      index === 0 || frame.panel.height >= visible[index - 1].panel.height - 0.5))
    check(`${width}/glass-follows-results`, visible.every(frame =>
      Math.abs(frame.glass.height - frame.form.height - frame.panel.height) < 0.5))
    stationary(`${width}/open`, opened.frames)
    report.measurements.push({ width, height: final, intermediate: intermediate.length, durations })
    await page.screenshot({ path: `${directory}/open-${width}.png` })
    await record(`continue-${width}`)
    await page.keyboard.type('xample', { delay: 30 })
    const continued = await finish()
    check(`${width}/typing-does-not-replay-reveal`, continued.changes.length === 0 &&
      continued.frames.every(frame => frame.heightTransition.length === 0 && frame.open === 'true'))
    check(`${width}/rows-still-update-immediately`, continued.frames.every(frame =>
      !frame.rowTransition || frame.rowTransition.split(',').every(time => parseFloat(time) === 0)))
    check(`${width}/reordering-keeps-results-readable`, continued.frames.every(frame =>
      frame.resultCount && frame.minResultOpacity >= 0.75 && !frame.movingRows && !frame.ghosts))
    await record(`close-${width}`)
    await page.press('.newtab-search-input', 'Escape')
    const closed = await finish()
    const closing = closed.frames.filter(frame => frame.panel && frame.panel.height > 0)
    check(`${width}/escape-collapses-with-accordion`, closing.filter(frame => frame.panel.height > 1 && frame.panel.height < final - 1).length >= 2)
    check(`${width}/outgoing-results-inert`, closed.frames.filter(frame => frame.open === 'false' && frame.panel).every(frame =>
      frame.inert && frame.hidden === 'true' && !frame.activeDescendant))
    check(`${width}/collapsed-panel-removed`, !closed.frames.at(-1).panel || closed.frames.at(-1).panel.height === 0)
    stationary(`${width}/close`, closed.frames)

    await reset()
    await record(`reverse-${width}`)
    await page.keyboard.type('e')
    await page.waitForFunction(() => {
      const panel = document.getElementById('newtab-search-suggestions-panel')
      return panel && panel.getAnimations().some(animation => animation.transitionProperty === 'grid-template-rows')
    }, undefined, { timeout: 1000 }).catch(() => {})
    await page.press('.newtab-search-input', 'Escape')
    await page.keyboard.type('x')
    const reversal = await finish()
    check(`${width}/interrupted-reveal-finishes-open`, reversal.frames.at(-1).open === 'true' &&
      reversal.frames.at(-1).panel.height > 40 && !reversal.frames.at(-1).inert)
    check(`${width}/interrupted-reveal-no-duplicate-panel`, await page.evaluate(() => document.querySelectorAll('#newtab-search-suggestions-panel').length === 1))
    check(`${width}/no-runtime-errors`, await page.evaluate(() => window.__glassFixture.errors.length === 0),
      await page.evaluate(() => window.__glassFixture.errors))
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 380, deviceScaleFactor: 1, mobile: false })
  await page.fill('.newtab-search-input', 'work.example')
  await page.waitForFunction(() => document.querySelector('.newtab-search-suggestion')?.innerText.includes('work.example'))
  await record('replace-results')
  await page.fill('.newtab-search-input', 'read.example')
  await page.waitForFunction(() => document.querySelector('.newtab-search-suggestion')?.innerText.includes('read.example'))
  const replaced = await finish()
  check('replacement/no-blank-or-ghost-rows', replaced.frames.every(frame =>
    frame.resultCount && frame.minResultOpacity >= 0.75 && !frame.ghosts && !frame.movingRows))
  stationary('replacement', replaced.frames)

  await page.fill('.newtab-search-input', 'example')
  await page.waitForFunction(() => document.querySelectorAll('.newtab-search-suggestion').length === 6)
  await page.keyboard.press('ArrowUp')
  const last = await page.evaluate(() => {
    const panel = document.querySelector('.newtab-search-panel-content')
    const option = document.querySelector('.newtab-search-suggestion:last-child[aria-selected="true"]')
    const input = document.querySelector('.newtab-search-input')
    const bounds = panel.getBoundingClientRect()
    const row = option?.getBoundingClientRect()
    const hint = document.querySelector('.newtab-search-hint').getBoundingClientRect()
    return {
      visible: row && row.top >= bounds.top && row.bottom <= bounds.bottom,
      hintVisible: row && row.bottom <= hint.top && hint.bottom <= innerHeight && hint.height > 0,
      focused: document.activeElement === input && input.getAttribute('aria-activedescendant') === option?.id,
      scrollTop: panel.scrollTop
    }
  })
  check('keyboard/last-result-visible', last.visible && last.focused && last.scrollTop > 0, last)
  check('keyboard/actions-stay-visible', last.hintVisible, last)
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 310, deviceScaleFactor: 1, mobile: false })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  check('keyboard/resize-keeps-selection-in-view', await page.evaluate(() => {
    const row = document.querySelector('.newtab-search-suggestion.active')?.getBoundingClientRect()
    const hint = document.querySelector('.newtab-search-hint').getBoundingClientRect()
    return row && row.bottom <= hint.top && hint.bottom <= innerHeight
  }))
  const selected = await page.evaluate(() => document.querySelector('.newtab-search-suggestion.active')?.dataset.suggestionKey)
  await page.keyboard.press('Shift+F10')
  await page.waitForSelector('[aria-label="书签设置"]')
  check('keyboard/menu-fits-short-window', await page.evaluate(() => {
    const menu = document.querySelector('.bookmark-edit-menu')
    const bounds = menu.getBoundingClientRect()
    return bounds.top >= 0 && bounds.bottom <= innerHeight && menu.scrollHeight > menu.clientHeight &&
      getComputedStyle(menu).overflowY === 'auto'
  }))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('.newtab-search-input')?.getAttribute('aria-expanded') === 'true')
  check('keyboard/return-to-result', await page.evaluate(selected => {
    const input = document.querySelector('.newtab-search-input')
    const option = document.getElementById(input.getAttribute('aria-activedescendant'))
    return document.activeElement === input && input.value === 'example' && option?.dataset.suggestionKey === selected
  }, selected))
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 380, deviceScaleFactor: 1, mobile: false })
  await page.keyboard.press('ArrowDown')
  check('keyboard/wraps-back-to-top', await page.evaluate(() =>
    document.querySelector('.newtab-search-panel-content').scrollTop === 0 &&
    Boolean(document.querySelector('.newtab-search-suggestion:first-child[aria-selected="true"]'))))
  await page.keyboard.press('ArrowUp')
  await page.fill('.newtab-search-input', 'example.test')
  await page.waitForFunction(() => document.querySelector('.newtab-search-suggestion mark')?.innerText === 'example.test')
  check('replacement/starts-at-top', await page.evaluate(() => document.querySelector('.newtab-search-panel-content').scrollTop === 0))

  await page.keyboard.press('Control+a')
  await page.cdp('Input.imeSetComposition', { text: 'sheji', selectionStart: 5, selectionEnd: 5 })
  check('ime/keeps-inactive-results', await page.evaluate(() => {
    const list = document.querySelector('#newtab-search-suggestions')
    return list.inert && list.getAttribute('aria-busy') === 'true' && list.children.length === 6 &&
      !document.querySelector('.newtab-search-input').hasAttribute('aria-activedescendant')
  }))
  await page.cdp('Input.insertText', { text: '设计' })
  await page.waitForFunction(() => document.querySelector('.newtab-search-suggestion')?.innerText.includes('设计规范'))
  check('ime/commits-new-results', await page.evaluate(() =>
    !document.querySelector('#newtab-search-suggestions').closest('[inert]')))
  await page.fill('.newtab-search-input', 'sheji')
  await page.waitForFunction(() => !document.querySelector('#newtab-search-suggestions')?.closest('[inert]'))
  check('pinyin/highlights-original-characters', await page.evaluate(() =>
    document.querySelector('.newtab-search-suggestion strong mark')?.textContent === '设计'))

  await page.evaluate(() => {
    if (chrome.runtime.id !== 'curator-glass-fixture') throw Error('Expected isolated tab fixture')
    const tabs = Array.from({ length: 24 }, (_, index) => ({
      id: index + 1, windowId: 1, title: `${index % 2 ? '阅读' : '工作'} ${index}`, url: `https://qa.example.test/${index}`
    }))
    chrome.tabs.query = (_query, callback) => {
      if (callback) queueMicrotask(() => callback(tabs))
      return Promise.resolve(tabs)
    }
  })
  await page.fill('.newtab-search-input', '/tabs 工作')
  await page.waitForFunction(() => document.querySelectorAll('[data-newtab-open-tab]').length === 12)
  await page.keyboard.press('ArrowUp')
  check('tabs/last-result-visible', await page.evaluate(() => {
    const input = document.querySelector('.newtab-search-input')
    const active = document.getElementById(input.getAttribute('aria-activedescendant'))
    const list = document.getElementById(input.getAttribute('aria-controls'))
    const row = active?.getBoundingClientRect()
    const bounds = list?.getBoundingClientRect()
    const panel = document.querySelector('.newtab-search-panel-content')
    return active?.dataset.newtabOpenTab === '23' && list.scrollTop > 0 &&
      panel.scrollHeight <= panel.clientHeight + 1 && row.top >= bounds.top && row.bottom <= bounds.bottom
  }))
  await record('replace-tabs')
  await page.fill('.newtab-search-input', '/tabs 阅读')
  await page.waitForSelector('[data-newtab-open-tab="2"]')
  const tabs = await finish()
  check('tabs/keeps-results-readable', tabs.frames.every(frame =>
    frame.resultCount && frame.minResultOpacity >= 0.75 && !frame.movingRows && !frame.ghosts))
  check('tabs/new-filter-starts-at-top', await page.evaluate(() =>
    document.querySelector('#newtab-open-tabs-list').scrollTop === 0 &&
    document.querySelector('[data-newtab-open-tab="2"]').getAttribute('aria-selected') === 'true'))

  await reset()
  await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await record('reduced-motion')
  await page.keyboard.type('e')
  const reduced = await finish()
  check('reduced-motion/no-height-transition', reduced.frames.every(frame => frame.heightTransition.length === 0))
  check('reduced-motion/results-visible', reduced.frames.at(-1).panel.height > 40 && reduced.frames.at(-1).opacity === 1)
  check('reduced-motion/results-fully-opaque', reduced.frames.every(frame => frame.minResultOpacity === 1))
  await reset()
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 410, deviceScaleFactor: 1, mobile: false })
  await page.evaluate(async () => {
    if (chrome.runtime.id !== 'curator-glass-fixture') throw Error('Expected isolated search settings')
    const key = 'curatorBookmarkNewTabSearchSettings'
    const settings = (await chrome.storage.local.get(key))[key]
    await chrome.storage.local.set({ [key]: { ...settings, offsetY: 200 } })
  })
  await page.waitForFunction(() => document.querySelector('.newtab-search').getBoundingClientRect().top > 220)
  await page.fill('.newtab-search-input', 'example')
  await page.waitForSelector('.newtab-search-suggestion')
  await page.keyboard.press('ArrowUp')
  check('low-field/results-clear-the-toolbar', await page.evaluate(() => {
    const surface = document.querySelector('.newtab-search-surface').getBoundingClientRect()
    const toolbar = document.getElementById('newtab-settings-trigger').getBoundingClientRect()
    const field = document.querySelector('.newtab-search').getBoundingClientRect()
    const row = document.querySelector('.newtab-search-suggestion.active')?.getBoundingClientRect()
    return surface.top > toolbar.bottom && surface.bottom <= innerHeight &&
      row && row.top >= surface.top && row.bottom <= field.top
  }))
  await page.cdp('Emulation.setEmulatedMedia', { features: [] })
  await page.cdp('Page.stopScreencast')
  return report
}
