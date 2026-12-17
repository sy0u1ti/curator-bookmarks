import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const keepShots = process.argv.includes('--shots')
const shotsDir = keepShots ? path.resolve('.tmp', 'kubai-qa-shots') : null
if (shotsDir) await mkdir(shotsDir, { recursive: true })

async function probeSvgMotion(page, svgSelector, triggerAction, label, { durationMs = 240, expectMotion = true } = {}) {
  const watchPromise = page.evaluate(({ selector, durationMs }) => {
    const svg = document.querySelector(selector)
    if (!svg) return { found: false, changedFrames: 0, distinctCount: 0 }
    const snapshot = () => {
      const layers = [...svg.querySelectorAll('g[data-l]')].map((g) => [
        g.getAttribute('data-l'),
        g.getAttribute('transform') || '',
        g.getAttribute('opacity') || '',
        g.getAttribute('stroke-dasharray') || '',
        g.getAttribute('clip-path') || ''
      ])
      const paths = [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d') || '')
      return JSON.stringify({ layers, paths })
    }
    const baseline = snapshot()
    return new Promise((resolve) => {
      const start = performance.now()
      let changedFrames = 0
      const distinct = new Set()
      const tick = (now) => {
        const current = snapshot()
        if (current !== baseline) {
          changedFrames += 1
          distinct.add(current)
        }
        if (now - start >= durationMs) {
          resolve({ found: true, changedFrames, distinctCount: distinct.size })
          return
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
  }, { selector: svgSelector, durationMs })

  await page.waitForTimeout(20)
  await triggerAction()
  const result = await watchPromise
  assert.equal(result.found, true, `${label}: target SVG ${svgSelector} must exist`)
  if (expectMotion) {
    assert.ok(
      result.changedFrames > 0 && result.distinctCount > 0,
      `${label}: expected dynamic Kubai Line motion on ${svgSelector}, got ${JSON.stringify(result)}`
    )
  } else {
    assert.equal(
      result.changedFrames,
      0,
      `${label}: expected zero motion under prefers-reduced-motion, got ${JSON.stringify(result)}`
    )
  }
  return result
}

async function moveAway(page) {
  await page.mouse.move(4, 4)
  await page.waitForTimeout(35)
}

async function auditPageIcons(page, label) {
  const report = await page.evaluate(() => {
    const svgs = [...document.querySelectorAll('svg[data-glyph]')]
    const invalid = svgs
      .filter((svg) => !svg.classList.contains('kubai-line') || svg.getAttribute('viewBox') !== '0 0 24 24' || svg.getAttribute('data-variant') !== 'outline')
      .map((svg) => svg.getAttribute('data-glyph'))
    const lucideLeftovers = document.querySelectorAll('.lucide, [class*="lucide-"]').length
    const visibleCount = svgs.filter((svg) => {
      const rect = svg.getBoundingClientRect()
      const style = getComputedStyle(svg)
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    }).length
    return { total: svgs.length, visibleCount, invalid, lucideLeftovers }
  })
  assert.ok(report.total > 0, `${label}: expected rendered Kubai Line icons`)
  assert.ok(report.visibleCount > 0, `${label}: expected visible Kubai Line icons`)
  assert.deepEqual(report.invalid, [], `${label}: invalid non-Kubai icons: ${JSON.stringify(report.invalid)}`)
  assert.equal(report.lucideLeftovers, 0, `${label}: zero Lucide classes may remain`)
  return report
}

// --- Part 1: Verify all 72 Kubai Line icons & interactive primitives in fixture ---
async function runAll72IconsFixtureCheck() {
  const optionsHtml = await readFile(path.resolve('dist/src/options/options.html'), 'utf8')
  const optionsStyles = [...optionsHtml.matchAll(/<link\b(?=[^>]*\brel="stylesheet")[^>]*\bhref="([^"]+)"/g)].map(([, url]) => url)
  assert.ok(optionsStyles.length > 0, 'Run npm run build before running kubai-icons-browser.test.mjs')

  const bundle = await build({
    entryPoints: ['src/ui/icons/kubai-icons.fixture.tsx'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    outfile: 'fixture.js',
    define: { 'process.env.NODE_ENV': '"production"' }
  })

  const responses = new Map([
    ['/', ['text/html', '<!doctype html><html lang="zh-CN" class="dark" data-theme="dark"><head><meta charset="utf-8"><title>Curator Kubai Line Icons QA</title><link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>']],
    ['/shared.css', ['text/css', (await Promise.all(optionsStyles.map((url) => readFile(path.join('dist', url.replace(/^\/+/, '')), 'utf8')))).join('\n')]],
    ['/fixture.css', ['text/css', '']]
  ])
  for (const output of bundle.outputFiles) {
    responses.set(`/${path.basename(output.path)}`, [
      output.path.endsWith('.css') ? 'text/css' : 'text/javascript',
      output.text
    ])
  }

  const server = createServer((req, res) => {
    const found = responses.get(req.url)
    res.writeHead(found ? 200 : 404, { 'content-type': found?.[0] || 'text/plain', 'cache-control': 'no-store' })
    res.end(found?.[1] || 'Not found')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, reducedMotion: 'no-preference' })
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.waitForSelector('#qa-icon-grid button[data-qa-icon]')
    await page.waitForTimeout(200)

    const audit = await auditPageIcons(page, '72-icon fixture')
    const gridNames = await page.evaluate(() =>
      [...document.querySelectorAll('#qa-icon-grid button[data-qa-icon]')].map((el) => el.getAttribute('data-qa-icon'))
    )
    assert.equal(gridNames.length, 72, `Expected 72 icons, got ${gridNames.length}`)

    if (shotsDir) {
      await moveAway(page)
      await page.screenshot({ path: path.join(shotsDir, '01-all-72-icons-dark.png'), fullPage: true })
    }

    // Hover EVERY SINGLE ONE of the 72 icons and verify live dynamic SVG motion!
    let minFrames = Infinity
    for (const name of gridNames) {
      const btn = `#qa-icon-grid button[data-qa-icon="${name}"]`
      const svg = `${btn} svg[data-glyph="${name}"]`
      const res = await probeSvgMotion(page, svg, () => page.hover(btn), `fixture hover ${name}`, { durationMs: 130 })
      minFrames = Math.min(minFrames, res.changedFrames)
    }

    // Click replay while hovered (Trash2)
    await page.hover('#qa-click-replay-btn')
    await page.waitForTimeout(950)
    const clickReplay = await probeSvgMotion(
      page,
      '#qa-click-replay-btn svg[data-glyph="Trash2"]',
      () => page.click('#qa-click-replay-btn'),
      'fixture click replay Trash2'
    )

    // Bespoke ArchiveRestore button hover
    await moveAway(page)
    const archiveHover = await probeSvgMotion(
      page,
      '#qa-archive-btn svg[data-glyph="ArchiveRestore"]',
      () => page.hover('#qa-archive-btn'),
      'fixture ArchiveRestore hover'
    )

    // Search input focus orbit
    await moveAway(page)
    const searchFocus = await probeSvgMotion(
      page,
      '#qa-search-shell svg[data-glyph="Search"]',
      () => page.click('#qa-search-input'),
      'fixture Search focus orbit'
    )

    // Standalone emblem & EmptyState icon badge hover
    await moveAway(page)
    const emblemHover = await probeSvgMotion(
      page,
      '#qa-standalone-emblem svg[data-glyph="ArchiveRestore"]',
      () => page.hover('#qa-standalone-emblem'),
      'fixture standalone emblem hover'
    )
    await moveAway(page)
    const emptyHover = await probeSvgMotion(
      page,
      '#qa-empty-card svg[data-glyph="Inbox"]',
      () => page.hover('#qa-empty-card .curator-empty-state > span'),
      'fixture standalone EmptyState hover'
    )

    // Toggle Eye -> EyeOff interactive motion: both immediate swap motion and subsequent hover!
    await moveAway(page)
    await page.click('#qa-toggle-eye-btn')
    await page.waitForSelector('#qa-toggle-eye-btn svg[data-glyph="EyeOff"]')
    await moveAway(page)
    await page.waitForTimeout(700)
    const eyeOffHover = await probeSvgMotion(
      page,
      '#qa-toggle-eye-btn svg[data-glyph="EyeOff"]',
      () => page.hover('#qa-toggle-eye-btn'),
      'fixture EyeOff hover'
    )

    // ActionFeedback error shake
    await moveAway(page)
    const errorShake = await probeSvgMotion(
      page,
      '#qa-feedback-btn svg[data-glyph="AlertTriangle"]',
      () => page.click('#qa-feedback-error'),
      'fixture ActionFeedback error shake'
    )

    // Checkbox draw check
    await page.click('.t-check')
    await page.waitForTimeout(260)
    const checkbox = await page.evaluate(() => {
      const root = document.querySelector('.t-check')
      const path = root?.querySelector('svg[data-glyph="Check"] path')
      return {
        ariaChecked: root?.getAttribute('aria-checked'),
        pathLength: path?.getAttribute('pathLength'),
        strokeDashoffset: path ? getComputedStyle(path).strokeDashoffset : null
      }
    })
    assert.equal(checkbox.ariaChecked, 'true')
    assert.equal(checkbox.pathLength, '1')

    // ScrollToTop ArrowUp
    await moveAway(page)
    const scrollTop = await probeSvgMotion(
      page,
      '#qa-scroll-top svg[data-glyph="ArrowUp"]',
      () => page.hover('#qa-scroll-top'),
      'fixture ScrollToTop hover'
    )

    // Switch to Warm Stone Light mode and screenshot
    await moveAway(page)
    const lightClick = await probeSvgMotion(
      page,
      '#qa-theme-light svg[data-glyph="Sun"]',
      () => page.click('#qa-theme-light'),
      'fixture Light Sun click'
    )
    await page.waitForTimeout(300)
    if (shotsDir) {
      await moveAway(page)
      await page.screenshot({ path: path.join(shotsDir, '02-all-72-icons-light.png'), fullPage: true })
    }

    // Verify prefers-reduced-motion disables icon animations
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await moveAway(page)
    await page.waitForTimeout(100)
    await probeSvgMotion(
      page,
      '#qa-icon-grid button[data-qa-icon="Settings"] svg[data-glyph="Settings"]',
      () => page.hover('#qa-icon-grid button[data-qa-icon="Settings"]'),
      'fixture reduced-motion guard',
      { durationMs: 200, expectMotion: false }
    )

    assert.deepEqual(pageErrors, [], `fixture page errors: ${JSON.stringify(pageErrors)}`)
    return {
      fixtureIconsTotal: audit.total,
      all72Animated: gridNames.length,
      minChangedFrames: minFrames,
      clickReplayFrames: clickReplay.changedFrames,
      archiveHoverFrames: archiveHover.changedFrames,
      searchFocusFrames: searchFocus.changedFrames,
      emblemHoverFrames: emblemHover.changedFrames,
      emptyHoverFrames: emptyHover.changedFrames,
      eyeOffHoverFrames: eyeOffHover.changedFrames,
      errorShakeFrames: errorShake.changedFrames,
      scrollTopFrames: scrollTop.changedFrames,
      lightClickFrames: lightClick.changedFrames,
      checkbox
    }
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

// --- Part 2: Load real dist/ Chrome extension in isolated headless temp profile ---
async function runRealExtensionSurfacesCheck() {
  const extensionPath = path.resolve('dist')
  const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-kubai-icons-ext-'))
  let context
  try {
    context = await chromium.launchPersistentContext(profilePath, {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1280, height: 860 },
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`
      ]
    })

    let [worker] = context.serviceWorkers()
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 })
    const extensionId = new URL(worker.url()).host
    const baseUrl = `chrome-extension://${extensionId}`

    // Seed a couple bookmarks in isolated temp profile so Popup & Newtab have real rows/cards
    await worker.evaluate(async () => {
      const tree = await chrome.bookmarks.getTree()
      const bar = tree[0].children?.find((n) => n.id === '1') || tree[0].children?.[0]
      if (!bar?.id) return
      const folder = await chrome.bookmarks.create({ parentId: bar.id, title: 'Kubai Icons QA' })
      await chrome.bookmarks.create({ parentId: folder.id, title: 'Kubai Icons Website', url: 'https://icons.kubai.design/' })
      await chrome.bookmarks.create({ parentId: folder.id, title: 'Curator Project', url: 'https://github.com/sy0u1ti/curator-bookmarks' })
    })

    const page = context.pages()[0] || await context.newPage()
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // 2A. POPUP
    await page.setViewportSize({ width: 680, height: 640 })
    await page.goto(`${baseUrl}/src/popup/popup.html`)
    await page.waitForSelector('#search-input', { timeout: 15000 })
    await page.waitForSelector('svg.kubai-line[data-glyph]', { timeout: 15000 })
    await page.waitForTimeout(450)
    const popupAudit = await auditPageIcons(page, 'real popup')

    await moveAway(page)
    const popupSearchHover = await probeSvgMotion(
      page,
      '.popup-search-shell svg[data-glyph="Search"]',
      () => page.hover('.popup-search-shell'),
      'real popup Search hover'
    )
    if (shotsDir) {
      await moveAway(page)
      await page.screenshot({ path: path.join(shotsDir, '03-real-popup-dark.png') })
    }

    // 2B. OPTIONS
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.goto(`${baseUrl}/src/options/options.html#general`)
    await page.waitForSelector('a[href="#recycle"]', { timeout: 15000 })
    await page.waitForSelector('svg.kubai-line[data-glyph]', { timeout: 15000 })
    await page.waitForTimeout(450)
    const optionsAudit = await auditPageIcons(page, 'real options')

    await moveAway(page)
    const optionsTrashHover = await probeSvgMotion(
      page,
      'a[href="#recycle"] svg[data-glyph="Trash2"]',
      () => page.hover('a[href="#recycle"]'),
      'real options Trash2 hover'
    )
    await moveAway(page)
    const optionsEmblemHover = await probeSvgMotion(
      page,
      '.options-section-emblem svg[data-glyph]',
      () => page.hover('.options-section-emblem'),
      'real options standalone emblem hover'
    )
    if (shotsDir) {
      await moveAway(page)
      await page.screenshot({ path: path.join(shotsDir, '04-real-options-dark.png') })
    }

    // Switch to light mode in real options & capture screenshot
    const lightBtn = page.locator('[data-theme-option="light"]').first()
    if (await lightBtn.count()) {
      await lightBtn.click()
      await page.waitForTimeout(450)
      if (shotsDir) {
        await moveAway(page)
        await page.screenshot({ path: path.join(shotsDir, '05-real-options-light.png') })
      }
      await page.locator('[data-theme-option="dark"]').first().click()
      await page.waitForTimeout(300)
    }

    // Open #availability group so #history (ArchiveRestore) is visible & test it!
    await page.click('a[href="#availability"]')
    await page.waitForTimeout(350)
    const hasHistory = await page.locator('a[href="#history"] svg[data-glyph="ArchiveRestore"]').count()
    let optionsArchiveHover = null
    if (hasHistory) {
      await moveAway(page)
      optionsArchiveHover = await probeSvgMotion(
        page,
        'a[href="#history"] svg[data-glyph="ArchiveRestore"]',
        () => page.hover('a[href="#history"]'),
        'real options ArchiveRestore hover'
      )
    }

    // 2C. NEWTAB
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(`${baseUrl}/src/newtab/newtab.html`)
    await page.waitForSelector('#newtab-settings-trigger', { timeout: 15000 })
    await page.waitForSelector('svg.kubai-line[data-glyph]', { timeout: 15000 })
    await page.waitForTimeout(450)
    const newtabAudit = await auditPageIcons(page, 'real newtab')

    await moveAway(page)
    const newtabSettingsHover = await probeSvgMotion(
      page,
      '#newtab-settings-trigger svg[data-glyph="Settings"]',
      () => page.hover('#newtab-settings-trigger'),
      'real newtab Settings hover'
    )
    if (shotsDir) {
      await moveAway(page)
      await page.screenshot({ path: path.join(shotsDir, '06-real-newtab-dark.png') })
    }

    assert.deepEqual(errors, [], `real extension page errors: ${JSON.stringify(errors)}`)
    return {
      popupAudit,
      popupSearchHoverFrames: popupSearchHover.changedFrames,
      optionsAudit,
      optionsTrashHoverFrames: optionsTrashHover.changedFrames,
      optionsEmblemHoverFrames: optionsEmblemHover.changedFrames,
      optionsArchiveHoverFrames: optionsArchiveHover?.changedFrames ?? null,
      newtabAudit,
      newtabSettingsHoverFrames: newtabSettingsHover.changedFrames
    }
  } finally {
    await context?.close()
    await rm(profilePath, { recursive: true, force: true }).catch(() => {})
  }
}

const fixtureReport = await runAll72IconsFixtureCheck()
const extensionReport = await runRealExtensionSurfacesCheck()
console.log('Kubai Line Icons Browser QA PASSED:', JSON.stringify({ fixtureReport, extensionReport }, null, 2))
