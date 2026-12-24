import assert from 'node:assert/strict'

/** @dynamic-entry */
export async function runMotionCoverage(page) {
  const report = {}
  const passed = (name, description) => {
    report[name] = description
    console.log(`PASS ${name}: ${description}`)
  }
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false })
  await page.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  const tokens = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    const milliseconds = name => {
      const value = style.getPropertyValue(name).trim()
      return Number.parseFloat(value) * (value.endsWith('ms') ? 1 : 1000)
    }
    return {
      spring: style.getPropertyValue('--ds-ease-spring').trim(),
      controlEasing: style.getPropertyValue('--ds-ease-standard').trim(),
      surfaceEasing: style.getPropertyValue('--ds-ease-settle').trim(),
      controlDuration: milliseconds('--ds-motion-control'),
      stateDuration: milliseconds('--ds-motion-state'),
      dropdownClose: milliseconds('--dropdown-close-dur'),
      pressScale: Number.parseFloat(style.getPropertyValue('--ds-press-scale'))
    }
  })
  assert.equal(tokens.pressScale, 0.96, 'Small controls use Magpie press feedback; full-width rows opt out')
  assert.ok(tokens.controlDuration <= 160, 'Button feedback must not inherit the longer surface spring')
  await page.evaluate(() => {
    window.__motionLog = []
    const selectors = [
      '.base-select-popup', '.t-toggle-thumb', '.options-switch-thumb', '.t-segmented',
      '#motion-button', '#motion-unstyled-button', '#motion-icon-button', '#motion-card-button', '#motion-row-button',
      '.base-slider-thumb', '#outer-panel', '#inner-panel',
      '.t-acc-panel:has(#selection-actions)', '#motion-backdrop', '#motion-dialog',
      '.curator-overlay-panel--menu', '#motion-clear'
    ]
    document.addEventListener('transitionrun', event => {
      for (const selector of selectors) {
        if (!event.target.matches(selector)) continue
        const animation = event.target.getAnimations({ subtree: true }).find(item =>
          item.effect.target === event.target &&
          (item.effect.pseudoElement || '') === event.pseudoElement &&
          item.transitionProperty === event.propertyName)
        if (!animation) continue
        window.__motionLog.push({
          selector, property: event.propertyName, pseudo: event.pseudoElement,
          duration: animation.effect.getTiming().duration, easing: animation.effect.getTiming().easing,
          inert: event.target.inert,
          ending: event.target.hasAttribute('data-ending-style') || event.target.hasAttribute('data-closed'),
          frames: animation.effect.getKeyframes()
        })
      }
    }, true)
  })
  const settle = selector => page.waitForFunction(selector => {
    const element = document.querySelector(selector)
    return element && !element.hasAttribute('data-starting-style') && !element.hasAttribute('data-ending-style') &&
      element.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished')
  }, selector, { timeout: 5000 })
  const log = selector => page.evaluate(selector => window.__motionLog.filter(event => event.selector === selector), selector)
  const normalizeEasing = easing => easing.replace(/-?(?:\d+\.?\d*|\.\d+)/g, value => String(Number(value))).replace(/\s+/g, '')
  const easingPoints = easing => /^linear\(/.test(easing)
    ? easing.slice(easing.indexOf('(') + 1, -1).split(',').map(Number.parseFloat) : []
  const springPoints = easingPoints(tokens.spring)
  assert.ok(Math.max(...springPoints) > 1 && Math.max(...springPoints) <= 1.016, 'Only large surfaces use the measured 1.5% spring overshoot')
  const spring = events => events.some(event =>
    [event.easing, ...event.frames.map(frame => frame.easing)].some(easing => {
      const points = easingPoints(easing)
      return points.length === springPoints.length &&
        points.every((point, index) => Math.abs(point - springPoints[index]) < 0.0001)
    }))
  const usesEasing = (events, easing, property) => events.some(event =>
    event.property === property && [event.easing, ...event.frames.map(frame => frame.easing)].some(value => normalizeEasing(value) === normalizeEasing(easing)))

  const select = 'button[aria-label="Motion select"]'
  await page.click(select)
  await settle('.base-select-popup[data-open]')
  const delays = await page.evaluate(() => [...document.querySelectorAll('.base-select-list .base-select-option')]
    .map(item => parseFloat(getComputedStyle(item).animationDelay) * 1000))
  assert.deepEqual(delays.map(value => Math.round(value - delays[0])), [0, 25, 50])
  const openEvents = await log('.base-select-popup')
  assert.ok(openEvents.some(event => event.property === 'transform' && event.frames[0].transform === 'scale(0.97)' && event.frames.at(-1).transform === 'scale(1)'),
    'Select must animate from its actual starting style, even while data-open is present')
  assert.ok(usesEasing(openEvents, tokens.surfaceEasing, 'transform'), 'Select geometry uses monotonic surface easing')
  const filter = '.base-select-popup input[type="search"]'
  await page.fill(filter, 'Alpha')
  await page.waitForFunction(() => document.querySelectorAll('.base-select-option').length === 1)
  await page.fill(filter, '')
  await page.hover('loc=role:option[name="Alpha"]')
  assert.ok(await page.evaluate(() => {
    const options = [...document.querySelectorAll('.base-select-option')]
    return options.length === 3 && options.every(option => getComputedStyle(option).animationName === 'none')
  }), 'Clearing a filter must not replay the menu entrance')
  await page.click('loc=role:option[name="Alpha"]')
  await page.waitForFunction(() => !document.querySelector('.base-select-popup[data-open], .base-select-popup[data-ending-style]'))
  const closeEvents = await log('.base-select-popup')
  assert.ok(closeEvents.some(event => event.property === 'transform' && event.duration === tokens.dropdownClose && event.frames.at(-1).transform === 'scale(0.99)'),
    'Select must retain and animate its closing state')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Motion select')
  // Repeated input must keep the final open state and keyboard selection usable.
  await page.click(select)
  await page.waitForFunction(() => document.querySelector('button[aria-label="Motion select"]').getAttribute('aria-expanded') === 'true')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('button[aria-label="Motion select"]').getAttribute('aria-expanded') === 'false')
  await page.click(select)
  await settle('.base-select-popup[data-open]')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('button[aria-label="Motion select"]').textContent.includes('Beta'))
  await page.waitForFunction(() => !document.querySelector('.base-select-popup[data-open], .base-select-popup[data-ending-style]'))
  passed('select', 'entry, exit, repeated input, keyboard selection and focus return')

  for (const [label, thumb] of [['Standard switch', '.t-toggle-thumb'], ['Settings switch', '.options-switch-thumb']]) {
    const selector = `[role="switch"][aria-label="${label}"]`
    await page.click(selector)
    await settle(thumb)
    const checked = await page.evaluate(({ selector, thumb }) => ({
      checked: document.querySelector(selector).getAttribute('aria-checked'),
      travel: getComputedStyle(document.querySelector(thumb)).translate
    }), { selector, thumb })
    assert.equal(checked.checked, 'true')
    assert.ok(Number.parseFloat(checked.travel) > 10)
    assert.ok(usesEasing(await log(thumb), tokens.controlEasing, 'translate'), `${label} must use the shared state easing`)
    assert.ok((await log(thumb)).some(event => event.property === 'translate' && event.duration === tokens.stateDuration))
    await page.click(selector)
    await page.click(selector)
    await page.click(selector)
    await settle(thumb)
    const unchecked = await page.evaluate(({ selector, thumb }) => ({
      checked: document.querySelector(selector).getAttribute('aria-checked'),
      travel: getComputedStyle(document.querySelector(thumb)).translate
    }), { selector, thumb })
    assert.equal(unchecked.checked, 'false')
    assert.ok(['none', '0px', '0px 0px'].includes(unchecked.travel))
  }
  passed('switches', 'styled and settings variants reverse and settle at the correct ends')

  for (const selector of ['#motion-button', '#motion-unstyled-button', '#motion-icon-button', '#motion-card-button']) {
    await page.hover(selector)
    const center = await page.evaluate(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }, selector)
    await page.mouse.move(center.x, center.y)
    await page.mouse.down()
    await settle(selector)
    const pressedScale = await page.evaluate(selector => {
      const style = getComputedStyle(document.querySelector(selector))
      return new DOMMatrixReadOnly(style.transform).a * (Number.parseFloat(style.scale) || 1)
    }, selector)
    await page.mouse.up()
    assert.ok(Math.abs(pressedScale - tokens.pressScale) < 0.001, `A press must not stack two scales (${selector}): ${pressedScale}`)
    await settle(selector)
    const geometryEvents = (await log(selector)).filter(event => /^(transform|scale)$/.test(event.property))
    assert.ok(geometryEvents.some(event => event.duration === tokens.controlDuration), `${selector} must use the short release timing`)
    assert.ok(geometryEvents.every(event => event.duration <= 160), `${selector} must not retain a slow local override`)
    assert.ok(geometryEvents.every(event =>
      [event.easing, ...event.frames.map(frame => frame.easing)].every(easing =>
        easing === 'linear' || normalizeEasing(easing) === normalizeEasing(tokens.controlEasing))), `${selector} must settle without overshoot`)
  }
  await page.hover('#motion-row-button')
  const rowCenter = await page.evaluate(() => {
    const rect = document.querySelector('#motion-row-button').getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })
  await page.mouse.move(rowCenter.x, rowCenter.y)
  await page.mouse.down()
  await settle('#motion-row-button')
  const rowScale = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('#motion-row-button'))
    return new DOMMatrixReadOnly(style.transform).a * (Number.parseFloat(style.scale) || 1)
  })
  await page.mouse.up()
  assert.equal(rowScale, 1, 'Wide rows must keep their text and hit targets still when pressed')
  assert.equal(await page.evaluate(() => document.querySelector('#motion-disabled-button').disabled), true)
  const repeatedInputWrites = await page.evaluate(async () => {
    let writes = 0
    const observer = new MutationObserver(records => { writes += records.length })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion-input'] })
    for (let index = 0; index < 20; index++) {
      document.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', movementX: 1, bubbles: true }))
    }
    await Promise.resolve()
    writes += observer.takeRecords().length
    observer.disconnect()
    return writes
  })
  assert.equal(repeatedInputWrites, 0, 'Repeated pointer input must not invalidate styles on the entire document')
  passed('buttons', 'small actions share one press and release; wide rows stay still; no stacked scales')

  // Floating UI reads the trigger during the press, including when a second
  // click closes the popup. A final screenshot would miss the return motion.
  const bounds = selector => page.evaluate(selector => {
    const rect = document.querySelector(selector).getBoundingClientRect()
    return [rect.left, rect.top, rect.right, rect.bottom]
  }, selector)
  const pressAnchor = async selector => {
    await page.hover(selector)
    await settle(selector)
    const before = await bounds(selector)
    await page.mouse.move((before[0] + before[2]) / 2, (before[1] + before[3]) / 2)
    await page.mouse.down()
    try {
      await settle(selector)
      assert.deepEqual(await bounds(selector), before, `Press displaced ${selector}`)
    } finally {
      await page.mouse.up()
    }
  }
  await page.evaluate(() => {
    window.__popoverFrames = []
    const measure = () => {
      const box = document.getElementById('motion-popover')?.getBoundingClientRect()
      if (box?.width) window.__popoverFrames.push([box.left, box.top, box.right, box.bottom])
      window.__popoverFrame = requestAnimationFrame(measure)
    }
    measure()
  })
  try {
    await pressAnchor('#popover-trigger')
    await settle('#motion-popover[data-open]')
    const trigger = await bounds('#popover-trigger')
    const popup = await bounds('#motion-popover')
    assert.ok(Math.abs(trigger[2] - popup[2]) < 1 && Math.abs(trigger[3] + 10 - popup[1]) < 1)
    await pressAnchor('#popover-trigger')
    await page.waitForFunction(() => !document.querySelector('#motion-popover:is([data-open], [data-ending-style])'))
    const frames = await page.evaluate(() => window.__popoverFrames)
    assert.ok(frames.length > 1)
    for (const frame of frames) assert.deepEqual(frame, popup, 'The settings popover moved during a press or transition')
  } finally {
    await page.evaluate(() => cancelAnimationFrame(window.__popoverFrame))
  }
  passed('popover', 'right-aligned settings keep a fixed anchor on both presses')

  await page.click('[aria-label="Motion checkbox"]')
  await page.waitForFunction(() => document.querySelector('[aria-label="Motion checkbox"]').getAttribute('aria-checked') === 'true')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[aria-label="Motion checkbox"] svg path')).strokeDashoffset === '0px')
  await page.hover('.base-slider')
  await settle('.base-slider-thumb')
  assert.ok(await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.base-slider-thumb')).scale) > 1))
  await page.focus('.base-slider input[type="range"]')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.evaluate(() => document.querySelector('.base-slider input[type="range"]').getAttribute('aria-valuenow')), '41')
  assert.ok(!(await log('.base-slider-thumb')).some(event => /left|width|translate/.test(event.property)))
  await page.click('text=Three')
  await settle('.t-segmented')
  const segments = await page.evaluate(async () => {
    const container = document.querySelector('.t-segmented')
    const buttons = container.querySelectorAll('button')
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    let immediate = true
    let timing
    let transforms
    for (let index = 0; index < 20; index++) {
      const button = buttons[index % 3]
      button.click()
      await frame()
      immediate &&= button.getAttribute('aria-pressed') === 'true'
      const effect = container.getAnimations({ subtree: true }).find(item => item.effect.pseudoElement === '::before')?.effect
      if (effect && !timing) {
        const { duration, easing } = effect.getTiming()
        timing = { duration, easing }
        transforms = effect.getKeyframes().map(keyframe => keyframe.transform)
      }
    }
    await Promise.allSettled(container.getAnimations({ subtree: true }).map(item => item.finished))
    const style = getComputedStyle(container, '::before')
    const left = container.getBoundingClientRect().left + container.clientLeft + parseFloat(style.left) + new DOMMatrixReadOnly(style.transform).m41
    return { immediate, timing, transforms, error: Math.abs(left - buttons[1].getBoundingClientRect().left) }
  })
  assert.ok(segments.immediate && segments.error < 1, JSON.stringify(segments))
  assert.equal(segments.timing.duration, 280)
  assert.equal(normalizeEasing(segments.timing.easing), normalizeEasing(tokens.surfaceEasing))
  assert.match(segments.transforms[1], /0[.]85/)
  await page.click('text=Longer label')
  await settle('.t-tabs-pill')
  assert.ok(await page.evaluate(() => {
    const indicator = document.querySelector('.t-tabs-pill').getBoundingClientRect()
    const target = document.querySelector('[role="tab"][aria-selected="true"]').getBoundingClientRect()
    return Math.abs(indicator.left - target.left) < 1 && Math.abs(indicator.width - target.width) < 1
  }))
  passed('selectionControls', 'checkbox stroke, slider grip without drag lag, sliding segments')

  await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  try {
    const point = await page.evaluate(() => {
      const rect = document.querySelector('[role="tab"][aria-selected="false"]').getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    await page.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"]').textContent === 'Short')
    const touch = await page.evaluate(async () => {
      const pill = document.querySelector('.t-tabs-pill')
      const flight = pill.getAnimations().find(item => item.effect.getTiming().duration === 420)
      if (!flight) return false
      await flight.finished
      const tab = document.querySelector('[role="tab"][aria-selected="true"]').getBoundingClientRect()
      return Math.abs(pill.getBoundingClientRect().left - tab.left) < 1
    })
    assert.ok(touch, 'Touch release must not cancel or displace the moving pill')
  } finally {
    await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: false })
  }
  passed('touchTabs', 'touch selection completes its full trajectory and aligns with the tab')

  await page.click('#outer-trigger')
  await settle('#outer-panel')
  assert.equal(await page.evaluate(() => document.querySelector('#inner-panel').getBoundingClientRect().height), 0,
    'An open parent must not force a nested disclosure open')
  await page.click('#inner-trigger')
  await settle('#inner-panel')
  assert.ok(await page.evaluate(() => document.querySelector('#inner-panel').getBoundingClientRect().height > 40))
  await page.click('#inner-trigger')
  await page.waitForFunction(() => document.querySelector('#inner-panel').getBoundingClientRect().height === 0)
  await page.click('#outer-trigger')
  await page.waitForFunction(() => document.querySelector('#outer-panel').getBoundingClientRect().height === 0)

  await page.click('#selection-trigger')
  await settle('.t-acc-panel:has(#selection-actions)')
  await page.click('#selection-trigger')
  await page.waitForFunction(() => !document.querySelector('#selection-actions'))
  assert.ok((await log('.t-acc-panel:has(#selection-actions)')).some(event => event.ending && event.inert),
    'Closing batch actions must retain an inert panel throughout their exit')
  await page.click('#selection-trigger')
  await page.click('#selection-trigger')
  await page.click('#selection-trigger')
  await settle('.t-acc-panel:has(#selection-actions)')
  assert.equal(await page.evaluate(() => document.querySelector('#selection-actions').closest('.t-acc-panel').inert), false)
  passed('disclosures', 'nested independence, retained exit, inert closing content, repeated input')

  await page.click('#clear-visibility')
  await settle('#motion-clear:not([hidden])')
  await page.click('#clear-visibility')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#motion-clear')).display === 'none')
  assert.ok((await log('#motion-clear')).some(event => event.property === 'opacity'))
  passed('clear', 'mounted clear control enters and exits without delaying text input')

  await pressAnchor('#menu-trigger')
  await settle('[aria-label="Motion menu"][data-open]')
  await page.hover('text=Nested menu')
  await settle('.curator-cascade-popup[data-open]')
  await pressAnchor('[aria-label="Motion menu"] [aria-haspopup="menu"]')
  assert.ok(await page.evaluate(() => Boolean(document.querySelector('.curator-cascade-popup[data-open]'))))
  assert.ok(usesEasing(await log('.curator-overlay-panel--menu'), tokens.surfaceEasing, 'transform'))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.curator-cascade-popup[data-open]'))
  if (await page.evaluate(() => Boolean(document.querySelector('[aria-label="Motion menu"][data-open]')))) {
    await page.keyboard.press('Escape')
  }
  passed('menus', 'anchored root and nested menus share one monotonic surface curve')

  await page.click('#dialog-trigger')
  await settle('#motion-dialog[data-open]')
  await settle('#motion-backdrop[data-open]')
  const backdrop = await log('#motion-backdrop')
  assert.ok(backdrop.some(event => event.property === 'opacity' && Number(event.frames[0].opacity) < 1 && event.frames.at(-1).opacity === '1'),
    'Backdrop entry must not be overridden by its open attribute selector')
  assert.ok(spring(await log('#motion-dialog')))
  await page.click('#dialog-close')
  await page.waitForFunction(() => !document.querySelector('#motion-dialog[data-open], #motion-dialog[data-ending-style]'))
  passed('dialog', 'spring panel, visible backdrop transition, complete exit')

  await page.focus('#dialog-trigger')
  await page.keyboard.press('Enter')
  await settle('#motion-dialog[data-open]')
  assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById('motion-dialog')).transitionDuration.split(',').every(value => Number.parseFloat(value) === 0)))
  assert.equal(await page.evaluate(() => document.documentElement.dataset.motionInput), 'keyboard')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('#motion-dialog[data-open], #motion-dialog[data-ending-style]'))
  passed('keyboard', 'shared controls and portals commit without interpolation on keyboard input')

  await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await page.evaluate(() => { window.__motionLog = [] })
  await page.click(select)
  await settle('.base-select-popup[data-open]')
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.base-select-popup[data-open]')).transform), 'none')
  await page.keyboard.press('Escape')
  await page.click('[role="switch"][aria-label="Settings switch"]')
  await settle('.options-switch-thumb')
  assert.ok(await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.options-switch-thumb')).translate) > 10),
    'Reduced motion must preserve the checked thumb position')
  await page.hover('.base-slider')
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.base-slider-thumb')).scale), '1')
  assert.ok((await page.evaluate(() => window.__motionLog)).every(event => !/transform|translate|scale|grid-template/.test(event.property)),
    'Reduced motion must remove spatial transitions')
  passed('reducedMotion', 'no spatial motion; selection and switch semantics preserved')
  return report
}
