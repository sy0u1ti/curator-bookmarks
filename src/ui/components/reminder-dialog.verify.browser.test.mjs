import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import {
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
  createIsolatedRunId,
  resolveIsolatedBrowserLaunch
} from '../../testing/isolated-browser.mjs'
import {
  REMINDERS_KEY,
  assertOnlyPlannedLeak,
  captureError,
  evaluateInAllServiceWorkers,
  evaluateInServiceWorker,
  formatExpectedClock,
  lastTabLeakPrelude,
  makePendingReminder,
  openBookmarkReminderDialogFromNewtab,
  probeBeforeContextClose,
  readRemindersState,
  seedNewtabState,
  sendProxyHttpGet,
  sendRawProxyConnect,
  waitForDialogStatus,
  waitForLocatorText,
  withReminderSession,
  writeRemindersState
} from './reminder-dialog-browser-harness.mjs'
import { startLocalFixtureServer } from '../../../scripts/verify-real-run.mjs'

const PREMATURE_LIFECYCLE_FRAGMENT = '已过期的提醒不会补发弹窗'
const MANAGE_ALL_OPEN_FAILED =
  '无法打开提醒管理页面，请稍后重试，或手动打开新标签页查看全部提醒。'
const SUPER_LONG_TITLE = `${'超长标题测试'.repeat(26)}结尾标记`
assert.equal(SUPER_LONG_TITLE.length, 160)

const readPendingIds = async (page) =>
  (await readRemindersState(page)).items.filter((item) => item.status === 'pending').map((item) => item.id).sort()

/** Runs in a page or service worker and reports what really happened to the request. */
const probeFetch = async ({ url, init }) => {
  try {
    return { blocked: false, status: (await fetch(url, init)).status }
  } catch (error) {
    return { blocked: true, error: error.name }
  }
}
const BLOCKED = { blocked: true, error: 'TypeError' }

/** Runs against a private copy of the build whose service worker executes extra code before the product code. */
async function withServiceWorkerPrelude(prelude, fn) {
  const workDir = await createExclusiveIsolatedDir(process.cwd(), createIsolatedRunId('rd-start'))
  try {
    const distDir = path.join(workDir, 'dist')
    await cp(process.env.CURATOR_DIST_DIR || 'dist', distDir, { recursive: true })
    const loaderPath = path.join(distDir, 'service-worker-loader.js')
    await writeFile(loaderPath, `${prelude};\n${await readFile(loaderPath, 'utf8')}`)
    await fn(distDir)
  } finally {
    await cleanupIsolatedRunDir(workDir)
  }
}

test('T08a harness: a leak while the service worker starts is caught before any route is attached', async () => {
  const prelude = `globalThis.__bootProbe = fetch('https://startup-leak-t08a.invalid/boot', { signal: AbortSignal.timeout(15000) }).then(() => 'answered', (error) => error.name)`
  await withServiceWorkerPrelude(prelude, async (distDir) => {
    let bootProbe = ''
    let completed = false
    const error = await captureError(() =>
      withReminderSession(async () => { completed = true }, {
        launchOverrides: { distDir },
        beforeRoutes: async (context) => {
          bootProbe = await evaluateInServiceWorker(context, () => globalThis.__bootProbe)
        }
      })
    )
    assert.deepEqual([bootProbe, completed], ['TypeError', true])
    assertOnlyPlannedLeak(error, { outbound: ['CONNECT startup-leak-t08a.invalid:443', 'https://startup-leak-t08a.invalid/boot'] })
  })
})

test('T08a harness: service workers that are still calling extension APIs are stopped before the browser shuts down', async () => {
  let spins = 0
  const spinning = new EventEmitter()
  const counter = await startLocalFixtureServer({
    onFixtureRequest: (req) => {
      if (req.url !== '/spin') return false
      spins += 1
      spinning.emit('spin')
      return false
    }
  })
  const origin = new URL(counter.url).origin
  const prelude = `(function spin() { void chrome.storage.local.get('t08a-spin').then(() => fetch('${origin}/spin', { mode: 'no-cors', cache: 'no-store' })).finally(spin) })()`
  try {
    await withServiceWorkerPrelude(prelude, async (distDir) => {
      const shutdown = {}
      const error = await captureError(() =>
        withReminderSession(async ({ context }) => {
          if (spins === 0) await once(spinning, 'spin', { signal: AbortSignal.timeout(15_000) })
          probeBeforeContextClose(context, async () => {
            shutdown.workers = context.serviceWorkers().length
            shutdown.before = spins
            for (let turn = 0; turn < 200; turn += 1) assert.equal((await fetch(counter.url)).status, 200)
            shutdown.during = spins - shutdown.before
          })
        }, { launchOverrides: { distDir } })
      )
      assert.equal(error, null, String(error?.message))
      assert.ok(shutdown.before > 0, 'the workers must have been busy')
      assert.ok(shutdown.during <= shutdown.workers, `only a request already in flight may land, got ${JSON.stringify(shutdown)}`)
    })
  } finally {
    await counter.close()
  }
})

test('T08a harness: a service worker that leaks and throws when the last page closes is still caught', async () => {
  const leakUrl = 'https://onremoved-leak-t08a.invalid/bye'
  const prelude = lastTabLeakPrelude(leakUrl)
  // Receipts only explain a failure; they never decide whether the leak was caught.
  const clues = { registered: [], afterPause: null, receipts: [] }
  let phase = 'running'
  const counter = await startLocalFixtureServer({
    onFixtureRequest: (req, res) => {
      const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1')
      if (pathname !== '/receipt') return false
      clues.receipts.push({ ...Object.fromEntries(searchParams), arrived: phase })
      res.writeHead(204).end()
      return true
    }
  })
  const receiptPrelude = `globalThis.__worker = crypto.randomUUID().slice(0, 8); globalThis.__receipts = []; globalThis.__sendReceipt = (fields) => { __receipts.push(fetch('${new URL(counter.url).origin}/receipt?' + new URLSearchParams({ worker: __worker, ...fields }), { mode: 'no-cors', cache: 'no-store' }).catch(() => {})) }; chrome.tabs.onRemoved.addListener((tabId, { windowId, isWindowClosing }) => { __sendReceipt({ event: 'removed', tabId, windowId, isWindowClosing }) })`
  const describeClues = () => {
    const isRegistered = ({ worker, tabId }) => clues.registered.some((entry) => entry.worker === worker && entry.tabs.some(([id]) => String(id) === tabId))
    const receipts = clues.receipts.slice(0, 20).map((receipt) => (receipt.event === 'removed' ? { ...receipt, wasLastTab: isRegistered(receipt) } : receipt))
    return `Clues, not a verdict (a missing receipt does not prove that a worker is gone): ${JSON.stringify({ ...clues, receipts, receiptCount: clues.receipts.length })}`
  }
  try {
    await withServiceWorkerPrelude(`${receiptPrelude}; ${prelude}`, async (distDir) => {
      let armed = false
      const error = await captureError(() =>
        withReminderSession(async ({ context }) => {
          assert.equal(context.pages().length, 1, 'the session must still own the page that closes the window')
          await evaluateInAllServiceWorkers(context, () => globalThis.__armed ?? new Promise((resolve) => { globalThis.__onArmed = resolve }))
          clues.registered = await evaluateInAllServiceWorkers(context, async () => {
            const tabs = await chrome.tabs.query({})
            if (tabs.length !== 1 || !Number.isInteger(tabs[0].id)) throw new Error('T08a: expected one identifiable tab before teardown')
            globalThis.__lastTabId = tabs[0].id
            globalThis.__sendReceipt({ event: 'armed' })
            await Promise.all(globalThis.__receipts)
            return { worker: globalThis.__worker, tabs: tabs.map(({ id, windowId }) => [id, windowId]) }
          })
          armed = clues.registered.length > 0
          probeBeforeContextClose(context, async () => {
            phase = 'after-pause'
            clues.afterPause = { workers: context.serviceWorkers().length, pages: context.pages().length }
          })
          phase = 'closing'
        }, { launchOverrides: { distDir } })
      )
      try {
        assert.equal(armed, true, String(error?.message))
        assertOnlyPlannedLeak(error, { outbound: [leakUrl], runtime: [/onremoved-failure-t08a/, /^ +at chrome-extension:.*\/service-worker-loader\.js:1:/] })
      } catch (failure) {
        throw new Error(`${failure.message}\n${describeClues()}`, { cause: failure })
      }
    })
  } finally {
    await counter.close()
  }
})

test('T08a harness: a leak sent while the browser shuts down is caught after it has closed', async () => {
  let opened = false
  const error = await captureError(() =>
    withReminderSession(
      async ({ context, fixtureUrl }) => {
        const page = await context.newPage()
        await page.goto(fixtureUrl, { waitUntil: 'domcontentloaded' })
        opened = await page.evaluate(() => window.__beaconArmed === true)
      },
      {
        fixtureHtml: `<!doctype html><meta charset="utf-8"><title>T08a</title><script>
          window.__beaconArmed = true
          addEventListener('pagehide', () => navigator.sendBeacon('https://shutdown-leak-t08a.invalid/bye', '1'))</script>`
      }
    )
  )
  assert.equal(opened, true)
  assertOnlyPlannedLeak(error, { outbound: ['CONNECT shutdown-leak-t08a.invalid:443', 'https://shutdown-leak-t08a.invalid/bye'] })
})

test('T08a harness: extension page, service worker and proxy requests are blocked and logged in full', async () => {
  const outcome = {}
  const error = await captureError(() =>
    withReminderSession(async ({ context, serviceWorker, extensionBaseUrl, proxyPort }) => {
      const page = await context.newPage()
      await page.goto(`${extensionBaseUrl}/src/newtab/newtab.html`, { waitUntil: 'domcontentloaded' })
      outcome.page = await page.evaluate(probeFetch, { url: 'https://www.google.com/counterexample-page' })
      outcome.worker = await serviceWorker.evaluate(probeFetch, { url: 'https://accounts.google.com/counterexample-sw' })
      outcome.proxyGet = await sendProxyHttpGet(proxyPort, 'http://blocked-proxy-counterexample.invalid/ping')
      await page.close()
      outcome.completed = true
    })
  )
  assert.deepEqual(outcome, { page: BLOCKED, worker: BLOCKED, proxyGet: 403, completed: true })
  assertOnlyPlannedLeak(error, {
    outbound: [
      'https://www.google.com/counterexample-page',
      'https://accounts.google.com/counterexample-sw',
      'http://blocked-proxy-counterexample.invalid/ping'
    ],
    runtime: [/^console\.error \(chrome-extension:.*newtab\.html\): Failed to load resource: net::ERR_BLOCKED_BY_CLIENT/]
  })
})

test('T08a harness: allowed hosts on another port or method are still leaks', async () => {
  const update = {}
  const updateError = await captureError(() =>
    withReminderSession(async ({ serviceWorker, proxyPort }) => {
      update.connect = (await sendRawProxyConnect(proxyPort, 'update.citrolabs.ai:9443')).split('\r\n')[0]
      update.worker = await serviceWorker.evaluate(probeFetch, {
        url: 'https://update.citrolabs.ai:9443/service/update2', init: { method: 'POST', body: 'leak' }
      })
      update.completed = true
    })
  )
  assert.deepEqual(update, { connect: 'HTTP/1.1 403 Forbidden', worker: BLOCKED, completed: true })
  assertOnlyPlannedLeak(updateError, { outbound: ['CONNECT update.citrolabs.ai:9443', 'https://update.citrolabs.ai:9443/service/update2'] })

  const google = {}
  const googleError = await captureError(() =>
    withReminderSession(async ({ serviceWorker }) => {
      google.worker = await serviceWorker.evaluate(probeFetch, {
        url: 'http://www.google.com:8888/fixture', init: { method: 'POST', body: 'sw-leak' }
      })
      google.completed = true
    })
  )
  assert.deepEqual(google, { worker: BLOCKED, completed: true })
  assertOnlyPlannedLeak(googleError, { outbound: ['http://www.google.com:8888/fixture'] })
})

test('T08a end-to-end verification in isolated headless Ego Lite (full-lifecycle 0 outbound requests)', async () => {
  let runDir = ''
  await withReminderSession(
    async ({ context, serviceWorker, extensionId, extensionBaseUrl, fixtureOrigin, runDir: sessionRunDir, browser }) => {
      runDir = sessionRunDir
      assert.equal(browser.engine, resolveIsolatedBrowserLaunch().engine, 'the engine must follow the real environment')
      assert.match(extensionId, /^[a-z]{32}$/)
      assert.equal(await serviceWorker.evaluate(() => chrome.runtime.id), extensionId)
      assert.ok(serviceWorker.url().startsWith(`chrome-extension://${extensionId}/`))

      const page = await context.newPage()
      await page.goto(`${extensionBaseUrl}/src/newtab/newtab.html`, { waitUntil: 'domcontentloaded' })

      const mainUrl = `${fixtureOrigin}/main`
      const otherUrl = `${fixtureOrigin}/other`
      const longUrl = `${fixtureOrigin}/long-title`
      const sharedAbUrl = `${fixtureOrigin}/shared-ab`
      const unboundUrl = `${fixtureOrigin}/read-later-unbound`
      const now = Date.now()

      const seeded = await seedNewtabState(page, {
        bookmarks: [
          { title: '主验证书签', url: mainUrl },
          { title: '另一个待回看书签', url: otherUrl },
          { title: SUPER_LONG_TITLE, url: longUrl },
          { title: '同链接书签 A', url: sharedAbUrl },
          { title: '同链接书签 B', url: sharedAbUrl }
        ],
        readLaterItems: [{ id: 'rl-unbound-1', title: '稍后读未绑定文章', url: unboundUrl }],
        reminders: [
          {
            id: 'rem-main-1',
            bookmarkIndex: 0,
            title: '主验证书签',
            url: mainUrl,
            note: '初版提醒备注',
            remindAt: now + 3 * 60 * 60 * 1000,
            status: 'pending'
          },
          {
            id: 'rem-other-1',
            bookmarkIndex: 1,
            title: '另一个待回看书签',
            url: otherUrl,
            note: '无关提醒必须保持完好',
            remindAt: now - 10 * 60_000,
            status: 'pending'
          }
        ]
      })
      await page.reload({ waitUntil: 'domcontentloaded' })

      const mainBookmarkId = seeded.createdBookmarks[0].id
      const otherBookmarkId = seeded.createdBookmarks[1].id
      const longBookmarkId = seeded.createdBookmarks[2].id
      const sharedABookmarkId = seeded.createdBookmarks[3].id
      const sharedBBookmarkId = seeded.createdBookmarks[4].id

      // A. Restore 6b40de1d dialog contracts: labels, reserves, 2->1 count & storage isolation, plus 1->0 continuity
      let dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      assert.equal(await dialog.locator('[data-reminder-lifecycle-note="true"]').count(), 0)
      assert.equal((await dialog.textContent())?.includes(PREMATURE_LIFECYCLE_FRAGMENT), false)

      await dialog.getByRole('button', { name: '关闭回看提醒对话框' }).waitFor({ state: 'visible', timeout: 5_000 })
      const closeBtn = dialog.locator('[data-reminder-close-action="true"]')
      assert.equal((await closeBtn.textContent())?.trim(), '关闭')

      const cancelBtn = dialog.locator('[data-reminder-cancel-action="true"]')
      await cancelBtn.waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await cancelBtn.getAttribute('aria-label'), '取消「主验证书签」的回看提醒')
      assert.equal((await cancelBtn.textContent())?.trim(), '取消提醒')
      const reservedLabels = await cancelBtn.evaluate((node) =>
        Array.from(node.querySelectorAll('.curator-stable-label-reserve')).map((el) =>
          el.getAttribute('data-reserve')
        )
      )
      assert.deepEqual(reservedLabels, ['取消提醒', '正在取消…'])

      const manageAllBtn = dialog.getByRole('button', { name: '打开集中回看提醒管理列表' })
      await manageAllBtn.waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal((await manageAllBtn.innerText()).replace(/\s+/g, ''), '管理全部提醒（2）')
      const initialLiveStatus = await waitForDialogStatus(page, dialog, { pattern: /^预计提醒：/, tone: 'neutral' })
      assert.equal(initialLiveStatus.text.includes('取消回看提醒失败'), false)
      assert.equal(
        (await dialog.locator('[data-reminder-dialog-status="true"]').textContent())?.includes('取消回看提醒失败，请稍后重试。'),
        true,
        'Sanity check: parent container includes hidden reserve text, proving live-node check avoids false positives'
      )

      // Clicking 关闭 exits without deleting anything
      await closeBtn.click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
      assert.deepEqual(await readPendingIds(page), ['rem-main-1', 'rem-other-1'])

      // Cancel rem-main-1: verify exact live status, 2->1 count, original ID removed, unrelated reminder intact
      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      await dialog.locator('[data-reminder-cancel-action="true"]').click()
      await waitForDialogStatus(page, dialog, { text: '已取消该书签的回看提醒。', tone: 'success' })
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'hidden', timeout: 5_000 })
      assert.equal(
        (await dialog.getByRole('button', { name: '打开集中回看提醒管理列表' }).innerText()).replace(/\s+/g, ''),
        '管理全部提醒（1）'
      )

      const itemsAfterFirstCancel = (await readRemindersState(page)).items
      assert.equal(itemsAfterFirstCancel.some((item) => item.id === 'rem-main-1'), false)
      assert.ok(
        itemsAfterFirstCancel.some(
          (item) => item.id === 'rem-other-1' && item.bookmarkId === otherBookmarkId && item.status === 'pending'
        )
      )
      assert.equal(itemsAfterFirstCancel.length, 1)

      // Consecutive notice toasts: cancel -> reschedule AND reschedule -> cancel
      const noticeHost = page.locator('.newtab-delete-toast').first()
      await waitForLocatorText(page, noticeHost, '已取消「主验证书签」的回看提醒。')
      await dialog.locator('button[type="submit"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
      await waitForLocatorText(page, noticeHost, '已设定回看提醒')
      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      await dialog.locator('[data-reminder-cancel-action="true"]').click()
      await waitForDialogStatus(page, dialog, { text: '已取消该书签的回看提醒。', tone: 'success' })
      await waitForLocatorText(page, noticeHost, '已取消「主验证书签」的回看提醒。')
      await dialog.locator('[data-reminder-close-action="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

      // 1->0 width stability & RollingNumber continuity
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [makePendingReminder({ id: 'rem-only-1', bookmarkId: mainBookmarkId, title: '主验证书签', url: mainUrl, note: '最后一条' })]
      })
      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      const onlyCancelBtn = dialog.locator('[data-reminder-cancel-action="true"]')
      await onlyCancelBtn.waitFor({ state: 'visible', timeout: 5_000 })
      const onlyManageBtn = dialog.locator('[data-reminder-manage-all="true"]')
      await page.evaluate(async (el) => {
        const dialogRoot = el?.closest('[role="dialog"]') ?? el
        if (dialogRoot) {
          await Promise.all(
            dialogRoot.getAnimations({ subtree: true }).map((a) =>
              a.finished.catch((err) => {
                if (err?.name !== 'AbortError') throw err
              })
            )
          )
        }
      }, await onlyManageBtn.elementHandle())
      const beforeMetrics = await onlyManageBtn.evaluate((el) => ({
        offsetWidth: el.offsetWidth,
        rectWidth: el.getBoundingClientRect().width
      }))
      assert.equal((await onlyManageBtn.innerText()).replace(/\s+/g, ''), '管理全部提醒（1）')
      await onlyCancelBtn.click()
      await waitForDialogStatus(page, dialog, { text: '已取消该书签的回看提醒。', tone: 'success' })
      await onlyCancelBtn.waitFor({ state: 'hidden', timeout: 5_000 })
      const manageCountEl = dialog.locator('[data-reminder-manage-count="true"]')
      await manageCountEl.waitFor({ state: 'hidden', timeout: 5_000 })
      assert.equal(await onlyCancelBtn.getAttribute('aria-hidden'), 'true')
      assert.equal(await manageCountEl.getAttribute('aria-hidden'), 'true')
      const afterMetrics = await onlyManageBtn.evaluate((el) => ({
        offsetWidth: el.offsetWidth,
        rectWidth: el.getBoundingClientRect().width
      }))
      assert.equal(afterMetrics.offsetWidth, beforeMetrics.offsetWidth)
      assert.ok(Math.abs(afterMetrics.rectWidth - beforeMetrics.rectWidth) <= 1)
      assert.equal((await onlyManageBtn.innerText()).replace(/\s+/g, ''), '管理全部提醒')
      await dialog.locator('[data-reminder-close-action="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

      // B. Cross-tab concurrent cancel counter-examples + A/B save isolation + unbound->bound race
      // B1: marked done by another tab
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [makePendingReminder({ id: 'rem-b1', bookmarkId: mainBookmarkId, title: '主验证书签', url: mainUrl, note: 'B1' })]
      })
      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      await waitForDialogStatus(page, dialog, { pattern: /^预计提醒：/, tone: 'neutral' })
      const beforeB1 = await readRemindersState(page)
      await writeRemindersState(page, {
        ...beforeB1,
        items: beforeB1.items.map((item) => (item.id === 'rem-b1' ? { ...item, status: 'done' } : item))
      })
      await dialog.locator('[data-reminder-cancel-action="true"]').click()
      await waitForDialogStatus(page, dialog, { text: '取消回看提醒失败，请稍后重试。', tone: 'error' })
      assert.equal((await readRemindersState(page)).items.find((i) => i.id === 'rem-b1')?.status, 'done')
      await dialog.locator('[data-reminder-close-action="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

      // B2: deleted & recreated with new ID by another tab
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [makePendingReminder({ id: 'rem-b2-old', bookmarkId: mainBookmarkId, title: '主验证书签', url: mainUrl, note: '旧ID' })]
      })
      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      await waitForDialogStatus(page, dialog, { pattern: /^预计提醒：/, tone: 'neutral' })
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [
          makePendingReminder({
            id: 'rem-b2-new',
            bookmarkId: mainBookmarkId,
            title: '主验证书签',
            url: mainUrl,
            note: '新ID',
            remindOffsetMs: 4 * 60 * 60 * 1000
          })
        ]
      })
      await dialog.locator('[data-reminder-cancel-action="true"]').click()
      await waitForDialogStatus(page, dialog, { text: '取消回看提醒失败，请稍后重试。', tone: 'error' })
      const stateAfterB2 = await readRemindersState(page)
      assert.equal(stateAfterB2.items.length, 1)
      assert.equal(stateAfterB2.items[0].id, 'rem-b2-new')
      await dialog.locator('[data-reminder-close-action="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

      // B3: disappeared completely in another tab (fresh dialog guarantees neutral initial live text)
      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      const b3InitialStatus = await waitForDialogStatus(page, dialog, { pattern: /^预计提醒：/, tone: 'neutral' })
      assert.notEqual(b3InitialStatus.text, '取消回看提醒失败，请稍后重试。')
      await writeRemindersState(page, { version: 1, updatedAt: Date.now(), items: [] })
      await dialog.locator('[data-reminder-cancel-action="true"]').click()
      await waitForDialogStatus(page, dialog, { text: '取消回看提醒失败，请稍后重试。', tone: 'error' })
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'hidden', timeout: 5_000 })
      await dialog.locator('[data-reminder-close-action="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })

      // B4: A/B same-URL bookmark save preserves B's ID and note while creating a separate record for A
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [
          makePendingReminder({
            id: 'rem-shared-b',
            bookmarkId: sharedBBookmarkId,
            title: '同链接书签 B',
            url: sharedAbUrl,
            note: '书签B不能被覆盖的备注'
          })
        ]
      })
      dialog = await openBookmarkReminderDialogFromNewtab(page, sharedABookmarkId)
      await waitForDialogStatus(page, dialog, { pattern: /^预计提醒：/, tone: 'neutral' })
      assert.equal(await dialog.locator('[data-reminder-cancel-action="true"]').getAttribute('aria-hidden'), 'true')
      assert.equal(await dialog.locator('#bookmark-reminder-note-input').inputValue(), '')
      assert.equal((await dialog.locator('button[type="submit"]').innerText()).trim(), '设定提醒')
      await dialog.locator('button[type="submit"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
      const stateAfterAB = await readRemindersState(page)
      assert.equal(stateAfterAB.items.length, 2)
      const keptB = stateAfterAB.items.find((item) => item.id === 'rem-shared-b')
      assert.ok(keptB && keptB.bookmarkId === sharedBBookmarkId && keptB.note === '书签B不能被覆盖的备注')
      const createdA = stateAfterAB.items.find((item) => item.bookmarkId === sharedABookmarkId)
      assert.ok(createdA && createdA.id !== 'rem-shared-b' && createdA.note === '')

      // B5: Read-later dialog opened without bookmarkId loads unbound reminder -> bound to B elsewhere -> stale cancel fails & refreshes
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [
          makePendingReminder({
            id: 'rem-unbound-race',
            title: '稍后读未绑定文章',
            url: unboundUrl,
            note: '未绑定初始备注'
          })
        ]
      })
      await page.locator('#newtab-inbox-trigger').click()
      await page.locator('#newtab-inbox-popover').waitFor({ state: 'visible', timeout: 10_000 })
      await page.locator('#newtab-inbox-tab-read-later').click()
      const readLaterRow = page.locator('#newtab-inbox-popover li').filter({ hasText: '稍后读未绑定文章' }).first()
      await readLaterRow.waitFor({ state: 'visible', timeout: 10_000 })
      await readLaterRow.hover()
      const readLaterBtn = readLaterRow.getByRole('button', { name: '设为回看提醒：稍后读未绑定文章' })
      await readLaterBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await readLaterBtn.click()
      dialog = page.locator('[role="dialog"]:has([data-reminder-manage-all="true"])').first()
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      await waitForDialogStatus(page, dialog, { pattern: /^预计提醒：/, tone: 'neutral' })
      // Bind reminder to bookmark B elsewhere before stale dialog cancels.
      const beforeBindState = await readRemindersState(page)
      await writeRemindersState(page, {
        ...beforeBindState,
        items: beforeBindState.items.map((item) =>
          item.id === 'rem-unbound-race' ? { ...item, bookmarkId: sharedBBookmarkId } : item
        )
      })
      await dialog.locator('[data-reminder-cancel-action="true"]').click()
      await waitForDialogStatus(page, dialog, { text: '取消回看提醒失败，请稍后重试。', tone: 'error' })
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'hidden', timeout: 5_000 })
      const afterUnboundRace = await readRemindersState(page)
      assert.equal(afterUnboundRace.items.length, 1)
      assert.equal(afterUnboundRace.items[0].id, 'rem-unbound-race')
      assert.equal(afterUnboundRace.items[0].bookmarkId, sharedBBookmarkId)
      await dialog.locator('[data-reminder-close-action="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
      await page.keyboard.press('Escape')
      await page.locator('#newtab-inbox-popover').waitFor({ state: 'hidden', timeout: 5_000 })

      // C. Early user input during delayed storage read still exposes cancel button & keeps edits
      await writeRemindersState(page, {
        version: 1,
        updatedAt: Date.now(),
        items: [
          makePendingReminder({
            id: 'rem-delayed-1',
            bookmarkId: mainBookmarkId,
            title: '主验证书签',
            url: mainUrl,
            note: '旧备注',
            remindOffsetMs: 3 * 60 * 60 * 1000
          }),
          makePendingReminder({
            id: 'rem-long-1',
            bookmarkId: longBookmarkId,
            title: SUPER_LONG_TITLE,
            url: longUrl,
            note: '长标题验证'
          }),
          makePendingReminder({
            id: 'rem-other-keep',
            bookmarkId: otherBookmarkId,
            title: '另一个待回看书签',
            url: otherUrl,
            note: '待集中列表删除验证',
            remindOffsetMs: -10 * 60_000
          })
        ]
      })
      await page.evaluate((key) => {
        const originalGet = chrome.storage.local.get.bind(chrome.storage.local)
        const pendingReleases = []
        let gateArmed = true
        window.__releaseReminderRead = () => {
          gateArmed = false
          while (pendingReleases.length > 0) pendingReleases.shift()?.()
        }
        window.__restoreStorageGet = () => {
          window.__releaseReminderRead?.()
          chrome.storage.local.get = originalGet
        }
        chrome.storage.local.get = (keys, callback) => {
          const isReminderRead = gateArmed && (keys === key || (Array.isArray(keys) && keys.includes(key)))
          if (!isReminderRead) return originalGet(keys, callback)
          if (typeof callback === 'function') {
            pendingReleases.push(() => originalGet(keys, callback))
            return
          }
          return new Promise((resolve, reject) => {
            pendingReleases.push(() => Promise.resolve(originalGet(keys)).then(resolve, reject))
          })
        }
      }, REMINDERS_KEY)

      dialog = await openBookmarkReminderDialogFromNewtab(page, mainBookmarkId)
      const presetBtn = dialog.locator('[aria-label="快捷提醒时间"] button[aria-pressed]').filter({ hasText: '本周末' }).first()
      await presetBtn.waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await presetBtn.getAttribute('aria-pressed'), 'false')
      await presetBtn.click()
      assert.equal(await presetBtn.getAttribute('aria-pressed'), 'true')
      const noteInput = dialog.locator('#bookmark-reminder-note-input')
      await noteInput.fill('抢先输入的备注')
      assert.equal(await dialog.locator('[data-reminder-cancel-action="true"]').getAttribute('aria-hidden'), 'true')
      await page.evaluate(() => window.__releaseReminderRead?.())
      await dialog.locator('[data-reminder-cancel-action="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await presetBtn.getAttribute('aria-pressed'), 'true')
      assert.equal(await noteInput.inputValue(), '抢先输入的备注')
      assert.equal((await dialog.locator('button[type="submit"]').innerText()).trim(), '更新提醒')
      await page.evaluate(() => window.__restoreStorageGet?.())

      // D. Manage all -> InboxRemindersList + independent 1h wall-clock snooze check + 160-char HH:mm geometry
      await dialog.locator('[data-reminder-manage-all="true"]').click()
      await dialog.waitFor({ state: 'hidden', timeout: 5_000 })
      const popover = page.locator('#newtab-inbox-popover')
      await popover.waitFor({ state: 'visible', timeout: 10_000 })
      assert.equal(await page.locator('#newtab-inbox-tab-reminders').getAttribute('aria-selected'), 'true')
      assert.equal(await popover.locator('[data-reminder-lifecycle-note="true"]').count(), 0)
      assert.equal((await popover.textContent())?.includes(PREMATURE_LIFECYCLE_FRAGMENT), false)

      const longRow = popover.locator('li[data-reminder-key="rem-long-1"]')
      await longRow.waitFor({ state: 'visible', timeout: 10_000 })
      for (const id of ['rem-delayed-1', 'rem-other-keep']) {
        await popover.locator(`li[data-reminder-key="${id}"]`).waitFor({ state: 'visible', timeout: 10_000 })
      }
      await longRow.hover()
      const snoozeBtn = longRow.getByRole('button', { name: `将「${SUPER_LONG_TITLE}」推迟 1 小时` })
      await snoozeBtn.waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal((await snoozeBtn.textContent())?.trim(), '推迟 1 小时')

      const beforeSnoozeMs = Date.now()
      await snoozeBtn.click()
      const toastPill = popover.locator('.newtab-widget-toast-pill').first()
      await toastPill.waitFor({ state: 'visible', timeout: 5_000 })
      const afterSnoozeMs = Date.now()

      const snoozedItem = (await readRemindersState(page)).items.find((item) => item.id === 'rem-long-1')
      assert.ok(snoozedItem)
      assert.ok(
        snoozedItem.remindAt >= beforeSnoozeMs + 59 * 60_000 &&
          snoozedItem.remindAt <= afterSnoozeMs + 61 * 60_000,
        `1h snooze remindAt outside independent wall-clock window: delta=${snoozedItem.remindAt - beforeSnoozeMs}ms`
      )
      const expectedClock = formatExpectedClock(snoozedItem.remindAt)
      const toastGeometry = await page.evaluate(
        ({ expected }) => {
          const popoverEl = document.getElementById('newtab-inbox-popover')
          const pillEl = popoverEl?.querySelector('.newtab-widget-toast-pill')
          const spanEl = pillEl?.querySelector('span')
          if (!popoverEl || !pillEl || !spanEl) return null
          const text = spanEl.textContent || ''
          const idx = text.indexOf(expected)
          let clockRect = null
          if (idx >= 0 && spanEl.firstChild && spanEl.firstChild.nodeType === Node.TEXT_NODE) {
            const range = document.createRange()
            range.setStart(spanEl.firstChild, idx)
            range.setEnd(spanEl.firstChild, idx + expected.length)
            const r = range.getBoundingClientRect()
            clockRect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
          }
          const pr = pillEl.getBoundingClientRect()
          const popR = popoverEl.getBoundingClientRect()
          return {
            text,
            scrollWidth: spanEl.scrollWidth,
            clientWidth: spanEl.clientWidth,
            scrollHeight: spanEl.scrollHeight,
            clientHeight: spanEl.clientHeight,
            clockRect,
            pillRect: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom },
            popoverRect: { left: popR.left, right: popR.right, top: popR.top, bottom: popR.bottom },
            viewport: { width: window.innerWidth, height: window.innerHeight }
          }
        },
        { expected: expectedClock }
      )
      assert.ok(toastGeometry)
      assert.ok(toastGeometry.popoverRect.right - toastGeometry.popoverRect.left <= 431)
      assert.match(toastGeometry.text, new RegExp(`已推迟 1 小时，将于 (?:今天|明天) ${expectedClock} 再次提醒。`))
      assert.ok(toastGeometry.scrollWidth <= toastGeometry.clientWidth + 1)
      assert.ok(toastGeometry.scrollHeight <= toastGeometry.clientHeight + 1)
      assert.ok(toastGeometry.clockRect && toastGeometry.clockRect.width > 0 && toastGeometry.clockRect.height > 0)
      assert.ok(toastGeometry.clockRect.left >= toastGeometry.pillRect.left - 1)
      assert.ok(toastGeometry.clockRect.right <= toastGeometry.pillRect.right + 1)
      assert.ok(toastGeometry.clockRect.top >= toastGeometry.pillRect.top - 1)
      assert.ok(toastGeometry.clockRect.bottom <= toastGeometry.pillRect.bottom + 1)
      assert.ok(toastGeometry.clockRect.right <= toastGeometry.popoverRect.right + 1)
      assert.ok(toastGeometry.clockRect.right <= toastGeometry.viewport.width)
      assert.ok(toastGeometry.clockRect.bottom <= toastGeometry.viewport.height)

      // E. Real popup.html entry: rejection keeps dialog open with live error; success opens #reminders & deletes in list
      const popupPage = await context.newPage()
      await popupPage.goto(`${extensionBaseUrl}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
      const popupSearch = popupPage.locator('#search-input')
      await popupSearch.waitFor({ state: 'visible', timeout: 15_000 })
      await popupSearch.fill('主验证书签')
      const popupBookmarkItem = popupPage.locator(`[data-bookmark-id="${mainBookmarkId}"]`).first()
      await popupBookmarkItem.waitFor({ state: 'visible', timeout: 10_000 })
      await popupBookmarkItem.click({ button: 'right' })
      const popupScheduleItem = popupPage.locator('[data-bookmark-context-action="schedule-reminder"]').first()
      await popupScheduleItem.waitFor({ state: 'visible', timeout: 10_000 })
      await popupScheduleItem.click()

      const popupDialog = popupPage.locator('[role="dialog"]:has([data-reminder-manage-all="true"])').first()
      await popupDialog.waitFor({ state: 'visible', timeout: 10_000 })
      await waitForDialogStatus(popupPage, popupDialog, { pattern: /^预计提醒：/, tone: 'neutral' })

      await popupPage.evaluate(() => {
        // Only the planned message is kept back; every other error still reaches the session audit.
        const originalError = console.error
        window.__manageAllErrors = []
        console.error = (...args) => {
          if (String(args[0]).includes('打开集中回看提醒管理列表失败')) window.__manageAllErrors.push(String(args[0]))
          else originalError.apply(console, args)
        }
        const originalCreate = chrome.tabs.create.bind(chrome.tabs)
        window.__restoreTabsCreate = () => {
          chrome.tabs.create = originalCreate
          console.error = originalError
        }
        chrome.tabs.create = () => Promise.reject(new Error('tabs-create-blocked'))
      })
      await popupDialog.locator('[data-reminder-manage-all="true"]').click()
      await waitForDialogStatus(popupPage, popupDialog, { text: MANAGE_ALL_OPEN_FAILED, tone: 'error' })
      assert.equal(await popupDialog.isVisible(), true)
      assert.equal(
        await popupPage.evaluate(() => window.__manageAllErrors.length),
        1,
        'Expected console.error log on chrome.tabs.create rejection'
      )

      // Restore chrome.tabs.create -> popup opens newtab #reminders -> reminders tab selected -> delete in centralized list
      await popupPage.evaluate(() => window.__restoreTabsCreate?.())
      const nextPagePromise = context.waitForEvent('page', { timeout: 10_000 })
      await popupDialog.locator('[data-reminder-manage-all="true"]').click()
      await popupDialog.waitFor({ state: 'hidden', timeout: 5_000 })
      const openedTab = await nextPagePromise
      await openedTab.waitForLoadState('domcontentloaded')
      assert.ok(openedTab.url().includes('/src/newtab/newtab.html'))
      const openedPopover = openedTab.locator('#newtab-inbox-popover')
      await openedPopover.waitFor({ state: 'visible', timeout: 10_000 })
      assert.equal(await openedTab.locator('#newtab-inbox-tab-reminders').getAttribute('aria-selected'), 'true')

      const deleteTargetRow = openedPopover.locator('li[data-reminder-key="rem-other-keep"]')
      await deleteTargetRow.waitFor({ state: 'visible', timeout: 10_000 })
      await deleteTargetRow.hover()
      await deleteTargetRow.getByRole('button', { name: '删除提醒「另一个待回看书签」' }).click()
      const openedToast = openedPopover.locator('.newtab-widget-toast-pill').first()
      await openedToast.waitFor({ state: 'visible', timeout: 5_000 })
      await waitForLocatorText(openedTab, openedToast, '已取消「另一个待回看书签」的回看提醒。')
      await deleteTargetRow.waitFor({ state: 'detached', timeout: 5_000 })
      assert.equal(
        (await readRemindersState(openedTab)).items.some((item) => item.id === 'rem-other-keep'),
        false,
        'Deleting rem-other-keep from centralized list must remove it from storage'
      )

      await openedTab.close()
      await popupPage.close()
      await page.close()
    }
  )

  assert.notEqual(runDir, '')
  assert.equal(existsSync(runDir), false, 'E2E isolated run directory must be cleaned up')
})
