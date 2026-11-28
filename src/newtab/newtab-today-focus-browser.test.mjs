import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import { verifyTodoCapacity } from './newtab-todo-capacity-browser.test.mjs'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'newtab-today-focus-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
  })
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))

  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkNewTabModuleSettings: {
        clock: true,
        spaces: false,
        focus: true,
        notes: false,
        weather: false,
        countdown: false,
        digest: false,
        rss: false,
        reminders: false,
        quote: false,
        calculator: false
      }
    })
  })

  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`console: ${msg.text()}`)
    }
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  await page.addInitScript(() => {
    const heights = []
    window.__clockSlotHeights = heights
    const observe = () => {
      const stack = document.querySelector('.newtab-utility-stack')
      if (!stack) {
        requestAnimationFrame(observe)
        return
      }
      const record = () => {
        const h = Math.round(stack.getBoundingClientRect().height)
        if (h > 0 && heights[heights.length - 1] !== h) heights.push(h)
      }
      record()
      new ResizeObserver(record).observe(stack)
    }
    observe()
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await page.locator('#newtab-clock-module').waitFor({ state: 'visible', timeout: 10_000 })
  const pill = page.locator('#newtab-today-focus-pill')
  await pill.waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await pill.getAttribute('data-focus-mode'), 'empty')

  const readLayout = () =>
    page.evaluate(() => ({
      offsetY: getComputedStyle(document.documentElement).getPropertyValue('--search-offset-y').trim(),
      searchTop: Math.round(document.querySelector('.newtab-search-widget')?.getBoundingClientRect().top || 0),
      slotHeight: Math.round(document.getElementById('newtab-today-focus-slot')?.getBoundingClientRect().height || 0)
    }))

  const baseline = await readLayout()
  assert.equal(baseline.slotHeight, 32, `Slot height must stay 32px, got ${baseline.slotHeight}`)
  const coldStartHeights = await page.evaluate(() => ({
    recorded: window.__clockSlotHeights || [],
    clockHeight: Math.round(document.getElementById('newtab-clock-module')?.getBoundingClientRect().height || 0)
  }))
  assert.equal(coldStartHeights.clockHeight, 178, `Clock height at 1440px should be 178px, got ${coldStartHeights.clockHeight}`)
  if (coldStartHeights.recorded.length > 1) {
    const minH = Math.min(...coldStartHeights.recorded)
    const maxH = Math.max(...coldStartHeights.recorded)
    assert.equal(maxH - minH, 0, `ClockPlaceholder -> NewtabClockModule height shifted: ${JSON.stringify(coldStartHeights.recorded)}`)
  }

  // 1. Empty -> inline input -> Enter saves first todo with 0px search shift
  await pill.click()
  const input = page.locator('#newtab-today-focus-input')
  await input.waitFor({ state: 'visible', timeout: 3_000 })
  const duringInput = await readLayout()
  assert.equal(duringInput.searchTop, baseline.searchTop, 'Inline input must cause 0px search shift')
  assert.equal(duringInput.offsetY, baseline.offsetY, 'Inline input must keep --search-offset-y unchanged')

  await input.fill('完成架构评审')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => document.getElementById('newtab-today-focus-pill')?.getAttribute('data-focus-mode') === 'active',
    undefined,
    { timeout: 5_000 }
  )
  assert.ok((await pill.innerText()).includes('完成架构评审'))
  assert.ok((await pill.innerText()).includes('25m'))
  assert.equal((await readLayout()).searchTop, baseline.searchTop, 'Active focus pill must cause 0px search shift')

  // 2. Live sync with NewtabFocusModule (todo + Pomodoro timer)
  const focusWidget = page.locator('#newtab-focus-module')
  await focusWidget.waitFor({ state: 'visible', timeout: 8_000 })
  await focusWidget.locator('text=完成架构评审').waitFor({ state: 'visible', timeout: 5_000 })

  const timerBtn = page.locator('[data-today-focus-action="toggle-timer"]')
  await timerBtn.click()
  await page.waitForFunction(
    () => document.querySelector('[data-today-focus-action="toggle-timer"]')?.getAttribute('aria-pressed') === 'true',
    undefined,
    { timeout: 5_000 }
  )
  assert.ok(await timerBtn.locator('svg circle').count() >= 2, 'Running Pomodoro must render mini SVG progress ring')
  // Verify Focus widget also reflects running timer via storage sync
  await focusWidget.getByRole('button', { name: /暂停/ }).waitFor({ state: 'visible', timeout: 5_000 })

  await timerBtn.click()
  await page.waitForFunction(
    () => document.querySelector('[data-today-focus-action="toggle-timer"]')?.getAttribute('aria-pressed') === 'false',
    undefined,
    { timeout: 5_000 }
  )

  // 3. Complete todo -> completed state with 0px shift
  await page.locator('[data-today-focus-action="toggle-done"]').click()
  await page.waitForFunction(
    () => document.getElementById('newtab-today-focus-pill')?.getAttribute('data-focus-mode') === 'completed',
    undefined,
    { timeout: 5_000 }
  )
  assert.equal((await readLayout()).searchTop, baseline.searchTop, 'Completed pill must cause 0px search shift')

  // 4. Due bookmark reminders badge appears reactively and completes inline
  await worker.evaluate(async () => {
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkRemindersState: {
        version: 1,
        updatedAt: now,
        items: [
          {
            id: 'due-rem-1',
            title: '回看分布式系统论文',
            url: 'https://example.test/raft',
            remindAt: now - 30_000,
            status: 'pending',
            note: '',
            createdAt: now - 60_000,
            updatedAt: now - 60_000
          }
        ]
      }
    })
  })
  const remBadge = page.locator('#newtab-today-focus-reminders-badge')
  await remBadge.waitFor({ state: 'visible', timeout: 5_000 })
  assert.ok((await remBadge.innerText()).includes('1'))
  await remBadge.click()
  await page.locator('#newtab-today-focus-reminders-popover', { hasText: '回看分布式系统论文' }).waitFor({ state: 'visible', timeout: 3_000 })
  await page.getByRole('button', { name: '完成提醒：回看分布式系统论文' }).click()
  await remBadge.waitFor({ state: 'hidden', timeout: 5_000 })

  // 5. Zen Mode & Privacy Mode hide personal pill with 0px search shift
  await page.keyboard.press('Alt+z')
  await pill.waitFor({ state: 'hidden', timeout: 3_000 })
  await page.keyboard.press('Alt+z')
  await pill.waitFor({ state: 'visible', timeout: 3_000 })
  await page.keyboard.press('Alt+p')
  await pill.waitFor({ state: 'hidden', timeout: 3_000 })
  await page.keyboard.press('Alt+p')
  await pill.waitFor({ state: 'visible', timeout: 3_000 })

  // 6. Responsive 768px, 390px & 360px audit with simultaneous long active title + running timer + due reminder badge AND input mode + due reminder badge
  await worker.evaluate(async () => {
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkRemindersState: {
        version: 1,
        updatedAt: now,
        items: [
          {
            id: 'due-rem-narrow-1',
            title: '窄屏提醒回归项',
            url: 'https://example.test/narrow',
            remindAt: now - 30_000,
            status: 'pending',
            note: '',
            createdAt: now - 60_000,
            updatedAt: now - 60_000
          }
        ]
      }
    })
  })
  await remBadge.waitFor({ state: 'visible', timeout: 5_000 })
  await page.locator('[data-today-focus-action="quick-add"]').click()
  await input.waitFor({ state: 'visible', timeout: 3_000 })

  // 6a. Input mode + due reminder badge at 390px and 360px
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 840 })
    await page.waitForTimeout(100)
    const audit = await page.evaluate(() => {
      const pillRect = document.getElementById('newtab-today-focus-pill')?.getBoundingClientRect()
      const badgeRect = document.getElementById('newtab-today-focus-reminders-badge')?.getBoundingClientRect()
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        pillInViewport: Boolean(pillRect && pillRect.left >= 0 && pillRect.right <= window.innerWidth + 1 && Math.round(pillRect.height) === 32),
        badgeInViewport: Boolean(badgeRect && badgeRect.left >= 0 && badgeRect.right <= window.innerWidth + 1 && Math.round(badgeRect.height) === 32),
        nonOverlapping: Boolean(pillRect && badgeRect && pillRect.right <= badgeRect.left + 1)
      }
    })
    assert.equal(audit.overflowX, false, `Input + badge at ${width}px must have 0px overflow: ${JSON.stringify(audit)}`)
    assert.equal(audit.pillInViewport, true, `Input pill at ${width}px out of viewport: ${JSON.stringify(audit)}`)
    assert.equal(audit.badgeInViewport, true, `Reminder badge (input) at ${width}px out of viewport: ${JSON.stringify(audit)}`)
    assert.equal(audit.nonOverlapping, true, `Input pill & badge overlap at ${width}px: ${JSON.stringify(audit)}`)
  }

  // 6b. Long active title + running Pomodoro + due reminder badge at 768px, 390px and 360px
  await input.fill('完成多端书签架构重构与超长窄屏布局零溢出回归验收清单任务')
  await page.keyboard.press('Enter')
  await page.waitForFunction(
    () => document.getElementById('newtab-today-focus-pill')?.getAttribute('data-focus-mode') === 'active',
    undefined,
    { timeout: 5_000 }
  )
  await timerBtn.click()
  await page.waitForFunction(
    () => document.querySelector('[data-today-focus-action="toggle-timer"]')?.getAttribute('aria-pressed') === 'true',
    undefined,
    { timeout: 5_000 }
  )

  for (const width of [768, 390, 360]) {
    await page.setViewportSize({ width, height: 840 })
    await page.waitForTimeout(100)
    const audit = await page.evaluate(() => {
      const pillRect = document.getElementById('newtab-today-focus-pill')?.getBoundingClientRect()
      const badgeRect = document.getElementById('newtab-today-focus-reminders-badge')?.getBoundingClientRect()
      const timerRect = document.querySelector('[data-today-focus-action="toggle-timer"]')?.getBoundingClientRect()
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        pillInViewport: Boolean(pillRect && pillRect.left >= 0 && pillRect.right <= window.innerWidth + 1 && Math.round(pillRect.height) === 32),
        badgeInViewport: Boolean(badgeRect && badgeRect.left >= 0 && badgeRect.right <= window.innerWidth + 1 && Math.round(badgeRect.height) === 32),
        nonOverlapping: Boolean(pillRect && badgeRect && pillRect.right <= badgeRect.left + 1),
        timerWidth: Math.round(timerRect?.width || 0)
      }
    })
    assert.equal(audit.overflowX, false, `Active long title + timer + badge at ${width}px must have 0px overflow: ${JSON.stringify(audit)}`)
    assert.equal(audit.pillInViewport, true, `Active pill at ${width}px out of viewport: ${JSON.stringify(audit)}`)
    assert.equal(audit.badgeInViewport, true, `Reminder badge (active) at ${width}px out of viewport: ${JSON.stringify(audit)}`)
    assert.equal(audit.nonOverlapping, true, `Active pill & badge overlap at ${width}px: ${JSON.stringify(audit)}`)
    assert.ok(audit.timerWidth >= 56, `Timer button squished at ${width}px: ${audit.timerWidth}px`)
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  const otherPage = await context.newPage()
  await otherPage.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await verifyTodoCapacity(page, otherPage)
  await otherPage.close()

  // 7. Clock control bar '焦点' toggle hides the slot cleanly
  await page.locator('#newtab-clock-module').hover()
  await page.getByRole('button', { name: '隐藏今日焦点胶囊' }).click()
  await page.locator('#newtab-today-focus-slot').waitFor({ state: 'hidden', timeout: 3_000 })

  assert.deepEqual(errors, [], `Unexpected errors: ${errors.join('; ')}`)
  console.log('New Tab Today Focus + Mini Pomodoro Ring browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
