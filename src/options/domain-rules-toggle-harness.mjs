import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  createIsolatedRunId,
  launchIsolatedExtensionContext
} from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalFixtureServer,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'

const LOCAL_ONLY_HOST_RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
const EXPECTED_TARGET_CLOSED_RE =
  /Target page, context or browser has been closed|Target closed|Browser has been closed|Connection closed|Session closed/i

export const T12A_SCOPE_GROUP_ARIA = '整理范围'
export const T12A_SCOPE_ALL_ARIA = '整理范围：全部书签，按已启用规则扫描书签库中的全部书签'
export const T12A_SCOPE_INBOX_ARIA = '整理范围：待整理，仅扫描待整理清单中的书签'

export function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

function isExpectedTargetClosedError(error) {
  return EXPECTED_TARGET_CLOSED_RE.test(formatError(error))
}

async function auditNetLog({ netLogPath, browserEngine, expectedLocalUrl, recordOutbound, recordError }) {
  if (!netLogPath) {
    recordError('NetLog auditing enabled without netLogPath')
    return
  }
  if (!existsSync(netLogPath)) {
    recordError(`Chromium NetLog missing after browser close: ${netLogPath}`)
    return
  }
  let netlog
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    recordError(`Failed to parse NetLog (${netLogPath}): ${formatError(error)}`)
    return
  }
  let forbidden = []
  try {
    forbidden = parseNetLogOutboundRequests(netlog, {
      allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite',
      expectedLocalUrl
    })
  } catch (error) {
    recordError(`Invalid NetLog (${netLogPath}): ${formatError(error)}`)
    return
  }
  for (const url of forbidden) recordOutbound(url)
}

export async function withIsolatedOptionsSession(fn, deps = {}) {
  const rootDir = process.cwd()
  const distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist')
  const startProxy = deps.startProxy ?? startLocalOutboundBlockingProxy
  const startProbe = deps.startProbe ?? startLocalFixtureServer
  const launchContext = deps.launchContext ?? launchIsolatedExtensionContext
  const runId = createIsolatedRunId('t12a')
  const outboundRequests = []
  const runtimeErrors = []
  const cleanupErrorObjects = []

  const recordOutbound = (target) => {
    if (target && !outboundRequests.includes(target)) outboundRequests.push(target)
  }
  const recordError = (detail) => {
    if (detail && !runtimeErrors.includes(detail)) runtimeErrors.push(detail)
  }

  const swMonitor = deps.swMonitor ?? createServiceWorkerErrorMonitor(runtimeErrors)
  const attachedPages = new WeakSet()
  const pendingRouteTasks = new Set()
  let outboundProxy = null
  let localProbe = null
  let session = null
  let closing = false

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => {
      recordError(`pageerror (${page.url()}): ${error.message}`)
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        recordError(`console.error (${page.url()}): ${message.text()}`)
      }
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) recordOutbound(wsUrl)
    })
  }

  let primaryError = null
  try {
    outboundProxy = await startProxy({
      onBlocked: recordOutbound,
      onError: recordError
    })
    localProbe = await startProbe({ title: 'T12a NetLog Probe' })
    session = await launchContext({
      rootDir,
      distDir,
      runId,
      headless: true,
      proxyServer: outboundProxy.url,
      hostResolverRules: LOCAL_ONLY_HOST_RESOLVER_RULES,
      enableNetLog: true,
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        await auditNetLog({
          netLogPath,
          browserEngine: browser.engine,
          expectedLocalUrl: localProbe.url,
          recordOutbound,
          recordError
        })
      },
      onContextCreated: async (context) => {
        context.setDefaultTimeout(15_000)
        for (const page of context.pages()) attachPageListeners(page)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })

        await context.route('**/*', (route) => {
          const task = (async () => {
            const url = route.request().url()
            if (!isAllowedRealRunUrl(url)) {
              recordOutbound(url)
              try {
                await route.abort('blockedbyclient')
              } catch (error) {
                if (!closing || !isExpectedTargetClosedError(error)) {
                  recordError(`route.abort failed for ${url}: ${formatError(error)}`)
                }
              }
              return
            }
            try {
              await route.continue()
            } catch (error) {
              if (!closing || !isExpectedTargetClosedError(error)) {
                recordError(`route.continue failed for ${url}: ${formatError(error)}`)
              }
            }
          })()
          pendingRouteTasks.add(task)
          task.finally(() => pendingRouteTasks.delete(task))
          return task
        })

        context.on('request', (request) => {
          const url = request.url()
          if (!isAllowedRealRunUrl(url)) recordOutbound(url)
        })
      }
    })

    swMonitor.attachWorker(session.serviceWorker)
    await swMonitor.waitForPendingInstalls()

    const probePage = await session.context.newPage()
    try {
      await probePage.goto(localProbe.url, { waitUntil: 'domcontentloaded' })
      assert.equal(localProbe.wasPageServed(), true, 'controlled local NetLog probe must be served')
    } finally {
      try {
        await probePage.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`probe page close: ${formatError(error)}`, { cause: error }))
      }
    }

    await fn(session)
    try {
      await swMonitor.collect(session.context)
    } catch (error) {
      cleanupErrorObjects.push(new Error(`sw collect: ${formatError(error)}`, { cause: error }))
    }
  } catch (error) {
    primaryError = error
    if (session) {
      try {
        await swMonitor.collect(session.context)
      } catch (collectError) {
        cleanupErrorObjects.push(new Error(`sw collect: ${formatError(collectError)}`, { cause: collectError }))
      }
    }
  } finally {
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`browser cleanup: ${formatError(error)}`, { cause: error }))
      }
    }
    if (localProbe) {
      try {
        await localProbe.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`local probe cleanup: ${formatError(error)}`, { cause: error }))
      }
    }
    if (outboundProxy) {
      try {
        await outboundProxy.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`outbound proxy cleanup: ${formatError(error)}`, { cause: error }))
      }
    }
    try {
      await swMonitor.waitForPendingInstalls()
    } catch (error) {
      cleanupErrorObjects.push(new Error(`sw install drain: ${formatError(error)}`, { cause: error }))
    }
    const settledRoutes = await Promise.allSettled([...pendingRouteTasks])
    for (const outcome of settledRoutes) {
      if (outcome.status === 'rejected') {
        cleanupErrorObjects.push(new Error(`route drain: ${formatError(outcome.reason)}`, { cause: outcome.reason }))
      }
    }
  }

  const failures = []
  const errorObjects = []
  if (outboundRequests.length > 0) {
    const msg = `Unexpected outbound request(s) (${outboundRequests.length}): ${outboundRequests.join(', ')}`
    failures.push(msg)
    errorObjects.push(new Error(msg))
  }
  if (runtimeErrors.length > 0) {
    const msg = `Unexpected runtime/console/SW error(s) (${runtimeErrors.length}):\n${runtimeErrors.join('\n')}`
    failures.push(msg)
    errorObjects.push(new Error(msg))
  }
  if (primaryError) {
    failures.push(formatError(primaryError))
    errorObjects.push(primaryError instanceof Error ? primaryError : new Error(String(primaryError)))
  }
  if (cleanupErrorObjects.length > 0) {
    failures.push(`Cleanup failed: ${cleanupErrorObjects.map(formatError).join('; ')}`)
    errorObjects.push(...cleanupErrorObjects)
  }
  if (errorObjects.length > 1) {
    throw new AggregateError(errorObjects, failures.join('\n'))
  }
  if (errorObjects.length === 1) {
    throw errorObjects[0]
  }
}

export async function measureScopeToggleAlignment(page) {
  return page.evaluate((groupAria) => {
    const group = document.querySelector(`[aria-label="${groupAria}"]`)
    if (!group) throw new Error(`Toggle group "${groupAria}" not found`)
    const groupRect = group.getBoundingClientRect()
    const groupStyle = getComputedStyle(group)
    const borderTop = parseFloat(groupStyle.borderTopWidth) || 0
    const borderBottom = parseFloat(groupStyle.borderBottomWidth) || 0
    const padTop = parseFloat(groupStyle.paddingTop) || 0
    const padBottom = parseFloat(groupStyle.paddingBottom) || 0
    const innerTop = groupRect.top + borderTop + padTop
    const innerBottom = groupRect.bottom - borderBottom - padBottom
    const innerCenterY = (innerTop + innerBottom) / 2
    const groupCenterY = (groupRect.top + groupRect.bottom) / 2
    const pillStyle = getComputedStyle(group, '::before')
    const rootZoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const pillHeight = (parseFloat(pillStyle.height) || 0) * rootZoom

    const buttons = Array.from(group.querySelectorAll('button'))
    return {
      groupRect: {
        top: groupRect.top,
        bottom: groupRect.bottom,
        height: groupRect.height,
        centerY: groupCenterY,
        innerHeight: innerBottom - innerTop,
        innerCenterY,
        pillHeight
      },
      items: buttons.map((button) => {
        const btnRect = button.getBoundingClientRect()
        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
        let textNode = walker.nextNode()
        while (textNode && !textNode.nodeValue?.trim()) {
          textNode = walker.nextNode()
        }
        if (!textNode) throw new Error(`Button "${button.textContent}" has no text node`)
        const range = document.createRange()
        range.selectNodeContents(textNode)
        const textRect = range.getBoundingClientRect()
        const textCenterY = (textRect.top + textRect.bottom) / 2
        const btnCenterY = (btnRect.top + btnRect.bottom) / 2
        const style = getComputedStyle(button)
        return {
          text: (button.textContent || '').trim(),
          ariaLabel: button.getAttribute('aria-label') || '',
          pressed: button.getAttribute('aria-pressed') === 'true',
          btnHeight: btnRect.height,
          btnTop: btnRect.top,
          btnBottom: btnRect.bottom,
          btnCenterY,
          textTop: textRect.top,
          textBottom: textRect.bottom,
          textHeight: textRect.height,
          textCenterY,
          deltaTextVsBtn: textCenterY - btnCenterY,
          deltaTextVsGroup: textCenterY - groupCenterY,
          deltaBtnVsInner: btnCenterY - innerCenterY,
          overflowsGroup: btnRect.bottom > groupRect.bottom + 0.5 || btnRect.top < groupRect.top - 0.5,
          display: style.display,
          paddingTop: style.paddingTop,
          paddingBottom: style.paddingBottom,
          lineHeight: style.lineHeight,
          fontSize: style.fontSize
        }
      })
    }
  }, T12A_SCOPE_GROUP_ARIA)
}

export function assertAligned(measurement, label) {
  assert.equal(measurement.items.length, 2, `${label}: expected 2 scope buttons`)
  if (measurement.groupRect.pillHeight > 0) {
    for (const item of measurement.items) {
      assert.ok(
        Math.abs(item.btnHeight - measurement.groupRect.pillHeight) <= 1,
        `${label} [${item.text}]: button height (${item.btnHeight.toFixed(2)}px) diverges from sliding indicator pill (${measurement.groupRect.pillHeight.toFixed(2)}px)`
      )
    }
  }
  for (const item of measurement.items) {
    assert.equal(
      item.overflowsGroup,
      false,
      `${label} [${item.text}, pressed=${item.pressed}]: button (${item.btnTop.toFixed(2)}..${item.btnBottom.toFixed(2)}) overflows group (${measurement.groupRect.top.toFixed(2)}..${measurement.groupRect.bottom.toFixed(2)})`
    )
    assert.ok(
      Math.abs(item.deltaTextVsBtn) <= 1,
      `${label} [${item.text}, pressed=${item.pressed}]: text-vs-button vertical delta ${item.deltaTextVsBtn.toFixed(2)}px exceeds 1px`
    )
    assert.ok(
      Math.abs(item.deltaTextVsGroup) <= 1,
      `${label} [${item.text}, pressed=${item.pressed}]: text-vs-group vertical delta ${item.deltaTextVsGroup.toFixed(2)}px exceeds 1px`
    )
    assert.ok(
      Math.abs(item.deltaBtnVsInner) <= 1,
      `${label} [${item.text}, pressed=${item.pressed}]: button-vs-inner-track vertical delta ${item.deltaBtnVsInner.toFixed(2)}px exceeds 1px`
    )
  }
}

export async function seedRulesAndBookmarks(page, rules, batchSize = 0) {
  return page.evaluate(async ({ seedRules, batchSize }) => {
    const token = 't12a-seed-' + Date.now()
    const beginRes = await chrome.runtime.sendMessage({
      type: 'curator:suppress-auto-bookmark-mutations',
      action: 'begin',
      token,
      ttlMs: 15000
    })
    if (!beginRes?.ok) {
      throw new Error('Failed to begin auto-mutation suppression: ' + JSON.stringify(beginRes))
    }
    try {
      const tree = await chrome.bookmarks.getTree()
      for (const root of tree[0]?.children || []) {
        for (const child of root.children || []) {
          if (child.children) await chrome.bookmarks.removeTree(child.id)
          else await chrome.bookmarks.remove(child.id)
        }
      }
      const inboxBm = await chrome.bookmarks.create({
        parentId: '1',
        title: 'Inbox GitHub Repo',
        url: 'https://github.com/curator-t12a/inbox-repo'
      })
      const regularBm = await chrome.bookmarks.create({
        parentId: '1',
        title: 'Regular GitHub Repo',
        url: 'https://github.com/curator-t12a/regular-repo'
      })
      const batch = []
      for (let index = 1; index <= batchSize; index += 1) {
        batch.push(await chrome.bookmarks.create({
          parentId: '1',
          title: `Batch Repo ${index}`,
          url: `https://github.com/curator-t12a/batch-${index}`
        }))
      }
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkTagIndex: { version: 1, updatedAt: now, records: {} },
        curatorBookmarkRoutingRules: seedRules.map((r) => ({ ...r, createdAt: now })),
        curatorBookmarkInboxState: {
          items: (batchSize ? batch : [inboxBm]).map(({ id, title, url }, index) => ({
            bookmarkId: id,
            captureId: `cap-t12a-${index + 1}`,
            url,
            title,
            status: 'needs-review',
            createdAt: now,
            updatedAt: now
          }))
        }
      })
      return { inboxId: inboxBm.id, regularId: regularBm.id, batchIds: batch.map((bookmark) => bookmark.id) }
    } finally {
      await chrome.runtime.sendMessage({
        type: 'curator:suppress-auto-bookmark-mutations',
        action: 'end',
        token
      })
    }
  }, { seedRules: rules, batchSize })
}

export async function readStoredManualTags(page, bookmarkId) {
  return page.evaluate(async (id) => {
    const tags = new Set()
    const stored = await chrome.storage.local.get(['curatorBookmarkTagIndex'])
    for (const t of stored.curatorBookmarkTagIndex?.records?.[id]?.manualTags || []) tags.add(t)
    const idbTags = await new Promise((resolve, reject) => {
      const req = indexedDB.open('curatorData')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('bookmarkTags')) { db.close(); resolve([]); return }
        const tx = db.transaction('bookmarkTags', 'readonly')
        const getReq = tx.objectStore('bookmarkTags').get(id)
        getReq.onerror = () => { db.close(); reject(getReq.error) }
        getReq.onsuccess = () => { db.close(); resolve(getReq.result?.manualTags || []) }
      }
    })
    for (const t of idbTags) tags.add(t)
    return Array.from(tags)
  }, bookmarkId)
}

export const DEFAULT_RULE = {
  id: 'rule-t12a-github',
  enabled: true,
  name: 'GitHub 仓库',
  field: 'domain',
  operator: 'contains',
  pattern: 'github.com',
  targetFolderPath: '代码仓库',
  addTags: ['开发']
}

export const TAG_ONLY_RULE = { ...DEFAULT_RULE, id: 'rule-t12a-tagonly', targetFolderPath: '', addTags: ['仅打标'] }
export const runText = (page) => page.locator('section[aria-labelledby="rules-run-title"]').innerText()

export async function waitForRunText(page, text) {
  await page.waitForFunction((expected) => (document.querySelector('section[aria-labelledby="rules-run-title"]')?.textContent || '').includes(expected), text)
}

export async function waitForPreviewIdle(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('section[aria-labelledby="rules-run-title"] button')]
    .some((button) => !button.disabled && button.getAttribute('aria-busy') !== 'true' && button.textContent.includes('预览匹配')))
  await page.getByRole('button', { name: '预览匹配' }).waitFor({ state: 'visible' })
}

/** Resolves only after every earlier listener, the app's included, has seen the change. */
function installStorageSetter() {
  window.__t12aSet = async (payload) => {
    const seen = new Promise((resolve) => {
      chrome.storage.onChanged.addListener(function onChanged(changes) {
        if (!Object.keys(payload).some((key) => key in changes)) return
        chrome.storage.onChanged.removeListener(onChanged)
        resolve()
      })
    })
    await chrome.storage.local.set(payload)
    await seen
  }
}

export async function reloadRules(page) {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#rules-run-title').waitFor({ state: 'visible' })
}

/** Seeds before the final load, so no late library event can cancel the first preview. */
export async function openRules({ context, extensionId }, rules = [DEFAULT_RULE], { folderTitles = [], batchSize = 0 } = {}) {
  const page = await context.newPage()
  await page.addInitScript(installStorageSetter)
  const url = `chrome-extension://${extensionId}/src/options/options.html#rules`
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const ids = await seedRulesAndBookmarks(page, rules, batchSize)
  const folderIds = await page.evaluate(async (titles) => {
    const created = []
    for (const title of titles) created.push((await chrome.bookmarks.create({ parentId: '1', title })).id)
    return created
  }, folderTitles)
  await reloadRules(page)
  return {
    page,
    ...ids,
    folderIds,
    previewBtn: page.getByRole('button', { name: '预览匹配' }),
    executeBtn: page.getByRole('button', { name: '执行归类' })
  }
}

export async function previewInbox(page, previewBtn, hits = 1) {
  const inboxBtn = page.locator(`[aria-label="${T12A_SCOPE_GROUP_ARIA}"] button`).nth(1)
  await inboxBtn.click()
  await page.locator('#rules-scope-desc .curator-status-message-content', { hasText: `当前范围：仅待整理书签（共 ${hits} 条）` }).waitFor({ state: 'visible' })
  await previewBtn.click()
  await waitForRunText(page, `预览完成：命中 ${hits} 条书签`)
}

export function setInboxItems(page, bookmarkIds) {
  return page.evaluate(async (ids) => {
    const now = Date.now()
    const items = await Promise.all(ids.map(async (bookmarkId, index) => {
      const [{ title, url }] = await chrome.bookmarks.get(bookmarkId)
      return { bookmarkId, captureId: `cap-${now}-${index}`, url, title, status: 'needs-review', createdAt: now, updatedAt: now }
    }))
    await window.__t12aSet({ curatorBookmarkInboxState: { items } })
  }, bookmarkIds)
}

/**
 * Occupies the lock the app needs next, the moment it asks for it at the named boundary:
 * `writing`: its first real write, once the restore point is marked as writing;
 * `tag filter` / `tag commit`: the early check and the commit of tags, once `movedId` sits in the target folder;
 * `second batch` / `second batch write`: the gate and the first write of the next batch, once every bookmark of the first 50 has its tag stored.
 */
export function armBoundary(page, when = 'writing', { movedId = '', tag = '' } = {}) {
  return page.evaluate(({ when, movedId, tag }) => {
    const STORAGE = 'curator:local-storage-transaction'
    const GOVERNANCE = 'curator:tag-governance-transaction'
    const request = navigator.locks.request.bind(navigator.locks)
    const isMoved = async () => {
      const [{ parentId }] = await chrome.bookmarks.get(movedId)
      return (await chrome.bookmarks.get(parentId))[0].title === '代码仓库'
    }
    const countTagged = () => new Promise((resolve, reject) => {
      const open = indexedDB.open('curatorData')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const all = open.result.transaction('bookmarkTags', 'readonly').objectStore('bookmarkTags').getAll()
        all.onerror = () => reject(all.error)
        all.onsuccess = () => {
          open.result.close()
          resolve(all.result.filter((record) => record.manualTags?.includes(tag)).length)
        }
      }
    })
    const [lockName, isReached] = {
      writing: [STORAGE, async () => {
        const { curatorBookmarkAutoBackupIndex: entries = [] } = await chrome.storage.local.get('curatorBookmarkAutoBackupIndex')
        return entries.some((entry) => entry.stagePhase === 'writing')
      }],
      'tag filter': [GOVERNANCE, isMoved],
      'tag commit': [STORAGE, async () => (await navigator.locks.query()).held.some((lock) => lock.name === GOVERNANCE) && isMoved()],
      'second batch': [GOVERNANCE, async () => await countTagged() === 50],
      'second batch write': [STORAGE, async () => await countTagged() === 50]
    }[when]
    let armed = true
    window.__t12aBoundary = new Promise((reached, failed) => {
      navigator.locks.request = async (name, ...rest) => {
        const hit = armed && name === lockName && await isReached().catch((error) => { failed(error); throw error })
        if (!hit) return request(name, ...rest)
        armed = false
        await new Promise((held) => {
          request(name, () => new Promise((release) => {
            window.__t12aReleaseLock = release
            held()
          }))
        })
        const write = request(name, ...rest)
        reached(lockName)
        return write
      }
    })
  }, { when, movedId, tag })
}

/** Resolves once the app is provably waiting in the lock queue behind the test's holder. */
export async function reachBoundary(page) {
  const queue = await page.evaluate(async () => {
    const lockName = await window.__t12aBoundary
    const { held, pending } = await navigator.locks.query()
    return { held: held.filter((lock) => lock.name === lockName).length, pending: pending.filter((lock) => lock.name === lockName).length }
  })
  assert.equal(queue.held, 1)
  assert.ok(queue.pending >= 1, 'the app must be queued behind the held lock')
}

/**
 * Replaces the pending list inside the first `tree` / `tag index` read that follows a real click on 执行归类.
 * Background reads before that click, such as the sidebar's refresh after a list change, must never trigger it.
 */
export async function armExecutionSwap(page, at, items) {
  const beforeClick = await page.evaluate(async ({ at, items }) => {
    const [target, method] = at === 'tree' ? [chrome.bookmarks, 'getTree'] : [chrome.storage.local, 'get']
    const original = target[method]
    const read = original.bind(target)
    const readList = async () => JSON.stringify((await chrome.storage.local.get('curatorBookmarkInboxState')).curatorBookmarkInboxState)
    const swap = { clicked: false, fired: [] }
    const onClick = (event) => {
      if (event.isTrusted && event.target.closest('button')?.textContent.includes('执行归类')) swap.clicked = true
    }
    document.addEventListener('click', onClick, true)
    target[method] = (...args) => {
      const isMatch = at === 'tree' || [args[0]].flat().includes('curatorBookmarkTagIndex')
      if (!isMatch || !swap.clicked || swap.fired.length > 0) return read(...args)
      swap.fired.push(document.querySelector('section[aria-labelledby="rules-run-title"]').textContent.includes('正在执行…'))
      const done = typeof args.at(-1) === 'function' ? args.pop() : null
      const write = () => chrome.storage.local.set({ curatorBookmarkInboxState: { items } })
      const result = at === 'tree'
        ? read(...args).then((tree) => write().then(() => tree))
        : write().then(() => read(...args))
      return done ? result.then((value) => { done(value); return value }) : result
    }
    window.__t12aFinishSwap = () => {
      target[method] = original
      document.removeEventListener('click', onClick, true)
      return swap
    }
    const before = await readList()
    await target[method](...(at === 'tree' ? [] : [['curatorBookmarkTagIndex']]))
    return { before, after: await readList(), fired: swap.fired.length }
  }, { at, items })
  assert.equal(beforeClick.fired, 0, 'a background read must not trigger the swap')
  assert.equal(beforeClick.after, beforeClick.before, 'a background read must leave the pending list alone')
}

/** Restores the reader and proves the swap happened exactly once, while the clicked run was executing. */
export async function finishExecutionSwap(page) {
  assert.deepEqual(await page.evaluate(() => window.__t12aFinishSwap()), { clicked: true, fired: [true] })
}

/** Leaves `bookmarkId` in scope only through its folder, with an empty list, and reloads. */
export async function putInInboxFolder(page, bookmarkId, folderId) {
  await page.evaluate(async ({ id, parentId }) => {
    await chrome.bookmarks.move(id, { parentId })
    await chrome.storage.local.set({ curatorBookmarkInboxState: { folderId: parentId, items: [] } })
  }, { id: bookmarkId, parentId: folderId })
  await reloadRules(page)
}

export function readLibrary(page) {
  return page.evaluate(async () => {
    const byId = {}
    const visit = (node, path) => {
      byId[node.id] = path
      for (const child of node.children || []) visit(child, node.id === '0' ? '' : `${path}/${node.title}`)
    }
    const [root] = await chrome.bookmarks.getTree()
    visit(root, '')
    const titles = []
    const collect = (node) => { titles.push(node.title); (node.children || []).forEach(collect) }
    collect(root)
    return { folderCreated: titles.includes('代码仓库'), byId }
  })
}
