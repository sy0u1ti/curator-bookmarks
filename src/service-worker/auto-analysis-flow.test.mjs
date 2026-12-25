import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const worker = await readFile(new URL('./service-worker.ts', import.meta.url), 'utf8')
const guard = (await readFile(new URL('./inbox-analysis-guard.ts', import.meta.url), 'utf8'))
  .replace(/^import [\s\S]*? from '.*'\n/gm, '')
function section(start, end) {
  const from = worker.indexOf(start)
  const to = worker.indexOf(end, from + 1)
  assert.ok(from >= 0 && to > from, start)
  return worker.slice(from, to)
}

const bundle = await build({
  stdin: {
    contents: [
      "import { chooseAutoFolderRecommendation, folderReviewReason, getAutoBookmarkMutationConflict, planAutoOrganization } from './auto-organization.js'",
      "import { extractBookmarkFolders, findWritableBookmarksBar, isManagedFolder, readBookmarkFolder } from '../shared/bookmark-tree.js'",
      "import { findSupportedFolder } from '../shared/ai-folder-profiles.js'",
      "import { splitAiFolderPath } from '../shared/ai-text.js'",
      "import { AiRuntimeError } from '../shared/ai-runtime.js'",
      "import { ROOT_ID } from '../shared/constants.js'",
      "import { classifyInboxAnalysisFailure, formatInboxAnalysisFailure } from '../shared/inbox-error-copy.js'",
      guard,
      "import { extractDomain } from '../shared/text.js'",
      section('async function processAutoAnalyzeQueueEntry(', 'function scheduleAutoAnalyzeQueueProcessing'),
      section('function buildAutoBookmarkRecord(', 'async function buildAutoPageContext('),
      section('async function requestAutoClassification(', 'function normalizeBookmarkAddHistoryEntries('),
      section('function cleanText(', 'function getErrorMessage('),
      section('function normalizeText(', 'async function performAvailabilityProbe('),
      section('async function ensureBookmarkFolderPath(', 'function getBookmarkTree('),
      section('function isSameAutoAnalyzeJob(', 'interface PendingQueueUpdate'),
      section('function normalizeAutoAnalyzeQueue(', 'function pruneAutoAnalyzeQueue('),
      'export { findSupportedFolder, processAutoAnalyzeQueueEntry, runAutoAnalysisForBookmark, invalidateAutoAnalyzeFolders, chooseAutoFolderRecommendation, planAutoOrganization, removeAutoAnalyzeQueueEntry, markAutoAnalyzeQueueEntryFailed, normalizeAutoAnalyzeQueue }'
    ].join('\n'),
    loader: 'ts',
    resolveDir: fileURLToPath(new URL('.', import.meta.url))
  },
  bundle: true, write: false, format: 'cjs', platform: 'node'
})

function fixture() {
  const entry = { bookmarkId: 'page', url: 'https://example.org/guide', title: 'Guide', parentId: 'bar', createdAt: 1 }
  const bookmark = { ...entry, id: entry.bookmarkId }
  const target = { id: 'dev', title: 'Dev', parentId: 'bar', children: [{ id: 'docs', title: 'Docs', parentId: 'dev' }] }
  const bar = { id: 'bar', title: 'Bar', parentId: '0', children: [bookmark, target] }
  const root = { id: '0', title: '', children: [bar] }
  const live = new Map([bar, bookmark, target].map(node => [node.id, node]))
  const page = { mainText: 'x'.repeat(500), extractionStatus: 'ok' }
  const ai = { title: 'Dev Guide', confidence: 0.9, existingFolders: [{ folderId: 'dev', confidence: 0.95 }] }
  const calls = { trees: 0, ai: 0, tags: [], moves: [], titles: [], folders: [], status: [], snapshots: 0 }
  const settings = { autoAnalyzeBookmarks: true }
  const environment = {
    module: {}, URL, console, AbortController, aiProviderSettingsGeneration: 0,
    activeAutoAiRequests: new Set(), AUTO_CLASSIFY_FOLDER_LIMIT: 20,
    inFlightAutoRoutingByBookmarkId: new Map(),
    loadAutoAnalyzeSettings: async () => settings,
    loadCurrentAutoAnalyzeRequestSettings: async () => settings,
    loadContentSnapshotSettings: async () => ({}),
    hasUsableAiSettings: () => true, containsHostPermission: async () => true,
    getOriginPermissionPattern: () => 'https://fixture.example/*', assessSensitiveExternalUrl: () => ({}),
    findInboxItemByBookmarkId: async () => null,
    buildAutoPageContext: async () => page,
    saveContentSnapshotFromContext: async () => { calls.snapshots++ },
    clearStorageIssue: () => {},
    getBookmarkTree: async () => { calls.trees++; return [structuredClone(root)] },
    getBookmarkById: async id => {
      const node = live.get(id)
      if (!node) return null
      const { children, ...data } = node
      return data
    },
    lookupAiFolders: async () => ({ status: 'ready', supportedFolderId: 'dev', candidates: [{ folderId: 'dev' }] }),
    buildPageContextForAi: () => page, buildClassificationRequest: () => ({}),
    assertAiFolderUploadAllowed: async () => {},
    requestStructuredAiOutput: async () => { calls.ai++; return { data: ai } },
    normalizeClassification: data => data,
    withAvailabilityAutoAnalysisMutationLock: async work => work(),
    isBookmarkAutoRoutedByRuleAsync: async () => false,
    persistAutoBookmarkTagAnalysis: async tag => { calls.tags.push(tag) },
    persistAutoAnalyzeStatus: async status => { calls.status.push(status) },
    appendBookmarkAddHistory: async () => {},
    moveBookmarkNode: async (id, parentId) => {
      calls.moves.push(parentId)
      live.get(id).parentId = parentId
      return { ...live.get(id) }
    },
    updateBookmarkNode: async (id, { title }) => {
      calls.titles.push(title)
      live.get(id).title = title
      return { ...live.get(id) }
    },
    chrome: { bookmarks: { getChildren: async id => (id === '0' ? root : live.get(id)).children } },
    createBookmarkNode: async fields => {
      const folder = { ...fields, id: 'created-' + calls.folders.length, children: [] }
      calls.folders.push(folder)
      live.set(folder.id, folder)
      live.get(folder.parentId).children.push(folder)
      return folder
    }
  }
  runInNewContext(bundle.outputFiles[0].text, environment)
  const api = environment.module.exports
  return { api, entry, environment, calls, live, bar, bookmark, target, ai, page, run: () => api.runAutoAnalysisForBookmark(entry) }
}

test('automatic filing reads one directory per batch and checks live paths without indexing unrelated URLs', async () => {
  const { run, calls, bar, api, bookmark } = fixture()
  bar.children.push(...Array.from({ length: 10000 }, (_, index) => ({ id: String(index), url: 'https://other.example/' + index })))
  await run()
  assert.equal(calls.trees, 1)
  assert.deepEqual(calls.moves, ['dev'])
  assert.deepEqual(calls.titles, ['Dev Guide'])
  assert.deepEqual(calls.tags.map(tag => tag.path), ['Bar', 'Bar / Dev'])
  assert.equal(calls.status.at(-1).folderPath, 'Bar / Dev')
  bookmark.parentId = 'bar'
  bookmark.title = 'Guide'
  api.invalidateAutoAnalyzeFolders('page')
  await run()
  assert.equal(calls.trees, 1)
  api.invalidateAutoAnalyzeFolders('dev')
  bookmark.parentId = 'bar'
  bookmark.title = 'Guide'
  await run()
  assert.equal(calls.trees, 2)
})

test('local snapshots and stale queued jobs never load the folder catalog or call a provider', async () => {
  const { environment, calls, run, bookmark } = fixture()
  environment.loadContentSnapshotSettings = async () => ({ enabled: true, autoCaptureOnBookmarkCreate: true, localOnlyNoAiUpload: true })
  await run()
  assert.equal(calls.snapshots, 1)
  environment.loadContentSnapshotSettings = async () => ({})
  bookmark.title = 'Personal edit'
  await run()
  bookmark.title = 'Guide'
  bookmark.parentId = 'dev'
  await run()
  bookmark.parentId = 'bar'
  bookmark.url += '#another'
  await run()
  assert.equal(calls.ai, 0)
  assert.equal(calls.trees, 0)
  assert.equal(calls.tags.length, 0)
})

test('capture cannot invalidate the same classification and still finishes before the provider call', async () => {
  const { environment, calls, run } = fixture()
  environment.loadContentSnapshotSettings = async () => ({ enabled: true, autoCaptureOnBookmarkCreate: true })
  const classify = environment.requestStructuredAiOutput
  environment.lookupAiFolders = async () => ({ candidates: [{ folderId: 'dev' }], supportedFolderId: calls.snapshots ? '' : 'dev' })
  environment.requestStructuredAiOutput = async () => {
    assert.equal(calls.snapshots, 1)
    return classify()
  }
  await run()
  assert.deepEqual(calls.moves, ['dev'])
})

test('changes during folder lookup cancel the upload before the provider sees the page', async () => {
  for (const event of ['url', 'delete', 'title', 'parent']) {
    const { environment, calls, bookmark, live, run } = fixture()
    environment.assertAiFolderUploadAllowed = async () => {
      if (event === 'url') bookmark.url += '#different'
      if (event === 'delete') live.delete(bookmark.id)
      if (event === 'title') bookmark.title = 'Private'
      if (event === 'parent') bookmark.parentId = 'dev'
    }
    await run()
    assert.equal(calls.ai, 0, event)
    assert.equal(calls.tags.length, 0, event)
    assert.equal(environment.activeAutoAiRequests.size, 0)
  }
})

test('disabling automatic analysis or settling a pending capture during preparation releases the task', async () => {
  for (const event of ['disabled', 'kept', 'replaced', 'aborted']) {
    const { entry, environment, calls, run } = fixture()
    const item = { ...entry, captureId: 'original', status: 'analyzing' }
    environment.findInboxItemByBookmarkId = async () => ({ ...item })
    environment.loadInboxSettings = async () => ({})
    environment.shouldAnalyzeInbox = () => true
    environment.isInboxItemPending = current => current.status === 'analyzing'
    environment.updateInboxItem = async (_id, patch) => Object.assign(item, patch)
    if (event === 'disabled') environment.loadCurrentAutoAnalyzeRequestSettings = async () => null
    environment.lookupAiFolders = async () => {
      if (event === 'aborted') for (const controller of environment.activeAutoAiRequests) controller.abort()
      if (event === 'kept') item.status = 'kept'
      if (event === 'replaced') item.captureId = 'replacement'
      return { candidates: [] }
    }
    await run()
    assert.equal(item.status, { disabled: 'needs-review', kept: 'kept', replaced: 'analyzing', aborted: 'needs-review' }[event])
    assert.equal(calls.ai, 0, event)
    assert.equal(calls.moves.length, 0)
  }
})

for (const event of ['url', 'delete', 'title', 'parent', 'target', 'managed']) {
  test('changes during a provider request preserve user edits and page identity — ' + event, async () => {
    const { environment, ai, live, bookmark, bar, target, run, calls } = fixture()
    environment.requestStructuredAiOutput = async () => {
      if (event === 'url') bookmark.url += '#new-page'
      if (event === 'delete') live.delete(bookmark.id)
      if (event === 'title') bookmark.title = 'Personal edit'
      if (event === 'parent') bookmark.parentId = target.id
      if (event === 'target') target.title = 'Renamed'
      if (event === 'managed') bar.unmodifiable = 'managed'
      return { data: ai }
    }
    await run()
    assert.deepEqual(calls.moves, [])
    assert.deepEqual(calls.titles, [])
    assert.deepEqual(calls.folders, [])
    assert.equal(calls.tags.length, event === 'url' || event === 'delete' ? 0 : 1)
    if (event === 'title') assert.equal(calls.tags[0].title, 'Personal edit')
    if (event === 'parent') assert.equal(calls.tags[0].path, 'Bar / Dev')
  })
}

test('new paths reuse unique folders and never guess between namesakes or write under managed folders', async () => {
  for (const mode of ['unique', 'ambiguous', 'managed']) {
    const { ai, live, bar, target, run, calls } = fixture()
    ai.existingFolders = []
    ai.newFolder = { folderPath: 'Bar / Dev / Reports', confidence: 0.94 }
    if (mode === 'ambiguous') bar.children.push({ ...target, id: 'other', title: ' DEV ' })
    if (mode === 'managed') target.unmodifiable = 'managed'
    if (mode === 'unique') {
      await run()
      assert.equal(calls.folders.length, 1)
      const created = live.get(calls.moves[0])
      assert.equal(created.parentId, target.id)
      assert.equal(created.title, 'Reports')
      assert.equal(calls.status.at(-1).folderPath, 'Bar / Dev / Reports')
    } else {
      await assert.rejects(run(), mode === 'ambiguous' ? /同名/ : /受管理/)
      assert.deepEqual(calls.folders, [])
      assert.deepEqual(calls.moves, [])
      assert.deepEqual(calls.titles, [])
    }
    assert.equal(calls.trees, 1)
  }
})

test('a high model score cannot override missing or ambiguous personal evidence', async () => {
  for (const scenario of ['unavailable', 'empty', 'rival', 'tie', 'uncertain', 'new-vs-existing']) {
    const { environment, ai, calls, run, api } = fixture()
    const dev = { folderId: 'dev', support: { terms: 4, score: 8 }, memberProfile: { content_count: 2 } }
    const rival = { ...dev, folderId: 'other' }
    ai.confidence = 1
    ai.existingFolders = [{ folderId: 'dev', confidence: 1 }]
    if (scenario === 'uncertain') ai.existingFolders.push({ folderId: 'other', confidence: 0.98 })
    if (scenario === 'new-vs-existing' || scenario === 'unavailable') {
      ai.existingFolders = []
      ai.newFolder = { folderPath: 'Bar / New', confidence: 1 }
    }
    const candidates = scenario === 'empty' ? [] : scenario === 'rival' ? [rival] : scenario === 'tie' ? [dev, rival] : [dev]
    environment.lookupAiFolders = async () => ({
      candidates, supportedFolderId: scenario === 'unavailable' ? '' : api.findSupportedFolder(candidates)
    })
    await run()
    assert.deepEqual(calls.moves, [], scenario)
    assert.deepEqual(calls.folders, [], scenario)
    assert.deepEqual(calls.titles, [], scenario)
    assert.equal(calls.tags.length, 1, scenario)
    assert.match(calls.status.at(-1).detail, /保留|未自动/, scenario)
  }
})

test('moving or editing the bookmark outside Curator during analysis never leaves the capture stuck analyzing', async () => {
  for (const event of ['parent', 'title', 'url']) {
    const { entry, environment, bookmark, target, ai, calls, run } = fixture()
    const item = { ...entry, captureId: 'active', status: 'analyzing', analysisVersion: 1, inboxFolderId: 'bar' }
    environment.findInboxItemByBookmarkId = async () => ({ ...item })
    environment.loadInboxSettings = async () => ({ autoMoveToRecommendedFolder: true, minAutoMoveConfidence: 0.1 })
    environment.shouldAnalyzeInbox = () => true
    environment.isInboxItemPending = current => !['kept', 'moved'].includes(current.status)
    environment.updateInboxItem = async (_id, patch) => Object.assign(item, patch)
    environment.maybeNotifyInboxClassified = async () => {}
    environment.DEFAULT_INBOX_FOLDER_TITLE = 'Inbox'
    environment.requestStructuredAiOutput = async () => {
      if (event === 'parent') bookmark.parentId = target.id
      if (event === 'title') bookmark.title = 'Personal edit'
      if (event === 'url') bookmark.url += '#new-page'
      return { data: ai }
    }
    await run()
    assert.equal(item.status, 'needs-review', event)
    assert.deepEqual(calls.moves, [], event)
    assert.deepEqual(calls.titles, [], event)
  }
})

const inboxBundle = await build({
  entryPoints: [fileURLToPath(new URL('../shared/inbox.ts', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node'
})

function useRealInbox({ environment, entry }) {
  let stored = {}
  const context = {
    module: {}, console, crypto, structuredClone,
    chrome: {
      runtime: {},
      storage: { local: {
        get: (_keys, done) => done(structuredClone(stored)),
        set: (patch, done) => { stored = { ...stored, ...structuredClone(patch) }; done() }
      } }
    }
  }
  runInNewContext(inboxBundle.outputFiles[0].text, context)
  const inbox = context.module.exports
  Object.assign(environment, {
    findInboxItemByBookmarkId: inbox.findInboxItemByBookmarkId,
    updateInboxItem: inbox.updateInboxItem,
    isInboxItemPending: inbox.isInboxItemPending,
    loadInboxSettings: async () => ({}),
    shouldAnalyzeInbox: () => true
  })
  return {
    ...inbox,
    capture: () => inbox.upsertInboxItem({
      ...entry, captureId: 'capture', inboxFolderId: 'bar', originalParentId: 'bar',
      status: 'analyzing', analysisStage: 'queued', analysisVersion: 1, updatedAt: 1
    })
  }
}

test('a manual move, its undo and a retried round survive every late exit of the original round', async () => {
  for (const outcome of ['moved', 'undone', 'retried']) {
    for (const exit of ['aborted', 'renamed', 'disabled']) {
      const state = fixture()
      const { api, environment, bookmark, entry, run } = state
      const inbox = useRealInbox(state)
      await inbox.capture()
      let expected
      const settleManually = async () => {
        await inbox.updateInboxItem(entry.bookmarkId, { status: 'moved', analysisVersion: 2, lastError: '' })
        if (outcome === 'moved') bookmark.parentId = 'dev'
        else await inbox.updateInboxItem(entry.bookmarkId, { status: 'undone', lastError: '' })
        if (outcome === 'retried') {
          await inbox.updateInboxItem(entry.bookmarkId, { status: 'analyzing', analysisStage: 'queued', analysisVersion: 3, lastError: '' })
        }
        expected = await inbox.findInboxItemByBookmarkId(entry.bookmarkId)
      }
      if (exit === 'aborted') {
        environment.requestStructuredAiOutput = async ({ signal }) => {
          await settleManually()
          api.abortActiveInboxAnalysis(entry.bookmarkId)
          signal.throwIfAborted()
        }
      } else if (exit === 'renamed') {
        environment.assertAiFolderUploadAllowed = async () => {
          await settleManually()
          bookmark.title = 'Personal edit'
        }
      } else {
        environment.loadCurrentAutoAnalyzeRequestSettings = async () => { await settleManually(); return null }
      }
      await run()
      assert.deepEqual(await inbox.findInboxItemByBookmarkId(entry.bookmarkId), expected, `${outcome}/${exit}`)
    }
  }
})

test('a queued job never adopts the round that replaced its own while it was starting', async () => {
  for (const outcome of ['moved', 'undone', 'retried']) {
    for (const phase of ['status', 'settings']) {
      for (const exit of ['disabled', 'snapshot', 'failed', 'sensitive', 'classified']) {
        const label = [outcome, phase, exit].join('/')
        const state = fixture()
        const { api, environment, bookmark, entry, calls } = state
        const inbox = useRealInbox(state)
        await inbox.capture()
        const replacement = { ...entry, createdAt: 2 }
        let queue = [entry]
        let expected = null
        const replaceRound = async () => {
          if (expected) return
          await inbox.updateInboxItem(entry.bookmarkId, { status: 'moved', analysisVersion: 2, lastError: '' })
          if (outcome === 'moved') bookmark.parentId = 'dev'
          else await inbox.updateInboxItem(entry.bookmarkId, { status: 'undone', lastError: '' })
          if (outcome === 'retried') {
            await inbox.updateInboxItem(entry.bookmarkId, { status: 'analyzing', analysisStage: 'queued', analysisVersion: 3, lastError: '' })
            queue = [replacement]
          }
          expected = await inbox.findInboxItemByBookmarkId(entry.bookmarkId)
        }
        Object.assign(environment, {
          AUTO_ANALYZE_QUEUE_WATCHDOG_MS: 1,
          AUTO_ANALYZE_QUEUE_MAX_ATTEMPTS: 3,
          AUTO_ANALYZE_QUEUE_RETRY_MS: 1,
          autoClassifyInFlight: new Set(),
          scheduleAutoAnalyzeQueueAlarm: () => {},
          scheduleNextAutoAnalyzeQueueWake: () => {},
          isRetryableAutoAnalyzeError: () => true,
          getErrorMessage: String,
          console: { ...console, warn: () => {} },
          updateAutoAnalyzeQueue: async (update) => queue = update(queue),
          loadContentSnapshotSettings: async () => ({ enabled: exit === 'snapshot', autoCaptureOnBookmarkCreate: true }),
          persistAutoAnalyzeStatus: async (status) => {
            calls.status.push(status)
            if (phase === 'status') await replaceRound()
          }
        })
        const settings = { autoAnalyzeBookmarks: true }
        environment.loadAutoAnalyzeSettings = async () => {
          if (phase === 'settings') await replaceRound()
          return settings
        }
        if (exit === 'disabled' || exit === 'snapshot') environment.loadCurrentAutoAnalyzeRequestSettings = async () => null
        if (exit === 'failed') environment.containsHostPermission = async () => false
        if (exit === 'sensitive') environment.assessSensitiveExternalUrl = () => ({ sensitive: true })
        await api.processAutoAnalyzeQueueEntry(entry)

        const current = await inbox.findInboxItemByBookmarkId(entry.bookmarkId)
        assert.deepEqual(current, expected, label)
        if (outcome === 'retried') {
          assert.deepEqual([current.status, current.analysisStage, current.analysisVersion, current.lastError || ''], ['analyzing', 'queued', 3, ''], label)
        }
        assert.deepEqual(queue, outcome === 'retried' ? [replacement] : [], label)
        assert.deepEqual(calls.status.map((status) => status.status), ['processing'], label)
        assert.deepEqual([calls.ai, calls.snapshots, calls.tags.length, calls.moves.length], [0, 0, 0, 0], label)
      }
    }
  }
})

test('a queued job whose capture is already settled is dropped without announcing work', async () => {
  const state = fixture()
  const { api, environment, entry, calls } = state
  const inbox = useRealInbox(state)
  await inbox.capture()
  await inbox.updateInboxItem(entry.bookmarkId, { status: 'kept', analysisVersion: 2, lastError: '' })
  let queue = [entry]
  Object.assign(environment, {
    AUTO_ANALYZE_QUEUE_WATCHDOG_MS: 1,
    autoClassifyInFlight: new Set(),
    scheduleAutoAnalyzeQueueAlarm: () => {},
    updateAutoAnalyzeQueue: async (update) => queue = update(queue)
  })
  await api.processAutoAnalyzeQueueEntry(entry)
  assert.deepEqual(queue, [])
  assert.deepEqual([calls.status.length, calls.ai, environment.autoClassifyInFlight.size], [0, 0, 0])
})

test('an abort explains a manual move and a settings change differently', async () => {
  for (const event of ['moved', 'settings']) {
    const state = fixture()
    const { environment, bookmark, entry, run } = state
    const inbox = useRealInbox(state)
    await inbox.capture()
    environment.requestStructuredAiOutput = async ({ signal }) => {
      if (event === 'moved') bookmark.parentId = 'dev'
      for (const controller of environment.activeAutoAiRequests) controller.abort()
      signal.throwIfAborted()
    }
    await run()
    const item = await inbox.findInboxItemByBookmarkId(entry.bookmarkId)
    assert.equal(item.status, 'needs-review')
    assert.equal(item.lastError, event === 'moved' ? '书签已改名或移动，已保留你的修改。' : '设置已变更，本次自动分析已停止。')
  }
})

test('personal evidence protects Inbox even at a low configured threshold', async () => {
  const { environment, entry, calls, run } = fixture()
  const item = { ...entry, captureId: 'active', status: 'analyzing' }
  environment.findInboxItemByBookmarkId = async () => item
  environment.loadInboxSettings = async () => ({ autoMoveToRecommendedFolder: true, minAutoMoveConfidence: 0.1 })
  environment.shouldAnalyzeInbox = () => true
  environment.isInboxItemPending = current => current.status === 'analyzing'
  environment.updateInboxItem = async (_id, patch) => Object.assign(item, patch)
  environment.maybeNotifyInboxClassified = async () => {}
  environment.DEFAULT_INBOX_FOLDER_TITLE = 'Inbox'
  environment.lookupAiFolders = async () => ({ candidates: [], supportedFolderId: '' })
  await run()
  assert.equal(item.status, 'needs-review')
  assert.equal(item.recommendedFolderId, 'dev')
  assert.match(item.lastError, /已有收藏/)
  assert.deepEqual(calls.moves, [])
  assert.deepEqual(calls.titles, [])
})

test('routing rules take precedence over a new folder from the model', async () => {
  const { ai, environment, run, calls } = fixture()
  ai.existingFolders = []
  ai.newFolder = { folderPath: 'Bar / Dev / Another', confidence: 0.99 }
  environment.isBookmarkAutoRoutedByRuleAsync = async () => true
  await run()
  assert.deepEqual(calls.moves, [])
  assert.deepEqual(calls.folders, [])
  assert.equal(calls.status.at(-1).folderPath, 'Bar')
})

test('stale results cannot rewrite a new URL after saving metadata or while preparing a new folder', async () => {
  for (const phase of ['persist', 'folder', 'move']) {
    const { ai, environment, bookmark, calls, run, entry } = fixture()
    ai.existingFolders = []
    ai.newFolder = { folderPath: 'Bar / Dev / Fresh', confidence: 0.9 }
    const method = { persist: 'persistAutoBookmarkTagAnalysis', folder: 'createBookmarkNode', move: 'moveBookmarkNode' }[phase]
    const original = environment[method]
    environment[method] = async (...args) => {
      bookmark.url += '#different'
      return original(...args)
    }
    await run()
    assert.deepEqual(calls.tags.map(tag => tag.url), [entry.url])
    assert.equal(calls.folders.length, phase === 'persist' ? 0 : 1)
    assert.equal(calls.moves.length, phase === 'move' ? 1 : 0)
    assert.deepEqual(calls.titles, [])
  }
})

test('failed extraction, weak evidence or confidence and tag-only settings cannot authorize mutations', async () => {
  const { api, page, calls, run } = fixture()
  for (const [overall, folder] of [[0.71, 1], [1, 0.71], [1, 0], [NaN, 1], [1, Infinity]]) {
    const plan = api.planAutoOrganization(overall, folder, page, null)
    assert.ok(!plan.move && !plan.rename)
  }
  const inbox = { autoMoveToRecommendedFolder: true, tagOnlyNoAutoMove: false, minAutoMoveConfidence: 0.6 }
  assert.equal(api.planAutoOrganization(0.61, 0.8, page, inbox).move, true)
  assert.equal(api.planAutoOrganization(0.61, 0.8, page, inbox).rename, false)
  assert.equal(api.planAutoOrganization(1, 1, page, { ...inbox, tagOnlyNoAutoMove: true }).move, false)
  assert.equal(api.planAutoOrganization(1, 1, page, { ...inbox, autoMoveToRecommendedFolder: false }).rename, false)
  page.mainText = 'short'
  assert.equal(api.planAutoOrganization(1, 1, page, inbox).move, false)
  await run()
  page.extractionStatus = 'fallback'
  await run()
  assert.deepEqual(calls.moves, [])
  assert.deepEqual(calls.titles, [])
  assert.equal(calls.tags.length, 2)
})

test('automatic classification respects abstention, invalid IDs, managed folders and original order on ties', () => {
  const { api, ai } = fixture()
  const folders = new Map(['api', 'dev'].map(id => [id, { id, title: id, path: 'Bar / ' + id }]))
  const choose = existingFolders => api.chooseAutoFolderRecommendation({ existingFolders, newFolder: { folderPath: '', confidence: 0 } }, folders)
  assert.equal(choose([]), null)
  assert.equal(choose([{ folderId: 'gone', folderPath: 'Bar / api', confidence: 1 }]), null)
  assert.equal(choose([...ai.existingFolders, { folderId: 'api', confidence: 0.95 }]).folderId, 'dev')
  assert.equal(choose([...ai.existingFolders, { folderId: 'api', confidence: 1 }]).folderId, 'api')
  folders.get('dev').unmodifiable = 'managed'
  assert.equal(choose(ai.existingFolders), null)
  assert.equal(api.chooseAutoFolderRecommendation({ existingFolders: [], newFolder: { folderPath: '工具 / 网络诊断', confidence: 0.9 } }, folders).path, '工具 / 网络诊断')
})

test('completion and retry of an older job cannot remove or reschedule its replacement', async () => {
  const { api, entry, environment } = fixture()
  const replacement = { ...entry, createdAt: 2 }
  let queue = api.normalizeAutoAnalyzeQueue({ entries: [replacement] })
  environment.updateAutoAnalyzeQueue = async update => queue = update(queue)
  environment.scheduleNextAutoAnalyzeQueueWake = () => {}
  await api.removeAutoAnalyzeQueueEntry(entry)
  assert.equal(queue[0].createdAt, 2)
  assert.equal(await api.markAutoAnalyzeQueueEntryFailed(entry, 'late', { retryable: true }), null)
  assert.equal(queue[0].attempts, 0)
  await api.removeAutoAnalyzeQueueEntry(replacement)
  assert.equal(queue.length, 0)
})
