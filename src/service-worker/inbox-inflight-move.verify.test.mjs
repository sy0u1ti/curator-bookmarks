import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const worktreeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

async function loadTsModules(entryRelPaths) {
  const statements = entryRelPaths.map((relPath, idx) =>
    `import * as m${idx} from ${JSON.stringify(path.join(worktreeRoot, relPath))};`
  )
  const exports = entryRelPaths.map((_, idx) => `m${idx}`).join(', ')
  const result = await build({
    stdin: {
      contents: `${statements.join('\n')}\nexport const modules = [${exports}];`,
      resolveDir: worktreeRoot,
      loader: 'ts'
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node'
  })
  const encoded = Buffer.from(result.outputFiles[0].text, 'utf8').toString('base64')
  const imported = await import(`data:text/javascript;base64,${encoded}`)
  return imported.modules
}

async function loadTsModule(entryRelPath) {
  const [mod] = await loadTsModules([entryRelPath])
  return mod
}

const APPROVED_COPY = {
  T14A_RECYCLE_RESTORE_SINGLE_NOTICE: '已恢复「{title}」至正式书签（{target}），不会重新进入「待整理」清单。',
  T14A_RECYCLE_RESTORE_SINGLE_FALLBACK: '已恢复「{title}」至正式书签；原文件夹已不存在，已自动放入「{target}」（不会回到「待整理」）。',
  T14A_RECYCLE_RESTORE_VIEW_LINK: '在全部书签中查看',
  T14A_RECYCLE_RESTORE_VIEW_FOLDER_LINK: '前往书签管理查看',
  T14A_RECYCLE_RESTORE_INBOX_BOUNDARY_NOTE: '从回收站恢复的书签会直接回到正式书签目录，不会重新加入「待整理」工作项。',
  T14A_RECYCLE_BATCH_RESTORE_SUCCESS: '已恢复 {restoredCount} 条正式书签至原有目录（不会回到「待整理」）。',
  T14A_RECYCLE_BATCH_RESTORE_WITH_FALLBACK: '已恢复 {restoredCount} 条正式书签，其中 {fallbackCount} 条因原文件夹已删除，已自动放入「{target}」（均不会回到「待整理」）。',
  T14A_RECYCLE_BATCH_RESTORE_ALL_FALLBACK: '已恢复 {restoredCount} 条正式书签；原文件夹均已删除，已全部自动放入「{target}」（不会回到「待整理」）。',
  T14A_RECYCLE_BATCH_RESTORE_PARTIAL_SKIP: '已恢复 {restoredCount} 条正式书签，另有 {skippedCount} 条因原书签仍存在已自动跳过，未重复创建。',
  T14A_RECYCLE_BATCH_RESTORE_INTERRUPTED: '批量恢复中断：已提交 {restoredCount} 条正式书签，其余 {remainingCount} 条仍在回收站中，可稍后重试。',
  T14A_INBOX_ANALYZING_MANUAL_MOVE_BTN: '立即移动',
  T14A_INBOX_ANALYZING_SELECT_ARIA: '为正在分析的「{title}」手动选择目标目录',
  T14A_INBOX_ANALYZING_MANUAL_HINT: '正在后台分析，你可直接选目录移动；手动移动后，迟到的分析结果不会覆盖你的选择。',
  T14A_INBOX_ANALYZING_MOVE_CONFIRM_TITLE: '立即移动到「{target}」？',
  T14A_INBOX_ANALYZING_MOVE_CONFIRM_DESC: '这条书签仍在后台分析中。现在手动移至「{target}」后会立即生效，后台迟到的分析结果不会覆盖你的目录选择。',
  T14A_INBOX_ANALYZING_MOVE_CONFIRM_BTN: '确认立即移动',
  T14A_INBOX_ANALYZING_MOVED_TOAST: '已手动移至「{target}」，后台分析完成后不会覆盖本次归类。',
  T14A_INBOX_STATUS_QUEUED: '正在排队等待 AI 分析，无需等待即可直接手动选目录移动。',
  T14A_INBOX_STATUS_READING_PAGE: '正在读取网页内容以生成整理建议，你可随时手动移动。',
  T14A_INBOX_STATUS_REQUESTING_AI: '正在向 AI 请求目录与标签建议，你可随时手动移动。',
  T14A_INBOX_STATUS_ANALYZING_FALLBACK: '正在后台分析网页并生成目录建议，无需等待即可手动移动。',
  T14A_INBOX_FAIL_TIMEOUT: 'AI 分析超时，未生成自动建议；你可以直接手动选目录，或点击重新分析。',
  T14A_INBOX_FAIL_NETWORK: '无法连接 AI 服务，请检查网络或服务地址后重试，也可直接手动整理。',
  T14A_INBOX_FAIL_UNCONFIGURED: '尚未配置可用的 AI 模型或 API Key，请前往「AI 设置」完善后重试，或直接手动整理。',
  T14A_INBOX_FAIL_AUTH: 'AI 服务身份验证失败，请检查 API Key 或账户权限后重试。',
  T14A_INBOX_FAIL_RATE_LIMIT: 'AI 服务请求过于频繁或额度不足，请稍后重试，或直接手动整理。',
  T14A_INBOX_FAIL_UNREADABLE: '无法读取该网页正文（可能需要登录或受页面限制），请直接手动选择目录。',
  T14A_INBOX_FAIL_SENSITIVE_URL: '该链接属于本地或受保护地址，已按隐私保护跳过 AI 分析；请手动选择目录。',
  T14A_INBOX_FAIL_PERMISSION: '缺少 AI 服务地址的访问权限，请在「AI 设置」中重新测试连接并授权。',
  T14A_INBOX_FAIL_INVALID_RESPONSE: 'AI 返回结果无法识别，未生成有效建议；请点击重新分析或直接手动整理。',
  T14A_INBOX_FAIL_UNKNOWN: '自动分析未能完成，你可以直接手动选择目录，或点击重新分析。'
}

function createLockManagerStub() {
  const tails = new Map()
  return {
    request(name, options, callback) {
      const cb = typeof options === 'function' ? options : callback
      const prev = tails.get(name) || Promise.resolve()
      const op = prev
        .catch(() => {})
        .then(() => cb({ name, mode: 'exclusive' }))
      tails.set(name, op.then(() => undefined, () => undefined))
      return op
    }
  }
}

function createMockBookmarkEnv() {
  const storage = {}
  const folders = new Map([
    ['0', { id: '0', title: '', children: [] }],
    ['1', { id: '1', parentId: '0', title: 'Bookmarks bar', children: [] }],
    ['inbox-folder', { id: 'inbox-folder', parentId: '1', title: '待整理', children: [] }],
    ['target-a', { id: 'target-a', parentId: '1', title: '前端资料', children: [] }],
    ['target-b', { id: 'target-b', parentId: '1', title: '后端资料', children: [] }]
  ])
  const bookmarks = new Map()
  let nextBookmarkId = 100
  let createHook = null
  let moveHook = null
  let shouldFailWrite = null
  let removeError = ''

  function getChildren(folderId) {
    const childFolders = [...folders.values()]
      .filter((f) => f.parentId === folderId)
      .map((f) => ({ id: f.id, parentId: f.parentId, title: f.title, children: getChildren(f.id) }))
    const childBookmarks = [...bookmarks.values()]
      .filter((b) => b.parentId === folderId)
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((b) => ({ ...b }))
    return [...childFolders, ...childBookmarks]
  }

  const chromeMock = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys, callback) {
          const list = Array.isArray(keys) ? keys : [keys]
          const result = {}
          for (const key of list) result[key] = structuredClone(storage[key])
          callback(result)
        },
        set(payload, callback) {
          if (shouldFailWrite?.(payload)) {
            chromeMock.runtime.lastError = { message: 'RAW_STORAGE_WRITE_ERROR' }
            callback()
            chromeMock.runtime.lastError = undefined
            return
          }
          for (const [key, value] of Object.entries(payload)) {
            storage[key] = structuredClone(value)
          }
          callback()
        }
      }
    },
    bookmarks: {
      get(id, callback) {
        const bm = bookmarks.get(String(id))
        if (bm) {
          callback([{ ...bm }])
          return
        }
        const folder = folders.get(String(id))
        if (folder) {
          callback([{ id: folder.id, parentId: folder.parentId, title: folder.title }])
          return
        }
        callback([])
      },
      getTree(callback) {
        callback([{ id: '0', title: '', children: getChildren('0') }])
      },
      create(details, callback) {
        const run = async () => {
          if (createHook) await createHook(details)
          const id = `bm-created-${++nextBookmarkId}`
          const node = {
            id,
            parentId: String(details.parentId || '1'),
            index: details.index ?? 0,
            title: details.title || '',
            url: details.url
          }
          bookmarks.set(id, node)
          return { ...node }
        }
        run().then(
          (node) => {
            chromeMock.runtime.lastError = undefined
            callback(node)
          },
          (error) => {
            chromeMock.runtime.lastError = { message: error instanceof Error ? error.message : String(error) }
            callback(undefined)
            chromeMock.runtime.lastError = undefined
          }
        )
      },
      move(id, destination, callback) {
        const run = async () => {
          if (moveHook) await moveHook(String(id), destination)
          const bm = bookmarks.get(String(id))
          if (!bm) throw new Error('Bookmark not found')
          bm.parentId = String(destination.parentId)
          return { ...bm }
        }
        run().then(
          (node) => {
            chromeMock.runtime.lastError = undefined
            callback(node)
          },
          (error) => {
            chromeMock.runtime.lastError = { message: error instanceof Error ? error.message : String(error) }
            callback(undefined)
            chromeMock.runtime.lastError = undefined
          }
        )
      },
      remove(id, callback) {
        if (removeError) chromeMock.runtime.lastError = { message: removeError }
        else bookmarks.delete(String(id))
        callback()
        chromeMock.runtime.lastError = undefined
      }
    }
  }

  return {
    storage,
    folders,
    bookmarks,
    chromeMock,
    setCreateHook(fn) {
      createHook = fn
    },
    setMoveHook(fn) {
      moveHook = fn
    },
    setWriteFailure(fn) {
      shouldFailWrite = fn
    },
    setRemoveError(message) {
      removeError = message
    }
  }
}

let env

beforeEach(() => {
  env = createMockBookmarkEnv()
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: env.chromeMock })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: createLockManagerStub() }
  })
})

test('T14a copy contract: all 31 keys keep the approved wording verbatim', async () => {
  const errorCopy = await loadTsModule('src/shared/inbox-error-copy.ts')
  const uiCopy = await loadTsModule('src/options/components/inbox-recycle-handoff-copy.ts')
  assert.equal(Object.keys(APPROVED_COPY).length, 31)
  assert.deepEqual({ ...errorCopy.T14A_INBOX_ERROR_COPY, ...uiCopy.T14A_HANDOFF_COPY }, APPROVED_COPY)
})

test('T14a notices insert user titles and folder names literally', async () => {
  const copy = await loadTsModule('src/options/components/inbox-recycle-handoff-copy.ts')
  for (const text of ['$&', "$'", '$`', '$$', '{target}', '{title}', 'A $& {target} B']) {
    assert.equal(
      copy.formatRecycleRestoreSingleNotice(text, text, false),
      `已恢复「${text}」至正式书签（${text}），不会重新进入「待整理」清单。`
    )
    assert.equal(copy.formatInboxAnalyzingMovedToast(text), `已手动移至「${text}」，后台分析完成后不会覆盖本次归类。`)
    assert.equal(copy.formatInboxAnalyzingSelectAria(text), `为正在分析的「${text}」手动选择目标目录`)
  }
})

test('T14a failure mapper: all 10 failure categories map to pure Chinese without raw English leakage', async () => {
  const copy = await loadTsModule('src/shared/inbox-error-copy.ts')
  const { AiRuntimeError } = await loadTsModule('src/shared/ai-runtime.ts')
  const msgs = copy.T14A_INBOX_ERROR_COPY

  const cases = [
    ['timeout', new AiRuntimeError('abort', 'Request deadline exceeded (timeout)'), msgs.T14A_INBOX_FAIL_TIMEOUT],
    ['timeout', new Error('HTTP 504 Gateway Timeout'), msgs.T14A_INBOX_FAIL_TIMEOUT],
    ['network', new AiRuntimeError('network', 'TypeError: Failed to fetch'), msgs.T14A_INBOX_FAIL_NETWORK],
    ['network', new Error('connect ECONNREFUSED 127.0.0.1:443'), msgs.T14A_INBOX_FAIL_NETWORK],
    ['unconfigured', new AiRuntimeError('configuration', 'Missing API key'), msgs.T14A_INBOX_FAIL_UNCONFIGURED],
    ['auth', new AiRuntimeError('provider', '401 Unauthorized: invalid_api_key', { status: 401 }), msgs.T14A_INBOX_FAIL_AUTH],
    ['auth', new AiRuntimeError('provider', '403 Forbidden', { status: 403 }), msgs.T14A_INBOX_FAIL_AUTH],
    ['rate_limit', new AiRuntimeError('provider', '429 Too Many Requests: insufficient_quota', { status: 429 }), msgs.T14A_INBOX_FAIL_RATE_LIMIT],
    ['unreadable', new AiRuntimeError('content_extraction', 'Login required to view page body'), msgs.T14A_INBOX_FAIL_UNREADABLE],
    ['sensitive_url', new Error('http://127.0.0.1/admin is a private local address'), msgs.T14A_INBOX_FAIL_SENSITIVE_URL],
    ['permission', new AiRuntimeError('permission', 'Missing host permission for provider'), msgs.T14A_INBOX_FAIL_PERMISSION],
    ['invalid_response', new AiRuntimeError('parse', 'SyntaxError: Unexpected token < in JSON'), msgs.T14A_INBOX_FAIL_INVALID_RESPONSE],
    ['invalid_response', new AiRuntimeError('schema', 'Schema validation failed for folder_id'), msgs.T14A_INBOX_FAIL_INVALID_RESPONSE],
    ['unknown', new Error('MYSTERY_BACKEND_FAILURE_XYZ_999'), msgs.T14A_INBOX_FAIL_UNKNOWN],
    ['unknown', '', msgs.T14A_INBOX_FAIL_UNKNOWN]
  ]

  for (const [expectedKind, input, expectedText] of cases) {
    assert.equal(copy.classifyInboxAnalysisFailure(input), expectedKind)
    const formatted = copy.formatInboxAnalysisFailure(input)
    assert.equal(formatted, expectedText)
    assert.doesNotMatch(formatted, /MYSTERY_BACKEND_FAILURE|ECONNREFUSED|SyntaxError|Unauthorized|Failed to fetch/)
  }
})

test('T14a in-flight manual move: allows move during analyzing, rejects accept/retry, and blocks late success/failure/stage clobber', async () => {
  const [
    { STORAGE_KEYS },
    inboxMod,
    reviewMod,
    guardMod,
    errorCopy
  ] = await loadTsModules([
    'src/shared/constants.ts',
    'src/shared/inbox.ts',
    'src/service-worker/inbox-review.ts',
    'src/service-worker/inbox-analysis-guard.ts',
    'src/shared/inbox-error-copy.ts'
  ])

  const bm = { id: 'bm-1', parentId: 'inbox-folder', title: 'React Docs', url: 'https://react.example/docs', index: 0 }
  env.bookmarks.set(bm.id, bm)
  const initialItem = {
    captureId: 'cap-1',
    bookmarkId: bm.id,
    url: bm.url,
    title: bm.title,
    inboxFolderId: 'inbox-folder',
    originalParentId: 'inbox-folder',
    status: 'analyzing',
    analysisStage: 'requesting-ai',
    analysisVersion: 1,
    createdAt: 1000,
    updatedAt: 1000
  }
  env.storage[STORAGE_KEYS.inboxState] = { version: 1, folderId: 'inbox-folder', items: [initialItem] }

  const controller = new AbortController()
  const unregister = guardMod.registerActiveInboxAnalysis(bm.id, controller)

  // accept & retry remain blocked while analyzing
  const deps = {
    ensureFolder: async () => { throw new Error('must not create') },
    retry: async () => { throw new Error('must not retry') }
  }
  await assert.rejects(
    reviewMod.reviewInboxItem({ type: 'inbox:review', bookmarkId: bm.id, captureId: 'cap-1', action: 'accept' }, deps),
    /正在分析/
  )
  await assert.rejects(
    reviewMod.reviewInboxItem({ type: 'inbox:review', bookmarkId: bm.id, captureId: 'cap-1', action: 'retry' }, deps),
    /正在分析/
  )

  // move succeeds during analyzing and aborts the active analysis controller
  const result = await reviewMod.reviewInboxItem({
    type: 'inbox:review',
    bookmarkId: bm.id,
    captureId: 'cap-1',
    action: 'move',
    folderId: 'target-a',
    folderPath: 'Bookmarks bar / 前端资料'
  }, deps)

  assert.equal(result.movedDuringAnalysis, true)
  assert.equal(result.undo?.toFolderId, 'target-a')
  assert.equal(controller.signal.aborted, true)
  assert.equal(env.bookmarks.get(bm.id).parentId, 'target-a')
  const afterMove = await inboxMod.findInboxItemByBookmarkId(bm.id)
  assert.equal(afterMove.status, 'moved')
  assert.equal(afterMove.analysisVersion, 2)
  assert.equal(afterMove.analysisStage, undefined)
  unregister()

  // Late analysis success commit MUST be rejected and NEVER move bookmark to target-b
  let commitRan = false
  const committed = await guardMod.commitGuardedInboxAnalysis(
    initialItem,
    async () => {
      commitRan = true
      env.bookmarks.get(bm.id).parentId = 'target-b'
    }
  )
  assert.equal(committed, false)
  assert.equal(commitRan, false)
  assert.equal(env.bookmarks.get(bm.id).parentId, 'target-a')

  // Late analysis failure MUST NOT clobber moved status back to failed
  const timeoutCopy = errorCopy.formatInboxAnalysisFailure(new Error('HTTP 504 Gateway Timeout'))
  assert.equal(await guardMod.recordGuardedInboxAnalysisFailure(initialItem, timeoutCopy), null)
  const afterLateFail = await inboxMod.findInboxItemByBookmarkId(bm.id)
  assert.equal(afterLateFail.status, 'moved')
  assert.equal(afterLateFail.lastError, undefined)

  // Late stage update MUST be rejected
  const stageUpdated = await guardMod.updateGuardedInboxAnalysisStage(initialItem, 'requesting-ai')
  assert.equal(stageUpdated, null)
  assert.equal((await inboxMod.findInboxItemByBookmarkId(bm.id)).analysisStage, undefined)

  // Fresh analyzing item CAN record pure-Chinese failure when still active
  const bm2 = { id: 'bm-2', parentId: 'inbox-folder', title: 'Timeout Page', url: 'https://slow.example/page', index: 1 }
  env.bookmarks.set(bm2.id, bm2)
  const item2 = {
    captureId: 'cap-2',
    bookmarkId: bm2.id,
    url: bm2.url,
    title: bm2.title,
    inboxFolderId: 'inbox-folder',
    originalParentId: 'inbox-folder',
    status: 'analyzing',
    analysisStage: 'requesting-ai',
    analysisVersion: 1,
    createdAt: 2000,
    updatedAt: 2000
  }
  await inboxMod.upsertInboxItem(item2)
  const fail2 = await guardMod.recordGuardedInboxAnalysisFailure(item2, errorCopy.formatInboxAnalysisFailure(new Error('Request timed out')))
  assert.equal(fail2.status, 'failed')
  const stored2 = await inboxMod.findInboxItemByBookmarkId(bm2.id)
  assert.equal(stored2.status, 'failed')
  assert.equal(stored2.lastError, errorCopy.T14A_INBOX_ERROR_COPY.T14A_INBOX_FAIL_TIMEOUT)

  // A new round after the failure invalidates everything the old round still holds
  const round2 = await guardMod.beginInboxAnalysis(bm2.id)
  assert.deepEqual([round2.status, round2.analysisStage, round2.analysisVersion], ['analyzing', 'queued', 2])
  assert.equal(await guardMod.commitGuardedInboxAnalysis(item2, async () => { throw new Error('stale round must not commit') }), false)
  assert.equal(await guardMod.recordGuardedInboxAnalysisFailure(item2, 'stale'), null)
})

test('T14a atomic race serialization: concurrent late commit & failure wait for mid-flight manual move and abort cleanly', async () => {
  const [
    { STORAGE_KEYS },
    inboxMod,
    reviewMod,
    guardMod
  ] = await loadTsModules([
    'src/shared/constants.ts',
    'src/shared/inbox.ts',
    'src/service-worker/inbox-review.ts',
    'src/service-worker/inbox-analysis-guard.ts'
  ])

  const bm = { id: 'bm-race', parentId: 'inbox-folder', title: 'Race Doc', url: 'https://race.example/doc', index: 0 }
  env.bookmarks.set(bm.id, bm)
  const item = {
    captureId: 'cap-race',
    bookmarkId: bm.id,
    url: bm.url,
    title: bm.title,
    inboxFolderId: 'inbox-folder',
    originalParentId: 'inbox-folder',
    status: 'analyzing',
    analysisStage: 'requesting-ai',
    analysisVersion: 1,
    createdAt: 3000,
    updatedAt: 3000
  }
  env.storage[STORAGE_KEYS.inboxState] = { version: 1, folderId: 'inbox-folder', items: [item] }

  let moveEnteredResolve
  const moveEntered = new Promise((resolve) => { moveEnteredResolve = resolve })
  let releaseMove
  const moveGate = new Promise((resolve) => { releaseMove = resolve })

  env.setMoveHook(async () => {
    moveEnteredResolve()
    await moveGate
  })

  const manualMovePromise = reviewMod.reviewInboxItem({
    type: 'inbox:review',
    bookmarkId: bm.id,
    captureId: 'cap-race',
    action: 'move',
    folderId: 'target-a',
    folderPath: 'Bookmarks bar / 前端资料'
  }, {
    ensureFolder: async () => { throw new Error('unused') },
    retry: async () => { throw new Error('unused') }
  })

  await moveEntered

  // Both late commit and late failure arrive while manualMove holds the atomic lock
  let lateCommitRan = false
  const lateCommitPromise = guardMod.commitGuardedInboxAnalysis(item, async () => {
    lateCommitRan = true
    env.bookmarks.get(bm.id).parentId = 'target-b'
  })
  const lateFailurePromise = guardMod.recordGuardedInboxAnalysisFailure(item, 'late failure')

  releaseMove()
  const [moveRes, commitRes, failRes] = await Promise.all([
    manualMovePromise,
    lateCommitPromise,
    lateFailurePromise
  ])

  assert.equal(moveRes.movedDuringAnalysis, true)
  assert.equal(commitRes, false)
  assert.equal(lateCommitRan, false)
  assert.equal(failRes, null)
  assert.equal(env.bookmarks.get(bm.id).parentId, 'target-a')
  assert.equal((await inboxMod.findInboxItemByBookmarkId(bm.id)).status, 'moved')
})

test('T14a recycle restore boundaries: single (original & fallback) and all 5 batch restore outcomes', async () => {
  const [
    { STORAGE_KEYS },
    { availabilityState, managerState },
    recycleMod,
    binStoreMod,
    copy
  ] = await loadTsModules([
    'src/shared/constants.ts',
    'src/options/shared-options/state.ts',
    'src/options/sections/recycle.ts',
    'src/options/components/recycle-bin-store.ts',
    'src/options/components/inbox-recycle-handoff-copy.ts'
  ])

  const callbacks = {
    claimAvailabilityMutationLock: async () => () => {},
    async hydrateAvailabilityCatalog() {},
    renderAvailabilitySection() {}
  }

  const seedRecycle = (entries) => {
    env.storage[STORAGE_KEYS.recycleBin] = structuredClone(entries)
    managerState.recycleBin = structuredClone(entries)
    managerState.selectedRecycleIds = new Set(entries.map((e) => e.recycleId))
    availabilityState.deleting = false
    availabilityState.runSessionActive = false
    availabilityState.retestingSelection = false
    availabilityState.settingsSaving = false
    availabilityState.stopRequested = false
    availabilityState.lastError = ''
  }

  // 1) Single restore to existing original folder
  const handoff = copy.T14A_HANDOFF_COPY
  seedRecycle([{
    recycleId: 'r-single-ok',
    bookmarkId: 'old-1',
    title: '架构手册',
    url: 'https://arch.example/guide',
    parentId: 'target-a',
    path: 'Bookmarks bar / 前端资料',
    index: 0,
    source: '手动清理',
    deletedAt: 10
  }])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  assert.equal(
    availabilityState.lastError,
    copy.formatRecycleRestoreSingleNotice('架构手册', '书签栏 / 前端资料', false)
  )
  const singleFeedback = binStoreMod.getRecycleBinState().restoreFeedback
  assert.equal(singleFeedback?.linkLabel, handoff.T14A_RECYCLE_RESTORE_VIEW_LINK)
  assert.match(singleFeedback?.targetHash || '', /^#bookmarks:/)

  // 2) Single restore when original folder was deleted -> fallback to Bookmarks bar
  seedRecycle([{
    recycleId: 'r-single-fb',
    bookmarkId: 'old-2',
    title: '已删目录书签',
    url: 'https://fallback.example/item',
    parentId: 'deleted-folder-99',
    path: 'Bookmarks bar / 已删目录',
    index: 0,
    source: '手动清理',
    deletedAt: 20
  }])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  assert.equal(
    availabilityState.lastError,
    copy.formatRecycleRestoreSingleNotice('已删目录书签', '书签栏', true)
  )

  // 3) Batch case 1: all restored to original folders
  seedRecycle([
    { recycleId: 'r-b1-1', bookmarkId: 'ob1', title: 'B1', url: 'https://b1.example/1', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 30 },
    { recycleId: 'r-b1-2', bookmarkId: 'ob2', title: 'B2', url: 'https://b1.example/2', parentId: 'target-b', path: 'Bookmarks bar / 后端资料', index: 0, source: 'test', deletedAt: 31 }
  ])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  assert.equal(
    availabilityState.lastError,
    handoff.T14A_RECYCLE_BATCH_RESTORE_SUCCESS.replace('{restoredCount}', '2')
  )
  assert.equal(binStoreMod.getRecycleBinState().restoreFeedback?.linkLabel, handoff.T14A_RECYCLE_RESTORE_VIEW_FOLDER_LINK)

  // 4) Batch case 2: partial fallback
  seedRecycle([
    { recycleId: 'r-b2-1', bookmarkId: 'ob3', title: 'B3', url: 'https://b2.example/1', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 40 },
    { recycleId: 'r-b2-2', bookmarkId: 'ob4', title: 'B4', url: 'https://b2.example/2', parentId: 'gone-folder', path: 'Bookmarks bar / 不存在', index: 0, source: 'test', deletedAt: 41 }
  ])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  assert.equal(
    availabilityState.lastError,
    handoff.T14A_RECYCLE_BATCH_RESTORE_WITH_FALLBACK
      .replace('{restoredCount}', '2')
      .replace('{fallbackCount}', '1')
      .replace('{target}', '书签栏')
  )

  // 5) Batch case 3: all fallback
  seedRecycle([
    { recycleId: 'r-b3-1', bookmarkId: 'ob5', title: 'B5', url: 'https://b3.example/1', parentId: 'gone-1', path: 'Bookmarks bar / 消失1', index: 0, source: 'test', deletedAt: 50 },
    { recycleId: 'r-b3-2', bookmarkId: 'ob6', title: 'B6', url: 'https://b3.example/2', parentId: 'gone-2', path: 'Bookmarks bar / 消失2', index: 0, source: 'test', deletedAt: 51 }
  ])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  assert.equal(
    availabilityState.lastError,
    handoff.T14A_RECYCLE_BATCH_RESTORE_ALL_FALLBACK
      .replace('{restoredCount}', '2')
      .replace('{target}', '书签栏')
  )

  // 6) Batch case 4: partial skip when original bookmark still exists (no duplicate created)
  env.bookmarks.set('existing-live', {
    id: 'existing-live',
    parentId: 'target-a',
    title: 'Still Exists',
    url: 'https://live.example/keep',
    index: 0
  })
  const countBeforeSkip = env.bookmarks.size
  seedRecycle([
    { recycleId: 'r-skip-1', bookmarkId: 'ob7', title: 'New 1', url: 'https://skip.example/1', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 60 },
    { recycleId: 'r-skip-2', bookmarkId: 'existing-live', title: 'Still Exists', url: 'https://live.example/keep', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 61 },
    { recycleId: 'r-skip-3', bookmarkId: 'ob8', title: 'New 2', url: 'https://skip.example/2', parentId: 'target-b', path: 'Bookmarks bar / 后端资料', index: 0, source: 'test', deletedAt: 62 }
  ])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  assert.equal(env.bookmarks.size, countBeforeSkip + 2, 'must restore 2 and skip the still-existing bookmark without duplicating')
  assert.equal(
    availabilityState.lastError,
    handoff.T14A_RECYCLE_BATCH_RESTORE_PARTIAL_SKIP
      .replace('{restoredCount}', '2')
      .replace('{skippedCount}', '1')
  )
  assert.equal(env.storage[STORAGE_KEYS.recycleBin].length, 0)

  // 7) Batch case 5: interrupted midway -> pure Chinese notice, remaining entries stay in recycle bin
  let createCalls = 0
  env.setCreateHook(async () => {
    createCalls += 1
    if (createCalls === 2) throw new Error('RAW_CHROME_QUOTA_ERROR_XYZ')
  })
  seedRecycle([
    { recycleId: 'r-int-1', bookmarkId: 'oi1', title: 'Int 1', url: 'https://int.example/1', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 70 },
    { recycleId: 'r-int-2', bookmarkId: 'oi2', title: 'Int 2', url: 'https://int.example/2', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 71 },
    { recycleId: 'r-int-3', bookmarkId: 'oi3', title: 'Int 3', url: 'https://int.example/3', parentId: 'target-a', path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 72 }
  ])
  await recycleMod.restoreSelectedRecycleEntries(callbacks)
  env.setCreateHook(null)
  assert.equal(
    availabilityState.lastError,
    handoff.T14A_RECYCLE_BATCH_RESTORE_INTERRUPTED
      .replace('{restoredCount}', '1')
      .replace('{remainingCount}', '2')
  )
  assert.doesNotMatch(availabilityState.lastError, /RAW_CHROME_QUOTA_ERROR_XYZ/)
  assert.deepEqual(
    env.storage[STORAGE_KEYS.recycleBin].map((e) => e.recycleId).sort(),
    ['r-int-2', 'r-int-3']
  )
})

test('T14a moved bookmark with failed bookkeeping still stops the analysis and reports a partial failure', async () => {
  const [{ STORAGE_KEYS }, inboxMod, reviewMod, guardMod] = await loadTsModules([
    'src/shared/constants.ts',
    'src/shared/inbox.ts',
    'src/service-worker/inbox-review.ts',
    'src/service-worker/inbox-analysis-guard.ts'
  ])
  for (const failedWrite of [1, 2]) {
    const id = `bm-partial-${failedWrite}`
    env.setWriteFailure(null)
    env.bookmarks.set(id, { id, parentId: 'inbox-folder', title: 'Doc', url: 'https://partial.example/doc', index: 0 })
    env.storage[STORAGE_KEYS.inboxState] = {
      version: 1,
      folderId: 'inbox-folder',
      items: [{
        captureId: 'cap-partial', bookmarkId: id, url: 'https://partial.example/doc', title: 'Doc',
        inboxFolderId: 'inbox-folder', originalParentId: 'inbox-folder', status: 'analyzing',
        analysisStage: 'requesting-ai', analysisVersion: 1, createdAt: 1, updatedAt: 1
      }]
    }
    const controller = new AbortController()
    guardMod.registerActiveInboxAnalysis(id, controller)
    let writes = 0
    env.setWriteFailure((payload) => STORAGE_KEYS.inboxState in payload && ++writes === failedWrite)
    const result = await reviewMod.reviewInboxItem({
      type: 'inbox:review', bookmarkId: id, captureId: 'cap-partial', action: 'move',
      folderId: 'target-a', folderPath: 'Bookmarks bar / 前端资料'
    }, {
      ensureFolder: async () => { throw new Error('unused') },
      retry: async () => { throw new Error('unused') }
    })
    env.setWriteFailure(null)
    assert.equal(env.bookmarks.get(id).parentId, 'target-a')
    assert.equal(controller.signal.aborted, true, `write ${failedWrite}: a moved bookmark must stop its analysis`)
    assert.deepEqual(result, { message: '书签已移动，但处理记录保存失败；请刷新列表核对。', recordFailed: true })
    assert.equal((await inboxMod.findInboxItemByBookmarkId(id)).status, failedWrite === 1 ? 'analyzing' : 'moved')
  }
})

test('T14a failed restore rollback outranks batch progress, forbids retrying and clears the previous success', async () => {
  const [{ STORAGE_KEYS }, { availabilityState, managerState }, recycleMod, binStoreMod, { createUiViewStoreSlice }] = await loadTsModules([
    'src/shared/constants.ts',
    'src/options/shared-options/state.ts',
    'src/options/sections/recycle.ts',
    'src/options/components/recycle-bin-store.ts',
    'src/shared/ui-view-store.ts'
  ])
  const toast = createUiViewStoreSlice('options', 'undo-toast', null)
  const callbacks = {
    claimAvailabilityMutationLock: async () => () => {},
    async hydrateAvailabilityCatalog() {},
    renderAvailabilitySection() {}
  }
  const restore = async (ids) => {
    const entries = ids.map((id, index) => ({
      recycleId: id, bookmarkId: `old-${id}`, title: id, url: `https://${id}.example/`, parentId: 'target-a',
      path: 'Bookmarks bar / 前端资料', index: 0, source: 'test', deletedAt: 100 - index
    }))
    env.storage[STORAGE_KEYS.recycleBin] = structuredClone(entries)
    managerState.recycleBin = structuredClone(entries)
    managerState.selectedRecycleIds = new Set(ids)
    await recycleMod.restoreSelectedRecycleEntries(callbacks)
  }
  for (const [ids, failing] of [[['rb-1', 'rb-2', 'rb-3'], 'rb-2'], [['rb-4'], 'rb-4'], [['rb-5', 'rb-6'], 'rb-5']]) {
    await restore(['rb-ok'])
    assert.equal(binStoreMod.getRecycleBinState().restoreFeedback?.tone, 'success')
    env.setWriteFailure((payload) => {
      const rows = payload[STORAGE_KEYS.recycleBin]
      return Boolean(rows) && !rows.some((row) => row.recycleId === failing)
    })
    env.setRemoveError('RAW_REMOVE_ERROR')
    await restore(ids)
    env.setWriteFailure(null)
    env.setRemoveError('')
    for (const text of [availabilityState.lastError, toast.getState()?.title]) {
      assert.match(text, /自动回滚也失败/)
      assert.match(text, /请先检查目标文件夹，不要立即重试/)
      assert.doesNotMatch(text, /可稍后重试|RAW_/)
    }
    assert.equal(toast.getState().tone, 'error')
    assert.equal(toast.getState().actionLabel, undefined)
    assert.equal(binStoreMod.getRecycleBinState().restoreFeedback, null)
  }
})

test('T14a review and undo failures only show known Chinese copy, never a mixed raw browser error', async () => {
  const [{ STORAGE_KEYS }, reviewMod, clientMod, undoMod, { InboxUndoUnavailableError }, { readableInboxFailure }] = await loadTsModules([
    'src/shared/constants.ts',
    'src/service-worker/inbox-review.ts',
    'src/shared/inbox-client.ts',
    'src/service-worker/inbox-undo.ts',
    'src/shared/inbox.ts',
    'src/options/components/inbox-failure-copy.ts'
  ])
  const visible = async (operation, fallback) => {
    try {
      await operation
    } catch (error) {
      return { raw: error.message, text: readableInboxFailure(error, fallback) }
    }
    throw new Error('operation must fail')
  }
  const envelope = (task) => task().then(
    (result) => ({ ok: true, result }),
    (error) => ({ ok: false, error: error.message, undoUnavailable: error instanceof InboxUndoUnavailableError })
  )

  env.bookmarks.set('bm-raw', { id: 'bm-raw', parentId: 'inbox-folder', title: 'Doc', url: 'https://raw.example/', index: 0 })
  env.storage[STORAGE_KEYS.inboxState] = {
    version: 1,
    folderId: 'inbox-folder',
    items: [{
      captureId: 'cap-raw', bookmarkId: 'bm-raw', url: 'https://raw.example/', title: 'Doc', inboxFolderId: 'inbox-folder',
      originalParentId: 'inbox-folder', status: 'analyzing', analysisVersion: 1, createdAt: 1, updatedAt: 1
    }]
  }
  const review = (folderPath) => visible(clientMod.sendInboxReview(
    { bookmarkId: 'bm-raw', captureId: 'cap-raw', action: 'move', folderId: 'target-a', folderPath },
    (message) => envelope(() => reviewMod.reviewInboxItem(message, {}))
  ), '操作失败，请重试。')
  assert.equal((await review('Bookmarks bar / 已改名')).text, '目标文件夹已变化，请重新选择目录。')
  const failWith = (message) => (...args) => {
    env.chromeMock.runtime.lastError = { message }
    args.at(-1)(undefined)
    env.chromeMock.runtime.lastError = undefined
  }
  env.chromeMock.bookmarks.get = failWith('RAW_GET_FAILURE')
  env.chromeMock.bookmarks.getTree = failWith('RAW_TREE_FAILURE')
  assert.deepEqual(await review('Bookmarks bar / 前端资料'), {
    raw: '无法确认书签是否存在：RAW_GET_FAILURE；RAW_TREE_FAILURE',
    text: '操作失败，请重试。'
  })

  const move = { moveId: 'm1', bookmarkId: 'b1', fromFolderId: 'inbox', toFolderId: 'dev', movedAt: 1, expiresAt: 100 }
  const undo = (overrides, now = 2) => visible(clientMod.sendInboxUndoMove('m1', () => envelope(() => undoMod.undoInboxAutoMove({
    loadState: async () => ({ version: 1, folderId: 'inbox', items: [], lastUndoMove: move }),
    clearUndo: async () => true,
    restoreUndo: async () => true,
    getBookmark: async () => ({ id: 'b1', parentId: 'dev', title: 'Doc', url: 'https://b.example/' }),
    moveBookmark: async () => ({ id: 'b1', parentId: 'inbox', title: 'Doc', url: 'https://b.example/' }),
    afterMove: async () => {},
    ...overrides
  }, { moveId: 'm1' }, now))), '撤销失败，请重试。')
  const fail = (message) => async () => { throw new Error(message) }
  assert.equal((await undo({}, 200)).text, '这次移动已失效，撤销时间已过。')
  let reads = 0
  for (const overrides of [
    { getBookmark: fail('无法确认书签是否存在：RAW_GET_FAILURE；RAW_TREE_FAILURE') },
    { moveBookmark: fail('RAW_MOVE') },
    { moveBookmark: fail('RAW_MOVE'), restoreUndo: async () => false },
    { moveBookmark: fail('RAW_MOVE'), restoreUndo: fail('RAW_RESTORE') },
    {
      moveBookmark: fail('RAW_MOVE'),
      getBookmark: async () => {
        if (++reads > 2) throw new Error('RAW_CHECK')
        return { id: 'b1', parentId: 'dev', title: 'Doc', url: 'https://b.example/' }
      }
    },
    { afterMove: fail('RAW_AFTER_MOVE') }
  ]) {
    const { raw, text } = await undo(overrides)
    assert.match(raw, /RAW_/)
    assert.equal(text, '撤销失败，请重试。')
  }
})

test('T14a fixed business errors of review and undo stay readable', async () => {
  const { readableInboxFailure } = await loadTsModule('src/options/components/inbox-failure-copy.ts')
  const known = [
    '其他页面正在修改书签，请稍后重试。',
    '另一项待整理操作正在进行，请稍后重试。',
    '另一个 Curator 页面正在修改书签，请稍后重试撤销。',
    '自动分析队列已满（最多 50 个），本书签未入队；请等待当前任务完成后重试。'
  ]
  for (const file of ['src/service-worker/inbox-review.ts', 'src/service-worker/inbox-undo.ts', 'src/shared/inbox-client.ts']) {
    const source = await readFile(path.join(worktreeRoot, file), 'utf8')
    known.push(...[...source.matchAll(/new (?:InboxUndoUnavailable)?Error\('([^']+)'\)/g)].map((match) => match[1]))
  }
  assert.ok(known.length > 20)
  for (const message of known) assert.equal(readableInboxFailure(new Error(message), 'fallback'), message)
  for (const message of ['', 'Unknown', `${known[0]} RAW`, `RAW：${known[0]}`, '自动分析队列已满（最多 RAW 个），本书签未入队；请等待当前任务完成后重试。']) {
    assert.equal(readableInboxFailure(new Error(message), 'fallback'), 'fallback')
  }
})
