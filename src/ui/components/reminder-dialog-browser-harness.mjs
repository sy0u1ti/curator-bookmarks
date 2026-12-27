import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { formatError, withIsolatedT19Session } from '../../options/t19-browser-harness.mjs'
import { launchIsolatedExtensionContext } from '../../testing/isolated-browser.mjs'
import { withTimeout } from '../../../scripts/verify-real-run-cdp.mjs'
import { startLocalFixtureServer, startLocalOutboundBlockingProxy } from '../../../scripts/verify-real-run.mjs'

export const REMINDERS_KEY = 'curatorBookmarkRemindersState'
const READ_LATER_KEY = 'curatorBookmarkReadLaterQueue'

export function lastTabLeakPrelude(leakUrl) {
  return `chrome.tabs.onRemoved.addListener((tabId) => { if (tabId === globalThis.__lastTabId) { void fetch(${JSON.stringify(leakUrl)}).catch(() => {}); throw new Error('onremoved-failure-t08a') } }); globalThis.__armed = true; globalThis.__onArmed?.()`
}

export function formatExpectedClock(epochMs) {
  const target = new Date(epochMs)
  return `${String(target.getHours()).padStart(2, '0')}:${String(target.getMinutes()).padStart(2, '0')}`
}

/** Evaluates in the extension's service worker, waiting a bounded time for it to start. */
export async function evaluateInServiceWorker(context, pageFunction) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }))
  return worker.evaluate(pageFunction)
}

/** Evaluates in every service worker; Playwright itself sets no deadline for that. */
export async function evaluateInAllServiceWorkers(context, pageFunction, { timeoutMs = 15_000 } = {}) {
  return Promise.all(context.serviceWorkers().map((worker) =>
    withTimeout(worker.evaluate(pageFunction), timeoutMs, `service-worker evaluate (${worker.url()})`)
  ))
}

/** Runs a probe right before the context closes; the real close always runs once and neither failure hides the other. */
export function probeBeforeContextClose(context, probe) {
  const closeContext = context.close.bind(context)
  context.close = async (options) => {
    const errors = []
    for (const step of [probe, () => closeContext(options)]) {
      try {
        await step()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 1) throw new AggregateError(errors, errors.map(formatError).join('\n'))
    if (errors.length === 1) throw errors[0]
  }
}

/** The probe runs once the shared launcher owns the browser, so its failure still closes and audits that browser. */
async function launchWithStartupProbe(options, beforeRoutes) {
  let probeError = null
  try {
    return await launchIsolatedExtensionContext({
      ...options,
      onContextCreated: async (context) => {
        try {
          await beforeRoutes?.(context)
        } catch (error) {
          probeError = error
          throw error
        }
        await options.onContextCreated(context)
      }
    })
  } catch (error) {
    // The launcher folds a cleanup failure into a new error that only keeps the first one as its cause.
    if (probeError === null || error === probeError) throw error
    throw new AggregateError([probeError, error], formatError(error))
  }
}

/** Runs in the shared audited session and adds the local fixture origin and proxy port reminders tests need. */
export async function withReminderSession(fn, { fixtureHtml, beforeRoutes = null, launchOverrides = {} } = {}) {
  let proxy = null
  let probe = null
  await withIsolatedT19Session(
    (session) => fn({ ...session, fixtureUrl: probe.url, fixtureOrigin: new URL(probe.url).origin, proxyPort: proxy.port }),
    {
      startProxy: async (options) => (proxy = await startLocalOutboundBlockingProxy(options)),
      startProbe: async (options) => (probe = await startLocalFixtureServer({ ...options, fixtureHtml })),
      launchContext: (options) =>
        launchWithStartupProbe({ ...options, viewport: { width: 1280, height: 860 }, ...launchOverrides }, beforeRoutes)
    }
  )
}

const OUTBOUND_ERROR_RE = /^Unexpected outbound request\(s\) \((\d+)\): (.*)$/s
const RUNTIME_ERROR_RE = /^Unexpected runtime\/console\/SW error\(s\) \(\d+\):\n(.*)$/s

/**
 * Accepts a session failure only when it consists of exactly the planned leak. A failed assertion, a cleanup
 * failure, another target or an unplanned page error all make it fail.
 */
export function assertOnlyPlannedLeak(error, { outbound, runtime = [] }) {
  assert.ok(error instanceof Error, 'the planned leak must fail the session')
  const messages = (error instanceof AggregateError ? error.errors : [error]).map(formatError)
  const outboundMatch = OUTBOUND_ERROR_RE.exec(messages[0])
  assert.ok(outboundMatch, `expected an outbound failure first, got: ${messages[0]}`)
  assert.deepEqual(outboundMatch[2].split(', ').sort(), [...outbound].sort())
  assert.equal(Number(outboundMatch[1]), outbound.length)
  const rest = messages.slice(1)
  if (runtime.length > 0) {
    const lines = RUNTIME_ERROR_RE.exec(rest.shift() ?? '')?.[1].split('\n') ?? []
    for (const line of lines) assert.ok(runtime.some((pattern) => pattern.test(line)), `unplanned runtime error: ${line}`)
    for (const pattern of runtime) assert.ok(lines.some((line) => pattern.test(line)), `missing runtime error: ${pattern}`)
  }
  assert.deepEqual(rest, [], 'nothing but the planned leak may fail the session')
}

export async function captureError(run) {
  try {
    await run()
  } catch (error) {
    return error
  }
  return null
}

export function sendProxyHttpGet(proxyPort, targetUrl) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: proxyPort, method: 'GET', path: targetUrl, headers: { host: new URL(targetUrl).host } },
      (response) => {
        response.resume()
        response.on('end', () => resolve(response.statusCode))
      }
    )
    request.on('error', reject)
    request.end()
  })
}

export function sendRawProxyConnect(proxyPort, targetAuthority) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: proxyPort })
    let response = ''
    socket.on('connect', () => {
      socket.write(`CONNECT ${targetAuthority} HTTP/1.1\r\nHost: ${targetAuthority}\r\n\r\n`)
    })
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8')
    })
    socket.on('end', () => resolve(response))
    socket.on('close', () => resolve(response))
    socket.on('error', reject)
  })
}

export async function seedNewtabState(page, options) {
  return page.evaluate(
    async ({ remindersKey, readLaterKey, bookmarks, reminders, readLaterItems = [] }) => {
      const folder = await chrome.bookmarks.create({ parentId: '1', title: 'T08a 验证目录' })
      const createdBookmarks = []
      for (const item of bookmarks) {
        const created = await chrome.bookmarks.create({
          parentId: folder.id,
          title: item.title,
          url: item.url
        })
        createdBookmarks.push(created)
      }

      const activeFaviconEntries = {}
      for (const item of [...bookmarks, ...readLaterItems]) {
        const origin = new URL(item.url).origin
        activeFaviconEntries[origin] = {
          dataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          updatedAt: Date.now()
        }
      }

      const now = Date.now()
      const seededReminders = reminders.map((item) => ({
        ...item,
        bookmarkId:
          typeof item.bookmarkIndex === 'number'
            ? createdBookmarks[item.bookmarkIndex].id
            : item.bookmarkId,
        createdAt: now - 60_000,
        updatedAt: now - 60_000
      }))

      await chrome.storage.local.set({
        curatorBookmarkNewTabFolderSettings: {
          selectedFolderIds: [folder.id],
          browseMode: 'expanded'
        },
        curatorBookmarkOnboardingState: { completed: true },
        curatorBookmarkNewTabActiveFavicons: {
          version: 1,
          entries: activeFaviconEntries
        },
        [readLaterKey]: {
          version: 1,
          updatedAt: now,
          items: readLaterItems.map((item, idx) => ({
            id: item.id || `rl-${idx + 1}`,
            url: item.url,
            title: item.title,
            host: new URL(item.url).hostname,
            addedAt: now - 30_000,
            readAt: null
          }))
        },
        [remindersKey]: {
          version: 1,
          updatedAt: now,
          items: seededReminders
        }
      })
      return { folderId: folder.id, createdBookmarks, seededReminders }
    },
    { remindersKey: REMINDERS_KEY, readLaterKey: READ_LATER_KEY, ...options }
  )
}

export async function readRemindersState(page) {
  return page.evaluate(async (key) => {
    const stored = await chrome.storage.local.get(key)
    return stored[key] ?? { version: 1, updatedAt: 0, items: [] }
  }, REMINDERS_KEY)
}

export async function writeRemindersState(page, nextState) {
  await page.evaluate(
    async ({ key, value }) => {
      await chrome.storage.local.set({ [key]: value })
    },
    { key: REMINDERS_KEY, value: nextState }
  )
}

export function makePendingReminder({ id, bookmarkId, title, url, note, remindOffsetMs = 2 * 60 * 60 * 1000 }) {
  const now = Date.now()
  return {
    id,
    ...(bookmarkId ? { bookmarkId } : {}),
    title,
    url,
    note,
    remindAt: now + remindOffsetMs,
    createdAt: now - 10_000,
    updatedAt: now - 10_000,
    status: 'pending'
  }
}

export async function openBookmarkReminderDialogFromNewtab(page, bookmarkId) {
  const tile = page.locator(`.bookmark-tile[data-bookmark-id="${bookmarkId}"]`).first()
  await tile.waitFor({ state: 'visible', timeout: 15_000 })
  await tile.click({ button: 'right' })
  const menuAction = page.locator('[role="menuitem"]').filter({ hasText: '定时回看提醒' }).first()
  await menuAction.waitFor({ state: 'visible', timeout: 10_000 })
  await menuAction.click()
  const dialog = page.locator('[role="dialog"]:has([data-reminder-manage-all="true"])').first()
  await dialog.waitFor({ state: 'visible', timeout: 10_000 })
  return dialog
}

async function readDialogStatusLive(dialog) {
  return dialog.evaluate((dialogEl) => {
    const statusEl = dialogEl.querySelector('[data-reminder-dialog-status="true"]')
    const liveEl = statusEl?.querySelector('.curator-status-message-live')
    if (!statusEl || !liveEl) return null
    const style = window.getComputedStyle(liveEl)
    const rect = liveEl.getBoundingClientRect()
    return {
      text: (liveEl.textContent || '').trim(),
      tone: statusEl.getAttribute('data-tone'),
      role: statusEl.getAttribute('role'),
      visible:
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number.parseFloat(style.opacity || '1') > 0 &&
        rect.width > 0 &&
        rect.height > 0
    }
  })
}

export async function waitForDialogStatus(page, dialog, { text, pattern, tone }) {
  const handle = await dialog.elementHandle()
  await page.waitForFunction(
    ({ el, expectedText, expectedPatternSource, expectedTone }) => {
      const statusEl = el?.querySelector('[data-reminder-dialog-status="true"]')
      const liveEl = statusEl?.querySelector('.curator-status-message-live')
      if (!statusEl || !liveEl) return false
      const liveText = (liveEl.textContent || '').trim()
      if (expectedTone && statusEl.getAttribute('data-tone') !== expectedTone) return false
      if (expectedText !== null && liveText !== expectedText) return false
      if (expectedPatternSource && !new RegExp(expectedPatternSource).test(liveText)) return false
      const style = window.getComputedStyle(liveEl)
      return style.display !== 'none' && style.visibility !== 'hidden'
    },
    {
      el: handle,
      expectedText: text ?? null,
      expectedPatternSource: pattern ? pattern.source : null,
      expectedTone: tone ?? null
    },
    { timeout: 5_000 }
  )
  const snapshot = await readDialogStatusLive(dialog)
  assert.ok(snapshot && snapshot.visible, 'StatusMessage live region must be visible')
  if (tone) {
    assert.equal(snapshot.tone, tone)
    assert.equal(snapshot.role, tone === 'error' ? 'alert' : 'status')
  }
  if (text !== undefined) assert.equal(snapshot.text, text)
  if (pattern) assert.match(snapshot.text, pattern)
  return snapshot
}

export async function waitForLocatorText(page, locator, expectedText) {
  const handle = await locator.elementHandle()
  await page.waitForFunction(
    ({ el, needle }) => Boolean(el?.textContent?.includes(needle)),
    { el: handle, needle: expectedText },
    { timeout: 5_000 }
  )
}
