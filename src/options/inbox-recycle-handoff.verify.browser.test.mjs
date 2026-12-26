import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalFixtureServer,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'
import { withTimeout } from '../../scripts/verify-real-run-cdp.mjs'

const COPY = Object.freeze({
  boundaryNote: '从回收站恢复的书签会直接回到正式书签目录，不会重新加入「待整理」工作项。',
  singleNotice: (title, target) => `已恢复「${title}」至正式书签（${target}），不会重新进入「待整理」清单。`,
  singleFallback: (title, target) => `已恢复「${title}」至正式书签；原文件夹已不存在，已自动放入「${target}」（不会回到「待整理」）。`,
  viewLink: '在全部书签中查看',
  viewFolderLink: '前往书签管理查看',
  batchSuccess: (n) => `已恢复 ${n} 条正式书签至原有目录（不会回到「待整理」）。`,
  batchWithFallback: (n, fb, target) => `已恢复 ${n} 条正式书签，其中 ${fb} 条因原文件夹已删除，已自动放入「${target}」（均不会回到「待整理」）。`,
  batchAllFallback: (n, target) => `已恢复 ${n} 条正式书签；原文件夹均已删除，已全部自动放入「${target}」（不会回到「待整理」）。`,
  batchPartialSkip: (n, skip) => `已恢复 ${n} 条正式书签，另有 ${skip} 条因原书签仍存在已自动跳过，未重复创建。`,
  batchInterrupted: (n, rem) => `批量恢复中断：已提交 ${n} 条正式书签，其余 ${rem} 条仍在回收站中，可稍后重试。`,
  analyzingBtn: '立即移动',
  analyzingSelectAria: (title) => `为正在分析的「${title}」手动选择目标目录`,
  analyzingHint: '正在后台分析，你可直接选目录移动；手动移动后，迟到的分析结果不会覆盖你的选择。',
  analyzingConfirmTitle: (target) => `立即移动到「${target}」？`,
  analyzingConfirmDesc: (target) => `这条书签仍在后台分析中。现在手动移至「${target}」后会立即生效，后台迟到的分析结果不会覆盖你的目录选择。`,
  analyzingConfirmBtn: '确认立即移动',
  analyzingMovedToast: (target) => `已手动移至「${target}」，后台分析完成后不会覆盖本次归类。`,
  stageQueued: '正在排队等待 AI 分析，无需等待即可直接手动选目录移动。',
  stageReading: '正在读取网页内容以生成整理建议，你可随时手动移动。',
  stageRequesting: '正在向 AI 请求目录与标签建议，你可随时手动移动。',
  stageFallback: '正在后台分析网页并生成目录建议，无需等待即可手动移动。',
  failTimeout: 'AI 分析超时，未生成自动建议；你可以直接手动选目录，或点击重新分析。',
  failNetwork: '无法连接 AI 服务，请检查网络或服务地址后重试，也可直接手动整理。',
  failUnconfigured: '尚未配置可用的 AI 模型或 API Key，请前往「AI 设置」完善后重试，或直接手动整理。',
  failAuth: 'AI 服务身份验证失败，请检查 API Key 或账户权限后重试。',
  failRateLimit: 'AI 服务请求过于频繁或额度不足，请稍后重试，或直接手动整理。',
  failUnreadable: '无法读取该网页正文（可能需要登录或受页面限制），请直接手动选择目录。',
  failSensitive: '该链接属于本地或受保护地址，已按隐私保护跳过 AI 分析；请手动选择目录。',
  failPermission: '缺少 AI 服务地址的访问权限，请在「AI 设置」中重新测试连接并授权。',
  failInvalid: 'AI 返回结果无法识别，未生成有效建议；请点击重新分析或直接手动整理。',
  failUnknown: '自动分析未能完成，你可以直接手动选择目录，或点击重新分析。'
})

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

function collectCombinedErrors({
  hasPrimaryError = false,
  primaryError,
  cleanupErrors = [],
  runtimeErrors = [],
  blockedOutbound = [],
  netLogViolations = []
}) {
  const errors = []
  if (hasPrimaryError) errors.push(primaryError instanceof Error ? primaryError : new Error(String(primaryError)))
  for (const err of cleanupErrors) errors.push(err instanceof Error ? err : new Error(String(err)))
  if (runtimeErrors.length > 0) errors.push(new Error(`Runtime/SW/console errors: ${runtimeErrors.join('; ')}`))
  if (blockedOutbound.length > 0) errors.push(new Error(`Blocked outbound proxy requests: ${JSON.stringify(blockedOutbound)}`))
  if (netLogViolations.length > 0) errors.push(new Error(`NetLog outbound violations: ${JSON.stringify(netLogViolations)}`))
  if (errors.length === 0) return null
  return errors.length === 1 ? errors[0] : new AggregateError(errors, `Multiple failures (${errors.length})`)
}

async function auditNetLogFile({
  netLogPath,
  browserEngine,
  expectedLocalUrl,
  recordOutboundRequest,
  recordRuntimeError
}) {
  if (!netLogPath) {
    recordRuntimeError('Chromium netlog auditing requires a non-empty netLogPath')
    return
  }
  if (!existsSync(netLogPath)) {
    recordRuntimeError(`Chromium netlog missing after browser close: ${netLogPath}`)
    return
  }
  let netlog = null
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    recordRuntimeError(`Failed to parse Chromium netlog (${netLogPath}): ${formatError(error)}`)
    return
  }
  if (!netlog || typeof netlog !== 'object' || !Array.isArray(netlog.events) || netlog.events.length === 0) {
    recordRuntimeError(`Chromium netlog has no recorded events: ${netLogPath}`)
    return
  }
  try {
    const forbiddenUrls = parseNetLogOutboundRequests(netlog, {
      allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite',
      expectedLocalUrl
    })
    for (const url of forbiddenUrls) recordOutboundRequest(url)
  } catch (error) {
    recordRuntimeError(`Invalid Chromium netlog (${netLogPath}): ${formatError(error)}`)
  }
}

async function runAuditLifecycle({
  rootDir = process.cwd(),
  distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist'),
  startProxy = startLocalOutboundBlockingProxy,
  startFixture = startLocalFixtureServer,
  launchSession = launchIsolatedExtensionContext,
  createSwMonitor = createServiceWorkerErrorMonitor,
  auditNetLog = auditNetLogFile,
  runScenario
}) {
  const blockedOutbound = []
  const netLogViolations = []
  const runtimeErrors = []
  const cleanupErrors = []
  const swMonitor = createSwMonitor(runtimeErrors)

  let proxy = null
  let fixture = null
  let session = null
  let closing = false
  let scenarioSucceeded = false
  let hasPrimaryError = false
  let primaryError
  const attachedPages = new WeakSet()

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => runtimeErrors.push(`pageerror (${page.url()}): ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(`console.error (${page.url()}): ${message.text()}`)
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) blockedOutbound.push({ method: 'WEBSOCKET', url: wsUrl })
    })
  }

  try {
    proxy = await startProxy({
      onBlocked: (entry) => blockedOutbound.push(entry),
      onError: (error) => runtimeErrors.push(`proxy error: ${formatError(error)}`)
    })
    fixture = await startFixture({
      marker: 't14a-handoff-netlog-probe',
      title: 'T14a Local NetLog Probe'
    })
    session = await launchSession({
      rootDir,
      distDir,
      runPrefix: 'inbox-recycle-handoff',
      headless: true,
      enableNetLog: true,
      proxyServer: proxy.url,
      hostResolverRules: 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      onContextCreated: async (context) => {
        for (const p of context.pages()) attachPageListeners(p)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })
      },
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        const served = fixture.wasPageServed()
        if (scenarioSucceeded && !served) {
          runtimeErrors.push(`Local fixture probe was not served: ${fixture.url}`)
        }
        await auditNetLog({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: scenarioSucceeded || served ? fixture.url : null,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })
    await runScenario({ session, fixture })
    scenarioSucceeded = true
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    if (session) {
      try {
        await swMonitor.collect(session.context)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    try {
      await swMonitor.waitForPendingInstalls()
    } catch (error) {
      cleanupErrors.push(error)
    }
    if (proxy) {
      try {
        await proxy.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    if (fixture) {
      try {
        await fixture.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
  }

  const combined = collectCombinedErrors({
    hasPrimaryError,
    primaryError,
    cleanupErrors,
    runtimeErrors,
    blockedOutbound,
    netLogViolations
  })
  if (combined) throw combined
}

/** Runs in the page: notes when the exact notice comes and goes, plus fixed clue names; it keeps no nodes or texts. */
function observeMoveNotice({ expected, bookmarkId }) {
  const startedAt = performance.now()
  const elapsed = () => Math.round(performance.now() - startedAt)
  const result = { notice: { shownMs: null, visible: 'unknown', removedMs: null }, clues: {}, incomplete: false }
  const { notice, clues } = result
  const note = (clue) => { clues[clue] ??= elapsed() }
  const findExact = (root, text) => [...root.querySelectorAll('*')].findLast((element) => element.textContent.trim() === text)
  const scan = () => {
    try {
      let label = null
      for (const toast of document.querySelectorAll('[data-toast-id]')) {
        if (toast.parentElement.closest('[data-toast-id]')) continue
        const exact = findExact(toast, expected)
        if (exact) label = exact
        else note(findExact(toast, '书签已移动，但处理记录保存失败；请刷新列表核对。') ? 'save-failed' : 'other-notice')
      }
      const present = notice.shownMs !== null && notice.removedMs === null
      if (label && !present) Object.assign(notice, { shownMs: elapsed(), removedMs: null })
      if (!label && present) notice.removedMs = elapsed()
      const box = label?.getBoundingClientRect()
      if (box?.width > 0 && box.height > 0 && getComputedStyle(label).visibility === 'visible') notice.visible = true

      const alert = document.querySelector(`article[data-inbox-bookmark-id="${bookmarkId}"] [role="alert"]`)
      if (alert && findExact(alert, '其他页面正在修改书签，请稍后重试。')) note('alert-busy')
      else if (alert) note(findExact(alert, '操作失败，请重试。') ? 'alert-failed' : 'alert-other')
    } catch {
      result.incomplete = true
    }
  }
  const observer = new MutationObserver(scan)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  scan()
  return {
    finish() {
      observer.disconnect()
      scan()
      return { ...result, watchedMs: elapsed() }
    }
  }
}

/** Runs in the data page: where the move really ended up, without any bookmark or storage content. */
async function readMoveState({ analyzingBookmarkId: id, frontendFolderId, inboxFolderId }) {
  const [{ parentId }] = await chrome.bookmarks.get(id)
  const { curatorBookmarkInboxState: { items, lastUndoMove } } = await chrome.storage.local.get('curatorBookmarkInboxState')
  const { status, analysisVersion } = items.find((entry) => entry.bookmarkId === id) ?? {}
  const folder = parentId === frontendFolderId ? 'target' : parentId === inboxFolderId ? 'inbox' : 'other'
  return { folder, status, analysisVersion, undoMatches: lastUndoMove?.bookmarkId === id && lastUndoMove.toFolderId === frontendFolderId }
}

function describeMoveNotice({ status, value: watched }, { value: state = 'unavailable' }) {
  const refused = ['save-failed', 'alert-busy', 'alert-failed'].some((clue) => watched?.clues[clue] !== undefined)
  let verdict = status === 'fulfilled' && !watched.incomplete ? 'never-observed' : 'unknown'
  if (refused) verdict = 'refusal-or-save-failure'
  if (Number.isFinite(watched?.notice.shownMs)) verdict = watched.notice.removedMs === null ? 'still-attached' : 'appeared-then-removed'
  return JSON.stringify({ verdict, receipt: 'not-observed', watched: watched ?? 'unavailable', state })
}

/** Only adds evidence to the very error of a failed wait; the record never decides whether the wait passed. */
async function watchMoveNotice({ page, dataPage, expected, seeded, limitMs = 5_000 }) {
  const bounded = async (work) => withTimeout(work(), limitMs, 'move notice diagnosis')
  const finish = (watch) => bounded(async () => watch.evaluate((observed) => observed.finish()))
  /** Disposing does not depend on stopping, so a failed stop still releases the handle. */
  const release = async (watch) => {
    const results = [...await Promise.allSettled([finish(watch)]), ...await Promise.allSettled([bounded(() => watch.dispose())])]
    if (results.some(({ status }) => status === 'rejected')) console.warn('The move notice watcher could not be stopped and released')
  }
  const installing = page.evaluateHandle(observeMoveNotice, { expected, bookmarkId: seeded.analyzingBookmarkId })
  const watch = await bounded(() => installing).catch(() => {
    console.warn('The move notice watcher was not installed in time')
    // An installation that still succeeds later is stopped on arrival; one that fails has nothing to stop.
    installing.then(release, () => {})
    return null
  })
  return {
    async explain(error) {
      const results = await Promise.allSettled([finish(watch), bounded(() => dataPage.evaluate(readMoveState, seeded))])
      Reflect.set(error, 'moveNoticeDiagnosis', describeMoveNotice(...results))
      throw error
    },
    stop: async () => { if (watch) await release(watch) }
  }
}

test('move notice diagnosis explains the original error without replacing it or guessing', async (t) => {
  const expected = COPY.analyzingMovedToast('前端资料')
  const moved = { folder: 'target', status: 'moved', analysisVersion: 2, undoMatches: true }
  const calls = {}
  let toasts = []
  let alert = null
  let mutate = null
  const node = (textContent, width = 300) => {
    const label = { textContent, getBoundingClientRect: () => ({ width, height: 20 }) }
    const element = new Proxy({ label, parentElement: { closest: () => null }, querySelectorAll: () => [label] }, {
      get(target, key) {
        if (element !== alert && !toasts.includes(element)) calls.staleReads += 1
        return target[key]
      }
    })
    return element
  }
  const show = (...next) => { toasts = next; mutate() }
  const alertWith = (text) => { alert = node(text); mutate() }
  const relabel = (from, to) => { show(node(from)); toasts[0].label.textContent = to; mutate() }
  const observer = { observe() {}, disconnect() { calls.disconnect += 1 } }
  Object.assign(globalThis, {
    document: { body: {}, querySelectorAll: () => toasts, querySelector: () => alert },
    getComputedStyle: () => ({ visibility: 'visible' }),
    MutationObserver: function (scan) { mutate = scan; return observer }
  })
  t.mock.method(console, 'warn', () => {})
  const alive = setInterval(() => {}, 1_000)
  t.after(() => {
    clearInterval(alive)
    for (const name of ['document', 'getComputedStyle', 'MutationObserver']) delete globalThis[name]
  })
  const fail = async () => { throw new Error('RAW_PAGE_CLOSED') }
  const install = async (observe, input) => {
    const watch = observe(input)
    return { evaluate: async (read) => read(watch), dispose: async () => { calls.dispose += 1 } }
  }
  const run = async (act, { evaluateHandle = install, evaluate = async () => moved, passes, error = new Error('original timeout') } = {}) => {
    Object.assign(calls, { disconnect: 0, dispose: 0, staleReads: 0 })
    toasts = []
    alert = null
    const watch = await watchMoveNotice({ page: { evaluateHandle }, dataPage: { evaluate }, expected, seeded: {}, limitMs: 20 })
    act?.()
    if (!passes) await assert.rejects(watch.explain(error), (caught) => caught === error && caught.message === 'original timeout')
    await watch.stop()
    return JSON.parse(error.moveNoticeDiagnosis ?? null)
  }

  const gone = await run(() => { show(node(expected)); show() })
  assert.deepEqual([gone.verdict, gone.receipt, gone.state], ['appeared-then-removed', 'not-observed', moved])
  assert.equal(gone.watched.notice.visible, true)
  assert.equal((await run(() => { show(node(expected, 0)); show() })).watched.notice.visible, 'unknown')
  for (const [act, verdict, clues] of [
    [() => show(node(expected)), 'still-attached', []],
    [() => { show(node(`${expected}额外文字`)); show() }, 'never-observed', ['other-notice']],
    [() => relabel('处理中', expected), 'still-attached', ['other-notice']],
    [() => relabel(expected, '书签已移动，但处理记录保存失败；请刷新列表核对。'), 'appeared-then-removed', ['save-failed']],
    [() => show(node('书签已移动，但处理记录保存失败；请刷新列表核对。')), 'refusal-or-save-failure', ['save-failed']],
    [() => alertWith('其他页面正在修改书签，请稍后重试。'), 'refusal-or-save-failure', ['alert-busy']],
    [() => alertWith('SECRET https://secret.invalid/ 操作失败'), 'never-observed', ['alert-other']]
  ]) {
    const seen = await run(act)
    assert.deepEqual([seen.verdict, Object.keys(seen.watched.clues)], [verdict, clues])
    assert.doesNotMatch(JSON.stringify(seen), /SECRET|secret/)
  }
  const crowded = await run(() => { for (let index = 0; index < 50; index += 1) show(node(`other ${index}`)) })
  assert.ok(JSON.stringify(crowded).length < 500)
  assert.equal(calls.staleReads, 0, 'a removed notice must not be kept or read again')

  await run(null, { passes: true })
  assert.deepEqual([calls.disconnect, calls.dispose], [1, 1], 'a passing wait must release the observer too')
  await run(null, { evaluateHandle: async (...input) => ({ ...await install(...input), evaluate: fail }) })
  assert.equal(calls.dispose, 1, 'a failed stop must still release the handle')
  for (const broken of [fail, () => new Promise(() => {})]) {
    const lost = await run(null, { evaluateHandle: broken, evaluate: broken })
    assert.deepEqual(lost, { verdict: 'unknown', receipt: 'not-observed', watched: 'unavailable', state: 'unavailable' })
  }
  assert.equal(await run(null, { error: Object.freeze(new Error('original timeout')) }), null)
  const late = Promise.withResolvers()
  await run(null, { evaluateHandle: (...input) => Promise.all([install(...input), late.promise]).then(([handle]) => handle) })
  late.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([calls.disconnect, calls.dispose], [1, 1], 'a late installation must be stopped and released')
})

test('audit harness preserves both falsy primary error and cleanup error in AggregateError', async () => {
  await assert.rejects(
    runAuditLifecycle({
      startProxy: async () => ({
        url: 'http://127.0.0.1:1',
        close: async () => {
          throw new Error('proxy close failed')
        }
      }),
      startFixture: async () => ({
        url: 'http://127.0.0.1:2/',
        wasPageServed: () => true,
        close: async () => {}
      }),
      launchSession: async () => ({
        context: {},
        close: async () => {}
      }),
      createSwMonitor: () => ({
        attachWorker: () => {},
        attachBrowserCdp: async () => {},
        collect: async () => {},
        waitForPendingInstalls: async () => {}
      }),
      runScenario: async () => {
        throw ''
      }
    }),
    (err) => err instanceof AggregateError && err.errors.length === 2
  )
})

test('T14a E2E in isolated headless Ego: recycle restore handoff, batch boundaries, analyzing manual move & anti-race, and 10 failure mappings', async () => {
  await runAuditLifecycle({
    runScenario: async ({ session, fixture }) => {
      const { context, extensionId } = session
      const optionsBase = `chrome-extension://${extensionId}/src/options/options.html`

      // Real local probe verifies NetLog recorded local HTTP traffic cleanly
      const probePage = await context.newPage()
      await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
      assert.ok(fixture.wasPageServed(), 'local fixture page must be served for NetLog verification')
      await probePage.close()

      // Ego runs the extension in two profiles; an extension page always shares the tested page's profile.
      const dataPage = await context.newPage()
      await dataPage.goto(`chrome-extension://${extensionId}/manifest.json`)

      const seeded = await dataPage.evaluate(async () => {
        await chrome.storage.local.set({
          curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
          curatorBookmarkContentSnapshotSettings: { enabled: false },
          curatorBookmarkInboxSettings: { enabled: true, autoAnalyzeEnabled: false }
        })
        const [{ title: barTitle }] = await chrome.bookmarks.get('1')
        const inboxFolder = await chrome.bookmarks.create({ parentId: '1', title: '待整理' })
        const frontendFolder = await chrome.bookmarks.create({ parentId: '1', title: '前端资料' })
        const backendFolder = await chrome.bookmarks.create({ parentId: '1', title: '后端资料' })
        const existingLive = await chrome.bookmarks.create({
          parentId: frontendFolder.id,
          title: '仍存在的原书签',
          url: 'https://live-existing.invalid/doc'
        })
        const analyzingBm = await chrome.bookmarks.create({
          parentId: inboxFolder.id,
          title: '分析中手工移动验证页',
          url: 'https://analyzing-move.invalid/article'
        })
        const stageReadingBm = await chrome.bookmarks.create({
          parentId: inboxFolder.id,
          title: '读取正文阶段书签',
          url: 'https://stage-reading.invalid/article'
        })
        const stageRequestingBm = await chrome.bookmarks.create({
          parentId: inboxFolder.id,
          title: '请求 AI 阶段书签',
          url: 'https://stage-ai.invalid/article'
        })
        const stageFallbackBm = await chrome.bookmarks.create({
          parentId: inboxFolder.id,
          title: '通用分析阶段书签',
          url: 'https://stage-fallback.invalid/article'
        })

        const failureDefs = [
          ['fail-timeout', '超时示例', 'HTTP 504 Gateway Timeout'],
          ['fail-network', '断网示例', 'TypeError: Failed to fetch'],
          ['fail-unconfigured', '未配置示例', 'Missing API key'],
          ['fail-auth', '鉴权失败示例', '401 Unauthorized'],
          ['fail-rate', '限流示例', '429 Too Many Requests'],
          ['fail-unreadable', '不可读示例', 'Login required to view page body'],
          ['fail-sensitive', '本地受保护示例', 'http://127.0.0.1/admin is a private local address'],
          ['fail-permission', '缺权限示例', 'Missing host permission'],
          ['fail-invalid', '解析失败示例', 'SyntaxError: Unexpected token < in JSON'],
          ['fail-unknown', '未知兜底示例', 'MYSTERY_RAW_ENGINE_CRASH_42']
        ]
        const now = Date.now()
        const items = [
          {
            captureId: 'cap-analyzing-move',
            bookmarkId: analyzingBm.id,
            title: analyzingBm.title,
            url: analyzingBm.url,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'analyzing',
            analysisStage: 'queued',
            analysisVersion: 1,
            createdAt: now + 20,
            updatedAt: now + 20
          },
          {
            captureId: 'cap-stage-reading',
            bookmarkId: stageReadingBm.id,
            title: stageReadingBm.title,
            url: stageReadingBm.url,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'analyzing',
            analysisStage: 'reading-page',
            analysisVersion: 1,
            createdAt: now + 19,
            updatedAt: now + 19
          },
          {
            captureId: 'cap-stage-ai',
            bookmarkId: stageRequestingBm.id,
            title: stageRequestingBm.title,
            url: stageRequestingBm.url,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'analyzing',
            analysisStage: 'requesting-ai',
            analysisVersion: 1,
            createdAt: now + 18,
            updatedAt: now + 18
          },
          {
            captureId: 'cap-stage-fallback',
            bookmarkId: stageFallbackBm.id,
            title: stageFallbackBm.title,
            url: stageFallbackBm.url,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'analyzing',
            analysisVersion: 1,
            createdAt: now + 17,
            updatedAt: now + 17
          }
        ]
        for (let idx = 0; idx < failureDefs.length; idx++) {
          const [key, title, rawError] = failureDefs[idx]
          const bm = await chrome.bookmarks.create({
            parentId: inboxFolder.id,
            title,
            url: `https://${key}.invalid/page`
          })
          items.push({
            captureId: `cap-${key}`,
            bookmarkId: bm.id,
            title,
            url: bm.url,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'failed',
            lastError: rawError,
            createdAt: now + 10 - idx,
            updatedAt: now + 10 - idx
          })
        }

        await chrome.storage.local.set({
          curatorBookmarkInboxState: { version: 1, folderId: inboxFolder.id, items },
          curatorBookmarkRecycleBin: [
            {
              recycleId: 'rec-single-orig',
              bookmarkId: 'old-rec-1',
              title: '单条恢复原目录书签',
              url: 'https://rec-single-orig.invalid/1',
              parentId: frontendFolder.id,
              path: `${barTitle} / 前端资料`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 100
            },
            {
              recycleId: 'rec-single-fb',
              bookmarkId: 'old-rec-2',
              title: '单条恢复缺省目录书签',
              url: 'https://rec-single-fb.invalid/2',
              parentId: 'deleted-folder-id-999',
              path: `${barTitle} / 已删除目录`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 99
            },
            {
              recycleId: 'rec-batch-ok-1',
              bookmarkId: 'old-rec-3',
              title: '批量原目录书签A',
              url: 'https://rec-batch-ok.invalid/a',
              parentId: frontendFolder.id,
              path: `${barTitle} / 前端资料`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 98
            },
            {
              recycleId: 'rec-batch-ok-2',
              bookmarkId: 'old-rec-4',
              title: '批量原目录书签B',
              url: 'https://rec-batch-ok.invalid/b',
              parentId: backendFolder.id,
              path: `${barTitle} / 后端资料`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 97
            },
            {
              recycleId: 'rec-batch-mix-1',
              bookmarkId: 'old-rec-5',
              title: '批量混合原目录书签',
              url: 'https://rec-batch-mix.invalid/a',
              parentId: frontendFolder.id,
              path: `${barTitle} / 前端资料`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 96
            },
            {
              recycleId: 'rec-batch-mix-2',
              bookmarkId: 'old-rec-6',
              title: '批量混合缺省目录书签',
              url: 'https://rec-batch-mix.invalid/b',
              parentId: 'deleted-folder-id-998',
              path: `${barTitle} / 已删除混合目录`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 95
            },
            {
              recycleId: 'rec-batch-allfb-1',
              bookmarkId: 'old-rec-7',
              title: '批量全兜底A',
              url: 'https://rec-batch-allfb.invalid/a',
              parentId: 'deleted-folder-id-997',
              path: `${barTitle} / 已删除A`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 94
            },
            {
              recycleId: 'rec-batch-allfb-2',
              bookmarkId: 'old-rec-8',
              title: '批量全兜底B',
              url: 'https://rec-batch-allfb.invalid/b',
              parentId: 'deleted-folder-id-996',
              path: `${barTitle} / 已删除B`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 93
            },
            {
              recycleId: 'rec-batch-skip-1',
              bookmarkId: 'old-rec-9',
              title: '批量可恢复书签',
              url: 'https://rec-batch-skip.invalid/new',
              parentId: backendFolder.id,
              path: `${barTitle} / 后端资料`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 92
            },
            {
              recycleId: 'rec-batch-skip-2',
              bookmarkId: existingLive.id,
              title: existingLive.title,
              url: existingLive.url,
              parentId: frontendFolder.id,
              path: `${barTitle} / 前端资料`,
              index: 0,
              source: '手动清理',
              deletedAt: now + 91
            }
          ]
        })

        return {
          inboxFolderId: inboxFolder.id,
          frontendFolderId: frontendFolder.id,
          backendFolderId: backendFolder.id,
          analyzingBookmarkId: analyzingBm.id,
          existingLiveId: existingLive.id
        }
      })

      const page = await context.newPage()
      await page.goto(`${optionsBase}#recycle`, { waitUntil: 'domcontentloaded' })
      const recycleSection = page.locator('#recycle')
      await recycleSection.waitFor({ state: 'visible' })

      // 1) Boundary note in Recycle Bin
      await recycleSection.locator('[data-recycle-inbox-boundary-note="true"]').waitFor({ state: 'visible' })
      assert.equal(
        (await recycleSection.locator('[data-recycle-inbox-boundary-note="true"]').innerText()).trim(),
        COPY.boundaryNote
      )

      const inboxCountBeforeRecycle = await dataPage.evaluate(async () => {
        const s = (await chrome.storage.local.get('curatorBookmarkInboxState')).curatorBookmarkInboxState
        return s.items.length
      })

      const assertRestoredTo = async (expected) => {
        const actual = await dataPage.evaluate(async (urls) => Object.fromEntries(await Promise.all(
          urls.map(async (url) => [url, (await chrome.bookmarks.search({ url })).map((node) => node.parentId)])
        )), Object.keys(expected))
        assert.deepEqual(actual, Object.fromEntries(Object.entries(expected).map(([url, parentId]) => [url, [parentId]])))
      }
      const openFromToast = async (notice, label) => {
        const toast = page.locator('[data-toast-id]').filter({ hasText: notice })
        await toast.getByRole('button', { name: label, exact: true }).click()
        await page.locator('#bookmarks').waitFor({ state: 'visible' })
        const hash = new URL(page.url()).hash
        await page.goto(`${optionsBase}#recycle`, { waitUntil: 'domcontentloaded' })
        await recycleSection.waitFor({ state: 'visible' })
        return hash
      }

      // 2) Single restore -> original folder + direct view link opens #bookmarks
      await recycleSection.getByRole('button', { name: '恢复书签：单条恢复原目录书签', exact: true }).click()
      const feedbackBanner = recycleSection.locator('[data-recycle-restore-feedback="true"]')
      await feedbackBanner.waitFor({ state: 'visible' })
      const expectedSingleOrig = COPY.singleNotice('单条恢复原目录书签', '书签栏 / 前端资料')
      await page.waitForFunction(
        (expected) => document.querySelector('[data-recycle-restore-feedback="true"]')?.textContent?.includes(expected),
        expectedSingleOrig
      )
      await assertRestoredTo({ 'https://rec-single-orig.invalid/1': seeded.frontendFolderId })
      const viewLink = feedbackBanner.getByRole('link', { name: COPY.viewLink, exact: true })
      await viewLink.waitFor({ state: 'visible' })
      await viewLink.click()
      await page.locator('#bookmarks').waitFor({ state: 'visible' })
      assert.match(page.url(), /#bookmarks:bookmark=/)

      // Back to recycle bin for single fallback & batch restore boundaries
      await page.goto(`${optionsBase}#recycle`, { waitUntil: 'domcontentloaded' })
      await recycleSection.waitFor({ state: 'visible' })

      // 3) Single restore -> deleted original folder fallback
      await recycleSection.getByRole('button', { name: '恢复书签：单条恢复缺省目录书签', exact: true }).click()
      const expectedSingleFb = COPY.singleFallback('单条恢复缺省目录书签', '书签栏')
      await page.waitForFunction(
        (expected) => document.querySelector('[data-recycle-restore-feedback="true"]')?.textContent?.includes(expected),
        expectedSingleFb
      )
      await assertRestoredTo({ 'https://rec-single-fb.invalid/2': '1' })
      const restoredId = await dataPage.evaluate(async () => (await chrome.bookmarks.search({ url: 'https://rec-single-fb.invalid/2' }))[0].id)
      assert.equal(await openFromToast(expectedSingleFb, COPY.viewLink), `#bookmarks:bookmark=${restoredId}`)

      const dock = page.getByRole('region', { name: '已选回收站条目操作', exact: true })

      // 4) Batch restore case 1: all restored to original folders
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量原目录书签A', exact: true }).check()
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量原目录书签B', exact: true }).check()
      await dock.getByRole('button', { name: '批量恢复回收站已选书签', exact: true }).click()
      await page.waitForFunction(
        (expected) => document.querySelector('[data-recycle-restore-feedback="true"]')?.textContent?.includes(expected),
        COPY.batchSuccess(2)
      )
      await assertRestoredTo({
        'https://rec-batch-ok.invalid/a': seeded.frontendFolderId,
        'https://rec-batch-ok.invalid/b': seeded.backendFolderId
      })
      await feedbackBanner.getByRole('link', { name: COPY.viewFolderLink, exact: true }).waitFor({ state: 'visible' })

      // 5) Batch restore case 2: partial fallback
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量混合原目录书签', exact: true }).check()
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量混合缺省目录书签', exact: true }).check()
      await dock.getByRole('button', { name: '批量恢复回收站已选书签', exact: true }).click()
      await page.waitForFunction(
        (expected) => document.querySelector('[data-recycle-restore-feedback="true"]')?.textContent?.includes(expected),
        COPY.batchWithFallback(2, 1, '书签栏')
      )
      await assertRestoredTo({
        'https://rec-batch-mix.invalid/a': seeded.frontendFolderId,
        'https://rec-batch-mix.invalid/b': '1'
      })

      // 6) Batch restore case 3: all fallback
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量全兜底A', exact: true }).check()
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量全兜底B', exact: true }).check()
      await dock.getByRole('button', { name: '批量恢复回收站已选书签', exact: true }).click()
      await page.waitForFunction(
        (expected) => document.querySelector('[data-recycle-restore-feedback="true"]')?.textContent?.includes(expected),
        COPY.batchAllFallback(2, '书签栏')
      )
      await assertRestoredTo({ 'https://rec-batch-allfb.invalid/a': '1', 'https://rec-batch-allfb.invalid/b': '1' })

      // 7) Batch restore case 4: partial skip when original bookmark still exists (no duplicate)
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：批量可恢复书签', exact: true }).check()
      await recycleSection.getByRole('checkbox', { name: '选择回收站书签：仍存在的原书签', exact: true }).check()
      await dock.getByRole('button', { name: '批量恢复回收站已选书签', exact: true }).click()
      await page.waitForFunction(
        (expected) => document.querySelector('[data-recycle-restore-feedback="true"]')?.textContent?.includes(expected),
        COPY.batchPartialSkip(1, 1)
      )
      await assertRestoredTo({
        'https://rec-batch-skip.invalid/new': seeded.backendFolderId,
        'https://live-existing.invalid/doc': seeded.frontendFolderId
      })
      assert.equal(await openFromToast(COPY.batchPartialSkip(1, 1), COPY.viewFolderLink), `#bookmarks:folder=${seeded.backendFolderId}`)

      // Verify none of the restored bookmarks re-entered Inbox and no duplicate was created for existingLive
      const postRecycleCheck = await dataPage.evaluate(async (existingUrl) => {
        const s = (await chrome.storage.local.get('curatorBookmarkInboxState')).curatorBookmarkInboxState
        const matches = await chrome.bookmarks.search({ url: existingUrl })
        return { inboxCount: s.items.length, existingUrlMatches: matches.length }
      }, 'https://live-existing.invalid/doc')
      assert.equal(postRecycleCheck.inboxCount, inboxCountBeforeRecycle, 'restored bookmarks must never re-enter Inbox')
      assert.equal(postRecycleCheck.existingUrlMatches, 1, 'still-existing bookmark must be skipped without duplicating')

      // Empty recycle bin also shows boundary note
      await recycleSection.getByText(COPY.boundaryNote, { exact: true }).waitFor({ state: 'visible' })

      // 8) Navigate to #inbox: verify all 4 analyzing stage descriptions & 10 failure mappings
      await page.goto(`${optionsBase}#inbox`, { waitUntil: 'domcontentloaded' })
      const inboxSection = page.locator('#inbox')
      await inboxSection.waitFor({ state: 'visible' })

      await inboxSection.getByRole('status', { name: COPY.stageQueued, exact: true }).waitFor({ state: 'visible' })
      await inboxSection.getByRole('status', { name: COPY.stageReading, exact: true }).waitFor({ state: 'visible' })
      await inboxSection.getByRole('status', { name: COPY.stageRequesting, exact: true }).waitFor({ state: 'visible' })
      await inboxSection.getByRole('status', { name: COPY.stageFallback, exact: true }).waitFor({ state: 'visible' })
      await inboxSection.locator('[data-inbox-analyzing-hint="true"]').first().waitFor({ state: 'visible' })
      assert.equal(
        (await inboxSection.locator('[data-inbox-analyzing-hint="true"]').first().innerText()).trim(),
        COPY.analyzingHint
      )

      const expectedFailureCopies = [
        COPY.failTimeout,
        COPY.failNetwork,
        COPY.failUnconfigured,
        COPY.failAuth,
        COPY.failRateLimit,
        COPY.failUnreadable,
        COPY.failSensitive,
        COPY.failPermission,
        COPY.failInvalid,
        COPY.failUnknown
      ]
      for (const expectedCopy of expectedFailureCopies) {
        await inboxSection.getByText(expectedCopy, { exact: true }).waitFor({ state: 'visible' })
      }
      const inboxText = await inboxSection.innerText()
      assert.doesNotMatch(inboxText, /MYSTERY_RAW_ENGINE_CRASH_42|Unexpected token|Failed to fetch|Unauthorized/)

      // 9) Manual move while analyzing: choose target folder -> confirm modal -> immediate move + toast
      const analyzingRow = inboxSection.locator(`article[data-inbox-bookmark-id="${seeded.analyzingBookmarkId}"]`)
      await analyzingRow.waitFor({ state: 'visible' })
      const folderSelect = analyzingRow.getByRole('combobox', {
        name: COPY.analyzingSelectAria('分析中手工移动验证页'),
        exact: true
      })
      await folderSelect.waitFor({ state: 'visible' })
      assert.equal(await folderSelect.isDisabled(), false, 'analyzing row folder selector must be enabled')
      await folderSelect.click()
      await page.getByRole('option', { name: /前端资料/ }).first().click()

      const moveBtn = analyzingRow.getByRole('button', { name: COPY.analyzingBtn, exact: true })
      await moveBtn.waitFor({ state: 'visible' })
      assert.equal(await moveBtn.isDisabled(), false, 'immediate move button must be enabled after selecting target')
      await moveBtn.click()

      const confirmDialog = page.getByRole('dialog', { name: COPY.analyzingConfirmTitle('前端资料'), exact: true })
      await confirmDialog.waitFor({ state: 'visible' })
      await confirmDialog.getByText(COPY.analyzingConfirmDesc('前端资料'), { exact: true }).waitFor({ state: 'visible' })
      const moveNotice = await watchMoveNotice({ page, dataPage, expected: COPY.analyzingMovedToast('前端资料'), seeded })
      try {
        await confirmDialog.getByRole('button', { name: COPY.analyzingConfirmBtn, exact: true }).click()
        await confirmDialog.waitFor({ state: 'hidden' })

        // Toast with exact T14A_INBOX_ANALYZING_MOVED_TOAST copy
        await page.getByText(COPY.analyzingMovedToast('前端资料'), { exact: true }).waitFor({ state: 'visible' })
          .catch(moveNotice.explain)
      } finally {
        await moveNotice.stop()
      }

      // Confirm bookmark moved in Chrome bookmarks and inbox item settled as moved with bumped analysisVersion
      const movedState = await dataPage.evaluate(async (bookmarkId) => {
        const [bm] = await chrome.bookmarks.get(bookmarkId)
        const inboxState = (await chrome.storage.local.get('curatorBookmarkInboxState')).curatorBookmarkInboxState
        const entry = inboxState.items.find((it) => it.bookmarkId === bookmarkId)
        return { parentId: bm?.parentId, status: entry?.status, analysisVersion: entry?.analysisVersion }
      }, seeded.analyzingBookmarkId)
      assert.equal(movedState.parentId, seeded.frontendFolderId)
      assert.equal(movedState.status, 'moved')
      assert.equal(movedState.analysisVersion, 2)

      // 10) Verify accept/retry are still rejected if an analyzing row is targeted via runtime message
      const rejectedAccept = await page.evaluate(async (bookmarkId) => {
        return chrome.runtime.sendMessage({
          type: 'inbox:review',
          bookmarkId,
          captureId: 'cap-stage-reading',
          action: 'accept'
        })
      }, await dataPage.evaluate(async () => {
        const s = (await chrome.storage.local.get('curatorBookmarkInboxState')).curatorBookmarkInboxState
        return s.items.find((it) => it.captureId === 'cap-stage-reading')?.bookmarkId
      }))
      assert.equal(rejectedAccept?.ok, false)

      // 11) Failures behind a manual move: raw browser errors stay out of the page, lost bookkeeping is no success
      let testedWorker = null
      for (const worker of context.serviceWorkers()) {
        const matches = await worker.evaluate(async (id) => {
          const state = (await chrome.storage.local.get('curatorBookmarkInboxState')).curatorBookmarkInboxState
          return state?.items.some((entry) => entry.bookmarkId === id) ?? false
        }, seeded.analyzingBookmarkId)
        if (matches) testedWorker = worker
      }
      assert.ok(testedWorker, 'the worker of the tested profile must be running')
      const moveAnalyzingRow = async (title) => {
        const row = inboxSection.locator('article').filter({ hasText: title })
        await row.getByRole('combobox', { name: COPY.analyzingSelectAria(title), exact: true }).click()
        await page.getByRole('option', { name: /后端资料/ }).first().click()
        await row.getByRole('button', { name: COPY.analyzingBtn, exact: true }).click()
        await page.getByRole('button', { name: COPY.analyzingConfirmBtn, exact: true }).click()
        return row
      }

      await testedWorker.evaluate(() => {
        const move = chrome.bookmarks.move
        chrome.bookmarks.move = () => {
          chrome.bookmarks.move = move
          throw new Error('RAW_MOVE_FAILED_ERROR')
        }
      })
      const failedRow = await moveAnalyzingRow('读取正文阶段书签')
      await failedRow.getByRole('alert').getByText('操作失败，请重试。', { exact: true }).waitFor({ state: 'visible' })
      assert.doesNotMatch(await page.locator('body').innerHTML(), /RAW_MOVE_FAILED_ERROR/)

      const failNextLookup = () => testedWorker.evaluate(() => {
        const { get, getTree } = chrome.bookmarks
        chrome.bookmarks.get = () => { chrome.bookmarks.get = get; throw new Error('RAW_GET_FAILURE') }
        chrome.bookmarks.getTree = () => { chrome.bookmarks.getTree = getTree; throw new Error('RAW_TREE_FAILURE') }
      })
      await failNextLookup()
      await moveAnalyzingRow('读取正文阶段书签')
      await page.waitForFunction(() => document.querySelector('#inbox [role="alert"] .curator-status-message-content')?.textContent === '操作失败，请重试。')
      assert.doesNotMatch(await page.locator('body').innerHTML(), /RAW_/)

      await moveAnalyzingRow('读取正文阶段书签')
      const movedToast = page.locator('[data-toast-id]').filter({ hasText: COPY.analyzingMovedToast('后端资料') })
      await failNextLookup()
      await movedToast.getByRole('button', { name: '撤销', exact: true }).click()
      const undoFailedToast = page.locator('[data-toast-id]').filter({ hasText: '撤销失败，请重试。' })
      await undoFailedToast.waitFor({ state: 'visible' })
      // An unfocused window pauses the auto-dismiss timer; without hover or focus the close button must stay reachable.
      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      await page.mouse.move(2, 2)
      await page.waitForFunction(() => !document.querySelector('[data-toast-viewport]').matches('[data-expanded], :hover, :focus-within'))
      assert.doesNotMatch(await page.locator('body').innerHTML(), /RAW_/)
      const closeUndoFailed = undoFailedToast.getByRole('button', { name: '关闭通知', exact: true })
      assert.equal(await closeUndoFailed.count(), 1, 'The close button must be exposed to assistive technology while the toast is idle')
      await closeUndoFailed.click()
      await undoFailedToast.waitFor({ state: 'detached' })

      await testedWorker.evaluate(() => {
        const set = chrome.storage.local.set
        chrome.storage.local.set = function (payload, ...rest) {
          if (!payload.curatorBookmarkInboxState?.lastUndoMove) return set.call(chrome.storage.local, payload, ...rest)
          chrome.storage.local.set = set
          throw new Error('RAW_STORAGE_WRITE_ERROR')
        }
        return chrome.storage.local.get('curatorBookmarkInboxState').then(({ curatorBookmarkInboxState: { lastUndoMove: _move, ...state } }) =>
          set.call(chrome.storage.local, { curatorBookmarkInboxState: state }))
      })
      await moveAnalyzingRow('请求 AI 阶段书签')
      const partialToast = page.locator('[data-toast-id]').filter({ hasText: '书签已移动，但处理记录保存失败；请刷新列表核对。' })
      await partialToast.waitFor({ state: 'visible' })
      assert.equal(await partialToast.getAttribute('data-type'), 'error')
      assert.equal(await page.getByText(COPY.analyzingMovedToast('后端资料'), { exact: true }).count(), 0)
      await assertRestoredTo({ 'https://stage-ai.invalid/article': seeded.backendFolderId })

      await page.close()
    }
  })
})
