import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { verifySearchReturnContour } from './newtab-search-return-scenarios.mjs'

function readGlassSurfaceInventory() {
  const selectors = [
    '.newtab-search-surface', '.bookmark-tile',
    '.settings-trigger', '.folder-section-header',
    '.bookmark-menu-surface', '.settings-drawer-panel',
    '[data-drawer-content]', '.custom-select-list'
  ]
  const visible = element => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  const surfaces = selectors.flatMap(selector => [...document.querySelectorAll(selector)].filter(visible).map(element => {
    const css = getComputedStyle(element)
    const bounds = element.getBoundingClientRect()
    return {
      selector, renderer: element.dataset.glassRenderer, tone: element.dataset.glassTone,
      background: css.backgroundColor, filter: css.backdropFilter, radius: css.borderRadius,
      curve: css.cornerShape, clip: css.clipPath, mask: css.maskImage,
      sheen: css.backgroundImage, backgroundOrigin: css.backgroundOrigin,
      width: bounds.width, height: bounds.height,
      decorations: [...element.children].filter(child => child.matches('.glass-surface__rim,.glass-surface__sheen')).map(child => ({
        position: getComputedStyle(child).position, pointerEvents: getComputedStyle(child).pointerEvents,
        hidden: child.getAttribute('aria-hidden')
      }))
    }
  }))
  const unmatched = [...document.querySelectorAll('body *')].filter(element => {
    if (!(element instanceof HTMLElement) || !visible(element) || element.matches('.newtab-glass')) return false
    if (element.closest('#newtab-background-mask, #newtab-wallpaper-stage, .newtab-dynamic-background-stage') ||
      element.matches('.settings-backdrop,.t-modal-backdrop')) return false
    return getComputedStyle(element).backdropFilter !== 'none'
  }).map(element => ({ tag: element.tagName, className: element.className }))
  return {
    surfaces, unmatched,
    legacy: document.querySelectorAll('[data-hyalite-surface], .glass-surface__filter, .glass-surface__canvas').length,
    focus: { className: document.activeElement?.className, tag: document.activeElement?.tagName },
    errors: window.__glassFixture?.errors || [],
    workers: window.__glassFixture?.workers || []
  }
}

/** @dynamic-entry */
export async function runGlassSurfaceChecks(page, origin, directory) {
  const checks = []
  const url = `${origin}/src/newtab/newtab.html`
  const ready = () => page.waitForFunction(() =>
    document.querySelector('#newtab-root .bookmark-tile') && document.querySelector('#newtab-root .newtab-search-surface') &&
    !document.getElementById('newtab-bookmark-preboot') && !document.getElementById('newtab-reload-frame') &&
    [...document.querySelectorAll('#newtab-root .bookmark-favicon')].every(image => image.dataset.faviconReady === 'true'),
  undefined, { timeout: 12000 })
  const inspect = async label => {
    const inventory = await page.evaluate(readGlassSurfaceInventory)
    for (const surface of inventory.surfaces) {
      assert.equal(surface.renderer, 'react-bits', `${label}: ${surface.selector} uses GlassSurface`)
      assert.equal(surface.decorations.length, 0, `${label}: ${surface.selector} has no independently clipped decoration`)
      assert.match(surface.curve, /^(?:round|superellipse\(1\))?$/, `${label}: ${surface.selector} shares the native arc`)
      assert.equal(surface.clip, 'none', `${label}: ${surface.selector} must not clip its border or focus ring`)
      assert.equal(surface.mask, 'none', `${label}: ${surface.selector} needs no composited contour mask`)
      assert.equal(surface.backgroundOrigin, 'border-box', `${label}: the sheen uses the same bounds as the border`)
      assert.match(surface.sheen, /linear-gradient/, `${label}: the host paints its own material`)
      assert.ok(surface.width > 0 && surface.height > 0)
      if (surface.tone === 'panel') {
        assert.ok(surface.background === 'rgb(22, 24, 29)' ||
          Number(surface.background.match(/,\s*([\d.]+)\)$/)?.[1]) >= 0.85,
        `${label}: ${surface.selector} must keep panel text readable`)
        if (!surface.selector.includes('drawer-content') && !surface.selector.includes('custom-select')) {
          assert.match(surface.filter, /blur\(16px\)/, `${label}: the panel owns its material`)
        }
      }
    }
    assert.equal(inventory.legacy, 0, `${label}: no retired or negotiated renderer`)
    assert.deepEqual(inventory.unmatched, [], `${label}: all visible glass belongs to the component`)
    assert.deepEqual(inventory.errors, [], `${label}: no runtime errors`)
    assert.deepEqual(inventory.workers, [], `${label}: Frosted needs no Workers`)
    checks.push({ label, ...inventory })
  }
  try {
    for (const width of [1440, 768, 390]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await page.goto(url)
      await ready()
      await inspect(`${width}-initial`)
      for (let index = 0; index < 2; index++) {
        await page.reload()
        await ready()
        await page.waitForFunction(() => window.__glassFixture?.sampled)
        const frames = await page.evaluate(() => window.__glassFixture.frames)
        assert.ok(frames.length > 0)
        assert.equal(new Set(frames.map(frame => JSON.stringify(frame))).size, 1, `${width}: refresh never changes material after first paint`)
        const reloadFrames = await page.evaluate(() => window.__glassFixture.reloadFrames)
        assert.ok(reloadFrames.length > 0 && reloadFrames[0].icons > 0, `${width}: ${JSON.stringify(reloadFrames)}`)
        assert.deepEqual(reloadFrames, [{
          wallpaper: true, search: true, titles: true, icons: reloadFrames[0].icons, ready: true, fallback: false
        }], `${width}: every refresh frame must include the wallpaper, controls, titles and fully painted icons`)
        await inspect(`${width}-reload-${index}`)
      }
      await page.screenshot({ path: `${directory}/newtab-${width}.png` })
      checks.push({ label: `${width}-search-return`, frames: await verifySearchReturnContour(page, directory, `${width}`) })
    }
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.goto(url + '?worker-error=1')
    await ready()
    await inspect('workers-unavailable')
    const field = await page.evaluate(() => {
      const { width, height } = document.querySelector('.newtab-search').getBoundingClientRect()
      return { width, height }
    })
    await page.fill('.newtab-search-input', '文档')
    await page.waitForSelector('.newtab-search-suggestion')
    const typed = await page.evaluate(() => {
      const { width, height } = document.querySelector('.newtab-search').getBoundingClientRect()
      return { width, height }
    })
    assert.deepEqual(typed, field, 'Input preserves the action row')
    await page.press('.newtab-search-input', 'Tab')
    assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('newtab-search-clear')))
    await page.fill('.newtab-search-input', '')
    assert.equal(await page.evaluate(() => document.querySelectorAll('.newtab-search-engine').length), 0,
      'Web search must follow Chrome settings without an extension provider picker')

    await page.hover('a.bookmark-tile[data-bookmark-id="101"]')
    await page.click('a.bookmark-tile[data-bookmark-id="101"] [data-bookmark-menu-trigger]')
    await page.waitForSelector('.bookmark-edit-menu')
    await inspect('bookmark-menu')
    assert.equal(await page.evaluate(() => document.querySelectorAll('.bookmark-edit-menu .newtab-glass').length), 0, 'Inline menu content shares its outer material')
    await page.waitForFunction(() => document.querySelector('.bookmark-edit-menu')?.contains(document.activeElement))
    await page.keyboard.press('Escape')

    await page.click('#newtab-settings-trigger')
    await page.waitForSelector('#newtab-settings-drawer .settings-drawer-panel')
    await page.click("loc=role:tab[name='外观']")
    await page.click('#background-type-control')
    await page.waitForSelector('.base-select-popup[data-drawer-content]')
    await inspect('settings-select')
    await page.evaluate(async () => {
      await Promise.all(document.querySelector('.base-select-popup[data-drawer-content]').getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => {})))
    })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('.base-select-popup[data-drawer-content]')?.checkVisibility())
    await page.waitForSelector('#glass-style-preset')
    await inspect('glass-settings')
    const top = await page.evaluate(() => document.querySelector('.settings-drawer-panel').getBoundingClientRect().top)
    await page.click('[data-glass-preset="clear"]')
    await page.waitForFunction(() => window.__glassFixture.data.curatorBookmarkNewTabGlassSettings?.tint === 8)
    await page.evaluate(() => { window.__glassFixture.failGlassSaves = true })
    await page.click('[data-glass-preset="dark"]')
    await page.waitForFunction(() => document.body.textContent.includes('设置保存失败'))
    assert.equal(await page.evaluate(() => document.querySelector('.settings-drawer-panel').getBoundingClientRect().top), top)
    await page.evaluate(() => { window.__glassFixture.failGlassSaves = false })
    await page.click('[data-glass-preset="dark"]')
    await page.waitForFunction(() => window.__glassFixture.data.curatorBookmarkNewTabGlassSettings?.tint === 36)
    await page.screenshot({ path: `${directory}/settings-glass.png` })
    const drawerTop = await page.evaluate(() => {
      const scroll = document.querySelector('.settings-drawer-scroll')
      scroll.scrollTop = 100
      return scroll.scrollTop
    })
    await page.reload()
    await ready()
    assert.equal(await page.evaluate(() => document.querySelector('#settings-tab-appearance')?.getAttribute('aria-selected')), 'true')
    assert.equal(await page.evaluate(() => document.querySelector('.settings-drawer-scroll')?.scrollTop), drawerTop)
    await inspect('settings-drawer-after-refresh')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('#newtab-settings-drawer.open'))
    await page.reload()
    await ready()
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.newtab-search-surface')).backgroundColor), 'rgba(0, 0, 0, 0.36)')
    await inspect('preferences-after-refresh')

    for (const deviceScaleFactor of [1.25, 1.5, 2]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor, mobile: false })
      await inspect(`dpi-${deviceScaleFactor}`)
      checks.push({ label: `dpi-${deviceScaleFactor}-search-return`,
        frames: await verifySearchReturnContour(page, directory, `dpi-${deviceScaleFactor}`) })
    }
    await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await inspect('reduced-motion')
    await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] })
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.newtab-glass')].every(element => getComputedStyle(element).backdropFilter === 'none')))
    await page.cdp('Emulation.setEmulatedMedia', { features: [] })
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 880, deviceScaleFactor: 1, mobile: false })
    await checkOptionsReload(page, origin)
    checks.push({ label: 'options-reload' })
    await checkPopupReload(page, origin)
    checks.push({ label: 'popup-reload' })
    await writeFile(`${directory}/report.json`, JSON.stringify({ passed: true, checks }, null, 2))
    return { passed: true, checks: checks.length, directory }
  } catch (error) {
    await writeFile(`${directory}/report.json`, JSON.stringify({ passed: false, error: error.message, checks, current: await page.evaluate(readGlassSurfaceInventory) }, null, 2))
    await page.screenshot({ path: `${directory}/failure.png` })
    throw error
  } finally {
    await page.cdp('Emulation.clearDeviceMetricsOverride')
  }
}

async function checkOptionsReload(page, origin) {
  await page.goto(`${origin}/src/options/options.html?hold-bookmarks#general`)
  const ready = () => page.waitForFunction(() =>
    document.querySelector('#options-root[data-options-hydrated]') && !document.getElementById('options-reload-frame'))
  await page.evaluate(() => window.__glassFixture.releaseBookmarks())
  await ready()
  // A second document in the tab shares sessionStorage and unloads after its parent.
  await page.evaluate(() => {
    document.getElementById('options-main').scrollTop = 340
    const child = document.createElement('iframe')
    child.hidden = true
    child.src = './options.html#general'
    document.body.append(child)
  })
  await page.waitForFunction(() => document.querySelector('iframe[hidden]')?.contentDocument?.querySelector('#options-root[data-options-hydrated]'))
  for (let pass = 0; pass < 2; pass++) {
    await page.reload()
    assert.equal(await page.evaluate(() => document.querySelector('#options-reload-frame .options-main-scroll')?.scrollTop), 340)
  }
  await page.evaluate(() => window.__glassFixture.releaseBookmarks())
  await ready()
  assert.equal(await page.evaluate(() => document.getElementById('options-main').scrollTop), 340)
  assert.deepEqual(await page.evaluate(() => window.__glassFixture.errors), [])
}

async function checkPopupReload(page, origin) {
  await page.goto(`${origin}/src/popup/popup.html?hold-bookmarks`)
  const ready = () => page.waitForSelector('#popup-root .popup-workspace-reveal.is-revealed')
  await page.evaluate(() => window.__glassFixture.releaseBookmarks())
  await ready()
  await page.click('[data-folder-row-id="10"] .popup-folder-card')
  await page.fill('#search-input', 'work')
  await page.fill('#popup-folder-filter-input', 'yue')
  await page.waitForFunction(() => document.querySelectorAll('#popup-search-results .popup-main-row').length === 4)
  await page.reload()
  await page.waitForSelector('.popup-workspace-reveal[data-state="loading"] .t-skel-skeleton')
  const layer = await page.evaluate(() => {
    const workspace = document.querySelector('.popup-workspace-reveal')
    const style = getComputedStyle(workspace.querySelector('.t-skel-content'))
    return [workspace.classList.contains('is-revealed'), style.transitionProperty, style.transitionDuration]
  })
  assert.deepEqual(layer, [false, 'opacity', '0.24s'], 'Preserve the popup skeleton and its original fade')
  await page.evaluate(() => window.__glassFixture.releaseBookmarks())
  await ready()
  assert.deepEqual(await page.evaluate(() => [
    document.getElementById('search-input').value, document.getElementById('popup-folder-filter-input').value,
    document.querySelectorAll('#popup-search-results .popup-main-row').length, window.__glassFixture.errors
  ]), ['work', 'yue', 4, []])
}
