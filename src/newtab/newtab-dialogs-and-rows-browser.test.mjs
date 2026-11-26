import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
const shotDir = path.join(tmpRoot, 'fusion3-qa')
await mkdir(shotDir, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'fusion3-browser-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 960 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  let [worker] = context.serviceWorkers()
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15_000 })
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    const now = Date.now()
    const bm = await chrome.bookmarks.create({
      parentId: '1',
      title: 'Distributed Systems Paper',
      url: 'https://fusion3-qa.example/distributed-paper'
    })
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { version: 1, completed: true, completedAt: now },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#1b2838' },
      curatorBookmarkNewTabFolderSettings: { browseMode: 'expanded', sourceIds: ['1'] },
      curatorBookmarkNewTabModuleSettings: {
        version: 1,
        speedDial: true,
        spaces: true,
        reminders: true,
        order: ['speedDial', 'spaces', 'reminders'],
        zones: { spaces: 'top', reminders: 'top' },
        subTabs: { spaces: 'read-later' }
      },
      curatorBookmarkReadLaterQueue: {
        version: 1,
        updatedAt: now,
        items: [
          {
            id: 'rl-unbookmarked',
            url: 'https://fusion3-qa.example/unbookmarked-essay',
            title: '极简玻璃界面设计笔记与排版规范长标题验证',
            host: 'fusion3-qa.example',
            addedAt: now - 1000,
            readAt: null
          },
          {
            id: 'rl-bookmarked',
            url: 'https://fusion3-qa.example/distributed-paper',
            title: 'Distributed Systems Paper',
            host: 'fusion3-qa.example',
            bookmarkId: bm.id,
            addedAt: now - 2000,
            readAt: null
          },
          {
            id: 'rl-intranet',
            url: 'http://127.0.0.1:8080/internal-dashboard',
            title: 'Local Dev Panel',
            host: '127.0.0.1:8080',
            addedAt: now - 3000,
            readAt: null
          }
        ]
      },
      curatorBookmarkRemindersState: {
        version: 1,
        updatedAt: now,
        items: [
          {
            id: 'rem-overdue',
            bookmarkId: bm.id,
            url: 'https://fusion3-qa.example/distributed-paper',
            title: '逾期回看论文复盘',
            note: '重点复核一致性协议章节',
            remindAt: now - 3600_000,
            status: 'pending',
            createdAt: now - 7200_000,
            updatedAt: now - 7200_000
          },
          {
            id: 'rem-future',
            url: 'https://fusion3-qa.example/future-reading',
            title: '未来计划精读文章',
            remindAt: now + 86_400_000,
            status: 'pending',
            createdAt: now - 1000,
            updatedAt: now - 1000
          }
        ]
      }
    })
    return { bookmarkId: bm.id }
  })

  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  await page.goto(`chrome-extension://${extensionId}/src/newtab/newtab.html`)
  await page.locator('.bookmark-tile').first().waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('#newtab-reminders-module').waitFor({ state: 'visible', timeout: 15_000 })
  const readLaterTab = page.getByRole('tab', { name: /稍后阅读/ })
  if (await readLaterTab.count()) {
    await readLaterTab.click()
  }
  await page.locator('[data-read-later-rail="true"]').first().waitFor({ state: 'attached', timeout: 15_000 })
  await page.locator('[data-reminder-rail="true"]').first().waitFor({ state: 'attached', timeout: 15_000 })

  // 1. Verify borderless glass list rows, 2px overdue bar, and intent rail opacity at rest vs hover/focus
  const rowChecks = await page.evaluate(() => {
    const rlRow = document.querySelector('[data-read-later-rail="true"]')?.closest('li')
    const rlRail = document.querySelector('[data-read-later-rail="true"]')
    const overdueRow = document.querySelector('li[data-reminder-overdue="true"]')
    const overdueBar = overdueRow?.querySelector('[data-overdue-bar="true"]')
    const remRail = overdueRow?.querySelector('[data-reminder-rail="true"]')
    if (!rlRow || !rlRail || !overdueRow || !overdueBar || !remRail) return null
    const rlStyle = getComputedStyle(rlRow)
    const overdueStyle = getComputedStyle(overdueRow)
    return {
      rlBorderTop: rlStyle.borderTopWidth,
      rlBg: rlStyle.backgroundColor,
      rlRailOpacityRest: getComputedStyle(rlRail).opacity,
      overdueBorderTop: overdueStyle.borderTopWidth,
      overdueBg: overdueStyle.backgroundColor,
      overdueBarWidth: overdueBar.getBoundingClientRect().width,
      remRailOpacityRest: getComputedStyle(remRail).opacity
    }
  })
  assert.ok(rowChecks, 'Read Later and Reminder rows must render')
  assert.equal(rowChecks.rlBorderTop, '0px')
  assert.equal(rowChecks.rlBg, 'rgba(0, 0, 0, 0)')
  assert.equal(rowChecks.rlRailOpacityRest, '0')
  assert.equal(rowChecks.overdueBorderTop, '0px')
  assert.equal(rowChecks.overdueBg, 'rgba(0, 0, 0, 0)')
  assert.ok(rowChecks.overdueBarWidth >= 1.5 && rowChecks.overdueBarWidth <= 2.5)
  assert.equal(rowChecks.remRailOpacityRest, '0')

  // Check intranet snapshot button disabled with explicit title
  const intranetRow = page.locator('li').filter({ hasText: 'Local Dev Panel' }).first()
  const intranetSnapBtn = intranetRow.locator('[data-read-later-rail="true"] button').first()
  assert.equal(await intranetSnapBtn.isDisabled(), true)
  const intranetTitle = await intranetSnapBtn.getAttribute('title')
  assert.ok(intranetTitle && intranetTitle.length > 0)

  // Check hover and keyboard focus-within reveal rail smoothly
  const firstRlRow = page.locator('li').filter({ hasText: '极简玻璃界面设计笔记' }).first()
  await firstRlRow.hover()
  await page.waitForFunction(() => {
    const rail = document.querySelector('[data-read-later-rail="true"]')
    return rail && Number.parseFloat(getComputedStyle(rail).opacity) > 0.9
  })
  await page.screenshot({ path: path.join(shotDir, 'rows-hover-1440.png') })

  // Move pointer away and verify keyboard focus-within reveals rail
  await page.mouse.move(4, 4)
  await page.waitForFunction(() => {
    const rail = document.querySelector('[data-read-later-rail="true"]')
    return rail && Number.parseFloat(getComputedStyle(rail).opacity) < 0.1
  })
  await firstRlRow.locator('[data-read-later-rail="true"] button').first().focus()
  await page.waitForFunction(() => {
    const rail = document.querySelector('[data-read-later-rail="true"]')
    return rail && Number.parseFloat(getComputedStyle(rail).opacity) > 0.9
  })

  // 2. Open Snapshot dialog from UNBOOKMARKED Read Later item -> verify glass shell + promote CTA
  await firstRlRow.locator('[data-read-later-rail="true"] button').first().click()
  const snapshotDialog = page.locator('#bookmark-snapshot-dialog')
  await snapshotDialog.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await snapshotDialog.getAttribute('data-glass-tone'), 'panel')
  assert.ok((await snapshotDialog.getAttribute('class') || '').includes('newtab-glass-dialog'))
  await snapshotDialog.getByRole('button', { name: '转存书签并抓取快照' }).waitFor({ state: 'visible' })
  await page.screenshot({ path: path.join(shotDir, 'snapshot-dialog-1440.png') })
  await page.keyboard.press('Escape')
  await snapshotDialog.waitFor({ state: 'hidden', timeout: 10_000 })

  // 3. Open Reminder dialog from Read Later item -> verify glass shell, borderless target info, cross-widget sync
  await firstRlRow.hover()
  await firstRlRow.locator('[data-read-later-rail="true"] button').nth(1).click()
  const reminderDialog = page.locator('#bookmark-reminder-dialog')
  await reminderDialog.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await reminderDialog.getAttribute('data-glass-tone'), 'panel')
  assert.ok((await reminderDialog.getAttribute('class') || '').includes('newtab-glass-dialog'))
  const hasNestedTargetBox = await reminderDialog.evaluate((el) => {
    const titleP = Array.from(el.querySelectorAll('p')).find((p) => p.textContent?.includes('极简玻璃界面设计笔记'))
    if (!titleP?.parentElement) return true
    return getComputedStyle(titleP.parentElement).borderTopWidth !== '0px'
  })
  assert.equal(hasNestedTargetBox, false, 'Reminder dialog target metadata must be borderless')
  await page.screenshot({ path: path.join(shotDir, 'reminder-dialog-1440.png') })
  await reminderDialog.getByRole('button', { name: '设定提醒' }).click()
  await reminderDialog.waitFor({ state: 'hidden', timeout: 10_000 })
  await page.locator('#newtab-reminders-module').getByText('极简玻璃界面设计笔记').waitFor({ state: 'visible', timeout: 10_000 })

  // 4. Open Snapshot dialog from Reminder row -> verify glass shell
  const overdueRow = page.locator('li[data-reminder-overdue="true"]').first()
  await overdueRow.hover()
  await overdueRow.locator('[data-reminder-rail="true"] button').first().click()
  await snapshotDialog.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await snapshotDialog.getAttribute('data-glass-tone'), 'panel')
  await page.keyboard.press('Escape')
  await snapshotDialog.waitFor({ state: 'hidden', timeout: 10_000 })

  // 5. Open QR dialog from bookmark context menu -> verify glass shell
  await page.locator('.bookmark-tile').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /手机扫码/ }).click()
  const qrDialog = page.locator('#bookmark-qr-dialog')
  await qrDialog.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await qrDialog.getAttribute('data-glass-tone'), 'panel')
  assert.ok((await qrDialog.getAttribute('class') || '').includes('newtab-glass-dialog'))
  await page.screenshot({ path: path.join(shotDir, 'qr-dialog-1440.png') })
  await page.keyboard.press('Escape')
  await qrDialog.waitFor({ state: 'hidden', timeout: 10_000 })

  // 6. Responsive widths 1440 / 768 / 390 / 320px: zero horizontal overflow and titles stay readable
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(120)
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth
      const rlLink = document.querySelector('[data-read-later-rail="true"]')?.closest('li')?.querySelector('a')
      const remLink = document.querySelector('[data-reminder-rail="true"]')?.closest('li')?.querySelector('a')
      return {
        overflow,
        rlLinkWidth: rlLink ? rlLink.getBoundingClientRect().width : 0,
        remLinkWidth: remLink ? remLink.getBoundingClientRect().width : 0
      }
    })
    assert.ok(metrics.overflow <= 1, `Horizontal overflow at ${width}px: ${metrics.overflow}`)
    assert.ok(metrics.rlLinkWidth >= 100, `Read Later title crushed at ${width}px: ${metrics.rlLinkWidth}`)
    assert.ok(metrics.remLinkWidth >= 100, `Reminder title crushed at ${width}px: ${metrics.remLinkWidth}`)
    if (width === 390 || width === 320) {
      await page.screenshot({ path: path.join(shotDir, `rows-${width}.png`) })
    }
  }

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
  console.log('Fusion 3 browser checks passed:', { bookmarkId: seeded.bookmarkId, widths: [1440, 768, 390, 320], shots: shotDir })
} finally {
  await context?.close()
  await rm(profilePath, { recursive: true, force: true })
}
