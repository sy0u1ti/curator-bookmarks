import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { build, transformSync } from 'esbuild'

const ROOT = process.cwd()
const PERM_VIEW_PATH = path.join(ROOT, 'src/options/sections/availability-permission-view.ts')
const ACTIONS_PATH = path.join(ROOT, 'src/options/sections/availability-actions.ts')
const DISPATCH_COPY_PATH = path.join(ROOT, 'docs/.dispatch-copy/T11a.md')

const EXPECTED_COPY = {
  T11A_PERM_PURPOSE_TITLE: '站点访问权限说明',
  T11A_PERM_PURPOSE_ALL_SITES:
    '检测全部书签时，需要向浏览器申请全站网站访问权限（Chrome 会提示“读取和更改所有网站上的所有数据”）。权限仅在你点击「开始检测」后用于本地核对链接是否失效或跳转，不会采集页面私密内容，也不会上传至任何服务器。',
  T11A_PERM_PURPOSE_SCOPED_SITES:
    '开始检测时，将仅针对当前范围内 {count} 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。',
  T11A_PERM_STATUS_GRANTED_ALL:
    '当前已授权所有 HTTP/HTTPS 站点，可直接执行完整的多层失效检测。',
  T11A_PERM_STATUS_GRANTED_SITES:
    '当前已授权 {count} 个站点，已覆盖本次检测范围，可直接开始检测。',
  T11A_PERM_STATUS_PARTIAL:
    '当前已授权 {grantedCount} / {totalCount} 个站点；点击开始检测时将为其余 {pendingCount} 个站点请求授权。',
  T11A_PERM_REVOKE_GUIDE:
    '如需撤回站点权限，请打开浏览器「扩展程序」管理页（chrome://extensions）→ 找到 Curator → 点击「详细信息」→ 在「网站访问权限」中随时修改或移除授权。',
  T11A_PERM_REVOKE_GUIDE_TRIGGER: '如何撤回权限',
  T11A_PERM_DENIED_NOTICE:
    '未授予站点访问权限，已取消本次检测，未修改任何书签。如需检测，可重新点击开始并在浏览器弹窗中允许授权。',
  T11A_PREPARING_RUN_LABEL: '正在准备本轮检测…',
  T11A_PREPARING_RUN_DETAIL:
    '正在整理检测范围、核对忽略规则并初始化本轮检测队列，请稍候…',
  T11A_PERM_STATUS_UNAVAILABLE:
    '暂时无法读取当前站点授权状态；点击开始检测时将按需弹出浏览器权限确认。',
  T11A_PERM_BADGE_UNAVAILABLE: '状态待确认'
}

let cachedMod = null
async function loadPermissionViewModule() {
  if (cachedMod) return cachedMod
  const source = await readFile(PERM_VIEW_PATH, 'utf8')
  const { code } = transformSync(source, {
    loader: 'ts',
    format: 'esm',
    target: 'es2022',
    sourcefile: PERM_VIEW_PATH
  })
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  cachedMod = await import(dataUrl)
  return cachedMod
}

let cachedActionsMod = null
async function loadAvailabilityActionsModule() {
  if (cachedActionsMod) return cachedActionsMod
  const bundled = await build({
    entryPoints: [ACTIONS_PATH],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'es2022'
  })
  const code = bundled.outputFiles[0].text
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  cachedActionsMod = await import(dataUrl)
  return cachedActionsMod
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('all 13 approved T11a copy constants match verbatim', async () => {
  const mod = await loadPermissionViewModule()
  for (const [key, expected] of Object.entries(EXPECTED_COPY)) {
    assert.equal(mod[key], expected, `${key} must match approved copy verbatim`)
  }
  const dispatchDoc = await readFile(DISPATCH_COPY_PATH, 'utf8').catch(() => '')
  if (dispatchDoc) {
    for (const [key, expected] of Object.entries(EXPECTED_COPY)) {
      assert.ok(dispatchDoc.includes(expected), `dispatch copy doc should include ${key}`)
    }
  }
})

test('permission purpose copy strictly follows actual requestOrigins mode and site count', async () => {
  const mod = await loadPermissionViewModule()
  const requestOrigins = [
    'https://alpha.example.net/*',
    'http://beta.example.net/*',
    'https://beta.example.net/*',
    'https://gamma.example.net/*'
  ]

  const noneSnapshot = mod.computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins: [] })
  assert.deepEqual(noneSnapshot, {
    allSitesGranted: false,
    allCovered: false,
    unavailable: false,
    grantedCount: 0,
    totalCount: 3,
    pendingCount: 3
  })
  const explicitAllScopeView = mod.buildAvailabilityPermissionView({
    requestOrigins,
    eligibleBookmarks: 5,
    catalogLoading: false,
    permissionPending: false,
    requestingPermission: false,
    snapshot: noneSnapshot
  })
  assert.equal(explicitAllScopeView.purposeTitle, EXPECTED_COPY.T11A_PERM_PURPOSE_TITLE)
  assert.equal(
    explicitAllScopeView.purposeCopy,
    '开始检测时，将仅针对当前范围内 3 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。'
  )
  assert.equal(
    explicitAllScopeView.statusCopy,
    '当前已授权 0 / 3 个站点；点击开始检测时将为其余 3 个站点请求授权。'
  )
  assert.equal(explicitAllScopeView.badgeTone, 'muted')
  assert.equal(explicitAllScopeView.badgeText, '待授权')
  assert.equal(explicitAllScopeView.revokeGuideTrigger, EXPECTED_COPY.T11A_PERM_REVOKE_GUIDE_TRIGGER)
  assert.equal(explicitAllScopeView.revokeGuideCopy, EXPECTED_COPY.T11A_PERM_REVOKE_GUIDE)

  for (const wildcardRequest of [['<all_urls>'], ['http://*/*', 'https://*/*'], ['*://*/*']]) {
    const allSitesView = mod.buildAvailabilityPermissionView({
      requestOrigins: wildcardRequest,
      eligibleBookmarks: 5,
      catalogLoading: false,
      permissionPending: false,
      requestingPermission: false,
      snapshot: noneSnapshot
    })
    assert.equal(allSitesView.purposeCopy, EXPECTED_COPY.T11A_PERM_PURPOSE_ALL_SITES)
  }

  const partialSnapshot = mod.computeAvailabilityPermissionSnapshot({
    requestOrigins,
    grantedOrigins: ['https://alpha.example.net/*', 'http://beta.example.net/*']
  })
  assert.deepEqual(partialSnapshot, {
    allSitesGranted: false,
    allCovered: false,
    unavailable: false,
    grantedCount: 1,
    totalCount: 3,
    pendingCount: 2
  })
  const scopedPartialView = mod.buildAvailabilityPermissionView({
    requestOrigins,
    eligibleBookmarks: 6,
    catalogLoading: false,
    permissionPending: false,
    requestingPermission: false,
    snapshot: partialSnapshot
  })
  assert.equal(
    scopedPartialView.purposeCopy,
    '开始检测时，将仅针对当前范围内 3 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。'
  )
  assert.equal(
    scopedPartialView.statusCopy,
    '当前已授权 1 / 3 个站点；点击开始检测时将为其余 2 个站点请求授权。'
  )

  const coveredSnapshot = mod.computeAvailabilityPermissionSnapshot({
    requestOrigins,
    grantedOrigins: [
      'https://alpha.example.net/*',
      'http://beta.example.net/*',
      'https://beta.example.net/*',
      'https://gamma.example.net/*'
    ]
  })
  assert.deepEqual(coveredSnapshot, {
    allSitesGranted: false,
    allCovered: true,
    unavailable: false,
    grantedCount: 3,
    totalCount: 3,
    pendingCount: 0
  })
  const coveredView = mod.buildAvailabilityPermissionView({
    requestOrigins,
    eligibleBookmarks: 4,
    catalogLoading: false,
    permissionPending: false,
    requestingPermission: false,
    snapshot: coveredSnapshot
  })
  assert.equal(coveredView.statusCopy, '当前已授权 3 个站点，已覆盖本次检测范围，可直接开始检测。')
  assert.equal(coveredView.badgeTone, 'success')
  assert.equal(coveredView.badgeText, '已授权')

  for (const grantedOrigins of [['http://*/*', 'https://*/*'], ['*://*/*'], ['<all_urls>']]) {
    const allGrantedSnapshot = mod.computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins })
    assert.equal(allGrantedSnapshot.allSitesGranted, true)
    assert.equal(allGrantedSnapshot.allCovered, true)
    assert.equal(allGrantedSnapshot.unavailable, false)
    assert.equal(allGrantedSnapshot.grantedCount, 3)
    assert.equal(allGrantedSnapshot.pendingCount, 0)
    const allGrantedView = mod.buildAvailabilityPermissionView({
      requestOrigins,
      eligibleBookmarks: 5,
      catalogLoading: false,
      permissionPending: false,
      requestingPermission: false,
      snapshot: allGrantedSnapshot
    })
    assert.equal(allGrantedView.statusCopy, EXPECTED_COPY.T11A_PERM_STATUS_GRANTED_ALL)
    assert.equal(allGrantedView.badgeTone, 'success')
  }
})

test('permission snapshot includes safe ungranted-redirect destinations matching rerun requestOrigins', async () => {
  const mod = await loadPermissionViewModule()
  const actions = await loadAvailabilityActionsModule()
  const bookmarks = [{ id: 'bm-1', url: 'https://first.example.org/entry' }]
  const reviewResults = [
    {
      id: 'bm-1',
      url: 'https://first.example.org/entry',
      finalUrl: 'https://next.example.org/landing',
      errorCode: 'ungranted-redirect'
    }
  ]
  const combinedOrigins = actions.collectAvailabilityPermissionOrigins(bookmarks, reviewResults)
  assert.deepEqual(combinedOrigins, ['https://first.example.org/*', 'https://next.example.org/*'])

  const snapshot = mod.computeAvailabilityPermissionSnapshot({
    requestOrigins: combinedOrigins,
    grantedOrigins: ['https://first.example.org/*']
  })
  assert.deepEqual(snapshot, {
    allSitesGranted: false,
    allCovered: false,
    unavailable: false,
    grantedCount: 1,
    totalCount: 2,
    pendingCount: 1
  })
  const view = mod.buildAvailabilityPermissionView({
    requestOrigins: combinedOrigins,
    eligibleBookmarks: 1,
    catalogLoading: false,
    permissionPending: false,
    requestingPermission: false,
    snapshot
  })
  assert.equal(
    view.purposeCopy,
    '开始检测时，将仅针对当前范围内 2 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。'
  )
  assert.equal(
    view.statusCopy,
    '当前已授权 1 / 2 个站点；点击开始检测时将为其余 1 个站点请求授权。'
  )
  assert.equal(view.badgeText, '待授权')
})

test('getAll fallback writes confirmed grantedOrigins back for stable rerenders, supports empty-getAll batch contains, caps 3000-site IPC, and aborts on stale token', async () => {
  const mod = await loadPermissionViewModule()
  const warningsA = []
  const siteQueries = []
  const requestOrigins = [
    'https://alpha.example.net/*',
    'http://beta.example.net/*',
    'https://beta.example.net/*'
  ]

  // 1. getAll throws -> per-site contains finds 1 / 2 AND populates grantedOrigins so later recomputation stays 1 / 2.
  const partialRes = await mod.queryAvailabilityPermissionSnapshot({
    requestOrigins,
    getAll: async () => {
      throw new Error('getAll failed for https://secret.example.com/private?token=abc')
    },
    contains: async (query) => {
      siteQueries.push(query.origins)
      return query.origins.length === 1 && query.origins[0] === 'https://alpha.example.net/*'
    },
    logger: { warn: (...args) => warningsA.push(args) }
  })
  assert.equal(warningsA.length, 1, 'getAll failure must emit sanitized warning')
  assert.equal(JSON.stringify(warningsA).includes('token=abc'), false, 'warning must not leak sensitive URL/token')
  assert.deepEqual(siteQueries, [
    ['https://alpha.example.net/*'],
    ['http://beta.example.net/*', 'https://beta.example.net/*']
  ])
  assert.deepEqual(partialRes.grantedOrigins, ['https://alpha.example.net/*'])
  assert.deepEqual(partialRes.snapshot, {
    allSitesGranted: false,
    allCovered: false,
    unavailable: false,
    grantedCount: 1,
    totalCount: 2,
    pendingCount: 1
  })
  assert.deepEqual(
    mod.computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins: partialRes.grantedOrigins }),
    partialRes.snapshot,
    'recomputing after getAll fallback must keep 1 / 2 instead of reverting to 0 / 2'
  )

  // 2. Both getAll and per-site contains fail -> unavailable state with verbatim copy.
  const warningsB = []
  const unavailableRes = await mod.queryAvailabilityPermissionSnapshot({
    requestOrigins,
    getAll: async () => {
      throw new TypeError('permissions.getAll unavailable')
    },
    contains: async () => {
      throw new Error('permissions.contains unavailable')
    },
    logger: { warn: (...args) => warningsB.push(args) }
  })
  assert.ok(warningsB.length >= 2, 'both getAll and contains failures must emit sanitized warnings')
  assert.equal(unavailableRes.snapshot.unavailable, true)
  assert.equal(unavailableRes.snapshot.allCovered, false)
  assert.equal(unavailableRes.snapshot.allSitesGranted, false)
  const unavailableView = mod.buildAvailabilityPermissionView({
    requestOrigins,
    eligibleBookmarks: 2,
    catalogLoading: false,
    permissionPending: false,
    requestingPermission: false,
    snapshot: unavailableRes.snapshot
  })
  assert.equal(unavailableView.statusCopy, EXPECTED_COPY.T11A_PERM_STATUS_UNAVAILABLE)
  assert.equal(unavailableView.badgeText, EXPECTED_COPY.T11A_PERM_BADGE_UNAVAILABLE)
  assert.equal(unavailableView.badgeTone, 'warning')

  // 3. Restored R1 contract: getAll succeeds with [] while contains reports granted -> single batch probe + all-sites check.
  const emptyGetAllCalls = []
  const batchGrantedRes = await mod.queryAvailabilityPermissionSnapshot({
    requestOrigins: ['https://alpha.example.net/*', 'https://beta.example.net/*'],
    getAll: async () => ({ permissions: [], origins: [] }),
    contains: async (query) => {
      emptyGetAllCalls.push(query.origins)
      return !query.origins.includes('http://*/*')
    }
  })
  assert.deepEqual(batchGrantedRes.grantedOrigins, ['https://alpha.example.net/*', 'https://beta.example.net/*'])
  assert.equal(batchGrantedRes.snapshot.allSitesGranted, false)
  assert.equal(batchGrantedRes.snapshot.allCovered, true)
  assert.equal(batchGrantedRes.snapshot.grantedCount, 2)
  assert.equal(batchGrantedRes.snapshot.totalCount, 2)
  assert.equal(batchGrantedRes.snapshot.pendingCount, 0)
  assert.equal(emptyGetAllCalls.length, 2)

  // 4. Valid empty getAll on 3000 ungranted sites issues at most 1 batch contains IPC (never 3000 serial IPCs).
  const manyOrigins = Array.from({ length: 3000 }, (_, i) => `https://ungranted-${i}.example.net/*`)
  let manyContainsCalls = 0
  const ungrantedRes = await mod.queryAvailabilityPermissionSnapshot({
    requestOrigins: manyOrigins,
    getAll: async () => ({ permissions: [], origins: [] }),
    contains: async () => {
      manyContainsCalls += 1
      return false
    }
  })
  assert.ok(manyContainsCalls <= 1, `valid empty getAll must issue <= 1 batch contains call, got ${manyContainsCalls}`)
  assert.deepEqual(ungrantedRes.grantedOrigins, [])
  assert.equal(ungrantedRes.snapshot.grantedCount, 0)
  assert.equal(ungrantedRes.snapshot.totalCount, 3000)
  assert.equal(ungrantedRes.snapshot.pendingCount, 3000)

  // 5. Stale token aborts per-site fallback loop immediately after becoming stale.
  let staleFlag = false
  let staleContainsCalls = 0
  await mod.queryAvailabilityPermissionSnapshot({
    requestOrigins: [
      'https://s1.example.net/*',
      'https://s2.example.net/*',
      'https://s3.example.net/*',
      'https://s4.example.net/*',
      'https://s5.example.net/*'
    ],
    getAll: async () => {
      throw new Error('getAll-down')
    },
    contains: async () => {
      staleContainsCalls += 1
      staleFlag = true
      return true
    },
    isStale: () => staleFlag,
    logger: { warn: () => {} }
  })
  assert.equal(staleContainsCalls, 1, 'per-site fallback must abort remaining IPCs immediately once token becomes stale')
})

test('indexed origin matcher boundaries (ports, wildcards, schemes), property invariants, and 3000-site performance', async () => {
  const mod = await loadPermissionViewModule()
  assert.equal('doesOriginPatternCover' in mod, false, 'retired doesOriginPatternCover helper must be removed')
  assert.equal(mod.hasAllHttpHttpsPermissions(['http://*/*', 'https://*/*']), true)
  assert.equal(mod.hasAllHttpHttpsPermissions(['https://*/*']), false)
  assert.equal(mod.groupOriginsBySite(['http://a.test/*', 'https://a.test/*']).length, 1)

  const covers = (grantedPattern, targetPattern) =>
    mod.computeAvailabilityPermissionSnapshot({
      requestOrigins: [targetPattern],
      grantedOrigins: [grantedPattern]
    }).allCovered
  assert.equal(covers('https://*.example.net/*', 'https://docs.example.net/*'), true)
  assert.equal(covers('https://*.example.net/*', 'https://example.net/*'), true)
  assert.equal(covers('https://*.example.net/*', 'https://evil-example.net/*'), false)
  assert.equal(covers('http://127.0.0.1/*', 'http://127.0.0.1:41234/*'), true)
  assert.equal(covers('http://127.0.0.1:41234/*', 'http://127.0.0.1:41234/*'), true)
  assert.equal(covers('http://127.0.0.1:41234/*', 'http://127.0.0.1:41235/*'), false)
  assert.equal(covers('http://example.net/*', 'https://example.net/*'), false)
  assert.equal(covers('*://example.net/*', 'https://example.net/*'), true)
  assert.equal(covers('*://example.net/*', 'http://example.net/*'), true)

  let seed = 20260419
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const domains = [
    'a.example.net',
    'b.example.net',
    'c.example.net',
    'd.example.net',
    'e.example.net',
    '127.0.0.1:4001',
    '127.0.0.1:4002'
  ]
  for (let round = 0; round < 40; round += 1) {
    const requestOrigins = []
    const grantedOrigins = []
    for (const domain of domains) {
      if (nextRand() > 0.35) {
        if (nextRand() > 0.6) requestOrigins.push(`http://${domain}/*`, `https://${domain}/*`)
        else requestOrigins.push(`https://${domain}/*`)
      }
      if (nextRand() > 0.5) grantedOrigins.push(`https://${domain}/*`)
      if (nextRand() > 0.5) grantedOrigins.push(`http://${domain}/*`)
    }
    const snapshot = mod.computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins })
    assert.ok(snapshot.grantedCount >= 0 && snapshot.grantedCount <= snapshot.totalCount)
    assert.equal(snapshot.grantedCount + snapshot.pendingCount, snapshot.totalCount)
    assert.equal(snapshot.allCovered, snapshot.totalCount > 0 && snapshot.pendingCount === 0)
  }

  const largeRequest = []
  const largeGranted = ['https://*.wild-covered.example.org/*', 'https://unrelated-0.example.com/*']
  let expectedGranted = 0
  for (let i = 0; i < 3000; i += 1) {
    if (i < 50) {
      largeRequest.push(`https://sub-${i}.wild-covered.example.org/*`)
      expectedGranted += 1
    } else if (i < 100) {
      largeRequest.push(`https://evil-${i}-wild-covered.example.org/*`)
    } else {
      const origin = `https://site-${i}.example.net/*`
      largeRequest.push(origin)
      if (i % 2 === 0) {
        largeGranted.push(origin)
        expectedGranted += 1
      }
    }
  }
  const startedAt = performance.now()
  const largeSnapshot = mod.computeAvailabilityPermissionSnapshot({
    requestOrigins: largeRequest,
    grantedOrigins: largeGranted
  })
  const elapsedMs = performance.now() - startedAt
  assert.equal(largeSnapshot.totalCount, 3000)
  assert.equal(largeSnapshot.grantedCount, expectedGranted)
  assert.equal(largeSnapshot.pendingCount, 3000 - expectedGranted)
  assert.ok(elapsedMs < 250, `3000-site snapshot computation must stay indexed/fast (<250ms), got ${elapsedMs.toFixed(1)}ms`)
})

test('out-of-order async permission hydration never overwrites newer scope or permission events', async () => {
  const mod = await loadPermissionViewModule()
  const guard = mod.createPermissionHydrationGuard()
  const slowFirst = createDeferred()
  const fastSecond = createDeferred()
  const committed = []

  const runHydration = async (requestOrigins, deferred) => {
    const token = guard.next()
    const { snapshot, grantedOrigins } = await mod.queryAvailabilityPermissionSnapshot({
      requestOrigins,
      getAll: () => deferred.promise,
      contains: async () => false,
      isStale: () => !guard.isLatest(token)
    })
    if (!guard.isLatest(token)) return false
    committed.push({ token, snapshot, grantedOrigins })
    return true
  }

  const p1 = runHydration(['https://old-a.example.net/*', 'https://old-b.example.net/*'], slowFirst)
  const p2 = runHydration(['https://new-a.example.net/*'], fastSecond)

  fastSecond.resolve({ permissions: [], origins: ['https://new-a.example.net/*'] })
  assert.equal(await p2, true)
  assert.equal(committed.length, 1)
  assert.deepEqual(committed[0].grantedOrigins, ['https://new-a.example.net/*'])
  assert.deepEqual(committed[0].snapshot, {
    allSitesGranted: false,
    allCovered: true,
    unavailable: false,
    grantedCount: 1,
    totalCount: 1,
    pendingCount: 0
  })

  slowFirst.resolve({ permissions: [], origins: [] })
  assert.equal(await p1, false)
  assert.equal(committed.length, 1, 'stale async response must not overwrite newer state')
})

test('preparing state and pre-run stopping isolate progress, metrics, and filters without losing prior results', async () => {
  const mod = await loadPermissionViewModule()
  const formatDuration = (ms) => `${Math.max(0, Math.round(ms / 1000))}s`
  const formatDateTime = (ts) => `dt:${ts}`
  const baseInput = {
    catalogLoading: false,
    storageLoading: false,
    requestingPermission: false,
    running: false,
    paused: false,
    stopRequested: false,
    retestingSelection: false,
    currentRunProbeEnabled: true,
    visible: true,
    progressCompleted: 5,
    progressTotal: 5,
    runStartedAt: 1000,
    lastCompletedAt: 6000,
    lastRunOutcome: 'completed',
    availableCount: 4,
    redirectedCount: 0,
    reviewCount: 0,
    failedCount: 1,
    skippedCount: 0,
    lastError: '',
    lastErrorTone: 'error',
    now: 7000,
    formatDuration,
    formatDateTime
  }

  // Restored R1 completed prior run assertions.
  const completedPrior = mod.buildAvailabilityProgressView({ ...baseInput, activeSession: null, runStarted: false })
  assert.equal(completedPrior.progressValue, 100)
  assert.equal(completedPrior.progressLabel, '已完成 5 / 5')
  assert.equal(completedPrior.durationLabel, '用时 5s')
  assert.equal(completedPrior.busy, false)

  assert.equal(mod.isAvailabilityRunPreparing({ kind: 'full', phase: 'authorizing' }, false), true)
  assert.equal(mod.isAvailabilityRunPreparing({ kind: 'full', phase: 'stopping' }, false), true)
  assert.equal(mod.isAvailabilityRunPreparing({ kind: 'full', phase: 'stopping' }, true), false)
  assert.equal(mod.isAvailabilityRunPreparing({ kind: 'retest', phase: 'authorizing' }, false), false)

  const firstFrame = mod.buildAvailabilityProgressView({
    ...baseInput,
    currentRunProbeEnabled: false,
    activeSession: { id: 'run-2', kind: 'full', phase: 'authorizing' },
    runStarted: false
  })
  assert.equal(firstFrame.busy, true)
  assert.equal(firstFrame.progressValue, 0)
  assert.equal(firstFrame.progressLabel, EXPECTED_COPY.T11A_PREPARING_RUN_LABEL)
  assert.equal(firstFrame.statusCopy, EXPECTED_COPY.T11A_PREPARING_RUN_DETAIL)
  assert.equal(firstFrame.statusTone, 'neutral')
  assert.equal(firstFrame.durationLabel, '未开始')

  const preRunStopping = mod.buildAvailabilityProgressView({
    ...baseInput,
    currentRunProbeEnabled: false,
    activeSession: { id: 'run-2', kind: 'full', phase: 'stopping' },
    runStarted: false,
    stopRequested: true
  })
  assert.equal(preRunStopping.busy, true)
  assert.equal(preRunStopping.progressValue, 0, 'stopping before run starts must stay at 0%')
  assert.equal(preRunStopping.progressLabel.includes('5 / 5'), false, 'must not show stale prior 5 / 5 count')
  assert.equal(preRunStopping.durationLabel, '未开始')
  assert.equal(preRunStopping.statusCopy, '正在取消本次检测。')

  const priorMetrics = { ignored: '2', newCount: '1', persistent: '3', recovered: '4' }
  const priorFilters = [
    { active: false, count: 4, filter: 'all', label: '全部' },
    { active: true, count: 1, filter: 'failed', label: '无法访问' },
    { active: false, count: 3, filter: 'review', label: '待确认' },
    { active: false, count: 1, filter: 'redirected', label: '重定向' },
    { active: false, count: 1, filter: 'new', label: '新增' }
  ]
  assert.deepEqual(mod.buildAvailabilityDecisionMetricsView({ preparing: true, metrics: priorMetrics }), {
    ignored: '0',
    newCount: '0',
    persistent: '0',
    recovered: '0'
  })
  assert.deepEqual(mod.buildAvailabilityDecisionMetricsView({ preparing: false, metrics: priorMetrics }), priorMetrics)
  assert.deepEqual(mod.buildAvailabilityFiltersView({ preparing: true, filters: priorFilters }).filters, [
    { active: true, count: 0, filter: 'all', label: '全部' },
    { active: false, count: 0, filter: 'failed', label: '无法访问' },
    { active: false, count: 0, filter: 'review', label: '待确认' },
    { active: false, count: 0, filter: 'redirected', label: '重定向' }
  ])
  assert.deepEqual(mod.buildAvailabilityFiltersView({ preparing: false, filters: priorFilters }).filters, priorFilters)

  const afterDenied = mod.buildAvailabilityProgressView({
    ...baseInput,
    currentRunProbeEnabled: false,
    activeSession: null,
    runStarted: false,
    lastError: EXPECTED_COPY.T11A_PERM_DENIED_NOTICE,
    now: 8000
  })
  assert.equal(afterDenied.busy, false)
  assert.notEqual(afterDenied.progressLabel, EXPECTED_COPY.T11A_PREPARING_RUN_LABEL)
  assert.equal(afterDenied.statusCopy, EXPECTED_COPY.T11A_PERM_DENIED_NOTICE)
  assert.equal(afterDenied.statusTone, 'error')
})

test('source wiring enforces permanent aria-controls host, visual zero-roll isolation, filter lock, and same-source origins', async () => {
  const controlsSrc = await readFile(path.join(ROOT, 'src/options/components/AvailabilityControls.tsx'), 'utf8')
  const decisionSrc = await readFile(path.join(ROOT, 'src/options/components/AvailabilityDecisionPanel.tsx'), 'utf8')
  const metricsSrc = await readFile(path.join(ROOT, 'src/options/components/AvailabilityDecisionMetrics.tsx'), 'utf8')
  const filterSrc = await readFile(path.join(ROOT, 'src/options/components/AvailabilityFilterBar.tsx'), 'utf8')
  const controllerSrc = await readFile(path.join(ROOT, 'src/options/options-controller.ts'), 'utf8')

  assert.match(controlsSrc, /<MotionDisclosure\b/, 'revoke guide must use shared MotionDisclosure')
  assert.match(controlsSrc, /aria-expanded=\{/, 'revoke guide trigger must expose aria-expanded')
  assert.match(controlsSrc, /aria-controls="availability-permission-revoke-guide"/, 'trigger must point to guide container')
  const hostIdx = controlsSrc.indexOf('id="availability-permission-revoke-guide"')
  const disclosureIdx = controlsSrc.indexOf('<MotionDisclosure')
  assert.ok(hostIdx !== -1 && disclosureIdx !== -1 && hostIdx < disclosureIdx)
  assert.match(decisionSrc, /transition-none/, 'progress bar must bypass return transition when zeroing on rerun first frame')
  assert.match(metricsSrc, /animate=\{!runPreparing\}/, 'metrics RollingNumber must disable roll ghost during preparing')
  assert.match(filterSrc, /animate=\{!runPreparing\}/, 'filter RollingNumber must disable roll ghost during preparing')
  assert.match(filterSrc, /disabled=\{runPreparing\}/, 'filter buttons must be disabled during preparing')
  assert.match(
    controllerSrc,
    /function setAvailabilityFilter[\s\S]{0,160}if \(isAvailabilityFullRunPreparing\(\)\)/,
    'setAvailabilityFilter must guard writes during preparing'
  )
  assert.match(controllerSrc, /chrome\.permissions\?\.onAdded/)
  assert.match(controllerSrc, /chrome\.permissions\?\.onRemoved/)
  assert.match(controllerSrc, /T11A_PERM_DENIED_NOTICE/)
  assert.match(
    controllerSrc,
    /syncAvailabilityPermissionRequestOrigins[\s\S]*collectAvailabilityPermissionOrigins\(\s*availabilityState\.bookmarks,\s*availabilityState\.reviewResults\s*\)/
  )
})
